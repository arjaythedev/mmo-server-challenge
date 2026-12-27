//! UDP transport (see `sonar::udp` for the wire format).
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
use std::os::fd::AsRawFd;
use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use sonar::proto::{for_each_frame, parse_client};
use sonar::udp::*;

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
    /// a tick's packed datagrams (every segment full size) kept back by load shedding, to go out
    /// ahead of the next tick's in the same message: (bytes, datagrams)
    held: Option<(Vec<u8>, usize)>,
}

/// Load shedding (see `set_shed`): per mille of viewers whose tick message is held back one tick.
static SHED: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
/// Buffers for held ticks, recycled (a held tick is a few KB; nothing is allocated once warm).
static HELD_POOL: Mutex<Vec<Vec<u8>>> = Mutex::new(Vec::new());

/// Set by the tick loop from how far behind schedule the tick started: that share of viewers
/// (per mille) gets its tick message held back to ride with the next tick's. A sendmmsg message
/// costs the kernel far more than the bytes in it (about 10 us on the lab box, whatever its size),
/// so when the server runs behind, merging a tick pair into one message buys back time at the cost of
/// one tick of delay for those viewers, bounded because no viewer is held two ticks running.
/// `SONAR_SHED=N` pins the value (testing).
pub fn set_shed(permille: u32) {
    static FORCED: OnceLock<Option<u32>> = OnceLock::new();
    let f = FORCED.get_or_init(|| std::env::var("SONAR_SHED").ok().and_then(|s| s.parse().ok()));
    SHED.store(f.unwrap_or(permille).min(1000), Ordering::Relaxed);
}

