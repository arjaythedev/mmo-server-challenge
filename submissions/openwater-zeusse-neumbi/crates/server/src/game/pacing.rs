//! Production tick pacing decision (extracted from the `run` loop) so the
//! benchmark replays the exact absolute-deadline / late / rebase policy:
//! `next += TICK`; sleep if the deadline is ahead, else count late and rebase
//! once more than `rebase_ticks` behind.

use std::sync::OnceLock;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use super::types::{rebase_ticks, World, HIST_MASK, TICK};

pub const DEFAULT_PACE_MS: u32 = 0;
/// Opt-in tick skip stays OFF by default pending upstream ruling (#21).
pub const DEFAULT_SKIP_LATE_TICKS: u32 = 0;
pub const DEFAULT_SKIP_COOLDOWN_TICKS: u32 = 250;
pub const PACE_MIN_BYTES: u64 = 256 * 1024;
pub const PACE_STEP_BYTES: u64 = 64 * 1024;
pub const PACE_MAX_WAIT_NS: u64 = 1_500_000;
pub const PACE_SLEEP_FLOOR_NS: u64 = 50_000;

/// Parse `TIDE_PACE_MS`: unset/unparsable -> default, clamp `0..=45` (0 disables).
pub fn parse_pace_ms(raw: Option<&str>) -> u32 {
    raw.and_then(|s| s.trim().parse().ok()).unwrap_or(DEFAULT_PACE_MS).min(45)
}

pub fn pace_ms() -> u32 {
    static V: OnceLock<u32> = OnceLock::new();
    *V.get_or_init(|| parse_pace_ms(std::env::var("TIDE_PACE_MS").ok().as_deref()))
}

/// Parse `TIDE_SKIP_LATE_TICKS`: unset/unparsable -> 0 (OFF), clamp `0..=20`.
pub fn parse_skip_late_ticks(raw: Option<&str>) -> u32 {
    raw.and_then(|s| s.trim().parse().ok()).unwrap_or(DEFAULT_SKIP_LATE_TICKS).min(20)
}

pub fn skip_late_ticks() -> u32 {
    static V: OnceLock<u32> = OnceLock::new();
    *V.get_or_init(|| parse_skip_late_ticks(std::env::var("TIDE_SKIP_LATE_TICKS").ok().as_deref()))
}

/// Parse `TIDE_SKIP_COOLDOWN_TICKS`: default 250, clamp `200..=10000`, so
/// the max skip rate is `1/250 = 0.40% < 0.5%` and never 2 ticks in a row.
pub fn parse_skip_cooldown_ticks(raw: Option<&str>) -> u32 {
    raw.and_then(|s| s.trim().parse().ok()).unwrap_or(DEFAULT_SKIP_COOLDOWN_TICKS).clamp(200, 10_000)
}

pub fn skip_cooldown_ticks() -> u32 {
    static V: OnceLock<u32> = OnceLock::new();
    *V.get_or_init(|| parse_skip_cooldown_ticks(std::env::var("TIDE_SKIP_COOLDOWN_TICKS").ok().as_deref()))
}

/// Pure byte-paced wait: spread `sent_bytes` of an estimated `est_bytes`
/// tick over `pace_ms` from tick start; 0 = no sleep.
pub fn pace_wait_ns(elapsed_ns: u64, sent_bytes: u64, est_bytes: u64, pace_ms: u32) -> u64 {
    if pace_ms == 0 || est_bytes < PACE_MIN_BYTES || sent_bytes == 0 { return 0; }
    let budget_ns = (pace_ms as u64) * 1_000_000;
    if elapsed_ns >= budget_ns { return 0; }
    let target_ns = ((sent_bytes as u128).saturating_mul(budget_ns as u128) / (est_bytes as u128)).min(budget_ns as u128) as u64;
    if elapsed_ns >= target_ns { return 0; }
    let wait = (target_ns - elapsed_ns).min(PACE_MAX_WAIT_NS);
    if wait < PACE_SLEEP_FLOOR_NS { 0 } else { wait }
}

/// Per-tick TX pacer shared by fan-out workers (atomic sent counter).
pub struct TxPace {
    tick_start: Instant,
    est_bytes: u64,
    pace_ms: u32,
    sent_bytes: AtomicU64,
}

impl TxPace {
    pub fn new(tick_start: Instant, last_tick_bytes: u64, pace_ms: u32) -> Self {
        Self { tick_start, est_bytes: last_tick_bytes.saturating_mul(5) / 4, pace_ms, sent_bytes: AtomicU64::new(0) }
    }

    pub fn active(&self) -> bool { self.pace_ms > 0 }

