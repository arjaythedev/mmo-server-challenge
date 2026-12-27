use std::sync::LazyLock;

use crate::world::{cell_idx, World, CELL, GRID, RING, X_STEP};

pub const AOI: f32 = 150.0;
pub const NEAR: f32 = 50.0;
pub const FAR_EVERY: u32 = 4;

#[derive(Default)]
pub struct Scratch {
    /// the records that go out this tick as [first grid index, count] runs, in send order (a run may have count 0)
    pub runs: Vec<[u32; 2]>,
    /// how many records go out
    pub n: usize,
    /// candidates of the cells a circle edge cuts, before the membership pass
    cand: Vec<u32>,
    /// candidates whose view changed or who jumped, looked at one by one
    evl: Vec<u32>,
    /// grid indices that entered view this tick (INFO first)
    pub enters: Vec<u32>,
    pub leaves: Vec<u32>,
    /// per world slot: the viewer turn that last stamped it and the id it held then (see NearMarks)
    mark: Vec<u64>,
    turn: u32,
    /// yokai and oni going out this tick, and those leaving view
    pub mobs: Vec<crate::board::MobRec>,
    pub gone: Vec<u32>,
}

/// On a CPU with AVX-512: the distance filters 16 candidates at a time (edge_avx512, geo_avx512).
static SIMD: LazyLock<bool> = LazyLock::new(simd_ok);

#[cfg(target_arch = "x86_64")]
fn simd_ok() -> bool {
    std::arch::is_x86_feature_detected!("avx512f")
}

#[cfg(not(target_arch = "x86_64"))]
fn simd_ok() -> bool {
    false
}

/// Writes to `out` (room for hi - lo) every k of lo..hi with (gx[k] - vx)^2 + (gy[k] - vy)^2 <= r2 and k != skip, in
/// order, stopping at the first k with gx[k] > lim; returns how many. Only called when SIMD.
#[allow(clippy::too_many_arguments)]
#[inline]
fn edge_simd(gx: &[f32], gy: &[f32], lo: usize, hi: usize, vx: f32, vy: f32, r2: f32, lim: f32, skip: usize, out: *mut u32) -> usize {
    #[cfg(target_arch = "x86_64")]
    {
        unsafe { edge_avx512(gx, gy, lo, hi, vx, vy, r2, lim, skip, out) }
    }
    #[cfg(not(target_arch = "x86_64"))]
    {
        let _ = (gx, gy, lo, hi, vx, vy, r2, lim, skip, out);
        unreachable!("SIMD needs x86-64")
    }
}

/// `edge_simd` with AVX-512: the products, sum and comparisons are the scalar loops' own (a multiply and an add, never
/// a fused multiply-add), so the same candidates pass; compress-stores write the passing indices.
#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx512f")]
#[allow(clippy::too_many_arguments)]
unsafe fn edge_avx512(gx: &[f32], gy: &[f32], lo: usize, hi: usize, vx: f32, vy: f32, r2: f32, lim: f32, skip: usize, out: *mut u32) -> usize {
    use std::arch::x86_64::*;
    let (vvx, vvy, vr2, vlim) = (_mm512_set1_ps(vx), _mm512_set1_ps(vy), _mm512_set1_ps(r2), _mm512_set1_ps(lim));
    let iota = _mm512_setr_epi32(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15);
    let (mut k, mut c) = (lo, 0usize);
    while k + 16 <= hi {
        let x = _mm512_loadu_ps(gx.as_ptr().add(k));
        let y = _mm512_loadu_ps(gy.as_ptr().add(k));
        let (dx, dy) = (_mm512_sub_ps(x, vvx), _mm512_sub_ps(y, vvy));
        let d2 = _mm512_add_ps(_mm512_mul_ps(dx, dx), _mm512_mul_ps(dy, dy));
        let mut m: __mmask16 = _mm512_cmp_ps_mask::<_CMP_LE_OQ>(d2, vr2);
        let over: __mmask16 = _mm512_cmp_ps_mask::<_CMP_GT_OQ>(x, vlim);
        if over != 0 {
            m &= ((1u32 << over.trailing_zeros()) - 1) as __mmask16;
        }
        if skip.wrapping_sub(k) < 16 {
            m &= !(1 << (skip - k)) as __mmask16;
        }
        _mm512_mask_compressstoreu_epi32(out.add(c) as *mut _, m, _mm512_add_epi32(_mm512_set1_epi32(k as i32), iota));
        c += m.count_ones() as usize;
        if over != 0 {
            return c;
        }
        k += 16;
    }
    while k < hi {
        let x = *gx.get_unchecked(k);
        if x > lim {
            break;
        }
        let (dx, dy) = (x - vx, *gy.get_unchecked(k) - vy);
        *out.add(c) = k as u32;
        c += ((dx * dx + dy * dy <= r2) & (k != skip)) as usize;
        k += 1;
    }
    c
}

