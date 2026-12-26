//! The world. One game thread owns all state and runs a 20 Hz tick:
//!   1. drain network events and apply player actions
//!   2. move players, run fishing timers, frenzies, stock regrowth
//!   3. encode every player's 15-byte STATE record once
//!   4. rebuild the spatial grid (dirty-cell counting sort, no allocation)
//!   5. fan out in parallel (rayon): each viewer scans the cells around it
//!   6. hand each viewer's bytes to its IO thread and wake the IO threads
//!
//! Hot per-player fields live in flat arrays (struct of arrays) so the
//! fan-out scan only touches the memory it needs.
//!
//! Step 02 (Issue #4 PR1): split from the former 2,162-line monolith into
//! `types` / `grid` / `aoi` / `sim` / `fishing` / `tests` submodules.

mod aoi;
mod casts;
mod cells;
mod fanout;
mod fishing;
mod grid;
mod grid_chord;
mod history;
mod info_table;
pub mod pacing;
mod row_buckets;
mod ser;
mod sim;
mod simd;
mod spawn;
mod types;

#[cfg(test)]
mod simd_tests;
#[cfg(test)]
mod gate41_tests;
#[cfg(test)]
mod fanout_tests;
#[cfg(test)]
mod oracle_tests;
#[cfg(test)]
mod tests;

pub use aoi::build_view;
#[cfg(feature = "bench")]
pub use fanout::{FanSink, ProdSink};
pub use info_table::InfoRow;
pub use simd::List;
pub use types::*;

use crate::net::{IoHandle, NetStats, Peer};
use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tide::core::{core, HotspotPath};
use tide::data::{game, NUM_STATS};
use tide::proto::*;
use tide::map::TerrainMap;
use tide::rng::SplitMix64;
use tide::terrain;


impl World {
    pub fn new(frenzy_seed: u64, map: TerrainMap) -> Self {
        Self::with_rng_mix(frenzy_seed, map, now_nanos())
    }

    /// Deterministic constructor for benchmarks: same seed mixing as `new`
    /// but without wall-clock entropy, so identical arguments produce
    /// identical RNG streams (spawn draws, zone-frenzy schedules).
    pub fn new_seeded(frenzy_seed: u64, map: TerrainMap) -> Self {
        Self::with_rng_mix(frenzy_seed, map, 0)
    }

    fn with_rng_mix(frenzy_seed: u64, map: TerrainMap, mix: u64) -> Self {
        let big = HotspotPath::new(frenzy_seed, &map);
        let g = game();
        let mut rng = SplitMix64(frenzy_seed ^ 0xA5A5_5A5A_DEAD_BEEF ^ mix);
        let zf = |rng: &mut SplitMix64| ZoneFrenzy { active: None, next_start: 600 + rng.below(1200) };
        let zone_frenzy = [zf(&mut rng), zf(&mut rng)];
        let archipelago = resolve_archipelago(&map, std::env::var("TIDE_RULES").ok().as_deref());
        World {
            spawn: spawn::HaltonSpawn::new(&mut rng),
            tick: 0,
            rng,
            alive: Vec::new(),
            ids: Vec::new(),
            xs: Vec::new(),
            ys: Vec::new(),
            states: Vec::new(),
            prev_states: Vec::new(),
            bob: Vec::new(),
            next_event: Vec::new(),
            move_seq: Vec::new(),
            names: Vec::new(),
            info_rows: Vec::new(),
            boat_lv: Vec::new(),
            layers: Vec::new(),
            dirs: Vec::new(),
            chat_idx: Vec::new(),
            changed: Vec::new(),
            hist_x: Default::default(),
            hist_y: Default::default(),
            hist_id: Default::default(),
            join_tick: Vec::new(),
            dead_ring: Default::default(),
            chat_ring: Default::default(),
            next_phase: 0,
            players: Vec::new(),
            views: Vec::new(),
            free: Vec::new(),
            next_id: 1,
            conn_slot: HashMap::new(),
            pending: HashMap::new(),
            spawn_cells: map.cells.iter().enumerate().filter(|(_, c)| *c & 1 == 1).map(|(i, _)| i as u32).collect(),
            layer_all_open: std::array::from_fn(|l| !map.cells.is_empty() && map.cells.iter().all(|&c| (c >> l) & 1 == 1)),
            map,
            grid: Grid::new(),
            stock: vec![1.0; STOCK_GRID * STOCK_GRID],
            big,
            big_k: 0,
            zone_frenzy,
            server_best: vec![0; g.species.len()],
            chats: Vec::new(),
            bcast: Vec::new(),
            world_dirty: true,
            last_world: Vec::new(),
            online: 0,
            archipelago,
            active_casts: Vec::new(),
            cast_idx: Vec::new(),
            udp: false,
            shed_now: false,
            last_tick_bytes: 0,
            steady: SteadyCache { dirty: true, ..Default::default() },
            fan_busy: (0.0, 0.0, 0.0),
            tick_start: Instant::now(),
        }
    }

