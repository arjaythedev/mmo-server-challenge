//! DOORBUSTER game world, simulation, and per-socket lock-free parallel fan-out.

use crate::core_spec::{
    core, near_checkout, step_terrain, unit_dir, HotspotPath, SplitMix64, TerrainMap, GRID_DIM, TICK_HZ,
};
use crate::grid::{
    cell_xy, FlatIdSet, SpatialGrid, CELL_CLASS, CLASS_FAR_EDGE, CLASS_FAR_INSIDE, CLASS_MIXED, CLASS_SAME, FL_FRESH,
};
use crate::pool::Pool;
use crate::proto::*;
use crate::udp::{self, chunk_broadcast, IoHandle, NetEv, NetStats, Session, UdpTxState, WorkerTx};
use std::cell::UnsafeCell;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

pub const TICK: Duration = Duration::from_millis(50);
const AOI: f32 = 150.0;
const AOI_KEEP: f32 = 150.25;
const NEAR: f32 = 50.0;
const NONE: u32 = u32::MAX;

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
}

pub struct View {
    /// Visible (slot, id) partitioned by `(id & 3)` for 5 Hz phase-partitioned LEAVE sweeps.
    vis: [Vec<(u32, u32)>; 4],
    known: FlatIdSet,
    rel_out: Vec<u8>,
    events: Vec<u8>,
    tx: UdpTxState,
}

impl Default for View {
    fn default() -> Self {
        View {
            vis: [Vec::new(), Vec::new(), Vec::new(), Vec::new()],
            known: FlatIdSet::default(),
            rel_out: Vec::with_capacity(256),
            events: Vec::with_capacity(256),
            tx: UdpTxState::default(),
        }
    }
}

impl View {
    fn clear(&mut self) {
        for v in &mut self.vis {
            v.clear();
        }
        self.known.clear();
        self.rel_out.clear();
        self.events.clear();
        self.tx.reset();
    }
}

/// Per-tile shared pre-framed `S_STATE` cache (Render-Engine Tile Instancing):
/// built ONCE for any 25x25 cell occupied by >= 2 viewers in a socket, then
/// instanced across viewers with zero `memcpy` via Linux `sendmmsg` `iovec`.
struct TileFarCache {
    cell: u32,
    shared_segs: Option<Arc<Vec<u8>>>,
    tail_raw: Vec<u8>,
    active_items: Vec<(u32, u32)>,
    stage_raw: Vec<u8>,
}

impl Default for TileFarCache {
    fn default() -> Self {
        TileFarCache {
            cell: u32::MAX,
            shared_segs: None,
            tail_raw: Vec::new(),
            active_items: Vec::new(),
            stage_raw: Vec::new(),
        }
    }
}

impl TileFarCache {
    fn reset(&mut self) {
        self.cell = u32::MAX;
        self.shared_segs = None;
        self.tail_raw.clear();
        self.active_items.clear();
    }

    /// Build shared pre-framed `1,379B` `S_STATE` segments for all `CLASS_FAR_INSIDE`
    /// `active_phase` records visible from cell `(vcx, vcy)`.
    fn build(&mut self, cell: u32, vcx: usize, vcy: usize, tick: u32, g: &SpatialGrid) {
        self.cell = cell;
        self.tail_raw.clear();
        self.active_items.clear();
        self.stage_raw.clear();

        let active_phase = (tick & 3) as usize;
        let y0 = vcy.saturating_sub(7);
        let y1 = (vcy + 7).min(GRID_DIM - 1);
        let x0 = vcx.saturating_sub(7);
        let x1 = (vcx + 7).min(GRID_DIM - 1);

        for gy in y0..=y1 {
            let dr = gy.abs_diff(vcy);
            let row_off = gy * GRID_DIM;
            g.for_each_occupied_in_row(gy, x0, x1, |gx| {
                let dc = gx.abs_diff(vcx);
                if CELL_CLASS[dc][dr] != CLASS_FAR_INSIDE {
                    return;
                }
                let meta = g.meta[row_off + gx];
                let (ps, pe) = meta.phase_range(active_phase);
                if ps < pe {
                    for k in ps..pe {
                        self.active_items.push((g.items[k], g.gid[k]));
                    }
                    self.stage_raw
                        .extend_from_slice(&g.recs_bytes[ps * STATE_RECORD..pe * STATE_RECORD]);
                }
            });
        }

        let seg_bytes = udp::TILE_SEG_RECS * STATE_RECORD;
        let full_segs = self.stage_raw.len() / seg_bytes;
        if full_segs > 0 {
            let mut framed = self
                .shared_segs
                .take()
                .and_then(|a| Arc::try_unwrap(a).ok())
                .unwrap_or_else(|| Vec::with_capacity(full_segs * udp::TILE_SEG_BYTES));
            framed.clear();
            for j in 0..full_segs {
                udp::frame_tile_segment(&mut framed, tick, &self.stage_raw[j * seg_bytes..(j + 1) * seg_bytes]);
            }
            self.shared_segs = Some(Arc::new(framed));
        } else {
            self.shared_segs = None;
        }
        let rem_off = full_segs * seg_bytes;
        if rem_off < self.stage_raw.len() {
            self.tail_raw.extend_from_slice(&self.stage_raw[rem_off..]);
        }
    }
}

#[derive(Default)]
struct WorkerScratch {
    /// Contiguous raw 13-byte STATE records assembled directly from `grid.recs_bytes` / `slot_recs`.
    raw_state: Vec<u8>,
    /// Spatially sorted `(cell_id, idx_in_slice)` viewer traversal order (L1/L2 cache locality).
    order: Vec<(u32, u32)>,
    tile: TileFarCache,
    tx: WorkerTx,
}

