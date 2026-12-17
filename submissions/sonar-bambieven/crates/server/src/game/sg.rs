//! Sonar's game layer (docs/mmo-protocol.md): per-player vitals, phase-out,
//! XP, the leaderboard and the hooks the core game loop calls. Everything here
//! runs on the game thread,
//! (read-only, inside the parallel fan-out). Bots take exactly the same paths
//! as humans; they just never send PING or FIRE.
//!
//! Costs are event-driven: the per-tick work is the `active` list (players
//! that are hurt, charging a ping, or phased out: bots are never in it), the
//! live bullets, and the ping queue. Idle players cost nothing here.

use super::*;
use sonar::tune::{tune, Tune};
use std::collections::VecDeque;

pub const NONE: u32 = u32::MAX;
/// the killer in the damage pipeline when the Leviathan bites
pub const LEV_KILLER: u32 = u32::MAX - 1;
/// `other` in give_xp naming the Leviathan
pub const OTHER_LEV: usize = usize::MAX;
pub const ECHO_RING: usize = 64;
const NO_BULLET: u16 = u16::MAX;
/// stat counters (printed with the tick report)
pub const ST_PINGS: usize = 0;
pub const ST_FIRES: usize = 1;
pub const ST_HITS: usize = 2;
pub const ST_KILLS: usize = 3;
pub const ST_DROPPED: usize = 4;
pub const ST_REJECTS: usize = 5;

#[derive(Clone, Copy)]
pub struct Echo {
    pub pinger: u32,
    pub pinger_id: u32,
    pub wave: u16,
    /// 0 player, 1 bullet
    pub kind: u8,
    /// player slot, or bullet id
    pub target: u32,
    pub target_id: u32,
    /// kind 3 (PING_PASS, to a bystander): the ping's origin, the intensity
    /// and the flags byte, all decided when the ping started
    pub ox: f32,
    pub oy: f32,
    pub intensity: u8,
    pub flags: u8,
}

/// Live bullets, struct of arrays; removal swaps with the last.
pub struct Bullets {
    pub id: Vec<u16>,
    pub x: Vec<f32>,
    pub y: Vec<f32>,
    pub dx: Vec<f32>,
    pub dy: Vec<f32>,
    pub owner: Vec<u32>,
    pub owner_id: Vec<u32>,
    pub born: Vec<u32>,
    pub end: Vec<u32>,
    /// 0 torpedo, 1 tracer dart, 2 guided torpedo
    pub kind: Vec<u8>,
    /// damage in 16ths of an HP
    pub dmg: Vec<u16>,
    /// distance a tick
    pub spd: Vec<f32>,
    /// an Ambush torpedo (never on the wire)
    pub amb: Vec<bool>,
    /// position in the arrays by bullet id (NO_BULLET = none)
    pub index: Vec<u16>,
    next_id: u16,
}

impl Bullets {
    fn new() -> Self {
        Bullets {
            id: Vec::new(),
            x: Vec::new(),
            y: Vec::new(),
            dx: Vec::new(),
            dy: Vec::new(),
            owner: Vec::new(),
            owner_id: Vec::new(),
            born: Vec::new(),
            end: Vec::new(),
            kind: Vec::new(),
            dmg: Vec::new(),
            spd: Vec::new(),
            amb: Vec::new(),
            index: vec![NO_BULLET; 1 << 16],
            next_id: 1,
        }
    }
    pub fn len(&self) -> usize {
        self.id.len()
    }
    pub fn find(&self, id: u32) -> Option<usize> {
        let i = *self.index.get(id as usize)?;
        (i != NO_BULLET).then_some(i as usize)
    }
    #[allow(clippy::too_many_arguments)]
    pub fn push(&mut self, x: f32, y: f32, dx: f32, dy: f32, owner: u32, owner_id: u32, born: u32, end: u32, kind: u8, dmg: u16, spd: f32) -> u16 {
        // ids are unique among live bullets (at most `bullets_max` of 65535)
        while self.index[self.next_id as usize] != NO_BULLET || self.next_id == 0 {
            self.next_id = self.next_id.wrapping_add(1);
        }
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1);
        self.index[id as usize] = self.id.len() as u16;
        self.id.push(id);
        self.x.push(x);
        self.y.push(y);
        self.dx.push(dx);
        self.dy.push(dy);
        self.owner.push(owner);
        self.owner_id.push(owner_id);
        self.born.push(born);
        self.end.push(end);
        self.kind.push(kind);
        self.dmg.push(dmg);
        self.spd.push(spd);
        self.amb.push(false);
        id
    }
    pub fn remove(&mut self, i: usize) {
        let id = self.id[i];
        self.index[id as usize] = NO_BULLET;
        self.id.swap_remove(i);
        self.x.swap_remove(i);
        self.y.swap_remove(i);
        self.dx.swap_remove(i);
        self.dy.swap_remove(i);
        self.owner.swap_remove(i);
        self.owner_id.swap_remove(i);
        self.born.swap_remove(i);
        self.end.swap_remove(i);
        self.kind.swap_remove(i);
        self.dmg.swap_remove(i);
        self.spd.swap_remove(i);
        self.amb.swap_remove(i);
        if i < self.id.len() {
            self.index[self.id[i] as usize] = i as u16;
        }
    }
}

