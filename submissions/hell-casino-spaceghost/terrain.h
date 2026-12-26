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
            if (row[x] != '1' && row[x] != '3') { valid = 0; break; }
            if (row[x] == '3') mask[x / 8] |= (uint8_t)(1u << (x % 8));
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
    return layer == 0 || (layer == 1 &&
           casino_platform(casino_cell(x), casino_cell(y)));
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
