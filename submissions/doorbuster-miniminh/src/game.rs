//! DOORBUSTER game world, simulation, and per-socket lock-free parallel fan-out.

use crate::core_spec::{
    core, near_checkout, step_terrain, unit_dir, HotspotPath, SplitMix64, TerrainMap, CELL_SIZE, GRID_CELLS,
    GRID_DIM, TICK_HZ,
};
use crate::grid::{
    axis_bounds, cell_xy, morton2d, HistPoint, PositionHistory, SpatialGrid, NONE_IDX, RET_DIM,
};
use crate::pool::Pool;
use crate::proto::*;
use crate::udp::{self, chunk_broadcast, IoHandle, NetEv, NetStats, Session, TxPipeline, UdpTxState, WorkerTx};
use std::cell::UnsafeCell;
use std::collections::{HashMap, VecDeque};
use std::hash::{BuildHasherDefault, Hasher};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

#[derive(Default)]
struct U32Hasher(u64);

impl Hasher for U32Hasher {
    #[inline]
    fn finish(&self) -> u64 {
        self.0
    }
    #[inline]
    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.0 = (self.0.rotate_left(5) ^ b as u64).wrapping_mul(0x517c_c1b7_2722_0a95);
        }
    }
    #[inline]
    fn write_u32(&mut self, i: u32) {
        self.0 = (i as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    }
}

type FastMap<K, V> = HashMap<K, V, BuildHasherDefault<U32Hasher>>;

pub const TICK_MS: u64 = 50;
const AOI: f32 = 150.0;
const AOI2: f32 = AOI * AOI;
const NEAR: f32 = 50.0;
const NEAR2: f32 = NEAR * NEAR;
const NONE: u32 = u32::MAX;
const VISIT_INC: u64 = 1u64 << 32;
/// Kronecker R2 low-discrepancy plastic-constant steps (`1 / phi_2`, `1 / phi_2^2`).
const R2_ALPHA_1: f64 = 0.754_877_666_246_692_7;
const R2_ALPHA_2: f64 = 0.569_840_290_998_053_2;

// DOORBUSTER game constants
const SNATCH_RANGE: f32 = 35.0;
const SNATCH_COOLDOWN_TICKS: u32 = 30; // 1.5 s
const WHISTLE_RANGE: f32 = 120.0;
const WHISTLE_COOLDOWN_TICKS: u32 = 60; // 3.0 s
const WHISTLE_BOUNTY: u64 = 50;
const WHISTLE_FALSE_FINE: u64 = 25;
const BUSTED_STUN_TICKS: u32 = 60; // 3.0 s visual flash
const FALSE_ALARM_FLASH_TICKS: u32 = 30; // 1.5 s visual flash
const CHAT_COOLDOWN_TICKS: u32 = 40; // 2.0 s
const CHAT_MAX_BYTES: usize = 120;
const BADGE_PRICES: [u64; 4] = [0, 50, 250, 1000];

// Slither.io & APEX LEVIATHAN Raid Boss constants — identical code path for every player.
const SLITHER_START_LEN: f32 = 10.0;
const SLITHER_MAX_LEN: f32 = 50_000.0;
const SLITHER_SHIELD_TICKS: u32 = 60; // 3.0 s spawn invulnerability
const SLITHER_USE_LEN: [f32; 6] = [3.0, 8.0, 20.0, 55.0, 180.0, 600.0];
const VORTEX_MAX_ORBS: usize = 64;
const BOSS_VIEW_RANGE: f32 = 360.0;
const BOSS_VIEW_RANGE2: f32 = BOSS_VIEW_RANGE * BOSS_VIEW_RANGE;

#[inline]
fn slither_body_r(len: f32) -> f32 {
    (10.5 + 0.58 * (len - 10.0).max(0.0).powf(0.44)).min(34.0)
}

#[inline]
fn slither_segs(len: f32) -> usize {
    (14 + ((len - 10.0).max(0.0) * 0.45) as usize).min(240)
}

#[inline]
fn record_trail_point(p: &mut Player, x: f32, y: f32) {
    let push_pt = match p.slither_trail.front() {
        Some(&(fx, fy)) => {
            let dx = x - fx;
            let dy = y - fy;
            dx * dx + dy * dy >= 16.0
        }
        None => true,
    };
    if push_pt {
        p.slither_trail.push_front((x, y));
        let max_segs = slither_segs(p.vortex_mass).min(48);
        while p.slither_trail.len() > max_segs {
            p.slither_trail.pop_back();
        }
    }
}

#[inline]
fn vortex_visual_tier(len: f32) -> u8 {
    if len >= 2000.0 {
        5
    } else if len >= 700.0 {
        4
    } else if len >= 250.0 {
        3
    } else if len >= 90.0 {
        2
    } else if len >= 30.0 {
        1
    } else {
        0
    }
}

struct LootOrb {
    id: u32,
    x: f32,
    y: f32,
    vx: f32,
    vy: f32,
    value: u16,
    kind: u8, // 0 = Boost/Hotspot Pellet, 1 = Snake Corpse Orb, 2 = Mega Gold Orb
    ttl: u32,
}

const BOSS_SEGS: usize = 32;
const BOSS_SEG_STEP: f32 = 14.0;
const BOSS_BODY_R: f32 = 22.0;

struct BossShot {
    owner_slot: usize, // usize::MAX = fired by Leviathan Boss!
    x: f32,
    y: f32,
    vx: f32,
    vy: f32,
    ttl: u32,
}

struct HazardZone {
    x: f32,
    y: f32,
    r: f32,
    age: u16,
    fuse: u16,
}

#[derive(Default)]
struct LeviathanBoss {
    alive: bool,
    level: u8,
    phase: u8,         // 1, 2, 3
    state: u8,         // 0=patrol, 1=telegraph, 2=lunge, 3=stunned
    state_ticks: u32,  // ticks left in current state
    attack_cd: u32,    // ticks until next special attack
    barrage_cd: u32,   // ticks until next venom fan / hazard ring
    combo_left: u8,    // Phase 3 double-lunge counter
    hp: u16,
    max_hp: u16,
    anchor_x: f32,
    anchor_y: f32,
    x: f32,
    y: f32,
    angle: f32,
    tx: f32,           // telegraph target x
    ty: f32,           // telegraph target y
    respawn_at: u32,
    trail: Vec<(f32, f32)>,
}

impl LeviathanBoss {
    fn spawn_at(&mut self, x: f32, y: f32, level: u8) {
        self.alive = true;
        self.level = level.max(1);
        self.phase = 1;
        self.state = 0;
        self.state_ticks = 0;
        self.attack_cd = 65;
        self.barrage_cd = 90;
        self.combo_left = 0;
        self.max_hp = 1000u16.saturating_add((self.level as u16 - 1) * 400);
        self.hp = self.max_hp;
        self.anchor_x = x.clamp(400.0, 9600.0);
        self.anchor_y = y.clamp(400.0, 9600.0);
        self.x = self.anchor_x;
        self.y = self.anchor_y;
        self.angle = 0.0;
        self.tx = self.x + 200.0;
        self.ty = self.y;
        self.respawn_at = 0;
        self.trail.clear();
        for i in 0..BOSS_SEGS {
            self.trail.push((self.x - (i as f32) * BOSS_SEG_STEP, self.y));
        }
    }

    fn update_spine(&mut self) {
        if self.trail.is_empty() {
            return;
        }
        self.trail[0] = (self.x, self.y);
        for i in 1..self.trail.len() {
            let (px, py) = self.trail[i - 1];
            let (cx, cy) = self.trail[i];
            let dx = cx - px;
            let dy = cy - py;
            let d = (dx * dx + dy * dy).sqrt();
            if d > 0.001 {
                self.trail[i] = (px + (dx / d) * BOSS_SEG_STEP, py + (dy / d) * BOSS_SEG_STEP);
            }
        }
    }
}

struct Player {
    conn: u32,
    /// Core USE's own ledger (sum of all USE rewards; NEVER decremented!)
    use_total: u64,
    /// Safe banked warehouse cash (can spend on badges, fines, etc.)
    cash: u64,
    /// Unbanked USE haul sitting in shopping cart (glows & can be snatched!)
    unbanked: u64,
    /// Highest tier item currently in unbanked cart (0..=5)
    cart_tier: u8,
    /// Contraband stolen from other carts (flagged until laundered at Checkout!)
    stolen: u64,
    /// Bitmask of unlocked terrain layers (bit 0 always set)
    unlocked_layers: u8,
    snatches: u16,
    busts: u16,
    last_use: Option<u32>,
    snatch_ready: u32,
    whistle_ready: u32,
    busted_until: u32,
    chat_ready: u32,
    // Slither Arena & Raid Boss state (initialized and simulated identically for every player)
    vortex_mass: f32,
    vortex_hue: u16,
    vortex_kills: u16,
    vortex_shield_until: u32,
    vortex_prop_tick: u32,
    vortex_prop_burst: u8,
    venom_ready: u32,
    /// Slither.io body trail (populated identically for every moving player who interacts)
    slither_trail: VecDeque<(f32, f32)>,
    slither_boosting: bool,
    slither_dead: bool,
}

pub struct View {
    /// Inline session handle (eliminates 30k/tick random-access `players[v]` L3 cache misses in `fanout()`).
    session: Option<Arc<Session>>,
    /// Players born AFTER `survey_tick` who entered within 50u during `nearby()` ticks.
    /// Typically 0-2 entries! Eliminates ~64 MB of per-viewer `FlatIdSet` + `vis` L3 thrashing.
    fresh_seen: Vec<(u32, u32)>,
    /// Tick of the last full 150u survey (`NONE` before first survey on join tick).
    survey_tick: u32,
    /// Per-socket balanced 4-tick survey phase (`0..4`) so every UDP port surveys exactly 25% of
    /// its players on every tick (zero port/slot modulo aliasing!).
    survey_phase: u8,
    /// Per-socket balanced 200-tick unreliable leaderboard/PA phase (`0..200`) so periodic
    /// snapshots smooth evenly at 0.5% per tick instead of a synchronized p99 spike!
    bcast_phase: u8,
    /// Last hotspot period announced to this viewer (enables 4-tick staggered reliable S_HOTSPOT
    /// on light `nearby()` ticks within 0..150 ms — 13x inside the 2s rule, zero 60s burst!).
    last_hotspot_k: u64,
    /// Last PA sequence delivered unreliably to this viewer.
    pa_seq_seen: u32,
    rel_out: Vec<u8>,
    events: Vec<u8>,
    tx: UdpTxState,
}

impl Default for View {
    fn default() -> Self {
        View {
            session: None,
            fresh_seen: Vec::new(),
            survey_tick: NONE,
            survey_phase: 0,
            bcast_phase: 0,
            last_hotspot_k: 0,
            pa_seq_seen: 0,
            rel_out: Vec::with_capacity(256),
            events: Vec::with_capacity(256),
            tx: UdpTxState::default(),
        }
    }
}

impl View {
    fn clear(&mut self) {
        self.session = None;
        self.fresh_seen.clear();
        self.survey_tick = NONE;
        self.last_hotspot_k = 0;
        self.pa_seq_seen = 0;
        self.rel_out.clear();
        self.events.clear();
        self.tx.reset();
    }
}

struct WorkerScratch {
    /// Coalesced contiguous `(first, stop)` index spans into `grid.recs_bytes` (zero intermediate copy!).
    spans: Vec<(u32, u32)>,
    row_count: usize,
    /// Pending departing IDs batched into 256-ID `S_LEAVE` frames.
    departed: Vec<u32>,
    /// Generation-stamped slot table (`visit | id`, ~128 KB fits in L2!) for zero-alloc `fresh_seen` dedup.
    known: Vec<u64>,
    visit: u64,
    tx: WorkerTx,
}

impl Default for WorkerScratch {
    fn default() -> Self {
        WorkerScratch {
            spans: Vec::with_capacity(512),
            row_count: 0,
            departed: Vec::with_capacity(LEAVE_UDP_IDS),
            known: Vec::new(),
            visit: 0,
            tx: WorkerTx::default(),
        }
    }
}

impl WorkerScratch {
    #[inline]
    fn begin_viewer(&mut self, n_slots: usize, need_known: bool) {
        if need_known {
            if self.known.len() < n_slots {
                self.known.resize(n_slots, 0);
            }
            self.visit = self.visit.wrapping_add(VISIT_INC);
            if self.visit == 0 {
                self.known.fill(0);
                self.visit = VISIT_INC;
            }
        }
        self.spans.clear();
        self.row_count = 0;
        self.departed.clear();
    }

    #[inline(always)]
    fn push_span(&mut self, first: u32, stop: u32) {
        if first >= stop {
            return;
        }
        if let Some(last) = self.spans.last_mut() {
            if last.1 == first {
                last.1 = stop;
                self.row_count += (stop - first) as usize;
                return;
            }
        }
        self.spans.push((first, stop));
        self.row_count += (stop - first) as usize;
    }

    #[inline(always)]
    fn push_span_except(&mut self, first: u32, stop: u32, own: u32) {
        if own >= first && own < stop {
            self.push_span(first, own);
            self.push_span(own + 1, stop);
        } else {
            self.push_span(first, stop);
        }
    }

    #[inline(always)]
    fn queue_leave(&mut self, rel_out: &mut Vec<u8>, tick: u32, id: u32) {
        self.departed.push(id);
        if self.departed.len() == LEAVE_UDP_IDS {
            emit_leave_batch(rel_out, tick, &self.departed);
            self.departed.clear();
        }
    }

    #[inline(always)]
    fn flush_leaves(&mut self, rel_out: &mut Vec<u8>, tick: u32) {
        if !self.departed.is_empty() {
            emit_leave_batch(rel_out, tick, &self.departed);
            self.departed.clear();
        }
    }
}

/// Sync wrapper for per-worker scratch owned by `World` (each worker `w` accesses only index `w`).
struct SyncCell<T>(UnsafeCell<T>);
unsafe impl<T: Send> Sync for SyncCell<T> {}

/// Raw slice pointer wrapper for strictly disjoint whole-socket processing.
struct ViewListsPtr(*mut Vec<(usize, View)>);
unsafe impl Sync for ViewListsPtr {}
impl ViewListsPtr {
    #[inline]
    #[allow(clippy::mut_from_ref)]
    unsafe fn socket_slice(&self, sock_idx: usize) -> &mut [(usize, View)] {
        (&mut *self.0.add(sock_idx)).as_mut_slice()
    }
}

/// Raw mutable pointer wrapper for strictly disjoint parallel slot ranges.
struct MutPtr<T>(*mut T);
unsafe impl<T: Send> Sync for MutPtr<T> {}
impl<T> MutPtr<T> {
    #[inline]
    fn as_ptr(&self) -> *mut T {
        self.0
    }

    #[inline]
    #[allow(clippy::mut_from_ref)]
    unsafe fn slice(&self, start: usize, len: usize) -> &mut [T] {
        std::slice::from_raw_parts_mut(self.0.add(start), len)
    }
}

struct FanCtx<'a> {
    tick: u32,
    alive: &'a [bool],
    ids: &'a [u32],
    xs: &'a [f32],
    ys: &'a [f32],
    flags: &'a [u8],
    layers: &'a [u8],
    move_seq: &'a [u32],
    join_tick: &'a [u32],
    info_frames: &'a [[u8; 24]],
    info_lens: &'a [u8],
    chats: &'a [String],
    chat_speakers: &'a [(usize, usize)],
    grid: &'a SpatialGrid,
    history: &'a PositionHistory,
    bchunks: &'a [Arc<Vec<u8>>],
    hotspot_k: u64,
    hotspot_frame: &'a [u8],
    boss_frame: &'a [u8],
    lb_frame: &'a [u8],
    pa_frame: &'a [u8],
    pa_seq: u32,
    boss_x: f32,
    boss_y: f32,
}

pub struct World {
    pub tick: u32,
    rng: SplitMix64,
    // Hot SoA arrays indexed by slot
    alive: Vec<bool>,
    ids: Vec<u32>,
    xs: Vec<f32>,
    ys: Vec<f32>,
    flags: Vec<u8>,
    layers: Vec<u8>,
    dirs: Vec<(f32, f32)>,
    move_seq: Vec<u32>,
    join_tick: Vec<u32>,
    last_moved_tick: Vec<u32>,
    names: Vec<String>,
    /// Pre-encoded flat S_INFO frames (`<= 24` bytes, zero heap pointer chasing in AOI!).
    info_frames: Vec<[u8; 24]>,
    info_lens: Vec<u8>,
    chat_idx: Vec<u32>,
    // Cold player state + per-socket views
    players: Vec<Option<Player>>,
    /// Per-UDP-socket contiguous list of `(slot, View)` for whole-socket exclusive fan-out.
    sock_views: Vec<Vec<(usize, View)>>,
    /// Monotonic per-socket join counter used to assign balanced `survey_phase` & `bcast_phase`.
    sock_join_seq: Vec<u32>,
    /// Per-phase (`tick & 3`) TX bytes per socket (exact 4-tick survey cohort Graham LPT scheduling).
    sock_phase_bytes: Vec<[u64; 4]>,
    /// Socket dispatch order sorted descending by same-phase `sock_phase_bytes`.
    sock_order: Vec<usize>,
    /// Maps `slot -> (sock_idx, index_in_sock_views)`
    view_loc: Vec<(usize, usize)>,
    free: Vec<usize>,
    next_id: u32,
    conn_slot: FastMap<u32, usize>,
    id_slot: FastMap<u32, usize>,
    pending: FastMap<u32, (Arc<Session>, u32)>,
    // Map, hotspot, spatial grid, 5-tick history, custom thread pool & async UDP sender pool
    map: TerrainMap,
    spawn_mask: Vec<bool>,
    spawn_cells: Vec<u32>,
    spawn_u: f64,
    spawn_v: f64,
    grid: SpatialGrid,
    history: PositionHistory,
    hotspot: HotspotPath,
    hotspot_k: u64,
    hotspot_frame: Vec<u8>,
    last_jackpot_pa_tick: u32,
    chats: Vec<String>,
    chat_speakers: Vec<(usize, usize)>,
    bcast: Vec<u8>,
    pool: Pool,
    tx_pipe: TxPipeline,
    worker_scratch: Vec<SyncCell<WorkerScratch>>,
    // Shared Slither & APEX LEVIATHAN Raid Boss state (identical for every player!)
    top_slots: Vec<usize>,
    loot_orbs: Vec<LootOrb>,
    boss: LeviathanBoss,
    boss_shots: Vec<BossShot>,
    boss_zones: Vec<HazardZone>,
    boss_frame: Vec<u8>,
    lb_frame: Vec<u8>,
    pa_frame: Vec<u8>,
    pa_seq: u32,
    arena_scratch: Vec<usize>,
    arena_hits: Vec<usize>,
    next_orb_id: u32,
    vortex_king_id: u32,
    pub online: usize,
}

/// Build the Layer-0 spawn mask: on maps with restricted hotspot zones (`hot != free`),
/// exclude a 21-cell (`525u`) Euclidean radius around every hotspot cell (strictly exceeding
/// `300u` chaser rest radius + `150u` AOI + `62.5u` atrium half-width = `512.5u`) so new
/// shoppers & stationary `User` players spawn cleanly into the open Main Sales Floor courtyards
/// with zero accidental AOI overlap into Flash Sale Atriums!
fn build_spawn_mask(map: &TerrainMap) -> (Vec<bool>, Vec<u32>) {
    let mut mask = vec![false; GRID_CELLS];
    for (i, m) in mask.iter_mut().enumerate() {
        *m = map.allowed(i, 0);
    }
    if map.hot != map.free {
        const EXCLUDE_R: isize = 21; // 21 * 25u = 525u exact Euclidean clearance from every hot cell
        const EXCLUDE_R2: isize = EXCLUDE_R * EXCLUDE_R;
        // Collect hotspot boundary/interior cells and stamp exact Euclidean disk (only 225 cells -> < 0.1ms).
        for c in 0..GRID_CELLS {
            if !map.is_hot(c) {
                continue;
            }
            let hr = (c / GRID_DIM) as isize;
            let hc = (c % GRID_DIM) as isize;
            let r0 = (hr - EXCLUDE_R).max(0);
            let r1 = (hr + EXCLUDE_R).min(GRID_DIM as isize - 1);
            let c0 = (hc - EXCLUDE_R).max(0);
            let c1 = (hc + EXCLUDE_R).min(GRID_DIM as isize - 1);
            for r in r0..=r1 {
                let dr = r - hr;
                let dr2 = dr * dr;
                let row_off = r as usize * GRID_DIM;
                for col in c0..=c1 {
                    let dc = col - hc;
                    if dr2 + dc * dc <= EXCLUDE_R2 {
                        mask[row_off + col as usize] = false;
                    }
                }
            }
        }
    }
    let mut cells: Vec<u32> = mask
        .iter()
        .enumerate()
        .filter_map(|(i, &ok)| ok.then_some(i as u32))
        .collect();
    if cells.is_empty() {
        cells = map.layer0_cells();
        mask.fill(false);
        for &c in &cells {
            mask[c as usize] = true;
        }
    }
    (mask, cells)
}

impl World {
    pub fn new(seed: u64, map: TerrainMap, nports: usize, workers: usize, pin: bool, stats: Arc<NetStats>) -> Self {
        let hotspot = HotspotPath::new(seed, &map);
        let (spawn_mask, spawn_cells) = build_spawn_mask(&map);
        assert!(!spawn_cells.is_empty(), "terrain map has no layer 0 spawn cells");
        let mut rng = SplitMix64(seed ^ 0xD00B_057E_DEAD_BEEF ^ now_nanos());
        let spawn_u = rng.f64();
        let spawn_v = rng.f64();
        let pool = Pool::new(workers, pin);
        let tx_pipe = TxPipeline::new(nports, stats);
        let n_workers = pool.size();
        let worker_scratch = (0..n_workers)
            .map(|_| SyncCell(UnsafeCell::new(WorkerScratch::default())))
            .collect();
        let mut boss = LeviathanBoss::default();
        boss.spawn_at(hotspot.x as f32, hotspot.y as f32, 1);
        let mut world = World {
            tick: 0,
            rng,
            alive: Vec::with_capacity(4096),
            ids: Vec::with_capacity(4096),
            xs: Vec::with_capacity(4096),
            ys: Vec::with_capacity(4096),
            flags: Vec::with_capacity(4096),
            layers: Vec::with_capacity(4096),
            dirs: Vec::with_capacity(4096),
            move_seq: Vec::with_capacity(4096),
            join_tick: Vec::with_capacity(4096),
            last_moved_tick: Vec::with_capacity(4096),
            names: Vec::with_capacity(4096),
            info_frames: Vec::with_capacity(4096),
            info_lens: Vec::with_capacity(4096),
            chat_idx: Vec::with_capacity(4096),
            players: Vec::with_capacity(4096),
            sock_views: (0..nports.max(1)).map(|_| Vec::with_capacity(512)).collect(),
            sock_join_seq: vec![0; nports.max(1)],
            sock_phase_bytes: vec![[0; 4]; nports.max(1)],
            sock_order: (0..nports.max(1)).collect(),
            view_loc: Vec::with_capacity(4096),
            free: Vec::new(),
            next_id: 1,
            conn_slot: FastMap::with_capacity_and_hasher(4096, Default::default()),
            id_slot: FastMap::with_capacity_and_hasher(4096, Default::default()),
            pending: FastMap::with_capacity_and_hasher(512, Default::default()),
            map,
            spawn_mask,
            spawn_cells,
            spawn_u,
            spawn_v,
            grid: SpatialGrid::new(),
            history: PositionHistory::new(),
            hotspot,
            hotspot_k: 0,
            hotspot_frame: Vec::with_capacity(24),
            last_jackpot_pa_tick: NONE,
            chats: Vec::new(),
            chat_speakers: Vec::new(),
            bcast: Vec::new(),
            pool,
            tx_pipe,
            worker_scratch,
            top_slots: Vec::with_capacity(16),
            loot_orbs: Vec::with_capacity(VORTEX_MAX_ORBS),
            boss,
            boss_shots: Vec::with_capacity(64),
            boss_zones: Vec::with_capacity(8),
            boss_frame: Vec::with_capacity(256),
            lb_frame: Vec::with_capacity(256),
            pa_frame: Vec::with_capacity(160),
            pa_seq: 0,
            arena_scratch: Vec::with_capacity(64),
            arena_hits: Vec::with_capacity(16),
            next_orb_id: 1,
            vortex_king_id: 0,
            online: 0,
        };
        world.encode_hotspot_frame();
        for _ in 0..16 {
            world.spawn_hotspot_orb();
        }
        world.encode_boss_frame();
        world.encode_leaderboard_frame();
        world
    }

    fn encode_hotspot_frame(&mut self) {
        self.hotspot_frame.clear();
        let a = begin(&mut self.hotspot_frame, S_HOTSPOT);
        self.hotspot_frame
            .u32(self.tick)
            .f32(self.hotspot.x as f32)
            .f32(self.hotspot.y as f32)
            .f32(core().hotspot.radius as f32);
        end(&mut self.hotspot_frame, a);
    }

    #[inline]
    fn events_mut(&mut self, slot: usize) -> &mut Vec<u8> {
        let (s, idx) = self.view_loc[slot];
        &mut self.sock_views[s][idx].1.events
    }

    #[inline]
    fn refresh_flags(&mut self, slot: usize) {
        if let Some(p) = self.players[slot].as_ref() {
            self.flags[slot] = pack_flags(
                p.cart_tier,
                p.stolen > 0 || p.slither_boosting,
                self.tick < p.busted_until,
                (p.unlocked_layers & !self.map.free) != 0,
                self.layers[slot],
            );
        }
    }

    fn spawn_point(&mut self) -> (f32, f32) {
        // Kronecker R2 low-discrepancy dispersion across open Sales Floor courtyards (outside Atriums).
        // Cuts Poisson spawn clustering variance ~6.2x and prevents random spawns inside Flash Sales.
        for _ in 0..64 {
            self.spawn_u = (self.spawn_u + R2_ALPHA_1).fract();
            self.spawn_v = (self.spawn_v + R2_ALPHA_2).fract();
            let x = (self.spawn_u * 9996.0 + 2.0) as f32;
            let y = (self.spawn_v * 9996.0 + 2.0) as f32;
            let cell = TerrainMap::cell_of(x, y);
            if self.spawn_mask[cell] {
                return (x, y);
            }
        }
        let cell = self.spawn_cells[self.rng.below(self.spawn_cells.len() as u32) as usize] as usize;
        let col = cell % GRID_DIM;
        let row = cell / GRID_DIM;
        let x = col as f32 * 25.0 + 2.0 + self.rng.f64() as f32 * 21.0;
        let y = row as f32 * 25.0 + 2.0 + self.rng.f64() as f32 * 21.0;
        (x, y)
    }

    fn add_player(&mut self, conn: u32, session: Arc<Session>, raw_name: &str) {
        let slot = self.free.pop().unwrap_or_else(|| {
            self.alive.push(false);
            self.ids.push(0);
            self.xs.push(0.0);
            self.ys.push(0.0);
            self.flags.push(0);
            self.layers.push(0);
            self.dirs.push((0.0, 0.0));
            self.move_seq.push(0);
            self.join_tick.push(0);
            self.last_moved_tick.push(NONE);
            self.names.push(String::new());
            self.info_frames.push([0u8; 24]);
            self.info_lens.push(0);
            self.chat_idx.push(NONE);
            self.players.push(None);
            self.view_loc.push((0, 0));
            self.alive.len() - 1
        });

        let id = self.next_id;
        self.next_id += 1;
        let name = clean_name(raw_name, id);
        let (x, y) = self.spawn_point();
        let sock = session.sock.min(self.sock_views.len() - 1);

        self.alive[slot] = true;
        self.ids[slot] = id;
        self.xs[slot] = x;
        self.ys[slot] = y;
        self.layers[slot] = 0;
        self.flags[slot] = pack_flags(0, false, false, false, 0);
        self.dirs[slot] = (0.0, 0.0);
        self.move_seq[slot] = 0;
        self.join_tick[slot] = self.tick;
        self.last_moved_tick[slot] = self.tick;
        let (iframe, ilen) = encode_info_inline(id, &name);
        self.info_frames[slot] = iframe;
        self.info_lens[slot] = ilen;
        self.names[slot] = name;
        self.chat_idx[slot] = NONE;

        let seq = self.sock_join_seq[sock];
        self.sock_join_seq[sock] = seq.wrapping_add(1);
        let view = View {
            session: Some(session),
            survey_phase: (seq & 3) as u8,
            bcast_phase: (seq % 200) as u8,
            last_hotspot_k: self.hotspot_k,
            pa_seq_seen: self.pa_seq,
            ..View::default()
        };
        let idx = self.sock_views[sock].len();
        self.sock_views[sock].push((slot, view));
        self.view_loc[slot] = (sock, idx);

        self.players[slot] = Some(Player {
            conn,
            use_total: 0,
            cash: 0,
            unbanked: 0,
            cart_tier: 0,
            stolen: 0,
            unlocked_layers: self.map.free,
            snatches: 0,
            busts: 0,
            last_use: None,
            snatch_ready: 0,
            whistle_ready: 0,
            busted_until: 0,
            chat_ready: 0,
            vortex_mass: SLITHER_START_LEN,
            vortex_hue: (id % 12) as u16,
            vortex_kills: 0,
            vortex_shield_until: self.tick + SLITHER_SHIELD_TICKS,
            vortex_prop_tick: 0,
            vortex_prop_burst: 0,
            venom_ready: 0,
            slither_trail: VecDeque::new(),
            slither_boosting: false,
            slither_dead: false,
        });
        self.conn_slot.insert(conn, slot);
        self.id_slot.insert(id, slot);
        self.online += 1;
        if self.top_slots.len() < 12 {
            self.top_slots.push(slot);
        }

        let tick = self.tick;
        let hx = self.hotspot.x as f32;
        let hy = self.hotspot.y as f32;
        let hrad = core().hotspot.radius as f32;
        let name_clone = self.names[slot].clone();

        let ev = self.events_mut(slot);
        let a = begin(ev, S_WELCOME);
        ev.u32(id).u32(tick).f32(x).f32(y).str(&name_clone);
        end(ev, a);
        let a = begin(ev, S_HOTSPOT);
        ev.u32(tick).f32(hx).f32(hy).f32(hrad);
        end(ev, a);
    }

