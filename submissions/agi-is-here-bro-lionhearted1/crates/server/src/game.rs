//! The world. One game thread owns all state and runs a 20 Hz tick:
//!   1. drain network events and apply player actions
//!   2. move players, move the hotspot, expire stale games and duels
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
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tide::proto::*;
use tide::core::{core, step_terrain, HotspotPath};
use tide::map::TerrainMap;
use tide::rng::SplitMix64;
use tide::ceo::ceo;
use tide::terrain::{self, WORLD};
use company::{Company, DuelMatch};

#[path = "fan.rs"]
pub mod fan;
#[path = "fan2.rs"]
mod fan2;
#[path = "fan3.rs"]
mod fan3;
#[cfg(test)]
#[path = "fanbench.rs"]
mod fanbench;
#[path = "company.rs"]
mod company;
#[path = "hypepad.rs"]
mod hypepad;

pub const TICK_HZ: u32 = 20;
pub const TICK: Duration = Duration::from_millis(50);
const AOI: f32 = 150.0;
const NEAR: f32 = 50.0;
const FAR_EVERY: u32 = 4;
/// `--fan history`: ticks of positions kept; a survey can be FAR_EVERY + 1 ticks old after a `--catchup` skip
const HIST: u32 = 8;
/// bytes of one TICK_END frame
const TE_LEN: usize = 2 + 1 + 4 + 4 + 4 + 4 + 1 + 1;
const CELL: f32 = 25.0;
const GRID: usize = (WORLD / CELL) as usize; // 400
// Each row of cells is scanned only across the width of the AOI_KEEP circle
// at that row's nearest edge, so the scanned area hugs the circle.
const NONE: u32 = u32::MAX;

struct Player {
    conn: u32,
    /// core USE's own ledger: the sum of every USE reward (never spent; docs/CORE.md -> USE)
    use_total: u64,
    /// tick of the last accepted USE (core action)
    last_use: Option<u32>,
    chat_ready: u32,
    co: Company,
}

// Hot fields first, in this order (repr(C)): history mode touches only the
// first two cache lines of a viewer each tick.
#[derive(Default)]
#[repr(C)]
struct View {
    /// rescan everything on the next tick (just joined)
    fresh: bool,
    /// `--fan history`: tick and position of this viewer's last survey
    survey_tick: u32,
    survey_x: f32,
    survey_y: f32,
    /// `--build-fast`: STATE datagram bytes sent at each tick % 4 (a viewer's
    /// survey comes every 4th tick), to size the next buffer in one go
    dg_len: [u32; 4],
    /// `--fan viewer`: slots visible as of this viewer's last turn;
    /// `--fan history`: slots met off-turn as new joiners since the last survey
    seen: Vec<u32>,
    out: Vec<u8>,
    events: Vec<u8>, // self events produced during the sim phase
    unrel: Vec<u8>,  // UDP only: STATE + TICK_END, sent unreliably
    // --fan stagger: visible set by update turn (id % 4)
    l32: [Vec<u32>; 4],
    l64: [Vec<u64>; 4],
}

impl View {
    fn reset(&mut self) {
        self.out.clear();
        self.events.clear();
        self.l32.iter_mut().for_each(|l| l.clear());
        self.l64.iter_mut().for_each(|l| l.clear());
        self.seen.clear();
        self.fresh = true;
    }
}

struct Grid {
    start: Vec<u32>, // GRID*GRID + 1
    items: Vec<u32>,
    // positions stored alongside `items`, so a cell scan reads memory in order
    px: Vec<f32>,
    py: Vec<f32>,
    gid: Vec<u32>, // player id
    fl: Vec<u8>,   // FL_* flags for this tick
    rec: Vec<[u8; STATE_RECORD]>, // stagger fan-out: records in grid order
    at: Vec<u32>,                 // grid index of each slot (stagger fan-out)
    cell: Vec<u32>,               // each slot's cell this tick (u32::MAX: not in the world)
    hx: Vec<f32>,                 // --fan history --simd: position 4 ticks ago, grid order (NaN: absent then)
    hy: Vec<f32>,
    fresh_k: Vec<u32>,            // grid indices of new joiners, ascending
    sub: Vec<u8>,                 // --zsort: each slot's sub-cell (Z order)
    order: Vec<u32>,              // --zsort: live slots by sub-cell
}

/// LEAVE ids per frame over UDP (one frame must fit a datagram).
const LEAVE_UDP_IDS: usize = 300;

const FL_CHANGED: u8 = 1; // state byte changed: send to every viewer this tick
const FL_CHAT: u8 = 2; // said something this tick
const FL_DUE: u8 = 4; // this player's 5 Hz far-ring turn
const FL_FRESH: u8 = 8; // joined in the last 4 ticks (stagger fan-out)

impl Grid {
    fn new() -> Self {
        Grid { start: vec![0; GRID * GRID + 1], items: Vec::new(), px: Vec::new(), py: Vec::new(), gid: Vec::new(), fl: Vec::new(), rec: Vec::new(), at: Vec::new(), fresh_k: Vec::new(), cell: Vec::new(), hx: Vec::new(), hy: Vec::new(), sub: Vec::new(), order: Vec::new() }
    }
}

#[inline(always)]
pub fn pf<T>(p: *const T) {
    #[cfg(target_arch = "x86_64")]
    // SAFETY: a prefetch is a hint and never faults, whatever the address
    unsafe {
        std::arch::x86_64::_mm_prefetch::<{ std::arch::x86_64::_MM_HINT_T0 }>(p as *const i8)
    }
    #[cfg(not(target_arch = "x86_64"))]
    let _ = p;
}

/// `--prefetch`: warm the View of the viewer 4 ahead, then what the View 2 ahead points to.
#[inline]
fn prefetch_ahead(l: &[u32], j: usize, pv: &fan::Ptr<View>, peers: &[Option<Peer>]) {
    if let Some(&f) = l.get(j + 4) {
        let vp = pv.raw(f as usize);
        // SAFETY: addr_of! computes field addresses without reading or forming references
        unsafe {
            pf(std::ptr::addr_of!((*vp).fresh));
            pf(std::ptr::addr_of!((*vp).seen));
            pf(std::ptr::addr_of!((*vp).out));
            pf(std::ptr::addr_of!((*vp).events));
        }
        pf(peers.as_ptr().wrapping_add(f as usize));
    }
    if let Some(&s) = l.get(j + 2) {
        let vp = pv.raw(s as usize);
        // SAFETY: slot s is this task's own (each slot is listed once) and is not
        // under &mut until its turn; these are short reads of Vec pointers
        unsafe {
            pf((*vp).out.as_ptr());
            pf((*vp).events.as_ptr());
            pf((*vp).seen.as_ptr());
        }
        if let Some(Some(Peer::Udp(sess))) = peers.get(s as usize) {
            let sp = Arc::as_ptr(sess) as *const u8;
            pf(sp);
            pf(sp.wrapping_add(64));
        }
    }
}

#[inline]
fn cell_xy(x: f32, y: f32) -> (usize, usize) {
    let cx = ((x / CELL) as usize).min(GRID - 1);
    let cy = ((y / CELL) as usize).min(GRID - 1);
    (cx, cy)
}

