//! The reference visibility: beee18d's `vis.rs` frozen verbatim (minus `worker_rows` and its unit tests),
//! so later rewrites of `vis` can be checked against it. Do not change its
//! behaviour. The differential fuzz that drives it is in the tests below.

use crate::grid::{axis, Grid, GRID};
use crate::players::{Players, SLOTS_PER_WORKER};
use std::cell::RefCell;

const NEAR2: f32 = 50.0 * 50.0;
/// Players enter and leave view at 150 (CORE allows keeping them to 155).
const VIEW: f32 = 150.0;
/// The bots measure `(dx.powi(2) + dy.powi(2)).sqrt()` in f32, which rounds one ulp above 150 * 150 down
/// to 150.0, so `d2 <= VIEW2` is exactly their "within 150".
const VIEW2: f32 = (VIEW * VIEW).next_up();
/// Bits whose index is 0 mod 4; shifted by p it selects phase-p slots (slot % 4 == bit % 4).
const PHASE0: u64 = 0x1111_1111_1111_1111;

thread_local! {
    /// seen_p: members found in range this call; all zero between calls.
    static SEEN: RefCell<Vec<u64>> = const { RefCell::new(Vec::new()) };
}

/// One bitset row per viewer slot, one bit per subject slot. Rows are viewer-major, so each worker's
/// viewer rows form one contiguous chunk. A fresh slot's row must be zeroed (`clear_row`, or
/// `row.fill(0)` on a row taken from a worker chunk) before its first `view`.
pub struct Membership {
    words: usize,
    bits: Vec<u64>,
}

impl Membership {
    pub fn new(slots: usize) -> Self {
        let words = slots.div_ceil(64);
        Membership { words, bits: vec![0; words * slots] }
    }

    /// Call when the slot is (re)allocated, before its first `view`.
    pub fn clear_row(&mut self, viewer: usize) {
        self.row_mut(viewer).fill(0);
    }

    pub fn row_mut(&mut self, viewer: usize) -> &mut [u64] {
        &mut self.bits[viewer * self.words..(viewer + 1) * self.words]
    }
}

#[derive(Default)]
pub struct ViewOut {
    /// Slots that need INFO before their first record this tick.
    pub info: Vec<usize>,
    /// Grid indices of the STATE records (`Grid::recs`), near pass first.
    pub records: Vec<u32>,
    /// Ids of players leaving view.
    pub leaves: Vec<u32>,
}

/// Cells along one axis that can hold a point within `r` of `v`; the 0.01 pad keeps f32 rounding at
/// a cell edge from hiding a player the distance test would accept.
pub(crate) fn span(v: f32, r: f32) -> std::ops::RangeInclusive<usize> {
    axis(v - r - 0.01)..=axis(v + r + 0.01)
}

