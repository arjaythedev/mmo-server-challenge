use super::message_queue::UPDATE_EVERY;
use crate::game::food::{wire_id, Food, FoodChange};
use crate::game::food_cells::{cell_index, sees_cell, view_span, Cell, CELL_COUNT, MAX_CELLS_IN_VIEW};
use crate::net::server_frames;
use std::collections::VecDeque;
use std::ops::Range;

const NO_UPDATE: u32 = u32::MAX;
const EATEN_BY_SOMEONE: u32 = u32::MAX;
const NOT_EATEN: u32 = 0;

#[derive(Clone, Default)]
struct CellUpdate {
    removed: Range<u32>,
    added: Range<u32>,
}

pub struct FoodUpdates {
    recent_changes: VecDeque<Vec<FoodChange>>,
    updates: Vec<CellUpdate>,
    update_by_cell: Vec<u32>,
    frames: Vec<u8>,
    updated_cells: Vec<Cell>,
}

impl FoodUpdates {
    pub fn new() -> FoodUpdates {
        FoodUpdates {
            recent_changes: (0..UPDATE_EVERY).map(|_| vec![]).collect(),
            updates: vec![],
            update_by_cell: vec![NO_UPDATE; CELL_COUNT],
            frames: vec![],
            updated_cells: vec![],
        }
    }

    pub fn rebuild(&mut self, food: &mut Food) {
        self.recent_changes.pop_front();
        self.recent_changes.push_back(std::mem::take(&mut food.changes));
        for cell in self.updated_cells.drain(..) {
            self.update_by_cell[cell_index(cell)] = NO_UPDATE;
        }
        self.updates.clear();
        self.frames.clear();
        let recent_changes = std::mem::take(&mut self.recent_changes);
        let mut changes: Vec<&FoodChange> = recent_changes.iter().flatten().collect();
        changes.sort_by_key(|change| (change.cell, change.id));
        for changes_in_cell in changes.chunk_by(|a, b| a.cell == b.cell) {
            self.add_cell_update(changes_in_cell, food);
        }
        self.recent_changes = recent_changes;
    }

    fn add_cell_update(&mut self, changes: &[&FoodChange], food: &Food) {
        let start = self.frames.len() as u32;
        for changes_of_one in changes.chunk_by(|a, b| a.id == b.id) {
            let (first, last) = (changes_of_one[0], changes_of_one[changes_of_one.len() - 1]);
            if !first.appeared && !last.appeared {
                let eater = if last.eater == NOT_EATEN {
                    NOT_EATEN
                } else {
                    EATEN_BY_SOMEONE
                };
                self.frames
                    .extend_from_slice(&server_frames::food_removed(wire_id(last.id), eater));
            }
        }
        let removed_end = self.frames.len() as u32;
        for changes_of_one in changes.chunk_by(|a, b| a.id == b.id) {
            let last = changes_of_one[changes_of_one.len() - 1];
            if last.appeared {
                let (x, y) = food.position(last.id);
                self.frames
                    .extend_from_slice(&server_frames::food_added(wire_id(last.id), x as u16, y as u16));
            }
        }
        let end = self.frames.len() as u32;
        if end > start {
            let cell = changes[0].cell;
            self.update_by_cell[cell_index(cell)] = self.updates.len() as u32;
            self.updates.push(CellUpdate {
                removed: start..removed_end,
                added: removed_end..end,
            });
            self.updated_cells.push(cell);
        }
    }

    pub fn write<'a>(
        &self,
        food: &Food,
        previous_cell: Option<Cell>,
        cell: Cell,
        outbox: impl FnOnce() -> &'a mut Vec<u8>,
    ) {
        let (updates, count) = self.updates_in_view_of(cell);
        if count == 0 && previous_cell == Some(cell) {
            return;
        }
        let out = outbox();
        let updates = updates[..count].iter().map(|&i| &self.updates[i as usize]);
        updates
            .clone()
            .for_each(|update| self.copy_frames(&update.removed, out));
        if previous_cell != Some(cell) {
            write_new_cells(food, previous_cell, cell, out);
        }
        updates.for_each(|update| self.copy_frames(&update.added, out));
    }

    fn updates_in_view_of(&self, (column, row): Cell) -> ([u32; MAX_CELLS_IN_VIEW + 1], usize) {
        let mut found = [0; MAX_CELLS_IN_VIEW + 1];
        let mut count = 0;
        let columns = view_span(column);
        for row in view_span(row) {
            let cells = cell_index((*columns.start(), row))..=cell_index((*columns.end(), row));
            for &update in &self.update_by_cell[cells] {
                found[count] = update;
                count += (update != NO_UPDATE) as usize;
            }
        }
        (found, count)
    }

    fn copy_frames(&self, range: &Range<u32>, out: &mut Vec<u8>) {
        out.extend_from_slice(&self.frames[range.start as usize..range.end as usize]);
    }
}

