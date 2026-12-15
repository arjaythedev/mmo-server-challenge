//! Core terrain (docs/CORE.md -> Terrain): the optional per-game map that
//! says which *layers* may stand in each 25 x 25 cell of the world.
//!
//! The map file is text: `grid` (400) lines of `grid` hex digits. Line r is
//! y in [25r, 25r + 25), column c is x in [25c, 25c + 25). Each digit is a
//! bitmask of the layers allowed in that cell (bit k = layer k, up to 4
//! layers); `0` is blocked for everyone. No map file means every cell is `1`:
//! layer 0 everywhere, the open world.
//!
//! Two optional header lines may come before the rows:
//!   `free X`     hex bitmask of the layers every new player has (default F:
//!                all of them). Other layers are *locked*: the game unlocks
//!                them per player (by progress, a purchase...), and a LAYER
//!                to a layer the player hasn't unlocked gets REJECT(0x04, 17).
//!                Layer 0 must be free.
//!   `hotspot X`  hex bitmask of the layers whose cells the hotspot may land
//!                in (default: the free layers; must be free layers).
//! The bots are new players: they only ever use free layers.
//!
//! What a layer *means* is the game's business (Tidepool: 0 = on foot,
//! 1 = skiff, 2 = bay boat, 3 = offshore boat). The core only fixes how they
//! move: `core::step_terrain`.
//!
//! Because terrain decides where crowds can stand, it is a lever on crowd
//! density, so the bots check every map against the rules in `validate`.

mod field;
mod parse;
mod validate;

#[cfg(test)]
mod tests;

pub use field::Field;

use crate::core::core;
/// Most layers a map can use (a hex digit has 4 bits).
pub const MAX_LAYERS: u8 = 4;
/// Distance value for "can't get there" in a `Field`.
pub const FAR: u16 = u16::MAX;

#[derive(Clone, Debug, PartialEq)]
pub struct TerrainMap {
    /// one bitmask per cell, row-major: index = r * grid + c
    pub cells: Vec<u8>,
    pub grid: usize,
    /// layers in use: highest allowed bit + 1 (at least 1)
    pub layers: u8,
    /// true when this is the default all-'1' map (no file)
    pub open: bool,
    /// layers every new player has (bit k = layer k); the rest are locked
    pub free: u8,
    /// layers whose cells the hotspot may land in (a subset of `free`)
    pub hot: u8,
}

/// Summary of a valid map.
#[derive(Clone, Debug)]
pub struct MapStats {
    pub layers: u8,
    pub blocked: usize,
    pub cells: usize,
    pub states: usize,
}

impl MapStats {
    pub fn blocked_share(&self) -> f64 {
        self.blocked as f64 / self.cells as f64
    }
}

impl TerrainMap {
    /// The default map: every cell '1' (layer 0 only).
    pub fn open() -> Self {
        let g = core().terrain.grid;
        TerrainMap { cells: vec![1; g * g], grid: g, layers: 1, open: true, free: 0xF, hot: 0xF }
    }
    /// The same map with its free / hotspot layer masks (header lines).
    pub fn with_layers(mut self, free: u8, hot: u8) -> Self {
        self.free = free & 0xF;
        self.hot = hot & 0xF;
        self
    }

    /// What a new player can use: every cell limited to the free layers.
    /// The bots navigate on this.
    pub fn restricted(&self) -> Self {
        let mut m = Self::from_cells(self.cells.iter().map(|&c| c & self.free).collect());
        m.free = self.free;
        m.hot = self.hot;
        m
    }

    /// Is `layer` free (every new player has it)?
    #[inline]
    pub fn is_free(&self, layer: u8) -> bool {
        layer < MAX_LAYERS && (self.free >> layer) & 1 == 1
    }

    /// Can the hotspot land in this cell (it allows a hotspot layer)?
    #[inline]
    pub fn is_hot(&self, cell: usize) -> bool {
        self.cells[cell] & self.hot != 0
    }

    /// Does the cell holding (x, y) allow a hotspot layer? The cell is
    /// c = clamp(floor(x / 25), 0, 399) in f64 (and r likewise).
    #[inline]
    pub fn hot_at(&self, x: f64, y: f64) -> bool {
        let cs = core().terrain.cell;
        let g = self.grid as i64;
        let cl = |v: f64| ((v / cs).floor() as i64).clamp(0, g - 1);
        self.is_hot((cl(y) * g + cl(x)) as usize)
    }
    /// Set cell (c, r) (tests and generators).
    pub fn set(&mut self, c: usize, r: usize, mask: u8) {
        self.cells[r * self.grid + c] = mask & 0xF;
        let (free, hot) = (self.free, self.hot);
        *self = Self::from_cells(std::mem::take(&mut self.cells)).with_layers(free, hot);
    }

    /// Index of the cell holding (x, y): c = clamp(floor(x / 25), 0, 399),
    /// r likewise, computed in f32 like the movement code (x = 10000 -> 399).
    #[inline]
    pub fn cell_of(x: f32, y: f32) -> usize {
        let t = &core().terrain;
        let cs = t.cell as f32;
        let hi = (t.grid - 1) as f32;
        let c = (x / cs).floor().clamp(0.0, hi) as usize;
        let r = (y / cs).floor().clamp(0.0, hi) as usize;
        r * t.grid + c
    }

    /// Centre of a cell in world units.
    #[inline]
    pub fn centre(&self, cell: usize) -> (f32, f32) {
        let cs = core().terrain.cell as f32;
        (((cell % self.grid) as f32 + 0.5) * cs, ((cell / self.grid) as f32 + 0.5) * cs)
    }

    #[inline]
    pub fn mask(&self, cell: usize) -> u8 {
        self.cells[cell]
    }

    #[inline]
    pub fn allowed(&self, cell: usize, layer: u8) -> bool {
        layer < MAX_LAYERS && (self.cells[cell] >> layer) & 1 == 1
    }

    #[inline]
    pub fn allowed_at(&self, x: f32, y: f32, layer: u8) -> bool {
        self.allowed(Self::cell_of(x, y), layer)
    }

    /// The 4 neighbours of a cell (None past the world edge).
    #[inline]
    pub fn neighbours(&self, cell: usize) -> [Option<usize>; 4] {
        let g = self.grid;
        let (c, r) = (cell % g, cell / g);
        [
            if c + 1 < g { Some(cell + 1) } else { None },
            if c > 0 { Some(cell - 1) } else { None },
            if r + 1 < g { Some(cell + g) } else { None },
            if r > 0 { Some(cell - g) } else { None },
        ]
    }
}
