/*
 * The send path's pack and sendto (NetherFarm.Wire.pack_tick_spans, the Elixir reference): one
 * call per viewer per tick builds its datagrams in a scratch buffer and sends each with sendto(2)
 * on the shard socket's file descriptor. No Erlang binary is made per datagram. No state is kept
 * between calls.
 *
 *   send(Fd, SockAddr, Session, Ack, Tick, RelNext, Rels, Spans, TickEnd) -> {N, Dropped, Errno}
 *   pack(Session, Ack, Tick, RelNext, Rels, Spans, TickEnd) -> [binary]     (tests, and a bench)
 *
 *   Fd        the socket's fd (:socket.getopt(sock, {:otp, :fd})); non-blocking, shared with the
 *             Erlang socket that reads from it
 *   SockAddr  the viewer's struct sockaddr_in as a 16-byte binary, built once at join
 *   Rels      [{Seq, Body}]   Spans  [{Count, Bin}], Bin holding exactly Count 13-byte STATE records
 *             (any other size is badarg: the reference would emit a frame whose length field lies)
 *             Header integers wrap to 32 bits for any sign, like the reference; others are badarg
 *   TickEnd   the whole TICK_END frame
 *   N         datagrams built; Dropped  those the kernel refused because its buffer was full
 *             (EAGAIN, ENOBUFS): not retried; Errno  the last other sendto error, or 0
 *
 * The batch API (the pool's path) sends a chunk of viewers with one sendmmsg:
 *
 *   batch_new(ArenaBytes) -> Batch                       scratch (arena, mmsghdr, iovec, cmsg) allocated once
 *   batch_add(Batch, Fd, SockAddr, Session, Ack, Tick, RelNext, Rels, Spans, TickEnd) -> ok
 *   batch_flush(Batch) -> {Dgrams, Dropped, Errno, Calls, Msgs}
 *   gso_enabled() -> bool          set_gso(bool) -> bool    (the previous value)
 *   vlen() -> N                    set_vlen(N) -> previous  (messages per sendmmsg; env NF_VLEN at load, 1..1024)
 *   mtu_discover(Fd, Value) -> {ok, Read} | {error, Errno}   (IP_MTU_DISCOVER; Value -1 only reads)
 *   rx_drain(Fd, Max) -> {Count, Blob, Errno}   (recvmmsg(MSG_DONTWAIT) until EAGAIN or Max datagrams; see there)
 *
 * batch_add packs the viewer's datagrams (the reference's bytes, see below) straight into the arena
 * and lays them out as messages: with UDP GSO, the datagrams of the most common size go in one
 * message (UDP_SEGMENT = that size) of at most 64 segments / 65,507 bytes, with one shorter datagram
 * (the last, with TICK_END) as its last segment; every other datagram is a plain message. Order inside
 * a tick is free (the client reassembles by seg/nseg), the seg numbers in the headers are untouched.
 * The batch is flushed when its scratch is full, when the fd changes, and by batch_flush. A kernel that
 * refuses UDP_SEGMENT (EIO, EINVAL, ENOPROTOOPT, EOPNOTSUPP) turns GSO off for good and the rest of
 * the batch goes out one sendto per datagram; env NF_GSO=0 (read at load) starts with GSO off.
 * One process at a time may use a Batch.
 *
 * The layout is the reference's, byte for byte: header (21 bytes), the reliable entries, the
 * STATE frames (a datagram fills up at 1,400 bytes), TICK_END last. The header carries the number
 * of datagrams, so the packer runs twice over the same inputs: a dry run counts, the real run
 * builds and emits.
 */
#include "batch_core.h"

#if !defined(__BYTE_ORDER__) || __BYTE_ORDER__ != __ORDER_LITTLE_ENDIAN__
#error "send_nif writes little-endian fields with plain stores"
#endif


static ErlNifResourceType *batch_type;

typedef struct {
  ErlNifEnv *env;
  /* inputs */
  uint32_t session, ack, tick, rel_next;
  ERL_NIF_TERM rels, spans;
  ErlNifBinary tick_end;
  /* mode */
  int dry;
  int fd;
  const struct sockaddr *addr;
  socklen_t addrlen;
  ERL_NIF_TERM out; /* pack mode: the list of binaries, reversed */
  int collect;
  batch_t *b; /* batch mode: datagrams are packed back to back into the arena */
  size_t total; /* dry run: the sum of the datagram sizes */
  /* the datagram under construction */
  uint8_t *buf;
  size_t size;
  unsigned nrel;
  unsigned seg; /* index of the current datagram */
  unsigned nseg;
  size_t max_size; /* dry run: the biggest datagram */
  /* results */
  unsigned dropped;
  int errno_other;
  int bad;
} pk;

