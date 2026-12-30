use super::genes::{Evolution, Genes, Perk, EYES, HUNTER, SKIN, TEETH};
use super::growth::{base_bite_reach, base_health, body_size, food_for_level, level_for_food, MAX_LEVEL};
use super::health::{Health, HATCHES_AFTER_SOUP, SHIELD_TICKS};
use super::parts::{fin_healing, poison_share_felt};

const SHIELD_TICKS_WHILE_CHOOSING: u32 = 200;
const HEALTH_PER_SKIN: f32 = 6.0;
const DAMAGE_PER_TEETH: f32 = 0.06;
const BITE_REACH_PER_EYES: f32 = 0.12;
const HIDE_HEALTH: f32 = 50.0;
const GULPER_REACH_FACTOR: f32 = 2.0;
const HUNTER_DAMAGE_FACTOR: f32 = 1.25;
const CRUSHER_DAMAGE_FACTOR: f32 = 1.4;
const REGROW_AFTER_TICKS: u32 = 60;
const REGROWTH_PER_TICK: f32 = 0.5;
const NEVER: u32 = u32::MAX;

pub struct Creature {
    pub id: u32,
    pub eaten: u16,
    pub progress_unsent: bool,
    pub genes: Genes,
    pub health: Health,
}

impl Creature {
    pub fn newborn(id: u32, tick: u32) -> Creature {
        Creature {
            id,
            eaten: 0,
            progress_unsent: false,
            genes: Genes::default(),
            health: Health::newborn(tick),
        }
    }

    pub fn level(&self) -> u16 {
        level_for_food(self.eaten, self.genes.food_percent())
    }

    pub fn size(&self) -> f32 {
        body_size(self.level())
    }

    pub fn full_health(&self) -> f32 {
        base_health(self.level())
            + HEALTH_PER_SKIN * self.genes.trait_points(SKIN)
            + if self.genes.has(Perk::Hide) { HIDE_HEALTH } else { 0.0 }
    }

    pub fn bite_reach(&self) -> f32 {
        base_bite_reach(self.level())
            * (1.0 + BITE_REACH_PER_EYES * self.genes.trait_points(EYES))
            * if self.genes.has(Perk::Gulper) {
                GULPER_REACH_FACTOR
            } else {
                1.0
            }
    }

    pub fn damage_factor(&self) -> f32 {
        let from_diet = if self.genes.diet == HUNTER {
            HUNTER_DAMAGE_FACTOR
        } else {
            1.0
        };
        let from_perk = if self.genes.has(Perk::Crusher) {
            CRUSHER_DAMAGE_FACTOR
        } else {
            1.0
        };
        from_diet * from_perk * (1.0 + DAMAGE_PER_TEETH * self.genes.trait_points(TEETH))
    }

    pub fn poison_taken(&self, amount: f32) -> f32 {
        amount * poison_share_felt(&self.genes.sides)
    }

    pub fn pending_evolution(&self) -> Option<Evolution> {
        self.genes.pending_evolution(self.level())
    }

    pub fn grow(&mut self, tick: u32, food: u16) {
        let most_food = food_for_level(MAX_LEVEL, self.genes.food_percent());
        let had_no_choice = self.pending_evolution().is_none();
        self.eaten = (self.eaten + food).min(most_food);
        if had_no_choice && self.pending_evolution().is_some() {
            self.health.shield_until = tick + SHIELD_TICKS_WHILE_CHOOSING;
        }
        self.progress_unsent = true;
    }

    pub fn evolve(&mut self, tick: u32, pick: u8) -> bool {
        let evolved = self.genes.evolve(pick, self.level());
        if evolved {
            self.health.shield_until = tick + SHIELD_TICKS;
            self.health.points = self.full_health();
            self.progress_unsent = true;
        }
        evolved
    }

    pub fn lay_egg(&mut self, tick: u32, kept_side: u8) -> bool {
        if self.level() < MAX_LEVEL || self.health.is_egg() {
            return false;
        }
        let Some(child) = self.genes.next_generation(kept_side as usize) else {
            return false;
        };
        self.genes = child;
        self.eaten = 0;
        self.progress_unsent = true;
        self.health = Health {
            points: 0.0,
            egg_until: HATCHES_AFTER_SOUP,
            ..Health::newborn(tick)
        };
        true
    }

