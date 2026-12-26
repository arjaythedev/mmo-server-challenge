//! Shared types for the game world: constants, env knobs, player state,
//! the spatial grid, and the per-viewer fan-out scratch type.
//!
//! Split from the former monolithic `game.rs` (Step 02, Issue #4 PR1).

use super::InfoRow;
use super::simd::List;
use super::row_buckets::RowBuckets;
use crate::net::Peer;
use std::cell::RefCell;
use std::collections::HashMap;
use std::time::Duration;
use std::sync::Arc;
use tide::data::NUM_STATS;
use tide::map::TerrainMap;
use tide::proto::*;
use tide::rng::SplitMix64;
use tide::sim::FightParams;
use tide::terrain::WORLD;
use tide::core::HotspotPath;


pub const TICK_HZ: u32 = 20;
pub const TICK: Duration = Duration::from_millis(50);
pub(super) const AOI: f32 = 150.0;
/// Phase 2.3 true zero-set `prev4` AOI (Issue #4 PR2): no per-viewer
/// visibility set exists any more. A viewer's whole AOI state is its
/// survey phase plus the tick/position of its last full survey
/// (~16 bytes). Survey interval is fixed at 4 ticks (the ring-buffer
/// proofs in `history.rs` assume it); enter == exit radius == AOI.
pub(super) const SURVEY_EVERY: u32 = 4;
/// Per-slot position/id history, indexed by `tick & HIST_MASK`.
pub(super) const HIST_LEN: usize = 8;
pub(super) const HIST_MASK: usize = HIST_LEN - 1;

/// Research experiments (research/INDEX.md): runtime-tunable knobs, swept via env.
/// TIDE_SPAWN: "uniform" = whole-map layer-0 spawns (stock "beach" = coastline strip).
/// Ruleset selection: `TIDE_RULES=legacy|archipelago` overrides the
/// map-derived mode (benchmark comparability for Archipelago-shaped
/// maps such as the exp-0007 Venue map); unset/invalid = auto-detect.
pub(super) fn resolve_archipelago(map: &TerrainMap, rules: Option<&str>) -> bool {
    match rules {
        Some("legacy") => false,
        Some("archipelago") => true,
        _ => tide::archipelago::is_archipelago_map(map),
    }
}
pub(super) fn spawn_uniform() -> bool {
    super::spawn::spawn_mode() != super::spawn::SpawnMode::Beach
}
/// Exp 0010 / Issue #143: rebase the tick schedule when this many ticks
/// behind. Default 20 (= 1 s, matching stock Tidepool and AGI). `tide-bot`
/// measures tick jitter relative to its best offset in a 30 s rolling
/// window, so rebasing after 2 late ticks shifts the schedule and poisons
/// `p50` to ~106 ms for the rest of the step.
pub const DEFAULT_REBASE_TICKS: u32 = 20;
pub(super) fn parse_rebase_ticks(raw: Option<&str>) -> u32 {
    raw.and_then(|s| s.parse().ok()).unwrap_or(DEFAULT_REBASE_TICKS).clamp(1, 1000)
}
pub fn rebase_ticks() -> u32 {
    static V: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
    *V.get_or_init(|| parse_rebase_ticks(std::env::var("TIDE_REBASE_TICKS").ok().as_deref()))
}
/// Exp 0010: when behind, shed cosmetic work (minimap density rebuild).
/// Default on; TIDE_SHED=0 disables.
pub(super) fn shed_on() -> bool {
    static V: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *V.get_or_init(|| std::env::var("TIDE_SHED").map(|s| s != "0").unwrap_or(true))
}
/// Exp 0011: send bobber entries only on cast (state change) / enter, not on
/// every send. The client keeps the last offset per player, so this is
/// lossless for humans and bots alike. Default on; TIDE_BOBBER_GATE=0
/// restores the stock every-send rule.
pub(super) fn bobber_gate() -> bool {
    static V: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *V.get_or_init(|| std::env::var("TIDE_BOBBER_GATE").map(|s| s != "0").unwrap_or(true))
}
pub(super) const NEAR: f32 = 50.0;
pub(super) const CELL: f32 = 25.0;
pub(super) const GRID: usize = (WORLD / CELL) as usize; // 400
// Each row of cells is scanned only across the width of the AOI_KEEP circle
// at that row's nearest edge, so the scanned area hugs the circle.
pub(super) const STOCK_CELL: f64 = 100.0;
pub(super) const STOCK_GRID: usize = 100;
pub(super) const DENSITY: usize = 32;
pub(super) const NONE: u32 = u32::MAX;

