//! The distance tests of `--fan v3`, 8 players at a time with AVX2 (AVX-512 was no
//! faster at them and slowed the kernel's sends down). Every path does the same float
//! operations in the same order as the scalar one, so their results are identical.

use crate::simd::mask_scalar;
use std::sync::atomic::{AtomicBool, Ordering};

/// Use AVX2? Set by [`init`], once the CPU is known to have it.
static AVX2: AtomicBool = AtomicBool::new(false);

/// Choose the instruction set: AVX2 where the CPU has it and it passes a self-test, or
/// scalar if `simd` (whose `--simd-level` counts here too) settled on that. Returns
/// what's in use.
pub fn init() -> &'static str {
    AVX2.store(false, Ordering::Relaxed);
    #[cfg(target_arch = "x86_64")]
    if crate::simd::wide_level() != crate::simd::SCALAR && std::arch::is_x86_feature_detected!("avx2") && std::arch::is_x86_feature_detected!("popcnt") {
        AVX2.store(true, Ordering::Relaxed);
        if !self_test() {
            AVX2.store(false, Ordering::Relaxed);
            return "scalar (the SIMD self-test failed)";
        }
        return "avx2";
    }
    "scalar"
}

/// Does the path in use give the scalar path's lists?
fn self_test() -> bool {
    let mut seed = 0x9E37_79B9_7F4A_7C15u64;
    let mut rnd = || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed >> 40) as f32 / (1u64 << 24) as f32 * 400.0
    };
    for n in 0..=64 {
        // PAD points past the end, some in the circles: they must never show
        let mut t: [Vec<f32>; 4] = std::array::from_fn(|_| (0..n + PAD).map(|_| rnd()).collect());
        if n > 5 {
            t[1][n / 2] = f32::NAN;
            t[2][n / 3] = f32::INFINITY;
        }
        let (now, was) = ((&t[0][..], &t[1][..]), (&t[2][..], &t[3][..]));
        let (c, d) = (((rnd(), rnd()), 150.0 * 150.0), ((rnd(), rnd()), 150.0 * 150.0));
        let inside = |p: Points, c: Circle, k: usize| mask_scalar(&p.0[k..k + 1], &p.1[k..k + 1], c.0 .0, c.0 .1, c.1) == 1;
        let want = |f: &dyn Fn(usize) -> bool| (n / 7..n).filter(|&k| f(k)).map(|k| k as u32).collect::<Vec<u32>>();
        let mut l: [List; 5] = Default::default();
        let [a, b, here, enters, leaves] = &mut l;
        only(now, n / 7, n, c, true, a);
        only(was, n / 7, n, d, false, b);
        both(now, was, n / 7, n, c, d, here, enters, leaves);
        if a.all() != want(&|k| inside(now, c, k))
            || b.all() != want(&|k| !inside(was, d, k))
            || here.all() != a.all()
            || enters.all() != want(&|k| inside(now, c, k) && !inside(was, d, k))
            || leaves.all() != want(&|k| inside(was, d, k) && !inside(now, c, k))
        {
            return false;
        }
    }
    true
}

/// Spare elements that [`only`] and [`both`] need after a table: they test whole
/// blocks of 16 and mask off what lies past the end.
pub const PAD: usize = 16;

/// A list of u32s that vectors are appended to: `only` and `both` write whole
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

/// Bit i: point k + i is in the circle (16 points, whatever lies there).
#[inline]
fn block(p: Points, k: usize, c: Circle) -> u16 {
    mask_scalar(&p.0[k..k + 16], &p.1[k..k + 16], c.0 .0, c.0 .1, c.1) as u16
}

/// Append the indices k in `a..b` of the points in the circle, ascending. The test is
/// the scalar one (`dx * dx + dy * dy <= r2` in f32) on every path.
#[inline]
pub fn hits(p: Points, a: usize, b: usize, c: Circle, out: &mut List) {
    only(p, a, b, c, true, out)
}

/// Append the indices k in `a..b` whose being in the circle is `want`, ascending.
#[inline]
pub fn only(p: Points, a: usize, b: usize, c: Circle, want: bool, out: &mut List) {
    if a >= b {
        return;
    }
    assert!(covers(p, b));
    out.room(b - a + PAD);
    let flip = if want { 0 } else { u16::MAX };
    #[cfg(target_arch = "x86_64")]
    if AVX2.load(Ordering::Relaxed) {
        assert!(out.n + (b - a) + PAD <= out.v.len());
        // SAFETY: init() has checked for AVX2 and popcnt; the first assert makes a..b + 16
        // readable in both tables, the second b - a + 16 elements writable at out.n
        out.n += unsafe { only_avx2(p, a, b, c, flip, out.v.as_mut_ptr().add(out.n)) };
        return;
    }
    for k in (a..b).step_by(16) {
        append(out, k, (block(p, k, c) ^ flip) & upto(k, b));
    }
}

