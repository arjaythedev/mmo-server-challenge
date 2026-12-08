//! One tick's apply phase (worker 0) and send phase (each worker), and the absolute-deadline clock.

use crate::actions::{apply_layer, apply_move, apply_use, step, UseReply};
use crate::grid::Grid;
use crate::names;
use crate::packer::{pack_tick, Hdr};
use crate::players::{Players, SLOTS_PER_WORKER};
use crate::server::{Msg, Net, Session, St};
use crate::spawn::{spawn, Occupancy};
use crate::stats::Stats;
use crate::vis::{view, ViewOut};
use crate::wire;
use std::sync::atomic::Ordering::Relaxed;
use tide::core::{core, HotspotPath};
use tide::map::TerrainMap;
use tide::proto::C_USE;
use tide::rng::SplitMix64;

pub const TICK_NS: u64 = 50_000_000;
/// Reliable wire bytes per client per tick. A join into a crowd queues an INFO (24 B) per player in
/// view; 64 KiB carries about 2,700 of them the same tick, so new messages never wait under normal
/// load. It is at most about 50 reliable segments, leaving 200 of the 255 for STATE records.
const DUE_BUDGET: usize = 64 * 1024;
/// `wire::leave` takes at most 320 ids (one 1,289-byte frame).
const LEAVE_IDS: usize = 320;
const FLUSH_EVERY: usize = 32;

pub fn now_ns() -> u64 {
    // SAFETY: an all-zero timespec is valid, and clock_gettime only writes the one we pass.
    let ts = unsafe {
        let mut ts: libc::timespec = std::mem::zeroed();
        libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut ts);
        ts
    };
    ts.tv_sec as u64 * 1_000_000_000 + ts.tv_nsec as u64
}

/// Sleeps until CLOCK_MONOTONIC reaches `ns`; returns at once when it already has (catch-up after an overrun).
pub fn sleep_until(ns: u64) {
    let ts = libc::timespec { tv_sec: (ns / 1_000_000_000) as _, tv_nsec: (ns % 1_000_000_000) as _ };
    // SAFETY: an absolute sleep reading only `ts`; EINTR resumes toward the same deadline.
    while unsafe { libc::clock_nanosleep(libc::CLOCK_MONOTONIC, libc::TIMER_ABSTIME, &ts, std::ptr::null_mut()) } == libc::EINTR {}
}

/// Records the phase that started at `t0` and returns now.
pub fn lap(stats: &Stats, phase: usize, t0: u64) -> u64 {
    let t = now_ns();
    stats.phase(phase, ((t - t0) / 1000).min(u32::MAX as u64) as u32);
    t
}

pub(crate) struct Game {
    pub players: Players,
    grid: Grid,
    occ: Occupancy,
    names: Vec<String>,
    hot: HotspotPath,
    map: TerrainMap,
    /// USE rolls and spawn draws.
    rng: SplitMix64,
    next_id: u32,
    pub live: u64,
}

impl Game {
    pub fn new(players: Players, seed: u64, entropy: u64) -> Self {
        let n = players.alive.len();
        let map = TerrainMap::open();
        Game {
            players,
            grid: Grid::new(n),
            occ: Occupancy::new(),
            names: vec![String::new(); n],
            hot: HotspotPath::new(seed, &map),
            map,
            rng: SplitMix64(entropy),
            next_id: 1,
            live: 0,
        }
    }

    fn hotspot(&self, out: &mut Vec<u8>, tick: u32) {
        wire::hotspot(out, tick, self.hot.x as f32, self.hot.y as f32, core().hotspot.radius as f32);
    }

    /// One client message, at the tick boundary; replies go to `out`.
    fn handle(&mut self, w: usize, slot: &mut Option<usize>, m: Msg, tick: u32, out: &mut Vec<u8>) {
        match (m, *slot) {
            (Msg::Hello(raw), None) => {
                let id = self.next_id;
                // shortcut: no free slot of this id's residue in the worker range ignores the HELLO
                // (needs over 2,048 players of one residue on one worker); the client times out
                let Some(s) = self.players.alloc(w, id, tick) else { return };
                self.next_id += 1;
                self.live += 1;
                // Don't spawn into the brawl: the quietest of 8 spots away from the drop.
                let (x, y) = spawn(&mut self.rng, (self.hot.x, self.hot.y), &self.occ);
                (self.players.x[s], self.players.y[s]) = (x, y);
                self.names[s] = names::sanitize(&raw, id);
                *slot = Some(s);
                wire::welcome(out, id, tick, x, y, &self.names[s]);
                self.hotspot(out, tick);
            }
            (Msg::Move(seq, dx, dy), Some(s)) => apply_move(&mut self.players, s, seq, dx, dy),
            (Msg::Use(seq), Some(s)) => match apply_use(&mut self.players, s, tick, self.rng.f64()) {
                UseReply::Result { outcome, balance } => wire::result(out, seq, outcome, balance),
                UseReply::TooSoon => wire::reject(out, C_USE, 15),
            },
            (Msg::Layer(layer), Some(_)) => {
                if let Some((op, reason)) = apply_layer(layer) {
                    wire::reject(out, op, reason);
                }
            }
            _ => {} // nothing counts before HELLO, and only the first HELLO does
        }
    }
}

