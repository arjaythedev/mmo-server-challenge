use super::food_cells::{cell_at, cell_index, Cell, CELL_COUNT, CELL_SIZE};
use super::hotspot::HOTSPOT_RADIUS;
use super::rng::Rng;
use super::terrain::{Terrain, WORLD_SIZE};
use std::collections::VecDeque;
use std::f32::consts::TAU;

const WILD_COUNT: usize = 5000;
const BLOOM_COUNT: usize = 300;
const MEAT_COUNT: usize = 2000;
const FIRST_BLOOM_ID: usize = WILD_COUNT;
const FIRST_MEAT_ID: usize = WILD_COUNT + BLOOM_COUNT;
const MEAT_ID_FLAG: u16 = 0x8000;
const WILD_REGROW_TICKS: u32 = 600;
const BLOOM_REGROW_TICKS: u32 = 200;
const MEAT_ROT_TICKS: u32 = 700;
const MEAT_DROP_COOLDOWN: u32 = 10;
const MAX_MEAT_PER_CELL: u16 = 5;
const MEAT_SCATTER: f32 = 46.0;
const MEAT_PLACE_ATTEMPTS: usize = 8;

#[derive(Clone, Copy, Default)]
struct Spot {
    x: u8,
    y: u8,
    cell: Cell,
}

pub struct FoodChange {
    pub cell: Cell,
    pub id: u16,
    pub eater: u32,
    pub appeared: bool,
}

pub struct Bite {
    pub wire_id: u16,
    pub from_bloom: bool,
    pub meat: bool,
}

pub struct Food {
    spots: Vec<Spot>,
    pub ids_by_cell: Vec<Vec<u16>>,
    wild_regrowing: VecDeque<(u32, u16)>,
    bloom_regrowing: VecDeque<(u32, u16)>,
    pub changes: Vec<FoodChange>,
    bloom_centre: (f32, f32),
    unused_meat: Vec<u16>,
    meat_rotting: VecDeque<(u32, u16)>,
    meat_rots_at: Vec<u32>,
    last_meat_drop: Vec<u32>,
}

pub fn is_meat(id: u16) -> bool {
    id as usize >= FIRST_MEAT_ID
}

fn is_bloom(id: u16) -> bool {
    (FIRST_BLOOM_ID..FIRST_MEAT_ID).contains(&(id as usize))
}

pub fn wire_id(id: u16) -> u16 {
    if is_meat(id) {
        id | MEAT_ID_FLAG
    } else {
        id
    }
}

impl Food {
    pub fn new(terrain: &Terrain, rng: &mut Rng, bloom_centre: (f32, f32)) -> Food {
        let mut food = Food {
            spots: vec![Spot::default(); WILD_COUNT + BLOOM_COUNT + MEAT_COUNT],
            ids_by_cell: vec![vec![]; CELL_COUNT],
            wild_regrowing: VecDeque::new(),
            bloom_regrowing: VecDeque::new(),
            changes: vec![],
            bloom_centre,
            unused_meat: (FIRST_MEAT_ID as u16..(FIRST_MEAT_ID + MEAT_COUNT) as u16).collect(),
            meat_rotting: VecDeque::new(),
            meat_rots_at: vec![0; MEAT_COUNT],
            last_meat_drop: vec![0; CELL_COUNT],
        };
        (0..FIRST_MEAT_ID as u16).for_each(|id| food.grow_plant(id, terrain, rng));
        food.changes.clear();
        food
    }

    pub fn position(&self, id: u16) -> (f32, f32) {
        let Spot { x, y, cell } = self.spots[id as usize];
        (
            cell.0 as f32 * CELL_SIZE + x as f32,
            cell.1 as f32 * CELL_SIZE + y as f32,
        )
    }

