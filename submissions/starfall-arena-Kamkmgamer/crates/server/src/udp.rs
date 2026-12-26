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
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr, UdpSocket};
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

pub fn start(bind: &str, ports: std::ops::Range<u16>, senders: usize, stats: Arc<NetStats>) -> std::io::Result<Vec<Arc<IoHandle>>> {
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
    let mut handles = Vec::new();
    for (i, s) in clones.into_iter().enumerate() {
        let poll = Poll::new()?;
        let waker = Waker::new(poll.registry(), Token(usize::MAX))?;
        let mut sock = MioUdp::from_std(s);
        poll.registry().register(&mut sock, Token(0), Interest::READABLE)?;
        let h = Arc::new(IoHandle::new(waker));
        handles.push(h.clone());
        let (st, secret) = (stats.clone(), secret.clone());
        std::thread::Builder::new()
            .name(format!("udp-{i}"))
            .spawn(move || IoThread::new(i, sock, h, st, secret).run(poll))?;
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

struct Local {
    s: Arc<Session>,
    conn: u32,
    nonce: u64,
    last_rx: Instant,
    msgs: u32,
    bytes: usize,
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
}

#[cfg(target_os = "linux")]
const RX_BATCH: usize = 64;
#[cfg(target_os = "linux")]
const RX_BYTES: usize = 2048;

/// Batched UDP receive scratch: one recvmmsg call can collect up to 64 small
/// client datagrams instead of paying one recvmsg syscall for each ack/input.
#[cfg(target_os = "linux")]
struct RxBatch {
    data: Vec<u8>,
    addrs: Vec<libc::sockaddr_storage>,
    _iovs: Vec<libc::iovec>,
    msgs: Vec<libc::mmsghdr>,
}

#[cfg(target_os = "linux")]
impl RxBatch {
    fn new() -> Self {
        let mut data = vec![0u8; RX_BATCH * RX_BYTES];
        let mut addrs: Vec<libc::sockaddr_storage> = Vec::with_capacity(RX_BATCH);
        let mut iovs: Vec<libc::iovec> = Vec::with_capacity(RX_BATCH);
        for _ in 0..RX_BATCH {
            addrs.push(unsafe { std::mem::zeroed() });
        }
        for i in 0..RX_BATCH {
            iovs.push(libc::iovec { iov_base: unsafe { data.as_mut_ptr().add(i * RX_BYTES) } as *mut _, iov_len: RX_BYTES });
        }
        let mut msgs = Vec::with_capacity(RX_BATCH);
        for i in 0..RX_BATCH {
            let mut h: libc::msghdr = unsafe { std::mem::zeroed() };
            h.msg_name = &mut addrs[i] as *mut _ as *mut _;
            h.msg_namelen = std::mem::size_of::<libc::sockaddr_storage>() as libc::socklen_t;
            h.msg_iov = &mut iovs[i];
            h.msg_iovlen = 1;
            msgs.push(libc::mmsghdr { msg_hdr: h, msg_len: 0 });
        }
        RxBatch { data, addrs, _iovs: iovs, msgs }
    }

    fn recv(&mut self, fd: std::os::fd::RawFd) -> usize {
        let r = unsafe { libc::recvmmsg(fd, self.msgs.as_mut_ptr(), RX_BATCH as u32, 0, std::ptr::null_mut()) };
        if r <= 0 { 0 } else { r as usize }
    }

    fn datagram(&self, i: usize) -> Option<(&[u8], SocketAddr)> {
        let h = &self.msgs[i].msg_hdr;
        if h.msg_flags & libc::MSG_TRUNC != 0 {
            return None;
        }
        let n = self.msgs[i].msg_len as usize;
        let ss = &self.addrs[i];
        let addr = unsafe {
            if ss.ss_family as i32 == libc::AF_INET {
                let a = &*(ss as *const _ as *const libc::sockaddr_in);
                SocketAddr::new(std::net::IpAddr::V4(Ipv4Addr::from(u32::from_be(a.sin_addr.s_addr))), u16::from_be(a.sin_port))
            } else if ss.ss_family as i32 == libc::AF_INET6 {
                let a = &*(ss as *const _ as *const libc::sockaddr_in6);
                SocketAddr::new(std::net::IpAddr::V6(Ipv6Addr::from(a.sin6_addr.s6_addr)), u16::from_be(a.sin6_port))
            } else {
                return None;
            }
        };
        Some((&self.data[i * RX_BYTES..i * RX_BYTES + n], addr))
    }
}

impl IoThread {
    fn new(idx: usize, sock: MioUdp, h: Arc<IoHandle>, stats: Arc<NetStats>, secret: RandomState) -> Self {
        IoThread { idx, sock, h, stats, secret, sessions: HashMap::new(), inbox: Vec::new(), t0: Instant::now() }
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

    fn run(mut self, mut poll: Poll) {
        let mut events = Events::with_capacity(64);
        #[cfg(target_os = "linux")]
        let mut rx = RxBatch::new();
        #[cfg(not(target_os = "linux"))]
        let mut buf = vec![0u8; 65536];
        let mut last_sweep = Instant::now();
        loop {
            let _ = poll.poll(&mut events, Some(Duration::from_millis(20)));
            if self.h.take_flush() {
                // a new tick: new rate-limit window
                for l in self.sessions.values_mut() {
                    l.msgs = 0;
                    l.bytes = 0;
                }
            }
            #[cfg(target_os = "linux")]
            {
                use std::os::fd::AsRawFd;
                loop {
                    let n = rx.recv(self.sock.as_raw_fd());
                    if n == 0 {
                        break;
                    }
                    for i in 0..n {
                        if let Some((d, addr)) = rx.datagram(i) {
                            self.stats.bytes_in.fetch_add(d.len() as u64, Ordering::Relaxed);
                            self.on_datagram(d, addr);
                        }
                    }
                }
            }
            #[cfg(not(target_os = "linux"))]
            loop {
                match self.sock.recv_from(&mut buf) {
                    Ok((n, addr)) => {
                        self.stats.bytes_in.fetch_add(n as u64, Ordering::Relaxed);
                        self.on_datagram(&buf[..n], addr);
                    }
                    Err(e) if e.kind() == ErrorKind::WouldBlock => break,
                    Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                    Err(_) => break,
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
                self.h.inbox.lock().unwrap().append(&mut self.inbox);
            }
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
const BATCH: usize = 32;
/// UDP GSO allows at most 64 segments (and 64 KB) per message.
const MAX_SEGS: usize = 40;

impl Tx {
    fn buf(&mut self) -> Vec<u8> {
        if self.pool.is_empty() && SENDERS.get().is_some() {
            // refill from what the sender threads have finished with
            let mut r = RETURNED.lock().unwrap();
            let n = r.len().min(BATCH);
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
        if self.queues[sock].len() >= BATCH {
            self.flush_one(sock, stats);
        }
    }
    fn flush_one(&mut self, sock: usize, stats: &NetStats) {
        if self.queues[sock].is_empty() {
            return;
        }
        if let Some(senders) = SENDERS.get() {
            let q = std::mem::replace(&mut self.queues[sock], Vec::with_capacity(BATCH));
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

/// Send what's batched on every fan-out worker (call after the fan-out).
/// The calling thread too: a small fan-out (a few players) runs on it, not on
/// the pool, and its batch would otherwise wait until BATCH clients piled up.
pub fn flush_workers(stats: &NetStats) {
    TX.with(|tx| tx.borrow_mut().flush_all(stats));
    rayon::broadcast(|_| TX.with(|tx| tx.borrow_mut().flush_all(stats)));
}

/// Reused sendmmsg scratch. The vectors hit BATCH capacity once and then
/// never allocate again on that worker/sender thread.
#[cfg(target_os = "linux")]
#[derive(Default)]
struct SendScratch {
    addrs: Vec<libc::sockaddr_in>,
    iovs: Vec<libc::iovec>,
    cmsgs: Vec<[u64; 4]>,
    msgs: Vec<libc::mmsghdr>,
    segs: Vec<usize>,
}

#[cfg(target_os = "linux")]
thread_local! {
    static SEND_SCRATCH: RefCell<SendScratch> = RefCell::new(SendScratch::default());
}

/// Returns (datagrams dropped, bytes sent). Datagrams the kernel won't take
/// right now are dropped: they're this tick's data, and the reliable ones
/// will be resent.
#[cfg(target_os = "linux")]
fn send_batch(sock: &UdpSocket, q: &[Out]) -> (usize, usize) {
    use std::os::fd::AsRawFd;
    const SOL_UDP: libc::c_int = 17;
    const UDP_SEGMENT: libc::c_int = 103;
    SEND_SCRATCH.with(|cell| {
        let sc = &mut *cell.borrow_mut();
        sc.addrs.clear();
        sc.iovs.clear();
        sc.cmsgs.clear();
        sc.msgs.clear();
        sc.segs.clear();
        for o in q {
            let SocketAddr::V4(v4) = o.addr else { continue };
            sc.addrs.push(libc::sockaddr_in {
                sin_family: libc::AF_INET as libc::sa_family_t,
                sin_port: v4.port().to_be(),
                sin_addr: libc::in_addr { s_addr: u32::from_ne_bytes(v4.ip().octets()) },
                sin_zero: [0; 8],
            });
            sc.iovs.push(libc::iovec { iov_base: o.buf.as_ptr() as *mut _, iov_len: o.buf.len() });
            sc.cmsgs.push([0u64; 4]);
            sc.segs.push(o.segs);
        }
        for i in 0..sc.iovs.len() {
            let mut h: libc::msghdr = unsafe { std::mem::zeroed() };
            h.msg_name = &mut sc.addrs[i] as *mut _ as *mut _;
            h.msg_namelen = std::mem::size_of::<libc::sockaddr_in>() as libc::socklen_t;
            h.msg_iov = &mut sc.iovs[i];
            h.msg_iovlen = 1;
            if sc.segs[i] > 1 {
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
        let (mut done, mut bytes) = (0usize, 0usize);
        while done < sc.msgs.len() {
            let r = unsafe { libc::sendmmsg(sock.as_raw_fd(), sc.msgs[done..].as_mut_ptr(), (sc.msgs.len() - done) as u32, 0) };
            if r <= 0 {
                if std::io::Error::last_os_error().kind() == ErrorKind::Interrupted {
                    continue;
                }
                break;
            }
            for m in &sc.msgs[done..done + r as usize] {
                bytes += m.msg_len as usize;
            }
            done += r as usize;
        }
        (sc.segs[done..].iter().sum(), bytes)
    })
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
    /// Unreliable frames; STATE frames are split by record to fill each datagram.
    /// Write STATE frames straight from the shared per-player record array.
    /// This avoids the old visibility-buffer -> packet copy for the bulk of
    /// benchmark traffic.
    fn state_records(&mut self, tick: u32, slots: &[u32], recs: &[[u8; tide::proto::STATE_RECORD]]) {
        const FRAME_HDR: usize = 2 + 1 + 4 + 2; // u16 len, op, tick, count
        let mut at = 0;
        while at < slots.len() {
            let fit = self.room().saturating_sub(FRAME_HDR) / tide::proto::STATE_RECORD;
            if fit == 0 {
                self.next();
                continue;
            }
            let n = fit.min(slots.len() - at);
            let body = 1 + 4 + 2 + n * tide::proto::STATE_RECORD;
            self.buf.extend_from_slice(&(body as u16).to_le_bytes());
            self.buf.push(tide::proto::S_STATE);
            self.buf.extend_from_slice(&tick.to_le_bytes());
            self.buf.extend_from_slice(&(n as u16).to_le_bytes());
            for &q in &slots[at..at + n] {
                self.buf.extend_from_slice(&recs[q as usize]);
            }
            at += n;
        }
    }

    fn tick_end(&mut self, tick: u32, move_seq: u32, x: f32, y: f32, flags: u8, layer: u8) {
        const FRAME_LEN: usize = 2 + 1 + 4 + 4 + 4 + 4 + 1 + 1;
        if self.room() < FRAME_LEN {
            self.next();
        }
        self.buf.extend_from_slice(&19u16.to_le_bytes());
        self.buf.push(tide::proto::S_TICK_END);
        self.buf.extend_from_slice(&tick.to_le_bytes());
        self.buf.extend_from_slice(&move_seq.to_le_bytes());
        self.buf.extend_from_slice(&x.to_le_bytes());
        self.buf.extend_from_slice(&y.to_le_bytes());
        self.buf.push(flags);
        self.buf.push(layer);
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
pub fn send_tick(
    s: &Session,
    events: &[u8],
    bcast: &[Arc<Vec<u8>>],
    rel: &[u8],
    tick: u32,
    state_slots: &[u32],
    recs: &[[u8; tide::proto::STATE_RECORD]],
    own: (u32, f32, f32, u8, u8),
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
        pk.state_records(tick, state_slots, recs);
        pk.tick_end(tick, own.0, own.1, own.2, own.3, own.4);
        let (buf, segs) = pk.finish();
        let total = buf.len() as u64;
        if segs <= MAX_SEGS {
            tx.push(s.sock, Out { sock: s.sock, addr: s.addr, buf, segs }, stats);
        } else {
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