pub struct World {
    tick: u32,
    rng: SplitMix64,
    /// game-only rolls (Demo Day multipliers), apart from `rng`, which also rolls core USE rewards
    game_rng: SplitMix64,
    // hot arrays, indexed by slot
    alive: Vec<bool>,
    ids: Vec<u32>,
    xs: Vec<f32>,
    ys: Vec<f32>,
    states: Vec<u8>,
    prev_states: Vec<u8>,
    move_seq: Vec<u32>,
    names: Vec<String>,
    /// `--info-table`: each slot's INFO frame, pre-encoded at join
    info: Vec<fan::InfoRow>,
    /// core terrain layer (0 on foot, 1 driving on an avenue, 2 flying)
    layers: Vec<u8>,
    dirs: Vec<(f32, f32)>, // movement direction (hot copy of Player::dir)
    chat_idx: Vec<u32>,
    recs: Vec<[u8; STATE_RECORD]>,
    changed: Vec<bool>,
    // cold
    players: Vec<Option<Player>>,
    /// each slot's connection, flat (the fan-out reads only this, not `players`)
    peers: Vec<Option<Peer>>,
    views: Vec<View>,
    /// freed slots and the tick they were freed (reused after fan::QUARANTINE)
    free: VecDeque<(usize, u32)>,
    /// tick each slot's player joined
    joined: Vec<u32>,
    /// players who chatted this tick
    chatters: Vec<u32>,
    /// `--split socket`: this tick's viewers per UDP socket, in grid order
    sock_lists: Vec<Vec<u32>>,
    /// per slot: its UDP socket (NO_SOCK if none), so building `sock_lists` reads a dense array
    sock_of: Vec<u8>,
    /// per slot: ns its fan-out took last tick, to cut the tasks by cost
    cost: Vec<u32>,
    /// `--cost-split`: cut the chunked fan-out's tasks by cost instead of client count
    pub cost_split: bool,
    /// `--catchup`: a tick starting this many ms late is simulated but not sent
    pub catchup: Option<f64>,
    /// `--catchup-force N`: debug, also skip every Nth tick number
    pub catchup_force: u32,
    /// `--catchup-te-every N`: every Nth skip still sends each player its TICK_END
    pub catchup_te_every: u32,
    catchup_skips: u32,
    /// a TE skip's TICK_END per slot (TE_LEN bytes each), sent ahead of the next tick
    te_prev: Vec<u8>,
    /// `--fan history`: positions after each of the last HIST ticks (index tick % HIST)
    hist_x: [Vec<f32>; HIST as usize],
    hist_y: [Vec<f32>; HIST as usize],
    /// `--fan history`: (tick, slot, id) of players removed in the last 5 ticks
    retired: Vec<(u32, u32, u32)>,
    /// ids of players whose ride is still being repeated to nearby players
    riders: Vec<u32>,
    /// last tick's fan-out worker busy time (max, mean, min) in ns
    busy: (u64, u64, u64),
    pub fan: fan::Cfg,
    /// `--fan v2`: its table and per-client send state
    v2: fan2::State,
    /// the same for `--fan v3`
    v3: fan3::State,
    next_id: u32,
    conn_slot: HashMap<u32, usize>,
    pending: HashMap<u32, (Peer, u32)>,
    // world
    /// core terrain: which layers may stand in each cell (terrain.txt)
    map: TerrainMap,
    grid: Grid,
    big: HotspotPath, // the core hotspot: Demo Day
    big_k: u64,
    chats: Vec<String>,
    /// slots with a chat this tick (their chat_idx is reset at the tick's end)
    chat_slots: Vec<u32>,
    bcast: Vec<u8>,
    id_slot: HashMap<u32, usize>,
    opp_seed: u32,
    claimed: HashSet<u64>,
    claimed_window: u32,
    next_game: u32,
    live_games: Vec<usize>,
    duels: Vec<Option<DuelMatch>>,
    /// accepted duels waiting for both players to confirm the bets
    pending_duels: Vec<company::PendingDuel>,
    /// HypePad: the $SCAM pool and candles, MARKET/TOP subscribers
    hype: hypepad::Hype,
    online: usize,
    /// clients speak UDP (STATE/TICK_END go out unreliably)
    pub udp: bool,
    /// `--release-ms`: deferred sends start this long after the tick's start
    pub release: Option<Duration>,
    /// `--pace A-B`: deferred sends spread over [A, B] ms after the tick's start
    pub pace: Option<(Duration, Duration)>,
}

thread_local! {
    static TL: RefCell<Tl> = RefCell::new(Tl::default());
}

/// ns each fan-out worker spent building/sending this tick (--split socket|chunks)
const BUSY_SLOTS: usize = 64;
static BUSY_NS: [std::sync::atomic::AtomicU64; BUSY_SLOTS] = [const { std::sync::atomic::AtomicU64::new(0) }; BUSY_SLOTS];
const NO_SOCK: u8 = u8::MAX;

#[derive(Default)]
struct Tl {
    // per slot: (generation << 32) | player id, so one read tells whether
    // this exact player was visible last tick (a reused slot can't match)
    stamp: Vec<u64>,
    gen: u32,
    enters: Vec<u32>,
    leaves: Vec<u32>,
    tmp: Vec<u8>,
    // --fan viewer: per slot, a generation (2 per turn: "was seen", "kept")
    stamp32: Vec<u32>,
    gen32: u32,
    nseen: Vec<u32>,
    surveys: u64,
    // bytes per frame kind (info, leave, chat, tick end), flushed to fan::KIND_BYTES every 32 viewers
    kind_bytes: [u64; 4],
    finished: u32,
}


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
    /// TICK_END frames of a TE skip at tick - 1 (empty if none)
    te_prev: &'a [u8],
    names: &'a [String],
    chat_idx: &'a [u32],
    chats: &'a [String],
    recs: &'a [[u8; STATE_RECORD]],
    grid: &'a Grid,
    bcast: &'a Arc<Vec<u8>>,
    udp: bool,
    chatters: &'a [u32],
    /// leave radius for the stagger fan-outs (`--keep`)
    keep: f32,
    hist_x: &'a [Vec<f32>; HIST as usize],
    hist_y: &'a [Vec<f32>; HIST as usize],
    joined: &'a [u32],
    retired: &'a [(u32, u32, u32)],
    simd: bool,
    /// `--build-fast`
    fast: bool,
    /// `--info-table`: pre-encoded INFO frames by slot (empty when off)
    info: &'a [fan::InfoRow],
}

impl World {
    pub fn new(hotspot_seed: u64, map: TerrainMap) -> Self {
        let big = HotspotPath::new(hotspot_seed, &map);
        let mut rng = SplitMix64(hotspot_seed ^ 0xA5A5_5A5A_DEAD_BEEF ^ now_nanos());
        let opp_seed = rng.next_u64() as u32;
        World {
            tick: 0,
            rng,
            game_rng: SplitMix64(now_nanos() ^ 0x5EED_6A3E_D0D0_CAFE),
            alive: Vec::new(),
            ids: Vec::new(),
            xs: Vec::new(),
            ys: Vec::new(),
            states: Vec::new(),
            prev_states: Vec::new(),
            move_seq: Vec::new(),
            names: Vec::new(),
            info: Vec::new(),
            layers: Vec::new(),
            dirs: Vec::new(),
            chat_idx: Vec::new(),
            recs: Vec::new(),
            changed: Vec::new(),
            players: Vec::new(),
            peers: Vec::new(),
            views: Vec::new(),
            free: VecDeque::new(),
            joined: Vec::new(),
            chatters: Vec::new(),
            sock_lists: Vec::new(),
            sock_of: Vec::new(),
            cost: Vec::new(),
            cost_split: false,
            catchup: None,
            catchup_force: 0,
            catchup_te_every: 0,
            catchup_skips: 0,
            te_prev: Vec::new(),
            hist_x: Default::default(),
            hist_y: Default::default(),
            retired: Vec::new(),
            riders: Vec::new(),
            busy: (0, 0, 0),
            v2: Default::default(),
            v3: Default::default(),
            fan: fan::Cfg { v2: false, v3: false, steady: false, by_viewer: false, by_history: false, by_socket: false, chunks: 1, pin: false, simd: false, prefetch: false, zsort: false, keep: 155.0, narrow: true, direct: true, cell_order: false, build_fast: false, info_table: false },
            next_id: 1,
            conn_slot: HashMap::new(),
            pending: HashMap::new(),
            map,
            grid: Grid::new(),
            big,
            big_k: 0,
            chats: Vec::new(),
            chat_slots: Vec::new(),
            bcast: Vec::new(),
            id_slot: HashMap::new(),
            opp_seed,
            claimed: HashSet::new(),
            claimed_window: 0,
            next_game: 1,
            live_games: Vec::new(),
            duels: Vec::new(),
            pending_duels: Vec::new(),
            hype: hypepad::Hype::new(),
            online: 0,
            udp: false,
            release: None,
            pace: None,
        }
    }

    // ------------------------------------------------------------ players

