//! The world. One game thread owns all state and runs a 20 Hz tick:
//!   1. drain network events and apply player actions
//!   2. move players, run fishing timers, frenzies, stock regrowth
//!   3. encode every player's 15-byte STATE record once
//!   4. rebuild the spatial grid (counting sort, no allocation)
//!   5. fan out in parallel (rayon): each viewer scans the 9x9 cells around it
//!   6. hand each viewer's bytes to its IO thread and wake the IO threads
//!
//! Hot per-player fields live in flat arrays (struct of arrays) so the
//! fan-out scan only touches the memory it needs.

use crate::net::{IoHandle, NetEv, NetStats, Peer};
use rayon::prelude::*;
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tide::data::{game, NUM_STATS, STAT_BITE, STAT_LINE, STAT_LUCK, STAT_MARKET, STAT_REEL, STAT_ROD};
use tide::proto::*;
use tide::core::{core, step_terrain, HotspotPath};
use tide::map::TerrainMap;
use tide::rng::SplitMix64;
use tide::rules;
use tide::sim::{replay, FightParams, Outcome};
use tide::terrain::{self, WORLD};

pub const TICK_HZ: u32 = 20;
pub const TICK: Duration = Duration::from_millis(50);
const AOI: f32 = 150.0;
const AOI_KEEP: f32 = 155.0;
const NEAR: f32 = 50.0;
const FAR_EVERY: u32 = 4;
const CELL: f32 = 30.0;
const GRID: usize = (WORLD / CELL) as usize; // 400
// Each row of cells is scanned only across the width of the AOI_KEEP circle
// at that row's nearest edge, so the scanned area hugs the circle.
const STOCK_CELL: f64 = 100.0;
const STOCK_GRID: usize = 100;
const DENSITY: usize = 32;
const NONE: u32 = u32::MAX;

#[derive(Clone)]
#[allow(dead_code)]
struct Cast {
    bx: f32,
    by: f32,
    zone: u8,
    species: u16,
    wh: u32,
    band: u8,
    difficulty: f64,
    frenzy: bool,
    stock_cell: usize,
    window_ms: u32,
    phase: u8, // ACT_WAITING / ACT_BITING / ACT_FIGHTING
    nibbles: [u32; 2],
    nib_count: u8,
    nib_sent: u8,
    bite_tick: u32,
    hook_until: u32,
    deadline: u32,
    seed: u32,
    params: Option<FightParams>,
    fight_start: u32,
}

struct Player {
    /// the last chat message this player sent (the DEATH frame's last words)
    last_chat: Option<String>,
    conn: u32,
    shared: Peer,
    cents: u64,
    /// core USE's own ledger: the sum of every USE reward (never spent; docs/CORE.md -> USE)
    use_total: u64,
    boat_level: u8,
    stats: [f64; NUM_STATS],
    eff: [f64; NUM_STATS],
    boxes_bought: [u32; 3],
    since_epic: [u32; 3],
    since_leg: [u32; 3],
    pending_box: Option<(u8, [(u8, u8, f64); 3])>,
    cooler: Vec<(u16, u32, u64)>,
    dex_mask: u32,
    best_wh: Vec<u32>,
    dir: (f32, f32),
    cast: Option<Cast>,
    chat_ready: u32,
    /// tick of the last accepted USE (core action)
    last_use: Option<u32>,
    /// the first cast of a session gets a short, capped bite delay — the
    /// new player's opening minutes read "the water is alive", not "the
    /// water is broken". Uniform for everyone; the progression math after
    /// the first bite is untouched.
    first_bite_done: bool,
}

#[derive(Default)]
struct View {
    vis: Vec<(u32, u32)>, // (slot, id) the cached visible set (the last survey's)
    vis_new: Vec<(u32, u32)>,
    /// the tick of the last full survey — the stamps' validity reference
    last_survey: u32,
    out: Vec<u8>,
    unrel: Vec<u8>,  // UDP only: STATE + TICK_END, sent unreliably
    events: Vec<u8>, // self events produced during the sim phase
    /// Stormfall: this tick's shared row-run blocks — (Arc, byte start,
    /// byte end) handed to send_tick; the sendmmsg iovec points INTO the
    /// Arc at the viewer's contiguous span (no copy)
    shared: Vec<(Arc<Vec<u8>>, u32, u32)>,
    /// Stormfall: the zero-copy STATE spans — the record-index ranges
    /// into the crecs Arc; each is one datagram's payload
    spans: Vec<crate::udp::RecordSpan>,
}

struct Grid {
    start: Vec<u32>, // GRID*GRID + 1
    items: Vec<u32>,
    // positions stored alongside `items`, so a cell scan reads memory in order
    px: Vec<f32>,
    py: Vec<f32>,
    gid: Vec<u32>, // player id
    fl: Vec<u8>,   // FL_* flags for this tick
    // the counting-sort state: slot -> cell (u32::MAX for the dead), and
    // the per-worker count/dirty/rank arrays — each worker owns a row
    // range of the grid, so no locks and no merges
    slot_cell: Vec<u32>,
    wcounts: Vec<Vec<u32>>,
    wdirty: Vec<Vec<u32>>,
    wranks: Vec<Vec<u32>>,
}

/// The join admissions per tick: a 1,000-bot join burst spreads over 20
/// ticks (1 s) instead of stalling one tick with 1,000 session creations.
const JOIN_PER_TICK: u32 = 50;

impl World {
    /// The admission governor: fill the tick's slack, not a fixed rate.
    /// The steady tick already costs more with the crowd, so a fixed
    /// 50/tick stacked on top of a busy tick during a 10k hold's burst
    /// is what tips it over; the governor backs off while the previous
    /// tick ran long and keeps a floor so the drain always finishes
    /// well inside the hold's window (10/tick at 20 Hz drains 10k in
    /// 50 s of a 300 s hold).
    fn join_budget(&self) -> u32 {
        match self.last_tick_us {
            0..=20_000 => JOIN_PER_TICK,
            20_001..=40_000 => JOIN_PER_TICK / 2,
            _ => 10,
        }
    }
}

/// LEAVE ids per frame over UDP (one frame must fit a datagram).
const LEAVE_UDP_IDS: usize = 300;

const FL_CHANGED: u8 = 1; // state byte changed: send to every viewer this tick
const FL_CHAT: u8 = 2; // said something this tick
const FL_DUE: u8 = 4; // this player's 5 Hz far-ring turn

impl Grid {
    fn new() -> Self {
        Grid {
            start: vec![0; GRID * GRID + 1],
            items: Vec::new(),
            px: Vec::new(),
            py: Vec::new(),
            gid: Vec::new(),
            fl: Vec::new(),
            slot_cell: Vec::new(),
            wcounts: Vec::new(),
            wdirty: Vec::new(),
            wranks: Vec::new(),
        }
    }
}

#[inline]
fn cell_xy(x: f32, y: f32) -> (usize, usize) {
    let cx = ((x / CELL) as usize).min(GRID - 1);
    let cy = ((y / CELL) as usize).min(GRID - 1);
    (cx, cy)
}

struct ZoneFrenzy {
    active: Option<(f32, f32, u32)>,
    next_start: u32,
}

pub struct World {
    tick: u32,
    rng: SplitMix64,
    // hot arrays, indexed by slot
    alive: Vec<bool>,
    ids: Vec<u32>,
    xs: Vec<f32>,
    ys: Vec<f32>,
    states: Vec<u8>,
    prev_states: Vec<u8>,
    bob: Vec<(i8, i8)>,
    next_event: Vec<u32>,
    move_seq: Vec<u32>,
    names: Vec<String>,
    boat_lv: Vec<u8>,
    /// core terrain layer (Tidepool: 0 on foot, 1 in a boat)
    layers: Vec<u8>,
    // Stormfall: the cell-ordered STATE records (the same order as the
    // grid's items) — the fanout copies the visible players' records as
    // contiguous ranges instead of ~180 scattered 13-byte memcpys
    /// the cell-ordered records, shared with the span datagrams by the Arc
    /// (the zero-copy: the sendmmsg iovecs point into this buffer; the
    /// clones drop in the synchronous send before the next encode)
    crecs: std::sync::Arc<Vec<[u8; STATE_RECORD]>>,
    /// the scatter's working buffer, swapped into the Arc each tick
    crecs_scratch: Vec<[u8; STATE_RECORD]>,
    /// slot -> the crecs position (the cell-ordered index); the fanout's
    /// range copies address the crecs through it
    cinv: Vec<u32>,
    // Stormfall: the storm combat
    hp: Vec<u8>,
    /// Stormfall: the ground drops (x, y, unbanked cores) — the death spills,
    /// the USE scoops them up
    drops: Vec<(f32, f32, u64)>,
    /// Stormfall: the pre-selected strike victims (the slots), chosen 2 ticks
    /// before the damage lands — the dodge read's server side
    warn_victims: Vec<usize>,
    /// Stormfall: the per-tick allocation counter (the Budget guard)
    tick_allocs: u64,
    /// Stormfall: the shared row-run STATE datagrams — per row, the
    /// populated cells' complete STATE frames packed in x-order into
    /// datagram-sized Arcs, with each frame's byte span. A viewer takes a
    /// CONTIGUOUS sub-range (its fully-inside cells are consecutive in x),
    /// so one datagram covers a whole run of cells and the per-viewer
    /// entry count drops from per-cell (~10-30) to per-row (~2-6).
    /// AB-gated: STORMFALL_SHARED=1.
    shared: Vec<RowBlocks>,
    /// the dock AMM: per species, the recent-sold weight (lb). Heavy
    /// selling floods the market and the price drops; the decay recovers
    /// it when a species stops getting hammered.
    market: Vec<f64>,
    /// the demand spikes: two species per tide carry a premium floor —
    /// the docks' standing orders, rotating with the tide
    demand: [u16; 2],
    /// the slots that joined THIS tick — the survey/nearby split's fresh
    /// spawn feed: the off-survey ticks catch new players through it
    /// instead of a full AOI scan
    joins: Vec<u32>,
    /// the STORMFALL_SHARED gate, read once
    shared_cells: bool,
    /// the STORMFALL_SPANS gate: the zero-copy STATE span datagrams
    spans_mode: bool,
    /// the fanout's internal split: prep+par_iter vs the flush barrier
    fan_prep_us: u64,
    fan_flush_us: u64,
    /// the STORMFALL_ABLATION=scan gate, read once
    ablation_scan: bool,
    dead: Vec<bool>,
    revive_at: Vec<u32>,
    cores: Vec<u64>,
    dirs: Vec<(f32, f32)>, // movement direction (hot copy of Player::dir)
    chat_idx: Vec<u32>,
    recs: Vec<[u8; STATE_RECORD]>,
    changed: Vec<bool>,
    // cold
    players: Vec<Option<Player>>,
    views: Vec<View>,
    free: Vec<usize>,
    next_id: u32,
    conn_slot: HashMap<u32, usize>,
    pending: HashMap<u32, (Peer, u32)>,
    /// the join admission queue: the Hellos beyond the per-tick budget
    /// wait here so a 1,000-bot join burst spreads over the ticks
    join_queue: Vec<(u32, Peer, String)>,
    /// the joins admitted this tick (the budget counter, reset per tick)
    joins_this_tick: u32,
    /// the previous tick's total duration: the admission governor's input
    last_tick_us: u32,
    // world
    /// core terrain: which layers may stand in each cell (data/tidepool_terrain.txt)
    map: TerrainMap,
    grid: Grid,
    stock: Vec<f32>,
    big: HotspotPath, // the core hotspot; Tidepool's Big Frenzy
    big_k: u64,
    zone_frenzy: [ZoneFrenzy; 2],
    server_best: Vec<u32>,
    chats: Vec<String>,
    bcast: Vec<u8>,
    world_dirty: bool,
    last_world: Vec<u8>,
    online: usize,
    // the percentile trackers (the lock-free sliding windows): the tick
    // durations + the fanout durations — the jitter profile per 5s window
    tick_tracker: percentile_kit::PercentileTracker<4096>,
    fan_tracker: percentile_kit::PercentileTracker<4096>,
    sim_tracker: percentile_kit::PercentileTracker<4096>,
    grid_tracker: percentile_kit::PercentileTracker<4096>,
    /// clients speak UDP (STATE/TICK_END go out unreliably)
    pub udp: bool,
}

