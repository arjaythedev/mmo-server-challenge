//! Counters and latency histograms. Each shard keeps its own and publishes a
//! copy once a second; the controller diffs snapshots to get per-window numbers.

pub const HIST_MS: usize = 2001;

#[derive(Clone)]
pub struct Hist(pub Vec<u32>);

impl Default for Hist {
    fn default() -> Self {
        Hist(vec![0; HIST_MS])
    }
}

impl Hist {
    #[inline]
    pub fn add(&mut self, ms: f64) {
        let b = if ms <= 0.0 { 0 } else { (ms as usize).min(HIST_MS - 1) };
        self.0[b] += 1;
    }
    pub fn count(&self) -> u64 {
        self.0.iter().map(|&c| c as u64).sum()
    }
    /// Percentile in ms (bucket upper edge).
    pub fn pct(&self, p: f64) -> f64 {
        let n = self.count();
        if n == 0 {
            return 0.0;
        }
        let want = ((n as f64) * p).ceil() as u64;
        let mut acc = 0u64;
        for (i, &c) in self.0.iter().enumerate() {
            acc += c as u64;
            if acc >= want {
                return (i + 1) as f64;
            }
        }
        HIST_MS as f64
    }
    pub fn merge(&mut self, o: &Hist) {
        for (a, b) in self.0.iter_mut().zip(&o.0) {
            *a += b;
        }
    }
    pub fn minus(&self, o: &Hist) -> Hist {
        Hist(self.0.iter().zip(&o.0).map(|(a, b)| a.saturating_sub(*b)).collect())
    }
}

macro_rules! counters {
    ($($name:ident),* $(,)?) => {
        #[allow(non_camel_case_types, clippy::upper_case_acronyms)]
        #[derive(Clone, Copy)]
        #[repr(usize)]
        pub enum C { $($name),*, _N }
        pub const COUNTER_NAMES: &[&str] = &[$(stringify!($name)),*];
    };
}

counters!(
    ticks, missed_ticks, connects, connect_fail, drops, logins, login_timeouts,
    vis_near, vis_near_fail, vis_far, vis_far_fail, over_checks, over_fail,
    pos_checks, pos_fail, move_checks, move_fail, move_acks, move_ack_fail,
    hotspot_checks, hotspot_fail, hotspot_due, hotspot_missing,
    uses, use_late, use_noreply, use_after_timeout, ledger_fail,
    probes, probe_fail, unexpected_rejects, bytes_in, dgrams_in,
    proto_violations, tick_slots, stalls, loop_iters, loop_slow,
    udp_stale, udp_gap, udp_dup_rel, udp_partial,
    layer_checks, layer_fail, terrain_checks, terrain_fail, layer_probes, layer_probe_fail, layer_reason_fail, lock_probes, lock_fail,
    chase_n, chase_in, chase_near,
);
pub const NC: usize = C::_N as usize;

#[derive(Clone)]
pub struct M {
    pub c: [u64; NC],
    pub live: u64,
    pub welcomed: u64,
    pub tick_lat: Hist,
    pub login_lat: Hist,
    /// Wall-clock input -> effect (MOVE -> acknowledged in TICK_END, USE -> RESULT).
    pub input_lat: Hist,
    /// USE outcomes seen, by index into data/core.json.
    pub outcomes: Vec<u64>,
}

impl Default for M {
    fn default() -> Self {
        M {
            c: [0; NC],
            live: 0,
            welcomed: 0,
            tick_lat: Hist::default(),
            login_lat: Hist::default(),
            input_lat: Hist::default(),
            outcomes: vec![0; tide::core::core().use_.outcomes.len()],
        }
    }
}

impl M {
    #[inline]
    pub fn inc(&mut self, c: C) {
        self.c[c as usize] += 1;
    }
    #[inline]
    pub fn add(&mut self, c: C, n: u64) {
        self.c[c as usize] += n;
    }
    #[inline]
    pub fn get(&self, c: C) -> u64 {
        self.c[c as usize]
    }
    pub fn merge(&mut self, o: &M) {
        for i in 0..NC {
            self.c[i] += o.c[i];
        }
        self.live += o.live;
        self.welcomed += o.welcomed;
        self.tick_lat.merge(&o.tick_lat);
        self.login_lat.merge(&o.login_lat);
        self.input_lat.merge(&o.input_lat);
        for (a, b) in self.outcomes.iter_mut().zip(&o.outcomes) {
            *a += b;
        }
    }
    /// self - earlier (counters and histograms; gauges keep self's values).
    pub fn minus(&self, e: &M) -> M {
        let mut r = self.clone();
        for i in 0..NC {
            r.c[i] = self.c[i].saturating_sub(e.c[i]);
        }
        r.tick_lat = self.tick_lat.minus(&e.tick_lat);
        r.login_lat = self.login_lat.minus(&e.login_lat);
        r.input_lat = self.input_lat.minus(&e.input_lat);
        for (i, a) in r.outcomes.iter_mut().enumerate() {
            *a = self.outcomes[i].saturating_sub(e.outcomes[i]);
        }
        r
    }
}
