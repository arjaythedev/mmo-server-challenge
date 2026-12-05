//! The map is a pure function, so the server, bot and client always agree.
//!
//! ```text
//! x: 0 ── coast_x(y) ── +500 ──────── 4500 ──────────── 10000
//!    LAND │ SHORE water │  NEARSHORE   │    OFFSHORE      │
//! ```
//! Piers stick out of the coast every 500 units; each of the 10 towns has a
//! building (fish house + shop) on land and a dock where you board your boat.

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

/// Can a vessel stand at (x, y)? On foot: land, piers, docks. Boats: open
/// water in a zone their level allows.
#[inline]
pub fn walkable(vessel: u8, x: f64, y: f64) -> bool {
    if !in_bounds(x, y) {
        return false;
    }
    if vessel == VESSEL_FOOT {
        is_land(x, y) || on_pier(x, y) || on_dock(x, y)
    } else {
        is_open_water(x, y) && zone_at(x, y) <= vessel
    }
}

/// Same as `walkable` but forgiving within `eps` of a boundary, for the bot,
/// so tiny float differences between implementations never count as cheating.
pub fn walkable_eps(vessel: u8, x: f64, y: f64, eps: f64) -> bool {
    walkable(vessel, x, y)
        || walkable(vessel, x + eps, y)
        || walkable(vessel, x - eps, y)
        || walkable(vessel, x, y + eps)
        || walkable(vessel, x, y - eps)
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn layout_is_sane() {
        for i in 0..TOWN_COUNT {
            let (bx, by) = building_pos(i);
            assert!(walkable(VESSEL_FOOT, bx, by));
            let (x0, x1, y0, y1) = dock_rect(i);
            let my = (y0 + y1) / 2.0;
            assert!(walkable(VESSEL_FOOT, x1 - 1.0, my));
            assert!(on_dock(x1 - 1.0, my));
            // water just past the dock end is reachable by boat
            assert!(walkable(VESSEL_BAY, x1 + 2.0, my));
            let _ = x0;
        }
        assert_eq!(zone_at(2000.0, 100.0), ZONE_NEARSHORE);
        assert_eq!(zone_at(5000.0, 100.0), ZONE_OFFSHORE);
        assert!(!walkable(VESSEL_BAY, 5000.0, 100.0));
        assert!(walkable(VESSEL_OFFSHORE, 5000.0, 100.0));
        assert!(walkable(VESSEL_FOOT, 700.0, 5000.0));
    }
}