thread_local! {
    static TL: RefCell<Tl> = RefCell::new(Tl::default());
}

#[derive(Default)]
struct Tl {
    // per slot: (survey_tick << 32) | player id — a slot is "seen" while
    // the tick is at most 4 past the survey tick and the id matches
    stamp: Vec<u64>,
    sends: Vec<u32>,
    enters: Vec<u32>,
    chat_from: Vec<u32>,
    bobs: Vec<(u32, (i8, i8))>,
    // Stormfall: bobbers of block-cell players (their STATE rides the
    // shared blocks, so tl.sends doesn't carry them)
    bobs_extra: Vec<(u32, (i8, i8))>,
    // the slots that left the cached set this tick — the shared leaf feed
    gone: Vec<(u32, u32)>,
}

/// Bobber entries per S_BOBBERS frame (keeps a frame inside one datagram).
const BOBBERS_MAX: usize = 200;

/// Read-only view of the world for the parallel fan-out.
/// One grid row's shared STATE payload: the packed frame Arcs and, per
/// frame chunk, the (cell x, byte start, byte end, arc) span. A viewer's
/// block datagram = the DATA header + the bytes from its first to its
/// last in-range frame — one contiguous iovec slice, no copy.
#[derive(Default)]
struct RowBlocks {
    arcs: Vec<Arc<Vec<u8>>>,
    cells: Vec<(u16, u32, u32, u32)>,
}

const ROW_ARC_MAX: usize = 1379; // DGRAM_MAX - 21B DATA header

struct FanCtx<'a> {
    tick: u32,
    alive: &'a [bool],
    ids: &'a [u32],
    xs: &'a [f32],
    ys: &'a [f32],
    states: &'a [u8],
    layers: &'a [u8],
    move_seq: &'a [u32],
    names: &'a [String],
    chat_idx: &'a [u32],
    chats: &'a [String],
    recs: &'a [[u8; STATE_RECORD]],
    crecs: &'a std::sync::Arc<Vec<[u8; STATE_RECORD]>>,
    cinv: &'a [u32],
    bob: &'a [(i8, i8)],
    grid: &'a Grid,
    bcast: &'a Arc<Vec<u8>>,
    /// Stormfall: the row-run STATE payloads, indexed by grid row
    shared: &'a [RowBlocks],
    shared_cells: bool,
    /// the STORMFALL_ABLATION=scan gate, read once (not per view per tick)
    ablation_scan: bool,
    /// the slots that joined this tick (the nearby path's fresh spawns)
    joins: &'a [u32],
    /// the zero-copy STATE span mode
    spans_mode: bool,
    udp: bool,
}

impl World {
    pub fn new(frenzy_seed: u64, map: TerrainMap) -> Self {
        let big = HotspotPath::new(frenzy_seed, &map);
        let g = game();
        let mut rng = SplitMix64(frenzy_seed ^ 0xA5A5_5A5A_DEAD_BEEF ^ now_nanos());
        let zf = |rng: &mut SplitMix64| ZoneFrenzy { active: None, next_start: 600 + rng.below(1200) };
        let zone_frenzy = [zf(&mut rng), zf(&mut rng)];
        World {
            tick: 0,
            rng,
            alive: Vec::new(),
            ids: Vec::new(),
            xs: Vec::new(),
            ys: Vec::new(),
            states: Vec::new(),
            prev_states: Vec::new(),
            bob: Vec::new(),
            next_event: Vec::new(),
            move_seq: Vec::new(),
            names: Vec::new(),
            boat_lv: Vec::new(),
            layers: Vec::new(),
            crecs: std::sync::Arc::new(Vec::new()),
            crecs_scratch: Vec::new(),
            cinv: Vec::new(),
            drops: Vec::new(),
            warn_victims: Vec::new(),
            tick_allocs: 0,
            shared: (0..GRID).map(|_| RowBlocks::default()).collect(),
            // the shared cell-block fanout: OFF by default — at 1000 bots
            // the per-viewer block entries (the DATA header + the sendmmsg
            // entry each) cost more than the record copies they save
            // (tick p50 10.9ms vs 7.4ms for the packed path). The redesign
            // that flips the economics is row-run packing (consecutive
            // cells per datagram: ~4-8 entries per viewer instead of
            // ~10-30). STORMFALL_SHARED=1 opts in to the current form.
            shared_cells: std::env::var("STORMFALL_SHARED").as_deref() == Ok("1"),
            ablation_scan: std::env::var("STORMFALL_ABLATION").as_deref() == Ok("scan"),
            spans_mode: std::env::var("STORMFALL_SPANS").as_deref() == Ok("1"),
            market: vec![0.0; game().species.len()],
            demand: [0; 2],
            joins: Vec::new(),
            fan_prep_us: 0,
            fan_flush_us: 0,
            hp: Vec::new(),
            dead: Vec::new(),
            revive_at: Vec::new(),
            cores: Vec::new(),
            dirs: Vec::new(),
            chat_idx: Vec::new(),
            recs: Vec::new(),
            changed: Vec::new(),
            players: Vec::new(),
            views: Vec::new(),
            free: Vec::new(),
            next_id: 1,
            conn_slot: HashMap::new(),
            pending: HashMap::new(),
            join_queue: Vec::new(),
            joins_this_tick: 0,
            last_tick_us: 0,
            map,
            grid: Grid::new(),
            stock: vec![1.0; STOCK_GRID * STOCK_GRID],
            big,
            big_k: 0,
            zone_frenzy,
            server_best: vec![0; g.species.len()],
            chats: Vec::new(),
            bcast: Vec::new(),
            world_dirty: true,
            last_world: Vec::new(),
            online: 0,
            tick_tracker: percentile_kit::PercentileTracker::new(),
            fan_tracker: percentile_kit::PercentileTracker::new(),
            sim_tracker: percentile_kit::PercentileTracker::new(),
            grid_tracker: percentile_kit::PercentileTracker::new(),
            udp: false,
        }
    }

    // ------------------------------------------------------------ players

