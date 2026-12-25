/*
 * Sessions in native memory: the whole of phase 2 for a chunk of viewers in one call.
 *
 * Included by view_nif.c (it needs the view's slots, tables and scan: `vsa`, `tab`, `do_survey`...),
 * so the functions below are in the same shared object, module NetherFarm.ViewNif, `sess_*`.
 *
 * What lives here, by player slot (the one `slot_alloc` gave), flat in `ss[]`:
 *   the peer's sockaddr, the session id, `recv_next` (the ack we send), `next_seq`, the player's
 *   move_seq and layer (for TICK_END), the queue of unacked reliable bodies (a byte buffer per
 *   session: seq, sent tick, length, body), the events waiting to be sent (whole frames).
 *
 * Who writes what (phase 1 and phase 2 never overlap: the coordinator runs them as barriers):
 *   the shard process (one per session, between and during the barriers):
 *     sess_open at join, sess_close at drop, sess_rx for every DATA datagram (ack + recv_next),
 *     sess_events and sess_ctl at the end of its phase 1
 *   a pool worker, in phase 2: sess_run (view, bodies queued, due, pack, send) for its chunk
 * Every session has a lock. sess_run takes it per viewer with a try: a viewer whose lock is taken
 * (a chunk of an earlier tick that the shard gave up on, still running; a shard call at the wrong
 * moment) is skipped, counted, and surveyed again by its next call. The shard's calls spin for the
 * lock a while and answer `busy` if they don't get it: sess_rx's data is repeated by the next
 * datagram, sess_events keeps its events for the next tick.
 *
 *   sess_batch_new(ArenaBytes) -> Batch
 *   sess_open(Slot, PlayerId, SockAddr, SessionId, RecvNext) -> ok | busy
 *   sess_close(Slot) -> ok
 *   sess_rx(Slot, Ack, RecvNext) -> ok | busy | inactive
 *   sess_rx_batch(Entries) -> ok     sess_rx for each entry in order (10 bytes: slot u16, ack u32, recv_next u32, little
 *                                    endian); an inactive or busy session is skipped, as sess_rx's answer is ignored
 *   sess_events(Slot, Frames) -> ok | busy | inactive        Frames: whole frames, concatenated
 *   sess_events_all(Slots, Frames) -> Refused                the same frames for every slot (u16 each); the slots that did not take them
 *   sess_ctl(Entries) -> ok            7 bytes each: slot u16, layer u8, move_seq u32 (little endian)
 *   sess_run(Batch, Fd, Tables, Tick, Slots, Prof) -> {Dgrams, Dropped, Errno, Calls, Msgs,
 *                                                      ViewUs, PackUs, SendUs, Errors, Skipped, Dead}
 *       Slots: u16 little-endian each. Errors: viewers whose view failed (they are surveyed again
 *       next call). Skipped: viewers whose lock was taken. Dead: the slots whose reliable backlog
 *       passed 512 KB (the shard drops them). Prof 1: the times are filled in (microseconds).
 *   sess_info(Slot) -> {RecvNext, NextSeq, QueuedBytes, [{Seq, SentTick | -1}], Dead} (tests)
 *   sess_hold(Slot, Bool) -> ok | busy (tests: take or release a session's lock)
 *   sess_gso_enabled() / sess_set_gso(Bool)
 *
 * The reliable lane is Session's, moved: numbered from 1, resent every 5 ticks until acked
 * (`seq < ack` is acked), a session whose unacked bytes pass 512 KB is dead (nothing more is queued
 * for it). INFO and LEAVE come after the viewer's events, in the same bodies (<= 1,300 bytes,
 * a frame is never cut). The datagrams are byte for byte what NetherFarm.Wire.pack_tick_spans builds.
 */
#include "batch_core.h"
#include <sched.h>
#include <time.h>

#define SESS_Q_MAX (512 * 1024)
#define SESS_RESEND 5
#define Q_HDR 12
#define SESS_BIG (64 * 1024) /* buffers bigger than this are freed when the session closes */

typedef struct {
  uint8_t *p;
  uint32_t head, tail, cap;
} sbuf;

/* Line 1: what the viewer's call and the shard's calls touch (lock, flags, counters, the reliable queue); line 2: the
 * peer's address (read once per send) and the events waiting. */
typedef struct {
  _Atomic uint8_t lock;
  _Atomic uint8_t active;
  _Atomic uint8_t skipped; /* a call of this viewer was skipped: its next one surveys */
  uint8_t dead;
  uint8_t layer;
  uint8_t flags; /* the player's core `flags` byte, for TICK_END (p1_run sets it) */
  uint32_t pid, sid, recv_next, next_seq, move_seq, qbytes;
  sbuf q;  /* unacked reliable bodies: seq u32, sent i32 (-1 never), len u32, body */
  uint8_t sa[16] CL_ALIGN;
  sbuf ev; /* whole event frames, not yet queued */
} CL_ALIGN sess_t;
_Static_assert(!NF_PAD || sizeof(sess_t) == 128, "sess_t: two lines");

static sess_t ss[MAX_SLOTS];
static ErlNifResourceType *sbatch_type;

static inline int s_try(sess_t *s) { return !atomic_exchange_explicit(&s->lock, 1, memory_order_acquire); }
static inline void s_unlock(sess_t *s) { atomic_store_explicit(&s->lock, 0, memory_order_release); }

