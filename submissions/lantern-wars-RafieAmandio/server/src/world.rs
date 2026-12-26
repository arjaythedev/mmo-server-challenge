//! The game: one coordinator thread owns all player state and runs the
//! 20 Hz tick. Each tick it applies inputs, moves everyone, and publishes an
//! immutable `Snap`: positions, a counting-sort grid, and every player's
//! 13-byte STATE record encoded once in grid order, so viewers copy whole
//! runs of records instead of rebuilding them. Network workers do the
//! per-viewer fan-out from the snapshot (net.rs).

use crate::rules::{self, Map, SplitMix64};

mod game;
pub use game::ext_len;
use std::sync::Arc;

/// Grid cell side for visibility (world units) and cells per side.
pub const CELL: f32 = 25.0;
pub const GRID: usize = 400;
pub const CELLS: usize = GRID * GRID;
pub const FAR_EVERY: u32 = 4;
pub const NAME_MAX: usize = 16;
pub const REC: usize = 13;

// opcodes
pub const C_HELLO: u8 = 0x01;
pub const C_MOVE: u8 = 0x02;
pub const C_USE: u8 = 0x03;
pub const C_LAYER: u8 = 0x04;
pub const S_WELCOME: u8 = 0x81;
pub const S_STATE: u8 = 0x82;
pub const S_LEAVE: u8 = 0x83;
pub const S_INFO: u8 = 0x84;
pub const S_RESULT: u8 = 0x85;
pub const S_HOTSPOT: u8 = 0x86;
pub const S_TICK_END: u8 = 0x87;
pub const S_REJECT: u8 = 0x88;

/// A network session: (worker, index in its slab, generation).
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct SessKey {
    pub worker: u16,
    pub idx: u32,
    pub gen: u32,
}

pub enum Msg {
    Hello(String),
    Move { seq: u32, dx: f32, dy: f32 },
    Layer { layer: u8 },
    /// A game extension frame (0xA0+), payload in `d` (game::ext_len bytes).
    Ext { op: u8, d: [u8; 6] },
    /// The worker answered a USE with RESULT at its tick `tick`.
    Used { seq: u32, outcome: u8, tick: u32 },
    /// The worker answered a USE with REJECT 15.
    UseRejected,
}

/// Worker -> coordinator.
pub enum In {
    Msg(SessKey, Msg),
    Close(SessKey),
}

/// Coordinator -> one session, this tick: reliable frames `bytes[a..b]`,
/// `slot` is its player (u32::MAX = none yet), `kill` drops the session.
pub struct Ev {
    pub key: SessKey,
    pub slot: u32,
    pub kill: bool,
    pub a: u32,
    pub b: u32,
}

#[derive(Default)]
pub struct WorkerEvs {
    pub evs: Vec<Ev>,
    pub bytes: Vec<u8>,
}

/// Everything a tick's fan-out reads. Immutable once published.
#[derive(Default)]
pub struct Snap {
    pub tick: u32,
    // per slot
    pub x: Vec<f32>,
    pub y: Vec<f32>,
    pub px: Vec<f32>, // last tick's position
    pub py: Vec<f32>,
    pub x4: Vec<f32>, // position SURVEY ticks ago (valid if born that long ago)
    pub y4: Vec<f32>,
    pub born: Vec<u32>, // tick the player joined
    pub new: Vec<bool>, // joined this tick: nobody saw them before
    pub flags: Vec<u8>,
    pub layer: Vec<u8>,
    pub move_seq: Vec<u32>,
    pub item_of: Vec<u32>,
    pub names: Arc<Vec<[u8; NAME_MAX + 1]>>, // u8 len + bytes
    // grid, items in (cell, due-this-tick first) order:
    // cell c holds items st[2c]..st[2c+2]; st[2c]..st[2c+1] are due this tick
    pub st: Vec<u32>,
    pub cell_new: Vec<u64>, // bitset: cell holds a player who joined in the last SURVEY ticks
    pub ix: Vec<f32>,
    pub iy: Vec<f32>,
    pub i4x: Vec<f32>,
    pub i4y: Vec<f32>,
    pub iborn: Vec<u32>,
    pub islot: Vec<u32>,
    pub iid: Vec<u32>,
    pub recs: Vec<u8>, // REC bytes per item
    pub departed: Vec<Dep>, // players gone in the last SURVEY ticks
    pub bcast: Vec<u8>, // reliable frames for everyone
    pub events: Vec<WorkerEvs>,
}

