//! Terrain-aware steering for the `converge` scenario (E4.1).
//!
//! `direct` (the default) keeps the pre-E4.1 kinematics: Swarmers walk
//! straight at the hotspot centre. `flow` instead builds one
//! `tide::map::Field` BFS flow per hotspot jump, seeded at the hotspot
//! circle on the map as a new player sees it (`restricted()`), and each
//! Swarmer steps downhill over legal (cell, layer) states: switch layer
//! when that shortens the path, otherwise move to the lowest-distance
//! 4-neighbour. A bot with no field path (unreachable state, blocked map
//! pocket, local minimum) falls back to the direct direction so it can
//! never stall.
//!
//! The field is coarse (25 u cells) but movement stays the production
//! rule: `World::simulate` applies `step_terrain` at 5 u/tick on the bot's
//! layer, so walls and layer restrictions are respected exactly. One
//! simplification is shared with `apply_jump`: a layer switch is applied
//! immediately at think time instead of taking effect on the next tick.

use tide::core::unit_dir;
use tide::map::{Field, TerrainMap, FAR};

/// How many cells ahead a straight leg may be planned (bot `nav.rs` uses
/// 64; 8 x 25 u is enough to keep open-ground paths near-straight without
/// long corner-cutting checks).
const LOOKAHEAD: usize = 8;

/// A cached BFS flow toward one hotspot period.
pub struct Flow {
    /// The map as a new player sees it (locked layers removed).
    map: TerrainMap,
    field: Field,
}

impl Flow {
    /// Build the flow toward every legal state whose cell centre is
    /// within `radius` of (x, y).
    pub fn toward(map: &TerrainMap, x: f32, y: f32, radius: f32) -> Flow {
        let map = map.restricted();
        let field = Field::build(&map, Field::circle_seeds(&map, x, y, radius));
        Flow { map, field }
    }

    /// Next direction for a Swarmer at (x, y) on `layer`, plus an optional
    /// layer switch. Deterministic: ties prefer a layer switch, then
    /// `TerrainMap::neighbours` order (east, west, south, north).
    pub fn step(&self, x: f32, y: f32, layer: u8, target: (f32, f32)) -> ((f32, f32), Option<u8>) {
        let m = &self.map;
        let c = TerrainMap::cell_of(x, y);
        let d = self.field.get(c, layer);
        if d != FAR {
            // A layer switch inside this cell, if strictly shorter.
            let mut best = (d, layer);
            for l2 in 0..m.layers {
                if l2 != layer && m.allowed(c, l2) {
                    let d2 = self.field.get(c, l2);
                    if d2 < best.0 {
                        best = (d2, l2);
                    }
                }
            }
            if best.1 != layer {
                return ((0.0, 0.0), Some(best.1));
            }
            // Lowest-distance legal 4-neighbour (ties head toward the
            // target), then walk downhill while a straight leg stays clear.
            let mut cur = c;
            let mut best: Option<usize> = None;
            let mut first: Option<usize> = None;
            for _ in 0..LOOKAHEAD {
                if self.field.get(cur, layer) == 0 {
                    break;
                }
                let Some(nb) = self.downhill(cur, layer, target) else { break };
                first.get_or_insert(nb);
                let (cx, cy) = m.centre(nb);
                if !m.line_clear(x, y, cx, cy, layer) {
                    break;
                }
                best = Some(nb);
                cur = nb;
            }
            if let Some(nb) = best.or(first) {
                let (cx, cy) = m.centre(nb);
                return (unit_dir(cx - x, cy - y), None);
            }
        }
        // No usable field path: walk straight at the target instead.
        (unit_dir(target.0 - x, target.1 - y), None)
    }

