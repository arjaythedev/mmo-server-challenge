//! The world. One game thread owns all state and runs a 20 Hz tick:
//!   1. drain network events and apply player actions
//!   2. move players, advance the hotspot
//!   3. encode every player's 13-byte STATE record once
//!   4. rebuild the spatial grid (parallel key sort, no allocation)
//!   5. fan out in parallel (rayon): each viewer scans the cells around it
//!   6. hand each viewer's bytes to its IO thread and wake the IO threads
//!
//! Hot per-player fields live in flat arrays (struct of arrays) so the
//! fan-out scan only touches the memory it needs.
//!
//! Only the core contract (docs/CORE.md) lives here. Game extensions use
//! opcodes 0xA0..=0xFF: inbound ones reach `World::on_ext`, outbound ones are
//! pushed into a player's `events` buffer (reliable) with `begin`/`end`, or
//! into `bcast` (reliable, every player).

use crate::net::{IoHandle, NetEv, NetStats, Peer};
use rayon::prelude::*;
use sonar::core::{core, step_terrain, HotspotPath};
use sonar::map::TerrainMap;
use sonar::proto::*;
use sonar::rng::SplitMix64;
use std::cell::RefCell;
use std::collections::HashMap;

use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

mod ai;
mod ai_pop;
pub mod balance;
mod fire;
mod geom;
mod lev;
mod objs;
mod ping;
mod prog;
pub mod replay_api;
mod sg;
use sg::Sg;
#[cfg(test)]
mod ai_tests;
mod names;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod vis_tests;

/// Optional CPU profile (SONAR_PROF=1): nanoseconds summed over all threads.
pub static PROF: [std::sync::atomic::AtomicU64; 9] = [const { std::sync::atomic::AtomicU64::new(0) }; 9];
/// SONAR_PROF=1 fan-out tail: sums over ticks of (first worker out of chunks, last worker out of
/// chunks, last worker done flushing) in ns since the fan-out began, and the tick count.
pub static TAIL: [std::sync::atomic::AtomicU64; 4] = [const { std::sync::atomic::AtomicU64::new(0) }; 4];
pub fn tail_report() -> String {
    let n = TAIL[3].swap(0, Ordering::Relaxed).max(1) as f64;
    let ms = |i: usize| TAIL[i].swap(0, Ordering::Relaxed) as f64 / 1e6 / n;
    format!("fan tail: first worker out of chunks {:.1} ms, last {:.1} ms, last flushed {:.1} ms", ms(0), ms(1), ms(2))
}
pub const P_REFRESH: usize = 0;
pub const P_EMIT: usize = 1;
pub const P_SEND_TICK: usize = 2;
pub const P_SENDMMSG: usize = 3;
pub fn prof_on() -> bool {
    static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ON.get_or_init(|| std::env::var("SONAR_PROF").is_ok_and(|v| v == "1"))
}
/// Thread CPU time in ns (not wall time, so preemption by the bots doesn't count).
pub(crate) fn thread_ns() -> u64 {
    let mut ts = libc::timespec { tv_sec: 0, tv_nsec: 0 };
    unsafe { libc::clock_gettime(libc::CLOCK_THREAD_CPUTIME_ID, &mut ts) };
    ts.tv_sec as u64 * 1_000_000_000 + ts.tv_nsec as u64
}
/// Sampled: 1 viewer in 16 is timed and counted x16.
#[inline]
pub fn prof_add(i: usize, t0: Option<u64>) {
    if let Some(t) = t0 {
        PROF[i].fetch_add((thread_ns() - t) * 16, Ordering::Relaxed);
    }
}
#[inline]
pub fn prof_add_all(i: usize, t0: Option<u64>) {
    if let Some(t) = t0 {
        PROF[i].fetch_add(thread_ns() - t, Ordering::Relaxed);
    }
}
#[inline]
pub fn prof_start_all() -> Option<u64> {
    if prof_on() { Some(thread_ns()) } else { None }
}
#[inline]
pub fn prof_start() -> Option<u64> {
    if prof_on() && PROF_SAMPLE.with(|c| c.get()) { Some(thread_ns()) } else { None }
}
thread_local! {
    pub static PROF_SAMPLE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

pub const TICK_HZ: u32 = 20;
pub const TICK: Duration = Duration::from_millis(50);
const WORLD: f32 = 10000.0;
const FAR_EVERY: u32 = 4;
// Visibility (docs/CORE.md): everyone <= 150 must be sent, nobody > 155; <= 50
// every tick, farther ones at least every 4th tick. STATE is stateless: each
// tick a viewer gets every record <= NEAR_SEND and the due-phase records out to
// FAR_SEND, whatever it saw last tick.
const NEAR_SEND: f32 = 50.05; // CORE.md: <= 50 every tick (0.05 = f32 rounding slack)
const SKIP_R: f32 = 150.5; // a cell whose nearest point is farther can't hold anyone <= 150
const FAR_SEND: f32 = 150.5; // per-record cutoff in cells that straddle the edge
const WHOLE_R: f32 = 152.0; // a cell entirely inside this is sent whole (never beyond CORE's 155)
// INFO/LEAVE membership is refreshed every REFRESH_EVERY-th tick. Between
// refreshes a target closes at most (REFRESH_EVERY - 1) x 10 units on the viewer
// (two players at speed 5 head on), so INFO goes out to everyone that could
// reach FAR_SEND by then, and LEAVE only past MEMBER_KEEP (hysteresis).
const REFRESH_EVERY: u32 = env_u32(option_env!("SONAR_REFRESH_EVERY"), 16); // build-time override for A/Bs (D30 row 6)
const _: () = assert!(REFRESH_EVERY.is_power_of_two());
/// A decimal build-time setting, or `d` when it isn't set.
const fn env_u32(v: Option<&str>, d: u32) -> u32 {
    match v {
        None => d,
        Some(s) => {
            let b = s.as_bytes();
            let (mut i, mut n) = (0, 0u32);
            while i < b.len() {
                assert!(b[i].is_ascii_digit());
                n = n * 10 + (b[i] - b'0') as u32;
                i += 1;
            }
            n
        }
    }
}
const MEMBER_ENTER: f32 = FAR_SEND + (REFRESH_EVERY - 1) as f32 * 10.0 + 0.5;
const MEMBER_KEEP: f32 = MEMBER_ENTER + 3.0;
/// How far from a disconnecting player to look for viewers that track it: they were
/// within MEMBER_KEEP at their last refresh, up to REFRESH_EVERY ticks ago (the grid
/// is last tick's), and the pair separates at up to 10 units per tick.
const LEAVE_SCAN_R: f32 = MEMBER_KEEP + REFRESH_EVERY as f32 * 10.0 + 5.0;
const CELL: f32 = 25.0;
const GRID: usize = (WORLD / CELL) as usize; // 400
/// Layer every player starts on (core rule).
const LAYER_START: u8 = 0;

struct Player {
    conn: u32,
    shared: Peer,
    /// core USE's own ledger: the sum of every USE reward (docs/CORE.md -> USE)
    use_total: u64,
    /// tick of the last accepted USE (core action)
    last_use: Option<u32>,
}

#[derive(Default)]
struct View {
    /// the tracked set: everyone this viewer has been sent an INFO for and not
    /// a LEAVE, refreshed every 4th tick (see `refresh_members`)
    known: Vec<u64>, // bit per slot
    last_refresh: u32,
    out: Vec<u8>,   // reliable frames made this tick (INFO, LEAVE)
    unrel: Vec<u8>, // TICK_END (UDP: sent unreliably)
    events: Vec<u8>, // self events produced during the sim phase
}

/// One record per player, sorted by grid cell. Everything a viewer needs is a
/// contiguous range of these arrays, so the fan-out is mostly memcpy.
struct Grid {
    start: Vec<u32>, // GRID*GRID + 1: first item of each cell
    items: Vec<u32>, // slot of each item
    keys: Vec<u64>,
    /// radix-sort scratch (serial grid build)
    keys2: Vec<u64>,
    /// the 13-byte STATE record of each item
    blk: Vec<[u8; STATE_RECORD]>,
    /// `dpre[i]` = number of due items before item i (n + 1 entries)
    dpre: Vec<u32>,
    /// x, y of each item (same order as `blk`) for the vector edge filters, and the squared
    /// radius it is kept within this tick: due items FAR_SEND^2, the others NEAR_SEND^2
    gx: Vec<f32>,
    gy: Vec<f32>,
    thr: Vec<f32>,
    /// x, y of each due item (same order as `dblk`)
    dgx: Vec<f32>,
    dgy: Vec<f32>,
    /// records of the due items only (this tick's far-ring phase), in item order
    dblk: Vec<[u8; STATE_RECORD]>,
    /// item index of each slot
    gpos: Vec<u32>,
    // ---- shared membership surveys (see `build_shared`)
    /// per cell: index of its shared set, or u32::MAX
    share_of: Vec<u32>,
    /// the cells that have a set this tick
    shared_cells: Vec<u32>,
    /// `shared_cells.len()` bitsets of `set_words` words: everyone in a cell
    /// whose farthest point from the set's cell is within MEMBER_ENTER
    sets: Vec<u64>,
    set_words: usize,
    /// slots (re)born in the last few ticks
    reborn: Vec<u32>,
    /// `hw[d]`: how many cells either side of a cell, in the row `d` rows away,
    /// lie entirely within MEMBER_ENTER of every point of that cell (-1: none)
    hw: [i8; 16],
}

/// Cells that get a shared set per tick, at most.
const SHARE_CAP: usize = 4096;
/// A cell needs this many refreshing viewers for a shared set to pay.
const SHARE_MIN: u32 = 2;

/// LEAVE ids per frame over UDP (one frame must fit a datagram).
const LEAVE_UDP_IDS: usize = 300;

impl Grid {
    fn new() -> Self {
        Grid {
            start: vec![0; GRID * GRID + 1],
            keys2: Vec::new(),
            items: Vec::new(),
            keys: Vec::new(),
            blk: Vec::new(),
            dpre: vec![0],
            gx: Vec::new(),
            gy: Vec::new(),
            thr: Vec::new(),
            dgx: Vec::new(),
            dgy: Vec::new(),
            dblk: Vec::new(),
            gpos: Vec::new(),
            share_of: vec![u32::MAX; GRID * GRID],
            shared_cells: Vec::with_capacity(SHARE_CAP),
            sets: Vec::new(),
            set_words: 0,
            reborn: Vec::new(),
            hw: Self::hw_table(),
        }
    }
    fn hw_table() -> [i8; 16] {
        let lim = ((MEMBER_ENTER * MEMBER_ENTER) / (CELL * CELL)) as i32;
        let mut t = [-1i8; 16];
        for (d, e) in t.iter_mut().enumerate() {
            // cells k away in x and d away in y: farthest corner is (k+1, d+1) cells off
            let mut k = -1i32;
            while (k + 2) * (k + 2) + (d as i32 + 1) * (d as i32 + 1) <= lim {
                k += 1;
            }
            *e = k as i8;
        }
        t
    }
}

#[inline]
fn rec_x(r: &[u8; STATE_RECORD]) -> f32 {
    f32::from_le_bytes([r[4], r[5], r[6], r[7]])
}
#[inline]
fn rec_y(r: &[u8; STATE_RECORD]) -> f32 {
    f32::from_le_bytes([r[8], r[9], r[10], r[11]])
}
/// A viewer's turn to refresh its membership (INFO/LEAVE survey).
#[inline]
fn is_refresh(tick: u32, id: u32) -> bool {
    tick.wrapping_add(id) & (REFRESH_EVERY - 1) == 0
}

/// A player's far-ring turn: one tick in four, staggered by id.
#[inline]
fn is_due(tick: u32, id: u32) -> bool {
    tick.wrapping_add(id) & (FAR_EVERY - 1) == 0
}

#[inline]
fn cell_xy(x: f32, y: f32) -> (usize, usize) {
    // positions are finite and inside the world (movement clamps them), so the cast can't saturate
    debug_assert!(x >= 0.0 && y >= 0.0 && x < 1e9 && y < 1e9);
    let cx = (unsafe { (x / CELL).to_int_unchecked::<u32>() } as usize).min(GRID - 1);
    let cy = (unsafe { (y / CELL).to_int_unchecked::<u32>() } as usize).min(GRID - 1);
    (cx, cy)
}

pub struct World {
    tick: u32,
    rng: SplitMix64,
    // hot arrays, indexed by slot
    alive: Vec<bool>,
    ids: Vec<u32>,
    xs: Vec<f32>,
    ys: Vec<f32>,
    /// the STATE/TICK_END `flags` byte (game-defined; the core leaves it to us)
    states: Vec<u8>,
    move_seq: Vec<u32>,
    /// tick each slot's current player joined (a reused slot is a new player)
    born: Vec<u32>,
    names: Vec<String>,
    /// core terrain layer
    layers: Vec<u8>,
    dirs: Vec<(f32, f32)>, // movement direction
    /// viewers that must refresh INFO/LEAVE this tick (a player spawned near them)
    force: Vec<u8>,
    // cold
    players: Vec<Option<Player>>,
    views: Vec<View>,
    free: Vec<usize>,
    next_id: u32,
    conn_slot: HashMap<u32, usize>,
    pending: HashMap<u32, (Peer, u32)>,
    // world
    /// core terrain: which layers may stand in each cell
    map: TerrainMap,
    grid: Grid,
    hotspot: HotspotPath, // the core hotspot
    hotspot_k: u64,
    /// new players spawn uniformly within this distance of the hotspot
    spawn_r: f64,
    /// reliable frames for every connected player this tick (e.g. HOTSPOT)
    bcast: Vec<u8>,
    /// spawn points handed out this tick (not in the grid yet)
    fresh: Vec<(f32, f32)>,
    online: usize,
    /// clients speak UDP (STATE/TICK_END go out unreliably)
    pub udp: bool,
    /// Sonar's game layer (vitals, bullets, pings, XP)
    sg: Sg,
    pg: prog::Prog,
    ob: objs::Objs,
    /// the Leviathan raid boss (game/lev.rs)
    lev: lev::Lev,
    /// server-run AI subs (game/ai.rs, ai_pop.rs)
    ai: ai_pop::Ai,
    /// balance recording (game/balance.rs); off unless SONAR_BALANCE_LOG or the tourney
    pub bal: balance::Bal,
}

thread_local! {
    static TL: RefCell<Tl> = RefCell::new(Tl::default());
}

#[derive(Default)]
struct Tl {
    /// scratch bitset (bit per slot): who is tracked after this refresh
    seen: Vec<u64>,
    enters: Vec<u32>,
    /// STATE record sources for this viewer: (src, first, end) in records
    ranges: Vec<Range>,
    /// records selected one by one out of cells that straddle a boundary, as indices: into
    /// `blk`, or into `dblk` when tagged with `DUE_TAG`. The packer copies them straight into
    /// the datagrams (one copy, no intermediate record buffer).
    scratch: Vec<u32>,
    /// refresh_members: edge-cell records within MEMBER_KEEP (SIMD prefilter output)
    near: Vec<u32>,
}

pub type Range = (u8, u32, u32);
pub const SRC_BLK: u8 = 0;
pub const SRC_DUE: u8 = 1;
pub const SRC_SCRATCH: u8 = 2;
/// High bit of a scratch index: the record is `dblk[i]`, otherwise `blk[i]`.
pub const DUE_TAG: u32 = 1 << 31;

/// Read-only view of the world for the parallel fan-out.
struct FanCtx<'a> {
    tick: u32,
    alive: &'a [bool],
    ids: &'a [u32],
    xs: &'a [f32],
    ys: &'a [f32],
    states: &'a [u8],
    layers: &'a [u8],
    move_seq: &'a [u32],
    born: &'a [u32],
    names: &'a [String],
    force: &'a [u8],
    grid: &'a Grid,
    bcast: &'a Arc<Vec<u8>>,
    udp: bool,
}

