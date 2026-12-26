//! Our fan-out ("stagger"), written for this entry.
//!
//! The rules let players 50-155 units away be updated every 4th tick, and let
//! entering and leaving view take up to 4 ticks. So each viewer keeps the set
//! of players it can see, split by their update turn (`id % 4`), and:
//!
//! - **once every 4 ticks** (its own turn, `(id / 4 + tick) % 4 == 0`, so a
//!   quarter of viewers each tick) rescans everything within 155 units:
//!   finds who entered (within 150), who left (beyond 155), and sends the
//!   near players plus the far players whose turn it is;
//! - **on the other 3 ticks** scans only the 50-unit ring (near players are
//!   due every tick) and walks the quarter of its set whose turn it is.
//!
//! Joins: a player in its first 4 ticks is "fresh", and a fresh player found
//! in the 50-unit ring is added at once (the next full rescan would be too
//! late for a near player). Nobody else can reach the 50-unit ring unseen:
//! two players close by at most 10 units a tick, and anyone within 150 was
//! picked up at the last rescan.
//!
//! Options (server flags, the old way kept for comparison):
//! - `--lists narrow|wide`: set entries are a 4-byte slot (a freed slot isn't
//!   reused for [`QUARANTINE`] ticks, longer than any viewer keeps a stale
//!   entry, so the slot still names the same player and its id) or 8 bytes
//!   (id + slot).
//! - `--pack direct|copy`: STATE records are written straight into the
//!   client's datagrams, or into frames that the UDP layer copies again.
//! - `--order slot|cell`: viewers in slot order or in grid-cell order
//!   (neighbouring viewers scan the same cells back to back).
//!
//! `--fan viewer` staggers by **viewer** instead (see [`build_viewer`]): on
//! its own turn a viewer sends everyone in view, and cells wholly within 150
//! units are copied as blocks with no distance checks; on the other three
//! ticks it only scans the 50-unit ring. Its set is always slots (narrow).
//!
//! `--split socket` builds each UDP socket's clients on one thread (in grid
//! order), which then sends them, so no two threads use a socket at once.
//! `--pin` pins the fan-out threads to CPUs (Linux). `--keep R` (150-155)
//! is the leave radius for both stagger modes (default 155).

use super::*;

/// Ticks a freed slot waits before reuse. Every viewer drops a departed
/// player within 4 ticks (its next rescan or the player's turn).
pub const QUARANTINE: u32 = 8;

/// Fan-out options, from the server's command line.
#[derive(Clone, Copy, Debug)]
pub struct Cfg {
    /// `--fan v2`: the crowd fan-out in fan2.rs and udp/tx2.rs (the other options
    /// here, except `chunks`, don't apply to it)
    pub v2: bool,
    /// `--fan v3`: v2 with cheaper tests and copies (fan3.rs, udp/tx3.rs, simd3.rs)
    pub v3: bool,
    /// `--steady`: with `--split socket|chunks`, send clients in the same order every
    /// tick (by slot, tasks taken from a counter); `--fan v2` always does
    pub steady: bool,
    /// `--fan viewer`: stagger by viewer
    pub by_viewer: bool,
    /// `--fan history`: by viewer, with no per-viewer sets (see [`build_history`])
    pub by_history: bool,
    /// `--split socket|chunks`: work in pieces of one socket's clients (in grid order)
    pub by_socket: bool,
    /// pieces per socket: 1 (`--split socket`) or `--chunks N` (default 4) with `--split chunks`
    pub chunks: usize,
    /// `--pin`: pin fan-out threads to CPUs
    pub pin: bool,
    /// `--simd`: bitmask distance tests (crate::simd)
    pub simd: bool,
    /// `--prefetch`: prefetch the next viewers' state in the fan-out loop
    pub prefetch: bool,
    /// `--zsort`: order players inside each grid cell by sub-cell (Z order)
    pub zsort: bool,
    /// `--keep R`: a visible player leaves view beyond R units (150-155;
    /// the rules allow anything up to 155, and 150 sends fewer records)
    pub keep: f32,
    pub narrow: bool,
    pub direct: bool,
    pub cell_order: bool,
    /// `--build-fast`: cheaper per-viewer building (same bytes): one fresh-joiner
    /// cursor per ring scan / survey instead of a binary search per run, survey
    /// leaves read in grid order (`gid`), the joiners met since the last survey
    /// checked in their short list instead of scattered stamp reads, and each
    /// viewer's datagram buffer sized from 4 ticks ago (no regrowth)
    pub build_fast: bool,
    /// `--info-table`: INFO frames pre-encoded once per player (at join) and
    /// copied whole, instead of built from id + name for every viewer
    pub info_table: bool,
}

