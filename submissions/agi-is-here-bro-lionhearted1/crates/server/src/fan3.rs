//! `--fan v3`: `--fan v2` (see fan2.rs) with less work per viewer. The design, the
//! records and the ticks they go out on are the same. What differs:
//!
//! - **Tests.** A survey used to test the players near the edge of the view for where
//!   they are, and then everyone who might have crossed it for where they are and were.
//!   Now each row is walked once: players surely in view, or surely out of it, are only
//!   looked up where they were 4 ticks ago ([`only`]); the few in doubt get both tests
//!   ([`both`]). See [`survey4`].
//! - **Copies.** A datagram whose records all lie in one run isn't copied: the kernel
//!   reads them straight from the table (udp/tx3.rs).
//! - **Vectors.** AVX2 on every machine: with AVX-512 the tests were no faster, and the
//!   kernel's sends on the same cores were about 3% slower.
//! - **Table.** Rows without a crowd are indexed every 100 units in place of 25, and
//!   sorting takes one pass in place of two.

use super::*;
use crate::simd3::{both, hits, only, List, Points, PAD};
use crate::udp::tx3::{Client, Picks, Tx3, SLACK, TICK_END_LEN};

/// Fine x buckets for ordering a row by x: 3.125 units, 8 per 25-unit cell.
const FINE: usize = GRID * PER_CELL;
const PER_CELL: usize = 8;
/// Cells of a row that isn't crowded: 100 units, 4 of the grid's.
const LOOSE: usize = GRID / WIDE;
const WIDE: usize = 4;
/// Rows with at least this many players are indexed by fine bucket, others by cell.
const CROWDED: u32 = 200;
/// Slack (units) on every geometric bound, so rounding only ever moves a player
/// from the untested middle to the tested ends.
const EPS: f32 = 0.05;
/// Farthest a player moves in a tick.
const STEP: f32 = 5.0;

/// One 25-unit row of the world and its part of the index.
#[derive(Clone, Copy, Default)]
struct Row {
    /// its first cell in `Table::start`
    base: u32,
    /// how many cells: LOOSE or FINE (a crowded row)
    cells: u32,
}

impl Row {
    #[inline]
    fn crowded(&self) -> bool {
        self.cells as usize == FINE
    }
}

/// Every live player, once, by row and then by the row's cells (3 units wide in a
/// crowded row, 100 in others). Rebuilt each tick, then only read.
#[derive(Default)]
pub struct Table {
    live: usize,
    /// GRID rows
    rows: Vec<Row>,
    /// first table index of every cell of every row, in order, and the end
    start: Vec<u32>,
    // the players, padded with PAD spare elements
    px: Vec<f32>,
    py: Vec<f32>,
    /// position 4 ticks ago (for joiners: infinitely far away)
    hx: Vec<f32>,
    hy: Vec<f32>,
    /// STATE records, 13 bytes each, SLACK bytes spare
    rec: Vec<u8>,
    slot: Vec<u32>,
    id: Vec<u32>,
    /// INFO frames (copied here so that the players entering a view, who stand
    /// next to each other, have theirs next to each other)
    info: Vec<fan::InfoRow>,
    /// table index of each slot's player
    at: Vec<u32>,
    /// players who joined in the last 4 ticks: table index, position (padded)
    fresh: Vec<u32>,
    fresh_x: Vec<f32>,
    fresh_y: Vec<f32>,
    /// players gone since 4 ticks ago: id, position then (padded)
    gone: Vec<u32>,
    gone_x: Vec<f32>,
    gone_y: Vec<f32>,
    // sorting scratch
    key_row: Vec<u16>,
    key_x: Vec<u16>,
    /// per UDP socket: its clients' slots, ascending
    socks: Vec<Vec<u32>>,
}

/// `--fan v3` state in the world.
#[derive(Default)]
pub struct State {
    pub table: Table,
    /// per slot
    pub clients: Vec<Client>,
}

