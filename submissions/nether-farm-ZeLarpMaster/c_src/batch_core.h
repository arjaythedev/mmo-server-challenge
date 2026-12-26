/*
 * The datagram batch shared by the two NIF objects: arena, mmsghdr/iovec/cmsg scratch, the layout of
 * a viewer's datagrams as UDP GSO messages and the sendmmsg flush. Header-only (static inline), so
 * each shared object has its own copy and its own `gso_on`.
 */
#ifndef NF_BATCH_CORE_H
#define NF_BATCH_CORE_H
#include <errno.h>
#include <netinet/in.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <erl_nif.h>

#ifndef UDP_SEGMENT
#define UDP_SEGMENT 103
#endif
#ifndef IP_MTU_DISCOVER
#define IP_MTU_DISCOVER 10
#endif
#ifndef SOL_UDP
#define SOL_UDP 17
#endif

#define DGRAM_MAX 1400
#define HDR 21
#define REL_HDR 6
#define REC 13
#define FRAME_HDR 9
#define STACK_BUF 2048

#define ADDR_MAX 32
#define CM_LEN CMSG_SPACE(sizeof(uint16_t))
#define GSO_MAX_SEGS 64
#define GSO_MAX_BYTES 65507 /* 65,535 - 20 (IP) - 8 (UDP) */
#define SENDMMSG_VLEN 1024
#define DEFAULT_CAP 2048


typedef struct {
  uint16_t gso; /* UDP_SEGMENT size, 0 for a plain message */
  unsigned cnt; /* datagrams in the message */
} meta_t;

typedef struct {
  uint8_t *arena;
  size_t acap, aused;
  unsigned cap; /* capacity of every array below, in datagrams */
  uint8_t **dgp; /* the viewer being added: its datagrams */
  uint32_t *dgl;
  unsigned *ord;
  struct iovec *iov;
  unsigned iovn;
  struct mmsghdr *hdr;
  meta_t *meta;
  uint8_t (*addr)[ADDR_MAX];
  socklen_t *alen;
  uint8_t (*cm)[CM_LEN];
  unsigned mn;
  int fd;
  /* since the last bc_flush */
  unsigned long dgrams, dropped, calls, msgs;
  int errno_other;
  /* the longest sendmmsg call since sess_maxcall last read it; measured only when `timed` (prof runs) */
  int timed;
  uint64_t mc_ns, mc_cpu_ns;
  unsigned mc_dg;
} batch_t;

static atomic_int gso_on = 1;
/* a viewer's datagrams lie back to back in the arena: with NF_IOV1 (default; =0 turns it off) the neighbours of a GSO
 * message share one iovec, so the kernel imports and walks fewer of them; the bytes and the segments are the same */
static atomic_int bc_iov1 = 1;
/* messages per sendmmsg call: SENDMMSG_VLEN, or env NF_VLEN (1..SENDMMSG_VLEN) read once at load */
static atomic_uint bc_vlen = SENDMMSG_VLEN;

/* NF_VLEN at NIF load: unset keeps SENDMMSG_VLEN; an invalid value falls back to it, with one stderr line */
static inline void bc_load_env(void) {
  const char *v = getenv("NF_IOV1");
  if (v && strcmp(v, "0") == 0) atomic_store(&bc_iov1, 0);
  v = getenv("NF_VLEN");
  if (!v || !*v) return;
  char *end = NULL;
  long n = strtol(v, &end, 10);
  if (*end != '\0' || n < 1 || n > SENDMMSG_VLEN) {
    fprintf(stderr, "send_nif: NF_VLEN=%s is not in 1..%d; using %d\n", v, SENDMMSG_VLEN, SENDMMSG_VLEN);
    return;
  }
  atomic_store(&bc_vlen, (unsigned)n);
}

static inline void bc_free_arrays(batch_t *b) {
  enif_free(b->arena);
  enif_free(b->dgp);
  enif_free(b->dgl);
  enif_free(b->ord);
  enif_free(b->iov);
  enif_free(b->hdr);
  enif_free(b->meta);
  enif_free(b->addr);
  enif_free(b->alen);
  enif_free(b->cm);
  b->arena = NULL;
  b->dgp = NULL;
  b->dgl = b->ord = NULL;
  b->iov = NULL;
  b->hdr = NULL;
  b->meta = NULL;
  b->addr = NULL;
  b->alen = NULL;
  b->cm = NULL;
}

/* (re)allocate the scratch; only for an empty batch */
static inline int bc_alloc(batch_t *b, size_t acap, unsigned cap) {
  bc_free_arrays(b);
  b->acap = acap;
  b->cap = cap;
  b->aused = 0;
  b->iovn = b->mn = 0;
  b->arena = enif_alloc(acap);
  b->dgp = enif_alloc(cap * sizeof *b->dgp);
  b->dgl = enif_alloc(cap * sizeof *b->dgl);
  b->ord = enif_alloc(cap * sizeof *b->ord);
  b->iov = enif_alloc(cap * sizeof *b->iov);
  b->hdr = enif_alloc(cap * sizeof *b->hdr);
  b->meta = enif_alloc(cap * sizeof *b->meta);
  b->addr = enif_alloc(cap * sizeof *b->addr);
  b->alen = enif_alloc(cap * sizeof *b->alen);
  b->cm = enif_alloc(cap * sizeof *b->cm);
  if (!b->arena || !b->dgp || !b->dgl || !b->ord || !b->iov || !b->hdr || !b->meta || !b->addr || !b->alen || !b->cm) {
    bc_free_arrays(b);
    b->acap = 0;
    b->cap = 0;
    return 0;
  }
  return 1;
}


