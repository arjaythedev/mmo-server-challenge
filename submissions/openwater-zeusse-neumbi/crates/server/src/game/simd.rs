//! Phase 2.6 perimeter distance kernels: non-FMA AVX2 (8-wide) /
//! AVX-512F (16-wide) squared-distance masks for the `PARTIAL_PERIMETER`
//! and `LEAVE_ONLY` (LEAVE_RING) cell scans in `cells.rs`.
//!
//! Bit-exactness contract: lanes compute `dx = x - cx` (sub), `dx*dx`
//! (mul), `dy*dy` (mul), sum (add), then `<= r2` — strictly no FMA
//! (`_mm256_fmadd_ps` / `_mm512_fmadd_ps` are never used), so IEEE-754
//! rounding matches scalar `dx*dx + dy*dy <= r2` lane-for-lane,
//! including exact-boundary (`== r2` → in) and NaN (→ out) cases.
//! `prev` masks additionally AND the `prev4_id == gid` equality.
//!
//! Dispatch is runtime (`is_x86_feature_detected!`, cached in a
//! `OnceLock`) and defaults to AVX2 on x86_64 even when AVX-512F is
//! present, avoiding 512-bit ZMM frequency downclocking that slows
//! kernel `sendmmsg`/softirq on the same core. Override with
//! `TIDE_SIMD=avx512|avx2|scalar` (case-insensitive, trimmed).
//! Any target builds and runs cleanly with an exact scalar fallback.
//! Callers only take the vector path when `level() > 0` and at least
//! one full vector remains in the cell.

use super::history::in_disc;
use super::types::{FanCtx, Player, View};
use std::sync::OnceLock;

/// SIMD level: 0 = scalar only, 1 = AVX2 (8 lanes), 2 = AVX-512F (16).
/// Defaults to AVX2 on x86_64 even when AVX-512F is available; set
/// `TIDE_SIMD=avx512|avx2|scalar` to override (case-insensitive, trimmed).
pub(super) fn level() -> u8 {
    static L: OnceLock<u8> = OnceLock::new();
    *L.get_or_init(detect)
}

/// Detect host ISA and resolve the effective level, honoring `TIDE_SIMD`.
fn detect() -> u8 {
    #[cfg(target_arch = "x86_64")]
    let (has_avx2, has_avx512f) = (
        std::is_x86_feature_detected!("avx2"),
        std::is_x86_feature_detected!("avx512f"),
    );
    #[cfg(not(target_arch = "x86_64"))]
    let (has_avx2, has_avx512f) = (false, false);
    resolve_level(std::env::var("TIDE_SIMD").ok().as_deref(), has_avx2, has_avx512f)
}

/// Pure level resolution: default is AVX2 when available (even if
/// AVX-512F is too), else scalar. `avx512` requests AVX-512F with
/// AVX2/scalar fallback; `avx2`/`scalar` constrain downward. Unknown
/// or unset values use the default.
pub(super) fn resolve_level(env: Option<&str>, has_avx2: bool, has_avx512f: bool) -> u8 {
    let default = if has_avx2 { 1 } else { 0 };
    match env.map(str::trim).map(str::to_ascii_lowercase).as_deref() {
        Some("avx512") => {
            if has_avx512f {
                2
            } else if has_avx2 {
                1
            } else {
                0
            }
        }
        Some("avx2") => {
            if has_avx2 {
                1
            } else {
                0
            }
        }
        Some("scalar") => 0,
        _ => default,
    }
}

fn min_len(lens: &[usize]) -> usize {
    lens.iter().copied().min().unwrap_or(0)
}

/// Scalar fallback for `masks_both` over up to 8 lanes.
fn masks_scalar(px: &[f32], py: &[f32], p4x: &[f32], p4y: &[f32], p4id: &[u32], gid: &[u32], vx: f32, vy: f32, pvx: f32, pvy: f32, r2: f32) -> (usize, u32, u32) {
    let n = min_len(&[px.len(), py.len(), p4x.len(), p4y.len(), p4id.len(), gid.len()]).min(8);
    let (mut mn, mut mp) = (0u32, 0u32);
    for i in 0..n {
        if in_disc(px[i], py[i], vx, vy, r2) {
            mn |= 1 << i;
        }
        if p4id[i] == gid[i] && in_disc(p4x[i], p4y[i], pvx, pvy, r2) {
            mp |= 1 << i;
        }
    }
    (n, mn, mp)
}