    fn remove_player(&mut self, slot: usize) {
        if let Some(p) = self.players[slot].take() {
            self.conn_slot.remove(&p.conn);
        }
        let id = self.ids[slot];
        if id != 0 {
            self.id_slot.remove(&id);
            self.history.record_retire(slot, id, self.xs[slot], self.ys[slot]);
        }
        self.alive[slot] = false;
        self.ids[slot] = 0;
        self.chat_idx[slot] = NONE;

        let (s, idx) = self.view_loc[slot];
        let list = &mut self.sock_views[s];
        let mut removed = list.swap_remove(idx);
        removed.1.clear();
        if idx < list.len() {
            let moved_slot = list[idx].0;
            self.view_loc[moved_slot] = (s, idx);
        }

        self.free.push(slot);
        self.online -= 1;
        self.top_slots.retain(|&s| s != slot);
        if id != 0 && self.vortex_king_id == id {
            self.vortex_king_id = 0;
        }
    }

    fn reject(&mut self, slot: usize, op: u8, reason: u8) {
        let ev = self.events_mut(slot);
        let a = begin(ev, S_REJECT);
        ev.u8(op).u8(reason);
        end(ev, a);
    }

    fn send_profile(&mut self, slot: usize) {
        let tick = self.tick;
        let king_id = self.vortex_king_id;
        let id = self.ids[slot];
        let Some(p) = self.players[slot].as_ref() else { return };
        let (cash, unbanked, stolen, unlocked, snatches, busts, len, kills) = (
            p.cash,
            p.unbanked,
            p.stolen,
            p.unlocked_layers,
            p.snatches,
            p.busts,
            p.vortex_mass,
            p.vortex_kills,
        );
        let sbits = if tick < p.vortex_shield_until { 1 } else { 0 }
            | if p.slither_boosting { 2 } else { 0 }
            | if id == king_id && king_id != 0 { 4 } else { 0 }
            | if p.slither_dead { 8 } else { 0 };
        let ev = self.events_mut(slot);
        let a = begin(ev, S_PROFILE);
        ev.u64(cash)
            .u64(unbanked)
            .u64(stolen)
            .u8(unlocked)
            .u16(snatches)
            .u16(busts)
            .f32(len)
            .u16(kills)
            .u8(sbits);
        end(ev, a);
    }

    fn send_event(&mut self, slot: usize, kind: u8, actor_id: u32, target_id: u32, amount: u64, extra: u8) {
        let ev = self.events_mut(slot);
        let a = begin(ev, S_EVENT);
        ev.u8(kind).u32(actor_id).u32(target_id).u64(amount).u8(extra);
        end(ev, a);
    }

    // ------------------------------------------------------------ input

    pub fn drain(&mut self, ios: &[Arc<IoHandle>], scratch: &mut Vec<NetEv>) {
        for io in ios {
            std::mem::swap(&mut *io.inbox.lock().unwrap(), scratch);
            for ev in scratch.drain(..) {
                match ev {
                    NetEv::Open { conn, session } => {
                        self.pending.insert(conn, (session, self.tick));
                    }
                    NetEv::Close { conn } => {
                        self.pending.remove(&conn);
                        if let Some(&slot) = self.conn_slot.get(&conn) {
                            self.remove_player(slot);
                        }
                    }
                    NetEv::Msg { conn, msg } => {
                        if let Some(&slot) = self.conn_slot.get(&conn) {
                            self.handle(slot, msg);
                        } else if let CMsg::Hello { name } = msg {
                            if let Some((session, _)) = self.pending.remove(&conn) {
                                self.add_player(conn, session, &name);
                            }
                        } else if let Some((session, _)) = self.pending.remove(&conn) {
                            session.kill();
                        }
                    }
                }
            }
        }
    }

    fn sweep_pending(&mut self) {
        if !self.tick.is_multiple_of(TICK_HZ) {
            return;
        }
        let tick = self.tick;
        self.pending.retain(|_, (s, since)| {
            let keep = tick - *since < 5 * TICK_HZ;
            if !keep {
                s.kill();
            }
            keep
        });
    }

    fn handle(&mut self, slot: usize, msg: CMsg) {
        match msg {
            CMsg::Hello { .. } => self.reject(slot, C_HELLO, R_BAD_STATE),
            CMsg::Move { seq, dx, dy } => {
                self.move_seq[slot] = seq;
                self.dirs[slot] = unit_dir(dx, dy);
            }
            CMsg::Use { seq } => self.on_use(slot, seq),
            CMsg::Layer { layer, .. } => self.on_layer(slot, layer),
            CMsg::Snatch { target_id } => self.on_snatch(slot, target_id),
            CMsg::Whistle { target_id } => self.on_whistle(slot, target_id),
            CMsg::Checkout => self.on_checkout(slot),
            CMsg::BuyBadge { tier } => self.on_buy_badge(slot, tier),
            CMsg::Chat { text } => self.on_chat(slot, text),
            CMsg::Sync => self.on_sync(slot),
            CMsg::EatProp { tier } => self.on_eat_prop(slot, tier),
            CMsg::FireBomb { dx, dy } => self.on_fire_bomb(slot, dx, dy),
            CMsg::Pulse { boosting } => self.on_pulse(slot, boosting),
            CMsg::Upgrade { perk } => self.on_upgrade(slot, perk),
            CMsg::Build => self.on_build(slot),
            CMsg::Craft { gear } => self.on_craft(slot, gear),
            CMsg::MineHit => self.on_mine_hit(slot),
            CMsg::UnknownExt => {}
        }
    }

    /// Core USE: roll from data/core.json, credit immutable `use_total`, add to
    /// unbanked cart, and update cart glow tier in `flags` (zero extra packets!).
    fn on_use(&mut self, slot: usize, seq: u32) {
        let c = core();
        let tick = self.tick;
        let p = self.players[slot].as_mut().unwrap();
        if p.last_use.is_some_and(|t| tick.wrapping_sub(t) < c.use_.cooldown_ticks) {
            return self.reject(slot, C_USE, R_TOO_SOON);
        }
        p.last_use = Some(tick);
        let outcome = c.roll(self.rng.f64());
        let reward = c.use_.outcomes[outcome].reward;
        p.use_total += reward;
        p.unbanked += reward;
        let mut pa_tier = 0usize;
        let new_mass = if !p.slither_dead {
            let bonus = SLITHER_USE_LEN[outcome.min(5)];
            p.vortex_mass = (p.vortex_mass + bonus).min(SLITHER_MAX_LEN);
            p.cash += reward;
            p.cart_tier = tier_for_unbanked(p.unbanked).max(vortex_visual_tier(p.vortex_mass));
            if outcome >= 5 {
                pa_tier = outcome;
            }
            p.vortex_mass
        } else {
            p.cart_tier = tier_for_unbanked(p.unbanked);
            p.vortex_mass
        };
        let total = p.use_total;
        self.refresh_flags(slot);
        if new_mass >= 25.0 {
            self.note_top(slot);
        }

        let ev = self.events_mut(slot);
        let a = begin(ev, S_RESULT);
        ev.u32(seq).u16(outcome as u16).u64(total);
        end(ev, a);

        if pa_tier >= 5
            && (self.last_jackpot_pa_tick == NONE || tick.wrapping_sub(self.last_jackpot_pa_tick) >= 200)
        {
            self.last_jackpot_pa_tick = tick;
            let name = self.names[slot].clone();
            self.broadcast_pa(2, &format!("GOLDEN SERPENT! {name} swallowed a $10,000 Jackpot Orb (+600 LEN)!"));
        }
    }

    /// Core LAYER: check map first (`REJECT 16`), then player unlocks (`REJECT 17`).
    fn on_layer(&mut self, slot: usize, layer: u8) {
        if !self.map.allowed_at(self.xs[slot], self.ys[slot], layer) {
            return self.reject(slot, C_LAYER, R_LAYER);
        }
        let unlocked = self.players[slot].as_ref().unwrap().unlocked_layers;
        if !self.map.is_free(layer) && ((unlocked >> layer) & 1) == 0 {
            return self.reject(slot, C_LAYER, R_LAYER_LOCKED);
        }
        if self.layers[slot] == layer {
            return;
        }
        self.layers[slot] = layer;
        self.refresh_flags(slot);
    }

    /// DOORBUSTER `C_SNATCH`: siphon 50% of a nearby shopper's unbanked glowing cart!
    fn on_snatch(&mut self, slot: usize, target_id: u32) {
        let tick = self.tick;
        let actor_id = self.ids[slot];
        if target_id == actor_id {
            return self.reject(slot, C_SNATCH, R_BAD_INPUT);
        }
        {
            let p = self.players[slot].as_ref().unwrap();
            if tick < p.snatch_ready {
                return self.reject(slot, C_SNATCH, R_RATE);
            }
            if tick < p.busted_until {
                return self.reject(slot, C_SNATCH, R_BAD_STATE);
            }
        }
        let Some(&tslot) = self.id_slot.get(&target_id) else {
            return self.reject(slot, C_SNATCH, R_OUT_OF_RANGE);
        };
        if !self.alive[tslot] || self.layers[tslot] != self.layers[slot] {
            return self.reject(slot, C_SNATCH, R_OUT_OF_RANGE);
        }
        let dx = self.xs[tslot] - self.xs[slot];
        let dy = self.ys[tslot] - self.ys[slot];
        if dx * dx + dy * dy > SNATCH_RANGE * SNATCH_RANGE {
            return self.reject(slot, C_SNATCH, R_OUT_OF_RANGE);
        }
        let (steal, tier) = {
            let tp = self.players[tslot].as_mut().unwrap();
            if tp.unbanked == 0 {
                return self.reject(slot, C_SNATCH, R_NO_LOOT);
            }
            let take = (tp.unbanked / 2).max(1).min(tp.unbanked);
            tp.unbanked -= take;
            let tier = tp.cart_tier;
            tp.cart_tier = tier_for_unbanked(tp.unbanked);
            (take, tier)
        };
        {
            let ap = self.players[slot].as_mut().unwrap();
            ap.snatch_ready = tick + SNATCH_COOLDOWN_TICKS;
            ap.stolen += steal;
            ap.snatches = ap.snatches.saturating_add(1);
        }
        self.refresh_flags(tslot);
        self.refresh_flags(slot);
        self.send_event(slot, EV_SNATCH_OK, actor_id, target_id, steal, tier);
        self.send_profile(slot);
        self.send_event(tslot, EV_ROBBED, actor_id, target_id, steal, tier);
        self.send_profile(tslot);
    }

    /// DOORBUSTER `C_WHISTLE` (Reverse Turing Test): call Security on a thief carrying contraband!
    fn on_whistle(&mut self, slot: usize, target_id: u32) {
        let tick = self.tick;
        let actor_id = self.ids[slot];
        if target_id == actor_id {
            return self.reject(slot, C_WHISTLE, R_BAD_INPUT);
        }
        if tick < self.players[slot].as_ref().unwrap().whistle_ready {
            return self.reject(slot, C_WHISTLE, R_RATE);
        }
        let Some(&tslot) = self.id_slot.get(&target_id) else {
            return self.reject(slot, C_WHISTLE, R_OUT_OF_RANGE);
        };
        if !self.alive[tslot] {
            return self.reject(slot, C_WHISTLE, R_OUT_OF_RANGE);
        }
        let dx = self.xs[tslot] - self.xs[slot];
        let dy = self.ys[tslot] - self.ys[slot];
        if dx * dx + dy * dy > WHISTLE_RANGE * WHISTLE_RANGE {
            return self.reject(slot, C_WHISTLE, R_OUT_OF_RANGE);
        }

        self.players[slot].as_mut().unwrap().whistle_ready = tick + WHISTLE_COOLDOWN_TICKS;
        let stolen = self.players[tslot].as_ref().unwrap().stolen;
        if stolen > 0 {
            let reward = stolen + WHISTLE_BOUNTY;
            {
                let tp = self.players[tslot].as_mut().unwrap();
                tp.stolen = 0;
                tp.cart_tier = tier_for_unbanked(tp.unbanked);
                tp.busted_until = tick + BUSTED_STUN_TICKS;
            }
            {
                let ap = self.players[slot].as_mut().unwrap();
                ap.cash += reward;
                ap.busts = ap.busts.saturating_add(1);
            }
            self.refresh_flags(tslot);
            self.refresh_flags(slot);
            self.send_event(slot, EV_BUST_WIN, actor_id, target_id, reward, 0);
            self.send_profile(slot);
            self.send_event(tslot, EV_BUSTED, actor_id, target_id, stolen, 0);
            self.send_profile(tslot);
        } else {
            let fine = {
                let ap = self.players[slot].as_mut().unwrap();
                let f = WHISTLE_FALSE_FINE.min(ap.cash);
                ap.cash -= f;
                ap.busted_until = tick + FALSE_ALARM_FLASH_TICKS;
                f
            };
            self.refresh_flags(slot);
            self.send_event(slot, EV_FALSE_ALARM, actor_id, target_id, fine, 0);
            self.send_profile(slot);
        }
    }

    /// DOORBUSTER `C_CHECKOUT`: bank unbanked cart & launder stolen stash at any Checkout Plaza.
    fn on_checkout(&mut self, slot: usize) {
        if !near_checkout(self.xs[slot], self.ys[slot]) {
            return self.reject(slot, C_CHECKOUT, R_NOT_AT_CHECKOUT);
        }
        let total = {
            let p = self.players[slot].as_mut().unwrap();
            let t = p.unbanked + p.stolen;
            if t == 0 {
                return self.reject(slot, C_CHECKOUT, R_NO_LOOT);
            }
            p.cash += t;
            p.unbanked = 0;
            p.stolen = 0;
            p.cart_tier = 0;
            t
        };
        let id = self.ids[slot];
        self.refresh_flags(slot);
        self.send_event(slot, EV_CHECKOUT, id, id, total, 0);
        self.send_profile(slot);
    }

    /// DOORBUSTER `C_BUY_BADGE`: unlock locked terrain layer 1, 2, or 3 with banked cash.
    fn on_buy_badge(&mut self, slot: usize, tier: u8) {
        if !(1..=3).contains(&tier) {
            return self.reject(slot, C_BUY_BADGE, R_BAD_INPUT);
        }
        let price = BADGE_PRICES[tier as usize];
        {
            let p = self.players[slot].as_mut().unwrap();
            if (p.unlocked_layers >> tier) & 1 != 0 {
                return self.reject(slot, C_BUY_BADGE, R_ALREADY_OWNED);
            }
            if p.cash < price {
                return self.reject(slot, C_BUY_BADGE, R_NO_MONEY);
            }
            p.cash -= price;
            p.unlocked_layers |= 1 << tier;
        }
        let id = self.ids[slot];
        self.refresh_flags(slot);
        self.send_event(slot, EV_BADGE, id, id, price, tier);
        self.send_profile(slot);
    }

    fn on_chat(&mut self, slot: usize, text: String) {
        let t = text.trim();
        if t.is_empty() || t.len() > CHAT_MAX_BYTES || t.chars().any(|c| c.is_control()) {
            return self.reject(slot, C_CHAT, R_BAD_INPUT);
        }
        let p = self.players[slot].as_mut().unwrap();
        if self.tick < p.chat_ready || self.chat_idx[slot] != NONE {
            return self.reject(slot, C_CHAT, R_RATE);
        }
        p.chat_ready = self.tick + CHAT_COOLDOWN_TICKS;
        let ci = self.chats.len();
        self.chat_idx[slot] = ci as u32;
        self.chats.push(t.to_string());
        self.chat_speakers.push((slot, ci));
    }

    // ------------------------------------------------------------ Slither & APEX LEVIATHAN Arena (0xA0..0xFF)
    // Shared across all players (bots and browser players run the exact same code path).

    fn note_top(&mut self, slot: usize) {
        if !self.alive.get(slot).copied().unwrap_or(false) {
            return;
        }
        let m = self.players[slot].as_ref().map(|p| p.vortex_mass).unwrap_or(0.0);
        if self.top_slots.contains(&slot) {
            return;
        }
        if self.top_slots.len() < 12 {
            self.top_slots.push(slot);
            return;
        }
        let mut worst_i = 0usize;
        let mut worst_m = f32::INFINITY;
        for (i, &s) in self.top_slots.iter().enumerate() {
            let sm = self.players.get(s).and_then(|o| o.as_ref()).map(|p| p.vortex_mass).unwrap_or(0.0);
            if !self.alive.get(s).copied().unwrap_or(false) || sm < worst_m {
                worst_m = sm;
                worst_i = i;
            }
        }
        if m > worst_m {
            self.top_slots[worst_i] = slot;
        }
    }

    /// One-shot profile + leaderboard reply on explicit `C_SYNC` (no subscription or recurring push).
    fn on_sync(&mut self, slot: usize) {
        self.send_profile(slot);
        let boss_snap = self.boss_frame.clone();
        if !boss_snap.is_empty() {
            self.events_mut(slot).extend_from_slice(&boss_snap);
        }
    }

    /// Slither ambient pellet (tier=0) or corpse orb (tier=1..2) eaten — action-reply!
    fn on_eat_prop(&mut self, slot: usize, tier: u8) {
        if tier > 9 {
            return;
        }
        let tick = self.tick;
        let (x, y) = (self.xs[slot], self.ys[slot]);
        let new_mass = {
            let p = self.players[slot].as_mut().unwrap();
            if p.slither_dead {
                return;
            }
            if tick.wrapping_sub(p.vortex_prop_tick) >= 10 {
                p.vortex_prop_tick = tick;
                p.vortex_prop_burst = 0;
            }
            if p.vortex_prop_burst >= 24 {
                return;
            }
            p.vortex_prop_burst += 1;
            let gain = match tier {
                0 => 1.2,
                1 => 6.0,
                2 => 14.0,
                _ => 2.5,
            };
            p.vortex_mass = (p.vortex_mass + gain).min(SLITHER_MAX_LEN);
            p.cash += (gain as u64).max(1);
            p.cart_tier = tier_for_unbanked(p.unbanked).max(vortex_visual_tier(p.vortex_mass));
            record_trail_point(p, x, y);
            p.vortex_mass
        };
        self.refresh_flags(slot);
        if new_mass >= 25.0 {
            self.note_top(slot);
        }
        self.send_profile(slot);
    }

    /// Pick Slither snake skin (0..=11) — action-reply!
    fn on_upgrade(&mut self, slot: usize, skin: u8) {
        if let Some(p) = self.players[slot].as_mut() {
            p.vortex_hue = (skin % 12) as u16;
        }
        self.send_profile(slot);
    }

    /// Play Again / Respawn Slither run after death — action-reply!
    fn on_build(&mut self, slot: usize) {
        let tick = self.tick;
        let (x, y) = (self.xs[slot], self.ys[slot]);
        if let Some(p) = self.players[slot].as_mut() {
            p.vortex_mass = SLITHER_START_LEN;
            p.vortex_shield_until = tick + SLITHER_SHIELD_TICKS;
            p.slither_dead = false;
            p.slither_boosting = false;
            p.slither_trail.clear();
            p.slither_trail.push_front((x, y));
            p.cart_tier = 0;
        }
        self.refresh_flags(slot);
        self.send_profile(slot);
    }

    fn on_craft(&mut self, _slot: usize, _gear: u8) {}

    /// Slither death (collided with a rival snake's body or arena border): burst into glowing corpse orbs!
    fn on_mine_hit(&mut self, slot: usize) {
        self.kill_slither(slot, None);
    }

    fn kill_slither(&mut self, victim: usize, killer: Option<usize>) {
        let tick = self.tick;
        let (pts, final_len) = {
            let p = self.players[victim].as_mut().unwrap();
            if p.slither_dead || tick < p.vortex_shield_until {
                return;
            }
            p.slither_dead = true;
            p.slither_boosting = false;
            let len = p.vortex_mass;
            let trail: Vec<(f32, f32)> = p.slither_trail.drain(..).collect();
            p.vortex_mass = SLITHER_START_LEN;
            p.vortex_shield_until = tick + SLITHER_SHIELD_TICKS;
            p.busted_until = tick + 40;
            p.cart_tier = 0;
            (trail, len)
        };
        self.refresh_flags(victim);

        // Explode snake trail into crisp glowing Slither corpse orbs!
        let n_orbs = ((final_len / 14.0) as usize).clamp(3, 8);
        let val = ((final_len * 0.65) / n_orbs as f32).clamp(4.0, 48.0) as u16;
        let (vx, vy) = (self.xs[victim], self.ys[victim]);
        for k in 0..n_orbs {
            let (px, py) = if !pts.is_empty() {
                pts[(k * pts.len()) / n_orbs]
            } else {
                (vx, vy)
            };
            let jx = (self.rng.f64() as f32 - 0.5) * 18.0;
            let jy = (self.rng.f64() as f32 - 0.5) * 18.0;
            self.spawn_orb((px + jx, py + jy), (0.0, 0.0), val, 1, 320);
        }

        let vid = self.ids[victim];
        let kid = killer.map(|k| self.ids[k]).unwrap_or(0);
        if let Some(ks) = killer {
            if let Some(kp) = self.players[ks].as_mut() {
                kp.vortex_kills = kp.vortex_kills.saturating_add(1);
                kp.cash += 50 + (final_len as u64);
            }
            self.send_event(ks, EV_DEVOUR_WIN, kid, vid, final_len as u64, 0);
            self.send_profile(ks);
            if final_len >= 60.0 {
                let kname = self.names[ks].clone();
                let vname = self.names[victim].clone();
                self.broadcast_pa(3, &format!("{kname} cut off {vname} (len {})!", final_len as u32));
            }
        }
        self.send_event(victim, EV_DEVOURED, kid, vid, final_len as u64, 0);
        self.send_profile(victim);
    }

    /// Player Venom Strike (Right-Click / E / Q): shoot a fast fang bolt at the Boss or rivals!
    fn on_fire_bomb(&mut self, slot: usize, dx: f32, dy: f32) {
        let tick = self.tick;
        let (ux, uy) = unit_dir(dx, dy);
        if ux == 0.0 && uy == 0.0 {
            return;
        }
        let (x, y) = (self.xs[slot], self.ys[slot]);
        let r = {
            let p = self.players[slot].as_mut().unwrap();
            if p.slither_dead || tick < p.venom_ready {
                return;
            }
            p.venom_ready = tick + 16; // 0.8s cooldown
            if p.vortex_mass > 16.0 {
                p.vortex_mass = (p.vortex_mass - 1.5).max(15.0);
            }
            record_trail_point(p, x, y);
            slither_body_r(p.vortex_mass)
        };
        if self.boss_shots.len() < 96 {
            self.boss_shots.push(BossShot {
                owner_slot: slot,
                x: (x + ux * (r + 10.0)).clamp(15.0, 9985.0),
                y: (y + uy * (r + 10.0)).clamp(15.0, 9985.0),
                vx: ux * 20.0, // 400 u/s crisp fang bolt
                vy: uy * 20.0,
                ttl: 28,
            });
        }
        self.send_profile(slot);
    }

    fn damage_boss(&mut self, attacker: Option<usize>, dmg: u16, crit_kind: u8, hit_x: f32, hit_y: f32) {
        if !self.boss.alive {
            return;
        }
        let prev_phase = self.boss.phase;
        self.boss.hp = self.boss.hp.saturating_sub(dmg);
        let pct = (self.boss.hp as f32) / (self.boss.max_hp.max(1) as f32);
        self.boss.phase = if pct <= 0.30 {
            3
        } else if pct <= 0.65 {
            2
        } else {
            1
        };

        // Drop glowing golden boss scales on every hit (extra burst on Matador Stun!)
        let drops = if crit_kind == 2 { 8usize } else if crit_kind == 1 { 3usize } else { 1usize };
        for k in 0..drops {
            let a = (k as f32) * (std::f32::consts::TAU / drops as f32) + (self.rng.f64() as f32) * 0.5;
            let spd = 5.0 + (self.rng.f64() as f32) * 6.0;
            self.spawn_orb((hit_x, hit_y), (a.cos() * spd, a.sin() * spd), if crit_kind == 2 { 14 } else { 6 }, 2, 420);
        }

        if let Some(aslot) = attacker {
            if self.alive.get(aslot).copied().unwrap_or(false) {
                let aid = self.ids[aslot];
                self.send_event(aslot, EV_BOSS_HIT, aid, 0, dmg as u64, crit_kind);
            }
        }

        if self.boss.hp == 0 {
            // BOSS SLAIN! Explode entire 32-segment spine into 40 giant Mythic Golden Orbs!
            let lv = self.boss.level;
            let pts = self.boss.trail.clone();
            self.boss.alive = false;
            self.boss.respawn_at = self.tick + 340; // 17s respawn as LV+1 at Frenzy Pit
            self.boss_shots.retain(|s| s.owner_slot != usize::MAX);
            self.boss_zones.clear();

            for k in 0..40usize {
                let idx = (k * pts.len()) / 40;
                let (px, py) = pts.get(idx).copied().unwrap_or((self.boss.x, self.boss.y));
                let a = (self.rng.f64() as f32) * std::f32::consts::TAU;
                let spd = 2.0 + (self.rng.f64() as f32) * 7.0;
                let val = 18 + (lv as u16) * 4 + (self.rng.below(14) as u16);
                self.spawn_orb((px, py), (a.cos() * spd, a.sin() * spd), val, 2, 650);
            }

            let slayer = if let Some(aslot) = attacker {
                if self.alive.get(aslot).copied().unwrap_or(false) {
                    let aid = self.ids[aslot];
                    if let Some(p) = self.players[aslot].as_mut() {
                        p.vortex_kills = p.vortex_kills.saturating_add(3);
                        p.cash += 500 + (lv as u64) * 200;
                    }
                    self.send_event(aslot, EV_BOSS_KILL, aid, 0, lv as u64, 0);
                    self.names[aslot].clone()
                } else {
                    "The Arena".to_string()
                }
            } else {
                "The Arena".to_string()
            };
            self.broadcast_pa(2, &format!("BOSS SLAIN! {slayer} destroyed APEX LEVIATHAN LV.{lv}! FEAST ON THE ORBS!"));
        } else if self.boss.phase > prev_phase {
            let p = self.boss.phase;
            let msg = if p == 2 {
                "APEX LEVIATHAN PHASE 2: VENOM BARRAGE! Watch the red blast zones!"
            } else {
                "APEX LEVIATHAN PHASE 3: APEX ENRAGE! Double-Lunge & Spiral Barrage!"
            };
            self.broadcast_pa(1, msg);
        }
    }

    fn damage_player_from_boss(&mut self, slot: usize, pct_loss: f32, lethal_below: f32) {
        let tick = self.tick;
        let should_kill = {
            let Some(p) = self.players[slot].as_mut() else { return };
            if p.vortex_mass <= 0.0 || p.slither_dead || tick < p.vortex_shield_until {
                return;
            }
            if p.vortex_mass <= lethal_below {
                true
            } else {
                let lost = (p.vortex_mass * pct_loss).max(8.0);
                p.vortex_mass = (p.vortex_mass - lost).max(SLITHER_START_LEN);
                p.vortex_shield_until = tick + 24; // 1.2s brief hurt i-frames
                p.busted_until = tick + 24;
                p.cart_tier = tier_for_unbanked(p.unbanked).max(vortex_visual_tier(p.vortex_mass));
                false
            }
        };
        if should_kill {
            self.kill_slither(slot, None);
        } else {
            let (px, py, id) = (self.xs[slot], self.ys[slot], self.ids[slot]);
            for k in 0..4usize {
                let a = (k as f32) * (std::f32::consts::TAU / 4.0);
                self.spawn_orb((px, py), (a.cos() * 6.0, a.sin() * 6.0), 4, 1, 280);
            }
            self.refresh_flags(slot);
            self.send_event(slot, EV_BOSS_HIT, id, 0, (pct_loss * 100.0) as u64, 3);
        }
    }

