//! Starfall Arena server.
//!
//! Env / flags:
//!   HOTSPOT_SEED  u64 seed for the core hotspot path (default 1)
//!   --bind ADDR   default 0.0.0.0
//!   --port N      first port, default 7000 (listens on N..N+15)
//!   --ports K     how many ports, default 16
//!   --workers N   fan-out threads, default = cores
//!   --transport T udp (default) or tcp (development only)
//!   --terrain P   optional core terrain map; `none` or omission = open world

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
    let seed: u64 = std::env::var("HOTSPOT_SEED").ok().and_then(|s| s.parse().ok()).unwrap_or(1);
    let bind = arg("--bind").unwrap_or_else(|| "0.0.0.0".into());
    let port: u16 = arg("--port").and_then(|s| s.parse().ok()).unwrap_or(7000);
    let nports: u16 = arg("--ports").and_then(|s| s.parse().ok()).unwrap_or(16);
    let workers: usize = arg("--workers").and_then(|s| s.parse().ok()).unwrap_or(cores);
    let udp = arg("--transport").as_deref() != Some("tcp");
    let senders: usize = arg("--senders").and_then(|s| s.parse().ok()).unwrap_or(0);

    raise_fd_limit();
    rayon::ThreadPoolBuilder::new()
        .num_threads(workers)
        .thread_name(|i| format!("fan-{i}"))
        .build_global()
        .expect("rayon pool");

    let stats = Arc::new(net::NetStats::default());
    let ios = if udp {
        udp::start(&bind, port..port + nports, senders, stats.clone()).expect("failed to bind")
    } else {
        net::start(&bind, port..port + nports, cores.max(4), stats.clone()).expect("failed to listen")
    };
    eprintln!(
        "starfall server on {bind}:{port}-{} ({}) | fan-out threads {workers} | hotspot seed {seed}",
        port + nports - 1,
        if udp { "udp" } else { "tcp" },
    );

    let map = match arg("--terrain").as_deref() {
        None | Some("none") => tide::map::TerrainMap::open(),
        Some(path) => match tide::map::TerrainMap::load(path) {
            Ok(m) => m,
            Err(e) => {
                eprintln!("terrain map: {e}");
                std::process::exit(1);
            }
        },
    };
    match map.validate() {
        Ok(s) => eprintln!("terrain: {} ({} layers, {:.2}% blocked, valid)", if map.open { "open" } else { "custom" }, s.layers, 100.0 * s.blocked_share()),
        Err(e) => {
            eprintln!("terrain map breaks the core rules: {}", e.join("; "));
            std::process::exit(1);
        }
    }
    let mut world = game::World::new(seed, map);
    world.udp = udp;
    game::run(world, ios, stats);
}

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
