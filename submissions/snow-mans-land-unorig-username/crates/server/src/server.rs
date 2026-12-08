//! The running server (spec 6.2, 6.3, 6.6): 16 sockets, pinned workers, a 20 Hz tick on absolute
//! deadlines. Each tick runs three phases with a barrier after the first two:
//! 1. ingest, every worker on its own sockets and sessions: handshakes, acks, strict frame parsing;
//! 2. apply, worker 0 alone: joins, client messages, leaves, movement, rounds, paint and throws, scores
//!    and claims, hotspot, spatial grid;
//! 3. send, every worker on its own sessions and membership rows: visibility, extension pushes, reliable
//!    lane, packing.
//!
//! Players are written only in phase 2: several workers writing their own slot ranges at once would
//! need aliased `&mut Players`. Phase 3 of tick T and phase 2 of T+1 are ordered by T+1's first barrier.

use crate::handshake::{accept_dgram, challenge, Cookies};
use crate::net::{self, RecvBatch, SendBatch};
use crate::players::{Players, SLOTS_PER_WORKER};
use crate::reliable::{RelIn, RelOut};
use crate::stats::Stats;
use crate::tick::{self, Game};
use crate::vis::Membership;
use crate::wire::{self, ClientMsg};
use crate::Config;
use std::cell::UnsafeCell;
use std::collections::HashMap;
use std::io;
use std::net::{SocketAddr, UdpSocket};
use std::sync::Barrier;
use tide::rng::SplitMix64;
use tide::udp::{parse_data, HELLO_MIN, K_BYE, K_CONNECT, K_DATA, K_HELLO};

const PORTS: u16 = 16;
const RECV_BATCH: usize = 64;
/// 5 s of silence.
const TIMEOUT_TICKS: u32 = 100;
/// Cookie epochs of 10 s.
const EPOCH_TICKS: u32 = 200;
/// A session id's low bits are its index in the worker's table; the rest are random.
const IDX_MASK: u32 = SLOTS_PER_WORKER as u32 - 1;
const _: () = assert!(SLOTS_PER_WORKER.is_power_of_two());

/// A value shared by the workers whose accesses are ordered by the tick's phase barriers, not by locks.
pub(crate) struct Phased<T>(UnsafeCell<T>);

// SAFETY: every access goes through `get`/`get_mut`, whose callers hold a phase in which they are the
// only accessor (`get_mut`) or every accessor only reads (`get`). `Barrier::wait` orders the phases.
unsafe impl<T: Send + Sync> Sync for Phased<T> {}

impl<T> Phased<T> {
    fn new(v: T) -> Self {
        Phased(UnsafeCell::new(v))
    }

    /// # Safety
    /// No other thread accesses the value until the caller's phase ends.
    #[allow(clippy::mut_from_ref)]
    unsafe fn get_mut(&self) -> &mut T {
        &mut *self.0.get()
    }

    /// # Safety
    /// No thread writes the value until the caller's phase ends.
    unsafe fn get(&self) -> &T {
        &*self.0.get()
    }
}

#[derive(PartialEq)]
pub(crate) enum St {
    Free,
    /// Handshake done; `slot` is set once the HELLO frame has been applied.
    Open,
    /// Dropped in phase 1 or 3; phase 2 frees its slot and the entry.
    Closing,
}

/// A client message waiting for phase 2.
pub(crate) enum Msg {
    Hello(Vec<u8>),
    Move(u32, f32, f32),
    Use(u32),
    Layer(u8),
    Aim(i16, i16),
    TeamPick(u8),
    Crown,
}

pub(crate) struct Session {
    pub st: St,
    pub sid: u32,
    pub addr: SocketAddr,
    /// Index into the worker's sockets.
    pub sock: usize,
    nonce: u64,
    last_rx: u32,
    pub slot: Option<usize>,
    pub out: RelOut,
    pub inp: RelIn,
    pub inbox: Vec<Msg>,
    /// Highest reliable seq sent so far: `due` sends a prefix, so a due seq at or below it is a resend.
    pub max_sent: u32,
}

impl Session {
    pub(crate) fn new(st: St, sid: u32, addr: SocketAddr, sock: usize, nonce: u64, tick: u32) -> Self {
        Session { st, sid, addr, sock, nonce, last_rx: tick, slot: None, out: RelOut::new(), inp: RelIn::new(), inbox: Vec::new(), max_sent: 0 }
    }
}

struct Shared {
    game: Phased<Game>,
    sessions: Vec<Phased<Vec<Session>>>,
    after_ingest: Barrier,
    after_apply: Barrier,
    cookies: Cookies,
    stats: Stats,
    t0: u64,
    start_tick: u32,
}

