//! Damage, KOs, timers and rewards: what lands on a player (by mail, from any worker), and what this worker's
//! players have in flight (shuriken, kunai, blasts to come, zones on the ground).

use super::*;
use crate::board::{Challenge, Fight};
use crate::game::Quest;
use crate::pack::body;
use crate::post::{Line, EVERYONE, NO_SLOT};
use tide::proto::Put;

/// The arm pose and the hurt flag show this long, so viewers 4 ticks apart see them too.
pub(super) const POSE_TICKS: u32 = 4;
/// HIT, KO, EMOTE and THROWN reach this far from where they happen.
pub(super) const HEAR: f32 = 150.0;
/// Zones act once a second.
const ZONE_EVERY: u32 = 20;
/// A rooting grove holds its prey this long past each pulse.
const ROOT_HOLD: u32 = ZONE_EVERY + 1;
pub(super) const DEV_GOD: u8 = 1;
pub(super) const DEV_RICH: u8 = 2;

/// Who an attack comes from, and so whom it may hit.
#[derive(Clone, Copy)]
pub(super) struct Who {
    pub profile: u64,
    pub slot: u32,
    pub id: u32,
    pub clan: u8,
    /// the duel foe (0: not duelling): a duellist hits only its foe
    pub foe: u32,
    pub duel: u32,
}

impl Who {
    pub fn of(p: &Player) -> Who {
        Who { profile: p.prof.token, slot: p.slot as u32, id: p.id, clan: p.prof.clan, foe: p.foe, duel: p.duel }
    }

    /// Whether a player with these STATE flags may be hit: not a spirit, not hidden, of another clan and not
    /// duelling, or this duellist's foe.
    #[inline]
    pub fn may_hit(&self, id: u32, flags: u8) -> bool {
        if id == self.id {
            return false;
        }
        let m = flag_mode(flags);
        if m == MODE_SPIRIT || m == MODE_HIDDEN {
            return false;
        }
        if self.foe != 0 {
            id == self.foe
        } else {
            m != MODE_DUEL && flag_clan(flags) != self.clan
        }
    }

    #[inline]
    pub fn may_heal(&self, id: u32, flags: u8) -> bool {
        if self.duel != 0 {
            return self.id == id;
        }
        let m = flag_mode(flags);
        flag_clan(flags) == self.clan && m != MODE_SPIRIT && m != MODE_DUEL
    }

    pub fn may_hit_mobs(&self) -> bool {
        self.foe == 0
    }
}

/// A shuriken or kunai in flight.
pub(super) struct Shot {
    pub who: Who,
    pub hk: u8,
    pub x: f32,
    pub y: f32,
    pub dx: f32,
    pub dy: f32,
    pub speed: f32,
    pub left: f32,
    pub dmg: u8,
    pub r: f32,
}

/// An area that lands later: a jutsu, a bomb, dynamite.
pub(super) struct Blast {
    pub who: Who,
    pub at: u32,
    pub x: f32,
    pub y: f32,
    pub r: f32,
    pub dmg: f32,
    pub hk: u8,
    pub element: u8,
    /// scaled by the clan cycle
    pub mult: bool,
}

#[derive(Clone, Copy, PartialEq)]
pub(super) enum ZoneKind {
    Hurt,
    Heal,
    Root,
}

/// Something on the ground for a while: fire trail, caltrops, healing rain, rooting grove.
pub(super) struct Zone {
    pub who: Who,
    pub kind: ZoneKind,
    pub until: u32,
    pub next: u32,
    pub x: f32,
    pub y: f32,
    pub r: f32,
    /// a line instead of a circle: direction, length and half width (fire trail)
    pub line: Option<(f32, f32, f32, f32)>,
    pub per_sec: f32,
    pub hk: u8,
    pub element: u8,
    pub mult: bool,
}

impl Zone {
    /// The circle that holds it.
    fn bounds(&self) -> (f32, f32, f32) {
        match self.line {
            Some((dx, dy, len, hw)) => (self.x + dx * len / 2.0, self.y + dy * len / 2.0, len / 2.0 + hw),
            None => (self.x, self.y, self.r),
        }
    }

    fn covers(&self, px: f32, py: f32) -> bool {
        let (vx, vy) = (px - self.x, py - self.y);
        match self.line {
            Some((dx, dy, len, hw)) => {
                let t = vx * dx + vy * dy;
                let (nx, ny) = (vx - dx * t, vy - dy * t);
                (0.0..=len).contains(&t) && nx * nx + ny * ny <= hw * hw
            }
            None => vx * vx + vy * vy <= self.r * self.r,
        }
    }
}

impl Worker {
    pub(super) fn sess_idx(&self, slot: u32, id: u32) -> Option<usize> {
        let i = *self.slot_sess.get((slot as usize).checked_sub(self.slot_base)?)? as usize;
        let p = self.sessions.get(i)?.as_ref()?.player.as_ref()?;
        (p.id == id).then_some(i)
    }

