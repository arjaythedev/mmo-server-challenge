//! Balance recording (docs/balance/RECORD.md, docs/requirements/balance.md, D27) and the
//! headless `tourney` runner.
//!
//! One record per player life, JSON Lines. Counters live in a fixed per-slot array
//! (`Bal::life`, sized in `sg_join` next to the other per-slot arrays) and are bumped with
//! plain increments, behind `if bal.on`. A line is formatted into a reused buffer only when a
//! life ends; full buffers go to a writer thread over a channel and come back for reuse, so
//! file I/O never runs inside the tick. Recording is enabled by `SONAR_BALANCE_LOG=<path>`
//! (normal server) or always in the tourney.
//!
//! Damage counters are kept in sixteenths of an HP (the sim's unit) and printed as whole HP.


use super::sg::LEV_KILLER;
use super::*;
use std::io::Write;
use std::sync::mpsc::{channel, Receiver, Sender};

pub const W_TORPEDO: usize = 0;
pub const W_GUIDED: usize = 1;
pub const W_DART: usize = 2;
pub const W_MINE: usize = 3;
pub const W_SHOCK: usize = 4;

/// Counters of the life a slot is living.
#[derive(Clone, Copy)]
pub struct Life {
    pub live: bool,
    /// an AI sub (set by ai_spawn: `self.ai` is taken out of the World during ai_step)
    pub ai: bool,
    /// 1..=5 index into BUILDS when the mix is `builds`, else 0
    pub build: u8,
    pub start: u32,
    pub class_at: u32,
    pub spec_at: u32,
    pub xp: u32,
    pub xp_class: u32,
    pub xp_spec: u32,
    pub xp_kill: u32,
    pub xp_lev: u32,
    pub kills_by: [u32; 5],
    pub dealt16: u32,
    pub taken16: u32,
    pub lev16: u32,
    pub fire: u32,
    pub ping: u32,
    pub q: u32,
    pub e: u32,
    pub hits: [u32; 5],
    pub decoy: u32,
    /// Ambush torpedo hits on subs / trap marks triggered for this owner
    pub amb: u32,
    pub traps: u32,
}

const NO_TICK: u32 = u32::MAX;

/// Counters of the creature stay in progress (one creature alive at a time).
#[derive(Clone, Copy, Default)]
pub struct Cr {
    pub live: bool,
    pub kind: u8,
    pub hp: u32,
    pub start: u32,
    /// damage dealt to subs (sixteenths), hits landed on subs, subs killed
    pub dealt16: u32,
    pub hits: u32,
    pub kills: u32,
    /// XP it paid out on its death
    pub xp: u32,
}

impl Default for Life {
    fn default() -> Self {
        Life {
            live: false,
            ai: false,
            build: 0,
            start: 0,
            class_at: NO_TICK,
            spec_at: NO_TICK,
            xp: 0,
            xp_class: 0,
            xp_spec: 0,
            xp_kill: 0,
            xp_lev: 0,
            kills_by: [0; 5],
            dealt16: 0,
            taken16: 0,
            lev16: 0,
            fire: 0,
            ping: 0,
            q: 0,
            e: 0,
            hits: [0; 5],
            decoy: 0,
            amb: 0,
            traps: 0,
        }
    }
}

struct Writer {
    tx: Sender<Vec<u8>>,
    back: Receiver<Vec<u8>>,
    th: std::thread::JoinHandle<()>,
}

pub struct Bal {
    pub on: bool,
    pub life: Vec<Life>,
    /// the hit being resolved is a Tracer Dart (damage_player only sees cause 0)
    pub dart: bool,
    /// tourney: every sub spawns and respawns at this level (1 = off) with `kit`
    pub start_level: u8,
    pub kit: Vec<Kit>,
    /// the creature stay being recorded
    pub cr: Cr,
    /// finished lines not yet handed to the writer (the whole output when there is no writer)
    pub pend: Vec<u8>,
    line: Vec<u8>,
    flush_at: usize,
    out: Option<Writer>,
}

impl Default for Bal {
    fn default() -> Self {
        Bal { on: false, life: Vec::new(), dart: false, start_level: 1, kit: Vec::new(), cr: Cr::default(), pend: Vec::new(), line: Vec::new(), flush_at: 0, out: None }
    }
}