static int s_spin(sess_t *s) {
  for (int i = 0; i < 4000; i++) {
    if (s_try(s)) return 1;
    sched_yield();
  }
  return 0;
}

/* room for `need` more bytes at the tail: compact, then grow; 0 when out of memory */
static int sbuf_room(sbuf *b, uint32_t need) {
  if (b->tail + need <= b->cap) return 1;
  if (b->head > 0) {
    memmove(b->p, b->p + b->head, b->tail - b->head);
    b->tail -= b->head;
    b->head = 0;
    if (b->tail + need <= b->cap) return 1;
  }
  uint64_t nc = b->cap ? b->cap : 1024;
  while (nc < (uint64_t)b->tail + need) nc *= 2;
  if (nc > (1u << 30)) return 0;
  uint8_t *np = b->p ? enif_realloc(b->p, (size_t)nc) : enif_alloc((size_t)nc);
  if (!np) return 0;
  b->p = np;
  b->cap = (uint32_t)nc;
  return 1;
}

static void sbuf_release(sbuf *b) {
  b->head = b->tail = 0;
  if (b->cap > SESS_BIG) {
    enif_free(b->p);
    b->p = NULL;
    b->cap = 0;
  }
}

/* the session's state back to empty (the lock is held, or nobody can reach it) */
static void sess_reset(sess_t *s) {
  s->dead = 0;
  s->layer = 0;
  s->flags = 0;
  s->pid = s->sid = 0;
  s->recv_next = 1;
  s->next_seq = 1;
  s->move_seq = 0;
  s->qbytes = 0;
  sbuf_release(&s->q);
  sbuf_release(&s->ev);
  atomic_store_explicit(&s->skipped, 0, memory_order_relaxed);
}

/* ------------------------------------------------------------------ the reliable queue */

static inline uint32_t q_u32(const uint8_t *p) {
  uint32_t v;
  memcpy(&v, p, 4);
  return v;
}

/* the client acks every message below `ack` */
static void q_ack(sess_t *s, uint32_t ack) {
  sbuf *q = &s->q;
  while (q->head < q->tail) {
    const uint8_t *e = q->p + q->head;
    if (q_u32(e) >= ack) break;
    uint32_t len = q_u32(e + 8);
    s->qbytes -= len;
    q->head += Q_HDR + len;
  }
  if (q->head == q->tail) q->head = q->tail = 0;
}

/* a new reliable message; 0 when out of memory. Past the backlog limit the session is dead and
   nothing more is queued. */
static int q_push(sess_t *s, const uint8_t *body, uint32_t len) {
  if (s->dead) return 1;
  if (!sbuf_room(&s->q, Q_HDR + len)) return 0;
  uint8_t *w = s->q.p + s->q.tail;
  int32_t never = -1;
  memcpy(w, &s->next_seq, 4);
  memcpy(w + 4, &never, 4);
  memcpy(w + 8, &len, 4);
  memcpy(w + Q_HDR, body, len);
  s->q.tail += Q_HDR + len;
  s->next_seq++;
  s->qbytes += len;
  if (s->qbytes > SESS_Q_MAX) s->dead = 1;
  return 1;
}

typedef struct {
  uint32_t seq, len;
  const uint8_t *body;
} nrel_t;

static __thread nrel_t *rel_buf;
static __thread size_t rel_cap;

/* the messages to send this tick: new ones, and resends of those sent 5 ticks ago or more */
static int q_due(sess_t *s, int64_t tick, const nrel_t **out, size_t *n) {
  size_t k = 0;
  for (uint32_t off = s->q.head; off < s->q.tail;) {
    uint8_t *e = s->q.p + off;
    uint32_t len = q_u32(e + 8);
    int32_t sent;
    memcpy(&sent, e + 4, 4);
    if (sent < 0 || tick - sent >= SESS_RESEND) {
      if (k == rel_cap) {
        size_t nc = rel_cap ? rel_cap * 2 : 64;
        nrel_t *np = realloc(rel_buf, nc * sizeof *np);
        if (!np) return 0;
        rel_buf = np;
        rel_cap = nc;
      }
      rel_buf[k++] = (nrel_t){q_u32(e), len, e + Q_HDR};
      int32_t t = (int32_t)tick;
      memcpy(e + 4, &t, 4);
    }
    off += Q_HDR + len;
  }
  *out = rel_buf;
  *n = k;
  return 1;
}

/* ------------------------------------------------------------------ reliable bodies from frames */

typedef struct {
  sess_t *s;
  size_t len;
  uint32_t count;
  int err;
} bbuild;

static __thread uint8_t *bb_p;
static __thread size_t bb_cap;

static void bb_flush(bbuild *b) {
  if (b->len > 0 && !q_push(b->s, bb_p, (uint32_t)b->len)) b->err = 1;
  b->len = 0;
  b->count = 0;
}

/* room for one frame of n bytes in the body being built (a body is cut at frame boundaries) */
static uint8_t *bb_frame(bbuild *b, size_t n) {
  if (b->count > 0 && b->len + n > REL_MAX) bb_flush(b);
  if (b->len + n > bb_cap) {
    size_t nc = bb_cap ? bb_cap * 2 : 4096;
    while (nc < b->len + n) nc *= 2;
    uint8_t *np = realloc(bb_p, nc);
    if (!np) {
      b->err = 1;
      return NULL;
    }
    bb_p = np;
    bb_cap = nc;
  }
  uint8_t *w = bb_p + b->len;
  b->len += n;
  b->count++;
  return w;
}

