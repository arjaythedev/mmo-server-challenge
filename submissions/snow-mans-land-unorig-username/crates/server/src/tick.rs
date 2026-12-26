//! One tick's apply phase (worker 0) and send phase (each worker), and the absolute-deadline clock.

use crate::actions::{apply_layer, apply_move, apply_use, step, UseReply};
use crate::ext::{self, due, Event, BLIZZARD, BOARD, MAX_EVENTS, SLEIGH, TOPPLE, WIN, MINIMAP, PAINT_WINDOW, ROUND_BOARD, SCORES, SCORES_EVERY};
use crate::game::{
    assign_team, beats, for_each_near, land_tick, landing, leader, nearest_enemy, paint_cell, ping_allowed, ranks, relay, ring_leader, blizzard_target, stocking_target, team_pick_allowed, throw_flags, Paint, Queen,
    Round, Royal, Scores, Tele, Win, Zone, AIM_FRESH, CONSCRIPT_EVERY, STRAY, DELIVER_RANGE, EFFECT_RANGE, FREEZE_TICKS, MELT_TICKS, MERIT_COLLECT, MERIT_DELIVER, MERIT_FREEZE, MERIT_FREEZE_CARRIER, MERIT_SUIT, MERIT_TOPPLE, MERIT_WIN, MERIT_WRAP, PAINT_CELL,
    PASS_RANGE, PASS_REFILL_AT, PASS_SUITS, SLEIGH_RIDE, SNOWDOWN, SNOW_DAY, SPLAT_R, STOCKING, TEAMS, THROW_HOLD, Kept, Taken, Tokens, TEAM_PICK_WINDOW,
};
use crate::grid::Grid;
use crate::names;
use crate::net::{SendBatch, SendStats};
use crate::packer::{pack_tick, Hdr};
use crate::players::{Players, ELF, NEVER, QUEEN, SLOTS_PER_WORKER, YETI};
use crate::server::{Msg, Net, Session, St};
use crate::spawn::{spawn, Occupancy};
use crate::stats::{SendSplit, Stats};
use crate::vis::{view, ViewOut};
use crate::wire;
use std::sync::atomic::Ordering::Relaxed;
use tide::core::{core, HotspotPath};
use tide::map::TerrainMap;
use tide::proto::C_USE;
use tide::rng::SplitMix64;

pub const TICK_NS: u64 = 50_000_000;
/// Ticks between an Elf's pickups (10 s), and from a pickup to the melt (60 s).
const PICK_EVERY: u32 = 200;
const PRESENT_MELT: u32 = 1200;
/// Reliable wire bytes per client per tick. A join into a crowd queues an INFO (24 B) per player in
/// view; 64 KiB carries about 2,700 of them the same tick, so new messages never wait under normal
/// load. It is at most about 50 reliable segments, leaving 200 of the 255 for STATE records.
const DUE_BUDGET: usize = 64 * 1024;
/// `wire::leave` takes at most 320 ids (one 1,289-byte frame).
const LEAVE_IDS: usize = 320;
const FLUSH_EVERY: usize = 64;

pub fn now_ns() -> u64 {
    // SAFETY: an all-zero timespec is valid, and clock_gettime only writes the one we pass.
    let ts = unsafe {
        let mut ts: libc::timespec = std::mem::zeroed();
        libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut ts);
        ts
    };
    ts.tv_sec as u64 * 1_000_000_000 + ts.tv_nsec as u64
}

/// Sleeps until CLOCK_MONOTONIC reaches `ns`; returns at once when it already has (catch-up after an overrun).
pub fn sleep_until(ns: u64) {
    let ts = libc::timespec { tv_sec: (ns / 1_000_000_000) as _, tv_nsec: (ns % 1_000_000_000) as _ };
    // SAFETY: an absolute sleep reading only `ts`; EINTR resumes toward the same deadline.
    while unsafe { libc::clock_nanosleep(libc::CLOCK_MONOTONIC, libc::TIMER_ABSTIME, &ts, std::ptr::null_mut()) } == libc::EINTR {}
}

/// Records the phase that started at `t0` and returns now.
pub fn lap(stats: &Stats, phase: usize, t0: u64) -> u64 {
    let t = now_ns();
    stats.phase(phase, ((t - t0) / 1000).min(u32::MAX as u64) as u32);
    t
}

/// A USE's snowball, waiting for its landing tick.
struct Throw {
    slot: usize,
    id: u32,
    use_tick: u32,
    land: u32,
    outcome: u8,
}

/// The one place every paint change surfaces: the old and new stored values feed the team scores, and
/// since a change always turns the cell to the painter's team, it is one of the painter's Fresh Tracks.
fn painted(scores: &mut Scores, fresh: &mut u32, old: u8, new: u8) {
    scores.on_paint_change(old, new);
    *fresh += 1;
}

pub(crate) struct Game {
    pub players: Players,
    pub(crate) grid: Grid,
    occ: Occupancy,
    /// `occ` is older than the last `advance`: the next join rebuilds it.
    occ_stale: bool,
    names: Vec<String>,
    /// Each named player's INFO frame by slot, written with `names` (`set_name`).
    cards: Vec<wire::InfoCard>,
    hot: HotspotPath,
    map: TerrainMap,
    /// USE rolls, spawn draws and unaimed throw directions.
    rng: SplitMix64,
    next_id: u32,
    pub live: u64,
    paint: Paint,
    /// Live players per team.
    team_n: [u32; TEAMS],
    /// In USE order.
    throws: Vec<Throw>,
    seed: u64,
    scores: Scores,
    /// The current drop ring, following `hot`; on a jump tick it is the ring being left until it is replaced.
    zone: Zone,
    royal: Royal,
    /// The newest Avalanche and Snowmageddon landings (at most 3), with their ticks.
    big_throws: std::collections::VecDeque<(u32, Event)>,
    /// SLEIGH, TOPPLE, WIN and BLIZZARD events, with their ticks; those older than 40 ticks are dropped on push.
    royal_events: Vec<(u32, Event)>,
    /// Points (Fresh Tracks / 10 plus merit) ranks by slot, and the ROUND_BOARD frame, both from the last tick that is a multiple of 40.
    ranks: Vec<u16>,
    board: Vec<u8>,
    /// Scratch for `rank`, kept to skip three slot-sized allocations every 40 ticks: points by slot, the live
    /// points sorted, and the live slots.
    pts: Vec<u32>,
    sorted_pts: Vec<u32>,
    top: Vec<usize>,
    /// The last round's winner: its first instant win, else Snow Day from its frozen scores.
    winner: Option<Win>,
    round: Round,
    /// Counters and facts for the `[game]` line.
    tele: Tele,
    /// Scratch: the players in an aimed throw's splat.
    near: Vec<usize>,
    /// Extension bytes queued in phase 2 (GAME_HELLO), for the stats.
    pub ext_bytes: u64,
    /// Wire tick minus the internal tick: grows when SML_CLOCK resumes the clock at wall time. The game advances
    /// one step per tick run; numbers sent to clients, the round and hotspot schedules and the USE cooldown use
    /// the wire tick, the other timers the internal one.
    pub off: u32,
    /// The hotspot period of each team's last stray hand-off (u32::MAX: none yet).
    handed: [u32; TEAMS],
    pub(crate) tokens: Tokens,
    /// This tick's accepted PINGs (pinger slot, kind), then their relays (recipient slot, pinger slot, kind),
    /// sorted by recipient (`game::pings::relay`).
    pings: Vec<(usize, u8)>,
    relays: Vec<(usize, usize, u8)>,
}

impl Game {
    pub fn new(players: Players, seed: u64, entropy: u64, map: TerrainMap) -> Self {
        debug_assert!(map.cells.iter().all(|&c| c & 1 == 1), "layer 0 must be allowed everywhere (actions::step)");
        let n = players.alive.len();
        let hot = HotspotPath::new(seed, &map);
        Game {
            players,
            grid: Grid::new(n),
            occ: Occupancy::new(),
            occ_stale: false,
            names: vec![String::new(); n],
            cards: vec![Default::default(); n],
            map,
            rng: SplitMix64(entropy),
            next_id: 1,
            live: 0,
            paint: Paint::new(),
            team_n: [0; TEAMS],
            throws: Vec::new(),
            seed,
            scores: Scores::new(),
            zone: Zone::new(hot.x, hot.y),
            hot,
            big_throws: Default::default(),
            royal: Royal::new(),
            royal_events: Vec::new(),
            ranks: vec![0; n],
            board: Vec::new(),
            pts: Vec::new(),
            sorted_pts: Vec::new(),
            top: Vec::new(),
            winner: None,
            round: Round::new(),
            tele: Tele::default(),
            near: Vec::new(),
            ext_bytes: 0,
            off: 0,
            handed: [u32::MAX; TEAMS],
            tokens: Tokens::new(n),
            pings: Vec::new(),
            relays: Vec::new(),
        }
    }

    fn game_hello(&mut self, out: &mut Vec<u8>, team: u8) {
        let at = out.len();
        let r = self.round;
        ext::game_hello(out, self.seed, r.end - r.start, r.start, team);
        self.ext_bytes += (out.len() - at) as u64;
    }

    fn resume_token(&mut self, out: &mut Vec<u8>, s: usize, restored: bool) {
        let at = out.len();
        ext::resume_token(out, self.tokens.of(s), restored);
        self.ext_bytes += (out.len() - at) as u64;
    }

    /// `s` joins `team` (re-picking her own team keeps a Queen's crown), and a GAME_HELLO says so.
    fn set_team(&mut self, s: usize, team: u8, out: &mut Vec<u8>) {
        if team != self.players.team[s] {
            self.vacate(s);
        }
        self.team_n[self.players.team[s] as usize] -= 1;
        self.team_n[team as usize] += 1;
        self.players.team[s] = team;
        self.game_hello(out, team);
    }

    /// The SCORES events for `tick`'s window (see `ext`): WIN, BLIZZARD, TOPPLE, SLEIGH, then big throws, each
    /// newest first, at most 3.
    fn events(&self, tick: u32, out: &mut Vec<Event>) {
        out.clear();
        let recent = |e: &&(u32, Event)| tick.wrapping_sub(e.0) < SCORES_EVERY;
        for kind in [WIN, BLIZZARD, TOPPLE, SLEIGH] {
            out.extend(self.royal_events.iter().rev().filter(recent).map(|e| e.1).filter(|e| e.kind == kind));
        }
        out.extend(self.big_throws.iter().rev().filter(recent).map(|e| e.1));
        out.truncate(MAX_EVENTS);
    }

    /// The live Queen of `team` in whole units, else (0xFFFF, 0xFFFF).
    pub fn queen_xy(&self, team: u8) -> (u16, u16) {
        self.queen_of(team).map_or((0xFFFF, 0xFFFF), |s| (self.players.x[s] as u16, self.players.y[s] as u16))
    }

    /// The slot of `team`'s Queen while it is alive with her id.
    fn queen_of(&self, team: u8) -> Option<usize> {
        let p = &self.players;
        self.royal.queen[team as usize].filter(|q| p.alive[q.slot] && p.id[q.slot] == q.id).map(|q| q.slot)
    }

    /// `s` takes her team's crown, losing a present or a suit; a conscript she replaces is a thawed Elf.
    fn make_queen(&mut self, s: usize, volunteer: bool) {
        let team = self.players.team[s];
        if let Some(old) = self.queen_of(team) {
            (self.players.role[old], self.players.out_until[old]) = (ELF, 0);
        }
        let p = &mut self.players;
        (p.role[s], p.gift[s]) = (QUEEN, false);
        self.royal.queen[team as usize] = Some(Queen { slot: s, id: p.id[s], volunteer });
    }

    /// `s` leaves or changes team: a crown she holds empties, and she is an Elf.
    fn vacate(&mut self, s: usize) {
        let team = self.players.team[s];
        if self.queen_of(team) == Some(s) {
            self.royal.queen[team as usize] = None;
            self.players.role[s] = ELF;
        }
    }

    /// Each team with an empty crown crowns its live Elf (not out) nearest the drop, ties to the lower id:
    /// one pass over the slots, and none while every crown is held.
    fn conscript(&mut self, tick: u32) {
        // A conscript who is not out and has strayed from the ring once the chasers are there hands the crown on,
        // at most once per team per hotspot period, so a sparse team's crown doesn't churn.
        let (every, mut strayed, wt) = (core().hotspot.every_ticks, [None::<usize>; TEAMS], tick.wrapping_add(self.off));
        if wt % every >= 600 {
            for t in 0..TEAMS as u8 {
                if self.handed[t as usize] == wt / every {
                    continue;
                }
                let Some(s) = self.queen_of(t).filter(|&s| self.royal.queen[t as usize].is_some_and(|q| !q.volunteer) && !self.players.is_out(s, tick)) else { continue };
                let (dx, dy) = (self.players.x[s] as f64 - self.hot.x, self.players.y[s] as f64 - self.hot.y);
                if dx * dx + dy * dy > (STRAY as f64).powi(2) {
                    self.vacate(s);
                    strayed[t as usize] = Some(s);
                }
            }
        }
        let empty: [bool; TEAMS] = std::array::from_fn(|t| self.queen_of(t as u8).is_none());
        if !empty.contains(&true) {
            return;
        }
        let (p, (hx, hy)) = (&self.players, (self.hot.x, self.hot.y));
        let mut best = [None::<(f64, u32, usize)>; TEAMS];
        for s in (0..p.alive.len()).filter(|&s| p.alive[s] && p.role[s] == ELF && empty[p.team[s] as usize] && !p.is_out(s, tick)) {
            let key = ((p.x[s] as f64 - hx).powi(2) + (p.y[s] as f64 - hy).powi(2), p.id[s]);
            let b = &mut best[p.team[s] as usize];
            if b.map_or(true, |(d, id, _)| key < (d, id)) {
                *b = Some((key.0, key.1, s));
            }
        }
        for (_, _, s) in best.into_iter().flatten() {
            self.make_queen(s, false);
        }
        // a hand-off counts only when the crown moved: a lone stray takes it straight back
        for t in 0..TEAMS {
            if strayed[t].is_some_and(|s| self.queen_of(t as u8) != Some(s)) {
                (self.handed[t], self.tele.recrown) = (wt / every, self.tele.recrown + 1);
            }
        }
    }

    /// Round end: everyone an Elf again, with no present, not out, and free to pick up.
    fn reset_roles(&mut self) {
        let p = &mut self.players;
        p.role.fill(ELF);
        p.gift.fill(false);
        p.out_until.fill(0);
        p.picked.fill(NEVER);
    }

    fn hotspot(&self, out: &mut Vec<u8>, tick: u32) {
        wire::hotspot(out, tick.wrapping_add(self.off), self.hot.x as f32, self.hot.y as f32, core().hotspot.radius as f32);
    }

    fn set_name(&mut self, slot: usize, name: String) {
        self.cards[slot] = wire::InfoCard::new(self.players.id[slot], &name);
        self.names[slot] = name;
    }

    /// The player's own TICK_END: position, flags and terrain layer after this tick.
    fn tick_end(&self, out: &mut Vec<u8>, slot: usize, tick: u32) {
        let p = &self.players;
        wire::tick_end(out, tick.wrapping_add(self.off), p.move_seq[slot], p.x[slot], p.y[slot], p.flags(slot, tick), p.layer[slot]);
    }

    /// One client message, at the tick boundary; replies go to `out`. False refuses the session: its HELLO
    /// found no free slot of the id's residue in the worker range (over 2,048 players of one residue on one worker).
    fn handle(&mut self, w: usize, slot: &mut Option<usize>, m: Msg, tick: u32, out: &mut Vec<u8>) -> bool {
        match (m, *slot) {
            (Msg::Hello(raw), None) => {
                if std::mem::take(&mut self.occ_stale) {
                    self.occ.rebuild(&self.players);
                }
                let id = self.next_id;
                let Some(s) = self.players.alloc(w, id, tick) else { return false };
                self.next_id += 1;
                self.live += 1;
                // Don't spawn into the brawl: the quietest of 8 spots away from the drop.
                let (x, y) = spawn(&mut self.rng, (self.hot.x, self.hot.y), &self.occ);
                (self.players.x[s], self.players.y[s]) = (x, y);
                self.set_name(s, names::sanitize(&raw, id));
                let team = assign_team(&self.team_n);
                self.players.team[s] = team;
                self.team_n[team as usize] += 1;
                *slot = Some(s);
                self.ranks[s] = 0; // unranked until the next ranking, not the slot's last occupant's rank
                wire::welcome(out, id, tick.wrapping_add(self.off), x, y, &self.names[s]);
                self.game_hello(out, team);
                self.hotspot(out, tick);
                self.tokens.issue(s);
                self.resume_token(out, s, false);
            }
            (Msg::Move(seq, dx, dy), Some(s)) => apply_move(&mut self.players, s, seq, dx, dy),
            (Msg::Use(seq), Some(s)) => match apply_use(&mut self.players, s, tick.wrapping_add(self.off), self.rng.f64()) {
                UseReply::Result { outcome, balance } => {
                    wire::result(out, seq, outcome, balance);
                    let id = self.players.id[s];
                    self.throws.push(Throw { slot: s, id, use_tick: tick, land: land_tick(tick, id), outcome: outcome as u8 });
                }
                UseReply::TooSoon => wire::reject(out, C_USE, 15),
            },
            (Msg::Aim(dx, dy), Some(s)) => self.players.aim[s] = (dx, dy, tick),
            (Msg::TeamPick(team), Some(s)) if team_pick_allowed(self.players.joined[s], tick, team) => self.set_team(s, team, out),
            // a team pick that also brings back merit: inside the same window, the later of the two wins
            (Msg::Resume(token), Some(s)) if token != self.tokens.of(s) && tick.wrapping_sub(self.players.joined[s]) <= TEAM_PICK_WINDOW => {
                let k = match self.tokens.take(token, tick) {
                    Some(Taken::Left(k)) => k,
                    // the old session is still open (its drop not seen yet): its merit moves over, and a crown
                    // it holds empties, so no ghost Queen keeps the team's crown until the drop is seen
                    Some(Taken::Live(o)) => {
                        self.vacate(o);
                        Kept { team: self.players.team[o], merit: std::mem::take(&mut self.players.merit[o]), round: self.round.n, name: self.names[o].clone() }
                    }
                    None => return true,
                };
                if k.round == self.round.n {
                    self.players.merit[s] = self.players.merit[s].saturating_add(k.merit);
                }
                self.set_name(s, k.name);
                self.set_team(s, k.team, out);
                self.resume_token(out, s, true);
            }
            (Msg::Crown, Some(s)) => {
                // spec 14.3: an empty or conscript crown, to a player who is not out; a conscript's own makes her a volunteer
                let held = self.royal.queen[self.players.team[s] as usize].is_some_and(|q| q.volunteer);
                if !held && !self.players.is_out(s, tick) {
                    self.make_queen(s, true);
                }
            }
            (Msg::Ping(kind), Some(s)) if ping_allowed(self.players.ping_at[s], tick, kind) => {
                self.players.ping_at[s] = tick;
                self.pings.push((s, kind));
            }
            (Msg::Layer(layer), Some(s)) => {
                if let Some((op, reason)) = apply_layer(&mut self.players, &self.map, s, layer) {
                    wire::reject(out, op, reason);
                }
            }
            _ => {} // nothing counts before HELLO (CROWN too), only the first HELLO does, and a bad TEAM_PICK, RESUME or PING is ignored
        }
        true
    }

