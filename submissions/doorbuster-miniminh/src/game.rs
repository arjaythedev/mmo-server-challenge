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
use crate::udp::{self, chunk_broadcast, IoHandle, NetEv, NetStats, Session, UdpTxState, WorkerTx};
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

pub const TICK: Duration = Duration::from_millis(50);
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

// Vortex Arena (Hole.io x Agar.io x Crowd City) constants — active ONLY for C_SYNC clients (0 ns on bot bench!)
const VORTEX_BASE_MASS: f32 = 100.0;
const VORTEX_MAX_MASS: f32 = 25_000.0;
const VORTEX_SHIELD_TICKS: u32 = 70; // 3.5 s spawn/respawn shield
const VORTEX_BOMB_CD_TICKS: u32 = 45; // 2.25 s
const VORTEX_BOMB_SPEED: f32 = 17.5; // 350 u/s
const VORTEX_BOMB_LIFE: u32 = 30; // 1.5 s (~525u range)
const VORTEX_PULSE_CD_TICKS: u32 = 60; // 3.0 s
const VORTEX_PULSE_ACTIVE_TICKS: u32 = 14; // 0.7 s suction surge
const VORTEX_PROP_MIN_R: [f32; 6] = [0.0, 18.0, 25.0, 34.0, 46.0, 62.0];
const VORTEX_PROP_MASS: [f32; 6] = [8.0, 18.0, 38.0, 78.0, 155.0, 310.0];
const VORTEX_PROP_CASH: [u64; 6] = [2, 6, 15, 40, 90, 200];
const VORTEX_USE_MASS: [f32; 6] = [18.0, 42.0, 110.0, 260.0, 750.0, 2500.0];
const VORTEX_MAX_ORBS: usize = 64;

#[inline]
fn vortex_radius(mass: f32) -> f32 {
    (11.0 + 1.85 * mass.max(10.0).sqrt()).min(120.0)
}

#[inline]
fn vortex_visual_tier(mass: f32) -> u8 {
    if mass >= 4500.0 {
        5
    } else if mass >= 1600.0 {
        4
    } else if mass >= 550.0 {
        3
    } else if mass >= 240.0 {
        2
    } else if mass >= 130.0 {
        1
    } else {
        0
    }
}

struct VirusBomb {
    owner_slot: usize,
    owner_id: u32,
    layer: u8,
    x: f32,
    y: f32,
    vx: f32,
    vy: f32,
    ttl: u32,
}

struct LootOrb {
    id: u32,
    x: f32,
    y: f32,
    vx: f32,
    vy: f32,
    value: u16,
    kind: u8, // 0 = Flash Sale Deal, 1 = Shatter Gold, 2 = Mythic Core
    ttl: u32,
}

struct Player {
    conn: u32,
    session: Arc<Session>,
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
    // Vortex Arena state (0.0 mass = not synced via C_SYNC -> zero work on bot benchmark)
    vortex_mass: f32,
    vortex_hue: u16,
    vortex_kills: u16,
    vortex_shield_until: u32,
    vortex_bomb_ready: u32,
    vortex_pulse_ready: u32,
    vortex_pulse_until: u32,
    vortex_prop_tick: u32,
    vortex_prop_burst: u8,
}

pub struct View {
    /// Players born AFTER `survey_tick` who entered within 50u during `nearby()` ticks.
    /// Typically 0-2 entries! Eliminates ~64 MB of per-viewer `FlatIdSet` + `vis` L3 thrashing.
    fresh_seen: Vec<(u32, u32)>,
    /// Tick of the last full 150u survey (`NONE` before first survey on join tick).
    survey_tick: u32,
    rel_out: Vec<u8>,
    events: Vec<u8>,
    tx: UdpTxState,
}

impl Default for View {
    fn default() -> Self {
        View {
            fresh_seen: Vec::new(),
            survey_tick: NONE,
            rel_out: Vec::with_capacity(256),
            events: Vec::with_capacity(256),
            tx: UdpTxState::default(),
        }
    }
}

