//! One tick's apply phase (worker 0) and send phase (each worker), and the absolute-deadline clock.

use crate::actions::{apply_layer, apply_move, apply_use, step, UseReply};
use crate::ext::{self, due, Event, BOARD, MAX_EVENTS, SLEIGH, TOPPLE, WIN, MINIMAP, PAINT_WINDOW, ROUND_BOARD, SCORES, SCORES_EVERY};
use crate::game::{
    assign_team, in_truce, is_round_end, land_tick, landing, leader, nearest_enemy, paint_cell, ranks, ring_leader, round_of, team_pick_allowed, throw_flags, Paint, Royal, Scores, Zone, AIM_FRESH, SPLAT_R,
    TEAMS, THROW_HOLD,
};
use crate::grid::Grid;
use crate::names;
use crate::packer::{pack_tick, Hdr};
use crate::players::{Players, NEVER, SLOTS_PER_WORKER};
use crate::server::{Msg, Net, Session, St};
use crate::spawn::{spawn, Occupancy};
use crate::stats::Stats;
use crate::vis::{view, ViewOut};
use crate::wire;
use std::sync::atomic::Ordering::Relaxed;
use tide::core::{core, HotspotPath};
use tide::map::TerrainMap;
use tide::proto::C_USE;
use tide::rng::SplitMix64;

pub const TICK_NS: u64 = 50_000_000;
/// Reliable wire bytes per client per tick. A join into a crowd queues an INFO (24 B) per player in
/// view; 64 KiB carries about 2,700 of them the same tick, so new messages never wait under normal
/// load. It is at most about 50 reliable segments, leaving 200 of the 255 for STATE records.
const DUE_BUDGET: usize = 64 * 1024;
/// `wire::leave` takes at most 320 ids (one 1,289-byte frame).
const LEAVE_IDS: usize = 320;
const FLUSH_EVERY: usize = 32;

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
    grid: Grid,
    occ: Occupancy,
    names: Vec<String>,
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
    /// SLEIGH, TOPPLE and WIN events, with their ticks; those older than 40 ticks are dropped on push.
    royal_events: Vec<(u32, Event)>,
    /// Points (Fresh Tracks plus merit) ranks by slot, and the ROUND_BOARD frame, both from the last tick that is a multiple of 40.
    ranks: Vec<u16>,
    board: Vec<u8>,
    /// The last round's winner, from its frozen scores.
    winner: Option<u8>,
    /// Extension bytes queued in phase 2 (GAME_HELLO), for the stats.
    pub ext_bytes: u64,
}

impl Game {
    pub fn new(players: Players, seed: u64, entropy: u64) -> Self {
        let n = players.alive.len();
        let map = TerrainMap::open();
        let hot = HotspotPath::new(seed, &map);
        Game {
            players,
            grid: Grid::new(n),
            occ: Occupancy::new(),
            names: vec![String::new(); n],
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
            winner: None,
            ext_bytes: 0,
        }
    }

    fn game_hello(&mut self, out: &mut Vec<u8>, team: u8) {
        let at = out.len();
        ext::game_hello(out, self.seed, team);
        self.ext_bytes += (out.len() - at) as u64;
    }

    /// The SCORES events for `tick`'s window (see `ext`): WIN, TOPPLE, SLEIGH, then big throws, each
    /// newest first, at most 3.
    fn events(&self, tick: u32, out: &mut Vec<Event>) {
        out.clear();
        let recent = |e: &&(u32, Event)| tick.wrapping_sub(e.0) < SCORES_EVERY;
        for kind in [WIN, TOPPLE, SLEIGH] {
            out.extend(self.royal_events.iter().rev().filter(recent).map(|e| e.1).filter(|e| e.kind == kind));
        }
        out.extend(self.big_throws.iter().rev().filter(recent).map(|e| e.1));
        out.truncate(MAX_EVENTS);
    }

    /// The live Queen of `team` in whole units, else (0xFFFF, 0xFFFF).
    pub fn queen_xy(&self, team: u8) -> (u16, u16) {
        let p = &self.players;
        match self.royal.queen[team as usize] {
            Some(q) if p.alive[q.slot] && p.id[q.slot] == q.id => (p.x[q.slot] as u16, p.y[q.slot] as u16),
            _ => (0xFFFF, 0xFFFF),
        }
    }

