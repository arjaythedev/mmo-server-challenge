//! Core terrain (docs/CORE.md -> Terrain): the optional per-game map that
//! says which *layers* may stand in each 25 x 25 cell of the world.
//!
//! The map file is text: `grid` (400) lines of `grid` hex digits. Line r is
//! y in [25r, 25r + 25), column c is x in [25c, 25c + 25). Each digit is a
//! bitmask of the layers allowed in that cell (bit k = layer k, up to 4
//! layers); `0` is blocked for everyone. No map file means every cell is `1`:
//! layer 0 everywhere, the open world.
//!
//! Two optional header lines may come before the rows:
//!   `free X`     hex bitmask of the layers every new player has (default F:
//!                all of them). Other layers are *locked*: the game unlocks
//!                them per player (by progress, a purchase...), and a LAYER
//!                to a layer the player hasn't unlocked gets REJECT(0x04, 17).
//!                Layer 0 must be free.
//!   `hotspot X`  hex bitmask of the layers whose cells the hotspot may land
//!                in (default: the free layers; must be free layers).
//! The bots are new players: they only ever use free layers.
//!
//! What a layer *means* is the game's business (Tidepool: 0 = on foot,
//! 1 = skiff, 2 = bay boat, 3 = offshore boat). The core only fixes how they
//! move: `core::step_terrain`.
//!
//! Because terrain decides where crowds can stand, it is a lever on crowd
//! density, so the bots check every map against the rules in `validate`.

use crate::core::core;
use std::collections::VecDeque;

/// Most layers a map can use (a hex digit has 4 bits).
pub const MAX_LAYERS: u8 = 4;
/// Distance value for "can't get there" in a `Field`.
pub const FAR: u16 = u16::MAX;

#[derive(Clone, Debug, PartialEq)]
pub struct TerrainMap {
    /// one bitmask per cell, row-major: index = r * grid + c
    pub cells: Vec<u8>,
    pub grid: usize,
    /// layers in use: highest allowed bit + 1 (at least 1)
    pub layers: u8,
    /// true when this is the default all-'1' map (no file)
    pub open: bool,
    /// layers every new player has (bit k = layer k); the rest are locked
    pub free: u8,
    /// layers whose cells the hotspot may land in (a subset of `free`)
    pub hot: u8,
}

/// Summary of a valid map.
#[derive(Clone, Debug)]
pub struct MapStats {
    pub layers: u8,
    pub blocked: usize,
    pub cells: usize,
    pub states: usize,
}

impl MapStats {
    pub fn blocked_share(&self) -> f64 {
        self.blocked as f64 / self.cells as f64
    }
}

impl TerrainMap {
    /// The default map: every cell '1' (layer 0 only).
    pub fn open() -> Self {
        let g = core().terrain.grid;
        TerrainMap { cells: vec![1; g * g], grid: g, layers: 1, open: true, free: 0xF, hot: 0xF }
    }

    /// Parse the text format. Accepts `\n` or `\r\n` and a trailing newline.
    pub fn parse(text: &str) -> Result<Self, String> {
        let g = core().terrain.grid;
        let lines: Vec<&str> = text.lines().map(|l| l.trim_end_matches('\r')).collect();
        let mut lines: Vec<&str> = match lines.iter().rposition(|l| !l.is_empty()) {
            Some(last) => lines[..=last].to_vec(),
            None => Vec::new(),
        };
        let (mut free, mut hot) = (0xFu8, None);
        while let Some(l) = lines.first().copied() {
            let mut it = l.split_whitespace();
            let (Some(key @ ("free" | "hotspot")), Some(v), None) = (it.next(), it.next(), it.next()) else { break };
            let Some(m) = u8::from_str_radix(v, 16).ok().filter(|&m| m > 0 && m <= 0xF) else {
                return Err(format!("header line {l:?}: expected `{key} <one hex digit 1-F>`"));
            };
            if key == "free" {
                free = m;
            } else {
                hot = Some(m);
            }
            lines.remove(0);
        }
        if lines.len() != g {
            return Err(format!("expected {g} lines, found {}", lines.len()));
        }
        let mut cells = Vec::with_capacity(g * g);
        for (r, l) in lines.iter().enumerate() {
            if l.len() != g {
                return Err(format!("line {} has {} characters, expected {g}", r + 1, l.len()));
            }
            for (c, ch) in l.chars().enumerate() {
                let Some(d) = ch.to_digit(16) else {
                    return Err(format!("line {} column {}: '{ch}' is not a hex digit", r + 1, c + 1));
                };
                cells.push(d as u8);
            }
        }
        let mut m = Self::from_cells(cells);
        m.free = free;
        m.hot = hot.unwrap_or(free);
        Ok(m)
    }