    /// The legal 4-neighbour with the smallest field distance (strictly
    /// below `cur`'s); ties pick the cell nearer the target.
    fn downhill(&self, cur: usize, layer: u8, target: (f32, f32)) -> Option<usize> {
        let m = &self.map;
        let dc = self.field.get(cur, layer);
        let mut pick: Option<(u16, f32, usize)> = None;
        for nb in m.neighbours(cur).into_iter().flatten() {
            if !m.allowed(nb, layer) {
                continue;
            }
            let dn = self.field.get(nb, layer);
            if dn >= dc {
                continue;
            }
            let (cx, cy) = m.centre(nb);
            let d2 = (cx - target.0).powi(2) + (cy - target.1).powi(2);
            if pick.is_none_or(|(bd, b2, _)| dn < bd || (dn == bd && d2 < b2)) {
                pick = Some((dn, d2, nb));
            }
        }
        pick.map(|(_, _, nb)| nb)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tide::core::step_terrain;

    /// Walk with the production movement rule until within `slack` of the
    /// target. Returns (ticks, max lateral deviation from the start line).
    fn walk(map: &TerrainMap, flow: &Flow, start: (f32, f32), target: (f32, f32), slack: f32) -> (usize, f32) {
        let (mut x, mut y) = start;
        let mut layer = 0u8;
        let mut dev = 0.0f32;
        for t in 0..5000 {
            if (x - target.0).powi(2) + (y - target.1).powi(2) <= slack * slack {
                return (t, dev);
            }
            let ((dx, dy), sw) = flow.step(x, y, layer, target);
            if let Some(l) = sw {
                layer = l;
                continue;
            }
            let (nx, ny) = step_terrain(map, x, y, dx, dy, layer);
            assert!((nx, ny) != (x, y), "stuck at {x},{y} (layer {layer})");
            dev = dev.max((ny - start.1).abs());
            x = nx;
            y = ny;
        }
        panic!("never arrived at {target:?}");
    }

    #[test]
    fn open_map_walks_to_spot() {
        let map = TerrainMap::open();
        let goal = (8000.0, 2000.0);
        let flow = Flow::toward(&map, goal.0, goal.1, 200.0);
        let (ticks, _) = walk(&map, &flow, (1000.0, 9000.0), goal, 230.0);
        // ~9,600 u at 5 u/tick = ~1,900 ticks; field detours stay small.
        assert!(ticks < 2100, "{ticks}");
    }

    #[test]
    fn synthetic_wall_routes_around() {
        let mut map = TerrainMap::open();
        // A tall wall between x=500 and x=750, leaving a gap at the top.
        for r in 8..32 {
            map.set(20, r, 0);
        }
        let start = (250.0, 500.0); // cell (10, 20)
        let goal = (750.0, 500.0); // cell (30, 20)
        let flow = Flow::toward(&map, goal.0, goal.1, 200.0);
        let (ticks, dev) = walk(&map, &flow, start, goal, 230.0);
        // Must have gone around the wall (rows 8..32 = y 200..800), not
        // through it, and still arrive in reasonable time.
        assert!(dev > 200.0, "did not detour around the wall: dev {dev}");
        assert!(ticks < 1000, "{ticks}");
    }

    #[test]
    fn deterministic_identical_inputs() {
        let mut map = TerrainMap::open();
        for r in 8..32 {
            map.set(20, r, 0);
        }
        let a = Flow::toward(&map, 750.0, 500.0, 200.0);
        let b = Flow::toward(&map, 750.0, 500.0, 200.0);
        assert_eq!(a.field.dist, b.field.dist);
        for (x, y, l) in [(250.0, 500.0, 0u8), (510.0, 300.0, 0), (499.0, 790.0, 0)] {
            assert_eq!(a.step(x, y, l, (750.0, 500.0)), b.step(x, y, l, (750.0, 500.0)));
        }
    }

    #[test]
    fn unreachable_falls_back_to_direct() {
        let mut map = TerrainMap::open();
        // A full-height wall splits the map; the goal is on the far side.
        for r in 0..400 {
            map.set(20, r, 0);
        }
        let start = (250.0, 500.0);
        let goal = (750.0, 500.0);
        let flow = Flow::toward(&map, goal.0, goal.1, 200.0);
        assert_eq!(flow.field.get(TerrainMap::cell_of(start.0, start.1), 0), FAR);
        let (dir, sw) = flow.step(start.0, start.1, 0, goal);
        assert_eq!(sw, None);
        assert_eq!(dir, unit_dir(goal.0 - start.0, goal.1 - start.1));
    }
}