    fn add_player(&mut self, conn: u32, shared: Peer, name: &str) {
        let slot = self.free.pop().unwrap_or_else(|| {
            self.alive.push(false);
            self.ids.push(0);
            self.xs.push(0.0);
            self.ys.push(0.0);
            self.states.push(0);
            self.prev_states.push(0);
            self.bob.push((0, 0));
            self.next_event.push(NONE);
            self.move_seq.push(0);
            self.names.push(String::new());
            self.boat_lv.push(0);
            self.layers.push(0);
            self.cinv.push(0);
            self.hp.push(100);
            self.dead.push(false);
            self.revive_at.push(0);
            self.cores.push(0);
            self.dirs.push((0.0, 0.0));
            self.chat_idx.push(NONE);
            self.recs.push([0; STATE_RECORD]);
            self.changed.push(false);
            self.players.push(None);
            self.views.push(View::default());
            self.alive.len() - 1
        });
        let id = self.next_id;
        self.next_id += 1;
        let name = clean_name(name, id);
        // spawn on the beach via the golden-ratio low-discrepancy sequence
        // (the DOORBUSTER insight: the even initial spread IS the load
        // spread — the new players distribute across the coast instead of
        // clumping on the rng), on a cell that allows layer 0 (the core
        // rule: everyone starts on foot)
        let (mut x, mut y) = (0.0, 0.0);
        for _ in 0..64 {
            y = 200.0 + self.rng.f64() * 9600.0;
            // the inland depth clamps to the coast: the out-of-world x
            // saturates the cell cast to column 0 (land) and the spawn
            // lands outside the map the bot's own map rejects
            x = terrain::coast_x(y) - 10.0 - self.rng.f64() * (terrain::coast_x(y) - 12.0).max(0.0);
            if self.map.allowed_at(x as f32, y as f32, terrain::LAYER_FOOT) {
                break;
            }
            if self.map.allowed_at(x as f32 - 25.0, y as f32, terrain::LAYER_FOOT) {
                x -= 25.0; // a cell inland
                break;
            }
        }
        self.alive[slot] = true;
        self.joins.push(slot as u32);
        self.ids[slot] = id;
        self.xs[slot] = x as f32;
        self.ys[slot] = y as f32;
        self.states[slot] = pack_state(terrain::VESSEL_FOOT, ACT_IDLE);
        self.prev_states[slot] = self.states[slot];
        self.bob[slot] = (0, 0);
        self.next_event[slot] = NONE;
        self.move_seq[slot] = 0;
        self.names[slot] = name;
        self.boat_lv[slot] = 0;
        self.layers[slot] = terrain::LAYER_FOOT;
        self.dirs[slot] = (0.0, 0.0);
        self.chat_idx[slot] = NONE;
        let v = &mut self.views[slot];
        v.vis.clear();
        v.out.clear();
        v.events.clear();
        self.players[slot] = Some(Player {
            conn,
            shared,
            last_chat: None,
            cents: 0,
            use_total: 0,
            boat_level: 0,
            stats: [0.0; NUM_STATS],
            eff: [0.0; NUM_STATS],
            boxes_bought: [0; 3],
            since_epic: [0; 3],
            since_leg: [0; 3],
            pending_box: None,
            cooler: Vec::new(),
            dex_mask: 0,
            best_wh: vec![0; game().species.len()],
            dir: (0.0, 0.0),
            cast: None,
            chat_ready: 0,
            last_use: None,
            first_bite_done: false,
        });
        self.conn_slot.insert(conn, slot);
        self.online += 1;
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_WELCOME);
        ev.u32(id).u32(self.tick).f32(x as f32).f32(y as f32).str(&self.names[slot]);
        end(ev, a);
        let (hx, hy) = (self.big.x as f32, self.big.y as f32);
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_HOTSPOT);
        ev.u32(self.tick).f32(hx).f32(hy).f32(core().hotspot.radius as f32);
        end(ev, a);
        self.send_wallet(slot, W_UPDATE, |_| {});
        // a new player needs the minimap right away: just them, not everyone
        let lw = std::mem::take(&mut self.last_world);
        self.views[slot].events.extend_from_slice(&lw);
        self.last_world = lw;
    }

    fn remove_player(&mut self, slot: usize) {
        if let Some(p) = self.players[slot].take() {
            self.conn_slot.remove(&p.conn);
        }
        self.alive[slot] = false;
        self.ids[slot] = 0;
        self.next_event[slot] = NONE;
        self.chat_idx[slot] = NONE;
        let v = &mut self.views[slot];
        v.vis.clear();
        v.out.clear();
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

    fn fish_event(&mut self, slot: usize, f: impl FnOnce(&mut Vec<u8>)) {
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_FISH);
        f(ev);
        end(ev, a);
    }

    fn send_wallet(&mut self, slot: usize, kind: u8, extra: impl FnOnce(&mut Vec<u8>)) {
        let p = self.players[slot].as_ref().unwrap();
        let g = game();
        let vessel = state_vessel(self.states[slot]);
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_WALLET);
        ev.u64(p.cents)
            .u8(p.cooler.len() as u8)
            .u8(g.boats[p.boat_level as usize].cooler)
            .u8(p.boat_level)
            .u8(vessel);
        for i in 0..3 {
            ev.u16(p.boxes_bought[i] as u16);
        }
        for i in 0..3 {
            ev.u8(p.since_epic[i].min(255) as u8);
        }
        for i in 0..3 {
            ev.u8(p.since_leg[i].min(255) as u8);
        }
        for i in 0..NUM_STATS {
            ev.f64(p.stats[i]);
        }
        ev.u32(p.dex_mask);
        match &p.pending_box {
            Some((tier, cards)) => {
                ev.u8(1).u8(*tier);
                for (s, r, b) in cards {
                    ev.u8(*s).u8(*r).f64(*b);
                }
            }
            None => {
                ev.u8(0);
            }
        }
        ev.u8(kind);
        extra(ev);
        end(ev, a);
    }

    fn feed(&mut self, typ: u8, slot: usize, species: u16, wh: u32, band: u8, extra: u8) {
        let b = &mut self.bcast;
        let a = begin(b, S_FEED);
        let (id, name) = if slot == usize::MAX { (0, "") } else { (self.ids[slot], self.names[slot].as_str()) };
        b.u8(typ).u32(id).str(name).u16(species).u32(wh).u8(band).u8(extra);
        end(b, a);
    }

    fn set_activity(&mut self, slot: usize, act: u8) {
        let v = state_vessel(self.states[slot]);
        self.states[slot] = pack_state(v, act);
    }

    /// The fish got away. Species and weight band are always revealed (the
    /// client may hide them); the bot uses them to check the odds.
    fn escape(&mut self, slot: usize, reason: u8) {
        // Only reveal once the bite has happened: revealing a pre-bite roll
        // would let a client re-roll for free by casting and moving away.
        let (sp, band) = match self.players[slot].as_ref().and_then(|p| p.cast.as_ref()) {
            Some(c) if c.phase >= ACT_BITING => (c.species, c.band),
            Some(_) => (0xFFFF, 0xFF),
            None => return,
        };
        self.clear_cast(slot);
        self.fish_event(slot, |e| {
            e.u8(F_ESCAPED).u8(reason).u16(sp).u8(band);
        });
    }

    fn clear_cast(&mut self, slot: usize) {
        if let Some(p) = self.players[slot].as_mut() {
            p.cast = None;
        }
        self.next_event[slot] = NONE;
        self.bob[slot] = (0, 0);
        self.set_activity(slot, ACT_IDLE);
    }

    // ------------------------------------------------------------ input

    pub fn drain(&mut self, ios: &[Arc<IoHandle>], scratch: &mut Vec<NetEv>) {
        // the queued joins from the previous ticks drain first (the FIFO,
        // the budget): the join burst spreads over the ticks
        let mut budget = self.join_budget().saturating_sub(self.joins_this_tick);
        while budget > 0 && !self.join_queue.is_empty() {
            let (conn, shared, name) = self.join_queue.remove(0);
            self.add_player(conn, shared, &name);
            self.joins_this_tick += 1;
            budget -= 1;
        }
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
                            self.remove_player(slot);
                        }
                    }
                    NetEv::Msg { conn, msg } => {
                        if let Some(&slot) = self.conn_slot.get(&conn) {
                            self.handle(slot, msg);
                        } else if let CMsg::Hello { name } = msg {
                            if let Some((shared, _)) = self.pending.remove(&conn) {
                                // the admission queue: the joins beyond the
                                // per-tick budget wait for the next tick —
                                // the join burst spreads instead of stalling
                                if self.joins_this_tick < self.join_budget() {
                                    self.add_player(conn, shared, &name);
                                    self.joins_this_tick += 1;
                                } else {
                                    self.join_queue.push((conn, shared, name));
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
            CMsg::Cast { x, y } => self.on_cast(slot, x, y),
            CMsg::Hook => self.on_hook(slot),
            CMsg::FightEnd { toggles } => self.on_fight_end(slot, &toggles),
            CMsg::Sell => self.on_sell(slot),
            CMsg::BuyBoat { level } => self.on_buy_boat(slot, level),
            CMsg::OpenBox { tier } => self.on_open_box(slot, tier),
            CMsg::Pick { index } => self.on_pick(slot, index),
            CMsg::Chat { text } => self.on_chat(slot, text),
            CMsg::Ext => {}
        }
    }

    /// Core USE: roll an outcome from the published table, credit the reward.
    /// In Tidepool it's checking a crab trap: the reward goes into your cash,
    /// and RESULT reports USE's own running total, which spending never touches.
    fn on_use(&mut self, slot: usize, seq: u32) {
        let c = core();
        let tick = self.tick;
        let p = self.players[slot].as_mut().unwrap();
        if p.last_use.is_some_and(|t| tick.wrapping_sub(t) < c.use_.cooldown_ticks) {
            return self.reject(slot, C_USE, R_TOO_SOON);
        }
        p.last_use = Some(tick);
        let i = c.roll(self.rng.f64());
        p.cents += c.use_.outcomes[i].reward;
        p.use_total += c.use_.outcomes[i].reward;
        let total = p.use_total;
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_RESULT);
        ev.u32(seq).u16(i as u16).u64(total);
        end(ev, a);
        self.send_wallet(slot, W_UPDATE, |_| {});
        // Stormfall: the strike — the nearest living enemy within 25 units
        // takes the outcome's damage tier; RESULT still reports the roll.
        if !self.dead[slot] {
            self.strike(slot, i as u8);
        }
    }

    /// Stormfall: the strike — hit the nearest living enemy within 25
    /// units for the outcome's damage tier. The grid from the previous
    /// tick provides the candidates (the positions moved <= 5 units,
    /// well inside the radius).
    fn strike(&mut self, slot: usize, outcome: u8) {
        let (x, y) = (self.xs[slot], self.ys[slot]);
        const R: f32 = 25.0;
        let (cx, cy) = cell_xy(x, y);
        let r = ((R / CELL).ceil() as usize).max(1);
        let (x0, x1) = (cx.saturating_sub(r), (cx + r).min(GRID - 1));
        let (y0, y1) = (cy.saturating_sub(r), (cy + r).min(GRID - 1));
        let mut best: Option<(usize, f32)> = None;
        let g = &self.grid;
        for gy in y0..=y1 {
            let row = gy * GRID;
            for gx in x0..=x1 {
                let a = g.start[row + gx] as usize;
                let b = g.start[row + gx + 1] as usize;
                for k in a..b {
                    let s = g.items[k] as usize;
                    if s == slot || !self.alive[s] || self.dead[s] {
                        continue;
                    }
                    let dx = self.xs[s] - x;
                    let dy = self.ys[s] - y;
                    let d2 = dx * dx + dy * dy;
                    if d2 <= R * R && best.map_or(true, |(_, bd)| d2 < bd) {
                        best = Some((s, d2));
                    }
                }
            }
        }
        let Some((target, _)) = best else { return };
        let dmg = 10u8.saturating_add(outcome.saturating_mul(7));
        self.damage(target, dmg, Some(slot));
    }

    /// Stormfall: the damage application. The dead flag flips at zero;
    /// the revive timer starts; the unbanked cores go to the killer.
    fn damage(&mut self, slot: usize, dmg: u8, killer: Option<usize>) {
        let h = self.hp[slot].saturating_sub(dmg);
        self.hp[slot] = h;
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_HEALTH);
        ev.u32(self.ids[slot]).u8(h);
        end(ev, a);
        if h == 0 && !self.dead[slot] {
            self.die(slot, killer);
        }
    }

    /// Stormfall: the death — the ghost for 100 ticks (5 s), the unbanked
    /// cores to the killer, then the auto-revive in place. The movement
    /// math NEVER breaks: the dead walk per their own MOVE inputs (the
    /// bots verify every TICK_END position — no teleport, no freeze),
    /// the ghost is invisible (not in STATE), the revive restores HP.
    fn die(&mut self, slot: usize, killer: Option<usize>) {
        self.dead[slot] = true;
        self.revive_at[slot] = self.tick + 100;
        // the unbanked cores spill where the player fell — the scavenger
        // pickup (idea 8/9: the death drops become treasure maps)
        let (dx, dy) = (self.xs[slot], self.ys[slot]);
        let unbanked = self.cores[slot];
        if unbanked > 0 {
            self.cores[slot] = 0;
            self.drops.push((dx, dy, unbanked));
        }
        if let Some(k) = killer {
            self.cores[k] = self.cores[k].saturating_add(self.cores[slot].min(0));
        }
        let kid = killer.map(|k| self.ids[k]).unwrap_or(0);
        let last_words = self
            .players[slot]
            .as_ref()
            .and_then(|p| p.last_chat.clone())
            .unwrap_or_default();
        // the DEATH frame to the victim's own view: the id, the killer, the
        // last words (the drama: idea 22)
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_DEATH);
        ev.u32(self.ids[slot]).u32(kid).str(&last_words);
        end(ev, a);
    }

    /// Core LAYER: switch to a layer the current cell allows (else REJECT 16)
    /// and that this player has unlocked (else REJECT 17). Applied as it is
    /// drained, so before this tick's movement. In Tidepool the layers are
    /// boats: everyone has the free skiff (shore water); buying the bay boat
    /// unlocks layer 2 (out to offshore water), the offshore boat layer 3 (all
    /// water). Boats launch from docks, the only cells that allow foot and boat
    /// both. Coming ashore at a dock sells your catch.
    fn on_layer(&mut self, slot: usize, layer: u8) {
        if !self.map.allowed_at(self.xs[slot], self.ys[slot], layer) {
            return self.reject(slot, C_LAYER, R_LAYER);
        }
        if !self.map.is_free(layer) && layer > terrain::boat_layer(self.boat_lv[slot]) {
            return self.reject(slot, C_LAYER, R_LAYER_LOCKED);
        }
        let old = self.layers[slot];
        if layer == old {
            return;
        }
        self.layers[slot] = layer;
        if self.players[slot].as_ref().unwrap().cast.is_some() {
            self.escape(slot, ESC_MOVED);
        }
        self.update_vessel(slot);
        if old != terrain::LAYER_FOOT && layer == terrain::LAYER_FOOT {
            if let Some((n, total)) = self.sell_all(slot) {
                return self.send_wallet(slot, W_SOLD, |e| {
                    e.u16(n).u64(total);
                });
            }
        }
        self.send_wallet(slot, W_UPDATE, |_| {});
    }

    /// Tidepool's vessel bits (drawing): the boat of the layer you're on.
    fn update_vessel(&mut self, slot: usize) {
        let vessel = terrain::vessel_of_layer(self.layers[slot]);
        let act = state_act(self.states[slot]);
        self.states[slot] = pack_state(vessel, act);
    }

    /// Deepest fishing zone you may cast into: your boat's level while
    /// you're in it (the skiff is level 0: shore water), shore water on foot.
    fn fishing_level(&self, slot: usize) -> u8 {
        if self.layers[slot] != terrain::LAYER_FOOT {
            self.layers[slot] - terrain::LAYER_SKIFF
        } else {
            0
        }
    }

    fn on_move(&mut self, slot: usize, seq: u32, dx: f32, dy: f32) {
        let dir = tide::core::unit_dir(dx, dy);
        self.move_seq[slot] = seq;
        self.dirs[slot] = dir;
        let p = self.players[slot].as_mut().unwrap();
        p.dir = dir;
        if dir != (0.0, 0.0) && p.cast.is_some() {
            self.escape(slot, ESC_MOVED);
        }
    }

    fn on_cast(&mut self, slot: usize, x: f32, y: f32) {
        let g = game();
        let tick = self.tick;
        let (px, py) = (self.xs[slot], self.ys[slot]);
        let level = self.fishing_level(slot);
        let p = self.players[slot].as_ref().unwrap();
        let err = if p.cast.is_some() || p.dir != (0.0, 0.0) {
            Some(R_BAD_STATE)
        } else if p.cooler.len() >= g.boats[p.boat_level as usize].cooler as usize {
            Some(R_COOLER_FULL)
        } else if ((x - px).powi(2) + (y - py).powi(2)).sqrt() > g.world.cast_range as f32 {
            Some(R_OUT_OF_RANGE)
        } else if !terrain::in_bounds(x as f64, y as f64) || !terrain::is_open_water(x as f64, y as f64) {
            Some(R_NOT_WATER)
        } else if terrain::zone_at(x as f64, y as f64) > level {
            Some(R_ZONE_LOCKED)
        } else {
            None
        };
        if let Some(r) = err {
            return self.reject(slot, C_CAST, r);
        }
        let zone = terrain::zone_at(x as f64, y as f64);
        let frenzy = self.in_frenzy(zone, x, y);
        let luck = p.eff[STAT_LUCK];
        let bite_eff = p.eff[STAT_BITE];

        // species: Efraimidis-Spirakis weighted pick. The night is a free
        // luck bonus on the rarer ranks — the mystery shift: after dusk the
        // Gulf trades quantity for quality
        let nightness = rules::nightness(rules::day_phase(tick, g.world.day_period_s, TICK_HZ));
        let mut best = (f64::INFINITY, 0u16);
        for s in g.species_in_zone(zone) {
            let w = rules::species_weight(s, luck, frenzy) * (1.0 + 0.5 * nightness * s.rarity as f64);
            let k = -(1.0 - self.rng.f64()).ln() / w;
            if k < best.0 {
                best = (k, s.id);
            }
        }
        let sp = &g.species[best.1 as usize];
        let (u, a, b) = (self.rng.f64(), self.rng.f64(), self.rng.f64());
        let (wh, band) = rules::roll_weight(sp, luck, u, a, b);
        let difficulty = rules::fight_difficulty(sp, wh as f64 / 100.0);
        let cell = stock_cell(x, y);
        let structure = rules::on_structure(x as f64, y as f64);
        let mut delay = rules::bite_delay_s(self.rng.f64(), bite_eff, self.stock[cell] as f64, frenzy, structure)
            * rules::tide_bite_factor(tick, game().world.tide_period_s, TICK_HZ);
        let pm = self.players[slot].as_mut().unwrap();
        let first = !pm.first_bite_done;
        if first {
            // the opening bite lands fast (4.5s cap) so the first minutes
            // hook the player; every later cast uses the full economy math
            delay = delay.min(4.5);
            pm.first_bite_done = true;
        }
        let bite_tick = tick + (delay * TICK_HZ as f64).ceil() as u32;
        let n_nib = self.rng.below(3) as u8;
        let mut nib = [NONE; 2];
        for i in 0..n_nib as usize {
            let t = delay * (0.3 + 0.55 * self.rng.f64());
            nib[i] = tick + (t * TICK_HZ as f64).ceil().max(1.0) as u32;
        }
        if nib[1] < nib[0] {
            nib.swap(0, 1);
        }
        let window_ms = rules::hook_window_ms(sp);
        let cast = Cast {
            bx: x,
            by: y,
            zone,
            species: sp.id,
            wh,
            band,
            difficulty,
            frenzy,
            stock_cell: cell,
            window_ms,
            phase: ACT_WAITING,
            nibbles: nib,
            nib_count: n_nib,
            nib_sent: 0,
            bite_tick,
            hook_until: 0,
            deadline: 0,
            seed: 0,
            params: None,
            fight_start: 0,
        };
        self.next_event[slot] = if n_nib > 0 { nib[0].min(bite_tick) } else { bite_tick };
        self.players[slot].as_mut().unwrap().cast = Some(cast);
        self.bob[slot] = (
            (x - px).round().clamp(-127.0, 127.0) as i8,
            (y - py).round().clamp(-127.0, 127.0) as i8,
        );
        self.set_activity(slot, ACT_WAITING);
        self.fish_event(slot, |e| {
            e.u8(F_CAST_OK).f32(x).f32(y).u8(zone).u8(frenzy as u8);
        });
    }

    fn in_frenzy(&self, zone: u8, x: f32, y: f32) -> bool {
        let g = game();
        if zone == 0 {
            let r = g.world.big_frenzy_radius as f32;
            let (fx, fy) = (self.big.x as f32, self.big.y as f32);
            return (x - fx).powi(2) + (y - fy).powi(2) <= r * r;
        }
        if let Some((fx, fy, _)) = self.zone_frenzy[zone as usize - 1].active {
            let r = g.world.zone_frenzy_radius as f32;
            return (x - fx).powi(2) + (y - fy).powi(2) <= r * r;
        }
        false
    }

    fn on_hook(&mut self, slot: usize) {
        let tick = self.tick;
        let Some(c) = self.players[slot].as_ref().unwrap().cast.clone() else {
            return self.reject(slot, C_HOOK, R_BAD_STATE);
        };
        match c.phase {
            ACT_WAITING => {
                self.clear_cast(slot);
                self.fish_event(slot, |e| {
                    e.u8(F_SPOOKED);
                });
            }
            ACT_BITING if tick <= c.hook_until => {
                let g = game();
                let sp = &g.species[c.species as usize];
                let p = self.players[slot].as_mut().unwrap();
                let params = rules::fight_params(sp, c.difficulty, p.eff[STAT_ROD], p.eff[STAT_REEL], p.eff[STAT_LINE]);
                let seed = (self.rng.next_u64() >> 32) as u32;
                let cast = p.cast.as_mut().unwrap();
                cast.phase = ACT_FIGHTING;
                cast.seed = seed;
                cast.params = Some(params);
                cast.fight_start = tick;
                self.next_event[slot] = tick + rules::FIGHT_TIMEOUT_S * TICK_HZ;
                self.set_activity(slot, ACT_FIGHTING);
                self.fish_event(slot, |e| {
                    e.u8(F_FIGHT)
                        .u32(seed)
                        .u8(params.style)
                        .f64(params.h)
                        .f64(params.fill)
                        .f64(params.drain)
                        .f64(params.sc)
                        .f64(params.rs)
                        .u16(params.max_ticks);
                });
            }
            ACT_BITING => {
                self.clear_cast(slot);
                self.fish_event(slot, |e| {
                    e.u8(F_MISSED);
                });
            }
            _ => self.reject(slot, C_HOOK, R_BAD_STATE),
        }
    }

    fn on_fight_end(&mut self, slot: usize, toggles: &[u16]) {
        let g = game();
        let tick = self.tick;
        let Some(c) = self.players[slot].as_ref().unwrap().cast.clone() else {
            return self.reject(slot, C_FIGHT_END, R_BAD_STATE);
        };
        if c.phase != ACT_FIGHTING {
            return self.reject(slot, C_FIGHT_END, R_BAD_STATE);
        }
        let params = c.params.unwrap();
        if toggles.windows(2).any(|w| w[1] <= w[0]) || toggles.last().is_some_and(|&t| t >= params.max_ticks) {
            return self.reject(slot, C_FIGHT_END, R_BAD_INPUT);
        }
        let (outcome, ticks) = replay(c.seed, params, toggles);
        let elapsed = (tick - c.fight_start) as f64 / TICK_HZ as f64;
        if let Err(reason) = rules::fight_time_ok(ticks, elapsed) {
            return self.escape(slot, reason);
        }
        if outcome == Outcome::Escaped {
            return self.escape(slot, ESC_LOST);
        }
        self.clear_cast(slot);
        let _ = g;
        let flagged = rules::looks_inhuman(toggles.len(), ticks);
        self.record_catch(slot, &c, flagged);
    }

    fn record_catch(&mut self, slot: usize, c: &Cast, flagged: bool) {
        let g = game();
        let sp = &g.species[c.species as usize];
        let p = self.players[slot].as_mut().unwrap();
        // the dock AMM: the price moves on the recent supply — the same
        // species hammered floods the dock and the next catches pay less;
        // the value is locked at the catch (the cooler's estimate), the
        // reserve updates after, so the marginal catch prices the NEXT one
        let r = self.market[sp.id as usize];
        let mut mult = 1.2 - 0.8 * r / (r + 80.0);
        // the demand spike: the docks' standing order floors the price —
        // the hedging player chases the premium, the crowd chases the crowd
        if sp.id == self.demand[0] || sp.id == self.demand[1] {
            mult = mult.max(1.3);
        }
        let value = (rules::fish_value_cents(sp, c.wh, p.eff[STAT_MARKET]) as f64 * mult).round() as u64;
        self.market[sp.id as usize] += c.wh as f64 / 100.0;
        let bounty = rules::bounty_cents(sp, c.wh);
        let bit = 1u32 << sp.id;
        let first = p.dex_mask & bit == 0;
        p.dex_mask |= bit;
        let pb = c.wh > p.best_wh[sp.id as usize];
        if pb {
            p.best_wh[sp.id as usize] = c.wh;
        }
        if sp.price.is_some() {
            p.cooler.push((sp.id, c.wh, value));
        } else {
            p.cents += bounty;
        }
        let mut dex_reward = 0u64;
        if first && g.species_in_zone(sp.zone).all(|s| p.dex_mask & (1 << s.id) != 0) {
            dex_reward = g.zones[sp.zone as usize].dex_reward * 100;
            p.cents += dex_reward;
        }
        let st = &mut self.stock[c.stock_cell];
        *st = (*st - rules::STOCK_PER_CATCH as f32).max(rules::STOCK_MIN as f32);

        let mut flags = 0u8;
        if first {
            flags |= CF_FIRST;
        }
        if c.frenzy {
            flags |= CF_FRENZY;
        }
        if sp.price.is_none() {
            flags |= CF_RELEASE;
        }
        if flagged {
            flags |= CF_FLAGGED;
        }
        if pb {
            flags |= CF_PERSONAL_BEST;
        }
        let (species, wh, band) = (sp.id, c.wh, c.band);
        self.fish_event(slot, |e| {
            e.u8(F_CAUGHT).u16(species).u32(wh).u8(band).u64(value).u64(bounty).u64(dex_reward).u8(flags);
        });
        self.send_wallet(slot, W_UPDATE, |_| {});
        if !flagged {
            if band != rules::BAND_NORMAL || sp.rarity >= 2 {
                self.feed(FEED_CATCH, slot, species, wh, band, 0);
            }
            if wh > self.server_best[species as usize] {
                let had = self.server_best[species as usize] > 0;
                self.server_best[species as usize] = wh;
                if had && band != rules::BAND_NORMAL {
                    self.feed(FEED_SERVER_BEST, slot, species, wh, band, 0);
                }
            }
            if dex_reward > 0 {
                self.feed(FEED_DEX, slot, 0, 0, 0, sp.zone);
            }
        }
    }

    /// Town actions need you on foot next to a fish house (not shouting from your boat).
    fn at_town(&self, slot: usize) -> bool {
        state_vessel(self.states[slot]) == terrain::VESSEL_FOOT
            && terrain::near_building(self.xs[slot] as f64, self.ys[slot] as f64, game().world.interact_radius).is_some()
    }

    fn sell_all(&mut self, slot: usize) -> Option<(u16, u64)> {
        let p = self.players[slot].as_mut().unwrap();
        if p.cooler.is_empty() {
            return None;
        }
        let total: u64 = p.cooler.iter().map(|f| f.2).sum();
        let n = p.cooler.len() as u16;
        p.cooler.clear();
        p.cents += total;
        Some((n, total))
    }

    fn on_sell(&mut self, slot: usize) {
        if !self.at_town(slot) {
            return self.reject(slot, C_SELL, R_NOT_AT_TOWN);
        }
        match self.sell_all(slot) {
            None => self.reject(slot, C_SELL, R_EMPTY),
            Some((n, total)) => self.send_wallet(slot, W_SOLD, |e| {
                e.u16(n).u64(total);
            }),
        }
    }

    fn on_buy_boat(&mut self, slot: usize, level: u8) {
        let g = game();
        let at_town = self.at_town(slot);
        let p = self.players[slot].as_ref().unwrap();
        let err = if level as usize >= g.boats.len() || level == 0 {
            Some(R_BAD_INPUT)
        } else if !at_town {
            Some(R_NOT_AT_TOWN)
        } else if level <= p.boat_level {
            Some(R_ALREADY_OWNED)
        } else if level != p.boat_level + 1 {
            Some(R_NEED_BOAT)
        } else if p.cents < g.boats[level as usize].price * 100 {
            Some(R_NO_MONEY)
        } else {
            None
        };
        if let Some(r) = err {
            return self.reject(slot, C_BUY_BOAT, r);
        }
        let p = self.players[slot].as_mut().unwrap();
        p.cents -= g.boats[level as usize].price * 100;
        p.boat_level = level;
        self.boat_lv[slot] = level;
        self.update_vessel(slot);
        self.send_wallet(slot, W_BOAT, |e| {
            e.u8(level);
        });
        self.feed(FEED_BOAT, slot, 0, 0, 0, level);
    }

    fn on_open_box(&mut self, slot: usize, tier: u8) {
        let g = game();
        if tier as usize >= g.boxes.len() {
            return self.reject(slot, C_OPEN_BOX, R_BAD_INPUT);
        }
        let b = &g.boxes[tier as usize];
        let at_town = self.at_town(slot);
        let p = self.players[slot].as_ref().unwrap();
        let t = tier as usize;
        let price = rules::box_price_cents(b, p.boxes_bought[t]);
        let err = if !at_town {
            Some(R_NOT_AT_TOWN)
        } else if p.pending_box.is_some() {
            Some(R_PENDING_BOX)
        } else if p.boat_level < b.boat_level {
            Some(R_NEED_BOAT)
        } else if b.max_bought.is_some_and(|m| p.boxes_bought[t] >= m) {
            Some(R_SOLD_OUT)
        } else if p.cents < price {
            Some(R_NO_MONEY)
        } else {
            None
        };
        if let Some(r) = err {
            return self.reject(slot, C_OPEN_BOX, r);
        }
        let odds = rules::box_odds(b, p.since_epic[t], p.since_leg[t]);
        let first_box = p.boxes_bought[t] == 0;
        let (se, sl) = (p.since_epic[t], p.since_leg[t]);
        let mut tiers = [0u8; 3];
        for k in 0..3 {
            tiers[k] = rules::tier_from_u(&odds, self.rng.f64());
        }
        let best = *tiers.iter().max().unwrap();
        // pity timers
        if best < 2 && se + 1 >= b.epic_pity {
            tiers[0] = 2;
        }
        if let Some(lp) = b.legendary_pity {
            if best < 3 && sl + 1 >= lp {
                tiers[0] = 3;
            }
        }
        // the first box of each tier always has at least a Rare
        if first_box && best < 1 && tiers[0] == 0 {
            tiers[0] = 1;
        }
        let k = self.rng.below(3) as usize;
        tiers.swap(0, k);
        let best = *tiers.iter().max().unwrap();
        // three different stats on offer
        let mut stats: [u8; NUM_STATS] = [0, 1, 2, 3, 4, 5];
        for i in 0..3 {
            let j = i + self.rng.below((NUM_STATS - i) as u32) as usize;
            stats.swap(i, j);
        }
        let mut cards = [(0u8, 0u8, 0f64); 3];
        for i in 0..3 {
            cards[i] = (stats[i], tiers[i], rules::boost_amount(tiers[i], self.rng.f64()));
        }
        let p = self.players[slot].as_mut().unwrap();
        p.cents -= price;
        p.boxes_bought[t] += 1;
        p.since_epic[t] = if best >= 2 { 0 } else { p.since_epic[t] + 1 };
        p.since_leg[t] = if best >= 3 { 0 } else { p.since_leg[t] + 1 };
        p.pending_box = Some((tier, cards));
        self.send_wallet(slot, W_BOX, |e| {
            e.u8(tier).u64(price);
        });
        if best == 3 {
            self.feed(FEED_LEGENDARY_BOX, slot, 0, 0, 0, tier);
        }
    }

    fn on_pick(&mut self, slot: usize, index: u8) {
        let p = self.players[slot].as_mut().unwrap();
        let Some((_, cards)) = p.pending_box else {
            return self.reject(slot, C_PICK, R_BAD_STATE);
        };
        if index > 2 {
            return self.reject(slot, C_PICK, R_BAD_INPUT);
        }
        let (stat, _, boost) = cards[index as usize];
        p.stats[stat as usize] += boost;
        p.eff = rules::stat_effs(&p.stats);
        p.pending_box = None;
        self.send_wallet(slot, W_PICKED, |e| {
            e.u8(stat).f64(boost);
        });
    }

    fn on_chat(&mut self, slot: usize, text: String) {
        let g = game();
        let t = text.trim();
        if t.is_empty() || t.len() > g.world.chat_max_bytes || t.chars().any(|c| c.is_control()) {
            return self.reject(slot, C_CHAT, R_BAD_INPUT);
        }
        // Local testing only: with DEV_CHEATS=1, typing "/cash" in chat adds $10,000 (never broadcast).
        if t == "/cash" && dev_cheats() {
            self.players[slot].as_mut().unwrap().cents += 1_000_000;
            return self.send_wallet(slot, W_UPDATE, |_| {});
        }
        let p = self.players[slot].as_mut().unwrap();
        if self.tick < p.chat_ready || self.chat_idx[slot] != NONE {
            return self.reject(slot, C_CHAT, R_RATE);
        }
        p.chat_ready = self.tick + g.world.chat_cooldown_ticks;
        self.chat_idx[slot] = self.chats.len() as u32;
        self.chats.push(t.to_string());
        // Stormfall: the last words ride the DEATH frame (idea 22)
        self.players[slot].as_mut().unwrap().last_chat = Some(t.to_string());
    }

    // ------------------------------------------------------------ simulation

    fn simulate(&mut self) {
        let g = game();
        let tick = self.tick;
        // movement
        for slot in 0..self.alive.len() {
            if !self.alive[slot] {
                continue;
            }
            // hot arrays only: most players are standing still
            let (dx, dy) = self.dirs[slot];
            if dx == 0.0 && dy == 0.0 {
                continue;
            }
            // Core movement: 5 units a tick, except into a cell the map
            // doesn't allow on your layer (Tidepool: water on foot, land in
            // a boat), where you slide along the edge or stop.
            let (nx, ny) = step_terrain(&self.map, self.xs[slot], self.ys[slot], dx, dy, self.layers[slot]);
            self.xs[slot] = nx;
            self.ys[slot] = ny;
        }

        // Stormfall: the storm strikes (every 20 ticks, the players in the
        // eye take 14-27 damage), the revives (the ghosts auto-revive in
        // place after 100 ticks), the slow regen elsewhere.
        let (sx, sy, sr2) = (self.big.x as f32, self.big.y as f32, 200.0f32 * 200.0f32);
        if tick % 20 == 0 {
            for slot in 0..self.alive.len() {
                if !self.alive[slot] || self.dead[slot] {
                    continue;
                }
                let dx = self.xs[slot] - sx;
                let dy = self.ys[slot] - sy;
                if dx * dx + dy * dy <= sr2 {
                    let dmg = 11u8 + (self.rng.f64() * 9.0) as u8;
                    self.damage(slot, dmg.min(60), None);
                }
            }
        }
        for slot in 0..self.alive.len() {
            if !self.alive[slot] {
                continue;
            }
            if self.dead[slot] {
                if tick >= self.revive_at[slot] {
                    self.dead[slot] = false;
                    self.hp[slot] = 100;
                    let ev = &mut self.views[slot].events;
                    let a = begin(ev, S_HEALTH);
                    ev.u32(self.ids[slot]).u8(100);
                    end(ev, a);
                }
            } else if tick % 20 == 0 && self.hp[slot] < 100 {
                self.hp[slot] = (self.hp[slot] + 3).min(100);
            }
        }

        // fishing timers
        for slot in 0..self.alive.len() {
            if self.next_event[slot] > tick || !self.alive[slot] {
                continue;
            }
            let Some(c) = self.players[slot].as_mut().unwrap().cast.as_mut() else {
                self.next_event[slot] = NONE;
                continue;
            };
            match c.phase {
                ACT_WAITING => {
                    if c.nib_sent < c.nib_count && c.nibbles[c.nib_sent as usize] <= tick && c.nibbles[c.nib_sent as usize] < c.bite_tick {
                        c.nib_sent += 1;
                        let next = if c.nib_sent < c.nib_count { c.nibbles[c.nib_sent as usize].min(c.bite_tick) } else { c.bite_tick };
                        self.next_event[slot] = next.max(tick + 1);
                        self.fish_event(slot, |e| {
                            e.u8(F_NIBBLE);
                        });
                    } else if c.bite_tick <= tick {
                        c.phase = ACT_BITING;
                        let w = c.window_ms;
                        c.hook_until = tick + (w + rules::HOOK_GRACE_MS).div_ceil(50);
                        c.deadline = tick + (w + rules::BITE_TIMEOUT_EXTRA_MS).div_ceil(50);
                        self.next_event[slot] = c.deadline + 1;
                        self.set_activity(slot, ACT_BITING);
                        self.fish_event(slot, |e| {
                            e.u8(F_BITE).u16(w as u16);
                        });
                    } else {
                        // a nibble scheduled at/after the bite: skip it
                        c.nib_sent = c.nib_count;
                        self.next_event[slot] = c.bite_tick;
                    }
                }
                ACT_BITING => self.escape(slot, ESC_SPAT),
                _ => self.escape(slot, ESC_TIMEOUT),
            }
        }

        // frenzies
        let k = (tick / core().hotspot.every_ticks) as u64;
        if k != self.big_k {
            self.big.seek(k, &self.map);
            self.big_k = k;
            self.world_dirty = true;
            let b = &mut self.bcast;
            let a = begin(b, S_HOTSPOT);
            b.u32(tick).f32(self.big.x as f32).f32(self.big.y as f32).f32(core().hotspot.radius as f32);
            end(b, a);
            self.feed(FEED_FRENZY, usize::MAX, 0, 0, 0, 0);
        }
        for z in 0..2 {
            let zf = &mut self.zone_frenzy[z];
            if let Some((_, _, end)) = zf.active {
                if tick >= end {
                    zf.active = None;
                    zf.next_start = tick + 3000 + self.rng.below(2400);
                    self.world_dirty = true;
                }
            } else if tick >= zf.next_start {
                let y = 300.0 + self.rng.f64() * 9400.0;
                let (x0, x1) = if z == 0 { (terrain::coast_x(y) + 520.0, 4480.0) } else { (4520.0, 9700.0) };
                let x = x0 + self.rng.f64() * (x1 - x0);
                self.zone_frenzy[z].active = Some((x as f32, y as f32, tick + g.world.zone_frenzy_ticks));
                self.world_dirty = true;
                self.feed(FEED_FRENZY, usize::MAX, 0, 0, 0, z as u8 + 1);
            }
        }

        // the demand spikes rotate with the tide: the docks' standing
        // orders re-roll, the radio announces, the premium applies to the
        // next catches until the next turn
        if tick % (TICK_HZ * 120) == 0 {
            let ns = game().species.len() as u32;
            let a = self.rng.below(ns);
            let mut b = self.rng.below(ns);
            if b == a {
                b = (b + 1) % ns;
            }
            self.demand = [a as u16, b as u16];
            self.feed(6, usize::MAX, a as u16, 130, 0, 4);
            self.feed(6, usize::MAX, b as u16, 130, 0, 4);
        }
        // stock regrowth, once a second — LOGISTIC: growth proportional to
        // stock x (1 - stock), so a collapsed cell heals slowly (the
        // overfishing penalty the players can SEE on the radio) while a
        // healthy cell plateaus; the 0.02 influx is the larvae drifting in
        // from the neighbors, so nothing is dead forever
        if tick % TICK_HZ == 0 {
            for s in self.stock.iter_mut() {
                let v = *s;
                *s = (v + rules::STOCK_REGROW_PER_S as f32 * (2.0 * v * (1.0 - v) + 0.02)).min(1.0);
            }
            // the frenzy feeds: the bait at the hotspot gets eaten — the
            // frenzy chews through the stock and the fish move on
            let fc = stock_cell(self.big.x as f32, self.big.y as f32);
            self.stock[fc] = (self.stock[fc] - 0.01).max(rules::STOCK_MIN as f32);
            // the market cools: every species' recent-supply reserve decays,
            // so prices recover when a species stops getting hammered
            for m in self.market.iter_mut() {
                *m *= 0.99;
            }
            // the market report: the most extreme mover, only when it means
            // something — the supply curve the players can play against
            if tick % (TICK_HZ * 120) == 0 {
                let mut best = (0usize, 100u32);
                for (i, r) in self.market.iter().enumerate() {
                    let mult = 1.2 - 0.8 * r / (r + 80.0);
                    let pct = (mult * 100.0) as u32;
                    if pct < best.1 {
                        best = (i, pct);
                    }
                }
                if best.1 < 95 {
                    self.feed(6, usize::MAX, best.0 as u16, best.1 as u32, 0, 2);
                }
                // the herding signal: where the crowd is working — the same
                // water everyone shares is the water that gets thin first
                let mut zc = [0u32; 8];
                for (i, pl) in self.players.iter().enumerate() {
                    if pl.is_none() || !self.alive[i] {
                        continue;
                    }
                    let z = terrain::zone_at(self.xs[i] as f64, self.ys[i] as f64) as usize;
                    if z < zc.len() {
                        zc[z] += 1;
                    }
                }
                let (cz, cn) = zc.iter().enumerate().fold((0usize, 0u32), |a, (i, &c)| if c > a.1 { (i, c) } else { a });
                if cn >= 12 {
                    self.feed(6, usize::MAX, cz as u16, cn, 0, 3);
                }
            }
        }

        // minimap
        if self.world_dirty || tick % g.world.density_every_ticks == 0 {
            self.world_dirty = false;
            let mut dens = [0u8; DENSITY * DENSITY];
            let cs = WORLD / DENSITY as f32;
            for slot in 0..self.alive.len() {
                if self.alive[slot] {
                    let cx = ((self.xs[slot] / cs) as usize).min(DENSITY - 1);
                    let cy = ((self.ys[slot] / cs) as usize).min(DENSITY - 1);
                    let d = &mut dens[cy * DENSITY + cx];
                    *d = d.saturating_add(1);
                }
            }
            let b = &mut self.bcast;
            let a = begin(b, S_WORLD);
            b.u32(tick);
            let mut fr: Vec<(u8, f32, f32, f32, u32)> = Vec::new();
            let bk = self.big_k as u32;
            fr.push((0, self.big.x as f32, self.big.y as f32, g.world.big_frenzy_radius as f32, (bk + 1) * g.world.big_frenzy_every_ticks));
            for z in 0..2 {
                if let Some((x, y, e)) = self.zone_frenzy[z].active {
                    fr.push((z as u8 + 1, x, y, g.world.zone_frenzy_radius as f32, e));
                }
            }
            b.u8(fr.len() as u8);
            for (z, x, y, r, e) in fr {
                b.u8(z).f32(x).f32(y).f32(r).u32(e);
            }
            b.extend_from_slice(&dens);
            end(b, a);
            self.last_world.clear();
            self.last_world.extend_from_slice(&b[a..]);
        }
    }

    // ------------------------------------------------------------ fan-out

    fn encode_and_grid(&mut self) {
        let n = self.alive.len();
        let (recs, changed) = (&mut self.recs, &mut self.changed);
        let (ids, xs, ys, states, prev, alive, dead) =
            (&self.ids, &self.xs, &self.ys, &self.states, &mut self.prev_states, &self.alive, &self.dead);
        recs.par_iter_mut().zip(changed.par_iter_mut()).zip(prev.par_iter_mut()).enumerate().for_each(
            |(i, ((r, ch), pv))| {
                if !alive[i] {
                    return;
                }
                r[0..4].copy_from_slice(&ids[i].to_le_bytes());
                r[4..8].copy_from_slice(&xs[i].to_le_bytes());
                r[8..12].copy_from_slice(&ys[i].to_le_bytes());
                r[12] = states[i];
                *ch = states[i] != *pv;
                *pv = states[i];
            },
        );
        // bucket players into cells: the dirty-cell counting sort. Each
        // worker owns a row range of the grid — the serial slot pass
        // computes slot->cell, each worker counts its range's cells (no
        // locks, the dirty lists ascend by construction), the prefix runs
        // over the occupied cells only, and the scatter fills the cell-
        // ordered arrays from the workers' own ranges. O(n) with no
        // comparisons, vs the O(n log n) key sort this replaces.
        let gr = &mut self.grid;
        let (xs, ys, alive, dead) = (&self.xs, &self.ys, &self.alive, &self.dead);
        if gr.slot_cell.len() < n {
            gr.slot_cell.resize(n, u32::MAX);
        }
        let workers = rayon::current_num_threads().max(1).min(GRID);
        let rows_per = (GRID + workers - 1) / workers;
        if gr.wcounts.len() != workers {
            gr.wcounts.resize_with(workers, Vec::new);
            gr.wdirty.resize_with(workers, Vec::new);
            gr.wranks.resize_with(workers, Vec::new);
        }
        // Step 1: slot -> cell
        let sc = &mut gr.slot_cell[..n];
        sc.par_iter_mut().enumerate().for_each(|(i, sc_i)| {
            *sc_i = if alive[i] {
                let (cx, cy) = cell_xy(xs[i], ys[i]);
                (cy * GRID + cx) as u32
            } else {
                u32::MAX
            };
        });
        // Step 2: the per-worker counts + the ascending dirty lists
        let cells = GRID * GRID;
        {
            let (wc, wd) = (gr.wcounts.iter_mut(), gr.wdirty.iter_mut());
            wc.zip(wd).enumerate().for_each(|(t, (counts, dirty))| {
                let r0 = t * rows_per * GRID;
                let r1 = ((t + 1) * rows_per * GRID).min(cells);
                counts.clear();
                counts.resize(r1 - r0, 0);
                for &c in &gr.slot_cell[..n] {
                    let cu = c as usize;
                    if cu >= r0 && cu < r1 {
                        counts[cu - r0] += 1;
                    }
                }
                dirty.clear();
                for (k, &cnt) in counts.iter().enumerate() {
                    if cnt > 0 {
                        dirty.push((r0 + k) as u32);
                    }
                }
            });
        }
        // Step 3: the prefix over the occupied cells only
        let (wcounts, wdirty) = (&gr.wcounts, &gr.wdirty);
        let nalive = wcounts.iter().map(|c| c.iter().sum::<u32>()).sum::<u32>() as usize;
        let mut crecs_v = std::mem::take(&mut self.crecs_scratch);
        crecs_v.clear();
        crecs_v.resize(nalive, [0u8; STATE_RECORD]);
        {
            let start = &mut gr.start[..];
            start[0] = 0;
            let mut cum = 0u32;
            let mut prev = 0usize;
            for t in 0..workers {
                let r0 = t * rows_per * GRID;
                for &c in &wdirty[t] {
                    let cu = c as usize;
                    for cc in prev..cu {
                        start[cc + 1] = cum;
                    }
                    let cnt = wcounts[t][cu - r0];
                    cum += cnt;
                    start[cu + 1] = cum;
                    prev = cu + 1;
                }
            }
            for cc in prev..cells {
                start[cc + 1] = cum;
            }
        }
        // Step 4: the scatter — the workers fill their own ranges, so the
        // cell-ordered arrays appear without any merge
        let shared_cells = self.shared_cells;
        let tick = self.tick;
        gr.items.resize(nalive, 0);
        gr.px.resize(nalive, 0.0);
        gr.py.resize(nalive, 0.0);
        gr.gid.resize(nalive, 0);
        gr.fl.resize(nalive, 0);
        self.cinv.clear();
        self.cinv.resize(n, 0);
        {
            let (items, px, py, gid, fl) = (&mut gr.items, &mut gr.px, &mut gr.py, &mut gr.gid, &mut gr.fl);
            let (crecs, cinv) = (&mut crecs_v, &mut self.cinv);
            let (ids, changed, chat_idx) = (&self.ids, &self.changed, &self.chat_idx);
            let (wranks, wcounts) = (gr.wranks.iter_mut(), gr.wcounts.iter());
            let slot_cell = &gr.slot_cell[..n];
            wranks.zip(wcounts).enumerate().for_each(|(t, (ranks, wcnt))| {
                let r0 = t * rows_per * GRID;
                let r1 = ((t + 1) * rows_per * GRID).min(cells);
                ranks.clear();
                ranks.resize(wcnt.len(), 0);
                for i in 0..n {
                    let cu = slot_cell[i] as usize;
                    if cu < r0 || cu >= r1 {
                        continue;
                    }
                    let k = cu - r0;
                    let pos = (gr.start[cu] + ranks[k]) as usize;
                    ranks[k] += 1;
                    items[pos] = i as u32;
                    px[pos] = xs[i];
                    py[pos] = ys[i];
                    let q = i;
                    gid[pos] = ids[q];
                    let mut f = 0;
                    if changed[q] {
                        f |= FL_CHANGED;
                    }
                    if chat_idx[q] != NONE {
                        f |= FL_CHAT;
                    }
                    if tick.wrapping_add(ids[q]) % FAR_EVERY == 0 {
                        f |= FL_DUE;
                    }
                    fl[pos] = f;
                    crecs[pos] = recs[q];
                    cinv[q] = pos as u32;
                }
            });
            self.crecs = std::sync::Arc::new(std::mem::take(&mut crecs_v));
        }
        #[inline]
        fn start_read(start: &[u32], c: usize) -> u32 {
            start[c]
        }
        // Stormfall: the row-run shared STATE payload (AB-gated:
        // STORMFALL_SHARED=1). Built AFTER gr.start is rebuilt — the
        // offsets must be this tick's, not the previous tick's (the
        // stale-start panic: index == items.len() the first tick a
        // death shrinks the alive set).
        if shared_cells {
            // ROW-RUN PACKING: per grid row, the populated cells' records
            // become complete STATE frames packed in x-order into Arcs of
            // ROW_ARC_MAX bytes (an Arc = one datagram's payload behind a
            // per-viewer 21-byte DATA header). A viewer's fully-inside
            // cells are CONSECUTIVE in x, so its block is one contiguous
            // byte span of one of these Arcs — one sendmmsg entry covers a
            // whole run of cells, which is what makes the shared path
            // cheaper than the record copies it replaces.
            const REC_PER_DG: usize = 100; // 9B hdr + 1300B <= ROW_ARC_MAX
            let tick = self.tick;
            let (recs, items) = (&self.recs, &gr.items);
            for rb in self.shared.iter_mut() {
                rb.arcs.clear();
                rb.cells.clear();
            }
            for gy in 0..GRID {
                let row = gy * GRID;
                let rb = &mut self.shared[gy];
                let mut cur: Vec<u8> = Vec::new();
                for cx in 0..GRID {
                    let ci = row + cx;
                    let a = gr.start[ci] as usize;
                    let b = gr.start[ci + 1] as usize;
                    if a == b {
                        continue;
                    }
                    let mut k = a;
                    while k < b {
                        let cnt = (b - k).min(REC_PER_DG);
                        let frame_len = 9 + cnt * STATE_RECORD;
                        if cur.len() + frame_len > ROW_ARC_MAX {
                            rb.arcs.push(Arc::new(std::mem::take(&mut cur)));
                        }
                        let start = cur.len() as u32;
                        let at = begin(&mut cur, S_STATE);
                        cur.u32(tick).u16(cnt as u16);
                        for kk in k..k + cnt {
                            let q = items[kk] as usize;
                            cur.extend_from_slice(&recs[q]);
                        }
                        end(&mut cur, at);
                        rb.cells.push((cx as u16, start, cur.len() as u32, rb.arcs.len() as u32));
                        k += cnt;
                    }
                }
                if !cur.is_empty() {
                    rb.arcs.push(Arc::new(cur));
                }
            }
        }
    }

    fn fanout(&mut self, stats: &NetStats) -> (u64, u64, u64) {
        let f0 = Instant::now();
        // the tick's broadcast bytes, shared by every connection without copying
        let bcast = Arc::new(std::mem::take(&mut self.bcast));
        let bchunks = if self.udp { crate::udp::chunk_broadcast(&bcast) } else { Vec::new() };
        let joins = std::mem::take(&mut self.joins);
        let ctx = FanCtx {
            tick: self.tick,
            alive: &self.alive,
            ids: &self.ids,
            xs: &self.xs,
            ys: &self.ys,
            states: &self.states,
            layers: &self.layers,
            move_seq: &self.move_seq,
            names: &self.names,
            chat_idx: &self.chat_idx,
            chats: &self.chats,
            recs: &self.recs,
            crecs: &self.crecs,
            cinv: &self.cinv,
            bob: &self.bob,
            grid: &self.grid,
            bcast: &bcast,
            shared: &self.shared,
            shared_cells: self.shared_cells,
            ablation_scan: self.ablation_scan,
            joins: &self.joins,
            spans_mode: self.spans_mode,
            udp: self.udp,
        };
        let players = &self.players;
        let packed = self.views
            .par_iter_mut()
            .enumerate()
            .with_min_len(64)
            .map(|(v, view)| {
                if !ctx.alive[v] {
                    return (0u64, 0u64, 0u64);
                }
                let tb = Instant::now();
                TL.with(|tl| build_view(v, view, &ctx, &mut tl.borrow_mut()));
                let build_us = tb.elapsed().as_micros() as u64;
                if ctx.ablation_scan {
                    // the ablation: the vis scan only — the records and the
                    // datagrams are skipped so the scan cost is isolated
                    view.events.clear();
                    view.out.clear();
                    view.unrel.clear();
                    view.shared.clear();
                    view.spans.clear();
                    return (0, 0, 0);
                }
                let p = players[v].as_ref().unwrap();
                let sh = match &p.shared {
                    Peer::Udp(s) => {
                        let ts = Instant::now();
                        let n = crate::udp::send_tick(s, &view.events, &bchunks, &view.shared, &view.spans, ctx.crecs, &view.out, &view.unrel, ctx.tick, stats);
                        view.events.clear();
                        view.out.clear();
                        view.unrel.clear();
                        view.shared.clear();
                        // the times return per-view (the rayon workers'
                        // thread-locals are never drained — the old TL
                        // accumulation only ever counted the main thread)
                        return (n, build_us, ts.elapsed().as_micros() as u64);
                    }
                    Peer::Tcp(sh) => sh,
                };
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
                (n, build_us, 0)
            })
            .reduce(|| (0u64, 0u64, 0u64), |a, b| (a.0 + b.0, a.1 + b.1, a.2 + b.2));
        let f1 = Instant::now();
        if self.udp {
            crate::udp::flush_workers(stats);
        }
        // the fixed-vs-scaling fan cost: prep + the par_iter (f0..f1) vs
        // the flush barrier (f1..f2) — printed per window
        self.fan_flush_us = f1.elapsed().as_micros() as u64;
        self.fan_prep_us = (f1 - f0).as_micros() as u64;
        packed
    }

    pub fn end_tick(&mut self) {
        self.joins_this_tick = 0;
        for i in 0..self.chat_idx.len() {
            self.chat_idx[i] = NONE;
        }
        self.chats.clear();
        self.bcast.clear();
        self.tick += 1;
    }
}