impl Cfg {
    pub fn from_args(arg: fn(&str) -> Option<String>) -> Cfg {
        fn pick(arg: fn(&str) -> Option<String>, name: &str, yes: &str, no: &str, def: bool) -> bool {
            match arg(name) {
                None => def,
                Some(v) if v == yes => true,
                Some(v) if v == no => false,
                Some(v) => {
                    eprintln!("{name}: expected {yes} or {no}, got {v}");
                    std::process::exit(2);
                }
            }
        }
        let fan = arg("--fan");
        if let Some(f) = fan.as_deref().filter(|f| !matches!(*f, "stagger" | "viewer" | "history" | "v2" | "v3")) {
            eprintln!("--fan: expected stagger, viewer, history, v2 or v3, got {f}");
            std::process::exit(2);
        }
        let by_history = fan.as_deref() == Some("history");
        let by_viewer = by_history || fan.as_deref() == Some("viewer");
        let v2 = fan.as_deref() == Some("v2");
        let v3 = fan.as_deref() == Some("v3");
        Cfg {
            v2,
            v3,
            steady: std::env::args().any(|a| a == "--steady"),
            by_viewer,
            by_history,
            by_socket: matches!(arg("--split").as_deref(), Some("socket") | Some("chunks")),
            chunks: if arg("--split").as_deref() == Some("chunks") {
                arg("--chunks").and_then(|v| v.parse().ok()).unwrap_or(4).clamp(1, 64)
            } else {
                1
            },
            pin: std::env::args().any(|a| a == "--pin") && !std::env::args().any(|a| a == "--no-pin"),
            simd: std::env::args().any(|a| a == "--simd"),
            prefetch: std::env::args().any(|a| a == "--prefetch"),
            zsort: std::env::args().any(|a| a == "--zsort"),
            keep: match arg("--keep").map(|v| v.parse::<f32>()) {
                None => 155.0,
                Some(Ok(k)) if (150.0..=155.0).contains(&k) => k,
                Some(_) => {
                    eprintln!("--keep: expected a radius from 150 to 155");
                    std::process::exit(2);
                }
            },
            narrow: pick(arg, "--lists", "narrow", "wide", true),
            direct: pick(arg, "--pack", "direct", "copy", true),
            cell_order: pick(arg, "--order", "cell", "slot", false),
            build_fast: std::env::args().any(|a| a == "--build-fast"),
            info_table: v2 || v3 || std::env::args().any(|a| a == "--info-table"),
        }
    }
    pub fn describe(&self) -> String {
        if self.v3 {
            return format!("fan v3, {} chunks per socket", self.chunks);
        }
        if self.v2 {
            return format!("fan v2, {} chunks per socket", self.chunks);
        }
        let tail = format!(
            "split {}, pin {}, keep {}, simd {}, prefetch {}, zsort {}",
            if self.chunks > 1 { format!("chunks x{}", self.chunks) } else if self.by_socket { "socket".into() } else { "player".into() },
            if self.pin { "on" } else { "off" },
            self.keep,
            if self.simd { "on" } else { "off" },
            if self.prefetch { "on" } else { "off" },
            if self.zsort { "on" } else { "off" }
        );
        let tail = tail + if self.steady { ", steady order" } else { "" };
        let tail = tail + if self.build_fast { ", build-fast on" } else { "" } + if self.info_table { ", info-table on" } else { "" };
        if self.by_viewer {
            let mode = if self.by_history { "history (leave at 150)" } else { "viewer" };
            return format!("fan {mode}, pack {}, {tail}", if self.direct { "direct" } else { "copy" });
        }
        format!(
            "fan stagger, lists {}, pack {}, order {}, {tail}",
            if self.narrow { "narrow" } else { "wide" },
            if self.direct { "direct" } else { "copy" },
            if self.cell_order { "cell" } else { "slot" }
        )
    }
}

/// A player's INFO frame, pre-encoded at join (`--info-table`): one 32-byte
/// row per slot, so a viewer copies the whole frame with one fixed-size copy.
/// Names too long for a row leave it empty (length 0): built the old way.
#[derive(Clone, Copy)]
#[repr(C, align(32))]
pub struct InfoRow(pub [u8; 32]);

impl InfoRow {
    pub const NONE: InfoRow = InfoRow([0; 32]);
    pub fn new(id: u32, name: &str) -> InfoRow {
        let mut f = Vec::with_capacity(32);
        let a = begin(&mut f, S_INFO);
        f.u32(id).str(name);
        end(&mut f, a);
        let mut r = InfoRow::NONE;
        if f.len() <= 32 {
            r.0[..f.len()].copy_from_slice(&f);
        }
        r
    }
    /// The frame's length in bytes (0: not in the table).
    #[inline]
    fn len(&self) -> usize {
        match u16::from_le_bytes([self.0[0], self.0[1]]) as usize {
            0 => 0,
            n => n + 2,
        }
    }
}

/// One entry of a viewer's visible set.
pub(super) trait Entry: Copy {
    fn make(slot: usize, id: u32) -> Self;
    fn slot(self) -> usize;
    /// The player's id (narrow: read from the slot, which quarantine keeps valid).
    fn id(self, ids: &[u32]) -> u32;
    /// Still the same, connected player?
    fn valid(self, c: &FanCtx) -> bool;
    fn lists(v: &mut View) -> &mut [Vec<Self>; 4];
}

impl Entry for u32 {
    #[inline]
    fn make(slot: usize, _id: u32) -> Self {
        slot as u32
    }
    #[inline]
    fn slot(self) -> usize {
        self as usize
    }
    #[inline]
    fn id(self, ids: &[u32]) -> u32 {
        ids[self as usize]
    }
    #[inline]
    fn valid(self, c: &FanCtx) -> bool {
        c.alive[self as usize]
    }
    fn lists(v: &mut View) -> &mut [Vec<Self>; 4] {
        &mut v.l32
    }
}

impl Entry for u64 {
    #[inline]
    fn make(slot: usize, id: u32) -> Self {
        (id as u64) << 32 | slot as u64
    }
    #[inline]
    fn slot(self) -> usize {
        self as u32 as usize
    }
    #[inline]
    fn id(self, _ids: &[u32]) -> u32 {
        (self >> 32) as u32
    }
    #[inline]
    fn valid(self, c: &FanCtx) -> bool {
        let q = self.slot();
        c.alive[q] && c.ids[q] == (self >> 32) as u32
    }
    fn lists(v: &mut View) -> &mut [Vec<Self>; 4] {
        &mut v.l64
    }
}

