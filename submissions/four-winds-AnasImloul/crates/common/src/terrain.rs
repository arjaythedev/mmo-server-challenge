//! The map is a pure function, so the server, bot and client always agree.
//!
//! ```text
//! x: 0 ── coast_x(y) ── +500 ──────── 4500 ──────────── 10000
//!    LAND │ SHORE water │  NEARSHORE   │    OFFSHORE      │
//! ```
//! Piers stick out of the coast every 500 units; each of the 10 towns has a
//! building (fish house + shop) on land and a dock where you board your boat.
//!
//! This geometry is for drawing and for Tidepool's own rules (casting, zones,
//! towns). Where a player can *stand* is the core terrain map
//! (`data/tidepool_terrain.txt`, see `tidepool_map` below and crate::map),
//! generated from this geometry so the two always line up.

pub const WORLD: f32 = 10000.0;
pub const SHORE_WIDTH: f64 = 500.0;
pub const OFFSHORE_X: f64 = 4500.0;
pub const TOWN_COUNT: usize = 10;
pub const TOWN_SPACING: f64 = 1000.0;
pub const TOWN_FIRST_Y: f64 = 500.0;
pub const PIER_SPACING: f64 = 500.0;
pub const PIER_FIRST_Y: f64 = 250.0;
/// Piers and docks are whole 25-unit map cells, so where you can walk is
/// exactly what's drawn: a pier is one row of cells, PIER_CELLS long, from
/// the cell holding the coastline out over the water.
pub const CELL: f64 = 25.0;
pub const PIER_CELLS: f64 = 8.0;
pub const PIER_LENGTH: f64 = PIER_CELLS * CELL;
/// Building sits this far inland of the coast at the town's y.
pub const BUILDING_INLAND: f64 = 60.0;
/// Dock: the row of cells DOCK_DY south of the town, DOCK_CELLS long from the
/// cell holding the coastline.
pub const DOCK_DY: f64 = 40.0;
pub const DOCK_CELLS: f64 = 3.0;

pub const ZONE_SHORE: u8 = 0;
pub const ZONE_NEARSHORE: u8 = 1;
pub const ZONE_OFFSHORE: u8 = 2;

/// What a player is drawn in (the low 2 bits of STATE flags).
pub const VESSEL_FOOT: u8 = 0;
pub const VESSEL_BAY: u8 = 1;
pub const VESSEL_OFFSHORE: u8 = 2;
pub const VESSEL_SKIFF: u8 = 3;

const TAU: f64 = std::f64::consts::PI * 2.0;

/// x of the coastline at height y. Land is x < coast_x(y).
#[inline]
pub fn coast_x(y: f64) -> f64 {
    1000.0 + 120.0 * (TAU * y / 2500.0).sin() + 60.0 * (TAU * y / 900.0).sin()
}

#[inline]
pub fn town_y(i: usize) -> f64 {
    TOWN_FIRST_Y + TOWN_SPACING * i as f64
}

/// Index of the nearest town to height y.
#[inline]
pub fn nearest_town(y: f64) -> usize {
    let i = ((y - TOWN_FIRST_Y) / TOWN_SPACING).round();
    i.clamp(0.0, (TOWN_COUNT - 1) as f64) as usize
}

/// Fish house + shop position for town i (on land).
#[inline]
pub fn building_pos(i: usize) -> (f64, f64) {
    let ty = town_y(i);
    (coast_x(ty) - BUILDING_INLAND, ty)
}

/// A row of cells starting at the cell that holds the coastline (at the row's
/// centre line) and running `cells` cells out: (x0, x1, y0, y1).
#[inline]
fn coast_strip(y: f64, cells: f64) -> (f64, f64, f64, f64) {
    let y0 = (y / CELL).floor() * CELL;
    let x0 = (coast_x(y0 + CELL / 2.0) / CELL).floor() * CELL;
    (x0, x0 + cells * CELL, y0, y0 + CELL)
}

/// Dock rectangle for town i: (x0, x1, y0, y1), whole map cells. It starts at the coastline and reaches out over the water.
#[inline]
pub fn dock_rect(i: usize) -> (f64, f64, f64, f64) {
    coast_strip(town_y(i) + DOCK_DY, DOCK_CELLS)
}

#[inline]
pub fn on_dock(x: f64, y: f64) -> bool {
    let (x0, x1, y0, y1) = dock_rect(nearest_town(y - DOCK_DY));
    x >= x0 && x < x1 && y >= y0 && y < y1
}

/// Pier k (at y = PIER_FIRST_Y + k * PIER_SPACING): (x0, x1, y0, y1), whole map cells.
#[inline]
pub fn pier_rect(k: usize) -> (f64, f64, f64, f64) {
    coast_strip(PIER_FIRST_Y + PIER_SPACING * k as f64, PIER_CELLS)
}

pub fn pier_count() -> usize {
    ((WORLD as f64 - PIER_FIRST_Y) / PIER_SPACING).floor() as usize + 1
}

