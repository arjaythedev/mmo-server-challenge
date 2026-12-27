//! What the workers share about the clan war: the shrine's points, banners, the season board, the Kage, the raid as
//! everyone sees it, the duels, and the yokai and oni as viewers see them.

use crate::game::NOBODY;
use crate::table::CLANS;
use crate::world::{NAME_MAX, Name};
use std::cell::UnsafeCell;
use std::sync::atomic::Ordering::Relaxed;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicU8};
use std::sync::Mutex;

pub const REGIONS: usize = 16;

#[derive(Clone, Copy, Default)]
pub struct Kage {
    pub merit: u32,
    pub token: u64,
    pub name: Name,
}

/// The shrine and the season. Workers add their standing counts in phase A of a sample tick; the leader turns them
/// into points in phase B, rings the bell's board changes in phase B, and everyone reads in phase A.
#[derive(Default)]
pub struct Board {
    /// standing ninjas per clan in the ring, added by each worker this sample tick
    pub stand: [AtomicU32; CLANS],
    /// the last complete sample
    pub last_stand: [AtomicU32; CLANS],
    /// points per clan, by period parity (leader only writes)
    pub pts: [[AtomicU64; CLANS]; 2],
    pub banners: [AtomicU8; REGIONS],
    /// bumped whenever a banner changes
    pub banner_v: AtomicU32,
    pub shrines: [AtomicU32; CLANS],
    pub kos: [AtomicU32; CLANS],
    /// the best merit per clan so far (a quick check before the lock)
    pub top: [AtomicU32; CLANS],
    pub kage: Mutex<[Kage; CLANS]>,
    pub kage_v: AtomicU32,
}

impl Board {
    pub fn new() -> Self {
        let b = Board::default();
        for f in &b.banners {
            f.store(NOBODY, Relaxed);
        }
        b
    }

    /// The clan that took a period's shrine: most points, none on a tie or with no points at all.
    pub fn winner(&self, period: u64) -> u8 {
        let p: Vec<u64> = self.pts[(period & 1) as usize].iter().map(|a| a.load(Relaxed)).collect();
        let best = *p.iter().max().unwrap();
        if best == 0 || p.iter().filter(|&&v| v == best).count() > 1 {
            return NOBODY;
        }
        p.iter().position(|&v| v == best).unwrap() as u8
    }

    pub fn points(&self, period: u64) -> [u64; CLANS] {
        std::array::from_fn(|c| self.pts[(period & 1) as usize][c].load(Relaxed))
    }

    pub fn banner_list(&self) -> [u8; REGIONS] {
        std::array::from_fn(|r| self.banners[r].load(Relaxed))
    }

    pub fn leave_clan(&self, clan: u8, token: u64) {
        let c = clan as usize;
        let mut leaders = self.kage.lock().unwrap();
        if leaders[c].token == token {
            leaders[c] = Kage::default();
            self.top[c].store(0, Relaxed);
            self.kage_v.fetch_add(1, Relaxed);
        }
    }

    /// A player's merit went up: they may be their clan's new Kage, once they are Jonin.
    pub fn merit(&self, clan: u8, merit: u32, token: u64, name: &Name) {
        let c = clan as usize;
        let jonin = crate::table::table().ranks.iter().filter_map(|r| r.merit).max().unwrap_or(0);
        if merit < jonin || merit <= self.top[c].load(Relaxed) {
            return;
        }
        let mut k = self.kage.lock().unwrap();
        if merit > k[c].merit {
            let changed = k[c].token != token;
            k[c] = Kage { merit, token, name: *name };
            self.top[c].store(merit, Relaxed);
            if changed {
                self.kage_v.fetch_add(1, Relaxed);
            }
        }
    }

    /// The Kage of each clan by token (0: none yet).
    pub fn kage_tokens(&self) -> [u64; CLANS] {
        let k = self.kage.lock().unwrap();
        std::array::from_fn(|c| k[c].token)
    }

    pub fn kage_names(&self) -> [Name; CLANS] {
        let k = self.kage.lock().unwrap();
        std::array::from_fn(|c| k[c].name)
    }
}

