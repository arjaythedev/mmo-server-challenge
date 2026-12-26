//! Starfall Arena's world and core fan-out.
//!
//! One game thread owns the simulation. The hot loop is arranged around the
//! fixed-cost part of the core protocol: every tick, visibility is resolved
//! from a flat spatial grid and each fan-out worker serializes its slice of
//! clients. Extension gameplay is deliberately cheap; nearly everything a
//! spectator needs is carried in the core position record's flags byte.

use crate::net::{IoHandle, NetEv, NetStats, Peer};
use rayon::prelude::*;
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tide::core::{core, step_pos, step_terrain, HotspotPath};
use tide::map::TerrainMap;
use tide::proto::*;
use tide::rng::SplitMix64;

pub const TICK_HZ: u32 = 20;
pub const TICK: Duration = Duration::from_millis(50);
const AOI: f32 = 150.0;
const AOI_KEEP: f32 = 155.0;
const NEAR: f32 = 50.0;
const FAR_EVERY: u32 = 4;
const CELL: f32 = 25.0;
const WORLD: f32 = 10_000.0;
const GRID: usize = (WORLD / CELL) as usize;

// Arena tuning. Shards are the spendable currency; score is lifetime gain.
const STORM_GAIN_TICKS: u32 = 20;
const STATE_FLUSH_TICKS: u32 = 20;
const PULSE_COOLDOWN_TICKS: u32 = 80;
const PULSE_BASE_COST: u64 = 40;
const PULSE_COST_PER_LEVEL: u64 = 10;
const PULSE_BASE_RADIUS: f32 = 75.0;
const PULSE_RADIUS_PER_LEVEL: f32 = 15.0;
const PULSE_MAX_VICTIMS: usize = 6;
const CHAT_COOLDOWN_TICKS: u32 = 40;
const CHAT_MAX_BYTES: usize = 120;
const LEADER_EVERY_TICKS: u32 = 100;
const DENSITY: usize = 32;

#[inline]
fn upgrade_cost(up: u8, level: u8) -> u64 {
    let base = match up {
        UP_CAPACITOR => 70,
        UP_PULSE => 90,
        UP_SHIELD => 110,
        UP_MAGNET => 130,
        _ => 0,
    };
    base * (level as u64 + 1) * (level as u64 + 1)
}

struct Player {
    conn: u32,
    shared: Peer,
    use_total: u64,
    shards: u64,
    score: u64,
    upgrades: [u8; NUM_UPGRADES],
    pulse_ready: u32,
    pulse_flash_until: u32,
    rare_flash_until: u32,
    chat_ready: u32,
    last_use: Option<u32>,
    state_dirty: bool,
}

#[derive(Default)]
struct View {
    // (slot, id). `bits` is the O(1) membership index for this list. Keeping
    // membership out of the per-tick scan is what lets the far ring run at
    // its protocol cadence instead of being rediscovered twenty times a second.
    vis: Vec<(u32, u32)>,
    vis_new: Vec<(u32, u32)>,
    bits: Vec<u64>,
    out: Vec<u8>,
    unrel: Vec<u8>,
    events: Vec<u8>,
}

#[inline]
fn bit_get(bits: &[u64], i: usize) -> bool {
    bits.get(i / 64).is_some_and(|w| (w >> (i % 64)) & 1 == 1)
}
#[inline]
fn bit_set(bits: &mut [u64], i: usize) {
    if i / 64 < bits.len() {
        bits[i / 64] |= 1u64 << (i % 64);
    }
}
#[inline]
fn bit_clear(bits: &mut [u64], i: usize) {
    if i / 64 < bits.len() {
        bits[i / 64] &= !(1u64 << (i % 64));
    }
}

struct Grid {
    // start[cell] .. start[cell+1], row-major cells. Rebuilt with a counting
    // sort every tick; there are only 160k cells, so this beats sorting keys.
    start: Vec<u32>,
    items: Vec<u32>,
    px: Vec<f32>,
    py: Vec<f32>,
    gid: Vec<u32>,
}

