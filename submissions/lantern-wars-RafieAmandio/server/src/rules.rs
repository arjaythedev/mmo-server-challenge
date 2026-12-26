//! Core rules, copied from the repo's `crates/common` (core.rs, rng.rs, map.rs)
//! because the bots check them to the decimal. Numbers are data/core.json's.

pub const WORLD: f32 = 10_000.0;
pub const STEP: f32 = 5.0;
pub const TGRID: usize = 400; // terrain cells per side
pub const TCELL: f32 = 25.0;
pub const HOT_EVERY: u32 = 1200;
pub const HOT_RADIUS: f32 = 200.0;
const HOT_MARGIN: f64 = 500.0;
const HOT_JUMP: f64 = 3000.0;
const HOT_TRIES: u32 = 1000;
pub const USE_COOLDOWN: u32 = 20;
/// data/core.json use.outcomes: (weight out of 1000, reward)
pub const OUTCOMES: [(u32, u64); 6] = [(600, 1), (250, 5), (100, 25), (40, 100), (9, 1000), (1, 10000)];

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
        ((self.next_u64() >> 32) * n as u64 >> 32) as u32
    }
}

/// One USE roll: (outcome index, reward), exact odds from OUTCOMES.
pub fn roll_use(rng: &mut SplitMix64) -> (u16, u64) {
    let mut r = rng.below(1000);
    for (i, &(w, reward)) in OUTCOMES.iter().enumerate() {
        if r < w {
            return (i as u16, reward);
        }
        r -= w;
    }
    unreachable!()
}

/// The terrain map (docs/CORE.md -> Terrain). No file = every cell '1'.
pub struct Map {
    pub cells: Vec<u8>,
    pub free: u8,
    pub hot: u8,
}

impl Map {
    pub fn open() -> Self {
        Map { cells: vec![1; TGRID * TGRID], free: 0xF, hot: 0xF }
    }

    pub fn parse(text: &str) -> Result<Self, String> {
        let mut lines: Vec<&str> = text.lines().map(|l| l.trim_end_matches('\r')).collect();
        while lines.last().is_some_and(|l| l.is_empty()) {
            lines.pop();
        }
        let (mut free, mut hot) = (0xFu8, None);
        while let Some(l) = lines.first().copied() {
            let mut it = l.split_whitespace();
            let (Some(key @ ("free" | "hotspot")), Some(v), None) = (it.next(), it.next(), it.next()) else { break };
            let m = u8::from_str_radix(v, 16).ok().filter(|&m| m > 0 && m <= 0xF).ok_or(format!("bad header {l:?}"))?;
            if key == "free" { free = m } else { hot = Some(m) }
            lines.remove(0);
        }
        if lines.len() != TGRID || lines.iter().any(|l| l.len() != TGRID) {
            return Err(format!("expected {TGRID} lines of {TGRID} hex digits"));
        }
        let cells = lines.iter().flat_map(|l| l.chars()).map(|c| c.to_digit(16).map(|d| d as u8)).collect::<Option<Vec<_>>>().ok_or("not hex")?;
        Ok(Map { cells, free, hot: hot.unwrap_or(free) })
    }

    #[inline]
    pub fn cell_of(x: f32, y: f32) -> usize {
        let hi = (TGRID - 1) as f32;
        let c = (x / TCELL).floor().clamp(0.0, hi) as usize;
        let r = (y / TCELL).floor().clamp(0.0, hi) as usize;
        r * TGRID + c
    }

    #[inline]
    pub fn allowed_at(&self, x: f32, y: f32, layer: u8) -> bool {
        layer < 4 && (self.cells[Self::cell_of(x, y)] >> layer) & 1 == 1
    }

    pub fn is_free(&self, layer: u8) -> bool {
        layer < 4 && (self.free >> layer) & 1 == 1
    }

    fn hot_at(&self, x: f64, y: f64) -> bool {
        let g = TGRID as i64;
        let cl = |v: f64| ((v / TCELL as f64).floor() as i64).clamp(0, g - 1);
        self.cells[(cl(y) * g + cl(x)) as usize] & self.hot != 0
    }

