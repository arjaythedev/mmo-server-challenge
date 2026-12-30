use crate::game::geometry::wrap_angle;
use crate::game::parts::{weapons, Part, Weapon};
use std::f32::consts::FRAC_PI_2;

pub const BODY_RADIUS: f32 = 11.0;
pub const MAX_BODY_SIZE: f32 = 1.77;

#[derive(Clone, Copy)]
pub struct Stance {
    pub slot: u32,
    pub x: f32,
    pub y: f32,
    pub face: f32,
    pub size: f32,
    pub damage_factor: f32,
    pub sides: [Part; 4],
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Strike {
    pub part: u8,
    pub side: u8,
    pub damage: f32,
    pub blocked: bool,
    pub poison: f32,
    pub reflected: f32,
    pub x: f32,
    pub y: f32,
}

impl Stance {
    pub fn weapon_tips(&self) -> impl Iterator<Item = (Weapon, (f32, f32))> + '_ {
        weapons(&self.sides).map(|weapon| {
            let (sin, cos) = (self.face + weapon.side as f32 * FRAC_PI_2).sin_cos();
            let from_centre = (cos * weapon.distance * self.size, sin * weapon.distance * self.size);
            (weapon, from_centre)
        })
    }

    pub fn strikes_on<'a>(&'a self, foe: &'a Stance) -> impl Iterator<Item = Strike> + 'a {
        self.weapon_tips().filter_map(move |(weapon, from_centre)| {
            let tip = (self.x + from_centre.0, self.y + from_centre.1);
            let distance = (tip.0 - foe.x).hypot(tip.1 - foe.y);
            if distance > weapon.radius * self.size + BODY_RADIUS * foe.size {
                return None;
            }
            let size_bonus = if foe.size > self.size {
                weapon.against_bigger
            } else {
                1.0
            };
            let damage = weapon.damage * self.damage_factor * size_bonus;
            Some(foe.struck_by(weapon.kind, damage, weapon.poison, weapon.pierce, tip))
        })
    }

    pub fn struck_by(&self, part: u8, damage: f32, poison: f32, pierce: f32, (x, y): (f32, f32)) -> Strike {
        let side = self.side_facing((x, y));
        let blocked_share = self.sides[side].blocked_share(pierce);
        let blocked = blocked_share > 0.0;
        Strike {
            part,
            side: side as u8,
            damage: damage * (1.0 - blocked_share),
            blocked,
            poison: if blocked { 0.0 } else { poison },
            reflected: damage * blocked_share * self.sides[side].reflected_share(),
            x,
            y,
        }
    }

    fn side_facing(&self, (x, y): (f32, f32)) -> usize {
        let angle = wrap_angle((y - self.y).atan2(x - self.x) - self.face);
        ((angle / FRAC_PI_2).round() as i32).rem_euclid(4) as usize
    }
}