/// Scalar fallback for `mask_prev` over up to 8 lanes.
fn mask_prev_scalar(p4x: &[f32], p4y: &[f32], p4id: &[u32], gid: &[u32], pvx: f32, pvy: f32, r2: f32) -> (usize, u32) {
    let n = min_len(&[p4x.len(), p4y.len(), p4id.len(), gid.len()]).min(8);
    let mut mp = 0u32;
    for i in 0..n {
        if p4id[i] == gid[i] && in_disc(p4x[i], p4y[i], pvx, pvy, r2) {
            mp |= 1 << i;
        }
    }
    (n, mp)
}

/// First-lane masks `(n, now_mask, prev_mask)` for the leading lanes
/// of the given equal-length slices (`16` on AVX-512F, `8` on AVX2,
/// `<=8` scalar). Retained as the differential-test reference (prod
/// scans use the hoisted `for_each_*` loops); includes the id test.
#[allow(dead_code)]
pub(super) fn masks_both(
    px: &[f32],
    py: &[f32],
    p4x: &[f32],
    p4y: &[f32],
    p4id: &[u32],
    gid: &[u32],
    vx: f32,
    vy: f32,
    pvx: f32,
    pvy: f32,
    r2: f32,
) -> (usize, u32, u32) {
    #[cfg(target_arch = "x86_64")]
    {
        // AVX2 serves 8..16-lane tails on AVX-512 hosts too.
        if level() == 2 && px.len() >= 16 {
            let (a, b) = unsafe { masks_avx512(px, py, p4x, p4y, p4id, gid, vx, vy, pvx, pvy, r2) };
            return (16, a, b);
        }
        if level() >= 1 && px.len() >= 8 {
            let (a, b) = unsafe { masks_avx2(px, py, p4x, p4y, p4id, gid, vx, vy, pvx, pvy, r2) };
            return (8, a, b);
        }
    }
    masks_scalar(px, py, p4x, p4y, p4id, gid, vx, vy, pvx, pvy, r2)
}

