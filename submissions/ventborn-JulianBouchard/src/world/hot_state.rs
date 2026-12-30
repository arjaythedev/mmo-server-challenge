use super::walker::Walker;
use super::SLOTS_PER_TASK;
use crate::combat::weapon_reach::WeaponReach;
use crate::game::creature::Creature;
use crate::game::food_cells::Cell;
use crate::net::MAX_PLAYERS;
use rayon::prelude::*;

const NEVER: u32 = u32::MAX;
const EATS_NOTHING: f32 = -1.0;

#[derive(Clone)]
pub struct FightStatus {
    pub can_fight_from: u32,
    pub size: f32,
}

impl FightStatus {
    const ABSENT: FightStatus = FightStatus {
        can_fight_from: NEVER,
        size: 0.0,
    };
}

pub struct HotState {
    pub walkers: Vec<Walker>,
    next_change: Vec<u32>,
    pub fight_status: Vec<FightStatus>,
    pub squared_bite_reach: Vec<[f32; 2]>,
    pub weapon_reach: Vec<WeaponReach>,
    pub seen_food_cell: Vec<Option<Cell>>,
}

pub struct HotSlot<'a> {
    pub next_change: &'a mut u32,
    walker: &'a mut Walker,
    fight_status: &'a mut FightStatus,
    squared_bite_reach: &'a mut [f32; 2],
    weapon_reach: &'a mut WeaponReach,
}

impl HotSlot<'_> {
    pub fn update(&mut self, creature: &Creature) {
        let health = &creature.health;
        self.walker.update(creature);
        self.fight_status.can_fight_from = if health.is_egg() {
            NEVER
        } else {
            health.shield_until.max(health.bounce_until)
        };
        self.fight_status.size = creature.size();
        self.weapon_reach.face = f32::NAN;
        let bite_reach = creature.bite_reach();
        *self.squared_bite_reach = [false, true].map(|meat| {
            if health.is_egg() || !creature.genes.eats(meat) {
                EATS_NOTHING
            } else {
                bite_reach * bite_reach
            }
        });
    }
}

impl HotState {
    pub fn new() -> HotState {
        HotState {
            walkers: vec![Walker::default(); MAX_PLAYERS],
            next_change: vec![NEVER; MAX_PLAYERS],
            fight_status: vec![FightStatus::ABSENT; MAX_PLAYERS],
            squared_bite_reach: vec![[EATS_NOTHING; 2]; MAX_PLAYERS],
            weapon_reach: vec![WeaponReach::UNKNOWN; MAX_PLAYERS],
            seen_food_cell: vec![None; MAX_PLAYERS],
        }
    }

    pub fn par_due_slots<'a, T: Send>(
        &'a mut self,
        tick: u32,
        alongside: impl IndexedParallelIterator<Item = T> + 'a,
    ) -> impl ParallelIterator<Item = (u32, HotSlot<'a>, T)> {
        self.next_change
            .par_iter_mut()
            .zip(&mut self.walkers)
            .zip(&mut self.fight_status)
            .zip(&mut self.squared_bite_reach)
            .zip(&mut self.weapon_reach)
            .zip(alongside)
            .enumerate()
            .with_min_len(SLOTS_PER_TASK)
            .filter(move |(_, (((((next_change, _), _), _), _), _))| **next_change <= tick)
            .map(|(slot, (hot, other))| {
                let ((((next_change, walker), fight_status), squared_bite_reach), weapon_reach) = hot;
                let hot_slot = HotSlot {
                    next_change,
                    walker,
                    fight_status,
                    squared_bite_reach,
                    weapon_reach,
                };
                (slot as u32, hot_slot, other)
            })
    }

    pub fn update(&mut self, slot: u32, creature: &Creature) {
        let s = slot as usize;
        self.next_change[s] = 0;
        HotSlot {
            next_change: &mut self.next_change[s],
            walker: &mut self.walkers[s],
            fight_status: &mut self.fight_status[s],
            squared_bite_reach: &mut self.squared_bite_reach[s],
            weapon_reach: &mut self.weapon_reach[s],
        }
        .update(creature);
    }

    pub fn clear(&mut self, slot: u32) {
        let s = slot as usize;
        self.walkers[s] = Walker::default();
        self.next_change[s] = NEVER;
        self.fight_status[s].can_fight_from = NEVER;
        self.squared_bite_reach[s] = [EATS_NOTHING; 2];
        self.seen_food_cell[s] = None;
    }
}

impl Default for HotState {
    fn default() -> Self {
        Self::new()
    }
}
