//! Real-wall paced tick records and modeled-vs-real late/window comparison
//! (Bench v2 B10): the model replays recorded work through E1.2 `model_late_windows`.
use crate::metrics::{esc, fnum, model_late_windows, stats_ms, LateWindows};
#[derive(Clone, Copy, Debug, Default)]
pub struct PacedTick {
    /// Pre-sleep tick end since the first measured tick (model `t_end`).
    pub end_ms: f64, pub tick_ms: f64, pub work_ms: f64,
    pub fan_ms: f64, pub wire: u64, pub late: bool, pub rebased: bool,
}
/// Measured tick series plus the run context the validator needs.
#[derive(Clone, Copy, Debug, Default)]
pub struct PacedRun<'a> {
    pub ticks: &'a [PacedTick], pub elapsed_ms: f64, pub stopped: Option<&'static str>,
    /// Requested ticks, production rebase threshold and pre-run load1.
    pub planned: usize, pub rebase_ticks: u32, pub load1_start: f64,
}
/// One real-elapsed 5 s window, same aggregation semantics as `Window5s`.
#[derive(Clone, Debug, Default)]
pub struct RealWindow { pub ticks: usize, pub late_ticks: u64, pub peak_fanout_ms: f64, pub peak_bytes_per_player_s: f64 }
/// Real pacing outcome plus its offline model difference.
#[derive(Clone, Debug, Default)]
pub struct Summary {
    pub windows: Vec<RealWindow>, pub late: u64, pub rebases: u64, pub late_ratio: f64,
    pub modeled: LateWindows, pub late_delta: i64, pub window_late_delta: Vec<i64>, pub peak_fanout_delta_max: f64,
    pub elapsed_ms: f64, pub scheduled_ms: f64, pub elapsed_offset_ms: f64,
    pub tick_ms: Vec<f64>, pub valid: bool, pub invalid_reason: Option<String>, pub stopped: Option<&'static str>,
    pub executed: usize, pub planned: usize, pub rebase_ticks: u32, pub load1_start: f64,
}
fn bps(t: &PacedTick, players: usize, hz: f64) -> f64 { t.wire as f64 / players.max(1) as f64 * hz }
/// Real-elapsed 5 s windows; as in the model, a closing tick keeps its peak in
/// the closing window while its late increment lands in the next one.
pub fn real_windows(ticks: &[PacedTick], players: usize, hz: f64) -> Vec<RealWindow> {
    let (mut out, mut cur, mut window_start) = (Vec::new(), RealWindow::default(), 0.0);
    for t in ticks {
        cur.ticks += 1;
        cur.peak_fanout_ms = cur.peak_fanout_ms.max(t.fan_ms);
        cur.peak_bytes_per_player_s = cur.peak_bytes_per_player_s.max(bps(t, players, hz));
        if t.end_ms - window_start >= 100.0 * (1000.0 / hz) { out.push(std::mem::take(&mut cur)); window_start = t.end_ms; }
        if t.late { cur.late_ticks += 1; }
    }
    if cur.ticks > 0 || cur.late_ticks > 0 { out.push(cur); }
    out
}
/// Compare real ticks with the model; flag cap-truncated, rebased, mostly-late,
/// noisy-host and model-mismatch runs.
pub fn summarize(run: &PacedRun<'_>, players: usize, hz: f64, cores: usize) -> Summary {
    let ticks = run.ticks;
    let work: Vec<f64> = ticks.iter().map(|t| t.work_ms).collect();
    let fan: Vec<f64> = ticks.iter().map(|t| t.fan_ms).collect();
    let rate: Vec<f64> = ticks.iter().map(|t| bps(t, players, hz)).collect();
    let modeled = model_late_windows(&work, &fan, &rate, 1000.0 / hz, run.rebase_ticks);
    let windows = real_windows(ticks, players, hz);
    let late = ticks.iter().filter(|t| t.late).count() as u64;
    let rebases = ticks.iter().filter(|t| t.rebased).count() as u64;
    let late_ratio = late as f64 / ticks.len().max(1) as f64;
    let late_delta = late as i64 - modeled.late_total as i64;
    let window_late_delta: Vec<i64> = windows.iter().zip(&modeled.windows)
        .map(|(r, m)| r.late_ticks as i64 - m.late_ticks as i64).collect();
    let peak_fanout_delta_max = windows.iter().zip(&modeled.windows)
        .map(|(r, m)| (r.peak_fanout_ms - m.peak_fanout_ms).abs()).fold(0.0, f64::max);
    let mut reasons = Vec::new();
    if ticks.is_empty() { reasons.push("no paced ticks recorded".to_string()); }
    if run.stopped.is_some() { reasons.push(format!("stopped at cap after {}/{} ticks", ticks.len(), run.planned)); }
    if rebases > 0 { reasons.push(format!("rebased {rebases} tick(s): host could not hold the deadline")); }
    if late_ratio > 0.5 { reasons.push(format!("late on {late}/{} ticks (>50%)", ticks.len())); }
    if run.load1_start > cores as f64 { reasons.push(format!("noisy host: load1 {:.2} > cores {cores}", run.load1_start)); }
    if run.rebase_ticks < 1 { reasons.push(format!("invalid rebase threshold, TIDE_REBASE_TICKS={}", run.rebase_ticks)); }
    if windows.len() != modeled.windows.len() { reasons.push(format!("window count real {} != model {}", windows.len(), modeled.windows.len())); }
    if late_delta != 0 { reasons.push(format!("model late {} != real {late}", modeled.late_total)); }
    let differing = window_late_delta.iter().filter(|d| **d != 0).count();
    if differing > 0 { reasons.push(format!("{differing} window(s) late differ from model")); }
    let invalid_reason = (!reasons.is_empty()).then(|| reasons.join("; "));
    Summary {
        windows, late, rebases, late_ratio, late_delta, window_late_delta, peak_fanout_delta_max,
        elapsed_ms: run.elapsed_ms, scheduled_ms: ticks.len() as f64 * (1000.0 / hz), elapsed_offset_ms: run.elapsed_ms - modeled.final_now_ms,
        modeled, tick_ms: ticks.iter().map(|t| t.tick_ms).collect(), valid: invalid_reason.is_none(), invalid_reason,
        stopped: run.stopped, executed: ticks.len(), planned: run.planned, rebase_ticks: run.rebase_ticks, load1_start: run.load1_start,
    }
}
fn join<T: ToString>(v: impl Iterator<Item = T>) -> String { v.map(|x| x.to_string()).collect::<Vec<_>>().join(",") }
/// Schema-v3 paced field tail (all fields prefixed `pace_`).
pub fn json_fields(s: &Summary) -> String {
    let st = stats_ms(&s.tick_ms);
    format!(
        ",\"pace_mode\":\"real-wall\",\"pace_ticks_executed\":{},\"pace_ticks_requested\":{},\"pace_rebase_ticks\":{},\"pace_rebase_threshold\":{},\"pace_load1_start\":{},\
\"pace_late_ticks\":{},\"pace_late_ratio\":{},\"pace_modeled_late_ticks\":{},\"pace_late_delta\":{},\"pace_window_late_delta\":[{}],\"pace_peak_fanout_ms_delta_max\":{},\
\"pace_elapsed_ms\":{},\"pace_scheduled_ms\":{},\"pace_elapsed_offset_ms\":{},\"pace_tick_ms_p50\":{},\"pace_tick_ms_p95\":{},\"pace_tick_ms_p99\":{},\"pace_tick_ms_max\":{},\
\"pace_window5s_count\":{},\"pace_window5s_late_ticks\":[{}],\"pace_window5s_peak_fanout_ms\":[{}],\"pace_window5s_peak_bytes_per_player_s\":[{}],\"pace_model_window5s_late_ticks\":[{}],\
\"pace_valid\":{},\"pace_invalid_reason\":{},\"pace_stop\":{}",
        s.executed, s.planned, s.rebases, s.rebase_ticks, fnum(s.load1_start), s.late, fnum(s.late_ratio),
        s.modeled.late_total, s.late_delta, join(s.window_late_delta.iter()), fnum(s.peak_fanout_delta_max),
        fnum(s.elapsed_ms), fnum(s.scheduled_ms), fnum(s.elapsed_offset_ms), fnum(st.0), fnum(st.1), fnum(st.2), fnum(st.3),
        s.windows.len(), join(s.windows.iter().map(|w| w.late_ticks)), join(s.windows.iter().map(|w| fnum(w.peak_fanout_ms))),
        join(s.windows.iter().map(|w| fnum(w.peak_bytes_per_player_s))), join(s.modeled.windows.iter().map(|w| w.late_ticks)),
        s.valid, s.invalid_reason.as_ref().map(|r| format!("\"{}\"", esc(r))).unwrap_or_else(|| "null".into()),
        s.stopped.map(|r| format!("\"{}\"", esc(r))).unwrap_or_else(|| "null".into()),
    )
}