    /// A free slot (past its quarantine) or a new one at the end of every per-slot list.
    pub(super) fn alloc_slot(&mut self) -> usize {
        let reuse = match self.free.front() {
            Some(&(s, t)) if self.tick.wrapping_sub(t) >= fan::QUARANTINE => Some(s),
            _ => None,
        };
        if reuse.is_some() {
            self.free.pop_front();
        }
        reuse.unwrap_or_else(|| {
            self.joined.push(0);
            self.alive.push(false);
            self.ids.push(0);
            self.xs.push(0.0);
            self.ys.push(0.0);
            self.states.push(0);
            self.prev_states.push(0);
            self.move_seq.push(0);
            self.names.push(String::new());
            self.info.push(fan::InfoRow::NONE);
            self.layers.push(0);
            self.dirs.push((0.0, 0.0));
            self.chat_idx.push(NONE);
            self.recs.push([0; STATE_RECORD]);
            self.changed.push(false);
            self.players.push(None);
            self.peers.push(None);
            self.sock_of.push(NO_SOCK);
            self.cost.push(0);
            self.views.push(View::default());
            self.v2.clients.push(Default::default());
            self.v3.clients.push(Default::default());
            self.alive.len() - 1
        })
    }

    fn add_player(&mut self, conn: u32, shared: Peer, name: &str) {
        let slot = self.alloc_slot();
        let id = self.next_id;
        self.next_id += 1;
        let name = ceo().clean_name(name).unwrap_or_else(|| format!("Founder{id}"));
        let (x, y) = self.spawn_point();
        self.alive[slot] = true;
        self.ids[slot] = id;
        self.xs[slot] = x;
        self.ys[slot] = y;
        self.states[slot] = pack_flags(0, ACT_IDLE);
        self.prev_states[slot] = self.states[slot];
        self.move_seq[slot] = 0;
        self.names[slot] = name;
        if self.fan.info_table {
            self.info[slot] = fan::InfoRow::new(id, &self.names[slot]);
        }
        self.layers[slot] = terrain::LAYER_FOOT;
        self.dirs[slot] = (0.0, 0.0);
        self.chat_idx[slot] = NONE;
        self.joined[slot] = self.tick;
        self.views[slot].reset();
        self.sock_of[slot] = match &shared {
            Peer::Udp(s) => s.sock as u8,
            _ => NO_SOCK,
        };
        self.cost[slot] = 0;
        if let (true, Peer::Udp(s)) = (self.fan.v2, &shared) {
            self.v2.clients[slot] = crate::udp::tx2::Client::new(s);
        }
        if let (true, Peer::Udp(s)) = (self.fan.v3, &shared) {
            self.v3.clients[slot] = crate::udp::tx3::Client::new(s);
        }
        self.peers[slot] = Some(shared);
        self.players[slot] = Some(Player { conn, use_total: 0, last_use: None, chat_ready: 0, co: Company::new(self.tick) });
        self.conn_slot.insert(conn, slot);
        self.id_slot.insert(id, slot);
        self.online += 1;
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_WELCOME);
        ev.u32(id).u32(self.tick).f32(x).f32(y).str(&self.names[slot]);
        end(ev, a);
        let (hx, hy) = (self.big.x as f32, self.big.y as f32);
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_HOTSPOT);
        ev.u32(self.tick).f32(hx).f32(hy).f32(core().hotspot.radius as f32);
        end(ev, a);
        self.send_company(slot);
        self.send_energy(slot);
        self.send_staff(slot);
    }

    /// A few random points on layer-0 ground, outside buildings, away from Demo Day; keep the least crowded.
    fn spawn_point(&mut self) -> (f32, f32) {
        let mut best = (WORLD / 2.0, WORLD / 2.0, u32::MAX);
        for _ in 0..24 {
            let x = (300.0 + self.rng.f64() * (WORLD as f64 - 600.0)) as f32;
            let y = (300.0 + self.rng.f64() * (WORLD as f64 - 600.0)) as f32;
            let (hx, hy) = (self.big.x as f32 - x, self.big.y as f32 - y);
            if !self.map.allowed_at(x, y, terrain::LAYER_FOOT) || tide::city::city().solid_at(x, y) || hx * hx + hy * hy < 1500.0 * 1500.0 {
                continue;
            }
            let crowd = self.crowd_near(x, y);
            if crowd < best.2 {
                best = (x, y, crowd);
            }
            if crowd == 0 {
                break;
            }
        }
        if best.2 == u32::MAX {
            for _ in 0..256 {
                let x = (self.rng.f64() * WORLD as f64) as f32;
                let y = (self.rng.f64() * WORLD as f64) as f32;
                if self.map.allowed_at(x, y, terrain::LAYER_FOOT) {
                    return (x, y);
                }
            }
        }
        (best.0, best.1)
    }

    /// Players within ~300 units, from last tick's grid.
    fn crowd_near(&self, x: f32, y: f32) -> u32 {
        let (cx, cy) = cell_xy(x, y);
        let r = 12;
        if self.fan.v3 {
            return self.v3.table.count(cx.saturating_sub(r), (cx + r + 1).min(GRID), cy.saturating_sub(r), (cy + r + 1).min(GRID));
        }
        if self.fan.v2 {
            return self.v2.table.count(cx.saturating_sub(r), (cx + r + 1).min(GRID), cy.saturating_sub(r), (cy + r + 1).min(GRID));
        }
        let mut n = 0;
        for gy in cy.saturating_sub(r)..(cy + r + 1).min(GRID) {
            let row = gy * GRID;
            let (a, b) = (row + cx.saturating_sub(r), row + (cx + r + 1).min(GRID));
            n += self.grid.start[b] - self.grid.start[a];
        }
        n
    }

    fn remove_player(&mut self, slot: usize) {
        self.leave_games(slot);
        self.peers[slot] = None;
        self.v2.clients[slot] = Default::default();
        self.v3.clients[slot] = Default::default();
        self.sock_of[slot] = NO_SOCK;
        if let Some(p) = self.players[slot].take() {
            self.conn_slot.remove(&p.conn);
        }
        self.id_slot.remove(&self.ids[slot]);
        self.alive[slot] = false;
        // ids[slot] keeps the old id until reuse: viewers holding this slot
        // in a narrow set read it for the LEAVE
        self.chat_idx[slot] = NONE;
        self.views[slot].reset();
        self.free.push_back((slot, self.tick));
        self.retired.push((self.tick, slot as u32, self.ids[slot]));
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
                            self.remove_player(slot);
                        }
                    }
                    NetEv::Msg { conn, msg } => {
                        if let Some(&slot) = self.conn_slot.get(&conn) {
                            self.handle(slot, msg);
                        } else if let CMsg::Hello { name } = msg {
                            if let Some((shared, _)) = self.pending.remove(&conn) {
                                self.add_player(conn, shared, &name);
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
            CMsg::OppClaim { id } => self.on_opp_claim(slot, id),
            CMsg::GameInputs { game, inputs } => self.on_game_inputs(slot, game, &inputs),
            CMsg::GameFinish { game, end_step, inputs } => self.on_game_finish(slot, game, end_step, &inputs),
            CMsg::DuelInvite { target, stake } => self.on_duel_invite(slot, target, stake),
            CMsg::DuelAnswer { from, accept, stake } => self.on_duel_answer(slot, from, accept, stake),
            CMsg::DuelProgress { chars } => self.on_duel_progress(slot, chars),
            CMsg::DuelQuit => self.on_duel_quit(slot),
            CMsg::DuelConfirm { ok } => self.on_duel_confirm(slot, ok),
            CMsg::Chat { text } => self.on_chat(slot, text),
            CMsg::Inspect { id } => self.on_inspect(slot, id),
            CMsg::Candles { tf } => self.on_candles(slot, tf),
            CMsg::Board { by } => self.on_board_req(slot, by),
            CMsg::Trade { req, side, amount, min_out } => self.on_trade(slot, req, side, amount, min_out),
            CMsg::Rent { vehicle } => self.on_rent(slot, vehicle),
            CMsg::Emote { meme } => self.on_emote(slot, meme),
            CMsg::HqSet { items } => self.on_hq_set(slot, items),
            CMsg::HqVisit { id } => self.on_hq_visit(slot, id),
            CMsg::Buy { kind, item } => self.on_buy(slot, kind, item),
            CMsg::HqCollect { take } => self.on_hq_collect(slot, take),
            CMsg::UseItem { item } => self.on_use_item(slot, item),
            CMsg::Staff { action, ids } => self.on_staff(slot, action, ids),
            CMsg::RideStart { vehicle, x, y } => self.on_ride_start(slot, vehicle, x, y),
            CMsg::RideEnd => self.on_ride_end(slot),
            CMsg::Ext => {}
        }
    }

    /// Core USE ("cold-email a VC"): roll from the published table. RESULT reports
    /// USE's own running total; the cash reward goes to the separate game wallet.
    fn on_use(&mut self, slot: usize, seq: u32) {
        let c = core();
        let tick = self.tick;
        let p = self.players[slot].as_mut().unwrap();
        if p.last_use.is_some_and(|t| tick.wrapping_sub(t) < c.use_.cooldown_ticks) {
            return self.reject(slot, C_USE, R_TOO_SOON);
        }
        p.last_use = Some(tick);
        let i = c.roll(self.rng.f64());
        let reward = c.use_.outcomes[i].reward;
        p.use_total += reward;
        p.co.add_cash(reward * ceo().rewards.use_cash);
        let total = p.use_total;
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_RESULT);
        ev.u32(seq).u16(i as u16).u64(total);
        end(ev, a);
    }

    /// Core LAYER: the cell must allow it (else 16) and it must be unlocked (else 17).
    /// Everyone has the free layers; a rental unlocks its drive or fly layer.
    fn on_layer(&mut self, slot: usize, layer: u8) {
        if !self.map.allowed_at(self.xs[slot], self.ys[slot], layer) {
            return self.reject(slot, C_LAYER, R_LAYER);
        }
        let free = self.map.is_free(layer);
        let co = &mut self.players[slot].as_mut().unwrap().co;
        if !free && co.unlocked & (1 << layer) == 0 {
            return self.reject(slot, C_LAYER, R_LAYER_LOCKED);
        }
        if free {
            co.unlocked = 0;
        }
        self.layers[slot] = layer;
    }

    fn on_move(&mut self, slot: usize, seq: u32, dx: f32, dy: f32) {
        self.move_seq[slot] = seq;
        self.dirs[slot] = tide::core::unit_dir(dx, dy);
    }

    // ------------------------------------------------------------ simulation

    fn simulate(&mut self) {
        let tick = self.tick;
        // movement: Core movement is 5 units a tick, except into a
        // cell the map doesn't allow on your layer (e.g. off the avenues in a car),
        // where you slide along the edge or stop
        let (alive, dirs, layers, map) = (&self.alive, &self.dirs, &self.layers, &self.map);
        self.xs.iter_mut().zip(self.ys.iter_mut()).enumerate().for_each(|(slot, (x, y))| {
            let (dx, dy) = dirs[slot];
            if !alive[slot] || (dx == 0.0 && dy == 0.0) {
                return;
            }
            (*x, *y) = step_terrain(map, *x, *y, dx, dy, layers[slot]);
        });

        let k = (tick / core().hotspot.every_ticks) as u64;
        if k != self.big_k {
            self.big.seek(k, &self.map);
            self.big_k = k;
            let b = &mut self.bcast;
            let a = begin(b, S_HOTSPOT);
            b.u32(tick).f32(self.big.x as f32).f32(self.big.y as f32).f32(core().hotspot.radius as f32);
            end(b, a);
        }

        if tick % TICK_HZ == 0 {
            self.expire_games();
            self.tick_duels();
        }
        self.tick_ticker();
        self.tick_rides();
    }

    // ------------------------------------------------------------ fan-out

    fn encode_and_grid(&mut self) {
        if self.fan.v2 {
            return self.encode_v2();
        }
        if self.fan.v3 {
            return self.encode_v3();
        }
        let n = self.alive.len();
        let tick = self.tick;
        let (history, zsort) = (self.fan.by_history, self.fan.zsort);
        let Self { alive, ids, xs, ys, states, prev_states, recs, changed, chat_idx, joined, grid: gr, .. } = self;
        const NO_CELL: u32 = u32::MAX;

        // encode every record once and count players per cell
        gr.start.fill(0);
        gr.cell.resize(n, NO_CELL);
        if zsort {
            gr.sub.resize(n, 0);
        }
        let mut zc = [0u32; 17];
        let mut live = 0;
        for i in 0..n {
            if !alive[i] {
                gr.cell[i] = NO_CELL;
                continue;
            }
            let r = &mut recs[i];
            r[0..4].copy_from_slice(&ids[i].to_le_bytes());
            r[4..8].copy_from_slice(&xs[i].to_le_bytes());
            r[8..12].copy_from_slice(&ys[i].to_le_bytes());
            r[12] = states[i];
            changed[i] = states[i] != prev_states[i];
            prev_states[i] = states[i];
            let (cx, cy) = cell_xy(xs[i], ys[i]);
            let c = cy * GRID + cx;
            gr.cell[i] = c as u32;
            gr.start[c] += 1;
            live += 1;
            if zsort {
                // Morton order of the 4x4 sub-cells; NaN and the clamped edge fall into a valid one
                const Z: [u8; 16] = [0, 1, 4, 5, 2, 3, 6, 7, 8, 9, 12, 13, 10, 11, 14, 15];
                let fx = xs[i] - cx as f32 * CELL;
                let fy = ys[i] - cy as f32 * CELL;
                let z = Z[((fy * (4.0 / CELL)) as usize).min(3) * 4 + ((fx * (4.0 / CELL)) as usize).min(3)];
                gr.sub[i] = z;
                zc[z as usize + 1] += 1;
            }
        }
        for c in 1..GRID * GRID {
            gr.start[c] += gr.start[c - 1];
        }
        gr.start[GRID * GRID] = live as u32;

        // counting sort: each cell lists its players in slot order. start[c] holds
        // the cell's end; filling it backwards leaves it at the cell's start
        gr.items.resize(live, 0);
        gr.px.resize(live, 0.0);
        gr.py.resize(live, 0.0);
        gr.gid.resize(live, 0);
        gr.fl.resize(live, 0);
        gr.rec.resize(live, [0; STATE_RECORD]);
        gr.at.resize(n, NO_CELL);
        // --zsort: feed the stable counting sort in sub-cell order, so each cell
        // lists its players by sub-cell, then slot (longer runs inside a circle)
        if zsort {
            for b in 1..17 {
                zc[b] += zc[b - 1];
            }
            gr.order.resize(live, 0);
            for i in 0..n {
                if gr.cell[i] != NO_CELL {
                    let b = gr.sub[i] as usize;
                    gr.order[zc[b] as usize] = i as u32;
                    zc[b] += 1;
                }
            }
        }
        for idx in (0..if zsort { live } else { n }).rev() {
            let i = if zsort { gr.order[idx] as usize } else { idx };
            let c = gr.cell[i];
            if c == NO_CELL {
                continue;
            }
            gr.start[c as usize] -= 1;
            let k = gr.start[c as usize] as usize;
            gr.items[k] = i as u32;
            gr.px[k] = xs[i];
            gr.py[k] = ys[i];
            gr.gid[k] = ids[i];
            let mut f = 0;
            if changed[i] {
                f |= FL_CHANGED;
            }
            if chat_idx[i] != NONE {
                f |= FL_CHAT;
            }
            if tick.wrapping_add(ids[i]) % FAR_EVERY == 0 {
                f |= FL_DUE;
            }
            if tick.wrapping_sub(joined[i]) < FAR_EVERY {
                f |= FL_FRESH;
            }
            gr.fl[k] = f;
            gr.rec[k] = recs[i];
            gr.at[i] = k as u32;
        }
        gr.fresh_k.clear();
        gr.fresh_k.extend(gr.fl.iter().enumerate().filter(|(_, f)| **f & FL_FRESH != 0).map(|(k, _)| k as u32));
        if history && self.fan.simd {
            let t0 = tick.wrapping_sub(FAR_EVERY);
            let h0 = (t0 % HIST) as usize;
            let gr = &mut self.grid;
            gr.hx.resize(live, f32::NAN);
            gr.hy.resize(live, f32::NAN);
            let (items, joined, hx0, hy0) = (&gr.items, &self.joined, &self.hist_x[h0], &self.hist_y[h0]);
            gr.hx.iter_mut().zip(gr.hy.iter_mut()).zip(items.iter()).for_each(|((hx, hy), &q)| {
                let q = q as usize;
                let then = q < hx0.len() && joined[q] <= t0 && tick >= FAR_EVERY;
                (*hx, *hy) = if then { (hx0[q], hy0[q]) } else { (f32::NAN, f32::NAN) };
            });
        }
        self.write_hist();
    }

    fn write_hist(&mut self) {
        if self.fan.by_history {
            let h = (self.tick % HIST) as usize;
            self.hist_x[h].clear();
            self.hist_x[h].extend_from_slice(&self.xs);
            self.hist_y[h].clear();
            self.hist_y[h].extend_from_slice(&self.ys);
        }
    }

    fn fanout(&mut self, stats: &NetStats) -> u64 {
        if self.fan.v2 {
            return self.fanout_v2(stats);
        }
        if self.fan.v3 {
            return self.fanout_v3(stats);
        }
        // the tick's broadcast bytes, shared by every connection without copying
        let bcast = Arc::new(std::mem::take(&mut self.bcast));
        let bchunks = if self.udp { crate::udp::chunk_broadcast(&bcast) } else { Vec::new() };
        self.chatters.clear();
        for q in 0..self.alive.len() {
            if self.alive[q] && self.chat_idx[q] != NONE {
                self.chatters.push(q as u32);
            }
        }
        let ctx = FanCtx {
            tick: self.tick,
            alive: &self.alive,
            ids: &self.ids,
            xs: &self.xs,
            ys: &self.ys,
            states: &self.states,
            layers: &self.layers,
            move_seq: &self.move_seq,
            te_prev: &self.te_prev,
            names: &self.names,
            chat_idx: &self.chat_idx,
            chats: &self.chats,
            recs: &self.recs,
            grid: &self.grid,
            bcast: &bcast,
            udp: self.udp,
            chatters: &self.chatters,
            keep: self.fan.keep,
            hist_x: &self.hist_x,
            hist_y: &self.hist_y,
            joined: &self.joined,
            retired: &self.retired,
            simd: self.fan.simd,
            fast: self.fan.build_fast,
            info: if self.fan.info_table { &self.info } else { &[] },
        };
        let (peers, cfg) = (&self.peers, self.fan);
        let one = |v: usize, view: &mut View| -> u64 {
            if !ctx.alive[v] {
                return 0;
            }
            fan_one(v, view, &ctx, peers[v].as_ref().unwrap(), &bchunks, cfg, stats)
        };
        let bytes = if cfg.by_socket && self.udp {
            // each socket's clients on one thread, in grid order; that thread
            // sends them, so no two threads use a socket at once
            for l in self.sock_lists.iter_mut() {
                l.clear();
            }
            let mut seen = vec![false; self.views.len()];
            // `--steady`: by slot, so that a client keeps its place from tick to tick
            let mut by_slot = Vec::new();
            if cfg.steady {
                by_slot.extend((0..self.alive.len() as u32).filter(|&q| self.alive[q as usize]));
            }
            for &q in if cfg.steady { &by_slot } else { &self.grid.items } {
                if std::mem::replace(&mut seen[q as usize], true) {
                    eprintln!("tick {}: slot {q} listed twice in the grid, skipped", self.tick);
                    continue;
                }
                let sock = self.sock_of[q as usize] as usize;
                if sock != NO_SOCK as usize {
                    if self.sock_lists.len() <= sock {
                        self.sock_lists.resize_with(sock + 1, Vec::new);
                    }
                    self.sock_lists[sock].push(q);
                }
            }
            // tasks: each socket's list (grid order) cut into `chunks` pieces,
            // every socket's first piece first, so threads pick up work evenly;
            // `--cost-split`: pieces of equal cost (last tick's ns per client),
            // the costliest first
            let parts = cfg.chunks.max(1);
            let lists = &self.sock_lists;
            let cost = &self.cost;
            let mut tasks: Vec<(u64, usize, usize, usize)> = Vec::with_capacity(lists.len() * parts);
            if self.cost_split {
                for (sock, l) in lists.iter().enumerate() {
                    let total: u64 = l.iter().map(|&q| cost[q as usize] as u64 + 1).sum();
                    let (mut a, mut acc, mut c) = (0, 0u64, 1);
                    for (i, &q) in l.iter().enumerate() {
                        acc += cost[q as usize] as u64 + 1;
                        if acc * parts as u64 >= total * c as u64 || i + 1 == l.len() {
                            tasks.push((acc, sock, a, i + 1));
                            a = i + 1;
                            acc = 0;
                            c += 1;
                        }
                    }
                }
                tasks.sort_unstable_by(|x, y| y.0.cmp(&x.0));
            } else {
                for c in 0..parts {
                    for (sock, l) in lists.iter().enumerate() {
                        let (a, b) = (l.len() * c / parts, l.len() * (c + 1) / parts);
                        if a < b {
                            tasks.push((0, sock, a, b));
                        }
                    }
                }
            }
            let timed = self.cost_split;
            let pv = fan::Ptr::new(&mut self.views);
            let pv = &pv;
            let pc = fan::Ptr::new(&mut self.cost);
            let pc = &pc;
            let task = |&(_, sock, a, b): &(u64, usize, usize, usize)| {
                    let t0 = Instant::now();
                    let mut t = t0;
                    let mut n = 0;
                    let l = &lists[sock][a..b];
                    for (j, &q) in l.iter().enumerate() {
                        if cfg.prefetch {
                            prefetch_ahead(l, j, pv, peers);
                        }
                        n += one(q as usize, unsafe { pv.at(q as usize) });
                        if timed {
                            let now = Instant::now();
                            *unsafe { pc.at(q as usize) } = (now - t).as_nanos().min(u32::MAX as u128) as u32;
                            t = now;
                        }
                    }
                    crate::udp::flush_socket(sock, stats);
                    let i = rayon::current_thread_index().unwrap_or(0) % BUSY_SLOTS;
                    BUSY_NS[i].fetch_add(t0.elapsed().as_nanos() as u64, Ordering::Relaxed);
                    n
                };
            let n = if cfg.steady {
                // tasks start in list order, whatever each one costs
                let next = std::sync::atomic::AtomicUsize::new(0);
                let work = |_: rayon::BroadcastContext| {
                    let mut n = 0;
                    while let Some(t) = tasks.get(next.fetch_add(1, Ordering::Relaxed)) {
                        n += task(t);
                    }
                    n
                };
                rayon::broadcast(work).into_iter().sum::<u64>()
            } else {
                tasks.par_iter().with_max_len(1).map(task).sum::<u64>()
            };
            let busy: Vec<u64> = (0..rayon::current_num_threads().min(BUSY_SLOTS)).map(|i| BUSY_NS[i].swap(0, Ordering::Relaxed)).collect();
            let (max, min) = (busy.iter().copied().max().unwrap_or(0), busy.iter().copied().min().unwrap_or(0));
            self.busy = (max, busy.iter().sum::<u64>() / busy.len().max(1) as u64, min);
            // every task sent its own socket's remainder: nothing left to flush
            return n;
        } else if cfg.cell_order {
            // viewers in grid order: the grid lists every live player once
            let pv = fan::Ptr::new(&mut self.views);
            let pv = &pv;
            self.grid.items.par_iter().with_min_len(64).map(|&q| one(q as usize, unsafe { pv.at(q as usize) })).sum::<u64>()
        } else {
            self.views.par_iter_mut().enumerate().with_min_len(64).map(|(v, view)| one(v, view)).sum::<u64>()
        };
        if self.udp && !crate::udp::deferred() {
            crate::udp::flush_workers(stats);
        }
        bytes
    }

    pub fn end_tick(&mut self) {
        for q in self.chat_slots.drain(..) {
            self.chat_idx[q as usize] = NONE;
        }
        self.chats.clear();
        self.bcast.clear();
        self.te_prev.clear();
        self.next_tick();
    }

    fn next_tick(&mut self) {
        let t = self.tick;
        self.retired.retain(|&(at, _, _)| t.wrapping_sub(at) < 5);
        self.tick += 1;
    }

    /// `--catchup`: skip sending this tick?
    fn catchup_due(&self, late_ms: f64) -> bool {
        self.catchup.is_some_and(|thr| late_ms >= thr) || (self.catchup_force > 0 && self.tick % self.catchup_force == 0)
    }

    /// `--catchup`: run one tick number without the grid or fan-out. Its replies,
    /// chats and broadcasts wait in the views and `bcast` for the next sent tick;
    /// its positions go to the history like any tick's. With `--catchup-te-every`,
    /// every Nth skip also keeps each player's TICK_END for the skipped tick; it
    /// leads the player's next tick. Returns whether it did.
    fn skip_tick(&mut self, ios: &[Arc<IoHandle>], scratch: &mut Vec<NetEv>) -> bool {
        self.drain(ios, scratch);
        self.sweep_pending();
        self.simulate();
        self.write_hist();
        self.catchup_skips += 1;
        let te = self.catchup_te_every > 0 && self.catchup_skips % self.catchup_te_every == 0;
        if te {
            self.te_prev.clear();
            for v in 0..self.alive.len() {
                let at = self.te_prev.len();
                if !self.alive[v] {
                    self.te_prev.resize(at + TE_LEN, 0);
                    continue;
                }
                let a = begin(&mut self.te_prev, S_TICK_END);
                self.te_prev.u32(self.tick).u32(self.move_seq[v]).f32(self.xs[v]).f32(self.ys[v]).u8(self.states[v]).u8(self.layers[v]);
                end(&mut self.te_prev, a);
                debug_assert_eq!(self.te_prev.len(), at + TE_LEN);
            }
        }
        self.next_tick();
        te
    }
}

