//! AI subs: population and wiring (docs/requirements/ai-subs.md, D17).
//!
//! An AI sub is a normal player slot with a connection-less `Peer::Tcp`: the
//! fan-out queues its bytes into that `ConnShared` exactly as it would for a
//! socket, and `ai_step` drains them each tick into the sub's `Brain` (so the
//! brain sees what a client would) and then applies the brain's `Out` through
//! the same functions client inputs reach (`on_move`, `on_use`, `sg_ext`).
//!
//! Population: `target` (env SONAR_AI, default 30) minus the other players
//! online. Surplus subs retire one at a time, only when outside every other
//! player's floodlight and quiet for 5 s. A server with no subs and enough
//! players pays one branch a tick.
//!
//! Pilots (test recordings only, `SONAR_PILOT=1`; the live server never sets it): a TCP client that
//! joins gets a sub its own sharp brain plays. The brain reads what the server queues for that sub,
//! and every byte is then passed on to the client, which renders exactly what a player would see; the
//! client's own inputs are ignored. The README's GIFs film AI-vs-AI play this way.

use super::ai::{Brain, Flow, Out};
use super::*;
use crate::net::{next_conn_id, ConnShared, Outbox, Seg};
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;

/// Real-sounding handles (clean_name keeps letters, digits, space _ - .).
pub(super) const NAMES: &[&str] = &[
    "Marlin", "kelp_runner", "DeepEcho", "Nautilus7", "SilentTom", "abyssal_ann", "Captain_Nemo", "blue_whale", "Sonar_Sam", "TorpedoTed",
    "mira.k", "Finn_the_Fish", "DepthCharge", "reefwalker", "OldSalt", "Briny", "pingpong", "Leandro", "Halvard", "Ingrid_S",
    "Tidewalker", "krill_king", "Orca_Dan", "Sable", "NightDiver", "Baltic_Wolf", "yuki_sub", "Ragnar", "hydra9", "BubblesMcGee",
    "Anchor_Man", "deckhand", "Mariner_J", "PressureDrop", "Cormorant", "ShipsCat", "ghost_in_the_deep", "Wren", "Tobias", "salty_pete",
    "Isla_M", "NoisyClam", "Bathy", "dive_bomb", "Kraken_Fan", "Lucia", "Ocean_Ed", "Silas", "Quiet_Pings", "sunken_treasure",
    "Barnacle_Bob", "Dmitri", "Greta_D", "undertow", "RedTide", "Callum", "driftwood", "Mako", "Ahab_2", "Zoe_V",
    "sea_legs", "Rowan", "Echo_Alpha", "HullBreach", "Poseidon_Jr", "Nia", "littoral", "Vikram", "brine_boy", "Skipper_Jo",
    "Cobalt", "Abyss_Walker", "Moby", "tinfoil_sub", "Petra", "Dread_Naught", "Seamus", "Gulliver", "waverider", "Hana_Dive",
    "BigBlue", "Otto", "Pearl_Hunter", "Jonah", "Mara_Deep", "SubZero_Sam", "Kestrel", "Tariq", "Lowtide", "Flipper_X",
    "Nils", "Selkie", "depth_perception", "Corwin", "Ballast", "Esme", "Trench_Rat", "Oskar", "Plankton_Pat", "Vesper",
    "Gale_Force", "Rhys", "Jelly_Belly", "Cassian", "neap_tide", "Ada_L", "Longshore", "Mateo", "Skerry", "Orin",
];

pub struct Sub {
    pub slot: usize,
    pub shared: Arc<ConnShared>,
    pub brain: Brain,
    sent: (f32, f32),
    sent_at: u32,
    /// picked to leave: stops fighting, then vanishes quietly or phases out
    ret: Option<Ret>,
    /// a pilot's watching client: what the brain read goes on to it
    mirror: Option<Arc<ConnShared>>,
}

