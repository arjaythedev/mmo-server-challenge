//! Brute-force oracle for the grid + visibility engine: every checked viewer against every subject,
//! every tick (CORE.md "What every player sees"). Near is the engine's f32 squared distance; the view
//! edge is 150 measured the bots' way, the f32 square root of it. We enter and leave view at 150.

use snow_mans_land_server::grid::Grid;
use snow_mans_land_server::players::Players;
use snow_mans_land_server::vis::{view, ViewOut};
use snow_mans_land_server::wire;
use std::f64::consts::TAU;
use tide::rng::SplitMix64;

const WORLD: f32 = 10_000.0;
const TICKS: u32 = 400;
const NEAR2: f32 = 50.0 * 50.0;
const NEVER: u32 = u32::MAX;
const NONE: usize = usize::MAX;
/// Position of a player that is not alive: every comparison with NaN is false, so it is never in range.
const GONE: (f32, f32) = (f32::NAN, f32::NAN);
/// The coincident group: ids 1..=30 parked on one shared point.
const GROUP: usize = 30;

fn d2(a: (f32, f32), b: (f32, f32)) -> f32 {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    dx * dx + dy * dy
}

/// Within 150 as the bots measure it; false for a player who is not alive (NaN).
fn in_view(a: (f32, f32), b: (f32, f32)) -> bool {
    d2(a, b).sqrt() <= 150.0
}

#[derive(Clone, Copy)]
enum Motion {
    /// Back and forth between `a` and a shared point `b`; `u` is the distance from `a`.
    Lane { a: (f32, f32), b: (f32, f32), u: f32, len: f32, speed: f32 },
    /// Straight line, reflecting off the region walls (x = 0 and y = 0 are the world edges).
    Wander { v: (f32, f32) },
    /// Stationary, with a rare hop of at most 5 units.
    Still,
}

#[derive(Clone, Copy)]
struct Pair {
    last_rec: u32,
    member: bool,
}

#[derive(Default)]
struct Stats {
    records: usize,
    infos: usize,
    leaves: usize,
    near: usize,
    coincident: usize,
    window: usize,
    reused: usize,
}

struct Sim {
    rng: SplitMix64,
    /// Most players live in [0, side]^2; a small cluster sits in the far corner at the world edge.
    side: f32,
    points: Vec<(f32, f32)>,
    motion: Vec<Motion>,
    pos: Vec<(f32, f32)>,
    slot_of: Vec<usize>,
    used: Vec<bool>,
    next_id: usize,
    p: Players,
    st: Stats,
}

impl Sim {
    fn uniform(&mut self) -> f32 {
        self.rng.f64() as f32 * self.side
    }

    /// 40% lanes into a shared point, 40% wanderers, 20% stationary.
    fn spawn(&mut self) -> ((f32, f32), Motion) {
        match self.rng.below(10) {
            0..=3 => {
                let b = self.points[self.rng.below(self.points.len() as u32) as usize];
                let (ang, dist) = (self.rng.f64() * TAU, 100.0 + 800.0 * self.rng.f64());
                let a = ((b.0 + (dist * ang.cos()) as f32).clamp(0.0, WORLD), (b.1 + (dist * ang.sin()) as f32).clamp(0.0, WORLD));
                let speed = 1.0 + 4.0 * self.rng.f64() as f32;
                (a, Motion::Lane { a, b, u: 0.0, len: d2(a, b).sqrt(), speed })
            }
            4..=7 => {
                let (ang, sp) = (self.rng.f64() * TAU, 1.0 + 4.0 * self.rng.f64());
                let v = ((sp * ang.cos()) as f32, (sp * ang.sin()) as f32);
                ((self.uniform(), self.uniform()), Motion::Wander { v })
            }
            _ => ((self.uniform(), self.uniform()), Motion::Still),
        }
    }

    fn join(&mut self, tick: u32, at: (f32, f32), motion: Motion) {
        let id = self.next_id;
        self.next_id += 1;
        let s = self.p.alloc(0, id as u32, tick).expect("free slot");
        self.st.reused += self.used[s] as usize;
        self.used[s] = true;
        self.p.team[s] = (id % 3) as u8;
        (self.slot_of[id], self.pos[id], self.motion[id]) = (s, at, motion);
    }

