//! UDP transport (see `tide::udp` for the wire format).
//!
//! One IO thread per port. Each owns its socket's receive side: handshakes,
//! acks, client messages, timeouts. A client always talks to one port, so its
//! session lives on one thread and replies leave from the same port.
//!
//! Sending happens in the fan-out: the worker that built a client's update
//! also packs it into datagrams (reliable messages first, then the STATE
//! snapshot) and queues them in a per-worker batch that goes out with one
//! `sendmmsg` per 64 datagrams. Reliable messages are kept until the client
//! acks them and resent every `RESEND_TICKS` until then.

use crate::net::{next_conn_id, IoHandle, NetEv, NetStats, Peer, MAX_BACKLOG, MAX_BYTES_PER_TICK, MAX_MSGS_PER_TICK};
use mio::net::UdpSocket as MioUdp;
use mio::{Events, Interest, Poll, Token, Waker};
use std::cell::RefCell;
use std::collections::hash_map::RandomState;
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::hash::{BuildHasher, Hash, Hasher};
use std::io::ErrorKind;
use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tide::proto::{for_each_frame, parse_client, CMsg};
use tide::udp::*;

#[path = "tx2.rs"]
pub mod tx2;
#[path = "tx3.rs"]
pub mod tx3;

/// Resend an unacked reliable message after this many ticks (clients ack
/// every 100 ms, so this only fires for real losses).
const RESEND_TICKS: u32 = 5;
/// Drop a client we haven't heard from in this long.
const IDLE_TIMEOUT: Duration = Duration::from_secs(5);
const NEVER: u32 = u32::MAX;
const SOCK_BUF: usize = 64 << 20;

/// `--send after` / `--release-ms`: workers only queue their clients'
/// datagrams during the fan-out; everything goes out in one send phase
/// ([`flush_workers`]), each worker's queue in session order.
static DEFER: AtomicBool = AtomicBool::new(false);
/// `--recverr`: IP_RECVERR on the sockets, so a send the kernel can't queue
/// (ENOBUFS) fails visibly instead of vanishing, and ICMP errors are queued
/// (the IO threads drain them).
static RECVERR: AtomicBool = AtomicBool::new(false);

pub fn set_options(defer: bool, recverr: bool) {
    DEFER.store(defer, Ordering::Relaxed);
    RECVERR.store(recverr, Ordering::Relaxed);
}

pub fn deferred() -> bool {
    DEFER.load(Ordering::Relaxed)
}

/// Buffers a worker keeps for reuse. Deferred sending holds every client's
/// tick at once (about N / workers per worker).
const POOL_MAX: usize = 2048;

enum Body {
    Own(Vec<u8>),
    Shared(Arc<Vec<u8>>),
    /// `--tx-lean`: `len` bytes at absolute offset `at` of the session's arena
    Ring { at: u64, len: u32 },
}

impl Body {
    #[inline]
    fn len(&self) -> usize {
        match self {
            Body::Own(v) => v.len(),
            Body::Shared(a) => a.len(),
            Body::Ring { len, .. } => *len as usize,
        }
    }
    #[inline]
    fn bytes<'a>(&'a self, arena: &'a Arena) -> &'a [u8] {
        match self {
            Body::Own(v) => v,
            Body::Shared(a) => a,
            Body::Ring { at, len } => {
                let o = (*at - arena.base) as usize;
                &arena.buf[o..o + *len as usize]
            }
        }
    }
}

/// `--tx-lean`: a session's reliable message bodies, appended in seq order
/// (no allocation per message). `base` is the absolute offset of `buf[0]`,
/// `head` that of the oldest byte still unacked.
#[derive(Default)]
struct Arena {
    buf: Vec<u8>,
    base: u64,
    head: u64,
}

impl Arena {
    #[inline]
    fn push(&mut self, b: &[u8]) -> Body {
        let at = self.base + self.buf.len() as u64;
        self.buf.extend_from_slice(b);
        Body::Ring { at, len: b.len() as u32 }
    }
    /// Drop acked bytes: free when all are acked, compact when most are.
    fn trim(&mut self) {
        let dead = (self.head - self.base) as usize;
        if dead == 0 {
            return;
        }
        if dead == self.buf.len() {
            self.buf.clear();
            self.base = self.head;
        } else if dead >= 4096 && dead * 2 >= self.buf.len() {
            self.buf.drain(..dead);
            self.base = self.head;
        }
    }
}

struct RelOut {
    seq: u32,
    body: Body,
    sent_tick: u32,
}

/// Reliable messages waiting for the client's ack. Only fan-out workers touch it.
#[derive(Default)]
pub struct SessState {
    out: VecDeque<RelOut>,
    next_seq: u32,
    out_bytes: usize,
    arena: Arena,
}

impl SessState {
    /// Forget the messages the client acked (all below `ack`).
    fn pop_acked(&mut self, ack: u32) {
        let mut ring = false;
        while self.out.front().is_some_and(|m| m.seq < ack) {
            let m = self.out.pop_front().unwrap();
            self.out_bytes -= m.body.len();
            if let Body::Ring { at, len } = m.body {
                self.arena.head = at + len as u64;
                ring = true;
            }
        }
        if ring {
            self.arena.trim();
        }
    }
}

pub struct Session {
    pub id: u32,
    pub addr: SocketAddr,
    pub sock: usize,
    pub kill: AtomicBool,
    /// set by the receive thread: the client's highest ack, and the next
    /// reliable seq we expect from it (our ack in every header)
    peer_ack: AtomicU32,
    recv_next: AtomicU32,
    st: Mutex<SessState>,
}

/// The server's sockets, one per port. Fan-out workers send on them too.
static SOCKETS: OnceLock<Vec<UdpSocket>> = OnceLock::new();

fn now_ns() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0)
}

fn sockets() -> &'static [UdpSocket] {
    SOCKETS.get().map(|v| v.as_slice()).unwrap_or(&[])
}

/// Sender threads (when `--senders N` > 0): fan-out workers hand packed
/// batches to these instead of calling sendmmsg themselves, so the kernel's
/// send work happens off the tick's critical path. One channel per thread;
/// a socket always uses the same thread, so a client's datagrams stay in order.
/// Each queue holds at most `--send-queue` batches: a worker that gets ahead
/// of its sender waits, so the send lag stays bounded under overload.
static SENDERS: OnceLock<Vec<std::sync::mpsc::SyncSender<(u64, Vec<Out>)>>> = OnceLock::new();
/// Start of the tick being built (ns since the epoch), stamped on each batch.
static TICK_START_NS: AtomicU64 = AtomicU64::new(0);
/// Largest (batch sent − its tick's start) since the last report, ns.
static SEND_LAG_MAX: AtomicU64 = AtomicU64::new(0);

pub fn set_tick_start(ns: u64) {
    TICK_START_NS.store(ns, Ordering::Relaxed);
}

/// Largest send lag since the last call, ms (0 without sender threads).
pub fn take_send_lag_ms() -> f64 {
    SEND_LAG_MAX.swap(0, Ordering::Relaxed) as f64 / 1e6
}
/// Buffers coming back from sender threads, for the fan-out workers to reuse.
static RETURNED: Mutex<Vec<Vec<u8>>> = Mutex::new(Vec::new());

