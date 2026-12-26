//! Ley Wars: the world. One game thread owns all state and runs a 20 Hz tick:
//!   1. drain network events and apply player actions (core + spells)
//!   2. move players (core), fly bolts, walk decoys, expire wards,
//!      channel the Ley Nexus (the core hotspot), regen, revive wisps
//!   3. encode every player's 13-byte STATE record once
//!   4. rebuild the spatial grid (parallel sort, no allocation)
//!   5. fan out in parallel (rayon): each viewer scans the cells around it
//!   6. hand each viewer's bytes to its IO thread
//!
//! Every player runs through exactly the same code: bots are wizards too.
//! They carry mana, channel the Nexus, level up, get hit and die like
//! anyone else; they just never send the spell opcodes.
//!
//! Spells never move anyone: core movement is untouched by everything here.

use crate::net::{IoHandle, NetEv, NetStats, Peer};
use rayon::prelude::*;
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tide::core::{core, step_terrain, HotspotPath};
use tide::map::TerrainMap;
use tide::proto::*;
use tide::rng::SplitMix64;

pub const TICK_HZ: u32 = 20;
pub const TICK: Duration = Duration::from_millis(50);
const WORLD: f32 = 10_000.0;
const AOI: f32 = 150.0;
// Keep players in view until 151 units, not the 155 the rules allow: a smaller
// far ring is fewer records to scan and send, for a little more enter/leave churn.
const AOI_KEEP: f32 = 151.0;
const NEAR: f32 = 50.0;
const FAR_EVERY: u32 = 4;
const CELL: f32 = 25.0;
const GRID: usize = (WORLD / CELL) as usize; // 400
const DENSITY: usize = 32;
const DENSITY_EVERY: u32 = 100;
const NAME_MAX: usize = 16;

// ------------------------------------------------------------ game numbers

pub const MAX_LEVEL: u8 = 10;
/// level = 1 + floor(sqrt(xp / XP_K)), capped at MAX_LEVEL (level 10 at 8,100 xp:
/// ~22 min of pure Nexus channelling, ~10-15 min for a wizard who also hunts)
const XP_K: f32 = 100.0;
const START_MANA: f32 = 30.0;
/// Nexus channel rate (mana and xp per second) while on the Mortal plane inside it
const NEXUS_RATE: f32 = 6.0;
/// trickle outside the Nexus while you're nearly dry, so you can always cast a bolt
const TRICKLE_RATE: f32 = 1.0;
const TRICKLE_CAP: f32 = 10.0;
/// carried mana lost per second off the Mortal plane (hiding has a cost)
const PLANE_DRAIN: f32 = 1.0;
const BASE_HP: f32 = 100.0;
const HP_PER_LEVEL: f32 = 10.0;
const REGEN_DELAY: u32 = 60;
const REGEN_RATE: f32 = 5.0;
const WISP_TICKS: u32 = 60;
const HURT_SHARE: f32 = 0.35;
const HIT_MANA: f32 = 3.0;
const KILL_SHARE: f32 = 0.6;
const KILL_BONUS: f32 = 10.0;

const BOLT_COST: f32 = 2.0;
const BOLT_CD: u32 = 8;
const BOLT_SPEED: f32 = 14.0;
const BOLT_TICKS: u16 = 16;
const BOLT_HIT_R: f32 = 11.0;

// Bolt elements, chosen once per session (C_ELEMENT). Wizards that never
// choose (the challenge bots) cast plain bolts.
const E_PLAIN: u8 = 0;
const E_FIRE: u8 = 1; // hit leaves a burn
const E_FROST: u8 = 2; // pierces the first wizard or decoy
const E_STORM: u8 = 3; // fastest; arcs to a second wizard
const E_ARCANE: u8 = 4; // curves toward enemies in its path
/// base damage per element (Searing adds on top)
const ELEM_DMG: [f32; 5] = [18.0, 13.0, 16.0, 15.0, 15.0];
const BURN_DMG: f32 = 3.0; // per second
const BURN_TICKS: u32 = 60;
const STORM_SPEED: f32 = 1.3;
const ARC_RANGE: f32 = 70.0;
const ARC_SHARE: f32 = 0.5;
const SEEK_RANGE: f32 = 80.0;
const SEEK_TURN: f32 = 0.07; // radians per tick
const WARD_COST: f32 = 8.0;
const WARD_CD: u32 = 100;
const WARD_TICKS: u32 = 120;
const WARD_RANGE: f32 = 120.0;
const DECOY_COST: f32 = 6.0;
const DECOY_CD: u32 = 160;
const DECOY_TICKS: u32 = 100;
const DECOY_SPEED: f32 = 5.0;
const BLOOM_DMG: f32 = 20.0;
const BLOOM_R: f32 = 40.0;
const BLINK_COST: f32 = 5.0;
const BLINK_CD: f32 = 160.0;
const ATTUNE_TICKS: u32 = 40;
/// level that opens each plane: Mortal, Astral, Shadow, Void
pub const PLANE_LEVEL: [u8; 4] = [1, 2, 4, 6];

// upgrades: (max rank). Effects are applied where each spell reads its ranks.
const U_SEARING: usize = 0; // +6 bolt damage
const U_QUICKCAST: usize = 1; // bolt cooldown -2 ticks
const U_SWIFT: usize = 2; // bolt +30% speed and range
const U_SPLIT: usize = 3; // +1 bolt per cast
const U_BULWARK: usize = 4; // ward +1 cell each side, +2 s
const U_MIRROR: usize = 5; // +1 decoy, +2 s
const U_BLOOM: usize = 6; // decoys burst when popped
const U_PHASE: usize = 7; // blink cooldown -30%
const U_VITALITY: usize = 8; // +25 max health
const U_SIPHON: usize = 9; // +50% mana from hits and kills
const U_AFFINITY: usize = 10; // +35% Nexus mana
pub const NUP: usize = 11;
const UP_MAX: [u8; NUP] = [3, 2, 2, 2, 2, 2, 1, 2, 3, 2, 2];

// S_EVENT kinds
const EV_KILLED: u8 = 1; // u32 victimId, str name, u32 mana
const EV_DIED: u8 = 2; // u32 killerId, str name, u32 manaLost
const EV_LEVEL: u8 = 3; // u8 level
const EV_ATTUNED: u8 = 4; // u8 plane
const EV_REVIVED: u8 = 5;
// S_FEED kinds
const FEED_CROWNED: u8 = 1; // u32 id, str name
const FEED_NEXUS: u8 = 2; // u32 0, str ""

// S_SPELLS record kinds: u8 kind, u8 extra, u32 owner, f32 x, f32 y, f32 a (18 bytes)
const K_BOLT: u8 = 1; // extra = plane | element << 2, a = heading
const K_WARD: u8 = 2; // extra = plane, a = orientation; one record per cell
const K_DECOY: u8 = 3; // extra = owner's flags byte, a = heading
const K_IMPACT: u8 = 4; // one tick only: owner = wizard hit (0 = blocked), extra = plane | element << 2
const K_ARC: u8 = 5; // one tick only: storm arc from x,y to wizard `owner`, extra = plane | element << 2
const SPELL_REC: usize = 18;
const SPELLS_PER_FRAME: usize = 70;
const SPELL_VIEW: f32 = 220.0;
const SPELL_CELL: f32 = 250.0;
const SPELL_GRID: usize = (WORLD / SPELL_CELL) as usize; // 40
const FX_PER_FRAME: usize = 200;

struct Player {
    conn: u32,
    shared: Peer,
    /// core USE's own ledger, Wild Surge's score: the sum of every USE reward.
    /// Never spent, never mixed with mana (docs/CORE.md -> USE).
    use_total: u64,
    last_use: Option<u32>,
    mana: f32,
    xp: f32,
    level: u8,
    hp: f32,
    max_hp: f32,
    last_hurt: u32,
    /// tick the wisp revives (0 = alive)
    wisp_until: u32,
    ranks: [u8; NUP],
    picks: u8,
    offer: [u8; 3],
    offer_n: u8,
    rdy_bolt: u32,
    rdy_ward: u32,
    rdy_decoy: u32,
    rdy_blink: u32,
    /// Plane Blink attunement: (plane, last tick it's good for)
    attune: (u8, u32),
    /// bolt element (E_*), set once
    element: u8,
    /// fire: burning until this tick, by (slot, id)
    burn_until: u32,
    burn_by: (usize, u32),
    sent_self: [u8; SELF_LEN],
    sent_self_at: u32,
}

