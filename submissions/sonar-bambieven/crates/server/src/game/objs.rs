//! Class abilities and the objects they leave in the world: sonar buoys,
//! decoys and mines (docs/mmo-protocol.md 5.8).
//!
//! Objects live in one fixed pool, `PER` entries a player (2 buoys, 2 decoys,
//! 6 mines), sized when the player slot is first used, so placing and removing
//! never allocates. Decoys and mines (the things shots can hit) are also linked
//! into a coarse 100-unit grid by intrusive lists, so a bullet looks at the few
//! cells under its segment and a world without any of them skips the check
//! outright. All objects are stationary, so the grid is only touched on place
//! and remove. A `live` list is what the tick iterates: empty for bots.

use super::ping::{gather, nearest};
use super::prog::*;
use super::sg::*;
use super::*;
use sonar::tune::tune;

pub const PER: usize = 10;
const BUOYS: usize = 2;
const DECOYS: usize = 4;
const OCELL: f32 = 100.0;
const OG: usize = 100;
const NIL: u32 = u32::MAX;
/// Ticks between MINE records for an enemy mine inside a floodlight (4 Hz; mines do not move).
const MINE_SHOW_EVERY: u32 = 5;

pub struct Objs {
    pub on: Vec<bool>,
    pub x: Vec<f32>,
    pub y: Vec<f32>,
    /// the id clients know it by (rolling, unique among live objects)
    pub oid: Vec<u16>,
    pub t0: Vec<u32>,
    /// buoy: end tick; decoy: next noise tick; mine: arm tick
    pub aux: Vec<u32>,
    /// buoy: next ping tick; decoy: next fake ping tick (Mimic)
    pub nxt: Vec<u32>,
    pub hp16: Vec<u16>,
    pub armed: Vec<bool>,
    /// mine: tick a chain reaction sets it off (0 = none)
    pub trig: Vec<u32>,
    /// decoy glide (playtest-round-10): starting velocity per tick, ticks left, terrain layer
    pub vx: Vec<f32>,
    pub vy: Vec<f32>,
    pub glide: Vec<u32>,
    pub layer: Vec<u8>,
    gnext: Vec<u32>,
    gprev: Vec<u32>,
    gcell: Vec<u32>,
    ghead: Vec<u32>,
    pub live: Vec<u32>,
    lpos: Vec<u32>,
    /// decoys + mines on the grid
    pub colliders: u32,
    next_oid: u16,
    vic: Vec<u32>,
}

impl Objs {
    pub fn new() -> Self {
        Objs {
            on: Vec::new(),
            x: Vec::new(),
            y: Vec::new(),
            oid: Vec::new(),
            t0: Vec::new(),
            aux: Vec::new(),
            nxt: Vec::new(),
            hp16: Vec::new(),
            armed: Vec::new(),
            trig: Vec::new(),
            vx: Vec::new(),
            vy: Vec::new(),
            glide: Vec::new(),
            layer: Vec::new(),
            gnext: Vec::new(),
            gprev: Vec::new(),
            gcell: Vec::new(),
            ghead: vec![NIL; OG * OG],
            live: Vec::new(),
            lpos: Vec::new(),
            colliders: 0,
            next_oid: 0,
            vic: Vec::new(),
        }
    }

    pub fn grow(&mut self, slots: usize) {
        let n = slots * PER;
        self.on.resize(n, false);
        self.x.resize(n, 0.0);
        self.y.resize(n, 0.0);
        self.oid.resize(n, 0);
        self.t0.resize(n, 0);
        self.aux.resize(n, 0);
        self.nxt.resize(n, 0);
        self.hp16.resize(n, 0);
        self.armed.resize(n, false);
        self.trig.resize(n, 0);
        self.vx.resize(n, 0.0);
        self.vy.resize(n, 0.0);
        self.glide.resize(n, 0);
        self.layer.resize(n, 0);
        self.gnext.resize(n, NIL);
        self.gprev.resize(n, NIL);
        self.gcell.resize(n, NIL);
        self.lpos.resize(n, NIL);
        // the pools are full-size from here on: the lists never reallocate
        self.live.reserve(n.saturating_sub(self.live.len()));
    }

    /// Live objects of `slot` among entries lo..hi.
    pub fn count(&self, slot: usize, lo: usize, hi: usize) -> usize {
        (lo..hi).filter(|&k| self.on[slot * PER + k]).count()
    }

    fn cell(x: f32, y: f32) -> usize {
        let cx = ((x / OCELL) as usize).min(OG - 1);
        let cy = ((y / OCELL) as usize).min(OG - 1);
        cy * OG + cx
    }

