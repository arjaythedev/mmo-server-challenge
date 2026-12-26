//! V5.3-3 Row-Chord adaptive index (`TIDE_AOI=chord`): per-row `rows`/`start`
//! (FINE=3200 3.125u crowded, LOOSE=100 100u quiet), O(n+GRID) rebuild, no `cell_start`; fine sliver spans + coarse direct SIMD scans.

use super::aoi::{Mode, Viewer};
use super::history::*;
use super::simd::{both, hits, only};
use super::types::*;
use std::sync::OnceLock;
use tide::terrain::WORLD;

pub(super) const EPS: f32 = 0.05; pub(super) const MOVED: f32 = 20.0;
pub(super) const PER_CELL: usize = 8; pub(super) const FINE: usize = GRID * PER_CELL; pub(super) const WIDE: usize = 4;
pub(super) const LOOSE: usize = GRID / WIDE; pub(super) const CROWDED: u32 = 200; pub(super) const PAD: usize = 16; pub(super) const REC_SLACK: usize = 5;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AoiMode { Cells, Chord }

/// `"cells"` -> `Cells`; `"chord"`/legacy `"row_buckets"`/unset -> `Chord`.
pub fn parse_aoi_mode(raw: Option<&str>) -> AoiMode {
    match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("cells") => AoiMode::Cells,
        _ => AoiMode::Chord,
    }
}

/// Process-wide toggle, resolved once from `TIDE_AOI`.
pub fn aoi_mode() -> AoiMode {
    static M: OnceLock<AoiMode> = OnceLock::new();
    *M.get_or_init(|| parse_aoi_mode(std::env::var("TIDE_AOI").ok().as_deref()))
}

/// One adaptively-sized row of the 25-unit grid and its part of the index.
#[derive(Clone, Copy, Default)]
pub(super) struct Row { pub(super) base: u32, pub(super) cells: u32 }
impl Row { #[inline] pub(super) fn crowded(&self) -> bool { self.cells as usize == FINE } }

/// Row-chord index on `Grid`, rewritten in place every tick.
pub struct RowBuckets {
    pub(super) rows: Vec<Row>, pub(super) start: Vec<u32>, // len GRID; total_cells + 1 offsets
    pub(super) row_off: Vec<u32>, // len GRID + 1 grid range of each row
    pub(super) key_row: Vec<u16>, pub(super) key_fx: Vec<u16>, // per slot row (MAX dead), fine x
    pub(super) fresh_k: Vec<u32>, // grid indices of spawns in last 4 ticks
    pub(super) fresh_x: Vec<f32>, pub(super) fresh_y: Vec<f32>,
    pub(super) row_has_bob: Vec<bool>, // len GRID
    pub(super) row_has_jump: Vec<bool>, // moved >20u in 4 ticks (tests)
}

impl RowBuckets {
    pub fn new() -> Self { RowBuckets {
        rows: (0..GRID).map(|gy| Row { base: (gy * LOOSE) as u32, cells: LOOSE as u32 }).collect(),
        start: vec![0; GRID * LOOSE + 1], row_off: vec![0; GRID + 1],
        key_row: Vec::new(), key_fx: Vec::new(),
        fresh_k: Vec::new(), fresh_x: Vec::new(), fresh_y: Vec::new(),
        row_has_bob: vec![false; GRID], row_has_jump: vec![false; GRID],
    } }

    pub(super) fn chord_begin(&mut self, n: usize) {
        self.key_row.resize(n, u16::MAX); self.key_row[..n].fill(u16::MAX); self.key_fx.resize(n, 0);
        for r in &mut self.rows { r.base = 0; r.cells = 0; } self.row_has_bob.fill(false);
    }

    #[inline]
    pub(super) fn chord_note(&mut self, i: usize, row: usize, x: f32, bob: bool) {
        let fx = ((x * (FINE as f32 / WORLD)) as usize).min(FINE - 1);
        self.rows[row].base += 1; self.key_row[i] = row as u16; self.key_fx[i] = fx as u16;
        if bob { self.row_has_bob[row] = true; }
    }

