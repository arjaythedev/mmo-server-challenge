//! Bot role mix, `HotspotPath` tracking, and scenario kinematics.
//!
//! Role mix (bench stress mix, recorded in exp 0018): 45% Swarmers chasing
//! the seeded `HotspotPath`, 25% Campers (stationary, periodic USE), 20%
//! Roamers (waypoint walking at 5 u/tick via `step_terrain`), 5% Churners
//! (leave + rejoin on a rotating schedule), 5% lock/layer/use testers.
//! NOTE: this intentionally differs from the bot's role draw in
//! `crates/bot/src/shard.rs` (~40% Wanderer / 40% Swarmer / 20% User, with
//! tester probes as subsets) — the extra Churner/Tester load is deliberate
//! bench coverage. Changing it here would invalidate the recorded Step 01
//! baselines, so steady/transit/mixed keep this mix (and its exact RNG
//! draw order) unchanged.
//!
//! `converge` (E1.1, exp 0029) and `hold` (B7) use the official 40/40/20 mix,
//! mapped onto the internal types above: Swarmers 40% (`Swarmer`, as-is),
//! Wanderers 40% (`Roamer`: scattered waypoint walking — real Wanderers
//! follow flow fields, the bench walks straight lines), Users 20%
//! (`Camper`: mostly stationary with periodic USE — real Users also take
//! occasional short walks, which the bench omits). No Churners/Testers, to
//! isolate the official mix. At the first measured tick the hotspot
//! advances 3,000 u and Swarmers flow toward the new centre
//! (5 u/tick via `step_terrain` in `World::simulate`), then — once inside
//! the hotspot radius — pick a personal target uniform in 1.5 radii and
//! settle there standing still, like the real Swarmer.
//! `--converge-nav direct` (default) walks straight at the centre, the
//! pre-E4.1 kinematics. `--converge-nav flow` (E4.1) instead follows a
//! terrain-aware BFS flow field around walls/blocked cells and switches
//! layers when the map allows it (`nav.rs`); both keep the same phases,
//! personal-target spread and RNG draws.
//! Layer simplification (shared with `apply_jump`): the destination
//! `spot_layer` is assigned at the jump tick instead of switching layers
//! en route the way a flow-field follower would; in flow mode a field
//! layer switch is also applied at think time.

use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use tide::core::{core, unit_dir, HotspotPath};
use tide::map::TerrainMap;
use tide::rng::SplitMix64;
use tide_server::game::World;
use tide_server::net::{ConnShared, Outbox, Peer};

use crate::cli::Args;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Role { Swarmer, Camper, Roamer, Churner, Tester }

pub struct BotSim {
    pub role: Role,
    pub layer: u8,
    pub target: (f32, f32),
    pub home_offset: (f32, f32),
    pub waypoint: (f32, f32),
    pub use_seq: u32,
    pub next_use: u32,
    pub next_layer: u32,
    pub layer_alt: u8,
    pub stuck: u32,
    pub last_pos: (f32, f32),
    /// `converge` Swarmer phase: 0 = flow to hotspot centre, 1 = move to
    /// the personal spot picked on arrival, 2 = settled. Seeded settled;
    /// `apply_converge_jump` resets Swarmers to 0. Unused by other scenarios.
    pub converge_phase: u8,
}

pub fn disc_pos(rng: &mut SplitMix64, cx: f64, cy: f64, radius: f64) -> (f32, f32) {
    let ang = rng.f64() as f32 * std::f32::consts::TAU;
    let d = rng.f64().sqrt() as f32 * radius as f32;
    ((cx as f32 + ang.cos() * d).clamp(0.0, 10000.0), (cy as f32 + ang.sin() * d).clamp(0.0, 10000.0))
}

pub fn spot_layer(map: &TerrainMap, at: (f32, f32)) -> u8 {
    let mask = map.mask(TerrainMap::cell_of(at.0, at.1));
    if mask == 0 { 0 } else { mask.trailing_zeros() as u8 }
}

