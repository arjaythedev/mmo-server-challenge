//! Per-viewer visibility (spec 6.4): near pass, phased far pass, and INFO and LEAVE from the grid's short
//! history, with no per-viewer state.

use crate::grid::{axis, bounds, d2, Grid, GRID};
use crate::players::Players;

const VIEW: f32 = 150.0;

#[derive(Default)]
pub struct ViewOut {
    /// Slots that need INFO before their first record this tick.
    pub info: Vec<usize>,
    /// The STATE records as half-open runs of grid indices (`Grid::recs`), near pass first, and their count.
    pub spans: Vec<(u32, u32)>,
    pub nrec: usize,
    /// Slots of `leaves`, gathered before sorting.
    pub leave_slots: Vec<usize>,
    /// Ids of players leaving view.
    pub leaves: Vec<u32>,
}

/// Cells along one axis that can hold a point within `r` of `v`; the 0.01 pad keeps f32 rounding at
/// a cell edge from hiding a player the distance test would accept.
pub(crate) fn span(v: f32, r: f32) -> std::ops::RangeInclusive<usize> {
    axis(v - r - 0.01)..=axis(v + r + 0.01)
}

/// Appends grid indices `a..b` to the records, merging with the last run.
#[inline(always)]
fn push(out: &mut ViewOut, a: usize, b: usize) {
    out.nrec += b - a;
    match out.spans.last_mut() {
        Some(r) if r.1 as usize == a => r.1 = b as u32,
        _ => out.spans.push((a as u32, b as u32)),
    }
}

/// Appends grid indices `a + j` for the runs of set bits j of `m`.
#[inline(always)]
fn push_mask(out: &mut ViewOut, a: usize, mut m: u64) {
    while m != 0 {
        let j = m.trailing_zeros();
        let len = (!(m >> j)).trailing_zeros();
        push(out, a + j as usize, a + (j + len) as usize);
        m = if j + len >= 64 { 0 } else { m & (!0u64 << (j + len)) };
    }
}

/// Bit j set where member j of `xs`/`ys` (at most 64) is within NEAR2, and within VIEW2, of (cx, cy). One
/// d2 each, the same operations as everywhere else (no FMA).
#[cfg(any(test, not(all(target_arch = "x86_64", target_feature = "avx512f", target_feature = "avx512vl"))))]
#[inline(always)]
fn masks_plain(xs: &[f32], ys: &[f32], cx: f32, cy: f32) -> (u64, u64) {
    use crate::grid::{NEAR2, VIEW2};
    let (mut near, mut view) = (0u64, 0u64);
    for (j, (&x, &y)) in xs.iter().zip(ys).enumerate() {
        let d = d2(x, y, cx, cy);
        near |= ((d <= NEAR2) as u64) << j;
        view |= ((d <= VIEW2) as u64) << j;
    }
    (near, view)
}

#[cfg(not(all(target_arch = "x86_64", target_feature = "avx512f", target_feature = "avx512vl")))]
use masks_plain as masks;

/// `masks_plain` eight at a time: LLVM turns the shift-and-or above into 64-bit lanes, one shift per member. The
/// compares give the bits directly, and the masked load reads a short bucket with no scalar tail.
#[cfg(all(target_arch = "x86_64", target_feature = "avx512f", target_feature = "avx512vl"))]
#[inline(always)]
fn masks(xs: &[f32], ys: &[f32], cx: f32, cy: f32) -> (u64, u64) {
    use crate::grid::{NEAR2, VIEW2};
    use std::arch::x86_64::*;
    let n = xs.len().min(ys.len());
    debug_assert!(n <= 64);
    let (mut near, mut view) = (0u64, 0u64);
    // SAFETY: the cfg guarantees the features, and `live` masks off every lane at or past `n`
    unsafe {
        let (cx, cy) = (_mm256_set1_ps(cx), _mm256_set1_ps(cy));
        let (n2, v2) = (_mm256_set1_ps(NEAR2), _mm256_set1_ps(VIEW2));
        for j in (0..n).step_by(8) {
            let live = (0xffu32 >> (8 - (n - j).min(8))) as __mmask8;
            let dx = _mm256_sub_ps(_mm256_maskz_loadu_ps(live, xs.as_ptr().add(j)), cx);
            let dy = _mm256_sub_ps(_mm256_maskz_loadu_ps(live, ys.as_ptr().add(j)), cy);
            let d = _mm256_add_ps(_mm256_mul_ps(dx, dx), _mm256_mul_ps(dy, dy));
            near |= (_mm256_mask_cmp_ps_mask::<_CMP_LE_OQ>(live, d, n2) as u64) << j;
            view |= (_mm256_mask_cmp_ps_mask::<_CMP_LE_OQ>(live, d, v2) as u64) << j;
        }
    }
    (near, view)
}