impl Bal {
    /// Recording from the environment (`SONAR_BALANCE_LOG`), else off.
    pub fn from_env() -> Bal {
        let mut b = Bal::default();
        if let Ok(p) = std::env::var("SONAR_BALANCE_LOG") {
            if !p.is_empty() {
                b.enable(&p, 0).unwrap_or_else(|e| eprintln!("SONAR_BALANCE_LOG {p}: {e}"));
            }
        }
        b
    }

    /// Record to `path` (append). `flush_at` bytes of lines are batched before they go to the
    /// writer thread (0 = each life).
    pub fn enable(&mut self, path: &str, flush_at: usize) -> std::io::Result<()> {
        let mut f = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
        let (tx, rx) = channel::<Vec<u8>>();
        let (btx, back) = channel::<Vec<u8>>();
        let th = std::thread::Builder::new()
            .name("balance-log".into())
            .spawn(move || {
                for mut v in rx {
                    let _ = f.write_all(&v);
                    v.clear();
                    let _ = btx.send(v);
                }
                let _ = f.flush();
            })
            .expect("balance writer");
        self.out = Some(Writer { tx, back, th });
        self.on = true;
        self.flush_at = flush_at;
        self.pend.reserve(flush_at.max(4096) * 2);
        self.line.reserve(1024);
        Ok(())
    }

    /// Record in memory only (tests): lines stay in `pend`.
    pub fn memory() -> Bal {
        let mut b = Bal { on: true, ..Bal::default() };
        b.line.reserve(1024);
        b
    }

    pub fn grow(&mut self, n: usize) {
        if self.on && self.life.len() < n {
            self.life.resize(n, Life::default());
            self.kit.resize(n, Kit::default());
        }
    }

    fn flush(&mut self) {
        if self.pend.is_empty() {
            return;
        }
        if let Some(w) = &self.out {
            let spare = w.back.try_recv().unwrap_or_else(|_| Vec::with_capacity(self.flush_at.max(4096) * 2));
            let full = std::mem::replace(&mut self.pend, spare);
            let _ = w.tx.send(full);
        }
    }

    /// Hand everything to the writer and wait for it to finish the file.
    pub fn close(&mut self) {
        self.flush();
        if let Some(w) = self.out.take() {
            drop(w.tx);
            let _ = w.th.join();
        }
    }

    /// The run header line.
    pub fn header(&mut self, source: &str, seed: u64, mix: &str, subs: usize, ticks: u32, start_level: u8, ai_mode: &str) {
        if !self.on {
            return;
        }
        let crc = sonar::tune::crc32(include_bytes!("../../../../data/sonar.json"));
        let _ = writeln!(
            self.pend,
            "{{\"kind\":\"run\",\"source\":\"{source}\",\"seed\":{seed},\"mix\":\"{mix}\",\"subs\":{subs},\"ticks\":{ticks},\"start_level\":{start_level},\"ai_mode\":\"{ai_mode}\",\"tick_hz\":{TICK_HZ},\"sonar_crc\":\"{crc:08x}\"}}"
        );
        self.flush();
    }
}

/// A start-level kit (tourney): class, spec and spent stat points.
#[derive(Clone, Copy, Default)]
pub struct Kit {
    pub on: bool,
    pub class: u8,
    pub spec: u8,
    pub stats: [u8; 7],
}

#[inline]
fn whole(x16: u32) -> u32 {
    (x16 + 8) / 16
}

impl World {
    // ------------------------------------------------------------ hooks (each is `if on` first)

    /// A life starts: join, or the phantom of a dead player rematerializing.
    #[inline]
    pub(super) fn bal_begin(&mut self, slot: usize) {
        if self.bal.on && !self.bal.life[slot].live {
            self.bal.life[slot] = Life { live: true, ai: self.bal.life[slot].ai, build: self.bal.life[slot].build, start: self.tick, ..Life::default() };
        }
    }

    /// The phantom rematerializes: a new life; a start-level kit already in place counts from now.
    #[inline]
    pub(super) fn bal_rebirth(&mut self, slot: usize) {
        if self.bal.on && !self.bal.life[slot].live {
            self.bal_begin(slot);
            let (c, s) = (self.pg.class[slot] != 0, self.pg.spec[slot] != 0);
            let l = &mut self.bal.life[slot];
            if c {
                l.class_at = self.tick;
            }
            if s {
                l.spec_at = self.tick;
            }
        }
    }