pub fn disc_legal(map: &TerrainMap, rng: &mut SplitMix64, centre: (f32, f32), radius: f32, layer: u8) -> (f32, f32) {
    for _ in 0..128 {
        let p = disc_pos(rng, centre.0 as f64, centre.1 as f64, radius as f64);
        if map.allowed_at(p.0, p.1, layer) {
            return p;
        }
    }
    // Fallback: nearest legal cell centre, widening the search box until
    // one is found. Never return the (possibly illegal) centre itself: an
    // unreachable target would strand the swarmer for the whole run.
    let cell = 25.0f32;
    for widen in [radius, radius * 4.0, radius * 16.0, 10000.0f32] {
        let (mut best, mut bd): (Option<(f32, f32)>, f32) = (None, f32::INFINITY);
        let x0 = (((centre.0 - widen) / cell).floor().max(0.0) as i32).min(399);
        let x1 = (((centre.0 + widen) / cell).ceil().min(399.0) as i32).max(x0);
        let y0 = (((centre.1 - widen) / cell).floor().max(0.0) as i32).min(399);
        let y1 = (((centre.1 + widen) / cell).ceil().min(399.0) as i32).max(y0);
        for cy in y0..=y1 {
            for cx in x0..=x1 {
                let idx = (cy * 400 + cx) as usize;
                if map.allowed(idx, layer) {
                    let c = ((cx as f32 + 0.5) * cell, (cy as f32 + 0.5) * cell);
                    let d = (c.0 - centre.0).powi(2) + (c.1 - centre.1).powi(2);
                    if d < bd { bd = d; best = Some(c); }
                }
            }
        }
        if let Some(b) = best {
            return b;
        }
    }
    // No cell allows this layer anywhere; map centre is the last resort.
    (5000.0, 5000.0)
}

pub fn random_legal(map: &TerrainMap, cells: &[u32], rng: &mut SplitMix64) -> (f32, f32) {
    if cells.is_empty() {
        return (5000.0, 5000.0);
    }
    let c = cells[rng.below(cells.len() as u32) as usize];
    let (cx, cy) = ((c % 400) as f32, (c / 400) as f32);
    let p = ((cx + rng.f64() as f32) * 25.0, (cy + rng.f64() as f32) * 25.0);
    if map.allowed_at(p.0, p.1, 0) { p } else { ((cx + 0.5) * 25.0, (cy + 0.5) * 25.0) }
}

#[allow(clippy::too_many_arguments)]
pub fn add_bot(
    world: &mut World,
    bots: &mut Vec<Option<BotSim>>,
    conn: &mut u32,
    role: Role,
    pos: (f32, f32),
    target: (f32, f32),
    home_offset: (f32, f32),
    tick: u32,
    rng: &mut SplitMix64,
    layer: u8,
) -> usize {
    let slot = world.free.last().copied().unwrap_or(world.alive.len());
    let peer = Peer::Tcp(Arc::new(ConnShared { out: Mutex::new(Outbox::default()), kill: AtomicBool::new(false) }));
    let c = *conn;
    *conn += 1;
    world.add_player(c, peer, &format!("p{c}"));
    debug_assert!(world.alive[slot]);
    world.xs[slot] = pos.0;
    world.ys[slot] = pos.1;
    world.layers[slot] = layer;
    world.dirs[slot] = (0.0, 0.0);
    if bots.len() <= slot {
        bots.resize_with(slot + 1, || None);
    }
    bots[slot] = Some(BotSim {
        role,
        layer,
        target,
        home_offset,
        waypoint: pos,
        use_seq: 0,
        next_use: tick + 20 + rng.below(60),
        next_layer: tick + 60 + rng.below(240),
        layer_alt: 1,
        stuck: 0,
        last_pos: pos,
        converge_phase: 2,
    });
    slot
}

