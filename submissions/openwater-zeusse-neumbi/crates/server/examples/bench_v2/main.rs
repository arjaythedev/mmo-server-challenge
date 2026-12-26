//! `bench_v2` (Bench v2 B2/B4, #81/#83): the B1 shared production fanout core
//! (exact ≤64-viewer work units) with either a pack-only sink over the
//! production `Packer` (`--mode pack`) or the production `send_tick`/Tx inline
//! queue plus `flush_workers` barrier over real loopback UDP/GSO sockets
//! (`--mode inline-send`). No copied scheduler or packer. The deterministic
//! workload is shared verbatim with the historical `bench_fanout`.

mod cli;
mod metrics;
mod paced;
mod seeds;
mod sender_bench;
mod sink;
mod workload;

#[allow(clippy::too_many_arguments, clippy::type_complexity, clippy::ptr_arg)]
#[path = "../bench_fanout/scenario.rs"]
mod scenario;

// Shared with bench_fanout so the scenario signature compiles here too;
// bench_v2 keeps `direct` steering (its realistic workload owns Swarmer flow).
#[allow(dead_code)]
#[path = "../bench_fanout/nav.rs"]
mod nav;

use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

use tide::core::HotspotPath;
use tide::map::TerrainMap;
use tide::rng::SplitMix64;
use tide_server::game::pacing::{Pace, TickPacer};
#[cfg(target_os = "linux")]
use tide_server::game::{deadline_timespec, mono_timespec, sleep_until_abs};
use tide_server::game::World;
use tide_server::net::NetStats;
use tide_server::udp::{bench_send, bench_support, flush_workers};

use cli::parse_args;
use metrics::{host, Data, Full};
use scenario::{apply_converge_jump, apply_jump, churn_step, seed_population, should_jump, think_step};
use sink::{FullSendSink, FullStats, PackSink};
use workload::{Rates, Workload};

fn ms(d: std::time::Duration) -> f64 { d.as_secs_f64() * 1000.0 }

fn hold_jump(m_idx: Option<usize>, period_ticks: usize) -> bool { m_idx.is_some_and(|mi| mi % period_ticks == 0) }
fn production_k(tick: u32) -> u64 { (tick / tide::core::core().hotspot.every_ticks) as u64 }

/// One measured full-send tick.
struct FullTick {
    full: f64, fanout: f64, flush: f64, barrier: f64, send_max: f64, session: f64, pack: f64, queue: f64, send: f64, scan: f64,
    calls: u64, messages: u64, segments: u64, attempted: u64, sent: u64, dropped: u64, errors: u64, tx_drops: u64, slow_kicks: u64, truncated: u64,
    queued: u64, neigh: u64, neigh_max: u32, viewers: u64, enters: u64, leaves: u64,
}

/// Receiver-side loss tolerance for the loopback discard sinks. Above this
/// the run is invalid: a full send gate must not claim 0 unintended drops
/// while the receiver discarded datagrams.
const SINK_LOSS_MAX: f64 = 0.001;

/// Receiver window is trusted only without surplus and within `max_loss`.
pub(crate) fn receiver_ok(sent: u64, recv: u64, max_loss: f64) -> bool { recv <= sent && 1.0 - recv as f64 / sent.max(1) as f64 <= max_loss }

