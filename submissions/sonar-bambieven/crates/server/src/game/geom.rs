//! Wall geometry for pings: line of sight and one specular bounce, on the
//! terrain cell grid. A wall is a cell that doesn't allow layer 0.

use sonar::map::TerrainMap;

const CS: f32 = 25.0;
const G: i64 = 400;

/// Is the straight line between two points free of walls?
#[inline]
pub fn los(map: &TerrainMap, ax: f32, ay: f32, bx: f32, by: f32) -> bool {
    map.open || map.line_clear(ax, ay, bx, by, 0)
}

/// Wall at cell (col, row)? The world edge counts as a wall.
#[inline]
fn wall(map: &TerrainMap, col: i64, row: i64) -> bool {
    col < 0 || row < 0 || col >= G || row >= G || !map.allowed((row * G + col) as usize, 0)
}

/// Length of the shortest one-bounce path P -> wall face -> T that stays within
/// `range`, or None. The bounce is specular off an axis-aligned cell face
/// (image method: mirror T in the face line and aim at the image).
pub fn bounce_len(map: &TerrainMap, px: f32, py: f32, tx: f32, ty: f32, range: f32) -> Option<f32> {
    if map.open {
        return None;
    }
    let a = bounce_axis(map, px, py, tx, ty, range, false);
    let b = bounce_axis(map, py, px, ty, tx, range, true);
    match (a, b) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (a, b) => a.or(b),
    }
}

/// Faces perpendicular to the first coordinate (vertical faces x = k * 25), or
/// perpendicular to the second when `swap` (the arguments are then (y, x)).
fn bounce_axis(map: &TerrainMap, px: f32, py: f32, tx: f32, ty: f32, range: f32, swap: bool) -> Option<f32> {
    let dy = ty - py;
    let w2 = range * range - dy * dy;
    if w2 <= 0.0 {
        return None;
    }
    let w = w2.sqrt();
    let cell = |face_col: i64, along: i64| if swap { (along, face_col) } else { (face_col, along) };
    // a face line k*25 with P and T both on the `side` (+1: they are left of it)
    let try_face = |k: i64, side: i32| -> Option<f32> {
        let x = k as f32 * CS;
        let ix = 2.0 * x - tx; // image of T
        let s = (x - px) / (ix - px);
        if !(s > 0.0 && s < 1.0) {
            return None;
        }
        let my = py + s * dy;
        let row = (my / CS).floor() as i64;
        if !(0..G).contains(&row) {
            return None;
        }
        // open cell on the players' side, wall cell on the far side
        let (open_col, wall_col) = if side > 0 { (k - 1, k) } else { (k, k - 1) };
        let (oc, orow) = cell(open_col, row);
        let (wc, wrow) = cell(wall_col, row);
        if wall(map, oc, orow) || !wall(map, wc, wrow) {
            return None;
        }
        let mx = if side > 0 { x - 0.05 } else { x + 0.05 };
        let ok = if swap {
            los(map, py, px, my, mx) && los(map, my, mx, ty, tx)
        } else {
            los(map, px, py, mx, my) && los(map, mx, my, tx, ty)
        };
        if !ok {
            return None;
        }
        let (ddx, ddy) = (ix - px, ty - py);
        Some((ddx * ddx + ddy * ddy).sqrt())
    };
    // The coordinates handed to los() must be real (x, y): in the swapped
    // frame the arguments (px, py) are (y, x), so the calls above swap back.
    let mut best: Option<f32> = None;
    // faces beyond both players: k*25 > max(px, tx); path grows with k
    let mut k = (px.max(tx) / CS).floor() as i64 + 1;
    while k <= G {
        let x = k as f32 * CS;
        if 2.0 * x - tx - px > w {
            break;
        }
        if let Some(l) = try_face(k, 1) {
            best = Some(l);
            break;
        }
        k += 1;
    }
    // faces before both: k*25 < min(px, tx)
    let mut k = (px.min(tx) / CS).ceil() as i64 - 1;
    while k >= 0 {
        let x = k as f32 * CS;
        if tx + px - 2.0 * x > w {
            break;
        }
        if let Some(l) = try_face(k, -1) {
            best = Some(best.map_or(l, |b| b.min(l)));
            break;
        }
        k -= 1;
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A map with a slab y in [200, 225), x < 200 and a wall at x >= 400.
    fn slab_map() -> TerrainMap {
        let mut cells = vec![1u8; 400 * 400];
        for r in 0..400 {
            for c in 16..400 {
                cells[r * 400 + c] = 0;
            }
        }
        for c in 0..8 {
            cells[8 * 400 + c] = 0;
        }
        TerrainMap::from_cells(cells)
    }

    #[test]
    fn los_is_blocked_by_the_slab_and_clear_beside_it() {
        let m = slab_map();
        assert!(!los(&m, 100.0, 100.0, 100.0, 300.0));
        assert!(los(&m, 100.0, 100.0, 320.0, 300.0));
    }

    #[test]
    fn a_player_behind_the_slab_is_found_by_one_bounce() {
        let m = slab_map();
        let l = bounce_len(&m, 100.0, 100.0, 100.0, 300.0, 1500.0).expect("bounce off x=400");
        let want = (600.0f32 * 600.0 + 200.0 * 200.0).sqrt();
        assert!((l - want).abs() < 0.5, "{l} vs {want}");
    }

    #[test]
    fn range_limits_the_bounce() {
        let m = slab_map();
        assert!(bounce_len(&m, 100.0, 100.0, 100.0, 300.0, 600.0).is_none());
    }

    #[test]
    fn horizontal_faces_bounce_too() {
        // the same map turned a quarter: wall at y >= 400, slab at x in [200, 225), y < 200
        let mut cells = vec![1u8; 400 * 400];
        for r in 16..400 {
            for c in 0..400 {
                cells[r * 400 + c] = 0;
            }
        }
        for r in 0..8 {
            cells[r * 400 + 8] = 0;
        }
        let m = TerrainMap::from_cells(cells);
        assert!(!los(&m, 100.0, 100.0, 300.0, 100.0));
        let l = bounce_len(&m, 100.0, 100.0, 300.0, 100.0, 1500.0).expect("bounce off y=400");
        let want = (600.0f32 * 600.0 + 200.0 * 200.0).sqrt();
        assert!((l - want).abs() < 0.5, "{l} vs {want}");
    }

    #[test]
    fn a_target_walled_in_is_not_revealed() {
        // T sits in an enclosed pocket: no face on the path is open to both
        let mut cells = vec![1u8; 400 * 400];
        for r in 0..400 {
            for c in 0..400 {
                if (4..=6).contains(&r) && (4..=6).contains(&c) && !(r == 5 && c == 5) {
                    cells[r * 400 + c] = 0;
                }
            }
        }
        let m = TerrainMap::from_cells(cells);
        // T = centre of the pocket (cell 5,5); P outside to the left
        assert!(!los(&m, 20.0, 137.0, 137.0, 137.0));
        assert!(bounce_len(&m, 20.0, 137.0, 137.0, 137.0, 1500.0).is_none());
    }

    #[test]
    fn open_map_has_los_and_no_bounce() {
        let m = TerrainMap::open();
        assert!(los(&m, 1.0, 1.0, 9000.0, 9000.0));
        assert!(bounce_len(&m, 1.0, 1.0, 50.0, 50.0, 1500.0).is_none());
    }
}
