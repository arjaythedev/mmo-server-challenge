pub const JAW: u8 = 1;
pub const STINGER: u8 = 2;
pub const SHELL: u8 = 3;
pub const SPINES: u8 = 4;
pub const SPITTER: u8 = 5;
pub const FIN: u8 = 6;

pub const MAX_POWER: f32 = 5.0;
pub const BEST_RARITY: u8 = 5;
const POWER_BY_RARITY: [f32; 6] = [1.0, 1.2, 1.45, 1.8, 2.3, 3.0];
const POWER_SHARE_WHEN_STACKED: f32 = 0.35;
const POWER_SHARE_WHEN_INHERITED: f32 = 0.5;

const FIN_HEALING: f32 = 0.05;
const SPIT_DAMAGE: f32 = 14.0;
const DAMAGE_SHARE_BY_WEAPON_COUNT: [f32; 4] = [1.0, 0.8, 0.66, 0.56];

const HIGHEST_RARITY_WITHOUT_BONUS: u8 = 2;
const JAW_PIERCE_BY_BONUS: [f32; 4] = [0.0, 0.3, 0.6, 1.0];
const STINGER_POISON_BY_BONUS: [f32; 4] = [5.0, 10.0, 15.0, 25.0];
const SHELL_REFLECTION_BY_BONUS: [f32; 4] = [0.0, 0.25, 0.5, 1.0];
const SPINES_AGAINST_BIGGER_BY_BONUS: [f32; 4] = [1.0, 1.25, 1.5, 2.0];
const SPIT_POISON_BY_BONUS: [f32; 4] = [0.0, 4.0, 8.0, 15.0];
const FIN_POISON_SHARE_BY_BONUS: [f32; 4] = [1.0, 0.5, 0.25, 0.0];

#[derive(Clone, Copy, Default, PartialEq, Debug)]
pub struct Part {
    pub kind: u8,
    pub power: f32,
    pub rarity: u8,
}

pub struct Weapon {
    pub kind: u8,
    pub side: usize,
    pub distance: f32,
    pub radius: f32,
    pub damage: f32,
    pub poison: f32,
    pub pierce: f32,
    pub against_bigger: f32,
}

const BARE_HEAD: Weapon = Weapon {
    kind: 0,
    side: 0,
    distance: 12.0,
    radius: 6.0,
    damage: 8.0,
    poison: 0.0,
    pierce: 0.0,
    against_bigger: 1.0,
};

impl Part {
    pub fn is_empty(&self) -> bool {
        self.kind == 0
    }

    fn is_weapon(&self) -> bool {
        [JAW, STINGER, SPINES].contains(&self.kind)
    }

    fn rarity_bonus(&self) -> usize {
        self.rarity.saturating_sub(HIGHEST_RARITY_WITHOUT_BONUS) as usize
    }

    pub fn blocked_share(&self, pierce: f32) -> f32 {
        if self.kind == SHELL {
            (1.0 - 0.25 / self.power) * (1.0 - pierce)
        } else {
            0.0
        }
    }

    pub fn reflected_share(&self) -> f32 {
        if self.kind == SHELL {
            SHELL_REFLECTION_BY_BONUS[self.rarity_bonus()]
        } else {
            0.0
        }
    }

    pub fn spit_damage(&self, damage_factor: f32) -> f32 {
        SPIT_DAMAGE * self.power * damage_factor
    }

    pub fn spit_poison(&self) -> f32 {
        SPIT_POISON_BY_BONUS[self.rarity_bonus()]
    }

    pub fn combined_with(&self, kind: u8, rarity: u8) -> Part {
        let added = power_of_rarity(rarity);
        let power = if self.is_empty() {
            added
        } else {
            self.power + POWER_SHARE_WHEN_STACKED * added
        };
        Part {
            kind,
            power: power.min(MAX_POWER),
            rarity: self.rarity.max(rarity),
        }
    }

    pub fn inherited(&self) -> Part {
        Part {
            power: 1.0 + (self.power - 1.0) * POWER_SHARE_WHEN_INHERITED,
            ..*self
        }
    }