/// Start loading a session's lock and send state (the fan-out visits sessions in grid order, at random).
#[inline(always)]
pub fn prefetch_session(s: &Session) {
    let p = s as *const Session as *const u8;
    crate::game::prefetch(p);
    crate::game::prefetch(p.wrapping_add(64));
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

/// Sender threads (when `--senders N` > 0): fan-out workers hand finished
/// batches to these instead of calling sendmmsg themselves, so the kernel's
/// send work overlaps with building. One bounded channel per thread (the array
/// is allocated once, a send never allocates); a socket always uses the same
/// thread, so a client's datagrams stay in order. When a channel is full (the
/// kernel can't take the bytes as fast as the tick makes them) the worker
/// sends inline instead: that slows the tick a little but keeps memory flat
/// and avoids a spiral.
static SENDERS: OnceLock<Vec<std::sync::mpsc::SyncSender<Box<Batch>>>> = OnceLock::new();
/// Batches the senders have finished with, for the fan-out workers to reuse.
static FREE: Mutex<Vec<Box<Batch>>> = Mutex::new(Vec::new());
/// Slots per sender channel (SONAR_CHAN overrides).
fn chan_cap() -> usize {
    static V: OnceLock<usize> = OnceLock::new();
    *V.get_or_init(|| std::env::var("SONAR_CHAN").ok().and_then(|s| s.parse().ok()).unwrap_or(64).clamp(1, 4096))
}

pub fn start(bind: &str, ports: std::ops::Range<u16>, senders: usize, stats: Arc<NetStats>) -> std::io::Result<Vec<Arc<IoHandle>>> {
    if std::env::var("SONAR_GSO").is_ok_and(|v| v == "0") {
        GSO_OFF.store(true, Ordering::Relaxed);
    }
    epoch();
    spawn_senders(senders, &stats)?;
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
    let mut handles = Vec::new();
    // Paced receive: a few threads each own several ports and sweep them with big recvmmsg
    // batches every rx_pace(), instead of one event-driven thread (and wakeup) per port.
    let nthreads = rx_threads().min(clones.len()).max(1);
    let mut groups: Vec<Vec<(usize, MioUdp)>> = (0..nthreads).map(|_| Vec::new()).collect();
    for (i, s) in clones.into_iter().enumerate() {
        groups[i % nthreads].push((i, MioUdp::from_std(s)));
    }
    for (t, socks) in groups.into_iter().enumerate() {
        // the poll only hosts the waker the game thread pokes once per tick
        let poll = Poll::new()?;
        let waker = Waker::new(poll.registry(), Token(usize::MAX))?;
        let h = Arc::new(IoHandle::new(waker));
        handles.push(h.clone());
        let (st, secret) = (stats.clone(), secret.clone());
        std::thread::Builder::new()
            .name(format!("udp-rx{t}"))
            .spawn(move || IoThread::new(socks, h, st, secret).run(poll))?;
    }
    Ok(handles)
}

/// Start `senders` sender threads (0 = fan-out workers send inline).
pub fn spawn_senders(senders: usize, stats: &Arc<NetStats>) -> std::io::Result<()> {
    if senders == 0 {
        return Ok(());
    }
    let mut txs = Vec::new();
    for i in 0..senders {
        let (tx, rx) = std::sync::mpsc::sync_channel::<Box<Batch>>(chan_cap());
        txs.push(tx);
        let st = stats.clone();
        std::thread::Builder::new().name(format!("udp-send-{i}")).spawn(move || {
            // SONAR_SEND_NICE=N: sender threads yield cores to the tick-critical threads when the box is full
            #[cfg(target_os = "linux")]
            if let Some(n) = std::env::var("SONAR_SEND_NICE").ok().and_then(|s| s.parse::<i32>().ok()) {
                unsafe { libc::setpriority(libc::PRIO_PROCESS, libc::syscall(libc::SYS_gettid) as libc::id_t, n) };
            }
            for mut b in rx {
                let (dropped, bytes) = send_batch(&sockets()[b.sock], &mut b);
                st.bytes_out.fetch_add(bytes as u64, Ordering::Relaxed);
                if dropped > 0 {
                    st.tx_drops.fetch_add(dropped as u64, Ordering::Relaxed);
                }
                b.reset();
                let mut f = FREE.lock().unwrap();
                if f.len() < 1024 {
                    f.push(b);
                }
            }
        })?;
    }
    let _ = SENDERS.set(txs);
    Ok(())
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

struct Local {
    s: Arc<Session>,
    conn: u32,
    nonce: u64,
    last_rx: Instant,
    msgs: u32,
    bytes: usize,
}

/// Receive threads (SONAR_RX_THREADS, default 2) and the gap between their sweeps of all
/// their ports (SONAR_RX_PACE_US, default 2000). Inputs wait at most one sweep: far under the
/// 100 ms input-latency limit, and the thread sleeps instead of waking per datagram.
fn rx_threads() -> usize {
    static V: OnceLock<usize> = OnceLock::new();
    *V.get_or_init(|| std::env::var("SONAR_RX_THREADS").ok().and_then(|s| s.parse().ok()).unwrap_or(2))
}
fn rx_pace() -> Duration {
    static V: OnceLock<u64> = OnceLock::new();
    Duration::from_micros(*V.get_or_init(|| std::env::var("SONAR_RX_PACE_US").ok().and_then(|s| s.parse().ok()).unwrap_or(2000)))
}

/// Datagrams per recvmmsg, and the buffer for each (clients send far less than this).
const RX_BATCH: usize = 512;
const RX_SZ: usize = 2048;

/// Preallocated recvmmsg state: buffers, iovecs, source addresses, headers.
struct RxBatch {
    bufs: Vec<u8>,
    iovs: Vec<libc::iovec>,
    names: Vec<libc::sockaddr_storage>,
    msgs: Vec<libc::mmsghdr>,
}

impl RxBatch {
    fn new() -> Self {
        let mut b = RxBatch {
            bufs: vec![0u8; RX_BATCH * RX_SZ],
            iovs: Vec::with_capacity(RX_BATCH),
            names: vec![unsafe { std::mem::zeroed() }; RX_BATCH],
            msgs: Vec::with_capacity(RX_BATCH),
        };
        for i in 0..RX_BATCH {
            b.iovs.push(libc::iovec { iov_base: b.bufs[i * RX_SZ..].as_mut_ptr() as *mut _, iov_len: RX_SZ });
        }
        for i in 0..RX_BATCH {
            let mut h: libc::msghdr = unsafe { std::mem::zeroed() };
            h.msg_iov = &mut b.iovs[i];
            h.msg_iovlen = 1;
            h.msg_name = &mut b.names[i] as *mut _ as *mut _;
            h.msg_namelen = std::mem::size_of::<libc::sockaddr_storage>() as libc::socklen_t;
            b.msgs.push(libc::mmsghdr { msg_hdr: h, msg_len: 0 });
        }
        b
    }
    /// Receive up to RX_BATCH datagrams without blocking; the count, or -1 (errno set).
    fn recv(&mut self, fd: std::os::fd::RawFd) -> isize {
        for m in self.msgs.iter_mut() {
            m.msg_hdr.msg_namelen = std::mem::size_of::<libc::sockaddr_storage>() as libc::socklen_t;
        }
        unsafe { libc::recvmmsg(fd, self.msgs.as_mut_ptr(), RX_BATCH as u32, libc::MSG_DONTWAIT, std::ptr::null_mut()) as isize }
    }
    /// Source of datagram i.
    fn addr(&self, i: usize) -> Option<SocketAddr> {
        let n = &self.names[i];
        match n.ss_family as libc::c_int {
            libc::AF_INET => {
                let a = unsafe { &*(n as *const _ as *const libc::sockaddr_in) };
                Some(SocketAddr::from((a.sin_addr.s_addr.to_ne_bytes(), u16::from_be(a.sin_port))))
            }
            libc::AF_INET6 => {
                let a = unsafe { &*(n as *const _ as *const libc::sockaddr_in6) };
                Some(SocketAddr::V6(std::net::SocketAddrV6::new(
                    std::net::Ipv6Addr::from(a.sin6_addr.s6_addr),
                    u16::from_be(a.sin6_port),
                    a.sin6_flowinfo,
                    a.sin6_scope_id,
                )))
            }
            _ => None,
        }
    }
}

struct IoThread {
    /// the ports this thread sweeps: (socket index, socket)
    socks: Vec<(usize, MioUdp)>,
    /// the one being served right now
    cur: usize,
    h: Arc<IoHandle>,
    stats: Arc<NetStats>,
    secret: RandomState,
    sessions: HashMap<SocketAddr, Local>,
    inbox: Vec<NetEv>,
    t0: Instant,
}

impl IoThread {
    fn new(socks: Vec<(usize, MioUdp)>, h: Arc<IoHandle>, stats: Arc<NetStats>, secret: RandomState) -> Self {
        IoThread { socks, cur: 0, h, stats, secret, sessions: HashMap::new(), inbox: Vec::new(), t0: Instant::now() }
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
        let _ = self.socks[self.cur].1.send_to(d, addr);
    }

    fn run(mut self, mut poll: Poll) {
        let mut rx = RxBatch::new();
        // pace 0 (SONAR_RX_PACE_US=0): event-driven, the way every port had its own thread before
        let event_driven = rx_pace().is_zero();
        let mut events = Events::with_capacity(64);
        if event_driven {
            for (k, s) in self.socks.iter_mut().enumerate() {
                let _ = poll.registry().register(&mut s.1, Token(k), Interest::READABLE);
            }
        }
        let mut last_sweep = Instant::now();
        let pace = rx_pace();
        let mut next = Instant::now();
        if !event_driven {
            self.h.set_paced(std::thread::current());
        }
        loop {
            // absolute deadlines: a slow sweep doesn't push the next ones later
            if event_driven {
                let _ = poll.poll(&mut events, Some(Duration::from_millis(20)));
            } else {
                next += pace;
                loop {
                    let now = Instant::now();
                    if now >= next {
                        next = now;
                        break;
                    }
                    if self.h.sweep_pending() {
                        break; // the tick is about to start: sweep now, the next paced sweep stays on schedule
                    }
                    std::thread::park_timeout(next - now);
                }
            }
            let req = self.h.sweep_requested();
            if self.h.take_flush() {
                // a new tick: new rate-limit window
                for l in self.sessions.values_mut() {
                    l.msgs = 0;
                    l.bytes = 0;
                }
            }
            // every port in turn, up to RX_BATCH datagrams per syscall (the sockets are non-blocking)
            for p in 0..self.socks.len() {
              self.cur = p;
              loop {
                let n = rx.recv(self.socks[p].1.as_raw_fd());
                if n < 0 {
                    match std::io::Error::last_os_error().kind() {
                        ErrorKind::Interrupted => continue,
                        _ => break, // WouldBlock, or e.g. ICMP unreachable reported on a later recv
                    }
                }
                let n = n as usize;
                let mut bytes = 0u64;
                for i in 0..n {
                    let len = rx.msgs[i].msg_len as usize;
                    bytes += len as u64;
                    if let Some(addr) = rx.addr(i) {
                        self.on_datagram(&rx.bufs[i * RX_SZ..i * RX_SZ + len.min(RX_SZ)], addr);
                    }
                }
                self.stats.bytes_in.fetch_add(bytes, Ordering::Relaxed);
                if n < RX_BATCH {
                    break;
                }
              }
            }
            let now = Instant::now();
            if now - last_sweep >= Duration::from_millis(50) {
                last_sweep = now;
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
                let n = self.inbox.iter().filter(|e| matches!(e, NetEv::Msg { .. })).count() as u64;
                self.h.all_msgs.fetch_add(n, Ordering::Relaxed);
                if req != self.h.sweep_done.load(Ordering::Relaxed) {
                    self.h.sync_msgs.fetch_add(n, Ordering::Relaxed);
                }
                self.h.inbox.lock().unwrap().append(&mut self.inbox);
            }
            self.h.sweep_finished(req);
        }
    }

    fn close(&mut self, addr: SocketAddr, say_bye: bool) {
        if let Some(l) = self.sessions.remove(&addr) {
            if say_bye {
                // say it from the port the client talks to
                if let Some(p) = self.socks.iter().position(|s| s.0 == l.s.sock) {
                    self.cur = p;
                }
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
                    sock: self.socks[self.cur].0,
                    kill: AtomicBool::new(false),
                    st: Mutex::new(SessState { next_seq: 1, recv_next: 1, ..Default::default() }),
                });
                self.sessions.insert(addr, Local { s: s.clone(), conn, nonce, last_rx: Instant::now(), msgs: 0, bytes: 0 });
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
                l.last_rx = Instant::now();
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
// sendmmsg then batches a few clients per system call. Batches are small
// (BATCH clients, BATCH_BYTES bytes) so egress leaves steadily while the
// workers are still building, not in a burst at the end of the tick, and
// every batch is a recycled object: nothing is allocated per tick.
//
// GSO fallback: if the kernel (or the NIC path) refuses UDP_SEGMENT
// (EINVAL, EOPNOTSUPP, EIO, EMSGSIZE) GSO is switched off for the process and
// the same segments go out as one message each.

thread_local! {
    static TX: RefCell<Tx> = RefCell::new(Tx::default());
}

/// Set once the kernel has refused UDP_SEGMENT (or `SONAR_GSO=0`).
static GSO_OFF: AtomicBool = AtomicBool::new(false);
/// Consecutive GSO messages the kernel refused where the plain retry worked.
static GSO_STRIKES: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
/// After this many in a row GSO is blamed and switched off for the process.
const GSO_STRIKE_LIMIT: u32 = 8;

/// Clients per sendmmsg.
fn batch_clients() -> usize {
    static V: OnceLock<usize> = OnceLock::new();
    *V.get_or_init(|| std::env::var("SONAR_BATCH").ok().and_then(|s| s.parse().ok()).unwrap_or(16).clamp(1, 64))
}
/// A batch is also sent once it holds this many bytes, so a run of crowd
/// viewers (tens of KB each) can't turn one call into a burst.
fn batch_bytes() -> usize {
    static V: OnceLock<usize> = OnceLock::new();
    *V.get_or_init(|| std::env::var("SONAR_BATCH_KB").ok().and_then(|s| s.parse::<usize>().ok()).unwrap_or(48) << 10)
}
/// UDP GSO allows at most 64 segments (and 64 KB) per message.
const MAX_SEGS: usize = 40;
/// Extra entries a batch is sized for, for a client split over several messages.
const SLACK: usize = 8;

/// One message: `segs` datagrams of DGRAM_MAX bytes (the last may be shorter)
/// at `bufs[buf][off..off + len]`.
struct Ent {
    buf: usize,
    off: usize,
    len: usize,
    segs: usize,
    addr: SocketAddr,
    /// the session and tick it carries (the replay's jitter model, `PHASE`)
    id: u32,
    tick: u32,
}

/// Send-time scratch: the kernel structures for one sendmmsg run. Kept in the
/// batch so rebuilding them never allocates once warm.
#[derive(Default)]
struct Scratch {
    addrs: Vec<libc::sockaddr_in>,
    iovs: Vec<libc::iovec>,
    cmsgs: Vec<[u64; 4]>,
    msgs: Vec<libc::mmsghdr>,
    /// per message: (entry it belongs to, datagrams it carries)
    meta: Vec<(u32, u32)>,
}

/// Up to `batch_clients()` clients' packed ticks for one socket.
#[derive(Default)]
pub struct Batch {
    sock: usize,
    bufs: Vec<Vec<u8>>,
    nbuf: usize,
    ents: Vec<Ent>,
    bytes: usize,
    sc: Scratch,
}

// The raw pointers in `Scratch` only live inside one `send_batch` call.
unsafe impl Send for Batch {}

impl Batch {
    fn reset(&mut self) {
        self.nbuf = 0;
        self.ents.clear();
        self.bytes = 0;
    }
    /// A cleared buffer to pack the next client into.
    fn take_buf(&mut self) -> Vec<u8> {
        if self.nbuf == self.bufs.len() {
            self.bufs.push(Vec::with_capacity(4 * DGRAM_MAX));
        }
        let mut b = std::mem::take(&mut self.bufs[self.nbuf]);
        b.clear();
        b
    }
    /// Return a buffer from `take_buf` that wasn't used.
    fn give_back(&mut self, buf: Vec<u8>) {
        self.bufs[self.nbuf] = buf;
    }
    /// Add a client's packed buffer, split into messages of at most MAX_SEGS.
    fn put(&mut self, buf: Vec<u8>, addr: SocketAddr, mut segs: usize, id: u32, tick: u32) {
        let idx = self.nbuf;
        self.nbuf += 1;
        self.bytes += buf.len();
        let mut off = 0;
        // never dropped: a client with more segments than SLACK entries just makes a longer batch
        while segs > 0 {
            let k = segs.min(MAX_SEGS);
            let len = (k * DGRAM_MAX).min(buf.len() - off);
            self.ents.push(Ent { buf: idx, off, len, segs: k, addr, id, tick });
            off += k * DGRAM_MAX;
            segs -= k;
        }
        self.bufs[idx] = buf;
    }
    fn full(&self) -> bool {
        self.ents.len() >= batch_clients() || self.bytes >= batch_bytes()
    }
}

#[derive(Default)]
struct Tx {
    /// the batch being filled, per socket
    queues: Vec<Option<Box<Batch>>>,
    pool: Vec<Box<Batch>>,
}

impl Tx {
    fn batch(&mut self, sock: usize) -> &mut Batch {
        if self.queues.len() <= sock {
            self.queues.resize_with(sock + 1, || None);
        }
        if self.queues[sock].is_none() {
            if self.pool.is_empty() {
                let mut f = FREE.lock().unwrap();
                let n = f.len().min(4);
                let at = f.len() - n;
                self.pool.extend(f.drain(at..));
            }
            let mut b = self.pool.pop().unwrap_or_default();
            b.sock = sock;
            self.queues[sock] = Some(b);
        }
        self.queues[sock].as_mut().unwrap()
    }
    fn flush_one(&mut self, sock: usize, stats: &NetStats) {
        let Some(mut b) = self.queues.get_mut(sock).and_then(|q| q.take()) else { return };
        if b.ents.is_empty() {
            b.reset();
            self.pool.push(b);
            return;
        }
        TX_DGRAMS.fetch_add(b.ents.iter().map(|e| e.segs as u64).sum(), Ordering::Relaxed);
        if SINK_COUNT.load(Ordering::Relaxed) {
            // replay `count` sink: packed, not sent
            note_phase(&b);
            stats.bytes_out.fetch_add(b.bytes as u64, Ordering::Relaxed);
            b.reset();
            if self.pool.len() < 64 {
                self.pool.push(b);
            }
            return;
        }
        let b = match SENDERS.get() {
            Some(senders) => match senders[sock % senders.len()].try_send(b) {
                Ok(()) => return,
                Err(std::sync::mpsc::TrySendError::Full(b) | std::sync::mpsc::TrySendError::Disconnected(b)) => b,
            },
            None => b,
        };
        let mut b = b;
        let t = crate::game::prof_start_all();
        let (dropped, bytes) = send_batch(&sockets()[sock], &mut b);
        crate::game::prof_add_all(crate::game::P_SENDMMSG, t);
        stats.bytes_out.fetch_add(bytes as u64, Ordering::Relaxed);
        if dropped > 0 {
            stats.tx_drops.fetch_add(dropped as u64, Ordering::Relaxed);
        }
        b.reset();
        if self.pool.len() < 64 {
            self.pool.push(b);
        }
    }
    fn flush_all(&mut self, stats: &NetStats) {
        for s in 0..self.queues.len() {
            self.flush_one(s, stats);
        }
    }
}

/// Send what this thread has batched (a fan-out worker calls this when it
/// has no more clients to build).
pub fn flush_local(stats: &NetStats) {
    TX.with(|tx| tx.borrow_mut().flush_all(stats));
}

// ---- egress profile: per-call burst sizes (SONAR_PROF=1) and the width of
// the send window within the tick (always on: two atomics per call).

const NB: usize = 9;
static BURST_CALLS: [AtomicU64; NB] = [const { AtomicU64::new(0) }; NB];
static BURST_BYTES: [AtomicU64; NB] = [const { AtomicU64::new(0) }; NB];
static T0_NS: AtomicU64 = AtomicU64::new(0);
static WIN_FIRST: AtomicU64 = AtomicU64::new(u64::MAX);
static WIN_LAST: AtomicU64 = AtomicU64::new(0);
static WIN_SUM: [AtomicU64; 4] = [const { AtomicU64::new(0) }; 4]; // first, last, max last, ticks

/// Replay jitter model (`replay --jitter`): per session id, four tick slots (tick % 4) holding when
/// that tick's message went to the kernel (ns since `epoch`; with the count sink, when it was
/// packed). Never set in the server, so the cost there is one load per batch.
pub static PHASE: OnceLock<Box<[AtomicU64]>> = OnceLock::new();

fn note_phase(b: &Batch) {
    if let Some(ph) = PHASE.get() {
        let t = now_ns();
        for e in &b.ents {
            if let Some(slot) = ph.get(e.id as usize * 4 + (e.tick & 3) as usize) {
                slot.store(t, Ordering::Relaxed);
            }
        }
    }
}

/// `t` as nanoseconds on the send clock (`PHASE`).
pub fn instant_ns(t: Instant) -> u64 {
    t.saturating_duration_since(epoch()).as_nanos() as u64
}

fn epoch() -> Instant {
    static E: OnceLock<Instant> = OnceLock::new();
    *E.get_or_init(Instant::now)
}
fn now_ns() -> u64 {
    epoch().elapsed().as_nanos() as u64
}

/// Call once at the start of each tick's fan-out: closes the previous tick's
/// send window and starts a new one.
pub fn tick_begin() {
    let (f, l) = (WIN_FIRST.swap(u64::MAX, Ordering::Relaxed), WIN_LAST.swap(0, Ordering::Relaxed));
    if l > 0 && f != u64::MAX {
        let t0 = T0_NS.load(Ordering::Relaxed);
        WIN_SUM[0].fetch_add(f.saturating_sub(t0), Ordering::Relaxed);
        WIN_SUM[1].fetch_add(l.saturating_sub(t0), Ordering::Relaxed);
        WIN_SUM[2].fetch_max(l.saturating_sub(t0), Ordering::Relaxed);
        WIN_SUM[3].fetch_add(1, Ordering::Relaxed);
    }
    T0_NS.store(now_ns(), Ordering::Relaxed);
}

/// SONAR_PROF=1: normal equations of thread-CPU ns of a sendmmsg call against
/// [1, messages, datagrams, KB], solved in `egress_report` (what a call costs per
/// message, per datagram and per KB).
static REG: Mutex<[f64; 20]> = Mutex::new([0.0; 20]);
fn reg_add(ns: u64, msgs: usize, dgs: usize, bytes: usize) {
    let x = [1.0, msgs as f64, dgs as f64, bytes as f64 / 1024.0];
    let mut g = REG.lock().unwrap();
    for i in 0..4 {
        for j in 0..4 {
            g[i * 4 + j] += x[i] * x[j];
        }
        g[16 + i] += x[i] * ns as f64;
    }
}
fn reg_solve() -> Option<[f64; 4]> {
    let mut g = REG.lock().unwrap();
    let mut a = [[0.0f64; 5]; 4];
    for i in 0..4 {
        for j in 0..4 {
            a[i][j] = g[i * 4 + j];
        }
        a[i][4] = g[16 + i];
    }
    *g = [0.0; 20];
    for c in 0..4 {
        let p = (c..4).max_by(|&i, &j| a[i][c].abs().partial_cmp(&a[j][c].abs()).unwrap())?;
        a.swap(c, p);
        if a[c][c].abs() < 1e-9 {
            return None;
        }
        for r in 0..4 {
            if r != c {
                let f = a[r][c] / a[c][c];
                for k in c..5 {
                    a[r][k] -= f * a[c][k];
                }
            }
        }
    }
    Some([a[0][4] / a[0][0], a[1][4] / a[1][1], a[2][4] / a[2][2], a[3][4] / a[3][3]])
}

fn note_call(t_start: u64, t_end: u64, bytes: usize) {
    WIN_FIRST.fetch_min(t_start, Ordering::Relaxed);
    WIN_LAST.fetch_max(t_end, Ordering::Relaxed);
    if crate::game::prof_on() {
        let k = (bytes.max(1).div_ceil(1024)).next_power_of_two().trailing_zeros() as usize;
        BURST_CALLS[k.min(NB - 1)].fetch_add(1, Ordering::Relaxed);
        BURST_BYTES[k.min(NB - 1)].fetch_add(bytes as u64, Ordering::Relaxed);
    }
}

/// One report line: where in the tick the first and last datagrams left (ms
/// after the fan-out began; mean and worst last), and with SONAR_PROF=1 the
/// per-sendmmsg size histogram. Resets the counters.
pub fn egress_report(ticks: u64) -> String {
    let n = WIN_SUM[3].swap(0, Ordering::Relaxed).max(1) as f64;
    let ms = |i: usize| WIN_SUM[i].swap(0, Ordering::Relaxed) as f64 / 1e6;
    let mut s = format!("  egress: window first {:.1} ms last {:.1} ms (worst last {:.1} ms)", ms(0) / n, ms(1) / n, ms(2));
    if crate::game::prof_on() {
        let t = ticks.max(1) as f64;
        let calls: Vec<u64> = BURST_CALLS.iter().map(|c| c.swap(0, Ordering::Relaxed)).collect();
        let bytes: Vec<u64> = BURST_BYTES.iter().map(|c| c.swap(0, Ordering::Relaxed)).collect();
        let total: u64 = calls.iter().sum();
        s += &format!(" | sendmmsg/tick {:.0}, avg {:.1} KB | calls by size (<=1,2,4,..,>=256 KB):", total as f64 / t, bytes.iter().sum::<u64>() as f64 / total.max(1) as f64 / 1024.0);
        for c in &calls {
            s += &format!(" {:.0}", *c as f64 / t);
        }
        if let Some(r) = reg_solve() {
            s += &format!(" | sendmmsg cpu fit: {:.1} us/call + {:.2} us/msg + {:.2} us/datagram + {:.3} us/KB", r[0] / 1e3, r[1] / 1e3, r[2] / 1e3, r[3] / 1e3);
        }
    }
    s
}

/// Returns (datagrams dropped, bytes sent). Datagrams the kernel won't take
/// right now are dropped: they're this tick's data, and the reliable ones
/// will be resent.
#[cfg(target_os = "linux")]
fn send_batch(sock: &UdpSocket, b: &mut Batch) -> (usize, usize) {
    let mut sc = std::mem::take(&mut b.sc);
    let r = send_with(sock, b, &mut sc);
    b.sc = sc;
    r
}

#[cfg(target_os = "linux")]
fn send_with(sock: &UdpSocket, b: &Batch, sc: &mut Scratch) -> (usize, usize) {
    use std::os::fd::AsRawFd;
    let t_start = now_ns();
    let mut from = 0usize;
    let (mut dropped, mut bytes) = (0usize, 0usize);
    'outer: loop {
        let gso = !GSO_OFF.load(Ordering::Relaxed);
        build_msgs(b, sc, from, b.ents.len(), gso);
        let mut done = 0usize;
        while done < sc.msgs.len() {
            let tp = crate::game::prof_start_all();
            let r = sys_sendmmsg(sock.as_raw_fd(), &mut sc.msgs[done..]);
            if let (Some(t0), true) = (tp, r > 0) {
                let k = r as usize;
                let dgs: usize = sc.meta[done..done + k].iter().map(|m| m.1 as usize).sum();
                let by: usize = sc.msgs[done..done + k].iter().map(|m| m.msg_len as usize).sum();
                reg_add(crate::game::thread_ns() - t0, k, dgs, by);
            }
            if r > 0 {
                let is_gso = !sc.msgs[done].msg_hdr.msg_control.is_null();
                for m in &sc.msgs[done..done + r as usize] {
                    bytes += m.msg_len as usize;
                }
                done += r as usize;
                if is_gso && GSO_STRIKES.load(Ordering::Relaxed) != 0 {
                    GSO_STRIKES.store(0, Ordering::Relaxed);
                }
                continue;
            }
            let e = std::io::Error::last_os_error();
            let was_gso = gso && !sc.msgs[done].msg_hdr.msg_control.is_null();
            match e.raw_os_error() {
                Some(libc::EINTR) => continue,
                Some(libc::EAGAIN) | Some(libc::ENOBUFS) | Some(libc::ENOMEM) => break, // buffer full: drop the rest
                Some(libc::EOPNOTSUPP) | Some(libc::ENOPROTOOPT) if was_gso => {
                    // the kernel has no UDP_SEGMENT for this socket: same segments, one message each, from now on
                    if !GSO_OFF.swap(true, Ordering::Relaxed) {
                        eprintln!("udp: UDP_SEGMENT unsupported ({e}); falling back to one message per datagram");
                    }
                    from = sc.meta[done].0 as usize;
                    continue 'outer;
                }
                Some(libc::EINVAL) | Some(libc::EMSGSIZE) | Some(libc::EIO) if was_gso => {
                    // maybe just this client's route: send this one message as plain datagrams.
                    // If that works over and over where GSO keeps failing, GSO is the problem.
                    let ei = sc.meta[done].0 as usize;
                    build_msgs(b, sc, ei, ei + 1, false);
                    let (mut ok, mut n) = (true, 0usize);
                    while n < sc.msgs.len() {
                        let r = sys_sendmmsg(sock.as_raw_fd(), &mut sc.msgs[n..]);
                        if r > 0 {
                            for m in &sc.msgs[n..n + r as usize] {
                                bytes += m.msg_len as usize;
                            }
                            n += r as usize;
                        } else if std::io::Error::last_os_error().kind() != ErrorKind::Interrupted {
                            ok = false;
                            break;
                        }
                    }
                    if ok {
                        if GSO_STRIKES.fetch_add(1, Ordering::Relaxed) + 1 >= GSO_STRIKE_LIMIT && !GSO_OFF.swap(true, Ordering::Relaxed) {
                            eprintln!("udp: UDP_SEGMENT keeps failing ({e}) where plain sends work; switching it off");
                        }
                    } else {
                        dropped += b.ents[ei].segs - n.min(b.ents[ei].segs);
                    }
                    from = ei + 1;
                    continue 'outer;
                }
                _ => {
                    // this client's message is bad (e.g. a stale route): skip it, send the rest
                    dropped += sc.meta[done].1 as usize;
                    done += 1;
                }
            }
        }
        for m in &sc.meta[done.min(sc.meta.len())..] {
            dropped += m.1 as usize;
        }
        break;
    }
    note_call(t_start, now_ns(), bytes);
    note_phase(b);
    (dropped, bytes)
}

/// The syscall (tests can make a GSO message fail with a chosen errno).
#[cfg(target_os = "linux")]
fn sys_sendmmsg(fd: libc::c_int, msgs: &mut [libc::mmsghdr]) -> isize {
    #[cfg(test)]
    {
        let e = tests::SIM_ERRNO.load(Ordering::Relaxed);
        if e != 0 && !msgs[0].msg_hdr.msg_control.is_null() {
            unsafe { *libc::__errno_location() = e };
            return -1;
        }
    }
    unsafe { libc::sendmmsg(fd, msgs.as_mut_ptr(), msgs.len() as u32, 0) as isize }
}

/// Fill `sc` with the messages for entries `from..to`: one per entry (with a
/// UDP_SEGMENT cmsg when it spans several datagrams), or one per datagram.
#[cfg(target_os = "linux")]
fn build_msgs(b: &Batch, sc: &mut Scratch, from: usize, to: usize, gso: bool) {
    const SOL_UDP: libc::c_int = 17;
    const UDP_SEGMENT: libc::c_int = 103;
    sc.addrs.clear();
    sc.iovs.clear();
    sc.cmsgs.clear();
    sc.msgs.clear();
    sc.meta.clear();
    for (ei, e) in b.ents.iter().enumerate().skip(from).take(to.saturating_sub(from)) {
        let SocketAddr::V4(v4) = e.addr else { continue };
        let base = b.bufs[e.buf][e.off..e.off + e.len].as_ptr();
        let sa = libc::sockaddr_in {
            sin_family: libc::AF_INET as libc::sa_family_t,
            sin_port: v4.port().to_be(),
            sin_addr: libc::in_addr { s_addr: u32::from_ne_bytes(v4.ip().octets()) },
            sin_zero: [0; 8],
        };
        if gso || e.segs <= 1 {
            sc.addrs.push(sa);
            sc.iovs.push(libc::iovec { iov_base: base as *mut _, iov_len: e.len });
            sc.meta.push((ei as u32, e.segs as u32));
        } else {
            for k in 0..e.segs {
                let at = k * DGRAM_MAX;
                sc.addrs.push(sa);
                sc.iovs.push(libc::iovec { iov_base: unsafe { base.add(at) } as *mut _, iov_len: (e.len - at).min(DGRAM_MAX) });
                sc.meta.push((ei as u32, 1));
            }
        }
    }
    sc.cmsgs.resize(sc.iovs.len(), [0u64; 4]);
    for i in 0..sc.iovs.len() {
        let mut h: libc::msghdr = unsafe { std::mem::zeroed() };
        h.msg_name = &mut sc.addrs[i] as *mut _ as *mut _;
        h.msg_namelen = std::mem::size_of::<libc::sockaddr_in>() as libc::socklen_t;
        h.msg_iov = &mut sc.iovs[i];
        h.msg_iovlen = 1;
        if gso && sc.meta[i].1 > 1 {
            unsafe {
                h.msg_control = sc.cmsgs[i].as_mut_ptr() as *mut _;
                h.msg_controllen = libc::CMSG_SPACE(2) as _;
                let c = libc::CMSG_FIRSTHDR(&h);
                (*c).cmsg_level = SOL_UDP;
                (*c).cmsg_type = UDP_SEGMENT;
                (*c).cmsg_len = libc::CMSG_LEN(2) as _;
                std::ptr::write_unaligned(libc::CMSG_DATA(c) as *mut u16, DGRAM_MAX as u16);
            }
        }
        sc.msgs.push(libc::mmsghdr { msg_hdr: h, msg_len: 0 });
    }
}

#[cfg(not(target_os = "linux"))]
fn send_batch(sock: &UdpSocket, b: &mut Batch) -> (usize, usize) {
    let (mut dropped, mut bytes) = (0, 0);
    for e in &b.ents {
        for d in b.bufs[e.buf][e.off..e.off + e.len].chunks(DGRAM_MAX) {
            match sock.send_to(d, e.addr) {
                Ok(n) => bytes += n,
                Err(_) => dropped += 1,
            }
        }
    }
    (dropped, bytes)
}

/// A viewer's STATE records: `ranges` of (source, first, end) into the shared
/// blocks (0: all players, 1: the due phase) or, for source 2, into `idx`: record
/// indices into block 0, or into block 1 when tagged with `game::DUE_TAG`.
pub struct StateSrc<'a> {
    pub tick: u32,
    pub srcs: [&'a [[u8; sonar::proto::STATE_RECORD]]; 2],
    pub idx: &'a [u32],
    pub ranges: &'a [(u8, u32, u32)],
}

impl StateSrc<'_> {
    /// The i-th record of source `s` (for source 2, the record `idx[i]` names).
    #[inline]
    pub fn rec(&self, s: u8, i: usize) -> &[u8; sonar::proto::STATE_RECORD] {
        if s == crate::game::SRC_SCRATCH {
            let k = self.idx[i];
            let due = (k & crate::game::DUE_TAG != 0) as usize;
            &self.srcs[due][(k & !crate::game::DUE_TAG) as usize]
        } else {
            &self.srcs[s as usize][i]
        }
    }
}

/// `buf` += the records `ids` name (see `StateSrc`), copied straight from the shared blocks.
#[inline]
fn gather(buf: &mut Vec<u8>, srcs: [&[[u8; sonar::proto::STATE_RECORD]]; 2], ids: &[u32]) {
    const REC: usize = sonar::proto::STATE_RECORD;
    buf.reserve(ids.len() * REC);
    let mut len = buf.len();
    let base = buf.as_mut_ptr();
    for &k in ids {
        let due = (k & crate::game::DUE_TAG != 0) as usize;
        let r: &[u8; REC] = &srcs[due][(k & !crate::game::DUE_TAG) as usize];
        // SAFETY: capacity for ids.len() records was reserved above; r is REC bytes
        unsafe { std::ptr::copy_nonoverlapping(r.as_ptr(), base.add(len), REC) };
        len += REC;
    }
    // SAFETY: every byte below len was written (the old contents, then the records)
    unsafe { buf.set_len(len) };
}

fn close_state(buf: &mut [u8], frame: usize, cnt: usize) {
    let len = buf.len() - frame - 2;
    buf[frame..frame + 2].copy_from_slice(&(len as u16).to_le_bytes());
    buf[frame + 7..frame + 9].copy_from_slice(&(cnt as u16).to_le_bytes());
}

/// Packs one client's tick into DGRAM_MAX-byte segments of one buffer.
struct Packer {
    buf: Vec<u8>,
    /// bytes of earlier datagrams already in `buf` (a held tick): this tick's start after them
    base: usize,
    start: usize, // where the current datagram begins
    nrel_at: usize,
    n: u16,
    segs: usize,
    hdr: (u32, u32, u32, u32),
}

impl Packer {
    fn new(buf: Vec<u8>, hdr: (u32, u32, u32, u32)) -> Self {
        let base = buf.len();
        let mut p = Packer { buf, base, start: 0, nrel_at: 0, n: 0, segs: 0, hdr };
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
            if f[2] == sonar::proto::S_STATE {
                let tick = &f[3..7];
                let mut recs = &f[STATE_HDR..];
                while !recs.is_empty() {
                    let fit = self.room().saturating_sub(STATE_HDR) / sonar::proto::STATE_RECORD;
                    if fit == 0 {
                        self.next();
                        continue;
                    }
                    let k = fit.min(recs.len() / sonar::proto::STATE_RECORD);
                    let body = 1 + 4 + 2 + k * sonar::proto::STATE_RECORD;
                    self.buf.extend_from_slice(&(body as u16).to_le_bytes());
                    self.buf.push(sonar::proto::S_STATE);
                    self.buf.extend_from_slice(tick);
                    self.buf.extend_from_slice(&(k as u16).to_le_bytes());
                    self.buf.extend_from_slice(&recs[..k * sonar::proto::STATE_RECORD]);
                    recs = &recs[k * sonar::proto::STATE_RECORD..];
                }
            } else {
                if self.has_content() {
                    self.next();
                }
                self.buf.extend_from_slice(f);
            }
        }
    }
    /// The viewer's STATE records straight from the shared blocks into
    /// datagrams, as many per frame as fit.
    fn state(&mut self, src: &StateSrc) {
        const REC: usize = sonar::proto::STATE_RECORD;
        const HDR: usize = 3 + 4 + 2;
        let mut frame = usize::MAX;
        let mut cnt = 0usize;
        for &(s, a, b) in src.ranges {
            if s == crate::game::SRC_SCRATCH {
                let mut ids = &src.idx[a as usize..b as usize];
                while !ids.is_empty() {
                    if frame == usize::MAX {
                        if self.room() < HDR + REC {
                            self.next();
                        }
                        frame = self.buf.len();
                        self.buf.extend_from_slice(&[0, 0, sonar::proto::S_STATE]);
                        self.buf.extend_from_slice(&src.tick.to_le_bytes());
                        self.buf.extend_from_slice(&[0, 0]);
                        cnt = 0;
                    }
                    let fit = self.room() / REC;
                    if fit == 0 {
                        close_state(&mut self.buf, frame, cnt);
                        frame = usize::MAX;
                        self.next();
                        continue;
                    }
                    let k = fit.min(ids.len());
                    gather(&mut self.buf, src.srcs, &ids[..k]);
                    cnt += k;
                    ids = &ids[k..];
                }
                continue;
            }
            let mut recs: &[[u8; REC]] = &src.srcs[s as usize][a as usize..b as usize];
            while !recs.is_empty() {
                if frame == usize::MAX {
                    if self.room() < HDR + REC {
                        self.next();
                    }
                    frame = self.buf.len();
                    self.buf.extend_from_slice(&[0, 0, sonar::proto::S_STATE]);
                    self.buf.extend_from_slice(&src.tick.to_le_bytes());
                    self.buf.extend_from_slice(&[0, 0]);
                    cnt = 0;
                }
                let fit = self.room() / REC;
                if fit == 0 {
                    close_state(&mut self.buf, frame, cnt);
                    frame = usize::MAX;
                    self.next();
                    continue;
                }
                let k = fit.min(recs.len());
                self.buf.extend_from_slice(recs[..k].as_flattened());
                cnt += k;
                recs = &recs[k..];
            }
        }
        if frame != usize::MAX {
            close_state(&mut self.buf, frame, cnt);
        }
    }
    fn finish(mut self) -> (Vec<u8>, usize) {
        set_nrel(&mut self.buf, self.nrel_at, self.n);
        // now we know how many datagrams this tick took
        for k in 0..self.segs {
            self.buf[self.base + k * DGRAM_MAX + NSEG_AT] = self.segs as u8;
        }
        (self.buf, self.segs)
    }
}

/// Queue one tick's output for a client and send it: reliable messages
/// (`events`, the shared broadcast chunks, `rel`) are added to the client's
/// resend queue, then everything due goes out with the unreliable snapshot.
/// Returns the bytes queued.
pub fn send_tick(s: &Session, events: &[u8], bcast: &[Arc<Vec<u8>>], rel: &[u8], unrel: &[u8], state: &StateSrc, tick: u32, stats: &NetStats) -> u64 {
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
        let batch = tx.batch(s.sock);
        let shed = SHED.load(Ordering::Relaxed);
        let mut buf = batch.take_buf();
        // a tick held back last time goes first, in the same message
        let held_segs = match st.held.take() {
            Some((h, n)) => {
                buf.extend_from_slice(&h);
                let mut pool = HELD_POOL.lock().unwrap();
                if pool.len() < 4096 {
                    pool.push(h);
                }
                n
            }
            None => 0,
        };
        let defer = shed > 0 && held_segs == 0 && {
            let h = s.id.wrapping_mul(0x9E37_79B1) ^ tick.wrapping_mul(0x85EB_CA6B);
            (h >> 12) % 1000 < shed
        };
        let mut pk = Packer::new(buf, hdr);
        for m in st.out.iter_mut() {
            if m.sent_tick != NEVER && tick.wrapping_sub(m.sent_tick) < RESEND_TICKS {
                continue;
            }
            pk.rel(m.seq, m.body.bytes());
            m.sent_tick = tick;
        }
        pk.state(state);
        pk.unrel(unrel);
        let (buf, segs) = pk.finish();
        let total = (buf.len() - held_segs * DGRAM_MAX) as u64;
        if defer && segs <= 16 {
            // keep this tick for the next message: all segments full size so another can follow
            let mut h = HELD_POOL.lock().unwrap().pop().unwrap_or_default();
            h.clear();
            h.extend_from_slice(&buf);
            h.resize(segs * DGRAM_MAX, 0);
            st.held = Some((h, segs));
            let mut buf = buf;
            buf.clear();
            batch.give_back(buf);
            return total;
        }
        if crate::game::prof_on() {
            bk_account(&buf[held_segs * DGRAM_MAX..]);
        }
        batch.put(buf, s.addr, held_segs + segs, s.id, tick);
        if batch.full() {
            tx.flush_one(s.sock, stats);
        }
        total
    })
}

