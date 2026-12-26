//! Spatial-order parallel fan-out (Phase 2.4): viewers are scheduled
//! in grid-cell order (densest cells first, LPT), so adjacent viewers
//! share the same hot cells in L1/L2 and hotspot stragglers start at
//! t=0 instead of stalling the tail. Work units are pulled through a
//! lock-free `AtomicUsize` cursor by Rayon workers.
//!
//! Bench v2 B1 (#80): the schedule is generic over a per-viewer [`FanSink`]
//! so benchmark modes can reuse it instead of copying it. Production
//! [`World::fanout`] is a thin call with [`ProdSink`], which reproduces the
//! previous inline UDP/TCP delivery exactly.
//!
//! V5-1.5 (#150): default UDP schedule is steady socket-exclusive chunks
//! (`TIDE_SPLIT=chunks`, `TIDE_CHUNKS=256`): each viewer keeps the same chunk
//! and relative order across ticks while alive, and a worker flushes a socket
//! as soon as its chunk is done. `TIDE_SPLIT=lpt` restores density-sorted LPT.

use super::aoi::build_view;
use super::types::*;
use crate::net::{NetStats, Peer};
use rayon::prelude::*;
use std::cmp::Reverse;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};

/// Viewers per work unit: a dense hotspot cell can hold hundreds of
/// viewers; whole-cell units would let one worker straggle while others idle.
pub const UNIT_MAX: usize = 64;
/// Rayon tasks per worker (the atomic cursor keeps them fed).
const TASKS_PER_WORKER: usize = 2;

/// Raw pointer to the views array (disjoint-slot access, below).
struct ViewSlice(*mut View);
// SAFETY (established at both use sites): `grid.items` is a
// permutation of exactly the alive slots, cell ranges partition it,
// and each work unit is claimed exactly once via the atomic cursor.
unsafe impl Send for ViewSlice {}
unsafe impl Sync for ViewSlice {}

/// Build LPT work units: occupied cells sorted by occupancy (densest first),
/// every cell split into consecutive chunks of at most [`UNIT_MAX`] viewers,
/// preserving ascending slot order inside each chunk. Scratch vectors live in
/// the grid (no per-tick allocation); `units` covers `dirty` gap-free.
pub(crate) fn build_work_units(cells: &[CellMeta], dirty: &[u32], work_cells: &mut Vec<u32>, units: &mut Vec<(u32, u32)>) {
    work_cells.clear();
    work_cells.extend_from_slice(dirty);
    work_cells.par_sort_unstable_by_key(|&c| Reverse(cells[c as usize].len));
    units.clear();
    for &cell in work_cells.iter() {
        let meta = &cells[cell as usize];
        let (mut s0, b0) = (meta.off, meta.off + meta.len);
        while s0 < b0 { let e0 = (s0 + UNIT_MAX as u32).min(b0); units.push((s0, e0)); s0 = e0; }
    }
}

/// Fan-out split strategy (`TIDE_SPLIT`): steady chunks are the default;
/// `lpt` keeps the density-first schedule over [`build_work_units`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum SplitMode {
    #[default]
    Chunks,
    Lpt,
}

/// Pure `TIDE_SPLIT` parsing: `lpt` (any case) selects LPT, everything else
/// — including unset and unrecognized values — selects steady chunks.
pub(crate) fn parse_split_mode(raw: Option<&str>) -> SplitMode {
    match raw.map(|s| s.trim().eq_ignore_ascii_case("lpt")) {
        Some(true) => SplitMode::Lpt,
        _ => SplitMode::Chunks,
    }
}

/// Pure `TIDE_CHUNKS` parsing: unset/unparsable falls back to 256
/// (16 chunks/socket on 16 ports), clamped to `1..=512`.
pub(crate) fn parse_chunks(raw: Option<&str>) -> usize {
    raw.and_then(|s| s.trim().parse().ok()).unwrap_or(256).clamp(1, 512)
}

fn split_mode() -> SplitMode {
    static V: OnceLock<SplitMode> = OnceLock::new();
    *V.get_or_init(|| parse_split_mode(std::env::var("TIDE_SPLIT").ok().as_deref()))
}
pub(crate) fn split_is_lpt() -> bool { split_mode() == SplitMode::Lpt }

