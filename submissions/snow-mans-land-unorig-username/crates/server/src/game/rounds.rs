//! Rounds (spec 5.2): 6,000 ticks each, offset by 600, so boundaries fall at 600 + 6000k and never on a
//! hotspot landing tick. Ticks 0-599 are a short warm-up round 0. The last 200 ticks before each
//! boundary are the Christmas Truce.

pub const ROUND_LEN: u32 = 6000;
pub const ROUND_OFFSET: u32 = 600;
pub const TRUCE: u32 = 200;

/// 0 for tick < 600, then 1 + (tick - 600) / 6000.
pub fn round_of(tick: u32) -> u32 {
    if tick < ROUND_OFFSET {
        0
    } else {
        1 + (tick - ROUND_OFFSET) / ROUND_LEN
    }
}

/// Ticks since the start of a full-length round; the warm-up's 0..=599 count as its last 600.
fn into_round(tick: u32) -> u32 {
    if tick < ROUND_OFFSET {
        tick + ROUND_LEN - ROUND_OFFSET
    } else {
        (tick - ROUND_OFFSET) % ROUND_LEN
    }
}

/// The last 200 ticks before each round end (ends at 600 + 6000k): 400..=599, 6400..=6599, ...
pub fn in_truce(tick: u32) -> bool {
    into_round(tick) >= ROUND_LEN - TRUCE
}

/// The first tick of rounds 1, 2, ...: 600, 6600, 12600, ...
pub fn is_round_end(tick: u32) -> bool {
    tick >= ROUND_OFFSET && into_round(tick) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_math() {
        for (t, r) in [(0, 0), (599, 0), (600, 1), (6599, 1), (6600, 2), (12_599, 2), (12_600, 3)] {
            assert_eq!(round_of(t), r, "round_of({t})");
        }
        for t in (400..=599).chain(6400..=6599).chain(12_400..=12_599) {
            assert!(in_truce(t), "{t} is in the truce");
        }
        for t in [0, 399, 600, 601, 6399, 6600, 12_399, 12_600] {
            assert!(!in_truce(t), "{t} is not in the truce");
        }
        let ends: Vec<u32> = (0..13_000).filter(|&t| is_round_end(t)).collect();
        assert_eq!(ends, [600, 6600, 12_600]);
        // no overflow panic at the top of the range
        let _ = (round_of(u32::MAX), in_truce(u32::MAX), is_round_end(u32::MAX));
    }

    #[test]
    fn landing_ticks_never_in_truce() {
        for k in 1..1000 {
            assert!(!in_truce(1200 * k), "landing tick {}", 1200 * k);
            assert!(!is_round_end(1200 * k), "landing tick {}", 1200 * k);
        }
    }
}
