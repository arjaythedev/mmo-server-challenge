//! The running server (spec 6.2, 6.3, 6.6): 16 sockets, pinned workers, a 20 Hz tick on absolute
//! deadlines (with SML_CLOCK, resumed at wall time when the clock falls more than that far behind). Each tick runs three phases with a barrier after the first two:
//! 1. ingest, every worker on its own sockets and sessions: handshakes, acks, strict frame parsing;
//! 2. apply, worker 0 alone: joins, client messages, leaves, movement, rounds, paint and throws, scores
//!    and roles, hotspot, spatial grid;
//! 3. send: visibility, extension pushes, reliable lane, packing. Each worker's sessions are cut into
//!    chunks of 64 that its owner claims front first; a worker with none of its own left claims the rest
//!    of the others' the same way, sending on the owner's socket (tail work-stealing, `send_phase`).
//!
//! Players are written only in phase 2: several workers writing their own slot ranges at once would
//! need aliased `&mut Players`. Phase 3 of tick T and phase 2 of T+1 are ordered by T+1's first barrier.
//! A worker waits for every chunk of its own table to finish before its next ingest (`Table::wait_done`).
//! On a tick already past the next one's deadline, a worker that does not share a core with worker 0 may
//! hold its last chunks' messages queued and send them during the next apply (`Hold`), so `wait_done`
//! no longer means a table's messages are on the wire; they still all go before the next send phase.

use crate::grid;
use crate::handshake::{accept_dgram, challenge, Cookies};
use crate::net::{self, RecvBatch, SendBatch};
use crate::players::{Players, SLOTS_PER_WORKER};
use crate::reliable::{RelIn, RelOut};
use crate::stats::{SendSplit, Stats};
use crate::tick::{self, Game};
use crate::wire::{self, ClientMsg};
use crate::Config;
use std::cell::UnsafeCell;
use std::collections::HashMap;
use std::io;
use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicPtr, AtomicU32, AtomicU64, AtomicUsize, Ordering::{AcqRel, Acquire, Relaxed, Release}};
use std::sync::Barrier;
use tide::rng::SplitMix64;
use tide::udp::{parse_data, HELLO_MIN, K_BYE, K_CONNECT, K_DATA, K_HELLO};

const PORTS: u16 = 16;
const RECV_BATCH: usize = 64;
/// Most `recvmmsg` batches one ingest pass reads from a socket (4,096 datagrams, several times the bench
/// peak): a flood on one port waits in the kernel buffer for the next tick instead of holding every worker
/// at the barrier. shortcut: a fixed count, not a time budget; switch if a capped flood still overruns.
/// Unit tests use 2, which a default-size kernel buffer can hold more than.
const RECV_BATCHES: usize = if cfg!(test) { 2 } else { 64 };
/// The reference server's per-tick limit: a session that sends more DATA datagrams, or more frames (ignored
/// extension frames too), in one tick gets BYE. Browsers and bots send a few of each per tick.
pub(crate) const IN_MAX: u32 = 256;
/// 5 s of silence.
const TIMEOUT_TICKS: u32 = 100;
/// Cookie epochs of 10 s.
const EPOCH_TICKS: u32 = 200;
/// A session id's low bits are its index in the worker's table; the rest are random.
const IDX_MASK: u32 = SLOTS_PER_WORKER as u32 - 1;
const _: () = assert!(SLOTS_PER_WORKER.is_power_of_two());
/// Sessions per send-phase claim; unit tests use 8 so a small table has several.
pub(crate) const CHUNK: usize = if cfg!(test) { 8 } else { 64 };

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
    /// Phase 2 found no slot for its HELLO, or phase 3 found its reliable backlog over the limit; the next
    /// ingest says BYE (only the worker's `Net` may close, and phase 3 may run on another worker).
    Refused,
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
    Resume(u64),
    Ping(u8),
}

pub(crate) struct Session {
    pub st: St,
    pub sid: u32,
    pub addr: SocketAddr,
    /// `addr` as `sendmmsg` takes it, converted once.
    pub name: net::Name,
    /// Index into the worker's sockets.
    pub sock: usize,
    nonce: u64,
    last_rx: u32,
    /// DATA datagrams received on tick `last_rx`.
    rx_n: u32,
    /// Frames parsed on tick `last_rx`, ignored extension frames included.
    rx_frames: u32,
    pub slot: Option<usize>,
    pub out: RelOut,
    pub inp: RelIn,
    pub inbox: Vec<Msg>,
    /// Highest reliable seq sent so far: `due` sends a prefix, so a due seq at or below it is a resend.
    pub max_sent: u32,
}