/// Grow (never shrink) a table to `n` elements plus `pad` spare ones.
fn fit<T: Copy>(v: &mut Vec<T>, n: usize, pad: usize, zero: T) {
    if v.len() < n + pad {
        v.resize(n + n / 4 + pad, zero);
    }
}

impl Table {
    /// Players in the 25-unit cells `x0..x1` of rows `y0..y1` (for spawn points).
    pub fn count(&self, x0: usize, x1: usize, y0: usize, y1: usize) -> u32 {
        if self.rows.is_empty() {
            return 0;
        }
        self.rows[y0..y1]
            .iter()
            .map(|&r| {
                let (a, b) = self.cells(r, (x0, x1 - 1));
                if r.crowded() {
                    (b - a) as u32
                } else {
                    // (the row's cells are wider)
                    self.px[a..b].iter().filter(|x| (x0..x1).contains(&cell1(**x))).count() as u32
                }
            })
            .sum()
    }

    /// Where everybody is, and was 4 ticks ago.
    #[inline]
    fn now(&self) -> Points<'_> {
        (&self.px, &self.py)
    }
    #[inline]
    fn was(&self) -> Points<'_> {
        (&self.hx, &self.hy)
    }

    /// Where row `gy` (a crowded one) meets the circle (x, y, r), and a smaller one
    /// around the same point: `(a, b, c, d)` with a <= b <= c <= d. Nobody outside a..d
    /// is in the circle and everybody in b..c is in the smaller one (b == c when
    /// nobody is sure).
    #[inline]
    fn spans(&self, gy: usize, x: f32, y: f32, r: f32, inner: f32) -> (usize, usize, usize, usize) {
        let (top, bottom) = (gy as f32 * CELL, (gy + 1) as f32 * CELL);
        let base = self.rows[gy].base as usize;
        let start = &self.start[base..base + FINE + 1];
        // (negative converts to 0)
        let cell = |x: f32| ((x * (FINE as f32 / WORLD)) as usize).min(FINE - 1);
        let near = ((top - y).max(y - bottom) - EPS).max(0.0);
        let far = (y - top).max(bottom - y) + EPS;
        let q = r * r - near * near;
        if q < 0.0 {
            return (0, 0, 0, 0);
        }
        let w = q.sqrt() + EPS;
        let (a, d) = (start[cell(x - w)] as usize, start[cell(x + w) + 1] as usize);
        let q = inner * inner - far * far;
        if q <= 0.0 {
            return (a, d, d, d);
        }
        // whole cells inside; at the world's edges the outermost cell counts too
        // (nobody stands beyond it)
        let w = q.sqrt() - EPS;
        let b = if x - w <= 0.0 { start[0] } else { start[cell(x - w) + 1] } as usize;
        let c = if x + w >= WORLD { start[FINE] } else { start[cell(x + w)] } as usize;
        if b < c { (a, b, c, d) } else { (a, d, d, d) }
    }

    /// Table range of the row's cells that hold its 25-unit cells `x0..=x1`.
    #[inline]
    fn cells(&self, r: Row, (x0, x1): (usize, usize)) -> (usize, usize) {
        let (a, b) = if r.crowded() { (x0 * PER_CELL, (x1 + 1) * PER_CELL) } else { (x0 / WIDE, x1 / WIDE + 1) };
        (self.start[r.base as usize + a] as usize, self.start[r.base as usize + b] as usize)
    }
}

/// Worker scratch.
#[derive(Default)]
struct Scratch {
    tx: Tx3,
    /// the records to send: runs, and singles from the circle's ragged edge
    picks: Picks,
    /// table indices that came into view and that left it; ids of others who left
    enters: List,
    leaves: List,
    left: Vec<u32>,
    /// matches among the joiners or the departed
    few: List,
    surveys: u64,
    /// bytes per frame kind (info, leave, chat, tick end) since the last `count_kinds`
    kinds: [u64; 4],
}

thread_local! {
    static W3: RefCell<Scratch> = RefCell::new(Scratch::default());
}

/// 25-unit cell of a coordinate that may lie outside the world.
#[inline]
fn cell1(x: f32) -> usize {
    // negative and NaN convert to 0
    ((x * (1.0 / CELL)) as usize).min(GRID - 1)
}

