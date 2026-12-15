//! Openwater v3 Archipelago shared geometry (Step 03, Issue #5).
//!
//! 100% open ocean on layer 0 with nine `S x S`-cell Reef Atolls
//! (layer 0 + layer 1, mask `3`) on a 3,000-unit grid. The core hotspot
//! (mask `2` = layer 1) can only land inside a Reef Atoll. This module is
//! pure geometry: it never changes `terrain.rs` (Tidepool) behaviour, and
//! the server auto-detects the mode from the map (`is_archipelago_map`).

use crate::map::TerrainMap;

pub const WORLD_U: f64 = 10_000.0;
pub const CELL_U: f64 = 25.0;
/// Reef Atoll edge in cells for the shipped map (S in the plan sweep).
pub const SQUARE_CELLS: usize = 7;
/// Atoll square origins in cells along both axes (3,000u spacing).
pub const ORIGINS: [usize; 3] = [68, 188, 308];
pub const FREE_MASK: u8 = 3;
pub const HOTSPOT_MASK: u8 = 2;
/// Zone thresholds by distance to the nearest atoll centre.
pub const ZONE0_MAX: f64 = 450.0;
pub const ZONE1_MAX: f64 = 1150.0;
/// Shop reach: within this distance of any atoll centre.
pub const TOWN_RADIUS: f64 = 140.0;
/// Spawn clearance kept from every atoll centre.
pub const SPAWN_CLEARANCE: f64 = 500.0;

pub const ZONE_REEF_SHALLOWS: u8 = 0;
pub const ZONE_MID_SEA: u8 = 1;
pub const ZONE_ABYSSAL: u8 = 2;

/// Centre (world units) of the square whose origin cell is `origin`.
#[inline]
pub const fn centre_of(origin: usize, s: usize) -> f64 {
    (origin as f64 + s as f64 / 2.0) * CELL_U
}

/// The 9 named Reef Atolls for a square size `s`: (name, cx, cy),
/// row-major over y origins then x origins.
pub fn atolls_for(s: usize) -> [(&'static str, f64, f64); 9] {
    const NAMES: [&str; 9] = [
        "Coral Keys", "Pelican Shoal", "Siren Atoll",
        "Tidebreaker", "Emerald Reef", "Gale Harbor",
        "Sunken Spire", "Marlin Cay", "Kraken Reach",
    ];
    let mut out = [("", 0.0, 0.0); 9];
    let mut i = 0;
    for &oy in &ORIGINS {
        for &ox in &ORIGINS {
            out[i] = (NAMES[i], centre_of(ox, s), centre_of(oy, s));
            i += 1;
        }
    }
    out
}

/// The 9 named Reef Atolls of the shipped map (exact centres match
/// `data/archipelago_terrain.txt`).
pub const ATOLLS: [(&str, f64, f64); 9] = {
    const NAMES: [&str; 9] = [
        "Coral Keys", "Pelican Shoal", "Siren Atoll",
        "Tidebreaker", "Emerald Reef", "Gale Harbor",
        "Sunken Spire", "Marlin Cay", "Kraken Reach",
    ];
    let mut out = [("", 0.0, 0.0); 9];
    let mut i = 0;
    while i < 3 {
        let mut j = 0;
        while j < 3 {
            out[i * 3 + j] = (
                NAMES[i * 3 + j],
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

/// True within 140u of any of the 9 Reef Atoll centres (shop reach).
pub fn at_town(x: f64, y: f64) -> bool {
    nearest_atoll(x, y).1 <= TOWN_RADIUS
}

/// Open water: anywhere inside the world bounds.
pub fn is_open_water(x: f64, y: f64) -> bool {
    x >= 0.0 && y >= 0.0 && x <= WORLD_U && y <= WORLD_U
}

/// Build the Archipelago map for square size `s`: every cell `'1'`
/// (layer 0) except the 9 atolls, which are `'3'` (layers 0+1).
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
    fn atoll_centres_match_the_9_squares() {
        assert_eq!(ATOLLS.len(), 9);
        let want: Vec<(f64, f64)> = [1787.5f64, 4787.5, 7787.5]
            .iter()
            .flat_map(|&y| [1787.5f64, 4787.5, 7787.5].iter().map(move |&x| (x, y)))
            .collect();
        for ((name, cx, cy), (wx, wy)) in ATOLLS.iter().zip(&want) {
            assert!((cx - wx).abs() < 1e-9 && (cy - wy).abs() < 1e-9, "{name} at ({cx},{cy}) want ({wx},{wy})");
        }
        // exact 3,000u spacing along both axes
        assert_eq!(ATOLLS[0].0, "Coral Keys");
        assert_eq!(ATOLLS[8].0, "Kraken Reach");
        assert!((ATOLLS[1].1 - ATOLLS[0].1 - 3000.0).abs() < 1e-9);
        assert!((ATOLLS[3].2 - ATOLLS[0].2 - 3000.0).abs() < 1e-9);
    }

    #[test]
    fn map_is_valid_open_and_detected() {
        let m = archipelago_map();
        let s = m.validate().unwrap_or_else(|e| panic!("{e:?}"));
        assert_eq!((s.layers, s.blocked), (2, 0));
        assert_eq!((m.free, m.hot), (3, 2));
        assert_eq!(m.cells.iter().filter(|&&c| c == 3).count(), 9 * SQUARE_CELLS * SQUARE_CELLS);
        assert_eq!(m.cells.iter().filter(|&&c| c == 1).count(), 400 * 400 - 9 * SQUARE_CELLS * SQUARE_CELLS);
        assert!(is_archipelago_map(&m));
        assert!(is_archipelago_map(&map_with(5)));
        assert!(!is_archipelago_map(&tidepool_map()), "stock Tidepool must stay Tidepool mode");
        assert!(!is_archipelago_map(&TerrainMap::open()));
    }

    #[test]
    fn zones_town_and_water() {
        let (cx, cy) = (ATOLLS[4].1, ATOLLS[4].2); // Emerald Reef
        assert_eq!(nearest_atoll(cx, cy), (4, 0.0));
        assert_eq!(zone_at(cx, cy), 0);
        assert_eq!(zone_at(cx + 450.0, cy), 0);
        assert_eq!(zone_at(cx + 451.0, cy), 1);
        assert_eq!(zone_at(cx + 1150.0, cy), 1);
        assert_eq!(zone_at(cx + 1151.0, cy), 2);
        // far corner of the world is Abyssal Deep
        assert_eq!(zone_at(0.0, 0.0), 2);
        assert!(at_town(cx + 140.0, cy));
        assert!(!at_town(cx + 141.0, cy));
        assert!(is_open_water(0.0, 0.0) && is_open_water(10_000.0, 10_000.0));
        assert!(!is_open_water(-1.0, 0.0) && !is_open_water(0.0, 10_001.0));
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
