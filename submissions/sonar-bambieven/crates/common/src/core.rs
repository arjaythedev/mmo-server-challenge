//! The core contract every entry speaks (docs/CORE.md): the shared numbers
//! from data/core.json, the seeded hotspot path, and the USE odds table.

use crate::rng::SplitMix64;
use serde::Deserialize;
use std::sync::OnceLock;

#[derive(Deserialize, Debug, Clone)]
pub struct World {
    pub size: f64,
    pub tick_hz: u32,
    pub speed: f64,
    pub aoi: f64,
    pub aoi_keep: f64,
    pub near: f64,
    pub far_every: u32,
}

#[derive(Deserialize, Debug, Clone)]
pub struct Hotspot {
    pub every_ticks: u32,
    pub radius: f64,
    pub margin: f64,
    pub max_jump: f64,
}

#[derive(Deserialize, Debug, Clone)]
pub struct Outcome {
    pub name: String,
    pub weight: u32,
    pub reward: u64,
}

#[derive(Deserialize, Debug, Clone)]
pub struct Use {
    pub cooldown_ticks: u32,
    pub reply_ticks: u32,
    pub outcomes: Vec<Outcome>,
}

/// The terrain map's shape and the anti-gaming limits (docs/CORE.md -> Terrain).
#[derive(Deserialize, Debug, Clone)]
pub struct Terrain {
    /// side of a map cell, in world units
    pub cell: f64,
    /// cells per side (grid * cell = world size)
    pub grid: usize,
    /// layers a cell's hex digit can allow (bit k = layer k)
    pub layers: u8,
    /// at most this share of cells may be blocked for everyone ('0')
    pub max_blocked: f64,
    /// every aligned window x window block of cells needs a non-blocked cell
    pub window: usize,
}

#[derive(Deserialize, Debug, Clone)]
pub struct Core {
    pub world: World,
    pub terrain: Terrain,
    pub hotspot: Hotspot,
    #[serde(rename = "use")]
    pub use_: Use,
}

impl Core {
    /// Distance a player moves per tick.
    pub fn step(&self) -> f64 {
        self.world.speed / self.world.tick_hz as f64
    }
    pub fn total_weight(&self) -> u32 {
        self.use_.outcomes.iter().map(|o| o.weight).sum()
    }
    /// The outcome for a uniform draw `u` in [0, 1).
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

static CORE: OnceLock<Core> = OnceLock::new();

/// The core numbers (compiled in from data/core.json).
pub fn core() -> &'static Core {
    CORE.get_or_init(|| serde_json::from_str(include_str!("../../../data/core.json")).expect("data/core.json"))
}

/// Exact core movement: one tick from (x, y) in unit direction (dx, dy),
/// clamped to the world. Both sides compute it the same way in f32.
#[inline]
pub fn step_pos(x: f32, y: f32, dx: f32, dy: f32) -> (f32, f32) {
    let c = core();
    let s = c.step() as f32;
    let size = c.world.size as f32;
    ((x + dx * s).clamp(0.0, size), (y + dy * s).clamp(0.0, size))
}