    pub fn on_flush(&self, bytes: u64) {
        if self.pace_ms == 0 { return; }
        let sent = self.sent_bytes.fetch_add(bytes, Ordering::Relaxed) + bytes;
        let wait = pace_wait_ns(self.tick_start.elapsed().as_nanos() as u64, sent, self.est_bytes, self.pace_ms);
        if wait > 0 { std::thread::sleep(Duration::from_nanos(wait)); }
    }
}

/// Result of advancing the schedule at the end of one tick.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pace {
    /// Deadline is in the future: sleep until it.
    OnTime { deadline: Instant },
    /// Deadline already passed: count late (and maybe rebase).
    Late { rebased: bool },
}

/// Absolute-deadline tick schedule with production late/rebase policy.
#[derive(Clone, Debug)]
pub struct TickPacer {
    next: Instant,
    tick: Duration,
    rebase_after: Duration,
    rebases: u64,
}

impl TickPacer {
    pub fn new(start: Instant, tick: Duration, rebase_ticks: u32) -> Self {
        Self { next: start, tick, rebase_after: tick * rebase_ticks.max(1), rebases: 0 }
    }

    /// Production schedule: 20 Hz `TICK` and the `TIDE_REBASE_TICKS` policy.
    pub fn production(start: Instant) -> Self {
        Self::new(start, TICK, rebase_ticks())
    }

    /// Advance one tick against the clock reading `now` (after tick work).
    pub fn advance(&mut self, now: Instant) -> Pace {
        self.next += self.tick;
        if self.next > now {
            Pace::OnTime { deadline: self.next }
        } else {
            let rebased = now - self.next > self.rebase_after;
            if rebased {
                self.next = now;
                self.rebases += 1;
            }
            Pace::Late { rebased }
        }
    }

    /// How far `now` is past the next tick deadline (zero if ahead).
    pub fn behind(&self, now: Instant) -> Duration { now.saturating_duration_since(self.next) }

    /// Rebase threshold in ticks (`TIDE_REBASE_TICKS`, default 20).
    pub fn rebase_ticks(&self) -> u32 { (self.rebase_after.as_nanos() / self.tick.as_nanos().max(1)) as u32 }
}

/// Opt-in late-tick skipper: after `drain`/`simulate`, skip `encode_and_grid`
/// + `fanout` at most once per cooldown when the schedule is at least
/// `late_threshold` ticks behind. Disabled (threshold 0) by default.
pub struct TickSkipper {
    late_threshold: u32,
    cooldown_ticks: u32,
    ticks_since_skip: u32,
    skipped_total: u64,
}

impl TickSkipper {
    pub fn new(late_threshold: u32, cooldown_ticks: u32) -> Self {
        let cooldown_ticks = cooldown_ticks.clamp(200, 10_000);
        // Start eligible: the cooldown bounds the rate since the last skip,
        // and no skip has happened yet.
        Self { late_threshold: late_threshold.min(20), cooldown_ticks, ticks_since_skip: cooldown_ticks, skipped_total: 0 }
    }

    pub fn production() -> Self { Self::new(skip_late_ticks(), skip_cooldown_ticks()) }

    pub fn enabled(&self) -> bool { self.late_threshold > 0 }

    pub fn skipped_total(&self) -> u64 { self.skipped_total }

    pub fn should_skip(&mut self, behind: Duration) -> bool {
        if self.late_threshold == 0 { return false; }
        self.ticks_since_skip = self.ticks_since_skip.saturating_add(1);
        if behind >= TICK * self.late_threshold && self.ticks_since_skip >= self.cooldown_ticks {
            self.ticks_since_skip = 0;
            self.skipped_total += 1;
            true
        } else { false }
    }
}

/// Startup log line for the opt-in tick skip (kept here so `mod.rs` stays
/// within its file-size budget).
pub fn tick_skip_startup_line(skipper: &TickSkipper) -> String {
    if skipper.enabled() {
        format!("tick_skip: enabled threshold={} ticks cooldown={} ticks (opt-in; pending upstream #21)", skipper.late_threshold, skipper.cooldown_ticks)
    } else {
        "tick_skip: disabled (TIDE_SKIP_LATE_TICKS=0; opt-in pending upstream arjaythedev/mmo-server-challenge#21)".to_string()
    }
}

/// Bookkeeping for one skipped tick: record the history row so the next
/// survey sees exact positions, publish `tick + 1` to UDP rate limiting,
/// advance the tick, and clear the incoming dead-ring bucket. Deliberately
/// preserves `bcast`, `chats`/`chat_idx` and `views[].events` for delivery
/// on the next tick (never clears them here).
pub fn skip_tick(w: &mut World) {
    w.record_history_row();
    if w.udp { crate::udp::CURRENT_TICK.store(w.tick.wrapping_add(1), Ordering::Relaxed); }
    w.tick += 1;
    w.dead_ring[(w.tick as usize) & HIST_MASK].clear();
}

