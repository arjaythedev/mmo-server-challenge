// Private, fixed-tick arcade rounds. Only two enrolled fighter IDs can be recipients.
// The public MOVE/STATE contract has no arena entity, aim, damage or wallet fields.
#pragma once
#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "linux.h"
#include "captures.h"

typedef enum { CONTACT, RAY, FAN, ROCKET, PLASMA, NOVA, ORB, SHRINK, MINE, ICE, EXPAND } ShotKind;
typedef struct {
    ShotKind kind;
    unsigned damage, recovery, reach, radius;
} ArcadeGun;
#define ARM(name, kind, dmg, delay, reach, radius) {kind, dmg, delay, reach, radius},
static const ArcadeGun arcade_guns[] = {
#include "arsenal.h"
};
#undef ARM
enum { GUN_COUNT = sizeof(arcade_guns) / sizeof(arcade_guns[0]), ROUND_TICKS = 900, ARENA_BYTES = 48 };
typedef struct {
    float x, y, z, dx, dy, dz;
    uint8_t gun;
    unsigned age;
    bool on;
} ArcadeShot;
typedef struct {
    uint32_t id, input_at, cool_until;
    float x, y;
    uint16_t yaw;
    int8_t pitch;
    uint8_t hp, skin, gun, buttons, shots, slow, tiny, large, edge[4];
    ArcadeShot shot;
} Fighter;
#include "district.h"
typedef struct {
    char name[33];
    uint32_t annex, layer;
    uint8_t hosted;
} ArenaAddress;
typedef struct ArenaRound ArenaRound;
struct ArenaRound {
    ArenaRound *next, *prev, *waiting;
    uint32_t number, born;
    ArenaAddress room;
    uint8_t site, stake, phase;
    Fighter f[2];
    District *district;
};
typedef int (*ArenaCash)(uint32_t, int);
typedef void (*ArenaSend)(uint32_t, uint8_t *);
static ArenaRound *arena_rounds, *arena_by_slot[65536], *arena_waiting[256];
static uint32_t arena_serial;
static const unsigned arena_stakes[] = {0, 5, 25};
static const float turn_radians = 6.28318530718f / 65536.0f;