/// Build one viewer's tick and hand it to the network. Returns bytes queued.
fn fan_one(v: usize, view: &mut View, c: &FanCtx, peer: &Peer, bchunks: &[Arc<Vec<u8>>], cfg: fan::Cfg, stats: &NetStats) -> u64 {
    // a TE skip's TICK_END goes first among the unreliable frames (after the reliable ones)
    let prev = c.te_prev.get(v * TE_LEN..(v + 1) * TE_LEN).filter(|f| f[2] == S_TICK_END && c.joined[v] < c.tick);
    TL.with(|tl| {
        let tl = &mut *tl.borrow_mut();
        if let (true, Peer::Udp(s)) = (cfg.direct, peer) {
            let mut dg = crate::udp::Dgrams::new(c.tick);
            let phase = (c.tick % 4) as usize;
            if cfg.build_fast {
                // as big as 4 ticks ago (same survey phase): no regrowth while building
                dg.reserve(view.dg_len[phase] as usize);
            }
            if let Some(f) = prev {
                dg.frame(f);
            }
            fan::build_any(cfg, v, view, c, tl, &mut dg);
            if cfg.build_fast {
                view.dg_len[phase] = dg.byte_len() as u32;
            }
            let n = crate::udp::send_tick_direct(s, &view.events, bchunks, &view.out, dg, c.tick, stats);
            view.events.clear();
            view.out.clear();
            return n;
        } else {
            let mut unrel = std::mem::take(&mut view.unrel);
            let mut fr = fan::Frames::new(&mut unrel, c.tick);
            if let Some(f) = prev {
                fan::Recs::frame(&mut fr, f);
            }
            fan::build_any(cfg, v, view, c, tl, &mut fr);
            fr.close();
            if c.udp {
                view.unrel = unrel;
            } else {
                // TCP has one stream: STATE and TICK_END after the reliable frames
                view.out.extend_from_slice(&unrel);
                unrel.clear();
                view.unrel = unrel;
            }
        }
        deliver(view, c, peer, bchunks, stats)
    })
}

