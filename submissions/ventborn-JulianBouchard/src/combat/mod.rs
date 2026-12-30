pub mod clash;
pub mod fighter_grid;
pub mod shots;
pub mod stance;
#[cfg(test)]
mod tests;
pub mod weapon_reach;

use crate::game::geometry::normalize;
use crate::game::health::Health;
use crate::game::parts::SPITTER;
use crate::net::server_frames;
use crate::world::message_queue::MessageBatch;
use crate::world::updates::NearbyEvent;
use crate::world::World;
use clash::{apply_strike, pair_up, Combatant};
use fighter_grid::Contact;
use rayon::prelude::*;
use shots::{Shot, SHOT_TICKS};
use stance::{Stance, Strike};
use weapon_reach::WeaponReach;

const SLOTS_PER_TASK: usize = 1024;
const PAIRS_PER_TASK: usize = 64;
const SHOTS_PER_TASK: usize = 64;
const SPIT_REST_TICKS: u32 = 28;
const AIM_EVERY: u32 = 4;
const FIRST_FIGHTER_STRIDE: usize = 7919;

struct Spit {
    slot: u32,
    side: usize,
    angle: f32,
}

#[derive(Default)]
struct FightersFound {
    slots: Vec<u32>,
    contacts: Vec<Contact>,
    spits: Vec<Spit>,
}

struct ClashResults {
    healths: Vec<[(u32, Health); 2]>,
    events: Vec<NearbyEvent>,
    messages: MessageBatch,
}

impl World {
    pub(crate) fn fight(&mut self) {
        self.fighters.rebuild(&self.grid, &self.hot.fight_status, self.tick);
        self.advance_shots();
        let (contacts, spits) = self.find_contacts_and_spits();
        self.fire(spits);
        self.resolve_clashes(contacts);
    }

    fn stance(&self, slot: u32) -> Stance {
        let creature = &self.creatures[slot as usize];
        let (x, y) = self.crowd.position(slot);
        Stance {
            slot,
            x,
            y,
            face: self.hot.walkers[slot as usize].face,
            size: creature.size(),
            damage_factor: creature.damage_factor(),
            sides: creature.genes.sides,
        }
    }

    fn advance_shots(&mut self) {
        let tick = self.tick;
        let mut shots = std::mem::take(&mut self.shots);
        let hits: Vec<Option<(u32, Strike)>> = shots
            .par_iter_mut()
            .with_min_len(SHOTS_PER_TASK)
            .map(|shot| {
                let from = (shot.x, shot.y);
                let target = self.fighters.advance_shot(shot)?;
                let strike = self
                    .stance(target)
                    .struck_by(SPITTER, shot.damage, shot.poison, 0.0, from);
                Some((target, strike))
            })
            .collect();
        for (shot, hit) in shots.iter().zip(&hits) {
            if let &Some((target, strike)) = hit {
                self.apply_shot(shot, target, strike);
            }
        }
        let mut hits = hits.iter();
        shots.retain(|shot| hits.next().expect("one result per shot").is_none() && tick < shot.ends);
        self.shots = shots;
    }

    fn apply_shot(&mut self, shot: &Shot, target: u32, strike: Strike) {
        let shooter = self.players[shot.shooter as usize].as_ref();
        if shooter.is_none_or(|player| player.id != shot.shooter_id) {
            return;
        }
        let mut attacker = Combatant::new(shot.shooter, self);
        let mut target = Combatant::new(target, self);
        let mut events = vec![];
        apply_strike(self.tick, strike, &mut attacker, &mut target, &mut events);
        let healths = [(attacker.slot, attacker.health), (target.slot, target.health)];
        self.events.extend(events);
        self.set_healths(healths);
    }

    fn set_healths(&mut self, healths: [(u32, Health); 2]) {
        for (slot, health) in healths {
            let creature = &mut self.creatures[slot as usize];
            creature.health = health;
            self.hot.update(slot, creature);
        }
    }

    fn find_contacts_and_spits(&mut self) -> (Vec<Contact>, Vec<Spit>) {
        let mut reaches = std::mem::take(&mut self.hot.weapon_reach);
        let found: Vec<FightersFound> = reaches
            .par_chunks_mut(SLOTS_PER_TASK)
            .enumerate()
            .map(|(chunk, reaches)| self.find_fighters_in(chunk * SLOTS_PER_TASK, reaches))
            .collect();
        self.hot.weapon_reach = reaches;

        let first_slot = self.first_fighter_this_tick(&found);
        let mut contacts = vec![];
        let mut spits = vec![];
        for chunk in found {
            contacts.extend(chunk.contacts);
            spits.extend(chunk.spits);
        }
        let split = contacts.partition_point(|contact: &Contact| contact.slot < first_slot);
        contacts.rotate_left(split);
        (contacts, spits)
    }