    /// After the messages: the stocking target from the live players; movement; on the wipe tick, the
    /// winner, Fresh Snowfall, the role reset and the next round; the conscript; on a jump tick the pass
    /// moves and refills, and 600 ticks later it refills again; footprints on the post-move cells, pickups and
    /// suits (not in the truce, and not for players who are out); the grid sort, this tick's landings and hits (they need the
    /// sorted grid and set flags); deliveries (a stocking the target fell to wins at its next one); the sleigh load and drop zone;
    /// ranks; then the records. A win starts the truce at once, so nothing after it in the tick scores.
    fn advance(&mut self, tick: u32) {
        self.royal.target = stocking_target(self.live);
        let n = self.players.alive.len();
        step(&mut self.players, &self.map, 0..n);
        let (every, wt) = (core().hotspot.every_ticks, tick.wrapping_add(self.off));
        let wipe = self.round.is_end(wt);
        if wipe {
            // the truce froze the scores every client saw last; this tick's footprints open the new round
            self.winner = self.royal.won.or_else(|| leader(&self.scores.team).map(|team| Win { team, path: SNOW_DAY, id: 0 }));
            if let Some(w) = self.winner.filter(|w| w.path == SNOW_DAY) {
                self.push_royal(tick, Event { id: 0, kind: WIN, team: w.team, x: SNOW_DAY as u16, y: wt as u16 });
            }
            self.tele.end_round(self.round.n, wt - self.round.start, self.winner, self.royal.stocking, self.royal.target);
            self.paint.wipe();
            self.scores.reset();
            self.players.fresh.fill(0);
            self.players.merit.fill(0);
            self.reset_roles();
            self.royal.reset_round();
            self.round.next();
        }
        if tick % CONSCRIPT_EVERY == 0 {
            self.conscript(tick);
        }
        let jump = wt % every == 0 && wt > 0;
        if jump {
            // the pass moves first, so this tick's suits use the new one; `self.zone` is still the ring left
            self.royal.on_jump(self.zone.centre(), (self.hot.x, self.hot.y));
            self.tele.refill(tick);
        }
        if wt % every == PASS_REFILL_AT && self.royal.pass.is_some() {
            self.royal.suits = PASS_SUITS; // a second dozen for whoever walks over after the stampede (design 14.11)
            self.tele.refill(tick);
        }
        if !self.round.in_truce(wt) {
            // this tick's ring: on a jump tick `self.zone` is still the ring being left
            let ring = Zone::new(self.hot.x, self.hot.y);
            for s in 0..n {
                if !self.players.alive[s] {
                    continue;
                }
                // the timer is real time: a frozen carrier's present melts too
                if self.players.gift[s] && tick.wrapping_sub(self.players.picked[s]) >= PRESENT_MELT {
                    self.players.gift[s] = false;
                    self.tele.melts += 1;
                }
                if self.players.is_out(s, tick) {
                    continue;
                }
                let (cell, team) = (paint_cell(self.players.x[s], self.players.y[s]), self.players.team[s]);
                let (sc, fresh) = (&mut self.scores, &mut self.players.fresh[s]);
                self.paint.set(cell, team, |_, old| painted(sc, fresh, old, team + 1));
                self.pick_up_and_suit(s, &ring, tick);
            }
        }
        self.occ_stale = true;
        self.grid.sort(&self.players, tick);
        self.land_throws(tick);
        self.deliver(tick);
        // the shared Blizzard: this tick's deliveries and topples are in; the meter restarts with the round
        // not later in a truce (its first tick is fine: a winning delivery may fill the meter): leavers there would
        // shrink the target onto a frozen meter and carry the event past the wipe
        if let Some(n) = (!self.round.in_truce(wt.saturating_sub(1))).then(|| self.royal.blizzard(self.live)).flatten() {
            let sat = |v: u32| v.min(u16::MAX as u32) as u16;
            self.tele.blizzard = Some(wt - self.round.start);
            self.push_royal(tick, Event { id: self.round.n, kind: BLIZZARD, team: 0, x: sat(n), y: sat(blizzard_target(self.live)) });
        }
        // the ring Santa leaves loads the sleigh, except in a truce (a win earlier this tick starts one) or in
        // a round's first 600 ticks; then the zone follows `hot`
        if jump && self.round.loads(wt) {
            let (lead, held) = ring_leader(&self.paint, &self.zone);
            self.tele.jump(lead, &held);
            if let Some(team) = lead {
                let (old, prev) = (self.zone.centre(), self.royal.loads);
                // 3 in a row: a load for one team zeroes every rival's streak
                self.royal.loads = [0; 4];
                self.royal.loads[team as usize] = prev[team as usize] + 1;
                self.push_royal(tick, Event { id: wt / every - 1, kind: SLEIGH, team, x: old.0 as u16, y: old.1 as u16 });
                self.check_win(tick, team, 0, None, SLEIGH_RIDE);
            }
        }
        self.zone = Zone::new(self.hot.x, self.hot.y);
        if wipe || tick % SCORES_EVERY == 0 || self.board.is_empty() {
            self.rank();
        }
        self.grid.encode(&self.players, tick);
    }

    /// The PINGED frames relayed to `slot` this tick, in ping order.
    fn pinged(&self, slot: usize, out: &mut Vec<u8>) {
        let (p, at) = (&self.players, self.relays.partition_point(|r| r.0 < slot));
        for &(_, s, kind) in self.relays[at..].iter().take_while(|r| r.0 == slot) {
            ext::pinged(out, p.id[s], kind, p.team[s], p.x[s], p.y[s]);
        }
    }

    fn push_royal(&mut self, tick: u32, e: Event) {
        // one tick past the SCORES window, for a SCORES deferred a tick (SML_EXTDEFER)
        self.royal_events.retain(|o| tick.wrapping_sub(o.0) <= SCORES_EVERY);
        self.royal_events.push((tick, e));
    }

    /// After `id`'s action (0 for a sleigh load) moved `team`'s `path` meter: the round's
    /// first win ends the round 200 ticks later and pushes a WIN carrying that wipe tick.
    fn check_win(&mut self, tick: u32, team: u8, id: u32, winner: Option<usize>, path: u8) {
        if let Some(w) = self.royal.check_win(team, id, path) {
            if let Some(s) = winner {
                self.players.merit[s] = self.players.merit[s].saturating_add(MERIT_WIN);
            }
            self.round.on_win(tick.wrapping_add(self.off));
            self.push_royal(tick, Event { id: w.id, kind: WIN, team: w.team, x: w.path as u16, y: self.round.end as u16 });
        }
    }

    /// Spec 14.3 for a live player who is not out: an Elf in this tick's ring picks up a present once every
    /// 200 ticks (10 s); then a carrier within 50 units of the pass spends it on a Yeti suit while suits remain.
    fn pick_up_and_suit(&mut self, s: usize, ring: &Zone, tick: u32) {
        let (p, r, tele) = (&mut self.players, &mut self.royal, &mut self.tele);
        if p.role[s] == ELF && !p.gift[s] && (p.picked[s] == NEVER || tick.wrapping_sub(p.picked[s]) >= PICK_EVERY) && ring.holds(p.x[s], p.y[s]) {
            (p.gift[s], p.picked[s]) = (true, tick);
            tele.picks += 1;
        }
        if let Some((px, py)) = r.pass.filter(|_| r.suits > 0 && p.gift[s]) {
            let (dx, dy) = (p.x[s] - px, p.y[s] - py);
            if dx * dx + dy * dy <= PASS_RANGE * PASS_RANGE {
                (p.role[s], p.gift[s]) = (YETI, false);
                p.merit[s] = p.merit[s].saturating_add(MERIT_SUIT);
                r.suits -= 1;
                if r.suits == 0 {
                    tele.suits_out(tick);
                }
            }
        }
    }

    /// Spec 14.1: `thrower`'s snowball hits `victim`. It counts only against a player of another team who
    /// is not out and whose role the thrower's beats: a freeze, a wrap or a topple.
    fn hit(&mut self, thrower: usize, victim: usize, tick: u32) {
        let p = &mut self.players;
        let (team, foe) = (p.team[thrower], p.team[victim]);
        // a win by an earlier victim of the same splat starts the truce
        if team == foe || p.is_out(victim, tick) || !beats(p.role[thrower], p.role[victim]) || self.round.in_truce(tick.wrapping_add(self.off)) {
            return;
        }
        let carried = p.gift[victim];
        match p.role[victim] {
            ELF => {
                // a frozen Elf drops her present, so she shows code 0
                (p.out_until[victim], p.gift[victim]) = (tick + FREEZE_TICKS, false);
                p.merit[thrower] = p.merit[thrower].saturating_add(if carried { MERIT_FREEZE_CARRIER } else { MERIT_FREEZE });
            }
            YETI => {
                p.role[victim] = ELF;
                p.merit[thrower] = p.merit[thrower].saturating_add(MERIT_WRAP);
            }
            _ => {
                // a toppled Queen keeps her crown and melts
                p.out_until[victim] = tick + MELT_TICKS;
                p.merit[thrower] = p.merit[thrower].saturating_add(MERIT_TOPPLE);
                let (id, x, y) = (p.id[thrower], p.x[victim] as u16, p.y[victim] as u16);
                self.royal.crowns[team as usize] += 1;
                self.tele.topple(id);
                self.push_royal(tick, Event { id, kind: TOPPLE, team: team | foe << 4, x, y });
                self.check_win(tick, team, id, Some(thrower), SNOWDOWN);
            }
        }
    }

    /// Spec 14.3: each Queen who is not out collects the presents of her own team's carriers (not out)
    /// within 30 units: +1 stocking and +20 to the carrier, +5 to the Queen. The present that takes it to the
    /// live target wins, sealed by a volunteer Queen herself or else by its carrier, and no present after it
    /// counts (nor any in a truce).
    fn deliver(&mut self, tick: u32) {
        let target = self.royal.target;
        for team in 0..TEAMS as u8 {
            if self.round.in_truce(tick.wrapping_add(self.off)) {
                return;
            }
            let Some(q) = self.queen_of(team).filter(|&q| !self.players.is_out(q, tick)) else { continue };
            let vol = self.royal.queen[team as usize].is_some_and(|q| q.volunteer);
            let (p, stocking, tele, mut by) = (&mut self.players, &mut self.royal.stocking[team as usize], &mut self.tele, None::<(u32, usize)>);
            for_each_near(&self.grid, p.x[q], p.y[q], DELIVER_RANGE, |c, _| {
                if by.is_none() && p.team[c] == team && p.gift[c] && !p.is_out(c, tick) {
                    p.gift[c] = false;
                    p.merit[c] = p.merit[c].saturating_add(MERIT_DELIVER);
                    p.merit[q] = p.merit[q].saturating_add(MERIT_COLLECT);
                    *stocking += 1;
                    tele.vol[team as usize] += vol as u32;
                    if *stocking >= target {
                        by = Some(if vol { (p.id[q], q) } else { (p.id[c], c) });
                    }
                }
            });
            if let Some((id, s)) = by {
                self.check_win(tick, team, id, Some(s), STOCKING);
            }
        }
    }

    /// The `[game]` telemetry line: roles, carriers and players out, counted in one pass over the slots,
    /// then the royal meters with the stocking target, this round's win and the last round's winner (Snow Day
    /// included), the resume tokens held and kept for leavers, and each worker's slot high-water mark.
    fn game_line(&self, tick: u32) -> String {
        let p = &self.players;
        let (held, kept) = self.tokens.counts();
        let (mut queens, mut yetis, mut carriers, mut out) = (0, 0, 0, 0);
        for s in (0..p.alive.len()).filter(|&s| p.alive[s]) {
            queens += (p.role[s] == QUEEN) as u32;
            yetis += (p.role[s] == YETI) as u32;
            carriers += p.gift[s] as u32;
            out += p.is_out(s, tick) as u32;
        }
        let r = &self.royal;
        let list = |a: [u32; TEAMS]| a.map(|v| v.to_string()).join(",");
        let win = |w: Option<Win>| w.map_or("-".into(), |w| format!("{}:{}", w.team, ["snowdown", "stocking", "sleigh", "snowday"][w.path as usize]));
        format!(
            "[game] tick={tick} round={} rt={} queens={queens} yetis={yetis} carriers={carriers} out={out} stocking={} target={} crowns={} loads={} suits={} won={} last={} tokens={held}/{kept} hi={} off={}{}",
            self.round.n,
            tick.wrapping_add(self.off).saturating_sub(self.round.start),
            list(r.stocking),
            r.target,
            list(r.crowns),
            list(r.loads),
            r.suits,
            win(r.won),
            win(self.winner),
            p.hi.iter().map(|h| h.to_string()).collect::<Vec<_>>().join(","),
            self.off,
            self.tele.fields(),
        )
    }

    /// Ranks by points (Fresh Tracks / 10 plus merit), and the ROUND_BOARD of the top 10 (ties to the lower id).
    fn rank(&mut self) {
        let (p, pts, top) = (&self.players, &mut self.pts, &mut self.top);
        pts.clear();
        pts.extend((0..p.alive.len()).map(|s| p.points(s)));
        ranks(pts, &p.alive, &mut self.sorted_pts, &mut self.ranks);
        let key = |&s: &usize| (std::cmp::Reverse(pts[s]), p.id[s]);
        top.clear();
        top.extend((0..p.alive.len()).filter(|&s| p.alive[s]));
        if top.len() > BOARD {
            top.select_nth_unstable_by_key(BOARD - 1, key);
            top.truncate(BOARD);
        }
        top.sort_unstable_by_key(key);
        let rows: Vec<(&str, u8, u32)> = top.iter().map(|&s| (self.names[s].as_str(), p.team[s], pts[s])).collect();
        self.board.clear();
        ext::round_board(&mut self.board, self.round.n, &rows);
    }

    /// Lands the throws due at `tick`, in USE order, so a landing sees the hits (and a win) of the ones before it.
    fn land_throws(&mut self, tick: u32) {
        let mut q = std::mem::take(&mut self.throws);
        q.retain(|t| {
            if t.land > tick {
                return true;
            }
            self.land(t, tick);
            false
        });
        self.throws = q;
    }

    /// One landing, from the thrower's current position. A thrower who left or is out lands nothing at all.
    fn land(&mut self, t: &Throw, tick: u32) {
        let (p, s) = (&mut self.players, t.slot);
        if !p.alive[s] || p.id[s] != t.id || p.is_out(s, tick) {
            return;
        }
        // freshness counts from the USE; an AIM after it (say later in the same message) is age 0
        let (ax, ay, at) = p.aim[s];
        let aim = (at != NEVER && t.use_tick.saturating_sub(at) <= AIM_FRESH).then_some((ax, ay));
        let enemy = nearest_enemy(&self.grid, p, s);
        let ((x, y), octant) = landing((p.x[s], p.y[s]), aim, enemy.map(|e| (p.x[e], p.y[e])), self.rng.f64() as f32);
        let team = p.team[s];
        p.throw_flags[s] = throw_flags(team, t.outcome + 1, octant);
        p.throw_until[s] = tick + THROW_HOLD;
        if t.outcome >= 4 {
            // Avalanche or Snowmageddon: a SCORES event, truce or not
            if self.big_throws.len() == MAX_EVENTS {
                self.big_throws.pop_front();
            }
            self.big_throws.push_back((tick, Event { id: t.id, kind: t.outcome + 1, team, x: x as u16, y: y as u16 }));
        }
        if self.round.in_truce(tick.wrapping_add(self.off)) {
            return;
        }
        let r = SPLAT_R[t.outcome as usize];
        let (sc, fresh) = (&mut self.scores, &mut p.fresh[s]);
        self.paint.splat(x, y, r, team, |_, old| painted(sc, fresh, old, team + 1));
        // spec 14.2: an unaimed throw hits the enemy it lands on; an aimed one landing within 80 units hits
        // everyone in its splat (`hit` keeps the enemies it beats)
        let (dx, dy) = (x - p.x[s], y - p.y[s]);
        match (aim, enemy) {
            (None, Some(e)) => self.hit(s, e, tick),
            (Some(_), _) if dx * dx + dy * dy <= EFFECT_RANGE * EFFECT_RANGE => {
                let mut near = std::mem::take(&mut self.near);
                for_each_near(&self.grid, x, y, r as f32 * PAINT_CELL, |v, _| near.push(v));
                for &v in &near {
                    self.hit(s, v, tick);
                }
                near.clear();
                self.near = near;
            }
            _ => {}
        }
    }
}

