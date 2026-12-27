//! The game's own frames (0xA0 to 0xFF). A malformed one gets REJECT bad-input, never a disconnect; unknown ones are
//! ignored.

use super::*;
use crate::board::{Challenge, Fight};
use crate::pack::body;
use crate::post::{Claim, EVERYONE};
use crate::session::{CD_JUTSU, CD_SECOND, CD_SMOKE, CD_THROW, CD_TOOL};
use tide::proto::{Put, Rd};

/// The fewest ticks between two says.
const SAY_EVERY: u32 = 10;
const EMOTE_EVERY: u32 = 20;

impl Worker {
    pub(super) fn ext(&mut self, s: &mut Session, op: u8, payload: &[u8]) {
        let mut r = Rd::new(payload);
        if s.player.is_none() {
            // RESUME may come before HELLO: it is kept for the join
            if op == C_RESUME {
                if let (Some(token), true) = (r.u64(), r.done()) {
                    s.resume = Some(token);
                }
            }
            return;
        }
        let p = s.player.as_mut().unwrap();
        let rel = &mut s.rel;
        let (tick, step, idx, t) = (self.tick, self.step, self.idx, table());
        let sh = self.sh.clone();
        let no = |rel: &mut Vec<u8>, why: u8| pack::reject(rel, op, why);
        if op == 0xAF {
            let Some(action) = r.u8() else { return };
            let mut body = vec![action, 0];
            if !s.addr.ip().is_loopback() && action != 0 {
                body[1] = 5;
            } else {
                let name = unsafe { sh.world.name.get(p.slot) };
                let name = String::from_utf8_lossy(crate::board::name_str(&name)).into_owned();
                if let Err(status) = sh.vault.account(&mut p.prof, p.id, p.resumed && p.pending.is_none(), name, tick, action, r, &mut body) {
                    body[1] = status;
                }
            }
            pack::frame(rel, 0xB7, &body);
            return;
        }
        if p.dev & DEV_RICH != 0 && p.prof.ryo < 500_000 {
            p.prof.ryo = 1_000_000;
            p.dirty |= DIRTY_PROFILE;
        }
        match op {
            C_RESUME => {
                let (Some(token), true) = (r.u64(), r.done()) else { return no(rel, R_BAD_INPUT) };
                if p.resumed || p.last_use.is_some() {
                    return no(rel, R_NOT_NOW);
                }
                p.resumed = true;
                let claim = if token != 0 { sh.vault.claim(token, idx, p.id) } else { Claim::Miss };
                match claim {
                    Claim::Got(prof) => restore(&sh, p, prof, tick),
                    Claim::Wait => p.pending = Some((token, tick + CLAIM_TICKS)),
                    Claim::Miss => {
                        p.prof.issue_identity();
                        sh.vault.hold(&mut p.prof, idx, p.id);
                        p.dirty |= DIRTY_PROFILE;
                    }
                }
            }
            C_CLAN => {
                let (Some(clan), true) = (r.u8(), r.done()) else { return no(rel, R_BAD_INPUT) };
                if clan as usize >= CLANS {
                    return no(rel, R_BAD_INPUT);
                }
                let day = game_day(&sh, tick);
                if p.prof.picked {
                    let [dx, dy] = t.places.hidden.dojo;
                    if p.prof.clan == clan || p.prof.clan_day == day || p.duel != 0 {
                        return no(rel, R_NOT_NOW);
                    }
                    if (p.x - dx).hypot(p.y - dy) > t.places.near {
                        return no(rel, R_TOO_FAR);
                    }
                    p.prof.clan_day = day;
                }
                p.prof.picked = true;
                if p.prof.clan != clan {
                    sh.board.leave_clan(p.prof.clan, p.prof.token);
                    p.prof.set_clan(clan);
                    p.prof.quest_day = u32::MAX;
                    roll_quests(&sh, p, tick);
                    p.bounty = 0;
                    p.prof.streak = 0;
                    sh.board.merit(clan, p.prof.merit, p.prof.token, &unsafe { sh.world.name.get(p.slot) });
                }
                p.dirty |= DIRTY_PROFILE | DIRTY_LOOK;
            }
            C_THROW => {
                let (Some(aim), true) = (r.u8(), r.done()) else { return no(rel, R_BAD_INPUT) };
                if let Some(why) = can_fight(p, tick, CD_THROW) {
                    return no(rel, why);
                }
                let sk = &t.combat.shuriken;
                start_cd(p, tick, CD_THROW, sk.cooldown);
                act(p, tick, aim);
                let who = Who::of(p);
                let n = sk.per_volley.max(1) as i32;
                for k in 0..n {
                    let off = (k - (n - 1) / 2) as f32 * sk.spread_deg.to_radians();
                    let a = aim as f32 * (std::f32::consts::TAU / 256.0) + off;
                    self.shots.push(Shot { who, hk: HK_SHURIKEN, x: p.x, y: p.y, dx: a.cos(), dy: a.sin(), speed: sk.speed, left: sk.range, dmg: sk.damage, r: sk.hit_radius });
                }
                shout(&sh, step, idx, S_THROWN, p.x, p.y, HEAR, NOBODY, body::thrown(p.id, TK_SHURIKEN, NOBODY, p.x, p.y, aim, sk.range.min(255.0) as u8));
            }
            C_JUTSU => {
                let (Some(which), Some(aim), Some(dist), true) = (r.u8(), r.u8(), r.u8(), r.done()) else { return no(rel, R_BAD_INPUT) };
                if which > 1 {
                    return no(rel, R_BAD_INPUT);
                }
                if which == 1 && !p.prof.learnt(SC_SECOND) {
                    return no(rel, R_NEED_SCROLLS);
                }
                let cd = if which == 0 { CD_JUTSU } else { CD_SECOND };
                if let Some(why) = can_fight(p, tick, cd) {
                    return no(rel, why);
                }
                act(p, tick, aim);
                let who = Who::of(p);
                let clan = p.prof.clan;
                let (ax, ay) = aim_vec(aim);
                let j = &t.combat.jutsu;
                if which == 0 {
                    start_cd(p, tick, cd, j.cooldown);
                    let d = (dist as f32).min(j.reach);
                    let (x, y) = (p.x + ax * d, p.y + ay * d);
                    self.blasts.push(Blast { who, at: tick + j.delay, x, y, r: j.radius, dmg: j.damage, hk: HK_JUTSU, element: clan, mult: true });
                    shout(&sh, step, idx, S_THROWN, p.x, p.y, HEAR, NOBODY, body::thrown(p.id, TK_JUTSU, clan, p.x, p.y, aim, d as u8));
                    return;
                }
                let s2 = &t.combat.second;
                let (cooldown, d) = match clan {
                    0 => {
                        let f = &s2.fire_trail;
                        self.zones.push(Zone { who, kind: ZoneKind::Hurt, until: tick + f.ticks, next: tick, x: p.x, y: p.y, r: 0.0, line: Some((ax, ay, f.length, f.width / 2.0)), per_sec: f.damage_per_sec, hk: HK_SECOND, element: clan, mult: true });
                        (f.cooldown, f.length)
                    }
                    1 => {
                        let h = &s2.healing_rain;
                        let d = (dist as f32).min(j.reach);
                        self.zones.push(Zone { who, kind: ZoneKind::Heal, until: tick + h.ticks, next: tick, x: p.x + ax * d, y: p.y + ay * d, r: h.radius, line: None, per_sec: h.heal_per_sec, hk: HK_HEAL, element: clan, mult: false });
                        (h.cooldown, d)
                    }
                    2 => {
                        let g = &s2.rooting_grove;
                        let d = (dist as f32).min(j.reach);
                        self.zones.push(Zone { who, kind: ZoneKind::Root, until: tick + g.ticks, next: tick, x: p.x + ax * d, y: p.y + ay * d, r: g.radius, line: None, per_sec: 0.0, hk: HK_SECOND, element: clan, mult: false });
                        (g.cooldown, d)
                    }
                    _ => {
                        let c = &s2.chain_lightning;
                        let d = (dist as f32).min(c.reach);
                        if chain(&sh, step, idx, &who, p.x + ax * d, p.y + ay * d, c.damage, c.jumps, c.jump_range) {
                            quest(p, QK_ONI, 1);
                        }
                        (c.cooldown, d)
                    }
                };
                start_cd(p, tick, cd, cooldown);
                shout(&sh, step, idx, S_THROWN, p.x, p.y, HEAR, NOBODY, body::thrown(p.id, TK_SECOND, clan, p.x, p.y, aim, d.min(255.0) as u8));
            }
            C_SMOKE => {
                if !r.done() {
                    return no(rel, R_BAD_INPUT);
                }
                if p.spirit() {
                    return no(rel, R_SPIRIT);
                }
                if tick < p.ready[CD_SMOKE] {
                    return no(rel, R_COOLDOWN);
                }
                let sm = &t.combat.smoke;
                start_cd(p, tick, CD_SMOKE, sm.cooldown);
                p.hidden_until = tick + sm.hidden_ticks;
                p.wake = p.wake.min(p.hidden_until);
                p.dirty |= DIRTY_VITALS;
                shout(&sh, step, idx, S_THROWN, p.x, p.y, HEAR, NOBODY, body::thrown(p.id, TK_SMOKE, NOBODY, p.x, p.y, 0, 0));
            }
            C_TOOL => {
                let (Some(tool), Some(aim), Some(dist), true) = (r.u8(), r.u8(), r.u8(), r.done()) else { return no(rel, R_BAD_INPUT) };
                let Some(tl) = t.combat.tools.get(tool as usize) else { return no(rel, R_BAD_INPUT) };
                if p.prof.tools[tool as usize] == 0 {
                    return no(rel, R_NEED_ITEM);
                }
                if let Some(why) = can_fight(p, tick, CD_TOOL) {
                    return no(rel, why);
                }
                p.prof.tools[tool as usize] -= 1;
                p.dirty |= DIRTY_PROFILE;
                start_cd(p, tick, CD_TOOL, t.combat.tool_cooldown);
                act(p, tick, aim);
                let who = Who::of(p);
                let (ax, ay) = aim_vec(aim);
                let d = (dist as f32).min(tl.reach.max(0.0));
                let (x, y) = (p.x + ax * d, p.y + ay * d);
                let (tk, shown) = match tool {
                    T_KUNAI => {
                        self.shots.push(Shot { who, hk: HK_TOOL, x: p.x, y: p.y, dx: ax, dy: ay, speed: tl.speed.max(1.0), left: tl.range, dmg: tl.damage.clamp(1.0, 255.0) as u8, r: t.combat.shuriken.hit_radius });
                        (TK_KUNAI, tl.range)
                    }
                    T_CALTROPS => {
                        self.zones.push(Zone { who, kind: ZoneKind::Hurt, until: tick + tl.ticks, next: tick, x, y, r: tl.radius, line: None, per_sec: tl.damage_per_sec, hk: HK_TOOL, element: NOBODY, mult: false });
                        (TK_CALTROPS, d)
                    }
                    T_BOMB | T_DYNAMITE => {
                        self.blasts.push(Blast { who, at: tick + tl.fuse, x, y, r: tl.radius, dmg: tl.damage, hk: HK_TOOL, element: NOBODY, mult: false });
                        (if tool == T_BOMB { TK_BOMB } else { TK_DYNAMITE }, d)
                    }
                    _ => return no(rel, R_BAD_INPUT),
                };
                shout(&sh, step, idx, S_THROWN, p.x, p.y, HEAR, NOBODY, body::thrown(p.id, tk, NOBODY, p.x, p.y, aim, shown.min(255.0) as u8));
            }
            C_SHOP => {
                let (Some(kind), Some(id), Some(count), true) = (r.u8(), r.u8(), r.u8(), r.done()) else { return no(rel, R_BAD_INPUT) };
                if let Err(why) = shop(p, kind, id, count) {
                    return no(rel, why);
                }
                p.dirty |= DIRTY_PROFILE | DIRTY_LOOK;
            }
            C_WEAR => {
                let (Some(outfit), Some(pet), true) = (r.u8(), r.u8(), r.done()) else { return no(rel, R_BAD_INPUT) };
                let other_clan = t.outfits.get(outfit as usize).is_some_and(|o| o.clan.is_some_and(|c| c != p.prof.clan));
                if !p.prof.owns_outfit(outfit) || other_clan || (pet != NO_PET && !p.prof.owns_pet(pet)) {
                    return no(rel, R_NEED_ITEM);
                }
                p.prof.outfit = outfit;
                p.prof.pet = pet;
                p.dirty |= DIRTY_PROFILE | DIRTY_LOOK;
            }
            C_CHAT => {
                let (Some(channel), Some(text), true) = (r.u8(), r.str(), r.done()) else { return no(rel, R_BAD_INPUT) };
                let c = &t.chat;
                let text = text.trim();
                if channel > 2 || text.is_empty() || text.len() > c.max_len || text.chars().any(|ch| ch.is_control()) {
                    return no(rel, R_BAD_INPUT);
                }
                if tick < p.chat_ready[channel as usize] {
                    return no(rel, R_TOO_FAST);
                }
                p.chat_ready[channel as usize] = tick + [SAY_EVERY, c.clan_every, c.world_every][channel as usize];
                let b = body::chat(p.id, channel, text);
                match channel {
                    0 => shout(&sh, step, idx, S_CHAT, p.x, p.y, c.say_reach, NOBODY, b),
                    1 => shout(&sh, step, idx, S_CHAT, p.x, p.y, EVERYONE, p.prof.clan, b),
                    _ => shout(&sh, step, idx, S_CHAT, p.x, p.y, EVERYONE, NOBODY, b),
                }
            }
            C_EMOTE => {
                let (Some(emote), true) = (r.u8(), r.done()) else { return no(rel, R_BAD_INPUT) };
                if emote >= t.emotes {
                    return no(rel, R_BAD_INPUT);
                }
                if tick < p.emote_ready {
                    return no(rel, R_TOO_FAST);
                }
                p.emote_ready = tick + EMOTE_EVERY;
                shout(&sh, step, idx, S_EMOTE, p.x, p.y, HEAR, NOBODY, body::emote(p.id, emote));
            }
            C_EAT => {
                let (Some(food), true) = (r.u8(), r.done()) else { return no(rel, R_BAD_INPUT) };
                let Some(f) = t.food.get(food as usize) else { return no(rel, R_BAD_INPUT) };
                if p.spirit() {
                    return no(rel, R_SPIRIT);
                }
                if p.duel != 0 {
                    return no(rel, R_NOT_NOW);
                }
                if tick < p.food_ready {
                    return no(rel, R_COOLDOWN);
                }
                if p.prof.food[food as usize] == 0 {
                    return no(rel, R_NEED_ITEM);
                }
                p.food_ready = tick + t.combat.food_cooldown;
                p.prof.food[food as usize] -= 1;
                if f.heal > 0 {
                    p.hp = p.hp.saturating_add(f.heal).min(t.combat.hp);
                    p.dirty |= DIRTY_VITALS;
                }
                if f.haste_ticks > 0 {
                    p.haste_until = tick + f.haste_ticks;
                    p.wake = p.wake.min(p.haste_until);
                }
                if f.regen_ticks > 0 {
                    p.honey_until = tick + f.regen_ticks;
                    p.regen_at = tick;
                    p.wake = p.wake.min(tick);
                }
                if f.ryo_max > 0 {
                    let ryo = self.rng.below(f.ryo_max + 1);
                    if ryo > 0 {
                        p.prof.ryo += ryo as u64;
                        pack::reward(rel, RW_RYO, 0, ryo);
                    }
                }
                if p.hp < t.combat.hp {
                    p.wake = p.wake.min(p.regen_at);
                }
                p.dirty |= DIRTY_PROFILE;
            }
            C_RALLY => {
                let (Some(x), Some(y), true) = (r.f32(), r.f32(), r.done()) else { return no(rel, R_BAD_INPUT) };
                let size = core().world.size as f32;
                if !(x.is_finite() && y.is_finite() && (0.0..=size).contains(&x) && (0.0..=size).contains(&y)) {
                    return no(rel, R_BAD_INPUT);
                }
                if tick < p.rally_ready {
                    return no(rel, R_COOLDOWN);
                }
                p.rally_ready = tick + t.rally.cooldown;
                shout(&sh, step, idx, S_RALLY, p.x, p.y, t.rally.reach, p.prof.clan, body::rally(p.id, x, y));
            }
            C_DUEL => self.duel_op(p, rel, r),
            C_QUEST => {
                let (Some(qop), Some(i), true) = (r.u8(), r.u8(), r.done()) else { return no(rel, R_BAD_INPUT) };
                roll_quests(&sh, p, tick);
                let Some(q) = p.prof.quests.get(i as usize).copied() else { return no(rel, R_BAD_INPUT) };
                let [ex, ey] = t.places.villages[p.prof.clan as usize].elder;
                let near = (p.x - ex).hypot(p.y - ey) <= t.places.near;
                match qop {
                    QO_ACCEPT => {
                        if q.state != QS_OFFERED {
                            return no(rel, R_NOT_NOW);
                        }
                        if !near {
                            return no(rel, R_TOO_FAR);
                        }
                        p.prof.quests[i as usize].state = QS_ACTIVE;
                    }
                    QO_HAND_IN => {
                        if q.state != QS_DONE {
                            return no(rel, R_NOT_NOW);
                        }
                        if !near {
                            return no(rel, R_TOO_FAR);
                        }
                        p.prof.quests[i as usize].state = QS_HANDED;
                        let k = &t.quests.kinds[q.kind as usize];
                        p.prof.ryo += k.ryo as u64;
                        p.prof.scrolls = p.prof.scrolls.saturating_add(k.scrolls);
                        if k.merit > 0 {
                            add_merit(&sh, p, k.merit);
                        }
                        pack::reward(rel, RW_QUEST, q.kind, k.ryo);
                        p.dirty |= DIRTY_PROFILE;
                    }
                    QO_DROP => {
                        if q.state != QS_ACTIVE && q.state != QS_DONE {
                            return no(rel, R_NOT_NOW);
                        }
                        p.prof.quests[i as usize] = crate::game::Quest { kind: q.kind, state: QS_OFFERED, progress: 0 };
                    }
                    _ => return no(rel, R_BAD_INPUT),
                }
                p.dirty |= DIRTY_QUESTS;
            }
            C_ARCADE => self.arcade(p, rel, payload),
            C_DEV => self.dev_op(p, rel, r),
            _ => {}
        }
    }