/// `rx` receive threads; thread r owns ports r, r + rx, r + 2·rx, …
pub fn start(bind: &str, ports: std::ops::Range<u16>, senders: usize, send_queue: usize, rx: usize, stats: Arc<NetStats>) -> std::io::Result<Vec<Arc<IoHandle>>> {
    if senders > 0 {
        let mut txs = Vec::new();
        for i in 0..senders {
            let (tx, rx) = std::sync::mpsc::sync_channel::<(u64, Vec<Out>)>(send_queue.max(1));
            txs.push(tx);
            let st = stats.clone();
            std::thread::Builder::new().name(format!("udp-send-{i}")).spawn(move || {
                for (t0, mut q) in rx {
                    let sock = q[0].sock;
                    let (dropped, bytes) = send_batch(&sockets()[sock], &q);
                    SEND_LAG_MAX.fetch_max(now_ns().saturating_sub(t0), Ordering::Relaxed);
                    st.bytes_out.fetch_add(bytes as u64, Ordering::Relaxed);
                    if dropped > 0 {
                        st.tx_drops.fetch_add(dropped as u64, Ordering::Relaxed);
                    }
                    let mut r = RETURNED.lock().unwrap();
                    if r.len() < 1 << 16 {
                        for o in q.drain(..) {
                            if o.buf.capacity() > 0 {
                                r.push(o.buf);
                            }
                            if o.buf2.capacity() > 0 {
                                r.push(o.buf2);
                            }
                        }
                    }
                }
            })?;
        }
        let _ = SENDERS.set(txs);
    }
    let mut socks = Vec::new();
    for port in ports {
        let s = UdpSocket::bind(format!("{bind}:{port}"))?;
        s.set_nonblocking(true)?;
        set_buffers(&s);
        socks.push(s);
    }
    let clones: Vec<UdpSocket> = socks.iter().map(|s| s.try_clone()).collect::<Result<_, _>>()?;
    SOCKETS.set(socks).map_err(|_| std::io::Error::other("udp already started"))?;
    let secret = RandomState::new();
    let n = clones.len();
    let rx = rx.clamp(1, n.max(1));
    let mut groups: Vec<(Poll, Arc<Waker>, Vec<IoThread>)> = Vec::new();
    for _ in 0..rx {
        let poll = Poll::new()?;
        let waker = Arc::new(Waker::new(poll.registry(), Token(usize::MAX))?);
        groups.push((poll, waker, Vec::new()));
    }
    let mut handles = Vec::new();
    for (i, s) in clones.into_iter().enumerate() {
        let (poll, waker, ios) = &mut groups[i % rx];
        let mut sock = MioUdp::from_std(s);
        poll.registry().register(&mut sock, Token(i), Interest::READABLE)?;
        let h = Arc::new(IoHandle::new(waker.clone()));
        handles.push(h.clone());
        ios.push(IoThread::new(i, sock, h, stats.clone(), secret.clone()));
    }
    for (r, (poll, _, ios)) in groups.into_iter().enumerate() {
        std::thread::Builder::new().name(format!("udp-rx-{r}")).spawn(move || run_group(ios, poll))?;
    }
    Ok(handles)
}

fn set_buffers(s: &UdpSocket) {
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        let v = SOCK_BUF as libc::c_int;
        let sz = std::mem::size_of::<libc::c_int>() as libc::socklen_t;
        unsafe {
            libc::setsockopt(s.as_raw_fd(), libc::SOL_SOCKET, libc::SO_SNDBUF, &v as *const _ as *const _, sz);
            libc::setsockopt(s.as_raw_fd(), libc::SOL_SOCKET, libc::SO_RCVBUF, &v as *const _ as *const _, sz);
            // Don't-fragment: our datagrams are small enough, and the kernel then
            // skips the hashed IP-id generation it does for every datagram
            #[cfg(target_os = "linux")]
            {
                let df: libc::c_int = libc::IP_PMTUDISC_DO;
                libc::setsockopt(s.as_raw_fd(), libc::IPPROTO_IP, libc::IP_MTU_DISCOVER, &df as *const _ as *const _, sz);
                if RECVERR.load(Ordering::Relaxed) {
                    let on: libc::c_int = 1;
                    libc::setsockopt(s.as_raw_fd(), libc::IPPROTO_IP, libc::IP_RECVERR, &on as *const _ as *const _, sz);
                }
            }
        }
    }
}

// ------------------------------------------------------------ receive side

fn run_group(mut ios: Vec<IoThread>, mut poll: Poll) {
    let mut events = Events::with_capacity(256);
    let mut buf = vec![0u8; 65536];
    let mut batch = RxBatch::new(RX_BATCH.load(Ordering::Relaxed));
    let mut last_sweep = Instant::now();
    loop {
        let _ = poll.poll(&mut events, Some(Duration::from_millis(20)));
        let now = Instant::now();
        // dead and idle sessions (5 s timeout): a sweep touches every session, so not often
        let sweep = now - last_sweep >= Duration::from_millis(500);
        if sweep {
            last_sweep = now;
        }
        for io in ios.iter_mut() {
            io.step(&mut buf, &mut batch, now, sweep);
        }
        let pace = RX_PACE_MS.load(Ordering::Relaxed);
        if pace > 0 {
            std::thread::sleep(Duration::from_millis(pace));
        }
    }
}

struct Local {
    s: Arc<Session>,
    conn: u32,
    nonce: u64,
    last_rx: Instant,
    /// rate-limit window: counts belong to tick generation `gen`
    gen: u32,
    msgs: u32,
    bytes: usize,
    recv_next: u32,
    ooo: BTreeMap<u32, Vec<u8>>,
}

struct IoThread {
    idx: usize,
    sock: MioUdp,
    h: Arc<IoHandle>,
    stats: Arc<NetStats>,
    secret: RandomState,
    sessions: HashMap<SocketAddr, Local>,
    inbox: Vec<NetEv>,
    t0: Instant,
    gen: u32,
}

impl IoThread {
    fn new(idx: usize, sock: MioUdp, h: Arc<IoHandle>, stats: Arc<NetStats>, secret: RandomState) -> Self {
        IoThread { idx, sock, h, stats, secret, sessions: HashMap::new(), inbox: Vec::new(), t0: Instant::now(), gen: 0 }
    }

    fn cookie(&self, addr: SocketAddr, nonce: u64, epoch: u64) -> u64 {
        let mut h = self.secret.build_hasher();
        (addr, nonce, epoch).hash(&mut h);
        h.finish()
    }

    fn epoch(&self) -> u64 {
        self.t0.elapsed().as_secs() / 10
    }

    fn reply(&self, addr: SocketAddr, d: &[u8]) {
        let _ = self.sock.send_to(d, addr);
    }

    /// Drain the socket, then (every 50 ms) drop dead sessions; publish what arrived.
    fn step(&mut self, buf: &mut [u8], batch: &mut Option<RxBatch>, now: Instant, sweep: bool) {
        if self.h.take_flush() {
            // a new tick: new rate-limit window (sessions reset lazily)
            self.gen = self.gen.wrapping_add(1);
        }
        let mut errs = 0u32;
        while !self.drain_batched(batch, now) {
            match self.sock.recv_from(buf) {
                Ok((n, addr)) => {
                    self.stats.bytes_in.fetch_add(n as u64, Ordering::Relaxed);
                    self.on_datagram(&buf[..n], addr, now);
                }
                Err(e) if e.kind() == ErrorKind::WouldBlock => break,
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                // a one-off error (e.g. a reported ICMP unreachable) is consumed by the
                // failed recv; keep reading (edge-triggered), but don't spin on a stuck socket
                Err(_) => {
                    errs += 1;
                    if errs > 64 {
                        break;
                    }
                }
            }
        }
        if sweep {
            if RECVERR.load(Ordering::Relaxed) {
                drain_errors(&self.sock);
            }
            let dead: Vec<SocketAddr> = self
                .sessions
                .iter()
                .filter(|(_, l)| l.s.kill.load(Ordering::Relaxed) || now - l.last_rx > IDLE_TIMEOUT)
                .map(|(a, _)| *a)
                .collect();
            for a in dead {
                self.close(a, true);
            }
        }
        if !self.inbox.is_empty() {
            self.h.inbox.lock().unwrap().append(&mut self.inbox);
        }
    }

    /// Drain the socket with recvmmsg (`--rx-batch`). False when not enabled.
    #[cfg(target_os = "linux")]
    fn drain_batched(&mut self, batch: &mut Option<RxBatch>, now: Instant) -> bool {
        use std::os::fd::AsRawFd;
        let Some(b) = batch.as_mut() else { return false };
        let (fd, n) = (self.sock.as_raw_fd(), b.hdr.len());
        let mut errs = 0;
        loop {
            for h in b.hdr.iter_mut() {
                h.msg_hdr.msg_namelen = std::mem::size_of::<libc::sockaddr_storage>() as libc::socklen_t;
                h.msg_hdr.msg_flags = 0;
            }
            let r = unsafe { libc::recvmmsg(fd, b.hdr.as_mut_ptr(), n as libc::c_uint, libc::MSG_DONTWAIT, std::ptr::null_mut()) };
            if r < 0 {
                match std::io::Error::last_os_error().kind() {
                    ErrorKind::WouldBlock => break,
                    ErrorKind::Interrupted => continue,
                    _ => {
                        errs += 1;
                        if errs > 64 {
                            break;
                        }
                        continue;
                    }
                }
            }
            let r = r as usize;
            let mut bytes = 0;
            for i in 0..r {
                let h = &b.hdr[i];
                let Some(addr) = sockaddr(&b.names[i]) else { continue };
                if h.msg_hdr.msg_flags & libc::MSG_TRUNC != 0 {
                    continue;
                }
                let len = h.msg_len as usize;
                bytes += len;
                self.on_datagram(&b.buf[i * RX_SLOT..i * RX_SLOT + len], addr, now);
            }
            self.stats.bytes_in.fetch_add(bytes as u64, Ordering::Relaxed);
            if r < n {
                break;
            }
        }
        true
    }

