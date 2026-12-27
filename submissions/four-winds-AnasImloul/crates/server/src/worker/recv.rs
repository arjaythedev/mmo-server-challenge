use super::spawn::spawn;
use super::*;
use crate::net;
use crate::post::Claim;
use crate::world::{Name, NAME_MAX};
use std::hash::BuildHasher;
use tide::core::unit_dir;
use tide::proto::{for_each_frame, Rd, C_HELLO, C_LAYER, C_MOVE, C_USE, EXT_FIRST, R_BAD_STATE, R_LAYER, R_LAYER_LOCKED, R_TOO_SOON};
use tide::udp::{HELLO_MIN, K_ACCEPT, K_BYE, K_CHALLENGE, K_CONNECT, K_DATA, K_HELLO, parse_data};

impl Worker {
    pub(super) fn receive(&mut self) {
        let mut rx = self.rx.take().unwrap();
        for q in 0..self.fds.len() {
            let fd = self.fds[q];
            for _ in 0..RX_ROUNDS {
                let n = rx.recv(fd);
                for i in 0..n {
                    let (addr, d) = rx.get(i);
                    if !d.is_empty() {
                        self.on_datagram(q, addr, d);
                    }
                }
                if n < rx.capacity() {
                    break;
                }
            }
        }
        self.rx = Some(rx);
    }

    pub(super) fn epoch(&self) -> u64 {
        self.sh.start.elapsed().as_secs() / 10
    }

    pub(super) fn cookie(&self, q: usize, addr: SocketAddrV4, nonce: u64, epoch: u64) -> u64 {
        self.secret.hash_one((q, addr, nonce, epoch))
    }

    pub(super) fn accept(&self, q: usize, addr: SocketAddrV4, nonce: u64, session: u32) {
        let mut r = [0u8; 13];
        r[0] = K_ACCEPT;
        r[1..9].copy_from_slice(&nonce.to_le_bytes());
        r[9..13].copy_from_slice(&session.to_le_bytes());
        net::send_to(self.fds[q], addr, &r);
    }

    pub(super) fn on_datagram(&mut self, q: usize, addr: SocketAddrV4, d: &[u8]) {
        let u64at = |i: usize| u64::from_le_bytes(d[i..i + 8].try_into().unwrap());
        match d[0] {
            K_HELLO if d.len() >= HELLO_MIN => {
                let nonce = u64at(1);
                let mut r = [0u8; 17];
                r[0] = K_CHALLENGE;
                r[1..9].copy_from_slice(&nonce.to_le_bytes());
                r[9..17].copy_from_slice(&self.cookie(q, addr, nonce, self.epoch()).to_le_bytes());
                net::send_to(self.fds[q], addr, &r);
            }
            K_CONNECT if d.len() >= 17 => {
                let (nonce, cookie) = (u64at(1), u64at(9));
                let e = self.epoch();
                if cookie != self.cookie(q, addr, nonce, e) && cookie != self.cookie(q, addr, nonce, e.wrapping_sub(1)) {
                    return;
                }
                if let Some(&i) = self.by_addr.get(&(q, addr)) {
                    let s = self.sessions[i].as_ref().unwrap();
                    if s.nonce == nonce {
                        // our ACCEPT was lost
                        self.accept(q, addr, nonce, s.id);
                        return;
                    }
                    self.close(i, false);
                }
                let id = (self.cookie(q, addr, nonce, u64::MAX) as u32) | 1;
                let mut s = Session::new(q, addr, id, nonce, self.tick);
                let i = match self.free_sess.pop() {
                    Some(i) => i,
                    None => {
                        self.sessions.push(None);
                        self.sessions.len() - 1
                    }
                };
                s.idx = i;
                self.sessions[i] = Some(s);
                self.by_addr.insert((q, addr), i);
                self.accept(q, addr, nonce, id);
            }
            K_DATA => self.on_data(q, addr, d),
            K_BYE if d.len() >= 5 => {
                let id = u32::from_le_bytes(d[1..5].try_into().unwrap());
                if let Some(&i) = self.by_addr.get(&(q, addr)) {
                    if self.sessions[i].as_ref().is_some_and(|s| s.id == id) {
                        self.close(i, false);
                    }
                }
            }
            _ => {}
        }
    }

