//! Fishing and town actions: cast/hook/fight/cooler/shop/box/chat
//! handlers (Step 02 split of the former `game.rs`).

use super::types::*;
use super::{dev_cheats, stock_cell};
use tide::data::{game, NUM_STATS, STAT_BITE, STAT_LUCK, STAT_MARKET, STAT_REEL, STAT_ROD, STAT_LINE};
use tide::proto::*;
use tide::rules;
use tide::sim::{replay, Outcome};
use tide::terrain;


impl super::World {
    pub(crate) fn on_cast(&mut self, slot: usize, x: f32, y: f32) {
        let g = game();
        let tick = self.tick;
        let (px, py) = (self.xs[slot], self.ys[slot]);
        let level = self.fishing_level(slot);
        let p = self.players[slot].as_ref().unwrap();
        // Archipelago: radial zones from the nearest Reef Atoll, gated by
        // owned boat level; everywhere in bounds is open water.
        let zone = if self.archipelago {
            tide::archipelago::zone_at(x as f64, y as f64)
        } else {
            terrain::zone_at(x as f64, y as f64)
        };
        let not_water = if self.archipelago {
            !tide::archipelago::is_open_water(x as f64, y as f64)
        } else {
            !terrain::in_bounds(x as f64, y as f64) || !terrain::is_open_water(x as f64, y as f64)
        };
        let err = if p.cast.is_some() || p.dir != (0.0, 0.0) {
            Some(R_BAD_STATE)
        } else if p.cooler.len() >= g.boats[p.boat_level as usize].cooler as usize {
            Some(R_COOLER_FULL)
        } else if ((x - px).powi(2) + (y - py).powi(2)).sqrt() > g.world.cast_range as f32 {
            Some(R_OUT_OF_RANGE)
        } else if not_water {
            Some(R_NOT_WATER)
        } else if zone > level {
            Some(R_ZONE_LOCKED)
        } else {
            None
        };
        if let Some(r) = err {
            return self.reject(slot, C_CAST, r);
        }
        let frenzy = self.in_frenzy(zone, x, y);
        let luck = p.eff[STAT_LUCK];
        let bite_eff = p.eff[STAT_BITE];

        // species: Efraimidis-Spirakis weighted pick
        let mut best = (f64::INFINITY, 0u16);
        for s in g.species_in_zone(zone) {
            let w = rules::species_weight(s, luck, frenzy);
            let k = -(1.0 - self.rng.f64()).ln() / w;
            if k < best.0 {
                best = (k, s.id);
            }
        }
        let sp = &g.species[best.1 as usize];
        let (u, a, b) = (self.rng.f64(), self.rng.f64(), self.rng.f64());
        let (wh, band) = rules::roll_weight(sp, luck, u, a, b);
        let difficulty = rules::fight_difficulty(sp, wh as f64 / 100.0);
        let cell = stock_cell(x, y);
        let structure = !self.archipelago && rules::on_structure(x as f64, y as f64);
        let delay = rules::bite_delay_s(self.rng.f64(), bite_eff, self.stock[cell] as f64, frenzy, structure);
        let bite_tick = tick + (delay * TICK_HZ as f64).ceil() as u32;
        let n_nib = self.rng.below(3) as u8;
        let mut nib = [NONE; 2];
        for i in 0..n_nib as usize {
            let t = delay * (0.3 + 0.55 * self.rng.f64());
            nib[i] = tick + (t * TICK_HZ as f64).ceil().max(1.0) as u32;
        }
        if nib[1] < nib[0] {
            nib.swap(0, 1);
        }
        let window_ms = rules::hook_window_ms(sp);
        let cast = Cast {
            bx: x,
            by: y,
            zone,
            species: sp.id,
            wh,
            band,
            difficulty,
            frenzy,
            stock_cell: cell,
            window_ms,
            phase: ACT_WAITING,
            nibbles: nib,
            nib_count: n_nib,
            nib_sent: 0,
            bite_tick,
            hook_until: 0,
            deadline: 0,
            seed: 0,
            params: None,
            fight_start: 0,
        };
        self.next_event[slot] = if n_nib > 0 { nib[0].min(bite_tick) } else { bite_tick };
        self.players[slot].as_mut().unwrap().cast = Some(cast);
        self.cast_add(slot);
        self.bob[slot] = (
            (x - px).round().clamp(-127.0, 127.0) as i8,
            (y - py).round().clamp(-127.0, 127.0) as i8,
        );
        self.set_activity(slot, ACT_WAITING);
        self.fish_event(slot, |e| {
            e.u8(F_CAST_OK).f32(x).f32(y).u8(zone).u8(frenzy as u8);
        });
    }

