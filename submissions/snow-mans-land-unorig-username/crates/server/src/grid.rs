//! Spatial grid: live players counting-sorted by (50-unit cell, phase = slot % 4), rebuilt every tick,
//! with the little history the stateless view needs (`vis::view`): the last 5 positions per slot, jump
//! marks, per-bucket bounding boxes and the slots that died or jumped in the last 4 ticks.

use crate::players::{Players, NEVER, QUARANTINE_TICKS, SLOTS_PER_WORKER};
use crate::wire::record;

pub const CELL: f32 = 50.0;
pub const GRID: usize = 200;
const BUCKETS: usize = GRID * GRID * 4;
pub(crate) const NEAR2: f32 = 50.0 * 50.0;
/// Players enter and leave view at 150 (CORE allows keeping them to 155). The bots measure
/// `(dx.powi(2) + dy.powi(2)).sqrt()` in f32, which rounds one ulp above 150 * 150 down to 150.0, so
/// `d2 <= VIEW2` is exactly their "within 150".
pub(crate) const VIEW2: f32 = (150.0f32 * 150.0).next_up();
/// Position frames kept: ticks t-4 ..= t.
pub(crate) const HIST: usize = 5;
/// A step longer than 5.25 (moves are at most 5.0001) marks a jump.
const J2: f32 = 5.25 * 5.25;
// a reused slot's previous occupant is never in the history window
const _: () = assert!(QUARANTINE_TICKS >= HIST as u32);

/// Cell index along one axis: floor(v / 50) clamped to 0..=199 (the cast saturates negatives and NaN to 0).
pub(crate) fn axis(v: f32) -> usize {
    ((v / CELL) as usize).min(GRID - 1)
}

pub fn cell_of(x: f32, y: f32) -> usize {
    axis(y) * GRID + axis(x)
}

/// The Morton (Z-order) code of (x, y)'s cell: nearby cells get nearby codes.
pub(crate) fn morton(x: f32, y: f32) -> u32 {
    let (a, b) = (axis(x), axis(y));
    (0..8).fold(0, |m, i| m | (a >> i & 1) << (2 * i) | (b >> i & 1) << (2 * i + 1)) as u32
}

/// The 12.5-unit subcell of (x, y) inside its cell, as a 4-bit Morton code: neighbours in a bucket sit
/// together, so a view's set bits come in longer runs (fewer spans to push and pack).
fn sub(x: f32, y: f32) -> usize {
    let (a, b) = ((x / (CELL / 4.0)) as usize & 3, (y / (CELL / 4.0)) as usize & 3);
    (a & 1) | (b & 1) << 1 | (a & 2) << 1 | (b & 2) << 2
}

/// The squared distance exactly as the view has always computed it: f32, `a - b` per axis, separate
/// multiplies and add (no FMA).
#[inline(always)]
pub(crate) fn d2(ax: f32, ay: f32, bx: f32, by: f32) -> f32 {
    let (dx, dy) = (ax - bx, ay - by);
    dx * dx + dy * dy
}

/// (min, max) of `d2(x, y, cx, cy)` over the points of box `[minx, maxx, miny, maxy]`. Exact bounds with
/// no epsilon: f32 subtraction, squaring and addition all round monotonically. An empty box
/// (`[inf, -inf, ..]`) gives (inf, inf).
#[inline(always)]
pub(crate) fn bounds(b: &[f32; 4], cx: f32, cy: f32) -> (f32, f32) {
    let (lx, hx, ly, hy) = (b[0] - cx, b[1] - cx, b[2] - cy, b[3] - cy);
    let near = |l: f32, h: f32| if l > 0.0 { l } else if h < 0.0 { -h } else { 0.0 };
    let (nx, ny) = (near(lx, hx), near(ly, hy));
    let (fx, fy) = (lx.abs().max(hx.abs()), ly.abs().max(hy.abs()));
    (nx * nx + ny * ny, fx * fx + fy * fy)
}

