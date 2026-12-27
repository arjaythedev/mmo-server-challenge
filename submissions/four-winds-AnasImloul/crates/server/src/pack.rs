use crate::board::{name_str, MobRec};
use crate::game::*;
use crate::world::Name;
use tide::proto::{begin, end, Put, S_HOTSPOT, S_INFO, S_LEAVE, S_REJECT, S_RESULT, S_WELCOME};

/// LEAVE ids per frame, so one frame fits a reliable message (REL_MAX).
const LEAVE_IDS: usize = 300;
/// MOBS records per frame, so one frame fits a datagram.
pub const MOBS_PER_FRAME: usize = 80;
/// MOB_GONE ids per frame.
const GONE_IDS: usize = 300;

fn put_name(out: &mut Vec<u8>, name: &[u8]) {
    out.push(name.len() as u8);
    out.extend_from_slice(name);
}

pub fn welcome(out: &mut Vec<u8>, id: u32, tick: u32, x: f32, y: f32, name: &[u8]) {
    let a = begin(out, S_WELCOME);
    out.u32(id).u32(tick).f32(x).f32(y);
    put_name(out, name);
    end(out, a);
}

pub fn hotspot(out: &mut Vec<u8>, tick: u32, x: f32, y: f32, r: f32) {
    let a = begin(out, S_HOTSPOT);
    out.u32(tick).f32(x).f32(y).f32(r);
    end(out, a);
}

pub fn result(out: &mut Vec<u8>, seq: u32, outcome: u16, balance: u64) {
    let a = begin(out, S_RESULT);
    out.u32(seq).u16(outcome).u64(balance);
    end(out, a);
}

pub fn reject(out: &mut Vec<u8>, op: u8, reason: u8) {
    let a = begin(out, S_REJECT);
    out.u8(op).u8(reason);
    end(out, a);
}

/// Complete wire frame, immutable for the lifetime of a player slot.
#[derive(Clone, Copy, Default)]
pub struct Info([u8; 8 + crate::world::NAME_MAX]);

impl Info {
    pub fn new(id: u32, name: &Name) -> Self {
        let mut b = Self::default();
        b.0[0] = 6 + name[0]; // opcode + id + length-prefixed name
        b.0[2] = S_INFO;
        b.0[3..7].copy_from_slice(&id.to_le_bytes());
        b.0[7..].copy_from_slice(name);
        b
    }

    pub fn bytes(&self) -> &[u8] {
        &self.0[..2 + self.0[0] as usize]
    }
}

#[test]
fn cached_info_matches_wire_encoder() {
    for n in 0..=crate::world::NAME_MAX {
        let mut name = [b'x'; crate::world::NAME_MAX + 1];
        name[0] = n as u8;
        let mut expected = Vec::new();
        let a = begin(&mut expected, S_INFO);
        expected.u32(0x78563412);
        put_name(&mut expected, &name[1..=n]);
        end(&mut expected, a);
        assert_eq!(Info::new(0x78563412, &name).bytes(), expected);
    }
}

pub fn leave(out: &mut Vec<u8>, tick: u32, ids: &[u32]) {
    for chunk in ids.chunks(LEAVE_IDS) {
        let a = begin(out, S_LEAVE);
        out.u32(tick).u16(chunk.len() as u16);
        for &id in chunk {
            out.u32(id);
        }
        end(out, a);
    }
}

/// Any frame from its opcode and payload.
pub fn frame(out: &mut Vec<u8>, op: u8, body: &[u8]) {
    let a = begin(out, op);
    out.extend_from_slice(body);
    end(out, a);
}

#[allow(clippy::too_many_arguments)]
pub fn profile(out: &mut Vec<u8>, p: &Profile, hp: u8, hp_max: u8, rank: u8) {
    let a = begin(out, S_PROFILE);
    out.u64(p.access.as_ref().map_or(p.token, |a| a.devices[0])).u8(p.clan).u8(p.picked as u8).u8(hp).u8(hp_max).u64(p.ryo).u16(p.scrolls).u32(p.merit).u8(rank).u8(p.learnt);
    out.u64(p.outfits).u32(p.pets).u8(p.outfit).u8(p.pet);
    for t in p.tools {
        out.u8(t);
    }
    for f in p.food {
        out.u8(f);
    }
    out.u32(p.kos).u32(p.shrines).u16(p.streak);
    end(out, a);
}

pub fn vitals(out: &mut Vec<u8>, hp: u8, mode: u8, spirit_left: u16, hidden_left: u8) {
    let a = begin(out, S_VITALS);
    out.u8(hp).u8(mode).u16(spirit_left).u8(hidden_left);
    end(out, a);
}

pub fn cooldowns(out: &mut Vec<u8>, left: [u16; 5]) {
    let a = begin(out, S_COOLDOWNS);
    for l in left {
        out.u16(l);
    }
    end(out, a);
}

pub fn look(out: &mut Vec<u8>, id: u32, look: u32) {
    let a = begin(out, S_LOOK);
    out.u32(id).u32(look);
    end(out, a);
}

