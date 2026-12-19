//! One shard = one thread with its own mio loop and its own bots. Bots in a
//! shard share a clock and know each other's true positions and inputs, so
//! they cross-check what the server tells them about each other.
//!
//! The bots speak only the core contract (docs/CORE.md): HELLO, MOVE, USE,
//! LAYER in; WELCOME, STATE, LEAVE, INFO, RESULT, HOTSPOT, TICK_END, REJECT out.
//! Extension opcodes (0xA0..=0xFF) are ignored.
//!
//! Everything a server sends is treated as untrusted: out-of-range values are
//! protocol violations (counted, fail the run) and never crash the bot.

use crate::metrics::{C, M};
use crate::nav::{Nav, Step};
use mio::net::{TcpStream, UdpSocket};
use mio::{Events, Interest, Poll, Token};
use std::collections::{HashMap, VecDeque};
use std::hash::{BuildHasherDefault, Hasher};
use std::io::{ErrorKind, Read, Write};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tide::core::{core, step_terrain, unit_dir, HotspotPath};
use tide::map::{Field, TerrainMap, FAR, MAX_LAYERS};
use tide::proto::*;
use tide::rng::SplitMix64;
use tide::udp::ClientConn;

// ------------------------------------------------------------ fast int map

#[derive(Default)]
pub struct IdHasher(u64);
impl Hasher for IdHasher {
    fn finish(&self) -> u64 {
        self.0
    }
    fn write(&mut self, b: &[u8]) {
        for &x in b {
            self.0 = (self.0 ^ x as u64).wrapping_mul(0x100_0000_01B3);
        }
    }
    fn write_u32(&mut self, i: u32) {
        self.0 = (i as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    }
    fn write_u64(&mut self, i: u64) {
        self.0 = i.wrapping_mul(0x9E37_79B9_7F4A_7C15);
    }
}
type IdMap<K, V> = HashMap<K, V, BuildHasherDefault<IdHasher>>;

// ------------------------------------------------------------ config

pub struct ShardCfg {
    pub id: usize,
    pub addrs: Vec<SocketAddr>,
    pub seed: u64,
    pub bot_seed: u64,
    pub target: Arc<AtomicUsize>,
    pub out: Arc<Mutex<M>>,
    pub beat: Arc<AtomicU64>,
    pub stop: Arc<AtomicBool>,
    pub churn_per_min: f64,
    pub connect_per_sec: usize,
    pub udp: bool,
    /// the terrain map and the shared flow fields
    pub nav: Arc<Nav>,
    /// every player id currently held by a bot, across all shards (ids must be unique server-wide)
    pub ids: Arc<Mutex<std::collections::HashSet<u32>>>,
}

/// A bot's connection: a TCP stream, or a UDP socket plus the client side of
/// the UDP protocol (which turns datagrams back into an ordered frame stream).
enum Net {
    Tcp(TcpStream),
    Udp(UdpSocket, Box<ClientConn>),
}

const HIST: usize = 64;
/// How long to wait for an answer (RESULT, REJECT) before counting it missing.
const REPLY: Duration = Duration::from_secs(2);

#[derive(Clone, Copy, PartialEq)]
enum Role {
    /// walks between random points
    Wanderer,
    /// crowds the hotspot and runs when it moves
    Swarmer,
    /// mostly stands still and USEs
    User,
}

#[derive(Default, Clone, Copy)]
struct Seen {
    base: u32,
    mask: u64,
}

/// A LAYER we sent and are waiting on.
#[derive(Clone, Copy)]
struct LayerReq {
    layer: u8,
    /// last tick we (re)sent it
    tick: u32,
    at: Instant,
    /// deliberately illegal: must be rejected
    probe: bool,
    /// for a probe: the REJECT reason it must get (16 not allowed here, 17 locked)
    want: u8,
}

/// A USE we sent and are waiting on.
struct PendingUse {
    seq: u32,
    at: Instant,
    tick: u32,
    /// sent before the cooldown ran out: must be rejected
    probe: bool,
}

struct Bot {
    net: Net,
    connected: bool,
    rbuf: Vec<u8>,
    wbuf: Vec<u8>,
    wpos: usize,
    hello_at: Instant,
    welcomed: bool,
    welcomed_at: Instant,
    welcome_tick: u32,
    login_counted: bool,
    last_rx: Instant,
    id: u32,
    rng: SplitMix64,
    role: Role,
    // truth
    x: f32,
    y: f32,
    last_tick: u32,
    have_tick: bool,
    /// best-observed tick schedule, as a rotating window minimum (survives clock drift)
    est_cur: f64,
    est_prev: f64,
    est_rot: u32,
    hist: [(u32, f32, f32); HIST],
    seen: IdMap<u32, Seen>,
    hotspot_k: Option<u64>,
    // movement
    move_seq: u32,
    move_sent_tick: u32,
    prev_ack: u32,
    dir: (f32, f32),
    move_pend: VecDeque<(u32, Instant)>,
    target: Option<(f32, f32)>,
    pause_until: Instant,
    /// last tick our position changed (or we set off): for stuck detection
    moved_tick: u32,
    // terrain
    layer: u8,
    layer_pend: Option<LayerReq>,
    layer_seq: u32,
    layer_probe_at: Instant,
    /// a wanderer that first walks to a cell allowing a locked layer and asks for it
    lock_tester: bool,
    /// a lock tester standing on its cell: the next LAYER probe is the locked one
    lock_ready: bool,
    /// next point on the current flow-field leg
    goal: Option<(f32, f32)>,
    /// wanderer: waypoint index (usize::MAX = pick one), arrival slack in cells
    wp: usize,
    slack: u16,
    /// chaser: hotspot period being chased
    hot_k: u64,
    // USE
    use_seq: u32,
    use_pend: VecDeque<PendingUse>,
    /// USEs given up on after REPLY (already counted unanswered): a RESULT for one is late, not a protocol error
    use_expired: VecDeque<u32>,
    next_use: Instant,
    last_result: Option<Instant>,
    probe_at: Instant,
    balance: u64,
}

impl Bot {
    fn send(&mut self, m: &CMsg) {
        put_client(&mut self.wbuf, m);
    }
    /// Stopped, and the server has acknowledged it: our position is final.
    fn stopped(&self) -> bool {
        self.have_tick && self.dir == (0.0, 0.0) && self.prev_ack == self.move_seq
    }
    /// Heading somewhere for 10+ ticks without moving.
    fn stuck(&self) -> bool {
        self.dir != (0.0, 0.0) && self.prev_ack == self.move_seq && self.last_tick >= self.moved_tick + 10
    }
    fn send_layer(&mut self, layer: u8, probe: bool, now: Instant) {
        self.send_layer_want(layer, probe, 0, now);
    }
    fn send_layer_want(&mut self, layer: u8, probe: bool, want: u8, now: Instant) {
        self.layer_seq += 1;
        let seq = self.layer_seq;
        self.layer_pend = Some(LayerReq { layer, tick: self.last_tick, at: now, probe, want });
        self.send(&CMsg::Layer { seq, layer });
    }
    /// Follow flow field `f` one think. Returns true on arrival (within `slack` cells).
    fn follow(&mut self, nav: &Nav, f: &Field, slack: u16, now: Instant) -> bool {
        if let Some(p) = self.layer_pend {
            if !p.probe {
                // waiting for our layer switch; resend if it hasn't happened in 10 ticks
                self.set_dir(0.0, 0.0);
                if self.last_tick > p.tick + 10 && self.stopped() {
                    self.send_layer(p.layer, false, now);
                }
                return false;
            }
        }
        let replan = match self.goal {
            None => true,
            Some((gx, gy)) => (gx - self.x).powi(2) + (gy - self.y).powi(2) < 36.0 || self.stuck(),
        };
        if replan {
            self.goal = None;
            match nav.plan(f, self.x, self.y, self.layer, slack) {
                Step::Arrived | Step::Lost => return true,
                Step::Switch(l) => {
                    self.set_dir(0.0, 0.0);
                    if self.stopped() && self.layer_pend.is_none() {
                        self.send_layer(l, false, now);
                    }
                    return false;
                }
                Step::Goto(gx, gy) => self.goal = Some((gx, gy)),
            }
        }
        if let Some((gx, gy)) = self.goal {
            self.set_dir(gx - self.x, gy - self.y);
        }
        false
    }
    /// Head in direction (dx, dy); only sends a MOVE when it really changes.
    fn set_dir(&mut self, dx: f32, dy: f32) {
        let d = unit_dir(dx, dy);
        let changed = (d.0 - self.dir.0).abs() > 0.03 || (d.1 - self.dir.1).abs() > 0.03 || (d == (0.0, 0.0)) != (self.dir == (0.0, 0.0));
        if changed {
            // predict with exactly what the server will use: its own normalization of what we send
            self.dir = unit_dir(d.0, d.1);
            self.move_seq += 1;
            self.move_sent_tick = self.last_tick;
            self.moved_tick = self.last_tick;
            if self.move_pend.len() >= 8 {
                self.move_pend.pop_front();
            }
            self.move_pend.push_back((self.move_seq, Instant::now()));
            let seq = self.move_seq;
            self.send(&CMsg::Move { seq, dx: d.0, dy: d.1 });
        }
    }
    fn hist_at(&self, t: u32) -> Option<(f32, f32)> {
        let h = self.hist[(t as usize) % HIST];
        if h.0 == t && self.have_tick {
            Some((h.1, h.2))
        } else {
            None
        }
    }
}

struct Shard {
    cfg: ShardCfg,
    t0: Instant,
    poll: Poll,
    bots: Vec<Option<Bot>>,
    free: Vec<usize>,
    by_id: IdMap<u32, usize>,
    m: M,
    rng: SplitMix64,
    path: HotspotPath,
    spots: Vec<(f32, f32)>,
    max_tick: u32,
    vis_cursor: u32,
    pchecks: Vec<(usize, u32, u32, u32, f32, f32)>, // observer slot, target id, tick, observer id, x, y
    rec_counter: u32,
    connect_queue: VecDeque<Instant>,
    last_pop: Instant,
    /// hotspot period whose crowd we last sampled
    chase_sampled: u64,
}

pub fn run(cfg: ShardCfg) {
    let rng = SplitMix64(cfg.bot_seed ^ (cfg.id as u64).wrapping_mul(0x1234_5678_9ABC_DEF1));
    let path = HotspotPath::new(cfg.seed, &cfg.nav.map);
    let first = (path.x as f32, path.y as f32);
    let mut sh = Shard {
        t0: Instant::now(),
        poll: Poll::new().expect("poll"),
        bots: Vec::new(),
        free: Vec::new(),
        by_id: IdMap::default(),
        m: M::default(),
        rng,
        path,
        spots: vec![first],
        max_tick: 0,
        vis_cursor: 0,
        pchecks: Vec::new(),
        rec_counter: 0,
        connect_queue: VecDeque::new(),
        last_pop: Instant::now(),
        chase_sampled: u64::MAX,
        cfg,
    };
    sh.main_loop();
}

impl Shard {
    fn now_ms(&self, t: Instant) -> f64 {
        (t - self.t0).as_secs_f64() * 1000.0
    }

