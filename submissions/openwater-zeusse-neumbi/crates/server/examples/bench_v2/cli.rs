//! Flags, fast profiles, topology/core-budget resolution and validation for
//! `bench_v2`. `Args` keeps the exact field set of the historical `bench_fanout`
//! args so its scenario module can be shared verbatim for parity; the resolved
//! worker/sender budget lives in `Topology` (see `Config`).

use crate::seeds;

pub struct Args {
    pub players: usize,
    /// Historical parity field for the shared `bench_fanout` scenario `Args`
    /// shape; bench_v2's resolved thread budget is `Topology::workers`.
    #[allow(dead_code)]
    pub workers: usize,
    pub terrain: String, pub seed: u64, pub ticks: usize,
    pub warmup: usize, pub scenario: String, pub mode: String,
    /// Historical parity field for the shared `bench_fanout` scenario `Args`
    /// shape; sender-mode TX is a `bench_fanout`-only experiment (E2.3).
    #[allow(dead_code)]
    pub tx_mode: String,
    /// Parity field for the shared `bench_fanout` scenario `Args` shape;
    /// terrain-aware converge steering (E4.1) is a `bench_fanout` flag.
    #[allow(dead_code)]
    pub converge_nav: String,
    pub json: bool,
}

/// Resolved thread/core budget for this run (B5). `active_threads` is the
/// compute budget (`workers + senders`); auxiliary I/O threads are reported in
/// `total_threads` but do not consume the compute budget.
#[derive(Clone, Debug, PartialEq)]
pub struct Topology {
    pub cores: usize,
    pub workers: usize,
    pub senders: usize,
    pub rx_threads: usize,
    pub active_threads: usize,
    pub total_threads: usize,
    pub core_budget: String,
    pub oversubscribed: bool,
    pub topology_limited: bool,
    pub next_step: String,
}

pub struct Config {
    pub args: Args,
    pub profile: String,
    pub out: Option<String>,
    pub compare: Option<String>,
    pub ports: usize,
    pub topo: Topology,
    /// Original argv (multi-seed runs re-exec one child per seed).
    pub raw: Vec<String>,
    pub seeds: Vec<u64>,
    pub seed_source: String,
    /// How each seed entered `--seeds`, aligned with `seeds` (B7 provenance).
    pub seed_tags: Vec<Vec<&'static str>>,
    pub screening: bool,
    pub random_root: Option<u64>,
    pub periods: usize,
    pub period_ticks: usize,
    pub converge_window: usize,
    /// `realistic` (B8 default) or `legacy` (pre-B8 workload for comparisons).
    pub workload: String,
    /// Run the full-send workload under real-wall production pacing.
    pub paced: bool,
    /// Hard wall guard for paced runs (90 s unless `--allow-long`).
    pub pace_cap_s: u64,
}

impl Config {
    pub fn workload_version(&self) -> &'static str { if self.workload == "legacy" { crate::workload::LEGACY_VERSION } else { crate::workload::REALISTIC_VERSION } }
    pub fn workload_preset(&self) -> &'static str { if self.workload == "legacy" { "legacy" } else { crate::workload::DEFAULT_PRESET } }
}

/// Reject bad input: tests catch the panic, the binary exits 64.
fn bad(msg: &str) -> ! {
    if cfg!(test) { panic!("bench_v2: {msg}"); }
    eprintln!("bench_v2: {msg}"); std::process::exit(64)
}

fn val(raw: &[String], i: usize) -> String {
    raw.get(i + 1).cloned().unwrap_or_else(|| bad(&format!("missing value for {}", raw[i])))
}

pub fn parse_args() -> Config {
    let raw: Vec<String> = std::env::args().collect();
    parse_from(&raw)
}

