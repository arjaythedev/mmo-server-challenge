mod access;
pub use access::Access;
use crate::game::Profile;
use std::cell::UnsafeCell;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use std::sync::Mutex;

#[derive(Clone, Copy)]
pub enum Mail {
    /// damage, or a heal (kind HK_HEAL), to a player (to its owner); `from_slot` is NO_SLOT for a yokai or oni, `duel`
    /// the attacker's duel (0: none), `clan` the attacker's (255 for a mob)
    Hurt { slot: u32, id: u32, from_slot: u32, from_id: u32, clan: u8, amount: u8, kind: u8, element: u8, duel: u32 },
    /// a rooting grove holds this player until then
    Root { slot: u32, id: u32, until: u32, duel: u32 },
    /// a KO this player made (to the KOer's owner)
    Ko { slot: u32, id: u32, victim: u32, victim_clan: u8, bounty: u32, duel: bool },
    /// a player's hit on a yokai or the oni (to worker 0)
    MobHit { profile: u64, mob: u32, dmg: u16, from_slot: u32, from_id: u32, kind: u8, element: u8 },
    /// something earned elsewhere: ryo, scrolls, merit, a food (255 none), an outfit token, and a quest kind it counts
    /// for (255 none)
    Grant { profile: u64, slot: u32, id: u32, ryo: u32, scrolls: u16, merit: u16, food: u8, token: bool, quest: u8 },
    /// a duel this player is in started, against `foe`
    DuelOn { slot: u32, id: u32, duel: u32, foe: u32 },
    /// this player's duel is over
    DuelOff { slot: u32, id: u32, duel: u32 },
    /// a frame for one player, built elsewhere
    Frame { slot: u32, id: u32, op: u8, len: u8, body: [u8; 24] },
}

pub const NO_SLOT: u32 = u32::MAX;

impl Mail {
    /// A frame for one player; the body must fit 24 bytes.
    pub fn frame(slot: u32, id: u32, op: u8, b: &[u8]) -> Mail {
        let mut body = [0u8; 24];
        body[..b.len()].copy_from_slice(b);
        Mail::Frame { slot, id, op, len: b.len() as u8, body }
    }
}

/// A frame for every player within `r2` (squared) of (x, y), of clan `clan` only unless that is 255.
pub struct Line {
    pub op: u8,
    pub x: f32,
    pub y: f32,
    pub r2: f32,
    pub clan: u8,
    pub body: Vec<u8>,
}

pub const EVERYONE: f32 = f32::INFINITY;

/// Mailboxes between workers, and each worker's chat lines, kept twice over by
/// step parity (ticks run so far, one by one, unlike the tick number, which
/// skips when the server falls behind). In phase A of step t a worker writes parity t & 1 and reads
/// (then clears) the mail of parity (t + 1) & 1, which tick t - 1 wrote. The
/// barriers keep any worker from being in phase A of t + 1 while another is
/// still in phase A of t - 1, so no buffer is read and written at once. Chat
/// lines written in phase A of t are read in phase C of t, and their buffer is
/// next cleared in phase A of t + 2, after every worker has left phase C of t.
pub struct Post {
    workers: usize,
    boxes: Box<[UnsafeCell<Vec<Mail>>]>,
    chat: Box<[UnsafeCell<Vec<Line>>]>,
}

unsafe impl Sync for Post {}

impl Post {
    pub fn new(workers: usize) -> Self {
        Post {
            workers,
            boxes: (0..2 * workers * workers).map(|_| UnsafeCell::new(Vec::new())).collect(),
            chat: (0..2 * workers).map(|_| UnsafeCell::new(Vec::new())).collect(),
        }
    }

    #[allow(clippy::mut_from_ref)]
    pub unsafe fn outbox(&self, step: u32, from: usize, to: usize) -> &mut Vec<Mail> {
        &mut *self.boxes[((step as usize & 1) * self.workers + from) * self.workers + to].get()
    }

