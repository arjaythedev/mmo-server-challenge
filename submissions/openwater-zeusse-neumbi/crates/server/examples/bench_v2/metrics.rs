//! Schema v3 JSON + concise human output for `bench_v2` pack mode (B2).
//! Percentiles, modeled late/5 s windows and RSS/rusage are shared verbatim
//! with the historical `bench_fanout` metrics module (path include, no copy).

use crate::cli::Config;
use tide::core::core;

#[allow(dead_code, clippy::too_many_arguments)]
#[path = "../bench_fanout/metrics.rs"]
mod legacy;
mod topology;

pub use legacy::{esc, fnum, model_late_windows, rss_mib, rusage, stats_ms, LateWindows, Window5s};
pub use topology::{gate_info, git_sha, host, normalized_wall_ms, parallel_efficiency, Host};
use crate::paced::{self, PacedRun}; pub fn load1() -> f64 { host().load1 }

pub struct Data<'a> {
    pub sim: &'a [f64], pub grid: &'a [f64], pub fan: &'a [f64], pub tot: &'a [f64],
    pub scan: &'a [f64], pub pack: &'a [f64],
    pub payload: &'a [u64], pub wire: &'a [u64], pub dgrams: &'a [u64],
    pub neigh_avg: &'a [f64], pub neigh_max: u32, pub enters: u64, pub leaves: u64,
    pub truncated: u64, pub truncated_rel: u64,
    pub full: Option<&'a Full<'a>>, pub paced: Option<&'a PacedRun<'a>>,
    pub periods: usize, pub period_ticks: usize, pub converge_window: usize, pub input: &'a [f64], pub workload: &'a crate::workload::Stats,
}

/// Full-send mode fields (B4): real kernel send path plus phase split.
pub struct Full<'a> {
    pub full: &'a [f64], pub fanout: &'a [f64], pub flush: &'a [f64], pub barrier: &'a [f64], pub send_max: &'a [f64],
    pub session: &'a [f64], pub pack: &'a [f64], pub queue: &'a [f64], pub send: &'a [f64],
    pub calls: u64, pub messages: u64, pub segments: u64, pub attempted: u64, pub sent: u64,
    pub dropped: u64, pub errors: u64, pub tx_drops: u64, pub slow_kicks: u64, pub truncated: u64,
    pub neigh: u64, pub neigh_max: u32, pub viewers: u64, pub enters: u64, pub leaves: u64,
    pub ports: usize, pub sndbuf: (usize, usize), pub rcvbuf: (usize, usize), pub sink_rcvbuf: (usize, usize), pub sink_dgrams: u64, pub sink_bytes: u64,
    pub sink_missing: u64, pub delivered: f64, pub sessions: usize, pub acked: u64,
    pub reliable: Option<(u64, u64, u64)>, // depth, resends, queued bytes; None when legacy/unmeasured
    pub valid: bool, pub invalid_reason: Option<String>,
}

fn calibration(cfg: &Config) -> &'static str { if cfg.screening { "screening" } else { "none" } }

fn avg(v: &[f64]) -> f64 { if v.is_empty() { 0.0 } else { v.iter().sum::<f64>() / v.len() as f64 } }
fn peak(v: &[f64]) -> f64 { v.iter().cloned().fold(0.0f64, f64::max) }
fn median(v: Vec<f64>) -> f64 { stats_ms(&v).0 }
fn per(v: &[u64], nd: f64, hz: f64) -> Vec<f64> { v.iter().map(|b| *b as f64 / nd * hz).collect() }
fn tick_ms(hz: f64) -> f64 { if hz > 0.0 { 1000.0 / hz } else { 50.0 } }

/// `(work_worker_ms, fanout_wall_ms, normalized_wall_ms, parallel_efficiency)`
/// with one scope per mode: pack uses scan+pack over the fanout wall; full uses
/// scan+pack+send over `fanout_full` (fanout+flush), so send time is in the
/// denominator. Keeps JSON and human output on the same formula.
fn efficiency(d: &Data<'_>, threads: usize) -> (f64, f64, f64, f64) {
    let work_ms = d.scan.iter().chain(d.full.map(|f| f.pack).unwrap_or(d.pack).iter()).sum::<f64>()
        + d.full.map(|f| f.send.iter().sum::<f64>()).unwrap_or(0.0);
    let wall_ms = d.full.map(|f| f.full.iter().sum()).unwrap_or_else(|| d.fan.iter().sum());
    (work_ms, wall_ms, normalized_wall_ms(wall_ms, threads), parallel_efficiency(work_ms, wall_ms, threads))
}
fn cv(v: &[f64]) -> f64 { let m = avg(v); if m == 0.0 { 0.0 } else { (v.iter().map(|x| (x - m).powi(2)).sum::<f64>() / v.len() as f64).sqrt() / m } }
fn build_flags() -> String { option_env!("RUSTFLAGS").unwrap_or("unset").to_string() }

type Suite = (f64, f64, f64, f64);

/// Four percentile cells, or JSON nulls when a phase is not measured.
fn cells(s: Option<Suite>) -> [String; 4] {
    s.map(|s| [fnum(s.0), fnum(s.1), fnum(s.2), fnum(s.3)]).unwrap_or_else(|| std::array::from_fn(|_| "null".into()))
}

/// Phase sources shared by JSON and human output: the fanout diagnostic and
/// the pack phase (pack mode: fanout+pack wall vs packer; full mode: fanout
/// before flush vs `send_tick` pack phase).
fn phase_sources(full: Option<&Full<'_>>, d: &Data<'_>) -> (Suite, Suite) {
    match full {
        None => (stats_ms(d.fan), stats_ms(d.pack)),
        Some(f) => (stats_ms(f.fanout), stats_ms(f.pack)),
    }
}

pub fn emit(cfg: &Config, d: &Data<'_>, h: &Host) {
    let json = render(cfg, d, h);
    if let Some(p) = &cfg.out { if cfg.compare.as_deref() == Some(p.as_str()) { eprintln!("--out and --compare must differ"); std::process::exit(64); } std::fs::write(p, &json).unwrap_or_else(|e| { eprintln!("write {p}: {e}"); std::process::exit(1); }); }
    if cfg.args.json {
        println!("{json}");
    } else {
        human(cfg, d, h);
        println!("json={}", cfg.out.as_deref().unwrap_or("stdout(--json)"));
    }
    let bad = if d.truncated + d.truncated_rel > 0 { 0 } else if let Some(p) = &cfg.compare { compare_legacy(p, cfg, d) } else { 0 };
    let code = exit_code(d.truncated + d.truncated_rel, bad, d.full.is_some_and(|f| !f.valid) || d.paced.is_some_and(|p| !paced::summarize(p, cfg.args.players, core().world.tick_hz as f64, h.cores).valid));
    if code != 0 { std::process::exit(code); }
}

