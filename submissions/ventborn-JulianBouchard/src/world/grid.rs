use crate::game::geometry::distance_squared;
use crate::game::terrain::WORLD_SIZE;
use rayon::prelude::*;

pub const CELL_SIZE: f32 = 50.0;
pub const CELLS_PER_SIDE: usize = (WORLD_SIZE / CELL_SIZE) as usize + 1;
const SLOTS_PER_CHUNK: usize = 2048;
const ROWS_PER_TASK: usize = 4;

#[derive(Clone, Copy, Default)]
pub struct GridEntry {
    pub slot: u32,
    pub x: f32,
    pub y: f32,
}

pub struct Grid {
    chunks: Vec<SlotChunk>,
    entries: Vec<GridEntry>,
    cell_starts: Vec<u32>,
}

struct SlotChunk {
    entries: Vec<GridEntry>,
    row_ends: Vec<u32>,
}

struct UnfilledRow<'a> {
    row: usize,
    first_entry: u32,
    entries: &'a mut [GridEntry],
    cell_starts: &'a mut [u32],
}

pub fn cell_along(v: f32) -> usize {
    ((v.max(0.0) / CELL_SIZE) as usize).min(CELLS_PER_SIDE - 1)
}

impl SlotChunk {
    fn sort_by_row(&mut self, first_slot: usize, positions: &[(f32, f32)]) {
        self.row_ends.fill(0);
        let present = || positions.iter().enumerate().filter(|(_, at)| at.0.is_finite());
        for (_, &(_, y)) in present() {
            self.row_ends[cell_along(y) + 1] += 1;
        }
        for row in 1..=CELLS_PER_SIDE {
            self.row_ends[row] += self.row_ends[row - 1];
        }
        self.entries
            .resize(self.row_ends[CELLS_PER_SIDE] as usize, GridEntry::default());
        for (i, &(x, y)) in present() {
            let next = &mut self.row_ends[cell_along(y)];
            self.entries[*next as usize] = GridEntry {
                slot: (first_slot + i) as u32,
                x,
                y,
            };
            *next += 1;
        }
    }

    fn row(&self, row: usize) -> &[GridEntry] {
        let start = if row == 0 { 0 } else { self.row_ends[row - 1] as usize };
        &self.entries[start..self.row_ends[row] as usize]
    }
}

impl UnfilledRow<'_> {
    fn fill(self, chunks: &[SlotChunk]) {
        let in_row = || chunks.iter().flat_map(|chunk| chunk.row(self.row));
        let mut cell_ends = [0u32; CELLS_PER_SIDE];
        in_row().for_each(|entry| cell_ends[cell_along(entry.x)] += 1);
        let mut total = 0;
        for (start, end) in self.cell_starts.iter_mut().zip(&mut cell_ends) {
            *start = self.first_entry + total;
            total += *end;
            *end = total;
        }
        for entry in in_row() {
            let end = &mut cell_ends[cell_along(entry.x)];
            *end -= 1;
            self.entries[*end as usize] = *entry;
        }
    }
}

impl Grid {
    pub fn new(slots: usize) -> Grid {
        let empty_chunk = || SlotChunk {
            entries: vec![],
            row_ends: vec![0; CELLS_PER_SIDE + 1],
        };
        Grid {
            chunks: (0..slots.div_ceil(SLOTS_PER_CHUNK)).map(|_| empty_chunk()).collect(),
            entries: vec![],
            cell_starts: vec![0; CELLS_PER_SIDE * CELLS_PER_SIDE + 1],
        }
    }

    pub fn rebuild(&mut self, positions: &[(f32, f32)]) {
        self.chunks
            .par_iter_mut()
            .zip(positions.par_chunks(SLOTS_PER_CHUNK))
            .enumerate()
            .for_each(|(i, (chunk, positions))| chunk.sort_by_row(i * SLOTS_PER_CHUNK, positions));
        let total = self.chunks.iter().map(|chunk| chunk.entries.len()).sum();
        self.entries.resize(total, GridEntry::default());
        self.cell_starts[CELLS_PER_SIDE * CELLS_PER_SIDE] = total as u32;
        let chunks = &self.chunks;
        split_into_rows(chunks, &mut self.entries, &mut self.cell_starts)
            .into_par_iter()
            .with_min_len(ROWS_PER_TASK)
            .for_each(|row| row.fill(chunks));
    }

    pub fn cell(&self, row: usize, column: usize) -> &[GridEntry] {
        let cell = row * CELLS_PER_SIDE + column;
        &self.entries[self.cell_starts[cell] as usize..self.cell_starts[cell + 1] as usize]
    }

    #[inline]
    pub fn visit_within(&self, (x, y): (f32, f32), radius: f32, mut visit: impl FnMut(u32, f32)) {
        let (left, right) = (cell_along(x - radius), cell_along(x + radius));
        for row in cell_along(y - radius)..=cell_along(y + radius) {
            let first = self.cell_starts[row * CELLS_PER_SIDE + left] as usize;
            let end = self.cell_starts[row * CELLS_PER_SIDE + right + 1] as usize;
            for other in &self.entries[first..end] {
                let distance_squared = distance_squared((other.x, other.y), (x, y));
                if distance_squared <= radius * radius {
                    visit(other.slot, distance_squared);
                }
            }
        }
    }

    pub fn visit_some_within(&self, (x, y): (f32, f32), radius: f32, limit: usize, mut visit: impl FnMut(u32)) {
        let home = (cell_along(y) as i32, cell_along(x) as i32);
        let mut left = limit;
        for ring in 0..=(radius / CELL_SIZE).ceil() as i32 {
            for (row, column) in cells_in_ring(home, ring) {
                for other in self.cell(row, column) {
                    if distance_squared((other.x, other.y), (x, y)) > radius * radius {
                        continue;
                    }
                    visit(other.slot);
                    left -= 1;
                    if left == 0 {
                        return;
                    }
                }
            }
        }
    }
}

fn split_into_rows<'a>(
    chunks: &[SlotChunk],
    mut entries: &'a mut [GridEntry],
    cell_starts: &'a mut [u32],
) -> Vec<UnfilledRow<'a>> {
    let mut first_entry = 0;
    cell_starts
        .as_chunks_mut::<CELLS_PER_SIDE>()
        .0
        .iter_mut()
        .enumerate()
        .map(|(row, cell_starts)| {
            let count: usize = chunks.iter().map(|chunk| chunk.row(row).len()).sum();
            let unfilled = UnfilledRow {
                row,
                first_entry,
                entries: entries.split_off_mut(..count).expect("rows add up to all entries"),
                cell_starts,
            };
            first_entry += count as u32;
            unfilled
        })
        .collect()
}

fn cells_in_ring((home_row, home_column): (i32, i32), ring: i32) -> impl Iterator<Item = (usize, usize)> {
    let last = CELLS_PER_SIDE as i32 - 1;
    ((home_row - ring).max(0)..=(home_row + ring).min(last)).flat_map(move |row| {
        let is_edge_row = (row - home_row).abs() == ring;
        let column_step = if is_edge_row { 1 } else { 2 * ring };
        (home_column - ring..=home_column + ring)
            .step_by(column_step as usize)
            .filter(move |column| (0..=last).contains(column))
            .map(move |column| (row as usize, column as usize))
    })
}
