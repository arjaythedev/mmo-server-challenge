use crate::core::core;
use super::*;

impl TerrainMap {
    /// Check the map rules (docs/CORE.md -> Terrain -> valid maps):
    /// 1. at most `max_blocked` of the cells are '0';
    /// 2. every non-blocked (cell, layer) state reaches every other one, moving
    ///    between 4-neighbour cells that both allow the layer, or switching
    ///    layer inside a cell that allows both;
    /// 3. every aligned window x window block of cells has a non-blocked cell;
    /// 4. layer 0 is free, the hotspot layers are free, and some cell allows one;
    /// 5. a new player reaches every free (cell, layer) state using free layers only.
    ///
    /// (Rule 4, spawning on a cell that allows layer 0, is checked by the
    /// bots on every WELCOME.)
    pub fn validate(&self) -> Result<MapStats, Vec<String>> {
        let t = &core().terrain;
        let mut errs = Vec::new();
        let n = self.cells.len();
        let blocked = self.cells.iter().filter(|&&c| c == 0).count();
        if blocked as f64 > t.max_blocked * n as f64 {
            errs.push(format!(
                "{:.1}% of cells are blocked ('0'); at most {:.0}% may be",
                100.0 * blocked as f64 / n as f64,
                100.0 * t.max_blocked
            ));
        }
        let w = t.window;
        let mut bad_windows = 0;
        let mut first_bad = None;
        for wy in 0..self.grid.div_ceil(w) {
            for wx in 0..self.grid.div_ceil(w) {
                let mut open = false;
                'win: for r in wy * w..((wy + 1) * w).min(self.grid) {
                    for c in wx * w..((wx + 1) * w).min(self.grid) {
                        if self.cells[r * self.grid + c] != 0 {
                            open = true;
                            break 'win;
                        }
                    }
                }
                if !open {
                    bad_windows += 1;
                    first_bad.get_or_insert((wx * w, wy * w));
                }
            }
        }
        if let Some((c, r)) = first_bad {
            errs.push(format!("{bad_windows} aligned {w}x{w}-cell windows are fully blocked (first at column {c}, row {r})"));
        }
        let states: usize = self.cells.iter().map(|c| c.count_ones() as usize).sum();
        if states == 0 {
            errs.push("no cell allows any layer".into());
        } else {
            let first = self.cells.iter().position(|&c| c != 0).unwrap();
            let layer = self.cells[first].trailing_zeros() as u8;
            let f = Field::build(self, [(first, layer)]);
            let reached = f.dist.iter().filter(|&&d| d != FAR).count();
            if reached != states {
                errs.push(format!(
                    "not connected: {} of {states} (cell, layer) states can't be reached from the first open one",
                    states - reached
                ));
            }
        }
        if self.free & 1 == 0 {
            errs.push("layer 0 must be free (new players spawn on it): the `free` mask needs bit 0".into());
        }
        if self.hot & !self.free != 0 {
            errs.push(format!("hotspot layers {:X} include locked layers (free is {:X}): the hotspot must be where every new player can go", self.hot, self.free));
        }
        if !(0..n).any(|i| self.is_hot(i)) {
            errs.push("no cell allows a hotspot layer, so the hotspot has nowhere to land".into());
        }
        if self.free != 0xF && errs.is_empty() {
            let base = self.restricted();
            let fstates: usize = base.cells.iter().map(|c| c.count_ones() as usize).sum();
            if let Some(first) = base.cells.iter().position(|&c| c != 0) {
                let f = Field::build(&base, [(first, base.cells[first].trailing_zeros() as u8)]);
                let reached = f.dist.iter().filter(|&&d| d != FAR).count();
                if reached != fstates {
                    errs.push(format!(
                        "free layers not connected: a new player can't reach {} of {fstates} (cell, free layer) states without a locked layer",
                        fstates - reached
                    ));
                }
            }
        }
        if errs.is_empty() {
            Ok(MapStats { layers: self.layers, blocked, cells: n, states })
        } else {
            Err(errs)
        }
    }

    /// Is the straight segment (x0, y0) -> (x1, y1) inside cells that all
    /// allow `layer`? Walks every cell the segment touches (both cells when it
    /// passes exactly through a corner), so every point of the segment, and
    /// so every 5-unit step along it, stands on an allowed cell.
    pub fn line_clear(&self, x0: f32, y0: f32, x1: f32, y1: f32, layer: u8) -> bool {
        let cs = core().terrain.cell as f32;
        let g = self.grid as i64;
        let cell = |x: f32, y: f32| Self::cell_of(x, y);
        let (mut c, mut r) = {
            let i = cell(x0, y0);
            ((i % self.grid) as i64, (i / self.grid) as i64)
        };
        let end = cell(x1, y1);
        let (ec, er) = ((end % self.grid) as i64, (end / self.grid) as i64);
        let ok = |c: i64, r: i64| c >= 0 && r >= 0 && c < g && r < g && self.allowed((r * g + c) as usize, layer);
        if !ok(c, r) {
            return false;
        }
        let (dx, dy) = (x1 - x0, y1 - y0);
        let sx: i64 = if dx > 0.0 { 1 } else if dx < 0.0 { -1 } else { 0 };
        let sy: i64 = if dy > 0.0 { 1 } else if dy < 0.0 { -1 } else { 0 };
        let next_edge = |p: f32, i: i64, s: i64| if s > 0 { (i + 1) as f32 * cs } else { i as f32 * cs } - p;
        let mut tmx = if sx != 0 { next_edge(x0, c, sx) / dx } else { f32::INFINITY };
        let mut tmy = if sy != 0 { next_edge(y0, r, sy) / dy } else { f32::INFINITY };
        let tdx = if sx != 0 { cs / dx.abs() } else { f32::INFINITY };
        let tdy = if sy != 0 { cs / dy.abs() } else { f32::INFINITY };
        let mut guard = 0;
        while (c, r) != (ec, er) {
            guard += 1;
            if guard > 4 * self.grid {
                return false;
            }
            if tmx.min(tmy) > 1.0 {
                break;
            }
            if (tmx - tmy).abs() < 1e-6 {
                // through a corner: both side cells must be open
                if !ok(c + sx, r) || !ok(c, r + sy) {
                    return false;
                }
                c += sx;
                r += sy;
                tmx += tdx;
                tmy += tdy;
            } else if tmx < tmy {
                c += sx;
                tmx += tdx;
            } else {
                r += sy;
                tmy += tdy;
            }
            if !ok(c, r) {
                return false;
            }
        }
        ok(ec, er)
    }
}