const SELF_LEN: usize = 39; // hp, maxHp, mana, xp, level, picks, 4 ready ticks, attune, wispUntil, surge

impl Player {
    fn alive(&self) -> bool {
        self.wisp_until == 0
    }
}

struct Bolt {
    owner: usize,
    owner_id: u32,
    plane: u8,
    x: f32,
    y: f32,
    vx: f32,
    vy: f32,
    left: u16,
    dmg: f32,
    element: u8,
    /// frost: id of the wizard (or decoy owner) it already passed through
    pierced: u32,
}

struct Decoy {
    owner: usize,
    owner_id: u32,
    plane: u8,
    look: u8,
    x: f32,
    y: f32,
    dx: f32,
    dy: f32,
    until: u32,
    bloom: bool,
}

struct Ward {
    owner_id: u32,
    plane: u8,
    cells: Vec<u32>,
    angle: f32,
    until: u32,
}

#[derive(Default)]
struct View {
    vis: Vec<(u32, u32)>, // (slot, id) visible last tick
    vis_new: Vec<(u32, u32)>,
    out: Vec<u8>,
    unrel: Vec<u8>,  // UDP only: STATE + TICK_END (+ cosmetic extensions), sent unreliably
    events: Vec<u8>, // self events produced during the sim phase
}

struct Grid {
    start: Vec<u32>, // GRID*GRID + 1
    items: Vec<u32>,
    px: Vec<f32>,
    py: Vec<f32>,
    gid: Vec<u32>,
    fl: Vec<u8>,
    /// (cell, slot) of this tick's players whose flags changed or who flashed an
    /// effect, in grid order: what a viewer's near-only ticks still look up far away.
    hot: Vec<(u32, u32)>,
}

/// The views, handed to fan-out workers in grid order (see `fanout`).
#[derive(Clone, Copy)]
struct ViewsPtr(*mut View, usize);
unsafe impl Send for ViewsPtr {}
unsafe impl Sync for ViewsPtr {}
impl ViewsPtr {
    /// SAFETY: the caller must not hand out the same index twice at once.
    #[allow(clippy::mut_from_ref)]
    unsafe fn get(&self, i: usize) -> &mut View {
        assert!(i < self.1);
        &mut *self.0.add(i)
    }
}

/// LEAVE ids per frame over UDP (one frame must fit a datagram).
const LEAVE_UDP_IDS: usize = 300;

const FL_CHANGED: u8 = 1; // flags byte changed: send to every viewer this tick
const FL_FX: u8 = 8; // a one-tick effect (Wild Surge, hit): send to every viewer this tick

impl Grid {
    fn new() -> Self {
        Grid { start: vec![0; GRID * GRID + 1], items: Vec::new(), px: Vec::new(), py: Vec::new(), gid: Vec::new(), fl: Vec::new(), hot: Vec::new() }
    }
}

#[inline]
fn cell_xy(x: f32, y: f32) -> (usize, usize) {
    let cx = ((x / CELL) as usize).min(GRID - 1);
    let cy = ((y / CELL) as usize).min(GRID - 1);
    (cx, cy)
}

#[inline]
fn spell_bucket(x: f32, y: f32) -> u32 {
    let cx = ((x.max(0.0) / SPELL_CELL) as usize).min(SPELL_GRID - 1);
    let cy = ((y.max(0.0) / SPELL_CELL) as usize).min(SPELL_GRID - 1);
    (cy * SPELL_GRID + cx) as u32
}

#[inline]
fn ward_key(plane: u8, cell: u32) -> u32 {
    ((plane as u32) << 20) | cell
}

pub fn level_for(xp: f32) -> u8 {
    (1 + (xp / XP_K).sqrt() as u32).min(MAX_LEVEL as u32) as u8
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
    move_seq: Vec<u32>,
    names: Vec<String>,
    /// core terrain layer = Ley Wars plane (0 Mortal, 1 Astral, 2 Shadow, 3 Void)
    layers: Vec<u8>,
    dirs: Vec<(f32, f32)>,
    recs: Vec<[u8; STATE_RECORD]>,
    changed: Vec<bool>,
    /// this tick's effect: Wild Surge outcome + 1 (0 none)
    fx_surge: Vec<u8>,
    /// this tick's damage taken (0 none)
    fx_dmg: Vec<u8>,
    /// S_SELF to send this tick (empty = nothing new)
    self_pk: Vec<Vec<u8>>,
    // cold
    players: Vec<Option<Player>>,
    views: Vec<View>,
    free: Vec<usize>,
    next_id: u32,
    conn_slot: HashMap<u32, usize>,
    pending: HashMap<u32, (Peer, u32)>,
    // world
    map: TerrainMap,
    grid: Grid,
    nexus: HotspotPath, // the core hotspot: the Ley Nexus
    nexus_k: u64,
    bolts: Vec<Bolt>,
    decoys: Vec<Decoy>,
    wards: Vec<Ward>,
    ward_cells: HashMap<u32, u32>, // ward_key -> until
    /// this tick's spell records for the fan-out, sorted by coarse bucket
    spell_recs: Vec<(u32, f32, f32, [u8; SPELL_REC])>,
    /// this tick's bolt impacts and storm arcs: (kind, extra, wizard id, x, y)
    impacts: Vec<(u8, u8, u32, f32, f32)>,
    bcast: Vec<u8>,
    last_world: Vec<u8>,
    online: usize,
    pub udp: bool,
    /// Spread each tick's sends over at least this long (0 = as fast as possible).
    pub pace: Duration,
}

thread_local! {
    static TL: RefCell<Tl> = RefCell::new(Tl::default());
}

#[derive(Default)]
struct Tl {
    /// Per slot: generation (high 16 bits) | low 16 bits of the player id.
    /// Half the size of a u64 stamp, so it stays in L1. A reused slot can only
    /// collide if 65,536 players joined between two ticks.
    stamp: Vec<u32>,
    gen: u16,
    sends: Vec<u32>,
    enters: Vec<u32>,
    fx: Vec<u32>,
    spells: Vec<usize>,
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
    names: &'a [String],
    recs: &'a [[u8; STATE_RECORD]],
    fx_surge: &'a [u8],
    fx_dmg: &'a [u8],
    self_pk: &'a [Vec<u8>],
    spell_recs: &'a [(u32, f32, f32, [u8; SPELL_REC])],
    grid: &'a Grid,
    bcast: &'a Arc<Vec<u8>>,
    udp: bool,
}

