//! The Leviathan raid boss (docs/mmo-protocol.md 5.6, docs/requirements/leviathan.md).
//!
//! One creature, so constant cost: it is a plain struct (no per-tick
//! allocation, a fixed 64-entry damage ledger). It reads the noises the game
//! already makes (`lev_noise` at each source), looks for bite targets and view
//! recipients with the same last-tick grid as everything else, and takes bullet
//! damage inside fire.rs's bullet step. A bite goes through the same
//! damage/death pipeline as a bullet, with the Leviathan as the killer.

use super::geom::los;
use super::ping::{ang16, gather, nearest};
use super::sg::*;
use super::*;
use sonar::rng::SplitMix64;
use sonar::tune::tune;

const LEDGER: usize = 64;
/// head-path ring: at least (max segments x spacing) / TRAIL_STEP points
const TRAIL_CAP: usize = 256;
/// the head records a trail point once it has moved this far
const TRAIL_STEP: f32 = 5.0;
const SEGS_MAX: usize = 32;
const WIND: u8 = 1;
/// The creature's player-facing name (kill feed, death recap). "Leviathan" is the family name and is never shown
/// (customer, 2026-12-14).
pub(super) const LEV_NAME: &str = "The Serpent";
/// The creature kinds (sea-monsters): one alive at a time, never the same kind twice in a row.
/// The creature RNG's default seed (tests); `Lev::seed` mixes a run or clock seed into it.
const LEV_SEED: u64 = 0x5EA1_E7A7_4A11_0001;
pub(super) const SERPENT: u8 = 0;
pub(super) const KRAKEN: u8 = 1;
pub(super) const SHARK: u8 = 2;
pub(super) const SWARM: u8 = 3;
const KINDS: u8 = 4;
/// The Swarm: most fish a school can have, most darters out at once, and a darter's phases (0 = in the school).
pub(super) const FISH_MAX: usize = 48;
pub(super) const DART_MAX: usize = 6;
pub(super) const D_TELL: u8 = 1;
pub(super) const D_DART: u8 = 2;
pub(super) const D_BITE: u8 = 3;
pub(super) const D_BACK: u8 = 4;
/// A school fish's slow wobble round its slot: amplitude (units) and period (ticks). The client's `swarmFish` matches.
const FISH_WOB: f32 = 5.0;
const FISH_WOB_TICKS: f32 = 120.0;
const GOLDEN: f32 = 2.399_963_2;

/// A Swarm fish out of the school: which fish, its phase, when the tell ends, where it is and what it aims at, its
/// dart direction and travel, and the sub it went for.
#[derive(Clone, Copy)]
pub(super) struct Darter {
    pub fish: u8,
    pub phase: u8,
    end: u32,
    pub x: f32,
    pub y: f32,
    pub ax: f32,
    pub ay: f32,
    dir: (f32, f32),
    travel: f32,
    target: (u32, u32),
}

/// Swarm schools (playtest 2026-12-15): 0 is the main school (the creature's own path); 1-3 are splinters that broke
/// off after a sub. Each school splits at most `SPLIT_LEVELS` times in all (the main school twice, a half once more).
pub(super) const SCH_MAX: usize = 4;
const SPLIT_LEVELS: u8 = 2;

/// A splinter school: its members (bit per fish, live or dead), centre and heading, the school it left, when it must
/// head home, the sub it chases, whether it is heading home, and how many times this line of schools has split.
#[derive(Clone, Copy)]
pub(super) struct School {
    pub on: bool,
    pub mask: u64,
    pub x: f32,
    pub y: f32,
    pub hdg: f32,
    parent: u8,
    end: u32,
    pub target: (u32, u32),
    pub home: bool,
    pub level: u8,
}
const SCHOOL0: School = School { on: false, mask: 0, x: 0.0, y: 0.0, hdg: 0.0, parent: 0, end: 0, target: (NONE, 0), home: false, level: 0 };

const DARTER0: Darter = Darter { fish: 0, phase: 0, end: 0, x: 0.0, y: 0.0, ax: 0.0, ay: 0.0, dir: (1.0, 0.0), travel: 0.0, target: (NONE, 0) };

/// The kind tail of a LEVIATHAN frame (see `put_kind`).
#[derive(Clone, Copy)]
pub(super) struct KindTail {
    kind: u8,
    n: usize,
    pts: [(f32, f32); 3],
    nfish: u8,
    mask: u64,
    nd: usize,
    ds: [Darter; DART_MAX],
    ns: usize,
    ss: [(u8, u64, f32, f32, u16); SCH_MAX - 1],
}
/// The Kraken's states on the wire (after the Sea Serpent's 0-5): Arm Slam tell and its hit tick, Spin tell and its hit
/// tick, the Grab's reach tell, and holding a sub.
/// The first Kraken state (6 and 7 were the Arm Slam, removed 2026-12-15 at the customer's call; kept unused).
pub(super) const K_FIRST: u8 = 6;
/// The Kraken's head is this body point (3 x 34 = 102 behind the mantle's nose).
const KR_HEAD: usize = 3;
pub(super) const K_SPIN: u8 = 8;
pub(super) const K_SPIN_HIT: u8 = 9;
pub(super) const K_REACH: u8 = 10;
pub(super) const K_HOLD: u8 = 11;
/// 12-15: the Shark (sea-monsters 3): circling its target (the tell), the charge, the bite (thrashing), the skid after
/// a miss. All are >= K_FIRST: attack states, handled per kind.
pub(super) const S_CIRCLE: u8 = 12;
pub(super) const S_CHARGE: u8 = 13;
pub(super) const S_BITE: u8 = 14;
pub(super) const S_SKID: u8 = 15;
/// Kraken Jet Lunge (playtest 2026-12-15): the squeeze facing its sub, then the jet.
pub(super) const K_JET_TELL: u8 = 16;
pub(super) const K_JET: u8 = 17;
/// a holding tentacle's hit radius
const TENTACLE_R: f32 = 14.0;
/// subs shoved by a Spin at once

/// A kind's player-facing name.
/// The next creature: uniformly one of the `kinds - 1` kinds other than `last` (`r` in 0..kinds-1), so the same kind
/// never surfaces twice in a row; with two kinds they alternate.
pub(super) fn next_kind(last: u8, r: u32, kinds: u8) -> u8 {
    (last + 1 + r as u8) % kinds
}

pub(super) fn lev_name(kind: u8) -> &'static str {
    match kind {
        KRAKEN => "The Kraken",
        SHARK => "The Megalodon",
        SWARM => "The Swarm",
        _ => LEV_NAME,
    }
}
/// A Lunge tell starts only with the target within this angle of its heading (it turns to face it first).
const LUNGE_FACE: f32 = 0.25;
/// sea-monsters step 2, the Sea Serpent's Lunge: the tell (coil), the dash, winded after
pub(super) const COIL: u8 = 3;
pub(super) const DASH: u8 = 4;
pub(super) const WINDED: u8 = 5;

/// capacity of the damage-rate ring (`lev_hp_window` may be at most this)
const RATE_RING: usize = 16;

pub struct Lev {
    /// off in unit tests that don't want it
    pub enabled: bool,
    /// hotspot period it is surfaced for (u64::MAX = never yet)
    pub period: u64,
    pub alive: bool,
    pub x: f32,
    pub y: f32,
    pub heading: u16,
    /// the heading in radians (what steering turns); `heading` is its wire form
    pub hdg: f32,
    /// the noise it is committed to: position and the tick it may be replaced
    cn: (f32, f32, u32),
    pub hp: u32,
    /// this spawn's maximum (the floor `lev_hp`, scaled up by recent damage rates; <= 65535)
    pub hp_max: u32,
    /// the spawn in progress: surfaced at `since`, ended (killed or dived) at `ended`, damage taken
    pub since: u32,
    pub ended: u32,
    pub taken: u32,
    pub spawned: bool,
    /// damage per tick of the last `lev_hp_window` spawns (ring)
    rates: [f32; RATE_RING],
    nrates: usize,
    rhead: usize,
    /// 0 prowl, 1 windup
    pub state: u8,
    pub windup_end: u32,
    pub(super) bite_ready: u32,
    /// the Lunge: earliest next start, the tick the current phase ends, the aim (unit), dash travel, subs hit
    pub(super) lunge_ready: u32,
    /// Lunges left this surfacing.
    pub(super) lunge_left: u32,
    lunge_end: u32,
    pub(super) lunge_dir: (f32, f32),
    pub(super) lunge_travel: f32,
    lunge_hit: [u32; 8],
    nlunge_hit: usize,
    target: (u32, u32), // slot, id
    orbit: f32,
    next_call: u32,
    /// pursuit lock: hold the pursued player (`pt`, or the lock point if none) until this tick
    pub pursue_until: u32,
    pub pt: (u32, u32),
    /// the loudest recent noise: weight, position, tick
    pub hear: (u8, f32, f32, u32),
    /// damage this life: (slot, id, damage)
    ledger: [(u32, u32, u32); LEDGER],
    pub(super) nledger: usize,
    /// per ledger entry: recent damage (decays over `lev_grudge_ticks`) and the tick it was last topped up
    grudge: [f32; LEDGER],
    grudge_t: [u32; LEDGER],
    /// departure: how many ticks early the whirlpool sequence started (it reached the eye ahead of schedule)
    dep_shift: u32,
    /// ticks in a row it barely moved, and an escape bearing held until a tick (rocks)
    stuck: u32,
    at_goal: bool,
    /// which way it is going round an obstacle (+1 / -1), held until the direct way is clear (0)
    avoid_side: f32,
    escape: (u32, f32),
    last_hit: (u32, u32),
    /// deterministic call-interval generator
    rng: SplitMix64,
    /// the lock-on: a noise source it hunts (position), and when it may roar next
    pub locked: bool,
    pub lock: (f32, f32),
    roar_ready: u32,
    /// head path ring buffer (newest at thead - 1) and the body circles
    /// derived from it each tick: centres and radii, head first
    tx: [f32; TRAIL_CAP],
    ty: [f32; TRAIL_CAP],
    thead: usize,
    tcount: usize,
    /// this tick's bite victims, so a victim who just phased out still gets the lunge frame
    bitten: [u32; 8],
    nbitten: usize,
    /// whirlpool: 0 none, 1 leaving, 2 arriving; the eye; how far the head is through / out; 0..255 open
    pub wh_mode: u8,
    /// tests: skip the whirlpool arrival (the creature is simply there)
    pub skip_whirl: bool,
    pub eye: (f32, f32),
    pub reach: f32,
    wh_open: u8,
    /// turn rate (radians a tick), eased toward the wanted turn (sea-monsters AC6)
    av: f32,
    /// the dive: started, unit direction, speed, head distance to the eye at the start, head travel since
    pub(super) dive_on: bool,
    pub dive_dir: (f32, f32),
    dive_v: f32,
    pub dive_d0: f32,
    pub dive_travel: f32,
    /// the emerge: ticks since the jump, and the tick it was fully out (0 = not yet)
    em_t: u32,
    em_full: u32,
    pub nseg: usize,
    pub sx: [f32; SEGS_MAX],
    pub sy: [f32; SEGS_MAX],
    pub sr: [f32; SEGS_MAX],
    /// this surfacing's kind, the one before, and a fixed kind (tests, `SONAR_CREATURE`)
    pub kind: u8,
    last_kind: u8,
    pub force_kind: Option<u8>,
    /// this spawn's HP multiplier (its kind's) and the HP before it (the damage-rate scaling's own number)
    hp_mult: f32,
    hp_base: u32,
    /// Kraken: the attack's points (slam line ends, the reach end, the held sub), when the tell ends, cooldowns
    pub(super) k_pts: [(f32, f32); 3],
    pub(super) k_n: usize,
    k_end: u32,
    pub(super) k_spin_due: u32,
    k_spin_ready: u32,
    pub(super) k_grab_ready: u32,
    /// Kraken: no Jet Lunge before this tick; the jet's length
    pub(super) k_jet_ready: u32,
    pub(super) k_jet_len: f32,
    /// the sub that has stayed close (slot, id, ticks), the latched sub, when the latch ends, tentacle damage
    dwell: (u32, u32, u32),
    pub(super) hold: (u32, u32),
    hold_end: u32,
    pub(super) grab_taken: u32,
    /// Shark: next circle no sooner than; circling direction (+1 / -1); the ring's start radius; when the circle
    /// started and how long it lasts; when the bite or skid ends
    pub(super) s_ready: u32,
    s_sign: f32,
    s_r0: f32,
    s_t0: u32,
    pub(super) s_len: u32,
    s_end: u32,
    /// Swarm: live fish (bit per fish), fish out darting, where each fish is and how far along the school it sits,
    /// the darters, the earliest next darter, and the tick the school was placed at (its wobble clock)
    pub fish_alive: u64,
    pub(super) dart_mask: u64,
    pub fx: [f32; FISH_MAX],
    pub fy: [f32; FISH_MAX],
    fa: [f32; FISH_MAX],
    pub(super) darts: [Darter; DART_MAX],
    d_next: u32,
    pub(super) now: u32,
    /// Swarm schools (index 0 holds only the main school's split level) and the earliest next split
    pub(super) sch: [School; SCH_MAX],
    pub(super) split_next: u32,
}

impl Lev {
    /// The spawn that just ended goes into the rate ring (damage taken per
    /// tick present). A spawn that never surfaced, or was present for no
    /// time, is skipped.
    fn record_spawn(&mut self) {
        if !self.spawned {
            return;
        }
        let present = self.ended.saturating_sub(self.since);
        if present == 0 {
            return;
        }
        self.rates[self.rhead] = self.taken as f32 / self.hp_mult.max(0.01) / present as f32;
        self.rhead = (self.rhead + 1) % RATE_RING;
        self.nrates = (self.nrates + 1).min(RATE_RING);
    }

    /// Next spawn's maximum HP: the floor, or the average damage rate over the
    /// last `lev_hp_window` spawns times the full stay (x `lev_hp_target`).
    fn next_max(&self) -> u32 {
        let t = tune();
        let n = self.nrates.min(t.lev_hp_window.clamp(1, RATE_RING));
        if n == 0 {
            return t.lev_hp;
        }
        let mut sum = 0.0;
        for k in 0..n {
            sum += self.rates[(self.rhead + RATE_RING - 1 - k) % RATE_RING];
        }
        let want = sum / n as f32 * core().hotspot.every_ticks as f32 * t.lev_hp_target;
        // growth is capped per spawn; falls are not
        let want = want.min(self.hp_base.max(t.lev_hp) as f32 * t.lev_hp_step);
        (want.min(65535.0) as u32).max(t.lev_hp).min(65535)
    }


    /// The creature RNG (kind order, Lunge count, emerge heading) from `seed`.
    pub fn seed(&mut self, seed: u64) {
        self.rng = SplitMix64(LEV_SEED ^ seed.wrapping_mul(0x9E37_79B9_7F4A_7C15));
    }