/// All of the game layer's state. Per-player arrays are indexed by slot, like
/// the world's.
/// Echo tracks a player may have running at once.
pub const TRACKS: usize = 8;

/// One echoed player (or decoy) the pinger keeps getting live positions of.
#[derive(Clone, Copy, Default)]
pub struct Track {
    pub on: bool,
    pub decoy: bool,
    /// a torpedo: `target` is the bullet id, `target_id` its birth tick
    pub bullet: bool,
    /// player slot, or object index for a decoy
    pub target: u32,
    pub target_id: u32,
    /// the id the echo carried (the owner's, for a decoy)
    pub wire_id: u32,
    pub pinger_id: u32,
    pub wave: u16,
    /// last tick a position is sent
    pub end: u32,
    pub x: f32,
    pub y: f32,
    pub heading: u16,
}

/// Fixed per-player track slots plus the list of players that have any.
#[derive(Default)]
pub struct Tracks {
    pub t: Vec<[Track; TRACKS]>,
    pub list: Vec<u32>,
    pub listed: Vec<bool>,
}

pub struct Sg {
    pub trk: Tracks,
    /// HP in sixteenths (regeneration is a fraction of an HP a tick)
    pub hp16: Vec<u16>,
    /// 0 alive, 1 phantom, 2 protected
    pub phase: Vec<u8>,
    pub until: Vec<u32>,
    pub last_dmg: Vec<u32>,
    pub charge: Vec<u8>,
    pub fire_ready: Vec<u32>,
    pub xp: Vec<u32>,
    pub kills: Vec<u16>,
    pub rank: Vec<u32>,
    /// the rank last told to the player (0 = never)
    pub rank_sent: Vec<u32>,
    att_sec: Vec<u32>,
    pub att_n: Vec<u8>,
    pub rej_sec: [Vec<u32>; 7],
    in_active: Vec<bool>,
    active: Vec<u32>,
    vit_flag: Vec<bool>,
    vit_list: Vec<u32>,
    pub bl: Bullets,
    pub pingq: VecDeque<(u32, u32)>,
    pub ring: Vec<Vec<Echo>>,
    wave_id: u16,
    pub spawns: usize,
    pub deliveries: u32,
    /// (killer, victim, weapon | killer class << 4)
    feed: Vec<(String, String, u8, u32, u32)>,
    lb: Vec<(u32, u32)>,
    /// the current top-10 X_LEADERBOARD frame, rebuilt with the ranks (every `rank_every_ticks`): broadcast every
    /// `leaderboard_ticks` and sent to each player as it joins, so nobody waits for the next broadcast (BUG-17)
    lb_frame: Vec<u8>,
    rank_total: u32,
    pub near: Vec<(f32, u32)>,
    pub reveal: Vec<(f32, u8, u32, u32)>,
    pub map_crc: u32,
    pub stat: [u64; 6],
    /// scratch for TORPEDOES: (viewer, distance bits, bullet index)
    tq: Vec<(u32, u32, u32)>,
}

