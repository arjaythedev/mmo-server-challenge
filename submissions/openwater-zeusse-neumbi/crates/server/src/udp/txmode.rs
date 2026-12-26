//! Sender-mode TX handoff (E2.3, #36): fan-out workers pack into pooled
//! per-port `TxBlock`s (E2.2 `txqueue`) and enqueue instead of doing kernel
//! sends; the game thread drains locally in this leaf (stub until E2.4 sender
//! threads own the sockets). `inline` remains the default and is unchanged.
//!
//! Bounds come from the queue itself: a full queue rejects with an explicit
//! counter, never blocking or growing. One FIFO per port preserves per-client
//! order. Reliable frames retry from the session queue after `RESEND_TICKS`,
//! exactly like a kernel send drop inline.
use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicU64, AtomicU8, Ordering};
use std::sync::OnceLock;
use super::STATE_SEG;

use super::tx::{self, Tx, MAX_SEGS, TX};
use super::txqueue::{TxQueue, TxQueueConfig, DEFAULT_BLOCK_BYTES};
use crate::net::NetStats;

/// How fan-out workers hand packed client ticks off.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TxMode {
    /// Pack and `sendmmsg`/GSO inline on the fan-out worker (default).
    #[default]
    Inline,
    /// Pack into bounded per-port `TxBlock`s and enqueue; no kernel send on
    /// fan-out workers. The game thread drains locally until E2.4.
    Sender,
}

impl TxMode {
    pub fn as_str(self) -> &'static str {
        if self == TxMode::Sender { "sender" } else { "inline" }
    }
}

/// Parse an optional `--tx-mode` value: absent means inline.
pub fn parse_tx_mode_arg(v: Option<&str>) -> Option<TxMode> {
    match v {
        None => Some(TxMode::Inline),
        Some("inline") => Some(TxMode::Inline),
        Some("sender") => Some(TxMode::Sender),
        Some(_) => None,
    }
}

static MODE: AtomicU8 = AtomicU8::new(TxMode::Inline as u8);
// Unit tests override this per thread, so concurrent tests never observe Sender.
#[cfg(test)]
thread_local! { static TEST_MODE: std::cell::Cell<Option<TxMode>> = const { std::cell::Cell::new(None) }; }

/// Set from `--tx-mode` at startup.
pub fn set_tx_mode(mode: TxMode) {
    MODE.store(mode as u8, Ordering::Relaxed);
}

pub fn tx_mode() -> TxMode {
    #[cfg(test)]
    if let Some(m) = TEST_MODE.with(|c| c.get()) { return m; }
    if MODE.load(Ordering::Relaxed) == TxMode::Sender as u8 {
        TxMode::Sender
    } else {
        TxMode::Inline
    }
}

/// Highest accepted `TIDE_TXQ_DEPTH`. Each queued block can hold one 46-segment
/// GSO slice (`DEFAULT_BLOCK_BYTES` = 64,170 B), so the worst-case pool is
/// (512 + 8) x 64,170 B ~= 31.8 MiB/port, ~= 509 MiB across 16 ports. Blocks
/// (and their full 64,170 B buffers) are allocated lazily on first `acquire`
/// and then reused from the pool, so real use tracks peak concurrency rather
/// than this cap; the cap keeps it finite.
const MAX_TXQ_DEPTH: usize = 512;

/// Per-port queues, created once when the port count is known (`main` or the
/// benchmark). Inline mode never touches them. Default config: 64 queued blocks
/// and 72 total blocks per port (<=3.92 MiB queued / 4.41 MiB pool each; 16 ports =>
/// <=62.7 MiB queued, <=70.5 MiB pool capacity, lazily allocated).
/// `TIDE_TXQ_DEPTH` overrides the queued depth (clamped 4..=512; the pool keeps
/// 8 extra checked-out slots per port, so at 512 the 16-port pool is bounded at
/// ~509 MiB worst case). Producers retry a bounded number of times on
/// backpressure before counting a drop, so the depth absorbs a 20k fan-out
/// burst without unbounded memory.
static QUEUES: OnceLock<Vec<TxQueue>> = OnceLock::new();

