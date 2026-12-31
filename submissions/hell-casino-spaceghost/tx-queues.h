/* Select the Linux transmit queues without changing the host's XPS,
 * IRQ, qdisc or receive policies. Like the Openwater and Ventborn
 * entries, sample the socket's transmit hash on private loopback.
 * The hash predicts the ordinary Linux queue. A driver may override it. */
#include <linux/filter.h>
#include <netinet/in.h>

typedef struct {
    int fd;
    struct sockaddr_in local;
    unsigned queues;
} QueueMeter;

/* Linux maps a flow hash into Q bins by taking the high word of hash*Q.
 * With power-of-two Q only the top log2(Q) bits matter. A classic filter
 * on this private socket reports them as a payload length from 1 to Q.
 * Linux includes the eight-byte UDP header in the filter's length. */
static int meter_open(QueueMeter *m, unsigned queues) {
    if (queues < 2 || queues > PORTS || (queues & (queues-1))) return -1;
    struct sock_filter code[] = {
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, (uint32_t)(SKF_AD_OFF + SKF_AD_RXHASH)),
        BPF_STMT(BPF_ALU | BPF_RSH | BPF_K, 32u - (unsigned)__builtin_ctz(queues)),
        BPF_STMT(BPF_ALU | BPF_ADD | BPF_K, 8 + 1),
        BPF_STMT(BPF_RET | BPF_A, 0)
    };
    struct sock_fprog meter = {.len = sizeof code / sizeof code[0], .filter = code};
    struct sockaddr_in local = {.sin_family=AF_INET, .sin_addr.s_addr=htonl(INADDR_LOOPBACK)};
    socklen_t size = sizeof local;
    int fd = socket(AF_INET, SOCK_DGRAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
    if (fd < 0) return -1;
    if (bind(fd, (struct sockaddr *)&local, size) ||
        getsockname(fd, (struct sockaddr *)&local, &size) ||
        setsockopt(fd, SOL_SOCKET, SO_ATTACH_FILTER, &meter, sizeof meter)) {
        close(fd);
        return -1;
    }
    *m = (QueueMeter){.fd=fd, .local=local, .queues=queues};
    return 0;
}

static int meter_read(const QueueMeter *m, int fd) {
    uint8_t bytes[PORTS] = {0};
    if (sendto(fd, bytes, m->queues, MSG_DONTWAIT, (const struct sockaddr *)&m->local,
               sizeof m->local) != (int)m->queues) return -1;
    struct sockaddr_in from = {0}, source = {0};
    socklen_t length = sizeof from;
    int size = recvfrom(m->fd, bytes, sizeof bytes, MSG_DONTWAIT, (struct sockaddr *)&from, &length);
    if (size < 1 || size > (int)m->queues ||
        getsockname(fd, (struct sockaddr *)&source, &length) || from.sin_port != source.sin_port ||
        from.sin_addr.s_addr != (source.sin_addr.s_addr ? source.sin_addr.s_addr : htonl(INADDR_LOOPBACK)))
        return -1;
    return size-1;
}

/* UDP connect chooses a new hash. AF_UNSPEC drops the temporary peer
 * and ephemeral port. Verify the choice again after the final bind. */
static int choose_queue(const QueueMeter *m, int fd, int queue) {
    struct sockaddr any = {.sa_family=AF_UNSPEC};
    for (unsigned i=0; i<24*m->queues; ++i) {
        if (connect(fd, (const struct sockaddr *)&m->local, sizeof m->local)) return -1;
        int observed = meter_read(m, fd);
        if (observed < 0) return -1;
        if (observed == queue) return connect(fd, &any, sizeof any);
    }
    return -1;
}

/* The kernel chooses a TX queue using the socket's hash unless XPS or
 * the driver supplies a different policy. Confine automatic use to ENA.
 * All settings below belong to this process, including CPU affinity. */
static unsigned ena_queues(const char *name) {
    CapacityEna probe = {.fd = fds[0]};
    snprintf(probe.device.ifr_name, IF_NAMESIZE, "%s", name);
    struct ethtool_drvinfo driver = {.cmd = ETHTOOL_GDRVINFO};
    struct ethtool_channels channels = {.cmd = ETHTOOL_GCHANNELS};
    if (capacity_ethtool(&probe, &driver) || strcmp(driver.driver, "ena") ||
        capacity_ethtool(&probe, &channels)) return 0;
    return channels.combined_count + channels.tx_count;
}

/* Match a queue's completion IRQ to an allowed physical core. Containers
 * can hide IRQ routing. In that case spread workers round-robin. */
static int first_cpu(const char *pattern, int index) {
    char path[128];
    snprintf(path, sizeof path, pattern, index);
    FILE *f = fopen(path, "r");
    if (!f) return -1;
    int cpu;
    if (fscanf(f, "%d", &cpu) != 1) cpu = -1;
    fclose(f);
    return cpu;
}

static int physical_core(int cpu) {
    int sibling = first_cpu("/sys/devices/system/cpu/cpu%d/topology/thread_siblings_list", cpu);
    return sibling < 0 ? cpu : sibling;
}

static void irq_cores(const char *device, int *cores, int count) {
    FILE *file = fopen("/proc/interrupts", "r");
    if (!file) return;
    char *line = NULL;
    size_t size = 0, prefix = strlen(device);
    while (getline(&line, &size, file) > 0) {
        int irq, queue;
        const char *name = strrchr(line, ' ');
        if (!name || strncmp(++name, device, prefix) || name[prefix] != '-' ||
            sscanf(line, "%d:", &irq) != 1 ||
            sscanf(strrchr(name, '-'), "-%d", &queue) != 1 || queue < 0 || queue >= count)
            continue;
        int cpu = first_cpu("/proc/irq/%d/effective_affinity_list", irq);
        if (cpu >= 0) cores[queue] = physical_core(cpu);
    }
    free(line);
    fclose(file);
}

