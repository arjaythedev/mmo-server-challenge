//! Lantern Wars server.
//!
//!   HOTSPOT_SEED   u64 seed for the core hotspot path (default 1)
//!   --port N       first UDP port (default PORT env, else 7000); binds N..N+16
//!   --workers N    network threads (env LW_WORKERS; default: one per vCPU, rounded
//!                  down to a power of two so the 16 sockets split evenly, at most 16)
//!   --terrain P    terrain map file (default: the open map)
//!
//! One coordinator thread runs the 20 Hz game tick (world.rs); network
//! workers own the sockets and do the per-player fan-out (net.rs).

mod net;
mod rules;
#[cfg(target_os = "linux")]
mod sys;
mod world;

use std::sync::atomic::Ordering::Relaxed;
use std::sync::Arc;
use std::time::{Duration, Instant};

const PORTS: u16 = 16;
const TICK: Duration = Duration::from_millis(50);

fn arg(name: &str) -> Option<String> {
    let a: Vec<String> = std::env::args().collect();
    a.iter().position(|x| x == name).and_then(|i| a.get(i + 1).cloned())
}

fn main() {
    let seed: u64 = std::env::var("HOTSPOT_SEED").ok().and_then(|s| s.parse().ok()).unwrap_or(1);
    let port: u16 = arg("--port").or(std::env::var("PORT").ok()).and_then(|s| s.parse().ok()).unwrap_or(7000);
    let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    let nw: usize = arg("--workers").or_else(|| std::env::var("LW_WORKERS").ok()).and_then(|s| s.parse().ok()).unwrap_or(1 << cores.ilog2()).clamp(1, PORTS as usize);
    let map = match arg("--terrain").filter(|p| p != "none") {
        Some(p) => rules::Map::parse(&std::fs::read_to_string(&p).expect("terrain file")).expect("terrain map"),
        None => rules::Map::open(),
    };

    let stats = Arc::new(net::Stats::default());
    let secret = std::collections::hash_map::RandomState::new();
    let mut socks: Vec<Vec<std::net::UdpSocket>> = (0..nw).map(|_| Vec::new()).collect();
    net::NW.store(nw, Relaxed);
    let f = net::flags();
    for i in 0..PORTS {
        #[cfg(target_os = "linux")]
        if f.reuseport > 0 {
            // every worker gets its own socket on every port (bound in worker order)
            for w in 0..nw {
                socks[w].push(net::reuseport_socket(port + i).unwrap_or_else(|e| panic!("bind {}: {e}", port + i)));
            }
            if f.reuseport == 2 {
                if let Err(e) = net::attach_cpu_bpf(&socks[0][i as usize], nw) {
                    eprintln!("LW_REUSEPORT=cpu: CBPF on port {} failed ({e}): kernel hash instead", port + i);
                }
            }
            continue;
        }
        let s = std::net::UdpSocket::bind(("0.0.0.0", port + i)).unwrap_or_else(|e| panic!("bind {}: {e}", port + i));
        socks[i as usize % nw].push(s);
    }
    eprintln!("lantern-wars flags: LW_ZC={} LW_REUSEPORT={} LW_BUSYPOLL={} LW_SKIP={} LW_PACE_MS={} LW_SPAWN={}", f.zc as u8, f.reuseport, f.busy_poll, f.skip as u8, f.pace.as_millis(), std::env::var("LW_SPAWN").unwrap_or_default());
    let workers: Vec<Arc<net::Shared>> = socks
        .into_iter()
        .enumerate()
        .map(|(w, s)| net::spawn(w as u16, s, stats.clone(), secret.clone()).expect("worker"))
        .collect();
    eprintln!("lantern-wars: udp {}..{} | {} workers | seed {seed}", port, port + PORTS - 1, nw);

    #[cfg(target_os = "linux")]
    sys::spawn();

    let mut world = world::World::new(seed, map, nw);
    let mut inbox = Vec::new();
    let mut next = Instant::now();
    let (mut report, mut ticks, mut step_sum, mut step_max, mut late) = (Instant::now(), 0u32, Duration::ZERO, Duration::ZERO, 0u32);
    let mut player_ticks = 0u64;
    let mut apply_max = Duration::ZERO;
    let (mut burst_from, mut burst_max) = (net::now_ms(), 0u64);
    loop {
        let t0 = Instant::now();
        for w in &workers {
            std::mem::swap(&mut *w.inbox.lock().unwrap(), &mut inbox);
            for ev in inbox.drain(..) {
                world.apply(ev);
            }
        }
        apply_max = apply_max.max(t0.elapsed());
        let snap = world.step();
        for w in &workers {
            w.snaps.lock().unwrap().push_back(snap.clone());
            let _ = w.waker.wake();
        }
        drop(snap);
        let dt = t0.elapsed();
        (ticks, step_sum, step_max) = (ticks + 1, step_sum + dt, step_max.max(dt));
        player_ticks += world.online as u64;
        let upto = net::now_ms().saturating_sub(2); // buckets still filling stay put
        while burst_from < upto {
            burst_max = burst_max.max(net::BURST[(burst_from % 256) as usize].swap(0, Relaxed));
            burst_from += 1;
        }

        if report.elapsed() >= Duration::from_secs(5) {
            let secs = report.elapsed().as_secs_f64();
            let bytes = stats.bytes.swap(0, Relaxed);
            let dgrams = stats.dgrams.swap(0, Relaxed);
            let pps = player_ticks as f64 / 20.0; // player-seconds
            let gs = world.game_sent();
            eprintln!(
                "tick {} | online {} | step avg {:.2}ms max {:.2}ms | fanout max {:.2}ms | late {} | burst {:.2} Gbps/1ms | out {:.1} MB/s, {:.0} B/player/s ({:.0} reliable), {:.1} dgrams/player/s | drops {} (send waits {}) | per tick all workers: busy {:.1}ms send {:.1}ms recv {:.1}ms | pad {:.0} B/player/s | game {:.0} B/player/s, hunt {:.1}, caught {:.1} | diag view {:.1} rel {:.1} enc {:.1} ms/tick | step parts max: apply {:.2} game {:.2} ms | info {:.0}/tick",
                world.tick,
                world.online,
                (step_sum / ticks).as_secs_f64() * 1e3,
                step_max.as_secs_f64() * 1e3,
                stats.fan_ns_max.swap(0, Relaxed) as f64 / 1e6,
                late,
                burst_max as f64 * 8e-6,
                bytes as f64 / secs / 1e6,
                if pps > 0.0 { bytes as f64 / pps } else { 0.0 },
                if pps > 0.0 { stats.rel_bytes.swap(0, Relaxed) as f64 / pps } else { 0.0 },
                if pps > 0.0 { dgrams as f64 / pps } else { 0.0 },
                stats.drops.swap(0, Relaxed),
                stats.retries.swap(0, Relaxed),
                stats.busy_ns.swap(0, Relaxed) as f64 / 1e6 / ticks as f64,
                stats.send_ns.swap(0, Relaxed) as f64 / 1e6 / ticks as f64,
                stats.recv_ns.swap(0, Relaxed) as f64 / 1e6 / ticks as f64,
                if pps > 0.0 { net::PAD.swap(0, Relaxed) as f64 / pps } else { 0.0 },
                gs.iter().sum::<u64>() as f64 / pps.max(1.0),
                gs[0xF] as f64 / pps.max(1.0),
                gs[0x7] as f64 / pps.max(1.0),
                net::DIAG[0].swap(0, Relaxed) as f64 / 1e6 / ticks as f64,
                net::DIAG[1].swap(0, Relaxed) as f64 / 1e6 / ticks as f64,
                net::DIAG[2].swap(0, Relaxed) as f64 / 1e6 / ticks as f64,
                apply_max.as_secs_f64() * 1e3,
                world::GAME_MAX_NS.swap(0, Relaxed) as f64 / 1e6,
                net::DIAG[3].swap(0, Relaxed) as f64 / ticks as f64,
            );
            if f.skip {
                eprintln!("skip: {} snapshots run dry (all workers)", net::SKIPPED.swap(0, Relaxed));
            }
            if f.zc {
                let z = |i: usize| net::ZC[i].swap(0, Relaxed);
                eprintln!("zc: {} zero-copy sends, {} completions copied anyway, {} ENOBUFS fallbacks", z(0), z(1), z(2));
            }
            apply_max = Duration::ZERO;
            (report, ticks, step_sum, step_max, late, player_ticks, burst_max) = (Instant::now(), 0, Duration::ZERO, Duration::ZERO, 0, 0, 0);
        }

        next += TICK;
        let now = Instant::now();
        if next > now {
            std::thread::sleep(next - now);
        } else {
            late += 1;
            if now - next > Duration::from_secs(1) {
                next = now;
            }
        }
    }
}
