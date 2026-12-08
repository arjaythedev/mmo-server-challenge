//! Per-slot player arrays (structure of arrays). A worker owns a fixed slot range.

pub const SLOTS_PER_WORKER: usize = 8192;
pub const QUARANTINE_TICKS: u32 = 8;
pub const NEVER: u32 = u32::MAX;
pub const ELF: u8 = 0;
pub const YETI: u8 = 2;
pub const QUEEN: u8 = 3;
/// Flags tier meaning out (frozen Elf or melted Queen).
pub const OUT_TIER: u8 = 7;

pub struct Players {
    pub alive: Vec<bool>,
    pub id: Vec<u32>,
    pub x: Vec<f32>,
    pub y: Vec<f32>,
    pub ux: Vec<f32>,
    pub uy: Vec<f32>,
    pub move_seq: Vec<u32>,
    pub last_use: Vec<u32>,
    pub balance: Vec<u64>,
    pub team: Vec<u8>,
    pub throw_flags: Vec<u8>,
    pub throw_until: Vec<u32>,
    /// (dx, dy, tick of the AIM); NEVER before the first.
    pub aim: Vec<(i16, i16, u32)>,
    pub fresh: Vec<u32>,
    pub joined: Vec<u32>,
    pub freed_at: Vec<u32>,
    pub role: Vec<u8>,
    /// An Elf carrying a present.
    pub gift: Vec<bool>,
    /// Out while `tick < out_until`; 0 means not out.
    pub out_until: Vec<u32>,
    /// Tick of the last pickup; NEVER before any. Compare only with `wrapping_sub`.
    pub picked: Vec<u32>,
    /// This round's merit points.
    pub merit: Vec<u32>,
}

impl Players {
    pub fn new(workers: usize) -> Self {
        let n = workers * SLOTS_PER_WORKER;
        Players {
            alive: vec![false; n],
            id: vec![0; n],
            x: vec![0.0; n],
            y: vec![0.0; n],
            ux: vec![0.0; n],
            uy: vec![0.0; n],
            move_seq: vec![0; n],
            last_use: vec![NEVER; n],
            balance: vec![0; n],
            team: vec![0; n],
            throw_flags: vec![0; n],
            throw_until: vec![0; n],
            aim: vec![(0, 0, NEVER); n],
            fresh: vec![0; n],
            joined: vec![0; n],
            freed_at: vec![NEVER; n],
            role: vec![ELF; n],
            gift: vec![false; n],
            out_until: vec![0; n],
            picked: vec![NEVER; n],
            merit: vec![0; n],
        }
    }

    /// A free slot in the worker's range with `slot % 4 == id % 4` whose quarantine has passed.
    pub fn alloc(&mut self, worker: usize, id: u32, tick: u32) -> Option<usize> {
        let base = worker * SLOTS_PER_WORKER;
        if base + SLOTS_PER_WORKER > self.alive.len() {
            return None;
        }
        let slot = (base + (id % 4) as usize..base + SLOTS_PER_WORKER).step_by(4).find(|&s| {
            !self.alive[s] && (self.freed_at[s] == NEVER || tick.wrapping_sub(self.freed_at[s]) >= QUARANTINE_TICKS)
        })?;
        self.alive[slot] = true;
        self.id[slot] = id;
        self.x[slot] = 0.0;
        self.y[slot] = 0.0;
        self.ux[slot] = 0.0;
        self.uy[slot] = 0.0;
        self.move_seq[slot] = 0;
        self.last_use[slot] = NEVER;
        self.balance[slot] = 0;
        self.team[slot] = 0;
        self.throw_flags[slot] = 0;
        self.throw_until[slot] = 0;
        self.aim[slot] = (0, 0, NEVER);
        self.fresh[slot] = 0;
        self.joined[slot] = tick;
        self.freed_at[slot] = NEVER;
        self.role[slot] = ELF;
        self.gift[slot] = false;
        self.out_until[slot] = 0;
        self.picked[slot] = NEVER;
        self.merit[slot] = 0;
        Some(slot)
    }

    pub fn free(&mut self, slot: usize, tick: u32) {
        self.alive[slot] = false;
        self.freed_at[slot] = tick;
    }

    /// Round points: Fresh Tracks / 10 plus merit.
    pub fn points(&self, slot: usize) -> u32 {
        (self.fresh[slot] / 10).saturating_add(self.merit[slot])
    }

    pub fn is_out(&self, slot: usize, tick: u32) -> bool {
        tick < self.out_until[slot]
    }

    /// 1 for an Elf carrying a present, else the role.
    pub fn role_code(&self, slot: usize) -> u8 {
        if self.role[slot] == ELF && self.gift[slot] { 1 } else { self.role[slot] }
    }