impl World {
    pub fn new(hotspot_seed: u64, map: TerrainMap) -> Self {
        let hotspot = HotspotPath::new(hotspot_seed, &map);
        let rng = SplitMix64(hotspot_seed ^ 0xA5A5_5A5A_DEAD_BEEF ^ now_nanos());
        World {
            tick: 0,
            rng,
            alive: Vec::new(),
            ids: Vec::new(),
            xs: Vec::new(),
            ys: Vec::new(),
            states: Vec::new(),
            move_seq: Vec::new(),
            born: Vec::new(),
            names: Vec::new(),
            layers: Vec::new(),
            dirs: Vec::new(),
            force: Vec::new(),
            players: Vec::new(),
            views: Vec::new(),
            free: Vec::new(),
            next_id: 1,
            conn_slot: HashMap::new(),
            pending: HashMap::new(),
            map,
            grid: Grid::new(),
            hotspot,
            hotspot_k: 0,
            spawn_r: std::env::var("SONAR_SPAWN_R").ok().and_then(|v| v.parse().ok()).unwrap_or(f64::INFINITY),
            bcast: Vec::new(),
            fresh: Vec::new(),
            online: 0,
            udp: false,
            sg: Sg::new(),
            pg: prog::Prog { debug_level: std::env::var("SONAR_DEBUG_LEVEL").is_ok_and(|v| v == "1"), ..Default::default() },
            ob: objs::Objs::new(),
            ai: ai_pop::Ai::from_env(),
            bal: balance::Bal::from_env(),
            lev: {
                let mut l = lev::Lev::new();
                // SONAR_LEV=0 switches the Leviathan off (A/B measurements)
                l.enabled = std::env::var("SONAR_LEV").map_or(true, |v| v != "0");
                l
            },
        }
    }

    /// Reseed the creature order (the live server passes clock entropy, the tourney its run seed; tests keep the fixed default).
    pub fn seed_creatures(&mut self, seed: u64) {
        self.lev.seed(seed);
    }

    /// CRC-32 of the served terrain file, for GAME_INFO (0 = the open map).
    pub fn set_map_crc(&mut self, crc: u32) {
        self.sg.map_crc = crc;
    }

    // ------------------------------------------------------------ players