/// The raid as every worker sees it; worker 0 runs it and writes this in phase A.
#[derive(Default)]
pub struct RaidView {
    /// bumped on every state change
    pub v: AtomicU32,
    pub state: AtomicU8,
    pub boss: AtomicU8,
    pub clan: AtomicU8,
    pub oni_id: AtomicU32,
    pub hp_pct: AtomicU8,
    pub start: AtomicU32,
    pub x: AtomicU32,
    pub y: AtomicU32,
    /// an oni is on the island now
    pub live: AtomicBool,
}

impl RaidView {
    pub fn pos(&self) -> (f32, f32) {
        (f32::from_bits(self.x.load(Relaxed)), f32::from_bits(self.y.load(Relaxed)))
    }
}

/// A yokai or oni as viewers see it.
#[derive(Clone, Copy)]
pub struct MobRec {
    pub id: u32,
    pub kind: u8,
    pub x: f32,
    pub y: f32,
    pub facing: u8,
    pub hp_pct: u8,
}

/// Worker 0 writes snapshot `step & 1` in phase A of a step; phase C of the step reads it, and phase A of the next
/// step reads it for hits (the same parity rule as the post's chat lines).
pub struct MobView {
    snaps: [UnsafeCell<(Vec<MobRec>, [f32; 4])>; 2],
}

unsafe impl Sync for MobView {}

impl Default for MobView {
    fn default() -> Self {
        MobView { snaps: [UnsafeCell::new((Vec::new(), EMPTY)), UnsafeCell::new((Vec::new(), EMPTY))] }
    }
}

const EMPTY: [f32; 4] = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];

impl MobView {
    /// The snapshot written in `step`, and the box around every mob in it.
    pub unsafe fn get(&self, step: u32) -> &(Vec<MobRec>, [f32; 4]) {
        &*self.snaps[step as usize & 1].get()
    }

    #[allow(clippy::mut_from_ref)]
    pub unsafe fn write(&self, step: u32) -> &mut (Vec<MobRec>, [f32; 4]) {
        &mut *self.snaps[step as usize & 1].get()
    }

    pub fn reset_box() -> [f32; 4] {
        EMPTY
    }
}

/// A challenge waiting for an answer: the challenger's stake is held until then.
pub struct Challenge {
    pub profile: u64,
    pub a: (u32, u32),
    pub b: (u32, u32),
    pub stake: u32,
    pub until: u32,
}

pub struct Bet {
    pub profile: u64,
    pub who: (u32, u32),
    /// the duellist's id it is on
    pub on: u32,
    pub amount: u32,
}

pub struct Fight {
    pub profiles: [u64; 2],
    pub id: u32,
    /// (slot, id) of each duellist
    pub a: (u32, u32),
    pub b: (u32, u32),
    pub stake: u32,
    pub started: u32,
    pub outside_until: [u32; 2],
    pub x: f32,
    pub y: f32,
    pub bets: Vec<Bet>,
}

impl Fight {
    pub fn totals(&self) -> (u32, u32) {
        let on = |id: u32| self.bets.iter().filter(|b| b.on == id).map(|b| b.amount).sum::<u32>();
        (on(self.a.1), on(self.b.1))
    }
}

#[derive(Default)]
pub struct Arena {
    pub challenges: Vec<Challenge>,
    pub fights: Vec<Fight>,
    pub next: u32,
}

impl Arena {
    pub fn busy(&self, id: u32) -> bool {
        self.challenges.iter().any(|c| c.a.1 == id || c.b.1 == id)
            || self.fights.iter().any(|f| f.a.1 == id || f.b.1 == id)
    }
}

/// The duels; anything in it makes worker 0 sweep it for timeouts.
#[derive(Default)]
pub struct Duels {
    pub arena: Mutex<Arena>,
    pub busy: AtomicBool,
}

impl Duels {
    pub fn lock(&self) -> std::sync::MutexGuard<'_, Arena> {
        self.arena.lock().unwrap()
    }

    pub fn touch(&self, a: &Arena) {
        self.busy.store(!a.challenges.is_empty() || !a.fights.is_empty(), Relaxed);
    }
}

pub fn name_str(n: &Name) -> &[u8] {
    &n[1..1 + (n[0] as usize).min(NAME_MAX)]
}