/// Per bucket: the box of its members now, the box of its non-fresh members' positions 4 ticks ago
/// (phase t % 4 buckets only), and how many members are fresh (`Grid::fresh`).
#[derive(Clone, Copy)]
pub(crate) struct Meta {
    pub cur: [f32; 4],
    pub old: [f32; 4],
    pub fresh: u32,
}

/// `meta` is phase-major, so the far pass's phase-p buckets along a row of cells sit side by side.
#[inline(always)]
pub(crate) fn mi(k: usize) -> usize {
    (k % 4) * (GRID * GRID) + k / 4
}

const EMPTY: [f32; 4] = [f32::INFINITY, f32::NEG_INFINITY, f32::INFINITY, f32::NEG_INFINITY];

fn grow(b: &mut [f32; 4], x: f32, y: f32) {
    *b = [b[0].min(x), b[1].max(x), b[2].min(y), b[3].max(y)];
}

/// Bucket b = cell * 4 + phase. Members are stored in bucket order, by 12.5-unit Morton subcell (`sub`)
/// then ascending slot within a bucket, so one row of cells (all phases) is one contiguous range.
pub struct Grid {
    pub(crate) start: Vec<u32>,
    key: Vec<u32>,
    /// Live slots by `sub`, ascending slot within one: the order the bucket fill takes them in.
    ord: Vec<u32>,
    slot: Vec<u32>,
    pub(crate) x: Vec<f32>,
    pub(crate) y: Vec<f32>,
    rec: Vec<[u8; 13]>,
    /// Position of slot s at tick u in `hist[u % HIST * n + s]`, valid for the ticks it was alive since `epoch`.
    hist: Vec<(f32, f32)>,
    /// The last tick slot s joined or jumped (a step over 5.25).
    placed: Vec<u32>,
    /// The first tick of the current run of consecutive sorts: views know nothing from before it.
    pub(crate) epoch: u32,
    last: Option<u32>,
    /// Slot -> grid index, for live slots.
    pub(crate) at: Vec<u32>,
    /// By grid index, for non-fresh members of phase t % 4: their position at t - 4.
    pub(crate) ox: Vec<f32>,
    pub(crate) oy: Vec<f32>,
    /// Bit i set for a fresh member at grid index i (`fresh_bits`).
    fresh: Vec<u64>,
    /// By bucket, at `mi(bucket)`; valid only for non-empty buckets.
    pub(crate) meta: Vec<Meta>,
    /// Phase t % 4 slots that died in the last 4 ticks and were not fresh: (y, x at t - 4, slot), by y.
    pub(crate) retired: Vec<(f32, f32, u32)>,
    /// Phase t % 4 slots that died in the last 4 ticks while fresh.
    pub(crate) retired_fresh: Vec<u32>,
    /// Phase t % 4 live slots that jumped in the last 4 ticks (`Grid::jumped`).
    pub(crate) jumped: Vec<u32>,
}

impl Grid {
    /// `cap` is the slot count (`Players::alive.len()`).
    pub fn new(cap: usize) -> Self {
        Grid {
            start: vec![0; BUCKETS + 1],
            key: vec![0; cap],
            ord: vec![0; cap],
            slot: vec![0; cap],
            x: vec![0.0; cap],
            y: vec![0.0; cap],
            rec: vec![[0; 13]; cap],
            hist: vec![(0.0, 0.0); HIST * cap],
            placed: vec![0; cap],
            epoch: 0,
            last: None,
            at: vec![0; cap],
            ox: vec![0.0; cap],
            oy: vec![0.0; cap],
            fresh: vec![0; cap / 64 + 2],
            meta: vec![Meta { cur: EMPTY, old: EMPTY, fresh: 0 }; BUCKETS],
            retired: Vec::new(),
            retired_fresh: Vec::new(),
            jumped: Vec::new(),
        }
    }

    /// `sort` then `encode`.
    pub fn build(&mut self, p: &Players, tick: u32) {
        self.sort(p, tick);
        self.encode(p, tick);
    }