    fn in_frenzy(&self, zone: u8, x: f32, y: f32) -> bool {
        let g = game();
        if zone == 0 {
            let r = g.world.big_frenzy_radius as f32;
            let (fx, fy) = (self.big.x as f32, self.big.y as f32);
            return (x - fx).powi(2) + (y - fy).powi(2) <= r * r;
        }
        if let Some((fx, fy, _)) = self.zone_frenzy[zone as usize - 1].active {
            let r = g.world.zone_frenzy_radius as f32;
            return (x - fx).powi(2) + (y - fy).powi(2) <= r * r;
        }
        false
    }

    pub(crate) fn on_hook(&mut self, slot: usize) {
        let tick = self.tick;
        let Some(c) = self.players[slot].as_ref().unwrap().cast.clone() else {
            return self.reject(slot, C_HOOK, R_BAD_STATE);
        };
        match c.phase {
            ACT_WAITING => {
                self.clear_cast(slot);
                self.fish_event(slot, |e| {
                    e.u8(F_SPOOKED);
                });
            }
            ACT_BITING if tick <= c.hook_until => {
                let g = game();
                let sp = &g.species[c.species as usize];
                let p = self.players[slot].as_mut().unwrap();
                let params = rules::fight_params(sp, c.difficulty, p.eff[STAT_ROD], p.eff[STAT_REEL], p.eff[STAT_LINE]);
                let seed = (self.rng.next_u64() >> 32) as u32;
                let cast = p.cast.as_mut().unwrap();
                cast.phase = ACT_FIGHTING;
                cast.seed = seed;
                cast.params = Some(params);
                cast.fight_start = tick;
                self.next_event[slot] = tick + rules::FIGHT_TIMEOUT_S * TICK_HZ;
                self.set_activity(slot, ACT_FIGHTING);
                self.fish_event(slot, |e| {
                    e.u8(F_FIGHT)
                        .u32(seed)
                        .u8(params.style)
                        .f64(params.h)
                        .f64(params.fill)
                        .f64(params.drain)
                        .f64(params.sc)
                        .f64(params.rs)
                        .u16(params.max_ticks);
                });
            }
            ACT_BITING => {
                self.clear_cast(slot);
                self.fish_event(slot, |e| {
                    e.u8(F_MISSED);
                });
            }
            _ => self.reject(slot, C_HOOK, R_BAD_STATE),
        }
    }

    pub(crate) fn on_fight_end(&mut self, slot: usize, toggles: &[u16]) {
        let g = game();
        let tick = self.tick;
        let Some(c) = self.players[slot].as_ref().unwrap().cast.clone() else {
            return self.reject(slot, C_FIGHT_END, R_BAD_STATE);
        };
        if c.phase != ACT_FIGHTING {
            return self.reject(slot, C_FIGHT_END, R_BAD_STATE);
        }
        let params = c.params.unwrap();
        if toggles.windows(2).any(|w| w[1] <= w[0]) || toggles.last().is_some_and(|&t| t >= params.max_ticks) {
            return self.reject(slot, C_FIGHT_END, R_BAD_INPUT);
        }
        let (outcome, ticks) = replay(c.seed, params, toggles);
        let elapsed = (tick - c.fight_start) as f64 / TICK_HZ as f64;
        if let Err(reason) = rules::fight_time_ok(ticks, elapsed) {
            return self.escape(slot, reason);
        }
        if outcome == Outcome::Escaped {
            return self.escape(slot, ESC_LOST);
        }
        self.clear_cast(slot);
        let _ = g;
        let flagged = rules::looks_inhuman(toggles.len(), ticks);
        self.record_catch(slot, &c, flagged);
    }