    fn as_weapon(&self, side: usize, weapon_count: usize) -> Weapon {
        let (distance, radius, damage) = match self.kind {
            JAW => (18.0, 8.0, 18.0),
            STINGER => (22.0, 6.0, 10.0),
            _ => (13.0, 10.0, 20.0),
        };
        let bonus = self.rarity_bonus();
        let only_for = |kind: u8, value: f32, otherwise: f32| if self.kind == kind { value } else { otherwise };
        Weapon {
            kind: self.kind,
            side,
            distance: distance * (1.0 + 0.2 * (self.power - 1.0).max(0.0).sqrt()),
            radius,
            damage: damage * self.power * DAMAGE_SHARE_BY_WEAPON_COUNT[weapon_count - 1],
            poison: only_for(STINGER, STINGER_POISON_BY_BONUS[bonus], 0.0),
            pierce: only_for(JAW, JAW_PIERCE_BY_BONUS[bonus], 0.0),
            against_bigger: only_for(SPINES, SPINES_AGAINST_BIGGER_BY_BONUS[bonus], 1.0),
        }
    }
}

pub fn power_of_rarity(rarity: u8) -> f32 {
    POWER_BY_RARITY[rarity as usize]
}

pub fn fin_healing(sides: &[Part; 4]) -> f32 {
    sides
        .iter()
        .filter(|part| part.kind == FIN)
        .map(|part| FIN_HEALING * part.power)
        .sum()
}

pub fn poison_share_felt(sides: &[Part; 4]) -> f32 {
    sides
        .iter()
        .filter(|part| part.kind == FIN)
        .map(|part| FIN_POISON_SHARE_BY_BONUS[part.rarity_bonus()])
        .fold(1.0, f32::min)
}

pub fn weapons(sides: &[Part; 4]) -> impl Iterator<Item = Weapon> + '_ {
    let weapon_count = sides.iter().filter(|part| part.is_weapon()).count();
    let parts = sides
        .iter()
        .enumerate()
        .filter(|(_, part)| part.is_weapon())
        .map(move |(side, part)| part.as_weapon(side, weapon_count));
    (weapon_count == 0).then_some(BARE_HEAD).into_iter().chain(parts)
}

pub fn displayed_strength(sides: &[Part; 4], side: usize, damage_factor: f32) -> u8 {
    let part = &sides[side];
    let strength = match part.kind {
        0 => 0.0,
        SHELL => part.blocked_share(0.0) * 100.0,
        FIN => FIN_HEALING * part.power * 20.0 * 10.0,
        SPITTER => part.spit_damage(damage_factor),
        _ => weapons(sides)
            .find(|weapon| weapon.side == side)
            .map_or(0.0, |weapon| weapon.damage * damage_factor),
    };
    strength.round().min(255.0) as u8
}

#[cfg(test)]
mod tests {
    use super::*;

    fn only_part(kind: u8, power: f32, rarity: u8) -> [Part; 4] {
        let none = Part::default();
        [Part { kind, power, rarity }, none, none, none]
    }

    #[test]
    fn every_part_keeps_improving_up_to_the_maximum_power() {
        for kind in JAW..=FIN {
            let strengths =
                [1.0, 1.35, 2.0, 3.0, MAX_POWER].map(|power| displayed_strength(&only_part(kind, power, 0), 0, 1.0));
            assert!(strengths.windows(2).all(|w| w[1] > w[0]), "kind {kind}: {strengths:?}");
        }
        assert!(only_part(SHELL, MAX_POWER, 0)[0].blocked_share(0.0) < 1.0);
    }

    #[test]
    fn epic_and_better_parts_do_something_extra_and_each_step_does_more() {
        let bonus = |kind, rarity| {
            let sides = only_part(kind, 1.0, rarity);
            let weapon = weapons(&sides).next().unwrap();
            weapon.poison + weapon.pierce + weapon.against_bigger + sides[0].reflected_share() + sides[0].spit_poison()
                - poison_share_felt(&sides)
        };
        for kind in JAW..=FIN {
            assert_eq!(bonus(kind, 0), bonus(kind, 2), "kind {kind}");
            assert!(
                (2..5).all(|rarity| bonus(kind, rarity + 1) > bonus(kind, rarity)),
                "kind {kind}"
            );
        }
    }
}
