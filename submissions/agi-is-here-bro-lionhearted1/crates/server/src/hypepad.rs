//! HypePad: $SCAM trading (MARKET) and the online leaderboard (TOP). Every player, bots included, gets the same
//! small ticker on a stagger; chart history and the board are replies to a player's own request (opening the tab,
//! a timeframe or sort click), rate-limited and sent to the asker only. Every list is capped.

use super::*;
use std::collections::VecDeque;
use tide::scam::{self, Candle, Fill, Pool, Series, BUY, SELL, T_COOLDOWN, T_FUNDS, T_INVALID, T_OK, T_SIZE};

/// Largest frame we build (a reliable UDP message holds 1300 bytes of whole frames).
const FRAME_MAX: usize = tide::udp::REL_MAX;
/// At most one history snapshot or board per player per this many ticks, however often it resubscribes.
const RESEND_GAP: u32 = TICK_HZ;

#[derive(Default)]
struct BoardCache {
    at: Option<u32>,
    /// (score, id), best first
    order: Vec<(u64, u32)>,
}

pub(super) struct Hype {
    pool: Pool,
    series: Vec<Series>,
    fills: VecDeque<(u32, Fill)>,
    boards: [BoardCache; 2],
}

impl Hype {
    pub(super) fn new() -> Self {
        let m = &ceo().scam;
        Hype {
            pool: Pool { cash: m.pool_cash, tokens: m.pool_tokens * scam::TOKEN, fee_bps: m.fee_bps, max_move_bps: m.max_move_bps },
            series: m.timeframes.iter().map(|&s| Series::new(s, m.history)).collect(),
            fills: VecDeque::with_capacity(m.fills_kept),
            boards: Default::default(),
        }
    }
}

fn unix_secs() -> u32 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as u32).unwrap_or(0)
}

fn put_candle(e: &mut Vec<u8>, c: &Candle) {
    e.u32(c.t).u64(c.o).u64(c.h).u64(c.l).u64(c.c).u64(c.v);
}

impl World {
    // ------------------------------------------------------------ subscriptions

    /// MARKET tab opened or timeframe picked: the pool, that timeframe's history in pieces and the recent fills.
    pub(super) fn on_candles(&mut self, slot: usize, tf: u8) {
        let tick = self.tick;
        if tf as usize >= self.hype.series.len() || tick < self.co(slot).candles_ready {
            return self.reject(slot, C_CANDLES, if tf as usize >= self.hype.series.len() { R_BAD_INPUT } else { R_RATE });
        }
        self.co(slot).candles_ready = tick + RESEND_GAP;
        self.send_history(slot, tf);
    }

    /// TOP tab opened, sort changed or REFRESH: one board for the asker.
    pub(super) fn on_board_req(&mut self, slot: usize, by: u8) {
        let tick = self.tick;
        let gap = ceo().board.request_gap_ticks;
        if by > BY_CASH || tick < self.co(slot).board_ready {
            return self.reject(slot, C_BOARD, if by > BY_CASH { R_BAD_INPUT } else { R_RATE });
        }
        self.co(slot).board_ready = tick + gap;
        if self.hype.boards[by as usize].at.map_or(true, |at| tick.wrapping_sub(at) >= RESEND_GAP) {
            self.rank_board(by);
        }
        self.send_board(slot, by);
    }

    /// The same small ticker to every player, a slice of them each tick, so each gets one every ticker_ticks.
    pub(super) fn tick_ticker(&mut self) {
        let every = ceo().scam.ticker_ticks as usize;
        let phase = self.tick as usize % every;
        if phase >= self.players.len() {
            return;
        }
        let p = self.hype.pool;
        let day = self.hype.series.last().map_or(p.price(), |s| s.forming(unix_secs(), p.price()).o);
        for slot in (phase..self.players.len()).step_by(every) {
            if self.alive[slot] && self.players[slot].is_some() {
                self.send(slot, S_TICKER, |e| {
                    e.u64(day).u64(p.cash).u64(p.tokens);
                });
            }
        }
    }

    // ------------------------------------------------------------ market