    pub(super) fn on_data(&mut self, q: usize, addr: SocketAddrV4, d: &[u8]) {
        let Some(&i) = self.by_addr.get(&(q, addr)) else { return };
        let Some(data) = parse_data(d) else { return };
        let mut s = self.sessions[i].take().unwrap();
        if data.session != s.id || s.kill {
            self.sessions[i] = Some(s);
            return;
        }
        s.last_rx = self.tick;
        s.bytes += d.len();
        s.on_ack(data.ack, &mut self.pool);
        let mut ok = s.bytes <= MAX_BYTES_PER_TICK;
        for (seq, body) in data.rel {
            if !ok {
                break;
            }
            if seq < s.recv_next {
                continue;
            }
            if seq > s.recv_next {
                if s.ooo.len() < OOO_MAX {
                    s.ooo.entry(seq).or_insert_with(|| body.to_vec());
                }
                continue;
            }
            ok = self.deliver(&mut s, body);
            s.recv_next += 1;
            while ok {
                let next = s.recv_next;
                let Some(b) = s.ooo.remove(&next) else { break };
                ok = self.deliver(&mut s, &b);
                s.recv_next += 1;
            }
        }
        if !ok || s.msgs > MAX_MSGS_PER_TICK {
            s.kill = true;
        }
        self.sessions[i] = Some(s);
    }

    /// One reliable message from a client. False on a malformed core frame.
    pub(super) fn deliver(&mut self, s: &mut Session, body: &[u8]) -> bool {
        let mut count = 0;
        let res = for_each_frame(body, |op, p| {
            count += 1;
            self.apply(s, op, p)
        });
        s.msgs += count;
        matches!(res, Ok(used) if used == body.len())
    }

    pub(super) fn apply(&mut self, s: &mut Session, op: u8, payload: &[u8]) -> bool {
        if op >= EXT_FIRST {
            self.ext(s, op, payload);
            return true;
        }
        let mut r = Rd::new(payload);
        if op == C_HELLO {
            let Some(name) = r.str() else { return false };
            if !r.done() {
                return false;
            }
            if s.player.is_some() {
                pack::reject(&mut s.rel, C_HELLO, R_BAD_STATE);
            } else {
                self.join(s, name);
            }
            return true;
        }
        // a core frame before HELLO is a protocol error
        let Some(p) = s.player.as_mut() else { return false };
        let tick = self.tick;
        match op {
            C_MOVE => {
                let (Some(seq), Some(dx), Some(dy)) = (r.u32(), r.f32(), r.f32()) else { return false };
                if !r.done() {
                    return false;
                }
                p.move_seq = seq;
                p.dir = unit_dir(dx, dy);
            }
            C_USE => {
                let Some(seq) = r.u32() else { return false };
                if !r.done() {
                    return false;
                }
                let c = core();
                if p.last_use.is_some_and(|t| tick.wrapping_sub(t) < c.use_.cooldown_ticks) {
                    pack::reject(&mut s.rel, C_USE, R_TOO_SOON);
                } else {
                    p.last_use = Some(tick);
                    let i = c.roll(self.rng.f64());
                    let reward = c.use_.outcomes[i].reward;
                    p.prof.balance += reward;
                    pack::result(&mut s.rel, seq, i as u16, p.prof.balance);
                    fortune(p, &mut s.rel, &mut self.rng, i, reward);
                }
            }
            C_LAYER => {
                let (Some(_seq), Some(layer)) = (r.u32(), r.u8()) else { return false };
                if !r.done() {
                    return false;
                }
                let map = &self.sh.map;
                if !map.allowed_at(p.x, p.y, layer) {
                    pack::reject(&mut s.rel, C_LAYER, R_LAYER);
                } else if !map.is_free(layer) && !p.prof.has_layer(layer) {
                    pack::reject(&mut s.rel, C_LAYER, R_LAYER_LOCKED);
                } else {
                    p.layer = layer;
                }
            }
            _ => return false,
        }
        true
    }