    /// DUEL: challenge, accept, decline, bet.
    fn duel_op(&mut self, p: &mut Player, rel: &mut Vec<u8>, mut r: Rd) {
        let (tick, step, idx, t, sh) = (self.tick, self.step, self.idx, table(), self.sh.clone());
        let no = |rel: &mut Vec<u8>, why: u8| pack::reject(rel, C_DUEL, why);
        let Some(op) = r.u8() else { return no(rel, R_BAD_INPUT) };
        let d = &t.duel;
        let me = (p.slot as u32, p.id);
        if p.pending.is_some() { return no(rel, R_NOT_NOW); }
        let [x, y] = t.places.hidden.duel_yard;
        let in_yard = |px: f32, py: f32| (px - x).hypot(py - y) <= t.places.near;
        let eligible = |g: usize| unsafe {
            flag_mode(sh.world.grec.get(g)[12]) == MODE_NORMAL
                && in_yard(sh.world.gx.get(g), sh.world.gy.get(g))
        };
        match op {
            DU_CHALLENGE => {
                let (Some(target), Some(stake), true) = (r.u32(), r.u16(), r.done()) else { return no(rel, R_BAD_INPUT) };
                if p.spirit() {
                    return no(rel, R_SPIRIT);
                }
                if stake as u32 > d.max_bet { return no(rel, R_BAD_INPUT); }
                if !in_yard(p.x, p.y) { return no(rel, R_TOO_FAR); }
                if mode_of(p, tick) != MODE_NORMAL || target == p.id {
                    return no(rel, R_NOT_NOW);
                }
                if p.prof.ryo < stake as u64 {
                    return no(rel, R_NO_RYO);
                }
                let Some(g) = find_near(&sh, p.x, p.y, d.reach, target) else { return no(rel, R_TOO_FAR) };
                let slot = unsafe { sh.world.gslot.get(g) };
                if !eligible(g) { return no(rel, R_NOT_NOW); }
                let mut a = sh.duels.lock();
                if a.busy(p.id) || a.busy(target) {
                    return no(rel, R_NOT_NOW);
                }
                p.prof.ryo -= stake as u64;
                p.dirty |= DIRTY_PROFILE;
                a.challenges.push(Challenge { profile: p.prof.token, a: me, b: (slot, target), stake: stake as u32, until: tick + d.accept_ticks });
                sh.duels.touch(&a);
                drop(a);
                let mut b = Vec::with_capacity(7);
                b.u8(DU_CHALLENGE).u32(p.id).u16(stake);
                let m = Mail::frame(slot, target, S_DUEL, &b);
                unsafe { sh.post.outbox(step, idx, slot as usize / sh.per).push(m) };
            }
            DU_ACCEPT | DU_DECLINE => {
                let (Some(from), true) = (r.u32(), r.done()) else { return no(rel, R_BAD_INPUT) };
                let mut a = sh.duels.lock();
                let Some(k) = a.challenges.iter().position(|c| c.a.1 == from && c.b.1 == p.id) else { return no(rel, R_NOT_NOW) };
                let c = a.challenges.swap_remove(k);
                let stake = c.stake;
                let refused = if op == DU_DECLINE {
                    Some(0)
                } else if tick >= c.until || mode_of(p, tick) != MODE_NORMAL || a.busy(from) || a.busy(p.id) {
                    Some(R_NOT_NOW)
                } else if p.prof.ryo < stake as u64 {
                    Some(R_NO_RYO)
                } else if !in_yard(p.x, p.y) || !find_near(&sh, p.x, p.y, d.reach, from).is_some_and(eligible) {
                    Some(R_TOO_FAR)
                } else {
                    None
                };
                if let Some(reason) = refused {
                    sh.duels.touch(&a);
                    drop(a);
                    cancel(&sh, step, idx, &c, if reason == 0 { 0 } else { 1 });
                    if reason != 0 { no(rel, reason); }
                    return;
                }
                p.prof.ryo -= stake as u64;
                a.next = a.next.wrapping_add(1).max(1);
                let id = a.next;
                a.fights.push(Fight { profiles: [c.profile, p.prof.token], id, a: c.a, b: me, stake, started: tick, outside_until: [0; 2], x: p.x, y: p.y, bets: Vec::new() });
                sh.duels.touch(&a);
                drop(a);
                start_duel(p, id, c.a.1);
                unsafe { sh.post.outbox(step, idx, c.a.0 as usize / sh.per).push(Mail::DuelOn { slot: c.a.0, id: c.a.1, duel: id, foe: p.id }) };
                let mut b = Vec::with_capacity(15);
                b.u8(DU_STARTED).u32(id).u32(c.a.1).u32(p.id).u16(stake.min(u16::MAX as u32) as u16);
                pack::frame(rel, S_DUEL, &b);
                unsafe { sh.post.outbox(step, idx, c.a.0 as usize / sh.per).push(Mail::frame(c.a.0, c.a.1, S_DUEL, &b)) };
                shout(&sh, step, idx, S_DUEL, p.x, p.y, d.crowd_reach, NOBODY, b);
                shout(&sh, step, idx, S_ANNOUNCE, p.x, p.y, EVERYONE, NOBODY, body::announce(AN_DUEL, c.a.1, p.id, stake.min(u16::MAX as u32) as u16));
            }
            DU_BET => {
                let (Some(duel), Some(on), Some(amount), true) = (r.u32(), r.u32(), r.u16(), r.done()) else { return no(rel, R_BAD_INPUT) };
                let amount = amount as u32;
                if amount == 0 || amount > d.max_bet {
                    return no(rel, R_BAD_INPUT);
                }
                if p.prof.ryo < amount as u64 {
                    return no(rel, R_NO_RYO);
                }
                let mut a = sh.duels.lock();
                let Some(f) = a.fights.iter_mut().find(|f| f.id == duel) else { return no(rel, R_NOT_NOW) };
                if on != f.a.1 && on != f.b.1 {
                    return no(rel, R_BAD_INPUT);
                }
                if p.id == f.a.1 || p.id == f.b.1 || tick >= f.started + d.bet_ticks
                    || f.profiles.contains(&p.prof.token) || f.bets.iter().any(|b| b.profile == p.prof.token || b.who.1 == p.id) {
                    return no(rel, R_NOT_NOW);
                }
                if (p.x - f.x).hypot(p.y - f.y) > d.crowd_reach {
                    return no(rel, R_TOO_FAR);
                }
                p.prof.ryo -= amount as u64;
                p.dirty |= DIRTY_PROFILE;
                f.bets.push(crate::board::Bet { who: me, profile: p.prof.token, on, amount });
                let b = bets_frame(f);
                let (fx, fy) = (f.x, f.y);
                drop(a);
                shout(&sh, step, idx, S_DUEL, fx, fy, d.crowd_reach, NOBODY, b);
            }
            _ => no(rel, R_BAD_INPUT),
        }
    }
}

