//! Batched `TxQueue` operations (E2.4c, #78): a sender drains and recycles a
//! whole `sendmmsg` batch under **one** per-port lock instead of two locks per
//! block. Same FIFO order, bounds and counters as the single-block API; this
//! is the only reason a 20k fan-out burst can be drained concurrently without
//! the per-block mutex cost starving the sender threads on a 4-core host.

use super::{TxBlock, TxQueue};

impl TxQueue {
    /// Pop up to `max` blocks FIFO into `out` with one lock. Returns the count.
    pub(crate) fn try_pop_batch(&self, out: &mut Vec<TxBlock>, max: usize) -> usize {
        let mut st = self.inner.lock().unwrap();
        let n = max.min(st.ready.len());
        for _ in 0..n {
            let b = st.ready.pop_front().expect("length checked");
            st.queued_bytes -= b.len();
            st.checked_out += 1;
            st.counters.dequeued_blocks += 1;
            out.push(b);
        }
        n
    }

    /// Recycle a sent batch with one lock (clears each block for reuse).
    pub(crate) fn recycle_batch(&self, blocks: impl IntoIterator<Item = TxBlock>) {
        let mut st = self.inner.lock().unwrap();
        for mut block in blocks {
            block.clear_for_reuse(self.cfg.block_bytes);
            st.checked_out = st.checked_out.saturating_sub(1);
            st.free.push(block);
            st.counters.recycled_blocks += 1;
        }
        debug_assert!(st.live_blocks() <= self.cfg.max_blocks);
    }

    /// No-socket fast path (bench/tests): pop and recycle up to `max` blocks
    /// under one lock, exactly accounting them as dequeued + recycled.
    pub(crate) fn discard_batch(&self, max: usize) -> usize {
        let mut st = self.inner.lock().unwrap();
        let n = max.min(st.ready.len());
        for _ in 0..n {
            let mut b = st.ready.pop_front().expect("length checked");
            st.queued_bytes -= b.len();
            b.clear_for_reuse(self.cfg.block_bytes);
            st.free.push(b);
            st.counters.dequeued_blocks += 1;
            st.counters.recycled_blocks += 1;
        }
        debug_assert!(st.live_blocks() <= self.cfg.max_blocks);
        n
    }
}