    fn place(&mut self, o: usize, x: f32, y: f32, tick: u32) {
        self.on[o] = true;
        self.x[o] = x;
        self.y[o] = y;
        self.t0[o] = tick;
        self.armed[o] = false;
        self.trig[o] = 0;
        self.glide[o] = 0;
        self.next_oid = self.next_oid.wrapping_add(1);
        if self.next_oid == 0 {
            self.next_oid = 1;
        }
        self.oid[o] = self.next_oid;
        self.lpos[o] = self.live.len() as u32;
        self.live.push(o as u32);
        if o % PER >= BUOYS {
            let c = Self::cell(x, y);
            self.gcell[o] = c as u32;
            let h = self.ghead[c];
            self.gnext[o] = h;
            self.gprev[o] = NIL;
            if h != NIL {
                self.gprev[h as usize] = o as u32;
            }
            self.ghead[c] = o as u32;
            self.colliders += 1;
        }
    }

    fn remove(&mut self, o: usize) {
        if !self.on[o] {
            return;
        }
        self.on[o] = false;
        let i = self.lpos[o] as usize;
        self.live.swap_remove(i);
        if i < self.live.len() {
            let m = self.live[i] as usize;
            self.lpos[m] = i as u32;
        }
        self.lpos[o] = NIL;
        if o % PER >= BUOYS {
            let (p, n) = (self.gprev[o], self.gnext[o]);
            if p != NIL {
                self.gnext[p as usize] = n;
            } else {
                self.ghead[self.gcell[o] as usize] = n;
            }
            if n != NIL {
                self.gprev[n as usize] = p;
            }
            self.colliders -= 1;
        }
    }

    /// Move a live collider to (x, y), relinking its grid cell if it changed.
    fn relocate(&mut self, o: usize, x: f32, y: f32) {
        self.x[o] = x;
        self.y[o] = y;
        let c = Self::cell(x, y) as u32;
        if c == self.gcell[o] {
            return;
        }
        let (p, n) = (self.gprev[o], self.gnext[o]);
        if p != NIL {
            self.gnext[p as usize] = n;
        } else {
            self.ghead[self.gcell[o] as usize] = n;
        }
        if n != NIL {
            self.gprev[n as usize] = p;
        }
        self.gcell[o] = c;
        let h = self.ghead[c as usize];
        self.gnext[o] = h;
        self.gprev[o] = NIL;
        if h != NIL {
            self.gprev[h as usize] = o as u32;
        }
        self.ghead[c as usize] = o as u32;
    }

    /// The oldest live entry of `slot` among lo..hi, if any.
    fn oldest(&self, slot: usize, lo: usize, hi: usize) -> Option<usize> {
        (lo..hi).map(|k| slot * PER + k).filter(|&o| self.on[o]).min_by_key(|&o| self.t0[o])
    }
}

impl World {
    pub(super) fn decoy_limit(&self, slot: usize) -> usize {
        if self.pg.spec[slot] == 2 {
            tune().obj_decoy_max
        } else {
            1
        }
    }

    pub(super) fn mine_cap(&self, slot: usize) -> usize {
        if self.pg.spec[slot] == 1 {
            tune().obj_mines_minelayer
        } else {
            tune().obj_mines
        }
    }

    /// Tell the owner about one of its objects (OWN_OBJ).
    fn obj_event(&mut self, o: usize, ev: u8) {
        let (slot, k) = (o / PER, o % PER);
        let kind = if k < BUOYS { 0 } else if k < DECOYS { 1 } else { 2 };
        let (id, x, y) = (self.ob.oid[o], self.ob.x[o], self.ob.y[o]);
        frame(&mut self.views[slot].events, X_OWN_OBJ, |b| {
            b.u8(kind).u16(id).u8(ev).f32(x).f32(y);
        });
    }

    /// Remove an object, telling its owner.
    fn obj_drop(&mut self, o: usize, ev: u8) {
        if !self.ob.on[o] {
            return;
        }
        self.obj_event(o, ev);
        self.ob.remove(o);
    }

    /// All of a player's objects vanish silently (death, leaving).
    pub(super) fn objs_clear(&mut self, slot: usize) {
        if self.ob.on.len() < (slot + 1) * PER {
            return;
        }
        for k in 0..PER {
            self.ob.remove(slot * PER + k);
        }
    }

    // ------------------------------------------------------------ input