    // ------------------------------------------------------------ players

    pub fn add_player(&mut self, conn: u32, shared: Peer, name: &str) {
        let slot = self.free.pop().unwrap_or_else(|| {
            self.alive.push(false);
            self.ids.push(0);
            self.xs.push(0.0);
            self.ys.push(0.0);
            self.states.push(0);
            self.prev_states.push(0);
            self.bob.push((0, 0));
            self.next_event.push(NONE);
            self.move_seq.push(0);
            self.names.push(String::new());
            self.info_rows.push(InfoRow::default());
            self.boat_lv.push(0);
            self.layers.push(0);
            self.dirs.push((0.0, 0.0));
            self.chat_idx.push(NONE);
            self.cast_idx.push(NONE);
            self.changed.push(false);
            for m in 0..HIST_LEN {
                self.hist_x[m].push(0.0);
                self.hist_y[m].push(0.0);
                self.hist_id[m].push(0);
            }
            self.join_tick.push(0);
            self.players.push(None);
            self.views.push(View::default());
            self.alive.len() - 1
        });
        let id = self.next_id;
        self.next_id += 1;
        let name = clean_name(name, id);
        // spawn somewhere random on the beach, on a cell that allows layer 0
        // (the core rule: everyone starts on foot)
        let (mut x, mut y) = (0.0, 0.0);
        if self.archipelago && !self.spawn_cells.is_empty() {
            let (sx, sy) = self.archipelago_spawn();
            x = sx;
            y = sy;
        } else if spawn_uniform() && !self.spawn_cells.is_empty() {
            // exp 0006: uniform over cells that allow layer 0 (guaranteed legal)
            let cell = self.spawn_cells[self.rng.below(self.spawn_cells.len() as u32) as usize];
            let (cx, cy) = ((cell % GRID as u32) as f64, (cell / GRID as u32) as f64);
            x = (cx + self.rng.f64()) * 25.0;
            y = (cy + self.rng.f64()) * 25.0;
            // f64->f32 rounding can push a coordinate into the next cell,
            // which may forbid layer 0; fall back to the cell centre.
            if !self.map.allowed_at(x as f32, y as f32, terrain::LAYER_FOOT) {
                x = (cx + 0.5) * 25.0;
                y = (cy + 0.5) * 25.0;
            }
        } else {
            for _ in 0..64 {
                y = 200.0 + self.rng.f64() * 9600.0;
                x = terrain::coast_x(y) - 10.0 - self.rng.f64() * 60.0;
                if self.map.allowed_at(x as f32, y as f32, terrain::LAYER_FOOT) {
                    break;
                }
                if self.map.allowed_at(x as f32 - 25.0, y as f32, terrain::LAYER_FOOT) {
                    x -= 25.0; // a cell inland
                    break;
                }
            }
        }
        self.alive[slot] = true;
        self.steady.dirty = true;
        self.cast_idx[slot] = NONE;
        self.ids[slot] = id;
        self.xs[slot] = x as f32;
        self.ys[slot] = y as f32;
        self.states[slot] = pack_state(terrain::VESSEL_FOOT, ACT_IDLE);
        self.prev_states[slot] = self.states[slot];
        self.bob[slot] = (0, 0);
        self.next_event[slot] = NONE;
        self.move_seq[slot] = 0;
        self.names[slot] = name;
        self.info_rows[slot] = InfoRow::encode(id, &self.names[slot]);
        self.boat_lv[slot] = 0;
        self.layers[slot] = terrain::LAYER_FOOT;
        self.dirs[slot] = (0.0, 0.0);
        self.chat_idx[slot] = NONE;
        self.join_tick[slot] = self.tick;
        let v = &mut self.views[slot];
        v.phase = (self.next_phase & 3) as u8;
        self.next_phase = self.next_phase.wrapping_add(1);
        v.last_survey_tick = NONE;
        v.last_survey_x = 0.0;
        v.last_survey_y = 0.0;
        v.out.clear();
        v.events.clear();
        v.rel.reset();
        v.urgent_use = false;
        self.players[slot] = Some(Player {
            conn,
            shared,
            cents: 0,
            use_total: 0,
            boat_level: 0,
            stats: [0.0; NUM_STATS],
            eff: [0.0; NUM_STATS],
            boxes_bought: [0; 3],
            since_epic: [0; 3],
            since_leg: [0; 3],
            pending_box: None,
            cooler: Vec::new(),
            dex_mask: 0,
            best_wh: vec![0; game().species.len()],
            dir: (0.0, 0.0),
            cast: None,
            chat_ready: 0,
            last_use: None,
        });
        self.conn_slot.insert(conn, slot);
        self.online += 1;
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_WELCOME);
        ev.u32(id).u32(self.tick).f32(x as f32).f32(y as f32).str(&self.names[slot]);
        end(ev, a);
        let (hx, hy) = (self.big.x as f32, self.big.y as f32);
        let ev = &mut self.views[slot].events;
        let a = begin(ev, S_HOTSPOT);
        ev.u32(self.tick).f32(hx).f32(hy).f32(core().hotspot.radius as f32);
        end(ev, a);
        self.send_wallet(slot, W_UPDATE, |_| {});
        // a new player needs the minimap right away: just them, not everyone
        let lw = std::mem::take(&mut self.last_world);
        self.views[slot].events.extend_from_slice(&lw);
        self.last_world = lw;
    }

    pub fn remove_player(&mut self, slot: usize) {
        self.cast_remove(slot);
        // Phase 2.3 tombstone: snapshot the departed player's ring
        // BEFORE the slot is freed / possibly reused this same tick,
        // so surveys can still decide its exact LEAVE owed.
        if slot < self.hist_id[0].len() {
            let mut e = DeadEntry {
                id: self.ids[slot],
                join_tick: self.join_tick[slot],
                hx: [0.0; HIST_LEN],
                hy: [0.0; HIST_LEN],
                hid: [0; HIST_LEN],
            };
            for m in 0..HIST_LEN {
                e.hx[m] = self.hist_x[m][slot];
                e.hy[m] = self.hist_y[m][slot];
                e.hid[m] = self.hist_id[m][slot];
            }
            self.dead_ring[(self.tick as usize) & HIST_MASK].push(e);
        }
        if let Some(p) = self.players[slot].take() {
            self.conn_slot.remove(&p.conn);
        }
        self.alive[slot] = false;
        self.steady.dirty = true;
        self.ids[slot] = 0;
        self.info_rows[slot] = InfoRow::default();
        self.next_event[slot] = NONE;
        self.chat_idx[slot] = NONE;
        let v = &mut self.views[slot];
        v.out.clear();
        v.events.clear();
        v.rel.reset();
        v.urgent_use = false;
        self.free.push(slot);
        self.online -= 1;
    }


    pub fn end_tick(&mut self) {
        if !self.chats.is_empty() {
            for i in 0..self.chat_idx.len() {
                self.chat_idx[i] = NONE;
            }
        }
        self.chats.clear();
        self.bcast.clear();
        self.tick += 1;
        // Start-of-tick cleanup for the incoming bucket: tombstones
        // from `tick - 8` are unreachable (surveys look back <= 4).
        self.dead_ring[(self.tick as usize) & HIST_MASK].clear();
    }
}

