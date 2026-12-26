#include <core_rules.h>
#include <assert.h>
#include <stdio.h>
#include <string.h>

static uint32_t rng = 42;
static uint32_t next(void) {
    rng ^= rng << 13; rng ^= rng >> 17; rng ^= rng << 5; return rng;
}
static void equal(mpf_masks a, mpf_masks b) {
    assert(a.outer == b.outer && a.entry == b.entry);
}

int main(void) {
    assert(MPF_STEP == 5 && MPF_NEAR_SQ == 2500 && MPF_ENTRY_SQ == 22500 && MPF_KEEP_SQ == 24025);
    assert(mpf_state_capacity(MPF_DGRAM_MAX - MPF_DATA_HDR) == 105);
    for (size_t room = 0; room < 65536; ++room) {
        size_t n = mpf_state_capacity(room);
        if (room < MPF_STATE_HDR) { assert(n == 0); continue; }
        assert(MPF_STATE_HDR + n * MPF_STATE_RECORD <= room);
        assert(MPF_STATE_HDR + (n+1) * MPF_STATE_RECORD > room);
    }
    for (unsigned bits = 0; bits < 16; ++bits) {
        unsigned o = bits & 1, e = (bits >> 1) & 1, k = (bits >> 2) & 1, s = bits >> 3;
        uint16_t expected = o && (e || k) && !s ? UINT16_MAX : 0;
        assert(mpf_visible_mask(o ? UINT16_MAX : 0, e ? UINT16_MAX : 0,
            k ? UINT16_MAX : 0, s ? UINT16_MAX : 0) == expected);
    }
    int avx2 = 0, avx512 = 0;
#if MPF_X86_SIMD
    avx2 = !!__builtin_cpu_supports("avx2");
    avx512 = !!__builtin_cpu_supports("avx512f");
#endif
    float xs[16] = {0,50,50.001f,150,150.001f,155,155.001f,-50,90,120,93,124,-150,-155,49.999f,149.999f};
    float ys[16] = {0,0,0,0,0,0,0,0,120,90,124,93,0,0,0,0};
    for (unsigned j = 0; j < 10000; ++j) {
        float px = 0, py = 0;
        if (j == 1) {
            const float cuts[] = {50.f,150.f,155.f};
            for (unsigned b = 0; b < 3; ++b) {
                uint32_t bits;
                memcpy(&bits, &cuts[b], sizeof bits);
                for (unsigned k = 0; k < 3; ++k) {
                    uint32_t v = bits - 1 + k;
                    memcpy(&xs[3*b+k], &v, sizeof v);
                    ys[3*b+k] = 0.f;
                }
            }
            mpf_masks near = mpf_aoi_scalar(xs,ys,9,0,0,2500.f);
            mpf_masks far = mpf_aoi_scalar(xs,ys,9,0,0,24025.f);
            assert(near.outer == 3 && far.entry == 31 && far.outer == 255);
        } else if (j) {
            px = (float)(next() % 10001);
            py = (float)(next() % 10001);
            for (int i = 0; i < 16; ++i) {
                xs[i] = px + ((float)(next() % 400001) - 200000.f)/1000.f;
                ys[i] = py + ((float)(next() % 400001) - 200000.f)/1000.f;
            }
        }
        for (int far = 0; far < 2; ++far) {
            float r2 = far ? MPF_KEEP_SQ : MPF_NEAR_SQ;
            mpf_masks ref = mpf_aoi_scalar(xs, ys, 16, px, py, r2);
            for (size_t n = 0; n <= 16; ++n) {
                uint16_t mask = (uint16_t)((1u << n) - 1);
                equal(mpf_aoi_scalar(xs, ys, n, px, py, r2),
                    (mpf_masks){(uint16_t)(ref.outer & mask),(uint16_t)(ref.entry & mask)});
            }
#if MPF_X86_SIMD
            if (avx2) {
                mpf_masks lo = mpf_aoi8(xs, ys, px, py, r2);
                mpf_masks hi = mpf_aoi8(xs+8, ys+8, px, py, r2);
                equal(ref, (mpf_masks){(uint16_t)(lo.outer | (hi.outer << 8)),
                    (uint16_t)(lo.entry | (hi.entry << 8))});
            }
            if (avx512) equal(ref, mpf_aoi16(xs, ys, px, py, r2));
#endif
        }
    }
    printf("C rules: PASS (AVX2=%d AVX512F=%d)\n", avx2, avx512);
    return 0;
}
