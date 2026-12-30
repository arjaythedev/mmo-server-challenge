use super::message_queue::MessageBatch;
use super::World;
use crate::game::food::{is_meat, Bite};
use crate::game::food_cells::CELLS_PER_SIDE;
use crate::net::server_frames;
use rayon::prelude::*;

const MEAL_HEALING: f32 = 4.0;
const MAX_BITE_REACH: f32 = 63.0;

impl World {
    pub(super) fn feed(&mut self) {
        self.food.regrow_plants(self.tick, &self.terrain, &mut self.rng);
        self.food.rot_meat(self.tick);
        let mut messages = MessageBatch::new();
        for slot in self.slots_with_food_in_reach() {
            let creature = &self.creatures[slot as usize];
            let bite = self.food.take_bite(
                self.tick,
                self.crowd.position(slot),
                creature.bite_reach(),
                creature.id,
                |meat| creature.genes.eats(meat),
            );
            if let Some(bite) = bite {
                messages.send_now(slot, server_frames::food_removed(bite.wire_id, creature.id));
                self.eat(slot, bite);
            }
        }
        self.message_batches.push(messages);
    }

    fn slots_with_food_in_reach(&self) -> Vec<u32> {
        let (food, squared_bite_reach) = (&self.food, &self.hot.squared_bite_reach);
        let mut slots: Vec<u32> = food
            .ids_by_cell
            .par_iter()
            .with_min_len(CELLS_PER_SIDE as usize)
            .flat_map_iter(|ids| ids.iter())
            .fold(Vec::new, |mut slots, &id| {
                self.grid
                    .visit_within(food.position(id), MAX_BITE_REACH, |slot, distance_squared| {
                        if distance_squared <= squared_bite_reach[slot as usize][is_meat(id) as usize] {
                            slots.push(slot);
                        }
                    });
                slots
            })
            .flatten_iter()
            .collect();
        slots.sort_unstable();
        slots.dedup();
        slots
    }

    fn eat(&mut self, slot: u32, bite: Bite) {
        let creature = &mut self.creatures[slot as usize];
        creature.genes.eat(bite.from_bloom, bite.meat, &mut self.rng);
        if creature.genes.has_offer() && !creature.genes.player_chooses {
            creature.genes.choose_part_automatically(&mut self.rng);
            self.appearance_changed.push(slot);
        }
        creature.health.heal(MEAL_HEALING, creature.full_health());
        creature.grow(self.tick, 1 + bite.meat as u16);
        if !creature.genes.player_chooses && creature.evolve(self.tick, self.rng.index_below(3) as u8 + 1) {
            self.appearance_changed.push(slot);
        }
        self.hot.update(slot, creature);
        self.progress_changed.push(slot);
    }
}