    pub fn in_cell(&self, cell: Cell) -> impl Iterator<Item = (u16, u8, u8)> + '_ {
        self.ids_by_cell[cell_index(cell)].iter().map(|&id| {
            let spot = &self.spots[id as usize];
            (wire_id(id), spot.x, spot.y)
        })
    }

    pub fn move_bloom(&mut self, centre: (f32, f32), terrain: &Terrain, rng: &mut Rng) {
        self.bloom_centre = centre;
        self.bloom_regrowing.clear();
        for id in FIRST_BLOOM_ID as u16..FIRST_MEAT_ID as u16 {
            let cell = self.spots[id as usize].cell;
            if self.ids_by_cell[cell_index(cell)].contains(&id) {
                self.remove(id, 0);
            }
            self.grow_plant(id, terrain, rng);
        }
    }

    pub fn regrow_plants(&mut self, tick: u32, terrain: &Terrain, rng: &mut Rng) {
        while let Some((_, id)) = self.wild_regrowing.pop_front_if(|(due, _)| *due <= tick) {
            self.grow_plant(id, terrain, rng);
        }
        while let Some((_, id)) = self.bloom_regrowing.pop_front_if(|(due, _)| *due <= tick) {
            self.grow_plant(id, terrain, rng);
        }
    }

    pub fn drop_meat(&mut self, tick: u32, at: (f32, f32), pieces: u16, terrain: &Terrain, rng: &mut Rng) {
        let cell = cell_index(cell_at(at));
        let last_drop = self.last_meat_drop[cell];
        if last_drop != 0 && tick - last_drop < MEAT_DROP_COOLDOWN {
            return;
        }
        self.last_meat_drop[cell] = tick;
        let already_there = self.ids_by_cell[cell].iter().filter(|&&id| is_meat(id)).count() as u16;
        for _ in 0..pieces.min(MAX_MEAT_PER_CELL.saturating_sub(already_there)) {
            let Some(id) = self.unused_meat.pop() else { return };
            self.add(id, open_spot_near(at, terrain, rng));
            self.meat_rots_at[id as usize - FIRST_MEAT_ID] = tick + MEAT_ROT_TICKS;
            self.meat_rotting.push_back((tick + MEAT_ROT_TICKS, id));
        }
    }

    pub fn rot_meat(&mut self, tick: u32) {
        while let Some((due, id)) = self.meat_rotting.pop_front_if(|(due, _)| *due <= tick) {
            let rots_at = &mut self.meat_rots_at[id as usize - FIRST_MEAT_ID];
            if *rots_at == due {
                *rots_at = 0;
                self.remove(id, 0);
                self.unused_meat.push(id);
            }
        }
    }

    pub fn take_bite(
        &mut self,
        tick: u32,
        (x, y): (f32, f32),
        reach: f32,
        eater: u32,
        eats: impl Fn(bool) -> bool,
    ) -> Option<Bite> {
        let id = self.first_edible_within((x, y), reach, eats)?;
        self.remove(id, eater);
        if is_meat(id) {
            self.meat_rots_at[id as usize - FIRST_MEAT_ID] = 0;
            self.unused_meat.push(id);
        } else if is_bloom(id) {
            self.bloom_regrowing.push_back((tick + BLOOM_REGROW_TICKS, id));
        } else {
            self.wild_regrowing.push_back((tick + WILD_REGROW_TICKS, id));
        }
        Some(Bite {
            wire_id: wire_id(id),
            from_bloom: is_bloom(id),
            meat: is_meat(id),
        })
    }

    fn first_edible_within(&self, (x, y): (f32, f32), reach: f32, eats: impl Fn(bool) -> bool) -> Option<u16> {
        let first = cell_at((x - reach, y - reach));
        let last = cell_at((x + reach, y + reach));
        let edible = |id: &&u16| {
            let (food_x, food_y) = self.position(**id);
            eats(is_meat(**id)) && (food_x - x).powi(2) + (food_y - y).powi(2) <= reach * reach
        };
        (first.1..=last.1)
            .flat_map(|row| (first.0..=last.0).map(move |column| (column, row)))
            .find_map(|cell| self.ids_by_cell[cell_index(cell)].iter().find(edible).copied())
    }

    fn grow_plant(&mut self, id: u16, terrain: &Terrain, rng: &mut Rng) {
        loop {
            let (x, y) = if is_bloom(id) {
                let angle = rng.fraction() as f32 * TAU;
                let distance = HOTSPOT_RADIUS * rng.fraction().sqrt() as f32;
                (
                    self.bloom_centre.0 + angle.cos() * distance,
                    self.bloom_centre.1 + angle.sin() * distance,
                )
            } else {
                (rng.fraction() as f32 * WORLD_SIZE, rng.fraction() as f32 * WORLD_SIZE)
            };
            let in_world = (0.0..WORLD_SIZE).contains(&x) && (0.0..WORLD_SIZE).contains(&y);
            if in_world && terrain.is_open(x, y, 0) {
                return self.add(id, (x, y));
            }
        }
    }

    fn add(&mut self, id: u16, (x, y): (f32, f32)) {
        let cell = cell_at((x, y));
        self.spots[id as usize] = Spot {
            x: (x % CELL_SIZE) as u8,
            y: (y % CELL_SIZE) as u8,
            cell,
        };
        self.ids_by_cell[cell_index(cell)].push(id);
        self.changes.push(FoodChange {
            cell,
            id,
            eater: 0,
            appeared: true,
        });
    }

    fn remove(&mut self, id: u16, eater: u32) {
        let cell = self.spots[id as usize].cell;
        self.ids_by_cell[cell_index(cell)].retain(|&other| other != id);
        self.changes.push(FoodChange {
            cell,
            id,
            eater,
            appeared: false,
        });
    }
}

fn open_spot_near((x, y): (f32, f32), terrain: &Terrain, rng: &mut Rng) -> (f32, f32) {
    let mut scattered = |v: f32| (v + (rng.fraction() as f32 - 0.5) * MEAT_SCATTER).clamp(0.0, WORLD_SIZE - 1.0);
    (0..MEAT_PLACE_ATTEMPTS)
        .map(|_| (scattered(x), scattered(y)))
        .find(|spot| terrain.is_open(spot.0, spot.1, 0))
        .unwrap_or((x.min(WORLD_SIZE - 1.0), y.min(WORLD_SIZE - 1.0)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn meat_never_piles_up_where_many_die() {
        let terrain = Terrain::parse(include_str!("../../data/terrain.txt"));
        let mut rng = Rng(5);
        let mut food = Food::new(&terrain, &mut rng, (5000.0, 5000.0));
        let meat_lying = |food: &Food| MEAT_COUNT - food.unused_meat.len();
        let at = (4050.0, 4950.0);
        food.drop_meat(100, at, 4, &terrain, &mut rng);
        assert_eq!(meat_lying(&food), 4);
        for i in 1..50 {
            food.drop_meat(100 + i * MEAT_DROP_COOLDOWN, at, 7, &terrain, &mut rng);
        }
        assert_eq!(meat_lying(&food), MAX_MEAT_PER_CELL as usize);
    }
}