    /// Seeded hotspot position for period k (cached; bounded so a bogus tick can't hang us).
    fn spot(&mut self, k: u64) -> Option<(f32, f32)> {
        if k as usize > self.spots.len() + 100_000 {
            return None;
        }
        while self.spots.len() <= k as usize {
            self.path.advance(&self.cfg.nav.map);
            self.spots.push((self.path.x as f32, self.path.y as f32));
        }
        Some(self.spots[k as usize])
    }

    /// The server broke the protocol: count it, print what was wrong (for the
    /// first few), and drop this bot's connection.
    fn violation(&mut self, why: String) -> bool {
        self.m.inc(C::proto_violations);
        let n = self.m.get(C::proto_violations);
        if n <= 10 {
            eprintln!("protocol violation (bot shard {}): {why}", self.cfg.id);
        } else if n == 11 {
            eprintln!("(more protocol violations in this shard; only the first 10 are printed)");
        }
        false
    }

    /// A wrong REJECT reason: print the first few in this shard, keep the connection.
    fn note_once(&mut self, why: String) -> bool {
        let n = self.m.get(C::layer_reason_fail);
        if n <= 3 {
            eprintln!("wrong REJECT reason (bot shard {}): {why}", self.cfg.id);
        }
        true
    }

    fn main_loop(&mut self) {
        let mut events = Events::with_capacity(4096);
        let mut scratch = vec![0u8; 64 * 1024];
        let mut last_think = Instant::now();
        let mut last_check = Instant::now();
        let mut last_sec = Instant::now();
        while !self.cfg.stop.load(Ordering::Relaxed) {
            let _ = self.poll.poll(&mut events, Some(Duration::from_millis(5)));
            let now = Instant::now();
            for ev in events.iter() {
                let slot = ev.token().0;
                let mut dead = false;
                if ev.is_writable() {
                    if let Some(b) = self.bots.get_mut(slot).and_then(|b| b.as_mut()) {
                        if let (false, Net::Tcp(stream)) = (b.connected, &b.net) {
                            match stream.peer_addr() {
                                Ok(_) => b.connected = true,
                                Err(e) if e.kind() == ErrorKind::NotConnected => {}
                                Err(_) => dead = true,
                            }
                        }
                    }
                }
                if ev.is_readable() || ev.is_read_closed() {
                    dead |= !self.read_bot(slot, &mut scratch, now);
                }
                if ev.is_error() {
                    dead = true;
                }
                if !dead {
                    dead |= !self.flush_bot(slot);
                }
                if dead {
                    self.drop_bot(slot, true);
                }
            }
            while self.connect_queue.front().is_some_and(|&t| t <= now) {
                self.connect_queue.pop_front();
                self.connect(now);
            }
            if now - last_think >= Duration::from_millis(20) {
                last_think = now;
                for slot in 0..self.bots.len() {
                    if self.bots[slot].is_some() {
                        self.think(slot, now);
                        if !self.flush_bot(slot) {
                            self.drop_bot(slot, true);
                        }
                    }
                }
            }
            if now - last_check >= Duration::from_millis(100) {
                last_check = now;
                self.checks();
            }
            if now - last_sec >= Duration::from_secs(1) {
                last_sec = now;
                self.population(now);
                self.publish();
            }
            // our own event-loop lag: if the load generator is overloaded the step is void, not failed
            let work = now.elapsed();
            self.m.inc(C::loop_iters);
            if work > Duration::from_millis(10) {
                self.m.inc(C::loop_slow);
            }
        }
        self.publish();
    }