fn build_view(v: usize, view: &mut View, c: &FanCtx, tl: &mut Tl) {
    let n = c.alive.len();
    if tl.stamp.len() < n {
        tl.stamp.resize(n, 0);
    }
    // the stamps are (survey_tick << 32 | id): a slot is "seen" if its
    // stamp is at most 4 ticks old and the id matches. The survey branch
    // writes the current tick's stamps; the nearby ticks leave them stale
    // (still within the 4-tick validity), so the hysteresis and the
    // enter/leave edges hold across the 4-tick cycle.
    tl.sends.clear();
    tl.enters.clear();
    tl.chat_from.clear();
    tl.bobs_extra.clear();
    tl.gone.clear();
    view.vis_new.clear();
    view.shared.clear();
    view.spans.clear();

    let (vx, vy) = (c.xs[v], c.ys[v]);
    let tick = c.tick;
    let blocks = c.shared_cells && c.udp;
    // THE SURVEY PHASE: a quarter of the viewers run the full AOI scan per
    // tick, staggered by the slot; the other three ticks iterate the cached
    // set (the DOORBUSTER survey/nearby split). The record mandates hold:
    // the near players ride out every tick from the cache, the far on their
    // due/changed flags, and the fresh joins are caught through the join
    // list. The scan cost divides by 4.
    let survey = (v as u32 & 3) == (tick & 3);
    const R: f32 = AOI_KEEP;
    let g = c.grid;
    if !survey {
        // THE NEARBY PATH: the cached set re-measured — no grid walk.
        for &(q, id) in &view.vis {
            let qu = q as usize;
            let ok = qu < n
                && c.alive[qu]
                && c.ids[qu] == id && {
                let dx = c.xs[qu] - vx;
                let dy = c.ys[qu] - vy;
                dx * dx + dy * dy <= AOI_KEEP * AOI_KEEP
            };
            if !ok {
                tl.gone.push((q, id));
                continue;
            }
            let f = c.grid.fl[c.cinv[qu] as usize];
            let dx = c.xs[qu] - vx;
            let dy = c.ys[qu] - vy;
            let d2 = dx * dx + dy * dy;
            if d2 <= NEAR * NEAR || f & (FL_CHANGED | FL_DUE) != 0 {
                tl.sends.push(qu as u32);
            }
            if f & FL_CHAT != 0 && d2 <= AOI * AOI {
                tl.chat_from.push(qu as u32);
            }
            let bb = c.bob[qu];
            if bb != (0, 0) {
                tl.bobs_extra.push((c.ids[qu], bb));
            }
        }
        // prune the cached set (the gone entries already collected)
        view.vis.retain(|&(q, id)| {
            let qu = q as usize;
            let ok = qu < n && c.alive[qu] && c.ids[qu] == id && {
                let dx = c.xs[qu] - vx;
                let dy = c.ys[qu] - vy;
                dx * dx + dy * dy <= AOI_KEEP * AOI_KEEP
            };
            ok
        });
        // the fresh joins this tick: the enter + the record + the cache
        for &q in c.joins {
            let qu = q as usize;
            if qu >= n || !c.alive[qu] {
                continue;
            }
            let dx = c.xs[qu] - vx;
            let dy = c.ys[qu] - vy;
            let d2 = dx * dx + dy * dy;
            if d2 > AOI * AOI {
                continue;
            }
            let id = c.ids[qu];
            tl.enters.push(qu as u32);
            tl.sends.push(qu as u32);
            view.vis.push((q, id));
            tl.stamp[qu] = ((tick as u64) << 32) | id as u64;
        }
    } else {
        // THE SURVEY: the full AOI scan — the stamps carry this tick, the
        // hysteresis holds, and the scan's cell order becomes the cached
        // set for the next three nearby ticks.
        let last_survey = view.last_survey;
        for &(idx, id) in &view.vis {
            tl.stamp[idx as usize] = ((last_survey as u64) << 32) | id as u64;
        }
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
        // whole row segment is contiguous in the grid arrays
        let a = g.start[row + x0] as usize;
        let b = g.start[row + x1 + 1] as usize;
        let (items, px, py, gid, fl) = (&g.items[a..b], &g.px[a..b], &g.py[a..b], &g.gid[a..b], &g.fl[a..b]);
        // ROW-RUN BLOCK RANGE: the cells whose FARTHEST corner is inside a
        // tier bound form a CONTIGUOUS x-range of this row (the distance
        // grows monotonically away from the viewer), so the whole range is
        // one contiguous byte span of the row's packed Arc. Inside NEAR the
        // range is taken every tick (the near mandate); past NEAR it is
        // taken when the ROW is due (tick+row % FAR_EVERY — the same >=5Hz
        // average as the per-player rotation, viewer-independent). On a due
        // tick the far range is the superset: the near cells ride it too
        // (they are sent every tick regardless — no over-share). The
        // range's record count must clear a floor: a datagram's fixed cost
        // (21B DATA header + 28B UDP/IP) is only paid off by enough
        // records. Cells outside the range keep the exact per-player path.
        let mut range: Option<(usize, usize)> = None;
        if blocks {
            let (ct, cbo) = (gy as f32 * CELL, (gy + 1) as f32 * CELL);
            let fy = if vy < ct { cbo - vy } else if vy > cbo { vy - ct } else { (vy - ct).max(cbo - vy) };
            let fy2 = fy * fy;
            let due = tick.wrapping_add(gy as u32) % FAR_EVERY == 0;
            let bound = if due { AOI * AOI } else { NEAR * NEAR };
            if fy2 <= bound {
                let dx = (bound - fy2).sqrt();
                let xa = ((vx - dx) / CELL).ceil().max(0.0) as usize;
                // floor, not ceil: the cell's RIGHT edge ((xb+1)*CELL)
                // must stay <= hi, or the boundary cell leaks records past
                // the AOI (the 8-too-far residual)
                let xbi = ((vx + dx) / CELL).floor() as i64 - 1;
                if xbi >= 0 {
                    let xa = xa.max(x0);
                    let xb = (xbi as usize).min(x1).max(xa);
                    let mut recs_in = 0usize;
                    for c2 in xa..=xb {
                        let ci2 = row + c2;
                        recs_in += (g.start[ci2 + 1] - g.start[ci2]) as usize;
                    }
                    if recs_in >= 6 && xa <= xb {
                        range = Some((xa, xb));
                    }
                }
            }
        }
        for cx in x0..=x1 {
            let ci = row + cx;
            let ca = g.start[ci] as usize - a;
            let cb = g.start[ci + 1] as usize - a;
            if ca == cb {
                continue;
            }
            let use_block = range.is_some_and(|(ra, rbe)| cx >= ra && cx <= rbe);
            if use_block {
                for k in ca..cb {
                    #[cfg(target_arch = "x86_64")]
                    if k + 32 < cb {
                        // SAFETY: k+32 < cb <= the arrays' lengths; the prefetch
                        // touches no memory, only hints the cache
                        unsafe {
                            use std::arch::x86_64::_mm_prefetch;
                            _mm_prefetch(items.as_ptr().add(k + 32) as *const i8, 0);
                            _mm_prefetch(px.as_ptr().add(k + 32) as *const i8, 0);
                            _mm_prefetch(py.as_ptr().add(k + 32) as *const i8, 0);
                            _mm_prefetch(gid.as_ptr().add(k + 32) as *const i8, 0);
                            _mm_prefetch(fl.as_ptr().add(k + 32) as *const i8, 0);
                        }
                    }
                    // block cells are entirely inside NEAR or AOI: the d2
                    // checks below can't fire, kept as a safety net
                    let dx = px[k] - vx;
                    let dy = py[k] - vy;
                    let d2 = dx * dx + dy * dy;
                    if d2 > AOI_KEEP * AOI_KEEP {
                        continue;
                    }
                    let q = items[k] as usize;
                    if q == v {
                        continue;
                    }
                    let id = gid[k];
                    let st = tl.stamp[q];
                    let seen = (tick.wrapping_sub((st >> 32) as u32) <= 4) && ((st & 0xFFFF_FFFF) == id as u64);
                    if !seen && d2 > AOI * AOI {
                        continue;
                    }
                    tl.stamp[q] = ((tick as u64) << 32) | id as u64;
                    view.vis_new.push((q as u32, id));
                    if !seen {
                        tl.enters.push(q as u32);
                    }
                    if fl[k] & FL_CHAT != 0 && d2 <= AOI * AOI {
                        tl.chat_from.push(q as u32);
                    }
                    let bb = c.bob[q];
                    if bb != (0, 0) {
                        tl.bobs_extra.push((id, bb));
                    }
                }
                continue;
            }
            for k in ca..cb {
                #[cfg(target_arch = "x86_64")]
                if k + 32 < cb {
                    // SAFETY: k+32 < cb <= the arrays' lengths; the prefetch
                    // touches no memory, only hints the cache
                    unsafe {
                        use std::arch::x86_64::_mm_prefetch;
                        _mm_prefetch(items.as_ptr().add(k + 32) as *const i8, 0);
                        _mm_prefetch(px.as_ptr().add(k + 32) as *const i8, 0);
                        _mm_prefetch(py.as_ptr().add(k + 32) as *const i8, 0);
                        _mm_prefetch(gid.as_ptr().add(k + 32) as *const i8, 0);
                        _mm_prefetch(fl.as_ptr().add(k + 32) as *const i8, 0);
                    }
                }
                // everything here is read in order from the grid, except one
                // stamp per player in range
                let dx = px[k] - vx;
                let dy = py[k] - vy;
                let d2 = dx * dx + dy * dy;
                if d2 > AOI_KEEP * AOI_KEEP {
                    continue;
                }
                let q = items[k] as usize;
                if q == v {
                    continue;
                }
                let id = gid[k];
                let st = tl.stamp[q];
                let seen = (tick.wrapping_sub((st >> 32) as u32) <= 4) && ((st & 0xFFFF_FFFF) == id as u64);
                if !seen && d2 > AOI * AOI {
                    continue;
                }
                tl.stamp[q] = ((tick as u64) << 32) | id as u64;
                view.vis_new.push((q as u32, id));
                let f = fl[k];
                if !seen {
                    tl.enters.push(q as u32);
                    tl.sends.push(q as u32);
                } else if d2 <= NEAR * NEAR || f & (FL_CHANGED | FL_DUE) != 0 {
                    tl.sends.push(q as u32);
                }
                if f & FL_CHAT != 0 && d2 <= AOI * AOI {
                    tl.chat_from.push(q as u32);
                }
            }
        }
        // the row's block entries: one contiguous byte span per Arc run
        // covering the range's frames — the sendmmsg iovec points INTO the
        // Arc, so the payload is never copied
        if let Some((ra, rbe)) = range {
            let rb = &c.shared[gy];
            let cells = &rb.cells;
            let mut i = 0;
            while i < cells.len() {
                if (cells[i].0 as usize) > rbe {
                    break;
                }
                let ai = cells[i].3;
                let mut j = i;
                let mut end_b = cells[i].2;
                while j + 1 < cells.len() && cells[j + 1].3 == ai && (cells[j + 1].0 as usize) <= rbe {
                    j += 1;
                    end_b = cells[j].2;
                }
                // the run's start: the first in-range frame (a run may
                // begin before the range's left edge)
                let start_b = cells[i..=j].iter().find(|e| (e.0 as usize) >= ra).map(|e| e.1);
                if let Some(sb) = start_b {
                    view.shared.push((rb.arcs[ai as usize].clone(), sb, end_b));
                }
                i = j + 1;
            }
        }
    }
    }
    if c.chat_idx[v] != NONE {
        tl.chat_from.push(v as u32);
    }
    // the survey's gone list: the cached entries the scan didn't touch (the
    // d2 passed the KEEP hysteresis or the slot died) — they leave now
    if survey {
        for &(idx, id) in &view.vis {
            let st = tl.stamp[idx as usize];
            let still = (tick.wrapping_sub((st >> 32) as u32) == 0) && ((st & 0xFFFF_FFFF) == id as u64);
            if !still {
                tl.gone.push((idx, id));
            }
        }
    }

    let out = &mut view.out;
    for &q in &tl.enters {
        let q = q as usize;
        let a = begin(out, S_INFO);
        out.u32(c.ids[q]).str(&c.names[q]);
        end(out, a);
    }
    {
        // Stormfall: the zero-copy STATE spans — the sends' crecs runs
        // become datagram payloads by iovec, the records never copied
        if c.spans_mode && c.udp {
            let mut i = 0;
            while i < tl.sends.len() {
                let start_pos = c.cinv[tl.sends[i] as usize] as u32;
                let mut end_pos = start_pos + 1;
                let mut j = i + 1;
                while j < tl.sends.len() && c.cinv[tl.sends[j] as usize] as u32 == end_pos {
                    end_pos += 1;
                    j += 1;
                }
                // the datagram cap: 105 records ((1400 - 30) / 13)
                // the spans carry RECORD indices — the byte conversion
                // happens once, in Span::Records::ptr_len at the iovec
                let mut k = start_pos;
                while k < end_pos {
                    let cnt = (end_pos - k).min(105) as u32;
                    view.spans.push(crate::udp::RecordSpan::new(k, k + cnt));
                    k += cnt;
                }
                i = j;
            }
        } else {
        // over UDP each STATE frame must fit in a datagram
        // (over UDP the packer splits STATE frames to fit datagrams)
        let (st, per) = if c.udp { (&mut view.unrel, STATE_MAX_RECORDS) } else { (&mut *out, STATE_MAX_RECORDS) };
        // THE RANGE COPIES: the sends' slots are in the grid's cell order
        // (the scan order), so their crecs positions form an increasing
        // span covering the whole AOI — copy the span WHOLESALE per
        // datagram (the not-due far players' records ride along: fresh,
        // valid, and inside the AOI) instead of ~180 scattered 13-byte
        // memcpys per viewer per tick.
        for chunk in tl.sends.chunks(per) {
            let a = begin(st, S_STATE);
            st.u32(tick).u16(chunk.len() as u16);
            // THE RANGE-MERGED COPIES: the sends' slots are in the grid's
            // cell order, so their crecs positions form increasing runs —
            // each contiguous run is ONE range copy; the gaps (the not-due
            // far players) break the runs, keeping the byte budget exact
            // (the over-share check fails the wholesale span).
            let mut i = 0;
            while i < chunk.len() {
                let start_pos = c.cinv[chunk[i] as usize] as usize;
                let mut end_pos = start_pos + 1;
                let mut j = i + 1;
                while j < chunk.len() && c.cinv[chunk[j] as usize] as usize == end_pos {
                    end_pos += 1;
                    j += 1;
                }
                // [[u8; 13]] is contiguous: the flat bytes are one cast away
                let flat: &[u8] = unsafe {
                    std::slice::from_raw_parts(
                        c.crecs.as_ptr().add(start_pos).cast(),
                        (end_pos - start_pos) * STATE_RECORD,
                    )
                };
                st.extend_from_slice(flat);
                i = j;
            }
            end(st, a);
        }
        }
        // Tidepool extension: bobbers of the players just sent
        tl.bobs.clear();
        for &q in &tl.sends {
            let b = c.bob[q as usize];
            if b != (0, 0) {
                tl.bobs.push((c.ids[q as usize], b));
            }
        }
        tl.bobs.extend(tl.bobs_extra.iter().copied());
        tl.bobs_extra.clear();
        let st = if c.udp { &mut view.unrel } else { &mut *out };
        for chunk in tl.bobs.chunks(BOBBERS_MAX) {
            let a = begin(st, S_BOBBERS);
            st.u32(tick).u16(chunk.len() as u16);
            for &(id, (bx, by)) in chunk {
                st.u32(id).i8(bx).i8(by);
            }
            end(st, a);
        }
    }
    // leaves: anything that left the cached set this tick (the survey's
    // untouched entries + the nearby's prunes), emitted from tl.gone
    let mut leaves_at = usize::MAX;
    let mut nleave = 0usize;
    for &(idx, id) in &tl.gone {
        if leaves_at == usize::MAX || nleave == if c.udp { LEAVE_UDP_IDS } else { LEAVE_MAX_IDS } {
            if leaves_at != usize::MAX {
                patch_count(out, leaves_at, nleave);
                end(out, leaves_at);
            }
            leaves_at = begin(out, S_LEAVE);
            out.u32(tick).u16(0);
            nleave = 0;
        }
        out.u32(id);
        nleave += 1;
    }
    if leaves_at != usize::MAX {
        patch_count(out, leaves_at, nleave);
        end(out, leaves_at);
    }
    for &q in &tl.chat_from {
        let q = q as usize;
        let a = begin(out, S_CHAT);
        out.u32(c.ids[q]).str(&c.chats[c.chat_idx[q] as usize]);
        end(out, a);
    }
    let te = if c.udp { &mut view.unrel } else { &mut *out };
    let a = begin(te, S_TICK_END);
    te.u32(tick).u32(c.move_seq[v]).f32(vx).f32(vy).u8(c.states[v]).u8(c.layers[v]);
    end(te, a);
    if survey {
        view.last_survey = tick;
        std::mem::swap(&mut view.vis, &mut view.vis_new);
        // the nearby branches push the fresh joins onto the vis directly;
        // the swap discards whatever they appended to vis_new — clean, since
        // the joins already landed in view.vis on their join tick
        view.vis_new.clear();
    }
}

