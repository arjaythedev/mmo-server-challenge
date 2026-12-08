//! High-performance lock-free RX/TX UDP transport implementing the frozen v1
//! wire format (docs/PROTOCOL.md).
//!
//! - 16 IO threads (one per port) own incoming datagrams, handshakes, OOO
//!   reliable reassembly, rate limiting, and idle timeouts.
//! - Zero-mutex hot path: IO threads publish `peer_ack` and `recv_next` via
//!   atomics; each player's reliable TX resend queue lives in its own `View`
//!   (owned by the fan-out pass).
//! - DirectPacker packs reliable chunks, raw contiguous 13-byte STATE slices,
//!   and TICK_END straight into pooled DGRAM_MAX-byte buffers with zero double
//!   buffering, then flushes via thread-local zero-alloc `sendmmsg` + UDP GSO
//!   on Linux (and tight `send_to` on macOS).

use crate::proto::{for_each_frame, parse_client, CMsg, STATE_RECORD, S_STATE, S_TICK_END};
use mio::net::UdpSocket as MioUdp;
use mio::{Events, Interest, Poll, Token, Waker};
use std::collections::hash_map::RandomState;
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::hash::BuildHasher;
use std::io::ErrorKind;
use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const K_HELLO: u8 = 1;
pub const K_CHALLENGE: u8 = 2;
pub const K_CONNECT: u8 = 3;
pub const K_ACCEPT: u8 = 4;
pub const K_DATA: u8 = 5;
pub const K_BYE: u8 = 6;

pub const DGRAM_MAX: usize = 1400;
pub const REL_MAX: usize = 1300;
pub const DATA_HDR: usize = 21;
pub const NSEG_AT: usize = 18;
pub const REL_HDR: usize = 6;
pub const HELLO_MIN: usize = 32;
/// Pre-framed shared tile payload size (`DGRAM_MAX - DATA_HDR = 1379` bytes, holding 105 STATE records + 5B zero pad).
pub const TILE_SEG_BYTES: usize = DGRAM_MAX - DATA_HDR;
pub const TILE_SEG_RECS: usize = (TILE_SEG_BYTES - 9) / STATE_RECORD;

pub const MAX_BACKLOG: usize = 512 * 1024;
pub const MAX_MSGS_PER_TICK: u32 = 256;
pub const MAX_BYTES_PER_TICK: usize = 256 * 1024;

const RESEND_TICKS: u32 = 6;
const REL_BUDGET: usize = 24 * 1024;
const IDLE_TIMEOUT: Duration = Duration::from_secs(5);
const NEVER: u32 = u32::MAX;
const SOCK_BUF: usize = 64 << 20;
const BATCH: usize = 32;
const MAX_SEGS: usize = 40;

/// Pre-frame one exact 105-record `S_STATE` segment zero-padded to `TILE_SEG_BYTES` (1,379 B)
/// so every viewer standing in the same 25x25 cell can instance it with zero `memcpy` via `iovec`.
#[inline]
pub fn frame_tile_segment(out: &mut Vec<u8>, tick: u32, recs: &[u8]) {
    debug_assert_eq!(recs.len(), TILE_SEG_RECS * STATE_RECORD);
    let start = out.len();
    let body_len = (1 + 4 + 2 + recs.len()) as u16;
    out.extend_from_slice(&body_len.to_le_bytes());
    out.push(S_STATE);
    out.extend_from_slice(&tick.to_le_bytes());
    out.extend_from_slice(&(TILE_SEG_RECS as u16).to_le_bytes());
    out.extend_from_slice(recs);
    out.resize(start + TILE_SEG_BYTES, 0);
}

static NEXT_CONN: AtomicU32 = AtomicU32::new(1);

#[inline]
pub fn next_conn_id() -> u32 {
    NEXT_CONN.fetch_add(1, Ordering::Relaxed)
}

#[derive(Default)]
pub struct NetStats {
    pub accepted: AtomicU64,
    pub closed: AtomicU64,
    pub slow_kicks: AtomicU64,
    pub bytes_in: AtomicU64,
    pub bytes_out: AtomicU64,
    pub tx_drops: AtomicU64,
}

pub enum NetEv {
    Open { conn: u32, session: Arc<Session> },
    Msg { conn: u32, msg: CMsg },
    Close { conn: u32 },
}

pub struct IoHandle {
    pub inbox: Mutex<Vec<NetEv>>,
    flush: AtomicBool,
    waker: Waker,
}

impl IoHandle {
    fn new(waker: Waker) -> Self {
        IoHandle { inbox: Mutex::new(Vec::with_capacity(1024)), flush: AtomicBool::new(false), waker }
    }

    pub fn tick_flush(&self) {
        self.flush.store(true, Ordering::Relaxed);
        let _ = self.waker.wake();
    }

    fn take_flush(&self) -> bool {
        self.flush.swap(false, Ordering::Relaxed)
    }
}

/// Lock-free shared session state between an IO receive thread and the game/fan-out.
pub struct Session {
    pub id: u32,
    pub addr: SocketAddr,
    pub sock: usize,
    pub kill: AtomicBool,
    pub peer_ack: AtomicU32,
    pub recv_next: AtomicU32,
}

impl Session {
    #[inline]
    pub fn kill(&self) {
        self.kill.store(true, Ordering::Relaxed);
    }
}

#[derive(Clone, Copy)]
struct RelMeta {
    seq: u32,
    off: u32,
    len: u32,
    sent_tick: u32,
}

/// Zero-allocation compacting reliable TX queue owned exclusively by `View`.
pub struct UdpTxState {
    buf: Vec<u8>,
    head: usize,
    msgs: VecDeque<RelMeta>,
    pub next_seq: u32,
}

impl Default for UdpTxState {
    fn default() -> Self {
        UdpTxState { buf: Vec::with_capacity(512), head: 0, msgs: VecDeque::new(), next_seq: 1 }
    }
}

impl UdpTxState {
    pub fn reset(&mut self) {
        self.buf.clear();
        self.head = 0;
        self.msgs.clear();
        self.next_seq = 1;
    }

    #[inline]
    fn push_rel(&mut self, body: &[u8]) {
        let off = self.buf.len() as u32;
        self.buf.extend_from_slice(body);
        let seq = self.next_seq;
        self.next_seq += 1;
        self.msgs.push_back(RelMeta { seq, off, len: body.len() as u32, sent_tick: NEVER });
    }

    #[inline]
    fn ack(&mut self, peer_ack: u32) {
        while self.msgs.front().is_some_and(|m| m.seq < peer_ack) {
            self.msgs.pop_front();
        }
        match self.msgs.front() {
            None => {
                self.buf.clear();
                self.head = 0;
            }
            Some(m) => {
                self.head = m.off as usize;
                if self.head > 16 * 1024 && self.head * 2 > self.buf.len() {
                    let h = self.head;
                    self.buf.drain(..h);
                    for msg in self.msgs.iter_mut() {
                        msg.off -= h as u32;
                    }
                    self.head = 0;
                }
            }
        }
    }

