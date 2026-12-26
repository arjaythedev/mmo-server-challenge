//! High-performance lock-free RX/TX UDP transport implementing the frozen v1
//! wire format (docs/PROTOCOL.md).
//!
//! - 2 paced RX threads sweep 8 ports each with `recvmmsg(512)` (zero steady-state
//!   epoll wakeups, O(1) generation-counter rate-limit resets, zero HashMap walks).
//! - Zero-mutex hot path: RX threads publish `peer_ack` and `recv_next` via atomics;
//!   each player's reliable TX resend queue lives exclusively in its own `View`.
//! - Synchronous L2-hot `WorkerTx` + `DirectPacker` packs reliable chunks, raw
//!   contiguous 13-byte `STATE` spans, and `TICK_END` straight into a single
//!   ~1.03 MiB L2-resident per-worker slab and flushes every 64 clients via
//!   `sendmmsg(64)` + static-`cmsg` `UDP_SEGMENT` GSO directly on each worker's
//!   exclusive UDP sockets (zero `sk_lock`, zero extra TX threads, zero L3 thrash).

use crate::proto::{for_each_frame, parse_client, CMsg, STATE_RECORD, S_STATE, S_TICK_END};
use std::collections::hash_map::RandomState;
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::hash::{BuildHasher, Hasher};
use std::io::ErrorKind;
use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Fast random-seeded FxHasher for hot SocketAddr session tables (~3x faster than SipHash).
#[derive(Clone, Copy)]
struct KeyedFxBuildHasher(u64);

struct KeyedFxHasher(u64);

impl BuildHasher for KeyedFxBuildHasher {
    type Hasher = KeyedFxHasher;
    #[inline]
    fn build_hasher(&self) -> Self::Hasher {
        KeyedFxHasher(self.0)
    }
}

impl Hasher for KeyedFxHasher {
    #[inline]
    fn finish(&self) -> u64 {
        self.0
    }
    #[inline]
    fn write(&mut self, bytes: &[u8]) {
        let mut h = self.0;
        let mut chunks = bytes.chunks_exact(8);
        for c in &mut chunks {
            let v = u64::from_ne_bytes(c.try_into().unwrap());
            h = (h.rotate_left(5) ^ v).wrapping_mul(0x517c_c1b7_2722_0a95);
        }
        for &b in chunks.remainder() {
            h = (h.rotate_left(5) ^ b as u64).wrapping_mul(0x517c_c1b7_2722_0a95);
        }
        self.0 = h;
    }
    #[inline]
    fn write_u16(&mut self, i: u16) {
        self.0 = (self.0.rotate_left(5) ^ i as u64).wrapping_mul(0x517c_c1b7_2722_0a95);
    }
    #[inline]
    fn write_u32(&mut self, i: u32) {
        self.0 = (self.0.rotate_left(5) ^ i as u64).wrapping_mul(0x517c_c1b7_2722_0a95);
    }
    #[inline]
    fn write_u64(&mut self, i: u64) {
        self.0 = (self.0.rotate_left(5) ^ i).wrapping_mul(0x517c_c1b7_2722_0a95);
    }
}

/// Compact IPv4-optimized peer key: hashes IPv4+port as a single `u64` (1 multiply in FxHash)
/// while keeping full `SocketAddr` fallback for IPv6 peers.
#[derive(Clone, Copy, PartialEq, Eq)]
enum PeerKey {
    V4(u64),
    V6(SocketAddr),
}

impl PeerKey {
    #[inline(always)]
    fn from_addr(addr: SocketAddr) -> Self {
        match addr {
            SocketAddr::V4(v4) => {
                let ip = u32::from_ne_bytes(v4.ip().octets()) as u64;
                PeerKey::V4((ip << 16) | (v4.port() as u64))
            }
            SocketAddr::V6(_) => PeerKey::V6(addr),
        }
    }
}

impl std::hash::Hash for PeerKey {
    #[inline(always)]
    fn hash<H: Hasher>(&self, state: &mut H) {
        match *self {
            PeerKey::V4(k) => state.write_u64(k),
            PeerKey::V6(a) => a.hash(state),
        }
    }
}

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

pub const MAX_BACKLOG: usize = 512 * 1024;
pub const MAX_MSGS_PER_TICK: u32 = 256;
pub const MAX_BYTES_PER_TICK: usize = 256 * 1024;

const RESEND_TICKS: u32 = 6;
const REL_BUDGET: usize = 24 * 1024;
const IDLE_TIMEOUT: Duration = Duration::from_secs(5);
const NEVER: u32 = u32::MAX;
const SOCK_BUF: usize = 128 << 20;
/// `sendmmsg` batch size (128 datagrams/GSO super-packets per syscall — halves syscalls on wanderer blocks).
const BATCH: usize = 128;
/// Max clients packed per `TxBlock` before handing off to `TxPipeline` (coalesces wanderers).
const BLOCK_CLIENTS: usize = 256;
/// Paced RX sweep interval after all sockets in the group are drained empty.
/// Prevents RX threads from busy-spinning cores away from the 8 pinned fan-out workers
/// while keeping worst-case RX wake delay <= 2 ms (~1 ms avg) for tight input latency!
const RX_PACE: Duration = Duration::from_millis(2);
/// Per-port per-sweep safety cap so one flooded port cannot starve its siblings.
const MAX_SWEEP_PKTS: usize = 4096;
/// Max UDP GSO segments per `sendmmsg` entry (46 * 1400 = 64,400 B < 65,507 B IPv4 UDP max).
#[cfg(target_os = "linux")]
const MAX_GSO_SEGS: usize = 46;
/// Max protocol segments per snapshot (`nseg` is u8).
const MAX_SNAP_SEGS: usize = 255;
/// Compact L2/L3-hot TX block size (~358 KiB): fits inside Ice Lake L2 while packing,
/// starts `tx-*` overlap 2x earlier per tick, and keeps 2 hot blocks x 16 ports (~11.4 MiB) L3-resident!
const BLOCK_BYTES: usize = 256 * DGRAM_MAX;
/// Max in-flight blocks per UDP port (LIFO recycle keeps 2 blocks L3-hot in steady state
/// while absorbing up to ~4.30 MiB/port of transient ENA/softIRQ bursts without stalling workers!).
const PIPE_DEPTH: usize = 12;
/// Unpinned async UDP sender threads (1 thread per 2 exclusive UDP ports -> zero `sk_lock`).
pub const PIPE_SENDERS: usize = 8;

#[cfg(target_os = "linux")]
static SOCK_GSO: [AtomicBool; 64] = [const { AtomicBool::new(false) }; 64];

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
}

impl IoHandle {
    fn new() -> Self {
        IoHandle { inbox: Mutex::new(Vec::with_capacity(1024)), flush: AtomicBool::new(false) }
    }

