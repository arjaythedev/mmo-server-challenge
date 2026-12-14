#include "../linux.h"
#include <assert.h>

/* Compare with individually selected rows, including a split inside a
 * sparse mask, inside a long run, and exactly at the end of either one. */
int main(void) {
    uint8_t rows[192][13], expected[192][13], payload[105 * 13 + 2];
    const RowSpan spans[] = {{0, 3}, {~4, 0x80011001u}, {40, 120}, {~160, 0xc0000001u}};
    unsigned used = 0;
    for (unsigned i = 0; i < 192; ++i)
        for (unsigned j = 0; j < 13; ++j) rows[i][j] = (uint8_t)(i + 17 * j);
    for (unsigned i = 0; i < 192; ++i) {
        if (i < 3 || i == 4 || i == 16 || i == 20 || i == 35 ||
            (i >= 40 && i <= 160) || i == 190 || i == 191)
            memcpy(expected[used++], rows[i], 13);
    }
    for (unsigned capacity = 1; capacity <= 105; ++capacity) {
        RowCursor cursor = {0};
        for (unsigned at = 0; at < used; at += capacity) {
            unsigned count = used - at < capacity ? used - at : capacity;
            memset(payload, 0xe7, sizeof payload);
            write_spans(payload + 1, &rows[0][0], spans, &cursor, (int)count);
            assert(!memcmp(payload + 1, expected[at], count * 13));
            assert(payload[0] == 0xe7 && payload[1 + count * 13] == 0xe7);
        }
        assert(cursor.index == 4 && !cursor.skip && !cursor.rest);
    }
    return 0;
}