#[derive(Clone)]
#[allow(dead_code)]
pub(crate) struct Cast {
    pub(crate) bx: f32,
    pub(crate) by: f32,
    pub(crate) zone: u8,
    pub(crate) species: u16,
    pub(crate) wh: u32,
    pub(crate) band: u8,
    pub(crate) difficulty: f64,
    pub(crate) frenzy: bool,
    pub(crate) stock_cell: usize,
    pub(crate) window_ms: u32,
    pub(crate) phase: u8, // ACT_WAITING / ACT_BITING / ACT_FIGHTING
    pub(crate) nibbles: [u32; 2],
    pub(crate) nib_count: u8,
    pub(crate) nib_sent: u8,
    pub(crate) bite_tick: u32,
    pub(crate) hook_until: u32,
    pub(crate) deadline: u32,
    pub(crate) seed: u32,
    pub(crate) params: Option<FightParams>,
    pub(crate) fight_start: u32,
}

pub(crate) struct Player {
    pub(crate) conn: u32,
    pub(crate) shared: Peer,
    pub(crate) cents: u64,
    /// core USE's own ledger: the sum of every USE reward (never spent; docs/CORE.md -> USE)
    pub(crate) use_total: u64,
    pub(crate) boat_level: u8,
    pub(crate) stats: [f64; NUM_STATS],
    pub(crate) eff: [f64; NUM_STATS],
    pub(crate) boxes_bought: [u32; 3],
    pub(crate) since_epic: [u32; 3],
    pub(crate) since_leg: [u32; 3],
    pub(crate) pending_box: Option<(u8, [(u8, u8, f64); 3])>,
    pub(crate) cooler: Vec<(u16, u32, u64)>,
    pub(crate) dex_mask: u32,
    pub(crate) best_wh: Vec<u32>,
    pub(crate) dir: (f32, f32),
    pub(crate) cast: Option<Cast>,
    pub(crate) chat_ready: u32,
    /// tick of the last accepted USE (core action)
    pub(crate) last_use: Option<u32>,
}

/// Per-viewer AOI state: 16 bytes total (Phase 2.3 zero-set). `events`
/// and `out` are output scratch only, reallocated never per tick once
/// warm. For UDP the reliable `out` holds INFO/LEAVE/CHAT frames while
/// STATE records stream from grid-order spans `Tl.state_spans` straight
/// into the `Packer` (Phase 2.4 single-copy); for TCP everything lands
/// in `out` in wire order.
pub struct View {
    pub phase: u8, // 0..4 survey slot, round-robin per join
    pub last_survey_tick: u32, // NONE before the first survey
    pub last_survey_x: f32,
    pub last_survey_y: f32,
    pub out: Vec<u8>,
    pub events: Vec<u8>, // self events produced during the sim phase
    pub rel: crate::udp::RelArena, // lock-free reliable arena (#147)
    pub urgent_use: bool,          // USE issued this tick: deliver first, unpaced
}

impl Default for View {
    fn default() -> Self {
        // `last_survey_tick = NONE` is load-bearing: build_view treats
        // it as "first survey this tick" (full INFO scan, no LEAVE).
        View { phase: 0, last_survey_tick: NONE, last_survey_x: 0.0, last_survey_y: 0.0, out: Vec::new(), events: Vec::new(), rel: crate::udp::RelArena::default(), urgent_use: false }
    }
}

/// Tombstone for a disconnected player (Phase 2.3): a snapshot of the
/// departed slot's 8-tick ring taken in `remove_player` BEFORE the slot
/// can be reused, so a viewer's next survey can decide exactly whether
/// the departed player was visible (and therefore owed a `LEAVE`).
pub struct DeadEntry {
    pub id: u32,
    pub join_tick: u32,
    pub hx: [f32; HIST_LEN], // indexed by tick & HIST_MASK
    pub hy: [f32; HIST_LEN],
    pub hid: [u32; HIST_LEN],
}

