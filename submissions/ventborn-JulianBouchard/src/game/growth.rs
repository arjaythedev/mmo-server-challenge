pub const MAX_LEVEL: u16 = 9;
pub const BASE_FOOD_PERCENT: u16 = 100;
pub const HUNTER_FOOD_PERCENT: u16 = 125;
pub const OMNIVORE_FOOD_PERCENT: u16 = 135;
const SAME_FOR_ALL_UP_TO: u16 = 3;

const FOOD_PERCENTS: [u16; 3] = [BASE_FOOD_PERCENT, HUNTER_FOOD_PERCENT, OMNIVORE_FOOD_PERCENT];
static FOOD_BY_LEVEL: [[u16; MAX_LEVEL as usize]; FOOD_PERCENTS.len()] = [
    food_by_level(FOOD_PERCENTS[0]),
    food_by_level(FOOD_PERCENTS[1]),
    food_by_level(FOOD_PERCENTS[2]),
];

const fn food_by_level(percent: u16) -> [u16; MAX_LEVEL as usize] {
    let mut food = [0; MAX_LEVEL as usize];
    let mut level = 0;
    while level < MAX_LEVEL {
        food[level as usize] = food_for_level(level + 1, percent);
        level += 1;
    }
    food
}

pub const fn food_for_level(level: u16, percent: u16) -> u16 {
    let shared_level = if level < SAME_FOR_ALL_UP_TO {
        level
    } else {
        SAME_FOR_ALL_UP_TO
    };
    let shared = base_food_for_level(shared_level);
    shared + ((base_food_for_level(level) - shared) as u32 * percent as u32 / 100) as u16
}

const fn base_food_for_level(level: u16) -> u16 {
    5 * level * (level + 2) / 2
}

pub fn level_for_food(eaten: u16, percent: u16) -> u16 {
    let row = FOOD_PERCENTS
        .iter()
        .position(|&food_percent| food_percent == percent)
        .expect("every diet has a row of levels");
    FOOD_BY_LEVEL[row].iter().map(|&food| (food <= eaten) as u16).sum()
}

pub fn body_size(level: u16) -> f32 {
    0.6 + 0.13 * level as f32
}

pub fn base_health(level: u16) -> f32 {
    50.0 + 7.0 * level as f32
}

pub fn base_bite_reach(level: u16) -> f32 {
    11.0 + 1.3 * level as f32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn levels_need_more_food_each_time_and_stop_at_the_top() {
        for percent in [100, 125, 135] {
            for level in 0..=MAX_LEVEL {
                let food = food_for_level(level, percent);
                assert_eq!(level_for_food(food, percent), level);
                assert!(level == 0 || level_for_food(food - 1, percent) == level - 1);
            }
            assert_eq!(level_for_food(u16::MAX, percent), MAX_LEVEL);
        }
    }
}
