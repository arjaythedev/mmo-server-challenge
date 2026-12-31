// Exercise the same membership, weapon, settlement and card paths as the live host.
#include "../arena.h"
#include <assert.h>
#include <stdio.h>
static int coins[6] = {0, 100, 100, 100, 100, 100};
static unsigned packets[6], result[6], progressed;
static ArenaAddress salon = {.name = "basin-check"};
static int pay(uint32_t id, int delta) {
    assert(id > 0 && id < 6);
    coins[id] += delta;
    assert(coins[id] >= 0 && coins[id] <= 1000000);
    return coins[id];
}
static void receive(uint32_t id, uint8_t *b) {
    assert(id > 0 && id < 6);
    packets[id]++;
    if (b[9] >= 2)
        assert(b[59] <= DEAD_MAX);
    if (b[8] == 3)
        result[id] = b[11];
    if (b[8] == 3 && (b[11] == 7 || (b[9] == 3 && b[51])))
        progressed += case_train(id) < 52;
}
static void enter(uint32_t id, uint32_t tick, unsigned site) {
    arena_join(id, tick, &salon, site, 0, 0, 2, true, pay, receive);
}
static void case_checks(void) {
    assert(!case_power(1, 0));
    case_gain(1, 12, 0);
    case_gain(1, 12, 1);
    case_gain(1, 28, 0);
    uint8_t book[CASE_BYTES], ticket[16];
    case_pack(1, book, 12);
    assert(book[0] == 12 && book[18 + 12] == 2 && book[70 + 12] == 3);
    memcpy(ticket, book + 2, 16);
    case_select(1, 51);
    assert(case_for(1)->selected == 12 && case_power(1, 0) == 2);
    case_restore(2, ticket);
    assert(!case_for(2));
    case_select(1, 28);
    assert(case_power(1, 2) == 1);
    case_depart(1);
    case_restore(1, ticket);
    assert(case_for(1) && case_for(1)->selected == 28);
}
static void freight(void) {
    arena_join(3, 0, &salon, 2, 1, 0, 2, true, pay, receive);
    assert(!arena_member(3));
    unsigned bystander = packets[3];
    int arrivals = 0;
    for (unsigned n = 0; n < 30; n++) {
        enter(1, n, 2);
        ArenaRound *r = arena_for(1);
        assert(r && r->phase == 2);
        for (int i = 0; i < MARKS; i++)
            if (r->f[0].x == district_marks[i].x && r->f[0].y == district_marks[i].y)
                arrivals |= 1 << i;
        arena_depart(1, n + 1, pay, receive);
    }
    assert(__builtin_popcount((unsigned)arrivals) > 1);
    enter(1, 100, 2);
    enter(2, 105, 2);
    ArenaRound *r = arena_for(1);
    assert(r == arena_for(2) && r->born == 100);
    assert(hypotf(r->f[0].x - r->f[1].x, r->f[0].y - r->f[1].y) > 720);
    assert(!district_clear(-848, -360, -490, -360));
    DistrictPoint a = district_caches[0];
    r->f[0].x = a.x;
    r->f[0].y = a.y;
    arena_service(106, pay, receive);
    arena_service(107, pay, receive);
    assert(r->district->cargo[0] == 2 && coins[1] == 100);
    r->f[0].hp = 0;
    arena_service(108, pay, receive);
    assert(!arena_member(1) && arena_member(2) && result[1] == 8 && coins[1] == 100);
    assert(r->district->drop == 2);
    r->f[1].x = a.x;
    r->f[1].y = a.y;
    arena_service(109, pay, receive);
    assert(r->district->cargo[1] == 2 && !r->district->drop);
    r->f[1].x = r->f[1].y = 0;
    arena_service(110, pay, receive);
    assert(!arena_rounds && coins[2] == 102 && result[2] == 7);
    assert(packets[3] == bystander);
    enter(1, 200, 2);
    r = arena_for(1);
    r->f[0].x = a.x;
    r->f[0].y = a.y;
    arena_service(201, pay, receive);
    arena_depart(1, 202, pay, receive);
    assert(coins[1] == 100);
    enter(1, 300, 2);
    arena_service(300 + DISTRICT_TICKS, pay, receive);
    assert(!arena_rounds);
}
static void hunt(void) {
    unsigned quiet = packets[3];
    enter(1, 0, 3);
    ArenaRound *r = arena_for(1);
    assert(r && !r->f[1].id && r->f[0].edge[2] == 1);
    enter(2, 0, 3);
    assert(arena_for(2) != r);
    arena_depart(2, 1, pay, receive);
    uint32_t paid = 0;
    int baseline = coins[1];
    for (uint32_t tick = 1; arena_member(1) && tick <= DISTRICT_TICKS; tick++) {
        Fighter *p = &r->f[0];
        if (tick < 820) {
            float nearest = INFINITY;
            for (unsigned i = 0; i < DEAD_MAX; i++) {
                Fighter *m = &r->district->dead[i].body;
                float dist = hypotf(p->x - m->x, p->y - m->y);
                if (m->hp && dist < nearest && district_clear(p->x, p->y, m->x, m->y)) {
                    nearest = dist;
                    p->yaw = (uint16_t)(int)(atan2f(m->x - p->x, m->y - p->y) / turn_radians);
                }
            }
            p->input_at = tick;
            p->buttons = 16;
            p->gun = 4;
        }
        int before = coins[1];
        arena_service(tick, pay, receive);
        if (coins[1] > before) {
            assert(coins[1] == before + 1 && tick - paid >= 200);
            paid = tick;
        }
    }
    assert(!arena_member(1) && result[1] == 9 && coins[1] > baseline);
    assert(packets[3] == quiet && progressed && case_for(1)->xp[28] > 1);
    unsigned earned = coins[1] - baseline;
    enter(1, 6000, 3);
    arena_depart(1, 6001, pay, receive);
    assert(coins[1] == baseline + (int)earned && result[1] == 10);
    printf(
        "The hunt paid %u verified coins before overrun; every payout was at least 200 ticks apart.\n",
        earned);
}
int main(void) {
    case_checks();
    freight();
    hunt();
    // Exercise the protocol service and restore shelf as an empty fanout.
    uint8_t ignored[16] = {0};
    arena_command(4, 0, ignored, sizeof(ignored), false, pay, receive);
    puts("Capture, private duels, random drops, insurance, extraction, and bystander isolation passed.");
}
