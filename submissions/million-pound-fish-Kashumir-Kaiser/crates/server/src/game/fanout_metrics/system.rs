//! Sample on entry/exit of an owned fanout pass. No per-viewer system calls.
//! Network counters cover the host, not a particular UDP port or process.
use std::{cell::Cell, sync::OnceLock, time::Instant};

fn enabled() -> bool {
    static ACTIVE: OnceLock<bool> = OnceLock::new();
    *ACTIVE.get_or_init(|| {
        cfg!(target_os = "linux")
            && std::env::var("TIDE_WORKER_DIAGNOSTICS").as_deref() == Ok("on")
    })
}

#[derive(Clone, Copy)]
struct Sample {
    at: Instant,
    // User CPU us, kernel CPU us, voluntary and involuntary switches.
    counts: [u64; 4],
}

#[cfg(target_os = "linux")]
fn sample() -> Option<Sample> {
    let mut usage = std::mem::MaybeUninit::<libc::rusage>::uninit();
    // SAFETY: getrusage writes a complete rusage on success.
    let r = unsafe {
        if libc::getrusage(libc::RUSAGE_THREAD, usage.as_mut_ptr()) != 0 {
            return None;
        }
        usage.assume_init()
    };
    let us = |v: libc::timeval| v.tv_sec as u64 * 1_000_000 + v.tv_usec as u64;
    Some(Sample {
        at: Instant::now(),
        counts: [us(r.ru_utime), us(r.ru_stime), r.ru_nvcsw as u64, r.ru_nivcsw as u64],
    })
}

#[cfg(not(target_os = "linux"))]
fn sample() -> Option<Sample> { None }

thread_local! {static START: Cell<Option<Sample>> = const { Cell::new(None) };}

pub(in crate::game) fn enter() {
    if enabled() { START.with(|s| s.set(sample())); }
}

#[derive(Clone, Copy, Default)]
pub(super) struct Usage {
    passes: u64,
    wall_us: u64,
    counts: [u64; 4],
}

impl Usage {
    pub(super) fn finish(&mut self) {
        if !enabled() { return; }
        let Some(a) = START.with(Cell::take) else { return };
        let Some(b) = sample() else { return };
        self.passes += 1;
        self.wall_us += b.at.duration_since(a.at).as_micros() as u64;
        for (j, count) in self.counts.iter_mut().enumerate() {
            *count += b.counts[j].saturating_sub(a.counts[j]);
        }
    }
}

fn softnet(text: &str) -> Option<[u64; 3]> {
    let mut sum = [0; 3];
    if text.trim().is_empty() { return None; }
    for line in text.lines() {
        let mut fields = line.split_ascii_whitespace();
        for total in &mut sum {
            *total += u32::from_str_radix(fields.next()?, 16).ok()? as u64;
        }
    }
    Some(sum)
}

fn network() -> Option<[u64; 3]> {
    softnet(&std::fs::read_to_string("/proc/net/softnet_stat").ok()?)
}

fn delta(a: [u64; 3], b: [u64; 3]) -> Option<[u64; 3]> {
    Some([b[0].checked_sub(a[0])?, b[1].checked_sub(a[1])?, b[2].checked_sub(a[2])?])
}

#[derive(Default)]
pub(super) struct Window {
    network_start: Option<[u64; 3]>,
    initialized: bool,
    total: Usage,
    slowest: (u64, u32, usize, Usage),
}

impl Window {
    pub(super) fn start(&mut self) {
        if !self.initialized {
            self.initialized = true;
            if enabled() { self.network_start = network(); }
        }
    }
    pub(super) fn observe(&mut self, tick: u32, worker: usize, finish: u64, usage: Usage) {
        if usage.passes == 0 { return; }
        self.total.passes += usage.passes;
        self.total.wall_us += usage.wall_us;
        for (dest, n) in self.total.counts.iter_mut().zip(usage.counts) { *dest += n; }
        if finish > self.slowest.0 { self.slowest = (finish, tick, worker, usage); }
    }
    pub(super) fn report(&mut self, tick: u32) {
        if !enabled() { return; }
        let end = network();
        let net = self.network_start.zip(end).and_then(|(a,b)| delta(a,b));
        self.network_start = end;
        let all = std::mem::take(&mut self.total);
        let (finish, at, worker, last) = std::mem::take(&mut self.slowest);
        eprintln!(concat!("worker_window tick={} passes={} wall_us_sum={} user_us_system_us_voluntary_involuntary={:?}",
            " slow_tick={} worker={} finish_us={} worker_wall_us={} worker_user_us_system_us_voluntary_involuntary={:?}",
            " host_softnet_processed_dropped_squeezed={:?}"),
            tick, all.passes, all.wall_us, all.counts, at, worker, finish, last.wall_us, last.counts, net);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn softnet_handles_multiple_cores_missing_fields_and_counter_resets() {
        let n = softnet("000000ff 0 1 extra\n01 02 03\n").unwrap();
        assert_eq!(n, [256, 2, 4]);
        assert_eq!(delta([255, 1, 4], n), Some([1, 1, 0]));
        assert_eq!(delta(n, [256, 0, 10]), None);
        for src in ["", "0 1", "0 z 4", "0 1 1\n0"] { assert_eq!(softnet(src), None); }
    }
    #[test]
    fn two_pass_usage_and_latest_finish_stay_paired() {
        let mut w = Window::default();
        let usage = Usage { passes: 2, wall_us: 33, counts: [12, 7, 1, 2] };
        w.observe(9, 1, 88, usage);
        w.observe(10, 2, 45, usage);
        w.observe(10, 3, 99, Usage::default());
        assert_eq!(w.total.passes, 4);
        assert_eq!(w.total.counts, [24, 14, 2, 4]);
        let (finish, tick, worker, u) = w.slowest;
        assert_eq!((finish, tick, worker, u.wall_us), (88, 9, 1, 33));
    }
}