// ---- wire byte breakdown (SONAR_PROF=1): where every byte of a viewer's tick goes
static BK: [AtomicU64; 520] = [const { AtomicU64::new(0) }; 520];
const BK_HDR: usize = 0; // datagram + reliable-entry headers
const BK_PAD: usize = 1; // zero padding of non-last datagrams
const BK_SHDR: usize = 2; // STATE frame headers
const BK_SREC: usize = 3; // STATE record bytes
const BK_DGRAMS: usize = 4;
const BK_MSGS: usize = 5; // viewer-ticks
const BK_NREC: usize = 6;
fn bk_account(buf: &[u8]) {
    let mut loc = [0u64; 520];
    for d in buf.chunks(DGRAM_MAX) {
        loc[BK_DGRAMS] += 1;
        let Some(p) = parse_data(d) else { continue };
        let mut used = DATA_HDR;
        loc[BK_HDR] += DATA_HDR as u64;
        for (_, b) in &p.rel {
            loc[BK_HDR] += REL_HDR as u64;
            loc[8 + b.get(2).copied().unwrap_or(0) as usize] += b.len() as u64;
            used += REL_HDR + b.len();
        }
        used += p.unrel.len();
        let mut at = 0;
        while at + 3 <= p.unrel.len() {
            let len = u16::from_le_bytes([p.unrel[at], p.unrel[at + 1]]) as usize;
            let op = p.unrel[at + 2];
            if op == sonar::proto::S_STATE {
                loc[BK_SHDR] += 9;
                let n = (len - 7) / sonar::proto::STATE_RECORD;
                loc[BK_SREC] += (n * sonar::proto::STATE_RECORD) as u64;
                loc[BK_NREC] += n as u64;
            } else {
                loc[264 + op as usize] += 2 + len as u64;
            }
            at += 2 + len;
        }
        if d.len() == DGRAM_MAX {
            loc[BK_PAD] += (DGRAM_MAX - used) as u64;
        }
    }
    loc[BK_MSGS] = 1;
    for (i, v) in loc.iter().enumerate() {
        if *v != 0 {
            BK[i].fetch_add(*v, Ordering::Relaxed);
        }
    }
}