/// Why this player can't throw or cast now, if it can't.
fn can_fight(p: &Player, tick: u32, cd: usize) -> Option<u8> {
    if p.spirit() {
        Some(R_SPIRIT)
    } else if tick < p.rooted_until {
        Some(R_ROOTED)
    } else if tick < p.ready[cd] {
        Some(R_COOLDOWN)
    } else {
        None
    }
}

/// A cooldown starts (noodles shorten it), and COOLDOWNS says so.
fn start_cd(p: &mut Player, tick: u32, cd: usize, ticks: u32) {
    let haste = if p.duel == 0 && tick < p.haste_until { table().food.iter().map(|f| f.haste).filter(|&h| h > 0.0).fold(1.0f32, f32::min) } else { 1.0 };
    p.ready[cd] = tick + ((ticks as f32 * haste).round() as u32).max(1);
    p.dirty |= DIRTY_COOLDOWNS;
}

/// The arm pose, facing the aim; throwing or casting ends the smoke.
fn act(p: &mut Player, tick: u32, aim: u8) {
    let (ax, ay) = aim_vec(aim);
    p.facing = facing_of(ax, ay);
    p.act_until = tick + POSE_TICKS;
    if p.hidden_until > tick {
        p.hidden_until = 0;
        p.dirty |= DIRTY_VITALS;
    }
}

