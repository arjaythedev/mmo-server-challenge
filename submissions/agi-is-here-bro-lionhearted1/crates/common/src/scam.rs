//! $SCAM: one token traded against game cash in a constant-product pool (`cash · tokens = k`), and the
//! candles built from its fills. Integer maths only: cash is in $1K units (like `Company::cash`), tokens in
//! base units (`TOKEN` per whole token). Every rounding goes the pool's way, so k never falls.

pub const TOKEN: u64 = 1_000_000;
/// Prices are $1K per whole token, times PRICE_SCALE.
pub const PRICE_SCALE: u128 = 1_000_000_000;
pub const BPS: u128 = 10_000;

pub const BUY: u8 = 0;
pub const SELL: u8 = 1;

// Trade outcomes (S_TRADE status)
pub const T_OK: u8 = 0;
pub const T_COOLDOWN: u8 = 1;
pub const T_SIZE: u8 = 2;
pub const T_FUNDS: u8 = 3;
pub const T_SLIPPAGE: u8 = 4;
pub const T_MOVE: u8 = 5;
pub const T_INVALID: u8 = 6;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Pool {
    pub cash: u64,
    pub tokens: u64,
    pub fee_bps: u32,
    pub max_move_bps: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Fill {
    pub side: u8,
    /// cash in for a buy, tokens in for a sell
    pub amount_in: u64,
    /// tokens out for a buy, cash out for a sell
    pub amount_out: u64,
    pub price_before: u64,
    pub price_after: u64,
    /// the cash side of the trade ($1K units), for candle volume
    pub cash: u64,
}

impl Pool {
    pub fn price(&self) -> u64 {
        price_of(self.cash, self.tokens)
    }

    /// What `amount_in` would get, or None if it can't trade (zero out, overflow).
    pub fn quote(&self, side: u8, amount_in: u64) -> Option<u64> {
        let (rin, rout) = match side {
            BUY => (self.cash, self.tokens),
            SELL => (self.tokens, self.cash),
            _ => return None,
        };
        let with_fee = (amount_in as u128).checked_mul(BPS - self.fee_bps as u128)?;
        let num = with_fee.checked_mul(rout as u128)?;
        let den = (rin as u128).checked_mul(BPS)?.checked_add(with_fee)?;
        let out = u64::try_from(num / den).ok()?;
        (out > 0 && out < rout).then_some(out)
    }

    /// Applies a trade if it passes every check; the pool is unchanged on Err.
    pub fn trade(&mut self, side: u8, amount_in: u64, min_out: u64) -> Result<Fill, u8> {
        let out = self.quote(side, amount_in).ok_or(T_SIZE)?;
        if out < min_out {
            return Err(T_SLIPPAGE);
        }
        let next = match side {
            BUY => Pool { cash: self.cash.checked_add(amount_in).ok_or(T_INVALID)?, tokens: self.tokens - out, ..*self },
            _ => Pool { cash: self.cash - out, tokens: self.tokens.checked_add(amount_in).ok_or(T_INVALID)?, ..*self },
        };
        if !self.move_ok(&next).ok_or(T_INVALID)? {
            return Err(T_MOVE);
        }
        let fill = Fill { side, amount_in, amount_out: out, price_before: self.price(), price_after: next.price(), cash: if side == BUY { amount_in } else { out } };
        *self = next;
        Ok(fill)
    }

    /// Does the price stay within max_move_bps of where it was? p'/p = (x'·y) / (x·y').
    fn move_ok(&self, next: &Pool) -> Option<bool> {
        let (a, b) = ((next.cash as u128).checked_mul(self.tokens as u128)?, (self.cash as u128).checked_mul(next.tokens as u128)?);
        let m = self.max_move_bps as u128;
        Some(if a >= b { a.checked_mul(BPS)? <= b.checked_mul(BPS + m)? } else { a.checked_mul(BPS)? >= b.checked_mul(BPS - m.min(BPS))? })
    }
}

/// $1K per whole token × PRICE_SCALE, saturating.
pub fn price_of(cash: u64, tokens: u64) -> u64 {
    if tokens == 0 {
        return u64::MAX;
    }
    let p = cash as u128 * TOKEN as u128 * PRICE_SCALE / tokens as u128;
    p.min(u64::MAX as u128) as u64
}

// ---------------------------------------------------------------- candles

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Candle {
    /// bucket start, unix seconds
    pub t: u32,
    pub o: u64,
    pub h: u64,
    pub l: u64,
    pub c: u64,
    /// cash traded ($1K units)
    pub v: u64,
}

pub const CANDLE_BYTES: usize = 4 + 8 * 5;

/// One timeframe's capped candle history.
#[derive(Debug, Clone)]
pub struct Series {
    pub secs: u32,
    pub cap: usize,
    pub candles: std::collections::VecDeque<Candle>,
}

impl Series {
    pub fn new(secs: u32, cap: usize) -> Self {
        Series { secs, cap, candles: std::collections::VecDeque::with_capacity(cap.min(4096)) }
    }

    pub fn bucket(&self, t: u32) -> u32 {
        t - t % self.secs
    }

    /// A fill at time `t` moved the price from `before` to `after`.
    pub fn add(&mut self, t: u32, before: u64, after: u64, volume: u64) {
        let b = self.bucket(t);
        match self.candles.back_mut() {
            Some(c) if c.t == b => {
                c.h = c.h.max(after);
                c.l = c.l.min(after);
                c.c = after;
                c.v = c.v.saturating_add(volume);
            }
            Some(c) if c.t > b => {
                // the clock stepped back: fold into the newest candle rather than break the order
                c.h = c.h.max(after);
                c.l = c.l.min(after);
                c.c = after;
                c.v = c.v.saturating_add(volume);
            }
            _ => {
                if self.candles.len() >= self.cap {
                    self.candles.pop_front();
                }
                self.candles.push_back(Candle { t: b, o: before, h: before.max(after), l: before.min(after), c: after, v: volume });
            }
        }
    }

    /// The candle forming at time `t`: the stored one, or a flat one at `price` if nothing traded yet.
    pub fn forming(&self, t: u32, price: u64) -> Candle {
        let b = self.bucket(t);
        match self.candles.back() {
            Some(c) if c.t >= b => *c,
            _ => Candle { t: b, o: price, h: price, l: price, c: price, v: 0 },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_the_shared_cases() {
        let cases: serde_json::Value = serde_json::from_str(include_str!("../../../web/test/scam_cases.json")).unwrap();
        for c in cases["quotes"].as_array().unwrap() {
            let p = &c["pool"];
            let pool = Pool { cash: p[0].as_u64().unwrap(), tokens: p[1].as_u64().unwrap(), fee_bps: p[2].as_u64().unwrap() as u32, max_move_bps: p[3].as_u64().unwrap() as u32 };
            let (side, amount) = (c["side"].as_u64().unwrap() as u8, c["in"].as_u64().unwrap());
            assert_eq!(pool.quote(side, amount).unwrap_or(0), c["out"].as_u64().unwrap(), "{c}");
            if let Some(ok) = c["moveOk"].as_bool() {
                assert_eq!({ let mut q = pool; q.trade(side, amount, 0).is_ok() }, ok, "{c}");
            }
        }
    }

    fn pool() -> Pool {
        Pool { cash: 1_000_000, tokens: 1_000_000 * TOKEN, fee_bps: 30, max_move_bps: 500 }
    }

    fn k(p: &Pool) -> u128 {
        p.cash as u128 * p.tokens as u128
    }

    #[test]
    fn k_never_falls_and_fee_stays_in_the_pool() {
        let mut p = pool();
        let mut last = k(&p);
        let mut rng = crate::rng::SplitMix64(7);
        for _ in 0..5000 {
            let side = (rng.next_u64() & 1) as u8;
            let amt = if side == BUY { 1 + rng.next_u64() % 20_000 } else { 1 + rng.next_u64() % (20_000 * TOKEN) };
            if p.trade(side, amt, 0).is_ok() {
                assert!(k(&p) >= last);
                last = k(&p);
            }
            assert!(p.cash > 0 && p.tokens > 0);
        }
    }

    #[test]
    fn exact_k_without_fee() {
        let mut p = Pool { fee_bps: 0, ..pool() };
        let k0 = k(&p);
        let f = p.trade(BUY, 10_000, 0).unwrap();
        // out = floor(in·y / (x + in)): k grows by less than one token unit times the cash reserve
        assert_eq!(f.amount_out, 10_000 * 1_000_000 * TOKEN / 1_010_000);
        assert!(k(&p) >= k0 && k(&p) - k0 < p.cash as u128);
    }

    #[test]
    fn fee_is_charged() {
        let (mut a, mut b) = (pool(), Pool { fee_bps: 0, ..pool() });
        let with = a.trade(BUY, 10_000, 0).unwrap().amount_out;
        let without = b.trade(BUY, 10_000, 0).unwrap().amount_out;
        assert!(with < without);
        assert_eq!(with as u128, 10_000u128 * 9970 * (1_000_000 * TOKEN) as u128 / (1_000_000u128 * 10_000 + 10_000 * 9970));
    }

    #[test]
    fn round_trip_never_profits() {
        let mut p = pool();
        for cash in [1u64, 7, 999, 12_345, 24_000] {
            let before = p;
            let Ok(b) = p.trade(BUY, cash, 0) else { continue };
            let s = p.trade(SELL, b.amount_out, 0).map(|f| f.amount_out).unwrap_or(0);
            assert!(s <= cash, "bought for {cash}, sold for {s}");
            assert!(k(&p) >= k(&before));
        }
    }

    #[test]
    fn caps_and_slippage_reject_without_change() {
        let mut p = pool();
        let start = p;
        // 5% price move ~ 2.47% of the cash reserve
        assert_eq!(p.trade(BUY, 30_000, 0), Err(T_MOVE));
        assert_eq!(p.trade(SELL, 30_000 * TOKEN, 0), Err(T_MOVE));
        let q = p.quote(BUY, 1000).unwrap();
        assert_eq!(p.trade(BUY, 1000, q + 1), Err(T_SLIPPAGE));
        assert_eq!(p.trade(7, 1000, 0), Err(T_SIZE));
        assert_eq!(p, start);
        assert!(p.trade(BUY, 24_000, 0).is_ok());
    }

    #[test]
    fn reserves_never_go_negative() {
        let mut p = Pool { cash: 10, tokens: 10, fee_bps: 0, max_move_bps: u32::MAX };
        assert_eq!(p.quote(BUY, u64::MAX), Some(9));
        assert_eq!(p.quote(SELL, 1), None); // rounds to zero out
        p.trade(BUY, 100, 0).unwrap();
        assert!(p.tokens >= 1 && p.cash > 0);
        assert_eq!(p.trade(BUY, 1_000_000, 0), Err(T_SIZE));
        let mut big = Pool { cash: u64::MAX - 5, tokens: u64::MAX / 2, fee_bps: 30, max_move_bps: u32::MAX };
        assert_eq!(big.trade(BUY, 100, 0), Err(T_INVALID));
    }

    #[test]
    fn price_fixed_point() {
        assert_eq!(pool().price(), PRICE_SCALE as u64); // $1K per token
        assert_eq!(price_of(1, 2 * TOKEN), PRICE_SCALE as u64 / 2);
        assert_eq!(price_of(1, 0), u64::MAX);
    }

    #[test]
    fn candles_bucket_and_cap() {
        let mut s = Series::new(60, 3);
        s.add(125, 100, 110, 5);
        s.add(170, 110, 90, 2);
        s.add(179, 90, 95, 1);
        assert_eq!(s.candles.len(), 1);
        assert_eq!(s.candles[0], Candle { t: 120, o: 100, h: 110, l: 90, c: 95, v: 8 });
        s.add(180, 95, 99, 1);
        s.add(300, 99, 98, 1);
        s.add(400, 98, 97, 1);
        assert_eq!(s.candles.len(), 3);
        assert_eq!(s.candles.iter().map(|c| c.t).collect::<Vec<_>>(), [180, 300, 360]);
        assert_eq!(s.candles[0].o, 95);
        // the clock stepping back folds into the newest candle
        s.add(200, 97, 120, 1);
        assert_eq!(s.candles.back().unwrap(), &Candle { t: 360, o: 98, h: 120, l: 97, c: 120, v: 2 });
        assert_eq!(s.forming(430, 1).t, 420);
        assert_eq!(s.forming(430, 1).o, 1);
        assert_eq!(s.forming(365, 1).c, 120);
        let day = Series::new(86_400, 10);
        assert_eq!(day.bucket(1_765_900_000), 1_765_843_200);
    }
}
