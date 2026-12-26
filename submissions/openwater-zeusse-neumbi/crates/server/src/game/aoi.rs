//! AOI fan-out: true zero-set `prev4` temporal-coherence scan
//! (`build_view`, Phase 2.3) with per-cell classification and
//! grid-order span emission (Phase 2.4).
//!
//! No per-viewer visibility set exists: all INFO/LEAVE decisions are
//! recomputed from the 8-tick history ring, grid-order `prev4`
//! arrays, per-cell spawn/AABB metadata, disconnect tombstones, and
//! chat snapshots (see `history.rs` for the proofs). Output is
//! collected in thread-local `Tl` spans/lists; STATE records stream
//! from those spans into the Packer exactly once (UDP) or are copied
//! into `view.out` (TCP fallback). Hot loops iterate zipped slices
//! (no bounds checks) over the cell's grid-order range.

use super::history::*;
use super::row_buckets::{AoiMode, aoi_mode};
use super::types::*;

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Mode {
    First,
    Near,
    Survey,
}

pub(super) struct Viewer<'a> {
    pub(super) c: &'a FanCtx<'a>,
    pub(super) tl: &'a mut Tl,
    pub(super) v: usize,
    pub(super) tick: u32,
    pub(super) vx: f32,
    pub(super) vy: f32,
    pub(super) mode: Mode,
    pub(super) prev_t: u32, // last survey tick (unused on First)
    pub(super) pvx: f32,
    pub(super) pvy: f32,
    pub(super) delta: u32, // tick - prev_t (0 on First)
    pub(super) self_k: u32,
    pub(super) nsent: u32,
    pub(super) bob_always: bool, // TIDE_BOBBER_GATE=0: bobber on every STATE send
    /// Any chat snapshot in `(prev_t, tick)` within this viewer's AOI?
    /// Only survey paths read it; when false, `chat_introduced` is false
    /// for every candidate, so `known == in_prev` on the fast paths.
    pub(super) window_chat: bool,
}

impl<'a> Viewer<'a> {
    #[inline]
    pub(super) fn push_span(&mut self, a: u32, b: u32) {
        if a >= b {
            return;
        }
        self.nsent += b - a;
        if let Some(last) = self.tl.state_spans.last_mut() {
            if last.1 == a {
                last.1 = b;
                return;
            }
        }
        self.tl.state_spans.push((a, b));
    }

    /// Whole-cell span, split around the viewer's own record.
    #[inline]
    pub(super) fn push_span_cell(&mut self, a: u32, b: u32) {
        let sk = self.self_k;
        if sk >= a && sk < b {
            self.push_span(a, sk);
            self.push_span(sk + 1, b);
        } else {
            self.push_span(a, b);
        }
    }

    #[inline(always)]
    pub(super) fn bobber(&mut self, fl: u8, q: usize, id: u32) {
        if fl & FL_BOB != 0 {
            self.tl.bobs.push((id, self.c.bob[q]));
        }
    }

    /// `in_prev` via the history ring (survey delta < 4, and chat).
    #[inline]
    pub(super) fn in_prev_hist(&self, q: usize, id: u32) -> bool {
        let m = self.prev_t as usize & HIST_MASK;
        self.c.hist_id[m][q] == id && in_disc(self.c.hist_x[m][q], self.c.hist_y[m][q], self.pvx, self.pvy, AOI2)
    }

    #[inline(always)]
    pub(super) fn known(&self, q: usize, id: u32, join: u32, in_prev: bool) -> bool {
        if in_prev {
            return true;
        }
        alive_known(self.c, self.v, q, id, join, self.prev_t, self.tick, false)
    }

    /// Near-tick candidate already tested within NEAR by the caller.
    #[inline(always)]
    pub(super) fn near_ent(&mut self, k: u32, q: u32, id: u32, fl: u8, join: u32) {
        if q as usize == self.v {
            return;
        }
        // Old-gen candidates were inside AOI at prev_t (proof in
        // history.rs); only fresh spawns can be unknown here.
        let known = if spawned_after(join, self.prev_t, self.delta) {
            entered_near(self.c, self.v, q as usize, id, join, self.tick)
                || chat_introduced(self.c, self.v, id, self.prev_t, self.tick)
        } else {
            true
        };
        if !known {
            self.tl.enters.push(k);
        }
        self.push_span(k, k + 1);
        if !known || self.bob_always || fl & FL_CHANGED != 0 {
            self.bobber(fl, q as usize, id);
        }
    }

    /// Survey candidate known to be `in_now` (cell fully inside AOI).
    #[inline(always)]
    pub(super) fn survey_in_hit(&mut self, k: u32, q: u32, id: u32, fl: u8, join: u32, in_prev: bool) {
        if q as usize == self.v {
            return;
        }
        if !self.known(q as usize, id, join, in_prev) {
            self.tl.enters.push(k);
        }
        self.bobber(fl, q as usize, id);
    }

