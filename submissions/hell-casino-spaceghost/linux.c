#define _GNU_SOURCE
#include "linux.h"
#include <arpa/inet.h>
#include <errno.h>
#include <pthread.h>
#include <sched.h>
#include <linux/udp.h>
#include <stdatomic.h>
#include <openssl/hmac.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/random.h>
#include <sys/socket.h>
#include <time.h>
#include "capacity.h"

enum { PORTS = 16, BATCH = 64, MTU = 1400, MIN_PARALLEL_PLAYERS = 64 };
static int fds[PORTS];
static unsigned char secret[32];
typedef struct {
    uint8_t bytes[NET_RX_BATCH][MTU];
    struct sockaddr_in addr[NET_RX_BATCH];
    struct iovec iov[NET_RX_BATCH];
    struct mmsghdr msg[NET_RX_BATCH];
} Batch;
static Batch rx;

/* A snapshot occupies up to 255 segments (nseg is u8). Blocks stay owned
 * until sendmmsg returns. Four blocks bound outstanding work on each port. */
enum { MAX_SEGMENTS = 255, ARENA_PARTS = 256, CLIENTS = 128, DEPTH = 4, GSO_PARTS = 46 };
typedef struct { uint64_t peer; int first, count; } Delivery;
typedef struct TxBlock {
    uint8_t payload[ARENA_PARTS * MTU];
    WireSegment parts[ARENA_PARTS];
    Delivery clients[CLIENTS];
    int count, cursor, bytes, port;
    uint64_t scheduled_ns, final_ready_ns;
    struct TxBlock *next;
} TxBlock;
typedef struct {
    pthread_mutex_t lock;
    pthread_cond_t ready, returned;
    TxBlock *first, *last;
} Sender;
typedef union { struct cmsghdr alignment; char data[CMSG_SPACE(sizeof(uint16_t))]; } Control;
typedef struct {
    struct sockaddr_in addresses[BATCH];
    struct iovec iov[BATCH];
    struct mmsghdr msg[BATCH];
    Control controls[BATCH];
    int count, gso;
} Transmit;
typedef struct {
    TxBlock blocks[DEPTH], *current, *free;
    Transmit io;
    Sender *sender;
} PortQueue;
static PortQueue tx[PORTS];
static Sender senders[PORTS];
static int sender_count, async_started;
static void start_senders(void);
static void prepare(Batch *batch, int index, int size);

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t ready = PTHREAD_COND_INITIALIZER, finished = PTHREAD_COND_INITIALIZER;
static unsigned generation;
static int worker_count, outstanding, worker_ids[PORTS];
static atomic_int next_port;
static PortJob port_job;
/* Fanout publishes this tick's deadline to its workers. Senders use the
 * copy in their own block, including when it crosses a tick boundary. */
static uint64_t tick_deadline;

void net_tick_start(uint64_t deadline) {
    tick_deadline = deadline;
    capacity_peak(&tick_start_lag, deadline, net_now());
}

static void claim_ports(int worker) {
    int port;
    while ((port = atomic_fetch_add_explicit(&next_port, 1, memory_order_relaxed)) < PORTS)
        port_job(worker, port);
}

static void *worker_loop(void *arg) {
    const int worker = *(const int *)arg;
    unsigned observed = 0;
    pthread_mutex_lock(&lock);
    for (;;) {
        while (observed == generation) pthread_cond_wait(&ready, &lock);
        observed = generation;
        pthread_mutex_unlock(&lock);
        claim_ports(worker);
        pthread_mutex_lock(&lock);
        if (--outstanding == 0) pthread_cond_signal(&finished);
    }
    return NULL;
}

void net_fanout(PortJob job, int online) {
    atomic_store_explicit(&capacity_online, (unsigned)online, memory_order_relaxed);
    atomic_fetch_add_explicit(&capacity_ticks, 1, memory_order_relaxed);
    if (online >= 512 && sender_count && !async_started) start_senders();
    if (worker_count == 1 || online < MIN_PARALLEL_PLAYERS) {
        for (int port = 0; port < PORTS; ++port) job(0, port);
        return;
    }
    pthread_mutex_lock(&lock);
    port_job = job;
    outstanding = worker_count - 1;
    atomic_store_explicit(&next_port, 0, memory_order_relaxed);
    ++generation;
    pthread_cond_broadcast(&ready);
    pthread_mutex_unlock(&lock);
    claim_ports(0);
    pthread_mutex_lock(&lock);
    while (outstanding) pthread_cond_wait(&finished, &lock);
    pthread_mutex_unlock(&lock);
}