#[derive(Clone, Copy)]
struct Ret {
    since: u32,
    /// first tick of the current stretch out of every other player's floodlight
    clear_since: Option<u32>,
    /// the phase-out shimmer has begun (the slot goes when it ends)
    phasing: bool,
}

/// Quiet for this long (no fire, hit or damage) and out of sight this long: vanish.
const QUIET: u32 = 5 * TICK_HZ;
/// Farther than this from every other player: not in a floodlight (150 + the 190 INFO margin, rounded).
const SAFE: f32 = 200.0;
/// A picked sub that has not got away quietly by now phases out.
const GRACE: u32 = 10 * TICK_HZ;
/// The phase-out shimmer a retiring sub shows before its slot is freed.
const SHIMMER: u32 = 30;

#[derive(Default)]
pub struct Ai {
    /// total players wanted when nobody else is online (SONAR_AI, default 30)
    pub target: usize,
    pub subs: Vec<Sub>,
    /// by slot: this slot is an AI sub
    pub is_ai: Vec<bool>,
    pub flow: Flow,
    /// tourney: forced class / spec / build mix for new subs
    pub mix: super::balance::Mix,
    /// tourney, or SONAR_SHARP=1 for recordings: new subs play their class kit competently (`Brain::sharp`)
    pub sharp: bool,
    /// SONAR_PILOT=1 (recordings only): TCP clients that join are flown by a sharp brain
    pub pilot: bool,
    pub pilots: Vec<Sub>,
    /// SONAR_HOME_R (recordings only): AI homes within this many units of the Surge
    pub home_r: Option<f32>,
    ok: Vec<bool>,
    pub spawned: u64,
    pub retired: u64,
    out: Out,
}

impl Ai {
    pub fn from_env() -> Ai {
        let target = std::env::var("SONAR_AI").ok().and_then(|v| v.parse().ok()).unwrap_or(30);
        let on = |k: &str| std::env::var(k).is_ok_and(|v| v == "1");
        let home_r = std::env::var("SONAR_HOME_R").ok().and_then(|v| v.parse().ok());
        Ai { target, sharp: on("SONAR_SHARP"), pilot: on("SONAR_PILOT"), home_r, ..Default::default() }
    }

    pub fn is_ai(&self, slot: usize) -> bool {
        self.is_ai.get(slot).copied().unwrap_or(false)
    }
}

impl World {
    /// Once a tick, after the network is drained and before the simulation:
    /// population, then each sub reads what it was sent and acts.
    pub fn ai_step(&mut self) {
        if self.ai.subs.is_empty() && self.online >= self.ai.target && self.ai.pilots.is_empty() {
            return;
        }
        let mut ai = std::mem::take(&mut self.ai);
        self.ai_population(&mut ai);
        if !ai.subs.is_empty() || !ai.pilots.is_empty() {
            let (hx, hy) = (self.hotspot.x as f32, self.hotspot.y as f32);
            if !ai.flow.valid || ai.flow.hx != hx || ai.flow.hy != hy {
                ai.flow.build(&self.map, hx, hy, sonar::core::core().hotspot.radius as f32);
            }
            let tick = self.tick;
            for i in 0..ai.subs.len() {
                let Ai { subs, flow, out, .. } = &mut ai;
                let sub = &mut subs[i];
                drain_into(sub, tick.wrapping_sub(1));
                sub.brain.think(tick, &self.map, flow, out);
                let o = *out;
                self.ai_apply(sub, &o);
            }
            for i in 0..ai.pilots.len() {
                let Ai { pilots, flow, out, .. } = &mut ai;
                let sub = &mut pilots[i];
                drain_pilot(sub, tick.wrapping_sub(1));
                sub.brain.think(tick, &self.map, flow, out);
                let o = *out;
                self.ai_apply(sub, &o);
            }
            if tick % 1200 == 1199 {
                self.ai_report(&ai);
            }
        }
        self.ai = ai;
    }