    fn publish(&mut self) {
        self.m.live = self.bots.iter().filter(|b| b.is_some()).count() as u64;
        self.m.welcomed = self.bots.iter().filter(|b| b.as_ref().is_some_and(|b| b.welcomed)).count() as u64;
        *self.cfg.out.lock().unwrap() = self.m.clone();
        self.cfg.beat.fetch_add(1, Ordering::Relaxed);
    }

    // ------------------------------------------------------------ population

    fn population(&mut self, now: Instant) {
        // tick slots: ticks every bot welcomed for the whole interval should have received
        let dt = (now - self.last_pop).as_secs_f64();
        let since = self.last_pop;
        self.last_pop = now;
        let full = self.bots.iter().filter(|b| b.as_ref().is_some_and(|b| b.welcomed && b.welcomed_at <= since)).count() as u64;
        self.m.add(C::tick_slots, full * (dt * 20.0).round() as u64);

        let target = self.cfg.target.load(Ordering::Relaxed);
        let live = self.bots.iter().filter(|b| b.is_some()).count();
        // churn: disconnect a few and let them reconnect as new players
        if self.cfg.churn_per_min > 0.0 {
            let p = self.cfg.churn_per_min / 60.0;
            for slot in 0..self.bots.len() {
                if self.bots[slot].as_ref().is_some_and(|b| b.welcomed) && self.rng.f64() < p {
                    self.drop_bot(slot, false);
                }
            }
        }
        let live2 = self.bots.iter().filter(|b| b.is_some()).count() + self.connect_queue.len();
        if live2 < target {
            // spread new connections at random moments across the next second
            let n = (target - live2).min(self.cfg.connect_per_sec);
            let mut at: Vec<Instant> = (0..n).map(|_| now + Duration::from_secs_f64(self.rng.f64())).collect();
            at.sort();
            self.connect_queue.extend(at);
        } else if live > target {
            let mut extra = live - target;
            for slot in (0..self.bots.len()).rev() {
                if extra == 0 {
                    break;
                }
                if self.bots[slot].is_some() {
                    self.drop_bot(slot, false);
                    extra -= 1;
                }
            }
        }
    }

    fn connect(&mut self, now: Instant) {
        let addr = self.cfg.addrs[self.rng.below(self.cfg.addrs.len() as u32) as usize];
        let slot = self.free.pop().unwrap_or_else(|| {
            self.bots.push(None);
            self.bots.len() - 1
        });
        let net = if self.cfg.udp {
            let bind: SocketAddr = if addr.is_ipv4() { "0.0.0.0:0".parse().unwrap() } else { "[::]:0".parse().unwrap() };
            let sock = UdpSocket::bind(bind).and_then(|mut s| {
                s.connect(addr)?;
                self.poll.registry().register(&mut s, Token(slot), Interest::READABLE)?;
                Ok(s)
            });
            match sock {
                Ok(s) => Net::Udp(s, Box::new(ClientConn::new(self.rng.next_u64()))),
                Err(_) => {
                    self.m.inc(C::connect_fail);
                    self.free.push(slot);
                    return;
                }
            }
        } else {
            let mut stream = match TcpStream::connect(addr) {
                Ok(s) => s,
                Err(_) => {
                    self.m.inc(C::connect_fail);
                    self.free.push(slot);
                    return;
                }
            };
            let _ = stream.set_nodelay(true);
            if self.poll.registry().register(&mut stream, Token(slot), Interest::READABLE | Interest::WRITABLE).is_err() {
                self.m.inc(C::connect_fail);
                self.free.push(slot);
                return;
            }
            Net::Tcp(stream)
        };
        self.m.inc(C::connects);
        let mut rng = SplitMix64(self.rng.next_u64());
        let role = match rng.below(10) {
            0..=3 => Role::Wanderer,
            4..=7 => Role::Swarmer,
            _ => Role::User,
        };
        let name = random_name(&mut rng);
        let lock_tester = role == Role::Wanderer && rng.below(3) == 0;
        let first_use = now + Duration::from_secs_f64(2.0 + 10.0 * rng.f64());
        let probe_at = now + Duration::from_secs_f64(20.0 + 60.0 * rng.f64());
        let layer_probe_at = now + Duration::from_secs_f64(10.0 + 50.0 * rng.f64());
        let mut b = Bot {
            net,
            connected: self.cfg.udp,
            rbuf: Vec::with_capacity(16 * 1024),
            wbuf: Vec::with_capacity(256),
            wpos: 0,
            hello_at: now,
            welcomed: false,
            welcomed_at: now,
            welcome_tick: 0,
            login_counted: false,
            last_rx: now,
            id: 0,
            rng,
            role,
            x: 0.0,
            y: 0.0,
            last_tick: 0,
            have_tick: false,
            est_cur: f64::INFINITY,
            est_prev: f64::INFINITY,
            est_rot: 0,
            hist: [(u32::MAX, 0.0, 0.0); HIST],
            seen: IdMap::default(),
            hotspot_k: None,
            move_seq: 0,
            move_sent_tick: 0,
            prev_ack: 0,
            dir: (0.0, 0.0),
            move_pend: VecDeque::new(),
            target: None,
            pause_until: now,
            moved_tick: 0,
            layer: 0,
            layer_pend: None,
            layer_seq: 0,
            layer_probe_at,
            lock_tester,
            lock_ready: false,
            goal: None,
            wp: usize::MAX,
            slack: 0,
            hot_k: u64::MAX,
            use_seq: 0,
            use_pend: VecDeque::new(),
            use_expired: VecDeque::new(),
            next_use: first_use,
            last_result: None,
            probe_at,
            balance: 0,
        };
        b.send(&CMsg::Hello { name });
        self.bots[slot] = Some(b);
    }

    fn drop_bot(&mut self, slot: usize, unexpected: bool) {
        if let Some(mut b) = self.bots[slot].take() {
            match &mut b.net {
                Net::Tcp(s) => {
                    let _ = self.poll.registry().deregister(s);
                }
                Net::Udp(s, c) => {
                    c.bye(|d| {
                        let _ = s.send(d);
                    });
                    let _ = self.poll.registry().deregister(s);
                }
            }
            if b.id != 0 && self.by_id.get(&b.id) == Some(&slot) {
                self.by_id.remove(&b.id);
                self.cfg.ids.lock().unwrap().remove(&b.id);
            }
            if unexpected {
                self.m.inc(C::drops);
            }
            self.free.push(slot);
        }
    }