    pub fn finish_soup(&mut self, tick: u32, traits: [u8; 4]) -> bool {
        let accepted = self.genes.take_soup_traits(traits);
        if accepted {
            self.health.points = self.full_health();
            self.health.last_sent = [0; 2];
            if self.health.is_egg_waiting_for_soup() {
                self.health.egg_until = tick;
            }
        }
        accepted
    }

    pub fn advance(&mut self, tick: u32) -> bool {
        let calm = tick.saturating_sub(self.health.hurt_at) > REGROW_AFTER_TICKS;
        let regrowth = if calm && self.genes.has(Perk::Regrow) {
            REGROWTH_PER_TICK
        } else {
            0.0
        };
        let full = self.full_health();
        let died = self.health.advance(tick, full, regrowth, &self.genes.sides);
        if died {
            self.health.become_egg(tick);
            self.genes.clear_offer();
            self.progress_unsent = true;
        }
        died
    }

    pub fn next_change(&self, tick: u32) -> u32 {
        let health = &self.health;
        let if_later = |due: u32| if due > tick { due } else { NEVER };
        let next_timer = if_later(health.shield_until).min(if_later(health.bounce_until));
        if self.health_to_send() != health.last_sent {
            return tick + 1;
        }
        if health.is_egg() {
            return next_timer.min(health.egg_until.max(tick + 1));
        }
        let wounded = health.points < self.full_health();
        let healing = wounded && fin_healing(&self.genes.sides) > 0.0;
        if health.poison > 0.0 || health.points <= 0.0 || healing {
            return tick + 1;
        }
        if wounded && self.genes.has(Perk::Regrow) {
            next_timer.min((health.hurt_at + REGROW_AFTER_TICKS + 1).max(tick + 1))
        } else {
            next_timer
        }
    }

    pub fn take_health_update(&mut self, tick: u32, is_update_tick: bool) -> Option<[u16; 2]> {
        let current = self.health_to_send();
        let last = self.health.last_sent;
        if current == last {
            return None;
        }
        let urgent = self.health.hurt_at == tick || current[1] != last[1] || last[0] == 0 || current[0] == 0;
        if !urgent && !is_update_tick {
            return None;
        }
        self.health.last_sent = current;
        Some(current)
    }