pub fn render(cfg: &Config, d: &Data<'_>, h: &Host) -> String {
    let a = &cfg.args;
    let trunc = d.truncated + d.truncated_rel;
    let paced_summary = d.paced.map(|p| paced::summarize(p, a.players, core().world.tick_hz as f64, h.cores)); let mut reasons = Vec::new(); // pack truncation + full-send + paced validity
    if trunc > 0 { reasons.push(format!("pack_truncated:{trunc}")); }
    if let Some(f) = d.full.filter(|f| !f.valid) {
        reasons.push(f.invalid_reason.clone().unwrap_or_else(|| "full_send_invalid".into()));
    }
    if let Some(p) = paced_summary.as_ref().filter(|p| !p.valid) { reasons.push(format!("paced_invalid:{}", p.invalid_reason.as_deref().unwrap_or("paced"))); }
    let (status, valid, reason) = if reasons.is_empty() {
        ("ok", true, "null".to_string())
    } else {
        ("invalid", false, format!("\"{}\"", esc(&reasons.join("; "))))
    };
    let tcv = cv(d.tot);
    let topo = &cfg.topo;
    let (work_worker_ms, fanout_wall_ms, norm_wall_ms, efficiency) = efficiency(d, topo.active_threads);
    let next_step = if topo.next_step.is_empty() { "null".to_string() } else { format!("\"{}\"", esc(&topo.next_step)) };
    let (nd, hz) = (a.players.max(1) as f64, core().world.tick_hz as f64);
    let (payload, wire, dgrams) = (per(d.payload, nd, hz), per(d.wire, nd, hz), per(d.dgrams, nd, hz));
    let rebase_ticks = d.paced.map(|p| p.rebase_ticks).unwrap_or_else(tide_server::game::rebase_ticks);
    let modeled = model_late_windows(d.tot, d.fan, &wire, tick_ms(hz), rebase_ticks);
    let w = &modeled.windows;
    let worked: Vec<&Window5s> = w.iter().filter(|x| x.ticks > 0).collect();
    let (sim, grid, tot, scan) = (stats_ms(d.sim), stats_ms(d.grid), stats_ms(d.tot), stats_ms(d.scan));
    let (fanout_pack, pack_worker) = phase_sources(d.full, d);
    let (full_s, flush_s, send_s) = (d.full.map(|f| stats_ms(f.full)), d.full.map(|f| stats_ms(f.flush)), d.full.map(|f| stats_ms(f.send)));
    let ([ff0, ff1, ff2, ff3], [fl0, fl1, fl2, fl3], [sd0, sd1, sd2, sd3]) = (cells(full_s), cells(flush_s), cells(send_s));
    let mode = a.mode.as_str();
    let (gate, screening_window) = gate_info(d.full.is_some(), &a.scenario, a.ticks);
    // Pack mode has no send queue: 0 is a real value there. In full-send the
    // queue exists but is not instrumented yet, so report null, not a fake 0.
    let queue_counter = if d.full.is_some() { "null" } else { "0" };
    let arr = |v: Vec<String>| v.join(",");
    let seed_list = cfg.seeds.iter().map(|s| s.to_string()).collect::<Vec<_>>().join(",");
    let period_extra = format!(",\"seed_manifest\":{},\"period_ticks\":{},\"converge_window_ticks\":{},\"period_breakdown\":[{}]", crate::seeds::manifest_json(cfg), cfg.period_ticks, cfg.converge_window, hold_rows(cfg, d, &payload, tick_ms(hz), rebase_ticks).into_iter().map(|r| r.0).collect::<Vec<_>>().join(","));
    let wl_extra = if cfg.workload == "legacy" { String::new() } else { format!(",\"ingress_actions\":{},\"ingress_accepted\":{},\"ingress_rejected\":{},\"ingress_moves\":{},\"ingress_uses\":{},\"ingress_casts\":{},\"ingress_fishing\":{},\"ingress_chats\":{},\"ingress_interacts\":{},\"ingress_layers\":{},\"ingress_input_ms_p50\":{},\"workload_fingerprint\":\"{:016x}\"", d.workload.actions, d.workload.actions.saturating_sub(d.workload.rejected), d.workload.rejected, d.workload.moves, d.workload.uses, d.workload.casts, d.workload.fishing, d.workload.chats, d.workload.interacts, d.workload.layers, fnum(stats_ms(d.input).0), d.workload.fingerprint) };
    let host = topology::host_json(h);
    let (ru, rss) = (rusage(), rss_mib());
    let (sent, messages, calls, dropped, errors, slow) = match d.full {
        None => (0, 0, 0, 0, 0, 0),
        Some(f) => (f.sent, f.messages, f.calls, f.dropped, f.errors, f.slow_kicks),
    };
    let drops = trunc + dropped;
    let extra = d.full.map(full_extra).unwrap_or_default();
    format!(
        "{{\"schema\":3,\"bench\":\"bench_v2\",\"mode\":\"{}\",\"paced\":{},\"profile\":\"{}\",\"status\":\"{}\",\"valid\":{},\"invalid_reason\":{},\"gate_scope\":\"{}\",\"screening\":{},\"screening_window\":\"{}\",\"workload_version\":\"{}\",\"workload_preset\":\"{}\",\"calibration\":\"{}\",\"host\":{},\"workers\":{},\"senders\":{},\"rx_threads\":{},\"active_threads\":{},\"total_threads\":{},\"core_budget\":\"{}\",\"oversubscribed\":{},\"topology_limited\":{},\"next_step\":{},\"players\":{},\"ticks\":{},\"warmup\":{},\"scenario\":\"{}\",\"seed\":{},\"seeds\":[{}],\"periods\":{},\"terrain\":\"{}\",\"git_sha\":\"{}\",\"build_flags\":\"{}\",\
\"sim_ms_p50\":{},\"sim_ms_p95\":{},\"sim_ms_p99\":{},\"sim_ms_max\":{},\"grid_ms_p50\":{},\"grid_ms_p95\":{},\"grid_ms_p99\":{},\"grid_ms_max\":{},\"fanout_pack_ms_p50\":{},\"fanout_pack_ms_p95\":{},\"fanout_pack_ms_p99\":{},\"fanout_pack_ms_max\":{},\"fanout_full_ms_p50\":{},\"fanout_full_ms_p95\":{},\"fanout_full_ms_p99\":{},\"fanout_full_ms_max\":{},\"timing_cv\":{},\"timing_valid\":{},\"flush_worker_ms_p50\":{},\"flush_worker_ms_p95\":{},\"flush_worker_ms_p99\":{},\"flush_worker_ms_max\":{},\"total_tick_ms_p50\":{},\"total_tick_ms_p95\":{},\"total_tick_ms_p99\":{},\"total_tick_ms_max\":{},\"scan_worker_ms_p50\":{},\"scan_worker_ms_p95\":{},\"scan_worker_ms_p99\":{},\"scan_worker_ms_max\":{},\"pack_worker_ms_p50\":{},\"pack_worker_ms_p95\":{},\"pack_worker_ms_p99\":{},\"pack_worker_ms_max\":{},\"send_worker_ms_p50\":{},\"send_worker_ms_p95\":{},\"send_worker_ms_p99\":{},\"send_worker_ms_max\":{},\"phase_sample_every\":{},\
\"avg_payload_bytes_per_player_s\":{},\"peak_payload_bytes_per_player_s\":{},\"avg_wire_bytes_per_player_s\":{},\"peak_wire_bytes_per_player_s\":{},\"avg_dgrams_per_player_s\":{},\"peak_dgrams_per_player_s\":{},\"avg_neighbors\":{},\"max_neighbors\":{},\"enters_per_tick\":{},\"leaves_per_tick\":{},\
\"segments\":{},\"payload_bytes\":{},\"wire_bytes\":{},\"bytes_sent\":{},\"messages\":{},\"send_calls\":{},\"drops\":{},\"pack_truncated\":{},\"pack_truncated_rel\":{},\"send_errors\":{},\"queue_high_water\":{},\"backpressure\":{},\"slow_kicks\":{},\"spins\":{},\
\"late_ticks_total\":{},\"window5s_count\":{},\"window5s_late_ticks_max\":{},\"window5s_peak_fanout_ms_max\":{},\"window5s_peak_fanout_ms_median\":{},\"window5s_mean_fanout_ms_median\":{},\"window5s_peak_bytes_per_player_s_max\":{},\"window5s_mean_bytes_per_player_s_median\":{},\"window5s_late_ticks\":[{}],\"window5s_peak_fanout_ms\":[{}],\"window5s_mean_fanout_ms\":[{}],\"window5s_peak_bytes_per_player_s\":[{}],\"window5s_mean_bytes_per_player_s\":[{}],\
\"work_worker_ms\":{},\"fanout_wall_ms\":{},\"normalized_wall_ms\":{},\"parallel_efficiency\":{},\"efficiency_formula\":\"sum_phase_worker_ms/(fanout_wall_ms*active_threads)\",\"rss_mib\":{},\"allocs_per_tick\":null,\"rusage_user_ms\":{},\"rusage_sys_ms\":{},\"rusage_minor_faults\":{},\"rusage_vol_ctx_sw\":{},\"rusage_invol_ctx_sw\":{}{}{}{}{}}}",
        esc(mode), paced_summary.is_some(), esc(&cfg.profile), status, valid, reason, gate, cfg.screening, esc(screening_window), esc(cfg.workload_version()), esc(cfg.workload_preset()), esc(calibration(cfg)), host, topo.workers, topo.senders, topo.rx_threads, topo.active_threads, topo.total_threads,
        esc(&topo.core_budget), topo.oversubscribed, topo.topology_limited, next_step, a.players, d.paced.map(|p| p.ticks.len()).unwrap_or(a.ticks), a.warmup, esc(&a.scenario), a.seed, seed_list, cfg.periods, esc(&a.terrain), esc(&git_sha()), esc(&build_flags()),
        fnum(sim.0), fnum(sim.1), fnum(sim.2), fnum(sim.3), fnum(grid.0), fnum(grid.1), fnum(grid.2), fnum(grid.3),
        fnum(fanout_pack.0), fnum(fanout_pack.1), fnum(fanout_pack.2), fnum(fanout_pack.3), ff0, ff1, ff2, ff3, fnum(tcv), tcv <= 0.05,
        fl0, fl1, fl2, fl3,
        fnum(tot.0), fnum(tot.1), fnum(tot.2), fnum(tot.3),
        fnum(scan.0), fnum(scan.1), fnum(scan.2), fnum(scan.3), fnum(pack_worker.0), fnum(pack_worker.1), fnum(pack_worker.2), fnum(pack_worker.3),
        sd0, sd1, sd2, sd3,
        crate::sink::SAMPLE_EVERY,
        fnum(avg(&payload)), fnum(peak(&payload)), fnum(avg(&wire)), fnum(peak(&wire)), fnum(avg(&dgrams)), fnum(peak(&dgrams)),
        fnum(avg(d.neigh_avg)), d.neigh_max, fnum(d.enters as f64 / d.paced.map(|p| p.ticks.len()).unwrap_or(a.ticks).max(1) as f64), fnum(d.leaves as f64 / d.paced.map(|p| p.ticks.len()).unwrap_or(a.ticks).max(1) as f64),
        d.dgrams.iter().sum::<u64>(), d.payload.iter().sum::<u64>(), d.wire.iter().sum::<u64>(),
        sent, messages, calls, drops, d.truncated, d.truncated_rel, errors, queue_counter, queue_counter, slow, queue_counter,
        modeled.late_total, w.len(), w.iter().map(|x| x.late_ticks).max().unwrap_or(0),
        fnum(peak(&worked.iter().map(|x| x.peak_fanout_ms).collect::<Vec<_>>())),
        fnum(median(worked.iter().map(|x| x.peak_fanout_ms).collect())),
        fnum(median(worked.iter().map(|x| x.mean_fanout_ms).collect())),
        fnum(peak(&worked.iter().map(|x| x.peak_bytes_per_player_s).collect::<Vec<_>>())),
        fnum(median(worked.iter().map(|x| x.mean_bytes_per_player_s).collect())),
        arr(w.iter().map(|x| x.late_ticks.to_string()).collect()), arr(w.iter().map(|x| fnum(x.peak_fanout_ms)).collect()),
        arr(w.iter().map(|x| fnum(x.mean_fanout_ms)).collect()), arr(w.iter().map(|x| fnum(x.peak_bytes_per_player_s)).collect()),
        arr(w.iter().map(|x| fnum(x.mean_bytes_per_player_s)).collect()),
        fnum(work_worker_ms), fnum(fanout_wall_ms), fnum(norm_wall_ms), fnum(efficiency),
        fnum(rss), fnum(ru.0), fnum(ru.1), ru.2, ru.3, ru.4, paced_summary.as_ref().map(paced::json_fields).unwrap_or_default(), period_extra, extra, wl_extra
    )
}