/// Chain lightning: the nearest foe to where it lands, then the nearest not yet struck within a jump, and so on.
#[allow(clippy::too_many_arguments)]
/// True when it struck an oni.
fn chain(sh: &Shared, step: u32, idx: usize, who: &Who, x: f32, y: f32, dmg: f32, jumps: u8, range: f32) -> bool {
    let w = &sh.world;
    let (gid, gslot, grec, gx, gy) = unsafe { (w.gid.slice(), w.gslot.slice(), w.grec.slice(), w.gx.slice(), w.gy.slice()) };
    let reach = range * (jumps as f32 + 1.0);
    // (x, y, id, grid index or usize::MAX for a mob, clan)
    let mut cand: Vec<(f32, f32, u32, usize, u8)> = Vec::new();
    view::scan(w, x, y, reach, |g, d2| {
        if d2 <= reach * reach && who.may_hit(gid[g], grec[g][12]) {
            cand.push((gx[g], gy[g], gid[g], g, flag_clan(grec[g][12])));
        }
    });
    if who.may_hit_mobs() {
        let (recs, _) = unsafe { sh.mobs.get(step.wrapping_sub(1)) };
        for m in recs.iter().filter(|m| (m.x - x).hypot(m.y - y) <= reach) {
            cand.push((m.x, m.y, m.id, usize::MAX, NOBODY));
        }
    }
    let t = table();
    let mut struck = Vec::new();
    let (mut cx, mut cy) = (x, y);
    for _ in 0..=jumps {
        let best = cand.iter().enumerate().map(|(k, c)| (k, (c.0 - cx).hypot(c.1 - cy))).filter(|&(_, d)| d <= range).min_by(|a, b| a.1.total_cmp(&b.1));
        let Some((k, _)) = best else { break };
        let (px, py, id, g, clan) = cand.swap_remove(k);
        if g == usize::MAX {
            mob_hit(sh, step, idx, who, id, dmg.round() as u16, HK_SECOND, who.clan, &mut struck);
        } else {
            let m = if who.duel == 0 { t.mult(who.clan, clan) } else { 1.0 };
            hurt(sh, step, idx, who, gslot[g], id, (dmg * m).round().clamp(1.0, 255.0) as u8, HK_SECOND, who.clan);
        }
        (cx, cy) = (px, py);
    }
    !struck.is_empty()
}

