/* Lean CoreRules.lean output; verify with tools/verify-core.sh. */
#ifndef MPF_CORE_RULES_H
#define MPF_CORE_RULES_H
#include <stdint.h>
#include <stddef.h>
#define MPF_WORLD_SIZE 10000u
#define MPF_TICK_HZ 20u
#define MPF_SPEED 100u
#define MPF_STEP 5u
#define MPF_CELL 25u
#define MPF_GRID 400u
#define MPF_LAYERS 4u
#define MPF_NEAR 50u
#define MPF_ENTRY 150u
#define MPF_KEEP 155u
#define MPF_PHASES 4u
#define MPF_NEAR_SQ 2500u
#define MPF_ENTRY_SQ 22500u
#define MPF_KEEP_SQ 24025u
#define MPF_DGRAM_MAX 1400u
#define MPF_DATA_HDR 21u
#define MPF_STATE_HDR 9u
#define MPF_STATE_RECORD 13u
typedef struct { uint16_t outer, entry; } mpf_masks;

/* Per-lane selection. 'known' is stable identity membership, not a slot. */
static inline uint16_t mpf_visible_mask(uint16_t outer, uint16_t entry,
                                      uint16_t known, uint16_t self) {
    return (uint16_t)(outer & (entry | known) & (uint16_t)~self);
}

static inline size_t mpf_state_capacity(size_t room) {
    return room < MPF_STATE_HDR ? 0 : (room - MPF_STATE_HDR) / MPF_STATE_RECORD;
}

/* n <= 16; only finite authoritative positions. Compile with
 * -fno-fast-math -ffp-contract=off to retain the Rust operation order. */
static inline mpf_masks mpf_aoi_scalar(const float *xs, const float *ys,
    size_t n, float px, float py, float r2) {
    mpf_masks m = {0, 0};
    for (size_t i = 0; i < n; ++i) {
        float dx = xs[i] - px, dy = ys[i] - py;
        float d = dx * dx + dy * dy;
        if (d <= r2) {
            uint16_t bit = (uint16_t)(1u << i);
            m.outer |= bit;
            if (d <= (float)MPF_ENTRY_SQ) m.entry |= bit;
        }
    }
    return m;
}

/* Full-vector kernels only; caller must check CPU/OS feature support and
 * provide 8 or 16 readable floats in each coordinate array. */
#if defined(__x86_64__) && (defined(__GNUC__) || defined(__clang__))
#include <immintrin.h>
#define MPF_X86_SIMD 1
__attribute__((target("avx2")))
static inline mpf_masks mpf_aoi8(const float *xs, const float *ys,
    float px, float py, float r2) {
    __m256 dx = _mm256_sub_ps(_mm256_loadu_ps(xs), _mm256_set1_ps(px));
    __m256 dy = _mm256_sub_ps(_mm256_loadu_ps(ys), _mm256_set1_ps(py));
    __m256 d = _mm256_add_ps(_mm256_mul_ps(dx, dx), _mm256_mul_ps(dy, dy));
    uint16_t outer = (uint16_t)_mm256_movemask_ps(_mm256_cmp_ps(d, _mm256_set1_ps(r2), _CMP_LE_OQ));
    uint16_t entry = (uint16_t)_mm256_movemask_ps(_mm256_cmp_ps(d, _mm256_set1_ps((float)MPF_ENTRY_SQ), _CMP_LE_OQ));
    return (mpf_masks){outer, (uint16_t)(entry & outer)};
}

__attribute__((target("avx512f")))
static inline mpf_masks mpf_aoi16(const float *xs, const float *ys,
    float px, float py, float r2) {
    __m512 dx = _mm512_sub_ps(_mm512_loadu_ps(xs), _mm512_set1_ps(px));
    __m512 dy = _mm512_sub_ps(_mm512_loadu_ps(ys), _mm512_set1_ps(py));
    __m512 d = _mm512_add_ps(_mm512_mul_ps(dx, dx), _mm512_mul_ps(dy, dy));
    uint16_t outer = _mm512_cmp_ps_mask(d, _mm512_set1_ps(r2), _CMP_LE_OQ);
    uint16_t entry = _mm512_cmp_ps_mask(d, _mm512_set1_ps((float)MPF_ENTRY_SQ), _CMP_LE_OQ);
    return (mpf_masks){outer, (uint16_t)(entry & outer)};
}
#else
#define MPF_X86_SIMD 0
#endif
#endif