/// LEAVE count sits after the u16 len, u8 op and u32 tick.
fn patch_count(out: &mut [u8], at: usize, n: usize) {
    out[at + 7..at + 9].copy_from_slice(&(n as u16).to_le_bytes());
}

fn stock_cell(x: f32, y: f32) -> usize {
    let cx = ((x as f64 / STOCK_CELL) as usize).min(STOCK_GRID - 1);
    let cy = ((y as f64 / STOCK_CELL) as usize).min(STOCK_GRID - 1);
    cy * STOCK_GRID + cx
}

fn dev_cheats() -> bool {
    static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ON.get_or_init(|| std::env::var("DEV_CHEATS").map(|v| v == "1").unwrap_or(false))
}

fn clean_name(name: &str, id: u32) -> String {
    let max = game().world.name_max_bytes;
    let n: String = name
        .trim()
        .chars()
        .filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '_' | '-' | '.'))
        .collect();
    let n = n.trim();
    if n.is_empty() || n.len() > max {
        format!("angler{id}")
    } else {
        n.to_string()
    }
}

fn now_nanos() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0)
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
    // the fanout's build/send sums (us, all fanout threads, per window)
    build_us: u64,
    send_us: u64,
}

/// The Instant -> the CLOCK_MONOTONIC timespec for the absolute sleep:
/// one (kernel ns, Instant) pair captured at the first call, the targets
/// offset from it. The two clocks share the epoch on Linux, so the skew
/// is microseconds — far under the tick period.
static CLOCK_BASE: std::sync::OnceLock<(u64, Instant)> = std::sync::OnceLock::new();

