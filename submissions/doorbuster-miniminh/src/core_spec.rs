//! Frozen Core v1 contract (docs/CORE.md): core.json numbers, SplitMix64,
//! exact f32 movement with terrain, seeded f64 hotspot path, TerrainMap +
//! validator, and deterministic Doorbuster Warehouse terrain generator.

use serde::Deserialize;
use std::collections::VecDeque;
use std::sync::OnceLock;

#[allow(dead_code)]
pub const WORLD: f32 = 10_000.0;
pub const TICK_HZ: u32 = 20;
pub const CELL_SIZE: f32 = 25.0;
pub const GRID_DIM: usize = 400;
pub const GRID_CELLS: usize = GRID_DIM * GRID_DIM;
pub const MAX_LAYERS: u8 = 4;
#[allow(dead_code)]
pub const FAR: u16 = u16::MAX;
pub const HOTSPOT_TRIES: u32 = 1000;

#[derive(Clone, Debug)]
pub struct SplitMix64(pub u64);

impl SplitMix64 {
    #[inline]
    pub fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    #[inline]
    pub fn f64(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 * (1.0 / (1u64 << 53) as f64)
    }

    #[inline]
    pub fn below(&mut self, n: u32) -> u32 {
        (((self.next_u64() >> 32) * n as u64) >> 32) as u32
    }
}

#[derive(Deserialize, Debug, Clone)]
#[allow(dead_code)]
pub struct WorldSpec {
    pub size: f64,
    pub tick_hz: u32,
    pub speed: f64,
    pub aoi: f64,
    pub aoi_keep: f64,
    pub near: f64,
    pub far_every: u32,
}

#[derive(Deserialize, Debug, Clone)]
pub struct HotspotSpec {
    pub every_ticks: u32,
    pub radius: f64,
    pub margin: f64,
    pub max_jump: f64,
}

#[derive(Deserialize, Debug, Clone)]
#[allow(dead_code)]
pub struct OutcomeSpec {
    pub name: String,
    pub weight: u32,
    pub reward: u64,
}

#[derive(Deserialize, Debug, Clone)]
#[allow(dead_code)]
pub struct UseSpec {
    pub cooldown_ticks: u32,
    pub reply_ticks: u32,
    pub outcomes: Vec<OutcomeSpec>,
}

#[derive(Deserialize, Debug, Clone)]
#[allow(dead_code)]
pub struct TerrainSpec {
    pub cell: f64,
    pub grid: usize,
    pub layers: u8,
    pub max_blocked: f64,
    pub window: usize,
}

#[derive(Deserialize, Debug, Clone)]
pub struct CoreSpec {
    pub world: WorldSpec,
    pub terrain: TerrainSpec,
    pub hotspot: HotspotSpec,
    #[serde(rename = "use")]
    pub use_: UseSpec,
}

impl CoreSpec {
    #[inline]
    pub fn step(&self) -> f64 {
        self.world.speed / self.world.tick_hz as f64
    }

    #[inline]
    pub fn total_weight(&self) -> u32 {
        self.use_.outcomes.iter().map(|o| o.weight).sum()
    }

    #[inline]
    pub fn roll(&self, u: f64) -> usize {
        let total = self.total_weight() as f64;
        let mut acc = 0.0;
        for (i, o) in self.use_.outcomes.iter().enumerate() {
            acc += o.weight as f64 / total;
            if u < acc {
                return i;
            }
        }
        self.use_.outcomes.len() - 1
    }
}

static CORE: OnceLock<CoreSpec> = OnceLock::new();

#[inline]
pub fn core() -> &'static CoreSpec {
    CORE.get_or_init(|| serde_json::from_str(include_str!("../data/core.json")).expect("data/core.json"))
}

#[inline]
pub fn unit_dir(dx: f32, dy: f32) -> (f32, f32) {
    let len = (dx * dx + dy * dy).sqrt();
    if len > 1e-6 && len.is_finite() {
        (dx / len, dy / len)
    } else {
        (0.0, 0.0)
    }
}

#[inline]
pub fn step_pos(x: f32, y: f32, dx: f32, dy: f32) -> (f32, f32) {
    let c = core();
    let s = c.step() as f32;
    let size = c.world.size as f32;
    ((x + dx * s).clamp(0.0, size), (y + dy * s).clamp(0.0, size))
}

