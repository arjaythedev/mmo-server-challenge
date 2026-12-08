//! Snowballs: when a USE's throw lands, where, and its bits in the `flags` byte.

use crate::grid::{Grid, GRID};
use crate::players::Players;
use crate::vis::span;
use std::f32::consts::{FRAC_PI_4, TAU};
use tide::core::core;

/// Splat radius in paint cells, by USE outcome index.
pub const SPLAT_R: [u32; 6] = [1, 2, 3, 5, 8, 16];
pub const AIM_CLAMP: f32 = 120.0;
pub const AUTO_RANGE: f32 = 60.0;
/// An AIM steers a throw whose USE comes at most this many ticks after it.
pub const AIM_FRESH: u32 = 20;
/// The throw bits show on the landing tick and the 3 after it.
pub const THROW_HOLD: u32 = 4;

/// The smallest t >= use_tick with t % 4 == id % 4: the thrower's next record tick for far viewers.
pub fn land_tick(use_tick: u32, id: u32) -> u32 {
    use_tick + id.wrapping_sub(use_tick) % 4
}

/// Where a throw from `from` lands (clamped inside the world) and its direction octant: along a fresh
/// `aim` cut to 120 units, else onto the nearest enemy, else 60 units at `rnd` turns (rnd in [0, 1)).
pub fn landing(from: (f32, f32), aim: Option<(i16, i16)>, nearest_enemy: Option<(f32, f32)>, rnd: f32) -> ((f32, f32), u8) {
    let (dx, dy) = match (aim, nearest_enemy) {
        (Some((ax, ay)), _) => {
            let (ax, ay) = (ax as f32, ay as f32);
            // a zero aim gives 120 / 0 = inf, so k = 1 and the snowball drops at the thrower's feet
            let k = (AIM_CLAMP / ax.hypot(ay)).min(1.0);
            (ax * k, ay * k)
        }
        (None, Some(e)) => (e.0 - from.0, e.1 - from.1),
        (None, None) => {
            let (s, c) = (rnd * TAU).sin_cos();
            (c * AUTO_RANGE, s * AUTO_RANGE)
        }
    };
    let w = core().world.size as f32;
    (((from.0 + dx).clamp(0.0, w), (from.1 + dy).clamp(0.0, w)), octant(dx, dy))
}

/// The direction's nearest multiple of 45 degrees: 0 is +x, 2 is +y, 4 is -x, 6 is -y; (0, 0) gives 0.
fn octant(dx: f32, dy: f32) -> u8 {
    ((dy.atan2(dx) / FRAC_PI_4).round() as i32).rem_euclid(8) as u8
}

/// Bits 0-1 team, 2-4 tier (USE outcome + 1; 0 = no throw), 5-7 octant.
pub fn throw_flags(team: u8, tier: u8, octant: u8) -> u8 {
    (team & 3) | (tier & 7) << 2 | (octant & 7) << 5
}

/// The slot of the nearest live player of another team within 60 units of `thrower`, from this tick's
/// sorted grid; ties (coincident players included) go to the lowest id.
pub fn nearest_enemy(g: &Grid, p: &Players, thrower: usize) -> Option<usize> {
    let (x, y, team) = (p.x[thrower], p.y[thrower], p.team[thrower]);
    let mut best: Option<(f32, u32, usize)> = None;
    for_each_near(g, x, y, AUTO_RANGE, |s| {
        // the grid holds this tick's positions, so p.x and p.y are the values the scan measured
        let (dx, dy) = (p.x[s] - x, p.y[s] - y);
        let d2 = dx * dx + dy * dy;
        if p.team[s] != team && best.map_or(true, |b| (d2, p.id[s]) < (b.0, b.1)) {
            best = Some((d2, p.id[s], s));
        }
    });
    best.map(|b| b.2)
}

