//! Bounded per-port TxBlock queue/pool (E2.2, #35): **new, default unused** —
//! nothing is wired yet; inline TX in `tx` is unchanged. E2.3/E2.4 will use
//! this to decouple fanout packing from kernel send without v2's unbounded
//! `mpsc` + global pool.
//!
//! ## Bounds (defaults, all enforced — never alloc-grow)
//!
//! * Block ≤ `DEFAULT_BLOCK_BYTES` = 46 × 1395 = 64,170 B (one `tx::MAX_SEGS`
//!   GSO slice, exactly like inline `Out`).
//! * ≤ 8 queued blocks/port ⇒ queued ≤ 8 × 64,170 = **513,360 B (501.3 KiB)**,
//!   inside the plan's 256–512 KiB/port window.
//! * ≤ 12 total blocks/port (free + queued + checked-out) ⇒ pool capacity
//!   ≤ 770,040 B/port. At the default 16 ports: ≤ 8,213,760 B queued
//!   (7.83 MiB) and ≤ 12,320,640 B pool capacity (11.75 MiB).
//! * Buffers are allocated lazily on `acquire` up to the block cap and
//!   `recycle` restores capacity to ≤ `block_bytes`; nothing grows unbounded.
//!
//! ## Ownership & concurrency
//!
//! A `TxBlock` is exclusively owned by one holder at a time (acquiring
//! producer → queue → popping sender consumer) and carries exactly one
//! client's datagrams (`addr` + `buf` + derived `segs`); never shared.
//! Lifecycle: `acquire` → fill/`set_addr` → `try_push` (queue owns it) →
//! `try_pop` → send → `recycle` (clears len/addr/segs). Dropping a
//! checked-out block permanently removes that slot (bounded, safe), so
//! callers must recycle on every path. Multiple producers may `try_push`
//! concurrently, one consumer pops per port; safety is a short per-port
//! `Mutex` (no global mutex, no lock across kernel TX work). FIFO is the
//! lock order of successful pushes, so one producer's order is preserved.

use std::collections::VecDeque;
use std::net::SocketAddr;
use std::sync::{Mutex, MutexGuard};
use super::STATE_SEG;

mod batch;

/// Default total blocks per port (free + queued + checked out).
pub(crate) const DEFAULT_MAX_BLOCKS_PER_PORT: usize = 12;
/// Default queued blocks per port.
pub(crate) const DEFAULT_MAX_QUEUED_BLOCKS_PER_PORT: usize = 8;
/// Default max payload per block: one 46-segment GSO slice (as in `tx`).
pub(crate) const DEFAULT_BLOCK_BYTES: usize = MAX_SEGS_PER_BLOCK * STATE_SEG;
/// Default queued-bytes cap per port: 8 × 64,170 = 513,360 B.
pub(crate) const DEFAULT_MAX_QUEUED_BYTES_PER_PORT: usize =
    DEFAULT_MAX_QUEUED_BLOCKS_PER_PORT * DEFAULT_BLOCK_BYTES;
/// Segments per block cap, mirroring `tx::MAX_SEGS`.
const MAX_SEGS_PER_BLOCK: usize = super::tx::MAX_SEGS;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct TxQueueConfig {
    pub max_blocks: usize,
    pub max_queued_blocks: usize,
    pub block_bytes: usize,
}

impl Default for TxQueueConfig {
    fn default() -> Self {
        TxQueueConfig {
            max_blocks: DEFAULT_MAX_BLOCKS_PER_PORT,
            max_queued_blocks: DEFAULT_MAX_QUEUED_BLOCKS_PER_PORT,
            block_bytes: DEFAULT_BLOCK_BYTES,
        }
    }
}

impl TxQueueConfig {
    pub(crate) fn max_queued_bytes(&self) -> usize {
        self.max_queued_blocks.checked_mul(self.block_bytes).expect("txqueue bound overflow")
    }
    fn validate(&self) {
        assert!(self.max_blocks > 0, "txqueue max_blocks must be > 0");
        assert!(self.max_queued_blocks > 0, "txqueue max_queued_blocks must be > 0");
        assert!(self.max_queued_blocks <= self.max_blocks, "queued blocks exceed pool");
        assert!(self.block_bytes > 0, "txqueue block_bytes must be > 0");
        let _ = self.max_queued_bytes();
    }
}