    pub fn new() -> Self {
        Lev {
            enabled: true,
            period: u64::MAX,
            alive: false,
            x: 0.0,
            y: 0.0,
            heading: 0,
            hdg: 0.0,
            cn: (0.0, 0.0, 0),
            hp: 0,
            hp_max: 0,
            since: 0,
            ended: 0,
            taken: 0,
            spawned: false,
            rates: [0.0; RATE_RING],
            nrates: 0,
            rhead: 0,
            state: 0,
            windup_end: 0,
            bite_ready: 0,
            lunge_ready: 0,
            lunge_left: 0,
            lunge_end: 0,
            lunge_dir: (1.0, 0.0),
            lunge_travel: 0.0,
            lunge_hit: [0; 8],
            nlunge_hit: 0,
            target: (NONE, 0),
            orbit: 0.0,
            next_call: 0,
            pursue_until: 0,
            pt: (NONE, 0),
            hear: (0, 0.0, 0.0, 0),
            ledger: [(0, 0, 0); LEDGER],
            nledger: 0,
            grudge: [0.0; LEDGER],
            grudge_t: [0; LEDGER],
            dep_shift: 0,
            stuck: 0,
            at_goal: false,
            avoid_side: 0.0,
            escape: (0, 0.0),
            last_hit: (NONE, 0),
            rng: SplitMix64(LEV_SEED),
            locked: false,
            lock: (0.0, 0.0),
            roar_ready: 0,
            tx: [0.0; TRAIL_CAP],
            ty: [0.0; TRAIL_CAP],
            thead: 0,
            tcount: 0,
            bitten: [0; 8],
            nbitten: 0,
            wh_mode: 0,
            skip_whirl: false,
            eye: (0.0, 0.0),
            reach: 0.0,
            wh_open: 0,
            av: 0.0,
            dive_on: false,
            dive_dir: (1.0, 0.0),
            dive_v: 0.0,
            dive_d0: 0.0,
            dive_travel: 0.0,
            em_t: 0,
            em_full: 0,
            nseg: 1,
            sx: [0.0; SEGS_MAX],
            sy: [0.0; SEGS_MAX],
            sr: [0.0; SEGS_MAX],
            kind: SERPENT,
            last_kind: KRAKEN,
            force_kind: match std::env::var("SONAR_CREATURE").as_deref() {
                Ok("serpent") => Some(SERPENT),
                Ok("kraken") => Some(KRAKEN),
                Ok("shark") => Some(SHARK),
                Ok("swarm") => Some(SWARM),
                _ => None,
            },
            hp_mult: 1.0,
            hp_base: 0,
            k_pts: [(0.0, 0.0); 3],
            k_n: 0,
            k_end: 0,
            k_spin_due: 0,
            k_spin_ready: 0,
            k_grab_ready: 0,
            k_jet_ready: 0,
            k_jet_len: 0.0,
            dwell: (NONE, 0, 0),
            hold: (NONE, 0),
            hold_end: 0,
            grab_taken: 0,
            s_ready: 0,
            s_sign: 1.0,
            s_r0: 0.0,
            s_t0: 0,
            s_len: 0,
            s_end: 0,
            fish_alive: 0,
            dart_mask: 0,
            fx: [0.0; FISH_MAX],
            fy: [0.0; FISH_MAX],
            fa: [0.0; FISH_MAX],
            darts: [DARTER0; DART_MAX],
            d_next: 0,
            now: 0,
            sch: [SCHOOL0; SCH_MAX],
            split_next: 0,
        }
    }

    /// Fish in a full school of this kind (0 for the others).
    pub fn fish_n(&self) -> usize {
        if self.kind == SWARM { tune().swarm_fish.clamp(1, FISH_MAX) } else { 0 }
    }

    /// Which school fish `i` swims in: 0 the main school, 1-3 a splinter.
    pub(super) fn fish_school(&self, i: usize) -> usize {
        let b = 1u64 << i;
        (1..SCH_MAX).find(|&k| self.sch[k].on && self.sch[k].mask & b != 0).unwrap_or(0)
    }

    /// School `k`'s members, live or dead; the main school's are every fish no splinter holds.
    pub(super) fn school_mask(&self, k: usize) -> u64 {
        if k > 0 {
            return self.sch[k].mask;
        }
        let n = self.fish_n();
        let all = if n >= 64 { u64::MAX } else { (1u64 << n) - 1 };
        (1..SCH_MAX).filter(|&k| self.sch[k].on).fold(all, |m, k| m & !self.sch[k].mask)
    }

    /// The main school's middle: the body point at the oval's centre.
    pub(super) fn school_centre(&self) -> (f32, f32) {
        let t = tune();
        let k = ((1.35 * t.swarm_school_r / t.lev_seg_spacing).round() as usize).min(self.nseg.max(1) - 1);
        (self.sx[k], self.sy[k])
    }

    /// Where fish `i` sits at `tick`, and how far back along the main school's path it is (0 in a splinter). Each
    /// school is a sunflower-spiral oval 1.35 times as long as wide, its radius `swarm_school_r` scaled by the square
    /// root of its share of the fish, a fish's place its rank among the school's members; plus a slow wobble. The
    /// main school lies along the spine behind the head; a splinter is centred on its point, along its heading.
    /// Matches the client's `swarmFish`.
    pub(super) fn fish_slot(&self, i: usize, tick: u32) -> (f32, f32, f32) {
        let t = tune();
        let k = self.fish_school(i);
        let m = self.school_mask(k);
        let rank = (m & ((1u64 << i) - 1)).count_ones() as f32;
        let n = m.count_ones().max(1) as f32;
        let rr = t.swarm_school_r * (n / self.fish_n().max(1) as f32).sqrt();
        let r = rr * ((rank + 0.5) / n).sqrt();
        let (sn, cs) = (rank * GOLDEN).sin_cos();
        let tt = (tick as f32 % FISH_WOB_TICKS) * std::f32::consts::TAU / FISH_WOB_TICKS;
        let frac = |v: f32| v - v.floor();
        let m1 = 1.0 + ((i * 7) % 3) as f32;
        let m2 = 1.0 + ((i * 11) % 3) as f32;
        let p1 = frac(i as f32 * 0.618_034) * std::f32::consts::TAU;
        let p2 = frac(i as f32 * 0.381_966) * std::f32::consts::TAU;
        let w1 = FISH_WOB * (m1 * tt + p1).sin();
        let lat = r * sn + FISH_WOB * (m2 * tt + p2).sin();
        if k > 0 {
            let s = &self.sch[k];
            let a = 1.35 * r * cs + w1;
            let (hs, hc) = s.hdg.sin_cos();
            return (s.x + hc * a - hs * lat, s.y + hs * a + hc * lat, 0.0);
        }
        let sp = t.lev_seg_spacing;
        let len = (self.nseg.max(2) - 1) as f32 * sp;
        let along = (1.35 * (rr + r * cs) + w1).clamp(0.0, len);
        let k = ((along / sp) as usize).min(self.nseg.max(2) - 2);
        let g = along / sp - k as f32;
        let (ax, ay) = (self.sx[k], self.sy[k]);
        let (bx, by) = (self.sx[k + 1], self.sy[k + 1]);
        let (mut dx, mut dy) = (bx - ax, by - ay);
        let d = (dx * dx + dy * dy).sqrt();
        if d > 1e-4 {
            (dx, dy) = (dx / d, dy / d);
        } else {
            let (sn, cs) = self.hdg.sin_cos();
            (dx, dy) = (-cs, -sn);
        }
        (ax + (bx - ax) * g - dy * lat, ay + (by - ay) * g + dx * lat, along)
    }

    /// Put every live school fish (not out darting) in its slot.
    pub(super) fn place_fish(&mut self) {
        for i in 0..self.fish_n() {
            let b = 1u64 << i;
            if self.fish_alive & b == 0 {
                continue;
            }
            let (x, y, a) = self.fish_slot(i, self.now);
            self.fa[i] = a;
            if self.dart_mask & b == 0 {
                self.fx[i] = x;
                self.fy[i] = y;
            }
        }
    }

    /// Is fish `i` still inside the whirlpool (not out yet, or gone)? Darters are always out.
    pub(super) fn fish_hidden(&self, i: usize) -> bool {
        if self.dart_mask & (1u64 << i) != 0 {
            return false;
        }
        match self.wh_mode {
            1 => self.dive_on && self.reach > 0.0 && self.reach >= self.fa[i],
            2 => self.fa[i] > self.reach,
            _ => false,
        }
    }

    /// Length of the body, head centre to tail centre.
    pub fn body_len(&self) -> f32 {
        (self.segs() - 1) as f32 * tune().lev_seg_spacing
    }

    /// The Kraken swims mantle first: its head (beak, arm roots) is body point `KR_HEAD`, behind the mantle. Its
    /// Spin, Grab and reel-in centre there.
    pub(super) fn k_head(&self) -> (f32, f32) {
        if self.nseg > KR_HEAD { (self.sx[KR_HEAD], self.sy[KR_HEAD]) } else { (self.x, self.y) }
    }

    /// Body parts of this kind (head first).
    pub fn segs(&self) -> usize {
        let t = tune();
        (match self.kind {
            KRAKEN => t.kraken_segs,
            SHARK => t.shark_segs,
            SWARM => t.swarm_segs,
            _ => t.lev_segs,
        })
        .clamp(1, SEGS_MAX)
    }

    /// Cruise speed and turn rate of this kind.
    pub fn speed(&self) -> f32 {
        match self.kind {
            KRAKEN => tune().kraken_speed,
            SHARK => tune().shark_speed,
            SWARM => tune().swarm_speed,
            _ => tune().lev_speed,
        }
    }

    /// Swim speed this tick: the Kraken's Jet Pulse surges on each squeeze and glides down (the client draws the
    /// squeeze on the same beat: pulse phase = tick % kraken_pulse_ticks); others swim steadily.
    pub fn speed_at(&self, tick: u32) -> f32 {
        if self.kind != KRAKEN {
            return self.speed();
        }
        let t = tune();
        let p = (tick % t.kraken_pulse_ticks.max(1)) as f32 / t.kraken_pulse_ticks.max(1) as f32;
        let f = if p < 0.25 { (p / 0.25 * std::f32::consts::FRAC_PI_2).sin() } else { ((1.0 - p) / 0.75).powi(2) };
        t.kraken_speed_lo + (t.kraken_speed_hi - t.kraken_speed_lo) * f
    }

    pub fn turn(&self) -> f32 {
        match self.kind {
            KRAKEN => tune().kraken_turn,
            SHARK => tune().shark_turn,
            SWARM => tune().swarm_turn,
            _ => tune().lev_turn,
        }
    }

    /// Is body part `i` inside the whirlpool (gone, or not out yet)?
    /// Tests: the last steer had its goal within a step (it may sit still on purpose).
    pub fn at_goal(&self) -> bool {
        self.at_goal
    }

    pub fn part_hidden(&self, i: usize) -> bool {
        let at = i as f32 * tune().lev_seg_spacing;
        match self.wh_mode {
            1 => self.dive_on && self.reach > 0.0 && self.reach >= at,
            2 => at > self.reach,
            _ => false,
        }
    }

    /// Next call tick after `now`: a random interval in [min, max].
    fn next_call_after(&mut self, now: u32) -> u32 {
        let t = tune();
        let (lo, hi) = (t.lev_call_min_ticks, t.lev_call_max_ticks.max(t.lev_call_min_ticks));
        now + lo + self.rng.below(hi - lo + 1)
    }

    pub(super) fn trail_reset(&mut self) {
        self.thead = 0;
        self.tcount = 0;
        self.trail_push(self.x, self.y);
        self.body();
    }

    fn trail_push(&mut self, x: f32, y: f32) {
        self.tx[self.thead] = x;
        self.ty[self.thead] = y;
        self.thead = (self.thead + 1) % TRAIL_CAP;
        self.tcount = (self.tcount + 1).min(TRAIL_CAP);
    }

    /// i = 0 is the newest recorded point.
    #[inline]
    fn trail_at(&self, i: usize) -> usize {
        (self.thead + TRAIL_CAP * 2 - 1 - i) % TRAIL_CAP
    }

    /// Record the head if it moved, then rebuild the body circles: segment
    /// centres at `lev_seg_spacing` arc length apart along the head path
    /// (the client's `bodyPoints`), straight behind the heading once past the
    /// oldest recorded point. No allocation.
    pub(super) fn body(&mut self) {
        let t = tune();
        let n = self.segs();
        if self.tcount > 0 {
            let k = self.trail_at(0);
            let (dx, dy) = (self.x - self.tx[k], self.y - self.ty[k]);
            if dx * dx + dy * dy >= TRAIL_STEP * TRAIL_STEP {
                self.trail_push(self.x, self.y);
            }
        } else {
            self.trail_push(self.x, self.y);
        }
        let (mut px, mut py) = (self.x, self.y);
        self.nseg = n;
        self.sx[0] = px;
        self.sy[0] = py;
        self.sr[0] = t.lev_radius;
        let a = self.heading as f32 * (std::f32::consts::TAU / 65536.0);
        let (mut by, mut bx) = a.sin_cos();
        (bx, by) = (-bx, -by);
        if self.tcount >= 2 {
            let (k1, k2) = (self.trail_at(self.tcount - 1), self.trail_at(self.tcount - 2));
            let (dx, dy) = (self.tx[k1] - self.tx[k2], self.ty[k1] - self.ty[k2]);
            let dl = (dx * dx + dy * dy).sqrt();
            if dl > 1e-4 {
                (bx, by) = (dx / dl, dy / dl);
            }
        }
        let mut ti = 0;
        for s in 1..n {
            let mut carry = t.lev_seg_spacing;
            while carry > 0.0 {
                if ti >= self.tcount {
                    px += bx * carry;
                    py += by * carry;
                    break;
                }
                let k = self.trail_at(ti);
                let (dx, dy) = (self.tx[k] - px, self.ty[k] - py);
                let d = (dx * dx + dy * dy).sqrt();
                if d < 1e-4 {
                    ti += 1;
                } else if d >= carry {
                    px += dx / d * carry;
                    py += dy / d * carry;
                    break;
                } else {
                    px = self.tx[k];
                    py = self.ty[k];
                    carry -= d;
                    ti += 1;
                }
            }
            let u = s as f32 / (n - 1) as f32;
            self.sx[s] = px;
            self.sy[s] = py;
            self.sr[s] = if self.kind == KRAKEN {
                // the mantle: nearly the head's width, narrowing to the fins
                t.lev_radius * (0.95 - 0.55 * u * u)
            } else if self.kind == SHARK {
                // a torpedo: widest a third back, narrow snout and tail (never under a quarter radius, for hits)
                let w = (std::f32::consts::PI * (1.0 - u).powf(1.25).min(1.0)).sin().max(0.0).powf(0.9);
                t.lev_radius * (0.47 * w).max(0.25)
            } else if self.kind == SWARM {
                // the school's spine: wide enough that the whole oval is "near" for who sees it (hits are per fish)
                t.swarm_school_r
            } else {
                t.lev_radius * (t.lev_body_r0 - t.lev_body_taper * u.powf(1.3)).max(t.lev_body_min)
            };
        }
    }
}

/// The whirlpool tail of a LEVIATHAN frame: mode, and when set reach, openness and the eye.
fn put_whirl(b: &mut Vec<u8>, wh: (u8, u16, u8, (f32, f32))) {
    b.u8(wh.0);
    if wh.0 != 0 {
        b.u16(wh.1).u8(wh.2).f32(wh.3 .0).f32(wh.3 .1);
    }
}

