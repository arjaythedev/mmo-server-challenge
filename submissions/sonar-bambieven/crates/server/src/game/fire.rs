//! Bullets, damage, death and the phantom phase (docs/mmo-protocol.md 5.2, 7).
//!
//! Bullets are server-authoritative and fly as straight segments, one step a
//! tick. Each step first clips the segment at the first wall (in 5-unit
//! sub-steps, so a wall is never crossed), then looks for the first player
//! within the combined radius of the clipped segment, using last tick's grid
//! to find candidates and the live positions to decide.

use super::geom::los;
use super::sg::*;
use super::*;
use sonar::tune::tune;

impl World {
    pub(super) fn on_fire(&mut self, slot: usize, payload: &[u8]) {
        let t = tune();
        if payload.len() != 6 {
            return self.xreject(slot, X_FIRE, R_BAD_INPUT);
        }
        if !self.attempt_ok(slot) {
            return;
        }
        if self.sg.phase[slot] == 1 {
            return self.xreject(slot, X_FIRE, R_PHANTOM);
        }
        if self.sg.fire_ready[slot] > self.tick {
            return self.xreject(slot, X_FIRE, R_COOLDOWN);
        }
        if self.sg.spawns >= t.bullet_spawns_per_tick || self.sg.bl.len() >= t.bullets_max {
            return self.xreject(slot, X_FIRE, R_BUSY);
        }
        let aim = u16::from_le_bytes([payload[4], payload[5]]);
        self.spawn_bullet(slot, aim, 0);
        self.bal_count(slot, 0);
        let cd = if self.pg.barrage_until[slot] > self.tick { (t.fire_cd_ticks / 2).max(1) } else { t.fire_cd_ticks };
        self.sg.fire_ready[slot] = self.tick + cd;
    }

    /// A bullet of `kind` (0 torpedo, 1 tracer dart, 2 guided torpedo) leaves
    /// `slot` toward `aim`. Returns its id.
    pub(super) fn spawn_bullet(&mut self, slot: usize, aim: u16, kind: u8) -> u16 {
        let t = tune();
        let tick = self.tick;
        let a = aim as f32 * (std::f32::consts::TAU / 65536.0);
        let (dy, dx) = a.sin_cos();
        let (x, y) = (self.xs[slot], self.ys[slot]);
        let sniper = self.pg.class[slot] == super::prog::HUNTER && self.pg.spec[slot] == 1;
        let mut amb = false;
        let (mut spd, mut life, mut dmg) = (t.bullet_step(), t.bullet_life_ticks, self.pg.dmg16[slot]);
        match kind {
            1 => {
                spd *= t.obj_dart_speed;
                dmg = t.obj_dart_damage * 16;
            }
            2 => {
                spd *= t.obj_guided_speed;
                life = (life as f32 * t.obj_guided_life * if sniper { t.obj_sniper_guided } else { 1.0 }) as u32;
                dmg = (dmg as f32 * t.obj_guided_damage) as u16;
            }
            _ => {
                if sniper {
                    spd *= t.obj_sniper_speed;
                }
                // Ghost Ambush: a torpedo fired while it is loaded may use it on
                // a hit (the first to hit consumes it)
                amb = self.amb_armed(slot);
            }
        }
        let id = self.sg.bl.push(x, y, dx, dy, slot as u32, self.ids[slot], tick, tick + life, kind, dmg, spd);
        if amb {
            let last = self.sg.bl.len() - 1;
            self.sg.bl.amb[last] = true;
        }
        self.sg.spawns += 1;
        self.sg.ensure_active(slot);
        self.sg.mark_vit(slot);
        self.sg.stat[ST_FIRES] += 1;
        frame(&mut self.views[slot].unrel, X_SHOT, |b| {
            b.u16(id).f32(x).f32(y).u16(aim).u32(tick).u8(kind);
        });
        // Silent Run: no noise from the shot
        if self.pg.silent_until[slot] == 0 && !amb {
            self.lev_noise(x, y, 3);
            let r = self.pg.fnoise[slot];
            self.send_noise(1, x, y, r, [slot as u32, NONE]);
        }
        id
    }

