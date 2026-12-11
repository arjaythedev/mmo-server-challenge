// Optional Linux timing probe for Meteor Relay's single-threaded UDP baseline.
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <time.h>

static int (*real_sleep)(clockid_t, int, const struct timespec *, struct timespec *);
static int (*real_recv)(int, struct mmsghdr *, unsigned int, int, struct timespec *);
static int (*real_send)(int, struct mmsghdr *, unsigned int, int);
static uint64_t woke, scheduled, cpu_at_wake, rx_ns, tx_ns, sent, bytes_sent;
static FILE *trace;

static uint64_t ns(struct timespec t) {
    return (uint64_t)t.tv_sec * 1000000000 + t.tv_nsec;
}
static uint64_t now(clockid_t id) {
    struct timespec t;
    clock_gettime(id, &t);
    return ns(t);
}

__attribute__((constructor)) static void start(void) {
    real_sleep = dlsym(RTLD_NEXT, "clock_nanosleep");
    real_recv = dlsym(RTLD_NEXT, "recvmmsg");
    real_send = dlsym(RTLD_NEXT, "sendmmsg");
    if (!real_sleep || !real_recv || !real_send) abort();
    const char *path = getenv("METEOR_TRACE");
    trace = path ? fopen(path, "wx") : NULL;
    if (!trace) { fputs("METEOR_TRACE requires a new output path\n", stderr); exit(1); }
    fputs("deadline_ns,wake_late_us,work_us,thread_cpu_us,recv_us,send_us,datagrams,bytes\n", trace);
}

int recvmmsg(int fd, struct mmsghdr *msgs, unsigned n, int flags, struct timespec *ts) {
    uint64_t t = now(CLOCK_MONOTONIC);
    int result = real_recv(fd, msgs, n, flags, ts);
    int saved = errno;
    rx_ns += now(CLOCK_MONOTONIC) - t;
    errno = saved;
    return result;
}

int sendmmsg(int fd, struct mmsghdr *msgs, unsigned n, int flags) {
    uint64_t t = now(CLOCK_MONOTONIC);
    int result = real_send(fd, msgs, n, flags);
    int saved = errno;
    tx_ns += now(CLOCK_MONOTONIC) - t;
    if (result > 0) sent += (unsigned)result;
    for (int i = 0; i < result; i++) bytes_sent += msgs[i].msg_len;
    errno = saved;
    return result;
}

int clock_nanosleep(clockid_t id, int flags, const struct timespec *target, struct timespec *rem) {
    if (id != CLOCK_MONOTONIC || flags != TIMER_ABSTIME) return real_sleep(id, flags, target, rem);
    if (woke) {
        uint64_t elapsed = now(CLOCK_MONOTONIC) - woke;
        uint64_t cpu = now(CLOCK_THREAD_CPUTIME_ID) - cpu_at_wake;
        fprintf(trace, "%" PRIu64 ",%" PRIu64 ",%" PRIu64 ",%" PRIu64 ",%" PRIu64 ",%" PRIu64 ",%" PRIu64 ",%" PRIu64 "\n",
            scheduled, (woke > scheduled ? woke - scheduled : 0) / 1000, elapsed / 1000,
            cpu / 1000, rx_ns / 1000, tx_ns / 1000, sent, bytes_sent);
        // Bound the incomplete tail if the server is stopped by a signal.
        if ((scheduled / 50000000) % 20 == 0) fflush(trace);
    }
    woke = rx_ns = tx_ns = sent = bytes_sent = 0;
    int result = real_sleep(id, flags, target, rem);
    if (!result) {
        scheduled = ns(*target);
        woke = now(CLOCK_MONOTONIC);
        cpu_at_wake = now(CLOCK_THREAD_CPUTIME_ID);
    }
    return result;
}