    fn add_player(&mut self, conn: u32, shared: Peer, name: &str) {
        let slot = self.free.pop().unwrap_or_else(|| {
            self.alive.push(false);
            self.ids.push(0);
            self.xs.push(0.0);
            self.ys.push(0.0);
            self.states.push(0);
            self.move_seq.push(0);
            self.born.push(0);
            self.names.push(String::new());
            self.layers.push(0);
            self.dirs.push((0.0, 0.0));
            self.force.push(0);
            self.grid.gpos.push(0);
            self.players.push(None);
            self.views.push(View::default());
            self.alive.len() - 1
        });
        let id = self.next_id;
        self.next_id += 1;
        let (name, dbg) = if self.pg.debug_level { split_debug_level(name) } else { (name, 0) };
        let name = clean_name(name, id);
        // spawn in an annulus around the current hotspot (250..1500 units), away
        // from other players: first of 8 candidates with 100 units of clearance,
        // else the roomiest. Always on a cell that allows layer 0.
        let (x, y) = self.pick_spawn();
        self.mark_viewers_near(slot, x, y);
        self.alive[slot] = true;
        self.ids[slot] = id;
        self.xs[slot] = x;
        self.ys[slot] = y;
        self.states[slot] = 0;
        self.move_seq[slot] = 0;
        self.born[slot] = self.tick;
        self.names[slot] = name;
        self.layers[slot] = LAYER_START;
        self.dirs[slot] = (0.0, 0.0);
        let v = &mut self.views[slot];
        v.known.iter_mut().for_each(|w| *w = 0);
        v.last_refresh = self.tick;
        v.out.clear();
        v.unrel.clear();
        v.events.clear();
        self.players[slot] = Some(Player { conn, shared, use_total: 0, last_use: None });
        self.conn_slot.insert(conn, slot);
        self.online += 1;
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_WELCOME);
        ev.u32(id).u32(self.tick).f32(x).f32(y).str(&self.names[slot]);
        end(ev, a);
        let (hx, hy) = (self.hotspot.x as f32, self.hotspot.y as f32);
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_HOTSPOT);
        ev.u32(self.tick).f32(hx).f32(hy).f32(core().hotspot.radius as f32);
        end(ev, a);
        if self.pg.dbg.len() <= slot {
            self.pg.dbg.resize(slot + 1, 0);
        }
        self.pg.dbg[slot] = dbg;
        self.sg_join(slot);
    }

    /// Squared distance to the nearest known player within 100 units of (x, y)
    /// (capped at 100^2): last tick's grid plus this tick's fresh spawns.
    fn clearance2(&self, x: f32, y: f32) -> f32 {
        const R: f32 = 100.0;
        let mut best = R * R;
        let g = &self.grid;
        let (x0, y0) = cell_xy((x - R).max(0.0), (y - R).max(0.0));
        let (x1, y1) = cell_xy((x + R).max(0.0), (y + R).max(0.0));
        for gy in y0..=y1 {
            let row = gy * GRID;
            let (a, b) = (g.start[row + x0] as usize, g.start[row + x1 + 1] as usize);
            for k in a..b {
                let (dx, dy) = (rec_x(&g.blk[k]) - x, rec_y(&g.blk[k]) - y);
                best = best.min(dx * dx + dy * dy);
            }
        }
        for &(fx, fy) in self.fresh.iter().rev().take(64) {
            let (dx, dy) = (fx - x, fy - y);
            best = best.min(dx * dx + dy * dy);
        }
        best
    }

    fn pick_spawn(&mut self) -> (f32, f32) {
        let (hx, hy) = (self.hotspot.x, self.hotspot.y);
        let r2 = self.spawn_r * self.spawn_r;
        let mut best = (0.0f32, 0.0f32, -1.0f32);
        let (mut tried, mut valid) = (0, 0);
        // uniform over the whole world (customer 2026-12-12: spawn anywhere; it thins the
        // crowd: -5% hold bytes live at 21k), on a layer-0 cell, optionally within spawn_r
        // of the hotspot (SONAR_SPAWN_R, unlimited by default); of 8 such points
        // take the first with 100 units of clearance, else the roomiest
        while valid < 8 && tried < 64 {
            tried += 1;
            let x = (self.rng.f64() * WORLD as f64) as f32;
            let y = (self.rng.f64() * WORLD as f64) as f32;
            let (dx, dy) = (x as f64 - hx, y as f64 - hy);
            if dx * dx + dy * dy > r2 || !self.map.allowed_at(x, y, LAYER_START) {
                continue;
            }
            valid += 1;
            let c = self.clearance2(x, y);
            if c > best.2 {
                best = (x, y, c);
            }
            if c >= 100.0 * 100.0 {
                break;
            }
        }
        if best.2 < 0.0 {
            // nothing usable found: the hotspot itself is allowed
            best = (hx as f32, hy as f32, 0.0);
        }
        self.fresh.push((best.0, best.1));
        (best.0, best.1)
    }

    /// A new player appears out of nowhere: every viewer that could soon get its
    /// records needs INFO for it now, and the newcomer itself needs its first
    /// membership. (Uses last tick's grid: nobody moves farther than 5 units.)
    fn mark_viewers_near(&mut self, slot: usize, x: f32, y: f32) {
        self.force[slot] = 1;
        const R: f32 = MEMBER_KEEP + 10.0;
        let g = &self.grid;
        let (_, y0) = cell_xy(0.0, (y - R).max(0.0));
        let (_, y1) = cell_xy(0.0, (y + R).max(0.0));
        let (x0, _) = cell_xy((x - R).max(0.0), 0.0);
        let (x1, _) = cell_xy((x + R).max(0.0), 0.0);
        for gy in y0..=y1 {
            let row = gy * GRID;
            let (a, b) = (g.start[row + x0] as usize, g.start[row + x1 + 1] as usize);
            for &q in &g.items[a..b] {
                self.force[q as usize] = 1;
            }
        }
    }

    /// LEAVE for a player who disconnects, only to viewers that track it (they
    /// were within MEMBER_KEEP at their last refresh, so a little farther now at
    /// most): scan the cells around its position in last tick's grid.
    fn send_leave_to_trackers(&mut self, slot: usize) {
        const R: f32 = LEAVE_SCAN_R;
        let (x, y, id, tick, born) = (self.xs[slot], self.ys[slot], self.ids[slot], self.tick, self.born[slot]);
        let g = &self.grid;
        let (_, y0) = cell_xy(0.0, (y - R).max(0.0));
        let (_, y1) = cell_xy(0.0, (y + R).max(0.0));
        let (x0, _) = cell_xy((x - R).max(0.0), 0.0);
        let (x1, _) = cell_xy((x + R).max(0.0), 0.0);
        let (w, bit) = (slot >> 6, 1u64 << (slot & 63));
        for gy in y0..=y1 {
            let row = gy * GRID;
            let (a, b) = (g.start[row + x0] as usize, g.start[row + x1 + 1] as usize);
            for &q in &g.items[a..b] {
                if !self.alive[q as usize] {
                    continue;
                }
                let v = &mut self.views[q as usize];
                if q as usize == slot || v.known.get(w).is_none_or(|k| k & bit == 0) || v.last_refresh < born {
                    continue;
                }
                v.known[w] &= !bit;
                let ev = &mut v.events;
                let a = begin(ev, S_LEAVE);
                ev.u32(tick).u16(1).u32(id);
                end(ev, a);
            }
        }
    }

    fn remove_player(&mut self, slot: usize) {
        if let Some(p) = self.players[slot].take() {
            self.conn_slot.remove(&p.conn);
        }
        self.send_leave_to_trackers(slot);
        self.bal_leave(slot);
        self.prog_leave(slot);
        self.alive[slot] = false;
        self.ids[slot] = 0;
        let v = &mut self.views[slot];
        v.out.clear();
        v.unrel.clear();
        v.events.clear();
        self.free.push(slot);
        self.online -= 1;
    }

    fn reject(&mut self, slot: usize, op: u8, reason: u8) {
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_REJECT);
        ev.u8(op).u8(reason);
        end(ev, a);
    }


    // ------------------------------------------------------------ input

    pub fn drain(&mut self, ios: &[Arc<IoHandle>], scratch: &mut Vec<NetEv>) {
        for io in ios {
            std::mem::swap(&mut *io.inbox.lock().unwrap(), scratch);
            for ev in scratch.drain(..) {
                match ev {
                    NetEv::Open { conn, shared } => {
                        self.pending.insert(conn, (shared, self.tick));
                    }
                    NetEv::Close { conn } => {
                        self.pending.remove(&conn);
                        if let Some(&slot) = self.conn_slot.get(&conn) {
                            if self.ai.pilot {
                                self.ai.pilots.retain(|s| s.slot != slot);
                            }
                            self.remove_player(slot);
                        }
                    }
                    NetEv::Msg { conn, msg } => {
                        if let Some(&slot) = self.conn_slot.get(&conn) {
                            if !self.ai_piloted(slot) {
                                self.handle(slot, msg);
                            }
                        } else if let CMsg::Hello { name } = msg {
                            if let Some((shared, _)) = self.pending.remove(&conn) {
                                match shared {
                                    Peer::Tcp(real) if self.ai.pilot => self.ai_pilot_join(conn, real, &name),
                                    shared => self.add_player(conn, shared, &name),
                                }
                                if let Some(&slot) = self.conn_slot.get(&conn) {
                                    self.ai_rename_for(slot);
                                }
                            }
                        } else if let Some((shared, _)) = self.pending.remove(&conn) {
                            // anything before HELLO is a protocol error
                            shared.kill();
                        }
                    }
                }
            }
        }
    }

    /// Connections that never say HELLO get dropped after 5 s.
    fn sweep_pending(&mut self) {
        if self.tick % TICK_HZ != 0 {
            return;
        }
        let tick = self.tick;
        self.pending.retain(|_, (shared, since)| {
            let keep = tick - *since < 5 * TICK_HZ;
            if !keep {
                shared.kill();
            }
            keep
        });
    }

    fn handle(&mut self, slot: usize, msg: CMsg) {
        match msg {
            CMsg::Hello { .. } => self.reject(slot, C_HELLO, R_BAD_STATE),
            CMsg::Move { seq, dx, dy } => self.on_move(slot, seq, dx, dy),
            CMsg::Use { seq } => self.on_use(slot, seq),
            CMsg::Layer { layer, .. } => self.on_layer(slot, layer),
            CMsg::Ext { op, payload } => self.on_ext(slot, op, &payload),
        }
    }

    /// Extension frame (opcode 0xA0..=0xFF) from a client: Sonar's PING and
    /// FIRE (game/sg.rs); anything else is ignored.
    fn on_ext(&mut self, slot: usize, op: u8, payload: &[u8]) {
        self.sg_ext(slot, op, payload);
    }

    /// Core USE: roll an outcome from the published table and credit the
    /// reward to USE's own running total (nothing else may change it).
    fn on_use(&mut self, slot: usize, seq: u32) {
        let c = core();
        let tick = self.tick;
        let p = self.players[slot].as_mut().unwrap();
        if p.last_use.is_some_and(|t| tick.wrapping_sub(t) < c.use_.cooldown_ticks) {
            return self.reject(slot, C_USE, R_TOO_SOON);
        }
        p.last_use = Some(tick);
        let i = c.roll(self.rng.f64());
        p.use_total += c.use_.outcomes[i].reward;
        let total = p.use_total;
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_RESULT);
        ev.u32(seq).u16(i as u16).u64(total);
        end(ev, a);
    }

    /// Core LAYER: switch to a layer the current cell allows (else REJECT 16)
    /// and that this player has unlocked (else REJECT 17; nothing unlocks yet,
    /// so any non-free layer is locked). Applied as it is drained, so before
    /// this tick's movement.
    fn on_layer(&mut self, slot: usize, layer: u8) {
        if !self.map.allowed_at(self.xs[slot], self.ys[slot], layer) {
            return self.reject(slot, C_LAYER, R_LAYER);
        }
        if !self.map.is_free(layer) {
            return self.reject(slot, C_LAYER, R_LAYER_LOCKED);
        }
        self.layers[slot] = layer;
    }

    fn on_move(&mut self, slot: usize, seq: u32, dx: f32, dy: f32) {
        self.move_seq[slot] = seq;
        let d = sonar::core::unit_dir(dx, dy);
        self.dirs[slot] = d;
        if d.0 != 0.0 || d.1 != 0.0 {
            self.pg.face[slot] = d;
        }
    }

    // ------------------------------------------------------------ simulation

    fn simulate(&mut self) {
        let tick = self.tick;
        for slot in 0..self.alive.len() {
            if !self.alive[slot] {
                continue;
            }
            // hot arrays only: most players are standing still
            let (dx, dy) = self.dirs[slot];
            if dx == 0.0 && dy == 0.0 {
                continue;
            }
            let (nx, ny) = step_terrain(&self.map, self.xs[slot], self.ys[slot], dx, dy, self.layers[slot]);
            self.xs[slot] = nx;
            self.ys[slot] = ny;
        }

        // the hotspot moves every `every_ticks`: tell everyone
        let k = (tick / core().hotspot.every_ticks) as u64;
        if k != self.hotspot_k {
            self.hotspot.seek(k, &self.map);
            self.hotspot_k = k;
            let b = &mut self.bcast;
            let a = begin(b, S_HOTSPOT);
            b.u32(tick).f32(self.hotspot.x as f32).f32(self.hotspot.y as f32).f32(core().hotspot.radius as f32);
            end(b, a);
        }
        self.lev_step();
        self.sg_step();
    }

    // ------------------------------------------------------------ fan-out

    /// The grid build on one thread: at a few tens of thousands of players it costs about what the
    /// parallel one does, and it can't stall waiting for a worker that the sender threads (or
    /// anything else) have kept off a core. SONAR_GRID_PAR=1 forces the parallel build.
    fn encode_and_grid_serial(&mut self) {
        let n = self.alive.len();
        let tick = self.tick;
        let gr = &mut self.grid;
        let (ids, xs, ys, states, alive) = (&self.ids, &self.xs, &self.ys, &self.states, &self.alive);
        gr.keys.clear();
        for i in 0..n {
            if alive[i] {
                let (cx, cy) = cell_xy(xs[i], ys[i]);
                gr.keys.push((((cy * GRID + cx) as u64) << 32) | i as u64);
            }
        }
        // stable LSD radix sort on the cell number (2 x 9 bits; the slots are already ascending)
        let m = gr.keys.len();
        gr.keys2.clear();
        gr.keys2.resize(m, 0);
        for pass in 0..2u32 {
            let shift = 32 + 9 * pass;
            let mut cnt = [0u32; 512];
            let (src, dst) = if pass == 0 { (&gr.keys, &mut gr.keys2) } else { (&gr.keys2, &mut gr.keys) };
            for k in src.iter() {
                cnt[((k >> shift) & 511) as usize] += 1;
            }
            let mut sum = 0u32;
            for c in cnt.iter_mut() {
                let t = *c;
                *c = sum;
                sum += t;
            }
            for k in src.iter() {
                let b = ((k >> shift) & 511) as usize;
                dst[cnt[b] as usize] = *k;
                cnt[b] += 1;
            }
        }
        // (GRID*GRID = 160000 < 2^18, so two passes cover every cell number)
        gr.items.clear();
        gr.blk.clear();
        gr.gx.clear();
        gr.gy.clear();
        gr.dpre.clear();
        gr.thr.clear();
        gr.dgx.clear();
        gr.dgy.clear();
        gr.dblk.clear();
        let mut due = 0u32;
        for (k, key) in gr.keys.iter().enumerate() {
            let q = *key as u32;
            let qi = q as usize;
            gr.items.push(q);
            let mut r = [0u8; STATE_RECORD];
            r[0..4].copy_from_slice(&ids[qi].to_le_bytes());
            r[4..8].copy_from_slice(&xs[qi].to_le_bytes());
            r[8..12].copy_from_slice(&ys[qi].to_le_bytes());
            r[12] = states[qi];
            gr.blk.push(r);
            gr.gx.push(xs[qi]);
            gr.gy.push(ys[qi]);
            gr.dpre.push(due);
            gr.gpos[qi] = k as u32;
            let d = is_due(tick, ids[qi]);
            gr.thr.push(if d { FAR_SEND * FAR_SEND } else { NEAR_SEND * NEAR_SEND });
            if d {
                gr.dblk.push(r);
                gr.dgx.push(xs[qi]);
                gr.dgy.push(ys[qi]);
                due += 1;
            }
        }
        gr.dpre.push(due);
        // cell starts: walk the sorted keys once
        let keys = &gr.keys;
        let mut j = 0usize;
        for (c, s) in gr.start.iter_mut().enumerate() {
            while j < m && ((keys[j] >> 32) as usize) < c {
                j += 1;
            }
            *s = j as u32;
        }
    }

    fn encode_and_grid(&mut self) {
        static PAR: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        if !*PAR.get_or_init(|| std::env::var("SONAR_GRID_PAR").is_ok_and(|v| v == "1")) && self.alive.len() <= 60_000 {
            return self.encode_and_grid_serial();
        }
        self.encode_and_grid_par();
    }

    /// The parallel grid build (large worlds).
    fn encode_and_grid_par(&mut self) {
        let n = self.alive.len();
        let tick = self.tick;
        let gr = &mut self.grid;
        let (ids, xs, ys, states, alive) = (&self.ids, &self.xs, &self.ys, &self.states, &self.alive);
        // bucket players into cells: parallel key build + sort, then cell starts.
        // Keys are (cell << 32 | slot), so each cell lists its slots in order.
        gr.keys.clear();
        gr.keys.par_extend((0..n).into_par_iter().filter(|&i| alive[i]).map(|i| {
            let (cx, cy) = cell_xy(xs[i], ys[i]);
            (((cy * GRID + cx) as u64) << 32) | i as u64
        }));
        gr.keys.par_sort_unstable();
        let keys = &gr.keys;
        gr.items.clear();
        gr.items.par_extend(keys.par_iter().map(|k| *k as u32));
        // every player's STATE record once, in cell order
        gr.blk.clear();
        gr.blk.par_extend(gr.items.par_iter().map(|&q| {
            let q = q as usize;
            let mut r = [0u8; STATE_RECORD];
            r[0..4].copy_from_slice(&ids[q].to_le_bytes());
            r[4..8].copy_from_slice(&xs[q].to_le_bytes());
            r[8..12].copy_from_slice(&ys[q].to_le_bytes());
            r[12] = states[q];
            r
        }));
        // this tick's far-ring phase: the records whose turn it is, as a second
        // contiguous block with a prefix count to find a cell's part of it
        gr.gx.clear();
        gr.gx.par_extend(gr.items.par_iter().map(|&q| xs[q as usize]));
        gr.gy.clear();
        gr.gy.par_extend(gr.items.par_iter().map(|&q| ys[q as usize]));
        gr.dpre.clear();
        gr.thr.clear();
        gr.dgx.clear();
        gr.dgy.clear();
        gr.dblk.clear();
        let mut due = 0u32;
        for (k, &q) in gr.items.iter().enumerate() {
            gr.dpre.push(due);
            gr.gpos[q as usize] = k as u32;
            let d = is_due(tick, ids[q as usize]);
            gr.thr.push(if d { FAR_SEND * FAR_SEND } else { NEAR_SEND * NEAR_SEND });
            if d {
                gr.dblk.push(gr.blk[k]);
                gr.dgx.push(gr.gx[k]);
                gr.dgy.push(gr.gy[k]);
                due += 1;
            }
        }
        gr.dpre.push(due);
        const CHUNK: usize = 4096;
        gr.start.par_chunks_mut(CHUNK).enumerate().for_each(|(k, chunk)| {
            let base = (k * CHUNK) as u64;
            let mut j = keys.partition_point(|x| (x >> 32) < base);
            for (o, s) in chunk.iter_mut().enumerate() {
                let c = base + o as u64;
                while j < keys.len() && (keys[j] >> 32) < c {
                    j += 1;
                }
                *s = j as u32;
            }
        });
    }

    /// Shared membership surveys: cells with several viewers refreshing this
    /// tick get one bitset of everyone certainly within MEMBER_ENTER of any
    /// point of the cell, built once, so each viewer only inspects the cells
    /// near the edge of its range record by record.
    fn build_shared(&mut self) {
        let tick = self.tick;
        let n = self.alive.len();
        let g = &mut self.grid;
        for &c in &g.shared_cells {
            g.share_of[c as usize] = u32::MAX;
        }
        g.shared_cells.clear();
        g.reborn.clear();
        for q in 0..n {
            if self.alive[q] && self.born[q].wrapping_add(2 * REFRESH_EVERY) > tick && self.born[q] != 0 {
                g.reborn.push(q as u32);
            }
        }
        let (mut cur, mut cnt) = (u32::MAX, 0u32);
        let m = g.keys.len();
        for k in 0..=m {
            let cell = if k < m { (g.keys[k] >> 32) as u32 } else { u32::MAX - 1 };
            if cell != cur {
                if cnt >= SHARE_MIN && g.shared_cells.len() < SHARE_CAP {
                    g.share_of[cur as usize] = g.shared_cells.len() as u32;
                    g.shared_cells.push(cur);
                }
                cur = cell;
                cnt = 0;
            }
            if k < m {
                let q = g.items[k] as usize;
                cnt += (is_refresh(tick, self.ids[q]) || self.force[q] != 0) as u32;
            }
        }
        let words = n.div_ceil(64);
        g.set_words = words;
        let need = g.shared_cells.len() * words;
        if g.sets.len() < need {
            g.sets.resize(need, 0);
        }
        if need == 0 {
            return;
        }
        let (start, items, hw) = (&g.start, &g.items, &g.hw);
        g.sets[..need].par_chunks_mut(words).zip(g.shared_cells.par_iter()).for_each(|(set, &cell)| {
            set.fill(0);
            let (cxc, cyc) = ((cell as usize % GRID) as i32, (cell as usize / GRID) as i32);
            for dy in -(hw.len() as i32 - 1)..=(hw.len() as i32 - 1) {
                let h = hw[dy.unsigned_abs() as usize] as i32;
                let gy = cyc + dy;
                if h < 0 || gy < 0 || gy >= GRID as i32 {
                    continue;
                }
                let (xa, xb) = ((cxc - h).max(0) as usize, ((cxc + h) as usize).min(GRID - 1));
                let row = gy as usize * GRID;
                for &q in &items[start[row + xa] as usize..start[row + xb + 1] as usize] {
                    set[(q >> 6) as usize] |= 1u64 << (q & 63);
                }
            }
        });
    }

    /// What the fan-out reads (everything but the views), borrowed from the world.
    fn fan_ctx<'a>(&'a self, bcast: &'a Arc<Vec<u8>>) -> FanCtx<'a> {
        FanCtx {
            tick: self.tick,
            alive: &self.alive,
            ids: &self.ids,
            xs: &self.xs,
            ys: &self.ys,
            states: &self.states,
            layers: &self.layers,
            move_seq: &self.move_seq,
            born: &self.born,
            names: &self.names,
            force: &self.force,
            grid: &self.grid,
            bcast: &bcast,
            udp: self.udp,
        }
    }

    fn fanout(&mut self, stats: &NetStats) -> u64 {
        self.build_shared();
        // the tick's broadcast bytes, shared by every connection without copying
        let bcast = Arc::new(std::mem::take(&mut self.bcast));
        let bchunks = if self.udp { crate::udp::chunk_broadcast(&bcast) } else { Vec::new() };
        let vp = ViewsPtr(self.views.as_mut_ptr());
        let ctx = self.fan_ctx(&bcast);
        let players = &self.players;
        // Each worker claims fan_chunk() consecutive slots at a time, in slot
        // order, so a viewer's place in the tick's send order is the same every
        // tick (its slot), however many workers there are and however long
        // each client takes. Workers send their batches as they fill.
        let nviews = self.views.len();
        let nitems = ctx.grid.items.len();
        static BY_CELL: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        let by_cell = *BY_CELL.get_or_init(|| std::env::var("SONAR_FAN_ORDER").map_or(true, |v| v != "slot"));
        let next = AtomicUsize::new(0);
        let total = AtomicU64::new(0);
        if self.udp {
            crate::udp::tick_begin();
        }
        let fan_one = |v: usize, view: &mut View| -> u64 {
            if !ctx.alive[v] {
                return 0u64;
            }
            let p = players[v].as_ref().unwrap();
            PROF_SAMPLE.with(|c| c.set(v % 16 == 0));
            TL.with(|tl| {
                let tl = &mut *tl.borrow_mut();
                build_view(v, view, &ctx, tl);
                let src = crate::udp::StateSrc {
                    tick: ctx.tick,
                    srcs: [&ctx.grid.blk, &ctx.grid.dblk],
                    idx: &tl.scratch,
                    ranges: &tl.ranges,
                };
                let sh = match &p.shared {
                    Peer::Udp(s) => {
                        let t = prof_start();
                        let n = crate::udp::send_tick(s, &view.events, &bchunks, &view.out, &view.unrel, &src, ctx.tick, stats);
                        prof_add(P_SEND_TICK, t);
                        view.events.clear();
                        view.out.clear();
                        view.unrel.clear();
                        return n;
                    }
                    Peer::Tcp(sh) => sh,
                };
                // TCP: STATE frames then TICK_END go into the same ordered byte stream
                write_state_frames(&mut view.out, &src);
                view.out.extend_from_slice(&view.unrel);
                view.unrel.clear();
                // hand the bytes to the IO thread, in order: own events, the
                // shared broadcast, then this client's view
                let mut o = sh.out.lock().unwrap();
                if o.bytes > crate::net::MAX_BACKLOG {
                    // the IO thread can't drain this client: drop it
                    sh.kill.store(true, Ordering::Relaxed);
                }
                let mut n = view.out.len() as u64;
                if !view.events.is_empty() {
                    n += view.events.len() as u64;
                    let fresh = o.take_spare();
                    o.push_own(std::mem::replace(&mut view.events, fresh));
                }
                if !ctx.bcast.is_empty() {
                    n += ctx.bcast.len() as u64;
                    o.push_shared(ctx.bcast);
                }
                let fresh = o.take_spare();
                o.push_own(std::mem::replace(&mut view.out, fresh));
                n
            })
        };
        let t_fan0 = Instant::now();
        let (ta_min, ta_max, tb_max) = (AtomicU64::new(u64::MAX), AtomicU64::new(0), AtomicU64::new(0));
        let work = || {
            let mut bytes = 0u64;
            loop {
                let a = next.fetch_add(fan_chunk(), Ordering::Relaxed);
                if a >= if by_cell { nitems } else { nviews } {
                    break;
                }
                if by_cell {
                    // grid order: neighbouring viewers read the same cells' rows
                    let end = (a + fan_chunk()).min(nitems);
                    for k in a..end {
                        let v = ctx.grid.items[k] as usize;
                        // grid order visits slots at random: start the next viewers' player, view and
                        // session cache lines loading while this one is built
                        if k + 2 < end {
                            prefetch(players.as_ptr().wrapping_add(ctx.grid.items[k + 2] as usize));
                            prefetch(unsafe { vp.get().add(ctx.grid.items[k + 2] as usize) });
                        }
                        if k + 1 < end {
                            if let Some(Player { shared: Peer::Udp(s), .. }) = &players[ctx.grid.items[k + 1] as usize] {
                                crate::udp::prefetch_session(s);
                            }
                        }
                        // SAFETY: each item (one per live slot) is claimed by exactly one worker.
                        bytes += fan_one(v, unsafe { &mut *vp.get().add(v) });
                    }
                    continue;
                }
                for v in a..(a + fan_chunk()).min(nviews) {
                    // SAFETY: every slot is claimed by exactly one worker (the
                    // counter hands out disjoint ranges) and `views` outlives the call.
                    bytes += fan_one(v, unsafe { &mut *vp.get().add(v) });
                }
            }
            let ta = t_fan0.elapsed().as_nanos() as u64;
            if self.udp {
                crate::udp::flush_local(stats);
            }
            if prof_on() {
                ta_min.fetch_min(ta, Ordering::Relaxed);
                ta_max.fetch_max(ta, Ordering::Relaxed);
                tb_max.fetch_max(t_fan0.elapsed().as_nanos() as u64, Ordering::Relaxed);
            }
            total.fetch_add(bytes, Ordering::Relaxed);
        };
        rayon::broadcast(|_| work());
        if prof_on() {
            TAIL[0].fetch_add(ta_min.load(Ordering::Relaxed), Ordering::Relaxed);
            TAIL[1].fetch_add(ta_max.load(Ordering::Relaxed), Ordering::Relaxed);
            TAIL[2].fetch_add(tb_max.load(Ordering::Relaxed), Ordering::Relaxed);
            TAIL[3].fetch_add(1, Ordering::Relaxed);
        }
        total.load(Ordering::Relaxed)
    }

    pub fn end_tick(&mut self) {
        self.force.iter_mut().for_each(|f| *f = 0);
        self.bcast.clear();
        self.fresh.clear();
        self.sg_end_tick();
        self.tick += 1;
    }
}

