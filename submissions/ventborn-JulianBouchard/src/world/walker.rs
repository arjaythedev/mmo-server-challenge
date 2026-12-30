use crate::game::creature::Creature;
use crate::game::genes::TAIL;
use crate::game::geometry::wrap_angle;
use crate::game::parts::FIN;
use crate::game::terrain::STEP_LENGTH;

const TURN_DEGREES: f32 = 24.0;
const TURN_DEGREES_PER_FIN: f32 = 7.0;
const TURN_DEGREES_PER_TAIL: f32 = 4.0;

#[derive(Clone, Default)]
pub struct Walker {
    pub heading: (f32, f32),
    pub face: f32,
    target_face: f32,
    max_turn: f32,
    turns_from: u32,
    pub layer: u8,
    faces_target: bool,
    rooted: bool,
}

impl Walker {
    pub fn is_walking(&self) -> bool {
        self.heading != (0.0, 0.0) && !self.rooted
    }

    pub fn step(&self) -> (f32, f32) {
        (self.heading.0 * STEP_LENGTH, self.heading.1 * STEP_LENGTH)
    }

    pub fn set_heading(&mut self, heading: (f32, f32)) {
        self.heading = heading;
        self.target_face = heading.1.atan2(heading.0);
        self.faces_target = false;
    }

    pub fn update(&mut self, creature: &Creature) {
        let genes = &creature.genes;
        let fins = genes.sides.iter().filter(|part| part.kind == FIN).count() as f32;
        let degrees = TURN_DEGREES + TURN_DEGREES_PER_FIN * fins + TURN_DEGREES_PER_TAIL * genes.trait_points(TAIL);
        let max_turn = degrees.to_radians();
        self.faces_target &= max_turn == self.max_turn;
        self.max_turn = max_turn;
        self.turns_from = creature.health.bounce_until;
        self.rooted = creature.health.is_egg_waiting_for_soup();
    }

    pub fn turn(&mut self, tick: u32) {
        if self.faces_target || tick < self.turns_from {
            return;
        }
        let turn = wrap_angle(self.target_face - self.face).clamp(-self.max_turn, self.max_turn);
        let face = wrap_angle(self.face + turn);
        self.faces_target = face == self.face;
        self.face = face;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tail_turns_faster() {
        let face_after_one_turn = |creature: &Creature| {
            let mut walker = Walker::default();
            walker.set_heading((0.0, 1.0));
            walker.update(creature);
            walker.turn(9);
            walker.face
        };
        let (plain, mut with_tail) = (Creature::newborn(1, 0), Creature::newborn(1, 0));
        assert!(with_tail.genes.take_soup_traits([1, 1, 1, 1]));
        assert!(face_after_one_turn(&with_tail) > face_after_one_turn(&plain));
    }
}