/// Phase 2 (worker 0 alone): the hotspot period of `tick` first, so a join on a period's first tick gets
/// the new HOTSPOT; then every worker's leaves and client messages in arrival order; then `advance`; then
/// the PING relays from this tick's positions; and every 100 ticks the `[game]` line, handed to the stats
/// thread to print.
pub(crate) fn apply(g: &mut Game, workers: &mut [&mut Vec<Session>], tick: u32, stats: &Stats) {
    g.hot.seek((tick.wrapping_add(g.off) / core().hotspot.every_ticks) as u64, &g.map);
    let mut out = Vec::new();
    for (w, sess) in workers.iter_mut().enumerate() {
        for s in sess.iter_mut() {
            match s.st {
                St::Closing => {
                    if let Some(slot) = s.slot.take() {
                        g.vacate(slot);
                        g.team_n[g.players.team[slot] as usize] -= 1;
                        g.players.free(slot, tick);
                        g.live -= 1;
                        let k = Kept { team: g.players.team[slot], merit: g.players.merit[slot], round: g.round.n, name: std::mem::take(&mut g.names[slot]) };
                        g.tokens.leave(slot, tick, k);
                    }
                    s.st = St::Free;
                }
                St::Open if !s.inbox.is_empty() => {
                    out.clear();
                    for m in s.inbox.drain(..) {
                        if !g.handle(w, &mut s.slot, m, tick, &mut out) {
                            s.st = St::Refused;
                        }
                    }
                    if !out.is_empty() {
                        s.out.push(&out);
                    }
                }
                _ => {}
            }
        }
    }
    g.advance(tick);
    relay(&g.grid, &g.players, &mut g.pings, &mut g.relays);
    if tick % 100 == 0 {
        stats.push_game_line(&g.game_line(tick));
    }
    if let Some(e) = g.tele.ended.take() {
        stats.push_game_line(&e.line());
    }
}

/// `send` times view and pack on one client in this many and scales up.
const TIME_EVERY: usize = 16;

#[derive(Default)]
pub(crate) struct SendScratch {
    view: ViewOut,
    frames: Vec<u8>,
    tick_end: Vec<u8>,
    events: Vec<Event>,
    /// This client's due reliable messages (`RelOut::due`).
    due: Vec<(u32, std::ops::Range<usize>)>,
    /// This tick's MINIMAP frame, the same for every player: built once per worker per tick.
    minimap: Vec<u8>,
    minimap_tick: Option<u32>,
    /// SML_EXTDEFER: this tick's extension pushes wait a tick (`server::worker`), and last tick's go out now.
    pub defer_ext: bool,
    pub deferred_ext: bool,
}

/// Phase 3 (each worker, its own sessions): HOTSPOT on a period's first tick, LEAVE and INFO from the
/// visibility pass, the extension pushes due for this player (`ext::due`) and PINGEDs, then due reliable messages,
/// STATE records and TICK_END, sent as soon as each client is built (`sendmmsg` every 32 clients). `sess`
/// is worker `w`'s whole table or one chunk of it (`server::send_phase`); a client whose reliable backlog
/// is over the limit is marked Refused for its worker's next ingest to close, so `send` never touches the
/// address map. Whatever an EAGAIN leaves queued is dropped at the end, so no message outlives the call;
/// with `hold`, nothing is flushed and every message waits in `net.batches` for `flush_held`.
/// Returns the phase's time split: flushes are timed exactly, view and pack on every `TIME_EVERY`th client.
#[allow(clippy::too_many_arguments)]
pub(crate) fn send<'a>(net: &mut Net, g: &Game, sess: impl Iterator<Item = &'a mut Session>, w: usize, tick: u32, x: &mut SendScratch, stats: &Stats, hold: bool) -> SendSplit {
    let p = &g.players;
    let mut built = 0;
    let mut sp = SendSplit::default();
    // summed here and added to `stats` once per tick: an atomic add per client would move the shared Stats
    // cache line between the workers' cores every client
    let (mut bytes, mut pkts, mut resends, mut ext, mut info, mut leave, mut errs) = (0, 0, 0, 0, 0, 0, SendStats::default());
    let (defer, deferred) = (x.defer_ext, x.deferred_ext);
    let wt = tick.wrapping_add(g.off);
    for s in sess {
        let Some(slot) = s.slot.filter(|_| s.st == St::Open) else { continue };
        debug_assert!(slot - w * SLOTS_PER_WORKER < SLOTS_PER_WORKER);
        let joined_now = p.joined[slot] == tick;
        x.frames.clear();
        if wt % core().hotspot.every_ticks == 0 && !joined_now {
            g.hotspot(&mut x.frames, tick); // joiners already got this period's in their WELCOME bundle
        }
        let timed = built % TIME_EVERY == 0;
        let t = if timed { now_ns() } else { 0 };
        view(tick, slot, p, &g.grid, &mut x.view);
        let tv = if timed { now_ns() } else { 0 };
        sp.records += x.view.nrec as u64;
        sp.spans += x.view.spans.len() as u64;
        let at = x.frames.len();
        for ids in x.view.leaves.chunks(LEAVE_IDS) {
            wire::leave(&mut x.frames, wt, ids);
        }
        let leave_end = x.frames.len();
        wire::infos(&mut x.frames, &g.cards, &x.view.info);
        (leave, info) = (leave + (leave_end - at) as u64, info + (x.frames.len() - leave_end) as u64);
        let (id, ext_at) = (p.id[slot], x.frames.len());
        // a deferred push is sent with its own tick's event window, so no SCORES event is skipped
        let ext_due = |k| {
            if defer {
                None
            } else if due(k, tick, id) {
                Some(tick)
            } else if deferred && due(k, tick.wrapping_sub(1), id) {
                Some(tick.wrapping_sub(1))
            } else {
                None
            }
        };
        if let Some(at) = ext_due(SCORES) {
            g.events(at, &mut x.events);
            let team = p.team[slot];
            let r = &g.royal;
            let f = ext::ScoresFrame {
                tick: wt,
                territory: &g.scores.team,
                players: &g.team_n,
                stocking: &r.stocking,
                target: r.target,
                crowns_loads: r.crowns_loads(),
                pass: r.pass_byte(team),
                win: r.win_byte(),
                queen: g.queen_xy(team),
                points: p.points(slot),
                rank: g.ranks[slot],
            };
            ext::scores(&mut x.frames, &f, &x.events);
        }
        if ext_due(PAINT_WINDOW).is_some() {
            let (cx, cy) = ext::window_origin(p.x[slot], p.y[slot]);
            ext::paint_window(&mut x.frames, wt, &g.paint, cx, cy);
        }
        if ext_due(MINIMAP).is_some() {
            if x.minimap_tick != Some(tick) {
                x.minimap.clear();
                ext::minimap(&mut x.minimap, wt, &g.paint);
                x.minimap_tick = Some(tick);
            }
            x.frames.extend_from_slice(&x.minimap);
        }
        if ext_due(ROUND_BOARD).is_some() {
            x.frames.extend_from_slice(&g.board);
        }
        g.pinged(slot, &mut x.frames);
        ext += (x.frames.len() - ext_at) as u64;
        if !x.frames.is_empty() {
            s.out.push(&x.frames);
        }
        if s.out.over_limit() {
            s.st = St::Refused; // the client stopped acking
            continue;
        }
        s.out.due(tick, DUE_BUDGET, &mut x.due);
        resends += x.due.iter().filter(|d| d.0 <= s.max_sent).count() as u64;
        s.max_sent = x.due.last().map_or(s.max_sent, |d| d.0.max(s.max_sent));
        x.tick_end.clear();
        g.tick_end(&mut x.tick_end, slot, tick);
        let hdr = Hdr { session: s.sid, ack: s.inp.ack(), tick: wt, rel_next: s.out.rel_next() };
        let pk = net.batches[s.sock].push_packed(&s.name, |b| pack_tick(b, &hdr, &x.due, s.out.bodies(), g.grid.recs(), &x.view.spans, x.view.nrec, &x.tick_end));
        bytes += pk.len as u64;
        pkts += pk.nseg as u64;
        if timed {
            sp.view += (tv - t) * TIME_EVERY as u64;
            sp.pack += (now_ns() - tv) * TIME_EVERY as u64;
        }
        built += 1;
        if !hold && built % FLUSH_EVERY == 0 {
            let t = now_ns();
            flush(net, &mut errs);
            sp.flush += now_ns() - t;
        }
    }
    let t = now_ns();
    if !hold {
        flush(net, &mut errs);
        net.batches.iter_mut().for_each(SendBatch::clear);
    }
    sp.flush += now_ns() - t;
    for (c, n) in [(&stats.tx_bytes, bytes), (&stats.tx_pkts, pkts), (&stats.resends, resends), (&stats.ext_bytes, ext), (&stats.info_bytes, info), (&stats.leave_bytes, leave)] {
        if n > 0 {
            c.fetch_add(n, Relaxed);
        }
    }
    count_errs(stats, &errs);
    sp
}

/// Sends what `send` held in `net` and drops whatever an EAGAIN leaves, as `send` does at its end.
pub(crate) fn flush_held(net: &mut Net, stats: &Stats) {
    let mut errs = SendStats::default();
    flush(net, &mut errs);
    net.batches.iter_mut().for_each(SendBatch::clear);
    count_errs(stats, &errs);
}

fn count_errs(stats: &Stats, errs: &SendStats) {
    for (c, n) in [(&stats.eagain, errs.eagain), (&stats.other_err, errs.other_err), (&stats.gso_fallback, errs.gso_fallback)] {
        if n > 0 {
            c.fetch_add(n as u64, Relaxed);
        }
    }
}