    /// Move every bullet one step; resolve walls, players and expiry.
    pub(super) fn step_bullets(&mut self) {
        let t = tune();
        let tick = self.tick;
        let world = WORLD;
        for i in (0..self.sg.bl.len()).rev() {
            if self.sg.bl.born[i] == tick {
                continue; // spawned this tick: starts moving next tick
            }
            let bl = &self.sg.bl;
            let (ox, oy, mut dx, mut dy, step, kind) = (bl.x[i], bl.y[i], bl.dx[i], bl.dy[i], bl.spd[i], bl.kind[i]);
            // homing: a guided torpedo toward its owner's cursor, a Tracker's
            // torpedo toward its mark
            if kind != 1 {
                if let Some((gx, gy, turn)) = self.bullet_goal(kind, bl.owner[i], bl.owner_id[i]) {
                    (dx, dy) = turn_toward(dx, dy, gx - ox, gy - oy, turn);
                    self.sg.bl.dx[i] = dx;
                    self.sg.bl.dy[i] = dy;
                }
            }
            let bl = &self.sg.bl;
            let (nx, ny) = (ox + dx * step, oy + dy * step);
            // clip at the first wall, in 5-unit sub-steps
            let (mut ex, mut ey, mut wall) = (nx, ny, false);
            if nx < 0.0 || ny < 0.0 || nx >= world || ny >= world {
                (ex, ey, wall) = (ox, oy, true);
            } else if !self.map.open {
                let (mut px, mut py) = (ox, oy);
                let n = (step / 5.0).ceil().max(1.0) as u32;
                for k in 1..=n {
                    let f = (k as f32 * 5.0 / step).min(1.0);
                    let (qx, qy) = (ox + dx * step * f, oy + dy * step * f);
                    if !los(&self.map, px, py, qx, qy) {
                        (ex, ey, wall) = (px, py, true);
                        break;
                    }
                    (px, py) = (qx, qy);
                }
            }
            let (owner, owner_id) = (bl.owner[i], bl.owner_id[i]);
            let bid = bl.id[i];
            let (dmg16, bkind, amb) = (bl.dmg[i], kind, bl.amb[i]);
            let hit = self.bullet_hit(ox, oy, ex, ey, owner, owner_id);
            let lev = self.lev_bullet_hit(ox, oy, ex, ey, owner, owner_id);
            let mut obj = self.bullet_obj_hit(ox, oy, ex, ey, owner);
            // a mine a shot touches is destroyed silently and the shot flies on
            // (so a blind shot learns nothing about where mines are)
            if let Some((f, o)) = obj {
                if o % super::objs::PER >= 4 && f <= hit.map_or(f32::MAX, |h| h.0) {
                    self.mine_shot(o);
                    obj = None;
                }
            }
            let hf = hit.map_or(f32::MAX, |h| h.0);
            let of = obj.map_or(f32::MAX, |h| h.0);
            if let Some(f) = lev.filter(|f| *f <= hf && *f <= of) {
                self.sg.bl.remove(i);
                self.shot_end(owner, owner_id, bid, 3);
                self.lev_damage(owner as usize, ox + (ex - ox) * f, oy + (ey - oy) * f, dmg16);
            } else if let Some((f, o)) = obj.filter(|_| of <= hf) {
                let _ = f;
                self.sg.bl.remove(i);
                // indistinguishable from a player hit (reason 2)
                self.shot_end(owner, owner_id, bid, 2);
                if self.alive[owner as usize] && self.ids[owner as usize] == owner_id {
                    self.trap(o, owner as usize);
                }
                self.decoy_damage(o, dmg16, owner);
            } else if let Some((_, q)) = hit {
                self.sg.bl.remove(i);
                self.shot_end(owner, owner_id, bid, 2);
                let o = owner as usize;
                // the first Ambush torpedo to hit a sub while it is still loaded
                let used = amb && self.alive[o] && self.ids[o] == owner_id && self.amb_armed(o);
                let dmg16 = if used { (dmg16 as f32 * t.cls_ghost_ambush_dmg) as u16 } else { dmg16 };
                if used {
                    self.amb_clear(o);
                }
                self.hit_player(q, owner, owner_id, dmg16, bkind);
                if used {
                    self.bal_amb_hit(o);
                    self.vanish(o, owner_id);
                }
            } else if wall {
                self.sg.bl.remove(i);
                self.shot_end(owner, owner_id, bid, 1);
                self.send_noise(0, ex, ey, t.hear_impact, [NONE, NONE]);
            } else if tick >= self.sg.bl.end[i] {
                self.sg.bl.remove(i);
                self.shot_end(owner, owner_id, bid, 0);
            } else {
                self.sg.bl.x[i] = nx;
                self.sg.bl.y[i] = ny;
                if kind == 2 {
                    let o = owner as usize;
                    if self.alive[o] && self.ids[o] == owner_id {
                        frame(&mut self.views[o].unrel, X_GUIDED, |b| {
                            b.u16(bid).f32(nx).f32(ny);
                        });
                    }
                }
            }
        }
    }

