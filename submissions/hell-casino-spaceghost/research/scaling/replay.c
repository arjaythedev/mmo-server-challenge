/* Run the shipping binary against deterministic in-process clients.
 * CROWD_FORWARD_UDP also sends each measured batch over real loopback sockets. */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <errno.h>
#include <dlfcn.h>
#include <sys/syscall.h>
#include <sys/resource.h>
#include <linux/udp.h>
#include <sys/socket.h>
#include <unistd.h>
#define CROWD_ORACLE
#include "guest.h"

static Guest *guests;
static FILE *position_trace, *tick_trace;
static uint64_t *completion;
static uint64_t tick_cpu_start, last_decode, last_input, tick_cpu_total;
static float (*positions)[2];
static unsigned count, warm, sample, step, base, cursor[16], joined_limit;
#ifdef CROWD_QUAYS
/* Optional overhead chart, sampled after the tick timer stops. Keep the
 * same guests across cart jumps and spread them across admission batches. */
static FILE *chart;
static const Guest **markers;
static unsigned marked, chasing;
static void open_chart(const char *path, unsigned all) {
    chart = fopen(path, "w");
    if (!chart) abort();
    for (unsigned i = 0; i < count; ++i)
        chasing += !!guests[i].chasing;
    if (!chasing) abort();
    unsigned limit = all || chasing < 256 ? chasing : 256;
    markers = calloc(limit, sizeof *markers);
    if (!markers) abort();
    fputs("tick,cart_x,cart_y,inside,chasers", chart);
    for (unsigned i = 0, n = 0; i < count && marked < limit; ++i) {
        if (!guests[i].chasing) continue;
        if (n++ != (uint64_t)marked * chasing / limit) continue;
        markers[marked++] = guests + i;
        fprintf(chart, ",x%u,y%u", i, i);
    }
    fputc('\n', chart);
}

static void record_chart(void) {
    unsigned tick = guests[0].last_tick, inside = 0;
    float x = markers[0]->hot_x, y = markers[0]->hot_y;
    for (unsigned i = 0; i < count; ++i) {
        const Guest *g = guests + i;
        if (!g->chasing) continue;
        if (g->stage != 3 || g->last_tick != tick || g->hot_x != x || g->hot_y != y)
            abort();
        float dx = g->x - x, dy = g->y - y;
        inside += dx*dx + dy*dy <= 300.f * 300.f;
    }
    fprintf(chart, "%u,%.9g,%.9g,%u,%u", tick, x, y, inside, chasing);
    for (unsigned i = 0; i < marked; ++i)
        fprintf(chart, ",%.9g,%.9g", markers[i]->x, markers[i]->y);
    if (fputc('\n', chart) == EOF) abort();
}
#endif

/* By default client i uses socket i % 16. A single busy socket with
 * empty neighbours exercises the first and last group boundaries. */