impl World {
    /// Sort every live player into the table and write its record there.
    pub(super) fn encode_v3(&mut self) {
        let n = self.alive.len();
        let tick = self.tick;
        let t0 = tick.wrapping_sub(FAR_EVERY);
        let h0 = (t0 % HIST) as usize;
        let Self { alive, info, ids, xs, ys, states, joined, sock_of, hist_x, hist_y, retired, v3, .. } = self;
        let t = &mut v3.table;
        let (old_x, old_y) = (&hist_x[h0], &hist_y[h0]);

        // rows and fine x of every player; players per row and per fine x
        t.key_row.resize(n, 0);
        t.key_x.resize(n, 0);
        let mut rows = [0u32; GRID];
        let mut live = 0usize;
        const DEAD: u16 = u16::MAX;
        for i in 0..n {
            if !alive[i] {
                t.key_row[i] = DEAD;
                continue;
            }
            let row = cell1(ys[i]);
            let fx = ((xs[i] * (FINE as f32 / WORLD)) as usize).min(FINE - 1);
            rows[row] += 1;
            t.key_row[i] = row as u16;
            t.key_x[i] = fx as u16;
            live += 1;
        }
        t.live = live;

        t.rows.clear();
        let mut cells = 0u32;
        for n in rows {
            let k = if n >= CROWDED { FINE } else { LOOSE } as u32;
            t.rows.push(Row { base: cells, cells: k });
            cells += k;
        }
        let cells = cells as usize;

        // a counting sort by cell
        fit(&mut t.start, cells + 1, 0, 0);
        t.start[..cells + 1].fill(0);
        let cell_of = |rows: &[Row], row: u16, fx: u16| -> usize {
            let r = rows[row as usize];
            r.base as usize + if r.crowded() { fx as usize } else { fx as usize / (PER_CELL * WIDE) }
        };
        for i in 0..n {
            if t.key_row[i] == DEAD {
                continue;
            }
            t.start[cell_of(&t.rows, t.key_row[i], t.key_x[i])] += 1;
        }
        let mut sum = 0u32;
        for s in t.start[..cells + 1].iter_mut() {
            sum += *s;
            *s = sum;
        }

        // start[c] holds the cell's end; filling backwards leaves its start
        fit(&mut t.slot, live, 0, 0);
        fit(&mut t.at, n, 0, 0);
        t.fresh.clear();
        for i in (0..n).rev() {
            if t.key_row[i] == DEAD {
                continue;
            }
            let c = cell_of(&t.rows, t.key_row[i], t.key_x[i]);
            t.start[c] -= 1;
            let k = t.start[c];
            t.slot[k as usize] = i as u32;
            t.at[i] = k;
            if tick.wrapping_sub(joined[i]) < FAR_EVERY {
                t.fresh.push(k);
            }
        }

        // with the order known, the workers write the table, a piece each
        for v in [&mut t.px, &mut t.py, &mut t.hx, &mut t.hy] {
            fit(v, live, PAD, 0.0);
        }
        fit(&mut t.id, live, 0, 0);
        fit(&mut t.rec, live * STATE_RECORD, SLACK, 0);
        fit(&mut t.info, live, 0, fan::InfoRow::NONE);
        const PIECE: usize = 1024;
        let (alive_then, old_n) = (tick >= FAR_EVERY, old_x.len());
        (
            t.slot[..live].par_chunks(PIECE),
            (t.px.par_chunks_mut(PIECE), t.py.par_chunks_mut(PIECE)),
            (t.hx.par_chunks_mut(PIECE), t.hy.par_chunks_mut(PIECE)),
            t.id.par_chunks_mut(PIECE),
            t.info.par_chunks_mut(PIECE),
            t.rec.par_chunks_mut(PIECE * STATE_RECORD),
        )
            .into_par_iter()
            .for_each(|(slot, (px, py), (hx, hy), id, info_k, rec)| {
                for (k, &i) in slot.iter().enumerate() {
                    let i = i as usize;
                    let (x, y) = (xs[i], ys[i]);
                    (px[k], py[k]) = (x, y);
                    let then = alive_then && joined[i] <= t0 && i < old_n;
                    (hx[k], hy[k]) = if then { (old_x[i], old_y[i]) } else { (f32::INFINITY, f32::INFINITY) };
                    id[k] = ids[i];
                    info_k[k] = info[i];
                    let r = &mut rec[k * STATE_RECORD..(k + 1) * STATE_RECORD];
                    r[0..4].copy_from_slice(&ids[i].to_le_bytes());
                    r[4..8].copy_from_slice(&x.to_le_bytes());
                    r[8..12].copy_from_slice(&y.to_le_bytes());
                    r[12] = states[i];
                }
            });

        // the few who just joined, and the few who left, in short lists of their own
        t.fresh_x.clear();
        t.fresh_x.extend(t.fresh.iter().map(|&k| t.px[k as usize]));
        t.fresh_x.resize(t.fresh.len() + PAD, 0.0);
        t.fresh_y.clear();
        t.fresh_y.extend(t.fresh.iter().map(|&k| t.py[k as usize]));
        t.fresh_y.resize(t.fresh.len() + PAD, 0.0);
        t.gone.clear();
        t.gone_x.clear();
        t.gone_y.clear();
        if tick >= FAR_EVERY {
            for &(at, q, id) in retired.iter() {
                let q = q as usize;
                if at > t0 && joined[q] <= t0 && q < old_x.len() {
                    t.gone.push(id);
                    t.gone_x.push(old_x[q]);
                    t.gone_y.push(old_y[q]);
                }
            }
        }
        t.gone_x.resize(t.gone.len() + PAD, 0.0);
        t.gone_y.resize(t.gone.len() + PAD, 0.0);

        // each socket's clients, by slot: the same order every tick
        t.socks.iter_mut().for_each(|l| l.clear());
        for i in 0..n {
            let sock = sock_of[i] as usize;
            if alive[i] && sock != NO_SOCK as usize {
                if t.socks.len() <= sock {
                    t.socks.resize_with(sock + 1, Vec::new);
                }
                t.socks[sock].push(i as u32);
            }
        }

        let h = (tick % HIST) as usize;
        self.hist_x[h].clear();
        self.hist_x[h].extend_from_slice(&self.xs);
        self.hist_y[h].clear();
        self.hist_y[h].extend_from_slice(&self.ys);
    }