/// Calls `f` with the slot of every player in this tick's sorted grid within `r` of (x, y).
pub fn for_each_near(g: &Grid, x: f32, y: f32, r: f32, mut f: impl FnMut(usize)) {
    let xs = span(x, r);
    for cy in span(y, r) {
        // a row of cells, all phases, is one contiguous range
        for i in g.run(cy * GRID + xs.start(), 0).start..g.run(cy * GRID + xs.end(), 3).end {
            let (dx, dy) = (g.xy(i).0 - x, g.xy(i).1 - y);
            if dx * dx + dy * dy <= r * r {
                f(g.slot(i));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(p: &mut Players, id: u32, team: u8, at: (f32, f32)) -> usize {
        let s = p.alloc(0, id, 0).unwrap();
        p.team[s] = team;
        (p.x[s], p.y[s]) = at;
        s
    }

    fn dist(a: (f32, f32), b: (f32, f32)) -> f32 {
        (a.0 - b.0).hypot(a.1 - b.1)
    }

    #[test]
    fn land_tick_phase() {
        for use_tick in 0..64 {
            for id in (0..16).chain([u32::MAX - 3, u32::MAX]) {
                let t = land_tick(use_tick, id);
                assert!(t >= use_tick && t - use_tick <= 3 && t % 4 == id % 4, "use {use_tick} id {id} -> {t}");
            }
        }
    }

    #[test]
    fn landing_rules() {
        let from = (5000.0, 5000.0);
        // 1. a fresh aim wins over an enemy, and is cut to 120 units
        assert_eq!(landing(from, Some((30, -40)), Some((5010.0, 5000.0)), 0.3), ((5030.0, 4960.0), 7));
        let (at, oct) = landing(from, Some((300, 400)), None, 0.3);
        assert!(dist(at, (5072.0, 5096.0)) < 1e-3 && oct == 1, "{at:?} {oct}");
        assert_eq!(landing(from, Some((0, 0)), None, 0.3), (from, 0));
        // 2. no aim: onto the nearest enemy, here 40 away
        let (mut p, mut g) = (Players::new(1), Grid::new(8192));
        let me = put(&mut p, 1, 0, from);
        let foe = put(&mut p, 2, 1, (5000.0, 5040.0));
        g.sort(&p);
        let e = nearest_enemy(&g, &p, me).map(|e| (p.x[e], p.y[e]));
        assert_eq!(landing(from, None, e, 0.3), ((5000.0, 5040.0), 2));
        // 3. an enemy at 70 is out of range: 60 units at rnd turns
        p.y[foe] = 5070.0;
        g.sort(&p);
        assert_eq!(nearest_enemy(&g, &p, me), None);
        for k in 0..8 {
            let (at, oct) = landing(from, None, None, k as f32 / 8.0);
            assert!((dist(at, from) - 60.0).abs() < 1e-3 && oct == k, "k {k}: {at:?} {oct}");
        }
    }

    #[test]
    fn extreme_aim_clamps() {
        let from = (5000.0, 5000.0);
        for aim in [(i16::MIN, i16::MAX), (i16::MIN, i16::MIN), (i16::MAX, 0), (0, i16::MIN), (1, i16::MAX)] {
            let (at, _) = landing(from, Some(aim), None, 0.0);
            assert!((dist(at, from) - 120.0).abs() < 1e-2, "{aim:?} -> {at:?}");
        }
    }

    #[test]
    fn nearest_enemy_ties_pick_lowest_id() {
        let (mut p, mut g) = (Players::new(1), Grid::new(8192));
        let me = put(&mut p, 1, 0, (5000.0, 5000.0));
        put(&mut p, 5, 0, (5000.0, 5000.0)); // a teammate on top never counts
        put(&mut p, 6, 1, (4970.0, 5000.0)); // two enemies at 30; the grid visits id 6 first
        put(&mut p, 2, 2, (5030.0, 5000.0));
        g.sort(&p);
        assert_eq!(nearest_enemy(&g, &p, me).map(|s| p.id[s]), Some(2));
        // coincident enemies at distance 0 beat them; id 17 is in a lower slot of the same bucket than 13
        put(&mut p, 17, 3, (5000.0, 5000.0));
        put(&mut p, 13, 1, (5000.0, 5000.0));
        g.sort(&p);
        assert_eq!(nearest_enemy(&g, &p, me).map(|s| p.id[s]), Some(13));

        // at the world corner: exactly 60 counts, a hair more doesn't
        let (mut p, mut g) = (Players::new(1), Grid::new(8192));
        let me = put(&mut p, 1, 0, (10_000.0, 10_000.0));
        let foe = put(&mut p, 2, 1, (10_000.0, 9_940.0));
        g.sort(&p);
        assert_eq!(nearest_enemy(&g, &p, me), Some(foe));
        p.y[foe] = 9_939.99;
        g.sort(&p);
        assert_eq!(nearest_enemy(&g, &p, me), None);
    }

    #[test]
    fn throw_flags_layout() {
        assert_eq!(throw_flags(3, 6, 7), 0b111_110_11);
        assert_eq!(throw_flags(1, 2, 5), 0b101_010_01);
        assert_eq!(throw_flags(0, 1, 0), 0b100);
    }
}