    fn health_to_send(&self) -> [u16; 2] {
        [self.health.points.ceil().max(0.0) as u16, self.full_health() as u16]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::game::genes::GRAZER;
    use crate::game::parts::Part;
    use crate::game::rng::Rng;

    fn newborn() -> Creature {
        Creature::newborn(1, 0)
    }

    #[test]
    fn the_first_evolution_opens_at_size_four_and_shields_while_choosing() {
        let mut c = newborn();
        c.grow(1000, food_for_level(3, 100) - 1);
        assert!(!c.evolve(1000, GRAZER) && c.health.can_fight(1000));
        c.grow(1000, 1);
        assert!(!c.health.can_fight(1199) && c.health.can_fight(1200));
        assert!(!c.evolve(1010, 0) && !c.evolve(1010, 4));
        assert!(c.evolve(1010, HUNTER) && !c.evolve(1010, GRAZER));
        assert_eq!(c.level(), 3);
    }

    #[test]
    fn evolving_never_shrinks_anyone_and_hide_adds_health() {
        for diet in 1..=3 {
            let mut c = newborn();
            c.grow(0, food_for_level(5, 100));
            let before = c.level();
            assert!(c.evolve(0, diet));
            assert!(c.level() >= 3 && c.level() <= before);
            c.grow(0, 1000);
            assert_eq!(c.level(), MAX_LEVEL);
            let health_before_perk = c.full_health();
            assert!(c.evolve(0, if diet == 3 { 3 } else { 1 }));
            let added = if diet == HUNTER { 0.0 } else { 50.0 };
            assert_eq!(c.full_health() - health_before_perk, added);
        }
    }

    #[test]
    fn soup_traits_add_health_reach_and_damage() {
        let (plain, mut grown) = (newborn(), newborn());
        assert!(grown.genes.take_soup_traits([1, 1, 1, 1]));
        assert_eq!(grown.full_health() - plain.full_health(), 6.0);
        assert!(grown.bite_reach() > plain.bite_reach() && grown.damage_factor() > plain.damage_factor());
    }

    #[test]
    fn a_laid_egg_waits_unharmed_until_the_soup_is_done() {
        let mut c = newborn();
        c.genes.sides[1] = Part {
            kind: 1,
            power: 2.0,
            rarity: 0,
        };
        assert!(!c.lay_egg(100, 1));
        c.grow(100, 1000);
        assert!(!c.lay_egg(100, 0) && c.lay_egg(100, 1) && !c.lay_egg(100, 1));
        assert!((101..9000).all(|tick| {
            let died = c.advance(tick);
            !died && c.health.is_egg_waiting_for_soup() && !c.health.can_fight(tick)
        }));
        assert!(!c.finish_soup(9000, [3, 3, 3, 3]) && c.health.is_egg_waiting_for_soup());
        assert!(c.finish_soup(9000, [1, 1, 1, 1]));
        c.advance(9000);
        assert!(!c.health.is_egg() && c.health.points == c.full_health());
        assert!(!c.health.can_fight(9059) && c.health.can_fight(9060));
        assert_eq!((c.level(), c.genes.sides[1].power, c.genes.generation), (0, 1.5, 1));
    }

    #[test]
    fn regrowth_waits_until_a_while_after_the_last_hit() {
        let mut c = newborn();
        c.grow(0, 1000);
        assert!(c.evolve(0, GRAZER) && c.evolve(0, 3));
        c.health.points = 20.0;
        c.health.hurt_at = 500;
        c.advance(560);
        assert_eq!(c.health.points, 20.0);
        c.advance(561);
        assert_eq!(c.health.points, 20.5);
    }

    fn random_creature(seed: u64) -> Creature {
        let mut rng = Rng(seed);
        let mut below = |n: u64| (rng.next_u64() % n) as u32;
        let mut c = Creature::newborn(1, 1000);
        c.eaten = below(200) as u16;
        c.genes.sides = [0; 4].map(|_| Part {
            kind: below(7) as u8,
            power: 1.0 + below(4) as f32,
            rarity: 0,
        });
        c.genes.diet = 1 + below(3) as u8;
        c.genes.perk = below(4) as u8;
        c.health.points = 1.0 + below(40) as f32;
        c.health.poison = [0.0, below(12) as f32][below(2) as usize];
        c.health.hurt_at = 1000 - below(100);
        c.health.shield_until = 960 + below(120);
        c.health.bounce_until = 990 + below(20);
        c
    }

    fn visible_state(c: &Creature) -> (f32, f32, u32, u32, [u16; 2]) {
        let health = &c.health;
        let poison = health.poison.max(0.0);
        (
            health.points,
            poison,
            health.egg_until,
            health.shield_until,
            health.last_sent,
        )
    }

    #[test]
    fn skipping_a_creature_until_its_next_change_misses_nothing() {
        let mut skipped = 0;
        for seed in 0..3000 {
            let (mut every_tick, mut when_due) = (random_creature(seed), random_creature(seed));
            let (mut due, mut flags) = (0, 0);
            for tick in 1000..1400 {
                every_tick.advance(tick);
                every_tick.take_health_update(tick, tick % 4 == 0);
                if due <= tick {
                    when_due.advance(tick);
                    when_due.take_health_update(tick, tick % 4 == 0);
                    due = when_due.next_change(tick);
                    flags = when_due.health.flags(tick, when_due.level());
                } else {
                    skipped += 1;
                }
                let expected_flags = every_tick.health.flags(tick, every_tick.level());
                assert_eq!(
                    (visible_state(&when_due), flags),
                    (visible_state(&every_tick), expected_flags),
                    "creature {seed} at tick {tick}"
                );
            }
        }
        assert!(skipped > 3000 * 200, "creatures were hardly ever skipped: {skipped}");
    }
}
