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
pub const PIER_LENGTH: f64 = 200.0;
pub const PIER_HALF_WIDTH: f64 = 4.0;
/// Building sits this far inland of the coast at the town's y.
pub const BUILDING_INLAND: f64 = 60.0;
/// Dock: a 20-unit-wide strip just south of the town, reaching 60 units out.
pub const DOCK_DY: f64 = 40.0;
pub const DOCK_HALF_WIDTH: f64 = 10.0;
pub const DOCK_LENGTH: f64 = 60.0;

pub const ZONE_SHORE: u8 = 0;
pub const ZONE_NEARSHORE: u8 = 1;
pub const ZONE_OFFSHORE: u8 = 2;

pub const VESSEL_FOOT: u8 = 0;
pub const VESSEL_BAY: u8 = 1;
pub const VESSEL_OFFSHORE: u8 = 2;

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

/// Dock rectangle for town i: (x0, x1, y0, y1). It starts on land and reaches out over the water.
#[inline]
pub fn dock_rect(i: usize) -> (f64, f64, f64, f64) {
    let dy = town_y(i) + DOCK_DY;
    let cx = coast_x(dy);
    (cx - 5.0, cx + DOCK_LENGTH, dy - DOCK_HALF_WIDTH, dy + DOCK_HALF_WIDTH)
}

#[inline]
pub fn on_dock(x: f64, y: f64) -> bool {
    let (x0, x1, y0, y1) = dock_rect(nearest_town(y - DOCK_DY));
    x >= x0 && x <= x1 && y >= y0 && y <= y1
}

