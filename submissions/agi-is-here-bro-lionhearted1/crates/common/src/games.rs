//! The two minigames' deterministic simulations. `web/game/sims.js` is a line-for-line port:
//! both sides may only use + - * / on f64, min/max/abs/floor and u32 wrapping maths, in the same order.

pub struct Mulberry32(u32);

impl Mulberry32 {
    pub fn new(seed: u32) -> Self {
        Mulberry32(seed)
    }
    pub fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6d2b_79f5);
        let mut t = self.0;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        (t ^ (t >> 14)) as f64 / 4_294_967_296.0
    }
}

pub const KEY_PITCH: u8 = 1;
pub const KEY_LEFT: u8 = 2;
pub const KEY_RIGHT: u8 = 4;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Status {
    Playing,
    Won,
    Collapsed,
    Drained,
    TimedOut,
}

/// Tunable pitch physics (`pitch.physics` in ceo.json, stored as thousandths so both sides get identical f64s).
#[derive(Clone, Copy, Debug)]
pub struct PitchPhysics {
    pub rise: f64,
    pub push: f64,
    pub noise_raise: f64,
    pub noise_idle: f64,
    pub control: f64,
    pub control_gain: f64,
    pub damping: f64,
    pub volatility: f64,
    pub larp_gain: f64,
    pub larp_drain: f64,
    pub larp_start: f64,
    pub larp_stars: [f64; 2],
    /// green half-width and red width per side, at the start and at full valuation
    pub green: [f64; 2],
    pub red: [f64; 2],
}

const H0: f64 = 28.0;
const H_MAX: f64 = 240.0;
const CHECKPOINTS: [f64; 2] = [105.0, 185.0];
const GAUGE_X: f64 = 160.0;
const GAUGE_W: f64 = 300.0;

pub struct PitchSim {
    rng: Mulberry32,
    ph: PitchPhysics,
    pub step: u32,
    pub max_steps: u32,
    pub height: f64,
    pub wobble: f64,
    pub vel: f64,
    /// The LARP Meter, 0..100: fills while pitching in the green, drains outside it; decides the stars.
    pub larp: f64,
    armed: bool,
    pub passed: [bool; 2],
    pub clean: u32,
    pub status: Status,
}

pub fn pitch_progress(height: f64) -> f64 {
    1f64.min(0f64.max((height - H0) / (H_MAX - H0)))
}

pub fn pitch_safe_half(height: f64, g: [f64; 2]) -> f64 {
    g[1].max(g[0] - pitch_progress(height) * (g[0] - g[1]))
}

impl PitchSim {
    pub fn new(seed: u32, max_steps: u32, ph: PitchPhysics) -> Self {
        let mut rng = Mulberry32::new(seed);
        let wobble = if rng.next() > 0.5 { 8.0 } else { -8.0 };
        PitchSim { rng, ph, step: 0, max_steps, height: H0, wobble, vel: 0.0, larp: 0.0, armed: false, passed: [false; 2], clean: 0, status: Status::Playing }
    }

    pub fn tick(&mut self, keys: u8) {
        if self.status != Status::Playing {
            return;
        }
        let raising = keys & KEY_PITCH != 0;
        let p = pitch_progress(self.height);
        let ph = self.ph;
        let hm = 1.0 + p * ph.volatility;
        if raising {
            self.height += ph.rise;
            let out = if self.wobble >= 0.0 { 1.0 } else { -1.0 };
            self.vel += out * (ph.push * hm);
            self.vel += (self.rng.next() - 0.5) * (ph.noise_raise * hm);
        } else {
            self.vel += (self.rng.next() - 0.5) * (ph.noise_idle * hm);
        }
        let control = ph.control + p * ph.control_gain;
        if keys & KEY_LEFT != 0 {
            self.vel -= control;
        }
        if keys & KEY_RIGHT != 0 {
            self.vel += control;
        }
        self.vel *= ph.damping;
        self.wobble += self.vel;

        let safe = pitch_safe_half(self.height, self.ph.green);
        let abs = self.wobble.abs();
        if abs > safe {
            if raising {
                self.height = H0.max(self.height - 0.35);
            }
            self.larp = 0f64.max(self.larp - ph.larp_drain);
        } else if raising {
            self.larp = 100f64.min(self.larp + ph.larp_gain);
        }
        if self.larp >= ph.larp_start {
            self.armed = true;
        }
        for (i, h) in CHECKPOINTS.iter().enumerate() {
            if !self.passed[i] && self.height >= *h {
                self.passed[i] = true;
                if abs <= safe {
                    self.clean += 1;
                }
            }
        }

        let red = self.ph.red[0] + pitch_progress(self.height) * (self.ph.red[1] - self.ph.red[0]);
        let needle = GAUGE_X + GAUGE_W / 2.0 + self.wobble * (GAUGE_W / 2.0 / 92.0);
        self.step += 1;
        if needle <= GAUGE_X + red || needle >= GAUGE_X + GAUGE_W - red {
            self.status = Status::Collapsed;
        } else if self.armed && self.larp <= 0.0 {
            self.status = Status::Drained;
        } else if self.height >= H_MAX {
            self.status = Status::Won;
        } else if self.step >= self.max_steps {
            self.status = Status::TimedOut;
        }
    }