    fn ai_apply(&mut self, sub: &mut Sub, o: &Out) {
        let (slot, tick) = (sub.slot, self.tick);
        let b = &mut sub.brain;
        let moving = o.dir != (0.0, 0.0);
        let changed = (o.dir.0 - sub.sent.0).abs() > 0.03 || (o.dir.1 - sub.sent.1).abs() > 0.03;
        if changed || (moving && tick.wrapping_sub(sub.sent_at) >= 10) {
            b.seq += 1;
            self.on_move(slot, b.seq, o.dir.0, o.dir.1);
            sub.sent = o.dir;
            sub.sent_at = tick;
        }
        if let Some(s) = o.stat {
            self.sg_ext(slot, X_STAT, &[s]);
        }
        if let Some((t, c)) = o.pick {
            self.sg_ext(slot, X_PICK, &[t, c]);
        }
        if let Some(aim) = o.fire {
            b.seq += 1;
            self.sg_ext(slot, X_FIRE, &seq_aim(b.seq, aim));
        }
        if o.ping {
            b.seq += 1;
            self.sg_ext(slot, X_PING, &b.seq.to_le_bytes());
        }
        if o.q {
            b.seq += 1;
            self.sg_ext(slot, X_ABILITY, &b.seq.to_le_bytes());
        }
        if let Some(aim) = o.e {
            b.seq += 1;
            self.sg_ext(slot, X_SECONDARY, &seq_aim(b.seq, aim));
        }
        if let Some((x, y)) = o.steer {
            let mut p = [0u8; 8];
            p[..4].copy_from_slice(&x.to_le_bytes());
            p[4..].copy_from_slice(&y.to_le_bytes());
            self.sg_ext(slot, X_STEER, &p);
        }
    }

    // ------------------------------------------------------------ population

    fn ai_population(&mut self, ai: &mut Ai) {
        let humans = self.online - ai.subs.len();
        let want = ai.target.saturating_sub(humans);
        let tick = self.tick;
        // a phase-out that has run its course frees the slot
        let mut i = 0;
        while i < ai.subs.len() {
            let s = &ai.subs[i];
            if s.ret.is_some_and(|r| r.phasing) && tick >= self.sg.until[s.slot] {
                self.ai_remove(ai, i);
            } else {
                i += 1;
            }
        }
        let retiring = ai.subs.iter().filter(|s| s.ret.is_some()).count();
        let active = ai.subs.len() - retiring;
        if active < want {
            // a couple a tick, like a stream of joins
            for _ in 0..(want - active).min(2) {
                self.ai_spawn(ai);
            }
        } else if tick % 4 == 0 {
            if retiring > 0 {
                self.ai_retiring_pass(ai);
            }
            if active > want {
                self.ai_pick(ai, active - want);
            }
        }
    }

    fn ai_remove(&mut self, ai: &mut Ai, i: usize) {
        let s = ai.subs.swap_remove(i);
        ai.is_ai[s.slot] = false;
        self.remove_player(s.slot);
        ai.retired += 1;
    }

    /// Of the subs flagged in `ai.ok`, keep the flag only for those with no
    /// other (non-AI) player within SAFE.
    fn ai_clear_scan(&self, ai: &mut Ai) {
        if !ai.ok.iter().any(|&k| k) {
            return;
        }
        for q in 0..self.alive.len() {
            if !self.alive[q] || ai.is_ai(q) {
                continue;
            }
            let (qx, qy) = (self.xs[q], self.ys[q]);
            let mut any = false;
            for (i, s) in ai.subs.iter().enumerate() {
                if ai.ok[i] {
                    let (dx, dy) = (self.xs[s.slot] - qx, self.ys[s.slot] - qy);
                    if dx * dx + dy * dy <= SAFE * SAFE {
                        ai.ok[i] = false;
                    } else {
                        any = true;
                    }
                }
            }
            if !any {
                return;
            }
        }
    }

