//! O(N) dirty-cell counting-sort spatial grid with per-cell occupied AABBs,
//! 22.4 KB L1 row-occupancy bitmask, intrusive fresh-spawn lists, Morton 2D
//! Z-order curve, and 5-tick temporal position history (zero per-viewer sets!).

use crate::core_spec::{CELL_SIZE, GRID_CELLS, GRID_DIM};
use crate::proto::STATE_RECORD;

pub const NONE_IDX: u32 = u32::MAX;

/// 400 rows x 7 u64 words (448 bits/row = 22.4 KB total, L1-cache resident!).
pub const ROW_WORDS: usize = 7;

/// 40x40 coarse 256-unit spatial index for mass disconnect retirement lookups.
pub const RET_DIM: usize = 40;
pub const RET_CELLS: usize = RET_DIM * RET_DIM;

#[derive(Clone, Copy)]
pub struct CellMeta {
    pub start: u32,
    pub end: u32,
    /// Tight occupied bounding box of players currently standing in this cell.
    pub x0: f32,
    pub x1: f32,
    pub y0: f32,
    pub y1: f32,
    /// Head of intrusive linked list (`slot`) of players born `< 4` ticks ago in this cell (`NONE_IDX` if none).
    pub fresh_head: u32,
    /// True if any player currently in this cell moved within the last 4 ticks (or joined < 4 ticks ago).
    /// When false, every player in this cell stood at the exact same coordinates at `survey_tick`!
    pub any_moved: bool,
}

impl Default for CellMeta {
    fn default() -> Self {
        CellMeta {
            start: 0,
            end: 0,
            x0: f32::INFINITY,
            x1: f32::NEG_INFINITY,
            y0: f32::INFINITY,
            y1: f32::NEG_INFINITY,
            fresh_head: NONE_IDX,
            any_moved: false,
        }
    }
}

#[derive(Clone, Copy, Default)]
pub struct HistPoint {
    pub id: u32,
    pub x: f32,
    pub y: f32,
}

#[derive(Clone, Copy)]
pub struct RetiredEntry {
    pub slot: u32,
    pub id: u32,
    pub next: u32,
}

pub struct RetiredBucket {
    pub list: Vec<RetiredEntry>,
    pub head: Vec<u32>,
    dirty_bins: Vec<u16>,
}

impl Default for RetiredBucket {
    fn default() -> Self {
        RetiredBucket {
            list: Vec::with_capacity(128),
            head: vec![NONE_IDX; RET_CELLS],
            dirty_bins: Vec::with_capacity(64),
        }
    }
}

impl RetiredBucket {
    pub fn clear(&mut self) {
        if !self.list.is_empty() {
            for &b in &self.dirty_bins {
                self.head[b as usize] = NONE_IDX;
            }
            self.dirty_bins.clear();
            self.list.clear();
        }
    }

    #[inline]
    pub fn push(&mut self, slot: u32, id: u32, x: f32, y: f32) {
        let bx = ((x / 256.0) as usize).min(RET_DIM - 1);
        let by = ((y / 256.0) as usize).min(RET_DIM - 1);
        let bin = by * RET_DIM + bx;
        let idx = self.list.len() as u32;
        let prev = self.head[bin];
        if prev == NONE_IDX {
            self.dirty_bins.push(bin as u16);
        }
        self.head[bin] = idx;
        self.list.push(RetiredEntry { slot, id, next: prev });
    }
}

/// 5-tick ring buffer of exact player positions + retired (disconnected) players.
/// Lets survey ticks prove whole-cell prior visibility mathematically with ZERO per-viewer hash sets!
pub struct PositionHistory {
    pub idx: usize,
    pub frames: [Vec<HistPoint>; 5],
    pub retired: [RetiredBucket; 5],
}

impl PositionHistory {
    pub fn new() -> Self {
        PositionHistory {
            idx: 0,
            frames: std::array::from_fn(|_| Vec::with_capacity(4096)),
            retired: std::array::from_fn(|_| RetiredBucket::default()),
        }
    }

    /// Advance ring to the new tick's slot and clear stale retirement bucket from 5 ticks ago.
    pub fn begin_tick(&mut self) {
        self.idx = (self.idx + 1) % 5;
        self.retired[self.idx].clear();
    }

    #[inline]
    pub fn record_retire(&mut self, slot: usize, id: u32, x: f32, y: f32) {
        self.retired[self.idx].push(slot as u32, id, x, y);
    }

