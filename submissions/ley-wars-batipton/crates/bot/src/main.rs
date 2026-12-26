//! The load-test bot. Bots play the core contract every entry speaks
//! (docs/CORE.md): they walk, crowd the hotspot and USE, and cross-check
//! everything the server tells them.
//!
//!   tide-bot --host 127.0.0.1 --port 7000 --ports 16 --seed 1 --threads 4 \
//!            --mode ramp --start 1000 --step 1000 --step-secs 60 --window 45 [--max 100000] [--half 500]
//!   tide-bot ... --mode hold --count 5000 --secs 300 [--warmup ramp|instant]
//!   tide-bot ... --mode check [--count 200 --secs 120]   (quick conformance checklist)
//!   UDP is the default (official runs are UDP); --transport tcp talks to a server started with --transport tcp
//!   add --terrain <map file> when the game has a terrain map (docs/CORE.md -> Terrain);
//!   official runs pass the entry's own map file to both the server and the bots
//!
//! A hold first ramps up to `--count` at the ramp's pace (`--start`, `--step`,
//! `--step-secs`; steps aren't judged), then judges `--secs` at that count. So
//! the confirmation sees the same crowd the ramp did: players who joined early
//! have spread out, and the Big Frenzy is where it would be in the ramp.
//! `--warmup instant` connects everyone at once instead, which bunches the
//! whole population on the beach and is much harsher than the ramp.
//!
//! `--seed` must equal the server's HOTSPOT_SEED. Prints one line per step and
//! writes a JSON report with --out. Exit code: 0 valid run, 2 run invalid
//! (odds or protocol), 3 load generator stalled (void).

mod metrics;
mod nav;
mod shard;

use metrics::{C, M};
use std::net::{SocketAddr, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Every flag tide-bot takes. Anything else on the command line is an error,
/// so a typo can't silently fall back to a default and start the wrong run.
const FLAGS: &[&str] = &[
    "--host", "--port", "--ports", "--seed", "--threads", "--mode", "--start", "--step", "--step-secs", "--window", "--max",
    "--half", "--count", "--secs", "--churn", "--warmup", "--out", "--transport", "--bot-seed", "--terrain",
];

const USAGE: &str = "tide-bot: the challenge's load generator and referee (docs/CORE.md -> What the bots do)

  quick conformance check (200 bots, 120 s, prints PASS/FAIL per core check):
    tide-bot --port 7000 --seed <HOTSPOT_SEED> --mode check [--terrain <map file>]

  ramp (the official benchmark): add players step by step until a step fails
    tide-bot --port 7000 --seed <HOTSPOT_SEED> --mode ramp --start 1000 --step 1000 --step-secs 60 --out results/ramp.json

  hold: ramp up to --count, then judge --secs at that count
    tide-bot --port 7000 --seed <HOTSPOT_SEED> --mode hold --count 5000 --secs 300

flags (default):
  --host H          server address (127.0.0.1)
  --port N          first port; bots spread over N..N+ports-1 (7000; on macOS use 7100+, AirPlay owns 7000)
  --ports K         how many ports (16)
  --seed S          must equal the server's HOTSPOT_SEED (1)
  --transport T     udp or tcp (udp, as in official runs)
  --terrain FILE    your terrain map; none = open world (none)
  --mode M          check, ramp or hold (ramp)
  --count N         players for check/hold (200 for check, 1000 for hold)
  --secs S          judged seconds for check/hold (120 for check, 300 for hold); check needs >= 65
  --warmup W        hold: ramp or instant (instant for check, ramp for hold)
  --start N         ramp: first step (1000)
  --step N          ramp: players added per step (1000)
  --step-secs S     ramp: seconds per step (60)
  --window S        ramp: seconds judged at the end of each step (45)
  --max N           ramp: stop after this many players (no limit)
  --half N          ramp: after the first failing step, drop N players and judge once more; 0 = off (500)
  --churn F         share of players that leave and rejoin per minute (0.01)
  --threads N       load-generator threads (CPU cores)
  --bot-seed S      seed for the bots' own choices (random)
  --out FILE        write a JSON report (folders are created)

exit codes: 0 pass/conformant, 1 not conformant (check), 2 run invalid, 3 load generator stalled (void)";

fn arg<T: std::str::FromStr>(name: &str, def: T) -> T {
    let args: Vec<String> = std::env::args().collect();
    match args.iter().position(|a| a == name) {
        None => def,
        Some(i) => match args.get(i + 1) {
            Some(v) => v.parse().unwrap_or_else(|_| {
                eprintln!("tide-bot: can't read {name} {v:?} (tide-bot --help lists the flags)");
                std::process::exit(64);
            }),
            None => {
                eprintln!("tide-bot: {name} needs a value (tide-bot --help lists the flags)");
                std::process::exit(64);
            }
        },
    }
}

/// --help prints the usage; an unknown flag or a stray word is an error.
fn check_args() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--help" || a == "-h" || a == "help") {
        println!("{USAGE}");
        std::process::exit(0);
    }
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if !FLAGS.contains(&a.as_str()) {
            eprintln!("tide-bot: unknown argument {a:?} (tide-bot --help lists the flags)");
            std::process::exit(64);
        }
        i += 2;
    }
}

