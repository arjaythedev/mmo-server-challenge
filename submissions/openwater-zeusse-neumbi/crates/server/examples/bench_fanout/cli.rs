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
    pub json: bool,
}

fn bad(f: &str) -> ! {
    eprintln!("bad value for --{f}");
    std::process::exit(2);
}

pub fn parse_args() -> Args {
    let raw: Vec<String> = std::env::args().collect();
    let mut a = Args {
        players: 20000,
        workers: 4,
        terrain: "data/tidepool_terrain.txt".into(),
        seed: 42,
        ticks: 200,
        warmup: 20,
        scenario: "mixed".into(),
        mode: "pack".into(),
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
            "--json" => { a.json = true; i += 1; }
            "--help" | "-h" => {
                println!("usage: bench_fanout [--players N] [--workers W] [--terrain PATH] [--seed U64] [--ticks T] [--warmup W] [--scenario steady|transit|mixed] [--mode cpu|pack|send-null] (cpu = no-Packer wire estimate; pack = direct Packer path) [--json]");
                std::process::exit(0);
            }
            other => { eprintln!("unknown flag {other}"); std::process::exit(2); }
        }
    }
    if a.players == 0 || a.ticks == 0 || a.workers == 0 {
        eprintln!("--players/--ticks/--workers must be > 0");
        std::process::exit(2);
    }
    if !matches!(a.scenario.as_str(), "steady" | "transit" | "mixed") {
        eprintln!("--scenario must be steady|transit|mixed");
        std::process::exit(2);
    }
    if !matches!(a.mode.as_str(), "cpu" | "pack" | "send-null") {
        eprintln!("--mode must be cpu|pack|send-null");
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
