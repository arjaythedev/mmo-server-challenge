/*
 * rx_core.c: the fast path for received datagrams (NF_RXC=1; included at the end of p1_core.c, so it is in
 * view_nif.so with the sessions `ss` and the players `pl` it writes).
 *
 * A shard that reads its own socket (NF_RXDRAIN=1) calls rx_drain instead of SendNif.rx_drain. The common
 * datagrams of a joined client are handled here and never reach Elixir:
 *   - a DATA with no reliable message (an ack, a keepalive)
 *   - a DATA with one reliable message, the one we expect next, that holds one MOVE with finite directions
 * Everything else is DECLINED: it comes back in the blob and the shard handles it as it always did
 * (NetherFarm.Shard.on_datagram). When in doubt, decline.
 *
 * State, all of it the shard process's own (like `pl`, `shl`: no lock; a shard's calls come from its process only):
 *   rxt[shard]   an open-addressing table (IPv4 address, port) -> (session id, slot) of the players of the shard
 *                that were registered (rx_open); the entry goes when the player goes (p1_remove)
 *   rxs[slot]    recv_next: the next reliable number we expect, C's own while `slow` is 0
 *                last_rx_ms: when C last handled a datagram of the session (the idle scan reads it: rx_idle)
 *                slow: 1 while the reliable lane is Elixir's (the session has an inbox, out-of-order messages,
 *                a message C does not take). While it is set C declines every DATA of the session, so a
 *                session's messages reach phase 1 in the order they arrived.
 * Who owns recv_next:
 *   rx_open           slow = 1 (Elixir's Session.recv_next is the truth)
 *   rx_resume         Elixir gives its recv_next and C takes over (slow = 0): after a phase 1 emptied the
 *                     session's inbox, when nothing waits out of order
 *   a declined DATA   of a session C was handling: slow = 1, and the datagram goes back with C's recv_next
 *                     (`rn` != 0 in the blob): Elixir continues from there. The later ones carry rn = 0.
 * What a handled datagram does (what Elixir's path does for it):
 *   the ack and recv_next go to the native session under its lock, as sess_rx does (a session whose lock is
 *   not had after the same spin keeps its old values: the next datagram says them again); the MOVE is applied
 *   to the player at once (direction, move_seq, dirty: what p1_run does with the entries Elixir hands it;
 *   nothing reads them before the shard's next p1_run, and a slot that is freed and reused before it starts
 *   from p1_open's zeroes); last_rx_ms = the drain's time.
 * The session lock is the only thing shared with other threads (the pool's workers in sess_run); a worker
 * never touches rxs, rxt or pl.
 *
 *   rx_open(Slot, Shard) -> true | false       register the joined player of Slot (its address and session id
 *                                              are the native session's); false: not registered (not an IPv4
 *                                              peer, no memory, no such player): C then declines its datagrams
 *   rx_resume(Entries) -> ok                   6 bytes each: slot u16, recv_next u32 (little endian); only a
 *                                              registered slot that is slow takes it
 *   rx_idle(Shard, Cutoff) -> Slots            the shard's players (u16 each) C has not handled a datagram of
 *                                              since Cutoff (ms; unregistered ones included)
 *   rx_drain(Fd, Max, Shard, NowMs, Prof) -> {Count, Blob, Errno, Handled, HandleNs}
 *       SendNif.rx_drain's loop; Count: the datagrams read; Handled: those C took; Blob: the others, each
 *       `a, b, c, d` (the IPv4 source), `port` u16 big endian, `len` u16 little endian, `rn` u32 little
 *       endian, then the `len` bytes. HandleNs: the time spent on the datagrams, without recvmmsg (Prof 1).
 *   rx_feed(Shard, NowMs, Blob) -> {Codes, Declined}     tests: the datagrams of Blob (SendNif.rx_drain's
 *       format) through the same step; Codes: one byte per datagram (RX_* below); Declined as rx_drain's Blob
 *   rx_reset(Shard) -> ok                      forget the shard's table and slots (Shard.init: a restarted shard)
 *   rx_outcap() -> Capacity                    tests: the calling thread's output buffer
 *   rx_peek(Slot) -> {RecvNext, LastRxMs | never, Slow, Shard} | off                               (tests)
 *   rx_find(Shard, SockAddr) -> {Slot, SessionId} | nil ;  rx_tab(Shard) -> {Capacity, Count}        (tests)
 */
