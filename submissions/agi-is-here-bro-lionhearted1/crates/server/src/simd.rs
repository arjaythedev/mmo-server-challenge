//! Distance tests 8 (AVX2) or 16 (AVX-512) at a time. Every path does the same float
//! operations in the same order as the scalar one, so their results are identical.

use std::sync::atomic::{AtomicU8, Ordering};

pub const SCALAR: u8 = 0;
pub const AVX2: u8 = 1;
pub const AVX512: u8 = 2;
static LEVEL: AtomicU8 = AtomicU8::new(SCALAR);
/// Level of [`hits`] and [`delta`] (`--fan v2`): `auto` takes AVX-512 here,
/// whose compress instruction they are built on.
static WIDE: AtomicU8 = AtomicU8::new(SCALAR);

/// Choose the instruction set (`--simd-level auto|avx2|avx512|scalar`; auto = AVX2 if
/// present, AVX-512 only when asked for). Falls back to scalar if the CPU lacks it or
/// if the chosen path disagrees with scalar on a self-test. Returns what's in use.
pub fn init(want: &str) -> &'static str {
    #[cfg(target_arch = "x86_64")]
    let level = {
        let avx2 = std::arch::is_x86_feature_detected!("avx2");
        let avx512 = std::arch::is_x86_feature_detected!("avx512f");
        match want {
            "avx512" if avx512 => AVX512,
            "avx512" | "avx2" | "auto" if avx2 => AVX2,
            _ => SCALAR,
        }
    };
    #[cfg(not(target_arch = "x86_64"))]
    let level = {
        let _ = want;
        SCALAR
    };
    LEVEL.store(level, Ordering::Relaxed);
    #[cfg(target_arch = "x86_64")]
    let wide = if want == "auto" && std::arch::is_x86_feature_detected!("avx512f") { AVX512 } else { level };
    #[cfg(not(target_arch = "x86_64"))]
    let wide = level;
    WIDE.store(wide, Ordering::Relaxed);
    if level != SCALAR && !self_test() {
        LEVEL.store(SCALAR, Ordering::Relaxed);
        WIDE.store(SCALAR, Ordering::Relaxed);
        return "scalar (the SIMD self-test failed)";
    }
    match level {
        AVX512 => "avx512",
        AVX2 => "avx2",
        _ => "scalar",
    }
}

/// The level `--fan v2` runs at, for the startup line; `level` is what [`init`] returned.
pub fn wide(level: &'static str) -> &'static str {
    if WIDE.load(Ordering::Relaxed) == AVX512 { "avx512" } else { level }
}

/// The level itself, for `simd3`.
#[inline]
pub fn wide_level() -> u8 {
    WIDE.load(Ordering::Relaxed)
}

fn self_test() -> bool {
    let mut seed = 0x9E37_79B9_7F4A_7C15u64;
    let mut rnd = || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed >> 40) as f32 / (1u64 << 24) as f32 * 400.0
    };
    for n in 0..=64 {
        let xs: Vec<f32> = (0..n).map(|_| rnd()).collect();
        let mut ys: Vec<f32> = (0..n).map(|_| rnd()).collect();
        if n > 5 {
            ys[n / 2] = f32::NAN;
        }
        let (x, y) = (rnd(), rnd());
        for r2 in [50.0f32 * 50.0, 150.0 * 150.0] {
            if circle_mask(&xs, &ys, x, y, r2) != mask_scalar(&xs, &ys, x, y, r2) {
                return false;
            }
            // the padding must never show: fill it with points that would match
            let (mut px, mut py) = (xs.clone(), ys.clone());
            px.resize(n + PAD, x);
            py.resize(n + PAD, y);
            let want = mask_scalar(&xs, &ys, x, y, r2);
            let bits = |l: &List| l.all().iter().fold(0u64, |m, &k| m | 1 << k);
            // "then": the same points with x and y swapped, shifted one place
            let (mut hx, mut hy) = (py.clone(), px.clone());
            hx[..n].rotate_right(n.min(1));
            hy[..n].rotate_right(n.min(1));
            let (now, was) = ((&px[..], &py[..]), (&hx[..], &hy[..]));
            let (c, d) = (((x, y), r2), ((y, x), r2));
            let (mut h, mut e, mut l) = (List::default(), List::default(), List::default());
            hits(now, 0, n, c, &mut h);
            delta(now, was, 0, n, c, d, &mut e, &mut l);
            let (a, b) = (want, mask_scalar(&hx[..n], &hy[..n], y, x, r2));
            if bits(&h) != a || bits(&e) != a & !b || bits(&l) != b & !a {
                return false;
            }
        }
    }
    true
}