    /// Tourney start level: this sub takes its level, class, spec and stat points now.
    pub(super) fn bal_start(&mut self, slot: usize, kit: (u8, u8, [u8; 7])) {
        self.bal.kit[slot] = Kit { on: true, class: kit.0, spec: kit.1, stats: kit.2 };
        self.apply_kit(slot);
        let (c, s) = (self.pg.class[slot] != 0, self.pg.spec[slot] != 0);
        let l = &mut self.bal.life[slot];
        if c {
            l.class_at = self.tick;
        }
        if s {
            l.spec_at = self.tick;
        }
    }

    /// After a death reset: back to the start level and kit (the phantom carries it).
    #[inline]
    pub(super) fn bal_respawn_kit(&mut self, q: usize) {
        if self.bal.on && self.bal.kit.get(q).is_some_and(|k| k.on) {
            self.apply_kit(q);
        }
    }

    fn apply_kit(&mut self, slot: usize) {
        let t = sonar::tune::tune();
        let (lv, k) = (self.bal.start_level, self.bal.kit[slot]);
        self.pg.dbg[slot] = lv;
        self.prog_reset(slot); // level, points and XP of the start level
        if lv >= t.prog_class_level {
            self.pg.class[slot] = k.class;
            if k.class == super::prog::IRONCLAD {
                self.pg.mines[slot] = t.obj_mines as u8;
            }
        }
        if lv >= t.prog_spec_level && self.pg.class[slot] != 0 {
            self.pg.spec[slot] = k.spec;
            if k.class == super::prog::IRONCLAD && k.spec == 1 {
                self.pg.mines[slot] += (t.obj_mines_minelayer - t.obj_mines) as u8;
            }
        }
        let spent: u8 = k.stats.iter().sum();
        self.pg.stats[slot] = k.stats;
        self.pg.points[slot] = self.pg.points[slot].saturating_sub(spent);
        self.derive(slot);
        self.sg.hp16[slot] = self.pg.hp_max16[slot];
        self.refresh_flags(slot);
        self.send_progress(slot);
        self.send_kit(slot);
    }

    #[inline]
    pub(super) fn bal_count(&mut self, slot: usize, what: u8) {
        if self.bal.on {
            let l = &mut self.bal.life[slot];
            match what {
                0 => l.fire += 1,
                1 => l.ping += 1,
                2 => l.q += 1,
                _ => l.e += 1,
            }
        }
    }

    #[inline]
    pub(super) fn bal_pick(&mut self, slot: usize, tier: u8) {
        if self.bal.on {
            let l = &mut self.bal.life[slot];
            if tier == 0 {
                l.class_at = self.tick;
            } else {
                l.spec_at = self.tick;
            }
        }
    }

    #[inline]
    pub(super) fn bal_xp(&mut self, slot: usize, gain: u32, reason: u8) {
        if self.bal.on {
            let (c, s) = (self.pg.class[slot] != 0, self.pg.spec[slot] != 0);
            let l = &mut self.bal.life[slot];
            l.xp += gain;
            if c {
                l.xp_class += gain;
            }
            if s {
                l.xp_spec += gain;
            }
            match reason {
                1 => l.xp_kill += gain,
                2 => l.xp_lev += gain,
                _ => {}
            }
        }
    }

    /// `q` takes `dmg16` from `shooter` (slot, NONE, LEV_KILLER) by `cause`; `hp16` is its HP
    /// before the hit, so the amount counted never exceeds what it had left.
    #[inline]
    pub(super) fn bal_damage(&mut self, q: usize, dmg16: u16, shooter: u32, cause: u8) {
        if !self.bal.on {
            return;
        }
        let d = dmg16.min(self.sg.hp16[q]) as u32;
        self.bal.life[q].taken16 += d;
        if shooter == LEV_KILLER {
            self.bal.cr.dealt16 += d;
            self.bal.cr.hits += 1;
        }
        if (shooter as usize) < self.bal.life.len() && shooter != q as u32 {
            let w = match cause {
                0 if self.bal.dart => W_DART,
                0 => W_TORPEDO,
                1 => W_GUIDED,
                2 => W_MINE,
                3 => W_SHOCK,
                _ => return,
            };
            let l = &mut self.bal.life[shooter as usize];
            l.dealt16 += d;
            l.hits[w] += 1;
        }
    }

    #[inline]
    pub(super) fn bal_lev(&mut self, owner: usize, dealt: u32) {
        if self.bal.on {
            self.bal.life[owner].lev16 += dealt * 16;
        }
    }