/// Phase 2 (worker 0 alone): the hotspot period of `tick` first, so a join on a period's first tick gets
/// the new HOTSPOT; then every worker's leaves and client messages in arrival order; then movement,
/// spawn occupancy and the grid.
pub(crate) fn apply(g: &mut Game, workers: &mut [&mut Vec<Session>], tick: u32) {
    g.hot.seek((tick / core().hotspot.every_ticks) as u64, &g.map);
    let mut out = Vec::new();
    for (w, sess) in workers.iter_mut().enumerate() {
        for s in sess.iter_mut() {
            match s.st {
                St::Closing => {
                    if let Some(slot) = s.slot.take() {
                        g.players.free(slot, tick);
                        g.live -= 1;
                    }
                    s.st = St::Free;
                }
                St::Open if !s.inbox.is_empty() => {
                    out.clear();
                    for m in s.inbox.drain(..) {
                        g.handle(w, &mut s.slot, m, tick, &mut out);
                    }
                    if !out.is_empty() {
                        s.out.push(&out);
                    }
                }
                _ => {}
            }
        }
    }
    let n = g.players.alive.len();
    step(&mut g.players, 0..n);
    g.occ.rebuild(&g.players);
    g.grid.build(&g.players, tick);
}

#[derive(Default)]
pub(crate) struct SendScratch {
    view: ViewOut,
    frames: Vec<u8>,
    tick_end: Vec<u8>,
    out: Vec<u8>,
}

/// Phase 3 (each worker, its own sessions): HOTSPOT on a period's first tick, LEAVE and INFO from the
/// visibility pass, then due reliable messages, STATE records and TICK_END, sent as soon as each client
/// is built (`sendmmsg` every 32 clients).
#[allow(clippy::too_many_arguments)]
pub(crate) fn send(net: &mut Net, g: &Game, sess: &mut [Session], rows: &mut [u64], wpr: usize, w: usize, tick: u32, x: &mut SendScratch, stats: &Stats) {
    let p = &g.players;
    let mut built = 0;
    for i in 0..sess.len() {
        let Some(slot) = sess[i].slot.filter(|_| sess[i].st == St::Open) else { continue };
        let s = &mut sess[i];
        let row = &mut rows[(slot - w * SLOTS_PER_WORKER) * wpr..][..wpr];
        let joined_now = p.joined[slot] == tick;
        if joined_now {
            row.fill(0); // a new occupant of the slot starts seeing nobody
        }
        x.frames.clear();
        if tick % core().hotspot.every_ticks == 0 && !joined_now {
            g.hotspot(&mut x.frames, tick); // joiners already got this period's in their WELCOME bundle
        }
        view(tick, slot, p, &g.grid, row, &mut x.view);
        for ids in x.view.leaves.chunks(LEAVE_IDS) {
            wire::leave(&mut x.frames, tick, ids);
        }
        for &o in &x.view.info {
            wire::info(&mut x.frames, p.id[o], &g.names[o]);
        }
        if !x.frames.is_empty() {
            s.out.push(&x.frames);
        }
        if s.out.over_limit() {
            net.close(sess, i, true); // the client stopped acking
            continue;
        }
        let due = s.out.due(tick, DUE_BUDGET);
        let resent = due.iter().filter(|d| d.0 <= s.max_sent).count();
        s.max_sent = due.last().map_or(s.max_sent, |d| d.0.max(s.max_sent));
        let rel: Vec<(u32, &[u8])> = due.into_iter().map(|(seq, r)| (seq, s.out.body(r))).collect();
        x.tick_end.clear();
        wire::tick_end(&mut x.tick_end, tick, p.move_seq[slot], p.x[slot], p.y[slot], p.flags(slot, tick), 0);
        x.out.clear();
        let hdr = Hdr { session: s.sid, ack: s.inp.ack(), tick, rel_next: s.out.rel_next() };
        let pk = pack_tick(&mut x.out, &hdr, &rel, &x.view.records, &x.tick_end);
        for &(at, len, segs) in &pk.msgs {
            net.batches[s.sock].push(s.addr, &x.out[at..at + len], segs);
        }
        stats.tx_bytes.fetch_add(x.out.len() as u64, Relaxed);
        stats.tx_pkts.fetch_add(pk.nseg as u64, Relaxed);
        stats.resends.fetch_add(resent as u64, Relaxed);
        built += 1;
        if built % FLUSH_EVERY == 0 {
            flush(net, stats);
        }
    }
    flush(net, stats);
}

fn flush(net: &mut Net, stats: &Stats) {
    for (b, s) in net.batches.iter_mut().zip(&net.socks) {
        let r = b.flush(s);
        stats.eagain.fetch_add(r.eagain as u64, Relaxed);
        stats.other_err.fetch_add(r.other_err as u64, Relaxed);
    }
}
