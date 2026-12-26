//! The Lantern Wars game layer, design v2 (docs/EXTENSIONS.md, ported from web/rules.js).
//!
//! Runs on the coordinator inside `World::step`, after movement and the
//! visibility grid. Everything it sends rides the reliable lane, to one player
//! or a small area (found through the snapshot grid); nothing per tick to
//! everyone. Hollows cost zero packets on their paths: both sides compute them
//! from the seed. Team, hush, carried count and streak ride the STATE flags byte.

use super::{frame, World, CELL, GRID, S_REJECT};
use std::f64::consts::TAU;

// ------------------------------------------------------------------ shared rules (web/rules.js)
const SEED: u32 = 0x4c41_4e54; // "LANT"
fn mix(mut x: u32) -> u32 {
    x ^= x >> 16;
    x = x.wrapping_mul(0x7feb_352d);
    x ^= x >> 15;
    x = x.wrapping_mul(0x846c_a68b);
    x ^ (x >> 16)
}
pub fn hash(a: i32, b: i32, c: i32) -> u32 {
    mix((a as u32) ^ mix((b as u32) ^ mix((c as u32) ^ SEED)))
}
fn u01(a: i32, b: i32, c: i32) -> f64 {
    hash(a, b, c) as f64 / 4_294_967_296.0
}

const GN: i32 = 25; // brazier grid side; one brazier per 400 x 400 units
fn site_tile(gx: i32, gy: i32) -> (i32, i32) {
    (gx * 16 + 4 + (u01(gx, gy, 1) * 8.0) as i32, gy * 16 + 4 + (u01(gx, gy, 2) * 8.0) as i32)
}

// festival braziers: the centre of each of the nine squares (docs/EXTENSIONS.md "Braziers")
const FESTIVAL: [(f64, f64); 9] = {
    const C: [f64; 3] = [1500.0, 4500.0, 7500.0];
    [(C[0], C[0]), (C[1], C[0]), (C[2], C[0]), (C[0], C[1]), (C[1], C[1]), (C[2], C[1]), (C[0], C[2]), (C[1], C[2]), (C[2], C[2])]
};

// village requests (docs/EXTENSIONS.md "Village requests", web/rules.js villageWant / requestBonus)
const VILLAGE: u8 = 1;
fn feature(gx: i32, gy: i32) -> u8 {
    let r = u01(gx, gy, 3);
    [(0.22, 1), (0.34, 2), (0.46, 3), (0.60, 4), (0.72, 5), (0.82, 6)].iter().find(|&&(t, _)| r < t).map_or(0, |&(_, f)| f)
}
fn village_want(gx: i32, gy: i32, night: i32) -> u8 {
    let r = u01(gx * 131 + night, gy * 71 + night, 91);
    let mut a = 0.0;
    for (i, w) in [0.3, 0.3, 0.25, 0.15].iter().enumerate() {
        a += w;
        if r < a {
            return i as u8;
        }
    }
    0
}

const HOLLOWS: usize = 72;
const HUNTERS: usize = 8;
const LEG: i64 = 200;
const PATROL_LEG: i64 = 300;
const SAFE: f64 = 60.0;
const BANK_R: f64 = 55.0;
// the Lost (docs/EXTENSIONS.md "The Lost"): players who never sent a game message
const LOST: u8 = 3; // team of a Lost one: no team, flags team bits 0
const LOST_TAKE_R: f64 = 60.0;
const LOST_MAX: usize = 3;
const LOST_PTS: u32 = 5;
const LOST_MIN_TRAVEL: f64 = 150.0;
const LOST_TTL: u32 = 3600;
const LOST_MIN_TICKS: u32 = 100;
const STUN_TICKS: u32 = 60;
const FLARE_R: f64 = 50.0;
const LOOT_TICKS: u32 = 600;
const LOOT_R: f64 = 15.0;
const LOOT_OWNER_LOCK: u32 = 100;
const SIGHT: f64 = 170.0;
const GIVEUP: f64 = 290.0;
const CHASE_TICKS: u32 = 300;
const RETURN_SPEED: f64 = 4.8;
const NOTICE_COOLDOWN: u32 = 100;
const SATED: u32 = 100;
const GRACE_TICKS: u32 = 100; // after a Hollow catch, no Hollow notices, chases or catches the player for 5 s
const AREA: f64 = 155.0; // CAUGHT, PICKUP, FLARE reach players this close
const HUNT_R: f64 = 400.0;
const NIGHT: u32 = 36_000;
const PERIOD: u32 = 1200;
const BEACONS: usize = 30;

fn waypoint(k: usize, l: i64, hot: &impl Fn(i64) -> (f64, f64)) -> (f64, f64) {
    let (k, li) = (k as i32, l as i32);
    if k < HUNTERS as i32 {
        let h = hot(l * LEG / PERIOD as i64);
        let (a, r) = (u01(k, li, 9) * TAU, 60.0 + u01(k, li, 8) * 240.0);
        return (h.0 + a.cos() * r, h.1 + a.sin() * r);
    }
    let q = k - HUNTERS as i32;
    let (rx, ry) = ((q % 8) as f64, (q / 8) as f64);
    (rx * 1250.0 + 225.0 + u01(k, li, 8) * 800.0, ry * 1250.0 + 225.0 + u01(k, li, 9) * 800.0)
}

/// Hollow `k` on its path at `tick`; `hot(period)` is that period's hotspot.
fn hollow_pos(k: usize, tick: u32, hot: &impl Fn(i64) -> (f64, f64)) -> (f64, f64) {
    let (leg, off) = if k < HUNTERS { (LEG, 0) } else { (PATROL_LEG, (u01(k as i32, 0, 7) * PATROL_LEG as f64) as i64) };
    let t = tick as i64 + off;
    let (l, f) = (t / leg, (t % leg) as f64 / leg as f64);
    let s = f * f * (3.0 - 2.0 * f);
    let (a, b) = (waypoint(k, l, hot), waypoint(k, l + 1, hot));
    (a.0 + (b.0 - a.0) * s, a.1 + (b.1 - a.1) * s)
}

/// 2 perfect, 1 good, 0 miss. `release_q` in quarter ticks.
fn judge(release_q: u64, wisp: u8, period: u64) -> u8 {
    let p4 = period * 4;
    let d = (release_q + wisp as u64 * 4) % p4;
    match d.min(p4 - d) {
        0..=4 => 2,
        5..=12 => 1,
        _ => 0,
    }
}

// the night's three acts (docs/EXTENSIONS.md), from the tick alone: 0 dusk, 1 witching hour, 2 chorus
const ACT_MUL: [f64; 3] = [1.0, 2.0, 1.0];
const CHORUS_R: f64 = 160.0;
const CHORUS_WISP: u8 = 255;
fn act_of(tick: u32) -> u8 {
    let f = (tick % NIGHT) as f64 / NIGHT as f64;
    if f < 0.2 { 0 } else if f < 0.8 { 1 } else { 2 }
}
fn hollow_awake(k: usize, act: u8) -> bool {
    act > 0 || (k >= HUNTERS && k % 3 == 0)
}
fn chorus_points(verdict: u8, gathered: usize) -> u32 {
    if verdict == 0 {
        return 0;
    }
    (3.0 * if verdict == 2 { 2.0 } else { 1.0 } * (1.0 + 0.1 * gathered.saturating_sub(1) as f64).min(3.0)).round() as u32
}