    pub(super) fn on_ability(&mut self, slot: usize, payload: &[u8]) {
        let t = tune();
        if payload.len() != 4 {
            return self.xreject(slot, X_ABILITY, R_BAD_INPUT);
        }
        if !self.attempt_ok(slot) {
            return;
        }
        if self.sg.phase[slot] == 1 {
            return self.xreject(slot, X_ABILITY, R_PHANTOM);
        }
        let (c, sp, tick) = (self.pg.class[slot], self.pg.spec[slot], self.tick);
        if c == 0 {
            return self.xreject(slot, X_ABILITY, R_NOT_ALLOWED);
        }
        if tick < self.pg.q_ready[slot] {
            return self.xreject(slot, X_ABILITY, R_COOLDOWN);
        }
        let mut active = 0;
        match c {
            CORVETTE => {
                active = if sp == 1 { t.obj_buoy_ticks_surveyor } else { t.obj_buoy_ticks };
                self.place_buoy(slot, active);
            }
            GHOST => {
                active = if sp == 1 { t.obj_silent_ticks_phantom } else { t.obj_silent_ticks };
                if self.pg.silent_until[slot] == 0 {
                    self.pg.silent_list.push(slot as u32);
                }
                self.pg.silent_until[slot] = tick + active;
                self.refresh_flags(slot);
                self.amb_load(slot);
            }
            HUNTER => {
                active = if sp == 2 { t.obj_barrage_ticks_reaver } else { t.obj_barrage_ticks };
                self.pg.barrage_until[slot] = tick + active;
            }
            _ => self.shockwave(slot),
        }
        self.bal_count(slot, 2);
        self.pg.q_ready[slot] = tick + t.cls_q_cd[c as usize - 1];
        self.pg.q_until[slot] = tick + active;
        // The HUD needs to hear when the effect ends to start refilling (it only hears about uses otherwise).
        if active > 0 && self.pg.q_until[slot] < self.pg.q_ready[slot] {
            self.pg.qend_list.push(slot as u32);
        }
        self.send_kit(slot);
    }

    pub(super) fn on_secondary(&mut self, slot: usize, payload: &[u8]) {
        let t = tune();
        if payload.len() != 6 {
            return self.xreject(slot, X_SECONDARY, R_BAD_INPUT);
        }
        if !self.attempt_ok(slot) {
            return;
        }
        if self.sg.phase[slot] == 1 {
            return self.xreject(slot, X_SECONDARY, R_PHANTOM);
        }
        let (c, tick) = (self.pg.class[slot], self.tick);
        if c == 0 {
            return self.xreject(slot, X_SECONDARY, R_NOT_ALLOWED);
        }
        if c == HUNTER && self.pg.guided[slot] != 0 {
            return self.xreject(slot, X_SECONDARY, R_NOT_ALLOWED);
        }
        if tick < self.pg.e_ready[slot] {
            return self.xreject(slot, X_SECONDARY, R_COOLDOWN);
        }
        let aim = u16::from_le_bytes([payload[4], payload[5]]);
        match c {
            CORVETTE | HUNTER => {
                if self.sg.spawns >= t.bullet_spawns_per_tick || self.sg.bl.len() >= t.bullets_max {
                    return self.xreject(slot, X_SECONDARY, R_BUSY);
                }
                let kind = if c == CORVETTE { 1 } else { 2 };
                let id = self.spawn_bullet(slot, aim, kind);
                if kind == 2 {
                    let (x, y) = (self.xs[slot], self.ys[slot]);
                    let a = aim as f32 * (std::f32::consts::TAU / 65536.0);
                    self.pg.guided[slot] = id;
                    self.pg.steer[slot] = (x + a.cos() * 800.0, y + a.sin() * 800.0);
                }
                self.pg.e_ready[slot] = tick + if kind == 1 { t.obj_dart_cd } else { t.obj_guided_cd };
            }
            GHOST => {
                self.place_decoy(slot);
                self.pg.e_ready[slot] = tick + t.obj_decoy_cd;
            }
            _ => {
                if self.pg.mines[slot] > 0 {
                    let Some(k) = (0..PER - DECOYS).find(|&k| !self.ob.on[slot * PER + DECOYS + k]) else {
                        return self.xreject(slot, X_SECONDARY, R_NOT_ALLOWED);
                    };
                    let o = slot * PER + DECOYS + k;
                    let (x, y) = (self.xs[slot], self.ys[slot]);
                    self.ob.place(o, x, y, tick);
                    self.ob.aux[o] = tick + t.obj_mine_arm;
                    self.pg.mines[slot] -= 1;
                    self.refresh_flags(slot);
                    self.obj_event(o, 0);
                } else {
                    // reload: the deployed mines go away silently, full again
                    for k in DECOYS..PER {
                        self.obj_drop(slot * PER + k, 2);
                    }
                    self.pg.mines[slot] = self.mine_cap(slot) as u8;
                    self.refresh_flags(slot);
                }
                self.pg.e_ready[slot] = tick + t.obj_mine_gap;
            }
        }
        self.bal_count(slot, 3);
        self.send_kit(slot);
    }