/// One client's queued datagrams. Obtained only from [`TxQueue::acquire`].
#[derive(Debug)]
pub(crate) struct TxBlock {
    addr: Option<SocketAddr>,
    buf: Vec<u8>,
    segs: usize,
}

impl TxBlock {
    fn new(block_bytes: usize) -> Self {
        TxBlock { addr: None, buf: Vec::with_capacity(block_bytes), segs: 0 }
    }
    pub(crate) fn addr(&self) -> Option<SocketAddr> { self.addr }
    pub(crate) fn buf(&self) -> &[u8] { &self.buf }
    pub(crate) fn buf_mut(&mut self) -> &mut Vec<u8> { &mut self.buf }
    pub(crate) fn segs(&self) -> usize { self.segs }
    pub(crate) fn len(&self) -> usize { self.buf.len() }
    pub(crate) fn is_empty(&self) -> bool { self.buf.is_empty() }
    pub(crate) fn set_addr(&mut self, addr: SocketAddr) {
        self.addr = Some(addr);
    }
    fn clear_for_reuse(&mut self, block_bytes: usize) {
        self.addr = None;
        self.segs = 0;
        if self.buf.capacity() > block_bytes {
            self.buf = Vec::with_capacity(block_bytes);
        } else {
            self.buf.clear();
        }
    }
}

/// Rejected `try_push`: the block is handed back so the caller can
/// retry later, recycle it, or count it dropped — never silently lost.
#[derive(Debug)]
pub(crate) enum PushError {
    /// Queue depth or queued-bytes cap reached (backpressure).
    Full(TxBlock),
    /// Payload exceeds `block_bytes` or the 46-segment cap.
    TooLarge(TxBlock),
    /// Empty payload or missing destination address.
    Invalid(TxBlock),
}

impl PushError {
    pub(crate) fn into_block(self) -> TxBlock {
        match self {
            PushError::Full(b) | PushError::TooLarge(b) | PushError::Invalid(b) => b,
        }
    }
    pub(crate) fn is_full(&self) -> bool {
        matches!(self, PushError::Full(_))
    }
}

/// Point-in-time snapshot. `backpressure_blocks` counts rejected
/// `try_push` calls; a rejected block only becomes a drop if the
/// caller drops the returned block instead of retrying/recycling.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct TxQueueStats {
    pub queued_depth: usize,
    pub queued_bytes: usize,
    pub free_blocks: usize,
    pub checked_out_blocks: usize,
    pub high_water_depth: usize,
    pub high_water_bytes: usize,
    pub enqueued_blocks: u64,
    pub enqueued_bytes: u64,
    pub dequeued_blocks: u64,
    pub recycled_blocks: u64,
    pub backpressure_blocks: u64,
    pub oversized_blocks: u64,
    pub invalid_blocks: u64,
    pub pool_exhausted: u64,
}

impl TxQueueStats {
    pub(crate) fn rejected_blocks(&self) -> u64 {
        self.backpressure_blocks + self.oversized_blocks + self.invalid_blocks
    }
}

#[derive(Default)]
struct Counters {
    high_water_depth: usize,
    high_water_bytes: usize,
    enqueued_blocks: u64,
    enqueued_bytes: u64,
    dequeued_blocks: u64,
    recycled_blocks: u64,
    backpressure_blocks: u64,
    oversized_blocks: u64,
    invalid_blocks: u64,
    pool_exhausted: u64,
}

#[derive(Default)]
struct State {
    ready: VecDeque<TxBlock>,
    free: Vec<TxBlock>,
    checked_out: usize,
    queued_bytes: usize,
    counters: Counters,
}

impl State {
    fn live_blocks(&self) -> usize {
        self.free.len() + self.ready.len() + self.checked_out
    }
}