static inline int bc_is_gso_error(int e) {
  return e == EIO || e == EINVAL || e == ENOPROTOOPT || e == EOPNOTSUPP || e == EMSGSIZE;
}

static inline void bc_count_send_error(batch_t *b, int e, unsigned dgrams) {
  if (e == EAGAIN || e == EWOULDBLOCK || e == ENOBUFS) b->dropped += dgrams;
  else b->errno_other = e;
}

/* message k, one sendto per datagram (the fallback when the kernel refuses a GSO message) */
static inline void bc_send_plain(batch_t *b, unsigned k) {
  const meta_t *m = &b->meta[k];
  const struct msghdr *h = &b->hdr[k].msg_hdr;
  for (size_t j = 0; j < h->msg_iovlen; j++) {
    const struct iovec *v = &h->msg_iov[j];
    /* an iovec of a GSO message may hold several segments: all of the message but its last one are m->gso long */
    for (size_t off = 0, n; off < v->iov_len; off += n) {
      n = m->gso && v->iov_len - off > m->gso ? m->gso : v->iov_len - off;
      b->calls++;
      if (sendto(b->fd, (const uint8_t *)v->iov_base + off, n, MSG_DONTWAIT, (const struct sockaddr *)b->addr[k],
                 b->alen[k]) < 0)
        bc_count_send_error(b, errno, 1);
    }
  }
}

static inline uint64_t bc_clock_ns(clockid_t c) {
  struct timespec t;
  clock_gettime(c, &t);
  return (uint64_t)t.tv_sec * 1000000000ull + (uint64_t)t.tv_nsec;
}

static inline void bc_flush(batch_t *b) {
  unsigned i = 0, mn = b->mn, vlen = atomic_load_explicit(&bc_vlen, memory_order_relaxed);
  while (i < mn) {
    unsigned want = mn - i < vlen ? mn - i : vlen;
    uint64_t w0 = 0, c0 = 0;
    if (b->timed) {
      c0 = bc_clock_ns(CLOCK_THREAD_CPUTIME_ID);
      w0 = bc_clock_ns(CLOCK_MONOTONIC);
    }
    int r = sendmmsg(b->fd, b->hdr + i, want, MSG_DONTWAIT);
    if (b->timed) {
      uint64_t w1 = bc_clock_ns(CLOCK_MONOTONIC), c1 = bc_clock_ns(CLOCK_THREAD_CPUTIME_ID);
      if (w1 - w0 > b->mc_ns) {
        unsigned dg = 0;
        for (int k = 0; k < r; k++) dg += b->meta[i + k].cnt;
        b->mc_ns = w1 - w0;
        b->mc_cpu_ns = c1 - c0;
        b->mc_dg = dg;
      }
    }
    b->calls++;
    if (r > 0) {
      i += (unsigned)r;
      continue;
    }
    int e = r < 0 ? errno : 0;
    if (e == EINTR) continue;
    if (e != 0 && b->meta[i].gso && bc_is_gso_error(e)) {
      /* the kernel refuses this GSO message: EMSGSIZE is about this message, the others about the
         socket or the device, so GSO is off for good */
      if (e != EMSGSIZE && atomic_exchange_explicit(&gso_on, 0, memory_order_relaxed))
        fprintf(stderr, "send_nif: UDP GSO turned off for good (sendmmsg: errno %d, %s); plain sendmmsg from now on\n",
                e, strerror(e));
      bc_send_plain(b, i++);
      if (e != EMSGSIZE) {
        for (; i < mn; i++) bc_send_plain(b, i);
      }
      continue;
    }
    if (e != 0) bc_count_send_error(b, e, b->meta[i].cnt);
    i++;
  }
  b->msgs += mn;
  b->mn = 0;
  b->iovn = 0;
  b->aused = 0;
}