/// Load shedding: from this much tick-start lateness (ms) on, hold back SHED_PER_MS per mille of
/// viewers per further ms (so 14% of them at 9 ms late: enough to win back a 6% overrun).
const SHED_FROM_MS: f64 = 2.0;
const SHED_PER_MS: f64 = 20.0;

/// Slots a fan-out worker claims at a time.
const FAN_CHUNK_DEFAULT: usize = 128;
fn fan_chunk() -> usize {
    static V: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    *V.get_or_init(|| std::env::var("SONAR_FAN_CHUNK").ok().and_then(|s| s.parse().ok()).unwrap_or(FAN_CHUNK_DEFAULT).max(1))
}

/// Hint the CPU to start loading the cache line at `p` (no fault on any address).
#[inline(always)]
pub(crate) fn prefetch<T>(p: *const T) {
    #[cfg(target_arch = "x86_64")]
    // SAFETY: prefetch never faults, whatever the address
    unsafe {
        std::arch::x86_64::_mm_prefetch(p as *const i8, std::arch::x86_64::_MM_HINT_T0)
    };
}

/// `views`' base pointer, shared by the fan-out workers (each touches only
/// the slots it claimed).
struct ViewsPtr(*mut View);
unsafe impl Sync for ViewsPtr {}
impl ViewsPtr {
    fn get(&self) -> *mut View {
        self.0
    }
}