/// Hand a built view to the network: UDP packs and sends it, TCP queues it
/// for the IO thread.
fn deliver(view: &mut View, c: &FanCtx, peer: &Peer, bchunks: &[Arc<Vec<u8>>], stats: &NetStats) -> u64 {
    let sh = match peer {
        Peer::Udp(s) => {
            let n = crate::udp::send_tick(s, &view.events, bchunks, &view.out, &view.unrel, c.tick, stats);
            view.events.clear();
            view.out.clear();
            view.unrel.clear();
            return n;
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
    if !c.bcast.is_empty() {
        n += c.bcast.len() as u64;
        o.push_shared(c.bcast);
    }
    let fresh = o.take_spare();
    o.push_own(std::mem::replace(&mut view.out, fresh));
    n
}

fn patch_count(out: &mut [u8], at: usize, n: usize) {
    out[at + 7..at + 9].copy_from_slice(&(n as u16).to_le_bytes());
}

#[cfg(feature = "cheats")]
fn dev_cheats() -> bool {
    static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ON.get_or_init(|| std::env::var("DEV_CHEATS").map(|v| v == "1").unwrap_or(false))
}

#[cfg(not(feature = "cheats"))]
fn dev_cheats() -> bool {
    false
}

fn now_nanos() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0)
}