/// A worker's own sockets and the state only it ever touches.
pub(crate) struct Net {
    pub socks: Vec<UdpSocket>,
    pub batches: Vec<SendBatch>,
    by_addr: HashMap<(usize, SocketAddr), usize>,
    rng: SplitMix64,
}

impl Net {
    pub fn close(&mut self, sess: &mut [Session], i: usize, bye: bool) {
        let s = &mut sess[i];
        if bye {
            let mut d = [K_BYE, 0, 0, 0, 0];
            d[1..].copy_from_slice(&s.sid.to_le_bytes());
            let _ = self.socks[s.sock].send_to(&d, s.addr);
        }
        self.by_addr.remove(&(s.sock, s.addr));
        s.st = St::Closing;
        s.inbox.clear();
    }

    fn ingest(&mut self, sess: &mut Vec<Session>, rb: &mut RecvBatch, tick: u32, epoch: u64, cookies: &Cookies) {
        for k in 0..self.socks.len() {
            loop {
                let n = rb.recv(&self.socks[k]);
                for i in 0..n {
                    let (addr, d) = rb.get(i);
                    self.on_dgram(sess, k, addr, d, tick, epoch, cookies);
                }
                if n < RECV_BATCH {
                    break;
                }
            }
        }
        for i in 0..sess.len() {
            if sess[i].st == St::Open && tick.wrapping_sub(sess[i].last_rx) > TIMEOUT_TICKS {
                self.close(sess, i, true);
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn on_dgram(&mut self, sess: &mut Vec<Session>, k: usize, addr: SocketAddr, d: &[u8], tick: u32, epoch: u64, cookies: &Cookies) {
        let u64at = |i: usize| u64::from_le_bytes(d[i..i + 8].try_into().unwrap());
        match d.first() {
            // stateless: the reply is shorter than the HELLO and nothing is stored
            Some(&K_HELLO) if d.len() >= HELLO_MIN => {
                let nonce = u64at(1);
                let _ = self.socks[k].send_to(&challenge(nonce, cookies.make(addr, nonce, epoch)), addr);
            }
            Some(&K_CONNECT) if d.len() >= 17 => {
                let (nonce, cookie) = (u64at(1), u64at(9));
                if !cookies.check(addr, nonce, cookie, epoch) {
                    return;
                }
                if let Some(&i) = self.by_addr.get(&(k, addr)) {
                    if sess[i].nonce == nonce {
                        // our ACCEPT was lost: say it again
                        let _ = self.socks[k].send_to(&accept_dgram(nonce, sess[i].sid), addr);
                        return;
                    }
                    self.close(sess, i, false); // a new connection from the same address
                }
                let i = match sess.iter().position(|s| s.st == St::Free) {
                    Some(i) => i,
                    None if sess.len() < SLOTS_PER_WORKER => {
                        sess.push(Session::new(St::Free, 0, addr, k, 0, tick));
                        sess.len() - 1
                    }
                    None => return, // shortcut: a full worker ignores CONNECT; the client retries
                };
                let sid = (self.rng.next_u64() as u32 & !IDX_MASK) | i as u32;
                sess[i] = Session::new(St::Open, sid, addr, k, nonce, tick);
                self.by_addr.insert((k, addr), i);
                let _ = self.socks[k].send_to(&accept_dgram(nonce, sid), addr);
            }
            Some(&K_DATA) => {
                let Some(data) = parse_data(d) else { return };
                let i = (data.session & IDX_MASK) as usize;
                let Some(s) = sess.get_mut(i) else { return };
                if s.st != St::Open || s.sid != data.session || s.addr != addr || s.sock != k {
                    return;
                }
                s.last_rx = tick;
                s.out.on_ack(data.ack);
                let mut bad = false;
                for (seq, body) in data.rel {
                    s.inp.accept(seq, body, |b| {
                        bad = bad
                            || wire::parse_frames(b, |m| match m {
                                ClientMsg::Hello(name) => s.inbox.push(Msg::Hello(name.to_vec())),
                                ClientMsg::Move { seq, dx, dy } => s.inbox.push(Msg::Move(seq, dx, dy)),
                                ClientMsg::Use { seq } => s.inbox.push(Msg::Use(seq)),
                                ClientMsg::Layer { layer, .. } => s.inbox.push(Msg::Layer(layer)),
                                ClientMsg::Aim { dx, dy } => s.inbox.push(Msg::Aim(dx, dy)),
                                ClientMsg::TeamPick(team) => s.inbox.push(Msg::TeamPick(team)),
                                ClientMsg::Crown => s.inbox.push(Msg::Crown),
                                ClientMsg::IgnoredExt => {}
                            })
                            .is_err();
                    });
                }
                if bad {
                    self.close(sess, i, true); // a malformed core frame drops the client
                }
            }
            Some(&K_BYE) if d.len() >= 5 => {
                let sid = u32::from_le_bytes(d[1..5].try_into().unwrap());
                if let Some(&i) = self.by_addr.get(&(k, addr)) {
                    if sess[i].sid == sid {
                        self.close(sess, i, false);
                    }
                }
            }
            _ => {}
        }
    }
}

fn entropy() -> u64 {
    use std::hash::{BuildHasher, Hasher};
    std::collections::hash_map::RandomState::new().build_hasher().finish()
}

fn worker(w: usize, sh: &Shared, socks: Vec<UdpSocket>, rows: &mut [u64], wpr: usize) {
    net::pin_current(w);
    // SAFETY: prctl with an integer argument has no memory effects; failure only means coarser sleeps.
    unsafe { libc::prctl(libc::PR_SET_TIMERSLACK, 1 as libc::c_ulong) };
    let batches = socks.iter().map(|_| SendBatch::new()).collect();
    let mut net = Net { socks, batches, by_addr: HashMap::new(), rng: SplitMix64(entropy()) };
    let mut rb = RecvBatch::new(RECV_BATCH);
    let mut send = tick::SendScratch::default();
    let mut tick = sh.start_tick;
    loop {
        tick::sleep_until(sh.t0 + (tick - sh.start_tick) as u64 * tick::TICK_NS);
        let t = tick::now_ns();
        {
            // SAFETY: phase 1: worker w alone touches its own session table.
            let sess = unsafe { sh.sessions[w].get_mut() };
            let epoch = ((tick - sh.start_tick) / EPOCH_TICKS) as u64;
            net.ingest(sess, &mut rb, tick, epoch, &sh.cookies);
        }
        tick::lap(&sh.stats, 0, t);
        sh.after_ingest.wait();
        if w == 0 {
            let t = tick::now_ns();
            // SAFETY: phase 2: worker 0 alone; every other worker waits at `after_apply`, and none
            // touches the game or any session table until then.
            let (g, mut all) = unsafe { (sh.game.get_mut(), sh.sessions.iter().map(|s| s.get_mut()).collect::<Vec<_>>()) };
            tick::apply(g, &mut all, tick, &sh.stats);
            sh.stats.players.store(g.live, std::sync::atomic::Ordering::Relaxed);
            sh.stats.ext_bytes.fetch_add(std::mem::take(&mut g.ext_bytes), std::sync::atomic::Ordering::Relaxed);
            tick::lap(&sh.stats, 1, t);
        }
        sh.after_apply.wait();
        let t = tick::now_ns();
        {
            // SAFETY: phase 3: the game is read-only for every worker; worker w alone touches its own
            // session table, and its membership rows are its own `rows` chunk.
            let (g, sess) = unsafe { (sh.game.get(), sh.sessions[w].get_mut()) };
            tick::send(&mut net, g, sess, rows, wpr, w, tick, &mut send, &sh.stats);
        }
        tick::lap(&sh.stats, 2, t);
        tick += 1;
    }
}

pub(crate) fn run(cfg: Config) -> io::Result<()> {
    if cfg.workers == 0 {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "workers must be at least 1"));
    }
    let socks = net::bind_ports(cfg.bind, cfg.port, PORTS)?;
    let slots = cfg.workers * SLOTS_PER_WORKER;
    let mut members = Membership::new(slots);
    let wpr = members.words_per_row();
    let sh = Shared {
        game: Phased::new(Game::new(Players::new(cfg.workers), cfg.seed, entropy())),
        sessions: (0..cfg.workers).map(|_| Phased::new(Vec::new())).collect(),
        after_ingest: Barrier::new(cfg.workers),
        after_apply: Barrier::new(cfg.workers),
        cookies: Cookies::new(),
        stats: Stats::default(),
        t0: tick::now_ns(),
        start_tick: cfg.start_tick,
    };
    // worker w owns ports 2w and 2w+1 (with fewer than 8 workers the pairs wrap around)
    let mut owned: Vec<Vec<UdpSocket>> = (0..cfg.workers).map(|_| Vec::new()).collect();
    for (p, s) in socks.into_iter().enumerate() {
        owned[(p / 2) % cfg.workers].push(s);
    }
    let sh = &sh;
    std::thread::scope(|sc| {
        sc.spawn(|| sh.stats.print_forever());
        for (w, (socks, rows)) in owned.into_iter().zip(members.worker_rows(cfg.workers)).enumerate() {
            sc.spawn(move || worker(w, sh, socks, rows, wpr));
        }
    });
    Ok(())
}
