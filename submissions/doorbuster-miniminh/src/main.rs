//! DOORBUSTER — Black Friday Warehouse Heist & Reverse Turing Test MMO Server.
//!
//! Usage:
//!   HOTSPOT_SEED=42 doorbuster-server [--bind 0.0.0.0] [--port 7000] [--ports 16] [--workers N] [--terrain terrain.txt]
//!   doorbuster-server --gen-terrain terrain.txt

mod core_spec;
mod game;
mod grid;
mod pool;
mod proto;
mod udp;

use std::sync::Arc;

fn arg(name: &str) -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned())
}

fn main() {
    if let Some(out_path) = arg("--gen-terrain") {
        let map = core_spec::generate_warehouse_map();
        let stats = map.validate().expect("generated warehouse terrain must be valid");
        std::fs::write(&out_path, map.to_text()).expect("write terrain file");
        eprintln!(
            "wrote {out_path} ({} layers, free {:X}, hotspot {:X}, {:.2}% blocked, {} states)",
            stats.layers,
            map.free,
            map.hot,
            100.0 * stats.blocked_share(),
            stats.states
        );
        return;
    }

    let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    let seed: u64 = std::env::var("HOTSPOT_SEED")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(1);
    let bind = arg("--bind").unwrap_or_else(|| "0.0.0.0".into());
    let port: u16 = arg("--port").and_then(|s| s.parse().ok()).unwrap_or(7000);
    let nports: u16 = arg("--ports").and_then(|s| s.parse().ok()).unwrap_or(16);
    let workers: usize = arg("--workers").and_then(|s| s.parse().ok()).unwrap_or(cores);
    let rx_threads: usize = arg("--rx").and_then(|s| s.parse().ok()).unwrap_or(2);
    let pin: bool = arg("--pin").map(|v| v != "0").unwrap_or(cfg!(target_os = "linux"));
    let terrain = arg("--terrain").unwrap_or_else(|| "terrain.txt".into());

    raise_fd_limit();

    let map = if terrain == "none" {
        core_spec::TerrainMap::open()
    } else {
        match core_spec::TerrainMap::load(&terrain) {
            Ok(m) => m,
            Err(e) => {
                eprintln!("terrain map: {e}");
                std::process::exit(1);
            }
        }
    };
    match map.validate() {
        Ok(s) => eprintln!(
            "terrain: {terrain} ({} layers, free {:X}, hotspot {:X}, {:.2}% blocked, valid)",
            s.layers,
            map.free,
            map.hot,
            100.0 * s.blocked_share()
        ),
        Err(e) => {
            eprintln!("terrain map {terrain} invalid: {}", e.join("; "));
            std::process::exit(1);
        }
    }

    let stats = Arc::new(udp::NetStats::default());
    let ios = udp::start(&bind, port..port + nports, rx_threads, stats.clone()).expect("failed to bind UDP ports");
    eprintln!(
        "doorbuster server on {bind}:{port}-{} (udp) | rx threads {} | fan-out workers {workers} (pin={pin}) | hotspot seed {seed}",
        port + nports - 1,
        ios.len(),
    );

    let world = game::World::new(seed, map, nports as usize, workers, pin, stats.clone());
    game::run(world, ios, stats);
}

fn raise_fd_limit() {
    #[cfg(unix)]
    unsafe {
        let mut r = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
        if libc::getrlimit(libc::RLIMIT_NOFILE, &mut r) == 0 {
            let want = if cfg!(target_os = "macos") { r.rlim_max.min(24576) } else { r.rlim_max };
            if r.rlim_cur < want {
                r.rlim_cur = want;
                libc::setrlimit(libc::RLIMIT_NOFILE, &r);
            }
            libc::getrlimit(libc::RLIMIT_NOFILE, &mut r);
            eprintln!("fd limit: {}", r.rlim_cur);
        }
    }
}