    fn ai_quiet(&self, s: &Sub) -> bool {
        let b = &s.brain;
        let last = b.last_fire.max(b.last_hit_given).max(b.last_hurt_seen).max(self.sg.last_dmg[s.slot]);
        self.tick.wrapping_sub(last) >= QUIET
    }

    /// Pick up to `n` (at most 8 a pass) of the active subs to leave, those
    /// quiet and unseen first (they vanish at once); the rest stop fighting
    /// and get away or, failing that, phase out (`ai_retiring_pass`).
    fn ai_pick(&mut self, ai: &mut Ai, n: usize) {
        ai.ok.clear();
        for s in ai.subs.iter() {
            ai.ok.push(s.ret.is_none());
        }
        self.ai_clear_scan(ai);
        let tick = self.tick;
        let mut order = [usize::MAX; 8];
        for k in 0..n.min(8) {
            // quiet and unseen first, then the least XP
            let pick = (0..ai.subs.len())
                .filter(|&i| ai.subs[i].ret.is_none() && !order.contains(&ai.subs[i].slot))
                .min_by_key(|&i| (!(ai.ok[i] && self.ai_quiet(&ai.subs[i])), self.sg.xp[ai.subs[i].slot]));
            let Some(i) = pick else { break };
            order[k] = ai.subs[i].slot;
        }
        for slot in order.into_iter().filter(|&s| s != usize::MAX) {
            let i = ai.subs.iter().position(|s| s.slot == slot).unwrap();
            if ai.ok[i] && self.ai_quiet(&ai.subs[i]) {
                // a swap-remove moves the last sub (and its flag) into i
                let last = ai.subs.len() - 1;
                ai.ok.swap(i, last);
                self.ai_remove(ai, i);
            } else {
                let sub = &mut ai.subs[i];
                sub.brain.retiring = true;
                sub.ret = Some(Ret { since: tick, clear_since: None, phasing: false });
            }
        }
    }

    /// Subs on their way out: vanish once out of sight and quiet for 5 s, or
    /// start the phase-out shimmer when 10 s have passed without that.
    fn ai_retiring_pass(&mut self, ai: &mut Ai) {
        let tick = self.tick;
        ai.ok.clear();
        for s in ai.subs.iter() {
            ai.ok.push(s.ret.is_some_and(|r| !r.phasing));
        }
        self.ai_clear_scan(ai);
        let mut i = 0;
        while i < ai.subs.len() {
            let Some(mut r) = ai.subs[i].ret.filter(|r| !r.phasing) else {
                i += 1;
                continue;
            };
            r.clear_since = if ai.ok[i] { r.clear_since.or(Some(tick)) } else { None };
            let away = r.clear_since.is_some_and(|c| tick - c >= QUIET) && self.ai_quiet(&ai.subs[i]);
            if away {
                // the swap-remove moves the last sub (and its flag) into i
                let last = ai.subs.len() - 1;
                ai.ok.swap(i, last);
                self.ai_remove(ai, i);
                continue;
            }
            if tick - r.since >= GRACE {
                r.phasing = true;
                self.ai_phase_out(ai.subs[i].slot);
            }
            ai.subs[i].ret = Some(r);
            i += 1;
        }
    }

    /// The game's phase-out (the phantom state, flag bit and VITALS) without a
    /// death: nobody is credited and nothing is reset. The slot goes when it ends.
    fn ai_phase_out(&mut self, slot: usize) {
        self.sg.phase[slot] = 1;
        self.sg.until[slot] = self.tick + SHIMMER;
        self.objs_clear(slot);
        self.refresh_flags(slot);
        self.sg.ensure_active(slot);
        self.sg.mark_vit(slot);
    }

