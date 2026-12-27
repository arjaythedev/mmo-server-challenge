use super::*;
use ring::{digest, rand::{SecureRandom, SystemRandom}};
use serde::{Deserialize, Serialize};
use tide::proto::{Put, Rd};

#[derive(Default, Clone, Serialize, Deserialize)]
pub struct Access {
    pub devices: Vec<u64>,
    pub best: [u32; 5],
    key: Option<[u8; 32]>,
    name: String,
}

struct Recovery {
    old: [u8; 32],
    replacement: [u8; 32],
    expires: u32,
}

struct Link {
    source: u64,
    issuer: u32,
    expires: u32,
    guest: u32,
    check: u32,
    approved: Option<u64>,
    name: String,
}

#[derive(Default)]
pub(super) struct Index {
    devices: HashMap<u64, u64>,
    keys: HashMap<[u8; 32], u64>,
    links: HashMap<u32, Link>,
    recoveries: HashMap<u32, Recovery>,
    attempts: VecDeque<u32>,
    callers: HashMap<u32, u32>,
}

const INVALID: u8 = 1;
const WAIT: u8 = 2;
const SLOW: u8 = 3;
const LIMIT: u8 = 4;
const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

fn hash(raw: &str) -> [u8; 32] {
    digest::digest(&digest::SHA256, raw.as_bytes()).as_ref().try_into().unwrap()
}

fn key() -> String {
    let mut bytes = [0; 26];
    SystemRandom::new().fill(&mut bytes).expect("system randomness");
    bytes.iter().map(|b| ALPHABET[(b & 31) as usize] as char).collect()
}

impl Index {
    pub(super) fn register(&mut self, p: &mut Profile) {
        let a = p.access.get_or_insert_with(Default::default);
        if a.devices.is_empty() { a.devices.push(p.token); }
        for &d in &a.devices { self.devices.insert(d, p.token); }
        if let Some(h) = a.key { self.keys.insert(h, p.token); }
    }

    pub(super) fn forget(&mut self, p: &Profile) {
        if let Some(a) = &p.access {
            for d in &a.devices { self.devices.remove(d); }
            if let Some(h) = a.key { self.keys.remove(&h); }
        }
        self.links.retain(|_, l| l.source != p.token);
    }

    pub(super) fn resolve(&self, device: u64) -> Option<u64> {
        self.devices.get(&device).copied()
    }

    fn throttle(&mut self, now: u32, caller: u32) -> Result<(), u8> {
        while let Some(&t) = self.attempts.front() {
            if now.wrapping_sub(t) < 1200 { break; }
            self.attempts.pop_front();
        }
        if self.attempts.len() >= 240 || self.callers.get(&caller).is_some_and(|t| now.wrapping_sub(*t) < 15) {
            return Err(SLOW);
        }
        if self.callers.len() >= 240 { self.callers.retain(|_, t| now.wrapping_sub(*t) < 1200); }
        self.attempts.push_back(now);
        self.callers.insert(caller, now);
        Ok(())
    }

    fn replace(&mut self, p: &mut Profile, reset: bool, raw: &str) {
        self.forget(p);
        let a = p.access.as_mut().unwrap();
        if reset { a.devices = vec![crate::saves::identity().0]; }
        a.key = Some(hash(raw));
        self.register(p);
    }
}

