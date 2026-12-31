/* Measure the cost of one minimum-size v1 tick per recipient using the real
 * port queues and kernel sockets. The full-game driver measures actual play. */
#define _GNU_SOURCE
#include "linux.h"
#include <arpa/inet.h>
#include <endian.h>
#include <pthread.h>
#include <sched.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>
enum { CLIENTS = 20000, GROUPS = 1250, PORTS = 16, WARM = 20, STEPS = 360, BATCH = 32 };
static uint64_t peers[GROUPS], first, last, gaps, count;
static unsigned tick, latest[CLIENTS];
static int fds[GROUPS], available[4];
static _Atomic int done = 0;
static void put32(unsigned char *p, uint32_t x) {
    x = htole32(x);
    memcpy(p, &x, 4);
}
static int encode(int worker, int port, int start) {
    (void)worker;
    for (unsigned j = start; j < GROUPS; j++) {
        WireSegment *s = net_segments(port, 0, 0);
        s->size = 42;
        s->shared = NULL;
        memset(s->bytes, 0, 42);
        s->bytes[0] = 5;
        put32(s->bytes + 1, 65536u + j * 16 + port);
        put32(s->bytes + 5, 1);
        put32(s->bytes + 9, tick);
        put32(s->bytes + 13, 1);
        s->bytes[18] = 1;
        s->bytes[21] = 19;
        s->bytes[23] = 0x87;
        put32(s->bytes + 24, tick);
        net_send_snapshot(port, peers[j], s, 1);
    }
    net_flush_port(port);
    return 0;
}
static void pin(int first_cpu, int stop) {
    cpu_set_t cpus;
    CPU_ZERO(&cpus);
    for (int i = first_cpu; i < stop; i++)
        CPU_SET(available[i], &cpus);
    if (sched_setaffinity(0, sizeof cpus, &cpus)) {
        perror("affinity");
        exit(2);
    }
}
static void *read_all(void *unused) {
    (void)unused;
    pin(3, 4);
    struct mmsghdr m[BATCH] = {0};
    struct iovec vec[BATCH];
    unsigned char data[BATCH][42];
    for (int n = 0; n < BATCH; n++) {
        vec[n] = (struct iovec){data[n], 42};
        m[n].msg_hdr.msg_iov = vec + n;
        m[n].msg_hdr.msg_iovlen = 1;
    }
    uint64_t until = 0;
    while (!until || net_now() < until) {
        if (!until && atomic_load(&done))
            until = net_now() + 600000000;
        for (int j = 0; j < GROUPS; j++) {
            int n = recvmmsg(fds[j], m, BATCH, MSG_DONTWAIT, NULL);
            if (n <= 0)
                continue;
            uint64_t stamp = net_now();
            for (int q = 0; q < n; q++) {
                uint32_t sid, t;
                memcpy(&sid, data[q] + 1, 4);
                memcpy(&t, data[q] + 9, 4);
                t = le32toh(t);
                unsigned index = le32toh(sid) - 65536;
                if (index >= CLIENTS || index / 16 != (unsigned)j || t == 0 || m[q].msg_len != 42)
                    abort();
                if (t > WARM) {
                    if (!first)
                        first = stamp;
                    last = stamp;
                    ++count;
                    if (latest[index] && t != latest[index] + 1)
                        ++gaps;
                }
                latest[index] = t;
            }
        }
        const struct timespec pause = {.tv_nsec = 1000000};
        nanosleep(&pause, NULL);
    }
    return NULL;
}
int main(void) {
    cpu_set_t mask;
    unsigned n = 0;
    if (sched_getaffinity(0, sizeof mask, &mask)) {
        perror("affinity");
        return 2;
    }
    for (int i = 0; i < CPU_SETSIZE && n < 4; i++)
        if (CPU_ISSET(i, &mask))
            available[n++] = i;
    if (n < 4) {
        fputs("Select at least four CPUs for three server cores and one receiver.\n", stderr);
        return 2;
    }
    if (setenv("BIND_ADDRESS", "127.0.0.1", 1))
        return 2;
    for (unsigned j = 0; j < GROUPS; j++) {
        struct sockaddr_in a = {.sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
        int fd = socket(AF_INET, SOCK_DGRAM | SOCK_NONBLOCK, 0), sz = 1 << 20;
        if (fd < 0 || bind(fd, (void *)&a, sizeof a))
            return 2;
        setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &sz, sizeof sz);
        socklen_t len = sizeof a;
        if (getsockname(fd, (void *)&a, &len))
            return 2;
        peers[j] = ((uint64_t)a.sin_addr.s_addr << 16) | a.sin_port;
        fds[j] = fd;
    }
    pthread_t thread;
    if (pthread_create(&thread, NULL, read_all, NULL))
        return 2;
    pin(0, 3);
    if (net_open())
        return 2;
    uint64_t target = net_now();
    for (tick = 1; tick <= WARM + STEPS; tick++) {
        net_fanout(encode, CLIENTS);
        target += 50000000;
        net_wait(target);
    }
    atomic_store(&done, 1);
    pthread_join(thread, NULL);
    double secs = (last - first) / 1e9 + .05;
    printf("{\"workload\":\"empty 42-byte tick, real loopback "
           "UDP\",\"players\":%d,\"expected\":%u,\"received\":%llu,\"gap_events\":%llu,\"elapsed_"
           "s\":%.3f,\"mean_hz\":%.3f}\n",
           CLIENTS, CLIENTS * STEPS, (unsigned long long)count, (unsigned long long)gaps, secs,
           count / secs / CLIENTS);
    return count != (uint64_t)CLIENTS * STEPS || gaps != 0;
}