/// SHOP: buy an outfit, a pet, tools, food, or learn a scroll. Must stand at a shop (a dojo for scrolls).
fn shop(p: &mut Player, kind: u8, id: u8, count: u8) -> Result<(), u8> {
    let t = table();
    let (px, py) = (p.x, p.y);
    let near = |mut spots: Box<dyn Iterator<Item = [f32; 2]> + '_>| spots.any(|[x, y]| (px - x).hypot(py - y) <= t.places.near);
    let at_shop = near(Box::new(t.shops().chain([t.places.hidden.teahouse])));
    let pay = |p: &mut Player, price: u64| -> Result<(), u8> {
        if p.prof.ryo < price {
            return Err(R_NO_RYO);
        }
        p.prof.ryo -= price;
        Ok(())
    };
    match kind {
        SH_OUTFIT => {
            let o = t.outfits.get(id as usize).ok_or(R_BAD_INPUT)?;
            if o.clan.is_some_and(|c| c != p.prof.clan) {
                return Err(R_NOT_NOW);
            }
            if p.prof.owns_outfit(id) {
                return Err(R_OWNED);
            }
            if !at_shop {
                return Err(R_TOO_FAR);
            }
            pay(p, o.price as u64)?;
            p.prof.outfits |= 1 << id;
            p.prof.outfit = id;
        }
        SH_PET => {
            let pet = t.pets.get(id as usize).ok_or(R_BAD_INPUT)?;
            if p.prof.owns_pet(id) {
                return Err(R_OWNED);
            }
            if !at_shop {
                return Err(R_TOO_FAR);
            }
            pay(p, pet.price as u64)?;
            p.prof.pets |= 1 << id;
            p.prof.pet = id;
        }
        SH_TOOL | SH_FOOD => {
            let (price, have, max) = if kind == SH_TOOL {
                (t.combat.tools.get(id as usize).ok_or(R_BAD_INPUT)?.price, p.prof.tools[id as usize], t.combat.max_tools)
            } else {
                (t.food.get(id as usize).ok_or(R_BAD_INPUT)?.price, p.prof.food[id as usize], t.max_food)
            };
            if count == 0 {
                return Err(R_BAD_INPUT);
            }
            if have as u32 + count as u32 > max as u32 {
                return Err(R_FULL);
            }
            if !at_shop {
                return Err(R_TOO_FAR);
            }
            pay(p, price as u64 * count as u64)?;
            if kind == SH_TOOL {
                p.prof.tools[id as usize] += count;
            } else {
                p.prof.food[id as usize] += count;
            }
        }
        SH_SCROLL => {
            let sc = t.scrolls.get(id as usize).ok_or(R_BAD_INPUT)?;
            if p.prof.learnt(id) {
                return Err(R_OWNED);
            }
            if !near(Box::new(t.dojos())) {
                return Err(R_TOO_FAR);
            }
            if p.prof.scrolls < sc.cost {
                return Err(R_NEED_SCROLLS);
            }
            p.prof.scrolls -= sc.cost;
            p.prof.learnt |= 1 << id;
        }
        _ => return Err(R_BAD_INPUT),
    }
    Ok(())
}

