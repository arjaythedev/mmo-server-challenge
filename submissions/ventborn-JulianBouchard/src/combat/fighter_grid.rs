use super::stance::{Stance, BODY_RADIUS};
use super::weapon_reach::{WeaponReach, WeaponTip};
use crate::world::grid::{cell_along, Grid, GridEntry, CELLS_PER_SIDE};
use crate::world::hot_state::FightStatus;
use rayon::prelude::*;

const MAX_FOES_PER_CONTACT: usize = 6;
const ROUNDING_TOLERANCE: f32 = 0.01;
const ROWS_PER_TASK: usize = 4;

pub struct Fighter {
    pub x: f32,
    pub y: f32,
    pub size: f32,
    pub slot: u32,
}

struct Row {
    fighters: Vec<Fighter>,
    cell_starts: Vec<u32>,
}

pub struct FighterGrid {
    rows: Vec<Row>,
}

pub struct Contact {
    pub slot: u32,
    foes: [u32; MAX_FOES_PER_CONTACT],
    foe_count: u8,
    pub has_more_foes: bool,
}

impl Contact {
    pub fn first_free_foe(&self, paired: &[bool]) -> Option<u32> {
        self.foes[..self.foe_count as usize]
            .iter()
            .copied()
            .find(|&foe| !paired[foe as usize])
    }
}

impl Row {
    fn fill(&mut self, row: usize, grid: &Grid, statuses: &[FightStatus], tick: u32) {
        self.fighters.clear();
        for column in 0..CELLS_PER_SIDE {
            self.cell_starts[column] = self.fighters.len() as u32;
            for &GridEntry { slot, x, y } in grid.cell(row, column) {
                let status = &statuses[slot as usize];
                if status.can_fight_from <= tick {
                    self.fighters.push(Fighter {
                        x,
                        y,
                        size: status.size,
                        slot,
                    });
                }
            }
        }
        self.cell_starts[CELLS_PER_SIDE] = self.fighters.len() as u32;
    }
}

impl FighterGrid {
    pub fn new() -> FighterGrid {
        let empty_row = || Row {
            fighters: vec![],
            cell_starts: vec![0; CELLS_PER_SIDE + 1],
        };
        FighterGrid {
            rows: (0..CELLS_PER_SIDE).map(|_| empty_row()).collect(),
        }
    }

    pub fn rebuild(&mut self, grid: &Grid, statuses: &[FightStatus], tick: u32) {
        self.rows
            .par_iter_mut()
            .with_min_len(ROWS_PER_TASK)
            .enumerate()
            .for_each(|(row, fighters)| fighters.fill(row, grid, statuses, tick));
    }

    #[inline]
    pub fn cells(&self, row: usize, first_column: usize, last_column: usize) -> &[Fighter] {
        let row = &self.rows[row];
        &row.fighters[row.cell_starts[first_column] as usize..row.cell_starts[last_column + 1] as usize]
    }

    pub fn contact_of(&self, slot: u32, at: (f32, f32), reach: &WeaponReach) -> Option<Contact> {
        let mut contact = Contact {
            slot,
            foes: [0; MAX_FOES_PER_CONTACT],
            foe_count: 0,
            has_more_foes: false,
        };
        self.visit_touched(slot, at, reach, |foe| {
            contact.has_more_foes = contact.foe_count as usize == MAX_FOES_PER_CONTACT;
            if !contact.has_more_foes {
                contact.foes[contact.foe_count as usize] = foe;
                contact.foe_count += 1;
            }
            !contact.has_more_foes
        });
        (contact.foe_count > 0).then_some(contact)
    }

    pub fn first_free_foe_touched(&self, stance: &Stance, paired: &[bool]) -> Option<u32> {
        let mut found = None;
        self.visit_touched(stance.slot, (stance.x, stance.y), &WeaponReach::of(stance), |foe| {
            found = (!paired[foe as usize]).then_some(foe);
            found.is_none()
        });
        found
    }

    #[inline]
    fn visit_touched(
        &self,
        slot: u32,
        (x, y): (f32, f32),
        reach: &WeaponReach,
        mut wants_more: impl FnMut(u32) -> bool,
    ) {
        let tips = reach.tips();
        for row in cell_along(y + reach.top)..=cell_along(y + reach.bottom) {
            for foe in self.cells(row, cell_along(x + reach.left), cell_along(x + reach.right)) {
                let touched = tips.iter().any(|tip| touches(tip, (x, y), foe));
                if touched && foe.slot != slot && !wants_more(foe.slot) {
                    return;
                }
            }
        }
    }
}

#[inline(always)]
fn touches(tip: &WeaponTip, (x, y): (f32, f32), foe: &Fighter) -> bool {
    let (dx, dy) = (x + tip.x - foe.x, y + tip.y - foe.y);
    let touch_distance = tip.radius + BODY_RADIUS * foe.size;
    let rough_distance = touch_distance + ROUNDING_TOLERANCE;
    dx * dx + dy * dy <= rough_distance * rough_distance && dx.hypot(dy) <= touch_distance
}

impl Default for FighterGrid {
    fn default() -> Self {
        Self::new()
    }
}
