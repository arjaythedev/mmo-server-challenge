use snow_mans_land_server::{load_terrain, run, Config};

fn parse<T: std::str::FromStr>(flag: &str, val: &str) -> T {
    val.parse().unwrap_or_else(|_| panic!("bad value for {flag}: {val}"))
}

fn main() -> std::io::Result<()> {
    // before the arenas exist, so none of them is ever a huge page khugepaged would stall us compacting
    if std::env::var_os("SML_THP_OFF").is_some() {
        let z: libc::c_ulong = 0;
        // SAFETY: prctl with integer arguments has no memory effects.
        if unsafe { libc::prctl(libc::PR_SET_THP_DISABLE, 1 as libc::c_ulong, z, z, z) } != 0 {
            eprintln!("SML_THP_OFF: prctl failed: {}", std::io::Error::last_os_error());
        }
    }
    let (mut bind, mut port, mut workers, mut terrain) = ("0.0.0.0".parse().unwrap(), 7000, 8, None);
    let mut seed = std::env::var("HOTSPOT_SEED").ok().and_then(|s| s.parse().ok()).unwrap_or(0);
    let mut args = std::env::args().skip(1);
    while let Some(flag) = args.next() {
        let val = args.next().unwrap_or_else(|| panic!("{flag} needs a value"));
        match flag.as_str() {
            "--port" => port = parse(&flag, &val),
            "--seed" => seed = parse(&flag, &val),
            "--workers" => workers = parse(&flag, &val),
            "--bind" => bind = parse(&flag, &val),
            "--terrain" => terrain = Some(val),
            _ => panic!("unknown flag {flag}"),
        }
    }
    let map = load_terrain(terrain.as_deref(), "terrain.txt").unwrap_or_else(|e| panic!("terrain: {e}"));
    run(Config { bind, port, seed, workers, start_tick: 0, map })
}