#[cfg(test)]
mod tests {
    use super::super::types::parse_rebase_ticks;
    use super::*;

    /// Replay work with sleep-to-deadline; returns (late, rebases, window late).
    fn simulate(work_ms: &[u64]) -> (u64, u64, Vec<u64>) {
        let start = Instant::now();
        let mut p = TickPacer::new(start, Duration::from_millis(50), 2);
        let (mut now, mut window_start_ms, mut late_in_window, mut windows) = (start, 0u128, 0u64, Vec::new());
        for &d in work_ms {
            now += Duration::from_millis(d);
            if (now - start).as_millis().saturating_sub(window_start_ms) >= 5000 {
                windows.push(late_in_window);
                (late_in_window, window_start_ms) = (0, (now - start).as_millis());
            }
            match p.advance(now) { Pace::OnTime { deadline } => now = deadline, Pace::Late { .. } => late_in_window += 1 }
        }
        if late_in_window > 0 { windows.push(late_in_window); }
        (windows.iter().sum(), p.rebases, windows)
    }

    #[test]
    fn production_vectors_unchanged() {
        for (w, late) in [(&[55, 46][..], 2), (&[40, 20, 15, 60], 1), (&[10, 60], 1)] { assert_eq!(simulate(w).0, late); }
        let mut d = vec![40u64; 99];
        d.push(60);
        assert_eq!(simulate(&d), (1, 0, vec![0, 1]), "[99x40,60] window order");
        let mut d = vec![40u64; 199];
        d.extend([60, 40]);
        assert_eq!(simulate(&d), (2, 0, vec![0, 1, 1]), "[100x40,99x40,60,40]");
    }

    #[test]
    fn rebase_resets_schedule_then_sleeps() {
        let start = Instant::now();
        let (mut p, now) = (TickPacer::new(start, Duration::from_millis(50), 2), start + Duration::from_millis(200));
        assert_eq!(p.advance(now), Pace::Late { rebased: true });
        assert_eq!(p.rebases, 1);
        assert_eq!(p.advance(now + Duration::from_millis(10)), Pace::OnTime { deadline: now + Duration::from_millis(50) });
        // A small overrun is late but does not rebase.
        let mut p = TickPacer::new(start, Duration::from_millis(50), 2);
        assert_eq!((p.advance(start + Duration::from_millis(55)), p.rebases), (Pace::Late { rebased: false }, 0));
    }

    #[test]
    fn rebase_ticks_defaults_to_twenty() {
        assert_eq!(parse_rebase_ticks(None), 20);
        assert_eq!(parse_rebase_ticks(Some("bad")), 20);
        assert_eq!(parse_rebase_ticks(Some("0")), 1);
        assert_eq!(parse_rebase_ticks(Some("5000")), 1000);
        assert_eq!(parse_rebase_ticks(Some("5")), 5);
        if std::env::var_os("TIDE_REBASE_TICKS").is_none() {
            assert_eq!(rebase_ticks(), 20);
            assert_eq!(TickPacer::production(Instant::now()).rebase_ticks(), 20);
        }
    }

    #[test]
    fn twenty_tick_threshold_rebases_only_after_twenty_late_ticks() {
        let start = Instant::now();
        let mut p = TickPacer::new(start, TICK, 20);
        assert_eq!(p.rebase_ticks(), 20);
        // Two consecutive ticks finishing 120 ms behind schedule: late, no rebase.
        assert_eq!(p.advance(start + Duration::from_millis(170)), Pace::Late { rebased: false });
        assert_eq!(p.advance(start + Duration::from_millis(220)), Pace::Late { rebased: false });
        assert_eq!(p.rebases, 0);
        // Exactly 20 ticks (1000 ms) behind: strict `>` means still no rebase.
        assert_eq!(p.advance(start + Duration::from_millis(1150)), Pace::Late { rebased: false });
        assert_eq!(p.rebases, 0);
        // Just over 1000 ms behind (21 ticks): rebase exactly once.
        assert_eq!(p.advance(start + Duration::from_millis(1201)), Pace::Late { rebased: true });
        assert_eq!(p.rebases, 1);
    }