    fn ai_spawn(&mut self, ai: &mut Ai) {
        let name = self.ai_name();
        let conn = next_conn_id();
        let shared = Arc::new(ConnShared { out: Mutex::new(Outbox::default()), kill: AtomicBool::new(false) });
        self.add_player(conn, Peer::Tcp(shared.clone()), &name);
        let slot = self.conn_slot[&conn];
        if ai.is_ai.len() <= slot {
            ai.is_ai.resize(slot + 1, false);
        }
        ai.is_ai[slot] = true;
        if self.bal.on {
            self.bal.life[slot].ai = true;
            self.bal.life[slot].build = if ai.mix == super::balance::Mix::Builds { 1 + (ai.spawned % 5) as u8 } else { 0 };
        }
        let seed = self.rng.next_u64();
        let mut brain = Brain::new(seed);
        // its own home: a stratified pick over the map's 6x6 patches (the map is public), on open water
        let n = ai.spawned as u64;
        let patch = ((n * 13 + 5) % 36) as f32;
        let (px, py) = ((patch % 6.0) * (WORLD / 6.0), (patch / 6.0).floor() * (WORLD / 6.0));
        let (mut hx, mut hy) = (self.xs[slot], self.ys[slot]);
        for _ in 0..30 {
            let (x, y) = (px + (0.2 + 0.6 * self.rng.f64() as f32) * WORLD / 6.0, py + (0.2 + 0.6 * self.rng.f64() as f32) * WORLD / 6.0);
            if self.map.allowed_at(x, y, 0) {
                (hx, hy) = (x, y);
                break;
            }
        }
        // recordings only (SONAR_HOME_R): homes near the Surge, so a few subs keep meeting
        if let Some(r) = ai.home_r {
            let (cx, cy) = (self.hotspot.x as f32, self.hotspot.y as f32);
            for _ in 0..30 {
                let a = self.rng.f64() as f32 * std::f32::consts::TAU;
                let d = r * (self.rng.f64() as f32).sqrt();
                let (x, y) = (cx + d * a.cos(), cy + d * a.sin());
                if self.map.allowed_at(x, y, 0) {
                    (hx, hy) = (x, y);
                    break;
                }
            }
        }
        brain.set_home(hx, hy);
        brain.sharp = ai.sharp;
        super::balance::force_brain(&mut brain, ai.mix, ai.spawned);
        if self.bal.on && self.bal.start_level > 1 {
            let kit = brain.start_kit(self.bal.start_level);
            self.bal_start(slot, kit);
        }
        // the WELCOME / GAME_INFO / PROGRESS frames are already in the view; the
        // first fan-out moves them to `shared`
        brain.id = self.ids[slot];
        brain.x = self.xs[slot];
        brain.y = self.ys[slot];
        ai.subs.push(Sub { slot, shared, brain, sent: (0.0, 0.0), sent_at: 0, ret: None, mirror: None });
        ai.spawned += 1;
    }

    /// SONAR_PILOT: a TCP client said HELLO. It gets a slot like any player, but the slot's bytes go to a
    /// connection-less outbox its brain drains (`drain_pilot` passes them on to `real`).
    pub(super) fn ai_pilot_join(&mut self, conn: u32, real: Arc<ConnShared>, name: &str) {
        let shared = Arc::new(ConnShared { out: Mutex::new(Outbox::default()), kill: AtomicBool::new(false) });
        self.add_player(conn, Peer::Tcp(shared.clone()), name);
        let Some(&slot) = self.conn_slot.get(&conn) else { return };
        let mut brain = Brain::new(self.rng.next_u64());
        brain.set_home(self.xs[slot], self.ys[slot]);
        brain.sharp = true;
        brain.id = self.ids[slot];
        brain.x = self.xs[slot];
        brain.y = self.ys[slot];
        self.ai.pilots.push(Sub { slot, shared, brain, sent: (0.0, 0.0), sent_at: 0, ret: None, mirror: Some(real) });
        eprintln!("pilot: a sharp brain flies {name:?} (slot {slot})");
    }

