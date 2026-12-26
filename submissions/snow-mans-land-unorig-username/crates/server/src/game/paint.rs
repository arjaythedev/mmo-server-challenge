//! The paint map: 400 x 400 cells of 25 units, one byte each.

use super::TEAMS;

/// Cells per side.
pub const PAINT: usize = 400;
pub const PAINT_CELL: f32 = 25.0;
/// Minimap regions per side, and paint cells per region side.
pub const MINI: usize = 50;
pub const REGION: usize = PAINT / MINI;
const FRESH_REGION: [u8; TEAMS + 1] = [(REGION * REGION) as u8, 0, 0, 0, 0];

/// Cell index of (x, y), row-major; each axis is clamped to 0..=399 (the cast saturates negatives and NaN to 0).
pub fn paint_cell(x: f32, y: f32) -> usize {
    axis(y) * PAINT + axis(x)
}

fn axis(v: f32) -> usize {
    ((v / PAINT_CELL) as usize).min(PAINT - 1)
}

/// Stored values: 0 = fresh snow, 1..=4 = team + 1. `set` and `splat` take a team (0..=3); `get` and the
/// `on_change(cell, old)` callbacks report stored values.
pub struct Paint {
    cells: Vec<u8>,
    /// Per minimap region, row-major: how many of its cells hold each stored value, so the MINIMAP frame
    /// costs 2,500 small argmax steps instead of a 160,000-cell scan.
    regions: Vec<[u8; TEAMS + 1]>,
}

impl Paint {
    pub fn new() -> Self {
        Paint { cells: vec![0; PAINT * PAINT], regions: vec![FRESH_REGION; MINI * MINI] }
    }

    pub fn get(&self, cell: usize) -> u8 {
        self.cells[cell]
    }

    /// Region r's count of each stored value (r = ry * 50 + rx).
    pub fn region(&self, r: usize) -> &[u8; TEAMS + 1] {
        &self.regions[r]
    }

    /// Paints `cell` for `team`; `on_change(cell, old)` runs only if the stored value changed.
    pub fn set(&mut self, cell: usize, team: u8, mut on_change: impl FnMut(usize, u8)) {
        let old = std::mem::replace(&mut self.cells[cell], team + 1);
        if old != team + 1 {
            let n = &mut self.regions[cell / PAINT / REGION * MINI + cell % PAINT / REGION];
            n[old as usize] -= 1;
            n[team as usize + 1] += 1;
            on_change(cell, old);
        }
    }

    /// Paints every cell whose centre is within `r_cells` x 25 units of (x, y), each through `set`.
    pub fn splat(&mut self, x: f32, y: f32, r_cells: u32, team: u8, mut on_change: impl FnMut(usize, u8)) {
        let r = r_cells as f32 * PAINT_CELL;
        // the clamped cell span of x +- r holds every centre within r (centres sit half a cell in)
        for cy in axis(y - r)..=axis(y + r) {
            let dy = cy as f32 * PAINT_CELL + PAINT_CELL / 2.0 - y;
            for cx in axis(x - r)..=axis(x + r) {
                let dx = cx as f32 * PAINT_CELL + PAINT_CELL / 2.0 - x;
                if dx * dx + dy * dy <= r * r {
                    self.set(cy * PAINT + cx, team, &mut on_change);
                }
            }
        }
    }