/// STATE frames (TCP): every record the viewer's ranges name, 4000 to a frame.
fn write_state_frames(out: &mut Vec<u8>, src: &crate::udp::StateSrc) {
    let total: usize = src.ranges.iter().map(|r| (r.2 - r.1) as usize).sum();
    let mut left = total;
    let mut ri = 0;
    let mut at = src.ranges.first().map_or(0, |r| r.1);
    while left > 0 {
        let k = left.min(STATE_MAX_RECORDS);
        let a = begin(out, S_STATE);
        out.u32(src.tick).u16(k as u16);
        let mut need = k;
        while need > 0 {
            let (s, _, e) = src.ranges[ri];
            let take = need.min((e - at) as usize);
            for i in at as usize..at as usize + take {
                out.extend_from_slice(src.rec(s, i));
            }
            at += take as u32;
            need -= take;
            if at == e {
                ri += 1;
                at = src.ranges.get(ri).map_or(0, |r| r.1);
            }
        }
        end(out, a);
        left -= k;
    }
}

/// `t.ceil().max(0.0) as usize` without the libm call (x86-64 baseline has no SSE4.1 round).
#[inline]
fn ceil_cell(t: f32) -> usize {
    if t > 0.0 {
        let i = t as usize;
        i + ((i as f32) < t) as usize
    } else {
        0
    }
}

