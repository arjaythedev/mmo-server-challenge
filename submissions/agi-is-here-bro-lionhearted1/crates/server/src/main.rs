//! AGI is here, bro: the game server (built on the Tidepool reference server).
//!
//! Env / flags:
//!   HOTSPOT_SEED  u64 seed for the core hotspot path (required by the rules; default 1)
//!   --bind ADDR   default 0.0.0.0
//!   --port N      first port, default 7000 (listens on N..N+16)
//!   --ports K     how many ports, default 16
//!   --io N        IO threads, default = 2 x cores (more threads sending in
//!                 parallel shortens the time to reach the last client)
//!   --workers N   fan-out threads, default = cores
//!   --transport T udp (default, as in official runs; see tide::udp) or tcp; UDP uses one IO thread per port
//!   --senders N   UDP only: N threads do the sendmmsg calls (0 = fan-out workers send inline)
//!   --terrain P   core terrain map (docs/CORE.md -> Terrain), default terrain.txt (our city);
//!                 `none` = the open map. Pass the same file to tide-bot --terrain.
//!   --fan F       stagger (default, see fan.rs), viewer, history, or v2 (fan2.rs and tx2.rs:
//!                 one sorted table, one send buffer per worker; UDP, inline sends)
//!   --lists L     stagger: narrow (default, 4-byte entries) or wide (8-byte)
//!   --pack P      stagger over UDP: direct (default, records straight into datagrams) or copy
//!   --order O     slot (default) or cell (viewers in grid-cell order)
//!   --send S      UDP: inline (default; workers send as they build) or after
//!                 (build every client's tick, then one send phase)
//!   --release-ms N  UDP: send phase starts N ms after the tick's scheduled
//!                 start, every tick (fixed-time release; implies --send after)
//!   --pace A-B    UDP: build every client's tick, then send it at a fixed point of
//!                 [A, B] ms after the tick's start (from its session id), spread out
//!   --recverr     UDP: IP_RECVERR (count sends the kernel refuses)
//!   --fan viewer  stagger by viewer, interior cells as block copies (fan.rs)
//!   --split S     player (default), socket (one thread per UDP socket's clients) or
//!                 chunks (each socket's clients in --chunks N pieces, default 4)
//!   --steady      send clients in the same order every tick (--split socket|chunks; v2 always does)
//!   --pin         pin the fan-out threads to CPUs (Linux); --no-pin overrides it
//!   --send-queue N  with --senders: batches each sender's queue holds before workers wait (default 16)
//!   --cost-split  cut the chunked fan-out's tasks by last tick's cost, costliest first
//!   --rx N        UDP receive threads (default: one per port); thread r owns ports r, r+N, ...
//!   --simd        bitmask distance tests, 8 at a time with AVX2 (ring scan, history edge cells)
//!   --gso-segs N  datagrams per GSO send (default 40, at most 46: 46 x 1,400 B fits 64 KB)
//!   --pace-batch-us N  with --pace: send what falls due within N us together (default 500)
//!   --simd-level L  auto (AVX2 if present) | avx2 | avx512 | scalar; self-tested at startup
//!   --batch N     clients per sendmmsg call (default 32)
//!   --rx-pace-ms N  receive threads sleep N ms after each sweep (default 0: event-driven)
//!   --exit-file P  exit cleanly once file P exists (for PGO training runs)
//!   --rx-batch N  receive with recvmmsg, N datagrams per call (default 0: one recv_from each)
//!   --tx-wait-us N  a full send buffer is waited for N µs, up to 4 times per batch (default 2000)
//!   --tx-lean     UDP: leaner send path, same bytes: presized pooled STATE buffers, clients over
//!                 --gso-segs sent as slices of their buffers (no copy), reliable bodies in a
//!                 per-session arena (no allocation per message), inline reliable messages
//!                 written in place. Buffer parts apply only with inline sending (no --senders/--pace/--send after)
//!   --keep R      leave radius 150-155 for the stagger fan-outs (default 155)
//!   --catchup     a tick starting 45 ms or more late is simulated but not sent (one tick number skipped)
//!   --catchup-ms N  the lateness that skips a tick (implies --catchup)
//!   --catchup-force N  debug: also skip every Nth tick number (implies --catchup)
//!   --catchup-te-every N  every Nth skip still sends each player its TICK_END, ahead of the next tick (implies --catchup)