fn clock_base() -> (u64, Instant) {
    *CLOCK_BASE.get_or_init(|| {
        let mut ts = libc::timespec { tv_sec: 0, tv_nsec: 0 };
        unsafe { libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut ts) };
        (ts.tv_sec as u64 * 1_000_000_000 + ts.tv_nsec as u64, Instant::now())
    })
}

fn next_tick_timespec(at: Instant) -> libc::timespec {
    let (base_ns, base_inst) = clock_base();
    let delta = at.saturating_duration_since(base_inst).as_nanos() as u64;
    let target_ns = base_ns + delta;
    libc::timespec {
        tv_sec: (target_ns / 1_000_000_000) as libc::time_t,
        tv_nsec: (target_ns % 1_000_000_000) as libc::c_long,
    }
}

pub fn run(mut w: World, ios: Vec<Arc<IoHandle>>, stats: Arc<NetStats>) {
    let mut scratch = Vec::new();
    let start = Instant::now();
    let mut next = start;
    let mut prof = Prof::default();
    let mut last_report = Instant::now();
    loop {
        let t0 = Instant::now();
        w.drain(&ios, &mut scratch);
        w.sweep_pending();
        w.simulate();
        let t1 = Instant::now();
        w.encode_and_grid();
        let t2 = Instant::now();
        let (bytes, build_us, send_us) = w.fanout(&stats);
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
        prof.build_us += build_us;
        prof.send_us += send_us;
        // the percentile trackers: the tick + the fanout durations (the
        // lock-free records: the jitter profile per 5s window)
        let tick_us = (t3 - t0).as_micros() as f64;
        let fan_us = (t3 - t2).as_micros() as f64;
        w.last_tick_us = tick_us as u32;
        w.tick_tracker.record(tick_us);
        w.fan_tracker.record(fan_us);
        w.sim_tracker.record((t1 - t0).as_micros() as f64);
        w.grid_tracker.record((t2 - t1).as_micros() as f64);

        if last_report.elapsed() >= Duration::from_secs(5) {
            let n = prof.ticks.max(1) as u32;
            let secs = last_report.elapsed().as_secs_f64();
            eprintln!(
                "tick {} | online {} | avg sim {:.2}ms grid {:.2}ms fanout {:.2}ms | worst {:.2}ms | late {} | out {:.1} MB/s ({} B/player/s) | fan build/send {}us/{}us | tick p50/p99/p999 {}us/{}us/{}us | phases p50/p99 sim {}us/{}us grid {}us/{}us fan {}us/{}us | fan prep {}us flush {}us | live {}B allocs {} | conns +{} -{} slow-kicks {} udp-tx-drops {}",
                w.tick,
                w.online,
                (prof.sim / n).as_secs_f64() * 1e3,
                (prof.grid / n).as_secs_f64() * 1e3,
                (prof.fan / n).as_secs_f64() * 1e3,
                prof.worst.as_secs_f64() * 1e3,
                prof.late,
                prof.bytes as f64 / secs / 1e6,
                if w.online > 0 { (prof.bytes as f64 / secs / w.online as f64) as u64 } else { 0 },
                prof.build_us / prof.ticks.max(1),
                prof.send_us / prof.ticks.max(1),
                w.tick_tracker.p50().unwrap_or(0.0),
                w.tick_tracker.p99().unwrap_or(0.0),
                w.tick_tracker.p999().unwrap_or(0.0),
                w.sim_tracker.p50().unwrap_or(0.0),
                w.sim_tracker.p99().unwrap_or(0.0),
                w.grid_tracker.p50().unwrap_or(0.0),
                w.grid_tracker.p99().unwrap_or(0.0),
                w.fan_tracker.p50().unwrap_or(0.0),
                w.fan_tracker.p99().unwrap_or(0.0),
                w.fan_prep_us,
                w.fan_flush_us,
                crate::allocator::snapshot().live_bytes,
                crate::allocator::snapshot().total_allocs,
                stats.accepted.load(Ordering::Relaxed),
                stats.closed.load(Ordering::Relaxed),
                stats.slow_kicks.load(Ordering::Relaxed),
                stats.tx_drops.load(Ordering::Relaxed),
            );
            prof = Prof::default();
            last_report = Instant::now();
        }

        next += TICK;
        // the ABSOLUTE monotonic tick clock (the DOORBUSTER technique): the
        // sleep targets the tick's absolute CLOCK_MONOTONIC deadline, so the
        // scheduler's relative-sleep drift cannot accumulate into the phase.
        // Hopelessly-behind resets stay, preserving the catch-up semantics.
        let now = Instant::now();
        if next > now {
            let target = next_tick_timespec(next);
            let mut remain = libc::timespec { tv_sec: 0, tv_nsec: 0 };
            loop {
                let r = unsafe { libc::clock_nanosleep(libc::CLOCK_MONOTONIC, libc::TIMER_ABSTIME, &target, &mut remain) };
                if r == 0 || r == libc::EINTR {
                    if r == 0 {
                        break;
                    }
                    continue; // EINTR: finish the remaining sleep
                }
                break; // any other error: fall through, the tick is late
            }
        } else {
            prof.late += 1;
            if now - next > Duration::from_secs(1) {
                next = now; // hopelessly behind: stop trying to catch up
            }
        }
    }
}