/// Over the indices k in `a..b`: append those with point k of `now` in circle `c` to
/// `here`, those of them with point k of `was` not in circle `d` to `enters`, and those
/// in `d` then but not in `c` now to `leaves`.
#[inline]
#[allow(clippy::too_many_arguments)]
pub fn both(now: Points, was: Points, a: usize, b: usize, c: Circle, d: Circle, here: &mut List, enters: &mut List, leaves: &mut List) {
    if a >= b {
        return;
    }
    assert!(covers(now, b) && covers(was, b));
    let need = b - a + PAD;
    here.room(need);
    enters.room(need);
    leaves.room(need);
    #[cfg(target_arch = "x86_64")]
    if AVX2.load(Ordering::Relaxed) {
        assert!(here.n + need <= here.v.len() && enters.n + need <= enters.v.len() && leaves.n + need <= leaves.v.len());
        // SAFETY: as in `only`, for all four tables and the three lists
        let n = unsafe {
            let to = [here.v.as_mut_ptr().add(here.n), enters.v.as_mut_ptr().add(enters.n), leaves.v.as_mut_ptr().add(leaves.n)];
            both_avx2(now, was, a, b, c, d, to)
        };
        here.n += n[0];
        enters.n += n[1];
        leaves.n += n[2];
        return;
    }
    for k in (a..b).step_by(16) {
        let (n, w, live) = (block(now, k, c), block(was, k, d), upto(k, b));
        append(here, k, n & live);
        append(enters, k, n & !w & live);
        append(leaves, k, w & !n & live);
    }
}

/// Write `k + i` for the set bits i of `m`, then `k`s: 8 elements in all.
/// SAFETY: needs AVX2; 8 writable elements at `out`.
#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2")]
#[inline]
unsafe fn put8(out: *mut u32, k: usize, m: u8) {
    use std::arch::x86_64::*;
    let i = _mm256_loadu_si256(BITS[m as usize].as_ptr() as *const _);
    _mm256_storeu_si256(out as *mut _, _mm256_add_epi32(_mm256_set1_epi32(k as i32), i));
}

/// SAFETY: needs AVX2 and popcnt; both tables readable over a..b + 16; `out` writable for
/// b - a + 16 elements. Returns how many were appended (at most b - a).
#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2,popcnt")]
unsafe fn only_avx2(p: Points, a: usize, b: usize, c: Circle, flip: u16, out: *mut u32) -> usize {
    let (x, y) = (p.0.as_ptr(), p.1.as_ptr());
    let (mut k, mut n) = (a, 0);
    while k < b {
        let m = (in8(x.add(k), y.add(k), c) ^ flip as u8) & upto(k, b) as u8;
        // n <= k - a, so these 8 elements end before out + (b - a) + 16
        put8(out.add(n), k, m);
        n += m.count_ones() as usize;
        k += 8;
    }
    n
}

/// SAFETY: needs AVX2 and popcnt; all four tables readable over a..b + 16, the three
/// outputs writable for b - a + 16 elements. Returns how many were appended to each.
#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2,popcnt")]
unsafe fn both_avx2(now: Points, was: Points, a: usize, b: usize, c: Circle, d: Circle, out: [*mut u32; 3]) -> [usize; 3] {
    let (x, y, hx, hy) = (now.0.as_ptr(), now.1.as_ptr(), was.0.as_ptr(), was.1.as_ptr());
    let (mut k, mut n) = (a, [0; 3]);
    while k < b {
        let live = upto(k, b) as u8;
        let (i, w) = (in8(x.add(k), y.add(k), c) & live, in8(hx.add(k), hy.add(k), d) & live);
        for (j, m) in [i, i & !w, w & !i].into_iter().enumerate() {
            // as in only_avx2, for each list
            put8(out[j].add(n[j]), k, m);
            n[j] += m.count_ones() as usize;
        }
        k += 8;
    }
    n
}

/// 8 tests `(x - cx)^2 + (y - cy)^2 <= r2`, as bits.
/// SAFETY: needs AVX2; 8 readable elements at `x` and at `y`.
#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2")]
#[inline]
unsafe fn in8(x: *const f32, y: *const f32, (c, r2): Circle) -> u8 {
    use std::arch::x86_64::*;
    let dx = _mm256_sub_ps(_mm256_loadu_ps(x), _mm256_set1_ps(c.0));
    let dy = _mm256_sub_ps(_mm256_loadu_ps(y), _mm256_set1_ps(c.1));
    let d2 = _mm256_add_ps(_mm256_mul_ps(dx, dx), _mm256_mul_ps(dy, dy));
    _mm256_movemask_ps(_mm256_cmp_ps::<_CMP_LE_OQ>(d2, _mm256_set1_ps(r2))) as u8
}

#[cfg(test)]
mod tests {
    #[test]
    fn self_test_passes() {
        crate::simd::init("auto");
        let level = super::init();
        assert!(!level.contains("failed"));
        assert!(super::self_test());
    }
}
