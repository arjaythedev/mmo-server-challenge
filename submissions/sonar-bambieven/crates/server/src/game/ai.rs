//! AI subs: the brain (docs/requirements/ai-subs.md, D17).
//!
//! A `Brain` plays one sub the way a client would. It never touches the world:
//! everything it knows comes from the frames the server queued for its slot
//! (`feed`): its own TICK_END, STATE records inside its floodlight, its own ECHO /
//! ECHO_TRACK / PING_PASS, NOISE, LEVIATHAN, VITALS, PROGRESS and KIT. The map
//! is public (every client has terrain.txt). What it decides is an `Out`: the
//! same inputs a client sends (MOVE direction, aim, button bits, STAT, PICK).
//!
//! No allocation after construction: contacts, noises and the flow field are
//! fixed arrays.

use sonar::core::core;
use sonar::map::{TerrainMap, FAR};
use sonar::proto::*;
use sonar::rng::SplitMix64;
use sonar::tune::tune;

const TAU: f32 = std::f32::consts::TAU;
pub const MAXC: usize = 20;
/// How far ahead a heading is checked for walls.
const PROBE: f32 = 64.0;
/// Playtest 2026-12-16 (customer pick): after the phase-out a killed sub keeps swimming away from its killer this
/// many more ticks (4 s), then plays normally.
pub const AI_KILLER_FLEE_AFTER: u32 = 80;

// ---------------------------------------------------------------- flow field

/// Distance (in cells) to the Signal Surge over open cells, rebuilt when the
/// hotspot jumps. Public knowledge: the client has the map and the HOTSPOT.
#[derive(Default)]
pub struct Flow {
    dist: Vec<u16>,
    q: Vec<u32>,
    pub hx: f32,
    pub hy: f32,
    pub valid: bool,
}

impl Flow {
    pub fn build(&mut self, map: &TerrainMap, hx: f32, hy: f32, r: f32) {
        let n = map.cells.len();
        if self.dist.len() != n {
            self.dist = vec![FAR; n];
            self.q = vec![0; n];
        }
        self.dist.iter_mut().for_each(|d| *d = FAR);
        let (mut head, mut tail) = (0usize, 0usize);
        let g = map.grid as i64;
        let cs = core().terrain.cell as f32;
        let span = (r / cs).ceil() as i64 + 1;
        let c0 = (hx / cs) as i64;
        let r0 = (hy / cs) as i64;
        for rr in (r0 - span).max(0)..=(r0 + span).min(g - 1) {
            for cc in (c0 - span).max(0)..=(c0 + span).min(g - 1) {
                let cell = (rr * g + cc) as usize;
                let (x, y) = map.centre(cell);
                if (x - hx).powi(2) + (y - hy).powi(2) <= r * r && map.allowed(cell, 0) {
                    self.dist[cell] = 0;
                    self.q[tail] = cell as u32;
                    tail += 1;
                }
            }
        }
        while head < tail {
            let cell = self.q[head] as usize;
            head += 1;
            let d = self.dist[cell];
            for nb in map.neighbours(cell).into_iter().flatten() {
                if self.dist[nb] == FAR && map.allowed(nb, 0) {
                    self.dist[nb] = d + 1;
                    self.q[tail] = nb as u32;
                    tail += 1;
                }
            }
        }
        self.hx = hx;
        self.hy = hy;
        self.valid = tail > 0;
    }

    /// Heading from (x, y) along the field: the farthest cell down the
    /// gradient that has a clear straight line from here.
    pub fn heading(&self, map: &TerrainMap, x: f32, y: f32) -> Option<f32> {
        if !self.valid {
            return None;
        }
        let g = map.grid as i64;
        let mut cell = TerrainMap::cell_of(x, y);
        let mut best = None;
        for step in 0..10 {
            let d = self.dist[cell];
            if d == 0 || d == FAR {
                break;
            }
            let (c, r) = ((cell as i64) % g, (cell as i64) / g);
            let mut nxt = (d, cell);
            for (dc, dr) in [(1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)] {
                let (nc, nr) = (c + dc, r + dr);
                if nc < 0 || nr < 0 || nc >= g || nr >= g {
                    continue;
                }
                if dc != 0 && dr != 0 {
                    // a diagonal needs both orthogonal cells open
                    if self.dist[(r * g + nc) as usize] == FAR || self.dist[(nr * g + c) as usize] == FAR {
                        continue;
                    }
                }
                let ni = (nr * g + nc) as usize;
                if self.dist[ni] < nxt.0 {
                    nxt = (self.dist[ni], ni);
                }
            }
            if nxt.1 == cell {
                break;
            }
            cell = nxt.1;
            let (cx, cy) = map.centre(cell);
            if step == 0 || map.line_clear(x, y, cx, cy, 0) {
                best = Some((cx, cy));
            } else {
                break;
            }
        }
        best.map(|(cx, cy)| (cy - y).atan2(cx - x))
    }
}

// ---------------------------------------------------------------- outputs

/// One tick of client input.
#[derive(Default, Clone, Copy)]
pub struct Out {
    /// MOVE direction (unit; (0,0) = stop)
    pub dir: (f32, f32),
    pub ping: bool,
    /// FIRE aim (u16 heading)
    pub fire: Option<u16>,
    pub stat: Option<u8>,
    pub pick: Option<(u8, u8)>,
    pub q: bool,
    /// SECONDARY aim
    pub e: Option<u16>,
    pub steer: Option<(f32, f32)>,
}

pub fn aim_of(dx: f32, dy: f32) -> u16 {
    ((dy.atan2(dx) / TAU).rem_euclid(1.0) * 65536.0) as u16
}

fn ang_of(a: u16) -> f32 {
    a as f32 * (TAU / 65536.0)
}

fn wrap(a: f32) -> f32 {
    let mut a = a % TAU;
    if a > std::f32::consts::PI {
        a -= TAU;
    } else if a < -std::f32::consts::PI {
        a += TAU;
    }
    a
}

/// Where to aim so a bullet of speed `bs` (per tick) meets a target moving at
/// (vx, vy) per tick: the aim offset from the shooter, and the flight ticks.
pub fn lead(dx: f32, dy: f32, vx: f32, vy: f32, bs: f32) -> (f32, f32, f32) {
    let a = vx * vx + vy * vy - bs * bs;
    let b = 2.0 * (dx * vx + dy * vy);
    let c = dx * dx + dy * dy;
    let mut k = 0.0f32;
    if a.abs() < 1e-4 {
        if b < 0.0 {
            k = -c / b;
        }
    } else {
        let disc = b * b - 4.0 * a * c;
        if disc >= 0.0 {
            let sq = disc.sqrt();
            let (k1, k2) = ((-b - sq) / (2.0 * a), (-b + sq) / (2.0 * a));
            k = match (k1 > 0.0, k2 > 0.0) {
                (true, true) => k1.min(k2),
                (true, false) => k1,
                (false, true) => k2,
                _ => 0.0,
            };
        }
    }
    let k = k.clamp(0.0, 50.0);
    (dx + vx * k, dy + vy * k, k)
}

// ---------------------------------------------------------------- perception