impl Grid {
    fn new() -> Self {
        Grid { start: vec![0; GRID * GRID + 1], items: Vec::new(), px: Vec::new(), py: Vec::new(), gid: Vec::new() }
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
    alive: Vec<bool>,
    ids: Vec<u32>,
    xs: Vec<f32>,
    ys: Vec<f32>,
    states: Vec<u8>,
    layers: Vec<u8>,
    dirs: Vec<(f32, f32)>,
    move_seq: Vec<u32>,
    names: Vec<String>,
    recs: Vec<[u8; STATE_RECORD]>,
    players: Vec<Option<Player>>,
    views: Vec<View>,
    free: Vec<usize>,
    next_id: u32,
    conn_slot: HashMap<u32, usize>,
    pending: HashMap<u32, (Peer, u32)>,
    map: TerrainMap,
    grid: Grid,
    big: HotspotPath,
    big_k: u64,
    bcast: Vec<u8>,
    last_world: Vec<u8>,
    online: usize,
    pub udp: bool,
}

thread_local! {
    static TL: RefCell<Tl> = RefCell::new(Tl::default());
}

#[derive(Default)]
struct Tl {
    stamp: Vec<u64>,
    gen: u32,
    sends: Vec<u32>,
    enters: Vec<u32>,
}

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
    grid: &'a Grid,
    bcast: &'a Arc<Vec<u8>>,
    udp: bool,
}

impl World {
    pub fn new(seed: u64, map: TerrainMap) -> Self {
        let big = HotspotPath::new(seed, &map);
        World {
            tick: 0,
            rng: SplitMix64(seed ^ 0x51A7_FA11_E5C0_1D5E ^ now_nanos()),
            alive: Vec::new(),
            ids: Vec::new(),
            xs: Vec::new(),
            ys: Vec::new(),
            states: Vec::new(),
            layers: Vec::new(),
            dirs: Vec::new(),
            move_seq: Vec::new(),
            names: Vec::new(),
            recs: Vec::new(),
            players: Vec::new(),
            views: Vec::new(),
            free: Vec::new(),
            next_id: 1,
            conn_slot: HashMap::new(),
            pending: HashMap::new(),
            map,
            grid: Grid::new(),
            big,
            big_k: 0,
            bcast: Vec::new(),
            last_world: Vec::new(),
            online: 0,
            udp: true,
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
            self.layers.push(0);
            self.dirs.push((0.0, 0.0));
            self.move_seq.push(0);
            self.names.push(String::new());
            self.recs.push([0; STATE_RECORD]);
            self.players.push(None);
            self.views.push(View::default());
            self.alive.len() - 1
        });
        let id = self.next_id;
        self.next_id += 1;
        let name = clean_name(name, id);

        // Spawn across the whole arena. The storm naturally concentrates the
        // players who choose to chase it; keeping arrivals dispersed avoids
        // making reconnect churn part of that dense crowd. At 100 units/s a
        // human can still use the minimap/edge arrow and reach the action in
        // tens of seconds rather than minutes.
        let mut x = 25.0 + self.rng.f64() as f32 * (WORLD - 50.0);
        let mut y = 25.0 + self.rng.f64() as f32 * (WORLD - 50.0);
        for _ in 0..256 {
            if self.map.allowed_at(x, y, 0) {
                break;
            }
            x = 25.0 + self.rng.f64() as f32 * (WORLD - 50.0);
            y = 25.0 + self.rng.f64() as f32 * (WORLD - 50.0);
        }

