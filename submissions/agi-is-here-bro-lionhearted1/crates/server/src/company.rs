//! Company state, opportunities, the replayed minigames, typing duels, chat and inspect.

use super::*;
use tide::ceo::{opportunity, split_opp_id, DuelRewards, Effects, OPP_PITCH, OPP_POACH};
use tide::city::city;
use tide::energy::Energy;
use tide::games::{replay_pitch, replay_poach};

const DUEL_LOSE: u8 = 0;
const DUEL_WIN: u8 = 1;
const DUEL_DRAW: u8 = 2;
const END_FINISHED: u8 = 0;
const END_TIMEOUT: u8 = 1;
const END_FORFEIT: u8 = 2;
const MAX_OFFERS: usize = 4;
const INSPECT_RANGE: f32 = 155.0;
/// HQ floor size in tiles by rank title (basement, cafe, cowork, penthouse, volcano lair: assets/hq_catalog.json)
const HQ_ROOMS: [(u8, u8); 5] = [(8, 6), (10, 7), (14, 9), (18, 11), (32, 18)];
const HQ_EDIT_GAP: u32 = 2;
const BUY_GAP: u32 = 2;
const COLLECT_GAP: u32 = 10;
const STAFF_GAP: u32 = 2;
/// a running ride is repeated to nearby players this often (2 s)
const RIDE_REPEAT: u32 = 40;
/// a ride whose end never arrives stops being repeated after this (10 minutes)
const RIDE_CAP: u32 = 12_000;

/// LP (winner's gain, loser's loss) for a duel. The gain is capped so the loss never exceeds the
/// loser's LP: beating a player at 0 LP pays nothing, so duels can't mint LP.
fn duel_lp(wrp: u32, lrp: u32, r: &DuelRewards) -> (i32, i32) {
    let (wrp, lrp, pct) = (wrp as i64, lrp as i64, r.loss_pct as i64);
    let gain = (r.base as i64 + (lrp - wrp) / r.lp_per_point as i64).clamp(r.min as i64, r.max as i64);
    let gain = if pct > 0 { gain.min((100 * (lrp + 1) - 1) / pct) } else { gain };
    (gain as i32, (gain * pct / 100) as i32)
}
const TICKS_PER_MIN: u64 = 60 * TICK_HZ as u64;
const TICKS_PER_HOUR: u64 = 60 * TICKS_PER_MIN;
const HQ_VISIT_GAP: u32 = 10;

#[derive(Default)]
pub(super) struct Company {
    pub(super) cash: u64,
    pub(super) rp: u32,
    pub(super) earned: u64,
    /// $SCAM held, in token base units
    pub(super) tokens: u64,
    pub(super) trade_ready: u32,
    ride_ready: u32,
    hq: Vec<(u8, u8, u8)>,
    /// false until the player's first accepted layout: until then the room's starter set is what works
    hq_custom: bool,
    /// the rank title changed the room since the owner was last told
    moved: bool,
    hq_ready: u32,
    visit_ready: u32,
    /// shop items bought, by ceo.json shop index (grows on first buy)
    owned: Vec<u8>,
    /// consumables held, by ceo.json shop.consumables index
    held: Vec<u8>,
    buy_ready: u32,
    collect_ready: u32,
    /// effects of the furniture placed now
    fx: Effects,
    /// producers' output not yet collected, in 1/TICKS_PER_MIN $1K and 1/TICKS_PER_HOUR energy, as of made_at
    made_cash: u64,
    made_energy: u64,
    made_at: u32,
    /// people at desks and new hires waiting for one
    staff: Vec<Person>,
    pending: Vec<Person>,
    next_person: u16,
    /// the team's income, kept as people come and go
    staff_income: u64,
    staff_ready: u32,
    pub(super) candles_ready: u32,
    pub(super) board_ready: u32,
    /// a rental not yet started, then the ride (hex text) and its start tick
    rented: Option<u8>,
    ride: Option<(String, u32)>,
    /// rented layers (bit k = layer k), cleared once the player is back on a free layer
    pub(super) unlocked: u8,
    pub(super) energy: Energy,
    pitch_won: u16,
    pitch_lost: u16,
    raids: u16,
    hires: u16,
    duel_won: u16,
    duel_lost: u16,
    best_wpm: u16,
    game: Option<LiveGame>,
    duel: Option<usize>,
    /// waiting for both players to confirm the bets (World.pending_duels)
    terms: bool,
    /// (target, until, my stake)
    invited: Option<(u32, u32, u64)>,
    /// (from, until, their stake)
    offers: Vec<(u32, u32, u64)>,
    /// start tick of the current mint window and the Demo Day duel cash minted for this player in it
    mint_from: u32,
    minted: u64,
}

impl Company {
    pub(super) fn new(tick: u32) -> Self {
        let e = &ceo().energy;
        let mut c = Company { energy: Energy::full(e.max, e.regen_ticks, tick), made_at: tick, ..Default::default() };
        c.apply_fx(starter_effects(0), tick);
        c
    }

    pub(super) fn add_cash(&mut self, n: u64) {
        self.cash += n;
        self.earned += n;
    }

    /// LP changes may change the rank title, and with it the room: a never-edited HQ follows its room's starter set.
    fn add_rp(&mut self, d: i32, now: u32) {
        let room = ceo().rank_of(self.rp);
        self.rp = self.rp.saturating_add_signed(d);
        if ceo().rank_of(self.rp) != room {
            // an arrangement that still fits is kept (the new room's extra freebies wait in the tray);
            // otherwise, or if never edited, the new room comes furnished with its starter set
            if self.hq_custom && self.can_place(&self.hq) {
                self.settle_made(now);
            } else {
                self.hq.clear();
                self.hq_custom = false;
                self.apply_fx(starter_effects(ceo().rank_of(self.rp)), now);
            }
            self.moved = true;
        }
    }

    /// Bring the producers' output up to `now` (capped at accrue_cap_minutes of output).
    fn settle_made(&mut self, now: u32) {
        let ticks = now.wrapping_sub(self.made_at) as u64;
        self.made_at = now;
        let cap = ceo().shop.accrue_cap_minutes as u64 * TICKS_PER_MIN;
        let (ipm, eph) = (self.income_per_min(), self.fx.energy_per_hour as u64);
        self.made_cash = self.made_cash.saturating_add(ipm.saturating_mul(ticks)).min(ipm.saturating_mul(cap));
        self.made_energy = self.made_energy.saturating_add(eph.saturating_mul(ticks)).min(eph.saturating_mul(cap));
    }

    fn income_per_min(&self) -> u64 {
        self.fx.income_per_min.saturating_add(self.staff_income)
    }

    fn seats(&self) -> u32 {
        ceo().staff.base_seats.saturating_add(self.fx.seats)
    }

    fn team(&self) -> u32 {
        self.staff.len() as u32
    }

    fn can_seat(&self, p: &Person) -> bool {
        self.seats() > self.team() && self.cash >= p.cost as u64
    }

    fn seat(&mut self, p: Person) {
        self.cash -= p.cost as u64;
        self.staff_income = self.staff_income.saturating_add(p.income as u64);
        self.staff.push(p);
    }

    /// A raid's people wait for the player's choice (nothing is charged until they hire); best earners first,
    /// while there is room.
    fn take_hires(&mut self, mut people: Vec<Person>, _now: u32) {
        people.sort_by(|a, b| b.income.cmp(&a.income));
        let s = &ceo().staff;
        for p in people {
            if self.pending.len() < s.max_pending as usize && self.staff.len() + self.pending.len() < s.max_team as usize {
                self.pending.push(p);
            }
        }
    }

    /// The placed furniture changed: settle what the old set made, then apply the new set's effects.
    fn place(&mut self, items: Vec<(u8, u8, u8)>, now: u32) {
        self.apply_fx(effects_of(&items), now);
        self.hq = items;
        self.hq_custom = true;
    }

    /// The furniture working in the HQ changed: settle what the old set made, then apply the new set's effects.
    fn apply_fx(&mut self, fx: Effects, now: u32) {
        self.settle_made(now);
        let e = &ceo().energy;
        let regen = (e.regen_ticks as u64 * 100 / (100 + fx.regen_pct as u64)).max(1) as u32;
        self.energy.set_stats(e.max.saturating_add(fx.energy_max), regen, now);
        self.fx = fx;
    }

    /// Every item is a shop item, placed at most free + bought times.
    fn can_place(&self, items: &[(u8, u8, u8)]) -> bool {
        let shop = &ceo().shop.items;
        let room = ceo().rank_of(self.rp) as usize;
        let (w, h) = HQ_ROOMS[room];
        let mut used = vec![0u16; shop.len()];
        items.iter().all(|&(i, x, y)| {
            let Some(it) = shop.get(i as usize) else { return false };
            used[i as usize] += 1;
            // a free piece from any room up to yours stays yours
            let free = it.free[..=room].iter().copied().max().unwrap_or(0) as u16;
            x < w && y < h && used[i as usize] <= free + *self.owned.get(i as usize).unwrap_or(&0) as u16
        })
    }

    fn can_stake(&self, stake: u64) -> bool {
        stake <= self.cash && stake <= ceo().rewards.duel.max_stake
    }

    /// Minted Demo Day duel cash, capped per player per window: returns how much of `want` may be paid.
    fn mint(&mut self, want: u64, now: u32) -> u64 {
        let d = &ceo().rewards.duel;
        if now.wrapping_sub(self.mint_from) >= d.mint_window_secs * TICK_HZ {
            (self.mint_from, self.minted) = (now, 0);
        }
        let take = want.min(d.mint_cap.saturating_sub(self.minted));
        self.minted += take;
        take
    }