/* ------------------------------------------------------------------ one viewer: the view and its bodies */

/*
 * view_bodies' work, with its results queued on the session instead of made into terms: the setup
 * and the scan are the very functions view_bodies calls (vctx_open, view_scan, vctx_close in
 * view_nif.c, which read the grid's tables), only the bodies below are mirrored (events, INFO, LEAVE
 * into <= 1,300-byte bodies, as view_bodies' sink does). The records stay in tl.rbuf[0..rlen).
 * test/sess_native_test.exs checks the bodies against `view/7` on twin viewers.
 */
static int sess_view(ErlNifEnv *env, shard_t *chunk, uint32_t slot, uint32_t id, int64_t xi, int64_t yi,
                     int64_t tick, sess_t *s) {
  vctx c;
  int rc = vctx_open(&c, chunk, slot, id, xi, yi, tick);
  if (rc != RC_OK) return rc == VC_BUSY ? VC_BUSY : rc;
  vstate *vs = c.vs;
  rc = view_scan(env, &c, atomic_exchange_explicit(&s->skipped, 0, memory_order_relaxed));
  if (rc != RC_OK) goto out;

  /* the bodies: the events first, then the INFO frames, then the LEAVE frames */
  bbuild b = {s, 0, 0, 0};
  for (uint32_t off = s->ev.head; off + 2 <= s->ev.tail && !b.err;) {
    uint16_t l16;
    memcpy(&l16, s->ev.p + off, 2);
    size_t n = 2u + l16;
    if (off + n > s->ev.tail) break; /* sess_events checked the framing: never */
    uint8_t *w = bb_frame(&b, n);
    if (w) memcpy(w, s->ev.p + off, n);
    off += (uint32_t)n;
  }
  const uint64_t *in = (const uint64_t *)c.infos.p;
  for (size_t i = 0; i < c.infos.len && !b.err; i++) {
    name_slot *ns = name_find((uint32_t)(in[i] >> 32));
    unsigned len = ns ? atomic_load_explicit(&ns->len, memory_order_acquire) : 0;
    if (len == 0) continue; /* the player left and its name was cleared: skip its INFO */
    uint8_t *w = bb_frame(&b, len);
    if (w) memcpy(w, ns->frame, len);
  }
  const uint64_t *lv = (const uint64_t *)c.leaves.p;
  size_t nl = c.leaves.len;
  for (size_t s0 = 0; s0 < nl && !b.err; s0 += LEAVE_CHUNK) {
    size_t e = s0 + LEAVE_CHUNK < nl ? s0 + LEAVE_CHUNK : nl, m = e - s0;
    uint8_t *w = bb_frame(&b, 9 + 4 * m);
    if (!w) break;
    uint16_t len = (uint16_t)(7 + 4 * m), cnt = (uint16_t)m;
    uint32_t t32 = (uint32_t)c.tick;
    memcpy(w, &len, 2);
    w[2] = 0x83;
    memcpy(w + 3, &t32, 4);
    memcpy(w + 7, &cnt, 2);
    for (size_t k = 0; k < m; k++) {
      uint32_t lid = (uint32_t)(lv[s0 + k] >> 32);
      memcpy(w + 9 + 4 * k, &lid, 4);
    }
  }
  bb_flush(&b);
  if (b.err) {
    /* some bodies may be queued and some not: the client is owed what the set says, so take the call back */
    atomic_store_explicit(&vs->lost[tick & 3], tick, memory_order_release);
    vs->surveyed = 0;
    rc = RC_NOMEM;
  } else {
    s->ev.head = s->ev.tail = 0;
  }
out:
  vctx_close(&c);
  return rc;
}

/* ------------------------------------------------------------------ pack: the bytes of Wire.pack_tick_spans */

/* `total` is kept away from `size`: n_open stores `size` (8 bytes) and the compiler then reloads size and total as one
 * 16-byte vector in the dry run's n_close, which the store cannot forward to (a stall in every datagram of the dry
 * pass: 58% of n_close, ~1.7% of a bench run). -DNF_NPK_OLD=1 gives the old layout back. */
typedef struct {
  batch_t *b;
  uint8_t *buf;
#ifdef NF_NPK_OLD
  size_t size, total;
  unsigned nrel, seg, nseg;
  int dry;
  uint32_t session, ack, tick, rel_next;
#else
  size_t size;
  unsigned nrel, seg, nseg;
  int dry;
  uint32_t session, ack, tick, rel_next;
  size_t total;
#endif
} npk;

static void n_open(npk *p) {
  p->size = HDR;
  p->nrel = 0;
}

static void n_close(npk *p) {
  if (p->dry) {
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
    p->b->dgp[p->seg] = h;
    p->b->dgl[p->seg] = (uint32_t)p->size;
    p->buf += p->size;
  }
  p->seg++;
  n_open(p);
}

/* NF_PADSEG (default on, =0 off). UDP GSO puts a viewer's datagrams in one kernel message only when all but the last
 * have one size, DGRAM_SEG (a datagram of records alone). One that ends early because of reliable entries or TICK_END
 * would go out as a message of its own, so: records stop at DGRAM_SEG instead of DGRAM_MAX, and a datagram that more
 * follow and that is at most PAD_MAX short of it is filled with zeros (PROTOCOL.md: zero padding) */
#define DGRAM_SEG (HDR + FRAME_HDR + ((DGRAM_MAX - HDR - FRAME_HDR) / REC) * REC)
#define PAD_MAX 16
static int padseg = 1;