    pub(super) fn fanout_v3(&mut self, stats: &NetStats) -> u64 {
        let bcast = std::mem::take(&mut self.bcast);
        self.chatters.clear();
        self.chatters.extend((0..self.alive.len()).filter(|&q| self.alive[q] && self.chat_idx[q] != NONE).map(|q| q as u32));
        let State { table, clients } = &mut self.v3;
        let c = Ctx3 {
            tick: self.tick,
            t: table,
            states: &self.states,
            layers: &self.layers,
            move_seq: &self.move_seq,
            names: &self.names,
            ids: &self.ids,
            alive: &self.alive,
            xs: &self.xs,
            ys: &self.ys,
            joined: &self.joined,
            hist_x: &self.hist_x,
            hist_y: &self.hist_y,
            retired: &self.retired,
            chatters: &self.chatters,
            chat_idx: &self.chat_idx,
            chats: &self.chats,
            bcast: &bcast,
        };
        // Each socket's list in `chunks` pieces, every socket's first piece first (so
        // that workers rarely share a socket): the same list every tick but for joins
        // and leaves. Workers take the next piece from a counter, so pieces start in
        // this order whatever each one costs.
        let parts = self.fan.chunks.max(1);
        let mut tasks: Vec<(usize, usize, usize)> = Vec::with_capacity(table.socks.len() * parts);
        for p in 0..parts {
            for (sock, l) in table.socks.iter().enumerate() {
                let (a, b) = (l.len() * p / parts, l.len() * (p + 1) / parts);
                if a < b {
                    tasks.push((sock, a, b));
                }
            }
        }
        let views = &fan::Ptr::new(&mut self.views);
        let clients = &fan::Ptr::new(clients);
        let next = std::sync::atomic::AtomicUsize::new(0);
        let work = |_: rayon::BroadcastContext| {
            let t0 = Instant::now();
            let mut n = 0;
            W3.with(|w| {
                let w = &mut *w.borrow_mut();
                while let Some(&(sock, a, b)) = tasks.get(next.fetch_add(1, Ordering::Relaxed)) {
                    let list = &c.t.socks[sock][a..b];
                    for (j, &v) in list.iter().enumerate() {
                        let v = v as usize;
                        prefetch(&c, list, j, views, clients);
                        // SAFETY: a slot is in one socket's list, once; every list position
                        // is in one task; the counter gives every task to one worker. So no
                        // one else holds slot v's view or client. Both are bounds-checked.
                        let (view, cl) = unsafe { (views.at(v), clients.at(v)) };
                        n += viewer(v, view, cl, &c, w, sock, stats);
                    }
                    w.tx.flush(sock, &c.t.rec, stats);
                    fan::count_kinds(std::mem::take(&mut w.kinds));
                }
            });
            let i = rayon::current_thread_index().unwrap_or(0) % BUSY_SLOTS;
            BUSY_NS[i].fetch_add(t0.elapsed().as_nanos() as u64, Ordering::Relaxed);
            n
        };
        let n = rayon::broadcast(work).into_iter().sum::<u64>();
        let busy: Vec<u64> = (0..rayon::current_num_threads().min(BUSY_SLOTS)).map(|i| BUSY_NS[i].swap(0, Ordering::Relaxed)).collect();
        let (max, min) = (busy.iter().copied().max().unwrap_or(0), busy.iter().copied().min().unwrap_or(0));
        self.busy = (max, busy.iter().sum::<u64>() / busy.len().max(1) as u64, min);
        self.bcast = bcast;
        n
    }
}

