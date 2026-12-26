/* udpio: the system calls and byte work Vyto cannot do itself, for a UDP game
 * server. Batched receive (recvmmsg) and batched, segmented send (sendmmsg +
 * UDP GSO), plus the handful of byte operations the hot path needs: copies,
 * f32 bits, u64 hashing and splitmix64 (signed overflow is undefined in C, so
 * u64 arithmetic lives here), and decoding the shared world snapshot into
 * Vyto arrays. No policy: what to send, when, and to whom is decided in Vyto.
 *
 * Vyto arrays reach C as plain pointers: byte[] as uint8_t*, int[] as
 * int64_t*, float[] as double*. Offsets and counts are checked by the caller.
 */
#define _GNU_SOURCE
#include <stdint.h>
#include <string.h>

#if defined(VT_NO_LIBC) || !defined(__linux__)

int64_t vu_bind(int64_t port, int64_t bufsize) { (void)port; (void)bufsize; return -1; }
int64_t vu_recv(int64_t fd, uint8_t *buf, int64_t cap, int64_t max, int64_t *meta) {
    (void)fd; (void)buf; (void)cap; (void)max; (void)meta; return 0;
}
int64_t vu_send1(int64_t fd, const uint8_t *buf, int64_t off, int64_t len, int64_t ip, int64_t port) {
    (void)fd; (void)buf; (void)off; (void)len; (void)ip; (void)port; return -1;
}
int64_t vu_send_batch(int64_t fd, const uint8_t *buf, const int64_t *meta, int64_t n) {
    (void)fd; (void)buf; (void)meta; (void)n; return 0;
}
int64_t vu_now_us(void) { return 0; }
int64_t vu_cpu_us(void) { return 0; }
int64_t vu_parse_u64(const char *s) { (void)s; return 0; }

#else

#include <stdlib.h>

/* A decimal u64 (HOTSPOT_SEED may not fit an i64), as its i64 bits. */
int64_t vu_parse_u64(const char *s) { return s ? (int64_t)strtoull(s, NULL, 10) : 0; }

#include <errno.h>
#include <netinet/in.h>
#include <netinet/udp.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>
#include <fcntl.h>

#ifndef UDP_SEGMENT
#define UDP_SEGMENT 103
#endif