/// `t.floor().max(0.0) as usize` without the libm call: truncation is floor for t >= 0, and the
/// cast saturates negatives (and NaN) to 0.
#[inline]
fn floor_cell(t: f32) -> usize {
    t as usize
}

/// Add [a, b) of a record source to the viewer's ranges, minus its own record
/// at `skip` (the viewer never gets itself), merging with the previous range.
#[inline]
fn push_range(r: &mut Vec<Range>, src: u8, a: u32, b: u32, skip: u32) {
    if a >= b {
        return;
    }
    if skip >= a && skip < b {
        push_range(r, src, a, skip, u32::MAX);
        push_range(r, src, skip + 1, b, u32::MAX);
        return;
    }
    if let Some(l) = r.last_mut() {
        if l.0 == src && l.2 == a {
            l.2 = b;
            return;
        }
    }
    r.push((src, a, b));
}

fn build_view(v: usize, view: &mut View, c: &FanCtx, tl: &mut Tl) {
    if c.force[v] != 0 || is_refresh(c.tick, c.ids[v]) {
        let t = prof_start();
        refresh_members(v, view, c, tl);
        prof_add(P_REFRESH, t);
    }
    let t = prof_start();
    emit_state(v, c, tl);
    if t.is_some() {
        let n: u32 = tl.ranges.iter().map(|r| r.2 - r.1).sum();
        prof_add(if n > 100 { 7 } else { P_EMIT }, t);
    }
    // TICK_END as the last frame
    let te = &mut view.unrel;
    let a = begin(te, S_TICK_END);
    te.u32(c.tick).u32(c.move_seq[v]).f32(c.xs[v]).f32(c.ys[v]).u8(c.states[v]).u8(c.layers[v]);
    end(te, a);
}

/// INFO for everyone newly within MEMBER_ENTER, LEAVE for everyone who fell
/// out past MEMBER_KEEP, so that every record emitted over the next 4 ticks is
/// for a player this viewer has an INFO for. Membership is a bit per slot.
fn refresh_members(v: usize, view: &mut View, c: &FanCtx, tl: &mut Tl) {
    let n = c.alive.len();
    let words = n.div_ceil(64);
    if view.known.len() < words {
        view.known.resize(words, 0);
    }
    tl.seen.clear();
    tl.seen.resize(words, 0);
    tl.enters.clear();
    let (vx, vy) = (c.xs[v], c.ys[v]);
    let last = view.last_refresh;
    let known = &view.known;
    let seen = &mut tl.seen;
    const R: f32 = MEMBER_KEEP;
    let g = c.grid;
    let (cxv, cyv) = cell_xy(vx, vy);
    let shared = g.share_of[cyv * GRID + cxv];
    if shared != u32::MAX && g.set_words == words {
        // everyone certainly within MEMBER_ENTER: one precomputed set for the whole cell
        let set = &g.sets[shared as usize * words..][..words];
        seen.copy_from_slice(set);
        let (vw, vbit) = (v >> 6, 1u64 << (v & 63));
        seen[vw] &= !vbit;
        for w in 0..words {
            let mut e = seen[w] & !known[w];
            while e != 0 {
                tl.enters.push(((w << 6) | e.trailing_zeros() as usize) as u32);
                e &= e - 1;
            }
        }
        // a slot reused since the last refresh is a new player: INFO again
        for &q in &g.reborn {
            let q = q as usize;
            let (w, bit) = (q >> 6, 1u64 << (q & 63));
            if seen[w] & known[w] & bit != 0 && c.born[q] > last {
                tl.enters.push(q as u32);
            }
        }
    }
    let inner_done = shared != u32::MAX && g.set_words == words;
    let (_, y0) = cell_xy(0.0, (vy - R).max(0.0));
    let (_, y1) = cell_xy(0.0, (vy + R).max(0.0));
    for gy in y0..=y1 {
        // nearest vertical distance from the viewer to this row of cells
        let (top, bot) = (gy as f32 * CELL, (gy + 1) as f32 * CELL);
        let dy = if vy < top { top - vy } else if vy > bot { vy - bot } else { 0.0 };
        if dy > R {
            continue;
        }
        let w = (R * R - dy * dy).sqrt() + 0.01;
        let (x0, _) = cell_xy((vx - w).max(0.0), 0.0);
        let (x1, _) = cell_xy((vx + w).max(0.0), 0.0);
        let row = gy * GRID;
        // cells entirely within MEMBER_ENTER of the viewer's whole cell: no distance test
        let h = g.hw[gy.abs_diff(cyv).min(15)] as i32;
        let (ia, ib) = if h >= 0 {
            (((cxv as i32 - h).max(x0 as i32)) as usize, ((cxv as i32 + h).min(x1 as i32)) as usize)
        } else {
            (x1 + 1, x1) // empty
        };
        let st = |cx: usize| g.start[row + cx] as usize;
        let (lo_a, lo_b) = (st(x0), st(ia.min(x1 + 1)));
        let (hi_a, hi_b) = (st((ib + 1).min(x1 + 1)), st(x1 + 1));
        let (mid_a, mid_b) = if ia <= ib { (st(ia), st(ib + 1)) } else { (0, 0) };
        let gv = g.gpos[v] as usize;
        let edge = |a: usize, b: usize, seen: &mut Vec<u64>, enters: &mut Vec<u32>, near: &mut Vec<u32>| {
            // SIMD prefilter to the records within MEMBER_KEEP (same float test), skipping v
            near.clear();
            select_within(&g.gx, &g.gy, None, R * R, a, b, vx, vy, gv, 0, near);
            for &k in near.iter() {
                let k = k as usize;
                let (dx, dy) = (g.gx[k] - vx, g.gy[k] - vy);
                let d2 = dx * dx + dy * dy;
                let q = g.items[k] as usize;
                let (w, bit) = (q >> 6, 1u64 << (q & 63));
                if known[w] & bit != 0 && c.born[q] <= last {
                    seen[w] |= bit; // still tracked
                } else if d2 <= MEMBER_ENTER * MEMBER_ENTER {
                    seen[w] |= bit;
                    enters.push(q as u32);
                }
            }
        };
        if ia > ib {
            edge(st(x0), st(x1 + 1), seen, &mut tl.enters, &mut tl.near);
            continue;
        }
        edge(lo_a, lo_b, seen, &mut tl.enters, &mut tl.near);
        edge(hi_a, hi_b, seen, &mut tl.enters, &mut tl.near);
        if !inner_done {
            for k in mid_a..mid_b {
                let q = g.items[k] as usize;
                if q == v {
                    continue;
                }
                let (w, bit) = (q >> 6, 1u64 << (q & 63));
                if known[w] & bit == 0 || c.born[q] > last {
                    tl.enters.push(q as u32);
                }
                seen[w] |= bit;
            }
        }
    }
    if prof_on() {
        PROF[4].fetch_add(tl.enters.len() as u64, Ordering::Relaxed);
    }
    let out = &mut view.out;
    for &q in &tl.enters {
        let q = q as usize;
        let a = begin(out, S_INFO);
        out.u32(c.ids[q]).str(&c.names[q]);
        end(out, a);
    }
    // leaves: tracked before, not now. A slot whose player left or was
    // replaced since was announced when it left (the broadcast LEAVE).
    let tick = c.tick;
    let mut leaves_at = usize::MAX;
    let mut nleave = 0usize;
    for w in 0..words {
        let mut gone = view.known[w] & !tl.seen[w];
        while gone != 0 {
            let q = (w << 6) | gone.trailing_zeros() as usize;
            gone &= gone - 1;
            if !c.alive[q] || c.born[q] > last {
                continue;
            }
            if leaves_at == usize::MAX || nleave == if c.udp { LEAVE_UDP_IDS } else { LEAVE_MAX_IDS } {
                if leaves_at != usize::MAX {
                    patch_count(out, leaves_at, nleave);
                    end(out, leaves_at);
                }
                leaves_at = begin(out, S_LEAVE);
                out.u32(tick).u16(0);
                nleave = 0;
            }
            out.u32(c.ids[q]);
            nleave += 1;
        }
    }
    if leaves_at != usize::MAX {
        patch_count(out, leaves_at, nleave);
        end(out, leaves_at);
    }
    view.last_refresh = tick;
    std::mem::swap(&mut view.known, &mut tl.seen);
}

