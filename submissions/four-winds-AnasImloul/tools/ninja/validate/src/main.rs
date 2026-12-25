use tide::core::HotspotPath;
use tide::map::TerrainMap;

fn main() {
    let path = std::env::args().nth(1).unwrap_or_else(|| "terrain.txt".into());
    let map = TerrainMap::load(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
    match map.validate() {
        Ok(s) => println!("{path}: valid: {} layers, {} cells, {} blocked ({:.2}%), {} states", s.layers, s.cells, s.blocked, 100.0 * s.blocked_share(), s.states),
        Err(errs) => {
            for e in &errs {
                eprintln!("{path}: {e}");
            }
            std::process::exit(1);
        }
    }
    let mut bad = 0;
    for seed in 0..20u64 {
        let mut p = HotspotPath::new(seed, &map);
        for _ in 0..200 {
            if !map.hot_at(p.x, p.y) {
                bad += 1;
            }
            p.advance(&map);
        }
    }
    println!("hotspot: 20 seeds x 200 periods, {bad} on a cell without the hotspot layer");
}