/// The kind tail of a LEVIATHAN frame: the kind; for the Kraken and the Shark its attack's points; for the Swarm the
/// fish count, which are alive (40 bits), and the darters out.
fn put_kind(b: &mut Vec<u8>, kt: &KindTail) {
    b.u8(kt.kind);
    if kt.kind == KRAKEN || kt.kind == SHARK {
        b.u8(kt.n as u8);
        for p in &kt.pts[..kt.n] {
            b.f32(p.0).f32(p.1);
        }
    } else if kt.kind == SWARM {
        b.u8(kt.nfish).u32(kt.mask as u32).u16((kt.mask >> 32) as u16).u8(kt.nd as u8);
        for d in &kt.ds[..kt.nd] {
            b.u8(d.fish).u8(d.phase).f32(d.x).f32(d.y).f32(d.ax).f32(d.ay);
        }
        b.u8(kt.ns as u8);
        for &(k, m, x, y, h) in &kt.ss[..kt.ns] {
            b.u8(k).u32(m as u32).u16((m >> 32) as u16).f32(x).f32(y).u16(h);
        }
    }
}

#[cfg(test)]
pub(super) fn put_kind_for_test(b: &mut Vec<u8>, kt: &KindTail) {
    put_kind(b, kt);
}

/// Squared distance from (px, py) to the segment (ax, ay)-(bx, by).
fn seg_d2(px: f32, py: f32, ax: f32, ay: f32, bx: f32, by: f32) -> f32 {
    let (sx, sy) = (bx - ax, by - ay);
    let l2 = sx * sx + sy * sy;
    let f = if l2 > 0.0 { (((px - ax) * sx + (py - ay) * sy) / l2).clamp(0.0, 1.0) } else { 0.0 };
    dist2(px, py, ax + sx * f, ay + sy * f)
}

fn dist2(ax: f32, ay: f32, bx: f32, by: f32) -> f32 {
    (ax - bx) * (ax - bx) + (ay - by) * (ay - by)
}

impl World {
    /// A noise of `weight` (ping 4, shot 3, hit/kill 3, salvage 1) at (x, y):
    /// remembered if the Leviathan can hear it and it is the loudest lately.
    #[inline]
    pub(super) fn lev_noise(&mut self, x: f32, y: f32, weight: u8) {
        let l = &mut self.lev;
        if !l.alive {
            return;
        }
        let t = tune();
        if dist2(x, y, l.x, l.y) > t.lev_hear * t.lev_hear {
            return;
        }
        if self.tick.wrapping_sub(l.hear.3) > t.lev_noise_ticks || weight >= l.hear.0 {
            l.hear = (weight, x, y, self.tick);
        }
    }

    /// Path length for a ping from (px, py) to reach the Leviathan, if it does
    /// (same line-of-sight / one-bounce rule as players, its centre as target).
    pub(super) fn lev_reveal(&self, px: f32, py: f32, range: f32) -> Option<f32> {
        if !self.lev.alive {
            return None;
        }
        let (x, y) = (self.lev.x, self.lev.y);
        let d2 = dist2(px, py, x, y);
        if d2 > range * range {
            return None;
        }
        let p = if los(&self.map, px, py, x, y) { Some(d2.sqrt()) } else { super::geom::bounce_len(&self.map, px, py, x, y, range) };
        p.filter(|&p| p <= range)
    }

    /// Where along the bullet's segment (0..1) it first touches the creature's
    /// circle, if it does. Bullets of a phantom or gone shooter pass through.
    pub(super) fn lev_bullet_hit(&self, ox: f32, oy: f32, ex: f32, ey: f32, owner: u32, owner_id: u32) -> Option<f32> {
        if !self.lev.alive {
            return None;
        }
        let o = owner as usize;
        if !(self.alive[o] && self.ids[o] == owner_id && self.sg.phase[o] != 1) {
            return None;
        }
        let t = tune();
        let l = &self.lev;
        let (sx, sy) = (ex - ox, ey - oy);
        let len2 = sx * sx + sy * sy;
        if l.kind == SWARM {
            // one circle per live fish (a darter too, wherever it is)
            let r = t.swarm_fish_r + t.bullet_radius;
            let mut best: Option<f32> = None;
            for i in 0..l.fish_n() {
                if l.fish_alive & (1u64 << i) == 0 || l.fish_hidden(i) {
                    continue;
                }
                let (px, py) = (l.fx[i] - ox, l.fy[i] - oy);
                let f = if len2 > 0.0 { ((px * sx + py * sy) / len2).clamp(0.0, 1.0) } else { 0.0 };
                let (dx, dy) = (px - sx * f, py - sy * f);
                if dx * dx + dy * dy <= r * r && best.is_none_or(|b| f < b) {
                    best = Some(f);
                }
            }
            return best;
        }
        // closest point of the bullet's segment to a circle centre, as 0..1 along it
        let near = |cx: f32, cy: f32| {
            let (px, py) = (cx - ox, cy - oy);
            let f = if len2 > 0.0 { ((px * sx + py * sy) / len2).clamp(0.0, 1.0) } else { 0.0 };
            let (dx, dy) = (px - sx * f, py - sy * f);
            (f, dx * dx + dy * dy)
        };
        // broad phase: the whole body fits in one circle around the head
        let all = ((l.nseg - 1) as f32 * t.lev_seg_spacing + t.lev_radius).max(if l.state == K_HOLD { t.kraken_grab_r + 150.0 } else { 0.0 }) + t.bullet_radius;
        if near(l.x, l.y).1 > all * all {
            return None;
        }
        let mut best: Option<f32> = None;
        // a held sub's tentacle can be shot (breaking the hold)
        if l.state == K_HOLD && l.k_n > 0 {
            let (vx, vy) = l.k_pts[0];
            let (hx, hy) = l.k_head();
            let r = TENTACLE_R + t.bullet_radius;
            // where the bullet's path comes nearest the tentacle: sample the tentacle (short, once a tick)
            for k in 0..=8 {
                let g = k as f32 / 8.0;
                let (f, d2) = near(hx + (vx - hx) * g, hy + (vy - hy) * g);
                if d2 <= r * r && best.is_none_or(|b| f < b) {
                    best = Some(f);
                }
            }
        }
        for i in 0..l.nseg {
            if l.part_hidden(i) {
                continue;
            }
            let reach = l.sr[i] + t.bullet_radius;
            let (f, d2) = near(l.sx[i], l.sy[i]);
            if d2 <= reach * reach && best.is_none_or(|b| f < b) {
                best = Some(f);
            }
        }
        best
    }

    /// A bullet from `owner` hits the creature at (x, y).
    /// LEV_HIT tells the shooter the HP and their potential XP on a kill (playtest-round-11).
    pub(super) fn lev_damage(&mut self, owner: usize, x: f32, y: f32, dmg16: u16) {
        let dmg = (dmg16 / 16) as u32;
        self.lev_noise(x, y, 3);
        // the Swarm: a hit kills the fish it struck, whatever the damage, and takes that fish's share of the HP
        let dmg = if self.lev.kind == SWARM {
            match self.swarm_kill(x, y) {
                Some(d) => d,
                None => return,
            }
        } else {
            dmg
        };
        // a hit on a holding tentacle (away from the body) counts toward breaking the hold
        if self.lev.state == K_HOLD && self.lev.k_n > 0 {
            let l = &self.lev;
            let (vx, vy) = l.k_pts[0];
            let r = TENTACLE_R + tune().bullet_radius + 2.0;
            let on_body = (0..l.nseg).any(|i| dist2(x, y, l.sx[i], l.sy[i]) <= (l.sr[i] + tune().bullet_radius + 2.0).powi(2));
            let (hx, hy) = l.k_head();
            if !on_body && seg_d2(x, y, hx, hy, vx, vy) <= r * r {
                self.lev.grab_taken += dmg;
            }
        }
        let id = self.ids[owner];
        let l = &mut self.lev;
        let dealt = dmg.min(l.hp);
        l.hp -= dealt;
        l.taken += dealt;
        l.last_hit = (owner as u32, id);
        // per-player ledger, bounded: when full, the smallest entry is replaced
        // by a bigger newcomer
        let n = l.nledger;
        let tick = self.tick;
        let gt = tune().lev_grudge_ticks.max(1.0);
        let at = if let Some(i) = l.ledger[..n].iter().position(|e| e.0 == owner as u32 && e.1 == id) {
            l.ledger[i].2 += dealt;
            Some(i)
        } else if n < LEDGER {
            l.ledger[n] = (owner as u32, id, dealt);
            l.grudge[n] = 0.0;
            l.nledger += 1;
            Some(n)
        } else if let Some(i) = (0..LEDGER).filter(|&i| l.ledger[i].2 < dealt).min_by_key(|&i| l.ledger[i].2) {
            l.ledger[i] = (owner as u32, id, dealt);
            l.grudge[i] = 0.0;
            Some(i)
        } else {
            None
        };
        if let Some(i) = at {
            // the grudge: recent damage, fading with a `lev_grudge_ticks` time constant
            l.grudge[i] = l.grudge[i] * (-(tick.wrapping_sub(l.grudge_t[i]) as f32) / gt).exp() + dealt as f32;
            l.grudge_t[i] = tick;
        }
        let (hp, max) = (l.hp as u16, l.hp_max.min(65535) as u16);
        // this shooter's damage so far this spawn (one pushed out of a full ledger counts this hit only)
        let mine = l.ledger[..l.nledger].iter().find(|e| e.0 == owner as u32 && e.1 == id).map_or(dealt, |e| e.2);
        let potential = lev_potential(tune(), self.pg.level[owner], l.hp_max, mine);
        self.bal_lev(owner, dealt);
        frame(&mut self.views[owner].unrel, X_LEV_HIT, |b| {
            b.u16(hp).u16(max).u16(potential);
        });
        if self.lev.hp == 0 {
            self.lev_die();
        }
    }

    /// Killed: each hunter gets their damage share of `lev_xp_steps` level steps at their own level, the last hitter
    /// a bonus out of the same amount, so a solo kill pays exactly the steps (playtest-round-13).
    fn lev_die(&mut self) {
        let t = tune();
        self.kraken_release();
        self.lev.alive = false;
        self.lev.ended = self.tick;
        self.lev.wh_mode = 0;
        self.lev.state = 0;
        let (x, y) = (self.lev.x, self.lev.y);
        let (ls, lid) = self.lev.last_hit;
        let last_ok = ls != NONE && self.alive[ls as usize] && self.ids[ls as usize] == lid;
        let killer = if last_ok { self.names[ls as usize].clone() } else { String::new() };
        let ledger = self.lev.ledger;
        let n = self.lev.nledger;
        let total: u32 = ledger[..n].iter().map(|e| e.2).sum::<u32>().max(1);
        for &(s, id, dmg) in &ledger[..n] {
            let si = s as usize;
            if !(self.alive[si] && self.ids[si] == id) || self.sg.phase[si] == 1 {
                continue;
            }
            let mut gain = (lev_pool(t, self.pg.level[si]) * dmg as f32 / total as f32) as u32;
            if last_ok && s == ls {
                gain += (lev_pool(t, self.pg.level[si]) * t.lev_last_hit_bonus) as u32;
            }
            self.bal_cr_xp(gain);
            self.give_xp(si, gain, 2, 0, Some(OTHER_LEV));
        }
        // a last hitter who dealt damage is in the ledger; one pushed out of a
        // full ledger still gets the bonus
        if last_ok && !ledger[..n].iter().any(|e| e.0 == ls && e.1 == lid) && self.sg.phase[ls as usize] != 1 {
            let bonus = (lev_pool(t, self.pg.level[ls as usize]) * t.lev_last_hit_bonus) as u32;
            self.bal_cr_xp(bonus);
            self.give_xp(ls as usize, bonus, 2, 0, Some(OTHER_LEV));
        }
        self.bal_cr_end("killed");
        if last_ok {
            let cls = self.pg.class[ls as usize];
            self.feed_push(&killer, lev_name(self.lev.kind), cls << 4, self.ids[ls as usize], LEV_ID);
        }
        let b = &mut self.bcast;
        frame(b, X_LEV_EVENT, |b| {
            b.u8(1).f32(x).f32(y).str(&killer);
        });
    }

    /// One tick: dive and resurface on a hotspot jump, call, move, wind up,
    /// bite, and tell the players who can see it.
    pub(super) fn lev_step(&mut self) {
        if !self.lev.enabled {
            return;
        }
        let t = tune();
        let tick = self.tick;
        if self.lev.period != self.hotspot_k {
            // a creature still up when the period turns departed (its ledger and damage are still in place)
            self.bal_cr_end("depart");
            let l = &mut self.lev;
            l.dep_shift = 0;
            l.stuck = 0;
            l.escape = (0, 0.0);
            if l.alive {
                l.ended = tick;
                let (x, y) = l.eye;
                frame(&mut self.bcast, X_LEV_EVENT, |b| {
                    b.u8(2).f32(x).f32(y).str("");
                });
            }
            let (hx, hy) = (self.hotspot.x as f32, self.hotspot.y as f32);
            let l = &mut self.lev;
            l.period = self.hotspot_k;
            l.alive = true;
            l.record_spawn();
            // never the same kind twice in a row (sea-monsters rule 1); a fixed kind for tests and dev
            l.kind = match l.force_kind {
                Some(k) => k,
                None => next_kind(l.last_kind, l.rng.below(KINDS as u32 - 1), KINDS),
            };
            l.last_kind = l.kind;
            l.hp_base = l.next_max();
            l.hp_mult = match l.kind {
                KRAKEN => t.kraken_hp_mult,
                SHARK => t.shark_hp_mult,
                SWARM => t.swarm_hp_mult,
                _ => 1.0,
            };
            l.s_ready = tick;
            let nf = l.fish_n();
            l.fish_alive = if nf >= 64 { u64::MAX } else { (1u64 << nf) - 1 };
            l.dart_mask = 0;
            l.darts = [DARTER0; DART_MAX];
            l.d_next = tick;
            l.now = tick;
            l.sch = [SCHOOL0; SCH_MAX];
            l.split_next = tick + t.swarm_split_gap_ticks;
            l.hp_max = ((l.hp_base as f32 * l.hp_mult) as u32).min(65535);
            l.hp = l.hp_max;
            l.k_spin_due = tick + t.kraken_spin_every_ticks;
            l.k_spin_ready = tick;
            l.k_grab_ready = tick;
            l.k_jet_ready = tick + t.kraken_jet_cd_ticks / 2;
            l.dwell = (NONE, 0, 0);
            l.hold = (NONE, 0);
            l.k_n = 0;
            l.since = tick;
            l.taken = 0;
            l.spawned = true;
            let (kind, hp) = (l.kind, l.hp_max);
            self.bal_cr_start(kind, hp);
            let l = &mut self.lev;
            l.x = hx;
            l.y = hy;
            l.nledger = 0;
            l.last_hit = (NONE, 0);
            l.state = 0;
            l.bite_ready = tick;
            l.lunge_ready = tick;
            l.lunge_left = t.lev_lunges_min + l.rng.below(t.lev_lunges_max.saturating_sub(t.lev_lunges_min) + 1);
            l.hear = (0, 0.0, 0.0, tick.wrapping_sub(t.lev_idle_ticks + 1));
            l.orbit = 0.0;
            l.next_call = l.next_call_after(tick);
            l.locked = false;
            l.pursue_until = 0;
            l.pt = (NONE, 0);
            l.roar_ready = tick;
            // it arrives through the whirlpool: the head starts at the eye, the body trails into it
            l.eye = (hx, hy);
            l.wh_mode = if l.skip_whirl { 0 } else { 2 };
            l.dive_on = false;
            l.reach = 0.0;
            l.em_t = 0;
            l.em_full = 0;
            l.trail_reset();
            let (max, kind) = (self.lev.hp_max as u16, self.lev.kind);
            frame(&mut self.bcast, X_LEV_EVENT, |b| {
                b.u8(0).f32(hx).f32(hy).str("").u16(max).u8(kind);
            });
            self.lev_emerge_heading();
            // the deep call: once per relocation, when it reappears
            self.send_noise(2, hx, hy, t.lev_call_hear, [NONE, NONE]);
        }
        if !self.lev.alive {
            return;
        }
        if tick >= self.lev.next_call {
            self.lev.next_call = self.lev.next_call_after(tick);
            let (x, y) = (self.lev.x, self.lev.y);
            // the movement sound (3), heard within its hearing range
            self.send_noise(3, x, y, t.lev_hear, [NONE, NONE]);
        }
        // ticks until the next relocation: in the last `lev_depart_ticks` it
        // stops hunting and swims to the Surge centre, then dives through the whirlpool
        let next_jump = (self.hotspot_k + 1) * core().hotspot.every_ticks as u64;
        let left = next_jump.saturating_sub(tick as u64) as u32;
        self.lev.nbitten = 0;
        self.lev.now = tick;
        let mut shown = self.lev.state;
        if self.lev.wh_mode == 2 {
            self.lev_emerge(&mut shown);
        } else if left <= t.lev_depart_ticks {
            self.kraken_release();
            self.lev.state = 0;
            self.lev_depart(left);
            shown = 0;
        } else if self.lev.state >= K_FIRST {
            self.creature_act(&mut shown);
        } else if self.lev.state == WIND {
            self.lev_windup(&mut shown);
        } else if self.lev.state >= COIL {
            self.lev_lunge();
            shown = self.lev.state;
        } else {
            self.lev_prowl();
            if self.lev.state == COIL || self.lev.state >= K_FIRST {
                shown = self.lev.state; // the tell is on the wire from its first tick
            }
        }
        if self.lev.kind == SWARM {
            self.swarm_step(left <= t.lev_depart_ticks || self.lev.wh_mode != 0);
        }
        self.lev.body();
        if self.lev.wh_mode == 2 && self.lev.reach < self.lev.body_len() {
            // the parts that have not come out yet are still at the eye
            let (ex, ey) = self.lev.eye;
            let sp = t.lev_seg_spacing;
            for i in 1..self.lev.nseg {
                if i as f32 * sp > self.lev.reach {
                    self.lev.sx[i] = ex;
                    self.lev.sy[i] = ey;
                }
            }
        }
        if self.lev.kind == SWARM {
            self.lev.place_fish();
        }
        self.lev_show(shown);
    }