fn chunk_count() -> usize {
    static V: OnceLock<usize> = OnceLock::new();
    *V.get_or_init(|| parse_chunks(std::env::var("TIDE_CHUNKS").ok().as_deref()))
}

/// Socket-grouped chunk ranges: `sock_lens[s]` viewers on socket `s` in the
/// flat viewer layout. With `nchunks >= ports` each socket subdivides and
/// ranges are emitted socket-interleaved (part 0 of each socket, then part
/// 1, ...) so adjacent workers never share a socket; otherwise consecutive
/// sockets share a chunk. Every range is `(start, len)` into the flat layout.
fn steady_ranges(sock_lens: &[usize], nchunks: usize) -> Vec<(u32, u32)> {
    let ports = sock_lens.len().max(1);
    let chunks_n = nchunks.clamp(1, 512);
    let (base, rem) = (chunks_n / ports, chunks_n % ports);
    let mut offs = Vec::with_capacity(ports + 1);
    offs.push(0u32);
    for &l in sock_lens { offs.push(offs[offs.len() - 1] + l as u32); }
    let mut ranges = Vec::new();
    if chunks_n >= ports {
        let mut parts: Vec<Vec<(u32, u32)>> = vec![Vec::new(); ports];
        for sock in 0..ports {
            let (a, b) = (offs[sock], offs[sock + 1]);
            let len = (b - a) as usize;
            if len == 0 { continue; }
            let first = sock * base + sock.min(rem);
            let splits = base + usize::from(sock < rem);
            let (mut run_start, mut prev) = (a, None);
            for p in 0..len {
                let id = first + p * splits / len;
                if prev.is_some_and(|q| q != id) {
                    parts[sock].push((run_start, a + p as u32 - run_start));
                    run_start = a + p as u32;
                }
                prev = Some(id);
            }
            parts[sock].push((run_start, b - run_start));
        }
        for p in 0..parts.iter().map(Vec::len).max().unwrap_or(0) {
            for part in &parts {
                if let Some(&r) = part.get(p) { ranges.push(r); }
            }
        }
    } else {
        let (mut run_start, mut end, mut prev) = (0u32, 0u32, None::<usize>);
        for (sock, &len) in sock_lens.iter().enumerate() {
            if len == 0 { continue; }
            let id = sock * chunks_n / ports;
            if prev.is_some_and(|q| q != id) {
                ranges.push((run_start, end - run_start));
                run_start = end;
            }
            prev = Some(id);
            end += len as u32;
        }
        if prev.is_some() { ranges.push((run_start, end - run_start)); }
    }
    ranges
}

/// Steady partition (#150, V5-2.1a): order `(slot, sock)` pairs by socket,
/// then ascending slot inside each socket, and cut the flat result into
/// [`steady_ranges`] chunks.
#[cfg(test)]
pub(crate) fn steady_chunks(pairs: &[(u32, usize)], nports: usize, nchunks: usize) -> (Vec<u32>, Vec<(u32, u32)>) {
    let mut sorted: Vec<(u32, usize)> = pairs.to_vec();
    sorted.sort_unstable_by_key(|&(slot, sock)| (sock, slot));
    let ports = nports.max(sorted.iter().map(|&(_, sock)| sock + 1).max().unwrap_or(0)).max(1);
    let mut lens = vec![0usize; ports];
    for &(_, sock) in &sorted { lens[sock] += 1; }
    let slots: Vec<u32> = sorted.iter().map(|&(slot, _)| slot).collect();
    (slots, steady_ranges(&lens, nchunks))
}

/// Claimed-work schedule: LPT ranges into grid order, or steady ranges
/// into the per-socket slot order from [`steady_chunks`].
enum Schedule<'a> {
    Lpt { items: &'a [u32], ranges: &'a [(u32, u32)] },
    Steady { viewers: &'a [u32], ranges: &'a [(u32, u32)] },
}

