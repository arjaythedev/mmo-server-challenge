/* Loopback capacity fixture. Uses the same v1 login, reliable channel, MOVE
 * and USE as a player. The official tide-bot remains the gameplay referee. */
#include "guest_seed.h"
#include <endian.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#ifdef CROWD_STOCK_NAV
extern int score_chase_goal(float x, float y, float hot_x, float hot_y, float *to_x, float *to_y);
#endif
static unsigned chat_percent;
static const uint8_t chat_text[] = "Bonsoir!";
typedef struct {
    uint64_t nonce, cookie;
    uint32_t session, received, seq, last_tick, move_seq;
    unsigned index, stage, pending_len, last_tx;
    uint8_t pending[48];
    float x, y, target_x, target_y, offset_x, offset_y;
#ifdef CROWD_STOCK_NAV
    float hot_x, hot_y, waypoint_x, waypoint_y, dir_x, dir_y;
    unsigned has_waypoint, in_circle, steer_tick;
#endif
#ifdef CROWD_RAMP
    uint32_t destination, slack, trip, pause_until, strolling;
#endif
    unsigned chasing, last_use, move_epoch, speaks, next_chat, pending_chat;
    uint64_t chat_attempts, chat_lines, chat_echoes, chat_rejects;
    uint64_t ends, gaps, partial, bytes, records, results, errors;
#ifdef CROWD_STATE_DIGEST
    uint64_t state_sum, state_xor, tip_sum, tip_xor, tip_count[3];
    uint32_t last_tip_tick;
    uint64_t reliable_hash, reliable_chunks;
#endif
    uint64_t seen[4];
    uint32_t assembling;
    unsigned segments, parts;
} Guest;

#ifdef CROWD_ORACLE
static void audit_frame(Guest *, uint8_t, const uint8_t *, unsigned, uint32_t);
#endif
static uint64_t ns_now(void) {
    struct timespec time;
#ifdef CROWD_ORACLE
    clock_gettime(CLOCK_MONOTONIC_RAW, &time);
#else
    clock_gettime(CLOCK_MONOTONIC, &time);
#endif
    return (uint64_t)time.tv_sec * 1000000000 + time.tv_nsec;
}
static uint16_t u16(const uint8_t *p) {
    uint16_t v;
    memcpy(&v, p, 2);
    return le16toh(v);
}
static uint32_t u32(const uint8_t *p) {
    uint32_t v;
    memcpy(&v, p, 4);
    return le32toh(v);
}
#ifdef CROWD_STATE_DIGEST
/* Compare delivered records across spatial orderings. The viewer and tick
 * are part of each record's key, so moving a record changes the digest. */
static uint64_t mix_state(uint64_t value) {
    value ^= value >> 30;
    value *= UINT64_C(0xbf58476d1ce4e5b9);
    value ^= value >> 27;
    value *= UINT64_C(0x94d049bb133111eb);
    return value ^ (value >> 31);
}
static void digest_state(Guest *g, uint32_t tick, const uint8_t *rows, unsigned count) {
    uint64_t key = mix_state((uint64_t)g->index << 32 | tick);
    for (unsigned i = 0; i < count; ++i, rows += 13) {
        uint64_t id_x = (uint64_t)u32(rows + 4) << 32 | u32(rows);
        uint64_t flags_y = (uint64_t)rows[12] << 32 | u32(rows + 8);
        uint64_t hash = mix_state(mix_state(key ^ id_x) ^ flags_y);
        g->state_sum += hash;
        g->state_xor ^= hash;
    }
}
/* Compare the game effect independently of whether it used a full frame,
 * an inline reference or a peer ID patch. previous always belongs to the
 * same datagram and frame run. A byte lost in another segment cannot alias. */