/* closes a datagram that another one follows */
static void n_close_more(npk *p) {
  if (padseg && p->size < DGRAM_SEG && DGRAM_SEG - p->size <= PAD_MAX) {
    if (!p->dry) memset(p->buf + p->size, 0, DGRAM_SEG - p->size);
    p->size = DGRAM_SEG;
  }
  n_close(p);
}

/* one pass; the dry run counts the datagrams and their bytes */
static void n_run(npk *p, const nrel_t *rels, size_t nrels, const uint8_t *recs, size_t nrec, const uint8_t *te,
                  size_t telen) {
  p->seg = 0;
  p->total = 0;
  n_open(p);
  for (size_t i = 0; i < nrels; i++) {
    size_t need = REL_HDR + rels[i].len;
    if (p->size + need > DGRAM_MAX && p->nrel > 0) n_close_more(p);
    if (!p->dry) {
      uint16_t len = (uint16_t)rels[i].len;
      memcpy(p->buf + p->size, &rels[i].seq, 4);
      memcpy(p->buf + p->size + 4, &len, 2);
      memcpy(p->buf + p->size + REL_HDR, rels[i].body, rels[i].len);
    }
    p->nrel++;
    p->size += need;
  }
  size_t done = 0;
  const long cap = padseg ? DGRAM_SEG : DGRAM_MAX;
  while (done < nrec) {
    long fit = (cap - (long)p->size - FRAME_HDR) / REC;
    if (fit <= 0) {
      n_close_more(p);
      continue;
    }
    size_t take = nrec - done < (size_t)fit ? nrec - done : (size_t)fit;
    if (!p->dry) {
      uint16_t len = (uint16_t)(1 + 4 + 2 + REC * take), kk = (uint16_t)take;
      uint8_t *f = p->buf + p->size;
      memcpy(f, &len, 2);
      f[2] = 0x82;
      memcpy(f + 3, &p->tick, 4);
      memcpy(f + 7, &kk, 2);
      memcpy(f + FRAME_HDR, recs + done * REC, take * REC);
    }
    p->size += FRAME_HDR + take * REC;
    done += take;
  }
  if (p->size + telen > DGRAM_MAX) n_close_more(p);
  if (!p->dry) memcpy(p->buf + p->size, te, telen);
  p->size += telen;
  n_close(p);
}

/* ------------------------------------------------------------------ the chunk */

static inline uint64_t now_ns(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return (uint64_t)t.tv_sec * 1000000000ull + (uint64_t)t.tv_nsec;
}

/*
 * One viewer of the chunk: the lock is held, the session is active. 0: sent (added to the batch);
 * 1: the view failed; 2: nothing to send (the player is not in this tick's table).
 */
static int sess_viewer(ErlNifEnv *env, batch_t *b, int fd, shard_t *chunk, int64_t tick, uint32_t slot,
                       sess_t *s, uint64_t *t_view, uint64_t *t_pack, int prof) {
  const uint8_t *rec = tab[tick & 1][slot];
  uint32_t id = (uint32_t)ld32(rec);
  if (id == 0 || id != s->pid) return 2;
  uint64_t t0 = prof ? now_ns() : 0;
  int rc = sess_view(env, chunk, slot, id, fx(rec + 4), fx(rec + 8), tick, s);
  uint64_t t1 = prof ? now_ns() : 0;
  if (rc != RC_OK) return rc == VC_BUSY ? 3 : 1;

  const nrel_t *rels;
  size_t nrels;
  if (!q_due(s, tick, &rels, &nrels)) return 1;
  uint8_t te[21];
  uint16_t telen = 19;
  uint32_t t32 = (uint32_t)tick;
  memcpy(te, &telen, 2);
  te[2] = 0x87;
  memcpy(te + 3, &t32, 4);
  memcpy(te + 7, &s->move_seq, 4);
  memcpy(te + 11, rec + 4, 4);
  memcpy(te + 15, rec + 8, 4);
  te[19] = s->flags;
  te[20] = s->layer;

  size_t k = tl.rlen / REC;
  npk p;
  memset(&p, 0, sizeof p);
  p.b = b;
  p.session = s->sid;
  p.ack = s->recv_next;
  p.tick = t32;
  p.rel_next = s->next_seq;
  p.dry = 1;
  n_run(&p, rels, nrels, tl.rbuf, k, te, sizeof te);
  unsigned n = p.seg;
  size_t total = p.total;
  if (!bc_prepare(b, fd, n, total)) return 1;
  p.nseg = n;
  p.dry = 0;
  p.buf = b->arena + b->aused;
  n_run(&p, rels, nrels, tl.rbuf, k, te, sizeof te);
  bc_commit(b, n, total);
  bc_plan(b, n, s->sa, sizeof s->sa);
  if (prof) {
    *t_view += t1 - t0;
    *t_pack += now_ns() - t1;
  }
  return 0;
}

/* Loads, ahead of use, what viewer i+2 and i+1 of the chunk will touch: the session (2 lines), the set's state (2), the
 * record and the grid slot; for i+1 (whose lines were asked for one viewer ago) the set's bitmap, the events and the
 * unacked bodies. Hints only: a stale or racy pointer read here costs a wasted load, never a fault. */
