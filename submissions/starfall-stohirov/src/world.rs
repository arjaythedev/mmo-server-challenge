//! The world: one tick thread owns all game state. Each tick:
//!   1. swap in what the RX threads received; apply joins, inputs, leaves
//!   2. move everyone, advance the hotspot, run the game rules
//!   3. encode every player's STATE record once and bucket players into cells
//!   4. fan out in parallel: each worker builds and sends its viewers' ticks
//!
//! Hot per-player fields are flat arrays indexed by slot.

use crate::core::*;
use crate::fan::*;
use crate::game::{self, Game};
use crate::net::*;
use crate::pool::Pool;
use std::sync::atomic::{AtomicUsize, Ordering::*};
use std::time::{Duration, Instant};

pub const S_WELCOME: u8 = 0x81;
pub const S_RESULT: u8 = 0x85;
pub const S_HOTSPOT: u8 = 0x86;
pub const S_REJECT: u8 = 0x88;
pub const R_TOO_SOON: u8 = 15;
pub const R_LAYER: u8 = 16;

const FREE: u8 = 0;
const PENDING: u8 = 1;
const PLAYING: u8 = 2;
/// A client that says nothing for this long is gone (docs/PROTOCOL.md).
const IDLE_MS: u32 = 5000;
/// A connection that doesn't say HELLO within this many ticks is dropped.
const HELLO_TICKS: u32 = 100;
/// A player counts as "fresh" (maybe not yet in everyone's visible set) this long.
const FRESH_TICKS: u32 = 4;

#[derive(Clone, Copy, Default)]
struct Client {
    gen: u32,
    state: u8,
    slot: u32,
    open_tick: u32,
}

/// Little-endian frame writer.
pub trait Put {
    fn u8(&mut self, v: u8) -> &mut Self;
    fn u16(&mut self, v: u16) -> &mut Self;
    fn u32(&mut self, v: u32) -> &mut Self;
    fn u64(&mut self, v: u64) -> &mut Self;
    fn f32(&mut self, v: f32) -> &mut Self;
    fn str(&mut self, s: &[u8]) -> &mut Self;
}
impl Put for Vec<u8> {
    fn u8(&mut self, v: u8) -> &mut Self {
        self.push(v);
        self
    }
    fn u16(&mut self, v: u16) -> &mut Self {
        self.extend_from_slice(&v.to_le_bytes());
        self
    }
    fn u32(&mut self, v: u32) -> &mut Self {
        self.extend_from_slice(&v.to_le_bytes());
        self
    }
    fn u64(&mut self, v: u64) -> &mut Self {
        self.extend_from_slice(&v.to_le_bytes());
        self
    }
    fn f32(&mut self, v: f32) -> &mut Self {
        self.extend_from_slice(&v.to_le_bytes());
        self
    }
    fn str(&mut self, s: &[u8]) -> &mut Self {
        let n = s.len().min(255);
        self.push(n as u8);
        self.extend_from_slice(&s[..n]);
        self
    }
}

/// Start a frame; returns its offset for `end`.
pub fn begin(b: &mut Vec<u8>, op: u8) -> usize {
    let at = b.len();
    b.extend_from_slice(&[0, 0, op]);
    at
}
pub fn end(b: &mut [u8], at: usize) {
    let len = (b.len() - at - 2) as u16;
    b[at..at + 2].copy_from_slice(&len.to_le_bytes());
}

#[derive(Default, Clone, Copy)]
pub struct Timing {
    pub input: Duration,
    pub sim: Duration,
    pub grid: Duration,
    pub fan: Duration,
}

pub struct World {
    pub tick: u32,
    pub rng: SplitMix64,
    pub hot: Hotspot,
    next_id: u32,
    pub keep: f32,
    // players, by slot
    pub alive: Vec<bool>,
    pub ids: Vec<u32>,
    pub xs: Vec<f32>,
    pub ys: Vec<f32>,
    dxs: Vec<f32>,
    dys: Vec<f32>,
    mseq: Vec<u32>,
    pub flags: Vec<u8>,
    ph: Vec<u8>,
    join: Vec<u32>,
    pub names: Vec<Name>,
    last_use: Vec<u32>,
    pub use_total: Vec<u64>,
    pub game: Vec<Game>,
    rec: Vec<[u8; 16]>,
    pub outs: Vec<Out>,
    free_slots: Vec<u32>,
    pub online: usize,
    // connections, by session slot
    clients: Vec<Client>,
    pending: Vec<u32>,
    // world
    pub grid: Grid,
    order: Vec<u32>,
    order_dirty: bool,
    /// reliable frames every player gets this tick
    pub bcast: Vec<u8>,
    pub g: game::Global,
    scratch: Vec<Scratch>,
    inbox: Inbox,
    pub stats: WStats,
}