/// Appends to `sel` the indices k in [a, b) (each OR'd with `tag`) whose point (gx[k], gy[k]) is within
/// sqrt(limit) of (vx, vy), `limit` being `thr[k]` or the constant `lim`; index `skip` is
/// never selected. Same float operations as the scalar test (dx*dx + dy*dy <= limit), so the
/// result is identical; four points per step with SSE2 (x86-64 baseline), branch-free writes.
#[inline]
#[allow(clippy::too_many_arguments)]
fn select_within(gx: &[f32], gy: &[f32], thr: Option<&[f32]>, lim: f32, a: usize, b: usize, vx: f32, vy: f32, skip: usize, tag: u32, sel: &mut Vec<u32>) {
    if a >= b {
        return;
    }
    assert!(b <= gx.len() && b <= gy.len() && thr.is_none_or(|t| b <= t.len()));
    sel.reserve(b - a + 4);
    let mut len = sel.len();
    let out = sel.as_mut_ptr();
    let mut k = a;
    #[cfg(target_arch = "x86_64")]
    // SAFETY: SSE2 is part of the x86-64 baseline; every load stays below `b` (<= the slice
    // lengths asserted above) and every store below `len + 4 <= reserved capacity`.
    unsafe {
        use std::arch::x86_64::*;
        let (px, py, pl) = (_mm_set1_ps(vx), _mm_set1_ps(vy), _mm_set1_ps(lim));
        while k + 4 <= b {
            let dx = _mm_sub_ps(_mm_loadu_ps(gx.as_ptr().add(k)), px);
            let dy = _mm_sub_ps(_mm_loadu_ps(gy.as_ptr().add(k)), py);
            let d2 = _mm_add_ps(_mm_mul_ps(dx, dx), _mm_mul_ps(dy, dy));
            let l = match thr {
                Some(t) => _mm_loadu_ps(t.as_ptr().add(k)),
                None => pl,
            };
            let mut m = _mm_movemask_ps(_mm_cmple_ps(d2, l)) as u32;
            if skip.wrapping_sub(k) < 4 {
                m &= !(1u32 << (skip - k));
            }
            // branch-free: write all four, advance by the set bits
            *out.add(len) = (k as u32) | tag;
            len += (m & 1) as usize;
            *out.add(len) = (k as u32 + 1) | tag;
            len += ((m >> 1) & 1) as usize;
            *out.add(len) = (k as u32 + 2) | tag;
            len += ((m >> 2) & 1) as usize;
            *out.add(len) = (k as u32 + 3) | tag;
            len += ((m >> 3) & 1) as usize;
            k += 4;
        }
    }
    while k < b {
        let (dx, dy) = (gx[k] - vx, gy[k] - vy);
        let l = match thr {
            Some(t) => t[k],
            None => lim,
        };
        // SAFETY: capacity for (b - a) + 4 more entries was reserved above
        unsafe { *out.add(len) = k as u32 | tag };
        len += ((dx * dx + dy * dy <= l) & (k != skip)) as usize;
        k += 1;
    }
    // SAFETY: len <= the capacity reserved above, and entries below len were written
    unsafe { sel.set_len(len) };
}

/// Work out which records this viewer gets this tick, as ranges of the shared
/// blocks. Cells entirely inside the circles are taken whole; only cells that
/// straddle an edge are filtered record by record into `tl.scratch`.
fn emit_state(v: usize, c: &FanCtx, tl: &mut Tl) {
    tl.ranges.clear();
    tl.scratch.clear();
    let g = c.grid;
    let (vx, vy) = (c.xs[v], c.ys[v]);
    let gp = g.gpos[v];
    let gd = if is_due(c.tick, c.ids[v]) { g.dpre[gp as usize] } else { u32::MAX };
    let (_, y0) = cell_xy(0.0, (vy - SKIP_R).max(0.0));
    let (_, y1) = cell_xy(0.0, (vy + SKIP_R).max(0.0));
    let (ranges, scratch) = (&mut tl.ranges, &mut tl.scratch);
    // due records da..db (indices into dblk), filtered to FAR_SEND
    let filter_due = |scratch: &mut Vec<u32>, da: u32, db: u32| {
        select_within(&g.dgx, &g.dgy, None, FAR_SEND * FAR_SEND, da as usize, db as usize, vx, vy, gd as usize, DUE_TAG, scratch);
    };
    let (bx0, _) = cell_xy((vx - SKIP_R).max(0.0), 0.0);
    let (bx1, _) = cell_xy((vx + SKIP_R).max(0.0), 0.0);
    for gy in y0..=y1 {
        // most rows near a sparse viewer hold nobody: two lookups and on
        if g.start[gy * GRID + bx0] == g.start[gy * GRID + bx1 + 1] {
            continue;
        }
        let (top, bot) = (gy as f32 * CELL, (gy + 1) as f32 * CELL);
        let dyn_ = if vy < top { top - vy } else if vy > bot { vy - bot } else { 0.0 };
        if dyn_ > SKIP_R {
            continue;
        }
        let dyf = (vy - top).abs().max((bot - vy).abs());
        let w = (SKIP_R * SKIP_R - dyn_ * dyn_).sqrt();
        let (cx0, _) = cell_xy((vx - w).max(0.0), 0.0);
        let (cx1, _) = cell_xy((vx + w).max(0.0), 0.0);
        let row = gy * GRID;
        let st = |cx: usize| g.start[row + cx] as usize;
        if dyn_ >= NEAR_SEND {
            // beyond the near circle: only the due phase, whole cells in the middle
            let (mut ia, mut ib) = (cx1 + 1, cx1 + 1);
            if dyf <= WHOLE_R {
                let w2 = (WHOLE_R * WHOLE_R - dyf * dyf).sqrt();
                let lo = ceil_cell((vx - w2) / CELL).max(cx0);
                let hi = floor_cell((vx + w2) / CELL).min(GRID).min(cx1 + 1);
                if lo < hi {
                    (ia, ib) = (lo, hi);
                }
            }
            if ia >= ib {
                filter_due(scratch, g.dpre[st(cx0)], g.dpre[st(cx1 + 1)]);
            } else {
                filter_due(scratch, g.dpre[st(cx0)], g.dpre[st(ia)]);
                push_range(ranges, SRC_DUE, g.dpre[st(ia)], g.dpre[st(ib)], gd);
                filter_due(scratch, g.dpre[st(ib)], g.dpre[st(cx1 + 1)]);
            }
            continue;
        }
        // a row that touches the near circle: only the cells overlapping [vx - NEAR, vx + NEAR]
        // can hold near records, so only they are classified one by one; the cells left and right
        // of them hold due records only and go as runs, like the far rows (filtered at the ends,
        // whole in the middle). Same cells, same order, same classification as cell by cell.
        let nl = (((vx - NEAR_SEND).max(0.0) / CELL) as usize).clamp(cx0, cx1 + 1);
        let nr = (((vx + NEAR_SEND).max(0.0) / CELL) as usize + 1).clamp(nl, cx1 + 1);
        let (lo, hi) = if dyf <= WHOLE_R {
            let w2 = (WHOLE_R * WHOLE_R - dyf * dyf).sqrt();
            (ceil_cell((vx - w2) / CELL), floor_cell((vx + w2) / CELL).min(GRID))
        } else {
            (usize::MAX, 0)
        };
        let wl = lo.clamp(cx0, nl);
        let wr = hi.clamp(nr, cx1 + 1);
        filter_due(scratch, g.dpre[st(cx0)], g.dpre[st(wl)]);
        push_range(ranges, SRC_DUE, g.dpre[st(wl)], g.dpre[st(nl)], gd);
        for cx in nl..nr {
            let left = cx as f32 * CELL;
            let right = left + CELL;
            let dxn = if vx < left { left - vx } else if vx > right { vx - right } else { 0.0 };
            let dxf = (vx - left).abs().max((right - vx).abs());
            let n2 = dxn * dxn + dyn_ * dyn_;
            let f2 = dxf * dxf + dyf * dyf;
            if n2 > SKIP_R * SKIP_R {
                continue;
            }
            let (a, b) = (st(cx) as u32, st(cx + 1) as u32);
            if a == b {
                continue;
            }
            if f2 <= NEAR_SEND * NEAR_SEND {
                push_range(ranges, SRC_BLK, a, b, gp);
            } else if n2 >= NEAR_SEND * NEAR_SEND {
                let (da, db) = (g.dpre[a as usize], g.dpre[b as usize]);
                if f2 <= WHOLE_R * WHOLE_R {
                    push_range(ranges, SRC_DUE, da, db, gd);
                } else {
                    filter_due(scratch, da, db);
                }
            } else {
                select_within(&g.gx, &g.gy, Some(&g.thr), 0.0, a as usize, b as usize, vx, vy, gp as usize, 0, scratch);
            }
        }
        push_range(ranges, SRC_DUE, g.dpre[st(nr)], g.dpre[st(wr)], gd);
        filter_due(scratch, g.dpre[st(wr)], g.dpre[st(cx1 + 1)]);
    }
    if !scratch.is_empty() {
        ranges.push((SRC_SCRATCH, 0, scratch.len() as u32));
    }
    if prof_on() {
        let n: u64 = ranges.iter().map(|r| (r.2 - r.1) as u64).sum();
        PROF[5].fetch_add(n, Ordering::Relaxed);
        PROF[6].fetch_add(scratch.len() as u64, Ordering::Relaxed);
    }
}