static uint64_t env_uint(const char *name, uint64_t fallback, uint64_t max) {
    const char *value = getenv(name);
    if (!value) return fallback;
    char *end;
    errno = 0;
    unsigned long long result = strtoull(value, &end, 10);
    if (*value < '0' || *value > '9' || *end || errno || result > max) {
        fprintf(stderr, "Invalid %s\n", name);
        exit(1);
    }
    return result;
}

uint64_t world_seed(void) { return env_uint("HOTSPOT_SEED", 42, UINT64_MAX); }

int net_open(void) {
    int base = (int)env_uint("PORT", 7000, 65520);
    if (!base || getrandom(secret, sizeof secret, 0) != sizeof secret) return -1;
    struct in_addr bind_addr = {.s_addr = htonl(INADDR_ANY)};
    const char *address = getenv("BIND_ADDRESS");
    if (address && inet_pton(AF_INET, address, &bind_addr) != 1) {
        fprintf(stderr, "Invalid IPv4 BIND_ADDRESS\n");
        return -1;
    }
    for (int i = 0; i < PORTS; ++i) {
        fds[i] = socket(AF_INET, SOCK_DGRAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
        struct sockaddr_in addr = {.sin_family = AF_INET, .sin_port = htons(base + i), .sin_addr = bind_addr};
        if (fds[i] < 0 || bind(fds[i], (struct sockaddr *)&addr, sizeof addr) < 0) {
            perror("bind UDP");
            return -1;
        }
        int size = 4 << 20;
        setsockopt(fds[i], SOL_SOCKET, SO_RCVBUF, &size, sizeof size);
        setsockopt(fds[i], SOL_SOCKET, SO_SNDBUF, &size, sizeof size);
    }
    for (int i = 0; i < NET_RX_BATCH; ++i) prepare(&rx, i, MTU);
    for (int port = 0; port < PORTS; ++port) {
        PortQueue *q = &tx[port];
        Transmit *io = &q->io;
        io->gso = 1;
        /* Reuse the address, iovec and ancillary storage for each batch slot. */
        for (int j = 0; j < BATCH; ++j) {
            io->addresses[j].sin_family = AF_INET;
            struct msghdr *h = &io->msg[j].msg_hdr;
            h->msg_name = &io->addresses[j];
            h->msg_namelen = sizeof io->addresses[j];
            h->msg_iov = &io->iov[j];
            h->msg_iovlen = 1;
            h->msg_control = io->controls[j].data;
            h->msg_controllen = sizeof io->controls[j].data;
            struct cmsghdr *c = CMSG_FIRSTHDR(h);
            c->cmsg_level = IPPROTO_UDP;
            c->cmsg_type = UDP_SEGMENT;
            c->cmsg_len = CMSG_LEN(sizeof(uint16_t));
        }
        q->current = &q->blocks[0];
        for (int i = 0; i < DEPTH; ++i) {
            q->blocks[i].port = port;
            if (i) { q->blocks[i].next = q->free; q->free = &q->blocks[i]; }
        }
    }
    cpu_set_t cpus;
    int available = sched_getaffinity(0, sizeof cpus, &cpus) == 0 ? CPU_COUNT(&cpus) : 1;
    worker_count = (int)env_uint("FANOUT_WORKERS", available > PORTS ? PORTS : available, PORTS);
    int default_senders = available <= 2 ? 0 : (available > 8 ? 8 : available);
    sender_count = (int)env_uint("FANOUT_SENDERS", default_senders, PORTS);
    if (worker_count < 1) { fputs("Invalid FANOUT_WORKERS\n", stderr); return -1; }
    for (int worker = 1; worker < worker_count; ++worker) {
        pthread_t thread;
        worker_ids[worker] = worker;
        int err = pthread_create(&thread, NULL, worker_loop, &worker_ids[worker]);
        if (err) { fprintf(stderr, "Fanout worker: %s\n", strerror(err)); return -1; }
        pthread_detach(thread);
    }
    pthread_t monitor;
    if (pthread_create(&monitor, NULL, sample_capacity,
                       (ntohl(bind_addr.s_addr) >> 24) == 127 ? (void *)"lo" : NULL) == 0)
        pthread_detach(monitor);
    return 0;
}

static void prepare(Batch *b, int i, int size) {
    b->iov[i] = (struct iovec){b->bytes[i], size};
    b->msg[i] = (struct mmsghdr){.msg_hdr = {
        .msg_name = &b->addr[i], .msg_namelen = sizeof b->addr[i],
        .msg_iov = &b->iov[i], .msg_iovlen = 1,
    }};
}

int net_read(int port) {
    return recvmmsg(fds[port], rx.msg, NET_RX_BATCH, MSG_DONTWAIT, NULL);
}

uint8_t *net_bytes(int i) { return rx.bytes[i]; }
int net_size(int i) {
    return rx.msg[i].msg_hdr.msg_flags & MSG_TRUNC ? 0 : (int)rx.msg[i].msg_len;
}
uint64_t net_peer(int i) {
    return ((uint64_t)rx.addr[i].sin_addr.s_addr << 16) | rx.addr[i].sin_port;
}

/* A route or device may reject GSO after the socket is open. Replay that
 * message as ordinary datagrams, including in a partially sent batch. */
static void send_separately(int fd, struct msghdr header) {
    const struct iovec *packed = header.msg_iov;
    char *data = packed->iov_base;
    size_t left = packed->iov_len;
    uint16_t width;
    memcpy(&width, CMSG_DATA(CMSG_FIRSTHDR(&header)), sizeof width);
    header.msg_control = NULL;
    header.msg_controllen = 0;
    while (left) {
        size_t n = left < width ? left : width;
        struct iovec piece = {data, n};
        header.msg_iov = &piece;
        if (sendmsg(fd, &header, MSG_DONTWAIT) < 0 && errno == EINTR) continue;
        left -= n;
        data += n;
    }
}

static void flush_messages(int port) {
    Transmit *b = &tx[port].io;
    int i = 0;
    while (i < b->count) {
        int n = sendmmsg(fds[port], &b->msg[i], b->count - i, MSG_DONTWAIT);
        if (n > 0) { i += n; continue; }
        if (n < 0 && errno == EINTR) continue;
        if (n < 0 && (errno == EAGAIN || errno == ENOBUFS)) break;
        if (b->msg[i].msg_hdr.msg_controllen) {
            if (errno == EINVAL || errno == EOPNOTSUPP || errno == ENOPROTOOPT || errno == EIO || errno == EMSGSIZE)
                b->gso = 0;
            send_separately(fds[port], b->msg[i].msg_hdr);
        }
        ++i;
    }
    b->count = 0;
}

static int message(int port, uint64_t peer, uint16_t width) {
    Transmit *b = &tx[port].io;
    int i = b->count++;
    b->addresses[i].sin_port = (uint16_t)peer;
    b->addresses[i].sin_addr.s_addr = (uint32_t)(peer >> 16);
    b->msg[i].msg_hdr.msg_controllen = width ? sizeof b->controls[i].data : 0;
    if (width)
        memcpy(CMSG_DATA(CMSG_FIRSTHDR(&b->msg[i].msg_hdr)), &width, sizeof width);
    return i;
}

static void pack_messages(int port, uint64_t peer, WireSegment *parts, int count) {
    Transmit *b = &tx[port].io;
    const int width = count > 1 ? (int)(parts[1].bytes - parts[0].bytes) : MTU;
    while (count) {
        if (b->count == BATCH) flush_messages(port);
        int n = 1;
        /* Every non-final GSO segment must have exactly this width. */
        while (b->gso && n < count && n < GSO_PARTS && parts[n-1].size >= width - 80) {
            int size = parts[n-1].size;
            if (size < width) memset(parts[n-1].bytes + size, 0, (size_t)(width-size));
            ++n;
        }
        int idx = message(port, peer, n > 1 ? (uint16_t)width : 0);
        size_t length = (size_t)(n - 1) * width + parts[n - 1].size;
        b->iov[idx] = (struct iovec){parts[0].bytes, length};
        parts += n;
        count -= n;
    }
}

static void send_block(TxBlock *block) {
    int port = block->port;
    if (block->scheduled_ns)
        capacity_peak(&final_queue_wait, block->final_ready_ns, net_now());
    for (int i = 0; i < block->count; ++i) {
        Delivery *d = &block->clients[i];
        pack_messages(port, d->peer, &block->parts[d->first], d->count);
    }
    flush_messages(port);
    if (block->scheduled_ns) {
        capacity_peak(&final_flush_lag, block->scheduled_ns, net_now());
        block->scheduled_ns = 0;
    }
    block->bytes = block->cursor = block->count = 0;
}

static void *send_loop(void *arg) {
    Sender *s = arg;
    pthread_mutex_lock(&s->lock);
    for (;;) {
        while (!s->first) pthread_cond_wait(&s->ready, &s->lock);
        TxBlock *block = s->first;
        s->first = block->next;
        if (!s->first) s->last = NULL;
        pthread_mutex_unlock(&s->lock);
        send_block(block);
        pthread_mutex_lock(&s->lock);
        PortQueue *q = &tx[block->port];
        block->next = q->free;
        q->free = block;
        pthread_cond_broadcast(&s->returned);
    }
    return NULL;
}

static void start_senders(void) {
    for (int i = 0; i < sender_count; ++i) {
        Sender *s = &senders[i];
        pthread_mutex_init(&s->lock, NULL);
        pthread_cond_init(&s->ready, NULL);
        pthread_cond_init(&s->returned, NULL);
        pthread_t thread;
        int err = pthread_create(&thread, NULL, send_loop, s);
        if (err) { fprintf(stderr, "UDP sender: %s\n", strerror(err)); break; }
        pthread_detach(thread);
        for (int port = i; port < PORTS; port += sender_count) tx[port].sender = s;
    }
    async_started = 1;
}

static void flush_block(int port) {
    PortQueue *q = &tx[port];
    TxBlock *block = q->current;
    if (!block || !block->count) return;
    Sender *s = q->sender;
    if (!s) { send_block(block); return; }
    block->next = NULL;
    q->current = NULL;
    pthread_mutex_lock(&s->lock);
    if (s->last) s->last->next = block;
    else s->first = block;
    s->last = block;
    pthread_cond_signal(&s->ready);
    pthread_mutex_unlock(&s->lock);
}

void net_flush_port(int port) {
    TxBlock *block = tx[port].current;
    if (block && block->count && tick_deadline) {
        block->scheduled_ns = tick_deadline;
        block->final_ready_ns = net_now();
        capacity_peak(&final_ready_lag, tick_deadline, block->final_ready_ns);
    }
    flush_block(port);
}

static TxBlock *reserve_block(int port, int space) {
    PortQueue *q = &tx[port];
    if (q->current && (q->current->cursor + space > ARENA_PARTS ||
                       q->current->count == CLIENTS))
        flush_block(port);
    if (!q->current) {
        Sender *s = q->sender;
        pthread_mutex_lock(&s->lock);
        while (!q->free) pthread_cond_wait(&s->returned, &s->lock);
        q->current = q->free;
        q->free = q->free->next;
        pthread_mutex_unlock(&s->lock);
    }
    return q->current;
}

WireSegment *net_segments(int port, int rows, uint32_t pending) {
    /* Each pending reliable chunk fits in one part. After that prefix, each
     * fresh STATE part holds 105 rows. A tip and TICK_END fit in one more.
     * Each part uses at most MTU bytes in both the packed and padded paths. */
    uint64_t space = (uint64_t)pending + (rows + 104) / 105 + 1;
    TxBlock *block = reserve_block(port, space < MAX_SEGMENTS ? (int)space : MAX_SEGMENTS);
    WireSegment *first = &block->parts[block->cursor];
    first->bytes = &block->payload[block->bytes];
    return first;
}

void net_send_snapshot(int port, uint64_t peer, WireSegment *parts, int count) {
    TxBlock *block = tx[port].current;
    block->clients[block->count++] = (Delivery){peer, (int)(parts - block->parts), count};
    block->cursor += count;
    /* The final short datagram ends exactly where the next recipient begins. */
    WireSegment *last = &parts[count-1];
    block->bytes = (int)(last->bytes - block->payload) + last->size;
}

void net_send(int port, uint64_t peer, const uint8_t *bytes, int size) {
    TxBlock *block = reserve_block(port, 1);
    WireSegment *part = &block->parts[block->cursor];
    part->bytes = &block->payload[block->bytes];
    memcpy(part->bytes, bytes, size);
    part->size = size;
    net_send_snapshot(port, peer, part, 1);
}

uint64_t net_cookie(int port, uint64_t peer, uint64_t nonce, uint64_t epoch) {
    uint64_t input[] = {peer, nonce, epoch, (uint64_t)port};
    unsigned char digest[EVP_MAX_MD_SIZE];
    unsigned int size;
    if (!HMAC(EVP_sha256(), secret, sizeof secret, (void *)input, sizeof input, digest, &size)) abort();
    uint64_t cookie;
    memcpy(&cookie, digest, sizeof cookie);
    return cookie;
}

uint64_t net_now(void) {
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return (uint64_t)now.tv_sec * 1000000000 + now.tv_nsec;
}

void net_wait(uint64_t deadline) {
    struct timespec target = {deadline / 1000000000, deadline % 1000000000};
    while (clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &target, NULL) == EINTR) {}
}

float get_float(const uint8_t *bytes) {
    return wire_read_float(bytes);
}

void put_float(uint8_t *bytes, float value) {
    wire_write_float(bytes, value);
}