    fn hotspot(&self, out: &mut Vec<u8>, tick: u32) {
        wire::hotspot(out, tick, self.hot.x as f32, self.hot.y as f32, core().hotspot.radius as f32);
    }

    /// One client message, at the tick boundary; replies go to `out`.
    fn handle(&mut self, w: usize, slot: &mut Option<usize>, m: Msg, tick: u32, out: &mut Vec<u8>) {
        match (m, *slot) {
            (Msg::Hello(raw), None) => {
                let id = self.next_id;
                // shortcut: no free slot of this id's residue in the worker range ignores the HELLO
                // (needs over 2,048 players of one residue on one worker); the client times out
                let Some(s) = self.players.alloc(w, id, tick) else { return };
                self.next_id += 1;
                self.live += 1;
                // Don't spawn into the brawl: the quietest of 8 spots away from the drop.
                let (x, y) = spawn(&mut self.rng, (self.hot.x, self.hot.y), &self.occ);
                (self.players.x[s], self.players.y[s]) = (x, y);
                self.names[s] = names::sanitize(&raw, id);
                let team = assign_team(&self.team_n);
                self.players.team[s] = team;
                self.team_n[team as usize] += 1;
                *slot = Some(s);
                self.ranks[s] = 0; // unranked until the next ranking, not the slot's last occupant's rank
                wire::welcome(out, id, tick, x, y, &self.names[s]);
                self.game_hello(out, team);
                self.hotspot(out, tick);
            }
            (Msg::Move(seq, dx, dy), Some(s)) => apply_move(&mut self.players, s, seq, dx, dy),
            (Msg::Use(seq), Some(s)) => match apply_use(&mut self.players, s, tick, self.rng.f64()) {
                UseReply::Result { outcome, balance } => {
                    wire::result(out, seq, outcome, balance);
                    let id = self.players.id[s];
                    self.throws.push(Throw { slot: s, id, use_tick: tick, land: land_tick(tick, id), outcome: outcome as u8 });
                }
                UseReply::TooSoon => wire::reject(out, C_USE, 15),
            },
            (Msg::Aim(dx, dy), Some(s)) => self.players.aim[s] = (dx, dy, tick),
            (Msg::TeamPick(team), Some(s)) if team_pick_allowed(self.players.joined[s], tick, team) => {
                self.team_n[self.players.team[s] as usize] -= 1;
                self.team_n[team as usize] += 1;
                self.players.team[s] = team;
                self.game_hello(out, team);
            }
            (Msg::Crown, _) => {} // Task 4
            (Msg::Layer(layer), Some(_)) => {
                if let Some((op, reason)) = apply_layer(layer) {
                    wire::reject(out, op, reason);
                }
            }
            _ => {} // nothing counts before HELLO (CROWN too), only the first HELLO does, and a bad TEAM_PICK is ignored
        }
    }

    /// After the messages: movement; on a round's first tick, the winner and Fresh Snowfall; footprints on
    /// the post-move cells (not in the truce); spawn occupancy, the grid sort, this tick's landings (they
    /// need the sorted grid and set flags); the sleigh load and drop zone; ranks; then the records.
    fn advance(&mut self, tick: u32) {
        let n = self.players.alive.len();
        step(&mut self.players, 0..n);
        if is_round_end(tick) {
            // the truce froze the scores every client saw last; this tick's footprints open the new round
            self.winner = leader(&self.scores.team);
            self.paint.wipe();
            self.scores.reset();
            self.players.fresh.fill(0);
        }
        let truce = in_truce(tick);
        if !truce {
            for s in (0..n).filter(|&s| self.players.alive[s]) {
                let (cell, team) = (paint_cell(self.players.x[s], self.players.y[s]), self.players.team[s]);
                let (sc, fresh) = (&mut self.scores, &mut self.players.fresh[s]);
                self.paint.set(cell, team, |_, old| painted(sc, fresh, old, team + 1));
            }
        }
        self.occ.rebuild(&self.players);
        self.grid.sort(&self.players);
        self.land_throws(tick, truce);
        // a jump tick is never in the truce: the ring Santa leaves loads the sleigh, then the zone follows `hot`
        let every = core().hotspot.every_ticks;
        if tick % every == 0 && tick > 0 {
            debug_assert!(!truce);
            let old = self.zone.centre();
            if let Some(team) = ring_leader(&self.paint, &self.zone) {
                self.royal.loads[team as usize] += 1;
                self.push_royal(tick, Event { id: tick / every - 1, kind: SLEIGH, team, x: old.0 as u16, y: old.1 as u16 });
                if let Some(w) = self.royal.check_win(team, 0) {
                    self.push_royal(tick, Event { id: w.id, kind: WIN, team: w.team, x: w.path as u16, y: 0 });
                }
            }
            self.royal.on_jump(old, (self.hot.x, self.hot.y));
        }
        self.zone = Zone::new(self.hot.x, self.hot.y);
        if tick % SCORES_EVERY == 0 || self.board.is_empty() {
            self.rank(tick);
        }
        self.grid.encode(&self.players, tick);
    }