    fn shot_end(&mut self, owner: u32, owner_id: u32, bid: u16, reason: u8) {
        let o = owner as usize;
        if self.alive[o] && self.ids[o] == owner_id {
            if self.pg.guided[o] == bid {
                self.pg.guided[o] = 0;
            }
            frame(&mut self.views[o].unrel, X_SHOT_END, |b| {
                b.u16(bid).u8(reason);
            });
        }
    }

    /// The first player (alive, neither phantom nor protected, not the owner)
    /// within bullet + player radius of the segment (ox,oy)->(ex,ey).
    pub(super) fn bullet_hit(&self, ox: f32, oy: f32, ex: f32, ey: f32, owner: u32, owner_id: u32) -> Option<(f32, usize)> {
        let t = tune();
        // candidates by last tick's grid; players moved at most 5 units since
        let big = 1.0 + t.size_step * super::prog::SIZE_STEPS as f32; // the largest size step (playtest-round-11)
        let r = t.player_radius * (1.0 + t.cls_ironclad_hitr) * big + t.bullet_radius + 6.0;
        let g = &self.grid;
        let (x0, _) = cell_xy((ox.min(ex) - r).max(0.0), 0.0);
        let (x1, _) = cell_xy((ox.max(ex) + r).max(0.0), 0.0);
        let (_, y0) = cell_xy(0.0, (oy.min(ey) - r).max(0.0));
        let (_, y1) = cell_xy(0.0, (oy.max(ey) + r).max(0.0));
        let (sx, sy) = (ex - ox, ey - oy);
        let len2 = sx * sx + sy * sy;
        let mut best: Option<(f32, usize)> = None;
        for gy in y0..=y1 {
            let row = gy * GRID;
            let (a, b) = (g.start[row + x0] as usize, g.start[row + x1 + 1] as usize);
            for &q in &g.items[a..b] {
                let q = q as usize;
                if !self.alive[q] || self.sg.phase[q] != 0 || (q as u32 == owner && self.ids[q] == owner_id) {
                    continue;
                }
                let reach = self.pg.hitr[q] + t.bullet_radius;
                let (px, py) = (self.xs[q] - ox, self.ys[q] - oy);
                let f = if len2 > 0.0 { ((px * sx + py * sy) / len2).clamp(0.0, 1.0) } else { 0.0 };
                let (cx, cy) = (px - sx * f, py - sy * f);
                if cx * cx + cy * cy <= reach * reach && best.is_none_or(|(bf, _)| f < bf) {
                    best = Some((f, q));
                }
            }
        }
        best
    }

    /// A bullet from `owner` hits `q` at (x, y).
    fn hit_player(&mut self, q: usize, owner: u32, owner_id: u32, dmg16: u16, kind: u8) {
        self.sg.stat[ST_HITS] += 1;
        // a shooter who has since disconnected or died is credited with nothing
        let o = owner as usize;
        let shooter = if self.alive[o] && self.ids[o] == owner_id && self.sg.phase[o] != 1 { owner } else { NONE };
        // Survey Strike (progression A3): a torpedo from the Surveyor whose buoy echoed `q` hits harder
        let dmg16 = if kind == 0 && shooter != NONE && self.pg.survey[q] == (owner, owner_id) && self.pg.survey_until[q] > self.tick {
            (dmg16 as f32 * (1.0 + tune().obj_survey_dmg)).round().min(u16::MAX as f32) as u16
        } else {
            dmg16
        };
        self.bal.dart = kind == 1;
        self.damage_player(q, dmg16, shooter, if kind == 2 { 1 } else { 0 });
        self.bal.dart = false;
        // a Tracer Dart that did not kill marks its target for the shooter
        if kind == 1 && shooter != NONE && self.alive[q] && self.sg.phase[q] == 0 {
            self.mark_target(shooter as usize, q);
        }
    }

    /// Phantom Vanish: an Ambush torpedo hit a sub, so the shooter slips back
    /// into Silent Run (the Q cooldown is untouched) and Ambush loads again.
    fn vanish(&mut self, o: usize, owner_id: u32) {
        if !(self.alive[o] && self.ids[o] == owner_id && self.sg.phase[o] == 0 && self.pg.class[o] == super::prog::GHOST && self.pg.spec[o] == 1) {
            return;
        }
        let until = self.tick + tune().obj_vanish_ticks;
        if self.pg.silent_until[o] == 0 {
            self.pg.silent_list.push(o as u32);
        }
        self.pg.silent_until[o] = self.pg.silent_until[o].max(until);
        self.refresh_flags(o);
        self.amb_load(o);
    }

