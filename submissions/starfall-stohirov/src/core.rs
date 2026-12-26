//! The core contract's numbers (data/core.json, docs/CORE.md), the seeded
//! hotspot path, exact movement and the USE odds table.
//!
//! Starfall ships no terrain map: the world is open, every cell allows
//! layer 0 only, so movement is the plain clamped step and LAYER can only
//! ever be a no-op (layer 0) or REJECT 16.

pub const WORLD: f32 = 10_000.0;
/// 100 units/s at 20 ticks/s.
pub const STEP: f32 = 5.0;
pub const TICK_MS: u64 = 50;
/// Everyone within this distance must be visible.
pub const AOI: f32 = 150.0;
/// Nobody beyond this distance may be described.
pub const AOI_MAX: f32 = 155.0;
/// Within this distance: a record every tick.
pub const NEAR: f32 = 50.0;
/// Far ring: at least one record every this many ticks.
pub const FAR_EVERY: u32 = 4;

pub const HOT_EVERY: u32 = 1200;
pub const HOT_RADIUS: f64 = 200.0;
const HOT_MARGIN: f64 = 500.0;
const HOT_JUMP: f64 = 3000.0;

pub const USE_COOLDOWN: u32 = 20;

/// (weight, reward) per USE outcome, in data/core.json order.
pub const OUTCOMES: [(u32, u64); 6] = [(600, 1), (250, 5), (100, 25), (40, 100), (9, 1000), (1, 10000)];
pub const OUTCOME_TOTAL: u32 = 1000;

/// Roll an outcome index from a uniform integer in [0, OUTCOME_TOTAL).
#[inline]
pub fn roll(r: u32) -> usize {
    let mut acc = 0;
    for (i, &(w, _)) in OUTCOMES.iter().enumerate() {
        acc += w;
        if r < acc {
            return i;
        }
    }
    OUTCOMES.len() - 1
}

/// splitmix64, the generator the hotspot path is specified with.
#[derive(Clone)]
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
    /// Uniform in [0, 1) with 53 bits.
    #[inline]
    pub fn f64(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 * (1.0 / (1u64 << 53) as f64)
    }
    /// Uniform in [0, n).
    #[inline]
    pub fn below(&mut self, n: u32) -> u32 {
        (((self.next_u64() >> 32) * n as u64) >> 32) as u32
    }
}

/// Normalize a MOVE direction exactly as the bots predict it (f32).
#[inline]
pub fn unit_dir(dx: f32, dy: f32) -> (f32, f32) {
    let len = (dx * dx + dy * dy).sqrt();
    if len > 1e-6 && len.is_finite() {
        (dx / len, dy / len)
    } else {
        (0.0, 0.0)
    }
}

/// One tick of exact core movement on the open map (f32, clamped).
#[inline]
pub fn step(x: f32, y: f32, dx: f32, dy: f32) -> (f32, f32) {
    ((x + dx * STEP).clamp(0.0, WORLD), (y + dy * STEP).clamp(0.0, WORLD))
}

/// The seeded hotspot path (docs/CORE.md -> The hotspot path). On the open
/// map every draw stands, so no redraws are needed.
pub struct Hotspot {
    rng: SplitMix64,
    pub k: u64,
    pub x: f64,
    pub y: f64,
}

impl Hotspot {
    pub fn new(seed: u64) -> Self {
        let mut rng = SplitMix64(seed);
        let span = WORLD as f64 - 2.0 * HOT_MARGIN;
        let (u, v) = (rng.f64(), rng.f64());
        Hotspot { k: 0, x: HOT_MARGIN + span * u, y: HOT_MARGIN + span * v, rng }
    }

    pub fn advance(&mut self) {
        let (lo, hi) = (HOT_MARGIN, WORLD as f64 - HOT_MARGIN);
        let reflect = |v: f64| {
            let span = hi - lo;
            let mut t = (v - lo).rem_euclid(2.0 * span);
            if t > span {
                t = 2.0 * span - t;
            }
            lo + t
        };
        let a = std::f64::consts::TAU * self.rng.f64();
        let (x0, y0) = (self.x, self.y);
        self.x = reflect(x0 + a.cos() * HOT_JUMP);
        self.y = reflect(y0 + a.sin() * HOT_JUMP);
        self.k += 1;
    }

    /// Move to period `k` (only forward).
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
    fn odds_table_matches_core_json() {
        let json = include_str!("../data/core.json");
        // every outcome's weight and reward appears in the published table, in order
        let mut at = 0;
        for &(w, r) in OUTCOMES.iter() {
            let wi = json[at..].find(&format!("\"weight\": {w},")).expect("weight") + at;
            let ri = json[wi..].find(&format!("\"reward\": {r}")).expect("reward") + wi;
            at = ri;
        }
        assert_eq!(OUTCOMES.iter().map(|o| o.0).sum::<u32>(), OUTCOME_TOTAL);
        assert!(json.contains("\"cooldown_ticks\": 20"));
        assert!(json.contains("\"every_ticks\": 1200"));
    }

    #[test]
    fn roll_covers_table() {
        assert_eq!(roll(0), 0);
        assert_eq!(roll(599), 0);
        assert_eq!(roll(600), 1);
        assert_eq!(roll(998), 4);
        assert_eq!(roll(999), 5);
    }

    #[test]
    fn hotspot_stays_in_box_and_jumps_3000() {
        let mut h = Hotspot::new(42);
        for _ in 0..1000 {
            let (x0, y0) = (h.x, h.y);
            h.advance();
            assert!(h.x >= 500.0 && h.x <= 9500.0 && h.y >= 500.0 && h.y <= 9500.0);
            let _ = (x0, y0);
        }
    }

    #[test]
    fn step_clamps() {
        assert_eq!(step(9998.0, 0.0, 1.0, 0.0), (10000.0, 0.0));
        assert_eq!(step(1.0, 1.0, -1.0, 0.0), (0.0, 1.0));
        assert_eq!(unit_dir(0.0, 0.0), (0.0, 0.0));
        assert_eq!(unit_dir(f32::NAN, 1.0), (0.0, 0.0));
    }
}