    pub fn from_cells(cells: Vec<u8>) -> Self {
        let g = core().terrain.grid;
        assert_eq!(cells.len(), g * g);
        let all = cells.iter().fold(0u8, |a, &c| a | c);
        let layers = (8 - all.leading_zeros() as u8).max(1);
        let open = cells.iter().all(|&c| c == 1);
        TerrainMap { cells, grid: g, layers, open, free: 0xF, hot: 0xF }
    }

    /// The same map with its free / hotspot layer masks (header lines).
    pub fn with_layers(mut self, free: u8, hot: u8) -> Self {
        self.free = free & 0xF;
        self.hot = hot & 0xF;
        self
    }

    /// What a new player can use: every cell limited to the free layers.
    /// The bots navigate on this.
    pub fn restricted(&self) -> Self {
        let mut m = Self::from_cells(self.cells.iter().map(|&c| c & self.free).collect());
        m.free = self.free;
        m.hot = self.hot;
        m
    }

    /// Is `layer` free (every new player has it)?
    #[inline]
    pub fn is_free(&self, layer: u8) -> bool {
        layer < MAX_LAYERS && (self.free >> layer) & 1 == 1
    }

    /// Can the hotspot land in this cell (it allows a hotspot layer)?
    #[inline]
    pub fn is_hot(&self, cell: usize) -> bool {
        self.cells[cell] & self.hot != 0
    }

    /// Does the cell holding (x, y) allow a hotspot layer? The cell is
    /// c = clamp(floor(x / 25), 0, 399) in f64 (and r likewise).
    #[inline]
    pub fn hot_at(&self, x: f64, y: f64) -> bool {
        let cs = core().terrain.cell;
        let g = self.grid as i64;
        let cl = |v: f64| ((v / cs).floor() as i64).clamp(0, g - 1);
        self.is_hot((cl(y) * g + cl(x)) as usize)
    }