/// Where STATE records and the other unreliable frames go.
pub(super) trait Recs {
    fn rec(&mut self, r: &[u8; STATE_RECORD]);
    /// A run of records (one block copy where the sink allows).
    fn recs(&mut self, rs: &[[u8; STATE_RECORD]]) {
        for r in rs {
            self.rec(r);
        }
    }
    fn frame(&mut self, f: &[u8]);
}

impl Recs for crate::udp::Dgrams {
    #[inline]
    fn rec(&mut self, r: &[u8; STATE_RECORD]) {
        crate::udp::Dgrams::rec(self, r)
    }
    fn recs(&mut self, rs: &[[u8; STATE_RECORD]]) {
        crate::udp::Dgrams::recs(self, rs)
    }
    fn frame(&mut self, f: &[u8]) {
        crate::udp::Dgrams::frame(self, f)
    }
}

/// STATE frames in a byte buffer (`--pack copy`, and TCP).
pub(super) struct Frames<'a> {
    buf: &'a mut Vec<u8>,
    at: usize,
    n: usize,
    tick: u32,
}

impl<'a> Frames<'a> {
    pub fn new(buf: &'a mut Vec<u8>, tick: u32) -> Self {
        Frames { buf, at: usize::MAX, n: 0, tick }
    }
    pub fn close(&mut self) {
        if self.at != usize::MAX {
            patch_count(self.buf, self.at, self.n);
            end(self.buf, self.at);
            self.at = usize::MAX;
        }
    }
}

impl Recs for Frames<'_> {
    #[inline]
    fn rec(&mut self, r: &[u8; STATE_RECORD]) {
        if self.at == usize::MAX || self.n == STATE_MAX_RECORDS {
            self.close();
            self.at = begin(self.buf, S_STATE);
            self.buf.u32(self.tick).u16(0);
            self.n = 0;
        }
        self.buf.extend_from_slice(r);
        self.n += 1;
    }
    fn frame(&mut self, f: &[u8]) {
        self.close();
        self.buf.extend_from_slice(f);
    }
}

/// Visit the grid cells within `r` of (x, y), one contiguous run per row.
#[inline]
fn rows(g: &Grid, x: f32, y: f32, r: f32, mut f: impl FnMut(usize, usize)) {
    let (_, y0) = cell_xy(0.0, (y - r).max(0.0));
    let (_, y1) = cell_xy(0.0, (y + r).max(0.0));
    for gy in y0..=y1 {
        let (top, bot) = (gy as f32 * CELL, (gy + 1) as f32 * CELL);
        let dy = if y < top { top - y } else if y > bot { y - bot } else { 0.0 };
        if dy > r {
            continue;
        }
        let w = (r * r - dy * dy).sqrt() + 0.01;
        let (x0, _) = cell_xy((x - w).max(0.0), 0.0);
        let (x1, _) = cell_xy((x + w).max(0.0), 0.0);
        let row = gy * GRID;
        let (a, b) = (g.start[row + x0] as usize, g.start[row + x1 + 1] as usize);
        if a < b {
            f(a, b);
        }
    }
}

#[inline]
fn emit<R: Recs>(rs: &mut R, rec: &[u8; STATE_RECORD]) {
    rs.rec(rec);
}

/// Build viewer `v`'s tick: STATE records and unreliable frames into `rs`,
/// reliable frames (INFO, LEAVE, CHAT) into `view.out`.
pub(super) fn build<E: Entry, R: Recs>(v: usize, view: &mut View, c: &FanCtx, tl: &mut Tl, rs: &mut R) {
    let n = c.alive.len();
    if tl.stamp.len() < n {
        tl.stamp.resize(n, 0);
    }
    tl.enters.clear();
    tl.leaves.clear();
    let tick = c.tick;
    // a far player's turn: (id + tick) % 4 == 0
    let due = (FAR_EVERY - tick % FAR_EVERY) % FAR_EVERY;
    let full = view.fresh || (c.ids[v] / FAR_EVERY + tick) % FAR_EVERY == 0;
    if full {
        view.fresh = false;
        full_scan::<E, R>(v, view, c, tl, rs, due);
    } else {
        partial::<E, R>(v, view, c, tl, rs, due);
    }
    finish(v, view, c, tl, rs);
}

/// Pick the build for the configured mode.
pub(super) fn build_any<R: Recs>(cfg: Cfg, v: usize, view: &mut View, c: &FanCtx, tl: &mut Tl, rs: &mut R) {
    if cfg.by_history {
        build_history(v, view, c, tl, rs);
    } else if cfg.by_viewer {
        build_viewer(v, view, c, tl, rs);
    } else if cfg.narrow {
        build::<u32, R>(v, view, c, tl, rs);
    } else {
        build::<u64, R>(v, view, c, tl, rs);
    }
}

