/* Receive half a fixed-input replay over real loopback UDP.
 * On SIGTERM, finish draining queued data and report the received byte count. */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <linux/udp.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <stdint.h>
#include <time.h>

enum { BATCH = 8, SERVER_PORTS = 16, BASE_PORT = 17300 };
static volatile sig_atomic_t stopping;
static unsigned char payload[BATCH][65536];

static void stop(int sig) {
    (void)sig;
    stopping = 1;
}

static void fail(const char *operation) {
    perror(operation);
    exit(2);
}

/* Audit the fixed-population loopback run after the kernel has split GSO
 * and possibly joined packets again with GRO. One queue belongs to one
 * session. The guest decoder checks the actual contents before delivery. */

struct stream {
    uint32_t session, tick, part, parts, ends;
    unsigned long long rows, packets;
    int broken;
};

/* The two most recent 600-tick windows of each player's best observed
 * schedule. Follow crates/bot/src/{shard,metrics}.rs, starting at the
 * first delivered snapshot since the warmup never enters these sockets. */
enum { JITTER_MS = 2001 };
static unsigned long long jitter[JITTER_MS];
struct tick_clock { int64_t prior, current; };

static void delivered(struct tick_clock *clock, unsigned index, int64_t now) {
    int64_t origin = now - (int64_t)index * 50000000;
    if (index % 600 == 0) {
        clock->prior = index ? clock->current : origin;
        clock->current = origin;
    }
    if (origin < clock->current) clock->current = origin;
    int64_t best = clock->prior < clock->current ? clock->prior : clock->current;
    int64_t ms = (origin - best) / 1000000;
    ++jitter[ms < JITTER_MS ? ms : JITTER_MS - 1];
}

static inline unsigned read16(const unsigned char *p) {
    return p[0] | ((unsigned)p[1] << 8);
}

static inline uint32_t read32(const unsigned char *p) {
    return read16(p) | ((uint32_t)read16(p + 2) << 16);
}

/* Order is a property we test on loopback. The live client can tolerate
 * reordering. The first measured tick follows an unobserved warmup. */
static int snapshot(struct stream *s, const unsigned char *p, unsigned n) {
    if (n < 21 || n > 1400 || p[0] != 5 || p[17] != s->part || p[17] >= p[18])
        return 0;
    uint32_t session = read32(p + 1), tick = read32(p + 9);
    if (!s->packets) {
        s->session = session;
        s->tick = tick;
    }
    if (!s->part) s->parts = p[18];
    if (s->session != session || s->tick != tick || s->parts != p[18]) return 0;
    unsigned chunks = read16(p + 19);
    p += 21;
    n -= 21;
    for (unsigned i = 0; i < chunks; ++i) {
        if (n < 6) return 0;
        unsigned size = read16(p + 4) + 6;
        if (size > n) return 0;
        p += size;
        n -= size;
    }
    int end = 0;
    while (n >= 2 && read16(p)) {
        unsigned len = read16(p);
        if (len + 2 > n || end) return 0;
        if (p[2] == 0x82) {
            if (len < 7 || read32(p + 3) != tick || len != 7 + 13 * read16(p + 7))
                return 0;
            s->rows += read16(p + 7);
        } else if (p[2] == 0x87) {
            if (len != 19 || read32(p + 3) != tick) return 0;
            end = 1;
        }
        p += len + 2;
        n -= len + 2;
    }
    /* GSO may zero-pad nonterminal segments to a common width. */
    for (unsigned i = 0; i < n; ++i)
        if (p[i]) return 0;
    ++s->part;
    if (end != (s->part == s->parts)) return 0;
    if (end) {
        ++s->tick;
        ++s->ends;
        s->part = 0;
    }
    ++s->packets;
    return 1;
}

