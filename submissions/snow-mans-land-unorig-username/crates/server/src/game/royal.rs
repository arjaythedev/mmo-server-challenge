//! Chiller Queen (spec 14): the role triangle, the win paths and the wire packing of the royal state, as
//! pure rules. Phase 2 (`tick.rs`) applies them.

use crate::game::TEAMS;
use crate::players::{ELF, QUEEN, YETI};

pub const FREEZE_TICKS: u32 = 60;
pub const MELT_TICKS: u32 = 200;
pub const EFFECT_RANGE: f32 = 80.0;
pub const DELIVER_RANGE: f32 = 30.0;
pub const PASS_RANGE: f32 = 50.0;
pub const PASS_SUITS: u8 = 12;
/// Ticks into each hotspot period when the pass refills again, after the stampede has passed (design 14.11).
pub const PASS_REFILL_AT: u32 = 600;
/// Consecutive drops closer than this are on the same rooftop (`Royal::on_jump`).
pub const SAME_ROOF: f64 = 1000.0;
pub const STOCKING_MIN: u32 = 30;
pub const STOCKING_PER: u32 = 4;
pub const CROWNS_TO_WIN: u32 = 3;
pub const LOADS_TO_WIN: u32 = 3;
pub const CONSCRIPT_EVERY: u32 = 20;
/// A conscript Queen this far from Santa's ring, once the chasers are there, hands the crown on.
pub const STRAY: f32 = 400.0;
pub const MERIT_TOPPLE: u32 = 500;
pub const MERIT_WRAP: u32 = 100;
pub const MERIT_FREEZE: u32 = 10;
/// A freeze of an Elf who was carrying a present.
pub const MERIT_FREEZE_CARRIER: u32 = 30;
pub const MERIT_SUIT: u32 = 50;
pub const MERIT_DELIVER: u32 = 20;
/// To the receiving Queen, per present.
pub const MERIT_COLLECT: u32 = 5;
/// To the player whose action won the round (not a sleigh or Snow Day win).
pub const MERIT_WIN: u32 = 500;
/// The shared Blizzard (design 14.12): all teams' deliveries plus topples this round fill a meter of
/// max(10, live players / 6). Cosmetic only. 1,000-bot full rounds deliver 0.25-0.28 presents per player and
/// 6,000-19,000-player lab rounds 0.18-0.35, so / 6 fills most full rounds (a 1,000-bot run fired at 37-65% of the round).
pub const BLIZZARD_MIN: u32 = 10;
pub const BLIZZARD_PER: u32 = 6;

pub const SNOWDOWN: u8 = 0;
pub const STOCKING: u8 = 1;
pub const SLEIGH_RIDE: u8 = 2;
pub const SNOW_DAY: u8 = 3;

