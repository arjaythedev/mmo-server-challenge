/* Deterministic client draws shared by the replay and its offline census. */
#ifndef CASINO_GUEST_SEED_H
#define CASINO_GUEST_SEED_H
#include <stdint.h>

static inline float unit(uint32_t n) {
    n ^= n >> 16;
    n *= 0x7feb352d;
    n ^= n >> 15;
    n *= 0x846ca68b;
    n ^= n >> 16;
    return (n >> 8) * (1.f / 16777216.f);
}

static inline int is_chaser(unsigned index, unsigned percent) {
    return unit(index + 1241) * 100 < percent;
}
#endif
