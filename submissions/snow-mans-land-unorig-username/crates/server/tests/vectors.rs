//! Cross-language vectors for the browser client (web/js/predict.js, web/js/forecast.js), made from the
//! real `tide::core` functions. `cargo test -p snow-mans-land-server --test vectors -- --ignored`
//! rewrites web/test/vectors.json; the normal test fails if the committed file has drifted.
//!
//! Format: `hotspot` = [{seed: "<u64 decimal>", pos: [[x, y] x 21]}] (f64, periods 0..=20).
//! `step` = [{x, y, dx, dy, ux, uy, ox, oy}] where every value is the f32 bit pattern as a u32
//! (x, y, dx, dy are the inputs, ux/uy = unit_dir(dx, dy), ox/oy = step_pos(x, y, ux, uy)).

use serde_json::{json, Value};
use tide::core::{step_pos, unit_dir, HotspotPath};
use tide::map::TerrainMap;
use tide::rng::SplitMix64;

const SEEDS: [u64; 4] = [0, 1, 42, (1 << 63) + 7];
const PERIODS: usize = 21;
const CASES: usize = 200;

fn bits(v: f32) -> u32 {
    v.to_bits()
}

fn hotspot() -> Value {
    let open = TerrainMap::open();
    Value::Array(
        SEEDS
            .iter()
            .map(|&seed| {
                let mut p = HotspotPath::new(seed, &open);
                let mut pos = vec![json!([p.x, p.y])];
                for _ in 1..PERIODS {
                    p.advance(&open);
                    pos.push(json!([p.x, p.y]));
                }
                json!({ "seed": seed.to_string(), "pos": pos })
            })
            .collect(),
    )
}

fn step() -> Value {
    let mut r = SplitMix64(0x5EED_0012);
    let mut cases = Vec::new();
    for i in 0..CASES {
        let mut coord = |r: &mut SplitMix64| match r.below(8) {
            0 => 0.0f32,
            1 => 10_000.0,
            2 => 9_998.0,
            3 => 2.0,
            _ => (r.f64() * 10_000.0) as f32,
        };
        let (x, y) = (coord(&mut r), coord(&mut r));
        // the last 8 cases feed non-finite or degenerate directions through unit_dir
        let (dx, dy) = match i {
            192 => (f32::NAN, 1.0),
            193 => (1.0, f32::INFINITY),
            194 => (f32::NEG_INFINITY, f32::NAN),
            195 => (0.0, 0.0),
            196 => (1e-7, -1e-7),
            197 => (-0.0, -0.0),
            198 => (f32::MAX, f32::MAX), // dx*dx overflows to inf: stop
            199 => (-1.0, 0.0),
            _ if i % 5 == 0 => (((r.f64() * 2.0 - 1.0) * 100.0) as f32, ((r.f64() * 2.0 - 1.0) * 100.0) as f32),
            _ => (((r.f64() * 2.0 - 1.0) * 1.5) as f32, ((r.f64() * 2.0 - 1.0) * 1.5) as f32),
        };
        let (ux, uy) = unit_dir(dx, dy);
        let (ox, oy) = step_pos(x, y, ux, uy);
        cases.push(json!({
            "x": bits(x), "y": bits(y), "dx": bits(dx), "dy": bits(dy),
            "ux": bits(ux), "uy": bits(uy), "ox": bits(ox), "oy": bits(oy),
        }));
    }
    Value::Array(cases)
}

fn generate() -> String {
    let mut s = serde_json::to_string_pretty(&json!({ "hotspot": hotspot(), "step": step() })).unwrap();
    s.push('\n');
    s
}

fn path() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web/test/vectors.json")
}

#[test]
#[ignore = "writes web/test/vectors.json"]
fn write_vectors() {
    std::fs::write(path(), generate()).unwrap();
}

#[test]
fn committed_vectors_match_the_rust_code() {
    let on_disk = std::fs::read_to_string(path()).expect("web/test/vectors.json: run the ignored write_vectors test");
    assert!(on_disk == generate(), "web/test/vectors.json has drifted; rerun the ignored write_vectors test");
}
