//! Ley Wars server (forked from the Tidepool reference server).
//!
//! Env / flags:
//!   HOTSPOT_SEED  u64 seed for the core hotspot path (required by the rules; default 1; FRENZY_SEED also accepted)
//!   --bind ADDR   default 0.0.0.0
//!   --port N      first port, default 7000 (listens on N..N+16)
//!   --ports K     how many ports, default 16
//!   --io N        TCP: IO threads, default = 2 x cores. UDP: receive threads,
//!                 default = cores / 2, each serving several ports
//!   --workers N   fan-out threads, default = cores
//!   --transport T udp (default, as in official runs; see tide::udp) or tcp
//!   --pin         pin fan-out worker i to vCPU i (Linux; default off)
//!   --batch N     clients per sendmmsg call (default 32)
//!   --pace-ms M   spread each tick's sends over at least M ms (default 0 = off)
//!   --senders N   UDP only: N threads do the sendmmsg calls (0 = fan-out workers send inline)
//!   --terrain P   core terrain map (docs/CORE.md -> Terrain), default data/tidepool_terrain.txt;
//!                 `none` = the open map. Pass the same file to tide-bot --terrain.

mod game;
mod net;
mod udp;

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
    // UDP receive threads: half the cores by default (each serves several ports),
    // leaving the rest of the machine to the fan-out workers and the kernel.
    let udp_io: usize = arg("--io").and_then(|s| s.parse().ok()).unwrap_or((cores / 2).max(1)).clamp(1, nports as usize);

    // --pin: fan-out worker i stays on vCPU i, so its caches stay warm and its
    // sends keep using the same network queue (off by default).
    let pin = std::env::args().any(|a| a == "--pin");
    if let Some(b) = arg("--batch").and_then(|s| s.parse().ok()) {
        udp::set_batch(b);
    }
    raise_fd_limit();
    rayon::ThreadPoolBuilder::new()
        .num_threads(workers)
        .thread_name(|i| format!("fan-{i}"))
        .start_handler(move |i| {
            if pin {
                pin_to_cpu(i % cores);
            }
        })
        .build_global()
        .expect("rayon pool");

    let stats = Arc::new(net::NetStats::default());
    let ios = if udp {
        udp::start(&bind, port..port + nports, udp_io, senders, stats.clone()).expect("failed to bind")
    } else {
        net::start(&bind, port..port + nports, io, stats.clone()).expect("failed to listen")
    };
    eprintln!(
        "ley wars server on {bind}:{port}-{} ({}) | io threads {} | fan-out threads {workers}{} | nexus seed {seed}",
        port + nports - 1,
        if udp { "udp" } else { "tcp" },
        if udp { udp_io } else { io },
        if pin { " (pinned)" } else { "" }
    );
    let terrain = arg("--terrain").unwrap_or_else(|| "terrain.txt".into());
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
    world.pace = std::time::Duration::from_millis(arg("--pace-ms").and_then(|s| s.parse().ok()).unwrap_or(0));
    game::run(world, ios, stats);
}

/// Pin the calling thread to one CPU (Linux; a no-op elsewhere).
fn pin_to_cpu(cpu: usize) {
    #[cfg(target_os = "linux")]
    unsafe {
        let mut set: libc::cpu_set_t = std::mem::zeroed();
        libc::CPU_SET(cpu, &mut set);
        libc::sched_setaffinity(0, std::mem::size_of::<libc::cpu_set_t>(), &set);
    }
    #[cfg(not(target_os = "linux"))]
    let _ = cpu;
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
