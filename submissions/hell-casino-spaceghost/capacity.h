#ifndef HELLCASINO_CAPACITY_H
#define HELLCASINO_CAPACITY_H

#include <errno.h>
#include <fcntl.h>
#include <linux/ethtool.h>
#include <linux/sockios.h>
#include <net/if.h>
#include <poll.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <sys/ioctl.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <unistd.h>

/* Sample the network interface and this process off the tick threads. The
 * upstream runner retains stderr for each hold, along with its ENA counters. */
static atomic_uint capacity_ticks, capacity_online;
static atomic_uint_fast64_t tick_start_lag, final_ready_lag, final_queue_wait, final_flush_lag;
/* Count exceptional paths only. A successful batched send needs no atomics. */
static atomic_uint_fast64_t rx_budget_hits, tx_retries, tx_unsent, gso_fallbacks;

static unsigned long long capacity_take(atomic_uint_fast64_t *counter) {
    return atomic_exchange_explicit(counter, 0, memory_order_relaxed);
}

static void capacity_peak(atomic_uint_fast64_t *peak, uint64_t start, uint64_t end) {
    uint_fast64_t elapsed = end > start ? end - start : 0;
    uint_fast64_t observed = atomic_load_explicit(peak, memory_order_relaxed);
    while (elapsed > observed && !atomic_compare_exchange_weak_explicit(
            peak, &observed, elapsed, memory_order_relaxed, memory_order_relaxed)) {}
}

static double capacity_take_ms(atomic_uint_fast64_t *peak) {
    return atomic_exchange_explicit(peak, 0, memory_order_relaxed) * 1e-6;
}

/* Driver-private ENA counters use ethtool's string table. Resolve the names
 * once. Counter resets and unavailable samples cannot establish a delta. */
typedef struct {
    struct ifreq device;
    struct ethtool_stats *stats;
    int fd, bandwidth, pps, have_previous;
    uint64_t last_bandwidth, last_pps;
} CapacityEna;

static int capacity_ethtool(CapacityEna *ena, void *command) {
    ena->device.ifr_data = command;
    return ioctl(ena->fd, SIOCETHTOOL, &ena->device);
}

static void capacity_ena_open(CapacityEna *ena, const char *device) {
    ena->bandwidth = ena->pps = -1;
    ena->fd = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0);
    if (ena->fd < 0) return;
    snprintf(ena->device.ifr_name, IF_NAMESIZE, "%s", device);
    struct ethtool_drvinfo info = {.cmd = ETHTOOL_GDRVINFO};
    if (capacity_ethtool(ena, &info) || !info.n_stats || strcmp(info.driver, "ena")) return;
    struct ethtool_gstrings *names = calloc(1, sizeof *names + (size_t)info.n_stats * ETH_GSTRING_LEN);
    if (!names) return;
    names->cmd = ETHTOOL_GSTRINGS;
    names->string_set = ETH_SS_STATS;
    names->len = info.n_stats;
    if (!capacity_ethtool(ena, names) && names->len == info.n_stats) {
        for (unsigned i = 0; i < names->len; ++i) {
            const char *name = (char *)names->data + i * ETH_GSTRING_LEN;
            if (!strncmp(name, "bw_out_allowance_exceeded", ETH_GSTRING_LEN)) ena->bandwidth = (int)i;
            if (!strncmp(name, "pps_allowance_exceeded", ETH_GSTRING_LEN)) ena->pps = (int)i;
        }
    }
    free(names);
    if (ena->bandwidth < 0 || ena->pps < 0) return;
    ena->stats = calloc(1, sizeof *ena->stats + (size_t)info.n_stats * sizeof ena->stats->data[0]);
    if (ena->stats) {
        ena->stats->cmd = ETHTOOL_GSTATS;
        ena->stats->n_stats = info.n_stats;
    }
}

static void capacity_ena_sample(CapacityEna *ena, long long *bandwidth, long long *pps) {
    *bandwidth = *pps = -1;
    if (!ena->stats || capacity_ethtool(ena, ena->stats)) {
        ena->have_previous = 0;
        return;
    }
    uint64_t out = ena->stats->data[ena->bandwidth], packets = ena->stats->data[ena->pps];
    if (ena->have_previous && out >= ena->last_bandwidth && packets >= ena->last_pps) {
        *bandwidth = (long long)(out - ena->last_bandwidth);
        *pps = (long long)(packets - ena->last_pps);
    }
    ena->last_bandwidth = out;
    ena->last_pps = packets;
    ena->have_previous = 1;
}

static int capacity_counter(const char *device, const char *name) {
    char path[128];
    snprintf(path, sizeof path, "/sys/class/net/%s/statistics/%s", device, name);
    return open(path, O_RDONLY | O_CLOEXEC);
}