#include <sys/uio.h>

#define RX_MOVE 0 /* handled: one MOVE, in order */
#define RX_ACK 1  /* handled: no reliable message */
#define RXD_KIND 2  /* declined: not a DATA datagram, or shorter than its header */
#define RXD_ADDR 3  /* declined: no registered player at this address */
#define RXD_SID 4   /* declined: another session id */
#define RXD_SLOW 5  /* declined: the lane is Elixir's */
#define RXD_NREL 6  /* declined (the lane goes to Elixir): more than one reliable message */
#define RXD_SHAPE 7 /* declined (same): the reliable message is not one MOVE */
#define RXD_SEQ 8   /* declined (same): not the reliable number we expect (a duplicate, a gap) */
#define RXD_NAN 9   /* declined (same): a direction that is not finite */

typedef struct {
  int64_t last_rx_ms; /* INT64_MIN: never */
  uint64_t key;       /* its key in rxt[shard] */
  uint32_t recv_next;
  uint8_t on, slow, shard;
} rxs_t;

typedef struct {
  uint64_t key; /* 0: empty */
  uint32_t sid;
  uint16_t slot;
} rxe_t;

typedef struct {
  rxe_t *e;
  uint32_t cap, n; /* cap: 0 or a power of two, n <= cap / 2 */
} CL_ALIGN rxt_t;

static rxs_t rxs[MAX_SLOTS];
static rxt_t rxt[P1_SHARDS];

/* the address as the kernel gives it: 4 bytes and 2 bytes in network order (bit 48 keeps a key from being 0) */
static inline uint64_t rx_key(const uint8_t *ip, const uint8_t *port) {
  uint32_t a;
  uint16_t p;
  memcpy(&a, ip, 4);
  memcpy(&p, port, 2);
  return (1ull << 48) | ((uint64_t)a << 16) | p;
}

static inline uint32_t rx_hash(uint64_t k) {
  k ^= k >> 33;
  k *= 0xff51afd7ed558ccdull;
  k ^= k >> 33;
  return (uint32_t)k;
}

static rxe_t *rxt_find(const rxt_t *t, uint64_t key) {
  if (!t->n) return NULL;
  uint32_t m = t->cap - 1, i = rx_hash(key) & m;
  for (;;) {
    rxe_t *e = &t->e[i];
    if (e->key == key) return e;
    if (!e->key) return NULL;
    i = (i + 1) & m;
  }
}

/* a free place for `key` (which is not in the table) */
static inline rxe_t *rxt_place(rxe_t *e, uint32_t cap, uint64_t key) {
  uint32_t m = cap - 1, i = rx_hash(key) & m;
  while (e[i].key) i = (i + 1) & m;
  return &e[i];
}

static int rxt_grow(rxt_t *t) {
  uint32_t nc = t->cap ? t->cap * 2 : 256;
  rxe_t *ne = enif_alloc((size_t)nc * sizeof *ne);
  if (!ne) return 0;
  memset(ne, 0, (size_t)nc * sizeof *ne);
  for (uint32_t j = 0; j < t->cap; j++)
    if (t->e[j].key) *rxt_place(ne, nc, t->e[j].key) = t->e[j];
  if (t->e) enif_free(t->e);
  t->e = ne;
  t->cap = nc;
  return 1;
}