/// Bit i is set when `(xs[i], ys[i])` is within `sqrt(r2)` of `(x, y)`; NaN never is.
/// At most 64 points.
#[inline]
pub fn circle_mask(xs: &[f32], ys: &[f32], x: f32, y: f32, r2: f32) -> u64 {
    debug_assert!(xs.len() <= 64 && ys.len() == xs.len());
    #[cfg(target_arch = "x86_64")]
    {
        match LEVEL.load(Ordering::Relaxed) {
            // SAFETY: init() only picks a level the CPU supports
            AVX512 => return unsafe { mask_avx512(xs, ys, x, y, r2) },
            AVX2 => return unsafe { mask_avx2(xs, ys, x, y, r2) },
            _ => {}
        }
    }
    mask_scalar(xs, ys, x, y, r2)
}

#[inline]
pub fn mask_scalar(xs: &[f32], ys: &[f32], x: f32, y: f32, r2: f32) -> u64 {
    let mut m = 0u64;
    for i in 0..xs.len() {
        let (dx, dy) = (xs[i] - x, ys[i] - y);
        if dx * dx + dy * dy <= r2 {
            m |= 1 << i;
        }
    }
    m
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2")]
unsafe fn mask_avx2(xs: &[f32], ys: &[f32], x: f32, y: f32, r2: f32) -> u64 {
    use std::arch::x86_64::*;
    let n = xs.len();
    let (cx, cy, lim) = (_mm256_set1_ps(x), _mm256_set1_ps(y), _mm256_set1_ps(r2));
    let mut m = 0u64;
    let mut i = 0;
    while i + 8 <= n {
        let dx = _mm256_sub_ps(_mm256_loadu_ps(xs.as_ptr().add(i)), cx);
        let dy = _mm256_sub_ps(_mm256_loadu_ps(ys.as_ptr().add(i)), cy);
        let d2 = _mm256_add_ps(_mm256_mul_ps(dx, dx), _mm256_mul_ps(dy, dy));
        m |= (_mm256_movemask_ps(_mm256_cmp_ps::<_CMP_LE_OQ>(d2, lim)) as u32 as u64) << i;
        i += 8;
    }
    if i < n {
        m |= mask_scalar(&xs[i..], &ys[i..], x, y, r2) << i;
    }
    m
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx512f")]
unsafe fn mask_avx512(xs: &[f32], ys: &[f32], x: f32, y: f32, r2: f32) -> u64 {
    use std::arch::x86_64::*;
    let n = xs.len();
    let (cx, cy, lim) = (_mm512_set1_ps(x), _mm512_set1_ps(y), _mm512_set1_ps(r2));
    let mut m = 0u64;
    let mut i = 0;
    while i + 16 <= n {
        let dx = _mm512_sub_ps(_mm512_loadu_ps(xs.as_ptr().add(i)), cx);
        let dy = _mm512_sub_ps(_mm512_loadu_ps(ys.as_ptr().add(i)), cy);
        let d2 = _mm512_add_ps(_mm512_mul_ps(dx, dx), _mm512_mul_ps(dy, dy));
        m |= (_mm512_cmp_ps_mask::<_CMP_LE_OQ>(d2, lim) as u64) << i;
        i += 16;
    }
    if i < n {
        m |= mask_scalar(&xs[i..], &ys[i..], x, y, r2) << i;
    }
    m
}

/// Spare elements that [`hits`] and [`delta`] need after a table: they test whole
/// blocks of 16 and mask off what lies past the end.
pub const PAD: usize = 16;

/// A list of u32s that vectors are appended to: `hits` and `delta` write whole
/// vectors at its end and then count only the elements that matter.
#[derive(Default)]
pub struct List {
    v: Vec<u32>,
    n: usize,
}

impl List {
    pub fn clear(&mut self) {
        self.n = 0;
    }
    /// Make sure `n` more elements fit.
    #[inline]
    fn room(&mut self, n: usize) {
        if self.v.len() < self.n + n {
            self.v.resize((self.n + n) * 2 + 256, 0);
        }
    }
    #[inline]
    pub fn push(&mut self, x: u32) {
        self.room(1);
        self.v[self.n] = x;
        self.n += 1;
    }
    #[inline]
    pub fn all(&self) -> &[u32] {
        &self.v[..self.n]
    }
    /// Drop `x`, if it is there (at most once), without keeping the order.
    #[inline]
    pub fn remove(&mut self, x: u32) {
        // (whole blocks compare without a branch per element)
        let at = self.all().chunks(32).position(|b| b.iter().fold(false, |f, y| f | (*y == x)));
        if let Some(b) = at {
            if let Some(i) = self.all()[b * 32..].iter().position(|y| *y == x) {
                self.n -= 1;
                self.v[b * 32 + i] = self.v[self.n];
            }
        }
    }
}

/// Two tables of coordinates, each with [`PAD`] spare elements.
pub type Points<'a> = (&'a [f32], &'a [f32]);
/// A centre and a squared radius.
pub type Circle = ((f32, f32), f32);

/// Is every index below `b + PAD` inside both tables?
#[inline]
fn covers(p: Points, b: usize) -> bool {
    b + PAD <= p.0.len() && b + PAD <= p.1.len()
}

/// The bits of a 16-wide block at `k` that lie before `b`.
#[inline]
fn upto(k: usize, b: usize) -> u16 {
    if b - k >= 16 { u16::MAX } else { (1 << (b - k)) - 1 }
}

/// Bit i: point k + i is in the circle (16 points, whatever lies there).
#[inline]
fn block(p: Points, k: usize, c: Circle, level: u8) -> u16 {
    let (x, y) = (&p.0[k..k + 16], &p.1[k..k + 16]);
    #[cfg(target_arch = "x86_64")]
    if level == AVX2 {
        // SAFETY: the level says the CPU has AVX2; both slices hold 16 elements
        return unsafe { in8(x.as_ptr(), y.as_ptr(), c.0, c.1) | in8(x.as_ptr().add(8), y.as_ptr().add(8), c.0, c.1) << 8 } as u16;
    }
    let _ = level;
    mask_scalar(x, y, c.0 .0, c.0 .1, c.1) as u16
}

/// The set bits of every byte, ascending, then zeros.
static BITS: [[u32; 8]; 256] = {
    let mut t = [[0u32; 8]; 256];
    let mut m = 0;
    while m < 256 {
        let (mut i, mut n) = (0, 0);
        while i < 8 {
            if m >> i & 1 != 0 {
                t[m][n] = i;
                n += 1;
            }
            i += 1;
        }
        m += 1;
    }
    t
};

/// Append `k + i` for every set bit i of `m`, without a branch per bit. `room(16)` first.
#[inline]
fn append(out: &mut List, k: usize, m: u16) {
    for (k, m) in [(k as u32, m & 255), (k as u32 + 8, m >> 8)] {
        // 8 elements whatever m holds; the next ones overwrite those past its bits
        let to = &mut out.v[out.n..out.n + 8];
        for (d, i) in to.iter_mut().zip(&BITS[m as usize]) {
            *d = k + i;
        }
        out.n += m.count_ones() as usize;
    }
}

/// Append the indices k in `a..b` of the points in the circle, ascending. The test is
/// the scalar one (`dx * dx + dy * dy <= r2` in f32) on every path.
#[inline]
pub fn hits(p: Points, a: usize, b: usize, c: Circle, out: &mut List) {
    if a >= b {
        return;
    }
    assert!(covers(p, b));
    let level = WIDE.load(Ordering::Relaxed);
    out.room(b - a + PAD);
    #[cfg(target_arch = "x86_64")]
    if level == AVX512 {
        assert!(out.n + (b - a) + PAD <= out.v.len());
        // SAFETY: init() only picks AVX-512 if the CPU has it; the first assert makes
        // a..b + 16 readable in both tables, the second b - a + 16 elements writable
        out.n += unsafe { hits_avx512(p, a, b, c, out.v.as_mut_ptr().add(out.n)) };
        return;
    }
    for k in (a..b).step_by(16) {
        append(out, k, block(p, k, c, level) & upto(k, b));
    }
}

/// Over the indices k in `a..b`: append those with point k of `now` in circle `c` but
/// point k of `was` not in circle `d` to `enters`, and the other way round to `leaves`.
#[inline]
#[allow(clippy::too_many_arguments)]
pub fn delta(now: Points, was: Points, a: usize, b: usize, c: Circle, d: Circle, enters: &mut List, leaves: &mut List) {
    if a >= b {
        return;
    }
    assert!(covers(now, b) && covers(was, b));
    let level = WIDE.load(Ordering::Relaxed);
    enters.room(b - a + PAD);
    leaves.room(b - a + PAD);
    #[cfg(target_arch = "x86_64")]
    if level == AVX512 {
        assert!(enters.n + (b - a) + PAD <= enters.v.len() && leaves.n + (b - a) + PAD <= leaves.v.len());
        // SAFETY: as in `hits`, for all four tables and both lists
        let (e, l) = unsafe { delta_avx512(now, was, a, b, c, d, enters.v.as_mut_ptr().add(enters.n), leaves.v.as_mut_ptr().add(leaves.n)) };
        enters.n += e;
        leaves.n += l;
        return;
    }
    for k in (a..b).step_by(16) {
        let (n, w) = (block(now, k, c, level), block(was, k, d, level));
        append(enters, k, n & !w & upto(k, b));
        append(leaves, k, w & !n & upto(k, b));
    }
}

/// Write `k + i` for the set bits i of `m`, then zeros: 16 elements in all.
/// SAFETY: needs AVX-512F; 16 writable elements at `out`.
#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx512f")]
#[inline]
unsafe fn compress16(out: *mut u32, k: usize, m: u16) {
    use std::arch::x86_64::*;
    let step = _mm512_setr_epi32(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15);
    let v = _mm512_maskz_compress_epi32(m, _mm512_add_epi32(_mm512_set1_epi32(k as i32), step));
    _mm512_storeu_si512(out as *mut _, v);
}

/// SAFETY: needs AVX-512F; both tables readable over a..b + 16; `out` writable for
/// b - a + 16 elements. Returns how many were appended (at most b - a).
#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx512f")]
unsafe fn hits_avx512(p: Points, a: usize, b: usize, c: Circle, out: *mut u32) -> usize {
    let (x, y) = (p.0.as_ptr(), p.1.as_ptr());
    let (mut k, mut n) = (a, 0);
    while k < b {
        let m = in16(x.add(k), y.add(k), c.0, c.1) as u16 & upto(k, b);
        // n <= k - a, so these 16 elements end before out + (b - a) + 16
        compress16(out.add(n), k, m);
        n += m.count_ones() as usize;
        k += 16;
    }
    n
}

/// SAFETY: needs AVX-512F; all four tables readable over a..b + 16, both outputs
/// writable for b - a + 16 elements. Returns how many were appended to each.
#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx512f")]
#[allow(clippy::too_many_arguments)]
unsafe fn delta_avx512(now: Points, was: Points, a: usize, b: usize, c: Circle, d: Circle, enters: *mut u32, leaves: *mut u32) -> (usize, usize) {
    let (x, y, hx, hy) = (now.0.as_ptr(), now.1.as_ptr(), was.0.as_ptr(), was.1.as_ptr());
    let (mut k, mut e, mut l) = (a, 0, 0);
    while k < b {
        let n = in16(x.add(k), y.add(k), c.0, c.1) as u16;
        let w = in16(hx.add(k), hy.add(k), d.0, d.1) as u16;
        let live = upto(k, b);
        let (me, ml) = (n & !w & live, w & !n & live);
        // as in hits_avx512, for each list
        compress16(enters.add(e), k, me);
        compress16(leaves.add(l), k, ml);
        e += me.count_ones() as usize;
        l += ml.count_ones() as usize;
        k += 16;
    }
    (e, l)
}

/// One vector of the test `(x - cx)^2 + (y - cy)^2 <= r2`, as bits.
/// SAFETY: needs AVX-512F; 16 readable elements at `x` and at `y`.
#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx512f")]
#[inline]
unsafe fn in16(x: *const f32, y: *const f32, c: (f32, f32), r2: f32) -> u64 {
    use std::arch::x86_64::*;
    let dx = _mm512_sub_ps(_mm512_loadu_ps(x), _mm512_set1_ps(c.0));
    let dy = _mm512_sub_ps(_mm512_loadu_ps(y), _mm512_set1_ps(c.1));
    let d2 = _mm512_add_ps(_mm512_mul_ps(dx, dx), _mm512_mul_ps(dy, dy));
    _mm512_cmp_ps_mask::<_CMP_LE_OQ>(d2, _mm512_set1_ps(r2)) as u64
}

/// The same, 8 at a time. SAFETY: needs AVX2; 8 readable elements at `x` and at `y`.
#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2")]
#[inline]
unsafe fn in8(x: *const f32, y: *const f32, c: (f32, f32), r2: f32) -> u64 {
    use std::arch::x86_64::*;
    let dx = _mm256_sub_ps(_mm256_loadu_ps(x), _mm256_set1_ps(c.0));
    let dy = _mm256_sub_ps(_mm256_loadu_ps(y), _mm256_set1_ps(c.1));
    let d2 = _mm256_add_ps(_mm256_mul_ps(dx, dx), _mm256_mul_ps(dy, dy));
    _mm256_movemask_ps(_mm256_cmp_ps::<_CMP_LE_OQ>(d2, _mm256_set1_ps(r2))) as u32 as u64
}

/// Calls `f(start, end)` for each run of consecutive set bits in `m`.
#[inline]
pub fn for_runs(mut m: u64, mut f: impl FnMut(usize, usize)) {
    while m != 0 {
        let s = m.trailing_zeros() as usize;
        let run = (m >> s).trailing_ones() as usize;
        f(s, s + run);
        m = if s + run >= 64 { 0 } else { m & !(((1u64 << run) - 1) << s) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn self_test_passes() {
        assert!(!init("auto").starts_with("scalar (the"));
        assert!(self_test());
    }

    #[test]
    fn masks_match_scalar() {
        let mut seed = 12345u64;
        let mut rnd = || {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            ((seed >> 33) as f32 / (1u64 << 31) as f32) * 400.0
        };
        for n in 0..=64 {
            let xs: Vec<f32> = (0..n).map(|_| rnd()).collect();
            let mut ys: Vec<f32> = (0..n).map(|_| rnd()).collect();
            if n > 3 {
                ys[2] = f32::NAN;
            }
            let (x, y, r2) = (200.0, 200.0, 150.0 * 150.0);
            assert_eq!(circle_mask(&xs, &ys, x, y, r2), mask_scalar(&xs, &ys, x, y, r2), "n = {n}");
        }
    }

    #[test]
    fn runs() {
        let mut got = Vec::new();
        for_runs(0b1110_0110_0001, |a, b| got.push((a, b)));
        assert_eq!(got, vec![(0, 1), (5, 7), (9, 12)]);
        let mut all = Vec::new();
        for_runs(u64::MAX, |a, b| all.push((a, b)));
        assert_eq!(all, vec![(0, 64)]);
    }
}