pub struct Grid {
    /// Phase 2.2 dirty-cell counting sort: only cells in `dirty` (occupied
    /// last tick) are touched; `cell_off` is a dirty-only prefix sum, so
    /// there is no 160k-cell zero/prefix pass per tick.
    pub cells: Vec<CellMeta>, // per-cell metadata (len GRID*GRID), one cache line cluster
    pub slot_cell: Vec<u32>,  // per slot: its cell this tick
    pub dirty: Vec<u32>,      // cells with count > 0 this tick, ascending
    pub gen: u32,              // current encode generation (wrapping)
    pub items: Vec<u32>,      // slot per grid-order index k
    // Payloads in contiguous grid order, indexed directly by k: a cell scan
    // reads memory sequentially (L1-prefetchable) instead of gathering
    // `world.recs[slot]` randomly.
    pub px: Vec<f32>,
    pub py: Vec<f32>,
    pub gid: Vec<u32>, // player id
    pub fl: Vec<u8>,   // FL_* flags for this tick
    pub rec: Vec<[u8; STATE_RECORD]>, // packed STATE record per k
    pub info_rows: Vec<InfoRow>, // grid-order INFO rows per k
    pub slot_to_grid: Vec<u32>,       // per slot: its grid-order index k
    /// Grid-order position/id at `tick - 4` (Phase 2.3 `prev4` fast
    /// path; all zero when `tick < 4`).
    pub prev4_x: Vec<f32>,
    pub prev4_y: Vec<f32>,
    pub prev4_id: Vec<u32>,
    pub join_tick: Vec<u32>, // spawn tick of the player at k
    /// Per-cell metadata (dirty cells only; reset each encode):
    /// max spawn tick, OR of per-entity FL_CHANGED|FL_BOB (+FL_BOBCHANGED
    /// when some entity has both), and the AABB of members' `tick-4`
    /// positions `[min_x, max_x, min_y, max_y]` for cell classification.
    pub cell_max_join: Vec<u32>,
    pub cell_fl: Vec<u8>,
    pub cell_prev4_aabb: Vec<[f32; 4]>,
    /// Reused parallel-counting scratch (one Vec per worker).
    pub dirty_parts: Vec<Vec<u32>>,
    /// Reused LPT work-unit scratch for the spatial-order fan-out:
    /// occupied cells sorted by density (`work_cells`), expanded
    /// into bounded viewer ranges (`work_units`, ≤64 viewers each).
    pub work_cells: Vec<u32>,
    pub work_units: Vec<(u32, u32)>,
    /// (slot, x, y) of players who chatted this tick; empty in bot runs.
    /// (slot, x, y, cell), sorted ascending by cell each tick.
    pub chat_speakers: Vec<(usize, f32, f32, u32)>,
    /// Alive players with a bobber in the water this tick.
    pub active_bobbers: usize,
    /// V5-1.7 row-bucket index (fine/coarse buckets + summaries),
    /// rebuilt in place by `encode_and_grid` Steps 1-5.
    pub row_buckets: RowBuckets,
}

/// LEAVE ids per frame over UDP (one frame must fit a datagram).
pub(super) const LEAVE_UDP_IDS: usize = 300;

pub(super) const FL_CHANGED: u8 = 1; // state byte changed: send to every viewer this tick
pub(super) const FL_BOB: u8 = 2; // bobber in the water (bob[q] != (0,0) this tick)
/// Cell-level only (`Grid.cell_fl`): some entity in the cell has both
/// FL_BOB and FL_CHANGED, so a near-tick bulk copy would drop its
/// bobber update and must fall back to the per-entity loop.
pub(super) const FL_BOBCHANGED: u8 = 8;

/// Per-cell counting-sort metadata packed in one struct so count /
/// prefix / scatter / scan touch a single cache line per cell instead
/// of three separate arrays (Phase 2.2 measured: 11k dirty cells).
#[derive(Clone, Copy, Default)]
pub struct CellMeta {
    pub len: u32,    // players in cell (valid iff gen == Grid::gen)
    pub off: u32,    // start index into payload arrays (valid for dirty cells)
    pub cursor: u32, // scatter scratch: off, then advances to off+len
    pub gen: u32,    // encode generation that last counted this cell
}

impl CellMeta {
    #[inline]
    pub fn count(&self, gen: u32) -> u32 {
        if self.gen == gen { self.len } else { 0 }
    }
}