/* linear probing with backward-shift deletion: no tombstones, a probe always ends at an empty entry */
static void rxt_del(rxt_t *t, uint64_t key) {
  if (!t->n) return;
  uint32_t m = t->cap - 1, i = rx_hash(key) & m;
  while (t->e[i].key != key) {
    if (!t->e[i].key) return;
    i = (i + 1) & m;
  }
  for (uint32_t j = i;;) {
    j = (j + 1) & m;
    if (!t->e[j].key) break;
    uint32_t h = rx_hash(t->e[j].key) & m;
    /* entry j stays if its home h is cyclically in (i, j]; else it moves back into the hole at i */
    if (i <= j ? (i < h && h <= j) : (i < h || h <= j)) continue;
    t->e[i] = t->e[j];
    i = j;
  }
  t->e[i].key = 0;
  t->n--;
}

/* the player of `slot` is gone (p1_remove), or registers again */
static void rx_remove(unsigned slot) {
  rxs_t *r = &rxs[slot];
  if (!r->on) return;
  rxt_t *t = &rxt[r->shard];
  rxe_t *e = rxt_find(t, r->key);
  if (e && e->slot == slot) rxt_del(t, r->key);
  r->on = 0;
}

static void rx_clear(void) {
  for (int i = 0; i < P1_SHARDS; i++) {
    if (rxt[i].e) memset(rxt[i].e, 0, (size_t)rxt[i].cap * sizeof *rxt[i].e);
    rxt[i].n = 0;
  }
  memset(rxs, 0, sizeof rxs);
}

/* rx_reset(Shard): forget the table and the slots of one shard (a restarted shard process starts with no sessions) */
static ERL_NIF_TERM rx_reset(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned shard;
  if (!enif_get_uint(env, argv[0], &shard) || shard >= P1_SHARDS) return enif_make_badarg(env);
  rxt_t *t = &rxt[shard];
  if (t->e) memset(t->e, 0, (size_t)t->cap * sizeof *t->e);
  t->n = 0;
  for (unsigned i = 0; i < MAX_SLOTS; i++)
    if (rxs[i].on && rxs[i].shard == shard) rxs[i].on = 0;
  return enif_make_atom(env, "ok");
}

static ERL_NIF_TERM rx_open(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned slot, shard;
  if (!get_slot(env, argv[0], &slot) || !enif_get_uint(env, argv[1], &shard) || shard >= P1_SHARDS)
    return enif_make_badarg(env);
  rx_remove(slot);
  sess_t *s = &ss[slot];
  pl_t *p = &pl[slot];
  struct sockaddr_in sa;
  memcpy(&sa, s->sa, sizeof sa);
  if (!p->active || p->shard != shard || !atomic_load_explicit(&s->active, memory_order_acquire) || sa.sin_family != AF_INET)
    return enif_make_atom(env, "false");
  rxt_t *t = &rxt[shard];
  uint64_t key = rx_key(s->sa + 4, s->sa + 2);
  rxe_t *e = rxt_find(t, key);
  if (e) {
    /* the address had another player (the shard drops the old session first: only a test gets here) */
    rxs[e->slot].on = 0;
  } else {
    if ((t->n + 1) * 2 > t->cap && !rxt_grow(t)) return enif_make_atom(env, "false");
    e = rxt_place(t->e, t->cap, key);
    t->n++;
  }
  *e = (rxe_t){key, s->sid, (uint16_t)slot};
  rxs[slot] = (rxs_t){INT64_MIN, key, 0, 1, 1, (uint8_t)shard};
  return enif_make_atom(env, "true");
}

static ERL_NIF_TERM rx_resume(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  ErlNifBinary e;
  if (!enif_inspect_binary(env, argv[0], &e) || e.size % 6) return enif_make_badarg(env);
  _Static_assert(MAX_SLOTS == 65536, "rx_resume indexes rxs[] with a u16 slot, unchecked");
  for (size_t i = 0; i < e.size; i += 6) {
    uint16_t slot;
    uint32_t rn;
    memcpy(&slot, e.data + i, 2);
    memcpy(&rn, e.data + i + 2, 4);
    rxs_t *r = &rxs[slot];
    if (!r->on || !r->slow || rn == 0) continue;
    r->recv_next = rn;
    r->slow = 0;
  }
  return enif_make_atom(env, "ok");
}

