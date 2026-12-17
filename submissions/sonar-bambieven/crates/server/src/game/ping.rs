//! Sonar pings, waves, echoes and noises (docs/mmo-protocol.md 5.2, 5.3).
//!
//! A ping is processed once, when it starts: who the wave reaches and who it
//! reveals are decided from the grid of the previous tick, and each echo is
//! queued for the tick its wavefront arrives. Recipients and deliveries are
//! capped per wave and per tick, so a crowd of humans cannot blow the tick.
//!
//! Salvage noise is aggregated into 50-unit loudness cells (every USE adds
//! heat to one cell). Each listener samples the cells around it twice a second
//! from inside the parallel fan-out (read-only), and gets one NOISE for the
//! loudest fresh spot.

use super::geom::{bounce_len, los};
use super::sg::*;
use super::*;
use sonar::tune::tune;

/// Alive, non-phantom players within `r` of (x, y) by last tick's grid, minus
/// `ex`, into `out` as (distance squared, slot).
#[allow(clippy::too_many_arguments)]
pub(super) fn gather(g: &Grid, alive: &[bool], phase: &[u8], x: f32, y: f32, r: f32, ex: [u32; 2], out: &mut Vec<(f32, u32)>) {
    out.clear();
    let r2 = r * r;
    let (_, y0) = cell_xy(0.0, (y - r).max(0.0));
    let (_, y1) = cell_xy(0.0, (y + r).max(0.0));
    let (x0, _) = cell_xy((x - r).max(0.0), 0.0);
    let (x1, _) = cell_xy((x + r).max(0.0), 0.0);
    for gy in y0..=y1 {
        let row = gy * GRID;
        let (a, b) = (g.start[row + x0] as usize, g.start[row + x1 + 1] as usize);
        for k in a..b {
            let rec = &g.blk[k];
            let (dx, dy) = (rec_x(rec) - x, rec_y(rec) - y);
            let d2 = dx * dx + dy * dy;
            if d2 > r2 {
                continue;
            }
            let q = g.items[k];
            let qi = q as usize;
            if q != ex[0] && q != ex[1] && alive[qi] && phase[qi] != 1 {
                out.push((d2, q));
            }
        }
    }
}

/// Keep the `cap` nearest, sorted nearest first.
pub(super) fn nearest(out: &mut Vec<(f32, u32)>, cap: usize) {
    let by = |a: &(f32, u32), b: &(f32, u32)| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1));
    if out.len() > cap {
        out.select_nth_unstable_by(cap - 1, by);
        out.truncate(cap);
    }
    out.sort_unstable_by(by);
}

/// Direction as a u16 turn: atan2(dy, dx) / 2pi * 65536 in world coordinates.
#[inline]
pub fn ang16(dx: f32, dy: f32) -> u16 {
    let a = dy.atan2(dx) / std::f32::consts::TAU;
    ((a - a.floor()) * 65536.0) as u32 as u16
}

fn put_wave(b: &mut Vec<u8>, id: u16, kind: u8, x: f32, y: f32, tick: u32, range: f32) {
    frame(b, X_WAVE, |b| {
        b.u16(id).u8(kind).f32(x).f32(y).u32(tick).u16(range as u16);
    });
}

impl World {
    // ------------------------------------------------------------ input

    pub(super) fn on_ping(&mut self, slot: usize, payload: &[u8]) {
        let t = tune();
        if payload.len() != 4 {
            return self.xreject(slot, X_PING, R_BAD_INPUT);
        }
        if !self.attempt_ok(slot) {
            return;
        }
        if self.sg.phase[slot] == 1 {
            return self.xreject(slot, X_PING, R_PHANTOM);
        }
        if self.sg.charge[slot] < self.pg.full[slot] {
            return self.xreject(slot, X_PING, R_COOLDOWN);
        }
        if self.sg.pingq.len() >= t.ping_queue {
            return self.xreject(slot, X_PING, R_BUSY);
        }
        self.sg.charge[slot] = 0;
        self.sg.pingq.push_back((slot as u32, self.ids[slot]));
        self.sg.ensure_active(slot);
        self.sg.mark_vit(slot);
        self.sg.stat[ST_PINGS] += 1;
        self.bal_count(slot, 1);
    }

    // ------------------------------------------------------------ pings