#[inline]
pub fn on_pier(x: f64, y: f64) -> bool {
    let k = ((y - PIER_FIRST_Y) / PIER_SPACING).round();
    if k < 0.0 || k as usize >= pier_count() {
        return false;
    }
    let (x0, x1, y0, y1) = pier_rect(k as usize);
    x >= x0 && x < x1 && y >= y0 && y < y1
}

#[inline]
pub fn in_bounds(x: f64, y: f64) -> bool {
    x >= 0.0 && y >= 0.0 && x <= WORLD as f64 && y <= WORLD as f64
}

#[inline]
pub fn is_land(x: f64, y: f64) -> bool {
    x < coast_x(y)
}

/// Zone of a water point (meaningless on land).
#[inline]
pub fn zone_at(x: f64, y: f64) -> u8 {
    if x < coast_x(y) + SHORE_WIDTH {
        ZONE_SHORE
    } else if x < OFFSHORE_X {
        ZONE_NEARSHORE
    } else {
        ZONE_OFFSHORE
    }
}

/// Open water: not land, not a pier or dock.
#[inline]
pub fn is_open_water(x: f64, y: f64) -> bool {
    !is_land(x, y) && !on_pier(x, y) && !on_dock(x, y)
}

/// Distance to the nearest town building.
pub fn near_building(x: f64, y: f64, radius: f64) -> Option<usize> {
    let i = nearest_town(y);
    let (bx, by) = building_pos(i);
    let (dx, dy) = (x - bx, y - by);
    if dx * dx + dy * dy <= radius * radius {
        Some(i)
    } else {
        None
    }
}

/// Tidepool's layers (core terrain): 0 = on foot, then one per boat. The
/// skiff (layer 1) is free and stays in shore water; a bought boat unlocks its
/// layer: the bay boat (2) adds nearshore water, the offshore boat (3) all water.
pub const LAYER_FOOT: u8 = 0;
pub const LAYER_SKIFF: u8 = 1;
pub const LAYER_BAY: u8 = 2;
pub const LAYER_OFFSHORE: u8 = 3;
/// map header: layers every new player has (foot + skiff), and where the
/// core hotspot (Tidepool's Big Frenzy) may land: skiff water (shore water and docks)
pub const FREE_LAYERS: u8 = 0b0011;
pub const HOTSPOT_LAYERS: u8 = 0b0010;

/// The layer of the boat with this level (0 = skiff, 1 = bay, 2 = offshore).
#[inline]
pub fn boat_layer(level: u8) -> u8 {
    LAYER_SKIFF + level
}

/// Drawing: which vessel a player on `layer` is in.
#[inline]
pub fn vessel_of_layer(layer: u8) -> u8 {
    match layer {
        LAYER_SKIFF => VESSEL_SKIFF,
        LAYER_BAY => VESSEL_BAY,
        LAYER_OFFSHORE => VESSEL_OFFSHORE,
        _ => VESSEL_FOOT,
    }
}

