//! Inline UDP transmit (Phase 2.1): fan-out workers pack and send
//! directly — no async sender-thread pool, no global `RETURNED` mutex.
//! `send_batch` reuses a thread-local `SendScratch` (zero heap
//! allocations per call in steady state); `send_tick` packs from the
//! per-client arena (no session lock) before STATE streaming / sending.
use super::pack::{Packer, StateOut, STATE_SEG};
use super::{rel_arena::RelArena, session::Session, sockopt};
use crate::net::{NetStats, MAX_BACKLOG};
use std::cell::RefCell;
use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::Ordering;
#[cfg(feature = "bench")]
use std::sync::atomic::AtomicU64;
use std::sync::OnceLock;
pub(super) mod sender;
pub(crate) use sender::notify_work_available;
/// Bench-only staging counters (Bench v2 B4/#83). Production runs the exact
/// same code; the benchmark reads deltas at tick boundaries (after the
/// `flush_workers` barrier, so no worker is still updating them).
#[cfg(feature = "bench")]
#[derive(Clone, Copy, Default)]
pub struct BenchSend {
    pub calls: u64, pub messages: u64, pub segments: u64, pub attempted: u64, pub sent: u64, pub dropped: u64, pub errors: u64, pub send_ns: u64,
    pub session_ns: u64, pub pack_ns: u64, pub queue_ns: u64,
    /// Max send time on one worker during the last `flush_workers`.
    pub flush_send_max_ns: u64,
}

#[cfg(feature = "bench")]
pub(super) struct Counters {
    pub(super) calls: AtomicU64, pub(super) messages: AtomicU64, pub(super) segments: AtomicU64, pub(super) attempted: AtomicU64, pub(super) sent: AtomicU64, pub(super) dropped: AtomicU64, pub(super) errors: AtomicU64, pub(super) send_ns: AtomicU64,
    pub(super) session_ns: AtomicU64, pub(super) pack_ns: AtomicU64, pub(super) queue_ns: AtomicU64,
}
#[cfg(feature = "bench")]
pub(super) static COUNTERS: Counters = Counters {
    calls: AtomicU64::new(0), messages: AtomicU64::new(0), segments: AtomicU64::new(0), attempted: AtomicU64::new(0),
    sent: AtomicU64::new(0), dropped: AtomicU64::new(0), errors: AtomicU64::new(0), send_ns: AtomicU64::new(0),
    session_ns: AtomicU64::new(0), pack_ns: AtomicU64::new(0), queue_ns: AtomicU64::new(0),
};
#[cfg(feature = "bench")]
pub(super) static FLUSH_SEND_MAX_NS: AtomicU64 = AtomicU64::new(0);
/// Snapshot the bench staging counters (see [`BenchSend`]).
#[cfg(feature = "bench")]
pub fn bench_send() -> BenchSend {
    let c = &COUNTERS;
    BenchSend {
        calls: c.calls.load(Ordering::Relaxed), messages: c.messages.load(Ordering::Relaxed),
        segments: c.segments.load(Ordering::Relaxed), attempted: c.attempted.load(Ordering::Relaxed),
        sent: c.sent.load(Ordering::Relaxed), dropped: c.dropped.load(Ordering::Relaxed),
        errors: c.errors.load(Ordering::Relaxed), send_ns: c.send_ns.load(Ordering::Relaxed),
        session_ns: c.session_ns.load(Ordering::Relaxed),
        pack_ns: c.pack_ns.load(Ordering::Relaxed), queue_ns: c.queue_ns.load(Ordering::Relaxed),
        flush_send_max_ns: FLUSH_SEND_MAX_NS.load(Ordering::Relaxed),
    }
}
thread_local! {
    pub(super) static TX: RefCell<Tx> = RefCell::new(Tx::default());
}
/// One client's tick: `segs` datagrams of STATE_SEG bytes (the last may be shorter).
struct Out {
    addr: SocketAddr,
    buf: Vec<u8>,
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    segs: usize,
}
#[derive(Default)]
pub(super) struct Tx {
    queues: Vec<Vec<Out>>,
    pool: Vec<Vec<u8>>,
    #[cfg(feature = "bench")] send_ns: u64,
    #[cfg(target_os = "linux")]
    pub(super) scratch: SendScratch,
    #[cfg(target_os = "linux")]
    pub(super) iovec: super::tx_iovec::IovecBatch,
}
/// Reusable `sendmmsg` staging buffers, preallocated to batch capacity
/// and cleared per call: `send_batch` performs zero heap allocations.
#[cfg(target_os = "linux")]
#[derive(Default)]
pub(super) struct SendScratch {
    pub(super) addrs_v4: Vec<libc::sockaddr_in>,
    pub(super) addrs_v6: Vec<libc::sockaddr_in6>,
    pub(super) addr_idx: Vec<(bool, u32)>,
    pub(super) iovs: Vec<libc::iovec>,
    pub(super) cmsgs: Vec<[u64; 4]>,
    pub(super) msgs: Vec<libc::mmsghdr>,
    pub(super) segs: Vec<usize>,
}