impl Sg {
    pub fn new() -> Self {
        Sg {
            hp16: Vec::new(),
            phase: Vec::new(),
            until: Vec::new(),
            last_dmg: Vec::new(),
            charge: Vec::new(),
            fire_ready: Vec::new(),
            xp: Vec::new(),
            kills: Vec::new(),
            rank: Vec::new(),
            rank_sent: Vec::new(),
            att_sec: Vec::new(),
            att_n: Vec::new(),
            rej_sec: std::array::from_fn(|_| Vec::new()),
            in_active: Vec::new(),
            active: Vec::new(),
            vit_flag: Vec::new(),
            vit_list: Vec::new(),
            trk: Tracks::default(),
            bl: Bullets::new(),
            pingq: VecDeque::new(),
            ring: (0..ECHO_RING).map(|_| Vec::new()).collect(),
            wave_id: 0,
            spawns: 0,
            deliveries: 0,
            feed: Vec::new(),
            lb: Vec::new(),
            lb_frame: Vec::new(),
            rank_total: 0,
            near: Vec::new(),
            reveal: Vec::new(),
            map_crc: 0,
            stat: [0; 6],
            tq: Vec::new(),
        }
    }

    fn grow(&mut self, n: usize) {
        self.hp16.resize(n, 0);
        self.phase.resize(n, 0);
        self.until.resize(n, 0);
        self.last_dmg.resize(n, 0);
        self.charge.resize(n, 0);
        self.fire_ready.resize(n, 0);
        self.trk.t.resize(n, [Track::default(); TRACKS]);
        self.trk.listed.resize(n, false);
        self.xp.resize(n, 0);
        self.kills.resize(n, 0);
        self.rank.resize(n, 0);
        self.rank_sent.resize(n, 0);
        self.att_sec.resize(n, 0);
        self.att_n.resize(n, 0);
        for r in self.rej_sec.iter_mut() {
            r.resize(n, 0);
        }
        self.in_active.resize(n, false);
        self.vit_flag.resize(n, false);
    }

    pub fn next_wave(&mut self) -> u16 {
        self.wave_id = self.wave_id.wrapping_add(1);
        self.wave_id
    }

    pub fn mark_vit(&mut self, slot: usize) {
        if !self.vit_flag[slot] {
            self.vit_flag[slot] = true;
            self.vit_list.push(slot as u32);
        }
    }

    pub fn ensure_active(&mut self, slot: usize) {
        if !self.in_active[slot] {
            self.in_active[slot] = true;
            self.active.push(slot as u32);
        }
    }

    /// Spend one delivery of the per-tick budget.
    pub fn take_delivery(&mut self, cap: u32) -> bool {
        if self.deliveries >= cap {
            self.stat[ST_DROPPED] += 1;
            return false;
        }
        self.deliveries += 1;
        true
    }
}

/// One frame into `buf`.
#[inline]
pub fn frame(buf: &mut Vec<u8>, op: u8, f: impl FnOnce(&mut Vec<u8>)) {
    let a = begin(buf, op);
    f(buf);
    end(buf, a);
}

impl World {
    // ------------------------------------------------------------ lifecycle

    /// A player joined: reset its game state, tell it the numbers.
    pub(super) fn sg_join(&mut self, slot: usize) {
        let t = tune();
        if self.sg.hp16.len() <= slot {
            self.sg.grow(slot + 1);
        }
        self.bal.grow(slot + 1);
        self.bal_begin(slot);
        if self.bal.on {
            self.bal.life[slot].ai = false;
            self.bal.life[slot].build = 0;
        }
        let sg = &mut self.sg;
        sg.hp16[slot] = t.hp_max * 16;
        sg.phase[slot] = 0;
        sg.until[slot] = 0;
        sg.last_dmg[slot] = 0;
        sg.charge[slot] = 250;
        sg.fire_ready[slot] = 0;
        sg.xp[slot] = 0;
        sg.kills[slot] = 0;
        sg.rank[slot] = 0;
        sg.rank_sent[slot] = 0;
        sg.att_sec[slot] = 0;
        sg.att_n[slot] = 0;
        for r in sg.rej_sec.iter_mut() {
            r[slot] = 0;
        }
        sg.mark_vit(slot);
        let crc = sg.map_crc;
        frame(&mut self.views[slot].events, X_GAME_INFO, |b| put_game_info(b, t, crc));
        // the leaderboard as of the last rank pass (at most `rank_every_ticks` old), not at the next broadcast (BUG-17)
        self.views[slot].events.extend_from_slice(&self.sg.lb_frame);
        self.prog_join(slot);
        self.lev_join(slot);
    }

    // ------------------------------------------------------------ input

    /// An extension frame from a client.
    pub(super) fn sg_ext(&mut self, slot: usize, op: u8, payload: &[u8]) {
        match op {
            X_PING => self.on_ping(slot, payload),
            X_FIRE => self.on_fire(slot, payload),
            X_STAT => self.on_stat(slot, payload),
            X_PICK => self.on_pick(slot, payload),
            X_ABILITY => self.on_ability(slot, payload),
            X_SECONDARY => self.on_secondary(slot, payload),
            X_STEER => self.on_steer(slot, payload),
            _ => {}
        }
    }