    /// Fresh snowfall: every cell back to 0.
    pub fn wipe(&mut self) {
        self.cells.fill(0);
        self.regions.fill(FRESH_REGION);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::game::landing;

    fn centre(c: usize) -> (f32, f32) {
        ((c % PAINT) as f32 * 25.0 + 12.5, (c / PAINT) as f32 * 25.0 + 12.5)
    }

    /// Every cell of the map whose centre is within r cells of (x, y).
    fn brute(x: f32, y: f32, r: u32) -> Vec<usize> {
        let r = r as f32 * PAINT_CELL;
        (0..PAINT * PAINT)
            .filter(|&c| {
                let (dx, dy) = (centre(c).0 - x, centre(c).1 - y);
                dx * dx + dy * dy <= r * r
            })
            .collect()
    }

    /// The cells a splat on fresh snow reports, sorted; they are exactly the painted ones.
    fn splatted(x: f32, y: f32, r: u32) -> Vec<usize> {
        let mut p = Paint::new();
        let mut got = Vec::new();
        p.splat(x, y, r, 2, |c, old| {
            assert_eq!(old, 0);
            got.push(c);
        });
        got.sort_unstable();
        let painted: Vec<usize> = (0..PAINT * PAINT).filter(|&c| p.get(c) != 0).collect();
        assert_eq!(painted, got);
        assert!(got.iter().all(|&c| p.get(c) == 3));
        got
    }

    #[test]
    fn splat_cell_counts() {
        let (x, y) = centre(200 * PAINT + 200);
        assert_eq!(splatted(x, y, 1), [199 * PAINT + 200, 200 * PAINT + 199, 200 * PAINT + 200, 200 * PAINT + 201, 201 * PAINT + 200]);
        for r in [2, 16] {
            assert_eq!(splatted(x, y, r), brute(x, y, r), "r = {r}");
        }
        assert_eq!(splatted(5003.7, 4987.1, 16), brute(5003.7, 4987.1, 16));
    }

    #[test]
    fn splat_and_landing_clamp_at_edges() {
        assert_eq!(paint_cell(0.0, 0.0), 0);
        assert_eq!(paint_cell(10_000.0, 10_000.0), PAINT * PAINT - 1);
        assert_eq!(paint_cell(24.99, 25.0), PAINT);
        assert_eq!(paint_cell(-3.0, f32::NAN), 0);
        for (x, y) in [(0.0, 0.0), (10_000.0, 10_000.0), (10_000.0, 0.0), (-50.0, 12_000.0)] {
            assert_eq!(splatted(x, y, 16), brute(x, y, 16), "splat at ({x}, {y})");
        }
        assert!(!splatted(0.0, 0.0, 16).is_empty());
        let throws = [((9990.0, 9990.0), Some((10_000, 10_000))), ((5.0, 5.0), Some((-10_000, -10_000))), ((9999.0, 1.0), Some((i16::MAX, i16::MIN))), ((0.0, 0.0), None)];
        for (from, aim) in throws {
            for rnd in [0.0, 0.3, 0.5, 0.8] {
                let ((x, y), _) = landing(from, aim, None, rnd);
                assert!((0.0..=10_000.0).contains(&x) && (0.0..=10_000.0).contains(&y), "{from:?} {aim:?} {rnd} -> ({x}, {y})");
            }
        }
        assert_eq!(landing((9990.0, 9990.0), Some((10_000, 10_000)), None, 0.0).0, (10_000.0, 10_000.0));
    }

    #[test]
    fn set_reports_changes_once() {
        let mut p = Paint::new();
        let mut log = Vec::new();
        p.set(7, 1, |c, old| log.push((c, old)));
        p.set(7, 1, |c, old| log.push((c, old)));
        p.set(7, 3, |c, old| log.push((c, old)));
        assert_eq!(log, [(7, 0), (7, 2)]);
        assert_eq!(p.get(7), 4);
        // a splat over its own team's paint reports only the cells it changed
        log.clear();
        p.splat(centre(7).0, centre(7).1, 1, 3, |c, old| log.push((c, old)));
        assert_eq!(log, [(6, 0), (8, 0), (PAINT + 7, 0)]);
    }

    #[test]
    fn wipe_resets_all() {
        let mut p = Paint::new();
        p.splat(5000.0, 5000.0, 16, 2, |_, _| {});
        p.set(0, 0, |_, _| {});
        p.set(PAINT * PAINT - 1, 3, |_, _| {});
        p.wipe();
        assert!((0..PAINT * PAINT).all(|c| p.get(c) == 0));
    }
}
