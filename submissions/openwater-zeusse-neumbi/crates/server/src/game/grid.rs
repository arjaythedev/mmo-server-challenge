//! Spatial grid rebuild (Phase 2.2): dirty-cell counting sort plus one
//! fused pass that fills every grid-order payload array (`px`, `py`,
//! `gid`, `fl`, `rec`) indexed directly by grid order `k`, so
//! `build_view` reads `&g.rec[k]` sequentially instead of gathering
//! `world.recs[slot]` randomly; `slot_to_grid` is filled during scatter.
//!
//! Phase 2.3/2.4 additions: the per-slot 8-tick history row for this
//! tick is written first (positions after movement), the fused pass
//! also fills grid-order `prev4_*`/`join_tick`, and the scatter pass
//! maintains per-cell `max_join`/`cell_fl`/prev4-AABB used by the
//! cell-classification fast paths in `aoi.rs`.
//!
//! Only occupied cells are touched (`O(occupied)`, not 160,000):
//! per-cell metadata (`len`/`off`/`cursor`/`gen`, packed in `CellMeta`
//! so one cache line serves count+prefix+scatter for a cell) uses a
//! generation tag instead of a clear pass — a cell counts as empty
//! when `gen != grid.gen`. Counting is parallelised by cell range
//! (each worker owns disjoint cells, so no merge and no contention;
//! its dirty list is in ascending cell order), the prefix sum runs
//! over `dirty` only, and `build_view` scans per cell via `off`/`len`,
//! so offsets need not be monotonic across the whole 400x400 grid.

use super::types::*;
use rayon::prelude::*;
use tide::proto::STATE_RECORD;

impl super::World {
    /// Write this tick's history row standalone (post-movement positions;
    /// dead slots record id 0). Only the rare skipped-tick branch calls it:
    /// `encode_and_grid` keeps its fused Step 1 write for cache locality.
    /// Also clears this tick's chat bucket so a stale snapshot from 8 ticks
    /// ago can never leak into a later survey's chat window.
    pub fn record_history_row(&mut self) {
        let n = self.alive.len();
        let hm = (self.tick as usize) & HIST_MASK;
        for m in 0..HIST_LEN {
            if self.hist_x[m].len() < n { self.hist_x[m].resize(n, 0.0); }
            if self.hist_y[m].len() < n { self.hist_y[m].resize(n, 0.0); }
            if self.hist_id[m].len() < n { self.hist_id[m].resize(n, 0); }
        }
        for i in 0..n {
            self.hist_x[hm][i] = self.xs[i];
            self.hist_y[hm][i] = self.ys[i];
            self.hist_id[hm][i] = if self.alive[i] { self.ids[i] } else { 0 };
        }
        self.chat_ring[hm].clear();
    }

