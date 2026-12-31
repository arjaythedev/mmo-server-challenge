/* Drive the real batcher through partial sends without relying on an
 * overloaded interface or changing any socket options on the host. */
#define sendmmsg mock_batch
#define sendmsg mock_single
#include "../linux.c"
#undef sendmmsg
#undef sendmsg
#include <assert.h>

enum { RECOVER, CONGESTED, UNSUPPORTED, UNREACHABLE };
static int scenario, batches, singles;
static uint8_t expected[2 * MTU + 41], shared[105 * 13];

int mock_batch(int fd, struct mmsghdr *list, unsigned n, int flags) {
    assert(fd == fds[0] && flags == MSG_DONTWAIT);
    struct msghdr *h = &list[0].msg_hdr;
    ++batches;
    if (batches == 1) {
        assert(n == 3 && datagrams(h) == 1);
        return 1;  /* Send just the prefix. It must never be resent. */
    }
    if (n == 1) {
        assert(singles == 3 && datagrams(h) == 1);
        return 1;
    }
    assert(n == 2 && datagrams(h) == 3 && h->msg_iovlen == 3);
    assert(h->msg_iov[1].iov_base == shared);
    size_t pos = 0;
    for (size_t i = 0; i < h->msg_iovlen; ++i) {
        const struct iovec *v = h->msg_iov + i;
        assert(v->iov_len <= sizeof expected - pos);
        assert(!memcmp(expected + pos, v->iov_base, v->iov_len));
        pos += v->iov_len;
    }
    assert(pos == sizeof expected);
    if (scenario == RECOVER && batches == 4) return 2;
    assert(batches <= 4);
    errno = scenario >= UNSUPPORTED ? EOPNOTSUPP : batches == 2 ? EAGAIN : ENOBUFS;
    return -1;
}

ssize_t mock_single(int fd, const struct msghdr *h, int flags) {
    assert(fd == fds[0] && flags == MSG_DONTWAIT);
    assert(singles < 3 && h->msg_iovlen == 1 && h->msg_controllen == 0);
    size_t size = singles == 2 ? 41 : MTU;
    assert(h->msg_iov->iov_len == size);
    assert(!memcmp(expected + singles * MTU, h->msg_iov->iov_base, size));
    ++singles;
    if (scenario == UNREACHABLE && singles == 2) {
        errno = EHOSTUNREACH;
        return -1;
    }
    return (ssize_t)size;
}

int main(void) {
    for (unsigned i = 0; i < sizeof expected; ++i) expected[i] = (uint8_t)(i * 7);
    memcpy(shared, expected + 30, sizeof shared);
    memset(expected + 30 + sizeof shared, 0, MTU - 30 - sizeof shared);
    prepare_output(0);
    for (scenario = RECOVER; scenario <= UNREACHABLE; ++scenario) {
        tx[0].io.gso = 1;
        batches = singles = 0;
        net_send(0, 1, expected, 20);
        WireSegment *p = net_segments(0, 210, 1);
        memcpy(p[0].bytes, expected, sizeof expected);
        memset(p[0].bytes + 30, 0x55, MTU - 30);
        p[0].shared = shared;
        p[0].size = 30 + sizeof shared;
        p[1] = (WireSegment){MTU, p[0].bytes + MTU, NULL};
        p[2] = (WireSegment){41, p[0].bytes + 2 * MTU, NULL};
        net_send_snapshot(0, 2, p, 3);
        net_send(0, 3, expected, 20);
        net_flush_port(0);
        int fallback = scenario >= UNSUPPORTED;
        assert(batches == (fallback ? 3 : 4) && singles == (fallback ? 3 : 0));
        assert(tx[0].io.gso == !fallback);
        assert(capacity_take(&gso_fallbacks) == (fallback ? 1u : 0u));
        assert(capacity_take(&tx_retries) == (fallback ? 0u : 2u));
        assert(capacity_take(&tx_unsent) ==
               (scenario == CONGESTED ? 4u : scenario == UNREACHABLE ? 1u : 0u));
    }
    Inbox *in = &rx[0].halves[0];
    in->consumed = RX_LIMIT - 1;
    save_batch(0, in, 1);
    save_batch(0, in, 0);
    assert(capacity_take(&rx_budget_hits) == 1);
    puts("Partial batches, shared payloads, padding, retry limits and datagram counts passed.");
}