/// Spec 6.4 for one viewer at `tick`. `row` is this viewer's own membership row, the only state written.
pub fn view(tick: u32, viewer: usize, p: &Players, g: &Grid, row: &mut [u64], out: &mut ViewOut) {
    out.info.clear();
    out.records.clear();
    out.leaves.clear();
    let ph = (tick % 4) as usize;
    let (vx, vy) = (p.x[viewer], p.y[viewer]);
    SEEN.with_borrow_mut(|seen| {
        if seen.len() < row.len() {
            seen.resize(row.len(), 0);
        }
        // near pass: every phase within 50; a row of cells is one contiguous range
        for cy in span(vy, 50.0) {
            let xs = span(vx, 50.0);
            for i in g.run(cy * GRID + xs.start(), 0).start..g.run(cy * GRID + xs.end(), 3).end {
                let s = g.slot(i);
                let (x, y) = g.xy(i);
                let (dx, dy) = (x - vx, y - vy);
                if s == viewer || dx * dx + dy * dy > NEAR2 {
                    continue;
                }
                let (w, b) = (s / 64, 1u64 << (s % 64));
                if row[w] & b == 0 {
                    row[w] |= b;
                    out.info.push(s);
                }
                // marks phase-p members too: the far pass skips them, and unseen means LEAVE
                seen[w] |= b;
                out.records.push(i as u32);
            }
        }
        // far pass: phase p only, (50, 150]; the viewer is at 0 and skipped
        // shortcut: scans the whole square, corners too. Clipping rows to the circle's chord saved no net
        // time (corner rejects cost under 1 ns; the per-row chord math cost sparse viewers more; perf
        // findings A4), so retry it only if crowds get much denser.
        for cy in span(vy, VIEW) {
            for cx in span(vx, VIEW) {
                for i in g.run(cy * GRID + cx, ph) {
                    let (x, y) = g.xy(i);
                    let (dx, dy) = (x - vx, y - vy);
                    let d2 = dx * dx + dy * dy;
                    if d2 <= NEAR2 || d2 > VIEW2 {
                        continue;
                    }
                    let s = g.slot(i);
                    let (w, b) = (s / 64, 1u64 << (s % 64));
                    if row[w] & b == 0 {
                        row[w] |= b;
                        out.info.push(s);
                    }
                    seen[w] |= b;
                    out.records.push(i as u32);
                }
            }
        }
        // leaves: phase-p members not seen are beyond 150 or dead. Members and seen bits are only ever
        // slots below their worker block's high-water mark, so only those words are scanned (and cleared).
        let mask = PHASE0 << ph;
        for (k, &hi) in p.hi.iter().enumerate() {
            let lo = k * (SLOTS_PER_WORKER / 64);
            for w in lo..lo + hi.div_ceil(64) {
                let mut gone = row[w] & mask & !seen[w];
                seen[w] = 0;
                if gone != 0 {
                    row[w] &= !gone;
                    while gone != 0 {
                        out.leaves.push(p.id[w * 64 + gone.trailing_zeros() as usize]);
                        gone &= gone - 1;
                    }
                }
            }
        }
    });
}


/// Differential fuzz: the implementation under test (`Under`) against this reference, per viewer per tick,
/// on a seeded crowd sim. Compared exactly, in order: the STATE records (grid indices), the INFO slots and
/// the LEAVE ids (a multiset diff of the records is printed first if they differ). The fast corpus runs in `cargo test`; for the long run set VIS_FUZZ_SEEDS (and
/// optionally VIS_FUZZ_TICKS, default 2000):
///   VIS_FUZZ_SEEDS=32 cargo test --release vis_ref -- --nocapture
#[cfg(test)]
mod tests {
    use super::*;
    use crate::players::NEVER;
    use tide::rng::SplitMix64;

    const HOT: (f32, f32) = (5000.0, 5000.0);
    const SPEED: f32 = 5.0;
    const LANE: f32 = 1200.0;
    const WORKERS: usize = 2;

    /// The implementation under test: the stateless `crate::vis::view`, its runs expanded to grid indices.
    struct Under {
        out: crate::vis::ViewOut,
        records: Vec<u32>,
    }

    impl Under {
        fn new(_slots: usize) -> Self {
            Under { out: Default::default(), records: Vec::new() }
        }

        /// Called on a slot's join tick, before its first `view`.
        fn join(&mut self, _v: usize) {}

        /// (grid indices of the STATE records, INFO slots, LEAVE ids).
        fn view(&mut self, tick: u32, v: usize, p: &Players, g: &Grid) -> (&[u32], &[usize], &[u32]) {
            crate::vis::view(tick, v, p, g, &mut self.out);
            self.records.clear();
            self.records.extend(self.out.spans.iter().flat_map(|&(a, b)| a..b));
            assert_eq!(self.records.len(), self.out.nrec);
            (&self.records, &self.out.info, &self.out.leaves)
        }
    }

    #[derive(Clone, Copy, PartialEq)]
    enum Kind {
        /// Walks to random points in the 120-radius hotspot disk.
        Crowd,
        /// Walks a 1,200-unit diagonal lane through the hotspot at `off` across; re-enters at the start.
        Lane { along: f32, off: f32 },
        /// Walks to random points within 900 of the hotspot.
        Roam,
        /// Walks near the world corner (0, 0), where `axis` clamps.
        Corner,
        /// Never moves (cell-edge viewers and their circle-edge subjects).
        Still,
        /// Sits at `anchor`'s position plus `off` (on the 50 or 150 circle), nudged a few ulps each tick.
        Edge { anchor: usize, id: u32, off: (f32, f32) },
    }

    struct Scene {
        seed: u64,
        players: usize,
        ticks: u32,
        start: u32,
    }

