use crate::game::terrain::WORLD_SIZE;
use crate::net::protocol::RECORD_BYTES;
use crate::net::server_frames::player_record;
use rayon::prelude::*;

pub const ROW_HEIGHT: f32 = 50.0;
const COLUMN_WIDTH: f32 = 12.5;
pub const ROWS: usize = (WORLD_SIZE / ROW_HEIGHT) as usize + 1;
pub const COLUMNS: usize = (WORLD_SIZE / COLUMN_WIDTH) as usize + 1;
pub const SIMD_LANES: usize = 16;
const RECORD_PADDING: usize = SIMD_LANES * RECORD_BYTES + 16;
const NOWHERE: (f32, f32) = (f32::INFINITY, f32::INFINITY);

pub fn row_of(y: f32) -> usize {
    (y.max(0.0) * (1.0 / ROW_HEIGHT)) as usize
}

pub fn column_of(x: f32) -> usize {
    (x.max(0.0) * (1.0 / COLUMN_WIDTH)) as usize
}

pub struct SortedTable {
    pub x: Vec<f32>,
    pub y: Vec<f32>,
    pub previous_x: Vec<f32>,
    pub previous_y: Vec<f32>,
    pub slots: Vec<u32>,
    pub records: Vec<u8>,
    cell_starts: Vec<u32>,
    slots_by_row: Vec<(u32, (f32, f32))>,
}

pub struct PlayerColumns<'a> {
    pub present: &'a [u32],
    pub positions: &'a [(f32, f32)],
    pub previous_positions: &'a [(f32, f32)],
    pub ids: &'a [u32],
    pub flags: &'a [u8],
}

struct UnfilledRow<'a> {
    first_index: usize,
    cell_starts: &'a mut [u32],
    x: &'a mut [f32],
    y: &'a mut [f32],
    previous_x: &'a mut [f32],
    previous_y: &'a mut [f32],
    slots: &'a mut [u32],
    records: &'a mut [u8],
}

impl SortedTable {
    pub fn new() -> SortedTable {
        SortedTable {
            x: vec![],
            y: vec![],
            previous_x: vec![],
            previous_y: vec![],
            slots: vec![],
            records: vec![],
            cell_starts: vec![0; ROWS * COLUMNS + 2],
            slots_by_row: vec![],
        }
    }

    pub fn cell_starts_in(&self, row: usize) -> &[u32; COLUMNS + 1] {
        self.cell_starts[row * COLUMNS..][..COLUMNS + 1].try_into().unwrap()
    }

    pub fn rebuild(&mut self, players: &PlayerColumns) {
        let count = players.present.len();
        self.resize(count);
        let row_ends = self.sort_by_row(players);
        let slots_by_row = std::mem::take(&mut self.slots_by_row);
        self.split_into_rows(&row_ends)
            .into_par_iter()
            .for_each(|row| row.fill(&slots_by_row, players));
        self.slots_by_row = slots_by_row;
        self.cell_starts[ROWS * COLUMNS..].fill(count as u32);
    }

    fn resize(&mut self, count: usize) {
        for column in [&mut self.x, &mut self.y, &mut self.previous_x, &mut self.previous_y] {
            column.resize(count + SIMD_LANES, f32::INFINITY);
        }
        self.slots.resize(count, 0);
        self.records.resize(count * RECORD_BYTES + RECORD_PADDING, 0);
        self.slots_by_row.resize(count, (0, NOWHERE));
    }

    fn sort_by_row(&mut self, players: &PlayerColumns) -> [usize; ROWS] {
        let mut row_ends = [0usize; ROWS];
        for &slot in players.present {
            row_ends[row_of(players.positions[slot as usize].1)] += 1;
        }
        let mut total = 0;
        for end in &mut row_ends {
            total += *end;
            *end = total;
        }
        let mut next = row_ends;
        for &slot in players.present.iter().rev() {
            let position = players.positions[slot as usize];
            let next = &mut next[row_of(position.1)];
            *next -= 1;
            self.slots_by_row[*next] = (slot, position);
        }
        row_ends
    }

    fn split_into_rows(&mut self, row_ends: &[usize; ROWS]) -> Vec<UnfilledRow<'_>> {
        let mut x = &mut self.x[..];
        let mut y = &mut self.y[..];
        let mut previous_x = &mut self.previous_x[..];
        let mut previous_y = &mut self.previous_y[..];
        let mut slots = &mut self.slots[..];
        let mut records = &mut self.records[..];
        let mut first_index = 0;
        self.cell_starts
            .as_chunks_mut::<COLUMNS>()
            .0
            .iter_mut()
            .zip(row_ends)
            .map(|(cell_starts, &end)| {
                let count = end - first_index;
                let row = UnfilledRow {
                    first_index,
                    cell_starts,
                    x: split_front(&mut x, count),
                    y: split_front(&mut y, count),
                    previous_x: split_front(&mut previous_x, count),
                    previous_y: split_front(&mut previous_y, count),
                    slots: split_front(&mut slots, count),
                    records: split_front(&mut records, count * RECORD_BYTES),
                };
                first_index = end;
                row
            })
            .collect()
    }
}

fn split_front<'a, T>(rest: &mut &'a mut [T], count: usize) -> &'a mut [T] {
    rest.split_off_mut(..count).expect("rows add up to the whole table")
}

impl UnfilledRow<'_> {
    fn fill(mut self, slots_by_row: &[(u32, (f32, f32))], players: &PlayerColumns) {
        let in_row = &slots_by_row[self.first_index..][..self.slots.len()];
        let mut next_in_cell = self.write_cell_starts(in_row);
        for &(slot, (x, y)) in in_row {
            let next = &mut next_in_cell[column_of(x)];
            let (i, s) = (*next as usize, slot as usize);
            *next += 1;
            self.x[i] = x;
            self.y[i] = y;
            (self.previous_x[i], self.previous_y[i]) = players.previous_positions[s];
            self.slots[i] = slot;
            let record = player_record(players.ids[s], (x, y), players.flags[s]);
            self.records[i * RECORD_BYTES..][..RECORD_BYTES].copy_from_slice(&record);
        }
    }

    fn write_cell_starts(&mut self, in_row: &[(u32, (f32, f32))]) -> [u32; COLUMNS] {
        let mut cells = [0u32; COLUMNS];
        for &(_, (x, _)) in in_row {
            cells[column_of(x)] += 1;
        }
        let mut total = 0;
        for (start, cell) in self.cell_starts.iter_mut().zip(&mut cells) {
            *start = self.first_index as u32 + total;
            let count = std::mem::replace(cell, total);
            total += count;
        }
        cells
    }
}

impl Default for SortedTable {
    fn default() -> Self {
        Self::new()
    }
}