/// Resolve `--workers`/`--senders`/`--core-budget` into a `Topology`
/// (`03-cli-ux-and-profiles.md` §6): `all` keeps the local default
/// `workers = min(cores, 4)`; `matched` derives `workers = cores` (or
/// `cores - senders`, rejecting `senders >= cores`) and rejects `--workers`;
/// `explicit` keeps the flags and labels `workers + senders > cores` as
/// oversubscribed. Senders exist only with a sender backend (inline records 0);
/// `rx_threads` is 0 until a paced mode (B10) reports real RX threads.
pub fn resolve_topology(cores: usize, mode: &str, budget: &str, workers: Option<usize>, senders: Option<usize>, sink_threads: usize) -> Result<Topology, String> {
    if cores == 0 { return Err("no available cores reported by the host".into()); }
    if !matches!(budget, "all" | "matched" | "explicit") {
        return Err(format!("--core-budget must be all|matched|explicit (got {budget})"));
    }
    let inline = mode == "inline-send";
    let sender_mode = mode == "sender-send"; // modeled budget only; runnable sender mode is B6
    let senders = if sender_mode { senders.unwrap_or(2) } else { 0 };
    let workers = match budget {
        "matched" => {
            if workers.is_some() {
                return Err("--core-budget matched derives --workers; use --core-budget explicit to sweep".into());
            }
            if sender_mode {
                if senders >= cores {
                    return Err(format!("--core-budget matched needs senders < cores ({senders} >= {cores})"));
                }
                cores - senders
            } else {
                cores
            }
        }
        _ => workers.unwrap_or(cores.min(4)),
    };
    if workers == 0 { return Err("--workers must be > 0".into()); }
    let active_threads = workers.checked_add(senders).ok_or("workers + senders overflow")?;
    let oversubscribed = active_threads > cores;
    let topology_sensitive = inline || sender_mode;
    let topology_limited = oversubscribed || (topology_sensitive && (cores < 8 || active_threads < 8));
    let rx_threads = 0;
    let aux_io_threads = if topology_sensitive { sink_threads } else { 0 }; // drained discard sinks
    let total_threads = active_threads.checked_add(rx_threads).and_then(|n| n.checked_add(1))
        .and_then(|n| n.checked_add(aux_io_threads)).ok_or("thread count overflow")?;
    let mut next_step = String::new();
    if topology_sensitive && (cores < 8 || active_threads < 8) {
        next_step.push_str(if cores < 8 { "local host has <8 cores: topology-limited, rerun on target-like 8-vCPU or official milestone for a hard gate" } else { "compute budget <8 threads: topology-limited, raise --workers or use --core-budget matched" });
    }
    if oversubscribed {
        if !next_step.is_empty() { next_step.push_str("; "); }
        next_step.push_str("oversubscribed: reduce --workers/--senders or use --core-budget matched");
    }
    Ok(Topology {
        cores, workers, senders, rx_threads, active_threads, total_threads,
        core_budget: budget.to_string(), oversubscribed, topology_limited, next_step,
    })
}

fn explain(profile: &str, a: &Args, topo: &Topology, paced: bool) {
    println!("bench_v2 explain: mode={} profile={} core_budget={}", a.mode, profile, topo.core_budget);
    if a.mode == "inline-send" {
        println!("  includes: B1 production fanout core, production send_tick/Tx inline queue, flush_workers barrier,");
        println!("            real loopback UDP/GSO over --ports sockets, drained discard sink; gate_scope=full-send-local");
        println!("  excludes: sender threads/queues (B6), real ENA/loadgen, official calibration; not a hard threading gate");
    } else {
        println!("  includes: B1 production fanout core + production Packer (no sockets); gate_scope=pack-local");
        println!("  excludes: send/Tx/flush/barrier, kernel path, official calibration; best for shared CPU/AOI/packing");
    }
    if paced { println!("  paced: production absolute-deadline TickPacer (50 ms, late/rebase), real wall windows vs model; no RX epoll threads (discard-sink thread only); wall guard 90 s (--allow-long raises it); no load shedding modeled."); }
    println!("  topology: cores={} workers={} senders={} rx={} active={} total={} oversubscribed={} topology_limited={}",
        topo.cores, topo.workers, topo.senders, topo.rx_threads, topo.active_threads, topo.total_threads,
        topo.oversubscribed, topo.topology_limited);
    if !topo.next_step.is_empty() { println!("  next: {}", topo.next_step); }
    println!("  next: json=--json ; host lock: flock /tmp/opencode/mmo-cpu-bench.lock -c '<cmd>'");
}