    /// 0 = flop, else 1..=3 stars.
    pub fn grade(&self) -> u8 {
        match self.status {
            Status::Won if self.larp >= self.ph.larp_stars[1] => 3,
            Status::Won if self.larp >= self.ph.larp_stars[0] => 2,
            Status::Won => 1,
            _ => 0,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Role {
    Intern,
    Dev,
    Hr,
}

#[derive(Clone, Copy, Debug)]
pub struct Occupant {
    pub role: Role,
    pub hp: u8,
    pub timer: i32,
    pub max_timer: i32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum PoachEvent {
    Spawn(usize, Role),
    Escape(usize),
    Miss(usize),
    Bonk(usize),
    Hired(usize, Role),
    Lawsuit(usize),
}

/// The raid's tuning (ceo.json poach.sim, read as whole numbers so Rust and JS get identical f64s).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PoachParams {
    pub first_spawn: i32,
    /// roll below this: an intern; below `dev_odds`: a dev; otherwise HR
    pub intern_odds: f64,
    pub dev_odds: f64,
    pub intern_hp: u8,
    pub dev_hp: u8,
    pub intern_ticks: f64,
    pub dev_ticks: f64,
    pub hr_ticks: f64,
    /// how much shorter pop-ups get by the end of the raid
    pub speedup: f64,
    pub spawn_min: f64,
    pub spawn_base: f64,
    pub spawn_urgency: f64,
    pub spawn_jitter: f64,
    pub stun: i32,
}

impl Default for PoachParams {
    fn default() -> Self {
        PoachParams { first_spawn: 20, intern_odds: 0.52, dev_odds: 0.78, intern_hp: 1, dev_hp: 2, intern_ticks: 85.0, dev_ticks: 105.0, hr_ticks: 80.0,
            speedup: 0.28, spawn_min: 14.0, spawn_base: 32.0, spawn_urgency: 16.0, spawn_jitter: 10.0, stun: 32 }
    }
}

pub struct PoachSim {
    p: PoachParams,
    rng: Mulberry32,
    pub steps: u32,
    pub time_left: i32,
    pub cells: [Option<Occupant>; 9],
    pub interns: u32,
    pub devs: u32,
    pub lawsuits: u32,
    pub combo: u32,
    pub max_combo: u32,
    pub stun: i32,
    spawn_cd: i32,
    pub done: bool,
}

impl PoachSim {
    pub fn new(seed: u32, steps: u32, p: PoachParams) -> Self {
        PoachSim {
            p,
            rng: Mulberry32::new(seed),
            steps,
            time_left: steps as i32,
            cells: [None; 9],
            interns: 0,
            devs: 0,
            lawsuits: 0,
            combo: 0,
            max_combo: 0,
            stun: 0,
            spawn_cd: p.first_spawn,
            done: false,
        }
    }

    pub fn step(&self) -> u32 {
        self.steps - self.time_left as u32
    }

    fn urgency(&self) -> f64 {
        1.0 - self.time_left as f64 / self.steps as f64
    }

    pub fn whack(&mut self, cell: usize, ev: &mut Vec<PoachEvent>) {
        if self.done || self.stun > 0 || cell >= 9 {
            return;
        }
        let Some(occ) = self.cells[cell].as_mut() else {
            self.combo = 0;
            ev.push(PoachEvent::Miss(cell));
            return;
        };
        if occ.role == Role::Hr {
            self.cells[cell] = None;
            self.lawsuits += 1;
            self.combo = 0;
            self.stun = self.p.stun;
            ev.push(PoachEvent::Lawsuit(cell));
            return;
        }
        occ.hp -= 1;
        if occ.hp > 0 {
            ev.push(PoachEvent::Bonk(cell));
            return;
        }
        let role = occ.role;
        self.cells[cell] = None;
        self.combo += 1;
        self.max_combo = self.max_combo.max(self.combo);
        if role == Role::Dev {
            self.devs += 1;
        } else {
            self.interns += 1;
        }
        ev.push(PoachEvent::Hired(cell, role));
    }

    fn spawn(&mut self, ev: &mut Vec<PoachEvent>) {
        let empty: Vec<usize> = (0..9).filter(|&i| self.cells[i].is_none()).collect();
        if empty.is_empty() {
            return;
        }
        let cell = empty[(self.rng.next() * empty.len() as f64).floor() as usize];
        let roll = self.rng.next();
        let p = self.p;
        let speed = 1.0 - self.urgency() * p.speedup;
        let (role, hp, base) = if roll < p.intern_odds {
            (Role::Intern, p.intern_hp, p.intern_ticks)
        } else if roll < p.dev_odds {
            (Role::Dev, p.dev_hp, p.dev_ticks)
        } else {
            (Role::Hr, 1, p.hr_ticks)
        };
        let dur = (base * speed).floor() as i32;
        self.cells[cell] = Some(Occupant { role, hp, timer: dur, max_timer: dur });
        ev.push(PoachEvent::Spawn(cell, role));
    }

    pub fn tick(&mut self, ev: &mut Vec<PoachEvent>) {
        if self.done {
            return;
        }
        self.time_left -= 1;
        if self.time_left <= 0 {
            self.time_left = 0;
            self.done = true;
            return;
        }
        if self.stun > 0 {
            self.stun -= 1;
        }
        self.spawn_cd -= 1;
        if self.spawn_cd <= 0 {
            self.spawn(ev);
            let p = self.p;
            self.spawn_cd = p.spawn_min.max((p.spawn_base - self.urgency() * p.spawn_urgency + self.rng.next() * p.spawn_jitter).floor()) as i32;
        }
        for i in 0..9 {
            if let Some(o) = self.cells[i].as_mut() {
                o.timer -= 1;
                if o.timer <= 0 {
                    if o.role != Role::Hr {
                        self.combo = 0;
                    }
                    self.cells[i] = None;
                    ev.push(PoachEvent::Escape(i));
                }
            }
        }
    }
}

/// Replays a pitch: `inputs` are (step, keys) changes, strictly increasing; the sim stops at `end_step`.
pub fn replay_pitch(seed: u32, max_steps: u32, ph: PitchPhysics, inputs: &[(u16, u8)], end_step: u32) -> Option<PitchSim> {
    if inputs.windows(2).any(|w| w[1].0 <= w[0].0) || inputs.last().is_some_and(|l| l.0 as u32 > end_step) {
        return None;
    }
    let mut sim = PitchSim::new(seed, max_steps, ph);
    let (mut keys, mut next) = (0u8, 0usize);
    while sim.status == Status::Playing && sim.step < end_step {
        while next < inputs.len() && inputs[next].0 as u32 == sim.step {
            keys = inputs[next].1;
            next += 1;
        }
        sim.tick(keys);
    }
    Some(sim)
}

/// Replays a raid: `inputs` are (step, cell) whacks in non-decreasing step order.
pub fn replay_poach(seed: u32, steps: u32, p: PoachParams, inputs: &[(u16, u8)], end_step: u32) -> Option<PoachSim> {
    if inputs.windows(2).any(|w| w[1].0 < w[0].0) || inputs.iter().any(|i| i.1 >= 9) || inputs.last().is_some_and(|l| l.0 as u32 > end_step) {
        return None;
    }
    let mut sim = PoachSim::new(seed, steps, p);
    let mut ev = Vec::new();
    let mut next = 0usize;
    while !sim.done && sim.step() < end_step {
        while next < inputs.len() && inputs[next].0 as u32 == sim.step() {
            sim.whack(inputs[next].1 as usize, &mut ev);
            next += 1;
        }
        sim.tick(&mut ev);
        ev.clear();
    }
    Some(sim)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Deserialize)]
    struct Vectors {
        pitch: Vec<PitchCase>,
        poach: Vec<PoachCase>,
        opps: Vec<OppCase>,
    }
    #[derive(Deserialize)]
    struct OppCase {
        seed: u32,
        w: u32,
        region: u32,
        k: u32,
        hot: (f32, f32),
        opp: Option<(u64, f32, f32, u8)>,
    }
    #[derive(Deserialize)]
    struct PitchCase {
        seed: u32,
        inputs: Vec<(u16, u8)>,
        end: u32,
        step: u32,
        status: String,
        grade: u8,
        bits: [String; 3],
    }
    #[derive(Deserialize)]
    struct PoachCase {
        seed: u32,
        inputs: Vec<(u16, u8)>,
        end: u32,
        interns: u32,
        devs: u32,
        lawsuits: u32,
        max_combo: u32,
    }

    #[test]
    fn mulberry_matches_js() {
        let mut r = Mulberry32::new(42);
        let v: Vec<f64> = (0..3).map(|_| r.next()).collect();
        assert_eq!(v, [0.6011037519201636, 0.44829055899754167, 0.8524657934904099]);
    }

    /// A steady player (pitch held, steering against the lean) must be able to win with the configured zones,
    /// so tuning can't make the pitch unwinnable.
    #[test]
    fn a_good_player_can_win_the_configured_pitch() {
        let c = crate::ceo::ceo();
        let wins = (1..=20u32).filter(|&seed| {
            let mut s = PitchSim::new(seed * 7919, c.pitch.max_steps, c.pitch.physics.get());
            while s.status == Status::Playing {
                let lean = s.wobble + s.vel * 3.0;
                s.tick(KEY_PITCH | if lean > 1.5 { KEY_LEFT } else if lean < -1.5 { KEY_RIGHT } else { 0 });
            }
            s.status == Status::Won
        }).count();
        assert!(wins >= 10, "a steady player won only {wins} of 20 pitches with the configured green/red zones");
    }

    #[test]
    fn golden_vectors_match_js() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../web/test/vectors.json");
        let v: Vectors = serde_json::from_str(&std::fs::read_to_string(path).expect("run node web/test/vectors.mjs")).unwrap();
        for c in &v.pitch {
            let s = replay_pitch(c.seed, 5400, crate::ceo::ceo().pitch.physics.get(), &c.inputs, c.end).unwrap();
            let status = format!("{:?}", s.status).to_lowercase();
            assert_eq!((s.step, status.as_str(), s.grade()), (c.step, c.status.as_str(), c.grade), "pitch seed {}", c.seed);
            let bits = [s.height, s.larp, s.wobble].map(|x| format!("{:x}", x.to_bits()));
            assert_eq!(bits, c.bits, "pitch seed {} (height, larp, wobble)", c.seed);
        }
        for c in &v.poach {
            let s = replay_poach(c.seed, 1200, crate::ceo::ceo().poach.sim.get(), &c.inputs, c.end).unwrap();
            assert_eq!((s.interns, s.devs, s.lawsuits, s.max_combo), (c.interns, c.devs, c.lawsuits, c.max_combo), "poach seed {}", c.seed);
        }
        let o = &crate::ceo::ceo().opportunities;
        let city = crate::city::City::parse(&std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../data/city.txt")).unwrap()).unwrap();
        for c in &v.opps {
            let got = crate::ceo::opportunity(o, c.seed, c.w, c.region, c.k, c.hot, 10000, |x, y| city.solid_at(x, y)).map(|p| (p.id, p.x, p.y, p.kind));
            assert_eq!(got, c.opp, "opportunity seed {} region {} k {}", c.seed, c.region, c.k);
        }
        assert!(v.pitch.len() >= 10 && v.poach.len() >= 10 && v.opps.len() >= 10);
    }
}
