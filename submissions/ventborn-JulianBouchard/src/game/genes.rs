#[cfg(test)]
mod tests;

use super::growth::{BASE_FOOD_PERCENT, HUNTER_FOOD_PERCENT, OMNIVORE_FOOD_PERCENT};
use super::parts::{displayed_strength, Part, BEST_RARITY, FIN, JAW, MAX_POWER, SHELL, SPINES, SPITTER, STINGER};
use super::rng::Rng;

pub const FOOD_PER_OFFER: u8 = 10;
pub const DISCARD: u8 = 2;
pub const DISCARD_FOOD: u16 = 6;
const PLANT_PARTS: [u8; 3] = [SHELL, SPINES, FIN];
const MEAT_PARTS: [u8; 3] = [JAW, STINGER, SPITTER];
const RARITY_WEIGHTS: [u64; 6] = [600, 250, 100, 40, 9, 1];

pub const GRAZER: u8 = 1;
pub const HUNTER: u8 = 2;
pub const OMNIVORE: u8 = 3;
const FOOD_PERCENT_BY_DIET: [u16; 4] = [
    BASE_FOOD_PERCENT,
    BASE_FOOD_PERCENT,
    HUNTER_FOOD_PERCENT,
    OMNIVORE_FOOD_PERCENT,
];
const DIET_LEVEL: u16 = 3;
const PERK_LEVEL: u16 = 6;
const PERKS_BY_DIET: [[Perk; 3]; 3] = [
    [Perk::Hide, Perk::Venom, Perk::Regrow],
    [Perk::Crusher, Perk::Leech, Perk::Ambush],
    [Perk::Gulper, Perk::Nose, Perk::Hide],
];

pub const TAIL: usize = 0;
pub const TEETH: usize = 1;
pub const SKIN: usize = 2;
pub const EYES: usize = 3;
const SOUP_POINTS: u8 = 4;
const MAX_POINTS_PER_TRAIT: u8 = 3;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Perk {
    Hide,
    Venom,
    Regrow,
    Crusher,
    Leech,
    Ambush,
    Gulper,
    Nose,
}

#[derive(Clone, Copy, PartialEq)]
pub enum Evolution {
    ChooseDiet = 1,
    ChoosePerk = 2,
}

#[derive(Clone, Copy, Default, PartialEq, Debug)]
pub struct PartOffer {
    pub kind: u8,
    pub rarity: u8,
}

#[derive(Default)]
pub struct Genes {
    pub sides: [Part; 4],
    pub offer: [PartOffer; 2],
    pub food_toward_offer: u8,
    pub player_chooses: bool,
    pub diet: u8,
    pub perk: u8,
    pub traits: [u8; 4],
    pub generation: u8,
    ate_bloom_food: bool,
    meat_toward_offer: u8,
}

impl Genes {
    pub fn has(&self, perk: Perk) -> bool {
        self.diet != 0 && self.perk != 0 && PERKS_BY_DIET[self.diet as usize - 1][self.perk as usize - 1] == perk
    }

    pub fn food_percent(&self) -> u16 {
        FOOD_PERCENT_BY_DIET[self.diet as usize]
    }

    pub fn eats(&self, meat: bool) -> bool {
        self.diet != if meat { GRAZER } else { HUNTER }
    }

    pub fn trait_points(&self, which: usize) -> f32 {
        self.traits[which] as f32
    }

    pub fn pending_evolution(&self, level: u16) -> Option<Evolution> {
        if self.diet == 0 {
            (level >= DIET_LEVEL).then_some(Evolution::ChooseDiet)
        } else if self.perk == 0 {
            (level >= PERK_LEVEL).then_some(Evolution::ChoosePerk)
        } else {
            None
        }
    }

    pub fn evolve(&mut self, pick: u8, level: u16) -> bool {
        if !(1..=3).contains(&pick) {
            return false;
        }
        match self.pending_evolution(level) {
            Some(Evolution::ChooseDiet) => self.diet = pick,
            Some(Evolution::ChoosePerk) => self.perk = pick,
            None => return false,
        }
        true
    }

    pub fn take_soup_traits(&mut self, traits: [u8; 4]) -> bool {
        let fair =
            traits.iter().all(|&points| points <= MAX_POINTS_PER_TRAIT) && traits.iter().sum::<u8>() == SOUP_POINTS;
        let allowed = fair && self.traits == [0; 4];
        if allowed {
            self.traits = traits;
        }
        allowed
    }