static ERL_NIF_TERM rx_idle(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned shard;
  ErlNifSInt64 cutoff;
  if (!enif_get_uint(env, argv[0], &shard) || shard >= P1_SHARDS || !enif_get_int64(env, argv[1], &cutoff))
    return enif_make_badarg(env);
  uint32_t n = shc[shard].n, k = 0;
  const uint16_t *list = shl[shard];
  for (uint32_t i = 0; i < n; i++) {
    const rxs_t *r = &rxs[list[i]];
    if (!r->on || r->last_rx_ms < cutoff) k++;
  }
  ERL_NIF_TERM out;
  uint8_t *w = enif_make_new_binary(env, (size_t)k * 2, &out);
  for (uint32_t i = 0; i < n && k > 0; i++) {
    const rxs_t *r = &rxs[list[i]];
    if (!r->on || r->last_rx_ms < cutoff) {
      memcpy(w, &list[i], 2);
      w += 2;
      k--;
    }
  }
  return out;
}

/*
 * One datagram of `shard` from the address (ip, port: network order, as recvmmsg gave them). RX_MOVE or RX_ACK:
 * handled. Else declined; `*rn` is then C's recv_next if this datagram gave the lane to Elixir, else 0.
 * The byte offsets are NetherFarm.Wire.parse_hot's: kind 5, session u32 @1, ack u32 @5, tick @9, rel_next @13,
 * seg @17, nseg @18, nrel u16 @19; then the reliable entry: seq u32 @21, len u16 @25 (15), and its one frame:
 * len u16 @27 (13), op @29 (0x02), move_seq u32 @30, dx f32 @34, dy f32 @38 (42 bytes; an unreliable tail is
 * ignored, as there).
 */
static int rx_one(unsigned shard, int64_t now, const uint8_t *ip, const uint8_t *port, const uint8_t *d, size_t len,
                  uint32_t *rn) {
  *rn = 0;
  if (len < HDR || d[0] != 5) return RXD_KIND;
  rxe_t *e = rxt_find(&rxt[shard], rx_key(ip, port));
  if (!e) return RXD_ADDR;
  if (e->sid != q_u32(d + 1)) return RXD_SID;
  unsigned slot = e->slot;
  rxs_t *r = &rxs[slot];
  if (r->slow) return RXD_SLOW;
  unsigned nrel = d[19] | (unsigned)d[20] << 8;
  uint32_t mseq = 0;
  float dx = 0.0f, dy = 0.0f;
  if (nrel != 0) {
    int why = 0;
    if (nrel != 1) {
      why = RXD_NREL;
    } else if (len < 42 || d[25] != 15 || d[26] != 0 || d[27] != 13 || d[28] != 0 || d[29] != 0x02) {
      why = RXD_SHAPE;
    } else if (q_u32(d + 21) != r->recv_next || r->recv_next == UINT32_MAX) {
      why = RXD_SEQ;
    } else {
      mseq = q_u32(d + 30);
      memcpy(&dx, d + 34, 4);
      memcpy(&dy, d + 38, 4);
      if (!isfinite(dx) || !isfinite(dy)) why = RXD_NAN;
    }
    if (why) {
      r->slow = 1;
      *rn = r->recv_next;
      return why;
    }
    r->recv_next++;
    pl_t *p = &pl[slot];
    if (p->active && p->shard == shard) p1_move(p, mseq, dx, dy);
  }
  r->last_rx_ms = now;
  sess_t *s = &ss[slot];
  if (atomic_load_explicit(&s->active, memory_order_acquire) && s_spin(s)) {
    q_ack(s, q_u32(d + 5));
    s->recv_next = r->recv_next;
    s_unlock(s);
  }
  return nrel ? RX_MOVE : RX_ACK;
}

