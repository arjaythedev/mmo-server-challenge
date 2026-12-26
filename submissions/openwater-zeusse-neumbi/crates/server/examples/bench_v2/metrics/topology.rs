//! Host fingerprint and topology/efficiency helpers for `bench_v2`.

use std::collections::HashSet;
use super::{esc, fnum};

pub struct Host {
    pub cpu: String, pub cores: usize, pub logical: usize, pub physical: usize, pub smt: bool,
    pub governor: String, pub freq_mhz: f64, pub freq_max_mhz: f64, pub load1: f64,
    pub temp_c: Option<f64>, pub kernel: String, pub arch: String,
}
fn read(path: &str) -> Option<String> { std::fs::read_to_string(path).ok().map(|s| s.trim().to_string()) }

fn khz_mhz(path: &str) -> f64 { read(path).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.0) / 1000.0 }

/// CPUs this process may run on, from `/proc/self/status` `Cpus_allowed_list`
/// (the same mask `sched_getaffinity` returns: cgroup cpusets and taskset/pinning
/// are honored). `None` when the field is unavailable, so callers fall back to
/// `available_parallelism`.
fn allowed_cpus() -> Option<HashSet<usize>> {
    let text = std::fs::read_to_string("/proc/self/status").ok()?;
    let list = text.lines().find_map(|l| l.strip_prefix("Cpus_allowed_list:"))?;
    parse_cpu_list(list)
}

/// Parse a `Cpus_allowed_list` value (`0-3`, `0,2-3,7`).
fn parse_cpu_list(list: &str) -> Option<HashSet<usize>> {
    let mut cpus = HashSet::new();
    for part in list.split(',') {
        let part = part.trim();
        if part.is_empty() { continue; }
        match part.split_once('-') {
            Some((lo, hi)) => {
                let (lo, hi) = (lo.parse::<usize>().ok()?, hi.parse::<usize>().ok()?);
                cpus.extend(lo..=hi);
            }
            None => { cpus.insert(part.parse::<usize>().ok()?); }
        }
    }
    (!cpus.is_empty()).then_some(cpus)
}

/// Unique (physical id, core id) pairs among the allowed processors; `None`
/// when affinity or the ids are unavailable (then logical cores are the estimate).
fn physical_cores() -> Option<usize> {
    let text = std::fs::read_to_string("/proc/cpuinfo").ok()?;
    physical_cores_from(&text, &allowed_cpus()?)
}

/// Pure parser: count only processors in the process CPU mask, so SMT siblings
/// outside a pinned/cgroup set are not counted and physical cannot exceed the
/// logical budget for that mask.
fn physical_cores_from(text: &str, allowed: &HashSet<usize>) -> Option<usize> {
    let mut ids = HashSet::new();
    let mut processor = None;
    let mut phys = String::new();
    for line in text.lines() {
        let Some((k, v)) = line.split_once(':') else { continue };
        match k.trim() {
            "processor" => { processor = v.trim().parse::<usize>().ok(); phys.clear(); }
            "physical id" => phys = v.trim().to_string(),
            "core id" if !phys.is_empty() && processor.is_some_and(|p| allowed.contains(&p)) => {
                ids.insert((phys.clone(), v.trim().to_string()));
            }
            _ => {}
        }
    }
    (!ids.is_empty()).then_some(ids.len())
}

/// Effective `(physical, smt)` from the quota-capped logical budget and the
/// affinity-masked physical count. `available_parallelism` honors cgroup
/// `cpu.max` while the CPU mask does not, so clamp: `physical <= logical`
/// always and `smt` describes the effective budget, not raw topology.
fn effective_topology(logical: usize, physical: Option<usize>) -> (usize, bool) {
    let physical = physical.unwrap_or(logical).min(logical);
    (physical, logical > physical)
}

pub fn host() -> Host {
    let cpu = std::fs::read_to_string("/proc/cpuinfo").ok()
        .and_then(|t| t.lines().find(|l| l.starts_with("model name")).map(|l| l.split(':').nth(1).unwrap_or("").trim().to_string()))
        .unwrap_or_default();
    let par = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(0);
    let (physical, smt) = effective_topology(par, physical_cores());
    Host {
        cpu, cores: par, logical: par, physical, smt,
        governor: read("/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor").unwrap_or_default(),
        freq_mhz: khz_mhz("/sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq"),
        freq_max_mhz: khz_mhz("/sys/devices/system/cpu/cpu0/cpufreq/scaling_max_freq"),
        load1: read("/proc/loadavg").and_then(|v| v.split_whitespace().next()?.parse().ok()).unwrap_or(0.0),
        temp_c: read("/sys/class/thermal/thermal_zone0/temp").and_then(|v| v.parse::<f64>().ok()).map(|v| v / 1000.0),
        kernel: read("/proc/sys/kernel/osrelease").unwrap_or_default(),
        arch: std::env::consts::ARCH.to_string(),
    }
}

/// Wall time expressed in core-milliseconds: `wall_ms * active_threads`.
pub fn normalized_wall_ms(wall_ms: f64, threads: usize) -> f64 {
    if threads == 0 { 0.0 } else { wall_ms * threads as f64 }
}