    pub(super) fn on_steer(&mut self, slot: usize, payload: &[u8]) {
        if payload.len() != 8 || self.pg.guided[slot] == 0 {
            return;
        }
        let x = f32::from_le_bytes([payload[0], payload[1], payload[2], payload[3]]);
        let y = f32::from_le_bytes([payload[4], payload[5], payload[6], payload[7]]);
        if x.is_finite() && y.is_finite() {
            self.pg.steer[slot] = (x, y);
        }
    }

    // ------------------------------------------------------------ abilities

    fn place_buoy(&mut self, slot: usize, ticks: u32) {
        let t = tune();
        let tick = self.tick;
        let cap = if self.pg.spec[slot] == 1 { t.obj_buoy_max } else { 1 };
        while self.ob.count(slot, 0, BUOYS) >= cap {
            let Some(old) = self.ob.oldest(slot, 0, BUOYS) else { break };
            self.obj_drop(old, 2);
        }
        let Some(k) = (0..BUOYS).find(|&k| !self.ob.on[slot * PER + k]) else { return };
        let o = slot * PER + k;
        let (x, y) = (self.xs[slot], self.ys[slot]);
        self.ob.place(o, x, y, tick);
        self.ob.aux[o] = tick + ticks;
        self.ob.nxt[o] = tick + t.obj_buoy_every;
        self.obj_event(o, 0);
        self.ping_from(slot, x, y, 1);
    }

    fn place_decoy(&mut self, slot: usize) {
        let t = tune();
        let tick = self.tick;
        while self.ob.count(slot, BUOYS, DECOYS) >= self.decoy_limit(slot) {
            let Some(old) = self.ob.oldest(slot, BUOYS, DECOYS) else { break };
            self.obj_drop(old, 2);
        }
        let Some(k) = (BUOYS..DECOYS).find(|&k| !self.ob.on[slot * PER + k]) else { return };
        let o = slot * PER + k;
        let (x, y) = (self.xs[slot], self.ys[slot]);
        self.ob.place(o, x, y, tick);
        self.ob.hp16[o] = t.obj_decoy_hp * 16;
        self.ob.aux[o] = tick + t.obj_decoy_noise_every;
        self.ob.nxt[o] = tick + self.pg.full[slot] as u32;
        // It glides on with the owner's velocity (or drifts along their facing when still), slowing to a stop.
        let s = sonar::core::core().step() as f32;
        let (dx, dy) = self.dirs[slot];
        let (vx, vy) = if dx != 0.0 || dy != 0.0 {
            (dx * s, dy * s)
        } else {
            let (fx, fy) = self.pg.face[slot];
            (fx * s * t.obj_decoy_still_speed, fy * s * t.obj_decoy_still_speed)
        };
        self.ob.vx[o] = vx;
        self.ob.vy[o] = vy;
        self.ob.glide[o] = t.obj_decoy_glide_ticks;
        self.ob.layer[o] = self.layers[slot];
        self.obj_event(o, 0);
    }

    /// One tick of a decoy's glide: speed falls evenly to 0 over the glide; it slides along rock like a sub's step.
    fn decoy_glide(&mut self, o: usize) {
        let left = self.ob.glide[o];
        let total = tune().obj_decoy_glide_ticks.max(1);
        self.ob.glide[o] = left - 1;
        let f = left as f32 / total as f32;
        let (dx, dy) = (self.ob.vx[o] * f, self.ob.vy[o] * f);
        let (x, y, layer) = (self.ob.x[o], self.ob.y[o], self.ob.layer[o]);
        let size = sonar::core::core().world.size as f32;
        let (tx, ty) = ((x + dx).clamp(0.0, size), (y + dy).clamp(0.0, size));
        let (nx, ny) = if self.map.allowed_at(tx, ty, layer) {
            (tx, ty)
        } else if dx != 0.0 && self.map.allowed_at(tx, y, layer) {
            (tx, y)
        } else if dy != 0.0 && self.map.allowed_at(x, ty, layer) {
            (x, ty)
        } else {
            (x, y)
        };
        if nx != x || ny != y {
            self.ob.relocate(o, nx, ny);
            // the owner draws its own decoy from OWN_OBJ: event 4 = moved
            self.obj_event(o, 4);
        }
    }