/* NF_RXPF=0 turns the pipeline of rx_drain and rx_feed off. A datagram's step is a chain of misses (the address table's
 * bucket, then the slot the entry names: rxs, the session, the player); the chain is started for the datagrams ahead,
 * the bucket RXPF_A ahead and the slot's lines RXPF_B ahead. Hints only: no result changes. Only the shard's own process
 * changes its table, and it is the one in this call. */
#define RXPF_A 8
#define RXPF_B 4

static inline void rx_pf1(unsigned shard, const uint8_t *ip, const uint8_t *port) {
  const rxt_t *t = &rxt[shard];
  if (!t->n) return;
  __builtin_prefetch(&t->e[rx_hash(rx_key(ip, port)) & (t->cap - 1)], 0, 3);
}

static inline void rx_pf2(unsigned shard, const uint8_t *ip, const uint8_t *port) {
  const rxe_t *e = rxt_find(&rxt[shard], rx_key(ip, port));
  if (!e) return;
  __builtin_prefetch(&rxs[e->slot], 1, 3);
  __builtin_prefetch(&ss[e->slot], 1, 3);
  __builtin_prefetch(&pl[e->slot], 1, 3);
}

/* a growing byte buffer of the calling thread (the declined datagrams of one call) */
typedef struct {
  uint8_t *p;
  size_t len, cap;
} rxbuf;

static __thread rxbuf rx_out;
static __thread uint8_t *rx_slots;

/* room for `need` more bytes; 0 when out of memory */
static int rx_room(rxbuf *b, size_t need) {
  if (b->len + need <= b->cap) return 1;
  size_t nc = b->cap ? b->cap : 64 * 1024;
  while (nc < b->len + need) nc *= 2;
  uint8_t *np = realloc(b->p, nc);
  if (!np) return 0;
  b->p = np;
  b->cap = nc;
  return 1;
}

/* a big buffer (one drain of many large declined datagrams) is not kept for the thread's life */
static void rx_shrink(rxbuf *b) {
  if (b->cap > 1024 * 1024) {
    free(b->p);
    b->p = NULL;
    b->cap = b->len = 0;
  }
}

/* a declined datagram into the blob (rx_room(b, 12 + len) said yes) */
static void rx_decline(rxbuf *b, const uint8_t *ip, const uint8_t *port, const uint8_t *d, size_t len, uint32_t rn) {
  uint8_t *w = b->p + b->len;
  memcpy(w, ip, 4);
  memcpy(w + 4, port, 2);
  w[6] = (uint8_t)len;
  w[7] = (uint8_t)(len >> 8);
  memcpy(w + 8, &rn, 4);
  if (len) memcpy(w + 12, d, len);
  b->len += 12 + len;
}

