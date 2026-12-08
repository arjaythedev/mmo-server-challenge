//! O(N) dirty-cell counting-sort spatial grid with 4-phase pre-encoded 13-byte
//! STATE slices, 22 KB L1 row-occupancy bitmask, compile-time cell-pair
//! classifier, and zero-tombstone L1 FlatIdSet.

use crate::core_spec::{CELL_SIZE, GRID_CELLS, GRID_DIM};
use crate::proto::STATE_RECORD;

pub const FL_FRESH: u8 = 1;

/// Cell-pair geometric classes for 25x25 cells (max distance and min distance, AOI_KEEP = 150.25):
/// - OUT:        min_dist > 150.25 (never visible)
/// - SAME:       dc == 0 && dr == 0 (max_dist = 35.35 <= 50.0 -> ALWAYS NEAR)
/// - MIXED:      min_dist <= 50.0, not same cell (max_dist <= 111.8 <= 150.0 -> ALWAYS VISIBLE, near check only for off-phase)
/// - FAR_INSIDE: min_dist > 50.0 && max_dist <= 150.0 (ALWAYS VISIBLE & ALWAYS FAR -> ZERO distance math, bulk memcpy phase slice!)
/// - FAR_EDGE:   min_dist > 50.0 && max_dist > 150.0 && min_dist <= 150.25 (ALWAYS FAR -> boundary d2 check!)
pub const CLASS_OUT: u8 = 0;
pub const CLASS_SAME: u8 = 1;
pub const CLASS_MIXED: u8 = 2;
pub const CLASS_FAR_INSIDE: u8 = 3;
pub const CLASS_FAR_EDGE: u8 = 4;

const fn build_cell_class_table() -> [[u8; 8]; 8] {
    let mut t = [[CLASS_OUT; 8]; 8];
    let mut dc = 0usize;
    while dc < 8 {
        let mut dr = 0usize;
        while dr < 8 {
            if dc == 0 && dr == 0 {
                t[dc][dr] = CLASS_SAME;
            } else {
                let min_dx = if dc > 0 { dc - 1 } else { 0 };
                let min_dy = if dr > 0 { dr - 1 } else { 0 };
                let min_d2_cells = min_dx * min_dx + min_dy * min_dy;
                let max_d2_cells = (dc + 1) * (dc + 1) + (dr + 1) * (dr + 1);
                // 50 / 25 = 2 -> 4; 150 / 25 = 6 -> 36; sqrt(37)*25 = 152.07 > 150.25
                if min_d2_cells > 36 {
                    t[dc][dr] = CLASS_OUT;
                } else if min_d2_cells <= 4 {
                    // Notice: max_d2_cells <= 20 <= 36 for all cells with min_d2_cells <= 4!
                    t[dc][dr] = CLASS_MIXED;
                } else if max_d2_cells <= 36 {
                    t[dc][dr] = CLASS_FAR_INSIDE;
                } else {
                    t[dc][dr] = CLASS_FAR_EDGE;
                }
            }
            dr += 1;
        }
        dc += 1;
    }
    t
}

pub static CELL_CLASS: [[u8; 8]; 8] = build_cell_class_table();

#[derive(Clone, Copy, Default)]
pub struct CellMeta {
    /// Start index into grid arrays for each of the 4 phases, plus end of phase 3 (`p[4]`).
    pub p: [u32; 5],
    /// Non-zero if any player in this cell has FL_CHANGED or FL_CHAT this tick.
    pub special: u8,
}

impl CellMeta {
    #[inline]
    pub fn phase_range(&self, phase: usize) -> (usize, usize) {
        (self.p[phase] as usize, self.p[phase + 1] as usize)
    }
}

/// 400 rows x 7 u64 words (448 bits/row = 22.4 KB total, L1-cache resident!).
pub const ROW_WORDS: usize = 7;

pub struct SpatialGrid {
    pub meta: Vec<CellMeta>,
    pub row_mask: Vec<[u64; ROW_WORDS]>,
    active_cells: Vec<u32>,
    counts: Vec<[u16; 4]>,
    write_pos: Vec<[u32; 4]>,
    // Packed in (cell, phase) order:
    pub items: Vec<u32>,
    pub px: Vec<f32>,
    pub py: Vec<f32>,
    pub gid: Vec<u32>,
    pub fl: Vec<u8>,
    /// Flat contiguous pre-encoded 13-byte STATE records: 13 bytes per grid item!
    pub recs_bytes: Vec<u8>,
    // Scratch per-slot cell index (also used for spatial viewer ordering!)
    pub slot_cell: Vec<u32>,
}

impl SpatialGrid {
    pub fn new() -> Self {
        SpatialGrid {
            meta: vec![CellMeta::default(); GRID_CELLS],
            row_mask: vec![[0u64; ROW_WORDS]; GRID_DIM],
            active_cells: Vec::with_capacity(8192),
            counts: vec![[0u16; 4]; GRID_CELLS],
            write_pos: vec![[0u32; 4]; GRID_CELLS],
            items: Vec::with_capacity(4096),
            px: Vec::with_capacity(4096),
            py: Vec::with_capacity(4096),
            gid: Vec::with_capacity(4096),
            fl: Vec::with_capacity(4096),
            recs_bytes: Vec::with_capacity(4096 * STATE_RECORD),
            slot_cell: Vec::with_capacity(4096),
        }
    }

