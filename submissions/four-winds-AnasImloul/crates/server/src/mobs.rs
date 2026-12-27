//! The Yokai Marsh and the oni raids. Worker 0 runs both in its phase A; everyone else reaches them by mail (hits) and
//! sees them through board::MobView (MOBS frames) and board::RaidView (RAID frames).

use crate::board::{MobRec, MobView, RaidView};
use crate::game::*;
use crate::pack::body;
use crate::post::{Line, Mail, EVERYONE, NO_SLOT};
use crate::table::{table, FOODS};
use crate::view;
use crate::worker::Shared;
use crate::world::{cell_idx, GRID};
use std::sync::atomic::Ordering::{Acquire, Relaxed, Release};
use tide::rng::SplitMix64;

/// Yokai ids: MOB_BIT | generation << 12 | index. Oni ids: ONI_BIT | raid number.
pub const MOB_BIT: u32 = 0x8000_0000;
pub const ONI_BIT: u32 = 0xC000_0000;
const INDEX_MASK: u32 = 0xFFF;
/// How close a yokai must come to a ninja to hurt it, and how often it may.
const TOUCH: f32 = 14.0;
const BITE_EVERY: u32 = 20;
/// A yokai goes after the nearest ninja this close.
const AGGRO: f32 = 120.0;
const RESPAWN: u32 = 400;
const WAKE_EVERY: u32 = 20;
/// A raid is announced this long before the oni leaves its lair, and lingers this long after it falls or arrives.
const COMING: u32 = 600;
const LINGER: u32 = 200;
const SMASH_EVERY: u32 = 20;
/// How far RAID updates reach while the oni marches, and how often they go.
pub const RAID_REACH: f32 = 1500.0;
pub const RAID_EVERY: u32 = 20;
const HEAR: f32 = 150.0;

pub fn is_oni(id: u32) -> bool {
    id & ONI_BIT == ONI_BIT
}

struct Yokai {
    id: u32,
    kind: u8,
    x: f32,
    y: f32,
    hp: u16,
    hp_max: u16,
    facing: u8,
    /// dead until then (0: alive)
    dead_until: u32,
    dir: (f32, f32),
    turn_at: u32,
    bite_ready: u32,
    awake: bool,
    wake_at: u32,
    gen: u32,
    /// the last ninja to hit it (slot, id), who gets the drops
    last: (u32, u32),
}

struct Raid {
    n: u32,
    state: u8,
    boss: u8,
    clan: u8,
    x: f32,
    y: f32,
    hp: u32,
    hp_max: u32,
    start: u32,
    smash_at: u32,
    end_at: u32,
    last_tick: u32,
    /// (slot, id, damage, profile) of everyone who struck it
    strikers: Vec<(u32, u32, u32, u64)>,
}

pub struct Wild {
    yokai: Vec<Yokai>,
    raid: Option<Raid>,
    /// the next raid's number
    next: u32,
    rng: SplitMix64,
}

impl Wild {
    pub fn new(seed: u64) -> Wild {
        let y = &table().yokai;
        let mut rng = SplitMix64(seed ^ 0x59_4F_4B_41_49);
        let yokai = (0..y.max.min(INDEX_MASK as usize))
            .map(|i| {
                let kind = rng.below(y.kinds.len() as u32) as u8;
                let (x, yy) = marsh_spot(&mut rng);
                let hp = y.kinds[kind as usize].hp.max(1);
                Yokai { id: MOB_BIT | i as u32, kind, x, y: yy, hp, hp_max: hp, facing: 0, dead_until: 0, dir: (0.0, 0.0), turn_at: 0, bite_ready: 0, awake: false, wake_at: i as u32 % WAKE_EVERY, gen: 0, last: (NO_SLOT, 0) }
            })
            .collect();
        Wild { yokai, raid: None, next: 0, rng }
    }