    fn flush_bot(&mut self, slot: usize) -> bool {
        let Some(b) = self.bots[slot].as_mut() else { return true };
        if !b.connected {
            return true;
        }
        match &mut b.net {
            Net::Udp(sock, conn) => {
                if !b.wbuf.is_empty() {
                    conn.queue(&b.wbuf);
                    b.wbuf.clear();
                }
                let mut ok = true;
                conn.poll(Instant::now(), |d| {
                    if let Err(e) = sock.send(d) {
                        // a full socket buffer just loses the datagram; anything else is fatal
                        ok &= e.kind() == ErrorKind::WouldBlock;
                    }
                });
                ok && !conn.is_closed() && conn.unacked() < (1 << 20)
            }
            Net::Tcp(stream) => {
                while b.wpos < b.wbuf.len() {
                    match stream.write(&b.wbuf[b.wpos..]) {
                        Ok(0) => return false,
                        Ok(n) => b.wpos += n,
                        Err(e) if e.kind() == ErrorKind::WouldBlock => break,
                        Err(e) if e.kind() == ErrorKind::NotConnected => return true,
                        Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                        Err(_) => return false,
                    }
                }
                if b.wpos == b.wbuf.len() {
                    b.wbuf.clear();
                    b.wpos = 0;
                }
                true
            }
        }
    }

    fn read_bot(&mut self, slot: usize, scratch: &mut [u8], now: Instant) -> bool {
        loop {
            let Some(b) = self.bots[slot].as_mut() else { return true };
            let r = match &mut b.net {
                Net::Tcp(stream) => match stream.read(scratch) {
                    Ok(0) => return false,
                    Ok(n) => {
                        b.rbuf.extend_from_slice(&scratch[..n]);
                        Ok(n)
                    }
                    Err(e) => Err(e),
                },
                Net::Udp(sock, conn) => match sock.recv(scratch) {
                    Ok(n) => {
                        if n > tide::udp::DGRAM_MAX {
                            // bigger datagrams wouldn't survive a normal internet path
                            return self.violation(format!("a {n}-byte datagram (UDP datagrams are at most {} bytes, docs/PROTOCOL.md)", tide::udp::DGRAM_MAX));
                        }
                        let before = (conn.dropped_stale, conn.dropped_gap, conn.dup_rel, conn.partial_ticks);
                        if !conn.on_datagram(&scratch[..n], &mut b.rbuf) {
                            return false;
                        }
                        self.m.add(C::udp_stale, conn.dropped_stale - before.0);
                        self.m.add(C::udp_gap, conn.dropped_gap - before.1);
                        self.m.add(C::udp_dup_rel, conn.dup_rel - before.2);
                        self.m.add(C::udp_partial, conn.partial_ticks - before.3);
                        Ok(n)
                    }
                    Err(e) => Err(e),
                },
            };
            match r {
                Ok(n) => {
                    if let Some(b) = self.bots[slot].as_mut() {
                        b.connected = true;
                    }
                    self.m.add(C::bytes_in, n as u64);
                    self.m.add(C::dgrams_in, 1);
                    if !self.process_rbuf(slot, now) {
                        return false;
                    }
                }
                Err(e) if e.kind() == ErrorKind::WouldBlock => return true,
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Err(e) if e.kind() == ErrorKind::NotConnected => return true,
                Err(_) => return false,
            }
        }
    }

    /// Handle every complete frame in the bot's read buffer.
    fn process_rbuf(&mut self, slot: usize, now: Instant) -> bool {
        let Some(b) = self.bots[slot].as_mut() else { return true };
        let buf = std::mem::take(&mut b.rbuf);
        let mut ok = true;
        let res = for_each_frame(&buf, |op, payload| {
            if !self.handle(slot, op, payload, now) {
                ok = false;
            }
            ok
        });
        let Some(b) = self.bots[slot].as_mut() else { return true };
        b.rbuf = buf;
        match res {
            Ok(used) => {
                b.rbuf.drain(..used);
            }
            Err(()) => {
                if ok {
                    // for_each_frame only fails by itself on a zero-length frame
                    return self.violation("a frame with length 0 (every frame has at least an opcode)".to_string());
                }
                return false;
            }
        }
        b.rbuf.len() <= 1 << 20
    }

    // ------------------------------------------------------------ server messages

