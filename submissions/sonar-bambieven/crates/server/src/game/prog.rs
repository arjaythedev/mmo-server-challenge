//! Progression (docs/mmo-protocol.md 5.8, docs/requirements/progression.md):
//! levels, the seven stats, class and specialization.
//!
//! Everything is per-player struct-of-arrays. The derived numbers (max HP,
//! damage, regen, ping range and charge, hearing, reveal cut, fire-noise radius,
//! hit radius) are recomputed into their arrays only when a stat, the class or
//! the specialization changes (`derive`), never per tick. Bots never send the
//! progression opcodes, so for them this module costs one level check when they
//! earn XP and the PROGRESS frames at join and at each level-up.

use super::sg::*;
use super::*;
use sonar::tune::tune;

pub const STATS: usize = 7;
pub const CORVETTE: u8 = 1;
pub const GHOST: u8 = 2;
pub const HUNTER: u8 = 3;
pub const IRONCLAD: u8 = 4;
/// the Ghost's Silent Run bit in the flags byte
pub const F_SILENT: u8 = 0x20;
/// the largest size step (levels 24+ with `size_every` 8)
pub const SIZE_STEPS: u8 = 3;

/// Size step for a level (playtest-round-11): 0 at levels 1-7, then +1 every `size_every` levels, at most 3.
pub fn size_step(level: u8) -> u8 {
    (level / tune().size_every.max(1)).min(SIZE_STEPS)
}

/// The class field (flags bits 2-4) and high bits (6-7) of the flags byte, packed so the size step fits without a new
/// byte (docs/mmo-protocol.md 5.8, playtest-round-11): an Ironclad sends 4 + size in the class field and its mine pairs
/// in bits 6-7; every other class sends its class and the size in bits 6-7.
pub fn class_bits(class: u8, size: u8, pairs: u8) -> u8 {
    if class == IRONCLAD { ((IRONCLAD + size) << 2) | (pairs << 6) } else { (class << 2) | (size << 6) }
}

/// Class, size step and mine pairs from a flags byte (inverse of `class_bits`).
pub fn decode_class(flags: u8) -> (u8, u8, u8) {
    let c = (flags >> 2) & 7;
    if c >= IRONCLAD { (IRONCLAD, c - IRONCLAD, flags >> 6) } else { (c, flags >> 6, 0) }
}

#[derive(Default)]
pub struct Prog {
    pub level: Vec<u8>,
    pub points: Vec<u8>,
    pub stats: Vec<[u8; STATS]>,
    pub class: Vec<u8>,
    pub spec: Vec<u8>,
    /// cumulative XP at which the next level starts (u32::MAX at level 30)
    pub next_xp: Vec<u32>,
    // ---- derived (see `derive`)
    pub hp_max16: Vec<u16>,
    pub dmg16: Vec<u16>,
    pub regen16: Vec<u16>,
    pub full: Vec<u8>,
    pub range: Vec<f32>,
    /// multiplier on the radius at which this listener hears noises
    pub hear: Vec<f32>,
    /// fraction of the pinger's range within which a ping reveals this player
    pub reveal: Vec<f32>,
    /// radius at which this player's shots are heard
    pub fnoise: Vec<f32>,
    pub hitr: Vec<f32>,
    // ---- ability state
    pub q_ready: Vec<u32>,
    pub q_until: Vec<u32>,
    pub e_ready: Vec<u32>,
    pub silent_until: Vec<u32>,
    pub barrage_until: Vec<u32>,
    /// Ghost Ambush is loaded: Silent Run is on and no torpedo has used it
    pub amb_on: Vec<bool>,
    /// the live guided torpedo's bullet id (0 = none) and its steer point
    pub guided: Vec<u16>,
    pub steer: Vec<(f32, f32)>,
    /// the Tracer Dart mark: (slot, id) and the tick it ends
    pub mark: Vec<(u32, u32)>,
    pub mark_until: Vec<u32>,
    /// Survey Strike: the Surveyor (slot, id) whose buoy last echoed this sub, and the tick the boost ends
    pub survey: Vec<(u32, u32)>,
    pub survey_until: Vec<u32>,
    /// mines still carried (Ironclad)
    pub mines: Vec<u8>,
    /// how many players hear noises farther than normal (to skip the wider
    /// search when nobody does)
    pub hear_cnt: u32,
    /// e2e only (SONAR_DEBUG_LEVEL=1): start each life at this level (0 = off)
    pub debug_level: bool,
    pub dbg: Vec<u8>,
    pub silent_list: Vec<u32>,
    /// last non-zero move direction (unit): a decoy dropped while still drifts this way
    pub face: Vec<(f32, f32)>,
    /// players whose Q effect is running and ends before the cooldown does (playtest-round-9: KIT at the end)
    pub qend_list: Vec<u32>,
    pub mark_list: Vec<u32>,
}