    #[allow(clippy::mut_from_ref)]
    pub unsafe fn inbox(&self, step: u32, from: usize, to: usize) -> &mut Vec<Mail> {
        &mut *self.boxes[((step.wrapping_add(1) as usize & 1) * self.workers + from) * self.workers + to].get()
    }

    #[allow(clippy::mut_from_ref)]
    pub unsafe fn lines(&self, step: u32, worker: usize) -> &mut Vec<Line> {
        &mut *self.chat[(step as usize & 1) * self.workers + worker].get()
    }
}

const KEEP_MAX: usize = 50_000;

#[derive(Default)]
struct Kept {
    access: access::Index,
    map: HashMap<u64, (Profile, u32)>,
    restored: usize,
    order: VecDeque<(u64, u32)>,
    /// token -> (worker, player id) of the session playing that profile
    live: HashMap<u64, (usize, u32)>,
    /// (worker, player id) of sessions to close because a RESUME took their token
    evict: Vec<(usize, u32)>,
    credits: HashMap<u64, Vec<Credit>>,
}

pub enum Credit {
    Payout { ryo: u32, scrolls: u16, merit: u16, duel_win: bool },
    Score { day: u32, game: u8, score: u32 },
}

impl Credit {
    pub fn apply(self, p: &mut Profile, body: &mut Vec<u8>) -> u32 {
        let amount = match self {
            Self::Payout { ryo, scrolls, merit, duel_win } => {
                p.scrolls = p.scrolls.saturating_add(scrolls);
                p.merit = p.merit.saturating_add(merit as u32);
                if duel_win {
                    p.advance_quest(crate::game::QK_DUEL, 1);
                }
                ryo
            }
            Self::Score { day, game, score } => {
                if let Some(a) = &mut p.access {
                    let best = &mut a.best[game as usize];
                    *best = (*best).max(score);
                }
                p.dojo.update(day, game, score, body)
            }
        };
        p.ryo = p.ryo.saturating_add(amount as u64);
        amount
    }
}

pub enum Claim {
    Got(Box<Profile>),
    /// another session still holds it; it has been told to let go
    Wait,
    Miss,
}

/// Profiles by token: those of players who left (the most recent KEEP_MAX), and who holds
/// the ones in play.
#[derive(Default)]
pub struct Vault {
    pub saves: Option<crate::saves::Saves>,
    inner: Mutex<Kept>,
    pending_events: AtomicUsize,
}

impl Vault {
    pub fn restore(&self, profiles: impl Iterator<Item = Profile>) {
        let mut k = self.inner.lock().unwrap();
        for mut p in profiles {
            k.access.register(&mut p);
            k.order.push_back((p.token, u32::MAX));
            k.map.insert(p.token, (p, u32::MAX));
        }
        // A restart moves the previously online players into the dormant cache too.
        k.restored = k.map.len();
    }

    pub fn save(&self, p: &Profile, urgent: bool) {
        if let Some(saves) = &self.saves {
            saves.update(p.token, Some(p.clone()), urgent);
        }
    }

    /// A resumed player left: keep their profile, and release their hold on it.
    pub fn put(&self, mut p: Profile, id: u32, tick: u32) {
        let mut g = self.inner.lock().unwrap();
        let k = &mut *g;
        if let Some(credits) = k.credits.remove(&p.token) {
            for credit in credits { credit.apply(&mut p, &mut Vec::new()); }
            self.signal(k);
        }
        self.save(&p, true);
        if k.live.get(&p.token).is_some_and(|h| h.1 == id) {
            k.live.remove(&p.token);
        }
        if k.order.len() > 2 * KEEP_MAX.max(k.restored) {
            k.order.retain(|(token, at)| k.map.get(token).is_some_and(|e| e.1 == *at));
        }
        k.order.push_back((p.token, tick));
        k.map.insert(p.token, (p, tick));
        while let Some(&(token, at)) = k.order.front() {
            if k.map.len() <= KEEP_MAX.max(k.restored) {
                break;
            }
            k.order.pop_front();
            if k.map.get(&token).is_some_and(|e| e.1 == at) {
                if let Some((old, _)) = k.map.remove(&token) { k.access.forget(&old); }
                if let Some(saves) = &self.saves {
                    saves.update(token, None, false);
                }
            }
        }
    }