/// Seed the initial crowd at official density and return
/// `(bots, churn_slots, spots, next_conn_id)`.
pub fn seed_population(
    args: &Args,
    world: &mut World,
    bench_map: &TerrainMap,
    legal_cells: &[u32],
    rng: &mut SplitMix64,
    path: &HotspotPath,
) -> (Vec<Option<BotSim>>, Vec<usize>, Vec<(f32, f32)>, u32) {
    let n = args.players;
    // `converge` and `hold`: official 40% Swarmer / 40% Wanderer->Roamer /
    // 20% User->Camper (see module doc). The User remainder absorbs
    // rounding so the counts always sum to `n`. Every other scenario
    // keeps the recorded 45/25/20/5/5 counts and block order below.
    // (`_n_tester` is the implicit remainder block in the loop below.)
    let (n_swarmer, n_camper, n_roamer, n_churn, _n_tester) = if matches!(args.scenario.as_str(), "converge" | "hold") {
        let s = n * 40 / 100;
        let w = n * 40 / 100;
        (s, n - s - w, w, 0, 0)
    } else {
        let n_camper = n * 25 / 100;
        let n_roamer = n * 20 / 100;
        let n_churn = n * 5 / 100;
        let n_tester = n * 5 / 100;
        (n - n_camper - n_roamer - n_churn - n_tester, n_camper, n_roamer, n_churn, n_tester)
    };

    let spots: Vec<(f32, f32)> = vec![(path.x as f32, path.y as f32)];
    let spot0 = spots[0];
    let hotspot_r = core().hotspot.radius as f32;

    let mut bots: Vec<Option<BotSim>> = Vec::new();
    let mut churn_slots: Vec<usize> = Vec::new();
    let mut conn: u32 = 1_000_000;

    for i in 0..n {
        let (role, pos, target, off, layer) = if i < n_swarmer {
            let layer = spot_layer(bench_map, spot0);
            let p = disc_legal(bench_map, rng, spot0, 1.5 * hotspot_r, layer);
            (Role::Swarmer, p, p, (p.0 - spot0.0, p.1 - spot0.1), layer)
        } else if i < n_swarmer + n_camper {
            let p = random_legal(bench_map, legal_cells, rng);
            (Role::Camper, p, p, (0.0, 0.0), 0)
        } else if i < n_swarmer + n_camper + n_roamer {
            let p = random_legal(bench_map, legal_cells, rng);
            (Role::Roamer, p, p, (0.0, 0.0), 0)
        } else if i < n_swarmer + n_camper + n_roamer + n_churn {
            let p = random_legal(bench_map, legal_cells, rng);
            (Role::Churner, p, p, (0.0, 0.0), 0)
        } else {
            let p = random_legal(bench_map, legal_cells, rng);
            (Role::Tester, p, p, (0.0, 0.0), 0)
        };
        let slot = add_bot(world, &mut bots, &mut conn, role, pos, target, off, 0, rng, layer);
        if role == Role::Churner {
            churn_slots.push(slot);
        }
        if role == Role::Roamer {
            let wp = random_legal(bench_map, legal_cells, rng);
            if let Some(b) = &mut bots[slot] { b.waypoint = wp; }
        }
    }
    (bots, churn_slots, spots, conn)
}

/// Whether this measured tick triggers a hotspot jump for the scenario.
pub fn should_jump(scenario: &str, m_idx: Option<usize>, ticks: usize) -> bool {
    match (scenario, m_idx) {
        ("transit", Some(0)) | ("converge", Some(0)) => true,
        ("mixed", Some(mi)) => ticks >= 3 && (mi == ticks / 3 || mi == 2 * ticks / 3),
        _ => false,
    }
}

/// Advance the bench-mirror path and the world's active hotspot by one
/// period (a 3,000 u jump). Returns the new spot and its layer.
fn advance_hotspot(
    world: &mut World,
    bench_map: &TerrainMap,
    path: &mut HotspotPath,
    spots: &mut Vec<(f32, f32)>,
) -> ((f32, f32), u8) {
    path.advance(bench_map);
    let spot = (path.x as f32, path.y as f32);
    spots.push(spot);
    world.big.advance(bench_map);
    world.big_k = path.k;
    (spot, spot_layer(bench_map, spot))
}

/// Advance the hotspot, retargeting all Swarmers in parallel around the
/// new spot (`target = new_spot + home_offset`). This is the pre-E1.1
/// transit/mixed kinematics, preserved exactly (including RNG draws).
pub fn apply_jump(
    world: &mut World,
    bots: &mut Vec<Option<BotSim>>,
    bench_map: &TerrainMap,
    rng: &mut SplitMix64,
    path: &mut HotspotPath,
    spots: &mut Vec<(f32, f32)>,
) {
    let (spot, slayer) = advance_hotspot(world, bench_map, path, spots);
    for (slot, b) in bots.iter_mut().enumerate() {
        if let Some(b) = b.as_mut() {
            if b.role == Role::Swarmer {
                let desired = (spot.0 + b.home_offset.0, spot.1 + b.home_offset.1);
                b.target = disc_legal(bench_map, rng, desired, 75.0, slayer);
                b.layer = slayer;
                if slot < world.layers.len() { world.layers[slot] = slayer; }
            }
        }
    }
}