    fn push_royal(&mut self, tick: u32, e: Event) {
        self.royal_events.retain(|o| tick.wrapping_sub(o.0) < SCORES_EVERY);
        self.royal_events.push((tick, e));
    }

    /// Fresh Tracks ranks, and the ROUND_BOARD of the top 10 (ties to the lower id).
    fn rank(&mut self, tick: u32) {
        let p = &self.players;
        let pts: Vec<u32> = (0..p.alive.len()).map(|s| p.points(s)).collect();
        self.ranks = ranks(&pts, &p.alive);
        let key = |&s: &usize| (std::cmp::Reverse(pts[s]), p.id[s]);
        let mut top: Vec<usize> = (0..p.alive.len()).filter(|&s| p.alive[s]).collect();
        if top.len() > BOARD {
            top.select_nth_unstable_by_key(BOARD - 1, key);
            top.truncate(BOARD);
        }
        top.sort_unstable_by_key(key);
        let rows: Vec<(&str, u8, u32)> = top.iter().map(|&s| (self.names[s].as_str(), p.team[s], pts[s])).collect();
        self.board.clear();
        ext::round_board(&mut self.board, round_of(tick), &rows);
    }

    /// Lands the throws due at `tick`, in USE order, from the thrower's current position.
    fn land_throws(&mut self, tick: u32, truce: bool) {
        let mut q = std::mem::take(&mut self.throws);
        q.retain(|t| {
            if t.land > tick {
                return true;
            }
            let (p, s) = (&mut self.players, t.slot);
            if !p.alive[s] || p.id[s] != t.id {
                return false; // the thrower left
            }
            // freshness counts from the USE; an AIM after it (say later in the same message) is age 0
            let (ax, ay, at) = p.aim[s];
            let aim = (at != NEVER && t.use_tick.saturating_sub(at) <= AIM_FRESH).then_some((ax, ay));
            let enemy = nearest_enemy(&self.grid, p, s).map(|e| (p.x[e], p.y[e]));
            let ((x, y), octant) = landing((p.x[s], p.y[s]), aim, enemy, self.rng.f64() as f32);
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
            if !truce {
                let (sc, fresh) = (&mut self.scores, &mut p.fresh[s]);
                self.paint.splat(x, y, SPLAT_R[t.outcome as usize], team, |_, old| painted(sc, fresh, old, team + 1));
            }
            false
        });
        self.throws = q;
    }
}