    /// Start the queued pings (at most `ping_starts_per_tick` a tick).
    pub(super) fn process_pings(&mut self) {
        let t = tune();
        let mut started = 0;
        while started < t.ping_starts_per_tick {
            let Some((slot, id)) = self.sg.pingq.pop_front() else { break };
            let s = slot as usize;
            if !self.alive[s] || self.ids[s] != id || self.sg.phase[s] == 1 {
                continue;
            }
            started += 1;
            let (x, y) = (self.xs[s], self.ys[s]);
            self.ping_from(s, x, y, 0);
        }
    }

    /// A ping by `slot` from (px, py): mode 0 the player's own, 1 a buoy
    /// (the owner is the pinger), 2 a Mimic decoy's fake (passes only).
    pub(super) fn ping_from(&mut self, slot: usize, px: f32, py: f32, mode: u8) {
        let t = tune();
        let tick = self.tick;
        let range = self.pg.range[slot];
        let wid = self.sg.next_wave();
        if mode != 2 {
            self.lev_noise(px, py, 4);
        }
        let mut near = std::mem::take(&mut self.sg.near);
        gather(&self.grid, &self.alive, &self.sg.phase, px, py, range, [slot as u32, NONE], &mut near);
        // players inside the origin's floodlight are already on its screen: they
        // get the wave but use none of the echo budget
        let floodlight2 = t.floodlight * t.floodlight;
        let in_floodlight = near.iter().filter(|e| e.0 <= floodlight2).count();
        nearest(&mut near, (t.ping_candidates + in_floodlight).max(t.recipients_max));
        // the wave: to the pinger, then to the nearest bystanders
        if mode != 2 {
            put_wave(&mut self.views[slot].unrel, wid, 0x80, px, py, tick, range);
        }
        // who it reveals: a clear line, or one bounce, within range (a Ghost
        // is only revealed from closer, and not at all in Silent Run)
        let mut reveal = std::mem::take(&mut self.sg.reveal);
        reveal.clear();
        if mode != 2 {
            let map = &self.map;
            for &(d2, q) in near.iter().filter(|e| e.0 > floodlight2).take(t.ping_candidates) {
                let qi = q as usize;
                if self.pg.silent_until[qi] != 0 {
                    continue;
                }
                let reach = range * self.pg.reveal[qi];
                if d2 > reach * reach {
                    continue;
                }
                let (tx, ty) = (self.xs[qi], self.ys[qi]);
                let path = if los(map, px, py, tx, ty) { Some(d2.sqrt()) } else { bounce_len(map, px, py, tx, ty, reach) };
                if let Some(p) = path.filter(|&p| p <= reach) {
                    reveal.push((p, 0, q, self.ids[qi]));
                }
            }
            if let Some(p) = self.lev_reveal(px, py, range) {
                reveal.push((p, 2, 0, 0));
            }
            let bl = &self.sg.bl;
            for i in 0..bl.len() {
                if bl.owner[i] == slot as u32 && bl.owner_id[i] == self.ids[slot] {
                    continue; // your own bullets you already see
                }
                let (bx, by) = (bl.x[i], bl.y[i]);
                let d2 = (bx - px) * (bx - px) + (by - py) * (by - py);
                if d2 > range * range {
                    continue;
                }
                let path = if los(map, px, py, bx, by) { Some(d2.sqrt()) } else { bounce_len(map, px, py, bx, by, range) };
                if let Some(p) = path.filter(|&p| p <= range) {
                    reveal.push((p, 1, bl.id[i] as u32, bl.id[i] as u32));
                }
            }
            // other players' decoys (as their owner's ship); mines never echo, they show only inside a floodlight
            // (playtest-round-11)
            if self.ob.colliders > 0 {
                let ob = &self.ob;
                for &o in &ob.live {
                    let o = o as usize;
                    let k = o % super::objs::PER;
                    if !(2..4).contains(&k) || o / super::objs::PER == slot {
                        continue;
                    }
                    let (ox, oy) = (ob.x[o], ob.y[o]);
                    let d2 = (ox - px) * (ox - px) + (oy - py) * (oy - py);
                    if d2 > range * range || d2 <= floodlight2 {
                        continue;
                    }
                    let path = if los(map, px, py, ox, oy) { Some(d2.sqrt()) } else { bounce_len(map, px, py, ox, oy, range) };
                    if let Some(p) = path.filter(|&p| p <= range) {
                        reveal.push((p, 4, o as u32, ob.oid[o] as u32));
                    }
                }
            }
            reveal.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
            reveal.truncate(t.echo_max);
        }
        let step = t.wave_step();
        for &(path, kind, target, target_id) in reveal.iter() {
            let arrive = tick + (path / step).ceil() as u32;
            self.sg.ring[arrive as usize % ECHO_RING].push(Echo {
                pinger: slot as u32,
                pinger_id: self.ids[slot],
                wave: wid,
                kind,
                target,
                target_id,
                ox: 0.0,
                oy: 0.0,
                intensity: 0,
                // bit 1: a buoy's echo (Survey Strike)
                flags: if mode == 1 { 2 } else { 0 },
            });
        }
        // bystanders never see the wave itself, only its front passing: a
        // PING_PASS on the tick it reaches them (walls ignored), flagged when
        // this ping echoes them back (decided now, from the echo list)
        for &(d2, q) in near.iter().take(t.recipients_max) {
            if !self.sg.take_delivery(t.deliveries_per_tick) {
                break;
            }
            let d = d2.sqrt();
            let revealed = reveal.iter().any(|r| r.1 == 0 && r.2 == q);
            let arrive = tick + (d / step).ceil() as u32;
            self.sg.ring[arrive as usize % ECHO_RING].push(Echo {
                pinger: slot as u32,
                pinger_id: self.ids[slot],
                wave: wid,
                kind: 3,
                target: q,
                target_id: self.ids[q as usize],
                ox: px,
                oy: py,
                intensity: (255.0 * (1.0 - d / range)).clamp(0.0, 255.0) as u8,
                flags: revealed as u8,
            });
        }
        self.sg.near = near;
        self.sg.reveal = reveal;
    }