#define RXC_SLOT 2048
#define RXC_VLEN 64
static ERL_NIF_TERM rx_drain(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  int fd, prof;
  unsigned max, shard;
  ErlNifSInt64 now;
  if (!enif_get_int(env, argv[0], &fd) || !enif_get_uint(env, argv[1], &max) || max < 1 || max > 65536 ||
      !enif_get_uint(env, argv[2], &shard) || shard >= P1_SHARDS || !enif_get_int64(env, argv[3], &now) ||
      !enif_get_int(env, argv[4], &prof))
    return enif_make_badarg(env);
  if (!rx_slots && !(rx_slots = malloc((size_t)RXC_VLEN * RXC_SLOT))) return enif_make_badarg(env);
  struct mmsghdr msgs[RXC_VLEN];
  struct iovec iov[RXC_VLEN];
  struct sockaddr_in addrs[RXC_VLEN];
  rxbuf *out = &rx_out;
  out->len = 0;
  unsigned count = 0, handled = 0;
  uint64_t ns = 0;
  int err = 0;
  while (count < max && !err) {
    unsigned want = max - count < RXC_VLEN ? max - count : RXC_VLEN;
    for (unsigned i = 0; i < want; i++) {
      iov[i].iov_base = rx_slots + (size_t)i * RXC_SLOT;
      iov[i].iov_len = RXC_SLOT;
      msgs[i].msg_hdr = (struct msghdr){.msg_name = &addrs[i], .msg_namelen = sizeof addrs[i], .msg_iov = &iov[i], .msg_iovlen = 1};
      msgs[i].msg_len = 0;
    }
    int n = recvmmsg(fd, msgs, want, MSG_DONTWAIT, NULL);
    if (n < 0) {
      if (errno == EINTR) continue;
      if (errno != EAGAIN && errno != EWOULDBLOCK) err = errno;
      break;
    }
    if (n == 0) break;
    uint64_t t0 = prof ? now_ns() : 0;
#define RXPF_ADDR(k) (const uint8_t *)&addrs[k].sin_addr.s_addr, (const uint8_t *)&addrs[k].sin_port
    if (rxpf_on) {
      for (int i = 0; i < RXPF_A && i < n; i++) rx_pf1(shard, RXPF_ADDR(i));
      for (int i = 0; i < RXPF_B && i < n; i++) rx_pf2(shard, RXPF_ADDR(i));
    }
    for (int i = 0; i < n; i++) {
      if (rxpf_on) {
        if (i + RXPF_A < n) rx_pf1(shard, RXPF_ADDR(i + RXPF_A));
        if (i + RXPF_B < n) rx_pf2(shard, RXPF_ADDR(i + RXPF_B));
      }
      if (msgs[i].msg_hdr.msg_namelen < sizeof(struct sockaddr_in) || addrs[i].sin_family != AF_INET) continue;
      size_t len = msgs[i].msg_len < RXC_SLOT ? msgs[i].msg_len : RXC_SLOT;
      const uint8_t *d = rx_slots + (size_t)i * RXC_SLOT;
      const uint8_t *ip = (const uint8_t *)&addrs[i].sin_addr.s_addr, *port = (const uint8_t *)&addrs[i].sin_port;
      uint32_t rn;
      /* the blob's room first: without it the datagram is lost before it changed anything, as if the network had */
      if (!rx_room(out, 12 + len)) {
        err = ENOMEM;
        break;
      }
      count++;
      if (rx_one(shard, now, ip, port, d, len, &rn) <= RX_ACK) handled++;
      else rx_decline(out, ip, port, d, len, rn);
    }
#undef RXPF_ADDR
    if (prof) ns += now_ns() - t0;
    if ((unsigned)n < want) break; /* a short batch: the queue is empty */
  }
  ERL_NIF_TERM blob;
  uint8_t *w = enif_make_new_binary(env, out->len, &blob);
  if (out->len) memcpy(w, out->p, out->len);
  rx_shrink(out);
  return enif_make_tuple5(env, enif_make_uint(env, count), blob, enif_make_int(env, err), enif_make_uint(env, handled),
                          enif_make_uint64(env, ns));
}