    /// A hit from a player (mail to worker 0).
    #[allow(clippy::too_many_arguments)]
    pub fn on_hit(&mut self, sh: &Shared, tick: u32, step: u32, mob: u32, dmg: u16, from: (u32, u32), profile: u64, kind: u8, element: u8) {
        let lines = unsafe { sh.post.lines(step, 0) };
        if is_oni(mob) {
            let Some(r) = self.raid.as_mut().filter(|r| ONI_BIT | r.n == mob && r.state == RAID_MARCHING) else { return };
            let d = (dmg as u32).min(r.hp);
            r.hp -= d;
            match r.strikers.iter_mut().find(|s| s.3 == profile) {
                Some(s) => { s.0 = from.0; s.1 = from.1; s.2 += d; }
                None => r.strikers.push((from.0, from.1, d, profile)),
            }
            let pct = hp_pct(r.hp, r.hp_max);
            lines.push(Line { op: S_HIT, x: r.x, y: r.y, r2: HEAR * HEAR, clan: NOBODY, body: body::hit(mob, from.1, dmg.min(255) as u8, pct, kind, element) });
            if r.hp == 0 {
                self.oni_falls(sh, tick, step);
            } else {
                sh.raid.hp_pct.store(pct, Relaxed);
            }
            return;
        }
        let i = (mob & INDEX_MASK) as usize;
        let Some(y) = self.yokai.get_mut(i).filter(|y| y.id == mob && y.dead_until == 0) else { return };
        y.hp = y.hp.saturating_sub(dmg);
        y.last = from;
        lines.push(Line { op: S_HIT, x: y.x, y: y.y, r2: HEAR * HEAR, clan: NOBODY, body: body::hit(mob, from.1, dmg.min(255) as u8, hp_pct(y.hp as u32, y.hp_max as u32), kind, element) });
        if y.hp == 0 {
            y.dead_until = tick + RESPAWN;
            let t = table();
            let k = &t.yokai.kinds[y.kind as usize];
            let ryo = k.ryo[0] + self.rng.below(k.ryo[1].saturating_sub(k.ryo[0]) + 1);
            let food = if self.rng.f64() < t.yokai.drops.food_chance { self.rng.below(FOODS as u32) as u8 } else { NO_PET };
            let token = self.rng.f64() < t.yokai.drops.token_chance;
            let (slot, id) = y.last;
            if slot != NO_SLOT {
                let m = Mail::Grant { profile: 0, slot, id, ryo, scrolls: 0, merit: 0, food, token, quest: QK_YOKAI };
                unsafe { sh.post.outbox(step, 0, slot as usize / sh.per).push(m) };
            }
        }
    }

    pub fn step(&mut self, sh: &Shared, tick: u32, step: u32) {
        self.raid_step(sh, tick, step);
        self.marsh_step(sh, tick, step);
        self.publish(&sh.mobs, step);
    }