const RARITY: [f64; 6] = [1.0, 2.0, 4.0, 8.0, 20.0, 50.0];
fn points(outcome: u8, verdict: u8, streak: u32, inner: bool, first: bool, act: u8) -> u32 {
    if verdict == 0 {
        return 0;
    }
    let mul = (1.0 + 0.25 * streak as f64).min(3.0);
    let v = RARITY[outcome.min(5) as usize] * if verdict == 2 { 2.0 } else { 1.0 } * mul;
    (v * if inner { 1.5 } else { 1.0 } * if first { 2.0 } else { 1.0 } * ACT_MUL[act as usize]).round() as u32
}

// ------------------------------------------------------------------ wire
const C_AIM: u8 = 0xA0;
const C_HUSH: u8 = 0xA1;
const C_FLARE: u8 = 0xA2;
const C_PASS: u8 = 0xA3;
const C_PING: u8 = 0xA4;
const C_BOARD: u8 = 0xA5;
const C_LOST: u8 = 0xA6;
const S_NIGHT: u8 = 0xA0;
const S_CATCH: u8 = 0xA1;
const S_CARRY: u8 = 0xA2;
const S_BANK: u8 = 0xA3;
const S_SHARE: u8 = 0xA4;
const S_BEACON: u8 = 0xA5;
const S_DAWN: u8 = 0xA6;
const S_CAUGHT: u8 = 0xA7;
const S_PICKUP: u8 = 0xA8;
const S_FLARE: u8 = 0xA9;
const S_PING: u8 = 0xAA;
const S_TRAIL: u8 = 0xAB;
const S_FIRST: u8 = 0xAC;
const S_SHOWOFF: u8 = 0xAD;
const S_BOARD: u8 = 0xAE;
const S_HUNT: u8 = 0xAF;
const S_LOST: u8 = 0xB0;
const FADE: u8 = 0;
const PASS_OUT: u8 = 1;
const PASS_IN: u8 = 2;
const FLARED: u8 = 3;
const PICKED: u8 = 4;

/// Payload length of a client extension frame, None if unknown.
pub fn ext_len(op: u8) -> Option<usize> {
    match op {
        C_AIM => Some(6),
        C_HUSH | C_PING => Some(1),
        C_FLARE | C_PASS | C_BOARD => Some(0),
        C_LOST => Some(5),
        _ => None,
    }
}

/// Little-endian writer for frame bodies.
trait W {
    fn u8(&mut self, v: u8) -> &mut Self;
    fn u16(&mut self, v: u16) -> &mut Self;
    fn u32(&mut self, v: u32) -> &mut Self;
    fn f32(&mut self, v: f64) -> &mut Self;
}
impl W for Vec<u8> {
    fn u8(&mut self, v: u8) -> &mut Self {
        self.push(v);
        self
    }
    fn u16(&mut self, v: u16) -> &mut Self {
        self.extend_from_slice(&v.to_le_bytes());
        self
    }
    fn u32(&mut self, v: u32) -> &mut Self {
        self.extend_from_slice(&v.to_le_bytes());
        self
    }
    fn f32(&mut self, v: f64) -> &mut Self {
        self.extend_from_slice(&(v as f32).to_le_bytes());
        self
    }
}

// ------------------------------------------------------------------ state
#[derive(Default)]
struct Gp {
    team: u8,
    hushed: bool,
    hush_t: u32,
    grace: u32, // a Hollow caught this player: safe from Hollows until this tick
    hush_sec: u32,
    hush_n: u8,
    carried: Vec<(u16, u8)>, // (points, core outcome) of each carried spirit
    streak: u32,
    aim: Option<(u32, u8, bool)>,
    lag: f64,
    uses: u32,
    banked: u32,
    catches: u16,
    perfects: u16,
    best: u8,
    fill: u32, // banked into the Great Spirit of period fill_p
    fill_p: u32,
    ping_ok: u32, // tick from which PING / BOARD_REQ are allowed again
    board_ok: u32,
    led: Option<(u32, u32, f64, f64)>, // a Lost one: (leader id, take tick, take x, take y)
    delivered: bool,                   // a Lost one: brought home tonight
    leads: Vec<u32>,                   // ids of the Lost ones this player took
}
impl Gp {
    fn pts(&self) -> u32 {
        self.carried.iter().map(|&(p, _)| p as u32).sum()
    }
    /// Remove the lowest-point carried spirit.
    fn drop_lowest(&mut self) {
        if let Some(i) = (0..self.carried.len()).min_by_key(|&i| self.carried[i].0) {
            self.carried.swap_remove(i);
        }
    }
}

#[derive(Clone, Copy, Default)]
struct Hollow {
    mode: u8, // 0 on its path, 1 chasing, 2 returning
    x: f64,
    y: f64,
    target: usize,
    tid: u32,
    t0: u32,
    stun: u32,
    sated: u32,
    calm: u32,
}

struct Beacon {
    x: f64,
    y: f64,
    team: u8,
    name: Vec<u8>,
}

struct Loot {
    id: u16,
    x: f64,
    y: f64,
    pts: Vec<(u16, u8)>,
    until: u32,
    owner: u32,
    lock: u32,
}

enum Q {
    Used { seq: u32, outcome: u8, tick: u32 },
    Flare,
    Pass,
    Ping(u8),
    Board,
    Lost(u8, u32),
}

pub struct Game {
    p: Vec<Gp>,
    braz: Vec<(f64, f64)>, // GN x GN, row-major by gy
    hol: [Hollow; HOLLOWS],
    hp: [(f64, f64); HOLLOWS], // where each Hollow is this tick
    next_hot: (f64, f64),
    team_n: [u32; 3],
    share: [u32; 3],
    share_state: u8,
    goal: u32,
    share_dirty: bool,
    beacons: Vec<Option<Beacon>>,
    first: Option<(u8, u8)>,
    first_claimed: bool,
    loot: Vec<Loot>,
    loot_id: u16,
    slot_of: std::collections::HashMap<u32, u32>, // player id -> slot
    q: Vec<(usize, u32, Q)>, // (slot, player id, event), handled in the tick with a fresh grid
    near: Vec<u32>,
    buf: Vec<u8>,
    /// bytes sent per server opcode 0xA0..0xAF to single players and areas (stats line)
    pub sent: [u64; 16],
}

impl Game {
    pub fn new() -> Self {
        let braz = (0..GN * GN)
            .map(|c| {
                let (i, j) = site_tile(c % GN, c / GN);
                ((i as f64 + 0.5) * 25.0, (j as f64 + 0.5) * 25.0)
            })
            .collect();
        Game {
            p: Vec::new(),
            braz,
            hol: [Hollow::default(); HOLLOWS],
            hp: [(0.0, 0.0); HOLLOWS],
            next_hot: (0.0, 0.0),
            team_n: [0; 3],
            share: [0; 3],
            share_state: 0,
            goal: 300,
            share_dirty: false,
            beacons: (0..BEACONS).map(|_| None).collect(),
            first: None,
            first_claimed: false,
            loot: Vec::new(),
            loot_id: 0,
            slot_of: std::collections::HashMap::new(),
            q: Vec::new(),
            near: Vec::new(),
            buf: Vec::new(),
            sent: [0; 16],
        }
    }