impl Schedule<'_> {
    fn len(&self) -> usize {
        match self {
            Schedule::Lpt { ranges, .. } | Schedule::Steady { ranges, .. } => ranges.len(),
        }
    }
    /// `(start, len)` of chunk `i` in its slot array. LPT ranges are stored
    /// end-exclusive; steady ranges are already `(start, len)`.
    fn range(&self, i: usize) -> (usize, usize) {
        match self {
            Schedule::Lpt { ranges, .. } => (ranges[i].0 as usize, (ranges[i].1 - ranges[i].0) as usize),
            Schedule::Steady { ranges, .. } => (ranges[i].0 as usize, ranges[i].1 as usize),
        }
    }
    fn slot(&self, pos: usize) -> usize {
        match self {
            Schedule::Lpt { items, .. } => items[pos] as usize,
            Schedule::Steady { viewers, .. } => viewers[pos] as usize,
        }
    }
}

/// Per-viewer emit seam: called after `build_view` filled the view and the
/// thread-local `Tl` scratch; `deliver_one` pre-routed `view.events` + `bchunks`
/// into `view.rel` before `build_view`. Returns the bytes attributed to the viewer.
pub trait FanSink: Sync {
    fn deliver(&self, v: usize, view: &mut View, peer: &Peer, ctx: &FanCtx<'_>, tl: &mut Tl) -> u64;
    /// Steady UDP schedule: called on the worker that finished a socket's
    /// chunk so its datagrams leave immediately instead of at the tick-end
    /// barrier. Default no-op (bench sinks flush via their own barrier).
    fn flush_socket(&self, _sock: usize) {}
    /// Byte-paced TX smoothing hook (steady UDP Pass 2): called after a
    /// socket flush with the bytes queued since the last pace/flush.
    fn pace_bytes(&self, _bytes: u64) {}
    /// Whether TX byte pacing is enabled (gates the 64 KiB mid-chunk flush).
    fn pace_active(&self) -> bool { false }
    /// Bench v2: sample stride for `build_view` (scan) timing; 0 = untimed.
    #[cfg(feature = "bench")]
    fn scan_sample_every(&self) -> u64 { 0 }
    /// Bench v2: sampled `build_view` duration in nanoseconds.
    #[cfg(feature = "bench")]
    fn on_scan(&self, _ns: u64) {}
}

/// Production sink: exactly the previous inline UDP/TCP delivery.
pub struct ProdSink<'a> {
    pub stats: &'a NetStats,
    pub pace: Option<&'a super::pacing::TxPace>,
}

impl FanSink for ProdSink<'_> {
    /// Inline mode only: in sender mode the datagrams already sit in the
    /// per-port sender queues, and the tick-end wake/drain owns them.
    fn flush_socket(&self, sock: usize) {
        if crate::udp::tx_mode() == crate::udp::TxMode::Inline {
            crate::udp::flush_socket(sock, self.stats);
        }
    }

    fn pace_bytes(&self, bytes: u64) {
        if crate::udp::tx_mode() == crate::udp::TxMode::Inline {
            if let Some(p) = self.pace { p.on_flush(bytes); }
        }
    }

    fn pace_active(&self) -> bool { self.pace.is_some_and(|p| p.active()) }

    #[inline]
    fn deliver(&self, v: usize, view: &mut View, peer: &Peer, ctx: &FanCtx<'_>, tl: &mut Tl) -> u64 {
        match peer {
            Peer::Udp(s) => {
                let out = crate::udp::StateOut {
                    spans: &tl.state_spans,
                    edge: &tl.edge_k.all(),
                    rec: &ctx.grid.rec,
                    bob_frames: &tl.bob_buf,
                    tick: ctx.tick,
                    move_seq: ctx.move_seq[v],
                    x: ctx.xs[v],
                    y: ctx.ys[v],
                    state: ctx.states[v],
                    layer: ctx.layers[v],
                };
                crate::udp::send_tick(s, &mut view.rel, &[], &[], &[], ctx.tick, self.stats, &out)
            }
            Peer::Tcp(sh) => {
                // hand the bytes to the IO thread, in order: own events,
                // shared broadcast, then this client's view
                let mut o = sh.out.lock().unwrap();
                if o.bytes > crate::net::MAX_BACKLOG {
                    sh.kill.store(true, Ordering::Relaxed);
                }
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
                n
            }
        }
    }
}