fn write_new_cells(food: &Food, previous_cell: Option<Cell>, (column, row): Cell, out: &mut Vec<u8>) {
    for row in view_span(row) {
        for column in view_span(column) {
            if previous_cell.is_none_or(|previous| !sees_cell(previous, (column, row))) {
                server_frames::food_in_cell(out, column as u8, row as u8, food.in_cell((column, row)));
            }
        }
    }
}

impl Default for FoodUpdates {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::game::food_cells::{cell_at, CELLS_PER_SIDE, CELL_SIZE};
    use crate::game::rng::Rng;
    use crate::game::terrain::Terrain;
    use crate::net::protocol::{u16_at, OP_FOOD_ADDED, OP_FOOD_IN_CELL, OP_FOOD_REMOVED};
    use std::collections::HashMap;

    #[derive(Default)]
    struct FoodKnownToClient(HashMap<u16, (f32, f32)>);

    impl FoodKnownToClient {
        fn read(&mut self, frames: &[u8]) {
            let mut at = 0;
            while at < frames.len() {
                let end = at + 2 + u16_at(frames, at) as usize;
                self.read_frame(frames[at + 2], &frames[at + 3..end]);
                at = end;
            }
        }
        fn read_frame(&mut self, op: u8, body: &[u8]) {
            match op {
                OP_FOOD_IN_CELL => {
                    let cell = (body[0] as i32, body[1] as i32);
                    self.0.retain(|_, at| cell_at(*at) != cell);
                    assert_eq!(body[4..].len(), 4 * u16_at(body, 2) as usize);
                    for spot in body[4..].chunks(4) {
                        let x = cell.0 as f32 * CELL_SIZE + spot[2] as f32;
                        let y = cell.1 as f32 * CELL_SIZE + spot[3] as f32;
                        self.0.insert(u16_at(spot, 0), (x, y));
                    }
                }
                OP_FOOD_REMOVED => drop(self.0.remove(&u16_at(body, 0))),
                OP_FOOD_ADDED => {
                    let at = (u16_at(body, 2) as f32, u16_at(body, 4) as f32);
                    self.0.insert(u16_at(body, 0), at);
                }
                other => panic!("unexpected frame {other:x}"),
            }
        }
    }

    fn food_seen_from(food: &Food, cell: Cell) -> HashMap<u16, (f32, f32)> {
        (0..food.ids_by_cell.len())
            .filter(|&i| sees_cell(cell, (i as i32 % CELLS_PER_SIDE, i as i32 / CELLS_PER_SIDE)))
            .flat_map(|i| &food.ids_by_cell[i])
            .map(|&id| (wire_id(id), food.position(id)))
            .collect()
    }

    #[test]
    fn a_walker_always_knows_exactly_the_food_around_them() {
        let terrain = Terrain::parse(include_str!("../../data/terrain.txt"));
        let mut rng = Rng(5);
        let mut food = Food::new(&terrain, &mut rng, (5000.0, 5000.0));
        let mut updates = FoodUpdates::new();
        let mut known = FoodKnownToClient::default();
        let mut previous_cell = None;
        let mut meals = 0;
        for tick in 1..4000 {
            let me = (
                4000.0 + (tick as f32 * 5.0) % 2000.0,
                4950.0 + (tick / 400) as f32 * 12.0,
            );
            if tick % 1200 == 0 {
                food.move_bloom((5200.0, 5000.0), &terrain, &mut rng);
            }
            food.regrow_plants(tick, &terrain, &mut rng);
            food.rot_meat(tick);
            if tick % 50 == 0 {
                food.drop_meat(tick, (me.0 + 60.0, me.1), 6, &terrain, &mut rng);
            }
            if let Some(bite) = food.take_bite(tick, me, 20.0, 1, |_| true) {
                meals += 1;
                known.0.remove(&bite.wire_id);
            }
            updates.rebuild(&mut food);
            if tick % UPDATE_EVERY != 0 {
                continue;
            }
            let (cell, mut frames) = (cell_at(me), vec![]);
            updates.write(&food, previous_cell, cell, || &mut frames);
            previous_cell = Some(cell);
            known.read(&frames);
            known.0.retain(|_, at| sees_cell(cell_at(*at), cell));
            assert_eq!(known.0, food_seen_from(&food, cell), "tick {tick}");
        }
        assert!(meals > 20, "only {meals} meals");
    }
}