    pub(super) fn on_trade(&mut self, slot: usize, req: u32, side: u8, amount: u64, min_out: u64) {
        let m = &ceo().scam;
        let tick = self.tick;
        let pool = self.hype.pool;
        let co = self.co(slot);
        let status = if tick < co.trade_ready {
            Err(T_COOLDOWN)
        } else {
            co.trade_ready = tick + m.cooldown_ticks;
            let cash_side = if side == BUY { Some(amount) } else { pool.quote(side, amount) };
            match side {
                BUY | SELL if cash_side.map_or(true, |c| c < m.min_trade || c > m.max_trade) => Err(T_SIZE),
                BUY if co.cash < amount => Err(T_FUNDS),
                SELL if co.tokens < amount => Err(T_FUNDS),
                BUY | SELL => Ok(()),
                _ => Err(T_INVALID),
            }
        };
        let result = status.and_then(|()| self.hype.pool.trade(side, amount, min_out));
        let co = self.co(slot);
        let (status, fill) = match result {
            Ok(f) => {
                if side == BUY {
                    co.cash -= f.amount_in;
                    co.tokens += f.amount_out;
                } else {
                    co.tokens -= f.amount_in;
                    co.cash += f.amount_out;
                }
                (T_OK, Some(f))
            }
            Err(r) => (r, None),
        };
        let (cash, tokens) = (co.cash, co.tokens);
        let (inn, out) = fill.map_or((0, 0), |f| (f.amount_in, f.amount_out));
        self.send(slot, S_TRADE, |e| {
            e.u32(req).u8(status).u8(side).u64(inn).u64(out).u64(cash).u64(tokens);
        });
        if let Some(f) = fill {
            self.record_fill(f);
            self.send_company(slot);
        }
    }

    fn record_fill(&mut self, f: Fill) {
        let t = unix_secs();
        let h = &mut self.hype;
        for s in &mut h.series {
            s.add(t, f.price_before, f.price_after, f.cash);
        }
        if h.fills.len() >= ceo().scam.fills_kept {
            h.fills.pop_front();
        }
        h.fills.push_back((t, f));
    }

    fn send_pool(&mut self, slot: usize, now: u32) {
        let h = &self.hype;
        let p = h.pool;
        let price = p.price();
        let day = h.series.last().map_or(price, |s| s.forming(now, price).o);
        let mine = self.players[slot].as_ref().map_or(0, |p| p.co.tokens);
        let supply = ceo().scam.supply.saturating_mul(scam::TOKEN);
        self.send(slot, S_MARKET, |e| {
            e.u64(price).u64(day).u64(p.cash).u64(p.tokens).u64(supply).u64(mine).u16(p.fee_bps as u16).u16(p.max_move_bps as u16);
        });
    }

    /// The recent fills (at most fills_kept), newest last.
    fn send_fills(&mut self, slot: usize) {
        if self.hype.fills.is_empty() {
            return;
        }
        let list: Vec<(u32, Fill)> = self.hype.fills.iter().copied().collect();
        self.send(slot, S_FILLS, |e| {
            e.u16(list.len() as u16);
            for (t, f) in &list {
                let tokens = if f.side == BUY { f.amount_out } else { f.amount_in };
                e.u32(*t).u8(f.side).u64(f.price_after).u64(f.cash).u64(tokens);
            }
        });
    }

    /// The asker's whole picture: pool, the timeframe's history in pieces, the recent fills.
    fn send_history(&mut self, slot: usize, tf: u8) {
        let now = unix_secs();
        let s = &self.hype.series[tf as usize];
        let price = self.hype.pool.price();
        let forming = s.forming(now, price);
        let mut all: Vec<Candle> = s.candles.iter().copied().collect();
        if all.last().map_or(true, |c| c.t < forming.t) {
            all.push(forming);
        }
        self.send_pool(slot, now);
        let pieces = all.len().div_ceil(CANDLES_PIECE);
        for (k, chunk) in all.chunks(CANDLES_PIECE).enumerate() {
            let flags = if k == 0 { CANDLES_FIRST } else { 0 } | if k + 1 == pieces { CANDLES_LAST } else { 0 };
            self.send(slot, S_CANDLES, |e| {
                e.u8(tf).u8(flags).u16(chunk.len() as u16);
                for c in chunk {
                    put_candle(e, c);
                }
            });
        }
        self.send_fills(slot);
    }

    // ------------------------------------------------------------ leaderboard

    fn score(co: &Company, by: u8) -> u64 {
        if by == BY_CASH { co.earned } else { co.rp as u64 }
    }

    /// Everyone online, best first (ties: who joined first).
    fn rank_board(&mut self, by: u8) {
        let mut order = std::mem::take(&mut self.hype.boards[by as usize].order);
        order.clear();
        for (slot, p) in self.players.iter().enumerate() {
            if let Some(p) = p {
                order.push((Self::score(&p.co, by), self.ids[slot]));
            }
        }
        order.sort_unstable_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
        self.hype.boards[by as usize] = BoardCache { at: Some(self.tick), order };
    }

    fn put_row(&self, e: &mut Vec<u8>, slot: usize) {
        let co = &self.players[slot].as_ref().unwrap().co;
        e.u32(self.ids[slot]).str(&self.names[slot]).u8(ceo().rank_of(co.rp)).u32(co.rp).u64(co.earned);
    }