    /// A free heading out of the eye: the first of 8 (from a random start) with open water for a body length.
    fn lev_emerge_heading(&mut self) {
        let (x, y) = self.lev.eye;
        let len = self.lev.body_len() + 60.0;
        let start = self.lev.rng.below(8);
        let mut pick = start as f32 * std::f32::consts::FRAC_PI_4;
        for k in 0..8 {
            let a = ((start + k) % 8) as f32 * std::f32::consts::FRAC_PI_4;
            let (ex, ey) = (x + a.cos() * len, y + a.sin() * len);
            if ex > 0.0 && ey > 0.0 && ex < WORLD && ey < WORLD && los(&self.map, x, y, ex, ey) {
                pick = a;
                break;
            }
        }
        self.lev.hdg = pick;
        self.lev.heading = ang16(pick.cos(), pick.sin());
    }

    /// Arriving: the head swims out of the eye at a constant speed; no bites until the whole body is out.
    fn lev_emerge(&mut self, shown: &mut u8) {
        let t = tune();
        let tick = self.tick;
        let len = self.lev.body_len();
        let pool = t.lev_pool_ticks.max(1);
        self.lev.em_t += 1;
        if self.lev.reach < len {
            let v = len / t.lev_dive_ticks.max(1) as f32;
            let (sn, cs) = self.lev.hdg.sin_cos();
            let (x0, y0) = (self.lev.x, self.lev.y);
            self.lev_move(cs * v, sn * v);
            let moved = ((self.lev.x - x0).powi(2) + (self.lev.y - y0).powi(2)).sqrt();
            // a head stuck against rock must not hold the whirlpool open for ever
            let stuck = self.lev.em_t > t.lev_dive_ticks + 20;
            self.lev.reach = if stuck { len } else { (self.lev.reach + moved).min(len) };
            if self.lev.reach >= len {
                self.lev.em_full = tick;
            }
        } else if self.lev.state >= K_FIRST {
            self.creature_act(shown);
        } else if self.lev.state == WIND {
            self.lev_windup(shown);
        } else {
            self.lev_prowl();
            if self.lev.state >= K_FIRST {
                *shown = self.lev.state;
            }
        }
        let up = (self.lev.em_t * 255 / pool).min(255);
        let down = if self.lev.em_full == 0 { 255 } else { 255u32.saturating_sub(tick.saturating_sub(self.lev.em_full) * 255 / pool) };
        self.lev.wh_open = up.min(down) as u8;
        if self.lev.em_full != 0 && tick.saturating_sub(self.lev.em_full) >= pool {
            self.lev.wh_mode = 0;
        }
    }

    /// Departure: no hunting, no bites. Swim to the Surge centre (slowing as it closes in), open the
    /// whirlpool there, dive straight through the eye for one body length at constant speed, close it.
    fn lev_depart(&mut self, left: u32) {
        let t = tune();
        let (dive, pool) = (t.lev_dive_ticks, t.lev_pool_ticks.max(1));
        let (hx, hy) = (self.hotspot.x as f32, self.hotspot.y as f32);
        let len = self.lev.body_len();
        let l = &mut self.lev;
        l.state = 0;
        l.locked = false;
        l.pursue_until = 0;
        l.eye = (hx, hy);
        let open_left = dive + 2 * pool;
        if l.dep_shift == 0 && left > open_left {
            // swim to the eye paced to get there as the whirlpool opens (customer, 2026-12-14); if it is there
            // early anyway, open it now
            l.wh_mode = 0;
            let (dx, dy) = (hx - l.x, hy - l.y);
            let d = (dx * dx + dy * dy).sqrt();
            let span = (left - open_left) as f32;
            // within about a turning circle: open it now rather than circle the eye
            let arrive = (l.speed() / l.turn().max(0.001)).max(30.0) * 1.5;
            // paced to reach that circle as the whirlpool is due to open (a little slack for the curve in)
            let sp = ((d - arrive).max(0.0) * 1.05 / span).clamp(l.speed() * 0.5, t.lev_depart_speed);
            if d <= arrive {
                l.dep_shift = left - open_left;
            } else {
                let want = self.lev_avoid(dy.atan2(dx));
                self.lev_turn_to(want, t.lev_turn);
                let (sn, cs) = self.lev.hdg.sin_cos();
                self.lev_move(cs * sp.min(d), sn * sp.min(d));
                return;
            }
        }
        let l = &mut self.lev;
        let left = left.saturating_sub(l.dep_shift);
        if left == 0 {
            // dived early: wait under, every part hidden, until the jump
            l.wh_mode = 1;
            l.dive_on = true;
            l.reach = len;
            l.wh_open = 0;
            return;
        }
        l.wh_mode = 1;
        if left > dive + pool {
            // opening, the head settling at the centre
            l.reach = 0.0;
            l.wh_open = ((dive + 2 * pool - left) * 255 / pool).min(255) as u8;
            let (dx, dy) = (hx - l.x, hy - l.y);
            let d = (dx * dx + dy * dy).sqrt();
            if d >= 1.0 {
                let v = t.lev_depart_speed;
                let arrive = (v / t.lev_turn.max(0.001)).max(30.0);
                let sp = v * (d / (2.0 * arrive)).clamp(0.2, 1.0);
                self.lev_turn_to(dy.atan2(dx), t.lev_turn);
                let (sn, cs) = self.lev.hdg.sin_cos();
                self.lev_move(cs * sp.min(d), sn * sp.min(d));
            }
            return;
        }
        if !l.dive_on {
            // the dive starts: straight at the eye, constant speed, so one body length passes it in `dive` ticks
            let (dx, dy) = (hx - l.x, hy - l.y);
            let d0 = (dx * dx + dy * dy).sqrt();
            let dir = if d0 > 0.5 { (dx / d0, dy / d0) } else { (l.hdg.cos(), l.hdg.sin()) };
            l.dive_on = true;
            l.dive_dir = dir;
            l.dive_d0 = d0;
            l.dive_v = (d0 + len) / dive.max(1) as f32;
            l.dive_travel = 0.0;
            l.hdg = dir.1.atan2(dir.0).rem_euclid(std::f32::consts::TAU);
            l.heading = ang16(dir.0, dir.1);
            l.av = 0.0;
        }
        l.x = (l.x + l.dive_dir.0 * l.dive_v).clamp(0.0, WORLD - 1.0);
        l.y = (l.y + l.dive_dir.1 * l.dive_v).clamp(0.0, WORLD - 1.0);
        l.dive_travel += l.dive_v;
        l.reach = (l.dive_travel - l.dive_d0).clamp(0.0, len);
        if len - l.reach < 0.01 {
            l.reach = len; // float travel can land a hair short: the tail part still goes under
        }
        l.wh_open = if left > pool { 255 } else { (left * 255 / pool).min(255) as u8 };
    }

    /// Prowl: hunt the loudest recent noise (out to the leash), else swim laps
    /// of the patrol loop around the hotspot centre; look for someone to bite.
    fn lev_prowl(&mut self) {
        let t = tune();
        let tick = self.tick;
        let (hx, hy) = (self.hotspot.x as f32, self.hotspot.y as f32);
        // pursuit lock: hold a detected player (or the point it was heard at)
        // for at least `lev_pursuit_min_ticks`; only that player dying, leaving
        // or phasing out frees it early
        let mut pursuing = tick < self.lev.pursue_until;
        let mut pgoal = (0.0f32, 0.0f32);
        if pursuing {
            let (ps, pid) = self.lev.pt;
            if ps == NONE {
                pgoal = self.lev.lock;
            } else {
                let i = ps as usize;
                if self.alive[i] && self.ids[i] == pid && self.sg.phase[i] == 0 {
                    pgoal = (self.xs[i], self.ys[i]);
                } else {
                    self.lev.pursue_until = 0;
                    pursuing = false;
                }
            }
        }
        let l = &self.lev;
        let heard = tick.wrapping_sub(l.hear.3) < t.lev_idle_ticks;
        // commit to a heard noise for a while: no cutting back and forth
        let cn = if heard && tick >= l.cn.2 { (l.hear.1, l.hear.2, tick + t.lev_commit_ticks) } else { l.cn };
        let (mut tx, mut ty) = if heard { (cn.0, cn.1) } else { (l.hear.1, l.hear.2) };
        let (cx, cy) = (l.x - hx, l.y - hy);
        // it cannot turn on the spot, so "arrived" is about a turning radius
        let arrive = (self.lev.speed() / self.lev.turn().max(0.001)).max(30.0);
        // at the noise (or with none): lap the loop. The goal is a point a bit
        // ahead on the circle from where it is, so it spirals onto the loop
        // from wherever the hunt left it and never sits still.
        let at_noise = (tx - l.x) * (tx - l.x) + (ty - l.y) * (ty - l.y) < arrive * arrive;
        if pursuing {
            (tx, ty) = pgoal;
        } else if !heard || at_noise {
            let a = if cx * cx + cy * cy < 1.0 { l.orbit } else { cy.atan2(cx) } + 0.25;
            (tx, ty) = (hx + t.lev_orbit * a.cos(), hy + t.lev_orbit * a.sin());
        }
        if pursuing {
            // locked on: no new target, no giving up
        } else if heard {
            // locking onto a new noise source (or the first after patrolling): roar
            let (lx, ly) = l.lock;
            let new = !l.locked || dist2(l.hear.1, l.hear.2, lx, ly) > t.lev_lock_switch * t.lev_lock_switch;
            if new {
                let (hx2, hy2) = (l.hear.1, l.hear.2);
                let l = &mut self.lev;
                l.locked = true;
                l.lock = (hx2, hy2);
                l.pursue_until = tick + t.lev_pursuit_min_ticks;
                l.pt = (NONE, 0);
                if tick >= l.roar_ready {
                    l.roar_ready = tick + t.lev_roar_cd_ticks;
                    let (x, y) = (l.x, l.y);
                    self.send_noise(4, x, y, t.lev_hear, [NONE, NONE]);
                }
                // who it goes for: the player nearest the noise, unless someone who hurt it recently scores better
                // (grudge: distance minus `lev_grudge_units` per point of recent damage)
                let mut near = std::mem::take(&mut self.sg.near);
                gather(&self.grid, &self.alive, &self.sg.phase, hx2, hy2, 80.0, [NONE, NONE], &mut near);
                let heard = near.iter().filter(|e| self.sg.phase[e.1 as usize] == 0).min_by(|a, b| a.0.total_cmp(&b.0)).map(|e| e.1);
                self.sg.near = near;
                self.lev.pt = self.lev_grudge_pick(heard);
            }
        } else {
            self.lev.locked = false;
        }
        if !pursuing {
            self.lev.cn = cn;
        }
        // steer: turn toward the goal at most `lev_turn` a tick, with a slow
        // sway on the aim, and swim along the heading at cruise speed
        // a goal past the leash is aimed at from just inside it (it turns along the edge instead of pressing on it)
        let (gx, gy) = (tx - hx, ty - hy);
        let gd = (gx * gx + gy * gy).sqrt();
        let inner = t.lev_leash - 200.0;
        let (tx, ty) = if gd > inner { (hx + gx * inner / gd, hy + gy * inner / gd) } else { (tx, ty) };
        let (dx, dy) = (tx - self.lev.x, ty - self.lev.y);
        let spd = self.lev.speed_at(tick);
        self.lev.at_goal = dx * dx + dy * dy <= spd * spd;
        {
            // on the goal itself it swims on through, easing straight (it never stops dead or freezes a turn)
            let sway = t.lev_sway * (tick as f32 * std::f32::consts::TAU / t.lev_sway_ticks.max(1.0)).sin();
            let aim = if dx * dx + dy * dy > 1.0 { dy.atan2(dx) + sway } else { self.lev.hdg };
            let want = if tick < self.lev.escape.0 { self.lev.escape.1 } else { self.lev_avoid(aim) };
            self.lev_turn_to(want, self.lev.turn());
            let (sn, cs) = self.lev.hdg.sin_cos();
            let (x0, y0) = (self.lev.x, self.lev.y);
            self.lev_move(cs * spd, sn * spd);
            // wedged on a rock: back off toward the most open bearing for a second
            let moved = (self.lev.x - x0).hypot(self.lev.y - y0);
            self.lev.stuck = if moved < 0.5 * spd { self.lev.stuck + 1 } else { 0 };
            if self.lev.stuck >= 3 && tick >= self.lev.escape.0 {
                let b = self.lev_open_bearing(dy.atan2(dx));
                self.lev.escape = (tick + 20, b);
                self.lev.stuck = 0;
            }
        }
        if self.lev.kind == KRAKEN {
            self.kraken_pick();
            return;
        }
        if self.lev.kind == SHARK {
            self.shark_pick(pursuing);
            return;
        }
        if self.lev.kind == SWARM {
            self.swarm_pick();
            return;
        }
        // a bite target?
        if tick >= self.lev.bite_ready {
            let mut near = std::mem::take(&mut self.sg.near);
            let (x, y) = (self.lev.x, self.lev.y);
            gather(&self.grid, &self.alive, &self.sg.phase, x, y, t.lev_bite_range, [NONE, NONE], &mut near);
            let pick = near.iter().filter(|e| self.sg.phase[e.1 as usize] == 0).min_by(|a, b| a.0.total_cmp(&b.0)).map(|e| e.1);
            self.sg.near = near;
            if let Some(q) = pick {
                let l = &mut self.lev;
                l.state = WIND;
                l.windup_end = tick + t.lev_windup_ticks;
                l.target = (q, self.ids[q as usize]);
            }
        }
        // a Lunge at the sub it is pursuing, 150-450 units off with open water between; 2-3 per surfacing, 15 s apart
        if self.lev.state == 0
            && pursuing
            && self.lev.lunge_left > 0
            && tick >= self.lev.lunge_ready
            && self.lev.pt.0 != NONE
        {
            let q = self.lev.pt.0 as usize;
            let (x, y) = (self.lev.x, self.lev.y);
            let (px, py) = (self.xs[q], self.ys[q]);
            let d = (px - x).hypot(py - y);
            let (ax, ay) = ((px - x) / d.max(1e-3), (py - y) / d.max(1e-3));
            // it turns to face the target before the tell starts (customer: no head jerk onto the aim)
            let mut off = (ay.atan2(ax) - self.lev.hdg).rem_euclid(std::f32::consts::TAU);
            if off > std::f32::consts::PI {
                off -= std::f32::consts::TAU;
            }
            if off.abs() <= LUNGE_FACE
                && d >= t.lev_lunge_min
                && d <= t.lev_lunge_max
                && los(&self.map, x, y, px, py)
                && self.lunge_clear(x, y, ax, ay, d.min(t.lev_lunge_range))
            {
                let l = &mut self.lev;
                l.state = COIL;
                l.lunge_end = tick + t.lev_lunge_tell_ticks;
                l.lunge_ready = tick + t.lev_lunge_cd_ticks;
                l.lunge_left -= 1;
                l.target = (q as u32, self.ids[q]);
                l.lunge_dir = ((px - x) / d, (py - y) / d);
            }
        }
    }

