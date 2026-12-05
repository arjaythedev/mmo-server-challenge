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

#[derive(Deserialize, Debug, Clone)]
pub struct Core {
    pub world: World,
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
pub struct HotspotPath {
    rng: SplitMix64,
    pub k: u64,
    pub x: f64,
    pub y: f64,
}

impl HotspotPath {
    pub fn new(seed: u64) -> Self {
        let c = &core().hotspot;
        let size = core().world.size;
        let mut p = HotspotPath { rng: SplitMix64(seed), k: 0, x: 0.0, y: 0.0 };
        let (u, v) = (p.rng.f64(), p.rng.f64());
        p.x = c.margin + (size - 2.0 * c.margin) * u;
        p.y = c.margin + (size - 2.0 * c.margin) * v;
        p
    }
    pub fn advance(&mut self) {
        let c = &core().hotspot;
        let size = core().world.size;
        let a = std::f64::consts::TAU * self.rng.f64();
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
        self.x = reflect(self.x + a.cos() * c.max_jump);
        self.y = reflect(self.y + a.sin() * c.max_jump);
        self.k += 1;
    }
    pub fn seek(&mut self, k: u64) {
        while self.k < k {
            self.advance();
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
        let mut p = HotspotPath::new(42);
        for _ in 0..500 {
            p.advance();
            assert!(p.x >= 500.0 && p.x <= 9500.0 && p.y >= 500.0 && p.y <= 9500.0);
        }
        assert_eq!(step_pos(9998.0, 0.0, 1.0, 0.0), (10000.0, 0.0));
    }
}
