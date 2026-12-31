/* Compare each observer with every post-move TICK_END, independently of the
 * server's spatial index. Audit everyone in a small room or sample observers
 * across the admission order and all sixteen sockets in a large one. */
typedef struct {
    uint32_t named, seen, inside, outside, retired, leave_due;
    float x, y;
} Pair;
static Pair **pairs;
static unsigned *owners;
static unsigned observers, observing_chasers;
static uint64_t comparisons, near_checks, far_checks;
static _Atomic uint64_t audit_errors;
static void audit_start(unsigned viewers) {
    if (!viewers)
        return;
    if (viewers > 512 || viewers > count) {
        fprintf(stderr, "Use AUDIT_VIEWERS between 1 and min(512, CROWD) for a sample.\n");
        abort();
    }
    pairs = calloc(count, sizeof *pairs);
    owners = calloc(65536, sizeof *owners);
    if (!pairs || !owners)
        abort();
    observers = viewers;
    for (unsigned k = 0; k < viewers; ++k) {
        unsigned first = count * k / viewers, stop = count * (k + 1) / viewers;
        unsigned i = first + (stop - first) / 2;
        if (single_port == 16 && stop - first >= 16) {
            i -= 8;
            i += (k - i) & 15; /* guest i is on port i % 16 */
        }
        pairs[i] = calloc(count, sizeof **pairs);
        if (!pairs[i]) abort();
        observing_chasers += guests[i].chasing;
    }
}

/* Run once at the tick boundary. Clearing rows and columns concurrently
 * in the sixteen input callbacks would race at their intersections. */
static void audit_reconnect(unsigned tick) {
    if (!pairs || tick != reconnect_step)
        return;
    for (unsigned i = 0; i < count; ++i) {
        if (!pairs[i]) continue;
        if (i % reconnect_stride == 0 && guests[i].stage == 3) {
            memset(pairs[i], 0, count * sizeof **pairs);
            continue;
        }
        for (unsigned j = 0; j < count; j += reconnect_stride) {
            if (guests[j].stage != 3) continue;
            Pair *v = &pairs[i][j];
            if (v->named == guests[j].session) {
                v->retired = v->named;
                v->leave_due = tick + 4;
            }
            v->inside = v->outside = v->seen = 0;
        }
    }
}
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
    return &pairs[p->index][j - 1];
}
static void audit_frame(Guest *p, uint8_t op, const uint8_t *b, unsigned size, uint32_t tick) {
    if (!pairs || !pairs[p->index])
        return;
    if (op == 0x84) {
        if (size < 5) {
            audit_error("short INFO", p->index, 0, tick);
            return;
        }
        uint32_t id = u32(b);
        Pair *v = pair_for(p, id, tick);
        if (v) {
            uint8_t name[16];
            unsigned n = guest_name(owners[id % 65536] - 1, name);
            if (size != 5 + n || b[4] != n || memcmp(b + 5, name, n))
                audit_error("INFO name differs from HELLO", p->index, id, tick);
            v->named = id;
        }
    } else if (op == 0x83 && size >= 6 && size == 6u + 4u * u16(b + 4)) {
        for (unsigned i = 0; i < u16(b + 4); i++) {
            uint32_t id = u32(b + 6 + 4 * i);
            /* A reconnected guest may already own the low bits of a different ID. */
            if (reconnect_step && tick >= reconnect_step && tick <= reconnect_step + 4) {
                Pair *row = pairs[p->index];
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
        if (!pairs[i] || p->stage != 3 || p->last_tick != tick)
            continue;
        for (unsigned j = 0; j < count; j++) {
            Guest *q = &guests[j];
            Pair *v = &pairs[i][j];
            if (v->retired && tick >= v->leave_due) {
                audit_error("disconnected session still visible", i, v->retired, tick);
                v->retired = 0;
            }
            if (i == j || q->stage != 3 || q->last_tick != tick)
                continue;
            float dx = p->x - q->x, dy = p->y - q->y, d2 = dx * dx + dy * dy;
            v->inside = d2 <= 150 * 150 ? v->inside + 1 : 0;
            v->outside = d2 > 155 * 155 ? v->outside + 1 : 0;
            if (v->seen == tick && (v->named != q->session || v->x != q->x || v->y != q->y || d2 > 155 * 155))
                audit_error("inexact or out-of-range position", i, q->session, tick);
            near_checks += d2 <= 50 * 50;
            far_checks += d2 > 50 * 50 && v->inside >= 4;
            if ((d2 <= 50 * 50 && v->seen != tick) || (v->inside >= 4 && tick - v->seen >= 4))
                audit_error("missed near or far deadline", i, q->session, tick);
            if (v->outside >= 4 && v->named == q->session)
                audit_error("missing LEAVE", i, q->session, tick);
            ++comparisons;
        }
    }
}