/// Everything after the scan: TICK_END (unreliable), INFO, LEAVE
/// and chat (reliable).
fn finish<R: Recs>(v: usize, view: &mut View, c: &FanCtx, tl: &mut Tl, rs: &mut R) {
    let tick = c.tick;
    let mut kinds = [0u64; 4];

    let out = &mut view.out;
    let n0 = out.len();
    if !c.info.is_empty() {
        let en = &tl.enters[..];
        for (i, &q) in en.iter().enumerate() {
            // rows are by slot (random): fetch a few enters ahead
            if let Some(&p) = en.get(i + 8) {
                pf(c.info.as_ptr().wrapping_add(p as usize));
            }
            let q = q as usize;
            let row = &c.info[q];
            let l = row.len();
            out.reserve(32);
            if l != 0 {
                // SAFETY: reserve(32) left room for the whole row; only the frame's
                // l bytes count as written
                unsafe {
                    let at = out.len();
                    std::ptr::copy_nonoverlapping(row.0.as_ptr(), out.as_mut_ptr().add(at), 32);
                    out.set_len(at + l);
                }
            } else {
                let a = begin(out, S_INFO);
                out.u32(c.ids[q]).str(&c.names[q]);
                end(out, a);
            }
        }
    } else {
        for &q in &tl.enters {
            let q = q as usize;
            let a = begin(out, S_INFO);
            out.u32(c.ids[q]).str(&c.names[q]);
            end(out, a);
        }
    }
    let n1 = out.len();
    let per = if c.udp { LEAVE_UDP_IDS } else { LEAVE_MAX_IDS };
    for chunk in tl.leaves.chunks(per) {
        let a = begin(out, S_LEAVE);
        out.u32(tick).u16(chunk.len() as u16);
        for &id in chunk {
            out.u32(id);
        }
        end(out, a);
    }
    let n2 = out.len();
    // chat: few players talk in a tick, so check each against this viewer
    let (vx, vy) = (c.xs[v], c.ys[v]);
    for &q in c.chatters {
        let q = q as usize;
        let (dx, dy) = (c.xs[q] - vx, c.ys[q] - vy);
        if q == v || dx * dx + dy * dy <= AOI * AOI {
            let a = begin(out, S_CHAT);
            out.u32(c.ids[q]).str(&c.chats[c.chat_idx[q] as usize]);
            end(out, a);
        }
    }

    tl.tmp.clear();
    let a = begin(&mut tl.tmp, S_TICK_END);
    tl.tmp.u32(tick).u32(c.move_seq[v]).f32(vx).f32(vy).u8(c.states[v]).u8(c.layers[v]);
    end(&mut tl.tmp, a);
    rs.frame(&tl.tmp);

    kinds[0] += (n1 - n0) as u64;
    kinds[1] += (n2 - n1) as u64;
    kinds[2] += (out.len() - n2) as u64;
    kinds[3] += tl.tmp.len() as u64;
    for (t, k) in tl.kind_bytes.iter_mut().zip(kinds) {
        *t += k;
    }
    tl.finished += 1;
    if tl.finished == 32 {
        for (a, t) in KIND_BYTES.iter().zip(tl.kind_bytes.iter_mut()) {
            a.fetch_add(std::mem::take(t), std::sync::atomic::Ordering::Relaxed);
        }
        tl.finished = 0;
    }
}

static KIND_BYTES: [std::sync::atomic::AtomicU64; 4] = [const { std::sync::atomic::AtomicU64::new(0) }; 4];

/// Add to the bytes sent per frame kind (info, leave, chat, tick end).
pub fn count_kinds(n: [u64; 4]) {
    for (a, n) in KIND_BYTES.iter().zip(n) {
        a.fetch_add(n, std::sync::atomic::Ordering::Relaxed);
    }
}

pub fn kind_totals() -> [u64; 4] {
    std::array::from_fn(|i| KIND_BYTES[i].load(std::sync::atomic::Ordering::Relaxed))
}

/// "a/b/c/d%" shares of `total` since `last` (updated to now), for the 5-s log.
pub fn kind_shares(last: &mut [u64; 4], total: u64) -> String {
    let now = kind_totals();
    let s: Vec<String> = (0..4).map(|i| format!("{:.1}", (now[i] - last[i]) as f64 * 100.0 / total.max(1) as f64)).collect();
    *last = now;
    s.join("/") + "%"
}

// ------------------------------------------------------------ by viewer

/// Cells of row `gy` within `r` of (x, y): the x-range [x0, x1] touching the
/// circle, and the inner range [i0, i1] of cells lying wholly within `inner`
/// (empty when i0 > i1).
#[inline]
fn row_spans(gy: usize, x: f32, y: f32, r: f32, inner: f32) -> Option<(usize, usize, isize, isize)> {
    let (top, bot) = (gy as f32 * CELL, (gy + 1) as f32 * CELL);
    let near = if y < top { top - y } else if y > bot { y - bot } else { 0.0 };
    if near > r {
        return None;
    }
    let w = (r * r - near * near).sqrt() + 0.01;
    let (x0, _) = cell_xy((x - w).max(0.0), 0.0);
    let (x1, _) = cell_xy((x + w).max(0.0), 0.0);
    let far = (y - top).abs().max((bot - y).abs());
    let (mut i0, mut i1) = (1isize, 0isize);
    if far < inner {
        let wi = (inner * inner - far * far).sqrt();
        i0 = ((x - wi) / CELL).ceil().max(0.0) as isize;
        i1 = (((x + wi) / CELL).floor() as isize - 1).min(GRID as isize - 1);
    }
    Some((x0, x1, i0, i1))
}

