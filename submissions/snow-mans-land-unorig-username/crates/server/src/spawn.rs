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

/// The candidate whose 300 x 300 neighbourhood holds the fewest players (first wins ties).
fn pick(cands: &[(f32, f32)], occ: &Occupancy) -> Option<(f32, f32)> {
    let mut best: Option<((f32, f32), u32)> = None;
    for &c in cands {
        let n = occ.around(c.0, c.1);
        if best.map_or(true, |(_, bn)| n < bn) {
            best = Some((c, n));
        }
    }
    best.map(|b| b.0)
}

fn draw(rng: &mut SplitMix64, drop_centre: (f64, f64)) -> Vec<(f32, f32)> {
    let mut v = Vec::with_capacity(8);
    for _ in 0..MAX_DRAWS {
        if v.len() == 8 {
            break;
        }
        let x = 100.0 + 9800.0 * rng.f64();
        let y = 100.0 + 9800.0 * rng.f64();
        if (x - drop_centre.0).hypot(y - drop_centre.1) >= 600.0 {
            v.push((x as f32, y as f32));
        }
    }
    v
}

pub fn spawn(rng: &mut SplitMix64, drop_centre: (f64, f64), occ: &Occupancy) -> (f32, f32) {
    if let Some(p) = pick(&draw(rng, drop_centre), occ) {
        return p;
    }
    // shortcut: practically unreachable; take the corner farthest from the drop
    let far = |v: f64| if v < 5000.0 { 9900.0 } else { 100.0 };
    (far(drop_centre.0) as f32, far(drop_centre.1) as f32)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(o: &mut Occupancy, x: f32, y: f32, k: u16) {
        o.n[Occupancy::cell(y) * CELLS + Occupancy::cell(x)] += k;
    }

    #[test]
    fn around_window_is_3x3_and_clamped() {
        let mut o = Occupancy::new();
        put(&mut o, 550.0, 550.0, 1); // centre cell (5,5)
        put(&mut o, 450.0, 650.0, 10); // ring: dx=-1, dy=+1
        put(&mut o, 750.0, 550.0, 100); // distance 2: outside 3x3, inside 5x5
        assert_eq!(o.around(550.0, 550.0), 11);
        put(&mut o, 5.0, 5.0, 1); // corner (0,0)
        put(&mut o, 150.0, 50.0, 10); // (1,0)
        put(&mut o, 250.0, 50.0, 100); // (2,0): outside
        assert_eq!(o.around(5.0, 5.0), 11);
        put(&mut o, 9950.0, 5000.0, 1); // right edge (99,50)
        put(&mut o, 9850.0, 5100.0, 10); // (98,51)
        put(&mut o, 9750.0, 5000.0, 100); // (97,50): outside
        assert_eq!(o.around(9950.0, 5000.0), 11);
        assert_eq!(o.around(10000.0, 10000.0), 0);
    }

    #[test]
    fn pick_takes_fewest_first_on_ties() {
        let mut o = Occupancy::new();
        let c = [(1000.0, 1000.0), (3000.0, 3000.0), (5000.0, 5000.0), (7000.0, 7000.0)];
        for (i, k) in [5u16, 2, 2, 9].iter().enumerate() {
            put(&mut o, c[i].0, c[i].1, *k);
        }
        assert_eq!(pick(&c, &o), Some(c[1]));
        assert_eq!(pick(&[], &o), None);
    }

    #[test]
    fn spawn_picks_known_winner() {
        let drop = (5000.0, 5000.0);
        let cands = draw(&mut SplitMix64(99), drop);
        assert_eq!(cands.len(), 8);
        let mut o = Occupancy::new();
        // distinct non-zero counts, minimum (1) at index 5
        for (i, &(x, y)) in cands.iter().enumerate() {
            put(&mut o, x, y, if i == 5 { 1 } else { 3 + i as u16 });
        }
        for (i, c) in cands.iter().enumerate() {
            // guard against candidates sharing a neighbourhood
            assert_eq!(o.around(c.0, c.1) == 1, i == 5, "candidates overlap, pick another seed");
        }
        assert_eq!(spawn(&mut SplitMix64(99), drop, &o), cands[5]);
    }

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
