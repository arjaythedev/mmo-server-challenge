// SPDX-License-Identifier: GPL-2.0-or-later
// Sort projected Doom sprites by signed fixed-point scale, far to near.
// Append equal keys in projection order, including on top of another
// passenger or the dealer. No per-frame allocation or comparison sort.
#include <stdint.h>

static void casino_sort_sprites(vissprite_t *sprites, int count, vissprite_t *head) {
    head->prev = head->next = head;
    if (!count) return;
    uint32_t different = 0;
    for (int i = 0; i < count; ++i) {
        different |= (uint32_t)sprites[i].scale ^ (uint32_t)sprites[0].scale;
        sprites[i].next = &sprites[i+1];
    }
    sprites[count-1].next = NULL;
    vissprite_t *first = sprites;
    for (int shift = 0; shift < 32; shift += 8) {
        if (!((different >> shift) & 255)) continue;
        vissprite_t *bucket[256], *tail[256] = {0};
        for (vissprite_t *p = first; p; p = p->next) {
            uint32_t key = (uint32_t)p->scale ^ UINT32_C(0x80000000);
            int b = (key >> shift) & 255;
            if (tail[b]) tail[b]->next = p;
            else bucket[b] = p;
            tail[b] = p;
        }
        vissprite_t **next = &first;
        for (int b = 0; b < 256; ++b) {
            if (!tail[b]) continue;
            *next = bucket[b];
            next = &tail[b]->next;
        }
        *next = NULL;
    }
    head->next = first;
    vissprite_t *last = head;
    for (vissprite_t *p = first; p; p = p->next) {
        p->prev = last;
        last = p;
    }
    last->next = head;
    head->prev = last;
}