    /// Mail the other workers (and this one) sent last tick.
    pub(super) fn drain_mail(&mut self) {
        let (tick, step, sh) = (self.tick, self.step, self.sh.clone());
        let mut mail = std::mem::take(&mut self.mail_in);
        for from in 0..sh.workers {
            mail.append(unsafe { sh.post.inbox(step, from, self.idx) });
        }
        for &m in &mail {
            let (slot, id) = match m {
                Mail::MobHit { profile, mob, dmg, from_slot, from_id, kind, element } => {
                    if let Some(w) = self.wild.as_mut() {
                        w.on_hit(&sh, tick, step, mob, dmg, (from_slot, from_id), profile, kind, element);
                    }
                    continue;
                }
                Mail::Hurt { slot, id, .. } | Mail::Root { slot, id, .. } | Mail::Ko { slot, id, .. } | Mail::Grant { slot, id, .. } => (slot, id),
                Mail::DuelOn { slot, id, .. } | Mail::DuelOff { slot, id, .. } | Mail::Frame { slot, id, .. } => (slot, id),
            };
            let session = self.sess_idx(slot, id).and_then(|i| self.sessions[i].as_mut());
            if let Mail::Grant { profile, ryo, scrolls, merit, quest, .. } = m {
                let recipient = session.as_ref().and_then(|s| s.player.as_ref());
                if profile != 0 && recipient.is_none_or(|p| p.prof.token != profile) {
                    sh.vault.credit(profile, crate::post::Credit::Payout { ryo, scrolls, merit, duel_win: quest == QK_DUEL });
                    continue;
                }
            }
            let Some(s) = session else { continue };
            let Some(p) = s.player.as_mut() else { continue };
            let rel = &mut s.rel;
            match m {
                Mail::Hurt { from_slot, from_id, clan, amount, kind, element, duel, .. } => {
                    on_hurt(&sh, step, self.idx, p, tick, (from_slot, from_id), clan, amount, kind, element, duel);
                }
                Mail::Root { until, duel, .. } => {
                    if !p.spirit() && p.duel == duel {
                        p.rooted_until = p.rooted_until.max(until);
                        p.wake = p.wake.min(p.rooted_until);
                    }
                }
                Mail::Ko { victim, victim_clan, bounty, duel, .. } => on_ko(&sh, step, self.idx, p, rel, victim, victim_clan, bounty, duel),
                Mail::Grant { ryo, scrolls, merit, food, token, quest, .. } => grant(&sh, p, rel, &mut self.rng, ryo, scrolls, merit, food, token, quest),
                Mail::DuelOn { duel, foe, .. } => {
                    if p.spirit() {
                        duel_over(&sh, step, self.idx, duel, foe);
                    } else {
                        start_duel(p, duel, foe);
                        yard_position(&sh, p, tick);
                    }
                }
                Mail::DuelOff { duel, .. } => {
                    if p.duel == duel {
                        p.duel = 0;
                        p.foe = 0;
                        p.rooted_until = 0;
                        p.dirty |= DIRTY_VITALS;
                    }
                }
                Mail::Frame { op, len, body, .. } => pack::frame(rel, op, &body[..len as usize]),
                Mail::MobHit { .. } => {}
            }
        }
        mail.clear();
        self.mail_in = mail;
    }