static inline void sess_prefetch(const uint8_t *sl, size_t n, size_t i, int64_t tick) {
  if (i + 4 < n) {
    uint16_t b;
    memcpy(&b, sl + i + 4, 2);
    __builtin_prefetch(&ss[b], 1, 3);
    __builtin_prefetch((const char *)&ss[b] + 64, 0, 3);
    __builtin_prefetch(&vsa[b], 1, 3);
    __builtin_prefetch((const char *)&vsa[b] + 64, 0, 3);
    __builtin_prefetch(tab[tick & 1][b], 0, 3);
    __builtin_prefetch(&selfloc[tick & 1][b], 0, 3);
  }
  if (i + 2 < n) {
    uint16_t b;
    memcpy(&b, sl + i + 2, 2);
    const sess_t *s = &ss[b];
    const vstate *v = &vsa[b];
    if (v->bm) {
      __builtin_prefetch(v->bm, 0, 3);
      __builtin_prefetch((const char *)v->bm + 64, 0, 3);
    }
    if (s->ev.tail > s->ev.head) __builtin_prefetch(s->ev.p + s->ev.head, 0, 3);
    if (s->q.tail > s->q.head) __builtin_prefetch(s->q.p + s->q.head, 0, 3);
  }
}

#define LOCKB_MAX 32

/* the two stages of sess_prefetch for viewer j (an index, not a byte offset) of a chunk of n; out of range is a no-op */
static inline void sess_pf1(const uint8_t *sl, size_t n, size_t j, int64_t tick) {
  if (j >= n) return;
  uint16_t b;
  memcpy(&b, sl + 2 * j, 2);
  __builtin_prefetch(&ss[b], 1, 3);
  __builtin_prefetch((const char *)&ss[b] + 64, 0, 3);
  __builtin_prefetch(&vsa[b], 1, 3);
  __builtin_prefetch((const char *)&vsa[b] + 64, 0, 3);
  __builtin_prefetch(tab[tick & 1][b], 0, 3);
  __builtin_prefetch(&selfloc[tick & 1][b], 0, 3);
}

static inline void sess_pf2(const uint8_t *sl, size_t n, size_t j) {
  if (j >= n) return;
  uint16_t b;
  memcpy(&b, sl + 2 * j, 2);
  const sess_t *s = &ss[b];
  const vstate *v = &vsa[b];
  if (v->bm) {
    __builtin_prefetch(v->bm, 0, 3);
    __builtin_prefetch((const char *)v->bm + 64, 0, 3);
  }
  if (s->ev.tail > s->ev.head) __builtin_prefetch(s->ev.p + s->ev.head, 0, 3);
  if (s->q.tail > s->q.head) __builtin_prefetch(s->q.p + s->q.head, 0, 3);
}