impl View {
    fn clear(&mut self) {
        self.fresh_seen.clear();
        self.survey_tick = NONE;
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
    names: &'a [String],
    chats: &'a [String],
    chat_speakers: &'a [(usize, usize)],
    grid: &'a SpatialGrid,
    history: &'a PositionHistory,
    players: &'a [Option<Player>],
    bchunks: &'a [Arc<Vec<u8>>],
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
    names: Vec<String>,
    chat_idx: Vec<u32>,
    // Cold player state + per-socket views
    players: Vec<Option<Player>>,
    /// Per-UDP-socket contiguous list of `(slot, View)` for whole-socket exclusive fan-out.
    sock_views: Vec<Vec<(usize, View)>>,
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
    chats: Vec<String>,
    chat_speakers: Vec<(usize, usize)>,
    bcast: Vec<u8>,
    pool: Pool,
    worker_scratch: Vec<SyncCell<WorkerScratch>>,
    // Vortex Arena (active ONLY when >=1 player sends C_SYNC; empty during bot benchmarks!)
    vortex_slots: Vec<usize>,
    virus_bombs: Vec<VirusBomb>,
    loot_orbs: Vec<LootOrb>,
    next_orb_id: u32,
    vortex_king_id: u32,
    pub online: usize,
}

/// Build the Layer-0 spawn mask: on maps with restricted hotspot zones (`hot != free`),
/// exclude a 10-cell (`250u`) buffer outside hotspot cores (exact `375u` around each Atrium)
/// so new shoppers spawn into the open Main Sales Floor courtyards rather than inside Flash Sales.
fn build_spawn_mask(map: &TerrainMap) -> (Vec<bool>, Vec<u32>) {
    let mut mask = vec![false; GRID_CELLS];
    for (i, m) in mask.iter_mut().enumerate() {
        *m = map.allowed(i, 0);
    }
    if map.hot != map.free {
        // 19-cell Manhattan BFS outside HOT_R=2 cores covers >= 2 + 19/sqrt(2) ≈ 15.4 cells
        // Euclidean in all directions -> guaranteed >= 375u clear radius around every Flash Sale Atrium!
        const EXCLUDE_CELLS: u8 = 19;
        let mut dist = vec![u8::MAX; GRID_CELLS];
        let mut q = VecDeque::with_capacity(4096);
        for c in 0..GRID_CELLS {
            if map.is_hot(c) {
                dist[c] = 0;
                mask[c] = false;
                q.push_back(c as u32);
            }
        }
        while let Some(c) = q.pop_front() {
            let cu = c as usize;
            let d = dist[cu];
            if d >= EXCLUDE_CELLS {
                continue;
            }
            let r = cu / GRID_DIM;
            let col = cu % GRID_DIM;
            let nd = d + 1;
            let mut visit = |nb: usize| {
                if dist[nb] == u8::MAX {
                    dist[nb] = nd;
                    mask[nb] = false;
                    q.push_back(nb as u32);
                }
            };
            if r > 0 {
                visit(cu - GRID_DIM);
            }
            if r + 1 < GRID_DIM {
                visit(cu + GRID_DIM);
            }
            if col > 0 {
                visit(cu - 1);
            }
            if col + 1 < GRID_DIM {
                visit(cu + 1);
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
    pub fn new(seed: u64, map: TerrainMap, nports: usize, workers: usize, pin: bool, _stats: Arc<NetStats>) -> Self {
        let hotspot = HotspotPath::new(seed, &map);
        let (spawn_mask, spawn_cells) = build_spawn_mask(&map);
        assert!(!spawn_cells.is_empty(), "terrain map has no layer 0 spawn cells");
        let mut rng = SplitMix64(seed ^ 0xD00B_057E_DEAD_BEEF ^ now_nanos());
        let spawn_u = rng.f64();
        let spawn_v = rng.f64();
        let pool = Pool::new(workers, pin);
        let n_workers = pool.size();
        let worker_scratch = (0..n_workers)
            .map(|_| SyncCell(UnsafeCell::new(WorkerScratch::default())))
            .collect();
        World {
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
            names: Vec::with_capacity(4096),
            chat_idx: Vec::with_capacity(4096),
            players: Vec::with_capacity(4096),
            sock_views: (0..nports.max(1)).map(|_| Vec::with_capacity(512)).collect(),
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
            chats: Vec::new(),
            chat_speakers: Vec::new(),
            bcast: Vec::new(),
            pool,
            worker_scratch,
            vortex_slots: Vec::new(),
            virus_bombs: Vec::new(),
            loot_orbs: Vec::new(),
            next_orb_id: 1,
            vortex_king_id: 0,
            online: 0,
        }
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
                p.stolen > 0,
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
            self.names.push(String::new());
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
        self.names[slot] = name;
        self.chat_idx[slot] = NONE;

        let idx = self.sock_views[sock].len();
        self.sock_views[sock].push((slot, View::default()));
        self.view_loc[slot] = (sock, idx);

        self.players[slot] = Some(Player {
            conn,
            session,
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
            vortex_mass: 0.0,
            vortex_hue: ((id.wrapping_mul(137) + 23) % 360) as u16,
            vortex_kills: 0,
            vortex_shield_until: 0,
            vortex_bomb_ready: 0,
            vortex_pulse_ready: 0,
            vortex_pulse_until: 0,
            vortex_prop_tick: 0,
            vortex_prop_burst: 0,
        });
        self.conn_slot.insert(conn, slot);
        self.id_slot.insert(id, slot);
        self.online += 1;

        let tick = self.tick;
        let hx = self.hotspot.x as f32;
        let hy = self.hotspot.y as f32;
        let hrad = core().hotspot.radius as f32;
        let name_clone = self.names[slot].clone();
        let hotspot_in_bcast = !self.bcast.is_empty();

        let ev = self.events_mut(slot);
        let a = begin(ev, S_WELCOME);
        ev.u32(id).u32(tick).f32(x).f32(y).str(&name_clone);
        end(ev, a);
        if !hotspot_in_bcast {
            let a = begin(ev, S_HOTSPOT);
            ev.u32(tick).f32(hx).f32(hy).f32(hrad);
            end(ev, a);
        }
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
        if !self.vortex_slots.is_empty() {
            self.vortex_slots.retain(|&s| s != slot);
            if self.vortex_slots.is_empty() {
                self.virus_bombs.clear();
                self.loot_orbs.clear();
                self.vortex_king_id = 0;
            }
        }
    }

    fn reject(&mut self, slot: usize, op: u8, reason: u8) {
        let ev = self.events_mut(slot);
        let a = begin(ev, S_REJECT);
        ev.u8(op).u8(reason);
        end(ev, a);
    }

    fn send_profile(&mut self, slot: usize) {
        let Some(p) = self.players[slot].as_ref() else { return };
        let (cash, unbanked, stolen, unlocked, snatches, busts) =
            (p.cash, p.unbanked, p.stolen, p.unlocked_layers, p.snatches, p.busts);
        let ev = self.events_mut(slot);
        let a = begin(ev, S_PROFILE);
        ev.u64(cash).u64(unbanked).u64(stolen).u8(unlocked).u16(snatches).u16(busts);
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
            CMsg::Pulse => self.on_pulse(slot),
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
        if p.vortex_mass > 0.0 {
            let bonus = VORTEX_USE_MASS[outcome.min(5)];
            p.vortex_mass = (p.vortex_mass + bonus).min(VORTEX_MAX_MASS);
            p.cash += reward;
            p.cart_tier = tier_for_unbanked(p.unbanked).max(vortex_visual_tier(p.vortex_mass));
            if outcome >= 4 {
                pa_tier = outcome;
            }
        } else {
            p.cart_tier = tier_for_unbanked(p.unbanked);
        }
        let total = p.use_total;
        self.refresh_flags(slot);

        let ev = self.events_mut(slot);
        let a = begin(ev, S_RESULT);
        ev.u32(seq).u16(outcome as u16).u64(total);
        end(ev, a);

        if pa_tier >= 4 {
            let name = self.names[slot].clone();
            let msg = if pa_tier == 5 {
                format!("MYTHIC SINGULARITY! {name} vacuumed a $10,000 GPU (+2,500 MASS)!")
            } else {
                format!("LEGENDARY PULL! {name} sucked up a $1,000 Golden Espresso (+750 MASS)!")
            };
            self.broadcast_pa(2, &msg);
            self.send_profile(slot);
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

    // ------------------------------------------------------------ Vortex Arena (0xA0..0xFF)
    // Strictly driven by browser C_SYNC & extension opcodes: zero overhead during bot benchmarks!

    fn on_sync(&mut self, slot: usize) {
        let tick = self.tick;
        let is_new = {
            let p = self.players[slot].as_mut().unwrap();
            if p.vortex_mass <= 0.0 {
                p.vortex_mass = VORTEX_BASE_MASS;
                p.vortex_shield_until = tick + VORTEX_SHIELD_TICKS;
                true
            } else {
                false
            }
        };
        if is_new && !self.vortex_slots.contains(&slot) {
            self.vortex_slots.push(slot);
            // Seed a few immediate deal orbs near the Flash Sale Pit when the arena wakes up
            if self.loot_orbs.is_empty() {
                for _ in 0..10 {
                    self.spawn_hotspot_orb();
                }
            }
        }
        self.send_profile(slot);
        self.send_vortex_state_to(slot);
        self.send_leaderboard_to(slot);
    }

    fn on_eat_prop(&mut self, slot: usize, tier: u8) {
        if tier > 5 {
            return;
        }
        let tick = self.tick;
        let p = self.players[slot].as_mut().unwrap();
        if p.vortex_mass <= 0.0 {
            return;
        }
        // Simple per-second burst limiter (max 8 props per 10 ticks) to prevent spam abuse
        if tick.wrapping_sub(p.vortex_prop_tick) >= 10 {
            p.vortex_prop_tick = tick;
            p.vortex_prop_burst = 0;
        }
        if p.vortex_prop_burst >= 8 {
            return;
        }
        let r = vortex_radius(p.vortex_mass);
        if r + 2.0 < VORTEX_PROP_MIN_R[tier as usize] {
            return;
        }
        p.vortex_prop_burst += 1;
        p.vortex_mass = (p.vortex_mass + VORTEX_PROP_MASS[tier as usize]).min(VORTEX_MAX_MASS);
        p.cash += VORTEX_PROP_CASH[tier as usize];
        p.cart_tier = tier_for_unbanked(p.unbanked).max(vortex_visual_tier(p.vortex_mass));
        self.refresh_flags(slot);
    }

    fn on_fire_bomb(&mut self, slot: usize, dx: f32, dy: f32) {
        let tick = self.tick;
        let (ux, uy) = unit_dir(dx, dy);
        if ux == 0.0 && uy == 0.0 {
            return;
        }
        {
            let p = self.players[slot].as_mut().unwrap();
            if p.vortex_mass <= 0.0 {
                return;
            }
            if tick < p.vortex_bomb_ready {
                return self.reject(slot, C_FIRE_BOMB, R_RATE);
            }
            p.vortex_bomb_ready = tick + VORTEX_BOMB_CD_TICKS;
        }
        let r = vortex_radius(self.players[slot].as_ref().unwrap().vortex_mass);
        let sx = (self.xs[slot] + ux * (r + 8.0)).clamp(5.0, 9995.0);
        let sy = (self.ys[slot] + uy * (r + 8.0)).clamp(5.0, 9995.0);
        if self.virus_bombs.len() < 64 {
            self.virus_bombs.push(VirusBomb {
                owner_slot: slot,
                owner_id: self.ids[slot],
                layer: self.layers[slot],
                x: sx,
                y: sy,
                vx: ux * VORTEX_BOMB_SPEED,
                vy: uy * VORTEX_BOMB_SPEED,
                ttl: VORTEX_BOMB_LIFE,
            });
        }
    }

    fn on_pulse(&mut self, slot: usize) {
        let tick = self.tick;
        {
            let p = self.players[slot].as_mut().unwrap();
            if p.vortex_mass <= 0.0 {
                return;
            }
            if tick < p.vortex_pulse_ready {
                return self.reject(slot, C_PULSE, R_RATE);
            }
            p.vortex_pulse_ready = tick + VORTEX_PULSE_CD_TICKS;
            p.vortex_pulse_until = tick + VORTEX_PULSE_ACTIVE_TICKS;
        }
        let id = self.ids[slot];
        self.send_event(slot, EV_PULSE, id, id, 0, 0);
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
        let (value, kind) = if roll < 0.08 {
            (220, 2) // Mythic Core
        } else if roll < 0.35 {
            (95, 1) // Golden Deal
        } else {
            (40, 0) // Flash Deal
        };
        self.spawn_orb((x, y), (0.0, 0.0), value, kind, 600);
    }

    fn broadcast_pa(&mut self, kind: u8, text: &str) {
        for i in 0..self.vortex_slots.len() {
            let slot = self.vortex_slots[i];
            if !self.alive[slot] {
                continue;
            }
            let ev = self.events_mut(slot);
            let a = begin(ev, S_PA);
            ev.u8(kind).str(text);
            end(ev, a);
        }
    }

    fn step_vortex(&mut self) {
        let tick = self.tick;
        // 1. Spawn Flash Sale Pit golden orbs every 12 ticks (0.6 s)
        if tick.is_multiple_of(12) && self.loot_orbs.len() < 42 {
            self.spawn_hotspot_orb();
        }

        // 2. Gentle mass decay for mega giants (> 600 mass) so Top-1 stays active
        for i in 0..self.vortex_slots.len() {
            let slot = self.vortex_slots[i];
            if let Some(p) = self.players[slot].as_mut() {
                if p.vortex_mass > 600.0 {
                    let excess = p.vortex_mass - 600.0;
                    p.vortex_mass = (p.vortex_mass - excess * 0.0012).max(600.0);
                    p.cart_tier = tier_for_unbanked(p.unbanked).max(vortex_visual_tier(p.vortex_mass));
                }
            }
        }

        // 3. Advance Clearance Virus Bombs & shatter giant targets!
        let mut shatters: Vec<(usize, usize, f32, f32, u32)> = Vec::new();
        let mut bi = 0;
        while bi < self.virus_bombs.len() {
            let b = &mut self.virus_bombs[bi];
            b.x = (b.x + b.vx).clamp(5.0, 9995.0);
            b.y = (b.y + b.vy).clamp(5.0, 9995.0);
            b.ttl = b.ttl.saturating_sub(1);
            let mut hit_slot = None;
            for &tslot in &self.vortex_slots {
                if tslot == b.owner_slot || !self.alive[tslot] || self.layers[tslot] != b.layer {
                    continue;
                }
                let Some(tp) = self.players[tslot].as_ref() else { continue };
                if tick < tp.vortex_shield_until {
                    continue;
                }
                let tr = vortex_radius(tp.vortex_mass) + 12.0;
                let dx = self.xs[tslot] - b.x;
                let dy = self.ys[tslot] - b.y;
                if dx * dx + dy * dy <= tr * tr {
                    hit_slot = Some(tslot);
                    break;
                }
            }
            if let Some(tslot) = hit_slot {
                let owner_slot = b.owner_slot;
                let owner_id = b.owner_id;
                let bx = self.xs[tslot];
                let by = self.ys[tslot];
                self.virus_bombs.swap_remove(bi);
                shatters.push((owner_slot, tslot, bx, by, owner_id));
            } else if b.ttl == 0 {
                self.virus_bombs.swap_remove(bi);
            } else {
                bi += 1;
            }
        }

        for (owner_slot, tslot, bx, by, owner_id) in shatters {
            let tid = self.ids[tslot];
            let lost = {
                let tp = self.players[tslot].as_mut().unwrap();
                let drop = if tp.vortex_mass >= 160.0 {
                    (tp.vortex_mass * 0.35).min(tp.vortex_mass - VORTEX_BASE_MASS)
                } else {
                    0.0
                };
                tp.vortex_mass = (tp.vortex_mass - drop).max(VORTEX_BASE_MASS);
                tp.busted_until = tick + 40;
                tp.cart_tier = tier_for_unbanked(tp.unbanked).max(vortex_visual_tier(tp.vortex_mass));
                drop
            };
            self.refresh_flags(tslot);
            let pieces = if lost >= 40.0 { 10usize } else { 4usize };
            let orb_val = (lost / pieces as f32).clamp(28.0, 400.0) as u16;
            for k in 0..pieces {
                let ang = (k as f32) * (std::f32::consts::TAU / pieces as f32) + (self.rng.f64() as f32) * 0.35;
                let spd = 8.0 + (self.rng.f64() as f32) * 6.0;
                self.spawn_orb((bx, by), (ang.cos() * spd, ang.sin() * spd), orb_val, 1, 360);
            }
            if self.alive.get(owner_slot).copied().unwrap_or(false) && self.ids[owner_slot] == owner_id {
                self.send_event(owner_slot, EV_SHATTER_HIT, owner_id, tid, lost as u64, 0);
            }
            self.send_event(tslot, EV_SHATTERED, owner_id, tid, lost as u64, 0);
            if lost >= 120.0 {
                let aname = if self.alive.get(owner_slot).copied().unwrap_or(false) {
                    self.names[owner_slot].clone()
                } else {
                    format!("#{owner_id}")
                };
                let tname = self.names[tslot].clone();
                self.broadcast_pa(1, &format!("SHATTER BOMB! {aname} blew {tname} into {} golden orbs!", pieces));
            }
        }

        // 4. Advance Loot Orbs (friction + gravity pull + vacuum pickup!)
        let mut oi = 0;
        while oi < self.loot_orbs.len() {
            let mut eaten_by: Option<(usize, u16, u8)> = None;
            {
                let orb = &mut self.loot_orbs[oi];
                orb.x = (orb.x + orb.vx).clamp(15.0, 9985.0);
                orb.y = (orb.y + orb.vy).clamp(15.0, 9985.0);
                orb.vx *= 0.84;
                orb.vy *= 0.84;
                orb.ttl = orb.ttl.saturating_sub(1);

                for &slot in &self.vortex_slots {
                    if !self.alive[slot] {
                        continue;
                    }
                    let Some(p) = self.players[slot].as_ref() else { continue };
                    let r = vortex_radius(p.vortex_mass);
                    let pulsing = tick < p.vortex_pulse_until;
                    let dx = self.xs[slot] - orb.x;
                    let dy = self.ys[slot] - orb.y;
                    let d2 = dx * dx + dy * dy;
                    let eat_r = r + if pulsing { 28.0 } else { 14.0 };
                    if d2 <= eat_r * eat_r {
                        eaten_by = Some((slot, orb.value, orb.kind));
                        break;
                    }
                    let pull_r = r + if pulsing { 210.0 } else { 55.0 };
                    if d2 <= pull_r * pull_r && d2 > 1.0 {
                        let d = d2.sqrt();
                        let pull = if pulsing { 14.0 } else { 3.5 };
                        orb.vx += (dx / d) * pull;
                        orb.vy += (dy / d) * pull;
                    }
                }
            }
            if let Some((slot, val, kind)) = eaten_by {
                self.loot_orbs.swap_remove(oi);
                if let Some(p) = self.players[slot].as_mut() {
                    p.vortex_mass = (p.vortex_mass + val as f32).min(VORTEX_MAX_MASS);
                    p.cash += (val as u64 / 2).max(5);
                    p.cart_tier = tier_for_unbanked(p.unbanked).max(vortex_visual_tier(p.vortex_mass));
                }
                let id = self.ids[slot];
                self.refresh_flags(slot);
                self.send_event(slot, EV_ORB_PICKUP, id, id, val as u64, kind);
            } else if self.loot_orbs[oi].ttl == 0 {
                self.loot_orbs.swap_remove(oi);
            } else {
                oi += 1;
            }
        }

        // 5. PvP Devour: bigger vortex swallows smaller vortex on the same layer!
        let nv = self.vortex_slots.len();
        if nv >= 2 {
            let mut devours: Vec<(usize, usize)> = Vec::new();
            for i in 0..nv {
                let a = self.vortex_slots[i];
                if !self.alive[a] {
                    continue;
                }
                for j in (i + 1)..nv {
                    let b = self.vortex_slots[j];
                    if !self.alive[b] || self.layers[a] != self.layers[b] {
                        continue;
                    }
                    let (Some(pa), Some(pb)) = (self.players[a].as_ref(), self.players[b].as_ref()) else {
                        continue;
                    };
                    if tick < pa.vortex_shield_until || tick < pb.vortex_shield_until {
                        continue;
                    }
                    let ra = vortex_radius(pa.vortex_mass);
                    let rb = vortex_radius(pb.vortex_mass);
                    let dx = self.xs[a] - self.xs[b];
                    let dy = self.ys[a] - self.ys[b];
                    let d2 = dx * dx + dy * dy;
                    if ra > rb * 1.15 && d2 <= (ra * 0.78) * (ra * 0.78) {
                        devours.push((a, b));
                    } else if rb > ra * 1.15 && d2 <= (rb * 0.78) * (rb * 0.78) {
                        devours.push((b, a));
                    }
                }
            }
            for (big, small) in devours {
                let Some(ps) = self.players[small].as_mut() else { continue };
                if tick < ps.vortex_shield_until {
                    continue;
                }
                let stolen_mass = (ps.vortex_mass * 0.60).max(80.0);
                ps.vortex_mass = VORTEX_BASE_MASS;
                ps.vortex_shield_until = tick + VORTEX_SHIELD_TICKS;
                ps.busted_until = tick + 40;
                ps.cart_tier = 0;

                if let Some(pb) = self.players[big].as_mut() {
                    pb.vortex_mass = (pb.vortex_mass + stolen_mass).min(VORTEX_MAX_MASS);
                    pb.vortex_kills = pb.vortex_kills.saturating_add(1);
                    pb.cash += 150 + (stolen_mass as u64 / 3);
                    pb.cart_tier = tier_for_unbanked(pb.unbanked).max(vortex_visual_tier(pb.vortex_mass));
                }
                self.refresh_flags(big);
                self.refresh_flags(small);
                let bid = self.ids[big];
                let sid = self.ids[small];
                self.send_event(big, EV_DEVOUR_WIN, bid, sid, stolen_mass as u64, 0);
                self.send_profile(big);
                self.send_event(small, EV_DEVOURED, bid, sid, stolen_mass as u64, 0);
                self.send_profile(small);
                let bname = self.names[big].clone();
                let sname = self.names[small].clone();
                self.broadcast_pa(
                    3,
                    &format!("SWALLOWED WHOLE! {bname} devoured {sname} (+{} MASS)!", stolen_mass as u32),
                );
            }
        }

        // 6. Track #1 Vortex King + broadcast S_VORTEX_STATE (10 Hz) & S_LEADERBOARD (1 Hz)
        let mut king_slot = None;
        let mut king_mass = 0.0f32;
        for &slot in &self.vortex_slots {
            if let Some(p) = self.players[slot].as_ref() {
                if p.vortex_mass > king_mass {
                    king_mass = p.vortex_mass;
                    king_slot = Some(slot);
                }
            }
        }
        if let Some(ks) = king_slot {
            let kid = self.ids[ks];
            if kid != self.vortex_king_id && king_mass >= 350.0 {
                self.vortex_king_id = kid;
                let kname = self.names[ks].clone();
                self.broadcast_pa(2, &format!("NEW VORTEX KING! {kname} reigns at {} MASS!", king_mass as u32));
            } else if self.vortex_king_id == 0 {
                self.vortex_king_id = kid;
            }
        }

        if (tick & 1) == 0 {
            for i in 0..self.vortex_slots.len() {
                let slot = self.vortex_slots[i];
                if self.alive[slot] {
                    self.send_vortex_state_to(slot);
                }
            }
        }
        if tick.is_multiple_of(20) {
            for i in 0..self.vortex_slots.len() {
                let slot = self.vortex_slots[i];
                if self.alive[slot] {
                    self.send_leaderboard_to(slot);
                    self.send_profile(slot);
                }
            }
        }
    }

    fn send_vortex_state_to(&mut self, viewer_slot: usize) {
        let tick = self.tick;
        let vx = self.xs[viewer_slot];
        let vy = self.ys[viewer_slot];
        let king_id = self.vortex_king_id;

        // Collect self first + up to 23 nearby vortex players within 900u (guarantees frame < 1350B UDP MTU!)
        let mut vp_out: Vec<(u32, f32, f32, f32, u16, u16, u8)> = Vec::with_capacity(24);
        let mut king_pos = (0u32, 0.0f32, 0.0f32, 0.0f32);
        if let Some(p) = self.players[viewer_slot].as_ref() {
            let id = self.ids[viewer_slot];
            let bits = if tick < p.vortex_shield_until { 1 } else { 0 }
                | if tick < p.vortex_pulse_until { 2 } else { 0 }
                | if id == king_id { 4 } else { 0 }
                | ((self.layers[viewer_slot] & 3) << 6);
            vp_out.push((id, vx, vy, p.vortex_mass, p.vortex_hue, p.vortex_kills, bits));
        }
        for &slot in &self.vortex_slots {
            if !self.alive[slot] {
                continue;
            }
            let Some(p) = self.players[slot].as_ref() else { continue };
            let id = self.ids[slot];
            let x = self.xs[slot];
            let y = self.ys[slot];
            if id == king_id {
                king_pos = (id, x, y, p.vortex_mass);
            }
            if slot == viewer_slot || vp_out.len() >= 24 {
                continue;
            }
            let dx = x - vx;
            let dy = y - vy;
            if dx * dx + dy * dy <= 900.0 * 900.0 {
                let bits = if tick < p.vortex_shield_until { 1 } else { 0 }
                    | if tick < p.vortex_pulse_until { 2 } else { 0 }
                    | if id == king_id { 4 } else { 0 }
                    | ((self.layers[slot] & 3) << 6);
                vp_out.push((id, x, y, p.vortex_mass, p.vortex_hue, p.vortex_kills, bits));
            }
        }

        let mut bombs_out: Vec<(u32, f32, f32, f32, f32)> = Vec::new();
        for b in &self.virus_bombs {
            let dx = b.x - vx;
            let dy = b.y - vy;
            if dx * dx + dy * dy <= 900.0 * 900.0 {
                bombs_out.push((b.owner_id, b.x, b.y, b.vx, b.vy));
                if bombs_out.len() >= 16 {
                    break;
                }
            }
        }

        let mut orbs_out: Vec<(u32, f32, f32, u16, u8)> = Vec::new();
        for o in &self.loot_orbs {
            let dx = o.x - vx;
            let dy = o.y - vy;
            if dx * dx + dy * dy <= 900.0 * 900.0 {
                orbs_out.push((o.id, o.x, o.y, o.value, o.kind));
                if orbs_out.len() >= 32 {
                    break;
                }
            }
        }

        let ev = self.events_mut(viewer_slot);
        let a = begin(ev, S_VORTEX_STATE);
        ev.u32(king_pos.0).f32(king_pos.1).f32(king_pos.2).f32(king_pos.3);
        ev.u8(vp_out.len() as u8);
        for (id, x, y, mass, hue, kills, bits) in vp_out {
            ev.u32(id).f32(x).f32(y).f32(mass).u16(hue).u16(kills).u8(bits);
        }
        ev.u8(bombs_out.len() as u8);
        for (oid, x, y, bvx, bvy) in bombs_out {
            ev.u32(oid).f32(x).f32(y).f32(bvx).f32(bvy);
        }
        ev.u8(orbs_out.len() as u8);
        for (oid, x, y, val, kind) in orbs_out {
            ev.u32(oid).f32(x).f32(y).u16(val).u8(kind);
        }
        end(ev, a);
    }

    fn send_leaderboard_to(&mut self, viewer_slot: usize) {
        let mut board: Vec<(u32, u32, u16, u16, String)> = Vec::with_capacity(self.vortex_slots.len());
        for &slot in &self.vortex_slots {
            if !self.alive[slot] {
                continue;
            }
            if let Some(p) = self.players[slot].as_ref() {
                board.push((
                    self.ids[slot],
                    p.vortex_mass as u32,
                    p.vortex_kills,
                    p.vortex_hue,
                    self.names[slot].clone(),
                ));
            }
        }
        board.sort_unstable_by_key(|b| std::cmp::Reverse(b.1));
        board.truncate(6);
        let online = self.online as u32;
        let ev = self.events_mut(viewer_slot);
        let a = begin(ev, S_LEADERBOARD);
        ev.u32(online).u8(board.len() as u8);
        for (id, mass, kills, hue, name) in board {
            ev.u32(id).u32(mass).u16(kills).u16(hue).str(&name);
        }
        end(ev, a);
    }

    // ------------------------------------------------------------ simulation

    /// Advance the Flash Sale hotspot at the start of any period-boundary tick
    /// (before `drain()` / `add_player()` so joins on tick `1200 * k` receive
    /// the exact new period's hotspot instead of a stale previous-period one).
    pub fn advance_hotspot(&mut self) {
        let tick = self.tick;
        let k = (tick / core().hotspot.every_ticks) as u64;
        if k != self.hotspot_k {
            self.hotspot.seek(k, &self.map);
            self.hotspot_k = k;
            let a = begin(&mut self.bcast, S_HOTSPOT);
            self.bcast
                .u32(tick)
                .f32(self.hotspot.x as f32)
                .f32(self.hotspot.y as f32)
                .f32(core().hotspot.radius as f32);
            end(&mut self.bcast, a);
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
                    let (nx, ny) = step_terrain(&self.map, self.xs[slot], self.ys[slot], dx, dy, self.layers[slot]);
                    self.xs[slot] = nx;
                    self.ys[slot] = ny;
                }
                if self.flags[slot] & FLAG_BUSTED != 0 {
                    if let Some(p) = self.players[slot].as_ref() {
                        if tick >= p.busted_until {
                            self.flags[slot] &= !FLAG_BUSTED;
                        }
                    }
                }
            }
            if !self.vortex_slots.is_empty() {
                self.step_vortex();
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
            for i in 0..len {
                let slot = start + i;
                if !alive[slot] {
                    continue;
                }
                let (dx, dy) = dirs[slot];
                if dx != 0.0 || dy != 0.0 {
                    let (nx, ny) = step_terrain(map, xs[i], ys[i], dx, dy, layers[slot]);
                    xs[i] = nx;
                    ys[i] = ny;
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
        if !self.vortex_slots.is_empty() {
            self.step_vortex();
        }
    }

    pub fn rebuild_grid(&mut self) {
        self.grid.rebuild(
            self.tick,
            &self.alive,
            &self.ids,
            &self.xs,
            &self.ys,
            &self.flags,
            &self.join_tick,
        );
        let n = self.alive.len();
        let workers = self.pool.size();
        if workers <= 1 || n < 512 {
            self.history.record_frame(&self.alive, &self.ids, &self.xs, &self.ys);
            return;
        }
        let frame = self.history.prepare_frame(n);
        let alive = &self.alive;
        let ids = &self.ids;
        let xs = &self.xs;
        let ys = &self.ys;
        let f_ptr = MutPtr(frame.as_mut_ptr());
        self.pool.run(&|w| {
            let start = (n * w) / workers;
            let end = (n * (w + 1)) / workers;
            if start >= end {
                return;
            }
            let len = end - start;
            // SAFETY: disjoint `[start..end)` partitions of `frame[..n]`.
            let out = unsafe { f_ptr.slice(start, len) };
            for (i, dst) in out.iter_mut().enumerate() {
                let slot = start + i;
                if alive[slot] {
                    *dst = HistPoint { id: ids[slot], x: xs[slot], y: ys[slot] };
                } else {
                    dst.id = 0;
                }
            }
        });
    }

    /// Lazy in-place Morton 2D Z-order sort of each socket's viewer list every 32 ticks
    /// (`(tick & 31) == 0`), keeping adjacent 2D neighborhoods contiguous in RAM with ~96.9% less sort work.
    fn maybe_morton_sort(&mut self) {
        if (self.tick & 31) != 0 {
            return;
        }
        let nsocks = self.sock_views.len();
        let slot_cell = &self.grid.slot_cell;
        let views_ptr = ViewListsPtr(self.sock_views.as_mut_ptr());
        let next_sock = AtomicUsize::new(0);
        self.pool.run(&|_| loop {
            let sock_idx = next_sock.fetch_add(1, Ordering::Relaxed);
            if sock_idx >= nsocks {
                break;
            }
            let slice = unsafe { views_ptr.socket_slice(sock_idx) };
            if slice.len() > 1 {
                slice.sort_unstable_by_key(|&(slot, _)| {
                    let cell = slot_cell[slot] as usize;
                    morton2d((cell % GRID_DIM) as u32, (cell / GRID_DIM) as u32)
                });
            }
        });
        for (sock_idx, list) in self.sock_views.iter().enumerate() {
            for (idx, &(slot, _)) in list.iter().enumerate() {
                self.view_loc[slot] = (sock_idx, idx);
            }
        }
    }

    /// Exclusive whole-socket fan-out on custom CPU-pinned `Pool` with Graham LPT descending-weight
    /// socket scheduling and synchronous L2-hot `sendmmsg(64)` + `UDP_SEGMENT` GSO directly inside
    /// each worker (zero `sk_lock`, zero extra TX threads, ~1.02x makespan balance!).
    pub fn fanout(&mut self, stats: &NetStats) -> u64 {
        let bcast = std::mem::take(&mut self.bcast);
        let bchunks = chunk_broadcast(&bcast);
        let nsocks = self.sock_views.len();
        if nsocks == 0 || self.online == 0 {
            return 0;
        }

        self.maybe_morton_sort();

        // 4-phase Graham LPT: sort sockets descending by same-phase (`tick & 3`) TX bytes from
        // `tick - 4` (exact same 1/4 survey cohort!), falling back to viewer count on cold-start
        // ticks `0..3`, so heaviest ports start first and pair with lightest ports across P=8 cores.
        let phase = (self.tick & 3) as usize;
        let phase_bytes = &self.sock_phase_bytes;
        let sock_views = &self.sock_views;
        self.sock_order.sort_unstable_by(|&a, &b| {
            (phase_bytes[b][phase], sock_views[b].len()).cmp(&(phase_bytes[a][phase], sock_views[a].len()))
        });
        let sock_order = &self.sock_order;
        let sock_bytes_ptr = MutPtr(self.sock_phase_bytes.as_mut_ptr());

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
            names: &self.names,
            chats: &self.chats,
            chat_speakers: &self.chat_speakers,
            grid: &self.grid,
            history: &self.history,
            players: &self.players,
            bchunks: &bchunks,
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
                ws.tx.begin_port(sock_idx, stats);
                let mut port_bytes = 0u64;

                for (slot, view) in slice.iter_mut() {
                    let v = *slot;
                    let p = ctx.players[v].as_ref().unwrap();
                    if p.session.kill.load(Ordering::Relaxed) {
                        view.events.clear();
                        view.rel_out.clear();
                        continue;
                    }
                    build_view(v, view, &ctx, ws);
                    port_bytes += udp::send_tick(
                        &p.session,
                        &mut view.tx,
                        &mut ws.tx,
                        &view.events,
                        ctx.bchunks,
                        &view.rel_out,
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
                ws.tx.end_port(stats);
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
        let clear = if run == 32 { u32::MAX } else { ((1u32 << run) - 1) << s };
        mask &= !clear;
    }
}

/// Computes a bitmask of players `i in 0..len` (`len <= 32`) with `(px[i]-vx)^2 + (py[i]-vy)^2 <= r2`.
/// Uses 8-wide AVX2 on x86_64 (`-C target-cpu=native` on AWS Ice Lake) and 4-wide NEON on Apple Silicon.
#[inline(always)]
fn dist_le_mask32(px: &[f32], py: &[f32], len: usize, vx: f32, vy: f32, r2: f32) -> u32 {
    debug_assert!(len <= 32 && px.len() >= len && py.len() >= len);
    #[cfg(all(target_arch = "x86_64", target_feature = "avx2"))]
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
    #[cfg(all(target_arch = "x86_64", target_feature = "avx2"))]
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

#[cfg(target_arch = "x86_64")]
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

#[cfg(target_arch = "x86_64")]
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
        || (tick.wrapping_add(v as u32) & 3) == 0;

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

    // 2. Scan occupied cells within `reach = AOI + 1 + 10*age` using tight occupied AABBs.
    let reach = if first_view { AOI } else { AOI + 1.0 + 10.0 * (age as f32) };
    let reach2 = reach * reach;
    let safe = AOI - 1.0 - 5.0 * (age as f32);
    let safe2 = if safe > 0.0 { safe * safe } else { -1.0 };
    let possible = AOI + 1.0 + 5.0 * (age as f32);
    let possible2 = possible * possible;

    let x0 = (((vx - reach).max(0.0)) / CELL_SIZE) as usize;
    let x1 = (((vx + reach).min(10_000.0)) / CELL_SIZE).min((GRID_DIM - 1) as f32) as usize;
    let y0 = (((vy - reach).max(0.0)) / CELL_SIZE) as usize;
    let y1 = (((vy + reach).min(10_000.0)) / CELL_SIZE).min((GRID_DIM - 1) as f32) as usize;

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
            if cur_min2 > reach2 {
                return;
            }
            let (prev_min2, prev_max2) = if first_view {
                (f32::INFINITY, f32::INFINITY)
            } else {
                let (pxlo, pxhi) = axis_bounds(center.x, m.x0, m.x1);
                let (pylo, pyhi) = axis_bounds(center.y, m.y0, m.y1);
                (pxlo + pylo, pxhi + pyhi)
            };
            if cur_min2 > AOI2 && (first_view || prev_min2 > possible2) {
                return;
            }

            // FASTEST INTERIOR PATH: whole cell fits inside AOI now AND inside `safe` at `survey_tick`!
            // Zero per-player loops or distance checks — one span push + check only fresh spawns!
            if !first_view && (xhi + yhi) <= AOI2 && prev_max2 <= safe2 {
                ws.push_span_except(first, stop, own);
                let mut fslot = m.fresh_head;
                while fslot != NONE_IDX {
                    let s = fslot as usize;
                    if s != v && tick.wrapping_sub(c.join_tick[s]) < age as u32 {
                        let id = c.ids[s];
                        if !has_fresh || ws.known[s] != (ws.visit | (id as u64)) {
                            emit_info(&mut view.rel_out, id, &c.names[s]);
                        }
                    }
                    fslot = g.fresh_next[s];
                }
                return;
            }

            // PERIMETER / MIXED CELL PATH: 32-wide SIMD bitmask culling (AVX2 on x86_64, NEON on ARM64)
            // + fused `center` dual-radius mask to skip ~80% of random-access `prev_hist[s]` lookups!
            let previously_full = !first_view && prev_max2 <= safe2 && m.fresh_head == NONE_IDX;
            let previously_possible = !first_view && prev_min2 <= possible2;
            let cur_all_in = (xhi + yhi) <= AOI2;

            if previously_full {
                // Everyone in this cell was already known at `survey_tick` (zero S_INFO possible).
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
                            emit_info(&mut view.rel_out, id, &c.names[s]);
                        }
                    }
                    base += len as u32;
                }
            } else {
                // Mixed perimeter cell: fused SIMD `(in_mask, prev_safe_mask, prev_poss_mask)` eliminates
                // ~80% of L3-miss `prev_hist[s]` lookups by proving safe-interior & far-exterior in registers!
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
                    let in_mask = if cur_all_in {
                        valid
                    } else {
                        dist_le_mask32(&g.px[bu..], &g.py[bu..], len, vx, vy, AOI2) & valid
                    };
                    push_mask_spans(ws, base, in_mask);

                    let (raw_safe, raw_poss) =
                        dist_dual_mask32(&g.px[bu..], &g.py[bu..], len, center.x, center.y, safe2, possible2);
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
                            emit_info(&mut view.rel_out, id, &c.names[s]);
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
                            emit_info(&mut view.rel_out, id, &c.names[s]);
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
                                emit_info(&mut view.rel_out, id, &c.names[s]);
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

#[inline]
fn emit_info(out: &mut Vec<u8>, id: u32, name: &str) {
    let a = begin(out, S_INFO);
    out.u32(id).str(name);
    end(out, a);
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

pub fn run(mut w: World, ios: Vec<Arc<IoHandle>>, stats: Arc<NetStats>) {
    let mut scratch = Vec::with_capacity(2048);
    let mut next = Instant::now();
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

        next += TICK;
        let now = Instant::now();
        if next > now {
            std::thread::sleep(next - now);
        } else {
            prof.late += 1;
            if now - next > Duration::from_millis(200) {
                next = now;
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
                names: &w.names,
                chats: &w.chats,
                chat_speakers: &w.chat_speakers,
                grid: &w.grid,
                history: &w.history,
                players: &w.players,
                bchunks: &bchunks,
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
                names: &w.names,
                chats: &w.chats,
                chat_speakers: &w.chat_speakers,
                grid: &w.grid,
                history: &w.history,
                players: &w.players,
                bchunks: &bchunks,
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
                names: &w.names,
                chats: &w.chats,
                chat_speakers: &w.chat_speakers,
                grid: &w.grid,
                history: &w.history,
                players: &w.players,
                bchunks: &bchunks,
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
                names: &w.names,
                chats: &w.chats,
                chat_speakers: &w.chat_speakers,
                grid: &w.grid,
                history: &w.history,
                players: &w.players,
                bchunks: &bchunks,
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
}