    fn handle(&mut self, slot: usize, op: u8, p: &[u8], now: Instant) -> bool {
        let mut r = Rd::new(p);
        let welcomed = self.bots[slot].as_ref().unwrap().welcomed;
        if !welcomed && op != S_WELCOME && op < EXT_FIRST {
            return self.violation(format!("{} before WELCOME (WELCOME must be the first core frame to a new player)", op_name(op)));
        }
        let size = core().world.size as f32;
        match op {
            S_WELCOME => {
                let (Some(id), Some(tick), Some(x), Some(y), Some(_name)) = (r.u32(), r.u32(), r.f32(), r.f32(), r.str()) else {
                    return self.violation(short(p, "WELCOME", "u32 playerId, u32 tick, f32 x, f32 y, str name"));
                };
                let max_tick = self.max_tick;
                let why = if welcomed {
                    Some("a second WELCOME on the same connection".to_string())
                } else if id == 0 {
                    Some("WELCOME playerId 0 (ids must be non-zero)".to_string())
                } else if self.by_id.contains_key(&id) || self.cfg.ids.lock().unwrap().contains(&id) {
                    Some(format!("WELCOME playerId {id} is already the id of another connected player (ids must be unique across all ports)"))
                } else if tick >= 1 << 31 {
                    Some(format!("WELCOME tick {tick} is not a plausible tick number (ticks count from 0 at server start)"))
                } else if max_tick > 0 && (tick as i64 - max_tick as i64).abs() > 40 {
                    Some(format!("WELCOME tick {tick} is more than 40 ticks from the newest tick other players see ({max_tick}); every port must share one tick counter"))
                } else if !(0.0..=size).contains(&x) || !(0.0..=size).contains(&y) {
                    Some(format!("WELCOME position ({x}, {y}) is outside the world 0..{size}"))
                } else {
                    None
                };
                if let Some(why) = why {
                    return self.violation(why);
                }
                self.cfg.ids.lock().unwrap().insert(id);
                let b = self.bots[slot].as_mut().unwrap();
                let lat = (now - b.hello_at).as_secs_f64() * 1000.0;
                b.id = id;
                b.welcomed = true;
                b.welcomed_at = now;
                b.welcome_tick = tick;
                b.last_rx = now;
                b.x = x;
                b.y = y;
                b.layer = 0;
                // everyone starts on layer 0, on a cell that allows it
                self.m.inc(C::terrain_checks);
                if !self.cfg.nav.map.allowed_at(x, y, 0) {
                    self.m.inc(C::terrain_fail);
                }
                let b = self.bots[slot].as_mut().unwrap();
                if !b.login_counted {
                    b.login_counted = true;
                    self.m.inc(C::logins);
                    self.m.login_lat.add(lat);
                }
                self.by_id.insert(id, slot);
            }
            S_STATE => {
                let (Some(tick), Some(n)) = (r.u32(), r.u16()) else { return self.violation(short(p, "STATE", "u32 tick, u16 n, ...")) };
                let rest = r.rest();
                if rest.len() != n as usize * STATE_RECORD {
                    return self.violation(format!(
                        "STATE tick {tick} says n = {n} records ({} bytes) but has {} bytes after the 6-byte header (each record is {STATE_RECORD} bytes: u32 id, f32 x, f32 y, u8 flags)",
                        n as usize * STATE_RECORD,
                        rest.len()
                    ));
                }
                let b = self.bots[slot].as_ref().unwrap();
                // a record only counts if it arrives before its tick is closed
                if b.have_tick && tick != b.last_tick + 1 {
                    return true;
                }
                let obs_id = b.id;
                for rec in rest.chunks_exact(STATE_RECORD) {
                    let id = u32::from_le_bytes(rec[0..4].try_into().unwrap());
                    if !self.by_id.contains_key(&id) {
                        continue;
                    }
                    let x = f32::from_le_bytes(rec[4..8].try_into().unwrap());
                    let y = f32::from_le_bytes(rec[8..12].try_into().unwrap());
                    let b = self.bots[slot].as_mut().unwrap();
                    let s = b.seen.entry(id).or_default();
                    if tick >= s.base {
                        let sh = tick - s.base;
                        s.mask = if sh >= 64 { 0 } else { s.mask << sh };
                        s.base = tick;
                        s.mask |= 1;
                    } else if s.base - tick < 64 {
                        s.mask |= 1 << (s.base - tick);
                    }
                    self.rec_counter = self.rec_counter.wrapping_add(1);
                    if self.rec_counter % 8 == 0 && self.pchecks.len() < 200_000 {
                        self.pchecks.push((slot, id, tick, obs_id, x, y));
                    }
                }
            }
            S_LEAVE => {
                let (Some(tick), Some(n)) = (r.u32(), r.u16()) else { return self.violation(short(p, "LEAVE", "u32 tick, u16 n, ...")) };
                let got = r.rest().len();
                if got != n as usize * 4 {
                    return self.violation(format!("LEAVE tick {tick} says n = {n} ids ({} bytes) but has {got} bytes after the 6-byte header", n as usize * 4));
                }
            }
            S_INFO => {
                let (Some(_id), Some(_name)) = (r.u32(), r.str()) else { return self.violation(short(p, "INFO", "u32 id, str name")) };
            }
            S_TICK_END => return self.on_tick_end(slot, p, &mut r, now),
            S_RESULT => {
                let (Some(seq), Some(outcome), Some(balance)) = (r.u32(), r.u16(), r.u64()) else {
                    return self.violation(short(p, "RESULT", "u32 seq, u16 outcome, u64 balance"));
                };
                let c = core();
                let b = self.bots[slot].as_mut().unwrap();
                if let Some(i) = b.use_expired.iter().position(|&s| s == seq) {
                    // answered, but more than 2 s late: it already counts as unanswered
                    b.use_expired.remove(i);
                    b.balance = balance; // the server's ledger includes it; follow it so later balances still compare
                    self.m.inc(C::use_after_timeout);
                    if self.m.get(C::use_after_timeout) == 1 {
                        eprintln!("note: a RESULT arrived more than 2 s after its USE (counted as unanswered; the server is falling behind)");
                    }
                    return true;
                }
                let Some(i) = b.use_pend.iter().position(|u| u.seq == seq) else {
                    return self.violation(format!("RESULT for seq {seq}, which is not a USE this bot sent and is still waiting on"));
                };
                let u = b.use_pend.remove(i).unwrap();
                if outcome as usize >= c.use_.outcomes.len() {
                    return self.violation(format!("RESULT outcome {outcome} is out of range (data/core.json has {} outcomes)", c.use_.outcomes.len()));
                }
                self.m.inc(C::uses);
                self.m.input_lat.add((now - u.at).as_secs_f64() * 1000.0);
                if u.probe {
                    // it was too soon: it should have been rejected
                    self.m.inc(C::probe_fail);
                }
                if b.last_tick > u.tick + c.use_.reply_ticks + 1 {
                    self.m.inc(C::use_late);
                }
                b.balance += c.use_.outcomes[outcome as usize].reward;
                if balance != b.balance {
                    self.m.inc(C::ledger_fail);
                    b.balance = balance; // count each mismatch once
                }
                self.m.outcomes[outcome as usize] += 1;
                b.last_result = Some(now);
                b.next_use = now + Duration::from_secs_f64(match b.role {
                    Role::User => 1.5 + 1.5 * b.rng.f64(),
                    _ => 8.0 + 12.0 * b.rng.f64(),
                });
            }
            S_HOTSPOT => {
                let (Some(tick), Some(x), Some(y), Some(rad)) = (r.u32(), r.f32(), r.f32(), r.f32()) else {
                    return self.violation(short(p, "HOTSPOT", "u32 tick, f32 x, f32 y, f32 radius"));
                };
                let every = core().hotspot.every_ticks;
                let k = (tick / every) as u64;
                let Some((hx, hy)) = self.spot(k) else {
                    return self.violation(format!("HOTSPOT tick {tick} (period {k}) is far beyond any plausible tick (ticks count from 0 at server start)"));
                };
                self.m.inc(C::hotspot_checks);
                // a message right at a period boundary may describe either period
                let near_edge = tick % every < 3 || tick % every > every - 3;
                let alt = if near_edge && k > 0 { self.spot(k - 1) } else { None };
                let matches = |(px, py): (f32, f32)| (px - x).abs() < 0.5 && (py - y).abs() < 0.5;
                if !(matches((hx, hy)) || alt.is_some_and(matches)) || (rad - core().hotspot.radius as f32).abs() > 0.01 {
                    self.m.inc(C::hotspot_fail);
                }
                let b = self.bots[slot].as_mut().unwrap();
                b.hotspot_k = Some(b.hotspot_k.map_or(k, |h| h.max(k)));
            }
            S_REJECT => {
                let (Some(rop), Some(reason)) = (r.u8(), r.u8()) else { return self.violation(short(p, "REJECT", "u8 opcode, u8 reason")) };
                let b = self.bots[slot].as_mut().unwrap();
                if rop == C_LAYER {
                    match b.layer_pend.take() {
                        Some(p) if p.probe => {
                            // rejected, as it should be; now the reason: 16 not allowed here, 17 locked
                            if reason != p.want {
                                self.m.inc(C::layer_reason_fail);
                                if p.want == 17 {
                                    self.m.inc(C::lock_fail);
                                }
                                let what = if p.want == 17 { "a locked layer this cell allows" } else { "a layer this cell doesn't allow" };
                                return self.note_once(format!("LAYER {} ({what}) got REJECT reason {reason}; expected {} (docs/CORE.md -> Terrain)", p.layer, p.want));
                            }
                            return true;
                        }
                        _ => {
                            self.m.inc(C::unexpected_rejects);
                            return true;
                        }
                    }
                }
                if rop == C_USE {
                    if let Some(i) = b.use_pend.iter().position(|u| u.probe) {
                        b.use_pend.remove(i);
                        return true;
                    }
                }
                if rop == C_USE {
                    // a legal USE was rejected; forget the oldest one
                    b.use_pend.pop_front();
                }
                self.m.inc(C::unexpected_rejects);
            }
            op if op >= EXT_FIRST => {}
            _ => return self.violation(format!("unknown core opcode 0x{op:02x} (server core frames are 0x81-0x88; extensions are 0xA0-0xFF)")),
        }
        true
    }

