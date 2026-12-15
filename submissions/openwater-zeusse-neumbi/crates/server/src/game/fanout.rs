//! Spatial-order parallel fan-out (Phase 2.4): viewers are scheduled
//! in grid-cell order (densest cells first, LPT), so adjacent viewers
//! share the same hot cells in L1/L2 and hotspot stragglers start at
//! t=0 instead of stalling the tail. Work units are pulled through a
//! lock-free `AtomicUsize` cursor by Rayon workers.

use super::aoi::build_view;
use super::types::*;
use crate::net::{NetStats, Peer};
use rayon::prelude::*;
use std::cmp::Reverse;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;

/// Raw pointer to the views array (disjoint-slot access, below).
struct ViewSlice(*mut View);
// SAFETY (established at both use sites): `grid.items` is a
// permutation of exactly the alive slots, cell ranges partition it,
// and each work unit is claimed exactly once via the atomic cursor.
unsafe impl Send for ViewSlice {}
unsafe impl Sync for ViewSlice {}

impl super::World {
    pub(crate) fn fanout(&mut self, stats: &NetStats) -> u64 {
        // the tick's broadcast bytes, shared by every connection without copying
        let bcast = Arc::new(std::mem::take(&mut self.bcast));
        let bchunks = if self.udp { crate::udp::chunk_broadcast(&bcast) } else { Vec::new() };

        // LPT work units: occupied cells sorted by occupancy, densest
        // first. The scratch vec lives in the grid (no per-tick alloc).
        {
            let cells = &self.grid.cells;
            let work = &mut self.grid.work_cells;
            work.clear();
            work.extend_from_slice(&self.grid.dirty);
            work.par_sort_unstable_by_key(|&c| Reverse(cells[c as usize].len));
        }

        // Bounded work units (≤64 viewers): a dense hotspot cell can
        // hold hundreds of viewers; whole-cell units would let one
        // worker straggle while others idle.
        {
            let ncells = self.grid.work_cells.len();
            self.grid.work_units.clear();
            for ci in 0..ncells {
                let cell = self.grid.work_cells[ci] as usize;
                let meta = &self.grid.cells[cell];
                let (mut s0, b0) = (meta.off, meta.off + meta.len);
                while s0 < b0 {
                    let e0 = (s0 + 64).min(b0);
                    self.grid.work_units.push((s0, e0));
                    s0 = e0;
                }
            }
        }
        let ctx = FanCtx {
            tick: self.tick,
            alive: &self.alive,
            ids: &self.ids,
            xs: &self.xs,
            ys: &self.ys,
            states: &self.states,
            layers: &self.layers,
            move_seq: &self.move_seq,
            names: &self.names,
            chat_idx: &self.chat_idx,
            chats: &self.chats,
            bob: &self.bob,
            grid: &self.grid,
            bcast: &bcast,
            udp: self.udp,
            hist_x: &self.hist_x,
            hist_y: &self.hist_y,
            hist_id: &self.hist_id,
            join_tick: &self.join_tick,
            dead_ring: &self.dead_ring,
            chat_ring: &self.chat_ring,
        };
        let players = &self.players;
        let items = &self.grid.items;
        let units = &self.grid.work_units[..];
        let views = ViewSlice(self.views.as_mut_ptr());
        let views_ptr = views.0 as usize;
        let cursor = AtomicUsize::new(0);
        let total = AtomicU64::new(0);
        let nworkers = rayon::current_num_threads().max(1);
        (0..nworkers * 2).into_par_iter().for_each(|_| {
            let mut local = 0u64;
            loop {
                let i = cursor.fetch_add(1, Ordering::Relaxed);
                if i >= units.len() {
                    break;
                }
                let (a, b) = units[i];
                for k in a..b {
                    let v = items[k as usize] as usize;
                    // SAFETY: each alive slot appears exactly once in
                    // `items` (scatter invariant) and each cell unit
                    // runs once, so every `view` is visited by exactly
                    // one worker iteration at a time and never aliased.
                    let view = unsafe { &mut *(views_ptr as *mut View).add(v) };
                    if !ctx.alive[v] {
                        continue;
                    }
                    let p = players[v].as_ref().unwrap();
                    local += TL.with(|tl| {
                        let tl = &mut *tl.borrow_mut();
                        build_view(v, view, &ctx, tl);
                        match &p.shared {
                            Peer::Udp(s) => {
                                let out = crate::udp::StateOut {
                                    spans: &tl.state_spans,
                                    rec: &ctx.grid.rec,
                                    bob_frames: &tl.bob_buf,
                                    tick: ctx.tick,
                                    move_seq: ctx.move_seq[v],
                                    x: ctx.xs[v],
                                    y: ctx.ys[v],
                                    state: ctx.states[v],
                                    layer: ctx.layers[v],
                                };
                                let n = crate::udp::send_tick(s, &view.events, &bchunks, &tl.rel_buf, ctx.tick, stats, &out);
                                view.events.clear();
                                n
                            }
                            Peer::Tcp(sh) => {
                                // hand the bytes to the IO thread, in
                                // order: own events, shared broadcast,
                                // then this client's view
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
                    });
                }
            }
            total.fetch_add(local, Ordering::Relaxed);
        });
        if self.udp {
            crate::udp::flush_workers(stats);
        }
        total.into_inner()
    }
}
