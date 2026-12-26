//! Hoisted SIMD differential tests: bit-identical to scalar `dx*dx+dy*dy <= r2` (non-FMA), incl. boundary/FMA/NaN/+INF/tails.
use super::history::{AOI2, box_far2, box_near2};
use super::simd::{both, for_each_both_mask, for_each_disc_mask, hits, level, mask_prev, masks_both, only, resolve_level, List, PAD};
fn disc(x: f32, y: f32, cx: f32, cy: f32, r2: f32) -> bool { let dx = x - cx; let dy = y - cy; dx * dx + dy * dy <= r2 }
fn fixture(n: usize) -> (Vec<f32>, Vec<f32>, Vec<f32>, Vec<f32>) {
    let (vx, vy) = (1000.0f32, 2000.0f32);
    let (mut px, mut py, mut p4x, mut p4y) = (Vec::with_capacity(n), Vec::with_capacity(n), Vec::with_capacity(n), Vec::with_capacity(n));
    for i in 0..n { let dx = ((i * 37 % 301) as f32) - 150.0; let dy = ((i * 53 % 301) as f32) - 150.0; px.push(vx + dx); py.push(vy + dy); p4x.push(vx + dy); p4y.push(vy - dx); }
    if n > 0 { px[0] = vx + 150.0; py[0] = vy; } if n > 1 { px[1] = f32::NAN; p4x[1] = f32::INFINITY; p4y[1] = f32::INFINITY; } if n > 2 { px[2] = vx + 151.0; p4x[2] = vx; p4y[2] = vy; }
    (px, py, p4x, p4y)
}
#[test]
fn for_each_matches_scalar_all_tails() {
    let (vx, vy, pvx, pvy, r2) = (1000.0f32, 2000.0f32, 1030.0f32, 1970.0f32, 150.0f32 * 150.0);
    for n in 0..=33usize {
        let (px, py, p4x, p4y) = fixture(n);
        let (mut g, mut gn, mut gp, mut next) = (vec![false; n], vec![false; n], vec![false; n], 0usize);
        for_each_disc_mask(&px, &py, vx, vy, r2, |off, len, mask| { assert_eq!(off, next); next += len; for j in 0..len { g[off + j] = (mask >> j) & 1 == 1; } });
        assert_eq!(next, n);
        for_each_both_mask(&px, &py, &p4x, &p4y, vx, vy, pvx, pvy, r2, |off, len, mn, mp| { for j in 0..len { gn[off + j] = (mn >> j) & 1 == 1; gp[off + j] = (mp >> j) & 1 == 1; } });
        for i in 0..n { assert_eq!(g[i], disc(px[i], py[i], vx, vy, r2), "disc {i} n={n}"); assert_eq!(gn[i], disc(px[i], py[i], vx, vy, r2), "now {i} n={n}"); assert_eq!(gp[i], disc(p4x[i], p4y[i], pvx, pvy, r2), "prev {i} n={n}"); }
    }
}
#[test]
fn fma_sensitive_pair_matches_scalar() {
    // Non-FMA dx*dx+dy*dy rounds above r2 where an FMA would land on r2.
    let (cx, cy, r2) = (1000.1f32, 2000.3f32, 10238.900390625f32);
    let px = [1101.0385f32, cx, cx + 100.0, f32::NAN, f32::INFINITY, cx - 10.5, cx + 1.0000001, cx + 101.0];
    let py = [1993.206f32, cy, cy - 7.094, cy, cy, cy, cy + 3.25, cy + 2.0000002, cy + 0.001];
    let mut got = [false; 8];
    for_each_disc_mask(&px, &py, cx, cy, r2, |off, len, mask| { for j in 0..len { got[off + j] = (mask >> j) & 1 == 1; } });
    for i in 0..8 { assert_eq!(got[i], disc(px[i], py[i], cx, cy, r2), "lane {i}"); }
    assert!(!got[0], "FMA-sensitive lane must stay out without FMA");
}
#[test]
fn legacy_masks_match_scalar() {
    let (px, py, p4x, p4y) = fixture(16);
    let p4id: Vec<u32> = (0..16).map(|i| if i == 1 { 999 } else { 100 + i }).collect();
    let gid: Vec<u32> = (0..16).map(|i| 100 + i).collect();
    let (vx, vy, pvx, pvy, r2) = (1000.0f32, 2000.0f32, 1030.0f32, 1970.0f32, 150.0f32 * 150.0);
    let (n, mn, mp) = masks_both(&px, &py, &p4x, &p4y, &p4id, &gid, vx, vy, pvx, pvy, r2);
    let (np, mp1) = mask_prev(&p4x, &p4y, &p4id, &gid, pvx, pvy, r2);
    assert!(matches!(level(), 0 | 1 | 2)); assert_eq!(np, n); assert_eq!(mp, mp1);
    for i in 0..n { assert_eq!((mn >> i) & 1 == 1, disc(px[i], py[i], vx, vy, r2), "now {i}"); assert_eq!((mp >> i) & 1 == 1, p4id[i] == gid[i] && disc(p4x[i], p4y[i], pvx, pvy, r2), "prev {i}"); }
}
#[test]
fn resolve_level_table() {
    let cases: &[(Option<&str>, bool, bool, u8)] = &[
        (None, true, true, 1), (None, true, false, 1), (None, false, true, 0), (None, false, false, 0), (Some("avx512"), true, true, 2),
        (Some("avx512"), true, false, 1), (Some("avx512"), false, false, 0), (Some("avx2"), true, true, 1), (Some("avx2"), false, true, 0),
        (Some("scalar"), true, true, 0), (Some("unknown"), true, true, 1), (Some(""), true, true, 1), (Some("  AVX512  "), true, true, 2),
        (Some(" Avx2\t"), true, true, 1), (Some(" ScAlAr "), true, true, 0),
    ];
    for &(env, a2, a512, want) in cases { assert_eq!(resolve_level(env, a2, a512), want, "env={env:?}"); }
}
#[test]
fn inf_sentinel_aabb_is_far_from_every_viewer() {
    // All-fresh cell AABB [+INF,-INF,+INF,-INF] reads as nowhere near (grid Step 5 skips +INF lanes).
    let ab = [f32::INFINITY, f32::NEG_INFINITY, f32::INFINITY, f32::NEG_INFINITY];
    assert_eq!(box_near2(ab[0], ab[1], ab[2], ab[3], 1000.0, 2000.0), f32::INFINITY); assert_eq!(box_far2(ab[0], ab[1], ab[2], ab[3], 1000.0, 2000.0), f32::INFINITY); assert!(box_near2(ab[0], ab[1], ab[2], ab[3], 1000.0, 2000.0) > AOI2);
}