    #[inline]
    pub(super) fn bal_amb_hit(&mut self, owner: usize) {
        if self.bal.on && owner < self.bal.life.len() {
            self.bal.life[owner].amb += 1;
        }
    }

    #[inline]
    pub(super) fn bal_trap(&mut self, owner: usize) {
        if self.bal.on && owner < self.bal.life.len() {
            self.bal.life[owner].traps += 1;
        }
    }

    #[inline]
    pub(super) fn bal_decoy_hit(&mut self, owner: usize) {
        if self.bal.on && owner < self.bal.life.len() {
            self.bal.life[owner].decoy += 1;
        }
    }

    /// `q` is killed by `killer` (before its progression resets).
    #[inline]
    pub(super) fn bal_death(&mut self, q: usize, killer: u32) {
        if !self.bal.on {
            return;
        }
        let kc: i8 = if killer == LEV_KILLER {
            self.bal.cr.kills += 1;
            -1
        } else if (killer as usize) < self.bal.life.len() {
            let k = killer as usize;
            if self.bal.life[k].live {
                self.bal.life[k].kills_by[self.pg.class[q] as usize] += 1;
            }
            self.pg.class[k] as i8
        } else {
            0
        };
        self.bal_end(q, "death", kc);
    }

    /// The slot leaves (the AI retired, a disconnect).
    #[inline]
    pub(super) fn bal_leave(&mut self, slot: usize) {
        if self.bal.on && slot < self.bal.life.len() {
            self.bal.kit[slot].on = false;
            self.bal_end(slot, "leave", -2);
        }
    }

    /// Every live life ends with "run_end", and the file is complete.
    /// A creature surfaces with `hp` (a stay still open is closed as departed first).
    pub(super) fn bal_cr_start(&mut self, kind: u8, hp: u32) {
        if !self.bal.on {
            return;
        }
        self.bal_cr_end("depart");
        self.bal.cr = Cr { live: true, kind, hp, start: self.tick, ..Cr::default() };
    }

    /// XP paid on the creature's death.
    #[inline]
    pub(super) fn bal_cr_xp(&mut self, gain: u32) {
        if self.bal.on {
            self.bal.cr.xp += gain;
        }
    }

    /// The creature stay ends: "killed", "depart" or "run_end" (docs/balance/RECORD.md).
    pub(super) fn bal_cr_end(&mut self, end: &str) {
        if !self.bal.on || !self.bal.cr.live {
            return;
        }
        let c = self.bal.cr;
        self.bal.cr.live = false;
        let (taken, hunters) = (self.lev.taken, self.lev.nledger);
        let name = super::lev::lev_name(c.kind);
        let name = name.strip_prefix("The ").unwrap_or(name);
        let bal = &mut self.bal;
        let b = &mut bal.line;
        b.clear();
        let _ = write!(
            b,
            "{{\"kind\":\"creature\",\"type\":\"{name}\",\"end\":\"{end}\",\"hp\":{},\"ticks\":{},\"taken\":{taken},\"hunters\":{hunters},\"dmg_dealt\":{},\"hits\":{},\"kills\":{},\"xp\":{}}}",
            c.hp,
            self.tick.saturating_sub(c.start),
            whole(c.dealt16),
            c.hits,
            c.kills,
            c.xp
        );
        b.push(b'\n');
        bal.pend.extend_from_slice(b);
        if bal.pend.len() >= bal.flush_at {
            bal.flush();
        }
    }

    pub fn bal_finish(&mut self) {
        if !self.bal.on {
            return;
        }
        for s in 0..self.bal.life.len() {
            self.bal_end(s, "run_end", -2);
        }
        self.bal_cr_end("run_end");
        self.bal.close();
    }

