//! Phase 2.3 zero-set temporal-coherence helpers.
//!
//! The proofs these rely on (max movement is 5 u/tick per player,
//! enforced by `step_terrain` in `simulate`):
//!
//! * **Near-entry proof.** Survey interval is 4. On a near tick,
//!   `1 <= tick - prev_t <= 3`. A candidate within NEAR (50u) now who
//!   already existed at `prev_t` was within `50 + 2*5*3 = 80 <= 150`
//!   at `prev_t`, so its INFO went out at that survey. Only a player
//!   with `join_tick > prev_t` can be a genuinely new near entrant;
//!   for those, `entered_near` replays the 8-tick ring.
//! * **Chat-introduction.** A chat speaker within 150u on a near tick
//!   is introduced by the chat path even without a near entry. The
//!   `chat_ring` snapshots make that introduction recomputable at the
//!   next survey / disconnect check: `chat_introduced`.
//! * **Movement exit.** A candidate within 150u at `prev_t` is within
//!   `150 + 5*delta` of the viewer's `prev_t` position now; the survey
//!   scan covers `disc(pv, 150 + 5*delta) ∪ disc(v, 150)` and the
//!   exact `in_prev` test decides LEAVE.

use super::types::*;

pub(super) const AOI2: f32 = AOI * AOI;
pub(super) const NEAR2: f32 = NEAR * NEAR;

/// Bit-identical distance test everywhere (non-FMA on purpose).
#[inline(always)]
pub(super) fn in_disc(ax: f32, ay: f32, bx: f32, by: f32, r2: f32) -> bool {
    let dx = ax - bx;
    let dy = ay - by;
    dx * dx + dy * dy <= r2
}

/// True when `join` is in `(prev_t, prev_t + delta]` (wrapping-safe
/// for the small deltas used here, `delta <= 4`).
#[inline]
pub(super) fn spawned_after(join: u32, prev_t: u32, delta: u32) -> bool {
    let s = join.wrapping_sub(prev_t);
    s >= 1 && s <= delta
}

/// Was `slot` (player `id`) within NEAR of viewer `v` at any tick in
/// `[join, tick)`? Only called for `join > prev_t`, so the span is at
/// most 4 and every ring row is still valid.
pub(super) fn entered_near(c: &FanCtx, v: usize, slot: usize, id: u32, join: u32, tick: u32) -> bool {
    let span = tick.wrapping_sub(join);
    debug_assert!(span <= HIST_LEN as u32 - 1, "entered_near span {span} exceeds ring");
    for i in 0..span {
        let m = (join.wrapping_add(i) as usize) & HIST_MASK;
        if c.hist_id[m][slot] == id
            && in_disc(c.hist_x[m][slot], c.hist_y[m][slot], c.hist_x[m][v], c.hist_y[m][v], NEAR2)
        {
            return true;
        }
    }
    false
}

/// Did a chat from `qid` introduce `qid` to viewer `v` at some tick in
/// `(prev_t, upto)`? Recomputed from `chat_ring`: the speaker was
/// within AOI of `v` then. Callers combine this with `!in_prev` /
/// no-near-entry, which together imply the chat path really did send
/// the INFO (see module docs). Empty buckets cost one length check.
pub(super) fn chat_introduced(c: &FanCtx, v: usize, qid: u32, prev_t: u32, upto: u32) -> bool {
    let span = upto.wrapping_sub(prev_t);
    debug_assert!(span <= HIST_LEN as u32 - 1, "chat_introduced span {span} exceeds ring");
    for off in 1..span {
        let tc = prev_t.wrapping_add(off);
        let m = tc as usize & HIST_MASK;
        let bucket = &c.chat_ring[m];
        if bucket.is_empty() {
            continue;
        }
        let (vx, vy) = (c.hist_x[m][v], c.hist_y[m][v]);
        // Bucket is sorted by speaker id (encode_and_grid).
        let lo = bucket.partition_point(|e| e.0 < qid);
        let hi = bucket.partition_point(|e| e.0 <= qid);
        for &(_, sx, sy) in &bucket[lo..hi] {
            if in_disc(sx, sy, vx, vy, AOI2) {
                return true;
            }
        }
    }
    false
}