static void digest_tip(Guest *g, uint32_t tick, const uint8_t *frame, const uint8_t *previous) {
    const uint8_t *b = frame + 3;
    unsigned len = u16(frame);
    uint32_t actor = g->session, hit = 0;
    unsigned encoding = 0;
    if (frame[2] == 0xa5 && len == 13 && u32(b + 8) == tick) {
        actor = u32(b);
        hit = u32(b + 4);
    } else if (frame[2] == 0x87 && len == 19 && (b[16] & 127)) {
        unsigned code = b[16] & 127;
        encoding = 1;
        if (code == 127 && previous && previous[2] == 0xa5 && u16(previous) >= 2 && u16(previous) <= 5) {
            uint32_t patch = 0;
            for (unsigned i = 0; i + 1 < u16(previous); ++i)
                patch |= (uint32_t)previous[3 + i] << (8 * i);
            hit = g->session ^ patch;
            encoding = 2;
        } else if (code >= 0x68 && code < 0x70) {
            hit = g->session ^ (code - 0x67);
        } else if (b[16] >= 0x70 && b[16] < 0x7f) {
            hit = UINT32_C(0xffff0000) + code - 0x70;
        } else if (code && code <= 103 && previous && previous[2] == 0x82 &&
                   u16(previous) >= 7 && u32(previous + 3) == tick) {
            unsigned rows = u16(previous + 7);
            if (code <= rows && u16(previous) == 7 + 13 * rows)
                hit = u32(previous + 9 + (rows - code) * 13);
        }
        if (b[16] & 128) {
            actor = hit;
            hit = g->session;
        }
    } else {
        return;
    }
    if (!actor || !hit || actor == hit || (actor != g->session && hit != g->session) ||
        (g->last_tip_tick == tick && g->tip_count[0]+g->tip_count[1]+g->tip_count[2])) {
        ++g->errors;
        return;
    }
    g->last_tip_tick = tick;
    ++g->tip_count[encoding];
    uint64_t key = mix_state((uint64_t)g->session << 32 | tick);
    uint64_t hash = mix_state(key ^ ((uint64_t)actor << 32 | hit));
    g->tip_sum += hash;
    g->tip_xor ^= hash;
}
#endif
static float f32(const uint8_t *p) {
    float v;
    uint32_t bits = u32(p);
    memcpy(&v, &bits, sizeof v);
    return v;
}
static void w16(uint8_t *p, uint16_t v) {
    v = htole16(v);
    memcpy(p, &v, 2);
}
static void w32(uint8_t *p, uint32_t v) {
    v = htole32(v);
    memcpy(p, &v, 4);
}
static void wf32(uint8_t *p, float v) {
    uint32_t bits;
    memcpy(&bits, &v, 4);
    w32(p, bits);
}
static void choose_offset(Guest *g, unsigned seed) {
    float angle = 6.2831853f * unit(seed + 15647);
    float radius = 300 * sqrtf(unit(seed + 187321));
    g->offset_x = radius * cosf(angle);
    g->offset_y = radius * sinf(angle);
}
static void guest_init(Guest *g, unsigned i, unsigned chase_percent) {
    g->index = i;
    g->speaks = unit(i+811) * 100 < chat_percent;
    g->next_chat = 80 + i%200;
    g->nonce = 0x8301140000ULL + i;
    g->seq = g->received = 1;
    g->last_tx = g->last_use = (unsigned)-100;
    g->chasing = is_chaser(i, chase_percent);
    choose_offset(g, i);
#ifdef CROWD_RAMP
    g->strolling = unit(i + 1241) >= 0.8f;
#endif
    g->target_x = 100 + 9800 * unit(i + 4204);
    g->target_y = 100 + 9800 * unit(i + 654321);
}
#ifdef CROWD_RAMP
extern int score_walk_goal(float x, float y, uint64_t seed, uint32_t *destination,
                           uint32_t *slack, float *to_x, float *to_y);

/* Approximate the referee's two non-chasing roles. Idle players occasionally
 * take a short walk. Wanderers follow a sequence of shared waypoint fields.
 * All steps use normal MOVE packets. No client writes a server position. */