    pub fn next_generation(&self, kept_side: usize) -> Option<Genes> {
        let kept = self.sides.get(kept_side).filter(|part| !part.is_empty());
        let has_no_parts = self.sides.iter().all(Part::is_empty);
        if kept.is_none() && !has_no_parts {
            return None;
        }
        let mut sides = [Part::default(); 4];
        if let Some(part) = kept {
            sides[kept_side] = part.inherited();
        }
        Some(Genes {
            sides,
            player_chooses: self.player_chooses,
            generation: self.generation.saturating_add(1),
            ..Default::default()
        })
    }

    pub fn eat(&mut self, from_bloom: bool, meat: bool, rng: &mut Rng) {
        if self.has_offer() {
            return;
        }
        let worth = 1 + meat as u8;
        self.food_toward_offer = (self.food_toward_offer + worth).min(FOOD_PER_OFFER);
        self.meat_toward_offer += if meat { worth } else { 0 };
        self.ate_bloom_food |= from_bloom;
        if self.food_toward_offer < FOOD_PER_OFFER {
            return;
        }
        let mut found = self.draw_parts(rng);
        found.retain(|&part| self.open_sides(part) != 0);
        if found.is_empty() {
            return self.clear_offer();
        }
        found.resize(2, PartOffer::default());
        self.offer = [found[0], found[1]];
    }

    fn draw_parts(&self, rng: &mut Rng) -> Vec<PartOffer> {
        let lowest_rarity = self.has(Perk::Nose) as u8;
        let mut kinds = self.kinds_to_draw_from();
        let mut found = vec![];
        while found.len() < 2 && !kinds.is_empty() {
            let kind = kinds.swap_remove(rng.index_below(kinds.len()));
            let rarity = rng.weighted_index(&RARITY_WEIGHTS) as u8 + self.ate_bloom_food as u8;
            found.push(PartOffer {
                kind,
                rarity: rarity.clamp(lowest_rarity, BEST_RARITY),
            });
        }
        found
    }

    fn kinds_to_draw_from(&self) -> Vec<u8> {
        let mostly_meat = self.meat_toward_offer * 2 > FOOD_PER_OFFER;
        let (mut likely, unlikely) = if self.diet == HUNTER || self.diet != GRAZER && mostly_meat {
            (MEAT_PARTS.to_vec(), PLANT_PARTS.to_vec())
        } else {
            (PLANT_PARTS.to_vec(), MEAT_PARTS.to_vec())
        };
        if self.diet == HUNTER {
            likely.push(FIN);
        }
        let could_fit = |&kind: &u8| {
            let best = PartOffer {
                kind,
                rarity: BEST_RARITY,
            };
            self.open_sides(best) != 0
        };
        likely.retain(could_fit);
        if likely.is_empty() {
            unlikely.into_iter().filter(could_fit).collect()
        } else {
            likely
        }
    }

    pub fn has_offer(&self) -> bool {
        self.offer[0].kind != 0
    }

    pub fn clear_offer(&mut self) {
        self.offer = Default::default();
        self.food_toward_offer = 0;
        self.ate_bloom_food = false;
        self.meat_toward_offer = 0;
    }

    pub fn open_sides(&self, new: PartOffer) -> u8 {
        let improves =
            |old: Part| old.is_empty() || old.kind == new.kind && (old.power < MAX_POWER || old.rarity < new.rarity);
        (0..4)
            .filter(|&side| new.kind != 0 && improves(self.sides[side]))
            .map(|side| 1 << side)
            .sum()
    }

    fn sides_with(&self, new: PartOffer, side: usize) -> [Part; 4] {
        let mut sides = self.sides;
        sides[side] = sides[side].combined_with(new.kind, new.rarity);
        sides
    }

    pub fn strength_before_and_after(&self, new: PartOffer, side: usize, damage_factor: f32) -> [u8; 2] {
        if self.open_sides(new) >> side & 1 == 0 {
            return [0, 0];
        }
        [
            displayed_strength(&self.sides, side, damage_factor),
            displayed_strength(&self.sides_with(new, side), side, damage_factor),
        ]
    }

    pub fn choose_part(&mut self, pick: u8, side: u8) -> bool {
        if !self.has_offer() || pick > DISCARD {
            return false;
        }
        if pick != DISCARD {
            let part = self.offer[pick as usize];
            if side > 3 || self.open_sides(part) >> side & 1 == 0 {
                return false;
            }
            self.sides = self.sides_with(part, side as usize);
        }
        self.clear_offer();
        true
    }

    pub fn choose_part_automatically(&mut self, rng: &mut Rng) {
        let first = rng.index_below(4);
        let side = (0..4)
            .map(|k| (first + k) % 4)
            .find(|side| self.open_sides(self.offer[0]) >> side & 1 == 1)
            .expect("an offered part always fits somewhere");
        self.choose_part(0, side as u8);
    }
}