#[derive(Clone, Copy, Default)]
pub struct Contact {
    pub on: bool,
    pub id: u32,
    pub x: f32,
    pub y: f32,
    /// units per tick, from the last two sightings
    pub vx: f32,
    pub vy: f32,
    pub seen: u32,
    pub class: u8,
    /// STATE flags (phantom / protected), 0 for a contact known only from echoes
    pub flags: u8,
    /// hits this sub landed (decays after 100 quiet ticks)
    pub hits: u8,
    pub hit_at: u32,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Mode {
    Roam,
    Hunt,
    Retreat,
}

/// Personality and everything the sub remembers. Public fields are read by tests.
pub struct Brain {
    rng: SplitMix64,
    // ---- personality (fixed at birth)
    /// chance to take a fight between equals
    aggr: f32,
    engage_hp: f32,
    retreat_at: f32,
    patience: u32,
    pref_range: f32,
    raid_bias: f32,
    curious: f32,
    skill: f32,
    /// chance to sidestep a torpedo it sees coming (decided once per torpedo)
    dodge_p: f32,
    /// how far outside the bite reach it starts to run (some misjudge)
    lev_margin: f32,
    stat_pref: [u8; 5],
    class_want: u8,
    spec_want: u8,
    /// forced build (tourney): (stat, points) spent first, in order
    build: [(u8, u8); 3],
    // ---- own state, all from frames
    pub id: u32,
    pub now: u32,
    rx: u32,
    pub x: f32,
    pub y: f32,
    pub hp: f32,
    pub hp_max: f32,
    pub phase: u8,
    charge: u16,
    full: u16,
    fire_ready_at: u32,
    pub level: u8,
    pub points: u8,
    pub stats: [u8; 7],
    pub class: u8,
    pub spec: u8,
    q_ready_at: u32,
    e_ready_at: u32,
    e_count: u8,
    /// hotspot as last announced
    pub hx: f32,
    pub hy: f32,
    pub hr: f32,
    hot_seen: u32,
    hot_rolled: u32,
    // ---- contacts and sounds
    pub c: [Contact; MAXC],
    /// the nearest torpedo seen in the floodlight: x, y, heading, tick, distance squared
    tor: (f32, f32, f32, u32, f32),
    /// id of the nearest torpedo seen, and the dodge decision for it
    tor_id: u16,
    dodge_id: u16,
    dodge_yes: bool,
    lev_x: f32,
    lev_y: f32,
    lev_head: f32,
    lev_state: u8,
    lev_seen: u32,
    pub lev_known: bool,
    lev_noise_t: u32,
    lev_noise_ang: f32,
    noise_t: u32,
    noise_ang: f32,
    noise_int: u8,
    pass_t: u32,
    pass_ang: f32,
    pass_revealed: bool,
    // ---- decisions
    pub mode: Mode,
    tgt: u32,
    /// recent fight-or-not decisions: (id, valid until, engage)
    dec: [(u32, u32, bool); 6],
    chase: u32,
    ignore_id: u32,
    ignore_until: u32,
    retreat_since: u32,
    last_hurt: u32,
    unseen_hurts: u8,
    /// the sub that last killed us, where we last saw it, and the tick we stop fleeing it
    killer: u32,
    killer_at: (f32, f32),
    flee_until: u32,
    raider: bool,
    wander_ang: f32,
    wander_at: u32,
    /// the sub's own patch of the map (picked at spawn from the public map); explore drifts around it
    home: (f32, f32),
    turn: f32,
    strafe: f32,
    strafe_at: u32,
    next_ping_at: u32,
    guided_until: u32,
    pos_mark: (f32, f32),
    pos_mark_at: u32,
    unstick_until: u32,
    unstick_ang: f32,
    last_dir: (f32, f32),
    last_move_at: u32,
    att_sec: u32,
    att_n: u32,
    /// picked to leave: no shooting, pinging, swim away from everyone
    pub retiring: bool,
    /// tourney only: play the class kit competently (see `sharp_*`); the live server never sets it
    pub sharp: bool,
    /// Silent Run (state 1 of the Q slot) lasts until this tick
    q_until: u32,
    /// decoys / mines the kit allows at once
    e_max: u8,
    /// last buoy dropped (x, y) and the 100 map cells (1000 units) the sub has been through or scanned
    buoy_at: (f32, f32),
    vis: u128,
    /// last mine laid (x, y, tick)
    mine_at: (f32, f32, u32),
    /// Ghost Ambush as the KIT frame says (armed, is a Ghost); first tick of the current hold; last trap mark (id, tick); last bait decoy
    amb_armed: bool,
    amb_ghost: bool,
    hold_start: u32,
    mark: (u32, u32),
    bait_at: (f32, f32),
    // ---- read by the population code and by the report
    pub last_fire: u32,
    pub last_hit_given: u32,
    pub last_hurt_seen: u32,
    pub seq: u32,
    pub n_fires: u32,
    pub n_pings: u32,
    pub n_hits: u32,
    pub n_q: u32,
    pub n_e: u32,
    pub n_picks: u32,
    pub n_lev_hits: u32,
    pub n_deaths: u32,
    /// deaths while roaming / hunting / retreating
    pub death_mode: [u32; 3],
    pub n_lev_deaths: u32,
    pub n_retreats: u32,
}

impl Brain {
    pub fn new(seed: u64) -> Brain {
        let mut rng = SplitMix64(seed ^ 0x5EED_A15B);
        let mut f = |lo: f32, hi: f32| lo + (hi - lo) * rng.f64() as f32;
        let aggr = f(0.1, 0.35);
        let engage_hp = f(0.5, 0.7);
        let retreat_at = f(tune().ai_retreat_lo, tune().ai_retreat_hi);
        let pref_range = f(150.0, 260.0);
        let raid_bias = f(tune().ai_raid_lo, tune().ai_raid_hi);
        let curious = f(0.0, 0.6);
        let skill = f(tune().ai_skill_lo, tune().ai_skill_hi);
        let dodge_p = f(tune().ai_dodge_lo, tune().ai_dodge_hi);
        let lev_margin = f(-25.0, 40.0);
        let patience = 200 + (rng.f64() * 300.0) as u32;
        // stat archetypes: fighter, scout, tank, stealth
        let arch = rng.below(4) as usize;
        // the five offered perks only: no 3 Ping Range or 5 Hearing (playtest-round-13)
        let mut stat_pref = [[2, 0, 1, 4, 6], [4, 2, 0, 1, 6], [0, 1, 2, 6, 4], [6, 2, 4, 0, 1]][arch];
        for _ in 0..2 {
            let i = rng.below(6) as usize % 4; // same draws as before: the rest of the AI stream is unchanged
            stat_pref.swap(i, i + 1);
        }
        let class_want = if rng.f64() < 0.25 { 1 + rng.below(4) as u8 } else { [3, 1, 4, 2][arch] };
        let spec_want = 1 + rng.below(2) as u8;
        let wander_ang = (rng.f64() as f32) * TAU;
        Brain {
            rng,
            aggr,
            engage_hp,
            retreat_at,
            patience,
            pref_range,
            raid_bias,
            curious,
            skill,
            dodge_p,
            lev_margin,
            stat_pref,
            class_want,
            spec_want,
            build: [(0, 0); 3],
            id: 0,
            now: 0,
            rx: 0,
            x: 0.0,
            y: 0.0,
            hp: 100.0,
            hp_max: 100.0,
            phase: 0,
            charge: 0,
            full: 100,
            fire_ready_at: 0,
            level: 1,
            points: 0,
            stats: [0; 7],
            class: 0,
            spec: 0,
            q_ready_at: 0,
            e_ready_at: 0,
            e_count: 0,
            hx: -1.0e9,
            hy: -1.0e9,
            hr: 200.0,
            hot_seen: 0,
            hot_rolled: 0,
            c: [Contact::default(); MAXC],
            tor: (0.0, 0.0, 0.0, 0, 0.0),
            tor_id: 0,
            dodge_id: 0,
            dodge_yes: false,
            lev_x: 0.0,
            lev_y: 0.0,
            lev_head: 0.0,
            lev_state: 0,
            lev_seen: 0,
            lev_known: false,
            lev_noise_t: 0,
            lev_noise_ang: 0.0,
            noise_t: 0,
            noise_ang: 0.0,
            noise_int: 0,
            pass_t: 0,
            pass_ang: 0.0,
            pass_revealed: false,
            mode: Mode::Roam,
            tgt: 0,
            dec: [(0, 0, false); 6],
            chase: 0,
            ignore_id: 0,
            ignore_until: 0,
            retreat_since: 0,
            last_hurt: 0,
            unseen_hurts: 0,
            killer: 0,
            killer_at: (0.0, 0.0),
            flee_until: 0,
            raider: false,
            wander_ang,
            wander_at: 0,
            home: (5000.0, 5000.0),
            turn: 1.0,
            strafe: 1.0,
            strafe_at: 0,
            next_ping_at: 0,
            guided_until: 0,
            pos_mark: (0.0, 0.0),
            pos_mark_at: 0,
            unstick_until: 0,
            unstick_ang: 0.0,
            last_dir: (0.0, 0.0),
            last_move_at: 0,
            att_sec: 0,
            att_n: 0,
            retiring: false,
            sharp: false,
            q_until: 0,
            e_max: 0,
            buoy_at: (-1.0e9, -1.0e9),
            vis: 0,
            mine_at: (-1.0e9, -1.0e9, 0),
            amb_armed: false,
            amb_ghost: false,
            hold_start: 0,
            mark: (0, 0),
            bait_at: (-1.0e9, -1.0e9),
            last_fire: 0,
            last_hit_given: 0,
            last_hurt_seen: 0,
            seq: 0,
            n_fires: 0,
            n_pings: 0,
            n_hits: 0,
            n_q: 0,
            n_e: 0,
            n_picks: 0,
            n_lev_hits: 0,
            n_deaths: 0,
            death_mode: [0; 3],
            n_lev_deaths: 0,
            n_retreats: 0,
        }
    }