static unsigned single_port = 16;
static unsigned guest_port(unsigned i) {
    return single_port < 16 ? single_port : i % 16;
}
static unsigned guest_index(unsigned port, unsigned ordinal) {
    if (single_port < 16) return port == single_port ? ordinal : count;
    return ordinal * 16 + port;
}
static uint64_t start, cpu_start, wall_start, *elapsed, *compute, io_time[16];
typedef struct {
    uint64_t bytes, datagrams;
} Traffic;
static struct __attribute__((aligned(64))) {
    Traffic value;
    uint64_t input_cpu;
#ifdef CROWD_RAMP
    uint64_t warm_bytes, warm_slots;
#endif
} per_port[16];
#include "send_order.h"
static Traffic window[20], rate, peak;
static uint64_t peak_ipv4, peak_port_ipv4_bytes;
static uint64_t total_ipv4_bytes, peak_tick_ipv4_bytes, baseline_backlog, peak_baseline_backlog;
static Traffic record_rate(void) {
    Traffic current = {0};
    for (unsigned port = 0; port < 16; port++) {
        uint64_t port_ipv4 = per_port[port].value.bytes + 28 * per_port[port].value.datagrams;
        if (port_ipv4 > peak_port_ipv4_bytes)
            peak_port_ipv4_bytes = port_ipv4;
        current.bytes += per_port[port].value.bytes;
        current.datagrams += per_port[port].value.datagrams;
        per_port[port].value = (Traffic){0};
    }
    uint64_t tick_ipv4 = current.bytes + 28 * current.datagrams;
    total_ipv4_bytes += tick_ipv4;
    if (tick_ipv4 > peak_tick_ipv4_bytes) peak_tick_ipv4_bytes = tick_ipv4;
    /* Bytes still waiting after each 50 ms tick on an ideal 12.5 Gbit/s
     * IPv4 link, starting with an empty queue and no burst allowance. */
    const uint64_t budget = 78125000;
    baseline_backlog += tick_ipv4;
    baseline_backlog = baseline_backlog > budget ? baseline_backlog - budget : 0;
    if (baseline_backlog > peak_baseline_backlog) peak_baseline_backlog = baseline_backlog;
    unsigned i = (step - warm) % 20;
    rate.bytes = rate.bytes - window[i].bytes + current.bytes;
    rate.datagrams = rate.datagrams - window[i].datagrams + current.datagrams;
    window[i] = current;
    if (step - warm + 1 < 20)
        return current;
    uint64_t ipv4 = rate.bytes + 28 * rate.datagrams;
    if (rate.bytes > peak.bytes)
        peak.bytes = rate.bytes;
    if (rate.datagrams > peak.datagrams)
        peak.datagrams = rate.datagrams;
    if (ipv4 > peak_ipv4)
        peak_ipv4 = ipv4;
    return current;
}
static int ports[1024], reject_gso, replay_clock, transient_errors;
static unsigned attempts[16];
static uint64_t decode_cpu[16];
static int (*system_clock)(clockid_t, struct timespec *);
#ifdef CROWD_FORWARD_UDP
enum { PEER_ADDRESS = 0x7f421604, PEER_PORT = 17300 }; /* 127.66.22.4 */
static int separate_peers;
static uint64_t delivered[16][4096];
static int (*kernel_sendmmsg)(int, struct mmsghdr *, unsigned, int);
static struct __attribute__((aligned(64))) {
    uint64_t bytes, calls, messages, samples, cpu_ns;
    uint32_t random;
} sends[16];
#endif

static uint64_t thread_cpu_ns(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_THREAD_CPUTIME_ID, &ts))
        abort();
    return (uint64_t)ts.tv_sec * UINT64_C(1000000000) + ts.tv_nsec;
}

#ifdef CROWD_FORWARD_UDP
/* Port workers have exclusive access to their own counters. Time one call
 * in eight so the clock reads do not dominate the shorter send batches. */
static void forward_batch(unsigned port, int fd, struct mmsghdr *ms, unsigned n, int flags) {
    uint32_t x = sends[port].random;
    if (!x)
        x = (port + 1) * UINT32_C(0x9e3779b9);
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    sends[port].random = x;
    int timed = (x & 7) == 0;
    uint64_t before = timed ? thread_cpu_ns() : 0;
    int sent = kernel_sendmmsg(fd, ms, n, flags);
    if (timed) {
        sends[port].cpu_ns += thread_cpu_ns() - before;
        ++sends[port].samples;
    }
    if (sent != (int)n) {
        fprintf(stderr, "Incomplete kernel send %d/%u (errno %d)\n", sent, n, errno);
        abort();
    }
    ++sends[port].calls;
    sends[port].messages += n;
    for (unsigned i = 0; i < n; ++i)
        sends[port].bytes += ms[i].msg_len;
}

static void report_sends(void) {
    uint64_t bytes = 0, calls = 0, messages = 0, samples = 0, cpu_ns = 0;
    for (unsigned p = 0; p < 16; ++p) {
        bytes += sends[p].bytes;
        calls += sends[p].calls;
        messages += sends[p].messages;
        samples += sends[p].samples;
        cpu_ns += sends[p].cpu_ns;
    }
    fprintf(stderr, "wire bytes=%llu calls=%llu msgs=%llu sampled=%llu sampled_cpu_ns=%llu\n",
            (unsigned long long)bytes, (unsigned long long)calls, (unsigned long long)messages,
            (unsigned long long)samples, (unsigned long long)cpu_ns);
    printf(",\"sent_payload_bytes\":%llu", (unsigned long long)bytes);
    if (separate_peers) {
        printf(",\"sent_by_player\":[");
        for (unsigned i = 0; i < count; ++i)
            printf("%s%llu", i ? "," : "", (unsigned long long)delivered[i % 16][i / 16]);
        putchar(']');
    }
}
#else
enum { PEER_ADDRESS = INADDR_LOOPBACK, PEER_PORT = 10000 };
#endif
static unsigned reconnect_step, reconnect_stride, chase_percent;
static _Atomic unsigned fallback_count;
#include "audit.h"
static unsigned setting(const char *name, unsigned fallback) {
    const char *s = getenv(name);
    return s ? (unsigned)strtoul(s, NULL, 10) : fallback;
}
#ifdef CROWD_RAMP
/* The official hold starts a fresh server, then adds 1,000 clients each
 * minute. Model three seconds before the first connections and a 32-thread
 * generator accepting 25 per thread per second. Allow three more seconds
 * for the last group and ten seconds of settling before measuring the hold. */
