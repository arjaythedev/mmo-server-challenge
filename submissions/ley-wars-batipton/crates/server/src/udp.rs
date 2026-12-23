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
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tide::proto::{for_each_frame, parse_client, CMsg};
use tide::udp::*;

/// Resend an unacked reliable message after this many ticks (clients ack
/// every 100 ms, so this only fires for real losses).
const RESEND_TICKS: u32 = 5;
/// Drop a client we haven't heard from in this long.
const IDLE_TIMEOUT: Duration = Duration::from_secs(5);
const NEVER: u32 = u32::MAX;
const SOCK_BUF: usize = 32 << 20;

enum Body {
    Own(Vec<u8>),
    Shared(Arc<Vec<u8>>),
}

impl Body {
    fn bytes(&self) -> &[u8] {
        match self {
            Body::Own(v) => v,
            Body::Shared(a) => a,
        }
    }
}

struct RelOut {
    seq: u32,
    body: Body,
    sent_tick: u32,
}

#[derive(Default)]
pub struct SessState {
    out: VecDeque<RelOut>,
    next_seq: u32,
    out_bytes: usize,
    recv_next: u32,
    ooo: BTreeMap<u32, Vec<u8>>,
}

pub struct Session {
    pub id: u32,
    pub addr: SocketAddr,
    pub sock: usize,
    pub kill: AtomicBool,
    st: Mutex<SessState>,
}

/// The server's sockets, one per port. Fan-out workers send on them too.
static SOCKETS: OnceLock<Vec<UdpSocket>> = OnceLock::new();

fn sockets() -> &'static [UdpSocket] {
    SOCKETS.get().map(|v| v.as_slice()).unwrap_or(&[])
}

/// Sender threads (when `--senders N` > 0): fan-out workers hand packed
/// batches to these instead of calling sendmmsg themselves, so the kernel's
/// send work happens off the tick's critical path. One channel per thread;
/// a socket always uses the same thread, so a client's datagrams stay in order.
static SENDERS: OnceLock<Vec<std::sync::mpsc::Sender<Vec<Out>>>> = OnceLock::new();
/// Buffers coming back from sender threads, for the fan-out workers to reuse.
static RETURNED: Mutex<Vec<Vec<u8>>> = Mutex::new(Vec::new());