/// Per-port bounded queue + block pool. `Send + Sync`: any number of
/// producers may push concurrently; docs above give the consumer model.
pub(crate) struct TxQueue {
    cfg: TxQueueConfig,
    inner: Mutex<State>,
}

impl TxQueue {
    pub(crate) fn new() -> Self {
        Self::with_config(TxQueueConfig::default())
    }

    pub(crate) fn with_config(cfg: TxQueueConfig) -> Self {
        cfg.validate();
        TxQueue {
            cfg,
            inner: Mutex::new(State { free: Vec::with_capacity(cfg.max_blocks), ..State::default() }),
        }
    }

    pub(crate) fn config(&self) -> TxQueueConfig {
        self.cfg
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.inner.lock().unwrap()
    }

    /// Take a cleared block, allocating one only while the fixed
    /// per-port pool has slots left. `None` = pool exhausted (all
    /// `max_blocks` are free-listed, queued, or checked out).
    pub(crate) fn acquire(&self) -> Option<TxBlock> {
        let mut st = self.lock();
        if let Some(b) = st.free.pop() {
            st.checked_out += 1;
            Some(b)
        } else if st.live_blocks() < self.cfg.max_blocks {
            st.checked_out += 1;
            Some(TxBlock::new(self.cfg.block_bytes))
        } else {
            st.counters.pool_exhausted += 1;
            None
        }
    }

    /// Non-blocking enqueue. On success the queue owns `block` and its
    /// `segs` are derived from the payload length. On any error the
    /// block stays checked out to the caller (see [`PushError`]).
    pub(crate) fn try_push(&self, mut block: TxBlock) -> Result<(), PushError> {
        let len = block.len();
        if len == 0 || block.addr.is_none() {
            self.lock().counters.invalid_blocks += 1;
            return Err(PushError::Invalid(block));
        }
        let segs = len.div_ceil(STATE_SEG);
        if len > self.cfg.block_bytes || segs > MAX_SEGS_PER_BLOCK {
            self.lock().counters.oversized_blocks += 1;
            return Err(PushError::TooLarge(block));
        }
        block.segs = segs;
        let mut st = self.lock();
        if st.ready.len() >= self.cfg.max_queued_blocks || len > self.cfg.max_queued_bytes().saturating_sub(st.queued_bytes) {
            st.counters.backpressure_blocks += 1;
            return Err(PushError::Full(block));
        }
        debug_assert!(st.checked_out > 0);
        st.checked_out -= 1;
        st.ready.push_back(block);
        st.queued_bytes += len;
        st.counters.enqueued_blocks += 1;
        st.counters.enqueued_bytes += len as u64;
        st.counters.high_water_depth = st.counters.high_water_depth.max(st.ready.len());
        st.counters.high_water_bytes = st.counters.high_water_bytes.max(st.queued_bytes);
        debug_assert!(st.queued_bytes <= self.cfg.max_queued_bytes());
        Ok(())
    }

    /// Non-blocking dequeue (FIFO). A popped block stays checked out
    /// until [`TxQueue::recycle`] returns it to the pool.
    pub(crate) fn try_pop(&self) -> Option<TxBlock> {
        let mut st = self.lock();
        let b = st.ready.pop_front()?;
        st.queued_bytes -= b.len();
        st.checked_out += 1;
        st.counters.dequeued_blocks += 1;
        Some(b)
    }

    /// Return a checked-out block to the pool, reset for reuse (no
    /// stale payload/address; capacity restored to ≤ the block cap).
    pub(crate) fn recycle(&self, mut block: TxBlock) {
        block.clear_for_reuse(self.cfg.block_bytes);
        let mut st = self.lock();
        debug_assert!(st.checked_out > 0);
        st.checked_out = st.checked_out.saturating_sub(1);
        st.free.push(block);
        st.counters.recycled_blocks += 1;
        debug_assert!(st.live_blocks() <= self.cfg.max_blocks);
    }

