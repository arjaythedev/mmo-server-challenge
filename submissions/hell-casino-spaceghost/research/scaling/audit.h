/* During small replays, compare every directed pair with both players' exact
 * post-move TICK_END. This oracle does not use the server's spatial index. */
typedef struct {
    uint32_t named, seen, inside, outside, retired, leave_due;
    float x, y;
} Pair;
static Pair *pairs;
static unsigned *owners;
static uint64_t comparisons;
static _Atomic uint64_t audit_errors;
static void audit_error(const char *why, unsigned observer, uint32_t subject, uint32_t tick) {
    if (audit_errors++ < 6)
        fprintf(stderr, "tick %u observer %u subject %u: %s\n", tick, observer, subject, why);
}
static Pair *pair_for(Guest *p, uint32_t id, uint32_t tick) {
    unsigned j = owners[id % 65536];
    if (!j) {
        audit_error("unknown session", p->index, id, tick);
        return NULL;
    }
    return &pairs[p->index * count + j - 1];
}
static void audit_frame(Guest *p, uint8_t op, const uint8_t *b, unsigned size, uint32_t tick) {
    if (!pairs)
        return;
    if (op == 0x84 && size >= 5) {
        uint32_t id = u32(b);
        Pair *v = pair_for(p, id, tick);
        if (v)
            v->named = id;
    } else if (op == 0x83 && size >= 6 && size == 6u + 4u * u16(b + 4)) {
        for (unsigned i = 0; i < u16(b + 4); i++) {
            uint32_t id = u32(b + 6 + 4 * i);
            /* A reconnected guest may already own the low bits of a different ID. */
            if (reconnect_step && tick >= reconnect_step && tick <= reconnect_step + 4) {
                Pair *row = &pairs[p->index * count];
                for (unsigned j = 0; j < count; j++) {
                    if (row[j].retired == id) {
                        row[j].retired = 0;
                        if (row[j].named == id)
                            row[j].named = 0;
                        break;
                    }
                }
            }
            Pair *v = pair_for(p, id, tick);
            if (v && v->named == id)
                v->named = 0;
        }
    } else if (op == 0x82 && size >= 6 && size == 6u + 13u * u16(b + 4)) {
        for (unsigned i = 0; i < u16(b + 4); i++) {
            const uint8_t *row = b + 6 + 13 * i;
            uint32_t id = u32(row);
            Pair *v = pair_for(p, id, tick);
            if (!v)
                continue;
            if (v->named != id || id == p->session || (tick && v->seen == tick))
                audit_error("STATE before INFO, self or duplicate", p->index, id, tick);
            v->seen = tick;
            v->x = f32(row + 4);
            v->y = f32(row + 8);
        }
    }
}
static void audit_tick(uint32_t tick) {
    if (!pairs)
        return;
    for (unsigned i = 0; i < count; i++) {
        Guest *p = &guests[i];
        if (p->stage >= 2)
            owners[p->session % 65536] = i + 1;
        if (p->stage != 3 || p->last_tick != tick)
            continue;
        for (unsigned j = 0; j < count; j++) {
            Guest *q = &guests[j];
            Pair *v = &pairs[i * count + j];
            if (v->retired && tick >= v->leave_due) {
                audit_error("disconnected session still visible", i, v->retired, tick);
                v->retired = 0;
            }
            if (i == j || q->stage != 3 || q->last_tick != tick)
                continue;
            float dx = p->x - q->x, dy = p->y - q->y, d2 = dx * dx + dy * dy;
            v->inside = d2 <= 150 * 150 ? v->inside + 1 : 0;
            v->outside = d2 > 155 * 155 ? v->outside + 1 : 0;
            if (v->seen == tick && (v->x != q->x || v->y != q->y || d2 > 155 * 155))
                audit_error("inexact or out-of-range position", i, q->session, tick);
            if ((d2 <= 50 * 50 && v->seen != tick) || (v->inside >= 4 && tick - v->seen >= 4))
                audit_error("missed near or far deadline", i, q->session, tick);
            if (v->outside >= 4 && v->named == q->session)
                audit_error("missing LEAVE", i, q->session, tick);
            ++comparisons;
        }
    }
}