/// `converge` jump: advance the hotspot 3,000 u and send every Swarmer to
/// the new centre (phase 0). No personal targets are drawn here — each
/// Swarmer picks one on arrival inside the hotspot radius (see
/// `think_step`), so picks are staggered by arrival tick instead of
/// synchronised in one parallel translation. Layer is assigned instantly
/// to the destination `spot_layer`, the same simplification `apply_jump`
/// already makes (module doc).
pub fn apply_converge_jump(
    world: &mut World,
    bots: &mut [Option<BotSim>],
    bench_map: &TerrainMap,
    path: &mut HotspotPath,
    spots: &mut Vec<(f32, f32)>,
) {
    let (spot, slayer) = advance_hotspot(world, bench_map, path, spots);
    for (slot, b) in bots.iter_mut().enumerate() {
        if let Some(b) = b.as_mut() {
            if b.role == Role::Swarmer {
                b.target = spot;
                b.converge_phase = 0;
                b.layer = slayer;
                if slot < world.layers.len() { world.layers[slot] = slayer; }
            }
        }
    }
}

/// Churn: a rotating slice of churners leave and immediately rejoin.
pub fn churn_step(
    world: &mut World,
    bots: &mut Vec<Option<BotSim>>,
    churn_slots: &mut Vec<usize>,
    churn_cursor: &mut usize,
    bench_map: &TerrainMap,
    legal_cells: &[u32],
    rng: &mut SplitMix64,
    conn: &mut u32,
    tick_no: u32,
) {
    if churn_slots.is_empty() {
        return;
    }
    let per_tick = (churn_slots.len() / 20).max(1);
    for _ in 0..per_tick {
        let ci = *churn_cursor;
        let slot = churn_slots[ci];
        *churn_cursor = (ci + 1) % churn_slots.len();
        let is_churn = bots.get(slot).and_then(|b| b.as_ref()).is_some_and(|b| b.role == Role::Churner);
        if is_churn && world.alive.get(slot).copied().unwrap_or(false) {
            world.remove_player(slot);
            bots[slot] = None;
            let pos = random_legal(bench_map, legal_cells, rng);
            let ns = add_bot(world, bots, conn, Role::Churner, pos, pos, (0.0, 0.0), tick_no, rng, 0);
            churn_slots[ci] = ns;
        }
    }
}