impl Session {
    pub(crate) fn new(st: St, sid: u32, addr: SocketAddr, sock: usize, nonce: u64, tick: u32) -> Self {
        Session { st, sid, addr, name: net::to_storage(addr), sock, nonce, last_rx: tick, rx_n: 0, rx_frames: 0, slot: None, out: RelOut::new(), inp: RelIn::new(), inbox: Vec::new(), max_sent: 0 }
    }
}

/// One worker's send work for the tick, claimed a chunk at a time by its owner and by any worker with none
/// of its own left. A claim is one `fetch_add`, so each chunk has one sender, which alone touches its
/// sessions; chunks start in table order, so a client's place never moves.
pub(crate) struct Table {
    sess: AtomicPtr<Session>,
    len: AtomicUsize,
    /// SML_SPATIAL: the send order (`respace`), empty for table order. Written by the owner in phase 1
    /// after `wait_done`, read by senders in phase 3.
    order: Phased<Vec<u64>>,
    /// This tick's chunk count, the next chunk to claim, and the chunks finished.
    pub(crate) n: AtomicUsize,
    next: AtomicUsize,
    pub(crate) done: AtomicUsize,
}

impl Table {
    pub(crate) fn new() -> Self {
        let z = || AtomicUsize::new(0);
        Table { sess: AtomicPtr::new(std::ptr::null_mut()), len: z(), n: z(), next: z(), done: z(), order: Phased::new(Vec::new()) }
    }

    /// SML_SPATIAL, phase 1 (the owner, after `wait_done` and its ingest): `respace` on this table's order.
    ///
    /// # Safety
    /// No other thread touches the order until the next send phase.
    pub(crate) unsafe fn respace(&self, sess: &[Session], p: &Players, sort: bool) {
        respace(unsafe { self.order.get_mut() }, sess, p, sort);
    }

    /// Phase 2 (worker 0, every table): this tick's sessions, open for claiming. Every claim of the last
    /// tick is over, since each worker has passed the first barrier.
    pub(crate) fn open(&self, sess: &mut Vec<Session>) {
        self.sess.store(sess.as_mut_ptr(), Relaxed);
        self.len.store(sess.len(), Relaxed);
        self.n.store(sess.len().div_ceil(CHUNK), Relaxed);
        self.next.store(0, Relaxed);
        self.done.store(0, Relaxed);
    }

    /// Before the owner's next ingest: until a thief still sending a chunk of this table is done with it.
    fn wait_done(&self) {
        let n = self.n.load(Relaxed);
        while self.done.load(Acquire) < n {
            std::hint::spin_loop();
        }
    }
}

/// `order` as `(Morton code of the player's cell) << 32 | session index`, one entry per session: a new
/// session goes last until `sort` re-sorts the lot, so a send phase's far-pass grid reads move across the
/// map instead of jumping, and runs of near neighbours share warm buckets. Sessions with no player sort
/// last; equal cells keep index order, so a re-sort moves only clients that changed cell.
pub(crate) fn respace(order: &mut Vec<u64>, sess: &[Session], p: &Players, sort: bool) {
    order.extend(order.len() as u64..sess.len() as u64);
    if sort {
        for e in order.iter_mut() {
            let i = *e as u32 as usize;
            let key = sess[i].slot.filter(|_| sess[i].st == St::Open).map_or(u32::MAX, |s| grid::morton(p.x[s], p.y[s]));
            *e = (key as u64) << 32 | i as u64;
        }
        order.sort_unstable();
    }
}

/// Which of a late tick's chunks a worker leaves queued (`tick::send` with `hold`) for `tick::flush_held`
/// after the next tick's first barrier, while worker 0 applies and the others would idle. The default
/// never holds.
#[derive(Default)]
pub(crate) struct Hold {
    /// Hold only once the clock is past this (the next tick's deadline).
    pub after: u64,
    /// The most flush time to hold (ns): a deeply late tick would otherwise hold every chunk, and a held
    /// flush longer than apply delays the next send phase.
    pub budget: u64,
    /// One sent chunk's flush time, a running average: the estimate for a held one.
    pub chunk_flush: u64,
    /// Estimated flush time held this tick.
    pub held: u64,
}