    /// The STATE / TICK_END flags byte of slot `s`.
    pub fn flags(&self, s: usize) -> u8 {
        let p = &self.p[s];
        (if p.team == LOST { 0 } else { p.team + 1 }) | (p.hushed as u8) << 2 | (p.carried.len().min(7) as u8) << 3 | ((p.streak / 3).min(3) as u8) << 6
    }

    fn brazier_d2(&self, x: f64, y: f64) -> f64 {
        self.brazier_near(x, y).0
    }
    /// (squared distance, x, y) of the nearest brazier.
    fn brazier_near(&self, x: f64, y: f64) -> (f64, f64, f64) {
        let (gx, gy) = ((x / 400.0).floor() as i32, (y / 400.0).floor() as i32);
        let mut best = (f64::MAX, 0.0, 0.0);
        for b in (gy - 1).max(0)..=(gy + 1).min(GN - 1) {
            for a in (gx - 1).max(0)..=(gx + 1).min(GN - 1) {
                let (bx, by) = self.braz[(b * GN + a) as usize];
                let d = (bx - x).powi(2) + (by - y).powi(2);
                if d < best.0 {
                    best = (d, bx, by);
                }
            }
        }
        // the festival brazier at the centre of each of the nine squares is a bank point too
        for (fx, fy) in FESTIVAL {
            let d = (fx - x).powi(2) + (fy - y).powi(2);
            if d < best.0 {
                best = (d, fx, fy);
            }
        }
        best
    }
    /// Village request bonus for a bank at (x, y): the carried points of the wanted rarity again, if the
    /// nearest bank point within BANK_R lies in a village cell (rules.js requestBonus(...).extra).
    fn request_extra(&self, x: f64, y: f64, night: u32, carried: &[(u16, u8)]) -> u32 {
        let (d, bx, by) = self.brazier_near(x, y);
        if d >= BANK_R * BANK_R {
            return 0;
        }
        let (gx, gy) = ((bx / 400.0).floor() as i32, (by / 400.0).floor() as i32);
        if feature(gx, gy) != VILLAGE {
            return 0;
        }
        let want = village_want(gx, gy, night as i32);
        carried.iter().filter(|&&(_, oc)| oc == want).map(|&(p, _)| p as u32).sum()
    }
    fn beacon_within(&self, x: f64, y: f64, r: f64, team: Option<u8>) -> bool {
        self.beacons.iter().flatten().any(|b| team.map_or(true, |t| t == b.team) && (b.x - x).powi(2) + (b.y - y).powi(2) < r * r)
    }
    fn safe(&self, x: f64, y: f64) -> bool {
        self.brazier_d2(x, y) < SAFE * SAFE || self.beacon_within(x, y, SAFE, None)
    }
    fn can_bank(&self, x: f64, y: f64, team: u8) -> bool {
        self.brazier_d2(x, y) < BANK_R * BANK_R || self.beacon_within(x, y, BANK_R, Some(team))
    }
}

/// The tick's visibility grid (World::step): cell c holds items st[2c]..st[2c+2].
#[derive(Clone, Copy)]
pub struct Grid<'a> {
    pub st: &'a [u32],
    pub islot: &'a [u32],
}

// ------------------------------------------------------------------ the game on the coordinator
impl World {
    fn pos(&self, s: usize) -> (f64, f64) {
        (self.x[s] as f64, self.y[s] as f64)
    }

    /// Slots within `r` of (x, y), nearest not guaranteed first, into self.g.near.
    fn around(&mut self, gr: Grid, x: f64, y: f64, r: f64) {
        self.g.near.clear();
        let c = |v: f64| ((v / CELL as f64).floor().max(0.0) as usize).min(GRID - 1);
        for cy in c(y - r)..=c(y + r) {
            for cx in c(x - r)..=c(x + r) {
                let cell = cy * GRID + cx;
                for i in gr.st[2 * cell]..gr.st[2 * cell + 2] {
                    let s = gr.islot[i as usize] as usize;
                    let (px, py) = (self.x[s] as f64, self.y[s] as f64);
                    if (px - x).powi(2) + (py - y).powi(2) < r * r {
                        self.g.near.push(s as u32);
                    }
                }
            }
        }
    }

    /// One frame to one player.
    fn to(&mut self, s: usize, op: u8, body: impl FnOnce(&mut Vec<u8>)) {
        let Some(key) = self.players[s].as_ref().map(|p| p.key) else { return };
        let mut n = 0;
        self.send(key, s as u32, |o| {
            let a = o.len();
            frame(o, op, body);
            n = o.len() - a;
        });
        self.g.sent[(op & 15) as usize] += n as u64;
    }

    /// One frame to at most `max` players within `r` of (x, y).
    fn to_area(&mut self, gr: Grid, x: f64, y: f64, r: f64, max: usize, op: u8, body: impl FnOnce(&mut Vec<u8>)) {
        let mut f = std::mem::take(&mut self.g.buf);
        f.clear();
        frame(&mut f, op, body);
        self.around(gr, x, y, r);
        let near = std::mem::take(&mut self.g.near);
        self.g.sent[(op & 15) as usize] += (f.len() * near.len().min(max)) as u64;
        for &s in near.iter().take(max) {
            let key = self.players[s as usize].as_ref().unwrap().key;
            self.send(key, s, |o| o.extend_from_slice(&f));
        }
        (self.g.near, self.g.buf) = (near, f);
    }

    fn hot_of(&self) -> impl Fn(i64) -> (f64, f64) {
        let (k, cur, next) = (self.hot.k as i64, (self.hot.x, self.hot.y), self.g.next_hot);
        move |p| if p > k { next } else { cur }
    }

    fn night_frame(&mut self, s: usize) {
        let (team, night, goal) = (self.g.p[s].team, self.tick / NIGHT, self.g.goal);
        self.to(s, S_NIGHT, |o| {
            o.u8(team).u32(night).u32((night + 1) * NIGHT).u32(goal);
        });
    }

    fn share_body(&self, o: &mut Vec<u8>) {
        let g = &self.g;
        o.u32(self.tick).u32(g.share[0]).u32(g.share[1]).u32(g.share[2]).u32(g.goal).u8(g.share_state);
    }

    pub(super) fn game_join(&mut self, s: usize) {
        if self.g.p.len() <= s {
            self.g.p.resize_with(s + 1, Gp::default);
        }
        // a player is Lost (no team) until its first game message (wake)
        let ready = self.tick;
        self.g.p[s] = Gp { team: LOST, lag: 4.0, best: 255, ping_ok: ready, board_ok: ready, ..Gp::default() };
        self.g.slot_of.insert(self.id[s], s as u32);
        let mut sb = Vec::new();
        self.share_body(&mut sb);
        self.to(s, S_SHARE, |o| o.extend_from_slice(&sb));
        let lit: Vec<u8> = self.g.beacons.iter().enumerate().filter(|(_, b)| b.is_some()).map(|(i, _)| i as u8).collect();
        if !lit.is_empty() {
            let mut b = Vec::new();
            b.u8(lit.len() as u8);
            for &i in &lit {
                beacon_entry(&mut b, i, self.g.beacons[i as usize].as_ref());
            }
            self.to(s, S_BEACON, |o| o.extend_from_slice(&b));
        }
        if self.tick % PERIOD >= PERIOD - 200 {
            let (jump, (nx, ny)) = ((self.tick / PERIOD + 1) * PERIOD, self.g.next_hot);
            self.to(s, S_TRAIL, |o| {
                o.u32(jump).f32(nx).f32(ny);
            });
        }
        if let Some((t, left)) = self.g.first {
            self.to(s, S_FIRST, |o| {
                o.u8(t).u8(left);
            });
        }
    }