/// Read-only state for one tick's fan-out.
struct Ctx3<'a> {
    tick: u32,
    t: &'a Table,
    states: &'a [u8],
    layers: &'a [u8],
    move_seq: &'a [u32],
    names: &'a [String],
    ids: &'a [u32],
    alive: &'a [bool],
    xs: &'a [f32],
    ys: &'a [f32],
    joined: &'a [u32],
    hist_x: &'a [Vec<f32>; HIST as usize],
    hist_y: &'a [Vec<f32>; HIST as usize],
    retired: &'a [(u32, u32, u32)],
    chatters: &'a [u32],
    chat_idx: &'a [u32],
    chats: &'a [String],
    bcast: &'a [u8],
}

/// Warm what the viewers a few places ahead will need.
#[inline]
fn prefetch(c: &Ctx3, list: &[u32], j: usize, views: &fan::Ptr<View>, clients: &fan::Ptr<Client>) {
    if let Some(&v) = list.get(j + 4) {
        let v = v as usize;
        let cl = clients.raw(v) as *const u8;
        pf(cl);
        pf(cl.wrapping_add(64));
        pf(cl.wrapping_add(128));
        // SAFETY: addr_of! computes a field address without reading it
        pf(unsafe { std::ptr::addr_of!((*views.raw(v)).events) });
        pf(unsafe { std::ptr::addr_of!((*views.raw(v)).seen) });
        // the index of the rows around it
        let (gx, gy) = (cell1(c.xs[v] - AOI * 0.5), cell1(c.ys[v]));
        let near = if survey_due(c.ids[v], c.tick) { 7 } else { 2 };
        for r in &c.t.rows[gy.saturating_sub(near)..(gy + near + 1).min(GRID)] {
            if !r.crowded() {
                pf(c.t.start.as_ptr().wrapping_add(r.base as usize + gx / WIDE));
            }
        }
    }
    if let Some(&v) = list.get(j + 2) {
        // SAFETY: slot v's client is in bounds and is this task's own, not borrowed until its turn
        let cl = unsafe { &*clients.raw(v as usize) };
        pf(cl.acks_ptr());
        if survey_due(c.ids[v as usize], c.tick) {
            cl.warm();
        }
    }
}