    /// Can a Lunge dash run `len` from (x, y) along (ax, ay)? Open water a head's width past its end, a clear line, and it
    /// ends inside the turn-back line or at least no further out than it starts (BUG-22: a tell with no dash).
    fn lunge_clear(&self, x: f32, y: f32, ax: f32, ay: f32, len: f32) -> bool {
        let t = tune();
        let (ex, ey) = (x + ax * len, y + ay * len);
        let (fx, fy) = (ex + ax * t.lev_radius, ey + ay * t.lev_radius);
        let (hx, hy) = (self.hotspot.x as f32, self.hotspot.y as f32);
        let line = t.lev_leash - 150.0;
        let (d0, d1) = ((x - hx).hypot(y - hy), (ex - hx).hypot(ey - hy));
        fx >= 0.0
            && fy >= 0.0
            && fx < WORLD
            && fy < WORLD
            && self.map.allowed_at(fx, fy, 0)
            && los(&self.map, x, y, fx, fy)
            && (d1 <= line || d1 <= d0)
    }

    /// The heading a LEVIATHAN frame carries: the body's, except in the Lunge tell, where it is the aim (the client
    /// draws the tell along it; the body is still turning toward the aim then).
    pub(super) fn lev_wire_heading(&self) -> u16 {
        if self.lev.state == COIL {
            let (ax, ay) = self.lev.lunge_dir;
            return ang16(ax, ay);
        }
        self.lev.heading
    }

    /// The Lunge (sea-monsters step 2). Coil: slow, turning to face the target, the aim fixed for the last
    /// `lev_lunge_lock_ticks`. Dash: a straight line at `lev_lunge_speed` for up to `lev_lunge_range`, hitting every
    /// sub the head passes through once. Winded: a slow straight drift, no attacks.
    fn lev_lunge(&mut self) {
        let t = tune();
        let tick = self.tick;
        if self.lev.state == COIL {
            let (ts, tid) = self.lev.target;
            let tv = self.alive[ts as usize] && self.ids[ts as usize] == tid && self.sg.phase[ts as usize] == 0;
            if !tv {
                // the target is gone (dead, left): the tell ends early and the Lunge is not spent
                self.lev.state = 0;
                self.lev.lunge_left += 1;
                return;
            }
            if tick + t.lev_lunge_lock_ticks < self.lev.lunge_end {
                let (dx, dy) = (self.xs[ts as usize] - self.lev.x, self.ys[ts as usize] - self.lev.y);
                let d = dx.hypot(dy);
                // it follows the target only along lines it can dash; otherwise it keeps the last clear aim
                if d > 0.5 && self.lunge_clear(self.lev.x, self.lev.y, dx / d, dy / d, d.min(t.lev_lunge_range)) {
                    self.lev.lunge_dir = (dx / d, dy / d);
                }
            }
            let (ax, ay) = self.lev.lunge_dir;
            self.lev_turn_to(ay.atan2(ax), t.lev_turn_windup);
            let (sn, cs) = self.lev.hdg.sin_cos();
            self.lev_move(cs * t.lev_speed * 0.3, sn * t.lev_speed * 0.3);
            if tick < self.lev.lunge_end {
                return;
            }
            let l = &mut self.lev;
            l.state = DASH;
            l.lunge_travel = 0.0;
            l.nlunge_hit = 0;
            l.av = 0.0;
            l.hdg = ay.atan2(ax).rem_euclid(std::f32::consts::TAU);
            l.heading = ang16(ax, ay);
            return;
        }
        if self.lev.state == DASH {
            let (ax, ay) = self.lev.lunge_dir;
            let step = t.lev_lunge_speed.min(t.lev_lunge_range - self.lev.lunge_travel);
            let (x, y) = (self.lev.x, self.lev.y);
            let (nx, ny) = (x + ax * step, y + ay * step);
            let (hx, hy) = (self.hotspot.x as f32, self.hotspot.y as f32);
            // it stops a head's width short of a rock or its territory's turn-back line, so it never ends a dash
            // pressed nose-first on something
            let (fx, fy) = (nx + ax * t.lev_radius, ny + ay * t.lev_radius);
            let ok = step > 0.0
                && fx >= 0.0
                && fy >= 0.0
                && fx < WORLD
                && fy < WORLD
                && self.map.allowed_at(fx, fy, 0)
                && los(&self.map, x, y, fx, fy)
                && ((nx - hx).hypot(ny - hy) <= t.lev_leash - 150.0
                    || (nx - hx).hypot(ny - hy) <= (x - hx).hypot(y - hy));
            if ok {
                self.lev.x = nx;
                self.lev.y = ny;
                self.lev.lunge_travel += step;
                // every sub the head passes through this tick, once a Lunge
                let reach = t.lev_radius + 15.0;
                let mut near = std::mem::take(&mut self.sg.near);
                gather(&self.grid, &self.alive, &self.sg.phase, (x + nx) * 0.5, (y + ny) * 0.5, reach + step * 0.5, [NONE, NONE], &mut near);
                for &(_, q) in &near {
                    let qi = q as usize;
                    if self.sg.phase[qi] != 0 || self.lev.nlunge_hit >= 8 || self.lev.lunge_hit[..self.lev.nlunge_hit].contains(&q) {
                        continue;
                    }
                    // distance from the sub to the head's path this tick
                    let (px, py) = (self.xs[qi] - x, self.ys[qi] - y);
                    let u = ((px * ax + py * ay) / step.max(1e-3)).clamp(0.0, 1.0) * step;
                    if (px - ax * u).hypot(py - ay * u) > reach {
                        continue;
                    }
                    let n = self.lev.nlunge_hit;
                    self.lev.lunge_hit[n] = q;
                    self.lev.nlunge_hit = n + 1;
                    self.damage_player(qi, t.lev_lunge_damage * 16, LEV_KILLER, 4);
                }
                self.sg.near = near;
            }
            if !ok || self.lev.lunge_travel >= t.lev_lunge_range - 0.01 {
                self.lev.state = WINDED;
                self.lev.lunge_end = tick + t.lev_lunge_winded_ticks;
            }
            return;
        }
        // winded
        if tick >= self.lev.lunge_end {
            self.lev.state = 0;
            self.lev.bite_ready = self.lev.bite_ready.max(tick + 1);
        }
        // drifting, it eases its heading clear of rocks ahead (no attacks)
        let want = self.lev_avoid(self.lev.hdg);
        self.lev_turn_to(want, t.lev_turn);
        let (sn, cs) = self.lev.hdg.sin_cos();
        self.lev_move(cs * t.lev_speed * 0.3, sn * t.lev_speed * 0.3);
    }

    /// Turn the heading toward `want` at most `max` radians a tick. The turn rate itself eases: it changes by at most a
    /// quarter of `max` a tick, aiming for a rate that settles on `want` without overshoot (sea-monsters AC6).
    fn lev_turn_to(&mut self, want: f32, max: f32) {
        let tau = std::f32::consts::TAU;
        let mut d = (want - self.lev.hdg) % tau;
        if d > std::f32::consts::PI {
            d -= tau;
        } else if d < -std::f32::consts::PI {
            d += tau;
        }
        let acc = max * 0.25;
        // the fastest rate from which it can still ease to a stop within `d`: v^2 / (2 acc) <= |d|
        let stop = (2.0 * acc * d.abs()).sqrt();
        let goal = (d.signum() * stop.min(max)).clamp(-d.abs(), d.abs());
        let l = &mut self.lev;
        // coming out of a faster turn (the wind-up) it sheds the extra rate at the same ease
        let shed = acc.max(tune().lev_turn * 0.25);
        let old = l.av;
        l.av += (goal - l.av).clamp(-shed.max(acc), shed.max(acc));
        if l.av.abs() > max {
            // one shed a tick from the old rate, never two
            l.av = l.av.signum() * (old.abs() - shed).max(max);
        }
        self.lev.hdg = (self.lev.hdg + self.lev.av).rem_euclid(tau);
        self.lev.heading = ((self.lev.hdg / tau) * 65536.0) as u32 as u16;
    }

    /// Grudge targeting (customer, 2026-12-14): among the sub nearest the noise (`heard`) and every live sub that
    /// hurt it recently within hearing, the lowest `distance - lev_grudge_units * recent damage` wins.
    fn lev_grudge_pick(&self, heard: Option<u32>) -> (u32, u32) {
        let t = tune();
        let l = &self.lev;
        let (lx, ly) = (l.x, l.y);
        let gt = t.lev_grudge_ticks.max(1.0);
        let mut best = (NONE, 0u32, f32::MAX);
        let mut consider = |s: u32, g: f32| {
            let i = s as usize;
            if !self.alive[i] || self.sg.phase[i] != 0 {
                return;
            }
            let d = (self.xs[i] - lx).hypot(self.ys[i] - ly);
            if g > 0.0 && d > t.lev_hear {
                return;
            }
            let score = d - t.lev_grudge_units * g;
            if score < best.2 {
                best = (s, self.ids[i], score);
            }
        };
        let grudge_of = |s: u32| {
            let i = s as usize;
            (0..l.nledger)
                .find(|&k| l.ledger[k].0 == s && l.ledger[k].1 == self.ids[i])
                .map_or(0.0, |k| l.grudge[k] * (-(self.tick.wrapping_sub(l.grudge_t[k]) as f32) / gt).exp())
        };
        if let Some(s) = heard {
            consider(s, grudge_of(s));
        }
        for k in 0..l.nledger {
            let (s, id, _) = l.ledger[k];
            if (s as usize) < self.alive.len() && self.ids[s as usize] == id {
                let g = l.grudge[k] * (-(self.tick.wrapping_sub(l.grudge_t[k]) as f32) / gt).exp();
                if g >= 1.0 {
                    consider(s, g);
                }
            }
        }
        (best.0, best.1)
    }

    /// The open bearing nearest `want` (16 directions), for backing off a rock; `want` itself if none is open.
    fn lev_open_bearing(&self, want: f32) -> f32 {
        let t = tune();
        let (x, y) = (self.lev.x, self.lev.y);
        let r = t.lev_radius;
        let open = |a: f32| {
            let (sn, cs) = a.sin_cos();
            (1..=4).all(|k| {
                let d = r * k as f32 * 0.75;
                let (px, py) = (x + cs * d, y + sn * d);
                px >= 0.0 && py >= 0.0 && px < WORLD && py < WORLD && self.map.allowed_at(px, py, 0)
            })
        };
        for k in 1..=8 {
            for s in [1.0f32, -1.0] {
                let a = want + s * k as f32 * std::f32::consts::PI / 8.0;
                if open(a) {
                    return a;
                }
            }
        }
        want
    }

    /// Look-ahead steering (sea-monsters AC6): if the way toward `want` is blocked by a wall or leaves the leash within
    /// a turning distance, pick the nearest open bearing either side, so it turns early instead of sliding along walls
    /// or being snapped back onto the leash.
    fn lev_avoid(&mut self, want: f32) -> f32 {
        let t = tune();
        let (x, y) = (self.lev.x, self.lev.y);
        let (hx, hy) = (self.hotspot.x as f32, self.hotspot.y as f32);
        // turn back a little inside the hard leash, so the leash itself never has to snap it
        let soft = (t.lev_leash - 150.0).max(0.0);
        let leash2 = soft * soft;
        let reach = (self.lev.speed() / self.lev.turn().max(0.001)).max(40.0) * 1.5;
        let half = t.lev_radius * 0.5;
        let clear = |a: f32| {
            let (sn, cs) = a.sin_cos();
            (1..=8).all(|k| {
                let d = reach * k as f32 / 8.0;
                [0.0f32, half, -half].iter().all(|&w| {
                let (px, py) = (x + cs * d - sn * w, y + sn * d + cs * w);
                px >= 0.0
                    && py >= 0.0
                    && px < WORLD
                    && py < WORLD
                    && self.map.allowed_at(px, py, 0)
                    && ((px - hx) * (px - hx) + (py - hy) * (py - hy) <= leash2 || dist2(px, py, hx, hy) < dist2(x, y, hx, hy))
                })
            })
        };
        if clear(want) {
            self.lev.avoid_side = 0.0;
            return want;
        }
        // go round on one side and keep to it until the direct way is clear: picking afresh each tick dithers at the
        // face of a big rock (the angle to the goal swings as it moves); the first time, the side the heading leans to
        let lean = if self.lev.avoid_side != 0.0 { self.lev.avoid_side } else {
            let mut d = (want - self.lev.hdg) % std::f32::consts::TAU;
            if d > std::f32::consts::PI {
                d -= std::f32::consts::TAU;
            } else if d < -std::f32::consts::PI {
                d += std::f32::consts::TAU;
            }
            if d >= 0.0 { 1.0 } else { -1.0 }
        };
        for k in 1..=8 {
            let off = k as f32 * 0.35;
            if clear(want + lean * off) {
                self.lev.avoid_side = lean;
                return want + lean * off;
            }
        }
        for k in 1..=8 {
            let off = k as f32 * 0.35;
            if clear(want - lean * off) {
                self.lev.avoid_side = -lean;
                return want - lean * off;
            }
        }
        want
    }