impl Prog {
    pub fn grow(&mut self, n: usize) {
        self.level.resize(n, 1);
        self.points.resize(n, 0);
        self.stats.resize(n, [0; STATS]);
        self.class.resize(n, 0);
        self.spec.resize(n, 0);
        self.next_xp.resize(n, 0);
        self.hp_max16.resize(n, 0);
        self.dmg16.resize(n, 0);
        self.regen16.resize(n, 0);
        self.full.resize(n, 0);
        self.range.resize(n, 0.0);
        self.hear.resize(n, 1.0);
        self.reveal.resize(n, 1.0);
        self.fnoise.resize(n, 0.0);
        self.hitr.resize(n, 0.0);
        self.q_ready.resize(n, 0);
        self.q_until.resize(n, 0);
        self.face.resize(n, (0.0, -1.0));
        self.e_ready.resize(n, 0);
        self.silent_until.resize(n, 0);
        self.barrage_until.resize(n, 0);
        self.amb_on.resize(n, false);
        self.guided.resize(n, 0);
        self.steer.resize(n, (0.0, 0.0));
        self.mark.resize(n, (NONE, 0));
        self.mark_until.resize(n, 0);
        self.survey.resize(n, (NONE, 0));
        self.survey_until.resize(n, 0);
        self.mines.resize(n, 0);
    }
}

impl World {
    // ------------------------------------------------------------ lifecycle

    /// A joiner: level 1, no class, base numbers; told its PROGRESS.
    pub(super) fn prog_join(&mut self, slot: usize) {
        if self.pg.level.len() <= slot {
            self.pg.grow(slot + 1);
            self.ob.grow(slot + 1);
        }
        self.prog_reset(slot);
        self.sg.hp16[slot] = self.pg.hp_max16[slot];
        self.refresh_flags(slot);
        self.send_progress(slot);
    }

    /// A player left: its objects and timers go.
    pub(super) fn prog_leave(&mut self, slot: usize) {
        if slot >= self.pg.level.len() {
            return;
        }
        self.objs_clear(slot);
        self.prog_reset(slot);
    }

    /// Back to a level 1 ship with no class (join, death, leave).
    pub(super) fn prog_reset(&mut self, slot: usize) {
        let was_hear = self.pg.hear[slot] > 1.0;
        let p = &mut self.pg;
        p.level[slot] = 1;
        p.points[slot] = 0;
        p.stats[slot] = [0; STATS];
        p.class[slot] = 0;
        p.spec[slot] = 0;
        p.next_xp[slot] = tune().prog_xp[1];
        let n = p.dbg.get(slot).copied().unwrap_or(0);
        if n > 0 {
            p.level[slot] = n;
            p.points[slot] = points_by(tune(), n);
            let xp = tune().prog_xp[n as usize - 1];
            p.next_xp[slot] = tune().prog_xp.get(n as usize).copied().unwrap_or(u32::MAX);
            self.sg.xp[slot] = xp;
        }
        p.q_ready[slot] = 0;
        p.q_until[slot] = 0;
        p.face[slot] = (0.0, -1.0);
        p.e_ready[slot] = 0;
        p.silent_until[slot] = 0;
        p.barrage_until[slot] = 0;
        p.amb_on[slot] = false;
        p.guided[slot] = 0;
        p.mark[slot] = (NONE, 0);
        p.mark_until[slot] = 0;
        p.survey[slot] = (NONE, 0);
        p.survey_until[slot] = 0;
        p.mines[slot] = 0;
        if was_hear {
            p.hear_cnt -= 1;
            p.hear[slot] = 1.0;
        }
        self.derive(slot);
    }