/// Tidepool's core terrain map, from the geometry above. Per 25 x 25 cell:
/// - a dock cell -> `F` (every layer: where you launch and land),
/// - a pier cell or a cell whose centre is land -> `1` (foot),
/// - water, by the zone at the cell centre: shore -> `E` (any boat),
///   nearshore -> `C` (bay + offshore boat), offshore -> `8` (offshore boat).
/// Header: `free 3` (foot + skiff), `hotspot 2` (the frenzy lands in skiff water).
///
/// `cargo run -p tide --example gen_terrain > data/tidepool_terrain.txt`
/// writes it; a test keeps the committed file equal to this.
pub fn tidepool_map() -> crate::map::TerrainMap {
    let t = &crate::core::core().terrain;
    let (g, cs) = (t.grid, t.cell);
    assert_eq!(cs, CELL);
    let mut cells = vec![0u8; g * g];
    for r in 0..g {
        for c in 0..g {
            let (cx, cy) = ((c as f64 + 0.5) * cs, (r as f64 + 0.5) * cs);
            cells[r * g + c] = if on_dock(cx, cy) {
                0xF
            } else if on_pier(cx, cy) || is_land(cx, cy) {
                0x1
            } else {
                match zone_at(cx, cy) {
                    ZONE_SHORE => 0xE,
                    ZONE_NEARSHORE => 0xC,
                    _ => 0x8,
                }
            };
        }
    }
    crate::map::TerrainMap::from_cells(cells).with_layers(FREE_LAYERS, HOTSPOT_LAYERS)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::map::{Field, TerrainMap, FAR};

    fn layers_at(m: &TerrainMap, x: f64, y: f64) -> u8 {
        m.mask(TerrainMap::cell_of(x as f32, y as f32))
    }

    #[test]
    fn layout_is_sane() {
        let m = tidepool_map();
        for i in 0..TOWN_COUNT {
            let (bx, by) = building_pos(i);
            assert!(m.allowed_at(bx as f32, by as f32, LAYER_FOOT));
            let (x0, x1, y0, y1) = dock_rect(i);
            // docks are whole cells that allow every layer, and nothing past their edges does
            for x in [x0 + 1.0, (x0 + x1) / 2.0, x1 - 1.0] {
                for y in [y0 + 0.5, y1 - 0.5] {
                    assert!(on_dock(x, y));
                    assert_eq!(layers_at(&m, x, y), 0xF);
                }
            }
            let my = (y0 + y1) / 2.0;
            assert_eq!(layers_at(&m, x1 + 1.0, my), 0xE, "shore water past the dock end");
            assert_eq!(layers_at(&m, (x0 + x1) / 2.0 + CELL, y1 + 1.0) & 1, 0, "water beside the dock isn't walkable");
        }
        assert_eq!(zone_at(2000.0, 100.0), ZONE_NEARSHORE);
        assert_eq!(zone_at(5000.0, 100.0), ZONE_OFFSHORE);
        assert_eq!(layers_at(&m, 2000.0, 100.0), 0xC);
        assert_eq!(layers_at(&m, 5000.0, 100.0), 0x8);
        assert_eq!(layers_at(&m, 700.0, 5000.0), 0x1);
        // piers: walkable along their whole row of cells, water right beside them
        for k in 0..pier_count() {
            let (x0, x1, y0, y1) = pier_rect(k);
            if (0..TOWN_COUNT).any(|i| dock_rect(i).2 == y0) {
                continue;
            }
            assert!(m.allowed_at((x1 - 1.0) as f32, (y0 + 0.5) as f32, LAYER_FOOT));
            assert!(!m.allowed_at((x1 - 1.0) as f32, (y1 + 0.5) as f32, LAYER_FOOT));
            assert!(!m.allowed_at((x1 + 0.5) as f32, (y0 + 0.5) as f32, LAYER_FOOT));
            assert!(x0 < coast_x(y0 + CELL / 2.0) + CELL);
        }
    }

    #[test]
    fn tidepool_map_is_valid_and_committed() {
        let m = tidepool_map();
        let s = m.validate().unwrap_or_else(|e| panic!("{e:?}"));
        assert_eq!((s.layers, s.blocked), (4, 0));
        assert_eq!((m.free, m.hot), (FREE_LAYERS, HOTSPOT_LAYERS));
        assert!(m.cells.iter().filter(|&&c| c == 0xF).count() >= TOWN_COUNT);
        let file = include_str!("../../../data/tidepool_terrain.txt");
        assert!(TerrainMap::parse(file).unwrap() == m, "data/tidepool_terrain.txt is stale: cargo run -p tide --example gen_terrain > data/tidepool_terrain.txt");
    }

    #[test]
    fn the_frenzy_lands_in_skiff_water() {
        let m = tidepool_map();
        for seed in [1, 42, 7039] {
            let mut p = crate::core::HotspotPath::new(seed, &m);
            let mut ys = Vec::new();
            for _ in 0..300 {
                let c = TerrainMap::cell_of(p.x as f32, p.y as f32);
                assert!(m.allowed(c, LAYER_SKIFF), "({}, {}) mask {:X}", p.x, p.y, m.mask(c));
                ys.push(p.y);
                p.advance(&m);
            }
            // it roams the whole coast, not a few spots
            ys.sort_by(f64::total_cmp);
            assert!(ys[30] < 2500.0 && ys[270] > 7500.0, "{:?}", (ys[30], ys[270]));
        }
    }

    #[test]
    fn a_new_player_reaches_the_frenzy_from_the_beach_in_the_skiff() {
        let m = tidepool_map().restricted();
        let (hx, hy) = m.snap_hotspot(6000.0, 5200.0);
        let (hx, hy) = (hx as f32, hy as f32);
        let f = Field::build(&m, Field::circle_seeds(&m, hx, hy, 200.0));
        let (bx, by) = building_pos(5);
        let mut cell = TerrainMap::cell_of(bx as f32 + 20.0, by as f32);
        let mut layer = LAYER_FOOT;
        assert!(m.allowed(cell, layer) && f.get(cell, layer) != FAR);
        let mut switched_at = None;
        let mut steps = 0;
        while f.get(cell, layer) > 0 {
            let d = f.get(cell, layer);
            if layer == LAYER_FOOT && m.allowed(cell, LAYER_SKIFF) && f.get(cell, LAYER_SKIFF) < d {
                layer = LAYER_SKIFF;
                switched_at = Some(cell);
            } else {
                cell = m.neighbours(cell).into_iter().flatten().find(|&n| m.allowed(n, layer) && f.get(n, layer) == d - 1).expect("downhill");
            }
            steps += 1;
            assert!(steps < 2000);
        }
        let at = switched_at.expect("took the skiff");
        let (x, y) = m.centre(at);
        assert!(on_dock(x as f64, y as f64));
        // the bay and offshore layers aren't there for a new player
        assert!(!m.allowed(cell, LAYER_BAY) && !m.allowed(cell, LAYER_OFFSHORE));
    }
}