    /// `q` takes `dmg` (in 16ths of an HP) from `shooter` (a slot, NONE, or
    /// LEV_KILLER): hit waves and noise, or death.
    /// `cause` is the kill-feed weapon: 0 torpedo, 1 guided, 2 mine, 3 shockwave,
    /// 4 Leviathan.
    pub(super) fn damage_player(&mut self, q: usize, dmg: u16, shooter: u32, cause: u8) {
        let t = tune();
        let tick = self.tick;
        let (qx, qy) = (self.xs[q], self.ys[q]);
        let sh = if shooter == LEV_KILLER { NONE } else { shooter };
        self.bal_damage(q, dmg, shooter, cause);
        self.lev_noise(qx, qy, 3);
        if self.sg.hp16[q] > dmg {
            self.sg.hp16[q] -= dmg;
            self.sg.last_dmg[q] = tick;
            self.sg.ensure_active(q);
            self.sg.mark_vit(q);
            self.send_wave(1, qx, qy, t.hit_wave_range, [sh, q as u32]);
            self.send_noise(1, qx, qy, t.hear_hit, [sh, q as u32]);
        } else {
            self.kill_player(q, shooter, cause);
        }
    }

    /// `q` dies: phantom for `phantom_ticks`, XP and kills reset, the killer
    /// (if still connected) is paid.
    fn kill_player(&mut self, q: usize, killer: u32, cause: u8) {
        let t = tune();
        let tick = self.tick;
        self.sg.stat[ST_KILLS] += 1;
        self.bal_death(q, killer);
        let (victim_xp, victim_kills) = (self.sg.xp[q], self.sg.kills[q]);
        let victim_level = self.pg.level[q];
        let sg = &mut self.sg;
        sg.hp16[q] = 0;
        sg.phase[q] = 1;
        sg.until[q] = tick + t.phantom_ticks;
        sg.xp[q] = 0;
        sg.kills[q] = 0;
        sg.ensure_active(q);
        sg.mark_vit(q);
        let lev = killer == LEV_KILLER;
        let killer = if lev { NONE } else { killer };
        let kid = if lev { LEV_ID } else if killer == NONE { 0 } else { self.ids[killer as usize] };
        let kname = if lev { super::lev::lev_name(self.lev.kind) } else if killer == NONE { "" } else { self.names[killer as usize].as_str() };
        frame(&mut self.views[q].events, X_DIED, |b| {
            b.u32(tick).u32(kid).str(kname).u32(victim_xp).u16(victim_kills);
        });
        self.prog_death(q);
        self.bal_respawn_kit(q);
        let (qx, qy) = (self.xs[q], self.ys[q]);
        if killer != NONE {
            // one level's worth at the victim's level (playtest-round-13)
            let gain = (t.xp_kill_steps * super::prog::level_step(t, victim_level) as f32).round() as u32;
            self.give_xp(killer as usize, gain, 1, self.ids[q], Some(q));
            // the Reaver feeds on kills
            let k = killer as usize;
            if self.pg.class[k] == super::prog::HUNTER && self.pg.spec[k] == 2 && self.sg.phase[k] != 1 {
                let max = self.pg.hp_max16[k];
                self.sg.hp16[k] = self.sg.hp16[k].saturating_add(t.obj_reaver_heal.saturating_mul(16)).min(max);
                self.sg.mark_vit(k);
            }
            let (k, v) = (self.names[killer as usize].clone(), self.names[q].clone());
            let wc = cause | (self.pg.class[killer as usize] << 4);
            self.feed_push(&k, &v, wc, kid, self.ids[q]);
        }
        if lev {
            let v = self.names[q].clone();
            self.feed_push(super::lev::lev_name(self.lev.kind), &v, 4 | (7 << 4), LEV_ID, self.ids[q]);
        }
        self.lev_noise(qx, qy, 3);
        self.send_wave(2, qx, qy, t.kill_wave_range, [killer, q as u32]);
        self.send_noise(1, qx, qy, t.hear_kill, [killer, q as u32]);
    }
}

/// Rotate the unit vector (dx, dy) toward (tx, ty) by at most `max` radians.
fn turn_toward(dx: f32, dy: f32, tx: f32, ty: f32, max: f32) -> (f32, f32) {
    let d = (tx * tx + ty * ty).sqrt();
    if d < 1.0 {
        return (dx, dy);
    }
    let (ux, uy) = (tx / d, ty / d);
    let ang = (dx * uy - dy * ux).atan2(dx * ux + dy * uy);
    let a = ang.clamp(-max, max);
    let (s, c) = a.sin_cos();
    (dx * c - dy * s, dx * s + dy * c)
}