    fn on_tick_end(&mut self, slot: usize, p: &[u8], r: &mut Rd, now: Instant) -> bool {
        let (Some(tick), Some(seq), Some(x), Some(y), Some(_flags), Some(layer)) = (r.u32(), r.u32(), r.f32(), r.f32(), r.u8(), r.u8()) else {
            return self.violation(short(p, "TICK_END", "u32 tick, u32 lastMoveSeq, f32 x, f32 y, u8 flags, u8 layer = 18 bytes"));
        };
        let size = core().world.size as f32;
        let why = {
            let b = self.bots[slot].as_ref().unwrap();
            if b.have_tick && tick <= b.last_tick {
                Some(format!("TICK_END tick {tick} is not after the previous TICK_END's tick {}", b.last_tick))
            } else if b.have_tick && tick > b.last_tick + 200 {
                Some(format!("TICK_END tick {tick} jumps more than 200 ticks past the previous one ({})", b.last_tick))
            } else if !b.have_tick && tick < b.welcome_tick {
                Some(format!("first TICK_END tick {tick} is before the WELCOME tick {}", b.welcome_tick))
            } else if !b.have_tick && tick > b.welcome_tick + 200 {
                Some(format!("first TICK_END tick {tick} is more than 200 ticks after the WELCOME tick {}", b.welcome_tick))
            } else if seq > b.move_seq {
                Some(format!("TICK_END lastMoveSeq {seq} is higher than any MOVE seq this bot has sent ({})", b.move_seq))
            } else if !(0.0..=size).contains(&x) || !(0.0..=size).contains(&y) {
                Some(format!("TICK_END position ({x}, {y}) is outside the world 0..{size}"))
            } else {
                None
            }
        };
        if let Some(why) = why {
            return self.violation(why);
        }
        let nm = self.now_ms(now);
        let b = self.bots[slot].as_mut().unwrap();
        b.last_rx = now;
        // tick delivery latency relative to the best-observed schedule
        let est = nm - tick as f64 * 50.0;
        if tick >= b.est_rot + 600 {
            b.est_rot = tick;
            b.est_prev = b.est_cur;
            b.est_cur = f64::INFINITY;
        }
        b.est_cur = b.est_cur.min(est);
        self.m.tick_lat.add(nm - (b.est_cur.min(b.est_prev) + tick as f64 * 50.0));
        // input latency: MOVE sent -> first TICK_END acknowledging it (bot's own clock)
        while b.move_pend.front().is_some_and(|m| m.0 <= seq) {
            let (_, at) = b.move_pend.pop_front().unwrap();
            self.m.input_lat.add((now - at).as_secs_f64() * 1000.0);
        }
        self.m.inc(C::ticks);
        if b.have_tick && tick != b.last_tick + 1 {
            self.m.add(C::missed_ticks, (tick - b.last_tick - 1) as u64);
        }
        let map = &*self.cfg.nav.map;
        let consecutive = b.have_tick && tick == b.last_tick + 1;
        // layers: unchanged unless we asked (LAYER), and the switch was legal where we stood
        self.m.inc(C::layer_checks);
        if layer != b.layer {
            match b.layer_pend {
                Some(p) if p.layer == layer => {
                    b.layer_pend = None;
                    let legal = layer < MAX_LAYERS && (!consecutive || map.allowed_at(b.x, b.y, layer));
                    if p.probe {
                        self.m.inc(C::layer_probe_fail); // an illegal LAYER was applied
                        if p.want == 17 {
                            self.m.inc(C::lock_fail);
                        }
                        self.m.inc(C::layer_fail);
                    } else if !legal {
                        self.m.inc(C::layer_fail);
                    }
                }
                _ => self.m.inc(C::layer_fail), // a layer we never asked for
            }
        }
        b.layer = layer;
        // terrain: you can only ever stand on a cell that allows your layer
        self.m.inc(C::terrain_checks);
        if !map.allowed_at(x, y, layer) {
            self.m.inc(C::terrain_fail);
        }
        if (x, y) != (b.x, b.y) {
            b.moved_tick = tick;
        }
        // movement is exact: 5 units a tick in the acknowledged direction, clamped to the
        // world, sliding along or stopping at cells the map doesn't allow on this layer
        // (a LAYER is applied before that tick's movement, so this tick's layer counts)
        if consecutive {
            let (px, py) = (b.x, b.y);
            self.m.inc(C::move_checks);
            let bad = if seq == b.move_seq && b.prev_ack == b.move_seq {
                let (ex, ey) = step_terrain(map, px, py, b.dir.0, b.dir.1, layer);
                (x - ex).abs() > 0.01 || (y - ey).abs() > 0.01
            } else {
                // the direction changed this tick: just the speed limit
                let d = (((x - px) as f64).powi(2) + ((y - py) as f64).powi(2)).sqrt();
                d > core().step() + 0.01
            };
            if bad {
                self.m.inc(C::move_fail);
            }
            // a MOVE must be acknowledged within 10 ticks
            if seq != b.move_seq && tick > b.move_sent_tick + 10 {
                self.m.inc(C::move_ack_fail);
                b.move_sent_tick = tick; // count once per 10 ticks
            }
            self.m.inc(C::move_acks);
        }
        b.prev_ack = seq;
        b.x = x;
        b.y = y;
        b.last_tick = tick;
        b.have_tick = true;
        b.hist[(tick as usize) % HIST] = (tick, x, y);
        // the hotspot must be announced on join and within 2 s of every move
        let every = core().hotspot.every_ticks;
        let k = (tick / every) as u64;
        if tick % every >= 40 && tick >= b.welcome_tick + 40 && b.hotspot_k.is_none_or(|h| h < k) {
            self.m.inc(C::hotspot_missing);
            b.hotspot_k = Some(k); // count once per period
        }
        if tick % every == 40 {
            self.m.inc(C::hotspot_due);
        }
        if tick > self.max_tick {
            self.max_tick = tick;
        }
        true
    }

    // ------------------------------------------------------------ behavior