    #[cfg(not(target_os = "linux"))]
    fn drain_batched(&mut self, _: &mut Option<RxBatch>, _: Instant) -> bool {
        false
    }

    fn close(&mut self, addr: SocketAddr, say_bye: bool) {
        if let Some(l) = self.sessions.remove(&addr) {
            if say_bye {
                let mut d = vec![K_BYE];
                d.extend_from_slice(&l.s.id.to_le_bytes());
                self.reply(addr, &d);
            }
            l.s.kill.store(true, Ordering::Relaxed);
            self.inbox.push(NetEv::Close { conn: l.conn });
            self.stats.closed.fetch_add(1, Ordering::Relaxed);
        }
    }

    fn on_datagram(&mut self, d: &[u8], addr: SocketAddr, now: Instant) {
        if d.is_empty() {
            return;
        }
        let u64at = |i: usize| u64::from_le_bytes(d[i..i + 8].try_into().unwrap());
        match d[0] {
            K_HELLO if d.len() >= HELLO_MIN => {
                let nonce = u64at(1);
                let mut r = vec![K_CHALLENGE];
                r.extend_from_slice(&nonce.to_le_bytes());
                r.extend_from_slice(&self.cookie(addr, nonce, self.epoch()).to_le_bytes());
                self.reply(addr, &r);
            }
            K_CONNECT if d.len() >= 17 => {
                let (nonce, cookie) = (u64at(1), u64at(9));
                let e = self.epoch();
                if cookie != self.cookie(addr, nonce, e) && cookie != self.cookie(addr, nonce, e.wrapping_sub(1)) {
                    return;
                }
                if let Some(l) = self.sessions.get(&addr) {
                    if l.nonce == nonce {
                        // our ACCEPT was lost: say it again
                        let mut r = vec![K_ACCEPT];
                        r.extend_from_slice(&nonce.to_le_bytes());
                        r.extend_from_slice(&l.s.id.to_le_bytes());
                        self.reply(addr, &r);
                        return;
                    }
                    self.close(addr, false); // a new connection from the same address
                }
                let conn = next_conn_id();
                let id = (self.cookie(addr, nonce, u64::MAX) as u32) | 1;
                let s = Arc::new(Session {
                    id,
                    addr,
                    sock: self.idx,
                    kill: AtomicBool::new(false),
                    peer_ack: AtomicU32::new(0),
                    recv_next: AtomicU32::new(1),
                    st: Mutex::new(SessState { next_seq: 1, ..Default::default() }),
                });
                let l = Local { s: s.clone(), conn, nonce, last_rx: now, gen: self.gen, msgs: 0, bytes: 0, recv_next: 1, ooo: BTreeMap::new() };
                self.sessions.insert(addr, l);
                self.stats.accepted.fetch_add(1, Ordering::Relaxed);
                self.inbox.push(NetEv::Open { conn, shared: Peer::Udp(s) });
                let mut r = vec![K_ACCEPT];
                r.extend_from_slice(&nonce.to_le_bytes());
                r.extend_from_slice(&id.to_le_bytes());
                self.reply(addr, &r);
            }
            K_DATA => {
                let Some(data) = parse_data(d) else { return };
                let Some(l) = self.sessions.get_mut(&addr) else { return };
                if data.session != l.s.id {
                    return;
                }
                l.last_rx = now;
                if l.gen != self.gen {
                    (l.gen, l.msgs, l.bytes) = (self.gen, 0, 0);
                }
                l.bytes += d.len();
                let conn = l.conn;
                let mut ok = l.bytes <= MAX_BYTES_PER_TICK;
                let mut count = 0u32;
                // only this thread writes peer_ack: no read-modify-write needed
                if data.ack > l.s.peer_ack.load(Ordering::Relaxed) {
                    l.s.peer_ack.store(data.ack, Ordering::Relaxed);
                    l.s.st.lock().unwrap().pop_acked(data.ack);
                }
                let before = l.recv_next;
                for (seq, body) in data.rel {
                    if seq < l.recv_next {
                        continue;
                    }
                    if seq > l.recv_next {
                        if l.ooo.len() < 64 {
                            l.ooo.entry(seq).or_insert_with(|| body.to_vec());
                        }
                        continue;
                    }
                    ok &= deliver(body, conn, &mut self.inbox, &mut count);
                    l.recv_next += 1;
                    while let Some(b) = l.ooo.remove(&l.recv_next) {
                        ok &= deliver(&b, conn, &mut self.inbox, &mut count);
                        l.recv_next += 1;
                    }
                }
                if l.recv_next != before {
                    l.s.recv_next.store(l.recv_next, Ordering::Relaxed);
                }
                l.msgs += count;
                if !ok || l.msgs > MAX_MSGS_PER_TICK {
                    self.close(addr, true);
                }
            }
            K_BYE => {
                if self.sessions.get(&addr).is_some_and(|l| d.len() >= 5 && u32::from_le_bytes(d[1..5].try_into().unwrap()) == l.s.id) {
                    self.close(addr, false);
                }
            }
            _ => {}
        }
    }
}

/// Bytes per recvmmsg slot: client datagrams are at most DGRAM_MAX; longer ones are dropped.
#[cfg(target_os = "linux")]
const RX_SLOT: usize = 2048;

/// recvmmsg buffers for one receive thread (`--rx-batch N`, N > 0).
#[cfg(target_os = "linux")]
struct RxBatch {
    buf: Vec<u8>,
    names: Vec<libc::sockaddr_storage>,
    _iov: Vec<libc::iovec>,
    hdr: Vec<libc::mmsghdr>,
}

#[cfg(target_os = "linux")]
impl RxBatch {
    fn new(n: usize) -> Option<Self> {
        if n == 0 {
            return None;
        }
        let mut buf = vec![0u8; n * RX_SLOT];
        let mut names: Vec<libc::sockaddr_storage> = vec![unsafe { std::mem::zeroed() }; n];
        let mut iov: Vec<libc::iovec> = (0..n)
            .map(|i| libc::iovec { iov_base: buf[i * RX_SLOT..].as_mut_ptr() as *mut _, iov_len: RX_SLOT })
            .collect();
        let hdr = (0..n)
            .map(|i| {
                let mut h: libc::mmsghdr = unsafe { std::mem::zeroed() };
                h.msg_hdr.msg_name = &mut names[i] as *mut _ as *mut _;
                h.msg_hdr.msg_iov = &mut iov[i];
                h.msg_hdr.msg_iovlen = 1;
                h
            })
            .collect();
        // the Vecs' heap storage doesn't move when they're moved into the struct
        Some(RxBatch { buf, names, _iov: iov, hdr })
    }
}

#[cfg(target_os = "linux")]
fn sockaddr(s: &libc::sockaddr_storage) -> Option<SocketAddr> {
    use std::net::{Ipv4Addr, Ipv6Addr, SocketAddrV4, SocketAddrV6};
    match s.ss_family as libc::c_int {
        libc::AF_INET => {
            let a = unsafe { &*(s as *const _ as *const libc::sockaddr_in) };
            Some(SocketAddrV4::new(Ipv4Addr::from(u32::from_be(a.sin_addr.s_addr)), u16::from_be(a.sin_port)).into())
        }
        libc::AF_INET6 => {
            let a = unsafe { &*(s as *const _ as *const libc::sockaddr_in6) };
            Some(SocketAddrV6::new(Ipv6Addr::from(a.sin6_addr.s6_addr), u16::from_be(a.sin6_port), a.sin6_flowinfo, a.sin6_scope_id).into())
        }
        _ => None,
    }
}

#[cfg(not(target_os = "linux"))]
struct RxBatch;

#[cfg(not(target_os = "linux"))]
impl RxBatch {
    fn new(_: usize) -> Option<Self> {
        None
    }
}

/// Parse a reliable message's frames into game messages. False on garbage.
fn deliver(body: &[u8], conn: u32, inbox: &mut Vec<NetEv>, count: &mut u32) -> bool {
    match for_each_frame(body, |op, payload| match parse_client(op, payload) {
        Some(CMsg::Ext) => {
            *count += 1;
            true
        }
        Some(msg) => {
            *count += 1;
            inbox.push(NetEv::Msg { conn, msg });
            true
        }
        None => false,
    }) {
        Ok(used) => used == body.len(),
        Err(()) => false,
    }
}