    /// Shuriken and kunai fly on, blasts land and zones pulse.
    pub(super) fn fly(&mut self) {
        if self.shots.is_empty() && self.blasts.is_empty() && self.zones.is_empty() {
            return;
        }
        let (tick, step, idx, sh) = (self.tick, self.step, self.idx, self.sh.clone());
        let w = &sh.world;
        let (gid, gslot, grec, gx, gy) = unsafe { (w.gid.slice(), w.gslot.slice(), w.grec.slice(), w.gx.slice(), w.gy.slice()) };
        let (recs, bx) = unsafe { sh.mobs.get(step.wrapping_sub(1)) };
        let mut struck: Vec<(u32, u32, u32)> = Vec::new();
        let mut shots = std::mem::take(&mut self.shots);
        shots.retain_mut(|s| {
            let len = s.speed.min(s.left);
            let (ex, ey) = (s.x + s.dx * len, s.y + s.dy * len);
            let (cx, cy) = ((s.x + ex) / 2.0, (s.y + ey) / 2.0);
            let mut best: Option<(f32, u32, usize)> = None;
            let (sx, sy, dx, dy, r) = (s.x, s.y, s.dx, s.dy, s.r);
            let along = |px: f32, py: f32| {
                let (vx, vy) = (px - sx, py - sy);
                let t = (vx * dx + vy * dy).clamp(0.0, len);
                let (nx, ny) = (vx - dx * t, vy - dy * t);
                (nx * nx + ny * ny <= r * r).then_some(t)
            };
            view::scan(w, cx, cy, len / 2.0 + r + 1.0, |g, _| {
                if s.who.may_hit(gid[g], grec[g][12]) {
                    if let Some(t) = along(gx[g], gy[g]) {
                        if best.is_none_or(|b| t < b.0) {
                            best = Some((t, gid[g], g));
                        }
                    }
                }
            });
            if s.who.may_hit_mobs() && !recs.is_empty() {
                let pad = len + r;
                let in_box = cx >= bx[0] - pad && cx <= bx[2] + pad && cy >= bx[1] - pad && cy <= bx[3] + pad;
                let list = if in_box { &recs[..] } else { &recs[recs.len() - mobs::is_oni(recs[recs.len() - 1].id) as usize..] };
                for m in list {
                    if let Some(t) = along(m.x, m.y) {
                        if best.is_none_or(|b| t < b.0) {
                            best = Some((t, m.id, usize::MAX));
                        }
                    }
                }
            }
            match best {
                Some((_, id, g)) if g != usize::MAX => {
                    hurt(&sh, step, idx, &s.who, gslot[g], id, s.dmg, s.hk, NOBODY);
                    false
                }
                Some((_, id, _)) => {
                    mob_hit(&sh, step, idx, &s.who, id, s.dmg as u16, s.hk, NOBODY, &mut struck);
                    false
                }
                None => {
                    (s.x, s.y) = (ex, ey);
                    s.left -= len;
                    s.left > 0.5
                }
            }
        });
        self.shots = shots;
        let mut blasts = std::mem::take(&mut self.blasts);
        blasts.retain(|b| {
            if tick < b.at {
                return true;
            }
            area(&sh, step, idx, &b.who, b.x, b.y, b.r, None, b.dmg, b.hk, b.element, b.mult, &mut struck);
            false
        });
        self.blasts = blasts;
        let mut zones = std::mem::take(&mut self.zones);
        zones.retain_mut(|z| {
            if tick >= z.until {
                return false;
            }
            if tick < z.next {
                return true;
            }
            z.next = tick + ZONE_EVERY;
            match z.kind {
                ZoneKind::Hurt => area(&sh, step, idx, &z.who, z.x, z.y, z.r, z.line, z.per_sec, z.hk, z.element, z.mult, &mut struck),
                ZoneKind::Heal | ZoneKind::Root => {
                    let (cx, cy, cr) = z.bounds();
                    let amount = z.per_sec.round().clamp(1.0, 255.0) as u8;
                    view::scan(w, cx, cy, cr, |g, _| {
                        if !z.covers(gx[g], gy[g]) {
                            return;
                        }
                        let (slot, id, flags) = (gslot[g], gid[g], grec[g][12]);
                        let to = slot as usize / sh.per;
                        let m = match z.kind {
                            ZoneKind::Heal if z.who.may_heal(id, flags) => {
                                Mail::Hurt { slot, id, from_slot: z.who.slot, from_id: z.who.id, clan: z.who.clan, amount, kind: HK_HEAL, element: z.element, duel: z.who.duel }
                            }
                            ZoneKind::Root if z.who.may_hit(id, flags) => Mail::Root { slot, id, until: tick + ROOT_HOLD, duel: z.who.duel },
                            _ => return,
                        };
                        unsafe { sh.post.outbox(step, idx, to).push(m) };
                    });
                }
            }
            true
        });
        self.zones = zones;
        for (slot, id, oni) in struck {
            if let Some(i) = self.sess_idx(slot, id) {
                if let Some(p) = self.sessions[i].as_mut().and_then(|s| s.player.as_mut()) {
                    if p.struck_raid != oni {
                        p.struck_raid = oni;
                        quest(p, QK_ONI, 1);
                    }
                }
            }
        }
    }
}

/// A hit on a player: to its owner, who applies it next tick.
#[allow(clippy::too_many_arguments)]
pub(super) fn hurt(sh: &Shared, step: u32, idx: usize, who: &Who, slot: u32, id: u32, amount: u8, hk: u8, element: u8) {
    let m = Mail::Hurt { slot, id, from_slot: who.slot, from_id: who.id, clan: who.clan, amount: amount.max(1), kind: hk, element, duel: who.duel };
    unsafe { sh.post.outbox(step, idx, slot as usize / sh.per).push(m) };
}

/// A hit on a yokai or the oni: to worker 0. An oni strike is noted for its quest.
#[allow(clippy::too_many_arguments)]
pub(super) fn mob_hit(sh: &Shared, step: u32, idx: usize, who: &Who, mob: u32, dmg: u16, hk: u8, element: u8, struck: &mut Vec<(u32, u32, u32)>) {
    let m = Mail::MobHit { profile: who.profile, mob, dmg: dmg.max(1), from_slot: who.slot, from_id: who.id, kind: hk, element };
    unsafe { sh.post.outbox(step, idx, 0).push(m) };
    if mobs::is_oni(mob) {
        struck.push((who.slot, who.id, mob));
    }
}