    /// The fallback when HOTSPOT_TRIES draws all missed (docs/CORE.md -> The
    /// hotspot path): the point itself if its cell allows a hotspot layer,
    /// otherwise the centre of the nearest such cell (straight-line distance
    /// from the point, f64; ties go to the lower cell index, r * 400 + c).
    pub fn snap_hotspot(&self, x: f64, y: f64) -> (f64, f64) {
        let cs = core().terrain.cell;
        let g = self.grid as i64;
        let cl = |v: f64| ((v / cs).floor() as i64).clamp(0, g - 1);
        let (c0, r0) = (cl(x), cl(y));
        if self.is_hot((r0 * g + c0) as usize) {
            return (x, y);
        }
        // Sparse fishing grounds. Keep row-major tie order and exactly the
        // same rounded f64 distance as the reference search. Check identity
        // before reusing the list, since callers can supply arbitrary maps.
        if self.hot==2 && self.grid==400 {
            static FISH:std::sync::OnceLock<(Vec<u8>,Vec<usize>)>=std::sync::OnceLock::new();
            let (cells,eligible)=FISH.get_or_init(||(self.cells.clone(),(0..self.cells.len()).filter(|&i|self.is_hot(i)).collect()));
            if cells==&self.cells && eligible.len()<=256 && !eligible.is_empty(){
                let mut best=(f64::INFINITY,x,y);
                for &i in eligible{
                    let (u,v)=(((i%400) as f64+0.5)*cs,((i/400) as f64+0.5)*cs);
                    let d=((u-x).powi(2)+(v-y).powi(2)).sqrt();
                    if d<best.0 {best=(d,u,v);}
                }
                return (best.1,best.2)
            }
        }
        let mut best: Option<(f64, usize)> = None;
        for ring in 1..g {
            // every cell of this ring is at least (ring - 0.5) cells from the point
            if let Some((d, _)) = best {
                if (ring as f64 - 0.5) * cs > d {
                    break;
                }
            }
            for r in (r0 - ring).max(0)..=(r0 + ring).min(g - 1) {
                for c in (c0 - ring).max(0)..=(c0 + ring).min(g - 1) {
                    if (r - r0).abs() != ring && (c - c0).abs() != ring {
                        continue;
                    }
                    let i = (r * g + c) as usize;
                    if !self.is_hot(i) {
                        continue;
                    }
                    let (cx, cy) = ((c as f64 + 0.5) * cs, (r as f64 + 0.5) * cs);
                    let d = ((cx - x).powi(2) + (cy - y).powi(2)).sqrt();
                    if best.is_none_or(|(bd, bi)| d < bd || (d == bd && i < bi)) {
                        best = Some((d, i));
                    }
                }
            }
        }
        match best {
            Some((_, i)) => (((i as i64 % g) as f64 + 0.5) * cs, ((i as i64 / g) as f64 + 0.5) * cs),
            None => (x, y),
        }
    }

    pub fn load(path: &str) -> Result<Self, String> {
        let text = std::fs::read_to_string(path).map_err(|e| format!("{path}: {e}"))?;
        Self::parse(&text).map_err(|e| format!("{path}: {e}"))
    }

    pub fn to_text(&self) -> String {
        let mut s = String::with_capacity(self.cells.len() + self.grid + 32);
        if self.free != 0xF {
            s.push_str(&format!("free {:X}\n", self.free));
        }
        if self.hot != self.free {
            s.push_str(&format!("hotspot {:X}\n", self.hot));
        }
        for row in self.cells.chunks(self.grid) {
            for &d in row {
                s.push(char::from_digit(d as u32, 16).unwrap().to_ascii_uppercase());
            }
            s.push('\n');
        }
        s
    }

    /// Set cell (c, r) (tests and generators).
    pub fn set(&mut self, c: usize, r: usize, mask: u8) {
        self.cells[r * self.grid + c] = mask & 0xF;
        let (free, hot) = (self.free, self.hot);
        *self = Self::from_cells(std::mem::take(&mut self.cells)).with_layers(free, hot);
    }

    /// Index of the cell holding (x, y): c = clamp(floor(x / 25), 0, 399),
    /// r likewise, computed in f32 like the movement code (x = 10000 -> 399).
    #[inline]
    pub fn cell_of(x: f32, y: f32) -> usize {
        let t = &core().terrain;
        let cs = t.cell as f32;
        let hi = (t.grid - 1) as f32;
        let c = (x / cs).floor().clamp(0.0, hi) as usize;
        let r = (y / cs).floor().clamp(0.0, hi) as usize;
        r * t.grid + c
    }

    /// Centre of a cell in world units.
    #[inline]
    pub fn centre(&self, cell: usize) -> (f32, f32) {
        let cs = core().terrain.cell as f32;
        (((cell % self.grid) as f32 + 0.5) * cs, ((cell / self.grid) as f32 + 0.5) * cs)
    }

    #[inline]
    pub fn mask(&self, cell: usize) -> u8 {
        self.cells[cell]
    }

    #[inline]
    pub fn allowed(&self, cell: usize, layer: u8) -> bool {
        layer < MAX_LAYERS && (self.cells[cell] >> layer) & 1 == 1
    }

    #[inline]
    pub fn allowed_at(&self, x: f32, y: f32, layer: u8) -> bool {
        self.allowed(Self::cell_of(x, y), layer)
    }