    /// Exact 25u-box live count: fine rows are exact `b - a`, quiet rows filter x.
    pub(super) fn count_box(&self, x0: usize, x1: usize, y0: usize, y1: usize, px: &[f32]) -> u32 {
        let mut total = 0u32;
        for gy in y0..=y1 {
            let (a, b) = cells_range(self, gy, x0..=x1);
            if self.rows[gy].crowded() { total += b - a; }
            else { total += px[a as usize..b as usize].iter().filter(|&&x| { let cx = cell_xy(x, 0.0).0; cx >= x0 && cx <= x1 }).count() as u32; }
        }
        total
    }

    /// Cells-path compatibility index: all rows indexed as quiet 100u
    /// buckets, filled from the 25u dirty cells in `O(dirty + LOOSE*GRID)`,
    /// plus fresh/bob/jump metadata.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn rebuild(&mut self, dirty: &[u32], cells: &[CellMeta], cell_fl: &[u8], items_len: usize,
        join_tick: &[u32], px: &[f32], py: &[f32], prev4_x: &[f32], prev4_y: &[f32], tick: u32) {
        self.row_has_bob.fill(false);
        for (gy, r) in self.rows.iter_mut().enumerate() { (r.base, r.cells) = ((gy * LOOSE) as u32, LOOSE as u32); }
        self.start.resize(GRID * LOOSE + 1, 0); self.start.fill(0);
        for &cell in dirty {
            let (c, row, col) = (cell as usize, cell as usize / GRID, cell as usize % GRID);
            self.start[row * LOOSE + col / WIDE + 1] += cells[c].len;
            if cell_fl[c] & FL_BOB != 0 { self.row_has_bob[row] = true; }
        }
        for i in 0..GRID * LOOSE { self.start[i + 1] += self.start[i]; }
        for gy in 0..GRID { self.row_off[gy] = self.start[gy * LOOSE]; }
        self.row_off[GRID] = items_len as u32;
        self.fresh_k.clear(); self.fresh_x.clear(); self.fresh_y.clear(); self.row_has_jump.fill(false);
        let (cutoff, moved2) = (tick.wrapping_sub(4), (MOVED + EPS) * (MOVED + EPS));
        for k in 0..items_len {
            if spawned_after(join_tick[k], cutoff, 4) {
                self.fresh_k.push(k as u32); self.fresh_x.push(px[k]); self.fresh_y.push(py[k]);
            } else if tick >= 4 {
                let (dx, dy) = (px[k] - prev4_x[k], py[k] - prev4_y[k]);
                if dx * dx + dy * dy > moved2 { self.row_has_jump[cell_xy(px[k], py[k]).1] = true; }
            }
        }
    }
}

/// Bucket range `[a, b)` covering the 25u cell columns `lo..=hi` of row `gy`.
#[inline]
fn cells_range(rb: &RowBuckets, gy: usize, cols: std::ops::RangeInclusive<usize>) -> (u32, u32) {
    let (row, lo, hi) = (rb.rows[gy], *cols.start(), *cols.end());
    let (a, b) = if row.crowded() { (lo * PER_CELL, (hi + 1) * PER_CELL) } else { (lo / WIDE, hi / WIDE + 1) };
    (rb.start[row.base as usize + a], rb.start[row.base as usize + b])
}