pub fn start(bind: &str, ports: std::ops::Range<u16>, io_threads: usize, senders: usize, stats: Arc<NetStats>) -> std::io::Result<Vec<Arc<IoHandle>>> {
    if senders > 0 {
        let mut txs = Vec::new();
        for i in 0..senders {
            let (tx, rx) = std::sync::mpsc::channel::<Vec<Out>>();
            txs.push(tx);
            let st = stats.clone();
            std::thread::Builder::new().name(format!("udp-send-{i}")).spawn(move || {
                for mut q in rx {
                    let sock = q[0].sock;
                    let (dropped, bytes) = send_batch(&sockets()[sock], &q);
                    st.bytes_out.fetch_add(bytes as u64, Ordering::Relaxed);
                    if dropped > 0 {
                        st.tx_drops.fetch_add(dropped as u64, Ordering::Relaxed);
                    }
                    let mut r = RETURNED.lock().unwrap();
                    if r.len() < 1 << 16 {
                        r.extend(q.drain(..).map(|o| o.buf));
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
    // Each receive thread serves several ports (round-robin), so fewer threads
    // wake up, each wakeup drains more, and they compete less with the fan-out
    // workers and the kernel's own network work for the cores.
    let nthreads = io_threads.clamp(1, clones.len().max(1));
    let mut groups: Vec<Vec<(usize, UdpSocket)>> = (0..nthreads).map(|_| Vec::new()).collect();
    for (i, s) in clones.into_iter().enumerate() {
        groups[i % nthreads].push((i, s));
    }
    let mut handles = Vec::new();
    for (t, group) in groups.into_iter().enumerate() {
        let poll = Poll::new()?;
        let waker = Waker::new(poll.registry(), Token(usize::MAX))?;
        let h = Arc::new(IoHandle::new(waker));
        handles.push(h.clone());
        let mut ports = Vec::new();
        for (k, (i, s)) in group.into_iter().enumerate() {
            let mut sock = MioUdp::from_std(s);
            poll.registry().register(&mut sock, Token(k), Interest::READABLE)?;
            ports.push(IoThread::new(i, sock, stats.clone(), secret.clone()));
        }
        std::thread::Builder::new().name(format!("udp-{t}")).spawn(move || run_ports(ports, poll, h))?;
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
            }
        }
    }
}

// ------------------------------------------------------------ receive side

/// A receive thread's loop over its ports.
fn run_ports(mut ports: Vec<IoThread>, mut poll: Poll, h: Arc<IoHandle>) {
    let mut events = Events::with_capacity(64);
    let mut rx = Rx::new();
    let mut last_sweep = Instant::now();
    loop {
        let _ = poll.poll(&mut events, Some(Duration::from_millis(20)));
        // one clock read per wakeup, shared by every datagram in this batch
        let now = Instant::now();
        let flush = h.take_flush();
        // Drain every port, not only those with an event: the sockets are
        // edge-triggered, and an empty port costs one call that returns at once.
        for p in ports.iter_mut() {
            p.now = now;
            if flush {
                // a new tick: new rate-limit window
                for l in p.sessions.values_mut() {
                    l.msgs = 0;
                    l.bytes = 0;
                }
            }
            p.drain(&mut rx);
        }
        let now = Instant::now();
        if now - last_sweep >= Duration::from_millis(50) {
            last_sweep = now;
            for p in ports.iter_mut() {
                p.sweep(now);
            }
        }
        if ports.iter().any(|p| !p.inbox.is_empty()) {
            let mut inbox = h.inbox.lock().unwrap();
            for p in ports.iter_mut() {
                inbox.append(&mut p.inbox);
            }
        }
    }
}

/// Datagrams per receive call.
const RX_BATCH: usize = 32;
/// Client datagrams are at most 1,400 bytes; anything longer is dropped.
const RX_BUF: usize = 2048;

/// Receive buffers: one `recvmmsg` fills up to RX_BATCH datagrams (Linux).
struct Rx {
    bufs: Vec<u8>,
    lens: [usize; RX_BATCH],
    addrs: [Option<SocketAddr>; RX_BATCH],
}

impl Rx {
    fn new() -> Self {
        Rx { bufs: vec![0u8; RX_BATCH * RX_BUF], lens: [0; RX_BATCH], addrs: [None; RX_BATCH] }
    }
    fn get(&self, k: usize) -> (&[u8], Option<SocketAddr>) {
        (&self.bufs[k * RX_BUF..k * RX_BUF + self.lens[k]], self.addrs[k])
    }

    /// Datagrams received (0 = none waiting).
    #[cfg(target_os = "linux")]
    fn recv(&mut self, sock: &MioUdp) -> std::io::Result<usize> {
        use std::os::fd::AsRawFd;
        let mut names: [libc::sockaddr_storage; RX_BATCH] = unsafe { std::mem::zeroed() };
        let mut iovs: [libc::iovec; RX_BATCH] = unsafe { std::mem::zeroed() };
        let mut msgs: [libc::mmsghdr; RX_BATCH] = unsafe { std::mem::zeroed() };
        for k in 0..RX_BATCH {
            iovs[k] = libc::iovec { iov_base: self.bufs[k * RX_BUF..].as_mut_ptr() as *mut _, iov_len: RX_BUF };
            msgs[k].msg_hdr.msg_name = &mut names[k] as *mut _ as *mut _;
            msgs[k].msg_hdr.msg_namelen = std::mem::size_of::<libc::sockaddr_storage>() as libc::socklen_t;
            msgs[k].msg_hdr.msg_iov = &mut iovs[k];
            msgs[k].msg_hdr.msg_iovlen = 1;
        }
        let r = unsafe { libc::recvmmsg(sock.as_raw_fd(), msgs.as_mut_ptr(), RX_BATCH as u32, libc::MSG_DONTWAIT, std::ptr::null_mut()) };
        if r < 0 {
            let e = std::io::Error::last_os_error();
            return if e.kind() == ErrorKind::WouldBlock { Ok(0) } else { Err(e) };
        }
        let n = r as usize;
        for k in 0..n {
            let h = &msgs[k].msg_hdr;
            let truncated = h.msg_flags & libc::MSG_TRUNC != 0;
            self.lens[k] = if truncated { 0 } else { msgs[k].msg_len as usize };
            self.addrs[k] = if truncated { None } else { sockaddr_to(&names[k]) };
        }
        Ok(n)
    }

    #[cfg(not(target_os = "linux"))]
    fn recv(&mut self, sock: &MioUdp) -> std::io::Result<usize> {
        let mut n = 0;
        while n < RX_BATCH {
            match sock.recv_from(&mut self.bufs[n * RX_BUF..(n + 1) * RX_BUF]) {
                Ok((len, addr)) => {
                    self.lens[n] = len;
                    self.addrs[n] = Some(addr);
                    n += 1;
                }
                Err(e) if e.kind() == ErrorKind::WouldBlock => break,
                Err(e) if n == 0 => return Err(e),
                Err(_) => break,
            }
        }
        Ok(n)
    }
}

#[cfg(target_os = "linux")]
fn sockaddr_to(s: &libc::sockaddr_storage) -> Option<SocketAddr> {
    match s.ss_family as libc::c_int {
        libc::AF_INET => {
            let a = unsafe { &*(s as *const _ as *const libc::sockaddr_in) };
            let ip = std::net::Ipv4Addr::from(u32::from_be(a.sin_addr.s_addr));
            Some(SocketAddr::from((ip, u16::from_be(a.sin_port))))
        }
        libc::AF_INET6 => {
            let a = unsafe { &*(s as *const _ as *const libc::sockaddr_in6) };
            Some(SocketAddr::from((std::net::Ipv6Addr::from(a.sin6_addr.s6_addr), u16::from_be(a.sin6_port))))
        }
        _ => None,
    }
}

struct Local {
    s: Arc<Session>,
    conn: u32,
    nonce: u64,
    last_rx: Instant,
    msgs: u32,
    bytes: usize,
}

/// One port's receive state; a receive thread runs several (see `run_ports`).
struct IoThread {
    idx: usize,
    sock: MioUdp,
    stats: Arc<NetStats>,
    secret: RandomState,
    sessions: HashMap<SocketAddr, Local>,
    inbox: Vec<NetEv>,
    t0: Instant,
    /// Time of the latest poll wakeup (saves a clock read per datagram).
    now: Instant,
}

impl IoThread {
    fn new(idx: usize, sock: MioUdp, stats: Arc<NetStats>, secret: RandomState) -> Self {
        IoThread { idx, sock, stats, secret, sessions: HashMap::new(), inbox: Vec::new(), t0: Instant::now(), now: Instant::now() }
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

    /// Read every datagram waiting on this port.
    fn drain(&mut self, rx: &mut Rx) {
        loop {
            match rx.recv(&self.sock) {
                Ok(0) => break,
                Ok(n) => {
                    let mut bytes = 0u64;
                    for k in 0..n {
                        let (d, addr) = rx.get(k);
                        let Some(addr) = addr else { continue };
                        bytes += d.len() as u64;
                        self.on_datagram(d, addr);
                    }
                    self.stats.bytes_in.fetch_add(bytes, Ordering::Relaxed);
                    if n < RX_BATCH {
                        break; // the queue is empty: skip the extra empty call
                    }
                }
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Err(_) => break, // WouldBlock, or e.g. ICMP unreachable reported on a later recv
            }
        }
    }

    fn sweep(&mut self, now: Instant) {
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

    fn on_datagram(&mut self, d: &[u8], addr: SocketAddr) {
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
                    st: Mutex::new(SessState { next_seq: 1, recv_next: 1, ..Default::default() }),
                });
                self.sessions.insert(addr, Local { s: s.clone(), conn, nonce, last_rx: self.now, msgs: 0, bytes: 0 });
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
                l.last_rx = self.now;
                l.bytes += d.len();
                let conn = l.conn;
                let mut ok = l.bytes <= MAX_BYTES_PER_TICK;
                let mut count = 0u32;
                {
                    let mut st = l.s.st.lock().unwrap();
                    while st.out.front().is_some_and(|m| m.seq < data.ack) {
                        let m = st.out.pop_front().unwrap();
                        st.out_bytes -= m.body.bytes().len();
                    }
                    for (seq, body) in data.rel {
                        if seq < st.recv_next {
                            continue;
                        }
                        if seq > st.recv_next {
                            if st.ooo.len() < 64 {
                                st.ooo.entry(seq).or_insert_with(|| body.to_vec());
                            }
                            continue;
                        }
                        ok &= deliver(body, conn, &mut self.inbox, &mut count);
                        st.recv_next += 1;
                        loop {
                            let next = st.recv_next;
                            let Some(b) = st.ooo.remove(&next) else { break };
                            ok &= deliver(&b, conn, &mut self.inbox, &mut count);
                            st.recv_next += 1;
                        }
                    }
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
}

/// One client's tick: `segs` datagrams of DGRAM_MAX bytes (the last may be shorter).
struct Out {
    sock: usize,
    addr: SocketAddr,
    buf: Vec<u8>,
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    segs: usize,
}

#[derive(Default)]
struct Tx {
    queues: Vec<Vec<Out>>,
    pool: Vec<Vec<u8>>,
}

/// Clients per sendmmsg. Smaller batches keep the packed bytes in cache
/// until the kernel copies them.
const BATCH_DEFAULT: usize = 32;
static BATCH: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(BATCH_DEFAULT);

/// Clients per sendmmsg (`--batch`): smaller batches hand the network card
/// smaller bursts, for more system calls.
pub fn set_batch(n: usize) {
    BATCH.store(n.clamp(1, 256), Ordering::Relaxed);
}
fn batch() -> usize {
    BATCH.load(Ordering::Relaxed)
}
/// UDP GSO allows at most 64 segments (and 64 KB) per message.
const MAX_SEGS: usize = 40;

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
    fn push(&mut self, sock: usize, out: Out, stats: &NetStats) {
        if self.queues.len() <= sock {
            self.queues.resize_with(sock + 1, Vec::new);
        }
        self.queues[sock].push(out);
        if self.queues[sock].len() >= batch() {
            self.flush_one(sock, stats);
        }
    }
    fn flush_one(&mut self, sock: usize, stats: &NetStats) {
        if self.queues[sock].is_empty() {
            return;
        }
        if let Some(senders) = SENDERS.get() {
            let q = std::mem::replace(&mut self.queues[sock], Vec::with_capacity(batch()));
            let _ = senders[sock % senders.len()].send(q);
            return;
        }
        let mut q = std::mem::take(&mut self.queues[sock]);
        let (dropped, bytes) = send_batch(&sockets()[sock], &q);
        stats.bytes_out.fetch_add(bytes as u64, Ordering::Relaxed);
        if dropped > 0 {
            stats.tx_drops.fetch_add(dropped as u64, Ordering::Relaxed);
        }
        for o in q.drain(..) {
            if self.pool.len() < 256 {
                self.pool.push(o.buf);
            }
        }
        self.queues[sock] = q;
    }
    fn flush_all(&mut self, stats: &NetStats) {
        for s in 0..self.queues.len() {
            self.flush_one(s, stats);
        }
    }
}

/// Send what this thread has batched.
pub fn flush_local(stats: &NetStats) {
    TX.with(|tx| tx.borrow_mut().flush_all(stats));
}

/// Send what's batched on every fan-out worker (call after the fan-out).
/// The calling thread too: a small fan-out (a few players) runs on it, not on
/// the pool, and its batch would otherwise wait until BATCH clients piled up.
pub fn flush_workers(stats: &NetStats) {
    TX.with(|tx| tx.borrow_mut().flush_all(stats));
    rayon::broadcast(|_| TX.with(|tx| tx.borrow_mut().flush_all(stats)));
}

/// Returns (datagrams dropped, bytes sent). Datagrams the kernel won't take
/// right now are dropped: they're this tick's data, and the reliable ones
/// will be resent.
#[cfg(target_os = "linux")]
fn send_batch(sock: &UdpSocket, q: &[Out]) -> (usize, usize) {
    use std::os::fd::AsRawFd;
    const SOL_UDP: libc::c_int = 17;
    const UDP_SEGMENT: libc::c_int = 103;
    let n = q.len();
    let mut addrs: Vec<libc::sockaddr_in> = Vec::with_capacity(n);
    let mut iovs: Vec<libc::iovec> = Vec::with_capacity(n);
    let mut cmsgs: Vec<[u64; 4]> = vec![[0u64; 4]; n];
    let mut msgs: Vec<libc::mmsghdr> = Vec::with_capacity(n);
    let mut segs = Vec::with_capacity(n);
    for o in q {
        let SocketAddr::V4(v4) = o.addr else { continue };
        addrs.push(libc::sockaddr_in {
            sin_family: libc::AF_INET as libc::sa_family_t,
            sin_port: v4.port().to_be(),
            sin_addr: libc::in_addr { s_addr: u32::from_ne_bytes(v4.ip().octets()) },
            sin_zero: [0; 8],
        });
        iovs.push(libc::iovec { iov_base: o.buf.as_ptr() as *mut _, iov_len: o.buf.len() });
        segs.push(o.segs);
    }
    for i in 0..iovs.len() {
        let mut h: libc::msghdr = unsafe { std::mem::zeroed() };
        h.msg_name = &mut addrs[i] as *mut _ as *mut _;
        h.msg_namelen = std::mem::size_of::<libc::sockaddr_in>() as libc::socklen_t;
        h.msg_iov = &mut iovs[i];
        h.msg_iovlen = 1;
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
    let (mut done, mut bytes) = (0usize, 0usize);
    while done < msgs.len() {
        let r = unsafe { libc::sendmmsg(sock.as_raw_fd(), msgs[done..].as_mut_ptr(), (msgs.len() - done) as u32, 0) };
        if r <= 0 {
            if std::io::Error::last_os_error().kind() == ErrorKind::Interrupted {
                continue;
            }
            break;
        }
        for m in &msgs[done..done + r as usize] {
            bytes += m.msg_len as usize;
        }
        done += r as usize;
    }
    (segs[done..].iter().sum(), bytes)
}

#[cfg(not(target_os = "linux"))]
fn send_batch(sock: &UdpSocket, q: &[Out]) -> (usize, usize) {
    let (mut dropped, mut bytes) = (0, 0);
    for o in q {
        for d in o.buf.chunks(DGRAM_MAX) {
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
        self.buf.resize(self.start + DGRAM_MAX, 0);
        self.open();
    }
    fn rel(&mut self, seq: u32, body: &[u8]) {
        if REL_HDR + body.len() > self.room() && self.has_content() {
            self.next();
        }
        put_rel(&mut self.buf, seq, body);
        self.n += 1;
    }
    /// STATE records written straight from the world's encoded records,
    /// split into frames that fill each datagram (no staging copy).
    fn states(&mut self, tick: u32, sends: &[u32], recs: &[[u8; tide::proto::STATE_RECORD]]) {
        const STATE_HDR: usize = 3 + 4 + 2;
        let mut rest = sends;
        while !rest.is_empty() {
            let fit = self.room().saturating_sub(STATE_HDR) / tide::proto::STATE_RECORD;
            if fit == 0 {
                self.next();
                continue;
            }
            let k = fit.min(rest.len());
            let body = 1 + 4 + 2 + k * tide::proto::STATE_RECORD;
            self.buf.extend_from_slice(&(body as u16).to_le_bytes());
            self.buf.push(tide::proto::S_STATE);
            self.buf.extend_from_slice(&tick.to_le_bytes());
            self.buf.extend_from_slice(&(k as u16).to_le_bytes());
            // size once, then fixed-size copies (no per-record capacity check)
            let at = self.buf.len();
            self.buf.resize(at + k * tide::proto::STATE_RECORD, 0);
            for (dst, &q) in self.buf[at..].chunks_exact_mut(tide::proto::STATE_RECORD).zip(&rest[..k]) {
                dst.copy_from_slice(&recs[q as usize]);
            }
            rest = &rest[k..];
        }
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
/// `states` (who to send, and every player's encoded record) go out as STATE
/// frames ahead of the other unreliable frames.
#[allow(clippy::too_many_arguments)]
pub fn send_tick(
    s: &Session,
    events: &[u8],
    bcast: &[Arc<Vec<u8>>],
    rel: &[u8],
    states: (&[u32], &[[u8; tide::proto::STATE_RECORD]]),
    unrel: &[u8],
    tick: u32,
    stats: &NetStats,
) -> u64 {
    let mut st = s.st.lock().unwrap();
    let st = &mut *st;
    let add = |st: &mut SessState, body: Body| {
        st.out_bytes += body.bytes().len();
        let seq = st.next_seq;
        st.next_seq += 1;
        st.out.push_back(RelOut { seq, body, sent_tick: NEVER });
    };
    split_frames(events, |c| add(st, Body::Own(c.to_vec())));
    for b in bcast {
        add(st, Body::Shared(b.clone()));
    }
    split_frames(rel, |c| add(st, Body::Own(c.to_vec())));
    if st.out_bytes > MAX_BACKLOG {
        // the client stopped acking: drop it
        stats.slow_kicks.fetch_add(1, Ordering::Relaxed);
        s.kill.store(true, Ordering::Relaxed);
        return 0;
    }
    let hdr = (s.id, st.recv_next, tick, st.next_seq);
    TX.with(|tx| {
        let tx = &mut *tx.borrow_mut();
        let mut pk = Packer::new(tx.buf(), hdr);
        for m in st.out.iter_mut() {
            if m.sent_tick != NEVER && tick.wrapping_sub(m.sent_tick) < RESEND_TICKS {
                continue;
            }
            pk.rel(m.seq, m.body.bytes());
            m.sent_tick = tick;
        }
        pk.states(tick, states.0, states.1);
        pk.unrel(unrel);
        let (buf, segs) = pk.finish();
        let total = buf.len() as u64;
        if segs <= MAX_SEGS {
            tx.push(s.sock, Out { sock: s.sock, addr: s.addr, buf, segs }, stats);
        } else {
            // too many segments for one message: send in slices
            for chunk in buf.chunks(MAX_SEGS * DGRAM_MAX) {
                let segs = chunk.len().div_ceil(DGRAM_MAX);
                let mut b = tx.buf();
                b.extend_from_slice(chunk);
                tx.push(s.sock, Out { sock: s.sock, addr: s.addr, buf: b, segs }, stats);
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