/// One stretch of a full scan with AVX-512, 16 candidates at a time: of lo..hi, up to the first k with gx[k] >
/// lim and leaving out `skip`, writes to `ro` every k within r2 of (vx, vy) now and to `eo` every k whose answer for
/// where it stood at the last full scan (hx, hy against (px, py)) differs, or that jumped after `since`; returns both
/// counts. The products, sums and comparisons are the scalar pass's own, so the same candidates pass.
#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx512f")]
#[allow(clippy::too_many_arguments)]
unsafe fn geo_avx512(
    gx: &[f32],
    gy: &[f32],
    hx: &[f32],
    hy: &[f32],
    gj: &[u32],
    lo: usize,
    hi: usize,
    v: (f32, f32),
    p: (f32, f32),
    r2: f32,
    lim: f32,
    since: u32,
    skip: usize,
    ro: *mut u32,
    eo: *mut u32,
) -> (usize, usize) {
    use std::arch::x86_64::*;
    let (vvx, vvy, vpx, vpy) = (_mm512_set1_ps(v.0), _mm512_set1_ps(v.1), _mm512_set1_ps(p.0), _mm512_set1_ps(p.1));
    let (vr2, vlim, vsince) = (_mm512_set1_ps(r2), _mm512_set1_ps(lim), _mm512_set1_epi32(since as i32));
    let iota = _mm512_setr_epi32(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15);
    let (mut k, mut c, mut e) = (lo, 0usize, 0usize);
    while k + 16 <= hi {
        let x = _mm512_loadu_ps(gx.as_ptr().add(k));
        let y = _mm512_loadu_ps(gy.as_ptr().add(k));
        let (dx, dy) = (_mm512_sub_ps(x, vvx), _mm512_sub_ps(y, vvy));
        let now: __mmask16 = _mm512_cmp_ps_mask::<_CMP_LE_OQ>(_mm512_add_ps(_mm512_mul_ps(dx, dx), _mm512_mul_ps(dy, dy)), vr2);
        let qx = _mm512_loadu_ps(hx.as_ptr().add(k));
        let qy = _mm512_loadu_ps(hy.as_ptr().add(k));
        let (ex, ey) = (_mm512_sub_ps(qx, vpx), _mm512_sub_ps(qy, vpy));
        let was: __mmask16 = _mm512_cmp_ps_mask::<_CMP_LE_OQ>(_mm512_add_ps(_mm512_mul_ps(ex, ex), _mm512_mul_ps(ey, ey)), vr2);
        let jumped: __mmask16 = _mm512_cmpgt_epu32_mask(_mm512_loadu_epi32(gj.as_ptr().add(k) as *const i32), vsince);
        let over: __mmask16 = _mm512_cmp_ps_mask::<_CMP_GT_OQ>(x, vlim);
        let mut ok: __mmask16 = 0xFFFF;
        if over != 0 {
            ok = ((1u32 << over.trailing_zeros()) - 1) as __mmask16;
        }
        if skip.wrapping_sub(k) < 16 {
            ok &= !(1 << (skip - k)) as __mmask16;
        }
        let idx = _mm512_add_epi32(_mm512_set1_epi32(k as i32), iota);
        let (mr, me) = (now & ok, ((now ^ was) | jumped) & ok);
        _mm512_mask_compressstoreu_epi32(ro.add(c) as *mut _, mr, idx);
        _mm512_mask_compressstoreu_epi32(eo.add(e) as *mut _, me, idx);
        c += mr.count_ones() as usize;
        e += me.count_ones() as usize;
        if over != 0 {
            return (c, e);
        }
        k += 16;
    }
    while k < hi {
        let x = *gx.get_unchecked(k);
        if x > lim {
            break;
        }
        let (dx, dy) = (x - v.0, *gy.get_unchecked(k) - v.1);
        let now = dx * dx + dy * dy <= r2;
        let (ex, ey) = (*hx.get_unchecked(k) - p.0, *hy.get_unchecked(k) - p.1);
        let was = ex * ex + ey * ey <= r2;
        let ok = k != skip;
        *ro.add(c) = k as u32;
        *eo.add(e) = k as u32;
        c += (now & ok) as usize;
        e += (((now != was) | (*gj.get_unchecked(k) > since)) & ok) as usize;
        k += 1;
    }
    (c, e)
}