    /// Deliver the echoes whose wavefront arrives this tick, with the target's
    /// position now.
    pub(super) fn emit_echoes(&mut self) {
        let t = tune();
        let at = self.tick as usize % ECHO_RING;
        let mut list = std::mem::take(&mut self.sg.ring[at]);
        for e in list.drain(..) {
            if e.kind == 3 {
                let q = e.target as usize;
                if self.alive[q] && self.ids[q] == e.target_id && self.sg.phase[q] != 1 {
                    let angle = ang16(e.ox - self.xs[q], e.oy - self.ys[q]);
                    frame(&mut self.views[q].unrel, X_PING_PASS, |b| {
                        b.u16(e.wave).u16(angle).u8(e.intensity).u8(e.flags);
                    });
                }
                continue;
            }
            let p = e.pinger as usize;
            if !self.alive[p] || self.ids[p] != e.pinger_id {
                continue;
            }
            let mut cl = 0u8;
            let mut wire = e.kind;
            let mut tid = e.target_id;
            let mut bul = (0u16, 0u8, 0u32);
            let (x, y, name): (f32, f32, Option<&str>) = if e.kind == 4 || e.kind == 5 {
                let o = e.target as usize;
                if !self.ob.on[o] || self.ob.oid[o] as u32 != e.target_id {
                    continue;
                }
                let owner = o / super::objs::PER;
                if e.kind == 4 {
                    self.trap(o, p);
                    // a decoy echoes as its owner
                    cl = self.echo_cls(owner);
                    wire = 0;
                    tid = self.ids[owner];
                    (self.ob.x[o], self.ob.y[o], Some(self.names[owner].as_str()))
                } else {
                    wire = 3;
                    (self.ob.x[o], self.ob.y[o], None)
                }
            } else if e.kind == 2 {
                if !self.lev.alive {
                    continue;
                }
                (self.lev.x, self.lev.y, None)
            } else if e.kind == 0 {
                let q = e.target as usize;
                if !self.alive[q] || self.ids[q] != e.target_id || self.sg.phase[q] == 1 || self.pg.silent_until[q] != 0 {
                    continue;
                }
                cl = self.echo_cls(q);
                // Survey Strike (progression A3): a Surveyor's buoy echo boosts its torpedoes on this sub
                if e.flags & 2 != 0 && self.pg.class[p] == super::prog::CORVETTE && self.pg.spec[p] == 1 {
                    self.pg.survey[q] = (p as u32, e.pinger_id);
                    self.pg.survey_until[q] = self.tick + t.obj_survey_ticks;
                }
                (self.xs[q], self.ys[q], Some(self.names[q].as_str()))
            } else {
                let Some(i) = self.sg.bl.find(e.target) else { continue };
                let bl = &self.sg.bl;
                bul = (ang16(bl.dx[i], bl.dy[i]), bl.kind[i], bl.born[i]);
                (bl.x[i], bl.y[i], None)
            };
            if !self.sg.take_delivery(t.deliveries_per_tick) {
                continue;
            }
            frame(&mut self.views[p].unrel, X_ECHO, |b| {
                b.u16(e.wave).u8(wire).u32(tid).f32(x).f32(y);
                if wire == 0 {
                    b.str(name.unwrap_or("")).u8(cl);
                } else if wire == 1 {
                    // which way the torpedo travels, and what kind it is
                    b.u16(bul.0).u8(bul.1);
                }
            });
            if wire == 0 {
                self.track_add(p, e.pinger_id, e.kind == 4, false, e.target, e.target_id, tid, e.wave, x, y);
            } else if wire == 1 {
                self.track_add(p, e.pinger_id, false, true, e.target, bul.2, tid, e.wave, x, y);
            }
        }
        self.sg.ring[at] = list;
    }