fn main() {
    let cfg = parse_args();
    let load1_start = if cfg.paced { metrics::load1() } else { 0.0 };
    if cfg.seeds.len() > 1 {
        seeds::run_multi(&cfg);
        return;
    }
    let a = &cfg.args;
    let full = a.mode == "inline-send";
    // Topology is the single resolved budget: the same value metrics reports.
    rayon::ThreadPoolBuilder::new().num_threads(cfg.topo.workers).thread_name(|i| format!("bench-{i}")).build_global().expect("rayon pool");

    let map: TerrainMap = if a.terrain == "none" { TerrainMap::open() } else {
        TerrainMap::load(&a.terrain).unwrap_or_else(|e| { eprintln!("terrain: {e}"); std::process::exit(1) })
    };
    let bench_map = map.clone();
    let legal_cells: Vec<u32> = bench_map.cells.iter().enumerate().filter(|(_, c)| **c & 1 == 1).map(|(i, _)| i as u32).collect();
    let mut world = World::new_seeded(a.seed, map);
    world.udp = true;
    let mut rng = SplitMix64(a.seed ^ 0xB34D_C0DE_1234_5678);
    let mut path = HotspotPath::new(a.seed, &bench_map);
    let (mut bots, mut churn_slots, mut spots, mut conn) = seed_population(a, &mut world, &bench_map, &legal_cells, &mut rng, &path);
    let legacy = cfg.workload == "legacy";
    let rates = Rates::default();
    let mut wl = Workload::new(a.seed, rates, &bots, bench_map.clone());
    let mut seqs: Vec<AtomicU32> = (0..world.alive.len()).map(|_| AtomicU32::new(1)).collect();
    let mut churn_cursor = 0usize;
    let run_start = Instant::now(); let mut progress_at = run_start;

    // Full-send backend: production port sockets (no RX threads), one drained
    // discard sink per port, and a production Session per viewer slot. Slots
    // are reused by churn, so `players + churn headroom` covers every slot
    // `fanout` can hand us.
    let net = NetStats::default();
    let (mut ports, mut sinks, mut sessions) = (None, Vec::new(), Vec::new());
    if full {
        ports = Some(sender_bench::Ports::install(cfg.ports).unwrap_or_else(|e| { eprintln!("loopback ports: {e}"); std::process::exit(1) }));
        sinks = (0..cfg.ports).map(|_| sender_bench::DiscardSink::bind(32 << 20).unwrap_or_else(|e| { eprintln!("discard sink: {e}"); std::process::exit(1) })).collect();
        let n = world.alive.len() + a.players / 5 + 64;
        sessions = (0..n).map(|v| bench_support::new_session(v as u32 + 1, sinks[v % sinks.len()].addr(), v % cfg.ports)).collect();
    }

    let (mut sim_ms, mut grid_ms, mut fan_ms, mut tot_ms) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    let (mut scan_worker_ms, mut pack_worker_ms) = (Vec::new(), Vec::new());
    let (mut tick_payload, mut tick_wire, mut tick_dgrams, mut tick_neigh_avg) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    let mut input_series: Vec<f64> = Vec::new();
    let (mut max_neigh, mut enters, mut leaves, mut truncated, mut truncated_rel) = (0u32, 0u64, 0u64, 0u64, 0u64);
    // Full-send series and totals.
    let (mut f_full, mut f_fanout, mut f_flush, mut f_barrier, mut f_send_max, mut f_session, mut f_pack, mut f_queue, mut f_send) = (Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new());
    let (mut t_calls, mut t_messages, mut t_segments, mut t_attempted, mut t_sent, mut t_dropped, mut t_neigh_max) = (0u64, 0u64, 0u64, 0u64, 0u64, 0u64, 0u32);
    let (mut t_tx_drops, mut t_slow, mut t_trunc, mut t_acked, mut t_errors) = (0u64, 0u64, 0u64, 0u64, 0u64);
    let (mut t_neigh, mut t_viewers, mut t_enters, mut t_leaves, mut warm_sink): (u64, u64, u64, u64, Option<(u64, u64)>) = (0, 0, 0, 0, None); // measured-tick sink scope

    // Real-wall pacing (B10): start at the first measured tick; warmup is unpaced.
    #[cfg(target_os = "linux")]
    let mut pace_mono0: Option<libc::timespec> = None;
    let mut pacer: Option<TickPacer> = None;
    let mut paced_ticks: Vec<paced::PacedTick> = Vec::new();
    let mut paced_origin: Option<Instant> = None;
    let mut pace_stopped: Option<&'static str> = None;

    for iter in 0..a.warmup + a.ticks {
        let warm = iter < a.warmup;
        if full && iter == a.warmup {
            warm_sink = Some(sinks.iter().map(|s| s.quiesce()).fold((0, 0), |x, y| (x.0 + y.0, x.1 + y.1)));
        }
        let iter_start = Instant::now(); // after the one-time sink quiesce: not tick work
        // Sample the monotonic base with the origin so deadlines skip warmup drift.
        if cfg.paced && !warm && pacer.is_none() {
            paced_origin = Some(iter_start);
            pacer = Some(TickPacer::production(iter_start));
            #[cfg(target_os = "linux")]
            { pace_mono0 = Some(mono_timespec()); }
        }
        let m_idx = if warm { None } else { Some(iter - a.warmup) };
        let tick_no = world.tick;
        if iter == a.warmup { wl.reset_stats(); }
        let hold = a.scenario == "hold";
        // `hold` owns the hotspot schedule (one jump per period): skip the mirror
        // sync and pin `big_k` so production's 1200-tick schedule cannot add a jump.
        if !hold { while path.k < world.big_k { path.advance(&bench_map); spots.push((path.x as f32, path.y as f32)); } }
        let jump = if hold { hold_jump(m_idx, cfg.period_ticks) } else { should_jump(&a.scenario, m_idx, a.ticks) };
        let converge = matches!(a.scenario.as_str(), "converge" | "hold");
        if jump && converge {
            apply_converge_jump(&mut world, &mut bots, &bench_map, &mut path, &mut spots);
        } else if jump {
            apply_jump(&mut world, &mut bots, &bench_map, &mut rng, &mut path, &mut spots);
        }
        let cur_spot = spots[path.k as usize];
        churn_step(&mut world, &mut bots, &mut churn_slots, &mut churn_cursor, &bench_map, &legal_cells, &mut rng, &mut conn, tick_no);
        if seqs.len() < world.alive.len() { seqs.resize_with(world.alive.len(), || AtomicU32::new(1)); }
        think_step(&mut world, &mut bots, &bench_map, &legal_cells, &mut rng, cur_spot, jump, converge, None, tick_no, legacy);

        // Timed server tick: input/actions + simulate + grid/encode + production fanout core.
        if hold { world.big_k = production_k(world.tick); }
        if !legacy { wl.prepare(cur_spot, path.k); }
        let msgs = if legacy { Vec::new() } else { wl.generate(&mut world, &bots, tick_no, cur_spot, path.k) };
        let d0 = Instant::now();
        if !msgs.is_empty() { world.bench_drain_msgs(msgs); }
        let input_ms = ms(d0.elapsed()); // production drain only; generation is loadgen
        let t0 = Instant::now();
        world.simulate();
        let t1 = Instant::now();
        world.encode_and_grid();
        let t2 = Instant::now();
        if !legacy { wl.observe(&world, tick_no); }
        if full && !legacy { wl.ack(&mut world.views, world.alive.len(), tick_no); }
        let t3 = Instant::now(); // fanout start: observe/ack are loadgen bookkeeping, not fanout
        let mut pack_tick = None;
        let mut full_tick: Option<FullTick> = None;
        let fan_end;
        if full {
            let b0 = bench_send();
            let (d0, k0, tr0) = (net.tx_drops.load(Ordering::Relaxed), net.slow_kicks.load(Ordering::Relaxed), net.pack_truncated.load(Ordering::Relaxed));
            let (sk, tf0) = (FullSendSink { sessions: &sessions, net: &net, st: FullStats::default() }, Instant::now());
            world.bench_fanout_with_sink(&sk);
            let tf1 = Instant::now();
            flush_workers(&net);
            let tf2 = Instant::now();
            let b1 = bench_send();
            let acked: u64 = if legacy { world.views.iter_mut().map(|v| bench_support::ack_all(&mut v.rel) as u64).sum() } else { 0 };
            fan_end = tf2;
            if !warm {
                let d = |x: u64, y: u64| y.saturating_sub(x);
                let flush_ms = ms(tf2 - tf1);
                let send_max_ms = b1.flush_send_max_ns as f64 / 1e6;
                let nv = sk.st.viewers.load(Ordering::Relaxed);
                let scan_ms = {
                    let ns = sk.st.scan_ns.load(Ordering::Relaxed);
                    let n = sk.st.scan_n.load(Ordering::Relaxed);
                    ns as f64 / 1e6 * nv.max(1) as f64 / n.max(1) as f64
                };
                let f = FullTick {
                    full: ms(tf2 - tf0), fanout: ms(tf1 - tf0), flush: flush_ms, barrier: (flush_ms - send_max_ms).max(0.0), send_max: send_max_ms, scan: scan_ms,
                    session: d(b0.session_ns, b1.session_ns) as f64 / 1e6, pack: d(b0.pack_ns, b1.pack_ns) as f64 / 1e6,
                    queue: d(b0.queue_ns, b1.queue_ns) as f64 / 1e6, send: d(b0.send_ns, b1.send_ns) as f64 / 1e6,
                    calls: d(b0.calls, b1.calls), messages: d(b0.messages, b1.messages), segments: d(b0.segments, b1.segments),
                    attempted: d(b0.attempted, b1.attempted), sent: d(b0.sent, b1.sent), dropped: d(b0.dropped, b1.dropped), errors: d(b0.errors, b1.errors),
                    tx_drops: d(d0, net.tx_drops.load(Ordering::Relaxed)), slow_kicks: d(k0, net.slow_kicks.load(Ordering::Relaxed)),
                    truncated: d(tr0, net.pack_truncated.load(Ordering::Relaxed)), queued: sk.st.queued.load(Ordering::Relaxed),
                    neigh: sk.st.neigh.load(Ordering::Relaxed), neigh_max: sk.st.neigh_max.load(Ordering::Relaxed), viewers: sk.st.viewers.load(Ordering::Relaxed),
                    enters: sk.st.enters.load(Ordering::Relaxed), leaves: sk.st.leaves.load(Ordering::Relaxed),
                };
                t_acked += acked;
                full_tick = Some(f);
            }
        } else {
            let sk = PackSink::new(&seqs);
            world.bench_fanout_with_sink(&sk);
            fan_end = Instant::now();
            if !warm {
                pack_tick = Some((
                    ms(fan_end - t3), sk.st.payload.load(Ordering::Relaxed), sk.st.wire.load(Ordering::Relaxed), sk.st.segs.load(Ordering::Relaxed),
                    sk.st.neigh.load(Ordering::Relaxed), sk.st.neigh_max.load(Ordering::Relaxed), sk.st.viewers.load(Ordering::Relaxed),
                    sk.st.enters.load(Ordering::Relaxed), sk.st.leaves.load(Ordering::Relaxed), sk.st.scan_ns.load(Ordering::Relaxed),
                    sk.st.scan_n.load(Ordering::Relaxed), sk.st.pack_ns.load(Ordering::Relaxed), sk.st.pack_n.load(Ordering::Relaxed),
                    sk.st.truncated.load(Ordering::Relaxed), sk.st.truncated_rel.load(Ordering::Relaxed),
                ));
            }
        }
        world.end_tick();
        let cur_fan = full_tick.as_ref().map(|f| f.full).unwrap_or(0.0);
        let cur_wire = full_tick.as_ref().map(|f| f.queued + 28 * f.segments).unwrap_or(0);

        if !warm {
            input_series.push(if legacy { 0.0 } else { input_ms });
            sim_ms.push(ms(t1 - t0));
            grid_ms.push(ms(t2 - t1));
            tot_ms.push(ms(fan_end - t0) + input_ms - ms(t3 - t2)); // production drain+sim+grid+fanout; excludes loadgen observe/ack
            let viewers = |n: u64| n.max(1) as f64;
            if let Some(p) = pack_tick {
                let (fan, payload, wire, segs, neigh, nmax, nv, en, lv, scan_ns, scan_n, pack_ns, pack_n, trunc, trunc_rel) = p;
                let phase = |ns: u64, n: u64| ns as f64 / 1e6 * viewers(nv) / n.max(1) as f64;
                fan_ms.push(fan); scan_worker_ms.push(phase(scan_ns, scan_n)); pack_worker_ms.push(phase(pack_ns, pack_n));
                tick_payload.push(payload); tick_wire.push(wire); tick_dgrams.push(segs); tick_neigh_avg.push(neigh as f64 / viewers(nv));
                max_neigh = max_neigh.max(nmax); enters += en; leaves += lv; truncated += trunc; truncated_rel += trunc_rel;
            }
            if let Some(f) = full_tick {
                f_full.push(f.full); f_fanout.push(f.fanout); f_flush.push(f.flush); f_barrier.push(f.barrier); f_send_max.push(f.send_max);
                f_session.push(f.session); f_pack.push(f.pack); f_queue.push(f.queue); f_send.push(f.send);
                t_calls += f.calls; t_messages += f.messages; t_segments += f.segments; t_attempted += f.attempted; t_sent += f.sent;
                t_dropped += f.dropped; t_errors += f.errors; t_tx_drops += f.tx_drops; t_slow += f.slow_kicks; t_trunc += f.truncated; truncated += f.truncated;
                t_neigh += f.neigh; t_viewers += f.viewers; t_enters += f.enters; t_leaves += f.leaves; t_neigh_max = t_neigh_max.max(f.neigh_max);
                // Shared series uses fanout wall (not +flush), as pack mode does.
                fan_ms.push(f.fanout); scan_worker_ms.push(f.scan); pack_worker_ms.push(f.pack); tick_payload.push(f.queued);
                tick_wire.push(f.queued + 28 * f.segments); tick_dgrams.push(f.segments); tick_neigh_avg.push(f.neigh as f64 / viewers(f.viewers));
                max_neigh = max_neigh.max(f.neigh_max); enters += f.enters; leaves += f.leaves;
            }
        }
        if progress_at.elapsed().as_millis() >= 1000 { eprintln!("[{}] {}/{} ticks {:.1}s", cfg.profile, iter + 1, a.warmup + a.ticks, run_start.elapsed().as_secs_f64()); progress_at = Instant::now(); }

        if !warm && cfg.paced {
            let origin = paced_origin.unwrap();
            let p = pacer.as_mut().unwrap();
            let work_end = Instant::now();
            let (late, rebased) = match p.advance(work_end) {
                Pace::OnTime { deadline } => {
                    #[cfg(target_os = "linux")]
                    sleep_until_abs(&deadline_timespec(pace_mono0.unwrap(), origin, deadline));
                    #[cfg(not(target_os = "linux"))]
                    std::thread::sleep(deadline.saturating_duration_since(Instant::now()));
                    (false, false)
                }
                Pace::Late { rebased } => (true, rebased),
            };
            paced_ticks.push(paced::PacedTick {
                end_ms: ms(work_end - origin), tick_ms: ms(Instant::now() - iter_start),
                work_ms: ms(work_end - iter_start), fan_ms: cur_fan, wire: cur_wire, late, rebased,
            });
            if origin.elapsed() > Duration::from_secs(cfg.pace_cap_s) && iter + 1 < a.warmup + a.ticks {
                pace_stopped = Some("cap");
                break;
            }
        }
    }
    if full && !legacy { for v in world.views.iter().take(world.alive.len()) { let (d, b) = bench_support::out_len(&v.rel); wl.stats.depth_max = wl.stats.depth_max.max(d as u64); wl.stats.queued_max = wl.stats.queued_max.max(b as u64); } } // final post-send peak

    let pace_end = Instant::now();
    let full_data = if full {
        let (mut sink_dgrams, mut sink_bytes) = (0u64, 0u64);
        for s in &mut sinks { let (d, b) = s.finish(); sink_dgrams += d; sink_bytes += b; }
        if let Some((wd, wb)) = warm_sink {
            sink_dgrams -= wd;
            sink_bytes -= wb;
        }
        let (p, sink_rcvbuf) = (ports.as_ref().unwrap(), sinks.iter().map(|s| s.recv_buf()).fold((usize::MAX, 0), |a, b| (a.0.min(b.0), a.1.max(b.1))));
        let (sink_missing, delivered) = (t_segments.saturating_sub(sink_dgrams), if t_segments == 0 { 1.0 } else { sink_dgrams as f64 / t_segments as f64 });
        let mut invalid = Vec::new();
        if t_dropped > 0 { invalid.push(format!("sender dropped {} segments", t_dropped)); }
        if t_tx_drops > 0 { invalid.push(format!("tx_drops {}", t_tx_drops)); }
        if t_slow > 0 { invalid.push(format!("slow_kicks {}", t_slow)); }
        if t_trunc > 0 { invalid.push(format!("pack_truncated {}", t_trunc)); }
        if t_errors > 0 { invalid.push(format!("send errors {}", t_errors)); }
        if !receiver_ok(t_segments, sink_dgrams, SINK_LOSS_MAX) { invalid.push(format!("receiver untrusted: sent {t_segments} recv {sink_dgrams}")); }
        let valid = invalid.is_empty();
        Some(Full {
            full: &f_full, fanout: &f_fanout, flush: &f_flush, barrier: &f_barrier, send_max: &f_send_max,
            session: &f_session, pack: &f_pack, queue: &f_queue, send: &f_send,
            calls: t_calls, messages: t_messages, segments: t_segments, attempted: t_attempted,
            sent: t_sent, dropped: t_dropped, errors: t_errors, tx_drops: t_tx_drops, slow_kicks: t_slow,
            truncated: t_trunc, neigh: t_neigh, neigh_max: t_neigh_max, viewers: t_viewers,
            enters: t_enters, leaves: t_leaves, ports: cfg.ports,
            sndbuf: p.sndbuf(), rcvbuf: p.rcvbuf(), sink_rcvbuf, sink_dgrams, sink_bytes,
            sink_missing, delivered, sessions: sessions.len(), acked: if legacy { t_acked } else { wl.stats.acked },
            reliable: (!legacy).then_some((wl.stats.depth_max, wl.stats.resends, wl.stats.queued_max)),
            valid, invalid_reason: if valid { None } else { Some(invalid.join("; ")) },
        })
    } else { None };

    let paced_run = pacer.as_ref().map(|p| paced::PacedRun { ticks: &paced_ticks, elapsed_ms: paced_origin.map(|o| ms(pace_end - o)).unwrap_or(0.0),
        stopped: pace_stopped, planned: a.ticks, rebase_ticks: p.rebase_ticks(), load1_start });
    let data = Data {
        sim: &sim_ms, grid: &grid_ms, fan: &fan_ms, tot: &tot_ms, scan: &scan_worker_ms, pack: &pack_worker_ms,
        payload: &tick_payload, wire: &tick_wire, dgrams: &tick_dgrams, neigh_avg: &tick_neigh_avg,
        neigh_max: max_neigh, enters, leaves, truncated, truncated_rel, full: full_data.as_ref(), paced: paced_run.as_ref(),
        periods: cfg.periods, period_ticks: cfg.period_ticks, converge_window: cfg.converge_window,
        input: &input_series, workload: &wl.stats,
    };
    metrics::emit(&cfg, &data, &host());
}