    /// Spatial-grid helper: collect up to `limit` alive player slots within radius `r` of `(cx, cy)`.
    fn nearby_slots(&self, cx: f32, cy: f32, r: f32, limit: usize, out: &mut Vec<usize>) {
        out.clear();
        let r2 = r * r;
        let x0 = (((cx - r).max(0.0)) / CELL_SIZE) as usize;
        let x1 = (((cx + r).min(10_000.0)) / CELL_SIZE).min((GRID_DIM - 1) as f32) as usize;
        let y0 = (((cy - r).max(0.0)) / CELL_SIZE) as usize;
        let y1 = (((cy + r).min(10_000.0)) / CELL_SIZE).min((GRID_DIM - 1) as f32) as usize;
        let g = &self.grid;
        for gy in y0..=y1 {
            let row_off = gy * GRID_DIM;
            g.for_each_occupied_in_row(gy, x0, x1, |gx| {
                if out.len() >= limit {
                    return;
                }
                let m = g.meta[row_off + gx];
                for k in m.start..m.end {
                    let ku = k as usize;
                    let dx = g.px[ku] - cx;
                    let dy = g.py[ku] - cy;
                    if dx * dx + dy * dy <= r2 {
                        out.push(g.items[ku] as usize);
                        if out.len() >= limit {
                            return;
                        }
                    }
                }
            });
            if out.len() >= limit {
                break;
            }
        }
    }

    fn step_boss(&mut self) {
        let tick = self.tick;
        if !self.boss.alive {
            if self.boss.respawn_at > 0 && tick >= self.boss.respawn_at {
                let next_lv = self.boss.level.saturating_add(1).max(1);
                let (hx, hy) = (self.hotspot.x as f32, self.hotspot.y as f32);
                self.boss.spawn_at(hx, hy, next_lv);
                self.broadcast_pa(2, &format!("APEX LEVIATHAN LV.{next_lv} HAS AWAKENED AT THE FRENZY PIT!"));
            }
            return;
        }

        // Spatial lookup around Boss (works identically for every player, O(local_cells)!)
        let mut local = std::mem::take(&mut self.arena_scratch);
        self.nearby_slots(self.boss.x, self.boss.y, 450.0, 48, &mut local);
        // Auto-clear brief death state on local players once spawn shield finishes
        for &slot in &local {
            let (px, py) = (self.xs[slot], self.ys[slot]);
            if let Some(p) = self.players[slot].as_mut() {
                if p.slither_dead && tick >= p.vortex_shield_until {
                    p.slither_dead = false;
                }
                if !p.slither_dead {
                    record_trail_point(p, px, py);
                }
            }
        }

        // Find nearest alive player within 450u to aggro!
        let mut target_slot: Option<usize> = None;
        let mut best_d2 = 450.0f32 * 450.0;
        for &slot in &local {
            if !self.alive[slot] {
                continue;
            }
            let Some(p) = self.players[slot].as_ref() else { continue };
            if p.slither_dead {
                continue;
            }
            let dx = self.xs[slot] - self.boss.x;
            let dy = self.ys[slot] - self.boss.y;
            let d2 = dx * dx + dy * dy;
            if d2 < best_d2 {
                best_d2 = d2;
                target_slot = Some(slot);
            }
        }

        // Gentle pull of anchor toward Frenzy Pit so the Boss stays near the action
        if target_slot.is_none() {
            let (hx, hy) = (self.hotspot.x as f32, self.hotspot.y as f32);
            self.boss.anchor_x += (hx - self.boss.anchor_x) * 0.02;
            self.boss.anchor_y += (hy - self.boss.anchor_y) * 0.02;
        }

        let phase = self.boss.phase;
        let mut spawn_fan = false;
        let mut spawn_zones: Vec<(f32, f32)> = Vec::new();

        // Boss AI State Machine: 0=PATROL, 1=TELEGRAPH, 2=LUNGE, 3=STUNNED
        match self.boss.state {
            0 => {
                let (goal_x, goal_y) = if let Some(ts) = target_slot {
                    let orbit_a = (tick as f32) * 0.045;
                    (self.xs[ts] + orbit_a.cos() * 170.0, self.ys[ts] + orbit_a.sin() * 170.0)
                } else {
                    let orbit_a = (tick as f32) * 0.03;
                    (self.boss.anchor_x + orbit_a.cos() * 160.0, self.boss.anchor_y + orbit_a.sin() * 160.0)
                };
                let desired = (goal_y - self.boss.y).atan2(goal_x - self.boss.x);
                let mut diff = desired - self.boss.angle;
                while diff > std::f32::consts::PI {
                    diff -= std::f32::consts::TAU;
                }
                while diff < -std::f32::consts::PI {
                    diff += std::f32::consts::TAU;
                }
                let turn = if phase == 3 { 0.14 } else if phase == 2 { 0.12 } else { 0.10 };
                self.boss.angle += diff.clamp(-turn, turn);
                let spd = if phase == 3 { 7.6 } else if phase == 2 { 6.6 } else { 5.8 };
                self.boss.x = (self.boss.x + self.boss.angle.cos() * spd).clamp(120.0, 9880.0);
                self.boss.y = (self.boss.y + self.boss.angle.sin() * spd).clamp(120.0, 9880.0);

                if let Some(ts) = target_slot {
                    self.boss.attack_cd = self.boss.attack_cd.saturating_sub(1);
                    self.boss.barrage_cd = self.boss.barrage_cd.saturating_sub(1);
                    if self.boss.attack_cd == 0 {
                        self.boss.state = 1;
                        self.boss.state_ticks = if phase == 3 { 18 } else { 22 };
                        self.boss.combo_left = if phase == 3 { 1 } else { 0 };
                        self.boss.tx = self.xs[ts];
                        self.boss.ty = self.ys[ts];
                        self.boss.angle = (self.boss.ty - self.boss.y).atan2(self.boss.tx - self.boss.x);
                    } else if self.boss.barrage_cd == 0 {
                        spawn_fan = true;
                        if phase >= 2 {
                            let n_rings = if phase == 3 { 4 } else { 3 };
                            for k in 0..n_rings {
                                let off_x = if k == 0 { 0.0 } else { (self.rng.f64() as f32 - 0.5) * 260.0 };
                                let off_y = if k == 0 { 0.0 } else { (self.rng.f64() as f32 - 0.5) * 260.0 };
                                spawn_zones.push((
                                    (self.xs[ts] + off_x).clamp(80.0, 9920.0),
                                    (self.ys[ts] + off_y).clamp(80.0, 9920.0),
                                ));
                            }
                        }
                        self.boss.barrage_cd = if phase == 3 { 52 } else if phase == 2 { 68 } else { 95 };
                    }
                }
            }
            1 => {
                if self.boss.state_ticks > 9 {
                    if let Some(ts) = target_slot {
                        self.boss.tx = self.xs[ts];
                        self.boss.ty = self.ys[ts];
                        self.boss.angle = (self.boss.ty - self.boss.y).atan2(self.boss.tx - self.boss.x);
                    }
                }
                self.boss.state_ticks = self.boss.state_ticks.saturating_sub(1);
                if self.boss.state_ticks == 0 {
                    self.boss.state = 2;
                    self.boss.state_ticks = if phase == 3 { 22 } else { 24 };
                }
            }
            2 => {
                let spd = if phase == 3 { 16.5 } else { 15.0 };
                self.boss.x = (self.boss.x + self.boss.angle.cos() * spd).clamp(100.0, 9900.0);
                self.boss.y = (self.boss.y + self.boss.angle.sin() * spd).clamp(100.0, 9900.0);
                self.boss.state_ticks = self.boss.state_ticks.saturating_sub(1);
                if self.boss.state_ticks == 0 {
                    if let Some(ts) = target_slot.filter(|_| self.boss.combo_left > 0) {
                        self.boss.combo_left -= 1;
                        self.boss.state = 1;
                        self.boss.state_ticks = 14;
                        self.boss.tx = self.xs[ts];
                        self.boss.ty = self.ys[ts];
                        self.boss.angle = (self.boss.ty - self.boss.y).atan2(self.boss.tx - self.boss.x);
                    } else {
                        self.boss.state = 0;
                        self.boss.attack_cd = if phase == 3 { 54 } else if phase == 2 { 68 } else { 82 };
                        if phase >= 2 {
                            spawn_fan = true;
                        }
                    }
                }
            }
            3 => {
                self.boss.angle += 0.08;
                self.boss.state_ticks = self.boss.state_ticks.saturating_sub(1);
                if self.boss.state_ticks == 0 {
                    self.boss.state = 0;
                    self.boss.attack_cd = 65;
                }
            }
            _ => {
                self.boss.state = 0;
            }
        }

        self.boss.update_spine();

        if spawn_fan {
            let n_bolts = if phase == 3 { 10 } else if phase == 2 { 6 } else { 4 };
            let base_a = self.boss.angle + ((tick as f32) * 0.13).sin() * 0.4;
            let spd = if phase == 3 { 9.5 } else { 7.8 };
            for k in 0..n_bolts {
                if self.boss_shots.len() >= 64 {
                    break;
                }
                let a = base_a + (k as f32) * (std::f32::consts::TAU / n_bolts as f32);
                self.boss_shots.push(BossShot {
                    owner_slot: usize::MAX,
                    x: self.boss.x + a.cos() * 26.0,
                    y: self.boss.y + a.sin() * 26.0,
                    vx: a.cos() * spd,
                    vy: a.sin() * spd,
                    ttl: 44,
                });
            }
        }
        for (zx, zy) in spawn_zones {
            if self.boss_zones.len() < 8 {
                self.boss_zones.push(HazardZone {
                    x: zx,
                    y: zy,
                    r: 68.0,
                    age: 0,
                    fuse: if phase == 3 { 22 } else { 26 },
                });
            }
        }

        // Check Boss <-> Local Player Body/Head Collisions (identical for every player!)
        let mut matador_by: Option<usize> = None;
        let mut eaten_players: Vec<usize> = Vec::new();
        let bx = self.boss.x;
        let by = self.boss.y;
        let lunging = self.boss.state == 2;
        let stunned = self.boss.state == 3;

        for &slot in &local {
            if !self.alive[slot] {
                continue;
            }
            let Some(p) = self.players[slot].as_ref() else { continue };
            if p.slither_dead {
                continue;
            }
            let (px, py) = (self.xs[slot], self.ys[slot]);
            let pr = slither_body_r(p.vortex_mass);

            // A) MATADOR CUT-OFF: Boss lunges face-first into player's BODY (index >= 2)!
            if lunging && matador_by.is_none() {
                let hit_r = pr + 22.0;
                let hit_r2 = hit_r * hit_r;
                for (si, &(sx, sy)) in p.slither_trail.iter().enumerate() {
                    if si < 2 {
                        continue;
                    }
                    let dx = bx - sx;
                    let dy = by - sy;
                    if dx * dx + dy * dy <= hit_r2 {
                        matador_by = Some(slot);
                        break;
                    }
                }
            }

            // B) Player HEAD crashes into Boss armored body/head (cap 2 passive crushes/tick)
            if !stunned
                && eaten_players.len() < 2
                && tick >= p.vortex_shield_until
                && matador_by != Some(slot)
            {
                let kill_r = BOSS_BODY_R + pr * 0.55;
                let kill_r2 = kill_r * kill_r;
                for &(sx, sy) in &self.boss.trail {
                    let dx = px - sx;
                    let dy = py - sy;
                    if dx * dx + dy * dy <= kill_r2 {
                        eaten_players.push(slot);
                        break;
                    }
                }
            }
        }
        self.arena_scratch = local;

        if let Some(mslot) = matador_by {
            self.boss.state = 3;
            self.boss.state_ticks = 52;
            self.damage_boss(Some(mslot), 220, 2, bx, by);
        }
        for victim in eaten_players {
            self.kill_slither(victim, None);
        }

        // Advance Boss & Player Venom Shots (spatial-grid lookup!)
        let mut boss_hits: Vec<(usize, u16, u8, f32, f32)> = Vec::new();
        let mut player_shot_hits: Vec<usize> = Vec::new();
        let mut hit_buf = std::mem::take(&mut self.arena_hits);
        let mut si = 0;
        while si < self.boss_shots.len() {
            let (is_boss_shot, owner_slot, sx, sy, expired) = {
                let s = &mut self.boss_shots[si];
                s.x = (s.x + s.vx).clamp(5.0, 9995.0);
                s.y = (s.y + s.vy).clamp(5.0, 9995.0);
                s.ttl = s.ttl.saturating_sub(1);
                (s.owner_slot == usize::MAX, s.owner_slot, s.x, s.y, s.ttl == 0)
            };
            let mut remove = expired;

            if !remove && is_boss_shot {
                self.nearby_slots(sx, sy, 36.0, 4, &mut hit_buf);
                for &slot in &hit_buf {
                    let Some(p) = self.players[slot].as_ref() else { continue };
                    if p.slither_dead || tick < p.vortex_shield_until {
                        continue;
                    }
                    let hr = slither_body_r(p.vortex_mass) + 12.0;
                    let dx = self.xs[slot] - sx;
                    let dy = self.ys[slot] - sy;
                    if dx * dx + dy * dy <= hr * hr {
                        player_shot_hits.push(slot);
                        remove = true;
                        break;
                    }
                }
            } else if !remove && self.boss.alive {
                let n_segs = self.boss.trail.len();
                for (bi, &(tx, ty)) in self.boss.trail.iter().enumerate() {
                    let dx = tx - sx;
                    let dy = ty - sy;
                    if dx * dx + dy * dy <= (BOSS_BODY_R + 14.0) * (BOSS_BODY_R + 14.0) {
                        let is_tail_core = bi + 5 >= n_segs;
                        let is_crit = self.boss.state == 3 || is_tail_core;
                        let dmg = if is_crit { 110 } else { 55 };
                        boss_hits.push((owner_slot, dmg, if is_crit { 1 } else { 0 }, sx, sy));
                        remove = true;
                        break;
                    }
                }
            }

            if remove {
                self.boss_shots.swap_remove(si);
            } else {
                si += 1;
            }
        }
        for (aslot, dmg, crit, hx, hy) in boss_hits {
            self.damage_boss(Some(aslot), dmg, crit, hx, hy);
        }
        for vslot in player_shot_hits {
            self.damage_player_from_boss(vslot, 0.25, 22.0);
        }

        // Advance Telegraphed Red Hazard Blast Zones (spatial-grid lookup!)
        let mut zone_hits: Vec<usize> = Vec::new();
        let mut zi = 0;
        while zi < self.boss_zones.len() {
            let detonate = {
                let z = &mut self.boss_zones[zi];
                z.age = z.age.saturating_add(1);
                z.age >= z.fuse
            };
            if detonate {
                let z = self.boss_zones.swap_remove(zi);
                self.nearby_slots(z.x, z.y, z.r, 16, &mut hit_buf);
                for &slot in &hit_buf {
                    let Some(p) = self.players[slot].as_ref() else { continue };
                    if !p.slither_dead && tick >= p.vortex_shield_until {
                        zone_hits.push(slot);
                    }
                }
            } else {
                zi += 1;
            }
        }
        self.arena_hits = hit_buf;
        for vslot in zone_hits {
            self.damage_player_from_boss(vslot, 0.35, 30.0);
        }
    }

    fn on_pulse(&mut self, slot: usize, boosting: u8) {
        let (x, y) = (self.xs[slot], self.ys[slot]);
        let mut drop_pos = None;
        if let Some(p) = self.players[slot].as_mut() {
            if !p.slither_dead {
                let want = boosting != 0 && p.vortex_mass > 15.0;
                p.slither_boosting = want;
                if want {
                    p.vortex_mass = (p.vortex_mass - 0.6).max(15.0);
                    record_trail_point(p, x, y);
                    drop_pos = p.slither_trail.back().copied();
                }
            }
        }
        if let Some((tx, ty)) = drop_pos {
            self.spawn_orb((tx, ty), (0.0, 0.0), 2, 0, 260);
        }
        self.refresh_flags(slot);
        self.send_profile(slot);
    }

    fn spawn_orb(&mut self, pos: (f32, f32), vel: (f32, f32), value: u16, kind: u8, ttl: u32) {
        if self.loot_orbs.len() >= VORTEX_MAX_ORBS {
            self.loot_orbs.swap_remove(0);
        }
        let id = self.next_orb_id;
        self.next_orb_id = self.next_orb_id.wrapping_add(1).max(1);
        self.loot_orbs.push(LootOrb {
            id,
            x: pos.0.clamp(25.0, 9975.0),
            y: pos.1.clamp(25.0, 9975.0),
            vx: vel.0,
            vy: vel.1,
            value,
            kind,
            ttl,
        });
    }

    fn spawn_hotspot_orb(&mut self) {
        let ang = self.rng.f64() * std::f64::consts::TAU;
        let dist = self.rng.f64().sqrt() * (core().hotspot.radius * 0.92);
        let x = self.hotspot.x as f32 + (ang.cos() * dist) as f32;
        let y = self.hotspot.y as f32 + (ang.sin() * dist) as f32;
        let roll = self.rng.f64();
        let (value, kind) = if roll < 0.12 {
            (22, 2)
        } else if roll < 0.42 {
            (9, 1)
        } else {
            (4, 0)
        };
        self.spawn_orb((x, y), (0.0, 0.0), value, kind, 600);
    }

    /// Stage a Store PA announcement delivered unreliably & identically to ALL players
    /// (zero reliable `bcast` queue churn, zero synchronized p99 burst!).
    fn broadcast_pa(&mut self, kind: u8, text: &str) {
        self.pa_seq = self.pa_seq.wrapping_add(1).max(1);
        self.pa_frame.clear();
        let a = begin(&mut self.pa_frame, S_PA);
        self.pa_frame.u8(kind).str(text);
        end(&mut self.pa_frame, a);
    }

    /// Shared per-tick Arena simulation (Orbs + APEX LEVIATHAN Boss + shared snapshots).
    /// Runs identically for every player via spatial grid queries (`O(local)`).
    fn step_arena(&mut self) {
        let tick = self.tick;
        if self.online == 0 {
            return;
        }

        // 1. Spawn Hotspot Pit super-pellets
        if tick.is_multiple_of(16) && self.loot_orbs.len() < 32 {
            self.spawn_hotspot_orb();
        }

        // 2. Advance Loot Orbs & check spatial-grid pickup (identical for all players!)
        let mut hit_buf = std::mem::take(&mut self.arena_hits);
        let mut oi = 0;
        while oi < self.loot_orbs.len() {
            let (ox, oy, val, kind, expired) = {
                let orb = &mut self.loot_orbs[oi];
                orb.x = (orb.x + orb.vx).clamp(15.0, 9985.0);
                orb.y = (orb.y + orb.vy).clamp(15.0, 9985.0);
                orb.vx *= 0.80;
                orb.vy *= 0.80;
                orb.ttl = orb.ttl.saturating_sub(1);
                (orb.x, orb.y, orb.value, orb.kind, orb.ttl == 0)
            };
            let mut eaten_by = None;
            if !expired {
                self.nearby_slots(ox, oy, 32.0, 4, &mut hit_buf);
                for &slot in &hit_buf {
                    let Some(p) = self.players[slot].as_ref() else { continue };
                    if p.slither_dead {
                        continue;
                    }
                    let eat_r = slither_body_r(p.vortex_mass) + 14.0;
                    let dx = self.xs[slot] - ox;
                    let dy = self.ys[slot] - oy;
                    if dx * dx + dy * dy <= eat_r * eat_r {
                        eaten_by = Some(slot);
                        break;
                    }
                }
            }
            if let Some(slot) = eaten_by {
                self.loot_orbs.swap_remove(oi);
                let new_mass = if let Some(p) = self.players[slot].as_mut() {
                    p.vortex_mass = (p.vortex_mass + val as f32).min(SLITHER_MAX_LEN);
                    p.cash += (val as u64).max(1);
                    p.cart_tier = tier_for_unbanked(p.unbanked).max(vortex_visual_tier(p.vortex_mass));
                    p.vortex_mass
                } else {
                    0.0
                };
                let id = self.ids[slot];
                self.refresh_flags(slot);
                if new_mass >= 25.0 {
                    self.note_top(slot);
                }
                self.send_event(slot, EV_ORB_PICKUP, id, id, val as u64, kind);
            } else if expired {
                self.loot_orbs.swap_remove(oi);
            } else {
                oi += 1;
            }
        }
        self.arena_hits = hit_buf;

        // 3. Step APEX LEVIATHAN Raid Boss (identical for all players!)
        self.step_boss();

        // 4. Refresh #1 King from `top_slots`
        let mut best_id = 0u32;
        let mut best_len = 0.0f32;
        for &slot in &self.top_slots {
            if !self.alive.get(slot).copied().unwrap_or(false) {
                continue;
            }
            if let Some(p) = self.players[slot].as_ref() {
                if !p.slither_dead && p.vortex_mass > best_len {
                    best_len = p.vortex_mass;
                    best_id = self.ids[slot];
                }
            }
        }
        if best_id != 0 {
            self.vortex_king_id = best_id;
        }

        // 5. Pre-encode ONE compact shared `boss_frame` every 4 ticks (delivered at 2.5 Hz
        //    within 360u of Boss + 0.1 Hz staggered global beacon on the unreliable lane!).
        if (tick & 3) == 0 {
            self.encode_boss_frame();
        }

        // 6. Pre-encode ONE shared Top-6 Leaderboard every 200 ticks (10s); delivered identically
        //    to ALL players on the unreliable lane staggered 1/200th per tick (zero p99 burst!).
        if tick == 0 || tick.is_multiple_of(200) {
            self.encode_leaderboard_frame();
        }
    }

    fn encode_boss_frame(&mut self) {
        self.boss_frame.clear();
        let king_pos = if let Some(&ks) = self.id_slot.get(&self.vortex_king_id) {
            let len = self.players[ks].as_ref().map(|p| p.vortex_mass).unwrap_or(0.0);
            (self.vortex_king_id, self.xs[ks], self.ys[ks], len)
        } else {
            (0u32, 0.0f32, 0.0f32, 0.0f32)
        };
        let (ax, ay) = if self.boss.alive {
            (self.boss.x, self.boss.y)
        } else {
            (self.hotspot.x as f32, self.hotspot.y as f32)
        };
        let rel_i16 = |v: f32, base: f32| -> u16 { (v - base).round().clamp(-32000.0, 32000.0) as i16 as u16 };

        let mut orbs_out: Vec<(u32, u16, u16, u16, u8)> = Vec::with_capacity(10);
        for o in &self.loot_orbs {
            let dx = o.x - ax;
            let dy = o.y - ay;
            if dx * dx + dy * dy <= 450.0 * 450.0 {
                orbs_out.push((o.id, rel_i16(o.x, ax), rel_i16(o.y, ay), o.value, o.kind));
                if orbs_out.len() >= 10 {
                    break;
                }
            }
        }

        let boss_alive = self.boss.alive;
        let boss_pts: Vec<(u16, u16)> = if boss_alive && !self.boss.trail.is_empty() {
            let n = self.boss.trail.len();
            let take = n.min(12);
            let mut out = Vec::with_capacity(take);
            for k in 0..take {
                let idx = if take == 1 { 0 } else { (k * (n - 1)) / (take - 1) };
                let (px, py) = self.boss.trail[idx];
                out.push((rel_i16(px, self.boss.x), rel_i16(py, self.boss.y)));
            }
            out
        } else {
            Vec::new()
        };

        let shots_take = self.boss_shots.len().min(8);
        let zones_take = self.boss_zones.len().min(4);

        let a = begin(&mut self.boss_frame, S_VORTEX_STATE);
        self.boss_frame.u32(king_pos.0).f32(king_pos.1).f32(king_pos.2).f32(king_pos.3);
        self.boss_frame.u8(0); // All rival snakes come from core S_STATE identically!
        self.boss_frame.f32(ax).f32(ay);
        self.boss_frame.u8(orbs_out.len() as u8);
        for (oid, dx, dy, val, kind) in orbs_out {
            self.boss_frame.u32(oid).u16(dx).u16(dy).u16(val).u8(kind);
        }
        self.boss_frame.u8(if boss_alive { 1 } else { 0 });
        if boss_alive {
            self.boss_frame
                .u8(self.boss.level)
                .u8(self.boss.phase)
                .u8(self.boss.state)
                .u16(self.boss.hp)
                .u16(self.boss.max_hp)
                .f32(self.boss.x)
                .f32(self.boss.y)
                .f32(self.boss.angle)
                .u16(rel_i16(self.boss.tx, self.boss.x))
                .u16(rel_i16(self.boss.ty, self.boss.y))
                .u8(boss_pts.len() as u8);
            for (dx, dy) in boss_pts {
                self.boss_frame.u16(dx).u16(dy);
            }
        }
        self.boss_frame.u8(shots_take as u8);
        for s in self.boss_shots.iter().take(shots_take) {
            self.boss_frame
                .u8(if s.owner_slot == usize::MAX { 1 } else { 0 })
                .u16(rel_i16(s.x, ax))
                .u16(rel_i16(s.y, ay));
        }
        self.boss_frame.u8(zones_take as u8);
        for z in self.boss_zones.iter().take(zones_take) {
            let pct = ((z.age as u32 * 100) / (z.fuse.max(1) as u32)).min(100) as u8;
            self.boss_frame
                .u16(rel_i16(z.x, ax))
                .u16(rel_i16(z.y, ay))
                .u8((z.r.round().clamp(1.0, 255.0)) as u8)
                .u8(pct);
        }
        end(&mut self.boss_frame, a);
    }

    fn encode_leaderboard_frame(&mut self) {
        self.lb_frame.clear();
        let mut board: Vec<(u32, u32, u16, u16, String)> = Vec::with_capacity(self.top_slots.len());
        for &slot in &self.top_slots {
            if !self.alive.get(slot).copied().unwrap_or(false) {
                continue;
            }
            if let Some(p) = self.players[slot].as_ref() {
                if !p.slither_dead {
                    board.push((
                        self.ids[slot],
                        p.vortex_mass as u32,
                        p.vortex_kills,
                        p.vortex_hue,
                        self.names[slot].clone(),
                    ));
                }
            }
        }
        board.sort_unstable_by_key(|b| std::cmp::Reverse(b.1));
        board.truncate(6);
        let online = self.online as u32;
        let a = begin(&mut self.lb_frame, S_LEADERBOARD);
        self.lb_frame.u32(online).u8(board.len() as u8);
        for (id, len, kills, skin, name) in board {
            self.lb_frame.u32(id).u32(len).u16(kills).u16(skin).str(&name);
        }
        end(&mut self.lb_frame, a);
    }

    // ------------------------------------------------------------ simulation

    /// Advance the Flash Sale hotspot at the start of any period-boundary tick
    /// (before `drain()` / `add_player()` so joins on tick `1200 * k` receive
    /// the exact new period's hotspot; existing players receive it staggered across
    /// 4 light `nearby()` ticks = 0..150 ms, eliminating the 60s broadcast burst!).
    pub fn advance_hotspot(&mut self) {
        let tick = self.tick;
        let k = (tick / core().hotspot.every_ticks) as u64;
        if k != self.hotspot_k {
            self.hotspot.seek(k, &self.map);
            self.hotspot_k = k;
            self.encode_hotspot_frame();
        }
    }

    pub fn simulate(&mut self) {
        let tick = self.tick;
        let n = self.alive.len();
        let workers = self.pool.size();
        if workers <= 1 || n < 512 {
            for slot in 0..n {
                if !self.alive[slot] {
                    continue;
                }
                let (dx, dy) = self.dirs[slot];
                if dx != 0.0 || dy != 0.0 {
                    let (ox, oy) = (self.xs[slot], self.ys[slot]);
                    let (nx, ny) = step_terrain(&self.map, ox, oy, dx, dy, self.layers[slot]);
                    if nx != ox || ny != oy {
                        self.xs[slot] = nx;
                        self.ys[slot] = ny;
                        self.last_moved_tick[slot] = tick;
                    }
                }
                if self.flags[slot] & FLAG_BUSTED != 0 {
                    if let Some(p) = self.players[slot].as_ref() {
                        if tick >= p.busted_until {
                            self.flags[slot] &= !FLAG_BUSTED;
                        }
                    }
                }
            }
            return;
        }

        let map = &self.map;
        let alive = &self.alive;
        let dirs = &self.dirs;
        let layers = &self.layers;
        let players = &self.players;
        let xs_ptr = MutPtr(self.xs.as_mut_ptr());
        let ys_ptr = MutPtr(self.ys.as_mut_ptr());
        let fl_ptr = MutPtr(self.flags.as_mut_ptr());
        let mv_ptr = MutPtr(self.last_moved_tick.as_mut_ptr());

        self.pool.run(&|w| {
            let start = (n * w) / workers;
            let end = (n * (w + 1)) / workers;
            if start >= end {
                return;
            }
            let len = end - start;
            // SAFETY: workers receive strictly disjoint `[start..end)` partitions of `0..n`.
            let xs = unsafe { xs_ptr.slice(start, len) };
            let ys = unsafe { ys_ptr.slice(start, len) };
            let flags = unsafe { fl_ptr.slice(start, len) };
            let moved = unsafe { mv_ptr.slice(start, len) };
            for i in 0..len {
                let slot = start + i;
                if !alive[slot] {
                    continue;
                }
                let (dx, dy) = dirs[slot];
                if dx != 0.0 || dy != 0.0 {
                    let (ox, oy) = (xs[i], ys[i]);
                    let (nx, ny) = step_terrain(map, ox, oy, dx, dy, layers[slot]);
                    if nx != ox || ny != oy {
                        xs[i] = nx;
                        ys[i] = ny;
                        moved[i] = tick;
                    }
                }
                if flags[i] & FLAG_BUSTED != 0 {
                    if let Some(p) = players[slot].as_ref() {
                        if tick >= p.busted_until {
                            flags[i] &= !FLAG_BUSTED;
                        }
                    }
                }
            }
        });
    }