/// Pass/fail thresholds. Mirrored in docs/CORE.md and PRD §6.
struct Limits;
impl Limits {
    const TICK_P95: f64 = 50.0;
    const TICK_P99: f64 = 100.0;
    /// missed ticks + dropped connections, combined
    const MISSED_PLUS_DROPS: f64 = 0.005;
    const VIS: f64 = 0.999;
    const OVER: f64 = 0.0001;
    /// rule checks: tolerate only tiny bot-side races
    const EXACT: f64 = 0.002;
    const LOGIN_TIMEOUTS: f64 = 0.001;
    const UNEXPECTED_REJECTS: f64 = 0.01;
    const POPULATION: f64 = 0.99;
    const TICK_COVERAGE: f64 = 0.85;
    const LOOP_SLOW: f64 = 0.01;
    /// wall-clock input -> effect
    const INPUT_P95: f64 = 100.0;
    const INPUT_P99: f64 = 150.0;
    /// at least this many USE answers per player-minute (bots USE far more)
    const USES_PER_BOT_MIN: f64 = 1.0;
    /// in a hold, at least this share of chasers within 1.5 radii of the hotspot 1 s before each jump
    const CHASE_NEAR: f64 = 0.5;
    /// Traffic budget per player per second. Above it, an overloaded load
    /// generator is the server's doing, so the step fails instead of voiding.
    const BUDGET_BYTES: f64 = 100_000.0;
    const BUDGET_DGRAMS: f64 = 100.0;
}

fn ratio(a: u64, b: u64) -> f64 {
    if b == 0 {
        0.0
    } else {
        a as f64 / b as f64
    }
}

#[derive(PartialEq)]
enum Verdict {
    Pass,
    Fail,
    /// the load generator itself was overloaded: the step says nothing about the server
    Void,
}

