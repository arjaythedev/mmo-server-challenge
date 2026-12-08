use snow_mans_land_server::{run, Config};

fn parse<T: std::str::FromStr>(flag: &str, val: &str) -> T {
    val.parse().unwrap_or_else(|_| panic!("bad value for {flag}: {val}"))
}

fn main() -> std::io::Result<()> {
    let mut cfg = Config {
        bind: "0.0.0.0".parse().unwrap(),
        port: 7000,
        seed: std::env::var("HOTSPOT_SEED").ok().and_then(|s| s.parse().ok()).unwrap_or(0),
        workers: 8,
        start_tick: 0,
    };
    let mut args = std::env::args().skip(1);
    while let Some(flag) = args.next() {
        let val = args.next().unwrap_or_else(|| panic!("{flag} needs a value"));
        match flag.as_str() {
            "--port" => cfg.port = parse(&flag, &val),
            "--seed" => cfg.seed = parse(&flag, &val),
            "--workers" => cfg.workers = parse(&flag, &val),
            "--bind" => cfg.bind = parse(&flag, &val),
            _ => panic!("unknown flag {flag}"),
        }
    }
    run(cfg)
}