// ------------------------------------------------------------ send side
//
// A client's whole tick is packed into one buffer of DGRAM_MAX-byte
// segments (the last may be shorter; the others are zero-padded) and handed
// to the kernel as a single message with UDP_SEGMENT, which splits it into
// datagrams far more cheaply than sending each one through the stack.
// sendmmsg then batches 64 clients per system call.

thread_local! {
    static TX: RefCell<Tx> = RefCell::new(Tx::default());
    static PAD: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

static PAD_BYTES: AtomicU64 = AtomicU64::new(0);

/// Zero-pad a GSO segment to full size, counting the padding for the log.
#[inline]
fn pad_to(buf: &mut Vec<u8>, len: usize) {
    PAD.with(|p| p.set(p.get() + len.saturating_sub(buf.len()) as u64));
    buf.resize(len, 0);
}

/// Padding bytes sent so far (for the per-tick log).
pub fn pad_bytes() -> u64 {
    PAD_BYTES.load(Ordering::Relaxed)
}

/// One client's tick: `segs` datagrams of DGRAM_MAX bytes (the last may be
/// shorter), in `buf` then `buf2` (direct packing: reliable datagrams, then
/// the STATE datagrams built during the scan; the kernel joins the two).
struct Out {
    /// session id: deferred sends go out in this order, the same every tick
    key: u32,
    sock: usize,
    addr: SocketAddr,
    buf: Vec<u8>,
    buf2: Vec<u8>,
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    segs: usize,
    /// `--tx-lean` slices: the message is these two (address, length) pieces
    /// instead of `buf` + `buf2`. They point into buffers owned by this Out or
    /// by a later Out of the same client on the same queue (which is sent
    /// after it, inline sending only).
    raw: Option<[(usize, usize); 2]>,
}

impl Out {
    /// The two pieces of the message, in order.
    #[inline]
    fn parts(&self) -> (&[u8], &[u8]) {
        match self.raw {
            None => (&self.buf, &self.buf2),
            // SAFETY: see `raw`; the owning Out outlives this one's send
            Some([(a, al), (b, bl)]) => unsafe {
                (
                    if al == 0 { &[][..] } else { std::slice::from_raw_parts(a as *const u8, al) },
                    if bl == 0 { &[][..] } else { std::slice::from_raw_parts(b as *const u8, bl) },
                )
            },
        }
    }
}

/// `--tx-lean` parts (bits): pooled presized STATE buffers, slices instead of
/// copies for clients over --gso-segs, reliable bodies in a per-session arena,
/// inline reliable messages without a temporary Vec, broadcast chunks copied
/// into the arena instead of shared (no contended refcount).
pub const LEAN_POOL: u32 = 1;
pub const LEAN_SPLIT: u32 = 2;
pub const LEAN_RING: u32 = 4;
pub const LEAN_INLINE: u32 = 8;
pub const LEAN_BCAST: u32 = 16;
/// What `--tx-lean` turns on.
pub const LEAN_DEFAULT: u32 = LEAN_POOL | LEAN_SPLIT | LEAN_RING | LEAN_INLINE;
static TX_LEAN: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

/// `--tx-lean`: a leaner user-side send path (same bytes on the wire).
pub fn set_tx_lean(bits: u32) {
    TX_LEAN.store(bits, Ordering::Relaxed);
}

#[inline]
fn lean(bit: u32) -> bool {
    TX_LEAN.load(Ordering::Relaxed) & bit != 0
}

/// The buffer-ownership parts only apply when workers send inline.
#[inline]
fn lean_tx(bit: u32) -> bool {
    lean(bit) && !deferred() && SENDERS.get().is_none()
}

/// STATE buffers from the `--tx-lean` pool hold this many datagrams without growing.
const BIG_CAP: usize = 48 * DGRAM_MAX;

#[derive(Default)]
struct Tx {
    queues: Vec<Vec<Out>>,
    pool: Vec<Vec<u8>>,
    /// `--tx-lean`: buffers of at least BIG_CAP, for STATE datagrams
    big: Vec<Vec<u8>>,
    /// `--tx-lean`: inline reliable messages, reused
    inline: Vec<u8>,
    // --pace scratch, reused every tick: the queued clients, their send order
    // (offset in ns from the window start, socket, index) and one batch
    pace_outs: Vec<Option<Out>>,
    pace_order: Vec<(u64, u32, u32)>,
    pace_batch: Vec<Out>,
}

/// Clients per sendmmsg. Smaller batches keep the packed bytes in cache
/// until the kernel copies them.
/// UDP GSO allows at most 64 segments (and 64 KB) per message.
static GSO_SEGS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(40);
static PACE_BATCH_US: AtomicU64 = AtomicU64::new(500);
static SENDMMSG_CALLS: AtomicU64 = AtomicU64::new(0);

static SEND_BATCH: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(32);
static RX_PACE_MS: AtomicU64 = AtomicU64::new(0);
static RX_BATCH: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
static TX_WAIT_US: AtomicU64 = AtomicU64::new(2000);

/// `--rx-batch` (datagrams per recvmmsg; 0: one recv_from each) and `--tx-wait-us`
/// (how long a full send buffer is waited for, up to 4 times per batch).
pub fn set_io_tuning(rx_batch: usize, tx_wait_us: u64) {
    RX_BATCH.store(rx_batch, Ordering::Relaxed);
    TX_WAIT_US.store(tx_wait_us, Ordering::Relaxed);
}

/// `--gso-segs`, `--pace-batch-us`, `--batch`, `--rx-pace-ms`.
pub fn set_send_tuning(gso_segs: usize, pace_batch_us: u64, batch: usize, rx_pace_ms: u64) {
    GSO_SEGS.store(gso_segs, Ordering::Relaxed);
    PACE_BATCH_US.store(pace_batch_us, Ordering::Relaxed);
    SEND_BATCH.store(batch, Ordering::Relaxed);
    RX_PACE_MS.store(rx_pace_ms, Ordering::Relaxed);
}

#[inline]
fn batch() -> usize {
    SEND_BATCH.load(Ordering::Relaxed)
}

/// sendmmsg calls made so far (for the per-tick log).
pub fn sendmmsg_calls() -> u64 {
    SENDMMSG_CALLS.load(Ordering::Relaxed)
}

#[inline]
fn max_segs() -> usize {
    GSO_SEGS.load(Ordering::Relaxed)
}

impl Tx {
    fn buf(&mut self) -> Vec<u8> {
        if self.pool.is_empty() && SENDERS.get().is_some() {
            // refill from what the sender threads have finished with
            let mut r = RETURNED.lock().unwrap();
            let n = r.len().min(batch());
            let at = r.len() - n;
            self.pool.extend(r.drain(at..));
        }
        let mut b = self.pool.pop().unwrap_or_else(|| Vec::with_capacity(4 * DGRAM_MAX));
        b.clear();
        b
    }
    /// A buffer for a client's STATE datagrams (`--tx-lean`: presized, pooled).
    fn big_buf(&mut self) -> Vec<u8> {
        if !lean_tx(LEAN_POOL) {
            return self.buf();
        }
        let mut b = self.big.pop().unwrap_or_else(|| Vec::with_capacity(BIG_CAP));
        b.clear();
        b
    }
    /// Keep a sent buffer for reuse.
    #[inline]
    fn recycle(&mut self, b: Vec<u8>) {
        if b.capacity() >= BIG_CAP && lean_tx(LEAN_POOL) {
            if self.big.len() < POOL_MAX {
                self.big.push(b);
            }
        } else if self.pool.len() < POOL_MAX && b.capacity() > 0 {
            self.pool.push(b);
        }
    }
    fn push(&mut self, sock: usize, out: Out, stats: &NetStats) {
        if self.queues.len() <= sock {
            self.queues.resize_with(sock + 1, Vec::new);
        }
        self.queues[sock].push(out);
        if self.queues[sock].len() >= batch() && !deferred() {
            self.flush_one(sock, stats);
        }
    }
    fn flush_one(&mut self, sock: usize, stats: &NetStats) {
        if self.queues[sock].is_empty() {
            return;
        }
        PAD_BYTES.fetch_add(PAD.take(), Ordering::Relaxed);
        if let Some(senders) = SENDERS.get() {
            let q = std::mem::replace(&mut self.queues[sock], Vec::with_capacity(batch()));
            let _ = senders[sock % senders.len()].send((TICK_START_NS.load(Ordering::Relaxed), q));
            return;
        }
        let mut q = std::mem::take(&mut self.queues[sock]);
        if deferred() {
            q.sort_unstable_by_key(|o| o.key);
        }
        let (dropped, bytes) = send_batch(&sockets()[sock], &q);
        stats.bytes_out.fetch_add(bytes as u64, Ordering::Relaxed);
        if dropped > 0 {
            stats.tx_drops.fetch_add(dropped as u64, Ordering::Relaxed);
        }
        for o in q.drain(..) {
            self.recycle(o.buf);
            self.recycle(o.buf2);
        }
        self.queues[sock] = q;
    }
    fn pace(&mut self, start: Instant, end: Instant, stats: &NetStats) {
        let span = end.saturating_duration_since(start).as_nanos() as u64;
        let (mut outs, mut order, mut batch_buf) =
            (std::mem::take(&mut self.pace_outs), std::mem::take(&mut self.pace_order), std::mem::take(&mut self.pace_batch));
        outs.clear();
        order.clear();
        for q in self.queues.iter_mut() {
            for o in q.drain(..) {
                let frac = (o.key as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15) >> 40;
                order.push((span * frac >> 24, o.sock as u32, outs.len() as u32));
                outs.push(Some(o));
            }
        }
        order.sort_unstable();
        let horizon = PACE_BATCH_US.load(Ordering::Relaxed) * 1000;
        let mut i = 0;
        while i < order.len() {
            let now = Instant::now();
            let at = start + Duration::from_nanos(order[i].0);
            if at > now {
                std::thread::sleep(at - now);
                continue;
            }
            let due = now.saturating_duration_since(start).as_nanos() as u64 + horizon;
            let mut j = i;
            while j < order.len() && order[j].0 <= due && j - i < batch() {
                j += 1;
            }
            order[i..j].sort_unstable_by_key(|e| e.1);
            let mut k = i;
            while k < j {
                let sock = order[k].1;
                while k < j && order[k].1 == sock {
                    if let Some(o) = outs[order[k].2 as usize].take() {
                        batch_buf.push(o);
                    }
                    k += 1;
                }
                let (dropped, bytes) = send_batch(&sockets()[sock as usize], &batch_buf);
                PAD_BYTES.fetch_add(PAD.take(), Ordering::Relaxed);
                stats.bytes_out.fetch_add(bytes as u64, Ordering::Relaxed);
                if dropped > 0 {
                    stats.tx_drops.fetch_add(dropped as u64, Ordering::Relaxed);
                }
                for o in batch_buf.drain(..) {
                    if self.pool.len() < POOL_MAX && o.buf.capacity() > 0 {
                        self.pool.push(o.buf);
                    }
                    if self.pool.len() < POOL_MAX && o.buf2.capacity() > 0 {
                        self.pool.push(o.buf2);
                    }
                }
            }
            i = j;
        }
        outs.clear();
        (self.pace_outs, self.pace_order, self.pace_batch) = (outs, order, batch_buf);
    }
    fn flush_all(&mut self, stats: &NetStats) {
        for s in 0..self.queues.len() {
            self.flush_one(s, stats);
        }
    }
}

/// Send what this thread has batched for one socket (`--split socket`: the
/// thread that built a socket's clients sends its remainder, so no other
/// thread touches that socket during the fan-out). Deferred sending leaves it
/// for the send phase.
pub fn flush_socket(sock: usize, stats: &NetStats) {
    if deferred() {
        return;
    }
    TX.with(|tx| {
        let tx = &mut *tx.borrow_mut();
        if sock < tx.queues.len() {
            tx.flush_one(sock, stats);
        }
    });
}

/// `--pace`: each worker sends what it queued this tick spread over [start, end],
/// every client at its own fixed point of the window (from its session id), so
/// arrival times stay steady and the NIC never sees one big burst.
pub fn pace_workers(start: Instant, end: Instant, stats: &NetStats) {
    TX.with(|tx| tx.borrow_mut().pace(start, end, stats));
    rayon::broadcast(|_| TX.with(|tx| tx.borrow_mut().pace(start, end, stats)));
}

/// Send what's batched on every fan-out worker (call after the fan-out).
/// The calling thread too: a small fan-out (a few players) runs on it, not on
/// the pool, and its batch would otherwise wait until batch() clients piled up.
pub fn flush_workers(stats: &NetStats) {
    TX.with(|tx| tx.borrow_mut().flush_all(stats));
    rayon::broadcast(|_| TX.with(|tx| tx.borrow_mut().flush_all(stats)));
}

/// Returns (datagrams dropped, bytes sent). Datagrams the kernel won't take
/// right now are dropped: they're this tick's data, and the reliable ones
/// will be resent.
#[cfg(target_os = "linux")]
#[derive(Default)]
struct SendBufs {
    addrs: Vec<libc::sockaddr_in>,
    iovs: Vec<[libc::iovec; 2]>,
    niov: Vec<usize>,
    cmsgs: Vec<[u64; 4]>,
    msgs: Vec<libc::mmsghdr>,
    segs: Vec<usize>,
}

#[cfg(target_os = "linux")]
thread_local! {
    static SEND_BUFS: RefCell<SendBufs> = RefCell::new(SendBufs::default());
}

#[cfg(target_os = "linux")]
fn send_batch(sock: &UdpSocket, q: &[Out]) -> (usize, usize) {
    #[cfg(test)]
    if let Some(r) = testkit::intercept(q) {
        return r;
    }
    let r = SEND_BUFS.with(|b| send_batch_with(sock, q, &mut b.borrow_mut()));
    #[cfg(test)]
    testkit::log_sent(q.iter().map(|o| o.key));
    r
}

#[cfg(target_os = "linux")]
fn send_batch_with(sock: &UdpSocket, q: &[Out], b: &mut SendBufs) -> (usize, usize) {
    use std::os::fd::AsRawFd;
    const SOL_UDP: libc::c_int = 17;
    const UDP_SEGMENT: libc::c_int = 103;
    let n = q.len();
    let SendBufs { addrs, iovs, niov, cmsgs, msgs, segs } = b;
    addrs.clear();
    addrs.reserve(n);
    iovs.clear();
    iovs.reserve(n);
    niov.clear();
    cmsgs.clear();
    cmsgs.resize(n, [0u64; 4]);
    msgs.clear();
    msgs.reserve(n);
    segs.clear();
    for o in q {
        let SocketAddr::V4(v4) = o.addr else { continue };
        addrs.push(libc::sockaddr_in {
            sin_family: libc::AF_INET as libc::sa_family_t,
            sin_port: v4.port().to_be(),
            sin_addr: libc::in_addr { s_addr: u32::from_ne_bytes(v4.ip().octets()) },
            sin_zero: [0; 8],
        });
        let (p1, p2) = o.parts();
        let a = libc::iovec { iov_base: p1.as_ptr() as *mut _, iov_len: p1.len() };
        let b = libc::iovec { iov_base: p2.as_ptr() as *mut _, iov_len: p2.len() };
        match (p1.is_empty(), p2.is_empty()) {
            (false, false) => {
                iovs.push([a, b]);
                niov.push(2);
            }
            (true, _) => {
                iovs.push([b, b]);
                niov.push(1);
            }
            (false, true) => {
                iovs.push([a, a]);
                niov.push(1);
            }
        }
        segs.push(o.segs);
    }
    for i in 0..iovs.len() {
        let mut h: libc::msghdr = unsafe { std::mem::zeroed() };
        h.msg_name = &mut addrs[i] as *mut _ as *mut _;
        h.msg_namelen = std::mem::size_of::<libc::sockaddr_in>() as libc::socklen_t;
        h.msg_iov = iovs[i].as_mut_ptr();
        h.msg_iovlen = niov[i] as _;
        if segs[i] > 1 {
            unsafe {
                h.msg_control = cmsgs[i].as_mut_ptr() as *mut _;
                h.msg_controllen = libc::CMSG_SPACE(2) as _;
                let c = libc::CMSG_FIRSTHDR(&h);
                (*c).cmsg_level = SOL_UDP;
                (*c).cmsg_type = UDP_SEGMENT;
                (*c).cmsg_len = libc::CMSG_LEN(2) as _;
                std::ptr::write_unaligned(libc::CMSG_DATA(c) as *mut u16, DGRAM_MAX as u16);
            }
        }
        msgs.push(libc::mmsghdr { msg_hdr: h, msg_len: 0 });
    }
    let (mut done, mut bytes, mut dropped, mut waits) = (0usize, 0usize, 0usize, 0);
    while done < msgs.len() {
        let r = unsafe { libc::sendmmsg(sock.as_raw_fd(), msgs[done..].as_mut_ptr(), (msgs.len() - done) as u32, 0) };
        SENDMMSG_CALLS.fetch_add(1, Ordering::Relaxed);
        if r > 0 {
            for m in &msgs[done..done + r as usize] {
                bytes += m.msg_len as usize;
            }
            done += r as usize;
            continue;
        }
        match std::io::Error::last_os_error().raw_os_error() {
            Some(libc::EINTR) => continue,
            // socket buffer or device queue full: wait briefly, then give up
            // on this tick's rest (reliable messages are resent anyway)
            Some(libc::EAGAIN) | Some(libc::ENOBUFS) => {
                waits += 1;
                if waits > 4 {
                    break;
                }
                let w = TX_WAIT_US.load(Ordering::Relaxed);
                if w >= 1000 {
                    let mut p = libc::pollfd { fd: sock.as_raw_fd(), events: libc::POLLOUT, revents: 0 };
                    unsafe { libc::poll(&mut p, 1, (w / 1000) as libc::c_int) };
                } else {
                    let t = Instant::now();
                    while t.elapsed() < Duration::from_micros(w) {
                        std::thread::yield_now();
                    }
                }
            }
            // an error for this one message (e.g. a queued ICMP error): skip it
            _ => {
                dropped += segs[done];
                done += 1;
            }
        }
    }
    (dropped + segs[done..].iter().sum::<usize>(), bytes)
}

#[cfg(not(target_os = "linux"))]
fn send_batch(sock: &UdpSocket, q: &[Out]) -> (usize, usize) {
    let (mut dropped, mut bytes) = (0, 0);
    for o in q {
        let joined;
        let (p1, p2) = o.parts();
        let all: &[u8] = if p2.is_empty() {
            p1
        } else {
            joined = [p1, p2].concat();
            &joined
        };
        for d in all.chunks(DGRAM_MAX) {
            match sock.send_to(d, o.addr) {
                Ok(n) => bytes += n,
                Err(_) => dropped += 1,
            }
        }
    }
    (dropped, bytes)
}

/// Packs one client's tick into DGRAM_MAX-byte segments of one buffer.
struct Packer {
    buf: Vec<u8>,
    start: usize, // where the current datagram begins
    nrel_at: usize,
    n: u16,
    segs: usize,
    hdr: (u32, u32, u32, u32),
}

impl Packer {
    fn new(buf: Vec<u8>, hdr: (u32, u32, u32, u32)) -> Self {
        let mut p = Packer { buf, start: 0, nrel_at: 0, n: 0, segs: 0, hdr };
        p.open();
        p
    }
    fn open(&mut self) {
        self.start = self.buf.len();
        let (s, a, t, r) = self.hdr;
        self.nrel_at = put_data_header(&mut self.buf, s, a, t, r, self.segs as u8, 0);
        self.n = 0;
        self.segs += 1;
    }
    fn room(&self) -> usize {
        DGRAM_MAX - (self.buf.len() - self.start)
    }
    fn has_content(&self) -> bool {
        self.buf.len() - self.start > DATA_HDR
    }
    /// Close the current datagram (pad it to full size) and start the next.
    fn next(&mut self) {
        set_nrel(&mut self.buf, self.nrel_at, self.n);
        pad_to(&mut self.buf, self.start + DGRAM_MAX);
        self.open();
    }
    fn rel(&mut self, seq: u32, body: &[u8]) {
        if REL_HDR + body.len() > self.room() && self.has_content() {
            self.next();
        }
        put_rel(&mut self.buf, seq, body);
        self.n += 1;
    }
    /// Unreliable frames; STATE frames are split by record to fill each datagram.
    fn unrel(&mut self, frames: &[u8]) {
        const STATE_HDR: usize = 3 + 4 + 2;
        let mut p = 0;
        while p + 2 <= frames.len() {
            let len = 2 + u16::from_le_bytes([frames[p], frames[p + 1]]) as usize;
            let f = &frames[p..p + len];
            p += len;
            if len <= self.room() {
                self.buf.extend_from_slice(f);
                continue;
            }
            if f[2] == tide::proto::S_STATE {
                let tick = &f[3..7];
                let mut recs = &f[STATE_HDR..];
                while !recs.is_empty() {
                    let fit = self.room().saturating_sub(STATE_HDR) / tide::proto::STATE_RECORD;
                    if fit == 0 {
                        self.next();
                        continue;
                    }
                    let k = fit.min(recs.len() / tide::proto::STATE_RECORD);
                    let body = 1 + 4 + 2 + k * tide::proto::STATE_RECORD;
                    self.buf.extend_from_slice(&(body as u16).to_le_bytes());
                    self.buf.push(tide::proto::S_STATE);
                    self.buf.extend_from_slice(tick);
                    self.buf.extend_from_slice(&(k as u16).to_le_bytes());
                    self.buf.extend_from_slice(&recs[..k * tide::proto::STATE_RECORD]);
                    recs = &recs[k * tide::proto::STATE_RECORD..];
                }
            } else {
                if self.has_content() {
                    self.next();
                }
                self.buf.extend_from_slice(f);
            }
        }
    }
    fn finish(mut self) -> (Vec<u8>, usize) {
        set_nrel(&mut self.buf, self.nrel_at, self.n);
        // now we know how many datagrams this tick took
        for k in 0..self.segs {
            self.buf[k * DGRAM_MAX + NSEG_AT] = self.segs as u8;
        }
        (self.buf, self.segs)
    }
}

/// Queue one tick's output for a client and send it: reliable messages
/// (`events`, the shared broadcast chunks, `rel`) are added to the client's
/// resend queue, then everything due goes out with the unreliable snapshot.
/// Returns the bytes queued.
/// Add this tick's reliable messages to the session's resend queue. False if
/// the client stopped acking (it's then marked for dropping).
fn enqueue(s: &Session, st: &mut SessState, events: &[u8], bcast: &[Arc<Vec<u8>>], rel: &[u8], stats: &NetStats) -> bool {
    let ack = s.peer_ack.load(Ordering::Relaxed);
    st.pop_acked(ack);
    let add = |st: &mut SessState, body: Body| {
        st.out_bytes += body.len();
        let seq = st.next_seq;
        st.next_seq += 1;
        st.out.push_back(RelOut { seq, body, sent_tick: NEVER });
    };
    if lean(LEAN_RING) {
        split_frames(events, |c| {
            let b = st.arena.push(c);
            add(st, b)
        });
        for b in bcast {
            let body = if lean(LEAN_BCAST) { st.arena.push(b) } else { Body::Shared(b.clone()) };
            add(st, body);
        }
        split_frames(rel, |c| {
            let b = st.arena.push(c);
            add(st, b)
        });
    } else {
        split_frames(events, |c| add(st, Body::Own(c.to_vec())));
        for b in bcast {
            add(st, Body::Shared(b.clone()));
        }
        split_frames(rel, |c| add(st, Body::Own(c.to_vec())));
    }
    if st.out_bytes > MAX_BACKLOG {
        // the client stopped acking: drop it
        stats.slow_kicks.fetch_add(1, Ordering::Relaxed);
        s.kill.store(true, Ordering::Relaxed);
        return false;
    }
    true
}

pub fn send_tick(s: &Session, events: &[u8], bcast: &[Arc<Vec<u8>>], rel: &[u8], unrel: &[u8], tick: u32, stats: &NetStats) -> u64 {
    let mut st = s.st.lock().unwrap();
    let st = &mut *st;
    if !enqueue(s, st, events, bcast, rel, stats) {
        return 0;
    }
    let hdr = (s.id, s.recv_next.load(Ordering::Relaxed), tick, st.next_seq);
    TX.with(|tx| {
        let tx = &mut *tx.borrow_mut();
        let mut pk = Packer::new(tx.buf(), hdr);
        let SessState { out, arena, .. } = st;
        for m in out.iter_mut() {
            if m.sent_tick != NEVER && tick.wrapping_sub(m.sent_tick) < RESEND_TICKS {
                continue;
            }
            pk.rel(m.seq, m.body.bytes(arena));
            m.sent_tick = tick;
        }
        pk.unrel(unrel);
        let (buf, segs) = pk.finish();
        let total = buf.len() as u64;
        if segs <= max_segs() {
            tx.push(s.sock, Out { key: s.id, sock: s.sock, addr: s.addr, buf, buf2: Vec::new(), segs, raw: None }, stats);
        } else {
            // too many segments for one message: send in slices
            for chunk in buf.chunks(max_segs() * DGRAM_MAX) {
                let segs = chunk.len().div_ceil(DGRAM_MAX);
                let mut b = tx.buf();
                b.extend_from_slice(chunk);
                tx.push(s.sock, Out { key: s.id, sock: s.sock, addr: s.addr, buf: b, buf2: Vec::new(), segs, raw: None }, stats);
            }
            tx.pool.push(buf);
        }
        total
    })
}

/// Split this tick's broadcast bytes into shared reliable chunks (once per tick).
pub fn chunk_broadcast(bcast: &[u8]) -> Vec<Arc<Vec<u8>>> {
    let mut v = Vec::new();
    split_frames(bcast, |c| v.push(Arc::new(c.to_vec())));
    v
}

// ------------------------------------------------------------ direct packing

const NO_FRAME: usize = usize::MAX;
/// u16 len, u8 op, u32 tick, u16 count
const STATE_FRAME_HDR: usize = 2 + 1 + 4 + 2;

/// A client's unreliable datagrams for one tick, written while the fan-out
/// scans: STATE records go straight into full-size datagrams (no second
/// copy). The DATA headers carry placeholders for the session fields, which
/// [`send_tick_direct`] fills in.
pub struct Dgrams {
    buf: Vec<u8>,
    start: usize,
    frame_at: usize,
    n: usize,
    segs: usize,
    tick: u32,
}

impl Dgrams {
    pub fn new(tick: u32) -> Self {
        let buf = TX.with(|tx| tx.borrow_mut().big_buf());
        let mut d = Dgrams { buf, start: 0, frame_at: NO_FRAME, n: 0, segs: 0, tick };
        d.open();
        d
    }
    fn open(&mut self) {
        self.start = self.buf.len();
        put_data_header(&mut self.buf, 0, 0, self.tick, 0, 0, 0);
        self.segs += 1;
        self.frame_at = NO_FRAME;
    }
    #[inline]
    fn room(&self) -> usize {
        DGRAM_MAX - (self.buf.len() - self.start)
    }
    fn close(&mut self) {
        if self.frame_at != NO_FRAME {
            let at = self.frame_at;
            let body = (1 + 4 + 2 + self.n * tide::proto::STATE_RECORD) as u16;
            self.buf[at..at + 2].copy_from_slice(&body.to_le_bytes());
            self.buf[at + 7..at + 9].copy_from_slice(&(self.n as u16).to_le_bytes());
            self.frame_at = NO_FRAME;
        }
    }
    /// Pad the current datagram to full size (GSO) and start the next.
    fn next(&mut self) {
        self.close();
        pad_to(&mut self.buf, self.start + DGRAM_MAX);
        self.open();
    }
    /// Make sure a STATE frame is open with room for at least one record.
    #[inline]
    fn ensure_frame(&mut self) {
        if self.frame_at == NO_FRAME || self.room() < tide::proto::STATE_RECORD {
            if self.room() < STATE_FRAME_HDR + tide::proto::STATE_RECORD {
                self.next();
            } else {
                self.close();
            }
            self.frame_at = self.buf.len();
            self.buf.extend_from_slice(&[0, 0, tide::proto::S_STATE]);
            self.buf.extend_from_slice(&self.tick.to_le_bytes());
            self.buf.extend_from_slice(&[0, 0]);
            self.n = 0;
        }
    }
    #[inline]
    pub fn rec(&mut self, r: &[u8; tide::proto::STATE_RECORD]) {
        self.ensure_frame();
        self.buf.extend_from_slice(r);
        self.n += 1;
    }
    /// A run of records, copied in as few pieces as datagram boundaries allow.
    pub fn recs(&mut self, mut rs: &[[u8; tide::proto::STATE_RECORD]]) {
        while !rs.is_empty() {
            self.ensure_frame();
            let k = (self.room() / tide::proto::STATE_RECORD).min(rs.len());
            self.buf.extend_from_slice(rs[..k].as_flattened());
            self.n += k;
            rs = &rs[k..];
        }
    }
    /// Room for `n` bytes in all (`--build-fast`: sized from an earlier tick).
    pub fn reserve(&mut self, n: usize) {
        self.buf.reserve(n.saturating_sub(self.buf.len()));
    }
    pub fn byte_len(&self) -> usize {
        self.buf.len()
    }
    /// A whole unreliable frame (must fit an empty datagram).
    pub fn frame(&mut self, f: &[u8]) {
        self.close();
        if f.len() > self.room() {
            self.next();
        }
        self.buf.extend_from_slice(f);
    }
}

/// Like [`send_tick`], with the STATE datagrams already built: reliable
/// messages due go into their own datagrams in front, and both buffers leave
/// in one GSO send (two iovecs), so the records are never copied again.
pub fn send_tick_direct(s: &Session, events: &[u8], bcast: &[Arc<Vec<u8>>], rel: &[u8], mut dg: Dgrams, tick: u32, stats: &NetStats) -> u64 {
    dg.close();
    let mut st = s.st.lock().unwrap();
    let st = &mut *st;
    if !enqueue(s, st, events, bcast, rel, stats) {
        TX.with(|tx| tx.borrow_mut().pool.push(dg.buf));
        return 0;
    }
    let (sid, ack, rel_next) = (s.id, s.recv_next.load(Ordering::Relaxed), st.next_seq);
    TX.with(|tx| {
        let tx = &mut *tx.borrow_mut();
        let mut relbuf = Vec::new();
        let mut rsegs = 0;
        let due = |m: &RelOut| m.sent_tick == NEVER || tick.wrapping_sub(m.sent_tick) >= RESEND_TICKS;
        // Reliable messages go into the free room of the last STATE datagram (they
        // must precede its unreliable frames); only the overflow gets datagrams of
        // its own, sent first. Receivers order reliable messages by seq.
        let last = (dg.segs - 1) * DGRAM_MAX;
        let mut room = DGRAM_MAX - (dg.buf.len() - last);
        let lean_inline = lean(LEAN_INLINE);
        let mut inline = if lean_inline { std::mem::take(&mut tx.inline) } else { Vec::new() };
        inline.clear();
        let mut n_inline = 0u16;
        let mut pk: Option<Packer> = None;
        let SessState { out, arena, .. } = st;
        for m in out.iter_mut() {
            if !due(m) {
                continue;
            }
            let body = m.body.bytes(arena);
            if REL_HDR + body.len() <= room {
                put_rel(&mut inline, m.seq, body);
                room -= REL_HDR + body.len();
                n_inline += 1;
            } else {
                pk.get_or_insert_with(|| Packer::new(tx.buf(), (sid, ack, tick, rel_next))).rel(m.seq, body);
            }
            m.sent_tick = tick;
        }
        if n_inline > 0 {
            let at = last + DATA_HDR;
            if lean_inline {
                // open a gap after the last datagram's header and copy them in
                let (old, k) = (dg.buf.len(), inline.len());
                dg.buf.resize(old + k, 0);
                dg.buf.copy_within(at..old, at + k);
                dg.buf[at..at + k].copy_from_slice(&inline);
            } else {
                dg.buf.splice(at..at, std::mem::take(&mut inline));
            }
            set_nrel(&mut dg.buf, last + DATA_HDR - 2, n_inline);
        }
        if lean_inline {
            tx.inline = inline;
        }
        if let Some(mut pk) = pk {
            set_nrel(&mut pk.buf, pk.nrel_at, pk.n);
            // full size: the STATE datagrams follow in the same GSO send
            pad_to(&mut pk.buf, pk.start + DGRAM_MAX);
            rsegs = pk.segs;
            relbuf = pk.buf;
        }
        let total = rsegs + dg.segs;
        for k in 0..rsegs {
            relbuf[k * DGRAM_MAX + NSEG_AT] = total as u8;
        }
        for k in 0..dg.segs {
            let h = &mut dg.buf[k * DGRAM_MAX..k * DGRAM_MAX + DATA_HDR];
            h[1..5].copy_from_slice(&sid.to_le_bytes());
            h[5..9].copy_from_slice(&ack.to_le_bytes());
            h[13..17].copy_from_slice(&rel_next.to_le_bytes());
            h[17] = (rsegs + k) as u8;
            h[18] = total as u8;
        }
        let bytes = (relbuf.len() + dg.buf.len()) as u64;
        if total <= max_segs() {
            tx.push(s.sock, Out { key: s.id, sock: s.sock, addr: s.addr, buf: relbuf, buf2: dg.buf, segs: total, raw: None }, stats);
        } else if lean_tx(LEAN_SPLIT) {
            // too many segments for one message: several messages, each a slice of
            // relbuf + dg.buf cut where the copied version would cut. The last one
            // owns both buffers; the earlier ones are sent before it (same queue,
            // in order), so the slices stay valid.
            #[cfg(test)]
            testkit::SLICED.fetch_add(1, Ordering::Relaxed);
            let step = max_segs() * DGRAM_MAX;
            let (r, all) = (relbuf.len(), relbuf.len() + dg.buf.len());
            let (rp, dp) = (relbuf.as_ptr() as usize, dg.buf.as_ptr() as usize);
            let mut a = 0;
            while a < all {
                let b = (a + step).min(all);
                let p1 = if a < r { (rp + a, b.min(r) - a) } else { (0, 0) };
                let p2 = if b > r {
                    let from = a.max(r) - r;
                    (dp + from, b - r - from)
                } else {
                    (0, 0)
                };
                let segs = (b - a).div_ceil(DGRAM_MAX);
                let (ob, ob2) = if b == all { (std::mem::take(&mut relbuf), std::mem::take(&mut dg.buf)) } else { (Vec::new(), Vec::new()) };
                tx.push(s.sock, Out { key: s.id, sock: s.sock, addr: s.addr, buf: ob, buf2: ob2, segs, raw: Some([p1, p2]) }, stats);
                a = b;
            }
        } else {
            // too many segments for one message: send in slices
            #[cfg(test)]
            testkit::SLICED.fetch_add(1, Ordering::Relaxed);
            let all = [relbuf.as_slice(), dg.buf.as_slice()].concat();
            for chunk in all.chunks(max_segs() * DGRAM_MAX) {
                let segs = chunk.len().div_ceil(DGRAM_MAX);
                let mut b = tx.buf();
                b.extend_from_slice(chunk);
                tx.push(s.sock, Out { key: s.id, sock: s.sock, addr: s.addr, buf: b, buf2: Vec::new(), segs, raw: None }, stats);
            }
            tx.pool.push(dg.buf);
            if relbuf.capacity() > 0 {
                tx.pool.push(relbuf);
            }
        }
        bytes
    })
}

/// Empty the socket's error queue (IP_RECVERR queues ICMP errors there, and
/// they count against the receive buffer until read).
#[cfg(target_os = "linux")]
fn drain_errors(sock: &MioUdp) {
    use std::os::fd::AsRawFd;
    let mut buf = [0u8; 256];
    let mut ctl = [0u64; 64];
    for _ in 0..4096 {
        let mut iov = libc::iovec { iov_base: buf.as_mut_ptr() as *mut _, iov_len: buf.len() };
        let mut h: libc::msghdr = unsafe { std::mem::zeroed() };
        h.msg_iov = &mut iov;
        h.msg_iovlen = 1;
        h.msg_control = ctl.as_mut_ptr() as *mut _;
        h.msg_controllen = std::mem::size_of_val(&ctl) as _;
        let r = unsafe { libc::recvmsg(sock.as_raw_fd(), &mut h, libc::MSG_ERRQUEUE | libc::MSG_DONTWAIT) };
        if r < 0 {
            break;
        }
    }
}

#[cfg(not(target_os = "linux"))]
fn drain_errors(_sock: &MioUdp) {}

/// Test and benchmark hooks: sockets and sessions without handshakes, and a
/// way to capture (or skip) what `send_batch` would hand the kernel.
#[cfg(test)]
pub mod testkit {
    use super::*;
    /// skip the syscall (to time the build alone)
    pub static NOSEND: AtomicBool = AtomicBool::new(false);
    /// clients sent in several messages (over --gso-segs) by send_tick_direct
    pub static SLICED: AtomicU64 = AtomicU64::new(0);
    /// per session id: every byte it would have been sent, in order
    pub static CAPTURE: Mutex<Option<HashMap<u32, Vec<u8>>>> = Mutex::new(None);

    /// (session id, send finished) of every client sent, when switched on
    pub static SENT: Mutex<Option<Vec<(u32, Instant)>>> = Mutex::new(None);
    pub static LOG_SENT: AtomicBool = AtomicBool::new(false);
    pub(super) fn log_sent(ids: impl Iterator<Item = u32>) {
        if LOG_SENT.load(Ordering::Relaxed) {
            let now = Instant::now();
            if let Some(v) = SENT.lock().unwrap().as_mut() {
                v.extend(ids.map(|i| (i, now)));
            }
        }
    }

    /// Bind `n` server sockets (once per process; later calls reuse them).
    pub fn sockets(n: usize) -> usize {
        if SOCKETS.get().is_none() {
            let mut socks = Vec::new();
            for _ in 0..n {
                let s = UdpSocket::bind("0.0.0.0:0").unwrap();
                s.set_nonblocking(true).unwrap();
                set_buffers(&s);
                socks.push(s);
            }
            let _ = SOCKETS.set(socks);
        }
        super::sockets().len()
    }

    pub fn session(id: u32, sock: usize, addr: SocketAddr) -> Arc<Session> {
        Arc::new(Session {
            id,
            addr,
            sock,
            kill: AtomicBool::new(false),
            peer_ack: AtomicU32::new(0),
            recv_next: AtomicU32::new(0),
            st: Mutex::new(SessState::default()),
        })
    }

    /// The client acked everything sent so far.
    pub fn ack_all(s: &Session) {
        let next = s.st.lock().unwrap().next_seq;
        s.peer_ack.store(next, Ordering::Relaxed);
    }

    /// Like `intercept`, for `--fan v2`: (session id, message) pairs cut every `seg` bytes.
    pub(super) fn intercept_v2<'a>(msgs: impl Iterator<Item = (u32, &'a [u8])> + Clone, seg: usize) -> Option<(usize, usize)> {
        let bytes: usize = msgs.clone().map(|m| m.1.len()).sum();
        let mut cap = CAPTURE.lock().unwrap();
        if let Some(c) = cap.as_mut() {
            for (key, m) in msgs {
                let e = c.entry(key).or_default();
                for d in m.chunks(seg) {
                    e.extend_from_slice(&(d.len() as u16).to_le_bytes());
                    e.extend_from_slice(d);
                }
            }
            return Some((0, bytes));
        }
        drop(cap);
        NOSEND.load(Ordering::Relaxed).then_some((0, bytes))
    }

    /// Called by `send_batch`: true if the batch was captured or skipped.
    pub(super) fn intercept(q: &[Out]) -> Option<(usize, usize)> {
        let bytes: usize = q.iter().map(|o| o.parts().0.len() + o.parts().1.len()).sum();
        let mut cap = CAPTURE.lock().unwrap();
        if let Some(m) = cap.as_mut() {
            // what the kernel makes of each message: GSO cuts it every DGRAM_MAX
            // bytes, so record each datagram with its length
            for o in q {
                let e = m.entry(o.key).or_default();
                let (p1, p2) = o.parts();
                let all = [p1, p2].concat();
                for d in all.chunks(DGRAM_MAX) {
                    e.extend_from_slice(&(d.len() as u16).to_le_bytes());
                    e.extend_from_slice(d);
                }
            }
            return Some((0, bytes));
        }
        drop(cap);
        NOSEND.load(Ordering::Relaxed).then_some((0, bytes))
    }
}