static void open_dgram(pk *p) {
  p->size = HDR;
  p->nrel = 0;
}

static void close_dgram(pk *p) {
  if (p->dry) {
    if (p->size > p->max_size) p->max_size = p->size;
    p->total += p->size;
  } else {
    uint8_t *h = p->buf;
    h[0] = 5;
    memcpy(h + 1, &p->session, 4);
    memcpy(h + 5, &p->ack, 4);
    memcpy(h + 9, &p->tick, 4);
    memcpy(h + 13, &p->rel_next, 4);
    h[17] = (uint8_t)p->seg;
    h[18] = (uint8_t)p->nseg;
    uint16_t nrel = (uint16_t)p->nrel;
    memcpy(h + 19, &nrel, 2);
    if (p->b) {
      p->b->dgp[p->seg] = h;
      p->b->dgl[p->seg] = (uint32_t)p->size;
      p->buf += p->size;
    } else if (p->collect) {
      ERL_NIF_TERM bin;
      memcpy(enif_make_new_binary(p->env, p->size, &bin), h, p->size);
      p->out = enif_make_list_cell(p->env, bin, p->out);
    } else if (sendto(p->fd, h, p->size, MSG_DONTWAIT, p->addr, p->addrlen) < 0) {
      if (errno == EAGAIN || errno == EWOULDBLOCK || errno == ENOBUFS) p->dropped++;
      else p->errno_other = errno;
    }
  }
  p->seg++;
  open_dgram(p);
}

/* an integer of either sign, wrapped to 32 bits like the reference's `::32-little` */
static int get_u32(ErlNifEnv *env, ERL_NIF_TERM t, uint32_t *out) {
  ErlNifUInt64 u;
  ErlNifSInt64 i;
  if (enif_get_uint64(env, t, &u)) *out = (uint32_t)u;
  else if (enif_get_int64(env, t, &i)) *out = (uint32_t)i;
  else return 0;
  return 1;
}

/* one pass over the inputs; in the dry run it only counts the datagrams */
static int pack_run(pk *p) {
  ErlNifEnv *env = p->env;
  ERL_NIF_TERM list, head;
  p->seg = 0;
  p->out = enif_make_list(env, 0);
  open_dgram(p);

  list = p->rels;
  while (enif_get_list_cell(env, list, &head, &list)) {
    const ERL_NIF_TERM *t;
    int arity;
    ErlNifBinary body;
    uint32_t sq;
    if (!enif_get_tuple(env, head, &arity, &t) || arity != 2 || !get_u32(env, t[0], &sq) ||
        !enif_inspect_binary(env, t[1], &body))
      return 0;
    size_t need = REL_HDR + body.size;
    if (p->size + need > DGRAM_MAX && p->nrel > 0) close_dgram(p);
    if (!p->dry) {
      uint16_t len = (uint16_t)body.size;
      memcpy(p->buf + p->size, &sq, 4);
      memcpy(p->buf + p->size + 4, &len, 2);
      memcpy(p->buf + p->size + REL_HDR, body.data, body.size);
    }
    p->nrel++;
    p->size += need;
  }
  if (!enif_is_empty_list(env, list)) return 0;

  /* the STATE spans: a datagram takes as many whole records as fit after a 9-byte frame header */
  list = p->spans;
  size_t done = 0; /* records of the head span already taken */
  int have = enif_get_list_cell(env, list, &head, &list);
  while (have) {
    /* C and Elixir both truncate the division toward zero */
    long fit = ((long)DGRAM_MAX - (long)p->size - FRAME_HDR) / REC;
    if (fit <= 0) {
      close_dgram(p);
      continue;
    }
    size_t frame_at = p->size;
    size_t k = 0;
    p->size += FRAME_HDR;
    while (have && (long)k < fit) {
      const ERL_NIF_TERM *t;
      int arity;
      unsigned n;
      ErlNifBinary bin;
      if (!enif_get_tuple(env, head, &arity, &t) || arity != 2 || !enif_get_uint(env, t[0], &n) ||
          !enif_inspect_binary(env, t[1], &bin) || (size_t)n * REC != bin.size)
        return 0;
      size_t left = n - done, room = (size_t)fit - k;
      size_t take = left <= room ? left : room;
      if (!p->dry) memcpy(p->buf + p->size, bin.data + done * REC, take * REC);
      p->size += take * REC;
      k += take;
      if (take == left) {
        done = 0;
        have = enif_get_list_cell(env, list, &head, &list);
      } else {
        done += take;
      }
    }
    if (!p->dry) {
      uint16_t len = (uint16_t)(1 + 4 + 2 + REC * k), kk = (uint16_t)k;
      uint8_t *f = p->buf + frame_at;
      memcpy(f, &len, 2);
      f[2] = 0x82;
      memcpy(f + 3, &p->tick, 4);
      memcpy(f + 7, &kk, 2);
    }
  }

  if (!enif_is_empty_list(env, list)) return 0; /* an improper tail, or Spans not a list */

  /* TICK_END last, in a datagram of its own when it does not fit */
  if (p->size + p->tick_end.size > DGRAM_MAX) close_dgram(p);
  if (!p->dry) memcpy(p->buf + p->size, p->tick_end.data, p->tick_end.size);
  p->size += p->tick_end.size;
  close_dgram(p); /* the last one; its successor is never emitted */
  return 1;
}