pub(super) fn stock_cell(x: f32, y: f32) -> usize {
    let cx = ((x as f64 / STOCK_CELL) as usize).min(STOCK_GRID - 1);
    let cy = ((y as f64 / STOCK_CELL) as usize).min(STOCK_GRID - 1);
    cy * STOCK_GRID + cx
}

pub(super) fn dev_cheats() -> bool {
    static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ON.get_or_init(|| std::env::var("DEV_CHEATS").map(|v| v == "1").unwrap_or(false))
}

fn clean_name(name: &str, id: u32) -> String {
    let max = game().world.name_max_bytes;
    let n: String = name
        .trim()
        .chars()
        .filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '_' | '-' | '.'))
        .collect();
    let n = n.trim();
    if n.is_empty() || n.len() > max {
        format!("angler{id}")
    } else {
        n.to_string()
    }
}

fn now_nanos() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0)
}

// ------------------------------------------------------------ tick loop

#[derive(Default)]
struct Prof {
    ticks: u64,
    sim: Duration,
    grid: Duration,
    fan: Duration,
    worst: Duration,
    late: u64, skipped: u64,
    bytes: u64,
}

/// `CLOCK_MONOTONIC` sample paired with `Instant::now()` at loop start,
/// so absolute tick deadlines can be expressed as `clock_nanosleep`
/// timespecs (Phase 2.5): sleeping until an absolute monotonic deadline
/// avoids the overshoot drift of repeated relative `thread::sleep`
/// calls, keeping tick jitter (`tick_p95/p99` at the bot) razor-flat.
#[cfg(target_os = "linux")]
pub fn mono_timespec() -> libc::timespec {
    unsafe {
        let mut ts: libc::timespec = std::mem::zeroed();
        libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut ts);
        ts
    }
}

/// Absolute deadline timespec for schedule instant `next`, given the
/// `(mono0, start)` pair sampled together at loop start.
#[cfg(target_os = "linux")]
pub fn deadline_timespec(base: libc::timespec, start: Instant, next: Instant) -> libc::timespec {
    let off = next.duration_since(start);
    let mut sec = base.tv_sec + off.as_secs() as libc::time_t;
    let mut nsec = base.tv_nsec + off.subsec_nanos() as libc::c_long;
    if nsec >= 1_000_000_000 {
        nsec -= 1_000_000_000;
        sec += 1;
    }
    libc::timespec { tv_sec: sec, tv_nsec: nsec }
}

