use super::stance::{Stance, BODY_RADIUS, MAX_BODY_SIZE};

const MAX_WEAPONS: usize = 4;

#[derive(Clone, Copy, Default)]
pub struct WeaponTip {
    pub x: f32,
    pub y: f32,
    pub radius: f32,
}

#[derive(Clone)]
pub struct WeaponReach {
    pub face: f32,
    tip_count: u8,
    pub left: f32,
    pub right: f32,
    pub top: f32,
    pub bottom: f32,
    tips: [WeaponTip; MAX_WEAPONS],
}

impl WeaponReach {
    pub const UNKNOWN: WeaponReach = WeaponReach {
        face: f32::NAN,
        tip_count: 0,
        left: 0.0,
        right: 0.0,
        top: 0.0,
        bottom: 0.0,
        tips: [WeaponTip {
            x: 0.0,
            y: 0.0,
            radius: 0.0,
        }; MAX_WEAPONS],
    };

    pub fn of(stance: &Stance) -> WeaponReach {
        let mut reach = WeaponReach {
            face: stance.face,
            left: f32::MAX,
            right: f32::MIN,
            top: f32::MAX,
            bottom: f32::MIN,
            ..WeaponReach::UNKNOWN
        };
        for (weapon, (x, y)) in stance.weapon_tips() {
            let radius = weapon.radius * stance.size;
            reach.include(WeaponTip { x, y, radius });
        }
        reach
    }

    fn include(&mut self, tip: WeaponTip) {
        self.tips[self.tip_count as usize] = tip;
        self.tip_count += 1;
        let touch_distance = tip.radius + BODY_RADIUS * MAX_BODY_SIZE;
        self.left = self.left.min(tip.x - touch_distance);
        self.right = self.right.max(tip.x + touch_distance);
        self.top = self.top.min(tip.y - touch_distance);
        self.bottom = self.bottom.max(tip.y + touch_distance);
    }

    pub fn tips(&self) -> &[WeaponTip] {
        &self.tips[..self.tip_count as usize]
    }
}