impl Scratch {
    /// Every record to send, in order.
    #[inline]
    pub fn each(&self, mut f: impl FnMut(usize)) {
        for &[k, c] in &self.runs {
            (k as usize..(k + c) as usize).for_each(&mut f);
        }
    }
}

/// Run building: `k` extends the open run or starts a new one.
#[derive(Clone, Copy)]
struct Runs {
    start: u32,
    len: u32,
}

impl Runs {
    #[inline(always)]
    fn add(&mut self, out: &mut Vec<[u32; 2]>, k: u32) {
        if k != self.start.wrapping_add(self.len) {
            out.push([self.start, self.len]);
            self.start = k;
            self.len = 0;
        }
        self.len += 1;
    }
}

#[inline]
fn tag(turn: u32, id: u32) -> u64 {
    ((turn as u64) << 32) | id as u64
}

/// The near-tick entries of one viewer as per-slot marks, written on the first lookup, so each lookup is one read.
struct NearMarks {
    mark: *mut u64,
    turn: u32,
    stamped: bool,
}

impl NearMarks {
    fn new(sc: &mut Scratch, slots: usize) -> NearMarks {
        if sc.mark.len() < slots {
            sc.mark.resize(slots, 0);
        }
        sc.turn = sc.turn.wrapping_add(2);
        if sc.turn == 0 {
            sc.mark.fill(0);
            sc.turn = 2;
        }
        NearMarks { mark: sc.mark.as_mut_ptr(), turn: sc.turn, stamped: false }
    }
    #[inline]
    fn has(&mut self, ne: &[[u32; 2]], s: usize, id: u32) -> bool {
        if !self.stamped {
            for &[ns, nid] in ne {
                unsafe { *self.mark.add(ns as usize) = tag(self.turn, nid) };
            }
            self.stamped = true;
        }
        unsafe { *self.mark.add(s) == tag(self.turn, id) }
    }
    #[inline]
    fn add(&mut self, s: usize, id: u32) {
        if self.stamped {
            unsafe { *self.mark.add(s) = tag(self.turn, id) };
        }
    }
}

/// Was (slot, id) in view after the viewer's last full scan (`since`, at `at`)? Only asked about someone who jumped
/// since: in the circle then (same id in the slot), or entered on a near tick since (`ne`, marked in `nm`).
#[inline]
fn geo_member(w: &World, ne: &[[u32; 2]], nm: &mut NearMarks, at: (f32, f32), since: u32, s: usize, id: u32) -> bool {
    let h = &w.hist;
    let r = (since as usize % RING) * w.slots() + s;
    let (rid, rx, ry) = unsafe { (h.rid.get(r), h.rx.get(r), h.ry.get(r)) };
    if rid == id && id != 0 {
        let (dx, dy) = (rx - at.0, ry - at.1);
        if dx * dx + dy * dy <= AOI * AOI {
            return true;
        }
    }
    nm.has(ne, s, id)
}

