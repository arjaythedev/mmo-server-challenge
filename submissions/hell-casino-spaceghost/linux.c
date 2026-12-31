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

enum { PORTS = 16, BATCH = 64, MTU = 1400, MIN_PARALLEL_PLAYERS = 64,
       NET_RX_BATCH = 64, RX_LIMIT = 4096 };
static int fds[PORTS];
#include "tx-queues.h"
static unsigned char secret[32];
typedef struct {
    uint8_t bytes[NET_RX_BATCH][MTU];
    struct sockaddr_in addr[NET_RX_BATCH];
    struct iovec iov[NET_RX_BATCH];
    struct mmsghdr msg[NET_RX_BATCH];
} Batch;
/* Keep only received bytes for the ordered pass on the simulation thread.
 * The worst-case reservation is virtual. A 40-byte MOVE costs 40 bytes. */
typedef struct {
    int count, consumed, bytes;
    Incoming packets[RX_LIMIT];
    uint8_t data[RX_LIMIT * MTU];
} Inbox;
typedef struct {
    Batch batch;
    pthread_mutex_t lock;
    Inbox *filling;
    Inbox halves[2];
} InputPort;
static InputPort rx[PORTS];
static Inbox *received[PORTS];
static uint64_t stay_ahead_ns;
static int predrained;
static int receiver_count, receiver_ids[PORTS], receivers_started;

/* A snapshot occupies up to 255 segments (nseg is u8). Blocks stay owned
 * until sendmmsg returns. Four blocks bound outstanding work on each port. */