    /// Death: everything resets, deployed objects vanish, the owner is told.
    pub(super) fn prog_death(&mut self, slot: usize) {
        self.objs_clear(slot);
        self.prog_reset(slot);
        self.refresh_flags(slot);
        self.send_progress(slot);
    }

    /// The class byte of an ECHO / ECHO_TRACK of this player: the flags byte's class field in the low 3 bits and its
    /// bits 6-7, so an echo decodes like STATE flags (class, size, mine pairs).
    pub(super) fn echo_cls(&self, slot: usize) -> u8 {
        ((self.states[slot] >> 2) & 7) | (self.states[slot] & 0xC0)
    }

    /// The flags byte of STATE / TICK_END: phase, class, size step, Silent Run, mine pairs.
    pub(super) fn refresh_flags(&mut self, slot: usize) {
        let ph = match self.sg.phase[slot] {
            1 => F_PHANTOM,
            2 => F_PROTECTED,
            _ => 0,
        };
        let silent = if self.pg.silent_until[slot] != 0 { F_SILENT } else { 0 };
        // Ironclad ammo: pairs of side mines shown, 0-3
        let pairs = if self.pg.class[slot] == IRONCLAD {
            let n = self.pg.mines[slot];
            if self.mine_cap(slot) > 3 { n.div_ceil(2) } else { n }.min(3)
        } else {
            0
        };
        let size = size_step(self.pg.level[slot]);
        self.states[slot] = ph | silent | class_bits(self.pg.class[slot], size, pairs);
    }

    // ------------------------------------------------------------ Ambush (Ghost)

    /// Is this Ghost's Ambush loaded (Silent Run on and unused)?
    #[inline]
    pub(super) fn amb_armed(&self, slot: usize) -> bool {
        self.pg.amb_on[slot]
    }

    /// Load Ambush (Silent Run just started); tells the owner's HUD on a flip.
    pub(super) fn amb_load(&mut self, slot: usize) {
        if self.pg.class[slot] == GHOST && !self.pg.amb_on[slot] {
            self.pg.amb_on[slot] = true;
            self.send_kit(slot);
        }
    }

    /// Ambush used up, or Silent Run ended.
    pub(super) fn amb_clear(&mut self, slot: usize) {
        if self.pg.amb_on[slot] {
            self.pg.amb_on[slot] = false;
            self.send_kit(slot);
        }
    }

    // ------------------------------------------------------------ derived numbers

    /// Recompute the per-player numbers from stats, class and spec (only when
    /// one of them changed). Current HP keeps its fraction of the maximum.
    pub(super) fn derive(&mut self, slot: usize) {
        let t = tune();
        let (st, c, sp) = (self.pg.stats[slot], self.pg.class[slot], self.pg.spec[slot]);
        let f = |i: usize| st[i] as f32;
        let (mut hp, mut dmg, mut regen, mut rng, mut rch) = (1.0f32, 1.0 + t.stat_damage * f(2), 1.0 + t.stat_repair * f(1), 1.0 + t.stat_range * f(3), t.stat_recharge * f(4));
        let (mut cut, mut noise, mut hitr) = (0.0f32, -t.stat_noise * f(6), 0.0f32);
        match c {
            CORVETTE => {
                rng += t.cls_corvette_range;
                rch += t.cls_corvette_recharge;
                dmg += t.cls_corvette_damage;
            }
            GHOST => {
                cut = t.cls_ghost_cut;
                noise += t.cls_ghost_noise;
                hp += t.cls_ghost_hp;
            }
            HUNTER => {
                dmg += t.cls_hunter_damage;
                hp += t.cls_hunter_hp;
                noise += t.cls_hunter_noise;
            }
            IRONCLAD => {
                hp += t.cls_ironclad_hp;
                hitr = t.cls_ironclad_hitr;
                noise += t.cls_ironclad_noise;
                if sp == 2 {
                    hp += t.cls_jugg_hp;
                    regen *= t.cls_jugg_regen;
                }
            }
            _ => {}
        }
        let max = ((t.hp_max as f32 + t.stat_hull_hp * f(0)) * hp).round().clamp(16.0, 4000.0) as u16 * 16;
        let was_hear = self.pg.hear[slot] > 1.0;
        let hear = 1.0 + t.stat_hearing * f(5);
        let old = self.pg.hp_max16[slot];
        if old != 0 && old != max && self.sg.hp16[slot] != 0 {
            self.sg.hp16[slot] = ((self.sg.hp16[slot] as u32 * max as u32 / old as u32) as u16).clamp(1, max);
        }
        let p = &mut self.pg;
        p.hp_max16[slot] = max;
        p.dmg16[slot] = (t.damage as f32 * 16.0 * dmg).round().max(1.0) as u16;
        p.regen16[slot] = (t.regen_per_tick * 16.0 * regen).round().max(1.0) as u16;
        p.full[slot] = (t.ping_full_ticks as f32 * (1.0 - rch)).round().clamp(10.0, 250.0) as u8;
        p.range[slot] = t.wave_range * rng;
        p.hear[slot] = hear;
        p.reveal[slot] = (1.0 - t.stat_reveal * f(6) - cut).clamp(0.2, 1.0);
        p.fnoise[slot] = t.hear_fire * (1.0 + noise).max(0.1);
        p.hitr[slot] = t.player_radius * (1.0 + hitr) * (1.0 + t.size_step * size_step(p.level[slot]) as f32);
        if (hear > 1.0) != was_hear {
            if hear > 1.0 {
                p.hear_cnt += 1;
            } else {
                p.hear_cnt -= 1;
            }
        }
        // a charge above the new full is clipped
        if self.sg.charge[slot] > p.full[slot] {
            self.sg.charge[slot] = p.full[slot];
        }
    }