    /// Resize current tick's history frame to `n` and return disjoint `(cur_frame_mut, prev4_slice)`.
    /// `(idx + 1) % 5 != idx` guarantees zero aliasing between current frame and `tick - 4` frame!
    pub fn prepare_cur_and_prev4(&mut self, n: usize, has_prev4: bool) -> (&mut [HistPoint], &[HistPoint]) {
        let cur_idx = self.idx;
        let p4_idx = (cur_idx + 1) % 5; // (cur_idx + 5 - 4) % 5
        if self.frames[cur_idx].len() < n {
            self.frames[cur_idx].resize(n, HistPoint::default());
        }
        if !has_prev4 {
            return (&mut self.frames[cur_idx][..n], &[]);
        }
        // Split `[Vec<HistPoint>; 5]` safely at the higher of `(cur_idx, p4_idx)`.
        if cur_idx < p4_idx {
            let (lo, hi) = self.frames.split_at_mut(p4_idx);
            (&mut lo[cur_idx][..n], hi[0].as_slice())
        } else {
            let (lo, hi) = self.frames.split_at_mut(cur_idx);
            (&mut hi[0][..n], lo[p4_idx].as_slice())
        }
    }

    #[inline]
    pub fn frame_age(&self, age: usize) -> &[HistPoint] {
        &self.frames[(self.idx + 5 - age) % 5]
    }

    #[inline]
    pub fn retired_ago(&self, dt: usize) -> &RetiredBucket {
        &self.retired[(self.idx + 5 - dt) % 5]
    }
}

pub struct SpatialGrid {
    pub meta: Vec<CellMeta>,
    /// Exact tight bounding box `[x0, x1, y0, y1]` of `tick - 4` positions for every player
    /// currently in cell `c` (when every player in `c` existed at `tick - 4`; sentinel `x0 > x1`
    /// otherwise). Kept separate from `CellMeta` so `nearby()` and stationary `survey()` never
    /// touch it, while `100%-transit` `survey()` upgrades `(mov_safe=129, mov_possible=171)` to
    /// exact `(AOI=150, AOI=150)`!
    pub prev4_aabb: Vec<[f32; 4]>,
    pub row_mask: Vec<[u64; ROW_WORDS]>,
    active_cells: Vec<u32>,
    counts: Vec<u32>,
    /// Per-slot intra-cell rank (`0..counts[cell]`), enabling lock-free parallel scatter.
    local_rank: Vec<u32>,
    pub fresh_next: Vec<u32>,
    // Packed contiguously in cell order (one slice per cell!):
    pub items: Vec<u32>,
    pub px: Vec<f32>,
    pub py: Vec<f32>,
    /// Contiguous grid-order `(x, y)` from exact `tick - 4` (`-1e5` if player didn't exist at `tick - 4`).
    /// Eliminates random-access `prev_hist[s]` L3 cache misses on all `age == 4` (99.99%) surveys!
    pub prev4_x: Vec<f32>,
    pub prev4_y: Vec<f32>,
    pub has_prev4: bool,
    /// Per-grid-item motion/fresh flag written lock-free in parallel scatter, then bit-packed into `moved_bits`.
    moved_flag: Vec<u8>,
    /// L1-resident 1-bit-per-player motion/fresh mask in grid order (`3.75 KB` at 30k players!).
    /// Lets `survey()` skip `prev4` SIMD completely for stationary chunks when `viewer_still`.
    pub moved_bits: Vec<u64>,
    pub gid: Vec<u32>,
    /// Flat contiguous pre-encoded 13-byte STATE records: 13 bytes per grid item!
    pub recs_bytes: Vec<u8>,
    // Per-slot lookup tables
    pub slot_cell: Vec<u32>,
    pub slot_order: Vec<u32>,
}

/// Raw-pointer view for lock-free disjoint parallel scatter of `SpatialGrid` + `PositionHistory`.
pub struct GridScatterPtrs {
    meta: *const CellMeta,
    slot_cell: *const u32,
    local_rank: *const u32,
    slot_order: *mut u32,
    items: *mut u32,
    px: *mut f32,
    py: *mut f32,
    prev4_x: *mut f32,
    prev4_y: *mut f32,
    gid: *mut u32,
    moved_flag: *mut u8,
    recs_bytes: *mut u8,
    has_prev4: bool,
}