    fn marsh_step(&mut self, sh: &Shared, tick: u32, step: u32) {
        let yt = &table().yokai;
        let w = &sh.world;
        let (gid, gslot, gx, gy, grec) = unsafe { (w.gid.slice(), w.gslot.slice(), w.gx.slice(), w.gy.slice(), w.grec.slice()) };
        let [x0, y0, x1, y1] = yt.marsh;
        for y in self.yokai.iter_mut() {
            if y.dead_until != 0 {
                if tick < y.dead_until {
                    continue;
                }
                let (x, yy) = marsh_spot(&mut self.rng);
                y.gen = y.gen.wrapping_add(1);
                y.id = MOB_BIT | (y.gen & 0x7FFFF) << 12 | (y.id & INDEX_MASK);
                y.kind = self.rng.below(yt.kinds.len() as u32) as u8;
                y.hp_max = yt.kinds[y.kind as usize].hp.max(1);
                (y.x, y.y, y.hp, y.dead_until, y.last) = (x, yy, y.hp_max, 0, (NO_SLOT, 0));
            }
            if tick >= y.wake_at {
                y.wake_at = tick + WAKE_EVERY;
                y.awake = any_near(sh, y.x, y.y, yt.wake);
            }
            if !y.awake {
                continue;
            }
            if tick >= y.turn_at {
                y.turn_at = tick + 10 + self.rng.below(30);
                let mut best = (AGGRO * AGGRO, None);
                view::scan(w, y.x, y.y, AGGRO, |g, d2| {
                    if d2 < best.0 && flag_mode(grec[g][12]) != MODE_SPIRIT {
                        best = (d2, Some(g));
                    }
                });
                y.dir = match best.1 {
                    Some(g) => unit(gx[g] - y.x, gy[g] - y.y),
                    None if self.rng.below(3) == 0 => (0.0, 0.0),
                    None => {
                        let a = self.rng.f64() as f32 * std::f32::consts::TAU;
                        (a.cos(), a.sin())
                    }
                };
            }
            if y.dir != (0.0, 0.0) {
                y.x = (y.x + y.dir.0 * yt.speed).clamp(x0, x1);
                y.y = (y.y + y.dir.1 * yt.speed).clamp(y0, y1);
                y.facing = facing_of(y.dir.0, y.dir.1);
            }
            if tick >= y.bite_ready {
                let dmg = yt.kinds[y.kind as usize].damage;
                let mut bit = false;
                view::scan(w, y.x, y.y, TOUCH, |g, d2| {
                    if !bit && d2 <= TOUCH * TOUCH && flag_mode(grec[g][12]) != MODE_SPIRIT {
                        bit = true;
                        let m = Mail::Hurt { slot: gslot[g], id: gid[g], from_slot: NO_SLOT, from_id: y.id, clan: NOBODY, amount: dmg, kind: HK_YOKAI, element: NOBODY, duel: 0 };
                        unsafe { sh.post.outbox(step, 0, gslot[g] as usize / sh.per).push(m) };
                    }
                });
                if bit {
                    y.bite_ready = tick + BITE_EVERY;
                }
            }
        }
    }

    fn raid_step(&mut self, sh: &Shared, tick: u32, step: u32) {
        let o = &table().oni;
        let rv = &sh.raid;
        let start = o.first + self.next * o.every;
        if self.raid.is_none() && tick + COMING >= start {
            let n = self.next;
            self.next += 1;
            self.begin(sh, n, start.max(tick), step);
        }
        let Some(r) = self.raid.as_mut() else { return };
        match r.state {
            RAID_COMING if tick >= r.start => {
                r.state = RAID_MARCHING;
                r.last_tick = tick;
                r.smash_at = tick + SMASH_EVERY;
                let line = Line { op: S_ANNOUNCE, x: 0.0, y: 0.0, r2: EVERYONE, clan: NOBODY, body: body::announce(AN_RAID, ONI_BIT | r.n, r.clan as u32, r.boss as u16) };
                unsafe { sh.post.lines(step, 0).push(line) };
                publish_raid(rv, r);
            }
            RAID_MARCHING => {
                let v = &table().places.villages[r.clan as usize];
                let (dx, dy) = (v.shrine[0] - r.x, v.shrine[1] - r.y);
                let d = dx.hypot(dy);
                let go = o.speed * tick.wrapping_sub(r.last_tick).min(40) as f32;
                r.last_tick = tick;
                if d <= o.reach || d <= go {
                    if d > o.reach {
                        (r.x, r.y) = (v.shrine[0], v.shrine[1]);
                    }
                    r.state = RAID_REACHED;
                    r.end_at = tick + LINGER;
                    let lost = lose_banners(sh, r.clan, o.banners);
                    let line = Line { op: S_ANNOUNCE, x: 0.0, y: 0.0, r2: EVERYONE, clan: NOBODY, body: body::announce(AN_REACHED, ONI_BIT | r.n, r.clan as u32, lost as u16) };
                    unsafe { sh.post.lines(step, 0).push(line) };
                    publish_raid(rv, r);
                    return;
                }
                (r.x, r.y) = (r.x + dx / d * go, r.y + dy / d * go);
                rv.x.store(r.x.to_bits(), Relaxed);
                rv.y.store(r.y.to_bits(), Relaxed);
                if tick >= r.smash_at {
                    r.smash_at = tick + SMASH_EVERY;
                    let dmg = table().oni.bosses[r.boss as usize].damage;
                    let w = &sh.world;
                    let (gid, gslot, grec) = unsafe { (w.gid.slice(), w.gslot.slice(), w.grec.slice()) };
                    let (rx, ry, reach, id) = (r.x, r.y, o.reach, ONI_BIT | r.n);
                    view::scan(w, rx, ry, reach, |g, d2| {
                        if d2 <= reach * reach && flag_mode(grec[g][12]) != MODE_SPIRIT {
                            let m = Mail::Hurt { slot: gslot[g], id: gid[g], from_slot: NO_SLOT, from_id: id, clan: NOBODY, amount: dmg, kind: HK_ONI, element: NOBODY, duel: 0 };
                            unsafe { sh.post.outbox(step, 0, gslot[g] as usize / sh.per).push(m) };
                        }
                    });
                }
            }
            RAID_FALLEN | RAID_REACHED if tick >= r.end_at => {
                self.raid = None;
                rv.live.store(false, Relaxed);
            }
            _ => {}
        }
    }

