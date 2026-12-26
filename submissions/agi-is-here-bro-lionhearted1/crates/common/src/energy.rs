//! Passive energy: a stored value and the tick it was last settled at. The current value is worked out from
//! the time passed when it's read or spent (capped at `max`), so nothing runs per tick.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Energy {
    pub value: u32,
    pub max: u32,
    /// ticks per point regained
    pub regen: u32,
    /// tick the stored value is as of (with any part-earned point carried in the gap to `now`)
    pub at: u32,
}

impl Default for Energy {
    fn default() -> Self {
        Energy { value: 0, max: 0, regen: 1, at: 0 }
    }
}

impl Energy {
    pub fn full(max: u32, regen: u32, now: u32) -> Self {
        Energy { value: max, max, regen: regen.max(1), at: now }
    }

    /// Current value and the ticks until the next point (0 when full).
    pub fn read(&self, now: u32) -> (u32, u32) {
        let since = now.wrapping_sub(self.at);
        let gained = since / self.regen;
        let v = self.value.saturating_add(gained).min(self.max);
        if v >= self.max { (v, 0) } else { (v, self.regen - since % self.regen) }
    }

    /// Fold the time passed into the stored value, keeping a part-earned point.
    pub fn settle(&mut self, now: u32) {
        let since = now.wrapping_sub(self.at);
        let gained = since / self.regen;
        if self.value.saturating_add(gained) >= self.max {
            self.value = self.max;
            self.at = now;
        } else {
            self.value += gained;
            self.at = self.at.wrapping_add(gained * self.regen);
        }
    }

    /// Spend `cost`, or Err(ticks until there is enough).
    pub fn spend(&mut self, cost: u32, now: u32) -> Result<(), u32> {
        self.settle(now);
        if self.value >= cost {
            self.value -= cost;
            return Ok(());
        }
        if cost > self.max {
            return Err(u32::MAX);
        }
        let since = now.wrapping_sub(self.at);
        Err((cost - self.value) * self.regen - since)
    }

    /// Add energy (an item), capped at max.
    pub fn gain(&mut self, n: u32, now: u32) {
        self.settle(now);
        self.value = self.value.saturating_add(n).min(self.max);
        if self.value >= self.max {
            self.at = now;
        }
    }

    /// New stats (from items later): the value so far is kept, capped at the new max.
    pub fn set_stats(&mut self, max: u32, regen: u32, now: u32) {
        self.settle(now);
        let was_full = self.value >= self.max;
        self.max = max;
        self.regen = regen.max(1);
        self.value = self.value.min(max);
        if was_full || self.value == max {
            self.at = now;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn regen_is_passive_and_capped() {
        let mut e = Energy::full(100, 720, 1000);
        assert_eq!(e.read(5000), (100, 0));
        e.spend(30, 1000).unwrap();
        assert_eq!(e.read(1000), (70, 720));
        assert_eq!(e.read(1719), (70, 1));
        assert_eq!(e.read(1720), (71, 720));
        assert_eq!(e.read(1000 + 720 * 29), (99, 720));
        assert_eq!(e.read(1000 + 720 * 30), (100, 0));
        assert_eq!(e.read(1000 + 720 * 500), (100, 0));
    }

    #[test]
    fn spending_keeps_a_part_earned_point() {
        let mut e = Energy::full(100, 720, 0);
        e.spend(50, 0).unwrap();
        // 1.5 points earned: one is banked, the half point carries over
        e.spend(10, 1080).unwrap();
        assert_eq!(e.read(1080), (41, 360));
        assert_eq!(e.read(1440), (42, 720));
    }

    #[test]
    fn too_tired_says_how_long() {
        let mut e = Energy::full(100, 720, 0);
        e.spend(95, 0).unwrap();
        assert_eq!(e.spend(20, 100), Err(15 * 720 - 100));
        assert_eq!(e.read(100).0, 5);
        assert_eq!(e.spend(20, 15 * 720), Ok(()));
        assert_eq!(e.read(15 * 720), (0, 720));
        assert_eq!(e.spend(101, 15 * 720), Err(u32::MAX));
    }

    #[test]
    fn full_does_not_bank_time() {
        let mut e = Energy::full(100, 720, 0);
        e.spend(0, 100_000).unwrap();
        e.spend(10, 100_000).unwrap();
        assert_eq!(e.read(100_000 + 719), (90, 1));
    }

    #[test]
    fn stats_change_and_tick_wrap() {
        let mut e = Energy::full(100, 720, u32::MAX - 10);
        e.spend(10, u32::MAX - 10).unwrap();
        assert_eq!(e.read(709), (91, 720));
        e.set_stats(200, 360, 709);
        assert_eq!(e.read(709), (91, 360));
        assert_eq!(e.read(709 + 360 * 109), (200, 0));
        e.set_stats(50, 360, 709);
        assert_eq!(e.read(709), (50, 0));
    }
}