static void walk(Guest *g, unsigned step, float *dx, float *dy) {
    *dx = *dy = 0;
    if (step < g->pause_until) return;
    unsigned draw = g->index + step * 0x9e3779b9u;
    if (g->has_waypoint) {
        float x = g->waypoint_x - g->x, y = g->waypoint_y - g->y;
        if (x*x + y*y < 36) {
            g->has_waypoint = 0;
            if (g->strolling) {
                g->pause_until = step + (unsigned)(100 * unit(draw + 1));
                return;
            }
        }
    }
    if (!g->has_waypoint) {
        if (g->strolling) {
            if (unit(draw) >= 0.002f) return;
            float angle = 6.2831853f * unit(draw + 1241);
            float d = 30 + 120 * unit(draw + 654321);
            g->waypoint_x = fminf(9950, fmaxf(50, g->x + d*cosf(angle)));
            g->waypoint_y = fminf(9950, fmaxf(50, g->y + d*sinf(angle)));
        } else {
            uint64_t seed = ((uint64_t)g->index << 32) | g->trip;
            int next = score_walk_goal(g->x, g->y, seed, &g->destination, &g->slack,
                                       &g->waypoint_x, &g->waypoint_y);
            if (next <= 0) {
                ++g->trip;
                g->destination = 0;
                g->pause_until = step + (unsigned)((next ? 40 : 100) * unit(draw + 1));
                return;
            }
        }
        g->has_waypoint = 1;
    }
    *dx = g->waypoint_x - g->x;
    *dy = g->waypoint_y - g->y;
}
#endif
#ifdef CROWD_QUAYS
extern void score_chase_stop(float x, float y, float hot_x, float hot_y, uint64_t seed,
                             float *to_x, float *to_y);
#endif
static int guest_direction(Guest *g, unsigned step, float *out_x, float *out_y) {
    unsigned epoch = (step + (g->index & 3)) / 4;
    float dx = g->target_x - g->x;
    float dy = g->target_y - g->y;
#ifdef CROWD_STOCK_NAV
    int steer = g->chasing;
#ifdef CROWD_RAMP
    if (!g->chasing) walk(g, step, &dx, &dy);
    steer = 1;
#endif
    if (steer) {
        if (g->steer_tick == step) return 0;
        g->steer_tick = step;
        if (g->chasing && !g->in_circle) {
            float ex = g->waypoint_x - g->x, ey = g->waypoint_y - g->y;
            if (!g->has_waypoint || ex*ex + ey*ey < 36) {
                g->has_waypoint = score_chase_goal(g->x, g->y, g->hot_x, g->hot_y,
                                                    &g->waypoint_x, &g->waypoint_y);
                g->in_circle = !g->has_waypoint;
#ifdef CROWD_QUAYS
                if (g->in_circle) {
                    uint64_t seed = ((uint64_t)g->index << 32) | g->trip++;
                    score_chase_stop(g->x, g->y, g->hot_x, g->hot_y, seed, &g->target_x, &g->target_y);
                    dx = g->target_x - g->x;
                    dy = g->target_y - g->y;
                }
#endif
            }
            if (g->has_waypoint) {
                dx = g->waypoint_x - g->x;
                dy = g->waypoint_y - g->y;
            }
        }
        float length = sqrtf(dx * dx + dy * dy);
        if (g->in_circle && length < 6) {
            dx = dy = 0;
        } else if (length > 0) {
            dx /= length;
            dy /= length;
        }
        int changed = fabsf(dx - g->dir_x) > 0.03f || fabsf(dy - g->dir_y) > 0.03f ||
                      ((dx != 0 || dy != 0) && g->dir_x == 0 && g->dir_y == 0);
        if (!changed && epoch == g->move_epoch) return 0;
        if (changed) {
            g->dir_x = dx;
            g->dir_y = dy;
        }
        *out_x = g->dir_x;
        *out_y = g->dir_y;
        g->move_epoch = epoch;
        return 1;
    }
#endif
    if (epoch == g->move_epoch) return 0;
    g->move_epoch = epoch;
    if (dx * dx + dy * dy < 18 * 18) {
        if (!g->chasing) {
            g->target_x = 100 + 9800 * unit(g->index + step);
            g->target_y = 100 + 9800 * unit(g->index + step + 32197);
        }
        dx = dy = 0;
    }
    *out_x = dx;
    *out_y = dy;
    return 1;
}

/* Keep the original five-byte name for comparisons with archived runs.
 * In the name test, every sixteen arrivals cover all legal lengths. */
static unsigned vary_names;
static unsigned guest_name(unsigned index, uint8_t *name) {
    if (!vary_names) {
        memcpy(name, "Guest", 5);
        return 5;
    }
    unsigned n = 1 + index % 16;
    for (unsigned i = 0; i < n; ++i) {
        name[i] = 'A' + (index + 11 * i) % 26;
        index /= 26;
    }
    return n;
}