    fn rnd(&mut self) -> f32 {
        self.rng.f64() as f32
    }

    // ------------------------------------------------------------ frames in

    /// Parse the frames the server queued for this sub since last tick.
    /// `rx` is the tick those frames were made in.
    pub fn feed(&mut self, buf: &[u8], rx: u32) {
        self.rx = rx;
        let _ = for_each_frame(buf, |op, p| {
            let _ = self.frame(op, &mut Rd::new(p));
            true
        });
    }

    fn frame(&mut self, op: u8, r: &mut Rd) -> Option<()> {
        match op {
            S_WELCOME => {
                self.id = r.u32()?;
                r.u32()?;
                self.x = r.f32()?;
                self.y = r.f32()?;
            }
            S_HOTSPOT => {
                r.u32()?;
                self.hx = r.f32()?;
                self.hy = r.f32()?;
                self.hr = r.f32()?;
                self.hot_seen += 1;
            }
            S_STATE => {
                r.u32()?;
                let n = r.u16()?;
                let lr = tune().floodlight + 0.5;
                let lr2 = lr * lr;
                for _ in 0..n {
                    let (id, x, y, fl) = (r.u32()?, r.f32()?, r.f32()?, r.u8()?);
                    if id != self.id && (x - self.x).powi(2) + (y - self.y).powi(2) <= lr2 {
                        self.upsert(id, x, y, fl, true);
                    }
                }
            }
            S_TICK_END => {
                r.u32()?;
                r.u32()?;
                self.x = r.f32()?;
                self.y = r.f32()?;
            }
            X_VITALS => {
                r.u32()?;
                let hp = r.u16()? as f32;
                self.phase = r.u8()?;
                r.u16()?;
                self.charge = r.u8()? as u16;
                let cd = r.u8()? as u32;
                self.fire_ready_at = self.rx + 1 + cd;
                if hp < self.hp - 0.5 {
                    self.last_hurt = self.rx;
                    self.last_hurt_seen = self.rx;
                    if !self.enemy_near(self.rx, 320.0) {
                        self.unseen_hurts = self.unseen_hurts.saturating_add(1);
                    }
                }
                self.hp = hp;
            }
            X_PROGRESS => {
                self.level = r.u8()?;
                self.points = r.u8()?;
                for s in self.stats.iter_mut() {
                    *s = r.u8()?;
                }
                self.class = r.u8()?;
                self.spec = r.u8()?;
                self.hp_max = r.u16()? as f32;
                self.full = r.u16()?;
            }
            X_KIT => {
                let qs = r.u8()?;
                let qt = r.u16()? as u32;
                self.e_count = r.u8()?;
                self.e_max = r.u8()?;
                let ecd = r.u16()? as u32;
                if let Some(a) = r.u8() {
                    self.amb_armed = a & 1 != 0;
                    self.amb_ghost = a & 2 != 0;
                }
                if qs == 1 {
                    self.q_until = self.rx + 1 + qt;
                }
                if qs == 2 {
                    self.q_ready_at = self.rx + 1 + qt;
                } else if qs == 0 {
                    self.q_ready_at = 0;
                }
                self.e_ready_at = self.rx + 1 + ecd;
            }
            X_ECHO => {
                r.u16()?;
                let kind = r.u8()?;
                let id = r.u32()?;
                let (x, y) = (r.f32()?, r.f32()?);
                match kind {
                    0 => {
                        r.str()?;
                        let cb = r.u8()?;
                        self.upsert(id, x, y, ((cb & 7) << 2) | (cb & 0xC0), false);
                    }
                    2 => self.see_lev(x, y, None),
                    _ => {}
                }
            }
            X_MARK => {
                // owner-only mark (a Corvette's dart, a Mimic's trap): only sharp play uses it
                let id = r.u32()?;
                let (x, y) = (r.f32()?, r.f32()?);
                if self.sharp {
                    self.upsert(id, x, y, 0, false);
                    self.mark = (id, self.rx);
                }
            }
            X_ECHO_TRACK => {
                let id = r.u32()?;
                let (x, y) = (r.f32()?, r.f32()?);
                r.u16()?;
                let cb = r.u8()?;
                self.upsert(id, x, y, ((cb & 7) << 2) | (cb & 0xC0), false);
            }
            X_NOISE => {
                let ty = r.u8()?;
                let ang = ang_of(r.u16()?);
                let int = r.u8()?;
                if ty >= 2 {
                    self.lev_noise_t = self.rx;
                    self.lev_noise_ang = ang;
                } else if ty == 1 {
                    self.noise_t = self.rx;
                    self.noise_ang = ang;
                    self.noise_int = int;
                }
            }
            X_PING_PASS => {
                r.u16()?;
                self.pass_ang = ang_of(r.u16()?);
                r.u8()?;
                self.pass_revealed = r.u8()? & 1 != 0;
                self.pass_t = self.rx;
            }
            X_LEVIATHAN => {
                let st = r.u8()?;
                let (x, y) = (r.f32()?, r.f32()?);
                let head = ang_of(r.u16()?);
                self.lev_state = st;
                self.see_lev(x, y, Some(head));
            }
            X_TORPEDOES => {
                for _ in 0..r.u8()? {
                    let tid = r.u16()?;
                    let (x, y) = (r.f32()?, r.f32()?);
                    let hd = ang_of(r.u16()?);
                    r.u8()?;
                    let d2 = (x - self.x).powi(2) + (y - self.y).powi(2);
                    if self.tor.3 != self.rx || d2 < self.tor.4 {
                        self.tor = (x, y, hd, self.rx, d2);
                        self.tor_id = tid;
                    }
                }
            }
            X_LEV_HIT => self.n_lev_hits += 1,
            X_LEV_EVENT => {
                let ev = r.u8()?;
                let (x, y) = (r.f32()?, r.f32()?);
                if ev == 1 || ev == 2 {
                    self.lev_known = false;
                } else {
                    self.see_lev(x, y, None);
                }
            }
            X_SHOT_END => {
                r.u16()?;
                let reason = r.u8()?;
                if reason == 2 {
                    self.n_hits += 1;
                    self.last_hit_given = self.rx;
                    let (t, now) = (self.tgt, self.rx);
                    if let Some(c) = self.c.iter_mut().find(|c| c.on && c.id == t) {
                        c.hits = c.hits.saturating_add(1);
                        c.hit_at = now;
                    }
                }
            }
            X_XP => {
                if r.u8()? == 1 {
                    self.tgt = 0;
                }
            }
            X_DIED => {
                self.n_deaths += 1;
                self.death_mode[self.mode as usize] += 1;
                r.u32()?;
                let kid = r.u32()?;
                if kid == LEV_ID {
                    self.n_lev_deaths += 1;
                }
                // flee a sub that killed us (not a creature, and only one we have seen)
                self.flee_until = 0;
                if kid != 0 && kid != LEV_ID {
                    if let Some(c) = self.c.iter().find(|c| c.on && c.id == kid) {
                        self.killer = kid;
                        self.killer_at = (c.x, c.y);
                        self.flee_until = self.rx + tune().phantom_ticks + AI_KILLER_FLEE_AFTER;
                    }
                }
                self.tgt = 0;
                self.mode = Mode::Roam;
                self.unseen_hurts = 0;
            }
            _ => {}
        }
        Some(())
    }

    fn see_lev(&mut self, x: f32, y: f32, head: Option<f32>) {
        self.lev_x = x;
        self.lev_y = y;
        if let Some(h) = head {
            self.lev_head = h;
        }
        self.lev_seen = self.rx;
        self.lev_known = true;
    }

