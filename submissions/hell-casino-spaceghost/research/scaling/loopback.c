#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <linux/udp.h>
#include <sys/epoll.h>
#include <sys/socket.h>
#include <unistd.h>
#include "guest.h"

enum { PORTS = 16, BATCH = 32, ALIAS_BASE = 0x7f420000 };
static struct sockaddr_in server[PORTS], source[BATCH];
static struct mmsghdr rx[BATCH];
static struct iovec rxbuf[BATCH];
static uint8_t bytes[BATCH][65536];
static union {
    struct cmsghdr alignment;
    char data[64];
} ancillary[BATCH];
static Guest *guests;
static int *sockets;
static unsigned port, count, offset, step, channels;
typedef union {
    struct cmsghdr alignment;
    char data[CMSG_SPACE(sizeof(struct in_pktinfo))];
} Route;
static Route *routes;
static void die(const char *what) {
    perror(what);
    exit(2);
}
static void send_inputs(int fd, struct mmsghdr *msgs, int n) {
    for (int i = 0; i < n;) {
        int sent = sendmmsg(fd, msgs + i, n - i, MSG_DONTWAIT);
        if (sent > 0)
            i += sent;
        else if (errno != EINTR)
            break;
    }
}
static void send_channel(unsigned channel, unsigned limit) {
    struct mmsghdr msgs[BATCH];
    struct iovec iov[BATCH];
    uint8_t data[BATCH][96];
    int n = 0;
    for (unsigned group = channel; group * PORTS < limit; group += channels) {
        for (unsigned i = group * PORTS; i < limit && i < (group + 1) * PORTS; i++) {
            int len = guest_output(&guests[i], step, data[n]);
            if (!len)
                continue;
            iov[n] = (struct iovec){data[n], (size_t)len};
            msgs[n] = (struct mmsghdr){
                .msg_hdr = {.msg_name = &server[i % PORTS],
                            .msg_namelen = sizeof *server,
                            .msg_iov = &iov[n],
                            .msg_iovlen = 1,
                            .msg_control = routes ? routes[group].data : NULL,
                            .msg_controllen = routes ? sizeof routes[group].data : 0}};
            if (++n == BATCH) {
                send_inputs(sockets[channel], msgs, n);
                n = 0;
            }
        }
    }
    send_inputs(sockets[channel], msgs, n);
}
static int read_channel(unsigned channel, int measured) {
    int batch = routes ? BATCH : 16;
    for (unsigned pass = 0; pass < 4; pass++) {
        for (int i = 0; i < BATCH; i++)
            rx[i].msg_hdr.msg_controllen = sizeof ancillary[i].data;
        int n = recvmmsg(sockets[channel], rx, batch, MSG_DONTWAIT, NULL);
        if (n < 0) {
            if (errno == EINTR)
                continue;
            if (errno != EAGAIN && errno != EWOULDBLOCK)
                die("recvmmsg");
            return 0;
        }
        for (int i = 0; i < n; i++) {
            unsigned p = (unsigned)ntohs(source[i].sin_port) - port;
            if (p >= PORTS || source[i].sin_addr.s_addr != htonl(INADDR_LOOPBACK))
                continue;
            unsigned group = channel;
            struct msghdr *m = &rx[i].msg_hdr;
            if (m->msg_flags & (MSG_TRUNC | MSG_CTRUNC)) {
                fputs("Truncated loopback datagram or routing information\n", stderr);
                exit(2);
            }
            unsigned left = rx[i].msg_len, width = left;
            if (routes)
                group = UINT32_MAX;
            for (struct cmsghdr *c = CMSG_FIRSTHDR(m); c; c = CMSG_NXTHDR(m, c)) {
                if (c->cmsg_level == IPPROTO_UDP && c->cmsg_type == UDP_GRO) {
                    uint16_t segment;
                    memcpy(&segment, CMSG_DATA(c), sizeof segment);
                    width = segment;
                }
                if (routes && c->cmsg_level == IPPROTO_IP && c->cmsg_type == IP_PKTINFO) {
                    struct in_pktinfo info;
                    memcpy(&info, CMSG_DATA(c), sizeof info);
                    group = ntohl(info.ipi_addr.s_addr) - ALIAS_BASE - 1;
                }
            }
            if (group >= (count + PORTS - 1) / PORTS || group % channels != channel) {
                fputs("Unexpected loopback destination\n", stderr);
                exit(2);
            }
            unsigned index = group * PORTS + p;
            if (index >= count)
                continue;
            if (!width)
                continue;
            uint8_t *data = bytes[i];
            while (left) {
                unsigned size = left < width ? left : width;
                guest_input(&guests[index], data, size, measured);
                left -= size;
                data += size;
            }
        }
        if (n < batch)
            return 0;
    }
    return 1;
}
int main(int argc, char **argv) {
    if (argc < 5 || argc > 6) {
        fprintf(stderr, "PORT CLIENTS SECONDS CHASE_PERCENT [INDEX_OFFSET]\n");
        return 2;
    }
    port = atoi(argv[1]);
    count = atoi(argv[2]);
    unsigned seconds = atoi(argv[3]), chase = atoi(argv[4]);
    if (argc == 6)
        offset = atoi(argv[5]);
    if (!port || port > 65520 || !count || count > 65000 || !seconds || chase > 100)
        return 2;
    const char *speech = getenv("CHAT_PERCENT");
    if (speech) {
        char *end;
        unsigned long n = strtoul(speech, &end, 10);
        if (!*speech || *end || n > 100) return 2;
        chat_percent = n;
    }
    unsigned groups = (count + PORTS - 1) / PORTS;
    channels = groups;
    const char *shared = getenv("CROWD_CHANNELS");
    if (shared) {
        char *end;
        unsigned long n = strtoul(shared, &end, 10);
        if (!*shared || *end || n < 1 || n > 4096)
            return 2;
        if (n < groups)
            channels = n;
        routes = calloc(groups, sizeof *routes);
        if (!routes)
            die("calloc");
        /* A loopback address identifies each group when many share a socket. */
        for (unsigned i = 0; i < groups; i++) {
            struct msghdr m = {.msg_control = routes[i].data,
                               .msg_controllen = sizeof routes[i].data};
            struct cmsghdr *c = CMSG_FIRSTHDR(&m);
            c->cmsg_level = IPPROTO_IP;
            c->cmsg_type = IP_PKTINFO;
            c->cmsg_len = CMSG_LEN(sizeof(struct in_pktinfo));
            struct in_pktinfo info = {.ipi_spec_dst.s_addr = htonl(ALIAS_BASE + i + 1)};
            memcpy(CMSG_DATA(c), &info, sizeof info);
        }
    }
    guests = calloc(count, sizeof *guests);
    sockets = calloc(channels, sizeof *sockets);
    if (!guests || !sockets)
        die("calloc");
    for (unsigned i = 0; i < count; i++)
        guest_init(&guests[i], i + offset, chase);
    for (unsigned i = 0; i < PORTS; i++)
        server[i] = (struct sockaddr_in){.sin_family = AF_INET,
                                         .sin_addr.s_addr = htonl(INADDR_LOOPBACK),
                                         .sin_port = htons(port + i)};
    int sweep = getenv("CROWD_SWEEP") != NULL;
    int poller = sweep ? -1 : epoll_create1(EPOLL_CLOEXEC);
    if (!sweep && poller < 0)
        die("epoll_create1");
    struct sockaddr_in local = {.sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
    if (routes)
        local.sin_addr.s_addr = htonl(INADDR_ANY);
    for (unsigned i = 0; i < channels; i++) {
        int fd = socket(AF_INET, SOCK_DGRAM | SOCK_NONBLOCK, 0);
        if (fd < 0)
            die("socket");
        if (routes) {
            int on = 1;
            if (setsockopt(fd, SOL_SOCKET, SO_BINDTODEVICE, "lo", 3) < 0 ||
                setsockopt(fd, IPPROTO_IP, IP_PKTINFO, &on, sizeof on) < 0)
                die("loopback routing");
        }
        if (bind(fd, (void *)&local, sizeof local) < 0)
            die("bind");
        sockets[i] = fd;
        int size = routes ? 4 << 20 : 1 << 20, gro = 1;
        setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &size, sizeof size);
        setsockopt(fd, IPPROTO_UDP, UDP_GRO, &gro, sizeof gro);
        struct epoll_event e = {.events = EPOLLIN, .data.u32 = i};
        if (!sweep && epoll_ctl(poller, EPOLL_CTL_ADD, fd, &e) < 0)
            die("epoll_ctl");
    }
    for (int i = 0; i < BATCH; i++) {
        rxbuf[i] = (struct iovec){bytes[i], sizeof bytes[i]};
        rx[i].msg_hdr = (struct msghdr){.msg_iov = &rxbuf[i],
                                        .msg_iovlen = 1,
                                        .msg_name = &source[i],
                                        .msg_namelen = sizeof source[i],
                                        .msg_control = ancillary[i].data,
                                        .msg_controllen = sizeof ancillary[i].data};
    }
    uint64_t start = ns_now(), measure = 0, now = start;
    unsigned limit = 0, previous = 0, online = 0, report_second = 0;
    while (!measure || now - measure < (uint64_t)seconds * 1000000000) {
        now = ns_now();
        step = (unsigned)((now - start) / 50000000) + 1;
        if (step != previous) {
            previous = step;
            limit += 48;
            if (limit > count)
                limit = count;
            for (unsigned i = 0; i < channels && i * PORTS < limit; i++)
                send_channel(i, limit);
            if (step / 20 != report_second) {
                report_second = step / 20;
                online = 0;
                for (unsigned i = 0; i < count; i++)
                    online += guests[i].stage == 3;
                if (!measure && online == count && step > 120) {
                    measure = now;
                    fprintf(stderr, "%u online; measuring %u seconds\n", online, seconds);
                }
                if (report_second % 10 == 0)
                    fprintf(stderr, "%.1fs online %u/%u\n", (now - start) / 1e9, online, count);
            }
            if (!measure && now - start > 180000000000ULL)
                break;
        }
        if (sweep) {
            int busy = 0;
            for (unsigned i = 0; i < channels && i * PORTS < limit; i++)
                busy |= read_channel(i, measure != 0);
            if (routes && busy)
                continue;
            const struct timespec pause = {.tv_nsec = 1000000};
            nanosleep(&pause, NULL);
            continue;
        }
        struct epoll_event ready[128];
        int n = epoll_wait(poller, ready, 128, 3);
        if (n < 0 && errno != EINTR)
            die("epoll_wait");
        for (int i = 0; i < n; i++)
            read_channel(ready[i].data.u32, measure != 0);
    }
    uint64_t ends = 0, gaps = 0, partial = 0, errors = 0, records = 0, uses = 0, total = 0;
    uint64_t attempts = 0, lines = 0, echoes = 0, rejects = 0;
    uint64_t minimum = UINT64_MAX;
    online = 0;
    for (unsigned i = 0; i < count; i++) {
        Guest *g = &guests[i];
        online += g->stage == 3;
        ends += g->ends;
        if (g->ends < minimum)
            minimum = g->ends;
        gaps += g->gaps;
        partial += g->partial;
        errors += g->errors;
        records += g->records;
        uses += g->results;
        total += g->bytes;
        attempts += g->chat_attempts;
        lines += g->chat_lines;
        echoes += g->chat_echoes;
        rejects += g->chat_rejects;
    }
    double duration = measure ? (ns_now() - measure) / 1e9 : 0,
           hz = duration ? ends / duration / count : 0, slowest = duration ? minimum / duration : 0;
    printf("{\"transport\":\"loopback "
           "UDP\",\"sockets\":%u,\"players\":%u,\"online\":%u,\"seconds\":%.2f,"
           "\"mean_hz\":%.3f,\"slowest_hz\":%.3f,\"tick_ends\":%llu,\"tick_gaps\":%llu,"
           "\"incomplete\":%llu,\"errors\":%"
           "llu,"
           "\"state_records\":%llu,\"use_results\":%llu,\"bytes_per_player_s\":%.1f,"
           "\"chat_percent\":%u,\"chat_requests\":%llu,\"chat_deliveries\":%llu,\"chat_echoes\":%llu,\"chat_rejects\":%llu}\n",
           channels, count, online, duration, hz, slowest, (unsigned long long)ends,
           (unsigned long long)gaps, (unsigned long long)partial, (unsigned long long)errors,
           (unsigned long long)records, (unsigned long long)uses,
           duration ? total / duration / count : 0, chat_percent, (unsigned long long)attempts,
           (unsigned long long)lines, (unsigned long long)echoes, (unsigned long long)rejects);
    return online != count || errors || slowest < 19.9 ||
           (ends && (double)(gaps + partial) / ends > .005);
}