    /// At most `attempts_per_second` PING/FIRE frames count per client a second;
    /// the rest are dropped without an answer.
    pub(super) fn attempt_ok(&mut self, slot: usize) -> bool {
        let sec = self.tick / TICK_HZ;
        let sg = &mut self.sg;
        if sg.att_sec[slot] != sec {
            sg.att_sec[slot] = sec;
            sg.att_n[slot] = 0;
        }
        if sg.att_n[slot] as u32 >= tune().attempts_per_second {
            return false;
        }
        sg.att_n[slot] += 1;
        true
    }

    /// REJECT for PING / FIRE, at most once a second per opcode.
    pub(super) fn xreject(&mut self, slot: usize, op: u8, reason: u8) {
        let i = (op - X_PING) as usize;
        let sec = self.tick / TICK_HZ + 1;
        if self.sg.rej_sec[i][slot] == sec {
            return;
        }
        self.sg.rej_sec[i][slot] = sec;
        self.sg.stat[ST_REJECTS] += 1;
        self.reject(slot, op, reason);
    }

    /// XP to a player (doubled in the surge), told with an XP frame.
    pub(super) fn give_xp(&mut self, slot: usize, base: u32, reason: u8, other_id: u32, other: Option<usize>) {
        // the Surge no longer doubles XP (it only recharges pings faster)
        let (surge, gain) = (false, base);
        let xp = self.sg.xp[slot].saturating_add(gain);
        self.sg.xp[slot] = xp;
        self.bal_xp(slot, gain, reason);
        if reason == 1 {
            self.sg.kills[slot] = self.sg.kills[slot].saturating_add(1);
            self.sg.mark_vit(slot);
        }
        let name = other.map_or("", |q| if q == OTHER_LEV { super::lev::lev_name(self.lev.kind) } else { self.names[q].as_str() });
        frame(&mut self.views[slot].events, X_XP, |b| {
            b.u8(reason).u8(surge as u8).u16(gain.min(u16::MAX as u32) as u16).u32(xp).u32(other_id).str(name);
        });
        self.prog_xp(slot);
    }

    /// TORPEDOES (item 9): every viewer gets one frame listing the enemy
    /// bullets inside the floodlight, nearest first, at most
    /// `torpedoes_max`. Work is per live bullet (a grid walk of the biggest
    /// floodlight), none when nothing is in flight.
    pub(super) fn send_torpedoes(&mut self) {
        if self.sg.bl.len() == 0 {
            return;
        }
        let t = tune();
        let r2 = t.floodlight * t.floodlight;
        let mut near = std::mem::take(&mut self.sg.near);
        let mut tq = std::mem::take(&mut self.sg.tq);
        tq.clear();
        for i in 0..self.sg.bl.len() {
            let (bx, by) = (self.sg.bl.x[i], self.sg.bl.y[i]);
            let ow = self.sg.bl.owner[i];
            let ex = if (ow as usize) < self.ids.len() && self.ids[ow as usize] == self.sg.bl.owner_id[i] { ow } else { NONE };
            ping::gather(&self.grid, &self.alive, &self.sg.phase, bx, by, t.floodlight, [ex, NONE], &mut near);
            for &(d2, q) in near.iter() {
                if d2 <= r2 {
                    tq.push((q, d2.to_bits(), i as u32));
                }
            }
        }
        tq.sort_unstable();
        let mut k = 0;
        while k < tq.len() {
            let q = tq[k].0;
            let mut e = k;
            while e < tq.len() && tq[e].0 == q {
                e += 1;
            }
            let n = (e - k).min(t.torpedoes_max);
            if self.sg.take_delivery(t.deliveries_per_tick) {
                let bl = &self.sg.bl;
                frame(&mut self.views[q as usize].unrel, X_TORPEDOES, |b| {
                    b.u8(n as u8);
                    for &(_, _, i) in &tq[k..k + n] {
                        let i = i as usize;
                        b.u16(bl.id[i]).f32(bl.x[i]).f32(bl.y[i]).u16(ping::ang16(bl.dx[i], bl.dy[i])).u8(bl.kind[i]);
                    }
                });
            }
            k = e;
        }
        self.sg.near = near;
        self.sg.tq = tq;
    }

