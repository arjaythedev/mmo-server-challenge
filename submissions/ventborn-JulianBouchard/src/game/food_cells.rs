use std::ops::RangeInclusive;

pub type Cell = (i32, i32);

pub const CELL_SIZE: f32 = 100.0;
pub const CELLS_PER_SIDE: i32 = 100;
pub const CELL_COUNT: usize = (CELLS_PER_SIDE * CELLS_PER_SIDE) as usize;
const VIEW_CELLS: i32 = 2;
pub const MAX_CELLS_IN_VIEW: usize = ((2 * VIEW_CELLS + 1) * (2 * VIEW_CELLS + 1)) as usize;

pub fn cell_at((x, y): (f32, f32)) -> Cell {
    let along = |v: f32| ((v / CELL_SIZE) as i32).clamp(0, CELLS_PER_SIDE - 1);
    (along(x), along(y))
}

pub fn cell_index((column, row): Cell) -> usize {
    (row * CELLS_PER_SIDE + column) as usize
}

pub fn sees_cell(viewer: Cell, cell: Cell) -> bool {
    (viewer.0 - cell.0).abs() <= VIEW_CELLS && (viewer.1 - cell.1).abs() <= VIEW_CELLS
}

pub fn view_span(along: i32) -> RangeInclusive<i32> {
    (along - VIEW_CELLS).max(0)..=(along + VIEW_CELLS).min(CELLS_PER_SIDE - 1)
}