    /// Write the record of the life in `slot` (if there is one) and close it.
    fn bal_end(&mut self, slot: usize, end: &str, killer_cls: i8) {
        let l = self.bal.life[slot];
        if !l.live || slot >= self.pg.level.len() {
            return;
        }
        self.bal.life[slot].live = false;
        let tick = self.tick;
        let since = |at: u32| if at == NO_TICK { 0 } else { tick.saturating_sub(at) };
        let (cls, spec, level, st) = (self.pg.class[slot], self.pg.spec[slot], self.pg.level[slot], self.pg.stats[slot]);
        let bal = &mut self.bal;
        let b = &mut bal.line;
        b.clear();
        let kills: u32 = l.kills_by.iter().sum();
        let _ = write!(
            b,
            "{{\"kind\":\"life\",\"ai\":{},\"build\":\"{}\",\"cls\":{cls},\"spec\":{spec},\"stats\":[{},{},{},{},{},{},{}],\"end\":\"{end}\",\"killer_cls\":{killer_cls},\"level\":{level},\"life_ticks\":{},\"class_ticks\":{},\"spec_ticks\":{},\"xp\":{},\"xp_class\":{},\"xp_spec\":{},\"xp_kill\":{},\"xp_lev\":{},\"kills\":{kills},\"kills_by_cls\":[{},{},{},{},{}],\"dmg_dealt\":{},\"dmg_taken\":{},\"dmg_lev\":{},\"fire\":{},\"ping\":{},\"q\":{},\"e\":{},\"hits\":{{\"torpedo\":{},\"guided\":{},\"dart\":{},\"mine\":{},\"shock\":{}}},\"decoy_hits_taken\":{},\"amb_hits\":{},\"traps\":{}}}",
            l.ai,
            if l.build == 0 { "" } else { BUILD_NAMES[l.build as usize - 1] },
            st[0],
            st[1],
            st[2],
            st[3],
            st[4],
            st[5],
            st[6],
            tick.saturating_sub(l.start),
            since(l.class_at),
            since(l.spec_at),
            l.xp,
            l.xp_class,
            l.xp_spec,
            l.xp_kill,
            l.xp_lev,
            l.kills_by[0],
            l.kills_by[1],
            l.kills_by[2],
            l.kills_by[3],
            l.kills_by[4],
            whole(l.dealt16),
            whole(l.taken16),
            whole(l.lev16),
            l.fire,
            l.ping,
            l.q,
            l.e,
            l.hits[W_TORPEDO],
            l.hits[W_GUIDED],
            l.hits[W_DART],
            l.hits[W_MINE],
            l.hits[W_SHOCK],
            l.decoy,
            l.amb,
            l.traps
        );
        b.push(b'\n');
        bal.pend.extend_from_slice(b);
        if bal.pend.len() >= bal.flush_at {
            bal.flush();
        }
    }
}

// ---------------------------------------------------------------- forced mixes (tourney)

/// The five reference builds: (stat index, points), spent in this order.
/// Stat order: 0 Hull, 1 Repair, 2 Damage, 3 Range (off), 4 Recharge, 5 Hearing (off), 6 Stealth (playtest-round-13:
/// 15 points by level 30, so a build fills about three perks).
pub const BUILD_NAMES: [&str; 5] = ["glass", "tank", "stealth", "brawler", "scout"];

pub const BUILDS: [[(u8, u8); 3]; 5] = [
    [(2, 5), (4, 5), (1, 3)], // glass
    [(0, 5), (1, 4), (2, 2)], // tank
    [(6, 5), (4, 3), (1, 3)], // stealth
    [(0, 3), (2, 5), (1, 3)], // brawler
    [(4, 5), (6, 3), (1, 3)], // scout
];

/// Which class / spec / build each AI sub is forced to (by spawn order; a sub keeps it across respawns).
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub enum Mix {
    #[default]
    Free,
    Even,
    Builds,
    Class(u8),
}

impl Mix {
    pub fn parse(s: &str) -> Option<Mix> {
        match s {
            "free" => Some(Mix::Free),
            "even" => Some(Mix::Even),
            "builds" => Some(Mix::Builds),
            _ => s.strip_prefix("class=").and_then(|k| k.parse::<u8>().ok()).filter(|k| (1..=4).contains(k)).map(Mix::Class),
        }
    }

    pub fn name(self) -> String {
        match self {
            Mix::Free => "free".into(),
            Mix::Even => "even".into(),
            Mix::Builds => "builds".into(),
            Mix::Class(k) => format!("class={k}"),
        }
    }
}

/// Apply the mix to the `k`th sub's brain.
pub fn force_brain(b: &mut super::ai::Brain, mix: Mix, k: u64) {
    let k = k as usize;
    match mix {
        Mix::Free => {}
        Mix::Class(c) => b.force(Some(c), None, None),
        Mix::Even => b.force(Some(1 + (k % 4) as u8), Some(1 + ((k / 4) % 2) as u8), None),
        Mix::Builds => b.force(Some(1 + (k % 4) as u8), Some(1 + ((k / 4) % 2) as u8), Some(BUILDS[k % 5])),
    }
}