    pub fn rebuild_grid(&mut self) {
        let tick = self.tick;
        let n = self.alive.len();
        let has_prev4 = tick >= 4;
        let (cur_hist, prev4) = self.history.prepare_cur_and_prev4(n, has_prev4);
        self.grid.prepare_rebuild(
            tick,
            &self.alive,
            &self.ids,
            &self.xs,
            &self.ys,
            &self.join_tick,
            &self.last_moved_tick,
            prev4,
        );
        let scatter = self.grid.scatter_ptrs();
        let workers = self.pool.size();
        let hist_ptr = MutPtr(cur_hist.as_mut_ptr());
        if workers <= 1 || n < 512 {
            // SAFETY: single-threaded full-range scatter across `[0..n)`.
            unsafe {
                scatter.scatter_range(
                    0,
                    n,
                    tick,
                    &self.alive,
                    &self.ids,
                    &self.xs,
                    &self.ys,
                    &self.flags,
                    &self.join_tick,
                    &self.last_moved_tick,
                    prev4,
                    hist_ptr.0,
                );
            }
        } else {
            let alive = &self.alive;
            let ids = &self.ids;
            let xs = &self.xs;
            let ys = &self.ys;
            let flags = &self.flags;
            let join_tick = &self.join_tick;
            let last_moved_tick = &self.last_moved_tick;
            self.pool.run(&|w| {
                let start = (n * w) / workers;
                let end = (n * (w + 1)) / workers;
                if start >= end {
                    return;
                }
                // SAFETY: disjoint `[start..end)` slot partitions map to mathematically unique
                // `dst = meta[cell].start + local_rank[i]` entries and disjoint `hist_ptr[start..end)`.
                unsafe {
                    scatter.scatter_range(
                        start,
                        end,
                        tick,
                        alive,
                        ids,
                        xs,
                        ys,
                        flags,
                        join_tick,
                        last_moved_tick,
                        prev4,
                        hist_ptr.as_ptr(),
                    );
                }
            });
        }
        self.grid.pack_moved_bits();
        self.step_arena();
    }

    /// Zero-spike staggered Morton 2D Z-order sort: sorts ONE socket every 4 ticks
    /// (`(tick & 3) == 0`, full rotation every 64 ticks = 3.2 s), eliminating the
    /// synchronized 32-tick all-ports sort spike while preserving L1/L2 locality!
    fn maybe_morton_sort(&mut self) {
        if (self.tick & 3) != 0 || self.sock_views.is_empty() {
            return;
        }
        let sock_idx = ((self.tick >> 2) as usize) % self.sock_views.len();
        let list = &mut self.sock_views[sock_idx];
        if list.len() <= 1 {
            return;
        }
        let slot_cell = &self.grid.slot_cell;
        list.sort_unstable_by_key(|&(slot, _)| {
            let cell = slot_cell[slot] as usize;
            morton2d((cell % GRID_DIM) as u32, (cell / GRID_DIM) as u32)
        });
        for (idx, &(slot, _)) in list.iter().enumerate() {
            self.view_loc[slot] = (sock_idx, idx);
        }
    }

    /// Exclusive whole-socket fan-out on custom `Pool` with Graham LPT descending-weight
    /// socket scheduling and L3-hot pipelined `sendmmsg(64)` + socket-level `UDP_SEGMENT` GSO.
    pub fn fanout(&mut self, stats: &NetStats) -> u64 {
        let bcast = std::mem::take(&mut self.bcast);
        let bchunks = chunk_broadcast(&bcast);
        let nsocks = self.sock_views.len();
        if nsocks == 0 || self.online == 0 {
            return 0;
        }

        self.maybe_morton_sort();

        // Group-disjoint Wave-0 / Wave-1 4-phase LPT port scheduling (zero heap allocations):
        // `TxPipeline` assigns port `p` to sender thread `g = p % ng`. Sorting globally by weight
        // can hand two heavy ports in the same `tx-g` group to Wave 0 while another `tx-h` sits idle!
        // Instead, dispatch Wave 0 = heaviest port of each `tx-g` group (descending by group total),
        // then Wave 1 = sibling port of each group -> 100% 8-way TX pipeline overlap from block 1!
        let phase = (self.tick & 3) as usize;
        let phase_bytes = &self.sock_phase_bytes;
        let sock_views = &self.sock_views;
        let ng = udp::PIPE_SENDERS.min(nsocks).max(1);
        let weight = |p: usize| (phase_bytes[p][phase], sock_views[p].len());
        if nsocks <= 32 {
            let mut g_order = [0usize; udp::PIPE_SENDERS];
            let mut g_sum = [(0u64, 0usize); udp::PIPE_SENDERS];
            let mut g_ports = [[0usize; 4]; udp::PIPE_SENDERS];
            let mut g_lens = [0usize; udp::PIPE_SENDERS];
            let mut max_depth = 0usize;
            for g in 0..ng {
                g_order[g] = g;
                let mut len = 0usize;
                let mut p = g;
                let (mut sb, mut sn) = (0u64, 0usize);
                while p < nsocks {
                    g_ports[g][len] = p;
                    len += 1;
                    sb += phase_bytes[p][phase];
                    sn += sock_views[p].len();
                    p += ng;
                }
                g_ports[g][..len].sort_unstable_by_key(|&b| std::cmp::Reverse(weight(b)));
                g_lens[g] = len;
                g_sum[g] = (sb, sn);
                max_depth = max_depth.max(len);
            }
            g_order[..ng].sort_unstable_by_key(|&b| std::cmp::Reverse(g_sum[b]));
            self.sock_order.clear();
            let mut wave = 0usize;
            while wave < max_depth {
                for &g in &g_order[..ng] {
                    if wave < g_lens[g] {
                        self.sock_order.push(g_ports[g][wave]);
                    }
                }
                wave += 1;
            }
        } else {
            self.sock_order.sort_unstable_by_key(|&b| std::cmp::Reverse(weight(b)));
        }
        let sock_order = &self.sock_order;
        let sock_bytes_ptr = MutPtr(self.sock_phase_bytes.as_mut_ptr());

        // Sticky async once `TxPipeline` starts (prevents concurrent sync+async sends on the
        // same UDP socket if `online` dips across the 512 <-> 511 boundary during churn!).
        let use_async = self.online >= 512 || self.tx_pipe.is_started();
        if use_async {
            self.tx_pipe.ensure_started();
        }
        let tx_pipe = &self.tx_pipe;

        let (boss_x, boss_y) = if self.boss.alive {
            (self.boss.x, self.boss.y)
        } else {
            (self.hotspot.x as f32, self.hotspot.y as f32)
        };

        let ctx = FanCtx {
            tick: self.tick,
            alive: &self.alive,
            ids: &self.ids,
            xs: &self.xs,
            ys: &self.ys,
            flags: &self.flags,
            layers: &self.layers,
            move_seq: &self.move_seq,
            join_tick: &self.join_tick,
            info_frames: &self.info_frames,
            info_lens: &self.info_lens,
            chats: &self.chats,
            chat_speakers: &self.chat_speakers,
            grid: &self.grid,
            history: &self.history,
            bchunks: &bchunks,
            hotspot_k: self.hotspot_k,
            hotspot_frame: &self.hotspot_frame,
            boss_frame: &self.boss_frame,
            lb_frame: &self.lb_frame,
            pa_frame: &self.pa_frame,
            pa_seq: self.pa_seq,
            boss_x,
            boss_y,
        };

        let views_ptr = ViewListsPtr(self.sock_views.as_mut_ptr());
        let worker_scratch = &self.worker_scratch;
        let next_sock = AtomicUsize::new(0);
        let total_bytes = AtomicU64::new(0);

        self.pool.run(&|worker_idx| {
            // SAFETY: each worker exclusively accesses its own `worker_scratch[worker_idx]`,
            // and `next_sock.fetch_add(1)` hands out strictly disjoint sockets `sock_order[0..nsocks]`
            // (guaranteeing 1-writer-per-socket zero `sk_lock` contention!).
            let ws = unsafe { &mut *worker_scratch[worker_idx].0.get() };
            let mut local_bytes = 0u64;
            loop {
                let ord_idx = next_sock.fetch_add(1, Ordering::Relaxed);
                if ord_idx >= nsocks {
                    break;
                }
                let sock_idx = sock_order[ord_idx];
                let slice = unsafe { views_ptr.socket_slice(sock_idx) };
                if slice.is_empty() {
                    // SAFETY: `sock_idx` is exclusively owned by this worker for this tick.
                    unsafe { sock_bytes_ptr.slice(sock_idx, 1)[0][phase] = 0 };
                    continue;
                }
                ws.tx.begin_port(sock_idx, use_async, tx_pipe, stats);
                let mut port_bytes = 0u64;

                let tick_mod200 = (ctx.tick % 200) as u8;
                let want_bcast200 = if tick_mod200 == 0 { 0 } else { 200 - tick_mod200 };
                let want_bcast100 = want_bcast200 % 100;
                let tick_le = ctx.tick.to_le_bytes();

                for (slot, view) in slice.iter_mut() {
                    let v = *slot;
                    if view.session.as_ref().unwrap().kill.load(Ordering::Relaxed) {
                        view.events.clear();
                        view.rel_out.clear();
                        continue;
                    }
                    let is_first = view.survey_tick == NONE;
                    build_view(v, view, &ctx, ws);

                    // 4-tick staggered reliable S_HOTSPOT delivery on light `nearby()` ticks
                    // (0..150 ms after jump, 13x faster than the 2s rule; kills the 60s burst!).
                    // Stamp `ctx.tick` into bytes `[3..7]` to satisfy docs/PROTOCOL.md strictly.
                    if view.last_hotspot_k < ctx.hotspot_k
                        && (is_first || ((ctx.tick.wrapping_add(view.survey_phase as u32)) & 3) == 1)
                    {
                        debug_assert_eq!(ctx.hotspot_frame.len(), 19);
                        let mut hf = [0u8; 19];
                        hf.copy_from_slice(ctx.hotspot_frame);
                        hf[3..7].copy_from_slice(&tick_le);
                        view.rel_out.extend_from_slice(&hf);
                        view.last_hotspot_k = ctx.hotspot_k;
                    }

                    // Deliver compact `boss_frame`, `lb_frame`, and `pa_frame` on the UNRELIABLE
                    // snapshot lane identically to ALL players (bots & humans):
                    // - initial join tick (`is_first`): immediate boss + leaderboard snapshot
                    // - near Boss (<= 360u) on every 2nd survey (2.5 Hz): live boss arena updates
                    // - staggered 1/200th per tick (`bcast_phase`): 0.1 Hz global leaderboard + boss beacon
                    // - staggered 1/100th per tick when a new PA announcement arrives!
                    let need_lb = is_first || view.bcast_phase == want_bcast200;
                    let need_boss = !ctx.boss_frame.is_empty()
                        && (is_first
                            || need_lb
                            || (view.survey_tick == ctx.tick
                                && ((ctx.tick.wrapping_add(view.survey_phase as u32)) & 7) == 0
                                && {
                                    let dx = ctx.xs[v] - ctx.boss_x;
                                    let dy = ctx.ys[v] - ctx.boss_y;
                                    dx * dx + dy * dy <= BOSS_VIEW_RANGE2
                                }));
                    let need_pa = view.pa_seq_seen != ctx.pa_seq
                        && !ctx.pa_frame.is_empty()
                        && (view.bcast_phase == want_bcast100 || view.bcast_phase == want_bcast100 + 100);
                    if need_pa {
                        view.pa_seq_seen = ctx.pa_seq;
                    }
                    let extra_boss = if need_boss { ctx.boss_frame } else { &[] };
                    let extra_lb = if need_lb { ctx.lb_frame } else { &[] };
                    let extra_pa = if need_pa { ctx.pa_frame } else { &[] };
                    let sess = view.session.as_ref().unwrap();
                    port_bytes += udp::send_tick(
                        sess,
                        &mut view.tx,
                        &mut ws.tx,
                        tx_pipe,
                        &view.events,
                        ctx.bchunks,
                        &view.rel_out,
                        extra_boss,
                        extra_lb,
                        extra_pa,
                        &ws.spans,
                        ws.row_count,
                        &ctx.grid.recs_bytes,
                        ctx.tick,
                        ctx.move_seq[v],
                        ctx.xs[v],
                        ctx.ys[v],
                        ctx.flags[v],
                        ctx.layers[v],
                        stats,
                    );
                    view.events.clear();
                    view.rel_out.clear();
                }
                ws.tx.end_port(tx_pipe, stats);
                // SAFETY: `sock_idx` is exclusively owned by this worker for this tick.
                unsafe { sock_bytes_ptr.slice(sock_idx, 1)[0][phase] = port_bytes };
                local_bytes += port_bytes;
            }
            total_bytes.fetch_add(local_bytes, Ordering::Relaxed);
        });

        total_bytes.load(Ordering::Relaxed)
    }

    pub fn end_tick(&mut self) {
        if !self.chats.is_empty() {
            for &(sp, _) in &self.chat_speakers {
                self.chat_idx[sp] = NONE;
            }
            self.chats.clear();
            self.chat_speakers.clear();
        }
        self.bcast.clear();
        self.tick += 1;
        self.history.begin_tick();
    }
}

#[inline]
fn tier_for_unbanked(val: u64) -> u8 {
    if val >= 10_000 {
        5
    } else if val >= 1_000 {
        4
    } else if val >= 100 {
        3
    } else if val >= 25 {
        2
    } else if val >= 5 {
        1
    } else {
        0
    }
}

#[inline(always)]
fn push_mask_spans(ws: &mut WorkerScratch, base: u32, mut mask: u32) {
    while mask != 0 {
        let s = mask.trailing_zeros();
        let shifted = mask >> s;
        let run = shifted.trailing_ones();
        ws.push_span(base + s, base + s + run);
        mask ^= (!0u32 >> (32 - run)) << s;
    }
}

/// Computes a bitmask of players `i in 0..len` (`len <= 32`) with `(px[i]-vx)^2 + (py[i]-vy)^2 <= r2`.
/// Uses 16-wide AVX-512F on Ice Lake, 8-wide AVX2+FMA on x86_64, and 4-wide NEON FMA on Apple Silicon.
#[inline(always)]
fn dist_le_mask32(px: &[f32], py: &[f32], len: usize, vx: f32, vy: f32, r2: f32) -> u32 {
    debug_assert!(len <= 32 && px.len() >= len && py.len() >= len);
    #[cfg(all(target_arch = "x86_64", target_feature = "avx512f"))]
    unsafe {
        return dist_le_mask32_avx512(px, py, len, vx, vy, r2);
    }
    #[cfg(all(target_arch = "x86_64", target_feature = "avx2", not(target_feature = "avx512f")))]
    unsafe {
        return dist_le_mask32_avx2(px, py, len, vx, vy, r2);
    }
    #[cfg(all(target_arch = "x86_64", not(target_feature = "avx2")))]
    {
        if std::arch::is_x86_feature_detected!("avx2") {
            return unsafe { dist_le_mask32_avx2(px, py, len, vx, vy, r2) };
        }
    }
    #[cfg(all(target_arch = "aarch64", target_feature = "neon"))]
    unsafe {
        return dist_le_mask32_neon(px, py, len, vx, vy, r2);
    }
    #[allow(unreachable_code)]
    {
        let mut mask = 0u32;
        for i in 0..len {
            let dx = px[i] - vx;
            let dy = py[i] - vy;
            if dx * dx + dy * dy <= r2 {
                mask |= 1u32 << i;
            }
        }
        mask
    }
}

/// Fused single-pass SIMD dual-radius mask against `center`: returns `(mask_le_r1_sq, mask_le_r2_sq)`
/// for `i in 0..len` (`len <= 32`), loading `px`/`py` from L1 only ONCE per chunk!
#[inline(always)]
fn dist_dual_mask32(px: &[f32], py: &[f32], len: usize, cx: f32, cy: f32, r1_sq: f32, r2_sq: f32) -> (u32, u32) {
    debug_assert!(len <= 32 && px.len() >= len && py.len() >= len);
    #[cfg(all(target_arch = "x86_64", target_feature = "avx512f"))]
    unsafe {
        return dist_dual_mask32_avx512(px, py, len, cx, cy, r1_sq, r2_sq);
    }
    #[cfg(all(target_arch = "x86_64", target_feature = "avx2", not(target_feature = "avx512f")))]
    unsafe {
        return dist_dual_mask32_avx2(px, py, len, cx, cy, r1_sq, r2_sq);
    }
    #[cfg(all(target_arch = "x86_64", not(target_feature = "avx2")))]
    {
        if std::arch::is_x86_feature_detected!("avx2") {
            return unsafe { dist_dual_mask32_avx2(px, py, len, cx, cy, r1_sq, r2_sq) };
        }
    }
    #[cfg(all(target_arch = "aarch64", target_feature = "neon"))]
    unsafe {
        return dist_dual_mask32_neon(px, py, len, cx, cy, r1_sq, r2_sq);
    }
    #[allow(unreachable_code)]
    {
        let (mut m1, mut m2) = (0u32, 0u32);
        for i in 0..len {
            let dx = px[i] - cx;
            let dy = py[i] - cy;
            let d2 = dx * dx + dy * dy;
            if d2 <= r1_sq {
                m1 |= 1u32 << i;
            }
            if d2 <= r2_sq {
                m2 |= 1u32 << i;
            }
        }
        (m1, m2)
    }
}

/// Fused single-pass SIMD triple-mask for `survey()` mixed perimeter cells:
/// loads `px`/`py` from L1 ONCE and simultaneously computes `(cur_in, prev_safe, prev_poss)`
/// against `(vx, vy, r_cur_sq)` and `(cx, cy, r_safe_sq, r_poss_sq)`!
#[allow(clippy::too_many_arguments)]
#[inline(always)]
fn dist_triple_mask32(
    px: &[f32],
    py: &[f32],
    len: usize,
    vx: f32,
    vy: f32,
    r_cur_sq: f32,
    cx: f32,
    cy: f32,
    r_safe_sq: f32,
    r_poss_sq: f32,
) -> (u32, u32, u32) {
    debug_assert!(len <= 32 && px.len() >= len && py.len() >= len);
    #[cfg(all(target_arch = "x86_64", target_feature = "avx512f"))]
    unsafe {
        return dist_triple_mask32_avx512(px, py, len, vx, vy, r_cur_sq, cx, cy, r_safe_sq, r_poss_sq);
    }
    #[cfg(all(target_arch = "x86_64", target_feature = "avx2", not(target_feature = "avx512f")))]
    unsafe {
        return dist_triple_mask32_avx2(px, py, len, vx, vy, r_cur_sq, cx, cy, r_safe_sq, r_poss_sq);
    }
    #[cfg(all(target_arch = "x86_64", not(target_feature = "avx2")))]
    {
        if std::arch::is_x86_feature_detected!("avx2") {
            return unsafe {
                dist_triple_mask32_avx2(px, py, len, vx, vy, r_cur_sq, cx, cy, r_safe_sq, r_poss_sq)
            };
        }
    }
    #[cfg(all(target_arch = "aarch64", target_feature = "neon"))]
    unsafe {
        return dist_triple_mask32_neon(px, py, len, vx, vy, r_cur_sq, cx, cy, r_safe_sq, r_poss_sq);
    }
    #[allow(unreachable_code)]
    {
        let (mut m0, mut m1, mut m2) = (0u32, 0u32, 0u32);
        for i in 0..len {
            let x = px[i];
            let y = py[i];
            let dx0 = x - vx;
            let dy0 = y - vy;
            if dx0 * dx0 + dy0 * dy0 <= r_cur_sq {
                m0 |= 1u32 << i;
            }
            let dx1 = x - cx;
            let dy1 = y - cy;
            let d2 = dx1 * dx1 + dy1 * dy1;
            if d2 <= r_safe_sq {
                m1 |= 1u32 << i;
            }
            if d2 <= r_poss_sq {
                m2 |= 1u32 << i;
            }
        }
        (m0, m1, m2)
    }
}

#[cfg(all(target_arch = "x86_64", target_feature = "avx512f"))]
#[target_feature(enable = "avx512f")]
unsafe fn dist_le_mask32_avx512(px: &[f32], py: &[f32], len: usize, vx: f32, vy: f32, r2: f32) -> u32 {
    use std::arch::x86_64::*;
    let vvx = _mm512_set1_ps(vx);
    let vvy = _mm512_set1_ps(vy);
    let vr2 = _mm512_set1_ps(r2);
    let mut mask = 0u32;
    let mut i = 0usize;
    let pxp = px.as_ptr();
    let pyp = py.as_ptr();
    while i + 16 <= len {
        let dx = _mm512_sub_ps(_mm512_loadu_ps(pxp.add(i)), vvx);
        let dy = _mm512_sub_ps(_mm512_loadu_ps(pyp.add(i)), vvy);
        let d2 = _mm512_add_ps(_mm512_mul_ps(dx, dx), _mm512_mul_ps(dy, dy));
        mask |= (_mm512_cmp_ps_mask::<_CMP_LE_OQ>(d2, vr2) as u32) << i;
        i += 16;
    }
    if i < len {
        let tail_k = ((1u32 << (len - i)) - 1) as __mmask16;
        let dx = _mm512_sub_ps(_mm512_maskz_loadu_ps(tail_k, pxp.add(i)), vvx);
        let dy = _mm512_sub_ps(_mm512_maskz_loadu_ps(tail_k, pyp.add(i)), vvy);
        let d2 = _mm512_add_ps(_mm512_mul_ps(dx, dx), _mm512_mul_ps(dy, dy));
        mask |= (_mm512_mask_cmp_ps_mask::<_CMP_LE_OQ>(tail_k, d2, vr2) as u32) << i;
    }
    mask
}

#[cfg(all(target_arch = "x86_64", target_feature = "avx512f"))]
#[target_feature(enable = "avx512f")]
unsafe fn dist_dual_mask32_avx512(
    px: &[f32],
    py: &[f32],
    len: usize,
    cx: f32,
    cy: f32,
    r1_sq: f32,
    r2_sq: f32,
) -> (u32, u32) {
    use std::arch::x86_64::*;
    let vcx = _mm512_set1_ps(cx);
    let vcy = _mm512_set1_ps(cy);
    let vr1 = _mm512_set1_ps(r1_sq);
    let vr2 = _mm512_set1_ps(r2_sq);
    let (mut m1, mut m2) = (0u32, 0u32);
    let mut i = 0usize;
    let pxp = px.as_ptr();
    let pyp = py.as_ptr();
    while i + 16 <= len {
        let dx = _mm512_sub_ps(_mm512_loadu_ps(pxp.add(i)), vcx);
        let dy = _mm512_sub_ps(_mm512_loadu_ps(pyp.add(i)), vcy);
        let d2 = _mm512_add_ps(_mm512_mul_ps(dx, dx), _mm512_mul_ps(dy, dy));
        m1 |= (_mm512_cmp_ps_mask::<_CMP_LE_OQ>(d2, vr1) as u32) << i;
        m2 |= (_mm512_cmp_ps_mask::<_CMP_LE_OQ>(d2, vr2) as u32) << i;
        i += 16;
    }
    if i < len {
        let tail_k = ((1u32 << (len - i)) - 1) as __mmask16;
        let dx = _mm512_sub_ps(_mm512_maskz_loadu_ps(tail_k, pxp.add(i)), vcx);
        let dy = _mm512_sub_ps(_mm512_maskz_loadu_ps(tail_k, pyp.add(i)), vcy);
        let d2 = _mm512_add_ps(_mm512_mul_ps(dx, dx), _mm512_mul_ps(dy, dy));
        m1 |= (_mm512_mask_cmp_ps_mask::<_CMP_LE_OQ>(tail_k, d2, vr1) as u32) << i;
        m2 |= (_mm512_mask_cmp_ps_mask::<_CMP_LE_OQ>(tail_k, d2, vr2) as u32) << i;
    }
    (m1, m2)
}

#[cfg(all(target_arch = "x86_64", target_feature = "avx512f"))]
#[target_feature(enable = "avx512f")]
#[allow(clippy::too_many_arguments)]
unsafe fn dist_triple_mask32_avx512(
    px: &[f32],
    py: &[f32],
    len: usize,
    vx: f32,
    vy: f32,
    r_cur_sq: f32,
    cx: f32,
    cy: f32,
    r_safe_sq: f32,
    r_poss_sq: f32,
) -> (u32, u32, u32) {
    use std::arch::x86_64::*;
    let vvx = _mm512_set1_ps(vx);
    let vvy = _mm512_set1_ps(vy);
    let vrc = _mm512_set1_ps(r_cur_sq);
    let vcx = _mm512_set1_ps(cx);
    let vcy = _mm512_set1_ps(cy);
    let vrs = _mm512_set1_ps(r_safe_sq);
    let vrp = _mm512_set1_ps(r_poss_sq);
    let (mut m0, mut m1, mut m2) = (0u32, 0u32, 0u32);
    let mut i = 0usize;
    let pxp = px.as_ptr();
    let pyp = py.as_ptr();
    while i + 16 <= len {
        let x = _mm512_loadu_ps(pxp.add(i));
        let y = _mm512_loadu_ps(pyp.add(i));
        let dx0 = _mm512_sub_ps(x, vvx);
        let dy0 = _mm512_sub_ps(y, vvy);
        let d0 = _mm512_add_ps(_mm512_mul_ps(dx0, dx0), _mm512_mul_ps(dy0, dy0));
        m0 |= (_mm512_cmp_ps_mask::<_CMP_LE_OQ>(d0, vrc) as u32) << i;
        let dx1 = _mm512_sub_ps(x, vcx);
        let dy1 = _mm512_sub_ps(y, vcy);
        let d1 = _mm512_add_ps(_mm512_mul_ps(dx1, dx1), _mm512_mul_ps(dy1, dy1));
        m1 |= (_mm512_cmp_ps_mask::<_CMP_LE_OQ>(d1, vrs) as u32) << i;
        m2 |= (_mm512_cmp_ps_mask::<_CMP_LE_OQ>(d1, vrp) as u32) << i;
        i += 16;
    }
    if i < len {
        let tail_k = ((1u32 << (len - i)) - 1) as __mmask16;
        let x = _mm512_maskz_loadu_ps(tail_k, pxp.add(i));
        let y = _mm512_maskz_loadu_ps(tail_k, pyp.add(i));
        let dx0 = _mm512_sub_ps(x, vvx);
        let dy0 = _mm512_sub_ps(y, vvy);
        let d0 = _mm512_add_ps(_mm512_mul_ps(dx0, dx0), _mm512_mul_ps(dy0, dy0));
        m0 |= (_mm512_mask_cmp_ps_mask::<_CMP_LE_OQ>(tail_k, d0, vrc) as u32) << i;
        let dx1 = _mm512_sub_ps(x, vcx);
        let dy1 = _mm512_sub_ps(y, vcy);
        let d1 = _mm512_add_ps(_mm512_mul_ps(dx1, dx1), _mm512_mul_ps(dy1, dy1));
        m1 |= (_mm512_mask_cmp_ps_mask::<_CMP_LE_OQ>(tail_k, d1, vrs) as u32) << i;
        m2 |= (_mm512_mask_cmp_ps_mask::<_CMP_LE_OQ>(tail_k, d1, vrp) as u32) << i;
    }
    (m0, m1, m2)
}

#[cfg(all(target_arch = "x86_64", not(target_feature = "avx512f")))]
#[target_feature(enable = "avx2")]
unsafe fn dist_le_mask32_avx2(px: &[f32], py: &[f32], len: usize, vx: f32, vy: f32, r2: f32) -> u32 {
    use std::arch::x86_64::*;
    let vvx = _mm256_set1_ps(vx);
    let vvy = _mm256_set1_ps(vy);
    let vr2 = _mm256_set1_ps(r2);
    let mut mask = 0u32;
    let mut i = 0usize;
    let pxp = px.as_ptr();
    let pyp = py.as_ptr();
    while i + 8 <= len {
        let dx = _mm256_sub_ps(_mm256_loadu_ps(pxp.add(i)), vvx);
        let dy = _mm256_sub_ps(_mm256_loadu_ps(pyp.add(i)), vvy);
        let d2 = _mm256_add_ps(_mm256_mul_ps(dx, dx), _mm256_mul_ps(dy, dy));
        let cmp = _mm256_cmp_ps::<_CMP_LE_OQ>(d2, vr2);
        mask |= (_mm256_movemask_ps(cmp) as u32) << i;
        i += 8;
    }
    while i < len {
        let dx = *pxp.add(i) - vx;
        let dy = *pyp.add(i) - vy;
        if dx * dx + dy * dy <= r2 {
            mask |= 1u32 << i;
        }
        i += 1;
    }
    mask
}