impl Grid {
    pub(crate) fn new() -> Self {
        let cells = GRID * GRID;
        Grid {
            cells: vec![CellMeta::default(); cells],
            slot_cell: Vec::new(),
            dirty: Vec::new(),
            gen: 0,
            items: Vec::new(),
            px: Vec::new(),
            py: Vec::new(),
            gid: Vec::new(),
            fl: Vec::new(),
            rec: Vec::new(),
            info_rows: Vec::new(),
            slot_to_grid: Vec::new(),
            prev4_x: Vec::new(),
            prev4_y: Vec::new(),
            prev4_id: Vec::new(),
            join_tick: Vec::new(),
            cell_max_join: vec![0; cells],
            cell_fl: vec![0; cells],
            cell_prev4_aabb: vec![[0.0; 4]; cells],
            dirty_parts: Vec::new(),
            work_cells: Vec::new(),
            work_units: Vec::new(),
            chat_speakers: Vec::new(),
            active_bobbers: 0,
            row_buckets: RowBuckets::new(),
        }
    }
}

#[inline]
pub(super) fn cell_xy(x: f32, y: f32) -> (usize, usize) {
    // Reciprocal multiplication instead of division (hot: every player
    // per tick in encode_and_grid, every viewer scan in build_view).
    // Multiplication by a positive constant is monotonic in IEEE
    //754, and every caller uses this one function, so assignment and
    // scan ranges stay consistent at cell boundaries.
    let inv = 1.0 / CELL;
    let cx = ((x * inv) as usize).min(GRID - 1);
    let cy = ((y * inv) as usize).min(GRID - 1);
    (cx, cy)
}

pub(crate) struct ZoneFrenzy {
    pub(crate) active: Option<(f32, f32, u32)>,
    pub(crate) next_start: u32,
}

/// Cached steady UDP partition (V5-2.1a): rebuilt only when player
/// membership, socket count or chunk count changes.
#[derive(Default)]
pub(crate) struct SteadyCache {
    pub(crate) viewers: Vec<u32>,
    pub(crate) ranges: Vec<(u32, u32)>,
    pub(crate) dirty: bool,
    pub(crate) ok: bool,
    pub(crate) ports: usize,
    pub(crate) nchunks: usize,
}

pub struct World {
    pub tick: u32,
    pub(crate) rng: SplitMix64,
    // hot arrays, indexed by slot
    pub alive: Vec<bool>,
    pub ids: Vec<u32>,
    pub xs: Vec<f32>,
    pub ys: Vec<f32>,
    pub states: Vec<u8>,
    pub(crate) prev_states: Vec<u8>,
    pub bob: Vec<(i8, i8)>,
    pub(crate) next_event: Vec<u32>,
    pub move_seq: Vec<u32>,
    pub names: Vec<String>,
    pub info_rows: Vec<InfoRow>,
    pub(crate) boat_lv: Vec<u8>,
    /// core terrain layer (Tidepool: 0 on foot, 1 in a boat)
    pub layers: Vec<u8>,
    pub dirs: Vec<(f32, f32)>, // movement direction (hot copy of Player::dir)
    pub chat_idx: Vec<u32>,
    pub(crate) changed: Vec<bool>,
    /// 8-tick per-slot history ring (Phase 2.3), rows `tick & 7`:
    /// position/id AFTER that tick's movement. `join_tick[slot]` is
    /// when the slot's current player spawned (distinguishes reuse).
    pub hist_x: [Vec<f32>; HIST_LEN],
    pub hist_y: [Vec<f32>; HIST_LEN],
    pub hist_id: [Vec<u32>; HIST_LEN],
    pub join_tick: Vec<u32>,
    /// Disconnect tombstones by disconnect tick & 7 (cleared in
    /// `end_tick` for the incoming tick's bucket).
    pub dead_ring: [Vec<DeadEntry>; HIST_LEN],
    /// Chat-speaker snapshots `(id, x, y)` by chat tick & 7. A speaker
    /// can force an INFO on a near tick without ever entering the 50u
    /// near ring; this ring lets the next survey/dead checks recompute
    /// that introduction deterministically (no per-viewer state).
    /// Bucket `t & 7` is cleared+refilled in `encode_and_grid`.
    pub chat_ring: [Vec<(u32, f32, f32)>; HIST_LEN],
    pub(crate) next_phase: u32,
    // cold
    pub(crate) players: Vec<Option<Player>>,
    pub views: Vec<View>,
    pub free: Vec<usize>,
    pub next_id: u32,
    pub(crate) conn_slot: HashMap<u32, usize>,
    pub(crate) pending: HashMap<u32, (Peer, u32)>,
    // world
    /// core terrain: which layers may stand in each cell (data/tidepool_terrain.txt)
    pub map: TerrainMap,
    /// Whether every cell allows layer `l` (fast `step_pos` movement path).
    pub(crate) layer_all_open: [bool; 4],
    /// cells allowing layer 0 (for guaranteed-legal uniform spawns, exp 0006)
    pub spawn_cells: Vec<u32>,
    /// Deterministic rotated Halton spawn state for Archipelago mode (Issue #156).
    pub(crate) spawn: super::spawn::HaltonSpawn,
    pub grid: Grid,
    pub(crate) stock: Vec<f32>,
    pub big: HotspotPath, // the core hotspot; Tidepool's Big Frenzy
    pub big_k: u64,
    pub(crate) zone_frenzy: [ZoneFrenzy; 2],
    pub(crate) server_best: Vec<u32>,
    pub chats: Vec<String>,
    pub bcast: Vec<u8>,
    pub(crate) world_dirty: bool,
    pub(crate) last_world: Vec<u8>,
    pub(crate) online: usize,
    /// Archipelago mode (auto-detected from the map): fair-play rules apply.
    pub archipelago: bool,
    /// Slots with an active cast/bite/fight; simulate() iterates only these.
    pub(crate) active_casts: Vec<usize>,
    /// Per-slot index into `active_casts` (NONE when not casting).
    pub(crate) cast_idx: Vec<u32>,
    /// clients speak UDP (STATE/TICK_END go out unreliably)
    pub udp: bool,
    /// Exp 0010: set by the tick loop when the previous tick finished late;
    /// simulate() skips cosmetic work (minimap rebuild) while set.
    pub(crate) shed_now: bool,
    pub(crate) last_tick_bytes: u64,
    /// Cached steady UDP fan-out partition (see `SteadyCache`).
    pub(crate) steady: SteadyCache,
    /// Last tick's per-worker fan-out busy time, `(max, avg, min)` ms.
    pub(crate) fan_busy: (f64, f64, f64),
    pub(crate) tick_start: std::time::Instant,
}

