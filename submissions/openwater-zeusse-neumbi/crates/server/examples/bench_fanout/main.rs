//! Deterministic synthetic fan-out benchmark (Step 01, plan section 1.2).
//!
//! Drives the exact production hot path (`World::simulate`,
//! `World::encode_and_grid`, parallel `game::build_view`, and
//! `udp::Packer` into `DGRAM_MAX` GSO segments) at official crowd density.
//! No sockets except in `--mode send-null`.
//!
//! Modules: `cli` (flags), `scenario` (bots/kinematics), `metrics`
//! (stats, wire accounting, output). This file is the entry point,
//! counting-allocator wrapper, tick loop, and worker orchestration.

mod cli;
mod metrics;
mod scenario;

use rayon::prelude::*;
use std::cell::RefCell;
use std::sync::Arc;
use std::time::Instant;
use tide::core::HotspotPath;
use tide::map::TerrainMap;
use tide::rng::SplitMix64;
use tide::udp::{split_frames, DATA_HDR, DGRAM_MAX};
use tide_server::game::{build_view, FanCtx, Tl, World};
use tide_server::udp::{chunk_broadcast, Packer, StateOut};

use cli::parse_args;
use metrics::build_report;
use scenario::{apply_jump, churn_step, seed_population, should_jump, think_step};

// ------------------------------------------------------------ counting allocator

#[cfg(feature = "count-allocs")]
mod counting {
    use std::alloc::{GlobalAlloc, Layout, System};
    use std::sync::atomic::{AtomicU64, Ordering};

    pub static ALLOCS: AtomicU64 = AtomicU64::new(0);
    pub static BYTES: AtomicU64 = AtomicU64::new(0);

    pub struct CountingAlloc;
    unsafe impl GlobalAlloc for CountingAlloc {
        #[inline]
        unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
            ALLOCS.fetch_add(1, Ordering::Relaxed);
            BYTES.fetch_add(layout.size() as u64, Ordering::Relaxed);
            unsafe { System.alloc(layout) }
        }
        #[inline]
        unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
            unsafe { System.dealloc(ptr, layout) }
        }
    }
    #[global_allocator]
    static GLOBAL: CountingAlloc = CountingAlloc;

    pub fn reset() {
        ALLOCS.store(0, Ordering::Relaxed);
        BYTES.store(0, Ordering::Relaxed);
    }
    pub fn snapshot() -> (u64, u64) {
        (ALLOCS.load(Ordering::Relaxed), BYTES.load(Ordering::Relaxed))
    }
}

thread_local! {
    static BENCH_TL: RefCell<Tl> = RefCell::new(Tl::default());
}

/// Count framed messages in a byte stream (cpu-mode wire estimate).
fn count_frames_light(buf: &[u8]) -> u64 {
    let (mut n, mut p) = (0u64, 0usize);
    while p + 2 <= buf.len() {
        let len = 2 + u16::from_le_bytes([buf[p], buf[p + 1]]) as usize;
        if len < 2 || p + len > buf.len() {
            break;
        }
        n += 1;
        p += len;
    }
    n
}

// ------------------------------------------------------------ main

