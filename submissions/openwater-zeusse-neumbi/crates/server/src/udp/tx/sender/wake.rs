//! Coalesced sender wake (E2.4c, #78).
//!
//! `notify_work` bumps a generation at most once while work is outstanding
//! (`pending`), so a 20k-block fan-out burst produces one wakeup instead of a
//! per-block futex storm; tick end/shutdown use `notify` unconditionally.
//! `wait` evaluates its predicate under the same mutex `notify` bumps and also
//! returns while `pending`, which closes the clear-then-push race: a sender
//! only sleeps with `pending == false`, and any later enqueue sets it again.
//! An idle sender therefore sleeps without spinning and without losing work.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Condvar, Mutex};

#[derive(Default)]
struct WakeState {
    generation: u64,
    shutdown: bool,
}

#[derive(Default)]
pub(super) struct Wake {
    state: Mutex<WakeState>,
    cv: Condvar,
    /// Work may be queued. Producers only notify on the false->true edge;
    /// a sender clears it after a full drain and re-checks before sleeping.
    pending: AtomicBool,
    /// Producer-edge wakeups actually signalled (test/bench evidence; not a
    /// spin: an idle sender never increments this).
    producer_wakeups: AtomicU64,
}

impl Wake {
    pub(super) fn notify(&self) {
        let mut s = self.state.lock().unwrap();
        s.generation = s.generation.wrapping_add(1);
        self.cv.notify_all();
    }

    /// Producer-side wake: cheap shared read on the hot path, one generation
    /// bump per outstanding-work burst. Lost-wake safe together with `wait`.
    pub(super) fn notify_work(&self) {
        if self.pending.load(Ordering::Relaxed) || self.pending.swap(true, Ordering::AcqRel) {
            return;
        }
        self.producer_wakeups.fetch_add(1, Ordering::Relaxed);
        self.notify();
    }

    pub(super) fn generation(&self) -> u64 {
        self.state.lock().unwrap().generation
    }

    /// Idle transition: producers may notify again from here on.
    pub(super) fn clear_pending(&self) {
        self.pending.store(false, Ordering::Release);
    }

    pub(super) fn producer_wakeups(&self) -> u64 {
        self.producer_wakeups.load(Ordering::Relaxed)
    }

    /// Block until the generation moves past `seen`, work is pending, or
    /// shutdown. Lost-wake safe (see the module docs).
    pub(super) fn wait(&self, seen: u64) -> Option<u64> {
        let mut s = self.state.lock().unwrap();
        loop {
            if s.shutdown {
                return None;
            }
            if s.generation != seen {
                return Some(s.generation);
            }
            if self.pending.load(Ordering::Acquire) {
                return Some(seen);
            }
            s = self.cv.wait(s).unwrap();
        }
    }

    pub(super) fn shutdown(&self) {
        let mut s = self.state.lock().unwrap();
        s.shutdown = true;
        self.cv.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Wake edges coalesce: many producer notifications with no drain in
    /// between bump the generation (and pay the futex) once, not per block.
    #[test]
    fn producer_wakes_coalesce_until_drain() {
        let w = Wake::default();
        for _ in 0..100 {
            w.notify_work();
        }
        assert_eq!(w.producer_wakeups(), 1);
        assert!(w.pending.load(Ordering::Relaxed));
        w.clear_pending();
        w.notify_work();
        assert_eq!(w.producer_wakeups(), 2);
    }

    /// No busy spin: an untouched wake has no notifications and `wait` blocks
    /// (a generation move is required to return).
    #[test]
    fn idle_wake_does_not_spin() {
        let w = Wake::default();
        assert_eq!(w.producer_wakeups(), 0);
        let g = w.generation();
        w.notify();
        assert_eq!(w.wait(g), Some(g + 1));
        w.shutdown();
        assert_eq!(w.wait(g + 1), None);
    }
}
