//! Team quick-pings (client PING 0xB6, server PINGED 0xA6): a player sends a preset, and everyone within
//! 150 units of her, her too and on any team, gets it the same tick on the same code path.

use super::for_each_near;
use crate::grid::Grid;
use crate::players::{Players, NEVER};

/// 1 Queen here!, 2 Yeti incoming!, 3 Got a present!, 4 Help!
pub const PING_KINDS: std::ops::RangeInclusive<u8> = 1..=4;
/// A sender's pings closer together than this (2 s) are ignored.
pub const PING_EVERY: u32 = 40;
pub const PING_RANGE: f32 = 150.0;
/// PINGED frames per tick at most (12 B each), so a crowd of pingers can't blow the send budget.
pub const PING_CAP: usize = 2000;

/// A PING of `kind` at `tick` from a sender whose last accepted one was at `last` (NEVER: none yet).
pub fn ping_allowed(last: u32, tick: u32, kind: u8) -> bool {
    PING_KINDS.contains(&kind) && (last == NEVER || tick.wrapping_sub(last) >= PING_EVERY)
}

/// Takes this tick's `pings` (pinger slot, kind) in order and writes their relays to `out` (cleared first):
/// (recipient slot, pinger slot, kind) for every player in the sorted grid within PING_RANGE of the pinger,
/// at most PING_CAP in all (the rest are dropped), sorted by recipient and in ping order for each.
pub fn relay(g: &Grid, p: &Players, pings: &mut Vec<(usize, u8)>, out: &mut Vec<(usize, usize, u8)>) {
    out.clear();
    for (s, kind) in pings.drain(..) {
        if out.len() == PING_CAP {
            break;
        }
        for_each_near(g, p.x[s], p.y[s], PING_RANGE, |r, _| {
            if out.len() < PING_CAP {
                out.push((r, s, kind));
            }
        });
    }
    out.sort_by_key(|r| r.0); // stable: each recipient's pings stay in order
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(p: &mut Players, id: u32, at: (f32, f32)) -> usize {
        let s = p.alloc(0, id, 0).unwrap();
        (p.x[s], p.y[s]) = at;
        s
    }

    #[test]
    fn ping_allowed_kinds_and_2_s() {
        for kind in [0, 5, 255] {
            assert!(!ping_allowed(NEVER, 100, kind), "kind {kind}");
        }
        assert!((1..=4).all(|k| ping_allowed(NEVER, 0, k)), "the first ping counts at once");
        assert!(!ping_allowed(100, 139, 1));
        assert!(ping_allowed(100, 140, 1));
        assert!(ping_allowed(u32::MAX - 10, 29, 4), "across the tick wrap");
    }

    #[test]
    fn relay_reaches_150_on_any_team_and_the_pinger() {
        let (mut p, mut g) = (Players::new(1), Grid::new(8192));
        let me = put(&mut p, 1, (5000.0, 5000.0));
        let edge = put(&mut p, 2, (5000.0, 4850.0)); // exactly 150 away
        let diag = put(&mut p, 3, (5106.0, 5106.0)); // 149.9
        p.team[edge] = 3;
        put(&mut p, 4, (5150.01, 5000.0)); // just past
        put(&mut p, 5, (9000.0, 9000.0));
        let corner = put(&mut p, 6, (10_000.0, 10_000.0));
        let near_corner = put(&mut p, 7, (9_900.0, 9_950.0));
        g.sort(&p, 0);
        let (mut pings, mut out) = (vec![(me, 4), (corner, 1)], vec![]);
        relay(&g, &p, &mut pings, &mut out);
        let mut want = vec![(me, me, 4), (edge, me, 4), (diag, me, 4), (corner, corner, 1), (near_corner, corner, 1)];
        want.sort();
        assert_eq!((out, pings.len()), (want, 0));
    }

    #[test]
    fn relay_caps_frames_per_tick_and_clears() {
        let (mut p, mut g) = (Players::new(1), Grid::new(8192));
        // 1,500 players, every one within about 100 units of every pinger (150 is the bound)
        let s: Vec<usize> = (0..1500).map(|i| put(&mut p, i, (4950.0 + (i % 100) as f32, 4950.0 + (i / 100) as f32))).collect();
        (p.x[s[2]], p.y[s[2]]) = (5000.0, 5000.0);
        g.sort(&p, 0);
        let (mut pings, mut out) = (vec![(s[0], 1), (s[1], 2), (s[2], 3)], vec![]);
        relay(&g, &p, &mut pings, &mut out);
        assert_eq!(out.len(), PING_CAP);
        let from = |k: usize| out.iter().filter(|r| r.1 == s[k]).count();
        assert_eq!([from(0), from(1), from(2)], [1500, 500, 0], "the first ping reaches all, the second what is left, the third none");
        assert!(out.windows(2).all(|w| (w[0].0, w[0].1) < (w[1].0, w[1].1)), "by recipient, then in ping order (pinger slots ascend here)");
        relay(&g, &p, &mut pings, &mut out);
        assert!(out.is_empty(), "a tick with no pings relays nothing");
    }
}
