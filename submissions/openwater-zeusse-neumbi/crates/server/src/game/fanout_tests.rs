//! Bench v2 B1 (#80): work-unit properties and `ProdSink` UDP/TCP parity
//! against frozen sequential copies of the pre-refactor delivery paths.

use super::aoi::build_view;
use super::fanout::{build_work_units, exec_steady_chunk, parse_chunks, parse_split_mode, steady_chunks, FanSink, ProdSink, SplitMode};
use super::tests::{ctx_of, peer};
use super::types::*;
use crate::net::{ConnShared, NetStats, Peer, Seg, MAX_BACKLOG};
use crate::udp::{chunk_broadcast, send_tick, take_queued, Session, StateOut};
use std::net::SocketAddr;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use tide::map::TerrainMap;
use tide::proto::{begin, end, Put, S_CHAT};
/// Serializes tests that globally drain rayon-worker TX queues (`take_queued`).
static QUEUE_LOCK: Mutex<()> = Mutex::new(());
fn meta(len: u32, off: u32) -> CellMeta { CellMeta { len, off, ..CellMeta::default() } }
fn units(cells: &[CellMeta], dirty: &[u32]) -> Vec<(u32, u32)> {
    let (mut wc, mut units) = (Vec::new(), Vec::new()); build_work_units(cells, dirty, &mut wc, &mut units);
    units
}
#[test]
fn work_units_split_dense_first_gap_free() {
    // Cells of 1/63/64/65/500 viewers plus an empty cell, shuffled dirty order.
    let lens = [1u32, 63, 64, 65, 500, 0];
    let (mut cells, mut offs, mut off) = (Vec::new(), Vec::new(), 100u32);
    for &l in &lens { cells.push(meta(l, off)); offs.push(off); off += l; }
    let mut dirty: Vec<u32> = (0..lens.len() as u32).rev().collect();
    let us = units(&cells, &dirty);
    // Dense-first: 500 -> 8 units (7x64 + 52), 65 -> 64+1, 64, 63, 1; empty none.
    let sizes: Vec<u32> = us.iter().map(|&(a, b)| b - a).collect();
    assert_eq!(sizes, vec![64, 64, 64, 64, 64, 64, 64, 52, 64, 1, 64, 63, 1]);
    assert!(us.iter().all(|&(a, b)| a < b && b - a <= 64), "every unit is bounded");
    assert_eq!((us[0].0, us[7].1), (offs[4], offs[4] + 500), "densest cell first, consumed exactly");
    // Gap-free exact coverage of every viewer slot once.
    let mut sorted = us.clone();
    sorted.sort_unstable_by_key(|&(a, _)| a);
    assert_eq!(sorted[0].0, offs[0], "coverage starts at the first slot");
    assert!(sorted.windows(2).all(|p| p[0].1 == p[1].0), "no gap or overlap");
    assert_eq!(sorted.last().unwrap().1, offs[0] + lens.iter().sum::<u32>(), "coverage ends at the last slot");
    // Deterministic for the same grid, independent of dirty input order.
    dirty.reverse();
    assert_eq!(us, units(&cells, &dirty));
}
#[test]
fn work_units_equal_cells_cover_exactly_once() {
    // Equal cells: no tie-breaker, so assert determinism, coverage, sizes.
    let lens = [1u32, 64, 1, 64, 1];
    let (mut cells, mut off) = (Vec::new(), 0u32);
    for &l in &lens { cells.push(meta(l, off)); off += l; }
    let dirty: Vec<u32> = (0..lens.len() as u32).collect();
    assert_eq!(units(&cells, &dirty), units(&cells, &dirty), "same input, same units");
    for shift in 0..dirty.len() {
        let mut perm = dirty.clone();
        perm.rotate_left(shift);
        let us = units(&cells, &perm);
        let mut sizes: Vec<u32> = us.iter().map(|&(a, b)| b - a).collect();
        sizes.sort_unstable();
        assert_eq!(sizes, vec![1, 1, 1, 64, 64], "every viewer covered exactly once");
        let mut spans = us.clone();
        spans.sort_unstable_by_key(|&(a, _)| a);
        assert_eq!((spans[0].0, spans.last().unwrap().1), (0, off), "span covers the slots");
        assert!(spans.windows(2).all(|p| p[0].1 == p[1].0), "no gap or overlap");
        let first_small = us.iter().position(|&(a, b)| b - a == 1).unwrap();
        assert!(us[..first_small].iter().all(|&(a, b)| b - a == 64), "dense cells first");
    }
}
fn chat_frame(id: u32, text: &str) -> Vec<u8> {
    let mut f = Vec::new(); let at = begin(&mut f, S_CHAT);
    f.u32(id).str(text);
    end(&mut f, at); f
}
/// Deterministic fixture: `n` players on a lattice, five encoded ticks,
/// then a final encode with chat/bobbers so comparisons are not vacuous.
fn fanout_fixture(n: usize, udp: bool, port: u16) -> World {
    let mut w = World::new_seeded(42, TerrainMap::open());
    for i in 0..n {
        let slot = w.alive.len();
        let p = if udp {
            let mut s = Session::for_test(i as u32, i);
            s.addr = SocketAddr::from(([127, 0, 0, 1], port + i as u16));
            Peer::Udp(Arc::new(s))
        } else {
            peer()
        };
        w.add_player(1000 + i as u32, p, &format!("p{i}"));
        w.xs[slot] = 5000.0 + (i % 20) as f32 * 30.0;
        w.ys[slot] = 5000.0 + (i / 20) as f32 * 30.0;
        if i % 40 == 0 { w.bob[slot] = (3, -2); }
    }
    for _ in 0..5 { w.encode_and_grid(); w.end_tick(); }
    w.on_chat(0, "hello fanout".to_string());
    w.encode_and_grid();
    w
}
/// Sequential walk of the same work units: reference for parallel schedule.
fn walk(w: &mut World, bcast: &Arc<Vec<u8>>, bchunks: &[Arc<Vec<u8>>], mut f: impl FnMut(usize, &mut View, &FanCtx<'_>, &mut Tl, &Peer)) {
    build_work_units(&w.grid.cells, &w.grid.dirty, &mut w.grid.work_cells, &mut w.grid.work_units);
    let (units, items) = (w.grid.work_units.clone(), w.grid.items.clone());
    let mut views: Vec<View> = std::mem::take(&mut w.views);
    let mut tl = Tl::default();
    let mut ctx = ctx_of(w, bcast);
    ctx.udp = w.udp;
    for (a, b) in units {
        for k in a..b {
            let v = items[k as usize] as usize;
            if !ctx.alive[v] { continue; }
            let view = &mut views[v]; if ctx.udp { let ack = if let Peer::Udp(s) = &w.players[v].as_ref().unwrap().shared { Some(s.peer_ack.load(Ordering::Acquire)) } else { None }; view.rel.begin_tick(&mut view.events, bchunks, ack); }
            build_view(v, view, &ctx, &mut tl); f(v, view, &ctx, &mut tl, &w.players[v].as_ref().unwrap().shared);
        }
    }
    w.views = views;
}
type Out = Vec<(u32, Vec<u8>, u32)>;
fn udp_state(w: &World) -> Vec<(Out, usize)> {
    w.players.iter().enumerate().filter_map(|(i, p)| match &p.as_ref()?.shared { Peer::Udp(_) => Some((w.views[i].rel.snapshot(), w.views[i].rel.backlog())), Peer::Tcp(_) => None }).collect()
}
fn udp_wire(base: u16) -> Vec<(usize, Vec<u8>, usize)> {
    let mut v: Vec<_> = take_queued().into_iter()
        .filter(|(_, a, _, _)| a.port() >= base && a.port() < base + 130)
        .map(|(_, a, b, s)| ((a.port() - base) as usize, b, s)).collect();
    v.sort();
    v
}
#[test]
fn fanout_udp_prod_sink_matches_sequential_send_tick() {
    let _guard = QUEUE_LOCK.lock().unwrap();
    let (mut par, mut seq) = (fanout_fixture(130, true, 7000), fanout_fixture(130, true, 7500));
    let bcast = chat_frame(999, "broadcast");
    for w in [&mut par, &mut seq] {
        w.udp = true;
        w.bcast = bcast.clone();
        // A pre-existing self event must be handed off and its buffer replaced.
        w.views[2].events = chat_frame(w.ids[2], "self-event");
    }
    // One viewer over its reliable backlog must trip the UDP slow kick.
    for w in [&mut par, &mut seq] { w.views[5].rel.enqueue(&vec![7u8; MAX_BACKLOG + 1]); }
    let par_stats = NetStats::default();
    let par_total = par.fanout_with_sink(&ProdSink { stats: &par_stats, pace: None });
    let par_wire = udp_wire(7000);
    let par_state = udp_state(&par);
    let bcast = Arc::new(std::mem::take(&mut seq.bcast));
    let bchunks = chunk_broadcast(&bcast);
    let seq_stats = NetStats::default();
    let (mut total, mut spans, mut bobs, mut chat) = (0u64, false, false, false);
    walk(&mut seq, &bcast, &bchunks, |v, view, ctx, tl, shared| {
        spans |= !tl.state_spans.is_empty();
        bobs |= !tl.bob_buf.is_empty();
        chat |= !tl.chat_from.is_empty();
        let Peer::Udp(s) = shared else { panic!("fixture peers are UDP") };
        let out = StateOut {
            spans: &tl.state_spans, edge: &tl.edge_k.all(), rec: &ctx.grid.rec, bob_frames: &tl.bob_buf, tick: ctx.tick,
            move_seq: ctx.move_seq[v], x: ctx.xs[v], y: ctx.ys[v], state: ctx.states[v], layer: ctx.layers[v],
        };
        total += send_tick(s, &mut view.rel, &[], &[], &[], ctx.tick, &seq_stats, &out);
    });
    assert!(spans && bobs && chat, "fixture exercises spans, bobbers and chat");
    assert_eq!(par_wire.len(), 129, "one viewer was kicked");
    assert_eq!(par_wire, udp_wire(7500), "packed datagrams match the old UDP hand-off");
    assert_eq!(par_state, udp_state(&seq), "queued reliable frames match");
    assert_eq!(par_state[3].0[0].1[2], tide::proto::S_WELCOME, "WELCOME before INFO");
    assert_eq!(par_total, total, "returned packed bytes match");
    let st = |s: &NetStats| (s.slow_kicks.load(Ordering::Relaxed), s.pack_truncated.load(Ordering::Relaxed), s.tx_drops.load(Ordering::Relaxed));
    assert_eq!(st(&par_stats), st(&seq_stats), "stats match");
    assert_eq!(par_stats.slow_kicks.load(Ordering::Relaxed), 1, "stats non-zero");
    assert!(par.views.iter().all(|v| v.events.is_empty()), "events buffers replaced");
    let has = |needle: &[u8]| par_state.iter().any(|(out, _)| out.iter().any(|(_, b, _)| b.windows(needle.len()).any(|x| x == needle)));
    assert!(has(b"broadcast") && has(b"self-event"), "broadcast and self event enqueued");
    // The production wrapper flushes UDP workers (the test stub accounts sends).
    assert!(par.fanout(&par_stats) > 0);
    assert!(take_queued().is_empty() && par_stats.bytes_out.load(Ordering::Relaxed) > 0, "World::fanout flushed");
}
#[derive(Clone, Debug, PartialEq)]
struct TcpCap { v: usize, bytes: usize, kill: bool, segs: Vec<(bool, Vec<u8>)> }
fn tcp_cap(v: usize, sh: &ConnShared) -> TcpCap {
    let o = sh.out.lock().unwrap();
    let segs = o.segs.iter().map(|s| match s {
        Seg::Own(b) => (false, b.clone()),
        Seg::Shared(a) => (true, a.as_ref().clone()),
    }).collect();
    TcpCap { v, bytes: o.bytes, kill: sh.kill.load(Ordering::Relaxed), segs }
}
fn tcp_shared(w: &World, v: usize) -> &ConnShared {
    match &w.players[v].as_ref().unwrap().shared {
        Peer::Tcp(sh) => sh,
        Peer::Udp(_) => panic!("fixture peers are TCP"),
    }
}
fn tcp_caps(w: &World) -> Vec<TcpCap> {
    let mut caps: Vec<TcpCap> = (0..w.players.len()).filter_map(|v| match &w.players[v].as_ref()?.shared {
        Peer::Tcp(sh) => Some(tcp_cap(v, sh)),
        Peer::Udp(_) => None,
    }).collect();
    caps.sort_by_key(|c| c.v); caps
}
type Residual = (usize, Vec<u8>, Vec<u8>, u32, f32, f32);
fn residual(w: &World) -> Vec<Residual> {
    w.views.iter().enumerate().map(|(v, x)| (v, x.out.clone(), x.events.clone(), x.last_survey_tick, x.last_survey_x, x.last_survey_y)).collect()
}
#[test]
fn fanout_tcp_outbox_matches_sequential_handoff() {
    const OVER: usize = 0;
    const EDGE: usize = 1;
    let (mut par, mut seq) = (fanout_fixture(130, false, 0), fanout_fixture(130, false, 0));
    let bcast = chat_frame(999, "broadcast");
    let event = chat_frame(0, "self-event");
    for w in [&mut par, &mut seq] {
        w.bcast = bcast.clone();
        w.views[2].events = event.clone();
        // Slow-kick pre-seeds: one over the backlog cap, one exactly at it.
        tcp_shared(w, OVER).out.lock().unwrap().push_own(vec![0u8; MAX_BACKLOG + 1]);
        tcp_shared(w, EDGE).out.lock().unwrap().push_own(vec![0u8; MAX_BACKLOG]);
    }
    let stats = NetStats::default();
    let par_total = par.fanout_with_sink(&ProdSink { stats: &stats, pace: None });
    let got = tcp_caps(&par);
    let bcast = Arc::new(std::mem::take(&mut seq.bcast));
    let mut total = 0u64;
    walk(&mut seq, &bcast, &[], |_, view, ctx, _, shared| {
        let Peer::Tcp(sh) = shared else { panic!("fixture peers are TCP") };
        let mut o = sh.out.lock().unwrap();
        if o.bytes > MAX_BACKLOG { sh.kill.store(true, Ordering::Relaxed); }
        let mut n = view.out.len() as u64;
        if !view.events.is_empty() {
            n += view.events.len() as u64;
            let fresh = o.take_spare();
            o.push_own(std::mem::replace(&mut view.events, fresh));
        }
        if !ctx.bcast.is_empty() {
            n += ctx.bcast.len() as u64;
            o.push_shared(ctx.bcast);
        }
        let fresh = o.take_spare();
        o.push_own(std::mem::replace(&mut view.out, fresh));
        total += n;
    });
    assert_eq!(got, tcp_caps(&seq), "ProdSink TCP outbox equals the old hand-off");
    assert_eq!(par_total, total, "returned bytes match");
    assert_eq!(residual(&par), residual(&seq), "residual views match");
    assert!(par.views.iter().all(|x| x.out.is_empty() && x.events.is_empty()), "out/events buffers replaced");
    // Non-vacuity: slow-kick boundary fired, kinds kept, self event sent.
    assert_eq!(got.len(), 130);
    assert!(got[OVER].kill, "backlog over the cap kicks");
    assert!(!got[EDGE].kill, "exactly at the cap does not kick");
    assert!(got.iter().skip(2).all(|c| !c.kill));
    assert!(got.iter().any(|c| c.segs.iter().any(|&(shared, _)| shared)), "shared broadcast segment");
    assert!(got[2].segs.iter().any(|(own, b)| !own && b == &event), "self events handed off");
}
#[test]
fn split_env_parsing_defaults_and_clamps() {
    assert_eq!(parse_split_mode(None), SplitMode::Chunks);
    assert_eq!(parse_split_mode(Some("lpt")), SplitMode::Lpt);
    assert_eq!(parse_split_mode(Some("LPT")), SplitMode::Lpt);
    assert_eq!(parse_split_mode(Some("chunks")), SplitMode::Chunks);
    assert_eq!(parse_split_mode(Some("bad")), SplitMode::Chunks);
    assert_eq!(parse_chunks(None), 256);
    assert_eq!(parse_chunks(Some("0")), 1);
    assert_eq!(parse_chunks(Some("999")), 512);
    assert_eq!(parse_chunks(Some("bad")), 256);
    assert_eq!(parse_chunks(Some("64")), 64);
    assert_eq!(parse_chunks(Some("512")), 512);
}
/// Interleaved alive viewers over `nports` sockets: slot `i` talks to
/// socket `i % nports`, so neighbours land on different sockets.
fn steady_pairs(n: u32, nports: usize) -> Vec<(u32, usize)> { (0..n).map(|i| (i, i as usize % nports)).collect() }
fn chunk_sock_sets(pairs: &[(u32, usize)], slots: &[u32], ranges: &[(u32, u32)]) -> Vec<Vec<usize>> {
    let sock_of: std::collections::HashMap<u32, usize> = pairs.iter().copied().collect(); ranges.iter().map(|&(a, l)| slots[a as usize..(a + l) as usize].iter().map(|s| sock_of[s]).collect()).collect()
}
fn assert_steady_coverage(pairs: &[(u32, usize)], slots: &[u32], ranges: &[(u32, u32)]) {
    let mut got = slots.to_vec();
    got.sort_unstable();
    let mut want: Vec<u32> = pairs.iter().map(|&(s, _)| s).collect();
    want.sort_unstable();
    assert_eq!(got, want, "every alive UDP viewer visited exactly once");
    let mut sorted = ranges.to_vec();
    sorted.sort_unstable();
    let mut next = 0u32;
    for &(a, l) in &sorted {
        assert_eq!(a, next, "chunks partition the schedule gap-free");
        assert!(l > 0, "no empty chunks");
        next += l;
    }
    assert_eq!(next as usize, slots.len(), "chunks cover the schedule exactly");
}
#[test]
fn steady_chunks_cover_every_viewer_once_and_group_sockets() {
    // Reversed input proves the partition itself orders by (socket, slot).
    let mut pairs = steady_pairs(130, 16);
    pairs.reverse();
    let (slots, ranges) = steady_chunks(&pairs, 16, 16);
    assert_steady_coverage(&pairs, &slots, &ranges);
    for set in chunk_sock_sets(&pairs, &slots, &ranges) {
        assert!(set.iter().all(|&s| s == set[0]), "each chunk keeps one socket");
    }
    // Fewer chunks than sockets: consecutive sockets share a chunk.
    let (slots, ranges) = steady_chunks(&pairs, 16, 2);
    assert_steady_coverage(&pairs, &slots, &ranges);
    assert_eq!(chunk_sock_sets(&pairs, &slots, &ranges).len(), 2);
    assert!(chunk_sock_sets(&pairs, &slots, &ranges)[0].iter().all(|&s| s < 8), "sockets 0..8 in chunk 0");
    assert!(chunk_sock_sets(&pairs, &slots, &ranges)[1].iter().all(|&s| s >= 8), "sockets 8..16 in chunk 1");
    // More chunks than sockets: each socket subdivides, never mixing, and
    // chunks are emitted socket-interleaved for round-robin worker balance.
    let (slots, ranges) = steady_chunks(&pairs, 16, 64);
    assert_steady_coverage(&pairs, &slots, &ranges);
    assert_eq!(ranges.len(), 64, "16 sockets x 4-way subdivision");
    let sets = chunk_sock_sets(&pairs, &slots, &ranges);
    assert!(sets.windows(2).all(|w| w[0][0] != w[1][0]), "round-robin interleaves sockets");
    for set in &sets {
        assert!(set.iter().all(|&s| s == set[0]), "sub-chunks stay socket-exclusive");
    }
    for &(a, l) in &ranges {
        let run = &slots[a as usize..(a + l) as usize];
        assert!(run.windows(2).all(|w| w[0] < w[1]), "ascending slot order inside chunk");
    }
    // 256 chunks over 16 sockets (16 viewers/socket): 16 interleaved
    // sub-chunks per socket, gap-free and covering everyone exactly once.
    let pairs256 = steady_pairs(256, 16);
    let (slots, ranges) = steady_chunks(&pairs256, 16, 256);
    assert_steady_coverage(&pairs256, &slots, &ranges);
    assert_eq!(ranges.len(), 256, "16 sockets x 16-way subdivision");
    let sets = chunk_sock_sets(&pairs256, &slots, &ranges);
    assert!(sets.windows(2).all(|w| w[0][0] != w[1][0]), "256-chunk schedule interleaves sockets");
    assert!(sets.iter().all(|set| set.iter().all(|&s| s == set[0])), "256-chunks stay socket-exclusive");
}
#[test]
fn steady_chunks_socket_exclusive_and_order_stable_across_ticks() {
    let tick1 = steady_pairs(64, 16);
    let (slots1, ranges1) = steady_chunks(&tick1, 16, 16);
    assert_steady_coverage(&tick1, &slots1, &ranges1);
    let sets1 = chunk_sock_sets(&tick1, &slots1, &ranges1);
    assert_eq!(sets1.len(), 16, "chunks == nports: exactly one chunk per socket");
    let seen: Vec<usize> = sets1.iter().map(|s| s[0]).collect();
    let mut dedup = seen.clone();
    dedup.sort_unstable();
    dedup.dedup();
    assert_eq!(dedup.len(), 16, "no two chunks share the same socket");
    // Next tick: some viewers gone, new slots joined other sockets. Survivors
    // must keep their chunk and their relative order within it.
    let mut tick2: Vec<(u32, usize)> = tick1.iter().copied().filter(|&(slot, _)| slot % 5 != 0).collect();
    tick2.extend((100..108u32).map(|i| (i, i as usize % 16)));
    let (slots2, ranges2) = steady_chunks(&tick2, 16, 16);
    assert_steady_coverage(&tick2, &slots2, &ranges2);
    let alive2: std::collections::HashSet<u32> = tick2.iter().map(|&(s, _)| s).collect();
    let by_sock = |pairs: &[(u32, usize)], slots: &[u32]| -> Vec<Vec<u32>> {
        let sock_of: std::collections::HashMap<u32, usize> = pairs.iter().copied().collect();
        (0..16).map(|sock| slots.iter().copied().filter(|s| sock_of[s] == sock).collect()).collect()
    };
    let (seq1, seq2) = (by_sock(&tick1, &slots1), by_sock(&tick2, &slots2));
    for sock in 0..16 {
        let survivors: Vec<u32> = seq1[sock].iter().copied().filter(|s| alive2.contains(s)).collect();
        assert_eq!(seq2[sock][..survivors.len()], survivors[..], "socket {sock} relative order invariant");
    }
    // A survivor stays in the chunk owned by its socket (chunk index == sock
    // at 16 chunks / 16 ports) on both ticks.
    let chunk_of = |slots: &[u32], ranges: &[(u32, u32)], slot: u32| {
        ranges.iter().position(|&(a, l)| slots[a as usize..(a + l) as usize].contains(&slot))
    };
    for &(slot, sock) in &tick2 {
        if slot < 64 && slot % 5 != 0 {
            assert_eq!(chunk_of(&slots1, &ranges1, slot), Some(sock), "tick 1: slot {slot} in socket {sock}'s chunk");
            assert_eq!(chunk_of(&slots2, &ranges2, slot), Some(sock), "tick 2: slot {slot} kept socket {sock}'s chunk");
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
enum Ev { Deliver(usize), Flush(usize), Pace(u64) }
struct RecSink { evs: Mutex<Vec<Ev>>, bytes: u64, pace: bool }
impl FanSink for RecSink {
    fn deliver(&self, v: usize, _view: &mut View, _peer: &Peer, _ctx: &FanCtx<'_>, _tl: &mut Tl) -> u64 {
        self.evs.lock().unwrap().push(Ev::Deliver(v));
        self.bytes
    }
    fn flush_socket(&self, sock: usize) { self.evs.lock().unwrap().push(Ev::Flush(sock)); }
    fn pace_bytes(&self, bytes: u64) { self.evs.lock().unwrap().push(Ev::Pace(bytes)); }
    fn pace_active(&self) -> bool { self.pace }
}
#[test]
fn steady_urgent_use_delivers_and_flushes_first_exact_once() {
    // Slots 0..4 share sock 0, slots 4..6 share sock 1.
    let mut w = World::new_seeded(42, TerrainMap::open());
    for i in 0..6u32 {
        let s = Session::for_test(i, if i < 4 { 0 } else { 1 });
        w.add_player(1000 + i, Peer::Udp(Arc::new(s)), &format!("p{i}"));
        w.xs[i as usize] = 5000.0 + (i % 20) as f32 * 30.0;
        w.ys[i as usize] = 5000.0 + (i / 20) as f32 * 30.0;
    }
    for _ in 0..5 { w.encode_and_grid(); w.end_tick(); }
    w.encode_and_grid();
    w.udp = true;
    w.views[2].urgent_use = true;
    w.views[5].urgent_use = true;
    let mut views = std::mem::take(&mut w.views);
    let bcast = Arc::new(Vec::new());
    let mut ctx = ctx_of(&w, &bcast);
    ctx.udp = true;
    let viewers: Vec<u32> = (0..6).collect();
    let sink = RecSink { evs: Mutex::new(Vec::new()), bytes: 40_000, pace: true };
    let views_ptr = views.as_mut_ptr() as usize;
    let mut seen = 0u64;
    exec_steady_chunk(&sink, &viewers, 0, viewers.len(), views_ptr, &w.players, &ctx, &[], &mut seen, 0);
    let evs = sink.evs.lock().unwrap().clone();
    assert_eq!(evs, vec![
        Ev::Deliver(2), Ev::Flush(0),
        Ev::Deliver(5), Ev::Flush(1),
        Ev::Deliver(0), Ev::Deliver(1), Ev::Flush(0), Ev::Pace(80_000),
        Ev::Deliver(3), Ev::Flush(0), Ev::Pace(40_000),
        Ev::Deliver(4), Ev::Flush(1), Ev::Pace(40_000),
    ]);
    let mut delivered: Vec<usize> = evs.iter().filter_map(|e| match e { Ev::Deliver(v) => Some(*v), _ => None }).collect();
    delivered.sort_unstable();
    assert_eq!(delivered, (0..6).collect::<Vec<_>>(), "every alive viewer exactly once");
    assert!(views.iter().all(|v| !v.urgent_use), "urgent flags cleared");
    // Pacing off: single pass in order (urgents NOT pulled first), no pace
    // calls, only switch/end flushes; urgent_use still cleared per viewer.
    views[2].urgent_use = true;
    views[5].urgent_use = true;
    let sink = RecSink { evs: Mutex::new(Vec::new()), bytes: 40_000, pace: false };
    exec_steady_chunk(&sink, &viewers, 0, viewers.len(), views_ptr, &w.players, &ctx, &[], &mut seen, 0);
    assert_eq!(*sink.evs.lock().unwrap(), vec![
        Ev::Deliver(0), Ev::Deliver(1), Ev::Deliver(2), Ev::Deliver(3), Ev::Flush(0),
        Ev::Deliver(4), Ev::Deliver(5), Ev::Flush(1),
    ]);
    assert!(views.iter().all(|v| !v.urgent_use), "unpaced single-pass clears urgent_use");
    w.views = views;
}
#[test]
fn steady_fallback_without_sockets_leaves_no_queued_datagrams() {
    // Guard fallback, NOT steady_inline=true: no sockets installed in lib
    // tests (socket_count()==0), so World::fanout retains flush_workers.
    let _guard = QUEUE_LOCK.lock().unwrap();
    // Unique port range so parallel tests' queued datagrams are ignored.
    let mut w = fanout_fixture(32, true, 9100);
    w.udp = true;
    for v in &mut w.views { v.urgent_use = true; }
    w.bcast = chat_frame(999, "steady-inline");
    let stats = NetStats::default();
    assert!(w.fanout(&stats) > 0);
    assert!(w.steady.ok, "steady schedule active");
    let leftover: Vec<_> = take_queued().into_iter().filter(|(_, a, _, _)| (9100..9132).contains(&a.port())).collect();
    assert!(leftover.is_empty(), "no datagrams left queued for this fixture");
    assert!(w.views.iter().all(|v| !v.urgent_use), "urgent_use cleared");
}
#[test]
fn lpt_clears_urgent_use() {
    let mut w = fanout_fixture(8, false, 0);
    w.views[2].urgent_use = true;
    w.views[6].urgent_use = true;
    let stats = NetStats::default();
    w.fanout_with_sink(&ProdSink { stats: &stats, pace: None });
    assert!(w.views.iter().all(|v| !v.urgent_use), "LPT clears urgent_use");
}
#[test]
fn steady_cache_invalidates_on_membership_and_matches_uncached() {
    let mut w = World::new_seeded(42, TerrainMap::open());
    w.udp = true;
    for i in 0..6u32 { w.add_player(1000 + i, Peer::Udp(Arc::new(Session::for_test(i, (i % 2) as usize))), &format!("p{i}")); }
    let sink = RecSink { evs: Mutex::new(Vec::new()), bytes: 0, pace: false };
    let pairs = |w: &World| -> Vec<(u32, usize)> {
        w.alive.iter().zip(&w.players).enumerate().filter_map(|(v, (&a, p))| match p.as_ref().map(|p| &p.shared) { Some(Peer::Udp(s)) if a => Some((v as u32, s.sock)), _ => None }).collect()
    };
    let check = |w: &World| {
        let (slots, ranges) = steady_chunks(&pairs(w), crate::udp::socket_count(), w.steady.nchunks);
        assert_eq!((&w.steady.viewers, &w.steady.ranges), (&slots, &ranges), "cached == uncached");
    };
    let rebuild = |w: &mut World| { w.encode_and_grid(); w.fanout_with_sink(&sink); };
    rebuild(&mut w);
    assert!(!w.steady.dirty && w.steady.ok, "cache built");
    check(&w);
    w.add_player(2000, Peer::Udp(Arc::new(Session::for_test(99, 1))), "new");
    assert!(w.steady.dirty, "add_player invalidates");
    rebuild(&mut w);
    check(&w);
    w.remove_player(0);
    assert!(w.steady.dirty, "remove_player invalidates");
    rebuild(&mut w);
    check(&w);
    w.add_player(2001, peer(), "tcp");
    rebuild(&mut w);
    assert!(!w.steady.ok, "non-UDP viewer disables steady schedule");
}
#[test]
fn layer_all_open_matches_step_terrain_and_respects_walls() {
    let mut w = World::new_seeded(1, tide::archipelago::archipelago_map());
    assert!(w.layer_all_open[0] && !w.layer_all_open[1], "archipelago layer 0 open everywhere");
    w.add_player(1000, peer(), "a");
    let map = w.map.clone();
    for &(x, y, dx, dy) in &[(10.0f32, 10.0, 1.0, 0.0), (4990.0, 5010.0, 0.6, 0.8), (9999.0, 9999.0, 1.0, 1.0)] {
        (w.xs[0], w.ys[0], w.dirs[0]) = (x, y, (dx, dy));
        w.simulate();
        assert_eq!((w.xs[0], w.ys[0]), tide::core::step_pos(x, y, dx, dy), "fast path == step_pos");
        assert_eq!((w.xs[0], w.ys[0]), tide::core::step_terrain(&map, x, y, dx, dy, 0), "== step_terrain");
    }
    let mut map = TerrainMap::open(); map.set(200, 200, 0);
    let mut w = World::new_seeded(1, map); assert!(!w.layer_all_open[0], "blocked cell disables fast path");
    w.add_player(1000, peer(), "b");
    (w.xs[0], w.ys[0], w.dirs[0]) = (4995.0, 5010.0, (1.0, 0.0));
    w.simulate();
    assert_eq!((w.xs[0], w.ys[0]), (4995.0, 5010.0), "wall blocks movement");
}