enum { FIRST = 60, GROUP = 1000, MINUTE = 1200, PER_TICK = 40, SETTLE = 260 };
static unsigned population(unsigned tick) {
    if (tick < FIRST) return 0;
    unsigned t = tick - FIRST;
    unsigned arrivals = (t % MINUTE + 1) * PER_TICK;
    unsigned total = t / MINUTE * GROUP + (arrivals < GROUP ? arrivals : GROUP);
    return total < count ? total : count;
}
#endif
/* Fix the clock that seeds the game and its spawn stream for paired runs.
 * The fixture measures elapsed work with the host's monotonic raw clock. */
int clock_gettime(clockid_t clock, struct timespec *time) {
    if (replay_clock && clock == CLOCK_MONOTONIC) {
        uint64_t now = UINT64_C(19372698461620) + (uint64_t)step * 50000000;
        time->tv_sec = now / 1000000000;
        time->tv_nsec = now % 1000000000;
        return 0;
    }
    if (system_clock)
        return system_clock(clock, time);
    return syscall(SYS_clock_gettime, clock, time);
}
__attribute__((constructor)) static void init(void) {
    system_clock = dlsym(RTLD_NEXT, "clock_gettime");
#ifdef CROWD_FORWARD_UDP
    separate_peers = setting("CROWD_PLAYER_SOCKETS", 0);
    kernel_sendmmsg = dlsym(RTLD_NEXT, "sendmmsg");
    if (!kernel_sendmmsg)
        abort();
#endif
    replay_clock = setting("REPLAY_CLOCK", 0);
    /* The deterministic oracle advances one tick only after every client callback.
     * Inline delivery joins the port workers at the production tick barrier. */
    /* A pre-drain sleep would advance the fixture twice in one game tick. */
    if (setenv("FANOUT_SENDERS", "0", 1) || setenv("FANOUT_RECEIVERS", "0", 1) ||
        setenv("FANOUT_ADVANCE_US", "0", 1))
        abort();
    count = setting("CROWD", 20000);
    vary_names = setting("CROWD_NAMES", 0);
#ifdef CROWD_RAMP
    if (!count || count > 65000 || getenv("WARM_TICKS") || setting("RECONNECT_TICK", 0) ||
        setting("TIGHT_CROWD", 0) || setting("CHASE_PERCENT", 40) != 40) {
        fputs("ramp.so chooses its own warmup, roles and arrivals. Set only CROWD (1..65000) and SAMPLE_TICKS to adjust the load.\n", stderr);
        abort();
    }
    warm = FIRST + ((count - 1) / GROUP) * MINUTE + SETTLE;
    sample = setting("SAMPLE_TICKS", 6000);
#else
    warm = setting("WARM_TICKS", 2400);
    sample = setting("SAMPLE_TICKS", 1200);
#endif
    base = setting("PORT", 19600);
#ifndef CROWD_FORWARD_UDP
    if (getenv("SINGLE_PORT")) {
        single_port = setting("SINGLE_PORT", 16);
        if (single_port >= 16 || count > 4096) {
            fputs("Choose SINGLE_PORT in 0..15 with at most 4096 clients.\n", stderr);
            abort();
        }
    }
#endif
    if (!count || count > 65000 || !sample || warm < 1)
        abort();
    if (setting("CROWD_PACE", 0)) {
        completion = calloc(sample, sizeof *completion);
        if (!completion) abort();
    }
    guests = calloc(count, sizeof *guests);
    if (setting("TRACK_ORDER", 0)) {
        departures = calloc(count, sizeof *departures);
        if (!departures) abort();
    }
    const char *ticks = getenv("CROWD_TICK_TRACE");
    if (ticks) {
        tick_trace = fopen(ticks, "w");
        if (!tick_trace) abort();
        fputs("tick,payload_bytes,datagrams,elapsed_ns,process_ns,decode_ns,input_ns", tick_trace);
        fputs(completion ? ",completion_ns\n" : "\n", tick_trace);
    }
    const char *trace_path = getenv("CROWD_POSITION_TRACE");
    if (trace_path) {
        position_trace = fopen(trace_path, "wb");
        positions = calloc(count, sizeof *positions);
        if (!position_trace || !positions) abort();
    }
    reject_gso = setting("REJECT_GSO", 0);
    transient_errors = setting("TRANSIENT_ERRORS", 0);
#ifdef CROWD_FORWARD_UDP
    if (reject_gso || transient_errors) {
        fputs("Use the in-process replay to force a UDP send failure.\n", stderr);
        abort();
    }
#endif
    elapsed = calloc(sample, sizeof *elapsed);
    compute = calloc(sample, sizeof *compute);
    if (!guests || !elapsed || !compute)
        abort();
    chase_percent = setting("CHASE_PERCENT", 40);
    reconnect_step = setting("RECONNECT_TICK", 0);
    reconnect_stride = setting("RECONNECT_STRIDE", 17);
    if (!reconnect_stride)
        abort();
    unsigned tight = setting("TIGHT_CROWD", 0);
    for (unsigned i = 0; i < count; i++) {
        guest_init(&guests[i], i, chase_percent);
        if (tight)
            guests[i].offset_x = guests[i].offset_y = 0;
    }
#ifdef CROWD_QUAYS
    const char *chart_path = getenv("CROWD_CHART_TRACE");
    if (chart_path) open_chart(chart_path, setting("CROWD_CHART_ALL", 0));
#endif
    audit_start(setting("AUDIT", 0) ? count : setting("AUDIT_VIEWERS", 0));
    for (unsigned i = 0; i < 1024; i++)
        ports[i] = -1;
#ifdef CROWD_RAMP
    joined_limit = population(0);
#else
    joined_limit = count < 100 ? count : 100;
#endif
    start = ns_now();
}
static unsigned port_number(int fd) {
    if (fd < 0 || fd >= 1024)
        abort();
    if (ports[fd] < 0) {
        struct sockaddr_in local;
        socklen_t n = sizeof local;
        if (getsockname(fd, (void *)&local, &n) < 0)
            abort();
        int port = ntohs(local.sin_port) - (int)base;
        if (port < 0 || port >= 16 || local.sin_addr.s_addr != htonl(INADDR_LOOPBACK))
            abort();
        ports[fd] = port;
    }
    return ports[fd];
}
int recvmmsg(int fd, struct mmsghdr *ms, unsigned max, int flags, struct timespec *ts) {
    (void)flags;
    (void)ts;
    uint64_t t = ns_now();
    uint64_t before = step >= warm ? thread_cpu_ns() : 0;
    unsigned port = port_number(fd), n = 0;
    while (n < max) {
        unsigned i = guest_index(port, cursor[port]);
        if (i >= joined_limit)
            break;
        ++cursor[port];
        struct msghdr *m = &ms[n].msg_hdr;
        uint8_t *data = m->msg_iov[0].iov_base;
        int size;
        if (reconnect_step && step == reconnect_step && i % reconnect_stride == 0 &&
            guests[i].stage == 3) {
            uint32_t old = guests[i].session;
            memset(&guests[i], 0, sizeof guests[i]);
            guest_init(&guests[i], i, chase_percent);
            guests[i].nonce += count;
            data[0] = 6;
            w32(data + 1, old);
            size = 5;
        } else
            size = guest_output(&guests[i], step, data);
        if (!size)
            continue;
        struct sockaddr_in *peer = m->msg_name;
        unsigned address = PEER_ADDRESS;
#ifdef CROWD_FORWARD_UDP
        /* Keep the same port ordinal and use a different loopback address
         * per server socket. Each player now owns a receive queue. */
        if (separate_peers) address += port + 1;
#endif
        *peer = (struct sockaddr_in){.sin_family = AF_INET,
                                     .sin_addr.s_addr = htonl(address),
                                     .sin_port = htons(PEER_PORT + (single_port < 16 ? i : i / 16))};
        m->msg_flags = 0;
        ms[n++].msg_len = size;
    }
    /* Generating moves and finding routes is work done by the test clients.
     * Time it on the calling thread so parallel input sweeps add correctly. */
    if (before) per_port[port].input_cpu += thread_cpu_ns() - before;
    io_time[port] += ns_now() - t;
    if (!n) {
        errno = EAGAIN;
        return -1;
    }
    return (int)n;
}
static uint64_t gathered_bytes[16];
static void receive(unsigned port, struct msghdr *m) {
    struct sockaddr_in *address = m->msg_name;
    unsigned index = guest_index(port, (unsigned)ntohs(address->sin_port) - PEER_PORT);
    if (index >= count || !m->msg_iovlen)
        abort();
    unsigned remaining = m->msg_iov[0].iov_len;
    uint8_t *p = m->msg_iov[0].iov_base;
    /* A GSO segment can span the private header and a shared row slice.
     * Reconstruct the kernel's byte stream before checking UDP boundaries. */
    uint8_t joined[65536];
    if (m->msg_iovlen > 1) {
        remaining = 0;
        p = joined;
        for (size_t i = 0; i < m->msg_iovlen; ++i) {
            const struct iovec *v = &m->msg_iov[i];
            if (v->iov_len > sizeof joined - remaining) abort();
            memcpy(p + remaining, v->iov_base, v->iov_len);
            remaining += v->iov_len;
        }
        if (step >= warm) gathered_bytes[port] += remaining;
    }
    unsigned width = remaining;
    if (m->msg_controllen) {
        struct cmsghdr *c = CMSG_FIRSTHDR(m);
        if (c->cmsg_type != UDP_SEGMENT)
            abort();
        width = u16(CMSG_DATA(c));
    }
    if (!width)
        abort();
#ifdef CROWD_RAMP
    unsigned welcomed = guests[index].stage == 3;
    if (step < warm) per_port[port].warm_bytes += remaining;
#endif
    if (step >= warm) {
#ifdef CROWD_FORWARD_UDP
        if (separate_peers) delivered[port][index / 16] += remaining;
#endif
        per_port[port].value.bytes += remaining;
        per_port[port].value.datagrams += (remaining + width - 1) / width;
        if (departures)
            departures[index].offset = per_port[port].value.bytes + 28 * per_port[port].value.datagrams;
    }
    while (remaining) {
        unsigned n = remaining < width ? remaining : width;
        guest_input(&guests[index], p, n, step >= warm);
        remaining -= n;
        p += n;
    }
#ifdef CROWD_RAMP
    /* Count expected player ticks from WELCOME regardless of delivery. */
    if (step < warm && !welcomed && guests[index].stage == 3)
        per_port[port].warm_slots += warm - step;
#endif
}
int sendmmsg(int fd, struct mmsghdr *ms, unsigned n, int flags) {
    (void)flags;
    uint64_t t = ns_now();
    unsigned port = port_number(fd);
    if (transient_errors && step >= warm && attempts[port] < 2) {
        errno = attempts[port]++ ? ENOBUFS : EAGAIN;
        return -1;
    }
#ifdef CROWD_FORWARD_UDP
    if (step >= warm)
        forward_batch(port, fd, ms, n, flags);
#endif
    /* Measure assembling iovecs in the test client separately from the
     * actual Linux send and the server's snapshot builder. */
    uint64_t before = step >= warm ? thread_cpu_ns() : 0;
    for (unsigned i = 0; i < n; i++) {
        if (reject_gso && ms[i].msg_hdr.msg_controllen &&
            (reject_gso == 1 || ms[i].msg_hdr.msg_iovlen > 1)) {
            if (before) decode_cpu[port] += thread_cpu_ns() - before;
            io_time[port] += ns_now() - t;
            if (i) return (int)i;
            ++fallback_count;
            errno = EOPNOTSUPP;
            return -1;
        }
        receive(port, &ms[i].msg_hdr);
        unsigned bytes = 0;
        for (size_t j = 0; j < ms[i].msg_hdr.msg_iovlen; j++)
            bytes += ms[i].msg_hdr.msg_iov[j].iov_len;
        ms[i].msg_len = bytes;
    }
    if (before) decode_cpu[port] += thread_cpu_ns() - before;
    io_time[port] += ns_now() - t;
    return (int)n;
}
ssize_t sendmsg(int fd, const struct msghdr *m, int flags) {
    (void)flags;
#ifdef CROWD_FORWARD_UDP
    if (step >= warm) {
        fputs("Kernel delivery measurement requires UDP segmentation to stay active.\n", stderr);
        abort();
    }
#endif
    struct msghdr header = *m;
    receive(port_number(fd), &header);
    return (ssize_t)m->msg_iov[0].iov_len;
}
static int cmp(const void *a, const void *b) {
    uint64_t x = *(const uint64_t *)a, y = *(const uint64_t *)b;
    return (x > y) - (x < y);
}
static uint64_t process_ns(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_PROCESS_CPUTIME_ID, &ts))
        abort();
    return (uint64_t)ts.tv_sec * UINT64_C(1000000000) + (uint64_t)ts.tv_nsec;
}

