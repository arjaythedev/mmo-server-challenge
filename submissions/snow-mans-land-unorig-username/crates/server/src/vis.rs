//! Per-viewer visibility (spec 6.4): near pass, phased far pass, leaves from the membership bitset.

use crate::grid::{axis, Grid, GRID};
use crate::players::{Players, SLOTS_PER_WORKER};
use std::cell::RefCell;

const NEAR2: f32 = 50.0 * 50.0;
const ENTER2: f32 = 150.0 * 150.0;
const KEEP: f32 = 155.0;
const KEEP2: f32 = KEEP * KEEP;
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

    /// Read before `worker_rows`: viewer v of worker w is
    /// `chunk[(v - w * SLOTS_PER_WORKER) * wpr..][..wpr]`.
    pub fn words_per_row(&self) -> usize {
        self.words
    }

    /// One disjoint chunk per worker holding the rows of its `SLOTS_PER_WORKER` viewer slots.
    pub fn worker_rows(&mut self, workers: usize) -> Vec<&mut [u64]> {
        let rows: Vec<&mut [u64]> = self.bits.chunks_mut(SLOTS_PER_WORKER * self.words).collect();
        assert_eq!(rows.len(), workers, "Membership::new(workers * SLOTS_PER_WORKER) expected");
        rows
    }
}

#[derive(Default)]
pub struct ViewOut {
    /// Slots that need INFO before their first record this tick.
    pub info: Vec<usize>,
    /// 13-byte STATE records, near pass first.
    pub records: Vec<u8>,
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
                out.records.extend_from_slice(g.rec(i));
            }
        }
        // far pass: phase p only, (50, 155] for members, (50, 150] to enter; the viewer is at 0 and skipped
        for cy in span(vy, KEEP) {
            for cx in span(vx, KEEP) {
                for i in g.run(cy * GRID + cx, ph) {
                    let (x, y) = g.xy(i);
                    let (dx, dy) = (x - vx, y - vy);
                    let d2 = dx * dx + dy * dy;
                    if d2 <= NEAR2 || d2 > KEEP2 {
                        continue;
                    }
                    let s = g.slot(i);
                    let (w, b) = (s / 64, 1u64 << (s % 64));
                    if row[w] & b == 0 {
                        if d2 > ENTER2 {
                            continue;
                        }
                        row[w] |= b;
                        out.info.push(s);
                    }
                    seen[w] |= b;
                    out.records.extend_from_slice(g.rec(i));
                }
            }
        }
        // leaves: phase-p members not seen are beyond 155 or dead
        // shortcut: scans the whole row (slots / 64 words); add a per-row word summary if it shows in profiles
        let mask = PHASE0 << ph;
        for (w, word) in row.iter_mut().enumerate() {
            let mut gone = *word & mask & !seen[w];
            seen[w] = 0;
            *word &= !gone;
            while gone != 0 {
                out.leaves.push(p.id[w * 64 + gone.trailing_zeros() as usize]);
                gone &= gone - 1;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Builds the grid, runs `view` and returns the recorded ids in output order.
    fn step(tick: u32, v: usize, p: &Players, g: &mut Grid, m: &mut Membership, out: &mut ViewOut) -> Vec<u32> {
        g.build(p, tick);
        view(tick, v, p, g, m.row_mut(v), out);
        out.records.chunks(13).map(|r| u32::from_le_bytes(r[..4].try_into().unwrap())).collect()
    }

    #[test]
    fn self_never_recorded() {
        let mut p = Players::new(1);
        let (mut g, mut m, mut out) = (Grid::new(p.alive.len()), Membership::new(p.alive.len()), ViewOut::default());
        let mut v = 0;
        for id in 1..=8 {
            let s = p.alloc(0, id, 0).unwrap();
            (p.x[s], p.y[s]) = (500.0, 500.0);
            if id == 1 {
                v = s;
            }
        }
        for tick in 0..8 {
            let mut ids = step(tick, v, &p, &mut g, &mut m, &mut out);
            ids.sort();
            assert_eq!(ids, (2..=8).collect::<Vec<u32>>(), "tick {tick}");
            assert!(!out.info.contains(&v) && out.leaves.is_empty(), "tick {tick}");
        }
    }

    /// CORE.md: records every tick within 50, enter within 150, keep to 155, leave beyond 155.
    #[test]
    fn edges_50_150_155() {
        let mut p = Players::new(1);
        let (mut g, mut m, mut out) = (Grid::new(p.alive.len()), Membership::new(p.alive.len()), ViewOut::default());
        // ids 1..=4 land in slots 1, 2, 3, 0, so id 3 has phase 3 and id 2 (inside 50) has phase 2
        let [v, _, at150, _] = [(1, 1000.0), (2, 1050.0), (3, 1150.0), (4, 1155.0)].map(|(id, x)| {
            let s = p.alloc(0, id, 0).unwrap();
            (p.x[s], p.y[s]) = (x, 1000.0);
            s
        });
        for tick in 0..12 {
            match tick {
                4 => p.x[at150] = 1155.0,
                8 => p.x[at150] = 1155.5,
                _ => {}
            }
            let ids = step(tick, v, &p, &mut g, &mut m, &mut out);
            assert_eq!(ids, if tick == 3 || tick == 7 { vec![2, 3] } else { vec![2] }, "records, tick {tick}");
            let info: Vec<u32> = out.info.iter().map(|&s| p.id[s]).collect();
            assert_eq!(info, match tick { 0 => vec![2], 3 => vec![3], _ => vec![] }, "info, tick {tick}");
            assert_eq!(out.leaves, if tick == 11 { vec![3] } else { vec![] }, "leaves, tick {tick}");
        }
    }

    #[test]
    fn worker_rows_are_disjoint_and_match_row_mut() {
        let mut p = Players::new(2);
        let n = p.alive.len();
        let (mut g, mut a, mut b) = (Grid::new(n), Membership::new(n), Membership::new(n));
        let (mut out_a, mut out_b) = (ViewOut::default(), ViewOut::default());
        let wpr = b.words_per_row();
        // all in worker 1's slot range; id 4 (phase 0) is in view at 140, then walks out to 200
        let [v, _, _, walker] = [(1, 0.0), (2, 30.0), (3, 120.0), (4, 140.0)].map(|(id, dx)| {
            let s = p.alloc(1, id, 0).unwrap();
            (p.x[s], p.y[s]) = (2000.0 + dx, 2000.0);
            s
        });
        let local = v - SLOTS_PER_WORKER;
        {
            let rows = b.worker_rows(2);
            assert!(rows.iter().all(|r| r.len() == SLOTS_PER_WORKER * wpr));
            assert_eq!(rows[0].as_ptr_range().end, rows[1].as_ptr());
        }
        let mut leaves = 0;
        for tick in 0..8 {
            if tick == 4 {
                p.x[walker] = 2200.0;
            }
            g.build(&p, tick);
            view(tick, v, &p, &g, a.row_mut(v), &mut out_a);
            let mut rows = b.worker_rows(2);
            view(tick, v, &p, &g, &mut rows[1][local * wpr..][..wpr], &mut out_b);
            assert_eq!((&out_a.info, &out_a.records, &out_a.leaves), (&out_b.info, &out_b.records, &out_b.leaves), "tick {tick}");
            leaves += out_b.leaves.len();
        }
        assert_eq!(leaves, 1);
        assert_eq!(a.row_mut(v), b.row_mut(v));
    }
}