    /// Counting-sorts the live players at `tick`: positions, slots and the (cell, phase) runs, and the
    /// view's history (positions, jumps, boxes, the retired and jumped lists).
    pub fn sort(&mut self, p: &Players, tick: u32) {
        let (t, n, ph) = (tick, p.alive.len(), (tick % 4) as usize);
        if self.last.is_none_or(|l| l.wrapping_add(1) != t) {
            self.epoch = t;
        }
        self.last = Some(t);
        self.start.fill(0);
        self.retired.clear();
        self.retired_fresh.clear();
        self.jumped.clear();
        let cap = self.at.len();
        let (now, prev, old) = (t as usize % HIST * cap, (t as usize + HIST - 1) % HIST * cap, (t as usize + 1) % HIST * cap);
        let mut subs = [0u32; 17];
        for s in 0..n {
            if !p.alive[s] {
                if s % 4 == ph && p.freed_at[s] != NEVER && t.wrapping_sub(p.freed_at[s]) < 4 {
                    if self.fresh(p, s, t) {
                        self.retired_fresh.push(s as u32);
                    } else {
                        let (x, y) = self.hist[old + s];
                        self.retired.push((y, x, s as u32));
                    }
                }
                continue;
            }
            // the leave scan in `vis_ref::view` only covers slots below the worker's high-water mark
            debug_assert!(s % SLOTS_PER_WORKER < p.hi[s / SLOTS_PER_WORKER], "slot {s} alive without Players::alloc");
            let (x, y) = (p.x[s], p.y[s]);
            if p.joined[s] == t {
                self.placed[s] = t;
            } else if t > self.epoch && p.joined[s] < t {
                let (hx, hy) = self.hist[prev + s];
                if d2(x, y, hx, hy) > J2 {
                    self.placed[s] = t;
                }
            }
            self.hist[now + s] = (x, y);
            let k = cell_of(x, y) * 4 + s % 4;
            let q = sub(x, y);
            subs[q + 1] += 1;
            // BUCKETS < 2^28: the subcell rides in the key's top 4 bits
            self.key[s] = (k | q << 28) as u32;
            if self.start[k] == 0 {
                self.meta[mi(k)] = Meta { cur: EMPTY, old: EMPTY, fresh: 0 };
            }
            self.start[k] += 1;
            let m = &mut self.meta[mi(k)];
            grow(&mut m.cur, x, y);
            if self.fresh(p, s, t) {
                self.meta[mi(k)].fresh += 1;
                if s % 4 == ph && self.jumped(p, s, t) {
                    self.jumped.push(s as u32);
                }
            } else if s % 4 == ph {
                let (ox, oy) = self.hist[old + s];
                grow(&mut self.meta[mi(k)].old, ox, oy);
            }
        }
        self.retired.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
        self.fresh.fill(0);
        // inclusive prefix sums: start[k] = end of bucket k, then filling backwards leaves it at the start
        for k in 1..self.start.len() {
            self.start[k] += self.start[k - 1];
        }
        // stable counting sort of the live slots by subcell, so the backward fill below lands each bucket
        // in (subcell, slot) order
        for q in 1..17 {
            subs[q] += subs[q - 1];
        }
        for s in (0..n).filter(|&s| p.alive[s]) {
            let q = (self.key[s] >> 28) as usize;
            self.ord[subs[q] as usize] = s as u32;
            subs[q] += 1;
        }
        for &s in self.ord[..subs[16] as usize].iter().rev() {
            let s = s as usize;
            let k = (self.key[s] & ((1 << 28) - 1)) as usize;
            self.start[k] -= 1;
            let i = self.start[k] as usize;
            self.slot[i] = s as u32;
            self.at[s] = i as u32;
            self.fresh[i / 64] |= (self.fresh(p, s, t) as u64) << (i % 64);
            (self.x[i], self.y[i]) = (p.x[s], p.y[s]);
            if s % 4 == ph {
                (self.ox[i], self.oy[i]) = self.hist[old + s];
            }
        }
    }

