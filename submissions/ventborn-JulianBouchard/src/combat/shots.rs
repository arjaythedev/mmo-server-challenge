use super::fighter_grid::{Fighter, FighterGrid};
use super::stance::{Stance, BODY_RADIUS, MAX_BODY_SIZE};
use crate::game::geometry::wrap_angle;
use crate::world::grid::{cell_along, CELLS_PER_SIDE, CELL_SIZE};
use std::cmp::Reverse;
use std::f32::consts::FRAC_PI_2;

pub const SHOT_TICKS: u32 = 12;
const SHOT_SPEED: f32 = 16.0;
const SHOT_RADIUS: f32 = 6.0;
const SPIT_RANGE: f32 = 125.0;
const SPIT_HALF_ANGLE: f32 = 0.6;
const AIM_ITERATIONS: usize = 4;

#[derive(Clone)]
pub struct Shot {
    pub shooter: u32,
    pub shooter_id: u32,
    pub x: f32,
    pub y: f32,
    pub angle: f32,
    pub damage: f32,
    pub poison: f32,
    pub ends: u32,
}

struct Target<'a> {
    distance: f32,
    scan_order: (usize, usize, Reverse<u32>),
    fighter: &'a Fighter,
}

impl Target<'_> {
    fn comes_before(&self, other: &Target) -> bool {
        self.distance < other.distance || self.distance == other.distance && self.scan_order < other.scan_order
    }
}

impl FighterGrid {
    pub fn aim(&self, shooter: &Stance, side: usize, step_of: impl Fn(u32) -> (f32, f32)) -> Option<f32> {
        let foe = self.nearest_in_line(shooter, side)?;
        let (step_x, step_y) = step_of(foe.slot);
        let offset_after = |ticks: f32| (foe.x + step_x * ticks - shooter.x, foe.y + step_y * ticks - shooter.y);
        let flight_ticks = |(dx, dy): (f32, f32)| dx.hypot(dy) / SHOT_SPEED;
        let first_guess = flight_ticks((foe.x - shooter.x, foe.y - shooter.y));
        let ticks = (0..AIM_ITERATIONS).fold(first_guess, |ticks, _| flight_ticks(offset_after(ticks)));
        let (dx, dy) = offset_after(ticks);
        Some(dy.atan2(dx))
    }

    fn nearest_in_line(&self, shooter: &Stance, side: usize) -> Option<&Fighter> {
        let direction = shooter.face + side as f32 * FRAC_PI_2;
        let home = (cell_along(shooter.y) as i32, cell_along(shooter.x) as i32);
        let mut nearest: Option<Target> = None;
        for ring in 0..=(SPIT_RANGE / CELL_SIZE).ceil() as i32 {
            let ring_distance = (ring - 1) as f32 * CELL_SIZE;
            if nearest.as_ref().is_some_and(|n| n.distance < ring_distance) {
                break;
            }
            for (row, fighter) in self.fighters_in_ring(home, ring) {
                let (dx, dy) = (fighter.x - shooter.x, fighter.y - shooter.y);
                let distance = dx.hypot(dy);
                if fighter.slot == shooter.slot || distance > SPIT_RANGE {
                    continue;
                }
                let target = Target {
                    distance,
                    scan_order: (row, cell_along(fighter.x), Reverse(fighter.slot)),
                    fighter,
                };
                if nearest.as_ref().is_none_or(|n| target.comes_before(n))
                    && wrap_angle(dy.atan2(dx) - direction).abs() < SPIT_HALF_ANGLE
                {
                    nearest = Some(target);
                }
            }
        }
        nearest.map(|target| target.fighter)
    }

    fn fighters_in_ring(
        &self,
        (home_row, home_column): (i32, i32),
        ring: i32,
    ) -> impl Iterator<Item = (usize, &Fighter)> {
        let last = CELLS_PER_SIDE as i32 - 1;
        ((home_row - ring).max(0)..=(home_row + ring).min(last)).flat_map(move |row| {
            let (left, right) = (home_column - ring, home_column + ring);
            let is_edge_row = (row - home_row).abs() == ring;
            let spans = if is_edge_row {
                [Some((left, right)), None]
            } else {
                [Some((left, left)), Some((right, right))]
            };
            spans
                .into_iter()
                .flatten()
                .filter(move |&(from, to)| to >= 0 && from <= last)
                .flat_map(move |(from, to)| self.cells(row as usize, from.max(0) as usize, to.min(last) as usize))
                .map(move |fighter| (row as usize, fighter))
        })
    }

    pub fn advance_shot(&self, shot: &mut Shot) -> Option<u32> {
        shot.x += shot.angle.cos() * SHOT_SPEED;
        shot.y += shot.angle.sin() * SHOT_SPEED;
        let reach = BODY_RADIUS * MAX_BODY_SIZE + SHOT_RADIUS;
        let (left, right) = (cell_along(shot.x - reach), cell_along(shot.x + reach));
        let is_hit = |fighter: &&Fighter| {
            let distance = (fighter.x - shot.x).hypot(fighter.y - shot.y);
            fighter.slot != shot.shooter && distance < BODY_RADIUS * fighter.size + SHOT_RADIUS
        };
        (cell_along(shot.y - reach)..=cell_along(shot.y + reach))
            .flat_map(|row| self.cells(row, left, right))
            .find(is_hit)
            .map(|fighter| fighter.slot)
    }
}
