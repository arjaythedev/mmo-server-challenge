/* Hold back each UDP sender until all four tables are in flight. A
 * producer must wait at the wrap even if a port has spare packet blocks. */
#define sendmmsg check_batch
#include "../linux.c"
#undef sendmmsg
#include <assert.h>
#include <unistd.h>

enum { BODY = 105 * 13, FRAMES = 200 };
static uint8_t *rows;
static int frame, received_count[PORTS];
static pthread_barrier_t gate;

int check_batch(int port, struct mmsghdr *list, unsigned n, int flags) {
    assert(port >= 0 && port < PORTS && n == 1 && flags == MSG_DONTWAIT);
    int expected = ++received_count[port];
    if (expected == 1 && port < sender_count) pthread_barrier_wait(&gate);
    struct msghdr *h = &list[0].msg_hdr;
    assert(h->msg_iovlen == 2);
    const struct iovec *v = h->msg_iov;
    assert(v[0].iov_len == 30 && v[1].iov_len == BODY);
    assert(*(uint8_t *)v[0].iov_base == expected);
    const uint8_t *p = v[1].iov_base;
    for (int i = 0; i < BODY; ++i) assert(p[i] == (uint8_t)(expected + 7*port + i));
    return 1;
}

static int queue_frame(int worker, int port, int start) {
    assert(worker == 0 && start == 0);
    WireSegment *s = net_segments(port, 105, 0);
    s->size = 30 + BODY;
    s->bytes[0] = (uint8_t)frame;
    s->shared = rows + port*BODY;
    net_send_snapshot(port, 1, s, 1);
    net_flush_port(port);
    return 0;
}

static void *release_senders(void *arg) {
    Sender *s = arg;
    pthread_mutex_lock(&s->lock);
    while (!s->through[DEPTH - 1]) {
        pthread_mutex_unlock(&s->lock);
        sched_yield();
        pthread_mutex_lock(&s->lock);
    }
    assert(s->completed == 0 && s->queued == s->through[DEPTH - 1]);
    pthread_mutex_unlock(&s->lock);
    pthread_barrier_wait(&gate);
    return NULL;
}

int main(int argc, char **argv) {
    alarm(30);
    sender_count = argc > 1 ? atoi(argv[1]) : 3;
    assert(sender_count > 0 && sender_count <= PORTS);
    worker_count = share_rows = 1;
    assert(!pthread_barrier_init(&gate, NULL, sender_count + 1));
    for (int p = 0; p < PORTS; ++p) {
        fds[p] = p;
        prepare_output(p);
    }
    uint8_t *tables[DEPTH];
    pthread_t thread;
    for (frame = 1; frame <= FRAMES; ++frame) {
        unsigned slot = (frame-1) % DEPTH;
        if (frame == DEPTH+1)
            assert(!pthread_create(&thread, NULL, release_senders, &senders[0]));
        rows = net_begin_rows(PORTS*BODY);
        if (frame <= DEPTH) {
            for (unsigned i = 0; i < slot; ++i) assert(tables[i] != rows);
            tables[slot] = rows;
        } else assert(tables[slot] == rows);
        for (int p = 0; p < PORTS; ++p)
            for (int i = 0; i < BODY; ++i) rows[p*BODY+i] = (uint8_t)(frame + 7*p + i);
        net_fanout(queue_frame, 4096);
    }
    pthread_join(thread, NULL);
    for (int i = 0; i < sender_count; ++i) {
        Sender *s = &senders[i];
        pthread_mutex_lock(&s->lock);
        while (s->completed < s->queued) pthread_cond_wait(&s->returned, &s->lock);
        pthread_mutex_unlock(&s->lock);
    }
    pthread_barrier_destroy(&gate);
    for (int p = 0; p < PORTS; ++p) assert(received_count[p] == FRAMES);
    printf("%d senders delivered %d intact shared blocks.\n", sender_count, PORTS*FRAMES);
}
