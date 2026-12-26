//! Visibility and the per-tick fan-out.
//!
//! What each viewer must get (docs/CORE.md -> What every player sees):
//! everyone within 50 every tick, everyone within 150 at least every 4th
//! tick, nobody beyond 155. Enters and leaves in the far ring may lag by up
//! to 4 ticks; within 50 a player must appear at once.
//!
//! The cheap way to do exactly that:
//!
//! - Every target has a phase `id % 4`; on tick t the targets with
//!   `(phase + t) % 4 == 0` are "due" and every far viewer gets them. So each
//!   far record goes out exactly every 4th tick, and the load is spread
//!   evenly over ticks.
//! - Every viewer keeps its visible set split by target phase. Once every 4
//!   ticks (staggered by viewer) it does a full recompute: scan everyone
//!   within the keep radius, enter newcomers within 150 (INFO + a record
//!   right away), leave whoever is gone.
//! - On the other 3 ticks a viewer only scans the 50-unit ring (all of it,
//!   every tick) and walks the due quarter of its set (a record if still in
//!   range, else LEAVE). A non-fresh player within 50 is always already in
//!   the set: at the viewer's last recompute (at most 3 ticks ago) they were
//!   within 50 + 3 * 10 < 150. Only players who joined since can be new, and
//!   those are flagged fresh in the grid.
//!
//! So per tick a viewer touches its near ring plus about half its visible
//! set, instead of everything within 155 several times over.

use crate::core::*;
use crate::net::{Net, REL_MAX};
use crate::tx::{Packer, Tx, REC};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering::*};

pub const CELL: f32 = 25.0;
pub const GRID: usize = 400;
pub const NEVER: u32 = u32::MAX;
/// Resend an unacked reliable message after this many ticks (clients ack
/// within ~100 ms, so this only fires on real loss).
const RESEND: u32 = 6;
/// A client this far behind on acks is gone.
pub const MAX_BACKLOG: usize = 512 * 1024;
/// At most this many reliable bytes per client per tick (resends after a stall).
const REL_BUDGET: usize = 24 * 1024;
const LEAVE_MAX: usize = 300;
const CHUNK: usize = 16;
pub const FL_FRESH: u8 = 1;
pub const S_LEAVE: u8 = 0x83;
pub const S_INFO: u8 = 0x84;
/// Cap on records per client per tick (a pathological pile-up can't make
/// a tick's message larger than 255 segments).
const MAX_RECS: usize = 150 * 105;

#[derive(Clone, Copy, Default)]
pub struct Name {
    pub len: u8,
    pub b: [u8; 16],
}

impl Name {
    pub fn new(s: &[u8]) -> Name {
        let mut n = Name::default();
        let l = s.len().min(16);
        n.b[..l].copy_from_slice(&s[..l]);
        n.len = l as u8;
        n
    }
    pub fn bytes(&self) -> &[u8] {
        &self.b[..self.len as usize]
    }
}

#[derive(Clone, Copy)]
struct Msg {
    seq: u32,
    off: u32,
    len: u32,
    sent: u32,
}

/// A client's unacked reliable messages, in one compacting byte buffer.
#[derive(Default)]
pub struct RelQueue {
    buf: Vec<u8>,
    head: usize,
    msgs: VecDeque<Msg>,
}

impl RelQueue {
    fn push(&mut self, seq: u32, body: &[u8]) {
        let off = self.buf.len() as u32;
        self.buf.extend_from_slice(body);
        self.msgs.push_back(Msg { seq, off, len: body.len() as u32, sent: NEVER });
    }
    fn ack(&mut self, ack: u32) {
        while self.msgs.front().is_some_and(|m| m.seq < ack) {
            self.msgs.pop_front();
        }
        match self.msgs.front() {
            None => {
                self.buf.clear();
                self.head = 0;
            }
            Some(m) => {
                self.head = m.off as usize;
                if self.head > 16 * 1024 && self.head * 2 > self.buf.len() {
                    let h = self.head;
                    self.buf.drain(..h);
                    for m in self.msgs.iter_mut() {
                        m.off -= h as u32;
                    }
                    self.head = 0;
                }
            }
        }
    }
    pub fn backlog(&self) -> usize {
        self.buf.len() - self.head
    }
    pub fn reset(&mut self) {
        self.buf.clear();
        self.head = 0;
        self.msgs.clear();
    }
}

/// Per player slot: the connection and everything the fan-out keeps for it.
/// During a fan-out each one is touched by exactly one worker.
#[derive(Default)]
pub struct Out {
    pub cid: u32,
    pub gen: u32,
    pub sid: u32,
    pub ip: u32,
    pub port: u16,
    pub sock: u16,
    pub next_seq: u32,
    pub rel: RelQueue,
    /// reliable frames for this client, queued this tick
    pub pending: Vec<u8>,
    /// visible set by target phase: (id << 32 | slot)
    pub vis: [Vec<u64>; 4],
    /// recompute phase
    pub rp: u8,
    /// joined this tick: recompute now
    pub fresh: bool,
    pub kill: bool,
}