#[inline]
pub fn cell_xy(x: f32, y: f32) -> (usize, usize) {
    (((x / CELL) as usize).min(GRID - 1), ((y / CELL) as usize).min(GRID - 1))
}

const SPAWN_TRIES: usize = 8;
const SPAWN_PATH: usize = 1024; // periods precomputed (14 hours)
const SPAWN_HOT_AHEAD: usize = 8; // avoid the next 8 landing spots
const SPAWN_HOT_R: f32 = 400.0;
const SPAWN_GRID: usize = 63; // 160-unit cells
const SPAWN_PLAN_TRIES: usize = 16;
const SPAWN_PLAN_R: f32 = 700.0; // closer than this to the path costs 4 per unit
/// Squared distance from p to the segment a-b.
fn seg_d2(p: (f32, f32), a: (f32, f32), b: (f32, f32)) -> f32 {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let l2 = dx * dx + dy * dy;
    let t = if l2 > 0.0 { (((p.0 - a.0) * dx + (p.1 - a.1) * dy) / l2).clamp(0.0, 1.0) } else { 0.0 };
    let (qx, qy) = (a.0 + t * dx - p.0, a.1 + t * dy - p.1);
    qx * qx + qy * qy
}
fn spawn_cell(x: f32, y: f32) -> usize {
    let c = |v: f32| ((v / 160.0) as usize).min(SPAWN_GRID - 1);
    c(y) * SPAWN_GRID + c(x)
}

/// A player who left at tick `t0` (first snapshot without them), with their
/// positions at ticks t0-4 .. t0-1 (p[k] is valid if born <= t0-4+k).
#[derive(Clone, Copy)]
pub struct Dep {
    pub id: u32,
    pub born: u32,
    pub t0: u32,
    pub p: [(f32, f32); 4],
}

