//! Spatial grid: live players counting-sorted by (50-unit cell, phase = slot % 4), rebuilt every tick.

use crate::players::Players;
use crate::wire::record;

pub const CELL: f32 = 50.0;
pub const GRID: usize = 200;

/// Cell index along one axis: floor(v / 50) clamped to 0..=199 (the cast saturates negatives and NaN to 0).
pub(crate) fn axis(v: f32) -> usize {
    ((v / CELL) as usize).min(GRID - 1)
}

pub fn cell_of(x: f32, y: f32) -> usize {
    axis(y) * GRID + axis(x)
}

/// Bucket b = cell * 4 + phase. Members are stored in bucket order, ascending slot within a bucket,
/// so one row of cells (all phases) is one contiguous range.
pub struct Grid {
    start: Vec<u32>,
    key: Vec<u32>,
    slot: Vec<u32>,
    x: Vec<f32>,
    y: Vec<f32>,
    rec: Vec<[u8; 13]>,
}

impl Grid {
    /// `cap` is the slot count (`Players::alive.len()`).
    pub fn new(cap: usize) -> Self {
        Grid {
            start: vec![0; GRID * GRID * 4 + 1],
            key: vec![0; cap],
            slot: vec![0; cap],
            x: vec![0.0; cap],
            y: vec![0.0; cap],
            rec: vec![[0; 13]; cap],
        }
    }

    /// `sort` then `encode`.
    pub fn build(&mut self, p: &Players, tick: u32) {
        self.sort(p);
        self.encode(p, tick);
    }

    /// Counting-sorts the live players: positions, slots and the (cell, phase) runs.
    pub fn sort(&mut self, p: &Players) {
        self.start.fill(0);
        for s in 0..p.alive.len() {
            if p.alive[s] {
                let k = cell_of(p.x[s], p.y[s]) * 4 + s % 4;
                self.key[s] = k as u32;
                self.start[k] += 1;
            }
        }
        // inclusive prefix sums: start[k] = end of bucket k, then filling backwards leaves it at the start
        for k in 1..self.start.len() {
            self.start[k] += self.start[k - 1];
        }
        for s in (0..p.alive.len()).rev() {
            if p.alive[s] {
                let k = self.key[s] as usize;
                self.start[k] -= 1;
                let i = self.start[k] as usize;
                self.slot[i] = s as u32;
                (self.x[i], self.y[i]) = (p.x[s], p.y[s]);
            }
        }
    }

    /// Pre-encodes each sorted player's 13-byte record with its `flags` at `tick`.
    pub fn encode(&mut self, p: &Players, tick: u32) {
        // the end sentinel bucket holds the member count after the sort
        for i in 0..self.start[GRID * GRID * 4] as usize {
            let s = self.slot[i] as usize;
            self.rec[i] = record(p.id[s], self.x[i], self.y[i], p.flags(s, tick));
        }
    }

    pub fn run(&self, cell: usize, phase: usize) -> std::ops::Range<usize> {
        let k = cell * 4 + phase;
        self.start[k] as usize..self.start[k + 1] as usize
    }

    pub fn slot(&self, i: usize) -> usize {
        self.slot[i] as usize
    }

    pub fn xy(&self, i: usize) -> (f32, f32) {
        (self.x[i], self.y[i])
    }

    pub fn rec(&self, i: usize) -> &[u8; 13] {
        &self.rec[i]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cell_of_clamps_edges() {
        assert_eq!(cell_of(0.0, 0.0), 0);
        assert_eq!(cell_of(10000.0, 10000.0), 199 * 200 + 199);
        assert_eq!(cell_of(49.99, 50.0), GRID);
        assert_eq!(cell_of(-3.0, 10000.0), 199 * GRID);
    }
}