        self.alive[slot] = true;
        self.ids[slot] = id;
        self.xs[slot] = x;
        self.ys[slot] = y;
        self.states[slot] = 0;
        self.layers[slot] = 0;
        self.dirs[slot] = (0.0, 0.0);
        self.move_seq[slot] = 0;
        self.names[slot] = name;
        let v = &mut self.views[slot];
        v.vis.clear();
        v.vis_new.clear();
        v.out.clear();
        v.unrel.clear();
        v.events.clear();
        let need_words = (self.alive.len() + 63) / 64;
        if v.bits.len() < need_words {
            v.bits.resize(need_words, 0);
        } else {
            v.bits.fill(0);
        }
        self.players[slot] = Some(Player {
            conn,
            shared,
            use_total: 0,
            shards: 0,
            score: 0,
            upgrades: [0; NUM_UPGRADES],
            pulse_ready: 0,
            pulse_flash_until: 0,
            rare_flash_until: 0,
            chat_ready: 0,
            last_use: None,
            state_dirty: true,
        });
        self.conn_slot.insert(conn, slot);
        self.online += 1;

        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_WELCOME);
        ev.u32(id).u32(self.tick).f32(x).f32(y).str(&self.names[slot]);
        end(ev, a);
        let a = begin(ev, S_HOTSPOT);
        ev.u32(self.tick).f32(self.big.x as f32).f32(self.big.y as f32).f32(core().hotspot.radius as f32);
        end(ev, a);
        let lw = std::mem::take(&mut self.last_world);
        self.views[slot].events.extend_from_slice(&lw);
        self.last_world = lw;
        self.send_player_state(slot, P_JOIN, 0);
    }

    fn remove_player(&mut self, slot: usize) {
        if let Some(p) = self.players[slot].take() {
            self.conn_slot.remove(&p.conn);
        }
        self.alive[slot] = false;
        self.ids[slot] = 0;
        // The slot can be reused before some viewers' next far-ring scan.
        // Clear its membership bit everywhere now; the stale (slot, old-id)
        // entries still produce the required LEAVE on that scan.
        for v in &mut self.views {
            bit_clear(&mut v.bits, slot);
        }
        let v = &mut self.views[slot];
        v.vis.clear();
        v.vis_new.clear();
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

    fn send_player_state(&mut self, slot: usize, cause: u8, amount: u64) {
        let Some(p) = self.players[slot].as_ref() else { return };
        let (shards, score, ready, ups) = (p.shards, p.score, p.pulse_ready, p.upgrades);
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_PLAYER);
        ev.u64(shards).u64(score).u32(ready);
        for u in ups {
            ev.u8(u);
        }
        ev.u8(cause).u64(amount);
        end(ev, a);
        if let Some(p) = self.players[slot].as_mut() {
            p.state_dirty = false;
        }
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
            CMsg::Pulse => self.on_pulse(slot),
            CMsg::Buy { upgrade } => self.on_buy(slot, upgrade),
            CMsg::Chat { text } => self.on_chat(slot, text),
            CMsg::Ext => {}
        }
    }

    fn on_move(&mut self, slot: usize, seq: u32, dx: f32, dy: f32) {
        self.move_seq[slot] = seq;
        self.dirs[slot] = tide::core::unit_dir(dx, dy);
    }

    /// Core USE: a anchored salvage beam. RESULT carries the core ledger
    /// exactly; the arena separately credits shards (with the Magnet upgrade)
    /// as spendable game currency.
    fn on_use(&mut self, slot: usize, seq: u32) {
        let c = core();
        let tick = self.tick;
        let Some(p) = self.players[slot].as_mut() else { return };
        if p.last_use.is_some_and(|t| tick.wrapping_sub(t) < c.use_.cooldown_ticks) {
            return self.reject(slot, C_USE, R_TOO_SOON);
        }
        p.last_use = Some(tick);
        let i = c.roll(self.rng.f64());
        let reward = c.use_.outcomes[i].reward;
        p.use_total += reward;
        let magnet = p.upgrades[UP_MAGNET as usize] as u64;
        let shards = reward * (100 + 10 * magnet) / 100;
        p.shards += shards;
        p.score += shards;
        if i >= 3 {
            p.rare_flash_until = tick + 30;
        }
        p.state_dirty = true;
        let total = p.use_total;
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_RESULT);
        ev.u32(seq).u16(i as u16).u64(total);
        end(ev, a);
    }

    fn on_layer(&mut self, slot: usize, layer: u8) {
        if !self.map.allowed_at(self.xs[slot], self.ys[slot], layer) {
            return self.reject(slot, C_LAYER, R_LAYER);
        }
        // Starfall ships the open map, but keep the generic locked-layer rule
        // for experiments with a terrain file. Arena upgrades never unlock a
        // layer unless a future map says it is free.
        if !self.map.is_free(layer) {
            return self.reject(slot, C_LAYER, R_LAYER_LOCKED);
        }
        self.layers[slot] = layer;
    }

    fn pulse_cost(&self, slot: usize) -> u64 {
        let lvl = self.players[slot].as_ref().map(|p| p.upgrades[UP_PULSE as usize]).unwrap_or(0) as u64;
        PULSE_BASE_COST + PULSE_COST_PER_LEVEL * lvl
    }

    fn on_pulse(&mut self, slot: usize) {
        let tick = self.tick;
        let Some(p) = self.players[slot].as_ref() else { return };
        if tick < p.pulse_ready {
            return self.reject(slot, C_PULSE, R_RATE);
        }
        let cost = self.pulse_cost(slot);
        if p.shards < cost {
            return self.reject(slot, C_PULSE, R_NO_ENERGY);
        }
        let lvl = p.upgrades[UP_PULSE as usize];
        let radius = PULSE_BASE_RADIUS + PULSE_RADIUS_PER_LEVEL * lvl as f32;
        let r2 = radius * radius;
        let (x, y) = (self.xs[slot], self.ys[slot]);
        let mut hits: Vec<(usize, f32)> = Vec::new();
        for i in 0..self.alive.len() {
            if i == slot || !self.alive[i] {
                continue;
            }
            let dx = self.xs[i] - x;
            let dy = self.ys[i] - y;
            let d2 = dx * dx + dy * dy;
            if d2 <= r2 {
                hits.push((i, d2));
            }
        }
        hits.sort_by(|a, b| a.1.total_cmp(&b.1));
        hits.truncate(PULSE_MAX_VICTIMS);

        let mut stolen = 0u64;
        let mut victim_losses = Vec::with_capacity(hits.len());
        for (victim, _) in hits {
            let Some(vp) = self.players[victim].as_mut() else { continue };
            if vp.shards == 0 {
                continue;
            }
            let raw = (vp.shards / 12 + 4).min(vp.shards);
            let shield = vp.upgrades[UP_SHIELD as usize] as u64;
            let loss = raw * (100 - (12 * shield).min(60)) / 100;
            if loss == 0 {
                continue;
            }
            vp.shards -= loss;
            vp.state_dirty = true;
            stolen += loss;
            victim_losses.push((victim, loss));
        }
        let gain = stolen * 80 / 100;
        if let Some(p) = self.players[slot].as_mut() {
            p.shards = p.shards.saturating_sub(cost) + gain;
            p.score += gain;
            p.pulse_ready = tick + PULSE_COOLDOWN_TICKS;
            p.pulse_flash_until = tick + 8;
            p.state_dirty = true;
        }
        for (victim, loss) in victim_losses {
            self.send_player_state(victim, P_PULSE_VICTIM, loss);
        }
        self.send_player_state(slot, P_PULSE_FIRED, gain);
    }

    fn on_buy(&mut self, slot: usize, up: u8) {
        if up as usize >= NUM_UPGRADES {
            return self.reject(slot, C_BUY, R_BAD_INPUT);
        }
        let Some(p) = self.players[slot].as_mut() else { return };
        let lvl = p.upgrades[up as usize];
        if lvl >= MAX_UPGRADE {
            return self.reject(slot, C_BUY, R_MAXED);
        }
        let cost = upgrade_cost(up, lvl);
        if p.shards < cost {
            return self.reject(slot, C_BUY, R_NO_ENERGY);
        }
        p.shards -= cost;
        p.upgrades[up as usize] += 1;
        p.state_dirty = true;
        self.send_player_state(slot, P_BUY, cost);
    }

    fn on_chat(&mut self, slot: usize, text: String) {
        let t = text.trim();
        if t.is_empty() || t.len() > CHAT_MAX_BYTES || t.chars().any(|c| c.is_control()) {
            return self.reject(slot, C_CHAT, R_BAD_INPUT);
        }
        let Some(p) = self.players[slot].as_mut() else { return };
        if self.tick < p.chat_ready {
            return self.reject(slot, C_CHAT, R_RATE);
        }
        p.chat_ready = self.tick + CHAT_COOLDOWN_TICKS;
        let id = self.ids[slot];
        let b = &mut self.bcast;
        let a = begin(b, S_CHAT);
        b.u32(id).str(t);
        end(b, a);
    }

    // ------------------------------------------------------------ simulation

    fn simulate(&mut self) {
        let tick = self.tick;
        let hotspot_r2 = (core().hotspot.radius as f32).powi(2);
        let (hx, hy) = (self.big.x as f32, self.big.y as f32);
        for slot in 0..self.alive.len() {
            if !self.alive[slot] {
                continue;
            }
            let (dx, dy) = self.dirs[slot];
            if dx != 0.0 || dy != 0.0 {
                let (nx, ny) = if self.map.open {
                    step_pos(self.xs[slot], self.ys[slot], dx, dy)
                } else {
                    step_terrain(&self.map, self.xs[slot], self.ys[slot], dx, dy, self.layers[slot])
                };
                self.xs[slot] = nx;
                self.ys[slot] = ny;
            }
            let dxh = self.xs[slot] - hx;
            let dyh = self.ys[slot] - hy;
            let charging = dxh * dxh + dyh * dyh <= hotspot_r2;
            let mut flags = 0u8;
            if let Some(p) = self.players[slot].as_ref() {
                if tick < p.pulse_flash_until {
                    flags |= FLAG_PULSING;
                }
                if p.upgrades[UP_SHIELD as usize] > 0 {
                    flags |= FLAG_SHIELDED;
                }
                if p.upgrades[UP_MAGNET as usize] >= 3 {
                    flags |= FLAG_MAGNET;
                }
                if tick < p.rare_flash_until {
                    flags |= FLAG_RARE_FLASH;
                }
            }
            if charging {
                flags |= FLAG_CHARGING;
            }
            self.states[slot] = flags;
        }

        // The core hotspot is the migrating starstorm.
        let k = (tick / core().hotspot.every_ticks) as u64;
        if k != self.big_k {
            self.big.seek(k, &self.map);
            self.big_k = k;
            let b = &mut self.bcast;
            let a = begin(b, S_HOTSPOT);
            b.u32(tick).f32(self.big.x as f32).f32(self.big.y as f32).f32(core().hotspot.radius as f32);
            end(b, a);
        }

        // Storm charge accrues once a second. Personal extension state is
        // batched on the same cadence; core RESULT already gives immediate
        // harvest feedback, while purchases and pulse hits are sent eagerly.
        if tick % STORM_GAIN_TICKS == 0 {
            for slot in 0..self.alive.len() {
                if !self.alive[slot] {
                    continue;
                }
                let dxh = self.xs[slot] - hx;
                let dyh = self.ys[slot] - hy;
                let charging = dxh * dxh + dyh * dyh <= hotspot_r2;
                if let Some(p) = self.players[slot].as_mut() {
                    if charging {
                        let gain = 2 + p.upgrades[UP_CAPACITOR as usize] as u64;
                        p.shards += gain;
                        p.score += gain;
                        p.state_dirty = true;
                    }
                }
                if tick % STATE_FLUSH_TICKS == 0 && self.players[slot].as_ref().is_some_and(|p| p.state_dirty) {
                    self.send_player_state(slot, P_STORM, 0);
                }
            }
        }

        if tick % LEADER_EVERY_TICKS == 0 {
            self.build_world_broadcast();
        }
    }

    fn build_world_broadcast(&mut self) {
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
        b.u32(self.tick);
        b.extend_from_slice(&dens);
        end(b, a);

        let mut top: Vec<(u64, u32, usize)> = Vec::new();
        for slot in 0..self.alive.len() {
            if self.alive[slot] {
                if let Some(p) = self.players[slot].as_ref() {
                    top.push((p.score, self.ids[slot], slot));
                }
            }
        }
        if top.len() > 8 {
            top.select_nth_unstable_by(7, |a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
            top.truncate(8);
        }
        top.sort_unstable_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
        let a = begin(b, S_LEADER);
        b.u32(self.tick).u8(top.len() as u8);
        for &(score, id, slot) in &top {
            b.u32(id).str(&self.names[slot]).u64(score);
        }
        end(b, a);

        self.last_world.clear();
        self.last_world.extend_from_slice(b);
    }

    // ------------------------------------------------------------ fan-out

    fn encode_and_grid(&mut self) {
        let n = self.alive.len();
        for i in 0..n {
            if !self.alive[i] {
                continue;
            }
            let r = &mut self.recs[i];
            r[0..4].copy_from_slice(&self.ids[i].to_le_bytes());
            r[4..8].copy_from_slice(&self.xs[i].to_le_bytes());
            r[8..12].copy_from_slice(&self.ys[i].to_le_bytes());
            r[12] = self.states[i];
        }

        let cells = GRID * GRID;
        let gr = &mut self.grid;
        gr.start.fill(0);
        for i in 0..n {
            if self.alive[i] {
                let (cx, cy) = cell_xy(self.xs[i], self.ys[i]);
                gr.start[cy * GRID + cx] += 1;
            }
        }
        // Prefix into end positions, then fill backward. When filling finishes,
        // start[c] has been decremented back to the cell's first index.
        let mut sum = 0u32;
        for c in 0..cells {
            sum += gr.start[c];
            gr.start[c] = sum;
        }
        gr.start[cells] = sum;
        let online = sum as usize;
        gr.items.resize(online, 0);
        gr.px.resize(online, 0.0);
        gr.py.resize(online, 0.0);
        gr.gid.resize(online, 0);
        for i in (0..n).rev() {
            if !self.alive[i] {
                continue;
            }
            let (cx, cy) = cell_xy(self.xs[i], self.ys[i]);
            let c = cy * GRID + cx;
            gr.start[c] -= 1;
            let at = gr.start[c] as usize;
            gr.items[at] = i as u32;
            gr.px[at] = self.xs[i];
            gr.py[at] = self.ys[i];
            gr.gid[at] = self.ids[i];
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
            grid: &self.grid,
            bcast: &bcast,
            udp: self.udp,
        };
        let players = &self.players;
        let bytes = self
            .views
            .par_iter_mut()
            .enumerate()
            .with_min_len(64)
            .map(|(v, view)| {
                if !ctx.alive[v] {
                    return 0u64;
                }
                let p = players[v].as_ref().unwrap();
                if let Peer::Udp(s) = &p.shared {
                    let n = TL.with(|tl| {
                        let tl = &mut *tl.borrow_mut();
                        build_view(v, view, &ctx, tl);
                        crate::udp::send_tick(
                            s,
                            &view.events,
                            &bchunks,
                            &view.out,
                            ctx.tick,
                            &tl.sends,
                            ctx.recs,
                            (ctx.move_seq[v], ctx.xs[v], ctx.ys[v], ctx.states[v], ctx.layers[v]),
                            stats,
                        )
                    });
                    view.events.clear();
                    view.out.clear();
                    view.unrel.clear();
                    return n;
                }
                TL.with(|tl| build_view(v, view, &ctx, &mut tl.borrow_mut()));
                let Peer::Tcp(sh) = &p.shared else { unreachable!() };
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
                n += view.unrel.len() as u64;
                let fresh = o.take_spare();
                let mut combined = fresh;
                combined.extend_from_slice(&view.out);
                combined.extend_from_slice(&view.unrel);
                o.push_own(std::mem::replace(&mut combined, Vec::new()));
                view.out.clear();
                view.unrel.clear();
                n
            })
            .sum::<u64>();
        if self.udp {
            crate::udp::flush_workers(stats);
        }
        bytes
    }

    pub fn end_tick(&mut self) {
        self.bcast.clear();
        self.tick += 1;
    }
}

