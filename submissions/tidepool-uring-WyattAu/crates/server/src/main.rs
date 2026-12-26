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
//!   --transport T udp (default, as in official runs; see tide::udp) or tcp; UDP uses one IO thread per port
//!   --senders N   UDP only: N threads do the sendmmsg calls (0 = fan-out workers send inline)
//!   --terrain P   core terrain map (docs/CORE.md -> Terrain), default data/tidepool_terrain.txt;
//!                 `none` = the open map. Pass the same file to tide-bot --terrain.

mod allocator;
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
    // default 4: the fan-out workers only pack, the senders do the sendmmsg
    // calls — the fan wall drops ~45% at 1000 bots (13.5ms -> 7.3ms), the
    // syscalls leave the tick's critical path entirely
    let senders: usize = arg("--senders").and_then(|s| s.parse().ok()).unwrap_or(4);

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
        net::start(&bind, port..port + nports, io, stats.clone()).expect("failed to listen")
    };
    eprintln!(
        "tidepool server on {bind}:{port}-{} ({}) | io threads {} | fan-out threads {workers} | frenzy seed {seed}",
        port + nports - 1,
        if udp { "udp" } else { "tcp" },
        if udp { nports as usize } else { io }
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

    // PPROF_OUT=<file>: the in-process sampling profiler (perf_event_paranoid
    // blocks perf in some environments). Samples all threads at 99 Hz for
    // PROF_SECS (default 30) from server start, writes a folded profile.
    if let Ok(out) = std::env::var("PPROF_OUT") {
        let secs: u64 = std::env::var("PROF_SECS").ok().and_then(|s| s.parse().ok()).unwrap_or(30);
        std::thread::spawn(move || {
            #[cfg(feature = "prof")]
            {
                use pprof::ProfilerGuardBuilder;
                let mut builder = ProfilerGuardBuilder::default()
                    .frequency(99)
                    .blocklist(&["libc", "libm", "libgcc_s"]);
                let guard = builder.build().expect("pprof start");
                std::thread::sleep(std::time::Duration::from_secs(secs));
                if let Ok(report) = guard.report().build() {
                    // the folded format: one line per stack, count first
                    let mut body = String::new();
                    for (frames, count) in report.data.iter() {
                        let stack: Vec<String> = frames
                            .frames
                            .iter()
                            .rev()
                            .map(|syms| {
                                syms.iter()
                                    .map(|s| s.name().trim().to_string())
                                    .collect::<Vec<_>>()
                                    .join("|")
                            })
                            .collect();
                        body.push_str(&format!(
                            "{};{} {}\n",
                            "feed-server",
                            stack.join(";"),
                            count
                        ));
                    }
                    let _ = std::fs::write(&out, body);
                    eprintln!("pprof: wrote {out}");
                }
            }
            #[cfg(not(feature = "prof"))]
            {
                let _ = (out, secs);
                eprintln!("pprof: built without the prof feature");
            }
        });
    }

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