/// `--fan viewer`: a viewer's own turn comes once every 4 ticks
/// (`(id / 4 + tick) % 4 == 0`). On it, send everyone in view (each far player
/// thus reaches it once every 4 ticks), with interior cells as block copies;
/// otherwise only the 50-unit ring. New players found in the ring off-turn
/// get their INFO at once; nobody else can reach the ring unseen.
pub(super) fn build_viewer<R: Recs>(v: usize, view: &mut View, c: &FanCtx, tl: &mut Tl, rs: &mut R) {
    let n = c.alive.len();
    if tl.stamp32.len() < n {
        tl.stamp32.resize(n, 0);
    }
    tl.enters.clear();
    tl.leaves.clear();
    if view.fresh || (c.ids[v] / FAR_EVERY + c.tick) % FAR_EVERY == 0 {
        view.fresh = false;
        viewer_turn(v, view, c, tl, rs);
    } else {
        viewer_ring(v, view, c, tl, rs);
    }
    finish(v, view, c, tl, rs);
}

fn viewer_turn<R: Recs>(v: usize, view: &mut View, c: &FanCtx, tl: &mut Tl, rs: &mut R) {
    tl.gen32 = tl.gen32.wrapping_add(2);
    if tl.gen32 < 2 {
        tl.stamp32.iter_mut().for_each(|s| *s = 0);
        tl.gen32 = 2;
    }
    let (was, kept) = (tl.gen32, tl.gen32 + 1);
    let Tl { stamp32: stamp, nseen, enters, leaves, .. } = tl;
    for &q in &view.seen {
        stamp[q as usize] = was;
    }
    nseen.clear();
    let (vx, vy) = (c.xs[v], c.ys[v]);
    let g = c.grid;
    let me = g.at[v] as usize;
    let (_, y0) = cell_xy(0.0, (vy - c.keep).max(0.0));
    let (_, y1) = cell_xy(0.0, (vy + c.keep).max(0.0));
    for gy in y0..=y1 {
        let Some((x0, x1, i0, i1)) = row_spans(gy, vx, vy, c.keep, AOI) else { continue };
        let row = gy * GRID;
        let (a, b) = (g.start[row + x0] as usize, g.start[row + x1 + 1] as usize);
        if a == b {
            continue;
        }
        let (ia, ib) = if i0 <= i1 && i0 as usize <= x1 && i1 as usize >= x0 {
            let (c0, c1) = ((i0 as usize).max(x0), (i1 as usize).min(x1));
            (g.start[row + c0] as usize, g.start[row + c1 + 1] as usize)
        } else {
            (a, a)
        };
        // edge cells: a distance test per player
        for k in (a..ia).chain(ib..b) {
            let dx = g.px[k] - vx;
            let dy = g.py[k] - vy;
            let d2 = dx * dx + dy * dy;
            if d2 > c.keep * c.keep || k == me {
                continue;
            }
            let q = g.items[k] as usize;
            let st = stamp[q];
            if st == was {
                stamp[q] = kept;
            } else if d2 <= AOI * AOI && st != kept {
                stamp[q] = kept;
                enters.push(q as u32);
            } else {
                continue;
            }
            nseen.push(q as u32);
            emit(rs, &g.rec[k]);
        }
        if ia < ib {
            // interior: everyone is within 150; records as block copies
            if (ia..ib).contains(&me) {
                rs.recs(&g.rec[ia..me]);
                rs.recs(&g.rec[me + 1..ib]);
            } else {
                rs.recs(&g.rec[ia..ib]);
            }
            for k in ia..ib {
                if k == me {
                    continue;
                }
                let q = g.items[k] as usize;
                if stamp[q] != was {
                    enters.push(q as u32);
                }
                stamp[q] = kept;
                nseen.push(q as u32);
            }
        }
    }
    for &q in &view.seen {
        if stamp[q as usize] != kept {
            // a departed player's slot keeps its id until reuse (quarantine)
            leaves.push(c.ids[q as usize]);
        }
    }
    std::mem::swap(&mut view.seen, nseen);
}

fn viewer_ring<R: Recs>(v: usize, view: &mut View, c: &FanCtx, tl: &mut Tl, rs: &mut R) {
    let Tl { enters, .. } = tl;
    let (vx, vy) = (c.xs[v], c.ys[v]);
    let g = c.grid;
    if c.simd {
        let me = g.at[v] as usize;
        // --build-fast: runs come in ascending grid order, so one cursor into
        // fresh_k replaces a binary search per run
        let fk = &g.fresh_k[..];
        let mut fi = 0usize;
        rows(g, vx, vy, NEAR, |a, b| {
            let mut k0 = a;
            while k0 < b {
                let k1 = (k0 + 64).min(b);
                let m = crate::simd::circle_mask(&g.px[k0..k1], &g.py[k0..k1], vx, vy, NEAR * NEAR);
                crate::simd::for_runs(m, |s, e| {
                    let (ra, rb) = (k0 + s, k0 + e);
                    let fresh_in = if c.fast {
                        if fk.get(fi).is_some_and(|&k| (k as usize) < ra) {
                            fi += fk[fi..].partition_point(|&k| (k as usize) < ra);
                        }
                        fk.get(fi).is_some_and(|&k| (k as usize) < rb)
                    } else {
                        let fi = g.fresh_k.partition_point(|&k| (k as usize) < ra);
                        g.fresh_k.get(fi).is_some_and(|&k| (k as usize) < rb)
                    };
                    let plain = !(ra..rb).contains(&me) && !fresh_in;
                    if plain {
                        rs.recs(&g.rec[ra..rb]);
                        return;
                    }
                    for k in ra..rb {
                        let q = g.items[k] as usize;
                        if q == v {
                            continue;
                        }
                        if g.fl[k] & FL_FRESH != 0 && !view.seen.contains(&(q as u32)) {
                            view.seen.push(q as u32);
                            enters.push(q as u32);
                        }
                        emit(rs, &g.rec[k]);
                    }
                });
                k0 = k1;
            }
        });
        return;
    }
    rows(g, vx, vy, NEAR, |a, b| {
        for k in a..b {
            let dx = g.px[k] - vx;
            let dy = g.py[k] - vy;
            if dx * dx + dy * dy > NEAR * NEAR {
                continue;
            }
            let q = g.items[k] as usize;
            if q == v {
                continue;
            }
            if g.fl[k] & FL_FRESH != 0 && !view.seen.contains(&(q as u32)) {
                view.seen.push(q as u32);
                enters.push(q as u32);
            }
            emit(rs, &g.rec[k]);
        }
    });
}