/// Everyone `who` may hit inside a circle (or a line, for the fire trail) takes `dmg`, scaled by the clan cycle when
/// `mult`; yokai and the oni inside take it too.
#[allow(clippy::too_many_arguments)]
pub(super) fn area(sh: &Shared, step: u32, idx: usize, who: &Who, x: f32, y: f32, r: f32, line: Option<(f32, f32, f32, f32)>, dmg: f32, hk: u8, element: u8, mult: bool, struck: &mut Vec<(u32, u32, u32)>) {
    let z = Zone { who: *who, kind: ZoneKind::Hurt, until: 0, next: 0, x, y, r, line, per_sec: dmg, hk, element, mult };
    let (cx, cy, cr) = z.bounds();
    let w = &sh.world;
    let (gid, gslot, grec, gx, gy) = unsafe { (w.gid.slice(), w.gslot.slice(), w.grec.slice(), w.gx.slice(), w.gy.slice()) };
    let t = table();
    view::scan(w, cx, cy, cr, |g, _| {
        let flags = grec[g][12];
        if who.may_hit(gid[g], flags) && z.covers(gx[g], gy[g]) {
            let m = if mult && who.duel == 0 { t.mult(who.clan, flag_clan(flags)) } else { 1.0 };
            hurt(sh, step, idx, who, gslot[g], gid[g], (dmg * m).round().clamp(1.0, 255.0) as u8, hk, element);
        }
    });
    if who.may_hit_mobs() {
        let (recs, _) = unsafe { sh.mobs.get(step.wrapping_sub(1)) };
        for m in recs.iter().filter(|m| z.covers(m.x, m.y)) {
            mob_hit(sh, step, idx, who, m.id, dmg.round().max(1.0) as u16, hk, element, struck);
        }
    }
}

/// A HIT, KO or other frame for everyone near (x, y).
#[allow(clippy::too_many_arguments)]
pub(super) fn shout(sh: &Shared, step: u32, idx: usize, op: u8, x: f32, y: f32, r: f32, clan: u8, body: Vec<u8>) {
    let r2 = if r == EVERYONE { EVERYONE } else { r * r };
    unsafe { sh.post.lines(step, idx).push(Line { op, x, y, r2, clan, body }) };
}

pub(super) fn hp_pct(p: &Player) -> u8 {
    (p.hp as u32 * 100 / table().combat.hp.max(1) as u32) as u8
}

/// A blow (or a heal) lands on one of this worker's players.
#[allow(clippy::too_many_arguments)]
fn on_hurt(sh: &Shared, step: u32, idx: usize, p: &mut Player, tick: u32, from: (u32, u32), clan: u8, amount: u8, kind: u8, element: u8, duel: u32) {
    if p.spirit() {
        return;
    }
    let max = table().combat.hp;
    if kind == HK_HEAL {
        if duel != p.duel || (duel != 0 && from.1 != p.id) || p.hp >= max {
            return;
        }
        let before = p.hp;
        p.hp = p.hp.saturating_add(amount).min(max);
        p.dirty |= DIRTY_VITALS;
        shout(sh, step, idx, S_HIT, p.x, p.y, HEAR, NOBODY, body::hit(p.id, from.1, p.hp - before, hp_pct(p), kind, element));
        return;
    }
    if from.0 != NO_SLOT {
        let ok = if p.duel != 0 { duel == p.duel && from.1 == p.foe } else { duel == 0 };
        if !ok || tick < p.hidden_until {
            return;
        }
    }
    if p.dev & DEV_GOD != 0 {
        return;
    }
    p.hp = p.hp.saturating_sub(amount);
    p.hurt_at = tick;
    p.regen_at = tick + table().combat.regen_after;
    p.hurt_until = tick + POSE_TICKS;
    p.wake = p.wake.min(p.regen_at);
    p.dirty |= DIRTY_VITALS;
    shout(sh, step, idx, S_HIT, p.x, p.y, HEAR, NOBODY, body::hit(p.id, from.1, amount, hp_pct(p), kind, element));
    if p.hp == 0 {
        ko(sh, step, idx, p, tick, from, clan);
    }
}

/// Down to 0: a spirit for a while. A bounty on it goes to whoever did it, and a duel ends.
fn ko(sh: &Shared, step: u32, idx: usize, p: &mut Player, tick: u32, by: (u32, u32), by_clan: u8) {
    let t = table();
    p.spirit_until = tick + t.combat.spirit_ticks;
    p.hidden_until = 0;
    p.rooted_until = 0;
    p.wake = p.wake.min(p.spirit_until);
    let in_duel = p.duel != 0;
    let mut claimed = 0;
    if in_duel {
        let (d, foe) = (p.duel, p.foe);
        p.duel = 0;
        p.foe = 0;
        duel_over(sh, step, idx, d, foe);
    } else {
        claimed = std::mem::take(&mut p.bounty);
        p.prof.streak = 0;
    }
    p.dirty |= DIRTY_VITALS | DIRTY_PROFILE | DIRTY_LOOK;
    let wide = claimed > 0 && by.0 != NO_SLOT;
    let ko = body::ko(p.id, by.1, claimed.min(u16::MAX as u32) as u16, p.prof.clan, by_clan);
    shout(sh, step, idx, S_KO, p.x, p.y, if wide { EVERYONE } else { HEAR }, NOBODY, ko);
    if wide {
        shout(sh, step, idx, S_ANNOUNCE, p.x, p.y, EVERYONE, NOBODY, body::announce(AN_CLAIMED, p.id, by.1, claimed.min(u16::MAX as u32) as u16));
    }
    if by.0 != NO_SLOT {
        let m = Mail::Ko { slot: by.0, id: by.1, victim: p.id, victim_clan: p.prof.clan, bounty: claimed, duel: in_duel };
        unsafe { sh.post.outbox(step, idx, by.0 as usize / sh.per).push(m) };
    }
}

