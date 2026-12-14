// Guest card cases live on the scoring server. A private reclaim ticket survives
// a browser reconnect. Only detached cases occupy the bounded return shelf.
#pragma once
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/random.h>

enum { CASE_CARDS = 52, CASE_BYTES = 122, CASE_SHELF = 4096 };
typedef struct CardCase CardCase;
struct CardCase {
    uint32_t owner;
    uint8_t key[16], xp[CASE_CARDS], sources[CASE_CARDS], selected;
    CardCase *next;
};
static CardCase *cases_live[65536], *cases_shelf, *cases_tail;
static unsigned cases_saved;

static inline CardCase *case_for(uint32_t id) {
    CardCase *c = cases_live[id & 65535];
    return c && c->owner == id ? c : NULL;
}
static inline CardCase *case_award(uint32_t id, unsigned card, unsigned source) {
    if (card >= CASE_CARDS || source > 1)
        return NULL;
    CardCase *c = case_for(id);
    if (!c) {
        c = calloc(1, sizeof(*c));
        if (!c)
            return NULL;
        if (getrandom(c->key, sizeof(c->key), 0) != (ssize_t)sizeof(c->key)) {
            free(c);
            return NULL;
        }
        c->owner = id;
        c->selected = card;
        cases_live[id & 65535] = c;
    }
    if (c->xp[card] < 15)
        c->xp[card]++;
    c->sources[card] |= 1u << source;
    return c;
}
static inline void case_gain(uint32_t id, unsigned card, unsigned source) {
    (void)case_award(id, card, source);
}
static inline int case_power(uint32_t id, unsigned suit) {
    CardCase *c = case_for(id);
    if (!c || c->selected / 13 != suit)
        return 0;
    return 1 + (c->xp[c->selected] - 1) / 4 + (c->selected % 13 >= 9);
}
static inline void case_depart(uint32_t id) {
    CardCase *c = case_for(id);
    if (!c)
        return;
    cases_live[id & 65535] = NULL;
    c->owner = 0;
    if (cases_tail)
        cases_tail->next = c;
    else
        cases_shelf = c;
    cases_tail = c;
    if (++cases_saved > CASE_SHELF) {
        CardCase *old = cases_shelf;
        cases_shelf = old->next;
        free(old);
        cases_saved--;
    }
}
static inline void case_restore(uint32_t id, const uint8_t *key) {
    if (case_for(id))
        return;
    CardCase *prev = NULL;
    for (CardCase *c = cases_shelf; c; prev = c, c = c->next) {
        if (memcmp(c->key, key, 16))
            continue;
        if (prev)
            prev->next = c->next;
        else
            cases_shelf = c->next;
        if (c == cases_tail)
            cases_tail = prev;
        c->next = NULL;
        cases_saved--;
        c->owner = id;
        cases_live[id & 65535] = c;
        break;
    }
}
static inline uint8_t case_train(uint32_t id) {
    CardCase *c = case_for(id);
    if (!c || c->xp[c->selected] >= 15)
        return 255;
    c->xp[c->selected]++;
    return c->selected;
}
static inline void case_select(uint32_t id, unsigned card) {
    CardCase *c = case_for(id);
    if (c && card < CASE_CARDS && c->xp[card])
        c->selected = card;
}
static inline void case_pack(uint32_t id, uint8_t *out, uint8_t found) {
    CardCase *c = case_for(id);
    memset(out, 0, CASE_BYTES);
    out[0] = 255;
    out[1] = found;
    if (!c)
        return;
    out[0] = c->selected;
    memcpy(out + 2, c->key, 16);
    memcpy(out + 18, c->xp, 52);
    memcpy(out + 70, c->sources, 52);
}
