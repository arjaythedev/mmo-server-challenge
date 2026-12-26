//! Simulation: movement, fishing timers, frenzies, stock, minimap, and
//! the core USE/LAYER actions (Step 02 split of the former `game.rs`).

use super::types::*;
use tide::core::{core, step_pos, step_terrain};
use crate::net::{IoHandle, NetEv};
use std::sync::Arc;
use tide::data::{game, NUM_STATS};
use tide::proto::*;
use tide::rules;
use tide::terrain::{self, WORLD};


impl super::World {
    /// Core USE: roll an outcome from the published table, credit the reward.
    /// In Tidepool it's checking a crab trap: the reward goes into your cash,
    /// and RESULT reports USE's own running total, which spending never touches.
    pub fn on_use(&mut self, slot: usize, seq: u32) {
        let c = core();
        let tick = self.tick;
        let p = self.players[slot].as_mut().unwrap();
        if p.last_use.is_some_and(|t| tick.wrapping_sub(t) < c.use_.cooldown_ticks) {
            self.views[slot].urgent_use = true;
            return self.reject(slot, C_USE, R_TOO_SOON);
        }
        p.last_use = Some(tick);
        let i = c.roll(self.rng.f64());
        p.cents += c.use_.outcomes[i].reward;
        p.use_total += c.use_.outcomes[i].reward;
        let total = p.use_total;
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_RESULT);
        ev.u32(seq).u16(i as u16).u64(total);
        end(ev, a);
        self.views[slot].urgent_use = true;
        // Fair-play (Archipelago): NO S_WALLET on USE; the client updates
        // cash from S_RESULT. States are untouched, so no far-ring STATE.
        if !self.archipelago { self.send_wallet(slot, W_UPDATE, |_| {}); }
    }

    /// Core LAYER: switch to a layer the current cell allows (else REJECT 16)
    /// and that this player has unlocked (else REJECT 17). Applied as it is
    /// drained, so before this tick's movement. In Tidepool the layers are
    /// boats: everyone has the free skiff (shore water); buying the bay boat
    /// unlocks layer 2 (out to offshore water), the offshore boat layer 3 (all
    /// water). Boats launch from docks, the only cells that allow foot and boat
    /// both. Coming ashore at a dock sells your catch.
    pub fn on_layer(&mut self, slot: usize, layer: u8) {
        if !self.map.allowed_at(self.xs[slot], self.ys[slot], layer) {
            return self.reject(slot, C_LAYER, R_LAYER);
        }
        if !self.map.is_free(layer) && layer > terrain::boat_layer(self.boat_lv[slot]) {
            return self.reject(slot, C_LAYER, R_LAYER_LOCKED);
        }
        let old = self.layers[slot];
        if layer == old {
            return;
        }
        self.layers[slot] = layer;
        if self.players[slot].as_ref().unwrap().cast.is_some() {
            self.escape(slot, ESC_MOVED);
        }
        self.update_vessel(slot);
        if self.archipelago {
            // Anchoring (layer 1) inside a Reef Atoll auto-sells a
            // non-empty cooler; that is the ONLY wallet reply here.
            if layer == terrain::LAYER_SKIFF {
                if let Some((n, total)) = self.sell_all(slot) {
                    return self.send_wallet(slot, W_SOLD, |e| {
                        e.u16(n).u64(total);
                    });
                }
            }
            return;
        }
        if old != terrain::LAYER_FOOT && layer == terrain::LAYER_FOOT {
            if let Some((n, total)) = self.sell_all(slot) {
                return self.send_wallet(slot, W_SOLD, |e| {
                    e.u16(n).u64(total);
                });
            }
        }
        self.send_wallet(slot, W_UPDATE, |_| {});
    }

    /// Tidepool's vessel bits (drawing): the boat of the layer you're on.
    pub(crate) fn update_vessel(&mut self, slot: usize) {
        // Archipelago flags byte: 0 Skiff, 1 Bay Cruiser, 2 Offshore
        // Contender, 3 Anchored on layer 1.
        let vessel = if self.archipelago {
            if self.layers[slot] == terrain::LAYER_SKIFF { 3 } else { self.boat_lv[slot].min(2) }
        } else {
            terrain::vessel_of_layer(self.layers[slot])
        };
        let act = state_act(self.states[slot]);
        self.states[slot] = pack_state(vessel, act);
    }

    /// Deepest fishing zone you may cast into: your boat's level while
    /// you're in it (the skiff is level 0: shore water), shore water on foot.
    pub(crate) fn fishing_level(&self, slot: usize) -> u8 {
        if self.archipelago {
            // Zone gating by owned boat level (0 free, 1 Bay, 2 Offshore).
            return self.players[slot].as_ref().map(|p| p.boat_level).unwrap_or(0);
        }
        if self.layers[slot] != terrain::LAYER_FOOT {
            self.layers[slot] - terrain::LAYER_SKIFF
        } else {
            0
        }
    }

    fn on_move(&mut self, slot: usize, seq: u32, dx: f32, dy: f32) {
        let dir = tide::core::unit_dir(dx, dy);
        self.move_seq[slot] = seq;
        self.dirs[slot] = dir;
        let p = self.players[slot].as_mut().unwrap();
        p.dir = dir;
        if dir != (0.0, 0.0) && p.cast.is_some() {
            self.escape(slot, ESC_MOVED);
        }
    }
}