#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;
    use std::sync::{Arc, Mutex};
    use tide_server::net::{ConnShared, Outbox, Peer};

    #[derive(Debug, PartialEq)]
    struct Row { payload: u64, segments: u64, neighbors: u64, enters: u64, leaves: u64 }

    fn world(n: usize) -> World {
        let mut w = World::new_seeded(7, TerrainMap::open());
        w.udp = true;
        for i in 0..n {
            let peer = Peer::Tcp(Arc::new(ConnShared { out: Mutex::new(Outbox::default()), kill: AtomicBool::new(false) }));
            w.add_player(i as u32, peer, "p");
            w.xs[i] = 100.0 + (i % 8) as f32 * 20.0;
            w.ys[i] = 100.0 + (i / 8) as f32 * 20.0;
        }
        w
    }

    /// Run pack and inline-send in lockstep on two identical worlds, one row
    /// per tick, plus `(fanout, flush, full, max worker send)` per full tick.
    /// Counter-level parity only: packed DATA headers are not compared.
    /// `PackSink` now stamps the post-queue `rel_next` like `send_tick` (fixed
    /// on core main); a byte-level header assertion remains follow-up.
    #[allow(clippy::type_complexity)]
    fn rows(n: usize) -> (Vec<Row>, Vec<Row>, Vec<(f64, f64, f64, f64)>) {
        let (mut a, mut b) = (world(n), world(n));
        let sink = sender_bench::DiscardSink::bind(1 << 20).unwrap();
        let ss: Vec<_> = (0..n).map(|v| bench_support::new_session(b.ids[v], sink.addr(), 0)).collect();
        let seqs: Vec<AtomicU32> = (0..n).map(|_| AtomicU32::new(1)).collect();
        let net = NetStats::default();
        let (mut p, mut f, mut ph) = (Vec::new(), Vec::new(), Vec::new());
        // 8 ticks advance world ticks through two full survey rounds (every 4).
        for t in 0..8 {
            // Churn at the start of tick 1: later surveys (every 4 ticks) must
            // emit LEAVE for the removed slot, so parity is not vacuous.
            if t == 1 { a.remove_player(0); b.remove_player(0); }
            a.simulate(); a.encode_and_grid();
            b.simulate(); b.encode_and_grid();
            let ps = PackSink::new(&seqs);
            a.bench_fanout_with_sink(&ps);
            p.push(Row { payload: ps.st.payload.load(Ordering::Relaxed), segments: ps.st.segs.load(Ordering::Relaxed),
                neighbors: ps.st.neigh.load(Ordering::Relaxed), enters: ps.st.enters.load(Ordering::Relaxed), leaves: ps.st.leaves.load(Ordering::Relaxed) });
            let b0 = bench_send();
            let fs = FullSendSink { sessions: &ss, net: &net, st: FullStats::default() };
            let t0 = Instant::now();
            b.bench_fanout_with_sink(&fs);
            let t1 = Instant::now();
            flush_workers(&net);
            let t2 = Instant::now();
            let b1 = bench_send();
            f.push(Row { payload: fs.st.queued.load(Ordering::Relaxed), segments: b1.segments - b0.segments,
                neighbors: fs.st.neigh.load(Ordering::Relaxed), enters: fs.st.enters.load(Ordering::Relaxed), leaves: fs.st.leaves.load(Ordering::Relaxed) });
            ph.push((ms(t1 - t0), ms(t2 - t1), ms(t2 - t0), b1.flush_send_max_ns as f64 / 1e6));
            b.views.iter_mut().for_each(|v| { bench_support::ack_all(&mut v.rel); });
            a.end_tick(); b.end_tick();
        }
        (p, f, ph)
    }

    #[test]
    fn pack_and_full_send_parity_determinism_and_phase_identity() {
        sender_bench::Ports::install(1).unwrap();
        let (p1, f1, ph) = rows(32);
        let (p2, f2, _) = rows(32);
        assert_eq!(p1, f1, "pack vs full-send per-tick content series");
        assert_eq!((&p1, &f1), (&p2, &f2), "repeat runs are deterministic");
        let sum = |r: &[Row], f: fn(&Row) -> u64| r.iter().map(f).sum::<u64>();
        assert!(sum(&p1, |r| r.enters) > 0 && sum(&p1, |r| r.leaves) > 0, "parity covers enters and leaves");
        assert!(sum(&p1, |r| r.neighbors) > 0 && sum(&p1, |r| r.segments) > 0 && sum(&p1, |r| r.payload) > 0);
        for (fan, flush, full, send_max) in ph {
            assert!((full - fan - flush).abs() <= 1e-6 * full.max(1.0), "full = fanout + flush: {full} vs {fan}+{flush}");
            assert!(flush - send_max >= -1e-6, "join wait is nonnegative: flush {flush} max send {send_max}");
        }
    }

    #[test]
    fn hold_schedule_has_one_jump_per_period_and_pins_production_k() {
        assert_eq!((super::hold_jump(Some(0), 1200), super::hold_jump(Some(1200), 1200), super::hold_jump(Some(1201), 1200), super::hold_jump(None, 1200), super::production_k(0), super::production_k(1199), super::production_k(1200), super::production_k(2400)), (true, true, false, false, 0, 0, 1, 2));
    }
}