#[derive(Default)]
pub struct WStats {
    pub enters: u64,
    pub leaves: u64,
    pub recs: u64,
    pub kicked_slow: u64,
    pub kicked_idle: u64,
    pub kicked_proto: u64,
}

impl World {
    pub fn new(seed: u64, keep: f32, workers: usize) -> World {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(1);
        World {
            tick: 0,
            rng: SplitMix64(seed ^ now ^ 0xA076_1D64_78BD_642F),
            hot: Hotspot::new(seed),
            next_id: 1,
            keep: keep.clamp(AOI, AOI_MAX),
            alive: Vec::new(),
            ids: Vec::new(),
            xs: Vec::new(),
            ys: Vec::new(),
            dxs: Vec::new(),
            dys: Vec::new(),
            mseq: Vec::new(),
            flags: Vec::new(),
            ph: Vec::new(),
            join: Vec::new(),
            names: Vec::new(),
            last_use: Vec::new(),
            use_total: Vec::new(),
            game: Vec::new(),
            rec: Vec::new(),
            outs: Vec::new(),
            free_slots: Vec::new(),
            online: 0,
            clients: vec![Client::default(); MAX_CLIENTS],
            pending: Vec::new(),
            grid: Grid::new(),
            order: Vec::new(),
            order_dirty: true,
            bcast: Vec::new(),
            g: game::Global::default(),
            scratch: (0..workers.max(1)).map(|_| Scratch::new()).collect(),
            inbox: Inbox::default(),
            stats: WStats::default(),
        }
    }

    // ------------------------------------------------------------ players

    fn alloc_slot(&mut self) -> usize {
        if let Some(s) = self.free_slots.pop() {
            return s as usize;
        }
        self.alive.push(false);
        self.ids.push(0);
        self.xs.push(0.0);
        self.ys.push(0.0);
        self.dxs.push(0.0);
        self.dys.push(0.0);
        self.mseq.push(0);
        self.flags.push(0);
        self.ph.push(0);
        self.join.push(0);
        self.names.push(Name::default());
        self.last_use.push(NEVER);
        self.use_total.push(0);
        self.game.push(Game::default());
        self.rec.push([0; 16]);
        self.outs.push(Out::default());
        self.alive.len() - 1
    }

