//! Team scores (spec 5.2): weighted territory, where a painted cell inside the drop zone counts 5, plus
//! Supply Drop claim bonuses; kept incrementally from the paint changes. Also the Fresh Tracks ranking.

use crate::game::{Paint, PAINT, PAINT_CELL, TEAMS};
use tide::core::core;

pub const CLAIM_BONUS: u32 = 2000;
pub const ZONE_WEIGHT: u32 = 5;

/// The drop zone: the paint cells whose centre is within the hotspot radius (200) of the hotspot.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Zone {
    x: f64,
    y: f64,
    r: f64,
}

impl Zone {
    pub fn new(cx: f64, cy: f64) -> Self {
        Zone { x: cx, y: cy, r: core().hotspot.radius }
    }

    pub fn contains(&self, cell: usize) -> bool {
        let (cs, h) = (PAINT_CELL as f64, PAINT_CELL as f64 / 2.0);
        let (dx, dy) = ((cell % PAINT) as f64 * cs + h - self.x, (cell / PAINT) as f64 * cs + h - self.y);
        dx * dx + dy * dy <= self.r * self.r
    }

    /// Every cell of the zone, from its clamped bounding box.
    fn cells(&self) -> impl Iterator<Item = usize> + '_ {
        let span = |v: f64| ((v - self.r) / PAINT_CELL as f64).max(0.0) as usize..=(((v + self.r) / PAINT_CELL as f64) as usize).min(PAINT - 1);
        let xs = span(self.x);
        span(self.y).flat_map(move |cy| xs.clone().map(move |cx| cy * PAINT + cx)).filter(|&c| self.contains(c))
    }
}

pub struct Scores {
    pub team: [u32; TEAMS],
}

impl Scores {
    pub fn new() -> Self {
        Scores { team: [0; TEAMS] }
    }

    /// `old` and `new` are stored values (0 snow, 1..=4 team + 1).
    pub fn on_paint_change(&mut self, cell: usize, old: u8, new: u8, zone: &Zone) {
        let w = if zone.contains(cell) { ZONE_WEIGHT } else { 1 };
        if old > 0 {
            self.team[old as usize - 1] -= w;
        }
        if new > 0 {
            self.team[new as usize - 1] += w;
        }
    }

    pub fn on_zone_move(&mut self, paint: &Paint, old: &Zone, new: &Zone) {
        for c in old.cells() {
            if let Some(t) = (paint.get(c) as usize).checked_sub(1) {
                self.team[t] -= ZONE_WEIGHT - 1;
            }
        }
        for c in new.cells() {
            if let Some(t) = (paint.get(c) as usize).checked_sub(1) {
                self.team[t] += ZONE_WEIGHT - 1;
            }
        }
    }

    /// The team with the most painted cells in `zone` gets CLAIM_BONUS; a tie (all snow included) gives None.
    pub fn claim(&mut self, paint: &Paint, zone: &Zone) -> Option<u8> {
        let mut held = [0; TEAMS];
        for c in zone.cells() {
            if let Some(t) = (paint.get(c) as usize).checked_sub(1) {
                held[t] += 1;
            }
        }
        let t = leader(&held)?;
        self.team[t as usize] += CLAIM_BONUS;
        Some(t)
    }

    pub fn reset(&mut self) {
        self.team = [0; TEAMS];
    }
}

/// The single highest value's index; None on a tie for the top.
pub fn leader(v: &[u32; TEAMS]) -> Option<u8> {
    let top = *v.iter().max()?;
    let mut at = v.iter().enumerate().filter(|e| *e.1 == top);
    let first = at.next()?.0;
    at.next().is_none().then_some(first as u8)
}

