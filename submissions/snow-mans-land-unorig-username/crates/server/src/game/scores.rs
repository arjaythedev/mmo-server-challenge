//! Team scores (spec 14.4): plain territory, the painted cells, kept incrementally from the paint changes;
//! the ring leader a drop jump loads onto a sleigh. Also the ranking by points.

use crate::game::{Paint, PAINT, PAINT_CELL, TEAMS};
use tide::core::core;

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

    pub fn centre(&self) -> (f64, f64) {
        (self.x, self.y)
    }

    /// Whether the point is within the zone radius of its centre.
    pub fn holds(&self, x: f32, y: f32) -> bool {
        (x as f64 - self.x).powi(2) + (y as f64 - self.y).powi(2) <= self.r * self.r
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
    pub fn on_paint_change(&mut self, old: u8, new: u8) {
        if old > 0 {
            self.team[old as usize - 1] -= 1;
        }
        if new > 0 {
            self.team[new as usize - 1] += 1;
        }
    }

    pub fn reset(&mut self) {
        self.team = [0; TEAMS];
    }
}

/// The team with the most painted cells in `zone` (a tie, all snow included, gives None), with the held counts.
pub fn ring_leader(paint: &Paint, zone: &Zone) -> (Option<u8>, [u32; TEAMS]) {
    let mut held = [0; TEAMS];
    for c in zone.cells() {
        if let Some(t) = (paint.get(c) as usize).checked_sub(1) {
            held[t] += 1;
        }
    }
    (leader(&held), held)
}

/// The single highest value's index; None on a tie for the top.
pub fn leader(v: &[u32; TEAMS]) -> Option<u8> {
    let top = *v.iter().max()?;
    let mut at = v.iter().enumerate().filter(|e| *e.1 == top);
    let first = at.next()?.0;
    at.next().is_none().then_some(first as u8)
}

/// Competition ranking of the live slots by `points` (Fresh Tracks / 10 plus merit), highest first (1, 2, 2, 4), capped at u16::MAX;
/// 0 for a dead slot. Written into `out`; `live` is scratch. Both are cleared first and keep their capacity.
pub fn ranks(points: &[u32], alive: &[bool], live: &mut Vec<u32>, out: &mut Vec<u16>) {
    live.clear();
    live.extend(points.iter().zip(alive).filter(|p| *p.1).map(|p| *p.0));
    live.sort_unstable_by(|a, b| b.cmp(a));
    let rank = |f: u32| (1 + live.partition_point(|&g| g > f)).min(u16::MAX as usize) as u16;
    out.clear();
    out.extend(points.iter().zip(alive).map(|(&f, &a)| if a { rank(f) } else { 0 }));
}

#[cfg(test)]
mod tests {
    use super::*;
    use tide::rng::SplitMix64;

    fn centre(c: usize) -> (f64, f64) {
        let h = PAINT_CELL as f64 / 2.0;
        ((c % PAINT) as f64 * PAINT_CELL as f64 + h, (c / PAINT) as f64 * PAINT_CELL as f64 + h)
    }

    /// Recount plain painted cells from scratch.
    fn brute(p: &Paint) -> [u32; TEAMS] {
        let mut t = [0; TEAMS];
        for c in 0..PAINT * PAINT {
            if let Some(i) = (p.get(c) as usize).checked_sub(1) {
                t[i] += 1;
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
    fn ring_leader_counts_cells_ties_none() {
        let (z, mut p, s) = (Zone::new(5000.0, 5000.0), Paint::new(), Scores::new());
        let at = |dx: f32| crate::game::paint_cell(5000.0 + dx, 5000.0);
        assert_eq!(ring_leader(&p, &z), (None, [0; 4]), "all snow is a tie");
        // team 1 holds 3 cells, team 2 holds 2 in the zone; team 3 holds 9 outside it
        for (i, team) in [1, 1, 1, 2, 2].into_iter().enumerate() {
            p.set(at(i as f32 * 25.0), team, |_, _| {});
        }
        for i in 0..9 {
            p.set(crate::game::paint_cell(1000.0 + i as f32 * 25.0, 1000.0), 3, |_, _| {});
        }
        assert_eq!(ring_leader(&p, &z), (Some(1), [0, 3, 2, 0]), "the held counts come back with the leader");
        // a third team-2 cell ties it with team 1
        p.set(at(-25.0), 2, |_, _| {});
        assert_eq!(ring_leader(&p, &z), (None, [0, 3, 3, 0]));
        assert_eq!(s.team, [0; 4], "scores are untouched");
        assert_eq!(leader(&[3, 7, 7, 1]), None);
        assert_eq!(leader(&[3, 7, 8, 1]), Some(2));
        assert_eq!(leader(&[0; 4]), None);
        assert!(z.holds(5200.0, 5000.0) && !z.holds(5201.0, 5000.0));
    }

    #[test]
    fn scores_match_bruteforce() {
        let mut rng = SplitMix64(11);
        let (mut p, mut s) = (Paint::new(), Scores::new());
        for i in 1..=10_000 {
            let (x, y) = (4250.0 + rng.f64() as f32 * 1500.0, 4250.0 + rng.f64() as f32 * 1500.0);
            let team = rng.below(4) as u8;
            p.set(crate::game::paint_cell(x, y), team, |_, old| s.on_paint_change(old, team + 1));
            if i % 500 == 0 {
                assert_eq!(s.team, brute(&p), "after {i} changes");
            }
        }
        assert!(s.team.iter().sum::<u32>() > 0);
    }

    #[test]
    fn ranks_competition() {
        // through fresh buffers holding stale values, which must not leak into the result
        let ranks = |points: &[u32], alive: &[bool]| {
            let mut out = vec![7; 2];
            ranks(points, alive, &mut vec![9; 3], &mut out);
            out
        };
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