// SAFETY: Every alive slot `i` has a mathematically unique destination index
// `dst = meta[slot_cell[i]].start + local_rank[i]` across all slots `0..n_slots`.
// Workers operating on disjoint `[start..end)` slot slices therefore write strictly
// disjoint elements in all destination arrays with zero aliasing.
unsafe impl Sync for GridScatterPtrs {}

impl GridScatterPtrs {
    #[allow(clippy::too_many_arguments)]
    #[inline]
    pub unsafe fn scatter_range(
        &self,
        start: usize,
        end: usize,
        tick: u32,
        alive: &[bool],
        ids: &[u32],
        xs: &[f32],
        ys: &[f32],
        flags: &[u8],
        join_tick: &[u32],
        last_moved_tick: &[u32],
        prev4: &[HistPoint],
        hist_out: *mut HistPoint,
    ) {
        let prev4_len = prev4.len();
        let has_prev4 = self.has_prev4;
        for i in start..end {
            if !*alive.get_unchecked(i) {
                (*hist_out.add(i)).id = 0;
                continue;
            }
            let id = *ids.get_unchecked(i);
            let x = *xs.get_unchecked(i);
            let y = *ys.get_unchecked(i);
            let st = *flags.get_unchecked(i);
            *hist_out.add(i) = HistPoint { id, x, y };

            let cell = *self.slot_cell.add(i) as usize;
            let dst = ((*self.meta.add(cell)).start + *self.local_rank.add(i)) as usize;
            *self.slot_order.add(i) = dst as u32;

            let (p4x, p4y) = if has_prev4 && i < prev4_len {
                let old = *prev4.get_unchecked(i);
                if old.id == id {
                    (old.x, old.y)
                } else {
                    (-1.0e5_f32, -1.0e5_f32)
                }
            } else {
                (-1.0e5_f32, -1.0e5_f32)
            };
            let mt = *last_moved_tick.get_unchecked(i);
            let moved = (mt != NONE_IDX && tick.wrapping_sub(mt) < 4)
                || tick.wrapping_sub(*join_tick.get_unchecked(i)) < 4;

            let mut rec = [0u8; STATE_RECORD];
            rec[0..4].copy_from_slice(&id.to_le_bytes());
            rec[4..8].copy_from_slice(&x.to_le_bytes());
            rec[8..12].copy_from_slice(&y.to_le_bytes());
            rec[12] = st;

            *self.items.add(dst) = i as u32;
            *self.px.add(dst) = x;
            *self.py.add(dst) = y;
            *self.prev4_x.add(dst) = p4x;
            *self.prev4_y.add(dst) = p4y;
            *self.gid.add(dst) = id;
            *self.moved_flag.add(dst) = u8::from(moved);
            std::ptr::copy_nonoverlapping(rec.as_ptr(), self.recs_bytes.add(dst * STATE_RECORD), STATE_RECORD);
        }
    }
}

impl SpatialGrid {
    pub fn new() -> Self {
        SpatialGrid {
            meta: vec![CellMeta::default(); GRID_CELLS],
            prev4_aabb: vec![[1.0, -1.0, 0.0, 0.0]; GRID_CELLS],
            row_mask: vec![[0u64; ROW_WORDS]; GRID_DIM],
            active_cells: Vec::with_capacity(8192),
            counts: vec![0; GRID_CELLS],
            local_rank: Vec::with_capacity(4096),
            fresh_next: Vec::with_capacity(4096),
            items: Vec::with_capacity(4096),
            px: Vec::with_capacity(4096),
            py: Vec::with_capacity(4096),
            prev4_x: Vec::with_capacity(4096),
            prev4_y: Vec::with_capacity(4096),
            has_prev4: false,
            moved_flag: Vec::with_capacity(4096),
            moved_bits: vec![0u64; 66],
            gid: Vec::with_capacity(4096),
            recs_bytes: Vec::with_capacity(4096 * STATE_RECORD),
            slot_cell: Vec::with_capacity(4096),
            slot_order: Vec::with_capacity(4096),
        }
    }

    /// Return 32-bit motion/fresh mask for grid indices `[base .. base + 32)`.
    #[inline(always)]
    pub fn moved_mask32(&self, base: u32) -> u32 {
        let idx = (base >> 6) as usize;
        let shift = base & 63;
        // SAFETY: `moved_bits` is always sized to `(total_alive >> 6) + 2` (trailing zero sentinel).
        let lo = unsafe { *self.moved_bits.get_unchecked(idx) } >> shift;
        let bits = if shift > 32 {
            lo | (unsafe { *self.moved_bits.get_unchecked(idx + 1) } << (64 - shift))
        } else {
            lo
        };
        bits as u32
    }