/// Queen > Elf > Yeti > Queen.
pub fn beats(a: u8, b: u8) -> bool {
    matches!((a, b), (QUEEN, ELF) | (ELF, YETI) | (YETI, QUEEN))
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Queen {
    pub slot: usize,
    pub id: u32,
    pub volunteer: bool,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Win {
    pub team: u8,
    pub path: u8,
    pub id: u32,
}

/// Spec 14.4: the Stuffed Stocking target is max(30, live players / 4), rounded down.
pub fn stocking_target(live: u64) -> u32 {
    STOCKING_MIN.max((live / STOCKING_PER as u64) as u32)
}

/// The Blizzard meter's target for `live` players (see BLIZZARD_MIN).
pub fn blizzard_target(live: u64) -> u32 {
    BLIZZARD_MIN.max((live / BLIZZARD_PER as u64) as u32)
}

pub struct Royal {
    pub queen: [Option<Queen>; TEAMS],
    pub stocking: [u32; TEAMS],
    pub crowns: [u32; TEAMS],
    pub loads: [u32; TEAMS],
    /// Suits left at the Yeti Pass.
    pub suits: u8,
    pub pass: Option<(f32, f32)>,
    pub won: Option<Win>,
    /// This tick's stocking target, set from the live players before anything is delivered.
    pub target: u32,
    /// Set once the shared Blizzard meter has filled this round.
    pub blizzard: bool,
}

impl Royal {
    pub fn new() -> Self {
        Royal { queen: [None; TEAMS], stocking: [0; TEAMS], crowns: [0; TEAMS], loads: [0; TEAMS], suits: 0, pass: None, won: None, target: STOCKING_MIN, blizzard: false }
    }

    /// Round end: the pass and its suits carry on with the drop clock, and the target with the live players.
    pub fn reset_round(&mut self) {
        *self = Royal { pass: self.pass, suits: self.suits, target: self.target, ..Royal::new() };
    }

    /// The pass sits at the midpoint of the drops and is refilled. Drops under 1,000 units apart are on the
    /// same rooftop (rooftops are 175 wide and 3,000 apart), with no lane between them: then the pass sits
    /// halfway from the new drop to the middle of the world (web/js/roles.js passAt does the same).
    pub fn on_jump(&mut self, from: (f64, f64), to: (f64, f64)) {
        let (dx, dy) = (to.0 - from.0, to.1 - from.1);
        let from = if dx * dx + dy * dy < SAME_ROOF * SAME_ROOF { (5000.0, 5000.0) } else { from };
        self.pass = Some((((from.0 + to.0) / 2.0) as f32, ((from.1 + to.1) / 2.0) as f32));
        self.suits = PASS_SUITS;
    }

    /// Some only when this call decides the round's first win. Only `path`, the meter the caller moved, is
    /// tested, so the win's label is always the condition that won.
    pub fn check_win(&mut self, team: u8, id: u32, path: u8) -> Option<Win> {
        let t = team as usize;
        let met = match path {
            SNOWDOWN => self.crowns[t] >= CROWNS_TO_WIN,
            STOCKING => self.stocking[t] >= self.target,
            _ => self.loads[t] >= LOADS_TO_WIN,
        };
        if self.won.is_some() || !met {
            return None;
        }
        self.won = Some(Win { team, path, id });
        self.won
    }

    /// The shared meter (every team's deliveries plus topples): Some(its value) only on the call where it first
    /// reaches the target for `live` players this round.
    pub fn blizzard(&mut self, live: u64) -> Option<u32> {
        let n = self.stocking.iter().chain(&self.crowns).sum::<u32>();
        if self.blizzard || n < blizzard_target(live) {
            return None;
        }
        self.blizzard = true;
        Some(n)
    }

    /// Team t's crowns in bits 4t..4t+1 and loads in bits 4t+2..4t+3, each capped at 3.
    pub fn crowns_loads(&self) -> u16 {
        (0..TEAMS).fold(0, |v, t| v | ((self.crowns[t].min(3) | self.loads[t].min(3) << 2) as u16) << (4 * t))
    }

    pub fn win_byte(&self) -> u8 {
        self.won.map_or(0, |w| 0x80 | w.path << 2 | w.team)
    }

    /// Suits left in bits 0-4; bit 7 when `team`'s crown is held by a volunteer.
    pub fn pass_byte(&self, team: u8) -> u8 {
        self.suits & 0x1F | (self.queen[team as usize].is_some_and(|q| q.volunteer) as u8) << 7
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn triangle() {
        assert!(beats(QUEEN, ELF) && beats(ELF, YETI) && beats(YETI, QUEEN));
        let all = [ELF, YETI, QUEEN];
        let n = all.iter().flat_map(|&a| all.iter().map(move |&b| beats(a, b))).filter(|&b| b).count();
        assert_eq!(n, 3, "the other 6 ordered pairs are false");
    }

    #[test]
    fn first_win_sticks() {
        let mut r = Royal::new();
        r.crowns[1] = 3;
        assert_eq!(r.check_win(1, 7, SNOWDOWN), Some(Win { team: 1, path: SNOWDOWN, id: 7 }));
        r.loads[2] = 3;
        assert_eq!(r.check_win(2, 0, SLEIGH_RIDE), None);
        assert_eq!(r.won, Some(Win { team: 1, path: SNOWDOWN, id: 7 }));
        r.reset_round();
        r.loads[2] = 3;
        assert_eq!(r.check_win(2, 0, SLEIGH_RIDE), Some(Win { team: 2, path: SLEIGH_RIDE, id: 0 }));
    }

    /// A stocking over a fallen target does not turn a topple or a load into a Stocking win.
    #[test]
    fn only_the_moved_meter_wins() {
        let mut r = Royal::new();
        (r.target, r.stocking[1], r.crowns[1], r.loads[1]) = (100, 150, 1, 1);
        assert_eq!((r.check_win(1, 7, SNOWDOWN), r.check_win(1, 0, SLEIGH_RIDE)), (None, None));
        assert_eq!(r.check_win(1, 9, STOCKING), Some(Win { team: 1, path: STOCKING, id: 9 }));
    }

    #[test]
    fn stocking_target_scales() {
        assert_eq!([0, 180, 1000, 19_000].map(stocking_target), [30, 45, 250, 4750]);
    }

    /// Deliveries and topples of every team fill one meter; it fires once, and again only after the wipe.
    #[test]
    fn blizzard_fills_once_per_round() {
        assert_eq!([0, 59, 60, 1000, 19_000].map(blizzard_target), [10, 10, 10, 166, 3166]);
        let mut r = Royal::new();
        (r.stocking, r.crowns) = ([50, 40, 30, 40], [1, 3, 0, 1]);
        assert_eq!(r.blizzard(1000), None, "165 of 166");
        r.crowns[2] = 1;
        assert_eq!(r.blizzard(1000), Some(166));
        r.stocking[0] += 10;
        assert_eq!((r.blizzard(1000), r.blizzard(10)), (None, None), "once per round");
        r.reset_round();
        assert!(!r.blizzard);
        r.stocking[3] = 9;
        assert_eq!(r.blizzard(0), None);
        r.stocking[3] = 10;
        assert_eq!(r.blizzard(0), Some(10), "the floor, 10");
    }

    #[test]
    fn thresholds() {
        let mut r = Royal::new();
        r.target = 166;
        r.stocking[0] = 165;
        assert_eq!(r.check_win(0, 0, STOCKING), None);
        r.stocking[0] = 166;
        assert_eq!(r.check_win(0, 0, STOCKING).map(|w| w.path), Some(STOCKING));
    }

    #[test]
    fn packing() {
        let mut r = Royal::new();
        r.crowns = [0, 1, 2, 5];
        r.loads = [3, 0, 1, 2];
        assert_eq!(r.crowns_loads(), 0xB61C);
        r.loads[1] = 5; // a count past 3 caps without spilling into team 2's bits
        assert_eq!(r.crowns_loads(), 0xB6DC);
        r.loads[1] = 0;
        assert_eq!(r.win_byte(), 0);
        r.won = Some(Win { team: 2, path: STOCKING, id: 0 });
        assert_eq!(r.win_byte(), 0x86);
        r.suits = 7;
        r.queen[1] = Some(Queen { slot: 0, id: 1, volunteer: true });
        assert_eq!((r.pass_byte(1), r.pass_byte(0)), (0x87, 0x07));
    }

    #[test]
    fn pass_on_jump() {
        let mut r = Royal::new();
        r.on_jump((1000.0, 1000.0), (4000.0, 5000.0));
        assert_eq!((r.pass, r.suits), (Some((2500.0, 3000.0)), 12));
        r.reset_round();
        assert_eq!((r.pass, r.suits), (Some((2500.0, 3000.0)), 12));
        // the same rooftop again: halfway from the new drop to the middle of the world
        r.on_jump((2000.0, 2050.0), (2100.0, 1990.0));
        assert_eq!(r.pass, Some((3550.0, 3495.0)));
        // 999 units apart is still the same rooftop, 1,000 is not
        r.on_jump((2000.0, 2000.0), (2999.0, 2000.0));
        assert_eq!(r.pass, Some((3999.5, 3500.0)));
        r.on_jump((2000.0, 2000.0), (3000.0, 2000.0));
        assert_eq!(r.pass, Some((2500.0, 2000.0)));
    }
}