    /// Start (or refresh) following an echoed player or decoy for the pinger.
    /// A full set drops the oldest track of an earlier ping; one ping never
    /// pushes out its own nearer echoes.
    #[allow(clippy::too_many_arguments)]
    fn track_add(&mut self, p: usize, pinger_id: u32, decoy: bool, bullet: bool, target: u32, target_id: u32, wire_id: u32, wave: u16, x: f32, y: f32) {
        let t = tune();
        let tick = self.tick;
        let set = &mut self.sg.trk.t[p];
        let slot = set
            .iter()
            .position(|k| k.on && k.pinger_id == pinger_id && k.decoy == decoy && k.bullet == bullet && k.target == target && k.target_id == target_id)
            .or_else(|| set.iter().position(|k| !k.on || tick > k.end || k.pinger_id != pinger_id))
            .or_else(|| set.iter().enumerate().filter(|(_, k)| k.wave != wave).min_by_key(|(_, k)| k.end).map(|(i, _)| i));
        let Some(i) = slot else { return };
        let dur = if bullet { t.torpedo_track_ticks } else { t.echo_track_ticks };
        set[i] = Track { on: true, decoy, bullet, target, target_id, wire_id, pinger_id, wave, end: tick + dur, x, y, heading: set[i].heading * (set[i].on && set[i].target == target && set[i].target_id == target_id) as u16 };
        if !self.sg.trk.listed[p] {
            self.sg.trk.listed[p] = true;
            self.sg.trk.list.push(p as u32);
        }
    }

    /// Send each pinger the live position of everything it still tracks (one
    /// X_ECHO_TRACK each, from the tick after the echo). A track ends at its
    /// time, when the target dies, goes phantom or starts a Silent Run (no LOS
    /// recheck), or when the pinger is gone.
    pub(super) fn track_step(&mut self) {
        let t = tune();
        let tick = self.tick;
        let mut i = 0;
        while i < self.sg.trk.list.len() {
            let p = self.sg.trk.list[i] as usize;
            let mut any = false;
            for k in 0..TRACKS {
                let mut tr = self.sg.trk.t[p][k];
                if !tr.on {
                    continue;
                }
                let live = tick <= tr.end && self.alive[p] && self.ids[p] == tr.pinger_id;
                // (x, y, class byte) of the target, if it still counts
                let now = if !live {
                    None
                } else if tr.bullet {
                    match self.sg.bl.find(tr.target) {
                        Some(b) if self.sg.bl.born[b] == tr.target_id => {
                            let bl = &self.sg.bl;
                            tr.heading = ang16(bl.dx[b], bl.dy[b]);
                            Some((bl.x[b], bl.y[b], 0x80 | bl.kind[b]))
                        }
                        _ => None,
                    }
                } else if tr.decoy {
                    let o = tr.target as usize;
                    if self.ob.on[o] && self.ob.oid[o] as u32 == tr.target_id {
                        let owner = o / super::objs::PER;
                        Some((self.ob.x[o], self.ob.y[o], self.echo_cls(owner)))
                    } else {
                        None
                    }
                } else {
                    let q = tr.target as usize;
                    if self.alive[q] && self.ids[q] == tr.target_id && self.sg.phase[q] != 1 && self.pg.silent_until[q] == 0 {
                        Some((self.xs[q], self.ys[q], self.echo_cls(q)))
                    } else {
                        None
                    }
                };
                let Some((x, y, cl)) = now else {
                    self.sg.trk.t[p][k].on = false;
                    continue;
                };
                any = true;
                // the echo itself carried the first position
                if tr.end == tick + if tr.bullet { t.torpedo_track_ticks } else { t.echo_track_ticks } {
                    continue;
                }
                let (dx, dy) = (x - tr.x, y - tr.y);
                if !tr.bullet && dx * dx + dy * dy > 0.25 {
                    tr.heading = ang16(dx, dy);
                }
                (tr.x, tr.y) = (x, y);
                self.sg.trk.t[p][k] = tr;
                if !self.sg.take_delivery(t.deliveries_per_tick) {
                    continue;
                }
                frame(&mut self.views[p].unrel, X_ECHO_TRACK, |b| {
                    b.u32(tr.wire_id).f32(x).f32(y).u16(tr.heading).u8(cl);
                });
            }
            if any {
                i += 1;
            } else {
                self.sg.trk.listed[p] = false;
                self.sg.trk.list.swap_remove(i);
            }
        }
    }

