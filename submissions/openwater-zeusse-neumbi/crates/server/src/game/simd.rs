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
//! `OnceLock`) with an exact scalar fallback, so any target builds
//! and runs cleanly. Callers only take the vector path when
//! `level() > 0` and at least one full vector remains in the cell.

use super::history::in_disc;
use std::sync::OnceLock;

/// SIMD level: 0 = scalar only, 1 = AVX2 (8 lanes), 2 = AVX-512F (16).
pub(super) fn level() -> u8 {
    static L: OnceLock<u8> = OnceLock::new();
    *L.get_or_init(detect)
}

fn detect() -> u8 {
    #[cfg(target_arch = "x86_64")]
    {
        if std::is_x86_feature_detected!("avx512f") {
            return 2;
        }
        if std::is_x86_feature_detected!("avx2") {
            return 1;
        }
    }
    0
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
/// `<=8` scalar). `prev_mask` includes the `prev4_id == gid` test.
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

#[cfg(test)]
mod tests {
    use super::*;

    fn expected(px: &[f32], py: &[f32], p4x: &[f32], p4y: &[f32], p4id: &[u32], gid: &[u32], vx: f32, vy: f32, pvx: f32, pvy: f32, r2: f32, n: usize) -> (u32, u32) {
        let (mut mn, mut mp) = (0u32, 0u32);
        for i in 0..n {
            let dx = px[i] - vx;
            let dy = py[i] - vy;
            if dx * dx + dy * dy <= r2 {
                mn |= 1 << i;
            }
            let dx = p4x[i] - pvx;
            let dy = p4y[i] - pvy;
            if p4id[i] == gid[i] && dx * dx + dy * dy <= r2 {
                mp |= 1 << i;
            }
        }
        (mn, mp)
    }

    fn fixture() -> ([f32; 16], [f32; 16], [f32; 16], [f32; 16], [u32; 16], [u32; 16]) {
        let (vx, vy) = (1000.0f32, 2000.0f32);
        let (mut px, mut py, mut p4x, mut p4y) = ([0.0f32; 16], [0.0f32; 16], [0.0f32; 16], [0.0f32; 16]);
        let (mut p4id, mut gid) = ([0u32; 16], [0u32; 16]);
        for i in 0..16 {
            let dx = ((i * 37 % 301) as f32) - 150.0;
            let dy = ((i * 53 % 301) as f32) - 150.0;
            px[i] = vx + dx;
            py[i] = vy + dy;
            p4x[i] = vx + dy;
            p4y[i] = vy - dx;
            gid[i] = 100 + i as u32;
            p4id[i] = gid[i];
        }
        // lane 0: exact boundary now (150, 0) and prev inside
        px[0] = vx + 150.0;
        py[0] = vy;
        // lane 1: just outside now, prev exact-Zero distance but id mismatch
        px[1] = vx + 151.0;
        py[1] = vy;
        p4x[1] = vx;
        p4y[1] = vy;
        p4id[1] = gid[1] + 500;
        // lane 2: diagonal in (106,106); lane 3: diagonal out (107,107)
        px[2] = vx + 106.0;
        py[2] = vy + 106.0;
        px[3] = vx + 107.0;
        py[3] = vy + 107.0;
        // lane 4: NaN now; prev inside far corner (150,150 is out)
        px[4] = f32::NAN;
        p4x[4] = vx + 150.0;
        p4y[4] = vy + 150.0;
        // lane 5: center now, prev far out
        px[5] = vx;
        py[5] = vy;
        p4x[5] = vx + 900.0;
        p4y[5] = vy;
        (px, py, p4x, p4y, p4id, gid)
    }

    #[test]
    fn masks_bit_identical_to_scalar() {
        let (px, py, p4x, p4y, p4id, gid) = fixture();
        let (vx, vy, pvx, pvy, r2) = (1000.0f32, 2000.0f32, 1030.0f32, 1970.0f32, 150.0f32 * 150.0);
        let (n, mn, mp) = masks_both(&px, &py, &p4x, &p4y, &p4id, &gid, vx, vy, pvx, pvy, r2);
        assert!(matches!(level(), 0 | 1 | 2));
        assert!(n == 8 || n == 16, "vector chunk must be full-width, got n={n}");
        let (em_n, em_p) = expected(&px, &py, &p4x, &p4y, &p4id, &gid, vx, vy, pvx, pvy, r2, n);
        assert_eq!((mn, mp), (em_n, em_p), "dispatch masks diverge from scalar at n={n}");
        let (np, mp2) = mask_prev(&p4x, &p4y, &p4id, &gid, pvx, pvy, r2);
        assert_eq!(np, n);
        assert_eq!(mp2, em_p, "prev-only mask diverges from scalar");
        // Scalar fallback itself must agree on the first 8 lanes.
        let (ns, sn, sp) = masks_scalar(&px, &py, &p4x, &p4y, &p4id, &gid, vx, vy, pvx, pvy, r2);
        let (e8n, e8p) = expected(&px, &py, &p4x, &p4y, &p4id, &gid, vx, vy, pvx, pvy, r2, ns);
        assert_eq!((sn, sp), (e8n, e8p));
    }

    #[cfg(target_arch = "x86_64")]
    #[test]
    fn intrinsics_bit_identical_to_scalar() {
        let (px, py, p4x, p4y, p4id, gid) = fixture();
        let (vx, vy, pvx, pvy, r2) = (1000.0f32, 2000.0f32, 1030.0f32, 1970.0f32, 150.0f32 * 150.0);
        if std::is_x86_feature_detected!("avx2") {
            let (mn, mp) = unsafe { masks_avx2(&px, &py, &p4x, &p4y, &p4id, &gid, vx, vy, pvx, pvy, r2) };
            assert_eq!((mn, mp), expected(&px, &py, &p4x, &p4y, &p4id, &gid, vx, vy, pvx, pvy, r2, 8), "AVX2 masks diverge");
            let mp1 = unsafe { mask_prev_avx2(&p4x, &p4y, &p4id, &gid, pvx, pvy, r2) };
            assert_eq!(mp1, expected(&px, &py, &p4x, &p4y, &p4id, &gid, vx, vy, pvx, pvy, r2, 8).1);
        }
        if std::is_x86_feature_detected!("avx512f") {
            let (mn, mp) = unsafe { masks_avx512(&px, &py, &p4x, &p4y, &p4id, &gid, vx, vy, pvx, pvy, r2) };
            assert_eq!((mn, mp), expected(&px, &py, &p4x, &p4y, &p4id, &gid, vx, vy, pvx, pvy, r2, 16), "AVX-512 masks diverge");
            let mp1 = unsafe { mask_prev_avx512(&p4x, &p4y, &p4id, &gid, pvx, pvy, r2) };
            assert_eq!(mp1, expected(&px, &py, &p4x, &p4y, &p4id, &gid, vx, vy, pvx, pvy, r2, 16).1);
        }
    }
}
