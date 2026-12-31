/* Compare the generated server's actual rows, INFO and LEAVE frames with
 * an exhaustive circle test. Exercise the same scenes along both map axes. */
#define main casino_main
#include "../build/reliable-server.c"
#undef main
#include <math.h>
#include <stdio.h>
#include <stdlib.h>

enum { guests = 600 };
static uint8_t listed[guests][guests];
static int viewer, population;
static unsigned long long pairs, rows, notices, exits;
#define CHECK(x) do { \
    if (!(x)) { \
        fprintf(stderr, "line %d, tick %u, viewer %d: %s\n", __LINE__, server_tick, viewer, #x); \
        exit(1); \
    } \
} while (0)

static void board(int slot, unsigned run, float x, float y) {
    server_Player *p = &server_players.v[slot];
    *p = (server_Player){
        .id=(run << 16)+slot, .x=x, .y=y, .joined=true, .born=server_tick, .heard=server_tick,
        .survey_phase=slot%4, .storage=&server_session_storage.v[slot]
    };
    *p->storage = (server_SessionStorage){.out_mask=7, .outgoing=p->storage->inline_out};
    uint8_t *intro = server_introductions.v[slot];
    /* Vary every INFO length from one to sixteen. Reusing a slot
     * changes the name as well as the generation in its ID. */
    int length = 1 + (slot + run) % 16;
    wire_write_le(intro, 6 + length, 2);
    intro[2] = 0x84;
    wire_write_le(intro+3, p->id, 4);
    intro[7] = length;
    for (int j = 0; j < length; j++)
        intro[8+j] = 'a' + (slot + run + 7*j) % 26;
    server_active.v[population++] = slot;
}

/* Consume all messages as if the client had acknowledged them before the
 * next tick. The reliable-window checks cover delayed ACKs independently. */
static void messages(server_Player *p) {
    server_commit_reliable(p);
    CHECK(!p->closing);
    server_SessionStorage *s = p->storage;
    const uint8_t *data = (const uint8_t *)s->frames;
    for (int i=0; i<s->tail; ) {
        CHECK(s->tail-i >= 6);
        int end = i+6+(int)wire_read_le(data+i+4, 2);
        CHECK(end <= s->tail);
        i += 6;
        while (i < end) {
            CHECK(end-i >= 3);
            int n = 2+(int)wire_read_le(data+i, 2);
            const uint8_t *b = data+i;
            CHECK(i+n <= end && n >= 9);
            if (b[2] == 0x84) {
                unsigned id = wire_read_le(b+3, 4), slot = id & 65535;
                CHECK(slot < (unsigned)population && server_players.v[slot].id == id);
                unsigned generation = id >> 16;
                int length = 1 + (slot + generation) % 16;
                CHECK(n == 8 + length && b[7] == length);
                for (int j = 0; j < length; j++)
                    CHECK(b[8+j] == 'a' + (slot + generation + 7*j) % 26);
                CHECK(!listed[viewer][slot]);
                listed[viewer][slot] = 1;
                ++notices;
            } else {
                CHECK(b[2] == 0x83 && wire_read_le(b+3, 4) == server_tick);
                CHECK(n == 9+4*(int)wire_read_le(b+7, 2));
                for (int j=9; j<n; j+=4) {
                    unsigned id = wire_read_le(b+j, 4), slot = id & 65535;
                    CHECK(slot < (unsigned)population && server_players.v[slot].id == id);
                    CHECK(listed[viewer][slot]);
                    listed[viewer][slot] = 0;
                    ++exits;
                }
            }
            i += n;
        }
    }
    s->head = s->tail = 0;
    p->acked = p->next_out;
}