impl World {
    pub fn new(seed: u64, map: TerrainMap) -> Self {
        let nexus = HotspotPath::new(seed, &map);
        let rng = SplitMix64(seed ^ 0xA5A5_5A5A_DEAD_BEEF ^ now_nanos());
        World {
            tick: 0,
            rng,
            alive: Vec::new(),
            ids: Vec::new(),
            xs: Vec::new(),
            ys: Vec::new(),
            states: Vec::new(),
            prev_states: Vec::new(),
            move_seq: Vec::new(),
            names: Vec::new(),
            layers: Vec::new(),
            dirs: Vec::new(),
            recs: Vec::new(),
            changed: Vec::new(),
            fx_surge: Vec::new(),
            fx_dmg: Vec::new(),
            self_pk: Vec::new(),
            players: Vec::new(),
            views: Vec::new(),
            free: Vec::new(),
            next_id: 1,
            conn_slot: HashMap::new(),
            pending: HashMap::new(),
            map,
            grid: Grid::new(),
            nexus,
            nexus_k: 0,
            bolts: Vec::new(),
            decoys: Vec::new(),
            wards: Vec::new(),
            ward_cells: HashMap::new(),
            spell_recs: Vec::new(),
            impacts: Vec::new(),
            bcast: Vec::new(),
            last_world: Vec::new(),
            online: 0,
            udp: false,
            pace: Duration::ZERO,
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
            self.move_seq.push(0);
            self.names.push(String::new());
            self.layers.push(0);
            self.dirs.push((0.0, 0.0));
            self.recs.push([0; STATE_RECORD]);
            self.changed.push(false);
            self.fx_surge.push(0);
            self.fx_dmg.push(0);
            self.self_pk.push(Vec::new());
            self.players.push(None);
            self.views.push(View::default());
            self.alive.len() - 1
        });
        let id = self.next_id;
        self.next_id += 1;
        let name = clean_name(name, id);
        // Spawn anywhere in the world, on the Mortal plane (layer 0, which
        // every cell allows): wizards arrive scattered and converge on the Nexus.
        let (mut x, mut y) = (5000.0f32, 5000.0f32);
        for _ in 0..64 {
            x = (200.0 + self.rng.f64() * 9600.0) as f32;
            y = (200.0 + self.rng.f64() * 9600.0) as f32;
            if self.map.allowed_at(x, y, 0) {
                break;
            }
        }
        self.alive[slot] = true;
        self.ids[slot] = id;
        self.xs[slot] = x;
        self.ys[slot] = y;
        self.states[slot] = pack_flags(0, false, 1, false);
        self.prev_states[slot] = self.states[slot];
        self.move_seq[slot] = 0;
        self.names[slot] = name;
        self.layers[slot] = 0;
        self.dirs[slot] = (0.0, 0.0);
        self.fx_surge[slot] = 0;
        self.fx_dmg[slot] = 0;
        self.self_pk[slot].clear();
        let v = &mut self.views[slot];
        v.vis.clear();
        v.out.clear();
        v.unrel.clear();
        v.events.clear();
        self.players[slot] = Some(Player {
            conn,
            shared,
            use_total: 0,
            last_use: None,
            mana: START_MANA,
            xp: 0.0,
            level: 1,
            hp: BASE_HP,
            max_hp: BASE_HP,
            last_hurt: 0,
            wisp_until: 0,
            ranks: [0; NUP],
            picks: 0,
            offer: [0; 3],
            offer_n: 0,
            rdy_bolt: 0,
            rdy_ward: 0,
            rdy_decoy: 0,
            rdy_blink: 0,
            attune: (0, 0),
            element: E_PLAIN,
            burn_until: 0,
            burn_by: (usize::MAX, 0),
            sent_self: [0; SELF_LEN],
            sent_self_at: 0,
        });
        self.conn_slot.insert(conn, slot);
        self.online += 1;
        let tick = self.tick;
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_WELCOME);
        ev.u32(id).u32(tick).f32(x).f32(y).str(&self.names[slot]);
        end(ev, a);
        let a = begin(ev, S_HOTSPOT);
        ev.u32(tick).f32(self.nexus.x as f32).f32(self.nexus.y as f32).f32(core().hotspot.radius as f32);
        end(ev, a);
        self.send_offer(slot);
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
        self.self_pk[slot].clear();
        let v = &mut self.views[slot];
        v.vis.clear();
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

    fn event(&mut self, slot: usize, kind: u8, f: impl FnOnce(&mut Vec<u8>)) {
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_EVENT);
        ev.u8(kind);
        f(ev);
        end(ev, a);
    }

    fn send_offer(&mut self, slot: usize) {
        let p = self.players[slot].as_ref().unwrap();
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_OFFER);
        ev.u8(p.picks).u8(p.offer_n);
        for i in 0..p.offer_n as usize {
            ev.u8(p.offer[i]);
        }
        ev.u8(NUP as u8);
        for r in p.ranks {
            ev.u8(r);
        }
        end(ev, a);
    }

    fn feed(&mut self, kind: u8, id: u32, name: &str) {
        let b = &mut self.bcast;
        let a = begin(b, S_FEED);
        b.u8(kind).u32(id).str(name);
        end(b, a);
    }

    /// Three different upgrades that still have ranks left.
    fn roll_offer(&mut self, slot: usize) {
        let p = self.players[slot].as_mut().unwrap();
        let mut pool: Vec<u8> = (0..NUP as u8).filter(|&u| p.ranks[u as usize] < UP_MAX[u as usize]).collect();
        let n = pool.len().min(3);
        for i in 0..n {
            let j = i + self.rng.below((pool.len() - i) as u32) as usize;
            pool.swap(i, j);
            p.offer[i] = pool[i];
        }
        p.offer_n = n as u8;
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
            CMsg::Move { seq, dx, dy } => {
                self.move_seq[slot] = seq;
                self.dirs[slot] = tide::core::unit_dir(dx, dy);
            }
            CMsg::Use { seq } => self.on_use(slot, seq),
            CMsg::Layer { layer, .. } => self.on_layer(slot, layer),
            CMsg::Bolt { x, y } => self.on_bolt(slot, x, y),
            CMsg::Ward { x, y } => self.on_ward(slot, x, y),
            CMsg::Decoy { x, y } => self.on_decoy(slot, x, y),
            CMsg::Blink { plane } => self.on_blink(slot, plane),
            CMsg::Pick { index } => self.on_pick(slot, index),
            CMsg::Element { element } => self.on_element(slot, element),
            CMsg::Ext => {}
        }
    }

    /// Core USE = Wild Surge: roll the published odds, add the reward to the
    /// Surge score (USE's own ledger), and flash a random magic effect for
    /// everyone around. The score is never spent and never touches mana.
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
        self.fx_surge[slot] = i as u8 + 1;
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_RESULT);
        ev.u32(seq).u16(i as u16).u64(total);
        end(ev, a);
    }

    /// Core LAYER = shifting plane. Every cell allows every plane; Mortal is
    /// free, the other three are locked (terrain header `free 1`) and open only
    /// for a moment after a Plane Blink (C_BLINK, an extension message) attunes
    /// you to that plane. Bots never blink, so they never leave Mortal.
    fn on_layer(&mut self, slot: usize, layer: u8) {
        if !self.map.allowed_at(self.xs[slot], self.ys[slot], layer) {
            return self.reject(slot, C_LAYER, R_LAYER);
        }
        let tick = self.tick;
        let p = self.players[slot].as_mut().unwrap();
        if !self.map.is_free(layer) && !(p.attune.0 == layer && tick <= p.attune.1) {
            return self.reject(slot, C_LAYER, R_LAYER_LOCKED);
        }
        if layer == self.layers[slot] {
            return;
        }
        p.attune = (0, 0);
        self.layers[slot] = layer;
    }

    /// Spell gate: alive, off cooldown, enough mana. Spends the mana.
    fn can_cast(&mut self, slot: usize, op: u8, ready: u32, cost: f32) -> bool {
        let tick = self.tick;
        let p = self.players[slot].as_mut().unwrap();
        let err = if !p.alive() {
            Some(R_BAD_STATE)
        } else if tick < ready {
            Some(R_COOLDOWN)
        } else if p.mana < cost {
            Some(R_NO_MANA)
        } else {
            None
        };
        if let Some(r) = err {
            self.reject(slot, op, r);
            return false;
        }
        p.mana -= cost;
        true
    }

    fn aim(&self, slot: usize, x: f32, y: f32) -> Option<(f32, f32)> {
        let (dx, dy) = (x - self.xs[slot], y - self.ys[slot]);
        let l = (dx * dx + dy * dy).sqrt();
        (l > 0.5).then(|| (dx / l, dy / l))
    }

    fn on_bolt(&mut self, slot: usize, x: f32, y: f32) {
        let Some((dx, dy)) = self.aim(slot, x, y) else { return self.reject(slot, C_BOLT, R_BAD_INPUT) };
        let ready = self.players[slot].as_ref().unwrap().rdy_bolt;
        if !self.can_cast(slot, C_BOLT, ready, BOLT_COST) {
            return;
        }
        let tick = self.tick;
        let p = self.players[slot].as_mut().unwrap();
        let r = p.ranks;
        p.rdy_bolt = tick + BOLT_CD - 2 * r[U_QUICKCAST] as u32;
        let element = p.element;
        let speed = BOLT_SPEED * (1.0 + 0.3 * r[U_SWIFT] as f32) * if element == E_STORM { STORM_SPEED } else { 1.0 };
        let dmg = ELEM_DMG[element as usize] + 6.0 * r[U_SEARING] as f32;
        let n = 1 + r[U_SPLIT] as i32;
        let base = dy.atan2(dx);
        for k in 0..n {
            let off = (k as f32 - (n - 1) as f32 / 2.0) * 0.21;
            let a = base + off;
            let (c, s) = (a.cos(), a.sin());
            self.bolts.push(Bolt {
                owner: slot,
                owner_id: self.ids[slot],
                plane: self.layers[slot],
                x: self.xs[slot] + c * 8.0,
                y: self.ys[slot] + s * 8.0,
                vx: c * speed,
                vy: s * speed,
                left: BOLT_TICKS,
                dmg,
                element,
                pierced: 0,
            });
        }
    }

    fn on_ward(&mut self, slot: usize, x: f32, y: f32) {
        let Some((dx, dy)) = self.aim(slot, x, y) else { return self.reject(slot, C_WARD, R_BAD_INPUT) };
        let ready = self.players[slot].as_ref().unwrap().rdy_ward;
        if !self.can_cast(slot, C_WARD, ready, WARD_COST) {
            return;
        }
        let tick = self.tick;
        let (px, py) = (self.xs[slot], self.ys[slot]);
        let d = ((x - px).powi(2) + (y - py).powi(2)).sqrt().min(WARD_RANGE).max(20.0);
        let (cx, cy) = (px + dx * d, py + dy * d);
        let p = self.players[slot].as_mut().unwrap();
        let bul = p.ranks[U_BULWARK] as i32;
        p.rdy_ward = tick + WARD_CD;
        let plane = self.layers[slot];
        // a line of cells across the aim direction
        let (nx, ny) = (-dy, dx);
        let span = 1 + bul;
        let mut cells = Vec::new();
        for k in -span..=span {
            let (wx, wy) = (cx + nx * k as f32 * CELL * 0.9, cy + ny * k as f32 * CELL * 0.9);
            if !(0.0..WORLD).contains(&wx) || !(0.0..WORLD).contains(&wy) {
                continue;
            }
            let (gx, gy) = cell_xy(wx, wy);
            let c = (gy * GRID + gx) as u32;
            if !cells.contains(&c) {
                cells.push(c);
            }
        }
        let until = tick + WARD_TICKS + 40 * bul as u32;
        for &c in &cells {
            let e = self.ward_cells.entry(ward_key(plane, c)).or_insert(0);
            *e = (*e).max(until);
        }
        self.wards.push(Ward { owner_id: self.ids[slot], plane, cells, angle: ny.atan2(nx), until });
    }

    fn on_decoy(&mut self, slot: usize, x: f32, y: f32) {
        let Some((dx, dy)) = self.aim(slot, x, y) else { return self.reject(slot, C_DECOY, R_BAD_INPUT) };
        let ready = self.players[slot].as_ref().unwrap().rdy_decoy;
        if !self.can_cast(slot, C_DECOY, ready, DECOY_COST) {
            return;
        }
        let tick = self.tick;
        let p = self.players[slot].as_mut().unwrap();
        p.rdy_decoy = tick + DECOY_CD;
        let n = 1 + p.ranks[U_MIRROR] as i32;
        let until = tick + DECOY_TICKS + 40 * p.ranks[U_MIRROR] as u32;
        let bloom = p.ranks[U_BLOOM] > 0;
        let base = dy.atan2(dx);
        for k in 0..n {
            let a = base + (k as f32 - (n - 1) as f32 / 2.0) * 0.9;
            self.decoys.push(Decoy {
                owner: slot,
                owner_id: self.ids[slot],
                plane: self.layers[slot],
                look: self.states[slot],
                x: self.xs[slot],
                y: self.ys[slot],
                dx: a.cos(),
                dy: a.sin(),
                until,
                bloom,
            });
        }
    }

    /// Plane Blink: attune to a plane your level has opened; the client then
    /// sends core LAYER, which accepts that plane for the next 2 s.
    fn on_blink(&mut self, slot: usize, plane: u8) {
        if plane >= 4 || plane == self.layers[slot] {
            return self.reject(slot, C_BLINK, R_BAD_INPUT);
        }
        let p = self.players[slot].as_ref().unwrap();
        if p.level < PLANE_LEVEL[plane as usize] {
            return self.reject(slot, C_BLINK, R_PLANE_LOCKED);
        }
        let ready = p.rdy_blink;
        if !self.can_cast(slot, C_BLINK, ready, BLINK_COST) {
            return;
        }
        let tick = self.tick;
        let p = self.players[slot].as_mut().unwrap();
        p.rdy_blink = tick + (BLINK_CD * 0.7f32.powi(p.ranks[U_PHASE] as i32)) as u32;
        p.attune = (plane, tick + ATTUNE_TICKS);
        self.event(slot, EV_ATTUNED, |e| {
            e.u8(plane);
        });
    }

    fn on_element(&mut self, slot: usize, element: u8) {
        if !(E_FIRE..=E_ARCANE).contains(&element) {
            return self.reject(slot, C_ELEMENT, R_BAD_INPUT);
        }
        let p = self.players[slot].as_mut().unwrap();
        if p.element != E_PLAIN {
            return self.reject(slot, C_ELEMENT, R_BAD_STATE);
        }
        p.element = element;
    }

    fn on_pick(&mut self, slot: usize, index: u8) {
        let p = self.players[slot].as_mut().unwrap();
        if p.picks == 0 || index >= p.offer_n {
            return self.reject(slot, C_PICK, R_BAD_STATE);
        }
        let u = p.offer[index as usize] as usize;
        p.ranks[u] += 1;
        p.picks -= 1;
        if u == U_VITALITY {
            p.max_hp += 25.0;
            if p.alive() {
                p.hp += 25.0;
            }
        }
        if p.picks > 0 {
            self.roll_offer(slot);
        } else {
            self.players[slot].as_mut().unwrap().offer_n = 0;
        }
        self.send_offer(slot);
    }

    // ------------------------------------------------------------ mana, damage, death

    /// Mana is XP: every mana gained also counts toward your level.
    fn gain(&mut self, slot: usize, amount: f32) {
        let p = self.players[slot].as_mut().unwrap();
        p.mana += amount;
        p.xp += amount;
        let lv = level_for(p.xp);
        if lv <= p.level {
            return;
        }
        let ups = lv - p.level;
        p.level = lv;
        p.picks += ups;
        p.max_hp += HP_PER_LEVEL * ups as f32;
        if p.alive() {
            p.hp += HP_PER_LEVEL * ups as f32;
        }
        if p.offer_n == 0 {
            self.roll_offer(slot);
        }
        self.send_offer(slot);
        self.event(slot, EV_LEVEL, |e| {
            e.u8(lv);
        });
        if lv == MAX_LEVEL {
            let name = self.names[slot].clone();
            self.feed(FEED_CROWNED, self.ids[slot], &name);
        }
    }

    fn siphon(&self, slot: usize) -> f32 {
        1.0 + 0.5 * self.players[slot].as_ref().unwrap().ranks[U_SIPHON] as f32
    }

    /// `attacker` is a slot that must still hold `attacker_id` to be credited.
    fn damage(&mut self, attacker: usize, attacker_id: u32, victim: usize, dmg: f32) {
        let tick = self.tick;
        let credit = attacker != usize::MAX && self.alive[attacker] && self.ids[attacker] == attacker_id;
        let v = self.players[victim].as_mut().unwrap();
        if !v.alive() {
            return;
        }
        v.hp -= dmg;
        v.last_hurt = tick;
        self.fx_dmg[victim] = (self.fx_dmg[victim] as f32 + dmg).min(255.0) as u8;
        let dead = v.hp <= 0.0;
        if credit {
            let s = self.siphon(attacker);
            self.gain(attacker, HIT_MANA * s);
        }
        if !dead {
            return;
        }
        // death: a harmless wisp in place for 3 s; carried mana drops to the killer
        let v = self.players[victim].as_mut().unwrap();
        v.hp = 0.0;
        v.burn_until = 0;
        v.wisp_until = tick + WISP_TICKS;
        let dropped = v.mana;
        v.mana = 0.0;
        let (kid, kname) = if credit { (attacker_id, self.names[attacker].clone()) } else { (0, String::new()) };
        let vname = self.names[victim].clone();
        let vid = self.ids[victim];
        self.event(victim, EV_DIED, |e| {
            e.u32(kid).str(&kname).u32(dropped as u32);
        });
        if credit {
            let won = (dropped * KILL_SHARE + KILL_BONUS) * self.siphon(attacker);
            self.gain(attacker, won);
            self.event(attacker, EV_KILLED, |e| {
                e.u32(vid).str(&vname).u32(won as u32);
            });
        }
    }

    // ------------------------------------------------------------ simulation

    fn simulate(&mut self) {
        let tick = self.tick;
        // core movement: identical for every wizard, alive or wisp
        for slot in 0..self.alive.len() {
            if !self.alive[slot] {
                continue;
            }
            let (dx, dy) = self.dirs[slot];
            if dx == 0.0 && dy == 0.0 {
                continue;
            }
            let (nx, ny) = step_terrain(&self.map, self.xs[slot], self.ys[slot], dx, dy, self.layers[slot]);
            self.xs[slot] = nx;
            self.ys[slot] = ny;
        }

        // the Ley Nexus jumps every 60 s (the core hotspot path)
        let k = (tick / core().hotspot.every_ticks) as u64;
        let jumped = k != self.nexus_k;
        if jumped {
            self.nexus.seek(k, &self.map);
            self.nexus_k = k;
            let b = &mut self.bcast;
            let a = begin(b, S_HOTSPOT);
            b.u32(tick).f32(self.nexus.x as f32).f32(self.nexus.y as f32).f32(core().hotspot.radius as f32);
            end(b, a);
            self.feed(FEED_NEXUS, 0, "");
        }

        self.fly_bolts();
        self.walk_decoys();
        if !self.wards.is_empty() {
            self.wards.retain(|w| w.until > tick);
            self.ward_cells.retain(|_, u| *u > tick);
        }

        // fire: burning wizards take BURN_DMG every second
        if tick % TICK_HZ == 0 {
            let mut burns = Vec::new();
            for slot in 0..self.alive.len() {
                if let Some(p) = self.players[slot].as_mut().filter(|p| p.alive() && p.burn_until > tick) {
                    burns.push((p.burn_by, slot));
                }
            }
            for ((a, aid), v) in burns {
                self.damage(a, aid, v, BURN_DMG);
            }
        }

        // channel, trickle, drain, regen, revive, flags, self packet
        let (nx, ny) = (self.nexus.x as f32, self.nexus.y as f32);
        let r2 = (core().hotspot.radius as f32).powi(2);
        let dt = 1.0 / TICK_HZ as f32;
        for slot in 0..self.alive.len() {
            if !self.alive[slot] {
                continue;
            }
            let plane = self.layers[slot];
            let p = self.players[slot].as_mut().unwrap();
            if p.wisp_until != 0 && tick >= p.wisp_until {
                p.wisp_until = 0;
                p.hp = p.max_hp;
                self.event(slot, EV_REVIVED, |_| {});
            }
            let p = self.players[slot].as_mut().unwrap();
            let alive = p.alive();
            if alive {
                if plane == 0 {
                    let (dx, dy) = (self.xs[slot] - nx, self.ys[slot] - ny);
                    let gain = if dx * dx + dy * dy <= r2 {
                        NEXUS_RATE * (1.0 + 0.35 * p.ranks[U_AFFINITY] as f32) * dt
                    } else if p.mana < TRICKLE_CAP {
                        TRICKLE_RATE * dt
                    } else {
                        0.0
                    };
                    if gain > 0.0 {
                        self.gain(slot, gain);
                    }
                } else {
                    p.mana = (p.mana - PLANE_DRAIN * dt).max(0.0);
                }
                let p = self.players[slot].as_mut().unwrap();
                if p.hp < p.max_hp && tick.wrapping_sub(p.last_hurt) > REGEN_DELAY {
                    p.hp = (p.hp + REGEN_RATE * dt).min(p.max_hp);
                }
            }
            let p = self.players[slot].as_mut().unwrap();
            self.states[slot] = pack_flags(plane, !alive, p.level, alive && p.hp < p.max_hp * HURT_SHARE);
            // your own numbers, only when something you can see changed (1 Hz keepalive)
            let mut b = [0u8; SELF_LEN];
            {
                let mut w = &mut b[..];
                let mut put = |v: &[u8]| {
                    let (h, t) = std::mem::take(&mut w).split_at_mut(v.len());
                    h.copy_from_slice(v);
                    w = t;
                };
                put(&(p.hp.max(0.0).ceil() as u16).to_le_bytes());
                put(&(p.max_hp as u16).to_le_bytes());
                put(&(p.mana as u32).to_le_bytes());
                put(&(p.xp as u32).to_le_bytes());
                put(&[p.level, p.picks]);
                put(&p.rdy_bolt.to_le_bytes());
                put(&p.rdy_ward.to_le_bytes());
                put(&p.rdy_decoy.to_le_bytes());
                put(&p.rdy_blink.to_le_bytes());
                put(&[if tick <= p.attune.1 { p.attune.0 } else { 255 }]);
                put(&p.wisp_until.to_le_bytes());
                put(&(p.use_total.min(u32::MAX as u64) as u32).to_le_bytes());
            }
            let pk = &mut self.self_pk[slot];
            pk.clear();
            if b != p.sent_self || tick.wrapping_sub(p.sent_self_at) >= TICK_HZ {
                p.sent_self = b;
                p.sent_self_at = tick;
                let a = begin(pk, S_SELF);
                pk.extend_from_slice(&b);
                end(pk, a);
            }
        }

        self.build_spell_recs();

        // minimap
        if tick % DENSITY_EVERY == 0 || jumped {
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
            b.u32(tick).u32(self.online as u32);
            b.extend_from_slice(&dens);
            end(b, a);
            self.last_world.clear();
            self.last_world.extend_from_slice(&b[a..]);
        }
    }

    /// Bolts fly straight on their plane; wards on that plane stop them, the
    /// first decoy or wizard (not the caster, not a wisp) they touch takes it.
    /// Nearest living wizard on `plane` within `range` of (x, y), skipping two
    /// ids, read from last tick's grid; `ahead` = only those in front of (hx, hy).
    fn nearest_wizard(&self, x: f32, y: f32, plane: u8, range: f32, skip: (u32, u32), ahead: Option<(f32, f32)>) -> Option<usize> {
        let g = &self.grid;
        if g.items.is_empty() {
            return None;
        }
        let (gx, gy) = cell_xy(x, y);
        let span = (range / CELL).ceil() as usize;
        let mut best = (range * range, None);
        for cy in gy.saturating_sub(span)..=(gy + span).min(GRID - 1) {
            let row = cy * GRID;
            let (x0, x1) = (gx.saturating_sub(span), (gx + span).min(GRID - 1));
            let (a, z) = (g.start[row + x0] as usize, g.start[row + x1 + 1] as usize);
            for &q in &g.items[a..z] {
                let q = q as usize;
                if !self.alive[q] || self.layers[q] != plane || self.ids[q] == skip.0 || self.ids[q] == skip.1 {
                    continue;
                }
                let (dx, dy) = (self.xs[q] - x, self.ys[q] - y);
                let d2 = dx * dx + dy * dy;
                if d2 >= best.0 || !self.players[q].as_ref().unwrap().alive() {
                    continue;
                }
                if let Some((hx, hy)) = ahead {
                    if dx * hx + dy * hy < 0.5 * d2.sqrt() * (hx * hx + hy * hy).sqrt() {
                        continue; // more than 60 degrees off the bolt's heading
                    }
                }
                best = (d2, Some(q));
            }
        }
        best.1
    }

    fn fly_bolts(&mut self) {
        if self.bolts.is_empty() {
            return;
        }
        let mut bolts = std::mem::take(&mut self.bolts);
        // arcane bolts bend toward the nearest enemy ahead of them
        for b in bolts.iter_mut().filter(|b| b.element == E_ARCANE) {
            if let Some(q) = self.nearest_wizard(b.x, b.y, b.plane, SEEK_RANGE, (b.owner_id, b.pierced), Some((b.vx, b.vy))) {
                let want = (self.ys[q] - b.y).atan2(self.xs[q] - b.x);
                let have = b.vy.atan2(b.vx);
                let mut turn = want - have;
                while turn > std::f32::consts::PI {
                    turn -= std::f32::consts::TAU;
                }
                while turn < -std::f32::consts::PI {
                    turn += std::f32::consts::TAU;
                }
                let a = have + turn.clamp(-SEEK_TURN, SEEK_TURN);
                let sp = (b.vx * b.vx + b.vy * b.vy).sqrt();
                (b.vx, b.vy) = (a.cos() * sp, a.sin() * sp);
            }
        }
        // (attacker slot, attacker id, victim, damage, element, x, y)
        let mut hits: Vec<(usize, u32, usize, f32, u8, f32, f32)> = Vec::new();
        let mut blocked: Vec<(u8, u8, f32, f32)> = Vec::new();
        bolts.retain_mut(|b| {
            if b.left == 0 {
                return false;
            }
            b.left -= 1;
            let speed = (b.vx * b.vx + b.vy * b.vy).sqrt();
            let steps = (speed / 7.0).ceil().max(1.0) as i32;
            let (sx, sy) = (b.vx / steps as f32, b.vy / steps as f32);
            'step: for _ in 0..steps {
                b.x += sx;
                b.y += sy;
                if !(0.0..WORLD).contains(&b.x) || !(0.0..WORLD).contains(&b.y) {
                    return false;
                }
                let (gx, gy) = cell_xy(b.x, b.y);
                if !self.ward_cells.is_empty() && self.ward_cells.contains_key(&ward_key(b.plane, (gy * GRID + gx) as u32)) {
                    blocked.push((b.plane, b.element, b.x, b.y));
                    return false;
                }
                // decoys first: they're illusions in the line of fire
                if let Some(i) = self.decoys.iter().position(|d| {
                    d.plane == b.plane && d.owner_id != b.owner_id && d.until != 0 && (d.x - b.x).powi(2) + (d.y - b.y).powi(2) <= BOLT_HIT_R * BOLT_HIT_R
                }) {
                    self.decoys[i].until = 0; // popped; bloom handled in walk_decoys
                    blocked.push((b.plane, b.element, b.x, b.y));
                    if b.element == E_FROST && b.pierced == 0 {
                        b.pierced = u32::MAX; // frost shatters through one illusion
                        continue;
                    }
                    return false;
                }
                // wizards: the grid from last tick, read at this tick's positions
                let g = &self.grid;
                if g.items.is_empty() {
                    continue;
                }
                for cy in gy.saturating_sub(1)..=(gy + 1).min(GRID - 1) {
                    let row = cy * GRID;
                    let (x0, x1) = (gx.saturating_sub(1), (gx + 1).min(GRID - 1));
                    let (a, z) = (g.start[row + x0] as usize, g.start[row + x1 + 1] as usize);
                    for &q in &g.items[a..z] {
                        let q = q as usize;
                        if !self.alive[q] || self.layers[q] != b.plane || self.ids[q] == b.owner_id || self.ids[q] == b.pierced {
                            continue;
                        }
                        if (self.xs[q] - b.x).powi(2) + (self.ys[q] - b.y).powi(2) > BOLT_HIT_R * BOLT_HIT_R {
                            continue;
                        }
                        if !self.players[q].as_ref().unwrap().alive() {
                            continue;
                        }
                        hits.push((b.owner, b.owner_id, q, b.dmg, b.element, b.x, b.y));
                        if b.element == E_FROST && b.pierced == 0 {
                            b.pierced = self.ids[q]; // pierce: keep flying, can hit one more
                            continue 'step;
                        }
                        return false;
                    }
                }
            }
            true
        });
        self.bolts = bolts;
        let tick = self.tick;
        for (plane, element, x, y) in blocked {
            self.impacts.push((K_IMPACT, plane | element << 2, 0, x, y));
        }
        for (a, aid, v, d, element, x, y) in hits {
            let plane = self.layers[v];
            self.impacts.push((K_IMPACT, plane | element << 2, self.ids[v], x, y));
            self.damage(a, aid, v, d);
            match element {
                E_FIRE => {
                    if let Some(p) = self.players[v].as_mut().filter(|p| p.alive()) {
                        p.burn_until = tick + BURN_TICKS;
                        p.burn_by = (a, aid);
                    }
                }
                E_STORM => {
                    if let Some(q) = self.nearest_wizard(self.xs[v], self.ys[v], plane, ARC_RANGE, (aid, self.ids[v]), None) {
                        self.impacts.push((K_ARC, plane | element << 2, self.ids[q], self.xs[v], self.ys[v]));
                        self.damage(a, aid, q, (d * ARC_SHARE).round());
                    }
                }
                _ => {}
            }
        }
    }

    fn walk_decoys(&mut self) {
        if self.decoys.is_empty() {
            return;
        }
        let tick = self.tick;
        let mut blooms = Vec::new();
        self.decoys.retain_mut(|d| {
            if d.until == 0 {
                if d.bloom {
                    blooms.push((d.owner, d.owner_id, d.plane, d.x, d.y));
                }
                return false;
            }
            if tick >= d.until {
                return false;
            }
            d.x = (d.x + d.dx * DECOY_SPEED).clamp(0.0, WORLD);
            d.y = (d.y + d.dy * DECOY_SPEED).clamp(0.0, WORLD);
            true
        });
        for (owner, oid, plane, x, y) in blooms {
            let mut victims = Vec::new();
            let (gx, gy) = cell_xy(x, y);
            let g = &self.grid;
            for cy in gy.saturating_sub(2)..=(gy + 2).min(GRID - 1) {
                let row = cy * GRID;
                let (a, z) = (g.start[row + gx.saturating_sub(2)] as usize, g.start[row + (gx + 2).min(GRID - 1) + 1] as usize);
                for &q in &g.items[a..z] {
                    let q = q as usize;
                    if self.alive[q] && self.layers[q] == plane && self.ids[q] != oid && (self.xs[q] - x).powi(2) + (self.ys[q] - y).powi(2) <= BLOOM_R * BLOOM_R {
                        victims.push(q);
                    }
                }
            }
            for q in victims {
                self.damage(owner, oid, q, BLOOM_DMG);
            }
        }
    }

    fn build_spell_recs(&mut self) {
        self.spell_recs.clear();
        if self.bolts.is_empty() && self.decoys.is_empty() && self.wards.is_empty() && self.impacts.is_empty() {
            return;
        }
        let mut push = |kind: u8, extra: u8, owner: u32, x: f32, y: f32, a: f32| {
            let mut r = [0u8; SPELL_REC];
            r[0] = kind;
            r[1] = extra;
            r[2..6].copy_from_slice(&owner.to_le_bytes());
            r[6..10].copy_from_slice(&x.to_le_bytes());
            r[10..14].copy_from_slice(&y.to_le_bytes());
            r[14..18].copy_from_slice(&a.to_le_bytes());
            self.spell_recs.push((spell_bucket(x, y), x, y, r));
        };
        for b in &self.bolts {
            push(K_BOLT, b.plane | b.element << 2, b.owner_id, b.x, b.y, b.vy.atan2(b.vx));
        }
        for &(kind, extra, who, x, y) in &self.impacts {
            push(kind, extra, who, x, y, 0.0);
        }
        self.impacts.clear();
        for d in &self.decoys {
            push(K_DECOY, d.look, d.owner_id, d.x, d.y, d.dy.atan2(d.dx));
        }
        for w in &self.wards {
            for &c in &w.cells {
                let (gx, gy) = (c as usize % GRID, c as usize / GRID);
                push(K_WARD, w.plane, w.owner_id, (gx as f32 + 0.5) * CELL, (gy as f32 + 0.5) * CELL, w.angle);
            }
        }
        self.spell_recs.sort_unstable_by_key(|r| r.0);
    }

    // ------------------------------------------------------------ fan-out

    fn encode_and_grid(&mut self) {
        let n = self.alive.len();
        let (recs, changed) = (&mut self.recs, &mut self.changed);
        let (ids, xs, ys, states, prev, alive) =
            (&self.ids, &self.xs, &self.ys, &self.states, &mut self.prev_states, &self.alive);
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
        // Counting sort by cell, on this thread: for ~10k players a handful of
        // linear passes beats a parallel sort and its fork/join overhead.
        let gr = &mut self.grid;
        let (xs, ys, alive) = (&self.xs, &self.ys, &self.alive);
        let cells = GRID * GRID;
        let start = &mut gr.start;
        start.fill(0);
        let mut total = 0u32;
        for i in 0..n {
            if alive[i] {
                let (cx, cy) = cell_xy(xs[i], ys[i]);
                start[cy * GRID + cx] += 1;
                total += 1;
            }
        }
        // running totals: start[c] = end of cell c
        let mut run = 0u32;
        for s in start[..cells].iter_mut() {
            run += *s;
            *s = run;
        }
        start[cells] = total;
        gr.items.clear();
        gr.items.resize(total as usize, 0);
        // backwards, so each cell keeps ascending player order; start[c] ends at the cell's first slot
        for i in (0..n).rev() {
            if alive[i] {
                let (cx, cy) = cell_xy(xs[i], ys[i]);
                let c = cy * GRID + cx;
                start[c] -= 1;
                gr.items[start[c] as usize] = i as u32;
            }
        }
        let (ids, changed, fs, fd) = (&self.ids, &self.changed, &self.fx_surge, &self.fx_dmg);
        gr.px.clear();
        gr.px.extend(gr.items.iter().map(|&q| xs[q as usize]));
        gr.py.clear();
        gr.py.extend(gr.items.iter().map(|&q| ys[q as usize]));
        gr.gid.clear();
        gr.gid.extend(gr.items.iter().map(|&q| ids[q as usize]));
        gr.fl.clear();
        gr.fl.extend(gr.items.iter().map(|&q| {
            let q = q as usize;
            let mut f = 0;
            if changed[q] {
                f |= FL_CHANGED;
            }
            if fs[q] != 0 || fd[q] != 0 {
                f |= FL_FX;
            }
            f
        }));
        gr.hot.clear();
        for (j, &f) in gr.fl.iter().enumerate() {
            if f & (FL_CHANGED | FL_FX) != 0 {
                let (cx, cy) = cell_xy(gr.px[j], gr.py[j]);
                gr.hot.push(((cy * GRID + cx) as u32, j as u32));
            }
        }
    }

    fn fanout(&mut self, stats: &NetStats) -> u64 {
        let bcast = Arc::new(std::mem::take(&mut self.bcast));
        let bchunks = if self.udp { crate::udp::chunk_broadcast(&bcast) } else { Vec::new() };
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
            recs: &self.recs,
            fx_surge: &self.fx_surge,
            fx_dmg: &self.fx_dmg,
            self_pk: &self.self_pk,
            spell_recs: &self.spell_recs,
            grid: &self.grid,
            bcast: &bcast,
            udp: self.udp,
        };
        let players = &self.players;
        let views = ViewsPtr(self.views.as_mut_ptr(), self.views.len());
        let job = |v: usize| -> u64 {
                if !ctx.alive[v] {
                    return 0u64;
                }
                // SAFETY: each player index is handed to exactly one block,
                // so no two workers ever hold the same View.
                let view = unsafe { views.get(v) };
                let p = players[v].as_ref().unwrap();
                let sh = match &p.shared {
                    Peer::Udp(s) => {
                        // STATE records go from the world's encoded records straight into the packet
                        let n = TL.with(|tl| {
                            let tl = &mut *tl.borrow_mut();
                            build_view(v, view, &ctx, tl);
                            crate::udp::send_tick(s, &view.events, &bchunks, &view.out, (&tl.sends, ctx.recs), &view.unrel, ctx.tick, stats)
                        });
                        view.events.clear();
                        view.out.clear();
                        view.unrel.clear();
                        return n;
                    }
                    Peer::Tcp(sh) => {
                        TL.with(|tl| build_view(v, view, &ctx, &mut tl.borrow_mut()));
                        sh
                    }
                };
                let mut o = sh.out.lock().unwrap();
                if o.bytes > crate::net::MAX_BACKLOG {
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
        };
        // Stable send order: players go out in index order, a block at a time.
        // Workers take the next block from a shared counter (so a slow or
        // preempted worker doesn't hold anyone up), and each block is sent as
        // soon as it's built. A player's place in the order, and so its
        // delivery time within the tick, then barely moves from tick to tick:
        // the bots judge each player's lateness against its own best tick.
        // With --pace-ms, blocks are also spread over at least that long, so a
        // light tick doesn't leave the network card in one burst.
        let n = ctx.alive.len();
        let nblocks = n.div_ceil(FAN_BLOCK);
        let cursor = std::sync::atomic::AtomicUsize::new(0);
        let total = std::sync::atomic::AtomicU64::new(0);
        let (t0, pace, udp) = (Instant::now(), self.pace, self.udp);
        rayon::broadcast(|_| {
            let mut mine = 0u64;
            loop {
                let b = cursor.fetch_add(1, Ordering::Relaxed);
                if b >= nblocks {
                    break;
                }
                if !pace.is_zero() {
                    let due = t0 + pace.mul_f64(b as f64 / nblocks as f64);
                    let now = Instant::now();
                    if due > now {
                        std::thread::sleep(due - now);
                    }
                }
                for v in b * FAN_BLOCK..((b + 1) * FAN_BLOCK).min(n) {
                    mine += job(v);
                }
                if udp {
                    crate::udp::flush_local(stats);
                }
            }
            total.fetch_add(mine, Ordering::Relaxed);
        });
        let bytes = total.into_inner();
        if self.udp {
            crate::udp::flush_workers(stats);
        }
        bytes
    }

    pub fn end_tick(&mut self) {
        for i in 0..self.fx_surge.len() {
            self.fx_surge[i] = 0;
            self.fx_dmg[i] = 0;
        }
        self.bcast.clear();
        self.tick += 1;
    }
}