    fn find_fighters_in(&self, first_slot: usize, reaches: &mut [WeaponReach]) -> FightersFound {
        let mut found = FightersFound::default();
        let statuses = &self.hot.fight_status[first_slot..][..reaches.len()];
        for (i, reach) in reaches.iter_mut().enumerate() {
            if statuses[i].can_fight_from > self.tick {
                continue;
            }
            let slot = (first_slot + i) as u32;
            found.slots.push(slot);
            if reach.face != self.hot.walkers[slot as usize].face {
                *reach = WeaponReach::of(&self.stance(slot));
            }
            found
                .contacts
                .extend(self.fighters.contact_of(slot, self.crowd.position(slot), reach));
            if (self.tick + slot).is_multiple_of(AIM_EVERY) {
                self.aim_spitters(slot, &mut found.spits);
            }
        }
        found
    }

    fn first_fighter_this_tick(&self, found: &[FightersFound]) -> u32 {
        let count: usize = found.iter().map(|chunk| chunk.slots.len()).sum();
        let mut index = (self.tick as usize * FIRST_FIGHTER_STRIDE) % count.max(1);
        for chunk in found {
            if let Some(&slot) = chunk.slots.get(index) {
                return slot;
            }
            index -= chunk.slots.len();
        }
        0
    }

    fn aim_spitters(&self, slot: u32, spits: &mut Vec<Spit>) {
        let creature = &self.creatures[slot as usize];
        for side in 0..4 {
            if creature.genes.sides[side].kind != SPITTER || self.tick < creature.health.spit_ready_at[side] {
                continue;
            }
            let step_of = |foe: u32| self.hot.walkers[foe as usize].step();
            if let Some(angle) = self.fighters.aim(&self.stance(slot), side, step_of) {
                spits.push(Spit { slot, side, angle });
            }
        }
    }

    fn fire(&mut self, spits: Vec<Spit>) {
        for Spit { slot, side, angle } in spits {
            let stance = self.stance(slot);
            let spitter = stance.sides[side];
            let creature = &mut self.creatures[slot as usize];
            creature.health.spit_ready_at[side] = self.tick + SPIT_REST_TICKS;
            let shot = Shot {
                shooter: slot,
                shooter_id: creature.id,
                x: stance.x,
                y: stance.y,
                angle,
                damage: spitter.spit_damage(stance.damage_factor),
                poison: spitter.spit_poison(),
                ends: self.tick + SHOT_TICKS,
            };
            self.events.push(NearbyEvent {
                at: (shot.x, shot.y),
                actors: [slot, slot],
                urgent: true,
                frame: server_frames::shot(&shot),
            });
            self.shots.push(shot);
        }
    }

    fn resolve_clashes(&mut self, contacts: Vec<Contact>) {
        let mut paired = std::mem::take(&mut self.paired);
        let pairs = pair_up(contacts.iter(), &mut paired, |slot, paired| {
            self.fighters.first_free_foe_touched(&self.stance(slot), paired)
        });
        self.paired = paired;
        let clashes: Vec<ClashResults> = pairs
            .par_chunks(PAIRS_PER_TASK)
            .map(|pairs| {
                let mut results = ClashResults {
                    healths: Vec::with_capacity(PAIRS_PER_TASK),
                    events: vec![],
                    messages: MessageBatch::new(),
                };
                for &(a, b) in pairs {
                    self.clash(a, b, &mut results);
                }
                results
            })
            .collect();
        for results in clashes {
            for healths in results.healths {
                self.set_healths(healths);
            }
            self.events.extend(results.events);
            self.message_batches.push(results.messages);
        }
    }

    fn clash(&self, a: u32, b: u32, results: &mut ClashResults) {
        let (stance_a, stance_b) = (self.stance(a), self.stance(b));
        let (mut a, mut b) = (Combatant::new(a, self), Combatant::new(b, self));
        let (dx, dy) = match normalize(stance_b.x - stance_a.x, stance_b.y - stance_a.y) {
            (0.0, 0.0) => (1.0, 0.0),
            towards_b => towards_b,
        };
        for (combatant, sign) in [(&mut a, -1.0), (&mut b, 1.0)] {
            combatant.health.bounce(self.tick, combatant.neighbours);
            let bounce = server_frames::bounce(dx * sign, dy * sign);
            results.messages.send_now(combatant.slot, bounce);
        }
        for strike in stance_a.strikes_on(&stance_b) {
            apply_strike(self.tick, strike, &mut a, &mut b, &mut results.events);
        }
        for strike in stance_b.strikes_on(&stance_a) {
            apply_strike(self.tick, strike, &mut b, &mut a, &mut results.events);
        }
        results.healths.push([(a.slot, a.health), (b.slot, b.health)]);
    }
}