    pub(super) fn game_leave(&mut self, s: usize) {
        let t = self.g.p[s].team as usize;
        if t < 3 {
            self.g.team_n[t] -= 1;
        }
        self.g.p[s].carried.clear();
        self.g.slot_of.remove(&self.id[s]);
    }

    pub(super) fn game_use_rejected(&mut self, s: usize) {
        self.g.p[s].aim = None;
    }

    pub(super) fn game_used(&mut self, s: usize, seq: u32, outcome: u8, tick: u32) {
        let id = self.id[s];
        self.g.q.push((s, id, Q::Used { seq, outcome, tick }));
    }

    pub(super) fn game_ext(&mut self, s: usize, op: u8, d: [u8; 6]) {
        let (tick, id) = (self.tick, self.id[s]);
        if self.g.p[s].team == LOST {
            // first game message: the player wakes and joins the smallest team
            let team = (0..3).min_by_key(|&t| self.g.team_n[t]).unwrap() as u8;
            self.g.team_n[team as usize] += 1;
            self.g.p[s].team = team;
            self.night_frame(s);
        }
        let p = &mut self.g.p[s];
        match op {
            C_AIM => p.aim = Some((u32::from_le_bytes(d[..4].try_into().unwrap()), d[4], d[5] & 1 != 0)),
            C_HUSH => {
                if p.hush_sec != tick / 20 {
                    (p.hush_sec, p.hush_n) = (tick / 20, 0);
                }
                if p.hush_n < 4 {
                    p.hush_n += 1;
                    let on = d[0] != 0;
                    if on && !p.hushed {
                        p.hush_t = tick;
                    }
                    p.hushed = on;
                }
            }
            C_FLARE => self.g.q.push((s, id, Q::Flare)),
            C_PASS => self.g.q.push((s, id, Q::Pass)),
            C_LOST => self.g.q.push((s, id, Q::Lost(d[0], u32::from_le_bytes(d[1..5].try_into().unwrap())))),
            C_PING | C_BOARD => {
                let ok = if op == C_PING { &mut p.ping_ok } else { &mut p.board_ok };
                if tick < *ok {
                    let key = self.players[s].as_ref().unwrap().key;
                    return self.send(key, s as u32, |o| frame(o, S_REJECT, |o| o.extend_from_slice(&[op, 22])));
                }
                *ok = tick + 40;
                self.g.q.push((s, id, if op == C_PING { Q::Ping(d[0]) } else { Q::Board }));
            }
            _ => {}
        }
    }

    fn reject_ext(&mut self, s: usize, op: u8, reason: u8) {
        self.to(s, S_REJECT, |o| o.extend_from_slice(&[op, reason]));
    }

    fn carry_frame(&mut self, s: usize, reason: u8, other: u32) {
        let p = &self.g.p[s];
        let (n, pts) = (p.carried.len().min(255) as u8, p.pts().min(65535) as u16);
        self.to(s, S_CARRY, |o| {
            o.u8(reason).u8(n).u16(pts).u32(other);
        });
    }

    /// The game's share of World::step: after movement and the grid, before STATE.
    pub(super) fn game_tick(&mut self, gr: Grid) {
        let tick = self.tick;
        if tick % PERIOD == 0 {
            // a new Great Spirit (the hotspot already jumped this tick)
            let mut h = self.hot.clone();
            h.advance(&self.map);
            self.g.next_hot = (h.x, h.y);
            (self.g.share, self.g.share_state, self.g.share_dirty) = ([0; 3], 0, true);
            // only players who have sent a game message (they have a team) raise it: the
            // Lost don't bank, so counting them would put a beacon out of reach
            self.g.goal = (4 * self.g.team_n.iter().sum::<u32>()).max(300);
            if let Some((t, left)) = self.g.first.take() {
                if left > 0 {
                    frame(&mut self.bcast, S_FIRST, |o| {
                        o.u8(t).u8(0);
                    });
                }
            }
            self.g.first_claimed = false;
        }
        if tick > 0 && tick % NIGHT == 0 {
            self.dawn();
        }
        if tick % PERIOD == PERIOD - 200 {
            let (nx, ny) = self.g.next_hot;
            frame(&mut self.bcast, S_TRAIL, |o| {
                o.u32(tick + 200).f32(nx).f32(ny);
            });
        }

        for (s, id, e) in std::mem::take(&mut self.g.q) {
            if self.id[s] == id {
                self.game_event(gr, s, e);
            }
        }

        // First Light: the first player at the new spot claims it for their team
        if !self.g.first_claimed {
            self.around(gr, self.hot.x, self.hot.y, 100.0);
            if let Some(&s) = self.g.near.iter().find(|&&s| self.g.p[s as usize].team != LOST) {
                let t = self.g.p[s as usize].team;
                (self.g.first, self.g.first_claimed) = (Some((t, 10)), true);
                frame(&mut self.bcast, S_FIRST, |o| {
                    o.u8(t).u8(10);
                });
            }
        }

        // hush fades, banking
        for s in 0..self.players.len() {
            if self.id[s] == 0 || self.g.p[s].carried.is_empty() {
                continue;
            }
            let p = &mut self.g.p[s];
            if p.hushed && tick - p.hush_t >= 100 {
                p.hush_t = tick;
                p.drop_lowest();
                self.carry_frame(s, FADE, 0);
                if self.g.p[s].carried.is_empty() {
                    continue;
                }
            }
            let (x, y) = self.pos(s);
            if self.g.can_bank(x, y, self.g.p[s].team) {
                self.bank(s);
            }
        }

        self.hollows(gr);
        self.loot(gr);

        if tick % 20 == 0 && self.g.share_dirty {
            self.g.share_dirty = false;
            let mut b = std::mem::take(&mut self.bcast);
            frame(&mut b, S_SHARE, |o| self.share_body(o));
            self.bcast = b;
        }
    }

    fn lit(&self, s: usize) -> bool {
        let (x, y) = self.pos(s);
        let p = &self.g.p[s];
        !p.hushed && self.tick >= p.grace && !self.g.safe(x, y)
    }

    fn hunt(&mut self, gr: Grid, k: usize, mode: u8, target: u32) {
        let (x, y) = self.g.hp[k];
        self.to_area(gr, x, y, HUNT_R, usize::MAX, S_HUNT, |o| {
            o.u8(k as u8).u8(mode).u32(target).f32(x).f32(y);
        });
    }