    /// Shockwave: damage and reveal everyone near, loud.
    fn shockwave(&mut self, slot: usize) {
        let t = tune();
        let jug = self.pg.spec[slot] == 2;
        let (radius, dmg) = if jug { (t.obj_shock_radius_jugg, t.obj_shock_damage_jugg) } else { (t.obj_shock_radius, t.obj_shock_damage) };
        let (x, y) = (self.xs[slot], self.ys[slot]);
        let mut near = std::mem::take(&mut self.sg.near);
        gather(&self.grid, &self.alive, &self.sg.phase, x, y, radius, [slot as u32, NONE], &mut near);
        nearest(&mut near, t.recipients_max);
        let mut vic = std::mem::take(&mut self.ob.vic);
        vic.clear();
        let l2 = t.floodlight * t.floodlight;
        for &(d2, q) in &near {
            if self.sg.phase[q as usize] != 0 {
                continue; // protected ships are untouchable
            }
            vic.push(q);
            let qi = q as usize;
            // a reveal for the user, like an echo: those outside its floodlight
            if d2 > l2 && self.pg.silent_until[qi] == 0 && self.sg.take_delivery(t.deliveries_per_tick) {
                let (qx, qy, id, cl) = (self.xs[qi], self.ys[qi], self.ids[qi], self.pg.class[qi]);
                let name = self.names[qi].as_str();
                frame(&mut self.views[slot].unrel, X_ECHO, |b| {
                    b.u16(0xFFFF).u8(0).u32(id).f32(qx).f32(qy).str(name).u8(cl);
                });
            }
        }
        self.sg.near = near;
        self.send_blast(0, x, y, radius);
        self.lev_noise(x, y, 3);
        self.send_noise(1, x, y, t.hear_kill, [slot as u32, NONE]);
        // decoys of others in range
        for i in (0..self.ob.live.len()).rev() {
            let Some(&o) = self.ob.live.get(i) else { continue };
            let o = o as usize;
            let k = o % PER;
            if !(BUOYS..DECOYS).contains(&k) || o / PER == slot {
                continue;
            }
            let (dx, dy) = (self.ob.x[o] - x, self.ob.y[o] - y);
            if dx * dx + dy * dy <= radius * radius {
                self.trap(o, slot);
                self.decoy_damage(o, dmg * 16, slot as u32);
            }
        }
        for &q in &vic {
            let qi = q as usize;
            if self.alive[qi] && self.sg.phase[qi] == 0 {
                self.damage_player(qi, dmg * 16, slot as u32, 3);
            }
        }
        self.ob.vic = vic;
    }

    /// Visual blast frames to the players who can see the spot.
    fn send_blast(&mut self, kind: u8, x: f32, y: f32, radius: f32) {
        let t = tune();
        let mut near = std::mem::take(&mut self.sg.near);
        gather(&self.grid, &self.alive, &self.sg.phase, x, y, t.floodlight + radius, [NONE, NONE], &mut near);
        nearest(&mut near, t.lev_view_max);
        for &(_, q) in &near {
            frame(&mut self.views[q as usize].unrel, X_BLAST, |b| {
                b.u8(kind).f32(x).f32(y).u16(radius as u16);
            });
        }
        self.sg.near = near;
    }

    // ------------------------------------------------------------ the tick