    fn record_catch(&mut self, slot: usize, c: &Cast, flagged: bool) {
        let g = game();
        let sp = &g.species[c.species as usize];
        let p = self.players[slot].as_mut().unwrap();
        let value = rules::fish_value_cents(sp, c.wh, p.eff[STAT_MARKET]);
        let bounty = rules::bounty_cents(sp, c.wh);
        let bit = 1u32 << sp.id;
        let first = p.dex_mask & bit == 0;
        p.dex_mask |= bit;
        let pb = c.wh > p.best_wh[sp.id as usize];
        if pb {
            p.best_wh[sp.id as usize] = c.wh;
        }
        if sp.price.is_some() {
            p.cooler.push((sp.id, c.wh, value));
        } else {
            p.cents += bounty;
        }
        let mut dex_reward = 0u64;
        if first && g.species_in_zone(sp.zone).all(|s| p.dex_mask & (1 << s.id) != 0) {
            dex_reward = g.zones[sp.zone as usize].dex_reward * 100;
            p.cents += dex_reward;
        }
        let st = &mut self.stock[c.stock_cell];
        *st = (*st - rules::STOCK_PER_CATCH as f32).max(rules::STOCK_MIN as f32);

        let mut flags = 0u8;
        if first {
            flags |= CF_FIRST;
        }
        if c.frenzy {
            flags |= CF_FRENZY;
        }
        if sp.price.is_none() {
            flags |= CF_RELEASE;
        }
        if flagged {
            flags |= CF_FLAGGED;
        }
        if pb {
            flags |= CF_PERSONAL_BEST;
        }
        let (species, wh, band) = (sp.id, c.wh, c.band);
        self.fish_event(slot, |e| {
            e.u8(F_CAUGHT).u16(species).u32(wh).u8(band).u64(value).u64(bounty).u64(dex_reward).u8(flags);
        });
        self.send_wallet(slot, W_UPDATE, |_| {});
        if !flagged {
            if band != rules::BAND_NORMAL || sp.rarity >= 2 {
                self.feed(FEED_CATCH, slot, species, wh, band, 0);
            }
            if wh > self.server_best[species as usize] {
                let had = self.server_best[species as usize] > 0;
                self.server_best[species as usize] = wh;
                if had && band != rules::BAND_NORMAL {
                    self.feed(FEED_SERVER_BEST, slot, species, wh, band, 0);
                }
            }
            if dex_reward > 0 {
                self.feed(FEED_DEX, slot, 0, 0, 0, sp.zone);
            }
        }
    }

    /// Town actions need you on foot next to a fish house (not shouting from your boat).
    /// Archipelago: within 140u of any Reef Atoll centre.
    fn at_town(&self, slot: usize) -> bool {
        if self.archipelago {
            return tide::archipelago::at_town(self.xs[slot] as f64, self.ys[slot] as f64);
        }
        state_vessel(self.states[slot]) == terrain::VESSEL_FOOT
            && terrain::near_building(self.xs[slot] as f64, self.ys[slot] as f64, game().world.interact_radius).is_some()
    }

    pub(crate) fn sell_all(&mut self, slot: usize) -> Option<(u16, u64)> {
        let p = self.players[slot].as_mut().unwrap();
        if p.cooler.is_empty() {
            return None;
        }
        let total: u64 = p.cooler.iter().map(|f| f.2).sum();
        let n = p.cooler.len() as u16;
        p.cooler.clear();
        p.cents += total;
        Some((n, total))
    }

    pub(crate) fn on_sell(&mut self, slot: usize) {
        if !self.at_town(slot) {
            return self.reject(slot, C_SELL, R_NOT_AT_TOWN);
        }
        match self.sell_all(slot) {
            None => self.reject(slot, C_SELL, R_EMPTY),
            Some((n, total)) => self.send_wallet(slot, W_SOLD, |e| {
                e.u16(n).u64(total);
            }),
        }
    }

    pub(crate) fn on_buy_boat(&mut self, slot: usize, level: u8) {
        let g = game();
        let at_town = self.at_town(slot);
        let p = self.players[slot].as_ref().unwrap();
        let err = if level as usize >= g.boats.len() || level == 0 {
            Some(R_BAD_INPUT)
        } else if !at_town {
            Some(R_NOT_AT_TOWN)
        } else if level <= p.boat_level {
            Some(R_ALREADY_OWNED)
        } else if level != p.boat_level + 1 {
            Some(R_NEED_BOAT)
        } else if p.cents < g.boats[level as usize].price * 100 {
            Some(R_NO_MONEY)
        } else {
            None
        };
        if let Some(r) = err {
            return self.reject(slot, C_BUY_BOAT, r);
        }
        let p = self.players[slot].as_mut().unwrap();
        p.cents -= g.boats[level as usize].price * 100;
        p.boat_level = level;
        self.boat_lv[slot] = level;
        self.update_vessel(slot);
        self.send_wallet(slot, W_BOAT, |e| {
            e.u8(level);
        });
        self.feed(FEED_BOAT, slot, 0, 0, 0, level);
    }