/// Evaluate a window. Returns (verdict, list of failures, json).
fn evaluate(w: &M, players: usize, window_secs: f64) -> (Verdict, Vec<String>, String) {
    let mut fails = Vec::new();
    let g = |c: C| w.get(c);
    let slots = g(C::tick_slots);
    let p50 = w.tick_lat.pct(0.50);
    let p95 = w.tick_lat.pct(0.95);
    let p99 = w.tick_lat.pct(0.99);
    if w.tick_lat.count() == 0 {
        fails.push("no ticks received".into());
    }
    if p95 >= Limits::TICK_P95 {
        fails.push(format!("tick p95 {p95:.0}ms"));
    }
    if p99 >= Limits::TICK_P99 {
        fails.push(format!("tick p99 {p99:.0}ms"));
    }
    let in95 = w.input_lat.pct(0.95);
    let in99 = w.input_lat.pct(0.99);
    if w.input_lat.count() >= 200 {
        if in95 >= Limits::INPUT_P95 {
            fails.push(format!("input latency p95 {in95:.0}ms"));
        }
        if in99 >= Limits::INPUT_P99 {
            fails.push(format!("input latency p99 {in99:.0}ms"));
        }
    }
    // ticks a connected bot should have received but didn't (silent connections count)
    let missed = ratio(g(C::missed_ticks).max(slots.saturating_sub(g(C::ticks))), slots.max(1));
    let drops = ratio(g(C::drops) + g(C::connect_fail), g(C::connects).max(w.welcomed));
    if missed + drops >= Limits::MISSED_PLUS_DROPS {
        fails.push(format!("missed ticks {:.2}% + dropped connections {:.2}%", missed * 100.0, drops * 100.0));
    }
    if (w.welcomed as f64) < Limits::POPULATION * players as f64 {
        fails.push(format!("only {} of {players} players connected", w.welcomed));
    }
    if (slots as f64) < Limits::TICK_COVERAGE * players as f64 * 20.0 * window_secs {
        fails.push(format!("tick coverage {slots} slots"));
    }
    if g(C::proto_violations) > 0 {
        fails.push(format!("protocol violations {}", g(C::proto_violations)));
    }
    let vis_n = g(C::vis_near) + g(C::vis_far);
    let vis = 1.0 - ratio(g(C::vis_near_fail) + g(C::vis_far_fail), vis_n);
    if vis < Limits::VIS {
        fails.push(format!(
            "visibility {:.3}% (near fail {}/{}, far fail {}/{})",
            vis * 100.0,
            g(C::vis_near_fail),
            g(C::vis_near),
            g(C::vis_far_fail),
            g(C::vis_far)
        ));
    }
    let over = ratio(g(C::over_fail), g(C::over_checks));
    if over > Limits::OVER {
        fails.push(format!("over-sharing {:.3}%", over * 100.0));
    }
    let exact: &[(&str, C, C)] = &[
        ("positions", C::pos_fail, C::pos_checks),
        ("movement", C::move_fail, C::move_checks),
        ("move acks", C::move_ack_fail, C::move_acks),
        ("hotspot position", C::hotspot_fail, C::hotspot_checks),
        ("hotspot announcements", C::hotspot_missing, C::hotspot_due),
        ("USE balance", C::ledger_fail, C::uses),
        ("USE answered late", C::use_late, C::uses),
        ("USE unanswered", C::use_noreply, C::uses),
        ("too-early USE accepted", C::probe_fail, C::probes),
        ("layer switches", C::layer_fail, C::layer_checks),
        ("terrain", C::terrain_fail, C::terrain_checks),
        ("illegal LAYER accepted", C::layer_probe_fail, C::layer_probes),
        ("wrong LAYER reject reason", C::layer_reason_fail, C::layer_probes),
        ("locked LAYER accepted", C::lock_fail, C::lock_probes),
    ];
    for (name, f, n) in exact {
        let r = ratio(g(*f), g(*n).max(1));
        if r > Limits::EXACT && g(*f) > 1 {
            fails.push(format!("{name} {}/{}", g(*f), g(*n)));
        }
    }
    let rej = ratio(g(C::unexpected_rejects), g(C::uses) + g(C::move_acks) / 20);
    if rej > Limits::UNEXPECTED_REJECTS && g(C::unexpected_rejects) > 2 {
        fails.push(format!("legal actions rejected {:.2}%", rej * 100.0));
    }
    // the action has to actually work
    let bot_minutes = slots as f64 / 1200.0;
    if bot_minutes > 10.0 && (g(C::uses) as f64) < Limits::USES_PER_BOT_MIN * bot_minutes {
        fails.push(format!("only {:.2} USE answers per player-minute", g(C::uses) as f64 / bot_minutes));
    }
    let lt = ratio(g(C::login_timeouts), g(C::connects));
    if lt > Limits::LOGIN_TIMEOUTS && g(C::login_timeouts) > 1 {
        fails.push(format!("login timeouts {:.2}%", lt * 100.0));
    }
    let bpps = if slots > 0 { g(C::bytes_in) as f64 / (slots as f64 / 20.0) } else { 0.0 };
    let slow = ratio(g(C::loop_slow), g(C::loop_iters));
    let dpps = if slots > 0 { g(C::dgrams_in) as f64 / (slots as f64 / 20.0) } else { 0.0 };
    let over_budget = bpps > Limits::BUDGET_BYTES || dpps > Limits::BUDGET_DGRAMS;
    if over_budget && slow > Limits::LOOP_SLOW {
        fails.push(format!("over traffic budget: {:.0} KB and {dpps:.0} datagrams per player-second", bpps / 1000.0));
    }
    let verdict = if slow > Limits::LOOP_SLOW && !over_budget {
        fails.insert(0, format!("VOID: load generator overloaded ({:.1}% slow loop iterations)", slow * 100.0));
        Verdict::Void
    } else if fails.is_empty() {
        Verdict::Pass
    } else {
        Verdict::Fail
    };
    let json = format!(
        "{{\"players\":{players},\"verdict\":\"{}\",\"tick_p50\":{p50},\"tick_p95\":{p95},\"tick_p99\":{p99},\"input_p95\":{in95},\"input_p99\":{in99},\"missed\":{missed},\"drops\":{drops},\"visibility\":{vis},\"bytes_per_player_s\":{bpps:.0},\"counters\":{{{}}},\"failures\":[{}]}}",
        match verdict {
            Verdict::Pass => "pass",
            Verdict::Fail => "fail",
            Verdict::Void => "void",
        },
        metrics::COUNTER_NAMES.iter().enumerate().map(|(i, n)| format!("\"{n}\":{}", w.c[i])).collect::<Vec<_>>().join(","),
        fails.iter().map(|f| format!("{f:?}")).collect::<Vec<_>>().join(",")
    );
    (verdict, fails, json)
}