/// Players bucketed by 25-unit cell, positions stored in cell order so a
/// row of cells is one contiguous run.
pub struct Grid {
    pub start: Vec<u32>,
    cur: Vec<u32>,
    cell: Vec<u32>,
    pub x: Vec<f32>,
    pub y: Vec<f32>,
    pub slot: Vec<u32>,
    pub id: Vec<u32>,
    pub ph: Vec<u8>,
    pub fl: Vec<u8>,
    pub rec: Vec<[u8; 16]>,
}

#[inline]
pub fn cell_of(x: f32, y: f32) -> usize {
    let cx = ((x / CELL) as usize).min(GRID - 1);
    let cy = ((y / CELL) as usize).min(GRID - 1);
    cy * GRID + cx
}

impl Grid {
    pub fn new() -> Grid {
        Grid {
            start: vec![0; GRID * GRID + 1],
            cur: vec![0; GRID * GRID + 1],
            cell: Vec::new(),
            x: Vec::new(),
            y: Vec::new(),
            slot: Vec::new(),
            id: Vec::new(),
            ph: Vec::new(),
            fl: Vec::new(),
            rec: Vec::new(),
        }
    }

    /// Counting sort of the live players into cells.
    #[allow(clippy::too_many_arguments)]
    pub fn build(&mut self, alive: &[bool], xs: &[f32], ys: &[f32], ids: &[u32], ph: &[u8], fresh: impl Fn(usize) -> bool, rec: &[[u8; 16]]) {
        let n = alive.len();
        self.cell.resize(n, 0);
        self.start.fill(0);
        let mut live = 0;
        for q in 0..n {
            if alive[q] {
                let c = cell_of(xs[q], ys[q]);
                self.cell[q] = c as u32;
                self.start[c + 1] += 1;
                live += 1;
            }
        }
        for i in 1..self.start.len() {
            self.start[i] += self.start[i - 1];
        }
        self.cur.copy_from_slice(&self.start);
        for v in [&mut self.x, &mut self.y] {
            v.resize(live, 0.0);
        }
        self.slot.resize(live, 0);
        self.id.resize(live, 0);
        self.ph.resize(live, 0);
        self.fl.resize(live, 0);
        self.rec.resize(live, [0; 16]);
        for q in 0..n {
            if alive[q] {
                let c = self.cell[q] as usize;
                let k = self.cur[c] as usize;
                self.cur[c] += 1;
                self.x[k] = xs[q];
                self.y[k] = ys[q];
                self.slot[k] = q as u32;
                self.id[k] = ids[q];
                self.ph[k] = ph[q];
                self.fl[k] = if fresh(q) { FL_FRESH } else { 0 };
                self.rec[k] = rec[q];
            }
        }
    }

    /// Call `f(a, b)` for every contiguous run of grid entries whose cells
    /// can hold a point within `r` of (x, y) (rows clipped to the circle).
    #[inline]
    pub fn rows(&self, x: f32, y: f32, r: f32, mut f: impl FnMut(usize, usize)) {
        let y0 = (((y - r).max(0.0) / CELL) as usize).min(GRID - 1);
        let y1 = (((y + r).max(0.0) / CELL) as usize).min(GRID - 1);
        for gy in y0..=y1 {
            let (top, bot) = (gy as f32 * CELL, (gy + 1) as f32 * CELL);
            let dy = if y < top { top - y } else if y > bot { y - bot } else { 0.0 };
            if dy > r {
                continue;
            }
            let w = (r * r - dy * dy).sqrt() + 0.01;
            let x0 = (((x - w).max(0.0) / CELL) as usize).min(GRID - 1);
            let x1 = (((x + w).max(0.0) / CELL) as usize).min(GRID - 1);
            let row = gy * GRID;
            let (a, b) = (self.start[row + x0] as usize, self.start[row + x1 + 1] as usize);
            if a < b {
                f(a, b);
            }
        }
    }
}

/// Per worker scratch, reused every tick.
pub struct Scratch {
    stamp: Vec<u64>,
    gen: u32,
    recs: Vec<u8>,
    leaves: Vec<u32>,
    pub tx: Tx,
    pub enters: u64,
    pub leaves_n: u64,
    pub recs_n: u64,
}

impl Scratch {
    pub fn new() -> Scratch {
        Scratch { stamp: Vec::new(), gen: 0, recs: Vec::with_capacity(64 * 1024), leaves: Vec::new(), tx: Tx::new(), enters: 0, leaves_n: 0, recs_n: 0 }
    }
}