#[inline]
pub fn step_terrain(map: &TerrainMap, x: f32, y: f32, dx: f32, dy: f32, layer: u8) -> (f32, f32) {
    let (tx, ty) = step_pos(x, y, dx, dy);
    if map.allowed_at(tx, ty, layer) {
        return (tx, ty);
    }
    let c = core();
    let s = c.step() as f32;
    let size = c.world.size as f32;
    if dx != 0.0 {
        let sx = (x + dx * s).clamp(0.0, size);
        if map.allowed_at(sx, y, layer) {
            return (sx, y);
        }
    }
    if dy != 0.0 {
        let sy = (y + dy * s).clamp(0.0, size);
        if map.allowed_at(x, sy, layer) {
            return (x, sy);
        }
    }
    (x, y)
}

#[derive(Clone, Debug, PartialEq)]
pub struct TerrainMap {
    pub cells: Vec<u8>,
    pub grid: usize,
    pub layers: u8,
    pub open: bool,
    pub free: u8,
    pub hot: u8,
}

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
    pub fn open() -> Self {
        let g = core().terrain.grid;
        TerrainMap { cells: vec![1; g * g], grid: g, layers: 1, open: true, free: 0xF, hot: 0xF }
    }

    pub fn from_cells(cells: Vec<u8>) -> Self {
        let g = core().terrain.grid;
        assert_eq!(cells.len(), g * g);
        let all = cells.iter().fold(0u8, |a, &c| a | c);
        let layers = (8 - all.leading_zeros() as u8).max(1);
        let open = cells.iter().all(|&c| c == 1);
        TerrainMap { cells, grid: g, layers, open, free: 0xF, hot: 0xF }
    }

    pub fn with_layers(mut self, free: u8, hot: u8) -> Self {
        self.free = free & 0xF;
        self.hot = hot & 0xF;
        self
    }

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
                return Err(format!("header line {l:?}: expected `{key} <hex 1-F>`"));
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

    pub fn restricted(&self) -> Self {
        let mut m = Self::from_cells(self.cells.iter().map(|&c| c & self.free).collect());
        m.free = self.free;
        m.hot = self.hot;
        m
    }

    #[inline]
    pub fn is_free(&self, layer: u8) -> bool {
        layer < MAX_LAYERS && (self.free >> layer) & 1 == 1
    }

    #[inline]
    pub fn is_hot(&self, cell: usize) -> bool {
        self.cells[cell] & self.hot != 0
    }

    #[inline]
    pub fn hot_at(&self, x: f64, y: f64) -> bool {
        let cs = core().terrain.cell;
        let g = self.grid as i64;
        let cl = |v: f64| ((v / cs).floor() as i64).clamp(0, g - 1);
        self.is_hot((cl(y) * g + cl(x)) as usize)
    }

    pub fn snap_hotspot(&self, x: f64, y: f64) -> (f64, f64) {
        let cs = core().terrain.cell;
        let g = self.grid as i64;
        let cl = |v: f64| ((v / cs).floor() as i64).clamp(0, g - 1);
        let (c0, r0) = (cl(x), cl(y));
        if self.is_hot((r0 * g + c0) as usize) {
            return (x, y);
        }
        let mut best: Option<(f64, usize)> = None;
        for ring in 1..g {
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

    #[inline]
    pub fn cell_of(x: f32, y: f32) -> usize {
        let c = (x / CELL_SIZE).floor().clamp(0.0, (GRID_DIM - 1) as f32) as usize;
        let r = (y / CELL_SIZE).floor().clamp(0.0, (GRID_DIM - 1) as f32) as usize;
        r * GRID_DIM + c
    }

    #[inline]
    pub fn allowed(&self, cell: usize, layer: u8) -> bool {
        layer < MAX_LAYERS && (self.cells[cell] >> layer) & 1 == 1
    }

    #[inline]
    pub fn allowed_at(&self, x: f32, y: f32, layer: u8) -> bool {
        self.allowed(Self::cell_of(x, y), layer)
    }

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

    /// All cell indices that allow Layer 0 (for fast uniform O(1) spawn sampling).
    pub fn layer0_cells(&self) -> Vec<u32> {
        self.cells
            .iter()
            .enumerate()
            .filter_map(|(i, &m)| if m & 1 != 0 { Some(i as u32) } else { None })
            .collect()
    }

    pub fn validate(&self) -> Result<MapStats, Vec<String>> {
        let t = &core().terrain;
        let mut errs = Vec::new();
        let n = self.cells.len();
        let blocked = self.cells.iter().filter(|&&c| c == 0).count();
        if blocked as f64 > t.max_blocked * n as f64 {
            errs.push(format!("{:.1}% blocked; max {:.0}%", 100.0 * blocked as f64 / n as f64, 100.0 * t.max_blocked));
        }
        let w = t.window;
        let mut bad_windows = 0;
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
                }
            }
        }
        if bad_windows > 0 {
            errs.push(format!("{bad_windows} aligned {w}x{w} windows are fully blocked"));
        }
        let states: usize = self.cells.iter().map(|c| c.count_ones() as usize).sum();
        if states == 0 {
            errs.push("no open states".into());
        } else {
            let first = self.cells.iter().position(|&c| c != 0).unwrap();
            let layer = self.cells[first].trailing_zeros() as u8;
            let reached = bfs_count(self, first, layer);
            if reached != states {
                errs.push(format!("not connected: {} of {states} states unreachable", states - reached));
            }
        }
        if self.free & 1 == 0 {
            errs.push("layer 0 must be free".into());
        }
        if self.hot & !self.free != 0 {
            errs.push("hotspot layers include locked layers".into());
        }
        if !(0..n).any(|i| self.is_hot(i)) {
            errs.push("no cell allows a hotspot layer".into());
        }
        if self.free != 0xF && errs.is_empty() {
            let base = self.restricted();
            let fstates: usize = base.cells.iter().map(|c| c.count_ones() as usize).sum();
            if let Some(first) = base.cells.iter().position(|&c| c != 0) {
                let reached = bfs_count(&base, first, base.cells[first].trailing_zeros() as u8);
                if reached != fstates {
                    errs.push(format!("free layers not connected: {} of {fstates} unreachable", fstates - reached));
                }
            }
        }
        if errs.is_empty() {
            Ok(MapStats { layers: self.layers, blocked, cells: n, states })
        } else {
            Err(errs)
        }
    }
}

