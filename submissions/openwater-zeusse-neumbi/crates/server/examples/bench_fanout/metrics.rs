//! Percentile math, RSS/rusage, wire accounting, output formatting.
//! JSON: 41-key base schema (`converge` appends `converge_tail_*`), then
//! schema v2 (E1.2 #30): `schema: 2` + phase/late-window keys. Phase keys
//! are `*_worker_ms_*` — per-tick durations summed over workers/viewers
//! (sampled 1/N, scaled; see `main.rs`), NOT wall time (scan+pack+send
//! interleave per viewer in parallel). `send_*` is a 0 placeholder in
//! `pack`/`cpu` modes; only `send-null` sends. Late/5 s windows model
//! production pacing in `game/mod.rs` (`model_late_windows`).
//! `window5s_*` arrays are JSON-only; `cpu_bench.sh` CSV carries scalars.

use tide::core::core;

use crate::cli::Args;

// ------------------------------------------------------------ percentile math

pub fn percentile(sorted: &[f64], pct: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let idx = ((pct / 100.0 * sorted.len() as f64).ceil() as usize).saturating_sub(1).min(sorted.len() - 1);
    sorted[idx]
}

pub fn stats_ms(v: &[f64]) -> (f64, f64, f64, f64) {
    if v.is_empty() {
        return (0.0, 0.0, 0.0, 0.0);
    }
    let mut s = v.to_vec();
    s.sort_by(|a, b| a.partial_cmp(b).unwrap());
    (
        percentile(&s, 50.0),
        percentile(&s, 95.0),
        percentile(&s, 99.0),
        *s.last().unwrap(),
    )
}

// ------------------------------------------------------------ late-tick / 5 s windows

/// One modeled 5 s window (closed by elapsed modeled time, or trailing
/// partial; see `model_late_windows`). Peak/mean aggregate the window's
/// ticks' `fanout_pack_ms` / bytes-per-player-per-second. A trailing
/// window created only by a closing tick's late increment has
/// `ticks == 0` and zero peak/mean.
#[derive(Debug, Clone, Default)]
pub struct Window5s {
    pub late_ticks: u64, pub ticks: usize,
    pub peak_fanout_ms: f64, pub mean_fanout_ms: f64,
    pub peak_bytes_per_player_s: f64, pub mean_bytes_per_player_s: f64,
}

#[derive(Debug, Clone, Default)]
#[allow(dead_code)] // final_* are asserted by the rebase unit test
pub struct LateWindows {
    pub late_total: u64,
    pub windows: Vec<Window5s>,
    pub final_now_ms: f64,
    pub final_next_ms: f64,
}

