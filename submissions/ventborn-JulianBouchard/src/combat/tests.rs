use super::clash::pair_up;
use super::fighter_grid::FighterGrid;
use super::shots::{Shot, SHOT_TICKS};
use super::stance::Stance;
use super::weapon_reach::WeaponReach;
use crate::game::parts::{Part, FIN, JAW, SHELL, SPINES, SPITTER};
use crate::world::grid::Grid;
use crate::world::hot_state::FightStatus;
use std::f32::consts::{PI, TAU};

const SLOTS: usize = 8;
const Y: f32 = 500.0;

fn stance(slot: u32, x: f32, face: f32, kinds: [u8; 4]) -> Stance {
    Stance {
        slot,
        x,
        y: Y,
        face,
        size: 1.0,
        damage_factor: 1.0,
        sides: kinds.map(|kind| Part {
            kind,
            power: 1.0,
            rarity: 0,
        }),
    }
}

fn grid_of(stances: &[Stance]) -> FighterGrid {
    let mut positions = vec![(f32::INFINITY, 0.0); SLOTS];
    let mut statuses = vec![
        FightStatus {
            can_fight_from: 1,
            size: 0.0
        };
        SLOTS
    ];
    for stance in stances {
        positions[stance.slot as usize] = (stance.x, stance.y);
        statuses[stance.slot as usize] = FightStatus {
            can_fight_from: 0,
            size: stance.size,
        };
    }
    let (mut grid, mut fighters) = (Grid::new(SLOTS), FighterGrid::new());
    grid.rebuild(&positions);
    fighters.rebuild(&grid, &statuses, 0);
    fighters
}

fn shot_from(shooter: &Stance, angle: f32) -> Shot {
    Shot {
        shooter: shooter.slot,
        shooter_id: 1,
        x: shooter.x,
        y: shooter.y,
        angle,
        damage: 10.0,
        poison: 0.0,
        ends: SHOT_TICKS,
    }
}

fn strikes_when_meeting(a: Stance, b: Stance) -> Vec<(u32, u8, u8, f32)> {
    let stances = [a, b];
    let fighters = grid_of(&stances);
    let stance_of = |slot: u32| stances.iter().find(|s| s.slot == slot).unwrap();
    let contacts: Vec<_> = stances
        .iter()
        .filter_map(|s| fighters.contact_of(s.slot, (s.x, s.y), &WeaponReach::of(s)))
        .collect();
    let pairs = pair_up(contacts.iter(), &mut [false; SLOTS], |slot, paired| {
        fighters.first_free_foe_touched(stance_of(slot), paired)
    });
    let strikes = |by: u32, on: u32| {
        stance_of(by)
            .strikes_on(stance_of(on))
            .map(|strike| (by, strike.part, strike.side, strike.damage))
            .collect::<Vec<_>>()
    };
    pairs
        .into_iter()
        .flat_map(|(a, b)| [strikes(a, b), strikes(b, a)].concat())
        .collect()
}

#[test]
fn a_jaw_hurts_ahead_and_misses_behind() {
    let foe = |kind| stance(2, 535.0, 0.0, [kind, 0, 0, 0]);
    let facing = |angle| stance(1, 500.0, angle, [JAW, 0, 0, 0]);
    assert_eq!(strikes_when_meeting(facing(0.0), foe(FIN)), [(1, JAW, 2, 18.0)]);
    assert_eq!(strikes_when_meeting(facing(PI), foe(0)), []);
}

#[test]
fn a_shell_blocks_only_its_own_side() {
    let biter = stance(1, 500.0, 0.0, [JAW, 0, 0, 0]);
    let shell_behind = stance(2, 535.0, 0.0, [0, 0, SHELL, 0]);
    let shell_ahead = stance(2, 535.0, 0.0, [SHELL, 0, 0, 0]);
    assert_eq!(strikes_when_meeting(biter, shell_behind), [(1, JAW, 2, 4.5)]);
    assert_eq!(strikes_when_meeting(biter, shell_ahead), [(1, JAW, 2, 18.0)]);
}

