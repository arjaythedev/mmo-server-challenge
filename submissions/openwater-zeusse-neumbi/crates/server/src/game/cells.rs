//! Per-cell classification scans for `build_view` (Phase 2.4):
//! SKIP / INSIDE_BOTH / INSIDE_NOW / INSIDE_NEAR bulk spans and the
//! LEAVE_RING / perimeter per-entity loops, over grid-order slices.

use super::aoi::Viewer;
use super::history::*;
use super::types::*;

impl<'a> Viewer<'a> {
    pub(super) fn bucket_first(&mut self, a: u32, b: u32, bx0: f32, bx1: f32, ry0: f32, ry1: f32, fl: u8) {
        let g = self.c.grid;
        if box_near2(bx0, bx1, ry0, ry1, self.vx, self.vy) > AOI2 {
            return;
        }
        if box_far2(bx0, bx1, ry0, ry1, self.vx, self.vy) <= AOI2 && fl & FL_BOB == 0 {
            for k in a as usize..b as usize {
                if g.items[k] as usize != self.v {
                    self.tl.enters.push(k as u32);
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
                    self.tl.enters.push(k);
                    self.push_span(k, k + 1);
                    self.bobber(*g.fl.get_unchecked(kk), q as usize, *g.gid.get_unchecked(kk));
                }
            }
        }
    }

    pub(super) fn cell_first(&mut self, cx: usize, gy: usize) {
        let g = self.c.grid;
        let cell = gy * GRID + cx;
        let meta = &g.cells[cell];
        self.bucket_first(meta.off, meta.off + meta.len, cx as f32 * CELL, (cx + 1) as f32 * CELL, gy as f32 * CELL, (gy + 1) as f32 * CELL, g.cell_fl[cell]);
    }