/// Model production pacing (`game/pacing.rs`: absolute deadline,
/// sleep-to-deadline, `late++`, rebase when `>rebase_ticks*tick_ms` behind):
/// `now+=d; t_end=now; next+=tick_ms`; aggregate tick work; close
/// window if pre-sleep `t_end - window_start >= 5s` (reset
/// `window_start=t_end` BEFORE the late step, matching production's
/// report-before-classify order: closing tick's peak stays, its late
/// lands in the next window); then `now<next ? now=next : late++`.
/// Pre-sleep `t_end` (not post-sleep `now`) matters — deferred #55:
/// `[100x40,99x40,60,40]` gives `[0,1,1]`, post-sleep would give
/// `[0,0,2]`. Trailing flush: emit the open window iff it has work
/// ticks or late increments (`[99x40,60]` → `[0,1]`; empty → none).
/// Short `fan_ms`/`bps` contribute 0 for missing ticks.
pub fn model_late_windows(durations_ms: &[f64], fan_ms: &[f64], bps: &[f64], tick_ms: f64, rebase_ticks: u32) -> LateWindows {
    let tick_ms = if tick_ms > 0.0 { tick_ms } else { 50.0 };
    let rebase_after_ms = rebase_ticks.max(1) as f64 * tick_ms;
    let window_ms = 100.0 * tick_ms; // 5 s at any tick_hz (100 ticks at 20 Hz)
    let (mut now, mut next, mut window_start) = (0.0f64, 0.0f64, 0.0f64);
    let mut late_total = 0u64;
    let mut windows: Vec<Window5s> = Vec::new();
    let (mut cur, mut fan_sum, mut bps_sum) = (Window5s::default(), 0.0f64, 0.0f64);
    for (i, &d) in durations_ms.iter().enumerate() {
        now += d;
        let t_end = now;
        next += tick_ms;
        let fan = fan_ms.get(i).copied().unwrap_or(0.0);
        let b = bps.get(i).copied().unwrap_or(0.0);
        cur.ticks += 1;
        cur.peak_fanout_ms = cur.peak_fanout_ms.max(fan);
        cur.peak_bytes_per_player_s = cur.peak_bytes_per_player_s.max(b);
        fan_sum += fan;
        bps_sum += b;
        if t_end - window_start >= window_ms {
            cur.mean_fanout_ms = if cur.ticks > 0 { fan_sum / cur.ticks as f64 } else { 0.0 };
            cur.mean_bytes_per_player_s = if cur.ticks > 0 { bps_sum / cur.ticks as f64 } else { 0.0 };
            windows.push(std::mem::take(&mut cur));
            fan_sum = 0.0;
            bps_sum = 0.0;
            window_start = t_end;
        }
        if now < next {
            now = next;
        } else {
            late_total += 1;
            cur.late_ticks += 1;
            if now - next > rebase_after_ms {
                next = now;
            }
        }
    }
    if cur.ticks > 0 || cur.late_ticks > 0 {
        cur.mean_fanout_ms = if cur.ticks > 0 { fan_sum / cur.ticks as f64 } else { 0.0 };
        cur.mean_bytes_per_player_s = if cur.ticks > 0 { bps_sum / cur.ticks as f64 } else { 0.0 };
        windows.push(cur);
    }
    LateWindows { late_total, windows, final_now_ms: now, final_next_ms: next }
}

fn median_of(v: &[f64]) -> f64 {
    if v.is_empty() {
        return 0.0;
    }
    let mut s = v.to_vec();
    s.sort_by(|a, b| a.partial_cmp(b).unwrap());
    percentile(&s, 50.0)
}

fn join_f64(v: &[f64]) -> String {
    v.iter().map(|x| fnum(*x)).collect::<Vec<_>>().join(",")
}

// ------------------------------------------------------------ RSS / rusage

pub fn rss_mib() -> f64 {
    std::fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|t| {
            t.lines()
                .find(|l| l.starts_with("VmHWM:"))
                .and_then(|l| l.split_whitespace().nth(1))
                .and_then(|v| v.parse::<f64>().ok())
        })
        .map(|kb| kb / 1024.0)
        .unwrap_or(0.0)
}

pub fn rusage() -> (f64, f64, i64, i64, i64) {
    unsafe {
        let mut ru: libc::rusage = std::mem::zeroed();
        libc::getrusage(libc::RUSAGE_SELF, &mut ru);
        let ms = |t: libc::timeval| t.tv_sec as f64 * 1000.0 + t.tv_usec as f64 / 1000.0;
        (ms(ru.ru_utime), ms(ru.ru_stime), ru.ru_minflt as i64, ru.ru_nvcsw as i64, ru.ru_nivcsw as i64)
    }
}

// ------------------------------------------------------------ formatting

pub fn fnum(x: f64) -> String {
    if x.is_finite() { format!("{x:.6}") } else { "0.000000".into() }
}

pub fn esc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

// ------------------------------------------------------------ report