/// Exact `(a, b, c, d)` slices for circle `(cx, cy, r)` row `gy`:
/// `[a,d)` outer disc buckets, `[b,c)` buckets wholly inside `inner`.
fn spans(rb: &RowBuckets, gy: usize, cx: f32, cy: f32, r: f32, inner: f32) -> (u32, u32, u32, u32) {
    let (row, empty) = (rb.rows[gy], rb.start[rb.rows[gy].base as usize]);
    let (ry0, ry1) = (gy as f32 * CELL, (gy + 1) as f32 * CELL);
    let dy_n = if cy < ry0 { ry0 - cy } else if cy > ry1 { cy - ry1 } else { 0.0 };
    if dy_n > r + EPS { return (empty, empty, empty, empty); }
    let (xl, xr) = { let w = (r * r - dy_n * dy_n).max(0.0).sqrt(); (cx - w - EPS, cx + w + EPS) };
    if xl > WORLD || xr < 0.0 { return (empty, empty, empty, empty); }
    if !row.crowded() {
        let olo = if xl <= 0.0 { 0 } else { ((xl / CELL) as usize).min(GRID - 1) };
        let ohi = if xr >= WORLD { GRID - 1 } else { ((xr / CELL) as usize).min(GRID - 1) };
        let (a, d) = cells_range(rb, gy, olo..=ohi);
        return (a, a, a, d);
    }
    let base = row.base as usize;
    let start = &rb.start[base..base + FINE + 1];
    let cell = |x: f32| ((x * (FINE as f32 / WORLD)) as usize).min(FINE - 1);
    let (a, d) = (start[cell(xl)] as u32, start[cell(xr) + 1] as u32);
    let far = (cy - ry0).max(ry1 - cy) + EPS;
    let w = { let q = inner * inner - far * far; if q > 0.0 { q.sqrt() - EPS } else { -1.0 } };
    if w < 0.0 { return (a, a, a, d); }
    let b = if cx - w <= 0.0 { start[0] } else { start[cell(cx - w) + 1] } as u32;
    let c = if cx + w >= WORLD { start[FINE] } else { start[cell(cx + w)] } as u32;
    let (b, c) = (b.max(a), c.min(d));
    if b < c { (a, b, c, d) } else { (a, a, a, d) }
}

impl<'a> Viewer<'a> {
    /// Metadata-free fallback row scan for bobbers, jump rows, chat windows,
    /// skipped-tick/non-4 surveys: merges the x ranges around now and prev.
    fn scan_chord_fallback_row(&mut self, gy: usize) {
        let leave_r = AOI + 5.0 * self.delta as f32;
        let row_range = |ccx: f32, ccy: f32, r: f32| -> (usize, usize) {
            let (ry0, ry1) = (gy as f32 * CELL, (gy + 1) as f32 * CELL);
            let dy = if ccy < ry0 { ry0 - ccy } else if ccy > ry1 { ccy - ry1 } else { 0.0 };
            if dy > r { return (1, 0); }
            let hw = (r * r - dy * dy).max(0.0).sqrt();
            (cell_xy((ccx - hw).max(0.0), 0.0).0.saturating_sub(1), (cell_xy((ccx + hw).max(0.0), 0.0).0 + 1).min(GRID - 1))
        };
        let (r1, r2) = match self.mode {
            Mode::First => (row_range(self.vx, self.vy, AOI), (1, 0)),
            Mode::Near => (row_range(self.vx, self.vy, NEAR), (1, 0)),
            Mode::Survey => (row_range(self.vx, self.vy, AOI), row_range(self.pvx, self.pvy, leave_r)),
        };
        let mut rs = {
            let rb = &self.c.grid.row_buckets;
            [r1, r2].map(|(lo, hi)| if lo <= hi { cells_range(rb, gy, lo..=hi) } else { (1, 0) })
        };
        rs.sort_unstable();
        let (x, y) = (rs[0], rs[1]);
        if x.0 < x.1 {
            if y.0 < y.1 && y.0 <= x.1 { self.scan_chord_fallback_range(x.0, x.1.max(y.1)); return; }
            self.scan_chord_fallback_range(x.0, x.1);
        }
        if y.0 < y.1 { self.scan_chord_fallback_range(y.0, y.1); }
    }

    fn scan_chord_fallback_range(&mut self, a: u32, b: u32) {
        if a >= b { return; }
        let (g, a8, b8) = (self.c.grid, a as usize, b as usize);
        let fast_prev = self.delta == 4 && self.tick >= 4;
        match self.mode {
            Mode::First => for k in a8..b8 {
                let q = g.items[k] as usize;
                if q != self.v && in_disc(g.px[k], g.py[k], self.vx, self.vy, AOI2) {
                    self.tl.enters.push(k as u32); self.push_span(k as u32, k as u32 + 1); self.bobber(g.fl[k], q, g.gid[k]);
                }
            },
            Mode::Near => for k in a8..b8 {
                if in_disc(g.px[k], g.py[k], self.vx, self.vy, NEAR2) { self.near_ent(k as u32, g.items[k], g.gid[k], g.fl[k], g.join_tick[k]); }
            },
            Mode::Survey => for k in a8..b8 {
                let (q, id) = (g.items[k] as usize, g.gid[k]);
                let in_prev = if fast_prev { g.prev4_id[k] == id && in_disc(g.prev4_x[k], g.prev4_y[k], self.pvx, self.pvy, AOI2) } else { self.in_prev_hist(q, id) };
                if in_disc(g.px[k], g.py[k], self.vx, self.vy, AOI2) {
                    self.survey_in_ent(k as u32, q as u32, id, g.fl[k], g.join_tick[k], in_prev);
                } else { self.survey_leave_ent(q as u32, id, g.join_tick[k], in_prev); }
            },
        }
    }

