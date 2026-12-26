//! Openwater v3 Archipelago shared geometry (Step 03, Issue #5).
//!
//! 100% open ocean on layer 0 with sixteen `S x S`-cell Reef Atolls
//! (layer 0 + layer 1, mask `3`) on a 4×4 3,000-unit grid. The core hotspot
//! (mask `2` = layer 1) can only land inside a Reef Atoll. This module is
//! pure geometry: it never changes `terrain.rs` (Tidepool) behaviour, and
//! the server auto-detects the mode from the map (`is_archipelago_map`).

use crate::map::TerrainMap;

pub const WORLD_U: f64 = 10_000.0;
pub const CELL_U: f64 = 25.0;
/// Reef Atoll edge in cells for the shipped map (S in the plan sweep).
pub const SQUARE_CELLS: usize = 4;
/// Atoll square origins in cells along both axes (3,000u spacing).
pub const ORIGINS: [usize; 4] = [18, 138, 258, 378];
pub const FREE_MASK: u8 = 3;
pub const HOTSPOT_MASK: u8 = 2;
/// Zone thresholds by distance to the nearest atoll centre.
pub const ZONE0_MAX: f64 = 450.0;
pub const ZONE1_MAX: f64 = 1150.0;
/// Shop reach: within this distance of any atoll centre.
pub const TOWN_RADIUS: f64 = 140.0;
/// Spawn clearance kept from every atoll centre and the active hotspot.
pub const SPAWN_CLEARANCE: f64 = 600.0;

/// Clearance kept from the open-water corridors between adjacent atolls.
pub const CORRIDOR_CLEARANCE: f64 = 250.0;

pub const ZONE_REEF_SHALLOWS: u8 = 0;
pub const ZONE_MID_SEA: u8 = 1;
pub const ZONE_ABYSSAL: u8 = 2;

/// Centre (world units) of the square whose origin cell is `origin`.
#[inline]
pub const fn centre_of(origin: usize, s: usize) -> f64 {
    (origin as f64 + s as f64 / 2.0) * CELL_U
}

const ATOLL_NAMES: [&str; 16] = [
    "Coral Keys", "Pelican Shoal", "Siren Atoll", "Driftwood Cay",
    "Tidebreaker", "Emerald Reef", "Gale Harbor", "Amber Shoal",
    "Sunken Spire", "Marlin Cay", "Kraken Reach", "Pearl Basin",
    "Stormwatch", "Cobalt Reef", "Trident Key", "Abyssal Gate",
];