/// Exact per-viewer chat window: did any chat speaker in `(prev_t, upto)`
/// stand within AOI of viewer `v` at that tick? This is the per-viewer
/// replacement for the old global "any chat anywhere in the window"
/// flag: it is a superset of "some speaker id could be
/// `chat_introduced`", so when it is false `chat_introduced` is false
/// for every id and the survey fast paths may treat `known` as
/// `in_prev`. Same window and ring rows as `chat_introduced`.
pub(super) fn chat_in_view_window(c: &FanCtx, v: usize, prev_t: u32, upto: u32) -> bool {
    let span = upto.wrapping_sub(prev_t);
    debug_assert!(span <= HIST_LEN as u32 - 1, "chat_in_view_window span {span} exceeds ring");
    for off in 1..span {
        let m = (prev_t.wrapping_add(off) as usize) & HIST_MASK;
        let bucket = &c.chat_ring[m];
        if bucket.is_empty() {
            continue;
        }
        let (vx, vy) = (c.hist_x[m][v], c.hist_y[m][v]);
        if bucket.iter().any(|&(_, sx, sy)| in_disc(sx, sy, vx, vy, AOI2)) {
            return true;
        }
    }
    false
}

/// Exact "was this candidate already known to the client" test for a
/// live candidate on a survey tick, given its `in_prev` result.
pub(super) fn alive_known(
    c: &FanCtx,
    v: usize,
    slot: usize,
    id: u32,
    join: u32,
    prev_t: u32,
    tick: u32,
    in_prev: bool,
) -> bool {
    if in_prev {
        return true;
    }
    let delta = tick.wrapping_sub(prev_t);
    if spawned_after(join, prev_t, delta) && entered_near(c, v, slot, id, join, tick) {
        return true;
    }
    chat_introduced(c, v, id, prev_t, tick)
}

/// Exact "was the departed player visible to `v` before disconnecting
/// at `td`" test (survey tick decides, `pvx/pvy` = viewer at `prev_t`).
pub(super) fn dead_was_known(c: &FanCtx, v: usize, dp: &DeadEntry, prev_t: u32, pvx: f32, pvy: f32, td: u32) -> bool {
    let delta = td.wrapping_sub(prev_t);
    let known = if !spawned_after(dp.join_tick, prev_t, delta) {
        let m = prev_t as usize & HIST_MASK;
        dp.hid[m] == dp.id && in_disc(dp.hx[m], dp.hy[m], pvx, pvy, AOI2)
    } else {
        // New player: visible only via a near entry before disconnect.
        let span = td.wrapping_sub(dp.join_tick);
        let mut entered = false;
        for i in 0..span {
            let m = (dp.join_tick.wrapping_add(i) as usize) & HIST_MASK;
            if dp.hid[m] == dp.id && in_disc(dp.hx[m], dp.hy[m], c.hist_x[m][v], c.hist_y[m][v], NEAR2) {
                entered = true;
                break;
            }
        }
        entered
    };
    if known {
        return true;
    }
    // Introduced by chat in (prev_t, td) and never otherwise visible.
    chat_introduced(c, v, dp.id, prev_t, td)
}

/// Squared distance from `(x, y)` to the nearest point of a closed box.
#[inline]
pub(super) fn box_near2(xlo: f32, xhi: f32, ylo: f32, yhi: f32, x: f32, y: f32) -> f32 {
    let dx = if x < xlo { xlo - x } else if x > xhi { x - xhi } else { 0.0 };
    let dy = if y < ylo { ylo - y } else if y > yhi { y - yhi } else { 0.0 };
    dx * dx + dy * dy
}

/// Squared distance from `(x, y)` to the farthest corner of a box.
#[inline]
pub(super) fn box_far2(xlo: f32, xhi: f32, ylo: f32, yhi: f32, x: f32, y: f32) -> f32 {
    let dx = (x - xlo).abs().max((x - xhi).abs());
    let dy = (y - ylo).abs().max((y - yhi).abs());
    dx * dx + dy * dy
}