/* one message made of the viewer's datagrams idx[0..cnt) */
static inline void bc_emit(batch_t *b, const unsigned *idx, unsigned cnt, uint16_t gso, const uint8_t *addr, socklen_t alen) {
  unsigned m = b->mn++, first = b->iovn;
  int merge = gso && atomic_load_explicit(&bc_iov1, memory_order_relaxed);
  for (unsigned j = 0; j < cnt; j++) {
    struct iovec *last = j ? &b->iov[b->iovn - 1] : NULL;
    if (merge && last && (uint8_t *)last->iov_base + last->iov_len == b->dgp[idx[j]]) {
      last->iov_len += b->dgl[idx[j]];
      continue;
    }
    b->iov[b->iovn].iov_base = b->dgp[idx[j]];
    b->iov[b->iovn].iov_len = b->dgl[idx[j]];
    b->iovn++;
  }
  memcpy(b->addr[m], addr, alen);
  b->alen[m] = alen;
  b->meta[m].gso = gso;
  b->meta[m].cnt = cnt;
  struct msghdr *h = &b->hdr[m].msg_hdr;
  memset(h, 0, sizeof *h);
  b->hdr[m].msg_len = 0;
  h->msg_name = b->addr[m];
  h->msg_namelen = alen;
  h->msg_iov = &b->iov[first];
  h->msg_iovlen = b->iovn - first;
  if (gso) {
    memset(b->cm[m], 0, CM_LEN);
    h->msg_control = b->cm[m];
    h->msg_controllen = CM_LEN;
    struct cmsghdr *c = CMSG_FIRSTHDR(h);
    c->cmsg_level = SOL_UDP;
    c->cmsg_type = UDP_SEGMENT;
    c->cmsg_len = CMSG_LEN(sizeof(uint16_t));
    memcpy(CMSG_DATA(c), &gso, sizeof gso);
  }
}

/* lay the n datagrams b->dgp/dgl[0..n) of one viewer out as messages */
static inline void bc_plan(batch_t *b, unsigned n, const uint8_t *addr, socklen_t alen) {
  unsigned one;
  unsigned seg_cap = 0, G = 0;
  if (n >= 2 && atomic_load_explicit(&gso_on, memory_order_relaxed)) {
    /* G: the most frequent datagram size (the larger on a tie) */
    uint32_t sz[16];
    unsigned ct[16], k = 0;
    for (unsigned i = 0; i < n; i++) {
      unsigned j = 0;
      while (j < k && sz[j] != b->dgl[i]) j++;
      if (j == k) {
        if (k == 16) continue;
        sz[k] = b->dgl[i];
        ct[k++] = 0;
      }
      ct[j]++;
    }
    unsigned best = 0;
    for (unsigned j = 1; j < k; j++)
      if (ct[j] > ct[best] || (ct[j] == ct[best] && sz[j] > sz[best])) best = j;
    G = sz[best];
    seg_cap = G == 0 ? 0 : GSO_MAX_BYTES / G;
    if (seg_cap > GSO_MAX_SEGS) seg_cap = GSO_MAX_SEGS;
  }
  if (seg_cap < 2) {
    for (one = 0; one < n; one++) bc_emit(b, &one, 1, 0, addr, alen);
    return;
  }
  /* the trailer: the last datagram shorter than G (normally the one with TICK_END) */
  long trailer = -1;
  for (long i = (long)n - 1; i >= 0; i--)
    if (b->dgl[i] < G) {
      trailer = i;
      break;
    }
  unsigned nfull = 0;
  for (unsigned i = 0; i < n; i++)
    if (b->dgl[i] == G) b->ord[nfull++] = i;
  if (nfull == 0 || (nfull == 1 && trailer < 0)) {
    for (one = 0; one < n; one++) bc_emit(b, &one, 1, 0, addr, alen);
    return;
  }
  /* plain messages first (reliable datagrams come first in the tick), then the GSO bundles */
  for (one = 0; one < n; one++)
    if (b->dgl[one] > G || (b->dgl[one] < G && (long)one != trailer)) bc_emit(b, &one, 1, 0, addr, alen);
  unsigned done = 0;
  int trailer_left = trailer >= 0;
  while (done < nfull) {
    unsigned cnt = nfull - done < seg_cap ? nfull - done : seg_cap;
    if (done + cnt == nfull && trailer_left && cnt < seg_cap) {
      /* the last bundle takes the trailer as its short last segment */
      b->ord[nfull] = (unsigned)trailer;
      trailer_left = 0;
      bc_emit(b, b->ord + done, cnt + 1, (uint16_t)G, addr, alen);
    } else if (cnt >= 2) {
      bc_emit(b, b->ord + done, cnt, (uint16_t)G, addr, alen);
    } else {
      bc_emit(b, b->ord + done, 1, 0, addr, alen);
    }
    done += cnt;
  }
  if (trailer_left) {
    one = (unsigned)trailer;
    bc_emit(b, &one, 1, 0, addr, alen);
  }
}

/* room for a viewer of n datagrams / total bytes bound for fd: flush first if the scratch is full or the
   fd changes, grow it (once) for one viewer bigger than the scratch; 0 when out of memory */
static inline int bc_prepare(batch_t *b, int fd, unsigned n, size_t total) {
  if (b->mn > 0 && (fd != b->fd || b->aused + total > b->acap || b->iovn + n > b->cap || b->mn + n > b->cap))
    bc_flush(b);
  if (b->mn == 0 && (total > b->acap || n > b->cap)) {
    size_t acap = total > b->acap ? total * 2 : b->acap;
    unsigned cap = n > b->cap ? n * 2 : b->cap;
    if (!bc_alloc(b, acap, cap)) return 0;
  }
  b->fd = fd;
  return 1;
}

/* the viewer's n datagrams (total bytes) are now in the arena at b->arena + b->aused */
static inline void bc_commit(batch_t *b, unsigned n, size_t total) {
  b->aused += total;
  b->dgrams += n;
}

#endif