    /// The 4 neighbours of a cell (None past the world edge).
    #[inline]
    pub fn neighbours(&self, cell: usize) -> [Option<usize>; 4] {
        let g = self.grid;
        let (c, r) = (cell % g, cell / g);
        [
            if c + 1 < g { Some(cell + 1) } else { None },
            if c > 0 { Some(cell - 1) } else { None },
            if r + 1 < g { Some(cell + g) } else { None },
            if r > 0 { Some(cell - g) } else { None },
        ]
    }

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

/// Distances (in cell moves) over (cell, layer) states to a set of seed
/// states, by BFS: a move to a 4-neighbour cell on the same layer (both cells
/// allow it) or a layer switch inside a cell allowing both costs 1. `FAR` =
/// unreachable or not allowed. Index = layer * cells + cell.
pub struct Field {
    pub dist: Vec<u16>,
    pub layers: u8,
    pub n: usize,
}

impl Field {
    pub fn build(map: &TerrainMap, seeds: impl IntoIterator<Item = (usize, u8)>) -> Field {
        let n = map.cells.len();
        let l = map.layers as usize;
        let mut dist = vec![FAR; n * l];
        let mut q: VecDeque<(u32, u8)> = VecDeque::with_capacity(4096);
        for (c, layer) in seeds {
            if (layer as usize) < l && map.allowed(c, layer) && dist[layer as usize * n + c] == FAR {
                dist[layer as usize * n + c] = 0;
                q.push_back((c as u32, layer));
            }
        }
        while let Some((c, layer)) = q.pop_front() {
            let c = c as usize;
            let d = dist[layer as usize * n + c];
            let nd = d.saturating_add(1).min(FAR - 1);
            for nb in map.neighbours(c).into_iter().flatten() {
                let i = layer as usize * n + nb;
                if dist[i] == FAR && map.allowed(nb, layer) {
                    dist[i] = nd;
                    q.push_back((nb as u32, layer));
                }
            }
            for l2 in 0..l as u8 {
                let i = l2 as usize * n + c;
                if l2 != layer && dist[i] == FAR && map.allowed(c, l2) {
                    dist[i] = nd;
                    q.push_back((c as u32, l2));
                }
            }
        }
        Field { dist, layers: map.layers, n }
    }

    #[inline]
    pub fn get(&self, cell: usize, layer: u8) -> u16 {
        if layer >= self.layers {
            return FAR;
        }
        self.dist[layer as usize * self.n + cell]
    }

