//! Four Winds' server: thread-per-core, shared-nothing workers.
//!
//! Env: HOTSPOT_SEED (u64, default 1), PORT (default 7000), METRICS_PORT (unset: no metrics endpoint),
//!      FOURWINDS_DEV=1 (or WILDBOND_DEV=1): developer mode, FOURWINDS_TABLE: a table other than the built-in one.
//! Flags: --port N, --ports K (16), --workers N (CPUs, at most K),
//!        --terrain FILE|none (none), --bind IPv4 (0.0.0.0), --max-players N (65536).
//!        (--places is accepted and ignored: the places are in the table now.)

mod arcade;
mod board;
mod clock;
mod game;
mod metrics;
#[cfg(feature = "tick-trace")]
mod trace;
#[cfg(all(feature = "scheduler-trace", target_os = "macos"))]
mod scheduler;
mod mobs;
mod net;
mod pack;
mod packer;
mod post;
mod saves;
mod session;
mod table;
mod view;
mod worker;
mod world;

use std::net::{Ipv4Addr, UdpSocket};
use std::os::fd::AsRawFd;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize};
use std::sync::{Arc, Barrier};
use std::time::Instant;
use tide::map::TerrainMap;

fn arg(name: &str) -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned())
}

fn fail(msg: String) -> ! {
    eprintln!("{msg}");
    std::process::exit(1)
}

fn main() {
    #[cfg(feature = "tick-trace")]
    crate::trace::init();
    let cpus = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    let seed: u64 = std::env::var("HOTSPOT_SEED").ok().and_then(|s| s.parse().ok()).unwrap_or(1);
    let bind: Ipv4Addr = arg("--bind").and_then(|s| s.parse().ok()).unwrap_or(Ipv4Addr::UNSPECIFIED);
    let port: u16 = arg("--port").or_else(|| std::env::var("PORT").ok()).and_then(|s| s.parse().ok()).unwrap_or(7000);
    let nports: usize = arg("--ports").and_then(|s| s.parse().ok()).unwrap_or(16);
    let workers: usize = arg("--workers").and_then(|s| s.parse().ok()).unwrap_or(cpus).clamp(1, nports.max(1));
    let max_players: usize = arg("--max-players").and_then(|s| s.parse().ok()).unwrap_or(65536);
    let terrain = arg("--terrain").unwrap_or_else(|| "none".into());
    let t = table::table();

    let map = if terrain == "none" { TerrainMap::open() } else { TerrainMap::load(&terrain).unwrap_or_else(|e| fail(format!("terrain map: {e}"))) };
    if let Err(e) = map.validate() {
        fail(format!("terrain map {terrain} breaks the core map rules: {}", e.join("; ")));
    }

    let tuning = net::Tuning::configured();
    let mut socks: Vec<Vec<UdpSocket>> = (0..workers).map(|_| Vec::new()).collect();
    for k in 0..nports {
        let p = port + k as u16;
        let s = net::bind(bind, p).unwrap_or_else(|e| fail(format!("bind udp {bind}:{p}: {e}")));
        socks[k % workers].push(s);
    }
    #[cfg(target_os = "linux")]
    net::steer(&socks.iter().map(|ss| ss.iter().map(|s| s.as_raw_fd()).collect()).collect::<Vec<Vec<i32>>>());

    let per = max_players.div_ceil(workers);
    let dev = ["FOURWINDS_DEV", "WILDBOND_DEV"].iter().any(|k| std::env::var(k).is_ok_and(|v| v == "1"));
    if dev {
        eprintln!("developer mode: DEV frames work (give ryo and scrolls, teleport, raids, the bell)");
    }
    let mut vault = post::Vault::default();
    let mut epoch = 0;
    if let Some(dir) = saves::directory(dev) {
        vault.saves = Some(saves::Saves::start(dir, &vault).unwrap_or_else(|e| fail(format!("profile storage: {e}"))));
        epoch = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() * 20;
    }
    #[cfg(feature = "tick-trace")]
    if vault.saves.is_none() { saves::install_stop(); }
    let order_len = if tuning.spatial { per } else { 0 };
    let sh = Arc::new(worker::Shared {
        epoch,
        stopping: AtomicBool::new(false),
        dev,
        tuning,
        world: world::World::new(per * workers),
        map,
        seed,
        barrier: Barrier::new(workers),
        start: Instant::now(),
        latest: AtomicU32::new(0),
        next_id: AtomicU32::new(1),
        stats: worker::Stats::default(),
        online: (0..workers).map(|_| AtomicUsize::new(0)).collect(),
        c_last: (0..workers).map(|_| AtomicU64::new(0)).collect(),
        workers,
        per,
        post: post::Post::new(workers),
        vault,
        fresh: AtomicUsize::new(0),
        board: board::Board::new(),
        raid: board::RaidView::default(),
        mobs: board::MobView::default(),
        duels: board::Duels::default(),
        dev_raid: AtomicBool::new(false),
        dev_bell: AtomicBool::new(false),
        bell_step: AtomicU32::new(u32::MAX),
        metrics: metrics::Metrics::default(),
        lend: socks.iter().map(|ss| worker::Lend::new(order_len, ss.iter().map(|s| s.as_raw_fd()).collect())).collect(),
        timed: std::env::var("METRICS_PORT").is_ok(),
    });
    eprintln!("network {:?}", sh.tuning);
    sh.metrics.workers.store(workers as u64, std::sync::atomic::Ordering::Relaxed);
    eprintln!(
        "four winds on {bind}:{port}-{} (udp) | {workers} workers | {} player slots | {} yokai, {} oni | terrain {terrain} | hotspot seed {seed}",
        port as usize + nports - 1,
        per * workers,
        t.yokai.max,
        t.oni.bosses.len(),
    );

    if let Some(p) = std::env::var("METRICS_PORT").ok().and_then(|s| s.parse::<u16>().ok()) {
        let sh = sh.clone();
        std::thread::Builder::new().name("metrics".into()).spawn(move || metrics::serve(p, &sh.metrics)).expect("spawn metrics");
    }
    let handles: Vec<_> = socks
        .into_iter()
        .enumerate()
        .map(|(i, ss)| {
            let sh = sh.clone();
            std::thread::Builder::new()
                .name(format!("worker-{i}"))
                .spawn(move || worker::Worker::new(i, sh, ss, i * per..(i + 1) * per).run())
                .expect("spawn worker")
        })
        .collect();
    #[cfg(all(feature = "scheduler-trace", target_os = "macos"))]
    let sampler = scheduler::monitor(&handles);
    for h in handles {
        h.join().expect("game worker panicked");
    }
    #[cfg(all(feature = "scheduler-trace", target_os = "macos"))]
    sampler.join().expect("scheduler monitor panicked");
    if let Some(saves) = &sh.vault.saves {
        saves.finish().unwrap_or_else(|e| fail(format!("final profile save: {e}")));
    }
}