    // ------------------------------------------------------------ the tick

    pub(super) fn sg_step(&mut self) {
        self.sg_active();
        self.objs_step();
        self.process_pings();
        self.step_bullets();
        self.send_torpedoes();
        self.emit_echoes();
        self.track_step();
        self.sg_social();
        self.flush_vitals();
    }

    pub(super) fn sg_end_tick(&mut self) {
        self.sg.spawns = 0;
        self.sg.deliveries = 0;
    }

    /// Phase timers, regeneration and ping charge for the players that need it.
    fn sg_active(&mut self) {
        let t = tune();
        let tick = self.tick;
        let mut i = 0;
        while i < self.sg.active.len() {
            let s = self.sg.active[i] as usize;
            if !self.alive[s] {
                self.sg.in_active[s] = false;
                self.sg.active.swap_remove(i);
                continue;
            }
            let (max16, regen16, full) = (self.pg.hp_max16[s], self.pg.regen16[s], self.pg.full[s]);
            let mut busy = false;
            let mut changed = false;
            match self.sg.phase[s] {
                1 => {
                    busy = true;
                    if tick >= self.sg.until[s] {
                        // rematerialize in place: protected for a while, full HP
                        self.sg.phase[s] = 2;
                        self.bal_rebirth(s);
                        self.sg.until[s] = tick + t.protect_ticks;
                        self.sg.hp16[s] = max16;
                        self.refresh_flags(s);
                        changed = true;
                    }
                }
                2 => {
                    busy = true;
                    if tick >= self.sg.until[s] {
                        self.sg.phase[s] = 0;
                        self.refresh_flags(s);
                        changed = true;
                        busy = false;
                    }
                }
                _ => {}
            }
            if self.sg.phase[s] != 1 && self.sg.hp16[s] < max16 {
                busy = true;
                if tick.wrapping_sub(self.sg.last_dmg[s]) >= t.regen_delay_ticks {
                    self.sg.hp16[s] = (self.sg.hp16[s] + regen16).min(max16);
                    if self.sg.hp16[s] >= max16 {
                        changed = true;
                    }
                }
            }
            if self.sg.charge[s] < full {
                self.sg.charge[s] = self.sg.charge[s].saturating_add(1).min(full);
                if self.sg.charge[s] >= full {
                    changed = true;
                } else {
                    busy = true;
                }
            }
            // resync the client's mirrors once a second while anything is changing
            if changed || (busy && (tick.wrapping_add(self.ids[s])) % TICK_HZ == 0) {
                self.sg.mark_vit(s);
            }
            if !busy {
                self.sg.in_active[s] = false;
                self.sg.active.swap_remove(i);
                continue;
            }
            i += 1;
        }
    }

    /// VITALS for everyone whose state changed this tick.
    fn flush_vitals(&mut self) {
        let tick = self.tick;
        let mut list = std::mem::take(&mut self.sg.vit_list);
        for &s in &list {
            let s = s as usize;
            self.sg.vit_flag[s] = false;
            if !self.alive[s] {
                continue;
            }
            let sg = &self.sg;
            let (hp, phase) = ((sg.hp16[s] + 15) >> 4, sg.phase[s]);
            let left = if phase == 0 { 0 } else { sg.until[s].saturating_sub(tick).min(u16::MAX as u32) as u16 };
            let cd = sg.fire_ready[s].saturating_sub(tick).min(255) as u8;
            let (charge, xp, kills) = (sg.charge[s], sg.xp[s], sg.kills[s]);
            frame(&mut self.views[s].events, X_VITALS, |b| {
                b.u32(tick).u16(hp).u8(phase).u16(left).u8(charge).u8(cd).u32(xp).u16(kills);
            });
        }
        list.clear();
        self.sg.vit_list = list;
    }