/// Prev-only mask `(n, prev_mask)` for LEAVE_RING cells (same lane
/// count and bit-exactness contract as `masks_both`).
#[allow(dead_code)]
pub(super) fn mask_prev(p4x: &[f32], p4y: &[f32], p4id: &[u32], gid: &[u32], pvx: f32, pvy: f32, r2: f32) -> (usize, u32) {
    #[cfg(target_arch = "x86_64")]
    {
        if level() == 2 && p4x.len() >= 16 {
            return (16, unsafe { mask_prev_avx512(p4x, p4y, p4id, gid, pvx, pvy, r2) });
        }
        if level() >= 1 && p4x.len() >= 8 {
            return (8, unsafe { mask_prev_avx2(p4x, p4y, p4id, gid, pvx, pvy, r2) });
        }
    }
    mask_prev_scalar(p4x, p4y, p4id, gid, pvx, pvy, r2)
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2")]
unsafe fn masks_avx2(px: &[f32], py: &[f32], p4x: &[f32], p4y: &[f32], p4id: &[u32], gid: &[u32], vx: f32, vy: f32, pvx: f32, pvy: f32, r2: f32) -> (u32, u32) {
    use std::arch::x86_64::*;
    // SAFETY (caller + dispatch): target has AVX2; slices have >= 8 lanes.
    unsafe {
        let disc = |x: &[f32], y: &[f32], cx: f32, cy: f32| {
            let dx = _mm256_sub_ps(_mm256_loadu_ps(x.as_ptr()), _mm256_set1_ps(cx));
            let dy = _mm256_sub_ps(_mm256_loadu_ps(y.as_ptr()), _mm256_set1_ps(cy));
            let d2 = _mm256_add_ps(_mm256_mul_ps(dx, dx), _mm256_mul_ps(dy, dy));
            _mm256_movemask_ps(_mm256_cmp_ps(d2, _mm256_set1_ps(r2), _CMP_LE_OQ)) as u32
        };
        let now = disc(px, py, vx, vy);
        let mut prev = disc(p4x, p4y, pvx, pvy);
        let eq = _mm256_cmpeq_epi32(_mm256_loadu_si256(p4id.as_ptr() as *const __m256i), _mm256_loadu_si256(gid.as_ptr() as *const __m256i));
        prev &= _mm256_movemask_ps(_mm256_castsi256_ps(eq)) as u32;
        (now, prev)
    }
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2")]
unsafe fn mask_prev_avx2(p4x: &[f32], p4y: &[f32], p4id: &[u32], gid: &[u32], pvx: f32, pvy: f32, r2: f32) -> u32 {
    use std::arch::x86_64::*;
    // SAFETY (caller + dispatch): target has AVX2; slices have >= 8 lanes.
    unsafe {
        let dx = _mm256_sub_ps(_mm256_loadu_ps(p4x.as_ptr()), _mm256_set1_ps(pvx));
        let dy = _mm256_sub_ps(_mm256_loadu_ps(p4y.as_ptr()), _mm256_set1_ps(pvy));
        let d2 = _mm256_add_ps(_mm256_mul_ps(dx, dx), _mm256_mul_ps(dy, dy));
        let mut prev = _mm256_movemask_ps(_mm256_cmp_ps(d2, _mm256_set1_ps(r2), _CMP_LE_OQ)) as u32;
        let eq = _mm256_cmpeq_epi32(_mm256_loadu_si256(p4id.as_ptr() as *const __m256i), _mm256_loadu_si256(gid.as_ptr() as *const __m256i));
        prev &= _mm256_movemask_ps(_mm256_castsi256_ps(eq)) as u32;
        prev
    }
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx512f")]
unsafe fn masks_avx512(px: &[f32], py: &[f32], p4x: &[f32], p4y: &[f32], p4id: &[u32], gid: &[u32], vx: f32, vy: f32, pvx: f32, pvy: f32, r2: f32) -> (u32, u32) {
    use std::arch::x86_64::*;
    // SAFETY (caller + dispatch): target has AVX512F; slices have >= 16 lanes.
    unsafe {
        let disc = |x: &[f32], y: &[f32], cx: f32, cy: f32| -> u32 {
            let dx = _mm512_sub_ps(_mm512_loadu_ps(x.as_ptr()), _mm512_set1_ps(cx));
            let dy = _mm512_sub_ps(_mm512_loadu_ps(y.as_ptr()), _mm512_set1_ps(cy));
            let d2 = _mm512_add_ps(_mm512_mul_ps(dx, dx), _mm512_mul_ps(dy, dy));
            _mm512_cmp_ps_mask(d2, _mm512_set1_ps(r2), _CMP_LE_OQ) as u32
        };
        let now = disc(px, py, vx, vy);
        let mut prev = disc(p4x, p4y, pvx, pvy);
        let eq = _mm512_cmpeq_epi32_mask(_mm512_loadu_si512(p4id.as_ptr() as *const _), _mm512_loadu_si512(gid.as_ptr() as *const _));
        prev &= eq as u32;
        (now, prev)
    }
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx512f")]
unsafe fn mask_prev_avx512(p4x: &[f32], p4y: &[f32], p4id: &[u32], gid: &[u32], pvx: f32, pvy: f32, r2: f32) -> u32 {
    use std::arch::x86_64::*;
    // SAFETY (caller + dispatch): target has AVX512F; slices have >= 16 lanes.
    unsafe {
        let dx = _mm512_sub_ps(_mm512_loadu_ps(p4x.as_ptr()), _mm512_set1_ps(pvx));
        let dy = _mm512_sub_ps(_mm512_loadu_ps(p4y.as_ptr()), _mm512_set1_ps(pvy));
        let d2 = _mm512_add_ps(_mm512_mul_ps(dx, dx), _mm512_mul_ps(dy, dy));
        let mut prev = _mm512_cmp_ps_mask(d2, _mm512_set1_ps(r2), _CMP_LE_OQ) as u32;
        let eq = _mm512_cmpeq_epi32_mask(_mm512_loadu_si512(p4id.as_ptr() as *const _), _mm512_loadu_si512(gid.as_ptr() as *const _));
        prev &= eq as u32;
        prev
    }
}
/// Hoisted single-disc scan (`level()`+broadcasts once/slice; AVX-512 hosts run the AVX2 loop): `f(off,len,mask)`/chunk.
pub(super) fn for_each_disc_mask<F: FnMut(usize, usize, u32)>(px: &[f32], py: &[f32], cx: f32, cy: f32, r2: f32, mut f: F) {
    let n = px.len().min(py.len());
    #[cfg(target_arch = "x86_64")]
    {
        if level() >= 1 && n >= 8 { unsafe { disc_avx2(&px[..n], &py[..n], cx, cy, r2, &mut f) }; return; }
    }
    let mut i = 0usize;
    while i < n { let k = (n - i).min(8); let mut m = 0u32; for j in 0..k { if in_disc(px[i + j], py[i + j], cx, cy, r2) { m |= 1 << j; } } f(i, k, m); i += k; }
}
#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2,popcnt")]
unsafe fn disc_avx2<F: FnMut(usize, usize, u32)>(px: &[f32], py: &[f32], cx: f32, cy: f32, r2: f32, f: &mut F) {
    use std::arch::x86_64::*;
    // SAFETY (caller + dispatch): AVX2 present; equal slices, >= 8 lanes.
    unsafe {
        let (bcx, bcy, br2) = (_mm256_set1_ps(cx), _mm256_set1_ps(cy), _mm256_set1_ps(r2)); let n = px.len().min(py.len()); let mut i = 0usize;
        while i + 8 <= n {
            let dx = _mm256_sub_ps(_mm256_loadu_ps(px.as_ptr().add(i)), bcx); let dy = _mm256_sub_ps(_mm256_loadu_ps(py.as_ptr().add(i)), bcy);
            let d2 = _mm256_add_ps(_mm256_mul_ps(dx, dx), _mm256_mul_ps(dy, dy)); f(i, 8, _mm256_movemask_ps(_mm256_cmp_ps(d2, br2, _CMP_LE_OQ)) as u32); i += 8;
        }
        if i < n { let mut m = 0u32; for j in 0..n - i { if in_disc(px[i + j], py[i + j], cx, cy, r2) { m |= 1 << j; } } f(i, n - i, m); }
    }
}
/// Hoisted both-disc scan: `f(off, len, now, prev)`/chunk; ZERO `prev4_id`/`gid` loads (fresh `+INF` never in-disc).
pub(super) fn for_each_both_mask<F: FnMut(usize, usize, u32, u32)>(px: &[f32], py: &[f32], p4x: &[f32], p4y: &[f32], vx: f32, vy: f32, pvx: f32, pvy: f32, r2: f32, mut f: F) {
    let n = px.len().min(py.len()).min(p4x.len()).min(p4y.len());
    #[cfg(target_arch = "x86_64")]
    {
        if level() >= 1 && n >= 8 { unsafe { both_mask_avx2(&px[..n], &py[..n], &p4x[..n], &p4y[..n], vx, vy, pvx, pvy, r2, &mut f) }; return; }
    }
    let mut i = 0usize;
    while i < n { let k = (n - i).min(8); let (mut mn, mut mp) = (0u32, 0u32); for j in 0..k { if in_disc(px[i + j], py[i + j], vx, vy, r2) { mn |= 1 << j; } if in_disc(p4x[i + j], p4y[i + j], pvx, pvy, r2) { mp |= 1 << j; } } f(i, k, mn, mp); i += k; }
}
#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2,popcnt")]
unsafe fn both_mask_avx2<F: FnMut(usize, usize, u32, u32)>(px: &[f32], py: &[f32], p4x: &[f32], p4y: &[f32], vx: f32, vy: f32, pvx: f32, pvy: f32, r2: f32, f: &mut F) {
    use std::arch::x86_64::*;
    // SAFETY (caller + dispatch): AVX2 present; equal slices, >= 8 lanes.
    unsafe {
        let (bx, by, bpx, bpy, br2) = (_mm256_set1_ps(vx), _mm256_set1_ps(vy), _mm256_set1_ps(pvx), _mm256_set1_ps(pvy), _mm256_set1_ps(r2));
        let disc = |x: &[f32], y: &[f32], i: usize, bcx: __m256, bcy: __m256| { let dx = _mm256_sub_ps(_mm256_loadu_ps(x.as_ptr().add(i)), bcx); let dy = _mm256_sub_ps(_mm256_loadu_ps(y.as_ptr().add(i)), bcy);
            _mm256_movemask_ps(_mm256_cmp_ps(_mm256_add_ps(_mm256_mul_ps(dx, dx), _mm256_mul_ps(dy, dy)), br2, _CMP_LE_OQ)) as u32 };
        let n = px.len().min(py.len()).min(p4x.len()).min(p4y.len()); let mut i = 0usize;
        while i + 8 <= n { f(i, 8, disc(px, py, i, bx, by), disc(p4x, p4y, i, bpx, bpy)); i += 8; }
        if i < n { let k = n - i; let (mut mn, mut mp) = (0u32, 0u32); for j in 0..k { if in_disc(px[i + j], py[i + j], vx, vy, r2) { mn |= 1 << j; } if in_disc(p4x[i + j], p4y[i + j], pvx, pvy, r2) { mp |= 1 << j; } } f(i, k, mn, mp); }
    }
}
pub(super) const PAD: usize = 16;
#[derive(Default)] pub struct List { pub(super) v: Vec<u32>, pub(super) n: usize }
impl List {
    #[inline] pub fn clear(&mut self) { self.n = 0; }
    #[inline] fn room(&mut self, n: usize) { if self.v.len() < self.n + n { self.v.resize((self.n + n) * 2 + 256, 0); } }
    #[inline] pub fn push(&mut self, x: u32) { self.room(1); self.v[self.n] = x; self.n += 1; }
    #[inline] pub fn all(&self) -> &[u32] { &self.v[..self.n] }
    #[inline] pub fn remove(&mut self, x: u32) { if let Some(b) = self.all().chunks(32).position(|b| b.iter().fold(false, |f, y| f | (*y == x))) { if let Some(i) = self.all()[b * 32..].iter().position(|y| *y == x) { self.n -= 1; self.v[b * 32 + i] = self.v[self.n]; } } }
}
pub(super) type Points<'a> = (&'a [f32], &'a [f32]); pub(super) type Circle = ((f32, f32), f32);
#[inline] fn covers(p: Points, b: usize) -> bool { b + PAD <= p.0.len() && b + PAD <= p.1.len() }
#[inline] fn upto(k: usize, b: usize) -> u16 { if b - k >= 16 { u16::MAX } else { (1 << (b - k)) - 1 } }
static BITS: [[u32; 8]; 256] = { let (mut t, mut m) = ([[0u32; 8]; 256], 0); while m < 256 { let (mut i, mut n) = (0, 0); while i < 8 { if m >> i & 1 != 0 { t[m][n] = i; n += 1; } i += 1; } m += 1; } t };
#[inline] fn append(out: &mut List, k: usize, m: u16) {
    for (k, m) in [(k as u32, m & 255), (k as u32 + 8, m >> 8)] { for (d, i) in out.v[out.n..out.n + 8].iter_mut().zip(&BITS[m as usize]) { *d = k + i; } out.n += m.count_ones() as usize; }
}
#[inline] fn block(p: Points, k: usize, c: Circle) -> u16 { let mut m = 0u16; for i in 0..16 { if in_disc(p.0[k + i], p.1[k + i], c.0 .0, c.0 .1, c.1) { m |= 1 << i; } } m }
#[inline] pub(super) fn hits(p: Points, a: usize, b: usize, c: Circle, out: &mut List) { only(p, a, b, c, true, out) }
#[inline] pub(super) fn only(p: Points, a: usize, b: usize, c: Circle, want: bool, out: &mut List) {
    if a >= b { return; } assert!(covers(p, b)); out.room(b - a + PAD); let flip = if want { 0 } else { u16::MAX };
    #[cfg(target_arch = "x86_64")] if level() >= 1 { assert!(out.n + (b - a) + PAD <= out.v.len()); out.n += unsafe { only_avx2(p, a, b, c, flip, out.v.as_mut_ptr().add(out.n)) }; return; }
    for k in (a..b).step_by(16) { append(out, k, (block(p, k, c) ^ flip) & upto(k, b)); }
}
#[inline] #[allow(clippy::too_many_arguments)] pub(super) fn both(now: Points, was: Points, a: usize, b: usize, c: Circle, d: Circle, here: &mut List, enters: &mut List, leaves: &mut List) {
    if a >= b { return; } assert!(covers(now, b) && covers(was, b)); let need = b - a + PAD; here.room(need); enters.room(need); leaves.room(need);
    #[cfg(target_arch = "x86_64")] if level() >= 1 {
        assert!(here.n + need <= here.v.len() && enters.n + need <= enters.v.len() && leaves.n + need <= leaves.v.len());
        let n = unsafe { both_avx2(now, was, a, b, c, d, [here.v.as_mut_ptr().add(here.n), enters.v.as_mut_ptr().add(enters.n), leaves.v.as_mut_ptr().add(leaves.n)]) };
        here.n += n[0]; enters.n += n[1]; leaves.n += n[2]; return;
    }
    for k in (a..b).step_by(16) { let (n, w, live) = (block(now, k, c), block(was, k, d), upto(k, b)); append(here, k, n & live); append(enters, k, n & !w & live); append(leaves, k, w & !n & live); }
}
#[cfg(target_arch = "x86_64")] #[target_feature(enable = "avx2")] #[inline] unsafe fn put8(out: *mut u32, k: usize, m: u8) {
    use std::arch::x86_64::*; let i = _mm256_loadu_si256(BITS[m as usize].as_ptr() as *const _);
    _mm256_storeu_si256(out as *mut _, _mm256_add_epi32(_mm256_set1_epi32(k as i32), i));
}
#[cfg(target_arch = "x86_64")] #[target_feature(enable = "avx2,popcnt")] unsafe fn only_avx2(p: Points, a: usize, b: usize, c: Circle, flip: u16, out: *mut u32) -> usize {
    let ((x, y), (mut k, mut n)) = ((p.0.as_ptr(), p.1.as_ptr()), (a, 0));
    while k < b { let m = (in8(x.add(k), y.add(k), c) ^ flip as u8) & upto(k, b) as u8; put8(out.add(n), k, m); n += m.count_ones() as usize; k += 8; }
    n
}
#[cfg(target_arch = "x86_64")] #[target_feature(enable = "avx2,popcnt")] unsafe fn both_avx2(now: Points, was: Points, a: usize, b: usize, c: Circle, d: Circle, out: [*mut u32; 3]) -> [usize; 3] {
    let ((x, y, hx, hy), (mut k, mut n)) = ((now.0.as_ptr(), now.1.as_ptr(), was.0.as_ptr(), was.1.as_ptr()), (a, [0; 3]));
    while k < b { let live = upto(k, b) as u8; let (i, w) = (in8(x.add(k), y.add(k), c) & live, in8(hx.add(k), hy.add(k), d) & live); for (j, m) in [i, i & !w, w & !i].into_iter().enumerate() { put8(out[j].add(n[j]), k, m); n[j] += m.count_ones() as usize; } k += 8; }
    n
}
#[cfg(target_arch = "x86_64")] #[target_feature(enable = "avx2")] #[inline] unsafe fn in8(x: *const f32, y: *const f32, (c, r2): Circle) -> u8 {
    use std::arch::x86_64::*; let (dx, dy) = (_mm256_sub_ps(_mm256_loadu_ps(x), _mm256_set1_ps(c.0)), _mm256_sub_ps(_mm256_loadu_ps(y), _mm256_set1_ps(c.1)));
    _mm256_movemask_ps(_mm256_cmp_ps::<_CMP_LE_OQ>(_mm256_add_ps(_mm256_mul_ps(dx, dx), _mm256_mul_ps(dy, dy)), _mm256_set1_ps(r2))) as u8
}
/// 4-ahead viewer prefetch (Pass 2): warm v4 `views`/`players`/`xs`/`ys`, v2 `rel`; no-op off x86_64.
#[inline(always)]
pub(super) fn prefetch_viewer(viewers: &[u32], k: usize, end: usize, views_ptr: usize, players: &[Option<Player>], ctx: &FanCtx<'_>) {
    #[cfg(target_arch = "x86_64")]
    {
        use std::arch::x86_64::{_MM_HINT_T0, _mm_prefetch};
        // SAFETY: k+4/k+2 < end <= viewers.len() (caller invariant);
        // slot ids are valid (schedule invariant); `.get` guards arrays.
        unsafe {
            let pf = |p: *const u8| _mm_prefetch(p as *const i8, _MM_HINT_T0);
            if k + 4 < end { let v4 = viewers[k + 4] as usize;
                if ctx.alive.get(v4) == Some(&true) {
                    pf((views_ptr as *const View).add(v4) as *const u8);
                    if let Some(p) = players.get(v4) { pf(p as *const Option<Player> as *const u8); }
                    if let Some(x) = ctx.xs.get(v4) { pf(x as *const f32 as *const u8); } if let Some(y) = ctx.ys.get(v4) { pf(y as *const f32 as *const u8); }
                }
            }
            if k + 2 < end { let v2 = viewers[k + 2] as usize;
                if ctx.alive.get(v2) == Some(&true) { pf(std::ptr::addr_of!((*(views_ptr as *const View).add(v2)).rel) as *const u8); }
            }
        }
    }
    #[cfg(not(target_arch = "x86_64"))]
    { let _ = (viewers, k, end, views_ptr, players, ctx); }
}
