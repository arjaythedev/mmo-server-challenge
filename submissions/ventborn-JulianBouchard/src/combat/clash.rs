use super::fighter_grid::Contact;
use super::stance::Strike;
use crate::game::creature::Creature;
use crate::game::genes::Perk;
use crate::game::health::{Health, MAX_COUNTED_NEIGHBOURS};
use crate::game::parts::SHELL;
use crate::net::server_frames;
use crate::world::updates::NearbyEvent;
use crate::world::World;

const NEIGHBOUR_DISTANCE: f32 = 60.0;
const MAX_NEIGHBOURS_IN_DUEL: usize = 2;
const MAX_DAMAGE_SHARE_IN_CROWD: f32 = 0.4;
const UNHURT_TOLERANCE: f32 = 0.5;
const AMBUSH_DAMAGE_FACTOR: f32 = 2.0;
const LEECH_SHARE: f32 = 0.5;
const VENOM_POISON: f32 = 7.0;

pub struct Combatant<'a> {
    pub slot: u32,
    creature: &'a Creature,
    full_health: f32,
    pub health: Health,
    pub neighbours: usize,
}

impl<'a> Combatant<'a> {
    pub fn new(slot: u32, world: &'a World) -> Combatant<'a> {
        let creature = &world.creatures[slot as usize];
        let mut neighbours = 0;
        world.grid.visit_some_within(
            world.crowd.position(slot),
            NEIGHBOUR_DISTANCE,
            MAX_COUNTED_NEIGHBOURS,
            |_| neighbours += 1,
        );
        Combatant {
            slot,
            creature,
            full_health: creature.full_health(),
            health: creature.health.clone(),
            neighbours,
        }
    }

    fn has(&self, perk: Perk) -> bool {
        self.creature.genes.has(perk)
    }

    fn lose_health(&mut self, damage: f32, attacker: &Combatant, tick: u32) {
        self.health.points -= damage;
        self.health.last_attacker = attacker.creature.id;
        self.health.hurt_at = tick;
    }

    fn poison(&mut self, amount: f32) {
        self.health.poison = self.health.poison.max(self.creature.poison_taken(amount));
    }

    fn hit_event(&self, target: &Combatant, strike: &Strike) -> NearbyEvent {
        let health_left = target.health.points / target.full_health;
        NearbyEvent {
            at: (strike.x, strike.y),
            actors: [self.slot, target.slot],
            urgent: false,
            frame: server_frames::hit(self.creature.id, target.creature.id, strike, health_left),
        }
    }
}

pub fn apply_strike(
    tick: u32,
    mut strike: Strike,
    attacker: &mut Combatant,
    target: &mut Combatant,
    events: &mut Vec<NearbyEvent>,
) {
    let target_unhurt = target.health.points >= target.full_health - UNHURT_TOLERANCE;
    if target_unhurt && attacker.has(Perk::Ambush) {
        strike.damage *= AMBUSH_DAMAGE_FACTOR;
    }
    strike.damage = limit_damage_in_crowd(strike.damage, target.neighbours, target.full_health);
    if attacker.has(Perk::Leech) && attacker.health.points > 0.0 {
        attacker.health.heal(strike.damage * LEECH_SHARE, attacker.full_health);
    }
    if target.has(Perk::Venom) && !attacker.health.is_egg() {
        attacker.poison(VENOM_POISON);
        attacker.health.last_attacker = target.creature.id;
    }
    if strike.reflected > 0.0 && !attacker.health.is_egg() {
        attacker.lose_health(strike.reflected, target, tick);
        let reflection = Strike {
            part: SHELL,
            damage: strike.reflected,
            blocked: false,
            ..strike
        };
        events.push(target.hit_event(attacker, &reflection));
    }
    target.lose_health(strike.damage, attacker, tick);
    target.poison(strike.poison);
    events.push(attacker.hit_event(target, &strike));
}

fn limit_damage_in_crowd(damage: f32, neighbours: usize, full_health: f32) -> f32 {
    if neighbours > MAX_NEIGHBOURS_IN_DUEL {
        damage.min(full_health * MAX_DAMAGE_SHARE_IN_CROWD)
    } else {
        damage
    }
}

pub fn pair_up<'a>(
    contacts: impl Iterator<Item = &'a Contact>,
    paired: &mut [bool],
    search_all_foes: impl Fn(u32, &[bool]) -> Option<u32>,
) -> Vec<(u32, u32)> {
    let mut pairs = vec![];
    for contact in contacts {
        if paired[contact.slot as usize] {
            continue;
        }
        let foe = contact.first_free_foe(paired).or_else(|| {
            if contact.has_more_foes {
                search_all_foes(contact.slot, paired)
            } else {
                None
            }
        });
        if let Some(foe) = foe {
            paired[contact.slot as usize] = true;
            paired[foe as usize] = true;
            pairs.push((contact.slot, foe));
        }
    }
    for &(a, b) in &pairs {
        paired[a as usize] = false;
        paired[b as usize] = false;
    }
    pairs
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_single_hit_kills_a_healthy_creature_in_a_crowd() {
        assert_eq!(limit_damage_in_crowd(120.0, 2, 50.0), 120.0);
        assert_eq!(limit_damage_in_crowd(120.0, 3, 50.0), 20.0);
        assert_eq!(limit_damage_in_crowd(8.0, 9, 50.0), 8.0);
    }
}