static void compare(void) {
    server_Player *p = &server_players.v[viewer];
    server_Fanout *w = &server_fanout.v[0];
    for (int i=0; i<w->touched_count; ++i) w->known[w->touched[i]] = 0;
    w->touched_count = w->row_count = w->edge_count = w->span_count = 0;
    w->large = false;
    uint8_t previous[guests];
    memcpy(previous, listed[viewer], sizeof previous);
    bool full = p->born == server_tick || (server_tick+p->survey_phase)%4 == 0;
    if (full) server_survey(w, p);
    else server_nearby(w, p);
    messages(p);

    /* Use the real span writer, including the last short copy. */
    uint8_t bytes[13*guests], seen[guests] = {0};
    RowCursor cursor = {0};
    CHECK(w->row_count >= 0 && w->row_count < population);
    write_spans(bytes, server_ordered_rows, w->spans, w->edges, w->edge_count, &cursor, w->row_count);
    for (int i=0; i<w->row_count; ++i) {
        uint8_t *b = bytes+13*i;
        unsigned id = wire_read_le(b, 4), slot = id & 65535;
        CHECK(slot < (unsigned)population && !seen[slot] && listed[viewer][slot]);
        server_Player *q = &server_players.v[slot];
        CHECK(q->id == id && wire_read_float(b+4) == q->x && wire_read_float(b+8) == q->y);
        seen[slot] = 1;
        ++rows;
    }
    float best = INFINITY;
    for (int slot=0; slot<population; ++slot) {
        server_Player *q = &server_players.v[slot];
        float dx=q->x-p->x, dy=q->y-p->y, d=dx*dx+dy*dy;
        CHECK(seen[slot] == (p != q && d <= (full ? 22500 : 2500)));
        CHECK(listed[viewer][slot] == (seen[slot] || (!full && previous[slot])));
        if (p != q && d <= 22500 && d < best) best = d;
        ++pairs;
    }

    /* The game uses the same index for chat and the nearest tip. */
    int x = (int)p->x/32, y = (int)p->y/32;
    nlmulret_nlcint_nlcint r = server_game_cell_range(x,y);
    CHECK(r.r1 <= server_order_index.v[viewer] && server_order_index.v[viewer] < r.r2);
    CHECK(r.r1 >= 0 && r.r2 <= population);
    for (int i=r.r1; i<r.r2; ++i) {
        CHECK((int)server_ordered_now.x[i]/32 == x && (int)server_ordered_now.y[i]/32 == y);
    }
    uint32_t id = server_nearest_guest(p);
    if (!isfinite(best)) CHECK(id == 0);
    else {
        CHECK(id && (id & 65535) < (unsigned)population);
        server_Player *q = &server_players.v[id & 65535];
        float dx=q->x-p->x, dy=q->y-p->y;
        CHECK(q != p && id == q->id && dx*dx+dy*dy == best);
    }
}

static void exercise(unsigned run, int offset, int transpose) {
    memset(listed, 0, sizeof listed);
    population = 0;
    int directions = 0;
    for (int t=0; t<48; ++t, ++server_tick) {
        /* Add one passenger to each of three lines of 191. Each strip
         * becomes dense at 192. Then contract along one axis and expand
         * across the other, leaving exact radius samples stationary. */
        int n = t < 9 ? 573+3*t : guests;
        while (population < n) {
            int i=population, lane=i%3;
            float x = offset+(i/3)%193, y=offset+lane*32;
            if (i >= 586) {
                int mark = (i-586)%7;
                float target = offset+(i<593 ? 50 : 150);
                float sample[] = {offset, target, nextafterf(target, 0), nextafterf(target, INFINITY),
                                  offset+30, offset+40, offset+90};
                x = sample[mark];
                y = offset+(mark == 4 ? 40 : mark == 5 ? 30 : mark == 6 ? 120 : 0);
            }
            if (run > 4) { x = 10000-x; y = 10000-y; }
            board(i, run, transpose ? y : x, transpose ? x : y);
        }
        server_active_count = population;
        for (int i=0; i<population && i<586; ++i) {
            server_Player *p = &server_players.v[i];
            /* Horizontal contraction and vertical spread, then reverse.
             * Some passengers push against the map edge at full speed. */
            int sign = (run > 4 ? -1 : 1)*(t < 29 ? 1 : -1);
            float dx = i%11 == 0 ? -5 : (96-(i/3)%193)*.033f;
            float dy = i%11 == 0 ? 0 : (i%127-63)*.057f;
            if (t < 9) dx = dy = 0;
            p->dx = sign*(transpose ? dy : dx)/5;
            p->dy = sign*(transpose ? dx : dy)/5;
            CHECK(p->dx*p->dx+p->dy*p->dy <= 1);
        }
        /* The live tick reserves its row buffer before building the index. */
        server_ordered_rows = net_begin_rows(13*guests + 3);
        server_move_and_index();
        if (t >= 9) directions |= server_vertical_strips ? 2 : 1;
        for (viewer=0; viewer<population; ++viewer) compare();
    }
    CHECK(directions == 3);
    for (int i=0; i<population; ++i) {
        server_Player *p = &server_players.v[i];
        free(p->visible);
        free(p->storage->frames);
        if (p->storage->out_mask >= 8) free(p->storage->outgoing);
    }
}

int main(void) {
    CHECK(casino_load_terrain());
    prepare_edges();
    server_tick=1;
    /* Map edges in both directions and interior lanes near the middle. */
    for (int i=0; i<8; ++i) exercise(i+1, i%4 < 2 ? 0 : 4928, i%2);
    CHECK(exits && notices && rows);
    printf("%llu pairs, %llu rows, %llu introductions, %llu departures\n", pairs, rows, notices, exits);
    return 0;
}