    #[inline(always)]
    pub(super) fn survey_in_ent(&mut self, k: u32, q: u32, id: u32, fl: u8, join: u32, in_prev: bool) {
        if q as usize == self.v {
            return;
        }
        self.survey_in_hit(k, q, id, fl, join, in_prev);
        self.push_span(k, k + 1);
    }

    /// Survey candidate known to be outside AOI now (LEAVE ring).
    #[inline(always)]
    pub(super) fn survey_leave_ent(&mut self, q: u32, id: u32, join: u32, in_prev: bool) {
        if q as usize == self.v {
            return;
        }
        if self.known(q as usize, id, join, in_prev) {
            self.tl.leaves.push(id);
        }
    }

    /// Chat speakers within AOI (delivered the tick they were sent).
    fn chat(&mut self) {
        let g = self.c.grid;
        if !g.chat_speakers.is_empty() {
            let (cx0, _) = cell_xy((self.vx - AOI).max(0.0), 0.0);
            let (cx1, _) = cell_xy((self.vx + AOI).max(0.0), 0.0);
            let (_, cy0) = cell_xy(0.0, (self.vy - AOI).max(0.0));
            let (_, cy1) = cell_xy(0.0, (self.vy + AOI).max(0.0));
            let speakers = &g.chat_speakers[..];
            for cy in cy0..=cy1 {
                let lo = (cy * GRID + cx0) as u32;
                let hi = (cy * GRID + cx1) as u32;
                let start = speakers.partition_point(|s| s.3 < lo);
                let end = speakers.partition_point(|s| s.3 <= hi);
                for &(q, sx, sy, _) in &speakers[start..end] {
                    if q == self.v || !in_disc(sx, sy, self.vx, self.vy, AOI2) {
                        continue;
                    }
                    self.tl.chat_from.push(q as u32);
                    let id = self.c.ids[q];
                    let k = g.slot_to_grid[q] as usize;
                    // Was the speaker already known before this tick?
                    let known_before = match self.mode {
                        Mode::First => true,
                        Mode::Near => {
                            // Known at prev_t, near-entered since, or
                            // introduced by an earlier chat this window.
                            self.in_prev_hist(q, id)
                                || chat_introduced(self.c, self.v, id, self.prev_t, self.tick)
                                || (spawned_after(g.join_tick[k], self.prev_t, self.delta)
                                    && entered_near(self.c, self.v, q, id, g.join_tick[k], self.tick))
                        }
                        Mode::Survey => {
                            let in_prev = if self.delta == 4 {
                                g.prev4_id[k] == id && in_disc(g.prev4_x[k], g.prev4_y[k], self.pvx, self.pvy, AOI2)
                            } else {
                                self.in_prev_hist(q, id)
                            };
                            self.known(q, id, g.join_tick[k], in_prev)
                        }
                    };
                    // Did this tick's scan already emit the INFO?
                    let scanned = match self.mode {
                        Mode::First | Mode::Survey => true, // speaker is in_now here
                        Mode::Near => in_disc(sx, sy, self.vx, self.vy, NEAR2),
                    };
                    if !known_before && !scanned {
                        self.tl.enters.push(k as u32);
                        self.push_span(k as u32, k as u32 + 1);
                        self.bobber(g.fl[k], q, id);
                    }
                }
            }
        }
        if self.c.chat_idx[self.v] != NONE {
            self.tl.chat_from.push(self.v as u32);
        }
    }

    /// Disconnect tombstones in `(prev_t, tick]`: LEAVE iff visible.
    fn dead(&mut self) {
        for off in 1..=self.delta {
            let td = self.prev_t.wrapping_add(off);
            for dp in &self.c.dead_ring[td as usize & HIST_MASK] {
                if dead_was_known(self.c, self.v, dp, self.prev_t, self.pvx, self.pvy, td) {
                    self.tl.leaves.push(dp.id);
                }
            }
        }
    }
}

/// Build one viewer's tick; returns STATE records sent this tick.
pub fn build_view(v: usize, view: &mut View, c: &FanCtx, tl: &mut Tl) -> u32 {
    build_view_mode(v, view, c, tl, aoi_mode())
}

/// Test entry point: run one tick in an explicit AOI mode on the
/// exact same `World`/`Grid` (differential proof in `row_buckets`).
#[cfg(test)]
pub(super) fn build_view_with_mode(v: usize, view: &mut View, c: &FanCtx, tl: &mut Tl, mode: AoiMode) -> u32 {
    build_view_mode(v, view, c, tl, mode)
}