    fn send_board(&mut self, slot: usize, by: u8) {
        let order = &self.hype.boards[by as usize].order;
        let me = self.ids[slot];
        let co = &self.players[slot].as_ref().unwrap().co;
        let mine = Self::score(co, by);
        let pos = order.partition_point(|&(k, id)| k > mine || (k == mine && id < me)) + 1;
        let mut me_row = Vec::new();
        self.put_row(&mut me_row, slot);
        let mut rows = Vec::new();
        let mut n = 0u16;
        for &(_, id) in order {
            if n as usize >= ceo().board.top {
                break;
            }
            let Some(&s) = self.id_slot.get(&id) else { continue };
            let at = rows.len();
            self.put_row(&mut rows, s);
            if 3 + 5 + rows.len() + 2 + me_row.len() > FRAME_MAX {
                rows.truncate(at);
                break;
            }
            n += 1;
        }
        let online = self.online.min(u16::MAX as usize) as u16;
        self.send(slot, S_BOARD, |e| {
            e.u8(by).u16(online).u16(n);
            e.extend_from_slice(&rows);
            e.u16(pos.min(u16::MAX as usize) as u16);
            e.extend_from_slice(&me_row);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net::{ConnShared, Outbox};
    use std::sync::atomic::AtomicBool;
    use std::sync::Mutex;
    use tide::scam::{T_COOLDOWN, T_SLIPPAGE};

    fn world(names: &[&str]) -> World {
        let mut w = World::new(1, TerrainMap::open());
        for (i, n) in names.iter().enumerate() {
            let peer = Peer::Tcp(Arc::new(ConnShared { out: Mutex::new(Outbox::default()), kill: AtomicBool::new(false) }));
            w.add_player(i as u32 + 1, peer, n);
        }
        for v in &mut w.views {
            v.events.clear();
        }
        w
    }

    fn take(w: &mut World, slot: usize) -> Vec<(u8, Vec<u8>)> {
        let ev = std::mem::take(&mut w.views[slot].events);
        let mut out = Vec::new();
        for_each_frame(&ev, |op, p| {
            assert!(p.len() + 3 <= FRAME_MAX, "op {op:#x} is {} bytes", p.len() + 3);
            out.push((op, p.to_vec()));
            true
        })
        .unwrap();
        out
    }

    fn trade_reply(frames: &[(u8, Vec<u8>)]) -> (u8, u64, u64, u64) {
        let (_, p) = frames.iter().find(|f| f.0 == S_TRADE).unwrap();
        let mut r = Rd::new(p);
        let (_req, status, _side, _in, out) = (r.u32().unwrap(), r.u8().unwrap(), r.u8().unwrap(), r.u64().unwrap(), r.u64().unwrap());
        (status, out, r.u64().unwrap(), r.u64().unwrap())
    }

    #[test]
    fn trades_settle_on_the_server() {
        let mut w = world(&["Alice"]);
        w.co(0).add_cash(5000);
        w.on_trade(0, 1, BUY, 2000, 0);
        let (status, got, cash, tokens) = trade_reply(&take(&mut w, 0));
        assert_eq!((status, cash, tokens), (T_OK, 3000, got));
        // 2,000 cash buys a little under 2,000 tokens at the 1:1 starting price: slippage and the fee depend on the
        // pool depth in data/ceo.json, so read it from there instead of assuming a 1,000,000 pool
        let m = &ceo().scam;
        let ideal = 2000 * m.pool_tokens / m.pool_cash;
        assert!(got > ideal * 98 / 100 * scam::TOKEN && got < ideal * scam::TOKEN, "got {got} for a pool of {}", m.pool_cash);
        w.on_trade(0, 2, SELL, got, 0);
        assert_eq!(trade_reply(&take(&mut w, 0)).0, T_COOLDOWN);
        w.tick += ceo().scam.cooldown_ticks;
        w.on_trade(0, 3, SELL, got + 1, 0);
        assert_eq!(trade_reply(&take(&mut w, 0)).0, T_FUNDS);
        w.tick += ceo().scam.cooldown_ticks;
        w.on_trade(0, 4, SELL, got, 2000);
        assert_eq!(trade_reply(&take(&mut w, 0)).0, T_SLIPPAGE);
        w.tick += ceo().scam.cooldown_ticks;
        w.on_trade(0, 5, SELL, got, 1);
        let (status, back, cash, tokens) = trade_reply(&take(&mut w, 0));
        assert_eq!((status, tokens), (T_OK, 0));
        assert!(back < 2000 && cash == 3000 + back);
        assert_eq!(w.co(0).earned, 5000);
        assert_eq!(w.hype.fills.len(), 2);
    }

    #[test]
    fn market_history_is_a_reply_to_the_asker_only() {
        let mut w = world(&["Alice", "Bob"]);
        let now = unix_secs();
        let s = &mut w.hype.series[0];
        for k in 0..600u32 {
            let t = now - (600 - k) * 60;
            s.add(t, 1_000 + k as u64, 1_001 + k as u64, 3);
        }
        w.on_candles(0, 0);
        let f = take(&mut w, 0);
        let pieces: Vec<_> = f.iter().filter(|x| x.0 == S_CANDLES).collect();
        let n: usize = pieces.iter().map(|p| u16::from_le_bytes([p.1[2], p.1[3]]) as usize).sum();
        assert_eq!(n, ceo().scam.history + 1);
        assert_eq!(pieces[0].1[1], CANDLES_FIRST);
        assert_eq!(pieces.last().unwrap().1[1], CANDLES_LAST);
        assert!(f.iter().any(|x| x.0 == S_MARKET));
        assert!(take(&mut w, 1).is_empty(), "nothing for players who didn't ask");

        w.on_candles(0, 1);
        assert!(take(&mut w, 0).iter().all(|x| x.0 != S_CANDLES), "rate-limited");
        w.tick += RESEND_GAP;
        w.on_candles(0, 1);
        assert!(take(&mut w, 0).iter().any(|x| x.0 == S_CANDLES && x.1[0] == 1));
    }

    #[test]
    fn every_player_gets_the_same_ticker_once_a_period() {
        let mut w = world(&["Alice", "Bob", "Carol"]);
        let every = ceo().scam.ticker_ticks;
        let mut got = [0; 3];
        let mut payloads = Vec::new();
        for t in 0..every {
            w.tick = t;
            w.tick_ticker();
            for (slot, n) in got.iter_mut().enumerate() {
                for (op, p) in take(&mut w, slot) {
                    if op == S_TICKER {
                        *n += 1;
                        payloads.push(p);
                    }
                }
            }
        }
        assert_eq!(got, [1, 1, 1]);
        assert!(payloads.iter().all(|p| p.len() + 3 <= 40 && *p == payloads[0]));
    }

    #[test]
    fn board_ranks_online_players() {
        let mut w = world(&["Alice", "Bob", "Carol"]);
        w.co(0).rp = 50;
        w.co(1).rp = 900;
        w.co(2).add_cash(70);
        w.on_board_req(2, BY_LP);
        let f = take(&mut w, 2);
        let (_, p) = f.iter().find(|x| x.0 == S_BOARD).unwrap();
        let mut r = Rd::new(p);
        assert_eq!((r.u8(), r.u16(), r.u16()), (Some(BY_LP), Some(3), Some(3)));
        let names: Vec<String> = (0..3).map(|_| {
            r.u32();
            let n = r.str().unwrap().to_string();
            r.u8().and(r.u32()).and(r.u64()).unwrap();
            n
        }).collect();
        assert_eq!(names, ["Bob", "Alice", "Carol"]);
        assert_eq!(r.u16(), Some(3));
        assert!(take(&mut w, 0).is_empty() && take(&mut w, 1).is_empty(), "only the asker");

        w.on_board_req(2, BY_CASH);
        assert!(take(&mut w, 2).iter().all(|x| x.0 != S_BOARD), "rate-limited");
        w.tick = ceo().board.request_gap_ticks;
        w.on_board_req(2, BY_CASH);
        let f = take(&mut w, 2);
        let (_, p) = f.iter().find(|x| x.0 == S_BOARD).unwrap();
        assert_eq!(p[0], BY_CASH);
    }

    #[test]
    fn a_tired_player_cannot_start_a_game() {
        let mut w = world(&["Alice"]);
        let o = &ceo().opportunities;
        let per_row = WORLD as u32 / o.region;
        let opp = (0..per_row * per_row)
            .find_map(|region| tide::ceo::opportunity(o, w.opp_seed, 0, region, 0, (w.big.x as f32, w.big.y as f32), WORLD as u32, |x, y| tide::city::city().solid_at(x, y)))
            .unwrap();
        (w.xs[0], w.ys[0]) = (opp.x, opp.y);
        let cost = if opp.kind == tide::ceo::OPP_PITCH { ceo().energy.pitch_cost } else { ceo().energy.poach_cost };
        w.co(0).energy.value = cost - 1;
        w.on_opp_claim(0, opp.id);
        let f = take(&mut w, 0);
        assert_eq!(f.iter().map(|x| x.0).collect::<Vec<_>>(), [S_ENERGY, S_GAME_REJECT]);
        assert_eq!(f[1].1, [G_TIRED]);
        w.co(0).energy.value = cost;
        w.on_opp_claim(0, opp.id);
        let f = take(&mut w, 0);
        assert!(f.iter().any(|x| x.0 == S_GAME_START));
        let (_, e) = f.iter().find(|x| x.0 == S_ENERGY).unwrap();
        assert_eq!(&e[..4], [0, 0, ceo().energy.max as u8, 0]);
    }
}
