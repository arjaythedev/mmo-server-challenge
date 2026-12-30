use super::growth::base_health;
use super::parts::{fin_healing, Part};

pub const SHIELD_TICKS: u32 = 60;
pub const HATCHES_AFTER_SOUP: u32 = u32::MAX;
pub const MAX_COUNTED_NEIGHBOURS: usize = 8;
const EGG_TICKS: u32 = 50;
const BOUNCE_TICKS: u32 = 8;
const CROWD_SHIELD_PER_NEIGHBOUR: u32 = 5;
const POISON_PER_TICK: f32 = 0.25;

#[derive(Clone)]
pub struct Health {
    pub points: f32,
    pub last_sent: [u16; 2],
    pub egg_until: u32,
    pub shield_until: u32,
    pub bounce_until: u32,
    pub poison: f32,
    pub spit_ready_at: [u32; 4],
    pub last_attacker: u32,
    pub hurt_at: u32,
}

impl Health {
    pub fn newborn(tick: u32) -> Health {
        Health {
            points: base_health(0),
            last_sent: [0; 2],
            egg_until: 0,
            shield_until: tick + SHIELD_TICKS,
            bounce_until: 0,
            poison: 0.0,
            spit_ready_at: [0; 4],
            last_attacker: 0,
            hurt_at: tick,
        }
    }

    pub fn is_egg(&self) -> bool {
        self.egg_until != 0
    }

    pub fn is_egg_waiting_for_soup(&self) -> bool {
        self.egg_until == HATCHES_AFTER_SOUP
    }

    #[cfg(test)]
    pub fn can_fight(&self, tick: u32) -> bool {
        !self.is_egg() && tick >= self.shield_until && tick >= self.bounce_until
    }

    pub fn heal(&mut self, amount: f32, full: f32) {
        self.points = (self.points + amount).min(full);
    }

    pub fn advance(&mut self, tick: u32, full: f32, regrowth: f32, sides: &[Part; 4]) -> bool {
        if self.is_egg() {
            if tick >= self.egg_until {
                self.egg_until = 0;
                self.shield_until = tick + SHIELD_TICKS;
                self.points = full;
            }
            return false;
        }
        if self.poison > 0.0 {
            self.poison -= POISON_PER_TICK;
            self.points -= POISON_PER_TICK;
        }
        if self.points > 0.0 {
            self.heal(regrowth + fin_healing(sides), full);
        }
        self.points <= 0.0
    }

    pub fn bounce(&mut self, tick: u32, neighbours: usize) {
        self.bounce_until = tick + BOUNCE_TICKS;
        let crowd_shield = crowd_shield_ticks(neighbours);
        if crowd_shield > 0 {
            self.shield_until = self.shield_until.max(self.bounce_until + crowd_shield);
        }
    }

    pub fn become_egg(&mut self, tick: u32) {
        self.points = 0.0;
        self.poison = 0.0;
        self.egg_until = tick + EGG_TICKS;
        self.last_attacker = 0;
    }

    pub fn flags(&self, tick: u32, level: u16) -> u8 {
        level as u8
            | (self.is_egg() as u8) << 4
            | ((tick < self.shield_until) as u8) << 5
            | ((tick < self.bounce_until) as u8) << 6
            | ((self.poison > 0.0) as u8) << 7
    }
}

fn crowd_shield_ticks(neighbours: usize) -> u32 {
    CROWD_SHIELD_PER_NEIGHBOUR * (neighbours.min(MAX_COUNTED_NEIGHBOURS) as u32).saturating_sub(2)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_clash_in_a_crowd_gives_a_shield_and_a_duel_does_not() {
        let ticks_until_free = |neighbours| {
            let mut health = Health::newborn(0);
            health.bounce(100, neighbours);
            (100..300).find(|&tick| health.can_fight(tick)).unwrap() - 100
        };
        assert_eq!(ticks_until_free(2), BOUNCE_TICKS);
        assert!(ticks_until_free(2) < ticks_until_free(3) && ticks_until_free(3) < ticks_until_free(6));
        assert_eq!(ticks_until_free(8), ticks_until_free(500));
        let mut newborn = Health::newborn(100);
        newborn.bounce(100, 3);
        assert!(!newborn.can_fight(159) && newborn.can_fight(160));
    }

    #[test]
    fn the_dead_hatch_again_healed_and_shielded() {
        let mut health = Health::newborn(0);
        let sides = [Part::default(); 4];
        assert!(!health.can_fight(59) && health.can_fight(60));
        health.points = 0.2;
        health.poison = 5.0;
        assert!(health.advance(100, 71.0, 0.0, &sides));
        health.become_egg(100);
        assert!((101..150).all(|tick| !health.advance(tick, 71.0, 0.0, &sides) && health.is_egg()));
        health.advance(150, 71.0, 0.0, &sides);
        assert!(!health.is_egg() && health.points == 71.0);
        assert!(!health.can_fight(200) && health.can_fight(210));
    }
}