/* sess_run(Batch, Fd, Tables, Tick, Slots, Prof) */
static ERL_NIF_TERM sess_run(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  batch_t *b;
  int fd, arity, prof;
  const ERL_NIF_TERM *tabs;
  ErlNifSInt64 tick;
  ErlNifBinary slots;
  if (!enif_get_resource(env, argv[0], sbatch_type, (void **)&b) || !enif_get_int(env, argv[1], &fd) ||
      !enif_get_tuple(env, argv[2], &arity, &tabs) || arity != SHARDS || !enif_get_int64(env, argv[3], &tick) ||
      tick < 0 || !enif_inspect_binary(env, argv[4], &slots) || (slots.size & 1) || !enif_get_int(env, argv[5], &prof))
    return enif_make_badarg(env);

  shard_t chunk[SHARDS];
  chunk_init(chunk, tabs);
  uint64_t t_view = 0, t_pack = 0, t_send = 0;
  unsigned long errors = 0, skipped = 0;
  ERL_NIF_TERM dead = enif_make_list(env, 0);
  if (lockb_n > 0 && pf_on) {
    const size_t LOCKB_G = (size_t)lockb_n;
    /* NF_LOCKB=0 turns this loop off (default 8: the group size, 1..32). The sessions of LOCKB_G viewers are locked together, then served: a locked
     * exchange waits for the stores before it (the previous viewer's datagrams) to leave the store buffer, so it
     * waits once per group instead of once per viewer (21% of sess_run's time in the replay bench). The lines
     * are asked for in two stages a group apart (the session, set, record and grid slot of group k+2; the
     * bitmap, events and unacked bodies of group k+1). A session another thread holds is skipped, as before. */
    const size_t nv = slots.size / 2;
    for (size_t g = 0; g < LOCKB_G * 2 && g < nv; g++) sess_pf1(slots.data, nv, g, tick);
    for (size_t g = 0; g < LOCKB_G && g < nv; g++) sess_pf2(slots.data, nv, g);
    for (size_t i0 = 0; i0 < nv; i0 += LOCKB_G) {
      size_t i1 = i0 + LOCKB_G < nv ? i0 + LOCKB_G : nv;
      for (size_t j = i0 + 2 * LOCKB_G; j < i1 + 2 * LOCKB_G; j++) sess_pf1(slots.data, nv, j, tick);
      for (size_t j = i0 + LOCKB_G; j < i1 + LOCKB_G; j++) sess_pf2(slots.data, nv, j);
      sess_t *got[LOCKB_MAX];
      uint16_t gslot[LOCKB_MAX];
      unsigned k = 0;
      for (size_t j = i0; j < i1; j++) {
        uint16_t slot;
        memcpy(&slot, slots.data + 2 * j, 2);
        sess_t *s = &ss[slot];
        if (!atomic_load_explicit(&s->active, memory_order_acquire)) continue;
        if (!s_try(s)) {
          atomic_store_explicit(&s->skipped, 1, memory_order_relaxed);
          skipped++;
          continue;
        }
        got[k] = s;
        gslot[k++] = slot;
      }
      for (unsigned m = 0; m < k; m++) {
        sess_t *s = got[m];
        if (atomic_load_explicit(&s->active, memory_order_acquire)) {
          int r = sess_viewer(env, b, fd, chunk, tick, gslot[m], s, &t_view, &t_pack, prof);
          if (r == 1) errors++;
          if (r == 3) {
            atomic_store_explicit(&s->skipped, 1, memory_order_relaxed);
            skipped++;
          }
          if (s->dead) dead = enif_make_list_cell(env, enif_make_uint(env, gslot[m]), dead);
        }
        s_unlock(s);
      }
    }
  } else
  for (size_t i = 0; i < slots.size; i += 2) {
    uint16_t slot;
    memcpy(&slot, slots.data + i, 2);
    if (pf_on) sess_prefetch(slots.data, slots.size, i, tick);
    sess_t *s = &ss[slot];
    if (!atomic_load_explicit(&s->active, memory_order_acquire)) continue;
    if (!s_try(s)) {
      atomic_store_explicit(&s->skipped, 1, memory_order_relaxed);
      skipped++;
      continue;
    }
    if (atomic_load_explicit(&s->active, memory_order_acquire)) {
      int r = sess_viewer(env, b, fd, chunk, tick, slot, s, &t_view, &t_pack, prof);
      if (r == 1) errors++;
      if (r == 3) {
        atomic_store_explicit(&s->skipped, 1, memory_order_relaxed);
        skipped++;
      }
      if (s->dead) dead = enif_make_list_cell(env, enif_make_uint(env, slot), dead);
    }
    s_unlock(s);
  }
  uint64_t t0 = prof ? now_ns() : 0;
  b->timed = prof;
  if (b->mn > 0) bc_flush(b);
  if (prof) t_send = now_ns() - t0;
  ERL_NIF_TERM out[11] = {enif_make_ulong(env, b->dgrams),  enif_make_ulong(env, b->dropped),
                          enif_make_int(env, b->errno_other), enif_make_ulong(env, b->calls),
                          enif_make_ulong(env, b->msgs),     enif_make_uint64(env, t_view / 1000),
                          enif_make_uint64(env, t_pack / 1000), enif_make_uint64(env, t_send / 1000),
                          enif_make_ulong(env, errors),       enif_make_ulong(env, skipped),
                          dead};
  ERL_NIF_TERM r = enif_make_tuple_from_array(env, out, 11);
  b->dgrams = b->dropped = b->calls = b->msgs = 0;
  b->errno_other = 0;
  /* the chunk ran 1-3 ms without using reductions: say the whole timeslice is spent, so the VM puts
   * this worker back in the run queue and the shards (and their sockets) get the scheduler between chunks */
  enif_consume_timeslice(env, 100);
  return r;
}

/* sess_maxcall(Batch) -> {Us, Dgrams, CpuUs}: the longest sendmmsg call of the sess_run calls since the last
 * read (wall time, its datagrams, the thread's CPU time inside it); only measured when sess_run got prof 1 */
static ERL_NIF_TERM sess_maxcall(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  batch_t *b;
  if (!enif_get_resource(env, argv[0], sbatch_type, (void **)&b)) return enif_make_badarg(env);
  ERL_NIF_TERM r = enif_make_tuple3(env, enif_make_uint64(env, b->mc_ns / 1000), enif_make_uint(env, b->mc_dg),
                                    enif_make_uint64(env, b->mc_cpu_ns / 1000));
  b->mc_ns = b->mc_cpu_ns = 0;
  b->mc_dg = 0;
  return r;
}

/* ------------------------------------------------------------------ the shard's side */

static void sbatch_dtor(ErlNifEnv *env, void *obj) {
  (void)env;
  bc_free_arrays((batch_t *)obj);
}