static int pack_all(pk *p, ERL_NIF_TERM argv_rels, ERL_NIF_TERM argv_spans) {
  p->rels = argv_rels;
  p->spans = argv_spans;
  p->dry = 1;
  p->max_size = HDR;
  p->nseg = 0;
  if (!pack_run(p)) return 0;
  p->nseg = p->seg;
  /* the biggest datagram: a lone oversized reliable message or TICK_END can pass 1,400 */
  uint8_t stack[STACK_BUF];
  uint8_t *heap = NULL;
  p->buf = stack;
  if (p->max_size > STACK_BUF) {
    heap = enif_alloc(p->max_size);
    if (!heap) return 0;
    p->buf = heap;
  }
  p->dry = 0;
  int ok = pack_run(p);
  if (heap) enif_free(heap);
  return ok;
}

static int common(ErlNifEnv *env, const ERL_NIF_TERM *a, pk *p) {
  /* a: Session, Ack, Tick, RelNext, Rels, Spans, TickEnd */
  memset(p, 0, sizeof *p);
  p->env = env;
  return get_u32(env, a[0], &p->session) && get_u32(env, a[1], &p->ack) && get_u32(env, a[2], &p->tick) &&
         get_u32(env, a[3], &p->rel_next) && enif_inspect_binary(env, a[6], &p->tick_end);
}

static ERL_NIF_TERM nif_send(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  int fd;
  ErlNifBinary addr;
  pk p;
  if (!enif_get_int(env, argv[0], &fd) || !enif_inspect_binary(env, argv[1], &addr) ||
      addr.size < sizeof(struct sockaddr_in) || !common(env, argv + 2, &p))
    return enif_make_badarg(env);
  p.fd = fd;
  p.addr = (const struct sockaddr *)addr.data;
  p.addrlen = (socklen_t)addr.size;
  if (!pack_all(&p, argv[6], argv[7])) return enif_make_badarg(env);
  return enif_make_tuple3(env, enif_make_uint(env, p.seg), enif_make_uint(env, p.dropped),
                          enif_make_int(env, p.errno_other));
}

static ERL_NIF_TERM nif_pack(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  pk p;
  if (!common(env, argv, &p)) return enif_make_badarg(env);
  p.collect = 1;
  if (!pack_all(&p, argv[4], argv[5])) return enif_make_badarg(env);
  ERL_NIF_TERM rev;
  enif_make_reverse_list(env, p.out, &rev);
  return rev;
}

/* ------------------------------------------------------------------ the batch */

static void batch_dtor(ErlNifEnv *env, void *obj) {
  (void)env;
  bc_free_arrays((batch_t *)obj);
}

static ERL_NIF_TERM nif_batch_new(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned long acap;
  if (!enif_get_ulong(env, argv[0], &acap) || acap < 65536) return enif_make_badarg(env);
  batch_t *b = enif_alloc_resource(batch_type, sizeof *b);
  if (!b) return enif_make_badarg(env);
  memset(b, 0, sizeof *b);
  b->fd = -1;
  if (!bc_alloc(b, acap, DEFAULT_CAP)) {
    enif_release_resource(b);
    return enif_make_badarg(env);
  }
  ERL_NIF_TERM t = enif_make_resource(env, b);
  enif_release_resource(b);
  return t;
}