/// SONAR_PROF=1: per-viewer-tick byte breakdown since the last call (resets).
pub fn bytes_report() -> String {
    let g = |i: usize| BK[i].swap(0, Ordering::Relaxed) as f64;
    let m = g(BK_MSGS).max(1.0);
    let (hdr, pad, shdr, srec, dg, nrec) = (g(BK_HDR), g(BK_PAD), g(BK_SHDR), g(BK_SREC), g(BK_DGRAMS), g(BK_NREC));
    let mut s = format!(
        "  bytes/viewer-tick: state records {:.0} ({:.1} rec) + state hdr {:.0} + dgram/rel hdr {:.0} + pad {:.0} | {:.2} dgrams/viewer-tick",
        srec / m, nrec / m, shdr / m, hdr / m, pad / m, dg / m
    );
    let mut tot = srec + shdr + hdr + pad;
    let mut rows = String::new();
    for op in 0..256 {
        let (r, u) = (g(8 + op), g(264 + op));
        tot += r + u;
        if r + u > 0.0 {
            rows += &format!(" {:02x}:{:.1}{}", op, (r + u) / m, if r > 0.0 && u > 0.0 { "(r+u)" } else if r > 0.0 { "r" } else { "u" });
        }
    }
    s += &format!("\n  by opcode (bytes/viewer-tick, r=reliable u=unreliable):{rows}\n  total {:.0} B/viewer-tick = {:.1} KB/viewer/s", tot / m, tot / m * 20.0 / 1024.0);
    s
}

