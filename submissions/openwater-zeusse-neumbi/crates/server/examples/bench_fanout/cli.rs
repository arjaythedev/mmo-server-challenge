//! Argument parsing, config struct, and help for `bench_fanout`.

pub struct Args {
    pub players: usize,
    pub workers: usize,
    pub terrain: String,
    pub seed: u64,
    pub ticks: usize,
    pub warmup: usize,
    pub scenario: String,
    pub mode: String,
    pub tx_mode: String,
    /// `converge` Swarmer steering: `direct` (pre-E4.1 default) or `flow`.
    pub converge_nav: String,
    pub json: bool,
}

fn bad(f: &str) -> ! {
    eprintln!("bad value for --{f}");
    std::process::exit(2);
}

pub fn parse_args() -> Args {
    let raw: Vec<String> = std::env::args().collect();
    let mut a = Args {
        players: 27000,
        workers: 4,
        terrain: "data/archipelago_terrain.txt".into(),
        seed: 42,
        ticks: 200,
        warmup: 20,
        scenario: "converge".into(),
        mode: "pack".into(),
        tx_mode: "inline".into(),
        converge_nav: "direct".into(),
        json: false,
    };
    let mut i = 1;
    while i < raw.len() {
        let k = raw[i].as_str();
        let val = |i: usize, raw: &Vec<String>| -> String {
            raw.get(i + 1).cloned().unwrap_or_else(|| {
                eprintln!("missing value for {}", raw[i]);
                std::process::exit(2);
            })
        };
        match k {
            "--players" => { a.players = val(i, &raw).parse().unwrap_or_else(|_| bad("players")); i += 2; }
            "--workers" => { a.workers = val(i, &raw).parse().unwrap_or_else(|_| bad("workers")); i += 2; }
            "--terrain" => { a.terrain = val(i, &raw); i += 2; }
            "--seed" => { a.seed = val(i, &raw).parse().unwrap_or_else(|_| bad("seed")); i += 2; }
            "--ticks" => { a.ticks = val(i, &raw).parse().unwrap_or_else(|_| bad("ticks")); i += 2; }
            "--warmup" => { a.warmup = val(i, &raw).parse().unwrap_or_else(|_| bad("warmup")); i += 2; }
            "--scenario" => { a.scenario = val(i, &raw); i += 2; }
            "--mode" => { a.mode = val(i, &raw); i += 2; }
            "--tx-mode" => { a.tx_mode = val(i, &raw); i += 2; }
            "--converge-nav" => { a.converge_nav = val(i, &raw); i += 2; }
            "--json" => { a.json = true; i += 1; }
            "--help" | "-h" => {
                println!("usage: bench_fanout [--players N] [--workers W] [--terrain PATH] [--seed U64] [--ticks T] [--warmup W] [--scenario steady|transit|mixed|converge] [--mode cpu|pack|send-null] [--tx-mode inline|sender] [--converge-nav direct|flow] (cpu = no-Packer wire estimate; pack = direct Packer path; sender = pack + bounded per-port TxBlock enqueue drained by real sender threads, E2.4b; send-null attaches loopback sink sockets to the senders; scan/pack/send worker-ms timers sampled every 16th viewer, send_worker_ms = sender-thread busy ms in sender mode, converge-nav flow = terrain-aware BFS steering for converge Swarmers, E4.1, default direct, JSON schema v2) [--json]");
                std::process::exit(0);
            }
            other => { eprintln!("unknown flag {other}"); std::process::exit(2); }
        }
    }
    if a.players == 0 || a.ticks == 0 || a.workers == 0 {
        eprintln!("--players/--ticks/--workers must be > 0");
        std::process::exit(2);
    }
    if !matches!(a.scenario.as_str(), "steady" | "transit" | "mixed" | "converge") {
        eprintln!("--scenario must be steady|transit|mixed|converge");
        std::process::exit(2);
    }
    if !matches!(a.mode.as_str(), "cpu" | "pack" | "send-null") || !matches!(a.tx_mode.as_str(), "inline" | "sender") {
        eprintln!("--mode must be cpu|pack|send-null; --tx-mode must be inline|sender");
        std::process::exit(2);
    }
    if !matches!(a.converge_nav.as_str(), "direct" | "flow") {
        eprintln!("--converge-nav must be direct|flow");
        std::process::exit(2);
    }
    if a.warmup >= 1200 {
        // The world's hotspot auto-advances at tick 1200; the population
        // is seeded settled at period 0, so a boundary-crossing warmup
        // would measure a misaligned transition instead of the scenario's.
        eprintln!("--warmup must be < 1200 (hotspot period boundary)");
        std::process::exit(2);
    }
    a
}