static ERL_NIF_TERM nif_batch_add(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  batch_t *b;
  int fd;
  ErlNifBinary addr;
  pk p;
  if (!enif_get_resource(env, argv[0], batch_type, (void **)&b) || !enif_get_int(env, argv[1], &fd) ||
      !enif_inspect_binary(env, argv[2], &addr) || addr.size < sizeof(struct sockaddr_in) || addr.size > ADDR_MAX ||
      !common(env, argv + 3, &p))
    return enif_make_badarg(env);
  p.rels = argv[7];
  p.spans = argv[8];
  p.dry = 1;
  p.max_size = HDR;
  p.nseg = 0;
  p.b = b;
  if (!pack_run(&p)) return enif_make_badarg(env);
  unsigned n = p.seg;
  size_t total = p.total;

  if (!bc_prepare(b, fd, n, total)) return enif_make_badarg(env);
  p.nseg = n;
  p.dry = 0;
  p.buf = b->arena + b->aused;
  if (!pack_run(&p)) return enif_make_badarg(env);
  bc_commit(b, n, total);
  bc_plan(b, n, addr.data, (socklen_t)addr.size);
  return enif_make_atom(env, "ok");
}

static ERL_NIF_TERM nif_batch_flush(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  batch_t *b;
  if (!enif_get_resource(env, argv[0], batch_type, (void **)&b)) return enif_make_badarg(env);
  if (b->mn > 0) bc_flush(b);
  ERL_NIF_TERM r = enif_make_tuple5(env, enif_make_ulong(env, b->dgrams), enif_make_ulong(env, b->dropped),
                                    enif_make_int(env, b->errno_other), enif_make_ulong(env, b->calls),
                                    enif_make_ulong(env, b->msgs));
  b->dgrams = b->dropped = b->calls = b->msgs = 0;
  b->errno_other = 0;
  return r;
}

static ERL_NIF_TERM nif_gso_enabled(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  (void)argv;
  return enif_make_atom(env, atomic_load_explicit(&gso_on, memory_order_relaxed) ? "true" : "false");
}

static ERL_NIF_TERM nif_set_gso(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  char buf[8];
  if (!enif_get_atom(env, argv[0], buf, sizeof buf, ERL_NIF_LATIN1)) return enif_make_badarg(env);
  int on = strcmp(buf, "true") == 0;
  if (!on && strcmp(buf, "false") != 0) return enif_make_badarg(env);
  int was = atomic_exchange(&gso_on, on);
  return enif_make_atom(env, was ? "true" : "false");
}

static int load(ErlNifEnv *env, void **priv, ERL_NIF_TERM info) {
  (void)priv;
  (void)info;
  batch_type = enif_open_resource_type(env, NULL, "nf_send_batch", batch_dtor, ERL_NIF_RT_CREATE, NULL);
  if (!batch_type) return 1;
  const char *v = getenv("NF_GSO");
  if (v && (strcmp(v, "0") == 0 || strcmp(v, "off") == 0 || strcmp(v, "false") == 0 || strcmp(v, "no") == 0))
    atomic_store(&gso_on, 0);
  bc_load_env();
  return 0;
}

/* set_vlen(N) -> previous  (tests; the boot value comes from env NF_VLEN at load)
   vlen() -> N               messages per sendmmsg call */
static ERL_NIF_TERM nif_set_vlen(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned n;
  if (!enif_get_uint(env, argv[0], &n) || n < 1 || n > SENDMMSG_VLEN) return enif_make_badarg(env);
  return enif_make_uint(env, atomic_exchange(&bc_vlen, n));
}

static ERL_NIF_TERM nif_vlen(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  (void)argv;
  return enif_make_uint(env, atomic_load_explicit(&bc_vlen, memory_order_relaxed));
}

/* mtu_discover(Fd, Value) -> {ok, Read} | {error, Errno}
   Sets IP_MTU_DISCOVER on the socket (Value 0..3; IP_PMTUDISC_DO is 2: DF set, no hashed IP id), or only reads it
   for Value -1. Read is what getsockopt returns afterwards. */