    /// Leaderboard, ranks and the kill feed.
    ///
    /// Ranks are recomputed every `rank_every_ticks` (one sort of everyone) and
    /// each player is checked once per that period, at its own phase: a RANK
    /// frame goes out only when the rank moved enough to matter (any move in the
    /// top 200, else at least 1% of the rank), so a bot in the middle of the
    /// pack costs a few bytes a second at most and a human sees changes within
    /// about a second.
    fn sg_social(&mut self) {
        let t = tune();
        let tick = self.tick;
        let (lbt, every) = (t.leaderboard_ticks, t.rank_every_ticks);
        if tick % every == 0 {
            let mut lb = std::mem::take(&mut self.sg.lb);
            lb.clear();
            for s in 0..self.alive.len() {
                if self.alive[s] {
                    lb.push((self.sg.xp[s], s as u32));
                }
            }
            let ids = &self.ids;
            lb.sort_unstable_by(|a, b| b.0.cmp(&a.0).then(ids[a.1 as usize].cmp(&ids[b.1 as usize])));
            self.sg.rank_total = lb.len() as u32;
            for (i, &(_, s)) in lb.iter().enumerate() {
                self.sg.rank[s as usize] = i as u32 + 1;
            }
            let n = lb.len().min(10);
            let (names, ids, lbf) = (&self.names, &self.ids, &mut self.sg.lb_frame);
            lbf.clear();
            frame(lbf, X_LEADERBOARD, |b| {
                b.u8(n as u8);
                for &(xp, s) in &lb[..n] {
                    b.u32(ids[s as usize]).u32(xp).str(&names[s as usize]);
                }
            });
            if tick % lbt == lbt / 2 {
                self.bcast.extend_from_slice(&self.sg.lb_frame);
            }
            self.sg.lb = lb;
        }
        let total = self.sg.rank_total;
        for s in 0..self.alive.len() {
            if !self.alive[s] || tick.wrapping_add(self.ids[s]) % every != 0 {
                continue;
            }
            let (rank, sent) = (self.sg.rank[s], self.sg.rank_sent[s]);
            if rank == 0 || rank == sent {
                continue;
            }
            if sent != 0 && rank > 200 && rank.abs_diff(sent) * 100 < rank {
                continue;
            }
            self.sg.rank_sent[s] = rank;
            frame(&mut self.views[s].events, X_RANK, |b| {
                b.u32(rank).u32(total);
            });
        }
        if tick % t.kill_feed_ticks == 0 && !self.sg.feed.is_empty() {
            let feed = &self.sg.feed;
            frame(&mut self.bcast, X_KILL_FEED, |b| {
                b.u8(feed.len() as u8);
                for (k, v, wc, kid, vid) in feed {
                    b.str(k).str(v).u8(*wc).u32(*kid).u32(*vid);
                }
            });
            self.sg.feed.clear();
        }
    }

    /// `wc` = weapon (low nibble: 0 torpedo, 1 guided, 2 mine, 3 shockwave,
    /// 4 Leviathan) | killer class << 4 (7 = Leviathan).
    /// `kid`/`vid` are the player ids (0xFFFFFFFF Leviathan, 0 nobody).
    pub(super) fn feed_push(&mut self, killer: &str, victim: &str, wc: u8, kid: u32, vid: u32) {
        if self.sg.feed.len() < 5 {
            self.sg.feed.push((killer.to_string(), victim.to_string(), wc, kid, vid));
        }
    }
}

/// GAME_INFO payload (docs/mmo-protocol.md 5.1): 53 bytes.
pub fn put_game_info(b: &mut Vec<u8>, t: &Tune, map_crc: u32) {
    b.u8(GAME_PROTO).u32(map_crc);
    b.u16(t.hp_max)
        .u16(t.regen_delay_ticks as u16)
        .u16((t.regen_per_tick * 16.0).round() as u16)
        .u16(t.ping_full_ticks as u16)
        .u16(t.fire_cd_ticks as u16)
        .u16(t.wave_speed as u16)
        .u16(t.wave_range as u16)
        .u16(t.hit_wave_range as u16)
        .u16(t.kill_wave_range as u16)
        .u16(t.bullet_speed as u16)
        .u16(t.bullet_life_ticks as u16)
        .u16(t.phantom_ticks as u16)
        .u16(t.protect_ticks as u16)
        .u16(t.hear_fire as u16)
        .u16(t.hear_hit as u16)
        .u16(t.hear_kill as u16)
        .u16(t.hear_impact as u16)
        .u16(0) // hear_salvage: removed in round 4, slot kept for layout
        // Leviathan numbers the client draws with
        .u16(t.lev_radius as u16)
        .u16(t.lev_hp as u16)
        .u16(t.lev_bite_range as u16)
        .u16(t.lev_windup_ticks as u16)
        .u16(t.lev_fade_band as u16)
        // round 3 tail: the floodlight the client draws, and the Leviathan's far silhouette radius
        .u16(t.floodlight as u16)
        .u16(t.lev_far_r as u16);
}