mod game;
mod simd;
mod simd3;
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
    let io: usize = arg("--io").and_then(|s| s.parse().ok()).unwrap_or(cores * 2);
    let workers: usize = arg("--workers").and_then(|s| s.parse().ok()).unwrap_or(cores);
    let udp = arg("--transport").as_deref() != Some("tcp");
    let senders: usize = arg("--senders").and_then(|s| s.parse().ok()).unwrap_or(0);
    let send_queue: usize = arg("--send-queue").and_then(|s| s.parse().ok()).unwrap_or(16);
    let rx: usize = arg("--rx").and_then(|s| s.parse().ok()).unwrap_or(nports as usize);
    // a clean exit once this file exists (a PGO training run writes its profile on exit)
    if let Some(path) = arg("--exit-file") {
        std::thread::spawn(move || loop {
            std::thread::sleep(std::time::Duration::from_secs(1));
            if std::path::Path::new(&path).exists() {
                std::process::exit(0);
            }
        });
    }

    // sending options (UDP)
    let release: Option<u64> = arg("--release-ms").and_then(|s| s.parse().ok()).filter(|&ms| ms > 0);
    let after = match arg("--send").as_deref() {
        None | Some("inline") => false,
        Some("after") => true,
        Some(v) => {
            eprintln!("--send: expected inline or after, got {v}");
            std::process::exit(2);
        }
    };
    let recverr = std::env::args().any(|a| a == "--recverr");
    let gso_segs: usize = arg("--gso-segs").and_then(|s| s.parse().ok()).unwrap_or(40).clamp(1, 46);
    let pace_batch_us: u64 = arg("--pace-batch-us").and_then(|s| s.parse().ok()).unwrap_or(500).clamp(50, 20_000);
    let batch: usize = arg("--batch").and_then(|s| s.parse().ok()).unwrap_or(32).clamp(1, 1024);
    let rx_pace_ms: u64 = arg("--rx-pace-ms").and_then(|s| s.parse().ok()).unwrap_or(0).min(10);
    udp::set_send_tuning(gso_segs, pace_batch_us, batch, rx_pace_ms);
    let rx_batch: usize = arg("--rx-batch").and_then(|s| s.parse().ok()).unwrap_or(0).min(1024);
    let tx_wait_us: u64 = arg("--tx-wait-us").and_then(|s| s.parse().ok()).unwrap_or(2000).min(10_000);
    udp::set_io_tuning(rx_batch, tx_wait_us);
    if std::env::args().any(|a| a == "--tx-lean") {
        udp::set_tx_lean(udp::LEAN_DEFAULT);
    }
    let simd_level = simd::init(arg("--simd-level").as_deref().unwrap_or("auto"));
    let pace: Option<(u64, u64)> = arg("--pace").and_then(|v| {
        let (a, b) = v.split_once('-')?;
        let (a, b) = (a.parse().ok()?, b.parse().ok()?);
        (a < b && b < 50).then_some((a, b))
    });
    if arg("--pace").is_some() && pace.is_none() {
        eprintln!("--pace: expected A-B in ms with A < B < 50, e.g. 5-30");
        std::process::exit(2);
    }
    udp::set_options(after || release.is_some() || pace.is_some(), recverr);

    raise_fd_limit();
    let fan_cfg = game::fan::Cfg::from_args(arg);
    if (fan_cfg.v2 || fan_cfg.v3) && (!udp || senders > 0 || udp::deferred()) {
        eprintln!("--fan v2 and v3 need UDP and inline sends (no --transport tcp, --senders, --send after, --release-ms or --pace)");
        std::process::exit(2);
    }
    let pin = fan_cfg.pin;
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
        udp::start(&bind, port..port + nports, senders, send_queue, rx, stats.clone()).expect("failed to bind")
    } else {
        net::start(&bind, port..port + nports, io, stats.clone()).expect("failed to listen")
    };
    if fan_cfg.v2 || fan_cfg.v3 {
        if let Err(e) = udp::tx2::enable_gso() {
            eprintln!("--fan v2 and v3 need UDP GSO (UDP_SEGMENT): {e}");
            std::process::exit(1);
        }
    }
    eprintln!(
        "agi-is-here-bro server on {bind}:{port}-{} ({}) | io threads {} | fan-out threads {workers} | hotspot seed {seed}",
        port + nports - 1,
        if udp { "udp" } else { "tcp" },
        if udp { rx.min(nports as usize) } else { io }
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
    match tide::ceo::init("data/ceo.json") {
        Ok(c) => eprintln!("game config: data/ceo.json ({} ranks, {} banned words)", c.ranks.len(), c.filter.banned.len() + c.filter.banned_exact.len()),
        Err(e) => {
            eprintln!("game config: {e}");
            std::process::exit(1);
        }
    }
    match tide::city::init("data/city.txt") {
        Ok(c) if c.solid_share() > 0.0 => eprintln!("city: data/city.txt ({:.1}% buildings: no spawns or opportunities there)", 100.0 * c.solid_share()),
        Ok(_) => eprintln!("city: no data/city.txt, players may spawn inside buildings (run node web/test/city.mjs)"),
        Err(e) => {
            eprintln!("city: {e}");
            std::process::exit(1);
        }
    }
    let mut world = game::World::new(seed, map);
    world.udp = udp;
    world.fan = fan_cfg;
    world.release = release.map(std::time::Duration::from_millis);
    world.pace = pace.map(|(a, b)| (std::time::Duration::from_millis(a), std::time::Duration::from_millis(b)));
    world.cost_split = std::env::args().any(|a| a == "--cost-split");
    let simd_level = if world.fan.v3 {
        simd3::init()
    } else if world.fan.v2 {
        simd::wide(simd_level)
    } else {
        simd_level
    };
    let catchup_ms = arg("--catchup-ms").and_then(|v| v.parse::<f64>().ok());
    world.catchup_force = arg("--catchup-force").and_then(|v| v.parse().ok()).unwrap_or(0);
    world.catchup_te_every = arg("--catchup-te-every").and_then(|v| v.parse().ok()).unwrap_or(0);
    if std::env::args().any(|a| a == "--catchup") || catchup_ms.is_some() || world.catchup_force > 0 || world.catchup_te_every > 0 {
        world.catchup = Some(catchup_ms.unwrap_or(45.0));
    }
    if world.fan.v3 && world.catchup_te_every > 0 {
        eprintln!("--catchup-te-every is not supported with --fan v3");
        std::process::exit(1);
    }
    if world.catchup.is_none() {
        eprintln!("catchup: off (no tick is ever skipped)");
    }
    if let Some(ms) = world.catchup {
        eprintln!("catchup: skip one tick number when a tick starts {ms} ms late (forced every {} ticks, TICK_END kept every {} skips)", world.catchup_force, world.catchup_te_every);
    }
    eprintln!(
        "fan-out: {} | simd-level {simd_level} | gso-segs {gso_segs} batch {batch} rx-pace {rx_pace_ms} ms rx-batch {rx_batch} tx-wait {tx_wait_us} us | send {}{}",
        world.fan.describe(),
        if let Some((a, b)) = pace { format!("paced over +{a}-{b} ms") } else if after || release.is_some() { "after build".to_string() } else { "inline".to_string() },
        match (release, recverr) {
            (Some(ms), true) => format!(", release at +{ms} ms, IP_RECVERR"),
            (Some(ms), false) => format!(", release at +{ms} ms"),
            (None, true) => ", IP_RECVERR".to_string(),
            (None, false) => String::new(),
        },
    );
    game::run(world, ios, stats);
}

/// `--pin`: keep this thread on one CPU (Linux; a no-op elsewhere).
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