/// Split this tick's broadcast bytes into shared reliable chunks (once per tick).
pub fn chunk_broadcast(bcast: &[u8]) -> Vec<Arc<Vec<u8>>> {
    let mut v = Vec::new();
    split_frames(bcast, |c| v.push(Arc::new(c.to_vec())));
    v
}

#[cfg(test)]
mod tests {
    use super::*;
    use sonar::proto::{S_STATE, S_TICK_END, STATE_RECORD};
    use std::sync::atomic::AtomicI32;

    /// errno that GSO messages fail with (0: none); tests share the global GSO switch, so serialize
    pub static SIM_ERRNO: AtomicI32 = AtomicI32::new(0);
    static GLOBALS: Mutex<()> = Mutex::new(());

    fn recs(n: usize) -> Vec<[u8; STATE_RECORD]> {
        (0..n)
            .map(|i| {
                let mut r = [0u8; STATE_RECORD];
                r[0..4].copy_from_slice(&(i as u32 + 1).to_le_bytes());
                r[12] = (i % 251) as u8;
                r
            })
            .collect()
    }

    fn tick_end() -> Vec<u8> {
        let mut f = vec![0u8, 0, S_TICK_END];
        f.extend_from_slice(&[9u8; 14]);
        let len = (f.len() - 2) as u16;
        f[0..2].copy_from_slice(&len.to_le_bytes());
        f
    }

