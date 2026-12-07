//! Pure rules for MOVE, USE and LAYER.

use crate::players::{Players, NEVER};
use tide::core::{core, step_pos, unit_dir};

/// A non-finite direction normalizes to (0, 0): stop.
pub fn apply_move(p: &mut Players, slot: usize, seq: u32, dx: f32, dy: f32) {
    let (ux, uy) = unit_dir(dx, dy);
    p.ux[slot] = ux;
    p.uy[slot] = uy;
    p.move_seq[slot] = seq;
}

pub fn step(p: &mut Players, slots: std::ops::Range<usize>) {
    for s in slots {
        if p.alive[s] {
            let (x, y) = step_pos(p.x[s], p.y[s], p.ux[s], p.uy[s]);
            p.x[s] = x;
            p.y[s] = y;
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum UseReply {
    Result { outcome: u16, balance: u64 },
    TooSoon,
}

pub fn apply_use(p: &mut Players, slot: usize, tick: u32, u: f64) -> UseReply {
    let c = core();
    if p.last_use[slot] != NEVER && tick.wrapping_sub(p.last_use[slot]) < c.use_.cooldown_ticks {
        return UseReply::TooSoon;
    }
    let idx = c.roll(u);
    p.last_use[slot] = tick;
    p.balance[slot] += c.use_.outcomes[idx].reward;
    UseReply::Result { outcome: idx as u16, balance: p.balance[slot] }
}

/// None = no-op (layer 0), Some((opcode, reason)) = REJECT.
pub fn apply_layer(layer: u8) -> Option<(u8, u8)> {
    if layer == 0 {
        None
    } else {
        Some((0x04, 16))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tide::rng::SplitMix64;

    fn one() -> (Players, usize) {
        let mut p = Players::new(1);
        let s = p.alloc(0, 0, 0).unwrap();
        (p, s)
    }

    #[test]
    fn move_matches_common() {
        let mut rng = SplitMix64(42);
        let (mut p, s) = one();
        p.x[s] = 5000.0;
        p.y[s] = 5000.0;
        for i in 0..1000u32 {
            let dx = (rng.f64() * 2.0 - 1.0) as f32 * 3.0;
            let dy = (rng.f64() * 2.0 - 1.0) as f32 * 3.0;
            apply_move(&mut p, s, i + 1, dx, dy);
            assert_eq!(p.move_seq[s], i + 1);
            let (ux, uy) = unit_dir(dx, dy);
            let (mut ex, mut ey) = (p.x[s], p.y[s]);
            for _ in 0..50 {
                (ex, ey) = step_pos(ex, ey, ux, uy);
                step(&mut p, s..s + 1);
            }
            assert_eq!((p.x[s].to_bits(), p.y[s].to_bits()), (ex.to_bits(), ey.to_bits()));
            // keep the walker near the middle so clamping stays rare
            p.x[s] = 5000.0;
            p.y[s] = 5000.0;
        }
    }

    #[test]
    fn nonfinite_move_stops() {
        let (mut p, s) = one();
        p.x[s] = 100.0;
        for (dx, dy) in [(f32::NAN, 1.0), (1.0, f32::INFINITY), (f32::NEG_INFINITY, f32::NAN), (0.0, 0.0)] {
            apply_move(&mut p, s, 1, 1.0, 0.0);
            apply_move(&mut p, s, 2, dx, dy);
            let before = (p.x[s], p.y[s]);
            step(&mut p, s..s + 1);
            assert_eq!((p.x[s], p.y[s]), before);
        }
    }

    #[test]
    fn use_cooldown() {
        let (mut p, s) = one();
        assert!(matches!(apply_use(&mut p, s, 100, 0.5), UseReply::Result { .. }));
        assert_eq!(apply_use(&mut p, s, 119, 0.5), UseReply::TooSoon);
        assert!(matches!(apply_use(&mut p, s, 120, 0.5), UseReply::Result { .. }));
    }

    #[test]
    fn use_balance_sums_rewards() {
        let (mut p, s) = one();
        let mut rng = SplitMix64(7);
        let mut sum = 0u64;
        for i in 0..200u32 {
            let u = rng.f64();
            sum += core().use_.outcomes[core().roll(u)].reward;
            match apply_use(&mut p, s, i * 20, u) {
                UseReply::Result { outcome, balance } => {
                    assert_eq!(outcome as usize, core().roll(u));
                    assert_eq!(balance, sum);
                }
                UseReply::TooSoon => panic!("cooldown elapsed"),
            }
        }
    }

    #[test]
    fn odds_within_5_sigma_1m() {
        let c = core();
        let n = 1_000_000u64;
        let mut seen = vec![0u64; c.use_.outcomes.len()];
        let mut rng = SplitMix64(0xC0FFEE);
        for _ in 0..n {
            seen[c.roll(rng.f64())] += 1;
        }
        for (i, o) in c.use_.outcomes.iter().enumerate() {
            let pr = o.weight as f64 / c.total_weight() as f64;
            let e = n as f64 * pr;
            let z = (seen[i] as f64 - e).abs() / (e * (1.0 - pr)).sqrt().max(1.0);
            assert!(z < 5.0, "outcome {i}: seen {} expected {e} z {z}", seen[i]);
        }
    }

    #[test]
    fn layer_zero_noop_others_reject16() {
        assert_eq!(apply_layer(0), None);
        for l in (1..=7).chain([255]) {
            assert_eq!(apply_layer(l), Some((0x04, 16)));
        }
    }
}