    /// Single-pass Row-Chord scan: same Y rows/fallbacks as `cells`.
    pub(super) fn scan_rows(&mut self) {
        let leave_r = AOI + 5.0 * self.delta as f32;
        let (ylo, yhi) = match self.mode {
            Mode::First => (self.vy - AOI, self.vy + AOI),
            Mode::Near => (self.vy - NEAR, self.vy + NEAR),
            Mode::Survey => ((self.vy - AOI).min(self.pvy - leave_r), (self.vy + AOI).max(self.pvy + leave_r)),
        };
        let (cy0, cy1) = (cell_xy(0.0, ylo.max(0.0)).1, cell_xy(0.0, yhi.max(0.0)).1);
        if self.mode == Mode::Survey && (self.delta != 4 || self.tick < 4 || self.window_chat) {
            for gy in cy0..=cy1 { self.scan_chord_fallback_row(gy); } return;
        }
        for gy in cy0..=cy1 {
            let rb = &self.c.grid.row_buckets;
            if rb.row_off[gy] >= rb.row_off[gy + 1] { continue; }
            if rb.row_has_bob[gy] || rb.row_has_jump[gy] { self.scan_chord_fallback_row(gy); continue; }
            match self.mode { Mode::First => self.chord_first(gy), Mode::Near => self.chord_near(gy), Mode::Survey => self.chord_survey(gy) }
        }
        self.tl.edge_k.remove(self.self_k);
        self.nsent += self.tl.edge_k.all().len() as u32;
    }

    fn first_sliver(&mut self, a: u32, b: u32) {
        if a >= b { return; }
        let (g, v, a8) = (self.c.grid, self.v, a as usize);
        let s = self.tl.edge_k.all().len();
        hits((&g.px, &g.py), a8, b as usize, ((self.vx, self.vy), AOI2), &mut self.tl.edge_k);
        for i in s..self.tl.edge_k.all().len() {
            let kk = self.tl.edge_k.all()[i];
            if g.items[kk as usize] as usize != v { self.tl.enters.push(kk); }
        }
    }

    fn chord_first(&mut self, gy: usize) {
        let (g, (a, b, c, d)) = (self.c.grid, spans(&self.c.grid.row_buckets, gy, self.vx, self.vy, AOI, AOI));
        if a >= d { return; }
        self.first_sliver(a, b);
        if b < c {
            for k in b as usize..c as usize { if g.items[k] as usize != self.v { self.tl.enters.push(k as u32); } }
            self.push_span_cell(b, c);
        }
        self.first_sliver(c, d);
    }

    fn near_sliver(&mut self, a: u32, b: u32) {
        if a >= b { return; } let g = self.c.grid;
        hits((&g.px, &g.py), a as usize, b as usize, ((self.vx, self.vy), NEAR2), &mut self.tl.edge_k);
    }

    fn fresh_enters(&mut self, lo: u32, hi: u32, r2: f32) {
        if lo >= hi || self.c.grid.row_buckets.fresh_k.is_empty() { return; }
        let (g, rb) = (self.c.grid, &self.c.grid.row_buckets);
        let (i0, i1) = (rb.fresh_k.partition_point(|&k| k < lo), rb.fresh_k.partition_point(|&k| k < hi));
        for i in i0..i1 {
            if !in_disc(rb.fresh_x[i], rb.fresh_y[i], self.vx, self.vy, r2) { continue; }
            let kk = rb.fresh_k[i] as usize;
            let (q, id, join) = (g.items[kk], g.gid[kk], g.join_tick[kk]);
            if q as usize != self.v && spawned_after(join, self.prev_t, self.delta) && !self.known(q as usize, id, join, false) {
                self.tl.enters.push(kk as u32);
            }
        }
    }