// ------------------------------------------------------------ by history

static SURVEYS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Surveys done so far, counted in batches of 32 per worker (for the slow-tick log).
pub fn count_surveys(n: u64) {
    SURVEYS.fetch_add(n, std::sync::atomic::Ordering::Relaxed);
}

pub fn surveys() -> u64 {
    SURVEYS.load(std::sync::atomic::Ordering::Relaxed)
}

/// `--fan history`: like `--fan viewer`, but a viewer keeps no visible set. Its
/// known set is, by construction, everyone within 150 of it at its last survey
/// (positions from the 5-tick history) plus the new joiners it met since in the
/// 50-unit ring (`view.seen`). A survey compares that with who is within 150 now:
/// cells wholly inside both are block copies with no per-player work; edge cells
/// are decided per player; players who left the server come from `retired`.
pub(super) fn build_history<R: Recs>(v: usize, view: &mut View, c: &FanCtx, tl: &mut Tl, rs: &mut R) {
    let n = c.alive.len();
    if tl.stamp32.len() < n {
        tl.stamp32.resize(n, 0);
    }
    tl.enters.clear();
    tl.leaves.clear();
    let age = c.tick.wrapping_sub(view.survey_tick);
    if view.fresh || age >= FAR_EVERY || (c.ids[v] / FAR_EVERY + c.tick) % FAR_EVERY == 0 {
        history_survey(v, view, c, tl, rs);
        tl.surveys += 1;
        if tl.surveys == 32 {
            SURVEYS.fetch_add(32, std::sync::atomic::Ordering::Relaxed);
            tl.surveys = 0;
        }
    } else {
        viewer_ring(v, view, c, tl, rs);
    }
    finish(v, view, c, tl, rs);
}

/// Squared distance from (x, y) to the nearest and farthest points of grid cell (gx, gy).
#[inline]
fn cell_dist2(gx: usize, gy: usize, x: f32, y: f32) -> (f32, f32) {
    let (x0, y0) = (gx as f32 * CELL, gy as f32 * CELL);
    let (x1, y1) = (x0 + CELL, y0 + CELL);
    let nx = if x < x0 { x0 - x } else if x > x1 { x - x1 } else { 0.0 };
    let ny = if y < y0 { y0 - y } else if y > y1 { y - y1 } else { 0.0 };
    let fx = (x - x0).abs().max((x1 - x).abs());
    let fy = (y - y0).abs().max((y1 - y).abs());
    (nx * nx + ny * ny, fx * fx + fy * fy)
}

