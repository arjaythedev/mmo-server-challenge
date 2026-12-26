//! The whole harbor shares one clock. A price is valid for exactly the
//! window on the player's order. No per-tick job or client-supplied price.
use serde::Deserialize;
use std::sync::OnceLock;

#[derive(Deserialize)]
pub struct Buyer {
    min: u32,
    max: u32,
    bonus: u32,
    pub shrimp: u8,
    pub cost: u64,
}

impl Buyer {
    pub fn price(&self, weight: u32, value: u32) -> u64 {
        let base = u64::from(value);
        if (self.min..=self.max).contains(&weight) {
            base + (base * u64::from(self.bonus)).div_ceil(100)
        } else {
            base
        }
    }
}

#[derive(Deserialize)]
struct Schedule {
    ticks: u32,
    buyers: Vec<Buyer>,
}

pub fn buyer(tick: u32, window: u32) -> Option<&'static Buyer> {
    static SCHEDULE: OnceLock<Schedule> = OnceLock::new();
    let schedule = SCHEDULE.get_or_init(|| {
        let s: Schedule = serde_json::from_str(include_str!("../../../web/market-tides.json"))
            .expect("harbor market schedule");
        assert!(s.ticks > 0 && !s.buyers.is_empty());
        for b in &s.buyers {
            assert!(b.min <= b.max && b.bonus <= 40 && b.cost > 0 && (1..=6).contains(&b.shrimp));
        }
        s
    });
    (tick / schedule.ticks == window).then(|| &schedule.buyers[window as usize % schedule.buyers.len()])
}

#[test]
fn prices_roll_over_without_repricing_stale_orders() {
    let grill = buyer(1799, 0).unwrap();
    assert_eq!(grill.price(229, 21), 29);
    assert_eq!(grill.price(230, 21), 21);
    assert!(buyer(1800, 0).is_none());
    assert!(buyer(1799, 1).is_none());
    assert_eq!(buyer(1800, 1).unwrap().price(230, 21), 27);
    assert_eq!(buyer(9000, 5).unwrap().price(229, 21), 29);
}