    fn hollows(&mut self, gr: Grid) {
        let tick = self.tick;
        let hot = self.hot_of();
        let act = act_of(tick);
        for k in 0..HOLLOWS {
            let path = hollow_pos(k, tick, &hot);
            let h = self.g.hol[k];
            if !hollow_awake(k, act) {
                // dusk: this Hollow sleeps (no notice, no catch); a chase in progress ends
                if h.mode != 0 {
                    self.g.hol[k] = Hollow { mode: 0, ..h };
                    self.hunt(gr, k, 0, 0);
                }
                self.g.hp[k] = path;
                continue;
            }
            let (stunned, sated) = (h.stun > tick, h.sated > tick);
            if h.mode == 0 {
                self.g.hp[k] = path;
                if stunned || sated || h.calm > tick {
                    continue;
                }
                // notice the nearest lit lantern in sight
                self.around(gr, path.0, path.1, SIGHT);
                let mut best = (f64::MAX, usize::MAX);
                for i in 0..self.g.near.len() {
                    let s = self.g.near[i] as usize;
                    let (x, y) = self.pos(s);
                    let d2 = (x - path.0).powi(2) + (y - path.1).powi(2);
                    if d2 < best.0 && self.lit(s) {
                        best = (d2, s);
                    }
                }
                if best.1 != usize::MAX {
                    let s = best.1;
                    self.g.hol[k] = Hollow { mode: 1, x: path.0, y: path.1, target: s, tid: self.id[s], t0: tick, ..h };
                    self.hunt(gr, k, 1, self.id[s]);
                }
                continue;
            }
            let mut h = h;
            if stunned {
                self.g.hp[k] = (h.x, h.y);
                continue;
            }
            let alive = h.tid != 0 && self.id[h.target] == h.tid;
            let (tx, ty) = if alive { self.pos(h.target) } else { (h.x, h.y) };
            if h.mode == 1 {
                let d2 = (tx - h.x).powi(2) + (ty - h.y).powi(2);
                if !alive || sated || d2 > GIVEUP * GIVEUP || tick - h.t0 > CHASE_TICKS || !self.lit(h.target) {
                    h.mode = 2;
                    self.g.hol[k] = h;
                    self.g.hp[k] = (h.x, h.y);
                    self.hunt(gr, k, 2, h.tid);
                }
            }
            let ((dx, dy), sp) = if h.mode == 1 {
                ((tx, ty), if self.g.p[h.target].carried.len() >= 5 { 4.6 } else { 4.2 })
            } else {
                (path, RETURN_SPEED)
            };
            let dd = ((dx - h.x).powi(2) + (dy - h.y).powi(2)).sqrt();
            if h.mode == 2 && dd <= sp {
                self.g.hol[k] = Hollow { mode: 0, calm: tick + NOTICE_COOLDOWN, ..h };
                self.g.hp[k] = path;
                self.hunt(gr, k, 0, 0);
                continue;
            }
            if dd > 0.001 {
                let m = sp.min(dd) / dd;
                (h.x, h.y) = (h.x + (dx - h.x) * m, h.y + (dy - h.y) * m);
            }
            self.g.hol[k] = h;
            self.g.hp[k] = (h.x, h.y);
            if tick != h.t0 && (tick - h.t0) % 20 == 0 {
                self.hunt(gr, k, h.mode, h.tid);
            }
        }

        // the catch: each Hollow takes at most one loaded lantern in reach
        for k in 0..HOLLOWS {
            let (h, (hx, hy)) = (self.g.hol[k], self.g.hp[k]);
            if h.stun > tick || h.sated > tick || !hollow_awake(k, act) {
                continue;
            }
            self.around(gr, hx, hy, 42.0);
            let mut victim = None;
            for i in 0..self.g.near.len() {
                let s = self.g.near[i] as usize;
                let p = &self.g.p[s];
                if p.carried.is_empty() || p.hushed || tick < p.grace {
                    continue;
                }
                let reach = 12.0 + 3.0 * p.carried.len().min(10) as f64;
                let (x, y) = self.pos(s);
                if (x - hx).powi(2) + (y - hy).powi(2) < reach * reach && !self.g.safe(x, y) {
                    victim = Some(s);
                    break;
                }
            }
            let Some(s) = victim else { continue };
            let (x, y) = self.pos(s);
            let p = &mut self.g.p[s];
            let (n, pts) = (p.carried.len().min(255) as u8, std::mem::take(&mut p.carried));
            p.streak = 0;
            p.grace = tick + GRACE_TICKS;
            self.g.hol[k].sated = tick + SATED;
            self.g.loot_id = self.g.loot_id.wrapping_add(1);
            let (lid, id) = (self.g.loot_id, self.id[s]);
            self.g.loot.push(Loot { id: lid, x, y, pts, until: tick + LOOT_TICKS, owner: id, lock: tick + LOOT_OWNER_LOCK });
            self.to_area(gr, x, y, AREA, usize::MAX, S_CAUGHT, |o| {
                o.u32(id).f32(x).f32(y).u8(n).u16(lid).u8(k as u8);
            });
        }
    }

    fn loot(&mut self, gr: Grid) {
        let tick = self.tick;
        self.g.loot.retain(|l| l.until > tick);
        let mut i = 0;
        while i < self.g.loot.len() {
            let (x, y, owner, lock) = { let l = &self.g.loot[i]; (l.x, l.y, l.owner, l.lock) };
            self.around(gr, x, y, LOOT_R);
            let taker = self.g.near.iter().map(|&s| s as usize).find(|&s| self.id[s] != owner || tick >= lock);
            let Some(s) = taker else {
                i += 1;
                continue;
            };
            let l = self.g.loot.swap_remove(i);
            self.g.p[s].carried.extend_from_slice(&l.pts);
            self.carry_frame(s, PICKED, 0);
            let id = self.id[s];
            self.to_area(gr, x, y, AREA, usize::MAX, S_PICKUP, |o| {
                o.u16(l.id).u32(id);
            });
        }
    }

    fn bank(&mut self, s: usize) {
        let (x, y) = self.pos(s);
        let id = self.id[s];
        let extra = self.g.request_extra(x, y, self.tick / NIGHT, &self.g.p[s].carried);
        let p = &mut self.g.p[s];
        let (n, pts) = (p.carried.len().min(255) as u8, p.pts() + extra);
        p.carried.clear();
        self.credit(s, pts);
        self.to(s, S_BANK, |o| {
            o.u32(id).u8(n).u16(pts.min(65535) as u16).f32(x).f32(y);
        });
        self.beacon_check();
    }

    /// Banked points: the player's score and, while the Great Spirit fills, the team share.
    fn credit(&mut self, s: usize, pts: u32) {
        let period = self.tick / PERIOD;
        let g = &mut self.g;
        let p = &mut g.p[s];
        p.banked += pts;
        if g.share_state == 0 && p.team != LOST {
            g.share[p.team as usize] += pts;
            if p.fill_p != period {
                (p.fill, p.fill_p) = (0, period);
            }
            p.fill += pts;
            g.share_dirty = true;
        }
    }

    fn beacon_check(&mut self) {
        if self.g.share_state == 0 && self.g.share.iter().sum::<u32>() >= self.g.goal {
            self.light_beacon();
        }
    }

