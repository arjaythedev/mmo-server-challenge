//! Session table, reliable queue, handshake/bye and rate limits
//! (Step 02 split of the former `udp.rs`).

use crate::net::{next_conn_id, IoHandle, NetEv, NetStats, Peer, MAX_BYTES_PER_TICK, MAX_MSGS_PER_TICK};
use mio::net::UdpSocket as MioUdp;
use mio::{Interest, Poll, Token, Waker};
use std::collections::hash_map::RandomState;
use std::collections::{BTreeMap, HashMap};
use std::hash::{BuildHasher, Hash, Hasher};
use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tide::proto::{for_each_frame, parse_client, CMsg};
use tide::udp::*;

use super::sockopt;


/// Resend an unacked reliable message after this many ticks.
pub(super) const RESEND_TICKS: u32 = 5;
/// Drop a client we haven't heard from in this long.
pub(super) const IDLE_TIMEOUT: Duration = Duration::from_secs(5);
pub(super) const NEVER: u32 = u32::MAX;

/// Current server tick (stored once per tick by `game::run`).
pub(crate) static CURRENT_TICK: AtomicU32 = AtomicU32::new(0);

/// Zero-dep FxHasher (rustc-hash algorithm: rotate-left-5, xor,
/// multiply by K). Far cheaper than SipHash per datagram; no crate.
#[derive(Default)]
pub(super) struct FxHasher {
    hash: u64,
}

const FX_SEED: u64 = 0x517c_c1b7_2722_0a95;

impl FxHasher {
    #[inline]
    fn add(&mut self, word: u64) { self.hash = (self.hash.rotate_left(5) ^ word).wrapping_mul(FX_SEED); }
}

impl Hasher for FxHasher {
    #[inline]
    fn finish(&self) -> u64 { self.hash }
    // Default `write_u*` forward here (few words per SocketAddr hash).
    #[inline]
    fn write(&mut self, bytes: &[u8]) {
        let mut chunks = bytes.chunks_exact(8);
        for c in &mut chunks {
            self.add(u64::from_le_bytes(c.try_into().unwrap()));
        }
        let rem = chunks.remainder();
        if !rem.is_empty() {
            let mut tail = 0u64;
            for (i, &b) in rem.iter().enumerate() {
                tail |= (b as u64) << (8 * i);
            }
            self.add(tail);
        }
    }
}

/// `BuildHasher` seeding `FxHasher` with a per-process secret.
#[derive(Clone)]
pub(super) struct FxBuildHasher(u64);

impl BuildHasher for FxBuildHasher {
    type Hasher = FxHasher;
    fn build_hasher(&self) -> FxHasher {
        FxHasher { hash: self.0 }
    }
}

/// Roll a session's rate-limit window to `now` if stale. Lazy per
/// datagram (Phase 2.5); identical counts to the deleted per-tick
/// reset, since counters are only touched on datagram arrival.
#[inline]
fn rl_roll(rl_tick: &mut u32, rl_count: &mut u16, bytes: &mut usize, now: u32) {
    if *rl_tick != now {
        *rl_tick = now;
        *rl_count = 0;
        *bytes = 0;
    }
}

/// Lock-free session handle (#147): RX publishes ack + in-order seq via atomics; send queue is in `View`.
pub struct Session {
    pub id: u32,
    pub addr: SocketAddr,
    pub sock: usize,
    pub kill: AtomicBool,
    pub peer_ack: AtomicU32, // client cumulative ack (`seq < peer_ack` prunable)
    pub recv_next: AtomicU32, // next in-order inbound seq taken
}

/// The server's sockets, one per port. Fan-out workers send on them too.
/// `pub(super)` so the bench-only loopback installer can fill it without RX threads.
pub(super) static SOCKETS: OnceLock<Vec<UdpSocket>> = OnceLock::new();

pub(super) fn sockets() -> &'static [UdpSocket] {
    SOCKETS.get().map(|v| v.as_slice()).unwrap_or(&[])
}