#[test]
fn mythic_jaws_ignore_shells_and_mythic_shells_reflect_damage() {
    let damage_and_reflection = |jaw_rarity: u8, shell_rarity: u8| {
        let mut biter = stance(1, 500.0, 0.0, [JAW, 0, 0, 0]);
        let mut shelled = stance(2, 535.0, 0.0, [0, 0, SHELL, 0]);
        biter.sides[0].rarity = jaw_rarity;
        shelled.sides[2].rarity = shell_rarity;
        let strike = biter.strikes_on(&shelled).next().unwrap();
        (strike.damage, strike.reflected)
    };
    assert_eq!(damage_and_reflection(0, 0), (4.5, 0.0));
    assert_eq!(damage_and_reflection(5, 0), (18.0, 0.0));
    assert_eq!(damage_and_reflection(0, 5), (4.5, 13.5));
}

#[test]
fn both_sides_strike_once_when_they_meet_head_on() {
    let strikes = strikes_when_meeting(
        stance(1, 500.0, 0.0, [SPINES, 0, 0, 0]),
        stance(2, 520.0, PI, [JAW, 0, 0, 0]),
    );
    assert_eq!(strikes, [(1, SPINES, 0, 20.0), (2, JAW, 0, 18.0)]);
}

#[test]
fn shots_hit_whoever_stands_in_line() {
    let shooter = stance(1, 500.0, 0.0, [SPITTER, 0, 0, 0]);
    let target = stance(2, 600.0, 0.0, [0; 4]);
    let fighters = grid_of(&[shooter, target]);
    let standing_still = |_| (0.0, 0.0);
    let angle = fighters.aim(&shooter, 0, standing_still).unwrap();
    assert!(fighters.aim(&shooter, 2, standing_still).is_none());
    let mut shot = shot_from(&shooter, angle);
    assert_eq!((0..18).find_map(|_| fighters.advance_shot(&mut shot)), Some(2));
    let strike = target.struck_by(SPITTER, shot.damage, shot.poison, 0.0, (590.0, Y));
    assert_eq!(strike.damage, 10.0);
}

fn shot_hits_walker(distance: f32, bearing: f32, step: (f32, f32)) -> Option<bool> {
    let shooter = stance(1, 500.0, 0.0, [SPITTER, 0, 0, 0]);
    let mut walker = stance(2, 500.0 + distance * bearing.cos(), 0.0, [0; 4]);
    walker.y += distance * bearing.sin();
    let angle = grid_of(&[shooter, walker]).aim(&shooter, 0, |_| step)?;
    let mut shot = shot_from(&shooter, angle);
    Some((0..SHOT_TICKS).any(|_| {
        walker.x += step.0;
        walker.y += step.1;
        grid_of(&[walker]).advance_shot(&mut shot).is_some()
    }))
}

#[test]
fn shots_reach_walkers_who_keep_their_course() {
    let (mut fired, mut hit) = (0, 0);
    for distance in (3..=11).map(|tens| tens as f32 * 10.0) {
        for direction in (0..16).map(|sixteenths| sixteenths as f32 * TAU / 16.0) {
            for bearing in [-0.3, 0.0, 0.3] {
                let step = (5.0 * direction.cos(), 5.0 * direction.sin());
                if let Some(was_hit) = shot_hits_walker(distance, bearing, step) {
                    fired += 1;
                    hit += was_hit as usize;
                }
            }
        }
    }
    assert!(fired > 300 && hit * 100 >= fired * 95, "{hit} of {fired}");
}

#[test]
fn the_nearest_creature_in_line_is_the_target() {
    for (near_slot, far_slot) in [(3, 2), (2, 3)] {
        let shooter = stance(1, 500.0, 0.0, [SPITTER, 0, 0, 0]);
        let mut near = stance(near_slot, 560.0, 0.0, [0; 4]);
        near.y += 12.0;
        let far = stance(far_slot, 610.0, 0.0, [0; 4]);
        let angle = grid_of(&[shooter, near, far]).aim(&shooter, 0, |_| (0.0, 0.0));
        assert!(angle.unwrap() > 0.1);
    }
}