    /// Out (tier 7 + role code) wins over a showing throw (the current team, not the one stored with
    /// the throw); otherwise team + role code.
    pub fn flags(&self, slot: usize, tick: u32) -> u8 {
        let team = self.team[slot];
        if self.is_out(slot, tick) {
            team | OUT_TIER << 2 | self.role_code(slot) << 5
        } else if tick < self.throw_until[slot] {
            team | self.throw_flags[slot] & !3
        } else {
            team | self.role_code(slot) << 5
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn alloc_respects_residue_and_quarantine() {
        let mut p = Players::new(2);
        for id in [0u32, 1, 2, 3, 7, 1001] {
            let s = p.alloc(1, id, 0).unwrap();
            assert_eq!(s % 4, (id % 4) as usize);
            assert!((SLOTS_PER_WORKER..2 * SLOTS_PER_WORKER).contains(&s));
        }
        let mut p = Players::new(1);
        let s = p.alloc(0, 5, 10).unwrap();
        p.free(s, 20);
        // other slots of the same residue exist, so fill them all to force reuse of `s`
        while p.alloc(0, 5, 20).is_some() {}
        assert!(!p.alive[s]);
        assert_eq!(p.alloc(0, 5, 27), None);
        assert_eq!(p.alloc(0, 5, 28), Some(s));
    }

    #[test]
    fn reuse_resets_every_field() {
        let mut p = Players::new(1);
        let s = p.alloc(0, 4, 0).unwrap();
        p.x[s] = 1.0;
        p.y[s] = 2.0;
        p.ux[s] = 0.5;
        p.uy[s] = 0.5;
        p.move_seq[s] = 9;
        p.last_use[s] = 3;
        p.balance[s] = 77;
        p.team[s] = 3;
        p.throw_flags[s] = 0x10;
        p.throw_until[s] = 99;
        p.aim[s] = (1, -1, 5);
        p.fresh[s] = 4;
        p.role[s] = YETI;
        p.gift[s] = true;
        p.out_until[s] = 99;
        p.picked[s] = 3;
        p.merit[s] = 7;
        p.free(s, 5);
        while p.alloc(0, 4, 13).map_or(false, |t| t != s) {}
        assert!(p.alive[s]);
        assert_eq!(p.id[s], 4);
        assert_eq!((p.x[s], p.y[s], p.ux[s], p.uy[s]), (0.0, 0.0, 0.0, 0.0));
        assert_eq!(p.move_seq[s], 0);
        assert_eq!(p.last_use[s], NEVER);
        assert_eq!((p.balance[s], p.team[s], p.throw_flags[s], p.throw_until[s]), (0, 0, 0, 0));
        assert_eq!((p.aim[s], p.fresh[s], p.joined[s], p.freed_at[s]), ((0, 0, NEVER), 0, 13, NEVER));
        assert_eq!((p.role[s], p.gift[s], p.out_until[s], p.picked[s], p.merit[s]), (ELF, false, 0, NEVER, 0));
        assert_eq!(p.flags(s, 0), 0);
    }

    #[test]
    fn flags_role_codes_and_out() {
        use crate::game::throw_flags;
        let mut p = Players::new(1);
        let s = p.alloc(0, 0, 0).unwrap();
        p.team[s] = 2;
        assert_eq!(p.flags(s, 0), 2);
        p.gift[s] = true;
        assert_eq!(p.flags(s, 0), 2 | 1 << 5);
        p.gift[s] = false;
        p.role[s] = YETI;
        assert_eq!(p.flags(s, 0), 2 | 2 << 5);
        p.role[s] = QUEEN;
        assert_eq!(p.flags(s, 0), 2 | 3 << 5);
        p.throw_flags[s] = throw_flags(2, 3, 5);
        p.throw_until[s] = 10;
        assert_eq!(p.flags(s, 9), 2 | 3 << 2 | 5 << 5);
        p.out_until[s] = 10;
        assert_eq!(p.flags(s, 9), 2 | 7 << 2 | 3 << 5);
        assert_eq!(p.flags(s, 10), 2 | 3 << 5);
        assert!(p.is_out(s, 9));
        assert!(!p.is_out(s, 10));
    }

    #[test]
    fn flags_throw_bits_expire() {
        let mut p = Players::new(1);
        let s = p.alloc(0, 0, 0).unwrap();
        p.team[s] = 2;
        p.throw_flags[s] = 0x20;
        p.throw_until[s] = 10;
        assert_eq!(p.flags(s, 9), 0x22);
        assert_eq!(p.flags(s, 10), 2);
    }
}