    /// Bit j set for a fresh member at grid index a + j, for j < 64.
    #[inline(always)]
    pub(crate) fn fresh_bits(&self, a: usize) -> u64 {
        let (w, o) = (a / 64, a % 64);
        if o == 0 { self.fresh[w] } else { self.fresh[w] >> o | self.fresh[w + 1] << (64 - o) }
    }

    /// Joined, jumped, or the epoch began within the last 4 ticks: `vis::view` must take `was` exactly.
    #[inline]
    pub(crate) fn fresh(&self, p: &Players, s: usize, t: u32) -> bool {
        t.saturating_sub(p.joined[s].max(self.placed[s]).max(self.epoch)) < 4
    }

    /// Jumped (not just joined) within the last 4 ticks.
    #[inline]
    pub(crate) fn jumped(&self, p: &Players, s: usize, t: u32) -> bool {
        self.placed[s] > p.joined[s] && t.saturating_sub(self.placed[s]) < 4
    }

    /// Position of slot `s` at tick `u` (in the window, while alive).
    #[inline]
    pub(crate) fn h(&self, u: i64, s: usize) -> (f32, f32) {
        self.hist[(u as usize % HIST) * self.at.len() + s]
    }

    /// Whether `s` is in `v`'s view just before tick `t`, as the membership rows of `vis_ref` hold it:
    /// in range on s's last phase tick tau <= t - 1, or within 50 on a tick after it, counting only ticks
    /// since both joined (and the epoch) and while s was alive. At most 4 distance tests.
    pub(crate) fn was(&self, p: &Players, v: usize, s: usize, t: u32) -> bool {
        let t = t as i64;
        let lo = (p.joined[v] as i64).max(p.joined[s] as i64).max(self.epoch as i64);
        let hi = if p.alive[s] { t - 1 } else { p.freed_at[s] as i64 - 1 };
        let tau = t - 1 - (t - 1 - (s % 4) as i64).rem_euclid(4);
        (lo.max(tau)..=hi).any(|u| {
            let (a, b) = (self.h(u, s), self.h(u, v));
            d2(a.0, a.1, b.0, b.1) <= if u == tau { VIEW2 } else { NEAR2 }
        })
    }

    /// Pre-encodes each sorted player's 13-byte record with its `flags` at `tick`.
    pub fn encode(&mut self, p: &Players, tick: u32) {
        // the end sentinel bucket holds the member count after the sort
        for i in 0..self.start[GRID * GRID * 4] as usize {
            let s = self.slot[i] as usize;
            self.rec[i] = record(p.id[s], self.x[i], self.y[i], p.flags(s, tick));
        }
    }

    pub fn run(&self, cell: usize, phase: usize) -> std::ops::Range<usize> {
        let k = cell * 4 + phase;
        self.start[k] as usize..self.start[k + 1] as usize
    }

    pub fn slot(&self, i: usize) -> usize {
        self.slot[i] as usize
    }

    pub fn xy(&self, i: usize) -> (f32, f32) {
        (self.x[i], self.y[i])
    }