/// Deliver one viewer slot through the sink (shared by LPT and both steady
/// passes): `build_view` (+ optional bench scan timing) then `sink.deliver`.
#[allow(unused_variables)]
pub(crate) fn deliver_one<S: FanSink>(sink: &S, v: usize, views_ptr: usize, players: &[Option<Player>], ctx: &FanCtx<'_>, bchunks: &[Arc<Vec<u8>>], seen: &mut u64, scan_every: u64) -> u64 {
    // SAFETY: same disjoint-slot invariant as the fan-out loop: each slot
    // appears exactly once in the schedule and each chunk runs once.
    let view = unsafe { &mut *(views_ptr as *mut View).add(v) };
    view.urgent_use = false;
    if !ctx.alive[v] { return 0; }
    let p = players[v].as_ref().unwrap(); if ctx.udp || matches!(&p.shared, Peer::Udp(_)) {
        let ack = if let Peer::Udp(s) = &p.shared { Some(s.peer_ack.load(Ordering::Acquire)) } else { None }; view.rel.begin_tick(&mut view.events, bchunks, ack);
    }
    TL.with(|tl| {
        let tl = &mut *tl.borrow_mut();
        #[cfg(feature = "bench")]
        let t_scan = (scan_every != 0 && seen.is_multiple_of(scan_every)).then(std::time::Instant::now);
        build_view(v, view, ctx, tl);
        #[cfg(feature = "bench")]
        if let Some(t) = t_scan { sink.on_scan(t.elapsed().as_nanos() as u64); }
        *seen += 1;
        sink.deliver(v, view, &p.shared, ctx, tl)
    })
}

fn udp_sock(players: &[Option<Player>], v: usize) -> Option<usize> {
    match players[v].as_ref().map(|p| &p.shared) { Some(Peer::Udp(s)) => Some(s.sock), _ => None }
}

/// Execute one steady chunk `[a, a+len)` of `viewers`. Unpaced: single pass
/// in order (flush on socket switch / chunk end). Paced: Pass 1 delivers
/// `urgent_use` viewers first, Pass 2 delivers the rest byte-paced.
#[allow(unused_variables)]
pub(crate) fn exec_steady_chunk<S: FanSink>(sink: &S, viewers: &[u32], a: usize, len: usize, views_ptr: usize, players: &[Option<Player>], ctx: &FanCtx<'_>, bchunks: &[Arc<Vec<u8>>], seen: &mut u64, scan_every: u64) -> u64 {
    let mut local = 0u64;
    if !sink.pace_active() {
        let mut prev_sock: Option<usize> = None;
        for k in a..a + len {
            let v = viewers[k] as usize;
            if !ctx.alive[v] { continue; }
            super::simd::prefetch_viewer(viewers, k, a + len, views_ptr, players, ctx);
            if let Some(sock) = udp_sock(players, v) {
                if prev_sock.is_some_and(|p| p != sock) { sink.flush_socket(prev_sock.unwrap()); }
                prev_sock = Some(sock);
            }
            local += deliver_one(sink, v, views_ptr, players, ctx, bchunks, seen, scan_every);
        }
        if let Some(sock) = prev_sock { sink.flush_socket(sock); }
        return local;
    }
    let mut urgent_pos: Vec<usize> = Vec::new();
    let mut prev_sock: Option<usize> = None;
    for k in a..a + len {
        let v = viewers[k] as usize;
        if !ctx.alive[v] { continue; }
        let urgent = { let view = unsafe { &mut *(views_ptr as *mut View).add(v) }; let u = view.urgent_use; if u { view.urgent_use = false; } u };
        if !urgent { continue; }
        urgent_pos.push(k);
        if let Some(sock) = udp_sock(players, v) {
            if prev_sock.is_some_and(|p| p != sock) { sink.flush_socket(prev_sock.unwrap()); }
            prev_sock = Some(sock);
        }
        local += deliver_one(sink, v, views_ptr, players, ctx, bchunks, seen, scan_every);
    }
    if let Some(sock) = prev_sock { sink.flush_socket(sock); }
    let mut ui = 0usize;
    let mut prev_sock: Option<usize> = None;
    let mut unflushed = 0u64;
    for k in a..a + len {
        if ui < urgent_pos.len() && urgent_pos[ui] == k { ui += 1; continue; }
        let v = viewers[k] as usize;
        if !ctx.alive[v] { continue; }
        super::simd::prefetch_viewer(viewers, k, a + len, views_ptr, players, ctx);
        let sock = udp_sock(players, v);
        if let (Some(prev), Some(sock)) = (prev_sock, sock) {
            if prev != sock {
                sink.flush_socket(prev);
                if unflushed > 0 { sink.pace_bytes(unflushed); unflushed = 0; }
            }
        }
        if let Some(s) = sock { prev_sock = Some(s); }
        let bytes = deliver_one(sink, v, views_ptr, players, ctx, bchunks, seen, scan_every);
        local += bytes;
        if let Some(sock) = sock {
            unflushed += bytes;
            if sink.pace_active() && unflushed >= super::pacing::PACE_STEP_BYTES {
                sink.flush_socket(sock);
                sink.pace_bytes(unflushed);
                unflushed = 0;
            }
        }
    }
    if let Some(sock) = prev_sock {
        sink.flush_socket(sock);
        if unflushed > 0 { sink.pace_bytes(unflushed); }
    }
    local
}