    fn chord_near(&mut self, gy: usize) {
        let (a, b, c, d) = spans(&self.c.grid.row_buckets, gy, self.vx, self.vy, NEAR, NEAR);
        if a >= d { return; }
        self.near_sliver(a, b);
        if b < c { self.push_span_cell(b, c); }
        self.near_sliver(c, d);
        self.fresh_enters(a, d, NEAR2);
    }

    fn survey_only_prev(&mut self, a: u32, b: u32) {
        if a >= b { return; }
        let (g, v, a8) = (self.c.grid, self.v, a as usize);
        let mut out = std::mem::take(&mut self.tl.edge_l); out.clear();
        only((&g.prev4_x, &g.prev4_y), a8, b as usize, ((self.pvx, self.pvy), AOI2), true, &mut out);
        for &kk in out.all() { if g.items[kk as usize] as usize != v { self.tl.leaves.push(g.gid[kk as usize]); } }
        self.tl.edge_l = out;
    }

    fn survey_only_not_prev(&mut self, a: u32, b: u32) {
        if a >= b { return; } let (g, v, a8) = (self.c.grid, self.v, a as usize);
        let mut out = std::mem::take(&mut self.tl.edge_l); out.clear();
        only((&g.prev4_x, &g.prev4_y), a8, b as usize, ((self.pvx, self.pvy), AOI2), false, &mut out);
        for &kk in out.all() {
            let (q, id, join) = (g.items[kk as usize], g.gid[kk as usize], g.join_tick[kk as usize]);
            if q as usize != v && (!spawned_after(join, self.prev_t, self.delta)
                || !entered_near(self.c, v, q as usize, id, join, self.tick))
            { self.tl.enters.push(kk); }
        }
        self.tl.edge_l = out;
    }

    fn survey_both(&mut self, a: u32, b: u32) {
        if a >= b { return; } let (g, v, a8) = (self.c.grid, self.v, a as usize);
        let mut e = std::mem::take(&mut self.tl.edge_e); e.clear();
        let mut l = std::mem::take(&mut self.tl.edge_l); l.clear();
        both((&g.px, &g.py), (&g.prev4_x, &g.prev4_y), a8, b as usize, ((self.vx, self.vy), AOI2), ((self.pvx, self.pvy), AOI2), &mut self.tl.edge_k, &mut e, &mut l);
        for &kk in l.all() { if g.items[kk as usize] as usize != v { self.tl.leaves.push(g.gid[kk as usize]); } }
        for &kk in e.all() {
            let (q, id, join) = (g.items[kk as usize], g.gid[kk as usize], g.join_tick[kk as usize]);
            if q as usize != v && (!spawned_after(join, self.prev_t, self.delta) || !entered_near(self.c, v, q as usize, id, join, self.tick)) { self.tl.enters.push(kk); }
        }
        self.tl.edge_e = e; self.tl.edge_l = l;
    }