    fn upsert(&mut self, id: u32, x: f32, y: f32, flags: u8, from_state: bool) {
        let t = self.rx;
        let mut at = MAXC;
        let mut oldest = (u32::MAX, 0);
        for (i, c) in self.c.iter().enumerate() {
            if c.on && c.id == id {
                at = i;
                break;
            }
            let s = if c.on { c.seen } else { 0 };
            if s < oldest.0 {
                oldest = (s, i);
            }
        }
        if at == MAXC {
            self.c[oldest.1] = Contact { on: true, id, x, y, seen: t, class: super::prog::decode_class(flags).0, flags: if from_state { flags } else { 0 }, ..Default::default() };
            return;
        }
        let c = &mut self.c[at];
        if t > c.seen {
            let dt = (t - c.seen) as f32;
            if dt <= 8.0 {
                let (nx, ny) = ((x - c.x) / dt, (y - c.y) / dt);
                c.vx = (0.5 * c.vx + 0.5 * nx).clamp(-5.0, 5.0);
                c.vy = (0.5 * c.vy + 0.5 * ny).clamp(-5.0, 5.0);
            } else {
                c.vx = 0.0;
                c.vy = 0.0;
            }
            c.x = x;
            c.y = y;
            c.seen = t;
        }
        let cls = super::prog::decode_class(flags).0;
        if from_state {
            c.flags = flags;
            c.class = cls;
        } else if cls != 0 {
            c.class = cls;
        }
    }

    fn enemy_near(&self, now: u32, r: f32) -> bool {
        self.c.iter().any(|c| c.on && now.wrapping_sub(c.seen) <= 40 && (c.x - self.x).powi(2) + (c.y - self.y).powi(2) <= r * r)
    }

    // ------------------------------------------------------------ helpers

    fn hp_frac(&self) -> f32 {
        (self.hp / self.hp_max.max(1.0)).clamp(0.0, 1.0)
    }

    fn surge(&self) -> bool {
        (self.x - self.hx).powi(2) + (self.y - self.hy).powi(2) <= self.hr * self.hr
    }

    fn dist(&self, x: f32, y: f32) -> f32 {
        ((x - self.x).powi(2) + (y - self.y).powi(2)).sqrt()
    }

    /// One of the 8 PING/FIRE/STAT/... attempts a second the server accepts.
    fn gate(&mut self) -> bool {
        let sec = self.now / 20;
        if self.att_sec != sec {
            self.att_sec = sec;
            self.att_n = 0;
        }
        if self.att_n >= 7 {
            return false;
        }
        self.att_n += 1;
        true
    }

    fn clear_dir(&self, map: &TerrainMap, a: f32) -> bool {
        map.line_clear(self.x, self.y, self.x + a.cos() * PROBE, self.y + a.sin() * PROBE, 0)
    }

    /// The heading closest to `want` that has no wall within a few steps.
    fn steer(&mut self, map: &TerrainMap, want: f32) -> f32 {
        const OFFS: [f32; 11] = [0.0, 0.35, -0.35, 0.7, -0.7, 1.1, -1.1, 1.6, -1.6, 2.3, -2.3];
        for o in OFFS {
            let a = want + o * self.turn;
            if self.clear_dir(map, a) {
                return a;
            }
        }
        want + std::f32::consts::PI
    }

    fn fresh(&self, c: &Contact, age: u32) -> bool {
        c.on && self.now.wrapping_sub(c.seen) <= age
    }

    fn est_enemy_hp(&self, c: &Contact) -> f32 {
        let base = match c.class {
            2 => 85.0,
            3 => 70.0,
            4 => 140.0,
            _ => 100.0,
        };
        let hits = if self.now.wrapping_sub(c.hit_at) > 100 { 0 } else { c.hits };
        (base - 35.0 * hits as f32).max(10.0)
    }

    /// Enemy contacts seen in the last `age` ticks within `r`.
    fn count_near(&self, age: u32, r: f32) -> usize {
        self.c.iter().filter(|c| self.fresh(c, age) && self.dist(c.x, c.y) <= r).count()
    }

    /// Is this a fight worth taking? Decided once per target for a while:
    /// a clear edge (more HP than it is thought to have, or a class against a
    /// classless sub) is taken nearly always, a fair fight only by the bold,
    /// a bad one almost never. Fighting back when shot is always allowed.
    fn engage_ok(&mut self, c: &Contact) -> bool {
        if c.flags & (F_PHANTOM | F_PROTECTED) != 0 {
            return false;
        }
        let hf = self.hp_frac();
        let now = self.now;
        let defending = now.wrapping_sub(self.last_hurt) < 60 && self.dist(c.x, c.y) < 300.0;
        if defending {
            return hf >= self.retreat_at + 0.1;
        }
        // follow up on a target already hit: finish the duel while healthy enough
        let wounded = c.hits > 0 && now.wrapping_sub(c.hit_at) <= 100;
        if wounded && hf >= self.retreat_at + 0.1 && self.count_near(40, 400.0) < 2 {
            return true;
        }
        if hf < self.engage_hp {
            return false;
        }
        // outnumbered: more than one enemy about, only take the fight at full health
        if self.count_near(40, 400.0) >= 2 && hf <= 0.9 {
            return false;
        }
        let mut at = 0;
        let mut found = false;
        for (i, d) in self.dec.iter().enumerate() {
            if d.0 == c.id && now < d.1 {
                return d.2;
            }
            if d.1 < self.dec[at].1 {
                at = i;
            }
            found |= d.0 == c.id;
        }
        let _ = found;
        let est_level = if c.class == 0 { 3 } else { 8 };
        let adv = self.hp - self.est_enemy_hp(c);
        let p = if adv >= 15.0 || self.level > est_level + 1 {
            0.8
        } else if adv <= -15.0 && self.level <= est_level {
            0.03
        } else if self.count_near(100, 700.0) <= 1 {
            // a fair duel with nobody else around: duels are welcome
            self.aggr.max(tune().ai_duel_p)
        } else {
            self.aggr
        };
        let ok = self.rnd() < p;
        self.dec[at] = (c.id, now + 400, ok);
        ok
    }

    // ------------------------------------------------------------ think

    /// One tick: update the plan and fill `o` with this tick's input.
    pub fn set_home(&mut self, x: f32, y: f32) {
        self.home = (x, y);
    }

    /// Two or more other subs in sight (floodlight or recent echoes) close by: the way out of the
    /// crowd, unless this sub is raiding the Surge or hunting a weak target.
    pub(super) fn crowd_away(&self) -> Option<f32> {
        let t = tune();
        let (mut n, mut cx, mut cy) = (0usize, 0.0f32, 0.0f32);
        for c in self.c.iter() {
            if self.fresh(c, 60) && c.flags & F_PHANTOM == 0 && self.dist(c.x, c.y) <= t.ai_crowd_r {
                n += 1;
                cx += c.x;
                cy += c.y;
            }
        }
        if n < t.ai_crowd_n {
            return None;
        }
        if self.raider && self.hx > -1.0e8 && self.dist(self.hx, self.hy) <= self.hr + 60.0 {
            return None;
        }
        if self.mode == Mode::Hunt {
            if let Some(c) = self.c.iter().find(|c| c.on && c.id == self.tgt) {
                let base = self.est_enemy_hp(&Contact { hits: 0, ..*c });
                if self.est_enemy_hp(c) < t.ai_weak_hp * base {
                    return None;
                }
            }
        }
        let k = 1.0 / n as f32;
        Some((self.y - cy * k).atan2(self.x - cx * k))
    }

