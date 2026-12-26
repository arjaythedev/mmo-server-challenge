#ifndef METEOR_LINUX_H
#define METEOR_LINUX_H
#include <stdint.h>
#include <string.h>
#define NET_RX_BATCH 64
int net_open(void);
int net_read(int port);
uint8_t *net_bytes(int index);
int net_size(int index);
uint64_t net_peer(int index);
typedef struct { int size; uint8_t *bytes; } WireSegment;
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

/* Fixed sizes keep short edge runs inline. Long interior runs use libc. */
static inline void copy_wire_rows(uint8_t *dst, const uint8_t *src, int rows) {
    switch (rows) {
    case 1: memcpy(dst, src, 13); break;
    case 2: memcpy(dst, src, 26); break;
    case 3: memcpy(dst, src, 39); break;
    case 4: memcpy(dst, src, 52); break;
    default: memcpy(dst, src, (size_t)rows * 13); break;
    }
}

/* Negative starts encode a sparse 32-row mask at the complemented offset.
 * A cursor survives packet boundaries; complete runs go straight from the
 * authoritative row buffer to the destination's final UDP payload. */
typedef struct { int start; uint32_t selection; } RowSpan;
typedef struct { int index, skip; uint32_t rest; } RowCursor;

static inline void write_spans(uint8_t *dst, const uint8_t *rows,
                               const RowSpan *spans, RowCursor *cursor, int needed) {
    while (needed > 0) {
        RowSpan span = spans[cursor->index];
        int n;
        if (span.start >= 0) {
            int available = (int)span.selection - cursor->skip;
            n = available < needed ? available : needed;
            copy_wire_rows(dst, rows + (size_t)(span.start + cursor->skip) * 13, n);
            cursor->skip += n;
            if (cursor->skip == (int)span.selection) {
                ++cursor->index;
                cursor->skip = 0;
            }
        } else {
            uint32_t mask = cursor->rest ? cursor->rest : span.selection;
            const uint8_t *base = rows + (size_t)(~span.start) * 13;
            n = 0;
            do {
                unsigned bit = __builtin_ctz(mask);
                mask &= mask - 1;
                memcpy(dst + (size_t)n * 13, base + (size_t)bit * 13, 13);
                ++n;
            } while (mask && n < needed);
            cursor->rest = mask;
            if (!mask) ++cursor->index;
        }
        dst += (size_t)n * 13;
        needed -= n;
    }
}
typedef void (*PortJob)(int worker, int port);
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