    #[test]
    fn tx_pace_parse_and_wait() {
        assert_eq!(parse_pace_ms(None), 0);
        assert_eq!(parse_pace_ms(Some("bad")), 0);
        assert_eq!(parse_pace_ms(Some("0")), 0);
        assert_eq!(parse_pace_ms(Some("38")), 38);
        assert_eq!(parse_pace_ms(Some("46")), 45);
        let est = 1_000_000u64;
        assert_eq!(pace_wait_ns(0, 100_000, est, 0), 0, "disabled");
        assert_eq!(pace_wait_ns(0, 100_000, PACE_MIN_BYTES - 1, 38), 0, "below min");
        assert_eq!(pace_wait_ns(0, 0, est, 38), 0, "zero sent");
        assert_eq!(pace_wait_ns(38_000_000, 100_000, est, 38), 0, "elapsed >= budget");
        // sent=250k/1M -> target 9.5ms; elapsed 10ms is past it.
        assert_eq!(pace_wait_ns(10_000_000, 250_000, est, 38), 0, "elapsed >= target");
        assert_eq!(pace_wait_ns(0, 250_000, est, 38), PACE_MAX_WAIT_NS, "capped");
        assert_eq!(pace_wait_ns(9_490_000, 250_000, est, 38), 0, "sub-floor (10k < 50k)");
        // sent > est: target capped to budget 38ms -> wait capped at max.
        assert_eq!(pace_wait_ns(0, 2_000_000, est, 38), PACE_MAX_WAIT_NS, "sent>est capped to budget");
        assert_eq!(pace_wait_ns(37_000_000, 2_000_000, est, 38), 1_000_000, "within budget");
    }

    #[test]
    fn tick_skip_defaults_off_and_parsers_clamp() {
        assert_eq!(DEFAULT_SKIP_LATE_TICKS, 0, "opt-in only, pending upstream #21");
        assert_eq!(parse_skip_late_ticks(None), 0);
        assert_eq!(parse_skip_late_ticks(Some("bad")), 0);
        assert_eq!(parse_skip_late_ticks(Some("-1")), 0);
        assert_eq!(parse_skip_late_ticks(Some("0")), 0);
        assert_eq!(parse_skip_late_ticks(Some(" 2 ")), 2);
        assert_eq!(parse_skip_late_ticks(Some("20")), 20);
        assert_eq!(parse_skip_late_ticks(Some("21")), 20);
        assert_eq!(parse_skip_late_ticks(Some("999")), 20);
        assert_eq!(DEFAULT_SKIP_COOLDOWN_TICKS, 250);
        assert_eq!(parse_skip_cooldown_ticks(None), 250);
        assert_eq!(parse_skip_cooldown_ticks(Some("bad")), 250);
        assert_eq!(parse_skip_cooldown_ticks(Some("0")), 200);
        assert_eq!(parse_skip_cooldown_ticks(Some("199")), 200);
        assert_eq!(parse_skip_cooldown_ticks(Some("250")), 250);
        assert_eq!(parse_skip_cooldown_ticks(Some("10000")), 10_000);
        assert_eq!(parse_skip_cooldown_ticks(Some("10001")), 10_000);
        if std::env::var_os("TIDE_SKIP_LATE_TICKS").is_none() && std::env::var_os("TIDE_SKIP_COOLDOWN_TICKS").is_none() {
            assert_eq!(skip_late_ticks(), 0);
            assert_eq!(skip_cooldown_ticks(), 250);
        }
        assert_eq!(tick_skip_startup_line(&TickSkipper::new(0, 250)), "tick_skip: disabled (TIDE_SKIP_LATE_TICKS=0; opt-in pending upstream arjaythedev/mmo-server-challenge#21)");
        assert_eq!(tick_skip_startup_line(&TickSkipper::new(2, 250)), "tick_skip: enabled threshold=2 ticks cooldown=250 ticks (opt-in; pending upstream #21)");
    }

    #[test]
    fn tick_skipper_never_consecutive_and_rate_capped() {
        let late = Duration::from_secs(10);
        let mut off = TickSkipper::new(0, 250);
        assert!(!off.enabled());
        for _ in 0..10_000 { assert!(!off.should_skip(late), "threshold 0 never skips"); }
        assert_eq!(off.skipped_total(), 0);
        // Below the late threshold (2 ticks = 100 ms) never skips.
        let mut shy = TickSkipper::new(2, 250);
        for _ in 0..1_000 { assert!(!shy.should_skip(Duration::from_millis(99))); }
        let mut s = TickSkipper::new(2, 250);
        let (mut prev, mut n) = (false, 0u64);
        for _ in 0..10_000 {
            let x = s.should_skip(late);
            assert!(!(x && prev), "never skips 2 consecutive ticks");
            prev = x;
            n += x as u64;
        }
        assert!(n <= 10_000 / 250, "max rate 1/250 = 0.40% < 0.5% budget, got {n}");
        assert_eq!(s.skipped_total(), n);
    }

    #[test]
    fn tick_pacer_behind_measures_deadline_overrun() {
        let start = Instant::now();
        let mut p = TickPacer::new(start, TICK, 20);
        assert_eq!(p.behind(start), Duration::ZERO);
        assert_eq!(p.behind(start + Duration::from_millis(120)), Duration::from_millis(120));
        p.advance(start + Duration::from_millis(120)); // next = start + 50 ms
        assert_eq!(p.behind(start + Duration::from_millis(120)), Duration::from_millis(70));
    }
}