impl super::World {
    /// Production entry point: the shared schedule with [`ProdSink`], then the
    /// UDP worker flush exactly as before.
    pub(crate) fn fanout(&mut self, stats: &NetStats) -> u64 {
        let pace = super::pacing::TxPace::new(self.tick_start, self.last_tick_bytes, super::pacing::pace_ms());
        let n = self.fanout_with_sink(&ProdSink { stats, pace: Some(&pace) });
        self.last_tick_bytes = n;
        // After fanout_with_sink (it refreshes `steady.ok`): every steady chunk
        // already flushed each socket on switch/chunk-end, so the barrier is
        // redundant. `socket_count()>0`: without installed sockets flush_socket
        // is a no-op stub (tests), where the barrier still accounts/drains.
        let steady_inline = self.udp && crate::udp::tx_mode() == crate::udp::TxMode::Inline && split_mode() == SplitMode::Chunks && self.steady.ok && crate::udp::socket_count() > 0;
        if self.udp {
            if crate::udp::tx_mode() == crate::udp::TxMode::Sender {
                // E2.3/E2.4a: no broadcast flush barrier; coalesced sender wake
                // when sender threads run, else the local-drain stub (bench).
                crate::udp::drain_or_wake(stats);
            } else if !steady_inline {
                crate::udp::flush_workers(stats);
            }
        }
        n
    }