#[cfg(all(target_arch = "x86_64", not(target_feature = "avx512f")))]
#[target_feature(enable = "avx2")]
unsafe fn dist_dual_mask32_avx2(
    px: &[f32],
    py: &[f32],
    len: usize,
    cx: f32,
    cy: f32,
    r1_sq: f32,
    r2_sq: f32,
) -> (u32, u32) {
    use std::arch::x86_64::*;
    let vcx = _mm256_set1_ps(cx);
    let vcy = _mm256_set1_ps(cy);
    let vr1 = _mm256_set1_ps(r1_sq);
    let vr2 = _mm256_set1_ps(r2_sq);
    let (mut m1, mut m2) = (0u32, 0u32);
    let mut i = 0usize;
    let pxp = px.as_ptr();
    let pyp = py.as_ptr();
    while i + 8 <= len {
        let dx = _mm256_sub_ps(_mm256_loadu_ps(pxp.add(i)), vcx);
        let dy = _mm256_sub_ps(_mm256_loadu_ps(pyp.add(i)), vcy);
        let d2 = _mm256_add_ps(_mm256_mul_ps(dx, dx), _mm256_mul_ps(dy, dy));
        m1 |= (_mm256_movemask_ps(_mm256_cmp_ps::<_CMP_LE_OQ>(d2, vr1)) as u32) << i;
        m2 |= (_mm256_movemask_ps(_mm256_cmp_ps::<_CMP_LE_OQ>(d2, vr2)) as u32) << i;
        i += 8;
    }
    while i < len {
        let dx = *pxp.add(i) - cx;
        let dy = *pyp.add(i) - cy;
        let d2 = dx * dx + dy * dy;
        if d2 <= r1_sq {
            m1 |= 1u32 << i;
        }
        if d2 <= r2_sq {
            m2 |= 1u32 << i;
        }
        i += 1;
    }
    (m1, m2)
}

#[cfg(all(target_arch = "x86_64", not(target_feature = "avx512f")))]
#[target_feature(enable = "avx2")]
#[allow(clippy::too_many_arguments)]
unsafe fn dist_triple_mask32_avx2(
    px: &[f32],
    py: &[f32],
    len: usize,
    vx: f32,
    vy: f32,
    r_cur_sq: f32,
    cx: f32,
    cy: f32,
    r_safe_sq: f32,
    r_poss_sq: f32,
) -> (u32, u32, u32) {
    use std::arch::x86_64::*;
    let vvx = _mm256_set1_ps(vx);
    let vvy = _mm256_set1_ps(vy);
    let vrc = _mm256_set1_ps(r_cur_sq);
    let vcx = _mm256_set1_ps(cx);
    let vcy = _mm256_set1_ps(cy);
    let vrs = _mm256_set1_ps(r_safe_sq);
    let vrp = _mm256_set1_ps(r_poss_sq);
    let (mut m0, mut m1, mut m2) = (0u32, 0u32, 0u32);
    let mut i = 0usize;
    let pxp = px.as_ptr();
    let pyp = py.as_ptr();
    while i + 8 <= len {
        let x = _mm256_loadu_ps(pxp.add(i));
        let y = _mm256_loadu_ps(pyp.add(i));
        let dx0 = _mm256_sub_ps(x, vvx);
        let dy0 = _mm256_sub_ps(y, vvy);
        let d0 = _mm256_add_ps(_mm256_mul_ps(dx0, dx0), _mm256_mul_ps(dy0, dy0));
        m0 |= (_mm256_movemask_ps(_mm256_cmp_ps::<_CMP_LE_OQ>(d0, vrc)) as u32) << i;
        let dx1 = _mm256_sub_ps(x, vcx);
        let dy1 = _mm256_sub_ps(y, vcy);
        let d1 = _mm256_add_ps(_mm256_mul_ps(dx1, dx1), _mm256_mul_ps(dy1, dy1));
        m1 |= (_mm256_movemask_ps(_mm256_cmp_ps::<_CMP_LE_OQ>(d1, vrs)) as u32) << i;
        m2 |= (_mm256_movemask_ps(_mm256_cmp_ps::<_CMP_LE_OQ>(d1, vrp)) as u32) << i;
        i += 8;
    }
    while i < len {
        let x = *pxp.add(i);
        let y = *pyp.add(i);
        let dx0 = x - vx;
        let dy0 = y - vy;
        if dx0 * dx0 + dy0 * dy0 <= r_cur_sq {
            m0 |= 1u32 << i;
        }
        let dx1 = x - cx;
        let dy1 = y - cy;
        let d1 = dx1 * dx1 + dy1 * dy1;
        if d1 <= r_safe_sq {
            m1 |= 1u32 << i;
        }
        if d1 <= r_poss_sq {
            m2 |= 1u32 << i;
        }
        i += 1;
    }
    (m0, m1, m2)
}

#[cfg(all(target_arch = "aarch64", target_feature = "neon"))]
#[inline(always)]
unsafe fn neon_movemask_u32x4(v: std::arch::aarch64::uint32x4_t) -> u32 {
    use std::arch::aarch64::*;
    const WEIGHTS: [u32; 4] = [1, 2, 4, 8];
    let w = vld1q_u32(WEIGHTS.as_ptr());
    vaddvq_u32(vandq_u32(v, w))
}

#[cfg(all(target_arch = "aarch64", target_feature = "neon"))]
unsafe fn dist_le_mask32_neon(px: &[f32], py: &[f32], len: usize, vx: f32, vy: f32, r2: f32) -> u32 {
    use std::arch::aarch64::*;
    let vvx = vdupq_n_f32(vx);
    let vvy = vdupq_n_f32(vy);
    let vr2 = vdupq_n_f32(r2);
    let mut mask = 0u32;
    let mut i = 0usize;
    let pxp = px.as_ptr();
    let pyp = py.as_ptr();
    while i + 4 <= len {
        let dx = vsubq_f32(vld1q_f32(pxp.add(i)), vvx);
        let dy = vsubq_f32(vld1q_f32(pyp.add(i)), vvy);
        let d2 = vaddq_f32(vmulq_f32(dx, dx), vmulq_f32(dy, dy));
        mask |= neon_movemask_u32x4(vcleq_f32(d2, vr2)) << i;
        i += 4;
    }
    while i < len {
        let dx = *pxp.add(i) - vx;
        let dy = *pyp.add(i) - vy;
        if dx * dx + dy * dy <= r2 {
            mask |= 1u32 << i;
        }
        i += 1;
    }
    mask
}

#[cfg(all(target_arch = "aarch64", target_feature = "neon"))]
unsafe fn dist_dual_mask32_neon(
    px: &[f32],
    py: &[f32],
    len: usize,
    cx: f32,
    cy: f32,
    r1_sq: f32,
    r2_sq: f32,
) -> (u32, u32) {
    use std::arch::aarch64::*;
    let vcx = vdupq_n_f32(cx);
    let vcy = vdupq_n_f32(cy);
    let vr1 = vdupq_n_f32(r1_sq);
    let vr2 = vdupq_n_f32(r2_sq);
    let (mut m1, mut m2) = (0u32, 0u32);
    let mut i = 0usize;
    let pxp = px.as_ptr();
    let pyp = py.as_ptr();
    while i + 4 <= len {
        let dx = vsubq_f32(vld1q_f32(pxp.add(i)), vcx);
        let dy = vsubq_f32(vld1q_f32(pyp.add(i)), vcy);
        let d2 = vaddq_f32(vmulq_f32(dx, dx), vmulq_f32(dy, dy));
        m1 |= neon_movemask_u32x4(vcleq_f32(d2, vr1)) << i;
        m2 |= neon_movemask_u32x4(vcleq_f32(d2, vr2)) << i;
        i += 4;
    }
    while i < len {
        let dx = *pxp.add(i) - cx;
        let dy = *pyp.add(i) - cy;
        let d2 = dx * dx + dy * dy;
        if d2 <= r1_sq {
            m1 |= 1u32 << i;
        }
        if d2 <= r2_sq {
            m2 |= 1u32 << i;
        }
        i += 1;
    }
    (m1, m2)
}

#[cfg(all(target_arch = "aarch64", target_feature = "neon"))]
#[allow(clippy::too_many_arguments)]
unsafe fn dist_triple_mask32_neon(
    px: &[f32],
    py: &[f32],
    len: usize,
    vx: f32,
    vy: f32,
    r_cur_sq: f32,
    cx: f32,
    cy: f32,
    r_safe_sq: f32,
    r_poss_sq: f32,
) -> (u32, u32, u32) {
    use std::arch::aarch64::*;
    let vvx = vdupq_n_f32(vx);
    let vvy = vdupq_n_f32(vy);
    let vrc = vdupq_n_f32(r_cur_sq);
    let vcx = vdupq_n_f32(cx);
    let vcy = vdupq_n_f32(cy);
    let vrs = vdupq_n_f32(r_safe_sq);
    let vrp = vdupq_n_f32(r_poss_sq);
    let (mut m0, mut m1, mut m2) = (0u32, 0u32, 0u32);
    let mut i = 0usize;
    let pxp = px.as_ptr();
    let pyp = py.as_ptr();
    while i + 4 <= len {
        let x = vld1q_f32(pxp.add(i));
        let y = vld1q_f32(pyp.add(i));
        let dx0 = vsubq_f32(x, vvx);
        let dy0 = vsubq_f32(y, vvy);
        let d0 = vaddq_f32(vmulq_f32(dx0, dx0), vmulq_f32(dy0, dy0));
        m0 |= neon_movemask_u32x4(vcleq_f32(d0, vrc)) << i;
        let dx1 = vsubq_f32(x, vcx);
        let dy1 = vsubq_f32(y, vcy);
        let d1 = vaddq_f32(vmulq_f32(dx1, dx1), vmulq_f32(dy1, dy1));
        m1 |= neon_movemask_u32x4(vcleq_f32(d1, vrs)) << i;
        m2 |= neon_movemask_u32x4(vcleq_f32(d1, vrp)) << i;
        i += 4;
    }
    while i < len {
        let x = *pxp.add(i);
        let y = *pyp.add(i);
        let dx0 = x - vx;
        let dy0 = y - vy;
        if dx0 * dx0 + dy0 * dy0 <= r_cur_sq {
            m0 |= 1u32 << i;
        }
        let dx1 = x - cx;
        let dy1 = y - cy;
        let d1 = dx1 * dx1 + dy1 * dy1;
        if d1 <= r_safe_sq {
            m1 |= 1u32 << i;
        }
        if d1 <= r_poss_sq {
            m2 |= 1u32 << i;
        }
        i += 1;
    }
    (m0, m1, m2)
}

#[inline(always)]
fn inside_previous_radius(prev_hist: &[HistPoint], center: HistPoint, slot: usize, id: u32) -> bool {
    if slot >= prev_hist.len() {
        return false;
    }
    let old = prev_hist[slot];
    if old.id != id {
        return false;
    }
    let dx = old.x - center.x;
    let dy = old.y - center.y;
    dx * dx + dy * dy <= AOI2
}

/// Zero-Set 5-Tick Temporal Coherence AOI + Occupied Cell AABB + Span Coalescing:
/// - 1 of 4 ticks (`survey`): scans up to `151 + 10*age` using occupied cell AABBs.
///   Any cell whose occupied box fits inside `AOI` now AND `149 - 5*age` at `survey_tick`
///   is proven 100% previously visible -> zero hash lookups, single bulk span push!
///   Uses `history[5]` to compute exact enter (`S_INFO`) and exit (`S_LEAVE`) with ZERO per-viewer sets!
/// - 3 of 4 ticks (`nearby`): scans ONLY `50u` (`5x5` cells) using occupied cell AABBs.
///   Any player alive at `survey_tick` and now `<= 50u` was `<= 80u <= 150u` at `survey_tick`
///   (already has `S_INFO`!). Only players born after `survey_tick` (`fresh_head`) need `S_INFO`!
fn build_view(v: usize, view: &mut View, c: &FanCtx, ws: &mut WorkerScratch) {
    let has_fresh = !view.fresh_seen.is_empty();
    ws.begin_viewer(c.alive.len(), has_fresh);
    let tick = c.tick;
    let is_survey = view.survey_tick == NONE
        || tick.wrapping_sub(view.survey_tick) >= 4
        || (tick.wrapping_add(view.survey_phase as u32) & 3) == 0;

    if is_survey {
        survey(v, view, c, ws, has_fresh);
    } else {
        nearby(v, view, c, ws, has_fresh);
    }

    // O(speakers) local proximity chat delivery (zero overhead when nobody chatted this tick!)
    if !c.chat_speakers.is_empty() {
        let (vx, vy) = (c.xs[v], c.ys[v]);
        for &(sp, ci) in c.chat_speakers {
            if sp == v || {
                let dx = c.xs[sp] - vx;
                let dy = c.ys[sp] - vy;
                dx * dx + dy * dy <= AOI2
            } {
                let a = begin(&mut view.rel_out, S_CHAT);
                view.rel_out.u32(c.ids[sp]).str(&c.chats[ci]);
                end(&mut view.rel_out, a);
            }
        }
    }
}

fn survey(v: usize, view: &mut View, c: &FanCtx, ws: &mut WorkerScratch, has_fresh: bool) {
    let tick = c.tick;
    let (vx, vy) = (c.xs[v], c.ys[v]);
    let g = c.grid;
    let own = g.slot_order[v];
    let first_view = view.survey_tick == NONE;
    let age = if first_view { 0usize } else { tick.wrapping_sub(view.survey_tick) as usize };
    let prev_hist = if first_view { &[][..] } else { c.history.frame_age(age) };
    let center = if first_view || v >= prev_hist.len() {
        HistPoint::default()
    } else {
        prev_hist[v]
    };

    // 1. Reconcile players born after `survey_tick` that were seen during `nearby()` ticks
    //    plus all disconnects (`retired`) since `survey_tick`.
    if !first_view {
        if has_fresh {
            for &(slot_u32, id) in &view.fresh_seen {
                let s = slot_u32 as usize;
                if s < c.alive.len() && c.alive[s] && c.ids[s] == id {
                    ws.known[s] = ws.visit | (id as u64);
                    let dx = c.xs[s] - vx;
                    let dy = c.ys[s] - vy;
                    if dx * dx + dy * dy > AOI2 {
                        ws.queue_leave(&mut view.rel_out, tick, id);
                    }
                } else {
                    ws.queue_leave(&mut view.rel_out, tick, id);
                }
            }
        }
        for dt in 0..age {
            let rb = c.history.retired_ago(dt);
            if rb.list.is_empty() {
                continue;
            }
            if rb.list.len() <= 16 {
                for e in &rb.list {
                    let s = e.slot as usize;
                    if inside_previous_radius(prev_hist, center, s, e.id) {
                        ws.queue_leave(&mut view.rel_out, tick, e.id);
                    }
                }
            } else {
                let r_pad = AOI + 1.0 + 5.0 * (age as f32);
                let bx0 = (((center.x - r_pad).max(0.0)) / 256.0) as usize;
                let bx1 = (((center.x + r_pad).min(10_000.0)) / 256.0).min((RET_DIM - 1) as f32) as usize;
                let by0 = (((center.y - r_pad).max(0.0)) / 256.0) as usize;
                let by1 = (((center.y + r_pad).min(10_000.0)) / 256.0).min((RET_DIM - 1) as f32) as usize;
                for by in by0..=by1 {
                    let row = by * RET_DIM;
                    for bx in bx0..=bx1 {
                        let mut cur = rb.head[row + bx];
                        while cur != NONE_IDX {
                            let e = rb.list[cur as usize];
                            if inside_previous_radius(prev_hist, center, e.slot as usize, e.id) {
                                ws.queue_leave(&mut view.rel_out, tick, e.id);
                            }
                            cur = e.next;
                        }
                    }
                }
            }
        }
    }

    // 2. Scan occupied cells within the exact union of `[v ± AOI]` and `[center ± mov_possible]`
    //    (zero `sqrt`, ~20% fewer scanned cells during transit!). When the viewer didn't move
    //    (`viewer_still`), `center == (vx, vy)` so stationary cells (`!m.any_moved`) have ZERO
    //    enter/exit transitions and skip `prev_hist` + dual/triple SIMD completely.
    let viewer_still = !first_view && center.x == vx && center.y == vy;
    let mov_safe = AOI - 1.0 - 5.0 * (age as f32);
    let mov_safe2 = if mov_safe > 0.0 { mov_safe * mov_safe } else { -1.0 };
    let mov_possible = AOI + 1.0 + 5.0 * (age as f32);
    let mov_possible2 = mov_possible * mov_possible;

    let (min_x, max_x, min_y, max_y) = if first_view {
        (
            (vx - AOI).max(0.0),
            (vx + AOI).min(10_000.0),
            (vy - AOI).max(0.0),
            (vy + AOI).min(10_000.0),
        )
    } else if viewer_still {
        (
            (vx - mov_possible).max(0.0),
            (vx + mov_possible).min(10_000.0),
            (vy - mov_possible).max(0.0),
            (vy + mov_possible).min(10_000.0),
        )
    } else {
        (
            (vx - AOI).min(center.x - mov_possible).max(0.0),
            (vx + AOI).max(center.x + mov_possible).min(10_000.0),
            (vy - AOI).min(center.y - mov_possible).max(0.0),
            (vy + AOI).max(center.y + mov_possible).min(10_000.0),
        )
    };
    let x0 = (min_x / CELL_SIZE) as usize;
    let x1 = (max_x / CELL_SIZE).min((GRID_DIM - 1) as f32) as usize;
    let y0 = (min_y / CELL_SIZE) as usize;
    let y1 = (max_y / CELL_SIZE).min((GRID_DIM - 1) as f32) as usize;

    let use_prev4 = !first_view && age == 4 && g.has_prev4;

    for gy in y0..=y1 {
        let row_off = gy * GRID_DIM;
        g.for_each_occupied_in_row(gy, x0, x1, |gx| {
            let m = g.meta[row_off + gx];
            let (first, stop) = (m.start, m.end);
            if first == stop {
                return;
            }
            let (xlo, xhi) = axis_bounds(vx, m.x0, m.x1);
            let (ylo, yhi) = axis_bounds(vy, m.y0, m.y1);
            let cur_min2 = xlo + ylo;
            let cur_all_out = cur_min2 > AOI2;
            let cur_max2 = xhi + yhi;
            let cur_all_in = cur_max2 <= AOI2;

            // ZERO-MOTION SUPER-FAST PATH: neither viewer nor anyone in cell `m` moved or joined
            // since `survey_tick` -> membership inside `AOI` is 100% unchanged (0 S_INFO, 0 S_LEAVE, 0 prev_hist)!
            if viewer_still && !m.any_moved {
                if cur_all_out {
                    return;
                }
                if cur_all_in {
                    ws.push_span_except(first, stop, own);
                    return;
                }
                let mut base = first;
                while base < stop {
                    let len = (stop - base).min(32) as usize;
                    let all_bits = if len == 32 { u32::MAX } else { (1u32 << len) - 1 };
                    let own_mask = if own >= base && own < base + len as u32 {
                        !(1u32 << (own - base))
                    } else {
                        u32::MAX
                    };
                    let bu = base as usize;
                    let in_mask = dist_le_mask32(&g.px[bu..], &g.py[bu..], len, vx, vy, AOI2) & all_bits & own_mask;
                    push_mask_spans(ws, base, in_mask);
                    base += len as u32;
                }
                return;
            }

            let (safe2, possible2, prev_min2, prev_max2) = if first_view {
                (mov_safe2, mov_possible2, f32::INFINITY, f32::INFINITY)
            } else if !m.any_moved {
                // Stationary cell (`!m.any_moved` also implies `m.fresh_head == NONE_IDX`):
                // every target stood at its EXACT current `(x, y)` at `survey_tick` -> zero ambiguous band!
                if viewer_still {
                    (AOI2, AOI2, cur_min2, cur_max2)
                } else {
                    let (pxlo, pxhi) = axis_bounds(center.x, m.x0, m.x1);
                    let (pylo, pyhi) = axis_bounds(center.y, m.y0, m.y1);
                    (AOI2, AOI2, pxlo + pylo, pxhi + pyhi)
                }
            } else if use_prev4 && m.fresh_head == NONE_IDX {
                // Exact `tick - 4` AABB when every player in cell `m` existed at `tick - 4`:
                // replaces loose `(mov_safe=129, mov_possible=171)` with exact `(AOI=150, AOI=150)`!
                let p4 = g.prev4_aabb[row_off + gx];
                if p4[0] <= p4[1] {
                    let (pxlo, pxhi) = axis_bounds(center.x, p4[0], p4[1]);
                    let (pylo, pyhi) = axis_bounds(center.y, p4[2], p4[3]);
                    (AOI2, AOI2, pxlo + pylo, pxhi + pyhi)
                } else if viewer_still {
                    (mov_safe2, mov_possible2, cur_min2, cur_max2)
                } else {
                    let (pxlo, pxhi) = axis_bounds(center.x, m.x0, m.x1);
                    let (pylo, pyhi) = axis_bounds(center.y, m.y0, m.y1);
                    (mov_safe2, mov_possible2, pxlo + pylo, pxhi + pyhi)
                }
            } else if viewer_still {
                (mov_safe2, mov_possible2, cur_min2, cur_max2)
            } else {
                let (pxlo, pxhi) = axis_bounds(center.x, m.x0, m.x1);
                let (pylo, pyhi) = axis_bounds(center.y, m.y0, m.y1);
                (mov_safe2, mov_possible2, pxlo + pylo, pxhi + pyhi)
            };
            if cur_all_out && (first_view || prev_min2 > possible2) {
                return;
            }

            // FASTEST INTERIOR PATH: whole cell fits inside AOI now AND inside `safe` at `survey_tick`!
            // Zero per-player loops or distance checks — one span push + check only fresh spawns!
            if !first_view && cur_all_in && prev_max2 <= safe2 {
                ws.push_span_except(first, stop, own);
                let mut fslot = m.fresh_head;
                while fslot != NONE_IDX {
                    let s = fslot as usize;
                    if s != v && tick.wrapping_sub(c.join_tick[s]) < age as u32 {
                        let id = c.ids[s];
                        if !has_fresh || ws.known[s] != (ws.visit | (id as u64)) {
                            emit_info_inline(&mut view.rel_out, &c.info_frames[s], c.info_lens[s]);
                        }
                    }
                    fslot = g.fresh_next[s];
                }
                return;
            }

            // PERIMETER / MIXED CELL PATH: 32-wide SIMD bitmask culling (AVX-512F/AVX2/NEON)
            let previously_full = !first_view && prev_max2 <= safe2 && m.fresh_head == NONE_IDX;
            let previously_possible = !first_view && prev_min2 <= possible2;

            if previously_full {
                // Everyone in this cell was already known at `survey_tick` (zero S_INFO possible).
                if cur_all_out {
                    for k in first..stop {
                        if k != own {
                            ws.queue_leave(&mut view.rel_out, tick, g.gid[k as usize]);
                        }
                    }
                    return;
                }
                let mut base = first;
                while base < stop {
                    let len = (stop - base).min(32) as usize;
                    let all_bits = if len == 32 { u32::MAX } else { (1u32 << len) - 1 };
                    let own_mask = if own >= base && own < base + len as u32 {
                        !(1u32 << (own - base))
                    } else {
                        u32::MAX
                    };
                    let valid = all_bits & own_mask;
                    let bu = base as usize;
                    let in_mask = dist_le_mask32(&g.px[bu..], &g.py[bu..], len, vx, vy, AOI2) & valid;
                    push_mask_spans(ws, base, in_mask);
                    let mut leave_mask = valid & !in_mask;
                    while leave_mask != 0 {
                        let bit = leave_mask.trailing_zeros();
                        leave_mask &= leave_mask - 1;
                        ws.queue_leave(&mut view.rel_out, tick, g.gid[bu + bit as usize]);
                    }
                    base += len as u32;
                }
            } else if !previously_possible {
                // Nobody in this cell was known at `survey_tick` (zero S_LEAVE possible here;
                // any `fresh_seen` departures were already queued in Step 1).
                let mut base = first;
                while base < stop {
                    let len = (stop - base).min(32) as usize;
                    let all_bits = if len == 32 { u32::MAX } else { (1u32 << len) - 1 };
                    let own_mask = if own >= base && own < base + len as u32 {
                        !(1u32 << (own - base))
                    } else {
                        u32::MAX
                    };
                    let valid = all_bits & own_mask;
                    let bu = base as usize;
                    let in_mask = if cur_all_in {
                        valid
                    } else {
                        dist_le_mask32(&g.px[bu..], &g.py[bu..], len, vx, vy, AOI2) & valid
                    };
                    push_mask_spans(ws, base, in_mask);
                    let mut enter_mask = in_mask;
                    while enter_mask != 0 {
                        let bit = enter_mask.trailing_zeros();
                        enter_mask &= enter_mask - 1;
                        let ku = bu + bit as usize;
                        let s = g.items[ku] as usize;
                        let id = g.gid[ku];
                        if !has_fresh || ws.known[s] != (ws.visit | (id as u64)) {
                            emit_info_inline(&mut view.rel_out, &c.info_frames[s], c.info_lens[s]);
                        }
                    }
                    base += len as u32;
                }
            } else if use_prev4 {
                // CONTIGUOUS `tick - 4` SIMD FAST PATH (99.99% of all surveys!):
                // Computes exact `was_in` directly from L1-streaming `prev4_x`/`prev4_y` with
                // ZERO random-access `prev_hist[s]` L3 cache misses; skips `px`/`py` SIMD completely
                // on outer-ring exit-only cells (`cur_all_out`)!
                if cur_all_out {
                    let mut base = first;
                    while base < stop {
                        let len = (stop - base).min(32) as usize;
                        let all_bits = if len == 32 { u32::MAX } else { (1u32 << len) - 1 };
                        let own_mask = if own >= base && own < base + len as u32 {
                            !(1u32 << (own - base))
                        } else {
                            u32::MAX
                        };
                        let valid = all_bits & own_mask;
                        if viewer_still && (g.moved_mask32(base) & valid) == 0 {
                            base += len as u32;
                            continue;
                        }
                        let bu = base as usize;
                        let (p4x_slice, p4y_slice) = if m.any_moved {
                            (&g.prev4_x[bu..], &g.prev4_y[bu..])
                        } else {
                            (&g.px[bu..], &g.py[bu..])
                        };
                        let mut leave = dist_le_mask32(p4x_slice, p4y_slice, len, center.x, center.y, AOI2) & valid;
                        while leave != 0 {
                            let bit = leave.trailing_zeros();
                            leave &= leave - 1;
                            ws.queue_leave(&mut view.rel_out, tick, g.gid[bu + bit as usize]);
                        }
                        base += len as u32;
                    }
                    return;
                }
                let mut base = first;
                while base < stop {
                    let len = (stop - base).min(32) as usize;
                    let all_bits = if len == 32 { u32::MAX } else { (1u32 << len) - 1 };
                    let own_mask = if own >= base && own < base + len as u32 {
                        !(1u32 << (own - base))
                    } else {
                        u32::MAX
                    };
                    let valid = all_bits & own_mask;
                    let bu = base as usize;
                    let in_mask = if cur_all_in {
                        valid
                    } else {
                        dist_le_mask32(&g.px[bu..], &g.py[bu..], len, vx, vy, AOI2) & valid
                    };
                    push_mask_spans(ws, base, in_mask);

                    if viewer_still && (g.moved_mask32(base) & valid) == 0 {
                        base += len as u32;
                        continue;
                    }
                    let (p4x_slice, p4y_slice) = if m.any_moved {
                        (&g.prev4_x[bu..], &g.prev4_y[bu..])
                    } else {
                        (&g.px[bu..], &g.py[bu..])
                    };
                    let was_in = dist_le_mask32(p4x_slice, p4y_slice, len, center.x, center.y, AOI2) & valid;
                    let mut enter = in_mask & !was_in;
                    while enter != 0 {
                        let bit = enter.trailing_zeros();
                        enter &= enter - 1;
                        let ku = bu + bit as usize;
                        let s = g.items[ku] as usize;
                        let id = g.gid[ku];
                        if !has_fresh || ws.known[s] != (ws.visit | (id as u64)) {
                            emit_info_inline(&mut view.rel_out, &c.info_frames[s], c.info_lens[s]);
                        }
                    }
                    let mut leave = (valid & !in_mask) & was_in;
                    while leave != 0 {
                        let bit = leave.trailing_zeros();
                        leave &= leave - 1;
                        ws.queue_leave(&mut view.rel_out, tick, g.gid[bu + bit as usize]);
                    }
                    base += len as u32;
                }
            } else {
                // Mixed perimeter cell: fused single-pass SIMD `(in_mask, raw_safe, raw_poss)`
                // loads `px`/`py` ONCE and eliminates ~80% of random-access `prev_hist[s]` lookups!
                let no_fresh = m.fresh_head == NONE_IDX;
                let mut base = first;
                while base < stop {
                    let len = (stop - base).min(32) as usize;
                    let all_bits = if len == 32 { u32::MAX } else { (1u32 << len) - 1 };
                    let own_mask = if own >= base && own < base + len as u32 {
                        !(1u32 << (own - base))
                    } else {
                        u32::MAX
                    };
                    let valid = all_bits & own_mask;
                    let bu = base as usize;
                    let (in_mask, raw_safe, raw_poss) = if cur_all_out {
                        let (rs, rp) =
                            dist_dual_mask32(&g.px[bu..], &g.py[bu..], len, center.x, center.y, safe2, possible2);
                        (0, rs, rp)
                    } else if cur_all_in {
                        let (rs, rp) =
                            dist_dual_mask32(&g.px[bu..], &g.py[bu..], len, center.x, center.y, safe2, possible2);
                        (valid, rs, rp)
                    } else {
                        let (rm0, rs, rp) = dist_triple_mask32(
                            &g.px[bu..],
                            &g.py[bu..],
                            len,
                            vx,
                            vy,
                            AOI2,
                            center.x,
                            center.y,
                            safe2,
                            possible2,
                        );
                        (rm0 & valid, rs, rp)
                    };
                    push_mask_spans(ws, base, in_mask);

                    let prev_poss = raw_poss & valid;
                    let eff_safe = if no_fresh { raw_safe & valid } else { 0 };

                    // 1. Definitely outside at `survey_tick`, inside now -> S_INFO without touching `prev_hist`!
                    let mut def_enter = in_mask & !prev_poss;
                    while def_enter != 0 {
                        let bit = def_enter.trailing_zeros();
                        def_enter &= def_enter - 1;
                        let ku = bu + bit as usize;
                        let s = g.items[ku] as usize;
                        let id = g.gid[ku];
                        if !has_fresh || ws.known[s] != (ws.visit | (id as u64)) {
                            emit_info_inline(&mut view.rel_out, &c.info_frames[s], c.info_lens[s]);
                        }
                    }

                    // 2. Definitely inside at `survey_tick` (and no fresh joins), outside now -> S_LEAVE without `prev_hist`!
                    let mut def_leave = (valid & !in_mask) & eff_safe;
                    while def_leave != 0 {
                        let bit = def_leave.trailing_zeros();
                        def_leave &= def_leave - 1;
                        ws.queue_leave(&mut view.rel_out, tick, g.gid[bu + bit as usize]);
                    }

                    // 3. Narrow ambiguous band `(safe, possible]` only: check `prev_hist[s]`.
                    let ambig = prev_poss & !eff_safe;
                    let mut ambig_in = ambig & in_mask;
                    while ambig_in != 0 {
                        let bit = ambig_in.trailing_zeros();
                        ambig_in &= ambig_in - 1;
                        let ku = bu + bit as usize;
                        let s = g.items[ku] as usize;
                        let id = g.gid[ku];
                        let marked = has_fresh && ws.known[s] == (ws.visit | (id as u64));
                        if !marked && !inside_previous_radius(prev_hist, center, s, id) {
                            emit_info_inline(&mut view.rel_out, &c.info_frames[s], c.info_lens[s]);
                        }
                    }
                    let mut ambig_out = ambig & !in_mask;
                    while ambig_out != 0 {
                        let bit = ambig_out.trailing_zeros();
                        ambig_out &= ambig_out - 1;
                        let ku = bu + bit as usize;
                        let s = g.items[ku] as usize;
                        let id = g.gid[ku];
                        if inside_previous_radius(prev_hist, center, s, id) {
                            ws.queue_leave(&mut view.rel_out, tick, id);
                        }
                    }

                    base += len as u32;
                }
            }
        });
    }

    ws.flush_leaves(&mut view.rel_out, tick);
    view.fresh_seen.clear();
    view.survey_tick = tick;
}