    fn busy(&self) -> bool {
        self.game.is_some() || self.duel.is_some() || self.terms
    }
}

struct LiveGame {
    id: u32,
    inputs: Vec<(u16, u8)>,
    overflow: bool,
    kind: u8,
    seed: u32,
    start: u32,
    /// Demo Day multiplier rolled at the start (0 = not at Demo Day)
    mult: u8,
}

/// Both bets are known; the duel starts when both players confirm.
pub(super) struct PendingDuel {
    ids: [u32; 2],
    stakes: [u64; 2],
    ok: [bool; 2],
    until: u32,
}

/// One employee: rolled when a raid caught them, kept until fired or ghosted.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Person {
    id: u16,
    tier: u8,
    cost: u32,
    income: u32,
}

pub(super) struct DuelMatch {
    slots: [usize; 2],
    len: u16,
    start: u32,
    deadline: u32,
    chars: [u16; 2],
    last: [u32; 2],
    /// cash each side put in (taken at the start) and the Demo Day multiplier (0 = none)
    stakes: [u64; 2],
    mult: u8,
}

/// A room's starter furniture: each shop item's free count for that room (the free set is the starter layout).
fn starter_effects(room: u8) -> Effects {
    let mut fx = Effects::default();
    for it in &ceo().shop.items {
        for _ in 0..it.free[room as usize] {
            fx.add(&it.effects);
        }
    }
    fx
}

fn effects_of(items: &[(u8, u8, u8)]) -> Effects {
    let shop = &ceo().shop.items;
    let mut fx = Effects::default();
    for &(i, _, _) in items {
        fx.add(&shop[i as usize].effects);
    }
    fx
}

fn scale(v: i64, mult: u32) -> i64 {
    if v > 0 { v * mult as i64 } else { v }
}

/// Furniture's income_pct on a game's cash (gains only), capped at shop.income_pct_cap.
fn boost(v: i64, pct: u32) -> i64 {
    let pct = pct.min(ceo().shop.income_pct_cap) as i64;
    if v > 0 { v.saturating_mul(100 + pct) / 100 } else { v }
}

impl World {
    pub(super) fn co(&mut self, slot: usize) -> &mut Company {
        &mut self.players[slot].as_mut().unwrap().co
    }

    fn dist2(&self, a: usize, x: f32, y: f32) -> f32 {
        let (dx, dy) = (self.xs[a] - x, self.ys[a] - y);
        dx * dx + dy * dy
    }

    fn in_hotspot(&self, slot: usize) -> bool {
        let r = core().hotspot.radius as f32;
        self.dist2(slot, self.big.x as f32, self.big.y as f32) <= r * r
    }

    fn roll_mult(&mut self) -> u8 {
        let r = &ceo().rewards;
        let span = (r.hotspot_mult_max - r.hotspot_mult_min + 1) as u64;
        (r.hotspot_mult_min as u64 + self.game_rng.next_u64() % span) as u8
    }

    fn refresh_flags(&mut self, slot: usize) {
        let co = &self.players[slot].as_ref().unwrap().co;
        let act = match (&co.game, co.duel) {
            (Some(g), _) if g.kind == OPP_POACH => ACT_POACH,
            (Some(_), _) => ACT_PITCH,
            (None, Some(_)) => ACT_DUEL,
            _ => ACT_IDLE,
        };
        self.states[slot] = pack_flags(ceo().rank_of(co.rp), act);
    }