#[test]
fn put8_lists_match_scalar_all_lengths_and_boundaries() {
    let (vx, vy, pvx, pvy, r) = (1000.0f32, 2000.0f32, 1030.0f32, 1970.0f32, 150.0f32);
    let (c, d, r2) = (((vx, vy), r * r), ((pvx, pvy), r * r), r * r);
    for n in 0..=64usize {
        let mut t = [[0f32; 64 + PAD]; 4];
        for i in 0..n + PAD {
            if i >= n { t[0][i] = vx; t[1][i] = vy; t[2][i] = pvx; t[3][i] = pvy; continue; }
            t[0][i] = vx + ((i * 37 % 301) as f32) - 150.0; t[1][i] = vy + ((i * 53 % 301) as f32) - 150.0;
            t[2][i] = pvx + ((i * 29 % 301) as f32) - 150.0; t[3][i] = pvy + ((i * 61 % 301) as f32) - 150.0;
        }
        if n > 0 { t[0][0] = vx + r; t[1][0] = vy; } if n > 1 { t[0][1] = f32::NAN; } if n > 2 { t[0][2] = f32::INFINITY; }
        if n > 3 { t[2][3] = pvx + r; t[3][3] = pvy; } if n > 4 { t[1][4] = f32::NAN; }
        let (now, was) = ((&t[0][..n + PAD], &t[1][..n + PAD]), (&t[2][..n + PAD], &t[3][..n + PAD]));
        let inn = |i: usize| disc(t[0][i], t[1][i], vx, vy, r2); let inp = |i: usize| disc(t[2][i], t[3][i], pvx, pvy, r2);
        let want = |f: &dyn Fn(usize) -> bool| (0..n).filter(|&i| f(i)).map(|i| i as u32).collect::<Vec<u32>>();
        let (mut a, mut e, mut l, mut iv) = (List::default(), List::default(), List::default(), List::default());
        hits(now, 0, n, c, &mut a); assert_eq!(a.all(), want(&inn), "hits n={n}");
        only(now, 0, n, c, false, &mut iv); assert_eq!(iv.all(), want(&|i| !inn(i)), "only n={n}");
        a.clear(); both(now, was, 0, n, c, d, &mut a, &mut e, &mut l);
        assert_eq!((a.all(), e.all(), l.all()), (want(&inn).as_slice(), want(&|i| inn(i) && !inp(i)).as_slice(), want(&|i| inp(i) && !inn(i)).as_slice()), "both n={n}");
        assert!(a.all().iter().chain(e.all()).chain(l.all()).all(|&k| (k as usize) < n), "padded leak n={n}");
    }
}