/// A viewer's own turn: once every 4 ticks, a quarter of the viewers each tick.
#[inline]
fn survey_due(id: u32, tick: u32) -> bool {
    (id / FAR_EVERY + tick) % FAR_EVERY == 0
}

/// Build and queue the tick of the viewer in slot `v`.
fn viewer(v: usize, view: &mut View, cl: &mut Client, c: &Ctx3, w: &mut Scratch, sock: usize, stats: &NetStats) -> u64 {
    let t = c.t;
    let k = t.at[v] as usize; // its place in the table
    let (vx, vy) = (c.xs[v], c.ys[v]);
    w.picks.clear();
    w.enters.clear();
    w.leaves.clear();
    w.left.clear();
    let age = c.tick.wrapping_sub(cl.survey_tick);
    let survey = cl.fresh || age >= FAR_EVERY || survey_due(c.ids[v], c.tick);
    if survey {
        if !cl.fresh && age == FAR_EVERY {
            survey4(k, (vx, vy), view, cl, c, w);
        } else {
            survey_any(k, (vx, vy), view, cl, c, w);
        }
        cl.fresh = false;
        cl.survey_tick = c.tick;
        (cl.survey_x, cl.survey_y) = (vx, vy);
        w.surveys += 1;
        if w.surveys == 32 {
            fan::count_surveys(32);
            w.surveys = 0;
        }
    } else {
        ring(k, (vx, vy), view, c, w);
    }

    // reliable frames, in v1's order: own events, broadcast, INFO, LEAVE, chat
    let enters = w.enters.all();
    if !enters.is_empty() {
        cl.trim();
    }
    if !view.events.is_empty() {
        cl.frames(&view.events);
        view.events.clear();
    }
    if !c.bcast.is_empty() {
        cl.frames(c.bcast);
    }
    if !enters.is_empty() {
        w.kinds[0] += cl.infos(&t.info, enters, |k| {
            // a name too long for a row
            let q = t.slot[k as usize] as usize;
            let mut f = Vec::new();
            let a = begin(&mut f, S_INFO);
            f.u32(c.ids[q]).str(&c.names[q]);
            end(&mut f, a);
            f
        });
    }
    w.left.extend(w.leaves.all().iter().map(|&q| t.id[q as usize]));
    for ids in w.left.chunks(LEAVE_UDP_IDS) {
        let len = 9 + 4 * ids.len();
        w.kinds[1] += len as u64;
        let f = cl.frame_mut(len);
        f[0..2].copy_from_slice(&((len - 2) as u16).to_le_bytes());
        f[2] = S_LEAVE;
        f[3..7].copy_from_slice(&c.tick.to_le_bytes());
        f[7..9].copy_from_slice(&(ids.len() as u16).to_le_bytes());
        for (d, id) in f[9..].chunks_exact_mut(4).zip(ids) {
            d.copy_from_slice(&id.to_le_bytes());
        }
    }
    for &q in c.chatters {
        let q = q as usize;
        let (dx, dy) = (c.xs[q] - vx, c.ys[q] - vy);
        if q == v || dx * dx + dy * dy <= AOI * AOI {
            let mut f = Vec::new();
            let a = begin(&mut f, S_CHAT);
            f.u32(c.ids[q]).str(&c.chats[c.chat_idx[q] as usize]);
            end(&mut f, a);
            w.kinds[2] += f.len() as u64;
            cl.frame(&f);
        }
    }

    let mut e = [0u8; TICK_END_LEN];
    e[0..2].copy_from_slice(&(TICK_END_LEN as u16 - 2).to_le_bytes());
    e[2] = S_TICK_END;
    e[3..7].copy_from_slice(&c.tick.to_le_bytes());
    e[7..11].copy_from_slice(&c.move_seq[v].to_le_bytes());
    e[11..15].copy_from_slice(&vx.to_le_bytes());
    e[15..19].copy_from_slice(&vy.to_le_bytes());
    e[19] = c.states[v];
    e[20] = c.layers[v];
    w.kinds[3] += TICK_END_LEN as u64;
    w.tx.queue(sock, cl, &t.rec, &w.picks, &e, c.tick, stats)
}