/* Capture self positions after every client has completed the same tick.
 * The density census takes no input from the emitted visibility lists. */
static void record_positions(void) {
    for (unsigned i = 0; i < count; ++i) {
        if (guests[i].stage != 3 || guests[i].last_tick != guests[0].last_tick)
            abort();
        positions[i][0] = guests[i].x;
        positions[i][1] = guests[i].y;
    }
    if (fwrite(positions, sizeof *positions, count, position_trace) != count)
        abort();
}

/* Optional real-time release of measured ticks. The synthetic clock
 * used to seed the simulation stays deterministic. Wait on the raw
 * host clock and always use the original epoch after a late tick. */
static void wait_for_slot(unsigned slot) {
    const uint64_t due = wall_start + slot * UINT64_C(50000000);
    for (;;) {
        uint64_t now = ns_now();
        if (now >= due) return;
        /* The preceding tick never started early. */
        struct timespec delay = {0, (long)(due - now)};
        if (nanosleep(&delay, NULL) && errno != EINTR)
            abort();
    }
}

static void report_pacing(void) {
    unsigned misses = 0;
    for (unsigned i = 0; i < sample; ++i)
        misses += completion[i] > 50000000;
    qsort(completion, sample, sizeof *completion, cmp);
    printf(",\"completion_p95_ms\":%.3f,\"completion_p99_ms\":%.3f,"
           "\"completion_max_ms\":%.3f,\"missed_deadlines\":%u",
           completion[(sample - 1) * 95 / 100] / 1e6, completion[(sample - 1) * 99 / 100] / 1e6,
           completion[sample - 1] / 1e6, misses);
}

