//! Tidepool reference server.
//!
//! Env / flags:
//!   HOTSPOT_SEED  u64 seed for the core hotspot path (required by the rules; default 1; FRENZY_SEED also accepted)
//!   --bind ADDR   default 0.0.0.0
//!   --port N      first port, default 7000 (listens on N..N+16)
//!   --ports K     how many ports, default 16
//!   --io N        IO threads, default = 2 x cores (more threads sending in
//!                 parallel shortens the time to reach the last client)
//!   --workers N   fan-out threads, default = cores
//!   --transport T udp (default, as in official runs; see tide::udp) or tcp; UDP RX uses 2 epoll threads for all ports (Phase 2.5)
//!   --senders N   sender threads for --tx-mode sender (default 2 on 4 cores, clamped 2-8; TIDE_SENDERS)
//!   --tx-mode M   inline (default) or sender: enqueue per-port TxBlocks; sender threads drain
//!                 (the bench still drains locally)
//!   TIDE_TX_BATCH / TIDE_TXQ_DEPTH  sender batch (64-128) / queued blocks per port (4-512)
//!   TIDE_THP_OFF=0 / TIDE_PIN=0     keep THP on / disable SMT-spread worker pinning
//!   --terrain P   core terrain map (docs/CORE.md -> Terrain), default data/tidepool_terrain.txt;
//!                 `none` = the open map. Pass the same file to tide-bot --terrain.

use tide_server::{game, net, udp};

use std::sync::Arc;

fn arg(name: &str) -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned())
}

fn main() {
    let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    // HOTSPOT_SEED (FRENZY_SEED is the old name)
    let seed: u64 = std::env::var("HOTSPOT_SEED").or_else(|_| std::env::var("FRENZY_SEED")).ok().and_then(|s| s.parse().ok()).unwrap_or(1);
    let bind = arg("--bind").unwrap_or_else(|| "0.0.0.0".into());
    let port: u16 = arg("--port").and_then(|s| s.parse().ok()).unwrap_or(7000);
    let nports: u16 = arg("--ports").and_then(|s| s.parse().ok()).unwrap_or(16);
    let io: usize = arg("--io").and_then(|s| s.parse().ok()).unwrap_or(cores * 2);
    let workers: usize = arg("--workers").and_then(|s| s.parse().ok()).unwrap_or(cores);
    let udp = arg("--transport").as_deref() != Some("tcp");
    let senders: usize = arg("--senders").and_then(|s| s.parse().ok()).unwrap_or(0);
    let tx_mode_arg = arg("--tx-mode");
    let Some(tx_mode) = udp::parse_tx_mode_arg(tx_mode_arg.as_deref()) else {
        eprintln!("--tx-mode must be inline|sender");
        std::process::exit(2);
    };

    raise_fd_limit();
    let tune = tide_server::sys_tune::init();
    tide_server::sys_log::spawn();
    rayon::ThreadPoolBuilder::new()
        .num_threads(workers)
        .thread_name(|i| format!("fan-{i}"))
        .start_handler(move |idx| {
            let _ = tune.pin_worker(idx);
        })
        .build_global()
        .expect("rayon pool");

    let stats = Arc::new(net::NetStats::default());
    let ios = if udp {
        udp::set_tx_mode(tx_mode);
        udp::init_tx_queues(nports as usize);
        let ios = udp::start(&bind, port..port + nports, senders, stats.clone()).expect("failed to bind");
        if tx_mode == udp::TxMode::Sender {
            udp::start_senders(nports as usize, senders, stats.clone());
        }
        ios
    } else {
        net::start(&bind, port..port + nports, io, stats.clone()).expect("failed to listen")
    };
    eprintln!(
        "tidepool server on {bind}:{port}-{} ({}) | io threads {} | fan-out threads {workers} | tx mode {} | frenzy seed {seed}",
        port + nports - 1,
        if udp { "udp" } else { "tcp" },
        if udp { (nports as usize).min(2) } else { io },
        tx_mode.as_str()
    );
    let terrain = arg("--terrain").unwrap_or_else(|| "data/tidepool_terrain.txt".into());
    let map = if terrain == "none" {
        tide::map::TerrainMap::open()
    } else {
        match tide::map::TerrainMap::load(&terrain) {
            Ok(m) => m,
            Err(e) => {
                eprintln!("terrain map: {e}");
                std::process::exit(1);
            }
        }
    };
    match map.validate() {
        Ok(s) => eprintln!("terrain: {terrain} ({} layers, {:.2}% blocked, valid)", s.layers, 100.0 * s.blocked_share()),
        Err(e) => {
            eprintln!("terrain map {terrain} breaks the core map rules: {}", e.join("; "));
            std::process::exit(1);
        }
    }
    let mut world = game::World::new(seed, map);
    world.udp = udp;
    game::run(world, ios, stats);
}

/// Raise the soft fd limit to the hard limit (the setup script raises the hard limit to 1M).
fn raise_fd_limit() {
    #[cfg(unix)]
    unsafe {
        let mut r = libc_rlimit { cur: 0, max: 0 };
        if getrlimit(RLIMIT_NOFILE, &mut r) == 0 {
            let want = if cfg!(target_os = "macos") { r.max.min(24576) } else { r.max };
            if r.cur < want {
                r.cur = want;
                setrlimit(RLIMIT_NOFILE, &r);
            }
            getrlimit(RLIMIT_NOFILE, &mut r);
            eprintln!("fd limit: {}", r.cur);
        }
    }
}

#[repr(C)]
struct libc_rlimit {
    cur: u64,
    max: u64,
}
#[cfg(target_os = "linux")]
const RLIMIT_NOFILE: i32 = 7;
#[cfg(target_os = "macos")]
const RLIMIT_NOFILE: i32 = 8;
extern "C" {
    fn getrlimit(resource: i32, rlim: *mut libc_rlimit) -> i32;
    fn setrlimit(resource: i32, rlim: *const libc_rlimit) -> i32;
}