    /// Each sorted player's encoded record, by grid index.
    pub fn recs(&self) -> &[[u8; 13]] {
        &self.rec
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use tide::rng::SplitMix64;

    /// Positions, jump marks, boxes, fresh counts, `at`, `ox/oy` and the retired and jumped lists against
    /// a brute-force history, from start ticks 0 and 7, with one skipped tick, joins and frees every tick
    /// (on and off phase), steps of 5 and jumps of 6 to 300.
    #[test]
    fn history_boxes_and_lists_match_brute_force() {
        for t0 in [0u32, 7] {
            let mut rng = SplitMix64(t0 as u64 + 11);
            let mut p = Players::new(2);
            let n = p.alive.len();
            let mut g = Grid::new(n);
            let (mut pos, mut placed, mut epoch, mut last) = (HashMap::<(u32, usize), (f32, f32)>::new(), vec![0u32; n], 0, None::<u32>);
            let mut id = 0;
            let (mut jumps, mut retired, mut stale) = (0, 0, 0);
            for t in (t0..t0 + 40).chain(t0 + 45..t0 + 70) {
                if last.is_none_or(|l| l + 1 != t) {
                    epoch = t;
                }
                last = Some(t);
                let alive: Vec<usize> = (0..n).filter(|&s| p.alive[s]).collect();
                for &s in &alive {
                    if rng.below(25) == 0 {
                        p.free(s, t);
                        continue;
                    }
                    let a = std::f32::consts::TAU * rng.f64() as f32;
                    let d = if rng.below(15) == 0 { [6.0, 40.0, 300.0][rng.below(3) as usize] } else { 5.0 };
                    (p.x[s], p.y[s]) = ((p.x[s] + d * a.cos()).clamp(0.0, 10_000.0), (p.y[s] + d * a.sin()).clamp(0.0, 10_000.0));
                }
                for _ in 0..rng.below(30) + if t == t0 { 300 } else { 0 } {
                    id += 1;
                    if let Some(s) = p.alloc(rng.below(2) as usize, id, t) {
                        (p.x[s], p.y[s]) = (4800.0 + rng.f64() as f32 * 400.0, 4800.0 + rng.f64() as f32 * 400.0);
                    }
                }
                for s in (0..n).filter(|&s| p.alive[s]) {
                    let xy = (p.x[s], p.y[s]);
                    if p.joined[s] == t {
                        placed[s] = t;
                    } else if t > epoch && d2(xy.0, xy.1, pos[&(t - 1, s)].0, pos[&(t - 1, s)].1) > J2 {
                        placed[s] = t;
                        jumps += 1;
                    }
                    pos.insert((t, s), xy);
                }
                g.sort(&p, t);
                let ph = (t % 4) as usize;
                let fresh = |s: usize| t - p.joined[s].max(placed[s]).max(epoch) < 4;
                let old = |s: usize| pos[&(t - 4, s)];
                let mut members = 0;
                for k in 0..BUCKETS {
                    let r = g.start[k] as usize..g.start[k + 1] as usize;
                    if r.is_empty() {
                        continue;
                    }
                    members += r.len();
                    let order = |i: usize| (sub(g.x[i], g.y[i]), g.slot(i));
                    assert!(r.clone().zip(r.clone().skip(1)).all(|(i, j)| order(i) < order(j)), "t {t} bucket {k} not in (subcell, slot) order");
                    let (mut cur, mut o, mut f) = (EMPTY, EMPTY, 0);
                    for i in r {
                        let s = g.slot(i);
                        assert!(p.alive[s] && g.at[s] as usize == i && g.xy(i) == (p.x[s], p.y[s]) && k == cell_of(p.x[s], p.y[s]) * 4 + s % 4);
                        grow(&mut cur, p.x[s], p.y[s]);
                        f += fresh(s) as u32;
                        assert_eq!(g.fresh(&p, s, t), fresh(s), "t {t} slot {s}");
                        assert_eq!(g.fresh_bits(i) & 1 == 1, fresh(s), "t {t} fresh bit {i}");
                        if s % 4 == ph && !fresh(s) {
                            grow(&mut o, old(s).0, old(s).1);
                            assert_eq!((g.ox[i], g.oy[i]), old(s));
                        }
                    }
                    let m = g.meta[mi(k)];
                    assert_eq!((m.cur, m.fresh), (cur, f), "t {t} bucket {k}");
                    if k % 4 == ph {
                        assert_eq!(m.old, o, "t {t} bucket {k}");
                    }
                }
                assert_eq!(members, p.alive.iter().filter(|&&a| a).count());
                let gone = |s: usize| !p.alive[s] && s % 4 == ph && p.freed_at[s] != NEVER && t - p.freed_at[s] < 4;
                let mut want: Vec<(f32, f32, u32)> = (0..n).filter(|&s| gone(s) && !fresh(s)).map(|s| (old(s).1, old(s).0, s as u32)).collect();
                want.sort_by(|a, b| a.0.total_cmp(&b.0));
                assert_eq!(g.retired.iter().map(|r| r.2).collect::<Vec<_>>().len(), want.len());
                let mut got = g.retired.clone();
                assert!(got.windows(2).all(|w| w[0].0 <= w[1].0), "retired sorted by y");
                got.sort_by_key(|r| r.2);
                want.sort_by_key(|r| r.2);
                assert_eq!(got, want, "t {t}");
                let mut rf = g.retired_fresh.clone();
                rf.sort();
                assert_eq!(rf, (0..n as u32).filter(|&s| gone(s as usize) && fresh(s as usize)).collect::<Vec<_>>(), "t {t}");
                let mut j = g.jumped.clone();
                j.sort();
                assert_eq!(j, (0..n as u32).filter(|&s| { let s = s as usize; p.alive[s] && s % 4 == ph && placed[s] > p.joined[s] && t - placed[s] < 4 }).collect::<Vec<_>>(), "t {t}");
                retired += g.retired.len() + g.retired_fresh.len();
                stale += (g.epoch == t && t != t0) as usize;
            }
            assert!(jumps > 0 && retired > 0 && stale == 1, "jumps {jumps} retired {retired} stale {stale}");
        }
    }

    /// `bounds` brackets every point of a box exactly, with corners on and one ulp either side of the 50
    /// and 150 circles, and is attained at a corner when the centre is outside the box.
    #[test]
    fn bounds_bracket_every_point() {
        let mut rng = SplitMix64(0xB0);
        let ulp = |v: f32, k: i32| (0..k.abs()).fold(v, |v, _| if k > 0 { v.next_up() } else { v.next_down() });
        for _ in 0..20_000 {
            let (cx, cy) = (rng.f64() as f32 * 10_000.0, rng.f64() as f32 * 10_000.0);
            let r = if rng.below(2) == 0 { 50.0f64 } else { 150.0 };
            let corner = |rng: &mut SplitMix64| {
                let a = std::f64::consts::TAU * rng.f64();
                (ulp((cx as f64 + r * a.cos()) as f32, rng.below(3) as i32 - 1), ulp((cy as f64 + r * a.sin()) as f32, rng.below(3) as i32 - 1))
            };
            let (a, b) = (corner(&mut rng), corner(&mut rng));
            let bx = [a.0.min(b.0), a.0.max(b.0), a.1.min(b.1), a.1.max(b.1)];
            let (lo, hi) = bounds(&bx, cx, cy);
            let corners = [(bx[0], bx[2]), (bx[0], bx[3]), (bx[1], bx[2]), (bx[1], bx[3])];
            let mut pts = corners.to_vec();
            for _ in 0..8 {
                let (u, v) = (rng.f64() as f32, rng.f64() as f32);
                pts.push(((bx[0] + u * (bx[1] - bx[0])).clamp(bx[0], bx[1]), (bx[2] + v * (bx[3] - bx[2])).clamp(bx[2], bx[3])));
            }
            for (x, y) in pts {
                let d = d2(x, y, cx, cy);
                assert!(lo <= d && d <= hi, "{d} outside [{lo}, {hi}] for box {bx:?} centre ({cx}, {cy})");
            }
            assert!(corners.iter().any(|c| d2(c.0, c.1, cx, cy) == hi));
            if !(bx[0] <= cx && cx <= bx[1]) && !(bx[2] <= cy && cy <= bx[3]) {
                assert!(corners.iter().any(|c| d2(c.0, c.1, cx, cy) == lo));
            }
        }
        assert_eq!(bounds(&EMPTY, 3.0, 4.0), (f32::INFINITY, f32::INFINITY));
    }

    #[test]
    fn cell_of_clamps_edges() {
        assert_eq!(cell_of(0.0, 0.0), 0);
        assert_eq!(cell_of(10000.0, 10000.0), 199 * 200 + 199);
        assert_eq!(cell_of(49.99, 50.0), GRID);
        assert_eq!(cell_of(-3.0, 10000.0), 199 * GRID);
    }
}