/* A non-blocking UDP socket on 0.0.0.0:port with large buffers, or -errno. */
int64_t vu_bind(int64_t port, int64_t bufsize) {
    int s = socket(AF_INET, SOCK_DGRAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
    if (s < 0) return -errno;
    int v = (int)bufsize;
    setsockopt(s, SOL_SOCKET, SO_SNDBUF, &v, sizeof v);
    setsockopt(s, SOL_SOCKET, SO_RCVBUF, &v, sizeof v);
    /* Don't-fragment: our datagrams fit, and the kernel then skips per-datagram
       IP id generation. */
    int df = IP_PMTUDISC_DO;
    setsockopt(s, IPPROTO_IP, IP_MTU_DISCOVER, &df, sizeof df);
    struct sockaddr_in a;
    memset(&a, 0, sizeof a);
    a.sin_family = AF_INET;
    a.sin_port = htons((uint16_t)port);
    a.sin_addr.s_addr = htonl(INADDR_ANY);
    if (bind(s, (struct sockaddr *)&a, sizeof a) != 0) {
        int e = errno;
        close(s);
        return -e;
    }
    return s;
}

#define RECV_MAX 256

/* Receive up to `max` datagrams without blocking into `buf`, slot i at
   i * cap. meta[3i] = length, meta[3i+1] = IPv4 address (host order),
   meta[3i+2] = port. Returns the count (0 when nothing is waiting). */
int64_t vu_recv(int64_t fd, uint8_t *buf, int64_t cap, int64_t max, int64_t *meta) {
    if (max > RECV_MAX) max = RECV_MAX;
    struct mmsghdr m[RECV_MAX];
    struct iovec io[RECV_MAX];
    struct sockaddr_in from[RECV_MAX];
    for (int64_t i = 0; i < max; i++) {
        io[i].iov_base = buf + i * cap;
        io[i].iov_len = (size_t)cap;
        memset(&m[i].msg_hdr, 0, sizeof m[i].msg_hdr);
        m[i].msg_hdr.msg_name = &from[i];
        m[i].msg_hdr.msg_namelen = sizeof from[i];
        m[i].msg_hdr.msg_iov = &io[i];
        m[i].msg_hdr.msg_iovlen = 1;
    }
    int r;
    do { r = recvmmsg((int)fd, m, (unsigned)max, MSG_DONTWAIT, NULL); } while (r < 0 && errno == EINTR);
    if (r <= 0) return 0;
    for (int i = 0; i < r; i++) {
        meta[3 * i] = (m[i].msg_hdr.msg_flags & MSG_TRUNC) ? 0 : (int64_t)m[i].msg_len;
        meta[3 * i + 1] = (int64_t)ntohl(from[i].sin_addr.s_addr);
        meta[3 * i + 2] = (int64_t)ntohs(from[i].sin_port);
    }
    return r;
}

static void fill_addr(struct sockaddr_in *a, int64_t ip, int64_t port) {
    memset(a, 0, sizeof *a);
    a->sin_family = AF_INET;
    a->sin_port = htons((uint16_t)port);
    a->sin_addr.s_addr = htonl((uint32_t)ip);
}

/* One datagram, for handshake replies. Returns bytes sent or -errno. */
int64_t vu_send1(int64_t fd, const uint8_t *buf, int64_t off, int64_t len, int64_t ip, int64_t port) {
    struct sockaddr_in a;
    fill_addr(&a, ip, port);
    ssize_t r = sendto((int)fd, buf + off, (size_t)len, MSG_DONTWAIT, (struct sockaddr *)&a, sizeof a);
    return r < 0 ? -errno : (int64_t)r;
}

#define SEND_MAX 64

/* Send n messages in one sendmmsg per SEND_MAX. meta[5i..5i+4] = offset in
   buf, length, IPv4 address, port, segment size (0 = one datagram; else the
   kernel cuts the message into datagrams of that size, the last may be
   shorter: UDP GSO). Returns how many messages the kernel took; the rest are
   dropped (this tick's data; reliable messages are resent). */
int64_t vu_send_batch(int64_t fd, const uint8_t *buf, const int64_t *meta, int64_t n) {
    int64_t done = 0;
    while (done < n) {
        int64_t k = n - done;
        if (k > SEND_MAX) k = SEND_MAX;
        struct mmsghdr m[SEND_MAX];
        struct iovec io[SEND_MAX];
        struct sockaddr_in to[SEND_MAX];
        union { char b[CMSG_SPACE(sizeof(uint16_t))]; struct cmsghdr align; } ctl[SEND_MAX];
        for (int64_t i = 0; i < k; i++) {
            const int64_t *e = meta + 5 * (done + i);
            fill_addr(&to[i], e[2], e[3]);
            io[i].iov_base = (void *)(buf + e[0]);
            io[i].iov_len = (size_t)e[1];
            memset(&m[i].msg_hdr, 0, sizeof m[i].msg_hdr);
            m[i].msg_hdr.msg_name = &to[i];
            m[i].msg_hdr.msg_namelen = sizeof to[i];
            m[i].msg_hdr.msg_iov = &io[i];
            m[i].msg_hdr.msg_iovlen = 1;
            if (e[4] > 0 && e[1] > e[4]) {
                m[i].msg_hdr.msg_control = ctl[i].b;
                m[i].msg_hdr.msg_controllen = sizeof ctl[i].b;
                struct cmsghdr *c = CMSG_FIRSTHDR(&m[i].msg_hdr);
                c->cmsg_level = SOL_UDP;
                c->cmsg_type = UDP_SEGMENT;
                c->cmsg_len = CMSG_LEN(sizeof(uint16_t));
                uint16_t seg = (uint16_t)e[4];
                memcpy(CMSG_DATA(c), &seg, sizeof seg);
            }
        }
        int r;
        do { r = sendmmsg((int)fd, m, (unsigned)k, MSG_DONTWAIT); } while (r < 0 && errno == EINTR);
        if (r <= 0) {
            /* the socket's buffer is full, or this message was refused:
               skip one and go on, so one bad message cannot block a batch */
            done += 1;
            continue;
        }
        done += r;
    }
    return done;
}

/* CPU time this thread has used, for telling work from waiting. */
int64_t vu_cpu_us(void) {
    struct timespec ts;
    clock_gettime(CLOCK_THREAD_CPUTIME_ID, &ts);
    return (int64_t)ts.tv_sec * 1000000 + ts.tv_nsec / 1000;
}

int64_t vu_now_us(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (int64_t)t.tv_sec * 1000000 + t.tv_nsec / 1000;
}

#endif

/* ---- byte work (every platform) ------------------------------------------ */

void vu_copy(uint8_t *dst, int64_t doff, const uint8_t *src, int64_t soff, int64_t n) {
    if (n > 0) memmove(dst + doff, src + soff, (size_t)n);
}

void vu_zero(uint8_t *dst, int64_t off, int64_t n) {
    if (n > 0) memset(dst + off, 0, (size_t)n);
}

void vu_put_f32(uint8_t *b, int64_t off, double v) {
    float f = (float)v;
    memcpy(b + off, &f, 4); /* little-endian hosts only, as the protocol */
}

double vu_get_f32(const uint8_t *b, int64_t off) {
    float f;
    memcpy(&f, b + off, 4);
    return (double)f;
}

/* splitmix64: state[0] is the generator state (as i64 bits). Returns the next
   uniform double in [0, 1): (next >> 11) * 2^-53. */
double vu_sm_draw(int64_t *state) {
    uint64_t s = (uint64_t)state[0] + 0x9E3779B97F4A7C15ULL;
    state[0] = (int64_t)s;
    uint64_t z = s;
    z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ULL;
    z = (z ^ (z >> 27)) * 0x94D049BB133111EBULL;
    z ^= z >> 31;
    return (double)(z >> 11) * (1.0 / 9007199254740992.0);
}

/* A keyed 64-bit mix of four values (handshake cookies, session ids). */
int64_t vu_mix(int64_t key, int64_t a, int64_t b, int64_t c) {
    uint64_t h = (uint64_t)key ^ 0x6A09E667F3BCC909ULL;
    uint64_t v[3] = { (uint64_t)a, (uint64_t)b, (uint64_t)c };
    for (int i = 0; i < 3; i++) {
        h ^= v[i] + 0x9E3779B97F4A7C15ULL + (h << 6) + (h >> 2);
        h = (h ^ (h >> 30)) * 0xBF58476D1CE4E5B9ULL;
        h = (h ^ (h >> 27)) * 0x94D049BB133111EBULL;
        h ^= h >> 31;
    }
    return (int64_t)h;
}

/* ---- the shared snapshot ---------------------------------------------------
   A snapshot is an array of 13-byte STATE records (u32 id, f32 x, f32 y,
   u8 flags), one per player slot; id 0 marks an empty slot. */

#define REC 13

/* Write n records starting at slot `first` from the owner's columns. */
void vu_put_recs(uint8_t *shm, int64_t off, int64_t first, int64_t n,
                 const int64_t *ids, const double *xs, const double *ys, const int64_t *fl) {
    uint8_t *p = shm + off + first * REC;
    for (int64_t i = 0; i < n; i++, p += REC) {
        uint32_t id = (uint32_t)ids[i];
        float x = (float)xs[i], y = (float)ys[i];
        memcpy(p, &id, 4);
        memcpy(p + 4, &x, 4);
        memcpy(p + 8, &y, 4);
        p[12] = (uint8_t)fl[i];
    }
}

/* Decode n records starting at slot `first` into columns (id 0 = empty). */
void vu_get_recs(const uint8_t *shm, int64_t off, int64_t first, int64_t n,
                 int64_t *ids, double *xs, double *ys) {
    const uint8_t *p = shm + off + first * REC;
    for (int64_t i = 0; i < n; i++, p += REC) {
        uint32_t id;
        float x, y;
        memcpy(&id, p, 4);
        memcpy(&x, p + 4, 4);
        memcpy(&y, p + 8, 4);
        ids[first + i] = id;
        xs[first + i] = x;
        ys[first + i] = y;
    }
}

/* Append the records of slots idx[0..n) to dst at doff (a STATE body). */
void vu_gather(uint8_t *dst, int64_t doff, const uint8_t *shm, int64_t off, const int64_t *idx, int64_t n) {
    uint8_t *d = dst + doff;
    const uint8_t *base = shm + off;
    for (int64_t i = 0; i < n; i++, d += REC) memcpy(d, base + idx[i] * REC, REC);
}