fn bfs_count(map: &TerrainMap, start_cell: usize, start_layer: u8) -> usize {
    let n = map.cells.len();
    let l = map.layers as usize;
    let mut vis = vec![false; n * l];
    let mut q = VecDeque::with_capacity(4096);
    vis[start_layer as usize * n + start_cell] = true;
    q.push_back((start_cell as u32, start_layer));
    let mut count = 0usize;
    while let Some((c, layer)) = q.pop_front() {
        count += 1;
        let c = c as usize;
        for nb in map.neighbours(c).into_iter().flatten() {
            let i = layer as usize * n + nb;
            if !vis[i] && map.allowed(nb, layer) {
                vis[i] = true;
                q.push_back((nb as u32, layer));
            }
        }
        for l2 in 0..l as u8 {
            let i = l2 as usize * n + c;
            if l2 != layer && !vis[i] && map.allowed(c, l2) {
                vis[i] = true;
                q.push_back((c as u32, l2));
            }
        }
    }
    count
}

pub struct HotspotPath {
    rng: SplitMix64,
    pub k: u64,
    pub x: f64,
    pub y: f64,
}

impl HotspotPath {
    pub fn new(seed: u64, map: &TerrainMap) -> Self {
        let c = &core().hotspot;
        let size = core().world.size;
        let mut p = HotspotPath { rng: SplitMix64(seed), k: 0, x: 0.0, y: 0.0 };
        for _ in 0..HOTSPOT_TRIES {
            let (u, v) = (p.rng.f64(), p.rng.f64());
            (p.x, p.y) = (c.margin + (size - 2.0 * c.margin) * u, c.margin + (size - 2.0 * c.margin) * v);
            if map.hot_at(p.x, p.y) {
                return p;
            }
        }
        (p.x, p.y) = map.snap_hotspot(p.x, p.y);
        p
    }