#[cfg(test)]
mod lean_tests {
    use super::*;

    /// The `--tx-lean` arena keeps unacked bodies intact through partial acks,
    /// compactions and full drains.
    #[test]
    fn arena_survives_partial_acks() {
        let mut st = SessState::default();
        let mut want: VecDeque<(u32, Vec<u8>)> = VecDeque::new();
        let mut x = 7u32;
        for round in 0..400u32 {
            for _ in 0..(round % 5) {
                x = x.wrapping_mul(1_103_515_245).wrapping_add(12345);
                let len = 1 + (x >> 20) as usize % 1300;
                let body: Vec<u8> = (0..len).map(|i| (i as u32 ^ x) as u8).collect();
                let b = st.arena.push(&body);
                st.out_bytes += body.len();
                st.out.push_back(RelOut { seq: st.next_seq, body: b, sent_tick: NEVER });
                want.push_back((st.next_seq, body));
                st.next_seq += 1;
            }
            // ack a varying part of the backlog (sometimes all of it)
            let ack = if round % 7 == 0 { st.next_seq } else { st.next_seq.saturating_sub(round % 11) };
            st.pop_acked(ack);
            while want.front().is_some_and(|(s, _)| *s < ack) {
                want.pop_front();
            }
            assert_eq!(st.out.len(), want.len());
            assert_eq!(st.out_bytes, want.iter().map(|w| w.1.len()).sum::<usize>());
            for (m, (s, b)) in st.out.iter().zip(&want) {
                assert_eq!(m.seq, *s);
                assert_eq!(m.body.bytes(&st.arena), &b[..]);
            }
            // never more than about twice the live bytes (plus the compaction slack)
            assert!(st.arena.buf.len() <= 2 * st.out_bytes + 4096 + 1300 * 4);
        }
    }
}