    /// Move by (dx, dy) on open cells (slide along an axis if blocked), staying
    /// within the leash of the hotspot.
    fn lev_move(&mut self, dx: f32, dy: f32) {
        let t = tune();
        let (x, y) = (self.lev.x, self.lev.y);
        let open = |m: &TerrainMap, a: f32, b: f32| a >= 0.0 && b >= 0.0 && a < WORLD && b < WORLD && m.allowed_at(a, b, 0);
        let (mut nx, mut ny) = (x, y);
        // blocked ahead: bend the step a little either way before falling back to an axis slide (rocks)
        let bent = || {
            let side = if self.lev.av >= 0.0 { 1.0 } else { -1.0 };
            // up to fully backwards (it faced into a pocket), so it keeps moving while it turns round
            for k in 1..=10 {
                for s in [side, -side] {
                    let (sn, cs) = (s * 0.3 * k as f32).sin_cos();
                    let f = if cs >= 0.0 { 1.0 } else { 0.6 }; // along a rock face at full speed, backing off slower
                    let (bx, by) = ((dx * cs - dy * sn) * f, (dx * sn + dy * cs) * f);
                    if open(&self.map, x + bx, y + by) {
                        return Some((x + bx, y + by));
                    }
                }
            }
            None
        };
        if open(&self.map, x + dx, y + dy) {
            (nx, ny) = (x + dx, y + dy);
        } else if let Some(p) = bent() {
            (nx, ny) = p;
        } else if open(&self.map, x + dx, y) {
            nx = x + dx;
        } else if open(&self.map, x, y + dy) {
            ny = y + dy;
        }
        let (hx, hy) = (self.hotspot.x as f32, self.hotspot.y as f32);
        let (ox, oy) = (nx - hx, ny - hy);
        let d = (ox * ox + oy * oy).sqrt();
        if d > t.lev_leash {
            let k = t.lev_leash / d;
            let (cx, cy) = (hx + ox * k, hy + oy * k);
            if open(&self.map, cx, cy) {
                (nx, ny) = (cx, cy);
            } else {
                (nx, ny) = (x, y);
            }
        }
        self.lev.x = nx;
        self.lev.y = ny;
    }

    /// Wind-up: stand and face the target; at the end lunge and bite.
    fn lev_windup(&mut self, shown: &mut u8) {
        let t = tune();
        let tick = self.tick;
        let (ts, tid) = self.lev.target;
        let tv = self.alive[ts as usize] && self.ids[ts as usize] == tid && self.sg.phase[ts as usize] == 0;
        if tv {
            let (dx, dy) = (self.xs[ts as usize] - self.lev.x, self.ys[ts as usize] - self.lev.y);
            self.lev_turn_to(dy.atan2(dx), t.lev_turn_windup);
        }
        if tick < self.lev.windup_end {
            return;
        }
        // lunge toward where the target is now (or straight ahead)
        let a = self.lev.heading as f32 * (std::f32::consts::TAU / 65536.0);
        let (mut dy, mut dx) = a.sin_cos();
        let mut reach = t.lev_lunge;
        if tv {
            let (px, py) = (self.xs[ts as usize] - self.lev.x, self.ys[ts as usize] - self.lev.y);
            let d = (px * px + py * py).sqrt();
            if d > 0.5 {
                (dx, dy) = (px / d, py / d);
                reach = reach.min(d);
            }
        }
        let (x, y) = (self.lev.x, self.lev.y);
        let (nx, ny) = (x + dx * reach, y + dy * reach);
        if nx >= 0.0 && ny >= 0.0 && nx < WORLD && ny < WORLD && self.map.allowed_at(nx, ny, 0) && los(&self.map, x, y, nx, ny) {
            self.lev.x = nx;
            self.lev.y = ny;
        }
        self.lev.heading = ang16(dx, dy);
        self.lev.hdg = dy.atan2(dx).rem_euclid(std::f32::consts::TAU);
        *shown = 2;
        self.lev.state = 0;
        self.lev.bite_ready = tick + t.lev_bite_cd_ticks;
        // bite everyone eligible within range in a 90 degree cone ahead
        let (cx, cy) = (self.lev.x, self.lev.y);
        let mut near = std::mem::take(&mut self.sg.near);
        gather(&self.grid, &self.alive, &self.sg.phase, cx, cy, t.lev_bite_range, [NONE, NONE], &mut near);
        nearest(&mut near, 64);
        let (c45, mut bitten) = (std::f32::consts::FRAC_1_SQRT_2, [0u32; 8]);
        let mut nb = 0;
        for &(d2, q) in &near {
            if nb >= t.lev_bite_max.min(8) {
                break;
            }
            let qi = q as usize;
            if self.sg.phase[qi] != 0 {
                continue;
            }
            let (px, py) = (self.xs[qi] - cx, self.ys[qi] - cy);
            // inside the cone (a target on top of it counts)
            if d2 > 1.0 && px * dx + py * dy < d2.sqrt() * c45 {
                continue;
            }
            bitten[nb] = q;
            nb += 1;
        }
        self.sg.near = near;
        self.lev.bitten = bitten;
        self.lev.nbitten = nb;
        let dmg = t.lev_bite_damage * 16;
        for &q in &bitten[..nb] {
            self.damage_player(q as usize, dmg, LEV_KILLER, 4);
        }
    }

    /// LEVIATHAN frames to the non-phantom players in view, nearest 512.
    pub(super) fn lev_show(&mut self, shown: u8) {
        let t = tune();
        let (x, y) = (self.lev.x, self.lev.y);
        let (hp, heading) = (self.lev.hp as u16, self.lev_wire_heading());
        let st = self.lev.state;
        let lo = if st == WIND || st == COIL || st == K_REACH || st == K_HOLD || st == K_JET_TELL || st == S_CIRCLE || st == S_CHARGE { (self.lev.target.1 & 0xFFFF) as u16 } else { 0 };
        let kt = self.kind_tail(shown);
        let wh = (self.lev.wh_mode, self.lev.reach.clamp(0.0, 65535.0) as u16, self.lev.wh_open, self.lev.eye);
        let mut near = std::mem::take(&mut self.sg.near);
        // any body circle within the far radius: gather round the whole body,
        // then rank by the exact distance to the nearest circle. Beyond
        // floodlight + fade band it is flagged `far` (silhouette).
        let gmax = t.lev_far_r.max(t.floodlight + t.lev_fade_band);
        let body = (self.lev.nseg - 1) as f32 * t.lev_seg_spacing + t.lev_radius;
        gather(&self.grid, &self.alive, &self.sg.phase, x, y, body + gmax, [NONE, NONE], &mut near);
        let l = &self.lev;
        let (xs, ys) = (&self.xs, &self.ys);
        near.retain_mut(|e| {
            let (px, py) = (xs[e.1 as usize], ys[e.1 as usize]);
            let mut best = f32::MAX;
            for i in 0..l.nseg {
                let d = ((l.sx[i] - px).powi(2) + (l.sy[i] - py).powi(2)).sqrt() - l.sr[i];
                best = best.min(d);
            }
            e.0 = best.max(0.0);
            best <= t.lev_far_r.max(t.floodlight + t.lev_fade_band)
        });
        nearest(&mut near, t.lev_view_max);
        for &(d, q) in &near {
            let far = d > t.floodlight + t.lev_fade_band;
            // the silhouette is slow news: every 2nd tick, alternating by slot
            if far && (d > t.lev_far_r || (self.tick.wrapping_add(q) & 1) != 0) {
                continue;
            }
            frame(&mut self.views[q as usize].unrel, X_LEVIATHAN, |b| {
                b.u8(shown).f32(x).f32(y).u16(heading).u16(hp).u16(lo).u8(far as u8);
                put_whirl(b, wh);
                put_kind(b, &kt);
            });
        }
        self.sg.near = near;
        // a victim phased out by this very bite is not in the gather: it still gets the lunge
        for k in 0..self.lev.nbitten {
            let q = self.lev.bitten[k] as usize;
            if self.alive[q] && self.sg.phase[q] == 1 {
                frame(&mut self.views[q].unrel, X_LEVIATHAN, |b| {
                    b.u8(shown).f32(x).f32(y).u16(heading).u16(hp).u16(lo).u8(0);
                    put_whirl(b, wh);
                    put_kind(b, &kt);
                });
            }
        }
    }

    /// A joiner is told where the creature is (the surfaced event it missed).
    pub(super) fn lev_join(&mut self, slot: usize) {
        if self.lev.alive {
            let (x, y, max, kind) = (self.lev.x, self.lev.y, self.lev.hp_max as u16, self.lev.kind);
            frame(&mut self.views[slot].events, X_LEV_EVENT, |b| {
                b.u8(0).f32(x).f32(y).str("").u16(max).u8(kind);
            });
        }
    }
}

impl World {
    /// The Kraken frame tail for what is shown this tick: the attack's points while it is aimed or holding.
    fn kind_tail(&self, shown: u8) -> KindTail {
        let l = &self.lev;
        let n = if matches!(shown, K_REACH | K_HOLD | S_CIRCLE | S_CHARGE | S_BITE) { l.k_n } else { 0 };
        let mut kt = KindTail { kind: l.kind, n, pts: l.k_pts, nfish: l.fish_n() as u8, mask: l.fish_alive, nd: 0, ds: [DARTER0; DART_MAX], ns: 0, ss: [(0, 0, 0.0, 0.0, 0); SCH_MAX - 1] };
        if l.kind == SWARM {
            for d in &l.darts {
                if d.phase != 0 {
                    kt.ds[kt.nd] = *d;
                    kt.nd += 1;
                }
            }
            for k in 1..SCH_MAX {
                let s = &l.sch[k];
                if s.on {
                    let (sn, cs) = s.hdg.sin_cos();
                    kt.ss[kt.ns] = (k as u8, s.mask, s.x, s.y, ang16(cs, sn));
                    kt.ns += 1;
                }
            }
        }
        kt
    }

    #[cfg(test)]
    pub(super) fn kind_tail_for_test(&self) -> KindTail {
        self.kind_tail(0)
    }

    /// Is this a sub the Kraken may attack (alive, this id, in play)?
    fn k_valid(&self, s: u32, id: u32) -> bool {
        s != NONE && self.alive[s as usize] && self.ids[s as usize] == id && self.sg.phase[s as usize] == 0
    }

    /// Kraken, after its move: Spin if crowded (or a sub is close and it is due), Grab a sub that stayed close,
    /// else Arm Slam up to 3 subs from different angles.
    fn kraken_pick(&mut self) {
        let t = tune();
        let tick = self.tick;
        let (x, y) = self.lev.k_head();
        let r = t.kraken_spin_r.max(t.kraken_grab_r).max(t.kraken_jet_r);
        let mut near = std::mem::take(&mut self.sg.near);
        gather(&self.grid, &self.alive, &self.sg.phase, x, y, r, [NONE, NONE], &mut near);
        near.retain(|e| self.sg.phase[e.1 as usize] == 0);
        nearest(&mut near, 64);
        // the sub that has stayed within grab range (the nearest one)
        let close = near.first().filter(|e| e.0 <= t.kraken_grab_r * t.kraken_grab_r).map(|e| e.1);
        let l = &mut self.lev;
        l.dwell = match close {
            Some(q) if l.dwell.0 == q && l.dwell.1 == self.ids[q as usize] => (q, l.dwell.1, l.dwell.2 + 1),
            Some(q) => (q, self.ids[q as usize], 1),
            None => (NONE, 0, 0),
        };
        let crowd = near.iter().filter(|e| e.0 <= t.kraken_spin_r * t.kraken_spin_r).count();
        let spin_ok = tick >= l.k_spin_ready;
        if spin_ok && (crowd >= t.kraken_spin_crowd.max(1) || (crowd >= 1 && tick >= l.k_spin_due)) {
            l.state = K_SPIN;
            l.k_end = tick + t.kraken_spin_tell_ticks;
            l.k_n = 0;
        } else if l.dwell.2 >= t.kraken_grab_dwell_ticks
            && tick >= l.k_grab_ready
            && los(&self.map, x, y, self.xs[l.dwell.0 as usize], self.ys[l.dwell.0 as usize])
        {
            let q = l.dwell.0 as usize;
            l.state = K_REACH;
            l.k_end = tick + t.kraken_reach_ticks;
            l.target = (q as u32, self.ids[q]);
            l.k_pts[0] = (self.xs[q], self.ys[q]);
            l.k_n = 1;
            l.dwell = (NONE, 0, 0);
        } else if tick >= l.k_jet_ready {
            // Jet Lunge: at the nearest sub it can see that is out of Spin reach
            let jmin = t.kraken_jet_min * t.kraken_jet_min;
            let pick = near
                .iter()
                .filter(|e| e.0 >= jmin && e.0 <= t.kraken_jet_r * t.kraken_jet_r)
                .find(|e| los(&self.map, x, y, self.xs[e.1 as usize], self.ys[e.1 as usize]))
                .map(|e| e.1 as usize);
            if let Some(q) = pick {
                let l = &mut self.lev;
                l.state = K_JET_TELL;
                l.k_end = tick + t.kraken_jet_tell_ticks;
                l.target = (q as u32, self.ids[q]);
                l.k_pts[0] = (self.xs[q], self.ys[q]);
                l.k_n = 0;
            }
        }
        self.sg.near = near;
    }

    /// The Jet Lunge: a squeeze turning its mantle at the sub, then a straight jet toward it (no damage), stopping
    /// short of rock and its territory's edge like the Serpent's dash. A Spin is due the moment it lands.
    fn kraken_jet(&mut self, shown: &mut u8) {
        let t = tune();
        let tick = self.tick;
        if self.lev.state == K_JET_TELL {
            let (s, id) = self.lev.target;
            if self.k_valid(s, id) {
                self.lev.k_pts[0] = (self.xs[s as usize], self.ys[s as usize]);
            }
            let (fx, fy) = self.lev.k_pts[0];
            let (dx, dy) = (fx - self.lev.x, fy - self.lev.y);
            self.lev_turn_to(dy.atan2(dx), t.lev_turn_windup);
            if tick < self.lev.k_end {
                return;
            }
            let d = dx.hypot(dy).max(1.0);
            let l = &mut self.lev;
            l.lunge_dir = (dx / d, dy / d);
            l.lunge_travel = 0.0;
            l.k_jet_len = (d - t.kraken_jet_short).clamp(0.0, t.kraken_jet_range);
            l.av = 0.0;
            l.hdg = dy.atan2(dx).rem_euclid(std::f32::consts::TAU);
            l.heading = ang16(dx / d, dy / d);
            l.state = K_JET;
            *shown = K_JET;
            return;
        }
        let (ax, ay) = self.lev.lunge_dir;
        let step = t.kraken_jet_speed.min(self.lev.k_jet_len - self.lev.lunge_travel);
        let (x, y) = (self.lev.x, self.lev.y);
        let ok = step > 0.0 && self.lunge_clear(x, y, ax, ay, step);
        if ok {
            self.lev.x = x + ax * step;
            self.lev.y = y + ay * step;
            self.lev.lunge_travel += step;
        }
        if !ok || self.lev.lunge_travel >= self.lev.k_jet_len - 0.01 {
            let l = &mut self.lev;
            l.state = 0;
            l.k_jet_ready = tick + t.kraken_jet_cd_ticks;
            l.k_spin_due = tick;
            *shown = 0;
        }
    }

