// Private ring simulation, protocol admission and play-chip conservation.
#include "../arena.h"
#include <assert.h>
#include <stdio.h>

static int rack[6] = {0, 100, 100, 100, 100, 100};
static uint8_t last[6][ARENA_BYTES];
static unsigned deliveries[6];
static int cash(uint32_t id, int amount) {
    assert(id > 0 && id < 6);
    rack[id] += amount;
    assert(rack[id] >= 0 && rack[id] <= 1000000);
    return rack[id];
}
static void receive(uint32_t id, uint8_t *data) {
    assert(id > 0 && id < 6);
    memcpy(last[id], data, ARENA_BYTES);
    deliveries[id]++;
}
static void join(uint32_t id, unsigned room, unsigned site, unsigned stake, bool eligible) {
    uint8_t command[53] = {0};
    command[5] = site;
    command[6] = stake;
    command[8] = 2;
    command[11] = 1;
    wire_write_le(command + 12, 1, 4);
    int size = 20 + snprintf((char *)command + 20, 33, "salon-%u", room);
    arena_command(id, 0, command, size, eligible, cash, receive);
}
static void controls(uint32_t id, uint32_t token, unsigned gun, unsigned buttons, uint16_t yaw,
                     uint32_t tick) {
    uint8_t cmd[16] = {1};
    wire_write_le(cmd + 1, token, 4);
    cmd[5] = buttons;
    cmd[6] = gun;
    cmd[11] = 1;
    wire_write_le(cmd + 9, yaw, 2);
    arena_command(id, tick, cmd, 16, true, cash, receive);
}
static void membership(void) {
    join(1, 123, 0, 1, false);
    assert(!arena_member(1) && rack[1] == 100 && last[1][11] == 6);
    rack[1] = 4;
    join(1, 123, 0, 1, true);
    assert(!arena_member(1) && rack[1] == 4 && last[1][11] == 5);
    rack[1] = 100;
    join(1, 123, 0, 1, true);
    uint32_t token = arena_for(1)->number;
    join(1, 123, 0, 1, true);
    assert(rack[1] == 95 && last[1][8] == 1);
    join(3, 124, 0, 1, true);
    join(4, 123, 1, 1, true);
    join(5, 123, 0, 2, true);
    join(2, 123, 0, 1, true);
    assert(arena_for(1) == arena_for(2));
    assert(arena_for(1) != arena_for(3) && arena_for(1) != arena_for(4) &&
           arena_for(1) != arena_for(5));
    unsigned spectator = deliveries[3];
    controls(1, token + 1, 2, 16, 0, 20);
    controls(3, token, 2, 16, 0, 20);
    arena_service(20, cash, receive);
    assert(arena_for(2)->f[1].hp == 100);
    for (uint32_t tick = 21; tick < 90 && arena_member(1); tick++) {
        controls(1, token, 2, 16, 0, tick);
        arena_service(tick, cash, receive);
    }
    assert(!arena_member(1) && !arena_member(2) && rack[1] == 105 && rack[2] == 95 &&
           last[1][11] == 1 && last[2][11] == 2);
    assert(deliveries[3] == spectator);
    arena_service(1200, cash, receive);
    for (int i = 3; i <= 5; i++)
        assert(rack[i] == 100 && !arena_member(i) && last[i][11] == 4);
    join(1, 123, 1, 2, true);
    join(2, 123, 1, 2, true);
    arena_depart(1, 1, cash, receive);
    assert(rack[1] == 80 && rack[2] == 120 && !arena_rounds);
    join(1, 123, 1, 1, true);
    join(2, 123, 1, 1, true);
    arena_service(ROUND_TICKS, cash, receive);
    assert(rack[1] == 80 && rack[2] == 120 && last[1][11] == 3 && last[2][11] == 3);
    assert(!arena_rounds && !arena_for(65537));
    for (int i = 0; i < 256; i++)
        assert(!arena_waiting[i]);
}
static void shots(void) {
    assert(GUN_COUNT == 20);
    for (unsigned id = 0; id < GUN_COUNT; id++) {
        Fighter a = {.id = 1, .hp = 100, .gun = id, .buttons = 16}, b = {.id = 2, .y = 34, .hp = 100};
        for (int t = 0; t < 90 && b.hp == 100; t++)
            arena_weapon(&a, &b, t);
        assert(a.shots && b.hp < 100);
        if (arcade_guns[id].kind == SHRINK)
            assert(b.tiny);
        if (arcade_guns[id].kind == ICE)
            assert(b.slow);
        if (arcade_guns[id].kind == EXPAND)
            assert(b.large);
    }
    assert(!arena_clear(78, -90, 78, 90) && !arena_clear(-78, -90, -78, 90) &&
           arena_clear(0, -90, 0, 90));
    Fighter a = {.id = 1, .x = 78, .y = -60, .hp = 100, .gun = 4, .buttons = 16},
            b = {.id = 2, .x = 78, .y = 60, .hp = 100};
    arena_weapon(&a, &b, 10);
    assert(b.hp == 100);
    a.x = b.x = 0;
    a.pitch = 60;
    arena_weapon(&a, &b, 40);
    assert(b.hp == 100);
    a.pitch = 0;
    arena_weapon(&a, &b, 65);
    assert(b.hp < 100);
    a = (Fighter){.x = 78, .y = -40, .buttons = 1};
    for (unsigned t = 1; t <= 70; t++) {
        a.input_at = t;
        arena_step(&a, t);
    }
    assert(a.y <= -22);
    a.x = 0;
    for (unsigned t = 71; t < 160; t++) {
        a.input_at = t;
        arena_step(&a, t);
    }
    assert(a.y == 98);
    a.buttons = 2;
    arena_step(&a, 180);
    assert(a.buttons == 0 && a.y == 98);
    join(1, 123, 0, 0, true);
    join(2, 123, 0, 0, true);
    ArenaRound *r = arena_for(1);
    r->f[0].hp = r->f[1].hp = 1;
    controls(1, r->number, 2, 16, 0, 14);
    controls(2, r->number, 2, 16, 32768, 14);
    arena_service(14, cash, receive);
    assert(last[1][11] == 3 && last[2][11] == 3 && !arena_rounds);
}
int main(void) {
    membership();
    shots();
    puts("All 20 weapons, cover, pitch, enrollment, idle/timeout, simultaneous hits, refunds and chip "
         "conservation passed.");
}
