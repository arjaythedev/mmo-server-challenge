#include <stdlib.h>
#include "../linux.h"
#include "../aoi.h"
#include <assert.h>

static void check_edges(void) {
    prepare_edges();
    uint16_t ids[32+7];
    for (int i = 0; i < 4; ++i) {
        for (unsigned byte = 0; byte <= 255; ++byte) {
            uint32_t pattern = (uint32_t)byte << (8*i);
            uint32_t masks[] = {pattern, ~pattern, pattern | 0x10880421u};
            for (unsigned j = 0; j < 3; ++j) {
                uint32_t mask = masks[j];
                int n = expand_mask(ids, 65504, mask), k = 0;
                for (unsigned bit = 0; bit < 32; ++bit)
                    if ((mask >> bit) & 1u) assert(ids[k++] == 65504 + bit);
                assert(k == n);
            }
        }
    }
    /* The first lane can be the very last slot. The other lanes
     * fit in the scratch padding and must never become actual IDs. */
    uint16_t tail[8];
    assert(expand_mask(tail, 65535, 1) == 1 && tail[0] == 65535);
    append_eight(tail, 65532, 255);
    for (int i = 0; i < 4; ++i) assert(tail[i] == 65532+i);
}

/* A shared STATE row may be the last row in storage and any other
 * packet may begin immediately after this run. The underflow and
 * overflow red zones also catch vector loads under AddressSanitizer. */
static void check_runs(void) {
    for (size_t n = 1; n <= 105; ++n) {
        size_t bytes = n * 13;
        uint8_t *src = malloc(bytes), *out = malloc(bytes);
        assert(src && out);
        for (size_t i = 0; i < bytes; ++i)
            src[i] = (uint8_t)(17*i + n);
        memset(out, 0, bytes);
        copy_run(out, src, bytes);
        assert(!memcmp(src, out, bytes));
        free(src);
        free(out);
    }
}

/* Every packet size, including a split inside an edge list, inside a
 * continuous run, at their boundary and at the end of the final run. */
static void check_writer(void) {
    static uint8_t rows[65536*13 + 3];
    uint8_t expected[192*13], payload[105*13 + 2];
    const RowSpan spans[] = {{40, 120}, {173, 16}};
    const uint16_t edges[] = {65535, 3, 4, 16, 20, 35, 160, 190, 191};
    int count = sizeof edges / sizeof *edges;
    for (unsigned i = 0; i < 65536; ++i)
        for (unsigned j = 0; j < 13; ++j)
            rows[i*13+j] = (uint8_t)((i >> (j%2 ? 8 : 0)) + 17*j);
    for (int n = 0; n <= count; ++n) {
        int used = 0;
        for (int i = 0; i < n; ++i)
            memcpy(expected + 13*used++, rows + 13*edges[i], 13);
        for (int i = 0; i < 2; ++i)
            for (int j = 0; j < spans[i].count; ++j)
                memcpy(expected + 13*used++, rows + (spans[i].start+j)*13, 13);
        for (int capacity = 1; capacity <= 105; ++capacity) {
            RowCursor cursor = {0};
            for (int at = 0; at < used; at += capacity) {
                int needed = used-at < capacity ? used-at : capacity;
                memset(payload, 0xe7, sizeof payload);
                write_spans(payload+1, rows, spans, edges, n, &cursor, needed);
                assert(!memcmp(payload+1, expected + at*13, needed*13));
                assert(payload[0] == 0xe7 && payload[1+needed*13] == 0xe7);
            }
            assert(cursor.index == 2 && !cursor.skip && cursor.edge == n);
        }
    }
}

int main(void) {
    check_edges();
    check_runs();
    check_writer();
    /* A private prefix can leave room for fewer full datagrams.
     * Keep all the remaining rows in their original run order. */
    for (int limit = 0; limit <= 4; ++limit) {
        RowSpan parts[] = {{0, 8}, {8, 210}, {241, 17}, {300, 109}};
        int blocks[4] = {-1, -1, -1, -1};
        int n = take_blocks(parts, 4, blocks, limit);
        assert(n == (limit < 3 ? limit : 3));
        assert(blocks[n] == -1);
        int offsets[] = {8, 113, 300};
        for (int j = 0; j < n; ++j) assert(blocks[j] == offsets[j]);
        int k = 0;
        assert(parts[k].start == 0 && parts[k].count == 8);
        ++k;
        if (n < 2) {
            assert(parts[k].start == offsets[n] && parts[k].count == 210-105*n);
            ++k;
        }
        assert(parts[k].start == 241 && parts[k].count == 17);
        ++k;
        assert(parts[k].start == (n == 3 ? 405 : 300));
        assert(parts[k].count == (n == 3 ? 4 : 109));
    }
    /* Test exact circle boundaries, including padding inside the radius. */
    float xs[32+31] = {0}, ys[32+31] = {0};
    for (int n = 0; n <= 32; ++n) {
        float *x = xs + 32-n, *y = ys + 32-n;
        for (int i = 0; i < n; ++i) {
            x[i] = i % 3 == 0 ? 30 : 150;
            y[i] = i % 3 == 0 ? 40 : i % 3 == 1 ? 0 : 1;
        }
        for (int r = 50; r <= 150; r += 100)
            assert(strip_mask(x,y,n,0,0,r) == circle_mask_base(x,y,n,0,0,r));
    }
    /* Near the far corner, one float step is 2^-10. Start at a 3:4:5
     * triangle on the circle, then move one coordinate by just one step.
     * Check the expected bits independently of either implementation. */
    for (int r = 50; r <= 150; r += 100) {
        uint32_t inside = 0;
        for (int i = 0; i < 32; ++i) {
            int step = i % 3 - 1;
            xs[i] = 9890 + (i & 1 ? -1 : 1) * (3 * r / 5 + step * 0x1p-10f);
            ys[i] = 9860 + (i & 2 ? -1 : 1) * (4 * r / 5);
            if (step <= 0) inside |= UINT32_C(1) << i;
            assert(circle_mask_base(xs, ys, i + 1, 9890, 9860, r) == inside);
            assert(strip_mask(xs, ys, i + 1, 9890, 9860, r) == inside);
        }
    }
    return 0;
}