#[inline(always)]
fn add_range(r: &mut Runs, out: &mut Vec<[u32; 2]>, k: u32, len: u32) {
    if len == 0 {
        return;
    }
    if k != r.start.wrapping_add(r.len) {
        out.push([r.start, r.len]);
        r.start = k;
        r.len = 0;
    }
    r.len += len;
}

/// One viewer's tick: the records that go out (`sc.runs`), who enters and who leaves. `me_k` is the viewer's grid index,
/// `since` the tick of its last full scan before this one. Every FAR_EVERY-th tick (`full`) the whole AOI circle is
/// scanned: everyone in it gets a record, newcomers enter, and whoever is outside it leaves. Other ticks only the NEAR
/// circle is scanned; anyone found there was within AOI at the last full scan and so is in view already, unless their
/// slot jumped after it (see world::JUMP). Rows are filtered without branches on distance, which would mispredict at
/// every circle edge.
///
/// In view after a full scan means within AOI by the same f32 test, so whether someone was in view at the last full
/// scan is that test on where both stood then: the viewer's spot is `at`, everyone else's is in world::Hist (in grid
/// order FAR_EVERY ticks back, else by slot). Cells wholly inside AOI less the viewer's move and the most anyone moved
/// since were in view then and are now, so they go out as whole runs. Whoever jumped, appeared or died since is looked
/// up one by one; `ne` holds [slot, id] of whoever entered on near ticks since the last full scan. `me_s`: the
/// viewer's slot.
#[allow(clippy::too_many_arguments)]
pub fn build_geo(w: &World, vx: f32, vy: f32, me_k: usize, me_s: usize, full: bool, since: u32, tick: u32, at: &mut (f32, f32), ne: &mut Vec<[u32; 2]>, sc: &mut Scratch) {
    sc.runs.clear();
    sc.enters.clear();
    sc.leaves.clear();
    let (gid, gslot, gjump, gpos) = unsafe { (w.gid.slice(), w.gslot.slice(), w.gjump.slice(), w.gpos.slice()) };
    let (gx, gy) = unsafe { (w.gx.slice(), w.gy.slice()) };
    let h = &w.hist;
    let slots = w.slots();
    let simd = *SIMD;
    let mut nm = NearMarks::new(sc, slots);
    let mut run = Runs { start: 0, len: 0 };
    let mut n = 0usize;
    let a2 = AOI * AOI;
    if full && since == u32::MAX {
        rows(w, vx, vy, AOI, |a, b, lim| {
            for k in a..b {
                let x = gx[k];
                if x > lim {
                    break;
                }
                let (dx, dy) = (x - vx, gy[k] - vy);
                if dx * dx + dy * dy <= a2 && k != me_k {
                    run.add(&mut sc.runs, k as u32);
                    n += 1;
                    sc.enters.push(k as u32);
                }
            }
        });
    } else if full {
        let d = tick.wrapping_sub(since);
        let back = since as usize % RING;
        let in_grid = d == FAR_EVERY;
        let (hgx, hgy) = unsafe { (h.gx.slice(), h.gy.slice()) };
        let (rx, ry) = unsafe { (&h.rx.slice()[back * slots..(back + 1) * slots], &h.ry.slice()[back * slots..(back + 1) * slots]) };
        let mut moved = 0f32;
        for j in since + 1..=tick {
            moved += unsafe { h.moved.get(j as usize % RING) };
        }
        let (px, py) = *at;
        let dv = ((vx - px) * (vx - px) + (vy - py) * (vy - py)).sqrt();
        let outer = AOI + dv + moved + 1.0;
        let inner = AOI - dv - moved - 1.0;
        let ne_now: &[[u32; 2]] = ne;
        let (rec, evl) = (&mut sc.cand, &mut sc.evl);
        // one stretch of a row: records and events (in view now and then differ, or jumped) gathered without branches,
        // then each event on its own
        let mut stretch = |lo: usize, hi: usize, lim: f32, run: &mut Runs, n: &mut usize, nm: &mut NearMarks, runs: &mut Vec<[u32; 2]>, enters: &mut Vec<u32>, leaves: &mut Vec<u32>| {
            if hi <= lo {
                return;
            }
            rec.clear();
            rec.reserve(hi - lo);
            evl.clear();
            evl.reserve(hi - lo);
            let (ro, eo) = (rec.as_mut_ptr(), evl.as_mut_ptr());
            let (mut c, mut e) = (0usize, 0usize);
            macro_rules! pass {
                ($then:expr) => {
                    for k in lo..hi {
                        let x = unsafe { *gx.get_unchecked(k) };
                        if x > lim {
                            break;
                        }
                        let (dx, dy) = (x - vx, unsafe { *gy.get_unchecked(k) } - vy);
                        let now = dx * dx + dy * dy <= a2;
                        let (qx, qy) = $then(k);
                        let (ex, ey) = (qx - px, qy - py);
                        let was = ex * ex + ey * ey <= a2;
                        let ok = k != me_k;
                        unsafe {
                            *ro.add(c) = k as u32;
                            *eo.add(e) = k as u32;
                        }
                        c += (now & ok) as usize;
                        e += (((now != was) | (unsafe { *gjump.get_unchecked(k) } > since)) & ok) as usize;
                    }
                };
            }
            if in_grid && simd {
                #[cfg(target_arch = "x86_64")]
                {
                    (c, e) = unsafe { geo_avx512(gx, gy, hgx, hgy, gjump, lo, hi, (vx, vy), (px, py), a2, lim, since, me_k, ro, eo) };
                }
            } else if in_grid {
                pass!(|k: usize| unsafe { (*hgx.get_unchecked(k), *hgy.get_unchecked(k)) });
            } else {
                pass!(|k: usize| unsafe {
                    let s = *gslot.get_unchecked(k) as usize;
                    (*rx.get_unchecked(s), *ry.get_unchecked(s))
                });
            }
            for i in 0..c {
                run.add(runs, unsafe { *ro.add(i) });
            }
            *n += c;
            for i in 0..e {
                let k = unsafe { *eo.add(i) } as usize;
                let (dx, dy) = (gx[k] - vx, gy[k] - vy);
                let now = dx * dx + dy * dy <= a2;
                if gjump[k] > since {
                    if now && !geo_member(w, ne_now, nm, (px, py), since, gslot[k] as usize, gid[k]) {
                        enters.push(k as u32);
                    }
                } else if now {
                    enters.push(k as u32);
                } else {
                    leaves.push(gid[k]);
                }
            }
        };
        let start = unsafe { w.cell_start.slice() };
        let r = outer;
        for row in cell_idx(vy - r)..=cell_idx(vy + r) {
            let top = row as f32 * CELL;
            let bot = top + CELL;
            let dy = if vy < top { top - vy } else if vy > bot { vy - bot } else { 0.0 };
            if dy > r {
                continue;
            }
            let hw = (r * r - dy * dy).sqrt() + 0.01;
            let (c0, c1) = (cell_idx(vx - hw), cell_idx(vx + hw));
            let (a, b) = (start[row * GRID + c0] as usize, start[row * GRID + c1 + 1] as usize);
            let lim = vx + hw + 2.5 * X_STEP;
            let far = (vy - top).abs().max((bot - vy).abs());
            let (mut ia, mut ib) = (a, a);
            if inner > 0.0 && far < inner {
                let hi = (inner * inner - far * far).sqrt();
                let lo_c = ((vx - hi) / CELL).ceil().max(0.0) as usize;
                let hi_c = ((vx + hi) / CELL).floor() as usize;
                if lo_c < hi_c {
                    let (i0, i1) = (lo_c.max(c0), (hi_c - 1).min(c1));
                    if i0 <= i1 {
                        (ia, ib) = (start[row * GRID + i0] as usize, start[row * GRID + i1 + 1] as usize);
                    }
                }
            }
            stretch(a, ia, f32::INFINITY, &mut run, &mut n, &mut nm, &mut sc.runs, &mut sc.enters, &mut sc.leaves);
            // wholly inside the inner circle: in view now and then, but for the viewer and whoever jumped since
            let mut from = ia;
            for k in ia..ib {
                if unsafe { *gjump.get_unchecked(k) } > since || k == me_k {
                    add_range(&mut run, &mut sc.runs, from as u32, (k - from) as u32);
                    n += k - from;
                    from = k + 1;
                    if k != me_k {
                        if !geo_member(w, ne_now, &mut nm, (px, py), since, gslot[k] as usize, gid[k]) {
                            sc.enters.push(k as u32);
                        }
                        run.add(&mut sc.runs, k as u32);
                        n += 1;
                    }
                }
            }
            add_range(&mut run, &mut sc.runs, from as u32, (ib.max(from) - from) as u32);
            n += ib.max(from) - from;
            stretch(ib, b, lim, &mut run, &mut n, &mut nm, &mut sc.runs, &mut sc.enters, &mut sc.leaves);
        }
        // whoever was in view and jumped, changed hands or died since: still in the circle (the scan saw them) or gone
        let live = start[GRID * GRID] as usize;
        let in_now = |s: usize, id: u32| -> bool {
            let k = gpos[s] as usize;
            if k >= live || gid[k] != id || gslot[k] as usize != s {
                return false;
            }
            let (dx, dy) = (gx[k] - vx, gy[k] - vy);
            dx * dx + dy * dy <= a2
        };
        let (events, n_events, ev) = unsafe { (h.events.slice(), h.n_events.slice(), h.ev.slice()) };
        let (rid, rxa, rya) = unsafe { (h.rid.slice(), h.rx.slice(), h.ry.slice()) };
        for j in since + 1..=tick {
            let t = j as usize % RING;
            for &s in &events[t * slots..t * slots + n_events[t] as usize] {
                let s = s as usize;
                if ev[s] != j || s == me_s {
                    continue;
                }
                let id = rid[back * slots + s];
                if id == 0 {
                    continue;
                }
                let (dx, dy) = (rxa[back * slots + s] - px, rya[back * slots + s] - py);
                if dx * dx + dy * dy <= a2 && !in_now(s, id) {
                    sc.leaves.push(id);
                }
            }
        }
        for &[s, id] in ne.iter() {
            if !in_now(s as usize, id) {
                sc.leaves.push(id);
            }
        }
    } else {
        let at = *at;
        let cand = &mut sc.cand;
        rows_in(w, vx, vy, NEAR, |a, ia, ib, b, lim| {
            let mut r = run;
            let edge = |cand: &mut Vec<u32>, lo: usize, hi: usize, stop: bool| {
                cand.clear();
                cand.reserve(hi - lo);
                let out = cand.as_mut_ptr();
                let mut c = 0;
                if simd {
                    c = edge_simd(gx, gy, lo, hi, vx, vy, NEAR * NEAR, if stop { lim } else { f32::INFINITY }, me_k, out);
                } else {
                    for k in lo..hi {
                        let x = unsafe { *gx.get_unchecked(k) };
                        if stop && x > lim {
                            break;
                        }
                        let (dx, dy) = (x - vx, unsafe { *gy.get_unchecked(k) } - vy);
                        unsafe { *out.add(c) = k as u32 };
                        c += ((dx * dx + dy * dy <= NEAR * NEAR) & (k != me_k)) as usize;
                    }
                }
                unsafe { cand.set_len(c) };
            };
            let look = |k: usize, enters: &mut Vec<u32>, ne: &mut Vec<[u32; 2]>, nm: &mut NearMarks| {
                let (s, id) = (gslot[k] as usize, gid[k]);
                if !geo_member(w, ne, nm, at, since, s, id) {
                    ne.push([s as u32, id]);
                    nm.add(s, id);
                    enters.push(k as u32);
                }
            };
            edge(cand, a, ia, false);
            for &k in cand.iter() {
                r.add(&mut sc.runs, k);
                if unsafe { *gjump.get_unchecked(k as usize) } > since {
                    look(k as usize, &mut sc.enters, ne, &mut nm);
                }
            }
            n += cand.len();
            for k in ia..ib {
                if k != me_k {
                    r.add(&mut sc.runs, k as u32);
                    n += 1;
                    if unsafe { *gjump.get_unchecked(k) } > since {
                        look(k, &mut sc.enters, ne, &mut nm);
                    }
                }
            }
            edge(cand, ib, b, true);
            for &k in cand.iter() {
                r.add(&mut sc.runs, k);
                if unsafe { *gjump.get_unchecked(k as usize) } > since {
                    look(k as usize, &mut sc.enters, ne, &mut nm);
                }
            }
            n += cand.len();
            run = r;
        });
    }
    if full {
        *at = (vx, vy);
        ne.clear();
    }
    sc.runs.push([run.start, run.len]);
    sc.n = n;
}