    fn step(&mut self, id: usize) {
        let side = self.side;
        let p = &mut self.pos[id];
        match &mut self.motion[id] {
            Motion::Lane { a, b, u, len, speed } => {
                *u += *speed;
                if *u >= *len {
                    (*u, *speed) = (*len, -*speed);
                } else if *u <= 0.0 {
                    (*u, *speed) = (0.0, -*speed);
                }
                // the exact shared point at the end, so lanes really coincide with the group
                *p = if *u == *len { *b } else { (a.0 + (b.0 - a.0) * (*u / *len), a.1 + (b.1 - a.1) * (*u / *len)) };
            }
            Motion::Wander { v } => {
                for (c, vc) in [(&mut p.0, &mut v.0), (&mut p.1, &mut v.1)] {
                    *c += *vc;
                    if *c < 0.0 {
                        (*c, *vc) = (-*c, -*vc);
                    } else if *c > side {
                        (*c, *vc) = (2.0 * side - *c, -*vc);
                    }
                }
            }
            Motion::Still => {
                if self.rng.below(100) == 0 {
                    let ang = self.rng.f64() * TAU;
                    let r = 5.0 * self.rng.f64();
                    p.0 = (p.0 + (r * ang.cos()) as f32).clamp(0.0, WORLD);
                    p.1 = (p.1 + (r * ang.sin()) as f32).clamp(0.0, WORLD);
                }
            }
        }
    }
}