/// A KO one of this worker's players made.
#[allow(clippy::too_many_arguments)]
fn on_ko(sh: &Shared, step: u32, idx: usize, p: &mut Player, rel: &mut Vec<u8>, _victim: u32, victim_clan: u8, bounty: u32, duel: bool) {
    if duel {
        return;
    }
    let t = table();
    let c = &t.combat;
    let pr = &mut p.prof;
    pr.kos = pr.kos.saturating_add(1);
    pr.streak = pr.streak.saturating_add(1);
    pr.merit = pr.merit.saturating_add(c.ko_merit);
    pr.ryo = pr.ryo.saturating_add(c.ko_ryo as u64);
    sh.board.kos[pr.clan as usize].fetch_add(1, Relaxed);
    sh.board.merit(pr.clan, pr.merit, pr.token, &unsafe { sh.world.name.get(p.slot) });
    let b = &c.bounty;
    if pr.streak >= b.streak {
        let extra = (pr.streak - b.streak) as u32;
        p.bounty = b.value(pr.streak);
        if extra.is_multiple_of(5) {
            shout(sh, step, idx, S_ANNOUNCE, p.x, p.y, EVERYONE, NOBODY, body::announce(AN_BOUNTY, p.id, 0, p.bounty.min(u16::MAX as u32) as u16));
        }
    }
    if bounty > 0 {
        p.prof.ryo = p.prof.ryo.saturating_add(bounty as u64);
        pack::reward(rel, RW_RYO, 0, bounty);
        quest(p, QK_BOUNTY, 1);
    }
    if victim_clan == t.clans[p.prof.clan as usize].beats {
        quest(p, QK_KO_PREY, 1);
    }
    if p.layer == 1 {
        quest(p, QK_KO_ROOF, 1);
    }
    p.dirty |= DIRTY_PROFILE | DIRTY_LOOK;
}

/// Something earned elsewhere comes in.
#[allow(clippy::too_many_arguments)]
pub(super) fn grant(sh: &Shared, p: &mut Player, rel: &mut Vec<u8>, rng: &mut SplitMix64, ryo: u32, scrolls: u16, merit: u16, food: u8, token: bool, q: u8) {
    let t = table();
    if ryo > 0 {
        p.prof.ryo = p.prof.ryo.saturating_add(ryo as u64);
        pack::reward(rel, RW_RYO, 0, ryo);
    }
    if scrolls > 0 {
        p.prof.scrolls = p.prof.scrolls.saturating_add(scrolls);
        pack::reward(rel, RW_SCROLLS, 0, scrolls as u32);
    }
    if merit > 0 {
        add_merit(sh, p, merit as u32);
        pack::reward(rel, RW_MERIT, 0, merit as u32);
    }
    if (food as usize) < t.food.len() && p.prof.food[food as usize] < t.max_food {
        p.prof.food[food as usize] += 1;
        pack::reward(rel, RW_FOOD, food, 1);
    }
    if token {
        give_token(p, rel, rng);
    }
    if q != NOBODY {
        quest(p, q, 1);
    }
    p.dirty |= DIRTY_PROFILE;
}

pub(super) fn add_merit(sh: &Shared, p: &mut Player, n: u32) {
    p.prof.merit = p.prof.merit.saturating_add(n);
    sh.board.merit(p.prof.clan, p.prof.merit, p.prof.token, &unsafe { sh.world.name.get(p.slot) });
    p.dirty |= DIRTY_PROFILE | DIRTY_LOOK;
}

/// An outfit token: an outfit this player doesn't own yet (not another clan's own), or its price in ryo when they
/// own them all.
pub(super) fn give_token(p: &mut Player, rel: &mut Vec<u8>, rng: &mut SplitMix64) {
    let t = table();
    let left: Vec<u8> = t.outfits.iter().filter(|o| o.clan.is_none() && !p.prof.owns_outfit(o.id)).map(|o| o.id).collect();
    if left.is_empty() {
        let ryo = t.outfits.iter().map(|o| o.price).max().unwrap_or(0);
        p.prof.ryo = p.prof.ryo.saturating_add(ryo as u64);
        pack::reward(rel, RW_RYO, 0, ryo);
    } else {
        let o = left[rng.below(left.len() as u32) as usize];
        p.prof.outfits |= 1 << o;
        pack::reward(rel, RW_TOKEN, o, 1);
    }
    p.dirty |= DIRTY_PROFILE;
}