/// Queue config from an optional `TIDE_TXQ_DEPTH` value: queued depth clamped
/// 4..=512 (default 64) plus 8 pool slots for blocks in flight.
fn txq_config_for(depth: Option<usize>) -> TxQueueConfig {
    let max_queued_blocks = depth.unwrap_or(64).clamp(4, MAX_TXQ_DEPTH);
    TxQueueConfig { max_blocks: max_queued_blocks + 8, max_queued_blocks, block_bytes: DEFAULT_BLOCK_BYTES }
}

/// Create the per-port queues. Idempotent: returns false if already done.
pub fn init_tx_queues(nports: usize) -> bool {
    let depth = std::env::var("TIDE_TXQ_DEPTH").ok().and_then(|s| s.parse().ok());
    QUEUES.set((0..nports).map(|_| TxQueue::with_config(txq_config_for(depth))).collect()).is_ok()
}

pub(crate) fn queues() -> &'static [TxQueue] {
    QUEUES.get().map(Vec::as_slice).unwrap_or(&[])
}

/// Payload lost because a queue was full or its pool exhausted (a rejected
/// block is recycled; reliable frames retry from the session queue).
static DROPPED_BLOCKS: AtomicU64 = AtomicU64::new(0);
static DROPPED_BYTES: AtomicU64 = AtomicU64::new(0);
/// Bounded retry attempts after a full queue / empty pool, before a block
/// is counted dropped (explicit backpressure evidence).
static RETRY_ATTEMPTS: AtomicU64 = AtomicU64::new(0);

/// Bounded producer retries before giving up: the sender is draining
/// concurrently, so a full queue is short-lived; yielding also hands the CPU
/// to the sender. Never unbounded (a stopped sender must not wedge fan-out).
const ENQ_RETRIES: usize = 64;

fn backoff(tries: usize) {
    RETRY_ATTEMPTS.fetch_add(1, Ordering::Relaxed);
    if tries < 8 {
        std::hint::spin_loop();
    } else {
        std::thread::yield_now();
    }
}

/// Record one rejected block in queue counters and kernel-style `tx_drops`
/// (one per dropped GSO segment, min 1) so logs never hide sender drops.
fn count_drop(stats: &NetStats, bytes: usize, segs: usize) {
    DROPPED_BLOCKS.fetch_add(1, Ordering::Relaxed);
    DROPPED_BYTES.fetch_add(bytes as u64, Ordering::Relaxed);
    stats.tx_drops.fetch_add(segs.max(1) as u64, Ordering::Relaxed);
}

enum Enq {
    Pushed,
    Dropped(usize),
}

/// Wake senders once a quarter of a port's queue has built up: one wake per
/// threshold batch (coalesced across ports), not one per block. Keeps the
/// sender from ping-ponging to sleep on every block when it outruns producers.
fn wake_if_needed(q: &TxQueue) {
    let threshold = (q.config().max_queued_blocks / 4).max(1);
    if q.queued_depth() >= threshold {
        super::tx::notify_work_available();
    }
}

/// Copy one <=`MAX_SEGS`-segment slice into a pooled block and enqueue it.
fn enqueue_copy(q: &TxQueue, addr: SocketAddr, data: &[u8]) -> Enq {
    let mut tries = 0;
    let mut b = loop {
        match q.acquire() {
            Some(mut b) => {
                b.buf_mut().extend_from_slice(data);
                b.set_addr(addr);
                break b;
            }
            None if tries < ENQ_RETRIES => {
                tries += 1;
                backoff(tries);
            }
            None => return Enq::Dropped(data.len()),
        }
    };
    loop {
        match q.try_push(b) {
            Ok(()) => {
                wake_if_needed(q);
                return Enq::Pushed;
            }
            Err(e) if e.is_full() && tries < ENQ_RETRIES => {
                b = e.into_block();
                tries += 1;
                backoff(tries);
            }
            Err(e) => {
                let b = e.into_block();
                let n = b.len();
                q.recycle(b);
                return Enq::Dropped(n);
            }
        }
    }
}