/* Spread the first wave across physical cores before assigning siblings.
 * Use the least busy queue, preferring a local completion IRQ on ties. */
static void queue_assignment(const cpu_set_t *allowed, const int *cores, int count,
                             int *cpus, int *queues, int workers) {
    int users[PORTS] = {0}, taken[PORTS], n = 0;
    cpu_set_t left = *allowed;
    for (int wave = 0; wave < 2 && n < workers; ++wave) {
        for (int cpu = 0; cpu < CPU_SETSIZE && n < workers; ++cpu) {
            if (!CPU_ISSET(cpu, &left)) continue;
            int core = physical_core(cpu), shared = 0;
            for (int i = 0; i < n; ++i)
                if (taken[i] == core) shared = 1;
            if (shared != wave) continue;
            CPU_CLR(cpu, &left);
            int q = 0;
            for (int i = 1; i < count; ++i)
                if (users[i] < users[q] || (users[i] == users[q] && cores[i] == core && cores[q] != core))
                    q = i;
            ++users[q];
            cpus[n] = cpu;
            queues[n] = q;
            taken[n++] = core;
        }
    }
}

static int worker_sockets[PORTS][PORTS], worker_cpu[PORTS], dedicated;
static cpu_set_t original_cpus;
static _Thread_local int *outputs = fds;

static void output_options(int fd) {
    int size = 16 << 20;
    setsockopt(fd, SOL_SOCKET, SO_SNDBUF, &size, sizeof size);
    /* Every datagram already fits the challenge MTU. Keep Linux from
     * allocating IPv4 fragment IDs on the high packet rate path. */
    int discovery = IP_PMTUDISC_DO;
    setsockopt(fd, IPPROTO_IP, IP_MTU_DISCOVER, &discovery, sizeof discovery);
}

/* Form the reuse group only after the exclusive primary bind succeeded.
 * Bind the first companion before attaching the program so socket zero
 * already belongs to a group. All ingress stays on that original socket. */
static int open_output(const QueueMeter *meter, int port, int first,
                       struct sockaddr_in *addr, int queue) {
    int one = 1, primary = fds[port];
    int fd = socket(AF_INET, SOCK_DGRAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
    if (fd < 0) return -1;
    struct sock_filter code[] = { BPF_STMT(BPF_RET | BPF_K, 0) };
    struct sock_fprog receive = {.len = 1, .filter = code};
    if (choose_queue(meter, fd, queue) ||
        (first && setsockopt(primary, SOL_SOCKET, SO_REUSEPORT, &one, sizeof one)) ||
        setsockopt(fd, SOL_SOCKET, SO_REUSEPORT, &one, sizeof one) ||
        bind(fd, (const struct sockaddr *)addr, sizeof *addr) ||
        (first && setsockopt(primary, SOL_SOCKET, SO_ATTACH_REUSEPORT_CBPF, &receive, sizeof receive)) ||
        meter_read(meter, fd) != queue) {
        close(fd);
        return -1;
    }
    output_options(fd);
    return fd;
}

static void prepare_queues(unsigned requested, int base, struct in_addr address,
                           const cpu_set_t *cpus, int workers) {
    char device[IF_NAMESIZE] = "";
    unsigned count = requested;
    if (!getenv("FANOUT_TX_QUEUES")) {
        if (workers < 2 || (ntohl(address.s_addr) >> 24) == 127 || !default_route(device)) return;
        count = ena_queues(device);
    }
    if (count < 2) return;
    QueueMeter meter = {.fd = -1};
    int cores[PORTS], placement[PORTS], made = 0;
    if (workers > CPU_COUNT(cpus) || meter_open(&meter, count)) goto fallback;
    for (unsigned q = 0; q < count; ++q) cores[q] = -1;
    if (*device) irq_cores(device, cores, (int)count);
    queue_assignment(cpus, cores, (int)count, worker_cpu, placement, workers);
    for (int w = 0; w < workers; ++w) {
        for (int p = 0; p < PORTS; ++p) {
            struct sockaddr_in addr = {.sin_family = AF_INET, .sin_port = htons(base+p),
                                       .sin_addr = address};
            int fd = open_output(&meter, p, w == 0, &addr, placement[w]);
            if (fd < 0) goto fallback;
            worker_sockets[w][p] = fd;
            ++made;
        }
    }
    close(meter.fd);
    dedicated = 1;
    original_cpus = *cpus;
    fprintf(stderr, "UDP TX queues=%u CPU/queue", count);
    for (int w = 0; w < workers; ++w)
        fprintf(stderr, " %d/%d", worker_cpu[w], placement[w]);
    fputc('\n', stderr);
    return;

fallback:
    if (meter.fd >= 0) close(meter.fd);
    for (int i = 0; i < made; ++i) close(worker_sockets[i / PORTS][i % PORTS]);
    fputs("UDP TX queue selection unavailable, using the primary sockets\n", stderr);
}

static void select_outputs(int worker) {
    if (!dedicated) return;
    cpu_set_t set;
    CPU_ZERO(&set);
    CPU_SET(worker_cpu[worker], &set);
    if (sched_setaffinity(0, sizeof set, &set)) perror("UDP worker affinity");
    outputs = worker_sockets[worker];
}