    pub(crate) fn stats(&self) -> TxQueueStats {
        let st = self.lock();
        TxQueueStats {
            queued_depth: st.ready.len(),
            queued_bytes: st.queued_bytes,
            free_blocks: st.free.len(),
            checked_out_blocks: st.checked_out,
            high_water_depth: st.counters.high_water_depth,
            high_water_bytes: st.counters.high_water_bytes,
            enqueued_blocks: st.counters.enqueued_blocks,
            enqueued_bytes: st.counters.enqueued_bytes,
            dequeued_blocks: st.counters.dequeued_blocks,
            recycled_blocks: st.counters.recycled_blocks,
            backpressure_blocks: st.counters.backpressure_blocks,
            oversized_blocks: st.counters.oversized_blocks,
            invalid_blocks: st.counters.invalid_blocks,
            pool_exhausted: st.counters.pool_exhausted,
        }
    }

    pub(crate) fn queued_depth(&self) -> usize {
        self.lock().ready.len()
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.queued_depth() == 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    fn small() -> TxQueue {
        TxQueue::with_config(TxQueueConfig { max_blocks: 4, max_queued_blocks: 2, block_bytes: 16 })
    }
    fn addr() -> SocketAddr {
        "127.0.0.1:7100".parse().unwrap()
    }
    fn filled(q: &TxQueue, data: &[u8]) -> TxBlock {
        let mut b = q.acquire().expect("pool has a block");
        b.buf_mut().extend_from_slice(data);
        b.set_addr(addr());
        b
    }

    #[test]
    fn fifo_order_and_stats() {
        let q = small();
        assert!(q.is_empty() && q.try_pop().is_none());
        q.try_push(filled(&q, b"aa")).unwrap();
        q.try_push(filled(&q, b"bbb")).unwrap();
        let s = q.stats();
        assert_eq!((s.queued_depth, s.queued_bytes, s.free_blocks), (2, 5, 0));
        assert_eq!((s.high_water_depth, s.high_water_bytes), (2, 5));
        assert_eq!((s.enqueued_blocks, s.enqueued_bytes), (2, 5));
        let a = q.try_pop().unwrap();
        assert_eq!(a.buf(), b"aa");
        assert_eq!(a.segs(), 1);
        assert_eq!(a.addr(), Some(addr()));
        let b = q.try_pop().unwrap();
        assert_eq!(b.buf(), b"bbb");
        assert!(q.try_pop().is_none());
        let s = q.stats();
        assert_eq!((s.queued_depth, s.queued_bytes, s.dequeued_blocks), (0, 0, 2));
        q.recycle(a);
        q.recycle(b);
        assert_eq!(q.stats().free_blocks, 2);
    }

    #[test]
    fn full_is_backpressure_and_recovers_block() {
        let q = small();
        q.try_push(filled(&q, b"aa")).unwrap();
        q.try_push(filled(&q, b"bb")).unwrap();
        let third = filled(&q, b"cc");
        let err = q.try_push(third).unwrap_err();
        assert!(err.is_full());
        assert_eq!(q.stats().backpressure_blocks, 1);
        assert_eq!(q.stats().queued_bytes, 4, "queued bytes stay <= 2*16 cap");
        let mut third = err.into_block();
        assert_eq!(third.buf(), b"cc", "rejected payload intact, not lost");
        let first = q.try_pop().unwrap();
        q.try_push(third).unwrap();
        assert_eq!(q.try_pop().unwrap().buf(), b"bb");
        assert_eq!(q.try_pop().unwrap().buf(), b"cc");
        q.recycle(first);
        third = q.acquire().unwrap();
        assert!(third.is_empty() && third.addr().is_none() && third.segs() == 0);
    }

    #[test]
    fn oversized_and_invalid_are_rejected() {
        let q = small();
        let big = filled(&q, &[7u8; 17]);
        assert!(matches!(q.try_push(big), Err(PushError::TooLarge(_))));
        let empty = filled(&q, b"");
        assert!(matches!(q.try_push(empty), Err(PushError::Invalid(_))));
        let mut no_addr = q.acquire().unwrap();
        no_addr.buf_mut().extend_from_slice(b"x");
        assert!(matches!(q.try_push(no_addr), Err(PushError::Invalid(_))));
        let s = q.stats();
        assert_eq!((s.oversized_blocks, s.invalid_blocks, s.rejected_blocks()), (1, 2, 3));
        assert_eq!(s.queued_depth, 0);
    }

    #[test]
    fn pool_never_exceeds_total_blocks_and_recycle_resets() {
        let q = small();
        let mut held: Vec<TxBlock> = (0..4).map(|_| q.acquire().unwrap()).collect();
        assert!(q.acquire().is_none(), "5th block exceeds fixed pool");
        assert_eq!(q.stats().pool_exhausted, 1);
        // Grow one buffer past the cap, then recycle: reuse must be
        // cleared and capacity restored to the block cap.
        let mut grown = held.remove(0);
        grown.buf_mut().extend_from_slice(&[9u8; 64]);
        grown.set_addr(addr());
        assert!(grown.buf_mut().capacity() > 16);
        q.recycle(grown);
        let mut reused = q.acquire().unwrap();
        assert!(reused.is_empty() && reused.addr().is_none() && reused.segs() == 0);
        assert!(reused.buf_mut().capacity() <= 16, "capacity restored to block cap");
    }

    #[test]
    fn default_bounds_match_plan_window() {
        let cfg = TxQueueConfig::default();
        assert_eq!(cfg.block_bytes, 64_170);
        assert_eq!(cfg.max_queued_bytes(), 513_360);
        assert!((256 << 10) <= cfg.max_queued_bytes() && cfg.max_queued_bytes() <= (512 << 10));
        assert_eq!(DEFAULT_MAX_BLOCKS_PER_PORT * cfg.block_bytes * 16, 12_320_640);
        assert_eq!(cfg.max_queued_bytes() * 16, 8_213_760);
    }

    #[test]
    fn concurrent_producers_single_consumer_preserve_per_producer_order() {
        let q = Arc::new(TxQueue::with_config(TxQueueConfig {
            max_blocks: 8,
            max_queued_blocks: 4,
            block_bytes: 16,
        }));
        let producers = 4u8;
        let per = 25u32;
        let mut handles = Vec::new();
        for p in 0..producers {
            let q = Arc::clone(&q);
            handles.push(std::thread::spawn(move || {
                for seq in 0..per {
                    // Retry on pool/backpressure; main thread drains.
                    let mut b = loop {
                        if let Some(b) = q.acquire() {
                            break b;
                        }
                        std::thread::yield_now();
                    };
                    let mut payload = [0u8; 5];
                    payload[0] = p;
                    payload[1..].copy_from_slice(&seq.to_le_bytes());
                    b.buf_mut().extend_from_slice(&payload);
                    b.set_addr(addr());
                    let mut b = match q.try_push(b) {
                        Ok(()) => continue,
                        Err(e) => e.into_block(),
                    };
                    loop {
                        match q.try_push(b) {
                            Ok(()) => break,
                            Err(e) => {
                                b = e.into_block();
                                std::thread::yield_now();
                            }
                        }
                    }
                }
            }));
        }
        let total = producers as usize * per as usize;
        let mut last: [i64; 4] = [-1; 4];
        for _ in 0..total {
            let b = loop {
                if let Some(b) = q.try_pop() {
                    break b;
                }
                std::thread::yield_now();
            };
            let p = b.buf()[0] as usize;
            let seq = u32::from_le_bytes(b.buf()[1..5].try_into().unwrap()) as i64;
            assert!(seq > last[p], "producer {p} order: {seq} after {}", last[p]);
            last[p] = seq;
            assert!(q.stats().queued_bytes <= q.config().max_queued_bytes());
            q.recycle(b);
        }
        for h in handles {
            h.join().unwrap();
        }
        let s = q.stats();
        assert_eq!(s.enqueued_blocks, total as u64);
        assert_eq!(s.dequeued_blocks, total as u64);
        assert_eq!(s.recycled_blocks, total as u64);
        assert!(s.queued_depth == 0 && s.queued_bytes == 0);
        assert!(s.high_water_bytes <= q.config().max_queued_bytes());
    }
}