    /// Pack a client's tick: reliable bodies, `n` STATE records, TICK_END.
    fn pack(rel: &[Vec<u8>], n: usize) -> (Vec<u8>, usize) {
        let all = recs(n);
        let src = StateSrc { tick: 5, srcs: [&all, &[]], idx: &[], ranges: if n > 0 { &[(0, 0, n as u32)] } else { &[] } };
        let mut pk = Packer::new(Vec::new(), (7, 3, 5, 100));
        for (i, b) in rel.iter().enumerate() {
            pk.rel(100 + i as u32, b);
        }
        pk.state(&src);
        pk.unrel(&tick_end());
        pk.finish()
    }

    /// Decode every segment: (reliable (seq, body), STATE record ids in order, TICK_END count).
    fn unpack(buf: &[u8], segs: usize) -> (Vec<(u32, Vec<u8>)>, Vec<u32>, usize) {
        let (mut rel, mut ids, mut ends) = (Vec::new(), Vec::new(), 0);
        let chunks: Vec<&[u8]> = buf.chunks(DGRAM_MAX).collect();
        assert_eq!(chunks.len(), segs);
        for (k, d) in chunks.iter().enumerate() {
            let p = parse_data(d).expect("segment parses");
            assert_eq!((p.session, p.seg as usize, p.nseg as usize, p.tick), (7, k, segs, 5));
            rel.extend(p.rel.iter().map(|(s, b)| (*s, b.to_vec())));
            let mut at = 0;
            while at + 3 <= p.unrel.len() {
                let len = u16::from_le_bytes([p.unrel[at], p.unrel[at + 1]]) as usize;
                let f = &p.unrel[at + 2..at + 2 + len];
                match f[0] {
                    S_STATE => {
                        let cnt = u16::from_le_bytes([f[5], f[6]]) as usize;
                        assert_eq!(f.len(), 7 + cnt * STATE_RECORD, "STATE frame length matches its count");
                        for r in f[7..].chunks(STATE_RECORD) {
                            ids.push(u32::from_le_bytes(r[0..4].try_into().unwrap()));
                        }
                    }
                    S_TICK_END => ends += 1,
                    op => panic!("unexpected op {op}"),
                }
                at += 2 + len;
            }
        }
        (rel, ids, ends)
    }