// ------------------------------------------------------------ tick loop

/// Ticks at least this long are logged one by one (at most SLOW_LOG_MAX per report).
const SLOW_TICK: Duration = Duration::from_millis(45);
const SLOW_LOG_MAX: u32 = 40;

#[derive(Default)]
struct Prof {
    ticks: u64,
    sim: Duration,
    grid: Duration,
    fan: Duration,
    send: Duration,
    worst: Duration,
    busy: (u64, u64, u64),
    late: u64,
    bytes: u64,
    /// every tick's length, ms (for its percentiles)
    all: Vec<f32>,
}

impl Prof {
    /// "p50/p95/p99" of the tick length, ms.
    fn percentiles(&mut self) -> String {
        self.all.sort_unstable_by(f32::total_cmp);
        let at = |p: usize| self.all.get(self.all.len().saturating_sub(1) * p / 100).copied().unwrap_or(0.0);
        format!("{:.1}/{:.1}/{:.1}", at(50), at(95), at(99))
    }
}

pub fn run(mut w: World, ios: Vec<Arc<IoHandle>>, stats: Arc<NetStats>) {
    let mut scratch = Vec::new();
    let start = Instant::now();
    let mut next = start;
    let mut prof = Prof::default();
    let mut last_report = Instant::now();
    let mut last_calls = crate::udp::sendmmsg_calls();
    let mut last_pad = crate::udp::pad_bytes();
    let mut last_tick = (crate::game::fan::surveys(), last_calls, 0u64);
    let mut slow_logged = 0;
    let mut last_kinds = fan::kind_totals();
    let (mut skips, mut te_skips, mut skipped) = (0u64, 0u64, false);
    loop {
        let mut t0 = Instant::now();
        let late_ms = |t0: Instant, next: Instant| t0.saturating_duration_since(next).as_secs_f64() * 1e3;
        if w.catchup_due(late_ms(t0, next)) {
            let (tick, late) = (w.tick, late_ms(t0, next));
            let te = w.skip_tick(&ios, &mut scratch);
            if slow_logged < SLOW_LOG_MAX {
                slow_logged += 1;
                eprintln!("catchup skip tick {tick}{} | late {late:.1}ms | online {}", if te { " (te)" } else { "" }, w.online);
            }
            (skips, te_skips, skipped) = (skips + 1, te_skips + te as u64, true);
            next += TICK;
            let now = Instant::now();
            if next > now {
                std::thread::sleep(next - now);
            }
            t0 = Instant::now();
        }
        crate::udp::set_tick_start(now_nanos());
        w.drain(&ios, &mut scratch);
        w.sweep_pending();
        w.simulate();
        let t1 = Instant::now();
        w.encode_and_grid();
        let t2 = Instant::now();
        let bytes = w.fanout(&stats);
        let mut t_send = Duration::ZERO;
        if w.udp && crate::udp::deferred() {
            // fixed-time release: every tick's datagrams leave at the same
            // offset from the tick's scheduled start (`next`), so a client's
            // arrival time doesn't move with how long this tick took to build
            if let Some(r) = w.release {
                let at = next + r;
                let now = Instant::now();
                if at > now {
                    std::thread::sleep(at - now);
                }
            }
            let s0 = Instant::now();
            match w.pace {
                Some((a, b)) => crate::udp::pace_workers(next + a, next + b, &stats),
                None => crate::udp::flush_workers(&stats),
            }
            t_send = s0.elapsed();
        }
        for io in &ios {
            io.tick_flush();
        }
        w.end_tick();
        let t3 = Instant::now();

        let dur = t3 - t0;
        let surveys = crate::game::fan::surveys();
        let calls = crate::udp::sendmmsg_calls();
        let accepted = stats.accepted.load(Ordering::Relaxed);
        if dur >= SLOW_TICK && slow_logged < SLOW_LOG_MAX {
            slow_logged += 1;
            let ms = |d: Duration| d.as_secs_f64() * 1e3;
            eprintln!(
                "slow tick {} | since jump {} | unix_ms {} | late {:.1}ms{} | total {:.1} sim {:.1} grid {:.1} fan {:.1} (send {:.1}) ms | workers busy max/mean/min {:.1}/{:.1}/{:.1} ms | online {} joins {} | surveys {} | out {} B sendmmsg {}",
                w.tick,
                w.tick % core().hotspot.every_ticks,
                now_nanos() / 1_000_000,
                ms(t0.saturating_duration_since(next)),
                if skipped { " after a skip" } else { "" },
                ms(dur),
                ms(t1 - t0),
                ms(t2 - t1),
                ms(t3 - t2),
                ms(t_send),
                w.busy.0 as f64 / 1e6,
                w.busy.1 as f64 / 1e6,
                w.busy.2 as f64 / 1e6,
                w.online,
                accepted - last_tick.2,
                surveys - last_tick.0,
                bytes,
                calls - last_tick.1,
            );
        }
        last_tick = (surveys, calls, accepted);
        skipped = false;

        prof.ticks += 1;
        prof.sim += t1 - t0;
        prof.grid += t2 - t1;
        prof.fan += t3 - t2;
        prof.send += t_send;
        prof.busy = (prof.busy.0 + w.busy.0, prof.busy.1 + w.busy.1, prof.busy.2 + w.busy.2);
        prof.worst = prof.worst.max(t3 - t0);
        prof.all.push((t3 - t0).as_secs_f32() * 1e3);
        prof.bytes += bytes;

        if last_report.elapsed() >= Duration::from_secs(5) {
            let n = prof.ticks.max(1) as u32;
            let secs = last_report.elapsed().as_secs_f64();
            eprintln!(
                "tick {} | online {} | avg sim {:.2}ms grid {:.2}ms fanout {:.2}ms (send phase {:.2}ms) | tick p50/p95/p99 {} ms | worst {:.2}ms | late {} | out {:.1} MB/s ({} B/player/s) | sendmmsg/tick {:.0} | workers busy max/mean/min {:.1}/{:.1}/{:.1} ms | padding {:.1}% | send lag max {:.1}ms | bytes info/leave/chat/tickend {} | conns +{} -{} slow-kicks {} udp-tx-drops {}{}",
                w.tick,
                w.online,
                (prof.sim / n).as_secs_f64() * 1e3,
                (prof.grid / n).as_secs_f64() * 1e3,
                (prof.fan / n).as_secs_f64() * 1e3,
                (prof.send / n).as_secs_f64() * 1e3,
                prof.percentiles(),
                prof.worst.as_secs_f64() * 1e3,
                prof.late,
                prof.bytes as f64 / secs / 1e6,
                if w.online > 0 { (prof.bytes as f64 / secs / w.online as f64) as u64 } else { 0 },
                (crate::udp::sendmmsg_calls() - last_calls) as f64 / n as f64,
                prof.busy.0 as f64 / n as f64 / 1e6,
                prof.busy.1 as f64 / n as f64 / 1e6,
                prof.busy.2 as f64 / n as f64 / 1e6,
                (crate::udp::pad_bytes() - last_pad) as f64 * 100.0 / prof.bytes.max(1) as f64,
                crate::udp::take_send_lag_ms(),
                fan::kind_shares(&mut last_kinds, prof.bytes),
                stats.accepted.load(Ordering::Relaxed),
                stats.closed.load(Ordering::Relaxed),
                stats.slow_kicks.load(Ordering::Relaxed),
                stats.tx_drops.load(Ordering::Relaxed),
                if w.catchup.is_some() {
                    format!(" | catchup skips {skips} ({:.2}%; plain {}, te {te_skips})", skips as f64 * 100.0 / (skips + prof.ticks) as f64, skips - te_skips)
                } else {
                    String::new()
                },
            );
            (skips, te_skips) = (0, 0);
            prof = Prof::default();
            last_report = Instant::now();
            last_calls = crate::udp::sendmmsg_calls();
            last_pad = crate::udp::pad_bytes();
            slow_logged = 0;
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net::{ConnShared, Outbox, Seg};
    use std::sync::atomic::AtomicBool;
    use std::sync::Mutex;

    /// A world of `n` TCP players with the run.sh fan-out (history, simd, zsort).
    fn crowd(n: usize) -> (World, Vec<Arc<ConnShared>>) {
        let mut w = World::new(7, TerrainMap::open());
        w.fan = fan::Cfg { by_viewer: true, by_history: true, simd: true, zsort: true, ..w.fan };
        (w.rng, w.game_rng, w.opp_seed) = (SplitMix64(1), SplitMix64(2), 3);   // the same spawns and rolls in every world
        let mut conns = Vec::new();
        for i in 0..n {
            let c = Arc::new(ConnShared { out: Mutex::new(Outbox::default()), kill: AtomicBool::new(false) });
            w.add_player(i as u32 + 1, Peer::Tcp(c.clone()), "p");
            conns.push(c);
        }
        (w, conns)
    }

    /// Seeded positions: a dense crowd (a few cells), a wider ring and the map's edges.
    fn place(w: &mut World, tick: u32) {
        let mut s = 0x9e37_79b9u32 ^ tick.wrapping_mul(2_654_435_761);
        let mut rnd = || {
            s ^= s << 13;
            s ^= s >> 17;
            s ^= s << 5;
            s as f32 / u32::MAX as f32
        };
        for i in 0..w.xs.len() {
            let (x, y) = match i % 4 {
                0 | 1 => (5000.0 + rnd() * 60.0, 5000.0 + rnd() * 60.0),
                2 => (4700.0 + rnd() * 600.0, 4700.0 + rnd() * 600.0),
                _ => (rnd() * WORLD, if rnd() < 0.2 { WORLD } else { rnd() * WORLD }),
            };
            (w.xs[i], w.ys[i]) = (x, y);
            w.dirs[i] = if rnd() < 0.5 { (rnd() - 0.5, rnd() - 0.5) } else { (0.0, 0.0) };
            if rnd() < 0.1 {
                w.states[i] ^= 1;
            }
        }
    }

    /// Frames (op, payload) a TCP client was sent since the last call.
    fn frames(c: &ConnShared) -> Vec<(u8, Vec<u8>)> {
        let mut buf = Vec::new();
        for seg in c.out.lock().unwrap().segs.drain(..) {
            buf.extend_from_slice(match &seg {
                Seg::Own(v) => v,
                Seg::Shared(a) => a,
            });
        }
        let (mut i, mut out) = (0, Vec::new());
        while i + 3 <= buf.len() {
            let len = u16::from_le_bytes([buf[i], buf[i + 1]]) as usize;
            out.push((buf[i + 2], buf[i + 3..i + 2 + len].to_vec()));
            i += 2 + len;
        }
        out
    }

    fn u32_at(b: &[u8], at: usize) -> u32 {
        u32::from_le_bytes(b[at..at + 4].try_into().unwrap())
    }

    #[test]
    fn catchup_skip_keeps_history_hotspot_replies_chat_and_acks() {
        let stats = NetStats::default();
        let (mut w, conns) = crowd(400);
        place(&mut w, 0);
        let every = core().hotspot.every_ticks;
        let skip = every * 3;
        w.tick = skip - 6;
        let mut then = Vec::new();
        while w.tick < skip {
            w.simulate();
            w.encode_and_grid();
            w.fanout(&stats);
            w.end_tick();
            if w.tick == skip - 3 {
                then = w.xs.clone();   // positions after tick skip-4
            }
        }
        conns.iter().for_each(|c| drop(frames(c)));

        // received during the skipped tick
        w.on_use(0, 77);
        w.on_chat(1, "hello".into());
        w.on_move(2, 99, 1.0, 0.0);
        let x2 = w.xs[2];
        w.skip_tick(&[], &mut Vec::new());
        assert_eq!(w.tick, skip + 1);
        assert!(conns.iter().all(|c| c.out.lock().unwrap().segs.is_empty()), "a skipped tick sends nothing");
        assert_eq!(w.xs[2], x2 + 5.0, "the skipped tick moves players");
        assert_eq!(w.hist_x[(skip % HIST) as usize], w.xs, "the skipped tick's positions are in the history");
        assert_eq!(w.big_k, (skip / every) as u64, "the hotspot jumps on a skipped jump tick");

        w.simulate();
        w.encode_and_grid();
        assert_eq!(w.hist_x[((skip - 4) % HIST) as usize], then, "a survey at skip+1 still finds positions from skip-4");
        w.fanout(&stats);
        w.end_tick();
        let all: Vec<_> = conns.iter().map(|c| frames(c)).collect();
        for (i, f) in all.iter().enumerate() {
            let te = f.iter().position(|(op, _)| *op == S_TICK_END).unwrap_or_else(|| panic!("client {i}: no TICK_END"));
            assert_eq!(te, f.len() - 1, "client {i}: TICK_END comes last");
            assert_eq!(u32_at(&f[te].1, 0), skip + 1);
            let hot = f.iter().find(|(op, _)| *op == S_HOTSPOT).unwrap_or_else(|| panic!("client {i}: no HOTSPOT"));
            assert_eq!(u32_at(&hot.1, 0), skip, "the hotspot frame carries the skipped tick");
        }
        let res = all[0].iter().find(|(op, _)| *op == S_RESULT).expect("the RESULT due in the skipped tick");
        assert_eq!(u32_at(&res.1, 0), 77);
        assert_eq!(u32_at(&all[2].last().unwrap().1, 4), 99, "TICK_END acks the move received during the skip");
        let heard = all.iter().filter(|f| f.iter().any(|(op, _)| *op == S_CHAT)).count();
        assert!(heard > 10, "the chat sent during the skip reaches the crowd ({heard} heard it)");
    }

    #[test]
    fn catchup_te_skip_sends_the_skipped_ticks_tick_end_first() {
        let stats = NetStats::default();
        let (mut w, mut conns) = crowd(400);
        w.catchup_te_every = 1;
        place(&mut w, 0);
        w.remove_player(5);   // its slot is free again after the quarantine
        for _ in 0..fan::QUARANTINE {
            w.simulate();
            w.encode_and_grid();
            w.fanout(&stats);
            w.end_tick();
        }
        conns.iter().for_each(|c| drop(frames(c)));
        let skip = w.tick;
        w.on_use(0, 77);
        w.on_move(2, 99, 1.0, 0.0);
        assert!(w.skip_tick(&[], &mut Vec::new()), "every skip is a TE skip");
        let at_skip: Vec<_> = (0..w.alive.len()).map(|v| (w.xs[v], w.ys[v])).collect();
        assert!(conns.iter().all(|c| c.out.lock().unwrap().segs.is_empty()), "nothing leaves during the skip");
        // a player joining after the skip, in a freed slot, never gets its TICK_END
        let late = Arc::new(ConnShared { out: Mutex::new(Outbox::default()), kill: AtomicBool::new(false) });
        w.add_player(9999, Peer::Tcp(late.clone()), "late");
        assert!(w.alive[5] && w.ids[5] == w.next_id - 1, "the joiner reuses slot 5");
        conns[5] = late;
        w.simulate();
        w.encode_and_grid();
        w.fanout(&stats);
        w.end_tick();
        assert!(w.te_prev.is_empty());
        for (v, c) in conns.iter().enumerate() {
            let f = frames(c);
            let tes: Vec<_> = f.iter().enumerate().filter(|(_, (op, _))| *op == S_TICK_END).collect();
            if v == 5 {
                assert_eq!(tes.len(), 1, "the late joiner gets only its own tick");
                assert_eq!(u32_at(&tes[0].1 .1, 0), skip + 1);
                continue;
            }
            assert_eq!(tes.len(), 2, "client {v}: TICK_END for the skip and for the next tick");
            let ((i, (_, a)), (j, (_, b))) = (tes[0], tes[1]);
            assert_eq!((u32_at(a, 0), u32_at(b, 0)), (skip, skip + 1));
            assert_eq!(j, f.len() - 1, "client {v}: the next tick's TICK_END comes last");
            let xy = |t: &[u8]| (f32::from_le_bytes(t[8..12].try_into().unwrap()), f32::from_le_bytes(t[12..16].try_into().unwrap()));
            assert_eq!(xy(a), at_skip[v], "client {v}: TICK_END(skip) has the simulated position");
            assert!(f.iter().enumerate().all(|(k, (op, _))| *op != S_STATE || k > i), "client {v}: STATE after TICK_END(skip)");
            if v == 0 {
                let r = f.iter().position(|(op, p)| *op == S_RESULT && u32_at(p, 0) == 77).expect("RESULT");
                assert!(r < i, "the RESULT due in the skip comes before its TICK_END");
            }
            if v == 2 {
                assert_eq!(u32_at(a, 4), 99, "TICK_END(skip) acks the move");
                assert_eq!(xy(b).0, at_skip[2].0 + 5.0);
            }
        }
    }

    /// A player who joins in the tick before a skip, or in the skipped tick, is
    /// introduced (INFO) to every viewer before any STATE record of theirs.
    #[test]
    fn catchup_joiner_is_introduced_before_any_record() {
        let stats = NetStats::default();
        for te in [false, true] {
            for before in [1, 0] {
                let (mut w, mut conns) = crowd(400);
                w.catchup_te_every = te as u32;
                place(&mut w, 0);
                w.dirs.iter_mut().for_each(|d| *d = (0.0, 0.0));
                let tick = |w: &mut World| {
                    w.simulate();
                    w.encode_and_grid();
                    w.fanout(&stats);
                    w.end_tick();
                };
                for _ in 0..6 {
                    tick(&mut w);
                }
                let mut streams: Vec<Vec<(u8, Vec<u8>)>> = conns.iter().map(|c| frames(c)).collect();
                let join = |w: &mut World, conns: &mut Vec<Arc<ConnShared>>| {
                    let c = Arc::new(ConnShared { out: Mutex::new(Outbox::default()), kill: AtomicBool::new(false) });
                    w.add_player(10_000, Peer::Tcp(c.clone()), "new");
                    let slot = w.conn_slot[&10_000];
                    (w.xs[slot], w.ys[slot]) = (5030.0, 5030.0);   // in the thick of the crowd
                    conns.push(c);
                    w.ids[slot]
                };
                let mut id = 0;
                if before == 1 {
                    id = join(&mut w, &mut conns);
                    tick(&mut w);
                }
                if before == 0 {
                    id = join(&mut w, &mut conns);
                }
                assert_eq!(w.skip_tick(&[], &mut Vec::new()), te);
                for _ in 0..8 {
                    tick(&mut w);
                }
                streams.resize(conns.len(), Vec::new());
                for (s, c) in streams.iter_mut().zip(&conns) {
                    s.extend(frames(c));
                }
                let mut seen = 0;
                for (v, f) in streams.iter().enumerate().take(conns.len() - 1) {
                    let mut known = false;
                    for (op, p) in f {
                        if *op == S_INFO && u32_at(p, 0) == id {
                            known = true;
                        }
                        if *op == S_STATE {
                            let n = u16::from_le_bytes([p[4], p[5]]) as usize;
                            for r in 0..n {
                                if u32_at(p, 6 + r * STATE_RECORD) == id {
                                    assert!(known, "te {te}, joined {before} tick(s) before the skip: viewer {v} got a record of the joiner before its INFO");
                                    seen += 1;
                                }
                            }
                        }
                    }
                }
                assert!(seen > 100, "te {te}, before {before}: the crowd sees the joiner ({seen} records)");
            }
        }
    }
}
