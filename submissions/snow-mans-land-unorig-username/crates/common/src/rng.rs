//! splitmix64: the specified PRNG for anything the bot must be able to
//! reproduce (Big Frenzy positions). Also fine as a fast general RNG.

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
    /// Uniform in [0, 1) with 53 bits.
    #[inline]
    pub fn f64(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 * (1.0 / (1u64 << 53) as f64)
    }
    #[inline]
    pub fn below(&mut self, n: u32) -> u32 {
        ((self.next_u64() >> 32) * n as u64 >> 32) as u32
    }
}

/// Big Frenzy center for period k (active during ticks [k*1200, (k+1)*1200)).
///
/// Spec: rng = splitmix64(seed). For each period in order, draw u (for y)
/// then v (for x). Period 0: y = 500 + 9000u. Later: y = clamp(prev + (2u-1)*3000, 500, 9500).
/// x = coast_x(y) + 60 + 120v (shore water, reachable by a cast from the beach).
pub struct FrenzyPath {
    rng: SplitMix64,
    pub k: u64,
    pub y: f64,
    pub x: f64,
}

impl FrenzyPath {
    pub fn new(seed: u64) -> Self {
        let mut p = FrenzyPath { rng: SplitMix64(seed), k: 0, y: 0.0, x: 0.0 };
        let u = p.rng.f64();
        let v = p.rng.f64();
        p.y = 500.0 + 9000.0 * u;
        p.x = crate::terrain::coast_x(p.y) + 60.0 + 120.0 * v;
        p
    }
    pub fn advance(&mut self) {
        let u = self.rng.f64();
        let v = self.rng.f64();
        self.y = (self.y + (2.0 * u - 1.0) * 3000.0).clamp(500.0, 9500.0);
        self.x = crate::terrain::coast_x(self.y) + 60.0 + 120.0 * v;
        self.k += 1;
    }
    /// Advance until period k.
    pub fn seek(&mut self, k: u64) {
        while self.k < k {
            self.advance();
        }
    }
}