/// Mode-specific schema-v3 tail for full-send runs. Validity is propagated to
/// the top-level `status`/`valid`/`invalid_reason`, not duplicated here.
fn full_extra(f: &Full<'_>) -> String {
    let mut e = String::new();
    let mut push = |k: &str, v: String| e.push_str(&format!(",\"{k}\":{v}"));
    for (name, s) in [
        ("barrier_ms", stats_ms(f.barrier)), ("send_max_worker_ms", stats_ms(f.send_max)),
        ("session_worker_ms", stats_ms(f.session)),
        ("queue_worker_ms", stats_ms(f.queue)),
    ] {
        push(&format!("{name}_p50"), fnum(s.0));
        push(&format!("{name}_p95"), fnum(s.1));
        push(&format!("{name}_p99"), fnum(s.2));
        push(&format!("{name}_max"), fnum(s.3));
    }
    push("avg_neighbors_full", fnum(if f.viewers == 0 { 0.0 } else { f.neigh as f64 / f.viewers as f64 }));
    push("max_neighbors_full", f.neigh_max.to_string());
    push("enters_full", f.enters.to_string());
    push("leaves_full", f.leaves.to_string());
    push("bytes_attempted", f.attempted.to_string());
    push("segments_sent", f.segments.to_string());
    push("tx_drops", f.tx_drops.to_string());
    push("pack_truncated_full", f.truncated.to_string());
    push("ports", f.ports.to_string());
    for (k, v) in [("sock_sndbuf", f.sndbuf), ("sock_rcvbuf", f.rcvbuf), ("sink_rcvbuf", f.sink_rcvbuf)] {
        push(&format!("{k}_min"), v.0.to_string());
        push(&format!("{k}_max"), v.1.to_string());
    }
    push("sink_recv_dgrams", f.sink_dgrams.to_string());
    push("sink_recv_bytes", f.sink_bytes.to_string());
    push("sink_missing_est", f.sink_missing.to_string()); push("sink_surplus_est", f.sink_dgrams.saturating_sub(f.segments).to_string()); push("sink_delivered_ratio", fnum(f.delivered));
    push("sessions", f.sessions.to_string());
    push("reliable_acked", f.acked.to_string());
    if let Some((depth, resends, queued)) = f.reliable {
        push("reliable_depth_max", depth.to_string());
        push("reliable_resends", resends.to_string());
        push("reliable_queued_bytes_max", queued.to_string());
    }
    e
}