static int audit_receive(struct stream *s, struct mmsghdr *message, const unsigned char *p) {
    struct msghdr *h = &message->msg_hdr;
    unsigned left = message->msg_len, width = left;
    if (!left || (h->msg_flags & MSG_CTRUNC)) return 0;
    for (struct cmsghdr *c = CMSG_FIRSTHDR(h); c; c = CMSG_NXTHDR(h, c)) {
        if (c->cmsg_level != IPPROTO_UDP || c->cmsg_type != UDP_GRO) continue;
        if (c->cmsg_len < CMSG_LEN(sizeof(int))) return 0;
        int segment;
        memcpy(&segment, CMSG_DATA(c), sizeof segment);
        if (segment <= 0 || segment > 1400) return 0;
        width = (unsigned)segment;
    }
    while (left) {
        unsigned n = left < width ? left : width;
        if (!snapshot(s, p, n)) return 0;
        left -= n;
        p += n;
    }
    return 1;
}

int main(int argc, char **argv) {
    if ((argc != 2 && argc != 3) || (strcmp(argv[1], "0") && strcmp(argv[1], "1"))) {
        fputs("Usage: udp-drain 0|1 [players]\n", stderr);
        return 2;
    }
    long players = 20000;
    if (argc == 3) {
        char *end;
        players = strtol(argv[2], &end, 10);
        if (*end || players < 1 || players > 65000) {
            fputs("Player count must be between 1 and 65000.\n", stderr);
            return 2;
        }
    }
    const char *mode = getenv("CROWD_PLAYER_SOCKETS");
    int separate = mode && atoi(mode);
    const char *verify = getenv("CROWD_VERIFY_TICKS");
    unsigned expected = separate && verify ? strtoul(verify, NULL, 10) : 0;
    int first = atoi(argv[1]);
    int groups = separate ? (int)players : (int)(players + SERVER_PORTS - 1) / SERVER_PORTS;
    /* Only the receiver needs extra descriptors. Never change the hard limit. */
    struct rlimit limit;
    if (getrlimit(RLIMIT_NOFILE, &limit)) fail("getrlimit");
    rlim_t needed = (groups + 1) / 2 + 16;
    if (limit.rlim_cur < needed) {
        limit.rlim_cur = needed;
        if (needed > limit.rlim_max) {
            fputs("Not enough file descriptors for these UDP queues.\n", stderr);
            return 2;
        }
        if (setrlimit(RLIMIT_NOFILE, &limit)) fail("setrlimit");
    }
    struct queue { int fd; unsigned long long bytes; struct stream audit; };
    struct queue *queues = calloc(groups, sizeof *queues);
    if (!queues) fail("calloc");
    const char *pace = getenv("CROWD_PACE");
    struct tick_clock *clocks = NULL;
    if (expected && pace && atoi(pace)) {
        clocks = calloc(groups, sizeof *clocks);
        if (!clocks) fail("calloc");
    }
    int poller = epoll_create1(EPOLL_CLOEXEC);
    if (poller < 0)
        fail("epoll_create1");
    signal(SIGTERM, stop);
    signal(SIGINT, stop);
    struct sockaddr_in addr = {.sin_family = AF_INET};
    for (int i = first; i < groups; i += 2) {
        int fd = socket(AF_INET, SOCK_DGRAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
        int enable = 1, buffer = 4 * 1024 * 1024;
        if (fd < 0)
            fail("socket");
        if (setsockopt(fd, IPPROTO_UDP, UDP_GRO, &enable, sizeof enable))
            fail("UDP_GRO");
        if (setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &buffer, sizeof buffer))
            fail("SO_RCVBUF");
        addr.sin_addr.s_addr = htonl(0x7f421604u + (separate ? i % SERVER_PORTS + 1 : 0));
        addr.sin_port = htons(BASE_PORT + (separate ? i / SERVER_PORTS : i));
        if (bind(fd, (void *)&addr, sizeof addr))
            fail("bind");
        queues[i].fd = fd;
        struct epoll_event watch = {.events = EPOLLIN, .data.ptr = &queues[i]};
        if (epoll_ctl(poller, EPOLL_CTL_ADD, fd, &watch))
            fail("epoll_ctl");
    }
    struct mmsghdr messages[BATCH] = {0};
    struct iovec iov[BATCH];
    _Alignas(struct cmsghdr) unsigned char control[BATCH][CMSG_SPACE(sizeof(int))];
    for (int i = 0; i < BATCH; ++i) {
        iov[i] = (struct iovec){payload[i], sizeof payload[i]};
        messages[i].msg_hdr.msg_iov = &iov[i];
        messages[i].msg_hdr.msg_iovlen = 1;
        if (expected) {
            messages[i].msg_hdr.msg_control = control[i];
            messages[i].msg_hdr.msg_controllen = sizeof control[i];
        }
    }
    fputs("ready\n", stderr);
    unsigned long long bytes = 0, messages_read = 0;
    struct epoll_event events[128];
    for (;;) {
        int draining = stopping;
        int ready = epoll_wait(poller, events, 128, draining ? 0 : 200);
        if (ready < 0) {
            if (errno == EINTR)
                continue;
            fail("epoll_wait");
        }
        if (draining && !ready)
            break;
        for (int i = 0; i < ready; ++i) {
            struct queue *q = events[i].data.ptr;
            int n = recvmmsg(q->fd, messages, BATCH, MSG_DONTWAIT, NULL);
            if (n < 0) {
                if (errno == EAGAIN || errno == EINTR)
                    continue;
                fail("recvmmsg");
            }
            /* Sample once per drain, as soon as the batch is in userspace.
             * This includes queueing and receiver scheduling, and excludes
             * the time to parse the batch itself. */
            struct timespec arrival;
            if (clocks && clock_gettime(CLOCK_MONOTONIC, &arrival)) fail("clock_gettime");
            unsigned prior = q->audit.ends;
            messages_read += n;
            for (int j = 0; j < n; ++j) {
                if (messages[j].msg_hdr.msg_flags & MSG_TRUNC) {
                    fputs("Truncated UDP receive\n", stderr);
                    return 2;
                }
                q->bytes += messages[j].msg_len;
                if (expected) {
                    if (!audit_receive(&q->audit, &messages[j], payload[j])) q->audit.broken = 1;
                    /* recvmmsg replaces the capacity with the length received. */
                    messages[j].msg_hdr.msg_controllen = sizeof control[j];
                }
            }
            if (clocks) {
                int64_t now = (int64_t)arrival.tv_sec * 1000000000 + arrival.tv_nsec;
                for (; prior < q->audit.ends; ++prior)
                    delivered(&clocks[q - queues], prior, now);
            }
        }
    }
    for (int i = first; i < groups; i += 2) bytes += queues[i].bytes;
    printf("{\"bytes\":%llu,\"gro_messages\":%llu", bytes, messages_read);
    if (expected) {
        unsigned broken = 0;
        unsigned long long rows = 0, ends = 0, packets = 0;
        for (int i = first; i < groups; i += 2) {
            const struct stream *s = &queues[i].audit;
            if (s->broken || s->ends != expected || s->part) ++broken;
            rows += s->rows;
            ends += s->ends;
            packets += s->packets;
        }
        printf(",\"bad_streams\":%u,\"received_state_records\":%llu,"
               "\"received_tick_ends\":%llu,\"received_datagrams\":%llu", broken, rows, ends, packets);
    }
    if (clocks) {
        printf(",\"jitter\":[");
        for (int i = 0; i < JITTER_MS; ++i)
            printf("%s%llu", i ? "," : "", jitter[i]);
        putchar(']');
        free(clocks);
    }
    if (separate) {
        printf(",\"received_by_player\":[");
        for (int i = first; i < groups; i += 2)
            printf("%s%llu", i == first ? "" : ",", queues[i].bytes);
        putchar(']');
    }
    puts("}");
    free(queues);
    return 0;
}
