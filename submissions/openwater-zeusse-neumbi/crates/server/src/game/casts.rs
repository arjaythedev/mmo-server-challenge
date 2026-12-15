//! Active-cast tracking (`active_casts`) and Archipelago spawns.
//! Split from `sim.rs` (Step 03) to keep every file <= 500 lines.

use super::types::*;
use tide::terrain;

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

    /// Archipelago spawn: uniform over layer-0 cells, redrawn up to 16
    /// times while within 500u of any Reef Atoll centre.
    pub(crate) fn archipelago_spawn(&mut self) -> (f64, f64) {
        let (mut x, mut y) = (0.0f64, 0.0f64);
        let (mut cx, mut cy) = (0u32, 0u32);
        for attempt in 0..16 {
            let cell = self.spawn_cells[self.rng.below(self.spawn_cells.len() as u32) as usize];
            cx = cell % GRID as u32;
            cy = cell / GRID as u32;
            x = (cx as f64 + self.rng.f64()) * 25.0;
            y = (cy as f64 + self.rng.f64()) * 25.0;
            if attempt == 15 || tide::archipelago::nearest_atoll(x, y).1 >= tide::archipelago::SPAWN_CLEARANCE {
                break;
            }
        }
        // Verify with the stored f32 coordinates (core rule 4); the cell
        // centre is the fallback if f64->f32 rounding crossed a boundary.
        if !self.map.allowed_at(x as f32, y as f32, terrain::LAYER_FOOT) {
            x = (cx as f64 + 0.5) * 25.0;
            y = (cy as f64 + 0.5) * 25.0;
        }
        (x, y)
    }
}