    pub fn think(&mut self, now: u32, map: &TerrainMap, flow: &Flow, o: &mut Out) {
        *o = Out::default();
        self.now = now;
        if self.hot_rolled != self.hot_seen {
            // a new hotspot: decide again whether to go
            self.hot_rolled = self.hot_seen;
            self.raider = self.rnd() < self.raid_bias;
        }
        // mirrors a client keeps between VITALS
        let full = self.full.max(1);
        if self.charge < full {
            self.charge = (self.charge + 1).min(full);
        }
        for c in self.c.iter_mut() {
            if c.on && now.wrapping_sub(c.seen) > 400 {
                c.on = false;
            }
        }
        if self.pos_mark_at == 0 || now - self.pos_mark_at >= 20 {
            let moved = (self.x - self.pos_mark.0).hypot(self.y - self.pos_mark.1);
            if self.pos_mark_at != 0 && moved < 12.0 && self.last_dir != (0.0, 0.0) && now - self.last_move_at <= 2 {
                self.unstick_until = now + 30;
                self.unstick_ang = self.rnd() * TAU;
            }
            self.pos_mark = (self.x, self.y);
            self.pos_mark_at = now;
        }
        let alive = self.phase != 1;
        self.update_mode(alive);
        self.progression(o, alive);

        let lev_flee = self.lev_flee(alive);
        let mut want = match self.mode {
            Mode::Retreat => self.do_retreat(map, o, alive),
            Mode::Hunt => self.do_hunt(map, o, alive),
            Mode::Roam => self.do_roam(map, flow, o, alive),
        };
        if self.sharp && alive && !self.retiring {
            self.sharp_tick(o);
        }
        if alive && !self.retiring && self.mode != Mode::Retreat {
            if let Some(a) = self.crowd_away() {
                want = Some(a);
            }
        }
        let killer_flee = self.killer_flee();
        if let Some(a) = lev_flee {
            want = Some(a);
        } else if let Some(a) = killer_flee {
            want = Some(a);
        } else if let Some(a) = self.dodge(alive) {
            // not every sub sees every torpedo in time: one roll per torpedo
            if self.dodge_id != self.tor_id {
                self.dodge_id = self.tor_id;
                self.dodge_yes = self.rnd() < self.dodge_p;
            }
            if self.dodge_yes {
                want = Some(a);
            }
        }
        if self.retiring {
            *o = Out::default();
            // open water: away from the nearest sub in sight, else carry on
            let mut near: Option<(f32, f32, f32)> = None;
            for c in self.c.iter() {
                if self.fresh(c, 60) {
                    let d = self.dist(c.x, c.y);
                    if near.is_none_or(|n| d < n.2) {
                        near = Some((c.x, c.y, d));
                    }
                }
            }
            want = Some(match near {
                Some((tx, ty, _)) => (self.y - ty).atan2(self.x - tx),
                None => self.wander_ang,
            });
        }
        if now < self.unstick_until && lev_flee.is_none() {
            want = Some(self.unstick_ang);
        }
        o.dir = match want {
            Some(a) => {
                let a = self.steer(map, a);
                if self.mode == Mode::Roam {
                    self.wander_ang = a;
                }
                (a.cos(), a.sin())
            }
            None => (0.0, 0.0),
        };
        if o.dir != (0.0, 0.0) {
            self.last_move_at = now;
        }
        self.last_dir = o.dir;
    }

    fn update_mode(&mut self, alive: bool) {
        let now = self.now;
        let hf = self.hp_frac();
        if !alive {
            self.mode = Mode::Roam;
            self.tgt = 0;
            return;
        }
        if self.mode == Mode::Retreat {
            let calm = now.wrapping_sub(self.last_hurt) > 40 && !self.enemy_near(now, 300.0);
            if (hf >= 0.8 && calm) || now.wrapping_sub(self.retreat_since) > 400 {
                self.mode = Mode::Roam;
                self.unseen_hurts = 0;
            } else {
                return;
            }
        }
        let outnumbered = self.count_near(40, 320.0) >= 2 && hf < 0.7;
        let blind = self.unseen_hurts >= 2 && hf < 0.6;
        let shot_at = now.wrapping_sub(self.last_hurt) < 60 && hf < self.retreat_at + 0.1;
        if hf < self.retreat_at || outnumbered || blind || shot_at {
            self.mode = Mode::Retreat;
            self.retreat_since = now;
            self.tgt = 0;
            self.n_retreats += 1;
            return;
        }
        if self.unseen_hurts > 0 && now.wrapping_sub(self.last_hurt) > 100 {
            self.unseen_hurts = 0;
        }
        // keep the target while it is worth it, else look for one
        let mut best: Option<(f32, u32)> = None;
        let cur = self.tgt;
        // a trap mark is an armed shot waiting: turn on whoever tripped it
        if self.sharp && self.class == 2 && self.spec == 2 && now.wrapping_sub(self.mark.1) <= 30 {
            let m = self.mark.0;
            if self.c.iter().any(|c| c.on && c.id == m && now.wrapping_sub(c.seen) <= 30) {
                best = Some((-1.0e9, m));
            }
        }
        for i in 0..MAXC {
            let c = self.c[i];
            if !self.fresh(&c, 100) || (c.id == self.ignore_id && now < self.ignore_until) || !self.engage_ok(&c) {
                continue;
            }
            let d = self.dist(c.x, c.y);
            // sharp Corvette: chases what its buoys and pings found, farther out
            if d > tune().ai_hunt_r * if self.sharp && self.class == 1 { 1.4 } else { 1.0 } {
                continue;
            }
            let age = now.wrapping_sub(c.seen) as f32;
            let score = d + age * 3.0 - if c.id == cur { 150.0 } else { 0.0 };
            if best.is_none_or(|b| score < b.0) {
                best = Some((score, c.id));
            }
        }
        match best {
            Some((_, id)) => {
                if id != self.tgt {
                    self.tgt = id;
                    self.chase = 0;
                    // reaction time: a new target is not shot at the instant it is spotted
                    let react = tune().ai_react_lo + (self.rnd() * (tune().ai_react_hi - tune().ai_react_lo) as f32) as u32;
                    self.fire_ready_at = self.fire_ready_at.max(self.now + react);
                }
                self.mode = Mode::Hunt;
            }
            None => {
                self.tgt = 0;
                self.mode = Mode::Roam;
            }
        }
    }

    /// Tourney: fix the class, spec and/or stat build this sub always picks.
    pub fn force(&mut self, class: Option<u8>, spec: Option<u8>, build: Option<[(u8, u8); 3]>) {
        self.class_want = class.unwrap_or(self.class_want);
        self.spec_want = spec.unwrap_or(self.spec_want);
        self.build = build.unwrap_or(self.build);
    }

    /// Tourney start level: the class, spec and stat points (those earned by `level`, spent the
    /// way `progression` would) this sub takes at once.
    pub fn start_kit(&self, level: u8) -> (u8, u8, [u8; 7]) {
        let mut st = [0u8; 7];
        for _ in 0..super::prog::points_by(sonar::tune::tune(), level) {
            let forced = self.build.iter().find(|&&(s, n)| st[s as usize] < n).map(|b| b.0);
            match forced.or_else(|| self.stat_pref.iter().copied().find(|&s| st[s as usize] < 5)) {
                Some(s) => st[s as usize] += 1,
                None => break,
            }
        }
        (self.class_want, self.spec_want, st)
    }

    fn progression(&mut self, o: &mut Out, alive: bool) {
        if self.now % 3 != 0 {
            return;
        }
        if self.level >= 5 && self.class == 0 && alive && self.gate() {
            o.pick = Some((0, self.class_want));
            self.n_picks += 1;
        } else if self.level >= 12 && self.class != 0 && self.spec == 0 && self.gate() {
            o.pick = Some((1, self.spec_want));
            self.n_picks += 1;
        } else if self.points > 0 {
            let forced = self.build.iter().find(|&&(s, n)| self.stats[s as usize] < n).map(|b| b.0);
            if let Some(s) = forced.or_else(|| self.stat_pref.iter().copied().find(|&s| self.stats[s as usize] < 5)) {
                if self.gate() {
                    o.stat = Some(s);
                    self.points -= 1;
                    self.stats[s as usize] += 1;
                }
            }
        }
    }

    /// Sidestep a torpedo that the floodlight shows coming at us.
    fn dodge(&self, alive: bool) -> Option<f32> {
        let (x, y, hd, t, d2) = self.tor;
        if !alive || self.now.wrapping_sub(t) > 2 || d2 > 170.0 * 170.0 {
            return None;
        }
        let (dx, dy) = (self.x - x, self.y - y);
        let d = d2.sqrt().max(1.0);
        let along = (dx * hd.cos() + dy * hd.sin()) / d;
        if along < 0.85 {
            return None; // not aimed at us
        }
        let cross = hd.cos() * dy - hd.sin() * dx;
        Some(hd + if cross >= 0.0 { 1.4 } else { -1.4 })
    }

    /// Run from the Leviathan's bite: inside its lunge reach, or in a wind-up.
    /// Away from the sub that killed us, through the phase-out and `AI_KILLER_FLEE_AFTER` ticks more (playtest
    /// 2026-12-16), tracking it while we can see it and running from where it was last seen when we can't.
    pub(super) fn killer_flee(&mut self) -> Option<f32> {
        if self.now >= self.flee_until {
            return None;
        }
        if let Some(c) = self.c.iter().find(|c| c.on && c.id == self.killer) {
            self.killer_at = (c.x, c.y);
        }
        let (kx, ky) = self.killer_at;
        Some((self.y - ky).atan2(self.x - kx))
    }