    /// Timers and objects (before pings, so a buoy's echoes get scheduled
    /// ahead of this tick's delivery).
    pub(super) fn objs_step(&mut self) {
        let tick = self.tick;
        let t = tune();
        // Silent Run ends
        let mut i = 0;
        while i < self.pg.silent_list.len() {
            let s = self.pg.silent_list[i] as usize;
            let until = self.pg.silent_until[s];
            if until == 0 || tick >= until {
                if until != 0 {
                    self.pg.silent_until[s] = 0;
                    self.refresh_flags(s);
                    self.amb_clear(s);
                }
                self.pg.silent_list.swap_remove(i);
            } else {
                i += 1;
            }
        }
        // Q effects ending (Barrage, Silent Run): tell the owner's HUD the cooldown that's left
        let mut i = 0;
        while i < self.pg.qend_list.len() {
            let s = self.pg.qend_list[i] as usize;
            let until = self.pg.q_until[s];
            if until == 0 || tick >= until {
                if until != 0 && self.alive[s] {
                    self.send_kit(s);
                }
                self.pg.qend_list.swap_remove(i);
            } else {
                i += 1;
            }
        }
        // Tracer Dart marks
        let mut i = 0;
        while i < self.pg.mark_list.len() {
            let s = self.pg.mark_list[i] as usize;
            let (q, qid) = self.pg.mark[s];
            let ok = self.pg.mark_until[s] > tick && q != NONE && self.alive[q as usize] && self.ids[q as usize] == qid && self.sg.phase[q as usize] != 1;
            if !ok {
                self.pg.mark[s] = (NONE, 0);
                self.pg.mark_until[s] = 0;
                self.pg.mark_list.swap_remove(i);
                continue;
            }
            if tick % t.obj_mark_every == 0 && self.alive[s] {
                let (x, y, left) = (self.xs[q as usize], self.ys[q as usize], (self.pg.mark_until[s] - tick) as u16);
                frame(&mut self.views[s].unrel, X_MARK, |b| {
                    b.u32(qid).f32(x).f32(y).u16(left);
                });
            }
            i += 1;
        }
        // objects
        for i in (0..self.ob.live.len()).rev() {
            let Some(&o) = self.ob.live.get(i) else { continue };
            let o = o as usize;
            if !self.ob.on[o] {
                continue;
            }
            let k = o % PER;
            if k < BUOYS {
                self.buoy_tick(o);
            } else if k < DECOYS {
                self.decoy_tick(o);
            } else {
                self.mine_tick(o);
            }
        }
    }

    fn buoy_tick(&mut self, o: usize) {
        let (tick, slot) = (self.tick, o / PER);
        if tick >= self.ob.aux[o] {
            return self.obj_drop(o, 2);
        }
        if tick >= self.ob.nxt[o] {
            self.ob.nxt[o] = tick + tune().obj_buoy_every;
            let (x, y) = (self.ob.x[o], self.ob.y[o]);
            self.ping_from(slot, x, y, 1);
        }
    }

    fn decoy_tick(&mut self, o: usize) {
        if self.ob.glide[o] > 0 {
            self.decoy_glide(o);
        }
        let t = tune();
        let (tick, slot) = (self.tick, o / PER);
        let (x, y) = (self.ob.x[o], self.ob.y[o]);
        if tick >= self.ob.aux[o] {
            self.ob.aux[o] = tick + t.obj_decoy_noise_every;
            self.lev_noise(x, y, 3);
            // exactly the owner's fire noise: same type and radius; never sent to the owner (playtest-round-10)
            let r = self.pg.fnoise[slot];
            self.send_noise(1, x, y, r, [slot as u32, NONE]);
        }
        if self.pg.spec[slot] == 2 && tick >= self.ob.nxt[o] {
            self.ob.nxt[o] = tick + self.pg.full[slot] as u32;
            self.ping_from(slot, x, y, 2);
        }
        // drawn like the owner's ship by everyone in its floodlight
        let mut near = std::mem::take(&mut self.sg.near);
        gather(&self.grid, &self.alive, &self.sg.phase, x, y, t.floodlight, [slot as u32, NONE], &mut near);
        nearest(&mut near, t.lev_view_max);
        let (id, cl) = (self.ob.oid[o], self.pg.class[slot]);
        let name = self.names[slot].as_str();
        for &(_, q) in &near {
            if !self.sg.take_delivery(t.deliveries_per_tick) {
                break;
            }
            frame(&mut self.views[q as usize].unrel, X_DECOY, |b| {
                b.u16(id).f32(x).f32(y).u8(cl).str(name);
            });
        }
        self.sg.near = near;
    }

    fn mine_tick(&mut self, o: usize) {
        let t = tune();
        let (tick, slot) = (self.tick, o / PER);
        if (tick + o as u32) % MINE_SHOW_EVERY == 0 {
            self.mine_show(o);
        }
        if !self.ob.armed[o] {
            if tick < self.ob.aux[o] {
                return;
            }
            self.ob.armed[o] = true;
            self.obj_event(o, 1);
        }
        let trig = self.ob.trig[o] != 0 && tick >= self.ob.trig[o];
        let (x, y) = (self.ob.x[o], self.ob.y[o]);
        let mut near = std::mem::take(&mut self.sg.near);
        let mut hit = trig;
        if !hit {
            gather(&self.grid, &self.alive, &self.sg.phase, x, y, t.obj_mine_contact, [slot as u32, NONE], &mut near);
            hit = near.iter().any(|e| self.sg.phase[e.1 as usize] == 0);
        }
        self.sg.near = near;
        if hit {
            self.detonate(o);
        }
    }

