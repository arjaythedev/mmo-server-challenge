// Linux loopback microbenchmark. No external traffic or game process.
// cc -O2 -Wall -Wextra tools/udp-prefix-probe.c -o /tmp/udp-prefix-probe
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

enum { BATCH = 64, BYTES = 1400, SAMPLES = 10000, WARMUP = 256 };
static unsigned char payload[65536];
static struct iovec vec[BATCH];
static struct mmsghdr msgs[BATCH];
static long times[2][SAMPLES];

static void check(int ok, const char *what) {
    if (!ok) { perror(what); exit(1); }
}
static long nanos(void) {
    struct timespec ts;
    check(clock_gettime(CLOCK_MONOTONIC, &ts) == 0, "clock");
    return ts.tv_sec * 1000000000L + ts.tv_nsec;
}
static int compare(const void *a, const void *b) {
    long x = *(const long *)a, y = *(const long *)b;
    return (x > y) - (x < y);
}
int main(void) {
    int rx = socket(AF_INET, SOCK_DGRAM, 0), tx = socket(AF_INET, SOCK_DGRAM, 0);
    check(rx >= 0 && tx >= 0, "socket");
    int bytes = 1024 * 1024;
    check(setsockopt(rx, SOL_SOCKET, SO_RCVBUF, &bytes, sizeof bytes) == 0, "receive buffer");
    struct sockaddr_in dst = {.sin_family=AF_INET, .sin_addr.s_addr=htonl(INADDR_LOOPBACK)};
    socklen_t len = sizeof dst;
    check(bind(rx, (void *)&dst, len) == 0, "bind");
    check(getsockname(rx, (void *)&dst, &len) == 0, "getsockname");
    check(connect(tx, (void *)&dst, len) == 0, "connect");
    for (int i = 0; i < BATCH; i++) {
        vec[i] = (struct iovec){payload, BYTES};
        msgs[i].msg_hdr.msg_iov = &vec[i];
        msgs[i].msg_hdr.msg_iovlen = 1;
    }
    // Alternate AB/BA. An oversized descriptor forces a real short
    // sendmmsg return at 32. Repair it and send only the remaining suffix.
    // This controls the return shape, not the cause or duration of a stall.
    for (int i = 0; i < WARMUP + SAMPLES; i++) for (int j = 0; j < 2; j++) {
        int partial = (i + j) % 2;
        if (partial) vec[BATCH/2].iov_len = sizeof payload;
        long start = nanos();
        int n = sendmmsg(tx, msgs, BATCH, MSG_DONTWAIT);
        if (partial && n == BATCH/2) {
            vec[n].iov_len = BYTES;
            int tail = sendmmsg(tx, msgs+n, BATCH-n, MSG_DONTWAIT);
            check(tail == BATCH-n, "suffix");
        } else if (partial || n != BATCH) {
            fprintf(stderr,"unexpected sendmmsg result %d, partial=%d, errno=%d\n", n, partial, errno);
            return 1;
        }
        long elapsed = nanos() - start;
        if (i >= WARMUP) times[partial][i-WARMUP] = elapsed;
        // Validate all accepted packets outside the timed region.
        unsigned char buf[BYTES];
        for (int k = 0; k < BATCH; k++)
            check(recv(rx, buf, sizeof buf, MSG_DONTWAIT | MSG_TRUNC) == BYTES, "packet length");
        check(recv(rx, buf, sizeof buf, MSG_DONTWAIT) < 0 && errno == EAGAIN, "extra packet");
    }
    for (int j = 0; j < 2; j++) {
        qsort(times[j], SAMPLES, sizeof(long), compare);
        printf("%s n=%d send_us p50=%.3f p95=%.3f p99=%.3f\n",
               j ? "prefix+suffix" : "full", SAMPLES,
               times[j][SAMPLES/2-1]/1000., times[j][SAMPLES*95/100-1]/1000.,
               times[j][SAMPLES*99/100-1]/1000.);
    }
    close(rx); close(tx);
}