/// Grid indices `a + j` for the set bits j of `m`, in order.
fn bits(a: usize, mut m: u64) -> impl Iterator<Item = usize> {
    std::iter::from_fn(move || {
        (m != 0).then(|| {
            let j = m.trailing_zeros() as usize;
            m &= m - 1;
            a + j
        })
    })
}

/// Spec 6.4 for one viewer at `tick`, with no per-viewer state: the same records, INFO and LEAVE, in
/// the same order, as `vis_ref::view` (beee18d's view) with its membership rows. Membership just before the tick is
/// `Grid::was`; with nobody joining or jumping in the last 4 ticks it reduces to "within 150 four ticks
/// ago" for a phase-p subject and to "yes" for one within 50 now. Members are tested 64 at a time into
/// bitmasks (records are runs of set bits), and far buckets that their boxes decide are not tested.
pub fn view(tick: u32, v: usize, p: &Players, g: &Grid, out: &mut ViewOut) {
    use crate::grid::{NEAR2, VIEW2};
    out.info.clear();
    out.spans.clear();
    out.nrec = 0;
    out.leaves.clear();
    out.leave_slots.clear();
    let (t, ph) = (tick, (tick % 4) as usize);
    let (vx, vy) = (p.x[v], p.y[v]);
    let iv = g.at[v] as usize;
    // vfresh: v joined or jumped (or the epoch began) in the last 4 ticks, so every INFO takes `was`;
    // vjump: v jumped, so a member may be anywhere it was in view of v in the window
    let (vfresh, vjump) = (g.fresh(p, v, t), g.jumped(p, v, t));
    let (wx, wy) = if vfresh { (vx, vy) } else { g.h(t as i64 - 4, v) };
    let new_info = |out: &mut ViewOut, s: usize| {
        if !g.was(p, v, s, t) {
            out.info.push(s);
        }
    };

    // near pass: every phase within 50, in grid order; a row of cells is one contiguous range of buckets.
    // A pair near now with neither fresh was in view on the subject's last phase tick (within 92 then).
    let xs = span(vx, 50.0);
    for cy in span(vy, 50.0) {
        let (a, b) = (g.start[(cy * GRID + xs.start()) * 4] as usize, g.start[(cy * GRID + xs.end()) * 4 + 4] as usize);
        for c in (a..b).step_by(64) {
            let e = b.min(c + 64);
            let (mut near, _) = masks(&g.x[c..e], &g.y[c..e], vx, vy);
            if (c..e).contains(&iv) {
                near &= !(1 << (iv - c));
            }
            push_mask(out, c, near);
            for i in bits(c, if vfresh { near } else { near & g.fresh_bits(c) }) {
                new_info(out, g.slot(i));
            }
        }
    }

    // far pass: phase-p buckets in (50, 150] now, row-major. LEAVE comes from members in view 4 ticks
    // ago, now within 171 of where v was then, so the square covers that too (and, for a v that jumped,
    // everywhere it stood in the window).
    let (xs, ys) = (span(vx, VIEW), span(vy, VIEW));
    let (mut c0, mut c1, mut r0, mut r1) = (*xs.start(), *xs.end(), *ys.start(), *ys.end());
    let mut cover = |(x, y): (f32, f32)| {
        let (xs, ys) = (span(x, VIEW + 21.0), span(y, VIEW + 21.0));
        (c0, c1) = (c0.min(*xs.start()), c1.max(*xs.end()));
        (r0, r1) = (r0.min(*ys.start()), r1.max(*ys.end()));
    };
    if !vfresh {
        cover((wx, wy));
    } else if vjump {
        let lo = (p.joined[v].max(g.epoch) as i64).max(t as i64 - 4);
        (lo..t as i64).for_each(|u| cover(g.h(u, v)));
    }
    for cy in r0..=r1 {
        for cx in c0..=c1 {
            let k = (cy * GRID + cx) * 4 + ph;
            let (a, b) = (g.start[k] as usize, g.start[k + 1] as usize);
            if a == b {
                continue;
            }
            // whole buckets by their boxes: all within 50 now (recorded above, none leaving); all beyond
            // 150 now and 4 ticks ago; or all in (50, 150] now and within 150 then
            let m = &g.meta[crate::grid::mi(k)];
            let (clo, chi) = bounds(&m.cur, vx, vy);
            if chi <= NEAR2 || (vfresh && !vjump && clo > VIEW2) {
                continue;
            }
            let (olo, ohi) = if vfresh { (0.0, 0.0) } else { bounds(&m.old, wx, wy) };
            if !vfresh {
                if clo > VIEW2 && (m.fresh as usize == b - a || olo > VIEW2) {
                    continue;
                }
                if m.fresh == 0 && clo > NEAR2 && chi <= VIEW2 && ohi <= VIEW2 {
                    push(out, a, b);
                    continue;
                }
            }
            for c in (a..b).step_by(64) {
                let e = b.min(c + 64);
                let (near, now) = masks(&g.x[c..e], &g.y[c..e], vx, vy);
                let rec = now & !near;
                push_mask(out, c, rec);
                let bit = |m: u64, i: usize| m >> (i - c) & 1 == 1;
                if !vfresh {
                    // not fresh: in view 4 ticks ago (`ox/oy` against w). Fresh: `was` for INFO, and no
                    // LEAVE here (one that joined is within 81.5 now if in view; a jumper's is listed)
                    let fr = g.fresh_bits(c);
                    let was = if olo > VIEW2 {
                        0
                    } else if ohi <= VIEW2 {
                        !0u64 >> (64 - (e - c))
                    } else {
                        masks(&g.ox[c..e], &g.oy[c..e], wx, wy).1
                    } & !fr;
                    for i in bits(c, rec & (fr | !was) | !now & was) {
                        match (bit(rec, i), bit(fr, i)) {
                            (true, true) => new_info(out, g.slot(i)),
                            (true, false) => out.info.push(g.slot(i)),
                            _ => out.leave_slots.push(g.slot(i)),
                        }
                    }
                } else {
                    // a v that joined had everyone it knows within 50 since: all within 81.5 now, none
                    // leaving; a v that jumped may lose anyone it was near in the window
                    for i in bits(c, rec) {
                        new_info(out, g.slot(i));
                    }
                    if vjump {
                        let all = !0u64 >> (64 - (e - c));
                        for i in bits(c, !now & all) {
                            let s = g.slot(i);
                            if !g.jumped(p, s, t) && g.was(p, v, s, t) {
                                out.leave_slots.push(s);
                            }
                        }
                    }
                }
            }
        }
    }


    // phase-p members that died or jumped in the last 4 ticks
    if vfresh {
        out.leave_slots.extend(g.retired.iter().map(|r| r.2 as usize).filter(|&s| g.was(p, v, s, t)));
    } else {
        let from = g.retired.partition_point(|r| r.0 < wy - 151.0);
        let band = g.retired[from..].iter().take_while(|r| r.0 <= wy + 151.0);
        out.leave_slots.extend(band.filter(|r| d2(r.1, r.0, wx, wy) <= VIEW2).map(|r| r.2 as usize));
    }
    out.leave_slots.extend(g.retired_fresh.iter().map(|&s| s as usize).filter(|&s| g.was(p, v, s, t)));
    let gone = |s: usize| s != v && !(d2(p.x[s], p.y[s], vx, vy) <= VIEW2) && g.was(p, v, s, t);
    out.leave_slots.extend(g.jumped.iter().map(|&s| s as usize).filter(|&s| gone(s)));
    out.leave_slots.sort_unstable();
    out.leaves.extend(out.leave_slots.iter().map(|&s| p.id[s]));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::grid::{CELL, NEAR2, VIEW2};
    use crate::players::SLOTS_PER_WORKER;
    use tide::rng::SplitMix64;

    /// Builds the grid, runs `view` and returns the recorded ids in output order.
    fn step(tick: u32, v: usize, p: &Players, g: &mut Grid, out: &mut ViewOut) -> Vec<u32> {
        g.build(p, tick);
        view(tick, v, p, g, out);
        out.spans.iter().flat_map(|&(a, b)| a..b).map(|i| u32::from_le_bytes(g.recs()[i as usize][..4].try_into().unwrap())).collect()
    }

    /// Every length 0..=64, with members on and one ulp either side of both radii.
    #[test]
    fn masks_match_plain() {
        let mut rng = tide::rng::SplitMix64(7);
        for round in 0..2000 {
            let (cx, cy) = ((rng.f64() * 1e4) as f32, (rng.f64() * 1e4) as f32);
            let n = round % 65;
            let mut at = |c: f32, k: usize| match k % 4 {
                0 => c + (rng.f64() * 400.0 - 200.0) as f32,
                1 => f32::from_bits((c + 50.0).to_bits() + (rng.f64() * 3.0) as u32 - 1),
                2 => f32::from_bits((c + 150.0).to_bits() + (rng.f64() * 3.0) as u32 - 1),
                _ => c,
            };
            let xs: Vec<f32> = (0..n).map(|k| at(cx, k)).collect();
            let ys: Vec<f32> = (0..n).map(|k| at(cy, if k % 4 == 0 { 0 } else { 3 })).collect();
            assert_eq!(masks(&xs, &ys, cx, cy), masks_plain(&xs, &ys, cx, cy), "n {n}");
        }
    }

    #[test]
    fn self_never_recorded() {
        let mut p = Players::new(1);
        let (mut g, mut out) = (Grid::new(p.alive.len()), ViewOut::default());
        let mut v = 0;
        for id in 1..=8 {
            let s = p.alloc(0, id, 0).unwrap();
            (p.x[s], p.y[s]) = (500.0, 500.0);
            if id == 1 {
                v = s;
            }
        }
        for tick in 0..8 {
            let mut ids = step(tick, v, &p, &mut g, &mut out);
            ids.sort();
            assert_eq!(ids, (2..=8).collect::<Vec<u32>>(), "tick {tick}");
            assert!(!out.info.contains(&v) && out.leaves.is_empty(), "tick {tick}");
        }
    }

    /// CORE.md: records every tick within 50, enter within 150. We also leave at 150 (CORE allows
    /// keeping players to 155): a player exactly 150 away is in view, one 150.01 away is not.
    #[test]
    fn edges_50_150() {
        let mut p = Players::new(1);
        let (mut g, mut out) = (Grid::new(p.alive.len()), ViewOut::default());
        // ids 1..=4 land in slots 1, 2, 3, 0, so id 3 has phase 3 and id 2 (inside 50) has phase 2
        let [v, _, at150, _] = [(1, 1000.0), (2, 1050.0), (3, 1150.0), (4, 1150.01)].map(|(id, x)| {
            let s = p.alloc(0, id, 0).unwrap();
            (p.x[s], p.y[s]) = (x, 1000.0);
            s
        });
        for tick in 0..12 {
            match tick {
                4 => p.x[at150] = 1150.01,
                8 => p.x[at150] = 1150.0,
                _ => {}
            }
            let ids = step(tick, v, &p, &mut g, &mut out);
            assert_eq!(ids, if tick == 3 || tick == 11 { vec![2, 3] } else { vec![2] }, "records, tick {tick}");
            let info: Vec<u32> = out.info.iter().map(|&s| p.id[s]).collect();
            assert_eq!(info, match tick { 0 => vec![2], 3 | 11 => vec![3], _ => vec![] }, "info, tick {tick}");
            assert_eq!(out.leaves, if tick == 7 { vec![3] } else { vec![] }, "leaves, tick {tick}");
        }
    }

    /// The view edge is the bots' metric: `d2 <= VIEW2` is exactly `d2.sqrt() <= 150.0` in f32 (the bots
    /// take `(dx.powi(2) + dy.powi(2)).sqrt()`), so a pair the bots put at 150.0 is in view even when its
    /// squared distance rounds above 150 * 150.
    #[test]
    fn view_edge_is_the_bots_metric() {
        let mut d2 = 22_400f32;
        while d2 < 22_600.0 {
            assert_eq!(d2 <= VIEW2, d2.sqrt() <= 150.0, "squared distance {d2}");
            d2 = d2.next_up();
        }
        let mut p = Players::new(1);
        let (mut g, mut out) = (Grid::new(p.alive.len()), ViewOut::default());
        let [v, edge] = [(1, (1000.0, 1000.0)), (2, (1150.0, 1000.04))].map(|(id, xy)| {
            let s = p.alloc(0, id, 0).unwrap();
            (p.x[s], p.y[s]) = xy;
            s
        });
        let (dx, dy) = (p.x[v] - p.x[edge], p.y[v] - p.y[edge]);
        assert!(dx * dx + dy * dy > 150.0 * 150.0 && (dx.powi(2) + dy.powi(2)).sqrt() == 150.0);
        let ids: Vec<u32> = (0..4).flat_map(|t| step(t, v, &p, &mut g, &mut out)).collect();
        assert_eq!(ids, [2]);
    }

    /// Two members high in worker 1's block, above every other slot ever used there: one walks out past
    /// 150 and one dies on the same phase tick, and both get their LEAVE.
    #[test]
    fn leaves_reach_high_slots_of_a_later_block() {
        let mut p = Players::new(2);
        let n = p.alive.len();
        let (mut g, mut out) = (Grid::new(n), ViewOut::default());
        let v = p.alloc(0, 9001, 0).unwrap();
        (p.x[v], p.y[v]) = (5000.0, 5000.0);
        // id k lands in worker 1's local slot k; keep ids 4000 and 8000 (phase 0) and free the rest
        let slots: Vec<usize> = (0..=8000).map(|id| p.alloc(1, id, 0).unwrap()).collect();
        let (walker, dies) = (slots[4000], slots[8000]);
        assert_eq!(dies, SLOTS_PER_WORKER + 8000);
        slots.iter().filter(|&&s| s != walker && s != dies).for_each(|&s| p.free(s, 0));
        (p.x[walker], p.y[walker]) = (5100.0, 5000.0);
        (p.x[dies], p.y[dies]) = (5000.0, 5100.0);
        for tick in 0..8 {
            if tick == 4 {
                p.x[walker] = 5200.0;
                p.free(dies, tick);
            }
            step(tick, v, &p, &mut g, &mut out);
            assert_eq!(out.info, if tick == 0 { vec![walker, dies] } else { vec![] }, "info, tick {tick}");
            assert_eq!(out.leaves, if tick == 4 { vec![4000, 8000] } else { vec![] }, "leaves, tick {tick}");
        }
    }

    /// The cell scan drops no candidate. Viewers sit on and near cell edges and the world edges; players
    /// sit where the 50 and 150 circles cross cell edges, one f32 step either side. `view` must record
    /// exactly what testing every grid member records, in grid order. Any change to which cells the
    /// passes scan (such as a chord clip) must keep this passing.
    #[test]
    fn cell_scan_matches_a_full_scan() {
        let mut rng = SplitMix64(0xC40D);
        let mut p = Players::new(2);
        let mut id = 0u32;
        let mut add = |p: &mut Players, x: f32, y: f32| {
            id += 1;
            let s = p.alloc((id as usize / 4) % 2, id, 0).unwrap();
            (p.x[s], p.y[s]) = (x.clamp(0.0, 10_000.0), y.clamp(0.0, 10_000.0));
            s
        };
        let mut coord = || {
            let k = [0, 1, 2, 100, 101, 102, 198, 199, 200][rng.below(9) as usize] as f32;
            (k * CELL + [0.0, 0.004, -0.004, 0.02, -0.02, 12.5, 25.0, 49.99][rng.below(8) as usize]).clamp(0.0, 10_000.0)
        };
        let mut viewers = Vec::new();
        for _ in 0..32 {
            let (vx, vy) = (coord(), coord());
            viewers.push(add(&mut p, vx, vy));
            let (vx, vy) = (vx as f64, vy as f64);
            for r in [50.0, 150.0] {
                let mut on = vec![(vx - r, vy), (vx + r, vy), (vx, vy - r), (vx, vy + r)];
                for e in (0..=200).map(|k| k as f64 * 50.0) {
                    if (e - vx).abs() < r {
                        let h = (r * r - (e - vx).powi(2)).sqrt();
                        on.extend([(e, vy - h), (e, vy + h)]);
                    }
                    if (e - vy).abs() < r {
                        let h = (r * r - (e - vy).powi(2)).sqrt();
                        on.extend([(vx - h, e), (vx + h, e)]);
                    }
                }
                for (x, y) in on.into_iter().map(|(x, y)| (x as f32, y as f32)) {
                    for x in [x.next_down(), x, x.next_up()] {
                        for y in [y.next_down(), y, y.next_up()] {
                            add(&mut p, x, y);
                        }
                    }
                }
            }
        }
        let (mut g, mut out) = (Grid::new(p.alive.len()), ViewOut::default());
        // ticks 0-3 take the paths for a viewer that just joined, 4-7 the box paths
        for tick in 0..8 {
            g.build(&p, tick);
            let all = g.run(GRID * GRID - 1, 3).end;
            for &v in &viewers {
                view(tick, v, &p, &g, &mut out);
                let d2 = |i: usize| {
                    let (x, y) = g.xy(i);
                    let (dx, dy) = (x - p.x[v], y - p.y[v]);
                    dx * dx + dy * dy
                };
                let near = (0..all).filter(|&i| g.slot(i) != v && d2(i) <= NEAR2);
                let far = (0..all).filter(|&i| g.slot(i) % 4 == tick as usize % 4 && d2(i) > NEAR2 && d2(i) <= VIEW2);
                let want: Vec<u32> = near.chain(far).map(|i| i as u32).collect();
                let got: Vec<u32> = out.spans.iter().flat_map(|&(a, b)| a..b).collect();
                assert_eq!(got, want, "viewer at ({}, {}), tick {tick}", p.x[v], p.y[v]);
            }
        }
    }
}