    pub(crate) fn on_open_box(&mut self, slot: usize, tier: u8) {
        let g = game();
        if tier as usize >= g.boxes.len() {
            return self.reject(slot, C_OPEN_BOX, R_BAD_INPUT);
        }
        let b = &g.boxes[tier as usize];
        let at_town = self.at_town(slot);
        let p = self.players[slot].as_ref().unwrap();
        let t = tier as usize;
        let price = rules::box_price_cents(b, p.boxes_bought[t]);
        let err = if !at_town {
            Some(R_NOT_AT_TOWN)
        } else if p.pending_box.is_some() {
            Some(R_PENDING_BOX)
        } else if p.boat_level < b.boat_level {
            Some(R_NEED_BOAT)
        } else if b.max_bought.is_some_and(|m| p.boxes_bought[t] >= m) {
            Some(R_SOLD_OUT)
        } else if p.cents < price {
            Some(R_NO_MONEY)
        } else {
            None
        };
        if let Some(r) = err {
            return self.reject(slot, C_OPEN_BOX, r);
        }
        let odds = rules::box_odds(b, p.since_epic[t], p.since_leg[t]);
        let first_box = p.boxes_bought[t] == 0;
        let (se, sl) = (p.since_epic[t], p.since_leg[t]);
        let mut tiers = [0u8; 3];
        for k in 0..3 {
            tiers[k] = rules::tier_from_u(&odds, self.rng.f64());
        }
        let best = *tiers.iter().max().unwrap();
        // pity timers
        if best < 2 && se + 1 >= b.epic_pity {
            tiers[0] = 2;
        }
        if let Some(lp) = b.legendary_pity {
            if best < 3 && sl + 1 >= lp {
                tiers[0] = 3;
            }
        }
        // the first box of each tier always has at least a Rare
        if first_box && best < 1 && tiers[0] == 0 {
            tiers[0] = 1;
        }
        let k = self.rng.below(3) as usize;
        tiers.swap(0, k);
        let best = *tiers.iter().max().unwrap();
        // three different stats on offer
        let mut stats: [u8; NUM_STATS] = [0, 1, 2, 3, 4, 5];
        for i in 0..3 {
            let j = i + self.rng.below((NUM_STATS - i) as u32) as usize;
            stats.swap(i, j);
        }
        let mut cards = [(0u8, 0u8, 0f64); 3];
        for i in 0..3 {
            cards[i] = (stats[i], tiers[i], rules::boost_amount(tiers[i], self.rng.f64()));
        }
        let p = self.players[slot].as_mut().unwrap();
        p.cents -= price;
        p.boxes_bought[t] += 1;
        p.since_epic[t] = if best >= 2 { 0 } else { p.since_epic[t] + 1 };
        p.since_leg[t] = if best >= 3 { 0 } else { p.since_leg[t] + 1 };
        p.pending_box = Some((tier, cards));
        self.send_wallet(slot, W_BOX, |e| {
            e.u8(tier).u64(price);
        });
        if best == 3 {
            self.feed(FEED_LEGENDARY_BOX, slot, 0, 0, 0, tier);
        }
    }

    pub(crate) fn on_pick(&mut self, slot: usize, index: u8) {
        let p = self.players[slot].as_mut().unwrap();
        let Some((_, cards)) = p.pending_box else {
            return self.reject(slot, C_PICK, R_BAD_STATE);
        };
        if index > 2 {
            return self.reject(slot, C_PICK, R_BAD_INPUT);
        }
        let (stat, _, boost) = cards[index as usize];
        p.stats[stat as usize] += boost;
        p.eff = rules::stat_effs(&p.stats);
        p.pending_box = None;
        self.send_wallet(slot, W_PICKED, |e| {
            e.u8(stat).f64(boost);
        });
    }

    pub(crate) fn on_chat(&mut self, slot: usize, text: String) {
        let g = game();
        let t = text.trim();
        if t.is_empty() || t.len() > g.world.chat_max_bytes || t.chars().any(|c| c.is_control()) {
            return self.reject(slot, C_CHAT, R_BAD_INPUT);
        }
        // Local testing only: with DEV_CHEATS=1, typing "/cash" in chat adds $10,000 (never broadcast).
        if t == "/cash" && dev_cheats() {
            self.players[slot].as_mut().unwrap().cents += 1_000_000;
            return self.send_wallet(slot, W_UPDATE, |_| {});
        }
        let p = self.players[slot].as_mut().unwrap();
        if self.tick < p.chat_ready || self.chat_idx[slot] != NONE {
            return self.reject(slot, C_CHAT, R_RATE);
        }
        p.chat_ready = self.tick + g.world.chat_cooldown_ticks;
        self.chat_idx[slot] = self.chats.len() as u32;
        self.chats.push(t.to_string());
    }

}
