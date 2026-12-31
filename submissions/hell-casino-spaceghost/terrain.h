#ifndef HELLCASINO_TERRAIN_H
#define HELLCASINO_TERRAIN_H
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { TERRAIN_WIDTH = 400, TERRAIN_CELL = 25, ROW_BYTES = TERRAIN_WIDTH / 8 };
_Static_assert(TERRAIN_WIDTH * ROW_BYTES <= UINT16_MAX, "cashier row offsets must fit");
/* Offset zero is the empty row. Repeated rows share the same platform bits. */
static uint16_t cashier_offsets[TERRAIN_WIDTH];
static uint8_t *cashier_masks;
/* The traveling cashier uses the same platform bits on both maps.
 * A passage map adds the gallery everywhere and curved quays below. */
static uint8_t railings[TERRAIN_WIDTH][ROW_BYTES];
static int gallery;

static inline int public_floor(int x, int y) {
    return !(railings[y][x / 8] & (1u << (x % 8)));
}

static inline int casino_platform(int x, int y) {
    return (cashier_masks[cashier_offsets[y] + x / 8] >> (x % 8)) & 1;
}

static int casino_load_terrain(void) {
    FILE *file = fopen("terrain.txt", "r");
    if (!file) { perror("terrain.txt"); return 0; }
    char row[TERRAIN_WIDTH + 3];
    const char *headers[] = {"free 3", "hotspot 2"};
    uint8_t masks[TERRAIN_WIDTH + 1][ROW_BYTES] = {{0}};
    uint16_t offsets[TERRAIN_WIDTH];
    uint8_t walls[TERRAIN_WIDTH][ROW_BYTES] = {{0}};
    int upper = 0;
    int valid = 1, count = 1;
    for (int i = 0; i < 2 && valid; ++i) {
        if (!fgets(row, sizeof(row), file)) { valid = 0; break; }
        row[strcspn(row, "\r\n")] = 0;
        valid = strcmp(row, headers[i]) == 0;
    }
    for (int y = 0; y < TERRAIN_WIDTH && valid; ++y) {
        if (!fgets(row, sizeof(row), file) || strcspn(row, "\r\n") != TERRAIN_WIDTH) {
            valid = 0;
            break;
        }
        uint8_t mask[ROW_BYTES] = {0};
        for (int x = 0; x < TERRAIN_WIDTH; ++x) {
            int cell = row[x] - '0';
            if (!y && !x) upper = cell >= 4;
            if (upper ? (cell != 4 && cell != 5 && cell != 7) : (cell != 1 && cell != 3)) {
                valid = 0;
                break;
            }
            uint8_t bit = (uint8_t)(1u << (x % 8));
            if (!(cell & 1)) walls[y][x / 8] |= bit;
            if (cell & 2) mask[x / 8] |= bit;
        }
        int index = 0;
        while (index < count && memcmp(masks[index], mask, ROW_BYTES) != 0) ++index;
        if (index == count) memcpy(masks[count++], mask, ROW_BYTES);
        offsets[y] = (uint16_t)(index * ROW_BYTES);
    }
    int extra;
    while ((extra = fgetc(file)) == '\r' || extra == '\n') {}
    valid = valid && count > 1 && extra == EOF && !ferror(file);
    fclose(file);
    if (!valid) { fputs("Invalid cashier platform map in terrain.txt\n", stderr); return 0; }
    size_t bytes = (size_t)count * ROW_BYTES;
    uint8_t *copy = malloc(bytes);
    if (!copy) { perror("cashier terrain"); return 0; }
    memcpy(copy, masks, bytes);
    memcpy(cashier_offsets, offsets, sizeof(offsets));
    free(cashier_masks);
    cashier_masks = copy;
    memcpy(railings, walls, sizeof walls);
    gallery = upper;
    return 1;
}

/* Multiplication maps both sides of every in-world f32 cell boundary exactly
 * as the referee's division by 25 does. Hotspot draws keep their f64 division. */
static inline int casino_cell(float p) {
    int i = (int)(p * (1.0f / TERRAIN_CELL));
    if (i < 0) return 0;
    return i < TERRAIN_WIDTH ? i : TERRAIN_WIDTH - 1;
}
static inline int casino_layer_allowed(float x, float y, uint8_t layer) {
    if (layer == 0) return !gallery || public_floor(casino_cell(x), casino_cell(y));
    if (layer == 1) return casino_platform(casino_cell(x), casino_cell(y));
    return layer == 2 && gallery;
}
/* Once per stop, bound the walk from reception using actual public paths.
 * Four cells share each desk corner. The whole 24-unit spawn square must
 * lie on reachable ground, regardless of the two random offsets. */
enum { TERRAIN_CELLS = TERRAIN_WIDTH * TERRAIN_WIDTH, BOARDING_STEPS = 202 };
static uint8_t walking[TERRAIN_CELLS];

static inline void casino_boardwalk(double x, double y) {
    if (!gallery) return;
    static int queue[TERRAIN_CELLS];
    memset(walking, UINT8_MAX, sizeof walking);
    int start = (int)(y / TERRAIN_CELL) * TERRAIN_WIDTH + (int)(x / TERRAIN_CELL);
    queue[0] = start;
    walking[start] = 0;
    int tail = 1;
    for (int head = 0; head < tail; ++head) {
        int at = queue[head], col = at % TERRAIN_WIDTH;
        if (walking[at] == BOARDING_STEPS) continue;
        const int next[] = {at - TERRAIN_WIDTH, at + TERRAIN_WIDTH,
                            col ? at - 1 : -1, col + 1 < TERRAIN_WIDTH ? at + 1 : -1};
        for (int j = 0; j < 4; ++j) {
            int k = next[j];
            if ((unsigned)k >= TERRAIN_CELLS || walking[k] != UINT8_MAX ||
                !public_floor(k % TERRAIN_WIDTH, k / TERRAIN_WIDTH)) continue;
            queue[tail++] = k;
            walking[k] = walking[at] + 1;
        }
    }
}

static inline int casino_desk(int x, int y) {
    if (!gallery) return 1;
    int i = y / TERRAIN_CELL * TERRAIN_WIDTH + x / TERRAIN_CELL;
    return walking[i] != UINT8_MAX && walking[i - 1] != UINT8_MAX &&
           walking[i - TERRAIN_WIDTH] != UINT8_MAX && walking[i - TERRAIN_WIDTH - 1] != UINT8_MAX;
}

static inline int casino_hotspot_allowed(double x, double y) {
    /* Seeded draws are always in [500, 9500] on both axes. */
    return casino_platform((int)(x / TERRAIN_CELL), (int)(y / TERRAIN_CELL));
}
static void casino_snap_hotspot(double *x, double *y) {
    if (casino_hotspot_allowed(*x, *y)) return;
    double best = INFINITY, best_x = *x, best_y = *y;
    for (int row = 0; row < TERRAIN_WIDTH; ++row) {
        uint16_t offset = cashier_offsets[row];
        if (!offset) continue;
        double py = (row + 0.5) * TERRAIN_CELL, dy = py - *y;
        if (fabs(dy) > best) continue;
        for (int byte = 0; byte < ROW_BYTES; ++byte) {
            unsigned bits = cashier_masks[offset + byte];
            while (bits) {
                int col = 8 * byte + __builtin_ctz(bits);
                bits &= bits - 1;
                double px = (col + 0.5) * TERRAIN_CELL, dx = px - *x;
                double distance = sqrt(dx * dx + dy * dy);
                if (distance < best) { best = distance; best_x = px; best_y = py; }
            }
        }
    }
    *x = best_x;
    *y = best_y;
}
#endif