/// Players per fan-out block: big enough that a block's sends fill sendmmsg
/// batches (16 ports), small enough that blocks balance across the workers.
const FAN_BLOCK: usize = 128;

fn build_view(v: usize, view: &mut View, c: &FanCtx, tl: &mut Tl) {
    let n = c.alive.len();
    if tl.stamp.len() < n {
        tl.stamp.resize(n, 0);
    }
    tl.gen = tl.gen.wrapping_add(2);
    if tl.gen < 2 {
        tl.stamp.iter_mut().for_each(|s| *s = 0);
        tl.gen = 2;
    }
    let was = (tl.gen as u32) << 16;
    let kept = ((tl.gen + 1) as u32) << 16;
    // Separate borrows of each list, so the hot loop below keeps their
    // pointers in registers instead of reloading them after every push.
    let stamp: &mut [u32] = &mut tl.stamp[..];
    // Owned locals (moved back below), so their lengths live in registers.
    let mut sends = std::mem::take(&mut tl.sends);
    let mut enters = std::mem::take(&mut tl.enters);
    let mut fxs = std::mem::take(&mut tl.fx);
    let mut vis_new = std::mem::take(&mut view.vis_new);
    for &(idx, id) in &view.vis {
        stamp[idx as usize] = was | (id & 0xffff);
    }
    sends.clear();
    enters.clear();
    fxs.clear();
    vis_new.clear();

    let (vx, vy) = (c.xs[v], c.ys[v]);
    let tick = c.tick;
    // Staggered far ring. CORE asks for far players (50-155) at least every 4th
    // tick and lets them take up to 4 ticks to enter or leave; only the 50-unit
    // ring is needed every tick. So each viewer scans the whole 155-unit ring on
    // one tick in four (its phase), and on the other three only the near ring,
    // plus this tick's few changed or flashing players further out (`grid.hot`).
    let full = (tick as usize).wrapping_add(v) % FAR_EVERY as usize == 0;
    let g = c.grid;
    let mut still_seen = 0usize; // last tick's visible players seen again
    let r = if full { AOI_KEEP } else { NEAR };
    let (_, y0) = cell_xy(0.0, (vy - r).max(0.0));
    let (_, y1) = cell_xy(0.0, (vy + r).max(0.0));
    for gy in y0..=y1 {
        let (top, bot) = (gy as f32 * CELL, (gy + 1) as f32 * CELL);
        let dy = if vy < top { top - vy } else if vy > bot { vy - bot } else { 0.0 };
        if dy > r {
            continue;
        }
        let w = (r * r - dy * dy).sqrt() + 0.01;
        let (x0, _) = cell_xy((vx - w).max(0.0), 0.0);
        let (x1, _) = cell_xy((vx + w).max(0.0), 0.0);
        let row = gy * GRID;
        let a = g.start[row + x0] as usize;
        let b = g.start[row + x1 + 1] as usize;
        let cells = g.items[a..b].iter().zip(&g.px[a..b]).zip(&g.py[a..b]).zip(&g.gid[a..b]).zip(&g.fl[a..b]);
        // Branch-free: every candidate is written to each list's spare
        // capacity and the list only grows (k += cond) when it qualifies, so
        // near/far, seen/unseen and in/out of range never mispredict.
        let m = b - a;
        vis_new.reserve(m);
        sends.reserve(m);
        enters.reserve(m);
        fxs.reserve(m);
        let (lv, ls, le, lf) = (vis_new.len(), sends.len(), enters.len(), fxs.len());
        let (mut kv, mut ks, mut ke, mut kf) = (0usize, 0usize, 0usize, 0usize);
        {
            let vb = vis_new.spare_capacity_mut();
            let sb = sends.spare_capacity_mut();
            let eb = enters.spare_capacity_mut();
            let fb = fxs.spare_capacity_mut();
            if full {
                for ((((&q, &x), &y), &id), &f) in cells {
                    let dx = x - vx;
                    let dy = y - vy;
                    let d2 = dx * dx + dy * dy;
                    let qi = q as usize;
                    let st = stamp[qi];
                    let seen = st == was | (id & 0xffff);
                    let vis = (d2 <= AOI_KEEP * AOI_KEEP) & (qi != v) & (seen | (d2 <= AOI * AOI));
                    stamp[qi] = if vis { kept | (id & 0xffff) } else { st };
                    vb[kv].write((q, id));
                    kv += vis as usize;
                    still_seen += (vis & seen) as usize;
                    // everyone in view gets a record on this viewer's full tick
                    sb[ks].write(q);
                    ks += vis as usize;
                    eb[ke].write(q);
                    ke += (vis & !seen) as usize;
                    fb[kf].write(q);
                    kf += (vis & (f & FL_FX != 0)) as usize;
                }
            } else {
                // near ring only: vis_new collects just the newcomers, appended to vis below
                for ((((&q, &x), &y), &id), &f) in cells {
                    let dx = x - vx;
                    let dy = y - vy;
                    let d2 = dx * dx + dy * dy;
                    let qi = q as usize;
                    let seen = stamp[qi] == was | (id & 0xffff);
                    let vis = (d2 <= NEAR * NEAR) & (qi != v);
                    vb[kv].write((q, id));
                    kv += (vis & !seen) as usize;
                    sb[ks].write(q);
                    ks += vis as usize;
                    eb[ke].write(q);
                    ke += (vis & !seen) as usize;
                    fb[kf].write(q);
                    kf += (vis & (f & FL_FX != 0)) as usize;
                }
            }
        }
        // SAFETY: the first k slots of each spare capacity were written above.
        unsafe {
            vis_new.set_len(lv + kv);
            sends.set_len(ls + ks);
            enters.set_len(le + ke);
            fxs.set_len(lf + kf);
        }
    }
    if !full && !g.hot.is_empty() {
        // far players already in view whose flags changed or who flashed this tick
        let (_, y0) = cell_xy(0.0, (vy - AOI_KEEP).max(0.0));
        let (_, y1) = cell_xy(0.0, (vy + AOI_KEEP).max(0.0));
        for gy in y0..=y1 {
            let (top, bot) = (gy as f32 * CELL, (gy + 1) as f32 * CELL);
            let dy = if vy < top { top - vy } else if vy > bot { vy - bot } else { 0.0 };
            if dy > AOI_KEEP {
                continue;
            }
            let w = (AOI_KEEP * AOI_KEEP - dy * dy).sqrt() + 0.01;
            let (x0, _) = cell_xy((vx - w).max(0.0), 0.0);
            let (x1, _) = cell_xy((vx + w).max(0.0), 0.0);
            let (k0, k1) = ((gy * GRID + x0) as u32, (gy * GRID + x1) as u32);
            let s = g.hot.partition_point(|h| h.0 < k0);
            for &(cell, j) in &g.hot[s..] {
                if cell > k1 {
                    break;
                }
                let j = j as usize;
                let q = g.items[j];
                let (dx, dy) = (g.px[j] - vx, g.py[j] - vy);
                let d2 = dx * dx + dy * dy;
                // (the near ring above already handled everyone within NEAR)
                if q as usize == v || d2 <= NEAR * NEAR || d2 > AOI_KEEP * AOI_KEEP || stamp[q as usize] != was | (g.gid[j] & 0xffff) {
                    continue;
                }
                let f = g.fl[j];
                if f & FL_CHANGED != 0 {
                    sends.push(q);
                }
                if f & FL_FX != 0 {
                    fxs.push(q);
                }
            }
        }
    }
    tl.sends = sends;
    tl.enters = enters;
    tl.fx = fxs;
    if !full {
        view.vis.extend_from_slice(&vis_new);
        vis_new.clear();
    }
    view.vis_new = vis_new;
    if c.fx_surge[v] != 0 || c.fx_dmg[v] != 0 {
        tl.fx.push(v as u32);
    }

    let out = &mut view.out;
    for &q in &tl.enters {
        let q = q as usize;
        let a = begin(out, S_INFO);
        out.u32(c.ids[q]).str(&c.names[q]);
        end(out, a);
    }
    {
        let st = if c.udp { &mut view.unrel } else { &mut *out };
        // over UDP, send_tick writes STATE straight from tl.sends into the datagrams
        if !c.udp {
            for chunk in tl.sends.chunks(STATE_MAX_RECORDS) {
                let a = begin(st, S_STATE);
                st.u32(tick).u16(chunk.len() as u16);
                for &q in chunk {
                    st.extend_from_slice(&c.recs[q as usize]);
                }
                end(st, a);
            }
        }
        // Ley Wars cosmetics ride the unreliable lane: next tick replaces a lost one
        st.extend_from_slice(&c.self_pk[v]);
        for chunk in tl.fx.chunks(FX_PER_FRAME) {
            let a = begin(st, S_FX);
            st.u16(chunk.len() as u16);
            for &q in chunk {
                st.u32(c.ids[q as usize]).u8(c.fx_surge[q as usize]).u8(c.fx_dmg[q as usize]);
            }
            end(st, a);
        }
        if !c.spell_recs.is_empty() {
            tl.spells.clear();
            let lo = spell_bucket(vx - SPELL_VIEW, vy - SPELL_VIEW);
            let hi = spell_bucket(vx + SPELL_VIEW, vy + SPELL_VIEW);
            let (bx0, by0, bx1, by1) = (lo as usize % SPELL_GRID, lo as usize / SPELL_GRID, hi as usize % SPELL_GRID, hi as usize / SPELL_GRID);
            for by in by0..=by1 {
                let (k0, k1) = ((by * SPELL_GRID + bx0) as u32, (by * SPELL_GRID + bx1) as u32);
                let s = c.spell_recs.partition_point(|r| r.0 < k0);
                for (i, r) in c.spell_recs[s..].iter().enumerate() {
                    if r.0 > k1 {
                        break;
                    }
                    if (r.1 - vx).abs() <= SPELL_VIEW && (r.2 - vy).abs() <= SPELL_VIEW {
                        tl.spells.push(s + i);
                    }
                }
            }
            for chunk in tl.spells.chunks(SPELLS_PER_FRAME) {
                let a = begin(st, S_SPELLS);
                st.u32(tick).u16(chunk.len() as u16);
                for &i in chunk {
                    st.extend_from_slice(&c.spell_recs[i].3);
                }
                end(st, a);
            }
        }
    }
    let mut leaves_at = usize::MAX;
    let mut nleave = 0usize;
    // everyone from last tick was seen again (the usual case): nobody left
    let anyone_left = full && still_seen < view.vis.len();
    let maybe_left: &[(u32, u32)] = if anyone_left { &view.vis } else { &[] };
    for &(idx, id) in maybe_left {
        let i = idx as usize;
        let still = tl.stamp[i] == kept | (id & 0xffff);
        if !still {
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
    }
    if leaves_at != usize::MAX {
        patch_count(out, leaves_at, nleave);
        end(out, leaves_at);
    }
    let te = if c.udp { &mut view.unrel } else { &mut *out };
    let a = begin(te, S_TICK_END);
    te.u32(tick).u32(c.move_seq[v]).f32(vx).f32(vy).u8(c.states[v]).u8(c.layers[v]);
    end(te, a);
    if full {
        std::mem::swap(&mut view.vis, &mut view.vis_new);
    }
}

/// LEAVE count sits after the u16 len, u8 op and u32 tick.
fn patch_count(out: &mut [u8], at: usize, n: usize) {
    out[at + 7..at + 9].copy_from_slice(&(n as u16).to_le_bytes());
}

fn clean_name(name: &str, id: u32) -> String {
    let n: String = name
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '_' | '-' | '.'))
        .collect();
    let n = n.trim();
    if n.is_empty() || n.len() > NAME_MAX {
        format!("wizard{id}")
    } else {
        n.to_string()
    }
}

fn now_nanos() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn level_curve() {
        assert_eq!(level_for(0.0), 1);
        assert_eq!(level_for(100.0), 2);
        assert_eq!(level_for(8100.0), MAX_LEVEL);
        assert_eq!(level_for(1e9), MAX_LEVEL);
        // pure channelling is slower than the 10-15 min target; kills close the gap
        let mins = 8100.0 / NEXUS_RATE / 60.0;
        assert!((18.0..=26.0).contains(&mins), "{mins}");
        // enough upgrade ranks for every level up
        assert!(UP_MAX.iter().map(|&m| m as u32).sum::<u32>() >= MAX_LEVEL as u32 - 1);
    }

    #[test]
    fn flags_pack() {
        let f = pack_flags(3, true, 10, true);
        assert_eq!(f & 3, 3);
        assert_eq!((f >> 2) & 1, 1);
        assert_eq!(((f >> 3) & 15) + 1, 10);
        assert_eq!(f >> 7, 1);
    }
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