/// Move the packed buffer into a pooled block (the block's previous buffer is
/// left in `buf` for the caller to reuse) and enqueue it.
fn enqueue_move(q: &TxQueue, addr: SocketAddr, buf: &mut Vec<u8>) -> Enq {
    let mut tries = 0;
    let mut b = loop {
        match q.acquire() {
            Some(mut b) => {
                std::mem::swap(b.buf_mut(), buf);
                b.set_addr(addr);
                break b;
            }
            None if tries < ENQ_RETRIES => {
                tries += 1;
                backoff(tries);
            }
            None => return Enq::Dropped(buf.len()),
        }
    };
    loop {
        match q.try_push(b) {
            Ok(()) => {
                wake_if_needed(q);
                return Enq::Pushed;
            }
            Err(e) if e.is_full() && tries < ENQ_RETRIES => {
                b = e.into_block();
                tries += 1;
                backoff(tries);
            }
            Err(e) => {
                let b = e.into_block();
                let n = b.len();
                q.recycle(b);
                return Enq::Dropped(n);
            }
        }
    }
}

/// Enqueue into one port queue, counting rejected blocks in `stats.tx_drops`.
fn enqueue_to(q: &TxQueue, addr: SocketAddr, buf: &mut Vec<u8>, segs: usize, stats: &NetStats) {
    let r = if segs <= MAX_SEGS {
        enqueue_move(q, addr, buf)
    } else {
        for chunk in buf.chunks(MAX_SEGS * STATE_SEG) {
            if let Enq::Dropped(n) = enqueue_copy(q, addr, chunk) {
                count_drop(stats, n, chunk.len().div_ceil(STATE_SEG));
            }
        }
        Enq::Pushed
    };
    if let Enq::Dropped(n) = r {
        count_drop(stats, n, segs);
    }
}

/// Enqueue one client's packed tick (the exact bytes inline would hand to
/// `sendmmsg`), splitting at the 46-segment GSO slice cap exactly like inline
/// `send_tick`. `buf` is reused: the common single-slice case swaps in a pooled
/// buffer; the rare split case copies. Never blocks, never grows.
pub fn enqueue(port: usize, addr: SocketAddr, buf: &mut Vec<u8>, segs: usize, stats: &NetStats) {
    let Some(q) = queues().get(port) else { count_drop(stats, buf.len(), segs); return; };
    enqueue_to(q, addr, buf, segs, stats);
}

/// Sender-mode handoff core: global mode/queues injected for unit tests.
fn handoff_to(q: Option<&TxQueue>, addr: SocketAddr, buf: Vec<u8>, segs: usize, pool: &mut Vec<Vec<u8>>, stats: &NetStats) -> Option<(SocketAddr, Vec<u8>, usize)> {
    let mut buf = buf;
    match q {
        Some(q) => enqueue_to(q, addr, &mut buf, segs, stats),
        None => count_drop(stats, buf.len(), segs),
    }
    if pool.len() < 32 { pool.push(buf); }
    None
}

/// Inline `Tx::push` seam: in sender mode move the packed tick into a port
/// block (one spare buffer per worker) and report `None` (no kernel send).
pub(super) fn handoff(sock: usize, addr: SocketAddr, buf: Vec<u8>, segs: usize, pool: &mut Vec<Vec<u8>>, stats: &NetStats) -> Option<(SocketAddr, Vec<u8>, usize)> {
    if tx_mode() != TxMode::Sender { return Some((addr, buf, segs)); }
    handoff_to(queues().get(sock), addr, buf, segs, pool, stats)
}
/// Drain sender-mode port queues on this thread (E2.3 stub; E2.4: sender
/// threads). FIFO sent per port; ports without a socket (bench/tests) recycle.
pub fn drain_local(stats: &NetStats) {
    let socks = super::session::sockets();
    TX.with(|tx| {
        let tx = &mut *tx.borrow_mut();
        for (i, q) in queues().iter().enumerate() {
            match socks.get(i) {
                Some(sock) => drain_port(q, sock, tx, stats, super::sockopt::socket_gso(i)),
                None => while let Some(b) = q.try_pop() {
                    q.recycle(b);
                },
            }
        }
    });
}