    /// Seeds for a circle: every allowed state whose cell centre is within
    /// `radius` of (x, y). If no cell centre is (a tiny or fully blocked
    /// circle), the nearest non-blocked cell's states.
    pub fn circle_seeds(map: &TerrainMap, x: f32, y: f32, radius: f32) -> Vec<(usize, u8)> {
        let cs = core().terrain.cell as f32;
        let g = map.grid as i64;
        let (c0, r0) = (((x - radius) / cs).floor() as i64, ((y - radius) / cs).floor() as i64);
        let (c1, r1) = (((x + radius) / cs).floor() as i64, ((y + radius) / cs).floor() as i64);
        let mut out = Vec::new();
        for r in r0.max(0)..=r1.min(g - 1) {
            for c in c0.max(0)..=c1.min(g - 1) {
                let i = (r * g + c) as usize;
                let (cx, cy) = map.centre(i);
                if (cx - x).powi(2) + (cy - y).powi(2) <= radius * radius {
                    for l in 0..map.layers {
                        if map.allowed(i, l) {
                            out.push((i, l));
                        }
                    }
                }
            }
        }
        if out.is_empty() {
            let best = (0..map.cells.len()).filter(|&i| map.cells[i] != 0).min_by(|&a, &b| {
                let (ax, ay) = map.centre(a);
                let (bx, by) = map.centre(b);
                ((ax - x).powi(2) + (ay - y).powi(2)).total_cmp(&((bx - x).powi(2) + (by - y).powi(2)))
            });
            if let Some(i) = best {
                for l in 0..map.layers {
                    if map.allowed(i, l) {
                        out.push((i, l));
                    }
                }
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_map_parses_and_validates() {
        let m = TerrainMap::open();
        let back = TerrainMap::parse(&m.to_text()).unwrap();
        assert_eq!(back, m);
        let s = m.validate().unwrap();
        assert_eq!((s.layers, s.blocked, s.states), (1, 0, 160_000));
        // \r\n and a missing trailing newline are fine
        let crlf = m.to_text().replace('\n', "\r\n");
        assert_eq!(TerrainMap::parse(crlf.trim_end()).unwrap(), m);
    }

    #[test]
    fn bad_files_are_refused() {
        let m = TerrainMap::open();
        let t = m.to_text();
        assert!(TerrainMap::parse(&t[..t.len() - 402]).is_err()); // a line short
        assert!(TerrainMap::parse(&t.replacen('1', "g", 1)).is_err());
        assert!(TerrainMap::parse(&t.replacen("1\n", "11\n", 1)).is_err());
    }

    #[test]
    fn validity_rules() {
        // a wall of '0' across the world splits it in two
        let mut cells = vec![1u8; 160_000];
        for c in 0..400 {
            cells[200 * 400 + c] = 0;
        }
        let errs = TerrainMap::from_cells(cells.clone()).validate().unwrap_err();
        assert!(errs.iter().any(|e| e.contains("not connected")), "{errs:?}");
        // a gap in the wall reconnects it
        cells[200 * 400 + 7] = 1;
        assert!(TerrainMap::from_cells(cells.clone()).validate().is_ok());
        // a layer-1 lake you can never get into (no cell allows 0 and 1) is cut off
        let mut lake = cells.clone();
        for r in 10..20 {
            for c in 10..20 {
                lake[r * 400 + c] = 2;
            }
        }
        let errs = TerrainMap::from_cells(lake.clone()).validate().unwrap_err();
        assert!(errs.iter().any(|e| e.contains("not connected")), "{errs:?}");
        // a dock ('3') on its shore connects it
        lake[15 * 400 + 9] = 3;
        let s = TerrainMap::from_cells(lake).validate().unwrap();
        assert_eq!(s.layers, 2);
        // a fully blocked 10x10 window
        let mut w = vec![1u8; 160_000];
        for r in 20..30 {
            for c in 30..40 {
                w[r * 400 + c] = 0;
            }
        }
        let errs = TerrainMap::from_cells(w).validate().unwrap_err();
        assert!(errs.iter().any(|e| e.contains("windows")), "{errs:?}");
        // too much blocked
        let mut b = vec![1u8; 160_000];
        for (i, v) in b.iter_mut().enumerate() {
            if i % 4 == 0 && (i / 400) % 2 == 0 {
                *v = 0;
            }
        }
        for r in (0..400).step_by(2) {
            for c in 0..400 {
                if c % 4 != 0 {
                    b[r * 400 + c] = 0;
                }
            }
        }
        let errs = TerrainMap::from_cells(b).validate().unwrap_err();
        assert!(errs.iter().any(|e| e.contains("blocked")), "{errs:?}");
    }

    #[test]
    fn field_and_line_of_sight() {
        let m = TerrainMap::open();
        let f = Field::build(&m, [(TerrainMap::cell_of(5012.5, 5012.5), 0)]);
        assert_eq!(f.get(TerrainMap::cell_of(5012.5, 5012.5), 0), 0);
        assert_eq!(f.get(TerrainMap::cell_of(5112.5, 4912.5), 0), 8);
        assert_eq!(f.get(0, 1), FAR);
        assert!(m.line_clear(10.0, 10.0, 9990.0, 9000.0, 0));
        let mut w = m.clone();
        w.set(10, 10, 0);
        assert!(!w.line_clear(200.0, 200.0, 300.0, 300.0, 0)); // through cell (10,10)
        assert!(w.line_clear(200.0, 280.0, 300.0, 280.0, 0)); // row 11 is open
        // exactly through a corner next to a blocked cell is not clear
        assert!(!w.line_clear(245.0, 255.0, 255.0, 245.0, 0));
    }
}
