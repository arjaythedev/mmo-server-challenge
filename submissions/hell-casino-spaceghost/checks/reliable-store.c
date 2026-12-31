/* Keep a second copy of every pending message in a simple fixed-size ring.
 * Exercise the generated Nelua code so the check covers the real packet
 * parser, growing storage, header writer and retransmission policy. */
#define main casino_main
#include "../build/reliable-server.c"
#undef main
#include <stdio.h>
#include <stdlib.h>

#define CHECK(x) do { \
    if (!(x)) { \
        fprintf(stderr, "line %d, tick %u, assertion %s failed\n", __LINE__, server_tick, #x); \
        exit(1); \
    } \
} while (0)

typedef struct {
    int n;
    uint32_t sent;
    uint8_t body[1300];
} Entry;

static Entry ring[129];  /* 128 committed messages and one open message */
static WireSegment parts[255];
static uint8_t slab[255*1400];
static unsigned head, next_id, emitted, seed = 20261228, partial, checks, sends;
static server_Player *p;

static unsigned draw(unsigned n) {
    seed = 1664525u*seed + 1013904223u;
    return (seed >> 4) % n;
}

static Entry *entry(unsigned id) {
    return &ring[id % 129];
}

static void setup(void) {
    p = &server_players.v[777];
    *p = (server_Player){.id=65536+777, .peer=123, .port=7, .storage=&server_session_storage.v[777]};
    *p->storage = (server_SessionStorage){.out_mask=7, .outgoing=p->storage->inline_out};
    head = next_id = emitted = p->acked = p->next_out = p->sent = 1;
    memset(ring, 0, sizeof ring);
}

static void cleanup(void) {
    if (p->storage->out_mask >= 8) free(p->storage->outgoing);
    free(p->storage->frames);
}

static void ack(unsigned stop) {
    uint8_t data[21] = {5};
    wire_write_le(data+1, p->id, 4);
    wire_write_le(data+5, stop, 4);
    server_on_packet(7, 123, data, sizeof data, 1);
    if (stop > emitted) {
        CHECK(p->closing);
        return;
    }
    if (stop > head) {
        if (entry(next_id)->n) ++partial;
        head = stop;
        if (head == next_id && !entry(next_id)->n) {
            CHECK(!p->storage->head && !p->storage->tail);
            CHECK(p->storage->capacity <= 2*(1300+6));
        }
    }
    CHECK(!p->closing && p->acked == head);
}

static void commit(void) {
    server_commit_reliable(p);
    if (entry(next_id)->n) {
        if (next_id-head == 128) {
            CHECK(p->closing);
            return;
        }
        ++next_id;
        *entry(next_id) = (Entry){0};
    }
    CHECK(!p->closing && p->next_out == next_id && p->staged_size == 0);
}

static void append(int n) {
    if (n + entry(next_id)->n > 1300) {
        ++next_id;
        *entry(next_id) = (Entry){0};
    }
    CHECK(next_id-head <= 128);
    uint8_t *dst = server_reserve_frame(p, n);
    CHECK(dst && !p->closing && p->next_out == next_id);
    Entry *e = entry(next_id);
    for (int i = 0; i < n; ++i) e->body[e->n++] = dst[i] = (uint8_t)draw(256);
    CHECK(p->staged_size == e->n);
}

static void send_tick(void) {
    commit();
    server_Fanout *w = &server_fanout.v[0];
    w->packet_count = w->overflow = 0;
    w->stride = 1400;
    w->packets = parts;
    parts[0].bytes = slab;
    server_emit_reliable(w, p);
    CHECK(!w->overflow && !p->closing && p->sent == next_id);

    int retry = 24*1024, piece = 0, nrel = 0, used = 21;
    for (unsigned i = head; i < next_id; ++i) {
        Entry *e = entry(i);
        if (i < emitted) {
            if (server_tick-e->sent < 5 || e->n+6 > retry) continue;
            retry -= e->n+6;
        }
        if (used+6+e->n > 1400) {
            CHECK(used == parts[piece].size);
            CHECK(wire_read_le(parts[piece].bytes+19, 2) == (unsigned)nrel);
            ++piece;
            used = 21;
            nrel = 0;
        }
        CHECK(piece < w->packet_count && used+6+e->n <= parts[piece].size);
        const uint8_t *b = parts[piece].bytes+used;
        CHECK(wire_read_le(b, 4) == i && wire_read_le(b+4, 2) == (unsigned)e->n);
        CHECK(!memcmp(b+6, e->body, e->n));
        used += 6+e->n;
        ++nrel;
        ++checks;
        e->sent = server_tick;
    }
    CHECK(piece+1 == w->packet_count && used == parts[piece].size);
    CHECK(wire_read_le(parts[piece].bytes+19, 2) == (unsigned)nrel);
    emitted = next_id;
    ++server_tick;
    ++sends;
}

int main(void) {
    /* Fill the window and exhaust the retry budget. The next commit closes it. */
    setup();
    for (int i = 0; i < 128; ++i) {
        append(1300);
        commit();
    }
    send_tick();
    for (int i = 0; i < 40; ++i) send_tick();
    append(1300);
    commit();
    CHECK(p->closing);
    cleanup();

    /* Vary the split across an ACK that arrives with an open frame. */
    setup();
    for (int i = 1; i <= 1300; ++i) {
        append(1300-i+1);
        send_tick();
        append(i);
        ack(emitted);
        append(1300);
        send_tick();
        ack(emitted);
    }
    /* Interleave appends, promotions, partial ACKs, stale ACKs and retries. */
    for (int m = 0; m < 18000; ++m) {
        unsigned count = draw(24);
        for (unsigned k = 0; k < count && next_id-head < 125; ++k) {
            int n = draw(4) == 0 ? 3+draw(1298) : 3+draw(76);
            append(n);
            if (!draw(7)) commit();
            if (!draw(11) && head < emitted) ack(head+draw(emitted-head+1));
        }
        if (head > 1 && !draw(4)) ack(head-1);
        send_tick();
        if (!draw(5)) ack(emitted);
        else if (head < emitted && !draw(3)) ack(head+draw(emitted-head+1));
    }
    ack(emitted+1);
    cleanup();
    printf("%u ticks, %u messages and %u ACKs during open frames passed\n", sends, checks, partial);
}