    /// This slot is flown by a pilot brain (its client's inputs are ignored).
    pub(super) fn ai_piloted(&self, slot: usize) -> bool {
        self.ai.pilot && self.ai.pilots.iter().any(|s| s.slot == slot)
    }

    /// A human just joined as `slot`: any AI already wearing that name gets a
    /// fresh one. Bumping `born` makes every viewer treat the slot as entering
    /// again, so the next INFO refresh re-sends the new name.
    pub(super) fn ai_rename_for(&mut self, slot: usize) {
        for s in 0..self.names.len() {
            if s != slot && self.alive[s] && self.ai.is_ai(s) && self.names[s] == self.names[slot] {
                let n = self.ai_name();
                self.names[s] = n;
                self.born[s] = self.tick;
            }
        }
    }

    /// An unused, real-sounding name.
    pub(super) fn ai_name(&mut self) -> String {
        for _ in 0..40 {
            let base = NAMES[self.rng.below(NAMES.len() as u32) as usize];
            let n = if self.rng.below(3) == 0 { format!("{base}{}", self.rng.below(100)) } else { base.to_string() };
            // alive[] stays true through the phantom phase, so this covers every
            // connected player, human or AI
            if n.len() <= 16 && !super::names::is_bad(&n) && !(0..self.names.len()).any(|s| self.alive[s] && self.names[s] == n) {
                return n;
            }
        }
        format!("sub{}", self.rng.below(100000))
    }

    fn ai_report(&self, ai: &Ai) {
        let mut t = [0u32; 9];
        for s in &ai.subs {
            let b = &s.brain;
            for (k, v) in [b.n_fires, b.n_pings, b.n_hits, b.n_q, b.n_e, b.n_picks, b.n_lev_hits, b.n_deaths, b.n_retreats].into_iter().enumerate() {
                t[k] += v;
            }
        }
        eprintln!(
            "  ai: subs {} (spawned {} retired {}) | fires {} pings {} hits {} q {} e {} picks {} lev-hits {} deaths {} retreats {}",
            ai.subs.len(),
            ai.spawned,
            ai.retired,
            t[0],
            t[1],
            t[2],
            t[3],
            t[4],
            t[5],
            t[6],
            t[7],
            t[8]
        );
    }
}

fn seq_aim(seq: u32, aim: u16) -> [u8; 6] {
    let mut p = [0u8; 6];
    p[..4].copy_from_slice(&seq.to_le_bytes());
    p[4..].copy_from_slice(&aim.to_le_bytes());
    p
}

/// `drain_into` for a pilot: the brain reads each segment, which then goes on to the watching client.
fn drain_pilot(sub: &mut Sub, rx: u32) {
    let Sub { shared, brain, mirror, .. } = sub;
    let Some(mirror) = mirror else { return };
    let mut g = shared.out.lock().unwrap();
    let mut m = mirror.out.lock().unwrap();
    for seg in g.segs.drain(..) {
        match seg {
            Seg::Own(v) => {
                brain.feed(&v, rx);
                m.push_own(v);
            }
            Seg::Shared(a) => {
                brain.feed(&a, rx);
                m.push_shared(&a);
            }
        }
    }
    g.bytes = 0;
}

/// Move everything the fan-out queued for this sub into its brain, and hand
/// the buffers back (no allocation: the fan-out reuses them as spares).
fn drain_into(sub: &mut Sub, rx: u32) {
    let mut g = sub.shared.out.lock().unwrap();
    let Outbox { segs, spare, bytes } = &mut *g;
    for seg in segs.drain(..) {
        match seg {
            Seg::Own(mut v) => {
                sub.brain.feed(&v, rx);
                v.clear();
                if spare.len() < 8 {
                    spare.push(v);
                }
            }
            Seg::Shared(a) => sub.brain.feed(&a, rx),
        }
    }
    *bytes = 0;
}
