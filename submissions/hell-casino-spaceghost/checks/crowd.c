// Match Doom's stable ascending scale order, including both list links.
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

typedef struct sprite {
    struct sprite *prev, *next;
    int32_t scale;
} vissprite_t;
#include "../doom/engine/crowd.h"

static int compare(const void *a, const void *b) {
    const vissprite_t *p = *(vissprite_t *const *)a, *q = *(vissprite_t *const *)b;
    if (p->scale != q->scale) return p->scale > q->scale ? 1 : -1;
    return (p > q) - (p < q);
}

static void check(int count, uint32_t mask, uint32_t offset) {
    static vissprite_t sprites[65536 + 4096], *reference[65536 + 4096];
    vissprite_t head;
    uint32_t x = 42;
    for (int i = 0; i < count; ++i) {
        x = 1664525 * x + 1013904223;
        sprites[i].scale = (int32_t)((x & mask) ^ offset);
        reference[i] = &sprites[i];
    }
    qsort(reference, count, sizeof(*reference), compare);
    casino_sort_sprites(sprites, count, &head);
    const vissprite_t *p = &head;
    for (int i = 0; i < count; ++i) {
        assert(p->next == reference[i]);
        assert(p->next->prev == p);
        p = p->next;
    }
    assert(p->next == &head && head.prev == p);
}

int main(void) {
    const int sizes[] = {0,1,2,11,127,128,129,1025,28000,65536 + 4096};
    for (size_t i = 0; i < sizeof(sizes)/sizeof(*sizes); ++i) {
        check(sizes[i], 0, INT32_MAX);
        check(sizes[i], 0x00000f00, 0xc000f0ff);
        check(sizes[i], 0x0007ffff, 0);
        check(sizes[i], UINT32_MAX, 0);
    }
    puts("Stable sprite sort agrees with the reference, 0 to 69,632 sprites.");
}