    /// Raid `n` is announced: which village, which oni, from which lair.
    fn begin(&mut self, sh: &Shared, n: u32, start: u32, _step: u32) {
        let t = table();
        let clan = (n % 4) as u8;
        let own = t.oni.bosses.iter().position(|b| b.clan == Some(clan));
        let others: Vec<usize> = (0..t.oni.bosses.len()).filter(|&i| t.oni.bosses[i].clan.is_none()).collect();
        let boss = match (own, others.is_empty()) {
            (Some(b), true) => b,
            (Some(b), false) if (n / 4).is_multiple_of(2) => b,
            (_, false) => others[((n / 8) as usize + clan as usize) % others.len()],
            (None, true) => n as usize % t.oni.bosses.len(),
        } as u8;
        let v = &t.places.villages[clan as usize];
        let (dx, dy) = (v.lair[0] - v.shrine[0], v.lair[1] - v.shrine[1]);
        let d = dx.hypot(dy).max(1.0);
        let (x, y) = if t.oni.lair_distance > 0.0 { (v.shrine[0] + dx / d * t.oni.lair_distance, v.shrine[1] + dy / d * t.oni.lair_distance) } else { (v.lair[0], v.lair[1]) };
        let hp = t.oni.bosses[boss as usize].hp.max(1);
        let r = Raid { n, state: RAID_COMING, boss, clan, x, y, hp, hp_max: hp, start, smash_at: 0, end_at: 0, last_tick: start, strikers: Vec::new() };
        let rv = &sh.raid;
        rv.x.store(r.x.to_bits(), Relaxed);
        rv.y.store(r.y.to_bits(), Relaxed);
        rv.live.store(true, Relaxed);
        publish_raid(rv, &r);
        self.raid = Some(r);
    }

    /// Developer mode: the next raid is announced now and marches at once.
    pub fn raid_now(&mut self, sh: &Shared, tick: u32, step: u32) {
        if self.raid.as_ref().is_some_and(|r| r.state <= RAID_MARCHING) {
            if let Some(r) = self.raid.as_mut() {
                r.start = tick;
            }
            return;
        }
        let n = self.next;
        self.next += 1;
        let o = &table().oni;
        // keep the schedule after it: the next raid comes `every` ticks from now
        let due = o.first + self.next * o.every;
        if due < tick + o.every {
            self.next = (tick + o.every).saturating_sub(o.first).div_ceil(o.every.max(1));
        }
        self.begin(sh, n, tick, step);
    }

