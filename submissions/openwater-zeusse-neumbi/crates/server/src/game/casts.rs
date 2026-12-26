//! Active-cast tracking (`active_casts`) and Archipelago spawns.
//! Split from `sim.rs` (Step 03) to keep every file <= 500 lines.

use super::types::*;

impl super::World {
    /// Track `slot` in `active_casts` (idempotent).
    pub(crate) fn cast_add(&mut self, slot: usize) {
        if slot < self.cast_idx.len() && self.cast_idx[slot] == NONE {
            self.cast_idx[slot] = self.active_casts.len() as u32;
            self.active_casts.push(slot);
        }
    }

    /// Swap-remove `slot` from `active_casts` (idempotent).
    pub(crate) fn cast_remove(&mut self, slot: usize) {
        if slot >= self.cast_idx.len() || self.cast_idx[slot] == NONE {
            return;
        }
        let idx = self.cast_idx[slot] as usize;
        self.cast_idx[slot] = NONE;
        if idx < self.active_casts.len() && self.active_casts[idx] == slot {
            let last = *self.active_casts.last().unwrap();
            self.active_casts.swap_remove(idx);
            if idx < self.active_casts.len() {
                self.cast_idx[last] = idx as u32;
            }
        }
    }
}