    /// Phases 1–4 of grid rebuild: clear dirty cells, count per cell + occupied AABB +
    /// exact `tick - 4` occupied AABB + intra-cell rank + intrusive fresh list, compute
    /// row-major prefix sums, and size buffers for lock-free parallel scatter via `scatter_ptrs()`.
    #[allow(clippy::too_many_arguments)]
    pub fn prepare_rebuild(
        &mut self,
        tick: u32,
        alive: &[bool],
        ids: &[u32],
        xs: &[f32],
        ys: &[f32],
        join_tick: &[u32],
        last_moved_tick: &[u32],
        prev4: &[HistPoint],
    ) -> usize {
        // 1. Clear ONLY previously occupied cells (O(active_cells), NOT O(160_000)!)
        for &c in &self.active_cells {
            let cu = c as usize;
            self.meta[cu] = CellMeta::default();
            self.counts[cu] = 0;
            let r = cu / GRID_DIM;
            let col = cu % GRID_DIM;
            self.row_mask[r][col >> 6] &= !(1u64 << (col & 63));
        }
        self.active_cells.clear();

        let n_slots = alive.len();
        if self.slot_cell.len() < n_slots {
            self.slot_cell.resize(n_slots, 0);
            self.slot_order.resize(n_slots, 0);
            self.local_rank.resize(n_slots, 0);
            self.fresh_next.resize(n_slots, NONE_IDX);
        }

        // 2. Count players per cell, record per-slot `local_rank`, compute tight occupied AABB
        //    + exact `tick - 4` AABB, track motion, and link fresh players
        let has_prev4 = !prev4.is_empty();
        let prev4_len = prev4.len();
        let mut total_alive = 0usize;
        for i in 0..n_slots {
            if !alive[i] {
                continue;
            }
            let x = xs[i];
            let y = ys[i];
            let cx = ((x / CELL_SIZE) as usize).min(GRID_DIM - 1);
            let cy = ((y / CELL_SIZE) as usize).min(GRID_DIM - 1);
            let cell = cy * GRID_DIM + cx;
            self.slot_cell[i] = cell as u32;

            let cnt = self.counts[cell];
            self.local_rank[i] = cnt;
            let m = &mut self.meta[cell];
            if cnt == 0 {
                self.active_cells.push(cell as u32);
                self.row_mask[cy][cx >> 6] |= 1u64 << (cx & 63);
                m.x0 = x;
                m.x1 = x;
                m.y0 = y;
                m.y1 = y;
                if has_prev4 {
                    if i < prev4_len {
                        let old = unsafe { *prev4.get_unchecked(i) };
                        if old.id == ids[i] {
                            self.prev4_aabb[cell] = [old.x, old.x, old.y, old.y];
                        } else {
                            self.prev4_aabb[cell] = [1.0, -1.0, 0.0, 0.0];
                        }
                    } else {
                        self.prev4_aabb[cell] = [1.0, -1.0, 0.0, 0.0];
                    }
                }
            } else {
                if x < m.x0 {
                    m.x0 = x;
                }
                if x > m.x1 {
                    m.x1 = x;
                }
                if y < m.y0 {
                    m.y0 = y;
                }
                if y > m.y1 {
                    m.y1 = y;
                }
                if has_prev4 {
                    let p4 = &mut self.prev4_aabb[cell];
                    if p4[0] <= p4[1] {
                        if i < prev4_len {
                            let old = unsafe { *prev4.get_unchecked(i) };
                            if old.id == ids[i] {
                                if old.x < p4[0] {
                                    p4[0] = old.x;
                                }
                                if old.x > p4[1] {
                                    p4[1] = old.x;
                                }
                                if old.y < p4[2] {
                                    p4[2] = old.y;
                                }
                                if old.y > p4[3] {
                                    p4[3] = old.y;
                                }
                            } else {
                                p4[0] = 1.0;
                                p4[1] = -1.0;
                            }
                        } else {
                            p4[0] = 1.0;
                            p4[1] = -1.0;
                        }
                    }
                }
            }
            self.counts[cell] = cnt + 1;

            let moved_tick = last_moved_tick[i];
            if moved_tick != NONE_IDX && tick.wrapping_sub(moved_tick) < 4 {
                m.any_moved = true;
            }
            if tick.wrapping_sub(join_tick[i]) < 4 {
                m.any_moved = true;
                self.fresh_next[i] = m.fresh_head;
                m.fresh_head = i as u32;
            }
            total_alive += 1;
        }

        // 3. Exact ROW-MAJOR prefix sum via the 22.4 KB L1-resident `row_mask`!
        let mut cursor = 0u32;
        for (r, words) in self.row_mask.iter().enumerate() {
            let row_off = r * GRID_DIM;
            for (w, &word) in words.iter().enumerate() {
                let mut bits = word;
                if bits == 0 {
                    continue;
                }
                let col_base = w << 6;
                while bits != 0 {
                    let tz = bits.trailing_zeros() as usize;
                    bits &= bits - 1;
                    let cu = row_off + col_base + tz;
                    let cnt = self.counts[cu];
                    self.meta[cu].start = cursor;
                    cursor += cnt;
                    self.meta[cu].end = cursor;
                }
            }
        }

        // 4. Reserve & set length without zero-filling ~1 MiB/tick; parallel scatter writes
        //    every index `0..total_alive` exactly once (proven by `cursor == total_alive`).
        debug_assert_eq!(cursor as usize, total_alive);
        let rec_bytes_len = total_alive * STATE_RECORD;
        #[inline(always)]
        fn ensure_cap<T>(v: &mut Vec<T>, need: usize) {
            if v.capacity() < need {
                v.reserve(need - v.len());
            }
        }
        ensure_cap(&mut self.items, total_alive);
        ensure_cap(&mut self.px, total_alive);
        ensure_cap(&mut self.py, total_alive);
        ensure_cap(&mut self.prev4_x, total_alive);
        ensure_cap(&mut self.prev4_y, total_alive);
        ensure_cap(&mut self.gid, total_alive);
        ensure_cap(&mut self.moved_flag, total_alive);
        ensure_cap(&mut self.recs_bytes, rec_bytes_len);
        let mb_words = (total_alive >> 6) + 2;
        if self.moved_bits.len() < mb_words {
            self.moved_bits.resize(mb_words, 0);
        }
        self.has_prev4 = has_prev4;
        // SAFETY: `total_alive` equals the exact sum of counts across active cells, so scatter
        // writes every element `0..total_alive` (and every byte `0..rec_bytes_len`) before read.
        unsafe {
            self.items.set_len(total_alive);
            self.px.set_len(total_alive);
            self.py.set_len(total_alive);
            self.prev4_x.set_len(total_alive);
            self.prev4_y.set_len(total_alive);
            self.gid.set_len(total_alive);
            self.moved_flag.set_len(total_alive);
            self.recs_bytes.set_len(rec_bytes_len);
        }
        total_alive
    }