/// Sleep until an absolute `CLOCK_MONOTONIC` deadline, retrying on
/// `EINTR`. A deadline already in the past returns immediately.
#[cfg(target_os = "linux")]
pub fn sleep_until_abs(ts: &libc::timespec) {
    loop {
        let r = unsafe { libc::clock_nanosleep(libc::CLOCK_MONOTONIC, libc::TIMER_ABSTIME, ts, std::ptr::null_mut()) };
        if r == 0 || r != libc::EINTR {
            break;
        }
    }
}

pub fn run(mut w: World, ios: Vec<Arc<IoHandle>>, stats: Arc<NetStats>) {
    let mut scratch = Vec::new();
    let start = Instant::now();
    #[cfg(target_os = "linux")]
    let mono0 = mono_timespec();
    let mut pacer = pacing::TickPacer::production(start);
    let mut skipper = pacing::TickSkipper::production(); eprintln!("{}", pacing::tick_skip_startup_line(&skipper));
    let mut prof = Prof::default();
    let mut last_report = Instant::now();
    let mut shed_next = false;
    loop {
        let t0 = Instant::now();
        w.tick_start = t0;
        w.drain(&ios, &mut scratch);
        w.sweep_pending();
        w.shed_now = shed_next && shed_on();
        w.simulate();
        let tick_skipped = skipper.should_skip(pacer.behind(t0));
        if tick_skipped { pacing::skip_tick(&mut w); prof.skipped += 1; }
        let t1 = Instant::now();
        if !tick_skipped {
            w.encode_and_grid();
            let t2 = Instant::now();
            let bytes = w.fanout(&stats);
            if w.udp {
                // Phase 2.5: UDP RX threads roll rate-limit windows lazily
                // from CURRENT_TICK — no per-tick wake/scan of all sessions.
                // Publish tick+1 so the FIRST boundary advances the
                // generation past the initial 0 (sessions that connected
                // and sent during startup get their counters reset after
                // fanout 0, exactly like the old tick_flush did).
                crate::udp::CURRENT_TICK.store(w.tick.wrapping_add(1), Ordering::Relaxed);
            } else {
                for io in &ios {
                    io.tick_flush();
                }
            }
            w.end_tick();
            let t3 = Instant::now();

            prof.ticks += 1;
            prof.sim += t1 - t0;
            prof.grid += t2 - t1;
            prof.fan += t3 - t2;
            prof.worst = prof.worst.max(t3 - t0);
            prof.bytes += bytes;
        }

        if last_report.elapsed() >= Duration::from_secs(5) {
            let n = prof.ticks.max(1) as u32;
            let secs = last_report.elapsed().as_secs_f64();
            eprintln!(
                "tick {} | online {} | avg sim {:.2}ms grid {:.2}ms fanout {:.2}ms | worst {:.2}ms | late {} | out {:.1} MB/s ({} B/player/s) | conns +{} -{} slow-kicks {} udp-tx-drops {} | busy max/avg/min {:.2}/{:.2}/{:.2}ms | skipped {}",
                w.tick,
                w.online,
                (prof.sim / n).as_secs_f64() * 1e3,
                (prof.grid / n).as_secs_f64() * 1e3,
                (prof.fan / n).as_secs_f64() * 1e3,
                prof.worst.as_secs_f64() * 1e3,
                prof.late,
                prof.bytes as f64 / secs / 1e6,
                if w.online > 0 { (prof.bytes as f64 / secs / w.online as f64) as u64 } else { 0 },
                stats.accepted.load(Ordering::Relaxed),
                stats.closed.load(Ordering::Relaxed),
                stats.slow_kicks.load(Ordering::Relaxed),
                stats.tx_drops.load(Ordering::Relaxed),
                w.fan_busy.0,
                w.fan_busy.1,
                w.fan_busy.2, prof.skipped,
            );
            prof = Prof::default();
            last_report = Instant::now();
        }

        match pacer.advance(Instant::now()) {
            pacing::Pace::OnTime { deadline } => {
                // Phase 2.5: absolute monotonic pacing (no relative-sleep
                // drift). The late/rebase policy lives in `pacing.rs`.
                #[cfg(target_os = "linux")]
                sleep_until_abs(&deadline_timespec(mono0, start, deadline));
                #[cfg(not(target_os = "linux"))]
                std::thread::sleep(deadline.saturating_duration_since(Instant::now()));
                shed_next = false;
            }
            pacing::Pace::Late { .. } => {
                prof.late += 1;
                shed_next = true;
            }
        }
    }
}