/// Phase 2 (worker 0 alone): the hotspot period of `tick` first, so a join on a period's first tick gets
/// the new HOTSPOT; then every worker's leaves and client messages in arrival order; then `advance`.
pub(crate) fn apply(g: &mut Game, workers: &mut [&mut Vec<Session>], tick: u32) {
    g.hot.seek((tick / core().hotspot.every_ticks) as u64, &g.map);
    let mut out = Vec::new();
    for (w, sess) in workers.iter_mut().enumerate() {
        for s in sess.iter_mut() {
            match s.st {
                St::Closing => {
                    if let Some(slot) = s.slot.take() {
                        g.team_n[g.players.team[slot] as usize] -= 1;
                        g.players.free(slot, tick);
                        g.live -= 1;
                    }
                    s.st = St::Free;
                }
                St::Open if !s.inbox.is_empty() => {
                    out.clear();
                    for m in s.inbox.drain(..) {
                        g.handle(w, &mut s.slot, m, tick, &mut out);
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
}

#[derive(Default)]
pub(crate) struct SendScratch {
    view: ViewOut,
    frames: Vec<u8>,
    tick_end: Vec<u8>,
    out: Vec<u8>,
    events: Vec<Event>,
    /// This tick's MINIMAP frame, the same for every player: built once per worker per tick.
    minimap: Vec<u8>,
    minimap_tick: Option<u32>,
}

/// Phase 3 (each worker, its own sessions): HOTSPOT on a period's first tick, LEAVE and INFO from the
/// visibility pass, the extension pushes due for this player (`ext::due`), then due reliable messages,
/// STATE records and TICK_END, sent as soon as each client is built (`sendmmsg` every 32 clients).
#[allow(clippy::too_many_arguments)]
pub(crate) fn send(net: &mut Net, g: &Game, sess: &mut [Session], rows: &mut [u64], wpr: usize, w: usize, tick: u32, x: &mut SendScratch, stats: &Stats) {
    let p = &g.players;
    let mut built = 0;
    for i in 0..sess.len() {
        let Some(slot) = sess[i].slot.filter(|_| sess[i].st == St::Open) else { continue };
        let s = &mut sess[i];
        let row = &mut rows[(slot - w * SLOTS_PER_WORKER) * wpr..][..wpr];
        let joined_now = p.joined[slot] == tick;
        if joined_now {
            row.fill(0); // a new occupant of the slot starts seeing nobody
        }
        x.frames.clear();
        if tick % core().hotspot.every_ticks == 0 && !joined_now {
            g.hotspot(&mut x.frames, tick); // joiners already got this period's in their WELCOME bundle
        }
        view(tick, slot, p, &g.grid, row, &mut x.view);
        for ids in x.view.leaves.chunks(LEAVE_IDS) {
            wire::leave(&mut x.frames, tick, ids);
        }
        for &o in &x.view.info {
            wire::info(&mut x.frames, p.id[o], &g.names[o]);
        }
        let (id, ext_at) = (p.id[slot], x.frames.len());
        if due(SCORES, tick, id) {
            g.events(tick, &mut x.events);
            let team = p.team[slot];
            let r = &g.royal;
            let f = ext::ScoresFrame {
                tick,
                territory: &g.scores.team,
                players: &g.team_n,
                stocking: r.stocking.map(|v| v.min(255) as u8),
                crowns_loads: r.crowns_loads(),
                pass: r.pass_byte(team),
                win: r.win_byte(),
                queen: g.queen_xy(team),
                points: p.points(slot),
                rank: g.ranks[slot],
            };
            ext::scores(&mut x.frames, &f, &x.events);
        }
        if due(PAINT_WINDOW, tick, id) {
            let (cx, cy) = ext::window_origin(p.x[slot], p.y[slot]);
            ext::paint_window(&mut x.frames, tick, &g.paint, cx, cy);
        }
        if due(MINIMAP, tick, id) {
            if x.minimap_tick != Some(tick) {
                x.minimap.clear();
                ext::minimap(&mut x.minimap, tick, &g.paint);
                x.minimap_tick = Some(tick);
            }
            x.frames.extend_from_slice(&x.minimap);
        }
        if due(ROUND_BOARD, tick, id) {
            x.frames.extend_from_slice(&g.board);
        }
        if x.frames.len() > ext_at {
            stats.ext_bytes.fetch_add((x.frames.len() - ext_at) as u64, Relaxed);
        }
        if !x.frames.is_empty() {
            s.out.push(&x.frames);
        }
        if s.out.over_limit() {
            net.close(sess, i, true); // the client stopped acking
            continue;
        }
        let due = s.out.due(tick, DUE_BUDGET);
        let resent = due.iter().filter(|d| d.0 <= s.max_sent).count();
        s.max_sent = due.last().map_or(s.max_sent, |d| d.0.max(s.max_sent));
        let rel: Vec<(u32, &[u8])> = due.into_iter().map(|(seq, r)| (seq, s.out.body(r))).collect();
        x.tick_end.clear();
        wire::tick_end(&mut x.tick_end, tick, p.move_seq[slot], p.x[slot], p.y[slot], p.flags(slot, tick), 0);
        x.out.clear();
        let hdr = Hdr { session: s.sid, ack: s.inp.ack(), tick, rel_next: s.out.rel_next() };
        let pk = pack_tick(&mut x.out, &hdr, &rel, &x.view.records, &x.tick_end);
        for &(at, len, segs) in &pk.msgs {
            net.batches[s.sock].push(s.addr, &x.out[at..at + len], segs);
        }
        stats.tx_bytes.fetch_add(x.out.len() as u64, Relaxed);
        stats.tx_pkts.fetch_add(pk.nseg as u64, Relaxed);
        stats.resends.fetch_add(resent as u64, Relaxed);
        built += 1;
        if built % FLUSH_EVERY == 0 {
            flush(net, stats);
        }
    }
    flush(net, stats);
}

fn flush(net: &mut Net, stats: &Stats) {
    for (b, s) in net.batches.iter_mut().zip(&net.socks) {
        let r = b.flush(s);
        stats.eagain.fetch_add(r.eagain as u64, Relaxed);
        stats.other_err.fetch_add(r.other_err as u64, Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::game::{land_tick, paint_cell, throw_flags, Queen, Win, PAINT, SLEIGH_RIDE};
    use crate::grid::cell_of;

    fn game() -> Game {
        Game::new(Players::new(1), 42, 7)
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
        g.grid.rec(i)[12]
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
        for t in 0..=land + 4 {
            g.advance(t);
            let want = if (land..land + 4).contains(&t) { thrown } else { 1 };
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
        crate::ext::game_hello(&mut want, 42, 3);
        assert_eq!(msg(&mut g, s[0], Msg::TeamPick(3), 110), want);
        assert_eq!((g.players.team[s[0]], g.team_n), (3, [1, 1, 1, 2]));
        // a leaver frees its team's place for the next join
        let mut sess = vec![Session::new(St::Closing, 0, ([127, 0, 0, 1], 1).into(), 0, 0, 111)];
        sess[0].slot = Some(s[1]);
        apply(&mut g, &mut [&mut sess], 111);
        assert_eq!(g.team_n, [1, 0, 1, 2]);
        let next = join(&mut g, 112, (0.0, 0.0));
        assert_eq!(g.players.team[next], 1);
    }

    fn painted_cells(g: &Game) -> Vec<usize> {
        (0..PAINT * PAINT).filter(|&c| g.paint.get(c) != 0).collect()
    }

    /// Phase 2 for `ticks`, with no sessions.
    fn run(g: &mut Game, ticks: std::ops::Range<u32>) {
        ticks.for_each(|t| apply(g, &mut [], t));
    }

    /// Paint counts before the truce; in the truce nothing paints and scores and Fresh Tracks freeze,
    /// while USE still answers and throws still show; at 6600 the frozen leader wins, then Fresh Snowfall.
    #[test]
    fn wipe_at_round_end_resets_paint_scores_fresh() {
        let mut g = game();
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
        assert_eq!(g.winner, Some(0), "the frozen leader wins");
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
        let mut g = game();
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

    #[test]
    fn sleigh_win_on_third_load() {
        let mut g = game();
        let mut h0 = HotspotPath::new(42, &g.map);
        h0.seek(0, &g.map);
        join(&mut g, 1190, (h0.x as f32, h0.y as f32));
        g.royal.loads[0] = 2;
        run(&mut g, 1190..1201);
        assert_eq!(g.royal.won, Some(Win { team: 0, path: SLEIGH_RIDE, id: 0 }));
        let mut ev = Vec::new();
        g.events(1239, &mut ev);
        assert!(ev.contains(&Event { id: 0, kind: WIN, team: 0, x: 2, y: 0 }), "{ev:?}");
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
        (g.players.fresh[a], g.players.fresh[b], g.players.merit[b]) = (5, 3, 10);
        g.rank(40);
        assert_eq!((g.ranks[a], g.ranks[b]), (2, 1));
        let mut r = tide::proto::Rd::new(&g.board[3..]);
        let _round = r.u32();
        assert_eq!(r.u8(), Some(2));
        assert_eq!((r.str(), r.u8(), r.u32()), (Some("t"), Some(g.players.team[b]), Some(13)));
        assert_eq!((r.str(), r.u8(), r.u32()), (Some("t"), Some(g.players.team[a]), Some(5)));
    }

    #[test]
    fn crown_is_ignored() {
        let mut g = game();
        let (mut out, mut slot) = (Vec::new(), None);
        g.handle(0, &mut slot, Msg::Crown, 5, &mut out);
        assert!(slot.is_none() && out.is_empty(), "before HELLO");
        let a = join(&mut g, 5, (100.0, 100.0));
        assert!(msg(&mut g, a, Msg::Crown, 6).is_empty());
        assert!(g.royal.queen.iter().all(|q| q.is_none()));
    }
}