    fn lev_flee(&mut self, alive: bool) -> Option<f32> {
        if !alive || !self.lev_known || self.now.wrapping_sub(self.lev_seen) > 6 {
            return None;
        }
        let t = tune();
        let d = self.dist(self.lev_x, self.lev_y);
        let reach = t.lev_bite_range + t.lev_lunge + self.lev_margin;
        let windup = self.lev_state == 1;
        if d < reach || (windup && d < reach + 50.0) {
            let away = (self.y - self.lev_y).atan2(self.x - self.lev_x);
            // sidestep the cone when it is winding up on us
            let side = if windup { wrap(away - self.lev_head).signum() * 0.5 } else { 0.0 };
            return Some(away + side);
        }
        None
    }

    // ------------------------------------------------------------ retreat

    fn do_retreat(&mut self, map: &TerrainMap, o: &mut Out, alive: bool) -> Option<f32> {
        let now = self.now;
        // who are we running from: nearest fresh contact, else the last sound
        let mut th: Option<(f32, f32, f32)> = None;
        for c in self.c.iter() {
            if self.fresh(c, 60) {
                let d = self.dist(c.x, c.y);
                if th.is_none_or(|t| d < t.2) {
                    th = Some((c.x, c.y, d));
                }
            }
        }
        let away = if let Some((tx, ty, _)) = th {
            (self.y - ty).atan2(self.x - tx)
        } else if now.wrapping_sub(self.noise_t) < 60 {
            self.noise_ang + std::f32::consts::PI
        } else if now.wrapping_sub(self.pass_t) < 60 {
            self.pass_ang + std::f32::consts::PI
        } else {
            self.wander_ang
        };
        let hunted = th.is_some_and(|t| t.2 < 450.0) || now.wrapping_sub(self.last_hurt) < 60;
        if alive && hunted {
            self.escape_kit(o, th);
        }
        if !hunted {
            // out of sight and quiet: rest and regenerate
            return None;
        }
        // jink so a leading shot misses
        if now >= self.strafe_at {
            self.strafe = if self.rnd() < 0.5 { 1.0 } else { -1.0 };
            self.strafe_at = now + 6 + (self.rnd() * 8.0) as u32;
        }
        let away = away + self.strafe * 0.55;
        // among the clear headings, the one most away, preferring cover
        let mut best = (f32::MIN, away);
        for k in 0..12 {
            let a = away + (k as f32) * (TAU / 12.0);
            if !self.clear_dir(map, a) {
                continue;
            }
            let mut s = wrap(a - away).cos();
            if let Some((tx, ty, _)) = th {
                if !map.line_clear(tx, ty, self.x + a.cos() * 100.0, self.y + a.sin() * 100.0, 0) {
                    s += 0.6;
                }
            }
            if s > best.0 {
                best = (s, a);
            }
        }
        Some(best.1)
    }

    /// Abilities that help a hunted sub get away.
    fn escape_kit(&mut self, o: &mut Out, th: Option<(f32, f32, f32)>) {
        let now = self.now;
        if self.sharp {
            return self.sharp_escape(o, th);
        }
        match self.class {
            2 => {
                if now >= self.q_ready_at && self.gate() {
                    self.use_q(o);
                } else if now >= self.e_ready_at && self.gate() {
                    self.use_e(o, 0);
                }
            }
            4 => {
                if self.e_count > 0 && now >= self.e_ready_at && th.is_some_and(|t| t.2 < 300.0) && self.gate() {
                    self.use_e(o, 0);
                }
            }
            _ => {}
        }
    }

    fn use_q(&mut self, o: &mut Out) {
        o.q = true;
        self.n_q += 1;
        self.q_ready_at = self.now + tune().cls_q_cd[(self.class as usize).max(1) - 1];
    }

    fn use_e(&mut self, o: &mut Out, aim: u16) {
        o.e = Some(aim);
        self.n_e += 1;
        self.e_ready_at = self.now + 6;
    }

    // ------------------------------------------------------------ hunt

    fn do_hunt(&mut self, map: &TerrainMap, o: &mut Out, alive: bool) -> Option<f32> {
        let now = self.now;
        let c = *self.c.iter().find(|c| c.on && c.id == self.tgt)?;
        self.chase += 1;
        let age = now.wrapping_sub(c.seen);
        // a wounded target is worth following up: more patience, and the hunt may re-ping farther
        let weak = self.est_enemy_hp(&c) < tune().ai_weak_hp * self.est_enemy_hp(&Contact { hits: 0, ..c });
        let patience = if weak { self.patience * 2 } else { self.patience };
        let hit_gap = if weak { 200 } else { 100 };
        // give up: too long, or no hit landed for a long while
        if self.chase > patience || (self.chase > 100 && now.wrapping_sub(self.last_hit_given) > hit_gap) {
            self.ignore_id = c.id;
            self.ignore_until = now + 300;
            self.tgt = 0;
            self.mode = Mode::Roam;
            return None;
        }
        // a wounded target that slips out of sight is shot at where it should be (dead reckoning)
        let lag = (age + 1).min(if weak { 30 } else { 10 }.max(tune().ai_track_age)) as f32;
        let (px, py) = (c.x + c.vx * lag, c.y + c.vy * lag);
        let d = self.dist(px, py);
        let toward = (py - self.y).atan2(px - self.x);
        if now >= self.strafe_at {
            self.strafe = if self.rnd() < 0.5 { 1.0 } else { -1.0 };
            self.strafe_at = now + 25 + (self.rnd() * 40.0) as u32;
        }
        let los = map.line_clear(self.x, self.y, px, py, 0);
        let tracking = age <= tune().ai_track_age;
        if alive && (tracking || (weak && age <= 30)) && los && d <= tune().ai_shoot_r && !(self.sharp && self.class == 2 && self.hold_for_ambush()) {
            self.shoot(o, &c, px, py);
        }
        if alive && self.sharp && !self.retiring {
            self.sharp_hunt(o, d, &c, px, py, age, los, tracking);
        }
        if alive && !tracking && age > 15 && now >= self.next_ping_at && self.charge >= self.full && d < tune().wave_range * if weak { 1.0 } else { 0.65 } && self.gate() {
            self.do_ping(o);
        }
        if alive && tracking && los && !self.sharp {
            self.combat_kit(o, d, &c, px, py);
        }
        // movement: close in to a working range, then circle
        if !tracking && d < 60.0 {
            return Some(self.wander_ang);
        }
        let pref = self.sharp_pref();
        let a = if d > pref + 40.0 {
            toward + self.strafe * 0.25
        } else if d < pref - 70.0 {
            toward + std::f32::consts::PI + self.strafe * 0.4
        } else {
            toward + self.strafe * 1.3
        };
        Some(a)
    }

    fn shoot(&mut self, o: &mut Out, c: &Contact, px: f32, py: f32) {
        let now = self.now;
        if now < self.fire_ready_at || self.phase != 0 || self.retiring {
            return;
        }
        let bs = tune().bullet_speed / 20.0;
        let (ax, ay, _) = lead(px - self.x, py - self.y, c.vx, c.vy, bs);
        let err = (self.rnd() - 0.5) * 2.0 * self.skill;
        let a = ay.atan2(ax) + err;
        if self.gate() {
            o.fire = Some(aim_of(a.cos(), a.sin()));
            self.fire_ready_at = now + tune().fire_cd_ticks;
            self.last_fire = now;
            self.hold_start = 0;
            self.n_fires += 1;
        }
    }

    fn do_ping(&mut self, o: &mut Out) {
        if self.retiring {
            return;
        }
        o.ping = true;
        self.charge = 0;
        self.n_pings += 1;
        self.next_ping_at = self.now + 20 + (self.rnd() * 80.0) as u32;
    }