    #[derive(Default, Debug, Clone, Copy)]
    struct Count {
        views: u64,
        records: u64,
        infos: u64,
        leaves: u64,
        /// Reference records within 4 ulps of NEAR2 or VIEW2.
        edge: u64,
        jumps: u64,
        reused: u64,
        reused_at_8: u64,
        mass: u64,
        /// Records at distance 0 (coincident players), and ticks after a gap in the tick sequence.
        coincident: u64,
        skips: u64,
    }

    struct Sim {
        rng: SplitMix64,
        p: Players,
        kind: Vec<Kind>,
        target: Vec<(f32, f32)>,
        freed: Vec<u32>,
        used: Vec<bool>,
        next_id: u32,
        c: Count,
    }

    fn ulps(v: f32, k: i32) -> f32 {
        (0..k.abs()).fold(v, |v, _| if k > 0 { v.next_up() } else { v.next_down() })
    }

    fn near_bits(a: f32, b: f32) -> bool {
        (a.to_bits() as i64 - b.to_bits() as i64).abs() <= 4
    }

    fn on_lane(along: f32, off: f32) -> (f32, f32) {
        let r = std::f32::consts::FRAC_1_SQRT_2;
        (HOT.0 - 600.0 * r + (along - off) * r, HOT.1 - 600.0 * r + (along + off) * r)
    }

    fn clamp(x: f32, y: f32) -> (f32, f32) {
        (x.clamp(0.0, 10_000.0), y.clamp(0.0, 10_000.0))
    }

    impl Sim {
        fn new(seed: u64) -> Sim {
            let n = WORKERS * crate::players::SLOTS_PER_WORKER;
            Sim {
                rng: SplitMix64(seed),
                p: Players::new(WORKERS),
                kind: vec![Kind::Still; n],
                target: vec![(0.0, 0.0); n],
                freed: vec![NEVER; n],
                used: vec![false; n],
                next_id: 1,
                c: Count::default(),
            }
        }

        fn disk(&mut self, c: (f32, f32), r: f32) -> (f32, f32) {
            let (d, a) = (r as f64 * self.rng.f64().sqrt(), std::f64::consts::TAU * self.rng.f64());
            clamp(c.0 + (d * a.cos()) as f32, c.1 + (d * a.sin()) as f32)
        }

        fn goal(&mut self, k: Kind) -> (f32, f32) {
            match k {
                Kind::Crowd => self.disk(HOT, 120.0),
                Kind::Roam => self.disk(HOT, 900.0),
                Kind::Corner => self.disk((0.0, 0.0), 250.0),
                _ => (0.0, 0.0),
            }
        }

        /// A point on the 50 or 150 circle, as an f32 offset.
        fn circle(&mut self) -> (f32, f32) {
            let r = if self.rng.below(2) == 0 { 50.0 } else { 150.0 };
            let a = std::f64::consts::TAU * self.rng.f64();
            ((r * a.cos()) as f32, (r * a.sin()) as f32)
        }

        fn random_kind(&mut self) -> Kind {
            match self.rng.below(20) {
                0..=8 => Kind::Crowd,
                9..=11 => Kind::Lane { along: self.rng.f64() as f32 * LANE, off: self.rng.f64() as f32 * 100.0 - 50.0 },
                12..=14 => Kind::Roam,
                15 => Kind::Corner,
                _ => {
                    let alive: Vec<usize> = (0..self.p.alive.len()).filter(|&s| self.p.alive[s] && !matches!(self.kind[s], Kind::Edge { .. })).collect();
                    if alive.is_empty() {
                        return Kind::Roam;
                    }
                    let anchor = alive[self.rng.below(alive.len() as u32) as usize];
                    Kind::Edge { anchor, id: self.p.id[anchor], off: self.circle() }
                }
            }
        }

        /// A new player of kind `k` (at `at` if given), or None when its residue is full.
        fn spawn(&mut self, tick: u32, k: Kind, at: Option<(f32, f32)>) -> Option<usize> {
            let id = self.next_id;
            self.next_id += 1;
            let s = self.p.alloc(self.rng.below(WORKERS as u32) as usize, id, tick)?;
            if self.used[s] {
                self.c.reused += 1;
                self.c.reused_at_8 += (tick.wrapping_sub(self.freed[s]) == 8) as u64;
            }
            self.used[s] = true;
            self.p.team[s] = self.rng.below(4) as u8;
            self.kind[s] = k;
            let xy = match (at, k) {
                (Some(xy), _) => xy,
                (_, Kind::Lane { along, off }) => on_lane(along, off),
                // an Edge partner is placed by `follow`; 1 in 8 others stay where `alloc` put them, (0, 0)
                (_, Kind::Edge { .. }) => (0.0, 0.0),
                _ if self.rng.below(8) == 0 => (0.0, 0.0),
                _ => self.goal(k),
            };
            (self.p.x[s], self.p.y[s]) = xy;
            self.target[s] = self.goal(k);
            Some(s)
        }