    /// Load shedding: a viewer picked for it has its tick held back (all segments full size) and the next
    /// tick's message carries both, the held tick first and each tick's datagrams numbered on their own.
    #[test]
    fn indexed_records_are_gathered_from_both_blocks_in_order_across_segments() {
        // block 0 ids 1..=300, block 1 ids 1001..=1300; scratch picks from both, interleaved
        let blk = recs(300);
        let due: Vec<[u8; STATE_RECORD]> = recs(300)
            .into_iter()
            .map(|mut r| {
                let id = u32::from_le_bytes([r[0], r[1], r[2], r[3]]) + 1000;
                r[0..4].copy_from_slice(&id.to_le_bytes());
                r
            })
            .collect();
        let idx: Vec<u32> = (0..250u32).map(|i| if i % 3 == 0 { i | crate::game::DUE_TAG } else { i }).collect();
        let ranges = [(0u8, 0u32, 20u32), (crate::game::SRC_SCRATCH, 0, idx.len() as u32), (1u8, 280, 300)];
        let src = StateSrc { tick: 5, srcs: [&blk, &due], idx: &idx, ranges: &ranges };
        let mut pk = Packer::new(Vec::new(), (7, 3, 5, 100));
        pk.state(&src);
        pk.unrel(&tick_end());
        let (buf, segs) = pk.finish();
        assert!(segs >= 3, "spans several datagrams");
        let (_, ids, ends) = unpack(&buf, segs);
        let mut want: Vec<u32> = (1..=20).collect();
        want.extend((0..250u32).map(|i| if i % 3 == 0 { i + 1001 } else { i + 1 }));
        want.extend(1281..=1300);
        assert_eq!(ids, want);
        assert_eq!(ends, 1);
        assert_eq!(src.rec(crate::game::SRC_SCRATCH, 3), &due[3]);
        assert_eq!(src.rec(crate::game::SRC_SCRATCH, 4), &blk[4]);
    }

    #[test]
    fn a_shed_tick_rides_with_the_next_one() {
        let _g = GLOBALS.lock().unwrap_or_else(|e| e.into_inner());
        let sock = 9;
        let s = Session::detached(7, "127.0.0.1:9".parse().unwrap(), sock);
        let stats = NetStats::default();
        let all = recs(40);
        let ranges = [(0u8, 0u32, 40u32)];
        let src = |tick| StateSrc { tick, srcs: [&all, &[]], idx: &[], ranges: &ranges };
        let te = tick_end();
        set_shed(1000);
        let t5 = send_tick(&s, &[], &[], &[], &te, &src(5), 5, &stats);
        assert!(s.st.lock().unwrap().held.is_some(), "tick 5 held back");
        assert!(TX.with(|tx| tx.borrow().queues.get(sock).is_none_or(|q| q.as_ref().is_none_or(|b| b.ents.is_empty()))), "nothing queued yet");
        let t6 = send_tick(&s, &[], &[], &[], &te, &src(6), 6, &stats);
        set_shed(0);
        assert_eq!(t5, t6, "byte counts are per tick, held or not");
        assert!(s.st.lock().unwrap().held.is_none(), "never held two ticks running");
        let (buf, segs, addr) = TX.with(|tx| {
            let mut tx = tx.borrow_mut();
            let b = tx.queues[sock].as_mut().unwrap();
            assert_eq!(b.ents.len(), 1, "one message");
            let e = &b.ents[0];
            let r = (b.bufs[e.buf][e.off..e.off + e.len].to_vec(), e.segs, e.addr);
            tx.queues[sock] = None;
            r
        });
        assert_eq!(addr, s.addr);
        assert_eq!(segs, 2);
        assert!(buf.len() > DGRAM_MAX);
        let d0 = parse_data(&buf[..DGRAM_MAX]).expect("held datagram parses");
        let d1 = parse_data(&buf[DGRAM_MAX..]).expect("next datagram parses");
        assert_eq!((d0.tick, d0.seg, d0.nseg), (5, 0, 1));
        assert_eq!((d1.tick, d1.seg, d1.nseg), (6, 0, 1));
        // 40 records + TICK_END each way, whole frames
        for d in [&d0, &d1] {
            assert_eq!(d.unrel.len(), 2 + 1 + 4 + 2 + 40 * STATE_RECORD + te.len());
        }
    }