/// The 16 named Reef Atolls for a square size `s`: (name, cx, cy),
/// row-major over y origins then x origins.
pub fn atolls_for(s: usize) -> [(&'static str, f64, f64); 16] {
    let mut out = [("", 0.0, 0.0); 16];
    let mut i = 0;
    for &oy in &ORIGINS {
        for &ox in &ORIGINS {
            out[i] = (ATOLL_NAMES[i], centre_of(ox, s), centre_of(oy, s));
            i += 1;
        }
    }
    out
}

/// The 16 named Reef Atolls of the shipped map (exact centres match
/// `data/archipelago_terrain.txt`).
pub const ATOLLS: [(&str, f64, f64); 16] = {
    let mut out = [("", 0.0, 0.0); 16];
    let mut i = 0;
    while i < 4 {
        let mut j = 0;
        while j < 4 {
            out[i * 4 + j] = (
                ATOLL_NAMES[i * 4 + j],
                centre_of(ORIGINS[j], SQUARE_CELLS),
                centre_of(ORIGINS[i], SQUARE_CELLS),
            );
            j += 1;
        }
        i += 1;
    }
    out
};

/// (index, Euclidean distance) of the nearest atoll centre to (x, y).
pub fn nearest_atoll(x: f64, y: f64) -> (usize, f64) {
    let mut best = (0usize, f64::INFINITY);
    for (i, &(_, cx, cy)) in ATOLLS.iter().enumerate() {
        let d = ((x - cx) * (x - cx) + (y - cy) * (y - cy)).sqrt();
        if d < best.1 {
            best = (i, d);
        }
    }
    best
}

/// Casting zone at (x, y): <=450 Reef Shallows, 450..=1150 Mid-Sea
/// Channels, >1150 Abyssal Deep (distance to nearest atoll centre).
pub fn zone_at(x: f64, y: f64) -> u8 {
    let d = nearest_atoll(x, y).1;
    if d <= ZONE0_MAX {
        ZONE_REEF_SHALLOWS
    } else if d <= ZONE1_MAX {
        ZONE_MID_SEA
    } else {
        ZONE_ABYSSAL
    }
}

/// True within 140u of any of the 16 Reef Atoll centres (shop reach).
pub fn at_town(x: f64, y: f64) -> bool {
    nearest_atoll(x, y).1 <= TOWN_RADIUS
}

/// True inside the 250u-wide open-water corridor bands running between
/// adjacent atoll rows/columns, within the `[500, 9500]` atoll span.
pub fn in_corridor(x: f64, y: f64) -> bool {
    let min_c = centre_of(ORIGINS[0], SQUARE_CELLS);
    let max_c = centre_of(ORIGINS[3], SQUARE_CELLS);
    let near_y = ORIGINS.iter().any(|&oy| (y - centre_of(oy, SQUARE_CELLS)).abs() < CORRIDOR_CLEARANCE);
    let near_x = ORIGINS.iter().any(|&ox| (x - centre_of(ox, SQUARE_CELLS)).abs() < CORRIDOR_CLEARANCE);
    (x >= min_c && x <= max_c && near_y) || (y >= min_c && y <= max_c && near_x)
}

/// Open water: anywhere inside the world bounds.
pub fn is_open_water(x: f64, y: f64) -> bool {
    x >= 0.0 && y >= 0.0 && x <= WORLD_U && y <= WORLD_U
}

/// Build the Archipelago map for square size `s`: every cell `'1'`
/// (layer 0) except the 16 atolls, which are `'3'` (layers 0+1).
pub fn map_with(s: usize) -> TerrainMap {
    let g = crate::core::core().terrain.grid;
    let mut cells = vec![1u8; g * g];
    for &oy in &ORIGINS {
        for &ox in &ORIGINS {
            for r in oy..oy + s {
                for c in ox..ox + s {
                    cells[r * g + c] = 3;
                }
            }
        }
    }
    TerrainMap::from_cells(cells).with_layers(FREE_MASK, HOTSPOT_MASK)
}

/// The shipped Archipelago map (square size `SQUARE_CELLS`).
pub fn archipelago_map() -> TerrainMap {
    map_with(SQUARE_CELLS)
}

/// True iff `map` is an Archipelago map: nothing blocked, exactly 2 used
/// layers, `free 3`, `hotspot 2`. Stock Tidepool (4 layers) is false.
pub fn is_archipelago_map(map: &TerrainMap) -> bool {
    map.free == FREE_MASK
        && map.hot == HOTSPOT_MASK
        && map.layers == 2
        && !map.cells.is_empty()
        && map.cells.iter().all(|&c| c != 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::terrain::tidepool_map;

    #[test]
    fn atoll_centres_match_the_16_squares() {
        assert_eq!(ATOLLS.len(), 16);
        assert_eq!(ORIGINS, [18, 138, 258, 378]);
        for &o in &ORIGINS {
            assert!(o + SQUARE_CELLS <= 400, "square at {o} must stay inside [0..400)");
        }
        let grid = [500.0f64, 3500.0, 6500.0, 9500.0];
        let want: Vec<(f64, f64)> = grid
            .iter()
            .flat_map(|&y| grid.iter().map(move |&x| (x, y)))
            .collect();
        for ((name, cx, cy), (wx, wy)) in ATOLLS.iter().zip(&want) {
            assert!((cx - wx).abs() < 1e-9 && (cy - wy).abs() < 1e-9, "{name} at ({cx},{cy}) want ({wx},{wy})");
        }
        assert_eq!(ATOLLS[0].0, "Coral Keys");
        assert_eq!(ATOLLS[5].0, "Emerald Reef");
        assert_eq!((ATOLLS[5].1, ATOLLS[5].2), (3500.0, 3500.0));
        assert_eq!(ATOLLS[15].0, "Abyssal Gate");
        assert_eq!(atolls_for(SQUARE_CELLS), ATOLLS);
        // exact 3,000u spacing along both axes
        assert!((ATOLLS[1].1 - ATOLLS[0].1 - 3000.0).abs() < 1e-9);
        assert!((ATOLLS[4].2 - ATOLLS[0].2 - 3000.0).abs() < 1e-9);
        for row in ATOLLS.chunks(4) {
            for pair in row.windows(2) {
                assert!((pair[1].1 - pair[0].1 - 3000.0).abs() < 1e-9);
            }
        }
    }

    #[test]
    fn map_is_valid_open_and_detected() {
        let m = archipelago_map();
        let s = m.validate().unwrap_or_else(|e| panic!("{e:?}"));
        assert_eq!((s.layers, s.blocked), (2, 0));
        assert_eq!((m.free, m.hot), (3, 2));
        let hot_cells = 16 * SQUARE_CELLS * SQUARE_CELLS;
        assert_eq!(hot_cells, 256);
        assert_eq!(m.cells.iter().filter(|&&c| c == 3).count(), hot_cells);
        assert_eq!(m.cells.iter().filter(|&&c| c == 1).count(), 400 * 400 - hot_cells);
        assert_eq!(m.cells.iter().filter(|&&c| c == 0).count(), 0);
        assert!(is_archipelago_map(&m));
        assert!(is_archipelago_map(&map_with(5)));
        assert!(!is_archipelago_map(&tidepool_map()), "stock Tidepool must stay Tidepool mode");
        assert!(!is_archipelago_map(&TerrainMap::open()));
    }

    #[test]
    fn corridor_bands_pockets_boundaries_and_ends() {
        // Horizontal/vertical corridor midpoints between adjacent pads.
        assert!(in_corridor(2000.0, 500.0));
        assert!(in_corridor(500.0, 2000.0));
        assert!(in_corridor(8000.0, 6500.0));
        assert!(in_corridor(9500.0, 8000.0));
        // Open pockets between corridor rows/columns.
        assert!(!in_corridor(2000.0, 2000.0));
        assert!(!in_corridor(5000.0, 5000.0));
        // Boundary: 249u inside vs 250u off a corridor.
        assert!(in_corridor(2000.0, 749.0));
        assert!(!in_corridor(2000.0, 750.0));
        assert!(in_corridor(2000.0, 251.0));
        assert!(!in_corridor(2000.0, 250.0));
        assert!(in_corridor(749.0, 2000.0));
        assert!(!in_corridor(750.0, 2000.0));
        // Outside the [500, 9500] end caps.
        assert!(!in_corridor(200.0, 500.0));
        assert!(!in_corridor(9800.0, 500.0));
        assert!(!in_corridor(500.0, 200.0));
        assert!(!in_corridor(500.0, 9800.0));
    }

    #[test]
    fn zones_town_and_water() {
        let (cx, cy) = (ATOLLS[5].1, ATOLLS[5].2); // Emerald Reef
        assert_eq!((cx, cy), (3500.0, 3500.0));
        assert_eq!(nearest_atoll(cx, cy), (5, 0.0));
        assert_eq!(zone_at(cx, cy), 0);
        assert_eq!(zone_at(cx + 450.0, cy), 0);
        assert_eq!(zone_at(cx + 451.0, cy), 1);
        assert_eq!(zone_at(cx + 1150.0, cy), 1);
        assert_eq!(zone_at(cx + 1151.0, cy), 2);
        // (0,0) is 707.1u from the nearest atoll (500,500): Mid-Sea.
        assert_eq!(nearest_atoll(0.0, 0.0), (0, 500.0f64.hypot(500.0)));
        assert_eq!(zone_at(0.0, 0.0), 1);
        // (2000,2000) is 2121.3u from the nearest atoll: Abyssal Deep.
        assert_eq!(nearest_atoll(2000.0, 2000.0), (0, 1500.0f64.hypot(1500.0)));
        assert_eq!(zone_at(2000.0, 2000.0), 2);
        assert!(at_town(cx + 140.0, cy));
        assert!(!at_town(cx + 141.0, cy));
        assert!(is_open_water(0.0, 0.0) && is_open_water(10_000.0, 10_000.0));
        assert!(!is_open_water(-1.0, 0.0) && !is_open_water(0.0, 10_001.0));
    }

    /// Pad column/row of a point known to lie on a Reef Atoll pad
    /// (`[450+3000c, 550+3000c]` on each axis).
    fn pad_of(x: f64, y: f64) -> (i64, i64) {
        let axis = |v: f64| {
            let idx = ((v - 450.0) / 3000.0).floor() as i64;
            assert!(
                (0..4).contains(&idx) && v >= 450.0 + 3000.0 * idx as f64
                    && v <= 550.0 + 3000.0 * idx as f64,
                "point {v} not on any pad"
            );
            idx
        };
        (axis(x), axis(y))
    }

    #[test]
    fn hotspot_jumps_are_axis_aligned_across_adjacent_pads() {
        let m = archipelago_map();
        for seed in 0..50u64 {
            let mut p = crate::core::HotspotPath::new(seed, &m);
            assert!(m.hot_at(p.x, p.y), "seed {seed} period 0 must land on hot_at");
            let mut pad = pad_of(p.x, p.y);
            for k in 1..=100u64 {
                let (x0, y0) = (p.x, p.y);
                p.advance(&m);
                assert!(m.hot_at(p.x, p.y), "seed {seed} period {k} must land on hot_at");
                let next = pad_of(p.x, p.y);
                let (dc, dr) = (next.0 - pad.0, next.1 - pad.1);
                let (dx, dy) = (p.x - x0, p.y - y0);
                let ok_axis = (dc == 0 && dr.abs() == 1) || (dr == 0 && dc.abs() == 1);
                assert!(
                    ok_axis,
                    "seed {seed} period {k}: jump from pad {pad:?} to {next:?} is not axis-adjacent \
                     at ({x0},{y0}) -> ({}, {}) delta ({dx}, {dy}); snap fallback? cell centre?",
                    p.x, p.y
                );
                if dr == 0 {
                    assert!(dc.abs() == 1);
                    let along = dx.abs();
                    let orth = dy.abs();
                    assert!(
                        (2900.0..=3000.0 + 1e-6).contains(&along) && orth <= 100.0 + 1e-6,
                        "seed {seed} period {k}: horizontal delta along {along} orth {orth}"
                    );
                } else {
                    assert!(dr.abs() == 1);
                    let along = dy.abs();
                    let orth = dx.abs();
                    assert!(
                        (2900.0..=3000.0 + 1e-6).contains(&along) && orth <= 100.0 + 1e-6,
                        "seed {seed} period {k}: vertical delta along {along} orth {orth}"
                    );
                }
                pad = next;
            }
        }
    }

    /// Gate 4.1 (Step 04): the shipped terrain file parses and
    /// validates, and `HotspotPath` is deterministic and lands only
    /// on hotspot cells (bit 1 set) for 1,000 distinct seeds.
    #[test]
    fn hotspot_path_1000_seeds_on_committed_map() {
        let file = include_str!("../../../data/archipelago_terrain.txt");
        let m = TerrainMap::parse(file).unwrap();
        assert!(m.validate().is_ok(), "committed terrain.txt must validate");
        assert_eq!(m, archipelago_map());
        for seed in 0..1000u64 {
            let mut p = crate::core::HotspotPath::new(seed, &m);
            let mut q = crate::core::HotspotPath::new(seed, &m);
            for _ in 0..6 {
                assert_eq!((p.x, p.y), (q.x, q.y), "seed {seed} must be deterministic");
                let cell = TerrainMap::cell_of(p.x as f32, p.y as f32);
                assert!(m.mask(cell) & HOTSPOT_MASK != 0, "seed {seed} hotspot at ({}, {}) mask {:X} lacks bit 1", p.x, p.y, m.mask(cell));
                assert!(m.hot_at(p.x, p.y), "seed {seed} hot_at must agree");
                p.advance(&m);
                q.advance(&m);
            }
        }
    }

    #[test]
    fn committed_map_matches_generator() {
        let file = include_str!("../../../data/archipelago_terrain.txt");
        let m = TerrainMap::parse(file).unwrap();
        assert_eq!(m, archipelago_map(), "data/archipelago_terrain.txt is stale: cargo run -p tide --example gen_archipelago > data/archipelago_terrain.txt");
    }
}