    #[inline]
    fn backlog(&self) -> usize {
        self.buf.len() - self.head
    }
}

static SOCKETS: OnceLock<Vec<UdpSocket>> = OnceLock::new();

#[inline]
fn sockets() -> &'static [UdpSocket] {
    SOCKETS.get().map(|v| v.as_slice()).unwrap_or(&[])
}

pub fn start(
    bind: &str,
    ports: std::ops::Range<u16>,
    rx_threads: usize,
    stats: Arc<NetStats>,
) -> std::io::Result<Vec<Arc<IoHandle>>> {
    let nports = ports.len();
    let mut socks = Vec::with_capacity(nports);
    for port in ports {
        let s = UdpSocket::bind(format!("{bind}:{port}"))?;
        s.set_nonblocking(true)?;
        set_buffers(&s);
        socks.push(s);
    }
    let clones: Vec<UdpSocket> = socks.iter().map(|s| s.try_clone()).collect::<Result<_, _>>()?;
    SOCKETS.set(socks).map_err(|_| std::io::Error::other("udp already started"))?;

    let n_rx = rx_threads.clamp(1, nports);
    let secret = RandomState::new();
    let mut groups: Vec<Vec<(usize, UdpSocket)>> = (0..n_rx).map(|_| Vec::new()).collect();
    for (i, s) in clones.into_iter().enumerate() {
        groups[i % n_rx].push((i, s));
    }

    let mut handles = Vec::with_capacity(n_rx);
    for (g_idx, group) in groups.into_iter().enumerate() {
        let poll = Poll::new()?;
        let waker = Waker::new(poll.registry(), Token(usize::MAX))?;
        let h = Arc::new(IoHandle::new(waker));
        handles.push(h.clone());

        let mut io_ports = Vec::with_capacity(group.len());
        for (local_i, (sock_idx, s)) in group.into_iter().enumerate() {
            let mut sock = MioUdp::from_std(s);
            poll.registry().register(&mut sock, Token(local_i), Interest::READABLE)?;
            io_ports.push(IoThread::new(sock_idx, sock, h.clone(), stats.clone(), secret.clone()));
        }
        std::thread::Builder::new()
            .name(format!("udp-rx-{g_idx}"))
            .spawn(move || run_rx_group(io_ports, h, poll))?;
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
            #[cfg(target_os = "linux")]
            {
                let df: libc::c_int = libc::IP_PMTUDISC_DO;
                libc::setsockopt(s.as_raw_fd(), libc::IPPROTO_IP, libc::IP_MTU_DISCOVER, &df as *const _ as *const _, sz);
            }
        }
    }
}

// ------------------------------------------------------------ wire helpers

#[inline]
pub fn put_data_header(out: &mut Vec<u8>, session: u32, ack: u32, tick: u32, rel_next: u32, seg: u8, nseg: u8) -> usize {
    out.push(K_DATA);
    out.extend_from_slice(&session.to_le_bytes());
    out.extend_from_slice(&ack.to_le_bytes());
    out.extend_from_slice(&tick.to_le_bytes());
    out.extend_from_slice(&rel_next.to_le_bytes());
    out.push(seg);
    out.push(nseg);
    let at = out.len();
    out.extend_from_slice(&0u16.to_le_bytes());
    at
}

#[inline]
pub fn set_nrel(out: &mut [u8], at: usize, n: u16) {
    out[at..at + 2].copy_from_slice(&n.to_le_bytes());
}

#[inline]
pub fn put_rel(out: &mut Vec<u8>, seq: u32, body: &[u8]) {
    out.extend_from_slice(&seq.to_le_bytes());
    out.extend_from_slice(&(body.len() as u16).to_le_bytes());
    out.extend_from_slice(body);
}

pub fn split_frames(buf: &[u8], mut f: impl FnMut(&[u8])) {
    let mut start = 0;
    let mut p = 0;
    while p + 2 <= buf.len() {
        let len = 2 + u16::from_le_bytes([buf[p], buf[p + 1]]) as usize;
        if p + len > buf.len() {
            break;
        }
        if p + len - start > REL_MAX && p > start {
            f(&buf[start..p]);
            start = p;
        }
        p += len;
    }
    if p > start {
        f(&buf[start..p]);
    }
}

pub fn chunk_broadcast(bcast: &[u8]) -> Vec<Arc<Vec<u8>>> {
    if bcast.is_empty() {
        return Vec::new();
    }
    let mut v = Vec::new();
    split_frames(bcast, |c| v.push(Arc::new(c.to_vec())));
    v
}

struct ParsedData<'a> {
    session: u32,
    ack: u32,
    rel_count: usize,
    rel_bytes: &'a [u8],
}

#[inline]
fn parse_data_header(d: &[u8]) -> Option<ParsedData<'_>> {
    if d.len() < DATA_HDR || d[0] != K_DATA {
        return None;
    }
    let session = u32::from_le_bytes(d[1..5].try_into().unwrap());
    let ack = u32::from_le_bytes(d[5..9].try_into().unwrap());
    let nrel = u16::from_le_bytes([d[19], d[20]]) as usize;
    let rel_bytes = &d[DATA_HDR..];
    // Validate all reliable chunk lengths atomically before any delivery or state mutation.
    let mut p = 0usize;
    for _ in 0..nrel {
        if rel_bytes.len().saturating_sub(p) < REL_HDR {
            return None;
        }
        let len = u16::from_le_bytes([rel_bytes[p + 4], rel_bytes[p + 5]]) as usize;
        p += REL_HDR;
        if rel_bytes.len().saturating_sub(p) < len {
            return None;
        }
        p += len;
    }
    Some(ParsedData { session, ack, rel_count: nrel, rel_bytes })
}

// ------------------------------------------------------------ receive side

struct Local {
    s: Arc<Session>,
    conn: u32,
    nonce: u64,
    last_rx: Instant,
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
}

impl IoThread {
    fn new(idx: usize, sock: MioUdp, h: Arc<IoHandle>, stats: Arc<NetStats>, secret: RandomState) -> Self {
        IoThread {
            idx,
            sock,
            h,
            stats,
            secret,
            sessions: HashMap::with_capacity(2048),
            inbox: Vec::with_capacity(512),
            t0: Instant::now(),
        }
    }

    #[inline]
    fn reset_rate_limits(&mut self) {
        for l in self.sessions.values_mut() {
            l.msgs = 0;
            l.bytes = 0;
        }
    }