thread_local! {
    pub(super) static TL: RefCell<Tl> = RefCell::new(Tl::default());
}

/// Thread-local fan-out scratch (Phase 2.3/2.4): reused every tick,
/// never allocated in steady state. `state_spans` are contiguous
/// grid-order ranges `[a, b)` into `grid.rec` to stream into the
/// Packer (bulk cells push one span; partial cells push/coalesce
/// per-entity spans) — STATE records are copied exactly once.
#[derive(Default)]
pub struct Tl {
    pub enters: Vec<u32>, // grid-order indices k owed an INFO frame this tick
    pub leaves: Vec<u32>,  // ids owed a LEAVE frame this tick
    pub chat_from: Vec<u32>,
    pub state_spans: Vec<(u32, u32)>,
    pub edge_k: List, // ragged sliver STATE records (grid-order k), self removed at scan end
    pub(super) edge_e: List, pub(super) edge_l: List, // SIMD scratch lists
    pub bobs: Vec<(u32, (i8, i8))>,
    /// Serialized S_BOBBERS frames for the UDP unreliable tail.
    pub bob_buf: Vec<u8>,
}

/// Bobber entries per S_BOBBERS frame (keeps a frame inside one datagram).
pub(super) const BOBBERS_MAX: usize = 200;

/// Read-only view of the world for the parallel fan-out.
pub struct FanCtx<'a> {
    pub tick: u32,
    pub alive: &'a [bool],
    pub ids: &'a [u32],
    pub xs: &'a [f32],
    pub ys: &'a [f32],
    pub states: &'a [u8],
    pub layers: &'a [u8],
    pub move_seq: &'a [u32],
    pub names: &'a [String],
    pub info_rows: &'a [InfoRow],
    pub chat_idx: &'a [u32],
    pub chats: &'a [String],
    pub bob: &'a [(i8, i8)],
    pub grid: &'a Grid,
    pub bcast: &'a Arc<Vec<u8>>,
    pub udp: bool,
    // Phase 2.3 history rings (rows indexed by tick & HIST_MASK).
    pub hist_x: &'a [Vec<f32>],
    pub hist_y: &'a [Vec<f32>],
    pub hist_id: &'a [Vec<u32>],
    pub join_tick: &'a [u32],
    pub dead_ring: &'a [Vec<DeadEntry>],
    pub chat_ring: &'a [Vec<(u32, f32, f32)>],
}