static int guest_output(Guest *g, unsigned step, uint8_t *out) {
    if (g->stage < 2) {
        if (step - g->last_tx < 5)
            return 0;
        memset(out, 0, 32);
        out[0] = g->stage ? 3 : 1;
        memcpy(out + 1, &g->nonce, 8);
        memcpy(out + 9, &g->cookie, 8);
        g->last_tx = step;
        return g->stage ? 17 : 32;
    }
    if (g->pending_len && step - g->last_tx < 5)
        return 0;
    if (!g->pending_len) {
        if (g->stage == 2) {
            unsigned n = guest_name(g->index, g->pending + 4);
            w16(g->pending, 2 + n);
            g->pending[2] = 1;
            g->pending[3] = n;
            g->pending_len = 4 + n;
        } else {
            float dx, dy;
            if (!guest_direction(g, step, &dx, &dy)) return 0;
            uint8_t *p = g->pending;
            w16(p, 13);
            p[2] = 2;
            w32(p + 3, ++g->move_seq);
            wf32(p + 7, dx);
            wf32(p + 11, dy);
            g->pending_len = 15;
            if (step - g->last_use >= 100 + g->index % 41) {
                w16(p + 15, 5);
                p[17] = 3;
                w32(p + 18, g->move_seq);
                g->pending_len += 7;
                g->last_use = step;
            }
            if (g->speaks && step >= g->next_chat) {
                uint8_t *line = g->pending + g->pending_len;
                w16(line, 2 + sizeof chat_text - 1);
                line[2] = 0xaa;
                line[3] = 0;
                memcpy(line + 4, chat_text, sizeof chat_text - 1);
                g->pending_len += 4 + sizeof chat_text - 1;
                g->pending_chat = 1;
                g->next_chat = step + 200;
            }
        }
    }
    memset(out, 0, 21);
    out[0] = 5;
    w32(out + 1, g->session);
    w32(out + 5, g->received);
    w32(out + 13, g->seq + 1);
    out[18] = 1;
    w16(out + 19, 1);
    w32(out + 21, g->seq);
    w16(out + 25, g->pending_len);
    memcpy(out + 27, g->pending, g->pending_len);
    g->last_tx = step;
    return (int)g->pending_len + 27;
}
static void guest_frames(Guest *g, const uint8_t *p, unsigned n, int measured, uint32_t tick) {
#ifdef CROWD_STATE_DIGEST
    const uint8_t *previous = NULL;
#endif
    while (n >= 2 && u16(p)) {
        unsigned len = u16(p);
        if (len + 2 > n) {
            ++g->errors;
            return;
        }
        const uint8_t *b = p + 3;
#ifdef CROWD_ORACLE
        audit_frame(g, p[2], b, len - 1, tick);
#endif
#ifdef CROWD_STATE_DIGEST
        if (measured && (p[2] == 0xa5 || p[2] == 0x87))
            digest_tip(g, tick, p, previous);
        previous = p;
#endif
        switch (p[2]) {
        case 0x81:
            if (len < 18 || u32(b) != g->session) {
                ++g->errors;
                break;
            }
            g->stage = 3;
            g->x = f32(b + 8);
            g->y = f32(b + 12);
            break;
        case 0x82:
            if (len < 7 || len != 7u + 13u * u16(b + 4) || u32(b) != tick)
                ++g->errors;
            else if (measured) {
                unsigned count = u16(b + 4);
                g->records += count;
#ifdef CROWD_STATE_DIGEST
                digest_state(g, tick, b + 6, count);
#endif
            }
            break;
        case 0xab:
            if (len < 9 || b[0] != 0 || !b[5] || b[5] > 16 ||
                len != 7 + b[5] + sizeof chat_text - 1 ||
                memcmp(b + 6 + b[5], chat_text, sizeof chat_text - 1) != 0)
                ++g->errors;
            else if (measured) {
                ++g->chat_lines;
                g->chat_echoes += u32(b+1) == g->session;
            }
            break;
        case 0x88:
            if (measured && len == 3 && b[0] == 0xaa)
                ++g->chat_rejects;
            break;
        case 0x85:
            if (len != 15)
                ++g->errors;
            else if (measured)
                ++g->results;
            break;
        case 0x86:
            if (len != 17) {
                ++g->errors;
                break;
            }
            if (g->chasing) {
#ifdef CROWD_STOCK_NAV
                g->has_waypoint = g->in_circle = 0;
                g->hot_x = f32(b + 4);
                g->hot_y = f32(b + 8);
#endif
#ifdef CROWD_RAMP
                choose_offset(g, g->index + (u32(b) / 1200) * 0x9e3779b9u);
#endif
                g->target_x = f32(b + 4) + g->offset_x;
                g->target_y = f32(b + 8) + g->offset_y;
            }
            break;
        case 0x87:
            if (len != 19 || u32(b) != tick) {
                ++g->errors;
                break;
            }
            if (tick <= g->last_tick)
                break;
            if (measured) {
                ++g->ends;
                if (g->last_tick)
                    g->gaps += tick - g->last_tick - 1;
            }
            g->last_tick = tick;
            g->x = f32(b + 8);
            g->y = f32(b + 12);
            if (!(g->x >= 0 && g->x <= 10000 && g->y >= 0 && g->y <= 10000))
                ++g->errors;
            break;
        }
        p += len + 2;
        n -= len + 2;
    }
}
static void guest_input(Guest *g, const uint8_t *p, unsigned n, int measured) {
    if (!n)
        return;
    if (measured)
        g->bytes += n;
    if (p[0] == 2 && n == 17 && !memcmp(p + 1, &g->nonce, 8) && g->stage < 2) {
        memcpy(&g->cookie, p + 9, 8);
        g->stage = 1;
        g->last_tx = (unsigned)-100;
        return;
    }
    if (p[0] == 4 && n == 13 && !memcmp(p + 1, &g->nonce, 8) && g->stage < 2) {
        g->session = u32(p + 9);
        g->stage = 2;
        g->last_tx = (unsigned)-100;
        return;
    }
    if ((p[0] == 2 || p[0] == 4) && n >= 9 && !memcmp(p + 1, &g->nonce, 8))
        return;
    if (p[0] == 6 && n == 5 && u32(p + 1) == g->session) {
        ++g->errors;
        g->stage = 4;
        return;
    }
    if (p[0] == 6 && n == 5)
        return;
    if (p[0] != 5 || n < 21 || n > 1400 || u32(p + 1) != g->session || p[17] >= p[18]) {
        ++g->errors;
        return;
    }
    uint32_t ack = u32(p + 5), tick = u32(p + 9);
    if (tick > g->assembling || !g->segments) {
        if (measured && g->segments && g->parts != g->segments)
            ++g->partial;
        g->assembling = tick;
        g->segments = p[18];
        g->parts = 0;
        memset(g->seen, 0, sizeof g->seen);
    }
    if (tick == g->assembling) {
        uint64_t bit = UINT64_C(1) << (p[17] % 64);
        if (p[18] != g->segments)
            ++g->errors;
        if (!(g->seen[p[17] / 64] & bit)) {
            g->seen[p[17] / 64] |= bit;
            ++g->parts;
        }
    }
    if (ack == g->seq + 1 && g->pending_len) {
        g->seq = ack;
        if (measured) g->chat_attempts += g->pending_chat;
        g->pending_chat = 0;
        g->pending_len = 0;
    }
    unsigned nrel = u16(p + 19);
    p += 21;
    n -= 21;
    while (nrel--) {
        if (n < 6 || u16(p + 4) > n - 6) {
            ++g->errors;
            return;
        }
        unsigned len = u16(p + 4);
        if (u32(p) == g->received) {
#ifdef CROWD_STATE_DIGEST
            if (measured) {
                uint64_t hash = mix_state((uint64_t)g->session << 32 | tick) ^ u32(p);
                for (unsigned i = 0; i < len; ++i)
                    hash = (hash ^ p[6 + i]) * UINT64_C(0x100000001b3);
                g->reliable_hash += mix_state(hash);
                ++g->reliable_chunks;
            }
#endif
            guest_frames(g, p + 6, len, measured, tick);
            ++g->received;
        }
        p += 6 + len;
        n -= 6 + len;
    }
    guest_frames(g, p, n, measured, tick);
}