    /// Longest hearing multiplier a listener can have.
    pub(super) fn hear_max(&self) -> f32 {
        if self.pg.hear_cnt == 0 {
            1.0
        } else {
            1.0 + tune().stat_hearing * tune().prog_stat_max as f32
        }
    }

    // ------------------------------------------------------------ levels

    /// XP changed: level up as far as the table allows (a point every `prog_point_every` levels).
    pub(super) fn prog_xp(&mut self, slot: usize) {
        if self.sg.xp[slot] < self.pg.next_xp[slot] {
            return;
        }
        let t = tune();
        let xp = self.sg.xp[slot];
        let mut lv = self.pg.level[slot] as usize;
        while lv < t.prog_xp.len() && xp >= t.prog_xp[lv] {
            lv += 1;
            if point_at(t, lv as u8) {
                self.pg.points[slot] += 1;
            }
        }
        let grew = size_step(lv as u8) != size_step(self.pg.level[slot]);
        self.pg.level[slot] = lv as u8;
        self.pg.next_xp[slot] = t.prog_xp.get(lv).copied().unwrap_or(u32::MAX);
        if grew {
            // bigger sub: new hit radius and flags (playtest-round-11)
            self.derive(slot);
            self.refresh_flags(slot);
        }
        self.send_progress(slot);
    }

    // ------------------------------------------------------------ input

    pub(super) fn on_stat(&mut self, slot: usize, payload: &[u8]) {
        if payload.len() != 1 {
            return self.xreject(slot, X_STAT, R_BAD_INPUT);
        }
        if !self.attempt_ok(slot) {
            return;
        }
        let i = payload[0] as usize;
        if i >= STATS || stat_off(tune(), i) || self.pg.points[slot] == 0 || self.pg.stats[slot][i] >= tune().prog_stat_max {
            return self.xreject(slot, X_STAT, R_NOT_ALLOWED);
        }
        self.pg.stats[slot][i] += 1;
        self.pg.points[slot] -= 1;
        self.derive(slot);
        self.sg.mark_vit(slot);
        self.send_progress(slot);
    }