    /// Mines are seen only inside a floodlight (playtest-round-11): every `MINE_SHOW_EVERY` ticks, each other
    /// non-phantom player within floodlight range of the mine gets one MINE record (no echoes of mines).
    fn mine_show(&mut self, o: usize) {
        let t = tune();
        let (x, y, id) = (self.ob.x[o], self.ob.y[o], self.ob.oid[o]);
        let mut near = std::mem::take(&mut self.sg.near);
        gather(&self.grid, &self.alive, &self.sg.phase, x, y, t.floodlight, [(o / PER) as u32, NONE], &mut near);
        nearest(&mut near, t.lev_view_max);
        for &(_, q) in &near {
            if self.sg.phase[q as usize] == 1 || !self.sg.take_delivery(t.deliveries_per_tick) {
                continue;
            }
            frame(&mut self.views[q as usize].unrel, X_MINE, |b| {
                b.u16(id).f32(x).f32(y);
            });
        }
        self.sg.near = near;
    }

    /// A mine goes off: damage to everyone eligible at its spot, blast, chain.
    fn detonate(&mut self, o: usize) {
        let t = tune();
        let (tick, slot) = (self.tick, o / PER);
        let (x, y) = (self.ob.x[o], self.ob.y[o]);
        let mut near = std::mem::take(&mut self.sg.near);
        gather(&self.grid, &self.alive, &self.sg.phase, x, y, t.obj_mine_contact, [slot as u32, NONE], &mut near);
        let mut vic = std::mem::take(&mut self.ob.vic);
        vic.clear();
        vic.extend(near.iter().filter(|e| self.sg.phase[e.1 as usize] == 0).map(|e| e.1));
        self.sg.near = near;
        self.obj_drop(o, 3);
        self.mine_refund(slot);
        self.lev_noise(x, y, 3);
        self.send_blast(1, x, y, t.obj_mine_contact);
        let minelayer = self.pg.class[slot] == IRONCLAD && self.pg.spec[slot] == 1;
        if minelayer {
            let r2 = t.obj_mine_chain * t.obj_mine_chain;
            for k in DECOYS..PER {
                let o2 = slot * PER + k;
                let (dx, dy) = (self.ob.x[o2] - x, self.ob.y[o2] - y);
                if self.ob.on[o2] && self.ob.armed[o2] && self.ob.trig[o2] == 0 && dx * dx + dy * dy <= r2 {
                    self.ob.trig[o2] = tick + 1;
                }
            }
        }
        for &q in &vic {
            let qi = q as usize;
            if self.alive[qi] && self.sg.phase[qi] == 0 {
                let dmg = if minelayer { t.obj_mine_damage_minelayer } else { t.obj_mine_damage };
                self.damage_player(qi, dmg * 16, slot as u32, 2);
            }
        }
        self.ob.vic = vic;
    }

    /// A decoy takes damage; it is destroyed at 0.
    /// Everyone nearby gets the same hit (or kill) wave and danger noise a
    /// real ship would give, so a shooter cannot tell a decoy from a player.
    pub(super) fn decoy_damage(&mut self, o: usize, dmg16: u16, shooter: u32) {
        if !self.ob.on[o] {
            return;
        }
        let t = tune();
        let (x, y) = (self.ob.x[o], self.ob.y[o]);
        self.bal_decoy_hit(o / PER);
        self.lev_noise(x, y, 3);
        if self.ob.hp16[o] > dmg16 {
            self.ob.hp16[o] -= dmg16;
            self.send_wave(1, x, y, t.hit_wave_range, [shooter, NONE]);
            self.send_noise(1, x, y, t.hear_hit, [shooter, NONE]);
        } else {
            let slot = o / PER;
            self.obj_drop(o, 2);
            self.send_kit(slot);
            self.send_wave(2, x, y, t.kill_wave_range, [shooter, NONE]);
            self.send_noise(1, x, y, t.hear_kill, [shooter, NONE]);
        }
    }

    /// A shot destroyed a mine.
    pub(super) fn mine_shot(&mut self, o: usize) {
        if !self.ob.on[o] {
            return;
        }
        self.obj_drop(o, 2);
        self.mine_refund(o / PER);
    }

    /// A mine that went off or was shot comes back to its Ironclad at once, ready to drop again
    /// (playtest-round-11). Never above the kit's cap.
    fn mine_refund(&mut self, slot: usize) {
        let cap = self.mine_cap(slot) as u8;
        if self.pg.mines[slot] < cap {
            self.pg.mines[slot] += 1;
            self.refresh_flags(slot);
            self.send_kit(slot);
        }
    }

    // ------------------------------------------------------------ shots meet objects