    fn chord_survey(&mut self, gy: usize) {
        let rb = &self.c.grid.row_buckets;
        let ((a, b, c, d), (fa, sa, sb, fb)) = (spans(rb, gy, self.vx, self.vy, AOI, AOI), spans(rb, gy, self.pvx, self.pvy, AOI + MOVED, AOI - MOVED));
        if a == d { self.survey_only_prev(fa, fb); return; }
        self.survey_only_prev(fa, a.min(fb));
        self.survey_both(a, b);
        self.survey_only_not_prev(b, c.min(sa));
        if b < c { self.push_span_cell(b, c); }
        self.survey_only_not_prev(b.max(sb), c);
        self.fresh_enters(b.max(sa), c.min(sb), AOI2);
        self.survey_both(c, d);
        self.survey_only_prev(d.max(fa), fb);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::game::tests::{ctx_of, peer};
    use std::sync::Arc;
    use tide::map::TerrainMap;

    #[test]
    fn parse_aoi_mode_table() {
        assert_eq!(parse_aoi_mode(None), AoiMode::Chord);
        assert_eq!(parse_aoi_mode(Some("cells")), AoiMode::Cells);
        assert_eq!(parse_aoi_mode(Some("CELLS")), AoiMode::Cells);
        assert_eq!(parse_aoi_mode(Some("bad")), AoiMode::Chord);
        assert_eq!(parse_aoi_mode(Some("  Cells\t")), AoiMode::Cells);
        assert_eq!(parse_aoi_mode(Some("chord")), AoiMode::Chord);
        assert_eq!(parse_aoi_mode(Some("  CHORD\t")), AoiMode::Chord);
        assert_eq!(parse_aoi_mode(Some("row_buckets")), AoiMode::Chord);
        assert_eq!(parse_aoi_mode(Some("  Row_Buckets\t")), AoiMode::Chord);
    }

    fn result_of(w: &World, n: u32, tl: &Tl) -> (u32, Vec<u32>, Vec<u32>, Vec<u32>, Vec<(u32, (i8, i8))>) {
        let mut enters: Vec<u32> = tl.enters.iter().map(|&k| w.grid.gid[k as usize]).collect(); enters.sort_unstable();
        let mut leaves = tl.leaves.clone(); leaves.sort_unstable();
        let mut states: Vec<u32> = tl.state_spans.iter().flat_map(|&(a, b)| (a..b).map(|k| w.grid.gid[k as usize])).chain(tl.edge_k.all().iter().map(|&k| w.grid.gid[k as usize])).collect(); states.sort_unstable();
        let mut bobs = tl.bobs.clone(); bobs.sort_by_key(|&(id, bb)| (id, bb.0, bb.1));
        (n, enters, leaves, states, bobs)
    }

    fn fresh_view(saved: (u8, u32, f32, f32)) -> View {
        View { phase: saved.0, last_survey_tick: saved.1, last_survey_x: saved.2, last_survey_y: saved.3, out: Vec::new(), events: Vec::new(), rel: Default::default(), urgent_use: false }
    }

    /// Differential proof vs `cells`: 2,000 uniform + 400-player
    /// hotspot row, boundaries, joins/chats/bobbers/teleports, 8 ticks.
    #[test]
    fn matches_reference_aoi_exact() {
        let mut w = World::new_seeded(7, TerrainMap::open());
        w.udp = true;
        let mut all: Vec<usize> = Vec::new();
        let mut seed = 0x1234_5678_9abc_def0u64;
        let mut rnd = move || { seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); (seed >> 33) as u32 };
        fn spawn(w: &mut World, all: &mut Vec<usize>, conn: u32, x: f32, y: f32) { let s = w.alive.len(); w.add_player(conn, peer(), "p"); w.xs[s] = x; w.ys[s] = y; all.push(s); }
        for i in 0..2000 { spawn(&mut w, &mut all, 10000 + i, (rnd() % 10000) as f32, (rnd() % 10000) as f32); }
        for i in 0..400u32 { spawn(&mut w, &mut all, 20000 + i, 4500.0 + (i % 250) as f32 * 4.0, 5000.0 + (i % 10) as f32); } // hotspot row gy=200
        w.xs[all[0]] = 5000.0; w.ys[all[0]] = 5000.0;
        for (s, dx, dy) in [(all[1], 150.0, 0.0), (all[2], 90.0, 120.0), (all[3], 50.0, 0.0), (all[4], 30.0, 40.0), (all[5], 151.0, 0.0)] { w.xs[s] = 5000.0 + dx; w.ys[s] = 5000.0 + dy; }
        let bcast = Arc::new(Vec::new());
        for t in 0..8u32 {
            assert_eq!(w.tick, t);
            if t > 0 {
                for &s in all.iter().take(60) { if w.alive[s] { w.xs[s] = (w.xs[s] + 217.0) % 10000.0; w.ys[s] = (w.ys[s] + 389.0) % 10000.0; } }
                for &s in all.iter().step_by(97) { if w.alive[s] { w.bob[s] = if t % 2 == 0 { (2, 1) } else { (0, 0) }; w.states[s] ^= 1; } }
                w.chats.push("hi".into());
                for &s in all.iter().step_by(211) { if w.alive[s] { w.chat_idx[s] = 0; } }
                for k in 0..5 { let s = all[100 + (t as usize) * 10 + k]; if w.alive[s] { w.remove_player(s); } }
                for k in 0..3u32 {
                    let conn = 90000 + t * 10 + k;
                    w.add_player(conn, peer(), "j");
                    let s = *w.conn_slot.get(&conn).unwrap();
                    w.xs[s] = 4900.0 + (k as f32) * 60.0; w.ys[s] = 5010.0;
                    all.push(s);
                }
            }
            // Baseline: Cells grid + Cells scan (restore prev_states so the
            // second encode sees the same state-change flags).
            let prev_states = w.prev_states.clone();
            w.encode_and_grid_mode(AoiMode::Cells);
            let mut base = Vec::new();
            if t == 0 { assert!(w.grid.dirty.windows(2).all(|p| p[0] < p[1]), "dirty ascending (gy, cx)"); }
            for &v in &all {
                if !w.alive[v] { continue; }
                let saved = (w.views[v].phase, w.views[v].last_survey_tick, w.views[v].last_survey_x, w.views[v].last_survey_y);
                let (mut view, mut tl) = (fresh_view(saved), Tl::default());
                let n = super::super::aoi::build_view_with_mode(v, &mut view, &ctx_of(&w, &bcast), &mut tl, AoiMode::Cells);
                w.views[v] = view;
                base.push((v, saved, result_of(&w, n, &tl)));
            }
            // Adaptive Chord grid + Chord scan, with `grid.cells` wiped stale.
            w.prev_states = prev_states;
            w.encode_and_grid_mode(AoiMode::Chord);
            w.grid.cells.fill(CellMeta::default());
            if t == 0 {
                let rb = &w.grid.row_buckets;
                assert_eq!(rb.rows.len(), GRID);
                assert_eq!(rb.row_off[GRID], w.grid.items.len() as u32);
                assert_eq!(*rb.start.last().unwrap(), w.grid.items.len() as u32);
                assert!(rb.row_off.windows(2).all(|p| p[0] <= p[1]), "row offsets monotonic");
            }
            for (v, saved, expect) in base {
                let (mut view, mut tl) = (fresh_view(saved), Tl::default());
                let n = super::super::aoi::build_view_with_mode(v, &mut view, &ctx_of(&w, &bcast), &mut tl, AoiMode::Chord);
                assert_eq!(result_of(&w, n, &tl), expect, "tick {t} viewer {v} chord diverge from cells");
            }
            w.end_tick();
        }
    }