int clock_nanosleep(clockid_t clk, int flags, const struct timespec *abs, struct timespec *rem) {
    (void)clk;
    (void)flags;
    (void)abs;
    (void)rem;
    uint64_t now = ns_now(), work = now - start, sink = 0;
    /* Exclude the observer, send-order histogram and trace I/O below.
     * Input generation and decoding inside the tick are timed separately. */
    uint64_t used_cpu = step >= warm ? process_ns() - tick_cpu_start : 0;
    tick_cpu_total += used_cpu;
    audit_tick(step);
#ifdef CROWD_STOCK_NAV
    if (step >= warm && guests[0].last_tick % 1200 == 1179) {
        unsigned arrived = 0, chasing = 0;
        for (unsigned i = 0; i < count; ++i) {
            const Guest *g = &guests[i];
            if (!g->chasing || g->stage != 3) continue;
            ++chasing;
            float dx = g->x - g->hot_x, dy = g->y - g->hot_y;
            arrived += dx*dx + dy*dy <= 300.f * 300.f;
        }
        fprintf(stderr, "chaser_arrivals %u %u %u\n", guests[0].last_tick, arrived, chasing);
    }
#endif
    for (int p = 0; p < 16; p++) {
        sink += io_time[p];
        io_time[p] = 0;
    }
    if (step >= warm) {
        if (completion)
            completion[step - warm] = now - wall_start - (step - warm) * UINT64_C(50000000);
        if (departures) sample_order();
        if (position_trace) record_positions();
#ifdef CROWD_QUAYS
        if (chart && ((step - warm) % 10 == 0 || step + 1 == warm + sample))
            record_chart();
#endif
        Traffic sent = record_rate();
        if (tick_trace) {
            uint64_t decoded = 0, input = 0;
            for (int p = 0; p < 16; ++p) {
                decoded += decode_cpu[p];
                input += per_port[p].input_cpu;
            }
            fprintf(tick_trace, "%u,%llu,%llu,%llu,%llu,%llu,%llu", guests[0].last_tick,
                    (unsigned long long)sent.bytes, (unsigned long long)sent.datagrams,
                    (unsigned long long)work, (unsigned long long)used_cpu,
                    (unsigned long long)(decoded - last_decode),
                    (unsigned long long)(input - last_input));
            if (completion)
                fprintf(tick_trace, ",%llu", (unsigned long long)completion[step - warm]);
            fputc('\n', tick_trace);
            last_decode = decoded;
            last_input = input;
        }
        elapsed[step - warm] = work;
        compute[step - warm] = sink;
    }
    if (++step == warm + sample) {
        if (position_trace && fclose(position_trace)) abort();
#ifdef CROWD_QUAYS
        if (chart && fclose(chart)) abort();
        free(markers);
#endif
        if (tick_trace && fclose(tick_trace)) abort();
        double cpu_ms_per_tick = (process_ns() - cpu_start) / (1e6 * sample);
        uint64_t bytes = 0, ends = 0, gaps = 0, partial = 0, errors = 0, records = 0, uses = 0,
                 late = 0, sum = 0;
        unsigned online = 0;
        for (unsigned i = 0; i < count; i++) {
            Guest *g = &guests[i];
            online += g->stage == 3;
            ends += g->ends;
            gaps += g->gaps;
            partial += g->partial + (g->segments && g->parts != g->segments);
            records += g->records;
            bytes += g->bytes;
            errors += g->errors;
            uses += g->results;
        }
        for (unsigned i = 0; i < sample; i++) {
            late += elapsed[i] > 50000000;
            sum += compute[i];
        }
        qsort(elapsed, sample, sizeof *elapsed, cmp);
#ifdef CROWD_FORWARD_UDP
        const char *transport = "memory+loopback";
#else
        const char *transport = "memory";
#endif
        printf("{\"transport\":\"%s\",\"players\":%u,\"online\":%u,\"warm_ticks\":%u,\"sample_"
               "ticks\":%u,"
               "\"tick_ends\":%llu,\"tick_gaps\":%llu,\"incomplete\":%llu,\"errors\":%llu,\"state_"
               "records\":%llu,\"use_results\":%llu,"
               "\"bytes_per_player_s\":%.1f,\"work_p50_ms\":%.3f,\"work_p95_ms\":%.3f,\"work_p99_"
               "ms\":%.3f,\"process_cpu_ms_per_tick\":%.3f,"
               "\"over_50ms\":%llu,\"client_callback_ms_per_tick\":%.3f,\"peak_payload_gbps\":%.3f,"
               "\"peak_ipv4_gbps\":%.3f,\"peak_datagrams_s\":%llu",
               transport, count, online, warm, sample, (unsigned long long)ends, (unsigned long long)gaps,
               (unsigned long long)partial, (unsigned long long)errors, (unsigned long long)records,
               (unsigned long long)uses, bytes * 20.0 / count / sample, elapsed[sample / 2] / 1e6,
               elapsed[(sample - 1) * 95 / 100] / 1e6, elapsed[(sample - 1) * 99 / 100] / 1e6,
               cpu_ms_per_tick, (unsigned long long)late, sum * 1e-6 / sample,
               peak.bytes * 8e-9, peak_ipv4 * 8e-9,
               (unsigned long long)peak.datagrams);
        double wall_seconds = (now - wall_start) * 1e-9;
        printf(",\"mean_ipv4_gbps\":%.3f,\"peak_ipv4_bytes_per_tick\":%llu,"
               "\"peak_port_ipv4_bytes_per_tick\":%llu,\"peak_baseline_backlog_bytes\":%llu",
               total_ipv4_bytes * 20.0 * 8e-9 / sample, (unsigned long long)peak_tick_ipv4_bytes,
               (unsigned long long)peak_port_ipv4_bytes, (unsigned long long)peak_baseline_backlog);
        printf(",\"wall_seconds\":%.3f", wall_seconds);
        if (completion) report_pacing();
#ifdef CROWD_RAMP
        uint64_t ramp_bytes = bytes, ramp_slots = (uint64_t)count * sample;
        for (unsigned p = 0; p < 16; ++p) {
            ramp_bytes += per_port[p].warm_bytes;
            ramp_slots += per_port[p].warm_slots;
        }
        printf(",\"ramp_and_hold_bytes\":%llu,\"ramp_and_hold_slots\":%llu,"
               "\"ramp_and_hold_bytes_per_player_s\":%.1f",
               (unsigned long long)ramp_bytes, (unsigned long long)ramp_slots,
               ramp_bytes * 20.0 / ramp_slots);
#endif
#ifdef CROWD_FORWARD_UDP
        /* Real elapsed time for the same datagrams checked by the clients.
         * The rolling peaks above describe the game's nominal 20 Hz clock. */
        printf(",\"loopback_payload_gbps\":%.3f", bytes * 8e-9 / wall_seconds);
        report_sends();
#endif
        struct rusage usage;
        if (!getrusage(RUSAGE_SELF, &usage))
            printf(",\"peak_rss_kib\":%ld", usage.ru_maxrss);
        uint64_t gathered = 0, decoded = 0, input = 0;
        for (unsigned j = 0; j < 16; ++j) {
            gathered += gathered_bytes[j];
            decoded += decode_cpu[j];
            input += per_port[j].input_cpu;
        }
        if (departures) report_order();
        double server_cpu = (double)tick_cpu_total - input - decoded;
        printf(",\"server_cpu_ms_per_tick\":%.3f", server_cpu * 1e-6 / sample);
        printf(",\"input_cpu_ms_per_tick\":%.3f", input * 1e-6 / sample);
        if (pairs)
            printf(",\"observers\":%u,\"observing_chasers\":%u,\"pair_checks\":%llu,"
                   "\"near_checks\":%llu,\"far_checks\":%llu,\"audit_errors\":%llu",
                   observers, observing_chasers, (unsigned long long)comparisons,
                   (unsigned long long)near_checks, (unsigned long long)far_checks,
                   (unsigned long long)audit_errors);
        printf(",\"gathered_payload_bytes\":%llu,\"decode_cpu_ms_per_tick\":%.3f}\n",
               (unsigned long long)gathered, decoded * 1e-6 / sample);
        if (reject_gso)
            fprintf(stderr, "%u GSO fallbacks\n", fallback_count);
        if (pairs)
            fprintf(stderr, "%llu pair checks, %llu oracle errors\n",
                    (unsigned long long)comparisons, (unsigned long long)audit_errors);
#ifdef CROWD_STATE_DIGEST
        uint64_t state_sum = 0, state_xor = 0, tip_sum = 0, tip_xor = 0, tips[3] = {0};
        uint64_t reliable_hash = 0, reliable_chunks = 0;
        for (unsigned i = 0; i < count; ++i) {
            reliable_hash += guests[i].reliable_hash;
            reliable_chunks += guests[i].reliable_chunks;
            state_sum += guests[i].state_sum;
            state_xor ^= guests[i].state_xor;
            tip_sum += guests[i].tip_sum;
            tip_xor ^= guests[i].tip_xor;
            for (int j = 0; j < 3; ++j) tips[j] += guests[i].tip_count[j];
        }
        fprintf(stderr, "state_digest %016llx %016llx\n",
                (unsigned long long)state_sum, (unsigned long long)state_xor);
        fprintf(stderr, "reliable_digest %016llx chunks %llu\n",
                (unsigned long long)reliable_hash, (unsigned long long)reliable_chunks);
        fprintf(stderr, "tip_digest %016llx %016llx legacy %llu inline %llu patches %llu\n",
                (unsigned long long)tip_sum, (unsigned long long)tip_xor,
                (unsigned long long)tips[0], (unsigned long long)tips[1], (unsigned long long)tips[2]);
#endif
        fflush(stdout);
        _Exit(online != count || ends != (uint64_t)count * sample || gaps || partial || errors ||
              audit_errors || (reject_gso && !fallback_count));
    }
    if (step % 600 == 0) {
        fprintf(stderr, "replay tick %u of %u\n", step, warm + sample);
    }
    audit_reconnect(step);
#ifdef CROWD_RAMP
    joined_limit = population(step);
#else
    if (joined_limit < count) {
        joined_limit += 100;
        if (joined_limit > count)
            joined_limit = count;
    }
#endif
    memset(cursor, 0, sizeof cursor);
    if (completion && step > warm) wait_for_slot(step - warm);
    if (step >= warm) tick_cpu_start = process_ns();
    start = ns_now();
    if (step == warm) {
        cpu_start = process_ns();
        wall_start = start;
    }
    return 0;
}