impl super::World {
    pub fn simulate(&mut self) {
        let g = game();
        let tick = self.tick;
        // movement
        for slot in 0..self.alive.len() {
            if !self.alive[slot] {
                continue;
            }
            // hot arrays only: most players are standing still
            let (dx, dy) = self.dirs[slot];
            if dx == 0.0 && dy == 0.0 {
                continue;
            }
            // Core movement: 5 units a tick, except into a cell the map
            // doesn't allow on your layer (Tidepool: water on foot, land in
            // a boat), where you slide along the edge or stop.
            let (nx, ny) = if self.layer_all_open[self.layers[slot] as usize] {
                step_pos(self.xs[slot], self.ys[slot], dx, dy)
            } else {
                step_terrain(&self.map, self.xs[slot], self.ys[slot], dx, dy, self.layers[slot])
            };
            self.xs[slot] = nx;
            self.ys[slot] = ny;
        }

        // fishing timers: only slots with an active cast (O(active_casts),
        // zero on bot runs) instead of scanning every player every tick.
        let mut ci = 0usize;
        while ci < self.active_casts.len() {
            let slot = self.active_casts[ci];
            if slot >= self.alive.len() || !self.alive[slot] {
                self.cast_remove(slot);
                continue;
            }
            if self.next_event[slot] > tick {
                ci += 1;
                continue;
            }
            let Some(c) = self.players[slot].as_mut().unwrap().cast.as_mut() else {
                self.cast_remove(slot);
                continue;
            };
            match c.phase {
                ACT_WAITING => {
                    if c.nib_sent < c.nib_count && c.nibbles[c.nib_sent as usize] <= tick && c.nibbles[c.nib_sent as usize] < c.bite_tick {
                        c.nib_sent += 1;
                        let next = if c.nib_sent < c.nib_count { c.nibbles[c.nib_sent as usize].min(c.bite_tick) } else { c.bite_tick };
                        self.next_event[slot] = next.max(tick + 1);
                        self.fish_event(slot, |e| {
                            e.u8(F_NIBBLE);
                        });
                    } else if c.bite_tick <= tick {
                        c.phase = ACT_BITING;
                        let w = c.window_ms;
                        c.hook_until = tick + (w + rules::HOOK_GRACE_MS).div_ceil(50);
                        c.deadline = tick + (w + rules::BITE_TIMEOUT_EXTRA_MS).div_ceil(50);
                        self.next_event[slot] = c.deadline + 1;
                        self.set_activity(slot, ACT_BITING);
                        self.fish_event(slot, |e| {
                            e.u8(F_BITE).u16(w as u16);
                        });
                    } else {
                        // a nibble scheduled at/after the bite: skip it
                        c.nib_sent = c.nib_count;
                        self.next_event[slot] = c.bite_tick;
                    }
                }
                ACT_BITING => self.escape(slot, ESC_SPAT),
                _ => self.escape(slot, ESC_TIMEOUT),
            }
            // A cast cleared above (escape) was swap-removed: the next
            // slot shifted into `ci`, so only advance when still casting.
            if self.players[slot].as_ref().and_then(|p| p.cast.as_ref()).is_some() {
                ci += 1;
            }
        }

        // frenzies
        let k = (tick / core().hotspot.every_ticks) as u64;
        if k != self.big_k {
            self.big.seek(k, &self.map);
            self.big_k = k;
            let b = &mut self.bcast;
            let a = begin(b, S_HOTSPOT);
            b.u32(tick).f32(self.big.x as f32).f32(self.big.y as f32).f32(core().hotspot.radius as f32);
            end(b, a);
            // Fair-play (Archipelago): no FEED_FRENZY and no density
            // rebuild — core S_HOTSPOT above already alerts clients.
            if !self.archipelago {
                self.world_dirty = true;
                self.feed(FEED_FRENZY, usize::MAX, 0, 0, 0, 0);
            }
        }
        for z in 0..2 {
            if self.archipelago { break; }
            let zf = &mut self.zone_frenzy[z];
            if let Some((_, _, end)) = zf.active {
                if tick >= end {
                    zf.active = None;
                    zf.next_start = tick + 3000 + self.rng.below(2400);
                    self.world_dirty = true;
                }
            } else if tick >= zf.next_start {
                let y = 300.0 + self.rng.f64() * 9400.0;
                let (x0, x1) = if z == 0 { (terrain::coast_x(y) + 520.0, 4480.0) } else { (4520.0, 9700.0) };
                let x = x0 + self.rng.f64() * (x1 - x0);
                self.zone_frenzy[z].active = Some((x as f32, y as f32, tick + g.world.zone_frenzy_ticks));
                self.world_dirty = true;
                self.feed(FEED_FRENZY, usize::MAX, 0, 0, 0, z as u8 + 1);
            }
        }

        // stock regrowth, once a second
        if tick % TICK_HZ == 0 {
            for s in self.stock.iter_mut() {
                if *s < 1.0 {
                    *s = (*s + rules::STOCK_REGROW_PER_S as f32).min(1.0);
                }
            }
        }

        // minimap (exp 0010: shed when behind; world_dirty stays set and the
        // rebuild happens fresh on the next un-shed tick). Archipelago:
        // S_WORLD is never built or broadcast (0 bytes on bot runs).
        if !self.archipelago && !self.shed_now && (self.world_dirty || tick % g.world.density_every_ticks == 0) {
            self.world_dirty = false;
            let mut dens = [0u8; DENSITY * DENSITY];
            let cs = WORLD / DENSITY as f32;
            for slot in 0..self.alive.len() {
                if self.alive[slot] {
                    let cx = ((self.xs[slot] / cs) as usize).min(DENSITY - 1);
                    let cy = ((self.ys[slot] / cs) as usize).min(DENSITY - 1);
                    let d = &mut dens[cy * DENSITY + cx];
                    *d = d.saturating_add(1);
                }
            }
            let b = &mut self.bcast;
            let a = begin(b, S_WORLD);
            b.u32(tick);
            // Fixed-size scratch (alloc gate): big frenzy + 2 zone frenzies.
            let mut fr: [(u8, f32, f32, f32, u32); 3] = [(0, 0.0, 0.0, 0.0, 0); 3];
            let mut nfr = 0usize;
            let bk = self.big_k as u32;
            fr[nfr] = (0, self.big.x as f32, self.big.y as f32, g.world.big_frenzy_radius as f32, (bk + 1) * g.world.big_frenzy_every_ticks);
            nfr += 1;
            for z in 0..2 {
                if let Some((x, y, e)) = self.zone_frenzy[z].active {
                    fr[nfr] = (z as u8 + 1, x, y, g.world.zone_frenzy_radius as f32, e);
                    nfr += 1;
                }
            }
            let fr = &fr[..nfr];
            b.u8(fr.len() as u8);
            for &(z, x, y, r, e) in fr {
                b.u8(z).f32(x).f32(y).f32(r).u32(e);
            }
            b.extend_from_slice(&dens);
            end(b, a);
            self.last_world.clear();
            self.last_world.extend_from_slice(&b[a..]);
        }
    }
}

