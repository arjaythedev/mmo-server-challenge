//! Rounds (spec 5.2, 14.9). Ticks 0-599 are a short warm-up round 0. Each later round starts where the
//! last one ended and lasts at most 6,000 ticks. The round's first win ends it 200 ticks later. The last
//! 200 ticks of every round are the Christmas Truce (after a win, its celebration).

pub const ROUND_LEN: u32 = 6000;
pub const WARM_UP: u32 = 600;
pub const TRUCE: u32 = 200;
/// A hotspot jump this soon after a round starts loads no sleigh (30 s).
pub const NO_LOAD: u32 = 600;

/// The current round: its number (0 is the warm-up), its first tick and its wipe tick.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Round {
    pub n: u32,
    pub start: u32,
    pub end: u32,
}

impl Round {
    pub fn new() -> Self {
        Round { n: 0, start: 0, end: WARM_UP }
    }

    /// The last 200 ticks before the wipe: nothing about the game changes.
    pub fn in_truce(&self, tick: u32) -> bool {
        tick >= self.end - TRUCE // end >= 200: the warm-up's 600, a win's tick + 200, or start + 6000
    }

    /// The wipe tick, which is also the next round's first tick.
    pub fn is_end(&self, tick: u32) -> bool {
        tick >= self.end
    }

    /// The round's first win moves the wipe to 200 ticks after it (never past the cap).
    pub fn on_win(&mut self, tick: u32) {
        self.end = self.end.min(tick.saturating_add(TRUCE));
    }

    /// After the wipe the next round starts at once, capped at 6,000 ticks.
    pub fn next(&mut self) {
        *self = Round { n: self.n + 1, start: self.end, end: self.end.saturating_add(ROUND_LEN) };
    }

    /// Whether a hotspot jump at `tick` loads a sleigh: not in a truce, nor within 600 ticks of the round's
    /// start. That also covers a wipe on the jump tick, where the ring left holds only that tick's footprints.
    pub fn loads(&self, tick: u32) -> bool {
        !self.in_truce(tick) && tick.saturating_sub(self.start) >= NO_LOAD
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// With no win, rounds keep the old grid: warm-up 0..600, then 6,000 ticks each, with the truce in the
    /// last 200 of each.
    #[test]
    fn round_math() {
        let mut r = Round::new();
        let (mut ends, mut truce, mut rounds) = (vec![], vec![], vec![]);
        for t in 0..13_000 {
            if r.is_end(t) {
                ends.push(t);
                r.next();
            }
            if r.in_truce(t) {
                truce.push(t);
            }
            if [0, 599, 600, 6599, 6600, 12_599, 12_600].contains(&t) {
                rounds.push(r.n);
            }
        }
        assert_eq!(ends, [600, 6600, 12_600]);
        assert_eq!(truce, (400..600).chain(6400..6600).chain(12_400..12_600).collect::<Vec<_>>());
        assert_eq!(rounds, [0, 0, 1, 1, 2, 2, 3]);
        // no overflow panic at the top of the range
        let mut top = Round { n: 1, start: u32::MAX - 10, end: u32::MAX };
        top.on_win(u32::MAX - 5);
        top.next();
        let _ = (top.in_truce(u32::MAX), top.is_end(u32::MAX), top.loads(u32::MAX));
    }

    /// After a win-shortened round the next one is capped at 6,000 ticks again, with its truce at +5800.
    #[test]
    fn cap_still_6000() {
        let mut r = Round { n: 3, start: 12_600, end: 18_600 };
        r.on_win(13_000);
        assert_eq!(r, Round { n: 3, start: 12_600, end: 13_200 });
        assert!(!r.in_truce(12_999) && r.in_truce(13_000) && !r.is_end(13_199) && r.is_end(13_200));
        r.next();
        assert_eq!(r, Round { n: 4, start: 13_200, end: 19_200 });
        assert!(!r.in_truce(13_200 + 5799) && r.in_truce(13_200 + 5800));
        r.on_win(13_300);
        r.on_win(13_400);
        assert_eq!(r.end, 13_500, "a later win never moves the wipe");
    }

    /// On the no-win grid every landing tick loads; a landing in a truce or within 600 ticks of a round's
    /// start (a wipe on the landing tick included) does not.
    #[test]
    fn landing_ticks_never_in_truce() {
        let mut r = Round::new();
        for t in 0..1200 * 1000 {
            if r.is_end(t) {
                r.next();
            }
            if t % 1200 == 0 && t > 0 {
                assert!(r.loads(t) && !r.is_end(t), "landing tick {t}");
            }
        }
        let r = Round { n: 2, start: 1200, end: 7200 };
        assert_eq!([1200, 1799, 1800, 6999, 7000].map(|t| r.loads(t)), [false, false, true, true, false]);
    }
}
