#include "../terrain.h"
#include <assert.h>

/* An independent row-major oracle for the platform bit and f64 ties. */
static char map[TERRAIN_WIDTH][TERRAIN_WIDTH + 3];
static void check_snap(double x, double y) {
    double want_x = x, want_y = y;
    if (map[(int)(y / 25)][(int)(x / 25)] != '3') {
        double best = INFINITY;
        for (int r = 0; r < TERRAIN_WIDTH; ++r) {
            for (int c = 0; c < TERRAIN_WIDTH; ++c) {
                if (map[r][c] != '3') continue;
                double px = (c + 0.5) * 25, py = (r + 0.5) * 25;
                double dx = px - x, dy = py - y;
                double d = sqrt(dx * dx + dy * dy);
                if (d < best) { best = d; want_x = px; want_y = py; }
            }
        }
    }
    casino_snap_hotspot(&x, &y);
    assert(x == want_x && y == want_y);
}
int main(void) {
    assert(casino_load_terrain());
    FILE *file = fopen("terrain.txt", "r");
    char header[32];
    assert(file && fgets(header, sizeof(header), file) && fgets(header, sizeof(header), file));
    for (int r = 0; r < TERRAIN_WIDTH; ++r) {
        assert(fgets(map[r], sizeof(map[r]), file));
        for (int c = 0; c < TERRAIN_WIDTH; ++c) {
            float x = (c + 0.5f) * 25, y = (r + 0.5f) * 25;
            int raised = map[r][c] == '3';
            assert(casino_layer_allowed(x, y, 0));
            assert(casino_layer_allowed(x, y, 1) == raised);
            assert(!casino_layer_allowed(x, y, 2));
            assert(casino_hotspot_allowed(x, y) == raised);
        }
    }
    fclose(file);
    /* Both quantizers are monotone. These are the two floats on either
     * side of every transition, including the ends of the clamped world. */
    for (int i = 0; i <= TERRAIN_WIDTH; ++i) {
        float at = i * 25;
        assert(casino_cell(nextafterf(at, -INFINITY)) == (i == 0 ? 0 : i - 1));
        assert(casino_cell(at) == (i == TERRAIN_WIDTH ? i - 1 : i));
        assert(casino_cell(nextafterf(at, INFINITY)) == (i == TERRAIN_WIDTH ? i - 1 : i));
    }
    for (int i = 0; i < 400; ++i) {
        double x = 500 + (i * 137 % 9000), y = 500 + (i * 157 % 9000);
        check_snap(x, y);
        check_snap(25.0 * (20 + i % 360), nextafter(y, INFINITY));
    }
    puts("Platform cells, layer gates, f32 boundaries and nearest cashier centers passed.");
}