fn history_survey<R: Recs>(v: usize, view: &mut View, c: &FanCtx, tl: &mut Tl, rs: &mut R) {
    tl.gen32 = tl.gen32.wrapping_add(2);
    if tl.gen32 < 2 {
        tl.stamp32.iter_mut().for_each(|s| *s = 0);
        tl.gen32 = 2;
    }
    let known = tl.gen32;
    let Tl { stamp32: stamp, enters, leaves, nseen: kn, .. } = tl;
    kn.clear();
    let (vx, vy) = (c.xs[v], c.ys[v]);
    let g = c.grid;
    let me = g.at[v] as usize;
    let r2 = AOI * AOI;
    // previous survey: tick, viewer position, how far anyone can have moved since
    let prev = (!view.fresh).then(|| {
        let t0 = view.survey_tick;
        (t0, view.survey_x, view.survey_y, c.tick.wrapping_sub(t0) as f32 * 5.0)
    });
    view.fresh = false;

    // new joiners met since the last survey: still in view, or a leave
    let mut any_known = false;
    for q in std::mem::take(&mut view.seen) {
        let q = q as usize;
        let (dx, dy) = (c.xs[q] - vx, c.ys[q] - vy);
        if !c.alive[q] || dx * dx + dy * dy > r2 {
            leaves.push(c.ids[q]);
        } else {
            stamp[q] = known;
            any_known = true;
            kn.push(q as u32);
        }
    }
    // --build-fast: stamp[q] == known only for those, so with none skip the
    // lookups, and with a few look in their list (no scattered stamp reads)
    let chk = !c.fast || any_known;
    let kn = &kn[..];
    let few = c.fast && kn.len() <= 8;
    let is_new = |q: usize| if few { !kn.contains(&(q as u32)) } else { stamp[q] != known };
    let fast = c.fast;
    let was = |q: usize, (t0, x0, y0, _): (u32, f32, f32, f32)| -> bool {
        let h = (t0 % HIST) as usize;
        if c.joined[q] > t0 || q >= c.hist_x[h].len() {
            return false;
        }
        let (dx, dy) = (c.hist_x[h][q] - x0, c.hist_y[h][q] - y0);
        dx * dx + dy * dy <= r2
    };
    if let Some(p) = prev {
        for &(t, q, id) in c.retired {
            if t > p.0 && was(q as usize, p) {
                leaves.push(id);
            }
        }
    }

    let (lo_y, hi_y) = match prev {
        Some((_, _, y0, m)) => (vy.min(y0 - m), vy.max(y0 + m)),
        None => (vy, vy),
    };
    let (_, gy0) = cell_xy(0.0, (lo_y - AOI).max(0.0));
    let (_, gy1) = cell_xy(0.0, (hi_y + AOI).max(0.0));
    let (lo_x, hi_x) = match prev {
        Some((_, x0, _, m)) => (vx.min(x0 - m), vx.max(x0 + m)),
        None => (vx, vx),
    };
    let (gx0, _) = cell_xy((lo_x - AOI).max(0.0), 0.0);
    let (gx1, _) = cell_xy((hi_x + AOI).max(0.0), 0.0);
    // squared bounds for the cell tests (no square roots); a hair of slack keeps
    // rounding on the safe side: edge cells get the per-player test
    let (in_now2, out_now2) = (r2 * (1.0 - 1e-5), r2 * (1.0 + 1e-5));
    let (in_was2, out_was2) = match prev {
        Some((_, _, _, m)) => (if m < AOI { (AOI - m) * (AOI - m) * (1.0 - 1e-5) } else { -1.0 }, (AOI + m) * (AOI + m) * (1.0 + 1e-5)),
        None => (-1.0, 0.0),
    };

    let mut fcur = 0usize;
    let mut flush = |ra: usize, rb: usize, rs: &mut R, enters: &mut Vec<u32>| {
        if ra >= rb {
            return;
        }
        if (ra..rb).contains(&me) {
            rs.recs(&g.rec[ra..me]);
            rs.recs(&g.rec[me + 1..rb]);
        } else {
            rs.recs(&g.rec[ra..rb]);
        }
        // a cell that was in view can still hold players who joined since
        let from = if fast {
            // runs come in ascending grid order: one cursor
            let fk = &g.fresh_k[..];
            if fk.get(fcur).is_some_and(|&k| (k as usize) < ra) {
                fcur += fk[fcur..].partition_point(|&k| (k as usize) < ra);
            }
            fcur
        } else {
            g.fresh_k.partition_point(|&k| (k as usize) < ra)
        };
        for &k in g.fresh_k[from..].iter().take_while(|&&k| (k as usize) < rb) {
            let q = g.items[k as usize] as usize;
            if k as usize != me && (!chk || is_new(q)) {
                enters.push(q as u32);
            }
        }
    };

    // edge cells of the 4-tick survey: neighbouring ones in a row are tested as one
    // run, so the masks see whole runs of players instead of a few per cell
    let simd4 = prev.filter(|&(t0, ..)| c.simd && c.tick.wrapping_sub(t0) == FAR_EVERY).map(|(_, x0, y0, _)| (x0, y0));
    let edge = |ea: usize, eb: usize, rs: &mut R, enters: &mut Vec<u32>, leaves: &mut Vec<u32>| {
        let Some((x0, y0)) = simd4 else { return };
        let mut k0 = ea;
        while k0 < eb {
            let k1 = (k0 + 64).min(eb);
            let now_m = crate::simd::circle_mask(&g.px[k0..k1], &g.py[k0..k1], vx, vy, r2);
            let was_m = crate::simd::circle_mask(&g.hx[k0..k1], &g.hy[k0..k1], x0, y0, r2);
            let me_bit = if (k0..k1).contains(&me) { 1u64 << (me - k0) } else { 0 };
            let vis = now_m & !me_bit;
            crate::simd::for_runs(vis, |s, e| rs.recs(&g.rec[k0 + s..k0 + e]));
            let mut m = vis & !was_m;
            while m != 0 {
                let q = g.items[k0 + m.trailing_zeros() as usize] as usize;
                m &= m - 1;
                if !chk || is_new(q) {
                    enters.push(q as u32);
                }
            }
            let mut m = was_m & !now_m & !me_bit;
            if fast {
                // grid order: g.gid[k] == c.ids[g.items[k]], read in sequence
                while m != 0 {
                    leaves.push(g.gid[k0 + m.trailing_zeros() as usize]);
                    m &= m - 1;
                }
            } else {
                while m != 0 {
                    leaves.push(c.ids[g.items[k0 + m.trailing_zeros() as usize] as usize]);
                    m &= m - 1;
                }
            }
            k0 = k1;
        }
    };

    for gy in gy0..=gy1 {
        let row = gy * GRID;
        let (mut ra, mut rb) = (0usize, 0usize);
        let (mut ea, mut eb) = (0usize, 0usize);
        for gx in gx0..=gx1 {
            let (a, b) = (g.start[row + gx] as usize, g.start[row + gx + 1] as usize);
            if a == b {
                continue;
            }
            let (near_now, far_now) = cell_dist2(gx, gy, vx, vy);
            let (was_in, was_out) = match prev {
                Some((_, x0, y0, _)) => {
                    let (near0, far0) = cell_dist2(gx, gy, x0, y0);
                    (far0 <= in_was2, near0 > out_was2)
                }
                None => (false, true),
            };
            if far_now <= in_now2 && was_in {
                if a != rb {
                    flush(ra, rb, rs, enters);
                    ra = a;
                }
                rb = b;
                continue;
            }
            if near_now > out_now2 && was_out {
                continue;
            }
            if simd4.is_some() {
                if a != eb {
                    edge(ea, eb, rs, enters, leaves);
                    ea = a;
                }
                eb = b;
                continue;
            }
            for k in a..b {
                if k == me {
                    continue;
                }
                let q = g.items[k] as usize;
                let (dx, dy) = (g.px[k] - vx, g.py[k] - vy);
                let now = dx * dx + dy * dy <= r2;
                let before = prev.is_some_and(|p| was(q, p));
                if now {
                    emit(rs, &g.rec[k]);
                    if !before && (!chk || is_new(q)) {
                        enters.push(q as u32);
                    }
                } else if before {
                    leaves.push(if fast { g.gid[k] } else { c.ids[q] });
                }
            }
        }
        flush(ra, rb, rs, enters);
        edge(ea, eb, rs, enters, leaves);
    }
    view.survey_tick = c.tick;
    view.survey_x = vx;
    view.survey_y = vy;
}