/// Human paced block (kept here so `metrics.rs` keeps file-limit headroom).
pub fn human(p: &Summary) {
    let st = stats_ms(&p.tick_ms);
    let (late, peak): (Vec<String>, Vec<String>) = p.windows.iter().map(|w| (w.late_ticks.to_string(), format!("{:.2}", w.peak_fanout_ms))).unzip();
    println!("pace real tick_ms p50 {:.2} p95 {:.2} p99 {:.2} max {:.2}   elapsed {:.0} ms (scheduled {:.0}, model offset {:+.1})", st.0, st.1, st.2, st.3, p.elapsed_ms, p.scheduled_ms, p.elapsed_offset_ms);
    println!("pace late {} ({:.0}%) rebase {}   model late {}   delta {:+}   peak fanout |delta|max {:.3}", p.late, p.late_ratio * 100.0, p.rebases, p.modeled.late_total, p.late_delta, p.peak_fanout_delta_max);
    println!("pace ticks {}/{} stop={} load1_start {:.2} rebase_ticks {}   real window5s late [{}] peak fanout [{}]   valid {} {}", p.executed, p.planned, p.stopped.unwrap_or("-"), p.load1_start, p.rebase_ticks, late.join(", "), peak.join(", "), p.valid, p.invalid_reason.as_deref().unwrap_or(""));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};
    use tide_server::game::pacing::{Pace, TickPacer};

    fn run(ticks: &[PacedTick]) -> PacedRun<'_> { PacedRun { ticks, planned: ticks.len(), rebase_ticks: 2, ..PacedRun::default() } }

    fn paced_from(work: &[u64]) -> Vec<PacedTick> {
        let start = Instant::now();
        let mut now = start;
        let mut p = TickPacer::new(start, Duration::from_millis(50), 2);
        work.iter().map(|&w| {
            now += Duration::from_millis(w);
            let end = now;
            let late = match p.advance(now) { Pace::OnTime { deadline } => { now = deadline; false }, Pace::Late { .. } => true };
            PacedTick { end_ms: (end - start).as_secs_f64() * 1000.0, work_ms: w as f64, fan_ms: 1.0, wire: 100, late, ..PacedTick::default() }
        }).collect()
    }

    #[test]
    fn real_pacer_matches_model_vectors() {
        let (mut v55, mut v99) = (vec![40u64; 199], vec![40u64; 99]); v55.extend([60, 40]); v99.push(60);
        for work in [vec![55, 46], vec![40, 20, 15, 60], vec![10, 60], v99, v55] {
            let s = summarize(&run(&paced_from(&work)), 10, 20.0, 4);
            assert_eq!((s.late, s.windows.len()), (s.modeled.late_total, s.modeled.windows.len()), "{work:?}");
            assert!(s.window_late_delta.iter().all(|d| *d == 0), "window late for {work:?}");
        }
    }

    #[test]
    fn validity_covers_on_time_cap_noise_and_rebase_threshold() {
        let s = summarize(&run(&paced_from(&[10; 10])), 10, 20.0, 4);
        assert!(s.valid && s.late == 0 && s.modeled.late_total == 0, "{:?}", s.invalid_reason);
        let ticks: Vec<PacedTick> = (0..10).map(|i| PacedTick { work_ms: 60.0, late: true, rebased: i == 3, ..PacedTick::default() }).collect();
        let r = PacedRun { ticks: &ticks, planned: 120, stopped: Some("cap"), rebase_ticks: 0, load1_start: 99.0, ..PacedRun::default() };
        let s = summarize(&r, 10, 20.0, 4);
        let reason = s.invalid_reason.clone().unwrap();
        for want in ["stopped at cap after 10/120", "rebased 1", "late on", "noisy host", "TIDE_REBASE_TICKS=0"] {
            assert!(reason.contains(want), "missing {want}: {reason}");
        }
        assert!(json_fields(&s).contains("\"pace_stop\":\"cap\""));
    }

    #[test]
    fn model_mismatch_and_window_count_invalidate() {
        let late_delta: Vec<PacedTick> = (0..3).map(|i| PacedTick { end_ms: (i + 1) as f64 * 50.0, work_ms: 40.0, late: i == 2, ..PacedTick::default() }).collect();
        let s = summarize(&run(&late_delta), 10, 20.0, 4);
        assert_eq!(s.late_delta, 1);
        assert!(s.invalid_reason.unwrap().contains("model late 0 != real 1"));
        let split: Vec<PacedTick> = (0..3).map(|_| PacedTick { end_ms: 6000.0, ..PacedTick::default() }).collect();
        assert!(summarize(&run(&split), 10, 20.0, 4).invalid_reason.unwrap().contains("window count real 2 != model 1"));
    }

    #[test]
    fn schema_v3_paced_fixture_has_real_vs_model_fields() {
        use crate::metrics::{host, render, Data}; use crate::paced::PacedTick;
        let cfg = crate::cli::parse_from(&["bench_v2", "--profile", "paced"].map(String::from)); let (v, b) = (vec![1.0, 2.0, 3.0], vec![100u64, 200, 300]);
        let ticks: Vec<PacedTick> = (0..3).map(|i| PacedTick { end_ms: (i + 1) as f64 * 50.0, tick_ms: 50.0, work_ms: 40.0, fan_ms: 1.0, wire: 100, late: i == 2, rebased: false }).collect();
        let pr = PacedRun { ticks: &ticks, elapsed_ms: 150.0, planned: 3, rebase_ticks: 2, ..PacedRun::default() }; let d = Data { sim: &v, grid: &v, fan: &v, tot: &v, scan: &v, pack: &v, payload: &b, wire: &b, dgrams: &b, neigh_avg: &v, neigh_max: 3, enters: 4, leaves: 5, truncated: 0, truncated_rel: 0, full: None, paced: Some(&pr), periods: 1, period_ticks: 3, converge_window: 2, input: &v, workload: &crate::workload::Stats::default() }; let j = render(&cfg, &d, &host());
        for k in ["\"paced\":true", "\"pace_mode\":\"real-wall\"", "\"pace_late_ticks\":1", "\"pace_modeled_late_ticks\":", "\"pace_window5s_late_ticks\":[", "\"pace_valid\":", "\"pace_tick_ms_p50\":"] { assert!(j.contains(k), "missing {k}"); } assert!(j.contains("\"pace_valid\":false"), "late_delta must invalidate the fixture: {j}");
    }

    #[test]
    fn summarize_accepts_twenty_tick_rebase_and_models_it() {
        // Real 20-tick pacer fed [200, 10, ..]: 150 ms behind after tick 1
        // would rebase under the old 2-tick policy but not under 20, so the
        // schedule stays behind for 4 late ticks while catching up 40 ms/tick.
        let work = [200u64, 10, 10, 10, 10, 10, 10, 10, 10, 10];
        let start = Instant::now();
        let (mut now, mut p) = (start, TickPacer::new(start, Duration::from_millis(50), 20));
        let ticks: Vec<PacedTick> = work.iter().map(|&w| {
            now += Duration::from_millis(w);
            let end = now;
            let (late, rebased) = match p.advance(now) {
                Pace::OnTime { deadline } => { now = deadline; (false, false) },
                Pace::Late { rebased } => (true, rebased),
            };
            PacedTick { end_ms: (end - start).as_secs_f64() * 1000.0, work_ms: w as f64, fan_ms: 1.0, wire: 100, late, rebased, ..PacedTick::default() }
        }).collect();
        let r = PacedRun { ticks: &ticks, planned: ticks.len(), rebase_ticks: 20, ..PacedRun::default() };
        let s = summarize(&r, 10, 20.0, 4);
        assert!(s.valid && s.rebase_ticks == 20 && s.rebases == 0, "{:?}", s.invalid_reason);
        assert_eq!((s.late, s.modeled.late_total), (4, 4));
        // No rebase reset in the model: the schedule runs to tick 10's deadline.
        assert_eq!(s.modeled.final_next_ms, 500.0);
        // The same ticks modeled at the old 2-tick threshold mismatch reality.
        let s2 = summarize(&PacedRun { rebase_ticks: 2, ..r }, 10, 20.0, 4);
        assert_eq!(s2.modeled.late_total, 1);
        assert!(s2.invalid_reason.unwrap().contains("model late 1 != real 4"));
    }
}