pub struct Fan<'a> {
    pub tick: u32,
    pub keep: f32,
    pub alive: &'a [bool],
    pub ids: &'a [u32],
    pub xs: &'a [f32],
    pub ys: &'a [f32],
    pub rec: &'a [[u8; 16]],
    pub mseq: &'a [u32],
    pub flags: &'a [u8],
    pub names: &'a [Name],
    pub grid: &'a Grid,
    pub bcast: &'a [u8],
    pub order: &'a [u32],
    pub outs: *mut Out,
    pub scratch: *mut Scratch,
    pub net: &'a Net,
    pub next: AtomicUsize,
}

// Workers only touch the `Out` of the viewers they claim (each claimed once
// through `next`) and their own `Scratch`; everything else is read-only.
unsafe impl Sync for Fan<'_> {}

const NEAR2: f32 = NEAR * NEAR;
const AOI2: f32 = AOI * AOI;

#[inline]
fn push_rec(recs: &mut Vec<u8>, r: &[u8; 16]) {
    recs.extend_from_slice(&r[..REC]);
}

fn info(p: &mut Vec<u8>, id: u32, n: &Name) {
    let len = 1 + 4 + 1 + n.len as usize;
    p.extend_from_slice(&(len as u16).to_le_bytes());
    p.push(S_INFO);
    p.extend_from_slice(&id.to_le_bytes());
    p.push(n.len);
    p.extend_from_slice(n.bytes());
}