/* rx_feed(Shard, NowMs, Blob): rx_drain's step on datagrams given in SendNif.rx_drain's format (tests) */
static ERL_NIF_TERM rx_feed(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned shard;
  ErlNifSInt64 now;
  ErlNifBinary in;
  if (!enif_get_uint(env, argv[0], &shard) || shard >= P1_SHARDS || !enif_get_int64(env, argv[1], &now) ||
      !enif_inspect_binary(env, argv[2], &in))
    return enif_make_badarg(env);
  size_t n = 0;
  for (size_t off = 0; off < in.size; n++) {
    if (off + 8 > in.size) return enif_make_badarg(env);
    off += 8 + (in.data[off + 6] | (size_t)in.data[off + 7] << 8);
    if (off > in.size) return enif_make_badarg(env);
  }
  rxbuf *out = &rx_out;
  out->len = 0;
  ERL_NIF_TERM codes, blob;
  uint8_t *c = enif_make_new_binary(env, n, &codes);
  size_t *offs = rxpf_on && n > 0 ? malloc(n * sizeof *offs) : NULL;
  if (offs)
    for (size_t off = 0, i = 0; i < n; i++) {
      offs[i] = off;
      off += 8 + (in.data[off + 6] | (size_t)in.data[off + 7] << 8);
    }
  if (offs) {
    for (size_t i = 0; i < RXPF_A && i < n; i++) rx_pf1(shard, in.data + offs[i], in.data + offs[i] + 4);
    for (size_t i = 0; i < RXPF_B && i < n; i++) rx_pf2(shard, in.data + offs[i], in.data + offs[i] + 4);
  }
  for (size_t off = 0, i = 0; i < n; i++) {
    const uint8_t *e = in.data + off;
    size_t len = e[6] | (size_t)e[7] << 8;
    uint32_t rn;
    if (offs) {
      if (i + RXPF_A < n) rx_pf1(shard, in.data + offs[i + RXPF_A], in.data + offs[i + RXPF_A] + 4);
      if (i + RXPF_B < n) rx_pf2(shard, in.data + offs[i + RXPF_B], in.data + offs[i + RXPF_B] + 4);
    }
    if (!rx_room(out, 12 + len)) {
      free(offs);
      return enif_make_badarg(env);
    }
    int code = rx_one(shard, now, e, e + 4, e + 8, len, &rn);
    c[i] = (uint8_t)code;
    if (code > RX_ACK) rx_decline(out, e, e + 4, e + 8, len, rn);
    off += 8 + len;
  }
  free(offs);
  uint8_t *w = enif_make_new_binary(env, out->len, &blob);
  if (out->len) memcpy(w, out->p, out->len);
  return enif_make_tuple2(env, codes, blob);
}

static ERL_NIF_TERM rx_peek(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned slot;
  if (!get_slot(env, argv[0], &slot)) return enif_make_badarg(env);
  const rxs_t *r = &rxs[slot];
  if (!r->on) return enif_make_atom(env, "off");
  return enif_make_tuple4(env, enif_make_uint(env, r->recv_next),
                          r->last_rx_ms == INT64_MIN ? enif_make_atom(env, "never") : enif_make_int64(env, r->last_rx_ms),
                          enif_make_atom(env, r->slow ? "true" : "false"), enif_make_uint(env, r->shard));
}

static ERL_NIF_TERM rx_find(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned shard;
  ErlNifBinary sa;
  if (!enif_get_uint(env, argv[0], &shard) || shard >= P1_SHARDS || !enif_inspect_binary(env, argv[1], &sa) || sa.size != 16)
    return enif_make_badarg(env);
  const rxe_t *e = rxt_find(&rxt[shard], rx_key(sa.data + 4, sa.data + 2));
  if (!e) return enif_make_atom(env, "nil");
  return enif_make_tuple2(env, enif_make_uint(env, e->slot), enif_make_uint(env, e->sid));
}

static ERL_NIF_TERM rx_tab(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned shard;
  if (!enif_get_uint(env, argv[0], &shard) || shard >= P1_SHARDS) return enif_make_badarg(env);
  return enif_make_tuple2(env, enif_make_uint(env, rxt[shard].cap), enif_make_uint(env, rxt[shard].n));
}

/* rx_outcap() -> Capacity: the calling thread's output buffer (tests: it is freed after a big drain) */
static ERL_NIF_TERM rx_outcap(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  (void)argv;
  return enif_make_uint64(env, rx_out.cap);
}

#define RX_FUNCS                                                                                                  \
  {"rx_reset", 1, rx_reset, 0}, {"rx_open", 2, rx_open, 0}, {"rx_resume", 1, rx_resume, 0}, {"rx_idle", 2, rx_idle, 0}, {"rx_drain", 5, rx_drain, 0}, \
      {"rx_feed", 3, rx_feed, 0}, {"rx_peek", 1, rx_peek, 0}, {"rx_find", 2, rx_find, 0}, {"rx_tab", 1, rx_tab, 0}, {"rx_outcap", 0, rx_outcap, 0}
