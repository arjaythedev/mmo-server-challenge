#ifndef METEOR_LINUX_H
#define METEOR_LINUX_H
#include <stdint.h>
#include <string.h>
int net_open(void);
typedef struct { uint64_t peer; uint8_t *bytes; int size; } Incoming;
void net_collect(int online);
Incoming *net_input(int port);
int net_received(int port);
/* A shared segment has a private 30-byte header followed by exactly
 * 105 records from the immutable position table. */
typedef struct { int size; uint8_t *bytes, *shared; } WireSegment;
int net_can_share(void);
/* Begin a tick with a writable position table of the fixed requested size. */
uint8_t *net_begin_rows(int bytes);
WireSegment *net_segments(int port, int rows, uint32_t pending);
void net_send_snapshot(int port, uint64_t peer, WireSegment *parts, int count);
void net_send(int port, uint64_t peer, const uint8_t *bytes, int size);
/* Protocol integers are at most eight bytes and may start at any address.
 * The fixed-width calls compile to unaligned loads and stores on x86. */
static inline uint64_t wire_read_le(const uint8_t *src, int size) {
    if (size <= 0) return 0;
    uint64_t value = 0;
    size_t bytes = (size_t)size < sizeof value ? (size_t)size : sizeof value;
    memcpy(&value, src, bytes);
#if __BYTE_ORDER__ == __ORDER_BIG_ENDIAN__
    value = __builtin_bswap64(value);
#endif
    return value;
}

static inline void wire_write_le(uint8_t *dst, uint64_t value, int size) {
    if (size <= 0) return;
    size_t bytes = (size_t)size < sizeof value ? (size_t)size : sizeof value;
#if __BYTE_ORDER__ == __ORDER_BIG_ENDIAN__
    value = __builtin_bswap64(value);
#endif
    memcpy(dst, &value, bytes);
    if (bytes < (size_t)size) memset(dst + bytes, 0, (size_t)size - bytes);
}

static inline float wire_read_float(const uint8_t *src) {
    uint32_t bits = (uint32_t)wire_read_le(src, 4);
    float value;
    memcpy(&value, &bits, sizeof value);
    return value;
}

static inline void wire_write_float(uint8_t *dst, float value) {
    uint32_t bits;
    memcpy(&bits, &value, sizeof bits);
    wire_write_le(dst, bits, 4);
}

/* Each bit mask describes up to 32 consecutive subjects along the edge of
 * a visibility circle. Expand eight bits at a time to ascending row indices.
 * This table belongs to the simulation translation unit. Fill it once
 * before starting the fanout workers, then share it read-only. */
static uint16_t row_offsets[256][8];
static inline void prepare_edges(void) {
    for (unsigned mask = 0; mask < 256; ++mask) {
        int n = 0;
        for (unsigned bit = 0; bit < 8; ++bit)
            if (mask & (1u << bit)) row_offsets[mask][n++] = (uint16_t)bit;
    }
}

/* Store all eight lanes, advancing only by the number of selected rows.
 * Any unused indices get overwritten. Fanout reserves seven spare slots. */
static inline void append_eight(uint16_t *out, unsigned start, unsigned mask) {
    uint16_t lanes[8];
    for (int i = 0; i < 8; ++i) lanes[i] = (uint16_t)(start + row_offsets[mask][i]);
    memcpy(out, lanes, sizeof lanes);
}
static inline int expand_mask(uint16_t *out, int start, uint32_t mask) {
    int n = 0;
    do {
        unsigned byte = mask & 255u;
        append_eight(out + n, (unsigned)start, byte);
        n += __builtin_popcount(byte);
        mask >>= 8;
        start += 8;
    } while (mask);
    return n;
}

typedef struct { int start, count; } RowSpan;
typedef struct { int index, skip, edge; } RowCursor;

/* Move packet-sized runs to the front of the available full datagrams.
 * Keep the remainders contiguously for the ordinary writer. */
static inline int take_blocks(RowSpan *spans, int count, int *blocks, int limit) {
    int used = 0, full = 0;
    for (int i = 0; i < count; ++i) {
        RowSpan span = spans[i];
        while (span.count >= 105 && full < limit) {
            blocks[full++] = span.start;
            span.start += 105;
            span.count -= 105;
        }
        if (span.count) spans[used++] = span;
    }
    return full;
}

/* Write whole cache lines when possible. Back the tail up inside the
 * same run so even the last vector stays in the source and destination. */
static inline void copy_run(uint8_t *dst, const uint8_t *src, size_t bytes) {
    if (bytes >= 64) {
        size_t i = 0;
        do {
            memcpy(dst + i, src + i, 64);
            i += 64;
        } while (i + 64 <= bytes);
        if (i < bytes) memcpy(dst + bytes - 64, src + bytes - 64, 64);
    } else if (bytes >= 32) {
        memcpy(dst, src, 32);
        memcpy(dst + bytes - 32, src + bytes - 32, 32);
    } else if (bytes >= 16) {
        memcpy(dst, src, 16);
        memcpy(dst + bytes - 16, src + bytes - 16, 16);
    } else {
        memcpy(dst, src, bytes);
    }
}

/* A cursor survives packet boundaries. Gather scattered rows together
 * before the remaining long runs. The immutable row table has three spare
 * bytes. Inside a packet each following row overwrites the previous
 * 16-byte copy's last three bytes. The final copy is always exactly 13. */
static inline void write_spans(uint8_t *dst, const uint8_t *rows, const RowSpan *spans,
                               const uint16_t *edges, int count, RowCursor *cursor, int needed) {
    if (needed > 0 && cursor->edge < count) {
        int n = count - cursor->edge;
        if (n > needed) n = needed;
        const uint16_t *ids = edges + cursor->edge;
        int i = 0;
        for (; i + 4 < n; i += 4) {
            memcpy(dst + i * 13,      rows + ids[i]   * 13, 16);
            memcpy(dst + i * 13 + 13, rows + ids[i+1] * 13, 16);
            memcpy(dst + i * 13 + 26, rows + ids[i+2] * 13, 16);
            memcpy(dst + i * 13 + 39, rows + ids[i+3] * 13, 16);
        }
        for (; i < n - 1; ++i)
            memcpy(dst + i * 13, rows + ids[i] * 13, 16);
        memcpy(dst + (n - 1) * 13, rows + ids[n - 1] * 13, 13);
        cursor->edge += n;
        dst += n * 13;
        needed -= n;
    }
    while (needed > 0) {
        RowSpan span = spans[cursor->index];
        int n = span.count - cursor->skip;
        if (n > needed) n = needed;
        copy_run(dst, rows + (span.start + cursor->skip) * 13, (size_t)n * 13);
        cursor->skip += n;
        if (cursor->skip == span.count) {
            ++cursor->index;
            cursor->skip = 0;
        }
        dst += n * 13;
        needed -= n;
    }
}
/* Return the next recipient index, or zero when this port is drained. */
typedef int (*PortJob)(int worker, int port, int start);
void net_fanout(PortJob job, int online);
void net_tick_start(uint64_t deadline);
void net_flush_port(int port);
uint64_t net_cookie(int port, uint64_t peer, uint64_t nonce, uint64_t epoch);
uint64_t net_now(void);
void net_wait(uint64_t deadline);
uint64_t world_seed(void);
float get_float(const uint8_t *bytes);
void put_float(uint8_t *bytes, float value);
#endif