/// Sends every socket's queue, adding its errors to `errs`.
fn flush(net: &mut Net, errs: &mut SendStats) {
    for (b, s) in net.batches.iter_mut().zip(&net.socks) {
        let r = b.flush(s);
        errs.eagain += r.eagain;
        errs.other_err += r.other_err;
        errs.gso_fallback += r.gso_fallback;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::game::{land_tick, paint_cell, throw_flags, Queen, Round, Win, KEEP_TICKS, PAINT};
    use crate::grid::cell_of;
    use crate::players::YETI;

    const MAP: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../terrain.txt");

    fn game() -> Game {
        Game::new(Players::new(1), 42, 7, TerrainMap::open())
    }

    /// A game whose round holds `tick` on the schedule with no wins: warm-up 0..600, then 6,000 ticks each.
    fn game_at(tick: u32) -> Game {
        let mut g = game();
        while g.round.end <= tick {
            g.round.next();
        }
        g
    }

    /// Applies one message as phase 2 would; returns the reply frames.
    fn msg(g: &mut Game, s: usize, m: Msg, tick: u32) -> Vec<u8> {
        let mut out = Vec::new();
        g.handle(0, &mut Some(s), m, tick, &mut out);
        out
    }

    fn join(g: &mut Game, tick: u32, at: (f32, f32)) -> usize {
        let mut slot = None;
        g.handle(0, &mut slot, Msg::Hello(b"t".to_vec()), tick, &mut Vec::new());
        let s = slot.unwrap();
        (g.players.x[s], g.players.y[s]) = at;
        s
    }

    /// The flags byte of `s` in this tick's encoded STATE records.
    fn rec_flags(g: &Game, s: usize) -> u8 {
        let p = &g.players;
        let i = g.grid.run(cell_of(p.x[s], p.y[s]), s % 4).find(|&i| g.grid.slot(i) == s).unwrap();
        g.grid.recs()[i][12]
    }

    #[test]
    fn footprint_paints_post_move_cell() {
        let mut g = game();
        let a = join(&mut g, 0, (5020.0, 5012.5));
        msg(&mut g, a, Msg::Move(1, 1.0, 0.0), 0);
        g.advance(0);
        assert_eq!(g.players.x[a], 5025.0);
        assert_eq!(g.paint.get(paint_cell(5025.0, 5012.5)), g.players.team[a] + 1);
        assert_eq!(g.paint.get(paint_cell(5020.0, 5012.5)), 0, "the pre-move cell stays snow");
    }

    #[test]
    fn flags_layout_and_hold() {
        let mut g = game();
        join(&mut g, 0, (1000.0, 1000.0));
        let a = join(&mut g, 0, (5000.0, 5000.0));
        assert_eq!(g.players.team[a], 1);
        msg(&mut g, a, Msg::Aim(0, -50), 0); // octant 6
        let out = msg(&mut g, a, Msg::Use(1), 0);
        let outcome = u16::from_le_bytes([out[7], out[8]]) as u8; // RESULT: u16 len, op, u32 seq, u16 outcome
        let land = land_tick(0, g.players.id[a]);
        assert_eq!(land, 2);
        let thrown = throw_flags(1, outcome + 1, 6);
        assert_eq!(thrown & 3, 1);
        let idle = 1; // a plain team-1 Elf: the bare team byte (the first conscript after tick 0 is at 20)
        for t in 1..=land + 4 {
            g.advance(t);
            let want = if (land..land + 4).contains(&t) { thrown } else { idle };
            assert_eq!((g.players.flags(a, t), rec_flags(&g, a)), (want, want), "tick {t}");
        }
    }

    #[test]
    fn landing_rules_aim_older_than_20_ticks_ignored() {
        let mut g = game();
        let a = join(&mut g, 0, (5000.0, 5000.0));
        let b = join(&mut g, 0, (5000.0, 5040.0)); // an enemy 40 units toward +y
        assert_eq!((g.players.team[a], g.players.team[b]), (0, 1));
        let throw = |g: &mut Game, seq: u32, use_tick: u32| {
            msg(g, a, Msg::Use(seq), use_tick);
            let land = land_tick(use_tick, g.players.id[a]);
            (use_tick..=land).for_each(|t| g.advance(t));
            g.players.flags(a, land) >> 5
        };
        // aimed 20 ticks before the USE: lands 120 along +x
        msg(&mut g, a, Msg::Aim(120, 0), 0);
        assert_eq!(throw(&mut g, 1, 20), 0);
        assert_eq!(g.paint.get(paint_cell(5120.0, 5000.0)), 1);
        // aimed 21 ticks before: ignored, so onto the enemy, over its own footprint
        msg(&mut g, a, Msg::Aim(120, 0), 20);
        assert_eq!(throw(&mut g, 2, 41), 2);
        assert_eq!(g.paint.get(paint_cell(5000.0, 5040.0)), 1);
    }

    #[test]
    fn teams_auto_assign_pick_window_and_leave() {
        let mut g = game();
        let s: Vec<usize> = (0..5).map(|_| join(&mut g, 10, (0.0, 0.0))).collect();
        assert_eq!(s.iter().map(|&s| g.players.team[s]).collect::<Vec<_>>(), [0, 1, 2, 3, 0]);
        // a bad team or a pick after the window is ignored silently, and nothing panics
        for (team, tick) in [(4, 10), (255, 50), (2, 111)] {
            assert!(msg(&mut g, s[0], Msg::TeamPick(team), tick).is_empty());
            assert_eq!(g.players.team[s[0]], 0);
        }
        // an accepted pick is answered with a GAME_HELLO naming the new team
        let mut want = Vec::new();
        crate::ext::game_hello(&mut want, 42, 600, 0, 3);
        assert_eq!(msg(&mut g, s[0], Msg::TeamPick(3), 110), want);
        assert_eq!((g.players.team[s[0]], g.team_n), (3, [1, 1, 1, 2]));
        // a leaver frees its team's place for the next join
        let mut sess = vec![Session::new(St::Closing, 0, ([127, 0, 0, 1], 1).into(), 0, 0, 111)];
        sess[0].slot = Some(s[1]);
        apply(&mut g, &mut [&mut sess], 111, &Stats::default());
        assert_eq!(g.team_n, [1, 0, 1, 2]);
        let next = join(&mut g, 112, (0.0, 0.0));
        assert_eq!(g.players.team[next], 1);
    }

    /// The opcodes of the frames in `out`.
    fn ops(out: &[u8]) -> Vec<u8> {
        let (mut v, mut at) = (vec![], 0);
        while at < out.len() {
            v.push(out[at + 2]);
            at += 2 + u16::from_le_bytes([out[at], out[at + 1]]) as usize;
        }
        v
    }

    #[test]
    fn join_bundle_ends_with_a_resume_token() {
        let mut g = game();
        let (mut slot, mut out) = (None, vec![]);
        g.handle(0, &mut slot, Msg::Hello(b"t".to_vec()), 0, &mut out);
        assert_eq!(ops(&out), [tide::proto::S_WELCOME, ext::GAME_HELLO, tide::proto::S_HOTSPOT, ext::RESUME_TOKEN]);
        let (s, mut want) = (slot.unwrap(), vec![]);
        ext::resume_token(&mut want, g.tokens.of(s), false);
        assert!(out.ends_with(&want) && g.tokens.of(s) != 0);
    }

    #[test]
    fn resume_restores_team_merit_and_name() {
        let mut g = game_at(1000);
        let a = join_team(&mut g, 1000, (1000.0, 1000.0), 2);
        (g.players.merit[a], g.names[a]) = (130, "Ann".into());
        let tok = g.tokens.of(a);
        leave(&mut g, a, 1001);
        let b = join(&mut g, 1100, (9000.0, 9000.0));
        assert_eq!(g.players.team[b], 0);
        let mut want = vec![];
        crate::ext::game_hello(&mut want, 42, 6000, 600, 2);
        crate::ext::resume_token(&mut want, g.tokens.of(b), true);
        assert_eq!(msg(&mut g, b, Msg::Resume(tok), 1101), want, "GAME_HELLO with the team, then b's own token again");
        assert_eq!((g.players.team[b], g.players.merit[b], g.names[b].as_str(), g.team_n), (2, 130, "Ann", [0, 0, 1, 0]));
        let (mut card, mut frame) = (vec![], vec![]);
        wire::infos(&mut card, &g.cards, &[b]);
        wire::info(&mut frame, g.players.id[b], "Ann");
        assert_eq!(card, frame, "her INFO has the restored name");
        assert!(msg(&mut g, b, Msg::Resume(tok), 1102).is_empty(), "spent");
        // a later TEAM_PICK inside the window still moves her
        msg(&mut g, b, Msg::TeamPick(1), 1103);
        assert_eq!((g.players.team[b], g.players.merit[b]), (1, 130));
    }

    #[test]
    fn resume_only_in_the_pick_window_and_merit_only_in_its_round() {
        let mut g = game_at(1000);
        let a = join_team(&mut g, 1000, (1000.0, 1000.0), 3);
        g.players.merit[a] = 50;
        let tok = g.tokens.of(a);
        leave(&mut g, a, 1000);
        let b = join(&mut g, 1000, (9000.0, 9000.0));
        assert!(msg(&mut g, b, Msg::Resume(tok), 1000 + TEAM_PICK_WINDOW + 1).is_empty(), "after the window");
        assert!(msg(&mut g, b, Msg::Resume(tok ^ 1), 1001).is_empty(), "a wrong token");
        assert_eq!((g.players.team[b], g.players.merit[b]), (0, 0));
        // the token survived both; in the next round it brings the team back but not the merit
        g.round.next();
        let c = join(&mut g, 1200, (5000.0, 9000.0));
        assert!(!msg(&mut g, c, Msg::Resume(tok), 1200).is_empty());
        assert_eq!((g.players.team[c], g.players.merit[c]), (3, 0));
        // 120 s after a leave the token is gone
        let d = join(&mut g, 1300, (9000.0, 5000.0));
        let tok = g.tokens.of(d);
        leave(&mut g, d, 1300);
        let e = join(&mut g, 1301 + KEEP_TICKS, (9000.0, 1000.0));
        assert!(msg(&mut g, e, Msg::Resume(tok), 1301 + KEEP_TICKS).is_empty());
    }

    #[test]
    fn resume_from_a_session_not_yet_dropped_moves_its_merit() {
        let mut g = game_at(1000);
        let a = join_team(&mut g, 1000, (1000.0, 1000.0), 1);
        g.players.merit[a] = 70;
        g.make_queen(a, true);
        let tok = g.tokens.of(a);
        let b = join(&mut g, 1010, (9000.0, 9000.0));
        let own = g.tokens.of(b);
        assert!(msg(&mut g, b, Msg::Resume(own), 1011).is_empty(), "her own token does nothing");
        assert!(!msg(&mut g, b, Msg::Resume(tok), 1011).is_empty());
        assert_eq!((g.players.team[b], g.players.merit[b], g.players.merit[a], g.team_n), (1, 70, 0, [0, 2, 0, 0]));
        assert_eq!((g.queen_of(1), g.players.role[a]), (None, ELF), "the old session's crown empties: no ghost Queen");
        // the browser sends CROWN once it is back as a volunteer Queen: b is crowned on her old team, a stays an Elf
        msg(&mut g, b, Msg::Crown, 1012);
        assert_eq!((g.royal.queen[1], g.players.role[b], g.players.role[a]), (Some(Queen { slot: b, id: g.players.id[b], volunteer: true }), QUEEN, ELF));
        // the old session's drop keeps nothing, and b's token is unchanged
        leave(&mut g, a, 1012);
        let c = join(&mut g, 1013, (5000.0, 9000.0));
        assert!(msg(&mut g, c, Msg::Resume(tok), 1013).is_empty());
        assert_eq!(g.tokens.of(b), own);
    }

    /// The browser's join bundle: HELLO, TEAM_PICK and RESUME in one session's inbox all take effect in the
    /// join's tick, so after one apply the team (the token's: it comes after the pick), merit, team counts and
    /// the TICK_END flags are right. Beside it a HELLO with only a TEAM_PICK gets the picked team.
    #[test]
    fn join_bundle_applies_in_one_tick() {
        let mut g = game_at(1000);
        let a = join_team(&mut g, 1000, (1000.0, 1000.0), 2);
        g.players.merit[a] = 130;
        let tok = g.tokens.of(a);
        leave(&mut g, a, 1001);
        assert_eq!(g.team_n, [0; 4]);
        let mut sess: Vec<Session> = (0..2).map(|i| Session::new(St::Open, i, ([127, 0, 0, 1], 1).into(), 0, 0, 1100)).collect();
        sess[0].inbox.extend([Msg::Hello(b"t".to_vec()), Msg::TeamPick(1), Msg::Resume(tok)]);
        sess[1].inbox.extend([Msg::Hello(b"u".to_vec()), Msg::TeamPick(3)]);
        apply(&mut g, &mut [&mut sess], 1100, &Stats::default());
        let (b, c) = (sess[0].slot.unwrap(), sess[1].slot.unwrap());
        let p = &g.players;
        assert_eq!((p.team[b], p.merit[b], p.flags(b, 1100) & 3), (2, 130, 2));
        assert_eq!((p.team[c], p.merit[c], p.flags(c, 1100) & 3), (3, 0, 3));
        assert_eq!(g.team_n, [0, 0, 1, 1]);
    }

    /// With every slot of the next id's residue taken, phase 2 refuses a HELLO: the session is marked for the
    /// next ingest's BYE, gets nothing queued and uses up no id, and a player already in plays on.
    #[test]
    fn hello_with_no_free_slot_is_refused() {
        let mut g = game();
        let mut sess: Vec<Session> = (0..2).map(|i| Session::new(St::Open, i, ([127, 0, 0, 1], 1).into(), 0, 0, 10)).collect();
        sess[0].inbox.push(Msg::Hello(b"in".to_vec()));
        apply(&mut g, &mut [&mut sess], 10, &Stats::default());
        let a = sess[0].slot.unwrap();
        g.players.x[a] = 5000.0;
        while g.players.alloc(0, g.next_id, 10).is_some() {}
        let (live, next) = (g.live, g.next_id);
        sess[0].inbox.push(Msg::Move(1, 1.0, 0.0));
        sess[1].inbox.extend([Msg::Hello(b"late".to_vec()), Msg::Crown, Msg::Hello(b"again".to_vec())]);
        apply(&mut g, &mut [&mut sess], 11, &Stats::default());
        assert!(sess[1].st == St::Refused && sess[1].slot.is_none() && sess[1].out.bodies().is_empty());
        assert_eq!((g.live, g.next_id), (live, next));
        assert!(sess[0].st == St::Open);
        assert_eq!(g.players.x[a], 5005.0);
        // a refused session sits out phase 2 until the ingest drops it
        apply(&mut g, &mut [&mut sess], 12, &Stats::default());
        assert!(sess[1].st == St::Refused && g.players.x[a] == 5010.0);
    }

    fn painted_cells(g: &Game) -> Vec<usize> {
        (0..PAINT * PAINT).filter(|&c| g.paint.get(c) != 0).collect()
    }

    /// Phase 2 for `ticks`, with no sessions.
    fn run(g: &mut Game, ticks: std::ops::Range<u32>) {
        let stats = Stats::default();
        ticks.for_each(|t| apply(g, &mut [], t, &stats));
    }

    /// Paint counts before the truce; in the truce nothing paints and scores and Fresh Tracks freeze,
    /// while USE still answers and throws still show; at 6600 the frozen leader wins, then Fresh Snowfall.
    #[test]
    fn wipe_at_round_end_resets_paint_scores_fresh() {
        let mut g = game_at(6300);
        let a = join(&mut g, 6300, (2012.5, 2012.5));
        let b = join(&mut g, 6300, (8012.5, 8012.5));
        assert_eq!((g.players.team[a], g.players.team[b]), (0, 1));
        msg(&mut g, a, Msg::Move(1, 1.0, 0.0), 6300);
        run(&mut g, 6300..6400);
        let (cells, frozen, fresh) = (painted_cells(&g), g.scores.team, g.players.fresh.clone());
        assert_eq!(fresh[a], 21, "a converted the cells of its 500-unit walk");
        assert_eq!(fresh[b], 1);
        assert!(frozen[0] >= 21 && frozen[1] == 1 && frozen[2..] == [0, 0], "{frozen:?}");

        run(&mut g, 6400..6450);
        let reply = msg(&mut g, b, Msg::Use(1), 6450);
        assert_eq!(reply[2], tide::proto::S_RESULT, "USE answers in the truce");
        let balance = g.players.balance[b];
        assert!(balance > 0);
        let land = land_tick(6450, g.players.id[b]);
        run(&mut g, 6450..land + 1);
        assert_ne!(g.players.flags(b, land) >> 2 & 7, 0, "the throw still shows");
        run(&mut g, land + 1..6600);
        assert_ne!(g.players.x[a], 2512.5, "a kept walking");
        assert_eq!((painted_cells(&g), g.scores.team, &g.players.fresh), (cells, frozen, &fresh), "truce froze it all");

        run(&mut g, 6600..6601);
        assert_eq!(g.winner, Some(Win { team: 0, path: SNOW_DAY, id: 0 }), "the frozen leader wins Snow Day");
        let mut ev = Vec::new();
        g.events(6600, &mut ev);
        assert_eq!(ev, [Event { id: 0, kind: WIN, team: 0, x: SNOW_DAY as u16, y: 6600 }]);
        let (ca, cb) = (paint_cell(g.players.x[a], g.players.y[a]), paint_cell(g.players.x[b], g.players.y[b]));
        // only tick 6600's own footprints, the first paint of round 2
        assert_eq!(painted_cells(&g), [ca.min(cb), ca.max(cb)]);
        assert_eq!(g.scores.team, [1, 1, 0, 0]);
        assert_eq!((g.players.fresh[a], g.players.fresh[b]), (1, 1));
        assert_eq!(g.players.balance[b], balance, "balances are never reset");
    }

    /// On a jump tick the ring Santa leaves loads the sleigh of its leader (a SCORES event for the 40 ticks
    /// after it), and the pass moves to the midpoint of the two drops.
    #[test]
    fn sleigh_scores_departing_ring() {
        let mut g = game_at(1190);
        let (mut h0, mut h1) = (HotspotPath::new(42, &g.map), HotspotPath::new(42, &g.map));
        h0.seek(0, &g.map);
        h1.seek(1, &g.map);
        let a = join(&mut g, 1190, (h0.x as f32, h0.y as f32));
        let b = join(&mut g, 1190, (h1.x as f32, h1.y as f32));
        assert_eq!((g.players.team[a], g.players.team[b]), (0, 1));
        run(&mut g, 1190..1201);
        assert_eq!(g.royal.loads, [1, 0, 0, 0]);
        assert_eq!(g.scores.team, [1, 1, 0, 0], "plain cell counts");
        let mut ev = Vec::new();
        g.events(1239, &mut ev);
        assert_eq!(ev, [Event { id: 0, kind: SLEIGH, team: 0, x: h0.x as u16, y: h0.y as u16 }]);
        g.events(1240, &mut ev);
        assert!(ev.is_empty(), "the next SCORES window no longer holds it");
        assert_eq!(g.royal.pass, Some((((h0.x + h1.x) / 2.0) as f32, ((h0.y + h1.y) / 2.0) as f32)));
        assert_eq!(g.royal.suits, 12);
    }

    /// Paints `cells` cells of `team` (0-based) around hotspot `k`, the ring Santa leaves at jump k + 1.
    fn paint_ring(g: &mut Game, k: u32, team: u8, cells: u32, dx0: f32) {
        let mut h = HotspotPath::new(42, &g.map);
        h.seek(k as u64, &g.map);
        for i in 0..cells {
            g.paint.set(paint_cell(h.x as f32 + dx0 + i as f32 * 25.0, h.y as f32), team, |_, _| {});
        }
    }

    #[test]
    fn sleigh_win_on_third_load() {
        let mut g = game_at(1190);
        g.royal.loads[1] = 1; // a rival's load before the streak starts
        for k in 0..3 {
            paint_ring(&mut g, k, 0, 3, 0.0);
        }
        run(&mut g, 1190..1201);
        assert_eq!(g.royal.loads, [1, 0, 0, 0], "first load; the rival's is gone");
        run(&mut g, 1201..2401);
        assert_eq!(g.royal.loads, [2, 0, 0, 0]);
        assert_eq!(g.royal.won, None);
        run(&mut g, 2401..3601);
        assert_eq!(g.royal.loads, [3, 0, 0, 0], "every rival is at 0 after the winning load");
        assert_eq!(g.royal.won, Some(Win { team: 0, path: SLEIGH_RIDE, id: 0 }));
        let mut ev = Vec::new();
        g.events(3639, &mut ev);
        assert!(ev.contains(&Event { id: 0, kind: WIN, team: 0, x: 2, y: 3800 }), "{ev:?}");
    }

    #[test]
    fn sleigh_tie_keeps_streak() {
        let mut g = game_at(1190);
        g.royal.loads = [2, 1, 0, 0];
        run(&mut g, 1190..1201);
        assert_eq!(g.royal.loads, [2, 1, 0, 0], "an empty ring loads nobody and resets nobody");
        // a true tie: teams 0 and 1 hold 2 cells each in the departing ring
        paint_ring(&mut g, 1, 0, 2, 0.0);
        paint_ring(&mut g, 1, 1, 2, -100.0);
        run(&mut g, 2390..2401);
        assert_eq!(g.royal.loads, [2, 1, 0, 0], "a tied ring changes no streak");
    }

    #[test]
    fn sleigh_rival_resets_streak() {
        let mut g = game_at(1190);
        let mut h0 = HotspotPath::new(42, &g.map);
        h0.seek(0, &g.map);
        let b = join_team(&mut g, 1190, (h0.x as f32, h0.y as f32), 1);
        assert_eq!(g.players.team[b], 1);
        g.royal.loads = [2, 0, 1, 0];
        run(&mut g, 1190..1201);
        assert_eq!(g.royal.loads, [0, 1, 0, 0], "team 1 takes a load, every rival is back to 0");
    }

    fn seed(g: &mut Game) {
        let e = |id, kind| Event { id, kind, team: 0, x: 0, y: 0 };
        g.royal_events = vec![(100, e(100, WIN)), (101, e(101, TOPPLE)), (102, e(102, TOPPLE)), (103, e(103, SLEIGH))];
        g.big_throws = [(104, e(104, 5)), (105, e(105, 6))].into();
    }

    #[test]
    fn events_priority() {
        let mut g = game();
        seed(&mut g);
        let (mut ev, ids) = (Vec::new(), |ev: &[Event]| ev.iter().map(|e| (e.kind, e.id)).collect::<Vec<_>>());
        g.events(105, &mut ev);
        assert_eq!(ids(&ev), [(WIN, 100), (TOPPLE, 102), (TOPPLE, 101)]);
        g.royal_events.retain(|e| e.1.kind == SLEIGH);
        g.events(105, &mut ev);
        assert_eq!(ids(&ev), [(SLEIGH, 103), (6, 105), (5, 104)]);
    }

    #[test]
    fn queen_xy_empty_and_live() {
        let mut g = game();
        let none = (0xFFFF, 0xFFFF);
        assert_eq!(g.queen_xy(0), none);
        let a = join(&mut g, 0, (5000.7, 4000.2));
        g.royal.queen[0] = Some(Queen { slot: a, id: g.players.id[a], volunteer: false });
        assert_eq!(g.queen_xy(0), (5000, 4000));
        g.players.free(a, 1);
        assert_eq!(g.queen_xy(0), none);
    }

    #[test]
    fn points_rank_fresh_plus_merit() {
        let mut g = game();
        let (a, b) = (join(&mut g, 0, (100.0, 100.0)), join(&mut g, 0, (200.0, 200.0)));
        (g.players.fresh[a], g.players.fresh[b], g.players.merit[b]) = (50, 30, 10);
        g.rank();
        assert_eq!((g.ranks[a], g.ranks[b]), (2, 1));
        assert_eq!(g.players.points(b), 13);
        let mut r = tide::proto::Rd::new(&g.board[3..]);
        let _round = r.u32();
        assert_eq!(r.u8(), Some(2));
        assert_eq!((r.str(), r.u8(), r.u32()), (Some("t"), Some(g.players.team[b]), Some(13)));
        assert_eq!((r.str(), r.u8(), r.u32()), (Some("t"), Some(g.players.team[a]), Some(5)));
    }

    #[test]
    fn crown_before_hello_is_ignored() {
        let mut g = game();
        let (mut out, mut slot) = (Vec::new(), None);
        g.handle(0, &mut slot, Msg::Crown, 5, &mut out);
        assert!(slot.is_none() && out.is_empty() && g.royal.queen == [None; 4]);
    }

    /// Period k's drop centre.
    fn drop_at(g: &Game, k: u64) -> (f32, f32) {
        let mut h = HotspotPath::new(42, &g.map);
        h.seek(k as u64, &g.map);
        (h.x as f32, h.y as f32)
    }

    fn join_team(g: &mut Game, tick: u32, at: (f32, f32), team: u8) -> usize {
        let s = join(g, tick, at);
        msg(g, s, Msg::TeamPick(team), tick);
        s
    }

    /// `s` leaves at `tick`, as a closing session through phase 2.
    fn leave(g: &mut Game, s: usize, tick: u32) {
        let mut sess = vec![Session::new(St::Closing, 0, ([127, 0, 0, 1], 1).into(), 0, 0, tick)];
        sess[0].slot = Some(s);
        apply(g, &mut [&mut sess], tick, &Stats::default());
    }

    #[test]
    fn conscript_nearest_live_elf_to_drop() {
        let mut g = game();
        let (hx, hy) = drop_at(&g, 0);
        let far = join_team(&mut g, 1, (hx + 300.0, hy), 0);
        let out = join_team(&mut g, 1, (hx, hy + 100.0), 0);
        let near = join_team(&mut g, 1, (hx - 150.0, hy), 0);
        let twin = join_team(&mut g, 1, (hx - 150.0, hy), 0); // the same spot: the tie goes to the lower id
        assert!(twin < near && g.players.id[twin] > g.players.id[near], "the higher id sits in the lower slot");
        g.players.out_until[out] = 1000;
        run(&mut g, 1..20);
        assert_eq!(g.royal.queen, [None; 4], "no Queen at tick 19");
        run(&mut g, 20..21);
        assert_eq!(g.royal.queen[0], Some(Queen { slot: near, id: g.players.id[near], volunteer: false }));
        assert_eq!([far, out, near, twin].map(|s| g.players.role[s]), [ELF, ELF, QUEEN, ELF]);
        assert_eq!((g.players.flags(near, 20), rec_flags(&g, near)), (3 << 5, 3 << 5), "team 0, role code 3");
        assert_eq!(g.royal.queen[1..], [None; 3], "a team with no players has no Queen");
    }

    /// CROWN takes an empty or conscript crown, and the conscript goes back to a thawed Elf. It is ignored
    /// from a player who is out, and against a volunteer's crown.
    #[test]
    fn crown_takes_conscript_not_volunteer() {
        let mut g = game();
        let (hx, hy) = drop_at(&g, 0);
        let a = join_team(&mut g, 1, (hx, hy), 0);
        let [b, c, d] = [1.0, 2.0, 3.0].map(|i| join_team(&mut g, 1, (hx, hy + 100.0 * i), 0));
        run(&mut g, 1..21);
        let conscript = g.royal.queen;
        assert_eq!(conscript[0], Some(Queen { slot: a, id: g.players.id[a], volunteer: false }));
        g.players.out_until[d] = 100;
        msg(&mut g, d, Msg::Crown, 21);
        assert_eq!((g.royal.queen, g.players.role[d]), (conscript, ELF), "an out Elf's CROWN");
        // a carrier takes the crown of a melted conscript: the present is lost, and the conscript thaws as an Elf
        (g.players.gift[b], g.players.out_until[a]) = (true, 200);
        msg(&mut g, b, Msg::Crown, 21);
        let held = [Some(Queen { slot: b, id: g.players.id[b], volunteer: true }), None, None, None];
        assert_eq!(g.royal.queen, held);
        assert_eq!((g.players.role[b], g.players.gift[b]), (QUEEN, false));
        assert_eq!((g.players.role[a], g.players.out_until[a]), (ELF, 0));
        msg(&mut g, c, Msg::Crown, 22);
        msg(&mut g, b, Msg::Crown, 22);
        assert_eq!((g.royal.queen, g.players.role[c], g.players.role[b]), (held, ELF, QUEEN));
    }

    /// A conscript Queen's own CROWN makes her a volunteer where she stands, so the stray rule no longer
    /// applies; not while she is melted. A volunteer's CROWN changes nothing.
    #[test]
    fn conscript_presses_c_becomes_volunteer() {
        let mut g = game();
        let (hx, hy) = drop_at(&g, 0);
        let a = join_team(&mut g, 1, (hx, hy), 0);
        run(&mut g, 1..21);
        let id = g.players.id[a];
        assert_eq!(g.royal.queen[0], Some(Queen { slot: a, id, volunteer: false }));
        g.players.out_until[a] = 100;
        msg(&mut g, a, Msg::Crown, 21);
        assert_eq!(g.royal.queen[0], Some(Queen { slot: a, id, volunteer: false }), "melted: ignored");
        g.players.out_until[a] = 0;
        let at = (g.players.x[a], g.players.y[a]);
        msg(&mut g, a, Msg::Crown, 21);
        let vol = [Some(Queen { slot: a, id, volunteer: true }), None, None, None];
        assert_eq!((g.royal.queen, g.players.role[a], (g.players.x[a], g.players.y[a])), (vol, QUEEN, at));
        msg(&mut g, a, Msg::Crown, 22);
        assert_eq!((g.royal.queen, g.players.role[a], g.players.out_until[a]), (vol, QUEEN, 0), "a volunteer's CROWN");
    }

    /// The conscript is the nearest Elf, carrier or not (chasers in the ring nearly all carry): a carrier at 50
    /// beats a non-carrier at 80, and loses her present on crowning.
    #[test]
    fn conscript_crowns_nearest_carrier_or_not() {
        let mut g = game();
        let (hx, hy) = (g.hot.x as f32, g.hot.y as f32);
        let carrier = put(&mut g, 1, (hx + 50.0, hy), 0, ELF);
        let plain = put(&mut g, 1, (hx + 80.0, hy), 0, ELF);
        g.players.gift[carrier] = true;
        g.conscript(20);
        assert_eq!((g.queen_of(0), g.players.gift[carrier], g.players.role[plain]), (Some(carrier), false, ELF));
    }

    #[test]
    fn leave_and_team_pick_vacate_crown() {
        let mut g = game();
        let (hx, hy) = drop_at(&g, 0);
        let a = join_team(&mut g, 1, (hx, hy), 0);
        let b = join_team(&mut g, 1, (hx + 50.0, hy), 0);
        run(&mut g, 1..21);
        assert_eq!(g.queen_of(0), Some(a));
        leave(&mut g, a, 21);
        assert_eq!(g.royal.queen[0], None);
        run(&mut g, 22..40);
        assert_eq!(g.royal.queen[0], None, "empty until the next multiple of 20");
        run(&mut g, 40..41);
        assert_eq!(g.queen_of(0), Some(b));
        msg(&mut g, b, Msg::TeamPick(2), 41); // inside b's window (joined at 1)
        assert_eq!(g.royal.queen, [None; 4]);
        assert_eq!((g.players.team[b], g.players.role[b]), (2, ELF));
    }

    /// A volunteer Queen leaves and id 5 takes her slot after the quarantine: her crown names nobody (no
    /// volunteer bit, no position) and the newcomer is an Elf.
    #[test]
    fn queen_slot_reused_is_not_queen() {
        let mut g = game();
        let a = join(&mut g, 1, (100.0, 100.0));
        msg(&mut g, a, Msg::Crown, 1);
        assert_eq!(g.royal.pass_byte(0) >> 7, 1);
        leave(&mut g, a, 2);
        for _ in 0..3 {
            join(&mut g, 3, (100.0, 100.0)); // ids 2-4 take the other residues
        }
        let reuse = 2 + crate::players::QUARANTINE_TICKS;
        let n = join(&mut g, reuse, (100.0, 100.0));
        assert_eq!(n, a);
        run(&mut g, reuse..20);
        assert_eq!((g.queen_of(0), g.royal.queen[0]), (None, None));
        assert_eq!((g.royal.pass_byte(0) >> 7, g.queen_xy(0)), (0, (0xFFFF, 0xFFFF)));
        assert_eq!(g.players.role[n], ELF);
    }

    /// The instant win stands over Snow Day, then every role, present and status resets and the meters
    /// empty; tick 6600 is also a conscript tick, so the only Queens left are fresh conscripts.
    #[test]
    fn round_end_resets_roles_and_status() {
        let mut g = game_at(6590);
        let [q, y, c, f] = [0.0, 1.0, 2.0, 3.0].map(|i| join(&mut g, 6590, (1000.0 + 100.0 * i, 1000.0)));
        msg(&mut g, q, Msg::Crown, 6590);
        g.players.role[y] = YETI;
        (g.players.gift[c], g.players.picked[c]) = (true, 5);
        g.players.out_until[f] = 7000;
        g.players.merit[y] = 50;
        let won = Win { team: 1, path: STOCKING, id: g.players.id[y] };
        let r = &mut g.royal;
        (r.stocking, r.crowns, r.loads, r.won) = ([80, 1, 2, 3], [0, 3, 0, 1], [1, 0, 2, 0], Some(won));
        g.live = 1200;
        run(&mut g, 6590..6601);
        assert_eq!(g.winner, Some(won));
        let mut ev = Vec::new();
        g.events(6600, &mut ev);
        assert!(ev.is_empty(), "no Snow Day WIN on top of an instant win: {ev:?}");
        let p = &g.players;
        assert!(p.gift.iter().all(|&x| !x) && p.out_until.iter().all(|&t| t == 0));
        assert!(p.picked.iter().all(|&t| t == NEVER) && p.merit.iter().all(|&m| m == 0));
        let r = &g.royal;
        assert_eq!((r.stocking, r.crowns, r.loads, r.won, r.target), ([0; 4], [0; 4], [0; 4], None, 300), "the target follows live players, not the reset");
        for s in [q, y, c, f] {
            let fresh = Some(Queen { slot: s, id: p.id[s], volunteer: false });
            assert!(p.role[s] == ELF || p.role[s] == QUEEN && r.queen[p.team[s] as usize] == fresh, "slot {s}");
        }
        assert!(r.queen.iter().flatten().all(|q| !q.volunteer));
    }

    #[test]
    fn empty_team_crown_stays_empty() {
        let mut g = game();
        let a = join(&mut g, 0, (100.0, 100.0));
        run(&mut g, 0..100);
        assert_eq!(g.queen_of(0), Some(a));
        assert_eq!(g.royal.queen[1..], [None; 3]);
        assert_eq!(g.queen_xy(3), (0xFFFF, 0xFFFF));
    }

    #[test]
    fn team_repick_keeps_crown() {
        let mut g = game();
        let a = join(&mut g, 1, (100.0, 100.0));
        msg(&mut g, a, Msg::Crown, 1);
        let held = g.royal.queen;
        msg(&mut g, a, Msg::TeamPick(0), 2); // her own team
        assert_eq!((g.royal.queen, g.players.role[a], g.team_n[0]), (held, QUEEN, 1));
    }

    /// A player of `team` at `at`, joined at `tick`, with `role` set directly (a Queen this way holds no crown).
    fn put(g: &mut Game, tick: u32, at: (f32, f32), team: u8, role: u8) -> usize {
        let s = join_team(g, tick, at, team);
        g.players.role[s] = role;
        s
    }

    /// `s` USEs at `tick`, after an AIM when given; phase 2 runs through the landing tick, which it returns.
    fn throw(g: &mut Game, s: usize, tick: u32, aim: Option<(i16, i16)>) -> u32 {
        if let Some((dx, dy)) = aim {
            msg(g, s, Msg::Aim(dx, dy), tick);
        }
        msg(g, s, Msg::Use(tick), tick);
        let land = land_tick(tick, g.players.id[s]);
        run(g, tick..land + 1);
        land
    }

    /// A Queen's unaimed throw freezes the Elf it lands on for 60 ticks: the present drops, the flags show
    /// out (tier 7, code 0), and the Elf walks on painting nothing until it thaws.
    #[test]
    fn queen_freezes_elf_and_drops_present() {
        let mut g = game();
        let q = put(&mut g, 1, (5000.0, 5000.0), 0, QUEEN);
        let v = put(&mut g, 1, (5000.0, 5040.0), 1, ELF);
        g.players.gift[v] = true;
        let l = throw(&mut g, q, 1, None);
        let p = &g.players;
        assert_eq!((p.out_until[v], p.gift[v], p.merit[q]), (l + 60, false, 30));
        assert_eq!((p.flags(v, l), rec_flags(&g, v)), (1 | 7 << 2, 1 | 7 << 2));
        msg(&mut g, v, Msg::Move(1, 1.0, 0.0), l + 1);
        let fresh = g.players.fresh[v];
        run(&mut g, l + 1..l + 60);
        assert_eq!(g.players.fresh[v], fresh, "frozen: no footprints");
        assert!(g.players.x[v] > 5250.0, "it kept walking");
        run(&mut g, l + 60..l + 61);
        assert_eq!(g.players.fresh[v], fresh + 1, "thawed, it paints again");
    }

    #[test]
    fn elf_wraps_yeti() {
        let mut g = game();
        let e = put(&mut g, 1, (5000.0, 5000.0), 0, ELF);
        let y = put(&mut g, 1, (5000.0, 5040.0), 1, YETI);
        throw(&mut g, e, 1, None);
        assert_eq!((g.players.role[y], g.players.out_until[y], g.players.merit[e]), (ELF, 0, 100));
    }

    /// A topple: +1 crown, the Queen melts for 200 ticks, a TOPPLE event, +500 merit. A melted Queen can't be
    /// toppled again; the third topple on a thawed Queen wins Snowdown.
    #[test]
    fn yeti_topples_queen() {
        let mut g = game();
        let q = put(&mut g, 1, (5000.0, 5000.0), 2, QUEEN);
        let y = [0; 3].map(|_| put(&mut g, 1, (5000.0, 5040.0), 1, YETI));
        let l = throw(&mut g, y[0], 1, None);
        assert_eq!((g.royal.crowns[1], g.players.out_until[q], g.players.merit[y[0]]), (1, l + 200, 500));
        assert_eq!(g.tele.topples, 1, "hit() bumps the counter");
        assert_eq!(g.players.flags(q, l), 2 | 7 << 2 | 3 << 5);
        let mut ev = Vec::new();
        g.events(l, &mut ev);
        assert_eq!(ev, [Event { id: g.players.id[y[0]], kind: TOPPLE, team: 1 | 2 << 4, x: 5000, y: 5000 }]);
        run(&mut g, l + 1..l + 20);
        let l2 = throw(&mut g, y[1], l + 20, None);
        assert_eq!((g.royal.crowns[1], g.players.out_until[q], g.players.merit[y[1]]), (1, l + 200, 0), "she is still melted");
        g.players.out_until[q] = 0;
        run(&mut g, l2 + 1..l2 + 20);
        let l3 = throw(&mut g, y[1], l2 + 20, None);
        g.players.out_until[q] = 0;
        let l4 = throw(&mut g, y[2], l3 + 1, None);
        let id = g.players.id[y[2]];
        assert_eq!((g.royal.crowns[1], g.royal.won), (3, Some(Win { team: 1, path: SNOWDOWN, id })));
        g.events(l4, &mut ev);
        assert_eq!(ev[0], Event { id, kind: WIN, team: 1, x: SNOWDOWN as u16, y: (l4 + 200) as u16 });
    }

    /// Reverse-edge, same-role and same-team hits only paint.
    #[test]
    fn reverse_and_same_role_only_paint() {
        let mut g = game();
        // thrower role, victim role, victim team, victim offset, aim
        let cases = [
            (ELF, QUEEN, 1, (0.0, 40.0), None),
            (YETI, ELF, 1, (0.0, 40.0), None),
            (QUEEN, QUEEN, 1, (0.0, 40.0), None),
            (QUEEN, ELF, 0, (70.0, 0.0), Some((70, 0))),
        ];
        let mut throwers = Vec::new();
        for (i, (a, b, team, (dx, dy), aim)) in cases.into_iter().enumerate() {
            let at = (2000.0 + 1000.0 * i as f32, 5000.0);
            throwers.push((put(&mut g, 1, at, 0, a), aim));
            put(&mut g, 1, (at.0 + dx, at.1 + dy), team, b);
        }
        let state = |g: &Game| {
            let p = &g.players;
            (p.role.clone(), p.gift.clone(), p.out_until.clone(), p.merit.clone(), g.royal.crowns, g.royal.stocking)
        };
        let before = state(&g);
        for &(s, aim) in &throwers {
            if let Some((dx, dy)) = aim {
                msg(&mut g, s, Msg::Aim(dx, dy), 1);
            }
            msg(&mut g, s, Msg::Use(1), 1);
        }
        run(&mut g, 1..5);
        assert!(state(&g) == before, "no role, status or meter changed");
        for &(s, _) in &throwers {
            assert!(g.players.fresh[s] > 1, "slot {s}'s splat painted");
        }
    }

    /// An aimed throw landing within 80 units hits every enemy it beats in its splat; one landing 100 away
    /// only paints.
    #[test]
    fn aimed_effect_within_80_only_splat_wide() {
        let mut g = game();
        let q = put(&mut g, 1, (5000.0, 5000.0), 0, QUEEN);
        let near = [(-5.0, 0.0), (5.0, 0.0), (0.0, 8.0)];
        let elves = near.map(|(dx, dy)| put(&mut g, 1, (5070.0 + dx, 5000.0 + dy), 1, ELF));
        let l = throw(&mut g, q, 1, Some((70, 0)));
        assert_eq!(elves.map(|e| g.players.out_until[e]), [l + 60; 3]);
        assert_eq!(g.players.merit[q], 30);
        // still frozen through the tick-20 conscript; then thawed and moved 100 units from the Queen
        run(&mut g, l + 1..21);
        for (e, (dx, dy)) in elves.into_iter().zip(near) {
            (g.players.x[e], g.players.y[e], g.players.out_until[e]) = (5100.0 + dx, 5000.0 + dy, 0);
        }
        let l2 = throw(&mut g, q, 21, Some((100, 0)));
        assert_eq!(elves.map(|e| g.players.is_out(e, l2)), [false; 3]);
        assert_eq!(g.paint.get(paint_cell(5100.0, 5000.0)), 1, "the paint still lands");
    }

    /// A thrower out at her landing tick lands nothing: no paint, no hit, no throw shown, no event; her USE
    /// was still answered.
    #[test]
    fn thrower_frozen_before_landing_does_nothing() {
        let mut g = game();
        let q = put(&mut g, 1, (5000.0, 5000.0), 0, QUEEN);
        let v = put(&mut g, 1, (5000.0, 5040.0), 1, ELF);
        run(&mut g, 1..2);
        let reply = msg(&mut g, q, Msg::Use(1), 2);
        assert_eq!(reply[2], tide::proto::S_RESULT);
        g.throws[0].outcome = 4; // an Avalanche, so a landing would push a big-throw event
        g.players.out_until[q] = 100;
        let cells = painted_cells(&g);
        let land = land_tick(2, g.players.id[q]);
        run(&mut g, 2..land + 1);
        assert_eq!(painted_cells(&g), cells);
        assert_eq!((g.players.out_until[v], g.players.flags(q, land)), (0, 7 << 2 | 3 << 5));
        assert_eq!(g.players.throw_until[q], 0, "no throw flags were set");
        assert!(g.throws.is_empty() && g.big_throws.is_empty());
    }

    /// Two Yetis land on one Queen the same tick: hits apply in USE order, so the second finds her melted.
    #[test]
    fn double_topple_same_tick_counts_once() {
        let mut g = game();
        put(&mut g, 1, (5000.0, 5000.0), 0, QUEEN);
        let a = put(&mut g, 1, (5000.0, 5040.0), 1, YETI);
        for _ in 0..3 {
            join(&mut g, 1, (1000.0, 1000.0));
        }
        let b = put(&mut g, 1, (5000.0, 5040.0), 1, YETI);
        assert_eq!(g.players.id[a] % 4, g.players.id[b] % 4);
        msg(&mut g, b, Msg::Use(1), 1); // b first
        msg(&mut g, a, Msg::Use(1), 1);
        let land = land_tick(1, g.players.id[a]);
        run(&mut g, 1..land + 1);
        assert_eq!((g.royal.crowns[1], g.players.merit[b], g.players.merit[a]), (1, 500, 0));
    }

    /// An Elf in the drop ring picks up, delivers, and picks up again 200 ticks after the first pickup,
    /// not before; a Yeti or a Queen never picks up.
    #[test]
    fn pickup_every_200_ticks() {
        let mut g = game();
        let (hx, hy) = drop_at(&g, 0);
        let e = put(&mut g, 1, (hx, hy), 0, ELF);
        let y = put(&mut g, 1, (hx + 50.0, hy), 1, YETI);
        let qq = put(&mut g, 1, (hx - 50.0, hy), 2, QUEEN);
        let q = put(&mut g, 1, (hx, hy + 100.0), 0, ELF);
        g.make_queen(q, true);
        run(&mut g, 1..2);
        assert_eq!((g.players.gift[e], g.players.picked[e], g.players.flags(e, 1)), (true, 1, 1 << 5));
        g.players.y[q] = hy + 20.0;
        run(&mut g, 2..3);
        assert_eq!((g.players.gift[e], g.royal.stocking[0]), (false, 1));
        g.players.y[q] = hy + 500.0;
        run(&mut g, 3..201);
        assert!(!g.players.gift[e], "199 ticks after the pickup");
        run(&mut g, 201..202);
        assert_eq!((g.players.gift[e], g.players.picked[e]), (true, 201));
        assert_eq!([y, qq, q].map(|s| g.players.gift[s]), [false; 3]);
    }

    /// picked == NEVER never blocks a pickup or panics, at tick 0 and right after the wipe.
    #[test]
    fn pickup_at_tick_0_and_after_wipe() {
        let mut g = game();
        let (hx, hy) = drop_at(&g, 0);
        let q = put(&mut g, 0, (100.0, 100.0), 0, ELF);
        g.make_queen(q, true); // a held crown, so the conscript tick 0 picks nobody
        let e = put(&mut g, 0, (hx, hy), 0, ELF);
        run(&mut g, 0..1);
        assert_eq!((g.players.gift[e], g.players.picked[e]), (true, 0));
        g.players.picked[e] = NEVER;
        g.players.gift[e] = false;
        run(&mut g, 1..2);
        assert!(g.players.gift[e]);
        // after the wipe at 6600 everything is NEVER again
        run(&mut g, 2..6601);
        assert_eq!(g.players.picked[e], NEVER);
        let (hx, hy) = drop_at(&g, 5);
        (g.players.x[e], g.players.y[e], g.players.role[e]) = (hx, hy, ELF); // the wipe may have crowned her
        run(&mut g, 6601..6602);
        assert_eq!(g.players.picked[e], 6601);
    }

    /// An undelivered present is gone at pickup + 1200, flags code back to 0, even for a frozen carrier.
    #[test]
    fn present_melts_after_1200_ticks() {
        let mut g = game_at(601);
        let (hx, hy) = drop_at(&g, 0);
        let q = put(&mut g, 601, (100.0, 100.0), 0, ELF);
        g.make_queen(q, true); // a held crown, so tick 1800 conscripts nobody
        let e = put(&mut g, 601, (hx, hy), 0, ELF);
        run(&mut g, 601..602);
        assert!(g.players.gift[e]);
        (g.players.x[e], g.players.y[e]) = (hx + 5000.0, hy); // out of the ring
        run(&mut g, 1800..1801);
        assert!(g.players.gift[e], "pickup + 1199");
        run(&mut g, 1801..1802);
        assert_eq!((g.players.gift[e], g.players.flags(e, 1801)), (false, 0));
        // frozen carrier melts too
        g.players.out_until[e] = 5000;
        (g.players.gift[e], g.players.picked[e]) = (true, 1300);
        run(&mut g, 2498..2499);
        assert!(g.players.gift[e], "pickup + 1198");
        run(&mut g, 2499..2501);
        assert!(!g.players.gift[e]);
    }

    #[test]
    fn suit_at_pass_spends_present() {
        let mut g = game();
        (g.royal.pass, g.royal.suits) = (Some((5000.0, 5000.0)), 2);
        let near = put(&mut g, 1, (5045.0, 5000.0), 0, ELF);
        let far = put(&mut g, 1, (5000.0, 5060.0), 1, ELF);
        let bare = put(&mut g, 1, (4990.0, 5000.0), 2, ELF);
        (g.players.gift[near], g.players.gift[far]) = (true, true);
        run(&mut g, 1..2);
        let p = &g.players;
        assert_eq!((p.role[near], p.gift[near], p.merit[near], g.royal.suits), (YETI, false, 50, 1));
        assert_eq!([far, bare].map(|s| (p.role[s], p.gift[s])), [(ELF, true), (ELF, false)]);
        // no suits left: a carrier inside 50 stays an Elf
        (g.royal.suits, g.players.y[far]) = (0, 5040.0);
        run(&mut g, 2..3);
        assert_eq!((g.players.role[far], g.players.gift[far]), (ELF, true));
    }

    /// Design 14.11: 600 ticks after each jump the pass refills to 12 again, and the refill restarts the
    /// suits_out clock. Period 0 has no pass, so nothing refills at 600.
    #[test]
    fn pass_refills_mid_period() {
        let mut g = game();
        run(&mut g, 0..601);
        assert_eq!((g.royal.pass, g.royal.suits), (None, 0));
        run(&mut g, 601..1201);
        g.royal.suits = 0; // the stampede took the first dozen
        run(&mut g, 1201..1800);
        assert_eq!(g.royal.suits, 0);
        run(&mut g, 1800..1801);
        assert_eq!(g.royal.suits, 12);
        let pass = g.royal.pass.unwrap();
        g.royal.suits = 1;
        let c = put(&mut g, 1830, pass, 1, ELF);
        (g.players.gift[c], g.players.picked[c]) = (true, 1830);
        run(&mut g, 1830..1831);
        assert_eq!((g.royal.suits, g.tele.suits_empty_after), (0, Some(30)));
    }

    #[test]
    fn queen_collects_within_30() {
        let mut g = game();
        let q = put(&mut g, 1, (5000.0, 5000.0), 0, ELF);
        g.make_queen(q, true);
        let a = put(&mut g, 1, (5025.0, 5000.0), 0, ELF);
        let b = put(&mut g, 1, (5000.0, 5035.0), 0, ELF);
        let foe = put(&mut g, 1, (4990.0, 5000.0), 1, ELF);
        for s in [a, b, foe] {
            g.players.gift[s] = true;
        }
        run(&mut g, 1..2);
        assert_eq!((g.royal.stocking, g.players.merit[a], g.players.gift[a]), ([1, 0, 0, 0], 20, false));
        assert_eq!(g.players.merit[q], 5, "5 per present to the receiving Queen");
        assert_eq!((g.players.gift[b], g.players.gift[foe]), (true, true));
        // a melted Queen collects nothing
        (g.players.out_until[q], g.players.y[b]) = (100, 5020.0);
        run(&mut g, 2..3);
        assert_eq!((g.players.gift[b], g.royal.stocking[0]), (true, 1));
        // thawed, at 29 the next present fills the stocking (4 live players: the target is the floor, 30)
        // and wins, sealed by the volunteer Queen herself
        (g.players.out_until[q], g.royal.stocking[0]) = (0, 29);
        run(&mut g, 3..4);
        let id = g.players.id[q];
        assert_eq!((g.royal.stocking[0], g.royal.won), (30, Some(Win { team: 0, path: STOCKING, id })));
        let mut ev = Vec::new();
        g.events(3, &mut ev);
        assert_eq!(ev, [Event { id, kind: WIN, team: 0, x: STOCKING as u16, y: 203 }, Event { id: 0, kind: BLIZZARD, team: 0, x: 30, y: 10 }]);
    }

    #[test]
    fn merit_values_per_event() {
        // a freeze is 10, or 30 when the Elf was carrying
        let mut g = game();
        let q = put(&mut g, 1, (5000.0, 5000.0), 0, QUEEN);
        let e = put(&mut g, 1, (5000.0, 5040.0), 1, ELF);
        g.hit(q, e, 5);
        assert_eq!(g.players.merit[q], 10);
        let e2 = put(&mut g, 1, (5000.0, 5040.0), 1, ELF);
        g.players.gift[e2] = true;
        g.hit(q, e2, 5);
        assert_eq!((g.players.merit[q], g.players.gift[e2]), (40, false));
        // wrap 100, topple 500 (and the win it makes by the third crown)
        let y = put(&mut g, 1, (0.0, 0.0), 0, YETI);
        let (e3, qq) = (put(&mut g, 1, (0.0, 0.0), 1, ELF), put(&mut g, 1, (0.0, 0.0), 1, QUEEN));
        g.hit(y, qq, 5);
        assert_eq!(g.players.merit[y], 500);
        g.hit(e3, y, 5);
        assert_eq!(g.players.merit[e3], 100);
        // delivery: 20 to the carrier, 5 to the Queen
        let mut g = game();
        let q = put(&mut g, 1, (5000.0, 5000.0), 0, ELF);
        g.make_queen(q, true);
        let c = put(&mut g, 1, (5020.0, 5000.0), 0, ELF);
        g.players.gift[c] = true;
        run(&mut g, 1..2);
        assert_eq!((g.players.merit[c], g.players.merit[q]), (20, 5));
    }

    /// A conscript's stocking is sealed by the carrier: she gets MERIT_WIN.
    #[test]
    fn merit_win_by_slot() {
        let mut g = game();
        let q = put(&mut g, 1, (5000.0, 5000.0), 0, ELF);
        g.make_queen(q, false);
        let c = put(&mut g, 1, (5020.0, 5000.0), 0, ELF);
        (g.players.gift[c], g.royal.stocking[0]) = (true, 29);
        run(&mut g, 1..2);
        assert_eq!((g.players.merit[c], g.players.merit[q]), (520, 5));
        // a sleigh win gives nobody MERIT_WIN
        let mut g = game();
        let s = put(&mut g, 1, (5000.0, 5000.0), 0, ELF);
        g.royal.loads[0] = 3;
        g.check_win(5, 0, 0, None, SLEIGH_RIDE);
        assert_eq!((g.royal.won.map(|w| w.path), g.players.merit[s]), (Some(SLEIGH_RIDE), 0));
    }

    /// A volunteer Queen seals her own stocking: the WIN names her and she gets MERIT_WIN; her carrier
    /// gets the delivery's merit only.
    #[test]
    fn volunteer_queen_seals_her_stocking() {
        let mut g = game();
        let q = put(&mut g, 1, (5000.0, 5000.0), 0, ELF);
        g.make_queen(q, true);
        let c = put(&mut g, 1, (5020.0, 5000.0), 0, ELF);
        (g.players.gift[c], g.royal.stocking[0]) = (true, g.royal.target - 1);
        run(&mut g, 1..2);
        assert_eq!(g.royal.won, Some(Win { team: 0, path: STOCKING, id: g.players.id[q] }));
        assert_eq!((g.players.merit[q], g.players.merit[c]), (MERIT_COLLECT + MERIT_WIN, MERIT_DELIVER));
    }

    #[test]
    fn merit_saturates() {
        let mut g = game();
        let q = put(&mut g, 1, (5000.0, 5000.0), 0, QUEEN);
        let e = put(&mut g, 1, (5000.0, 5040.0), 1, ELF);
        g.players.merit[q] = u32::MAX - 5;
        g.hit(q, e, 5);
        assert_eq!(g.players.merit[q], u32::MAX);
        assert_eq!(g.players.points(q), u32::MAX);
    }

    /// The stocking target follows the live players: at 600 (target 100) the present that takes the
    /// stocking from 99 to 100 wins (for the carrier: her Queen is a conscript); at 1,200 (target 200) the
    /// same present does not.
    #[test]
    fn stocking_win_uses_live_target() {
        for (live, before, won) in [(400, 99, true), (800, 99, false)] {
            let mut g = game();
            let q = put(&mut g, 1, (5000.0, 5000.0), 0, ELF);
            g.make_queen(q, false);
            let c = put(&mut g, 1, (5020.0, 5000.0), 0, ELF);
            (g.players.gift[c], g.royal.stocking[0], g.live) = (true, before, live);
            run(&mut g, 1..2);
            let win = won.then_some(Win { team: 0, path: STOCKING, id: g.players.id[c] });
            assert_eq!((g.royal.stocking[0], g.royal.target, g.royal.won), (before + 1, live as u32 / 4, win), "live {live}, from {before}");
        }
    }

    /// When players leave and the target falls to stockings already over it, nothing wins by itself, and a
    /// Yeti's topple that tick moves only the Snowdown meter. The team wins at its next delivery, through the
    /// delivery's own test, credited to that carrier (not the fullest stocking: the one that delivered).
    #[test]
    fn fallen_target_wins_at_the_next_delivery() {
        let mut g = game_at(1001);
        let y = put(&mut g, 1001, (5000.0, 5000.0), 0, YETI);
        let q = put(&mut g, 1001, (5000.0, 5040.0), 1, QUEEN);
        let q0 = put(&mut g, 1001, (8000.0, 8000.0), 0, ELF);
        g.make_queen(q0, false); // a conscript: the carrier seals it
        let c = put(&mut g, 1001, (8100.0, 8000.0), 0, ELF); // out of her reach for now
        (g.players.gift[c], g.players.picked[c]) = (true, 1001);
        (g.royal.stocking, g.live) = ([99, 120, 0, 120], 396);
        g.throws.push(Throw { slot: y, id: g.players.id[y], use_tick: 1001, land: 1001, outcome: 0 });
        run(&mut g, 1001..1003);
        assert_eq!((g.royal.target, g.royal.won, g.royal.crowns[0], g.players.is_out(q, 1002)), (99, None, 1, true));
        (g.players.x[c], g.players.y[c]) = (8020.0, 8000.0);
        run(&mut g, 1003..1004);
        assert_eq!(g.royal.won, Some(Win { team: 0, path: STOCKING, id: g.players.id[c] }));
        assert_eq!((g.royal.stocking, g.players.merit[c]), ([100, 120, 0, 120], MERIT_DELIVER + MERIT_WIN));
    }

    /// A topple that wins partway through a tick starts the truce at once: the rest of its own splat (a
    /// second Queen), a later landing (another team's third crown, and its paint) and that tick's deliveries
    /// all score nothing.
    #[test]
    fn win_mid_tick_freezes_rest_of_tick() {
        let t = 1001;
        let mut g = game_at(t);
        let y = put(&mut g, t, (5000.0, 5000.0), 0, YETI);
        let qs = [put(&mut g, t, (5000.0, 5040.0), 1, QUEEN), put(&mut g, t, (5010.0, 5040.0), 2, QUEEN)];
        let y3 = put(&mut g, t, (2000.0, 2000.0), 3, YETI);
        let q1 = put(&mut g, t, (2000.0, 2040.0), 1, QUEEN);
        let dq = put(&mut g, t, (8000.0, 8000.0), 3, ELF);
        g.make_queen(dq, true);
        let dc = put(&mut g, t, (8020.0, 8000.0), 3, ELF);
        (g.players.gift[dc], g.players.picked[dc], g.royal.crowns) = (true, t, [2, 0, 0, 2]);
        msg(&mut g, y, Msg::Aim(0, 40), t);
        for (s, outcome) in [(y, 2), (y3, 0)] {
            g.throws.push(Throw { slot: s, id: g.players.id[s], use_tick: t, land: t, outcome });
        }
        run(&mut g, t..t + 1);
        let p = &g.players;
        assert_eq!((g.royal.won, g.royal.crowns), (Some(Win { team: 0, path: SNOWDOWN, id: p.id[y] }), [3, 0, 0, 2]));
        assert_eq!(qs.iter().filter(|&&q| p.is_out(q, t)).count(), 1, "one topple from the winning splat");
        assert_eq!((p.is_out(q1, t), p.merit[y3], g.paint.get(paint_cell(2000.0, 2040.0))), (false, 0, 2), "only q1's own footprint");
        assert_eq!((g.royal.stocking, p.gift[dc], p.merit[dc]), ([0; 4], true, 0));
        let mut ev = Vec::new();
        g.events(t, &mut ev);
        assert_eq!(ev.iter().map(|e| e.kind).collect::<Vec<_>>(), [WIN, TOPPLE]);
    }

    /// A Stocking win at a delivery starts the truce at once: the winning Queen's other carrier and the next
    /// team's delivery that tick score nothing.
    #[test]
    fn stocking_win_stops_later_deliveries() {
        let mut g = game();
        let q0 = put(&mut g, 1, (5000.0, 5000.0), 0, ELF);
        g.make_queen(q0, true);
        let cs = [put(&mut g, 1, (5020.0, 5000.0), 0, ELF), put(&mut g, 1, (4980.0, 5000.0), 0, ELF)];
        let q1 = put(&mut g, 1, (8000.0, 8000.0), 1, ELF);
        g.make_queen(q1, true);
        let c1 = put(&mut g, 1, (8020.0, 8000.0), 1, ELF);
        for c in [cs[0], cs[1], c1] {
            g.players.gift[c] = true;
        }
        g.royal.stocking[0] = 29;
        run(&mut g, 1..2);
        assert_eq!((g.royal.won.map(|w| w.path), g.royal.stocking), (Some(STOCKING), [30, 0, 0, 0]));
        assert_eq!((cs.iter().filter(|&&c| g.players.gift[c]).count(), g.players.gift[c1]), (1, true), "later carriers keep theirs");
    }

    /// A Queen's hit, a pickup, a suit and a delivery: all four happen just before the truce, and none of
    /// them in it, where the royal state stays as it was.
    #[test]
    fn truce_freezes_game() {
        for (t, truce) in [(6381, false), (6401, true)] {
            let mut g = game_at(t);
            let ring = drop_at(&g, 5);
            let q = put(&mut g, t, (5000.0, 5000.0), 0, ELF);
            g.make_queen(q, true);
            let v = put(&mut g, t, (5000.0, 5040.0), 1, ELF);
            let carrier = put(&mut g, t, (5020.0, 5000.0), 0, ELF);
            let picker = put(&mut g, t, ring, 2, ELF);
            let suiter = put(&mut g, t, (3000.0, 5000.0), 3, ELF);
            (g.royal.pass, g.royal.suits) = (Some((3000.0, 5000.0)), 12);
            (g.players.gift[carrier], g.players.gift[suiter]) = (true, true);
            (g.players.picked[carrier], g.players.picked[suiter]) = (t, t);
            let royal = |g: &Game| {
                let r = &g.royal;
                (r.queen, r.stocking, r.crowns, r.loads, r.suits, r.pass, r.won)
            };
            let before = royal(&g);
            throw(&mut g, q, t, None);
            let p = &g.players;
            let done = [p.is_out(v, t + 4), p.gift[picker], !p.gift[carrier], p.role[suiter] == YETI];
            assert_eq!(done, [!truce; 4], "tick {t}");
            if truce {
                assert_eq!(royal(&g), before);
                assert!(p.merit.iter().all(|&m| m == 0));
            }
        }
    }

    /// On a jump tick the pass moves and refills before the footprints, so that tick's suits use the new
    /// pass and the old one suits nobody.
    #[test]
    fn jump_tick_suits_at_new_pass() {
        let mut g = game_at(2390);
        let mid = |a: (f32, f32), b: (f32, f32)| ((a.0 + b.0) / 2.0, (a.1 + b.1) / 2.0);
        let (old, new) = (mid(drop_at(&g, 0), drop_at(&g, 1)), mid(drop_at(&g, 1), drop_at(&g, 2)));
        assert!((old.0 - new.0).hypot(old.1 - new.1) > 2.0 * PASS_RANGE);
        // team 0's crown is held, so nobody is conscripted at 2400
        let q = put(&mut g, 2390, (100.0, 100.0), 0, ELF);
        g.make_queen(q, true);
        let a = put(&mut g, 2390, (100.0, 300.0), 0, ELF);
        let b = put(&mut g, 2390, (300.0, 100.0), 0, ELF);
        run(&mut g, 2390..2400);
        // the pass period 1 left behind, then the carriers arrive on the jump tick
        (g.royal.pass, g.royal.suits) = (Some(old), 12);
        ((g.players.x[a], g.players.y[a]), (g.players.x[b], g.players.y[b])) = (new, old);
        (g.players.gift[a], g.players.gift[b]) = (true, true);
        (g.players.picked[a], g.players.picked[b]) = (2399, 2399);
        run(&mut g, 2400..2401);
        let p = &g.players;
        assert_eq!([a, b].map(|s| (p.role[s], p.gift[s])), [(YETI, false), (ELF, true)]);
        assert_eq!(g.royal.suits, 11);
    }

    /// Team 0 wins Stuffed Stocking at `tick`: its volunteer Queen collects the present that fills the
    /// stocking (the target is the floor, 30, with few players), well away from the early drop rings.
    /// Returns the Queen, who sealed it.
    fn win_stocking(g: &mut Game, tick: u32) -> usize {
        let q = put(g, tick, (5000.0, 5000.0), 0, ELF);
        g.make_queen(q, true);
        let c = put(g, tick, (5020.0, 5000.0), 0, ELF);
        (g.players.gift[c], g.players.picked[c], g.royal.stocking[0]) = (true, tick, 29);
        run(g, tick..tick + 1);
        assert_eq!(g.royal.won.map(|w| w.path), Some(STOCKING));
        q
    }

    /// The shared Blizzard: one team's delivery tops up a meter that other teams' deliveries and topples
    /// filled; one BLIZZARD a round, in the SCORES of every player (phased by id) exactly once; the wipe
    /// restarts the meter and the next round can fire again.
    #[test]
    fn blizzard_once_per_round_in_every_scores() {
        let mut g = game_at(3000);
        let q = put(&mut g, 3000, (5000.0, 5000.0), 1, ELF);
        g.make_queen(q, true);
        let c = put(&mut g, 3000, (5020.0, 5000.0), 1, ELF);
        (g.royal.stocking, g.royal.crowns) = ([4, 2, 0, 0], [0, 0, 3, 0]); // 9 of the floor, 10
        run(&mut g, 3000..3001);
        assert!(!g.royal.blizzard && g.royal_events.is_empty());
        (g.players.gift[c], g.players.picked[c]) = (true, 3001);
        run(&mut g, 3001..3002);
        assert_eq!((g.royal.stocking[1], g.royal.won), (3, None));
        let e = Event { id: 1, kind: BLIZZARD, team: 0, x: 10, y: 10 };
        assert_eq!(g.royal_events, [(3001, e)]);
        let mut ev = Vec::new();
        for id in 0..SCORES_EVERY {
            let at = |t: u32| {
                let mut ev = Vec::new();
                g.events(t, &mut ev);
                ev.contains(&e)
            };
            let first = (3001..3001 + SCORES_EVERY).find(|&t| (t + id) % SCORES_EVERY == 0).unwrap();
            assert!(at(first) && !at(first - SCORES_EVERY) && !at(first + SCORES_EVERY), "id {id}: one SCORES at {first}");
        }
        // more snow, and three topples that fill another 3 big events, never fire it again or push it out
        g.royal.stocking[0] = 40;
        g.royal_events.extend([3010, 3011, 3012].map(|t| (t, Event { id: t, kind: TOPPLE, team: 0, x: 0, y: 0 })));
        run(&mut g, 3002..3020);
        g.events(3020, &mut ev);
        assert_eq!(ev.iter().map(|e| e.kind).collect::<Vec<_>>(), [BLIZZARD, TOPPLE, TOPPLE]);
        assert_eq!(g.royal_events.iter().filter(|e| e.1.kind == BLIZZARD).count(), 1);
        run(&mut g, 3020..6600);
        assert_eq!(g.tele.blizzard, Some(2401));
        g.advance(6600);
        assert_eq!((g.royal.blizzard, g.tele.blizzard, g.tele.ended.unwrap().blizzard), (false, None, Some(2401)), "the wipe restarts it");
        g.royal.crowns[3] = 10;
        run(&mut g, 6601..6602);
        assert_eq!(g.royal_events.last(), Some(&(6601, Event { id: 2, kind: BLIZZARD, team: 0, x: 10, y: 10 })));
        // a full meter in a truce never fires (leavers shrinking the target there must not set it off)
        g.advance(12600);
        g.royal.crowns[3] = 10;
        run(&mut g, 18401..18402); // past the truce's first tick
        assert!(!g.royal.blizzard && g.royal_events.iter().all(|e| e.1.id != 3 || e.1.kind != BLIZZARD), "no Blizzard in a truce");
    }

    /// The midpoint of drops k and k + 1: the pass jump k + 1 sets.
    fn pass_at(g: &Game, k: u64) -> (f32, f32) {
        let (mut a, mut b) = (HotspotPath::new(42, &g.map), HotspotPath::new(42, &g.map));
        a.seek(k, &g.map);
        b.seek(k + 1, &g.map);
        (((a.x + b.x) / 2.0) as f32, ((a.y + b.y) / 2.0) as f32)
    }

    /// A Stocking win at 3010 starts a 200-tick celebration truce, so nothing paints; at 3210 the wipe runs
    /// and round 2 starts there, capped at 6,000 ticks.
    #[test]
    fn win_sets_round_end_to_win_plus_200() {
        let mut g = game_at(3010);
        let q = win_stocking(&mut g, 3010);
        assert_eq!(g.round, Round { n: 1, start: 600, end: 3210 });
        let fresh = g.players.fresh[q];
        msg(&mut g, q, Msg::Move(1, 1.0, 0.0), 3011);
        run(&mut g, 3011..3210);
        assert_eq!((g.round.n, g.players.fresh[q]), (1, fresh), "the celebration is a truce: no footprints");
        run(&mut g, 3210..3211);
        assert_eq!(g.round, Round { n: 2, start: 3210, end: 9210 });
        assert_eq!(g.winner, Some(Win { team: 0, path: STOCKING, id: g.players.id[q] }));
        assert_eq!((g.royal.won, g.royal.stocking, g.players.fresh[q]), (None, [0; 4], 1), "wiped; this tick's footprint opens round 2");
        let mut r = tide::proto::Rd::new(&g.board[3..]);
        assert_eq!(r.u32(), Some(2), "the board is ranked on the wipe tick, not only every 40");
    }

    /// A win at 1000 puts the wipe on the jump tick 1200. That tick's footprints count for the new round,
    /// but the ring Santa leaves loads nobody: the jump is within 600 ticks of the round's start.
    #[test]
    fn wipe_on_jump_tick_loads_no_sleigh() {
        let mut g = game_at(1000);
        win_stocking(&mut g, 1000);
        let ring = drop_at(&g, 0);
        let b = put(&mut g, 1001, ring, 1, ELF);
        run(&mut g, 1001..1201);
        assert_eq!(g.round, Round { n: 2, start: 1200, end: 7200 });
        assert_eq!(g.paint.get(paint_cell(g.players.x[b], g.players.y[b])), 2, "b's footprint in the ring left");
        let mut ev = Vec::new();
        g.events(1239, &mut ev);
        assert_eq!((g.royal.loads, ev.iter().any(|e| e.kind == SLEIGH)), ([0; 4], false));
    }

    /// A win at 2300 holds the jump at 2400 inside its celebration: team 0's paint in the ring Santa leaves
    /// loads nothing, but the pass still moves to the new midpoint and refills.
    #[test]
    fn jump_inside_celebration_loads_nothing_but_moves_pass() {
        let mut g = game_at(2300);
        paint_ring(&mut g, 1, 0, 3, 0.0);
        (g.royal.pass, g.royal.suits) = (None, 0);
        win_stocking(&mut g, 2300);
        run(&mut g, 2301..2401);
        assert_eq!((g.royal.loads, g.royal.pass, g.royal.suits), ([0; 4], Some(pass_at(&g, 1)), 12));
    }

    /// A win at 1700 wipes at 1900, so the jump at 2400 comes 500 ticks into round 2 and loads nothing (the
    /// pass still refills); the jump at 3600 loads as usual.
    #[test]
    fn jump_within_600_of_round_start_loads_nothing() {
        let mut g = game_at(1700);
        win_stocking(&mut g, 1700);
        run(&mut g, 1701..1901);
        assert_eq!(g.round.start, 1900);
        paint_ring(&mut g, 1, 0, 3, 0.0);
        g.royal.suits = 0;
        run(&mut g, 1901..2401);
        assert_eq!((g.royal.loads, g.royal.pass, g.royal.suits), ([0; 4], Some(pass_at(&g, 1)), 12));
        paint_ring(&mut g, 2, 0, 3, 0.0);
        run(&mut g, 2401..3601);
        assert_eq!(g.royal.loads, [1, 0, 0, 0]);
    }

    /// A win in the warm-up ends round 0 200 ticks later and round 1 starts there; 600 is no longer a round end.
    #[test]
    fn win_in_warmup_round_0() {
        let mut g = game();
        win_stocking(&mut g, 100);
        assert_eq!(g.round, Round { n: 0, start: 0, end: 300 });
        run(&mut g, 101..301);
        assert_eq!((g.round, g.winner.map(|w| w.path)), (Round { n: 1, start: 300, end: 6300 }, Some(STOCKING)));
        run(&mut g, 301..601);
        assert_eq!(g.round.n, 1, "no wipe at 600");
    }

    /// A joiner during the celebration learns the real wipe tick: GAME_HELLO's round_offset is the round's
    /// start, and its round_len runs to win + 200.
    #[test]
    fn game_hello_round_len_after_win() {
        let mut g = game_at(3000);
        let hello = |g: &mut Game, tick: u32| {
            let (mut out, mut slot) = (Vec::new(), None);
            g.handle(0, &mut slot, Msg::Hello(b"late".to_vec()), tick, &mut out);
            (out, g.players.team[slot.unwrap()])
        };
        let (out, team) = hello(&mut g, 3000);
        let mut want = Vec::new();
        crate::ext::game_hello(&mut want, 42, 6000, 600, team);
        assert!(out.windows(want.len()).any(|w| w == want), "before the win: start 600, length 6000");
        win_stocking(&mut g, 3000);
        let (out, team) = hello(&mut g, 3100);
        want.clear();
        crate::ext::game_hello(&mut want, 42, 2600, 600, team);
        assert!(out.windows(want.len()).any(|w| w == want), "in the celebration: start 600, length 3200 - 600");
    }

    /// WIN.y is the wipe tick's low 16 bits: win + 200 for an instant win, the wipe tick itself for Snow Day.
    #[test]
    fn win_event_y_carries_wipe_tick_low16() {
        let mut g = game();
        g.round = Round { n: 11, start: 65_000, end: 71_000 };
        g.royal.loads[2] = 3;
        g.check_win(70_000, 2, 0, None, SLEIGH_RIDE);
        let mut ev = Vec::new();
        g.events(70_000, &mut ev);
        assert_eq!(ev, [Event { id: 0, kind: WIN, team: 2, x: SLEIGH_RIDE as u16, y: (70_200 - 65_536) as u16 }]);
        let mut g = game();
        g.round = Round { n: 11, start: 65_000, end: 71_000 };
        g.scores.team = [0, 0, 0, 9];
        run(&mut g, 71_000..71_001);
        g.events(71_000, &mut ev);
        assert_eq!(ev, [Event { id: 0, kind: WIN, team: 3, x: SNOW_DAY as u16, y: (71_000 - 65_536) as u16 }]);
    }

    /// The telemetry line counts each role and status once, then prints the royal meters.
    #[test]
    fn game_line_counts() {
        let mut g = game();
        let q = put(&mut g, 1, (5000.0, 5000.0), 0, ELF);
        g.make_queen(q, true);
        put(&mut g, 1, (3000.0, 3000.0), 1, YETI);
        let c = put(&mut g, 1, (2000.0, 2000.0), 2, ELF);
        let f = put(&mut g, 1, (1000.0, 1000.0), 3, ELF);
        (g.players.gift[c], g.players.out_until[f]) = (true, 61);
        (g.royal.stocking[2], g.royal.won) = (7, Some(Win { team: 2, path: STOCKING, id: 9 }));
        let gone = put(&mut g, 1, (500.0, 500.0), 0, ELF);
        leave(&mut g, gone, 1);
        let l = g.game_line(1);
        assert!(l.starts_with("[game] tick=1 round=0 rt=1 queens=1 yetis=1 carriers=1 out=1 stocking=0,0,7,0 target=30 "), "{l}");
        assert!(l.contains(" suits=0 won=2:stocking last=- tokens=5/1 hi=6 off=0 ring=-"), "4 live tokens and 1 kept; ids 1-5 took slots 0-3 and 5: {l}");
        assert!(l.ends_with(" suits_out_last=- topples=0/0 vol=0,0,0,0 picks=0 melts=0 recrown=0"), "{l}");
    }

    /// Event sites bump fixed counters: pickups, melts, suits running out, volunteer deliveries, topples
    /// by distinct Yetis (saturating at 32), and the loaded jump's ring margin.
    #[test]
    fn counters_and_ring_margin_reach_the_line() {
        let mut g = game_at(601);
        let (hx, hy) = drop_at(&g, 0);
        let q = put(&mut g, 0, (100.0, 100.0), 0, ELF);
        g.make_queen(q, true);
        let e = put(&mut g, 0, (hx, hy), 0, ELF);
        run(&mut g, 601..602);
        assert_eq!((g.tele.picks, g.players.gift[e]), (1, true));
        (g.players.x[e], g.players.y[e]) = (hx + 5000.0, hy);
        run(&mut g, 1800..1802);
        assert_eq!((g.tele.melts, g.players.gift[e]), (1, false));
        // one suit left, spent on the next carrier near the pass
        (g.royal.pass, g.royal.suits) = (Some((3000.0, 5000.0)), 1);
        g.tele.refill(1800);
        let c = put(&mut g, 1, (3000.0, 5000.0), 1, ELF);
        (g.players.gift[c], g.players.picked[c]) = (true, 1850);
        run(&mut g, 1850..1860);
        assert_eq!(g.royal.suits, 0);
        assert!(g.tele.suits_empty_after.unwrap() >= 50 && g.tele.suits_empty_after.unwrap() <= 60);
        for id in [5, 6, 5, 6, 7] {
            g.tele.topple(id);
        }
        assert_eq!((g.tele.topples, g.game_line(1).contains(" topples=5/3 ")), (5, true));
        for id in 100..200 {
            g.tele.topple(id);
        }
        assert!(g.game_line(1).contains(" topples=105/32 "));
        // suits_out_last survives the refill until the next stamp; each cycle lands in the round summary
        let first = g.tele.suits_empty_after;
        g.tele.refill(2400);
        assert_eq!(g.tele.suits_empty_after, first);
        g.tele.suits_out(2430);
        g.tele.end_round(1, 10, None, [1, 2, 3, 4], 30);
        let e = g.tele.ended.take().unwrap();
        assert!(e.line().ends_with(&format!(" stocking=1,2,3,4 target=30 topples=105/32 vol=0,0,0,0 picks=1 melts=1 suits_out={},30 blizzard=-", first.unwrap())), "{}", e.line());
        assert!(e.line().contains(" team=- "));
        g.tele.jump(Some(1), &[3, 2, 0, 0]);
        assert!(g.game_line(1).contains(" ring=1:60%/40% "), "{}", g.game_line(1));
    }

    /// A round end leaves one line: its number, length, path and the winner's id, once.
    #[test]
    fn round_end_line() {
        let mut g = game_at(3010);
        let q = win_stocking(&mut g, 3010);
        g.tele.topple(9);
        run(&mut g, 3011..3210);
        assert_eq!(g.tele.ended, None);
        g.advance(3210);
        let e = g.tele.ended.take().unwrap();
        assert_eq!(e.line(), format!("[round] n=1 len=2610 path=stocking team=0 winner={} stocking=30,0,0,0 target=30 topples=1/1 vol=1,0,0,0 picks=0 melts=0 suits_out=- blizzard=2410", g.players.id[q]));
        assert_eq!((g.tele.topples, g.tele.vol, g.tele.ended), (0, [0; 4], None), "the next round counts afresh");
    }

    /// A team-0 Queen 900 units from the drop with a plain Elf beside it; `phase` is the tick's place in the
    /// hotspot period. Runs through the conscript tick at `tick`, returns (game, queen slot, near Elf slot).
    fn stray(volunteer: bool, phase: u32, out: bool) -> (Game, usize, usize) {
        let tick = core().hotspot.every_ticks + phase; // tick 20 mod 20 holds, as every is a multiple of 20
        let mut g = game_at(tick);
        let (hx, hy) = (g.hot.x as f32, g.hot.y as f32);
        let q = put(&mut g, tick - 19, (hx + 900.0, hy), 0, ELF);
        let near = put(&mut g, tick - 19, (hx + 50.0, hy), 0, ELF);
        g.make_queen(q, volunteer);
        if out {
            g.players.out_until[q] = tick + 500;
        }
        run(&mut g, tick - 19..tick + 1);
        (g, q, near)
    }

    #[test]
    fn stray_conscript_hands_crown_on() {
        let (g, q, near) = stray(false, 620, false);
        assert_eq!(g.royal.queen[0], Some(Queen { slot: near, id: g.players.id[near], volunteer: false }));
        assert_eq!((g.players.role[q], g.players.role[near]), (ELF, QUEEN));
    }

    #[test]
    fn stray_check_waits_for_standing_phase() {
        let (g, q, _) = stray(false, 580, false);
        assert_eq!(g.royal.queen[0].map(|r| r.slot), Some(q));
        assert_eq!(g.players.role[q], QUEEN);
    }

    #[test]
    fn volunteer_never_handed_on() {
        let (g, q, _) = stray(true, 620, false);
        assert_eq!(g.royal.queen[0], Some(Queen { slot: q, id: g.players.id[q], volunteer: true }));
    }

    #[test]
    fn melted_conscript_kept() {
        let (g, q, _) = stray(false, 620, true);
        assert_eq!(g.royal.queen[0].map(|r| r.slot), Some(q));
    }

    /// A sparse team, every Elf over 400 from the ring: the crown moves at most once per hotspot period, and
    /// `recrown` counts only a crown that moved (a lone conscript is handed back to herself).
    #[test]
    fn stray_hand_off_once_per_period() {
        let every = core().hotspot.every_ticks;
        let mut g = game_at(every + 600);
        let (hx, hy) = (g.hot.x as f32, g.hot.y as f32);
        let [q, a, b] = [900.0, 500.0, 600.0].map(|d| put(&mut g, every, (hx + d, hy), 0, ELF));
        let lone = put(&mut g, every, (hx - 900.0, hy), 1, ELF);
        g.make_queen(q, false);
        g.make_queen(lone, false);
        g.conscript(every + 600);
        assert_eq!((g.queen_of(0), g.tele.recrown), (Some(a), 1));
        (g.players.x[a], g.players.x[b]) = (hx + 600.0, hx + 500.0); // b is nearer now
        for t in (every + 620..2 * every).step_by(20) {
            g.conscript(t);
        }
        assert_eq!((g.queen_of(0), g.queen_of(1), g.tele.recrown), (Some(a), Some(lone), 1), "once this period");
        g.conscript(2 * every + 600);
        g.conscript(2 * every + 620);
        assert_eq!((g.queen_of(0), g.tele.recrown), (Some(b), 2), "once more the next period");
    }

    /// On the shipped map the server's HOTSPOT for periods 0..50 (seed 42) is the map-aware HotspotPath's,
    /// and every drop is on a rooftop pad.
    #[test]
    fn hotspot_follows_map_onto_pads() {
        let map = crate::load_terrain(Some(MAP), "").unwrap();
        let mut g = Game::new(Players::new(1), 42, 7, map.clone());
        let mut want = HotspotPath::new(42, &map);
        let mut out = Vec::new();
        for k in 0..50u32 {
            let tick = k * core().hotspot.every_ticks;
            run(&mut g, tick..tick + 1);
            want.seek(k as u64, &map);
            out.clear();
            g.hotspot(&mut out, tick);
            let f = |i: usize| f32::from_le_bytes(out[i..i + 4].try_into().unwrap()); // u16 len, u8 op, u32 tick, f32 x, f32 y
            assert_eq!((f(7), f(11)), (want.x as f32, want.y as f32), "period {k}");
            assert!(map.hot_at(want.x, want.y), "period {k} off the pads: ({}, {})", want.x, want.y);
        }
    }

    /// With an offset the hotspot and Yeti Pass follow the wire tick (internal + off), and so do the tick
    /// numbers in TICK_END, HOTSPOT and WELCOME.
    #[test]
    fn hotspot_and_numbers_follow_the_wire_tick() {
        let (mut a, mut b) = (game(), game());
        b.off = 7;
        run(&mut a, 1195..1201);
        run(&mut b, 1188..1194);
        assert_eq!((b.hot.x, b.hot.y), (a.hot.x, a.hot.y));
        assert_eq!((b.royal.pass, b.royal.suits), (a.royal.pass, a.royal.suits));
        assert!(b.royal.pass.is_some() && b.royal.suits == PASS_SUITS, "refilled on the jump");
        let mut out = Vec::new();
        let mut slot = None;
        b.handle(0, &mut slot, Msg::Hello(b"t".to_vec()), 1194, &mut out);
        // u16 len, u8 op, then the tick (WELCOME: after its u32 id)
        let wire_tick = |out: &[u8]| u32::from_le_bytes(out[3..7].try_into().unwrap());
        assert_eq!(wire_tick(&out[4..]), 1201, "WELCOME");
        out.clear();
        b.tick_end(&mut out, slot.unwrap(), 1194);
        assert_eq!(wire_tick(&out), 1201, "TICK_END");
        out.clear();
        b.hotspot(&mut out, 1194);
        assert_eq!(wire_tick(&out), 1201, "HOTSPOT");
    }

    /// With an offset the round schedule and the USE cooldown follow the wire tick as well.
    #[test]
    fn round_and_cooldown_follow_the_wire_tick() {
        let mut g = game();
        g.off = 7;
        run(&mut g, 592..593);
        assert_eq!(g.round.n, 0, "wire tick 599: still the warm-up");
        run(&mut g, 593..594);
        assert_eq!(g.round, Round { n: 1, start: 600, end: 6600 }, "wiped on wire tick 600");
        let a = join(&mut g, 594, (5000.0, 5000.0));
        msg(&mut g, a, Msg::Use(1), 594);
        assert_eq!(g.players.last_use[a], 601);
        g.off += core().use_.cooldown_ticks;
        msg(&mut g, a, Msg::Use(2), 595);
        assert_eq!(g.players.last_use[a], 602 + core().use_.cooldown_ticks, "the cooldown ran out on the wire clock");
    }

    /// On the shipped map LAYER 1 is accepted on a rooftop pad (TICK_END then says layer 1, and the player
    /// can't walk off the pad) and gets REJECT 16 off one; the pads allow no layer 2.
    #[test]
    fn layer_1_on_pads_only() {
        let mut g = Game::new(Players::new(1), 42, 7, crate::load_terrain(Some(MAP), "").unwrap());
        let (a, b) = (join(&mut g, 0, (2000.0, 2000.0)), join(&mut g, 0, (1000.0, 2000.0)));
        let mut reject16 = Vec::new();
        wire::reject(&mut reject16, 0x04, 16);
        assert_eq!(msg(&mut g, b, Msg::Layer(1), 0), reject16, "off the pads");
        assert_eq!(msg(&mut g, a, Msg::Layer(2), 0), reject16);
        assert_eq!(msg(&mut g, a, Msg::Layer(1), 0), Vec::<u8>::new());
        msg(&mut g, a, Msg::Move(1, 1.0, 0.0), 0);
        msg(&mut g, b, Msg::Move(1, 1.0, 0.0), 0);
        run(&mut g, 0..40);
        let mut te = Vec::new();
        g.tick_end(&mut te, a, 39);
        assert_eq!((g.players.x[a], te.last()), (2095.0, Some(&1)), "the pad ends at x = 2100");
        te.clear();
        g.tick_end(&mut te, b, 39);
        assert_eq!((g.players.x[b], te.last()), (1200.0, Some(&0)));
    }

    /// LAYER counts from the tick it is read: 3 units inside a pad's east edge, LAYER 1 with an east MOVE
    /// stays put that tick (on foot it would step off). Heading north-east it then slides north along the
    /// edge and stops in the pad's corner, every step bit for bit core::step_terrain's.
    #[test]
    fn layer_1_slides_along_pad_edge_like_step_terrain() {
        use tide::core::{step_terrain, unit_dir};
        let map = crate::load_terrain(Some(MAP), "").unwrap();
        let mut g = Game::new(Players::new(1), 42, 7, map.clone());
        let a = join(&mut g, 0, (2097.0, 2000.0));
        msg(&mut g, a, Msg::Move(1, 1.0, 0.0), 0);
        assert_eq!(msg(&mut g, a, Msg::Layer(1), 0), Vec::<u8>::new());
        run(&mut g, 0..1);
        assert_eq!((g.players.x[a], g.players.y[a]), (2097.0, 2000.0));
        msg(&mut g, a, Msg::Move(2, 1.0, 1.0), 1);
        let (dx, dy) = unit_dir(1.0, 1.0);
        let mut want = (2097.0f32, 2000.0f32);
        for t in 1..40 {
            run(&mut g, t..t + 1);
            want = step_terrain(&map, want.0, want.1, dx, dy, 1);
            assert_eq!((g.players.x[a].to_bits(), g.players.y[a].to_bits()), (want.0.to_bits(), want.1.to_bits()), "tick {t}");
        }
        assert!(want.0 == 2097.0 && want.1 > 2095.0 && want.1 < 2100.0, "stopped in the corner below y = 2100: {want:?}");
    }

    /// On the shipped map the ring rules read the rooftop drop: spawns land on foot at least 600 units from
    /// the ring, the conscript is the Elf nearest it, an Elf inside it picks up a present, and seed 42's
    /// second drop, on the same rooftop as the first, puts the pass halfway from it to (5,000, 5,000).
    #[test]
    fn ring_rules_on_rooftops() {
        let mut g = Game::new(Players::new(1), 42, 7, crate::load_terrain(Some(MAP), "").unwrap());
        let (hx, hy) = drop_at(&g, 0);
        let mut h1 = HotspotPath::new(42, &g.map);
        h1.seek(1, &g.map);
        assert!(g.map.hot_at(hx as f64, hy as f64) && (h1.x - hx as f64).hypot(h1.y - hy as f64) < 1000.0, "drops 0 and 1 share a rooftop");
        for _ in 0..40 {
            let mut slot = None;
            g.handle(0, &mut slot, Msg::Hello(b"t".to_vec()), 0, &mut Vec::new());
            let s = slot.unwrap();
            let (x, y) = (g.players.x[s], g.players.y[s]);
            assert!((x - hx).hypot(y - hy) >= 600.0 && g.players.layer[s] == 0 && g.map.allowed_at(x, y, 0), "spawn ({x}, {y})");
        }
        let near = join_team(&mut g, 0, (hx, hy), 0);
        let carrier = join_team(&mut g, 0, (hx + 150.0, hy), 0);
        run(&mut g, 0..1);
        assert_eq!(g.royal.queen[0].map(|q| q.slot), Some(near));
        assert!(g.players.gift[carrier]);
        run(&mut g, 1..1201);
        assert_eq!(g.royal.pass, Some((((h1.x + 5000.0) / 2.0) as f32, ((h1.y + 5000.0) / 2.0) as f32)));
    }

    /// PING through phase 2: the pinger and everyone within 150 (any team) get PINGED that tick only, with
    /// her team and post-move position; a second PING inside 2 s and a bad kind are ignored.
    #[test]
    fn ping_relayed_once_within_150_and_rate_limited() {
        let mut g = game();
        let a = put(&mut g, 1, (5000.0, 5000.0), 2, ELF);
        let b = put(&mut g, 1, (5005.0, 5150.0), 1, ELF); // another team, 150 from where a's move takes her
        let c = put(&mut g, 1, (5005.0, 5156.0), 2, ELF); // a teammate past it
        let frames = |g: &Game, s: usize| {
            let mut o = vec![];
            g.pinged(s, &mut o);
            o
        };
        msg(&mut g, a, Msg::Move(1, 1.0, 0.0), 10);
        msg(&mut g, a, Msg::Ping(3), 10);
        run(&mut g, 10..11);
        let mut want = vec![];
        ext::pinged(&mut want, g.players.id[a], 3, 2, 5005.0, 5000.0);
        assert_eq!([frames(&g, a), frames(&g, b), frames(&g, c)], [want.clone(), want, vec![]]);
        msg(&mut g, a, Msg::Move(2, 0.0, 0.0), 11);
        run(&mut g, 11..12);
        assert!(frames(&g, a).is_empty(), "relayed on its own tick only");
        for (t, kind, sent) in [(49, 1, false), (50, 0, false), (51, 5, false), (52, 4, true), (91, 4, false), (92, 4, true)] {
            msg(&mut g, a, Msg::Ping(kind), t);
            run(&mut g, t..t + 1);
            assert_eq!(frames(&g, b).len(), if sent { 12 } else { 0 }, "tick {t} kind {kind}");
        }
    }
}