    pub(super) fn send_company(&mut self, slot: usize) {
        self.refresh_flags(slot);
        let seed = self.opp_seed;
        let co = &self.players[slot].as_ref().unwrap().co;
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_COMPANY);
        ev.u64(co.cash).u32(co.rp).u8(ceo().rank_of(co.rp)).u32(seed).u64(co.earned);
        for v in [co.pitch_won, co.pitch_lost, co.raids, co.hires, co.duel_won, co.duel_lost, co.best_wpm] {
            ev.u16(v);
        }
        end(ev, a);
    }

    pub(super) fn send(&mut self, slot: usize, op: u8, f: impl FnOnce(&mut Vec<u8>)) {
        let ev = &mut self.views[slot].events;
        let a = begin(ev, op);
        f(ev);
        end(ev, a);
        debug_assert!(ev.len() - a <= tide::udp::REL_MAX, "op {op:#x}: a reliable frame must fit 1300 bytes");
    }

    pub(super) fn on_rent(&mut self, slot: usize, vehicle: u8) {
        let r = &ceo().rides;
        let tick = self.tick;
        let co = self.co(slot);
        let (status, fare) = match r.vehicles.get(vehicle as usize) {
            None => (RENT_INVALID, 0),
            Some(_) if tick < co.ride_ready => (RENT_COOLDOWN, 0),
            Some(v) if co.cash < v.fare => (RENT_FUNDS, v.fare),
            Some(v) => {
                co.cash -= v.fare;
                co.unlocked |= 1 << r.layer_of(v);
                co.ride_ready = tick + r.cooldown_ticks;
                co.rented = Some(vehicle);
                co.ride = None;
                (RENT_OK, v.fare)
            }
        };
        let cash = co.cash;
        self.send(slot, S_RENT, |e| {
            e.u8(status).u8(vehicle).u64(fare).u64(cash);
        });
        if status == RENT_OK && fare > 0 {
            self.send_company(slot);
        }
    }

    /// The player's energy now; the client counts the refill itself from this.
    pub(super) fn send_energy(&mut self, slot: usize) {
        let e = self.co(slot).energy;
        let (value, next) = e.read(self.tick);
        let ms = 1000 / TICK_HZ;
        self.send(slot, S_ENERGY, |b| {
            b.u16(value.min(u16::MAX as u32) as u16).u16(e.max.min(u16::MAX as u32) as u16).u32(e.regen.saturating_mul(ms)).u32(next.saturating_mul(ms));
        });
    }

    fn game_reject(&mut self, slot: usize, reason: u8) {
        self.send(slot, S_GAME_REJECT, |e| {
            e.u8(reason);
        });
    }

    // ------------------------------------------------------------ minigames

    pub(super) fn on_opp_claim(&mut self, slot: usize, id: u64) {
        let o = &ceo().opportunities;
        let window = self.tick / o.window_ticks;
        if window != self.claimed_window {
            self.claimed.clear();
            self.claimed_window = window;
        }
        let (w, region, k) = split_opp_id(id);
        if w != window {
            return self.game_reject(slot, G_EXPIRED);
        }
        let Some(opp) = opportunity(o, self.opp_seed, w, region, k, (self.big.x as f32, self.big.y as f32), WORLD as u32, |x, y| city().solid_at(x, y)) else {
            return self.game_reject(slot, G_BAD_INPUT);
        };
        if self.co(slot).busy() {
            return self.game_reject(slot, G_BUSY);
        }
        if self.dist2(slot, opp.x, opp.y) > o.claim_range * o.claim_range {
            return self.game_reject(slot, G_TOO_FAR);
        }
        let cost = if opp.kind == OPP_PITCH { ceo().energy.pitch_cost } else { ceo().energy.poach_cost };
        let tick = self.tick;
        if self.co(slot).energy.read(tick).0 < cost {
            self.send_energy(slot);
            return self.game_reject(slot, G_TIRED);
        }
        if !self.claimed.insert(opp.id) {
            return self.game_reject(slot, G_TAKEN);
        }
        let _ = self.co(slot).energy.spend(cost, tick);
        self.send_energy(slot);
        let game = LiveGame { id: self.next_game, inputs: Vec::new(), overflow: false, kind: opp.kind, seed: self.rng.next_u64() as u32, start: self.tick, mult: 0 };
        let game = LiveGame { mult: if self.in_hotspot(slot) { self.roll_mult() } else { 0 }, ..game };
        self.next_game += 1;
        let steps = if game.kind == OPP_PITCH { ceo().pitch.max_steps } else { ceo().poach.steps };
        let (gid, kind, seed, hot) = (game.id, game.kind, game.seed, game.mult);
        self.co(slot).game = Some(game);
        self.live_games.push(slot);
        self.refresh_flags(slot);
        self.send(slot, S_GAME_START, |e| {
            e.u32(gid).u8(kind).u32(seed).u16(steps as u16).u8(hot);
        });
    }

    /// A piece of a long game's inputs, ahead of its GAME_FINISH.
    pub(super) fn on_game_inputs(&mut self, slot: usize, id: u32, inputs: &[(u16, u8)]) {
        if let Some(g) = self.co(slot).game.as_mut().filter(|g| g.id == id) {
            if g.inputs.len() + inputs.len() > MAX_TOTAL_INPUTS {
                g.overflow = true;
            } else {
                g.inputs.extend_from_slice(inputs);
            }
        }
    }

    pub(super) fn on_game_finish(&mut self, slot: usize, id: u32, end_step: u16, last: &[(u16, u8)]) {
        let tick = self.tick;
        let co = self.co(slot);
        let Some(mut game) = co.game.take_if(|g| g.id == id) else {
            return self.game_reject(slot, G_EXPIRED);
        };
        let mut inputs = std::mem::take(&mut game.inputs);
        inputs.extend_from_slice(last);
        let inputs = &inputs[..];
        // 60 steps/s against 20 ticks/s: a client can't finish faster than real time.
        let plausible = !game.overflow && inputs.len() <= MAX_TOTAL_INPUTS && end_step as u32 <= tick.wrapping_sub(game.start) * 3 + 60;
        let result = if !plausible {
            None
        } else if game.kind == OPP_PITCH {
            self.settle_pitch(slot, &game, inputs, end_step)
        } else {
            self.settle_poach(slot, &game, inputs, end_step)
        };
        if result.is_none() {
            self.game_reject(slot, G_BAD_INPUT);
        }
        self.send_company(slot);
    }

    fn settle_pitch(&mut self, slot: usize, g: &LiveGame, inputs: &[(u16, u8)], end_step: u16) -> Option<()> {
        let tick = self.tick;
        let sim = replay_pitch(g.seed, ceo().pitch.max_steps, ceo().pitch.physics.get(), inputs, end_step as u32)?;
        let grade = sim.grade();
        let r = &ceo().rewards;
        let co = self.co(slot);
        let rank = ceo().rank_of(co.rp) as usize;
        let mult = g.mult.max(1) as u32;
        let lp = scale(r.pitch.lp[rank][grade as usize] as i64, mult) as i32;
        let cash = boost(scale(r.pitch.cash[rank][grade as usize] as i64, mult), co.fx.income_pct);
        co.add_cash(cash as u64);
        co.add_rp(lp, tick);
        if grade > 0 { co.pitch_won += 1 } else { co.pitch_lost += 1 }
        self.send(slot, S_GAME_RESULT, |e| {
            e.u32(g.id).u8(g.kind).u8(grade).u32(cash as i32 as u32).u32(lp as u32).u16(0).u16(0).u16(0).u16(0);
        });
        self.tell_moved(slot);
        Some(())
    }

    fn settle_poach(&mut self, slot: usize, g: &LiveGame, inputs: &[(u16, u8)], end_step: u16) -> Option<()> {
        let sim = replay_poach(g.seed, ceo().poach.steps, ceo().poach.sim.get(), inputs, end_step as u32)?;
        let p = &ceo().rewards.poach;
        let mult = g.mult.max(1) as u32;
        let self_tick = self.tick;
        let co = self.co(slot);
        let rank = ceo().rank_of(co.rp) as usize;
        let fine = ((co.cash as i64 * p.lawsuit_fine_pct as i64 / 100).min(p.lawsuit_fine_max[rank] as i64) * sim.lawsuits as i64).min(co.cash as i64);
        let cash = -fine;
        let score = sim.interns as i32 + 3 * sim.devs as i32 - 2 * sim.lawsuits as i32;
        let stars = p.star_scores.iter().filter(|&&s| score >= s).count() as u8;
        let lp = scale(p.lp[rank][stars as usize] as i64, mult) as i32;
        co.cash -= fine as u64;
        co.add_rp(lp, self_tick);
        co.raids += 1;
        let tick = self.tick;
        let people = self.roll_people(slot, sim.interns, sim.devs);
        self.co(slot).take_hires(people, tick);
        self.send(slot, S_GAME_RESULT, |e| {
            e.u32(g.id).u8(g.kind).u8(stars).u32(cash as i32 as u32).u32(lp as u32);
            e.u16(sim.interns as u16).u16(sim.devs as u16).u16(sim.lawsuits as u16).u16(sim.max_combo as u16);
        });
        self.send_staff(slot);
        self.send_hq_stats(slot);
        self.tell_moved(slot);
        Some(())
    }

    pub(super) fn expire_games(&mut self) {
        let (tick, limit) = (self.tick, ceo().opportunities.finish_timeout_ticks);
        let mut expired = Vec::new();
        let mut live = std::mem::take(&mut self.live_games);
        live.sort_unstable();
        live.dedup();
        live.retain(|&slot| {
            let Some(co) = self.players[slot].as_mut().map(|p| &mut p.co) else { return false };
            let Some(g) = &co.game else { return false };
            if tick.wrapping_sub(g.start) <= limit {
                return true;
            }
            if g.kind == OPP_PITCH {
                co.pitch_lost += 1;
            }
            co.game = None;
            expired.push(slot);
            false
        });
        self.live_games = live;
        for slot in expired {
            self.send_company(slot);
        }
    }

    // ------------------------------------------------------------ typing duels

    fn decline(&mut self, slot: usize, id: u32, reason: u8) {
        self.send(slot, S_DUEL_DECLINED, |e| {
            e.u32(id).u8(reason);
        });
    }

    pub(super) fn on_duel_invite(&mut self, slot: usize, target: u32, stake: u64) {
        let d = &ceo().duel;
        if !self.co(slot).can_stake(stake) {
            return self.decline(slot, target, G_STAKE);
        }
        let Some(&t) = self.id_slot.get(&target).filter(|&&t| t != slot) else {
            return self.decline(slot, target, G_NOT_FOUND);
        };
        if self.dist2(slot, self.xs[t], self.ys[t]) > d.range * d.range {
            return self.decline(slot, target, G_TOO_FAR);
        }
        if self.co(slot).busy() || self.co(t).busy() {
            return self.decline(slot, target, G_BUSY);
        }
        let (me, until) = (self.ids[slot], self.tick + d.invite_ticks);
        self.co(slot).invited = Some((target, until, stake));
        let offers = &mut self.co(t).offers;
        offers.retain(|o| o.0 != me);
        if offers.len() >= MAX_OFFERS {
            offers.remove(0);
        }
        offers.push((me, until, stake));
        let (name, rp) = (self.names[slot].clone(), self.co(slot).rp);
        self.send(t, S_DUEL_OFFER, |e| {
            e.u32(me).str(&name).u8(ceo().rank_of(rp)).u32(rp).u64(stake);
        });
    }

    pub(super) fn on_duel_answer(&mut self, slot: usize, from: u32, accept: bool, stake: u64) {
        let (tick, me) = (self.tick, self.ids[slot]);
        let co = self.co(slot);
        let offered = co.offers.iter().any(|o| o.0 == from && o.1 >= tick);
        co.offers.retain(|o| o.0 != from);
        let Some(&f) = self.id_slot.get(&from) else {
            return self.decline(slot, from, G_NOT_FOUND);
        };
        let invited = self.co(f).invited.filter(|&(t, until, _)| t == me && until >= tick);
        let Some((_, _, theirs)) = invited.filter(|_| offered) else {
            return self.decline(slot, from, G_EXPIRED);
        };
        self.co(f).invited = None;
        if !accept {
            return self.decline(f, me, G_DECLINED);
        }
        let range = ceo().duel.range;
        let reason = if self.co(slot).busy() || self.co(f).busy() {
            G_BUSY
        } else if !self.co(slot).can_stake(stake) || !self.co(f).can_stake(theirs) {
            G_STAKE
        } else if self.dist2(slot, self.xs[f], self.ys[f]) > range * range {
            G_TOO_FAR
        } else {
            return self.offer_terms(f, slot, [theirs, stake]);
        };
        self.decline(slot, from, reason);
        self.decline(f, me, reason);
    }

    /// Both bets go to both players; nothing is charged until both confirm.
    fn offer_terms(&mut self, a: usize, b: usize, stakes: [u64; 2]) {
        let until = self.tick + ceo().duel.invite_ticks;
        let ids = [self.ids[a], self.ids[b]];
        self.pending_duels.push(PendingDuel { ids, stakes, ok: [false; 2], until });
        for (side, slot) in [(0, a), (1, b)] {
            let co = self.co(slot);
            co.terms = true;
            co.invited = None;
            co.offers.clear();
            self.send(slot, S_DUEL_TERMS, |e| {
                e.u32(ids[1 - side]).u64(stakes[side]).u64(stakes[1 - side]);
            });
        }
    }

    pub(super) fn on_duel_confirm(&mut self, slot: usize, ok: bool) {
        let me = self.ids[slot];
        let Some(i) = self.pending_duels.iter().position(|p| p.ids.contains(&me)) else { return };
        let side = (self.pending_duels[i].ids[1] == me) as usize;
        if !ok {
            return self.cancel_terms(i, G_DECLINED);
        }
        let p = &mut self.pending_duels[i];
        if p.ok[side] {
            return;
        }
        p.ok[side] = true;
        if !p.ok[1 - side] {
            return;
        }
        let p = self.pending_duels.swap_remove(i);
        let slots = p.ids.map(|id| self.id_slot.get(&id).copied());
        let [Some(a), Some(b)] = slots else { return };
        for s in [a, b] {
            self.co(s).terms = false;
        }
        let range = ceo().duel.range;
        let reason = if self.co(a).busy() || self.co(b).busy() {
            G_BUSY
        } else if !self.co(a).can_stake(p.stakes[0]) || !self.co(b).can_stake(p.stakes[1]) {
            G_STAKE
        } else if self.dist2(a, self.xs[b], self.ys[b]) > range * range {
            G_TOO_FAR
        } else {
            return self.start_duel(a, b, p.stakes);
        };
        self.decline(a, p.ids[1], reason);
        self.decline(b, p.ids[0], reason);
    }

    /// The terms are off (a back-out, a timeout or a player gone): both are told, nothing was charged.
    fn cancel_terms(&mut self, i: usize, reason: u8) {
        let p = self.pending_duels.swap_remove(i);
        for side in 0..2 {
            if let Some(&s) = self.id_slot.get(&p.ids[side]) {
                if self.players[s].is_some() {
                    self.co(s).terms = false;
                    self.decline(s, p.ids[1 - side], reason);
                }
            }
        }
    }

    fn start_duel(&mut self, a: usize, b: usize, stakes: [u64; 2]) {
        let d = &ceo().duel;
        let hot = [a, b].iter().any(|&s| self.in_hotspot(s));
        let mult = if hot { self.roll_mult() } else { 0 };
        self.co(a).cash -= stakes[0];
        self.co(b).cash -= stakes[1];
        let text = (0..d.passage_words).map(|_| d.words[self.rng.below(d.words.len() as u32) as usize].as_str()).collect::<Vec<_>>().join(" ");
        let start = self.tick + d.countdown_ticks;
        let m = DuelMatch { slots: [a, b], len: text.len() as u16, start, deadline: start + d.timeout_ticks, chars: [0; 2], last: [0; 2], stakes, mult };
        let idx = match self.duels.iter().position(Option::is_none) {
            Some(i) => {
                self.duels[i] = Some(m);
                i
            }
            None => {
                self.duels.push(Some(m));
                self.duels.len() - 1
            }
        };
        for (me, opp, side) in [(a, b, 0), (b, a, 1)] {
            let co = self.co(me);
            co.duel = Some(idx);
            co.invited = None;
            co.offers.clear();
            self.refresh_flags(me);
            let (id, name, rp) = (self.ids[opp], self.names[opp].clone(), self.co(opp).rp);
            let text = &text;
            self.send(me, S_DUEL_START, |e| {
                e.u32(id).str(&name).u8(ceo().rank_of(rp)).u32(rp).u16(d.countdown_ticks as u16).u16(d.timeout_ticks as u16).str(text);
                e.u64(stakes[side]).u64(stakes[1 - side]).u8(mult);
            });
            self.send_company(me);
        }
    }

    fn wpm(chars: u16, ticks: u32) -> u16 {
        (chars as u32 * 60 * TICK_HZ / 5 / ticks.max(TICK_HZ)) as u16
    }

    pub(super) fn on_duel_progress(&mut self, slot: usize, chars: u16) {
        let tick = self.tick;
        let Some(idx) = self.co(slot).duel else { return };
        let m = self.duels[idx].as_mut().unwrap();
        let side = (m.slots[1] == slot) as usize;
        if tick < m.start || (tick - m.last[side] < 4 && chars < m.len) {
            return;
        }
        let elapsed = tick - m.start;
        let max = (elapsed as u64 * ceo().duel.max_wpm as u64 * 5 / (60 * TICK_HZ as u64) + 5).min(m.len as u64) as u16;
        m.chars[side] = chars.min(max);
        m.last[side] = tick;
        let (opp, c) = (m.slots[1 - side], m.chars[side]);
        let done = c >= m.len;
        let wpm = Self::wpm(c, elapsed);
        self.send(opp, S_DUEL_OPP, |e| {
            e.u16(c).u16(wpm);
        });
        if done {
            self.end_duel(idx, Some(side), END_FINISHED);
        }
    }

    pub(super) fn on_duel_quit(&mut self, slot: usize) {
        if let Some(idx) = self.co(slot).duel {
            let side = (self.duels[idx].as_ref().unwrap().slots[1] == slot) as usize;
            self.end_duel(idx, Some(1 - side), END_FORFEIT);
        }
    }

    pub(super) fn tick_duels(&mut self) {
        let tick = self.tick;
        for idx in 0..self.duels.len() {
            if let Some(m) = &self.duels[idx] {
                if tick >= m.deadline {
                    let winner = match m.chars[0].cmp(&m.chars[1]) {
                        std::cmp::Ordering::Greater => Some(0),
                        std::cmp::Ordering::Less => Some(1),
                        std::cmp::Ordering::Equal => None,
                    };
                    self.end_duel(idx, winner, END_TIMEOUT);
                }
            }
        }
        while let Some(i) = self.pending_duels.iter().position(|p| tick > p.until) {
            self.cancel_terms(i, G_EXPIRED);
        }
    }

    fn end_duel(&mut self, idx: usize, winner: Option<usize>, reason: u8) {
        let m = self.duels[idx].take().unwrap();
        let r = &ceo().rewards.duel;
        let elapsed = self.tick.saturating_sub(m.start);
        let mut delta = [0i32; 2];
        if let Some(w) = winner {
            let (wrp, lrp) = (self.co(m.slots[w]).rp, self.co(m.slots[1 - w]).rp);
            let (gain, loss) = duel_lp(wrp, lrp, r);
            delta[w] = gain;
            delta[1 - w] = -loss;
        }
        let tick = self.tick;
        let mut cash = [0i64; 2];
        match winner {
            Some(w) => {
                let pot = m.stakes[0].saturating_add(m.stakes[1]);
                // a forfeit pays only the pot: otherwise two friends at Demo Day could bet, quit and mint cash
                let extra = if reason == END_FORFEIT { 0 } else { self.co(m.slots[w]).mint(pot.saturating_mul(m.mult.saturating_sub(1) as u64), tick) };
                let paid = pot.saturating_add(extra);
                self.co(m.slots[w]).add_cash(paid);
                cash[w] = paid as i64 - m.stakes[w] as i64;
                cash[1 - w] = -(m.stakes[1 - w] as i64);
            }
            None => {
                for side in 0..2 {
                    self.co(m.slots[side]).cash += m.stakes[side];
                }
            }
        }
        for side in 0..2 {
            let slot = m.slots[side];
            let wpm = Self::wpm(m.chars[side], elapsed);
            let co = self.co(slot);
            co.duel = None;
            co.add_rp(delta[side], tick);
            let result = match winner {
                Some(w) if w == side => {
                    co.duel_won += 1;
                    DUEL_WIN
                }
                Some(_) => {
                    co.duel_lost += 1;
                    DUEL_LOSE
                }
                None => DUEL_DRAW,
            };
            if reason == END_FINISHED || reason == END_TIMEOUT {
                co.best_wpm = co.best_wpm.max(wpm);
            }
            let (lp, won) = (delta[side], cash[side].clamp(i32::MIN as i64, i32::MAX as i64) as i32);
            self.send(slot, S_DUEL_END, |e| {
                e.u8(result).u32(lp as u32).u8(reason).u16(wpm).u32(won as u32).u8(m.mult);
            });
            self.send_company(slot);
            self.tell_moved(slot);
        }
    }

    /// Called before a player is removed: forfeit any duel, drop any game.
    pub(super) fn leave_games(&mut self, slot: usize) {
        if self.players[slot].is_none() {
            return;
        }
        self.on_duel_quit(slot);
        let me = self.ids[slot];
        if let Some(i) = self.pending_duels.iter().position(|p| p.ids.contains(&me)) {
            self.co(slot).terms = false;
            self.cancel_terms(i, G_NOT_FOUND);
        }
        let co = self.co(slot);
        co.game = None;
        co.invited = None;
    }

    // ------------------------------------------------------------ chat and inspect

    pub(super) fn on_chat(&mut self, slot: usize, text: String) {
        let c = &ceo().chat;
        let t = text.trim();
        if t.is_empty() || t.len() > c.max_bytes || t.chars().any(char::is_control) {
            return self.reject(slot, C_CHAT, R_BAD_INPUT);
        }
        if dev_cheats() && self.dev_command(slot, t) {
            return;
        }
        self.say(slot, C_CHAT, ceo().mask(t), true);
    }

    pub(super) fn on_emote(&mut self, slot: usize, meme: u8) {
        self.say(slot, C_EMOTE, format!("{EMOTE_MARK}{meme}"), true);
    }

    /// Chat, emotes and ride starts reach nearby players the same way; chat and emotes share one cooldown.
    fn say(&mut self, slot: usize, op: u8, text: String, cooled: bool) -> bool {
        let tick = self.tick;
        let p = self.players[slot].as_mut().unwrap();
        if (cooled && tick < p.chat_ready) || self.chat_idx[slot] != NONE {
            self.reject(slot, op, R_RATE);
            return false;
        }
        if cooled {
            p.chat_ready = tick + ceo().chat.cooldown_ticks;
        }
        self.chat_idx[slot] = self.chats.len() as u32;
        self.chat_slots.push(slot as u32);
        self.chats.push(text);
        true
    }

    pub(super) fn on_hq_set(&mut self, slot: usize, items: Vec<(u8, u8, u8)>) {
        let tick = self.tick;
        let co = self.co(slot);
        let why = if tick < co.hq_ready {
            R_RATE
        } else if !co.can_place(&items) {
            R_BAD_INPUT
        } else if {
            let seats = ceo().staff.base_seats.saturating_add(effects_of(&items).seats);
            seats < co.team() && seats < co.seats()
        } {
            R_SEATS
        } else {
            co.hq_ready = tick + HQ_EDIT_GAP;
            co.place(items, tick);
            self.send_energy(slot);
            self.send_staff(slot);
            return self.send_hq_stats(slot);
        };
        self.reject(slot, C_HQ_SET, why);
    }

    pub(super) fn on_buy(&mut self, slot: usize, kind: u8, item: u8) {
        let shop = &ceo().shop;
        let tick = self.tick;
        let co = self.co(slot);
        let rank = ceo().rank_of(co.rp);
        let (price, min_rank, sale) = match kind {
            SHOP_FURNITURE => shop.items.get(item as usize).map(|i| (i.price, i.min_rank, i.sale)),
            SHOP_CONSUMABLE => shop.consumables.get(item as usize).map(|c| (c.price, c.min_rank, true)),
            _ => None,
        }
        .unwrap_or((0, 0, false));
        let list = if kind == SHOP_FURNITURE { &mut co.owned } else { &mut co.held };
        let status = if !sale {
            BUY_INVALID
        } else if tick < co.buy_ready {
            BUY_COOLDOWN
        } else if rank < min_rank {
            BUY_RANK
        } else if co.cash < price {
            BUY_FUNDS
        } else if list.get(item as usize) == Some(&u8::MAX) {
            BUY_MAX
        } else {
            if list.len() <= item as usize {
                list.resize(item as usize + 1, 0);
            }
            list[item as usize] += 1;
            co.cash -= price;
            BUY_OK
        };
        co.buy_ready = tick + BUY_GAP;
        let cash = co.cash;
        self.send(slot, S_BUY, |e| {
            e.u8(status).u8(kind).u8(item).u64(cash);
        });
        if status == BUY_OK {
            self.send_owned(slot);
            self.send_company(slot);
        }
    }

    /// Rolls the people a raid caught: each intern or dev gets a tier from this rank's odds, then their own cost and income.
    fn roll_people(&mut self, slot: usize, interns: u32, devs: u32) -> Vec<Person> {
        let st = &ceo().staff;
        let cap = ceo().poach.max_hires;
        let devs = devs.min(cap);
        let interns = interns.min(cap - devs);
        let rank = ceo().rank_of(self.co(slot).rp) as usize;
        let mut out = Vec::with_capacity((interns + devs) as usize);
        for (n, odds) in [(devs, &st.dev_odds[rank]), (interns, &st.intern_odds[rank])] {
            for _ in 0..n {
                let total: u64 = odds.iter().map(|&w| w as u64).sum();
                let mut roll = self.game_rng.next_u64() % total;
                let tier = odds.iter().position(|&w| {
                    let hit = roll < w as u64;
                    roll = roll.saturating_sub(w as u64);
                    hit
                }).unwrap_or(0);
                let t = &st.tiers[tier];
                let mut pick = |[lo, hi]: [u64; 2]| (lo + self.game_rng.next_u64() % (hi - lo + 1)).min(u32::MAX as u64) as u32;
                let (cost, income) = (pick(t.hire_cost), pick(t.income_per_min));
                let co = self.co(slot);
                let id = co.next_person;
                co.next_person = co.next_person.wrapping_add(1);
                out.push(Person { id, tier: tier as u8, cost, income });
            }
        }
        out
    }

    pub(super) fn on_staff(&mut self, slot: usize, action: u8, ids: Vec<u16>) {
        let tick = self.tick;
        let co = self.co(slot);
        if tick < co.staff_ready {
            return self.reject(slot, C_STAFF, R_RATE);
        }
        co.staff_ready = tick + STAFF_GAP;
        co.settle_made(tick);
        match action {
            STAFF_FIRE => {
                let gone: u64 = co.staff.iter().filter(|p| ids.contains(&p.id)).map(|p| p.income as u64).sum();
                co.staff.retain(|p| !ids.contains(&p.id));
                co.staff_income = co.staff_income.saturating_sub(gone);
            }
            STAFF_HIRE => {
                for id in ids {
                    let Some(i) = co.pending.iter().position(|p| p.id == id) else { continue };
                    if co.can_seat(&co.pending[i]) {
                        let p = co.pending.remove(i);
                        co.seat(p);
                    }
                }
            }
            STAFF_GHOST => co.pending.retain(|p| !ids.contains(&p.id)),
            _ => return self.reject(slot, C_STAFF, R_BAD_INPUT),
        }
        co.hires = co.team().min(u16::MAX as u32) as u16;
        self.send_staff(slot);
        self.send_hq_stats(slot);
        self.send_company(slot);
    }

    /// The owner's team and waiting hires, in pieces of at most STAFF_PIECE people.
    pub(super) fn send_staff(&mut self, slot: usize) {
        let co = self.co(slot);
        let seats = co.seats().min(u16::MAX as u32) as u16;
        let lists = [co.staff.clone(), co.pending.clone()];
        let mut pieces: Vec<(u8, &[Person])> = Vec::new();
        for (l, people) in lists.iter().enumerate() {
            pieces.extend(people.chunks(STAFF_PIECE).map(|c| (l as u8, c)));
        }
        if pieces.is_empty() {
            pieces.push((0, &[]));
        }
        let last = pieces.len() - 1;
        for (k, (list, people)) in pieces.into_iter().enumerate() {
            let flags = (k == 0) as u8 | ((k == last) as u8) << 1;
            self.send(slot, S_STAFF, |e| {
                e.u8(flags).u16(seats).u8(list).u16(people.len() as u16);
                for p in people {
                    e.u16(p.id).u8(p.tier).u32(p.cost).u32(p.income);
                }
            });
        }
    }

    pub(super) fn on_ride_start(&mut self, slot: usize, vehicle: u8, x: f32, y: f32) {
        let tick = self.tick;
        let on_map = |v: f32| v.is_finite() && (0.0..=WORLD).contains(&v);
        if self.co(slot).rented != Some(vehicle) || !on_map(x) || !on_map(y) {
            return self.reject(slot, C_RIDE_START, R_BAD_INPUT);
        }
        let mut hex = format!("{vehicle:02x}");
        for v in [self.xs[slot], self.ys[slot], x, y] {
            hex.push_str(&format!("{:08x}", v.to_bits()));
        }
        hex.push_str(&format!("{tick:08x}"));
        if self.say(slot, C_RIDE_START, format!("{RIDE_MARK}{hex}"), false) {
            // repeated until the rider's client says the ride is over (C_RIDE_END), at most RIDE_CAP
            let until = tick + RIDE_CAP;
            let id = self.ids[slot];
            let co = self.co(slot);
            co.rented = None;
            co.ride = Some((hex, until));
            if !self.riders.contains(&id) {
                self.riders.push(id);
            }
        }
    }

    /// The rider's own ride is over: stop repeating it (no reply).
    pub(super) fn on_ride_end(&mut self, slot: usize) {
        self.co(slot).ride = None;
    }

    /// Repeat each running ride to whoever is near the rider now, through the same chat path as its start.
    pub(super) fn tick_rides(&mut self) {
        let tick = self.tick;
        if self.riders.is_empty() || tick % RIDE_REPEAT != 0 {
            return;
        }
        let mut riders = std::mem::take(&mut self.riders);
        riders.retain(|id| {
            let Some(&slot) = self.id_slot.get(id) else { return false };
            let Some((hex, until)) = self.players[slot].as_ref().and_then(|p| p.co.ride.clone()) else { return false };
            if tick >= until {
                self.co(slot).ride = None;
                return false;
            }
            if self.chat_idx[slot] == NONE {
                self.say(slot, C_RIDE_START, format!("{RIDE_MARK}{hex}"), false);
            }
            true
        });
        self.riders = riders;
    }

    pub(super) fn on_use_item(&mut self, slot: usize, item: u8) {
        let tick = self.tick;
        let co = self.co(slot);
        let c = ceo().consumables_get(item);
        let why = if tick < co.buy_ready { R_RATE } else { R_BAD_INPUT };
        let Some(c) = c.filter(|_| tick >= co.buy_ready && co.held.get(item as usize).copied().unwrap_or(0) > 0) else {
            return self.reject(slot, C_USE_ITEM, why);
        };
        co.buy_ready = tick + BUY_GAP;
        co.held[item as usize] -= 1;
        co.energy.gain(c.energy, tick);
        co.cash = co.cash.saturating_add(c.cash);
        self.send_owned(slot);
        self.send_energy(slot);
        self.send_company(slot);
    }

    pub(super) fn on_hq_collect(&mut self, slot: usize, take: bool) {
        let tick = self.tick;
        let co = self.co(slot);
        if tick < co.collect_ready {
            return self.reject(slot, C_HQ_COLLECT, R_RATE);
        }
        co.collect_ready = tick + COLLECT_GAP;
        co.settle_made(tick);
        if take {
            let cash = co.made_cash / TICKS_PER_MIN;
            let energy = co.made_energy / TICKS_PER_HOUR;
            co.made_cash -= cash * TICKS_PER_MIN;
            co.made_energy -= energy * TICKS_PER_HOUR;
            co.cash = co.cash.saturating_add(cash);
            co.energy.gain(energy.min(u32::MAX as u64) as u32, tick);
            self.send_energy(slot);
            self.send_company(slot);
        }
        self.send_hq_stats(slot);
    }

    fn send_hq_stats(&mut self, slot: usize) {
        let co = self.co(slot);
        let (fx, ipm, cash, energy) = (co.fx, co.income_per_min(), co.made_cash / TICKS_PER_MIN, co.made_energy / TICKS_PER_HOUR);
        self.send(slot, S_HQ_STATS, |e| {
            e.u64(ipm).u32(fx.energy_per_hour).u32(fx.energy_max).u16(fx.regen_pct.min(u16::MAX as u32) as u16);
            e.u16(fx.income_pct.min(ceo().shop.income_pct_cap).min(u16::MAX as u32) as u16).u64(cash).u32(energy.min(u32::MAX as u64) as u32);
        });
    }

    fn send_owned(&mut self, slot: usize) {
        let co = self.co(slot);
        let (owned, held) = (co.owned.clone(), co.held.clone());
        self.send(slot, S_OWNED, |e| {
            for list in [owned, held] {
                e.u8(list.len() as u8);
                for n in list {
                    e.u8(n);
                }
            }
        });
    }

    pub(super) fn on_hq_visit(&mut self, slot: usize, id: u32) {
        let tick = self.tick;
        if tick < self.co(slot).visit_ready {
            return self.reject(slot, C_HQ_VISIT, R_RATE);
        }
        self.co(slot).visit_ready = tick + HQ_VISIT_GAP;
        let Some(&t) = self.id_slot.get(&id) else {
            return self.game_reject(slot, G_NOT_FOUND);
        };
        if t == slot {
            self.send_owned(slot);
            self.send_staff(slot);
            let tick = self.tick;
            self.co(slot).settle_made(tick);
            self.send_hq_stats(slot);
        }
        self.send_layout(slot, t);
    }

    fn send_layout(&mut self, to: usize, of: usize) {
        let (id, name) = (self.ids[of], self.names[of].clone());
        let co = &self.players[of].as_ref().unwrap().co;
        let (room, hq) = (ceo().rank_of(co.rp), co.hq.clone());
        self.send(to, S_HQ_LAYOUT, |e| {
            e.u32(id).str(&name).u8(room).u8(hq.len() as u8);
            for (item, x, y) in hq {
                e.u8(item).u8(x).u8(y);
            }
        });
    }

    /// A rank change moved the player to another room: their new HQ (layout, seats, stats) goes to them at once.
    pub(super) fn tell_moved(&mut self, slot: usize) {
        if !std::mem::take(&mut self.co(slot).moved) {
            return;
        }
        self.send_company(slot);
        self.send_layout(slot, slot);
        self.send_staff(slot);
        self.send_hq_stats(slot);
        self.send_energy(slot);
    }

    #[cfg(feature = "cheats")]
    /// Local testing only (DEV_CHEATS=1): "/lp 500", "/cash 1000" ($1K units), "/tp x y", "/energy value [max regen_secs]", "/hire interns devs".
    fn dev_command(&mut self, slot: usize, t: &str) -> bool {
        let mut it = t.split_whitespace();
        let cmd = it.next().unwrap_or("");
        let mut num = || it.next().and_then(|n| n.parse::<i64>().ok()).unwrap_or(0);
        match cmd {
            "/lp" => {
                let tick = self.tick;
                self.co(slot).add_rp(num() as i32, tick);
                self.tell_moved(slot);
            }
            "/cash" => self.co(slot).add_cash(num().max(0) as u64),
            "/tp" => {
                let (x, y) = (num().clamp(0, WORLD as i64) as f32, num().clamp(0, WORLD as i64) as f32);
                (self.xs[slot], self.ys[slot]) = (x, y);
            }
            "/hire" => {
                let (i, d) = (num().clamp(0, 500) as u16, num().clamp(0, 500) as u16);
                let tick = self.tick;
                let people = self.roll_people(slot, i as u32, d as u32);
                self.co(slot).take_hires(people, tick);
                self.send_staff(slot);
            }
            "/energy" => {
                let tick = self.tick;
                let value = num().clamp(0, 10_000) as u32;
                let e = &mut self.co(slot).energy;
                let (max, regen) = (num(), num());
                if max > 0 && regen > 0 {
                    e.set_stats(max.min(10_000) as u32, (regen.min(3600) as u32) * TICK_HZ, tick);
                }
                e.settle(tick);
                e.value = value.min(e.max);
                self.send_energy(slot);
            }
            _ => return false,
        }
        self.send_company(slot);
        true
    }

    #[cfg(not(feature = "cheats"))]
    fn dev_command(&mut self, _slot: usize, _t: &str) -> bool {
        false
    }

    pub(super) fn on_inspect(&mut self, slot: usize, id: u32) {
        let Some(&t) = self.id_slot.get(&id) else {
            return self.game_reject(slot, G_NOT_FOUND);
        };
        if self.dist2(slot, self.xs[t], self.ys[t]) > INSPECT_RANGE * INSPECT_RANGE {
            return self.game_reject(slot, G_TOO_FAR);
        }
        let name = self.names[t].clone();
        let co = &self.players[t].as_ref().unwrap().co;
        let (rp, earned) = (co.rp, co.earned);
        let rec = [co.pitch_won, co.pitch_lost, co.raids, co.hires, co.duel_won, co.duel_lost, co.best_wpm];
        self.send(slot, S_INSPECT_CARD, |e| {
            e.u32(id).str(&name).u8(ceo().rank_of(rp)).u32(rp).u64(earned);
            for v in rec {
                e.u16(v);
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net::{ConnShared, Outbox};
    use std::sync::atomic::AtomicBool;
    use std::sync::Mutex;

    fn world(map: TerrainMap, names: &[&str]) -> World {
        let mut w = World::new(1, map);
        for (i, n) in names.iter().enumerate() {
            let peer = Peer::Tcp(Arc::new(ConnShared { out: Mutex::new(Outbox::default()), kill: AtomicBool::new(false) }));
            w.add_player(i as u32 + 1, peer, n);
        }
        w
    }

    #[test]
    fn beating_a_player_at_zero_lp_pays_no_lp() {
        let r = &ceo().rewards.duel;
        assert_eq!(duel_lp(900, 0, r), (0, 0));
        assert_eq!(duel_lp(0, 0, r), (0, 0));
        let mut r = r.clone();
        (r.base, r.lp_per_point, r.min, r.max) = (25, 100, 10, 60);
        for (pct, lrp, want) in [(100, 0, (0, 0)), (100, 5, (5, 5)), (100, 9, (9, 9)), (50, 0, (1, 0)), (50, 5, (11, 5)), (0, 0, (16, 0))] {
            r.loss_pct = pct;
            assert_eq!(duel_lp(900, lrp, &r), want, "pct {pct} lrp {lrp}");
        }
        for lrp in [0u32, 1, 5, 9, 10, 100, 4500, u32::MAX] {
            for pct in [0, 50, 100] {
                r.loss_pct = pct;
                let (gain, loss) = duel_lp(0, lrp, &r);
                assert!(gain >= 0 && loss >= 0 && loss as i64 <= lrp as i64, "lrp {lrp} pct {pct}");
            }
        }
    }

    #[test]
    fn emotes_ride_the_chat_path_and_players_cannot_fake_them() {
        let mut w = world(TerrainMap::open(), &["Alice"]);
        w.on_chat(0, format!("{EMOTE_MARK}3"));
        assert!(w.chats.is_empty());
        w.on_emote(0, 3);
        assert_eq!(w.chats, vec![format!("{EMOTE_MARK}3")]);
        assert_eq!(w.chat_slots, vec![0]);
        w.on_emote(0, 4);
        assert_eq!(w.chats.len(), 1, "same cooldown as chat");
    }

    #[test]
    fn hq_layouts_are_bounded_by_the_room_and_visible_to_visitors() {
        let mut w = world(TerrainMap::open(), &["Alice", "Bob"]);
        w.co(0).owned = vec![0, 1, 1];
        w.on_hq_set(0, vec![(1, 7, 5), (2, 0, 0)]);
        assert_eq!(w.co(0).hq.len(), 2);
        w.tick += HQ_EDIT_GAP;
        w.on_hq_set(0, vec![(1, 8, 0)]);
        assert_eq!(w.co(0).hq.len(), 2, "basement is 8 tiles wide");
        w.views[1].events.clear();
        w.on_hq_visit(1, 1);
        let mut found = false;
        for_each_frame(&w.views[1].events, |op, p| {
            if op == S_HQ_LAYOUT {
                found = true;
                assert_eq!(&p[p.len() - 8..], &[0, 2, 1, 7, 5, 2, 0, 0][..], "room 0, two items");
            }
            true
        })
        .unwrap();
        assert!(found);
    }

    #[test]
    fn furniture_is_bought_with_rank_and_cash_and_placed_up_to_free_plus_bought() {
        let mut w = world(TerrainMap::open(), &["Alice"]);
        let shop = &ceo().shop.items;
        let (i, it) = shop.iter().enumerate().find(|(_, it)| it.min_rank == 0 && it.price > 0).unwrap();
        let placed = |n: usize| vec![(i as u8, 0, 0); n];
        w.on_hq_set(0, placed(it.free[0] as usize + 1));
        assert!(w.co(0).hq.is_empty(), "one more than the free ones needs a purchase");

        w.on_buy(0, SHOP_FURNITURE, i as u8);
        assert!(w.co(0).owned.is_empty(), "no cash");
        w.co(0).add_cash(it.price);
        w.tick += BUY_GAP;
        w.on_buy(0, SHOP_FURNITURE, i as u8);
        assert_eq!((w.co(0).cash, w.co(0).owned[i]), (0, 1));
        w.tick += HQ_EDIT_GAP;
        w.on_hq_set(0, placed(it.free[0] as usize + 1));
        assert_eq!(w.co(0).hq.len(), it.free[0] as usize + 1);

        let (j, top) = shop.iter().enumerate().find(|(_, it)| it.min_rank > 0).unwrap();
        w.co(0).add_cash(top.price);
        w.tick += BUY_GAP;
        w.on_buy(0, SHOP_FURNITURE, j as u8);
        assert_eq!(w.co(0).owned.get(j).copied().unwrap_or(0), 0, "rank too low");
    }

    #[test]
    fn an_expired_duel_offer_cannot_be_accepted() {
        let mut w = world(TerrainMap::open(), &["Alice", "Bob"]);
        (w.xs[1], w.ys[1]) = (w.xs[0] + 10.0, w.ys[0]);
        let (a, b) = (w.ids[0], w.ids[1]);
        w.on_duel_invite(0, b, 0);
        assert_eq!(w.co(1).offers.len(), 1);
        w.tick += ceo().duel.invite_ticks + 1;
        w.tick_duels();
        assert_eq!(w.co(1).offers.len(), 1, "no per-player sweep: the stale offer is still listed");
        w.on_duel_answer(1, a, true, 0);
        assert!(w.pending_duels.is_empty() && w.co(0).duel.is_none() && w.co(1).duel.is_none(), "but it can't be accepted");
        assert!(w.co(1).offers.is_empty(), "answering clears it");
        w.on_duel_invite(0, b, 0);
        w.on_duel_answer(1, a, true, 0);
        assert_eq!(w.pending_duels.len(), 1, "a fresh offer still works");
    }

    #[test]
    fn duel_stakes_go_to_the_winner_and_demo_day_minting_is_capped() {
        let mut w = world(TerrainMap::open(), &["Alice", "Bob"]);
        (w.xs[1], w.ys[1]) = (w.xs[0] + 10.0, w.ys[0]);
        let (a, b) = (w.ids[0], w.ids[1]);
        w.co(0).add_cash(100);
        w.co(1).add_cash(100);
        w.on_duel_invite(0, b, 101);
        assert!(w.co(0).invited.is_none(), "can't bet more than your cash");
        w.on_duel_invite(0, b, 30);
        w.on_duel_answer(1, a, true, 10);
        assert_eq!((w.co(0).cash, w.co(1).cash), (100, 100), "nothing is charged before both confirm");
        w.on_duel_confirm(1, true);
        w.on_duel_confirm(1, true);
        assert!(w.co(0).duel.is_none(), "one side confirming (twice) is not enough");
        w.on_duel_confirm(0, true);
        assert_eq!((w.co(0).cash, w.co(1).cash), (70, 90), "stakes are taken once, at the start");
        w.on_duel_confirm(0, true);
        assert_eq!((w.co(0).cash, w.co(1).cash), (70, 90), "a stale confirm does nothing");
        let idx = w.co(0).duel.unwrap();
        w.duels[idx].as_mut().unwrap().mult = 3;
        w.end_duel(idx, Some(1), END_FINISHED);
        let cap = ceo().rewards.duel.mint_cap;
        assert_eq!(w.co(1).cash, 90 + 40 + 80.min(cap), "pot 40, plus 2 x 40 minted at 3x, capped");
        assert_eq!(w.co(0).cash, 70);

        w.on_duel_invite(0, b, 20);
        w.on_duel_answer(1, a, true, 5);
        w.on_duel_confirm(0, true);
        w.on_duel_confirm(1, true);
        let idx = w.co(0).duel.unwrap();
        let before = (w.co(0).cash, w.co(1).cash);
        w.end_duel(idx, None, END_TIMEOUT);
        assert_eq!((w.co(0).cash, w.co(1).cash), (before.0 + 20, before.1 + 5), "a draw refunds");

        w.on_duel_invite(0, b, 20);
        w.on_duel_answer(1, a, true, 20);
        w.on_duel_confirm(0, true);
        w.on_duel_confirm(1, true);
        let idx = w.co(0).duel.unwrap();
        w.duels[idx].as_mut().unwrap().mult = 3;
        let before = (w.co(0).cash, w.co(1).cash);
        w.on_duel_quit(1);
        assert_eq!((w.co(0).cash, w.co(1).cash), (before.0 + 40, before.1), "a forfeit at Demo Day pays the pot only: no minted cash");
    }

    #[test]
    fn a_lowball_bet_can_be_refused_before_anything_is_charged() {
        let mut w = world(TerrainMap::open(), &["Alice", "Bob"]);
        (w.xs[1], w.ys[1]) = (w.xs[0] + 10.0, w.ys[0]);
        let (a, b) = (w.ids[0], w.ids[1]);
        w.co(0).add_cash(100);
        w.co(1).add_cash(100);
        w.on_duel_invite(0, b, 50);
        w.on_duel_answer(1, a, true, 1);
        assert!(w.co(0).busy() && w.co(1).busy(), "both wait on the terms");
        w.on_duel_confirm(1, true);
        w.on_duel_confirm(0, false);
        assert!(w.pending_duels.is_empty() && !w.co(0).busy() && !w.co(1).busy());
        assert_eq!((w.co(0).cash, w.co(1).cash), (100, 100), "backing out costs nothing");
        w.on_duel_confirm(1, true);
        assert!(w.co(0).duel.is_none() && w.co(1).duel.is_none(), "a stale confirm starts nothing");

        // the terms run out if nobody confirms
        w.on_duel_invite(0, b, 10);
        w.on_duel_answer(1, a, true, 10);
        w.tick += ceo().duel.invite_ticks + 1;
        w.tick_duels();
        assert!(w.pending_duels.is_empty() && !w.co(0).busy());
    }

    #[test]
    fn a_new_hq_works_as_its_rooms_starter_set_until_edited() {
        let mut w = world(TerrainMap::open(), &["Alice"]);
        w.players[0].as_mut().unwrap().use_total = 99;
        let basement = starter_effects(0);
        assert_eq!(w.co(0).fx.seats, basement.seats);
        assert_eq!(w.co(0).seats(), ceo().staff.base_seats + basement.seats);

        // ranking up into the next room settles first, then takes that room's starter set
        w.co(0).fx.income_per_min = 7;
        w.tick = 1200;
        let next = ceo().ranks[1].min_rp as i32;
        let tick = w.tick;
        w.co(0).add_rp(next, tick);
        assert_eq!(w.co(0).made_cash, 7 * 1200, "a minute at the old rate, settled before the change");
        assert_eq!(w.co(0).fx.seats, starter_effects(1).seats);

        // more staff than seats: nobody is deleted, new hires wait
        let over = w.co(0).seats() as u16 + 3;
        w.co(0).staff = (0..over).map(|i| person(i, 1, 1)).collect();
        w.co(0).add_cash(1_000);
        w.co(0).take_hires(vec![person(500, 1, 1), person(501, 1, 1)], tick);
        assert_eq!((w.co(0).staff.len() as u16, w.co(0).pending.len()), (over, 2));
        assert!(!w.co(0).can_seat(&person(502, 1, 1)));
        assert_eq!(w.players[0].as_ref().unwrap().use_total, 99);
    }

    fn person(id: u16, cost: u32, income: u32) -> Person {
        Person { id, tier: 0, cost, income }
    }

    #[test]
    fn raids_roll_people_within_their_tier_and_the_cap() {
        let mut w = world(TerrainMap::open(), &["Alice"]);
        let people = w.roll_people(0, 500, 500);
        assert_eq!(people.len() as u32, ceo().poach.max_hires);
        let st = &ceo().staff;
        for p in &people {
            let t = &st.tiers[p.tier as usize];
            assert!((t.hire_cost[0]..=t.hire_cost[1]).contains(&(p.cost as u64)) && (t.income_per_min[0]..=t.income_per_min[1]).contains(&(p.income as u64)));
            assert!(st.dev_odds[0][p.tier as usize] > 0 || st.intern_odds[0][p.tier as usize] > 0, "only tiers this rank can roll");
        }
        let mut ids: Vec<u16> = people.iter().map(|p| p.id).collect();
        ids.dedup();
        assert_eq!(ids.len(), people.len(), "every person has their own id");
    }

    #[test]
    fn people_are_hired_fired_and_ghosted_by_id() {
        let mut w = world(TerrainMap::open(), &["Alice"]);
        let seats = w.co(0).seats();
        assert!(seats >= 2);
        w.co(0).add_cash(100);
        let crowd: Vec<Person> = (0..seats as u16 + 2).map(|i| person(i, 10, 1 + i as u32)).collect();
        w.co(0).take_hires(crowd, 0);
        assert_eq!((w.co(0).team(), w.co(0).pending.len() as u32, w.co(0).cash), (0, seats + 2, 100), "a raid hires nobody and charges nothing by itself");
        let best: Vec<u16> = w.co(0).pending.iter().take(seats as usize).map(|p| p.id).collect();
        w.on_staff(0, STAFF_HIRE, best);
        assert_eq!(w.co(0).team(), seats);
        assert_eq!(w.co(0).pending.len(), 2);
        assert!(w.co(0).staff.iter().all(|p| p.income as u16 > 2), "best earners listed first");
        assert_eq!(w.co(0).cash, 100 - 10 * seats as u64);
        w.tick += STAFF_GAP;
        let sum: u64 = w.co(0).staff.iter().map(|p| p.income as u64).sum();
        assert_eq!(w.co(0).staff_income, sum);

        let fired = w.co(0).staff[0].id;
        w.on_staff(0, STAFF_FIRE, vec![fired]);
        assert!(w.co(0).staff.iter().all(|p| p.id != fired) && w.co(0).team() == seats - 1);
        let waiting = w.co(0).pending[0].id;
        w.tick += STAFF_GAP;
        w.on_staff(0, STAFF_HIRE, vec![waiting]);
        assert!(w.co(0).staff.iter().any(|p| p.id == waiting) && w.co(0).pending.len() == 1);
        w.tick += STAFF_GAP;
        let other = w.co(0).pending[0].id;
        w.on_staff(0, STAFF_HIRE, vec![other]);
        assert_eq!(w.co(0).pending.len(), 1, "no free desk: still waiting");
        w.tick += STAFF_GAP;
        w.on_staff(0, STAFF_GHOST, vec![other]);
        assert!(w.co(0).pending.is_empty());
        w.tick += STAFF_GAP;
        w.on_staff(0, STAFF_FIRE, vec![fired]);
        assert_eq!(w.co(0).team(), seats, "a stale id does nothing");
    }

    #[test]
    fn a_big_team_is_sent_in_pieces() {
        let mut w = world(TerrainMap::open(), &["Alice"]);
        w.co(0).pending = (0..140).map(|i| person(i, 1, 1)).collect();
        w.views[0].events.clear();
        w.send_staff(0);
        let mut n = 0;
        for_each_frame(&w.views[0].events, |op, p| {
            if op == S_STAFF {
                assert!(p.len() + 3 <= tide::udp::REL_MAX);
                n += u16::from_le_bytes([p[4], p[5]]) as usize;
            }
            true
        })
        .unwrap();
        assert_eq!(n, 140);
    }

    #[test]
    fn furniture_cash_bonus_is_capped() {
        let cap = ceo().shop.income_pct_cap;
        assert_eq!(boost(1000, cap + 500), 1000 * (100 + cap as i64) / 100, "stacked bonuses stop at the cap");
        assert_eq!(boost(1000, 3), 1030);
        assert_eq!(boost(-50, 900), -50, "losses are never boosted");
        assert_eq!(boost(i64::MAX, cap), i64::MAX / 100, "saturating");
    }

    #[test]
    fn ranking_up_keeps_the_arrangement_and_a_shrinking_room_falls_back() {
        let mut w = world(TerrainMap::open(), &["Alice"]);
        w.players[0].as_mut().unwrap().use_total = 7;
        let shop = &ceo().shop.items;
        let duo = shop.iter().position(|i| i.id == "desk_duo").unwrap();
        let free_desks = |room: usize| -> Vec<(u8, u8, u8)> {
            shop.iter().enumerate().filter(|(_, i)| i.effects.seats > 0)
                .flat_map(|(k, i)| std::iter::repeat((k as u8, 0, 0)).take(i.free[room] as usize)).collect()
        };
        w.co(0).add_cash(1_000);
        w.on_buy(0, SHOP_FURNITURE, duo as u8);
        let mut mine = free_desks(0);
        mine.push((duo as u8, 4, 3));
        w.on_hq_set(0, mine.clone());
        assert_eq!(w.co(0).hq, mine);
        let seats = w.co(0).seats();
        w.co(0).staff = (0..seats as u16).map(|i| person(i, 1, 1)).collect();
        w.co(0).staff_income = seats as u64;

        let tick = w.tick + 1200;
        w.tick = tick;
        let made = w.co(0).income_per_min() * 1200;
        w.co(0).add_rp(ceo().ranks[1].min_rp as i32, tick);
        w.tell_moved(0);
        assert_eq!(w.co(0).made_cash, made, "a minute at the old rate, settled first");
        assert!(w.co(0).hq_custom && w.co(0).hq == mine, "the arrangement is kept");
        assert_eq!(w.co(0).seats(), seats);

        let mut more = mine.clone();
        more.extend(free_desks(1).into_iter().take(1).map(|(k, _, _)| (k, 6, 6)));
        w.tick += HQ_EDIT_GAP;
        w.on_hq_set(0, more.clone());
        assert_eq!(w.co(0).hq, more, "the new room's freebies can be added");

        w.co(0).staff.extend((100..104).map(|i| person(i, 1, 1)));
        let team = w.co(0).team();
        let fewer: Vec<_> = more[..more.len() - 1].to_vec();
        w.tick += HQ_EDIT_GAP;
        w.on_hq_set(0, fewer);
        assert_eq!(w.co(0).hq, more, "fewer seats than both the team and now is refused");
        assert!(w.co(0).seats() < team);
        let mut one_more = more.clone();
        one_more.push((duo as u8, 2, 5));
        w.co(0).owned[duo] += 1;
        w.tick += HQ_EDIT_GAP;
        w.on_hq_set(0, one_more.clone());
        assert_eq!(w.co(0).hq, one_more, "an over-full team can still add desks one by one");

        let (cw, ch) = HQ_ROOMS[1];
        let mut far = one_more.clone();
        far.push((duo as u8, cw - 1, ch - 1));
        w.co(0).owned[duo] += 1;
        w.tick += HQ_EDIT_GAP;
        w.on_hq_set(0, far);
        let tick = w.tick;
        w.co(0).add_rp(-(ceo().ranks[1].min_rp as i32), tick);
        w.tell_moved(0);
        assert!(!w.co(0).hq_custom && w.co(0).hq.is_empty(), "a smaller room that can't hold it gets its starter set");
        assert_eq!(w.co(0).fx.seats, starter_effects(0).seats);
        assert_eq!(w.players[0].as_ref().unwrap().use_total, 7);
    }

    #[test]
    fn a_started_ride_reaches_nearby_players_and_is_repeated_while_it_lasts() {
        let mut w = world(TerrainMap::open(), &["Alice", "Bob"]);
        w.on_ride_start(0, 0, 100.0, 100.0);
        assert!(w.chats.is_empty(), "no rental, no ride");
        w.co(0).add_cash(10_000);
        w.on_rent(0, 0);
        w.on_ride_start(0, 0, 100.0, 200.0);
        let hex = w.co(0).ride.clone().unwrap().0;
        assert_eq!(w.chats, vec![format!("{RIDE_MARK}{hex}")]);
        assert_eq!(hex.len(), 42);
        assert!(hex.bytes().all(|b| b.is_ascii_hexdigit()));
        w.on_chat(1, format!("{RIDE_MARK}{hex}"));
        assert_eq!(w.chats.len(), 1, "players can't fake a ride");
        w.chats.clear();
        w.chat_slots.clear();
        w.chat_idx[0] = NONE;
        w.tick = RIDE_REPEAT * 10;
        w.tick_rides();
        assert_eq!(w.chats, vec![format!("{RIDE_MARK}{hex}")], "repeated for players who come into view");
        w.chats.clear();
        w.chat_idx[0] = NONE;
        w.on_ride_end(0);
        w.tick += RIDE_REPEAT;
        w.tick_rides();
        assert!(w.chats.is_empty() && w.riders.is_empty() && w.co(0).ride.is_none(), "stops when the rider says the ride is over");
    }

    #[test]
    fn rentals_unlock_a_layer_until_the_player_is_back_on_a_free_one() {
        let map = TerrainMap::from_cells(vec![0b0111; 400 * 400]).with_layers(0b0001, 0b0001);
        let mut w = world(map, &["Alice"]);
        let r = &ceo().rides;
        let (v, jet) = r.vehicles.iter().enumerate().find(|(_, v)| v.mode == "fly" && v.fare > 0).unwrap();
        let (v, air) = (v as u8, r.fly_layer);

        w.on_layer(0, air);
        assert_eq!(w.layers[0], 0, "locked without a rental");
        w.on_rent(0, v);
        assert_eq!(w.co(0).unlocked, 0, "no cash");

        w.co(0).add_cash(1000);
        w.tick += r.cooldown_ticks;
        w.on_rent(0, v);
        assert_eq!(w.co(0).cash, 1000 - jet.fare, "any rank can rent any vehicle");
        w.on_layer(0, air);
        assert_eq!(w.layers[0], air);

        w.on_layer(0, 0);
        assert_eq!((w.layers[0], w.co(0).unlocked), (0, 0), "landing ends the rental");
        w.on_layer(0, air);
        assert_eq!(w.layers[0], 0);

        let cash = w.co(0).cash;
        w.on_rent(0, v);
        assert_eq!((w.co(0).cash, w.co(0).unlocked), (cash, 0), "one rental per cooldown");
        w.tick += r.cooldown_ticks;
        w.on_rent(0, v);
        assert_ne!(w.co(0).unlocked, 0);
    }

    #[test]
    fn placed_furniture_produces_and_boosts_and_never_touches_the_core_balance() {
        let mut w = world(TerrainMap::open(), &["Alice"]);
        w.players[0].as_mut().unwrap().use_total = 4242;
        let shop = &ceo().shop.items;
        let (i, it) = shop.iter().enumerate().find(|(_, it)| it.effects.income_per_min > 0 && it.min_rank == 0).unwrap();
        let (k, en) = shop.iter().enumerate().find(|(_, it)| it.effects.energy_max == 0 && it.effects.regen_pct > 0).unwrap();
        w.co(0).add_cash(it.price + en.price);
        w.on_buy(0, SHOP_FURNITURE, i as u8);
        w.tick += BUY_GAP;
        w.on_buy(0, SHOP_FURNITURE, k as u8);
        let base_regen = w.co(0).energy.regen;
        let mut placed: Vec<(u8, u8, u8)> = vec![(i as u8, 0, 0); it.free[0] as usize + 1];
        placed.extend(vec![(k as u8, 1, 1); en.free[0] as usize + 1]);
        w.on_hq_set(0, placed);
        let fx = effects_of(&w.co(0).hq);
        let e = &ceo().energy;
        assert_eq!(w.co(0).energy.regen, (e.regen_ticks as u64 * 100 / (100 + fx.regen_pct as u64)).max(1) as u32, "regen follows the placed set");
        let _ = base_regen;
        assert!(w.co(0).fx.income_per_min >= it.effects.income_per_min);

        let ipm = w.co(0).fx.income_per_min;
        w.tick += 10 * TICKS_PER_MIN as u32;
        let cash = w.co(0).cash;
        w.on_hq_collect(0, true);
        assert_eq!(w.co(0).cash, cash + 10 * ipm, "ten minutes of income");
        w.tick += COLLECT_GAP + 100_000 * TICKS_PER_MIN as u32;
        w.on_hq_collect(0, true);
        assert_eq!(w.co(0).cash, cash + 10 * ipm + ceo().shop.accrue_cap_minutes as u64 * ipm, "capped");

        let (c, cup) = ceo().shop.consumables.iter().enumerate().find(|(_, c)| c.energy > 0).unwrap();
        w.co(0).add_cash(cup.price);
        w.tick += BUY_GAP;
        w.on_buy(0, SHOP_CONSUMABLE, c as u8);
        let tick = w.tick;
        w.co(0).energy.spend(cup.energy, tick).unwrap();
        let before = w.co(0).energy.read(tick).0;
        w.tick += BUY_GAP;
        w.on_use_item(0, c as u8);
        let e = w.co(0).energy;
        assert_eq!(e.value, (before + cup.energy).min(e.max));
        assert_eq!(w.co(0).held[c], 0);
        assert_eq!(w.players[0].as_ref().unwrap().use_total, 4242, "core USE balance untouched");
    }
}