/// Pick everyone within `r` of the viewer: the sure part of every row as one run, the
/// players at the ends that pass the test one by one.
#[inline]
fn pick_circle(k: usize, (vx, vy): (f32, f32), r: f32, t: &Table, picks: &mut Picks) {
    let (now, circle) = (t.now(), ((vx, vy), r * r));
    let cx = (cell1(vx - r - EPS), cell1(vx + r + EPS));
    for gy in cell1(vy - r - EPS)..=cell1(vy + r + EPS) {
        let row = t.rows[gy];
        if row.crowded() {
            let (a, b, c, d) = t.spans(gy, vx, vy, r, r);
            hits(now, a, b, circle, &mut picks.edge);
            picks.run_but(b, c, k);
            hits(now, c, d, circle, &mut picks.edge);
        } else {
            // hardly anyone here: test them all
            let (a, b) = t.cells(row, cx);
            hits(now, a, b, circle, &mut picks.edge);
        }
    }
    if !t.rows[cell1(vy)].crowded() {
        // (in a crowded row the viewer is always in the sure part)
        picks.edge.remove(k as u32);
    }
}

/// Off-survey tick: everyone within 50 units.
fn ring(k: usize, (vx, vy): (f32, f32), view: &mut View, c: &Ctx3, w: &mut Scratch) {
    let t = c.t;
    let Scratch { picks, enters, few, .. } = w;
    pick_circle(k, (vx, vy), NEAR, t, picks);
    // someone who just joined this close needs an INFO now
    few.clear();
    hits((&t.fresh_x, &t.fresh_y), 0, t.fresh.len(), ((vx, vy), NEAR * NEAR), few);
    for &i in few.all() {
        let f = t.fresh[i as usize];
        let q = t.slot[f as usize];
        if f != k as u32 && !view.seen.contains(&q) {
            view.seen.push(q);
            enters.push(f);
        }
    }
}

/// The joiners met in the ring since the last survey: those gone or out of view
/// leave, the others are already known (they stay in `view.seen` for the caller).
fn settle_seen(view: &mut View, c: &Ctx3, (vx, vy): (f32, f32), left: &mut Vec<u32>) {
    view.seen.retain(|&q| {
        let q = q as usize;
        let (dx, dy) = (c.xs[q] - vx, c.ys[q] - vy);
        let stays = c.alive[q] && dx * dx + dy * dy <= AOI * AOI;
        if !stays {
            left.push(c.ids[q]);
        }
        stays
    });
}

