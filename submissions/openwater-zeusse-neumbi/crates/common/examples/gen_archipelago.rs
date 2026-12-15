//! Generates the Openwater v3 Archipelago terrain map and audits it.
//!
//!   cargo run -p tide --example gen_archipelago > data/archipelago_terrain.txt
//!   cargo run -p tide --example gen_archipelago -- --both          (S=5 and S=7 audit)
//!   cargo run -p tide --example gen_archipelago -- --s 5 --out /tmp/m.txt
//!
//! Map to stdout (or --out); audit always to stderr. The audit runs a
//! 1,000-seed HotspotPath check (15 periods/seed): jump distances and
//! snap_hotspot fallback rates. A fallback lands exactly on a cell centre
//! ((c+0.5)*25), which a successful continuous draw essentially never does.

use tide::archipelago;
use tide::core::HotspotPath;
use tide::map::TerrainMap;

fn is_cell_centre(x: f64, y: f64) -> bool {
    let cell_centre = |v: f64| (v / 25.0 - 0.5).fract().abs() < 1e-9;
    cell_centre(x) && cell_centre(y)
}

fn audit(map: &TerrainMap, s: usize) {
    let stats = map.validate().unwrap_or_else(|e| {
        eprintln!("S={s}: INVALID map: {e:?}");
        std::process::exit(1);
    });
    eprintln!(
        "S={s}: valid {} layers, {} cells, {:.2}% blocked, free {:X} hotspot {:X}, atoll cells {}",
        stats.layers, stats.cells,
        100.0 * stats.blocked_share(), map.free, map.hot,
        map.cells.iter().filter(|&&c| c == 3).count()
    );
    let (mut fb0, mut fb_rest, mut n_rest) = (0u32, 0u32, 0u32);
    let (mut mn, mut mx, mut sum, mut n) = (f64::INFINITY, 0.0f64, 0.0f64, 0u64);
    for seed in 0..1000u64 {
        let mut p = HotspotPath::new(seed, map);
        if is_cell_centre(p.x, p.y) {
            fb0 += 1;
        }
        for _ in 0..14 {
            let (x0, y0) = (p.x, p.y);
            p.advance(map);
            let d = ((p.x - x0).powi(2) + (p.y - y0).powi(2)).sqrt();
            mn = mn.min(d);
            mx = mx.max(d);
            sum += d;
            n += 1;
            n_rest += 1;
            if is_cell_centre(p.x, p.y) {
                fb_rest += 1;
            }
        }
    }
    eprintln!(
        "S={s}: 1000 seeds x 15 periods: jump min {:.1}u mean {:.1}u max {:.1}u (n={n}); \
         snap fallback period0 {fb0}/1000 ({:.2}%), periods 1..14 {fb_rest}/{n_rest} ({:.3}%)",
        mn, sum / n as f64, mx,
        100.0 * fb0 as f64 / 1000.0,
        100.0 * fb_rest as f64 / n_rest.max(1) as f64
    );
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut s: Option<usize> = None;
    let mut both = false;
    let mut out: Option<String> = None;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--both" => both = true,
            "--s" => {
                i += 1;
                s = args.get(i).and_then(|v| v.parse().ok());
            }
            "--out" => {
                i += 1;
                out = args.get(i).cloned();
            }
            other => {
                eprintln!("gen_archipelago: unknown arg {other:?} (usage: [--s 5|7] [--both] [--out FILE])");
                std::process::exit(64);
            }
        }
        i += 1;
    }
    let chosen = s.unwrap_or(archipelago::SQUARE_CELLS);
    if both {
        audit(&archipelago::map_with(5), 5);
        audit(&archipelago::map_with(7), 7);
    } else {
        audit(&archipelago::map_with(chosen), chosen);
    }
    let text = archipelago::map_with(chosen).to_text();
    match out {
        Some(path) => {
            std::fs::write(&path, &text).unwrap_or_else(|e| panic!("{path}: {e}"));
            eprintln!("wrote {chosen}x{chosen} map to {path}");
        }
        None => print!("{text}"),
    }
}
