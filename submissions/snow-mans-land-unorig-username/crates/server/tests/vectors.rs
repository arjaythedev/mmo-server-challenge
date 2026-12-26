//! Cross-language vectors for the browser client (web/js/predict.js, web/js/forecast.js), made from the
//! real `tide::core` functions. `cargo test -p snow-mans-land-server --test vectors -- --ignored`
//! rewrites web/test/vectors.json; the normal test fails if the committed file has drifted.
//!
//! Format: `hotspot` = [{seed: "<u64 decimal>", pos: [[x, y] x 21], pass: [[x, y] x 20]}] on the shipped terrain.txt:
//! `pos` the drops (f64, periods 0..=20), `pass` the Yeti Pass `Royal::on_jump` sets at jumps 1..=20 (f32).
//! `step` = [{x, y, dx, dy, ux, uy, ox, oy}] where every value is the f32 bit pattern as a u32
//! `paint` = {window, window_clamped, minimap}: whole frames (len, op, payload as byte arrays) written by the real
//! `ext.rs` writers from a known paint state, with `tick`, `cx`, `cy` and the expected `cells` (stored values, row-major).
//! `scores_v2` = one whole SCORES frame with 2 events and its decoded fields.
//! (x, y, dx, dy are the inputs, ux/uy = unit_dir(dx, dy), ox/oy = step_pos(x, y, ux, uy)).

use serde_json::{json, Value};
use snow_mans_land_server::ext;
use snow_mans_land_server::game::{Paint, Royal, PAINT};
use tide::core::{step_pos, unit_dir, HotspotPath};
use tide::map::TerrainMap;
use tide::rng::SplitMix64;

/// On the shipped map seed 55's period 0 misses the pads 1,000 times and snaps to the nearest pad cell.
const SEEDS: [u64; 5] = [0, 1, 42, (1 << 63) + 7, 55];
const PERIODS: usize = 21;
const CASES: usize = 200;

fn bits(v: f32) -> u32 {
    v.to_bits()
}

fn hotspot() -> Value {
    let map = TerrainMap::load(concat!(env!("CARGO_MANIFEST_DIR"), "/../../terrain.txt")).unwrap();
    Value::Array(
        SEEDS
            .iter()
            .map(|&seed| {
                let (mut p, mut r) = (HotspotPath::new(seed, &map), Royal::new());
                let (mut pos, mut pass) = (vec![json!([p.x, p.y])], Vec::new());
                for _ in 1..PERIODS {
                    let from = (p.x, p.y);
                    p.advance(&map);
                    r.on_jump(from, (p.x, p.y));
                    pos.push(json!([p.x, p.y]));
                    pass.push(json!(r.pass.unwrap()));
                }
                json!({ "seed": seed.to_string(), "pos": pos, "pass": pass })
            })
            .collect(),
    )
}

fn step() -> Value {
    let mut r = SplitMix64(0x5EED_0012);
    let mut cases = Vec::new();
    for i in 0..CASES {
        let coord = |r: &mut SplitMix64| match r.below(8) {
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

/// A known paint state: random footprints plus a few splats, and one solid 8 x 8 region of team 2 so the
/// minimap has a majority run and a tie case (region (1, 0): 32 cells of value 1, 32 of value 4: lowest wins).
fn paint_state() -> Paint {
    let mut p = Paint::new();
    let mut r = SplitMix64(0xA1_17);
    for _ in 0..30_000 {
        p.set(r.below((PAINT * PAINT) as u32) as usize, r.below(4) as u8, |_, _| {});
    }
    for (x, y, rc, t) in [(2_600.0, 3_900.0, 8, 1), (2_700.0, 4_000.0, 5, 3), (9_990.0, 9_990.0, 16, 0), (30.0, 40.0, 3, 2)] {
        p.splat(x, y, rc, t, |_, _| {});
    }
    for y in 0..8 {
        for x in 0..8 {
            p.set(y * PAINT + 16 + x, 2, |_, _| {});
        }
    }
    for y in 0..8 {
        for x in 0..8 {
            p.set(y * PAINT + 8 + x, if y < 4 { 0 } else { 3 }, |_, _| {});
        }
    }
    p
}

fn frame_json(out: &[u8]) -> Value {
    Value::Array(out.iter().map(|&b| json!(b)).collect())
}

fn paint() -> Value {
    let p = paint_state();
    let window = |tick: u32, cx: u16, cy: u16| {
        let mut out = Vec::new();
        ext::paint_window(&mut out, tick, &p, cx, cy);
        let (ex, ey) = ((cx as usize).min(PAINT - 32), (cy as usize).min(PAINT - 24));
        let cells: Vec<u8> = (ey..ey + 24).flat_map(|y| (ex..ex + 32).map(move |x| (y, x))).map(|(y, x)| p.get(y * PAINT + x)).collect();
        json!({ "tick": tick, "cx": ex, "cy": ey, "frame": frame_json(&out), "cells": cells })
    };
    let mut mm = Vec::new();
    ext::minimap(&mut mm, 4321, &p);
    let cells: Vec<u8> = (0..2500)
        .map(|r| {
            let (x0, y0) = (r % 50 * 8, r / 50 * 8);
            let mut n = [0u32; 5];
            for y in y0..y0 + 8 {
                for x in x0..x0 + 8 {
                    n[p.get(y * PAINT + x) as usize] += 1;
                }
            }
            (0..5).min_by_key(|&v| (std::cmp::Reverse(n[v]), v)).unwrap() as u8
        })
        .collect();
    json!({
        "window": window(1234, 100, 150),
        "window_clamped": window(1235, 399, 399),
        "minimap": { "tick": 4321, "frame": frame_json(&mm), "cells": cells },
    })
}

/// One whole SCORES v2 frame with 2 events, and the fields it was built from.
fn scores_v2() -> Value {
    let events = [
        ext::Event { id: 7, kind: ext::TOPPLE, team: 0x21, x: 5000, y: 4000 },
        ext::Event { id: 3, kind: 6, team: 3, x: 10_000, y: 0 },
    ];
    let f = ext::ScoresFrame { tick: 1240, territory: &[100, 200, 0, 4_000_000_000], players: &[5, 0, 300, 70_000], stocking: &[0, 80, 300, 70_000], target: 166, crowns_loads: 0xB61C, pass: 0x87, win: 0x86, queen: (5000, 0xFFFF), points: 123, rank: 9 };
    let mut out = Vec::new();
    ext::scores(&mut out, &f, &events);
    let ev: Vec<Value> = events.iter().map(|e| json!({ "id": e.id, "kind": e.kind, "team": e.team, "x": e.x, "y": e.y })).collect();
    json!({
        "frame": frame_json(&out),
        "tick": 1240, "territory": [100, 200, 0, 4_000_000_000u32], "players": [5, 0, 300, 65535], "stocking": [0, 80, 300, 65535], "stocking_target": 166,
        "crowns_loads": 0xB61C, "pass": 0x87, "win": 0x86, "queen": [5000, 0xFFFF], "points": 123, "rank": 9, "events": ev,
    })
}

fn generate() -> String {
    let mut s = serde_json::to_string_pretty(&json!({ "hotspot": hotspot(), "step": step(), "paint": paint(), "scores_v2": scores_v2() })).unwrap();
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