// ---------------------------------------------------------------- the headless runner

pub struct Cfg {
    pub subs: usize,
    pub minutes: f64,
    pub seed: u64,
    pub mix: Mix,
    pub out: String,
    pub runs: u32,
    pub start_level: u8,
    pub terrain: String,
    /// tourney AI: false = the live AI (`base`), true = `sharp`
    pub sharp: bool,
}

/// Run `cfg.runs` tournaments (seeds seed, seed+1, ...) and append their records to `cfg.out`.
pub fn run_tourney(cfg: &Cfg) {
    let ticks = (cfg.minutes * 60.0 * TICK_HZ as f64).round() as u32;
    let _ = std::fs::remove_file(&cfg.out);
    if let Some(d) = std::path::Path::new(&cfg.out).parent().filter(|d| !d.as_os_str().is_empty()) {
        let _ = std::fs::create_dir_all(d);
    }
    for r in 0..cfg.runs {
        let seed = cfg.seed + r as u64;
        let map = TerrainMap::load(&cfg.terrain).unwrap_or_else(|e| {
            eprintln!("terrain {}: {e}", cfg.terrain);
            std::process::exit(1);
        });
        let mut w = super::replay_api::new_world(seed, map);
        w.seed_creatures(seed);
        w.udp = false;
        w.ai.target = cfg.subs;
        w.ai.mix = cfg.mix;
        w.ai.sharp = cfg.sharp;
        w.bal.enable(&cfg.out, 1 << 16).expect("open --out");
        let lv = cfg.start_level.max(1);
        w.bal.start_level = lv;
        w.bal.header("tourney", seed, &cfg.mix.name(), cfg.subs, ticks, lv, if cfg.sharp { "sharp" } else { "base" });
        let st = crate::net::NetStats::default();
        let t0 = std::time::Instant::now();
        for _ in 0..ticks {
            w.ai_step();
            w.simulate();
            w.encode_and_grid();
            w.fanout(&st);
            w.end_tick();
        }
        w.bal_finish();
        let wall = t0.elapsed().as_secs_f64();
        eprintln!(
            "run {r}: seed {seed} mix {} subs {} {:.1} sim-min in {:.1} s wall = {:.1} sim-min/s",
            cfg.mix.name(),
            cfg.subs,
            cfg.minutes,
            wall,
            cfg.minutes / wall
        );
    }
}