fn build_view_mode(v: usize, view: &mut View, c: &FanCtx, tl: &mut Tl, aoi_: AoiMode) -> u32 {
    let tick = c.tick;
    let (vx, vy) = (c.xs[v], c.ys[v]);
    tl.enters.clear();
    tl.leaves.clear();
    tl.chat_from.clear();
    tl.state_spans.clear();
    tl.bobs.clear();
    tl.edge_k.clear();
    tl.bob_buf.clear();
    view.out.clear();

    let g = c.grid;
    // `get_unchecked` loops below rely on every grid-order array
    // covering `items` (encode_and_grid invariant). The fields are
    // public, so validate here: a safe caller that shrinks an array
    // gets a panic, never UB.
    assert!(
        g.px.len() >= g.items.len() && g.py.len() >= g.items.len() && g.gid.len() >= g.items.len()
            && g.fl.len() >= g.items.len() && g.rec.len() >= g.items.len()
            && g.prev4_x.len() >= g.items.len() && g.prev4_y.len() >= g.items.len()
            && g.prev4_id.len() >= g.items.len() && g.join_tick.len() >= g.items.len()
            && g.slot_to_grid.len() > v,
        "build_view: grid payload arrays shorter than items"
    );
    let first = view.last_survey_tick == NONE;
    // Catch-up: a skipped survey tick (opt-in tick skip) makes the next
    // tick survey even off-phase, so delta grows by one (5) instead of
    // leaving the view stale until the next phase slot.
    let survey = first || (tick & 3) as u8 == view.phase || tick.wrapping_sub(view.last_survey_tick) >= SURVEY_EVERY;
    let mode = if first {
        Mode::First
    } else if survey {
        Mode::Survey
    } else {
        Mode::Near
    };
    let prev_t = if first { tick } else { view.last_survey_tick };
    let delta = if first { 0 } else { tick.wrapping_sub(prev_t) };
    debug_assert!(first || (1..HIST_LEN as u32).contains(&delta), "survey delta {delta} out of ring range");

    let mut vw = Viewer {
        c,
        tl,
        v,
        tick,
        vx,
        vy,
        mode,
        prev_t,
        pvx: view.last_survey_x,
        pvy: view.last_survey_y,
        delta,
        self_k: g.slot_to_grid[v],
        nsent: 0,
        bob_always: !bobber_gate(),
        window_chat: mode == Mode::Survey && chat_in_view_window(c, v, prev_t, tick),
    };

    if aoi_ == AoiMode::Chord {
        vw.scan_rows();
    } else {
    let (_xlo, _xhi, ylo, yhi) = match mode {
        Mode::First => (vx - AOI, vx + AOI, vy - AOI, vy + AOI),
        Mode::Near => (vx - NEAR, vx + NEAR, vy - NEAR, vy + NEAR),
        Mode::Survey => {
            let leave_r = AOI + 5.0 * delta as f32;
            (
                (vx - AOI).min(vw.pvx - leave_r),
                (vx + AOI).max(vw.pvx + leave_r),
                (vy - AOI).min(vw.pvy - leave_r),
                (vy + AOI).max(vw.pvy + leave_r),
            )
        }
    };
    let (_, cy0) = cell_xy(0.0, ylo.max(0.0));
    let (_, cy1) = cell_xy(0.0, yhi.max(0.0));
    // Disc-hugging row ranges: per row, only cells intersecting the
    // scan disc(s) are visited (no bbox-corner classification work).
    let row_range = |ccx: f32, ccy: f32, r: f32, gy: usize| -> (usize, usize) {
        let (ry0, ry1) = (gy as f32 * CELL, (gy + 1) as f32 * CELL);
        let dy = if ccy < ry0 { ry0 - ccy } else if ccy > ry1 { ccy - ry1 } else { 0.0 };
        if dy > r {
            return (1, 0); // empty sentinel (lo > hi); tangent rows included
        }
        let hw = (r * r - dy * dy).sqrt();
        // Pad one cell each side: f32 rounding must never shrink the
        // scan below the exact disc (a missed boundary INFO would be
        // papered over by the next survey's prev4 test).
        let lo = cell_xy((ccx - hw).max(0.0), 0.0).0.saturating_sub(1);
        let hi = (cell_xy((ccx + hw).max(0.0), 0.0).0 + 1).min(GRID - 1);
        (lo, hi)
    };
    for gy in cy0..=cy1 {
        let (r1, r2) = match mode {
            Mode::First => (row_range(vx, vy, AOI, gy), (1, 0)),
            Mode::Near => (row_range(vx, vy, NEAR, gy), (1, 0)),
            Mode::Survey => {
                let leave_r = AOI + 5.0 * delta as f32;
                (row_range(vx, vy, AOI, gy), row_range(vw.pvx, vw.pvy, leave_r, gy))
            }
        };
        let (lo, hi) = (r1.0.min(r2.0), r1.1.max(r2.1));
        for cx in lo..=hi {
            if !((cx >= r1.0 && cx <= r1.1) || (cx >= r2.0 && cx <= r2.1)) {
                continue;
            }
            let cell = gy * GRID + cx;
            if g.cells[cell].count(g.gen) == 0 {
                continue;
            }
            match mode {
                Mode::First => vw.cell_first(cx, gy),
                Mode::Near => vw.cell_near(cx, gy),
                Mode::Survey => vw.cell_survey(cx, gy),
            }
        }
    }
    }
    vw.chat();
    if mode == Mode::Survey {
        vw.dead();
    }
    let nsent = vw.nsent;
    let tl = vw.tl;

    if survey {
        view.last_survey_tick = tick;
        view.last_survey_x = vx;
        view.last_survey_y = vy;
    }
    super::ser::serialize(v, view, c, tl, tick, vx, vy);
    nsent
}
