//! V5.3-3 single-pass adaptive 3.125u/100u Row-Chord grid rebuild.
use super::{history::spawned_after, row_buckets::*, types::*};
use rayon::prelude::*;
use std::sync::atomic::{AtomicBool, Ordering};
use tide::proto::STATE_RECORD;
pub(super) fn chord_work_units(gr: &mut Grid) {
    let (n, step) = (gr.items.len(), super::fanout::UNIT_MAX);
    if gr.dirty.is_empty() && n > 0 {
        gr.work_units.clear(); gr.work_units.extend((0..n).step_by(step).map(|c| (c as u32, (c + step).min(n) as u32)));
    } else { super::fanout::build_work_units(&gr.cells, &gr.dirty, &mut gr.work_cells, &mut gr.work_units); }
}
#[inline(always)]
unsafe fn put<T>(p: usize, k: usize, v: T) { *(p as *mut T).add(k) = v; }
impl super::World {
    pub fn work_units(&mut self) -> &[(u32, u32)] { chord_work_units(&mut self.grid); &self.grid.work_units }
    pub(super) fn encode_chord(&mut self, n: usize, nalive: usize, tick0: u32, t4m: usize) {
        let gr = &mut self.grid; let rb = &mut gr.row_buckets;
        let mut total = 0u32;
        for r in &mut rb.rows {
            let k = if r.base >= CROWDED { FINE as u32 } else { LOOSE as u32 };
            (r.base, r.cells) = (total, k); total += k;
        }
        let total = total as usize;
        rb.start.resize(total + 1, 0); rb.start[..=total].fill(0);
        for i in 0..n {
            let row = rb.key_row[i] as usize;
            if row == u16::MAX as usize { continue; }
            let (r, fx) = (rb.rows[row], rb.key_fx[i] as usize);
            rb.start[r.base as usize + if r.crowded() { fx } else { fx / (PER_CELL * WIDE) }] += 1;
        }
        let mut sum = 0u32;
        for s in &mut rb.start[..=total] { sum += *s; *s = sum; }
        gr.items.resize(nalive, 0); gr.slot_to_grid.resize(n, 0); rb.fresh_k.clear();
        let cutoff = tick0.wrapping_sub(4);
        for i in (0..n).rev() {
            let row = rb.key_row[i] as usize;
            if row == u16::MAX as usize { continue; }
            let (r, fx) = (rb.rows[row], rb.key_fx[i] as usize);
            let cell = r.base as usize + if r.crowded() { fx } else { fx / (PER_CELL * WIDE) };
            rb.start[cell] -= 1; let k = rb.start[cell];
            gr.items[k as usize] = i as u32; gr.slot_to_grid[i] = k;
            if spawned_after(self.join_tick[i], cutoff, 4) { rb.fresh_k.push(k); }
        }
        rb.fresh_k.sort_unstable();
        for gy in 0..GRID { rb.row_off[gy] = rb.start[rb.rows[gy].base as usize]; }
        rb.row_off[GRID] = nalive as u32;
        let pad_n = nalive + PAD;
        for v in [&mut gr.px, &mut gr.py, &mut gr.prev4_x, &mut gr.prev4_y] { v.resize(pad_n, f32::INFINITY); v[nalive..pad_n].fill(f32::INFINITY); }
        gr.gid.resize(nalive, 0); gr.fl.resize(nalive, 0);
        gr.rec.resize(nalive + REC_SLACK, [0u8; STATE_RECORD]); gr.rec[nalive..].fill([0u8; STATE_RECORD]);
        gr.prev4_id.resize(nalive, 0); gr.join_tick.resize(nalive, 0); gr.info_rows.resize(nalive, super::InfoRow::default());
        let (ids, xs, ys, states, changed, bob, joins, info) = (&self.ids, &self.xs, &self.ys, &self.states, &self.changed, &self.bob, &self.join_tick, &self.info_rows);
        let (empty_f, empty_u): (&[f32], &[u32]) = (&[], &[]);
        let (hist4x, hist4y, hist4id): (&[f32], &[f32], &[u32]) = if tick0 >= 4 { (&self.hist_x[t4m], &self.hist_y[t4m], &self.hist_id[t4m]) } else { (empty_f, empty_f, empty_u) };
        let (has_p4, moved2) = (tick0 >= 4, (MOVED + EPS) * (MOVED + EPS));
        let jumps: [AtomicBool; GRID] = std::array::from_fn(|_| AtomicBool::new(false));
        let (px_p, py_p, gid_p, fl_p, rec_p, info_p) = (gr.px.as_mut_ptr() as usize, gr.py.as_mut_ptr() as usize, gr.gid.as_mut_ptr() as usize, gr.fl.as_mut_ptr() as usize, gr.rec.as_mut_ptr() as usize, gr.info_rows.as_mut_ptr() as usize);
        let (p4x_p, p4y_p, p4id_p, join_p) = (gr.prev4_x.as_mut_ptr() as usize, gr.prev4_y.as_mut_ptr() as usize, gr.prev4_id.as_mut_ptr() as usize, gr.join_tick.as_mut_ptr() as usize);
        gr.items.par_chunks(1024).enumerate().for_each(|(ci, chunk)| {
            for (j, &q) in chunk.iter().enumerate() {
                let (k, q) = (ci * 1024 + j, q as usize);
                // SAFETY: chunks partition grid order k; every slot array covers n.
                unsafe {
                    let (id, x, y) = (*ids.get_unchecked(q), *xs.get_unchecked(q), *ys.get_unchecked(q));
                    let mut rec = [0u8; STATE_RECORD];
                    rec[0..4].copy_from_slice(&id.to_le_bytes()); rec[4..8].copy_from_slice(&x.to_le_bytes());
                    rec[8..12].copy_from_slice(&y.to_le_bytes()); rec[12] = *states.get_unchecked(q);
                    let f = (if *changed.get_unchecked(q) { FL_CHANGED } else { 0 }) | (if *bob.get_unchecked(q) != (0, 0) { FL_BOB } else { 0 });
                    let (x4, y4, id4) = if has_p4 {
                        let hid = *hist4id.get_unchecked(q);
                        if hid == id { (*hist4x.get_unchecked(q), *hist4y.get_unchecked(q), hid) } else { (f32::INFINITY, f32::INFINITY, hid) }
                    } else { (f32::INFINITY, f32::INFINITY, 0) };
                    let join = *joins.get_unchecked(q);
                    if has_p4 && !spawned_after(join, cutoff, 4) {
                        let (dx, dy) = (x - x4, y - y4);
                        if dx * dx + dy * dy > moved2 { jumps[cell_xy(0.0, y).1].store(true, Ordering::Relaxed); }
                    }
                    put(px_p, k, x); put(py_p, k, y); put(gid_p, k, id); put(fl_p, k, f); put(rec_p, k, rec);
                    put(p4x_p, k, x4); put(p4y_p, k, y4); put(p4id_p, k, id4); put(join_p, k, join); put(info_p, k, *info.get_unchecked(q));
                }
            }
        });
        for gy in 0..GRID { rb.row_has_jump[gy] = jumps[gy].load(Ordering::Relaxed); }
        let (rb, px, py) = (&mut gr.row_buckets, &gr.px, &gr.py);
        let nf = rb.fresh_k.len();
        rb.fresh_x.clear(); rb.fresh_y.clear();
        for i in 0..nf { let k = rb.fresh_k[i] as usize; rb.fresh_x.push(px[k]); rb.fresh_y.push(py[k]); }
    }
}