    pub fn advance(&mut self, map: &TerrainMap) {
        let c = &core().hotspot;
        let size = core().world.size;
        let (lo, hi) = (c.margin, size - c.margin);
        let reflect = |v: f64| {
            let span = hi - lo;
            let mut t = (v - lo).rem_euclid(2.0 * span);
            if t > span {
                t = 2.0 * span - t;
            }
            lo + t
        };
        let (x0, y0) = (self.x, self.y);
        self.k += 1;
        for _ in 0..HOTSPOT_TRIES {
            let a = std::f64::consts::TAU * self.rng.f64();
            (self.x, self.y) = (reflect(x0 + a.cos() * c.max_jump), reflect(y0 + a.sin() * c.max_jump));
            if map.hot_at(self.x, self.y) {
                return;
            }
        }
        (self.x, self.y) = map.snap_hotspot(self.x, self.y);
    }

    pub fn seek(&mut self, k: u64, map: &TerrainMap) {
        while self.k < k {
            self.advance(map);
        }
    }
}

/// Deterministic 16 Checkout Register plazas across the 10,000x10,000 warehouse
/// (positioned cleanly in the 16 open courtyards between the 9 Atriums & 12 VIP Roof Pavilions).
pub const CHECKOUT_RADIUS: f32 = 85.0;

pub fn checkout_plazas() -> [(f32, f32); 16] {
    const COORDS: [f32; 4] = [400.0, 3150.0, 6150.0, 9150.0];
    let mut out = [(0.0f32, 0.0f32); 16];
    let mut idx = 0;
    for &cy in &COORDS {
        for &cx in &COORDS {
            out[idx] = (cx, cy);
            idx += 1;
        }
    }
    out
}

pub fn near_checkout(x: f32, y: f32) -> bool {
    let r2 = CHECKOUT_RADIUS * CHECKOUT_RADIUS;
    for (cx, cy) in checkout_plazas() {
        let dx = x - cx;
        let dy = y - cy;
        if dx * dx + dy * dy <= r2 {
            return true;
        }
    }
    false
}