    pub(super) fn on_pick(&mut self, slot: usize, payload: &[u8]) {
        let t = tune();
        if payload.len() != 2 {
            return self.xreject(slot, X_PICK, R_BAD_INPUT);
        }
        if !self.attempt_ok(slot) {
            return;
        }
        let (tier, choice) = (payload[0], payload[1]);
        let (lv, c, sp) = (self.pg.level[slot], self.pg.class[slot], self.pg.spec[slot]);
        let ok = match tier {
            0 => lv >= t.prog_class_level && c == 0 && (1..=4).contains(&choice),
            1 => lv >= t.prog_spec_level && c != 0 && sp == 0 && (1..=2).contains(&choice),
            _ => false,
        };
        if !ok {
            return self.xreject(slot, X_PICK, R_NOT_ALLOWED);
        }
        self.bal_pick(slot, tier);
        if tier == 0 {
            self.pg.class[slot] = choice;
            if choice == IRONCLAD {
                self.pg.mines[slot] = t.obj_mines as u8;
            }
        } else {
            self.pg.spec[slot] = choice;
            if c == IRONCLAD && choice == 1 {
                self.pg.mines[slot] += (t.obj_mines_minelayer - t.obj_mines) as u8;
            }
        }
        self.derive(slot);
        self.refresh_flags(slot);
        self.sg.mark_vit(slot);
        self.send_progress(slot);
        self.send_kit(slot);
    }

    // ------------------------------------------------------------ frames

    pub(super) fn send_progress(&mut self, slot: usize) {
        let t = tune();
        let p = &self.pg;
        let lv = p.level[slot] as usize;
        let next = if lv >= t.prog_xp.len() { 0 } else { t.prog_xp[lv] };
        let (level, points, st, class, spec) = (p.level[slot], p.points[slot], p.stats[slot], p.class[slot], p.spec[slot]);
        let (hp, full, range, cd) = (p.hp_max16[slot] / 16, p.full[slot] as u16, p.range[slot] as u16, t.fire_cd_ticks as u16);
        let base = t.prog_xp[lv - 1];
        frame(&mut self.views[slot].events, X_PROGRESS, |b| {
            b.u8(level).u8(points);
            for s in st {
                b.u8(s);
            }
            b.u8(class).u8(spec).u16(hp).u16(full).u16(range).u16(cd).u32(base).u32(next);
        });
    }

    /// The Q / E state of the HUD.
    pub(super) fn send_kit(&mut self, slot: usize) {
        let tick = self.tick;
        let p = &self.pg;
        let (qr, qu) = (p.q_ready[slot], p.q_until[slot]);
        let (qs, qt) = if tick >= qr {
            (0u8, 0u32)
        } else if tick < qu {
            (1, qu - tick)
        } else {
            (2, qr - tick)
        };
        let (count, max) = match p.class[slot] {
            GHOST => (self.ob.count(slot, 2, 4) as u8, self.decoy_limit(slot) as u8),
            IRONCLAD => (p.mines[slot], self.mine_cap(slot) as u8),
            _ => (0, 0),
        };
        let amb = (self.amb_armed(slot) as u8) | ((p.class[slot] == GHOST) as u8) << 1;
        let ecd = p.e_ready[slot].saturating_sub(tick).min(u16::MAX as u32) as u16;
        frame(&mut self.views[slot].events, X_KIT, |b| {
            b.u8(qs).u16(qt.min(u16::MAX as u32) as u16).u8(count).u8(max).u16(ecd).u8(amb);
        });
    }
}

// ------------------------------------------------------------ playtest-round-13 rules

/// Does reaching `level` give a perk point? Levels 2, 4, 6 ... with `prog_point_every` = 2.
pub(super) fn point_at(t: &sonar::tune::Tune, level: u8) -> bool {
    level >= 2 && level % t.prog_point_every.max(1) == 0
}

/// Points earned on the way to `level` (a fresh sub at that level).
pub(super) fn points_by(t: &sonar::tune::Tune, level: u8) -> u8 {
    (2..=level).filter(|&l| point_at(t, l)).count() as u8
}

/// A stat that is no longer offered (Ping Range, Hearing).
pub(super) fn stat_off(t: &sonar::tune::Tune, i: usize) -> bool {
    t.prog_stats_off.iter().any(|&o| o as usize == i)
}

/// XP from `level` to the next one; at the top level, the last step's size. "One level's worth".
pub(super) fn level_step(t: &sonar::tune::Tune, level: u8) -> u32 {
    let x = &t.prog_xp;
    let l = (level as usize).clamp(1, x.len() - 1);
    x[l] - x[l - 1]
}