    /// RESUME: the profile for `token`, now held by player `id` on `worker`.
    /// If a live or stale session still holds it, that session is evicted and
    /// the caller collects the profile once it has been put back.
    pub fn claim(&self, device: u64, worker: usize, id: u32) -> Claim {
        let mut g = self.inner.lock().unwrap();
        let k = &mut *g;
        let Some(token) = k.access.resolve(device) else { return Claim::Miss };
        if let Some(&(w, holder)) = k.live.get(&token) {
            if holder != id {
                k.evict.push((w, holder));
                self.signal(k);
                k.live.insert(token, (worker, id));
                return Claim::Wait;
            }
        }
        match k.map.remove(&token) {
            Some((p, _)) => {
                k.live.insert(token, (worker, id));
                Claim::Got(Box::new(p.for_device(device)))
            }
            _ => Claim::Miss,
        }
    }

    /// A claim that had to wait: the profile, once its old session put it back.
    /// Miss if a later RESUME claimed the token since.
    pub fn collect(&self, device: u64, id: u32) -> Claim {
        let mut g = self.inner.lock().unwrap();
        let k = &mut *g;
        let Some(token) = k.access.resolve(device) else { return Claim::Miss };
        if k.live.get(&token).is_none_or(|h| h.1 != id) {
            return Claim::Miss;
        }
        match k.map.remove(&token) {
            Some((p, _)) => Claim::Got(Box::new(p.for_device(device))),
            None => Claim::Wait,
        }
    }

    /// Player `id` on `worker` plays the profile `token`.
    pub fn hold(&self, p: &mut Profile, worker: usize, id: u32) {
        let mut k = self.inner.lock().unwrap();
        k.access.register(p);
        k.live.insert(p.token, (worker, id));
    }

    /// Give up a claim (its wait timed out, or the claimant left).
    pub fn unclaim(&self, device: u64, id: u32) {
        let mut g = self.inner.lock().unwrap();
        let Some(token) = g.access.resolve(device) else { return };
        if g.live.get(&token).is_some_and(|h| h.1 == id) {
            g.live.remove(&token);
        }
    }

    fn signal(&self, k: &Kept) {
        self.pending_events.store(k.evict.len() + k.credits.len(), Relaxed);
    }

    // The original session has gone. Serialize with claim and put, so a transfer
    // either picks up the credited snapshot or drains the credit on its new worker.
    pub fn credit(&self, token: u64, credit: Credit) {
        let mut k = self.inner.lock().unwrap();
        if let Some((p, _)) = k.map.get_mut(&token) {
            credit.apply(p, &mut Vec::new());
            self.save(p, true);
        } else if k.live.contains_key(&token) {
            k.credits.entry(token).or_default().push(credit);
            self.signal(&k);
        }
    }

    pub fn take_credits(&self, token: u64) -> Vec<Credit> {
        let mut k = self.inner.lock().unwrap();
        let credits = k.credits.remove(&token).unwrap_or_default();
        self.signal(&k);
        credits
    }

    pub fn events(&self, worker: usize, out: &mut Vec<u32>) -> Vec<u64> {
        if self.pending_events.load(Relaxed) == 0 {
            return Vec::new();
        }
        let mut g = self.inner.lock().unwrap();
        g.evict.retain(|&(w, id)| {
            if w == worker {
                out.push(id);
            }
            w != worker
        });
        self.signal(&g);
        g.credits.keys().filter(|t| g.live.get(t).is_some_and(|h| h.0 == worker)).copied().collect()
    }
}