fn slice(v: &[f64], a: usize, b: usize) -> &[f64] { if b <= a || v.len() < b { &[] } else { &v[a..b] } }
fn cell(v: &[f64], f: fn(&[f64]) -> f64) -> String { if v.is_empty() { "null".into() } else { fnum(f(v)) } }
fn late_flags(durations: &[f64], tick_ms: f64, rebase_ticks: u32) -> Vec<bool> { let (mut now, mut next) = (0.0, 0.0);
    durations.iter().map(|&d| { now += d; next += tick_ms; if now < next { now = next; false } else { if now - next > rebase_ticks.max(1) as f64 * tick_ms { next = now; } true } }).collect()
}
fn period_rows(d: &Data<'_>, bps: &[f64], tick_ms: f64, rebase_ticks: u32) -> Vec<(String, String)> {
    let (pt, cw, n) = (d.period_ticks.max(1), d.converge_window.min(d.period_ticks.max(1)), d.fan.len());
    let mut per_period = vec![0u64; d.periods.max(1)];
    // A late tick belongs to the period that incurred it, including boundary/final ticks.
    for (i, is_late) in late_flags(d.tot, tick_ms, rebase_ticks).into_iter().enumerate() { if is_late { let p = (i / pt).min(per_period.len() - 1); per_period[p] += 1; } }
    (0..d.periods).take_while(|p| p * pt < n).map(|p| {
        let (s, e, late_p, ss) = (p * pt, ((p + 1) * pt).min(n), per_period[p], (p * pt + cw).min(((p + 1) * pt).min(n)));
        (format!("{{\"index\":{p},\"start_tick\":{s},\"end_tick\":{e},\"jump_tick\":{s},\"converge_window\":[{s},{ss}],\"steady_window\":[{ss},{e}],\"ticks\":{},\"fanout_ms_mean\":{},\"fanout_ms_peak\":{},\"steady_fanout_ms_mean\":{},\"steady_fanout_ms_peak\":{},\"total_ms_mean\":{},\"steady_total_ms_mean\":{},\"payload_bytes_per_player_s_mean\":{},\"steady_payload_bytes_per_player_s_mean\":{},\"late_ticks\":{late_p},\"sim_ms_mean\":{},\"grid_ms_mean\":{},\"scan_worker_ms_mean\":{},\"pack_worker_ms_mean\":{}}}",
            e - s, cell(slice(d.fan, s, e), avg), cell(slice(d.fan, s, e), peak), cell(slice(d.fan, ss, e), avg), cell(slice(d.fan, ss, e), peak), cell(slice(d.tot, s, e), avg), cell(slice(d.tot, ss, e), avg), cell(slice(bps, s, e), avg), cell(slice(bps, ss, e), avg), cell(slice(d.sim, s, e), avg), cell(slice(d.grid, s, e), avg), cell(slice(d.scan, s, e), avg), cell(slice(d.pack, s, e), avg)),
         format!("period {p} ticks [{s},{e}) steady [{ss},{e}) fanout mean {:.2} peak {:.2} payload mean {:.0} B/p/s late {late_p}", avg(slice(d.fan, s, e)), peak(slice(d.fan, s, e)), avg(slice(bps, s, e))))
    }).collect()
}
fn hold_rows(cfg: &Config, d: &Data<'_>, bps: &[f64], tick_ms: f64, rebase_ticks: u32) -> Vec<(String, String)> { if cfg.args.scenario == "hold" { period_rows(d, bps, tick_ms, rebase_ticks) } else { Vec::new() } }

fn human(cfg: &Config, d: &Data<'_>, h: &Host) {
    let a = &cfg.args;
    let topo = &cfg.topo;
    println!("bench_v2 {} profile={} scenario={} players={} ticks={} warmup={} workers={} senders={} active={} cores={} budget={} seed={} seeds={:?} periods={}",
        a.mode, cfg.profile, a.scenario, a.players, d.paced.map(|p| p.ticks.len()).unwrap_or(a.ticks), a.warmup, topo.workers, topo.senders,
        topo.active_threads, topo.cores, topo.core_budget, a.seed, cfg.seeds, cfg.periods);
    topology::print_host(h);
    println!("{:<22} {:>10} {:>10} {:>10} {:>10}", "metric", "p50", "p95", "p99", "max");
    let (fanout_pack, pack_worker) = phase_sources(d.full, d);
    let mut rows = vec![
        ("sim_ms", stats_ms(d.sim)), ("grid_ms", stats_ms(d.grid)), ("fanout_pack_ms", fanout_pack),
        ("total_tick_ms", stats_ms(d.tot)), ("scan_worker_ms", stats_ms(d.scan)), ("pack_worker_ms", pack_worker),
    ];
    if let Some(f) = d.full {
        rows.push(("fanout_full_ms", stats_ms(f.full)));
        rows.push(("flush_worker_ms", stats_ms(f.flush)));
        rows.push(("send_worker_ms", stats_ms(f.send)));
        rows.push(("barrier_ms", stats_ms(f.barrier))); rows.push(("send_max_worker_ms", stats_ms(f.send_max)));
    }
    for (name, s) in rows {
        println!("{:<22} {:>10.3} {:>10.3} {:>10.3} {:>10.3}", name, s.0, s.1, s.2, s.3);
    }
    let (nd, hz) = (a.players.max(1) as f64, core().world.tick_hz as f64);
    let (payload, wire, dgrams) = (per(d.payload, nd, hz), per(d.wire, nd, hz), per(d.dgrams, nd, hz));
    for (_, line) in hold_rows(cfg, d, &payload, tick_ms(hz), d.paced.map(|p| p.rebase_ticks).unwrap_or_else(tide_server::game::rebase_ticks)) { println!("{line}"); }
    println!("payload B/player/s avg {:.1} peak {:.1}   wire avg {:.1} peak {:.1}", avg(&payload), peak(&payload), avg(&wire), peak(&wire));
    println!("dgrams/player/s avg {:.2} peak {:.2}   neighbors avg {:.2} max {}   enters/tick {:.2} leaves/tick {:.2}",
        avg(&dgrams), peak(&dgrams), avg(d.neigh_avg), d.neigh_max,
        d.enters as f64 / d.paced.map(|p| p.ticks.len()).unwrap_or(a.ticks).max(1) as f64, d.leaves as f64 / d.paced.map(|p| p.ticks.len()).unwrap_or(a.ticks).max(1) as f64);
    println!("segments {}   segments_sent {}   (late/window stats in JSON)",
        d.dgrams.iter().sum::<u64>(), d.full.map(|f| f.segments.to_string()).unwrap_or_else(|| "n/a".into()));
    if let Some(f) = d.full {
        println!("send_calls {} messages {} segments_sent {} attempted/sent B {}/{} drops {} errors {} slow_kicks {}",
            f.calls, f.messages, f.segments, f.attempted, f.sent, f.dropped, f.errors, f.slow_kicks);
        let rel = f.reliable.map_or_else(|| "n/a".to_string(), |(d, r, q)| format!("depth {d} resends {r} queued_bytes {q}"));
        println!("loopback ports {} sndbuf {:?} rcvbuf {:?} sink_rcvbuf {:?} sink recv dgrams {} B {} missing_est {} surplus_est {} delivered {:.5}\nsessions {} reliable_acked {} reliable {} valid {} {}",
            f.ports, f.sndbuf, f.rcvbuf, f.sink_rcvbuf, f.sink_dgrams, f.sink_bytes, f.sink_missing,
            f.sink_dgrams.saturating_sub(f.segments), f.delivered, f.sessions, f.acked, rel, f.valid, f.invalid_reason.as_deref().unwrap_or(""));
    }
    if let Some(p) = d.paced.map(|p| paced::summarize(p, a.players, hz, h.cores)) { paced::human(&p); }
    let (work_worker_ms, fanout_wall_ms, norm_wall_ms, efficiency) = efficiency(d, topo.active_threads);
    println!("work_worker_ms {:.3} fanout_wall_ms {:.3} normalized_wall_ms {:.3} parallel_efficiency {:.3} (active threads {})",
        work_worker_ms, fanout_wall_ms, norm_wall_ms, efficiency, topo.active_threads);
    let ru = rusage(); println!("rss_mib {:.1}   rusage user/sys ms {:.1}/{:.1}", rss_mib(), ru.0, ru.1);
    let (gate, screening_window) = gate_info(d.full.is_some(), &a.scenario, a.ticks);
    let full_label = if d.full.is_some() { "measured" } else { "unmeasured" };
    println!("mode={} gate_scope={} topology_limited={} oversubscribed={} core_budget={} screening={} screening_window={} calibration={} fanout_full={} drops={} pack_truncated_rel={} timing_cv={:.1}% timing_valid={} send_errors={}",
        a.mode, gate, topo.topology_limited, topo.oversubscribed, topo.core_budget, cfg.screening, screening_window, calibration(cfg), full_label, d.truncated + d.truncated_rel + d.full.map(|f| f.dropped).unwrap_or(0), d.truncated_rel, cv(d.tot) * 100.0, cv(d.tot) <= 0.05, d.full.map(|f| f.errors).unwrap_or(0));
    if !topo.next_step.is_empty() { println!("next: {}", topo.next_step); }
}

/// Read one numeric field from a legacy `bench_fanout` JSON line.
fn legacy_num(s: &str, k: &str) -> Option<f64> { let t = s.split_once(&format!("\"{k}\":"))?.1; t[..t.find([',', '}']).unwrap_or(t.len())].trim().parse().ok() }

/// Compare this run's content fields against a legacy `bench_fanout` JSON (schema v1/v2):
/// exact for wire/dgrams/neighbors/enters/leaves, derived payload within 1e-5.
fn exit_code(trunc: u64, bad: usize, full_invalid: bool) -> i32 { if trunc > 0 || full_invalid { 2 } else if bad > 0 { 1 } else { 0 } }
pub fn compare_legacy(path: &str, cfg: &Config, d: &Data<'_>) -> usize {
    let s = std::fs::read_to_string(path).unwrap_or_else(|e| { eprintln!("compare {path}: {e}"); std::process::exit(1) });
    let (n, hz) = (cfg.args.players.max(1) as f64, core().world.tick_hz as f64);
    let (wire, dg, pay) = (per(d.wire, n, hz), per(d.dgrams, n, hz), per(d.payload, n, hz));
    let rows = [("avg_bytes_per_player_s", avg(&wire)), ("peak_bytes_per_player_s", peak(&wire)), ("avg_dgrams_per_player_s", avg(&dg)), ("peak_dgrams_per_player_s", peak(&dg)), ("avg_neighbors", avg(d.neigh_avg)), ("max_neighbors", d.neigh_max as f64), ("enters_per_tick", d.enters as f64 / cfg.args.ticks.max(1) as f64), ("leaves_per_tick", d.leaves as f64 / cfg.args.ticks.max(1) as f64)];
    let mut bad = 0usize;
    for (k, v) in rows { let msg = match legacy_num(&s, k) { Some(l) if (l - v).abs() <= 1e-5 => format!("PASS {l:.6}"), Some(l) => format!("DIFF legacy {l:.6} vs v2 {v:.6}"), None => "MISSING legacy".into() }; eprintln!("compare {k}: {msg}"); bad += usize::from(!msg.starts_with("PASS")); }
    if let (Some(lw), Some(ld)) = (legacy_num(&s, "avg_bytes_per_player_s"), legacy_num(&s, "avg_dgrams_per_player_s")) {
        let (lp, vp) = (lw - 28.0 * ld, avg(&pay)); eprintln!("compare payload(derived): {} legacy {lp:.6} vs v2 {vp:.6}", if (lp - vp).abs() <= 1e-5 { "PASS" } else { "DIFF" }); bad += usize::from((lp - vp).abs() > 1e-5);
    }
    bad
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(extra: &[&str]) -> Config {
        let raw: Vec<String> = ["bench_v2", "--profile", "smoke", "--ticks", "2", "--players", "10"]
            .iter().chain(extra).map(|s| s.to_string()).collect();
        crate::cli::parse_from(&raw)
    }

    fn full_cfg() -> Config {
        let mut c = cfg(&["--workers", "2"]);
        c.args.mode = "inline-send".into();
        c
    }

    fn test_host(cores: usize) -> Host {
        Host { cpu: "test".into(), cores, logical: cores, physical: cores, smt: false, governor: String::new(), freq_mhz: 0.0, freq_max_mhz: 0.0, load1: 0.0, temp_c: None, kernel: String::new(), arch: "test".into() }
    }

    fn json(cfg: &Config, d: &Data<'_>, h: &Host) -> serde_json::Value {
        serde_json::from_str(&render(cfg, d, h)).unwrap_or_else(|e| panic!("schema v3 output is not valid JSON: {e}"))
    }

    fn num(j: &serde_json::Value, key: &str) -> f64 {
        j.get(key).and_then(|v| v.as_f64()).unwrap_or_else(|| panic!("missing numeric {key} in {j}"))
    }

    fn pack_json(cfg: &Config, h: &Host) -> serde_json::Value {
        let (sim, grid, tot, scan) = (vec![1.0], vec![2.0], vec![3.0], vec![4.0]);
        let (fan, pack, neigh) = (vec![10.0, 20.0, 30.0], vec![1.0, 2.0, 3.0], vec![1.0, 2.0, 3.0]);
        let b = vec![100u64, 200, 300];
        let d = Data {
            sim: &sim, grid: &grid, fan: &fan, tot: &tot, scan: &scan, pack: &pack,
            payload: &b, wire: &b, dgrams: &b, neigh_avg: &neigh, neigh_max: 3, enters: 4, leaves: 5,
            truncated: 0, truncated_rel: 0, full: None, paced: None, periods: 1, period_ticks: 2, converge_window: 2, input: &sim, workload: &crate::workload::Stats::default(),
        };
        json(cfg, &d, h)
    }

    /// Distinct single-sample series per phase so a swapped field changes a
    /// different asserted value instead of hiding behind one shared vector.
    fn full_json(cfg: &Config, h: &Host, valid: bool, reason: Option<&str>) -> serde_json::Value {
        let (full, fanout, flush, barrier) = (vec![100.0], vec![200.0], vec![300.0], vec![400.0]);
        let (session, pack, queue, send, send_max) = (vec![500.0], vec![600.0], vec![700.0], vec![800.0], vec![900.0]);
        // Distinct top-level series too, so Data/Full field swaps are visible.
        let (sim, grid, tot, scan) = (vec![10.0], vec![20.0], vec![30.0], vec![40.0]);
        let (fan, pack_data, neigh) = (vec![50.0], vec![60.0], vec![70.0]);
        let b = vec![100u64, 200, 300];
        let f = Full {
            full: &full, fanout: &fanout, flush: &flush, barrier: &barrier, send_max: &send_max,
            session: &session, pack: &pack, queue: &queue, send: &send,
            calls: 3, messages: 4, segments: 5, attempted: 6, sent: 7, dropped: 0, errors: 0,
            tx_drops: 0, slow_kicks: 0, truncated: 0, neigh: 8, neigh_max: 2, viewers: 2,
            enters: 1, leaves: 1, ports: 16, sndbuf: (1, 2), rcvbuf: (3, 4), sink_rcvbuf: (5, 6),
            sink_dgrams: 7, sink_bytes: 8, sink_missing: 0, delivered: 0.5, sessions: 9, acked: 10,
            reliable: Some((2, 1, 3)), valid, invalid_reason: reason.map(str::to_string),
        };
        let d = Data {
            sim: &sim, grid: &grid, fan: &fan, tot: &tot, scan: &scan, pack: &pack_data,
            payload: &b, wire: &b, dgrams: &b, neigh_avg: &neigh, neigh_max: 3, enters: 4, leaves: 5,
            truncated: 0, truncated_rel: 0, full: Some(&f), paced: None, periods: 1, period_ticks: 2, converge_window: 2, input: &sim, workload: &crate::workload::Stats::default(),
        };
        json(cfg, &d, h)
    }

    #[test]
    fn schema_v3_fixture_has_required_keys() {
        let raw = ["bench_v2", "--profile", "smoke", "--ticks", "2", "--players", "10"].map(String::from);
        let cfg = crate::cli::parse_from(&raw);
        let (v, b) = (vec![1.0, 2.0, 3.0], vec![100u64, 200, 300]);
        let inp = vec![10.0, 20.0, 30.0];
        let stats = crate::workload::Stats { actions: 9, moves: 1, uses: 2, casts: 3, fishing: 4, chats: 5, interacts: 6, layers: 7, rejected: 2, cast_ok: 2, acked: 1, resends: 2, depth_max: 3, queued_max: 4, fingerprint: 0xabc };
        let d = Data { sim: &v, grid: &v, fan: &v, tot: &v, scan: &v, pack: &v, payload: &b, wire: &b, dgrams: &b, neigh_avg: &v, neigh_max: 3, enters: 4, leaves: 5, truncated: 0, truncated_rel: 0, full: None, paced: None, periods: 1, period_ticks: 2, converge_window: 2, input: &inp, workload: &stats };
        let j = render(&cfg, &d, &host());
        for k in [
            "\"schema\":3", "\"bench\":\"bench_v2\"", "\"mode\":\"pack\"", "\"gate_scope\":\"pack-local\"",
            "\"host\":{", "\"physical\":", "\"smt\":", "\"arch\":\"", "\"freq_max_mhz\":",
            "\"senders\":0", "\"rx_threads\":0", "\"active_threads\":", "\"total_threads\":",
            "\"core_budget\":\"all\"", "\"oversubscribed\":false", "\"topology_limited\":",
            "\"next_step\":null", "\"work_worker_ms\":", "\"fanout_wall_ms\":", "\"normalized_wall_ms\":",
            "\"parallel_efficiency\":", "\"efficiency_formula\":",
            "\"payload_bytes\"", "\"window5s_late_ticks\":[", "\"rusage_user_ms\"",
            "\"fanout_full_ms_p50\":null", "\"flush_worker_ms_p50\":null", "\"send_worker_ms_p50\":null",
            "\"timing_cv\":", "\"timing_valid\":false",
            "\"seeds\":[42]", "\"periods\":1", "\"seed_manifest\":{", "\"period_breakdown\":[",
        ] {
            assert!(j.contains(k), "missing {k}");
        }
        let v: serde_json::Value = serde_json::from_str(&j).expect("schema fixture is valid JSON"); assert_eq!((v["schema"].as_u64(), v["mode"].as_str(), v["calibration"].as_str()), (Some(3), Some("pack"), Some("screening"))); assert!(v["period_breakdown"].as_array().unwrap().is_empty(), "no period rows outside hold"); assert!(hold_rows(&cfg, &d, &[], 50.0, tide_server::game::DEFAULT_REBASE_TICKS).is_empty(), "human loop uses the same hold gate"); assert_eq!(v["avg_neighbors"].as_f64(), Some(2.0));
        assert_eq!(legacy_num("{\"a\":1.5}", "a"), Some(1.5));
        assert!(j.contains("\"sim_ms_p50\":2.000000") && j.contains("\"ingress_input_ms_p50\":20.000000"), "input time is reported separately from sim_ms");
        assert!(j.contains("\"workload_version\":\"b8-realistic-v1\"") && j.contains("\"workload_preset\":\"synthetic-v2-default\"") && j.contains("\"ingress_actions\":9") && j.contains("\"ingress_layers\":7") && j.contains("\"workload_fingerprint\":\"0000000000000abc\""), "workload metadata and counters: {j}");
    }
    #[test]
    fn truncation_marks_run_invalid() {
        let raw = ["bench_v2", "--profile", "smoke", "--ticks", "2", "--players", "10"].map(String::from);
        let cfg = crate::cli::parse_from(&raw);
        let (v, b) = (vec![1.0, 2.0], vec![10u64, 20]);
        let d = Data { sim: &v, grid: &v, fan: &v, tot: &v, scan: &v, pack: &v, payload: &b, wire: &b, dgrams: &b, neigh_avg: &v, neigh_max: 1, enters: 1, leaves: 1, truncated: 2, truncated_rel: 3, full: None, paced: None, periods: 1, period_ticks: 2, converge_window: 2, input: &v, workload: &crate::workload::Stats::default() };
        let j = render(&cfg, &d, &host());
        assert!(j.contains("\"status\":\"invalid\"") && j.contains("\"valid\":false") && j.contains("\"pack_truncated\":2") && j.contains("\"pack_truncated_rel\":3") && j.contains("\"drops\":5")); assert_eq!((exit_code(0, 0, false), exit_code(0, 1, false), exit_code(1, 0, false), exit_code(0, 0, true)), (0, 1, 2, 2));
    }
    #[test]
    fn pack_fixture_keeps_fanout_pack_and_pack_worker_distinct() {
        let j = pack_json(&cfg(&["--workers", "2"]), &test_host(8));
        assert_eq!((j["schema"].as_u64(), j["bench"].as_str(), j["mode"].as_str(), j["gate_scope"].as_str(), j["status"].as_str(), j["valid"].as_bool(), j["invalid_reason"].clone(), j["topology_limited"].as_bool()), (Some(3), Some("bench_v2"), Some("pack"), Some("pack-local"), Some("ok"), Some(true), serde_json::Value::Null, Some(false)));
        // Base semantics: fanout_pack_ms is the fanout wall, pack_worker_ms the pack phase.
        assert_eq!((num(&j, "fanout_pack_ms_p50"), j["fanout_full_ms_p50"].clone(), j["flush_worker_ms_p50"].clone(), j["send_worker_ms_p50"].clone(), num(&j, "pack_worker_ms_p50")), (20.0, serde_json::Value::Null, serde_json::Value::Null, serde_json::Value::Null, 2.0));
        assert_eq!((num(&j, "work_worker_ms"), num(&j, "fanout_wall_ms"), num(&j, "normalized_wall_ms"), num(&j, "parallel_efficiency")), (10.0, 60.0, 120.0, 0.083333));
        for k in ["send_calls", "messages", "bytes_sent", "send_errors", "slow_kicks"] { assert_eq!(num(&j, k), 0.0, "{k} must be zero in pack mode"); }
        assert!(j.get("segments_sent").is_none(), "segments_sent is full-send only"); assert_eq!(num(&j, "segments"), 600.0); assert_eq!(num(&j, "avg_neighbors"), 2.0);
        // Pack mode has no send queue, so 0 stays the literal (unchanged) value.
        assert_eq!((num(&j, "queue_high_water"), num(&j, "backpressure"), num(&j, "spins")), (0.0, 0.0, 0.0));
    }

    #[test]
    fn full_fixture_maps_each_phase_field_to_its_own_series() {
        let j = full_json(&full_cfg(), &test_host(8), true, None);
        assert_eq!(j["mode"], "inline-send");
        assert_eq!(j["gate_scope"], "full-send-local");
        assert_eq!(j["status"], "ok");
        assert_eq!(j["valid"].as_bool(), Some(true));
        assert_eq!(j["invalid_reason"], serde_json::Value::Null);
        for (name, want) in [("sim_ms", 10.0), ("grid_ms", 20.0), ("total_tick_ms", 30.0), ("scan_worker_ms", 40.0)] {
            assert_eq!(num(&j, &format!("{name}_p50")), want, "{name}_p50");
        }
        assert_eq!(num(&j, "avg_neighbors"), 70.0);
        assert_eq!((j["queue_high_water"].clone(), j["backpressure"].clone(), j["spins"].clone()), (serde_json::Value::Null, serde_json::Value::Null, serde_json::Value::Null));
        for (name, want) in [
            ("fanout_pack_ms", 200.0), ("pack_worker_ms", 600.0), ("fanout_full_ms", 100.0),
            ("flush_worker_ms", 300.0), ("send_worker_ms", 800.0), ("barrier_ms", 400.0), ("send_max_worker_ms", 900.0),
            ("session_worker_ms", 500.0), ("queue_worker_ms", 700.0),
        ] {
            for q in ["p50", "p95", "p99", "max"] {
                assert_eq!(num(&j, &format!("{name}_{q}")), want, "{name}_{q}");
            }
        }
        assert_eq!(num(&j, "send_calls"), 3.0);
        assert_eq!(num(&j, "messages"), 4.0);
        assert_eq!((num(&j, "work_worker_ms"), num(&j, "fanout_wall_ms"), num(&j, "normalized_wall_ms"), num(&j, "parallel_efficiency")), (1440.0, 100.0, 200.0, 7.2));
        assert_eq!(num(&j, "segments_sent"), 5.0);
        // Datagram accounting stays separate from sent segments.
        assert_eq!(num(&j, "segments"), 600.0);
        assert_eq!((num(&j, "bytes_sent"), num(&j, "bytes_attempted")), (7.0, 6.0));
        assert_eq!((num(&j, "pack_truncated"), num(&j, "pack_truncated_full")), (0.0, 0.0));
        assert_eq!(num(&j, "sock_sndbuf_min"), 1.0); assert_eq!(num(&j, "sock_sndbuf_max"), 2.0);
        assert_eq!(num(&j, "sock_rcvbuf_min"), 3.0); assert_eq!(num(&j, "sock_rcvbuf_max"), 4.0);
        assert_eq!(num(&j, "sink_rcvbuf_min"), 5.0); assert_eq!(num(&j, "sink_rcvbuf_max"), 6.0);
        assert_eq!(num(&j, "sink_recv_dgrams"), 7.0); assert_eq!(num(&j, "sink_recv_bytes"), 8.0);
        assert_eq!((num(&j, "sessions"), num(&j, "reliable_acked")), (9.0, 10.0));
        assert!(j.get("full_valid").is_none(), "validity lives at the top level"); assert!(j.get("full_invalid_reason").is_none(), "reason lives at the top level");
    }

    #[test]
    fn full_invalid_reason_reaches_top_level_status() {
        let reason = "sender dropped 2 segments; tx_drops 1 \"quoted\" \\ path";
        let j = full_json(&full_cfg(), &test_host(8), false, Some(reason));
        assert_eq!(j["status"], "invalid");
        assert_eq!(j["valid"].as_bool(), Some(false));
        assert_eq!(j["invalid_reason"], reason);
    }

    #[test]
    fn matched_budget_and_workers_are_reported() {
        let c = cfg(&["--core-budget", "matched"]);
        let j = pack_json(&c, &test_host(8));
        assert_eq!(j["core_budget"], "matched");
        assert_eq!(j["workers"].as_u64(), Some(c.topo.workers as u64));
        assert_eq!(c.topo.active_threads, c.topo.workers);
    }

    #[test]
    fn receiver_window_rejects_surplus_and_loss() { assert!(crate::receiver_ok(100, 100, crate::SINK_LOSS_MAX) && crate::receiver_ok(10_000, 9_999, crate::SINK_LOSS_MAX) && !crate::receiver_ok(100, 98, crate::SINK_LOSS_MAX) && !crate::receiver_ok(100, 101, crate::SINK_LOSS_MAX)); }

    #[test]
    fn mode_comes_from_args_not_full_presence() {
        let mut c = full_cfg();
        c.args.mode = "pack".into(); // deliberately inconsistent with the full data
        assert_eq!(full_json(&c, &test_host(8), true, None)["mode"], "pack");
        assert_eq!(pack_json(&cfg(&[]), &test_host(8))["mode"], "pack");
    } #[test]
    fn multi_period_breakdown_has_boundaries_and_steady_windows() {
        for pt in [100usize, 1200, 2400] { // 1200 = production period, 2400 = longer
            let cfg = crate::cli::parse_from(&["bench_v2", "--scenario", "hold", "--periods", "2", "--period-ticks", &pt.to_string(), "--converge-window", "10", "--allow-long"].map(String::from));
            let (v, b) = ((0..2 * pt).map(|i| i as f64).collect::<Vec<_>>(), (0..2 * pt).map(|i| 100 + i as u64).collect::<Vec<_>>());
            let tot = (0..2 * pt).map(|i| if i == pt - 1 || i == 2 * pt - 1 { 600.0 } else { 1.0 }).collect::<Vec<_>>(); // boundary/final ticks are late
            let d = Data { sim: &v, grid: &v, fan: &v, tot: &tot, scan: &v, pack: &v, payload: &b, wire: &b, dgrams: &b, neigh_avg: &v, neigh_max: 3, enters: 4, leaves: 5, truncated: 0, truncated_rel: 0, full: None, paced: None, periods: 2, period_ticks: pt, converge_window: 10, input: &v, workload: &crate::workload::Stats::default() };
            let bps = b.iter().map(|x| *x as f64).collect::<Vec<_>>(); let rows = period_rows(&d, &bps, 50.0, tide_server::game::DEFAULT_REBASE_TICKS); let row = |i: usize| serde_json::from_str::<serde_json::Value>(&rows[i].0).unwrap();
            assert_eq!((rows.len(), row(0)["index"].as_u64(), row(0)["steady_window"][0].as_u64(), row(1)["start_tick"].as_u64(), row(1)["jump_tick"].as_u64(), row(1)["steady_window"][0].as_u64(), row(1)["steady_window"][1].as_u64()), (2, Some(0), Some(10), Some(pt as u64), Some(pt as u64), Some(10 + pt as u64), Some(2 * pt as u64)));
            assert_eq!((row(0)["fanout_ms_mean"].as_f64(), row(0)["steady_fanout_ms_mean"].as_f64(), row(1)["fanout_ms_mean"].as_f64(), row(0)["late_ticks"].as_u64(), row(1)["late_ticks"].as_u64()), (Some((pt as f64 - 1.0) / 2.0), Some((10.0 + pt as f64 - 1.0) / 2.0), Some((3.0 * pt as f64 - 1.0) / 2.0), Some(1), Some(12)));
            let j: serde_json::Value = serde_json::from_str(&render(&cfg, &d, &host())).unwrap(); assert_eq!((j["periods"].as_u64(), j["period_ticks"].as_u64(), j["converge_window_ticks"].as_u64(), j["period_breakdown"].as_array().unwrap().len(), j["calibration"].as_str()), (Some(2), Some(pt as u64), Some(10), 2, Some("none")));
            if std::env::var_os("TIDE_REBASE_TICKS").is_none() { assert_eq!((j["period_breakdown"][0]["late_ticks"].as_u64(), j["period_breakdown"][1]["late_ticks"].as_u64()), (Some(1), Some(12)), "render resolves the default 20-tick threshold like period_rows"); }
        }
    }
}