/// `Hold::after` under SML_HOLD2 for a send phase starting at `now`: 0, holding from the first chunk that
/// fits, when this worker's average send time `est` predicts it ends within `margin` of the next deadline,
/// else today's (only once past it).
pub(crate) fn hold_after(now: u64, est: u64, deadline: u64, margin: u64) -> u64 {
    let next = deadline + tick::TICK_NS;
    if now + est + margin > next {
        0
    } else {
        next
    }
}

/// Most ticks one resume moves the clock: the bot rejects a TICK_END more than 200 past the last it got, so
/// back-to-back resumes with one or two TICK_ENDs lost between them stay within that.
const RESUME_MAX: u32 = 49;
/// Wire ticks that must run so the hotspot period's equality checks fire (jump at 0, Yeti Pass refill at 600).
const RESUME_ALIGN: u32 = 600;

/// The offset for internal tick `tick` given the last one `off`: unchanged while its wire tick's deadline is at
/// most `behind` ns past at `now`, else moved so it runs as the newest wire tick whose deadline has passed, by at
/// most RESUME_MAX and never past the next multiple of RESUME_ALIGN.
pub(crate) fn clock_off(tick: u32, off: u32, start: u32, t0: u64, now: u64, behind: u64) -> u32 {
    let w = tick.wrapping_add(off);
    if now <= t0 + w.wrapping_sub(start) as u64 * tick::TICK_NS + behind {
        return off;
    }
    // now is past w's deadline, so wall >= w; align >= w
    let wall = start.wrapping_add(((now - t0) / tick::TICK_NS) as u32);
    let align = w.next_multiple_of(RESUME_ALIGN);
    off.wrapping_add(wall.min(w + RESUME_MAX).min(align) - w)
}

/// The offset for `tick`: the first worker there picks it with `pick(last offset)`, the rest take its answer.
/// No worker reaches tick + 1 before every worker has read tick's value (`after_ingest`).
pub(crate) fn agree_off(clock: &AtomicU64, tick: u32, pick: impl FnOnce(u32) -> u32) -> u32 {
    let v = clock.load(Acquire);
    if (v >> 32) as u32 == tick {
        return v as u32;
    }
    let off = pick(v as u32);
    match clock.compare_exchange(v, (tick as u64) << 32 | off as u64, AcqRel, Acquire) {
        Ok(_) => off,
        Err(won) => won as u32,
    }
}

/// Phase 3 for worker `me`: its own table's chunks in order, then what is left of every other worker's,
/// from `me + 1` on, each on that worker's sockets through `nets[v]` (clones; `nets[me]` is its own). The
/// split is summed over every chunk it sent, with the count it took from other tables.
///
/// # Safety
/// Phase 3: the game is read-only, every table was opened this tick (`Table::open`) and its owner holds
/// no reference into its sessions until `wait_done`.
#[allow(clippy::too_many_arguments)]
pub(crate) unsafe fn send_phase(me: usize, tables: &[Table], nets: &mut [Net], g: &Game, tick: u32, x: &mut tick::SendScratch, stats: &Stats, h: &mut Hold) -> SendSplit {
    let mut sp = SendSplit::default();
    for k in 0..tables.len() {
        let v = (me + k) % tables.len();
        let t = &tables[v];
        loop {
            let c = t.next.fetch_add(1, Relaxed);
            if c >= t.n.load(Relaxed) {
                break;
            }
            #[cfg(test)]
            if k == 0 && tests::SLOW.get() {
                // test hook: a slow owner holds its first chunk until every other one has been claimed
                while t.next.load(Relaxed) < t.n.load(Relaxed) {
                    std::thread::yield_now();
                }
            }
            let at = c * CHUNK;
            let len = CHUNK.min(t.len.load(Relaxed) - at);
            // SAFETY: the fetch_add made chunk c ours alone, and the caller's contract keeps the table's
            // sessions in place and untouched by its owner.
            // the table's chunks left from c must all fit: an unheld chunk after a held one would flush it
            // on the same net, so a table's hold, once started, runs to its end
            let tail = (t.n.load(Relaxed) - c) as u64 * h.chunk_flush;
            let hold = h.chunk_flush > 0 && h.held + tail <= h.budget && tick::now_ns() > h.after;
            let (base, order) = (t.sess.load(Relaxed), unsafe { t.order.get() });
            let s = if order.is_empty() {
                tick::send(&mut nets[v], g, unsafe { std::slice::from_raw_parts_mut(base.add(at), len) }.iter_mut(), v, tick, x, stats, hold)
            } else {
                // SAFETY: as above; `order` is a permutation of the table's indices, so chunks stay disjoint
                tick::send(&mut nets[v], g, order[at..at + len].iter().map(|&e| unsafe { &mut *base.add(e as u32 as usize) }), v, tick, x, stats, hold)
            };
            if hold {
                h.held += h.chunk_flush;
            } else {
                h.chunk_flush = if h.chunk_flush == 0 { s.flush } else { (h.chunk_flush * 7 + s.flush) / 8 };
            }
            (sp.view, sp.pack, sp.flush, sp.records, sp.spans) = (sp.view + s.view, sp.pack + s.pack, sp.flush + s.flush, sp.records + s.records, sp.spans + s.spans);
            sp.stolen += (k > 0) as u64;
            t.done.fetch_add(1, Release);
        }
    }
    sp
}