impl Vault {
    pub fn account(&self, p: &mut Profile, id: u32, active: bool, name: String, tick: u32, op: u8, mut r: Rd, out: &mut Vec<u8>) -> Result<(), u8> {
        let mut k = self.inner.lock().unwrap();
        if self.saves.is_none() && op != 0 { return Err(5); }
        if matches!(op, 7 | 10 | 11) {
            let raw = r.str().filter(|s| s.len() == 26 && r.done()).ok_or(INVALID)?;
            let old = if op == 11 {
                let pending = k.access.recoveries.get(&id).ok_or(INVALID)?;
                if tick >= pending.expires || pending.replacement != hash(raw) { return Err(INVALID); }
                pending.old
            } else {
                k.access.throttle(tick, id)?;
                hash(raw)
            };
            let token = *k.access.keys.get(&old).ok_or(INVALID)?;
            if op == 10 {
                k.access.recoveries.retain(|_, pending| tick < pending.expires);
                if k.access.recoveries.len() >= 512 { return Err(LIMIT); }
                let next = key();
                k.access.recoveries.insert(id, Recovery { old, replacement: hash(&next), expires: tick + 6000 });
                out.str(&next);
                return Ok(());
            }
            if let Some(&holder) = k.live.get(&token) {
                if holder.1 == id { return Err(INVALID); }
                k.evict.push(holder);
                self.signal(&k);
                return Err(WAIT);
            }
            k.access.recoveries.remove(&id);
            let Kept { access, map, .. } = &mut *k;
            let (target, _) = map.get_mut(&token).ok_or(INVALID)?;
            let new_key = if op == 11 { raw.to_owned() } else { key() };
            access.replace(target, true, &new_key);
            self.save(target, true);
            let a = target.access.as_ref().unwrap();
            out.u64(a.devices[0]);
            if op == 7 { out.str(&new_key); }
            out.str(&a.name);
            return Ok(());
        }
        if op == 8 || op == 9 {
            if op == 8 { k.access.throttle(tick, id)?; }
            let code = r.u32().filter(|_| r.done()).ok_or(INVALID)?;
            let link = k.access.links.get_mut(&code).filter(|l| tick < l.expires).ok_or(INVALID)?;
            if op == 8 && link.guest == 0 { link.guest = id; }
            if link.guest != id { return Err(INVALID); }
            if op == 8 {
                out.u32(link.check);
            } else {
                let device = link.approved.ok_or(WAIT)?;
                out.u64(device).str(&link.name);
                k.access.links.remove(&code);
            }
            return Ok(());
        }
        if !active || !k.live.get(&p.token).is_some_and(|h| h.1 == id) { return Err(INVALID); }
        let a = p.access.as_mut().ok_or(INVALID)?;
        let idx = &mut k.access;
        match op {
            0 if r.done() => {
                out.u8(self.saves.is_some() as u8).u8(a.key.is_some() as u8).u8(a.devices.len() as u8);
                for &score in &a.best { out.u32(score); }
                return Ok(());
            }
            1 if r.done() => {
                idx.throttle(tick, id)?;
                a.name = name;
                let next = key();
                idx.replace(p, false, &next);
                out.str(&next);
            }
            2 if r.done() => {
                idx.throttle(tick, id)?;
                idx.links.retain(|_, l| tick < l.expires && l.source != p.token);
                if a.devices.len() >= 5 || idx.links.len() >= 512 { return Err(LIMIT); }
                let code = loop {
                    let n = (crate::saves::identity().0 % 1_000_000) as u32;
                    if !idx.links.contains_key(&n) { break n; }
                };
                idx.links.insert(code, Link { source: p.token, issuer: id, expires: tick + 6000, guest: 0,
                    check: (crate::saves::identity().0 % 10000) as u32, approved: None, name });
                out.u32(code);
                return Ok(());
            }
            3..=5 => {
                let code = r.u32().filter(|_| r.done()).ok_or(INVALID)?;
                let link = idx.links.get_mut(&code).filter(|l| l.source == p.token && l.issuer == id && tick < l.expires && l.approved.is_none()).ok_or(INVALID)?;
                if op == 5 {
                    idx.links.remove(&code);
                    return Ok(());
                }
                if link.guest == 0 { return Err(WAIT); }
                if op == 3 { out.u32(link.check); return Ok(()); }
                let device = crate::saves::identity().0;
                link.approved = Some(device);
                a.devices.push(device);
                idx.devices.insert(device, p.token);
            }
            6 if r.done() => {
                for d in a.devices.drain(1..) { idx.devices.remove(&d); }
                idx.links.retain(|_, l| l.source != p.token);
            }
            _ => return Err(INVALID),
        }
        self.save(p, true);
        Ok(())
    }
}
