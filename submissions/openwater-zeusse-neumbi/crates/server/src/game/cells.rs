//! Per-cell classification scans for `build_view` (Phase 2.4):
//! SKIP / INSIDE_BOTH / INSIDE_NOW / INSIDE_NEAR bulk spans and the
//! LEAVE_RING / perimeter per-entity loops, over grid-order slices.

use super::aoi::Viewer;
use super::history::*;
use super::types::*;

impl<'a> Viewer<'a> {
    pub(super) fn cell_first(&mut self, cx: usize, gy: usize) {
        let g = self.c.grid;
        let cell = gy * GRID + cx;
        let (xlo, ylo) = (cx as f32 * CELL, gy as f32 * CELL);
        if box_near2(xlo, xlo + CELL, ylo, ylo + CELL, self.vx, self.vy) > AOI2 {
            return;
        }
        let meta = &g.cells[cell];
        let (a, len) = (meta.off, meta.len);
        let b = a + len;
        if box_far2(xlo, xlo + CELL, ylo, ylo + CELL, self.vx, self.vy) <= AOI2 && g.cell_fl[cell] & FL_BOB == 0 {
            for &q in &g.items[a as usize..b as usize] {
                if q as usize != self.v {
                    self.tl.enters.push(q);
                }
            }
            self.push_span_cell(a, b);
            return;
        }
        // SAFETY: every grid-order array has length nalive and
        // [a, b) is a cell range within it (encode_and_grid invariant).
        for (i, &q) in g.items[a as usize..b as usize].iter().enumerate() {
            if q as usize == self.v {
                continue;
            }
            let k = a + i as u32;
            let kk = k as usize;
            unsafe {
                if in_disc(*g.px.get_unchecked(kk), *g.py.get_unchecked(kk), self.vx, self.vy, AOI2) {
                    self.tl.enters.push(q);
                    self.push_span(k, k + 1);
                    self.bobber(*g.fl.get_unchecked(kk), q as usize, *g.gid.get_unchecked(kk));
                }
            }
        }
    }

    pub(super) fn cell_near(&mut self, cx: usize, gy: usize) {
        let g = self.c.grid;
        let cell = gy * GRID + cx;
        let (xlo, ylo) = (cx as f32 * CELL, gy as f32 * CELL);
        if box_near2(xlo, xlo + CELL, ylo, ylo + CELL, self.vx, self.vy) > NEAR2 {
            return;
        }
        let meta = &g.cells[cell];
        let (a, len) = (meta.off, meta.len);
        let b = a + len;
        // INSIDE_NEAR bulk copy: every entity is within NEAR now and
        // spawned no later than the last survey (hence known). The
        // FL_BOBCHANGED guard keeps bobber updates lossless.
        if box_far2(xlo, xlo + CELL, ylo, ylo + CELL, self.vx, self.vy) <= NEAR2
            && !spawned_after(g.cell_max_join[cell], self.prev_t, self.delta)
            && g.cell_fl[cell] & FL_BOBCHANGED == 0
            && (!self.bob_always || g.cell_fl[cell] & FL_BOB == 0)
        {
            self.push_span_cell(a, b);
            return;
        }
        let (a8, b8) = (a as usize, b as usize);
        // SAFETY: equal-length grid-order slices (see cell_first).
        for (i, &q) in g.items[a8..b8].iter().enumerate() {
            let kk = a8 + i;
            unsafe {
                let dx = *g.px.get_unchecked(kk) - self.vx;
                let dy = *g.py.get_unchecked(kk) - self.vy;
                if dx * dx + dy * dy <= NEAR2 {
                    self.near_ent(a + i as u32, q, *g.gid.get_unchecked(kk), *g.fl.get_unchecked(kk), *g.join_tick.get_unchecked(kk));
                }
            }
        }
    }