/// Run-wide odds test: USE outcomes within 5 sigma of data/core.json.
/// Returns (ok, conclusive, notes).
fn odds_report(t: &M) -> (bool, bool, Vec<String>) {
    let c = tide::core::core();
    let mut fails = Vec::new();
    let n: u64 = t.outcomes.iter().sum();
    if n < 1000 {
        return (true, false, vec![format!("USE odds untested ({n} samples)")]);
    }
    let total = c.total_weight() as f64;
    for (i, o) in c.use_.outcomes.iter().enumerate() {
        let p = o.weight as f64 / total;
        let e = n as f64 * p;
        let seen = t.outcomes[i] as f64;
        let z = (seen - e) / (e * (1.0 - p)).sqrt().max(1.0);
        if z.abs() > 5.0 {
            fails.push(format!("USE outcome {} seen {seen} expected {e:.0}", o.name));
        }
    }
    (fails.is_empty(), true, fails)
}

fn main() {
    check_args();
    std::panic::set_hook(Box::new(|info| {
        eprintln!("tide-bot crashed: {info}. RUN INVALID");
        std::process::exit(2);
    }));
    let host: String = arg("--host", "127.0.0.1".to_string());
    let port: u16 = arg("--port", 7000);
    let nports: u16 = arg("--ports", 16);
    let seed: u64 = arg("--seed", 1);
    let threads: usize = arg("--threads", std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4));
    let mode: String = arg("--mode", "ramp".to_string());
    // check = a short instant-warmup hold that prints a pass/fail checklist
    let check = mode == "check";
    let mode = if check { "hold".to_string() } else { mode };
    let start: usize = arg("--start", 1000);
    let step: usize = arg("--step", 1000);
    let step_secs: u64 = arg("--step-secs", 60);
    let window: u64 = arg("--window", 45);
    let max: usize = arg("--max", 1_000_000);
    // after the first failing step, drop this many players and judge once more (0 = off)
    let half: usize = arg("--half", 500);
    let count: usize = arg("--count", if check { 200 } else { 1000 });
    let secs: u64 = arg("--secs", if check { 120 } else { 300 });
    let churn: f64 = arg("--churn", 0.01);
    let warmup: String = arg("--warmup", if check { "instant" } else { "ramp" }.to_string());
    let instant = mode == "hold" && warmup == "instant";
    let out: String = arg("--out", String::new());
    let udp = arg("--transport", "udp".to_string()) == "udp";
    let bot_seed: u64 = arg("--bot-seed", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos() as u64);
    let terrain: String = arg("--terrain", String::new());

    // The terrain map: the bots check it against the core map rules before
    // anything else, since a map decides where crowds can stand.
    let map = if terrain.is_empty() || terrain == "none" {
        Ok(tide::map::TerrainMap::open())
    } else {
        tide::map::TerrainMap::load(&terrain).map_err(|e| vec![e])
    };
    let (map, map_note) = match map.and_then(|m| m.validate().map(|s| (m, s))) {
        Ok((m, s)) => {
            let what = if terrain.is_empty() || terrain == "none" { "no map: open world".to_string() } else { terrain.clone() };
            let locked = if m.free & ((1u8 << s.layers) - 1) != (1u8 << s.layers) - 1 { format!(", free layers {:X}, hotspot layers {:X}", m.free, m.hot) } else { String::new() };
            let note = format!("{what} ({} layer{}{locked}, {:.1}% blocked, connected)", s.layers, if s.layers == 1 { "" } else { "s" }, 100.0 * s.blocked_share());
            (m, note)
        }
        Err(errs) => {
            eprintln!("terrain map invalid: {}", errs.join("; "));
            if check {
                eprintln!();
                eprintln!("CONFORMANCE CHECK");
                eprintln!("  {:<8} {:<26} {}", "FAIL", "terrain map valid", errs.join("; "));
                eprintln!("NOT CONFORMANT: the terrain map breaks the core map rules (docs/CORE.md -> Terrain).");
                std::process::exit(1);
            }
            eprintln!("RUN INVALID: the terrain map breaks the core map rules");
            std::process::exit(2);
        }
    };
    eprintln!("terrain: {map_note}");
    let nav = nav::Nav::new(map, seed, bot_seed);

    let mut addrs: Vec<SocketAddr> = Vec::new();
    for p in port..port + nports {
        if let Ok(mut it) = format!("{host}:{p}").to_socket_addrs() {
            if let Some(a) = it.next() {
                addrs.push(a);
            }
        }
    }
    assert!(!addrs.is_empty(), "no server address");

    let stop = Arc::new(AtomicBool::new(false));
    let ids = Arc::new(Mutex::new(std::collections::HashSet::new()));
    let mut targets = Vec::new();
    let mut outs = Vec::new();
    let mut beats = Vec::new();
    let mut joins = Vec::new();
    let per_shard_rate = |n: usize| (n / threads / (step_secs as usize / 2).max(1)).max(25);
    let rate = if instant { (count / threads / 20).max(25) } else { per_shard_rate(step.max(start)) };
    for i in 0..threads {
        let target = Arc::new(AtomicUsize::new(0));
        let out = Arc::new(Mutex::new(M::default()));
        let beat = Arc::new(AtomicU64::new(0));
        targets.push(target.clone());
        outs.push(out.clone());
        beats.push(beat.clone());
        let cfg = shard::ShardCfg {
            id: i,
            addrs: addrs.clone(),
            seed,
            bot_seed,
            target,
            out,
            beat,
            stop: stop.clone(),
            churn_per_min: churn,
            connect_per_sec: rate,
            udp,
            nav: nav.clone(),
            ids: ids.clone(),
        };
        joins.push(std::thread::Builder::new().name(format!("shard-{i}")).spawn(move || shard::run(cfg)).unwrap());
    }
    // watchdog: a stalled shard would silently stop contributing numbers
    {
        let beats = beats.clone();
        std::thread::spawn(move || {
            let mut last: Vec<(u64, Instant)> = beats.iter().map(|b| (b.load(Ordering::Relaxed), Instant::now())).collect();
            loop {
                std::thread::sleep(Duration::from_secs(1));
                for (i, b) in beats.iter().enumerate() {
                    let v = b.load(Ordering::Relaxed);
                    if v != last[i].0 {
                        last[i] = (v, Instant::now());
                    } else if last[i].1.elapsed() > Duration::from_secs(5) {
                        eprintln!("load generator shard {i} stalled: RUN VOID");
                        std::process::exit(3);
                    }
                }
            }
        });
    }
    let set_total = |n: usize| {
        for (i, t) in targets.iter().enumerate() {
            let share = n / threads + if i < n % threads { 1 } else { 0 };
            t.store(share, Ordering::Relaxed);
        }
    };
    let snapshot = || {
        let mut m = M::default();
        for o in &outs {
            m.merge(&o.lock().unwrap());
        }
        m
    };

    eprintln!("tide-bot: {threads} shards -> {host}:{port}..{} | mode {} | seed {seed}", port + nports - 1, if check { "check" } else { mode.as_str() });
    let mut steps_json = Vec::new();
    let mut best_pass: usize = 0;
    let mut void = false;
    let mut hold_window: Option<(M, f64)> = None;
    let t_start = Instant::now();

    if mode == "hold" {
        if !instant {
            // warm up exactly like the ramp, without judging the steps
            let mut n = start.min(count);
            loop {
                set_total(n);
                eprintln!("  warmup: {n} players");
                if n >= count {
                    break;
                }
                std::thread::sleep(Duration::from_secs(step_secs));
                n = (n + step).min(count);
            }
        }
        set_total(count);
        let t_join = Instant::now();
        let mut next_note = Duration::from_secs(10);
        loop {
            std::thread::sleep(Duration::from_secs(1));
            let m = snapshot();
            if m.welcomed as usize >= count * 99 / 100 {
                break;
            }
            let waited = t_join.elapsed();
            if waited >= next_note {
                next_note += Duration::from_secs(10);
                eprintln!(
                    "  waiting for players: {} of {count} welcomed after {}s ({} protocol violations so far)",
                    m.welcomed,
                    waited.as_secs(),
                    m.get(C::proto_violations)
                );
            }
            if check && m.welcomed == 0 && waited > Duration::from_secs(30) {
                eprintln!();
                eprintln!("CONFORMANCE CHECK");
                eprintln!("  {:<8} {:<26} no bot got a WELCOME within 30 s", "FAIL", "join");
                eprintln!(
                    "NOT CONFORMANT: nothing answered HELLO on {transport} {host}:{port}..{}. Is the server running with HOTSPOT_SEED and PORT={port}, on {transport}, and answering HELLO with WELCOME? (any protocol violations are printed above)",
                    port + nports - 1,
                    transport = if udp { "UDP" } else { "TCP" }
                );
                std::process::exit(1);
            }
            // a check always goes on to judge after 60 s (the population check then reports who never joined)
            if (check && waited > Duration::from_secs(60)) || t_start.elapsed() > Duration::from_secs(600 + (count / step.max(1)) as u64 * step_secs) {
                eprintln!("  only {} of {count} players welcomed; judging anyway", m.welcomed);
                break;
            }
        }
        std::thread::sleep(Duration::from_secs(10));
        let a = snapshot();
        let t_a = Instant::now();
        let mut next_print = Instant::now() + Duration::from_secs(30);
        let end = Instant::now() + Duration::from_secs(secs);
        // per hotspot period: how much of the chasing crowd reached it (sampled 1 s before the jump)
        let mut chase_seen = (a.get(C::chase_n), a.get(C::chase_in), a.get(C::chase_near));
        let mut chase_prev = chase_seen;
        while Instant::now() < end {
            std::thread::sleep(Duration::from_secs(1));
            let now_m = snapshot();
            let cur = (now_m.get(C::chase_n), now_m.get(C::chase_in), now_m.get(C::chase_near));
            if cur != chase_seen && cur == chase_prev {
                let (n, i, near) = (cur.0 - chase_seen.0, cur.1 - chase_seen.1, cur.2 - chase_seen.2);
                eprintln!(
                    "  hotspot period: {i} of {n} chasers inside the radius ({:.0}%), {near} within 1.5 radii where they aim ({:.0}%)",
                    100.0 * ratio(i, n),
                    100.0 * ratio(near, n)
                );
                chase_seen = cur;
            }
            chase_prev = cur;
            if Instant::now() >= next_print {
                next_print += Duration::from_secs(30);
                let w = snapshot().minus(&a);
                let (v, fails, _) = evaluate(&w, count, t_a.elapsed().as_secs_f64());
                eprintln!("  .. {} so far: {}", label(&v), fails.join("; "));
            }
        }
        let w = snapshot().minus(&a);
        let (mut v, mut fails, json) = evaluate(&w, count, t_a.elapsed().as_secs_f64());
        // the crowd has to form: terrain may not keep the chasers from following the
        // hotspot (docs/CORE.md -> Terrain, rule 6). Not in a check, where bots are new.
        let (cn, cnear) = (w.get(C::chase_n), w.get(C::chase_near));
        if !check && cn > 0 && ratio(cnear, cn) < Limits::CHASE_NEAR {
            fails.push(format!("only {:.0}% of chasers reached the hotspot (need {:.0}%)", 100.0 * ratio(cnear, cn), 100.0 * Limits::CHASE_NEAR));
            if v != Verdict::Void {
                v = Verdict::Fail;
            }
        }
        print_line(count, &w, &v, &fails);
        steps_json.push(json);
        hold_window = Some((w, t_a.elapsed().as_secs_f64()));
        match v {
            Verdict::Pass => best_pass = count,
            Verdict::Void => void = true,
            Verdict::Fail => {}
        }
    } else {
        let mut n = start;
        while n <= max {
            set_total(n);
            let step_start = Instant::now();
            std::thread::sleep(Duration::from_secs(step_secs.saturating_sub(window)));
            let a = snapshot();
            let t_a = Instant::now();
            std::thread::sleep(Duration::from_secs(step_secs).saturating_sub(step_start.elapsed()));
            let w = snapshot().minus(&a);
            let (v, fails, json) = evaluate(&w, n, t_a.elapsed().as_secs_f64());
            print_line(n, &w, &v, &fails);
            steps_json.push(json);
            match v {
                Verdict::Pass => best_pass = n,
                Verdict::Fail => {
                    // half step: a server between two steps gets credit for it
                    if half > 0 && half < step && best_pass + step == n {
                        let m = n - step + half;
                        set_total(m);
                        let step_start = Instant::now();
                        std::thread::sleep(Duration::from_secs(step_secs.saturating_sub(window)));
                        let a = snapshot();
                        let t_a = Instant::now();
                        std::thread::sleep(Duration::from_secs(step_secs).saturating_sub(step_start.elapsed()));
                        let w = snapshot().minus(&a);
                        let (v, fails, json) = evaluate(&w, m, t_a.elapsed().as_secs_f64());
                        print_line(m, &w, &v, &fails);
                        steps_json.push(json);
                        match v {
                            Verdict::Pass => best_pass = m,
                            Verdict::Void => void = true,
                            Verdict::Fail => {}
                        }
                    }
                    break;
                }
                Verdict::Void => {
                    void = true;
                    break;
                }
            }
            n += step;
        }
    }
    let total = snapshot();
    let (odds_ok, conclusive, odds_notes) = odds_report(&total);
    eprintln!(
        "odds over the whole run: {} {}",
        if !odds_ok { "FAIL" } else if conclusive { "PASS" } else { "INCONCLUSIVE" },
        odds_notes.join("; ")
    );
    let valid = odds_ok && (conclusive || mode != "hold");
    if check {
        let conformant = match &hold_window {
            Some((w, secs)) => checklist(w, count, *secs, odds_ok, conclusive, &odds_notes, &map_note, nav.lock.is_some().then(|| (total.get(C::lock_probes), total.get(C::lock_fail)))),
            None => false,
        };
        stop.store(true, Ordering::Relaxed);
        if void {
            eprintln!("(the load generator itself fell behind: close other programs and rerun)");
        }
        std::process::exit(if conformant { 0 } else { 1 });
    }
    if void {
        eprintln!("the load generator was overloaded during the last step: add load-generator capacity and rerun that step");
    }
    let score = if valid { best_pass } else { 0 };
    if !valid {
        eprintln!("RUN INVALID: {}", if !odds_ok { "odds test failed" } else { "not enough samples for the odds test" });
    }
    let bpps = if total.get(C::tick_slots) > 0 { total.get(C::bytes_in) as f64 / (total.get(C::tick_slots) as f64 / 20.0) } else { 0.0 };
    eprintln!("SCORE (highest passing step): {score} players | tie-break: {bpps:.0} bytes/player/s");
    if !out.is_empty() {
        let json = format!(
            "{{\"mode\":{mode:?},\"score\":{score},\"valid\":{valid},\"void\":{void},\"bytes_per_player_s\":{bpps:.0},\"odds_pass\":{odds_ok},\"odds_conclusive\":{conclusive},\"odds_notes\":[{}],\"steps\":[{}]}}",
            odds_notes.iter().map(|f| format!("{f:?}")).collect::<Vec<_>>().join(","),
            steps_json.join(",")
        );
        if let Some(dir) = std::path::Path::new(&out).parent().filter(|d| !d.as_os_str().is_empty()) {
            let _ = std::fs::create_dir_all(dir);
        }
        match std::fs::write(&out, json) {
            Ok(()) => eprintln!("report written to {out}"),
            Err(e) => eprintln!("could not write the report to {out}: {e}"),
        }
    }
    stop.store(true, Ordering::Relaxed);
    for j in joins {
        let _ = j.join();
    }
    if !valid {
        std::process::exit(2);
    }
}