fn main() {
    let args = parse_args();

    rayon::ThreadPoolBuilder::new()
        .num_threads(args.workers)
        .thread_name(|i| format!("bench-{i}"))
        .build_global()
        .expect("rayon pool");

    let map: TerrainMap = if args.terrain == "none" {
        TerrainMap::open()
    } else {
        match TerrainMap::load(&args.terrain) {
            Ok(m) => m,
            Err(e) => {
                eprintln!("terrain: {e}");
                std::process::exit(1);
            }
        }
    };
    let bench_map = map.clone();
    let legal_cells: Vec<u32> = bench_map.cells.iter().enumerate().filter(|(_, c)| **c & 1 == 1).map(|(i, _)| i as u32).collect();

    // Deterministic: seed every world RNG stream from --seed (production
    // World::new keeps its wall-clock mixing).
    let mut world = World::new_seeded(args.seed, map);
    world.udp = true;

    let mut rng = SplitMix64(args.seed ^ 0xB3_4D_C0DE_1234_5678);
    let mut path = HotspotPath::new(args.seed, &bench_map);
    let (mut bots, mut churn_slots, mut spots, mut conn) =
        seed_population(&args, &mut world, &bench_map, &legal_cells, &mut rng, &path);

    let null_sock = if args.mode == "send-null" {
        Some(std::net::UdpSocket::bind("127.0.0.1:0").expect("null socket"))
    } else {
        None
    };
    let discard: std::net::SocketAddr = "127.0.0.1:9".parse().unwrap();

    let mut seqs: Vec<u32> = vec![1; world.alive.len()];
    let mut pack_bufs: Vec<Vec<u8>> = vec![Vec::new(); world.alive.len()];

    let mut sim_ms: Vec<f64> = Vec::new();
    let mut grid_ms: Vec<f64> = Vec::new();
    let mut fan_ms: Vec<f64> = Vec::new();
    let mut tot_ms: Vec<f64> = Vec::new();
    let mut tick_wire: Vec<u64> = Vec::new();
    let mut tick_dgrams: Vec<u64> = Vec::new();
    let mut tick_neigh_avg: Vec<f64> = Vec::new();
    let mut max_neigh: u32 = 0;
    let mut enters_tot: u64 = 0;
    let mut leaves_tot: u64 = 0;
    #[allow(unused_mut)]
    let (mut alloc_tot, mut alloc_bytes_tot) = (0u64, 0u64);
    let mut churn_cursor: usize = 0;

    let total_iters = args.warmup + args.ticks;
    for iter in 0..total_iters {
        let warm = iter < args.warmup;
        let m_idx = if warm { None } else { Some(iter - args.warmup) };
        let tick_no = world.tick;

        // Keep the bench mirror in sync with the world's hotspot schedule:
        // simulate() advances world.big on its own period boundary (also
        // during warmup), which the mirror must follow even in `steady`.
        while path.k < world.big_k {
            path.advance(&bench_map);
            spots.push((path.x as f32, path.y as f32));
        }
        // Scenario hotspot jumps (bench mirror path + world's active hotspot).
        let jump = should_jump(&args.scenario, m_idx, args.ticks);
        if jump {
            apply_jump(&mut world, &mut bots, &bench_map, &mut rng, &mut path, &mut spots);
        }
        let cur_spot = spots[path.k as usize];

        // ---- bot think: churn + directions/actions, untimed server work ----
        churn_step(&mut world, &mut bots, &mut churn_slots, &mut churn_cursor, &bench_map, &legal_cells, &mut rng, &mut conn, tick_no);
        // Ensure per-slot bench vectors cover any reused/grown slot.
        if seqs.len() < world.alive.len() {
            seqs.resize(world.alive.len(), 1);
            pack_bufs.resize_with(world.alive.len(), Vec::new);
        }
        think_step(&mut world, &mut bots, &bench_map, &legal_cells, &mut rng, cur_spot, jump, tick_no);

        // ---- timed server tick ----
        #[cfg(feature = "count-allocs")]
        counting::reset();
        let t0 = Instant::now();
        world.simulate();
        let t1 = Instant::now();
        world.encode_and_grid();
        let t2 = Instant::now();

        let bcast_arc = Arc::new(std::mem::take(&mut world.bcast));
        let bchunks = if args.mode == "cpu" { Vec::new() } else { chunk_broadcast(&bcast_arc) };
        world.grid.work_cells.clear();
        world.grid.work_cells.extend_from_slice(&world.grid.dirty);
        {
            let cells = &world.grid.cells;
            world
                .grid
                .work_cells
                .par_sort_unstable_by_key(|&c| std::cmp::Reverse(cells[c as usize].len));
        }
        let ctx = FanCtx {
            tick: tick_no,
            alive: &world.alive,
            ids: &world.ids,
            xs: &world.xs,
            ys: &world.ys,
            states: &world.states,
            layers: &world.layers,
            move_seq: &world.move_seq,
            names: &world.names,
            chat_idx: &world.chat_idx,
            chats: &world.chats,
            bob: &world.bob,
            grid: &world.grid,
            bcast: &bcast_arc,
            udp: true,
            hist_x: &world.hist_x,
            hist_y: &world.hist_y,
            hist_id: &world.hist_id,
            join_tick: &world.join_tick,
            dead_ring: &world.dead_ring,
            chat_ring: &world.chat_ring,
        };
        // Phase 2.4: spatial-order LPT scheduling + single-copy direct
        // packing, mirroring production `fanout()`/`send_tick` exactly:
        // viewers in grid-cell order (densest first) pulled through an
        // atomic cursor; per viewer, build_view fills thread-local
        // spans and the Packer streams STATE records from grid order.
        if seqs.len() < world.views.len() {
            seqs.resize(world.views.len(), 1);
            pack_bufs.resize_with(world.views.len(), Vec::new);
        }
        use std::sync::atomic::{AtomicU32, AtomicU64, AtomicUsize, Ordering};
        let (wire_a, dg_a, e_a, l_a, ns_a, nn_a) =
            (AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0), AtomicU64::new(0));
        let nm_a = AtomicU32::new(0);
        let cursor = AtomicUsize::new(0);
        let units: &[u32] = &world.grid.work_cells;
        let items: &[u32] = &world.grid.items;
        let cells_meta = &world.grid.cells;
        // SAFETY: grid.items is a permutation of the alive slots, cell
        // units partition it and are claimed once via the cursor, so
        // views/seqs/pack_bufs slot accesses below are disjoint.
        let views_ptr = world.views.as_mut_ptr() as usize;
        let seqs_ptr = seqs.as_mut_ptr() as usize;
        let bufs_ptr = pack_bufs.as_mut_ptr() as usize;
        let null_sock_ref = &null_sock;
        (0..args.workers.max(1) * 2).into_par_iter().for_each(|_| {
            // Local accumulation, merged into shared totals once per task.
            let (mut wl, mut dgl, mut el, mut ll, mut nsl, mut nnl, mut nml) = (0u64, 0u64, 0u64, 0u64, 0u64, 0u64, 0u32);
            loop {
                let i = cursor.fetch_add(1, Ordering::Relaxed);
                if i >= units.len() {
                    break;
                }
                let meta = &cells_meta[units[i] as usize];
                let (a, b) = (meta.off, meta.off + meta.len);
                for k in a..b {
                    let slot = items[k as usize] as usize;
                    if !ctx.alive[slot] {
                        continue;
                    }
                    BENCH_TL.with(|tl| {
                        let tl = &mut *tl.borrow_mut();
                        // SAFETY: see views_ptr note above.
                        let view = unsafe { &mut *(views_ptr as *mut tide_server::game::View).add(slot) };
                        let nsent = build_view(slot, view, &ctx, tl);
                        el += tl.enters.len() as u64;
                        ll += tl.leaves.len() as u64;
                        nsl += nsent as u64;
                        nnl += 1;
                        nml = nml.max(nsent);
                        if args.mode == "cpu" {
                            // No-Packer wire estimate (pre-2.4 cpu semantics):
                            // frame bytes + REL_HDR per reliable frame.
                            let rel_frames = (count_frames_light(&view.events) + count_frames_light(&tl.rel_buf)) as usize;
                            let payload = view.events.len() + tl.rel_buf.len() + tl.bob_buf.len()
                                + nsent as usize * tide::proto::STATE_RECORD + 21 + bcast_arc.len()
                                + rel_frames * 6 + DATA_HDR;
                            let dg = ((payload + DGRAM_MAX - 1) / DGRAM_MAX).max(1) as u64;
                            wl += payload as u64 + dg * 28;
                            dgl += dg;
                            view.events.clear();
                            return;
                        }
                        // SAFETY: disjoint per-slot bench state.
                        let seq = unsafe { &mut *(seqs_ptr as *mut u32).add(slot) };
                        let buf_slot = unsafe { &mut *(bufs_ptr as *mut Vec<u8>).add(slot) };
                        let mut buf = std::mem::take(buf_slot);
                        buf.clear();
                        let id = ctx.ids[slot];
                        let mut pk = Packer::new(buf, (id, 1, tick_no, *seq));
                        split_frames(&view.events, |c| { pk.rel(*seq, c); *seq += 1; });
                        for chunk in &bchunks { pk.rel(*seq, chunk); *seq += 1; }
                        split_frames(&tl.rel_buf, |c| { pk.rel(*seq, c); *seq += 1; });
                        let out = StateOut {
                            spans: &tl.state_spans,
                            rec: &ctx.grid.rec,
                            bob_frames: &tl.bob_buf,
                            tick: tick_no,
                            move_seq: ctx.move_seq[slot],
                            x: ctx.xs[slot],
                            y: ctx.ys[slot],
                            state: ctx.states[slot],
                            layer: ctx.layers[slot],
                        };
                        pk.push_state_spans(out.tick, out.spans, out.rec);
                        pk.unrel(out.bob_frames);
                        pk.push_tick_end(out.tick, out.move_seq, out.x, out.y, out.state, out.layer);
                        let (buf, segs) = pk.finish();
                        let w = buf.len() as u64 + (segs as u64) * 28; // +28 IPv4/UDP header per datagram
                        wl += w;
                        dgl += segs as u64;
                        if let Some(sock) = null_sock_ref {
                            for chunk in buf.chunks(DGRAM_MAX) {
                                let _ = sock.send_to(chunk, discard);
                            }
                        }
                        *buf_slot = buf;
                        view.events.clear();
                        view.out.clear();
                    });
                }
            }
            wire_a.fetch_add(wl, Ordering::Relaxed);
            dg_a.fetch_add(dgl, Ordering::Relaxed);
            e_a.fetch_add(el, Ordering::Relaxed);
            l_a.fetch_add(ll, Ordering::Relaxed);
            ns_a.fetch_add(nsl, Ordering::Relaxed);
            nn_a.fetch_add(nnl, Ordering::Relaxed);
            nm_a.fetch_max(nml, Ordering::Relaxed);
        });
        let (mut wire, mut dgrams, mut enters, mut leaves, mut neigh_sum, mut neigh_n, mut neigh_max_tick) = (
            wire_a.into_inner(), dg_a.into_inner(), e_a.into_inner(), l_a.into_inner(),
            ns_a.into_inner(), nn_a.into_inner(), nm_a.into_inner(),
        );
        let _ = (&mut wire, &mut dgrams, &mut enters, &mut leaves, &mut neigh_sum, &mut neigh_n, &mut neigh_max_tick);
        world.end_tick();
        let t3 = Instant::now();
        #[cfg(feature = "count-allocs")]
        {
            let (a, b) = counting::snapshot();
            if !warm {
                alloc_tot += a;
                alloc_bytes_tot += b;
            }
        }
        #[cfg(not(feature = "count-allocs"))]
        { let _ = (&alloc_tot, &alloc_bytes_tot); }

        if !warm {
            sim_ms.push((t1 - t0).as_secs_f64() * 1000.0);
            grid_ms.push((t2 - t1).as_secs_f64() * 1000.0);
            fan_ms.push((t3 - t2).as_secs_f64() * 1000.0);
            tot_ms.push((t3 - t0).as_secs_f64() * 1000.0);
            tick_wire.push(wire);
            tick_dgrams.push(dgrams);
            tick_neigh_avg.push(if neigh_n > 0 { neigh_sum as f64 / neigh_n as f64 } else { 0.0 });
            max_neigh = max_neigh.max(neigh_max_tick);
            enters_tot += enters;
            leaves_tot += leaves;
        }
    }

    // ------------------------------------------------------------ metrics
    #[cfg(feature = "count-allocs")]
    let ticks_f = args.ticks.max(1) as f64;
    #[cfg(feature = "count-allocs")]
    let (allocs_pt, alloc_bytes_pt): (Option<u64>, Option<u64>) = (
        Some((alloc_tot as f64 / ticks_f).round() as u64),
        Some((alloc_bytes_tot as f64 / ticks_f).round() as u64),
    );
    #[cfg(not(feature = "count-allocs"))]
    let (allocs_pt, alloc_bytes_pt): (Option<u64>, Option<u64>) = (None, None);

    let report = build_report(
        &args, &sim_ms, &grid_ms, &fan_ms, &tot_ms,
        &tick_wire, &tick_dgrams, &tick_neigh_avg, max_neigh,
        enters_tot, leaves_tot, allocs_pt, alloc_bytes_pt,
    );
    if args.json {
        report.print_json(&args);
    } else {
        report.print_human(&args);
    }
}