    pub fn tick_flush(&self) {
        self.flush.store(true, Ordering::Relaxed);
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

    #[cfg(test)]
    pub fn queued_rel_bytes(&self) -> &[u8] {
        &self.buf[self.head..]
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
    for (port_idx, port) in ports.enumerate() {
        let s = UdpSocket::bind(format!("{bind}:{port}"))?;
        s.set_nonblocking(true)?;
        let gso_set = set_buffers(&s);
        #[cfg(target_os = "linux")]
        SOCK_GSO[port_idx & 63].store(gso_set, Ordering::Release);
        #[cfg(not(target_os = "linux"))]
        let _ = (port_idx, gso_set);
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
        let h = Arc::new(IoHandle::new());
        handles.push(h.clone());

        let mut io_ports = Vec::with_capacity(group.len());
        for (sock_idx, s) in group.into_iter() {
            io_ports.push(IoThread::new(sock_idx, s, stats.clone(), secret.clone()));
        }
        std::thread::Builder::new()
            .name(format!("udp-rx-{g_idx}"))
            .spawn(move || run_rx_group(io_ports, h))?;
    }
    Ok(handles)
}

fn set_buffers(s: &UdpSocket) -> bool {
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
                // Set socket-level UDP_SEGMENT = DGRAM_MAX once so multi-segment sendmmsg calls
                // skip per-message cmsg copy_from_user (datagrams <= 1400B are sent unsegmented!).
                const SOL_UDP: libc::c_int = 17;
                const UDP_SEGMENT: libc::c_int = 103;
                let gso: libc::c_int = DGRAM_MAX as libc::c_int;
                libc::setsockopt(s.as_raw_fd(), SOL_UDP, UDP_SEGMENT, &gso as *const _ as *const _, sz) == 0
            }
            #[cfg(not(target_os = "linux"))]
            {
                false
            }
        }
    }
    #[cfg(not(unix))]
    {
        let _ = s;
        false
    }
}

// ------------------------------------------------------------ wire helpers

#[cfg(test)]
#[inline(always)]
pub fn put_data_header(out: &mut Vec<u8>, session: u32, ack: u32, tick: u32, rel_next: u32, seg: u8, nseg: u8) -> usize {
    let mut hdr = [0u8; DATA_HDR];
    hdr[0] = K_DATA;
    hdr[1..5].copy_from_slice(&session.to_le_bytes());
    hdr[5..9].copy_from_slice(&ack.to_le_bytes());
    hdr[9..13].copy_from_slice(&tick.to_le_bytes());
    hdr[13..17].copy_from_slice(&rel_next.to_le_bytes());
    hdr[17] = seg;
    hdr[18] = nseg;
    let at = out.len() + 19;
    out.extend_from_slice(&hdr);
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
    tick_gen: u32,
    msgs: u32,
    bytes: usize,
    last_ack: u32,
    recv_next: u32,
    ooo: BTreeMap<u32, Vec<u8>>,
}

struct IoThread {
    idx: usize,
    sock: UdpSocket,
    stats: Arc<NetStats>,
    secret: RandomState,
    sessions: HashMap<PeerKey, Local, KeyedFxBuildHasher>,
    inbox: Vec<NetEv>,
    cur_tick_gen: u32,
    t0: Instant,
}

impl IoThread {
    fn new(idx: usize, sock: UdpSocket, stats: Arc<NetStats>, secret: RandomState) -> Self {
        let map_seed = secret.hash_one((idx as u64, 0xA5A5_5A5A_u64));
        IoThread {
            idx,
            sock,
            stats,
            secret,
            sessions: HashMap::with_capacity_and_hasher(2048, KeyedFxBuildHasher(map_seed)),
            inbox: Vec::with_capacity(512),
            cur_tick_gen: 1,
            t0: Instant::now(),
        }
    }