pub fn reward(out: &mut Vec<u8>, kind: u8, id: u8, amount: u32) {
    let a = begin(out, S_REWARD);
    out.u8(kind).u8(id).u32(amount);
    end(out, a);
}

pub fn quests(out: &mut Vec<u8>, p: &Profile, reset: Option<u16>) {
    let a = begin(out, S_QUESTS);
    out.u8(p.quests.len() as u8);
    let t = crate::table::table();
    for q in &p.quests {
        let target = t.quests.kinds.get(q.kind as usize).map_or(1, |k| k.target);
        out.u8(q.kind).u8(target).u8(q.progress).u8(q.state);
    }
    if let Some(seconds) = reset { out.u16(seconds); }
    end(out, a);
}

pub fn banners(out: &mut Vec<u8>, b: &[u8; crate::board::REGIONS]) {
    frame(out, S_BANNERS, b);
}

pub fn season(out: &mut Vec<u8>, shrines: [u32; 4], kos: [u32; 4], names: &[Name; 4]) {
    let a = begin(out, S_SEASON);
    for s in shrines {
        out.u32(s);
    }
    for k in kos {
        out.u32(k);
    }
    for n in names {
        put_name(out, name_str(n));
    }
    end(out, a);
}

pub fn taken(out: &mut Vec<u8>, period: u32, clan: u8, region: u8, ryo: u16, scrolls: u8) {
    let a = begin(out, S_TAKEN);
    out.u32(period).u8(clan).u8(region).u16(ryo).u8(scrolls);
    end(out, a);
}

pub fn shrine(out: &mut Vec<u8>, period: u32, pts: [u16; 4], leader: u8, stand: [u8; 4]) {
    let a = begin(out, S_SHRINE);
    out.u32(period);
    for p in pts {
        out.u16(p);
    }
    out.u8(leader);
    for s in stand {
        out.u8(s);
    }
    end(out, a);
}

#[allow(clippy::too_many_arguments)]
pub fn raid(out: &mut Vec<u8>, state: u8, boss: u8, clan: u8, oni: u32, hp_pct: u8, to_start: u16) {
    let a = begin(out, S_RAID);
    out.u8(state).u8(boss).u8(clan).u32(oni).u8(hp_pct).u16(to_start);
    end(out, a);
}

/// MOBS frames for `recs`, as many as it takes.
pub fn mobs(out: &mut Vec<u8>, tick: u32, recs: &[MobRec]) {
    for chunk in recs.chunks(MOBS_PER_FRAME) {
        let a = begin(out, S_MOBS);
        out.u32(tick).u16(chunk.len() as u16);
        for m in chunk {
            out.u32(m.id).u8(m.kind).f32(m.x).f32(m.y).u8(m.facing).u8(m.hp_pct);
        }
        end(out, a);
    }
}

pub fn mob_gone(out: &mut Vec<u8>, ids: &[u32]) {
    for chunk in ids.chunks(GONE_IDS) {
        let a = begin(out, S_MOB_GONE);
        out.u16(chunk.len() as u16);
        for &id in chunk {
            out.u32(id);
        }
        end(out, a);
    }
}

/// Developer mode is on: the DEV_* switches set for this player.
pub fn dev(out: &mut Vec<u8>, on: u8) {
    frame(out, S_DEV, &[on]);
}

/// Bodies of the frames that travel as post lines (to everyone near a spot).
pub mod body {
    use tide::proto::Put;

    #[allow(clippy::too_many_arguments)]
    pub fn hit(target: u32, from: u32, dmg: u8, hp_pct: u8, kind: u8, element: u8) -> Vec<u8> {
        let mut b = Vec::with_capacity(12);
        b.u32(target).u32(from).u8(dmg).u8(hp_pct).u8(kind).u8(element);
        b
    }

    pub fn ko(victim: u32, by: u32, bounty: u16, victim_clan: u8, by_clan: u8) -> Vec<u8> {
        let mut b = Vec::with_capacity(12);
        b.u32(victim).u32(by).u16(bounty).u8(victim_clan).u8(by_clan);
        b
    }

    #[allow(clippy::too_many_arguments)]
    pub fn thrown(from: u32, kind: u8, element: u8, x: f32, y: f32, aim: u8, dist: u8) -> Vec<u8> {
        let mut b = Vec::with_capacity(16);
        b.u32(from).u8(kind).u8(element).f32(x).f32(y).u8(aim).u8(dist);
        b
    }

    pub fn announce(kind: u8, a: u32, bb: u32, n: u16) -> Vec<u8> {
        let mut b = Vec::with_capacity(11);
        b.u8(kind).u32(a).u32(bb).u16(n);
        b
    }

    pub fn chat(from: u32, channel: u8, text: &str) -> Vec<u8> {
        let mut b = Vec::with_capacity(6 + text.len());
        b.u32(from).u8(channel).str(text);
        b
    }

    pub fn emote(from: u32, emote: u8) -> Vec<u8> {
        let mut b = Vec::with_capacity(5);
        b.u32(from).u8(emote);
        b
    }

    pub fn rally(from: u32, x: f32, y: f32) -> Vec<u8> {
        let mut b = Vec::with_capacity(12);
        b.u32(from).f32(x).f32(y);
        b
    }
}