    #[inline]
    fn flush_inbox(&mut self) {
        if !self.inbox.is_empty() {
            self.h.inbox.lock().unwrap().append(&mut self.inbox);
        }
    }

    #[inline]
    fn cookie(&self, addr: SocketAddr, nonce: u64, epoch: u64) -> u64 {
        self.secret.hash_one((addr, nonce, epoch))
    }

    #[inline]
    fn epoch(&self) -> u64 {
        self.t0.elapsed().as_secs() / 10
    }

    #[inline]
    fn reply(&self, addr: SocketAddr, d: &[u8]) {
        let _ = self.sock.send_to(d, addr);
    }

    #[cfg(target_os = "linux")]
    fn drain_socket(&mut self, rx_batch: &mut LinuxRxBatch, now: Instant) {
        use std::os::fd::AsRawFd;
        let fd = self.sock.as_raw_fd();
        let mut total_bytes = 0u64;
        // Drain until recvmmsg(MSG_DONTWAIT) observes EAGAIN (n == 0) to
        // satisfy mio's edge-triggered (EPOLLET) readability contract.
        loop {
            let n = rx_batch.recv(fd);
            if n == 0 {
                break;
            }
            for i in 0..n {
                if let Some((data, addr)) = rx_batch.get(i) {
                    total_bytes += data.len() as u64;
                    self.on_datagram(data, addr, now);
                }
            }
            if self.inbox.len() >= 256 {
                self.flush_inbox();
            }
        }
        if total_bytes > 0 {
            self.stats.bytes_in.fetch_add(total_bytes, Ordering::Relaxed);
        }
    }