    /// Kraken attack states: tells hold it still (turning to face), then the hit; a hold pulls and bites.
    fn kraken_act(&mut self, shown: &mut u8) {
        let t = tune();
        let tick = self.tick;
        let (x, y) = self.lev.k_head();
        match self.lev.state {
            K_SPIN => {
                if tick < self.lev.k_end {
                    return;
                }
                let mut near = std::mem::take(&mut self.sg.near);
                gather(&self.grid, &self.alive, &self.sg.phase, x, y, t.kraken_spin_r, [NONE, NONE], &mut near);
                for &(_, q) in &near {
                    let qi = q as usize;
                    if self.sg.phase[qi] != 0 {
                        continue;
                    }
                    self.damage_player(qi, t.kraken_spin_damage * 16, LEV_KILLER, 4);
                }
                self.sg.near = near;
                self.lev.k_spin_due = tick + t.kraken_spin_every_ticks;
                self.lev.k_spin_ready = tick + t.kraken_spin_cd_ticks;
                self.lev.state = 0;
                *shown = K_SPIN_HIT;
            }
            K_REACH => {
                let (fx, fy) = self.lev.k_pts[0];
                self.lev_turn_to((fy - y).atan2(fx - x), t.lev_turn_windup * 0.3);
                if tick < self.lev.k_end {
                    return;
                }
                let (s, id) = self.lev.target;
                let caught = self.k_valid(s, id) && {
                    let qi = s as usize;
                    let d = (fx - x).hypot(fy - y).max(1.0);
                    let (ex, ey) = (fx + (fx - x) / d * 40.0, fy + (fy - y) / d * 40.0);
                    seg_d2(self.xs[qi], self.ys[qi], x, y, ex, ey) <= t.kraken_grab_half_w * t.kraken_grab_half_w
                };
                if caught {
                    let qi = s as usize;
                    let l = &mut self.lev;
                    l.state = K_HOLD;
                    l.hold = (s, id);
                    l.hold_end = tick + t.kraken_grab_hold_ticks;
                    l.grab_taken = 0;
                    l.k_pts[0] = (self.xs[qi], self.ys[qi]);
                    *shown = K_HOLD;
                } else {
                    self.kraken_release();
                    *shown = 0;
                }
            }
            K_JET_TELL | K_JET => self.kraken_jet(shown),
            K_HOLD => {
                let (s, id) = self.lev.hold;
                if !self.k_valid(s, id) || tick >= self.lev.hold_end || self.lev.grab_taken >= t.kraken_grab_break {
                    self.kraken_release();
                    *shown = 0;
                    return;
                }
                let qi = s as usize;
                // latched: it drains the sub wherever it is, and lets go once the sub swims out past the leash
                let (dx, dy) = (self.xs[qi] - x, self.ys[qi] - y);
                if dx.hypot(dy) > t.kraken_grab_leash {
                    self.kraken_release();
                    *shown = 0;
                    return;
                }
                self.lev_turn_to(dy.atan2(dx), t.lev_turn_windup * 0.3);
                self.lev.k_pts[0] = (self.xs[qi], self.ys[qi]);
                let per_tick = (t.kraken_grab_dps * 16.0 / 20.0).round() as u16;
                self.damage_player(qi, per_tick, LEV_KILLER, 4);
            }
            _ => self.lev.state = 0,
        }
    }

    /// An attack state, by kind.
    fn creature_act(&mut self, shown: &mut u8) {
        if self.lev.kind == SHARK {
            self.shark_act(shown);
        } else {
            self.kraken_act(shown);
        }
    }

    /// Shark, after its move. Blood in the water: it hunts the nearest sub below `shark_blood_frac` HP within
    /// `shark_blood_r`. Circle and Charge: with its target (the one it hunts, else the nearest sub) within
    /// `shark_circle_r0` and a clear line, it starts circling.
    fn shark_pick(&mut self, pursuing: bool) {
        let t = tune();
        let tick = self.tick;
        let (x, y) = (self.lev.x, self.lev.y);
        if tick % 10 == 0 {
            let mut near = std::mem::take(&mut self.sg.near);
            gather(&self.grid, &self.alive, &self.sg.phase, x, y, t.shark_blood_r, [NONE, NONE], &mut near);
            let (hp, max) = (&self.sg.hp16, &self.pg.hp_max16);
            let bleeding = near
                .iter()
                .filter(|e| self.sg.phase[e.1 as usize] == 0 && (hp[e.1 as usize] as f32) < t.shark_blood_frac * max[e.1 as usize] as f32)
                .min_by(|a, b| a.0.total_cmp(&b.0))
                .map(|e| e.1 as usize);
            self.sg.near = near;
            if let Some(q) = bleeding {
                let l = &mut self.lev;
                if l.pt.0 != q as u32 || !pursuing {
                    l.pt = (q as u32, self.ids[q]);
                    l.locked = true;
                    l.lock = (self.xs[q], self.ys[q]);
                }
                l.pursue_until = l.pursue_until.max(tick + t.lev_pursuit_min_ticks);
            }
        }
        if tick < self.lev.s_ready || self.lev.state != 0 {
            return;
        }
        let (ps, pid) = self.lev.pt;
        let mut target = if self.k_valid(ps, pid) && tick < self.lev.pursue_until { Some(ps as usize) } else { None };
        if target.is_none() {
            let mut near = std::mem::take(&mut self.sg.near);
            gather(&self.grid, &self.alive, &self.sg.phase, x, y, t.shark_circle_r0, [NONE, NONE], &mut near);
            target = near.iter().filter(|e| self.sg.phase[e.1 as usize] == 0).min_by(|a, b| a.0.total_cmp(&b.0)).map(|e| e.1 as usize);
            self.sg.near = near;
        }
        let Some(q) = target else { return };
        let (px, py) = (self.xs[q], self.ys[q]);
        let d = (px - x).hypot(py - y);
        if d > t.shark_circle_r0 || !los(&self.map, x, y, px, py) {
            return;
        }
        // circle the way it is already turning: the tangent closest to its heading
        let (sn, cs) = self.lev.hdg.sin_cos();
        let th = (y - py).atan2(x - px);
        let tangent = (-th.sin(), th.cos());
        let frenzy = (self.lev.hp as f32) < t.shark_frenzy_frac * self.lev.hp_max as f32;
        let l = &mut self.lev;
        l.state = S_CIRCLE;
        l.target = (q as u32, self.ids[q]);
        l.s_sign = if tangent.0 * cs + tangent.1 * sn >= 0.0 { 1.0 } else { -1.0 };
        l.s_r0 = d.max(t.shark_circle_r1);
        l.s_t0 = tick;
        l.s_len = if frenzy { t.shark_frenzy_circle_ticks } else { t.shark_circle_ticks }.max(1);
        l.k_pts[0] = (px, py);
        l.k_n = 1;
    }

    /// Shark attack states. Circle: swim round the target on a ring tightening to `shark_circle_r1`. Charge: a
    /// straight line at the target's position when the circle ended; the first sub the head reaches is bitten (then
    /// it thrashes, slowly); a miss runs the full range and skids round. It never moves a sub (D37).
    fn shark_act(&mut self, shown: &mut u8) {
        let t = tune();
        let tick = self.tick;
        match self.lev.state {
            S_CIRCLE => {
                let (s, id) = self.lev.target;
                if !self.k_valid(s, id) {
                    self.shark_done(20);
                    *shown = 0;
                    return;
                }
                let q = s as usize;
                let (px, py) = (self.xs[q], self.ys[q]);
                let (x, y) = (self.lev.x, self.lev.y);
                let l = &mut self.lev;
                l.k_pts[0] = (px, py);
                let p = (tick - l.s_t0) as f32 / l.s_len as f32;
                if p >= 1.0 {
                    let (dx, dy) = (px - x, py - y);
                    let d = dx.hypot(dy).max(1e-3);
                    l.state = S_CHARGE;
                    l.lunge_dir = (dx / d, dy / d);
                    l.lunge_travel = 0.0;
                    l.av = 0.0;
                    l.hdg = dy.atan2(dx).rem_euclid(std::f32::consts::TAU);
                    l.heading = ang16(dx / d, dy / d);
                    *shown = S_CHARGE;
                    return;
                }
                // steer for a point a little ahead on the ring
                let r = l.s_r0 + (t.shark_circle_r1 - l.s_r0) * p;
                let a = (y - py).atan2(x - px) + l.s_sign * 0.5;
                let (gx, gy) = (px + r * a.cos(), py + r * a.sin());
                let want = self.lev_avoid((gy - y).atan2(gx - x));
                self.lev_turn_to(want, t.shark_circle_turn);
                let (sn, cs) = self.lev.hdg.sin_cos();
                self.lev_move(cs * t.shark_speed, sn * t.shark_speed);
            }
            S_CHARGE => {
                let (ax, ay) = self.lev.lunge_dir;
                let step = t.shark_charge_speed.min(t.shark_charge_range - self.lev.lunge_travel);
                let (x, y) = (self.lev.x, self.lev.y);
                let (nx, ny) = (x + ax * step, y + ay * step);
                let (hx, hy) = (self.hotspot.x as f32, self.hotspot.y as f32);
                let head_r = self.lev.sr[0];
                let (fx, fy) = (nx + ax * head_r, ny + ay * head_r);
                let ok = step > 0.0
                    && fx >= 0.0
                    && fy >= 0.0
                    && fx < WORLD
                    && fy < WORLD
                    && self.map.allowed_at(fx, fy, 0)
                    && los(&self.map, x, y, fx, fy)
                    && ((nx - hx).hypot(ny - hy) <= t.lev_leash - 150.0 || (nx - hx).hypot(ny - hy) <= (x - hx).hypot(y - hy));
                if ok {
                    self.lev.x = nx;
                    self.lev.y = ny;
                    self.lev.lunge_travel += step;
                    // the first sub the head reaches along its path this tick
                    let reach = head_r + t.player_radius;
                    let mut near = std::mem::take(&mut self.sg.near);
                    gather(&self.grid, &self.alive, &self.sg.phase, (x + nx) * 0.5, (y + ny) * 0.5, reach + step * 0.5, [NONE, NONE], &mut near);
                    let mut first: Option<(f32, usize)> = None;
                    for &(_, q) in &near {
                        let qi = q as usize;
                        if self.sg.phase[qi] != 0 {
                            continue;
                        }
                        let (px, py) = (self.xs[qi] - x, self.ys[qi] - y);
                        let u = (px * ax + py * ay).clamp(0.0, step);
                        if (px - ax * u).hypot(py - ay * u) <= reach && first.is_none_or(|f| u < f.0) {
                            first = Some((u, qi));
                        }
                    }
                    self.sg.near = near;
                    if let Some((_, qi)) = first {
                        self.damage_player(qi, t.shark_damage * 16, LEV_KILLER, 4);
                        let l = &mut self.lev;
                        l.state = S_BITE;
                        l.s_end = tick + t.shark_bite_ticks;
                        l.k_pts[0] = (self.xs[qi], self.ys[qi]);
                        *shown = S_BITE;
                        return;
                    }
                }
                if !ok || self.lev.lunge_travel >= t.shark_charge_range - 0.01 {
                    let l = &mut self.lev;
                    l.state = S_SKID;
                    l.s_end = tick + t.shark_skid_ticks;
                    l.k_n = 0;
                    *shown = S_SKID;
                }
            }
            S_BITE | S_SKID => {
                let skid = self.lev.state == S_SKID;
                if tick >= self.lev.s_end {
                    self.shark_done(t.shark_charge_cd_ticks);
                    *shown = 0;
                    return;
                }
                // thrashing it drifts on slowly; skidding it slides on, slowing, while it turns back at a crawl
                let left = (self.lev.s_end - tick) as f32 / t.shark_skid_ticks.max(1) as f32;
                let spd = if skid { t.shark_speed * (0.3 + 0.7 * left.min(1.0)) } else { t.shark_speed * 0.3 };
                if skid {
                    let (s, id) = self.lev.target;
                    let (gx, gy) = if self.k_valid(s, id) { (self.xs[s as usize], self.ys[s as usize]) } else { (self.hotspot.x as f32, self.hotspot.y as f32) };
                    let want = self.lev_avoid((gy - self.lev.y).atan2(gx - self.lev.x));
                    self.lev_turn_to(want, t.shark_skid_turn);
                } else {
                    let want = self.lev_avoid(self.lev.hdg);
                    self.lev_turn_to(want, t.shark_turn);
                }
                let (sn, cs) = self.lev.hdg.sin_cos();
                self.lev_move(cs * spd, sn * spd);
            }
            _ => self.lev.state = 0,
        }
    }

    /// The Shark's attack is over: prowling again, the next circle `cd` ticks off.
    fn shark_done(&mut self, cd: u32) {
        let l = &mut self.lev;
        l.state = 0;
        l.k_n = 0;
        l.s_ready = self.tick + cd;
    }

    /// The Swarm: kill the live fish nearest (x, y). Its share of the HP (the last fish takes what is left).
    fn swarm_kill(&mut self, x: f32, y: f32) -> Option<u32> {
        let l = &mut self.lev;
        let n = l.fish_n();
        let i = (0..n).filter(|&i| l.fish_alive & (1u64 << i) != 0).min_by(|&a, &b| dist2(x, y, l.fx[a], l.fy[a]).total_cmp(&dist2(x, y, l.fx[b], l.fy[b])))?;
        l.fish_alive &= !(1u64 << i);
        if l.dart_mask & (1u64 << i) != 0 {
            l.dart_mask &= !(1u64 << i);
            for d in &mut l.darts {
                if d.phase != 0 && d.fish as usize == i {
                    d.phase = 0;
                }
            }
        }
        Some(if l.fish_alive == 0 { l.hp } else { (l.hp_max / n as u32).max(1).min(l.hp) })
    }