    /// Shared schedule: steady socket chunks (UDP, default) or LPT bounded
    /// work units (TCP/bench worlds, `TIDE_SPLIT=lpt`), claimed over the
    /// atomic cursor, with per-viewer delivery through `sink`. Does not run
    /// the tick-end UDP flush (`World::fanout` owns that barrier).
    pub(crate) fn fanout_with_sink<S: FanSink>(&mut self, sink: &S) -> u64 {
        // the tick's broadcast bytes, shared by every connection without copying
        let bcast = Arc::new(std::mem::take(&mut self.bcast));
        let bchunks = if self.udp { crate::udp::chunk_broadcast(&bcast) } else { Vec::new() };

        // Steady schedule (#150, V5-2.1a): cached socket-grouped partition,
        // rebuilt O(N) only when membership, socket count or chunks change;
        // any alive non-UDP viewer flips `ok` off and falls back to LPT.
        if self.udp && split_mode() == SplitMode::Chunks {
            let (nports, nchunks) = (crate::udp::socket_count(), chunk_count());
            if self.steady.dirty || self.steady.ports != nports || self.steady.nchunks != nchunks {
                let c = &mut self.steady;
                c.viewers.clear();
                c.ranges.clear();
                let mut buckets: Vec<Vec<u32>> = vec![Vec::new(); nports.max(1)];
                let mut ok = true;
                for v in 0..self.alive.len() {
                    if !self.alive[v] { continue; }
                    match self.players[v].as_ref().map(|p| &p.shared) {
                        Some(Peer::Udp(s)) => {
                            if buckets.len() <= s.sock { buckets.resize_with(s.sock + 1, Vec::new); }
                            buckets[s.sock].push(v as u32);
                        }
                        _ => { ok = false; break; }
                    }
                }
                if ok {
                    let lens: Vec<usize> = buckets.iter().map(Vec::len).collect();
                    for b in &buckets { c.viewers.extend_from_slice(b); }
                    c.ranges = steady_ranges(&lens, nchunks);
                }
                (c.ok, c.dirty, c.ports, c.nchunks) = (ok, false, nports, nchunks);
            }
        }
        let schedule = if self.udp && split_mode() == SplitMode::Chunks && self.steady.ok {
            Schedule::Steady { viewers: &self.steady.viewers, ranges: &self.steady.ranges }
        } else {
            // LPT work units: occupied cells sorted by occupancy, densest
            // first, split to bounded (≤UNIT_MAX) viewer ranges.
            super::grid_chord::chord_work_units(&mut self.grid);
            Schedule::Lpt { items: &self.grid.items, ranges: &self.grid.work_units[..] }
        };

        let ctx = FanCtx {
            tick: self.tick, alive: &self.alive, ids: &self.ids, xs: &self.xs, ys: &self.ys,
            states: &self.states, layers: &self.layers, move_seq: &self.move_seq, names: &self.names,
            info_rows: &self.info_rows, chat_idx: &self.chat_idx, chats: &self.chats, bob: &self.bob,
            grid: &self.grid, bcast: &bcast, udp: self.udp, hist_x: &self.hist_x, hist_y: &self.hist_y,
            hist_id: &self.hist_id, join_tick: &self.join_tick, dead_ring: &self.dead_ring, chat_ring: &self.chat_ring,
        };
        let players = &self.players;
        let views = ViewSlice(self.views.as_mut_ptr());
        let views_ptr = views.0 as usize;
        let cursor = AtomicUsize::new(0);
        #[cfg(feature = "bench")]
        let scan_every = sink.scan_sample_every();
        #[cfg(not(feature = "bench"))]
        let scan_every = 0u64;
        let (total, nworkers) = (AtomicU64::new(0), rayon::current_num_threads().max(1));
        let busy_ns: [AtomicU64; 64] = std::array::from_fn(|_| AtomicU64::new(0));
        (0..nworkers * TASKS_PER_WORKER).into_par_iter().for_each(|_| {
            let (t0, mut local, mut seen) = (std::time::Instant::now(), 0u64, 0u64);
            loop {
                let i = cursor.fetch_add(1, Ordering::Relaxed);
                if i >= schedule.len() { break; }
                let (a, len) = schedule.range(i);
                match &schedule {
                    Schedule::Steady { viewers, .. } => {
                        local += exec_steady_chunk(sink, viewers, a, len, views_ptr, players, &ctx, &bchunks, &mut seen, scan_every);
                    }
                    Schedule::Lpt { .. } => {
                        for k in a..a + len {
                            let v = schedule.slot(k);
                            if !ctx.alive[v] { continue; }
                            { let view = unsafe { &mut *(views_ptr as *mut View).add(v) }; view.urgent_use = false; }
                            local += deliver_one(sink, v, views_ptr, players, &ctx, &bchunks, &mut seen, scan_every);
                        }
                    }
                }
            }
            total.fetch_add(local, Ordering::Relaxed);
            busy_ns[rayon::current_thread_index().unwrap_or(0).min(63)].fetch_add(t0.elapsed().as_nanos() as u64, Ordering::Relaxed);
        });
        let (mut max_ns, mut min_ns, mut sum_ns) = (0u64, u64::MAX, 0u64);
        for a in busy_ns.iter().take(nworkers.min(64)) { let ns = a.load(Ordering::Relaxed); max_ns = max_ns.max(ns); min_ns = min_ns.min(ns); sum_ns += ns; }
        self.fan_busy = (max_ns as f64 / 1e6, sum_ns as f64 / nworkers.min(64).max(1) as f64 / 1e6, (if min_ns == u64::MAX { 0 } else { min_ns }) as f64 / 1e6);
        total.into_inner()
    }

    /// Bench hook (B1): run the shared schedule with a caller-provided sink on
    /// a benchmark world. `B2`/`B4` build pack/full-send sinks on it.
    #[cfg(feature = "bench")]
    pub fn bench_fanout_with_sink<S: FanSink>(&mut self, sink: &S) -> u64 {
        self.fanout_with_sink(sink)
    }
    /// Bench hook: run production `World::fanout` (incl. the steady-inline
    /// flush-barrier skip) for real-socket integration tests.
    #[cfg(feature = "bench")]
    pub fn bench_fanout(&mut self, stats: &NetStats) -> u64 { self.fanout(stats) }
}