/// A quest of this kind moves on, if this player has it active.
pub(super) fn quest(p: &mut Player, kind: u8, n: u8) {
    if p.prof.advance_quest(kind, n) { p.dirty |= DIRTY_QUESTS; }
}

/// The day's quests from this clan's elder: `per_day` kinds, the same for everyone in the clan that day.
pub(super) fn offer(seed: u64, day: u32, clan: u8) -> [Quest; QUESTS] {
    let t = table();
    let mut kinds: Vec<u8> = t.quests.kinds.iter().map(|k| k.id).collect();
    let mut rng = SplitMix64(seed ^ (day as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ (clan as u64 + 1).wrapping_mul(0xC2B2_AE3D_27D4_EB4F));
    for i in (1..kinds.len()).rev() {
        kinds.swap(i, rng.below(i as u32 + 1) as usize);
    }
    let solo = |id: &u8| matches!(*id, QK_FORTUNES | QK_GREAT | QK_YOKAI);
    if let Some(i) = kinds.iter().position(solo).filter(|&i| i >= QUESTS) {
        kinds.swap(QUESTS - 1, i);
    }
    std::array::from_fn(|i| Quest { kind: kinds[i % kinds.len()], state: QS_OFFERED, progress: 0 })
}

pub(super) fn game_day(sh: &Shared, tick: u32) -> u32 {
    ((sh.epoch + tick as u64) / DAY_TICKS as u64) as u32
}

/// A new day (or a new clan) brings the elder's new quests.
pub(super) fn roll_quests(sh: &Shared, p: &mut Player, tick: u32) {
    let day = game_day(sh, tick);
    if p.prof.quest_day != day {
        p.prof.quest_day = day;
        p.prof.quests = offer(sh.seed, day, p.prof.clan);
        p.dirty |= DIRTY_QUESTS;
    }
}

/// The STATE mode: a spirit, duelling, hidden, or none of those.
pub(super) fn mode_of(p: &Player, tick: u32) -> u8 {
    if p.spirit() {
        MODE_SPIRIT
    } else if p.duel != 0 {
        MODE_DUEL
    } else if tick < p.hidden_until {
        MODE_HIDDEN
    } else {
        MODE_NORMAL
    }
}

/// The rank on the name tag: the clan's Kage, else by merit.
pub(super) fn rank_now(p: &Player, kage: &[u64; CLANS]) -> u8 {
    if p.prof.token != 0 && kage[p.prof.clan as usize] == p.prof.token {
        3
    } else {
        table().rank_of(p.prof.merit)
    }
}

/// Whatever timers ran out: spirit, smoke, roots, food, and hit points coming back.
pub(super) fn timers(p: &mut Player, tick: u32) {
    let c = &table().combat;
    if p.spirit_until != 0 && tick >= p.spirit_until {
        p.spirit_until = 0;
        p.hp = c.hp;
        p.dirty |= DIRTY_VITALS;
    }
    if p.hidden_until != 0 && tick >= p.hidden_until {
        p.hidden_until = 0;
        p.dirty |= DIRTY_VITALS;
    }
    if p.rooted_until != 0 && tick >= p.rooted_until {
        p.rooted_until = 0;
    }
    if p.haste_until != 0 && tick >= p.haste_until {
        p.haste_until = 0;
    }
    let honey = p.duel == 0 && tick < p.honey_until;
    if p.honey_until != 0 && tick >= p.honey_until {
        p.honey_until = 0;
    }
    if !p.spirit() && p.hp < c.hp && tick >= p.regen_at {
        let food = &table().food;
        let per = if honey {
            food.iter().map(|f| f.regen_per_sec).max().unwrap_or(0)
        } else if tick >= p.hurt_at + c.regen_after {
            c.regen_per_sec
        } else {
            0
        };
        if per > 0 {
            p.hp = p.hp.saturating_add(per).min(c.hp);
            p.dirty |= DIRTY_VITALS;
        }
        p.regen_at = if honey { tick + 20 } else { (tick + 20).max(p.hurt_at + c.regen_after) };
    }
    let mut wake = u32::MAX;
    for t in [p.spirit_until, p.hidden_until, p.rooted_until, p.haste_until, p.honey_until] {
        if t != 0 {
            wake = wake.min(t);
        }
    }
    if !p.spirit() && p.hp < c.hp {
        wake = wake.min(p.regen_at);
    }
    p.wake = wake;
}

/// The bell rang: TAKEN for everyone, and rewards for those standing in the ring.
pub(super) fn ring(sh: &Shared, p: &mut Player, rel: &mut Vec<u8>, b: &Bell, _tick: u32, _kage: &[u64; CLANS]) {
    let t = table();
    let r = core().hotspot.radius as f32;
    let (dx, dy) = (p.x - b.x, p.y - b.y);
    let mut ryo = 0;
    let mut scrolls = 0;
    if !p.spirit() && dx * dx + dy * dy <= r * r {
        quest(p, QK_BELL, 1);
        if b.winner == p.prof.clan {
            ryo = t.shrine.win_ryo;
            scrolls = t.shrine.win_scrolls;
            p.prof.shrines = p.prof.shrines.saturating_add(1);
            add_merit(sh, p, t.shrine.win_merit);
            quest(p, QK_SHRINE, 1);
        } else {
            ryo = t.shrine.join_ryo;
        }
        p.prof.ryo = p.prof.ryo.saturating_add(ryo as u64);
        p.prof.scrolls = p.prof.scrolls.saturating_add(scrolls);
        p.dirty |= DIRTY_PROFILE;
    }
    pack::taken(rel, b.period as u32, b.winner, b.region, ryo.min(u16::MAX as u32) as u16, scrolls.min(255) as u8);
}

/// What changed this tick goes out: LOOK, PROFILE, VITALS, QUESTS, COOLDOWNS.
pub(super) fn flush(sh: &Shared, p: &mut Player, rel: &mut Vec<u8>, unrel: &mut Vec<u8>, tick: u32, kage: &[u64; CLANS]) {
    let d = std::mem::take(&mut p.dirty);
    let rank = rank_now(p, kage);
    if d & DIRTY_LOOK != 0 {
        let look = p.prof.look(rank, p.bounty);
        if look != p.look {
            if (look >> 12 & 3) != (p.look >> 12 & 3) {
                // a new rank shows in PROFILE too
                p.dirty |= DIRTY_PROFILE;
            }
            p.look = look;
            unsafe {
                sh.world.look.set(p.slot, look);
                sh.world.look_until.set(p.slot, tick + LOOK_FRESH);
            }
            pack::look(rel, p.id, look);
        }
    }
    let d = d | std::mem::take(&mut p.dirty);
    if p.resumed && p.pending.is_none() && d & (DIRTY_PROFILE | DIRTY_QUESTS) != 0 {
        sh.vault.save(&p.prof, false);
    }
    if d & DIRTY_PROFILE != 0 && p.pending.is_none() {
        pack::profile(rel, &p.prof, p.hp, table().combat.hp, rank);
    }
    if d & DIRTY_VITALS != 0 {
        let spirit = p.spirit_until.saturating_sub(tick).min(u16::MAX as u32) as u16;
        let hidden = p.hidden_until.saturating_sub(tick).min(255) as u8;
        pack::vitals(unrel, p.hp, mode_of(p, tick), spirit, hidden);
    }
    if d & DIRTY_QUESTS != 0 {
        let reset = p.resumed.then(|| {
            let elapsed = (sh.epoch + tick as u64) % DAY_TICKS as u64;
            (DAY_TICKS as u64 - elapsed).div_ceil(20) as u16
        });
        pack::quests(rel, &p.prof, reset);
    }
    if d & DIRTY_COOLDOWNS != 0 {
        pack::cooldowns(rel, std::array::from_fn(|k| p.ready[k].saturating_sub(tick).min(u16::MAX as u32) as u16));
    }
}

/// RESUME found its profile.
#[allow(clippy::boxed_local)]
pub(super) fn restore(sh: &Shared, p: &mut Player, prof: Box<Profile>, tick: u32) {
    // fortunes pulled while the profile was on its way stay this player's
    let (balance, ryo) = (p.prof.balance, p.prof.ryo);
    p.prof = *prof;
    p.bounty = table().combat.bounty.value(p.prof.streak);
    p.prof.balance += balance;
    p.prof.ryo += ryo;
    p.hp = table().combat.hp;
    p.spirit_until = 0;
    roll_quests(sh, p, tick);
    sh.board.merit(p.prof.clan, p.prof.merit, p.prof.token, &unsafe { sh.world.name.get(p.slot) });
    p.dirty |= DIRTY_PROFILE | DIRTY_LOOK | DIRTY_QUESTS | DIRTY_VITALS;
}

// ------------------------------------------------------------ duels

pub(super) fn start_duel(p: &mut Player, duel: u32, foe: u32) {
    p.duel = duel;
    p.foe = foe;
    p.outside_yard = false;
    p.hp = table().combat.hp;
    p.hidden_until = 0;
    p.rooted_until = 0;
    p.dirty |= DIRTY_PROFILE | DIRTY_VITALS;
}

pub(super) fn yard_position(sh: &Shared, p: &mut Player, tick: u32) {
    let t = table();
    let [x, y] = t.places.hidden.duel_yard;
    let outside = (p.x - x).powi(2) + (p.y - y).powi(2) > t.places.near.powi(2);
    if p.outside_yard == outside {
        return;
    }
    p.outside_yard = outside;
    if let Some(f) = sh.duels.lock().fights.iter_mut().find(|f| f.id == p.duel) {
        let side = usize::from(p.id == f.b.1);
        f.outside_until[side] = if outside { tick + t.duel.grace_ticks } else { 0 };
    }
}

/// A duel is over: `winner` takes both stakes, the bets pay out on the winner's side, both duellists go back to
/// the clan war. `winner` 0 is a draw: everything goes back.
pub(super) fn duel_over(sh: &Shared, step: u32, idx: usize, duel: u32, winner: u32) {
    let mut a = sh.duels.lock();
    let Some(k) = a.fights.iter().position(|f| f.id == duel) else { return };
    let f = a.fights.swap_remove(k);
    sh.duels.touch(&a);
    drop(a);
    settle_fight(sh, step, idx, f, winner);
}

fn settle_fight(sh: &Shared, step: u32, idx: usize, f: Fight, winner: u32) {
    let post = |slot: u32, m: Mail| unsafe { sh.post.outbox(step, idx, slot as usize / sh.per).push(m) };
    let pay = |who: (u32, u32), profile: u64, ryo: u32, quest: u8| {
        if ryo > 0 || quest != NOBODY {
            post(who.0, Mail::Grant { profile, slot: who.0, id: who.1, ryo, scrolls: 0, merit: 0, food: NO_PET, token: false, quest });
        }
    };
    let mut end = Vec::with_capacity(8);
    end.u8(DU_ENDED).u32(f.id).u32(winner);
    for (d, profile) in [f.a, f.b].into_iter().zip(f.profiles) {
        post(d.0, Mail::DuelOff { slot: d.0, id: d.1, duel: f.id });
        post(d.0, Mail::frame(d.0, d.1, S_DUEL, &end));
        if winner == 0 {
            pay(d, profile, f.stake, NOBODY);
        } else if winner == d.1 {
            pay(d, profile, f.stake * 2, QK_DUEL);
        }
    }
    let (on_a, on_b) = f.totals();
    let pool = on_a + on_b;
    let won = if winner == f.a.1 { on_a } else { on_b };
    for b in &f.bets {
        let back = if winner == 0 || won == 0 {
            b.amount
        } else if b.on == winner {
            (b.amount as u64 * pool as u64 / won as u64) as u32
        } else {
            0
        };
        pay(b.who, b.profile, back, NOBODY);
    }
    shout(sh, step, idx, S_DUEL, f.x, f.y, table().duel.crowd_reach, NOBODY, end);
}

/// Worker 0: challenges no one answered and duels that ran out of time.
pub(super) fn duel_sweep(sh: &Shared, tick: u32, step: u32) {
    let mut a = sh.duels.lock();
    let mut late = Vec::new();
    a.challenges.retain(|c| {
        if tick < c.until {
            return true;
        }
        late.push((c.a, c.profile, c.stake));
        false
    });
    let ticks = table().duel.ticks;
    let mut over = Vec::new();
    let mut k = 0;
    while k < a.fights.len() {
        let f = &a.fights[k];
        let [left, right] = f.outside_until.map(|t| t != 0 && tick >= t);
        if left || right || tick >= f.started + ticks {
            let winner = match (left, right) {
                (true, false) => f.b.1,
                (false, true) => f.a.1,
                _ => 0,
            };
            over.push((a.fights.swap_remove(k), winner));
        } else {
            k += 1;
        }
    }
    sh.duels.touch(&a);
    drop(a);
    for (who, profile, stake) in late {
        let m = Mail::Grant { profile, slot: who.0, id: who.1, ryo: stake, scrolls: 0, merit: 0, food: NO_PET, token: false, quest: NOBODY };
        unsafe { sh.post.outbox(step, 0, who.0 as usize / sh.per).push(m) };
    }
    for (f, winner) in over {
        settle_fight(sh, step, 0, f, winner);
    }
}

/// The bet totals of a duel, for its crowd.
pub(super) fn bets_frame(f: &Fight) -> Vec<u8> {
    let (on_a, on_b) = f.totals();
    let mut b = Vec::with_capacity(13);
    b.u8(DU_BETS).u32(f.id).u32(on_a).u32(on_b);
    b
}

pub(super) fn cancel(sh: &Shared, step: u32, idx: usize, c: &Challenge, reason: u8) {
    let (slot, id) = c.a;
    let mut body = Vec::new();
    body.u8(DU_CANCELLED).u32(c.b.1).u8(reason);
    let out = unsafe { sh.post.outbox(step, idx, slot as usize / sh.per) };
    out.push(Mail::frame(slot, id, S_DUEL, &body));
    if c.stake > 0 {
        out.push(Mail::Grant { slot, id, profile: c.profile, ryo: c.stake, scrolls: 0, merit: 0, food: NO_PET, token: false, quest: NOBODY });
    }
}

/// Looks up a player near (x, y) by id in the grid: its grid index.
pub(super) fn find_near(sh: &Shared, x: f32, y: f32, r: f32, id: u32) -> Option<usize> {
    let w = &sh.world;
    let gid = unsafe { w.gid.slice() };
    let mut out = None;
    view::scan(w, x, y, r, |g, d2| {
        if gid[g] == id && d2 <= r * r {
            out = Some(g);
        }
    });
    out
}
