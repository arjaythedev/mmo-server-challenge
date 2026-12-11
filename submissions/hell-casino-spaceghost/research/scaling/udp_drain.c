/* Receive one half of a fixed-input replay over real loopback UDP.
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
#include <sys/socket.h>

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
    int groups = (int)(players + SERVER_PORTS - 1) / SERVER_PORTS;
    int poller = epoll_create1(EPOLL_CLOEXEC);
    if (poller < 0)
        fail("epoll_create1");
    signal(SIGTERM, stop);
    signal(SIGINT, stop);
    struct sockaddr_in addr = {.sin_family = AF_INET};
    inet_pton(AF_INET, "127.66.22.4", &addr.sin_addr);
    for (int i = atoi(argv[1]); i < groups; i += 2) {
        int fd = socket(AF_INET, SOCK_DGRAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
        int enable = 1, buffer = 4 * 1024 * 1024;
        if (fd < 0)
            fail("socket");
        if (setsockopt(fd, IPPROTO_UDP, UDP_GRO, &enable, sizeof enable))
            fail("UDP_GRO");
        if (setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &buffer, sizeof buffer))
            fail("SO_RCVBUF");
        addr.sin_port = htons(BASE_PORT + i);
        if (bind(fd, (void *)&addr, sizeof addr))
            fail("bind");
        struct epoll_event watch = {.events = EPOLLIN, .data.fd = fd};
        if (epoll_ctl(poller, EPOLL_CTL_ADD, fd, &watch))
            fail("epoll_ctl");
    }
    struct mmsghdr messages[BATCH] = {0};
    struct iovec iov[BATCH];
    for (int i = 0; i < BATCH; ++i) {
        iov[i] = (struct iovec){payload[i], sizeof payload[i]};
        messages[i].msg_hdr.msg_iov = &iov[i];
        messages[i].msg_hdr.msg_iovlen = 1;
    }
    fputs("ready\n", stderr);
    unsigned long long bytes = 0, messages_read = 0;
    struct epoll_event events[128];
    for (;;) {
        int ready = epoll_wait(poller, events, 128, stopping ? 0 : 200);
        if (ready < 0) {
            if (errno == EINTR)
                continue;
            fail("epoll_wait");
        }
        if (stopping && !ready)
            break;
        for (int i = 0; i < ready; ++i) {
            int n = recvmmsg(events[i].data.fd, messages, BATCH, MSG_DONTWAIT, NULL);
            if (n < 0) {
                if (errno == EAGAIN || errno == EINTR)
                    continue;
                fail("recvmmsg");
            }
            messages_read += n;
            for (int j = 0; j < n; ++j) {
                if (messages[j].msg_hdr.msg_flags & MSG_TRUNC) {
                    fputs("Truncated UDP receive\n", stderr);
                    return 2;
                }
                bytes += messages[j].msg_len;
            }
        }
    }
    printf("{\"bytes\":%llu,\"gro_messages\":%llu}\n", bytes, messages_read);
}