pub struct Report {
    pub sim50: f64, pub sim95: f64, pub sim99: f64, pub sim_max: f64,
    pub grid50: f64, pub grid95: f64, pub grid99: f64, pub grid_max: f64,
    pub fan50: f64, pub fan95: f64, pub fan99: f64, pub fan_max: f64,
    pub tot50: f64, pub tot95: f64, pub tot99: f64, pub totmax: f64,
    pub avg_bps: f64, pub peak_bps: f64, pub avg_dps: f64, pub peak_dps: f64,
    pub avg_gbps: f64, pub peak_gbps: f64, pub avg_kpps: f64,
    pub avg_neigh: f64, pub max_neigh: u32,
    pub enters_pt: f64, pub leaves_pt: f64,
    pub rss: f64,
    pub allocs_pt: Option<u64>, pub alloc_bytes_pt: Option<u64>,
    pub ru_user: f64, pub ru_sys: f64,
    pub ru_minflt: i64, pub ru_vol: i64, pub ru_invol: i64,
    pub zeroset: u64,
    /// Settled-tail sample for `converge` only: mean over the last
    /// `tail_ticks` measured ticks. `tail_bps` is computed identically to
    /// `peak_bps` (per-tick total bytes / players * tick_hz, averaged),
    /// and `tail_fan_mean` is the plain mean of `fanout_pack_ms` over the
    /// same ticks — the steady-state denominator for the E1.1 peak/steady
    /// gate. Taken on a long converge run (after Swarmers settle, before
    /// the next hotspot period) this is a separate steady sample; on the
    /// 700-tick gate run it is the final 100 ticks.
    pub tail_ticks: usize,
    pub tail_bps: f64,
    pub tail_fan_mean: f64,
    // Schema v2 (E1.2): per-phase worker-ms percentiles and modeled
    // late-tick / 5 s-window stats. See module doc + `model_late_windows`.
    pub scan50: f64, pub scan95: f64, pub scan99: f64, pub scan_max: f64,
    pub pack50: f64, pub pack95: f64, pub pack99: f64, pub pack_max: f64,
    pub send50: f64, pub send95: f64, pub send99: f64, pub send_max: f64,
    pub phase_sample_every: u64,
    pub late_total: u64,
    pub windows: Vec<Window5s>,
    pub win_late_max: u64,
    pub win_peak_fan_max: f64,
    /// Median over windows that held work ticks (trailing zero-work
    /// windows excluded); steady-state proxies for E1.5 ratios.
    pub win_peak_fan_median: f64,
    pub win_mean_fan_median: f64,
    pub win_peak_bps_max: f64,
    pub win_mean_bps_median: f64,
}

