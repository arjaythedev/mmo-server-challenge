/* Exercise inline, early inline and background UDP receive. */
#define _GNU_SOURCE
#include "../linux.h"
#include <arpa/inet.h>
#include <assert.h>
#include <sched.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <unistd.h>

enum { PORTS = 16, BURST = 81, ROUNDS = 12 };
static unsigned expected[PORTS];
static uint64_t client;

/* Requeue busy ports while light ports retire. A dispatch may return
 * before idle threads wake, but never before all turns have finished. */
static atomic_int busy[PORTS], workers[PORTS];
static int progress[PORTS], turns[PORTS];

static int turn(int worker, int port, int start) {
    assert(worker >= 0 && worker < PORTS && port >= 0 && port < PORTS);
    assert(!atomic_exchange(&busy[port], 1));
    assert(!atomic_exchange(&workers[worker], 1));
    assert(progress[port] == start);
    if ((start + port) % 7 == 0) sched_yield();
    progress[port] = start + 1;
    int next = progress[port] < turns[port] ? progress[port] : 0;
    atomic_store(&workers[worker], 0);
    atomic_store(&busy[port], 0);
    return next;
}

static void check_turns(void) {
    for (int i = 0; i < 80; ++i) {
        for (int p = 0; p < PORTS; ++p) {
            progress[p] = 0;
            turns[p] = 1 + (i + p*13) % 21;
        }
        net_fanout(turn, i % 3 ? 3000 : 1);
        for (int p = 0; p < PORTS; ++p)
            assert(!atomic_load(&busy[p]) && progress[p] == turns[p]);
    }
}

static void check_port(int port, unsigned start) {
    Incoming *messages = net_input(port);
    for (int i = 0; i < net_received(port); ++i) {
        const Incoming *packet = &messages[i];
        unsigned serial = start + i;
        assert(packet->peer == client && packet->size == 8 + (int)(serial % 51));
        assert(wire_read_le(packet->bytes, 4) == (unsigned)port);
        assert(wire_read_le(packet->bytes + 4, 4) == serial);
        for (int j = 8; j < packet->size; ++j)
            assert(packet->bytes[j] == (uint8_t)(serial ^ j));
    }
}

int main(void) {
    if (!getenv("PORT")) setenv("PORT", "29136", 1);
    setenv("BIND_ADDRESS", "127.0.0.1", 1);
    int base = atoi(getenv("PORT"));
    assert(net_open() == 0);
    check_turns();
    int fd = socket(AF_INET, SOCK_DGRAM, 0);
    struct sockaddr_in local = {.sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
    assert(fd >= 0 && bind(fd, (void *)&local, sizeof local) == 0);
    socklen_t size = sizeof local;
    assert(getsockname(fd, (void *)&local, &size) == 0);
    client = ((uint64_t)local.sin_addr.s_addr << 16) | local.sin_port;

    for (unsigned r = 0; r < ROUNDS; ++r) {
        for (int p = 0; p < PORTS; ++p) {
            struct sockaddr_in dest = local;
            dest.sin_port = htons(base + p);
            uint8_t data[1401] = {0};
            for (unsigned n = 0; n < BURST + 2; ++n) {
                /* Cross the batch boundary before sleeping, then append
                 * the tail on the same socket before net_collect. Every
                 * other round takes the ordinary no-slack path. */
                if (p == PORTS-1 && n == 70 && (r & 1))
                    net_wait(net_now() + 15000000);
                unsigned serial = r * BURST + n;
                int length = n == BURST ? 1401 : n > BURST ? 0 : (int)(8 + serial % 51);
                wire_write_le(data, p, 4);
                wire_write_le(data + 4, serial, 4);
                for (int j = 8; j < length; ++j) data[j] = (uint8_t)(serial ^ j);
                assert(sendto(fd, data, length, 0, (void *)&dest, sizeof dest) == length);
            }
        }
        /* Receivers can already be filling the other half. */
        if (r & 1) net_wait(net_now());
        else usleep(4000);
        for (int p = 0; p < PORTS; ++p)
            check_port(p, expected[p] - net_received(p));
        uint64_t deadline = net_now() + 3000000000ULL;
        for (;;) {
            net_collect(r == 0 ? 0 : 3000);
            int complete = 1;
            for (int p = 0; p < PORTS; ++p) {
                check_port(p, expected[p]);
                expected[p] += net_received(p);
                assert(expected[p] <= (r+1) * BURST);
                complete &= expected[p] == (r+1) * BURST;
            }
            if (complete) break;
            assert(net_now() < deadline);
            usleep(1000);
        }
    }
    close(fd);
    puts("All 16 ports preserved turn ownership, payloads, lengths, peers and order");
    return 0;
}