/// Competition ranking of the live slots by `fresh`, highest first (1, 2, 2, 4), capped at u16::MAX;
/// 0 for a dead slot.
pub fn ranks(fresh: &[u32], alive: &[bool]) -> Vec<u16> {
    let mut live: Vec<u32> = fresh.iter().zip(alive).filter(|p| *p.1).map(|p| *p.0).collect();
    live.sort_unstable_by(|a, b| b.cmp(a));
    let rank = |f: u32| (1 + live.partition_point(|&g| g > f)).min(u16::MAX as usize) as u16;
    fresh.iter().zip(alive).map(|(&f, &a)| if a { rank(f) } else { 0 }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tide::rng::SplitMix64;

    fn centre(c: usize) -> (f64, f64) {
        let h = PAINT_CELL as f64 / 2.0;
        ((c % PAINT) as f64 * PAINT_CELL as f64 + h, (c / PAINT) as f64 * PAINT_CELL as f64 + h)
    }

    /// Recount from scratch, with the zone test written out here rather than taken from `Zone`.
    fn brute(p: &Paint, zone: (f64, f64), bonus: &[u32; TEAMS]) -> [u32; TEAMS] {
        let mut t = *bonus;
        for c in 0..PAINT * PAINT {
            let v = p.get(c) as usize;
            if v > 0 {
                let (x, y) = centre(c);
                let inside = (x - zone.0).powi(2) + (y - zone.1).powi(2) <= 200.0 * 200.0;
                t[v - 1] += if inside { ZONE_WEIGHT } else { 1 };
            }
        }
        t
    }

    #[test]
    fn zone_is_cells_within_200() {
        let z = Zone::new(5000.0, 5000.0);
        let inside: Vec<usize> = (0..PAINT * PAINT).filter(|&c| z.contains(c)).collect();
        let want: Vec<usize> = (0..PAINT * PAINT).filter(|&c| (centre(c).0 - 5000.0).hypot(centre(c).1 - 5000.0) <= 200.0).collect();
        assert_eq!(inside, want);
        assert!(inside.len() > 190 && inside.len() < 220, "about pi x 8^2 cells: {}", inside.len());
    }

    #[test]
    fn claim_bonus_leader_only_and_ties_none() {
        let (z, mut p, mut s) = (Zone::new(5000.0, 5000.0), Paint::new(), Scores::new());
        let at = |dx: f32| crate::game::paint_cell(5000.0 + dx, 5000.0);
        assert_eq!(s.claim(&p, &z), None, "all snow is a tie");
        assert_eq!(s.team, [0; 4]);
        // team 1 holds 3 cells, team 2 holds 2 in the zone; team 3 holds 9 outside it
        for (i, team) in [1, 1, 1, 2, 2].into_iter().enumerate() {
            p.set(at(i as f32 * 25.0), team, |_, _| {});
        }
        for i in 0..9 {
            p.set(crate::game::paint_cell(1000.0 + i as f32 * 25.0, 1000.0), 3, |_, _| {});
        }
        assert_eq!(s.claim(&p, &z), Some(1));
        assert_eq!(s.team, [0, CLAIM_BONUS, 0, 0], "only the leader gets the bonus");
        // a third team-2 cell ties it with team 1: nobody gets the bonus
        p.set(at(-25.0), 2, |_, _| {});
        assert_eq!(s.claim(&p, &z), None);
        assert_eq!(s.team, [0, CLAIM_BONUS, 0, 0]);
        assert_eq!(leader(&[3, 7, 7, 1]), None);
        assert_eq!(leader(&[3, 7, 8, 1]), Some(2));
        assert_eq!(leader(&[0; 4]), None);
        s.reset();
        assert_eq!(s.team, [0; 4]);
    }

    #[test]
    fn scores_match_bruteforce() {
        let mut rng = SplitMix64(11);
        let (mut p, mut s) = (Paint::new(), Scores::new());
        // zones and paint in the same 1,500-unit square, so the zone weight is exercised hard
        let spot = |rng: &mut SplitMix64| (4500.0 + rng.f64() * 1000.0, 4500.0 + rng.f64() * 1000.0);
        let mut at = spot(&mut rng);
        let mut zone = Zone::new(at.0, at.1);
        let mut bonus = [0; TEAMS];
        for i in 1..=10_000 {
            let (x, y) = (4250.0 + rng.f64() as f32 * 1500.0, 4250.0 + rng.f64() as f32 * 1500.0);
            let team = rng.below(4) as u8;
            p.set(crate::game::paint_cell(x, y), team, |c, old| s.on_paint_change(c, old, team + 1, &zone));
            if i % 2000 == 0 {
                let next = spot(&mut rng);
                let nz = Zone::new(next.0, next.1);
                s.on_zone_move(&p, &zone, &nz);
                (at, zone) = (next, nz);
                if let Some(t) = s.claim(&p, &zone) {
                    bonus[t as usize] += CLAIM_BONUS;
                }
            }
            if i % 500 == 0 {
                assert_eq!(s.team, brute(&p, at, &bonus), "after {i} changes");
            }
        }
        assert!(bonus.iter().sum::<u32>() > 0, "some claim was won");
    }

    #[test]
    fn ranks_competition() {
        let fresh = [5, 3, 3, 1, 9, 0, 3];
        let alive = [true, true, true, true, false, true, true];
        assert_eq!(ranks(&fresh, &alive), [1, 2, 2, 5, 0, 6, 2]);
        assert_eq!(ranks(&[0; 3], &[true; 3]), [1, 1, 1]);
        // more than u16::MAX players above the last one: capped
        let n = 70_000;
        let mut fresh = vec![1; n];
        fresh[n - 1] = 0;
        let r = ranks(&fresh, &vec![true; n]);
        assert_eq!((r[0], r[n - 1]), (1, u16::MAX));
    }
}