    pub(super) fn join(&mut self, s: &mut Session, name: &str) {
        let slot = match self.slots_free.pop() {
            Some(sl) => sl,
            None if self.slots.start < self.slots.end => {
                self.slots.start += 1;
                self.slots.start - 1
            }
            None => {
                s.kill = true; // full
                return;
            }
        };
        let id = self.sh.next_id.fetch_add(1, Relaxed);
        let name = clean_name(name, id);
        let tick = self.tick;
        let t = table();
        let clan = (id % CLANS as u32) as u8;
        // a RESUME that came before HELLO: the profile it finds decides where this ninja appears
        let mut resumed = None;
        let mut pending = None;
        let asked = s.resume.is_some();
        if let Some(token) = s.resume.take() {
            match self.sh.vault.claim(token, self.idx, id) {
                Claim::Got(prof) => resumed = Some(prof),
                Claim::Wait => pending = Some((token, tick + CLAIM_TICKS)),
                Claim::Miss => {}
            }
        }
        let token = loop {
            let t = self.rng.next_u64();
            if t != 0 {
                break t;
            }
        };
        let (x, y) = spawn(&self.sh.map, &mut self.rng);
        let w = &self.sh.world;
        unsafe {
            w.alive.set(slot, 1);
            w.id.set(slot, id);
            w.name.set(slot, name);
            w.info.set(slot, pack::Info::new(id, &name));
            w.x.set(slot, x);
            w.y.set(slot, y);
            w.rec.set(slot, encode_rec(id, x, y, clan << 6));
            w.look.set(slot, clan as u32);
            w.look_until.set(slot, 0);
        }
        pack::welcome(&mut s.rel, id, tick, x, y, &name[1..1 + name[0] as usize]);
        pack::hotspot(&mut s.rel, tick, self.hot.x as f32, self.hot.y as f32, core().hotspot.radius as f32);
        pack::banners(&mut s.rel, &self.sh.board.banner_list());
        s.rel.extend_from_slice(&season_frame(&self.sh.board));
        if self.sh.raid.live.load(Relaxed) {
            let rv = &self.sh.raid;
            let to_start = rv.start.load(Relaxed).saturating_sub(tick).min(u16::MAX as u32) as u16;
            pack::raid(&mut s.rel, rv.state.load(Relaxed), rv.boss.load(Relaxed), rv.clan.load(Relaxed), rv.oni_id.load(Relaxed), rv.hp_pct.load(Relaxed), to_start);
        }
        self.slot_sess[slot - self.slot_base] = s.idx as u32;
        let mut p = Player {
            slot,
            id,
            x,
            y,
            dir: (0.0, 0.0),
            layer: 0,
            flags: clan << 6,
            move_seq: 0,
            last_use: None,
            vis: Vec::new(),
            full_at: NEVER,
            full_pos: (0.0, 0.0),
            phase: ((FAR_EVERY - id % FAR_EVERY) % FAR_EVERY) as u8,
            cost: 0,
            mobs_seen: Vec::new(),
            hp: t.combat.hp,
            spirit_until: 0,
            hidden_until: 0,
            rooted_until: 0,
            hurt_at: 0,
            regen_at: 0,
            honey_until: 0,
            haste_until: 0,
            ready: [0; 5],
            food_ready: 0,
            act_until: 0,
            hurt_until: 0,
            facing: 0,
            wake: u32::MAX,
            chat_ready: [0; 3],
            emote_ready: 0,
            rally_ready: 0,
            resumed: asked,
            pending,
            prof: Profile::new(token, clan),
            look: clan as u32,
            bounty: 0,
            duel: 0,
            foe: 0,
            outside_yard: false,
            dirty: if pending.is_some() { 0 } else { DIRTY_PROFILE | DIRTY_QUESTS },
            struck_raid: 0,
            dev: 0,
        };
        match resumed {
            Some(prof) => restore(&self.sh, &mut p, prof, tick),
            None => {
                roll_quests(&self.sh, &mut p, tick);
                if pending.is_none() && p.resumed {
                    p.prof.issue_identity();
                    self.sh.vault.hold(&mut p.prof, self.idx, id);
                }
            }
        }
        let kage = self.kage;
        flush(&self.sh, &mut p, &mut s.rel, &mut s.unrel, tick, &kage);
        s.player = Some(p);
        self.online += 1;
    }

    /// Close the sessions whose profile a RESUME elsewhere has claimed.
    pub(super) fn evict(&mut self) {
        let mut ids = std::mem::take(&mut self.evict_ids);
        let credits = self.sh.vault.events(self.idx, &mut ids);
        for id in ids.drain(..) {
            let held = |s: &Option<Session>| s.as_ref().and_then(|s| s.player.as_ref()).is_some_and(|p| p.id == id);
            if let Some(i) = self.sessions.iter().position(held) {
                self.close(i, true);
            }
        }
        self.evict_ids = ids;
        if !credits.is_empty() {
            self.deliver_credits(Some(&credits));
        }
    }