    /// LOST take (mode 0) or deliver (mode 1); every refusal is REJECT 23.
    fn lost(&mut self, s: usize, mode: u8, lid: u32) {
        let tick = self.tick;
        let (x, y) = self.pos(s);
        let id = self.id[s];
        let ok = match self.g.slot_of.get(&lid).map(|&l| l as usize) {
            Some(l) if mode == 0 => {
                let leader_live = |g: &Game, (lead, t0, _, _): (u32, u32, f64, f64)| tick <= t0 + LOST_TTL && g.slot_of.contains_key(&lead);
                let lp = &self.g.p[l];
                let free = lp.team == LOST && !lp.delivered && !lp.led.is_some_and(|r| leader_live(&self.g, r));
                // forget leads that ended (delivered, expired, someone left)
                let mut leads = std::mem::take(&mut self.g.p[s].leads);
                let g = &self.g;
                leads.retain(|o| g.slot_of.get(o).is_some_and(|&o| g.p[o as usize].led.is_some_and(|r| r.0 == id && tick <= r.1 + LOST_TTL)));
                let room = leads.len() < LOST_MAX;
                let (lx, ly) = self.pos(l);
                let near = (lx - x).powi(2) + (ly - y).powi(2) <= LOST_TAKE_R * LOST_TAKE_R;
                let ok = free && room && near && l != s;
                if ok {
                    self.g.p[l].led = Some((id, tick, lx, ly));
                    leads.push(lid);
                }
                self.g.p[s].leads = leads;
                ok
            }
            Some(l) if mode == 1 => {
                let (bd, bx, by) = self.g.brazier_near(x, y);
                let ok = self.g.p[l].led.is_some_and(|(lead, t0, tx, ty)| {
                    lead == id
                        && bd <= BANK_R * BANK_R
                        && t0 + LOST_MIN_TICKS <= tick
                        && tick <= t0 + LOST_TTL
                        && (bx - tx).powi(2) + (by - ty).powi(2) >= LOST_MIN_TRAVEL * LOST_MIN_TRAVEL
                });
                if ok {
                    (self.g.p[l].led, self.g.p[l].delivered) = (None, true);
                    self.credit(s, LOST_PTS);
                    self.beacon_check();
                }
                ok
            }
            _ => false,
        };
        if !ok {
            return self.reject_ext(s, C_LOST, 23);
        }
        let pts = if mode == 1 { LOST_PTS as u16 } else { 0 };
        self.to(s, S_LOST, |o| {
            o.u32(id).u32(lid).u8(mode).u16(pts);
        });
    }

    fn light_beacon(&mut self) {
        let period = self.tick / PERIOD;
        self.g.share_state = 1;
        let sh = self.g.share;
        let top = (0..3).max_by_key(|&t| (sh[t], std::cmp::Reverse(t))).unwrap() as u8;
        let best = (0..self.players.len())
            .filter(|&s| self.id[s] != 0 && self.g.p[s].team == top && self.g.p[s].fill_p == period)
            .max_by_key(|&s| self.g.p[s].fill);
        let name = best.map_or(Vec::new(), |s| {
            let nm = &self.names[s];
            nm[1..1 + nm[0] as usize].to_vec()
        });
        let (hx, hy) = (self.hot.x, self.hot.y);
        let near = self.g.beacons.iter().position(|b| b.as_ref().is_some_and(|b| (b.x - hx).powi(2) + (b.y - hy).powi(2) < 600.0 * 600.0));
        let Some(slot) = near.or_else(|| self.g.beacons.iter().position(|b| b.is_none())) else { return };
        self.g.beacons[slot] = Some(Beacon { x: hx, y: hy, team: top, name });
        let mut b = std::mem::take(&mut self.bcast);
        frame(&mut b, S_BEACON, |o| {
            o.u8(1);
            beacon_entry(o, slot as u8, self.g.beacons[slot].as_ref());
        });
        self.bcast = b;
    }

    fn dawn(&mut self) {
        let night = self.tick / NIGHT;
        let mut c = [0u8; 3];
        for b in self.g.beacons.iter_mut().filter_map(Option::take) {
            c[b.team as usize] += 1;
        }
        let max = *c.iter().max().unwrap();
        let winner = if c.iter().filter(|&&v| v == max).count() == 1 { c.iter().position(|&v| v == max).unwrap() as u8 } else { 255 };
        frame(&mut self.bcast, S_DAWN, |o| {
            o.u32(night).u8(winner).u8(c[0]).u8(c[1]).u8(c[2]).u32((night + 1) * NIGHT);
        });
        for s in 0..self.players.len() {
            if self.id[s] == 0 {
                continue;
            }
            let p = &mut self.g.p[s];
            (p.banked, p.catches, p.perfects, p.best, p.delivered) = (0, 0, 0, 255, false);
            if p.team != LOST {
                self.night_frame(s);
            }
        }
    }