    pub(super) fn bucket_near(&mut self, a: u32, b: u32, bx0: f32, bx1: f32, ry0: f32, ry1: f32, mj: u32, fl: u8) {
        let g = self.c.grid;
        if box_near2(bx0, bx1, ry0, ry1, self.vx, self.vy) > NEAR2 {
            return;
        }
        // INSIDE_NEAR bulk copy: every entity is within NEAR now and
        // spawned no later than the last survey (hence known). The
        // FL_BOBCHANGED guard keeps bobber updates lossless.
        if box_far2(bx0, bx1, ry0, ry1, self.vx, self.vy) <= NEAR2
            && !spawned_after(mj, self.prev_t, self.delta)
            && fl & FL_BOBCHANGED == 0
            && (!self.bob_always || fl & FL_BOB == 0)
        {
            self.push_span_cell(a, b);
            return;
        }
        let (a8, b8) = (a as usize, b as usize);
        // Hoisted near scan (old-gen, no bobber-change): known lanes only, no bobber frame can fire.
        if !spawned_after(mj, self.prev_t, self.delta) && fl & FL_BOBCHANGED == 0 && (!self.bob_always || fl & FL_BOB == 0) {
            super::simd::for_each_disc_mask(&g.px[a8..b8], &g.py[a8..b8], self.vx, self.vy, NEAR2, |off, len, mask| {
                if mask == 0 { return; }
                if mask == (1u32 << len) - 1 { self.push_span_cell(a + off as u32, a + (off + len) as u32); return; }
                let mut m = mask; while m != 0 { let bit = m.trailing_zeros() as usize; m &= m - 1; let kk = a8 + off + bit; if g.items[kk] as usize != self.v { self.push_span(kk as u32, kk as u32 + 1); } }
            });
            return;
        }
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

    pub(super) fn cell_near(&mut self, cx: usize, gy: usize) {
        let g = self.c.grid;
        let cell = gy * GRID + cx;
        let meta = &g.cells[cell];
        self.bucket_near(meta.off, meta.off + meta.len, cx as f32 * CELL, (cx + 1) as f32 * CELL, gy as f32 * CELL, (gy + 1) as f32 * CELL, g.cell_max_join[cell], g.cell_fl[cell]);
    }

    pub(super) fn bucket_survey(&mut self, a: u32, b: u32, bx0: f32, bx1: f32, ry0: f32, ry1: f32, mj: u32, fl: u8, ab: [f32; 4]) {
        let g = self.c.grid;
        let near_now2 = box_near2(bx0, bx1, ry0, ry1, self.vx, self.vy);
        let fast_prev = self.delta == 4 && self.tick >= 4;
        let mut prev_skip = if fast_prev {
            box_near2(ab[0], ab[1], ab[2], ab[3], self.pvx, self.pvy) > AOI2
        } else {
            let leave_r = AOI + 5.0 * self.delta as f32;
            box_near2(bx0, bx1, ry0, ry1, self.pvx, self.pvy) > leave_r * leave_r
        };
        if fast_prev && self.window_chat && prev_skip {
            // Chat-introduced entities may be owed a LEAVE even though
            // their prev4 position was outside AOI at prev_t: their
            // current cell can still be within leave_r of pv (they
            // were within 150 of the viewer at the chat tick).
            let leave_r = AOI + 5.0 * self.delta as f32;
            prev_skip = box_near2(bx0, bx1, ry0, ry1, self.pvx, self.pvy) > leave_r * leave_r;
        }
        if near_now2 > AOI2 && prev_skip {
            return; // SKIP: nobody in now, nobody was in at prev_t
        }
        let far_now2 = box_far2(bx0, bx1, ry0, ry1, self.vx, self.vy);
        if fast_prev && far_now2 <= AOI2 && !spawned_after(mj, self.prev_t, self.delta) && fl & FL_BOB == 0 {
            if box_far2(ab[0], ab[1], ab[2], ab[3], self.pvx, self.pvy) <= AOI2 {
                self.push_span_cell(a, b); // INSIDE_BOTH bulk memcpy
                return;
            }
        }
        let (a8, b8) = (a as usize, b as usize);
        if far_now2 <= AOI2 && !spawned_after(mj, self.prev_t, self.delta) && fl & FL_BOB == 0 {
            // INSIDE_NOW bulk span: every entity is in AOI now and
            // old-gen, so records copy in bulk; only the INFO check
            // (`!in_prev`, plus chat-introduced in chat windows)
            // needs the per-entity prev4 test.
            self.push_span_cell(a, b);
            if fast_prev && !self.window_chat {
                // Hoisted prev-disc scan: `!in_prev` lanes are the rare new entrants.
                super::simd::for_each_disc_mask(&g.prev4_x[a8..b8], &g.prev4_y[a8..b8], self.pvx, self.pvy, AOI2, |off, len, mask| {
                    let mut m = (!mask) & ((1u32 << len) - 1); while m != 0 { let bit = m.trailing_zeros() as usize; m &= m - 1; let kk = a8 + off + bit; let q = g.items[kk]; if q as usize != self.v { self.tl.enters.push(kk as u32); } }
                });
                return;
            }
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
                        self.tl.enters.push(kk as u32);
                    }
                }
            }
            return;
        }
        if near_now2 > AOI2 {
            // LEAVE_RING: prev4 test only.
            // SAFETY: equal-length grid-order slices (see cell_first).
            if fast_prev && !self.window_chat && !spawned_after(mj, self.prev_t, self.delta) {
                // Old-gen + no chats: known == in_prev; mask lanes are the owed LEAVEs.
                super::simd::for_each_disc_mask(&g.prev4_x[a8..b8], &g.prev4_y[a8..b8], self.pvx, self.pvy, AOI2, |off, _len, mask| {
                    let mut m = mask; while m != 0 { let bit = m.trailing_zeros() as usize; m &= m - 1; let kk = a8 + off + bit; let q = g.items[kk]; if q as usize != self.v { self.tl.leaves.push(g.gid[kk]); } }
                });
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
                if !self.window_chat {
                    // Hoisted both-disc scan; per-lane emit logic is the
                    // scalar loop's, driven by mask bits. `!window_chat` is
                    // load-bearing (chat-introduced LEAVEs outside both discs).
                    super::simd::for_each_both_mask(&g.px[a8..b8], &g.py[a8..b8], &g.prev4_x[a8..b8], &g.prev4_y[a8..b8], self.vx, self.vy, self.pvx, self.pvy, AOI2, |off, len, mn, mp| {
                        if mn == 0 && mp == 0 { return; }
                        if mn == (1u32 << len) - 1 && !spawned_after(mj, self.prev_t, self.delta) && fl & FL_BOB == 0 {
                            // Full-now chunk, old-gen, no bobbers: known
                            // == in_prev, so one span + `mn & !mp` enters.
                            self.push_span_cell(a + off as u32, a + (off + len) as u32);
                            let mut m = mn & !mp; while m != 0 { let bit = m.trailing_zeros() as usize; m &= m - 1; let kk = a8 + off + bit; let q = g.items[kk]; if q as usize != self.v { self.tl.enters.push(kk as u32); } }
                            return;
                        }
                        let mut todo = mn | mp;
                        while todo != 0 {
                            let bit = todo.trailing_zeros() as usize;
                            todo &= todo - 1;
                            let kk = a8 + off + bit;
                            let q = g.items[kk];
                            let id = g.gid[kk];
                            let (fl, join) = unsafe { (*g.fl.get_unchecked(kk), *g.join_tick.get_unchecked(kk)) };
                            if (mn >> bit) & 1 == 1 {
                                self.survey_in_ent(a + (off + bit) as u32, q, id, fl, join, (mp >> bit) & 1 == 1);
                            } else {
                                self.survey_leave_ent(q, id, join, true);
                            }
                        }
                    });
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

    pub(super) fn cell_survey(&mut self, cx: usize, gy: usize) {
        let g = self.c.grid;
        let cell = gy * GRID + cx;
        let meta = &g.cells[cell];
        self.bucket_survey(meta.off, meta.off + meta.len, cx as f32 * CELL, (cx + 1) as f32 * CELL, gy as f32 * CELL, (gy + 1) as f32 * CELL, g.cell_max_join[cell], g.cell_fl[cell], g.cell_prev4_aabb[cell]);
    }
}