struct Shared {
    game: Phased<Game>,
    sessions: Vec<Phased<Vec<Session>>>,
    tables: Vec<Table>,
    after_ingest: Barrier,
    after_apply: Barrier,
    /// Running average of phase 2's time (ns), for `Hold::budget`.
    apply_ns: AtomicU64,
    /// Off with SML_NO_HOLD set, for A/B runs.
    hold: bool,
    /// SML_HOLD2=<margin ms>: hold on ticks predicted late (`hold_after`), with a budget of all of apply.
    hold2: Option<u64>,
    /// SML_SPATIAL set: serve each table in its players' Morton order (`respace`), one table re-sorted a tick.
    spatial: bool,
    /// SML_EXTDEFER=<margin ms>: on a tick worker 0 predicts late as `hold_after` does, every worker
    /// sends that tick's extension pushes a tick later; never two ticks running, so none waits longer.
    ext_defer: Option<u64>,
    /// The last tick whose extension pushes waited, set by worker 0 in phase 2.
    ext_late: AtomicU32,
    /// SML_CLOCK=<ms>: when the tick clock is more than this far behind wall time, it resumes at the wall-clock
    /// tick (`clock_off`); unset, late ticks run back to back until the clock catches up.
    clock_behind: Option<u64>,
    /// The tick the workers last agreed an offset for (high 32 bits) and that offset (low 32): wire tick = tick + offset.
    clock: AtomicU64,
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
    pub fn new(socks: Vec<UdpSocket>) -> Self {
        let batches = socks.iter().map(|_| SendBatch::new()).collect();
        Net { socks, batches, by_addr: HashMap::new(), rng: SplitMix64(entropy()) }
    }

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
            for _ in 0..RECV_BATCHES {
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
            if sess[i].st == St::Refused || sess[i].st == St::Open && tick.wrapping_sub(sess[i].last_rx) > TIMEOUT_TICKS {
                self.close(sess, i, true);
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn on_dgram(&mut self, sess: &mut Vec<Session>, k: usize, addr: SocketAddr, d: &[u8], tick: u32, epoch: u64, cookies: &Cookies) {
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
                if s.last_rx != tick {
                    (s.rx_n, s.rx_frames) = (0, 0);
                }
                s.rx_n += 1;
                s.last_rx = tick;
                if s.rx_n > IN_MAX {
                    self.close(sess, i, true);
                    return;
                }
                s.out.on_ack(data.ack);
                let mut bad = false;
                for (seq, body) in data.rel {
                    s.inp.accept(seq, body, |b| {
                        bad = bad
                            || wire::parse_frames(b, |m| {
                                s.rx_frames += 1;
                                if s.rx_frames > IN_MAX {
                                    return; // dropped below: buffer no more of a flood than one tick allows
                                }
                                match m {
                                    ClientMsg::Hello(name) => s.inbox.push(Msg::Hello(name.to_vec())),
                                    ClientMsg::Move { seq, dx, dy } => s.inbox.push(Msg::Move(seq, dx, dy)),
                                    ClientMsg::Use { seq } => s.inbox.push(Msg::Use(seq)),
                                    ClientMsg::Layer { layer, .. } => s.inbox.push(Msg::Layer(layer)),
                                    ClientMsg::Aim { dx, dy } => s.inbox.push(Msg::Aim(dx, dy)),
                                    ClientMsg::TeamPick(team) => s.inbox.push(Msg::TeamPick(team)),
                                    ClientMsg::Crown => s.inbox.push(Msg::Crown),
                                    ClientMsg::Resume(t) => s.inbox.push(Msg::Resume(t)),
                                    ClientMsg::Ping(kind) => s.inbox.push(Msg::Ping(kind)),
                                    ClientMsg::IgnoredExt => {}
                                }
                            })
                            .is_err();
                    });
                }
                // a malformed core frame or a flood drops the client; close clears the inbox before phase 2
                if bad || s.rx_frames > IN_MAX {
                    self.close(sess, i, true);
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

/// Worker `w`, with clones of every worker's sockets by worker index (`socks[w]` its own).
fn worker(w: usize, sh: &Shared, socks: Vec<Vec<UdpSocket>>) {
    // worker 0's hyperthread sibling would slow apply by flushing beside it
    let may_hold = sh.hold && w != 0 && !net::pin_current(w);
    sh.stats.register_worker(w);
    // SAFETY: prctl with an integer argument has no memory effects; failure only means coarser sleeps.
    unsafe { libc::prctl(libc::PR_SET_TIMERSLACK, 1 as libc::c_ulong) };
    let mut nets: Vec<Net> = socks.into_iter().map(Net::new).collect();
    let mut rb = RecvBatch::new(RECV_BATCH);
    let mut send = tick::SendScratch::default();
    let mut hold = Hold::default();
    // this worker's send phase (ns), a running average counting held flush time, for `hold_after`
    let mut send_est = 0;
    let mut tick = sh.start_tick;
    loop {
        let off = sh.clock_behind.map_or(0, |b| agree_off(&sh.clock, tick, |o| clock_off(tick, o, sh.start_tick, sh.t0, tick::now_ns(), b)));
        let deadline = sh.t0 + tick.wrapping_add(off).wrapping_sub(sh.start_tick) as u64 * tick::TICK_NS;
        tick::sleep_until(deadline);
        let t = tick::now_ns();
        let late = t.saturating_sub(deadline);
        sh.tables[w].wait_done();
        let wait = tick::now_ns() - t;
        {
            // SAFETY: phase 1: worker w alone touches its own session table; `wait_done` saw every chunk
            // another worker claimed in the last send phase finish.
            let sess = unsafe { sh.sessions[w].get_mut() };
            let epoch = ((tick - sh.start_tick) / EPOCH_TICKS) as u64;
            nets[w].ingest(sess, &mut rb, tick, epoch, &sh.cookies);
            if sh.spatial {
                // SAFETY: phase 1 reads the game (last tick's positions); only phase 2 writes it.
                unsafe { sh.tables[w].respace(sess, &sh.game.get().players, tick as usize % sh.tables.len() == w) };
            }
        }
        tick::lap(&sh.stats, 0, t);
        sh.after_ingest.wait();
        if hold.held > 0 {
            // tick - 1's held messages, all before any worker passes `after_apply` to send this tick's
            nets.iter_mut().for_each(|n| tick::flush_held(n, &sh.stats));
            hold.held = 0;
        }
        if w == 0 {
            let t = tick::now_ns();
            // SAFETY: phase 2: worker 0 alone; every other worker waits at `after_apply`, and none
            // touches the game or any session table until then.
            let (g, mut all) = unsafe { (sh.game.get_mut(), sh.sessions.iter().map(|s| s.get_mut()).collect::<Vec<_>>()) };
            g.off = off;
            tick::apply(g, &mut all, tick, &sh.stats);
            for (t, s) in sh.tables.iter().zip(all) {
                t.open(s);
            }
            sh.stats.players.store(g.live, std::sync::atomic::Ordering::Relaxed);
            sh.stats.ext_bytes.fetch_add(std::mem::take(&mut g.ext_bytes), std::sync::atomic::Ordering::Relaxed);
            let a = tick::lap(&sh.stats, 1, t) - t;
            sh.apply_ns.store((sh.apply_ns.load(Relaxed) * 7 + a) / 8, Relaxed);
            if let Some(m) = sh.ext_defer {
                if sh.ext_late.load(Relaxed) != tick.wrapping_sub(1) && hold_after(tick::now_ns(), send_est, deadline, m) == 0 {
                    sh.ext_late.store(tick, Relaxed);
                }
            }
        }
        sh.after_apply.wait();
        let t = tick::now_ns();
        if sh.ext_defer.is_some() {
            let d = sh.ext_late.load(Relaxed);
            (send.defer_ext, send.deferred_ext) = (d == tick, d == tick.wrapping_sub(1));
        }
        if may_hold {
            let a = sh.apply_ns.load(Relaxed);
            (hold.after, hold.budget) = match sh.hold2 {
                Some(m) => (hold_after(t, send_est, deadline, m), a),
                None => (deadline + tick::TICK_NS, a * 4 / 5),
            };
        }
        // SAFETY: phase 3: the game is read-only for every worker, worker 0 opened every table in phase 2,
        // and no worker touches its own table again before `wait_done`.
        let sp = unsafe { send_phase(w, &sh.tables, &mut nets, sh.game.get(), tick, &mut send, &sh.stats, &mut hold) };
        let d = tick::now_ns() - t;
        sh.stats.send_phase(w, tick, d, late, wait, &sp);
        // held flush counts, or a held tick would look fast and the next one would stop holding
        send_est = (send_est * 7 + d + hold.held) / 8;
        tick += 1;
    }
}

pub(crate) fn run(cfg: Config) -> io::Result<()> {
    if cfg.workers == 0 {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "workers must be at least 1"));
    }
    let socks = net::bind_ports(cfg.bind, cfg.port, PORTS)?;
    let sh = Shared {
        game: Phased::new(Game::new(Players::new(cfg.workers), cfg.seed, entropy(), cfg.map)),
        sessions: (0..cfg.workers).map(|_| Phased::new(Vec::new())).collect(),
        tables: (0..cfg.workers).map(|_| Table::new()).collect(),
        after_ingest: Barrier::new(cfg.workers),
        after_apply: Barrier::new(cfg.workers),
        apply_ns: AtomicU64::new(0),
        hold: std::env::var_os("SML_NO_HOLD").is_none(),
        hold2: std::env::var("SML_HOLD2").ok().map(|m| m.parse::<u64>().unwrap_or(0) * 1_000_000),
        spatial: std::env::var_os("SML_SPATIAL").is_some(),
        ext_defer: std::env::var("SML_EXTDEFER").ok().map(|m| m.parse::<u64>().unwrap_or(0) * 1_000_000),
        // not a tick and not the one before the first: no push waits before worker 0 says so
        ext_late: AtomicU32::new(cfg.start_tick.wrapping_sub(2)),
        // a value that is not a whole number of ms leaves it off
        clock_behind: std::env::var("SML_CLOCK").ok().and_then(|m| m.parse::<u64>().ok()).map(|ms| ms * 1_000_000),
        clock: AtomicU64::new((cfg.start_tick.wrapping_sub(1) as u64) << 32),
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
    // each worker gets every worker's sockets, to send a chunk it takes from another worker on its owner's
    let clones = (0..cfg.workers).map(|_| owned.iter().map(|o| o.iter().map(UdpSocket::try_clone).collect()).collect()).collect::<io::Result<Vec<Vec<Vec<_>>>>>()?;
    let sh = &sh;
    std::thread::scope(|sc| {
        sc.spawn(|| sh.stats.print_forever());
        for (w, socks) in clones.into_iter().enumerate() {
            sc.spawn(move || worker(w, sh, socks));
        }
    });
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::cell::Cell;
    use tide::udp::{put_data_header, put_rel, set_nrel};

    thread_local! {
        /// Makes this thread's `send_phase` a slow owner (see the hook there).
        pub(crate) static SLOW: Cell<bool> = const { Cell::new(false) };
    }

    /// A worker with one socket, and one open session (id 0, opened on tick 0) from `peer`.
    fn worker() -> (Net, Vec<Session>, UdpSocket) {
        let peer = UdpSocket::bind("127.0.0.1:0").unwrap();
        peer.set_read_timeout(Some(std::time::Duration::from_secs(2))).unwrap();
        let sess = vec![Session::new(St::Open, 0, peer.local_addr().unwrap(), 0, 0, 0)];
        (Net::new(vec![UdpSocket::bind("127.0.0.1:0").unwrap()]), sess, peer)
    }

    /// A DATA datagram from session 0 carrying reliable message `seq` with `body`, or nothing if `seq` is 0.
    fn data(seq: u32, body: &[u8]) -> Vec<u8> {
        let mut d = Vec::new();
        let at = put_data_header(&mut d, 0, 0, 0, seq + 1, 0, 1);
        if seq > 0 {
            put_rel(&mut d, seq, body);
            set_nrel(&mut d, at, 1);
        }
        d
    }

    fn assert_bye(peer: &UdpSocket) {
        let mut b = [0u8; 64];
        let n = peer.recv(&mut b).unwrap();
        assert_eq!(&b[..n], &[K_BYE, 0, 0, 0, 0]);
    }

    #[test]
    fn hold_after_predicts_a_late_tick() {
        let (dl, ms) = (1_000 * tick::TICK_NS, 1_000_000);
        let next = dl + tick::TICK_NS;
        assert_eq!(hold_after(dl + 5 * ms, 40 * ms, dl, 0), next, "ends 5 ms early: today's rule");
        assert_eq!(hold_after(dl + 5 * ms, 45 * ms, dl, 0), next, "ends on the deadline");
        assert_eq!(hold_after(dl + 5 * ms, 46 * ms, dl, 0), 0, "ends 1 ms late");
        assert_eq!(hold_after(dl + 5 * ms, 43 * ms, dl, 3 * ms), 0, "within the margin");
        assert_eq!(hold_after(dl, 0, dl, 0), next, "no estimate yet");
    }

    #[test]
    fn clock_off_resumes_at_wall_time() {
        let (start, t0, ms, n) = (0, 5 * tick::TICK_NS, 1_000_000, tick::TICK_NS);
        let dl = |w: u32| t0 + w as u64 * n; // wire tick w's deadline
        let b = 50 * ms;
        assert_eq!(clock_off(1000, 0, start, t0, dl(1000), b), 0, "on time");
        assert_eq!(clock_off(1000, 0, start, t0, dl(1000) + b, b), 0, "exactly behind");
        let now = dl(1000) + b + 1;
        let w = 1000 + clock_off(1000, 0, start, t0, now, b);
        assert_eq!(w, start + ((now - t0) / n) as u32);
        assert!(dl(w) <= now && dl(w) > now - b, "resumed tick's deadline is 0-50 ms past");
        assert_eq!(1195 + clock_off(1195, 0, start, t0, dl(1250), b), 1200, "stops at the period boundary");
        assert_eq!(clock_off(1200, 0, start, t0, dl(1250), b), 0, "the boundary tick runs");
        assert_eq!(clock_off(1801, 0, start, t0, dl(1801 + 400), b), RESUME_MAX, "at most RESUME_MAX");
        assert_eq!(clock_off(0, 0, start, t0, dl(0) + b + 1, b), 0, "tick 0 is on the boundary: it runs");
        assert_eq!(clock_off(1, 0, start, t0, dl(30), b), 29, "just past tick 0");
        assert_eq!(clock_off(990, 10, start, t0, dl(1030), b), 10 + 30, "adds to the last offset");
        assert_eq!(clock_off(1000, 0, start, t0, dl(1000) + 1, 0), 0, "1 ns late: still the next tick");
        assert_eq!(clock_off(1000, 3, 7, t0, t0 + 1030 * n, b), 1037 - 1000, "non-zero start tick");
    }

    #[test]
    fn agree_off_one_answer_per_tick() {
        let c = AtomicU64::new(9u64.wrapping_sub(1) << 32);
        assert_eq!(agree_off(&c, 9, |o| o + 5), 5);
        assert_eq!(agree_off(&c, 9, |_| 9), 5, "the first answer stands");
        assert_eq!(agree_off(&c, 10, |o| o), 5, "the next tick sees the last offset");
    }

    #[test]
    fn datagram_flood_gets_bye() {
        let (mut net, mut sess, peer) = worker();
        let (addr, ack, c) = (peer.local_addr().unwrap(), data(0, &[]), Cookies::new());
        for tick in [0, 1] {
            for _ in 0..IN_MAX {
                net.on_dgram(&mut sess, 0, addr, &ack, tick, 0, &c);
            }
        }
        assert!(sess[0].st == St::Open, "256 a tick is allowed, on the join tick too");
        net.on_dgram(&mut sess, 0, addr, &ack, 1, 0, &c);
        assert!(sess[0].st == St::Closing);
        assert_bye(&peer);
    }

    #[test]
    fn message_flood_gets_bye_before_phase_2() {
        let (mut net, mut sess, peer) = worker();
        let (addr, c) = (peer.local_addr().unwrap(), Cookies::new());
        let crowns = |n: u32| [1u8, 0, 0xB4].repeat(n as usize);
        net.on_dgram(&mut sess, 0, addr, &data(1, &crowns(IN_MAX)), 1, 0, &c);
        assert!(sess[0].st == St::Open && sess[0].inbox.len() == IN_MAX as usize);
        sess[0].inbox.clear(); // phase 2
        net.on_dgram(&mut sess, 0, addr, &data(2, &crowns(IN_MAX / 2)), 2, 0, &c);
        net.on_dgram(&mut sess, 0, addr, &data(3, &crowns(IN_MAX / 2 + 1)), 2, 0, &c);
        assert!(sess[0].st == St::Closing && sess[0].inbox.is_empty(), "257 in one tick, across two datagrams");
        assert_bye(&peer);
    }

    #[test]
    fn ignored_extension_frames_count_toward_the_flood_limit() {
        let (mut net, mut sess, peer) = worker();
        let (addr, c) = (peer.local_addr().unwrap(), Cookies::new());
        let unknown = |n: u32| [1u8, 0, 0xA9].repeat(n as usize);
        for tick in 1..=3 {
            net.on_dgram(&mut sess, 0, addr, &data(tick, &unknown(IN_MAX)), tick, 0, &c);
        }
        assert!(sess[0].st == St::Open && sess[0].inbox.is_empty(), "256 a tick is allowed, every tick");
        for seq in 4..7 {
            net.on_dgram(&mut sess, 0, addr, &data(seq, &unknown(IN_MAX / 3 + 1)), 4, 0, &c);
        }
        assert!(sess[0].st == St::Closing, "258 in one tick, across three datagrams");
        assert_bye(&peer);
    }

    #[test]
    fn a_flood_released_from_held_messages_buffers_no_more_than_a_tick_allows() {
        let (mut net, mut sess, peer) = worker();
        let (addr, c) = (peer.local_addr().unwrap(), Cookies::new());
        let crowns = [1u8, 0, 0xB4].repeat(400);
        for seq in 2..=65 {
            net.on_dgram(&mut sess, 0, addr, &data(seq, &crowns), 1, 0, &c); // held: 1 is missing
        }
        assert!(sess[0].st == St::Open && sess[0].inbox.is_empty());
        net.on_dgram(&mut sess, 0, addr, &data(1, &[]), 1, 0, &c); // releases 64 x 400 frames
        assert!(sess[0].st == St::Closing);
        assert!(sess[0].inbox.capacity() <= IN_MAX as usize, "inbox grew to {}", sess[0].inbox.capacity());
        assert_bye(&peer);
    }

    /// A session whose HELLO phase 2 refused gets BYE from the next ingest and leaves the address map, so a
    /// later CONNECT from its address can't close whoever reuses the entry.
    #[test]
    fn ingest_says_bye_to_a_refused_session() {
        let (mut net, mut sess, peer) = worker();
        net.by_addr.insert((0, peer.local_addr().unwrap()), 0);
        sess[0].st = St::Refused;
        net.ingest(&mut sess, &mut RecvBatch::new(RECV_BATCH), 1, 0, &Cookies::new());
        assert!(sess[0].st == St::Closing && net.by_addr.is_empty());
        assert_bye(&peer);
    }

    #[test]
    fn ingest_leaves_a_flood_for_the_next_tick() {
        let (mut net, mut sess, peer) = worker();
        let (to, ack, cap) = (net.socks[0].local_addr().unwrap(), data(0, &[]), RECV_BATCHES * RECV_BATCH);
        for _ in 0..cap + 10 {
            peer.send_to(&ack, to).unwrap();
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
        let mut rb = RecvBatch::new(RECV_BATCH);
        let mut read = Vec::new();
        for tick in 1..=3 {
            net.ingest(&mut sess, &mut rb, tick, 0, &Cookies::new());
            read.push(if sess[0].last_rx == tick { sess[0].rx_n } else { 0 });
        }
        assert_eq!(read, [cap as u32, 10, 0]);
    }
}