        fn free(&mut self, s: usize, tick: u32) {
            self.p.free(s, tick);
            self.freed[s] = tick;
        }

        fn alive(&self) -> Vec<usize> {
            (0..self.p.alive.len()).filter(|&s| self.p.alive[s]).collect()
        }

        /// Two cell-edge viewers near the hotspot, each with subjects on its 50 and 150 circles: the axis
        /// points and random angles, each on a 3x3 grid of one-ulp nudges.
        fn statics(&mut self, tick: u32) {
            for _ in 0..2 {
                let cx = 4800.0 + 50.0 * self.rng.below(8) as f32;
                let cy = 4800.0 + 50.0 * self.rng.below(8) as f32;
                let v = (ulps(cx, self.rng.below(3) as i32 - 1), ulps(cy, self.rng.below(3) as i32 - 1));
                // the viewer and three players on its exact spot
                for _ in 0..4 {
                    self.spawn(tick, Kind::Still, Some(v));
                }
                let (vx, vy) = (v.0 as f64, v.1 as f64);
                for r in [50.0f64, 150.0] {
                    let mut on = vec![(vx - r, vy), (vx + r, vy), (vx, vy - r), (vx, vy + r)];
                    for _ in 0..4 {
                        let a = std::f64::consts::TAU * self.rng.f64();
                        on.push((vx + r * a.cos(), vy + r * a.sin()));
                    }
                    for (x, y) in on {
                        for dx in -1..=1 {
                            for dy in -1..=1 {
                                self.spawn(tick, Kind::Still, Some((ulps(x as f32, dx), ulps(y as f32, dy))));
                            }
                        }
                    }
                }
            }
        }

        /// One tick of the world before the grid build: frees, moves, jumps, joins, edge partners.
        fn step(&mut self, tick: u32, want: usize, mass_at: u32) {
            let mut alive = self.alive();
            // disconnects: a trickle every tick, and a mass disconnect once
            let churn = self.rng.below(want as u32 / 50 + 2) as usize;
            for _ in 0..churn.min(alive.len()) {
                let s = alive.swap_remove(self.rng.below(alive.len() as u32) as usize);
                self.free(s, tick);
            }
            if tick == mass_at {
                self.c.mass += 1;
                for s in std::mem::take(&mut alive) {
                    if self.rng.below(5) < 2 {
                        self.free(s, tick);
                    } else {
                        alive.push(s);
                    }
                }
            }
            for &s in &alive {
                let k = self.kind[s];
                let (x, y) = (self.p.x[s], self.p.y[s]);
                match k {
                    Kind::Crowd | Kind::Roam | Kind::Corner => {
                        let (tx, ty) = self.target[s];
                        let (dx, dy) = (tx - x, ty - y);
                        let d = (dx * dx + dy * dy).sqrt();
                        if d > SPEED {
                            (self.p.x[s], self.p.y[s]) = clamp(x + dx / d * SPEED, y + dy / d * SPEED);
                        } else {
                            (self.p.x[s], self.p.y[s]) = (tx, ty);
                            self.target[s] = self.goal(k);
                        }
                    }
                    Kind::Lane { along, off } => {
                        let along = if along + SPEED > LANE {
                            self.c.jumps += 1;
                            0.0
                        } else {
                            along + SPEED
                        };
                        self.kind[s] = Kind::Lane { along, off };
                        (self.p.x[s], self.p.y[s]) = on_lane(along, off);
                    }
                    Kind::Still | Kind::Edge { .. } => {}
                }
            }
            // teleports and respawn-like jumps, of viewers and subjects alike (everyone views)
            if !alive.is_empty() && self.rng.below(3) == 0 {
                for _ in 0..1 + self.rng.below(3) {
                    let s = alive[self.rng.below(alive.len() as u32) as usize];
                    if matches!(self.kind[s], Kind::Edge { .. }) {
                        continue;
                    }
                    let d = [6.0, 12.0, 100.0, 160.0, 2500.0][self.rng.below(5) as usize];
                    let a = std::f32::consts::TAU * self.rng.f64() as f32;
                    (self.p.x[s], self.p.y[s]) = clamp(self.p.x[s] + d * a.cos(), self.p.y[s] + d * a.sin());
                    self.c.jumps += 1;
                }
            }
            // joins: back toward `want`, plus a burst into the crowd 3 ticks after the mass disconnect
            let mut joins = churn + (alive.len() < want) as usize * self.rng.below(4) as usize;
            if tick == mass_at.wrapping_add(3) {
                joins += want / 3;
            }
            for _ in 0..joins {
                let k = if tick == mass_at.wrapping_add(3) { Kind::Crowd } else { self.random_kind() };
                self.spawn(tick, k, None);
            }
            // edge partners last, after their anchors moved; an orphan (anchor gone or reused) roams
            for s in self.alive() {
                if let Kind::Edge { anchor, id, off } = self.kind[s] {
                    if !self.p.alive[anchor] || self.p.id[anchor] != id {
                        self.kind[s] = Kind::Roam;
                        self.target[s] = self.goal(Kind::Roam);
                        continue;
                    }
                    let (kx, ky) = (self.rng.below(5) as i32 - 2, self.rng.below(5) as i32 - 2);
                    (self.p.x[s], self.p.y[s]) = clamp(ulps(self.p.x[anchor] + off.0, kx), ulps(self.p.y[anchor] + off.1, ky));
                }
            }
        }
    }