    // ------------------------------------------------------------ hit and kill waves, direct noises

    /// A hit (kind 1) or kill (kind 2) wave from (x, y): to every non-phantom
    /// player within `range` (nearest `recipients_max`) and always to `always`.
    pub(super) fn send_wave(&mut self, kind: u8, x: f32, y: f32, range: f32, always: [u32; 2]) {
        let t = tune();
        let wid = self.sg.next_wave();
        let mut near = std::mem::take(&mut self.sg.near);
        gather(&self.grid, &self.alive, &self.sg.phase, x, y, range, always, &mut near);
        nearest(&mut near, t.recipients_max);
        for &(_, q) in &near {
            if !self.sg.take_delivery(t.deliveries_per_tick) {
                break;
            }
            put_wave(&mut self.views[q as usize].unrel, wid, kind, x, y, self.tick, range);
        }
        for a in always {
            if a != NONE && self.alive[a as usize] {
                put_wave(&mut self.views[a as usize].unrel, wid, kind, x, y, self.tick, range);
            }
        }
        self.sg.near = near;
    }

    /// A direct noise from (x, y) (type 0 inert, 1 danger) to the nearest
    /// `recipients_max` non-phantom players within `range`, minus `ex`.
    pub(super) fn send_noise(&mut self, ty: u8, x: f32, y: f32, range: f32, ex: [u32; 2]) {
        self.send_noise_near(ty, x, y, range, ex, 0.0, ty);
    }

    /// As `send_noise`, but a listener within `near` units (before Hearing
    /// scaling) gets type `near_ty` instead of `ty`.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn send_noise_near(&mut self, ty: u8, x: f32, y: f32, range: f32, ex: [u32; 2], near_r: f32, near_ty: u8) {
        let t = tune();
        let mut near = std::mem::take(&mut self.sg.near);
        // listeners with a Hearing stat hear farther: widen the search only
        // while somebody has one, then cut each listener at its own radius
        let wide = self.hear_max();
        gather(&self.grid, &self.alive, &self.sg.phase, x, y, range * wide, ex, &mut near);
        if wide > 1.0 {
            let hear = &self.pg.hear;
            near.retain(|e| e.0 <= (range * hear[e.1 as usize]).powi(2));
        }
        nearest(&mut near, t.recipients_max);
        for &(d2, q) in &near {
            if !self.sg.take_delivery(t.deliveries_per_tick) {
                break;
            }
            let qi = q as usize;
            let angle = ang16(x - self.xs[qi], y - self.ys[qi]);
            let intensity = (255.0 * (1.0 - d2.sqrt() / (range * self.pg.hear[qi]))).clamp(0.0, 255.0) as u8;
            let ty = if d2 <= near_r * near_r { near_ty } else { ty };
            put_noise(&mut self.views[qi].unrel, ty, angle, intensity);
        }
        self.sg.near = near;
    }
}

fn put_noise(b: &mut Vec<u8>, ty: u8, angle: u16, intensity: u8) {
    frame(b, X_NOISE, |b| {
        b.u8(ty).u16(angle).u8(intensity);
    });
}