    /// The first decoy or mine (not the shooter's own) whose circle the bullet's
    /// segment touches, as (fraction along it, object).
    pub(super) fn bullet_obj_hit(&self, ox: f32, oy: f32, ex: f32, ey: f32, owner: u32) -> Option<(f32, usize)> {
        if self.ob.colliders == 0 {
            return None;
        }
        let t = tune();
        let r = t.obj_decoy_radius.max(t.obj_mine_radius) + t.bullet_radius;
        let o = &self.ob;
        let lo = |p: f32| ((p - r).max(0.0) / OCELL) as usize;
        let hi = |p: f32| (((p + r).max(0.0) / OCELL) as usize).min(OG - 1);
        let (x0, x1, y0, y1) = (lo(ox.min(ex)).min(OG - 1), hi(ox.max(ex)), lo(oy.min(ey)).min(OG - 1), hi(oy.max(ey)));
        let (sx, sy) = (ex - ox, ey - oy);
        let len2 = sx * sx + sy * sy;
        let mut best: Option<(f32, usize)> = None;
        for cy in y0..=y1 {
            for cx in x0..=x1 {
                let mut n = o.ghead[cy * OG + cx];
                while n != NIL {
                    let m = n as usize;
                    n = o.gnext[m];
                    if m / PER == owner as usize {
                        continue;
                    }
                    let rr = if m % PER < DECOYS { t.obj_decoy_radius } else { t.obj_mine_radius } + t.bullet_radius;
                    let (px, py) = (o.x[m] - ox, o.y[m] - oy);
                    let f = if len2 > 0.0 { ((px * sx + py * sy) / len2).clamp(0.0, 1.0) } else { 0.0 };
                    let (qx, qy) = (px - sx * f, py - sy * f);
                    if qx * qx + qy * qy <= rr * rr && best.is_none_or(|(bf, _)| f < bf) {
                        best = Some((f, m));
                    }
                }
            }
        }
        best
    }

    /// Where a homing bullet wants to go, and how far it may turn this tick:
    /// a Tracker's torpedo toward its marked target (at any distance, while the mark lasts), a guided
    /// torpedo toward its owner's steer point.
    pub(super) fn bullet_goal(&self, kind: u8, owner: u32, owner_id: u32) -> Option<(f32, f32, f32)> {
        let t = tune();
        let o = owner as usize;
        if !(self.alive[o] && self.ids[o] == owner_id) {
            return None;
        }
        match kind {
            2 => {
                let (sx, sy) = self.pg.steer[o];
                Some((sx, sy, t.obj_guided_deg.to_radians()))
            }
            0 if self.pg.class[o] == CORVETTE && self.pg.spec[o] == 2 => {
                let (q, qid) = self.pg.mark[o];
                if q == NONE || self.pg.mark_until[o] <= self.tick {
                    return None;
                }
                let q = q as usize;
                if !(self.alive[q] && self.ids[q] == qid && self.sg.phase[q] != 1) {
                    return None;
                }
                Some((self.xs[q], self.ys[q], t.obj_track_deg.to_radians()))
            }
            _ => None,
        }
    }

    /// A Tracer Dart hit `q`: the shooter sees it for a while.
    pub(super) fn mark_target(&mut self, shooter: usize, q: usize) {
        self.mark_for(shooter, q, tune().obj_mark_ticks);
    }

    /// Decoy trap: `who` touched decoy `o` (shot, ping echo or Shockwave), so
    /// the Ghost owner sees `who` for a while (same owner-only mark as a Tracer
    /// Dart; Mimic marks last longer). `who` takes no damage.
    pub(super) fn trap(&mut self, o: usize, who: usize) {
        let owner = o / PER;
        if owner == who || self.pg.class[owner] != GHOST {
            return;
        }
        if !(self.alive[owner] && self.alive[who] && self.sg.phase[who] == 0) {
            return;
        }
        if self.pg.mark_until[owner] <= self.tick {
            self.bal_trap(owner);
        }
        let t = tune();
        let ticks = if self.pg.spec[owner] == 2 { t.obj_trap_mark_ticks } else { t.obj_decoy_mark_ticks };
        self.mark_for(owner, who, ticks);
    }

    fn mark_for(&mut self, shooter: usize, q: usize, ticks: u32) {
        self.pg.mark[shooter] = (q as u32, self.ids[q]);
        if self.pg.mark_until[shooter] <= self.tick {
            self.pg.mark_list.push(shooter as u32);
        }
        self.pg.mark_until[shooter] = self.tick + ticks;
    }
}