    /// Q / E in a fight, by class.
    fn combat_kit(&mut self, o: &mut Out, d: f32, c: &Contact, px: f32, py: f32) {
        if self.retiring {
            return;
        }
        let now = self.now;
        let q_ok = now >= self.q_ready_at;
        let e_ok = now >= self.e_ready_at;
        match self.class {
            1 => {
                if e_ok && d < 450.0 && now >= self.fire_ready_at.saturating_sub(4) && self.gate() {
                    let sp = tune().bullet_speed / 20.0 * tune().obj_dart_speed;
                    let (ax, ay, _) = lead(px - self.x, py - self.y, c.vx, c.vy, sp);
                    self.use_e(o, aim_of(ax, ay));
                }
            }
            2 => {
                if q_ok && d > 200.0 && self.gate() {
                    self.use_q(o);
                }
            }
            3 => {
                if q_ok && d < 450.0 && self.gate() {
                    self.use_q(o);
                }
                if e_ok && now >= self.guided_until && (180.0..600.0).contains(&d) && self.gate() {
                    self.use_e(o, aim_of(px - self.x, py - self.y));
                    self.guided_until = now + 70;
                }
                if now < self.guided_until && now % 2 == 0 {
                    o.steer = Some((px, py));
                }
            }
            4 => {
                if q_ok && d < 170.0 && self.gate() {
                    self.use_q(o);
                }
            }
            _ => {}
        }
    }

    // ------------------------------------------------------------ roam

    fn do_roam(&mut self, map: &TerrainMap, flow: &Flow, o: &mut Out, alive: bool) -> Option<f32> {
        let now = self.now;
        let mut want;
        if self.raider && self.hx > -1.0e8 {
            want = self.raid(map, flow, o, alive);
        } else {
            want = self.explore(o);
        }
        if alive && self.mode == Mode::Roam {
            self.roam_actions(o, want.is_some());
        }
        // a quiet sub that heard a fight or was pinged may go and look, or steer clear
        if now == self.noise_t.wrapping_add(1) && now > 10 {
            let hf = self.hp_frac();
            // distance from the intensity (255 = on top of it; fire / hit range 700)
            let dist = 700.0 * (1.0 - self.noise_int as f32 / 255.0);
            let t = tune();
            let go = dist <= t.ai_curious_r && self.rnd() < self.curious * t.ai_curious_scale && hf > 0.75;
            let a = self.noise_ang + if go { 0.0 } else { std::f32::consts::PI };
            self.wander_ang = a;
            self.wander_at = now + 80;
            if !self.raider || go {
                want = Some(a);
            }
        }
        if now == self.pass_t.wrapping_add(1) && self.pass_revealed && self.hp_frac() > 0.7 && self.rnd() < self.curious * tune().ai_curious_scale {
            self.wander_ang = self.pass_ang;
            self.wander_at = now + 80;
            want = Some(self.pass_ang);
        }
        want
    }

    fn explore(&mut self, _o: &mut Out) -> Option<f32> {
        let now = self.now;
        if now >= self.wander_at {
            self.wander_ang += (self.rnd() - 0.5) * 1.6;
            self.turn = if self.rnd() < 0.5 { 1.0 } else { -1.0 };
            self.wander_at = now + 40 + (self.rnd() * 100.0) as u32;
            if self.sharp && self.class == 1 {
                if let Some(a) = self.unexplored() {
                    self.wander_ang = a + (self.rnd() - 0.5) * 0.6;
                }
            }
        }
        if self.sharp && self.class == 1 {
            // a scout ranges over the whole map, not around its patch
            let m = 500.0;
            let mut a = self.wander_ang;
            if self.x < m || self.x > 10000.0 - m || self.y < m || self.y > 10000.0 - m {
                let home = (5000.0 - self.y).atan2(5000.0 - self.x);
                a = home + wrap(a - home) * 0.3;
            }
            return Some(a);
        }
        let mut a = self.wander_ang;
        // drift around home: past the roaming radius, bend back toward it
        let (hx, hy) = self.home;
        let hd = ((self.x - hx).powi(2) + (self.y - hy).powi(2)).sqrt();
        if hd > tune().ai_home_r {
            let back = (hy - self.y).atan2(hx - self.x);
            a = back + wrap(a - back) * 0.3;
        }
        let m = 500.0;
        if self.x < m || self.x > 10000.0 - m || self.y < m || self.y > 10000.0 - m {
            let home = (5000.0 - self.y).atan2(5000.0 - self.x);
            a = home + wrap(a - home) * 0.3;
        }
        Some(a)
    }

    /// Head for the Signal Surge and fight what lives there.
    fn raid(&mut self, map: &TerrainMap, flow: &Flow, o: &mut Out, alive: bool) -> Option<f32> {
        let now = self.now;
        let dh = self.dist(self.hx, self.hy);
        if dh > self.hr + 60.0 {
            if flow.valid && (flow.hx - self.hx).abs() < 1.0 && (flow.hy - self.hy).abs() < 1.0 {
                if let Some(a) = flow.heading(map, self.x, self.y) {
                    return Some(a);
                }
            }
            return Some((self.hy - self.y).atan2(self.hx - self.x));
        }
        // at the surge
        let lev_fresh = self.lev_known && now.wrapping_sub(self.lev_seen) <= 60;
        if lev_fresh && self.hp_frac() > 0.4 {
            return self.fight_lev(map, o, alive);
        }
        // look for it: ping now and then, drift near the centre
        if alive && now >= self.next_ping_at && self.charge >= self.full && self.gate() {
            self.do_ping(o);
        }
        let lev_heard = now.wrapping_sub(self.lev_noise_t) < 40;
        if lev_heard && dh < self.hr + 200.0 && self.rnd() < 0.05 {
            self.wander_ang = self.lev_noise_ang;
            self.wander_at = now + 40;
        }
        if now >= self.wander_at {
            self.wander_ang += (self.rnd() - 0.5) * 2.0;
            self.wander_at = now + 30 + (self.rnd() * 60.0) as u32;
        }
        if dh > self.hr * 0.8 {
            return Some((self.hy - self.y).atan2(self.hx - self.x));
        }
        Some(self.wander_ang)
    }

    fn fight_lev(&mut self, map: &TerrainMap, o: &mut Out, alive: bool) -> Option<f32> {
        let now = self.now;
        let age = now.wrapping_sub(self.lev_seen);
        // the head moves at about its cruise speed along its heading
        let sp = tune().lev_speed;
        let lag = (age + 1).min(10) as f32;
        let (px, py) = (self.lev_x + self.lev_head.cos() * sp * lag, self.lev_y + self.lev_head.sin() * sp * lag);
        let d = self.dist(px, py);
        let toward = (py - self.y).atan2(px - self.x);
        if now >= self.strafe_at {
            self.strafe = if self.rnd() < 0.5 { 1.0 } else { -1.0 };
            self.strafe_at = now + 30 + (self.rnd() * 50.0) as u32;
        }
        if alive && age <= 6 && d < 580.0 && map.line_clear(self.x, self.y, px, py, 0) && now >= self.fire_ready_at && self.phase == 0 {
            let c = Contact { vx: self.lev_head.cos() * sp, vy: self.lev_head.sin() * sp, ..Default::default() };
            self.shoot(o, &c, px, py);
        }
        let stand = 300.0;
        Some(if d > stand + 50.0 {
            toward + self.strafe * 0.2
        } else if d < stand - 60.0 {
            toward + std::f32::consts::PI + self.strafe * 0.5
        } else {
            toward + self.strafe * 1.4
        })
    }

    /// Quiet-time actions: ping, buoy / mines.
    fn roam_actions(&mut self, o: &mut Out, _moving: bool) {
        let now = self.now;
        let calm = !self.enemy_near(now, 350.0);
        if calm && now >= self.next_ping_at && self.charge >= self.full && !self.raider_at_surge() && self.gate() {
            self.do_ping(o);
        }
        if !calm {
            return;
        }
        if self.sharp {
            return self.sharp_roam(o);
        }
        if self.class == 1 && now >= self.q_ready_at && self.phase == 0 && self.gate() {
            self.use_q(o);
        } else if self.class == 4 && now >= self.e_ready_at {
            // out of mines: reload; else lay one now and then
            let lay = self.e_count == 0 || self.rnd() < 0.01;
            if lay && self.gate() {
                self.use_e(o, 0);
            }
        }
    }