    /// Nearest cell centre that allows a hotspot layer (ties: lower index).
    fn snap_hotspot(&self, x: f64, y: f64) -> (f64, f64) {
        if self.hot_at(x, y) {
            return (x, y);
        }
        let cs = TCELL as f64;
        let best = (0..self.cells.len())
            .filter(|&i| self.cells[i] & self.hot != 0)
            .map(|i| {
                let (cx, cy) = (((i % TGRID) as f64 + 0.5) * cs, ((i / TGRID) as f64 + 0.5) * cs);
                (((cx - x).powi(2) + (cy - y).powi(2)).sqrt(), i, cx, cy)
            })
            .min_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        best.map_or((x, y), |b| (b.2, b.3))
    }
}

/// Normalize a MOVE direction (core rule).
#[inline]
pub fn unit_dir(dx: f32, dy: f32) -> (f32, f32) {
    let len = (dx * dx + dy * dy).sqrt();
    if len > 1e-6 && len.is_finite() { (dx / len, dy / len) } else { (0.0, 0.0) }
}

/// One tick of exact core movement with terrain slides (core::step_terrain).
#[inline]
pub fn step(map: &Map, x: f32, y: f32, dx: f32, dy: f32, layer: u8) -> (f32, f32) {
    let (tx, ty) = ((x + dx * STEP).clamp(0.0, WORLD), (y + dy * STEP).clamp(0.0, WORLD));
    if map.allowed_at(tx, ty, layer) {
        return (tx, ty);
    }
    if dx != 0.0 && map.allowed_at(tx, y, layer) {
        return (tx, y);
    }
    if dy != 0.0 && map.allowed_at(x, ty, layer) {
        return (x, ty);
    }
    (x, y)
}

/// The seeded hotspot path (core::HotspotPath).
#[derive(Clone)]
pub struct Hotspot {
    rng: SplitMix64,
    pub k: u64,
    pub x: f64,
    pub y: f64,
}

impl Hotspot {
    pub fn new(seed: u64, map: &Map) -> Self {
        let span = WORLD as f64 - 2.0 * HOT_MARGIN;
        let mut p = Hotspot { rng: SplitMix64(seed), k: 0, x: 0.0, y: 0.0 };
        for _ in 0..HOT_TRIES {
            let (u, v) = (p.rng.f64(), p.rng.f64());
            (p.x, p.y) = (HOT_MARGIN + span * u, HOT_MARGIN + span * v);
            if map.hot_at(p.x, p.y) {
                return p;
            }
        }
        (p.x, p.y) = map.snap_hotspot(p.x, p.y);
        p
    }

    pub fn advance(&mut self, map: &Map) {
        let (lo, span) = (HOT_MARGIN, WORLD as f64 - 2.0 * HOT_MARGIN);
        let reflect = |v: f64| {
            let mut t = (v - lo).rem_euclid(2.0 * span);
            if t > span {
                t = 2.0 * span - t;
            }
            lo + t
        };
        let (x0, y0) = (self.x, self.y);
        self.k += 1;
        for _ in 0..HOT_TRIES {
            let a = std::f64::consts::TAU * self.rng.f64();
            (self.x, self.y) = (reflect(x0 + a.cos() * HOT_JUMP), reflect(y0 + a.sin() * HOT_JUMP));
            if map.hot_at(self.x, self.y) {
                return;
            }
        }
        (self.x, self.y) = map.snap_hotspot(self.x, self.y);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn odds_and_steps() {
        assert_eq!(OUTCOMES.iter().map(|o| o.0).sum::<u32>(), 1000);
        let mut rng = SplitMix64(7);
        let mut n = [0u32; 6];
        for _ in 0..100_000 {
            n[roll_use(&mut rng).0 as usize] += 1;
        }
        assert!((n[0] as i32 - 60_000).abs() < 1500 && n[5] > 50);
        let m = Map::open();
        assert_eq!(step(&m, 9998.0, 0.0, 1.0, 0.0, 0), (10000.0, 0.0));
        assert_eq!(step(&m, 100.0, 100.0, 1.0, 0.0, 1), (100.0, 100.0)); // layer 1 nowhere
        let mut h = Hotspot::new(42, &m);
        for _ in 0..200 {
            let (x0, y0) = (h.x, h.y);
            h.advance(&m);
            assert!((500.0..=9500.0).contains(&h.x) && (500.0..=9500.0).contains(&h.y));
            let _ = (x0, y0);
        }
    }
}