/// Sync wrapper for per-worker scratch owned by `World` (each worker `w` accesses only index `w`).
struct SyncCell<T>(UnsafeCell<T>);
unsafe impl<T: Send> Sync for SyncCell<T> {}

/// Raw slice pointer wrapper for strictly disjoint `(sock_idx, start..end)` chunk processing.
struct ViewListsPtr(*mut Vec<(usize, View)>);
unsafe impl Sync for ViewListsPtr {}
impl ViewListsPtr {
    #[inline]
    #[allow(clippy::mut_from_ref)]
    unsafe fn socket_slice(&self, sock_idx: usize) -> &mut [(usize, View)] {
        (&mut *self.0.add(sock_idx)).as_mut_slice()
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
    slot_recs: &'a [[u8; STATE_RECORD]],
    names: &'a [String],
    chats: &'a [String],
    chat_speakers: &'a [(usize, usize)],
    grid: &'a SpatialGrid,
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
    slot_recs: Vec<[u8; STATE_RECORD]>,
    names: Vec<String>,
    chat_idx: Vec<u32>,
    // Cold player state + per-socket views
    players: Vec<Option<Player>>,
    /// Per-UDP-socket contiguous list of `(slot, View)` for socket-coherent chunked fan-out.
    sock_views: Vec<Vec<(usize, View)>>,
    /// Maps `slot -> (sock_idx, index_in_sock_views)`
    view_loc: Vec<(usize, usize)>,
    free: Vec<usize>,
    next_id: u32,
    conn_slot: HashMap<u32, usize>,
    id_slot: HashMap<u32, usize>,
    pending: HashMap<u32, (Arc<Session>, u32)>,
    // Map, hotspot, spatial grid, custom thread pool
    map: TerrainMap,
    spawn_cells: Vec<u32>,
    grid: SpatialGrid,
    hotspot: HotspotPath,
    hotspot_k: u64,
    chats: Vec<String>,
    chat_speakers: Vec<(usize, usize)>,
    bcast: Vec<u8>,
    pool: Pool,
    worker_scratch: Vec<SyncCell<WorkerScratch>>,
    pub online: usize,
}

impl World {
    pub fn new(seed: u64, map: TerrainMap, nports: usize, workers: usize, pin: bool) -> Self {
        let hotspot = HotspotPath::new(seed, &map);
        let spawn_cells = map.layer0_cells();
        assert!(!spawn_cells.is_empty(), "terrain map has no layer 0 spawn cells");
        let rng = SplitMix64(seed ^ 0xD00B_057E_DEAD_BEEF ^ now_nanos());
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
            slot_recs: Vec::with_capacity(4096),
            names: Vec::with_capacity(4096),
            chat_idx: Vec::with_capacity(4096),
            players: Vec::with_capacity(4096),
            sock_views: (0..nports.max(1)).map(|_| Vec::with_capacity(512)).collect(),
            view_loc: Vec::with_capacity(4096),
            free: Vec::new(),
            next_id: 1,
            conn_slot: HashMap::with_capacity(4096),
            id_slot: HashMap::with_capacity(4096),
            pending: HashMap::with_capacity(512),
            map,
            spawn_cells,
            grid: SpatialGrid::new(),
            hotspot,
            hotspot_k: 0,
            chats: Vec::new(),
            chat_speakers: Vec::new(),
            bcast: Vec::new(),
            pool,
            worker_scratch,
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
                (p.unlocked_layers & !1) != 0,
                self.layers[slot],
            );
        }
    }

    fn spawn_point(&mut self) -> (f32, f32) {
        // Uniform O(1) spread across all open Layer 0 cells across the entire 10,000x10,000 warehouse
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
            self.slot_recs.push([0u8; STATE_RECORD]);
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
            CMsg::Sync => self.send_profile(slot),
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
        p.cart_tier = tier_for_unbanked(p.unbanked);
        let total = p.use_total;
        self.refresh_flags(slot);

        let ev = self.events_mut(slot);
        let a = begin(ev, S_RESULT);
        ev.u32(seq).u16(outcome as u16).u64(total);
        end(ev, a);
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
            &mut self.slot_recs,
        );
    }

    /// Exclusive whole-socket atomic work-stealing fan-out on custom spin-then-park `Pool`.
    /// Each UDP socket is driven by strictly one worker per tick -> zero kernel `sk_lock` contention!
    pub fn fanout(&mut self, stats: &NetStats) -> u64 {
        let bcast = std::mem::take(&mut self.bcast);
        let bchunks = chunk_broadcast(&bcast);
        let nsocks = self.sock_views.len();
        if nsocks == 0 || self.online == 0 {
            return 0;
        }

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
            slot_recs: &self.slot_recs,
            names: &self.names,
            chats: &self.chats,
            chat_speakers: &self.chat_speakers,
            grid: &self.grid,
            players: &self.players,
            bchunks: &bchunks,
        };

        let views_ptr = ViewListsPtr(self.sock_views.as_mut_ptr());
        let worker_scratch = &self.worker_scratch;
        let next_sock = AtomicUsize::new(0);
        let total_bytes = AtomicU64::new(0);

        self.pool.run(&|worker_idx| {
            // SAFETY: each worker exclusively accesses its own `worker_scratch[worker_idx]`,
            // and `next_sock.fetch_add(1)` hands out strictly disjoint sockets `0..nsocks`.
            let ws = unsafe { &mut *worker_scratch[worker_idx].0.get() };
            let mut local_bytes = 0u64;
            loop {
                let sock_idx = next_sock.fetch_add(1, Ordering::Relaxed);
                if sock_idx >= nsocks {
                    break;
                }
                let slice = unsafe { views_ptr.socket_slice(sock_idx) };
                if slice.is_empty() {
                    continue;
                }
                ws.tx.set_sock(sock_idx, stats);
                ws.tile.reset();

                // Weapon #2 (Spatial Viewer Ordering): sort this socket's viewers by 25x25 cell
                // so viewers standing in cell A (then A+1) run back-to-back with warm L1/L2 grid rows!
                ws.order.clear();
                for (idx, &(slot, _)) in slice.iter().enumerate() {
                    ws.order.push((ctx.grid.slot_cell[slot], idx as u32));
                }
                ws.order.sort_unstable_by_key(|&(cell, _)| cell);

                let n_ord = ws.order.len();
                let mut oi = 0usize;
                while oi < n_ord {
                    let (cell, idx_u32) = ws.order[oi];
                    let has_cell_peer = (oi + 1 < n_ord && ws.order[oi + 1].0 == cell)
                        || (oi > 0 && ws.order[oi - 1].0 == cell);
                    let (slot, view) = &mut slice[idx_u32 as usize];
                    let v = *slot;
                    let p = ctx.players[v].as_ref().unwrap();
                    if p.session.kill.load(Ordering::Relaxed) {
                        view.events.clear();
                        view.rel_out.clear();
                        oi += 1;
                        continue;
                    }
                    let full_scan =
                        (ctx.tick.wrapping_add(v as u32) & 3) == 0 || ctx.tick.wrapping_sub(ctx.join_tick[v]) < 4;
                    // On Linux, `sendmmsg` + `UDP_SEGMENT` GSO reads `TileFarCache` directly via
                    // scatter-gather `iovec` with zero `memcpy`. Reuse the `Arc` buffer cleanly by
                    // flushing any prior tile's batch before rebuilding for a new cell.
                    let tile_opt = if cfg!(target_os = "linux") && full_scan && has_cell_peer {
                        if ws.tile.cell != cell {
                            if ws.tile.shared_segs.is_some() {
                                ws.tx.flush(stats);
                            }
                            let vcx = (cell as usize) % GRID_DIM;
                            let vcy = (cell as usize) / GRID_DIM;
                            ws.tile.build(cell, vcx, vcy, ctx.tick, ctx.grid);
                        }
                        Some(&ws.tile)
                    } else {
                        None
                    };
                    build_view(v, view, &ctx, tile_opt, &mut ws.raw_state);
                    let shared_segs = tile_opt.and_then(|t| t.shared_segs.as_ref());
                    local_bytes += udp::send_tick(
                        &p.session,
                        &mut view.tx,
                        &mut ws.tx,
                        &view.events,
                        ctx.bchunks,
                        &view.rel_out,
                        shared_segs,
                        &ws.raw_state,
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
                    oi += 1;
                }
                ws.tx.flush(stats);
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

/// Branchless 8-wide SIMD frustum culling (Weapon #3): evaluates 8 `(dx*dx + dy*dy <= r2)`
/// comparisons into an 8-bit bitmask. With `-C target-cpu=native`, LLVM lowers this to
/// ARM NEON vector compares on Apple Silicon and AVX2/AVX-512 on AWS Ice Lake (`c6in.2xlarge`).
#[inline(always)]
fn cull_8_le(px: &[f32; 8], py: &[f32; 8], vx: f32, vy: f32, r2: f32) -> u8 {
    let mut mask = 0u8;
    for j in 0..8 {
        let dx = px[j] - vx;
        let dy = py[j] - vy;
        let hit = (dx * dx + dy * dy <= r2) as u8;
        mask |= hit << j;
    }
    mask
}

/// Hybrid 4-tick staggered view builder + Render-Engine Tile Instancing + Branchless SIMD Culling:
/// - 1 of 4 ticks (`full_scan`): L1 row-bitmask + `CELL_CLASS` scan. When `tile` is provided
///   (>= 2 viewers in the same 25x25 cell), reuses pre-framed `1,379B` `S_STATE` segments
///   for `CLASS_FAR_INSIDE` active-phase records (zero `memcpy` via Linux `iovec`!) and uses
///   branchless 8-wide SIMD culling on the 50/50 `CLASS_FAR_EDGE` boundary.
/// - 3 of 4 ticks (fast path): scans ONLY the 5x5 near ring with 8-wide SIMD culling and
///   walks ONLY `view.vis[active_phase]` (1/4 of known neighbors) with zero hash lookups!
fn build_view(v: usize, view: &mut View, c: &FanCtx, tile: Option<&TileFarCache>, raw_state: &mut Vec<u8>) {
    raw_state.clear();

    let (vx, vy) = (c.xs[v], c.ys[v]);
    let tick = c.tick;
    let active_phase = (tick & 3) as usize;
    let (vcx, vcy) = cell_xy(vx, vy);
    let g = c.grid;
    let old_vis_len = view.vis[active_phase].len();
    let rel_out = &mut view.rel_out;
    let full_scan = (tick.wrapping_add(v as u32) & 3) == 0 || tick.wrapping_sub(c.join_tick[v]) < 4;

    if full_scan {
        // Weapon #1: if this cell's `CLASS_FAR_INSIDE` active-phase records were pre-framed into
        // `TileFarCache`, check `known` once on its flat item list and append only its `<105`-rec tail
        // (`tile.shared_segs` goes straight to `send_tick` with zero `memcpy`!).
        if let Some(t) = tile {
            for &(q_u32, id) in &t.active_items {
                if view.known.insert(id) {
                    view.vis[active_phase].push((q_u32, id));
                    emit_info(rel_out, id, &c.names[q_u32 as usize]);
                }
            }
            if !t.tail_raw.is_empty() {
                raw_state.extend_from_slice(&t.tail_raw);
            }
        }
        let has_tile = tile.is_some();

        let y0 = vcy.saturating_sub(7);
        let y1 = (vcy + 7).min(GRID_DIM - 1);
        let x0 = vcx.saturating_sub(7);
        let x1 = (vcx + 7).min(GRID_DIM - 1);

        for gy in y0..=y1 {
            let dr = gy.abs_diff(vcy);
            let row_off = gy * GRID_DIM;
            g.for_each_occupied_in_row(gy, x0, x1, |gx| {
                let dc = gx.abs_diff(vcx);
                let cls = CELL_CLASS[dc][dr];
                if cls == 0 {
                    return;
                }
                let meta = g.meta[row_off + gx];
                match cls {
                    CLASS_SAME => {
                        let start = meta.p[0] as usize;
                        let end = meta.p[4] as usize;
                        let mut self_k = end;
                        for k in start..end {
                            let q = g.items[k] as usize;
                            if q == v {
                                self_k = k;
                                continue;
                            }
                            let id = g.gid[k];
                            if view.known.insert(id) {
                                view.vis[(id & 3) as usize].push((q as u32, id));
                                emit_info(rel_out, id, &c.names[q]);
                            }
                        }
                        if self_k < end {
                            if self_k > start {
                                raw_state.extend_from_slice(&g.recs_bytes[start * STATE_RECORD..self_k * STATE_RECORD]);
                            }
                            if self_k + 1 < end {
                                raw_state.extend_from_slice(&g.recs_bytes[(self_k + 1) * STATE_RECORD..end * STATE_RECORD]);
                            }
                        } else {
                            raw_state.extend_from_slice(&g.recs_bytes[start * STATE_RECORD..end * STATE_RECORD]);
                        }
                    }
                    CLASS_MIXED => {
                        // Active phase: guaranteed <= 111.8u <= 150u -> ZERO distance math, bulk memcpy!
                        let (ps, pe) = meta.phase_range(active_phase);
                        if ps < pe {
                            for k in ps..pe {
                                let id = g.gid[k];
                                if view.known.insert(id) {
                                    let q = g.items[k] as usize;
                                    view.vis[active_phase].push((q as u32, id));
                                    emit_info(rel_out, id, &c.names[q]);
                                }
                            }
                            raw_state.extend_from_slice(&g.recs_bytes[ps * STATE_RECORD..pe * STATE_RECORD]);
                        }
                        // Off-phase: emit if near (<= 50u) OR brand-new far entry inside <= 111.8u!
                        for ph in 0..4 {
                            if ph == active_phase {
                                continue;
                            }
                            let (s, e) = meta.phase_range(ph);
                            for k in s..e {
                                let id = g.gid[k];
                                let is_new = view.known.insert(id);
                                if is_new {
                                    let q = g.items[k] as usize;
                                    view.vis[ph].push((q as u32, id));
                                    emit_info(rel_out, id, &c.names[q]);
                                    let off = k * STATE_RECORD;
                                    raw_state.extend_from_slice(&g.recs_bytes[off..off + STATE_RECORD]);
                                } else {
                                    let dx = g.px[k] - vx;
                                    let dy = g.py[k] - vy;
                                    if dx * dx + dy * dy <= NEAR * NEAR {
                                        let off = k * STATE_RECORD;
                                        raw_state.extend_from_slice(&g.recs_bytes[off..off + STATE_RECORD]);
                                    }
                                }
                            }
                        }
                    }
                    CLASS_FAR_INSIDE => {
                        // Guaranteed > 50u AND <= 150u: skip active phase if already served by TileFarCache!
                        if !has_tile {
                            let (ps, pe) = meta.phase_range(active_phase);
                            if ps < pe {
                                for k in ps..pe {
                                    let id = g.gid[k];
                                    if view.known.insert(id) {
                                        let q = g.items[k] as usize;
                                        view.vis[active_phase].push((q as u32, id));
                                        emit_info(rel_out, id, &c.names[q]);
                                    }
                                }
                                raw_state.extend_from_slice(&g.recs_bytes[ps * STATE_RECORD..pe * STATE_RECORD]);
                            }
                        }
                        // Discover off-phase far newcomers (emit once on entry, then 5 Hz on their phase)
                        for ph in 0..4 {
                            if ph == active_phase {
                                continue;
                            }
                            let (s, e) = meta.phase_range(ph);
                            for k in s..e {
                                let id = g.gid[k];
                                if view.known.insert(id) {
                                    let q = g.items[k] as usize;
                                    view.vis[ph].push((q as u32, id));
                                    emit_info(rel_out, id, &c.names[q]);
                                    let off = k * STATE_RECORD;
                                    raw_state.extend_from_slice(&g.recs_bytes[off..off + STATE_RECORD]);
                                }
                            }
                        }
                    }
                    CLASS_FAR_EDGE => {
                        // Weapon #3: branchless 8-wide SIMD culling on the 50/50 boundary!
                        let aoi2 = AOI * AOI;
                        let keep2 = AOI_KEEP * AOI_KEEP;
                        let (ps, pe) = meta.phase_range(active_phase);
                        let mut k = ps;
                        while k + 8 <= pe {
                            let px8: &[f32; 8] = g.px[k..k + 8].try_into().unwrap();
                            let py8: &[f32; 8] = g.py[k..k + 8].try_into().unwrap();
                            let mut mask = cull_8_le(px8, py8, vx, vy, keep2);
                            while mask != 0 {
                                let j = mask.trailing_zeros() as usize;
                                mask &= mask - 1;
                                let idx = k + j;
                                let dx = g.px[idx] - vx;
                                let dy = g.py[idx] - vy;
                                let id = g.gid[idx];
                                if dx * dx + dy * dy <= aoi2 {
                                    if view.known.insert(id) {
                                        let q = g.items[idx] as usize;
                                        view.vis[active_phase].push((q as u32, id));
                                        emit_info(rel_out, id, &c.names[q]);
                                    }
                                    let off = idx * STATE_RECORD;
                                    raw_state.extend_from_slice(&g.recs_bytes[off..off + STATE_RECORD]);
                                } else if view.known.contains(id) {
                                    let off = idx * STATE_RECORD;
                                    raw_state.extend_from_slice(&g.recs_bytes[off..off + STATE_RECORD]);
                                }
                            }
                            k += 8;
                        }
                        while k < pe {
                            let dx = g.px[k] - vx;
                            let dy = g.py[k] - vy;
                            let d2 = dx * dx + dy * dy;
                            if d2 <= keep2 {
                                let id = g.gid[k];
                                if d2 <= aoi2 {
                                    if view.known.insert(id) {
                                        let q = g.items[k] as usize;
                                        view.vis[active_phase].push((q as u32, id));
                                        emit_info(rel_out, id, &c.names[q]);
                                    }
                                    let off = k * STATE_RECORD;
                                    raw_state.extend_from_slice(&g.recs_bytes[off..off + STATE_RECORD]);
                                } else if view.known.contains(id) {
                                    let off = k * STATE_RECORD;
                                    raw_state.extend_from_slice(&g.recs_bytes[off..off + STATE_RECORD]);
                                }
                            }
                            k += 1;
                        }
                        for ph in 0..4 {
                            if ph == active_phase {
                                continue;
                            }
                            let (s, e) = meta.phase_range(ph);
                            let mut k = s;
                            while k + 8 <= e {
                                let px8: &[f32; 8] = g.px[k..k + 8].try_into().unwrap();
                                let py8: &[f32; 8] = g.py[k..k + 8].try_into().unwrap();
                                let mut mask = cull_8_le(px8, py8, vx, vy, aoi2);
                                while mask != 0 {
                                    let j = mask.trailing_zeros() as usize;
                                    mask &= mask - 1;
                                    let idx = k + j;
                                    let id = g.gid[idx];
                                    if view.known.insert(id) {
                                        let q = g.items[idx] as usize;
                                        view.vis[ph].push((q as u32, id));
                                        emit_info(rel_out, id, &c.names[q]);
                                        let off = idx * STATE_RECORD;
                                        raw_state.extend_from_slice(&g.recs_bytes[off..off + STATE_RECORD]);
                                    }
                                }
                                k += 8;
                            }
                            while k < e {
                                let dx = g.px[k] - vx;
                                let dy = g.py[k] - vy;
                                if dx * dx + dy * dy <= aoi2 {
                                    let id = g.gid[k];
                                    if view.known.insert(id) {
                                        let q = g.items[k] as usize;
                                        view.vis[ph].push((q as u32, id));
                                        emit_info(rel_out, id, &c.names[q]);
                                        let off = k * STATE_RECORD;
                                        raw_state.extend_from_slice(&g.recs_bytes[off..off + STATE_RECORD]);
                                    }
                                }
                                k += 1;
                            }
                        }
                    }
                    _ => {}
                }
            });
        }

        // Sweep `view.vis[active_phase]` for LEAVE (5 Hz cadence)
        let mut leaves_at = usize::MAX;
        let mut nleave = 0usize;
        let vis_p = &mut view.vis[active_phase];
        let mut i = 0;
        let mut limit = old_vis_len;
        while i < limit {
            let (slot_u32, id) = vis_p[i];
            let s = slot_u32 as usize;
            let keep = c.alive[s] && c.ids[s] == id && {
                let dx = c.xs[s] - vx;
                let dy = c.ys[s] - vy;
                dx * dx + dy * dy <= AOI_KEEP * AOI_KEEP
            };
            if keep {
                i += 1;
            } else {
                view.known.remove(id);
                if leaves_at == usize::MAX || nleave == LEAVE_UDP_IDS {
                    if leaves_at != usize::MAX {
                        patch_leave_count(rel_out, leaves_at, nleave);
                        end(rel_out, leaves_at);
                    }
                    leaves_at = begin(rel_out, S_LEAVE);
                    rel_out.u32(tick).u16(0);
                    nleave = 0;
                }
                rel_out.u32(id);
                nleave += 1;
                limit -= 1;
                vis_p.swap(i, limit);
                let last = vis_p.len() - 1;
                vis_p.swap(limit, last);
                vis_p.pop();
            }
        }
        if leaves_at != usize::MAX {
            patch_leave_count(rel_out, leaves_at, nleave);
            end(rel_out, leaves_at);
        }
    } else {
        // FAST PATH (3 of 4 ticks):
        // 1. Scan ONLY the 5x5 near ring (<= 25 cells) using branchless 8-wide SIMD culling!
        let near2 = NEAR * NEAR;
        let y0 = vcy.saturating_sub(2);
        let y1 = (vcy + 2).min(GRID_DIM - 1);
        let x0 = vcx.saturating_sub(2);
        let x1 = (vcx + 2).min(GRID_DIM - 1);
        for gy in y0..=y1 {
            let row_off = gy * GRID_DIM;
            g.for_each_occupied_in_row(gy, x0, x1, |gx| {
                let meta = g.meta[row_off + gx];
                let start = meta.p[0] as usize;
                let end = meta.p[4] as usize;
                if gx == vcx && gy == vcy {
                    let mut self_k = end;
                    let has_fresh = meta.special & FL_FRESH != 0;
                    for k in start..end {
                        let q = g.items[k] as usize;
                        if q == v {
                            self_k = k;
                            continue;
                        }
                        if has_fresh && g.fl[k] & FL_FRESH != 0 {
                            let id = g.gid[k];
                            if view.known.insert(id) {
                                view.vis[(id & 3) as usize].push((q as u32, id));
                                emit_info(rel_out, id, &c.names[q]);
                            }
                        }
                    }
                    if self_k < end {
                        if self_k > start {
                            raw_state.extend_from_slice(&g.recs_bytes[start * STATE_RECORD..self_k * STATE_RECORD]);
                        }
                        if self_k + 1 < end {
                            raw_state.extend_from_slice(&g.recs_bytes[(self_k + 1) * STATE_RECORD..end * STATE_RECORD]);
                        }
                    } else {
                        raw_state.extend_from_slice(&g.recs_bytes[start * STATE_RECORD..end * STATE_RECORD]);
                    }
                } else {
                    let has_fresh = meta.special & FL_FRESH != 0;
                    let mut k = start;
                    while k + 8 <= end {
                        let px8: &[f32; 8] = g.px[k..k + 8].try_into().unwrap();
                        let py8: &[f32; 8] = g.py[k..k + 8].try_into().unwrap();
                        let mut mask = cull_8_le(px8, py8, vx, vy, near2);
                        while mask != 0 {
                            let j = mask.trailing_zeros() as usize;
                            mask &= mask - 1;
                            let idx = k + j;
                            if has_fresh && g.fl[idx] & FL_FRESH != 0 {
                                let id = g.gid[idx];
                                if view.known.insert(id) {
                                    let q = g.items[idx] as usize;
                                    view.vis[(id & 3) as usize].push((q as u32, id));
                                    emit_info(rel_out, id, &c.names[q]);
                                }
                            }
                            let off = idx * STATE_RECORD;
                            raw_state.extend_from_slice(&g.recs_bytes[off..off + STATE_RECORD]);
                        }
                        k += 8;
                    }
                    while k < end {
                        let dx = g.px[k] - vx;
                        let dy = g.py[k] - vy;
                        if dx * dx + dy * dy <= near2 {
                            if has_fresh && g.fl[k] & FL_FRESH != 0 {
                                let id = g.gid[k];
                                if view.known.insert(id) {
                                    let q = g.items[k] as usize;
                                    view.vis[(id & 3) as usize].push((q as u32, id));
                                    emit_info(rel_out, id, &c.names[q]);
                                }
                            }
                            let off = k * STATE_RECORD;
                            raw_state.extend_from_slice(&g.recs_bytes[off..off + STATE_RECORD]);
                        }
                        k += 1;
                    }
                }
            });
        }

        // 2. Walk ONLY `view.vis[active_phase]` (1/4 of known neighbors):
        //    emit pre-encoded `slot_recs[s]` if in (50u..=AOI_KEEP], or emit LEAVE if gone/out!
        //    Zero hash table lookups unless removing a leaving player!
        let mut leaves_at = usize::MAX;
        let mut nleave = 0usize;
        let vis_p = &mut view.vis[active_phase];
        let mut i = 0;
        let mut limit = old_vis_len;
        while i < limit {
            let (slot_u32, id) = vis_p[i];
            let s = slot_u32 as usize;
            if c.alive[s] && c.ids[s] == id {
                let dx = c.xs[s] - vx;
                let dy = c.ys[s] - vy;
                let d2 = dx * dx + dy * dy;
                if d2 <= AOI_KEEP * AOI_KEEP {
                    if d2 > NEAR * NEAR {
                        raw_state.extend_from_slice(&c.slot_recs[s]);
                    }
                    i += 1;
                    continue;
                }
            }
            view.known.remove(id);
            if leaves_at == usize::MAX || nleave == LEAVE_UDP_IDS {
                if leaves_at != usize::MAX {
                    patch_leave_count(rel_out, leaves_at, nleave);
                    end(rel_out, leaves_at);
                }
                leaves_at = begin(rel_out, S_LEAVE);
                rel_out.u32(tick).u16(0);
                nleave = 0;
            }
            rel_out.u32(id);
            nleave += 1;
            limit -= 1;
            vis_p.swap(i, limit);
            let last = vis_p.len() - 1;
            vis_p.swap(limit, last);
            vis_p.pop();
        }
        if leaves_at != usize::MAX {
            patch_leave_count(rel_out, leaves_at, nleave);
            end(rel_out, leaves_at);
        }
    }

    // O(speakers) local proximity chat delivery (zero overhead when nobody chatted this tick!)
    if !c.chat_speakers.is_empty() {
        for &(sp, ci) in c.chat_speakers {
            if sp == v || {
                let dx = c.xs[sp] - vx;
                let dy = c.ys[sp] - vy;
                dx * dx + dy * dy <= AOI * AOI
            } {
                let a = begin(rel_out, S_CHAT);
                rel_out.u32(c.ids[sp]).str(&c.chats[ci]);
                end(rel_out, a);
            }
        }
    }
}

#[inline]
fn emit_info(out: &mut Vec<u8>, id: u32, name: &str) {
    let a = begin(out, S_INFO);
    out.u32(id).str(name);
    end(out, a);
}

#[inline]
fn patch_leave_count(out: &mut [u8], at: usize, n: usize) {
    out[at + 7..at + 9].copy_from_slice(&(n as u16).to_le_bytes());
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
            if now - next > Duration::from_secs(1) {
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

    #[test]
    fn visibility_invariants_exact_across_4_ticks() {
        let map = TerrainMap::open();
        let mut w = World::new(42, map, 4, 1, false);
        // Spawn 200 players in a dense cluster around (5000, 5000) spanning 0..200u
        let mut rng = SplitMix64(999);
        for i in 0..200u32 {
            w.add_player(i + 1, dummy_session(i + 1, (i as usize) % 4), &format!("p{i}"));
            let slot = *w.conn_slot.get(&(i + 1)).unwrap();
            w.xs[slot] = 5000.0 + (rng.f64() as f32 - 0.5) * 360.0;
            w.ys[slot] = 5000.0 + (rng.f64() as f32 - 0.5) * 360.0;
        }

        let mut seen_masks: HashMap<(u32, u32), u8> = HashMap::new();
        let mut raw_state = Vec::new();
        for t in 0..4u32 {
            w.tick = t;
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
                slot_recs: &w.slot_recs,
                names: &w.names,
                chats: &w.chats,
                chat_speakers: &w.chat_speakers,
                grid: &w.grid,
                players: &w.players,
                bchunks: &bchunks,
            };
            for list in &mut w.sock_views {
                for (slot, view) in list.iter_mut() {
                    let v = *slot;
                    build_view(v, view, &ctx, None, &mut raw_state);
                    let vid = ctx.ids[v];
                    let (vx, vy) = (ctx.xs[v], ctx.ys[v]);
                    // Verify no self, no duplicates, no over-sharing > 155u
                    let mut got_this_tick = std::collections::HashSet::new();
                    for rec in raw_state.chunks_exact(STATE_RECORD) {
                        let tid = u32::from_le_bytes(rec[0..4].try_into().unwrap());
                        let tx = f32::from_le_bytes(rec[4..8].try_into().unwrap());
                        let ty = f32::from_le_bytes(rec[8..12].try_into().unwrap());
                        assert_ne!(tid, vid, "viewer saw self");
                        assert!(got_this_tick.insert(tid), "duplicate STATE record for {tid}");
                        let d = ((tx - vx).powi(2) + (ty - vy).powi(2)).sqrt();
                        assert!(d <= 155.001, "over-shared player at d={d}");
                        *seen_masks.entry((vid, tid)).or_insert(0) |= 1 << t;
                    }
                    view.rel_out.clear();
                }
            }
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
        let mut w = World::new(42, map, 2, 1, false);
        w.add_player(1, dummy_session(1, 0), "Victim");
        w.add_player(2, dummy_session(2, 1), "Thief");
        w.add_player(3, dummy_session(3, 0), "Cop");
        let s1 = *w.conn_slot.get(&1).unwrap();
        let s2 = *w.conn_slot.get(&2).unwrap();
        let s3 = *w.conn_slot.get(&3).unwrap();
        // Put all 3 at Checkout Plaza (1250, 1250)
        for s in [s1, s2, s3] {
            w.xs[s] = 1250.0;
            w.ys[s] = 1250.0;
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
        // Cop buys Badge 1 ($50) -> unlocks Layer 1!
        w.on_buy_badge(s3, 1);
        assert_ne!(w.players[s3].as_ref().unwrap().unlocked_layers & 2, 0);
        assert_ne!(w.flags[s3] & FLAG_VIP, 0);
    }

    #[test]
    fn join_on_hotspot_boundary_gets_single_new_period_hotspot() {
        let map = generate_warehouse_map();
        let mut expected = HotspotPath::new(42, &map);
        expected.seek(1, &map);

        let mut w = World::new(42, map, 2, 1, false);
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
        let mut w = World::new(42, map, 2, 1, false);
        w.add_player(1, dummy_session(1, 0), "SocksHoarder");
        w.add_player(2, dummy_session(2, 1), "Pickpocket");
        let s1 = *w.conn_slot.get(&1).unwrap();
        let s2 = *w.conn_slot.get(&2).unwrap();
        w.xs[s1] = 1250.0;
        w.ys[s1] = 1250.0;
        w.xs[s2] = 1255.0;
        w.ys[s2] = 1250.0;
        // Simulate hoarding $100 unbanked -> cart_tier must be 3 (Epic) BEFORE snatch
        {
            let p1 = w.players[s1].as_mut().unwrap();
            p1.unbanked = 100;
            p1.cart_tier = tier_for_unbanked(p1.unbanked);
        }
        w.refresh_flags(s1);
        assert_eq!(w.flags[s1] & 7, 3);
        // Snatching 50% drops victim to $50 -> tier drops to 2 (never increases!)
        w.on_snatch(s2, w.ids[s1]);
        assert_eq!(w.flags[s1] & 7, 2);
        // Thief has $0 unbanked + $50 stolen -> contraband bit set, snatchable cart_tier stays 0!
        assert_eq!(w.flags[s2] & 7, 0);
        assert_ne!(w.flags[s2] & FLAG_CONTRABAND, 0);
    }

    #[test]
    fn moving_and_churning_visibility_info_before_state_and_leave_timing() {
        let map = TerrainMap::open();
        let mut w = World::new(42, map, 4, 1, false);
        let mut rng = SplitMix64(7777);
        let mut next_conn = 1u32;

        for _ in 0..80 {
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

        for t in 0..32u32 {
            w.tick = t;
            // Churn: disconnect 2 players and add 2 new players every 4 ticks
            if t > 0 && t % 4 == 0 {
                let victims: Vec<usize> = w.conn_slot.values().copied().take(2).collect();
                for s in victims {
                    w.remove_player(s);
                }
                for _ in 0..2 {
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
            // Flip flags on a few players each tick to exercise FL_CHANGED paths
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
                slot_recs: &w.slot_recs,
                names: &w.names,
                chats: &w.chats,
                chat_speakers: &w.chat_speakers,
                grid: &w.grid,
                players: &w.players,
                bchunks: &bchunks,
            };
            let mut raw_state = Vec::new();
            for list in &mut w.sock_views {
                for (slot, view) in list.iter_mut() {
                    let v = *slot;
                    build_view(v, view, &ctx, None, &mut raw_state);
                    let vid = ctx.ids[v];
                    let known = client_known.entry(vid).or_default();

                    // Process reliable S_INFO and S_LEAVE first (exact wire order before STATE!)
                    for_each_frame(&view.rel_out, |op, p| {
                        let mut r = Rd::new(p);
                        if op == S_INFO {
                            let id = r.u32().unwrap();
                            let _ = r.str().unwrap();
                            known.insert(id);
                        } else if op == S_LEAVE {
                            let _tick = r.u32().unwrap();
                            let n = u16::from_le_bytes([r.u8().unwrap(), r.u8().unwrap()]);
                            for _ in 0..n {
                                let id = r.u32().unwrap();
                                assert!(known.remove(&id), "S_LEAVE for unknown id {id}");
                            }
                        }
                        true
                    })
                    .unwrap();

                    let (vx, vy) = (ctx.xs[v], ctx.ys[v]);
                    let mut this_tick = std::collections::HashSet::new();
                    for rec in raw_state.chunks_exact(STATE_RECORD) {
                        let tid = u32::from_le_bytes(rec[0..4].try_into().unwrap());
                        let tx = f32::from_le_bytes(rec[4..8].try_into().unwrap());
                        let ty = f32::from_le_bytes(rec[8..12].try_into().unwrap());
                        assert_ne!(tid, vid, "viewer saw self");
                        assert!(this_tick.insert(tid), "duplicate STATE for {tid} on tick {t}");
                        assert!(known.contains(&tid), "STATE for {tid} before S_INFO on tick {t}!");
                        let d = ((tx - vx).powi(2) + (ty - vy).powi(2)).sqrt();
                        assert!(d <= 155.001, "over-shared {tid} at d={d}");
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
        }
    }

    #[test]
    fn tile_shared_instancing_matches_direct_path() {
        let map = TerrainMap::open();
        let mut w = World::new(42, map, 2, 1, false);
        // Place 2 viewers in cell (200, 200) -> (5012, 5012) and 500 targets in CLASS_FAR_INSIDE cells
        // (cell (203, 200) = dc=3, dr=0 -> min_d=50u, max_d=100u; wait dc=4, dr=0 -> min_d=75u, max_d=125u -> FAR_INSIDE!)
        w.add_player(1, dummy_session(1, 0), "v0");
        w.add_player(2, dummy_session(2, 0), "v1");
        let s0 = *w.conn_slot.get(&1).unwrap();
        let s1 = *w.conn_slot.get(&2).unwrap();
        w.xs[s0] = 5010.0;
        w.ys[s0] = 5010.0;
        w.xs[s1] = 5015.0;
        w.ys[s1] = 5015.0;
        for i in 0..500u32 {
            let cid = i + 10;
            w.add_player(cid, dummy_session(cid, 1), &format!("t{i}"));
            let s = *w.conn_slot.get(&cid).unwrap();
            // Spread across FAR_INSIDE cell (204, 200) -> x in [5100, 5125), y in [5000, 5025)
            w.xs[s] = 5105.0 + (i % 15) as f32;
            w.ys[s] = 5005.0 + ((i / 15) % 15) as f32;
        }
        w.tick = 0;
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
            slot_recs: &w.slot_recs,
            names: &w.names,
            chats: &w.chats,
            chat_speakers: &w.chat_speakers,
            grid: &w.grid,
            players: &w.players,
            bchunks: &bchunks,
        };

        let mut tile = TileFarCache::default();
        let cell = w.grid.slot_cell[s0];
        tile.build(cell, (cell as usize) % GRID_DIM, (cell as usize) / GRID_DIM, 0, &w.grid);
        assert!(tile.shared_segs.is_some(), "500 far-inside targets (125 active phase) must build >= 1 pre-framed 1379B tile segment");

        let mut v_direct = View::default();
        let mut raw_direct = Vec::new();
        build_view(s0, &mut v_direct, &ctx, None, &mut raw_direct);

        let mut v_tiled = View::default();
        let mut raw_tiled = Vec::new();
        build_view(s0, &mut v_tiled, &ctx, Some(&tile), &mut raw_tiled);

        // Collect all STATE target IDs from direct vs tiled (shared_segs + raw_tiled)
        let mut ids_direct: Vec<u32> = raw_direct
            .chunks_exact(STATE_RECORD)
            .map(|r| u32::from_le_bytes(r[0..4].try_into().unwrap()))
            .collect();
        let mut ids_tiled: Vec<u32> = raw_tiled
            .chunks_exact(STATE_RECORD)
            .map(|r| u32::from_le_bytes(r[0..4].try_into().unwrap()))
            .collect();
        if let Some(sh) = &tile.shared_segs {
            for seg in sh.chunks_exact(udp::TILE_SEG_BYTES) {
                let frame_len = u16::from_le_bytes([seg[0], seg[1]]) as usize;
                let frame_end = 2 + frame_len;
                assert!(frame_end <= seg.len());
                assert!(seg[frame_end..].iter().all(|&b| b == 0), "trailing GSO padding must be zero bytes");
                let mut got_state = false;
                for_each_frame(&seg[..frame_end], |op, p| {
                    if op == S_STATE {
                        got_state = true;
                        let mut r = Rd::new(p);
                        assert_eq!(r.u32().unwrap(), 0);
                        let n = u16::from_le_bytes([r.u8().unwrap(), r.u8().unwrap()]) as usize;
                        assert_eq!(n, udp::TILE_SEG_RECS);
                        for _ in 0..n {
                            ids_tiled.push(r.u32().unwrap());
                            let _ = r.f32().unwrap();
                            let _ = r.f32().unwrap();
                            let _ = r.u8().unwrap();
                        }
                    }
                    true
                })
                .unwrap();
                assert!(got_state);
            }
        }
        ids_direct.sort_unstable();
        ids_tiled.sort_unstable();
        assert_eq!(ids_direct, ids_tiled, "tiled instancing must produce exact same STATE records as direct path");
        // Verify zero duplicate IDs
        let pre_len = ids_tiled.len();
        ids_tiled.dedup();
        assert_eq!(ids_tiled.len(), pre_len, "zero duplicate IDs");
    }
}