    #[cfg(not(target_os = "linux"))]
    fn drain_socket(&mut self, buf: &mut [u8], now: Instant) {
        let mut total_bytes = 0u64;
        loop {
            match self.sock.recv_from(buf) {
                Ok((n, addr)) => {
                    total_bytes += n as u64;
                    self.on_datagram(&buf[..n], addr, now);
                    if self.inbox.len() >= 256 {
                        self.flush_inbox();
                    }
                }
                Err(e) if e.kind() == ErrorKind::WouldBlock => break,
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
        if total_bytes > 0 {
            self.stats.bytes_in.fetch_add(total_bytes, Ordering::Relaxed);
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
                let mut d = [0u8; 5];
                d[0] = K_BYE;
                d[1..5].copy_from_slice(&l.s.id.to_le_bytes());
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
        match d[0] {
            K_HELLO if d.len() >= HELLO_MIN => {
                let nonce = u64::from_le_bytes(d[1..9].try_into().unwrap());
                let cookie = self.cookie(addr, nonce, self.epoch());
                let mut r = [0u8; 17];
                r[0] = K_CHALLENGE;
                r[1..9].copy_from_slice(&nonce.to_le_bytes());
                r[9..17].copy_from_slice(&cookie.to_le_bytes());
                self.reply(addr, &r);
            }
            K_CONNECT if d.len() >= 17 => {
                let nonce = u64::from_le_bytes(d[1..9].try_into().unwrap());
                let cookie = u64::from_le_bytes(d[9..17].try_into().unwrap());
                let e = self.epoch();
                if cookie != self.cookie(addr, nonce, e) && cookie != self.cookie(addr, nonce, e.wrapping_sub(1)) {
                    return;
                }
                if let Some(l) = self.sessions.get(&addr) {
                    if l.nonce == nonce {
                        let mut r = [0u8; 13];
                        r[0] = K_ACCEPT;
                        r[1..9].copy_from_slice(&nonce.to_le_bytes());
                        r[9..13].copy_from_slice(&l.s.id.to_le_bytes());
                        self.reply(addr, &r);
                        return;
                    }
                    self.close(addr, false);
                }
                let conn = next_conn_id();
                let id = (self.cookie(addr, nonce, u64::MAX) as u32) | 1;
                let s = Arc::new(Session {
                    id,
                    addr,
                    sock: self.idx,
                    kill: AtomicBool::new(false),
                    peer_ack: AtomicU32::new(1),
                    recv_next: AtomicU32::new(1),
                });
                self.sessions.insert(
                    addr,
                    Local {
                        s: s.clone(),
                        conn,
                        nonce,
                        last_rx: now,
                        msgs: 0,
                        bytes: 0,
                        recv_next: 1,
                        ooo: BTreeMap::new(),
                    },
                );
                self.stats.accepted.fetch_add(1, Ordering::Relaxed);
                self.inbox.push(NetEv::Open { conn, session: s });
                let mut r = [0u8; 13];
                r[0] = K_ACCEPT;
                r[1..9].copy_from_slice(&nonce.to_le_bytes());
                r[9..13].copy_from_slice(&id.to_le_bytes());
                self.reply(addr, &r);
            }
            K_DATA => {
                let Some(pd) = parse_data_header(d) else { return };
                let Some(l) = self.sessions.get_mut(&addr) else { return };
                if pd.session != l.s.id {
                    return;
                }
                l.last_rx = now;
                l.bytes += d.len();
                l.s.peer_ack.fetch_max(pd.ack, Ordering::Release);

                let conn = l.conn;
                let mut ok = l.bytes <= MAX_BYTES_PER_TICK;
                let mut count = 0u32;

                if pd.rel_count > 0 {
                    let mut p = 0usize;
                    let rb = pd.rel_bytes;
                    for _ in 0..pd.rel_count {
                        let seq = u32::from_le_bytes(rb[p..p + 4].try_into().unwrap());
                        let len = u16::from_le_bytes([rb[p + 4], rb[p + 5]]) as usize;
                        p += REL_HDR;
                        let body = &rb[p..p + len];
                        p += len;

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
                    l.s.recv_next.store(l.recv_next, Ordering::Release);
                }

                l.msgs += count;
                if !ok || l.msgs > MAX_MSGS_PER_TICK {
                    self.close(addr, true);
                }
            }
            K_BYE
                if self
                    .sessions
                    .get(&addr)
                    .is_some_and(|l| d.len() >= 5 && u32::from_le_bytes(d[1..5].try_into().unwrap()) == l.s.id) =>
            {
                self.close(addr, false);
            }
            _ => {}
        }
    }
}

fn deliver(body: &[u8], conn: u32, inbox: &mut Vec<NetEv>, count: &mut u32) -> bool {
    match for_each_frame(body, |op, payload| match parse_client(op, payload) {
        Some(CMsg::UnknownExt) => {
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

fn run_rx_group(mut ports: Vec<IoThread>, h: Arc<IoHandle>, mut poll: Poll) {
    let mut events = Events::with_capacity(64);
    let mut last_sweep = Instant::now();
    #[cfg(not(target_os = "linux"))]
    let mut buf = vec![0u8; 65536];
    #[cfg(target_os = "linux")]
    let mut rx_batch = LinuxRxBatch::new(64);

    loop {
        let _ = poll.poll(&mut events, Some(Duration::from_millis(20)));
        let now = Instant::now();
        if h.take_flush() {
            for p in &mut ports {
                p.reset_rate_limits();
            }
        }
        for ev in &events {
            let idx = ev.token().0;
            if idx < ports.len() {
                #[cfg(target_os = "linux")]
                ports[idx].drain_socket(&mut rx_batch, now);
                #[cfg(not(target_os = "linux"))]
                ports[idx].drain_socket(&mut buf, now);
            }
        }
        if now - last_sweep >= Duration::from_millis(100) {
            last_sweep = now;
            for p in &mut ports {
                p.sweep(now);
            }
        }
        for p in &mut ports {
            p.flush_inbox();
        }
    }
}

#[cfg(target_os = "linux")]
struct LinuxRxBatch {
    bufs: Vec<[u8; 2048]>,
    addrs: Vec<libc::sockaddr_storage>,
    iovs: Vec<libc::iovec>,
    msgs: Vec<libc::mmsghdr>,
    last_n: usize,
}

#[cfg(target_os = "linux")]
impl LinuxRxBatch {
    fn new(cap: usize) -> Self {
        let mut b = LinuxRxBatch {
            bufs: vec![[0u8; 2048]; cap],
            addrs: (0..cap).map(|_| unsafe { std::mem::zeroed() }).collect(),
            iovs: (0..cap).map(|_| unsafe { std::mem::zeroed() }).collect(),
            msgs: (0..cap).map(|_| unsafe { std::mem::zeroed() }).collect(),
            last_n: 0,
        };
        for i in 0..cap {
            b.iovs[i].iov_base = b.bufs[i].as_mut_ptr() as *mut _;
            b.iovs[i].iov_len = b.bufs[i].len();
            b.msgs[i].msg_hdr.msg_name = &mut b.addrs[i] as *mut _ as *mut _;
            b.msgs[i].msg_hdr.msg_namelen = std::mem::size_of::<libc::sockaddr_storage>() as libc::socklen_t;
            b.msgs[i].msg_hdr.msg_iov = &mut b.iovs[i];
            b.msgs[i].msg_hdr.msg_iovlen = 1;
        }
        b
    }

    fn recv(&mut self, fd: libc::c_int) -> usize {
        let reset = self.last_n.max(1).min(self.msgs.len());
        for m in &mut self.msgs[..reset] {
            m.msg_hdr.msg_namelen = std::mem::size_of::<libc::sockaddr_storage>() as libc::socklen_t;
            m.msg_hdr.msg_flags = 0;
            m.msg_len = 0;
        }
        loop {
            let r = unsafe {
                libc::recvmmsg(fd, self.msgs.as_mut_ptr(), self.msgs.len() as libc::c_uint, libc::MSG_DONTWAIT, std::ptr::null_mut())
            };
            if r < 0 {
                let err = std::io::Error::last_os_error();
                if err.kind() == ErrorKind::Interrupted {
                    continue;
                }
                self.last_n = 0;
                return 0;
            }
            self.last_n = r as usize;
            return r as usize;
        }
    }

    fn get(&self, i: usize) -> Option<(&[u8], SocketAddr)> {
        if self.msgs[i].msg_hdr.msg_flags & libc::MSG_TRUNC != 0 {
            return None;
        }
        let n = self.msgs[i].msg_len as usize;
        let data = &self.bufs[i][..n.min(self.bufs[i].len())];
        let ss = &self.addrs[i];
        let addr = unsafe {
            let fam = ss.ss_family as libc::c_int;
            if fam == libc::AF_INET {
                let s4 = &*(ss as *const libc::sockaddr_storage as *const libc::sockaddr_in);
                let ip = std::net::Ipv4Addr::from(s4.sin_addr.s_addr.to_ne_bytes());
                let port = u16::from_be(s4.sin_port);
                SocketAddr::from((ip, port))
            } else if fam == libc::AF_INET6 {
                let s6 = &*(ss as *const libc::sockaddr_storage as *const libc::sockaddr_in6);
                let ip = std::net::Ipv6Addr::from(s6.sin6_addr.s6_addr);
                let port = u16::from_be(s6.sin6_port);
                SocketAddr::from((ip, port))
            } else {
                return None;
            }
        };
        Some((data, addr))
    }
}

// ------------------------------------------------------------ send side

struct Out {
    addr: SocketAddr,
    /// Optional reliable-only prefix segments (multiples of `DGRAM_MAX`) sent before shared tile segments.
    rel_prefix: Vec<u8>,
    /// Optional 21-byte `DATA` headers for each shared tile segment (`k * DATA_HDR`).
    shared_hdrs: Vec<u8>,
    /// Shared pre-framed `k * TILE_SEG_BYTES` `S_STATE` payloads instanced across viewers in the same cell.
    shared: Option<Arc<Vec<u8>>>,
    /// Private trailing segments (private `STATE` + `TICK_END`, or full packet when `shared` is `None`).
    buf: Vec<u8>,
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    segs: usize,
}

#[cfg(target_os = "linux")]
#[derive(Default)]
struct LinuxTxScratch {
    addrs: Vec<libc::sockaddr_in>,
    iovs: Vec<libc::iovec>,
    iov_ranges: Vec<(usize, usize)>,
    cmsgs: Vec<[u64; 4]>,
    msgs: Vec<libc::mmsghdr>,
    segs: Vec<usize>,
}

// SAFETY: `LinuxTxScratch` is owned exclusively by one `WorkerTx` and only holds
// transient pointers populated and consumed within a single `send_batch_linux` call.
#[cfg(target_os = "linux")]
unsafe impl Send for LinuxTxScratch {}

/// Per-worker TX batcher: processes whole sockets exclusively with zero locking and
/// reuses pooled buffers + Linux `sendmmsg` GSO scatter-gather `iovec` scratch across ticks.
pub struct WorkerTx {
    cur_sock: usize,
    queue: Vec<Out>,
    pool: Vec<Vec<u8>>,
    #[cfg(target_os = "linux")]
    scratch: LinuxTxScratch,
}

impl Default for WorkerTx {
    fn default() -> Self {
        WorkerTx {
            cur_sock: usize::MAX,
            queue: Vec::with_capacity(BATCH),
            pool: Vec::with_capacity(64),
            #[cfg(target_os = "linux")]
            scratch: LinuxTxScratch::default(),
        }
    }
}

impl WorkerTx {
    #[inline]
    pub fn set_sock(&mut self, sock_idx: usize, stats: &NetStats) {
        if self.cur_sock != sock_idx {
            self.flush(stats);
            self.cur_sock = sock_idx;
        }
    }

    #[inline]
    fn take_buf(&mut self) -> Vec<u8> {
        let mut b = self.pool.pop().unwrap_or_else(|| Vec::with_capacity(4 * DGRAM_MAX));
        b.clear();
        b
    }

    #[inline]
    fn return_buf(&mut self, b: Vec<u8>) {
        if b.capacity() > 0 && self.pool.len() < 128 {
            self.pool.push(b);
        }
    }

    #[inline]
    fn push(&mut self, out: Out, stats: &NetStats) {
        self.queue.push(out);
        if self.queue.len() >= BATCH {
            self.flush(stats);
        }
    }

    pub fn flush(&mut self, stats: &NetStats) {
        if self.queue.is_empty() || self.cur_sock >= sockets().len() {
            return;
        }
        let sock = &sockets()[self.cur_sock];
        #[cfg(target_os = "linux")]
        let (dropped, bytes) = send_batch_linux(sock, &self.queue, &mut self.scratch);
        #[cfg(not(target_os = "linux"))]
        let (dropped, bytes) = send_batch_portable(sock, &self.queue);

        stats.bytes_out.fetch_add(bytes as u64, Ordering::Relaxed);
        if dropped > 0 {
            stats.tx_drops.fetch_add(dropped as u64, Ordering::Relaxed);
        }
        let mut drained = std::mem::take(&mut self.queue);
        for o in drained.drain(..) {
            self.return_buf(o.buf);
            self.return_buf(o.rel_prefix);
            self.return_buf(o.shared_hdrs);
        }
        self.queue = drained;
    }
}

#[inline]
fn send_out_portable(sock: &UdpSocket, o: &Out) -> (usize, usize) {
    let (mut dropped, mut bytes) = (0usize, 0usize);
    if !o.rel_prefix.is_empty() {
        for d in o.rel_prefix.chunks(DGRAM_MAX) {
            match sock.send_to(d, o.addr) {
                Ok(n) => bytes += n,
                Err(_) => dropped += 1,
            }
        }
    }
    if let Some(sh) = &o.shared {
        let k = sh.len() / TILE_SEG_BYTES;
        let mut dgram = [0u8; DGRAM_MAX];
        for j in 0..k {
            dgram[..DATA_HDR].copy_from_slice(&o.shared_hdrs[j * DATA_HDR..(j + 1) * DATA_HDR]);
            dgram[DATA_HDR..].copy_from_slice(&sh[j * TILE_SEG_BYTES..(j + 1) * TILE_SEG_BYTES]);
            match sock.send_to(&dgram, o.addr) {
                Ok(n) => bytes += n,
                Err(_) => dropped += 1,
            }
        }
    }
    for d in o.buf.chunks(DGRAM_MAX) {
        match sock.send_to(d, o.addr) {
            Ok(n) => bytes += n,
            Err(_) => dropped += 1,
        }
    }
    (dropped, bytes)
}

#[cfg(target_os = "linux")]
fn send_batch_linux(sock: &UdpSocket, q: &[Out], sc: &mut LinuxTxScratch) -> (usize, usize) {
    use std::os::fd::AsRawFd;
    const SOL_UDP: libc::c_int = 17;
    const UDP_SEGMENT: libc::c_int = 103;
    sc.addrs.clear();
    sc.iovs.clear();
    sc.iov_ranges.clear();
    sc.msgs.clear();
    sc.segs.clear();
    if sc.cmsgs.len() < q.len() {
        sc.cmsgs.resize(q.len(), [0u64; 4]);
    }
    let (mut v6_dropped, mut v6_bytes) = (0usize, 0usize);
    for o in q {
        match o.addr {
            SocketAddr::V4(v4) => {
                sc.addrs.push(libc::sockaddr_in {
                    sin_family: libc::AF_INET as libc::sa_family_t,
                    sin_port: v4.port().to_be(),
                    sin_addr: libc::in_addr { s_addr: u32::from_ne_bytes(v4.ip().octets()) },
                    sin_zero: [0; 8],
                });
                let iov_start = sc.iovs.len();
                if !o.rel_prefix.is_empty() {
                    sc.iovs.push(libc::iovec {
                        iov_base: o.rel_prefix.as_ptr() as *mut _,
                        iov_len: o.rel_prefix.len(),
                    });
                }
                if let Some(sh) = &o.shared {
                    let k = sh.len() / TILE_SEG_BYTES;
                    for j in 0..k {
                        sc.iovs.push(libc::iovec {
                            iov_base: unsafe { o.shared_hdrs.as_ptr().add(j * DATA_HDR) } as *mut _,
                            iov_len: DATA_HDR,
                        });
                        sc.iovs.push(libc::iovec {
                            iov_base: unsafe { sh.as_ptr().add(j * TILE_SEG_BYTES) } as *mut _,
                            iov_len: TILE_SEG_BYTES,
                        });
                    }
                }
                sc.iovs.push(libc::iovec { iov_base: o.buf.as_ptr() as *mut _, iov_len: o.buf.len() });
                sc.iov_ranges.push((iov_start, sc.iovs.len() - iov_start));
                sc.segs.push(o.segs);
            }
            SocketAddr::V6(_) => {
                let (d, b) = send_out_portable(sock, o);
                v6_dropped += d;
                v6_bytes += b;
            }
        }
    }
    let n = sc.iov_ranges.len();
    for i in 0..n {
        let mut h: libc::msghdr = unsafe { std::mem::zeroed() };
        let (iov_start, iov_len) = sc.iov_ranges[i];
        h.msg_name = &mut sc.addrs[i] as *mut _ as *mut _;
        h.msg_namelen = std::mem::size_of::<libc::sockaddr_in>() as libc::socklen_t;
        h.msg_iov = unsafe { sc.iovs.as_mut_ptr().add(iov_start) };
        h.msg_iovlen = iov_len as _;
        if sc.segs[i] > 1 {
            sc.cmsgs[i] = [0u64; 4];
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
            let err = std::io::Error::last_os_error();
            if err.kind() == ErrorKind::Interrupted {
                continue;
            }
            // If kernel/NIC rejects UDP_SEGMENT GSO (EINVAL/EIO/EPERM), fall back to plain datagrams.
            if matches!(err.raw_os_error(), Some(libc::EINVAL | libc::EIO | libc::EPERM)) {
                for o in q.iter().filter(|o| o.addr.is_ipv4()).skip(done) {
                    let (d, b) = send_out_portable(sock, o);
                    v6_dropped += d;
                    bytes += b;
                }
                return (v6_dropped, v6_bytes + bytes);
            }
            break;
        }
        for m in &sc.msgs[done..done + r as usize] {
            bytes += m.msg_len as usize;
        }
        done += r as usize;
    }
    (v6_dropped + sc.segs[done..].iter().sum::<usize>(), v6_bytes + bytes)
}

#[cfg(not(target_os = "linux"))]
fn send_batch_portable(sock: &UdpSocket, q: &[Out]) -> (usize, usize) {
    let (mut dropped, mut bytes) = (0, 0);
    for o in q {
        let (d, b) = send_out_portable(sock, o);
        dropped += d;
        bytes += b;
    }
    (dropped, bytes)
}

/// Zero-copy direct datagram packer: writes reliable frames, chunks raw 13-byte
/// STATE slices straight into S_STATE frames (no intermediate S_STATE frame build
/// or re-parse!), and appends S_TICK_END.
struct DirectPacker {
    buf: Vec<u8>,
    start: usize,
    nrel_at: usize,
    n: u16,
    segs: usize,
    seg_offset: usize,
    hdr: (u32, u32, u32, u32),
}

impl DirectPacker {
    #[inline]
    fn new(buf: Vec<u8>, hdr: (u32, u32, u32, u32)) -> Self {
        Self::new_at(buf, hdr, 0)
    }

    #[inline]
    fn new_at(buf: Vec<u8>, hdr: (u32, u32, u32, u32), seg_offset: usize) -> Self {
        let mut p = DirectPacker { buf, start: 0, nrel_at: 0, n: 0, segs: 0, seg_offset, hdr };
        p.open();
        p
    }

    #[inline]
    fn open(&mut self) {
        self.start = self.buf.len();
        let (s, a, t, r) = self.hdr;
        self.nrel_at = put_data_header(&mut self.buf, s, a, t, r, (self.seg_offset + self.segs) as u8, 0);
        self.n = 0;
        self.segs += 1;
    }

    #[inline]
    fn room(&self) -> usize {
        DGRAM_MAX - (self.buf.len() - self.start)
    }

    #[inline]
    fn has_content(&self) -> bool {
        self.buf.len() - self.start > DATA_HDR
    }

    #[inline]
    fn next_seg(&mut self) {
        set_nrel(&mut self.buf, self.nrel_at, self.n);
        self.buf.resize(self.start + DGRAM_MAX, 0);
        self.open();
    }

    #[inline]
    fn rel(&mut self, seq: u32, body: &[u8]) {
        if REL_HDR + body.len() > self.room() && self.has_content() {
            self.next_seg();
        }
        put_rel(&mut self.buf, seq, body);
        self.n += 1;
    }

    /// Pack contiguous raw 13-byte STATE records directly into S_STATE frames
    /// across datagram boundaries using bulk memcpy.
    #[inline]
    fn raw_state(&mut self, tick: u32, mut recs: &[u8]) {
        const STATE_HDR: usize = 9; // u16 len + u8 op + u32 tick + u16 n
        let tick_le = tick.to_le_bytes();
        while !recs.is_empty() {
            let fit = self.room().saturating_sub(STATE_HDR) / STATE_RECORD;
            if fit == 0 {
                self.next_seg();
                continue;
            }
            let k = fit.min(recs.len() / STATE_RECORD);
            let bytes = k * STATE_RECORD;
            let body_len = (1 + 4 + 2 + bytes) as u16;
            self.buf.extend_from_slice(&body_len.to_le_bytes());
            self.buf.push(S_STATE);
            self.buf.extend_from_slice(&tick_le);
            self.buf.extend_from_slice(&(k as u16).to_le_bytes());
            self.buf.extend_from_slice(&recs[..bytes]);
            recs = &recs[bytes..];
        }
    }

    /// Append the 21-byte core S_TICK_END frame directly.
    #[inline]
    fn tick_end(&mut self, tick: u32, move_seq: u32, x: f32, y: f32, flags: u8, layer: u8) {
        const TICK_END_FRAME_LEN: usize = 21; // u16 len(19) + u8 op + 18 bytes payload
        if self.room() < TICK_END_FRAME_LEN && self.has_content() {
            self.next_seg();
        }
        self.buf.extend_from_slice(&19u16.to_le_bytes());
        self.buf.push(S_TICK_END);
        self.buf.extend_from_slice(&tick.to_le_bytes());
        self.buf.extend_from_slice(&move_seq.to_le_bytes());
        self.buf.extend_from_slice(&x.to_le_bytes());
        self.buf.extend_from_slice(&y.to_le_bytes());
        self.buf.push(flags);
        self.buf.push(layer);
    }

    #[inline]
    fn finish(mut self) -> (Vec<u8>, usize) {
        let total = self.seg_offset + self.segs;
        set_nrel(&mut self.buf, self.nrel_at, self.n);
        let nseg = total as u8;
        for k in 0..self.segs {
            self.buf[k * DGRAM_MAX + NSEG_AT] = nseg;
        }
        (self.buf, self.segs)
    }

    #[inline]
    fn finish_padded_prefix(mut self) -> (Vec<u8>, usize) {
        set_nrel(&mut self.buf, self.nrel_at, self.n);
        self.buf.resize(self.start + DGRAM_MAX, 0);
        (self.buf, self.segs)
    }
}

/// Lock-free per-client tick send using zero-alloc compacting `UdpTxState`,
/// optional tile-shared `S_STATE` instancing (`iovec` zero-memcpy on Linux), and `WorkerTx`.
#[allow(clippy::too_many_arguments)]
pub fn send_tick(
    s: &Session,
    tx_st: &mut UdpTxState,
    wtx: &mut WorkerTx,
    events: &[u8],
    bcast: &[Arc<Vec<u8>>],
    rel: &[u8],
    shared_tile: Option<&Arc<Vec<u8>>>,
    raw_state: &[u8],
    tick: u32,
    move_seq: u32,
    x: f32,
    y: f32,
    flags: u8,
    layer: u8,
    stats: &NetStats,
) -> u64 {
    // 1. Drain acked reliable messages using atomic peer_ack (ZERO mutex, ZERO heap free!)
    let peer_ack = s.peer_ack.load(Ordering::Acquire);
    tx_st.ack(peer_ack);

    // 2. Enqueue new reliable frames directly into the compacting byte buffer
    if !events.is_empty() {
        split_frames(events, |c| tx_st.push_rel(c));
    }
    for b in bcast {
        tx_st.push_rel(b);
    }
    if !rel.is_empty() {
        split_frames(rel, |c| tx_st.push_rel(c));
    }

    if tx_st.backlog() > MAX_BACKLOG {
        stats.slow_kicks.fetch_add(1, Ordering::Relaxed);
        s.kill.store(true, Ordering::Relaxed);
        return 0;
    }

    let recv_next = s.recv_next.load(Ordering::Acquire);
    let hdr = (s.id, recv_next, tick, tx_st.next_seq);

    let shared_k = shared_tile.map(|sh| sh.len() / TILE_SEG_BYTES).unwrap_or(0);
    let has_due_rel = tx_st
        .msgs
        .iter()
        .any(|m| m.sent_tick == NEVER || tick.wrapping_sub(m.sent_tick) >= RESEND_TICKS);

    // Use scatter-gather `iovec` tile instancing whenever there are no reliable frames to prefix
    // (zero extra datagrams!) OR >= 2 full shared segments (saves >= 2.7 KB per viewer).
    if shared_k > 0 && (!has_due_rel || shared_k >= 2) {
        let sh = shared_tile.unwrap();
        // Pack reliable frames (if any due) into `rel_prefix` first so wire order stays strictly
        // reliable -> shared STATE -> private STATE -> TICK_END.
        let mut rel_prefix = Vec::new();
        let mut r_segs = 0usize;
        if has_due_rel {
            let mut rpk = DirectPacker::new_at(wtx.take_buf(), hdr, 0);
            let mut sent_rel = 0usize;
            for m in tx_st.msgs.iter_mut() {
                if m.sent_tick != NEVER && tick.wrapping_sub(m.sent_tick) < RESEND_TICKS {
                    continue;
                }
                if sent_rel > 0 && sent_rel + m.len as usize > REL_BUDGET {
                    break;
                }
                let off = m.off as usize;
                let len = m.len as usize;
                rpk.rel(m.seq, &tx_st.buf[off..off + len]);
                m.sent_tick = tick;
                sent_rel += len;
            }
            let (rbuf, rcnt) = rpk.finish_padded_prefix();
            rel_prefix = rbuf;
            r_segs = rcnt;
        }

        // Pack private STATE + TICK_END starting at seg_offset = r_segs + shared_k
        let mut tpk = DirectPacker::new_at(wtx.take_buf(), hdr, r_segs + shared_k);
        tpk.raw_state(tick, raw_state);
        tpk.tick_end(tick, move_seq, x, y, flags, layer);
        let (tail_buf, t_segs) = tpk.finish();

        let total_segs = r_segs + shared_k + t_segs;
        let nseg = total_segs as u8;
        for j in 0..r_segs {
            rel_prefix[j * DGRAM_MAX + NSEG_AT] = nseg;
        }
        let mut shared_hdrs = wtx.take_buf();
        shared_hdrs.reserve(shared_k * DATA_HDR);
        let (sid, ack, tk, rnext) = hdr;
        for j in 0..shared_k {
            put_data_header(&mut shared_hdrs, sid, ack, tk, rnext, (r_segs + j) as u8, nseg);
        }

        let total_bytes = (rel_prefix.len() + shared_k * DGRAM_MAX + tail_buf.len()) as u64;
        if total_segs <= MAX_SEGS {
            wtx.push(
                Out {
                    addr: s.addr,
                    rel_prefix,
                    shared_hdrs,
                    shared: Some(sh.clone()),
                    buf: tail_buf,
                    segs: total_segs,
                },
                stats,
            );
            return total_bytes;
        }
        // Pathological >40 segment fallback: materialize into MAX_SEGS chunks
        let mut flat = Vec::with_capacity(total_bytes as usize);
        flat.extend_from_slice(&rel_prefix);
        for j in 0..shared_k {
            flat.extend_from_slice(&shared_hdrs[j * DATA_HDR..(j + 1) * DATA_HDR]);
            flat.extend_from_slice(&sh[j * TILE_SEG_BYTES..(j + 1) * TILE_SEG_BYTES]);
        }
        flat.extend_from_slice(&tail_buf);
        wtx.return_buf(rel_prefix);
        wtx.return_buf(shared_hdrs);
        wtx.return_buf(tail_buf);
        for chunk in flat.chunks(MAX_SEGS * DGRAM_MAX) {
            let sgs = chunk.len().div_ceil(DGRAM_MAX);
            let mut b = wtx.take_buf();
            b.extend_from_slice(chunk);
            wtx.push(
                Out {
                    addr: s.addr,
                    rel_prefix: Vec::new(),
                    shared_hdrs: Vec::new(),
                    shared: None,
                    buf: b,
                    segs: sgs,
                },
                stats,
            );
        }
        return total_bytes;
    }

    let mut pk = DirectPacker::new(wtx.take_buf(), hdr);
    let mut sent_rel = 0usize;
    for m in tx_st.msgs.iter_mut() {
        if m.sent_tick != NEVER && tick.wrapping_sub(m.sent_tick) < RESEND_TICKS {
            continue;
        }
        if sent_rel > 0 && sent_rel + m.len as usize > REL_BUDGET {
            break;
        }
        let off = m.off as usize;
        let len = m.len as usize;
        pk.rel(m.seq, &tx_st.buf[off..off + len]);
        m.sent_tick = tick;
        sent_rel += len;
    }
    // If a single shared tile segment fell back here (to avoid wasting a padded rel_prefix datagram),
    // append its 105 pre-collected records right after the reliable frames!
    if shared_k > 0 {
        let sh = shared_tile.unwrap();
        for seg in sh.chunks_exact(TILE_SEG_BYTES) {
            pk.raw_state(tick, &seg[9..9 + TILE_SEG_RECS * STATE_RECORD]);
        }
    }
    pk.raw_state(tick, raw_state);
    pk.tick_end(tick, move_seq, x, y, flags, layer);
    let (buf, segs) = pk.finish();
    let total = buf.len() as u64;
    if segs <= MAX_SEGS {
        wtx.push(
            Out {
                addr: s.addr,
                rel_prefix: Vec::new(),
                shared_hdrs: Vec::new(),
                shared: None,
                buf,
                segs,
            },
            stats,
        );
    } else {
        for chunk in buf.chunks(MAX_SEGS * DGRAM_MAX) {
            let sgs = chunk.len().div_ceil(DGRAM_MAX);
            let mut b = wtx.take_buf();
            b.extend_from_slice(chunk);
            wtx.push(
                Out {
                    addr: s.addr,
                    rel_prefix: Vec::new(),
                    shared_hdrs: Vec::new(),
                    shared: None,
                    buf: b,
                    segs: sgs,
                },
                stats,
            );
        }
        wtx.return_buf(buf);
    }
    total
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_data_header_rejects_truncated_rel_atomically() {
        let mut d = Vec::new();
        let nrel_at = put_data_header(&mut d, 7, 1, 0, 3, 0, 1);
        set_nrel(&mut d, nrel_at, 2);
        put_rel(&mut d, 1, b"hello");
        // Second chunk claims 50 bytes, but only 3 are present
        d.extend_from_slice(&2u32.to_le_bytes());
        d.extend_from_slice(&50u16.to_le_bytes());
        d.extend_from_slice(&[1, 2, 3]);
        assert!(parse_data_header(&d).is_none(), "truncated rel chunk must reject entire datagram");

        // Complete valid 2-chunk datagram succeeds
        let mut ok = Vec::new();
        let at = put_data_header(&mut ok, 7, 1, 0, 3, 0, 1);
        set_nrel(&mut ok, at, 2);
        put_rel(&mut ok, 1, b"hello");
        put_rel(&mut ok, 2, b"world");
        let pd = parse_data_header(&ok).expect("valid datagram");
        assert_eq!(pd.session, 7);
        assert_eq!(pd.rel_count, 2);
    }

    #[test]
    fn direct_packer_splits_across_1400b_segments_with_exact_nseg() {
        let mut pk = DirectPacker::new(Vec::with_capacity(4096), (99, 1, 42, 3));
        pk.rel(1, &[0u8; 600]);
        pk.rel(2, &[0u8; 900]); // forces segment split
        let raw = vec![0xAAu8; 250 * STATE_RECORD]; // 3,250 bytes -> spans multiple segments
        pk.raw_state(42, &raw);
        pk.tick_end(42, 10, 123.0, 456.0, 0x05, 1);
        let (buf, segs) = pk.finish();
        assert!(segs >= 4);
        assert_eq!(buf.len().div_ceil(DGRAM_MAX), segs);
        for (i, chunk) in buf.chunks(DGRAM_MAX).enumerate() {
            assert!(chunk.len() <= DGRAM_MAX);
            assert_eq!(chunk[0], K_DATA);
            assert_eq!(chunk[17], i as u8);
            assert_eq!(chunk[NSEG_AT], segs as u8);
            if i + 1 < segs {
                assert_eq!(chunk.len(), DGRAM_MAX, "non-final segment must be padded to DGRAM_MAX for UDP GSO");
            }
        }
    }

    #[test]
    fn io_thread_handshake_ooo_reassembly_and_malformed_close() {
        let std_sock = UdpSocket::bind("127.0.0.1:0").expect("bind server sock");
        std_sock.set_nonblocking(true).unwrap();
        let peer = UdpSocket::bind("127.0.0.1:0").expect("bind peer sock");
        peer.set_read_timeout(Some(Duration::from_millis(500))).unwrap();
        let peer_addr = peer.local_addr().unwrap();

        let poll = Poll::new().unwrap();
        let waker = Waker::new(poll.registry(), Token(usize::MAX)).unwrap();
        let h = Arc::new(IoHandle::new(waker));
        let stats = Arc::new(NetStats::default());
        let mut io = IoThread::new(0, MioUdp::from_std(std_sock), h, stats, RandomState::new());
        let now = Instant::now();

        // 1. Short HELLO ignored; valid 32B HELLO gets 17B CHALLENGE
        let nonce = 0xDEAD_BEEF_u64;
        let mut short_hello = vec![K_HELLO];
        short_hello.extend_from_slice(&nonce.to_le_bytes());
        io.on_datagram(&short_hello, peer_addr, now);
        assert!(io.sessions.is_empty());

        let mut hello = vec![0u8; HELLO_MIN];
        hello[0] = K_HELLO;
        hello[1..9].copy_from_slice(&nonce.to_le_bytes());
        io.on_datagram(&hello, peer_addr, now);
        let mut rbuf = [0u8; 64];
        let (n, _) = peer.recv_from(&mut rbuf).expect("CHALLENGE reply");
        assert_eq!(n, 17);
        assert_eq!(rbuf[0], K_CHALLENGE);
        let cookie = u64::from_le_bytes(rbuf[9..17].try_into().unwrap());

        // 2. CONNECT establishes session and returns 13B ACCEPT
        let mut conn_pkt = [0u8; 17];
        conn_pkt[0] = K_CONNECT;
        conn_pkt[1..9].copy_from_slice(&nonce.to_le_bytes());
        conn_pkt[9..17].copy_from_slice(&cookie.to_le_bytes());
        io.on_datagram(&conn_pkt, peer_addr, now);
        let (n, _) = peer.recv_from(&mut rbuf).expect("ACCEPT reply");
        assert_eq!(n, 13);
        assert_eq!(rbuf[0], K_ACCEPT);
        let sid = u32::from_le_bytes(rbuf[9..13].try_into().unwrap());
        assert_eq!(io.inbox.len(), 1);
        assert!(matches!(io.inbox[0], NetEv::Open { .. }));

        // 3. Out-of-order seq 2 buffered, then seq 1 delivers both in order
        let mut f2 = Vec::new();
        let a2 = crate::proto::begin(&mut f2, crate::proto::C_SYNC);
        crate::proto::end(&mut f2, a2);
        let mut d2 = Vec::new();
        let at2 = put_data_header(&mut d2, sid, 1, 0, 3, 0, 1);
        set_nrel(&mut d2, at2, 1);
        put_rel(&mut d2, 2, &f2);
        io.on_datagram(&d2, peer_addr, now);
        assert_eq!(io.inbox.len(), 1, "seq 2 must wait for seq 1");

        let mut f1 = Vec::new();
        let a1 = crate::proto::begin(&mut f1, crate::proto::C_HELLO);
        crate::proto::Put::str(&mut f1, "Tester");
        crate::proto::end(&mut f1, a1);
        let mut d1 = Vec::new();
        let at1 = put_data_header(&mut d1, sid, 1, 0, 2, 0, 1);
        set_nrel(&mut d1, at1, 1);
        put_rel(&mut d1, 1, &f1);
        io.on_datagram(&d1, peer_addr, now);
        assert_eq!(io.inbox.len(), 3, "seq 1 + buffered seq 2 must deliver in order");
        assert!(matches!(io.inbox[1], NetEv::Msg { msg: CMsg::Hello { .. }, .. }));
        assert!(matches!(io.inbox[2], NetEv::Msg { msg: CMsg::Sync, .. }));
        assert_eq!(io.sessions[&peer_addr].s.recv_next.load(Ordering::Acquire), 3);

        // 4. Malformed core opcode (< 0xA0) closes session and emits K_BYE
        let bad_frame = [1u8, 0, 0x55];
        let mut dbad = Vec::new();
        let atb = put_data_header(&mut dbad, sid, 1, 0, 4, 0, 1);
        set_nrel(&mut dbad, atb, 1);
        put_rel(&mut dbad, 3, &bad_frame);
        io.on_datagram(&dbad, peer_addr, now);
        assert!(!io.sessions.contains_key(&peer_addr), "malformed core frame must close session");
        assert!(matches!(io.inbox.last(), Some(NetEv::Close { .. })));
        let (n, _) = peer.recv_from(&mut rbuf).expect("BYE reply");
        assert_eq!(n, 5);
        assert_eq!(rbuf[0], K_BYE);
    }
}