static ArenaRound *arena_for(uint32_t id) {
    ArenaRound *r = arena_by_slot[id & 65535];
    return r && id && (r->f[0].id == id || r->f[1].id == id) ? r : NULL;
}
static bool arena_member(uint32_t id) {
    return arena_rounds && arena_for(id) != NULL;
}
static unsigned arena_bin(const ArenaAddress *room, unsigned site, unsigned stake) {
    uint32_t hash = room->annex ^ room->layer ^ room->hosted ^ site * 71 ^ stake * 53;
    for (const char *c = room->name; *c; c++)
        hash = (hash ^ (uint8_t)*c) * 16777619u;
    return hash & 255;
}
static bool same_arena_address(const ArenaAddress *a, const ArenaAddress *b) {
    return a->annex == b->annex && a->layer == b->layer && a->hosted == b->hosted &&
           strcmp(a->name, b->name) == 0;
}
static void arena_unqueue(ArenaRound *r) {
    ArenaRound **link = &arena_waiting[arena_bin(&r->room, r->site, r->stake)];
    while (*link && *link != r)
        link = &(*link)->waiting;
    if (*link)
        *link = r->waiting;
}
static void arena_send_state(ArenaRound *r, unsigned side, uint32_t now, unsigned phase,
                             unsigned result, ArenaSend send) {
    Fighter *a = &r->f[side], *b = &r->f[1 - side];
    if (!a->id)
        return;
    uint8_t v[DISTRICT_BASE + 8 * DEAD_MAX] = {0};
    wire_write_le(v, r->number, 4);
    wire_write_le(v + 4, now, 4);
    v[8] = phase;
    v[9] = r->site;
    v[10] = r->stake;
    v[11] = result;
    v[12] = a->hp;
    v[13] = b->hp;
    v[14] = a->skin;
    v[15] = b->skin;
    v[16] = a->gun;
    v[17] = b->gun;
    v[18] = a->shots;
    v[19] = b->shots;
    Fighter *pair[2] = {a, b};
    for (unsigned i = 0; i < 2; i++) {
        Fighter *f = pair[i];
        wire_write_le(v + 20 + 4 * i, (uint16_t)(int16_t)lroundf(f->x), 2);
        wire_write_le(v + 22 + 4 * i, (uint16_t)(int16_t)lroundf(f->y), 2);
        wire_write_le(v + 32 + 5 * i, (uint16_t)(int16_t)lroundf(f->shot.x), 2);
        wire_write_le(v + 34 + 5 * i, (uint16_t)(int16_t)lroundf(f->shot.y), 2);
        wire_write_le(v + 44 + 2 * i, (uint16_t)(int16_t)lroundf(f->shot.z), 2);
        v[36 + 5 * i] = f->shot.on ? f->shot.gun + 1 : 0;
    }
    wire_write_le(v + 28, b->yaw, 2);
    unsigned age = now - r->born;
    wire_write_le(v + 30, age < ROUND_TICKS ? ROUND_TICKS - age : 0, 2);
    v[42] = (a->slow ? 1 : 0) | (a->tiny ? 2 : 0) | (a->large ? 4 : 0);
    v[43] = (b->slow ? 1 : 0) | (b->tiny ? 2 : 0) | (b->large ? 4 : 0);
    if (r->district) {
        District *d = r->district;
        v[48] = d->wave;
        v[49] = d->caches;
        v[50] = d->cargo[side];
        v[51] = d->earned;
        v[52] = b->id != 0;
        v[53] = d->drop;
        wire_write_le(v + 54, (uint16_t)d->drop_x, 2);
        wire_write_le(v + 56, (uint16_t)d->drop_y, 2);
        v[58] = d->kills > 255 ? 255 : d->kills;
        wire_write_le(v + 30, age < DISTRICT_TICKS ? DISTRICT_TICKS - age : 0, 2);
        for (unsigned i = 0; i < DEAD_MAX; i++) {
            DeckDead *z = &d->dead[i];
            if (!z->body.hp)
                continue;
            uint8_t *m = v + DISTRICT_BASE + v[59]++ * 8;
            m[0] = z->tag;
            m[1] = z->kind;
            wire_write_le(m + 2, (uint16_t)(int16_t)lroundf(z->body.x), 2);
            wire_write_le(m + 4, (uint16_t)(int16_t)lroundf(z->body.y), 2);
            m[6] = z->body.hp;
            m[7] = (z->body.slow ? 1 : 0) | (z->body.tiny ? 2 : 0) | (z->body.large ? 4 : 0);
        }
    }
    send(a->id, v);
}
static void arena_end(ArenaRound *r, int winner, uint32_t now, ArenaCash cash, ArenaSend send) {
    if (r->phase == 1)
        arena_unqueue(r);
    for (unsigned i = 0; i < 2; i++) {
        uint32_t id = r->f[i].id;
        if (!id)
            continue;
        arena_by_slot[id & 65535] = NULL;
        int prize = winner < 0 ? r->stake : (unsigned)winner == i ? 2 * r->stake : 0;
        if (prize)
            cash(id, prize);
        unsigned result = r->phase == 1 ? 4 : winner < 0 ? 3 : (unsigned)winner == i ? 1 : 2;
        arena_send_state(r, i, now, 3, result, send);
    }
    if (r->prev)
        r->prev->next = r->next;
    else
        arena_rounds = r->next;
    if (r->next)
        r->next->prev = r->prev;
    free(r);
}
// Each passenger settles their own excursion. The survivor can still reach the lift.
static void district_leave(ArenaRound *r, unsigned side, unsigned result, uint32_t now, ArenaCash cash,
                           ArenaSend send) {
    District *d = r->district;
    Fighter *f = &r->f[side];
    if (result == 7 && d->cargo[side]) {
        int balance = cash(f->id, 0);
        if (balance >= 0 && d->cargo[side] > 1000000 - balance)
            d->cargo[side] = 1000000 - balance;
        if (d->cargo[side])
            cash(f->id, d->cargo[side]);
    }
    if (result == 8 && d->cargo[side]) {
        d->drop = d->cargo[side];
        d->drop_x = (int16_t)f->x;
        d->drop_y = (int16_t)f->y;
    }
    arena_send_state(r, side, now, 3, result, send);
    arena_by_slot[f->id & 65535] = NULL;
    arena_unqueue(r);
    memset(f, 0, sizeof(*f));
    d->cargo[side] = 0;
    if (r->f[1 - side].id)
        return;
    if (r->prev)
        r->prev->next = r->next;
    else
        arena_rounds = r->next;
    if (r->next)
        r->next->prev = r->prev;
    free(d);
    free(r);
}
static void arena_depart(uint32_t id, uint32_t now, ArenaCash cash, ArenaSend send) {
    ArenaRound *r = arena_for(id);
    if (r && r->district)
        district_leave(r, r->f[1].id == id, 10, now, cash, send);
    else if (r)
        arena_end(r, r->phase == 1 ? -1 : (r->f[0].id == id ? 1 : 0), now, cash, send);
}
static void arena_join(uint32_t id, uint32_t now, const ArenaAddress *room, unsigned site,
                       unsigned stake_id, unsigned skin, unsigned gun, bool allowed, ArenaCash cash,
                       ArenaSend send) {
    if (arena_member(id))
        return;
    uint8_t denied[ARENA_BYTES] = {0};
    denied[11] = 6;
    if (!allowed || site > 3 || (site >= 2 && stake_id != 0) || stake_id > 2 || skin > 1 ||
        gun >= GUN_COUNT) {
        send(id, denied);
        return;
    }
    unsigned stake = arena_stakes[stake_id], bin = arena_bin(room, site, stake);
    int balance = cash(id, 0);
    if (balance < (int)stake || balance > 1000000 - (int)stake) {
        denied[11] = 5;
        send(id, denied);
        return;
    }
    ArenaRound *r = site == 3 ? NULL : arena_waiting[bin];
    while (r && (!same_arena_address(&r->room, room) || r->site != site || r->stake != stake))
        r = r->waiting;
    unsigned side = r ? 1 : 0;
    if (!r) {
        r = calloc(1, sizeof(*r));
        if (!r) {
            send(id, denied);
            return;
        }
        if (site >= 2) {
            r->district = calloc(1, sizeof(District));
            if (!r->district) {
                free(r);
                send(id, denied);
                return;
            }
            uint32_t seed = 0;
            if (getrandom(&seed, sizeof(seed), 0) != (ssize_t)sizeof(seed) || !seed)
                seed = (arena_serial ^ id ^ now) | 1;
            r->district->rng = seed;
            r->district->target = -2;
            r->district->caches = (1u << CACHES) - 1;
            r->district->next_pay = now + 200;
        }
        if (++arena_serial == 0)
            ++arena_serial;
        r->number = arena_serial;
        r->room = *room;
        r->site = site;
        r->stake = stake;
        r->next = arena_rounds;
        if (arena_rounds)
            arena_rounds->prev = r;
        arena_rounds = r;
        if (site != 3) {
            r->waiting = arena_waiting[bin];
            arena_waiting[bin] = r;
        }
    } else
        arena_unqueue(r);
    if (stake)
        cash(id, -(int)stake);
    arena_by_slot[id & 65535] = r;
    r->f[side] = (Fighter){
        .id = id, .hp = 100, .skin = skin, .gun = gun, .y = side ? 82 : -82, .yaw = side ? 32768 : 0};
    for (unsigned suit = 0; suit < 4; suit++)
        r->f[side].edge[suit] = case_power(id, suit);
    if (r->district) {
        District *d = r->district;
        unsigned k = district_roll(d, MARKS);
        if (site == 2) {
            for (unsigned i = 0; side && i < MARKS; i++, k = (k + 1) % MARKS)
                if (hypotf(district_marks[k].x - r->f[0].x, district_marks[k].y - r->f[0].y) > 720)
                    break;
            r->f[side].x = district_marks[k].x;
            r->f[side].y = district_marks[k].y;
        } else {
            r->f[side].x = 0;
            r->f[side].y = -44;
        }
    }
    r->phase = side || r->district ? 2 : 1;
    if (!side || !r->district)
        r->born = now;
    for (unsigned i = 0; i <= side; i++) {
        if (!r->district || i == side)
            r->f[i].cool_until = now + 12;
        arena_send_state(r, i, now, r->phase, 0, send);
    }
}
static void arena_command(uint32_t id, uint32_t now, uint8_t *v, int size, bool allow, ArenaCash cash,
                          ArenaSend send) {
    if (size < 16 || v[11] != 1)
        return;
    uint32_t token = wire_read_le(v + 1, 4);
    if (v[0] == 0 && token == 0) {
        if (size < 21 || size > 52 || v[9] > 1)
            return;
        ArenaAddress room = {
            .annex = wire_read_le(v + 12, 4), .layer = wire_read_le(v + 16, 4), .hosted = v[9]};
        for (int i = 20; i < size; i++) {
            uint8_t c = v[i];
            if (!(c >= 'a' && c <= 'z') && !(c >= '0' && c <= '9') && c != '-')
                return;
            room.name[i - 20] = (char)c;
        }
        arena_join(id, now, &room, v[5], v[6], v[7], v[8], allow, cash, send);
        return;
    }
    if (size != 16)
        return;
    ArenaRound *r = arena_for(id);
    if (!r || r->number != token)
        return;
    if (v[0] == 2) {
        arena_depart(id, now, cash, send);
        return;
    }
    if (v[0] != 1 || r->phase != 2 || v[6] >= GUN_COUNT || v[8] > 1 || v[5] > 31)
        return;
    Fighter *f = &r->f[r->f[1].id == id];
    int pitch = (int8_t)v[7];
    f->pitch = pitch < -72 ? -72 : pitch > 72 ? 72 : pitch;
    f->buttons = v[5];
    f->gun = v[6];
    f->skin = v[8];
    f->yaw = wire_read_le(v + 9, 2);
    f->input_at = now;
}
static bool arena_cover(float x, float y, float radius) {
    return fabsf(fabsf(x) - 78) < 12 + radius && fabsf(y) < 15 + radius;
}
static bool arena_clear(float x, float y, float tx, float ty) {
    // Clip the segment against the two stanchions, including grazing shots.
    for (int center = -78; center <= 78; center += 156) {
        float enter = 0, exit = 1;
        float pos[2] = {x - center, y}, delta[2] = {tx - x, ty - y}, half[2] = {12, 15};
        for (int axis = 0; axis < 2; axis++) {
            if (delta[axis] == 0) {
                if (fabsf(pos[axis]) > half[axis]) {
                    enter = 2;
                    break;
                }
            } else {
                float a = (-half[axis] - pos[axis]) / delta[axis],
                      b = (half[axis] - pos[axis]) / delta[axis];
                enter = fmaxf(enter, fminf(a, b));
                exit = fminf(exit, fmaxf(a, b));
            }
        }
        if (enter <= exit)
            return false;
    }
    return true;
}
static void arena_walk(Fighter *f, uint32_t now, bool wide) {
    if (now - f->input_at > 8)
        f->buttons = 0;
    float fwd = !!(f->buttons & 1) - !!(f->buttons & 2),
          right = !!(f->buttons & 8) - !!(f->buttons & 4);
    float sn = sinf(f->yaw * turn_radians), cs = cosf(f->yaw * turn_radians);
    float speed = (f->slow ? 2.75f
                   : wide  ? 11.0f
                           : 7.0f) *
                  (1 + .04f * f->edge[3]) * (fwd && right ? .70710678f : 1);
    float x = f->x + speed * (sn * fwd + cs * right), y = f->y + speed * (cs * fwd - sn * right);
    if (!wide) {
        x = fmaxf(-138, fminf(138, x));
        y = fmaxf(-98, fminf(98, y));
    }
    if (wide ? district_open(x, f->y, 8) : !arena_cover(x, f->y, 7))
        f->x = x;
    if (wide ? district_open(f->x, y, 8) : !arena_cover(f->x, y, 7))
        f->y = y;
    if (f->hp && f->edge[2] && now % 80 == 0) {
        unsigned hp = f->hp + 2 * f->edge[2];
        f->hp = hp > 100 ? 100 : hp;
    }
    if (f->slow)
        f->slow--;
    if (f->tiny)
        f->tiny--;
    if (f->large)
        f->large--;
}
static inline void arena_step(Fighter *f, uint32_t now) { arena_walk(f, now, false); }
static void arena_damage(Fighter *foe, ArcadeGun gun, unsigned amount) {
    amount = amount > foe->edge[1] ? amount - foe->edge[1] : 1;
    foe->hp = foe->hp > amount ? foe->hp - amount : 0;
    if (gun.kind == ICE)
        foe->slow = 18;
    if (gun.kind == SHRINK) {
        foe->tiny = 38;
        foe->large = 0;
    }
    if (gun.kind == EXPAND) {
        foe->large = 30;
        foe->tiny = 0;
    }
}
typedef struct {
    ArcadeShot shot;
    bool exploded;
} ArcadeBlast;
static void arena_fire(Fighter *f, Fighter *foe, uint32_t now, bool wide, ArcadeBlast *blast) {
    ArcadeGun g = arcade_guns[f->gun];
    float sn = sinf(f->yaw * turn_radians), cs = cosf(f->yaw * turn_radians);
    if ((f->buttons & 16) && (int32_t)(now - f->cool_until) >= 0) {
        bool missile = g.kind == ROCKET || g.kind == PLASMA || g.kind == NOVA || g.kind == ORB ||
                       g.kind == MINE || g.kind == ICE;
        if (!missile || !f->shot.on) {
            f->shots++;
            f->cool_until = now + g.recovery;
            float muzzle = f->tiny ? 20 : f->large ? 49 : 41;
            if (missile)
                f->shot = (ArcadeShot){.x = f->x,
                                       .y = f->y,
                                       .z = g.kind == MINE ? 4 : muzzle,
                                       .dx = sn * g.reach,
                                       .dy = cs * g.reach,
                                       .dz = f->pitch * g.reach / 160.0f,
                                       .gun = f->gun,
                                       .on = true};
            else {
                float dx = foe->x - f->x, dy = foe->y - f->y;
                float depth = sn * dx + cs * dy, miss = fabsf(cs * dx - sn * dy);
                float width = (foe->tiny    ? 5
                               : foe->large ? 14
                                            : 10) +
                              g.radius + (g.kind == FAN ? depth * .055f : 0);
                float height = muzzle + depth * f->pitch / 160.0f;
                if (depth >= 0 && depth <= g.reach && miss <= width && height >= -4 &&
                    height <= (foe->tiny    ? 27
                               : foe->large ? 66
                                            : 54) &&
                    (wide ? district_clear(f->x, f->y, foe->x, foe->y)
                          : arena_clear(f->x, f->y, foe->x, foe->y)))
                    arena_damage(foe, g,
                                 g.damage + 2 * f->edge[0] + (g.kind == EXPAND && foe->tiny ? 18 : 0));
            }
        }
    }
    ArcadeShot *p = &f->shot;
    if (!p->on)
        return;
    g = arcade_guns[p->gun];
    p->age++;
    float nx = p->x + p->dx, ny = p->y + p->dy;
    float nz = p->z + p->dz;
    bool wall = nz < 1 || nz > 102 ||
                (wide ? !district_open(nx, ny, 0) || !district_clear(p->x, p->y, nx, ny)
                      : fabsf(nx) > 145 || fabsf(ny) > 105 || !arena_clear(p->x, p->y, nx, ny) ||
                            arena_cover(nx, ny, 0));
    if (!wall) {
        p->x = nx;
        p->y = ny;
        p->z = nz;
    }
    float dist = hypotf(foe->x - p->x, foe->y - p->y);
    float vertical = fmaxf(0, fmaxf(1 - p->z, p->z - (foe->tiny ? 23 : foe->large ? 63 : 50)));
    dist = hypotf(dist, vertical);
    bool hit = dist < (foe->tiny ? 8 : 15);
    if (g.kind == MINE)
        hit = p->age > 8 && dist < g.radius;
    if (g.kind == ORB) {
        p->dz -= 1.25f;
        if (wall || p->age > 11)
            p->dx = p->dy = p->dz = 0;
        wall = false;
        hit = p->age >= 16;
    }
    if (hit || wall || p->age > 80) {
        if (blast) {
            blast->exploded = true;
            blast->shot = *p;
        }
        if (dist < g.radius && (wide ? district_clear(p->x, p->y, foe->x, foe->y)
                                     : arena_clear(p->x, p->y, foe->x, foe->y)))
            arena_damage(foe, g, g.damage + 2 * f->edge[0]);
        p->on = false;
    }
}
static inline void arena_weapon(Fighter *f, Fighter *foe, uint32_t now) {
    arena_fire(f, foe, now, false, NULL);
}
#include "excursions.h"
static void arena_service(uint32_t now, ArenaCash cash, ArenaSend send) {
    for (ArenaRound *r = arena_rounds, *next; r; r = next) {
        next = r->next;
        if (r->district) {
            district_service(r, now, cash, send);
            continue;
        }
        if (r->phase == 1) {
            if (now - r->born >= 1200)
                arena_end(r, -1, now, cash, send);
            continue;
        }
        Fighter *a = &r->f[0], *b = &r->f[1];
        arena_step(a, now);
        arena_step(b, now);
        // Resolve both attacks against the same post-movement state. Equal-tick
        // hits and transformations cannot favor the first seat.
        Fighter target_a = *a, target_b = *b;
        arena_weapon(a, &target_b, now);
        arena_weapon(b, &target_a, now);
        a->hp = target_a.hp;
        a->slow = target_a.slow;
        a->tiny = target_a.tiny;
        a->large = target_a.large;
        b->hp = target_b.hp;
        b->slow = target_b.slow;
        b->tiny = target_b.tiny;
        b->large = target_b.large;
        if (!a->hp || !b->hp || now - r->born >= ROUND_TICKS) {
            arena_end(r, a->hp == b->hp ? -1 : (a->hp > b->hp ? 0 : 1), now, cash, send);
        } else if ((now & 1) == 0) {
            arena_send_state(r, 0, now, 2, 0, send);
            arena_send_state(r, 1, now, 2, 0, send);
        }
    }
}