impl Fan<'_> {
    pub fn work(&self, w: usize) {
        let sc = unsafe { &mut *self.scratch.add(w) };
        if sc.stamp.len() < self.alive.len() {
            sc.stamp.resize(self.alive.len(), 0);
        }
        loop {
            let i = self.next.fetch_add(CHUNK, Relaxed);
            if i >= self.order.len() {
                break;
            }
            for &v in &self.order[i..(i + CHUNK).min(self.order.len())] {
                self.view(v as usize, sc);
            }
        }
        sc.tx.flush(self.net);
    }

    fn view(&self, v: usize, sc: &mut Scratch) {
        let o = unsafe { &mut *self.outs.add(v) };
        if o.kill {
            return;
        }
        let t = self.tick;
        sc.recs.clear();
        sc.leaves.clear();
        o.pending.extend_from_slice(self.bcast);
        let due = ((FAR_EVERY - t % FAR_EVERY) % FAR_EVERY) as u8;
        if o.fresh || (o.rp as u32 + t) % FAR_EVERY == 0 {
            o.fresh = false;
            self.full(v, o, sc, due);
        } else {
            self.partial(v, o, sc, due);
        }
        sc.recs_n += (sc.recs.len() / REC) as u64;
        if sc.recs.len() > MAX_RECS * REC {
            sc.recs.truncate(MAX_RECS * REC);
        }
        // LEAVE frames
        sc.leaves_n += sc.leaves.len() as u64;
        for ch in sc.leaves.chunks(LEAVE_MAX) {
            let len = 1 + 4 + 2 + 4 * ch.len();
            o.pending.extend_from_slice(&(len as u16).to_le_bytes());
            o.pending.push(S_LEAVE);
            o.pending.extend_from_slice(&t.to_le_bytes());
            o.pending.extend_from_slice(&(ch.len() as u16).to_le_bytes());
            for id in ch {
                o.pending.extend_from_slice(&id.to_le_bytes());
            }
        }
        // this tick's reliable frames become numbered messages
        if !o.pending.is_empty() {
            let p = &o.pending;
            let (mut start, mut i) = (0, 0);
            while i + 2 <= p.len() {
                let flen = 2 + u16::from_le_bytes([p[i], p[i + 1]]) as usize;
                if i + flen - start > REL_MAX && i > start {
                    o.rel.push(o.next_seq, &p[start..i]);
                    o.next_seq += 1;
                    start = i;
                }
                i += flen;
            }
            if i > start {
                o.rel.push(o.next_seq, &p[start..i.min(p.len())]);
                o.next_seq += 1;
            }
            o.pending.clear();
        }
        let s = &self.net.sess[o.cid as usize];
        o.rel.ack(s.peer_ack.load(Relaxed));
        if o.rel.backlog() > MAX_BACKLOG {
            o.kill = true; // stopped acking
            return;
        }
        let ack = s.recv_next.load(Acquire);
        let mut pk = Packer::new(&mut sc.tx.arena, o.sid, ack, t, o.next_seq);
        let (buf, msgs) = (&o.rel.buf, &mut o.rel.msgs);
        let mut budget = REL_BUDGET;
        for m in msgs.iter_mut() {
            if m.sent != NEVER && t.wrapping_sub(m.sent) < RESEND {
                continue;
            }
            if (m.len as usize) > budget {
                break;
            }
            budget -= m.len as usize;
            pk.rel(m.seq, &buf[m.off as usize..(m.off + m.len) as usize]);
            m.sent = t;
        }
        pk.state(t, &sc.recs);
        pk.tick_end(t, self.mseq[v], self.xs[v], self.ys[v], self.flags[v], 0);
        let start = pk.finish();
        sc.tx.commit(start, o.sock, o.ip, o.port);
        if sc.tx.should_flush() {
            sc.tx.flush(self.net);
        }
    }

    /// The viewer's recompute tick: everyone within the keep radius.
    fn full(&self, v: usize, o: &mut Out, sc: &mut Scratch, due: u8) {
        sc.gen = sc.gen.wrapping_add(2);
        if sc.gen < 2 {
            sc.stamp.iter_mut().for_each(|s| *s = 0);
            sc.gen = 2;
        }
        let was = (sc.gen as u64) << 32;
        let kept = ((sc.gen + 1) as u64) << 32;
        for l in &o.vis {
            for &e in l {
                sc.stamp[e as u32 as usize] = was | (e >> 32);
            }
        }
        let (vx, vy) = (self.xs[v], self.ys[v]);
        let keep2 = self.keep * self.keep;
        let g = self.grid;
        let (stamp, recs) = (&mut sc.stamp, &mut sc.recs);
        let mut enters = 0;
        g.rows(vx, vy, self.keep, |a, b| {
            for k in a..b {
                let dx = g.x[k] - vx;
                let dy = g.y[k] - vy;
                let d2 = dx * dx + dy * dy;
                if d2 > keep2 {
                    continue;
                }
                let q = g.slot[k] as usize;
                if q == v {
                    continue;
                }
                let id = g.id[k] as u64;
                let st = stamp[q];
                if st == was | id {
                    stamp[q] = kept | id;
                    if d2 <= NEAR2 || g.ph[k] == due {
                        push_rec(recs, &g.rec[k]);
                    }
                } else if d2 <= AOI2 && st != kept | id {
                    info(&mut o.pending, id as u32, &self.names[q]);
                    o.vis[g.ph[k] as usize].push(id << 32 | q as u64);
                    stamp[q] = kept | id;
                    push_rec(recs, &g.rec[k]);
                    enters += 1;
                }
            }
        });
        sc.enters += enters;
        let (stamp, leaves) = (&sc.stamp, &mut sc.leaves);
        for l in o.vis.iter_mut() {
            l.retain(|&e| {
                if stamp[e as u32 as usize] == kept | (e >> 32) {
                    true
                } else {
                    leaves.push((e >> 32) as u32);
                    false
                }
            });
        }
    }

    /// The other ticks: the whole near ring, plus the due quarter of the set.
    fn partial(&self, v: usize, o: &mut Out, sc: &mut Scratch, due: u8) {
        let (vx, vy) = (self.xs[v], self.ys[v]);
        let g = self.grid;
        let recs = &mut sc.recs;
        let mut enters = 0;
        g.rows(vx, vy, NEAR, |a, b| {
            for k in a..b {
                let dx = g.x[k] - vx;
                let dy = g.y[k] - vy;
                if dx * dx + dy * dy > NEAR2 {
                    continue;
                }
                let q = g.slot[k] as usize;
                if q == v {
                    continue;
                }
                if g.fl[k] & FL_FRESH != 0 {
                    // joined in the last few ticks: maybe not in the set yet
                    let e = (g.id[k] as u64) << 32 | q as u64;
                    let l = &mut o.vis[g.ph[k] as usize];
                    if !l.contains(&e) {
                        l.push(e);
                        info(&mut o.pending, g.id[k], &self.names[q]);
                        enters += 1;
                    }
                }
                push_rec(recs, &g.rec[k]);
            }
        });
        sc.enters += enters;
        let keep2 = self.keep * self.keep;
        let l = &mut o.vis[due as usize];
        let mut i = 0;
        while i < l.len() {
            let e = l[i];
            let q = e as u32 as usize;
            let id = (e >> 32) as u32;
            if !self.alive[q] || self.ids[q] != id {
                sc.leaves.push(id);
                l.swap_remove(i);
                continue;
            }
            let dx = self.xs[q] - vx;
            let dy = self.ys[q] - vy;
            let d2 = dx * dx + dy * dy;
            if d2 > keep2 {
                sc.leaves.push(id);
                l.swap_remove(i);
                continue;
            }
            if d2 > NEAR2 {
                push_rec(recs, &self.rec[q]);
            }
            i += 1;
        }
    }
}