pub fn start(bind: &str, ports: std::ops::Range<u16>, _senders: usize, stats: Arc<NetStats>) -> std::io::Result<Vec<Arc<IoHandle>>> {
    // Phase 2.1: TX is always inline on the fan-out workers. `_senders`
    // (--senders N) is accepted for CLI compatibility and ignored: the
    // async sender pool and its global RETURNED mutex are deleted.
    let (mut socks, mut gso) = (Vec::new(), Vec::new());
    for port in ports {
        let s = UdpSocket::bind(format!("{bind}:{port}"))?;
        s.set_nonblocking(true)?;
        let _ = sockopt::set_buffers(&s, sockopt::sndbuf_bytes());
        // Port 0 is not bind-port locked: disconnecting would drop it.
        if port != 0 && sockopt::txhash_enabled() {
            sockopt::fix_txhash(&s)?;
        }
        gso.push(sockopt::socket_gso_enabled() && sockopt::enable_socket_gso(&s, super::STATE_SEG as u16));
        socks.push(s);
    }
    let clones: Vec<UdpSocket> = socks.iter().map(|s| s.try_clone()).collect::<Result<_, _>>()?;
    let nports = clones.len();
    SOCKETS.set(socks).map_err(|_| std::io::Error::other("udp already started"))?;
    sockopt::set_socket_gso(gso);
    // Phase 2.5: `min(ports, 2)` epoll RX threads, contiguous port
    // chunks (8/thread at 16 ports; `--ports 1` gets one thread).
    let num_rx = nports.min(2);
    let chunk = if num_rx == 0 { 0 } else { nports.div_ceil(num_rx) };
    let secret = RandomState::new();
    let mut handles = Vec::new();
    let mut clones = clones.into_iter();
    for rx_id in 0..num_rx {
        let base = rx_id * chunk;
        let mut group: Vec<MioUdp> = clones.by_ref().take(chunk).map(MioUdp::from_std).collect();
        let poll = Poll::new()?;
        let waker = Waker::new(poll.registry(), Token(usize::MAX))?;
        for (local, sock) in group.iter_mut().enumerate() {
            poll.registry().register(sock, Token(local), Interest::READABLE)?;
        }
        let h = Arc::new(IoHandle::new(waker));
        handles.push(h.clone());
        let (st, secret) = (stats.clone(), secret.clone());
        std::thread::Builder::new()
            .name(format!("udp-rx-{rx_id}"))
            .spawn(move || IoThread::new(base, group, h, st, secret).run(poll))?;
    }
    Ok(handles)
}

pub(super) struct Local {
    pub(super) s: Arc<Session>,
    pub(super) conn: u32,
    pub(super) nonce: u64,
    /// Index into this thread's `socks` (`s.sock` = global index).
    pub(super) sock_local: usize,
    pub(super) last_rx: Instant,
    /// Lazy rate-limit window (Phase 2.5, reset on first use per tick).
    pub(super) rl_tick: u32,
    pub(super) rl_count: u16,
    pub(super) bytes: usize,
    /// RX-only (#147): in-order delivery cursor + out-of-order hold.
    pub(super) recv_next: u32, pub(super) ooo: BTreeMap<u32, Vec<u8>>,
}

/// Session key: remote addr AND local socket index — clients sharing
/// a public addr:port on different server ports must not collide now
/// that one RX thread owns several ports.
pub(super) type SessionKey = (SocketAddr, usize);
pub(super) type SessionMap = HashMap<SessionKey, Local, FxBuildHasher>;

pub(super) struct IoThread {
    /// Global socket index of `socks[0]` (this thread's port chunk).
    pub(super) base: usize,
    pub(super) socks: Vec<MioUdp>,
    pub(super) h: Arc<IoHandle>,
    pub(super) stats: Arc<NetStats>,
    pub(super) secret: RandomState,
    pub(super) sessions: SessionMap,
    pub(super) inbox: Vec<NetEv>,
    pub(super) t0: Instant,
}

impl IoThread {
    pub(super) fn new(base: usize, socks: Vec<MioUdp>, h: Arc<IoHandle>, stats: Arc<NetStats>, secret: RandomState) -> Self {
        // Keyed FxHash seeded from the cookie secret (anti hash-flooding).
        let mut sh = secret.build_hasher();
        FX_SEED.hash(&mut sh);
        let sessions = HashMap::with_hasher(FxBuildHasher(sh.finish()));
        IoThread { base, socks, h, stats, secret, sessions, inbox: Vec::new(), t0: Instant::now() }
    }

    fn cookie(&self, addr: SocketAddr, nonce: u64, epoch: u64) -> u64 {
        let mut h = self.secret.build_hasher();
        (addr, nonce, epoch).hash(&mut h);
        h.finish()
    }

    fn epoch(&self) -> u64 {
        self.t0.elapsed().as_secs() / 10
    }