#[cfg(target_os = "linux")]
impl SendScratch {
    #[inline]
    pub(super) fn clear(&mut self) {
        self.addrs_v4.clear();
        self.addrs_v6.clear();
        self.addr_idx.clear();
        self.iovs.clear();
        self.cmsgs.clear();
        self.msgs.clear();
        self.segs.clear();
    }
    #[inline]
    fn reserve(&mut self, n: usize) {
        if self.addr_idx.capacity() < n {
            self.addrs_v4.reserve(n - self.addrs_v4.len());
            self.addrs_v6.reserve(n - self.addrs_v6.len());
            self.addr_idx.reserve(n - self.addr_idx.len());
            self.iovs.reserve(n - self.iovs.len());
            self.cmsgs.reserve(n - self.cmsgs.len());
            self.msgs.reserve(n - self.msgs.len());
            self.segs.reserve(n - self.segs.len());
        }
    }
    #[inline]
    pub(super) fn stage_addr(&mut self, addr: &SocketAddr) -> (bool, u32) {
        match addr {
            SocketAddr::V4(v4) => {
                self.addrs_v4.push(libc::sockaddr_in {
                    sin_family: libc::AF_INET as libc::sa_family_t,
                    sin_port: v4.port().to_be(),
                    sin_addr: libc::in_addr { s_addr: u32::from_ne_bytes(v4.ip().octets()) },
                    sin_zero: [0; 8],
                });
                (false, (self.addrs_v4.len() - 1) as u32)
            }
            SocketAddr::V6(v6) => {
                self.addrs_v6.push(libc::sockaddr_in6 {
                    sin6_family: libc::AF_INET6 as libc::sa_family_t,
                    sin6_port: v6.port().to_be(),
                    sin6_flowinfo: v6.flowinfo(),
                    sin6_addr: libc::in6_addr { s6_addr: v6.ip().octets() },
                    sin6_scope_id: v6.scope_id(),
                });
                (true, (self.addrs_v6.len() - 1) as u32)
            }
        }
    }
}