pub fn build_report(
    args: &Args,
    sim_ms: &[f64],
    grid_ms: &[f64],
    fan_ms: &[f64],
    tot_ms: &[f64],
    scan_worker_ms: &[f64],
    pack_worker_ms: &[f64],
    send_worker_ms: &[f64],
    phase_sample_every: u64,
    tick_wire: &[u64],
    tick_dgrams: &[u64],
    tick_neigh_avg: &[f64],
    max_neigh: u32,
    enters_tot: u64,
    leaves_tot: u64,
    allocs_pt: Option<u64>,
    alloc_bytes_pt: Option<u64>,
) -> Report {
    let (sim50, sim95, sim99, sim_max) = stats_ms(sim_ms);
    let (grid50, grid95, grid99, grid_max) = stats_ms(grid_ms);
    let (fan50, fan95, fan99, fan_max) = stats_ms(fan_ms);
    let (tot50, tot95, tot99, totmax) = stats_ms(tot_ms);
    let hz = core().world.tick_hz as f64;
    let nden = args.players.max(1) as f64;
    let ticks_f = args.ticks.max(1) as f64;
    let per_tick_bytes: Vec<f64> = tick_wire.iter().map(|b| *b as f64 / nden * hz).collect();
    let per_tick_dg: Vec<f64> = tick_dgrams.iter().map(|d| *d as f64 / nden * hz).collect();
    let avg_bps = if per_tick_bytes.is_empty() { 0.0 } else { per_tick_bytes.iter().sum::<f64>() / per_tick_bytes.len() as f64 };
    let peak_bps = per_tick_bytes.iter().cloned().fold(0.0f64, f64::max);
    let avg_dps = if per_tick_dg.is_empty() { 0.0 } else { per_tick_dg.iter().sum::<f64>() / per_tick_dg.len() as f64 };
    let peak_dps = per_tick_dg.iter().cloned().fold(0.0f64, f64::max);
    let avg_neigh = if tick_neigh_avg.is_empty() { 0.0 } else { tick_neigh_avg.iter().sum::<f64>() / tick_neigh_avg.len() as f64 };
    // Settled tail (last up-to-100 measured ticks); only emitted for
    // `converge`, where the tail is the post-settle steady sample.
    let tail_ticks = per_tick_bytes.len().min(100);
    let tail_start = per_tick_bytes.len() - tail_ticks;
    let tail_bps = if tail_ticks == 0 { 0.0 } else { per_tick_bytes[tail_start..].iter().sum::<f64>() / tail_ticks as f64 };
    let fan_tail_start = fan_ms.len().saturating_sub(tail_ticks);
    let tail_fan_mean = if tail_ticks == 0 || fan_ms.len() < tail_ticks { 0.0 } else { fan_ms[fan_tail_start..].iter().sum::<f64>() / tail_ticks as f64 };
    let (scan50, scan95, scan99, scan_max) = stats_ms(scan_worker_ms);
    let (pack50, pack95, pack99, pack_max) = stats_ms(pack_worker_ms);
    let (send50, send95, send99, send_max) = stats_ms(send_worker_ms);
    let tick_ms = if hz > 0.0 { 1000.0 / hz } else { 50.0 };
    let modeled = model_late_windows(tot_ms, fan_ms, &per_tick_bytes, tick_ms, tide_server::game::rebase_ticks());
    let worked: Vec<&Window5s> = modeled.windows.iter().filter(|w| w.ticks > 0).collect();
    let win_peak_fan_median = median_of(&worked.iter().map(|w| w.peak_fanout_ms).collect::<Vec<_>>());
    let win_mean_fan_median = median_of(&worked.iter().map(|w| w.mean_fanout_ms).collect::<Vec<_>>());
    let win_mean_bps_median = median_of(&worked.iter().map(|w| w.mean_bytes_per_player_s).collect::<Vec<_>>());
    let (ru_user, ru_sys, ru_minflt, ru_vol, ru_invol) = rusage();
    Report {
        sim50, sim95, sim99, sim_max,
        grid50, grid95, grid99, grid_max,
        fan50, fan95, fan99, fan_max,
        tot50, tot95, tot99, totmax,
        avg_bps, peak_bps, avg_dps, peak_dps,
        avg_gbps: avg_bps * nden * 8.0 / 1e9,
        peak_gbps: peak_bps * nden * 8.0 / 1e9,
        avg_kpps: avg_dps * nden / 1000.0,
        avg_neigh, max_neigh,
        enters_pt: enters_tot as f64 / ticks_f,
        leaves_pt: leaves_tot as f64 / ticks_f,
        rss: rss_mib(),
        allocs_pt, alloc_bytes_pt,
        ru_user, ru_sys, ru_minflt, ru_vol, ru_invol,
        // Phase 2.3: true zero-set prev4 AOI (no per-viewer set at all).
        zeroset: 1,
        tail_ticks, tail_bps, tail_fan_mean,
        scan50, scan95, scan99, scan_max,
        pack50, pack95, pack99, pack_max,
        send50, send95, send99, send_max,
        phase_sample_every,
        late_total: modeled.late_total,
        win_late_max: modeled.windows.iter().map(|w| w.late_ticks).max().unwrap_or(0),
        win_peak_fan_max: modeled.windows.iter().map(|w| w.peak_fanout_ms).fold(0.0, f64::max),
        win_peak_fan_median, win_mean_fan_median,
        win_peak_bps_max: modeled.windows.iter().map(|w| w.peak_bytes_per_player_s).fold(0.0, f64::max),
        win_mean_bps_median,
        windows: modeled.windows,
    }
}