    #[test]
    fn quiet_fallback_disjoint_ranges_same_loose_bucket_once() {
        let mut w = World::new_seeded(1, TerrainMap::open());
        w.udp = true; w.tick = 4;
        w.add_player(1, peer(), "v"); w.add_player(2, peer(), "t");
        let (v, q) = (0usize, 1usize);
        w.xs[v] = 112.5; w.ys[v] = 174.8; w.xs[q] = 112.5; w.ys[q] = 24.9;
        w.views[v].phase = 0; w.views[v].last_survey_tick = 1; // tick 4: delta=3 fallback survey
        w.views[v].last_survey_x = 212.5; w.views[v].last_survey_y = 189.8;
        let bcast = Arc::new(Vec::new());
        let saved = (0u8, 1u32, 212.5f32, 189.8f32);
        let run = |w: &mut World, mode| {
            let (mut view, mut tl) = (fresh_view(saved), Tl::default());
            let n = super::super::aoi::build_view_with_mode(v, &mut view, &ctx_of(w, &bcast), &mut tl, mode);
            result_of(w, n, &tl)
        };
        let prev_states = w.prev_states.clone();
        w.encode_and_grid_mode(AoiMode::Cells);
        let expect = run(&mut w, AoiMode::Cells);
        w.prev_states = prev_states;
        w.encode_and_grid_mode(AoiMode::Chord);
        let got = run(&mut w, AoiMode::Chord);
        assert_eq!(got, expect, "quiet fallback must match cells");
        assert_eq!((got.1, got.3), (vec![w.ids[q]], vec![w.ids[q]]), "enters/states once");
        assert!(got.2.is_empty(), "no duplicate leaves");
    }
}