/// Clients per sendmmsg. Default 32 (Phase 2.1: raised from the exp-0009
/// local optimum of 8 now that staging is allocation-free; sweep via
/// env on the loopback bench). `TIDE_FLUSH_BATCH` overrides.
fn flush_batch() -> usize {
    static V: OnceLock<usize> = OnceLock::new();
    *V.get_or_init(|| std::env::var("TIDE_FLUSH_BATCH").ok().and_then(|s| s.parse().ok()).unwrap_or(32).clamp(1, 256))
}
/// UDP GSO allows at most 64 segments (and 64 KB) per message.
pub(super) const MAX_SEGS: usize = 46;
const _: () = assert!(MAX_SEGS * STATE_SEG <= 65_507);
impl Tx {
    fn buf(&mut self) -> Vec<u8> {
        let mut b = self.pool.pop().unwrap_or_else(|| Vec::with_capacity(4 * STATE_SEG));
        b.clear();
        b
    }
    fn push(&mut self, sock: usize, out: Out, stats: &NetStats) {
        if self.queues.len() <= sock { self.queues.resize_with(sock + 1, Vec::new); }
        if let Some((addr, buf, segs)) = super::txmode::handoff(sock, out.addr, out.buf, out.segs, &mut self.pool, stats) {
            self.queues[sock].push(Out { addr, buf, segs });
        }
    }
    fn flush_if_full(&mut self, sock: usize, stats: &NetStats) {
        if self.queues.get(sock).is_some_and(|q| q.len() >= flush_batch()) {
            self.flush_one(sock, stats);
        }
    }
    pub(super) fn flush_one(&mut self, sock: usize, stats: &NetStats) {
        #[cfg(target_os = "linux")]
        self.iovec.flush(stats);
        if self.queues.get(sock).is_none_or(|q| q.is_empty()) {
            return;
        }
        let mut q = std::mem::take(&mut self.queues[sock]);
        #[cfg(test)]
        if super::session::sockets().is_empty() {
            // Unit tests bind no UDP socket: account the batch instead of sending.
            stats.bytes_out.fetch_add(q.iter().map(|o| o.buf.len() as u64).sum(), Ordering::Relaxed);
            for o in q.drain(..) { if self.pool.len() < 256 { self.pool.push(o.buf); } }
            self.queues[sock] = q;
            return;
        }
        #[cfg(feature = "bench")]
        let (att, segs) = q.iter().fold((0u64, 0u64), |(a, s), o| (a + o.buf.len() as u64, s + o.segs as u64));
        #[cfg(feature = "bench")]
        let t0 = std::time::Instant::now();
        let gso = sockopt::socket_gso(sock);
        #[cfg(target_os = "linux")]
        let (dropped, bytes, _calls) =
            send_batch(&super::session::sockets()[sock], q.iter().map(|o| (o.addr, &o.buf[..], o.segs)), &mut self.scratch, gso);
        #[cfg(not(target_os = "linux"))]
        let (dropped, bytes, _calls) =
            send_batch(&super::session::sockets()[sock], q.iter().map(|o| (o.addr, &o.buf[..], o.segs)), gso);
        #[cfg(feature = "bench")]
        {
            let (ns, c) = (t0.elapsed().as_nanos() as u64, &COUNTERS);
            c.calls.fetch_add(_calls as u64, Ordering::Relaxed);
            c.messages.fetch_add(q.len() as u64, Ordering::Relaxed);
            c.segments.fetch_add(segs, Ordering::Relaxed);
            c.attempted.fetch_add(att, Ordering::Relaxed);
            c.sent.fetch_add(bytes as u64, Ordering::Relaxed);
            c.dropped.fetch_add(dropped as u64, Ordering::Relaxed);
            c.send_ns.fetch_add(ns, Ordering::Relaxed);
            self.send_ns += ns;
        }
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
        #[cfg(feature = "bench")]
        { self.send_ns = 0; }
        #[cfg(target_os = "linux")]
        self.iovec.flush(stats);
        for s in 0..self.queues.len() {
            self.flush_one(s, stats);
        }
        #[cfg(feature = "bench")]
        FLUSH_SEND_MAX_NS.fetch_max(self.send_ns, Ordering::Relaxed);
    }
}

/// Send what's batched on every fan-out worker (call after the fan-out).
/// The calling thread too: a small fan-out (a few players) runs on it, not on
/// the pool, and its batch would otherwise wait until BATCH clients piled up.
pub fn flush_workers(stats: &NetStats) {
    #[cfg(feature = "bench")]
    FLUSH_SEND_MAX_NS.store(0, Ordering::Relaxed);
    TX.with(|tx| tx.borrow_mut().flush_all(stats));
    rayon::broadcast(|_| TX.with(|tx| tx.borrow_mut().flush_all(stats)));
}
#[cfg(target_os = "linux")]
pub(super) fn send_loop(msgs: &mut [libc::mmsghdr], segs: &[usize],
    mut send_fn: impl FnMut(&mut [libc::mmsghdr]) -> Result<usize, i32>,
    mut poll_fn: impl FnMut()) -> (usize, usize, usize) {
    let (mut done, mut bytes, mut skipped, mut calls, mut retries) = (0usize, 0usize, 0usize, 0usize, 0u8);
    while done < msgs.len() {
        calls += 1;
        match send_fn(&mut msgs[done..]) {
            Ok(0) => break,
            Ok(r) => { for m in &msgs[done..done + r] { bytes += m.msg_len as usize; } done += r; }
            Err(libc::EINTR) => {}
            Err(code) if code == libc::EAGAIN || code == libc::EWOULDBLOCK || code == libc::ENOBUFS => {
                if retries >= 4 { break; }
                retries += 1;
                poll_fn();
            }
            Err(_) => {
                #[cfg(feature = "bench")]
                COUNTERS.errors.fetch_add(1, Ordering::Relaxed);
                skipped += segs[done];
                done += 1;
            }
        }
    }
    (skipped + segs[done..].iter().sum::<usize>(), bytes, calls)
}