enum { MAX_SEGMENTS = 255, ARENA_PARTS = 256, CLIENTS = 128, DEPTH = 4, GSO_PARTS = 46,
       INLINE_FLUSH = 128 * 1024 };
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
    uint64_t queued, completed, through[DEPTH];
} Sender;
typedef union { struct cmsghdr alignment; char data[CMSG_SPACE(sizeof(uint16_t))]; } Control;
typedef struct {
    struct sockaddr_in addresses[BATCH];
    struct iovec iov[2 * ARENA_PARTS];
    int used;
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
static int share_rows;
static void start_senders(void);
static void prepare(Batch *batch, int index, int size);

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t ready = PTHREAD_COND_INITIALIZER, finished = PTHREAD_COND_INITIALIZER;
static int worker_count, outstanding, worker_ids[PORTS];
/* One ticket per socket. A worker owns its port's packet builder and
 * reliable storage until it returns the ticket at the end of the queue.
 * Short turns keep a busy socket from extending the whole tick. */
typedef struct { int port, start; } Turn;
static Turn turns[PORTS];
static unsigned head, tail;
static PortJob port_job;
/* Fanout publishes this tick's deadline to its workers. Senders use the
 * copy in their own block, including when it crosses a tick boundary. */
static uint64_t tick_deadline;

void net_tick_start(uint64_t deadline) {
    tick_deadline = deadline;
    capacity_peak(&tick_start_lag, deadline, net_now());
}

/* Count unfinished sockets, not threads. A late worker need not wake up
 * just to acknowledge a tick already completed by the other workers.
 * Enter and leave holding lock. Each callback runs outside the lock. */
static void claim_ports(int worker) {
    while (head != tail) {
        Turn turn = turns[head++ % PORTS];
        pthread_mutex_unlock(&lock);
        int next = port_job(worker, turn.port, turn.start);
        pthread_mutex_lock(&lock);
        if (next) turns[tail++ % PORTS] = (Turn){turn.port, next};
        else if (--outstanding == 0) pthread_cond_signal(&finished);
    }
}

static void *worker_loop(void *arg) {
    const int worker = *(const int *)arg;
    select_outputs(worker);
    pthread_mutex_lock(&lock);
    for (;;) {
        while (head == tail) pthread_cond_wait(&ready, &lock);
        claim_ports(worker);
    }
    return NULL;
}

static void dispatch(PortJob job, int parallel) {
    if (worker_count == 1 || !parallel) {
        for (int port = 0; port < PORTS; ++port) {
            int start = 0;
            do { start = job(0, port, start); } while (start);
        }
        return;
    }
    pthread_mutex_lock(&lock);
    port_job = job;
    outstanding = PORTS;
    head = 0;
    tail = PORTS;
    for (int i = 0; i < PORTS; ++i) turns[i] = (Turn){i, 0};
    pthread_cond_broadcast(&ready);
    claim_ports(0);
    while (outstanding) pthread_cond_wait(&finished, &lock);
    pthread_mutex_unlock(&lock);
}

void net_fanout(PortJob job, int online) {
    atomic_store_explicit(&capacity_online, (unsigned)online, memory_order_relaxed);
    atomic_fetch_add_explicit(&capacity_ticks, 1, memory_order_relaxed);
    if (online >= 512 && sender_count && !async_started) start_senders();
    dispatch(job, online >= MIN_PARALLEL_PLAYERS);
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

static void prepare_output(int port) {
    PortQueue *q = &tx[port];
    Transmit *io = &q->io;
    io->gso = 1;
    /* Reuse the address, iovec and ancillary storage for each batch slot. */
    for (int j = 0; j < BATCH; ++j) {
        io->addresses[j].sin_family = AF_INET;
        struct msghdr *h = &io->msg[j].msg_hdr;
        h->msg_name = &io->addresses[j];
        h->msg_namelen = sizeof io->addresses[j];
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
        int size = 16 << 20;
        setsockopt(fds[i], SOL_SOCKET, SO_RCVBUF, &size, sizeof size);
        output_options(fds[i]);
    }
    for (int port = 0; port < PORTS; ++port) {
        for (int i = 0; i < NET_RX_BATCH; ++i) prepare(&rx[port].batch, i, MTU);
        if (pthread_mutex_init(&rx[port].lock, NULL)) return -1;
        received[port] = &rx[port].halves[0];
        rx[port].filling = &rx[port].halves[1];
        prepare_output(port);
    }
    cpu_set_t cpus;
    CPU_ZERO(&cpus);
    int available = sched_getaffinity(0, sizeof cpus, &cpus) == 0 ? CPU_COUNT(&cpus) : 1;
    worker_count = (int)env_uint("FANOUT_WORKERS", available > PORTS ? PORTS : available, PORTS);
    receiver_count = (int)env_uint("FANOUT_RECEIVERS", available >= 4 ? 2 : 0, PORTS);
    stay_ahead_ns = 1000 * env_uint("FANOUT_ADVANCE_US", 0, 40000);
    sender_count = (int)env_uint("FANOUT_SENDERS", 0, PORTS);
    share_rows = (int)env_uint("FANOUT_GATHER", 1, 1);
    if (worker_count < 1) { fputs("Invalid FANOUT_WORKERS\n", stderr); return -1; }
    unsigned queues = (unsigned)env_uint("FANOUT_TX_QUEUES", 0, PORTS);
    if (queues == 1 || (queues & (queues - 1))) {
        fputs("FANOUT_TX_QUEUES must be 0, 2, 4, 8 or 16\n", stderr);
        return -1;
    }
    if (!sender_count) prepare_queues(queues, base, bind_addr, &cpus, worker_count);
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
    select_outputs(0);
    return 0;
}

static void prepare(Batch *b, int i, int size) {
    b->iov[i] = (struct iovec){b->bytes[i], size};
    b->msg[i] = (struct mmsghdr){.msg_hdr = {
        .msg_name = &b->addr[i], .msg_namelen = sizeof b->addr[i],
        .msg_iov = &b->iov[i], .msg_iovlen = 1,
    }};
}

/* Each socket has one reader. The kernel can fill the scratch batch
 * while the main thread swaps the two inboxes. */
static int receive_batch(int port, int limit) {
    Batch *b = &rx[port].batch;
    if (limit <= 0) return 0;
    if (limit > NET_RX_BATCH) limit = NET_RX_BATCH;
    int n;
    do n = recvmmsg(fds[port], b->msg, limit, MSG_DONTWAIT, NULL);
    while (n < 0 && errno == EINTR);
    return n > 0 ? n : 0;
}

/* Rejected packets also consume the per-tick budget. */
static void save_batch(int port, Inbox *in, int n) {
    Batch *b = &rx[port].batch;
    in->consumed += n;
    if (n && in->consumed == RX_LIMIT)
        atomic_fetch_add_explicit(&rx_budget_hits, 1, memory_order_relaxed);
    for (int i = 0; i < n; ++i) {
        unsigned size = b->msg[i].msg_len;
        if (!size || size > MTU || (b->msg[i].msg_hdr.msg_flags & MSG_TRUNC)) continue;
        uint64_t peer = ((uint64_t)b->addr[i].sin_addr.s_addr << 16) | b->addr[i].sin_port;
        uint8_t *dst = in->data + in->bytes;
        memcpy(dst, b->bytes[i], size);
        in->packets[in->count++] = (Incoming){peer, dst, (int)size};
        in->bytes += (int)size;
    }
}

static void reset_inbox(Inbox *in) {
    in->count = in->consumed = in->bytes = 0;
}

static int collect_port(int worker, int port, int start) {
    (void)worker;
    (void)start;
    Inbox *in = received[port];
    reset_inbox(in);
    if (predrained) {
        received[port] = rx[port].filling;
        rx[port].filling = in;
        in = received[port];
    }
    int n;
    do {
        n = receive_batch(port, RX_LIMIT - in->consumed);
        save_batch(port, in, n);
    } while (n == NET_RX_BATCH && in->consumed < RX_LIMIT);
    return 0;
}

/* On large worlds, drain the next tick while the current one is going
 * out. A receiver never touches a player, session, or published inbox.
 * Visit each of its sockets before taking a second batch from a busy one. */
static void *receiver_loop(void *arg) {
    /* Receivers start lazily and inherit worker zero's CPU. */
    if (dedicated && sched_setaffinity(0, sizeof original_cpus, &original_cpus))
        perror("UDP receiver affinity");
    int first = *(int *)arg;
    int space[PORTS];
    for (int port = first; port < PORTS; port += receiver_count) space[port] = RX_LIMIT;
    for (;;) {
        int more = 0;
        for (int port = first; port < PORTS; port += receiver_count) {
            InputPort *p = &rx[port];
            /* A swap gives us an empty inbox, so the previously observed
             * space is a safe lower bound. Refresh it after a full inbox. */
            int n = receive_batch(port, space[port]);
            if (!n && space[port]) continue;
            pthread_mutex_lock(&p->lock);
            save_batch(port, p->filling, n);
            space[port] = RX_LIMIT - p->filling->consumed;
            pthread_mutex_unlock(&p->lock);
            more |= n == NET_RX_BATCH && space[port];
        }
        if (!more) nanosleep(&(struct timespec){.tv_nsec = 2000000}, NULL);
    }
    return NULL;
}

void net_collect(int online) {
    if (!receivers_started) {
        dispatch(collect_port, online >= 1024);
        predrained = 0;
        if (online < 2048 || !receiver_count) return;
        for (int i = 0; i < receiver_count; ++i) {
            pthread_t thread;
            receiver_ids[i] = i;
            int err = pthread_create(&thread, NULL, receiver_loop, &receiver_ids[i]);
            if (err) { fprintf(stderr, "UDP receiver: %s\n", strerror(err)); exit(1); }
            pthread_detach(thread);
        }
        receivers_started = 1;
        return;
    }
    for (int port = 0; port < PORTS; ++port) {
        InputPort *p = &rx[port];
        Inbox *next = received[port];
        reset_inbox(next);
        pthread_mutex_lock(&p->lock);
        received[port] = p->filling;
        p->filling = next;
        pthread_mutex_unlock(&p->lock);
    }
}
Incoming *net_input(int port) { return received[port]->packets; }
int net_received(int port) { return received[port]->count; }

/* Give the device a chance to drain a transiently full queue without
 * blocking every other socket behind a long timeout. */
static int retry_send(int *attempts) {
    if (errno == EINTR) return 1;
    if ((errno == EAGAIN || errno == ENOBUFS) && ++*attempts <= 2) {
        atomic_fetch_add_explicit(&tx_retries, 1, memory_order_relaxed);
        sched_yield();
        return 1;
    }
    return 0;
}

/* A single message may contain many segments and shared slices. Count the
 * unsent suffix in wire datagrams to compare GSO and ordinary sends. */
static unsigned datagrams(struct msghdr *h) {
    if (!h->msg_controllen) return 1;
    uint16_t width;
    memcpy(&width, CMSG_DATA(CMSG_FIRSTHDR(h)), sizeof width);
    size_t bytes = 0;
    for (size_t j = 0; j < h->msg_iovlen; ++j) bytes += h->msg_iov[j].iov_len;
    return (unsigned)((bytes + width - 1) / width);
}

/* A route or device may reject GSO after the socket is open. Replay that
 * message as ordinary datagrams, including in a partially sent batch. */
static void send_separately(int fd, struct msghdr header) {
    atomic_fetch_add_explicit(&gso_fallbacks, 1, memory_order_relaxed);
    /* Restore any shared slices to their holes in the reserved slab. */
    char *data = header.msg_iov[0].iov_base;
    size_t left = header.msg_iov[0].iov_len;
    for (size_t i = 1; i < header.msg_iovlen; ++i) {
        const struct iovec *v = &header.msg_iov[i];
        if (data + left != v->iov_base) memcpy(data+left, v->iov_base, v->iov_len);
        left += v->iov_len;
    }
    header.msg_iovlen = 1;
    uint16_t width;
    memcpy(&width, CMSG_DATA(CMSG_FIRSTHDR(&header)), sizeof width);
    header.msg_control = NULL;
    header.msg_controllen = 0;
    while (left) {
        size_t n = left < width ? left : width;
        struct iovec piece = {data, n};
        header.msg_iov = &piece;
        int attempts = 0;
        while (sendmsg(fd, &header, MSG_DONTWAIT) < 0) {
            if (retry_send(&attempts)) continue;
            atomic_fetch_add_explicit(&tx_unsent, 1, memory_order_relaxed);
            break;
        }
        left -= n;
        data += n;
    }
}

static void flush_messages(int port) {
    Transmit *b = &tx[port].io;
    int fd = outputs[port];
    int i = 0, attempts = 0;
    while (i < b->count) {
        int n = sendmmsg(fd, &b->msg[i], b->count - i, MSG_DONTWAIT);
        if (n > 0) { i += n; attempts = 0; continue; }
        if (!n) errno = EAGAIN;
        if (retry_send(&attempts)) continue;
        if (errno == EAGAIN || errno == ENOBUFS) {
            unsigned lost = 0;
            for (; i < b->count; ++i) lost += datagrams(&b->msg[i].msg_hdr);
            atomic_fetch_add_explicit(&tx_unsent, lost, memory_order_relaxed);
            break;
        }
        if (b->msg[i].msg_hdr.msg_controllen) {
            if (errno == EINVAL || errno == EOPNOTSUPP || errno == ENOPROTOOPT || errno == EIO || errno == EMSGSIZE)
                b->gso = 0;
            send_separately(fd, b->msg[i].msg_hdr);
        } else {
            atomic_fetch_add_explicit(&tx_unsent, 1, memory_order_relaxed);
        }
        ++i;
        attempts = 0;
    }
    b->count = b->used = 0;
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
        int shared = parts[0].shared != NULL;
        /* Every non-final GSO segment must have exactly this width. */
        while (b->gso && n < count && n < GSO_PARTS && parts[n-1].size >= width - 80) {
            int size = parts[n-1].size;
            if (size < width) memset(parts[n-1].bytes + size, 0, (size_t)(width-size));
            shared |= parts[n].shared != NULL;
            ++n;
        }
        int idx = message(port, peer, n > 1 ? (uint16_t)width : 0);
        size_t length = (size_t)(n - 1) * width + parts[n - 1].size;
        struct msghdr *header = &b->msg[idx].msg_hdr;
        struct iovec *start = &b->iov[b->used];
        header->msg_iov = start;
        if (!shared) {
            b->iov[b->used++] = (struct iovec){parts[0].bytes, length};
        } else {
            uint8_t *base = parts[0].bytes;
            for (int j = 0; j < n; ++j) {
                if (!parts[j].shared) continue;
                uint8_t *body = parts[j].bytes + 30;
                b->iov[b->used++] = (struct iovec){base, (size_t)(body-base)};
                b->iov[b->used++] = (struct iovec){parts[j].shared, 105*13};
                base = body + 105*13;
            }
            uint8_t *end = parts[0].bytes + length;
            if (end > base) b->iov[b->used++] = (struct iovec){base, (size_t)(end-base)};
        }
        header->msg_iovlen = (size_t)(&b->iov[b->used] - start);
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
        ++s->completed;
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
        if (err) {
            fprintf(stderr, "UDP sender: %s\n", strerror(err));
            // Unassigned ports retain their synchronous fallback.
            sender_count = i;
            break;
        }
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
    ++s->queued;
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
                       q->current->count == CLIENTS ||
                       (!q->sender && (q->current->bytes >= INLINE_FLUSH || q->current->count >= BATCH))))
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

/* The simulation calls this once before indexing each tick. A FIFO
 * sender holds references into older tables until sendmmsg returns.
 * Save its tail under the queue lock, then wait only when a table about
 * to be reused still has a reader. This adds no lock to a packet. */
uint8_t *net_begin_rows(int bytes) {
    static uint8_t *tables;
    static int stride;
    static unsigned slot;
    if (!tables) {
        stride = bytes;
        tables = calloc(sender_count && share_rows ? DEPTH : 1, (size_t)stride);
        if (!tables) { perror("Position rows"); exit(1); }
    }
    if (bytes != stride) abort();
    if (!async_started || !share_rows) return tables;
    unsigned next = (slot + 1) % DEPTH;
    for (int i = 0; i < sender_count; ++i) {
        Sender *s = &senders[i];
        pthread_mutex_lock(&s->lock);
        s->through[slot] = s->queued;
        while (s->completed < s->through[next])
            pthread_cond_wait(&s->returned, &s->lock);
        pthread_mutex_unlock(&s->lock);
    }
    slot = next;
    return tables + slot * (size_t)stride;
}

int net_can_share(void) { return share_rows; }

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
    part->shared = NULL;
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

static void sleep_until(uint64_t deadline) {
    struct timespec target = {deadline / 1000000000, deadline % 1000000000};
    while (clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &target, NULL) == EINTR) {}
}

void net_wait(uint64_t deadline) {
    if (stay_ahead_ns && !receiver_count && !predrained &&
        atomic_load_explicit(&capacity_online, memory_order_relaxed) >= 1024 &&
        deadline > net_now() + stay_ahead_ns) {
        // Collect only into the unpublished inbox. Stop early if a
        // long receive batch or a scheduling delay spent our slack.
        sleep_until(deadline - stay_ahead_ns);
        uint64_t end = deadline - 500000;
        int more = 1;
        while (more && net_now() < end) {
            more = 0;
            for (int port = 0; port < PORTS; ++port) {
                Inbox *in = rx[port].filling;
                if (in->consumed == RX_LIMIT) continue;
                int n = receive_batch(port, RX_LIMIT - in->consumed);
                save_batch(port, in, n);
                more |= n == NET_RX_BATCH;
                if (net_now() >= end) break;
            }
        }
        predrained = 1;
    }
    sleep_until(deadline);
}

float get_float(const uint8_t *bytes) {
    return wire_read_float(bytes);
}

void put_float(uint8_t *bytes, float value) {
    wire_write_float(bytes, value);
}