#[inline]
pub fn on_pier(x: f64, y: f64) -> bool {
    let k = ((y - PIER_FIRST_Y) / PIER_SPACING).round();
    if k < 0.0 {
        return false;
    }
    let py = PIER_FIRST_Y + PIER_SPACING * k;
    if py > WORLD as f64 || (y - py).abs() > PIER_HALF_WIDTH {
        return false;
    }
    let cx = coast_x(py);
    x >= cx - 5.0 && x <= cx + PIER_LENGTH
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

/// Tidepool's layers (core terrain): 0 = on foot, 1 = in a boat.
pub const LAYER_FOOT: u8 = 0;
pub const LAYER_BOAT: u8 = 1;

/// Tidepool's core terrain map, from the geometry above. Per 25 x 25 cell:
/// - any overlap with a town dock -> `3` (foot + boat: where you launch and land),
/// - the centre line of a pier runs through it -> `1` (foot; piers are thin, so
///   they take one row of cells instead of two),
/// - the cell centre is land -> `1` (foot),
/// - otherwise open water -> `2` (boat).
///
/// `cargo run -p tide --example gen_terrain > data/tidepool_terrain.txt`
/// writes it; a test keeps the committed file equal to this.
pub fn tidepool_map() -> crate::map::TerrainMap {
    let t = &crate::core::core().terrain;
    let (g, cs) = (t.grid, t.cell);
    let mut cells = vec![0u8; g * g];
    for r in 0..g {
        let (y0, y1) = (r as f64 * cs, (r + 1) as f64 * cs);
        for c in 0..g {
            let (x0, x1) = (c as f64 * cs, (c + 1) as f64 * cs);
            let (cx, cy) = (x0 + cs / 2.0, y0 + cs / 2.0);
            let dock = (0..TOWN_COUNT).any(|i| {
                let (dx0, dx1, dy0, dy1) = dock_rect(i);
                dx0 < x1 && dx1 > x0 && dy0 < y1 && dy1 > y0
            });
            let pier = {
                let mut hit = false;
                let mut py = PIER_FIRST_Y;
                while py <= WORLD as f64 {
                    if py >= y0 && py < y1 {
                        let px = coast_x(py);
                        hit |= px - 5.0 < x1 && px + PIER_LENGTH > x0;
                    }
                    py += PIER_SPACING;
                }
                hit
            };
            cells[r * g + c] = if dock {
                3
            } else if pier || is_land(cx, cy) {
                1
            } else {
                2
            };
        }
    }
    crate::map::TerrainMap::from_cells(cells)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::map::{Field, TerrainMap, FAR};

    #[test]
    fn layout_is_sane() {
        let m = tidepool_map();
        for i in 0..TOWN_COUNT {
            let (bx, by) = building_pos(i);
            assert!(m.allowed_at(bx as f32, by as f32, LAYER_FOOT));
            let (x0, x1, y0, y1) = dock_rect(i);
            let my = (y0 + y1) / 2.0;
            // the whole dock is foot + boat
            for x in [x0 + 1.0, (x0 + x1) / 2.0, x1 - 1.0] {
                assert!(on_dock(x, my));
                assert!(m.allowed_at(x as f32, my as f32, LAYER_FOOT) && m.allowed_at(x as f32, my as f32, LAYER_BOAT));
            }
            // open water past the dock end is boat only
            assert!(m.allowed_at(x1 as f32 + 30.0, my as f32, LAYER_BOAT));
            assert!(!m.allowed_at(x1 as f32 + 30.0, my as f32, LAYER_FOOT));
        }
        assert_eq!(zone_at(2000.0, 100.0), ZONE_NEARSHORE);
        assert_eq!(zone_at(5000.0, 100.0), ZONE_OFFSHORE);
        assert!(m.allowed_at(5000.0, 100.0, LAYER_BOAT) && !m.allowed_at(5000.0, 100.0, LAYER_FOOT));
        assert!(m.allowed_at(700.0, 5000.0, LAYER_FOOT) && !m.allowed_at(700.0, 5000.0, LAYER_BOAT));
        // piers are walkable out to (almost) their end
        let py = PIER_FIRST_Y as f32 + 1.0;
        assert!(m.allowed_at(coast_x(py as f64) as f32 + 190.0, py, LAYER_FOOT));
    }

    #[test]
    fn tidepool_map_is_valid_and_committed() {
        let m = tidepool_map();
        let s = m.validate().unwrap_or_else(|e| panic!("{e:?}"));
        assert_eq!((s.layers, s.blocked), (2, 0));
        // only the 10 docks join foot and boat
        assert!(m.cells.iter().filter(|&&c| c == 3).count() >= TOWN_COUNT);
        let file = include_str!("../../../data/tidepool_terrain.txt");
        assert!(TerrainMap::parse(file).unwrap() == m, "data/tidepool_terrain.txt is stale: cargo run -p tide --example gen_terrain > data/tidepool_terrain.txt");
    }

    #[test]
    fn field_reaches_an_offshore_hotspot_from_the_beach_through_a_dock() {
        let m = tidepool_map();
        // a hotspot far out at sea
        let (hx, hy) = (6000.0f32, 5200.0f32);
        let f = Field::build(&m, Field::circle_seeds(&m, hx, hy, 200.0));
        // a player on the beach by Destin (town 5), on foot
        let (bx, by) = building_pos(5);
        let mut cell = TerrainMap::cell_of(bx as f32 + 20.0, by as f32);
        let mut layer = LAYER_FOOT;
        assert!(m.allowed(cell, layer));
        let start = f.get(cell, layer);
        assert!(start != FAR && start > 0);
        // follow the field down to the hotspot, noting where we switch layers
        let mut switched_at = None;
        let mut steps = 0;
        while f.get(cell, layer) > 0 {
            let d = f.get(cell, layer);
            if layer == LAYER_FOOT && m.allowed(cell, LAYER_BOAT) && f.get(cell, LAYER_BOAT) < d {
                layer = LAYER_BOAT;
                switched_at = Some(cell);
            } else {
                cell = m.neighbours(cell).into_iter().flatten().find(|&n| m.allowed(n, layer) && f.get(n, layer) == d - 1).expect("downhill");
            }
            steps += 1;
            assert!(steps < 2000);
        }
        let at = switched_at.expect("took a boat");
        let (x, y) = m.centre(at);
        assert!(on_dock(x as f64, y as f64) || m.mask(at) == 3);
        assert_eq!(m.mask(at), 3);
        let (cx, cy) = m.centre(cell);
        assert!(((cx - hx).powi(2) + (cy - hy).powi(2)).sqrt() <= 200.0);
    }
}
