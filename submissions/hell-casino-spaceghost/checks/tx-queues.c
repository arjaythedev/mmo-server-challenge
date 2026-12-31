/* Exercise the real queue selector on loopback. The narrow bind hook lets
 * one test fail partway through startup without changing a resource limit. */
#define _GNU_SOURCE
#include <assert.h>
#include <errno.h>
#include <sys/socket.h>
static int fail_at, binds;
static int test_bind(int fd, const struct sockaddr *address, socklen_t length) {
    if (++binds == fail_at) {
        errno = EADDRINUSE;
        return -1;
    }
    return bind(fd, address, length);
}

#define bind test_bind
#include "../linux.c"
#undef bind

static pthread_barrier_t start;
static int seen[PORTS];

static int echo(int worker, int port, int offset) {
    assert(!offset);
    /* Every worker has to take part, including the simulation thread. */
    pthread_barrier_wait(&start);
    if (dedicated) {
        assert(outputs == worker_sockets[worker]);
        assert(sched_getcpu() == worker_cpu[worker]);
    } else assert(outputs == fds);
    ++seen[worker];
    Incoming *packet = net_input(port);
    assert(net_received(port) == 1);
    assert(packet->size == 2 && packet->bytes[0] == port);
    net_send(port, packet->peer, packet->bytes, packet->size);
    net_flush_port(port);
    return 0;
}

static void check_hashes(unsigned count, const cpu_set_t *allowed) {
    QueueMeter meter;
    assert(!meter_open(&meter, count));
    for (int w = 0; w < worker_count; ++w) {
        assert(CPU_ISSET(worker_cpu[w], allowed));
        for (int other = 0; other < w; ++other)
            assert(worker_cpu[w] != worker_cpu[other]);
        for (int p = 0; p < PORTS; ++p) {
            /* Explicit counts have no IRQ hints. */
            int fd = worker_sockets[w][p];
            assert(meter_read(&meter, fd) == w % (int)count);
        }
    }
    close(meter.fd);
}

int main(int argc, char **argv) {
    cpu_set_t allowed;
    assert(!sched_getaffinity(0, sizeof allowed, &allowed));
    int n = CPU_COUNT(&allowed);
    int workers = n >= 4 ? 4 : n >= 2 ? 2 : 1;
    int rollback = argc == 2 && !strcmp(argv[1], "rollback");
    assert(argc == 1 || rollback);
    if (rollback) fail_at = PORTS + 1 + 6;
    setenv("BIND_ADDRESS", "127.0.0.1", 1);
    setenv("FANOUT_TX_QUEUES", "4", 0);
    setenv("FANOUT_WORKERS", workers == 4 ? "4" : workers == 2 ? "2" : "1", 1);
    setenv("FANOUT_RECEIVERS", "0", 1);
    setenv("FANOUT_SENDERS", "0", 1);
    setenv("PORT", "29136", 0);
    int base = atoi(getenv("PORT"));
    unsigned count = (unsigned)atoi(getenv("FANOUT_TX_QUEUES"));
    assert(net_open() == 0);
    assert(worker_count == workers && dedicated == (count && !rollback));
    if (rollback) assert(binds == fail_at);
    if (dedicated) check_hashes(count, &allowed);
    assert(!pthread_barrier_init(&start, NULL, workers));

    for (int round = 0; round < 32; ++round) {
        int client[PORTS];
        for (int p = 0; p < PORTS; ++p) {
            int fd = client[p] = socket(AF_INET, SOCK_DGRAM | SOCK_NONBLOCK, 0);
            struct sockaddr_in to = {.sin_family = AF_INET, .sin_port = htons(base+p),
                                     .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
            assert(fd >= 0 && !connect(fd, (struct sockaddr *)&to, sizeof to));
            uint8_t data[] = {p, round};
            assert(send(fd, data, sizeof data, 0) == 2);
        }
        net_collect(0);
        net_fanout(echo, 4096);
        for (int p = 0; p < PORTS; ++p) {
            uint8_t data[3];
            /* Connected UDP rejects replies with the wrong source port. */
            assert(recv(client[p], data, sizeof data, 0) == 2);
            assert(data[0] == p && data[1] == round);
            close(client[p]);
        }
    }
    for (int w = 0; w < workers; ++w) assert(seen[w] == 32*PORTS/workers);
    pthread_barrier_destroy(&start);
    puts("All workers replied from the original ports to 512 connected clients");
    return 0;
}