    /// O(N) dirty-cell counting sort + in-place 13-byte STATE record encoding.
    #[allow(clippy::too_many_arguments)]
    pub fn rebuild(
        &mut self,
        tick: u32,
        alive: &[bool],
        ids: &[u32],
        xs: &[f32],
        ys: &[f32],
        flags: &[u8],
        join_tick: &[u32],
        slot_recs: &mut [[u8; STATE_RECORD]],
    ) {
        // 1. Clear ONLY previously occupied cells (O(active_cells), NOT O(160_000)!)
        for &c in &self.active_cells {
            let cu = c as usize;
            self.meta[cu] = CellMeta::default();
            self.counts[cu] = [0; 4];
            let r = cu / GRID_DIM;
            let col = cu % GRID_DIM;
            self.row_mask[r][col >> 6] &= !(1u64 << (col & 63));
        }
        self.active_cells.clear();

        let n_slots = alive.len();
        if self.slot_cell.len() < n_slots {
            self.slot_cell.resize(n_slots, 0);
        }

        // 2. Count players per (cell, phase) and track active cells + row bitmask
        let mut total_alive = 0usize;
        for i in 0..n_slots {
            if !alive[i] {
                continue;
            }
            let cx = ((xs[i] / CELL_SIZE) as usize).min(GRID_DIM - 1);
            let cy = ((ys[i] / CELL_SIZE) as usize).min(GRID_DIM - 1);
            let cell = cy * GRID_DIM + cx;
            self.slot_cell[i] = cell as u32;
            let ph = (ids[i] & 3) as usize;
            let cnt = &mut self.counts[cell];
            if cnt[0] == 0 && cnt[1] == 0 && cnt[2] == 0 && cnt[3] == 0 {
                self.active_cells.push(cell as u32);
                self.row_mask[cy][cx >> 6] |= 1u64 << (cx & 63);
            }
            cnt[ph] += 1;
            total_alive += 1;
        }

        // 3. Prefix sum over active cells only
        let mut cursor = 0u32;
        for &c in &self.active_cells {
            let cu = c as usize;
            let cnt = self.counts[cu];
            let p0 = cursor;
            let p1 = p0 + cnt[0] as u32;
            let p2 = p1 + cnt[1] as u32;
            let p3 = p2 + cnt[2] as u32;
            let p4 = p3 + cnt[3] as u32;
            self.meta[cu].p = [p0, p1, p2, p3, p4];
            self.write_pos[cu] = [p0, p1, p2, p3];
            cursor = p4;
        }

        // 4. Resize flat output arrays (no zeroing overhead after capacity grows)
        self.items.resize(total_alive, 0);
        self.px.resize(total_alive, 0.0);
        self.py.resize(total_alive, 0.0);
        self.gid.resize(total_alive, 0);
        self.fl.resize(total_alive, 0);
        self.recs_bytes.resize(total_alive * STATE_RECORD, 0);

        // 5. Scatter & encode 13-byte STATE records in one cache-friendly pass!
        for i in 0..n_slots {
            if !alive[i] {
                continue;
            }
            let cell = self.slot_cell[i] as usize;
            let id = ids[i];
            let ph = (id & 3) as usize;
            let dst = self.write_pos[cell][ph] as usize;
            self.write_pos[cell][ph] = (dst + 1) as u32;

            let x = xs[i];
            let y = ys[i];
            let st = flags[i];
            let f = if tick.wrapping_sub(join_tick[i]) < 4 { FL_FRESH } else { 0 };
            if f != 0 {
                self.meta[cell].special |= f;
            }

            self.items[dst] = i as u32;
            self.px[dst] = x;
            self.py[dst] = y;
            self.gid[dst] = id;
            self.fl[dst] = f;

            let mut rec = [0u8; STATE_RECORD];
            rec[0..4].copy_from_slice(&id.to_le_bytes());
            rec[4..8].copy_from_slice(&x.to_le_bytes());
            rec[8..12].copy_from_slice(&y.to_le_bytes());
            rec[12] = st;
            slot_recs[i] = rec;

            let off = dst * STATE_RECORD;
            self.recs_bytes[off..off + STATE_RECORD].copy_from_slice(&rec);
        }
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

// ------------------------------------------------------------ FlatIdSet

/// Zero-tombstone open-addressed hash set for non-zero `u32` player IDs using
/// Knuth Algorithm R backward-shift deletion. Compact & L1-cache resident!
pub struct FlatIdSet {
    table: Vec<u32>,
    len: usize,
}

impl Default for FlatIdSet {
    fn default() -> Self {
        FlatIdSet { table: vec![0; 16], len: 0 }
    }
}

impl FlatIdSet {
    #[inline]
    fn hash(id: u32, mask: usize) -> usize {
        (id.wrapping_mul(0x9E37_79B1) >> 16) as usize & mask
    }

    pub fn clear(&mut self) {
        if self.table.len() > 256 {
            self.table = vec![0; 16];
        } else {
            self.table.fill(0);
        }
        self.len = 0;
    }

    #[inline]
    pub fn contains(&self, id: u32) -> bool {
        debug_assert!(id != 0);
        let mask = self.table.len() - 1;
        let mut i = Self::hash(id, mask);
        loop {
            let k = self.table[i];
            if k == id {
                return true;
            }
            if k == 0 {
                return false;
            }
            i = (i + 1) & mask;
        }
    }

    /// Inserts `id`. Returns `true` if `id` was newly inserted, `false` if already present.
    #[inline]
    pub fn insert(&mut self, id: u32) -> bool {
        debug_assert!(id != 0);
        let mask = self.table.len() - 1;
        let mut i = Self::hash(id, mask);
        loop {
            let k = self.table[i];
            if k == id {
                return false;
            }
            if k == 0 {
                self.table[i] = id;
                self.len += 1;
                if self.len * 10 >= self.table.len() * 7 {
                    self.grow();
                }
                return true;
            }
            i = (i + 1) & mask;
        }
    }

    /// Removes `id` using backward-shift deletion (no tombstones!).
    #[inline]
    pub fn remove(&mut self, id: u32) -> bool {
        debug_assert!(id != 0);
        let mask = self.table.len() - 1;
        let mut i = Self::hash(id, mask);
        loop {
            let k = self.table[i];
            if k == 0 {
                return false;
            }
            if k == id {
                break;
            }
            i = (i + 1) & mask;
        }
        self.len -= 1;
        let mut hole = i;
        let mut j = (hole + 1) & mask;
        loop {
            let k = self.table[j];
            if k == 0 {
                self.table[hole] = 0;
                return true;
            }
            let ideal = Self::hash(k, mask);
            // Distance from ideal to j vs ideal to hole (cyclically)
            let dist_j = j.wrapping_sub(ideal) & mask;
            let dist_hole = hole.wrapping_sub(ideal) & mask;
            if dist_hole < dist_j {
                self.table[hole] = k;
                hole = j;
            }
            j = (j + 1) & mask;
        }
    }

    #[cold]
    fn grow(&mut self) {
        let new_cap = self.table.len() * 2;
        let mask = new_cap - 1;
        let mut next = vec![0u32; new_cap];
        for &k in &self.table {
            if k != 0 {
                let mut i = Self::hash(k, mask);
                while next[i] != 0 {
                    i = (i + 1) & mask;
                }
                next[i] = k;
            }
        }
        self.table = next;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core_spec::SplitMix64;
    use std::collections::HashSet;

    #[test]
    fn cell_class_geometry_invariants_hold() {
        for (dc, row) in CELL_CLASS.iter().enumerate() {
            for (dr, &class) in row.iter().enumerate() {
                let min_dx = dc.saturating_sub(1) as f32 * CELL_SIZE;
                let min_dy = dr.saturating_sub(1) as f32 * CELL_SIZE;
                let min_d = (min_dx * min_dx + min_dy * min_dy).sqrt();
                let max_dx = (dc + 1) as f32 * CELL_SIZE;
                let max_dy = (dr + 1) as f32 * CELL_SIZE;
                let max_d = (max_dx * max_dx + max_dy * max_dy).sqrt();
                match class {
                    CLASS_OUT => assert!(min_d > 150.25, "({dc},{dr}) min_d={min_d}"),
                    CLASS_SAME => assert!(max_d <= 50.0, "({dc},{dr}) max_d={max_d}"),
                    CLASS_MIXED => {
                        assert!(min_d <= 50.0, "({dc},{dr}) min_d={min_d}");
                        assert!(max_d <= 150.0, "({dc},{dr}) max_d={max_d}");
                    }
                    CLASS_FAR_INSIDE => {
                        assert!(min_d > 50.0, "({dc},{dr}) min_d={min_d}");
                        assert!(max_d <= 150.0, "({dc},{dr}) max_d={max_d}");
                    }
                    CLASS_FAR_EDGE => {
                        assert!(min_d > 50.0, "({dc},{dr}) min_d={min_d}");
                        assert!(min_d <= 150.25, "({dc},{dr}) min_d={min_d}");
                        assert!(max_d > 150.0, "({dc},{dr}) max_d={max_d}");
                    }
                    _ => unreachable!(),
                }
            }
        }
    }

    #[test]
    fn flat_id_set_matches_std_hashset() {
        let mut rng = SplitMix64(0xCAFE_BABE_1234_5678);
        let mut fast = FlatIdSet::default();
        let mut ref_set = HashSet::new();
        for _ in 0..50_000 {
            let id = rng.below(2000) + 1;
            match rng.below(3) {
                0 => assert_eq!(fast.insert(id), ref_set.insert(id)),
                1 => assert_eq!(fast.remove(id), ref_set.remove(&id)),
                _ => assert_eq!(fast.contains(id), ref_set.contains(&id)),
            }
        }
        assert_eq!(fast.len, ref_set.len());
        for id in 1..=2000u32 {
            assert_eq!(fast.contains(id), ref_set.contains(&id));
        }
    }
}