impl super::World {
    pub(crate) fn reject(&mut self, slot: usize, op: u8, reason: u8) {
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_REJECT);
        ev.u8(op).u8(reason);
        end(ev, a);
    }

    pub(crate) fn fish_event(&mut self, slot: usize, f: impl FnOnce(&mut Vec<u8>)) {
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_FISH);
        f(ev);
        end(ev, a);
    }

    pub(crate) fn send_wallet(&mut self, slot: usize, kind: u8, extra: impl FnOnce(&mut Vec<u8>)) {
        let p = self.players[slot].as_ref().unwrap();
        let g = game();
        let vessel = state_vessel(self.states[slot]);
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_WALLET);
        ev.u64(p.cents)
            .u8(p.cooler.len() as u8)
            .u8(g.boats[p.boat_level as usize].cooler)
            .u8(p.boat_level)
            .u8(vessel);
        for i in 0..3 {
            ev.u16(p.boxes_bought[i] as u16);
        }
        for i in 0..3 {
            ev.u8(p.since_epic[i].min(255) as u8);
        }
        for i in 0..3 {
            ev.u8(p.since_leg[i].min(255) as u8);
        }
        for i in 0..NUM_STATS {
            ev.f64(p.stats[i]);
        }
        ev.u32(p.dex_mask);
        match &p.pending_box {
            Some((tier, cards)) => {
                ev.u8(1).u8(*tier);
                for (s, r, b) in cards {
                    ev.u8(*s).u8(*r).f64(*b);
                }
            }
            None => {
                ev.u8(0);
            }
        }
        ev.u8(kind);
        extra(ev);
        end(ev, a);
    }

    pub(crate) fn feed(&mut self, typ: u8, slot: usize, species: u16, wh: u32, band: u8, extra: u8) {
        let b = &mut self.bcast;
        let a = begin(b, S_FEED);
        let (id, name) = if slot == usize::MAX { (0, "") } else { (self.ids[slot], self.names[slot].as_str()) };
        b.u8(typ).u32(id).str(name).u16(species).u32(wh).u8(band).u8(extra);
        end(b, a);
    }

    pub(crate) fn set_activity(&mut self, slot: usize, act: u8) {
        let v = state_vessel(self.states[slot]);
        self.states[slot] = pack_state(v, act);
    }

    /// The fish got away. Species and weight band are always revealed (the
    /// client may hide them); the bot uses them to check the odds.
    pub(crate) fn escape(&mut self, slot: usize, reason: u8) {
        // Only reveal once the bite has happened: revealing a pre-bite roll
        // would let a client re-roll for free by casting and moving away.
        let (sp, band) = match self.players[slot].as_ref().and_then(|p| p.cast.as_ref()) {
            Some(c) if c.phase >= ACT_BITING => (c.species, c.band),
            Some(_) => (0xFFFF, 0xFF),
            None => return,
        };
        self.clear_cast(slot);
        self.fish_event(slot, |e| {
            e.u8(F_ESCAPED).u8(reason).u16(sp).u8(band);
        });
    }

    pub(crate) fn clear_cast(&mut self, slot: usize) {
        self.cast_remove(slot);
        if let Some(p) = self.players[slot].as_mut() {
            p.cast = None;
        }
        self.next_event[slot] = NONE;
        self.bob[slot] = (0, 0);
        self.set_activity(slot, ACT_IDLE);
    }

    // ------------------------------------------------------------ input

    pub fn drain(&mut self, ios: &[Arc<IoHandle>], scratch: &mut Vec<NetEv>) {
        for io in ios {
            std::mem::swap(&mut *io.inbox.lock().unwrap(), scratch);
            for ev in scratch.drain(..) {
                match ev {
                    NetEv::Open { conn, shared } => {
                        self.pending.insert(conn, (shared, self.tick));
                    }
                    NetEv::Close { conn } => {
                        self.pending.remove(&conn);
                        if let Some(&slot) = self.conn_slot.get(&conn) {
                            self.remove_player(slot);
                        }
                    }
                    NetEv::Msg { conn, msg } => {
                        if let Some(&slot) = self.conn_slot.get(&conn) {
                            self.handle(slot, msg);
                        } else if let CMsg::Hello { name } = msg {
                            if let Some((shared, _)) = self.pending.remove(&conn) {
                                self.add_player(conn, shared, &name);
                            }
                        } else if let Some((shared, _)) = self.pending.remove(&conn) {
                            // anything before HELLO is a protocol error
                            shared.kill();
                        }
                    }
                }
            }
        }
    }

    /// Connections that never say HELLO get dropped after 5 s.
    pub(crate) fn sweep_pending(&mut self) {
        if self.tick % TICK_HZ != 0 {
            return;
        }
        let tick = self.tick;
        self.pending.retain(|_, (shared, since)| {
            let keep = tick - *since < 5 * TICK_HZ;
            if !keep {
                shared.kill();
            }
            keep
        });
    }

    /// Bench-only ingress (B8): dispatch through the exact production `handle`
    /// arm `drain` uses, then run the production pending sweep. No rule bypass.
    #[cfg(feature = "bench")]
    pub fn bench_drain_msgs(&mut self, msgs: Vec<(u32, CMsg)>) {
        for (conn, msg) in msgs { if let Some(&slot) = self.conn_slot.get(&conn) { self.handle(slot, msg); } }
        self.sweep_pending();
    }

    /// Bench-only: current connection id of a live slot (B8 workload ingress).
    #[cfg(feature = "bench")]
    pub fn bench_conn(&self, slot: usize) -> Option<u32> {
        self.players.get(slot).and_then(|p| p.as_ref()).map(|p| p.conn)
    }

    fn handle(&mut self, slot: usize, msg: CMsg) {
        match msg {
            CMsg::Hello { .. } => self.reject(slot, C_HELLO, R_BAD_STATE),
            CMsg::Move { seq, dx, dy } => self.on_move(slot, seq, dx, dy),
            CMsg::Use { seq } => self.on_use(slot, seq),
            CMsg::Layer { layer, .. } => self.on_layer(slot, layer),
            CMsg::Cast { x, y } => self.on_cast(slot, x, y),
            CMsg::Hook => self.on_hook(slot),
            CMsg::FightEnd { toggles } => self.on_fight_end(slot, &toggles),
            CMsg::Sell => self.on_sell(slot),
            CMsg::BuyBoat { level } => self.on_buy_boat(slot, level),
            CMsg::OpenBox { tier } => self.on_open_box(slot, tier),
            CMsg::Pick { index } => self.on_pick(slot, index),
            CMsg::Chat { text } => self.on_chat(slot, text),
            CMsg::Ext => {}
        }
    }
}
