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
}

impl Royal {
    pub fn new() -> Self {
        Royal { queen: [None; TEAMS], stocking: [0; TEAMS], crowns: [0; TEAMS], loads: [0; TEAMS], suits: 0, pass: None, won: None, target: STOCKING_MIN }
    }

    /// Round end: the pass and its suits carry on with the drop clock, and the target with the live players.
    pub fn reset_round(&mut self) {
        *self = Royal { pass: self.pass, suits: self.suits, target: self.target, ..Royal::new() };
    }

    /// The pass sits at the midpoint of the drops and is refilled.
    pub fn on_jump(&mut self, from: (f64, f64), to: (f64, f64)) {
        self.pass = Some((((from.0 + to.0) / 2.0) as f32, ((from.1 + to.1) / 2.0) as f32));
        self.suits = PASS_SUITS;
    }

    /// Some only when this call decides the round's first win.
    pub fn check_win(&mut self, team: u8, id: u32) -> Option<Win> {
        let t = team as usize;
        if self.won.is_some() {
            return None;
        }
        let path = if self.crowns[t] >= CROWNS_TO_WIN {
            SNOWDOWN
        } else if self.stocking[t] >= self.target {
            STOCKING
        } else if self.loads[t] >= LOADS_TO_WIN {
            SLEIGH_RIDE
        } else {
            return None;
        };
        self.won = Some(Win { team, path, id });
        self.won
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
        assert_eq!(r.check_win(1, 7), Some(Win { team: 1, path: SNOWDOWN, id: 7 }));
        r.loads[2] = 3;
        assert_eq!(r.check_win(2, 0), None);
        assert_eq!(r.won, Some(Win { team: 1, path: SNOWDOWN, id: 7 }));
        r.reset_round();
        r.loads[2] = 3;
        assert_eq!(r.check_win(2, 0), Some(Win { team: 2, path: SLEIGH_RIDE, id: 0 }));
    }

    #[test]
    fn stocking_target_scales() {
        assert_eq!([0, 180, 1000, 19_000].map(stocking_target), [30, 45, 250, 4750]);
    }

    #[test]
    fn thresholds() {
        let mut r = Royal::new();
        r.target = 166;
        r.stocking[0] = 165;
        assert_eq!(r.check_win(0, 0), None);
        r.stocking[0] = 166;
        assert_eq!(r.check_win(0, 0).map(|w| w.path), Some(STOCKING));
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
    }
}