/// The one production send-staging implementation: also used by `bench_tx`
/// via the bench-only `send_packed_batch` wrapper. Returns (datagrams dropped, bytes sent,
/// `sendmmsg` calls). Datagrams the kernel won't take right now are dropped:
/// they're this tick's data, and the reliable ones will be resent. All
/// staging vectors live in the caller's thread-local `SendScratch` — zero
/// allocations per call after warmup.
#[cfg(target_os = "linux")]
pub(super) fn send_batch<'a, I>(sock: &UdpSocket, batch: I, sc: &mut SendScratch, gso: bool) -> (usize, usize, usize)
where
    I: IntoIterator<Item = (SocketAddr, &'a [u8], usize)>,
{
    use std::os::fd::AsRawFd;
    let mut batch = batch.into_iter();
    sc.clear();
    sc.reserve(batch.size_hint().0);
    for (addr, buf, segs) in &mut batch {
        let idx = sc.stage_addr(&addr);
        sc.addr_idx.push(idx);
        sc.iovs.push(libc::iovec { iov_base: buf.as_ptr() as *mut _, iov_len: buf.len() });
        sc.segs.push(segs);
        sc.cmsgs.push([0u64; 4]);
    }
    let n = sc.iovs.len();
    sc.msgs.reserve(n - sc.msgs.len());
    // Second pass after all address vectors stop growing so msg_name pointers stay valid.
    for i in 0..n {
        let mut h: libc::msghdr = unsafe { std::mem::zeroed() };
        let (is_v6, idx) = sc.addr_idx[i];
        if is_v6 {
            h.msg_name = (&mut sc.addrs_v6[idx as usize] as *mut libc::sockaddr_in6).cast();
            h.msg_namelen = std::mem::size_of::<libc::sockaddr_in6>() as libc::socklen_t;
        } else {
            h.msg_name = (&mut sc.addrs_v4[idx as usize] as *mut libc::sockaddr_in).cast();
            h.msg_namelen = std::mem::size_of::<libc::sockaddr_in>() as libc::socklen_t;
        }
        h.msg_iov = &mut sc.iovs[i];
        h.msg_iovlen = 1;
        // Socket-level GSO (set once per socket) already segments at
        // STATE_SEG; only the fallback builds a per-message cmsg.
        if sc.segs[i] > 1 && !gso {
            sockopt::stage_segment_cmsg(&mut h, &mut sc.cmsgs[i], STATE_SEG as u16);
        }
        sc.msgs.push(libc::mmsghdr { msg_hdr: h, msg_len: 0 });
    }
    let fd = sock.as_raw_fd();
    send_loop(
        &mut sc.msgs,
        &sc.segs,
        |msgs| {
            let r = unsafe { libc::sendmmsg(fd, msgs.as_mut_ptr(), msgs.len() as u32, 0) };
            if r < 0 { Err(std::io::Error::last_os_error().raw_os_error().unwrap_or(0)) } else { Ok(r as usize) }
        },
        || {
            let mut pfd = libc::pollfd { fd, events: libc::POLLOUT, revents: 0 };
            unsafe { libc::poll(&mut pfd, 1, 1) };
        },
    )
}

#[cfg(not(target_os = "linux"))]
pub(super) fn send_batch<'a, I>(sock: &UdpSocket, batch: I, _gso: bool) -> (usize, usize, usize)
where
    I: IntoIterator<Item = (SocketAddr, &'a [u8], usize)>,
{
    let (mut dropped, mut bytes, mut calls) = (0, 0, 0);
    for (addr, buf, _segs) in batch {
        for d in buf.chunks(STATE_SEG) {
            calls += 1;
            match sock.send_to(d, addr) {
                Ok(n) => bytes += n,
                Err(_) => dropped += 1,
            }
        }
    }
    (dropped, bytes, calls)
}
/// Benchmark-only entry point (`bench_tx`, behind the `bench` feature): send
/// already-packed buffers through the production staging, returning (dropped
/// segments, bytes, `sendmmsg` calls). Production `flush_one` discards the
/// call count.
#[cfg(all(feature = "bench", target_os = "linux"))]
pub fn send_packed_batch(sock: &UdpSocket, batch: &[(SocketAddr, Vec<u8>, usize)], gso: bool) -> (usize, usize, usize) {
    TX.with(|tx| send_batch(sock, batch.iter().map(|(a, b, s)| (*a, &b[..], *s)), &mut tx.borrow_mut().scratch, gso))
}

#[cfg(all(feature = "bench", not(target_os = "linux")))]
pub fn send_packed_batch(sock: &UdpSocket, batch: &[(SocketAddr, Vec<u8>, usize)], gso: bool) -> (usize, usize, usize) {
    send_batch(sock, batch.iter().map(|(a, b, s)| (*a, &b[..], *s)), gso)
}
/// Queue one tick's output into the single-owner `arena` (no session lock);
/// due reliable frames pack first. Returns bytes queued.
pub fn send_tick(s: &Session, arena: &mut RelArena, events: &[u8], bcast: &[std::sync::Arc<Vec<u8>>], rel: &[u8], tick: u32, stats: &NetStats, out: &StateOut) -> u64 {
    #[cfg(feature = "bench")]
    let bt = std::time::Instant::now();
    arena.frames(events);
    for b in bcast { arena.frame(b); }
    arena.frames(rel);
    arena.close();
    if !arena.is_empty() { arena.prune_acked(s.peer_ack.load(Ordering::Acquire)); }
    let quiet = events.is_empty() && bcast.is_empty() && rel.is_empty() && arena.is_empty();
    if !quiet {
        if arena.backlog() > MAX_BACKLOG { // client stopped acking: drop it
            stats.slow_kicks.fetch_add(1, Ordering::Relaxed); s.kill.store(true, Ordering::Relaxed); return 0;
        }
    }
    #[cfg(feature = "bench")]
    let t_enqueue = bt.elapsed().as_nanos() as u64;
    let hdr = (s.id, s.recv_next.load(Ordering::Acquire), tick, arena.next_seq());
    #[cfg(target_os = "linux")]
    if super::tx_iovec::active() {
        #[cfg(feature = "bench")]
        let _ = {
            COUNTERS.session_ns.fetch_add(t_enqueue, Ordering::Relaxed);
        };
        return super::tx_iovec::send_tick(s, arena, tick, hdr, stats, out);
    }
    let mut pk = TX.with(|tx| {
        let tx = &mut *tx.borrow_mut(); let mut pk = Packer::new(tx.buf(), hdr);
        arena.pack_due(tick, &mut pk); pk
    });
    // Lock-free from here: direct STATE streaming, finish, inline send.
    // Wire order inside the datagrams: reliable (packed above), then
    // STATE spans, bobber frames, TICK_END.
    pk.push_state_spans(out.tick, out.spans, out.rec);
    pk.push_state_edge(out.tick, out.rec, out.edge);
    pk.unrel(out.bob_frames);
    pk.push_tick_end(out.tick, out.move_seq, out.x, out.y, out.state, out.layer);
    let truncated = pk.truncated() + pk.truncated_rel();
    if truncated > 0 {
        stats.pack_truncated.fetch_add(truncated as u64, Ordering::Relaxed);
    }
    let (buf, segs) = pk.finish();
    #[cfg(feature = "bench")]
    let t_pack = bt.elapsed().as_nanos() as u64;
    let total = buf.len() as u64;
    TX.with(|tx| {
        let tx = &mut *tx.borrow_mut();
        if segs <= MAX_SEGS {
            tx.push(s.sock, Out { addr: s.addr, buf, segs }, stats);
        } else {
            // too many segments for one message: send in slices
            for chunk in buf.chunks(MAX_SEGS * STATE_SEG) {
                let segs = chunk.len().div_ceil(STATE_SEG);
                let mut b = tx.buf();
                b.extend_from_slice(chunk);
                tx.push(s.sock, Out { addr: s.addr, buf: b, segs }, stats);
            }
            tx.pool.push(buf);
        }
    });
    #[cfg(feature = "bench")]
    let t_queue = bt.elapsed().as_nanos() as u64;
    TX.with(|tx| tx.borrow_mut().flush_if_full(s.sock, stats));
    #[cfg(feature = "bench")]
    {
        let c = &COUNTERS;
        c.session_ns.fetch_add(t_enqueue, Ordering::Relaxed);
        c.pack_ns.fetch_add(t_pack - t_enqueue, Ordering::Relaxed);
        c.queue_ns.fetch_add(t_queue - t_pack, Ordering::Relaxed);
    }
    total
}
#[cfg(test)] // test-only constructor (no socket; reliable state is in `View::rel`)
impl Session {
    pub(crate) fn for_test(id: u32, sock: usize) -> Self {
        Session { id, addr: SocketAddr::from(([127, 0, 0, 1], 7000)), sock, kill: Default::default(), peer_ack: std::sync::atomic::AtomicU32::new(1), recv_next: std::sync::atomic::AtomicU32::new(1) }
    }
}

/// Test-only: drain every fan-out thread's queued datagrams as
/// (socket index, destination, packed buffer, segment count).
#[cfg(test)]
pub(crate) fn take_queued() -> Vec<(usize, SocketAddr, Vec<u8>, usize)> {
    fn drain(tx: &mut Tx, out: &mut Vec<(usize, SocketAddr, Vec<u8>, usize)>) {
        for (sock, q) in tx.queues.iter_mut().enumerate() { out.extend(q.drain(..).map(|o| (sock, o.addr, o.buf, o.segs))); }
    }
    let mut out = Vec::new();
    TX.with(|tx| drain(&mut tx.borrow_mut(), &mut out));
    let all = std::sync::Mutex::new(out);
    rayon::broadcast(|_| TX.with(|tx| drain(&mut tx.borrow_mut(), &mut all.lock().unwrap())));
    all.into_inner().unwrap()
}
#[cfg(all(test, target_os = "linux"))]
mod tests;
#[cfg(test)]
mod quiet_tick_tests {
    use super::*;
    fn out(tick: u32) -> StateOut<'static> { StateOut { spans: &[], edge: &[], rec: &[], bob_frames: &[], tick, move_seq: 0, x: 0.0, y: 0.0, state: 0, layer: 0 } }
    fn sess(id: u32, port: u16) -> Session {
        Session { id, addr: SocketAddr::from(([127, 0, 0, 1], port)), sock: 0, kill: Default::default(), peer_ack: std::sync::atomic::AtomicU32::new(1), recv_next: std::sync::atomic::AtomicU32::new(1) }
    }
    // Caller-thread-only drain: these `send_tick` calls run on this
    // test thread, so never touch rayon workers (unlike `take_queued`,
    // which broadcasts and would race parallel fanout tests).
    fn queued(port: u16) -> Vec<Vec<u8>> {
        TX.with(|tx| {
            let mut out = Vec::new();
            for q in &mut tx.borrow_mut().queues {
                for o in q.drain(..) { if o.addr.port() == port { out.push(o.buf); } }
            }
            out
        })
    }
    #[test]
    fn quiet_tick_matches_normal_and_preserves_rel_next() {
        let stats = NetStats::default();
        let _ = queued(7991); // drop any stale datagrams for our ports
        let (s, mut arena) = (sess(41, 7991), RelArena::default());
        let n = send_tick(&s, &mut arena, &[], &[], &[], 10, &stats, &out(10));
        let q = queued(7991);
        assert_eq!(q.len(), 1);
        let parsed = tide::udp::parse_data(&q[0]).unwrap();
        assert_eq!(parsed.rel_next, arena.next_seq());
        assert!(parsed.rel.is_empty());
        // Identical quiet tick on a fresh arena packs byte-identically (normal path).
        let mut arena2 = RelArena::default();
        let n2 = send_tick(&s, &mut arena2, &[], &[], &[], 10, &stats, &out(10));
        assert_eq!((n, queued(7991)), (n2, q));
        assert_eq!(arena2.next_seq(), 1);
        // Non-quiet reference: an event advances rel_next and packs one rel frame.
        let (s3, mut arena3) = (sess(42, 7992), RelArena::default());
        assert!(send_tick(&s3, &mut arena3, &[1, 0, 0xA0], &[], &[], 10, &stats, &out(10)) > 0);
        let q3 = queued(7992);
        let p3 = tide::udp::parse_data(&q3[0]).unwrap();
        assert_eq!((p3.rel_next, p3.rel.len()), (arena3.next_seq(), 1));
        // Empty inputs are not quiet while unacked reliable work remains.
        let (s4, mut arena4) = (sess(43, 7993), RelArena::default());
        arena4.enqueue(&[1, 0, 0xA0]);
        assert!(send_tick(&s4, &mut arena4, &[], &[], &[], 10, &stats, &out(10)) > 0);
        let q4 = queued(7993);
        let p4 = tide::udp::parse_data(&q4[0]).unwrap();
        assert_eq!((p4.rel_next, p4.rel.len()), (arena4.next_seq(), 1));
    }
}
