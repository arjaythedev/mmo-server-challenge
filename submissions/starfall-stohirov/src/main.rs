//! Starfall Meadow server.
//!
//! Env / flags:
//!   HOTSPOT_SEED   u64 seed for the core hotspot path (default 1)
//!   PORT / --port  first UDP port (default 7000); listens on PORT..PORT+15
//!   --ports N      how many ports (16)
//!   --bind ADDR    (0.0.0.0)
//!   --workers N    fan-out threads including the tick thread (default: all CPUs)
//!   --rx N         receive threads (default 2)
//!   --keep R       leave radius, 150..155 (default 150)
//!   --pin          pin fan-out threads to CPUs
//!   --quiet        no periodic stats line

mod core;
mod fan;
mod game;
mod net;
mod pool;
mod tx;
mod world;

use std::sync::atomic::Ordering::Relaxed;
use std::time::{Duration, Instant};

fn arg(name: &str) -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned())
}
fn flag(name: &str) -> bool {
    std::env::args().any(|a| a == name)
}

fn main() {
    let cpus = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    let seed: u64 = std::env::var("HOTSPOT_SEED").ok().and_then(|s| s.trim().parse().ok()).unwrap_or(1);
    let port: u16 = arg("--port").or_else(|| std::env::var("PORT").ok()).and_then(|s| s.trim().parse().ok()).unwrap_or(7000);
    let nports: u16 = arg("--ports").and_then(|s| s.parse().ok()).unwrap_or(16);
    let bind = arg("--bind").unwrap_or_else(|| "0.0.0.0".into());
    let workers: usize = arg("--workers").and_then(|s| s.parse().ok()).unwrap_or(cpus);
    let nrx: usize = arg("--rx").and_then(|s| s.parse().ok()).unwrap_or(2);
    let keep: f32 = arg("--keep").and_then(|s| s.parse().ok()).unwrap_or(150.0);
    let quiet = flag("--quiet");

    raise_fd_limit();
    let net = match net::Net::bind(&bind, port, nports, nrx) {
        Ok(n) => n,
        Err(e) => {
            eprintln!("starfall: can't bind UDP {bind}:{port}..{}: {e}", port + nports - 1);
            std::process::exit(1);
        }
    };
    net::spawn_rx(&net);
    let pool = pool::Pool::new(workers, flag("--pin"));
    let mut w = world::World::new(seed, keep, workers);
    eprintln!(
        "starfall: udp {bind}:{port}..{} | {} fan-out threads, {} rx threads | hotspot seed {seed} | keep radius {}",
        port + nports - 1,
        pool.size(),
        net.nrx,
        w.keep
    );

    let tick = Duration::from_millis(core::TICK_MS);
    let mut start = Instant::now();
    let mut acc = world::Timing::default();
    let (mut worst, mut late, mut n) = (Duration::ZERO, 0u64, 0u32);
    let mut last = Instant::now();
    let mut last_out = (0u64, 0u64, 0u64, 0u64);
    loop {
        let due = start + tick * w.tick;
        let now = Instant::now();
        if due > now {
            std::thread::sleep(due - now);
        } else if now - due > Duration::from_secs(1) {
            // hopelessly behind: restart the schedule rather than burst
            start += now - due;
            late += 1;
        }
        let t = w.step(&net, &pool);
        let total = t.input + t.sim + t.grid + t.fan;
        acc.input += t.input;
        acc.sim += t.sim;
        acc.grid += t.grid;
        acc.fan += t.fan;
        worst = worst.max(total);
        if total > tick {
            late += 1;
        }
        n += 1;
        if last.elapsed() >= Duration::from_secs(5) {
            let secs = last.elapsed().as_secs_f64();
            let s = &net.stats;
            let out = (s.bytes_out.load(Relaxed), s.dgrams_out.load(Relaxed), s.bytes_in.load(Relaxed), s.dgrams_in.load(Relaxed));
            let d = |a: u64, b: u64| (a - b) as f64 / secs;
            let online = w.online.max(1) as f64;
            if !quiet {
                let ms = |x: Duration| x.as_secs_f64() * 1e3 / n as f64;
                eprintln!(
                    "tick {} | online {} | in {:.2} sim {:.2} grid {:.2} fan {:.2} ms (worst {:.1}, late {}) | out {:.1} MB/s {:.0}k pps ({:.0} B/player/s) | in {:.0}k pps | rec/s {:.1}M enter/s {:.0} leave/s {:.0} | conns +{} -{} | kicks idle {} slow {} proto {} | tx drops {}",
                    w.tick,
                    w.online,
                    ms(acc.input),
                    ms(acc.sim),
                    ms(acc.grid),
                    ms(acc.fan),
                    worst.as_secs_f64() * 1e3,
                    late,
                    d(out.0, last_out.0) / 1e6,
                    d(out.1, last_out.1) / 1e3,
                    d(out.0, last_out.0) / online,
                    d(out.3, last_out.3) / 1e3,
                    w.stats.recs as f64 / secs / 1e6,
                    w.stats.enters as f64 / secs,
                    w.stats.leaves as f64 / secs,
                    s.accepted.load(Relaxed),
                    s.closed.load(Relaxed),
                    w.stats.kicked_idle,
                    w.stats.kicked_slow,
                    w.stats.kicked_proto,
                    s.tx_drops.load(Relaxed),
                );
            }
            w.stats.recs = 0;
            w.stats.enters = 0;
            w.stats.leaves = 0;
            last_out = out;
            acc = world::Timing::default();
            worst = Duration::ZERO;
            late = 0;
            n = 0;
            last = Instant::now();
        }
    }
}

/// Raise the soft fd limit to the hard limit.
fn raise_fd_limit() {
    unsafe {
        let mut r: libc::rlimit = std::mem::zeroed();
        if libc::getrlimit(libc::RLIMIT_NOFILE, &mut r) == 0 && r.rlim_cur < r.rlim_max {
            r.rlim_cur = r.rlim_max;
            libc::setrlimit(libc::RLIMIT_NOFILE, &r);
        }
    }
}