    fn reply(&self, sock_local: usize, addr: SocketAddr, d: &[u8]) {
        if let Some(sock) = self.socks.get(sock_local) {
            let _ = sock.send_to(d, addr);
        }
    }

    pub(super) fn close(&mut self, addr: SocketAddr, sock_local: usize, say_bye: bool) {
        if let Some(l) = self.sessions.remove(&(addr, sock_local)) {
            if say_bye {
                let mut d = [0u8; 5]; d[0] = K_BYE; d[1..5].copy_from_slice(&l.s.id.to_le_bytes());
                self.reply(l.sock_local, addr, &d);
            }
            l.s.kill.store(true, Ordering::Relaxed);
            self.inbox.push(NetEv::Close { conn: l.conn });
            self.stats.closed.fetch_add(1, Ordering::Relaxed);
        }
    }

    pub(super) fn on_datagram(&mut self, d: &[u8], addr: SocketAddr, sock_local: usize) {
        if d.is_empty() {
            return;
        }
        let u64at = |i: usize| u64::from_le_bytes(d[i..i + 8].try_into().unwrap());
        match d[0] {
            K_HELLO if d.len() >= HELLO_MIN => {
                let nonce = u64at(1);
                let mut r = [0u8; 17]; r[0] = K_CHALLENGE; r[1..9].copy_from_slice(&nonce.to_le_bytes()); r[9..17].copy_from_slice(&self.cookie(addr, nonce, self.epoch()).to_le_bytes());
                self.reply(sock_local, addr, &r);
            }
            K_CONNECT if d.len() >= 17 => {
                let (nonce, cookie) = (u64at(1), u64at(9));
                let e = self.epoch();
                if cookie != self.cookie(addr, nonce, e) && cookie != self.cookie(addr, nonce, e.wrapping_sub(1)) {
                    return;
                }
                if let Some(l) = self.sessions.get(&(addr, sock_local)) {
                    if l.nonce == nonce {
                        // our ACCEPT was lost: say it again
                        let mut r = [0u8; 13]; r[0] = K_ACCEPT; r[1..9].copy_from_slice(&nonce.to_le_bytes()); r[9..13].copy_from_slice(&l.s.id.to_le_bytes());
                        self.reply(sock_local, addr, &r);
                        return;
                    }
                    self.close(addr, sock_local, false); // a new connection from the same address+port
                }
                let conn = next_conn_id();
                let id = (self.cookie(addr, nonce, u64::MAX) as u32) | 1;
                let s = Arc::new(Session {
                    id,
                    addr,
                    sock: self.base + sock_local,
                    kill: AtomicBool::new(false),
                    peer_ack: AtomicU32::new(1), recv_next: AtomicU32::new(1),
                });
                let now_tick = CURRENT_TICK.load(Ordering::Relaxed);
                self.sessions.insert(
                    (addr, sock_local),
                    Local { s: s.clone(), conn, nonce, sock_local, last_rx: Instant::now(), rl_tick: now_tick, rl_count: 0, bytes: 0, recv_next: 1, ooo: BTreeMap::new() },
                );
                self.stats.accepted.fetch_add(1, Ordering::Relaxed);
                self.inbox.push(NetEv::Open { conn, shared: Peer::Udp(s) });
                let mut r = [0u8; 13]; r[0] = K_ACCEPT; r[1..9].copy_from_slice(&nonce.to_le_bytes()); r[9..13].copy_from_slice(&id.to_le_bytes());
                self.reply(sock_local, addr, &r);
            }
            K_DATA => {
                let Some(data) = parse_data(d) else { return };
                let Some(l) = self.sessions.get_mut(&(addr, sock_local)) else { return };
                if data.session != l.s.id {
                    return;
                }
                // Fence torn-down sessions (send-backlog kill, game-side
                // expiry): queued/late DATA must not deliver commands
                // after the kill decision, whatever the sweep timing.
                if l.s.kill.load(Ordering::Relaxed) {
                    return;
                }
                // Phase 2.5 lazy window roll: replaces the per-tick
                // O(N) reset scan; identical counts (see `rl_roll`).
                rl_roll(&mut l.rl_tick, &mut l.rl_count, &mut l.bytes, CURRENT_TICK.load(Ordering::Relaxed));
                l.last_rx = Instant::now();
                l.bytes += d.len();
                let conn = l.conn;
                let mut ok = l.bytes <= MAX_BYTES_PER_TICK;
                let mut count = 0u32;
                // Single-writer: only this RX thread ever writes `peer_ack`.
                if data.ack > l.s.peer_ack.load(Ordering::Relaxed) {
                    l.s.peer_ack.store(data.ack, Ordering::Release);
                }
                let prev_recv = l.recv_next;
                for (seq, body) in data.rel {
                    if seq < l.recv_next { continue; }
                    if seq > l.recv_next { if l.ooo.len() < 64 { l.ooo.entry(seq).or_insert_with(|| body.to_vec()); } continue; }
                    ok &= deliver(body, conn, &mut self.inbox, &mut count); l.recv_next += 1;
                    loop {
                        let next = l.recv_next; let Some(b) = l.ooo.remove(&next) else { break };
                        ok &= deliver(&b, conn, &mut self.inbox, &mut count); l.recv_next += 1;
                    }
                } if l.recv_next != prev_recv { l.s.recv_next.store(l.recv_next, Ordering::Release); }
                l.rl_count = l.rl_count.saturating_add(count.min(u16::MAX as u32) as u16);
                if !ok || u32::from(l.rl_count) > MAX_MSGS_PER_TICK {
                    self.close(addr, sock_local, true);
                }
            }
            K_BYE => {
                if self.sessions.get(&(addr, sock_local)).is_some_and(|l| d.len() >= 5 && u32::from_le_bytes(d[1..5].try_into().unwrap()) == l.s.id) {
                    self.close(addr, sock_local, false);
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{Ipv4Addr, SocketAddrV4};
    use tide::udp::{put_data_header, put_rel, set_nrel};

    /// One reliable Ext frame (op 0xA0): `deliver` counts it as 1 msg.
    const EXT_FRAME: [u8; 3] = [1, 0, 0xA0];

    fn data_dgram(session_id: u32, seq: u32) -> Vec<u8> {
        let mut d = Vec::new();
        let at = put_data_header(&mut d, session_id, 0, 0, 0, 0, 0);
        set_nrel(&mut d, at, 1);
        put_rel(&mut d, seq, &EXT_FRAME);
        d
    }

    fn test_thread() -> (IoThread, SocketAddr) {
        let std_sock = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        std_sock.set_nonblocking(true).unwrap();
        let poll = Poll::new().unwrap();
        let waker = Waker::new(poll.registry(), Token(usize::MAX)).unwrap();
        let mut th = IoThread::new(0, vec![MioUdp::from_std(std_sock)], Arc::new(IoHandle::new(waker)), Arc::new(NetStats::default()), RandomState::new());
        let addr = SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::new(127, 0, 0, 1), 54321));
        let s = Arc::new(Session {
            id: 43,
            addr,
            sock: 0,
            kill: AtomicBool::new(false),
            peer_ack: AtomicU32::new(1), recv_next: AtomicU32::new(1),
        });
        th.sessions.insert(
            (addr, 0),
            Local { s, conn: 7, nonce: 9, sock_local: 0, last_rx: Instant::now(), rl_tick: 0, rl_count: 0, bytes: 0, recv_next: 1, ooo: BTreeMap::new() },
        );
        (th, addr)
    }

    #[test]
    fn rl_roll_resets_only_on_tick_change() {
        let (mut tick, mut count, mut bytes) = (5u32, 3u16, 100usize);
        rl_roll(&mut tick, &mut count, &mut bytes, 5);
        assert_eq!((count, bytes), (3, 100), "same tick: no reset");
        rl_roll(&mut tick, &mut count, &mut bytes, 6);
        assert_eq!((tick, count, bytes), (6, 0, 0), "new tick: reset");
        rl_roll(&mut tick, &mut count, &mut bytes, 9);
        assert_eq!((tick, count, bytes), (9, 0, 0), "skipped ticks: reset once");
    }

    /// Phase 2.5 lazy window end-to-end via `on_datagram`: accumulate
    /// within a tick, roll on the next tick's first datagram, kick over cap.
    #[test]
    fn lazy_rate_limit_window() {
        let (mut th, addr) = test_thread();
        CURRENT_TICK.store(10, Ordering::Relaxed);
        let dlen = data_dgram(43, 1).len();
        for seq in 1..=3 {
            th.on_datagram(&data_dgram(43, seq), addr, 0);
        }
        {
            let l = th.sessions.get(&(addr, 0)).unwrap();
            assert_eq!((l.rl_tick, l.rl_count, l.bytes), (10, 3, 3 * dlen));
        }
        // Next tick: first datagram rolls the window (no tick_flush scan).
        CURRENT_TICK.store(11, Ordering::Relaxed);
        th.on_datagram(&data_dgram(43, 4), addr, 0);
        {
            let l = th.sessions.get(&(addr, 0)).unwrap();
            assert_eq!((l.rl_tick, l.rl_count, l.bytes), (11, 1, dlen));
        }
        // Flooding within tick 12 past MAX_MSGS_PER_TICK kicks the session.
        CURRENT_TICK.store(12, Ordering::Relaxed);
        for seq in 5..5 + MAX_MSGS_PER_TICK + 2 {
            th.on_datagram(&data_dgram(43, seq), addr, 0);
        }
        assert!(!th.sessions.contains_key(&(addr, 0)), "over-limit session must be closed");
        assert!(th.inbox.iter().any(|e| matches!(e, NetEv::Close { conn: 7 })), "kick enqueues Close: {:?}", th.inbox.len());
        CURRENT_TICK.store(0, Ordering::Relaxed);
    }

    #[test]
    fn fx_map_keys_by_socket_addr() {
        let (mut th, addr) = test_thread();
        // Lookup by equal-but-distinct SocketAddr value (FxHash path).
        let copy = SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::new(127, 0, 0, 1), 54321));
        assert!(th.sessions.get(&(copy, 0)).is_some());
        // Same remote addr on a different server port is a distinct session.
        assert!(th.sessions.get(&(copy, 1)).is_none());
        let other = SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::new(10, 0, 0, 2), 7000));
        assert!(th.sessions.get(&(other, 0)).is_none());
        let mut h1 = FxHasher::default();
        addr.hash(&mut h1);
        let mut h2 = FxHasher::default();
        other.hash(&mut h2);
        assert_ne!(h1.finish(), h2.finish());
        assert!(th.sessions.remove(&(copy, 0)).is_some());
    }

    fn data_dgram_ack(session_id: u32, seq: u32, ack: u32) -> Vec<u8> {
        let mut d = Vec::new();
        let at = put_data_header(&mut d, session_id, ack, 0, 0, 0, 0);
        set_nrel(&mut d, at, 1);
        put_rel(&mut d, seq, &EXT_FRAME);
        d
    }

    #[test]
    fn peer_ack_stays_monotonic() {
        let (mut th, addr) = test_thread();
        for (seq, ack, want) in [(1, 5, 5), (2, 3, 5), (3, 5, 5), (4, 7, 7)] {
            th.on_datagram(&data_dgram_ack(43, seq, ack), addr, 0);
            assert_eq!(th.sessions[&(addr, 0)].s.peer_ack.load(Ordering::Relaxed), want, "ack {ack} must not regress peer_ack");
        }
    }

    #[test]
    fn handshake_replies_match_wire_format() {
        let (mut th, _) = test_thread();
        let recv_sock = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        recv_sock.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let addr = recv_sock.local_addr().unwrap();
        let mut buf = [0u8; 32];
        let mut hello = vec![0u8; 32]; hello[0] = K_HELLO; hello[1..9].copy_from_slice(&9u64.to_le_bytes());
        th.on_datagram(&hello, addr, 0);
        let (n, _) = recv_sock.recv_from(&mut buf).unwrap();
        assert_eq!((n, buf[0]), (17, K_CHALLENGE));
        assert_eq!(u64::from_le_bytes(buf[1..9].try_into().unwrap()), 9);
        let mut conn = vec![0u8; 17]; conn[0] = K_CONNECT; conn[1..9].copy_from_slice(&9u64.to_le_bytes()); conn[9..17].copy_from_slice(&th.cookie(addr, 9, th.epoch()).to_le_bytes());
        th.on_datagram(&conn, addr, 0);
        let (n, _) = recv_sock.recv_from(&mut buf).unwrap();
        assert_eq!((n, buf[0]), (13, K_ACCEPT));
        assert_eq!(u64::from_le_bytes(buf[1..9].try_into().unwrap()), 9);
        let id = u32::from_le_bytes(buf[9..13].try_into().unwrap());
        assert_eq!(th.sessions[&(addr, 0)].s.id, id);
        th.close(addr, 0, true);
        let (n, _) = recv_sock.recv_from(&mut buf).unwrap();
        let mut want = [0u8; 5]; want[0] = K_BYE; want[1..5].copy_from_slice(&id.to_le_bytes());
        assert_eq!(&buf[..n], &want);
    }
}