fn nearby(v: usize, view: &mut View, c: &FanCtx, ws: &mut WorkerScratch, has_fresh: bool) {
    let (vx, vy) = (c.xs[v], c.ys[v]);
    let g = c.grid;
    let own = g.slot_order[v];
    let survey_tick = view.survey_tick;

    // Stamp any fresh spawns already announced since `survey_tick` so we don't duplicate S_INFO
    if has_fresh {
        for &(slot_u32, id) in &view.fresh_seen {
            ws.known[slot_u32 as usize] = ws.visit | (id as u64);
        }
    }

    let (vcx, vcy) = cell_xy(vx, vy);
    let x0 = vcx.saturating_sub(2);
    let x1 = (vcx + 2).min(GRID_DIM - 1);
    let y0 = vcy.saturating_sub(2);
    let y1 = (vcy + 2).min(GRID_DIM - 1);

    for gy in y0..=y1 {
        let row_off = gy * GRID_DIM;
        g.for_each_occupied_in_row(gy, x0, x1, |gx| {
            let m = g.meta[row_off + gx];
            let (first, stop) = (m.start, m.end);
            if first == stop {
                return;
            }
            let (xlo, xhi) = axis_bounds(vx, m.x0, m.x1);
            let (ylo, yhi) = axis_bounds(vy, m.y0, m.y1);
            if xlo + ylo > NEAR2 {
                return;
            }
            if xhi + yhi <= NEAR2 {
                ws.push_span_except(first, stop, own);
            } else {
                let mut base = first;
                while base < stop {
                    let len = (stop - base).min(32) as usize;
                    let all_bits = if len == 32 { u32::MAX } else { (1u32 << len) - 1 };
                    let own_mask = if own >= base && own < base + len as u32 {
                        !(1u32 << (own - base))
                    } else {
                        u32::MAX
                    };
                    let bu = base as usize;
                    let in_mask =
                        dist_le_mask32(&g.px[bu..], &g.py[bu..], len, vx, vy, NEAR2) & all_bits & own_mask;
                    push_mask_spans(ws, base, in_mask);
                    base += len as u32;
                }
            }

            // Only players born AFTER `survey_tick` could enter within 50u without prior S_INFO!
            let mut fslot = m.fresh_head;
            if fslot != NONE_IDX {
                let age_u32 = c.tick.wrapping_sub(survey_tick);
                while fslot != NONE_IDX {
                    let s = fslot as usize;
                    if s != v && c.tick.wrapping_sub(c.join_tick[s]) < age_u32 {
                        let id = c.ids[s];
                        let tag = ws.visit | (id as u64);
                        if !has_fresh || ws.known[s] != tag {
                            let dx = c.xs[s] - vx;
                            let dy = c.ys[s] - vy;
                            if dx * dx + dy * dy <= NEAR2 {
                                if has_fresh {
                                    ws.known[s] = tag;
                                }
                                emit_info_inline(&mut view.rel_out, &c.info_frames[s], c.info_lens[s]);
                                view.fresh_seen.push((s as u32, id));
                            }
                        }
                    }
                    fslot = g.fresh_next[s];
                }
            }
        });
    }
}

/// Pre-encode a player's core `S_INFO` frame into a flat 24-byte inline array once on join.
/// `clean_name()` guarantees `name.len() <= 16`, so `2 + 1 + 4 + 1 + 16 = 24` bytes always fits!
#[inline]
fn encode_info_inline(id: u32, name: &str) -> ([u8; 24], u8) {
    let nb = name.as_bytes();
    let n = nb.len().min(16);
    let body_len = (1 + 4 + 1 + n) as u16;
    let mut buf = [0u8; 24];
    buf[0..2].copy_from_slice(&body_len.to_le_bytes());
    buf[2] = S_INFO;
    buf[3..7].copy_from_slice(&id.to_le_bytes());
    buf[7] = n as u8;
    buf[8..8 + n].copy_from_slice(&nb[..n]);
    (buf, (8 + n) as u8)
}

#[inline(always)]
fn emit_info_inline(out: &mut Vec<u8>, frame: &[u8; 24], len: u8) {
    out.extend_from_slice(&frame[..len as usize]);
}

#[inline]
fn emit_leave_batch(out: &mut Vec<u8>, tick: u32, ids: &[u32]) {
    if ids.is_empty() {
        return;
    }
    let a = begin(out, S_LEAVE);
    out.u32(tick).u16(ids.len() as u16);
    for &id in ids {
        out.u32(id);
    }
    end(out, a);
}

fn clean_name(name: &str, id: u32) -> String {
    let n: String = name
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '_' | '-' | '.'))
        .collect();
    let n = n.trim();
    if n.is_empty() || n.len() > 16 {
        format!("shopper{id}")
    } else {
        n.to_string()
    }
}

fn now_nanos() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0)
}

// ------------------------------------------------------------ tick loop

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

#[cfg(target_os = "linux")]
#[inline]
fn monotonic_ns() -> u64 {
    let mut ts = libc::timespec { tv_sec: 0, tv_nsec: 0 };
    unsafe {
        libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut ts);
    }
    (ts.tv_sec as u64) * 1_000_000_000 + (ts.tv_nsec as u64)
}

#[cfg(target_os = "linux")]
#[inline]
fn sleep_until_ns(deadline_ns: u64) {
    let ts = libc::timespec {
        tv_sec: (deadline_ns / 1_000_000_000) as libc::time_t,
        tv_nsec: (deadline_ns % 1_000_000_000) as libc::c_long,
    };
    unsafe {
        while libc::clock_nanosleep(libc::CLOCK_MONOTONIC, libc::TIMER_ABSTIME, &ts, std::ptr::null_mut()) == libc::EINTR
        {
        }
    }
}