/// Bot think: directions/actions for every alive slot (untimed server work).
/// `actions` gates the legacy USE/LAYER mutation; B8 realistic runs pass
/// `false` and drive actions through the timed production handler instead.
#[allow(clippy::too_many_arguments)]
pub fn think_step(
    world: &mut World,
    bots: &mut Vec<Option<BotSim>>,
    bench_map: &TerrainMap,
    legal_cells: &[u32],
    rng: &mut SplitMix64,
    cur_spot: (f32, f32),
    jump: bool,
    converge: bool,
    flow: Option<&crate::nav::Flow>,
    tick_no: u32,
    actions: bool,
) {
    let hotspot_r = core().hotspot.radius as f32;
    for slot in 0..world.alive.len() {
        if !world.alive[slot] {
            continue;
        }
        let Some(b) = bots.get_mut(slot).and_then(|b| b.as_mut()) else { continue };
        let (cx, cy) = (world.xs[slot], world.ys[slot]);
        let mut dir = (0.0f32, 0.0f32);
        match b.role {
            Role::Swarmer if converge => {
                // Flow-to-centre, then spread to a personal spot (E1.1).
                // Arrival is checked before `unit_dir` in both phases: a
                // zero/near-zero vector would normalise to (0,0) and stall.
                if b.converge_phase == 0 {
                    let (dx, dy) = (cur_spot.0 - cx, cur_spot.1 - cy);
                    if dx * dx + dy * dy <= hotspot_r * hotspot_r {
                        // Inside the hotspot disc: pick a personal target
                        // uniform in 1.5 radii. Picks happen in slot order
                        // on each arrival tick, so they stay staggered by
                        // arrival (not synchronised like `apply_jump`).
                        let bl = b.layer;
                        b.target = disc_legal(bench_map, rng, cur_spot, 1.5 * hotspot_r, bl);
                        b.home_offset = (b.target.0 - cur_spot.0, b.target.1 - cur_spot.1);
                        b.converge_phase = 1;
                    } else if let Some(f) = flow {
                        // E4.1: downhill over legal (cell, layer) states;
                        // direct fallback when the field has no path.
                        let (d, sw) = f.step(cx, cy, b.layer, cur_spot);
                        if let Some(l) = sw {
                            b.layer = l;
                            if slot < world.layers.len() { world.layers[slot] = l; }
                        }
                        dir = d;
                    } else {
                        dir = unit_dir(dx, dy);
                    }
                }
                if b.converge_phase == 1 {
                    let (dx, dy) = (b.target.0 - cx, b.target.1 - cy);
                    if dx * dx + dy * dy >= 36.0 {
                        dir = unit_dir(dx, dy);
                    } else {
                        b.converge_phase = 2;
                    }
                }
                // Phase 2 (settled on the personal spot): stand still.
                // Unlike the legacy jitter below, converge Swarmers do not
                // wander — matching the real bot, which stands on its
                // personal spot (`crates/bot/src/shard/step.rs` Swarmer).
            }
            Role::Swarmer => {
                let (dx, dy) = (b.target.0 - cx, b.target.1 - cy);
                if dx * dx + dy * dy >= 36.0 {
                    dir = unit_dir(dx, dy);
                } else if !jump && rng.f64() < 0.05 {
                    // settled jitter around the active hotspot spot
                    let centre = (cur_spot.0 + b.home_offset.0, cur_spot.1 + b.home_offset.1);
                    let bl = b.layer;
                    b.target = disc_legal(bench_map, rng, centre, 40.0, bl);
                }
            }
            Role::Roamer => {
                let (dx, dy) = (b.waypoint.0 - cx, b.waypoint.1 - cy);
                if dx * dx + dy * dy < 625.0 || b.stuck > 40 {
                    b.waypoint = random_legal(bench_map, legal_cells, rng);
                    b.stuck = 0;
                } else {
                    dir = unit_dir(dx, dy);
                }
                if (cx - b.last_pos.0).abs() + (cy - b.last_pos.1).abs() < 0.01 {
                    b.stuck += 1;
                } else {
                    b.stuck = 0;
                }
            }
            Role::Camper | Role::Churner | Role::Tester => {}
        }
        b.last_pos = (cx, cy);
        world.dirs[slot] = dir;
        if actions && b.role == Role::Camper && tick_no >= b.next_use {
            b.use_seq += 1;
            let s = b.use_seq;
            world.on_use(slot, s);
            b.next_use = tick_no + 40 + rng.below(40);
        }
        if actions && b.role == Role::Tester {
            if tick_no >= b.next_use {
                b.use_seq += 1;
                let s = b.use_seq;
                world.on_use(slot, s);
                b.next_use = tick_no + 80 + rng.below(80);
            }
            if tick_no >= b.next_layer {
                let l = b.layer_alt;
                b.layer_alt = if l == 1 { 0 } else { 1 };
                world.on_layer(slot, l);
                b.next_layer = tick_no + 120 + rng.below(240);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn role_counts(scenario: &str, players: usize) -> (usize, usize, usize, usize, usize) {
        let args = Args {
            players, workers: 1, terrain: "none".into(), seed: 42, ticks: 1, warmup: 0,
            scenario: scenario.into(), mode: "pack".into(), tx_mode: "inline".into(),
            converge_nav: "direct".into(), json: false,
        };
        let map = TerrainMap::open();
        let mut world = World::new_seeded(42, map.clone());
        let legal: Vec<u32> = (0..map.cells.len() as u32).collect();
        let mut rng = SplitMix64(7);
        let path = HotspotPath::new(42, &map);
        let (bots, _, _, _) = seed_population(&args, &mut world, &map, &legal, &mut rng, &path);
        let count = |r: Role| bots.iter().flatten().filter(|b| b.role == r).count();
        (count(Role::Swarmer), count(Role::Camper), count(Role::Roamer), count(Role::Churner), count(Role::Tester))
    }

    #[test]
    fn converge_uses_official_mix_others_keep_bench_mix() {
        // (Swarmer, Camper, Roamer, Churner, Tester)
        assert_eq!(role_counts("converge", 100), (40, 20, 40, 0, 0));
        assert_eq!(role_counts("converge", 101), (40, 21, 40, 0, 0)); // User remainder
        assert_eq!(role_counts("hold", 100), (40, 20, 40, 0, 0));
        assert_eq!(role_counts("mixed", 100), (45, 25, 20, 5, 5));
        assert_eq!(role_counts("steady", 100), (45, 25, 20, 5, 5));
    }

    #[test]
    fn converge_jumps_only_at_first_measured_tick() {
        assert!(should_jump("converge", Some(0), 700));
        assert!(!should_jump("converge", Some(1), 700));
        assert!(!should_jump("converge", None, 700));
        assert!(!should_jump("steady", Some(0), 700));
    }
}