    fn think(&mut self, slot: usize, now: Instant) {
        let every = core().hotspot.every_ticks;
        let k = (self.max_tick / every) as u64;
        let spot = self.spot(k).unwrap_or(self.spots[0]);
        let Some(b) = self.bots[slot].as_mut() else { return };
        if !b.welcomed || !b.have_tick {
            if !b.login_counted && now - b.hello_at > Duration::from_secs(2) {
                b.login_counted = true;
                self.m.inc(C::login_timeouts);
            }
            if now - b.hello_at > Duration::from_secs(5) && (!b.welcomed || now - b.last_rx > Duration::from_secs(1)) {
                self.drop_bot(slot, true);
            }
            return;
        }
        // a connection that stops getting ticks counts as missed ticks, then a drop
        if now - b.last_rx > Duration::from_secs(1) {
            self.m.inc(C::stalls);
            self.m.add(C::missed_ticks, 20);
            self.drop_bot(slot, true);
            return;
        }
        // USEs that never got an answer
        while b.use_pend.front().is_some_and(|u| now - u.at > REPLY) {
            let u = b.use_pend.pop_front().unwrap();
            if b.use_expired.len() >= 32 {
                b.use_expired.pop_front();
            }
            b.use_expired.push_back(u.seq);
            if u.probe {
                self.m.inc(C::probe_fail);
            } else {
                self.m.inc(C::use_noreply);
            }
        }

        // USE, and now and then a deliberate too-early one
        if b.use_pend.is_empty() {
            if now >= b.probe_at && b.last_result.is_some_and(|t| now - t < Duration::from_millis(150)) {
                b.probe_at = now + Duration::from_secs_f64(30.0 + 60.0 * b.rng.f64());
                b.use_seq += 1;
                let seq = b.use_seq;
                b.use_pend.push_back(PendingUse { seq, at: now, tick: b.last_tick, probe: true });
                b.send(&CMsg::Use { seq });
                self.m.inc(C::probes);
            } else if now >= b.next_use {
                b.use_seq += 1;
                let seq = b.use_seq;
                b.use_pend.push_back(PendingUse { seq, at: now, tick: b.last_tick, probe: false });
                b.send(&CMsg::Use { seq });
                b.next_use = now + Duration::from_secs(30); // until the RESULT says otherwise
            }
        }

        // a LAYER probe nobody answered, or a legal one that's taking too long
        if let Some(p) = b.layer_pend {
            if p.probe && now - p.at > REPLY {
                b.layer_pend = None;
                self.m.inc(C::layer_probe_fail);
                if p.want == 17 {
                    self.m.inc(C::lock_fail);
                }
            }
        }
        // now and then a deliberately illegal LAYER: one this cell doesn't allow
        // (or >= 4) must get REJECT 16; a locked one the cell allows, REJECT 17
        if now >= b.layer_probe_at && b.layer_pend.is_none() && b.stopped() {
            b.layer_probe_at = now + Duration::from_secs_f64(30.0 + 60.0 * b.rng.f64());
            let full = &*self.cfg.nav.full;
            let cell = TerrainMap::cell_of(b.x, b.y);
            let bad: Vec<u8> = (0..MAX_LAYERS).filter(|&l| !full.allowed(cell, l)).collect();
            let locked: Vec<u8> = (0..MAX_LAYERS).filter(|&l| full.allowed(cell, l) && !full.is_free(l)).collect();
            let force = std::mem::take(&mut b.lock_ready);
            if !locked.is_empty() && (bad.is_empty() || force || b.rng.below(2) == 0) {
                let l = locked[b.rng.below(locked.len() as u32) as usize];
                b.send_layer_want(l, true, 17, now);
                self.m.inc(C::lock_probes);
            } else {
                let l = if bad.is_empty() { MAX_LAYERS + b.rng.below(4) as u8 } else { bad[b.rng.below(bad.len() as u32) as usize] };
                b.send_layer_want(l, true, 16, now);
            }
            self.m.inc(C::layer_probes);
        }

        // where to go
        if now < b.pause_until {
            b.set_dir(0.0, 0.0);
            return;
        }
        let nav = self.cfg.nav.clone();
        let size = core().world.size as f32;
        match b.role {
            Role::Wanderer if b.lock_tester && nav.lock.is_some() => {
                // walk to the nearest cell that allows a locked layer, then ask for it
                // there (the probe above picks the locked layer on such a cell)
                if b.follow(&nav, nav.lock.as_ref().unwrap(), 0, now) {
                    b.set_dir(0.0, 0.0);
                    if b.stopped() && b.layer_pend.is_none() {
                        b.lock_tester = false;
                        b.lock_ready = true;
                        b.layer_probe_at = now;
                    }
                }
            }
            Role::Wanderer => {
                // follow one of the shared waypoint fields; pick the nearest of 4 random ones
                if b.wp == usize::MAX {
                    let cell = TerrainMap::cell_of(b.x, b.y);
                    let mut best = (FAR, usize::MAX);
                    for _ in 0..4 {
                        let i = b.rng.below(nav.waypoints.len() as u32) as usize;
                        let d = nav.waypoints[i].1.get(cell, b.layer);
                        if d > 8 && d < best.0 {
                            best = (d, i);
                        }
                    }
                    if best.1 == usize::MAX {
                        b.pause_until = now + Duration::from_secs_f64(b.rng.f64() * 2.0);
                        return;
                    }
                    b.wp = best.1;
                    b.slack = b.rng.below(8) as u16;
                    b.goal = None;
                }
                let wp = b.wp;
                if b.follow(&nav, &nav.waypoints[wp].1, b.slack, now) {
                    b.set_dir(0.0, 0.0);
                    b.wp = usize::MAX;
                    b.goal = None;
                    b.pause_until = now + Duration::from_secs_f64(b.rng.f64() * 5.0);
                }
            }
            Role::Swarmer => {
                // crowd the hotspot: follow this period's field into the circle, then
                // head for a personal spot within 1.5 radii (where bots stood before terrain)
                if b.hot_k != k {
                    b.hot_k = k;
                    b.goal = None;
                    b.target = None;
                }
                let Some(f) = nav.hotspot_field(k) else {
                    b.set_dir(0.0, 0.0); // its field is being made (a few ms)
                    return;
                };
                if let Some((tx, ty)) = b.target {
                    if (tx - b.x).powi(2) + (ty - b.y).powi(2) < 36.0 {
                        b.set_dir(0.0, 0.0);
                    } else if b.stuck() {
                        b.target = None;
                        b.set_dir(0.0, 0.0);
                    } else {
                        b.set_dir(tx - b.x, ty - b.y);
                    }
                } else if b.follow(&nav, &f, 0, now) {
                    let r = core().hotspot.radius as f32;
                    let mut pick = (b.x, b.y);
                    for _ in 0..8 {
                        let a = b.rng.f64() as f32 * std::f32::consts::TAU;
                        let d = b.rng.f64().sqrt() as f32 * 1.5 * r;
                        let (tx, ty) = ((spot.0 + a.cos() * d).clamp(0.0, size), (spot.1 + a.sin() * d).clamp(0.0, size));
                        if nav.map.line_clear(b.x, b.y, tx, ty, b.layer) {
                            pick = (tx, ty);
                            break;
                        }
                    }
                    b.target = Some(pick);
                    b.goal = None;
                }
            }
            Role::User => {
                if b.target.is_none() && b.rng.f64() < 0.002 {
                    let a = b.rng.f64() as f32 * std::f32::consts::TAU;
                    let d = 30.0 + b.rng.f64() as f32 * 120.0;
                    b.target = Some(((b.x + a.cos() * d).clamp(50.0, size - 50.0), (b.y + a.sin() * d).clamp(50.0, size - 50.0)));
                }
                match b.target {
                    Some((tx, ty)) => {
                        let (dx, dy) = (tx - b.x, ty - b.y);
                        // arrived, or walked into terrain this layer can't cross
                        if dx * dx + dy * dy < 36.0 || b.stuck() {
                            b.set_dir(0.0, 0.0);
                            b.target = None;
                            b.pause_until = now + Duration::from_secs_f64(b.rng.f64() * 5.0);
                        } else {
                            b.set_dir(dx, dy);
                        }
                    }
                    None => b.set_dir(0.0, 0.0),
                }
            }
        }
    }