impl Report {
    /// 41-key base JSON schema — do not add/remove/reorder base keys.
    /// `converge` appends three `converge_tail_*` keys after them, then
    /// every run appends the schema-v2 keys (`schema: 2`, phase
    /// `*_worker_ms_*`, `late_ticks_total`, `window5s_*` scalars and
    /// JSON-only `window5s_*` arrays); consumers that read by key name
    /// (incl. `cpu_bench.sh`) are unaffected.
    pub fn print_json(&self, args: &Args) {
        let aj = self.allocs_pt.map(|v| v.to_string()).unwrap_or_else(|| "null".into());
        let bj = self.alloc_bytes_pt.map(|v| v.to_string()).unwrap_or_else(|| "null".into());
        let base = format!(
            "{{\"players\":{},\"workers\":{},\"terrain\":\"{}\",\"seed\":{},\"ticks\":{},\"warmup\":{},\"scenario\":\"{}\",\"mode\":\"{}\",\"zeroset\":{},\"sim_ms_p50\":{},\"sim_ms_p95\":{},\"sim_ms_p99\":{},\"grid_ms_p50\":{},\"grid_ms_p95\":{},\"grid_ms_p99\":{},\"fanout_pack_ms_p50\":{},\"fanout_pack_ms_p95\":{},\"fanout_pack_ms_p99\":{},\"total_tick_ms_p50\":{},\"total_tick_ms_p95\":{},\"total_tick_ms_p99\":{},\"total_tick_ms_max\":{},\"avg_bytes_per_player_s\":{},\"peak_bytes_per_player_s\":{},\"avg_dgrams_per_player_s\":{},\"peak_dgrams_per_player_s\":{},\"avg_wire_gbps\":{},\"peak_wire_gbps\":{},\"avg_wire_kpps\":{},\"avg_neighbors\":{},\"max_neighbors\":{},\"enters_per_tick\":{},\"leaves_per_tick\":{},\"rss_mib\":{},\"allocs_per_tick\":{},\"alloc_bytes_per_tick\":{},\"rusage_user_ms\":{},\"rusage_sys_ms\":{},\"rusage_minor_faults\":{},\"rusage_vol_ctx_sw\":{},\"rusage_invol_ctx_sw\":{}",
            args.players, args.workers, esc(&args.terrain), args.seed, args.ticks, args.warmup,
            esc(&args.scenario), esc(&args.mode), self.zeroset,
            fnum(self.sim50), fnum(self.sim95), fnum(self.sim99),
            fnum(self.grid50), fnum(self.grid95), fnum(self.grid99),
            fnum(self.fan50), fnum(self.fan95), fnum(self.fan99),
            fnum(self.tot50), fnum(self.tot95), fnum(self.tot99), fnum(self.totmax),
            fnum(self.avg_bps), fnum(self.peak_bps), fnum(self.avg_dps), fnum(self.peak_dps),
            fnum(self.avg_gbps), fnum(self.peak_gbps), fnum(self.avg_kpps),
            fnum(self.avg_neigh), self.max_neigh, fnum(self.enters_pt), fnum(self.leaves_pt),
            fnum(self.rss), aj, bj, fnum(self.ru_user), fnum(self.ru_sys), self.ru_minflt, self.ru_vol, self.ru_invol
        );
        let tail = if args.scenario == "converge" {
            format!(",\"converge_tail_ticks\":{},\"converge_tail_bytes_per_player_s\":{},\"converge_tail_fanout_pack_ms_mean\":{}",
                self.tail_ticks, fnum(self.tail_bps), fnum(self.tail_fan_mean))
        } else {
            String::new()
        };
        let late_arr = self.windows.iter().map(|w| w.late_ticks.to_string()).collect::<Vec<_>>().join(",");
        let v2 = format!(
            ",\"schema\":2,\"scan_worker_ms_p50\":{},\"scan_worker_ms_p95\":{},\"scan_worker_ms_p99\":{},\"scan_worker_ms_max\":{},\"pack_worker_ms_p50\":{},\"pack_worker_ms_p95\":{},\"pack_worker_ms_p99\":{},\"pack_worker_ms_max\":{},\"send_worker_ms_p50\":{},\"send_worker_ms_p95\":{},\"send_worker_ms_p99\":{},\"send_worker_ms_max\":{},\"phase_sample_every\":{},\"late_ticks_total\":{},\"window5s_count\":{},\"window5s_late_ticks_max\":{},\"window5s_peak_fanout_ms_max\":{},\"window5s_peak_fanout_ms_median\":{},\"window5s_mean_fanout_ms_median\":{},\"window5s_peak_bytes_per_player_s_max\":{},\"window5s_mean_bytes_per_player_s_median\":{},\"window5s_late_ticks\":[{}],\"window5s_peak_fanout_ms\":[{}],\"window5s_mean_fanout_ms\":[{}],\"window5s_peak_bytes_per_player_s\":[{}],\"window5s_mean_bytes_per_player_s\":[{}]",
            fnum(self.scan50), fnum(self.scan95), fnum(self.scan99), fnum(self.scan_max),
            fnum(self.pack50), fnum(self.pack95), fnum(self.pack99), fnum(self.pack_max),
            fnum(self.send50), fnum(self.send95), fnum(self.send99), fnum(self.send_max),
            self.phase_sample_every, self.late_total, self.windows.len(), self.win_late_max,
            fnum(self.win_peak_fan_max), fnum(self.win_peak_fan_median), fnum(self.win_mean_fan_median),
            fnum(self.win_peak_bps_max), fnum(self.win_mean_bps_median),
            late_arr,
            join_f64(&self.windows.iter().map(|w| w.peak_fanout_ms).collect::<Vec<_>>()),
            join_f64(&self.windows.iter().map(|w| w.mean_fanout_ms).collect::<Vec<_>>()),
            join_f64(&self.windows.iter().map(|w| w.peak_bytes_per_player_s).collect::<Vec<_>>()),
            join_f64(&self.windows.iter().map(|w| w.mean_bytes_per_player_s).collect::<Vec<_>>()),
        );
        println!("{base}{tail}{v2}}}");
    }