#[cfg_attr(not(target_os = "linux"), allow(unused_variables))]
fn drain_port(q: &TxQueue, sock: &UdpSocket, tx: &mut Tx, stats: &NetStats, gso: bool) {
    while let Some(mut b) = q.try_pop() {
        let (addr, segs) = (b.addr().expect("queued block has an address"), b.segs());
        let buf = std::mem::take(b.buf_mut());
        #[cfg(target_os = "linux")]
        let (dropped, bytes, _calls) = tx::send_batch(sock, std::iter::once((addr, &buf[..], segs)), &mut tx.scratch, gso);
        #[cfg(not(target_os = "linux"))]
        let (dropped, bytes, _calls) = tx::send_batch(sock, std::iter::once((addr, &buf[..], segs)), gso);
        stats.bytes_out.fetch_add(bytes as u64, Ordering::Relaxed);
        stats.tx_drops.fetch_add(dropped as u64, Ordering::Relaxed);
        *b.buf_mut() = buf;
        q.recycle(b);
    }
}

/// Aggregated bounded-queue counters. High-water values are per-port maxima;
/// the rest are summed across ports.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TxqSnapshot {
    pub queued_depth: usize,
    pub queued_bytes: usize,
    pub high_water_bytes: usize,
    pub enqueued_blocks: u64,
    pub dequeued_blocks: u64,
    pub backpressure_blocks: u64,
    pub pool_exhausted: u64,
    pub retry_attempts: u64,
    pub dropped_blocks: u64,
    pub dropped_bytes: u64,
}