impl Worker {
    #[cold]
    fn arcade(&self, p: &mut Player, rel: &mut Vec<u8>, payload: &[u8]) {
        use crate::arcade::{Arcade, Request, SERVICE};
        if payload.len() < 5 || payload.len() > 1289 || payload[0] / 4 >= 5 || payload[0] % 4 == 3 {
            return pack::reject(rel, C_ARCADE, R_BAD_INPUT);
        }
        let deny = |rel: &mut Vec<u8>, reason| {
            let mut body = payload[..5].to_vec();
            body.push(reason);
            pack::frame(rel, S_ARCADE, &body);
        };
        if p.pending.is_some() { return deny(rel, R_NOT_NOW); }
        // Standings are readable from the island menu. Runs still require the matching dojo.
        if payload[0] % 4 != 2 {
            let places = &table().places;
            let game = payload[0] / 4;
            let dojo = if game == 1 {
                places.hidden.dojo
            } else {
                let clan = [3, 0, 2, 1, 0][game as usize];
                let Some(v) = places.villages.iter().find(|v| v.clan == clan) else { return deny(rel, R_NOT_NOW) };
                v.dojo
            };
            if (p.x - dojo[0]).hypot(p.y - dojo[1]) > places.near { return deny(rel, R_TOO_FAR); }
            if p.spirit() || p.duel != 0 { return deny(rel, R_NOT_NOW); }
        }
        if p.prof.owner == 0 {
            p.prof.owner = crate::saves::identity().1;
        }
        let service = SERVICE.get_or_init(|| Arcade::new(self.sh.workers, self.sh.dev));
        if !service.enqueue(Request {
            owner: p.prof.owner, worker: self.idx, slot: p.slot as u32, id: p.id, token: p.prof.token, clan: p.prof.clan,
            name: unsafe { self.sh.world.name.get(p.slot) }, at: Instant::now(), body: payload.to_vec(),
        }) {
            deny(rel, R_FULL);
        }
    }

    #[cold]
    pub(super) fn arcade_replies(&mut self, service: &crate::arcade::Arcade) {
        for mut reply in service.drain(self.idx) {
            let session = self.sess_idx(reply.slot, reply.id).and_then(|i| self.sessions[i].as_mut())
                .filter(|s| s.player.as_ref().is_some_and(|p| p.prof.token == reply.token));
            let Some(s) = session else {
                if let Some((day, game, score)) = reply.progress.filter(|v| v.2 > 0) {
                    self.sh.vault.credit(reply.token, crate::post::Credit::Score { day, game, score });
                }
                continue;
            };
            let p = s.player.as_mut().unwrap();
            if let Some((day, game, score)) = reply.progress {
                let earned = crate::post::Credit::Score { day, game, score }.apply(&mut p.prof, &mut reply.body);
                if earned > 0 {
                    p.dirty |= DIRTY_PROFILE;
                    pack::reward(&mut s.rel, RW_RYO, 0, earned);
                }
                if score > 0 && p.resumed {
                    self.sh.vault.save(&p.prof, true);
                }
            }
            pack::frame(&mut s.rel, S_ARCADE, &reply.body);
        }
    }
}