/// Calls `f(grid index, squared distance)` for everyone in the cells that a
/// circle of radius `r` around the viewer touches, row by row, each row only
/// as wide as the circle is at that row's nearest edge.
#[inline]
fn rows(w: &World, vx: f32, vy: f32, r: f32, mut f: impl FnMut(usize, usize, f32)) {
    let start = unsafe { w.cell_start.slice() };
    for row in cell_idx(vy - r)..=cell_idx(vy + r) {
        let top = row as f32 * CELL;
        let bot = top + CELL;
        let dy = if vy < top { top - vy } else if vy > bot { vy - bot } else { 0.0 };
        if dy > r {
            continue;
        }
        let hw = (r * r - dy * dy).sqrt() + 0.01;
        let (c0, c1) = (cell_idx(vx - hw), cell_idx(vx + hw));
        f(start[row * GRID + c0] as usize, start[row * GRID + c1 + 1] as usize, vx + hw + 2.5 * X_STEP);
    }
}

/// `rows`, plus for each row the grid range `ia..ib` (inside `a..b`) of the cells that lie wholly inside the circle,
/// where no distance test is needed.
#[inline]
fn rows_in(w: &World, vx: f32, vy: f32, r: f32, mut f: impl FnMut(usize, usize, usize, usize, f32)) {
    let start = unsafe { w.cell_start.slice() };
    for row in cell_idx(vy - r)..=cell_idx(vy + r) {
        let top = row as f32 * CELL;
        let bot = top + CELL;
        let dy = if vy < top { top - vy } else if vy > bot { vy - bot } else { 0.0 };
        if dy > r {
            continue;
        }
        let hw = (r * r - dy * dy).sqrt() + 0.01;
        let (c0, c1) = (cell_idx(vx - hw), cell_idx(vx + hw));
        let (a, b) = (start[row * GRID + c0] as usize, start[row * GRID + c1 + 1] as usize);
        let far = (vy - top).abs().max((bot - vy).abs());
        let (mut ia, mut ib) = (a, a);
        if far < r {
            let hi = (r * r - far * far).sqrt();
            let lo_c = ((vx - hi) / CELL).ceil().max(0.0) as usize;
            let hi_c = ((vx + hi) / CELL).floor() as usize;
            if lo_c < hi_c {
                let (i0, i1) = (lo_c.max(c0), (hi_c - 1).min(c1));
                if i0 <= i1 {
                    (ia, ib) = (start[row * GRID + i0] as usize, start[row * GRID + i1 + 1] as usize);
                }
            }
        }
        f(a, ia, ib, b, vx + hw + 2.5 * X_STEP);
    }
}

#[inline]
pub fn scan(w: &World, vx: f32, vy: f32, r: f32, mut f: impl FnMut(usize, f32)) {
    let (gx, gy) = unsafe { (w.gx.slice(), w.gy.slice()) };
    rows(w, vx, vy, r, |a, b, lim| {
        for k in a..b {
            if gx[k] > lim {
                break;
            }
            let dx = gx[k] - vx;
            let dy = gy[k] - vy;
            f(k, dx * dx + dy * dy);
        }
    });
}