pub fn run(mut w: World, ios: Vec<Arc<IoHandle>>, stats: Arc<NetStats>) {
    let mut scratch = Vec::with_capacity(2048);
    #[cfg(not(target_os = "linux"))]
    let mut origin = Instant::now();
    #[cfg(target_os = "linux")]
    let mut origin_ns = monotonic_ns();
    let mut origin_tick = w.tick as u64;
    let mut prof = Prof::default();
    let mut last_report = Instant::now();
    loop {
        let t0 = Instant::now();
        w.advance_hotspot();
        w.drain(&ios, &mut scratch);
        w.sweep_pending();
        w.simulate();
        let t1 = Instant::now();
        w.rebuild_grid();
        let t2 = Instant::now();
        let bytes = w.fanout(&stats);
        for io in &ios {
            io.tick_flush();
        }
        w.end_tick();
        let t3 = Instant::now();

        prof.ticks += 1;
        prof.sim += t1 - t0;
        prof.grid += t2 - t1;
        prof.fan += t3 - t2;
        prof.worst = prof.worst.max(t3 - t0);
        prof.bytes += bytes;

        if last_report.elapsed() >= Duration::from_secs(5) {
            let n = prof.ticks.max(1) as u32;
            let secs = last_report.elapsed().as_secs_f64();
            eprintln!(
                "tick {} | online {} | avg sim {:.2}ms grid {:.2}ms fanout {:.2}ms | worst {:.2}ms | late {} | out {:.1} MB/s ({} B/player/s) | conns +{} -{} slow-kicks {} tx-drops {}",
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
            prof = Prof::default();
            last_report = Instant::now();
        }

        // Absolute monotonic 20 Hz deadline: never permanently shift `origin` forward on a
        // transient 50-500ms blip (prevents clock-slip poisoning of tide-bot's 60s `est` window!).
        let elapsed_ticks = (w.tick as u64).saturating_sub(origin_tick);
        #[cfg(target_os = "linux")]
        {
            let target_ns = origin_ns + elapsed_ticks * (TICK_MS * 1_000_000);
            let now_ns = monotonic_ns();
            if target_ns > now_ns {
                sleep_until_ns(target_ns);
            } else {
                prof.late += 1;
                if now_ns - target_ns > 2_000_000_000 {
                    origin_ns = now_ns;
                    origin_tick = w.tick as u64;
                }
            }
        }
        #[cfg(not(target_os = "linux"))]
        {
            let target = origin + Duration::from_millis(elapsed_ticks * TICK_MS);
            let now = Instant::now();
            if target > now {
                std::thread::sleep(target - now);
            } else {
                prof.late += 1;
                if now - target > Duration::from_millis(2000) {
                    origin = now;
                    origin_tick = w.tick as u64;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core_spec::generate_warehouse_map;
    use std::net::{IpAddr, Ipv4Addr, SocketAddr};
    use std::sync::atomic::{AtomicBool, AtomicU32};

    fn dummy_session(id: u32, sock: usize) -> Arc<Session> {
        Arc::new(Session {
            id,
            addr: SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 10000 + id as u16),
            sock,
            kill: AtomicBool::new(false),
            peer_ack: AtomicU32::new(1),
            recv_next: AtomicU32::new(1),
        })
    }

    fn dummy_stats() -> Arc<NetStats> {
        Arc::new(NetStats::default())
    }

    fn collect_span_recs(ws: &WorkerScratch, grid: &SpatialGrid) -> Vec<[u8; STATE_RECORD]> {
        let mut out = Vec::with_capacity(ws.row_count);
        for &(first, stop) in &ws.spans {
            for k in first..stop {
                let off = (k as usize) * STATE_RECORD;
                let mut rec = [0u8; STATE_RECORD];
                rec.copy_from_slice(&grid.recs_bytes[off..off + STATE_RECORD]);
                out.push(rec);
            }
        }
        assert_eq!(out.len(), ws.row_count);
        out
    }

    #[test]
    fn visibility_invariants_exact_across_4_ticks() {
        let map = TerrainMap::open();
        let mut w = World::new(42, map, 4, 1, false, dummy_stats());
        // Spawn 200 players in a dense cluster around (5000, 5000) spanning 0..200u
        let mut rng = SplitMix64(999);
        for i in 0..200u32 {
            w.add_player(i + 1, dummy_session(i + 1, (i as usize) % 4), &format!("p{i}"));
            let slot = *w.conn_slot.get(&(i + 1)).unwrap();
            w.xs[slot] = 5000.0 + (rng.f64() as f32 - 0.5) * 360.0;
            w.ys[slot] = 5000.0 + (rng.f64() as f32 - 0.5) * 360.0;
        }

        let mut seen_masks: HashMap<(u32, u32), u8> = HashMap::new();
        let mut ws = WorkerScratch::default();
        for t in 0..4u32 {
            w.rebuild_grid();
            let bchunks = Vec::new();
            let ctx = FanCtx {
                tick: w.tick,
                alive: &w.alive,
                ids: &w.ids,
                xs: &w.xs,
                ys: &w.ys,
                flags: &w.flags,
                layers: &w.layers,
                move_seq: &w.move_seq,
                join_tick: &w.join_tick,
                info_frames: &w.info_frames,
                info_lens: &w.info_lens,
                chats: &w.chats,
                chat_speakers: &w.chat_speakers,
                grid: &w.grid,
                history: &w.history,
                bchunks: &bchunks,
                hotspot_k: w.hotspot_k,
                hotspot_frame: &w.hotspot_frame,
                boss_frame: &[],
                lb_frame: &[],
                pa_frame: &[],
                pa_seq: 0,
                boss_x: 0.0,
                boss_y: 0.0,
            };
            for list in &mut w.sock_views {
                for (slot, view) in list.iter_mut() {
                    let v = *slot;
                    build_view(v, view, &ctx, &mut ws);
                    let vid = ctx.ids[v];
                    let (vx, vy) = (ctx.xs[v], ctx.ys[v]);
                    let mut got_this_tick = std::collections::HashSet::new();
                    for rec in collect_span_recs(&ws, ctx.grid) {
                        let tid = u32::from_le_bytes(rec[0..4].try_into().unwrap());
                        let tx = f32::from_le_bytes(rec[4..8].try_into().unwrap());
                        let ty = f32::from_le_bytes(rec[8..12].try_into().unwrap());
                        assert_ne!(tid, vid, "viewer saw self");
                        assert!(got_this_tick.insert(tid), "duplicate STATE record for {tid}");
                        let d = ((tx - vx).powi(2) + (ty - vy).powi(2)).sqrt();
                        assert!(d <= 150.001, "over-shared player at d={d}");
                        *seen_masks.entry((vid, tid)).or_insert(0) |= 1 << t;
                    }
                    view.rel_out.clear();
                }
            }
            w.end_tick();
        }
        // Check EVERY pair: near (<=50u) must be seen ALL 4 ticks (0b1111); far (<=150u) at least once (!= 0)
        for a in 0..w.alive.len() {
            if !w.alive[a] {
                continue;
            }
            for b in 0..w.alive.len() {
                if !w.alive[b] || a == b {
                    continue;
                }
                let d = ((w.xs[a] - w.xs[b]).powi(2) + (w.ys[a] - w.ys[b]).powi(2)).sqrt();
                let mask = seen_masks.get(&(w.ids[a], w.ids[b])).copied().unwrap_or(0);
                if d <= 50.0 {
                    assert_eq!(mask, 0b1111, "near pair d={d} mask={mask:04b}");
                } else if d <= 150.0 {
                    assert_ne!(mask, 0, "far pair d={d} never seen in 4 ticks!");
                }
            }
        }
    }

    #[test]
    fn doorbuster_heist_whistle_checkout_badge_flow() {
        let map = generate_warehouse_map();
        let mut w = World::new(42, map, 2, 1, false, dummy_stats());
        w.add_player(1, dummy_session(1, 0), "Victim");
        w.add_player(2, dummy_session(2, 1), "Thief");
        w.add_player(3, dummy_session(3, 0), "Cop");
        let s1 = *w.conn_slot.get(&1).unwrap();
        let s2 = *w.conn_slot.get(&2).unwrap();
        let s3 = *w.conn_slot.get(&3).unwrap();
        // Put all 3 at Checkout Plaza (3800, 3800)
        for s in [s1, s2, s3] {
            w.xs[s] = 3800.0;
            w.ys[s] = 3800.0;
        }
        // Victim presses USE -> earns unbanked loot
        w.on_use(s1, 1);
        let use_bal = w.players[s1].as_ref().unwrap().use_total;
        assert!(use_bal >= 1);
        // Thief snatches Victim -> gets contraband, Victim's core use_total is untouched!
        w.on_snatch(s2, w.ids[s1]);
        assert_eq!(w.players[s1].as_ref().unwrap().use_total, use_bal);
        assert!(w.players[s2].as_ref().unwrap().stolen > 0);
        assert_ne!(w.flags[s2] & FLAG_CONTRABAND, 0);
        // Cop blows Whistle on Thief -> busts Thief and earns bounty + stolen cash!
        w.on_whistle(s3, w.ids[s2]);
        assert_eq!(w.players[s2].as_ref().unwrap().stolen, 0);
        assert_ne!(w.flags[s2] & FLAG_BUSTED, 0);
        assert!(w.players[s3].as_ref().unwrap().cash >= WHISTLE_BOUNTY);
        assert_eq!(w.players[s3].as_ref().unwrap().busts, 1);
        // Cop checks out enough cash and buys locked Badge 2 ($250 Catwalk) -> unlocks Layer 2 & FLAG_VIP!
        assert_eq!(w.flags[s3] & FLAG_VIP, 0, "free layers must not falsely set FLAG_VIP");
        w.players[s3].as_mut().unwrap().cash += 250;
        w.on_buy_badge(s3, 2);
        assert_ne!(w.players[s3].as_ref().unwrap().unlocked_layers & 4, 0);
        assert_ne!(w.flags[s3] & FLAG_VIP, 0);
    }

    #[test]
    fn join_on_hotspot_boundary_gets_single_new_period_hotspot() {
        let map = generate_warehouse_map();
        let mut expected = HotspotPath::new(42, &map);
        expected.seek(1, &map);

        let mut w = World::new(42, map, 2, 1, false, dummy_stats());
        w.tick = 1200;
        w.advance_hotspot();
        w.add_player(1, dummy_session(1, 0), "BoundaryJoiner");
        let s1 = *w.conn_slot.get(&1).unwrap();
        let (sock, idx) = w.view_loc[s1];
        let ev = &w.sock_views[sock][idx].1.events;
        let bcast = &w.bcast;

        // Collect all S_HOTSPOT frames that this player receives on tick 1200 (events + bcast)
        let mut hotspots = Vec::new();
        for buf in [ev.as_slice(), bcast.as_slice()] {
            let _ = for_each_frame(buf, |op, p| {
                if op == S_HOTSPOT {
                    let mut r = Rd::new(p);
                    hotspots.push((r.u32().unwrap(), r.f32().unwrap(), r.f32().unwrap()));
                }
                true
            });
        }
        assert_eq!(hotspots.len(), 1, "must receive exactly one S_HOTSPOT on period boundary join");
        assert_eq!(hotspots[0].0, 1200);
        assert!((hotspots[0].1 - expected.x as f32).abs() < 0.01);
        assert!((hotspots[0].2 - expected.y as f32).abs() < 0.01);
    }

    #[test]
    fn join_on_pa_bcast_tick_still_receives_hotspot() {
        let map = generate_warehouse_map();
        let mut w = World::new(42, map, 2, 1, false, dummy_stats());
        w.tick = 150;
        // Another player triggers a Store PA announcement (staged unreliably, NOT in reliable bcast!)
        w.broadcast_pa(2, "GOLDEN SERPENT! Jackpot!");
        assert!(!w.pa_frame.is_empty());
        assert!(w.bcast.is_empty(), "S_PA must stay off reliable bcast to avoid 30k-player queue spikes");
        // A newcomer joining later in the exact same tick MUST still receive S_HOTSPOT!
        w.add_player(1, dummy_session(1, 0), "LateJoiner");
        let s1 = *w.conn_slot.get(&1).unwrap();
        let (sock, idx) = w.view_loc[s1];
        let ev = &w.sock_views[sock][idx].1.events;
        let mut hotspots = 0usize;
        let _ = for_each_frame(ev, |op, _| {
            if op == S_HOTSPOT {
                hotspots += 1;
            }
            true
        });
        assert_eq!(hotspots, 1, "S_PA must never suppress newcomer S_HOTSPOT");
    }

    #[test]
    fn staggered_hotspot_delivers_to_every_player_within_4_ticks() {
        let map = generate_warehouse_map();
        let stats = dummy_stats();
        let mut w = World::new(42, map, 4, 1, false, stats.clone());
        for i in 0..32u32 {
            w.add_player(i + 1, dummy_session(i + 1, (i as usize) % 4), &format!("h{i}"));
        }
        w.rebuild_grid();
        let _ = w.fanout(&stats);
        w.end_tick();

        // Advance directly to period 1 boundary (tick 1200)
        w.tick = 1200;
        w.advance_hotspot();
        assert_eq!(w.hotspot_k, 1);
        let mut delivered_ticks = std::collections::HashMap::<usize, u32>::new();
        for _ in 0..4 {
            let cur_tick = w.tick;
            w.rebuild_grid();
            let _ = w.fanout(&stats);
            for list in &w.sock_views {
                for (slot, view) in list {
                    if view.last_hotspot_k == 1 && !delivered_ticks.contains_key(slot) {
                        // Verify S_HOTSPOT frame queued on `cur_tick` carries exact `cur_tick` (docs/PROTOCOL.md)!
                        let mut last_hs_tick = None;
                        let _ = for_each_frame(view.tx.queued_rel_bytes(), |op, p| {
                            if op == S_HOTSPOT {
                                let mut r = Rd::new(p);
                                last_hs_tick = r.u32();
                            }
                            true
                        });
                        assert_eq!(
                            last_hs_tick,
                            Some(cur_tick),
                            "staggered S_HOTSPOT on tick {cur_tick} must carry exact tick {cur_tick}"
                        );
                        delivered_ticks.insert(*slot, cur_tick);
                    }
                }
            }
            w.end_tick();
        }
        assert_eq!(delivered_ticks.len(), 32, "every player must receive S_HOTSPOT within 4 ticks (200ms)");
        // Verify all 4 staggered ticks 1200..=1203 were exercised!
        for t in 1200..=1203u32 {
            assert!(
                delivered_ticks.values().any(|&dt| dt == t),
                "expected at least one player to receive staggered S_HOTSPOT on tick {t}"
            );
        }
    }

    #[test]
    fn simd_triple_mask_matches_scalar_exactly() {
        let mut rng = SplitMix64(0xCAFE_BABE);
        let px: Vec<f32> = (0..32).map(|_| 5000.0 + (rng.f64() as f32 - 0.5) * 400.0).collect();
        let py: Vec<f32> = (0..32).map(|_| 5000.0 + (rng.f64() as f32 - 0.5) * 400.0).collect();
        let (vx, vy, cx, cy) = (5010.0f32, 4990.0f32, 4995.0f32, 5005.0f32);
        let (rc, rs, rp) = (AOI2, 129.0 * 129.0, 171.0 * 171.0);
        for len in 1..=32 {
            let (m0, m1, m2) = dist_triple_mask32(&px, &py, len, vx, vy, rc, cx, cy, rs, rp);
            let (mut e0, mut e1, mut e2) = (0u32, 0u32, 0u32);
            for i in 0..len {
                if (px[i] - vx).powi(2) + (py[i] - vy).powi(2) <= rc {
                    e0 |= 1u32 << i;
                }
                let d1 = (px[i] - cx).powi(2) + (py[i] - cy).powi(2);
                if d1 <= rs {
                    e1 |= 1u32 << i;
                }
                if d1 <= rp {
                    e2 |= 1u32 << i;
                }
            }
            assert_eq!((m0, m1, m2), (e0, e1, e2), "triple mask mismatch at len={len}");
        }
    }

    #[test]
    fn simd_and_scalar_agree_on_exact_fma_boundary_ulp() {
        // Exact IEEE-754 f32 boundary point where `fma(dx, dx, dy*dy) = 22500.001953125 > 22500.0`
        // while `dx*dx + dy*dy = 22500.0 <= 22500.0`. SIMD lanes and scalar tail / `inside_previous_radius`
        // MUST agree bit-for-bit or a player shifting lanes triggers duplicate S_INFO / bogus S_LEAVE!
        let (vx, vy) = (5000.0_f32, 5000.0_f32);
        let px = [5000.0_f32 + 100.0 + 3.0 / 1024.0; 8]; // exact 5100.0029296875_f32
        let py = [5000.0_f32 + 111.0 + 205.0 / 256.0; 8]; // exact 5111.80078125_f32
        let dx = px[0] - vx;
        let dy = py[0] - vy;
        assert!(dx * dx + dy * dy <= AOI2, "test point must satisfy scalar dx*dx + dy*dy <= AOI2");
        assert!(dx.mul_add(dx, dy * dy) > AOI2, "test point must diverge under FMA");
        let m_tail = dist_le_mask32(&px, &py, 3, vx, vy, AOI2);
        let m_simd = dist_le_mask32(&px, &py, 5, vx, vy, AOI2);
        assert_eq!(m_tail, 0b111, "tail lanes must match scalar");
        assert_eq!(m_simd, 0b11111, "SIMD lanes 0..4 and tail lane 4 must agree identically with scalar");
        let (d1, d2) = dist_dual_mask32(&px, &py, 5, vx, vy, AOI2, AOI2);
        assert_eq!((d1, d2), (0b11111, 0b11111), "dual mask SIMD must agree identically with scalar");
        let (t0, t1, t2) = dist_triple_mask32(&px, &py, 5, vx, vy, AOI2, vx, vy, AOI2, AOI2);
        assert_eq!((t0, t1, t2), (0b11111, 0b11111, 0b11111), "triple mask SIMD must agree identically with scalar");
    }

    #[test]
    fn wave_disjoint_port_scheduling_uses_all_tx_groups_in_wave_zero() {
        let stats = dummy_stats();
        let mut w = World::new(7, TerrainMap::open(), 16, 4, false, stats.clone());
        // Make ports 0 and 8 (same tx-0 group!) the two heaviest ports by far!
        for p in 0..16usize {
            let count = if p == 0 || p == 8 { 20 } else { 2 };
            for k in 0..count {
                let conn = (p * 100 + k + 1) as u32;
                w.add_player(conn, dummy_session(conn, p), &format!("w{conn}"));
            }
        }
        w.rebuild_grid();
        let _ = w.fanout(&stats);
        // Wave 0 (`sock_order[0..8]`) MUST cover all 8 distinct `p % 8` TX sender groups!
        let mut seen_wave0 = [false; 8];
        for &p in &w.sock_order[..8] {
            let g = p % udp::PIPE_SENDERS;
            assert!(!seen_wave0[g], "Wave 0 collided two ports onto tx-{g}: {:?}", &w.sock_order[..8]);
            seen_wave0[g] = true;
        }
        assert!(seen_wave0.iter().all(|&b| b), "Wave 0 must activate all 8 TX sender threads");
        // Wave 1 (`sock_order[8..16]`) must also cover all 8 distinct groups.
        let mut seen_wave1 = [false; 8];
        for &p in &w.sock_order[8..16] {
            let g = p % udp::PIPE_SENDERS;
            assert!(!seen_wave1[g], "Wave 1 collided two ports onto tx-{g}: {:?}", &w.sock_order[8..16]);
            seen_wave1[g] = true;
        }
        assert!(seen_wave1.iter().all(|&b| b), "Wave 1 must cover remaining 8 ports");
    }

    #[test]
    fn per_socket_survey_phase_balances_all_ports_evenly() {
        let map = generate_warehouse_map();
        let mut w = World::new(42, map, 16, 1, false, dummy_stats());
        // Simulate tide-bot connecting 640 players round-robin across 16 ports (sock = i % 16)
        for i in 0..640u32 {
            let sock = (i as usize) % 16;
            w.add_player(i + 1, dummy_session(i + 1, sock), &format!("b{i}"));
        }
        for (sock, list) in w.sock_views.iter().enumerate() {
            assert_eq!(list.len(), 40);
            let mut phase_counts = [0usize; 4];
            for (_, view) in list {
                phase_counts[view.survey_phase as usize] += 1;
            }
            assert_eq!(
                phase_counts, [10, 10, 10, 10],
                "port {sock} must have exact 25% survey split across 4 ticks (zero mod-16 aliasing)"
            );
        }
    }

    #[test]
    fn cart_tier_monotonic_and_thief_contraband_distinct() {
        let map = generate_warehouse_map();
        let mut w = World::new(42, map, 2, 1, false, dummy_stats());
        w.add_player(1, dummy_session(1, 0), "SocksHoarder");
        w.add_player(2, dummy_session(2, 1), "Pickpocket");
        let s1 = *w.conn_slot.get(&1).unwrap();
        let s2 = *w.conn_slot.get(&2).unwrap();
        w.xs[s1] = 3800.0;
        w.ys[s1] = 3800.0;
        w.xs[s2] = 3805.0;
        w.ys[s2] = 3800.0;
        {
            let p1 = w.players[s1].as_mut().unwrap();
            p1.unbanked = 100;
            p1.cart_tier = tier_for_unbanked(p1.unbanked);
        }
        w.refresh_flags(s1);
        assert_eq!(w.flags[s1] & 7, 3);
        w.on_snatch(s2, w.ids[s1]);
        assert_eq!(w.flags[s1] & 7, 2);
        assert_eq!(w.flags[s2] & 7, 0);
        assert_ne!(w.flags[s2] & FLAG_CONTRABAND, 0);
    }

    #[test]
    fn moving_and_churning_visibility_info_before_state_and_leave_timing() {
        let map = TerrainMap::open();
        let mut w = World::new(42, map, 4, 1, false, dummy_stats());
        let mut rng = SplitMix64(7777);
        let mut next_conn = 1u32;

        for _ in 0..120 {
            let c = next_conn;
            next_conn += 1;
            w.add_player(c, dummy_session(c, (c as usize) % 4), &format!("m{c}"));
            let s = *w.conn_slot.get(&c).unwrap();
            w.xs[s] = 5000.0 + (rng.f64() as f32 - 0.5) * 320.0;
            w.ys[s] = 5000.0 + (rng.f64() as f32 - 0.5) * 320.0;
            let ang = rng.f64() as f32 * std::f32::consts::TAU;
            w.dirs[s] = unit_dir(ang.cos(), ang.sin());
        }

        // Track client-side known set (via S_INFO / S_LEAVE) per viewer ID
        let mut client_known: HashMap<u32, std::collections::HashSet<u32>> = HashMap::new();
        let mut last_seen: HashMap<(u32, u32), u32> = HashMap::new();
        let mut ws = WorkerScratch::default();

        for t in 0..64u32 {
            // Exercise BOTH small churn (3 players) AND mass departure (>16 players -> spatial retired index!)
            if t > 0 && t % 4 == 0 {
                let drop_n = if t == 20 { 32 } else { 3 };
                let victims: Vec<usize> = w.conn_slot.values().copied().take(drop_n).collect();
                for s in victims {
                    w.remove_player(s);
                }
                for _ in 0..drop_n {
                    let c = next_conn;
                    next_conn += 1;
                    w.add_player(c, dummy_session(c, (c as usize) % 4), &format!("m{c}"));
                    let s = *w.conn_slot.get(&c).unwrap();
                    w.xs[s] = 5000.0 + (rng.f64() as f32 - 0.5) * 260.0;
                    w.ys[s] = 5000.0 + (rng.f64() as f32 - 0.5) * 260.0;
                    let ang = rng.f64() as f32 * std::f32::consts::TAU;
                    w.dirs[s] = unit_dir(ang.cos(), ang.sin());
                }
            }
            // Spawn 2 newcomers on non-multiple-of-4 ticks too (exercises `nearby()` fresh_seen path!)
            if t % 4 == 2 {
                for _ in 0..2 {
                    let c = next_conn;
                    next_conn += 1;
                    w.add_player(c, dummy_session(c, (c as usize) % 4), &format!("f{c}"));
                    let s = *w.conn_slot.get(&c).unwrap();
                    w.xs[s] = 5000.0 + (rng.f64() as f32 - 0.5) * 160.0;
                    w.ys[s] = 5000.0 + (rng.f64() as f32 - 0.5) * 160.0;
                    let ang = rng.f64() as f32 * std::f32::consts::TAU;
                    w.dirs[s] = unit_dir(ang.cos(), ang.sin());
                }
            }
            // Flip flags on a few players each tick
            for s in 0..w.alive.len() {
                if w.alive[s] && (s as u32 + t).is_multiple_of(17) {
                    w.flags[s] ^= FLAG_CONTRABAND;
                }
            }

            w.simulate();
            w.rebuild_grid();

            let bchunks = Vec::new();
            let ctx = FanCtx {
                tick: w.tick,
                alive: &w.alive,
                ids: &w.ids,
                xs: &w.xs,
                ys: &w.ys,
                flags: &w.flags,
                layers: &w.layers,
                move_seq: &w.move_seq,
                join_tick: &w.join_tick,
                info_frames: &w.info_frames,
                info_lens: &w.info_lens,
                chats: &w.chats,
                chat_speakers: &w.chat_speakers,
                grid: &w.grid,
                history: &w.history,
                bchunks: &bchunks,
                hotspot_k: w.hotspot_k,
                hotspot_frame: &w.hotspot_frame,
                boss_frame: &[],
                lb_frame: &[],
                pa_frame: &[],
                pa_seq: 0,
                boss_x: 0.0,
                boss_y: 0.0,
            };
            for list in &mut w.sock_views {
                for (slot, view) in list.iter_mut() {
                    let v = *slot;
                    build_view(v, view, &ctx, &mut ws);
                    let vid = ctx.ids[v];
                    let known = client_known.entry(vid).or_default();

                    // Process reliable S_INFO and S_LEAVE first (exact wire order before STATE!)
                    for_each_frame(&view.rel_out, |op, p| {
                        let mut r = Rd::new(p);
                        if op == S_INFO {
                            let id = r.u32().unwrap();
                            let _ = r.str().unwrap();
                            assert!(known.insert(id), "duplicate S_INFO for already-known id {id} on tick {t}");
                        } else if op == S_LEAVE {
                            let _tick = r.u32().unwrap();
                            let n = u16::from_le_bytes([r.u8().unwrap(), r.u8().unwrap()]);
                            for _ in 0..n {
                                let id = r.u32().unwrap();
                                assert!(known.remove(&id), "S_LEAVE for unknown id {id} on tick {t}");
                            }
                        }
                        true
                    })
                    .unwrap();

                    let (vx, vy) = (ctx.xs[v], ctx.ys[v]);
                    let mut this_tick = std::collections::HashSet::new();
                    for rec in collect_span_recs(&ws, ctx.grid) {
                        let tid = u32::from_le_bytes(rec[0..4].try_into().unwrap());
                        let tx = f32::from_le_bytes(rec[4..8].try_into().unwrap());
                        let ty = f32::from_le_bytes(rec[8..12].try_into().unwrap());
                        assert_ne!(tid, vid, "viewer saw self");
                        assert!(this_tick.insert(tid), "duplicate STATE for {tid} on tick {t}");
                        assert!(known.contains(&tid), "STATE for {tid} before S_INFO on tick {t}!");
                        let d = ((tx - vx).powi(2) + (ty - vy).powi(2)).sqrt();
                        assert!(d <= 150.001, "over-shared {tid} at d={d}");
                        last_seen.insert((vid, tid), t);
                    }
                    view.rel_out.clear();
                    view.events.clear();
                }
            }

            // Every near pair (<=50u) MUST have been seen THIS exact tick!
            for a in 0..w.alive.len() {
                if !w.alive[a] {
                    continue;
                }
                for b in 0..w.alive.len() {
                    if !w.alive[b] || a == b {
                        continue;
                    }
                    let d = ((w.xs[a] - w.xs[b]).powi(2) + (w.ys[a] - w.ys[b]).powi(2)).sqrt();
                    if d <= 50.0 {
                        assert_eq!(
                            last_seen.get(&(w.ids[a], w.ids[b])).copied(),
                            Some(t),
                            "missed near pair on tick {t} at d={d}"
                        );
                    }
                }
            }
            w.end_tick();
        }
    }

    #[test]
    fn r2_omega_spawn_avoids_atriums_and_low_cluster_variance() {
        let map = generate_warehouse_map();
        let mut w = World::new(42, map, 4, 2, false, dummy_stats());
        let centers = [66.5f32 * 25.0, 186.5 * 25.0, 306.5 * 25.0];
        let mut bins = vec![0u32; 34 * 34]; // 300x300u tiles across 10,000x10,000
        for _ in 0..4000 {
            let (x, y) = w.spawn_point();
            let cell = TerrainMap::cell_of(x, y);
            assert!(w.map.allowed(cell, 0), "spawn ({x}, {y}) must be on Layer 0");
            for &cy in &centers {
                for &cx in &centers {
                    let d = ((x - cx).powi(2) + (y - cy).powi(2)).sqrt();
                    assert!(d >= 375.0, "spawn ({x}, {y}) landed inside 375u Atrium radius (d={d:.1})");
                }
            }
            let bx = ((x / 300.0) as usize).min(33);
            let by = ((y / 300.0) as usize).min(33);
            bins[by * 34 + bx] += 1;
        }
        let max_bin = *bins.iter().max().unwrap();
        assert!(max_bin <= 9, "R2-Omega spawn cluster too high: max_bin={max_bin}");
    }

    #[test]
    fn lpt_fanout_and_lazy_morton_preserve_view_loc() {
        let map = generate_warehouse_map();
        let stats = dummy_stats();
        let mut w = World::new(42, map, 16, 4, false, stats.clone());
        let mut next_conn = 1u32;
        for _ in 0..640 {
            let c = next_conn;
            next_conn += 1;
            // Skew socket weights deliberately so LPT reorders sock_order across ticks!
            let sock = if c <= 200 { 15 } else { (c as usize) % 16 };
            w.add_player(c, dummy_session(c, sock), &format!("g{c}"));
            let s = *w.conn_slot.get(&c).unwrap();
            w.dirs[s] = unit_dir(1.0, 0.5);
        }
        for t in 0..32u32 {
            if t == 5 || t == 17 {
                let victims: Vec<usize> = w.conn_slot.values().copied().take(24).collect();
                for s in victims {
                    w.remove_player(s);
                }
                for _ in 0..24 {
                    let c = next_conn;
                    next_conn += 1;
                    w.add_player(c, dummy_session(c, (c as usize) % 16), &format!("n{c}"));
                }
            }
            w.simulate();
            w.rebuild_grid();
            let _ = w.fanout(&stats);
            // Heaviest socket 15 must be scheduled first from tick 0 (count fallback) and every phase!
            assert_eq!(w.sock_order[0], 15, "4-phase LPT must schedule heaviest port first on tick {t}");
            // Verify view_loc exact bijection after every tick (including lazy Morton sort ticks 0 and 16!)
            let mut total_views = 0usize;
            for (sock_idx, list) in w.sock_views.iter().enumerate() {
                for (idx, &(slot, _)) in list.iter().enumerate() {
                    assert!(w.alive[slot]);
                    assert_eq!(w.view_loc[slot], (sock_idx, idx));
                    total_views += 1;
                }
            }
            assert_eq!(total_views, w.online);
            w.end_tick();
        }
    }

    /// Adversarial boundary stress test right at `d = 149.99 / 150.01`, `age = 1..=4`,
    /// `view.fresh_seen` empty <-> non-empty transitions, and same-tick disconnect + slot reuse
    /// across all 3 specialized `survey()` branches (`previously_full`, `!previously_possible`, mixed)
    /// plus `nearby()`.
    #[test]
    fn adversarial_boundary_aoi_fresh_seen_and_same_tick_slot_reuse() {
        let map = TerrainMap::open();
        let mut w = World::new(42, map, 2, 1, false, dummy_stats());
        let mut next_conn = 1u32;
        let mut spawn_at = |w: &mut World, x: f32, y: f32, dx: f32, dy: f32| -> usize {
            let c = next_conn;
            next_conn += 1;
            w.add_player(c, dummy_session(c, 0), &format!("a{c}"));
            let s = *w.conn_slot.get(&c).unwrap();
            w.xs[s] = x;
            w.ys[s] = y;
            w.dirs[s] = unit_dir(dx, dy);
            s
        };

        // Viewer stationary at (5000, 5000) -> survey on ticks 0, 4, 8, 12, ...
        let v_slot = spawn_at(&mut w, 5000.0, 5000.0, 0.0, 0.0);
        // 1. `previously_full` boundary crosser: starts at d=135 (inside safe=129? starts at 120, walks out across 150)
        let _p_out = spawn_at(&mut w, 5140.0, 5000.0, 1.0, 0.0); // crosses 150 at tick 2-3
        // 2. Right on exact boundary: 149.99 -> steps to 154.99
        let _p_edge_out = spawn_at(&mut w, 5149.99, 5000.0, 1.0, 0.0);
        // 3. Just outside boundary: 150.01 -> steps in to 145.01
        let _p_edge_in = spawn_at(&mut w, 5150.01, 5000.0, -1.0, 0.0);
        // 4. `!previously_possible` far entrant: starts at d=168 -> walks in to d=148 over 4 ticks
        let _p_far_in = spawn_at(&mut w, 5168.0, 5000.0, -1.0, 0.0);
        // 5. Same-tick disconnect + slot reuse victim inside AOI (d=10)
        let mut reuse_slot = spawn_at(&mut w, 5010.0, 5000.0, 0.0, 0.0);

        let mut known = std::collections::HashSet::<u32>::new();
        let mut ws = WorkerScratch::default();

        for t in 0..20u32 {
            // Tick 1 (nearby): spawn fresh player within 50u -> fresh_seen becomes non-empty,
            // then walks out past 150u or disconnects!
            if t == 1 {
                let _fresh_near = spawn_at(&mut w, 5045.0, 5000.0, 1.0, 0.0);
            }
            // Tick 2 (nearby): disconnect `reuse_slot` and immediately reuse its exact slot on same tick
            // inside `nearby` (<50u)!
            if t == 2 {
                w.remove_player(reuse_slot);
                let new_slot = spawn_at(&mut w, 5020.0, 5000.0, 0.0, 0.0);
                assert_eq!(new_slot, reuse_slot, "must exercise exact same-tick slot reuse");
                reuse_slot = new_slot;
            }
            // Tick 5 (nearby): spawn fresh near player who disconnects on tick 6 BEFORE tick 8 survey,
            // and another player immediately reuses its slot at d=15u!
            if t == 5 {
                w.remove_player(reuse_slot);
                reuse_slot = spawn_at(&mut w, 5030.0, 5000.0, 0.0, 0.0);
            }
            if t == 6 {
                w.remove_player(reuse_slot);
                reuse_slot = spawn_at(&mut w, 5015.0, 5000.0, 0.0, 0.0);
            }
            // Tick 9 (nearby): no fresh spawns -> fresh_seen stays empty -> exercises has_fresh=false path!
            // Tick 13 (nearby): spawn fresh player at d=49.9 walking OUT so by tick 16 it is at d=64.9 (still inside AOI)
            if t == 13 {
                let _ = spawn_at(&mut w, 5049.9, 5000.0, 1.0, 0.0);
            }
            // Tick 14: spawn fresh player at d=148 (outside 50u nearby, inside 150u survey) -> exercises survey fresh_head!
            if t == 14 {
                let _ = spawn_at(&mut w, 5148.0, 5000.0, 0.0, 0.0);
            }

            w.simulate();
            w.rebuild_grid();
            let bchunks = Vec::new();
            let ctx = FanCtx {
                tick: w.tick,
                alive: &w.alive,
                ids: &w.ids,
                xs: &w.xs,
                ys: &w.ys,
                flags: &w.flags,
                layers: &w.layers,
                move_seq: &w.move_seq,
                join_tick: &w.join_tick,
                info_frames: &w.info_frames,
                info_lens: &w.info_lens,
                chats: &w.chats,
                chat_speakers: &w.chat_speakers,
                grid: &w.grid,
                history: &w.history,
                bchunks: &bchunks,
                hotspot_k: w.hotspot_k,
                hotspot_frame: &w.hotspot_frame,
                boss_frame: &[],
                lb_frame: &[],
                pa_frame: &[],
                pa_seq: 0,
                boss_x: 0.0,
                boss_y: 0.0,
            };
            let (sock, idx) = w.view_loc[v_slot];
            let view = &mut w.sock_views[sock][idx].1;
            build_view(v_slot, view, &ctx, &mut ws);

            for_each_frame(&view.rel_out, |op, p| {
                let mut r = Rd::new(p);
                if op == S_INFO {
                    let id = r.u32().unwrap();
                    let _ = r.str().unwrap();
                    assert!(known.insert(id), "duplicate S_INFO for id {id} on tick {t}");
                } else if op == S_LEAVE {
                    let _tk = r.u32().unwrap();
                    let n = u16::from_le_bytes([r.u8().unwrap(), r.u8().unwrap()]);
                    for _ in 0..n {
                        let id = r.u32().unwrap();
                        assert!(known.remove(&id), "S_LEAVE for unknown id {id} on tick {t}");
                    }
                }
                true
            })
            .unwrap();

            let mut seen_now = std::collections::HashSet::new();
            for rec in collect_span_recs(&ws, ctx.grid) {
                let tid = u32::from_le_bytes(rec[0..4].try_into().unwrap());
                assert!(seen_now.insert(tid), "duplicate STATE for {tid} on tick {t}");
                assert!(known.contains(&tid), "STATE before S_INFO for {tid} on tick {t}");
            }
            // On survey ticks (`t % 4 == 0`), `known` MUST equal the exact set of alive players within <=150u!
            if t % 4 == 0 {
                let mut expected = std::collections::HashSet::new();
                for s in 0..w.alive.len() {
                    if !w.alive[s] || s == v_slot {
                        continue;
                    }
                    let dx = w.xs[s] - w.xs[v_slot];
                    let dy = w.ys[s] - w.ys[v_slot];
                    if dx * dx + dy * dy <= AOI2 {
                        expected.insert(w.ids[s]);
                    }
                }
                assert_eq!(known, expected, "known set mismatch on survey tick {t}");
                assert_eq!(seen_now, expected, "STATE set mismatch on survey tick {t}");
            }
            view.rel_out.clear();
            view.events.clear();
            w.end_tick();
        }
    }

    #[test]
    fn simd_dual_mask_exact_across_dense_cell_chunks() {
        // Exercises >64 players packed in dense perimeter & interior cells (multi-32-bit chunks + tail)
        // across 24 ticks with moving viewer, fresh joins, and exact S_INFO / S_LEAVE / STATE equivalence.
        let mut w = World::new(7, TerrainMap::open(), 2, 1, false, Arc::new(NetStats::default()));
        let mut next_conn = 500u32;
        let mut spawn_at = |w: &mut World, x: f32, y: f32, dx: f32, dy: f32| {
            next_conn += 1;
            let s = dummy_session(next_conn, (next_conn as usize) & 1);
            w.add_player(next_conn, s, &format!("p{next_conn}"));
            let slot = *w.conn_slot.get(&next_conn).unwrap();
            w.xs[slot] = x;
            w.ys[slot] = y;
            w.dirs[slot] = unit_dir(dx, dy);
            slot
        };

        let v_slot = spawn_at(&mut w, 5000.0, 5000.0, 1.0, 0.25);
        // 75 players packed across [5120..5175] x [4985..5015] (straddling safe=129, AOI=150, possible=171!)
        for i in 0..75u32 {
            let x = 5120.0 + (i % 25) as f32 * 2.2;
            let y = 4990.0 + (i / 25) as f32 * 8.0;
            let dx = if i % 3 == 0 { -1.0 } else if i % 3 == 1 { 1.0 } else { 0.0 };
            let dy = if i % 2 == 0 { 0.5 } else { -0.5 };
            spawn_at(&mut w, x, y, dx, dy);
        }
        // Plus 45 players packed near viewer (< 55u) to test SIMD nearby() multi-chunk spans!
        for i in 0..45u32 {
            let x = 4980.0 + (i % 15) as f32 * 3.8;
            let y = 4980.0 + (i / 15) as f32 * 18.0;
            spawn_at(&mut w, x, y, 0.3, -0.4);
        }

        let mut known = std::collections::HashSet::<u32>::new();
        let mut ws = WorkerScratch::default();

        for t in 0..24u32 {
            if t == 3 || t == 9 || t == 17 {
                // Inject fresh spawns inside the dense perimeter cell to exercise `no_fresh == false` path!
                let (vx, vy) = (w.xs[v_slot], w.ys[v_slot]);
                spawn_at(&mut w, vx + 135.0, vy + 5.0, -1.0, 0.0);
                spawn_at(&mut w, vx + 42.0, vy - 4.0, 1.0, 0.0);
            }
            w.simulate();
            w.rebuild_grid();
            let bchunks = Vec::new();
            let ctx = FanCtx {
                tick: w.tick,
                alive: &w.alive,
                ids: &w.ids,
                xs: &w.xs,
                ys: &w.ys,
                flags: &w.flags,
                layers: &w.layers,
                move_seq: &w.move_seq,
                join_tick: &w.join_tick,
                info_frames: &w.info_frames,
                info_lens: &w.info_lens,
                chats: &w.chats,
                chat_speakers: &w.chat_speakers,
                grid: &w.grid,
                history: &w.history,
                bchunks: &bchunks,
                hotspot_k: w.hotspot_k,
                hotspot_frame: &w.hotspot_frame,
                boss_frame: &[],
                lb_frame: &[],
                pa_frame: &[],
                pa_seq: 0,
                boss_x: 0.0,
                boss_y: 0.0,
            };
            let (sock, idx) = w.view_loc[v_slot];
            let view = &mut w.sock_views[sock][idx].1;
            build_view(v_slot, view, &ctx, &mut ws);

            for_each_frame(&view.rel_out, |op, p| {
                let mut r = Rd::new(p);
                if op == S_INFO {
                    let id = r.u32().unwrap();
                    let _ = r.str().unwrap();
                    assert!(known.insert(id), "duplicate S_INFO for {id} at tick {t}");
                } else if op == S_LEAVE {
                    let _tk = r.u32().unwrap();
                    let n = u16::from_le_bytes([r.u8().unwrap(), r.u8().unwrap()]);
                    for _ in 0..n {
                        let id = r.u32().unwrap();
                        assert!(known.remove(&id), "S_LEAVE for unknown {id} at tick {t}");
                    }
                }
                true
            })
            .unwrap();

            let mut seen_now = std::collections::HashSet::new();
            for rec in collect_span_recs(&ws, ctx.grid) {
                let tid = u32::from_le_bytes(rec[0..4].try_into().unwrap());
                assert!(seen_now.insert(tid), "duplicate STATE for {tid} at tick {t}");
                assert!(known.contains(&tid), "STATE before S_INFO for {tid} at tick {t}");
            }
            if t % 4 == 0 {
                let mut expected = std::collections::HashSet::new();
                for s in 0..w.alive.len() {
                    if !w.alive[s] || s == v_slot {
                        continue;
                    }
                    let dx = w.xs[s] - w.xs[v_slot];
                    let dy = w.ys[s] - w.ys[v_slot];
                    if dx * dx + dy * dy <= AOI2 {
                        expected.insert(w.ids[s]);
                    }
                }
                assert_eq!(known, expected, "known mismatch on survey tick {t}");
                assert_eq!(seen_now, expected, "STATE mismatch on survey tick {t}");
            } else {
                // On nearby ticks, every player <= 50u must be in seen_now!
                for s in 0..w.alive.len() {
                    if !w.alive[s] || s == v_slot {
                        continue;
                    }
                    let dx = w.xs[s] - w.xs[v_slot];
                    let dy = w.ys[s] - w.ys[v_slot];
                    if dx * dx + dy * dy <= NEAR2 {
                        assert!(seen_now.contains(&w.ids[s]), "missed near player {} at tick {t}", w.ids[s]);
                    }
                }
            }
            view.rel_out.clear();
            view.events.clear();
            w.end_tick();
        }
    }

    #[test]
    fn prev4_and_stationary_fast_paths_exact_across_slot_reuse() {
        let mut w = World::new(1, TerrainMap::open(), 2, 1, false, dummy_stats());
        let mut next_c = 1u32;
        let mut spawn_at = |w: &mut World, x: f32, y: f32, dx: f32, dy: f32| -> usize {
            let c = next_c;
            next_c += 1;
            w.add_player(c, dummy_session(c, 0), &format!("S{c}"));
            let slot = *w.conn_slot.get(&c).unwrap();
            w.xs[slot] = x;
            w.ys[slot] = y;
            w.dirs[slot] = unit_dir(dx, dy);
            slot
        };

        // Stationary viewer (switches to moving halfway through!)
        let v_slot = spawn_at(&mut w, 5000.0, 5000.0, 0.0, 0.0);
        // 40 stationary targets + 40 moving targets straddling 140..160u perimeter
        let mut victim_slots = Vec::new();
        for i in 0..80u32 {
            let x = 5132.0 + (i % 20) as f32 * 1.5;
            let y = 4992.0 + (i / 20) as f32 * 4.0;
            let (dx, dy) = if i % 2 == 0 { (0.0, 0.0) } else { (-1.0, 0.2) };
            let sl = spawn_at(&mut w, x, y, dx, dy);
            if i < 10 {
                victim_slots.push(sl);
            }
        }

        let mut known = std::collections::HashSet::<u32>::new();
        let mut ws = WorkerScratch::default();

        for t in 0..24u32 {
            if t == 10 {
                // Disconnect 5 players and immediately reuse their slots at new coordinates!
                for &vs in &victim_slots[..5] {
                    w.remove_player(vs);
                }
                for k in 0..5 {
                    spawn_at(&mut w, 5020.0 + k as f32 * 30.0, 5000.0, 0.0, 1.0);
                }
            }
            if t == 12 {
                // Viewer starts moving after being stationary for 12 ticks!
                w.dirs[v_slot] = unit_dir(1.0, 0.0);
            }
            w.simulate();
            w.rebuild_grid();
            let bchunks = Vec::new();
            let ctx = FanCtx {
                tick: w.tick,
                alive: &w.alive,
                ids: &w.ids,
                xs: &w.xs,
                ys: &w.ys,
                flags: &w.flags,
                layers: &w.layers,
                move_seq: &w.move_seq,
                join_tick: &w.join_tick,
                info_frames: &w.info_frames,
                info_lens: &w.info_lens,
                chats: &w.chats,
                chat_speakers: &w.chat_speakers,
                grid: &w.grid,
                history: &w.history,
                bchunks: &bchunks,
                hotspot_k: w.hotspot_k,
                hotspot_frame: &w.hotspot_frame,
                boss_frame: &[],
                lb_frame: &[],
                pa_frame: &[],
                pa_seq: 0,
                boss_x: 0.0,
                boss_y: 0.0,
            };
            let (sock, idx) = w.view_loc[v_slot];
            let view = &mut w.sock_views[sock][idx].1;
            build_view(v_slot, view, &ctx, &mut ws);

            for_each_frame(&view.rel_out, |op, p| {
                let mut r = Rd::new(p);
                if op == S_INFO {
                    let id = r.u32().unwrap();
                    let _ = r.str().unwrap();
                    assert!(known.insert(id), "duplicate S_INFO for {id} at tick {t}");
                } else if op == S_LEAVE {
                    let _tk = r.u32().unwrap();
                    let n = u16::from_le_bytes([r.u8().unwrap(), r.u8().unwrap()]);
                    for _ in 0..n {
                        let id = r.u32().unwrap();
                        assert!(known.remove(&id), "S_LEAVE for unknown {id} at tick {t}");
                    }
                }
                true
            })
            .unwrap();

            let mut seen_now = std::collections::HashSet::new();
            for rec in collect_span_recs(&ws, ctx.grid) {
                let tid = u32::from_le_bytes(rec[0..4].try_into().unwrap());
                assert!(seen_now.insert(tid), "duplicate STATE for {tid} at tick {t}");
                assert!(known.contains(&tid), "STATE before S_INFO for {tid} at tick {t}");
            }
            if t % 4 == 0 {
                let mut expected = std::collections::HashSet::new();
                for s in 0..w.alive.len() {
                    if !w.alive[s] || s == v_slot {
                        continue;
                    }
                    let dx = w.xs[s] - w.xs[v_slot];
                    let dy = w.ys[s] - w.ys[v_slot];
                    if dx * dx + dy * dy <= AOI2 {
                        expected.insert(w.ids[s]);
                    }
                }
                assert_eq!(known, expected, "known mismatch on survey tick {t}");
                assert_eq!(seen_now, expected, "STATE mismatch on survey tick {t}");
            }
            view.rel_out.clear();
            view.events.clear();
            w.end_tick();
        }
    }

    #[test]
    fn compact_vortex_state_frame_roundtrip_matches_client() {
        let mut w = World::new(1, TerrainMap::open(), 2, 1, false, dummy_stats());
        w.boss.x = 5123.0;
        w.boss.y = 4877.0;
        w.boss.tx = 5200.0;
        w.boss.ty = 4900.0;
        w.boss.update_spine();
        w.boss_shots.push(BossShot {
            owner_slot: usize::MAX,
            x: 5150.0,
            y: 4860.0,
            vx: 1.0,
            vy: 0.0,
            ttl: 10,
        });
        w.boss_zones.push(HazardZone { x: 5100.0, y: 4920.0, r: 68.0, age: 13, fuse: 26 });
        w.encode_boss_frame();
        assert!(w.boss_frame.len() <= 240, "compact boss_frame bloated to {} B", w.boss_frame.len());
        let mut parsed = false;
        for_each_frame(&w.boss_frame, |op, p| {
            assert_eq!(op, S_VORTEX_STATE);
            let mut r = Rd::new(p);
            let _king_id = r.u32().unwrap();
            let _kx = r.f32().unwrap();
            let _ky = r.f32().unwrap();
            let _klen = r.f32().unwrap();
            let ns = r.u8().unwrap();
            assert_eq!(ns, 0);
            let ax = r.f32().unwrap();
            let ay = r.f32().unwrap();
            assert!((ax - 5123.0).abs() < 1.0 && (ay - 4877.0).abs() < 1.0);
            let n_orbs = r.u8().unwrap() as usize;
            for _ in 0..n_orbs {
                let _oid = r.u32().unwrap();
                let _rx = i16::from_le_bytes([r.u8().unwrap(), r.u8().unwrap()]);
                let _ry = i16::from_le_bytes([r.u8().unwrap(), r.u8().unwrap()]);
                let _val = u16::from_le_bytes([r.u8().unwrap(), r.u8().unwrap()]);
                let _kind = r.u8().unwrap();
            }
            let alive = r.u8().unwrap();
            assert_eq!(alive, 1);
            let _lv = r.u8().unwrap();
            let _ph = r.u8().unwrap();
            let _st = r.u8().unwrap();
            let _hp = u16::from_le_bytes([r.u8().unwrap(), r.u8().unwrap()]);
            let _mhp = u16::from_le_bytes([r.u8().unwrap(), r.u8().unwrap()]);
            let bx = r.f32().unwrap();
            let by = r.f32().unwrap();
            assert!((bx - 5123.0).abs() < 1.0 && (by - 4877.0).abs() < 1.0);
            let _ang = r.f32().unwrap();
            let tx = bx + i16::from_le_bytes([r.u8().unwrap(), r.u8().unwrap()]) as f32;
            let ty = by + i16::from_le_bytes([r.u8().unwrap(), r.u8().unwrap()]) as f32;
            assert!((tx - 5200.0).abs() <= 1.0 && (ty - 4900.0).abs() <= 1.0);
            let n_segs = r.u8().unwrap() as usize;
            assert!((1..=12).contains(&n_segs));
            for _ in 0..n_segs {
                let _sx = i16::from_le_bytes([r.u8().unwrap(), r.u8().unwrap()]);
                let _sy = i16::from_le_bytes([r.u8().unwrap(), r.u8().unwrap()]);
            }
            let n_shots = r.u8().unwrap() as usize;
            assert_eq!(n_shots, 1);
            for _ in 0..n_shots {
                let is_b = r.u8().unwrap();
                assert_eq!(is_b, 1);
                let sx = ax + i16::from_le_bytes([r.u8().unwrap(), r.u8().unwrap()]) as f32;
                let sy = ay + i16::from_le_bytes([r.u8().unwrap(), r.u8().unwrap()]) as f32;
                assert!((sx - 5150.0).abs() <= 1.0 && (sy - 4860.0).abs() <= 1.0);
            }
            let n_zones = r.u8().unwrap() as usize;
            assert_eq!(n_zones, 1);
            for _ in 0..n_zones {
                let zx = ax + i16::from_le_bytes([r.u8().unwrap(), r.u8().unwrap()]) as f32;
                let zy = ay + i16::from_le_bytes([r.u8().unwrap(), r.u8().unwrap()]) as f32;
                let zr = r.u8().unwrap();
                let pct = r.u8().unwrap();
                assert!((zx - 5100.0).abs() <= 1.0 && (zy - 4920.0).abs() <= 1.0);
                assert_eq!(zr, 68);
                assert_eq!(pct, 50);
            }
            assert!(r.u8().is_none(), "trailing unparsed bytes in compact S_VORTEX_STATE");
            parsed = true;
            true
        })
        .unwrap();
        assert!(parsed);
    }

    #[test]
    #[ignore]
    fn bench_30k_hotspot_pipeline() {
        let map = generate_warehouse_map();
        let stats = dummy_stats();
        let workers = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(8).min(8);
        let mut w = World::new(42, map, 16, workers, false, stats.clone());
        let (hx, hy) = (w.hotspot.x as f32, w.hotspot.y as f32);
        let mut rng = SplitMix64(1337);
        let n = 30_000usize;
        for i in 0..n {
            let conn = (i + 1) as u32;
            w.add_player(conn, dummy_session(conn, i & 15), &format!("Bot{i}"));
            let slot = *w.conn_slot.get(&conn).unwrap();
            if i < 12_000 {
                // 40% chasers inside r=300u around hotspot + moving slightly like real crowd churn
                let a = rng.f64() as f32 * std::f32::consts::TAU;
                let d = (rng.f64() as f32).sqrt() * 300.0;
                w.xs[slot] = (hx + a.cos() * d).clamp(25.0, 9975.0);
                w.ys[slot] = (hy + a.sin() * d).clamp(25.0, 9975.0);
                let ma = rng.f64() as f32 * std::f32::consts::TAU;
                w.dirs[slot] = if i % 4 == 0 { (ma.cos(), ma.sin()) } else { (0.0, 0.0) };
            } else {
                let ma = rng.f64() as f32 * std::f32::consts::TAU;
                w.dirs[slot] = (ma.cos(), ma.sin());
            }
        }
        // Warmup 8 ticks (2 full 4-tick survey cycles) and auto-ack reliable streams
        for _ in 0..8 {
            w.simulate();
            w.rebuild_grid();
            let _ = w.fanout(&stats);
            for list in &w.sock_views {
                for (_, view) in list {
                    if let Some(s) = view.session.as_ref() {
                        s.peer_ack.store(view.tx.next_seq, Ordering::Relaxed);
                    }
                }
            }
            w.end_tick();
        }
        // Measure 40 ticks (2 seconds of 30,000-player full workload, including 1 morton sort tick!)
        let (mut sim_us, mut grid_us, mut fan_us, mut worst_us, mut bytes) = (0u128, 0u128, 0u128, 0u128, 0u64);
        let ticks = 40u32;
        for _ in 0..ticks {
            let t0 = Instant::now();
            w.advance_hotspot();
            w.simulate();
            let t1 = Instant::now();
            w.rebuild_grid();
            let t2 = Instant::now();
            bytes += w.fanout(&stats);
            let t3 = Instant::now();
            for list in &w.sock_views {
                for (_, view) in list {
                    if let Some(s) = view.session.as_ref() {
                        s.peer_ack.store(view.tx.next_seq, Ordering::Relaxed);
                    }
                }
            }
            w.end_tick();
            sim_us += (t1 - t0).as_micros();
            grid_us += (t2 - t1).as_micros();
            fan_us += (t3 - t2).as_micros();
            worst_us = worst_us.max((t3 - t0).as_micros());
        }
        let secs = ticks as f64 / 20.0;
        let gbps = (bytes as f64 * 8.0) / secs / 1e9;
        let bps = (bytes as f64) / secs / n as f64;
        // Also measure pure AOI (`build_view` only) split into `survey()` vs `nearby()`,
        // plus span counts and both Rest (95% stationary) and Transit (100% moving) modes!
        let measure_aoi = |w: &mut World, label: &str| {
            let bchunks: Vec<Arc<Vec<u8>>> = Vec::new();
            let ctx = FanCtx {
                tick: w.tick,
                alive: &w.alive,
                ids: &w.ids,
                xs: &w.xs,
                ys: &w.ys,
                flags: &w.flags,
                layers: &w.layers,
                move_seq: &w.move_seq,
                join_tick: &w.join_tick,
                info_frames: &w.info_frames,
                info_lens: &w.info_lens,
                chats: &w.chats,
                chat_speakers: &w.chat_speakers,
                grid: &w.grid,
                history: &w.history,
                bchunks: &bchunks,
                hotspot_k: w.hotspot_k,
                hotspot_frame: &w.hotspot_frame,
                boss_frame: &w.boss_frame,
                lb_frame: &w.lb_frame,
                pa_frame: &w.pa_frame,
                pa_seq: w.pa_seq,
                boss_x: w.boss.x,
                boss_y: w.boss.y,
            };
            let nsocks = w.sock_views.len();
            let views_ptr = ViewListsPtr(w.sock_views.as_mut_ptr());
            let ws_arr = &w.worker_scratch;
            let next_s = AtomicUsize::new(0);
            let survey_ns = AtomicU64::new(0);
            let nearby_ns = AtomicU64::new(0);
            let total_spans = AtomicU64::new(0);
            let total_rows = AtomicU64::new(0);
            let t0 = Instant::now();
            w.pool.run(&|wi| {
                let ws = unsafe { &mut *ws_arr[wi].0.get() };
                let (mut s_ns, mut n_ns, mut sp, mut rw) = (0u64, 0u64, 0u64, 0u64);
                loop {
                    let s = next_s.fetch_add(1, Ordering::Relaxed);
                    if s >= nsocks {
                        break;
                    }
                    let slice = unsafe { views_ptr.socket_slice(s) };
                    for (slot, view) in slice.iter_mut() {
                        let is_sv = view.survey_tick == NONE
                            || ctx.tick.wrapping_sub(view.survey_tick) >= 4
                            || (ctx.tick.wrapping_add(view.survey_phase as u32) & 3) == 0;
                        let ta = Instant::now();
                        build_view(*slot, view, &ctx, ws);
                        let dt = ta.elapsed().as_nanos() as u64;
                        if is_sv { s_ns += dt; } else { n_ns += dt; }
                        sp += ws.spans.len() as u64;
                        rw += ws.row_count as u64;
                        view.rel_out.clear();
                    }
                }
                survey_ns.fetch_add(s_ns, Ordering::Relaxed);
                nearby_ns.fetch_add(n_ns, Ordering::Relaxed);
                total_spans.fetch_add(sp, Ordering::Relaxed);
                total_rows.fetch_add(rw, Ordering::Relaxed);
            });
            let wall_ms = t0.elapsed().as_secs_f64() * 1000.0;
            eprintln!(
                "  AOI[{label}] wall {:.2}ms | survey_cpu {:.2}ms | nearby_cpu {:.2}ms | spans {} (avg {:.1}/v) | rows {} (avg {:.1}/span)",
                wall_ms,
                survey_ns.load(Ordering::Relaxed) as f64 / 1e6,
                nearby_ns.load(Ordering::Relaxed) as f64 / 1e6,
                total_spans.load(Ordering::Relaxed),
                total_spans.load(Ordering::Relaxed) as f64 / n as f64,
                total_rows.load(Ordering::Relaxed),
                total_rows.load(Ordering::Relaxed) as f64 / total_spans.load(Ordering::Relaxed).max(1) as f64,
            );
        };
        measure_aoi(&mut w, "25%-churn");
        // Now test 98% stationary hotspot (true rest state) after 5 stationary ticks
        for i in 0..12_000 {
            let conn = (i + 1) as u32;
            let slot = *w.conn_slot.get(&conn).unwrap();
            w.dirs[slot] = (0.0, 0.0);
        }
        for _ in 0..6 {
            w.simulate();
            w.rebuild_grid();
            let _ = w.fanout(&stats);
            for list in &w.sock_views {
                for (_, view) in list {
                    if let Some(s) = view.session.as_ref() {
                        s.peer_ack.store(view.tx.next_seq, Ordering::Relaxed);
                    }
                }
            }
            w.end_tick();
        }
        let t_rest = Instant::now();
        w.simulate();
        w.rebuild_grid();
        let _ = w.fanout(&stats);
        let rest_fan_ms = t_rest.elapsed().as_secs_f64() * 1000.0;
        w.end_tick();
        w.simulate();
        w.rebuild_grid();
        measure_aoi(&mut w, "100%-rest");
        // Now test 100% moving hotspot (worst-case transit)
        for i in 0..12_000 {
            let conn = (i + 1) as u32;
            let slot = *w.conn_slot.get(&conn).unwrap();
            w.dirs[slot] = (1.0, 0.0);
        }
        for _ in 0..5 {
            w.simulate();
            w.rebuild_grid();
            let _ = w.fanout(&stats);
            for list in &w.sock_views {
                for (_, view) in list {
                    if let Some(s) = view.session.as_ref() {
                        s.peer_ack.store(view.tx.next_seq, Ordering::Relaxed);
                    }
                }
            }
            w.end_tick();
        }
        let t_tr = Instant::now();
        w.simulate();
        w.rebuild_grid();
        let _ = w.fanout(&stats);
        let tr_fan_ms = t_tr.elapsed().as_secs_f64() * 1000.0;
        w.end_tick();
        w.simulate();
        w.rebuild_grid();
        measure_aoi(&mut w, "100%-transit");
        eprintln!(
            "BENCH_30K ({workers}w) | sim {:.2}ms | grid {:.2}ms | fanout {:.2}ms (rest_tot {:.2}ms | transit_tot {:.2}ms) | total {:.2}ms | worst {:.2}ms | payload {:.2} Gbps ({:.0} B/p/s) | kicks {} drops {}",
            sim_us as f64 / ticks as f64 / 1000.0,
            grid_us as f64 / ticks as f64 / 1000.0,
            fan_us as f64 / ticks as f64 / 1000.0,
            rest_fan_ms,
            tr_fan_ms,
            (sim_us + grid_us + fan_us) as f64 / ticks as f64 / 1000.0,
            worst_us as f64 / 1000.0,
            gbps,
            bps,
            stats.slow_kicks.load(Ordering::Relaxed),
            stats.tx_drops.load(Ordering::Relaxed),
        );
    }

    #[test]
    fn spawn_mask_clears_full_aoi_beyond_chaser_rest_disk() {
        let map = generate_warehouse_map();
        let mut w = World::new(42, map, 4, 2, false, dummy_stats());
        let centers = [66.5f32 * 25.0, 186.5 * 25.0, 306.5 * 25.0];
        for _ in 0..4000 {
            let (x, y) = w.spawn_point();
            for &cy in &centers {
                for &cx in &centers {
                    let d = ((x - cx).powi(2) + (y - cy).powi(2)).sqrt();
                    // Strictly > 300u chaser rest radius + 150u AOI + 62.5u atrium half-width = 512.5u
                    assert!(
                        d >= 525.0,
                        "spawn ({x}, {y}) landed within AOI of Flash Sale Atrium ({cx}, {cy}) at d={d:.1}"
                    );
                }
            }
        }
    }

    #[test]
    fn parallel_grid_scatter_and_history_exact_across_churn() {
        let map = TerrainMap::open();
        let mut w = World::new(7, map, 4, 4, false, dummy_stats());
        let mut rng = SplitMix64(0x1234_5678);
        let mut next_conn = 1u32;
        for _ in 0..1024 {
            let c = next_conn;
            next_conn += 1;
            w.add_player(c, dummy_session(c, (c as usize) % 4), &format!("p{c}"));
            let s = *w.conn_slot.get(&c).unwrap();
            w.xs[s] = 4800.0 + (rng.f64() as f32) * 400.0;
            w.ys[s] = 4800.0 + (rng.f64() as f32) * 400.0;
            if c.is_multiple_of(3) {
                let a = rng.f64() as f32 * std::f32::consts::TAU;
                w.dirs[s] = unit_dir(a.cos(), a.sin());
            }
        }
        for t in 0..10u32 {
            if t == 5 {
                let victims: Vec<usize> = w.conn_slot.values().copied().take(64).collect();
                for s in victims {
                    w.remove_player(s);
                }
                for _ in 0..48 {
                    let c = next_conn;
                    next_conn += 1;
                    w.add_player(c, dummy_session(c, (c as usize) % 4), &format!("r{c}"));
                    let s = *w.conn_slot.get(&c).unwrap();
                    w.xs[s] = 4900.0 + (rng.f64() as f32) * 200.0;
                    w.ys[s] = 4900.0 + (rng.f64() as f32) * 200.0;
                }
            }
            w.simulate();
            w.rebuild_grid();
            assert_eq!(w.grid.items.len(), w.online);
            let hist0 = w.history.frame_age(0);
            let mut seen_slots = vec![false; w.alive.len()];
            for (dst, &slot_u32) in w.grid.items.iter().enumerate() {
                let s = slot_u32 as usize;
                assert!(w.alive[s], "dead slot {s} in grid");
                assert!(!seen_slots[s], "duplicate slot {s} in parallel scatter");
                seen_slots[s] = true;
                assert_eq!(w.grid.slot_order[s] as usize, dst);
                assert_eq!(w.grid.gid[dst], w.ids[s]);
                assert_eq!(w.grid.px[dst], w.xs[s]);
                assert_eq!(w.grid.py[dst], w.ys[s]);
                assert_eq!(hist0[s].id, w.ids[s]);
                assert_eq!(hist0[s].x, w.xs[s]);
                assert_eq!(hist0[s].y, w.ys[s]);
                let off = dst * STATE_RECORD;
                assert_eq!(u32::from_le_bytes(w.grid.recs_bytes[off..off + 4].try_into().unwrap()), w.ids[s]);
                let want_moved = (w.last_moved_tick[s] != NONE && w.tick.wrapping_sub(w.last_moved_tick[s]) < 4)
                    || w.tick.wrapping_sub(w.join_tick[s]) < 4;
                let got_moved = (w.grid.moved_mask32(dst as u32) & 1) != 0;
                assert_eq!(got_moved, want_moved, "moved_bits mismatch at dst={dst} tick={t}");
            }
            for s in 0..w.alive.len() {
                assert_eq!(seen_slots[s], w.alive[s]);
                if !w.alive[s] {
                    assert_eq!(hist0[s].id, 0);
                }
            }
            w.end_tick();
        }
    }

    #[test]
    fn survey_union_box_and_cur_all_out_exact_on_moving_viewer() {
        let map = TerrainMap::open();
        let mut w = World::new(99, map, 2, 1, false, dummy_stats());
        let mut next_conn = 1u32;
        let mut spawn = |w: &mut World, x: f32, y: f32, dx: f32, dy: f32| -> usize {
            let c = next_conn;
            next_conn += 1;
            w.add_player(c, dummy_session(c, 0), &format!("u{c}"));
            let s = *w.conn_slot.get(&c).unwrap();
            w.xs[s] = x;
            w.ys[s] = y;
            w.dirs[s] = unit_dir(dx, dy);
            s
        };
        // Viewer sprints EAST (+5u/tick -> +20u per 4-tick survey)
        let v_slot = spawn(&mut w, 5000.0, 5000.0, 1.0, 0.0);
        // Cluster of targets behind viewer sprinting WEST (-5u/tick -> relative separation +40u -> d = 148 -> 188!)
        // Exercises `cur_all_out` across `previously_full` (cell inside safe at tick-4) AND `use_prev4` outer ring!
        for k in 0..16 {
            let dy = (k as f32 - 8.0) * 1.5;
            let _ = spawn(&mut w, 4880.0 - (k % 3) as f32 * 10.0, 5000.0 + dy, -1.0, 0.0);
        }
        // Stationary targets behind viewer transitioning cleanly from d=145 -> 165 (`!m.any_moved`, `cur_all_out`)
        for k in 0..8 {
            let _ = spawn(&mut w, 4855.0, 4990.0 + k as f32 * 2.0, 0.0, 0.0);
        }
        // Targets ahead of viewer sprinting WEST toward viewer (d=188 -> 148 -> enter!)
        for k in 0..12 {
            let _ = spawn(&mut w, 5188.0 + (k % 3) as f32 * 5.0, 4995.0 + k as f32, -1.0, 0.0);
        }

        let mut known = std::collections::HashSet::<u32>::new();
        let mut ws = WorkerScratch::default();
        for t in 0..16u32 {
            w.simulate();
            w.rebuild_grid();
            let bchunks = Vec::new();
            let ctx = FanCtx {
                tick: w.tick,
                alive: &w.alive,
                ids: &w.ids,
                xs: &w.xs,
                ys: &w.ys,
                flags: &w.flags,
                layers: &w.layers,
                move_seq: &w.move_seq,
                join_tick: &w.join_tick,
                info_frames: &w.info_frames,
                info_lens: &w.info_lens,
                chats: &w.chats,
                chat_speakers: &w.chat_speakers,
                grid: &w.grid,
                history: &w.history,
                bchunks: &bchunks,
                hotspot_k: w.hotspot_k,
                hotspot_frame: &w.hotspot_frame,
                boss_frame: &[],
                lb_frame: &[],
                pa_frame: &[],
                pa_seq: 0,
                boss_x: 0.0,
                boss_y: 0.0,
            };
            let (sock, idx) = w.view_loc[v_slot];
            let view = &mut w.sock_views[sock][idx].1;
            build_view(v_slot, view, &ctx, &mut ws);
            for_each_frame(&view.rel_out, |op, p| {
                let mut r = Rd::new(p);
                if op == S_INFO {
                    let id = r.u32().unwrap();
                    let _ = r.str().unwrap();
                    assert!(known.insert(id), "duplicate S_INFO for {id} on tick {t}");
                } else if op == S_LEAVE {
                    let _ = r.u32().unwrap();
                    let n = u16::from_le_bytes([r.u8().unwrap(), r.u8().unwrap()]);
                    for _ in 0..n {
                        let id = r.u32().unwrap();
                        assert!(known.remove(&id), "bogus S_LEAVE for unknown {id} on tick {t}");
                    }
                }
                true
            })
            .unwrap();
            let (vx, vy) = (ctx.xs[v_slot], ctx.ys[v_slot]);
            if view.survey_tick == t {
                // On every survey tick, `known` MUST equal the exact mathematical set of alive players <= 150u!
                let mut exact = std::collections::HashSet::new();
                for s in 0..w.alive.len() {
                    if s == v_slot || !w.alive[s] {
                        continue;
                    }
                    let dx = w.xs[s] - vx;
                    let dy = w.ys[s] - vy;
                    if dx * dx + dy * dy <= AOI2 {
                        exact.insert(w.ids[s]);
                    }
                }
                assert_eq!(known, exact, "survey known set diverged from exact AOI on tick {t}");
            }
            view.rel_out.clear();
            w.end_tick();
        }
    }

    #[test]
    fn prev4_aabb_exact_on_transit_and_boundary_churn() {
        let map = TerrainMap::open();
        let mut w = World::new(123, map, 4, 2, false, dummy_stats());
        let mut rng = SplitMix64(0x9876_5432);
        let mut next_conn = 1u32;
        let mut spawn = |w: &mut World, x: f32, y: f32, dx: f32, dy: f32| -> usize {
            let c = next_conn;
            next_conn += 1;
            w.add_player(c, dummy_session(c, (c as usize) % 4), &format!("m{c}"));
            let s = *w.conn_slot.get(&c).unwrap();
            w.xs[s] = x;
            w.ys[s] = y;
            w.dirs[s] = unit_dir(dx, dy);
            s
        };
        // Moving viewer sprinting EAST alongside a dense moving crowd + cross-traffic + stationary targets
        let v_slot = spawn(&mut w, 5000.0, 5000.0, 1.0, 0.0);
        for k in 0..220 {
            let ox = 4780.0 + (rng.f64() as f32) * 440.0;
            let oy = 4780.0 + (rng.f64() as f32) * 440.0;
            let (dx, dy) = match k % 5 {
                0 | 1 => (1.0, 0.0),  // co-moving crowd (exercises prev4_aabb interior & outer cull!)
                2 => (-1.0, 0.0),     // opposite-direction crossing
                3 => (0.0, 1.0),      // perpendicular
                _ => (0.0, 0.0),      // stationary
            };
            let _ = spawn(&mut w, ox, oy, dx, dy);
        }

        let mut known = std::collections::HashSet::<u32>::new();
        let mut ws = WorkerScratch::default();
        for t in 0..20u32 {
            // Inject churn + slot reuse mid-transit to exercise `prev4_aabb` invalidation sentinel!
            if t == 6 || t == 11 {
                let victims: Vec<usize> = (0..w.alive.len())
                    .filter(|&s| s != v_slot && w.alive[s])
                    .take(24)
                    .collect();
                for s in victims {
                    w.remove_player(s);
                }
                for _ in 0..24 {
                    let ox = w.xs[v_slot] - 180.0 + (rng.f64() as f32) * 360.0;
                    let oy = w.ys[v_slot] - 180.0 + (rng.f64() as f32) * 360.0;
                    let _ = spawn(&mut w, ox, oy, 1.0, 0.0);
                }
            }
            w.simulate();
            w.rebuild_grid();
            let bchunks = Vec::new();
            let ctx = FanCtx {
                tick: w.tick,
                alive: &w.alive,
                ids: &w.ids,
                xs: &w.xs,
                ys: &w.ys,
                flags: &w.flags,
                layers: &w.layers,
                move_seq: &w.move_seq,
                join_tick: &w.join_tick,
                info_frames: &w.info_frames,
                info_lens: &w.info_lens,
                chats: &w.chats,
                chat_speakers: &w.chat_speakers,
                grid: &w.grid,
                history: &w.history,
                bchunks: &bchunks,
                hotspot_k: w.hotspot_k,
                hotspot_frame: &w.hotspot_frame,
                boss_frame: &[],
                lb_frame: &[],
                pa_frame: &[],
                pa_seq: 0,
                boss_x: 0.0,
                boss_y: 0.0,
            };
            let (sock, idx) = w.view_loc[v_slot];
            let view = &mut w.sock_views[sock][idx].1;
            build_view(v_slot, view, &ctx, &mut ws);
            for_each_frame(&view.rel_out, |op, p| {
                let mut r = Rd::new(p);
                if op == S_INFO {
                    let id = r.u32().unwrap();
                    let _ = r.str().unwrap();
                    assert!(known.insert(id), "duplicate S_INFO for {id} on tick {t}");
                } else if op == S_LEAVE {
                    let _ = r.u32().unwrap();
                    let n = u16::from_le_bytes([r.u8().unwrap(), r.u8().unwrap()]);
                    for _ in 0..n {
                        let id = r.u32().unwrap();
                        assert!(known.remove(&id), "bogus S_LEAVE for unknown {id} on tick {t}");
                    }
                }
                true
            })
            .unwrap();
            let (vx, vy) = (ctx.xs[v_slot], ctx.ys[v_slot]);
            if view.survey_tick == t {
                let mut exact = std::collections::HashSet::new();
                for s in 0..w.alive.len() {
                    if s == v_slot || !w.alive[s] {
                        continue;
                    }
                    let dx = w.xs[s] - vx;
                    let dy = w.ys[s] - vy;
                    if dx * dx + dy * dy <= AOI2 {
                        exact.insert(w.ids[s]);
                    }
                }
                assert_eq!(known, exact, "prev4_aabb survey diverged from exact AOI on tick {t}");
            }
            view.rel_out.clear();
            w.end_tick();
        }
    }

    #[test]
    fn parallel_grid_scatter_empty_dead_and_tick4_transition() {
        let map = TerrainMap::open();
        let mut w = World::new(11, map, 4, 4, false, dummy_stats());
        // 1. n_slots == 0
        w.rebuild_grid();
        assert_eq!(w.grid.items.len(), 0);
        assert_eq!(w.grid.moved_mask32(0), 0);
        w.end_tick();

        // 2. Populate 600 >= 512 players on tick 1 to trigger parallel scatter across tick 1..7:
        //    tick 1..3: has_prev4 == false; tick 4: frames[0] was empty (0 players on tick 0) -> false;
        //    tick 5..6: frames[1..2] have 600 players -> has_prev4 == true!
        for c in 1..=600u32 {
            w.add_player(c, dummy_session(c, (c as usize) % 4), &format!("q{c}"));
            let s = *w.conn_slot.get(&c).unwrap();
            w.xs[s] = 4900.0 + (c % 20) as f32 * 10.0;
            w.ys[s] = 4900.0 + (c / 20) as f32 * 5.0;
            w.dirs[s] = unit_dir(1.0, 0.0);
        }
        for _ in 0..6 {
            w.simulate();
            w.rebuild_grid();
            assert_eq!(w.grid.items.len(), 600);
            assert_eq!(w.grid.has_prev4, w.tick >= 5);
            if w.tick >= 5 {
                // Every player moved +5u/tick EAST for 4 ticks -> prev4_x == px - 20.0 exactly!
                for k in 0..w.grid.items.len() {
                    assert!(
                        (w.grid.px[k] - w.grid.prev4_x[k] - 20.0).abs() < 1e-4,
                        "parallel scatter prev4_x mismatch at k={k} tick={}",
                        w.tick
                    );
                }
            }
            w.end_tick();
        }

        // 3. Mass disconnect all 600 players -> n_slots == 600, online == 0 (all alive == false!)
        let all: Vec<usize> = w.conn_slot.values().copied().collect();
        for s in all {
            w.remove_player(s);
        }
        assert_eq!(w.online, 0);
        assert_eq!(w.alive.len(), 600);
        w.rebuild_grid();
        assert_eq!(w.grid.items.len(), 0);
        assert_eq!(w.grid.moved_mask32(0), 0);
        let hist0 = w.history.frame_age(0);
        for hp in &hist0[..600] {
            assert_eq!(hp.id, 0, "dead slot must clear history id to 0");
        }
    }

    #[test]
    fn sticky_async_pipeline_prevents_512_to_511_flip_flop() {
        let stats = dummy_stats();
        let mut w = World::new(13, TerrainMap::open(), 4, 2, false, stats.clone());
        for c in 1..=512u32 {
            w.add_player(c, dummy_session(c, (c as usize) % 4), &format!("a{c}"));
        }
        assert!(!w.tx_pipe.is_started());
        w.rebuild_grid();
        let _ = w.fanout(&stats);
        assert!(w.tx_pipe.is_started(), "online == 512 must start async TxPipeline");
        w.end_tick();

        // Drop below 512 -> TxPipeline must stay started (sticky async prevents concurrent sync+async sends!)
        let victims: Vec<usize> = w.conn_slot.values().copied().take(2).collect();
        for s in victims {
            w.remove_player(s);
        }
        assert_eq!(w.online, 510);
        w.rebuild_grid();
        let _ = w.fanout(&stats);
        assert!(w.tx_pipe.is_started(), "async pipeline must remain active after dipping below 512");
        assert_eq!(stats.slow_kicks.load(Ordering::Relaxed), 0);
    }
}