/// LEAVE count sits after the u16 len, u8 op and u32 tick.
fn patch_count(out: &mut [u8], at: usize, n: usize) {
    out[at + 7..at + 9].copy_from_slice(&(n as u16).to_le_bytes());
}


fn clean_name(name: &str, id: u32) -> String {
    names::clean(name, id)
}

fn now_nanos() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0)
}

// ------------------------------------------------------------ tick loop

/// "p50 a p95 b p99 c max d" of a whole-ms histogram (the last bucket holds 255 ms and over).
fn pctl(h: &[u32; 256]) -> String {
    let n: u64 = h.iter().map(|&c| c as u64).sum();
    if n == 0 {
        return "-".into();
    }
    let at = |q: f64| {
        let want = ((n as f64 * q).ceil() as u64).max(1);
        let mut acc = 0u64;
        for (i, &c) in h.iter().enumerate() {
            acc += c as u64;
            if acc >= want {
                return i;
            }
        }
        255
    };
    let max = h.iter().rposition(|&c| c > 0).unwrap_or(0);
    format!("p50 {} p95 {} p99 {} max {}{}", at(0.5), at(0.95), at(0.99), max, if max == 255 { "+" } else { "" })
}

#[derive(Default)]
struct Prof {
    ticks: u64,
    sim: Duration,
    grid: Duration,
    fan: Duration,
    worst: Duration,
    late: u64,
    bytes: u64,
}

pub fn run(mut w: World, ios: Vec<Arc<IoHandle>>, stats: Arc<NetStats>) {
    let mut scratch = Vec::new();
    let start = Instant::now();
    let mut next = start;
    let mut prof = Prof::default();
    let mut last_report = Instant::now();
    // per-report histograms in whole ms (official-run telemetry, 2026-12-16): the tick's work, and how late the tick
    // thread woke against its schedule (a scheduler or host stall rather than slow work)
    let mut work_ms = [0u32; 256];
    let mut wake_ms = [0u32; 256];
    loop {
        let t0 = Instant::now();
        wake_ms[(t0.saturating_duration_since(next).as_millis() as usize).min(255)] += 1;
        // behind schedule: hold some viewers' tick messages back to ride with the next ones (udp::set_shed)
        if w.udp {
            let lag_ms = t0.saturating_duration_since(next).as_secs_f64() * 1e3;
            crate::udp::set_shed(((lag_ms - SHED_FROM_MS).max(0.0) * SHED_PER_MS) as u32);
        }
        w.drain(&ios, &mut scratch);
        w.ai_step();
        w.sweep_pending();
        w.simulate();
        let t1 = Instant::now();
        w.encode_and_grid();
        let t2 = Instant::now();
        let bytes = w.fanout(&stats);
        for io in &ios {
            io.tick_flush();
        }
        w.end_tick();
        let t3 = Instant::now();

        prof.ticks += 1;
        work_ms[((t3 - t0).as_millis() as usize).min(255)] += 1;
        prof.sim += t1 - t0;
        prof.grid += t2 - t1;
        prof.fan += t3 - t2;
        prof.worst = prof.worst.max(t3 - t0);
        prof.bytes += bytes;

        if last_report.elapsed() >= Duration::from_secs(5) {
            // SONAR_EXIT_AFTER_SECS=N: exit cleanly after N s (a PGO-instrumented build writes its profile at exit)
            static EXIT_AFTER: std::sync::OnceLock<Option<u64>> = std::sync::OnceLock::new();
            if let Some(s) = *EXIT_AFTER.get_or_init(|| std::env::var("SONAR_EXIT_AFTER_SECS").ok().and_then(|v| v.parse().ok())) {
                if start.elapsed() >= Duration::from_secs(s) {
                    std::process::exit(0);
                }
            }
            let n = prof.ticks.max(1) as u32;
            let secs = last_report.elapsed().as_secs_f64();
            eprintln!(
                "tick {} | online {} | avg sim {:.2}ms grid {:.2}ms fanout {:.2}ms | worst {:.2}ms | late {} | out {:.1} MB/s ({} B/player/s) | conns +{} -{} slow-kicks {} udp-tx-drops {}",
                w.tick,
                w.online,
                (prof.sim / n).as_secs_f64() * 1e3,
                (prof.grid / n).as_secs_f64() * 1e3,
                (prof.fan / n).as_secs_f64() * 1e3,
                prof.worst.as_secs_f64() * 1e3,
                prof.late,
                prof.bytes as f64 / secs / 1e6,
                if w.online > 0 { (prof.bytes as f64 / secs / w.online as f64) as u64 } else { 0 },
                stats.accepted.load(Ordering::Relaxed),
                stats.closed.load(Ordering::Relaxed),
                stats.slow_kicks.load(Ordering::Relaxed),
                stats.tx_drops.load(Ordering::Relaxed),
            );
            eprintln!("  ticks ms: work {} | wake late {}", pctl(&work_ms), pctl(&wake_ms));
            work_ms.fill(0);
            wake_ms.fill(0);
            let st = &w.sg.stat;
            eprintln!("  game: pings {} fires {} hits {} kills {} rejects {} deliveries-dropped {} | bullets live {}", st[0], st[1], st[2], st[3], st[5], st[4], w.sg.bl.len());
            if w.udp {
                eprintln!("{}", crate::udp::egress_report(n as u64));
            }
            if w.udp {
                let (s, a) = ios.iter().fold((0u64, 0u64), |(s, a), io| (s + io.sync_msgs.swap(0, Ordering::Relaxed), a + io.all_msgs.swap(0, Ordering::Relaxed)));
                eprintln!("  inputs: {a} client messages, {s} ({:.1}%) were picked up by the tick-start sweep", 100.0 * s as f64 / a.max(1) as f64);
            }
            if prof_on() {
                let (hx, hy) = (w.hotspot.x as f32, w.hotspot.y as f32);
                let (mut in200, mut in300) = (0, 0);
                for i in 0..w.alive.len() {
                    if w.alive[i] {
                        let d2 = (w.xs[i] - hx).powi(2) + (w.ys[i] - hy).powi(2);
                        in200 += (d2 <= 200.0 * 200.0) as u32;
                        in300 += (d2 <= 300.0 * 300.0) as u32;
                    }
                }
                eprintln!("  crowd: {in200} within 200 of the hotspot, {in300} within 300");
                let p = |i: usize| PROF[i].swap(0, Ordering::Relaxed) as f64 / 1e6 / n as f64;
                let c = |i: usize| PROF[i].swap(0, Ordering::Relaxed) as f64 / n as f64;
                eprintln!("  {}", tail_report());
                eprintln!("  per tick: INFO frames {:.0} STATE records {:.0} (scratch-filtered {:.0}) | cpu-ms/tick: refresh {:.1} emit(<=100 recs) {:.1} emit(crowd) {:.1} send_tick(incl sendmmsg) {:.1} sendmmsg {:.1}", c(4), c(5), c(6), p(P_REFRESH), p(P_EMIT), p(7), p(P_SEND_TICK), p(P_SENDMMSG));
            }
            prof = Prof::default();
            last_report = Instant::now();
        }

        next += TICK;
        let now = Instant::now();
        if next > now {
            std::thread::sleep(next - now);
        } else {
            prof.late += 1;
            if now - next > Duration::from_secs(1) {
                next = now; // hopelessly behind: stop trying to catch up
            }
        }
    }
}

/// `name~L<n>` (n 1..=30) -> (`name`, n); anything else -> (name, 0).
fn split_debug_level(name: &str) -> (&str, u8) {
    if let Some((base, n)) = name.rsplit_once("~L") {
        if let Ok(n) = n.parse::<u8>() {
            if (1..=30).contains(&n) {
                return (base, n);
            }
        }
    }
    (name, 0)
}