/// The regular survey, 4 ticks after the last one: everyone within 150 units, and
/// who entered or left since (positions then are in the table).
fn survey4(k: usize, (vx, vy): (f32, f32), view: &mut View, cl: &Client, c: &Ctx3, w: &mut Scratch) {
    let t = c.t;
    let (x0, y0) = (cl.survey_x, cl.survey_y);
    const R2: f32 = AOI * AOI;
    // anyone now within SURE of the old position was in view then; anyone beyond FAR wasn't
    const MOVED: f32 = STEP * FAR_EVERY as f32;
    const SURE: f32 = AOI - MOVED;
    const FAR: f32 = AOI + MOVED;
    let Scratch { picks, enters, leaves, left, few, .. } = w;
    settle_seen(view, c, (vx, vy), left);
    // who left the server while in view
    few.clear();
    hits((&t.gone_x, &t.gone_y), 0, t.gone.len(), ((x0, y0), R2), few);
    left.extend(few.all().iter().map(|&i| t.gone[i as usize]));

    // Everyone in view, and who entered or left. Only players between the two circles
    // around the old position can have crossed; and those that are surely in view now,
    // or surely aren't, need no more than a look at where they were.
    let (now, was) = (t.now(), t.was());
    let (here, there) = (((vx, vy), R2), ((x0, y0), R2));
    let cx = (cell1(x0 - FAR - EPS), cell1(x0 + FAR + EPS));
    for gy in cell1(y0 - FAR - EPS)..=cell1(y0 + FAR + EPS) {
        let row = t.rows[gy];
        if !row.crowded() {
            let (a, b) = t.cells(row, cx);
            both(now, was, a, b, here, there, &mut picks.edge, enters, leaves);
            continue;
        }
        let (far_a, sure_a, sure_b, far_b) = t.spans(gy, x0, y0, FAR, SURE);
        let (a, b, c, d) = t.spans(gy, vx, vy, AOI, AOI);
        if a == d {
            // out of view now
            only(was, far_a, far_b, there, true, leaves);
            continue;
        }
        only(was, far_a, a, there, true, leaves);
        both(now, was, a, b, here, there, &mut picks.edge, enters, leaves);
        only(was, b, sure_a.min(c), there, false, enters);
        picks.run_but(b, c, k);
        only(was, sure_b.max(b), c, there, false, enters);
        both(now, was, c, d, here, there, &mut picks.edge, enters, leaves);
        only(was, d, far_b, there, true, leaves);
    }
    if !t.rows[cell1(vy)].crowded() {
        picks.edge.remove(k as u32);
    }
    for &q in &view.seen {
        // already met in the ring
        enters.remove(t.at[q as usize]);
    }
    // joiners in view (those near the edge are in the list already)
    few.clear();
    hits((&t.fresh_x, &t.fresh_y), 0, t.fresh.len(), here, few);
    for &i in few.all() {
        let f = t.fresh[i as usize];
        if f != k as u32 && !view.seen.contains(&t.slot[f as usize]) && !enters.all().contains(&f) {
            enters.push(f);
        }
    }
    view.seen.clear();
}

/// Any other survey: a player's first, or one less than 4 ticks after it (a
/// joiner's first turn). Tests everyone nearby one by one; only joiners pay for it.
fn survey_any(k: usize, (vx, vy): (f32, f32), view: &mut View, cl: &Client, c: &Ctx3, w: &mut Scratch) {
    let t = c.t;
    const R2: f32 = AOI * AOI;
    let Scratch { picks, enters, left, .. } = w;
    let t0 = cl.survey_tick;
    let prev = (!cl.fresh).then_some((cl.survey_x, cl.survey_y, c.tick.wrapping_sub(t0) as f32 * STEP));
    // was the player in slot q in view at the last survey?
    let was = |q: usize| -> bool {
        let Some((x0, y0, _)) = prev else { return false };
        let h = (t0 % HIST) as usize;
        if c.joined[q] > t0 || q >= c.hist_x[h].len() {
            return false;
        }
        let (dx, dy) = (c.hist_x[h][q] - x0, c.hist_y[h][q] - y0);
        dx * dx + dy * dy <= R2
    };
    settle_seen(view, c, (vx, vy), left);
    for &(at, q, id) in c.retired {
        if at > t0 && was(q as usize) {
            left.push(id);
        }
    }
    let far = prev.map_or(0.0, |p| p.2 + AOI) + EPS;
    let (x0, y0) = prev.map_or((vx, vy), |p| (p.0, p.1));
    let near = AOI + EPS;
    let (xa, xb) = ((vx - near).min(x0 - far), (vx + near).max(x0 + far));
    let (ya, yb) = ((vy - near).min(y0 - far), (vy + near).max(y0 + far));
    for gy in cell1(ya)..=cell1(yb) {
        let row = t.rows[gy];
        let (a, b) = t.cells(row, (cell1(xa), cell1(xb)));
        for i in a..b {
            let (dx, dy) = (t.px[i] - vx, t.py[i] - vy);
            let q = t.slot[i] as usize;
            if i == k {
                continue;
            }
            if dx * dx + dy * dy <= R2 {
                picks.edge.push(i as u32);
                if !was(q) && !view.seen.contains(&(q as u32)) {
                    enters.push(i as u32);
                }
            } else if was(q) {
                left.push(t.id[i]);
            }
        }
    }
    view.seen.clear();
}
