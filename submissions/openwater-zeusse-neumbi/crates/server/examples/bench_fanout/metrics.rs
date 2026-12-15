//! Percentile math, RSS/rusage helpers, wire accounting, and output
//! formatting (JSON with the exact 41-key schema, plus human table).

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
}

pub fn build_report(
    args: &Args,
    sim_ms: &[f64],
    grid_ms: &[f64],
    fan_ms: &[f64],
    tot_ms: &[f64],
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
    }
}

impl Report {
    /// Exact 41-key JSON schema — do not add/remove/reorder keys.
    pub fn print_json(&self, args: &Args) {
        let aj = self.allocs_pt.map(|v| v.to_string()).unwrap_or_else(|| "null".into());
        let bj = self.alloc_bytes_pt.map(|v| v.to_string()).unwrap_or_else(|| "null".into());
        println!(
            "{{\"players\":{},\"workers\":{},\"terrain\":\"{}\",\"seed\":{},\"ticks\":{},\"warmup\":{},\"scenario\":\"{}\",\"mode\":\"{}\",\"zeroset\":{},\"sim_ms_p50\":{},\"sim_ms_p95\":{},\"sim_ms_p99\":{},\"grid_ms_p50\":{},\"grid_ms_p95\":{},\"grid_ms_p99\":{},\"fanout_pack_ms_p50\":{},\"fanout_pack_ms_p95\":{},\"fanout_pack_ms_p99\":{},\"total_tick_ms_p50\":{},\"total_tick_ms_p95\":{},\"total_tick_ms_p99\":{},\"total_tick_ms_max\":{},\"avg_bytes_per_player_s\":{},\"peak_bytes_per_player_s\":{},\"avg_dgrams_per_player_s\":{},\"peak_dgrams_per_player_s\":{},\"avg_wire_gbps\":{},\"peak_wire_gbps\":{},\"avg_wire_kpps\":{},\"avg_neighbors\":{},\"max_neighbors\":{},\"enters_per_tick\":{},\"leaves_per_tick\":{},\"rss_mib\":{},\"allocs_per_tick\":{},\"alloc_bytes_per_tick\":{},\"rusage_user_ms\":{},\"rusage_sys_ms\":{},\"rusage_minor_faults\":{},\"rusage_vol_ctx_sw\":{},\"rusage_invol_ctx_sw\":{}}}",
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
    }

    pub fn print_human(&self, args: &Args) {
        println!("bench_fanout  players={} workers={} terrain={} seed={} ticks={} warmup={} scenario={} mode={} zeroset={}",
            args.players, args.workers, args.terrain, args.seed, args.ticks, args.warmup, args.scenario, args.mode, self.zeroset);
        println!("{:<22} {:>10} {:>10} {:>10} {:>10}", "metric", "p50", "p95", "p99", "max");
        println!("{:<22} {:>10.3} {:>10.3} {:>10.3} {:>10.3}", "sim_ms", self.sim50, self.sim95, self.sim99, self.sim_max);
        println!("{:<22} {:>10.3} {:>10.3} {:>10.3} {:>10.3}", "grid_ms", self.grid50, self.grid95, self.grid99, self.grid_max);
        println!("{:<22} {:>10.3} {:>10.3} {:>10.3} {:>10.3}", "fanout_pack_ms", self.fan50, self.fan95, self.fan99, self.fan_max);
        println!("{:<22} {:>10.3} {:>10.3} {:>10.3} {:>10.3}", "total_tick_ms", self.tot50, self.tot95, self.tot99, self.totmax);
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
    }
}