static ERL_NIF_TERM sess_batch_new(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned long acap;
  if (!enif_get_ulong(env, argv[0], &acap) || acap < 65536) return enif_make_badarg(env);
  batch_t *b = enif_alloc_resource(sbatch_type, sizeof *b);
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

static inline int get_slot(ErlNifEnv *env, ERL_NIF_TERM t, unsigned *slot) {
  return enif_get_uint(env, t, slot) && *slot < MAX_SLOTS;
}

/* sess_open(Slot, PlayerId, SockAddr, SessionId, RecvNext) */
static ERL_NIF_TERM sess_open(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned slot, pid, sid, rn;
  ErlNifBinary sa;
  if (!get_slot(env, argv[0], &slot) || !enif_get_uint(env, argv[1], &pid) || pid == 0 ||
      !enif_inspect_binary(env, argv[2], &sa) || sa.size != 16 || !enif_get_uint(env, argv[3], &sid) ||
      !enif_get_uint(env, argv[4], &rn))
    return enif_make_badarg(env);
  sess_t *s = &ss[slot];
  atomic_store_explicit(&s->active, 0, memory_order_release);
  if (!s_spin(s)) return enif_make_atom(env, "busy");
  sess_reset(s);
  memcpy(s->sa, sa.data, 16);
  s->pid = pid;
  s->sid = sid;
  s->recv_next = rn;
  atomic_store_explicit(&s->active, 1, memory_order_release);
  s_unlock(s);
  return enif_make_atom(env, "ok");
}

static ERL_NIF_TERM sess_close(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned slot;
  if (!get_slot(env, argv[0], &slot)) return enif_make_badarg(env);
  sess_t *s = &ss[slot];
  atomic_store_explicit(&s->active, 0, memory_order_release);
  /* if a stale chunk still holds the lock, the next open resets the state */
  if (s_spin(s)) {
    sess_reset(s);
    s_unlock(s);
  }
  return enif_make_atom(env, "ok");
}

/* sess_rx(Slot, Ack, RecvNext) */
static ERL_NIF_TERM sess_rx(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned slot, ack, rn;
  if (!get_slot(env, argv[0], &slot) || !enif_get_uint(env, argv[1], &ack) || !enif_get_uint(env, argv[2], &rn))
    return enif_make_badarg(env);
  sess_t *s = &ss[slot];
  if (!atomic_load_explicit(&s->active, memory_order_acquire)) return enif_make_atom(env, "inactive");
  if (!s_spin(s)) return enif_make_atom(env, "busy");
  q_ack(s, ack);
  s->recv_next = rn;
  s_unlock(s);
  return enif_make_atom(env, "ok");
}

/* sess_rx_batch(Entries): sess_rx for every 10-byte entry (slot u16, ack u32, recv_next u32), in order */
static ERL_NIF_TERM sess_rx_batch(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  ErlNifBinary e;
  if (!enif_inspect_binary(env, argv[0], &e) || e.size % 10) return enif_make_badarg(env);
  for (size_t i = 0; i < e.size; i += 10) {
    uint16_t slot;
    uint32_t ack, rn;
    memcpy(&slot, e.data + i, 2);
    memcpy(&ack, e.data + i + 2, 4);
    memcpy(&rn, e.data + i + 6, 4);
    if (slot >= MAX_SLOTS) return enif_make_badarg(env);
    sess_t *s = &ss[slot];
    if (!atomic_load_explicit(&s->active, memory_order_acquire)) continue;
    if (!s_spin(s)) continue;
    q_ack(s, ack);
    s->recv_next = rn;
    s_unlock(s);
  }
  return enif_make_atom(env, "ok");
}

/* sess_events(Slot, Frames): whole frames, each `u16 len, len bytes`, nothing left over */
static ERL_NIF_TERM sess_events(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned slot;
  ErlNifBinary fr;
  if (!get_slot(env, argv[0], &slot) || !enif_inspect_binary(env, argv[1], &fr) || fr.size > (1u << 24))
    return enif_make_badarg(env);
  for (size_t off = 0; off < fr.size;) {
    uint16_t l16;
    if (off + 2 > fr.size) return enif_make_badarg(env);
    memcpy(&l16, fr.data + off, 2);
    off += 2u + l16;
    if (off > fr.size) return enif_make_badarg(env);
  }
  sess_t *s = &ss[slot];
  if (!atomic_load_explicit(&s->active, memory_order_acquire)) return enif_make_atom(env, "inactive");
  if (!s_spin(s)) return enif_make_atom(env, "busy");
  int ok = sbuf_room(&s->ev, (uint32_t)fr.size);
  if (ok) {
    memcpy(s->ev.p + s->ev.tail, fr.data, fr.size);
    s->ev.tail += (uint32_t)fr.size;
  }
  s_unlock(s);
  return ok ? enif_make_atom(env, "ok") : enif_raise_exception(env, enif_make_atom(env, "enomem"));
}

/* sess_events_all(Slots, Frames) -> Refused: the same frames queued for every slot of Slots (u16 each), one call.
 * Refused: the slots (u16 each) that did not take them (a busy lock, or no active session): the caller keeps the
 * frames for those, as it does with a sess_events that answers busy or inactive. */
static ERL_NIF_TERM sess_events_all(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  ErlNifBinary sl, fr;
  if (!enif_inspect_binary(env, argv[0], &sl) || (sl.size & 1) || !enif_inspect_binary(env, argv[1], &fr) ||
      fr.size > (1u << 24))
    return enif_make_badarg(env);
  for (size_t off = 0; off < fr.size;) {
    uint16_t l16;
    if (off + 2 > fr.size) return enif_make_badarg(env);
    memcpy(&l16, fr.data + off, 2);
    off += 2u + l16;
    if (off > fr.size) return enif_make_badarg(env);
  }
  for (size_t i = 0; i < sl.size; i += 2) {
    uint16_t slot;
    memcpy(&slot, sl.data + i, 2);
    if (slot >= MAX_SLOTS) return enif_make_badarg(env);
  }
  ErlNifBinary out;
  if (!enif_alloc_binary(sl.size, &out)) return enif_raise_exception(env, enif_make_atom(env, "enomem"));
  size_t nout = 0;
  for (size_t i = 0; i < sl.size; i += 2) {
    uint16_t slot;
    memcpy(&slot, sl.data + i, 2);
    sess_t *s = &ss[slot];
    int taken = 0;
    if (atomic_load_explicit(&s->active, memory_order_acquire) && s_spin(s)) {
      if (sbuf_room(&s->ev, (uint32_t)fr.size)) {
        memcpy(s->ev.p + s->ev.tail, fr.data, fr.size);
        s->ev.tail += (uint32_t)fr.size;
        taken = 1;
      } else {
        s_unlock(s);
        enif_release_binary(&out);
        return enif_raise_exception(env, enif_make_atom(env, "enomem"));
      }
      s_unlock(s);
    }
    if (!taken) {
      memcpy(out.data + nout, &slot, 2);
      nout += 2;
    }
  }
  if (nout < out.size && !enif_realloc_binary(&out, nout)) {
    enif_release_binary(&out);
    return enif_raise_exception(env, enif_make_atom(env, "enomem"));
  }
  return enif_make_binary(env, &out);
}

/* sess_ctl(Entries): slot u16, layer u8, move_seq u32 */
static ERL_NIF_TERM sess_ctl(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  ErlNifBinary e;
  if (!enif_inspect_binary(env, argv[0], &e) || e.size % 7) return enif_make_badarg(env);
  for (size_t i = 0; i < e.size; i += 7) {
    uint16_t slot;
    memcpy(&slot, e.data + i, 2);
    sess_t *s = &ss[slot];
    if (!atomic_load_explicit(&s->active, memory_order_acquire)) continue;
    /* a lock that is taken means a stale chunk is running: the next tick's call sets it again */
    if (!s_try(s)) continue;
    s->layer = e.data[i + 2];
    memcpy(&s->move_seq, e.data + i + 3, 4);
    s_unlock(s);
  }
  return enif_make_atom(env, "ok");
}

static ERL_NIF_TERM sess_info(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned slot;
  if (!get_slot(env, argv[0], &slot)) return enif_make_badarg(env);
  sess_t *s = &ss[slot];
  if (!s_spin(s)) return enif_make_atom(env, "busy");
  ERL_NIF_TERM list = enif_make_list(env, 0);
  /* newest first, so the list comes out oldest first */
  uint32_t offs[4096], n = 0;
  for (uint32_t off = s->q.head; off < s->q.tail && n < 4096; off += Q_HDR + q_u32(s->q.p + off + 8)) offs[n++] = off;
  while (n > 0) {
    const uint8_t *e = s->q.p + offs[--n];
    int32_t sent;
    memcpy(&sent, e + 4, 4);
    list = enif_make_list_cell(env, enif_make_tuple2(env, enif_make_uint(env, q_u32(e)), enif_make_int(env, sent)), list);
  }
  ERL_NIF_TERM r = enif_make_tuple5(env, enif_make_uint(env, s->recv_next), enif_make_uint(env, s->next_seq),
                                    enif_make_uint(env, s->qbytes), list, enif_make_atom(env, s->dead ? "true" : "false"));
  s_unlock(s);
  return r;
}

/* sess_hold(Slot, Bool): take or release the session's lock, as a stale chunk would */
static ERL_NIF_TERM sess_hold(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned slot;
  char buf[8];
  if (!get_slot(env, argv[0], &slot) || !enif_get_atom(env, argv[1], buf, sizeof buf, ERL_NIF_LATIN1))
    return enif_make_badarg(env);
  sess_t *s = &ss[slot];
  if (strcmp(buf, "true") == 0) return enif_make_atom(env, s_try(s) ? "ok" : "busy");
  if (strcmp(buf, "false") != 0) return enif_make_badarg(env);
  s_unlock(s);
  return enif_make_atom(env, "ok");
}

static ERL_NIF_TERM sess_gso_enabled(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  (void)argv;
  return enif_make_atom(env, atomic_load_explicit(&gso_on, memory_order_relaxed) ? "true" : "false");
}

static ERL_NIF_TERM sess_set_gso(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  char buf[8];
  if (!enif_get_atom(env, argv[0], buf, sizeof buf, ERL_NIF_LATIN1)) return enif_make_badarg(env);
  int on = strcmp(buf, "true") == 0;
  if (!on && strcmp(buf, "false") != 0) return enif_make_badarg(env);
  return enif_make_atom(env, atomic_exchange(&gso_on, on) ? "true" : "false");
}

#include "p1_core.c"

static int sess_load(ErlNifEnv *env) {
  p1_load();
  sbatch_type = enif_open_resource_type(env, NULL, "nf_sess_batch", sbatch_dtor, ERL_NIF_RT_CREATE, NULL);
  if (!sbatch_type) return 1;
  const char *v = getenv("NF_GSO");
  if (v && (strcmp(v, "0") == 0 || strcmp(v, "off") == 0 || strcmp(v, "false") == 0 || strcmp(v, "no") == 0))
    atomic_store(&gso_on, 0);
  v = getenv("NF_PADSEG");
  if (v && strcmp(v, "0") == 0) padseg = 0;
  bc_load_env();
  for (int i = 0; i < MAX_SLOTS; i++) {
    ss[i].recv_next = 1;
    ss[i].next_seq = 1;
  }
  return 0;
}

#define SESS_FUNCS                                                                                              \
  {"sess_batch_new", 1, sess_batch_new, 0}, {"sess_open", 5, sess_open, 0}, {"sess_close", 1, sess_close, 0}, \
      {"sess_rx", 3, sess_rx, 0}, {"sess_rx_batch", 1, sess_rx_batch, 0}, {"sess_events", 2, sess_events, 0}, {"sess_events_all", 2, sess_events_all, 0}, {"sess_ctl", 1, sess_ctl, 0},          \
      {"sess_run", 6, sess_run, 0}, {"sess_maxcall", 1, sess_maxcall, 0}, {"sess_info", 1, sess_info, 0}, {"sess_hold", 2, sess_hold, 0},          \
      {"sess_gso_enabled", 0, sess_gso_enabled, 0}, {"sess_set_gso", 1, sess_set_gso, 0}, P1_FUNCS
