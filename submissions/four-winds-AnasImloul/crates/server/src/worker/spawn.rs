use std::sync::atomic::AtomicU64;
use std::sync::atomic::Ordering::Relaxed;
use tide::core::core;
use tide::map::TerrainMap;
use tide::rng::SplitMix64;

/// Spawns walk a Halton sequence over the map (evenly spread, no clumps) and skip the ground within AVOID_VENUE of a
/// hotspot venue or AVOID_ROAD of the straight road between two venues one jump apart.
pub(super) static SPAWNS: AtomicU64 = AtomicU64::new(0);
pub(super) static AVOID: std::sync::OnceLock<Avoid> = std::sync::OnceLock::new();
pub(super) const AVOID_VENUE: f32 = 450.0;
pub(super) const AVOID_ROAD: f32 = 250.0;

pub(super) struct Avoid {
    venues: Vec<(f32, f32)>,
    roads: Vec<((f32, f32), (f32, f32))>,
}

impl Avoid {
    /// Venues are the 8-connected groups of cells the hotspot may land in, when they are few and small.
    pub(super) fn new(map: &TerrainMap) -> Avoid {
        let g = map.grid;
        let hot: Vec<bool> = (0..g * g).map(|c| map.is_hot(c)).collect();
        if hot.iter().filter(|&&h| h).count() > g * g / 50 {
            return Avoid { venues: Vec::new(), roads: Vec::new() };
        }
        let mut seen = vec![false; g * g];
        let mut venues = Vec::new();
        for c0 in 0..g * g {
            if !hot[c0] || seen[c0] {
                continue;
            }
            let (mut st, mut n, mut sx, mut sy) = (vec![c0], 0f32, 0f32, 0f32);
            seen[c0] = true;
            while let Some(c) = st.pop() {
                let (x, y) = map.centre(c);
                (n, sx, sy) = (n + 1.0, sx + x, sy + y);
                let (r, k) = ((c / g) as i64, (c % g) as i64);
                for (dr, dk) in [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)] {
                    let (r2, k2) = (r + dr, k + dk);
                    if r2 >= 0 && k2 >= 0 && (r2 as usize) < g && (k2 as usize) < g {
                        let c2 = r2 as usize * g + k2 as usize;
                        if hot[c2] && !seen[c2] {
                            seen[c2] = true;
                            st.push(c2);
                        }
                    }
                }
            }
            venues.push((sx / n, sy / n));
        }
        let jump = core().hotspot.max_jump as f32;
        let mut roads = Vec::new();
        for (i, &a) in venues.iter().enumerate() {
            for &b in &venues[i + 1..] {
                if ((a.0 - b.0).hypot(a.1 - b.1) - jump).abs() < 200.0 {
                    roads.push((a, b));
                }
            }
        }
        eprintln!("spawn spread: {} venues, {} roads kept clear", venues.len(), roads.len());
        Avoid { venues, roads }
    }

    pub(super) fn clear(&self, x: f32, y: f32) -> bool {
        self.venues.iter().all(|&(vx, vy)| (x - vx).hypot(y - vy) > AVOID_VENUE)
            && self.roads.iter().all(|&((ax, ay), (bx, by))| {
                let (dx, dy) = (bx - ax, by - ay);
                let t = (((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
                (x - ax - t * dx).hypot(y - ay - t * dy) > AVOID_ROAD
            })
    }
}

pub(super) fn halton(mut i: u64, b: u64) -> f64 {
    let (mut f, mut r) = (1.0, 0.0);
    while i > 0 {
        f /= b as f64;
        r += f * (i % b) as f64;
        i /= b;
    }
    r
}

/// Anywhere on the map, on a cell that allows layer 0 (core rule), whatever the clan: an even spread keeps crowds
/// (and their view cost) off the villages.
pub(super) fn spawn(map: &TerrainMap, rng: &mut SplitMix64) -> (f32, f32) {
    let size = core().world.size;
    let av = AVOID.get_or_init(|| Avoid::new(map));
    for _ in 0..1000 {
        let i = SPAWNS.fetch_add(1, Relaxed) + 1;
        let (x, y) = ((halton(i, 2) * size) as f32, (halton(i, 3) * size) as f32);
        if map.allowed_at(x, y, 0) && av.clear(x, y) {
            return (x, y);
        }
    }
    for _ in 0..1000 {
        let (x, y) = ((rng.f64() * size) as f32, (rng.f64() * size) as f32);
        if map.allowed_at(x, y, 0) {
            return (x, y);
        }
    }
    (0..map.cells.len()).find(|&c| map.allowed(c, 0)).map(|c| map.centre(c)).unwrap_or((size as f32 / 2.0, size as f32 / 2.0))
}