    pub fn print_human(&self, args: &Args) {
        println!("bench_fanout  players={} workers={} terrain={} seed={} ticks={} warmup={} scenario={} mode={} zeroset={}",
            args.players, args.workers, args.terrain, args.seed, args.ticks, args.warmup, args.scenario, args.mode, self.zeroset);
        println!("{:<22} {:>10} {:>10} {:>10} {:>10}", "metric", "p50", "p95", "p99", "max");
        println!("{:<22} {:>10.3} {:>10.3} {:>10.3} {:>10.3}", "sim_ms", self.sim50, self.sim95, self.sim99, self.sim_max);
        println!("{:<22} {:>10.3} {:>10.3} {:>10.3} {:>10.3}", "grid_ms", self.grid50, self.grid95, self.grid99, self.grid_max);
        println!("{:<22} {:>10.3} {:>10.3} {:>10.3} {:>10.3}", "fanout_pack_ms", self.fan50, self.fan95, self.fan99, self.fan_max);
        println!("{:<22} {:>10.3} {:>10.3} {:>10.3} {:>10.3}", "total_tick_ms", self.tot50, self.tot95, self.tot99, self.totmax);
        // Phase rows are worker-ms (summed over workers/viewers, sampled
        // 1-in-N and scaled): NOT wall time. send is a 0 placeholder
        // outside send-null mode.
        println!("{:<22} {:>10.3} {:>10.3} {:>10.3} {:>10.3}", "scan_worker_ms", self.scan50, self.scan95, self.scan99, self.scan_max);
        println!("{:<22} {:>10.3} {:>10.3} {:>10.3} {:>10.3}", "pack_worker_ms", self.pack50, self.pack95, self.pack99, self.pack_max);
        println!("{:<22} {:>10.3} {:>10.3} {:>10.3} {:>10.3}", "send_worker_ms", self.send50, self.send95, self.send99, self.send_max);
        println!("phase_sample_every       {} (timed viewers scaled to all viewers)", self.phase_sample_every);
        println!("late_ticks_total         {} (modeled, production deadline/rebase)", self.late_total);
        println!("window5s                 count {}  late_max {}  peak_fan_ms max {:.3} median {:.3}  mean_fan_median {:.3}  peak_Bps_max {:.1}  mean_Bps_median {:.1}",
            self.windows.len(), self.win_late_max, self.win_peak_fan_max, self.win_peak_fan_median,
            self.win_mean_fan_median, self.win_peak_bps_max, self.win_mean_bps_median);
        println!("window5s_late_ticks      [{}]", self.windows.iter().map(|w| w.late_ticks.to_string()).collect::<Vec<_>>().join(", "));
        println!("avg_bytes_per_player_s   {:.1}", self.avg_bps);
        println!("peak_bytes_per_player_s  {:.1}", self.peak_bps);
        println!("avg_dgrams_per_player_s  {:.2}", self.avg_dps);
        println!("peak_dgrams_per_player_s {:.2}", self.peak_dps);
        println!("avg_wire_gbps            {:.4}", self.avg_gbps);
        println!("peak_wire_gbps           {:.4}", self.peak_gbps);
        println!("avg_wire_kpps            {:.2}", self.avg_kpps);
        println!("avg_neighbors            {:.2} (max {})", self.avg_neigh, self.max_neigh);
        println!("enters_per_tick          {:.2}", self.enters_pt);
        println!("leaves_per_tick          {:.2}", self.leaves_pt);
        println!("rss_mib                  {:.1}", self.rss);
        match self.allocs_pt {
            Some(a) => println!("allocs_per_tick          {a} ({} bytes/tick)", self.alloc_bytes_pt.unwrap_or(0)),
            None => println!("allocs_per_tick          null (build with --features count-allocs)"),
        }
        println!("rusage user/sys ms       {:.1} / {:.1}  minor_faults {}  vol_ctx {}  invol_ctx {}",
            self.ru_user, self.ru_sys, self.ru_minflt, self.ru_vol, self.ru_invol);
        if args.scenario == "converge" {
            println!("converge_tail ({} ticks)     bytes_per_player_s {:.1}  fanout_pack_ms_mean {:.3}",
                self.tail_ticks, self.tail_bps, self.tail_fan_mean);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(durations: &[f64]) -> LateWindows {
        let fan = vec![1.0; durations.len()];
        let bps = vec![10.0; durations.len()];
        model_late_windows(durations, &fan, &bps, 50.0, 2)
    }
    fn lates(w: &LateWindows) -> Vec<u64> {
        w.windows.iter().map(|x| x.late_ticks).collect()
    }
    #[test]
    fn percentile_sanity() {
        assert_eq!(stats_ms(&[]), (0.0, 0.0, 0.0, 0.0));
        assert_eq!(stats_ms(&[5.0, 1.0, 3.0]), (3.0, 5.0, 5.0, 5.0));
        assert_eq!(percentile(&[], 95.0), 0.0);
    }
    #[test]
    fn late_55_then_46_is_two() {
        let w = run(&[55.0, 46.0]);
        assert_eq!(w.late_total, 2);
        assert_eq!(lates(&w), vec![2]);
    }

    #[test]
    fn early_sleep_advances_clock() {
        // 40/20/15 sleep to each 50 ms deadline, so only the 60 ms tick is late.
        assert_eq!(run(&[40.0, 20.0, 15.0, 60.0]).late_total, 1);
        assert_eq!(run(&[10.0, 60.0]).late_total, 1);
    }

    #[test]
    fn window_closes_before_late_classification() {
        // [99 x 40 ms, 60 ms]: tick 100 ends at pre-sleep t_end=5010 ms,
        // closing window 1 (0 late); its own late lands in window 2,
        // flushed trailing with zero work ticks.
        let mut d = vec![40.0; 99];
        d.push(60.0);
        let w = run(&d);
        assert_eq!(w.late_total, 1);
        assert_eq!(lates(&w), vec![0, 1]);
        assert_eq!(w.windows[0].ticks, 100);
        assert_eq!(w.windows[1].ticks, 0);
    }

    #[test]
    fn deferred_55_vector_pre_sleep_t_end() {
        // Issue #55: production (pre-sleep t_end) order gives [0,1,1];
        // a post-sleep check would give [0,0,2].
        let mut d = vec![40.0; 100];
        d.extend(vec![40.0; 99]);
        d.extend([60.0, 40.0]);
        let w = run(&d);
        assert_eq!(w.late_total, 2);
        assert_eq!(lates(&w), vec![0, 1, 1]);
    }

    #[test]
    fn rebase_then_sleep() {
        // 200 ms: late, >2*tick behind so next rebases to now=200;
        // the 10 ms tick then sleeps to its deadline (250).
        let w = run(&[200.0, 10.0]);
        assert_eq!(w.late_total, 1);
        assert_eq!(w.final_now_ms, 250.0);
        assert_eq!(w.final_next_ms, 250.0);
    }

    #[test]
    fn default_twenty_tick_rebase_threshold() {
        let model = |d: &[f64]| model_late_windows(d, &vec![1.0; d.len()], &vec![10.0; d.len()], 50.0, tide_server::game::DEFAULT_REBASE_TICKS);
        assert_eq!(tide_server::game::DEFAULT_REBASE_TICKS, 20);
        // 600 ms leaves 550 ms behind (<= 1000): no rebase, 11 spillover lates.
        let w = model(&[600.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0]); assert_eq!((w.late_total, w.final_next_ms), (12, 650.0));
        // 1100 ms leaves 1050 ms behind (> 1000): rebase, next tick on time.
        let w = model(&[1100.0, 1.0]); assert_eq!((w.late_total, w.final_next_ms), (1, 1150.0));
    }

    #[test]
    fn closing_tick_peak_stays_late_goes_next() {
        let mut d = vec![40.0; 99];
        d.extend([60.0, 10.0]);
        let mut fan = vec![1.0; d.len()];
        let mut bps = vec![10.0; d.len()];
        fan[99] = 77.0; // closing tick
        bps[99] = 9999.0;
        fan[100] = 2.0;
        bps[100] = 111.0;
        let w = model_late_windows(&d, &fan, &bps, 50.0, 2);
        assert_eq!(lates(&w), vec![0, 1]);
        assert_eq!(w.windows[0].peak_fanout_ms, 77.0);
        assert_eq!(w.windows[0].peak_bytes_per_player_s, 9999.0);
        assert!((w.windows[0].mean_fanout_ms - 1.76).abs() < 1e-9);
        assert_eq!(w.windows[1].peak_fanout_ms, 2.0);
        assert_eq!(w.windows[1].ticks, 1);
    }

    #[test]
    fn empty_input_no_windows() {
        let w = run(&[]);
        assert_eq!(w.late_total, 0);
        assert!(w.windows.is_empty());
        assert_eq!((w.final_now_ms, w.final_next_ms), (0.0, 0.0));
    }
}