    pub(super) fn sweep(&mut self) {
        let tick = self.tick;
        for i in 0..self.sessions.len() {
            let Some(s) = &self.sessions[i] else { continue };
            let idle = tick.wrapping_sub(s.last_rx) > IDLE_TICKS;
            let no_hello = s.player.is_none() && tick.wrapping_sub(s.created) > HELLO_TICKS;
            if s.kill || idle || no_hello {
                self.close(i, true);
            }
        }
    }

    pub(super) fn close(&mut self, i: usize, bye: bool) {
        let Some(mut s) = self.sessions[i].take() else { return };
        self.by_addr.remove(&(s.q, s.addr));
        if bye {
            let mut d = [0u8; 5];
            d[0] = K_BYE;
            d[1..5].copy_from_slice(&s.id.to_le_bytes());
            net::send_to(self.fds[s.q], s.addr, &d);
        }
        if let Some(p) = &mut s.player {
            unsafe { self.sh.world.alive.set(p.slot, 0) };
            if p.duel != 0 {
                duel_over(&self.sh, self.step, self.idx, p.duel, p.foe);
            }
            p.prof.ryo += forget_challenges(&self.sh, self.step, self.idx, p.id) as u64;
            // reusable from the next tick on: a slower worker may still read this slot's name
            self.slots_pending.push(p.slot);
            self.online -= 1;
            self.slot_sess[p.slot - self.slot_base] = NO_SESS;
            if let Some((token, _)) = p.pending {
                self.sh.vault.unclaim(token, p.id);
            }
            if p.resumed && p.pending.is_none() {
                self.sh.vault.put(p.prof.clone(), p.id, self.tick);
            }
        }
        s.release(&mut self.pool);
        self.free_sess.push(i);
    }
}

/// Letters, digits, space, `_ - .` only; empty or longer than 16 bytes gets a
/// server-picked name. Stored as a length byte followed by the bytes.
pub(super) fn clean_name(name: &str, id: u32) -> Name {
    let kept: Vec<u8> = name.bytes().filter(|b| b.is_ascii_alphanumeric() || matches!(b, b' ' | b'_' | b'-' | b'.')).collect();
    let s = kept.trim_ascii();
    let fallback;
    let s = if s.is_empty() || s.len() > NAME_MAX {
        fallback = format!("p{id}");
        fallback.as_bytes()
    } else {
        s
    };
    let mut out = [0u8; NAME_MAX + 1];
    out[0] = s.len() as u8;
    out[1..1 + s.len()].copy_from_slice(s);
    out
}

/// USE is an omikuji: the fortune's reward goes to spendable ryo too, and a lucky one brings an outfit token.
fn fortune(p: &mut Player, rel: &mut Vec<u8>, rng: &mut SplitMix64, outcome: usize, reward: u64) {
    p.prof.ryo = p.prof.ryo.saturating_add(reward);
    pack::reward(rel, RW_FORTUNE, outcome as u8, reward.min(u32::MAX as u64) as u32);
    quest(p, QK_FORTUNES, 1);
    if outcome >= 3 {
        quest(p, QK_GREAT, 1);
    }
    if outcome >= table().fortune.token_from {
        give_token(p, rel, rng);
    }
    p.dirty |= DIRTY_PROFILE;
}

/// A player who left: challenges they made are off (their stake comes back to them, returned here), and so are
/// challenges made to them (the challenger's stake goes back by mail).
fn forget_challenges(sh: &Shared, step: u32, idx: usize, id: u32) -> u32 {
    if !sh.duels.busy.load(Relaxed) {
        return 0;
    }
    let mut a = sh.duels.lock();
    let mut mine = 0;
    a.challenges.retain(|c| {
        if c.a.1 == id {
            mine += c.stake;
            let mut body = [DU_CANCELLED, 0, 0, 0, 0, 2];
            body[1..5].copy_from_slice(&id.to_le_bytes());
            let m = Mail::frame(c.b.0, c.b.1, S_DUEL, &body);
            unsafe { sh.post.outbox(step, idx, c.b.0 as usize / sh.per).push(m) };
            false
        } else if c.b.1 == id {
            cancel(sh, step, idx, c, 2);
            false
        } else {
            true
        }
    });
    // An accept may have committed before DuelOn reached this session.
    let active = a.fights.iter().find(|f| f.a.1 == id || f.b.1 == id)
        .map(|f| (f.id, if f.a.1 == id { f.b.1 } else { f.a.1 }));
    sh.duels.touch(&a);
    drop(a);
    if let Some((duel, foe)) = active { duel_over(sh, step, idx, duel, foe); }
    mine
}