    fn spawn(&mut self, cid: u32, name: &[u8], net: &Net) {
        let slot = self.alloc_slot();
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1).max(1);
        let name = if name.is_empty() { format!("Wisp{id}").into_bytes() } else { name.to_vec() };
        let (x, y) = game::spawn_point(&mut self.rng);
        self.alive[slot] = true;
        self.ids[slot] = id;
        self.xs[slot] = x;
        self.ys[slot] = y;
        self.dxs[slot] = 0.0;
        self.dys[slot] = 0.0;
        self.mseq[slot] = 0;
        self.flags[slot] = 0;
        self.ph[slot] = (id % FAR_EVERY) as u8;
        self.join[slot] = self.tick;
        self.names[slot] = Name::new(&name);
        self.last_use[slot] = NEVER;
        self.use_total[slot] = 0;
        self.game[slot] = Game::default();
        let s = &net.sess[cid as usize];
        let ps = s.port_sock.load(Relaxed);
        let o = &mut self.outs[slot];
        o.cid = cid;
        o.gen = self.clients[cid as usize].gen;
        o.sid = s.sid.load(Relaxed);
        o.ip = s.ip.load(Relaxed);
        o.port = ps as u16;
        o.sock = (ps >> 16) as u16;
        o.next_seq = 1;
        o.rel.reset();
        o.pending.clear();
        for l in o.vis.iter_mut() {
            l.clear();
        }
        o.rp = ((id / FAR_EVERY) % FAR_EVERY) as u8;
        o.fresh = true;
        o.kill = false;
        let c = &mut self.clients[cid as usize];
        c.state = PLAYING;
        c.slot = slot as u32;
        self.online += 1;
        self.order_dirty = true;
        // WELCOME first, then where the hotspot is
        let p = &mut self.outs[slot].pending;
        let a = begin(p, S_WELCOME);
        p.u32(id).u32(self.tick).f32(x).f32(y).str(&name);
        end(p, a);
        let a = begin(p, S_HOTSPOT);
        p.u32(self.tick).f32(self.hot.x as f32).f32(self.hot.y as f32).f32(HOT_RADIUS as f32);
        end(p, a);
        game::on_join(self, slot);
    }

    fn despawn(&mut self, slot: usize) {
        game::on_leave(self, slot);
        self.alive[slot] = false;
        self.ids[slot] = 0;
        self.outs[slot].pending.clear();
        self.outs[slot].rel.reset();
        for l in self.outs[slot].vis.iter_mut() {
            l.clear();
        }
        self.free_slots.push(slot as u32);
        self.online -= 1;
        self.order_dirty = true;
    }

    /// The tick thread ends a connection (timeout, protocol error, backlog).
    fn kill_client(&mut self, cid: u32, net: &Net, bye: bool) {
        let c = self.clients[cid as usize];
        if c.state == FREE {
            return;
        }
        if c.state == PLAYING {
            let o = &self.outs[c.slot as usize];
            if bye {
                let mut d = [0u8; 5];
                d[0] = K_BYE;
                d[1..5].copy_from_slice(&o.sid.to_le_bytes());
                net.send_one(o.sock as usize, o.ip, o.port, &d);
            }
            self.despawn(c.slot as usize);
        }
        self.clients[cid as usize].state = FREE;
        net.kill(cid, c.gen);
    }

    pub fn reply(&mut self, slot: usize) -> &mut Vec<u8> {
        &mut self.outs[slot].pending
    }

    fn reject(&mut self, slot: usize, op: u8, reason: u8) {
        let p = self.reply(slot);
        let a = begin(p, S_REJECT);
        p.u8(op).u8(reason);
        end(p, a);
    }

    // ------------------------------------------------------------ input

    fn drain(&mut self, net: &Net) {
        let mut ib = std::mem::take(&mut self.inbox);
        for i in 0..net.nrx {
            ib.clear();
            net.take_inbox(i, &mut ib);
            for k in 0..ib.evs.len() {
                let e = ib.evs[k];
                self.apply(&e, &ib.bytes, net);
            }
        }
        ib.clear();
        self.inbox = ib;
    }

    fn apply(&mut self, e: &Ev, bytes: &[u8], net: &Net) {
        let c = self.clients[e.cid as usize];
        match e.kind {
            EV_OPEN => {
                if c.state != FREE {
                    // can't happen (the slot is only reused once we let go), but be safe
                    self.kill_client(e.cid, net, false);
                }
                self.clients[e.cid as usize] = Client { gen: e.gen, state: PENDING, slot: NEVER, open_tick: self.tick };
                self.pending.push(e.cid);
            }
            EV_CLOSE => {
                if c.gen == e.gen && c.state != FREE {
                    if c.state == PLAYING {
                        self.despawn(c.slot as usize);
                    }
                    self.clients[e.cid as usize].state = FREE;
                    net.kill(e.cid, e.gen); // drops our reference (the RX side already let go)
                }
            }
            _ => {
                if c.gen != e.gen || c.state == FREE {
                    return;
                }
                // only HELLO and extension frames carry a payload in the arena
                let has_payload = e.op == C_HELLO || e.op >= EXT_FIRST;
                let payload = if has_payload { &bytes[e.off as usize..(e.off + e.len) as usize] } else { &[][..] };
                if c.state == PENDING {
                    if e.op == C_HELLO {
                        let name = payload.to_vec();
                        self.spawn(e.cid, &name, net);
                    } else {
                        // anything before HELLO breaks the protocol
                        self.stats.kicked_proto += 1;
                        self.kill_client(e.cid, net, true);
                    }
                    return;
                }
                let slot = c.slot as usize;
                match e.op {
                    C_HELLO => {} // already playing: harmless
                    C_MOVE => {
                        let (dx, dy) = unit_dir(e.a, e.b);
                        self.mseq[slot] = e.u;
                        self.dxs[slot] = dx;
                        self.dys[slot] = dy;
                    }
                    C_USE => self.on_use(slot, e.u),
                    C_LAYER => {
                        // open map: every cell allows layer 0 only
                        if e.off != 0 {
                            self.reject(slot, C_LAYER, R_LAYER);
                        }
                    }
                    op => {
                        let payload = payload.to_vec();
                        game::on_ext(self, slot, op, &payload);
                    }
                }
            }
        }
    }

    /// Core USE: roll from the published table, add the reward to USE's own
    /// ledger and answer with RESULT this tick.
    fn on_use(&mut self, slot: usize, seq: u32) {
        let t = self.tick;
        if self.last_use[slot] != NEVER && t.wrapping_sub(self.last_use[slot]) < USE_COOLDOWN {
            return self.reject(slot, C_USE, R_TOO_SOON);
        }
        self.last_use[slot] = t;
        let i = roll(self.rng.below(OUTCOME_TOTAL));
        self.use_total[slot] += OUTCOMES[i].1;
        let total = self.use_total[slot];
        let p = self.reply(slot);
        let a = begin(p, S_RESULT);
        p.u32(seq).u16(i as u16).u64(total);
        end(p, a);
        game::on_catch(self, slot, i);
    }

    fn sweep(&mut self, net: &Net) {
        if self.tick % 10 != 0 {
            return;
        }
        let now = net.now_ms();
        let tick = self.tick;
        // connections that never said HELLO
        let mut i = 0;
        while i < self.pending.len() {
            let cid = self.pending[i];
            let c = self.clients[cid as usize];
            if c.state != PENDING {
                self.pending.swap_remove(i);
                continue;
            }
            if tick.wrapping_sub(c.open_tick) > HELLO_TICKS {
                self.pending.swap_remove(i);
                self.stats.kicked_proto += 1;
                self.kill_client(cid, net, true);
                continue;
            }
            i += 1;
        }
        // silent players
        for slot in 0..self.alive.len() {
            if !self.alive[slot] {
                continue;
            }
            let cid = self.outs[slot].cid;
            if now.wrapping_sub(net.sess[cid as usize].last_rx.load(Relaxed)) > IDLE_MS {
                self.stats.kicked_idle += 1;
                self.kill_client(cid, net, true);
            }
        }
    }

    // ------------------------------------------------------------ simulation

    fn simulate(&mut self) {
        // the hotspot moves every 1,200 ticks; everyone hears about it this tick
        let k = (self.tick / HOT_EVERY) as u64;
        if k != self.hot.k {
            self.hot.seek(k);
            let b = &mut self.bcast;
            let a = begin(b, S_HOTSPOT);
            b.u32(self.tick).f32(self.hot.x as f32).f32(self.hot.y as f32).f32(HOT_RADIUS as f32);
            end(b, a);
            game::on_hotspot_move(self);
        }
        for q in 0..self.alive.len() {
            let (dx, dy) = (self.dxs[q], self.dys[q]);
            if (dx != 0.0 || dy != 0.0) && self.alive[q] {
                let (x, y) = step(self.xs[q], self.ys[q], dx, dy);
                self.xs[q] = x;
                self.ys[q] = y;
            }
        }
        game::tick(self);
        for q in 0..self.alive.len() {
            if self.alive[q] {
                let r = &mut self.rec[q];
                r[0..4].copy_from_slice(&self.ids[q].to_le_bytes());
                r[4..8].copy_from_slice(&self.xs[q].to_le_bytes());
                r[8..12].copy_from_slice(&self.ys[q].to_le_bytes());
                r[12] = self.flags[q];
            }
        }
    }

    fn build_grid(&mut self) {
        let t = self.tick;
        let join = &self.join;
        self.grid.build(&self.alive, &self.xs, &self.ys, &self.ids, &self.ph, |q| t.wrapping_sub(join[q]) < FRESH_TICKS, &self.rec);
        if self.order_dirty {
            self.order_dirty = false;
            self.order.clear();
            self.order.extend((0..self.alive.len() as u32).filter(|&q| self.alive[q as usize]));
            // viewers on the same socket next to each other: one sendmmsg per run
            let outs = &self.outs;
            self.order.sort_unstable_by_key(|&q| (outs[q as usize].sock, q));
        }
    }

    fn fanout(&mut self, net: &Net, pool: &Pool) {
        if self.scratch.len() < pool.size() {
            self.scratch.resize_with(pool.size(), Scratch::new);
        }
        let fan = Fan {
            tick: self.tick,
            keep: self.keep,
            alive: &self.alive,
            ids: &self.ids,
            xs: &self.xs,
            ys: &self.ys,
            rec: &self.rec,
            mseq: &self.mseq,
            flags: &self.flags,
            names: &self.names,
            grid: &self.grid,
            bcast: &self.bcast,
            order: &self.order,
            outs: self.outs.as_mut_ptr(),
            scratch: self.scratch.as_mut_ptr(),
            net,
            next: AtomicUsize::new(0),
        };
        pool.run(&|w| fan.work(w));
        for s in self.scratch.iter_mut() {
            self.stats.enters += std::mem::take(&mut s.enters);
            self.stats.leaves += std::mem::take(&mut s.leaves_n);
            self.stats.recs += std::mem::take(&mut s.recs_n);
        }
        // clients that stopped acking
        for slot in 0..self.outs.len() {
            if self.alive[slot] && self.outs[slot].kill {
                self.stats.kicked_slow += 1;
                let cid = self.outs[slot].cid;
                self.kill_client(cid, net, true);
            }
        }
    }

    pub fn step(&mut self, net: &Net, pool: &Pool) -> Timing {
        let t0 = Instant::now();
        self.drain(net);
        self.sweep(net);
        let t1 = Instant::now();
        self.simulate();
        let t2 = Instant::now();
        self.build_grid();
        game::deliver_local(self);
        let t3 = Instant::now();
        self.fanout(net, pool);
        self.bcast.clear();
        self.tick += 1;
        let t4 = Instant::now();
        Timing { input: t1 - t0, sim: t2 - t1, grid: t3 - t2, fan: t4 - t3 }
    }
}