    fn raider_at_surge(&self) -> bool {
        self.raider && self.surge()
    }
}

// ---------------------------------------------------------------- sharp play (tourney only)
//
// `Brain::sharp` is set only by the tourney (`--ai sharp`). Every class gets one focused set of
// ability-use and positioning improvements; aim, reaction and the personality knobs are untouched,
// so the balance sims measure the kits rather than how badly the base AI drives them.

impl Brain {
    /// The Ghost's Ambush (progression A2) is loaded only by Silent Run: true = hold fire while
    /// Silent Run is ready to cast, so the first shot goes out loaded.
    fn hold_for_ambush(&mut self) -> bool {
        let now = self.now;
        if !self.amb_ghost || self.amb_armed || now.wrapping_sub(self.last_hurt) < 40 {
            return false;
        }
        // worth waiting only when Silent Run is ready (it loads Ambush at once); else trade shots
        if !(now >= self.q_ready_at && !self.silent()) {
            return false;
        }
        if self.hold_start == 0 {
            self.hold_start = now.max(1);
        }
        // at most 3.5 s, then take the plain shot
        now - self.hold_start < 70
    }

    fn silent(&self) -> bool {
        self.now < self.q_until
    }

    fn shock_radius(&self) -> f32 {
        if self.spec == 2 { tune().obj_shock_radius_jugg } else { tune().obj_shock_radius }
    }

    /// Working range in a fight: Ghost closes in under Silent Run, Ironclad stays inside its Shockwave.
    fn sharp_pref(&self) -> f32 {
        if !self.sharp {
            return self.pref_range;
        }
        match self.class {
            2 if self.silent() => 140.0,
            4 => self.pref_range.min(self.shock_radius() * 0.8),
            _ => self.pref_range,
        }
    }

    fn lay_mine(&mut self, o: &mut Out) {
        self.use_e(o, 0);
        self.mine_at = (self.x, self.y, self.now);
    }

    fn mine_spaced(&self) -> bool {
        (self.x - self.mine_at.0).hypot(self.y - self.mine_at.1) > 140.0
    }

    fn drop_buoy(&mut self, o: &mut Out) {
        self.use_q(o);
        self.buoy_at = (self.x, self.y);
        // the buoy scans about a cell around itself
        let (cx, cy) = (((self.x / 1000.0) as i32).clamp(0, 9), ((self.y / 1000.0) as i32).clamp(0, 9));
        for dy in -1..=1 {
            for dx in -1..=1 {
                let (x, y) = (cx + dx, cy + dy);
                if (0..10).contains(&x) && (0..10).contains(&y) {
                    self.vis |= 1u128 << (y * 10 + x);
                }
            }
        }
    }

    /// Heading to the nearest map cell (of 10 x 10) not yet visited or scanned.
    fn unexplored(&mut self) -> Option<f32> {
        if self.vis.count_ones() >= 100 {
            self.vis = 0;
        }
        let mut best: Option<(f32, f32, f32)> = None;
        for i in 0..100u32 {
            if self.vis >> i & 1 != 0 {
                continue;
            }
            let (cx, cy) = ((i % 10) as f32 * 1000.0 + 500.0, (i / 10) as f32 * 1000.0 + 500.0);
            let d = (cx - self.x).hypot(cy - self.y);
            if best.is_none_or(|b| d < b.2) {
                best = Some((cx, cy, d));
            }
        }
        best.map(|(cx, cy, _)| (cy - self.y).atan2(cx - self.x))
    }

    /// Every tick: bookkeeping and the reactions that do not depend on the mode.
    fn sharp_tick(&mut self, o: &mut Out) {
        let now = self.now;
        if self.class == 1 {
            let (cx, cy) = (((self.x / 1000.0) as i32).clamp(0, 9), ((self.y / 1000.0) as i32).clamp(0, 9));
            self.vis |= 1u128 << (cy * 10 + cx);
        }
        match self.class {
            // revealed by a ping: vanish and leave a decoy where the pinger is looking
            2 if now.wrapping_sub(self.pass_t) <= 2 && self.pass_revealed && !self.silent() && self.phase == 0 => {
                if now >= self.q_ready_at && self.gate() {
                    self.use_q(o);
                }
                if self.e_count < self.e_max && now >= self.e_ready_at && self.gate() {
                    self.use_e(o, 0);
                }
            }
            // any sub inside the blast: shockwave (loud, so only when it pays)
            4 if now >= self.q_ready_at && self.phase == 0 && self.count_near(5, self.shock_radius() - 15.0) >= 1 => {
                if self.gate() {
                    self.use_q(o);
                }
            }
            _ => {}
        }
    }

    fn sharp_escape(&mut self, o: &mut Out, th: Option<(f32, f32, f32)>) {
        let now = self.now;
        match self.class {
            2 => {
                // a decoy behind us for the chaser, then silence
                if self.e_count < self.e_max && now >= self.e_ready_at && self.gate() {
                    self.use_e(o, 0);
                }
                if now >= self.q_ready_at && !self.silent() && self.gate() {
                    self.use_q(o);
                }
            }
            4 => {
                if self.e_count > 0 && now >= self.e_ready_at && th.is_some_and(|t| t.2 < 450.0) && self.mine_spaced() && self.gate() {
                    self.lay_mine(o);
                }
            }
            _ => {}
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn sharp_hunt(&mut self, o: &mut Out, d: f32, c: &Contact, px: f32, py: f32, age: u32, los: bool, tracking: bool) {
        let now = self.now;
        let q_ok = now >= self.q_ready_at;
        let e_ok = now >= self.e_ready_at;
        match self.class {
            1 => {
                // lost it but it was heard: a buoy pings for us; then dart the nearest heard target first
                if q_ok && !tracking && d < 900.0 && age <= 100 && self.phase == 0 && self.gate() {
                    self.drop_buoy(o);
                }
                if e_ok && los && d < 650.0 && age <= 30 && self.gate() {
                    let sp = tune().bullet_speed / 20.0 * tune().obj_dart_speed;
                    let (ax, ay, _) = lead(px - self.x, py - self.y, c.vx, c.vy, sp);
                    self.use_e(o, aim_of(ax, ay));
                }
            }
            2 => {
                // approach under Silent Run; a decoy before the fight opens
                let want_arm = self.amb_ghost && !self.amb_armed && d < 700.0;
                if q_ok && !self.silent() && ((220.0..700.0).contains(&d) || want_arm) && self.hp_frac() > 0.5 && self.gate() {
                    self.use_q(o);
                }
                if tracking && los && self.e_count < self.e_max && e_ok && d > 250.0 && self.gate() {
                    self.use_e(o, 0);
                }
            }
            3 => {
                if !(tracking && los) {
                    return;
                }
                if q_ok && d < 300.0 && self.gate() {
                    self.use_q(o);
                }
                if e_ok && now >= self.guided_until && (180.0..700.0).contains(&d) && self.gate() {
                    self.use_e(o, aim_of(px - self.x, py - self.y));
                    self.guided_until = now + 70;
                }
                if now < self.guided_until && now % 2 == 0 {
                    o.steer = Some((px, py));
                }
            }
            4 => {
                if tracking && los && d < 420.0 && self.e_count > 0 && e_ok && self.mine_spaced() && self.gate() {
                    self.lay_mine(o);
                }
            }
            _ => {}
        }
    }

    /// Quiet time: buoys over new ground, mines at contested spots.
    fn sharp_roam(&mut self, o: &mut Out) {
        let now = self.now;
        match self.class {
            1 => {
                if now >= self.q_ready_at && self.phase == 0 && (self.x - self.buoy_at.0).hypot(self.y - self.buoy_at.1) > 450.0 && self.gate() {
                    self.drop_buoy(o);
                }
            }
            2 if self.spec == 2 => {
                // bait on the likely approach paths: spread along the hotspot / where fights were heard
                let spaced = (self.x - self.bait_at.0).hypot(self.y - self.bait_at.1) > 300.0;
                if self.e_count < self.e_max && now >= self.e_ready_at && spaced && (self.surge() || now.wrapping_sub(self.noise_t) < 300) && self.gate() {
                    self.use_e(o, 0);
                    self.bait_at = (self.x, self.y);
                }
            }
            4 if now >= self.e_ready_at => {
                if self.e_count == 0 {
                    // reload only when the old mines have had time to work
                    if now.wrapping_sub(self.mine_at.2) > 300 && !self.enemy_near(now, 600.0) && self.gate() {
                        self.use_e(o, 0);
                        self.mine_at.2 = now;
                    }
                } else if (self.surge() || now.wrapping_sub(self.noise_t) < 200) && self.mine_spaced() && self.gate() {
                    self.lay_mine(o);
                }
            }
            _ => {}
        }
    }
}