/// Generate the canonical DOORBUSTER Mega-Mart 400x400 terrain map:
/// - `free 3` (L0 Main Sales Floor + L1 Flash Sale Atriums free), `hotspot 2` (L1 Atriums only)
/// - `0.00%` blocked cells; `67.7%` wide-open Layer 0 Sales Floor across the 10,000x10,000 warehouse
/// - 9 Grand Flash Sale Atriums (`3x3` grid at cells `[66, 186, 306]`, spaced exactly 3,000u apart):
///   unobstructed 375u-radius circular plazas (`1`) with 125u-radius Flash Sale cores (`3`)
/// - 12 Blunt-Belly VIP Roof Pavilions (`8`, Layer 3) centered between adjacent Atriums so crowds
///   naturally split around both sides of each pavilion during Flash Sale migrations
/// - Perimeter Catwalk & VIP Elevator rings (`D` = L0 + L2 + L3) wrapping every pavilion edge
pub fn generate_warehouse_map() -> TerrainMap {
    const CENTERS: [isize; 3] = [66, 186, 306];
    const HALF_LEN: isize = 44;
    const BELLY_END: isize = 15; // floor(44 * 0.35)
    const AMP: isize = 36;
    const PLAZA_R: isize = 15;
    const HOT_R: isize = 5;

    let mut cells = vec![1u8; GRID_CELLS];

    // 1. Place 12 symmetrical Blunt-Belly VIP Roof Pavilions (`8`) between adjacent Atriums.
    // Exact integer taper: perp <= 36 for along <= 15, else perp * 143 <= 180 * (44 - along).
    let mut place_pavilion = |mr: isize, mc: isize, horiz: bool| {
        for dr in -HALF_LEN..=HALF_LEN {
            let rr = mr + dr;
            if !(0..GRID_DIM as isize).contains(&rr) {
                continue;
            }
            for dc in -HALF_LEN..=HALF_LEN {
                let cc = mc + dc;
                if !(0..GRID_DIM as isize).contains(&cc) {
                    continue;
                }
                let (along, perp) = if horiz { (dc.abs(), dr.abs()) } else { (dr.abs(), dc.abs()) };
                let inside = if along <= BELLY_END {
                    perp <= AMP
                } else {
                    perp * 143 <= 180 * (HALF_LEN - along)
                };
                if inside {
                    cells[rr as usize * GRID_DIM + cc as usize] = 8;
                }
            }
        }
    };

    for &r in &CENTERS {
        for j in 0..CENTERS.len() - 1 {
            place_pavilion(r, (CENTERS[j] + CENTERS[j + 1]) / 2, true);
        }
    }
    for &c in &CENTERS {
        for j in 0..CENTERS.len() - 1 {
            place_pavilion((CENTERS[j] + CENTERS[j + 1]) / 2, c, false);
        }
    }

    // 2. Carve the 9 unobstructed circular Grand Flash Sale Atriums (375u plaza `1`, 125u core `3`).
    for &cr in &CENTERS {
        for &cc in &CENTERS {
            for dr in -PLAZA_R..=PLAZA_R {
                let rr = cr + dr;
                if !(0..GRID_DIM as isize).contains(&rr) {
                    continue;
                }
                for dc in -PLAZA_R..=PLAZA_R {
                    let cc2 = cc + dc;
                    if !(0..GRID_DIM as isize).contains(&cc2) {
                        continue;
                    }
                    let d2 = dr * dr + dc * dc;
                    if d2 <= HOT_R * HOT_R {
                        cells[rr as usize * GRID_DIM + cc2 as usize] = 3;
                    } else if d2 <= PLAZA_R * PLAZA_R {
                        cells[rr as usize * GRID_DIM + cc2 as usize] = 1;
                    }
                }
            }
        }
    }

    // 3. Add perimeter Catwalk (L2) & VIP Roof (L3) elevators (`D`) on every Floor cell adjacent to `8`.
    let snap = cells.clone();
    for r in 0..GRID_DIM {
        for c in 0..GRID_DIM {
            let idx = r * GRID_DIM + c;
            if snap[idx] & 1 == 0 {
                continue;
            }
            let touches_roof = (r > 0 && snap[idx - GRID_DIM] == 8)
                || (r + 1 < GRID_DIM && snap[idx + GRID_DIM] == 8)
                || (c > 0 && snap[idx - 1] == 8)
                || (c + 1 < GRID_DIM && snap[idx + 1] == 8);
            if touches_roof {
                cells[idx] |= 0xC;
            }
        }
    }

    TerrainMap::from_cells(cells).with_layers(0b0011, 0b0010)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn warehouse_map_is_valid_and_roundtrips() {
        let map = generate_warehouse_map();
        let stats = map.validate().expect("warehouse map must pass all core rules");
        assert_eq!(stats.layers, 4);
        assert_eq!(map.free, 0b0011);
        assert_eq!(map.hot, 0b0010);
        assert_eq!(stats.blocked_share(), 0.0, "zero blocked cells across entire warehouse");
        assert!(map.cells.contains(&1), "must have L0-only cells for REJECT 16");
        assert!(map.cells.iter().any(|&m| m & 0b0010 != 0), "must have L1 Flash Sale Atriums");
        assert!(map.cells.iter().any(|&m| m & 0b0100 != 0), "must have L2 Catwalk elevators");
        assert!(map.cells.iter().any(|&m| m & 0b1000 != 0), "must have L3 VIP Roof pavilions");
        for (cx, cy) in checkout_plazas() {
            assert!(map.allowed(TerrainMap::cell_of(cx, cy), 0), "checkout plaza ({cx}, {cy}) must be on open L0");
        }
        let text = map.to_text();
        let parsed = TerrainMap::parse(&text).expect("roundtrip parse");
        assert_eq!(parsed, map);
    }

    #[test]
    fn hotspot_path_matches_spec() {
        let map = generate_warehouse_map();
        for seed in 1u64..=30 {
            let mut p = HotspotPath::new(seed, &map);
            assert!(map.hot_at(p.x, p.y));
            for _ in 0..5 {
                let (x0, y0) = (p.x, p.y);
                p.advance(&map);
                assert!(map.hot_at(p.x, p.y));
                assert!(p.x >= 500.0 && p.x <= 9500.0 && p.y >= 500.0 && p.y <= 9500.0);
                let dist = ((p.x - x0).powi(2) + (p.y - y0).powi(2)).sqrt();
                assert!(dist >= 2750.0, "seed {seed} jumped only {dist:.1}u (expected ~3000u between atriums)");
            }
        }
    }
}