static ERL_NIF_TERM nif_mtu_discover(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  int fd, val;
  if (!enif_get_int(env, argv[0], &fd) || !enif_get_int(env, argv[1], &val) || val < -1 || val > 5)
    return enif_make_badarg(env);
  if (val >= 0 && setsockopt(fd, IPPROTO_IP, IP_MTU_DISCOVER, &val, sizeof val) < 0)
    return enif_make_tuple2(env, enif_make_atom(env, "error"), enif_make_int(env, errno));
  int got = -1;
  socklen_t len = sizeof got;
  if (getsockopt(fd, IPPROTO_IP, IP_MTU_DISCOVER, &got, &len) < 0)
    return enif_make_tuple2(env, enif_make_atom(env, "error"), enif_make_int(env, errno));
  return enif_make_tuple2(env, enif_make_atom(env, "ok"), enif_make_int(env, got));
}

/* rx_drain(Fd, Max) -> {Count, Blob, Errno}
   Reads up to Max (1..65536) datagrams that are waiting on the non-blocking socket `Fd`, 64 per recvmmsg(2),
   and returns them as one binary: per datagram `a, b, c, d` (the IPv4 source), `port` u16 big endian, `len` u16
   little endian, then the `len` bytes. A datagram longer than RX_SLOT (2,048 bytes) is cut to that. Other
   address families are skipped. Count is the number of datagrams in Blob. Errno is 0 when the queue was empty
   (EAGAIN) or Max was reached, else the errno that stopped the loop (what was read is still returned). */
#define RX_SLOT 2048
#define RX_VLEN 64
static ERL_NIF_TERM nif_rx_drain(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  int fd;
  unsigned max;
  if (!enif_get_int(env, argv[0], &fd) || !enif_get_uint(env, argv[1], &max) || max < 1 || max > 65536)
    return enif_make_badarg(env);
  struct mmsghdr msgs[RX_VLEN];
  struct iovec iov[RX_VLEN];
  struct sockaddr_in addrs[RX_VLEN];
  uint8_t *slots = malloc((size_t)RX_VLEN * RX_SLOT);
  size_t cap = 64 * 1024, used = 0;
  uint8_t *out = malloc(cap);
  if (!slots || !out) {
    free(slots);
    free(out);
    return enif_make_badarg(env);
  }
  unsigned count = 0;
  int err = 0;
  while (count < max) {
    unsigned want = max - count < RX_VLEN ? max - count : RX_VLEN;
    for (unsigned i = 0; i < want; i++) {
      iov[i].iov_base = slots + (size_t)i * RX_SLOT;
      iov[i].iov_len = RX_SLOT;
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
    for (int i = 0; i < n; i++) {
      if (msgs[i].msg_hdr.msg_namelen < sizeof(struct sockaddr_in) || addrs[i].sin_family != AF_INET) continue;
      size_t len = msgs[i].msg_len < RX_SLOT ? msgs[i].msg_len : RX_SLOT;
      if (used + 8 + len > cap) {
        while (used + 8 + len > cap) cap *= 2;
        uint8_t *o2 = realloc(out, cap);
        if (!o2) {
          err = ENOMEM;
          goto done;
        }
        out = o2;
      }
      memcpy(out + used, &addrs[i].sin_addr.s_addr, 4);
      memcpy(out + used + 4, &addrs[i].sin_port, 2); /* network order already */
      out[used + 6] = (uint8_t)len;
      out[used + 7] = (uint8_t)(len >> 8);
      memcpy(out + used + 8, slots + (size_t)i * RX_SLOT, len);
      used += 8 + len;
      count++;
    }
    if ((unsigned)n < want) break; /* a short batch: the queue is empty */
  }
done:;
  ERL_NIF_TERM blob;
  memcpy(enif_make_new_binary(env, used, &blob), out, used);
  free(out);
  free(slots);
  return enif_make_tuple3(env, enif_make_uint(env, count), blob, enif_make_int(env, err));
}

static ErlNifFunc funcs[] = {{"send", 9, nif_send, 0},
                             {"pack", 7, nif_pack, 0},
                             {"batch_new", 1, nif_batch_new, 0},
                             {"batch_add", 10, nif_batch_add, 0},
                             {"batch_flush", 1, nif_batch_flush, 0},
                             {"gso_enabled", 0, nif_gso_enabled, 0},
                             {"set_gso", 1, nif_set_gso, 0},
                             {"set_vlen", 1, nif_set_vlen, 0},
                             {"vlen", 0, nif_vlen, 0},
                             {"mtu_discover", 2, nif_mtu_discover, 0},
                             {"rx_drain", 2, nif_rx_drain, 0}};

ERL_NIF_INIT(Elixir.NetherFarm.SendNif, funcs, load, NULL, NULL, NULL)
