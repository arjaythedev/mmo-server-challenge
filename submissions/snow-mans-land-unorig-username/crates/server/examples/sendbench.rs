//! Offline send-phase benchmark: the production per-worker send path (vis, packer, net through
//! `bench::Bench`) on a scripted crowd, timed per worker tick. From the entry folder:
//!
//!   SML_TARGET=<volume> dev/run.sh cargo run --release --example sendbench -- [flags]
//!
//! Flags: --players N (15000) --shape stand|transit|peak (stand) --ticks T (200) --warmup K (20) --workers W (8)
//! --runs R (3) --seed S (1) --no-send (skip the sendmmsg syscalls).
//!
//! The crowd: 40% wanderers heading for uniform points on the map; 20% standers inside the 200-radius
//! ring around P; 40% chasers, within 300 of P (`stand`) or strung along a 3,000-unit diagonal path from P
//! in 4 lanes 30 units apart (`transit`). `peak` is `transit` with 35% wanderers and 25% standers, which
//! at 20k gives about the records and datagrams per tick of the measured 2.0M pkt/s hotspot transit
//! (beee18d, seed 678722917 k=21). Everyone moves 5 units a tick toward a target and draws a new
//! one on arrival; a transit chaser at the path's end re-enters at its start.

use snow_mans_land_server::bench::Bench;
use std::f32::consts::{FRAC_1_SQRT_2, TAU};
use tide::rng::SplitMix64;

const P: (f32, f32) = (5000.0, 5000.0);
const PATH: f32 = 3000.0;
const LANES: [f32; 4] = [-45.0, -15.0, 15.0, 45.0];
const SPEED: f32 = 5.0;

#[derive(Clone, Copy)]
enum Kind {
    Wander,
    Stand,
    Chase,
    /// A transit chaser: its lane's offset from the path.
    Lane(f32),
}

fn disk(rng: &mut SplitMix64, r: f32) -> (f32, f32) {
    let (d, a) = (r * (rng.f64() as f32).sqrt(), TAU * rng.f64() as f32);
    (P.0 + d * a.cos(), P.1 + d * a.sin())
}

/// The point `along` units down the path, `off` units across it.
fn on_path(along: f32, off: f32) -> (f32, f32) {
    (P.0 + (along - off) * FRAC_1_SQRT_2, P.1 + (along + off) * FRAC_1_SQRT_2)
}

fn target(k: Kind, rng: &mut SplitMix64) -> (f32, f32) {
    match k {
        Kind::Wander => (rng.f64() as f32 * 10000.0, rng.f64() as f32 * 10000.0),
        Kind::Stand => disk(rng, 200.0),
        Kind::Chase => disk(rng, 300.0),
        Kind::Lane(off) => on_path(PATH, off),
    }
}

fn pct(v: &mut [u64], f: f64) -> u64 {
    v.sort_unstable();
    v[((v.len() - 1) as f64 * f) as usize]
}

/// One run's numbers: view, pack, flush and send p50/p99 (us per worker tick), then records, datagrams,
/// bytes and spans per tick (all workers), then `sendmmsg` errors in all.
fn run(n: usize, transit: bool, wander: f64, ticks: u32, warmup: u32, workers: usize, send: bool, seed: u64) -> [u64; 13] {
    let mut b = Bench::new(n, workers, send, seed).expect("bench sockets");
    let mut rng = SplitMix64(seed ^ 0x5EED);
    let p = b.players();
    let mut walk = vec![(Kind::Wander, (0.0, 0.0)); p.alive.len()];
    for s in (0..p.alive.len()).filter(|&s| p.alive[s]) {
        let u = rng.f64();
        let k = if u < wander {
            Kind::Wander
        } else if u < 0.6 {
            Kind::Stand
        } else if transit {
            Kind::Lane(LANES[rng.below(4) as usize] + rng.f64() as f32 * 6.0 - 3.0)
        } else {
            Kind::Chase
        };
        (p.x[s], p.y[s]) = match k {
            Kind::Lane(off) => on_path(rng.f64() as f32 * PATH, off),
            _ => target(k, &mut rng),
        };
        walk[s] = (k, target(k, &mut rng));
    }
    let (mut us, mut per_tick, mut errs) = (vec![Vec::new(); 4], vec![Vec::new(); 4], 0);
    for t in 0..warmup + ticks {
        let p = b.players();
        for s in (0..p.alive.len()).filter(|&s| p.alive[s]) {
            let (k, (tx, ty)) = walk[s];
            let (dx, dy) = (tx - p.x[s], ty - p.y[s]);
            let d = (dx * dx + dy * dy).sqrt();
            if d > SPEED {
                (p.x[s], p.y[s]) = ((p.x[s] + dx / d * SPEED).clamp(0.0, 10000.0), (p.y[s] + dy / d * SPEED).clamp(0.0, 10000.0));
            } else if let Kind::Lane(off) = k {
                (p.x[s], p.y[s]) = on_path(0.0, off);
            } else {
                (p.x[s], p.y[s]) = (tx, ty);
                walk[s].1 = target(k, &mut rng);
            }
        }
        let ws = b.tick(t);
        errs += ws.iter().map(|w| w.errs).sum::<u64>();
        if t < warmup {
            continue;
        }
        for w in &ws {
            let sp = w.split;
            for (i, ns) in [sp.view, sp.pack, sp.flush, sp.view + sp.pack + sp.flush].into_iter().enumerate() {
                us[i].push(ns / 1000);
            }
        }
        per_tick[0].push(ws.iter().map(|w| w.split.records).sum());
        per_tick[1].push(ws.iter().map(|w| w.dgrams).sum());
        per_tick[2].push(ws.iter().map(|w| w.bytes).sum());
        per_tick[3].push(ws.iter().map(|w| w.split.spans).sum());
    }
    let mut r = [0; 13];
    for (i, v) in us.iter_mut().enumerate() {
        (r[2 * i], r[2 * i + 1]) = (pct(v, 0.5), pct(v, 0.99));
    }
    for (i, v) in per_tick.iter().enumerate() {
        r[8 + i] = v.iter().sum::<u64>() / v.len() as u64;
    }
    r[12] = errs;
    r
}