    #[test]
    fn segments_are_equal_size_with_a_short_last() {
        for n in [0usize, 1, 50, 99, 100, 101, 300, 1000, 3000] {
            let rel = vec![vec![1u8; 200], vec![2u8; 900]];
            let (buf, segs) = pack(&rel, n);
            assert!(segs >= 1);
            // every segment but the last is exactly DGRAM_MAX: the GSO invariant
            assert!(buf.len() > (segs - 1) * DGRAM_MAX && buf.len() <= segs * DGRAM_MAX, "n={n}: {} bytes in {segs} segments", buf.len());
            let (r, ids, ends) = unpack(&buf, segs);
            assert_eq!(ends, 1);
            assert_eq!(ids, (1..=n as u32).collect::<Vec<_>>(), "n={n}: records round trip in order");
            assert_eq!(r, vec![(100, rel[0].clone()), (101, rel[1].clone())]);
        }
    }

    #[test]
    fn big_client_splits_into_gso_sized_messages() {
        let (buf, segs) = pack(&[], 6000);
        assert!(segs > MAX_SEGS);
        let mut b = Batch::default();
        let bb = b.take_buf();
        assert!(bb.is_empty());
        b.bufs[0] = bb;
        let addr: SocketAddr = "127.0.0.1:9".parse().unwrap();
        let total = buf.len();
        b.put(buf, addr, segs, 0, 0);
        assert_eq!(b.ents.iter().map(|e| e.segs).sum::<usize>(), segs);
        assert_eq!(b.ents.iter().map(|e| e.len).sum::<usize>(), total);
        for (i, e) in b.ents.iter().enumerate() {
            assert!(e.segs <= MAX_SEGS);
            assert_eq!(e.off, i * MAX_SEGS * DGRAM_MAX, "messages start on segment boundaries");
            if i + 1 < b.ents.len() {
                assert_eq!(e.len, e.segs * DGRAM_MAX);
            }
        }
    }

    /// Send three clients' ticks through `send_batch` to real loopback sockets
    /// and check every datagram arrives with the packed bytes.
    fn loopback(label: &str) {
        let tx = UdpSocket::bind("127.0.0.1:0").unwrap();
        let mut b = Batch::default();
        let mut want: Vec<(UdpSocket, Vec<u8>, usize)> = Vec::new();
        for n in [5usize, 400, 6000] {
            let rx = UdpSocket::bind("127.0.0.1:0").unwrap();
            rx.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            let (buf, segs) = pack(&[vec![3u8; 100]], n);
            let mut slot = b.take_buf();
            slot.extend_from_slice(&buf);
            b.put(slot, rx.local_addr().unwrap(), segs, 0, 0);
            want.push((rx, buf, segs));
        }
        let (dropped, bytes) = send_batch(&tx, &mut b);
        assert_eq!(dropped, 0, "{label}");
        assert_eq!(bytes, want.iter().map(|w| w.1.len()).sum::<usize>(), "{label}");
        let mut d = vec![0u8; 65536];
        for (rx, buf, segs) in &want {
            let mut got = Vec::new();
            for k in 0..*segs {
                let n = rx.recv(&mut d).unwrap_or_else(|e| panic!("{label}: datagram {k}/{segs}: {e}"));
                if k + 1 < *segs {
                    assert_eq!(n, DGRAM_MAX, "{label}: segment {k} size");
                }
                got.extend_from_slice(&d[..n]);
            }
            assert_eq!(&got, buf, "{label}: payload round trip");
        }
    }

    #[test]
    fn a_huge_client_is_never_truncated() {
        let _g = GLOBALS.lock().unwrap_or_else(|e| e.into_inner());
        // more segments than a batch's entries can hold at MAX_SEGS each
        let segs = (batch_clients() + SLACK) * MAX_SEGS + 150;
        let mut b = Batch::default();
        let mut buf = b.take_buf();
        buf.resize(segs * DGRAM_MAX - 100, 7);
        b.put(buf, "127.0.0.1:9".parse().unwrap(), segs, 0, 0);
        assert_eq!(b.ents.iter().map(|e| e.segs).sum::<usize>(), segs, "no datagram silently dropped");
    }

    /// Send one 3-datagram client and assert all of it arrives.
    fn deliver_one(label: &str) {
        let tx = UdpSocket::bind("127.0.0.1:0").unwrap();
        let rx = UdpSocket::bind("127.0.0.1:0").unwrap();
        rx.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let mut b = Batch::default();
        let (buf, segs) = pack(&[], 300);
        let mut slot = b.take_buf();
        slot.extend_from_slice(&buf);
        b.put(slot, rx.local_addr().unwrap(), segs, 0, 0);
        let (dropped, bytes) = send_batch(&tx, &mut b);
        assert_eq!((dropped, bytes), (0, buf.len()), "{label}");
        let mut d = vec![0u8; 65536];
        let mut got = Vec::new();
        for _ in 0..segs {
            let n = rx.recv(&mut d).unwrap_or_else(|e| panic!("{label}: {e}"));
            got.extend_from_slice(&d[..n]);
        }
        assert_eq!(got, buf, "{label}");
    }

    #[test]
    fn one_clients_route_error_does_not_turn_gso_off_for_everyone() {
        let _g = GLOBALS.lock().unwrap_or_else(|e| e.into_inner());
        GSO_OFF.store(false, Ordering::Relaxed);
        GSO_STRIKES.store(0, Ordering::Relaxed);
        for e in [libc::EINVAL, libc::EMSGSIZE, libc::EIO] {
            SIM_ERRNO.store(e, Ordering::Relaxed);
            deliver_one("per-message retry");
            assert!(!GSO_OFF.load(Ordering::Relaxed), "errno {e}: one failing message keeps GSO on");
            GSO_STRIKES.store(0, Ordering::Relaxed);
        }
        // repeated failures where the plain retry works: GSO is the problem, turn it off
        SIM_ERRNO.store(libc::EINVAL, Ordering::Relaxed);
        for _ in 0..GSO_STRIKE_LIMIT + 1 {
            deliver_one("repeated");
        }
        assert!(GSO_OFF.load(Ordering::Relaxed), "repeated GSO-only failures switch it off");
        // the kernel saying it has no UDP_SEGMENT: off at once
        GSO_OFF.store(false, Ordering::Relaxed);
        GSO_STRIKES.store(0, Ordering::Relaxed);
        SIM_ERRNO.store(libc::EOPNOTSUPP, Ordering::Relaxed);
        deliver_one("unsupported");
        assert!(GSO_OFF.load(Ordering::Relaxed));
        SIM_ERRNO.store(0, Ordering::Relaxed);
        GSO_OFF.store(false, Ordering::Relaxed);
    }

    #[test]
    fn loopback_gso_and_fallback_deliver_the_same_datagrams() {
        let _g = GLOBALS.lock().unwrap_or_else(|e| e.into_inner());
        // one test owns the global GSO switch
        GSO_OFF.store(false, Ordering::Relaxed);
        loopback("gso (or automatic fallback if the kernel refuses it)");
        GSO_OFF.store(true, Ordering::Relaxed);
        loopback("per-datagram fallback");
        GSO_OFF.store(false, Ordering::Relaxed);
    }
}

// ------------------------------------------------------------ replay harness seam
// (bin/replay.rs + game/replay_api.rs): sessions that need no handshake, send
// sockets without IO threads, and a sink that packs without sending.

/// Datagrams (GSO segments) handed to the send path since start.
pub static TX_DGRAMS: AtomicU64 = AtomicU64::new(0);
/// Pack the datagrams but make no syscall (replay `count` sink).
pub static SINK_COUNT: AtomicBool = AtomicBool::new(false);

#[allow(dead_code)] // replay harness only
impl Session {
    /// A session with no peer behind it: its datagrams go to `addr` from socket index `sock`.
    pub fn detached(id: u32, addr: SocketAddr, sock: usize) -> Arc<Session> {
        Arc::new(Session { id, addr, sock, kill: AtomicBool::new(false), st: Mutex::new(SessState { next_seq: 1, recv_next: 1, ..Default::default() }) })
    }
    /// What a client's ack does: everything sent so far has been received.
    pub fn ack_all(&self) {
        let mut st = self.st.lock().unwrap();
        st.out.clear();
        st.out_bytes = 0;
    }
}

#[allow(dead_code)] // replay harness only
/// Send on these sockets (no IO threads, no receive side). False if sockets were already set.
pub fn install_sockets(socks: Vec<UdpSocket>) -> bool {
    epoch();
    for s in &socks {
        set_buffers(s);
    }
    SOCKETS.set(socks).is_ok()
}