pub fn txq_snapshot() -> TxqSnapshot {
    let mut s = TxqSnapshot::default();
    for q in queues() {
        let x = q.stats();
        s.queued_depth += x.queued_depth;
        s.queued_bytes += x.queued_bytes;
        s.high_water_bytes = s.high_water_bytes.max(x.high_water_bytes);
        s.enqueued_blocks += x.enqueued_blocks;
        s.dequeued_blocks += x.dequeued_blocks;
        s.backpressure_blocks += x.backpressure_blocks;
        s.pool_exhausted += x.pool_exhausted;
    }
    s.dropped_blocks = DROPPED_BLOCKS.load(Ordering::Relaxed);
    s.dropped_bytes = DROPPED_BYTES.load(Ordering::Relaxed);
    s.retry_attempts = RETRY_ATTEMPTS.load(Ordering::Relaxed);
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net::MAX_BACKLOG;
    use crate::udp::pack::Packer;
    use crate::udp::session::{Session, RESEND_TICKS};
    use crate::udp::tx::send_tick;
    use crate::udp::StateOut;
    use tide::proto::STATE_RECORD;

    fn q(max_blocks: usize, max_queued: usize, block_bytes: usize) -> TxQueue {
        TxQueue::with_config(TxQueueConfig { max_blocks, max_queued_blocks: max_queued, block_bytes })
    }
    fn addr() -> SocketAddr {
        "127.0.0.1:7000".parse().unwrap()
    }
    fn drain(q: &TxQueue) -> Vec<u8> {
        let mut got = Vec::new();
        while let Some(b) = q.try_pop() {
            got.extend_from_slice(b.buf());
            q.recycle(b);
        }
        got
    }

    #[test]
    fn txq_depth_env_config_clamps() {
        assert_eq!(txq_config_for(None).max_queued_blocks, 64);
        assert_eq!(txq_config_for(None).max_blocks, 72);
        assert_eq!(txq_config_for(Some(1)).max_queued_blocks, 4);
        assert_eq!(txq_config_for(Some(1000)).max_queued_blocks, MAX_TXQ_DEPTH);
        assert_eq!(txq_config_for(Some(usize::MAX)).max_queued_blocks, MAX_TXQ_DEPTH, "no overflow at extreme input");
        assert_eq!(txq_config_for(Some(16)).max_blocks, 24);
        assert_eq!(txq_config_for(Some(128)).max_blocks, 136);
        assert_eq!(txq_config_for(Some(512)).max_blocks, 520);
        // Worst case is finite: 512 x 64,170 B queued, (512 + 8) x 64,170 B pool per port.
        assert_eq!(txq_config_for(Some(512)).max_queued_bytes(), 32_855_040);
        assert_eq!(txq_config_for(Some(512)).max_blocks * DEFAULT_BLOCK_BYTES * 16, 533_894_400);
    }

    #[test]
    fn tx_mode_arg_parsing_defaults_inline() {
        assert_eq!(parse_tx_mode_arg(None), Some(TxMode::Inline));
        assert_eq!(parse_tx_mode_arg(Some("inline")), Some(TxMode::Inline));
        assert_eq!(parse_tx_mode_arg(Some("sender")), Some(TxMode::Sender));
        assert_eq!(parse_tx_mode_arg(Some("bogus")), None);
        assert_eq!(TxMode::default(), TxMode::Inline);
        assert_eq!((TxMode::Inline.as_str(), TxMode::Sender.as_str()), ("inline", "sender"));
    }

    #[test]
    fn fifo_order_and_explicit_backpressure_across_ticks() {
        let q = q(4, 2, 1600);
        let (mut a1, mut b1, mut a2) = (b"a1".to_vec(), b"b1".to_vec(), b"a2".to_vec());
        assert!(matches!(enqueue_move(&q, addr(), &mut a1), Enq::Pushed));
        assert!(matches!(enqueue_move(&q, addr(), &mut b1), Enq::Pushed));
        assert!(matches!(enqueue_move(&q, addr(), &mut a2), Enq::Dropped(2)));
        // Bounded producer retries (ENQ_RETRIES) then one final rejected push.
        assert_eq!(q.stats().backpressure_blocks as usize, ENQ_RETRIES + 1);
        assert_eq!(q.stats().free_blocks, 1);
        assert_eq!(q.try_pop().unwrap().buf(), b"a1");
        // Next "tick": a client's new block queues behind others and drains after
        // them, while its own blocks stay in order (one FIFO per port).
        let mut a3 = b"a3".to_vec();
        assert!(matches!(enqueue_move(&q, addr(), &mut a3), Enq::Pushed));
        assert_eq!(q.try_pop().unwrap().buf(), b"b1");
        assert_eq!(q.try_pop().unwrap().buf(), b"a3");
        assert!(q.try_pop().is_none());
    }

    #[test]
    fn packed_bytes_identical_after_enqueue_and_drain() {
        // Inline hands `Packer::finish` bytes straight to `sendmmsg`; the sender
        // path enqueues the same bytes. Round-trip must be byte-identical.
        let mut pk = Packer::new(Vec::new(), (7, 1, 42, 2));
        pk.rel(1, b"hello");
        pk.push_state_one(42, &[9u8; STATE_RECORD]);
        pk.push_tick_end(42, 0, 1.0, 2.0, 0, 0);
        let (mut buf, _segs) = pk.finish();
        let inline = buf.clone();
        let q = q(4, 4, DEFAULT_BLOCK_BYTES);
        assert!(matches!(enqueue_move(&q, addr(), &mut buf), Enq::Pushed));
        assert_eq!(drain(&q), inline);
    }

    #[test]
    fn split_multi_segment_slices_reassemble() {
        let q = q(8, 8, MAX_SEGS * STATE_SEG);
        let data = vec![7u8; MAX_SEGS * STATE_SEG + 100];
        for chunk in data.chunks(MAX_SEGS * STATE_SEG) {
            assert!(matches!(enqueue_copy(&q, addr(), chunk), Enq::Pushed));
        }
        assert_eq!(drain(&q), data, "split slices reassemble byte-identically");
        assert_eq!(data.len().div_ceil(STATE_SEG), MAX_SEGS + 1);
    }

    fn sender_fixture() -> (Session, NetStats) {
        TEST_MODE.with(|c| c.set(Some(TxMode::Sender)));
        let _ = init_tx_queues(1);
        let s = Session {
            id: 7, addr: "127.0.0.1:7000".parse().unwrap(), sock: 0,
            kill: std::sync::atomic::AtomicBool::new(false),
            peer_ack: std::sync::atomic::AtomicU32::new(1), recv_next: std::sync::atomic::AtomicU32::new(1),
        };
        (s, NetStats::default())
    }

    fn empty_out(tick: u32) -> StateOut<'static> {
        StateOut { spans: &[], edge: &[], rec: &[], bob_frames: &[], tick, move_seq: 0, x: 0.0, y: 0.0, state: 0, layer: 0 }
    }

    /// Sender mode keeps the inline reliable bookkeeping: a due message is
    /// packed once and `sent_tick` stamped, skipped until `RESEND_TICKS`
    /// elapse, then re-packed and re-stamped; an ack removes it.
    #[test]
    fn sender_mode_preserves_resend_bookkeeping() {
        let (s, stats) = sender_fixture();
        let mut arena = crate::udp::RelArena::default(); let ev = [1u8, 0, 0xA0]; // one reliable frame
        assert!(send_tick(&s, &mut arena, &ev, &[], &[], 10, &stats, &empty_out(10)) > 0);
        assert_eq!(arena.snapshot()[0].2, 10);
        // Within RESEND_TICKS: not re-packed, stamp unchanged.
        assert!(send_tick(&s, &mut arena, &[], &[], &[], 11, &stats, &empty_out(11)) > 0);
        assert_eq!(arena.snapshot()[0].2, 10);
        // Due again: re-packed and re-stamped.
        send_tick(&s, &mut arena, &[], &[], &[], 10 + RESEND_TICKS, &stats, &empty_out(15));
        assert_eq!(arena.snapshot()[0].2, 15);
        // Ack drops it from the resend queue.
        arena.prune_acked(2);
        send_tick(&s, &mut arena, &[], &[], &[], 20, &stats, &empty_out(20));
        assert!(arena.is_empty());
        drain_local(&stats);
        TEST_MODE.with(|c| c.set(None));
    }

    /// The MAX_BACKLOG slow-kick precheck runs before any sender enqueue:
    /// an over-backlog client is killed, nothing is packed or queued.
    #[test]
    fn sender_mode_keeps_backlog_kick_precheck() {
        let (s, stats) = sender_fixture();
        let mut arena = crate::udp::RelArena::default(); arena.enqueue(&vec![0u8; MAX_BACKLOG + 1]);
        assert_eq!(send_tick(&s, &mut arena, &[], &[], &[], 1, &stats, &empty_out(1)), 0);
        assert!(s.kill.load(Ordering::Relaxed));
        assert_eq!(stats.slow_kicks.load(Ordering::Relaxed), 1);
        drain_local(&stats);
        TEST_MODE.with(|c| c.set(None));
    }

    #[test]
    fn handoff_drop_counts_in_tx_drops_and_dropped_blocks() {
        let q = q(4, 2, 4 * STATE_SEG);
        let (mut a, mut b) = (vec![1u8; STATE_SEG], vec![2u8; STATE_SEG]);
        assert!(matches!(enqueue_move(&q, addr(), &mut a), Enq::Pushed));
        assert!(matches!(enqueue_move(&q, addr(), &mut b), Enq::Pushed));
        let (stats, mut pool) = (NetStats::default(), Vec::new());
        let before = DROPPED_BLOCKS.load(Ordering::Relaxed);
        assert!(handoff_to(Some(&q), addr(), vec![3u8; 2 * STATE_SEG], 2, &mut pool, &stats).is_none());
        assert_eq!((DROPPED_BLOCKS.load(Ordering::Relaxed), stats.tx_drops.load(Ordering::Relaxed)), (before + 1, 2));
        assert!(handoff_to(None, addr(), vec![4u8; STATE_SEG], 1, &mut pool, &stats).is_none());
        assert_eq!((DROPPED_BLOCKS.load(Ordering::Relaxed), stats.tx_drops.load(Ordering::Relaxed)), (before + 2, 3));
    }
}
