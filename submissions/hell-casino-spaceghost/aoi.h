#ifndef HELLCASINO_AOI_H
#define HELLCASINO_AOI_H
#include <stdint.h>

/* Resolve the port loop and both radius scans for the host once. Keep
 * the scans separate so flattening won't duplicate their inner loops,
 * reliable queues and growth paths throughout the same large function. */
#if defined(__x86_64__) && defined(__ELF__) && defined(__GLIBC__) && \
    defined(__GNUC__) && !defined(__clang__) && __GNUC__ >= 11
#define HELL_FANOUT_ATTRIBUTES flatten, target_clones("arch=x86-64-v3", "default")
#define HELL_SCAN_ATTRIBUTES noinline, HELL_FANOUT_ATTRIBUTES
#else
#define HELL_FANOUT_ATTRIBUTES
#define HELL_SCAN_ATTRIBUTES noinline
#endif

#ifdef __SSE2__
#include <immintrin.h>
#endif

/* Bit i selects wire row i. The fallback reads only the supplied rows. */
static __attribute__((noinline)) uint32_t circle_mask_base(
    const float *xs, const float *ys, int count, float x, float y, float radius) {
    uint32_t mask = 0;
    int i = 0;
    const float squared = radius * radius;
#ifdef __SSE2__
    const __m128 cx = _mm_set1_ps(x), cy = _mm_set1_ps(y), limit = _mm_set1_ps(squared);
    for (; i + 4 <= count; i += 4) {
        __m128 dx = _mm_sub_ps(_mm_loadu_ps(xs + i), cx);
        __m128 dy = _mm_sub_ps(_mm_loadu_ps(ys + i), cy);
        __m128 d2 = _mm_add_ps(_mm_mul_ps(dx, dx), _mm_mul_ps(dy, dy));
        mask |= (uint32_t)_mm_movemask_ps(_mm_cmple_ps(d2, limit)) << i;
    }
#endif
    for (; i < count; ++i) {
        float dx = xs[i] - x, dy = ys[i] - y;
        if (dx * dx + dy * dy <= squared) mask |= UINT32_C(1) << i;
    }
    return mask;
}

#if defined(__SSE2__) && (defined(__GNUC__) || defined(__clang__))
/* Load one vector for short edges, or all four without a branch per
 * vector for wider edges. Both coordinate arrays have 31 spare floats
 * and the result is clipped to exactly the requested number of bits. */
__attribute__((target("avx2")))
static inline uint32_t eight_hits(const float *xs, const float *ys,
                                  __m256 cx, __m256 cy, __m256 limit) {
    __m256 dx = _mm256_sub_ps(_mm256_loadu_ps(xs), cx);
    __m256 dy = _mm256_sub_ps(_mm256_loadu_ps(ys), cy);
    __m256 d2 = _mm256_add_ps(_mm256_mul_ps(dx, dx), _mm256_mul_ps(dy, dy));
    return (uint32_t)_mm256_movemask_ps(_mm256_cmp_ps(d2, limit, _CMP_LE_OQ));
}

__attribute__((target("avx2")))
static inline uint32_t strip_mask_avx2(const float *xs, const float *ys, int count,
                                       float x, float y, float radius) {
    const __m256 cx = _mm256_set1_ps(x), cy = _mm256_set1_ps(y);
    const __m256 limit = _mm256_set1_ps(radius * radius);
    uint32_t mask = eight_hits(xs, ys, cx, cy, limit);
    if (count > 8) {
        mask |= eight_hits(xs + 8, ys + 8, cx, cy, limit) << 8;
        mask |= eight_hits(xs + 16, ys + 16, cx, cy, limit) << 16;
        mask |= eight_hits(xs + 24, ys + 24, cx, cy, limit) << 24;
    }
    return mask & (UINT32_MAX >> (32-count));
}
#endif

static inline uint32_t strip_mask(const float *xs, const float *ys, int count,
                                  float x, float y, float radius) {
    if (count <= 0) return 0;
#if defined(__SSE2__) && (defined(__GNUC__) || defined(__clang__))
# if !defined(__AVX2__)
    if (__builtin_cpu_supports("avx2"))
# endif
        return strip_mask_avx2(xs, ys, count, x, y, radius);
#endif
    return circle_mask_base(xs, ys, count, x, y, radius);
}

static inline void warm_session(const void *p) {
    __builtin_prefetch(p, 0, 3);
    __builtin_prefetch((const char *)p + 64, 0, 3);
}

static inline int first_set_bit(uint32_t mask) {
    return mask ? __builtin_ctz(mask) : 32;
}
#endif