static int capacity_read(int fd, uint64_t *value) {
    char buf[40];
    ssize_t n;
    do { n = pread(fd, buf, sizeof buf - 1, 0); } while (n < 0 && errno == EINTR);
    if (n <= 0) return -1;
    buf[n] = 0;
    char *end;
    *value = strtoull(buf, &end, 10);
    return end == buf ? -1 : 0;
}

static double capacity_seconds(struct timeval v) { return v.tv_sec + v.tv_usec * 1e-6; }
static double capacity_clock(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC_RAW, &t);
    return t.tv_sec + t.tv_nsec * 1e-9;
}

static int default_route(char device[IF_NAMESIZE]) {
    FILE *routes = fopen("/proc/net/route", "r");
    if (!routes) return 0;
    char line[512];
    unsigned dest, flags, mask;
    int found = 0;
    while (fgets(line, sizeof line, routes)) {
        if (sscanf(line, "%15s %x %*s %x %*s %*s %*s %x", device, &dest, &flags, &mask) == 4 &&
            !dest && !mask && (flags & 1)) {
            found = 1;
            break;
        }
    }
    fclose(routes);
    return found;
}

static void *sample_capacity(void *arg) {
    char device[IF_NAMESIZE] = "lo";
    if (!arg && !default_route(device)) return NULL;
    int bytes_fd = capacity_counter(device, "tx_bytes");
    int packets_fd = capacity_counter(device, "tx_packets");
    uint64_t last_bytes, packets, bytes;
    CapacityEna ena = {.fd = -1};
    long long bandwidth_delta, pps_delta;
    struct rusage before, after;
    if (capacity_read(bytes_fd, &last_bytes) || capacity_read(packets_fd, &packets) ||
        getrusage(RUSAGE_SELF, &before)) goto done;
    capacity_ena_open(&ena, device);
    capacity_ena_sample(&ena, &bandwidth_delta, &pps_delta);
    uint64_t start_bytes = last_bytes, start_packets = packets;
    double start = capacity_clock(), last = start, peak = 0;
    unsigned start_ticks = atomic_load_explicit(&capacity_ticks, memory_order_relaxed);
    for (;;) {
        if (poll(NULL, 0, 1000) < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (capacity_read(bytes_fd, &bytes) || capacity_read(packets_fd, &packets)) break;
        double now = capacity_clock();
        if (now <= last || bytes < last_bytes || packets < start_packets) break;
        double rate = (bytes-last_bytes) * 8e-9 / (now-last);
        if (rate > peak) peak = rate;
        last = now;
        last_bytes = bytes;
        double seconds = now-start;
        if (seconds < 10) continue;
        if (getrusage(RUSAGE_SELF, &after)) break;
        unsigned online = atomic_load_explicit(&capacity_online, memory_order_relaxed);
        unsigned ticks = atomic_load_explicit(&capacity_ticks, memory_order_relaxed);
        capacity_ena_sample(&ena, &bandwidth_delta, &pps_delta);
        double start_lag = capacity_take_ms(&tick_start_lag);
        double ready_lag = capacity_take_ms(&final_ready_lag);
        double queue_wait = capacity_take_ms(&final_queue_wait);
        double flush_lag = capacity_take_ms(&final_flush_lag);
        if (online) {
            fprintf(stderr, "capacity dev=%s players=%u ticks_Hz=%.2f seconds=%.2f tx_Gbps=%.3f tx_sample_peak_Gbps=%.3f "
                "tx_kpps=%.1f user_cores=%.2f system_cores=%.2f peak_RSS_MiB=%.1f "
                "end_unix=%lld ticks_since_start=%u start_late_max_ms=%.2f final_ready_max_ms=%.2f "
                "final_queue_max_ms=%.2f final_flush_max_ms=%.2f ena_bw_out_delta=%lld ena_pps_delta=%lld "
                "rx_budget_hits=%llu tx_retries=%llu tx_unsent=%llu gso_fallbacks=%llu\n",
                device, online, (ticks-start_ticks)/seconds, seconds, (bytes-start_bytes)*8e-9/seconds, peak,
                (packets-start_packets)*1e-3/seconds,
                (capacity_seconds(after.ru_utime)-capacity_seconds(before.ru_utime))/seconds,
                (capacity_seconds(after.ru_stime)-capacity_seconds(before.ru_stime))/seconds,
                after.ru_maxrss / 1024.0, (long long)time(NULL), ticks, start_lag, ready_lag,
                queue_wait, flush_lag, bandwidth_delta, pps_delta, capacity_take(&rx_budget_hits),
                capacity_take(&tx_retries), capacity_take(&tx_unsent), capacity_take(&gso_fallbacks));
        }
        start_ticks = ticks;
        start = now;
        start_bytes = bytes;
        start_packets = packets;
        peak = 0;
        before = after;
    }
done:
    free(ena.stats);
    if (ena.fd >= 0) close(ena.fd);
    if (bytes_fd >= 0) close(bytes_fd);
    if (packets_fd >= 0) close(packets_fd);
    return NULL;
}
#endif