    // ------------------------------------------------------------ cross-checks

    fn checks(&mut self) {
        // 0. how many hotspot chasers made it, sampled 1 s before each jump
        let every = core().hotspot.every_ticks;
        let k = (self.max_tick / every) as u64;
        if self.max_tick % every >= every - 20 && self.chase_sampled != k {
            self.chase_sampled = k;
            if let Some((hx, hy)) = self.spot(k) {
                let r = core().hotspot.radius as f32;
                for b in self.bots.iter().flatten() {
                    if b.welcomed && b.role == Role::Swarmer {
                        self.m.inc(C::chase_n);
                        let d2 = (b.x - hx).powi(2) + (b.y - hy).powi(2);
                        if d2 <= r * r {
                            self.m.inc(C::chase_in);
                        }
                        // chasers aim at spots spread over 1.5 radii (only 44% of that disc is inside r)
                        if d2 <= (1.5 * r + 6.0).powi(2) {
                            self.m.inc(C::chase_near);
                        }
                    }
                }
            }
        }
        // 1. positions and over-sharing on sampled STATE records
        let mut keep = Vec::new();
        let checks = std::mem::take(&mut self.pchecks);
        for (obs_slot, tid, tick, obs_id, x, y) in checks {
            let Some(o) = self.bots[obs_slot].as_ref().filter(|b| b.id == obs_id) else { continue };
            let Some(&ts) = self.by_id.get(&tid) else { continue };
            let Some(t) = self.bots[ts].as_ref() else { continue };
            match (o.hist_at(tick), t.hist_at(tick)) {
                (Some(op), Some(tp)) => {
                    self.m.inc(C::pos_checks);
                    if (tp.0 - x).abs() > 0.01 || (tp.1 - y).abs() > 0.01 {
                        self.m.inc(C::pos_fail);
                    }
                    self.m.inc(C::over_checks);
                    let d = ((op.0 - tp.0).powi(2) + (op.1 - tp.1).powi(2)).sqrt();
                    if d > 155.5 {
                        self.m.inc(C::over_fail);
                    }
                }
                _ => {
                    if self.max_tick < tick + 20 {
                        keep.push((obs_slot, tid, tick, obs_id, x, y));
                    }
                }
            }
        }
        self.pchecks = keep;

        // 2. visibility: sample observers at a tick everyone has finished
        let e_max = self.max_tick.saturating_sub(8);
        if self.vis_cursor == 0 {
            self.vis_cursor = e_max;
        }
        let mut evals = 0;
        while self.vis_cursor < e_max && evals < 4 {
            self.vis_cursor += 1;
            evals += 1;
            self.visibility_at(self.vis_cursor);
        }
        if e_max > self.vis_cursor + 40 {
            self.vis_cursor = e_max; // fell behind; skip ahead
        }
    }

    fn visibility_at(&mut self, e: u32) {
        // own bots with a stable history at e-4..=e
        let mut pts: Vec<(usize, f32, f32)> = Vec::new();
        for (slot, b) in self.bots.iter().enumerate() {
            let Some(b) = b else { continue };
            if !b.welcomed || b.welcome_tick + 20 > e {
                continue;
            }
            if (0..5).all(|k| b.hist_at(e - k).is_some()) {
                let p = b.hist_at(e).unwrap();
                pts.push((slot, p.0, p.1));
            }
        }
        if pts.len() < 2 {
            return;
        }
        let mut cells: HashMap<(i32, i32), Vec<usize>> = HashMap::new();
        for (i, &(_, x, y)) in pts.iter().enumerate() {
            cells.entry(((x / 150.0) as i32, (y / 150.0) as i32)).or_default().push(i);
        }
        let samples = 24.min(pts.len());
        for _ in 0..samples {
            let oi = self.rng.below(pts.len() as u32) as usize;
            let (os, ox, oy) = pts[oi];
            let (cx, cy) = ((ox / 150.0) as i32, (oy / 150.0) as i32);
            for gx in cx - 1..=cx + 1 {
                for gy in cy - 1..=cy + 1 {
                    let Some(list) = cells.get(&(gx, gy)) else { continue };
                    for &ti in list {
                        if ti == oi {
                            continue;
                        }
                        let (ts, _, _) = pts[ti];
                        let o = self.bots[os].as_ref().unwrap();
                        let t = self.bots[ts].as_ref().unwrap();
                        let mut ds = [0f32; 5];
                        for k in 0..5u32 {
                            let a = o.hist_at(e - k).unwrap();
                            let bb = t.hist_at(e - k).unwrap();
                            ds[k as usize] = ((a.0 - bb.0).powi(2) + (a.1 - bb.1).powi(2)).sqrt();
                        }
                        if ds.iter().any(|&d| d > 148.0) {
                            continue;
                        }
                        let s = o.seen.get(&t.id).copied().unwrap_or_default();
                        let got = |tick: u32| tick <= s.base && s.base - tick < 64 && (s.mask >> (s.base - tick)) & 1 == 1;
                        if ds[0] <= 49.0 {
                            self.m.inc(C::vis_near);
                            if !got(e) {
                                self.m.inc(C::vis_near_fail);
                            }
                        } else {
                            self.m.inc(C::vis_far);
                            if !(0..4).any(|k| got(e - k)) {
                                self.m.inc(C::vis_far_fail);
                            }
                        }
                    }
                }
            }
        }
    }
}

// ------------------------------------------------------------ helpers

fn random_name(rng: &mut SplitMix64) -> String {
    const A: &[&str] = &["Salty", "Swift", "Iron", "Neon", "Pixel", "Lucky", "Brave", "Quiet", "Rusty", "Stormy", "Sunny", "Velvet", "Zany", "Frosty"];
    const B: &[&str] = &["Sam", "Jo", "Ray", "Lee", "Kai", "Max", "Ana", "Bo", "Cy", "Eli", "Gus", "Ivy", "Lou", "Mo"];
    let a = A[rng.below(A.len() as u32) as usize];
    let b = B[rng.below(B.len() as u32) as usize];
    let n = rng.below(100);
    match rng.below(3) {
        0 => format!("{a}{b}"),
        1 => format!("{a}_{b}{n}"),
        _ => format!("{b}{n}"),
    }
}

/// A short or garbled core frame: name it and say what layout was expected.
fn short(p: &[u8], what: &str, layout: &str) -> String {
    let head: Vec<String> = p.iter().take(24).map(|b| format!("{b:02x}")).collect();
    format!("{what} payload is {} bytes and doesn't parse as {layout} (payload starts {})", p.len(), head.join(" "))
}

fn op_name(op: u8) -> String {
    let n = match op {
        S_WELCOME => "WELCOME",
        S_STATE => "STATE",
        S_LEAVE => "LEAVE",
        S_INFO => "INFO",
        S_RESULT => "RESULT",
        S_HOTSPOT => "HOTSPOT",
        S_TICK_END => "TICK_END",
        S_REJECT => "REJECT",
        _ => "an unknown core frame",
    };
    format!("{n} (0x{op:02x})")
}