    pub(super) fn cell_survey(&mut self, cx: usize, gy: usize) {
        let g = self.c.grid;
        let cell = gy * GRID + cx;
        let (xlo, ylo) = (cx as f32 * CELL, gy as f32 * CELL);
        let near_now2 = box_near2(xlo, xlo + CELL, ylo, ylo + CELL, self.vx, self.vy);
        let fast_prev = self.delta == 4 && self.tick >= 4;
        let mut prev_skip = if fast_prev {
            let ab = g.cell_prev4_aabb[cell];
            box_near2(ab[0], ab[1], ab[2], ab[3], self.pvx, self.pvy) > AOI2
        } else {
            let leave_r = AOI + 5.0 * self.delta as f32;
            box_near2(xlo, xlo + CELL, ylo, ylo + CELL, self.pvx, self.pvy) > leave_r * leave_r
        };
        if fast_prev && self.window_chat && prev_skip {
            // Chat-introduced entities may be owed a LEAVE even though
            // their prev4 position was outside AOI at prev_t: their
            // current cell can still be within leave_r of pv (they
            // were within 150 of the viewer at the chat tick).
            let leave_r = AOI + 5.0 * self.delta as f32;
            prev_skip = box_near2(xlo, xlo + CELL, ylo, ylo + CELL, self.pvx, self.pvy) > leave_r * leave_r;
        }
        if near_now2 > AOI2 && prev_skip {
            return; // SKIP: nobody in now, nobody was in at prev_t
        }
        let meta = &g.cells[cell];
        let (a, len) = (meta.off, meta.len);
        let b = a + len;
        let far_now2 = box_far2(xlo, xlo + CELL, ylo, ylo + CELL, self.vx, self.vy);
        if fast_prev && far_now2 <= AOI2 && !spawned_after(g.cell_max_join[cell], self.prev_t, self.delta) && g.cell_fl[cell] & FL_BOB == 0 {
            let ab = g.cell_prev4_aabb[cell];
            if box_far2(ab[0], ab[1], ab[2], ab[3], self.pvx, self.pvy) <= AOI2 {
                self.push_span_cell(a, b); // INSIDE_BOTH bulk memcpy
                return;
            }
        }
        let (a8, b8) = (a as usize, b as usize);
        if far_now2 <= AOI2 && !spawned_after(g.cell_max_join[cell], self.prev_t, self.delta) && g.cell_fl[cell] & FL_BOB == 0 {
            // INSIDE_NOW bulk span: every entity is in AOI now and
            // old-gen, so records copy in bulk; only the INFO check
            // (`!in_prev`, plus chat-introduced in chat windows)
            // needs the per-entity prev4 test.
            self.push_span_cell(a, b);
            // SAFETY: equal-length grid-order slices (see cell_first).
            for (i, &q) in g.items[a8..b8].iter().enumerate() {
                let kk = a8 + i;
                if q as usize == self.v {
                    continue;
                }
                unsafe {
                    let id = *g.gid.get_unchecked(kk);
                    let in_prev = if fast_prev {
                        *g.prev4_id.get_unchecked(kk) == id
                            && in_disc(*g.prev4_x.get_unchecked(kk), *g.prev4_y.get_unchecked(kk), self.pvx, self.pvy, AOI2)
                    } else {
                        self.in_prev_hist(q as usize, id)
                    };
                    if !in_prev && (!self.window_chat || !self.known(q as usize, id, *g.join_tick.get_unchecked(kk), false)) {
                        self.tl.enters.push(q);
                    }
                }
            }
            return;
        }
        if near_now2 > AOI2 {
            // LEAVE_RING: prev4 test only.
            // SAFETY: equal-length grid-order slices (see cell_first).
            if fast_prev && !self.window_chat && !spawned_after(g.cell_max_join[cell], self.prev_t, self.delta) {
                // Old-gen + no chats: known == in_prev exactly.
                if super::simd::level() > 0 && len >= 8 {
                    // Phase 2.6 LEAVE_ONLY vector path: non-FMA prev
                    // masks (bit-identical to scalar, see simd.rs);
                    // emits only for mask lanes, in lane order.
                    let (p4xs, p4ys) = (&g.prev4_x[a8..b8], &g.prev4_y[a8..b8]);
                    let (p4ids, gids) = (&g.prev4_id[a8..b8], &g.gid[a8..b8]);
                    let mut i = 0usize;
                    while i < p4xs.len() {
                        let (n, mut mp) = super::simd::mask_prev(&p4xs[i..], &p4ys[i..], &p4ids[i..], &gids[i..], self.pvx, self.pvy, AOI2);
                        while mp != 0 {
                            let bit = mp.trailing_zeros() as usize;
                            mp &= mp - 1;
                            let kk = a8 + i + bit;
                            let q = g.items[kk];
                            if q as usize != self.v {
                                self.tl.leaves.push(gids[i + bit]);
                            }
                        }
                        i += n;
                    }
                } else {
                    for (i, &q) in g.items[a8..b8].iter().enumerate() {
                        if q as usize == self.v {
                            continue;
                        }
                        let kk = a8 + i;
                        unsafe {
                            let id = *g.gid.get_unchecked(kk);
                            if *g.prev4_id.get_unchecked(kk) == id
                                && in_disc(*g.prev4_x.get_unchecked(kk), *g.prev4_y.get_unchecked(kk), self.pvx, self.pvy, AOI2)
                            {
                                self.tl.leaves.push(id);
                            }
                        }
                    }
                }
            } else if fast_prev {
                for (i, &q) in g.items[a8..b8].iter().enumerate() {
                    let kk = a8 + i;
                    unsafe {
                        let id = *g.gid.get_unchecked(kk);
                        let in_prev = *g.prev4_id.get_unchecked(kk) == id
                            && in_disc(*g.prev4_x.get_unchecked(kk), *g.prev4_y.get_unchecked(kk), self.pvx, self.pvy, AOI2);
                        self.survey_leave_ent(q, id, *g.join_tick.get_unchecked(kk), in_prev);
                    }
                }
            } else {
                for (i, &q) in g.items[a8..b8].iter().enumerate() {
                    let id = unsafe { *g.gid.get_unchecked(a8 + i) };
                    let join = unsafe { *g.join_tick.get_unchecked(a8 + i) };
                    self.survey_leave_ent(q, id, join, self.in_prev_hist(q as usize, id));
                }
            }
        } else if far_now2 <= AOI2 {
            // Inside now: prev4/INFO test only.
            // SAFETY: equal-length grid-order slices (see cell_first).
            if fast_prev {
                for (i, &q) in g.items[a8..b8].iter().enumerate() {
                    let kk = a8 + i;
                    unsafe {
                        let id = *g.gid.get_unchecked(kk);
                        let in_prev = *g.prev4_id.get_unchecked(kk) == id
                            && in_disc(*g.prev4_x.get_unchecked(kk), *g.prev4_y.get_unchecked(kk), self.pvx, self.pvy, AOI2);
                        self.survey_in_ent(a + i as u32, q, id, *g.fl.get_unchecked(kk), *g.join_tick.get_unchecked(kk), in_prev);
                    }
                }
            } else {
                for (i, &q) in g.items[a8..b8].iter().enumerate() {
                    let kk = a8 + i;
                    unsafe {
                        let id = *g.gid.get_unchecked(kk);
                        let fl = *g.fl.get_unchecked(kk);
                        let join = *g.join_tick.get_unchecked(kk);
                        self.survey_in_ent(a + i as u32, q, id, fl, join, self.in_prev_hist(q as usize, id));
                    }
                }
            }
        } else {
            // PARTIAL_PERIMETER: exact both-disc test.
            // SAFETY: equal-length grid-order slices (see cell_first).
            if fast_prev {
                if super::simd::level() > 0 && len >= 8 && !self.window_chat {
                    // Phase 2.6 PARTIAL_PERIMETER vector path: both-disc
                    // masks computed 8/16 lanes at a time (non-FMA,
                    // bit-identical to scalar); per-lane emit logic is
                    // exactly the scalar loop's, driven by mask bits.
                    // `!window_chat` is load-bearing: a chat-introduced
                    // entity can sit outside BOTH discs yet still be
                    // owed a LEAVE via `chat_introduced` in the scalar
                    // `survey_leave_ent` — mask-union lanes would skip
                    // it, so chat windows take the scalar loop (as the
                    // LEAVE_ONLY branch above already does).
                    let (pxs, pys) = (&g.px[a8..b8], &g.py[a8..b8]);
                    let (p4xs, p4ys) = (&g.prev4_x[a8..b8], &g.prev4_y[a8..b8]);
                    let (p4ids, gids) = (&g.prev4_id[a8..b8], &g.gid[a8..b8]);
                    let mut i = 0usize;
                    while i < pxs.len() {
                        let (n, mn, mp) =
                            super::simd::masks_both(&pxs[i..], &pys[i..], &p4xs[i..], &p4ys[i..], &p4ids[i..], &gids[i..], self.vx, self.vy, self.pvx, self.pvy, AOI2);
                        let mut todo = mn | mp;
                        while todo != 0 {
                            let bit = todo.trailing_zeros() as usize;
                            todo &= todo - 1;
                            let kk = a8 + i + bit;
                            let q = g.items[kk];
                            let id = gids[i + bit];
                            let (fl, join) = unsafe { (*g.fl.get_unchecked(kk), *g.join_tick.get_unchecked(kk)) };
                            if (mn >> bit) & 1 == 1 {
                                self.survey_in_ent(a + (i + bit) as u32, q, id, fl, join, (mp >> bit) & 1 == 1);
                            } else {
                                self.survey_leave_ent(q, id, join, true);
                            }
                        }
                        i += n;
                    }
                } else {
                    for (i, &q) in g.items[a8..b8].iter().enumerate() {
                        let kk = a8 + i;
                        unsafe {
                            let id = *g.gid.get_unchecked(kk);
                            let in_now = in_disc(*g.px.get_unchecked(kk), *g.py.get_unchecked(kk), self.vx, self.vy, AOI2);
                            let in_prev = *g.prev4_id.get_unchecked(kk) == id
                                && in_disc(*g.prev4_x.get_unchecked(kk), *g.prev4_y.get_unchecked(kk), self.pvx, self.pvy, AOI2);
                            if in_now {
                                self.survey_in_ent(a + i as u32, q, id, *g.fl.get_unchecked(kk), *g.join_tick.get_unchecked(kk), in_prev);
                            } else {
                                self.survey_leave_ent(q, id, *g.join_tick.get_unchecked(kk), in_prev);
                            }
                        }
                    }
                }
            } else {
                for (i, &q) in g.items[a8..b8].iter().enumerate() {
                    let kk = a8 + i;
                    unsafe {
                        let id = *g.gid.get_unchecked(kk);
                        let join = *g.join_tick.get_unchecked(kk);
                        let in_prev = self.in_prev_hist(q as usize, id);
                        if in_disc(*g.px.get_unchecked(kk), *g.py.get_unchecked(kk), self.vx, self.vy, AOI2) {
                            self.survey_in_ent(a + i as u32, q, id, *g.fl.get_unchecked(kk), join, in_prev);
                        } else {
                            self.survey_leave_ent(q, id, join, in_prev);
                        }
                    }
                }
            }
        }
    }

}