    /// The Swarm, after its move: hunt the nearest sub, split off a school after another, and send a darter out at a
    /// sub with a fish within `swarm_dart_r` and a clear line, favouring subs no darter is after. Darters out at once:
    /// `swarm_darters` (`swarm_darters_angry` below half the fish), shared among the schools by their live fish; one
    /// new darter per `swarm_dart_gap_ticks`.
    fn swarm_pick(&mut self) {
        let t = tune();
        let tick = self.tick;
        self.swarm_hunt();
        self.swarm_split();
        if tick < self.lev.d_next {
            return;
        }
        let n = self.lev.fish_n();
        let alive = self.lev.fish_alive;
        let live = alive.count_ones() as usize;
        if live == 0 {
            return;
        }
        let base = if live * 2 < n { t.swarm_darters_angry } else { t.swarm_darters }.min(DART_MAX);
        let out = self.lev.darts.iter().filter(|d| d.phase != 0).count();
        let Some(k) = self.lev.darts.iter().position(|d| d.phase == 0) else { return };
        if out >= base {
            return;
        }
        let start = tick as usize % SCH_MAX;
        let mut pick: Option<(usize, usize)> = None;
        for j in 0..SCH_MAX {
            let sk = (start + j) % SCH_MAX;
            if sk > 0 && !self.lev.sch[sk].on {
                continue;
            }
            let members = self.lev.school_mask(sk);
            let m = members & alive;
            let ns = m.count_ones() as usize;
            if ns == 0 {
                continue;
            }
            let cap = ((base * ns) as f32 / live as f32).round().max(1.0) as usize;
            let out_s = self.lev.darts.iter().filter(|d| d.phase != 0 && members & (1u64 << d.fish) != 0).count();
            if out_s >= cap {
                continue;
            }
            let ((cx, cy), reach) = if sk == 0 {
                ((self.lev.x, self.lev.y), self.lev.body_len() + t.swarm_school_r * 1.35 + t.swarm_dart_r)
            } else {
                ((self.lev.sch[sk].x, self.lev.sch[sk].y), t.swarm_school_r * 1.35 + t.swarm_dart_r)
            };
            let mut near = std::mem::take(&mut self.sg.near);
            gather(&self.grid, &self.alive, &self.sg.phase, cx, cy, reach, [NONE, NONE], &mut near);
            for e in near.iter_mut() {
                let q = e.1;
                if self.lev.darts.iter().any(|d| d.phase != 0 && d.target.0 == q) {
                    e.0 += 1e7;
                }
            }
            near.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
            for &(_, q) in &near {
                let qi = q as usize;
                if self.sg.phase[qi] != 0 {
                    continue;
                }
                let (px, py) = (self.xs[qi], self.ys[qi]);
                let l = &self.lev;
                let best = (0..n)
                    .filter(|&i| m & (1u64 << i) != 0 && l.dart_mask & (1u64 << i) == 0 && !l.fish_hidden(i))
                    .min_by(|&a, &b| dist2(px, py, l.fx[a], l.fy[a]).total_cmp(&dist2(px, py, l.fx[b], l.fy[b])));
                if let Some(i) = best {
                    if dist2(px, py, l.fx[i], l.fy[i]) <= t.swarm_dart_r * t.swarm_dart_r && los(&self.map, l.fx[i], l.fy[i], px, py) {
                        pick = Some((i, qi));
                        break;
                    }
                }
            }
            self.sg.near = near;
            if pick.is_some() {
                break;
            }
        }
        let Some((i, qi)) = pick else { return };
        let id = self.ids[qi];
        let (px, py) = (self.xs[qi], self.ys[qi]);
        let l = &mut self.lev;
        l.darts[k] = Darter { fish: i as u8, phase: D_TELL, end: tick + t.swarm_tell_ticks, x: l.fx[i], y: l.fy[i], ax: px, ay: py, dir: (1.0, 0.0), travel: 0.0, target: (qi as u32, id) };
        l.dart_mask |= 1u64 << i;
        l.d_next = tick + t.swarm_dart_gap_ticks;
    }

    /// The main school hunts: not locked on a sub, it goes for the nearest one within `swarm_chase_r`.
    fn swarm_hunt(&mut self) {
        let t = tune();
        let tick = self.tick;
        if tick % 10 != 0 {
            return;
        }
        let (ps, pid) = self.lev.pt;
        if tick < self.lev.pursue_until && self.k_valid(ps, pid) {
            return;
        }
        let (x, y) = (self.lev.x, self.lev.y);
        let mut near = std::mem::take(&mut self.sg.near);
        gather(&self.grid, &self.alive, &self.sg.phase, x, y, t.swarm_chase_r, [NONE, NONE], &mut near);
        let q = near.iter().filter(|e| self.sg.phase[e.1 as usize] == 0).min_by(|a, b| a.0.total_cmp(&b.0)).map(|e| e.1 as usize);
        self.sg.near = near;
        if let Some(q) = q {
            let l = &mut self.lev;
            l.pt = (q as u32, self.ids[q]);
            l.locked = true;
            l.lock = (self.xs[q], self.ys[q]);
            l.pursue_until = tick + t.lev_pursuit_min_ticks;
        }
    }

    /// The sub a school is after: the main school's pursuit target, or a splinter's.
    fn school_target(&self, k: usize) -> u32 {
        if k == 0 {
            if self.tick < self.lev.pursue_until { self.lev.pt.0 } else { NONE }
        } else if self.lev.sch[k].on && !self.lev.sch[k].home {
            self.lev.sch[k].target.0
        } else {
            NONE
        }
    }

    /// Split: a school (out hunting, with splits left and 4+ live fish) with a sub within `swarm_split_r` that no school
    /// is after sends its half nearest that sub after it.
    fn swarm_split(&mut self) {
        let t = tune();
        let tick = self.tick;
        if tick < self.lev.split_next || self.lev.wh_mode != 0 {
            return;
        }
        let Some(free) = (1..SCH_MAX).find(|&k| !self.lev.sch[k].on) else { return };
        for sk in 0..SCH_MAX {
            let s = self.lev.sch[sk];
            if (sk > 0 && (!s.on || s.home)) || s.level >= SPLIT_LEVELS {
                continue;
            }
            let m = self.lev.school_mask(sk) & self.lev.fish_alive;
            if m.count_ones() < 4 {
                continue;
            }
            let (cx, cy) = if sk == 0 { self.lev.school_centre() } else { (s.x, s.y) };
            let mut near = std::mem::take(&mut self.sg.near);
            gather(&self.grid, &self.alive, &self.sg.phase, cx, cy, t.swarm_split_r, [NONE, NONE], &mut near);
            let taken: [u32; SCH_MAX] = std::array::from_fn(|k| self.school_target(k));
            let q = near
                .iter()
                .filter(|e| self.sg.phase[e.1 as usize] == 0 && !taken.contains(&e.1))
                .min_by(|a, b| a.0.total_cmp(&b.0))
                .map(|e| e.1 as usize);
            self.sg.near = near;
            let Some(q) = q else { continue };
            // the half of its live fish nearest the sub
            let (px, py) = (self.xs[q], self.ys[q]);
            let mut idx = [0u8; FISH_MAX];
            let mut c = 0;
            for i in 0..self.lev.fish_n() {
                if m & (1u64 << i) != 0 {
                    idx[c] = i as u8;
                    c += 1;
                }
            }
            let l = &mut self.lev;
            idx[..c].sort_unstable_by(|&a, &b| dist2(px, py, l.fx[a as usize], l.fy[a as usize]).total_cmp(&dist2(px, py, l.fx[b as usize], l.fy[b as usize])));
            let (mut mask, mut sx, mut sy) = (0u64, 0.0f32, 0.0f32);
            for &i in &idx[..c / 2] {
                mask |= 1u64 << i;
                sx += l.fx[i as usize];
                sy += l.fy[i as usize];
            }
            let h = c as f32 / 2.0;
            let (sx, sy) = (sx / h.floor().max(1.0), sy / h.floor().max(1.0));
            if sk > 0 {
                l.sch[sk].mask &= !mask;
            }
            l.sch[sk].level += 1;
            let level = l.sch[sk].level;
            l.sch[free] = School {
                on: true,
                mask,
                x: sx,
                y: sy,
                hdg: (py - sy).atan2(px - sx),
                parent: sk as u8,
                end: tick + t.swarm_split_ticks,
                target: (q as u32, self.ids[q]),
                home: false,
                level,
            };
            l.split_next = tick + t.swarm_split_gap_ticks;
            return;
        }
    }

    /// Splinter schools, every tick: chase their sub until `swarm_split_ticks` are up (or the sub is gone), then swim
    /// home and rejoin the school they left (the main school if that one already went home). A school whose fish are
    /// all dead is gone. `recall`: the Swarm is leaving or arriving, so all head home, and at the whirlpool they rejoin
    /// at once.
    fn swarm_schools(&mut self, recall: bool) {
        let t = tune();
        let tick = self.tick;
        let force = self.lev.wh_mode != 0;
        for k in 1..SCH_MAX {
            let mut s = self.lev.sch[k];
            if !s.on {
                continue;
            }
            let p = if s.parent as usize > 0 && self.lev.sch[s.parent as usize].on { s.parent as usize } else { 0 };
            // gone (all dead), at the whirlpool, or stuck on the way home for 10 s: rejoin now
            if s.mask & self.lev.fish_alive == 0 || force || (s.home && tick > s.end + 200) {
                self.school_merge(k, p);
                continue;
            }
            let chase = !recall && !s.home && tick < s.end && self.k_valid(s.target.0, s.target.1);
            if !chase {
                s.home = true;
            }
            let (gx, gy) = if chase {
                (self.xs[s.target.0 as usize], self.ys[s.target.0 as usize])
            } else if p > 0 {
                (self.lev.sch[p].x, self.lev.sch[p].y)
            } else {
                self.lev.school_centre()
            };
            let (dx, dy) = (gx - s.x, gy - s.y);
            let d = dx.hypot(dy);
            if !chase && d <= t.swarm_split_back_speed.max(30.0) {
                self.lev.sch[k] = s;
                self.school_merge(k, p);
                continue;
            }
            let tau = std::f32::consts::TAU;
            let mut dh = (dy.atan2(dx) - s.hdg) % tau;
            if dh > std::f32::consts::PI {
                dh -= tau;
            } else if dh < -std::f32::consts::PI {
                dh += tau;
            }
            let turn = if chase { t.swarm_split_turn } else { t.swarm_split_turn * 2.0 };
            s.hdg = (s.hdg + dh.clamp(-turn, turn)).rem_euclid(tau);
            let v = if chase { t.swarm_split_speed } else { t.swarm_split_back_speed };
            let (sn, cs) = s.hdg.sin_cos();
            let (nx, ny) = (s.x + cs * v, s.y + sn * v);
            if nx > 0.0 && ny > 0.0 && nx < WORLD && ny < WORLD && self.map.allowed_at(nx, ny, 0) {
                s.x = nx;
                s.y = ny;
            } else {
                // rock ahead: veer and try again next tick
                s.hdg = (s.hdg + 0.4).rem_euclid(tau);
            }
            self.lev.sch[k] = s;
        }
    }

    /// Splinter `k` rejoins school `p` (0 the main school).
    fn school_merge(&mut self, k: usize, p: usize) {
        let l = &mut self.lev;
        if p > 0 {
            l.sch[p].mask |= l.sch[k].mask;
        }
        l.sch[k].on = false;
        l.sch[k].mask = 0;
    }

    /// The Swarm's darters, every tick: the tell (it holds still, facing its sub), the dart (straight at where the
    /// sub was when the tell ended, biting the first sub on its path), and the swim back to its place in the school.
    /// `recall`: the school is leaving (or arriving), so tells and darts are dropped and everyone swims home.
    fn swarm_step(&mut self, recall: bool) {
        let t = tune();
        let tick = self.tick;
        self.swarm_schools(recall);
        for k in 0..DART_MAX {
            let mut d = self.lev.darts[k];
            if d.phase == 0 {
                continue;
            }
            let i = d.fish as usize;
            if self.lev.fish_alive & (1u64 << i) == 0 {
                d.phase = 0;
            }
            match d.phase {
                D_TELL => {
                    if recall || !self.k_valid(d.target.0, d.target.1) {
                        d.phase = D_BACK;
                    } else {
                        let q = d.target.0 as usize;
                        (d.ax, d.ay) = (self.xs[q], self.ys[q]);
                        if tick >= d.end {
                            let (dx, dy) = (d.ax - d.x, d.ay - d.y);
                            let dl = (dx * dx + dy * dy).sqrt().max(1e-3);
                            d.dir = (dx / dl, dy / dl);
                            d.travel = 0.0;
                            d.phase = D_DART;
                        }
                    }
                }
                D_DART => {
                    let step = t.swarm_dart_speed.min(t.swarm_dart_range - d.travel);
                    let (ax, ay) = d.dir;
                    let (nx, ny) = (d.x + ax * step, d.y + ay * step);
                    let ok = !recall
                        && step > 0.0
                        && nx >= 0.0
                        && ny >= 0.0
                        && nx < WORLD
                        && ny < WORLD
                        && self.map.allowed_at(nx, ny, 0)
                        && los(&self.map, d.x, d.y, nx, ny);
                    if ok {
                        let reach = t.swarm_fish_r + t.player_radius;
                        let mut near = std::mem::take(&mut self.sg.near);
                        gather(&self.grid, &self.alive, &self.sg.phase, (d.x + nx) * 0.5, (d.y + ny) * 0.5, reach + step * 0.5, [NONE, NONE], &mut near);
                        let mut first: Option<(f32, usize)> = None;
                        for &(_, q) in &near {
                            let qi = q as usize;
                            if self.sg.phase[qi] != 0 {
                                continue;
                            }
                            let (px, py) = (self.xs[qi] - d.x, self.ys[qi] - d.y);
                            let u = (px * ax + py * ay).clamp(0.0, step);
                            if (px - ax * u).hypot(py - ay * u) <= reach && first.is_none_or(|f| u < f.0) {
                                first = Some((u, qi));
                            }
                        }
                        self.sg.near = near;
                        if let Some((u, qi)) = first {
                            d.x += ax * u;
                            d.y += ay * u;
                            (d.ax, d.ay) = (self.xs[qi], self.ys[qi]);
                            d.phase = D_BITE;
                            self.lev.darts[k] = d;
                            self.damage_player(qi, t.swarm_damage * 16, LEV_KILLER, 4);
                            d = self.lev.darts[k];
                        } else {
                            d.x = nx;
                            d.y = ny;
                            d.travel += step;
                        }
                    }
                    if d.phase == D_DART && (!ok || d.travel >= t.swarm_dart_range - 0.01) {
                        d.phase = D_BACK;
                    }
                }
                D_BITE => d.phase = D_BACK,
                D_BACK => {
                    let (sx, sy, _) = self.lev.fish_slot(i, tick);
                    let (dx, dy) = (sx - d.x, sy - d.y);
                    let dl = (dx * dx + dy * dy).sqrt();
                    if dl <= t.swarm_back_speed {
                        d.phase = 0;
                    } else {
                        d.x += dx / dl * t.swarm_back_speed;
                        d.y += dy / dl * t.swarm_back_speed;
                    }
                }
                _ => d.phase = 0,
            }
            if d.phase == 0 {
                self.lev.dart_mask &= !(1u64 << i);
            } else {
                self.lev.fx[i] = d.x;
                self.lev.fy[i] = d.y;
            }
            self.lev.darts[k] = d;
        }
    }

    /// End a Kraken attack (and any hold): back to prowling, the Grab on cooldown.
    fn kraken_release(&mut self) {
        let l = &mut self.lev;
        if l.state >= K_FIRST {
            l.state = 0;
        }
        if l.hold.0 != NONE || l.k_n > 0 {
            l.k_grab_ready = self.tick + tune().kraken_grab_cd_ticks;
        }
        l.hold = (NONE, 0);
        l.k_n = 0;
    }
}

/// The damage-share pool for a hunter at `level`: `lev_xp_steps` level steps, less the last-hit bonus that comes out
/// of the same amount (`pool × (1 + bonus)` = the steps for a solo kill).
pub(super) fn lev_pool(t: &sonar::tune::Tune, level: u8) -> f32 {
    t.lev_xp_steps * super::prog::level_step(t, level) as f32 / (1.0 + t.lev_last_hit_bonus)
}

/// XP a shooter at `level` who dealt `mine` of this spawn's damage would get if it died now (playtest-round-11): their
/// share of `lev_pool`, without the last-hit bonus. At a kill the damage dealt adds up to `hp_max`, so this is what
/// `lev_die` pays.
pub(super) fn lev_potential(t: &sonar::tune::Tune, level: u8, hp_max: u32, mine: u32) -> u16 {
    (lev_pool(t, level) * mine as f32 / hp_max.max(1) as f32).round().min(65535.0) as u16
}