/// The conformance checklist: every core check, its sample count, and pass /
/// fail. A check that never ran counts as a failure, so a silent server can't
/// pass. Returns true when everything passed.
fn checklist(w: &M, players: usize, secs: f64, odds_ok: bool, odds_conclusive: bool, odds_notes: &[String], map_note: &str, locks: Option<(u64, u64)>) -> bool {
    let g = |c: C| w.get(c);
    let slots = g(C::tick_slots);
    let mut rows: Vec<(Option<bool>, String, String)> = Vec::new();
    let mut row = |ok: Option<bool>, name: &str, detail: String| rows.push((ok, name.to_string(), detail));
    let need = |n: u64, ok: bool| if n == 0 { None } else { Some(ok) };
    // the map was checked at startup (an invalid one never gets this far)
    row(Some(true), "terrain map valid", map_note.to_string());
    // rate-style checks (same limits as a scored run)
    row(Some(w.welcomed as f64 >= Limits::POPULATION * players as f64), "players connected", format!("{} of {players} (need 99%)", w.welcomed));
    let (p95, p99) = (w.tick_lat.pct(0.95), w.tick_lat.pct(0.99));
    row(need(w.tick_lat.count() as u64, p95 < Limits::TICK_P95 && p99 < Limits::TICK_P99), "tick timing", format!("jitter p95 {p95:.0} ms, p99 {p99:.0} ms (limits {:.0} / {:.0})", Limits::TICK_P95, Limits::TICK_P99));
    let cov = slots as f64 / (players as f64 * 20.0 * secs).max(1.0);
    row(need(slots, cov >= Limits::TICK_COVERAGE), "20 ticks a second", format!("{:.0}% of expected tick slots", cov * 100.0));
    let missed = ratio(g(C::missed_ticks).max(slots.saturating_sub(g(C::ticks))), slots.max(1));
    let drops = ratio(g(C::drops) + g(C::connect_fail), g(C::connects).max(w.welcomed));
    row(need(slots, missed + drops < Limits::MISSED_PLUS_DROPS), "missed ticks + drops", format!("{:.2}% + {:.2}%", missed * 100.0, drops * 100.0));
    let (i95, i99) = (w.input_lat.pct(0.95), w.input_lat.pct(0.99));
    row(need(w.input_lat.count() as u64, i95 < Limits::INPUT_P95 && i99 < Limits::INPUT_P99), "input latency", format!("p95 {i95:.0} ms, p99 {i99:.0} ms ({} samples)", w.input_lat.count()));
    let vis_n = g(C::vis_near) + g(C::vis_far);
    let vis_f = g(C::vis_near_fail) + g(C::vis_far_fail);
    row(need(vis_n, 1.0 - ratio(vis_f, vis_n) >= Limits::VIS), "visibility", format!("near {}/{} missed, far {}/{} missed", g(C::vis_near_fail), g(C::vis_near), g(C::vis_far_fail), g(C::vis_far)));
    row(need(g(C::over_checks), ratio(g(C::over_fail), g(C::over_checks)) <= Limits::OVER), "nobody beyond 155 units", format!("{} of {} records too far", g(C::over_fail), g(C::over_checks)));
    // exact checks
    let exact: &[(&str, C, C)] = &[
        ("positions exact", C::pos_fail, C::pos_checks),
        ("movement exact", C::move_fail, C::move_checks),
        ("move acks", C::move_ack_fail, C::move_acks),
        ("hotspot position", C::hotspot_fail, C::hotspot_checks),
        ("hotspot announced", C::hotspot_missing, C::hotspot_due),
        ("USE balances exact", C::ledger_fail, C::uses),
        ("USE answered in 2 ticks", C::use_late, C::uses),
        ("USE answered within 2 s", C::use_noreply, C::uses),
        ("too-early USE rejected", C::probe_fail, C::probes),
        ("layer switches exact", C::layer_fail, C::layer_checks),
        ("terrain respected", C::terrain_fail, C::terrain_checks),
        ("illegal LAYER rejected", C::layer_probe_fail, C::layer_probes),
        ("LAYER reject reasons", C::layer_reason_fail, C::layer_probes),
    ];
    for (name, f, n) in exact {
        let ok = ratio(g(*f), g(*n).max(1)) <= Limits::EXACT || g(*f) <= 1;
        row(need(g(*n), ok), name, format!("{} wrong of {}", g(*f), g(*n)));
    }
    // a map that locks layers: bots walk to cells that allow a locked layer and ask
    // for it. Counted over the whole run: testers often get there before the window.
    if let Some((n, f)) = locks {
        let detail = if n == 0 { "no bot reached a cell that allows a locked layer".to_string() } else { format!("{f} accepted or wrong reason of {n} (want REJECT 17)") };
        row(need(n, f == 0), "locked LAYER rejected (17)", detail);
    }
    let rej = ratio(g(C::unexpected_rejects), g(C::uses) + g(C::move_acks) / 20);
    row(Some(rej <= Limits::UNEXPECTED_REJECTS || g(C::unexpected_rejects) <= 2), "legal actions accepted", format!("{} wrongly rejected", g(C::unexpected_rejects)));
    row(Some(g(C::proto_violations) == 0), "valid frames and datagrams", format!("{} violations", g(C::proto_violations)));
    let odds = if !odds_conclusive { None } else { Some(odds_ok) };
    row(odds, "USE odds within 5 sigma", if odds_notes.is_empty() { "matches data/core.json".into() } else { odds_notes.join("; ") });

    eprintln!();
    eprintln!("CONFORMANCE CHECK: {players} players for {secs:.0} s");
    let mut bad = 0;
    for (ok, name, detail) in &rows {
        let mark = match ok {
            Some(true) => "PASS",
            Some(false) => "FAIL",
            None => "NOT RUN",
        };
        if *ok != Some(true) {
            bad += 1;
        }
        eprintln!("  {mark:<8} {name:<26} {detail}");
    }
    if bad == 0 {
        eprintln!("CONFORMANT: every core check passed. Next step: a ramp on the official box.");
    } else {
        eprintln!("NOT CONFORMANT: {bad} check(s) failed or never ran (NOT RUN means the server never gave the bots a chance to check it).");
    }
    bad == 0
}

fn label(v: &Verdict) -> &'static str {
    match v {
        Verdict::Pass => "PASS",
        Verdict::Fail => "FAIL",
        Verdict::Void => "VOID",
    }
}

fn print_line(n: usize, w: &M, v: &Verdict, fails: &[String]) {
    let vis_n = w.get(C::vis_near) + w.get(C::vis_far);
    let vis_f = w.get(C::vis_near_fail) + w.get(C::vis_far_fail);
    eprintln!(
        "{:>7} players | {} | tick jitter p50 {:.0} p95 {:.0} p99 {:.0} ms | input p95 {:.0} ms | vis {:.3}% ({} checks) | moves {} uses {} | chasers at the hotspot {:.0}% | {}",
        n,
        label(v),
        w.tick_lat.pct(0.5),
        w.tick_lat.pct(0.95),
        w.tick_lat.pct(0.99),
        w.input_lat.pct(0.95),
        if vis_n == 0 { 100.0 } else { 100.0 * (1.0 - vis_f as f64 / vis_n as f64) },
        vis_n,
        w.get(C::move_checks),
        w.get(C::uses),
        100.0 * ratio(w.get(C::chase_in), w.get(C::chase_n)),
        fails.join("; ")
    );
}