fn build_view(v: usize, view: &mut View, c: &FanCtx, tl: &mut Tl) {
    let n = c.alive.len();
    let need_words = (n + 63) / 64;
    if view.bits.len() < need_words {
        view.bits.resize(need_words, 0);
    }
    tl.sends.clear();
    tl.enters.clear();
    let tick = c.tick;
    let full_scan = (tick.wrapping_add(v as u32)) % FAR_EVERY == 0;
    let (vx, vy) = (c.xs[v], c.ys[v]);

    let mut leaves: Vec<u32> = Vec::new();
    if full_scan {
        if tl.stamp.len() < n {
            tl.stamp.resize(n, 0);
        }
        tl.gen = tl.gen.wrapping_add(2);
        if tl.gen < 2 {
            tl.stamp.fill(0);
            tl.gen = 2;
        }
        let was = (tl.gen as u64) << 32;
        let kept = ((tl.gen + 1) as u64) << 32;
        for &(idx, id) in &view.vis {
            tl.stamp[idx as usize] = was | id as u64;
        }
        view.vis_new.clear();
        scan_circle(v, vx, vy, AOI_KEEP, true, was, kept, view, c, tl);
        for &(idx, id) in &view.vis {
            let i = idx as usize;
            if tl.stamp[i] != kept | id as u64 {
                leaves.push(id);
                bit_clear(&mut view.bits, i);
            }
        }
        std::mem::swap(&mut view.vis, &mut view.vis_new);
    } else {
        scan_circle(v, vx, vy, NEAR, false, 0, 0, view, c, tl);
    }

    let out = &mut view.out;
    for &q in &tl.enters {
        let q = q as usize;
        let a = begin(out, S_INFO);
        out.u32(c.ids[q]).str(&c.names[q]);
        end(out, a);
    }
    if !c.udp {
        for chunk in tl.sends.chunks(STATE_MAX_RECORDS) {
            let a = begin(out, S_STATE);
            out.u32(tick).u16(chunk.len() as u16);
            for &q in chunk {
                out.extend_from_slice(&c.recs[q as usize]);
            }
            end(out, a);
        }
    }
    if !leaves.is_empty() {
        for chunk in leaves.chunks(if c.udp { 300 } else { LEAVE_MAX_IDS }) {
            let a = begin(out, S_LEAVE);
            out.u32(tick).u16(chunk.len() as u16);
            for id in chunk {
                out.u32(*id);
            }
            end(out, a);
        }
    }
    if !c.udp {
        let a = begin(out, S_TICK_END);
        out.u32(tick).u32(c.move_seq[v]).f32(vx).f32(vy).u8(c.states[v]).u8(c.layers[v]);
        end(out, a);
    }
}