    /// The scene's world on its start tick, and its mass disconnect tick.
    fn setup(sc: &Scene) -> (Sim, u32) {
        let mut sim = Sim::new(sc.seed);
        let t0 = sc.start;
        sim.statics(t0);
        while sim.alive().len() < sc.players {
            let k = sim.random_kind();
            sim.spawn(t0, k, None);
        }
        (sim, if sc.ticks >= 40 { t0 + sc.ticks / 2 } else { NEVER })
    }

    /// `Grid::was` is the reference's membership bit just before each view, for a third of the viewers and
    /// every slot below the high-water marks, on every tick (joins, frees, jumps, reuse, a mass disconnect).
    #[test]
    fn was_matches_membership_bits() {
        let mut checked = 0u64;
        for sc in [Scene { seed: 5, players: 300, ticks: 60, start: 0 }, Scene { seed: 6, players: 500, ticks: 50, start: 7 }] {
            let (mut sim, mass_at) = setup(&sc);
            let n = sim.p.alive.len();
            let (mut g, mut rm, mut ro) = (Grid::new(n), Membership::new(n), ViewOut::default());
            for tick in sc.start..sc.start + sc.ticks {
                if tick > sc.start {
                    sim.step(tick, sc.players, mass_at);
                }
                let p = &sim.p;
                g.build(p, tick);
                for v in (0..n).filter(|&v| p.alive[v]) {
                    if p.joined[v] == tick {
                        rm.clear_row(v);
                    }
                    if v % 3 == 0 {
                        let row = rm.row_mut(v);
                        for (k, &hi) in p.hi.iter().enumerate() {
                            for s in (k * SLOTS_PER_WORKER..k * SLOTS_PER_WORKER + hi).filter(|&s| s != v) {
                                let bit = row[s / 64] >> (s % 64) & 1 == 1;
                                let was = (p.alive[s] || p.freed_at[s] != NEVER) && g.was(p, v, s, tick);
                                assert_eq!(was, bit, "seed {} tick {tick} viewer {v} subject {s}", sc.seed);
                                checked += bit as u64;
                            }
                        }
                    }
                    view(tick, v, p, &g, rm.row_mut(v), &mut ro);
                }
            }
        }
        assert!(checked > 10_000, "{checked}");
    }