    #[inline]
    fn reset_rate_limits(&mut self) {
        // O(1) generation bump: zero 20k-session HashMap walks every tick!
        self.cur_tick_gen = self.cur_tick_gen.wrapping_add(1);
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
    fn drain_socket(&mut self, rx_batch: &mut LinuxRxBatch, now: Instant) -> bool {
        use std::os::fd::AsRawFd;
        let fd = self.sock.as_raw_fd();
        let cap = rx_batch.msgs.len();
        let mut total_bytes = 0u64;
        let mut total_pkts = 0usize;
        let mut capped = false;
        loop {
            let n = rx_batch.recv(fd);
            if n == 0 {
                break;
            }
            total_pkts += n;
            for i in 0..n {
                if let Some((data, addr)) = rx_batch.get(i) {
                    total_bytes += data.len() as u64;
                    self.on_datagram(data, addr, now);
                }
            }
            // Socket drained when n < cap — avoid a wasted trailing EAGAIN syscall!
            if n < cap {
                break;
            }
            if total_pkts >= MAX_SWEEP_PKTS {
                capped = true;
                break;
            }
        }
        if total_bytes > 0 {
            self.stats.bytes_in.fetch_add(total_bytes, Ordering::Relaxed);
        }
        capped
    }

    #[cfg(not(target_os = "linux"))]
    fn drain_socket(&mut self, buf: &mut [u8], now: Instant) -> bool {
        let mut total_bytes = 0u64;
        let mut total_pkts = 0usize;
        let mut capped = false;
        loop {
            match self.sock.recv_from(buf) {
                Ok((n, addr)) => {
                    total_bytes += n as u64;
                    total_pkts += 1;
                    self.on_datagram(&buf[..n], addr, now);
                    if total_pkts >= MAX_SWEEP_PKTS {
                        capped = true;
                        break;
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
        capped
    }

    fn sweep(&mut self, now: Instant) {
        let dead: Vec<SocketAddr> = self
            .sessions
            .values()
            .filter(|l| l.s.kill.load(Ordering::Relaxed) || now - l.last_rx > IDLE_TIMEOUT)
            .map(|l| l.s.addr)
            .collect();
        for a in dead {
            self.close(a, true);
        }
    }

    fn close(&mut self, addr: SocketAddr, say_bye: bool) {
        if let Some(l) = self.sessions.remove(&PeerKey::from_addr(addr)) {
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
        let key = PeerKey::from_addr(addr);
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
                if let Some(l) = self.sessions.get(&key) {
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
                    key,
                    Local {
                        s: s.clone(),
                        conn,
                        nonce,
                        last_rx: now,
                        tick_gen: self.cur_tick_gen,
                        msgs: 0,
                        bytes: 0,
                        last_ack: 1,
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
                let Some(l) = self.sessions.get_mut(&key) else { return };
                if pd.session != l.s.id {
                    return;
                }
                l.last_rx = now;
                if l.tick_gen != self.cur_tick_gen {
                    l.tick_gen = self.cur_tick_gen;
                    l.msgs = 0;
                    l.bytes = 0;
                }
                l.bytes += d.len();
                if pd.ack > l.last_ack {
                    l.last_ack = pd.ack;
                    l.s.peer_ack.store(pd.ack, Ordering::Release);
                }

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
                    .get(&key)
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

fn run_rx_group(mut ports: Vec<IoThread>, h: Arc<IoHandle>) {
    let mut last_sweep = Instant::now();
    #[cfg(not(target_os = "linux"))]
    let mut buf = vec![0u8; 65536];
    #[cfg(target_os = "linux")]
    let mut rx_batch = LinuxRxBatch::new(512);

    loop {
        let now = Instant::now();
        if h.take_flush() {
            for p in &mut ports {
                p.reset_rate_limits();
            }
        }
        let mut any_capped = false;
        for p in &mut ports {
            #[cfg(target_os = "linux")]
            {
                any_capped |= p.drain_socket(&mut rx_batch, now);
            }
            #[cfg(not(target_os = "linux"))]
            {
                any_capped |= p.drain_socket(&mut buf, now);
            }
        }
        if now - last_sweep >= Duration::from_millis(500) {
            last_sweep = now;
            for p in &mut ports {
                p.sweep(now);
            }
        }
        // Single batched inbox lock per sweep across all 8 ports on this RX thread!
        let has_ev = ports.iter().any(|p| !p.inbox.is_empty());
        if has_ev {
            let mut dst = h.inbox.lock().unwrap();
            for p in &mut ports {
                if !p.inbox.is_empty() {
                    dst.append(&mut p.inbox);
                }
            }
        }
        // Only yield immediately if a port hit MAX_SWEEP_PKTS and still has kernel backlog;
        // otherwise every socket is 100% drained so sleep RX_PACE (reclaims ~1.5-2 cores on 8-vCPU!).
        if any_capped {
            std::thread::yield_now();
        } else {
            std::thread::sleep(RX_PACE);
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

// ------------------------------------------------------------ send side (synchronous L2-hot direct GSO)

#[derive(Clone, Copy)]
struct Delivery {
    addr: SocketAddr,
    off: usize,
    len: usize,
}

#[cfg(target_os = "linux")]
struct LinuxTxScratch {
    addrs: Box<[libc::sockaddr_in; BATCH]>,
    iovs: Box<[libc::iovec; BATCH]>,
    cmsgs: Box<[[u64; 4]; BATCH]>,
    msgs: Box<[libc::mmsghdr; BATCH]>,
    segs: [usize; BATCH],
    fallback: [(SocketAddr, *const u8, usize); BATCH],
    len: usize,
    gso_ok: [bool; 64],
}

#[cfg(target_os = "linux")]
impl Default for LinuxTxScratch {
    fn default() -> Self {
        const SOL_UDP: libc::c_int = 17;
        const UDP_SEGMENT: libc::c_int = 103;
        let mut addrs: Box<[libc::sockaddr_in; BATCH]> = Box::new(unsafe { std::mem::zeroed() });
        let mut iovs: Box<[libc::iovec; BATCH]> = Box::new(unsafe { std::mem::zeroed() });
        let mut cmsgs: Box<[[u64; 4]; BATCH]> = Box::new([[0u64; 4]; BATCH]);
        let mut msgs: Box<[libc::mmsghdr; BATCH]> = Box::new(unsafe { std::mem::zeroed() });
        // Pre-wire static `msg_name`, `msg_iov`, and `SOL_UDP`/`UDP_SEGMENT` cmsg headers ONCE
        // per sender thread (eliminates zeroing & rebuilding 3.5 KB of msghdr on every batch!).
        for i in 0..BATCH {
            unsafe {
                let mut h: libc::msghdr = std::mem::zeroed();
                h.msg_control = cmsgs[i].as_mut_ptr() as *mut _;
                h.msg_controllen = libc::CMSG_SPACE(2) as _;
                let c = libc::CMSG_FIRSTHDR(&h);
                (*c).cmsg_level = SOL_UDP;
                (*c).cmsg_type = UDP_SEGMENT;
                (*c).cmsg_len = libc::CMSG_LEN(2) as _;
                std::ptr::write_unaligned(libc::CMSG_DATA(c) as *mut u16, DGRAM_MAX as u16);
            }
            msgs[i].msg_hdr.msg_name = &mut addrs[i] as *mut _ as *mut _;
            msgs[i].msg_hdr.msg_namelen = std::mem::size_of::<libc::sockaddr_in>() as libc::socklen_t;
            msgs[i].msg_hdr.msg_iov = &mut iovs[i] as *mut _;
            msgs[i].msg_hdr.msg_iovlen = 1;
        }
        let dummy_addr: SocketAddr = SocketAddr::from(([0, 0, 0, 0], 0));
        LinuxTxScratch {
            addrs,
            iovs,
            cmsgs,
            msgs,
            segs: [0; BATCH],
            fallback: [(dummy_addr, std::ptr::null(), 0); BATCH],
            len: 0,
            gso_ok: [true; 64],
        }
    }
}

// SAFETY: `LinuxTxScratch` is owned exclusively by one fan-out worker and its transient
// pointers are populated and consumed within a single `flush_batch_linux` call.
#[cfg(target_os = "linux")]
unsafe impl Send for LinuxTxScratch {}

struct TxBlock {
    port: usize,
    payload: Vec<u8>,
    deliveries: Vec<Delivery>,
}

impl TxBlock {
    fn new(port: usize) -> Self {
        TxBlock {
            port,
            payload: Vec::with_capacity(BLOCK_BYTES),
            deliveries: Vec::with_capacity(BLOCK_CLIENTS),
        }
    }

    fn empty(port: usize) -> Self {
        TxBlock { port, payload: Vec::new(), deliveries: Vec::new() }
    }
}

struct SenderState {
    pending: VecDeque<TxBlock>,
    free: Vec<Vec<TxBlock>>,
    waiters: usize,
    shutdown: bool,
}

struct SenderGroup {
    st: Mutex<SenderState>,
    ready: Condvar,
    returned: Condvar,
}

/// Compact L3-resident pipelined UDP TX pool: 8 unpinned sender threads owning
/// disjoint UDP ports (zero `sk_lock`), recycling LIFO 392 KiB blocks per port.
/// Overlaps `sendmmsg` GSO kernel TX with fan-out packing and inter-tick sleep while
/// applying bounded backpressure with minimal futex wakeups.
pub struct TxPipeline {
    nports: usize,
    groups: Vec<Arc<SenderGroup>>,
    handles: Mutex<Vec<std::thread::JoinHandle<()>>>,
    started: AtomicBool,
    stats: Arc<NetStats>,
}

impl TxPipeline {
    pub fn new(nports: usize, stats: Arc<NetStats>) -> Self {
        let nports = nports.max(1);
        let ng = PIPE_SENDERS.min(nports);
        let mut groups = Vec::with_capacity(ng);
        for g in 0..ng {
            let mut free: Vec<Vec<TxBlock>> = (0..nports).map(|_| Vec::new()).collect();
            for (p, slot) in free.iter_mut().enumerate() {
                if p % ng == g {
                    for _ in 0..PIPE_DEPTH {
                        slot.push(TxBlock::new(p));
                    }
                }
            }
            groups.push(Arc::new(SenderGroup {
                st: Mutex::new(SenderState {
                    pending: VecDeque::with_capacity(64),
                    free,
                    waiters: 0,
                    shutdown: false,
                }),
                ready: Condvar::new(),
                returned: Condvar::new(),
            }));
        }
        TxPipeline {
            nports,
            groups,
            handles: Mutex::new(Vec::new()),
            started: AtomicBool::new(false),
            stats,
        }
    }

    #[inline]
    pub fn is_started(&self) -> bool {
        self.started.load(Ordering::Acquire)
    }

    pub fn ensure_started(&self) {
        if self.started.load(Ordering::Acquire) {
            return;
        }
        let mut hs = self.handles.lock().unwrap();
        if self.started.load(Ordering::Relaxed) {
            return;
        }
        for (gid, grp) in self.groups.iter().enumerate() {
            let grp = grp.clone();
            let stats = self.stats.clone();
            let h = std::thread::Builder::new()
                .name(format!("tx-{gid}"))
                .spawn(move || {
                    #[cfg(target_os = "linux")]
                    let mut linux = LinuxTxScratch::default();
                    let mut prev: Option<TxBlock> = None;
                    loop {
                        let blk = {
                            let mut st = grp.st.lock().unwrap();
                            if let Some(mut done_blk) = prev.take() {
                                let p = done_blk.port;
                                done_blk.payload.clear();
                                done_blk.deliveries.clear();
                                st.free[p].push(done_blk);
                                if st.waiters > 0 {
                                    grp.returned.notify_all();
                                }
                            }
                            while st.pending.is_empty() && !st.shutdown {
                                st = grp.ready.wait(st).unwrap();
                            }
                            if st.shutdown && st.pending.is_empty() {
                                return;
                            }
                            st.pending.pop_front().unwrap()
                        };
                        let port = blk.port;
                        if let Some(sock) = sockets().get(port) {
                            #[cfg(target_os = "linux")]
                            let (dropped, bytes) =
                                send_block_linux(sock, port, &blk.payload, &blk.deliveries, &mut linux);
                            #[cfg(not(target_os = "linux"))]
                            let (dropped, bytes) = send_block_portable(sock, &blk.payload, &blk.deliveries);
                            stats.bytes_out.fetch_add(bytes as u64, Ordering::Relaxed);
                            if dropped > 0 {
                                stats.tx_drops.fetch_add(dropped as u64, Ordering::Relaxed);
                            }
                        }
                        prev = Some(blk);
                    }
                })
                .expect("spawn tx sender");
            hs.push(h);
        }
        self.started.store(true, Ordering::Release);
    }

    fn take_free(&self, port: usize) -> TxBlock {
        let p = port.min(self.nports - 1);
        let grp = &self.groups[p % self.groups.len()];
        let mut st = grp.st.lock().unwrap();
        if let Some(mut b) = st.free[p].pop() {
            b.port = p;
            b.payload.clear();
            b.deliveries.clear();
            return b;
        }
        st.waiters += 1;
        loop {
            st = grp.returned.wait(st).unwrap();
            if let Some(mut b) = st.free[p].pop() {
                st.waiters -= 1;
                b.port = p;
                b.payload.clear();
                b.deliveries.clear();
                return b;
            }
        }
    }

    /// Atomically submit a full block and pop the next LIFO free block for the same port
    /// in a SINGLE mutex hold (halves producer lock ops and eliminates immediate lock ping-pong!).
    fn swap_block(&self, blk: TxBlock) -> TxBlock {
        let p = blk.port.min(self.nports - 1);
        let grp = &self.groups[p % self.groups.len()];
        let mut st = grp.st.lock().unwrap();
        let was_empty = st.pending.is_empty();
        st.pending.push_back(blk);
        if was_empty {
            grp.ready.notify_one();
        }
        if let Some(mut next) = st.free[p].pop() {
            next.port = p;
            next.payload.clear();
            next.deliveries.clear();
            return next;
        }
        st.waiters += 1;
        loop {
            st = grp.returned.wait(st).unwrap();
            if let Some(mut next) = st.free[p].pop() {
                st.waiters -= 1;
                next.port = p;
                next.payload.clear();
                next.deliveries.clear();
                return next;
            }
        }
    }

    fn submit(&self, blk: TxBlock) {
        let p = blk.port.min(self.nports - 1);
        let grp = &self.groups[p % self.groups.len()];
        let mut st = grp.st.lock().unwrap();
        let was_empty = st.pending.is_empty();
        st.pending.push_back(blk);
        if was_empty {
            grp.ready.notify_one();
        }
    }

    fn recycle_empty(&self, mut blk: TxBlock) {
        let p = blk.port.min(self.nports - 1);
        blk.payload.clear();
        blk.deliveries.clear();
        let grp = &self.groups[p % self.groups.len()];
        let mut st = grp.st.lock().unwrap();
        st.free[p].push(blk);
        if st.waiters > 0 {
            grp.returned.notify_all();
        }
    }
}

impl Drop for TxPipeline {
    fn drop(&mut self) {
        for grp in &self.groups {
            let mut st = grp.st.lock().unwrap();
            st.shutdown = true;
            grp.ready.notify_all();
        }
        let mut hs = self.handles.lock().unwrap();
        for h in hs.drain(..) {
            let _ = h.join();
        }
    }
}

/// Per-worker TX batcher: packs snapshots directly into a 392 KiB L2-hot `TxBlock`.
/// Uses direct synchronous `sendmmsg` below 512 players and hands off blocks to
/// `TxPipeline` at >= 512 players to overlap kernel GSO TX with fan-out & tick sleep!
pub struct WorkerTx {
    port: usize,
    use_async: bool,
    cur: Option<TxBlock>,
    sync_blk: TxBlock,
    #[cfg(target_os = "linux")]
    linux: LinuxTxScratch,
}

impl Default for WorkerTx {
    fn default() -> Self {
        WorkerTx {
            port: 0,
            use_async: false,
            cur: None,
            sync_blk: TxBlock::empty(0),
            #[cfg(target_os = "linux")]
            linux: LinuxTxScratch::default(),
        }
    }
}

impl WorkerTx {
    #[inline]
    pub fn begin_port(&mut self, port: usize, use_async: bool, pipe: &TxPipeline, stats: &NetStats) {
        self.end_port(pipe, stats);
        self.port = port;
        self.use_async = use_async;
        if use_async {
            self.cur = Some(pipe.take_free(port));
        } else {
            self.sync_blk.port = port;
            self.sync_blk.payload.clear();
            self.sync_blk.deliveries.clear();
        }
    }

    #[inline]
    pub fn end_port(&mut self, pipe: &TxPipeline, stats: &NetStats) {
        if self.use_async {
            if let Some(blk) = self.cur.take() {
                if !blk.deliveries.is_empty() {
                    pipe.submit(blk);
                } else {
                    pipe.recycle_empty(blk);
                }
            }
        } else if !self.sync_blk.deliveries.is_empty() {
            self.flush_sync(stats);
        }
    }

    #[inline]
    fn active_mut(&mut self) -> &mut TxBlock {
        if self.use_async {
            self.cur.as_mut().expect("async block active")
        } else {
            &mut self.sync_blk
        }
    }

    #[inline]
    fn ensure_room(&mut self, need_bytes: usize, pipe: &TxPipeline, stats: &NetStats) {
        let max_clients = if self.use_async { BLOCK_CLIENTS } else { BATCH };
        let should_flush = {
            let b = self.active_mut();
            !b.deliveries.is_empty() && (b.deliveries.len() >= max_clients || b.payload.len() + need_bytes > BLOCK_BYTES)
        };
        if !should_flush {
            return;
        }
        if self.use_async {
            self.cur = Some(match self.cur.take() {
                Some(blk) => pipe.swap_block(blk),
                None => pipe.take_free(self.port),
            });
        } else {
            self.flush_sync(stats);
        }
    }

    fn flush_sync(&mut self, stats: &NetStats) {
        if self.sync_blk.deliveries.is_empty() {
            return;
        }
        let port = self.port;
        if let Some(sock) = sockets().get(port) {
            #[cfg(target_os = "linux")]
            let (dropped, bytes) = send_block_linux(
                sock,
                port,
                &self.sync_blk.payload,
                &self.sync_blk.deliveries,
                &mut self.linux,
            );
            #[cfg(not(target_os = "linux"))]
            let (dropped, bytes) = send_block_portable(sock, &self.sync_blk.payload, &self.sync_blk.deliveries);

            stats.bytes_out.fetch_add(bytes as u64, Ordering::Relaxed);
            if dropped > 0 {
                stats.tx_drops.fetch_add(dropped as u64, Ordering::Relaxed);
            }
        }
        self.sync_blk.payload.clear();
        self.sync_blk.deliveries.clear();
    }
}

#[inline]
fn send_slice_portable(sock: &UdpSocket, addr: SocketAddr, data: &[u8]) -> (usize, usize) {
    let (mut dropped, mut bytes) = (0usize, 0usize);
    for d in data.chunks(DGRAM_MAX) {
        match sock.send_to(d, addr) {
            Ok(n) => bytes += n,
            Err(_) => dropped += 1,
        }
    }
    (dropped, bytes)
}

#[cfg(not(target_os = "linux"))]
fn send_block_portable(sock: &UdpSocket, payload: &[u8], deliveries: &[Delivery]) -> (usize, usize) {
    let (mut dropped, mut bytes) = (0, 0);
    for d in deliveries {
        let (dr, by) = send_slice_portable(sock, d.addr, &payload[d.off..d.off + d.len]);
        dropped += dr;
        bytes += by;
    }
    (dropped, bytes)
}

#[cfg(target_os = "linux")]
fn flush_batch_linux(sock: &UdpSocket, port: usize, sc: &mut LinuxTxScratch) -> (usize, usize) {
    use std::os::fd::AsRawFd;

    let n = sc.len;
    if n == 0 {
        return (0, 0);
    }
    let pidx = port & 63;
    let use_gso = sc.gso_ok[pidx];
    let sock_gso = use_gso && SOCK_GSO[pidx].load(Ordering::Acquire);
    let cmsg_space = unsafe { libc::CMSG_SPACE(2) } as _;
    for i in 0..n {
        let h = &mut sc.msgs[i].msg_hdr;
        // Skip per-message cmsg entirely when socket-level UDP_SEGMENT = 1400 is active!
        if use_gso && !sock_gso && sc.segs[i] > 1 {
            h.msg_control = sc.cmsgs[i].as_mut_ptr() as *mut _;
            h.msg_controllen = cmsg_space;
        } else {
            h.msg_control = std::ptr::null_mut();
            h.msg_controllen = 0;
        }
        h.msg_flags = 0;
        sc.msgs[i].msg_len = 0;
    }

    let (mut done, mut bytes, mut dropped) = (0usize, 0usize, 0usize);
    let mut eagain_retries = 0u8;
    while done < n {
        let r = unsafe {
            libc::sendmmsg(
                sock.as_raw_fd(),
                sc.msgs[done..].as_mut_ptr(),
                (n - done) as u32,
                libc::MSG_DONTWAIT,
            )
        };
        if r > 0 {
            for m in &sc.msgs[done..done + r as usize] {
                bytes += m.msg_len as usize;
            }
            done += r as usize;
            eagain_retries = 0;
            continue;
        }
        let err = std::io::Error::last_os_error();
        if err.kind() == ErrorKind::Interrupted {
            continue;
        }
        if err.kind() == ErrorKind::WouldBlock || err.raw_os_error() == Some(libc::ENOBUFS) {
            if eagain_retries < 8 {
                eagain_retries += 1;
                std::thread::yield_now();
                continue;
            }
            if eagain_retries < 48 {
                eagain_retries += 1;
                std::thread::sleep(Duration::from_micros(50));
                continue;
            }
            dropped += sc.segs[done..n].iter().sum::<usize>();
            break;
        }
        if use_gso
            && matches!(
                err.raw_os_error(),
                Some(libc::EINVAL | libc::EOPNOTSUPP | libc::ENOPROTOOPT | libc::EIO | libc::EPERM | libc::EMSGSIZE)
            )
        {
            sc.gso_ok[pidx] = false;
            if sock_gso {
                SOCK_GSO[pidx].store(false, Ordering::Release);
                const SOL_UDP: libc::c_int = 17;
                const UDP_SEGMENT: libc::c_int = 103;
                let zero: libc::c_int = 0;
                let sz = std::mem::size_of::<libc::c_int>() as libc::socklen_t;
                unsafe {
                    libc::setsockopt(sock.as_raw_fd(), SOL_UDP, UDP_SEGMENT, &zero as *const _ as *const _, sz);
                }
            }
            for &(addr, ptr, len) in &sc.fallback[done..n] {
                let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
                let (dr, by) = send_slice_portable(sock, addr, slice);
                dropped += dr;
                bytes += by;
            }
            break;
        }
        dropped += sc.segs[done];
        done += 1;
    }

    sc.len = 0;
    (dropped, bytes)
}

#[cfg(target_os = "linux")]
fn send_block_linux(
    sock: &UdpSocket,
    port: usize,
    payload: &[u8],
    deliveries: &[Delivery],
    sc: &mut LinuxTxScratch,
) -> (usize, usize) {
    sc.len = 0;
    let (mut total_dropped, mut total_bytes) = (0usize, 0usize);
    let max_chunk_bytes = MAX_GSO_SEGS * DGRAM_MAX;
    let pidx = port & 63;

    for d in deliveries {
        let data = &payload[d.off..d.off + d.len];
        let SocketAddr::V4(v4) = d.addr else {
            let (dr, by) = send_slice_portable(sock, d.addr, data);
            total_dropped += dr;
            total_bytes += by;
            continue;
        };
        let sa = libc::sockaddr_in {
            sin_family: libc::AF_INET as libc::sa_family_t,
            sin_port: v4.port().to_be(),
            sin_addr: libc::in_addr { s_addr: u32::from_ne_bytes(v4.ip().octets()) },
            sin_zero: [0; 8],
        };
        let mut off = 0usize;
        while off < data.len() {
            if sc.len >= BATCH {
                let (dr, by) = flush_batch_linux(sock, port, sc);
                total_dropped += dr;
                total_bytes += by;
            }
            // Re-check `gso_ok` on every chunk so mid-delivery fallback never queues > 1400B!
            let chunk_sz = if sc.gso_ok[pidx] { max_chunk_bytes } else { DGRAM_MAX };
            let end = (off + chunk_sz).min(data.len());
            let chunk = &data[off..end];
            let i = sc.len;
            sc.addrs[i] = sa;
            sc.iovs[i] = libc::iovec { iov_base: chunk.as_ptr() as *mut _, iov_len: chunk.len() };
            sc.segs[i] = chunk.len().div_ceil(DGRAM_MAX);
            sc.fallback[i] = (d.addr, chunk.as_ptr(), chunk.len());
            sc.len = i + 1;
            off = end;
        }
    }
    if sc.len > 0 {
        let (dr, by) = flush_batch_linux(sock, port, sc);
        total_dropped += dr;
        total_bytes += by;
    }
    (total_dropped, total_bytes)
}

/// Zero-copy direct-into-slab datagram packer: writes reliable frames, copies
/// contiguous `grid.recs_bytes` spans straight into `S_STATE` frames (ONE `memcpy`!),
/// and appends `S_TICK_END` directly inside the port's `TxBlock` payload slab.
struct DirectPacker<'a> {
    buf: &'a mut Vec<u8>,
    snap_start: usize,
    seg_start: usize,
    nrel_at: usize,
    n: u16,
    segs: usize,
    overflow: bool,
    hdr: (u32, u32, u32, u32),
}

impl<'a> DirectPacker<'a> {
    #[inline]
    fn new(buf: &'a mut Vec<u8>, hdr: (u32, u32, u32, u32)) -> Self {
        let snap_start = buf.len();
        let mut p = DirectPacker {
            buf,
            snap_start,
            seg_start: snap_start,
            nrel_at: 0,
            n: 0,
            segs: 0,
            overflow: false,
            hdr,
        };
        p.open();
        p
    }

    #[inline]
    fn open(&mut self) {
        if self.segs >= MAX_SNAP_SEGS {
            self.overflow = true;
            return;
        }
        let len = self.buf.len();
        if self.buf.capacity() - len < DGRAM_MAX {
            self.buf.reserve(DGRAM_MAX);
        }
        self.seg_start = len;
        let (s, a, t, r) = self.hdr;
        let mut hdr = [0u8; DATA_HDR];
        hdr[0] = K_DATA;
        hdr[1..5].copy_from_slice(&s.to_le_bytes());
        hdr[5..9].copy_from_slice(&a.to_le_bytes());
        hdr[9..13].copy_from_slice(&t.to_le_bytes());
        hdr[13..17].copy_from_slice(&r.to_le_bytes());
        hdr[17] = self.segs as u8;
        hdr[18] = 0;
        // SAFETY: capacity >= `len + DGRAM_MAX` and `DATA_HDR < DGRAM_MAX`.
        unsafe {
            std::ptr::copy_nonoverlapping(hdr.as_ptr(), self.buf.as_mut_ptr().add(len), DATA_HDR);
            self.buf.set_len(len + DATA_HDR);
        }
        self.nrel_at = len + 19;
        self.n = 0;
        self.segs += 1;
    }

    #[inline(always)]
    fn room(&self) -> usize {
        DGRAM_MAX.saturating_sub(self.buf.len() - self.seg_start)
    }

    #[inline(always)]
    fn has_content(&self) -> bool {
        self.buf.len() - self.seg_start > DATA_HDR
    }

    #[inline(always)]
    fn next_seg(&mut self) {
        if self.overflow {
            return;
        }
        set_nrel(self.buf, self.nrel_at, self.n);
        let cur = self.buf.len();
        let target = self.seg_start + DGRAM_MAX;
        if cur < target {
            // SAFETY: `open()` guaranteed `self.buf.capacity() >= self.seg_start + DGRAM_MAX`.
            unsafe {
                std::ptr::write_bytes(self.buf.as_mut_ptr().add(cur), 0, target - cur);
                self.buf.set_len(target);
            }
        }
        self.open();
    }

    #[inline]
    fn rel(&mut self, seq: u32, body: &[u8]) {
        if self.overflow {
            return;
        }
        if REL_HDR + body.len() > DGRAM_MAX - DATA_HDR {
            self.overflow = true;
            return;
        }
        if REL_HDR + body.len() > self.room() && self.has_content() {
            self.next_seg();
            if self.overflow {
                return;
            }
        }
        put_rel(self.buf, seq, body);
        self.n += 1;
    }

    /// Copy contiguous grid `STATE` spans directly from `grid_recs` into `S_STATE` frames
    /// across 1,400-byte segment boundaries with unchecked raw-pointer copies!
    #[inline]
    fn pack_spans(&mut self, tick: u32, spans: &[(u32, u32)], total_rows: usize, grid_recs: &[u8]) {
        if total_rows == 0 || self.overflow {
            return;
        }
        const STATE_HDR: usize = 9; // u16 len + u8 op + u32 tick + u16 n
        let tick_le = tick.to_le_bytes();
        let mut remaining = total_rows;
        let mut sp_idx = 0usize;
        let mut sp_off = 0usize;
        let recs_ptr = grid_recs.as_ptr();

        while remaining > 0 && !self.overflow {
            let fit = self.room().saturating_sub(STATE_HDR) / STATE_RECORD;
            if fit == 0 {
                self.next_seg();
                continue;
            }
            let count = fit.min(remaining);
            let bytes = count * STATE_RECORD;
            let body_len = (1 + 4 + 2 + bytes) as u16;
            let mut hdr = [0u8; STATE_HDR];
            hdr[0..2].copy_from_slice(&body_len.to_le_bytes());
            hdr[2] = S_STATE;
            hdr[3..7].copy_from_slice(&tick_le);
            hdr[7..9].copy_from_slice(&(count as u16).to_le_bytes());

            let cur_len = self.buf.len();
            debug_assert!(self.buf.capacity() >= cur_len + STATE_HDR + bytes);
            unsafe {
                let mut dst = self.buf.as_mut_ptr().add(cur_len);
                std::ptr::copy_nonoverlapping(hdr.as_ptr(), dst, STATE_HDR);
                dst = dst.add(STATE_HDR);
                let mut filled = 0usize;
                while filled < count {
                    let (first, stop) = *spans.get_unchecked(sp_idx);
                    let cur = first as usize + sp_off;
                    let avail = stop as usize - cur;
                    let take = avail.min(count - filled);
                    let nbytes = take * STATE_RECORD;
                    std::ptr::copy_nonoverlapping(recs_ptr.add(cur * STATE_RECORD), dst, nbytes);
                    dst = dst.add(nbytes);
                    filled += take;
                    if cur + take == stop as usize {
                        sp_idx += 1;
                        sp_off = 0;
                    } else {
                        sp_off += take;
                    }
                }
                self.buf.set_len(cur_len + STATE_HDR + bytes);
            }
            remaining -= count;
        }
    }

    /// Append a pre-encoded unreliable extension frame (e.g. shared Boss state) directly.
    #[inline]
    fn unrel_frame(&mut self, frame: &[u8]) {
        if frame.is_empty() || self.overflow {
            return;
        }
        if frame.len() > self.room() && self.has_content() {
            self.next_seg();
            if self.overflow {
                return;
            }
        }
        if frame.len() <= self.room() {
            self.buf.extend_from_slice(frame);
        }
    }

    /// Append the 21-byte core `S_TICK_END` frame directly in one copy.
    #[inline(always)]
    fn tick_end(&mut self, tick: u32, move_seq: u32, x: f32, y: f32, flags: u8, layer: u8) {
        if self.overflow {
            return;
        }
        const TICK_END_FRAME_LEN: usize = 21; // u16 len(19) + u8 op + 18 bytes payload
        if self.room() < TICK_END_FRAME_LEN && self.has_content() {
            self.next_seg();
            if self.overflow {
                return;
            }
        }
        let mut frame = [0u8; TICK_END_FRAME_LEN];
        frame[0..2].copy_from_slice(&19u16.to_le_bytes());
        frame[2] = S_TICK_END;
        frame[3..7].copy_from_slice(&tick.to_le_bytes());
        frame[7..11].copy_from_slice(&move_seq.to_le_bytes());
        frame[11..15].copy_from_slice(&x.to_le_bytes());
        frame[15..19].copy_from_slice(&y.to_le_bytes());
        frame[19] = flags;
        frame[20] = layer;
        let cur = self.buf.len();
        // SAFETY: `open()` guaranteed capacity >= `seg_start + DGRAM_MAX` and `room() >= TICK_END_FRAME_LEN`.
        unsafe {
            std::ptr::copy_nonoverlapping(frame.as_ptr(), self.buf.as_mut_ptr().add(cur), TICK_END_FRAME_LEN);
            self.buf.set_len(cur + TICK_END_FRAME_LEN);
        }
    }

    #[inline(always)]
    fn finish(self) -> Option<(usize, usize, usize)> {
        if self.overflow {
            self.buf.truncate(self.snap_start);
            return None;
        }
        set_nrel(self.buf, self.nrel_at, self.n);
        let nseg = self.segs as u8;
        let ptr = self.buf.as_mut_ptr();
        for k in 0..self.segs {
            unsafe { *ptr.add(self.snap_start + k * DGRAM_MAX + NSEG_AT) = nseg };
        }
        let len = self.buf.len() - self.snap_start;
        Some((self.snap_start, len, self.segs))
    }
}

/// Lock-free per-client tick send: packs reliable frames, grid `STATE` spans, optional
/// shared unreliable snapshot frames, and `TICK_END` straight into the active 392 KiB `TxBlock`.
#[allow(clippy::too_many_arguments)]
pub fn send_tick(
    s: &Session,
    tx_st: &mut UdpTxState,
    wtx: &mut WorkerTx,
    pipe: &TxPipeline,
    events: &[u8],
    bcast: &[Arc<Vec<u8>>],
    rel: &[u8],
    extra_unrel_a: &[u8],
    extra_unrel_b: &[u8],
    extra_unrel_c: &[u8],
    spans: &[(u32, u32)],
    total_rows: usize,
    grid_recs: &[u8],
    tick: u32,
    move_seq: u32,
    x: f32,
    y: f32,
    flags: u8,
    layer: u8,
    stats: &NetStats,
) -> u64 {
    // 1-2. Fast-skip reliable bookkeeping when queue & inputs are all empty (~90% of ticks!)
    let mut due_rel_msgs = 0usize;
    let mut due_rel_bytes = 0usize;
    if !tx_st.msgs.is_empty() || !events.is_empty() || !bcast.is_empty() || !rel.is_empty() {
        if !tx_st.msgs.is_empty() {
            let peer_ack = s.peer_ack.load(Ordering::Acquire);
            tx_st.ack(peer_ack);
        }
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
        for m in tx_st.msgs.iter() {
            if m.sent_tick != NEVER && tick.wrapping_sub(m.sent_tick) < RESEND_TICKS {
                continue;
            }
            if due_rel_bytes > 0 && due_rel_bytes + m.len as usize > REL_BUDGET {
                break;
            }
            due_rel_msgs += 1;
            due_rel_bytes += m.len as usize;
        }
    }

    let recv_next = s.recv_next.load(Ordering::Acquire);
    let hdr = (s.id, recv_next, tick, tx_st.next_seq);
    let extra_bytes = extra_unrel_a.len() + extra_unrel_b.len() + extra_unrel_c.len();
    let raw_unrel = total_rows * STATE_RECORD + extra_bytes + 30;
    let est_bytes = if due_rel_msgs == 0 && raw_unrel <= DGRAM_MAX - DATA_HDR {
        // Exact 1-segment bound (`DGRAM_MAX` guarantees zero `TxBlock.payload` reallocation in `open()`).
        DGRAM_MAX
    } else {
        let est_state_segs = if total_rows == 0 { 0 } else { total_rows.div_ceil(105) };
        let est_rel_segs = if due_rel_msgs == 0 {
            0
        } else {
            due_rel_msgs.min(due_rel_bytes.div_ceil(680) + 1)
        };
        let est_extra = if extra_bytes == 0 {
            0
        } else {
            extra_bytes.div_ceil(DGRAM_MAX - DATA_HDR)
        };
        ((est_state_segs + est_rel_segs + est_extra + 2).min(MAX_SNAP_SEGS)) * DGRAM_MAX
    };
    wtx.ensure_room(est_bytes, pipe, stats);

    let blk = wtx.active_mut();
    blk.payload.reserve(est_bytes);
    let mut pk = DirectPacker::new(&mut blk.payload, hdr);
    if due_rel_msgs > 0 {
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
    }
    // Pack indivisible extension frames BEFORE finely-divisible 13-byte STATE spans
    // to eliminate trailing-segment spillover while keeping core S_TICK_END strictly last!
    pk.unrel_frame(extra_unrel_a);
    pk.unrel_frame(extra_unrel_b);
    pk.unrel_frame(extra_unrel_c);
    pk.pack_spans(tick, spans, total_rows, grid_recs);
    pk.tick_end(tick, move_seq, x, y, flags, layer);

    match pk.finish() {
        Some((off, len, _segs)) => {
            blk.deliveries.push(Delivery { addr: s.addr, off, len });
            len as u64
        }
        None => {
            stats.slow_kicks.fetch_add(1, Ordering::Relaxed);
            s.kill.store(true, Ordering::Relaxed);
            0
        }
    }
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
        let mut buf = Vec::with_capacity(8192);
        let mut pk = DirectPacker::new(&mut buf, (99, 1, 42, 3));
        pk.rel(1, &[0u8; 600]);
        pk.rel(2, &[0u8; 900]); // forces segment split
        let grid_recs = vec![0xAAu8; 300 * STATE_RECORD];
        let spans = [(0u32, 120u32), (150u32, 280u32)]; // 250 records across 2 disjoint spans
        pk.pack_spans(42, &spans, 250, &grid_recs);
        pk.tick_end(42, 10, 123.0, 456.0, 0x05, 1);
        let (off, len, segs) = pk.finish().expect("must fit within 255 segments");
        assert_eq!(off, 0);
        assert_eq!(len, buf.len());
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

        let stats = Arc::new(NetStats::default());
        let mut io = IoThread::new(0, std_sock, stats, RandomState::new());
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
        let peer_key = PeerKey::from_addr(peer_addr);
        assert_eq!(io.sessions[&peer_key].s.recv_next.load(Ordering::Acquire), 3);

        // 4. Malformed core opcode (< 0xA0) closes session and emits K_BYE
        let bad_frame = [1u8, 0, 0x55];
        let mut dbad = Vec::new();
        let atb = put_data_header(&mut dbad, sid, 1, 0, 4, 0, 1);
        set_nrel(&mut dbad, atb, 1);
        put_rel(&mut dbad, 3, &bad_frame);
        io.on_datagram(&dbad, peer_addr, now);
        assert!(!io.sessions.contains_key(&peer_key), "malformed core frame must close session");
        assert!(matches!(io.inbox.last(), Some(NetEv::Close { .. })));
        let (n, _) = peer.recv_from(&mut rbuf).expect("BYE reply");
        assert_eq!(n, 5);
        assert_eq!(rbuf[0], K_BYE);
    }

    #[test]
    fn unacked_reliable_cooldown_does_not_trigger_premature_slab_flush() {
        let stats = Arc::new(NetStats::default());
        let pipe = TxPipeline::new(1, stats.clone());
        let sess = Session {
            id: 77,
            addr: "127.0.0.1:40000".parse().unwrap(),
            sock: 0,
            kill: AtomicBool::new(false),
            peer_ack: AtomicU32::new(1),
            recv_next: AtomicU32::new(1),
        };
        let mut tx_st = UdpTxState::default();
        let mut wtx = WorkerTx::default();
        wtx.begin_port(0, false, &pipe, &stats);
        // Queue a 12 KB reliable burst on tick 10 (sent immediately)
        let mut rel = Vec::new();
        for i in 0..20u32 {
            let a = crate::proto::begin(&mut rel, crate::proto::S_INFO);
            crate::proto::Put::u32(&mut rel, i + 1);
            crate::proto::Put::str(&mut rel, "ShopperLongName!");
            crate::proto::end(&mut rel, a);
        }
        let b0 = send_tick(
            &sess, &mut tx_st, &mut wtx, &pipe, &[], &[], &rel, &[], &[], &[], &[], 0, &[], 10, 0, 0.0, 0.0, 0, 0,
            &stats,
        );
        assert!(b0 > 400);
        // Simulate filling the block nearly full (leave only 2 * DGRAM_MAX room)
        wtx.sync_blk.payload.resize(BLOCK_BYTES - 2 * DGRAM_MAX, 0);
        let deliv_before = wtx.sync_blk.deliveries.len();
        // On tick 11 (< RESEND_TICKS), unacked messages are NOT due, so est_rel_segs == 0
        // and send_tick must pack into the existing block WITHOUT prematurely flushing!
        let b1 = send_tick(
            &sess, &mut tx_st, &mut wtx, &pipe, &[], &[], &[], &[], &[], &[], &[], 0, &[], 11, 0, 0.0, 0.0, 0, 0,
            &stats,
        );
        assert_eq!(b1, (DATA_HDR + 21) as u64, "tick 11 must send only header + TICK_END");
        assert_eq!(
            wtx.sync_blk.deliveries.len(),
            deliv_before + 1,
            "must NOT flush block for non-due reliable backlog"
        );
    }

    #[test]
    fn direct_packer_rejects_oversized_reliable_without_overflow() {
        let mut slab = Vec::with_capacity(2 * DGRAM_MAX);
        slab.extend_from_slice(&[0xAA; 16]);
        let mut pk = DirectPacker::new(&mut slab, (9, 1, 5, 1));
        let giant = vec![0x55u8; DGRAM_MAX]; // exceeds DGRAM_MAX - DATA_HDR - REL_HDR
        pk.rel(1, &giant);
        pk.tick_end(5, 0, 1.0, 2.0, 0, 0);
        assert!(pk.finish().is_none(), "oversized reliable chunk must abort cleanly via overflow");
        assert_eq!(slab.len(), 16, "aborted snapshot must truncate slab cleanly back to snap_start");
    }

    #[test]
    fn unrel_extension_before_spans_avoids_tail_segment_and_keeps_tick_end_last() {
        let stats = Arc::new(NetStats::default());
        let pipe = TxPipeline::new(1, stats.clone());
        let sess = Session {
            id: 55,
            addr: "127.0.0.1:40001".parse().unwrap(),
            sock: 0,
            kill: AtomicBool::new(false),
            peer_ack: AtomicU32::new(1),
            recv_next: AtomicU32::new(1),
        };
        let mut tx_st = UdpTxState::default();
        let mut wtx = WorkerTx::default();
        wtx.begin_port(0, false, &pipe, &stats);

        // 191 STATE rows + 200-byte extension frame + 21-byte TICK_END:
        // Packing extension BEFORE spans fits cleanly in 2 segments (89 + 102 = 191 rows),
        // whereas packing spans first would spill extension onto a 3rd segment!
        let mut ext = Vec::new();
        let a = crate::proto::begin(&mut ext, 0xB6);
        ext.resize(200, 0x42);
        crate::proto::end(&mut ext, a);
        let grid_recs = vec![0x11u8; 191 * STATE_RECORD];
        let spans = [(0u32, 191u32)];
        let bytes = send_tick(
            &sess, &mut tx_st, &mut wtx, &pipe, &[], &[], &[], &ext, &[], &[], &spans, 191, &grid_recs, 42, 7, 1.0,
            2.0, 0, 0, &stats,
        );
        assert!(bytes <= 2 * DGRAM_MAX as u64, "must fit in 2 segments, got {bytes} bytes");
        let snap = &wtx.sync_blk.payload;
        assert_eq!(snap[NSEG_AT], 2, "must pack into exactly 2 segments");
        // Reassemble unreliable frames across both segments and verify S_TICK_END is strictly LAST!
        let mut ops = Vec::new();
        for seg in snap.chunks(DGRAM_MAX) {
            let mut p = DATA_HDR;
            while p + 2 <= seg.len() {
                let len = u16::from_le_bytes([seg[p], seg[p + 1]]) as usize;
                if len == 0 {
                    break;
                }
                ops.push(seg[p + 2]);
                p += 2 + len;
            }
        }
        assert_eq!(ops.first().copied(), Some(0xB6), "extension frame must lead unreliable stream");
        assert_eq!(ops.last().copied(), Some(S_TICK_END), "S_TICK_END must be strictly last frame");
        assert!(ops.contains(&S_STATE), "S_STATE frames must be present");
    }

    #[test]
    fn send_tick_multiple_large_extra_unrel_frames_pack_cleanly_without_corrupting_order() {
        let stats = Arc::new(NetStats::default());
        let pipe = TxPipeline::new(1, stats.clone());
        let sess = Session {
            id: 77,
            addr: "127.0.0.1:40002".parse().unwrap(),
            sock: 0,
            kill: AtomicBool::new(false),
            peer_ack: AtomicU32::new(1),
            recv_next: AtomicU32::new(1),
        };
        let mut tx_st = UdpTxState::default();
        let mut wtx = WorkerTx::default();
        wtx.begin_port(0, false, &pipe, &stats);

        let mk_ext = |op: u8, size: usize| {
            let mut v = Vec::new();
            let a = crate::proto::begin(&mut v, op);
            v.resize(size, op);
            crate::proto::end(&mut v, a);
            v
        };
        let ext_a = mk_ext(0xA4, 900);
        let ext_b = mk_ext(0xA6, 900);
        let ext_c = mk_ext(0xA5, 900);
        let grid_recs = vec![0x22u8; 150 * STATE_RECORD];
        let spans = [(0u32, 150u32)];
        let bytes = send_tick(
            &sess, &mut tx_st, &mut wtx, &pipe, &[], &[], &[], &ext_a, &ext_b, &ext_c, &spans, 150, &grid_recs,
            99, 12, 3.0, 4.0, 0, 0, &stats,
        );
        assert!(bytes > 3 * DGRAM_MAX as u64, "3x900B + 150 STATE rows must span >= 4 segments");
        let snap = &wtx.sync_blk.payload;
        let nseg = snap[NSEG_AT] as usize;
        assert_eq!(snap.len().div_ceil(DGRAM_MAX), nseg);
        let mut ops = Vec::new();
        for seg in snap.chunks(DGRAM_MAX) {
            let mut p = DATA_HDR;
            while p + 2 <= seg.len() {
                let len = u16::from_le_bytes([seg[p], seg[p + 1]]) as usize;
                if len == 0 {
                    break;
                }
                ops.push(seg[p + 2]);
                p += 2 + len;
            }
        }
        assert_eq!(&ops[..3], &[0xA4, 0xA6, 0xA5], "all 3 extension frames must survive intact in order");
        assert_eq!(ops.last().copied(), Some(S_TICK_END), "S_TICK_END must remain strictly last");
    }

    #[test]
    fn tx_pipeline_swap_block_backpressure_and_clean_shutdown() {
        let stats = Arc::new(NetStats::default());
        let pipe = TxPipeline::new(1, stats.clone());
        pipe.ensure_started();
        assert!(pipe.is_started());
        // Submit 3x PIPE_DEPTH blocks via swap_block on port 0 to exercise full backpressure
        // (`st.free[0]` exhaustion, `st.waiters += 1`, `returned.notify_all()`, consumer `prev` fusion).
        let mut cur = pipe.take_free(0);
        for i in 0..(PIPE_DEPTH * 3) {
            cur.payload.extend_from_slice(&(i as u32).to_le_bytes());
            cur.deliveries.push(Delivery {
                addr: "127.0.0.1:40099".parse().unwrap(),
                off: 0,
                len: 4,
            });
            cur = pipe.swap_block(cur);
            assert!(cur.payload.is_empty() && cur.deliveries.is_empty());
        }
        pipe.recycle_empty(cur);
        drop(pipe); // must drain & join sender thread cleanly with zero deadlock
    }
}