fn main() {
    let (mut wander, mut shape) = (0.4, String::from("stand"));
    let (mut n, mut transit, mut ticks, mut warmup, mut workers, mut runs, mut seed, mut send) = (15000, false, 200, 20, 8, 3, 1, true);
    let mut args = std::env::args().skip(1);
    while let Some(flag) = args.next() {
        if flag == "--no-send" {
            send = false;
            continue;
        }
        let val = args.next().unwrap_or_else(|| panic!("{flag} needs a value"));
        let num = || val.parse::<u64>().unwrap_or_else(|_| panic!("bad value for {flag}: {val}"));
        match flag.as_str() {
            "--players" => n = num() as usize,
            "--shape" => {
                (transit, wander) = match val.as_str() { "stand" => (false, 0.4), "transit" => (true, 0.4), "peak" => (true, 0.35), _ => panic!("--shape stand|transit|peak") };
                shape = val.clone();
            }
            "--ticks" => ticks = num() as u32,
            "--warmup" => warmup = num() as u32,
            "--workers" => workers = num() as usize,
            "--runs" => runs = num() as usize,
            "--seed" => seed = num(),
            _ => panic!("unknown flag {flag}"),
        }
    }
    assert!(ticks > 0 && runs > 0 && workers > 0, "--ticks, --runs and --workers must be at least 1");
    println!(
        "sendbench players {n} shape {shape} workers {workers} ticks {ticks} warmup {warmup} seed {seed} {}",
        if send { "send to sink" } else { "no-send" }
    );
    let head = "us per worker tick p50/p99: view, pack, flush, send | per tick: records, datagrams, bytes, spans";
    println!("{head}");
    let all: Vec<[u64; 13]> = (0..runs).map(|i| {
        let r = run(n, transit, wander, ticks, warmup, workers, send, seed);
        println!("run {}: {}/{} {}/{} {}/{} {}/{} | {} {} {} {}", i + 1, r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10], r[11]);
        r
    }).collect();
    if all.iter().any(|r| r[12] > 0) {
        println!("WARNING: sendmmsg errors (EAGAIN or other) in {:?} runs' flush times", all.iter().map(|r| r[12]).collect::<Vec<_>>());
    }
    if all.iter().any(|r| r[8..12] != all[0][8..12]) {
        println!("WARNING: records, datagrams, bytes or spans differ between runs: the bench is not deterministic");
    }
    // per metric: the median over runs, and the run-to-run spread (max - min) as % of it
    let (med, spread): (Vec<u64>, Vec<String>) = (0..8)
        .map(|i| {
            let mut v: Vec<u64> = all.iter().map(|r| r[i]).collect();
            let m = pct(&mut v, 0.5);
            (m, format!("{:.0}%", 100.0 * (v[v.len() - 1] - v[0]) as f64 / m.max(1) as f64))
        })
        .unzip();
    println!("median: {}/{} {}/{} {}/{} {}/{} | {} {} {} {}", med[0], med[1], med[2], med[3], med[4], med[5], med[6], med[7], all[0][8], all[0][9], all[0][10], all[0][11]);
    println!("spread: {}", spread.join(" "));
    let pp = |v: u64| v as f64 / n as f64;
    println!(
        "per player per tick: {:.1} records, {:.2} datagrams, {:.0} bytes, {:.1} spans ({:.1} records per span)",
        pp(all[0][8]),
        pp(all[0][9]),
        pp(all[0][10]),
        pp(all[0][11]),
        all[0][8] as f64 / all[0][11].max(1) as f64
    );
    // p50 per worker tick times workers over records per tick: an estimate of the mean cost per record
    let per_rec = |us: u64| (us * 1000 * workers as u64) as f64 / all[0][8].max(1) as f64;
    println!(
        "p50 per worker tick: view {:.2} ms, pack {:.2} ms | per record: view {:.2} ns, pack {:.2} ns | {:.2}M pkt/s at 20 Hz",
        med[0] as f64 / 1000.0,
        med[2] as f64 / 1000.0,
        per_rec(med[0]),
        per_rec(med[2]),
        all[0][9] as f64 * 20.0 / 1e6
    );
}
