// Offline inputs for the two short duels in the title reel. Capture the
// normal 48-byte state from each seat so both view angles are available.
#include "../../arena.h"
#include <stdio.h>

static int free_play(uint32_t id, int amount) {
    (void)id;
    if (amount) abort();
    return 100;
}
static void ignore_state(uint32_t id, uint8_t *bytes) {
    (void)id;
    (void)bytes;
}
static void capture(uint32_t id, uint8_t *bytes) {
    if (bytes[8] != 2 || !id || fwrite(bytes, ARENA_BYTES, 1, stdout) != 1) abort();
}

static void controls(ArenaRound *round, unsigned seat, unsigned tick, unsigned keys) {
    Fighter *me = &round->f[seat], *other = &round->f[1 - seat];
    // A short, damped turn keeps the other player framed while strafing.
    float target = atan2f(other->x - me->x, other->y - me->y);
    int turn = (int)lroundf(target / turn_radians) - me->yaw;
    if (turn < -32768) turn += 65536;
    if (turn > 32767) turn -= 65536;
    uint8_t cmd[16] = {1};
    wire_write_le(cmd + 1, round->number, 4);
    cmd[5] = keys;
    cmd[6] = me->gun;
    cmd[8] = me->skin;
    wire_write_le(cmd + 9, (uint16_t)(me->yaw + turn / (seat ? 2 : 7)), 2);
    cmd[11] = 1;
    arena_command(me->id, tick, cmd, sizeof cmd, true, free_play, ignore_state);
}

int main(int argc, char **argv) {
    if (argc != 2 || (strcmp(argv[1], "0") && strcmp(argv[1], "1"))) return 2;
    unsigned site = argv[1][0] - '0';
    ArenaAddress room = {.name = "lantern"};
    arena_join(1, 0, &room, site, 0, site, site ? 16 : 3, true, free_play, ignore_state);
    arena_join(2, 0, &room, site, 0, 1 - site, site ? 7 : 13, true, free_play, ignore_state);
    ArenaRound *round = arena_for(1);
    if (!round || round != arena_for(2)) return 1;
    unsigned left = site ? 8 : 4, right = site ? 4 : 8;
    for (unsigned t = 0; t <= 48; ++t) {
        if (t) {
            unsigned move = t <= 5 ? 1 : t >= 22 && t <= 29 ? right : 0;
            unsigned strafe = t <= 7 ? 1 | right : t >= 12 && t <= 25 ? left :
                               t >= 32 && t <= 39 ? right : 0;
            if (t == 17 || t == 35) move |= 16;
            if (t == 12 || t == 28) strafe |= 16;
            controls(round, 0, t, move);
            controls(round, 1, t, strafe);
            arena_service(t, free_play, ignore_state);
            if (arena_for(1) != round) return 1;
        }
        for (unsigned side = 0; side < 2; ++side)
            arena_send_state(round, side, t, 2, 0, capture);
    }
    arena_depart(1, 48, free_play, ignore_state);
    return fflush(stdout) != 0;
}