pub fn parse_from(raw: &[String]) -> Config {
    // Profile and mode first: explicit flags below override the defaults.
    let mut profile = String::from("quick");
    let mut mode_sel = String::from("pack");
    let mut pace_flag = false;
    let mut mode_explicit = false;
    for (i, a) in raw.iter().enumerate() {
        if a == "--profile" { profile = val(raw, i); }
        if a == "--mode" { mode_sel = val(raw, i); mode_explicit = true; }
        if a == "--pace" { pace_flag = true; }
    }
    let paced = pace_flag || profile == "paced";
    if paced && !mode_explicit { mode_sel = "inline-send".into(); }
    let inline = mode_sel == "inline-send";
    let (mut players, mut ticks, mut warmup, scenario) = match profile.as_str() {
        "smoke" => (2_000, if inline { 30 } else { 100 }, 10, "mixed"),
        // 120 ticks after the converge jump is a transit window, not settled convergence (needs ~600+); labelled as such. A 700-tick run exceeds the 120 s quick cap on the 4-core host.
        "quick" => (27_000, if inline { 60 } else { 120 }, 20, "converge"),
        // Paced quick (plan 03): 27k, 120 ticks, bounded by the 90 s wall guard.
        "paced" => (27_000, 120, 10, "converge"),
        // Full-path evidence rep (B4 gate): one 700-tick converge rep.
        "standard" => (27_000, 700, 40, "converge"),
        "custom" => (27_000, 200, 20, "mixed"),
        other => bad(&format!("--profile must be smoke|quick|paced|standard|custom (got {other})")),
    };
    let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    let mut args = Args {
        players, workers: cores.min(4), terrain: "data/archipelago_terrain.txt".into(), seed: 42,
        ticks, warmup, scenario: scenario.into(), mode: mode_sel, tx_mode: "inline".into(), converge_nav: "direct".into(), json: false,
    };
    let (mut ports, mut allow_long) = (16usize, false);
    let mut out = None;
    let mut compare = None;
    let mut workers = None;
    let mut senders = None;
    let mut budget = String::from("all");
    let mut explain_run = false;
    let mut single_seed: Option<u64> = None;
    let mut seed_spec: Option<String> = None;
    let mut seed_count = 3usize;
    let mut seed_count_set = false;
    let mut random_root: Option<u64> = None;
    let mut periods_flag: Option<usize> = None;
    let mut period_ticks = 1200usize;
    let mut period_ticks_set = false;
    let mut converge_window = 300usize;
    let mut converge_window_set = false;
    let mut workload = String::from("realistic");
    let mut ticks_explicit = false;
    let mut scenario_explicit = false;
    let mut i = 1;
    while i < raw.len() {
        match raw[i].as_str() {
            "--players" => { players = val(raw, i).parse().unwrap_or_else(|_| bad("bad --players")); i += 2; }
            "--workers" => { workers = Some(val(raw, i).parse().unwrap_or_else(|_| bad("bad --workers"))); i += 2; }
            "--senders" => { senders = Some(val(raw, i).parse().unwrap_or_else(|_| bad("bad --senders"))); i += 2; }
            "--core-budget" => { budget = val(raw, i); i += 2; }
            "--terrain" => { args.terrain = val(raw, i); i += 2; }
            "--seed" => { single_seed = Some(val(raw, i).parse().unwrap_or_else(|_| bad("bad --seed"))); i += 2; }
            "--seeds" | "--seed-set" => {
                if seed_spec.is_some() { bad("--seeds/--seed-set given twice"); }
                seed_spec = Some(val(raw, i));
                i += 2;
            }
            "--seed-count" => { seed_count = val(raw, i).parse().unwrap_or_else(|_| bad("bad --seed-count")); seed_count_set = true; i += 2; }
            "--random-root" => { random_root = Some(val(raw, i).parse().unwrap_or_else(|_| bad("bad --random-root"))); i += 2; }
            "--periods" => { periods_flag = Some(val(raw, i).parse().unwrap_or_else(|_| bad("bad --periods"))); i += 2; }
            "--period-ticks" => { period_ticks = val(raw, i).parse().unwrap_or_else(|_| bad("bad --period-ticks")); period_ticks_set = true; i += 2; }
            "--converge-window" => { converge_window = val(raw, i).parse().unwrap_or_else(|_| bad("bad --converge-window")); converge_window_set = true; i += 2; }
            "--workload" => { workload = val(raw, i); i += 2; }
            "--ticks" => { ticks = val(raw, i).parse().unwrap_or_else(|_| bad("bad --ticks")); ticks_explicit = true; i += 2; }
            "--warmup" => { warmup = val(raw, i).parse().unwrap_or_else(|_| bad("bad --warmup")); i += 2; }
            "--scenario" => { args.scenario = val(raw, i); scenario_explicit = true; i += 2; }
            "--mode" => { args.mode = val(raw, i); i += 2; }
            "--ports" => { ports = val(raw, i).parse().unwrap_or_else(|_| bad("bad --ports")); i += 2; }
            "--out" => { out = Some(val(raw, i)); i += 2; }
            "--compare" => { compare = Some(val(raw, i)); i += 2; }
            "--json" => { args.json = true; i += 1; }
            "--allow-long" => { allow_long = true; i += 1; }
            "--pace" => { i += 1; }
            "--explain" => { explain_run = true; i += 1; }
            "--profile" => i += 2,
            "--help" | "-h" => {
                println!("usage: bench_v2 [--profile smoke|quick|paced|standard|custom] [--players N] [--workers W] [--senders N] [--core-budget all|matched|explicit] [--terrain PATH] [--seed U64 | --seeds SET] [--seed-count N] [--random-root U64] [--ticks T] [--warmup W] [--scenario steady|transit|mixed|converge|hold] [--periods P] [--period-ticks T] [--converge-window C] [--mode pack|inline-send] [--ports P] [--pace] [--allow-long] [--explain] [--out PATH] [--compare LEGACY_JSON] [--json] [--workload realistic|legacy]");
                println!("pack        production fanout core + production Packer, no sockets (default); inline-send adds send_tick/Tx + flush_workers barrier + real loopback UDP/GSO over --ports (default 16) sockets and a discard sink.");
                println!("topology    --core-budget all keeps defaults; matched sets inline/pack workers=cores and sender workers=cores-senders (requires senders<cores); explicit keeps flags and labels oversubscription.");
                println!("            --senders is recorded for a future sender backend (0/inline today); --explain prints what the mode includes/excludes and its gate scope.");
                println!("seeds       official-v3 (684978865) | regression (42,567781045,1337,987654321) | random | u64, joined by + or ,; --seed stays one run.");
                println!("            quick/smoke default is the named screening seed 42, standard defaults to official-v3. random draws --seed-count (default 3) from --random-root or the OS and records the list.");
                println!("periods     --scenario hold (alias multi) runs --periods P (2..8) x --period-ticks");
                println!("            (default 1200 = 60 s at 20 Hz), a converge jump per period; --converge-window");
                println!("            C (default 300, clamped; 0 = none); quick/smoke and >2 periods/multi-seed need --allow-long.");
                println!("paced       --pace (or --profile paced) runs inline-send under the production absolute-deadline");
                println!("            TickPacer and reports real wall tick/window peaks next to the offline model (120 ticks, 90 s cap)");
                println!("workload    realistic (default, B8: timed User actions through the production handler");
                println!("            + session ack/reliable policy) or legacy (pre-B8 synthetic workload).");
                println!("Profiles are screening defaults (smoke/quick), not official evidence. quick = 27k x 120 converge-mix transit window");
                println!("(jump at tick 0, not settled convergence); use --profile custom --ticks 700 for a convergence window; inline-send");
                println!("quick/smoke cap at 120/100 ticks unless --allow-long.");
                std::process::exit(0);
            }
            other => bad(&format!("unknown flag {other}")),
        }
    }
    args.players = players;
    args.warmup = warmup;
    if args.scenario == "multi" { args.scenario = "hold".into(); }
    if periods_flag.is_some() && args.scenario != "hold" {
        if scenario_explicit { bad("--periods requires --scenario hold (or omit --scenario)"); }
        args.scenario = "hold".into();
    }
    if period_ticks_set && args.scenario != "hold" { bad("--period-ticks requires --scenario hold"); }
    let periods = if args.scenario == "hold" { periods_flag.unwrap_or(2) } else { 1 };
    if args.scenario == "hold" {
        if !(2..=8).contains(&periods) { bad("--periods must be 2..=8"); }
        if !(100..=12000).contains(&period_ticks) { bad("--period-ticks must be 100..=12000"); }
        if converge_window_set && converge_window > period_ticks { bad("--converge-window must be <= --period-ticks"); }
        converge_window = converge_window.min(period_ticks); // default 300 is a hint; 0 = no window
        let want = periods * period_ticks;
        if ticks_explicit && ticks != want { bad("--ticks must equal --periods * --period-ticks for hold"); }
        ticks = want;
    } else {
        period_ticks = ticks;
        let max_cw = (ticks / 2).max(1);
        if converge_window_set && converge_window > max_cw { bad("--converge-window must be <= ticks/2 outside hold"); }
        converge_window = converge_window.min(max_cw);
    }
    args.ticks = ticks;
    if args.players == 0 || args.ticks == 0 || ports == 0 || args.warmup.checked_add(args.ticks).is_none() { bad("--players/--ticks/--ports must be > 0 and warmup+ticks must not overflow"); }
    if args.warmup >= 1200 { bad("--warmup must be < 1200 (hotspot period boundary)"); }
    if !matches!(args.scenario.as_str(), "steady" | "transit" | "mixed" | "converge" | "hold") { bad("--scenario must be steady|transit|mixed|converge|hold"); }
    if !matches!(args.mode.as_str(), "pack" | "inline-send") { bad("--mode must be pack|inline-send (no silent fallback)"); }
    if !matches!(workload.as_str(), "realistic" | "legacy") { bad("--workload must be realistic|legacy"); }
    if single_seed.is_some() && seed_spec.is_some() { bad("--seed and --seeds/--seed-set are mutually exclusive"); }
    if seed_count_set && !seed_spec.as_deref().unwrap_or("").contains("random") { bad("--seed-count requires --seeds random"); }
    if random_root.is_some() && !seed_spec.as_deref().unwrap_or("").contains("random") { bad("--random-root requires --seeds random"); }
    if !(1..=16).contains(&seed_count) { bad("--seed-count must be 1..=16"); }
    let default_spec = seed_spec.is_none() && single_seed.is_none();
    let spec = if let Some(s) = seed_spec { s }
        else if let Some(s) = single_seed { s.to_string() }
        else if profile == "standard" { "official-v3".into() }
        else { "42".into() };
    let resolved = seeds::resolve(&spec, seed_count, random_root).unwrap_or_else(|e| bad(&e));
    if resolved.seeds.len() > 1 && compare.is_some() { bad("--compare requires a single seed"); }
    let screening = resolved.seeds.len() == 1 && resolved.seeds[0] == 42
        && matches!(profile.as_str(), "quick" | "smoke") && args.scenario != "hold";
    let seed_source = if default_spec && screening { "screening".to_string() } else { resolved.source };
    args.seed = resolved.seeds[0];
    let topo = resolve_topology(cores, &args.mode, &budget, workers, senders, ports).unwrap_or_else(|e| bad(&e));
    if senders.unwrap_or(0) > 0 && topo.senders == 0 {
        eprintln!("bench_v2: note: --senders {} has no effect in {} (no sender threads); recorded senders=0",
            senders.unwrap_or(0), args.mode);
    }
    args.workers = topo.workers; // mirror for the shared scenario shape; run/report read Topology
    if paced && args.mode != "inline-send" { bad("--pace runs the full-send path: use --mode inline-send (or omit --mode)"); }
    if explain_run { explain(&profile, &args, &topo, paced); std::process::exit(0); }
    // Default-profile caps (03-cli-ux-and-profiles.md): never ship a default over them.
    if !allow_long {
        if args.scenario == "hold" {
            if matches!(profile.as_str(), "quick" | "smoke" | "paced") { bad("multi-period hold requires --allow-long (quick/smoke/paced caps)"); }
            if resolved.seeds.len() > 1 || periods > 2 { bad("hold with >2 periods or multiple seeds requires --allow-long"); }
        } else {
            let max = if profile == "standard" { 3 } else { 4 };
            if resolved.seeds.len() > max { bad(&format!("{profile} profile allows at most {max} seeds without --allow-long")); }
        }
        if args.mode == "inline-send" && matches!(profile.as_str(), "quick" | "paced") && args.ticks > 120 { bad("quick/paced inline-send cap is 120 ticks (--allow-long to override)"); }
        if args.mode == "inline-send" && profile == "smoke" && args.ticks > 100 { bad("smoke inline-send cap is 100 ticks (--allow-long to override)"); }
        if paced && resolved.seeds.len() > 1 { bad("paced multi-seed runs require --allow-long"); }
    } else {
        eprintln!("bench_v2: --allow-long: {} seed(s) x {} ticks x {} players = {} tick-players",
            resolved.seeds.len(), args.ticks, args.players, resolved.seeds.len() as u128 * args.ticks as u128 * args.players as u128);
    }
    let pace_cap_s = if allow_long { 900 } else { 90 };
    Config {
        args, profile, out, compare, ports, topo, raw: raw.to_vec(),
        seeds: resolved.seeds, seed_source, seed_tags: resolved.tags, screening, random_root: resolved.random_root,
        periods, period_ticks, converge_window, workload, paced, pace_cap_s,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(s: &[&str]) -> Vec<String> {
        std::iter::once("bench_v2".to_string()).chain(s.iter().map(|x| x.to_string())).collect()
    }
    /// `bad` panics under `cfg(test)` so one test can cover every rejection.
    fn rejects(args: &[&str]) -> String {
        let raw = argv(args);
        let e = std::panic::catch_unwind(move || parse_from(&raw)).map(|_| ()).unwrap_err();
        e.downcast_ref::<String>().cloned()
            .or_else(|| e.downcast_ref::<&str>().map(|s| s.to_string())).unwrap_or_default()
    }
    #[test]
    fn workload_flag_selects_version_and_rejects_unknown() {
        let c = parse_from(&argv(&["--workload", "legacy"]));
        assert_eq!((c.workload.as_str(), c.workload_version(), c.workload_preset()), ("legacy", crate::workload::LEGACY_VERSION, "legacy"));
        let c = parse_from(&argv(&[]));
        assert_eq!((c.workload.as_str(), c.workload_version()), ("realistic", crate::workload::REALISTIC_VERSION));
        assert!(rejects(&["--workload", "nope"]).contains("--workload must be realistic|legacy"));
    }
    #[test]
    fn profiles_set_defaults_and_flags_override() {
        let c = parse_from(&argv(&["--profile", "smoke"]));
        assert_eq!((c.args.players, c.args.ticks, c.args.warmup, c.args.scenario.as_str()), (2_000, 100, 10, "mixed"));
        let c = parse_from(&argv(&["--profile", "quick", "--ticks", "7", "--players", "11"]));
        assert_eq!((c.args.players, c.args.ticks, c.args.warmup, c.args.scenario.as_str()), (11, 7, 20, "converge"));
        let c = parse_from(&argv(&["--json", "--out", "/tmp/x.json", "--compare", "/tmp/y.json"]));
        assert!(c.args.json && c.out.as_deref() == Some("/tmp/x.json") && c.compare.as_deref() == Some("/tmp/y.json"));
    }
    #[test]
    fn paced_profile_and_flag_defaults() {
        let c = parse_from(&argv(&["--pace"]));
        assert!(c.paced && c.args.mode == "inline-send" && c.pace_cap_s == 90, "--pace implies inline-send");
        let c = parse_from(&argv(&["--profile", "paced"]));
        assert_eq!((c.args.players, c.args.ticks, c.args.warmup, c.args.scenario.as_str()), (27_000, 120, 10, "converge"));
        assert!(c.paced && c.args.mode == "inline-send" && parse_from(&argv(&["--profile", "paced", "--allow-long"])).pace_cap_s == 900);
    }

    #[test]
    fn inline_send_profile_defaults_and_caps() {
        let c = parse_from(&argv(&["--profile", "smoke", "--mode", "inline-send"]));
        assert_eq!((c.args.ticks, c.args.mode.as_str(), c.ports), (30, "inline-send", 16));
        let c = parse_from(&argv(&["--mode", "inline-send"]));
        assert_eq!(c.args.ticks, 60, "quick inline-send default");
        let c = parse_from(&argv(&["--profile", "quick", "--mode", "inline-send", "--ticks", "120"]));
        assert_eq!(c.args.ticks, 120, "cap itself is allowed");
        let c = parse_from(&argv(&["--profile", "quick", "--mode", "inline-send", "--ticks", "121", "--allow-long"]));
        assert_eq!(c.args.ticks, 121, "--allow-long overrides");
    }
    #[test]
    fn matched_budget_formulas() {
        let c = resolve_topology(4, "inline-send", "matched", None, None, 16).unwrap();
        assert_eq!((c.workers, c.senders, c.rx_threads, c.active_threads, c.oversubscribed, c.topology_limited, c.total_threads), (4, 0, 0, 4, false, true, 21), "4-core inline is topology-limited, not oversubscribed");
        let c = resolve_topology(8, "inline-send", "matched", None, None, 16).unwrap();
        assert_eq!((c.workers, c.senders, c.rx_threads, c.active_threads, c.oversubscribed, c.topology_limited, c.total_threads), (8, 0, 0, 8, false, false, 25), "8-vCPU inline matched is a target-like topology");
        let c = resolve_topology(8, "sender-send", "matched", None, Some(2), 16).unwrap();
        assert_eq!((c.workers, c.senders, c.rx_threads, c.active_threads, c.oversubscribed, c.topology_limited, c.total_threads), (6, 2, 0, 8, false, false, 25), "8-vCPU matched sender fits the budget");
        let c = resolve_topology(4, "sender-send", "matched", None, Some(2), 16).unwrap();
        assert_eq!((c.workers, c.senders, c.rx_threads, c.active_threads, c.topology_limited, c.total_threads), (2, 2, 0, 4, true, 21), "4-core sender mode is topology-limited");
        assert!(resolve_topology(4, "sender-send", "matched", None, Some(9), 16).is_err(),
            "matched cannot reconcile more senders than cores; use explicit for oversubscription");
    }
    #[test]
    fn explicit_budget_oversubscription_predicate() {
        let c = resolve_topology(4, "inline-send", "explicit", Some(6), None, 16).unwrap();
        assert!(c.oversubscribed && c.topology_limited);
        assert!(c.next_step.contains("oversubscribed"));
        let c = resolve_topology(4, "inline-send", "explicit", Some(2), None, 16).unwrap();
        assert!(!c.oversubscribed && c.topology_limited);
        let c = resolve_topology(4, "pack", "explicit", Some(4), None, 16).unwrap();
        assert_eq!((c.oversubscribed, c.topology_limited, c.total_threads), (false, false, 5), "pack mode is not topology-sensitive at 4 cores");
        let c = resolve_topology(8, "pack", "explicit", Some(4), None, 16).unwrap();
        assert!(!c.oversubscribed && !c.topology_limited);
        let c = resolve_topology(16, "inline-send", "explicit", Some(4), None, 16).unwrap();
        assert!(!c.oversubscribed && c.topology_limited, "fewer than 8 compute threads is topology-limited");
    }
    #[test]
    fn impossible_budgets_are_rejected() {
        assert!(resolve_topology(4, "inline-send", "bogus", None, None, 16).is_err());
        assert!(resolve_topology(4, "inline-send", "matched", Some(2), None, 16).is_err(), "matched derives workers");
        assert!(resolve_topology(4, "sender-send", "matched", None, Some(4), 16).is_err(), "matched needs senders < cores");
        assert!(resolve_topology(4, "pack", "explicit", Some(0), None, 16).is_err());
        assert!(resolve_topology(0, "pack", "all", None, None, 16).is_err());
    }
    #[test]
    fn cli_records_topology_and_ignores_senders_without_backend() {
        let c = parse_from(&argv(&["--core-budget", "matched", "--senders", "2"]));
        assert_eq!(c.topo.core_budget, "matched");
        assert_eq!(c.topo.senders, 0, "inline has no sender threads");
        assert_eq!(c.topo.workers, c.topo.cores);
        let c = parse_from(&argv(&["--workers", "2"]));
        assert_eq!(c.topo.workers, 2);
        assert_eq!(c.topo.active_threads, c.topo.workers + c.topo.senders, "one resolved budget");
    }
    #[test]
    fn seed_sets_resolve_and_record_their_source() {
        let c = parse_from(&argv(&["--seeds", "official-v3,42"]));
        assert_eq!(c.seeds, vec![seeds::OFFICIAL_V3, 42]);
        assert_eq!(c.args.seed, seeds::OFFICIAL_V3);
        assert!(!c.screening);
        let c = parse_from(&argv(&["--seed", "7"]));
        assert_eq!((c.seeds.as_slice(), c.screening), ([7].as_slice(), false));
        let c = parse_from(&argv(&["--seeds", "random", "--seed-count", "2", "--random-root", "7"]));
        assert_eq!((c.seeds.len(), c.random_root), (2, Some(7)));
        let c = parse_from(&argv(&[]));
        assert_eq!(c.seeds, vec![42]);
        assert!(c.screening && c.seed_source == "screening");
    }
    #[test]
    fn hold_periods_set_ticks_and_windows() {
        let c = parse_from(&argv(&["--scenario", "hold", "--periods", "2", "--period-ticks", "100", "--converge-window", "10", "--allow-long"]));
        assert_eq!((c.periods, c.period_ticks, c.converge_window, c.args.ticks), (2, 100, 10, 200));
        // --periods alone selects hold; standard allows 2 periods / 1 seed.
        let c = parse_from(&argv(&["--profile", "standard", "--periods", "2"]));
        assert_eq!((c.args.scenario.as_str(), c.periods, c.args.ticks), ("hold", 2, 2400));
        // Non-hold runs still report one period spanning the run.
        let c = parse_from(&argv(&["--profile", "smoke", "--ticks", "50"]));
        assert_eq!((c.periods, c.period_ticks), (1, 50));
        assert_eq!(parse_from(&argv(&["--scenario", "hold", "--periods", "2", "--period-ticks", "100", "--allow-long"])).converge_window, 100);
        assert_eq!(parse_from(&argv(&["--scenario", "hold", "--periods", "2", "--period-ticks", "100", "--converge-window", "0", "--allow-long"])).converge_window, 0);
        let e = rejects(&["--scenario", "hold", "--periods", "2", "--period-ticks", "100", "--converge-window", "101", "--allow-long"]);
        assert!(e.contains("--converge-window"), "{e}");
    }
    #[test]
    fn seed_and_period_aliases_bounds_and_caps() {
        let c = parse_from(&argv(&["--profile", "standard", "--scenario", "multi", "--period-ticks", "100"])); assert_eq!((c.args.scenario.as_str(), c.periods, c.args.ticks), ("hold", 2, 200)); assert_eq!(parse_from(&argv(&["--seed-set", "official"])).seeds, vec![seeds::OFFICIAL_V3]);
        for bad in [&["--scenario", "hold", "--periods", "1", "--allow-long"][..], &["--scenario", "hold", "--periods", "9", "--allow-long"][..], &["--seeds", "random", "--seed-count", "0"][..], &["--seeds", "random", "--seed-count", "17"][..], &["--random-root", "3"][..], &["--seeds", "42", "--seeds", "43"][..], &["--scenario", "mixed", "--period-ticks", "100"][..], &["--scenario", "hold", "--period-ticks", "99", "--allow-long"][..], &["--scenario", "hold", "--period-ticks", "12001", "--allow-long"][..]] { assert!(!rejects(bad).is_empty(), "{bad:?} must be rejected"); }
        assert!(rejects(&["--profile", "quick", "--scenario", "hold", "--periods", "2"]).contains("--allow-long") && rejects(&["--profile", "standard", "--scenario", "hold", "--periods", "3"]).contains("--allow-long") && rejects(&["--profile", "standard", "--scenario", "hold", "--seeds", "42,43"]).contains("--allow-long"));
        // Explicit windows beyond the run are rejected outside hold, not silently clamped.
        assert!(rejects(&["--seeds", "42,43", "--compare", "legacy.json"]).contains("--compare requires a single seed")); assert!(rejects(&["--profile", "smoke", "--ticks", "100", "--converge-window", "80"]).contains("--converge-window") && parse_from(&argv(&["--profile", "smoke", "--ticks", "100", "--converge-window", "50"])).converge_window == 50);
    }
    #[test]
    fn invalid_flag_combinations_are_rejected() {
        assert!(rejects(&["--scenario", "mixed", "--periods", "2"]).contains("--periods requires --scenario hold"));
        assert!(rejects(&["--scenario", "hold", "--periods", "2", "--ticks", "100", "--allow-long"]).contains("--ticks must equal"));
        assert!(rejects(&["--seed-count", "2"]).contains("--seed-count requires --seeds random"));
        assert!(rejects(&["--seed", "1", "--seeds", "2"]).contains("mutually exclusive"));
        assert!(rejects(&["--profile", "quick", "--seeds", "42,43,44,45,46"]).contains("at most 4 seeds"));
    }
}