/// Exact core movement with terrain, for a player on `layer`. One tick:
/// (tx, ty) = step_pos(...). If the map allows `layer` in the cell of
/// (tx, ty), move there. Otherwise slide: x only if dx != 0 and the cell of
/// (x + dx*5 clamped, y) allows it, else y only if dy != 0 and the cell of
/// (x, y + dy*5 clamped) allows it, else stay put. All in f32, so the server,
/// the bots and any client prediction agree bit for bit. With the open map
/// (no map file: every cell '1', everyone on layer 0) this is `step_pos`.
#[inline]
pub fn step_terrain(map: &crate::map::TerrainMap, x: f32, y: f32, dx: f32, dy: f32, layer: u8) -> (f32, f32) {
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

/// Normalize a MOVE direction the way the server must.
#[inline]
pub fn unit_dir(dx: f32, dy: f32) -> (f32, f32) {
    let len = (dx * dx + dy * dy).sqrt();
    if len > 1e-6 && len.is_finite() {
        (dx / len, dy / len)
    } else {
        (0.0, 0.0)
    }
}

/// The hotspot's position for period k (ticks [k*every, (k+1)*every)).
///
/// rng = splitmix64(seed). Period 0: draw u then v;
/// x = margin + (size - 2*margin)*u, y likewise with v. Every later period
/// moves exactly `max_jump` units: draw u, angle = 2*pi*u, step by
/// (cos, sin) * max_jump, and reflect off the box [margin, size - margin].
/// A fixed jump keeps every minute equally hard: how tightly the crowd packs
/// depends on how far it has to run.
#[derive(Clone)]
pub struct HotspotPath {
    rng: SplitMix64,
    pub k: u64,
    pub x: f64,
    pub y: f64,
}

/// Draws per period before falling back to the nearest allowed cell.
pub const HOTSPOT_TRIES: u32 = 1000;

impl HotspotPath {
    /// Period 0 of the path for `seed` on `map`. On a map where some cells
    /// don't allow a hotspot layer, a draw that lands in one is drawn again
    /// (up to HOTSPOT_TRIES times, then the nearest allowed cell). On the open
    /// map, and any map where every cell allows a hotspot layer, the first
    /// draw always stands.
    pub fn new(seed: u64, map: &crate::map::TerrainMap) -> Self {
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
    /// The next period: jump exactly 3,000 units in a random direction,
    /// reflecting into the box; redrawn like period 0 while it lands on a cell
    /// that doesn't allow a hotspot layer.
    pub fn advance(&mut self, map: &crate::map::TerrainMap) {
        let c = &core().hotspot;
        let size = core().world.size;
        let (lo, hi) = (c.margin, size - c.margin);
        let reflect = |v: f64| {
            // fold back into [lo, hi]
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
    pub fn seek(&mut self, k: u64, map: &crate::map::TerrainMap) {
        while self.k < k {
            self.advance(map);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn core_numbers_load_and_odds_add_up() {
        let c = core();
        assert_eq!(c.step(), 5.0);
        assert_eq!(c.total_weight(), 1000);
        assert_eq!(c.roll(0.0), 0);
        assert_eq!(c.roll(0.9999), c.use_.outcomes.len() - 1);
        let open = crate::map::TerrainMap::open();
        let mut p = HotspotPath::new(42, &open);
        for _ in 0..500 {
            p.advance(&open);
            assert!(p.x >= 500.0 && p.x <= 9500.0 && p.y >= 500.0 && p.y <= 9500.0);
        }
        assert_eq!(step_pos(9998.0, 0.0, 1.0, 0.0), (10000.0, 0.0));
        assert_eq!(c.terrain.grid as f64 * c.terrain.cell, c.world.size);
    }

    use crate::map::TerrainMap;

    /// A map that is all '1' except the given (col, row) -> digit cells.
    fn map_with(cells: &[(usize, usize, u8)]) -> TerrainMap {
        let mut m = TerrainMap::open();
        for &(c, r, d) in cells {
            m.set(c, r, d);
        }
        m
    }

    #[test]
    fn step_terrain_open_map_is_step_pos() {
        let m = TerrainMap::open();
        let (dx, dy) = unit_dir(3.0, -4.0);
        let mut p = (5000.0f32, 5000.0f32);
        for _ in 0..1000 {
            let q = step_terrain(&m, p.0, p.1, dx, dy, 0);
            assert_eq!(q, step_pos(p.0, p.1, dx, dy));
            p = q;
        }
        // world edge: clamped exactly like step_pos, x = 10000 is cell 399
        assert_eq!(step_terrain(&m, 9998.0, 0.0, 1.0, 0.0, 0), (10000.0, 0.0));
        assert_eq!(TerrainMap::cell_of(10000.0, 10000.0), 399 * 400 + 399);
        assert_eq!(step_terrain(&m, 9998.0, 9999.0, 1.0, 0.0, 0), (10000.0, 9999.0));
        // layer 1 is not allowed anywhere on the open map: stay put
        assert_eq!(step_terrain(&m, 100.0, 100.0, 1.0, 0.0, 1), (100.0, 100.0));
    }

    #[test]
    fn step_terrain_blocked_and_slides() {
        // cell (4, 4) = x,y in [100, 125) is water ('2'): blocked on foot
        let m = map_with(&[(4, 4, 2)]);
        // walking east into it from (97, 110): stopped at the edge
        assert_eq!(step_terrain(&m, 97.0, 110.0, 1.0, 0.0, 0), (97.0, 110.0));
        // ...but layer 1 standing on the water cell can't leave it onto layer-0-only land
        assert_eq!(step_terrain(&m, 110.0, 110.0, 1.0, 0.0, 1), (115.0, 110.0));
        assert_eq!(step_terrain(&m, 122.0, 110.0, 1.0, 0.0, 1), (122.0, 110.0));
        assert_eq!(step_terrain(&m, 110.0, 110.0, 0.6, 0.8, 1), (113.0, 114.0));
        // diagonal into the blocked cell from the west: slides along y
        let (dx, dy) = unit_dir(1.0, 1.0);
        let (tx, ty) = step_pos(98.0, 98.0, dx, dy);
        assert!(!m.allowed_at(tx, ty, 0));
        // x-only target (101.5, 98) is in cell (4, 3) which is open: slide along x
        assert_eq!(step_terrain(&m, 98.0, 98.0, dx, dy, 0), (98.0 + dx * 5.0, 98.0));
        // slide y: x-only target blocked, y-only target open
        let m = map_with(&[(4, 4, 2), (4, 3, 2)]);
        assert_eq!(step_terrain(&m, 98.0, 98.0, dx, dy, 0), (98.0, 98.0 + dy * 5.0));
        // corner: everything ahead blocked -> stay
        let m = map_with(&[(4, 4, 2), (4, 3, 2), (3, 4, 2)]);
        assert_eq!(step_terrain(&m, 98.0, 98.0, dx, dy, 0), (98.0, 98.0));
        // a '3' (dock) cell is open to both layers
        let m = map_with(&[(4, 4, 3)]);
        assert_eq!(step_terrain(&m, 97.0, 110.0, 1.0, 0.0, 0), (102.0, 110.0));
        assert!(m.allowed_at(102.0, 110.0, 1) && !m.allowed_at(97.0, 110.0, 1));
        // world edge with a blocked edge cell: clamp first, then the map decides
        let m = map_with(&[(399, 0, 0)]);
        assert_eq!(step_terrain(&m, 9973.0, 10.0, 1.0, 0.0, 0), (9973.0, 10.0));
        assert_eq!(step_terrain(&m, 9960.0, 10.0, 1.0, 0.0, 0), (9965.0, 10.0));
    }
}