    /// Subjects where a fused multiply-add and today's separate multiply and add land on opposite sides of
    /// NEAR2 or VIEW2. They stand still for 8 ticks around 24 viewers (fresh, then box and per-member paths),
    /// then each viewer steps 5 away and half the subjects leave (LEAVE from positions 4 ticks old and
    /// from the retired list). Every view must equal the reference exactly.
    #[test]
    fn fma_disagreements_take_every_path_exactly() {
        let mut p = Players::new(2);
        let n = p.alive.len();
        let (mut rng, mut id, mut split) = (SplitMix64(0xF4A), 0u32, 0);
        let mut viewers = Vec::new();
        let mut subjects = Vec::new();
        for k in 0..24 {
            let (vx, vy) = (3000.0 + 400.0 * (k % 6) as f32 + rng.f64() as f32, 3000.0 + 400.0 * (k / 6) as f32 + rng.f64() as f32);
            id += 1;
            let v = p.alloc(k % 2, id, 0).unwrap();
            (p.x[v], p.y[v]) = (vx, vy);
            viewers.push(v);
            let mut found = 0;
            while found < 40 {
                let r = if rng.below(2) == 0 { 50.0f64 } else { 150.0 };
                let a = std::f64::consts::TAU * rng.f64();
                let (x, y) = (ulps((vx as f64 + r * a.cos()) as f32, rng.below(5) as i32 - 2), ulps((vy as f64 + r * a.sin()) as f32, rng.below(5) as i32 - 2));
                let (dx, dy) = (x - vx, y - vy);
                let (plain, fused) = (dx * dx + dy * dy, dx.mul_add(dx, dy * dy));
                if [NEAR2, VIEW2].iter().any(|&e| (plain <= e) != (fused <= e)) {
                    id += 1;
                    let Some(s) = p.alloc(rng.below(2) as usize, id, 0) else { break };
                    (p.x[s], p.y[s]) = (x, y);
                    subjects.push(s);
                    found += 1;
                    split += (plain <= VIEW2 && plain > NEAR2) as usize;
                }
            }
        }
        assert!(subjects.len() > 500 && split > 100, "{} {split}", subjects.len());
        let (mut g, mut rm, mut ro, mut under) = (Grid::new(n), Membership::new(n), ViewOut::default(), Under::new(n));
        let (mut recs, mut leaves) = (0, 0);
        for t in 0..16 {
            if t == 8 {
                for &v in &viewers {
                    p.x[v] += 5.0;
                }
                for &s in subjects.iter().step_by(2) {
                    p.free(s, t);
                }
            }
            g.build(&p, t);
            for v in (0..n).filter(|&v| p.alive[v]) {
                view(t, v, &p, &g, rm.row_mut(v), &mut ro);
                let (r, i, l) = under.view(t, v, &p, &g);
                assert_eq!((r, i, l), (ro.records.as_slice(), ro.info.as_slice(), ro.leaves.as_slice()), "tick {t} viewer {v}");
                (recs, leaves) = (recs + r.len(), leaves + l.len());
            }
        }
        assert!(recs > 0 && leaves > 100, "{recs} {leaves}");
    }