    fn game_event(&mut self, gr: Grid, s: usize, e: Q) {
        let tick = self.tick;
        let (x, y) = self.pos(s);
        let id = self.id[s];
        match e {
            Q::Used { seq, outcome, tick: t } => {
                let p = &mut self.g.p[s];
                let (rq, wisp, period) = match p.aim.take() {
                    Some((rq, wisp, practice)) => {
                        let late = t as f64 - rq as f64 / 4.0;
                        let ok = late >= -1.0 && late <= (p.lag.ceil() + 2.0).clamp(2.0, 10.0);
                        if ok {
                            p.lag = p.lag * 0.8 + late * 0.2;
                        }
                        (if ok { rq as u64 } else { t as u64 * 4 }, wisp, if practice && p.uses < 3 { 40 } else { 20 })
                    }
                    None => (t as u64 * 4, 0, 20),
                };
                p.uses += 1;
                let act = act_of(tick);
                let d2 = (x - self.hot.x).powi(2) + (y - self.hot.y).powi(2);
                let chorus = wisp == CHORUS_WISP;
                let verdict = if !chorus {
                    judge(rq, wisp, period)
                } else if act == 2 && d2 < CHORUS_R * CHORUS_R && self.g.share_state == 0 {
                    judge(rq, 0, 20)
                } else {
                    0
                };
                let inner = d2 < 100.0 * 100.0;
                let team = self.g.p[s].team;
                let first = self.g.first.is_some_and(|(ft, left)| ft == team && left > 0);
                let gathered = if chorus && verdict > 0 {
                    self.around(gr, self.hot.x, self.hot.y, CHORUS_R);
                    self.g.near.len()
                } else {
                    0
                };
                let p = &mut self.g.p[s];
                let pts = if chorus { chorus_points(verdict, gathered) } else { points(outcome, verdict, p.streak, inner, first, act) };
                p.catches = p.catches.saturating_add(1);
                if verdict > 0 {
                    p.carried.push((pts as u16, outcome));
                    p.best = if p.best == 255 { outcome } else { p.best.max(outcome) };
                }
                p.streak = match verdict {
                    2 => p.streak + 1,
                    1 => p.streak,
                    _ => 0,
                };
                if verdict == 2 {
                    p.perfects = p.perfects.saturating_add(1);
                }
                let (streak, n, cp) = (p.streak.min(255) as u8, p.carried.len().min(255) as u8, p.pts().min(65535) as u16);
                if verdict > 0 && first {
                    let f = self.g.first.as_mut().unwrap();
                    f.1 -= 1;
                    if f.1 == 0 {
                        frame(&mut self.bcast, S_FIRST, |o| {
                            o.u8(team).u8(0);
                        });
                    }
                }
                self.to(s, S_CATCH, |o| {
                    o.u32(seq).u8(verdict).u8(outcome).u8(streak).u16(pts as u16).u8(n).u16(cp);
                });
                if verdict > 0 && outcome >= 3 {
                    self.to_area(gr, x, y, 50.0, 16, S_SHOWOFF, |o| {
                        o.u32(id).u8(outcome).f32(x).f32(y);
                    });
                }
            }
            Q::Flare => {
                let p = &mut self.g.p[s];
                if p.carried.len() < 3 {
                    return self.reject_ext(s, C_FLARE, 21);
                }
                for _ in 0..3 {
                    p.drop_lowest();
                }
                let team = p.team;
                for k in 0..HOLLOWS {
                    let (hx, hy) = self.g.hp[k];
                    if (hx - x).powi(2) + (hy - y).powi(2) < FLARE_R * FLARE_R {
                        self.g.hol[k].stun = tick + STUN_TICKS;
                    }
                }
                self.around(gr, x, y, FLARE_R);
                for i in 0..self.g.near.len() {
                    let o = self.g.near[i] as usize;
                    if self.g.p[o].team != team {
                        self.g.p[o].streak = 0;
                    }
                }
                self.carry_frame(s, FLARED, 0);
                self.to_area(gr, x, y, AREA, usize::MAX, S_FLARE, |o| {
                    o.u32(id).f32(x).f32(y);
                });
            }
            Q::Pass => {
                let team = self.g.p[s].team;
                self.around(gr, x, y, 50.0);
                let mate = self
                    .g
                    .near
                    .iter()
                    .map(|&o| o as usize)
                    .filter(|&o| o != s && self.g.p[o].team == team)
                    .min_by(|&a, &b| {
                        let d = |o: usize| (self.x[o] as f64 - x).powi(2) + (self.y[o] as f64 - y).powi(2);
                        d(a).total_cmp(&d(b))
                    });
                let Some(m) = mate.filter(|_| !self.g.p[s].carried.is_empty()) else { return self.reject_ext(s, C_PASS, 20) };
                let moved = std::mem::take(&mut self.g.p[s].carried);
                self.g.p[m].carried.extend_from_slice(&moved);
                self.g.p[s].carried = moved;
                self.g.p[s].carried.clear(); // keep the allocation
                let mid = self.id[m];
                self.carry_frame(s, PASS_OUT, mid);
                self.carry_frame(m, PASS_IN, id);
                // a teammate at a brazier banks in this tick's bank pass
            }
            Q::Ping(kind) => {
                let team = self.g.p[s].team;
                let mut f = Vec::new();
                frame(&mut f, S_PING, |o| {
                    o.u32(id).f32(x).f32(y).u8(kind);
                });
                self.around(gr, x, y, 1500.0);
                for i in 0..self.g.near.len() {
                    let o = self.g.near[i] as usize;
                    if self.g.p[o].team == team {
                        let key = self.players[o].as_ref().unwrap().key;
                        self.send(key, o as u32, |b| b.extend_from_slice(&f));
                    }
                }
            }
            Q::Lost(mode, lid) => self.lost(s, mode, lid),
            Q::Board => {
                let mut top: Vec<usize> = (0..self.players.len()).filter(|&o| self.id[o] != 0).collect();
                let k = top.len().min(10);
                if k > 0 {
                    top.select_nth_unstable_by_key(k - 1, |&o| std::cmp::Reverse(self.g.p[o].banked));
                }
                top.truncate(k);
                top.sort_by_key(|&o| std::cmp::Reverse(self.g.p[o].banked));
                if !top.contains(&s) {
                    top.push(s);
                }
                let mut b = Vec::new();
                b.u8(top.len() as u8);
                for &o in &top {
                    let (p, nm) = (&self.g.p[o], &self.names[o]);
                    b.u32(self.id[o]);
                    b.extend_from_slice(&nm[..1 + nm[0] as usize]);
                    b.u8(p.team).u32(p.banked).u16(p.catches).u16(p.perfects).u8(p.best);
                }
                self.to(s, S_BOARD, |o| o.extend_from_slice(&b));
            }
        }
    }
}