// ------------------------------------------------------------ by target

fn full_scan<E: Entry, R: Recs>(v: usize, view: &mut View, c: &FanCtx, tl: &mut Tl, rs: &mut R, due: u32) {
    tl.gen = tl.gen.wrapping_add(2);
    if tl.gen < 2 {
        tl.stamp.iter_mut().for_each(|s| *s = 0);
        tl.gen = 2;
    }
    let was = (tl.gen as u64) << 32;
    let kept = ((tl.gen + 1) as u64) << 32;
    let Tl { stamp, enters, leaves, .. } = tl;
    let lists = E::lists(view);
    for l in lists.iter() {
        for &e in l {
            stamp[e.slot()] = was | e.id(c.ids) as u64;
        }
    }
    let (vx, vy) = (c.xs[v], c.ys[v]);
    let g = c.grid;
    rows(g, vx, vy, c.keep, |a, b| {
        for k in a..b {
            let dx = g.px[k] - vx;
            let dy = g.py[k] - vy;
            let d2 = dx * dx + dy * dy;
            if d2 > c.keep * c.keep {
                continue;
            }
            let q = g.items[k] as usize;
            if q == v {
                continue;
            }
            let id = g.gid[k];
            let st = stamp[q];
            if st == was | id as u64 {
                stamp[q] = kept | id as u64;
                if d2 <= NEAR * NEAR || id % FAR_EVERY == due {
                    emit(rs, &g.rec[k]);
                }
            } else if d2 <= AOI * AOI && st != kept | id as u64 {
                stamp[q] = kept | id as u64;
                lists[(id % FAR_EVERY) as usize].push(E::make(q, id));
                enters.push(q as u32);
                emit(rs, &g.rec[k]);
            }
        }
    });
    for l in lists.iter_mut() {
        l.retain(|&e| {
            let id = e.id(c.ids);
            if stamp[e.slot()] == kept | id as u64 {
                true
            } else {
                leaves.push(id);
                false
            }
        });
    }
}

fn partial<E: Entry, R: Recs>(v: usize, view: &mut View, c: &FanCtx, tl: &mut Tl, rs: &mut R, due: u32) {
    let Tl { enters, leaves, .. } = tl;
    let lists = E::lists(view);
    let (vx, vy) = (c.xs[v], c.ys[v]);
    let g = c.grid;
    rows(g, vx, vy, NEAR, |a, b| {
        for k in a..b {
            let dx = g.px[k] - vx;
            let dy = g.py[k] - vy;
            if dx * dx + dy * dy > NEAR * NEAR {
                continue;
            }
            let q = g.items[k] as usize;
            if q == v {
                continue;
            }
            if g.fl[k] & FL_FRESH != 0 {
                let id = g.gid[k];
                let l = &mut lists[(id % FAR_EVERY) as usize];
                if !l.iter().any(|e| e.slot() == q) {
                    l.push(E::make(q, id));
                    enters.push(q as u32);
                }
            }
            emit(rs, &g.rec[k]);
        }
    });
    let l = &mut lists[due as usize];
    let mut i = 0;
    while i < l.len() {
        let e = l[i];
        let q = e.slot();
        if !e.valid(c) {
            leaves.push(e.id(c.ids));
            l.swap_remove(i);
            continue;
        }
        let dx = c.xs[q] - vx;
        let dy = c.ys[q] - vy;
        let d2 = dx * dx + dy * dy;
        if d2 > c.keep * c.keep {
            leaves.push(e.id(c.ids));
            l.swap_remove(i);
            continue;
        }
        if d2 > NEAR * NEAR {
            // near ones were sent by the ring scan
            emit(rs, &c.recs[q]);
        }
        i += 1;
    }
}

/// `*mut T` that rayon may share: each index is visited by exactly one task.
pub(super) struct Ptr<T>(*mut T, usize);
unsafe impl<T> Sync for Ptr<T> {}
unsafe impl<T> Send for Ptr<T> {}
impl<T> Ptr<T> {
    pub fn new(v: &mut [T]) -> Self {
        Ptr(v.as_mut_ptr(), v.len())
    }
    /// SAFETY: no two callers may hold the same index at once.
    #[allow(clippy::mut_from_ref)]
    /// Address of element `i` for prefetching; forms no reference.
    #[inline]
    pub fn raw(&self, i: usize) -> *const T {
        if i < self.1 { self.0.wrapping_add(i) as *const T } else { self.0 as *const T }
    }
    pub unsafe fn at(&self, i: usize) -> &mut T {
        assert!(i < self.1, "Ptr index {i} out of {}", self.1);
        unsafe { &mut *self.0.add(i) }
    }
}
