//! The counting allocator: mimalloc underneath (the churn's 13k connects/s
//! × SessState alloc/free is allocator-heavy), the alloc-kit's Snapshot
//! semantics on top (the live-bytes attribution for the RSS growth: the
//! 10k hold grew 161→369MB — the live-bytes vs the RSS delta separates the
//! app's data from the allocator's retention/fragmentation).
//!
//! The counters are process-global atomics (the Relaxed ordering: the
//! accounting is approximate under concurrency, which is fine for the
//! diagnostics — the exactness is the bots' job, not ours). The 5-second
//! tick report prints the snapshot; the Budget guard flags the per-tick
//! allocation spikes (the BudgetViolation semantics from alloc-kit).

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};

pub struct TotalAllocs;
pub struct LiveAllocs;
pub struct LiveBytes;

static TOTAL_ALLOCS: AtomicUsize = AtomicUsize::new(0);
static LIVE_ALLOCS: AtomicUsize = AtomicUsize::new(0);
static LIVE_BYTES: AtomicUsize = AtomicUsize::new(0);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct AllocSnapshot {
    pub total_allocs: usize,
    pub live_allocs: usize,
    pub live_bytes: usize,
}

/// Reads the counters without stopping the world.
pub fn snapshot() -> AllocSnapshot {
    AllocSnapshot {
        total_allocs: TOTAL_ALLOCS.load(Ordering::Relaxed),
        live_allocs: LIVE_ALLOCS.load(Ordering::Relaxed),
        live_bytes: LIVE_BYTES.load(Ordering::Relaxed),
    }
}

/// The counting allocator: mimalloc when the mimalloc feature is on,
/// System otherwise — the counters are the same either way.
pub struct CountingAlloc;

#[cfg(feature = "mimalloc")]
#[global_allocator]
static GLOBAL: CountingAlloc = CountingAlloc;

impl CountingAlloc {
    #[inline]
    fn post_alloc(&self, size: usize) {
        TOTAL_ALLOCS.fetch_add(1, Ordering::Relaxed);
        LIVE_ALLOCS.fetch_add(1, Ordering::Relaxed);
        LIVE_BYTES.fetch_add(size, Ordering::Relaxed);
    }
}

// SAFETY: the delegation to the underlying allocator preserves the
// GlobalAlloc contract; the counters are Relaxed atomics (the accounting,
// not the synchronization).
#[cfg(feature = "mimalloc")]
unsafe impl GlobalAlloc for CountingAlloc {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let p = mimalloc::MiMalloc.alloc(layout);
        if !p.is_null() {
            self.post_alloc(layout.size());
        }
        p
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        mimalloc::MiMalloc.dealloc(ptr, layout);
        LIVE_ALLOCS.fetch_sub(1, Ordering::Relaxed);
        LIVE_BYTES.fetch_sub(layout.size(), Ordering::Relaxed);
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        let old = layout.size();
        let p = mimalloc::MiMalloc.realloc(ptr, layout, new_size);
        if !p.is_null() {
            LIVE_BYTES.fetch_add(new_size.saturating_sub(old), Ordering::Relaxed);
        }
        p
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        let p = mimalloc::MiMalloc.alloc_zeroed(layout);
        if !p.is_null() {
            self.post_alloc(layout.size());
        }
        p
    }
}

#[cfg(not(feature = "mimalloc"))]
unsafe impl GlobalAlloc for CountingAlloc {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let p = System.alloc(layout);
        if !p.is_null() {
            self.post_alloc(layout.size());
        }
        p
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        System.dealloc(ptr, layout);
        LIVE_ALLOCS.fetch_sub(1, Ordering::Relaxed);
        LIVE_BYTES.fetch_sub(layout.size(), Ordering::Relaxed);
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        let old = layout.size();
        let p = System.realloc(ptr, layout, new_size);
        if !p.is_null() {
            LIVE_BYTES.fetch_add(new_size.saturating_sub(old), Ordering::Relaxed);
        }
        p
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        let p = System.alloc_zeroed(layout);
        if !p.is_null() {
            self.post_alloc(layout.size());
        }
        p
    }
}

