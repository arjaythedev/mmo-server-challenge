//! Spawn: "don't spawn into the brawl". Best of 8 candidates away from the supply drop,
//! preferring the quietest neighbourhood.

use crate::players::Players;
use tide::rng::SplitMix64;

const CELLS: usize = 100;
const CELL: f32 = 100.0;

pub struct Occupancy {
    n: Vec<u16>,
}

impl Occupancy {
    pub fn new() -> Self {
        Occupancy { n: vec![0; CELLS * CELLS] }
    }

    fn cell(v: f32) -> usize {
        ((v / CELL) as usize).min(CELLS - 1)
    }

    pub fn rebuild(&mut self, p: &Players) {
        self.n.fill(0);
        for s in (0..p.alive.len()).filter(|&s| p.alive[s]) {
            let i = Self::cell(p.y[s]) * CELLS + Self::cell(p.x[s]);
            self.n[i] = self.n[i].saturating_add(1);
        }
    }

    /// Players in the 3 x 3 coarse cells (300 x 300 units) around (x, y), clamped at the edges.
    pub fn around(&self, x: f32, y: f32) -> u32 {
        let (cx, cy) = (Self::cell(x), Self::cell(y));
        let mut t = 0u32;
        for r in cy.saturating_sub(1)..=(cy + 1).min(CELLS - 1) {
            for c in cx.saturating_sub(1)..=(cx + 1).min(CELLS - 1) {
                t += self.n[r * CELLS + c] as u32;
            }
        }
        t
    }
}

const MAX_DRAWS: u32 = 1000;

pub fn spawn(rng: &mut SplitMix64, drop_centre: (f64, f64), occ: &Occupancy) -> (f32, f32) {
    let (mut best, mut best_n, mut valid) = ((0.0f32, 0.0f32), u32::MAX, 0);
    for _ in 0..MAX_DRAWS {
        if valid == 8 {
            break;
        }
        let x = 100.0 + 9800.0 * rng.f64();
        let y = 100.0 + 9800.0 * rng.f64();
        if (x - drop_centre.0).hypot(y - drop_centre.1) < 600.0 {
            continue;
        }
        valid += 1;
        let n = occ.around(x as f32, y as f32);
        if n < best_n {
            best_n = n;
            best = (x as f32, y as f32);
        }
    }
    if valid > 0 {
        return best;
    }
    // shortcut: practically unreachable; take the corner farthest from the drop
    let far = |v: f64| if v < 5000.0 { 9900.0 } else { 100.0 };
    (far(drop_centre.0) as f32, far(drop_centre.1) as f32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spawn_rules() {
        let mut rng = SplitMix64(1);
        let occ = Occupancy::new();
        let drop = (5000.0, 5000.0);
        for _ in 0..10_000 {
            let (x, y) = spawn(&mut rng, drop, &occ);
            assert!((100.0..=9900.0).contains(&x) && (100.0..=9900.0).contains(&y));
            assert!((x as f64 - drop.0).hypot(y as f64 - drop.1) >= 600.0 - 1e-3);
        }
        // drop in a corner of the allowed area still never yields an invalid point
        let (x, y) = spawn(&mut rng, (100.0, 100.0), &occ);
        assert!((x as f64 - 100.0).hypot(y as f64 - 100.0) >= 600.0 - 1e-3);

        // crowd the left half: the quiet right half wins nearly always
        let mut p = Players::new(1);
        for s in 0..5000 {
            p.alive[s] = true;
            p.x[s] = (s % 50) as f32 * 100.0 + 50.0;
            p.y[s] = (s / 50 % 100) as f32 * 100.0 + 50.0;
        }
        let mut occ = Occupancy::new();
        occ.rebuild(&p);
        assert!(occ.around(50.0, 50.0) > 0 && occ.around(9950.0, 9950.0) == 0);
        let quiet = (0..200).filter(|_| spawn(&mut rng, (0.0, 0.0), &occ).0 >= 5000.0).count();
        assert!(quiet >= 190, "{quiet}");
    }
}