// ---------------------------------------------------------------- tests

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::prog::{GHOST, HUNTER};
    use sonar::tune::tune;
    use super::super::sg::*;
    use crate::net::{ConnShared, Outbox};
    use std::sync::atomic::AtomicBool;
    use std::sync::{Arc, Mutex};

    fn join(w: &mut World, conn: u32, x: f32, y: f32) -> usize {
        let c = Arc::new(ConnShared { out: Mutex::new(Outbox::default()), kill: AtomicBool::new(false) });
        w.add_player(conn, Peer::Tcp(c), &format!("p{conn}"));
        let s = w.conn_slot[&conn];
        w.xs[s] = x;
        w.ys[s] = y;
        s
    }

    fn step(w: &mut World) {
        w.simulate();
        w.encode_and_grid();
        w.end_tick();
        for v in w.views.iter_mut() {
            v.events.clear();
            v.unrel.clear();
        }
    }

    fn set_class(w: &mut World, s: usize, c: u8) {
        w.pg.class[s] = c;
        w.derive(s);
        w.bal_pick(s, 0);
        w.sg.hp16[s] = w.pg.hp_max16[s];
    }

    fn ext(w: &mut World, s: usize, op: u8, p: &[u8]) {
        w.sg.att_n[s] = 0; // the 8/s attempt cap
        w.sg_ext(s, op, p);
    }

    fn lines(w: &World) -> Vec<String> {
        String::from_utf8(w.bal.pend.clone()).unwrap().lines().map(String::from).collect()
    }

    /// AC2: a scripted fight yields the documented counters.
    #[test]
    fn scripted_fight_records_both_lives() {
        let mut w = World::new(7, TerrainMap::open());
        w.lev.enabled = false;
        w.bal = Bal::memory();
        let a = join(&mut w, 1, 1000.0, 1000.0);
        let b = join(&mut w, 2, 1100.0, 1000.0);
        step(&mut w);
        set_class(&mut w, a, HUNTER);
        set_class(&mut w, b, GHOST);
        let bmax = w.pg.hp_max16[b] as u32 / 16;
        step(&mut w);
        let mut fired = 0;
        let mut used_q = false;
        for _ in 0..40 {
            if w.sg.phase[b] == 1 {
                break;
            }
            if !used_q {
                ext(&mut w, a, X_ABILITY, &1u32.to_le_bytes());
                used_q = true;
            }
            let mut p = (fired + 1u32).to_le_bytes().to_vec();
            p.extend_from_slice(&0u16.to_le_bytes()); // +x
            let before = w.sg.stat[ST_FIRES];
            ext(&mut w, a, X_FIRE, &p);
            if w.sg.stat[ST_FIRES] > before {
                fired += 1;
                for _ in 0..25 {
                    step(&mut w);
                    if w.sg.hp16[b] < w.pg.hp_max16[b] || w.sg.phase[b] == 1 {
                        break;
                    }
                }
            } else {
                step(&mut w);
            }
        }
        assert_eq!(w.sg.phase[b], 1, "B was killed");
        w.bal_finish();
        let ls = lines(&w);
        let rec: Vec<&String> = ls.iter().filter(|l| l.contains("\"kind\":\"life\"")).collect();
        assert_eq!(rec.len(), 2, "{ls:?}");
        let death = rec.iter().find(|l| l.contains("\"end\":\"death\"")).unwrap();
        let run_end = rec.iter().find(|l| l.contains("\"end\":\"run_end\"")).unwrap();
        // B: died to a Hunter, took exactly its max HP
        assert!(death.contains("\"cls\":2"), "{death}");
        assert!(death.contains("\"killer_cls\":3"), "{death}");
        assert!(death.contains(&format!("\"dmg_taken\":{bmax}")), "{death}");
        // A: one kill of a Ghost, one Q, every torpedo landed
        assert!(run_end.contains("\"cls\":3"), "{run_end}");
        assert!(run_end.contains("\"kills\":1,\"kills_by_cls\":[0,0,1,0,0]"), "{run_end}");
        assert!(run_end.contains("\"q\":1"), "{run_end}");
        assert!(run_end.contains(&format!("\"fire\":{fired}")), "{run_end}");
        assert!(run_end.contains(&format!("\"hits\":{{\"torpedo\":{fired},")), "{run_end}");
        assert!(run_end.contains(&format!("\"dmg_dealt\":{bmax}")), "{run_end}");
        assert!(run_end.contains("\"xp_kill\":"), "{run_end}");
    }

    #[test]
    fn start_level_12_spawns_with_class_spec_and_points_spent() {
        let mut w = World::new(7, TerrainMap::open());
        w.lev.enabled = false;
        w.bal = Bal::memory();
        w.bal.start_level = 12;
        w.ai.target = 4;
        w.ai.mix = Mix::Even;
        for _ in 0..3 {
            w.ai_step();
            step(&mut w);
        }
        let subs: Vec<usize> = w.ai.subs.iter().map(|s| s.slot).collect();
        assert_eq!(subs.len(), 4);
        let mut seen = std::collections::HashSet::new();
        for &s in &subs {
            assert_eq!(w.pg.level[s], 12);
            assert!(w.pg.class[s] != 0 && w.pg.spec[s] != 0);
            assert_eq!(w.pg.stats[s].iter().map(|&x| x as u32).sum::<u32>(), 6); // levels 2..12, every other one
            assert_eq!((w.pg.stats[s][3], w.pg.stats[s][5]), (0, 0), "no Ping Range or Hearing");
            assert_eq!(w.pg.points[s], 0);
            assert_eq!(w.sg.xp[s], tune().prog_xp[11]);
            let l = w.bal.life[s];
            assert!(l.ai && l.live && l.xp == 0 && l.xp_class == 0 && l.xp_spec == 0);
            assert_eq!((l.class_at, l.spec_at), (l.start, l.start)); // counted from spawn
            seen.insert(w.pg.class[s]);
        }
        assert_eq!(seen.len(), 4, "even mix: a class each");
        // a death resets to the same kit
        let (k, s) = (subs[0], subs[1]);
        let cls = w.pg.class[s];
        w.damage_player(s, u16::MAX, k as u32, 0);
        assert_eq!(w.pg.level[s], 12);
        assert_eq!(w.pg.class[s], cls);
        assert!(w.pg.spec[s] != 0);
        w.bal_finish();
        let ls = lines(&w);
        assert!(ls.iter().any(|l| l.contains("\"end\":\"death\"") && l.contains("\"ai\":true") && l.contains("\"spec\":1") | l.contains("\"spec\":2")));
    }

    #[test]
    fn disabled_recording_writes_nothing() {
        let mut w = World::new(7, TerrainMap::open());
        w.lev.enabled = false;
        let a = join(&mut w, 1, 1000.0, 1000.0);
        step(&mut w);
        w.bal_leave(a);
        w.bal_finish();
        assert!(w.bal.pend.is_empty() && w.bal.life.is_empty());
    }

    #[test]
    fn header_records_ai_mode_and_sharp_is_off_by_default() {
        let mut w = World::new(7, TerrainMap::open());
        assert!(!w.ai.sharp && !super::super::ai_pop::Ai::from_env().sharp);
        w.bal = Bal::memory();
        w.bal.header("tourney", 1, "even", 4, 10, 1, "base");
        w.bal.header("tourney", 1, "even", 4, 10, 1, "sharp");
        let ls = lines(&w);
        assert!(ls[0].contains("\"ai_mode\":\"base\"") && ls[1].contains("\"ai_mode\":\"sharp\""));
    }

    #[test]
    fn sharp_mode_reaches_new_brains_and_is_deterministic() {
        let run = |sharp: bool| {
            let mut w = World::new(9, TerrainMap::open());
            w.lev.enabled = false;
            w.bal = Bal::memory();
            w.ai.target = 8;
            w.ai.mix = Mix::Even;
            w.ai.sharp = sharp;
            w.bal.start_level = 12;
            for _ in 0..600 {
                w.ai_step();
                step(&mut w);
            }
            let all = w.ai.subs.iter().all(|s| s.brain.sharp == sharp) && !w.ai.subs.is_empty();
            (all, w.ai.subs.iter().map(|s| (s.brain.n_fires, s.brain.n_q, s.brain.n_e)).collect::<Vec<_>>())
        };
        let (a, ra) = run(true);
        let (b, rb) = run(true);
        let (c, _) = run(false);
        assert!(a && b && c);
        assert_eq!(ra, rb);
    }

    /// Round 9: a creature surfacing writes one "creature" line with its hits on subs, kills and payout.
    #[test]
    fn creature_stay_is_recorded() {
        let mut w = World::new(3, TerrainMap::open());
        w.bal = Bal::memory();
        w.lev.force_kind = Some(super::super::lev::SERPENT);
        let a = join(&mut w, 1, 100.0, 100.0);
        let b = join(&mut w, 2, 140.0, 100.0);
        for _ in 0..5 {
            step(&mut w);
        }
        assert!(w.lev.alive && w.bal.cr.live);
        let hp = w.lev.hp_max;
        w.damage_player(a, 30 * 16, LEV_KILLER, 4);
        w.damage_player(b, 2000 * 16, LEV_KILLER, 4); // dies: 100 HP counted, not 2000
        let (x, y) = (w.lev.x, w.lev.y);
        while w.lev.alive {
            w.lev_damage(a, x, y, 500 * 16);
        }
        let ls = lines(&w);
        let c = ls.iter().find(|l| l.contains("\"kind\":\"creature\"")).expect("creature line");
        for want in [
            "\"type\":\"Serpent\"".to_string(),
            "\"end\":\"killed\"".to_string(),
            format!("\"hp\":{hp}"),
            format!("\"taken\":{hp}"),
            "\"hunters\":1".to_string(),
            "\"dmg_dealt\":130".to_string(),
            "\"hits\":2".to_string(),
            "\"kills\":1".to_string(),
        ] {
            assert!(c.contains(&want), "{want} missing in {c}");
        }
        assert!(!c.contains("\"xp\":0"), "a kill pays XP: {c}");
        assert!(!w.bal.cr.live);
    }

    #[test]
    fn mixes_parse() {
        assert_eq!(Mix::parse("class=3"), Some(Mix::Class(3)));
        assert_eq!(Mix::parse("class=5"), None);
        assert_eq!(Mix::parse("builds"), Some(Mix::Builds));
        assert_eq!(Mix::parse("x"), None);
    }
}