/// Parallel efficiency of the measured fanout scope:
/// `sum_phase_worker_ms / (fanout_wall_ms * active_compute_threads)`.
/// `*_worker_ms` are sampled-and-extrapolated worker sums (not wall), so the
/// value is an estimate and can exceed 1 under sampling noise; it is a
/// topology-aware secondary metric, never a replacement for wall time.
pub fn parallel_efficiency(work_ms: f64, wall_ms: f64, threads: usize) -> f64 {
    let denom = normalized_wall_ms(wall_ms, threads);
    if denom > 0.0 { work_ms / denom } else { 0.0 }
}


pub fn git_sha() -> String {
    std::process::Command::new("git").args(["rev-parse", "--short", "HEAD"]).output().ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default()
}

pub fn host_json(h: &Host) -> String {
    format!("{{\"cpu\":\"{}\",\"cores\":{},\"logical\":{},\"physical\":{},\"smt\":{},\"governor\":\"{}\",\"freq_mhz\":{},\"freq_max_mhz\":{},\"load1\":{},\"temp_c\":{},\"kernel\":\"{}\",\"arch\":\"{}\"}}",
        esc(&h.cpu), h.cores, h.logical, h.physical, h.smt, esc(&h.governor), fnum(h.freq_mhz), fnum(h.freq_max_mhz),
        fnum(h.load1), h.temp_c.map(fnum).unwrap_or_else(|| "null".into()), esc(&h.kernel), esc(&h.arch))
}

pub fn print_host(h: &Host) {
    println!("host={} logical={} physical={} smt={} governor={} freq={:.0}/{:.0} MHz load1={:.2} temp={} kernel={}",
        h.cpu, h.logical, h.physical, h.smt, h.governor, h.freq_mhz, h.freq_max_mhz, h.load1,
        h.temp_c.map(|t| format!("{t:.1}C")).unwrap_or_else(|| "n/a".into()), h.kernel);
}

/// Gate scope and screening label shared by JSON and human output. Topology
/// limiting is computed once in `cli::resolve_topology` (`Topology`).
pub fn gate_info(full: bool, scenario: &str, ticks: usize) -> (&'static str, &str) {
    let screening = if scenario == "converge" && ticks < 600 { "transit" } else { scenario };
    (if full { "full-send-local" } else { "pack-local" }, screening)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn efficiency_and_normalized_wall_fixtures() {
        assert!((normalized_wall_ms(12.5, 8) - 100.0).abs() < 1e-9);
        assert_eq!(normalized_wall_ms(12.5, 0), 0.0);
        assert!((parallel_efficiency(400.0, 200.0, 2) - 1.0).abs() < 1e-9);
        assert!((parallel_efficiency(400.0, 400.0, 4) - 0.25).abs() < 1e-9);
        assert_eq!(parallel_efficiency(10.0, 0.0, 4), 0.0);
        assert_eq!(parallel_efficiency(10.0, 10.0, 0), 0.0);
        // Sampled worker sums can exceed the wall*threads estimate: keep raw, no clamp.
        assert!(parallel_efficiency(900.0, 200.0, 4) > 1.0);
    }

    #[test]
    fn physical_cores_respect_the_process_cpu_mask() {
        let smt = "processor : 0\nphysical id : 0\ncore id : 0\n\nprocessor : 1\nphysical id : 0\ncore id : 1\n\nprocessor : 2\nphysical id : 0\ncore id : 2\n\nprocessor : 3\nphysical id : 0\ncore id : 3\n\nprocessor : 4\nphysical id : 0\ncore id : 0\n\nprocessor : 5\nphysical id : 0\ncore id : 1\n\nprocessor : 6\nphysical id : 0\ncore id : 2\n\nprocessor : 7\nphysical id : 0\ncore id : 3\n";
        let all: HashSet<usize> = (0..8).collect();
        assert_eq!(physical_cores_from(smt, &all), Some(4), "8 logical / 4 physical SMT");
        assert_eq!(physical_cores_from(smt, &HashSet::from([0, 1])), Some(2), "pinned to 2 logical CPUs");
        assert_eq!(physical_cores_from(smt, &HashSet::from([0, 4])), Some(1), "SMT siblings share one core");
        assert_eq!(physical_cores_from(smt, &HashSet::new()), None, "empty mask falls back to logical");
        assert_eq!(physical_cores_from("processor : 0\nmodel name : x\n", &all), None, "no core ids");
    }

    #[test]
    fn effective_topology_never_reports_more_physical_than_logical() {
        assert_eq!(effective_topology(8, Some(4)), (4, true), "8 vCPU SMT host");
        assert_eq!(effective_topology(4, Some(4)), (4, false), "4c/4t host");
        assert_eq!(effective_topology(2, Some(8)), (2, false), "quota caps logical below physical");
        assert_eq!(effective_topology(3, Some(1)), (1, true), "pinned subset with SMT");
        assert_eq!(effective_topology(2, None), (2, false), "unknown physical falls back to logical");
        assert_eq!(effective_topology(0, Some(4)), (0, false), "no logical budget");
    }

    #[test]
    fn cpu_allowed_list_parsing() {
        assert_eq!(parse_cpu_list("0-3"), Some(HashSet::from([0, 1, 2, 3])));
        assert_eq!(parse_cpu_list("0,2-3,7"), Some(HashSet::from([0, 2, 3, 7])));
        assert_eq!(parse_cpu_list("4"), Some(HashSet::from([4])));
        assert_eq!(parse_cpu_list(""), None);
        assert_eq!(parse_cpu_list("0-x"), None);
    }
}