fn beacon_entry(o: &mut Vec<u8>, slot: u8, b: Option<&Beacon>) {
    o.u8(slot);
    match b {
        Some(b) => {
            o.f32(b.x).f32(b.y).u8(b.team).u8(b.name.len() as u8);
            o.extend_from_slice(&b.name);
        }
        None => {
            o.f32(0.0).f32(0.0).u8(255).u8(0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Village wants, features, nearest bank point (festival braziers included) and request bonuses
    /// match the client's web/rules.js (golden values generated from web/rules.js).
    #[test]
    fn village_requests_match_rules_js() {
        let g = Game::new();
        let carried = [(1, 0), (2, 1), (4, 2), (8, 3), (3, 0), (20, 4), (6, 1), (50, 5)];
        let (mut w, mut b, mut r, mut bonus) = (0, 0, 0, 0);
        for line in include_str!("request_golden.txt").lines() {
            let f: Vec<&str> = line.split(' ').collect();
            let n = |i: usize| f[i].parse::<f64>().unwrap();
            match f[0] {
                "w" => {
                    let (gx, gy, night) = (n(1) as i32, n(2) as i32, n(3) as i32);
                    assert_eq!((village_want(gx, gy, night), feature(gx, gy)), (n(4) as u8, n(5) as u8), "{line}");
                    w += 1;
                }
                "b" => {
                    let (_, bx, by) = g.brazier_near(n(1), n(2));
                    assert_eq!((bx, by), (n(3), n(4)), "{line}");
                    b += 1;
                }
                "r" => {
                    let extra = g.request_extra(n(1), n(2), n(3) as u32, &carried);
                    assert_eq!(extra, n(4) as u32, "{line}");
                    bonus += (extra > 0) as u32;
                    r += 1;
                }
                _ => panic!("{line}"),
            }
        }
        assert!(w == 3750 && b > 4000 && r == b && bonus > 100, "{w} {b} {r} {bonus}");
    }

    #[test]
    fn matches_rules_js_reference_values() {
        assert_eq!(hash(1, 2, 3), 539753059);
        assert_eq!(hash(-5, 7, 0), 4046269632);
        assert_eq!(site_tile(0, 0), (8, 6));
        assert_eq!(site_tile(24, 24), (393, 393));
        let none = |_| (0.0, 0.0);
        let (x, y) = hollow_pos(10, 1000, &none);
        assert!((x - 3344.692).abs() < 1e-3 && (y - 401.896).abs() < 1e-3, "{x} {y}");
        let hot = |p: i64| (5000.0 + 10.0 * p as f64, 4000.0);
        let (x, y) = hollow_pos(3, 1000, &hot);
        assert!((x - 5119.341).abs() < 1e-3 && (y - 4134.821).abs() < 1e-3, "{x} {y}");
        let j: Vec<u8> = [(80, 0), (87, 0), (92, 0), (93, 0), (148, 3)].iter().map(|&(r, w)| judge(r, w, 20)).collect();
        assert_eq!(j, [2, 1, 1, 0, 2]);
        assert_eq!(points(5, 2, 4, true, true, 0), 600);
        assert_eq!(points(5, 2, 4, true, true, 1), 1200);
        assert_eq!([act_of(0), act_of(7199), act_of(7200), act_of(28799), act_of(28800), act_of(36000)], [0, 0, 1, 1, 2, 0]);
        assert_eq!((0..HOLLOWS).filter(|&k| hollow_awake(k, 0)).count(), 21);
        assert_eq!([chorus_points(0, 5), chorus_points(1, 1), chorus_points(2, 11), chorus_points(2, 100)], [0, 3, 12, 18]);
    }

    /// Grace: caught at T, carrying again, two unsated Hollows on top of the player:
    /// not caught again before T + GRACE_TICKS, caught at T + GRACE_TICKS.
    #[test]
    fn grace_after_a_hollow_catch() {
        use crate::world::{In, Msg, SessKey};
        let mut w = World::new(1, crate::rules::Map::open(), 1);
        let key = SessKey { worker: 0, idx: 0, gen: 0 };
        w.apply(In::Msg(key, Msg::Hello("p".into())));
        w.apply(In::Msg(key, Msg::Ext { op: C_HUSH, d: [0; 6] }));
        let s = w.by_key[&key] as usize;
        let (px, py) = (2200.0, 2200.0);
        (w.x[s], w.y[s]) = (px as f32, py as f32);
        assert!(!w.g.safe(px, py));
        let (k1, k2) = (9, 12); // patrollers awake at dusk
        assert!(hollow_awake(k1, 0) && hollow_awake(k2, 0));
        let mut caught = vec![];
        for _ in 0..260 {
            let t = w.tick;
            for k in [k1, k2] {
                // pin both Hollows on the player, chasing, every tick (sated state kept)
                let h = w.g.hol[k];
                w.g.hol[k] = Hollow { mode: 1, x: px, y: py, target: s, tid: w.id[s], t0: t, stun: 0, ..h };
            }
            if w.g.p[s].carried.is_empty() {
                w.g.p[s].carried.push((5, 1)); // caught or picked up again at once
            }
            let g0 = w.g.p[s].grace;
            w.step();
            if w.g.p[s].grace != g0 {
                caught.push(t); // (carried may be refilled the same tick by the owner's own loot)
            }
        }
        let t0 = caught[0];
        assert_eq!(caught[..3], [t0, t0 + GRACE_TICKS, t0 + 2 * GRACE_TICKS], "{caught:?}");
        assert_eq!(w.g.p[s].grace, caught.last().unwrap() + GRACE_TICKS);
    }

    /// The beacon goal is 4 per player who has sent a game message, at least 300:
    /// players who never act don't raise it, and leaving takes a player off it.
    #[test]
    fn goal_counts_only_players_who_acted() {
        use crate::world::{In, Msg, SessKey};
        let mut w = World::new(1, crate::rules::Map::open(), 1);
        let key = |i| SessKey { worker: 0, idx: i, gen: 0 };
        for i in 0..400 {
            w.apply(In::Msg(key(i), Msg::Hello("p".into())));
        }
        let next_period = |w: &mut World| {
            let t = w.tick.next_multiple_of(PERIOD);
            while w.tick <= t {
                w.step();
            }
            w.g.goal
        };
        let act = |w: &mut World, i| w.apply(In::Msg(key(i), Msg::Ext { op: C_HUSH, d: [0; 6] }));
        act(&mut w, 0);
        assert_eq!(next_period(&mut w), 300, "399 idle players and one who acted");
        (0..100).for_each(|i| act(&mut w, i));
        assert_eq!(next_period(&mut w), 400);
        w.apply(In::Close(key(0)));
        assert_eq!(next_period(&mut w), 396);
    }

    #[test]
    fn the_lost_take_and_deliver() {
        use crate::world::{In, Msg, SessKey};
        let mut w = World::new(1, crate::rules::Map::open(), 1);
        let key = |i| SessKey { worker: 0, idx: i, gen: 0 };
        for i in 0..6 {
            w.apply(In::Msg(key(i), Msg::Hello(format!("p{i}"))));
        }
        let slot = |w: &World, i| w.by_key[&key(i)] as usize;
        let (a, lost) = (slot(&w, 0), [1, 2, 3, 4].map(|i| slot(&w, i)));
        // nobody has a team until a game message
        assert!((0..6).all(|i| w.g.flags(slot(&w, i)) & 3 == 0));
        w.apply(In::Msg(key(0), Msg::Ext { op: C_HUSH, d: [0; 6] }));
        assert_ne!(w.g.flags(a) & 3, 0, "HUSH 0 wakes the player");
        assert_eq!(w.g.team_n.iter().sum::<u32>(), 1);
        // the leader 200 units from the nearest brazier, the Lost ones beside it
        let (bx, by) = w.g.braz[0];
        let put = |w: &mut World, s: usize, x: f64, y: f64| (w.x[s], w.y[s]) = (x as f32, y as f32);
        put(&mut w, a, bx + 200.0, by);
        for (k, &l) in lost.iter().enumerate() {
            put(&mut w, l, bx + 200.0, by + 10.0 * k as f64);
        }
        let ids = lost.map(|l| w.id[l]);
        let far = slot(&w, 5);
        put(&mut w, far, bx + 400.0, by);
        w.lost(a, 0, w.id[far]);
        assert!(w.g.p[far].led.is_none(), "too far");
        for &id in &ids {
            w.lost(a, 0, id);
        }
        assert_eq!(lost.map(|l| w.g.p[l].led.is_some()), [true, true, true, false], "LOST_MAX 3");
        assert!(!w.g.p[a].leads.contains(&w.id[a]));
        // deliver: too soon, then at the brazier after 100 ticks
        put(&mut w, a, bx + 10.0, by);
        w.lost(a, 1, ids[0]);
        assert_eq!(w.g.p[a].banked, 0, "before takeTick + 100");
        w.tick += LOST_MIN_TICKS;
        w.lost(a, 1, ids[0]);
        assert_eq!(w.g.p[a].banked, LOST_PTS);
        assert!(w.g.p[lost[0]].delivered && w.g.p[lost[0]].led.is_none());
        w.lost(a, 1, ids[0]);
        assert_eq!(w.g.p[a].banked, LOST_PTS, "delivered once");
        // a delivered one cannot be taken again tonight; now there is room for the 4th
        put(&mut w, a, bx + 200.0, by);
        w.lost(a, 0, ids[0]);
        assert!(w.g.p[lost[0]].led.is_none());
        w.lost(a, 0, ids[3]);
        assert!(w.g.p[lost[3]].led.is_some());
        // an awake player is not Lost
        let b = slot(&w, 5);
        w.apply(In::Msg(key(5), Msg::Ext { op: C_PING, d: [0; 6] }));
        put(&mut w, b, bx + 200.0, by);
        w.lost(a, 0, w.id[b]);
        assert!(w.g.p[b].led.is_none());
        // the leader leaves: its Lost ones are free again
        w.apply(In::Close(key(0)));
        assert_eq!(w.g.team_n.iter().sum::<u32>(), 1);
        w.apply(In::Msg(key(5), Msg::Ext { op: C_LOST, d: [0, 0, 0, 0, 0, 0] }));
        let l1 = lost[1];
        let (lx, ly) = (w.x[l1] as f64, w.y[l1] as f64);
        put(&mut w, b, lx, ly);
        w.lost(b, 0, ids[1]);
        assert_eq!(w.g.p[l1].led.map(|r| r.0), Some(w.id[b]));
    }
}