#[allow(clippy::too_many_arguments)]
fn scan_circle(
    v: usize,
    vx: f32,
    vy: f32,
    radius: f32,
    full: bool,
    was: u64,
    kept: u64,
    view: &mut View,
    c: &FanCtx,
    tl: &mut Tl,
) {
    let (_, y0) = cell_xy(0.0, (vy - radius).max(0.0));
    let (_, y1) = cell_xy(0.0, (vy + radius).max(0.0));
    let r2 = radius * radius;
    let g = c.grid;
    for gy in y0..=y1 {
        let (top, bot) = (gy as f32 * CELL, (gy + 1) as f32 * CELL);
        let dy = if vy < top { top - vy } else if vy > bot { vy - bot } else { 0.0 };
        if dy > radius {
            continue;
        }
        let w = (r2 - dy * dy).sqrt() + 0.01;
        let (x0, _) = cell_xy((vx - w).max(0.0), 0.0);
        let (x1, _) = cell_xy((vx + w).max(0.0), 0.0);
        let row = gy * GRID;
        let a = g.start[row + x0] as usize;
        let b = g.start[row + x1 + 1] as usize;
        for k in a..b {
            let dx = g.px[k] - vx;
            let dy = g.py[k] - vy;
            let d2 = dx * dx + dy * dy;
            if d2 > r2 {
                continue;
            }
            let q = g.items[k] as usize;
            if q == v {
                continue;
            }
            let id = g.gid[k];
            if full {
                let seen = tl.stamp[q] == was | id as u64;
                if !seen && d2 > AOI * AOI {
                    continue;
                }
                tl.stamp[q] = kept | id as u64;
                view.vis_new.push((q as u32, id));
                bit_set(&mut view.bits, q);
                if !seen {
                    tl.enters.push(q as u32);
                }
                tl.sends.push(q as u32);
            } else {
                if !bit_get(&view.bits, q) {
                    bit_set(&mut view.bits, q);
                    view.vis.push((q as u32, id));
                    tl.enters.push(q as u32);
                }
                tl.sends.push(q as u32);
            }
        }
    }
}

fn clean_name(name: &str, id: u32) -> String {
    let n: String = name
        .trim()
        .chars()
        .filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '_' | '-' | '.'))
        .collect();
    let n = n.trim();
    if n.is_empty() || n.len() > 16 {
        format!("runner{id}")
    } else {
        n.to_string()
    }
}

fn now_nanos() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0)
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
                next = now;
            }
        }
    }
}