    fn oni_falls(&mut self, sh: &Shared, tick: u32, step: u32) {
        let Some(r) = self.raid.as_mut() else { return };
        let o = &table().oni;
        r.state = RAID_FALLEN;
        r.end_at = tick + LINGER;
        let total = r.strikers.iter().map(|s| s.2 as u64).sum::<u64>().max(1);
        for &(slot, id, dmg, profile) in &r.strikers {
            let ryo = ((o.chest_ryo as u64 * dmg as u64 / total) as u32).max(10);
            let m = Mail::Grant { profile, slot, id, ryo, scrolls: o.chest_scrolls, merit: 2, food: NO_PET, token: false, quest: NOBODY };
            unsafe { sh.post.outbox(step, 0, slot as usize / sh.per).push(m) };
        }
        let top = r.strikers.iter().max_by_key(|s| s.2).map_or(0, |s| s.1);
        let line = Line { op: S_ANNOUNCE, x: 0.0, y: 0.0, r2: EVERYONE, clan: NOBODY, body: body::announce(AN_ONI_FALLS, ONI_BIT | r.n, top, r.strikers.len().min(u16::MAX as usize) as u16) };
        unsafe { sh.post.lines(step, 0).push(line) };
        publish_raid(&sh.raid, r);
    }

    fn publish(&mut self, mv: &MobView, step: u32) {
        let (recs, bx) = unsafe { mv.write(step) };
        recs.clear();
        *bx = MobView::reset_box();
        let mut add = |m: MobRec| {
            bx[0] = bx[0].min(m.x);
            bx[1] = bx[1].min(m.y);
            bx[2] = bx[2].max(m.x);
            bx[3] = bx[3].max(m.y);
            recs.push(m);
        };
        for y in self.yokai.iter().filter(|y| y.dead_until == 0) {
            add(MobRec { id: y.id, kind: y.kind, x: y.x, y: y.y, facing: y.facing, hp_pct: hp_pct(y.hp as u32, y.hp_max as u32) });
        }
        if let Some(r) = self.raid.as_ref().filter(|r| r.state == RAID_MARCHING || r.state == RAID_REACHED) {
            // last, and outside the box: viewers check the oni on its own
            recs.push(MobRec { id: ONI_BIT | r.n, kind: 100 + r.boss, x: r.x, y: r.y, facing: 0, hp_pct: hp_pct(r.hp, r.hp_max) });
        }
    }
}

fn hp_pct(hp: u32, max: u32) -> u8 {
    if hp == 0 {
        0
    } else {
        ((hp as u64 * 100 / max.max(1) as u64) as u8).max(1)
    }
}

fn unit(dx: f32, dy: f32) -> (f32, f32) {
    let d = dx.hypot(dy);
    if d < 1e-3 {
        (0.0, 0.0)
    } else {
        (dx / d, dy / d)
    }
}

fn marsh_spot(rng: &mut SplitMix64) -> (f32, f32) {
    let [x0, y0, x1, y1] = table().yokai.marsh;
    (x0 + rng.f64() as f32 * (x1 - x0), y0 + rng.f64() as f32 * (y1 - y0))
}

/// Whether any player stands in the square of half-side `r` around (x, y): one count per grid row.
fn any_near(sh: &Shared, x: f32, y: f32, r: f32) -> bool {
    let start = unsafe { sh.world.cell_start.slice() };
    let (c0, c1) = (cell_idx(x - r), cell_idx(x + r));
    (cell_idx(y - r)..=cell_idx(y + r)).any(|row| start[row * GRID + c1 + 1] > start[row * GRID + c0])
}

fn publish_raid(rv: &RaidView, r: &Raid) {
    rv.state.store(r.state, Relaxed);
    rv.boss.store(r.boss, Relaxed);
    rv.clan.store(r.clan, Relaxed);
    rv.oni_id.store(ONI_BIT | r.n, Relaxed);
    rv.hp_pct.store(hp_pct(r.hp, r.hp_max), Relaxed);
    rv.start.store(r.start, Relaxed);
    rv.x.store(r.x.to_bits(), Relaxed);
    rv.y.store(r.y.to_bits(), Relaxed);
    rv.v.fetch_add(1, Release);
}

/// The oni reached a village: it loses up to `n` of its banners. Returns how many.
fn lose_banners(sh: &Shared, clan: u8, n: usize) -> usize {
    let b = &sh.board;
    let mut lost = 0;
    for f in &b.banners {
        if lost < n && f.load(Acquire) == clan {
            f.store(NOBODY, Relaxed);
            lost += 1;
        }
    }
    if lost > 0 {
        b.banner_v.fetch_add(1, Release);
    }
    lost
}