/// Diagnostic: the slowest game_tick since the last report (ns).
pub static GAME_MAX_NS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Each viewer recomputes who it sees once every SURVEY ticks (staggered by
/// join tick); in between it gets only players within 50 (plus newcomers there).
pub const SURVEY: u32 = 4;

#[inline]
pub fn due(tick: u32, id: u32) -> bool {
    tick.wrapping_add(id) % FAR_EVERY == 0
}

pub fn frame(out: &mut Vec<u8>, op: u8, body: impl FnOnce(&mut Vec<u8>)) {
    let at = out.len();
    out.extend_from_slice(&[0, 0, op]);
    body(out);
    let len = (out.len() - at - 2) as u16;
    out[at..at + 2].copy_from_slice(&len.to_le_bytes());
}

struct Player {
    key: SessKey,
    dir: (f32, f32),
}

pub struct World {
    pub tick: u32,
    map: Map,
    hot: rules::Hotspot,
    /// where the hotspot lands, period by period (the seed is fixed at startup)
    hot_path: Vec<(f32, f32)>,
    /// spawns so far per 160-unit cell
    spawn_n: Vec<u16>,
    /// LW_SPAWN: 0 uniform (default), 1 spread, plan (2) whole-hold plan
    spawn_mode: u8,
    rng: SplitMix64,
    next_id: u32,
    players: Vec<Option<Player>>,
    free: Vec<u32>,
    by_key: std::collections::HashMap<SessKey, u32>,
    id: Vec<u32>,
    x: Vec<f32>,
    y: Vec<f32>,
    px: Vec<f32>,
    py: Vec<f32>,
    new: Vec<bool>,
    layer: Vec<u8>,
    move_seq: Vec<u32>,
    names: Arc<Vec<[u8; NAME_MAX + 1]>>,
    departed: Vec<Dep>,
    born: Vec<u32>,
    hx: [Vec<f32>; 4], // hx[t % 4][slot] = x at tick t
    hy: [Vec<f32>; 4],
    bcast: Vec<u8>,
    events: Vec<WorkerEvs>,
    pub online: usize,
    /// spawns land in [25, 25 + spawn_span) on both axes
    pub spawn_span: f32,
    pool: Vec<Arc<Snap>>, // snapshots to refill once no worker holds them
    key: Vec<u32>,
    fill: Vec<u32>,
    g: game::Game,
}

impl World {
    pub fn new(seed: u64, map: Map, workers: usize) -> Self {
        let hot = rules::Hotspot::new(seed, &map);
        let hot_path = {
            let mut h = hot.clone();
            (0..SPAWN_PATH)
                .map(|_| {
                    let p = (h.x as f32, h.y as f32);
                    h.advance(&map);
                    p
                })
                .collect()
        };
        let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos() as u64;
        World {
            tick: 0,
            map,
            hot,
            hot_path,
            spawn_n: vec![0; SPAWN_GRID * SPAWN_GRID],
            spawn_mode: match std::env::var("LW_SPAWN").as_deref() {
                Ok("1") => 1,
                Ok("plan") | Ok("2") => 2,
                _ => 0,
            },
            rng: SplitMix64(t),
            next_id: 1,
            players: Vec::new(),
            free: Vec::new(),
            by_key: Default::default(),
            id: Vec::new(),
            x: Vec::new(),
            y: Vec::new(),
            px: Vec::new(),
            py: Vec::new(),
            new: Vec::new(),
            layer: Vec::new(),
            move_seq: Vec::new(),
            names: Arc::new(Vec::new()),
            departed: Vec::new(),
            born: Vec::new(),
            hx: Default::default(),
            hy: Default::default(),
            bcast: Vec::new(),
            events: (0..workers).map(|_| WorkerEvs::default()).collect(),
            online: 0,
            spawn_span: rules::WORLD - 50.0,
            pool: Vec::new(),
            key: Vec::new(),
            fill: Vec::new(),
            g: game::Game::new(),
        }
    }

    /// Reliable frames for one session this tick (appended to its last Ev when that's the newest).
    fn send(&mut self, key: SessKey, slot: u32, f: impl FnOnce(&mut Vec<u8>)) {
        let we = &mut self.events[key.worker as usize];
        f(&mut we.bytes);
        let b = we.bytes.len() as u32;
        match we.evs.last_mut() {
            Some(e) if e.key == key && !e.kill => e.b = b,
            _ => {
                let a = we.evs.last().map_or(0, |e| e.b);
                we.evs.push(Ev { key, slot, kill: false, a, b });
            }
        }
    }

    fn kill(&mut self, key: SessKey) {
        let we = &mut self.events[key.worker as usize];
        let b = we.bytes.len() as u32;
        we.evs.push(Ev { key, slot: u32::MAX, kill: true, a: b, b });
    }

    pub fn apply(&mut self, ev: In) {
        match ev {
            In::Close(key) => {
                if let Some(slot) = self.by_key.remove(&key) {
                    self.remove(slot as usize);
                }
            }
            In::Msg(key, msg) => match (self.by_key.get(&key).copied(), msg) {
                (None, Msg::Hello(name)) => self.join(key, &name),
                (None, Msg::Ext { .. } | Msg::Used { .. } | Msg::UseRejected) => {}
                (None, _) => self.kill(key), // anything before HELLO
                (Some(s), Msg::Ext { op, d }) => self.game_ext(s as usize, op, d),
                (Some(s), Msg::Used { seq, outcome, tick }) => self.game_used(s as usize, seq, outcome, tick),
                (Some(s), Msg::UseRejected) => self.game_use_rejected(s as usize),
                (Some(s), Msg::Hello(_)) => self.reject(s, C_HELLO, 1),
                (Some(s), Msg::Move { seq, dx, dy }) => {
                    let s = s as usize;
                    self.move_seq[s] = seq;
                    self.players[s].as_mut().unwrap().dir = rules::unit_dir(dx, dy);
                }
                (Some(s), Msg::Layer { layer }) => {
                    let su = s as usize;
                    if !self.map.allowed_at(self.x[su], self.y[su], layer) {
                        self.reject(s, C_LAYER, 16);
                    } else if !self.map.is_free(layer) {
                        self.reject(s, C_LAYER, 17); // ponytail: no unlocks yet, add with the game's extension messages
                    } else {
                        self.layer[su] = layer;
                    }
                }
            },
        }
    }

    fn reject(&mut self, slot: u32, op: u8, reason: u8) {
        let key = self.players[slot as usize].as_ref().unwrap().key;
        self.send(key, slot, |o| frame(o, S_REJECT, |o| o.extend_from_slice(&[op, reason])));
    }

    fn join(&mut self, key: SessKey, name: &str) {
        let slot = self.free.pop().unwrap_or_else(|| {
            self.players.push(None);
            for v in [&mut self.x, &mut self.y, &mut self.px, &mut self.py] {
                v.push(0.0);
            }
            self.id.push(0);
            self.born.push(0);
            for k in 0..4 {
                self.hx[k].push(0.0);
                self.hy[k].push(0.0);
            }
            self.new.push(false);
            self.layer.push(0);
            self.move_seq.push(0);
            Arc::make_mut(&mut self.names).push([0; NAME_MAX + 1]);
            (self.players.len() - 1) as u32
        });
        let s = slot as usize;
        let id = self.next_id;
        self.next_id += 1;
        // spawn on layer 0, best of a few candidates: the least crowded 160-unit
        // cell, away from where the hotspot lands next (Users stay where they spawn)
        let (mut x, mut y) = (0.0f32, 0.0f32);
        let mut best = u32::MAX;
        let k = (self.tick / rules::HOT_EVERY) as usize;
        let tries = [1, SPAWN_TRIES, SPAWN_PLAN_TRIES][self.spawn_mode as usize];
        for _ in 0..tries {
            let (cx, cy);
            loop {
                let (a, b) = (25.0 + self.rng.f64() as f32 * self.spawn_span, 25.0 + self.rng.f64() as f32 * self.spawn_span);
                if self.map.allowed_at(a, b, 0) {
                    (cx, cy) = (a, b);
                    break;
                }
            }
            let cell = spawn_cell(cx, cy);
            if self.spawn_mode == 2 {
                // whole-hold plan: far from every landing spot of the next
                // SPAWN_HOT_AHEAD periods and from the straight lines the
                // chasers run between them
                let path = &self.hot_path[k.min(SPAWN_PATH - 1)..(k + SPAWN_HOT_AHEAD + 1).min(SPAWN_PATH)];
                let mut d2 = f32::MAX;
                for (i, &a) in path.iter().enumerate() {
                    let b = path.get(i + 1).copied().unwrap_or(a);
                    d2 = d2.min(seg_d2((cx, cy), a, b));
                }
                let score = self.spawn_n[cell] as u32 * 2 + (SPAWN_PLAN_R - d2.sqrt().min(SPAWN_PLAN_R)) as u32 * 4;
                if score < best {
                    (best, x, y) = (score, cx, cy);
                }
                continue;
            }
            let near_hot = self.hot_path.iter().skip(k).take(SPAWN_HOT_AHEAD).any(|&(hx, hy)| (hx - cx).powi(2) + (hy - cy).powi(2) < SPAWN_HOT_R * SPAWN_HOT_R);
            let score = self.spawn_n[cell] as u32 * 2 + near_hot as u32 * 1000;
            if score < best {
                (best, x, y) = (score, cx, cy);
            }
        }
        self.spawn_n[spawn_cell(x, y)] = self.spawn_n[spawn_cell(x, y)].saturating_add(1);
        let clean: String = name.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '_' | '-' | '.')).collect();
        let name = if clean.is_empty() || clean.len() > NAME_MAX { format!("p{id}") } else { clean };
        let mut nm = [0u8; NAME_MAX + 1];
        nm[0] = name.len() as u8;
        nm[1..1 + name.len()].copy_from_slice(name.as_bytes());
        Arc::make_mut(&mut self.names)[s] = nm;
        self.players[s] = Some(Player { key, dir: (0.0, 0.0) });
        self.by_key.insert(key, slot);
        (self.id[s], self.x[s], self.y[s], self.px[s], self.py[s]) = (id, x, y, x, y);
        (self.new[s], self.layer[s], self.move_seq[s]) = (true, 0, 0);
        self.born[s] = self.tick;
        self.online += 1;
        let (tick, hx, hy) = (self.tick, self.hot.x as f32, self.hot.y as f32);
        self.send(key, slot, |o| {
            frame(o, S_WELCOME, |o| {
                for v in [id.to_le_bytes(), tick.to_le_bytes(), x.to_le_bytes(), y.to_le_bytes()] {
                    o.extend_from_slice(&v);
                }
                o.extend_from_slice(&nm[..1 + nm[0] as usize]);
            });
            hotspot_frame(o, tick, hx, hy);
        });
        self.game_join(s);
    }

    fn remove(&mut self, s: usize) {
        self.game_leave(s);
        self.players[s] = None;
        let t0 = self.tick;
        let p = std::array::from_fn(|k| {
            let r = (t0 as usize + k) % 4; // tick t0-4+k
            (self.hx[r][s], self.hy[r][s])
        });
        self.departed.push(Dep { id: self.id[s], born: self.born[s], t0, p });
        self.id[s] = 0;
        self.free.push(s as u32);
        self.online -= 1;
    }

    /// Game-layer bytes per server opcode since the last call (HUNT = 0xF, CAUGHT = 0x7).
    pub fn game_sent(&mut self) -> [u64; 16] {
        std::mem::take(&mut self.g.sent)
    }

    /// Move everyone and publish this tick's snapshot; then the tick counter advances.
    pub fn step(&mut self) -> Arc<Snap> {
        let tick = self.tick;
        if tick > 0 && tick % rules::HOT_EVERY == 0 {
            self.hot.advance(&self.map);
            let (hx, hy) = (self.hot.x as f32, self.hot.y as f32);
            hotspot_frame(&mut self.bcast, tick, hx, hy);
        }
        let n = self.players.len();
        for s in 0..n {
            let Some(p) = &self.players[s] else { continue };
            if !self.new[s] {
                (self.px[s], self.py[s]) = (self.x[s], self.y[s]);
            }
            let (dx, dy) = p.dir;
            if dx != 0.0 || dy != 0.0 {
                (self.x[s], self.y[s]) = rules::step(&self.map, self.x[s], self.y[s], dx, dy, self.layer[s]);
            }
        }

        // Reuse a snapshot no worker holds any more: no allocation, no page
        // faults, just refilling warm buffers.
        let mut snap = match self.pool.iter().position(|a| Arc::strong_count(a) == 1) {
            Some(i) => self.pool.swap_remove(i),
            None => Arc::new(Snap::default()),
        };
        let sn = Arc::get_mut(&mut snap).expect("pooled snapshot is unshared");
        fn refill<T: Copy>(v: &mut Vec<T>, src: &[T]) {
            v.clear();
            v.extend_from_slice(src);
        }
        sn.tick = tick;
        refill(&mut sn.x, &self.x);
        refill(&mut sn.y, &self.y);
        refill(&mut sn.px, &self.px);
        refill(&mut sn.py, &self.py);
        refill(&mut sn.new, &self.new);
        refill(&mut sn.born, &self.born);
        refill(&mut sn.x4, &self.hx[tick as usize % 4]);
        refill(&mut sn.y4, &self.hy[tick as usize % 4]);
        refill(&mut sn.layer, &self.layer);
        refill(&mut sn.move_seq, &self.move_seq);
        sn.flags.clear();
        sn.flags.resize(n, 0);
        sn.names = self.names.clone();

        // counting sort into (cell, not-due) buckets
        let st = &mut sn.st;
        st.clear();
        st.resize(2 * CELLS + 1, 0);
        let key = &mut self.key;
        key.clear();
        key.resize(n, 0);
        for s in 0..n {
            if self.id[s] == 0 {
                continue;
            }
            let (cx, cy) = cell_xy(self.x[s], self.y[s]);
            let k = (2 * (cy * GRID + cx) + 1) as u32; // no due prefix: far rows go per viewer
            key[s] = k;
            st[k as usize + 1] += 1;
        }
        for i in 1..st.len() {
            st[i] += st[i - 1];
        }
        let m = self.online;
        refill(&mut self.fill, st);
        sn.item_of.clear();
        sn.item_of.resize(n, u32::MAX);
        sn.islot.clear();
        sn.islot.resize(m, 0);
        for s in 0..n {
            if self.id[s] == 0 {
                continue;
            }
            let k = key[s] as usize;
            let i = self.fill[k];
            self.fill[k] += 1;
            sn.islot[i as usize] = s as u32;
            sn.item_of[s] = i;
        }
        let tg = std::time::Instant::now();
        self.game_tick(game::Grid { st: &sn.st, islot: &sn.islot });
        GAME_MAX_NS.fetch_max(tg.elapsed().as_nanos() as u64, std::sync::atomic::Ordering::Relaxed);
        sn.cell_new.clear();
        sn.cell_new.resize(CELLS / 64 + 1, 0);
        for v in [&mut sn.ix, &mut sn.iy, &mut sn.i4x, &mut sn.i4y] {
            v.clear();
        }
        sn.iborn.clear();
        sn.iid.clear();
        sn.recs.clear();
        for &s in &sn.islot {
            let s = s as usize;
            sn.ix.push(self.x[s]);
            sn.iy.push(self.y[s]);
            sn.i4x.push(self.hx[tick as usize % 4][s]);
            sn.i4y.push(self.hy[tick as usize % 4][s]);
            sn.iborn.push(self.born[s]);
            sn.iid.push(self.id[s]);
            sn.recs.extend_from_slice(&self.id[s].to_le_bytes());
            sn.recs.extend_from_slice(&self.x[s].to_le_bytes());
            sn.recs.extend_from_slice(&self.y[s].to_le_bytes());
            let f = self.g.flags(s);
            sn.recs.push(f);
            sn.flags[s] = f;
            if tick - self.born[s] < SURVEY {
                let c = self.key[s] as usize / 2;
                sn.cell_new[c / 64] |= 1 << (c % 64);
            }
        }
        // departures stay listed SURVEY ticks, so every viewer surveys once after them
        self.departed.retain(|d| d.t0 + SURVEY > tick);
        refill(&mut sn.departed, &self.departed);
        let r = tick as usize % 4;
        for s in 0..n {
            (self.hx[r][s], self.hy[r][s]) = (self.x[s], self.y[s]);
        }
        std::mem::swap(&mut sn.bcast, &mut self.bcast);
        self.bcast.clear();
        sn.events.resize_with(self.events.len(), WorkerEvs::default);
        std::mem::swap(&mut sn.events, &mut self.events);
        for we in &mut self.events {
            we.evs.clear();
            we.bytes.clear();
        }

        for s in 0..n {
            self.new[s] = false;
        }
        self.tick += 1;
        if self.pool.len() >= 8 {
            self.pool.remove(0);
        }
        self.pool.push(snap.clone());
        snap
    }
}