/// `n` players for 400 ticks with 2% leaves (ticks 100, 200, 300) and 2% joins 10 ticks later, so
/// joins reuse quarantined slots. `sampled`: check a fixed set of viewers (some in the group, some at
/// the world edge, every 16th id) instead of all of them, and never churn those.
fn run_world(n: usize, side: f32, sampled: bool, seed: u64) {
    let churn = n / 50;
    let edge = churn;
    let ids = n + 3 * churn + 1;
    let p = Players::new(1);
    let slots = p.alive.len();
    let mut sim = Sim {
        rng: SplitMix64(seed),
        side,
        points: vec![(side / 2.0, side / 2.0), (0.0, side / 3.0)],
        motion: vec![Motion::Still; ids],
        pos: vec![GONE; ids],
        slot_of: vec![NONE; ids],
        used: vec![false; slots],
        next_id: 1,
        p,
        st: Stats::default(),
    };
    for _ in 0..3 {
        let pt = (sim.uniform(), sim.uniform());
        sim.points.push(pt);
    }
    let centre = sim.points[0];
    for _ in 0..GROUP {
        sim.join(0, centre, Motion::Lane { a: centre, b: centre, u: 0.0, len: 0.0, speed: 1.0 });
    }
    for k in 0..edge {
        let (x, y) = (WORLD - 150.0 * sim.rng.f64() as f32, WORLD - 150.0 * sim.rng.f64() as f32);
        let at = match k % 3 {
            0 => (WORLD, y),
            1 => (x, WORLD),
            _ => (x, y),
        };
        sim.join(0, at, Motion::Still);
    }
    while sim.next_id <= n {
        let (at, mo) = sim.spawn();
        sim.join(0, at, mo);
    }

    let tracked = |id: usize| !sampled || id <= 10 || (GROUP < id && id <= GROUP + 40) || (id <= n && id % 16 == 0);
    let mut row_of = vec![NONE; ids];
    let mut rows = 0;
    for id in 1..ids {
        if tracked(id) {
            row_of[id] = rows;
            rows += 1;
        }
    }
    if sampled {
        assert!(rows >= 300, "sample too small: {rows}");
    }
    let mut pairs = vec![Pair { last_rec: NEVER, member: false }; rows * ids];
    let mut hist = vec![vec![GONE; ids]; 8];
    let mut g = Grid::new(slots);
    let mut out = ViewOut::default();

    for t in 0..TICKS {
        if t % 100 == 0 && t > 0 {
            let mut left = 0;
            while left < churn {
                let id = 1 + sim.rng.below(sim.next_id as u32 - 1) as usize;
                if id > GROUP && sim.slot_of[id] != NONE && !(sampled && row_of[id] != NONE) {
                    sim.p.free(sim.slot_of[id], t);
                    (sim.slot_of[id], sim.pos[id]) = (NONE, GONE);
                    left += 1;
                }
            }
        }
        if t % 100 == 10 && t > 100 {
            for _ in 0..churn {
                let (at, mo) = sim.spawn();
                sim.join(t, at, mo);
            }
        }
        for id in 1..sim.next_id {
            let s = sim.slot_of[id];
            if s != NONE {
                sim.step(id);
                (sim.p.x[s], sim.p.y[s]) = sim.pos[id];
            }
        }
        hist[(t % 8) as usize].copy_from_slice(&sim.pos);
        g.build(&sim.p, t);

        let h = |k: u32, id: usize| hist[((t - k) % 8) as usize][id];
        let now = &hist[(t % 8) as usize];
        for vid in 1..sim.next_id {
            let (vs, row) = (sim.slot_of[vid], row_of[vid]);
            if vs == NONE || row == NONE {
                continue;
            }
            let ctx = |sid: usize| format!("n={n} t={t} viewer={vid} subject={sid}");
            let vp = now[vid];
            let pr = &mut pairs[row * ids..(row + 1) * ids];
            view(t, vs, &sim.p, &g, &mut out);

            for &lid in &out.leaves {
                let sid = lid as usize;
                assert!(pr[sid].member, "{}: LEAVE for a player not in view", ctx(sid));
                assert!(!in_view(vp, now[sid]), "{}: (5) LEAVE while alive within 150", ctx(sid));
                pr[sid].member = false;
                sim.st.leaves += 1;
            }
            for &s in &out.info {
                let sid = sim.p.id[s] as usize;
                assert!(sim.p.alive[s] && sim.slot_of[sid] == s, "{}: INFO for a dead slot", ctx(sid));
                assert_ne!(sid, vid, "{}: (6) INFO for self", ctx(sid));
                assert!(!pr[sid].member, "{}: INFO for a player already in view", ctx(sid));
                pr[sid].member = true;
                sim.st.infos += 1;
            }
            for r in out.spans.iter().flat_map(|&(a, b)| a..b).map(|i| g.recs()[i as usize]) {
                let sid = u32::from_le_bytes(r[..4].try_into().unwrap()) as usize;
                assert_ne!(sid, vid, "{}: (6) self record", ctx(sid));
                assert_ne!(pr[sid].last_rec, t, "{}: (7) duplicate record", ctx(sid));
                assert!(pr[sid].member, "{}: (4) record without INFO since the last LEAVE", ctx(sid));
                assert!(in_view(vp, now[sid]), "{}: (3) record beyond 150 or for a dead player", ctx(sid));
                let s = sim.slot_of[sid];
                assert_eq!(r, wire::record(sid as u32, sim.p.x[s], sim.p.y[s], sim.p.flags(s, t)), "{}: record bytes", ctx(sid));
                pr[sid].last_rec = t;
                sim.st.records += 1;
            }

            for sid in 1..ids {
                if sid == vid {
                    continue;
                }
                let e = pr[sid];
                let d = d2(vp, now[sid]);
                if d <= NEAR2 {
                    sim.st.near += 1;
                    sim.st.coincident += (d == 0.0) as usize;
                    assert_eq!(e.last_rec, t, "{}: (1) no record within 50", ctx(sid));
                }
                if t >= 4 && (0..=4).all(|k| in_view(h(k, vid), h(k, sid))) {
                    sim.st.window += 1;
                    assert!(e.last_rec != NEVER && e.last_rec + 3 >= t, "{}: (2) within 150 for t-4..t, no record in t-3..t", ctx(sid));
                }
                if e.member && t >= 3 && (0..4).all(|k| !in_view(h(k, vid), h(k, sid))) {
                    panic!("{}: (5) still in view 4 ticks after passing 150 or dying", ctx(sid));
                }
            }
        }
    }
    let st = &sim.st;
    assert!(st.reused >= churn, "n={n}: only {} slot reuses", st.reused);
    assert!(
        st.coincident > 0 && st.near > 0 && st.window > 0 && st.leaves > 0 && st.infos > 0 && st.records > 0,
        "n={n}: oracle exercised too little: near {} coincident {} window {} infos {} leaves {} records {}",
        st.near,
        st.coincident,
        st.window,
        st.infos,
        st.leaves,
        st.records
    );
}

#[test]
fn oracle_invariants_hold() {
    std::thread::scope(|s| {
        s.spawn(|| run_world(1_000, 1_500.0, false, 0x5EED_0001));
        s.spawn(|| run_world(5_000, 3_000.0, true, 0x5EED_0002));
    });
}
