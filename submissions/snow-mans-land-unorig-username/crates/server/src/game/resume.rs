//! Resume tokens: every player gets an unguessable token at join. A leaver's team, merit and name stay
//! under its token for 120 s, at most 4,096 leavers (the oldest go first). A rejoining client hands the
//! token in once with RESUME, and phase 2 restores what it kept. A token whose player is still connected
//! (the server has not seen the drop yet) works too.

use std::collections::hash_map::RandomState;
use std::collections::{HashMap, VecDeque};
use std::hash::BuildHasher;

/// 120 s.
pub const KEEP_TICKS: u32 = 2400;
pub const KEEP_MAX: usize = 4096;

/// What a leaver's token keeps.
#[derive(Debug, PartialEq)]
pub struct Kept {
    pub team: u8,
    pub merit: u32,
    /// The round the merit was earned in.
    pub round: u32,
    pub name: String,
}

#[derive(Debug, PartialEq)]
pub enum Taken {
    Left(Kept),
    /// The slot of a player still connected; that slot no longer holds a token.
    Live(usize),
}

enum At {
    Live(usize),
    Left(Kept),
}

pub struct Tokens {
    /// SipHash keyed from OS randomness, over a counter: unguessable without the key.
    key: RandomState,
    n: u64,
    /// Each slot's token, 0 for none.
    slot: Vec<u64>,
    map: HashMap<u64, At>,
    /// Leavers' tokens and leave ticks, oldest first.
    left: VecDeque<(u64, u32)>,
}

impl Tokens {
    pub fn new(slots: usize) -> Self {
        // sized for every slot live plus KEEP_MAX leavers (and the one a leave adds before expiring): no rehash in a run
        let (map, left) = (HashMap::with_capacity(slots + KEEP_MAX + 1), VecDeque::with_capacity(KEEP_MAX + 1));
        Tokens { key: RandomState::new(), n: 0, slot: vec![0; slots], map, left }
    }

    /// A new token for the player joining slot `s`.
    pub fn issue(&mut self, s: usize) -> u64 {
        self.n += 1;
        let t = self.key.hash_one(self.n).max(1); // 0 means none
        self.map.remove(&self.slot[s]);
        self.slot[s] = t;
        self.map.insert(t, At::Live(s));
        t
    }

    /// Slot `s`'s token, 0 for none.
    pub fn of(&self, s: usize) -> u64 {
        self.slot[s]
    }

    /// Tokens held (live players' and leavers'), then leavers' alone, for the `[game]` line.
    pub fn counts(&self) -> (usize, usize) {
        (self.map.len(), self.left.len())
    }

    /// Slot `s` leaves at `tick`; its token keeps `k` (a slot without a token keeps nothing).
    pub fn leave(&mut self, s: usize, tick: u32, k: Kept) {
        let t = std::mem::take(&mut self.slot[s]);
        if t != 0 {
            self.map.insert(t, At::Left(k));
            self.left.push_back((t, tick));
        }
        self.expire(tick);
    }

    /// Hands `token` in at `tick`: good once, and for a leaver only up to KEEP_TICKS after the leave.
    pub fn take(&mut self, token: u64, tick: u32) -> Option<Taken> {
        self.expire(tick);
        match self.map.remove(&token)? {
            At::Live(s) => {
                self.slot[s] = 0;
                Some(Taken::Live(s))
            }
            At::Left(k) => {
                self.left.retain(|e| e.0 != token);
                Some(Taken::Left(k))
            }
        }
    }

    /// Forgets leavers older than KEEP_TICKS, and the oldest beyond KEEP_MAX.
    fn expire(&mut self, tick: u32) {
        while let Some(&(t, at)) = self.left.front() {
            if self.left.len() <= KEEP_MAX && tick.wrapping_sub(at) <= KEEP_TICKS {
                break;
            }
            self.left.pop_front();
            self.map.remove(&t);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kept(team: u8) -> Kept {
        Kept { team, merit: 30, round: 1, name: format!("p{team}") }
    }

    #[test]
    fn issue_gives_distinct_nonzero_tokens() {
        let mut t = Tokens::new(8);
        let a: Vec<u64> = (0..8).map(|s| t.issue(s)).collect();
        assert!(a.iter().all(|&x| x != 0));
        let mut d = a.clone();
        d.sort();
        d.dedup();
        assert_eq!(d.len(), 8);
        assert_eq!(t.of(3), a[3]);
        // another server's tokens differ: the key is random
        assert_ne!(Tokens::new(1).issue(0), Tokens::new(1).issue(0));
    }

    #[test]
    fn a_token_is_good_once() {
        let mut t = Tokens::new(4);
        let a = t.issue(1);
        t.leave(1, 10, kept(2));
        assert_eq!(t.of(1), 0);
        assert_eq!(t.take(a ^ 1, 11), None, "a wrong token");
        assert_eq!(t.take(0, 11), None);
        assert_eq!(t.take(a, 11), Some(Taken::Left(kept(2))));
        assert_eq!(t.take(a, 11), None, "consumed");
        assert!(t.left.is_empty() && t.map.is_empty());
    }

    #[test]
    fn a_live_token_hands_over_its_slot() {
        let mut t = Tokens::new(4);
        let a = t.issue(2);
        assert_eq!(t.take(a, 5), Some(Taken::Live(2)));
        assert_eq!(t.of(2), 0);
        t.leave(2, 6, kept(0));
        assert_eq!(t.take(a, 7), None, "the old session's leave keeps nothing");
        assert!(t.left.is_empty());
    }

    #[test]
    fn leavers_expire_after_120_s() {
        let mut t = Tokens::new(4);
        let (a, b) = (t.issue(0), t.issue(1));
        t.leave(0, 100, kept(0));
        t.leave(1, 100, kept(1));
        assert_eq!(t.take(a, 100 + KEEP_TICKS), Some(Taken::Left(kept(0))), "the last tick");
        assert_eq!(t.take(b, 101 + KEEP_TICKS), None, "one tick late");
        assert!(t.map.is_empty() && t.left.is_empty());
        // a leave far later purges what expired before it
        let c = t.issue(2);
        t.leave(2, 10, kept(2));
        let d = t.issue(3);
        t.leave(3, 20 + KEEP_TICKS, kept(3));
        assert_eq!((t.map.len(), t.left.len()), (1, 1));
        assert_eq!(t.take(c, 20 + KEEP_TICKS), None);
        assert_eq!(t.take(d, 20 + KEEP_TICKS), Some(Taken::Left(kept(3))));
    }

    #[test]
    fn at_most_4096_leavers_oldest_go_first() {
        let mut t = Tokens::new(1);
        let toks: Vec<u64> = (0..KEEP_MAX + 1)
            .map(|_| {
                let x = t.issue(0);
                t.leave(0, 7, kept(1));
                x
            })
            .collect();
        assert_eq!((t.map.len(), t.left.len()), (KEEP_MAX, KEEP_MAX));
        assert_eq!(t.take(toks[0], 7), None, "evicted");
        assert_eq!(t.take(toks[1], 7), Some(Taken::Left(kept(1))));
        assert_eq!(t.take(toks[KEEP_MAX], 7), Some(Taken::Left(kept(1))));
        assert_eq!((t.map.len(), t.left.len()), (KEEP_MAX - 2, KEEP_MAX - 2));
    }
}
