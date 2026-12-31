// Collision and landmarks are authored once for the server and both native maps.
#pragma once
#include <math.h>
#include <stdbool.h>
#include <stdint.h>
typedef struct {
    float x, y;
} DistrictPoint;
typedef struct {
    int x, y, xx, yy;
} DistrictRect;
#define BOUNDS(x, y, xx, yy) enum { DISTRICT_X = x, DISTRICT_Y = y, DISTRICT_XX = xx, DISTRICT_YY = yy };
#define LAND(x, y)
#define CACHE(x, y)
#define EXIT(x, y)
#define PIER(x, y, xx, yy)
#include "basin.h"
#undef BOUNDS
#undef PIER
#define BOUNDS(x, y, xx, yy)
#define PIER(x, y, xx, yy) {x, y, xx, yy},
static const DistrictRect district_piers[] = {
#include "basin.h"
};
#undef PIER
#define PIER(x, y, xx, yy)
#undef LAND
#define LAND(x, y) {x, y},
static const DistrictPoint district_marks[] = {
#include "basin.h"
};
#undef LAND
#define LAND(x, y)
#undef CACHE
#define CACHE(x, y) {x, y},
static const DistrictPoint district_caches[] = {
#include "basin.h"
};
#undef CACHE
#define CACHE(x, y)
#undef EXIT
#define EXIT(x, y) {x, y}
static const DistrictPoint district_lift =
#include "basin.h"
    ;
#undef PIER
#undef BOUNDS
#undef LAND
#undef CACHE
#undef EXIT
enum {
    MARKS = sizeof(district_marks) / sizeof(*district_marks),
    CACHES = sizeof(district_caches) / sizeof(*district_caches),
    DEAD_MAX = 12,
    GRID_W = (DISTRICT_XX - DISTRICT_X) / 64,
    GRID_H = (DISTRICT_YY - DISTRICT_Y) / 64,
    GRID_N = GRID_W * GRID_H,
    DISTRICT_TICKS = 4800,
    DISTRICT_BASE = 60
};
static inline bool district_open(float x, float y, float pad) {
    if (x < DISTRICT_X + pad || x > DISTRICT_XX - pad || y < DISTRICT_Y + pad || y > DISTRICT_YY - pad)
        return false;
    for (unsigned i = 0; i < sizeof(district_piers) / sizeof(*district_piers); i++) {
        const DistrictRect *r = &district_piers[i];
        if (x > r->x - pad && x < r->xx + pad && y > r->y - pad && y < r->yy + pad)
            return false;
    }
    return true;
}
static inline bool district_clear(float x, float y, float tx, float ty) {
    for (unsigned i = 0; i < sizeof(district_piers) / sizeof(*district_piers); i++) {
        DistrictRect r = district_piers[i];
        float near = 0, far = 1;
        float p[] = {x, y}, d[] = {tx - x, ty - y}, lo[] = {r.x, r.y}, hi[] = {r.xx, r.yy};
        for (int k = 0; k < 2; k++) {
            if (!d[k]) {
                if (p[k] < lo[k] || p[k] > hi[k]) {
                    near = 2;
                    break;
                }
            } else {
                float a = (lo[k] - p[k]) / d[k], b = (hi[k] - p[k]) / d[k];
                near = fmaxf(near, fminf(a, b));
                far = fminf(far, fmaxf(a, b));
            }
        }
        if (near <= far)
            return false;
    }
    return true;
}
static inline int district_cell(float x, float y) {
    int col = (int)((x - DISTRICT_X) / 64), row = (int)((y - DISTRICT_Y) / 64);
    return col >= 0 && col < GRID_W && row >= 0 && row < GRID_H ? row * GRID_W + col : -1;
}
static inline DistrictPoint district_center(int cell) {
    return (DistrictPoint){DISTRICT_X + 32 + (cell % GRID_W) * 64,
                           DISTRICT_Y + 32 + (cell / GRID_W) * 64};
}
typedef struct {
    Fighter body;
    uint8_t kind, tag;
    uint32_t bite;
} DeckDead;
typedef struct {
    uint32_t rng, next_spawn, next_pay;
    uint16_t kills, earned;
    uint8_t cargo[2], caches, wave, serial, drop;
    int16_t drop_x, drop_y;
    bool return_ready;
    float last_y;
    int target;
    int16_t route[GRID_N];
    DeckDead dead[DEAD_MAX];
} District;
static inline unsigned district_roll(District *d, unsigned limit) {
    uint32_t x = d->rng;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    d->rng = x;
    return x % limit;
}
static inline void district_flow(District *d, int target) {
    if (target == d->target)
        return;
    d->target = target;
    memset(d->route, 0xff, sizeof(d->route));
    if (target < 0)
        return;
    int16_t fifo[GRID_N];
    int head = 0, tail = 0;
    fifo[tail++] = target;
    d->route[target] = target;
    while (head < tail) {
        int at = fifo[head++];
        const int offsets[] = {-GRID_W, GRID_W, -1, 1};
        for (unsigned k = 0; k < 4; k++) {
            int n = at + offsets[k];
            if (n < 0 || n >= GRID_N || (k >= 2 && n / GRID_W != at / GRID_W) || d->route[n] >= 0)
                continue;
            DistrictPoint to = district_center(n), from = district_center(at);
            if (!district_open(to.x, to.y, 8) || !district_clear(from.x, from.y, to.x, to.y))
                continue;
            d->route[n] = at;
            fifo[tail++] = n;
        }
    }
}