fn hotspot_frame(o: &mut Vec<u8>, tick: u32, x: f32, y: f32) {
    frame(o, S_HOTSPOT, |o| {
        for v in [tick.to_le_bytes(), x.to_le_bytes(), y.to_le_bytes(), rules::HOT_RADIUS.to_le_bytes()] {
            o.extend_from_slice(&v);
        }
    });
}

#[cfg(test)]
mod spawn_tests {
    use super::*;

    #[test]
    fn seg_distance() {
        assert_eq!(seg_d2((5.0, 3.0), (0.0, 0.0), (10.0, 0.0)), 9.0);
        assert_eq!(seg_d2((-4.0, 3.0), (0.0, 0.0), (10.0, 0.0)), 25.0);
        assert_eq!(seg_d2((1.0, 1.0), (0.0, 0.0), (0.0, 0.0)), 2.0);
    }

    /// The whole-hold plan keeps spawns off the next 8 landing spots and the
    /// lines between them: its nearest spawn-to-path distance beats uniform's.
    #[test]
    fn plan_avoids_the_hotspot_path() {
        let dist = |mode: u8| {
            let mut w = World::new(1005, Map::open(), 1);
            w.spawn_mode = mode;
            let path: Vec<(f32, f32)> = w.hot_path[..SPAWN_HOT_AHEAD + 1].to_vec();
            let n = 4000u32;
            for i in 0..n {
                w.apply(In::Msg(SessKey { worker: 0, idx: i, gen: 0 }, Msg::Hello("x".into())));
            }
            let d: Vec<f32> = (0..n as usize)
                .map(|s| {
                    let p = (w.x[s], w.y[s]);
                    (0..path.len()).map(|i| seg_d2(p, path[i], path[(i + 1).min(path.len() - 1)])).fold(f32::MAX, f32::min).sqrt()
                })
                .collect();
            (d.iter().filter(|&&v| v < 400.0).count(), d.iter().sum::<f32>() / n as f32)
        };
        let (u_near, u_mean) = dist(0);
        let (p_near, p_mean) = dist(2);
        eprintln!("within 400 of the path: uniform {u_near}, plan {p_near}; mean distance {u_mean:.0} vs {p_mean:.0}");
        assert!(p_near * 5 < u_near.max(1), "plan {p_near} vs uniform {u_near}");
    }
}