    #[inline]
    pub fn scatter_ptrs(&mut self) -> GridScatterPtrs {
        GridScatterPtrs {
            meta: self.meta.as_ptr(),
            slot_cell: self.slot_cell.as_ptr(),
            local_rank: self.local_rank.as_ptr(),
            slot_order: self.slot_order.as_mut_ptr(),
            items: self.items.as_mut_ptr(),
            px: self.px.as_mut_ptr(),
            py: self.py.as_mut_ptr(),
            prev4_x: self.prev4_x.as_mut_ptr(),
            prev4_y: self.prev4_y.as_mut_ptr(),
            gid: self.gid.as_mut_ptr(),
            moved_flag: self.moved_flag.as_mut_ptr(),
            recs_bytes: self.recs_bytes.as_mut_ptr(),
            has_prev4: self.has_prev4,
        }
    }

    /// Bit-pack contiguous `moved_flag[0..total_alive]` into L1-resident `moved_bits` (~2 us at 30k).
    pub fn pack_moved_bits(&mut self) {
        let n = self.moved_flag.len();
        let full_words = n >> 6;
        let flags = self.moved_flag.as_slice();
        for w in 0..full_words {
            let base = w << 6;
            let mut word = 0u64;
            for b in 0..64 {
                word |= (unsafe { *flags.get_unchecked(base + b) } as u64) << b;
            }
            self.moved_bits[w] = word;
        }
        let rem_base = full_words << 6;
        let mut tail = 0u64;
        for (b, &f) in flags[rem_base..].iter().enumerate() {
            tail |= (f as u64) << b;
        }
        self.moved_bits[full_words] = tail;
        self.moved_bits[full_words + 1] = 0;
    }