    /// Runs one scene; panics on the first viewer whose output differs from the reference.
    fn run(sc: &Scene) -> Count {
        let (mut sim, mass_at) = setup(sc);
        let n = sim.p.alive.len();
        let (mut g, mut rm, mut ro, mut under) = (Grid::new(n), Membership::new(n), ViewOut::default(), Under::new(n));
        let t0 = sc.start;
        // a 6-tick gap three quarters in: the reference starts every row from nobody, as the epoch does
        let skip = if sc.ticks >= 40 { t0 + sc.ticks * 3 / 4 } else { NEVER };
        let (mut a, mut b) = (Vec::new(), Vec::new());
        for k in t0..t0 + sc.ticks {
            let tick = if k >= skip { k + 6 } else { k };
            if tick > t0 {
                sim.step(tick, sc.players, mass_at);
            }
            if k == skip {
                rm = Membership::new(n);
                sim.c.skips += 1;
            }
            let p = &sim.p;
            g.build(p, tick);
            for v in (0..n).filter(|&v| p.alive[v]) {
                if p.joined[v] == tick {
                    rm.clear_row(v);
                    under.join(v);
                }
                view(tick, v, p, &g, rm.row_mut(v), &mut ro);
                let (recs, info, leaves) = under.view(tick, v, p, &g);
                let c = &mut sim.c;
                c.views += 1;
                c.records += ro.records.len() as u64;
                c.infos += ro.info.len() as u64;
                c.leaves += ro.leaves.len() as u64;
                for &i in &ro.records {
                    let (x, y) = g.xy(i as usize);
                    let (dx, dy) = (x - p.x[v], y - p.y[v]);
                    let d2 = dx * dx + dy * dy;
                    c.edge += (near_bits(d2, NEAR2) || near_bits(d2, VIEW2)) as u64;
                    c.coincident += (d2 == 0.0) as u64;
                }
                let at = || format!("seed {} tick {tick} viewer slot {v} id {} at ({}, {})", sc.seed, p.id[v], p.x[v], p.y[v]);
                if recs != ro.records.as_slice() {
                    let key = |i: &u32| g.recs()[*i as usize];
                    a.clear();
                    a.extend(ro.records.iter().map(key));
                    b.clear();
                    b.extend(recs.iter().map(key));
                    a.sort_unstable();
                    b.sort_unstable();
                    if a != b {
                        let only = |x: &[[u8; 13]], y: &[[u8; 13]]| -> Vec<u32> {
                            x.iter().filter(|r| y.binary_search(r).is_err()).take(8).map(|r| u32::from_le_bytes(r[..4].try_into().unwrap())).collect()
                        };
                        panic!("{}: STATE records differ: ref {} under {}; ids only in ref {:?}, only in under {:?}", at(), a.len(), b.len(), only(&a, &b), only(&b, &a));
                    }
                    panic!("{}: STATE records in another order", at());
                }
                assert_eq!(info, ro.info.as_slice(), "{}: INFO differs (under, ref)", at());
                assert_eq!(leaves, ro.leaves.as_slice(), "{}: LEAVE differs (under, ref)", at());
            }
        }
        sim.c
    }

    fn add(a: &mut Count, b: Count) {
        a.views += b.views;
        a.records += b.records;
        a.infos += b.infos;
        a.leaves += b.leaves;
        a.edge += b.edge;
        a.jumps += b.jumps;
        a.reused += b.reused;
        a.reused_at_8 += b.reused_at_8;
        a.mass += b.mass;
        a.coincident += b.coincident;
        a.skips += b.skips;
    }

    /// The deterministic corpus: churny sparse scenes from ticks 0 and 7 (phase offsets), a dense hotspot
    /// crowd of thousands, and a late start tick. Every feature must actually have happened.
    #[test]
    fn differential_seed_corpus() {
        let corpus = [
            Scene { seed: 1, players: 400, ticks: 240, start: 0 },
            Scene { seed: 2, players: 600, ticks: 160, start: 7 },
            Scene { seed: 3, players: 2500, ticks: 20, start: 1_000_001 },
            Scene { seed: 4, players: 800, ticks: 60, start: 3 },
        ];
        let mut all = Count::default();
        for sc in &corpus {
            add(&mut all, run(sc));
        }
        eprintln!("vis differential corpus: {all:?}");
        let c = all;
        assert!(c.views > 0 && c.records > 0 && c.infos > 0 && c.leaves > 0, "{c:?}");
        assert!(c.edge > 0 && c.jumps > 0 && c.reused > 0 && c.reused_at_8 > 0 && c.mass > 0, "{c:?}");
        assert!(c.coincident > 0 && c.skips > 0, "{c:?}");
    }

    /// The long mode: VIS_FUZZ_SEEDS scenes of random size and start, VIS_FUZZ_TICKS ticks each.
    #[test]
    fn differential_long() {
        let Some(seeds) = std::env::var("VIS_FUZZ_SEEDS").ok().and_then(|v| v.parse::<u64>().ok()) else { return };
        let ticks = std::env::var("VIS_FUZZ_TICKS").ok().and_then(|v| v.parse().ok()).unwrap_or(2000);
        let mut rng = SplitMix64(0x5EED_0F_F022);
        let mut all = Count::default();
        for k in 0..seeds {
            let sc = Scene {
                seed: 1000 + k,
                players: 200 + rng.below(3000) as usize,
                ticks,
                start: [0, 7, rng.below(1 << 30)][rng.below(3) as usize],
            };
            let c = run(&sc);
            eprintln!("seed {} players {} start {}: {c:?}", sc.seed, sc.players, sc.start);
            add(&mut all, c);
        }
        eprintln!("vis differential long: {seeds} seeds x {ticks} ticks: {all:?}");
    }
}