    pub fn encode_and_grid(&mut self) {
        self.encode_grid(super::row_buckets::aoi_mode());
    }
    #[cfg(test)]
    pub(crate) fn encode_and_grid_mode(&mut self, mode: super::row_buckets::AoiMode) { self.encode_grid(mode); }
    fn encode_grid(&mut self, mode: super::row_buckets::AoiMode) {
        let n = self.alive.len();
        let build_cells = mode == super::row_buckets::AoiMode::Cells || !self.udp || super::fanout::split_is_lpt();
        // The unchecked/prefetch accesses below (and the raw-pointer
        // fused pass) require every slot array to cover all n slots,
        // as the lockstep pushes in add_player maintain. Assert it so
        // a caller that shrinks a public Vec panics (as the checked
        // indexing did) instead of reading out of bounds.
        assert!(
            self.ids.len() >= n
                && self.xs.len() >= n
                && self.ys.len() >= n
                && self.states.len() >= n
                && self.prev_states.len() >= n
                && self.bob.len() >= n
                && self.changed.len() >= n
                && self.chat_idx.len() >= n
                && self.info_rows.len() >= n
                && self.grid.cells.len() >= GRID * GRID
                // Step 5 raw-writes these three (public fields): a
                // caller that shrinks any of them must panic here,
                // never write through a dangling/short allocation.
                && self.grid.cell_max_join.len() >= GRID * GRID
                && self.grid.cell_fl.len() >= GRID * GRID
                && self.grid.cell_prev4_aabb.len() >= GRID * GRID,
            "encode_and_grid: slot arrays shorter than alive (n={n})"
        );
        // Phase 2.3: write this tick's history row (post-movement
        // positions) before anything reads `tick - 4`. Sequential over
        // slots; dead slots record id 0 so stale occupants never match.
        let tick0 = self.tick;
        let t4m = (tick0.wrapping_sub(4) as usize) & HIST_MASK;
        let hm = (tick0 as usize) & HIST_MASK;
        for m in 0..HIST_LEN {
            // Per-row checks: the rows are public, so one shortened
            // row must not strand the others (unchecked reads in the
            // fused pass / scatter rely on all rows covering n).
            if self.hist_x[m].len() < n {
                self.hist_x[m].resize(n, 0.0);
            }
            if self.hist_y[m].len() < n {
                self.hist_y[m].resize(n, 0.0);
            }
            if self.hist_id[m].len() < n {
                self.hist_id[m].resize(n, 0);
            }
        }
        if self.join_tick.len() < n {
            self.join_tick.resize(n, 0);
        }
        self.chat_ring[hm].clear();
        // (The history row itself is written inside the Step 1 serial
        // pass below, reusing its slot-array reads instead of a second
        // full pass over xs/ys/alive/ids.)
        let gr = &mut self.grid;
        if gr.slot_cell.len() < n {
            gr.slot_cell.resize(n, 0);
        }
        gr.gen = gr.gen.wrapping_add(1);
        if gr.gen == 0 {
            // Generation wrapped (once per 4B ticks): reset stale tags,
            // then restart at 1 — gen 0 stays reserved for empty cells,
            // so first-touch detection (meta.gen != gen) still fires.
            gr.cells.fill(CellMeta::default());
            gr.gen = 1;
        }
        let gen = gr.gen;
        gr.dirty.clear();
        gr.chat_speakers.clear();
        gr.active_bobbers = 0;
        if !build_cells { gr.row_buckets.chord_begin(n); }

        // Step 1: serial slot pass — changed flags, slot_cell, chat
        // speakers, active bobbers. All slot arrays have length n
        // (pushed in lockstep by add_player); cell < GRID*GRID by
        // cell_xy clamping, and cell < cells.len() by construction.
        let has_chats = !self.chats.is_empty();
        let mut nalive = 0usize;
        for i in 0..n {
            #[cfg(target_arch = "x86_64")]
            if i + 32 < n {
                // SAFETY: j < n, every slot array has length n.
                unsafe {
                    use std::arch::x86_64::_mm_prefetch;
                    let j = i + 32;
                    _mm_prefetch(self.alive.as_ptr().add(j) as *const i8, 0);
                    _mm_prefetch(self.xs.as_ptr().add(j) as *const i8, 0);
                    _mm_prefetch(self.ys.as_ptr().add(j) as *const i8, 0);
                    _mm_prefetch(self.states.as_ptr().add(j) as *const i8, 0);
                    _mm_prefetch(self.prev_states.as_ptr().add(j) as *const i8, 0);
                    _mm_prefetch(self.bob.as_ptr().add(j) as *const i8, 0);
                    _mm_prefetch(self.changed.as_ptr().add(j) as *const i8, 0);
                }
            }
            // Phase 2.3 history row for this tick (post-movement),
            // written here so dead slots record id 0 for every i.
            self.hist_x[hm][i] = self.xs[i];
            self.hist_y[hm][i] = self.ys[i];
            self.hist_id[hm][i] = if self.alive[i] { self.ids[i] } else { 0 };
            if !self.alive[i] {
                continue;
            }
            let ch = self.states[i] != self.prev_states[i];
            self.changed[i] = ch;
            self.prev_states[i] = self.states[i];
            let (x, y) = (self.xs[i], self.ys[i]);
            if self.bob[i] != (0, 0) {
                gr.active_bobbers += 1;
            }
            let (cx, cy) = cell_xy(x, y);
            let cell = (cy * GRID + cx) as u32;
            if !build_cells { gr.row_buckets.chord_note(i, cy, x, self.bob[i] != (0, 0)); }
            if has_chats && self.chat_idx[i] != NONE {
                gr.chat_speakers.push((i, x, y, cell));
                self.chat_ring[hm].push((self.ids[i], x, y));
            }
            gr.slot_cell[i] = cell;
            nalive += 1;
        }

        if self.chat_ring[hm].len() > 1 {
            self.chat_ring[hm].sort_unstable_by_key(|e| e.0);
        }
        if gr.chat_speakers.len() > 1 {
            // Ascending cell order lets build_view binary-search the
            // speakers whose cells intersect its AOI disc instead of
            // scanning every speaker per viewer.
            gr.chat_speakers.sort_unstable_by_key(|s| s.3);
        }
        if !build_cells { self.encode_chord(n, nalive, tick0, t4m); return; }

        // Step 2: parallel counting by cell range. Worker t owns cells
        // [t*range, (t+1)*range) of the 160k grid, scans the slot_cell
        // stream (cache-resident from step 1) and counts only its own
        // cells — no locks, no merge; per-worker dirty lists ascend by
        // cell and concatenate into one ascending `dirty`.
        let nth = rayon::current_num_threads().max(1);
        let total_cells = (GRID * GRID) as u32;
        let range = total_cells.div_ceil(nth as u32).max(1);
        let slot_cell: &[u32] = &gr.slot_cell[..n];
        let alive: &[bool] = &self.alive[..n];
        // SAFETY: disjoint cell ranges per worker; each worker writes
        // only metas in its range, reads slot_cell/alive immutably.
        // Address passed as usize so the closure is Send.
        let cells_ptr = gr.cells.as_mut_ptr() as usize;
        // Reused per-worker dirty lists (Phase 2.4 alloc gate): no
        // per-tick Vec allocation after warmup.
        if gr.dirty_parts.len() < nth {
            gr.dirty_parts.resize_with(nth, Vec::new);
        }
        for p in &mut gr.dirty_parts[..nth] {
            p.clear();
        }
        {
            let parts = &mut gr.dirty_parts[..nth];
            parts.par_iter_mut().enumerate().for_each(|(t, mine)| {
                let lo = (t as u32) * range;
                let hi = ((t + 1) as u32 * range).min(total_cells);
                if lo < hi {
                    let cells = cells_ptr as *mut CellMeta;
                    for i in 0..slot_cell.len() {
                        if !alive[i] {
                            continue;
                        }
                        let cell = slot_cell[i];
                        if cell >= lo && cell < hi {
                            // SAFETY: cell in [lo,hi) ⊆ [0,cells.len()).
                            unsafe {
                                let meta = &mut *cells.add(cell as usize);
                                if meta.gen != gen {
                                    meta.gen = gen;
                                    meta.len = 0;
                                    mine.push(cell);
                                }
                                meta.len += 1;
                            }
                        }
                    }
                }
            });
        }
        for i in 0..nth {
            let part = &gr.dirty_parts[i];
            gr.dirty.extend_from_slice(part);
        }
        // Worker parts are range-partitioned but slot-ordered; sort
        // always restores ascending row-major (gy, cx) so adjacent cells
        // are contiguous in grid.rec: cross-cell push_span coalescing
        // (-20% pack_worker_ms at 20k) and tx_iovec Seg::Ext spans work
        // in both AOI modes and for the Row-Chord index.
        gr.dirty.sort_unstable();
        // Row-chord index below is gated (explicit Cells skips it).
        let use_rb = cfg!(test) || super::row_buckets::aoi_mode() == super::row_buckets::AoiMode::Chord;

        // Step 3: prefix-sum over dirty cells only, then scatter slots
        // (filling slot_to_grid, indexed by slot so sized to n). The
        // Phase 2.4 per-cell classification metadata (max_join /
        // cell_fl / prev4 AABB) is computed in Step 5 below over
        // contiguous grid-order ranges — doing it here cost random
        // writes into three cell-indexed arrays per player plus
        // history-ring gathers, a measurable part of the 0020
        // grid_ms regression (0.77 -> ~1.5 ms).
        let mut off = 0u32;
        for &c in &gr.dirty {
            let meta = &mut gr.cells[c as usize];
            meta.off = off;
            meta.cursor = off;
            off += meta.len;
        }
        debug_assert_eq!(off as usize, nalive);
        gr.items.resize(nalive, 0);
        gr.slot_to_grid.resize(n, 0);
        for i in 0..n {
            if self.alive[i] {
                let cell = gr.slot_cell[i] as usize;
                let meta = &mut gr.cells[cell];
                let at = meta.cursor;
                meta.cursor += 1;
                gr.items[at as usize] = i as u32;
                gr.slot_to_grid[i] = at;
            }
        }

        // Step 4: fused pass over grid order k (parallel), reading slot
        // q = items[k] once and writing every payload array.
        gr.px.resize(nalive, 0.0);
        gr.py.resize(nalive, 0.0);
        gr.gid.resize(nalive, 0);
        gr.fl.resize(nalive, 0);
        gr.rec.resize(nalive, [0; STATE_RECORD]);
        gr.info_rows.resize(nalive, super::InfoRow::default());
        gr.prev4_x.resize(nalive, 0.0);
        gr.prev4_y.resize(nalive, 0.0);
        gr.prev4_id.resize(nalive, 0);
        gr.join_tick.resize(nalive, 0);
        let tick = self.tick;
        let (ids, xs, ys, states, changed, bob, joins) =
            (&self.ids, &self.xs, &self.ys, &self.states, &self.changed, &self.bob, &self.join_tick);
        let info = &self.info_rows;
        let (empty_f, empty_u): (&[f32], &[u32]) = (&[], &[]);
        let (hist4x, hist4y, hist4id): (&[f32], &[f32], &[u32]) = if tick >= 4 {
            (&self.hist_x[t4m], &self.hist_y[t4m], &self.hist_id[t4m])
        } else {
            (empty_f, empty_f, empty_u)
        };
        // SAFETY: par_iter().enumerate() invokes the closure exactly once
        // per k, so raw writes to distinct k are disjoint; q = items[k]
        // is a live slot (< n, the length of every slot array read).
        let px_ptr = gr.px.as_mut_ptr() as usize;
        let py_ptr = gr.py.as_mut_ptr() as usize;
        let gid_ptr = gr.gid.as_mut_ptr() as usize;
        let fl_ptr = gr.fl.as_mut_ptr() as usize;
        let rec_ptr = gr.rec.as_mut_ptr() as usize;
        let p4x_ptr = gr.prev4_x.as_mut_ptr() as usize;
        let p4y_ptr = gr.prev4_y.as_mut_ptr() as usize;
        let p4id_ptr = gr.prev4_id.as_mut_ptr() as usize;
        let join_ptr = gr.join_tick.as_mut_ptr() as usize;
        let info_ptr = gr.info_rows.as_mut_ptr() as usize;
        let has_p4 = tick >= 4;
        gr.items
            .par_iter()
            .enumerate()
            .for_each(|(k, &q)| {
                let q = q as usize;
                unsafe {
                    let id = *ids.get_unchecked(q);
                    *px_ptr_as(px_ptr, k) = *xs.get_unchecked(q);
                    *px_ptr_as(py_ptr, k) = *ys.get_unchecked(q);
                    *px_ptr_as(gid_ptr, k) = id;
                    *(info_ptr as *mut super::InfoRow).add(k) = *info.get_unchecked(q);
                    let r = rec_ptr_as(rec_ptr, k);
                    std::ptr::copy_nonoverlapping(id.to_le_bytes().as_ptr(), r, 4);
                    std::ptr::copy_nonoverlapping(xs.get_unchecked(q).to_le_bytes().as_ptr(), r.add(4), 4);
                    std::ptr::copy_nonoverlapping(ys.get_unchecked(q).to_le_bytes().as_ptr(), r.add(8), 4);
                    *r.add(12) = *states.get_unchecked(q);
                    let mut f = 0u8;
                    if *changed.get_unchecked(q) {
                        f |= FL_CHANGED;
                    }
                    if *bob.get_unchecked(q) != (0, 0) {
                        f |= FL_BOB;
                    }
                    *px_ptr_as(fl_ptr, k) = f;
                    *px_ptr_as(join_ptr, k) = *joins.get_unchecked(q);
                    if has_p4 {
                        // +INF sentinel: fresh lanes are never in the prev disc (no id loads in SIMD).
                        let (x4, y4) = if *hist4id.get_unchecked(q) == id { (*hist4x.get_unchecked(q), *hist4y.get_unchecked(q)) } else { (f32::INFINITY, f32::INFINITY) };
                        *px_ptr_as(p4x_ptr, k) = x4;
                        *px_ptr_as(p4y_ptr, k) = y4;
                        *px_ptr_as(p4id_ptr, k) = *hist4id.get_unchecked(q);
                    }
                }
            });

        // Step 5: per-cell classification metadata (max join tick,
        // OR-ed FL_CHANGED|FL_BOB|FL_BOBCHANGED, prev4 AABB) from the
        // contiguous grid-order ranges just filled. Dirty cells are
        // ascending, so the cell-indexed writes are near-sequential
        // and the payload reads are L1/L2-hot from Step 4 — unlike the
        // old scatter-time maintenance (random cell writes + history
        // gathers per player). Reductions (max/OR/minmax over finite
        // values) are order-independent, so results are identical.
        {
            let cells_meta: &[CellMeta] = &gr.cells;
            let fl_g: &[u8] = &gr.fl;
            let join_g: &[u32] = &gr.join_tick;
            let (p4x_g, p4y_g): (&[f32], &[f32]) = (&gr.prev4_x, &gr.prev4_y);
            let has_p4 = tick0 >= 4;
            let mj_ptr = gr.cell_max_join.as_mut_ptr() as usize;
            let cf_ptr = gr.cell_fl.as_mut_ptr() as usize;
            let aabb_ptr = gr.cell_prev4_aabb.as_mut_ptr() as usize;
            // SAFETY: `par_iter` visits each dirty cell exactly once and
            // every write targets that cell's own slot in disjoint arrays;
            // reads stay within the cell's [off, off+len) grid range.
            gr.dirty.par_iter().for_each(|&cell| {
                let meta = &cells_meta[cell as usize];
                let (a, b) = (meta.off as usize, (meta.off + meta.len) as usize);
                let (mut mj, mut cf) = (0u32, 0u8);
                let (mut x0, mut x1, mut y0, mut y1) =
                    (f32::INFINITY, f32::NEG_INFINITY, f32::INFINITY, f32::NEG_INFINITY);
                for k in a..b {
                    unsafe {
                        let jt = *join_g.get_unchecked(k);
                        if jt > mj {
                            mj = jt;
                        }
                        let f = *fl_g.get_unchecked(k);
                        let mut e = f & (FL_CHANGED | FL_BOB);
                        if e == FL_CHANGED | FL_BOB {
                            e |= FL_BOBCHANGED;
                        }
                        cf |= e;
                        if has_p4 {
                            let xp = *p4x_g.get_unchecked(k);
                            let yp = *p4y_g.get_unchecked(k);
                            if xp.is_finite() && yp.is_finite() {
                                if xp < x0 { x0 = xp; }
                                if xp > x1 { x1 = xp; }
                                if yp < y0 { y0 = yp; }
                                if yp > y1 { y1 = yp; }
                            }
                        }
                    }
                }
                unsafe {
                    *(mj_ptr as *mut u32).add(cell as usize) = mj;
                    *(cf_ptr as *mut u8).add(cell as usize) = cf;
                    *(aabb_ptr as *mut [f32; 4]).add(cell as usize) = [x0, x1, y0, y1];
                }
            });
        }

        let pad_n = nalive + super::row_buckets::PAD;
        for v in [&mut gr.px, &mut gr.py, &mut gr.prev4_x, &mut gr.prev4_y] { v.resize(pad_n, f32::INFINITY); v[nalive..pad_n].fill(f32::INFINITY); }
        gr.rec.resize(nalive + super::row_buckets::REC_SLACK, [0u8; STATE_RECORD]);
        if use_rb { gr.row_buckets.rebuild(&gr.dirty, &gr.cells, &gr.cell_fl, gr.items.len(), &gr.join_tick, &gr.px, &gr.py, &gr.prev4_x, &gr.prev4_y, tick0); }
    }
}

#[inline(always)]
unsafe fn px_ptr_as<T>(ptr: usize, k: usize) -> *mut T {
    (ptr as *mut T).add(k)
}

#[inline(always)]
unsafe fn rec_ptr_as(ptr: usize, k: usize) -> *mut u8 {
    (ptr as *mut [u8; STATE_RECORD]).add(k) as *mut u8
}