    /// Iterate occupied column indices `tx` in `[x0..=x1]` on row `gy` using the
    /// L1-resident row bitmask (`trailing_zeros` skips empty cells in ~1 cycle!).
    #[inline]
    pub fn for_each_occupied_in_row(&self, gy: usize, x0: usize, x1: usize, mut f: impl FnMut(usize)) {
        let words = &self.row_mask[gy];
        let w0 = x0 >> 6;
        let w1 = x1 >> 6;
        if w0 == w1 {
            let lo = x0 & 63;
            let hi = x1 & 63;
            let mask = if hi == 63 { !0u64 << lo } else { ((1u64 << (hi + 1)) - 1) & (!0u64 << lo) };
            let mut bits = words[w0] & mask;
            let base = w0 << 6;
            while bits != 0 {
                let tz = bits.trailing_zeros() as usize;
                f(base + tz);
                bits &= bits - 1;
            }
        } else {
            let mut bits = words[w0] & (!0u64 << (x0 & 63));
            let base0 = w0 << 6;
            while bits != 0 {
                let tz = bits.trailing_zeros() as usize;
                f(base0 + tz);
                bits &= bits - 1;
            }
            for (w, &word) in words.iter().enumerate().take(w1).skip(w0 + 1) {
                let mut bw = word;
                let base = w << 6;
                while bw != 0 {
                    let tz = bw.trailing_zeros() as usize;
                    f(base + tz);
                    bw &= bw - 1;
                }
            }
            let hi = x1 & 63;
            let hi_mask = if hi == 63 { !0u64 } else { (1u64 << (hi + 1)) - 1 };
            let mut bits2 = words[w1] & hi_mask;
            let base1 = w1 << 6;
            while bits2 != 0 {
                let tz = bits2.trailing_zeros() as usize;
                f(base1 + tz);
                bits2 &= bits2 - 1;
            }
        }
    }
}

#[inline]
pub fn cell_xy(x: f32, y: f32) -> (usize, usize) {
    let cx = ((x / CELL_SIZE) as usize).min(GRID_DIM - 1);
    let cy = ((y / CELL_SIZE) as usize).min(GRID_DIM - 1);
    (cx, cy)
}

/// 2D Morton Z-order code for 9-bit cell coordinates `(0..400)` -> 18-bit key.
/// Keeps spatially adjacent viewers adjacent in traversal order for L1/L2 cache locality.
#[inline]
pub fn morton2d(x: u32, y: u32) -> u32 {
    #[inline]
    fn part1by1(mut n: u32) -> u32 {
        n &= 0x0000_03FF;
        n = (n | (n << 8)) & 0x00FF_00FF;
        n = (n | (n << 4)) & 0x0F0F_0F0F;
        n = (n | (n << 2)) & 0x3333_3333;
        (n | (n << 1)) & 0x5555_5555
    }
    part1by1(x) | (part1by1(y) << 1)
}

/// Minimum and maximum squared 1D distance from `v` to interval `[low, high]`.
#[inline(always)]
pub fn axis_bounds(v: f32, low: f32, high: f32) -> (f32, f32) {
    let l = low - v;
    let h = v - high;
    let near = l.max(h).max(0.0);
    let far = (-l).max(-h);
    (near * near, far * far)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn axis_bounds_exact_on_intervals() {
        // Inside interval [10, 20] at 12: min_d = 0, max_d = 8 -> (0, 64)
        assert_eq!(axis_bounds(12.0, 10.0, 20.0), (0.0, 64.0));
        // Left of interval [10, 20] at 7: min_d = 3, max_d = 13 -> (9, 169)
        assert_eq!(axis_bounds(7.0, 10.0, 20.0), (9.0, 169.0));
        // Right of interval [10, 20] at 25: min_d = 5, max_d = 15 -> (25, 225)
        assert_eq!(axis_bounds(25.0, 10.0, 20.0), (25.0, 225.0));
    }

    #[test]
    fn morton2d_preserves_quadrants() {
        assert_eq!(morton2d(0, 0), 0);
        assert_eq!(morton2d(1, 0), 1);
        assert_eq!(morton2d(0, 1), 2);
        assert_eq!(morton2d(1, 1), 3);
        assert_ne!(morton2d(200, 399), morton2d(399, 200));
    }
}
