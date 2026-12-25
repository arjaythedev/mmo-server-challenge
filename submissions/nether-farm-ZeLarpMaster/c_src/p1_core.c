/*
 * p1_core.c: phase 1 of a shard, native (included at the end of sess_core.c, which is included by
 * view_nif.c: same shared object, and it uses the session table `ss`, the record table `tab` and the
 * view's `rec_put`).
 *
 * What a shard's players do every tick, once per shard in one call instead of one Elixir step per
 * player: apply the MOVEs that arrived, move every player one tick (NetherFarm.Movement, exact in f32:
 * the C float operations are the f32 roundings the Elixir code does by hand), write its 13-byte STATE
 * record into the record table of the tick (`rec_put`, the same function put_recs uses), set the
 * session's layer and move_seq that TICK_END reports (what sess_ctl did), and return the slots of the
 * shard's players (u16 little-endian each: the viewers of phase 2).
 *
 *   p1_open(Slot, Shard, PlayerId, X, Y, Born) -> ok      the player joins (X, Y are f32 values)
 *   p1_close(Slot) -> ok                                  the player is gone (a free slot is fine)
 *   p1_run(Shard, Tick, Moves) -> Live
 *       Moves: 14 bytes each, in the order they arrived: slot u16, seq u32, dx f32, dy f32 (the raw
 *       direction of a MOVE; normalized here: NetherFarm.Movement.unit_dir). Entries of a slot that is
 *       not an active player of Shard are ignored. Live: the slots, u16 each.
 *   p1_layer(Slot, Layer) -> true | false                 a LAYER message: valid if Layer < 4 and the cell
 *                                                         the player stands on allows it; then it is set
 *   p1_terrain(Masks) -> ok                               160,000 bytes (400 x 400 cells, row-major): the
 *                                                         allowed-layers bitmask of each cell. Default: 1
 *   p1_peek(Slot, Tick) -> {X, Y, Dx, Dy, Layer, MoveSeq, Rec, Fresh, RecTick} | inactive   (tests)
 *   p1_reset() -> ok                                      no players at all (tests)
 *
 * Threads: a shard's calls come from its own process only (its list of players is not locked); the
 * session's layer and move_seq are written under the session's try-lock like sess_ctl does: a busy
 * session keeps its change pending for the next tick.
 */

#define P1_SHARDS 64
#define P1_GRID 400
#define P1_CELL 25.0f
#define P1_STEP 5.0f
#define P1_WORLD 10000.0f
#define P1_FRESH 4

typedef struct {
  float x, y, dx, dy;
  uint32_t id, move_seq, born;
  uint16_t pos; /* index in its shard's list */
  uint8_t layer, active, shard, dirty;
  /* the core `flags` byte: bit 0 swinging (while tick < swing_until), bits 1-5 `base` (rank, tool) */
  uint8_t flags, base;
  int32_t swing_until; /* a tick number, clamped to INT32_MAX (3.4 years of ticks); the struct stays one small record */
} pl_t; /* dense on purpose: padded to a line, phase 1 took 0.05 ms longer a tick */

/* what only the farming layer reads (p1_touch, p1_held, p1_open, p1_remove), kept out of `pl` so p1_run's
   walk over the players touches 40 bytes each, not 96 */
typedef struct {
  /* the farm chunks this player was sent (up to 4 keys, 0 = none) and where it last looked */
  uint64_t held[4];
  float fx, fy;
  uint32_t fver;
} plf_t;

static pl_t pl[MAX_SLOTS];
static plf_t plf[MAX_SLOTS];

static inline int32_t swing_clamp(ErlNifSInt64 until) { return until > INT32_MAX ? INT32_MAX : until < 0 ? 0 : (int32_t)until; }
static uint16_t shl[P1_SHARDS][MAX_SLOTS];
/* per shard: its player count and the farm chunks its players hold; one line each, the shards write them from different cores */
static struct {
  uint32_t n, fheld;
} CL_ALIGN shc[P1_SHARDS];
static uint8_t tmask[P1_GRID * P1_GRID];

static void farm_clear(void);
static void rx_remove(unsigned slot); /* rx_core.c, included at the end */
static void rx_clear(void);

/* `trunc(f32(v / 25.0))` clamped to 0..399 */
static inline int p1_cell(float v) {
  int c = (int)(v / P1_CELL);
  return c < 0 ? 0 : (c > P1_GRID - 1 ? P1_GRID - 1 : c);
}

static inline int p1_allowed(float x, float y, unsigned layer) {
  return (tmask[p1_cell(y) * P1_GRID + p1_cell(x)] >> layer) & 1;
}

/* x + d * 5 in f32 (the product is rounded before the sum), clamped to the world */
static inline float p1_along(float v, float d) {
  volatile float m = d * P1_STEP; /* volatile: no fused multiply-add, the product is rounded first */
  float r = v + m;
  if (r < 0.0f) r = 0.0f;
  if (r > P1_WORLD) r = P1_WORLD;
  return r;
}

/* NetherFarm.Movement.unit_dir: len = f32(sqrt(f32(f32(dx*dx) + f32(dy*dy)))); stop when it is not finite or <= 1e-6 */
static void p1_unit(float dx, float dy, float *ox, float *oy) {
  volatile float a = dx * dx, b = dy * dy;
  volatile float s = a + b;
  *ox = *oy = 0.0f;
  if (!isfinite(s)) return;
  float len = (float)sqrt((double)s);
  if (!((double)len > 1.0e-6)) return;
  *ox = dx / len;
  *oy = dy / len;
}

/* NetherFarm.Movement.step */
static inline void p1_step(pl_t *p) {
  float tx = p1_along(p->x, p->dx), ty = p1_along(p->y, p->dy);
  unsigned l = p->layer;
  if (p1_allowed(tx, ty, l)) {
    p->x = tx;
    p->y = ty;
    return;
  }
  if (p->dx != 0.0f) {
    float ax = p1_along(p->x, p->dx);
    if (p1_allowed(ax, p->y, l)) {
      p->x = ax;
      return;
    }
  }
  if (p->dy != 0.0f) {
    float ay = p1_along(p->y, p->dy);
    if (p1_allowed(p->x, ay, l)) p->y = ay;
  }
}

/* a MOVE message: the raw direction (normalized here) and the client's sequence number, for TICK_END */
static inline void p1_move(pl_t *p, uint32_t seq, float dx, float dy) {
  p1_unit(dx, dy, &p->dx, &p->dy);
  p->move_seq = seq;
  p->dirty = 1;
}

static void p1_remove(unsigned slot) {
  pl_t *p = &pl[slot];
  if (!p->active) return;
  rx_remove(slot);
  for (int h = 0; h < 4; h++)
    if (plf[slot].held[h]) shc[p->shard].fheld--;
  memset(plf[slot].held, 0, sizeof plf[slot].held);
  uint32_t n = --shc[p->shard].n;
  uint16_t last = shl[p->shard][n];
  shl[p->shard][p->pos] = last;
  pl[last].pos = p->pos;
  p->active = 0;
}

static ERL_NIF_TERM p1_open(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned slot, shard, id, born;
  double x, y;
  if (!get_slot(env, argv[0], &slot) || !enif_get_uint(env, argv[1], &shard) || shard >= P1_SHARDS ||
      !enif_get_uint(env, argv[2], &id) || !enif_get_double(env, argv[3], &x) ||
      !enif_get_double(env, argv[4], &y) || !enif_get_uint(env, argv[5], &born))
    return enif_make_badarg(env);
  p1_remove(slot);
  pl_t *p = &pl[slot];
  memset(p, 0, sizeof *p);
  p->x = (float)x;
  p->y = (float)y;
  p->id = id;
  p->born = (uint32_t)phase_of(born); /* `fresh` lasts 4 ticks that run, like the survey turns */
  p->shard = (uint8_t)shard;
  p->pos = (uint16_t)shc[shard].n;
  p->active = 1;
  p->dirty = 1; /* TICK_END of the first tick says layer 0, move_seq 0 */
  memset(&plf[slot], 0, sizeof plf[slot]);
  plf[slot].fx = -1.0f; /* never looked at the farm chunks yet */
  shl[shard][shc[shard].n++] = (uint16_t)slot;
  return enif_make_atom(env, "ok");
}

static ERL_NIF_TERM p1_close(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned slot;
  if (!get_slot(env, argv[0], &slot)) return enif_make_badarg(env);
  p1_remove(slot);
  return enif_make_atom(env, "ok");
}

static ERL_NIF_TERM p1_run(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned shard;
  ErlNifSInt64 tick;
  ErlNifBinary mv;
  if (!enif_get_uint(env, argv[0], &shard) || shard >= P1_SHARDS || !enif_get_int64(env, argv[1], &tick) || tick < 0 ||
      !enif_inspect_binary(env, argv[2], &mv) || mv.size % 14)
    return enif_make_badarg(env);
  for (size_t i = 0; i < mv.size; i += 14) {
    uint16_t slot;
    uint32_t seq;
    float dx, dy;
    memcpy(&slot, mv.data + i, 2);
    memcpy(&seq, mv.data + i + 2, 4);
    memcpy(&dx, mv.data + i + 6, 4);
    memcpy(&dy, mv.data + i + 10, 4);
    pl_t *p = &pl[slot];
    if (!p->active || p->shard != shard) continue;
    p1_move(p, seq, dx, dy);
  }
  uint32_t n = shc[shard].n;
  int64_t phase = phase_of(tick);
  ERL_NIF_TERM live;
  uint8_t *out = enif_make_new_binary(env, (size_t)n * 2, &live);
  const uint16_t *list = shl[shard];
  for (uint32_t i = 0; i < n; i++) {
    unsigned slot = list[i];
    pl_t *p = &pl[slot];
    if (p->dx != 0.0f || p->dy != 0.0f) p1_step(p);
    uint8_t rec[REC];
    memcpy(rec, &p->id, 4);
    memcpy(rec + 4, &p->x, 4);
    memcpy(rec + 8, &p->y, 4);
    uint8_t fl = (uint8_t)(p->base | (tick < p->swing_until ? 1 : 0));
    if (fl != p->flags) {
      p->flags = fl;
      p->dirty = 1;
    }
    rec[12] = fl;
    rec_put(tick, slot, rec, (uint64_t)phase - (uint64_t)p->born < P1_FRESH || phase < (int64_t)p->born);
    if (p->dirty) {
      sess_t *s = &ss[slot];
      if (!atomic_load_explicit(&s->active, memory_order_acquire)) {
        p->dirty = 0;
      } else if (s_try(s)) { /* a taken lock means a stale chunk is running: the next tick sets it again */
        s->layer = p->layer;
        s->flags = p->flags;
        s->move_seq = p->move_seq;
        s_unlock(s);
        p->dirty = 0;
      }
    }
    memcpy(out + 2 * (size_t)i, &list[i], 2);
  }
  rec_publish(tick);
  return live;
}

static ERL_NIF_TERM p1_layer(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned slot, layer;
  if (!get_slot(env, argv[0], &slot) || !enif_get_uint(env, argv[1], &layer)) return enif_make_badarg(env);
  pl_t *p = &pl[slot];
  if (!p->active || layer >= 4 || !p1_allowed(p->x, p->y, layer)) return enif_make_atom(env, "false");
  p->layer = (uint8_t)layer;
  p->dirty = 1;
  return enif_make_atom(env, "true");
}

static ERL_NIF_TERM p1_terrain(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  ErlNifBinary b;
  if (!enif_inspect_binary(env, argv[0], &b) || b.size != sizeof tmask) return enif_make_badarg(env);
  memcpy(tmask, b.data, sizeof tmask);
  return enif_make_atom(env, "ok");
}

static ERL_NIF_TERM p1_peek(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned slot;
  ErlNifSInt64 tick;
  if (!get_slot(env, argv[0], &slot) || !enif_get_int64(env, argv[1], &tick)) return enif_make_badarg(env);
  pl_t *p = &pl[slot];
  if (!p->active) return enif_make_atom(env, "inactive");
  const uint8_t *r = tab[tick & 1][slot];
  ERL_NIF_TERM rec;
  memcpy(enif_make_new_binary(env, REC, &rec), r, REC);
  uint16_t rt;
  memcpy(&rt, r + 14, 2);
  return enif_make_tuple9(env, enif_make_double(env, p->x), enif_make_double(env, p->y), enif_make_double(env, p->dx),
                          enif_make_double(env, p->dy), enif_make_uint(env, p->layer), enif_make_uint(env, p->move_seq),
                          rec, enif_make_uint(env, r[13]), enif_make_uint(env, rt));
}

static ERL_NIF_TERM p1_reset(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  (void)argv;
  memset(pl, 0, sizeof pl);
  memset(plf, 0, sizeof plf);
  memset(shc, 0, sizeof shc);
  farm_clear();
  rx_clear();
  memset(tmask, 1, sizeof tmask);
  return enif_make_atom(env, "ok");
}


/* ------------------------------------------------------------------ the farming layer's native part
 *
 *   p1_set(Slot, Base, SwingUntil) -> ok     the flags byte: Base is bits 1-5 (rank, tool in hand),
 *                                            bit 0 is set while tick < SwingUntil. Takes effect at the next p1_run.
 *   p1_swing(Slot, Until, Hx, Hy, R) -> bool  an accepted USE: the swing lasts to tick Until; whether the player is within R of (Hx, Hy)
 *   p1_pos(Slot) -> {X, Y} | inactive        the player's position (f32 values)
 *   farm_chunk(Cx, Cy, Present) -> ok        the set of chunks that hold tiles (written by the farm stripes)
 *   farm_count() -> N                        how many chunks are in the set
 *   p1_touch(Shard) -> Events                for the players of the shard: the chunks of the set that came
 *                                            within 155 units (an `enter`, op 1), and the held ones that went
 *                                            past 170 units or left the set (a `drop`, op 2). Events: slot u16,
 *                                            op u8, cx i32, cy i32 (11 bytes each). While the set is empty and
 *                                            the shard holds nothing, the call is one load. A player that has
 *                                            not moved since the set last changed is skipped.
 *   p1_held(Slot) -> Keys                    the chunks the player holds (cx i32, cy i32 each), forgotten
 *
 * The set is one open-addressing table under a spin lock: the stripes write it when a chunk gets its first
 * tile or loses its last, the shards read it in p1_touch.
 */
#define FARM_CHUNK 200.0f
#define FARM_ENTER 155.0f
#define FARM_KEEP 170.0f
#define FARM_OFF 0x40000000

static _Atomic uint32_t farm_n;   /* chunks in the set */
static _Atomic uint32_t farm_ver; /* bumped on every change of the set */
static _Atomic uint8_t farm_lock;
static uint64_t *farm_tab; /* open addressing: 0 empty, 1 deleted */
static uint32_t farm_cap, farm_used;

static inline uint64_t farm_key(int32_t cx, int32_t cy) {
  return ((uint64_t)(uint32_t)(cx + FARM_OFF) << 32) | (uint32_t)(cy + FARM_OFF);
}
static inline void farm_unkey(uint64_t k, int32_t *cx, int32_t *cy) {
  *cx = (int32_t)(uint32_t)(k >> 32) - FARM_OFF;
  *cy = (int32_t)(uint32_t)k - FARM_OFF;
}
static inline uint64_t farm_hash(uint64_t k) {
  k ^= k >> 33;
  k *= 0xff51afd7ed558ccdull;
  k ^= k >> 33;
  return k;
}
static void farm_acquire(void) {
  while (atomic_exchange_explicit(&farm_lock, 1, memory_order_acquire)) sched_yield();
}
static void farm_release(void) { atomic_store_explicit(&farm_lock, 0, memory_order_release); }

static int farm_has(uint64_t k) {
  if (!farm_cap) return 0;
  uint32_t m = farm_cap - 1, i = (uint32_t)farm_hash(k) & m;
  for (;;) {
    uint64_t v = farm_tab[i];
    if (v == k) return 1;
    if (v == 0) return 0;
    i = (i + 1) & m;
  }
}

static int farm_grow(void) {
  uint32_t nc = farm_cap ? farm_cap * 2 : 1024;
  uint64_t *nt = enif_alloc((size_t)nc * 8);
  if (!nt) return 0;
  memset(nt, 0, (size_t)nc * 8);
  uint32_t used = 0;
  for (uint32_t j = 0; j < farm_cap; j++) {
    uint64_t v = farm_tab[j];
    if (v > 1) {
      uint32_t i = (uint32_t)farm_hash(v) & (nc - 1);
      while (nt[i]) i = (i + 1) & (nc - 1);
      nt[i] = v;
      used++;
    }
  }
  if (farm_tab) enif_free(farm_tab);
  farm_tab = nt;
  farm_cap = nc;
  farm_used = used;
  return 1;
}

static void farm_clear(void) {
  farm_acquire();
  if (farm_tab) memset(farm_tab, 0, (size_t)farm_cap * 8);
  farm_used = 0;
  atomic_store(&farm_n, 0);
  atomic_store(&farm_ver, 0);
  farm_release();
}

static ERL_NIF_TERM farm_chunk(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  int cx, cy;
  char pres[8];
  if (!enif_get_int(env, argv[0], &cx) || !enif_get_int(env, argv[1], &cy) || cx < -FARM_OFF / 2 || cx > FARM_OFF / 2 ||
      cy < -FARM_OFF / 2 || cy > FARM_OFF / 2 || !enif_get_atom(env, argv[2], pres, sizeof pres, ERL_NIF_LATIN1))
    return enif_make_badarg(env);
  int on = pres[0] == 't';
  uint64_t k = farm_key(cx, cy);
  farm_acquire();
  int has = farm_has(k);
  if (on && !has) {
    if ((farm_used + 1) * 2 > farm_cap && !farm_grow()) {
      farm_release();
      return enif_make_atom(env, "error");
    }
    uint32_t m = farm_cap - 1, i = (uint32_t)farm_hash(k) & m;
    while (farm_tab[i] > 1) i = (i + 1) & m;
    if (farm_tab[i] == 0) farm_used++;
    farm_tab[i] = k;
    atomic_fetch_add(&farm_n, 1);
    atomic_fetch_add(&farm_ver, 1);
  } else if (!on && has) {
    uint32_t m = farm_cap - 1, i = (uint32_t)farm_hash(k) & m;
    while (farm_tab[i] != k) i = (i + 1) & m;
    farm_tab[i] = 1;
    atomic_fetch_sub(&farm_n, 1);
    atomic_fetch_add(&farm_ver, 1);
  }
  farm_release();
  return enif_make_atom(env, "ok");
}

static ERL_NIF_TERM farm_count(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  (void)argv;
  return enif_make_uint(env, atomic_load(&farm_n));
}

/* the squared distance from (x, y) to the chunk's rectangle */
static inline float farm_dist2(float x, float y, int cx, int cy) {
  float x0 = (float)cx * FARM_CHUNK, y0 = (float)cy * FARM_CHUNK;
  float dx = x < x0 ? x0 - x : (x > x0 + FARM_CHUNK ? x - x0 - FARM_CHUNK : 0.0f);
  float dy = y < y0 ? y0 - y : (y > y0 + FARM_CHUNK ? y - y0 - FARM_CHUNK : 0.0f);
  return dx * dx + dy * dy;
}

static int farm_emit(ErlNifBinary *out, size_t *len, unsigned slot, unsigned op, int32_t cx, int32_t cy) {
  if (*len + 11 > out->size && !enif_realloc_binary(out, out->size * 2)) return 0;
  uint8_t *d = out->data + *len;
  uint16_t s16 = (uint16_t)slot;
  memcpy(d, &s16, 2);
  d[2] = (uint8_t)op;
  memcpy(d + 3, &cx, 4);
  memcpy(d + 7, &cy, 4);
  *len += 11;
  return 1;
}

static ERL_NIF_TERM p1_touch(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned shard;
  if (!enif_get_uint(env, argv[0], &shard) || shard >= P1_SHARDS) return enif_make_badarg(env);
  ERL_NIF_TERM none;
  if (atomic_load(&farm_n) == 0 && shc[shard].fheld == 0) {
    enif_make_new_binary(env, 0, &none);
    return none;
  }
  ErlNifBinary out;
  if (!enif_alloc_binary(2048, &out)) return enif_make_badarg(env);
  size_t len = 0;
  int ok = 1;
  farm_acquire();
  uint32_t ver = atomic_load(&farm_ver);
  const uint16_t *list = shl[shard];
  for (uint32_t i = 0; i < shc[shard].n && ok; i++) {
    unsigned slot = list[i];
    pl_t *p = &pl[slot];
    plf_t *f = &plf[slot];
    if (f->fx == p->x && f->fy == p->y && f->fver == ver) continue;
    f->fx = p->x;
    f->fy = p->y;
    f->fver = ver;
    /* the held chunks that left */
    for (int h = 0; h < 4 && ok; h++) {
      if (!f->held[h]) continue;
      int32_t cx, cy;
      farm_unkey(f->held[h], &cx, &cy);
      if (!farm_has(f->held[h]) || farm_dist2(p->x, p->y, cx, cy) > FARM_KEEP * FARM_KEEP) {
        f->held[h] = 0;
        shc[shard].fheld--;
        ok = farm_emit(&out, &len, slot, 2, cx, cy);
      }
    }
    if (atomic_load(&farm_n) == 0) continue;
    /* the chunks of the set that came near */
    /* a margin of FARM_KEEP, not FARM_ENTER: a chunk exactly 155 away shares a boundary with the range's edge */
    int cx0 = (int)floorf((p->x - FARM_KEEP) / FARM_CHUNK), cx1 = (int)floorf((p->x + FARM_KEEP) / FARM_CHUNK);
    int cy0 = (int)floorf((p->y - FARM_KEEP) / FARM_CHUNK), cy1 = (int)floorf((p->y + FARM_KEEP) / FARM_CHUNK);
    for (int cy = cy0; cy <= cy1 && ok; cy++)
      for (int cx = cx0; cx <= cx1 && ok; cx++) {
        uint64_t k = farm_key(cx, cy);
        if (!farm_has(k) || farm_dist2(p->x, p->y, cx, cy) > FARM_ENTER * FARM_ENTER) continue;
        int free_at = -1, held = 0;
        for (int h = 0; h < 4; h++) {
          if (f->held[h] == k) held = 1;
          else if (!f->held[h] && free_at < 0) free_at = h;
        }
        if (held || free_at < 0) continue;
        f->held[free_at] = k;
        shc[shard].fheld++;
        ok = farm_emit(&out, &len, slot, 1, cx, cy);
      }
  }
  farm_release();
  if (!ok) {
    enif_release_binary(&out);
    return enif_make_badarg(env);
  }
  if (!enif_realloc_binary(&out, len)) {
    enif_release_binary(&out);
    return enif_make_badarg(env);
  }
  return enif_make_binary(env, &out);
}

static ERL_NIF_TERM p1_held(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned slot;
  if (!get_slot(env, argv[0], &slot)) return enif_make_badarg(env);
  pl_t *p = &pl[slot];
  plf_t *f = &plf[slot];
  uint8_t buf[32];
  size_t len = 0;
  if (p->active)
    for (int h = 0; h < 4; h++) {
      if (!f->held[h]) continue;
      int32_t cx, cy;
      farm_unkey(f->held[h], &cx, &cy);
      memcpy(buf + len, &cx, 4);
      memcpy(buf + len + 4, &cy, 4);
      len += 8;
      f->held[h] = 0;
      shc[p->shard].fheld--;
    }
  ERL_NIF_TERM r;
  memcpy(enif_make_new_binary(env, len, &r), buf, len);
  return r;
}

static ERL_NIF_TERM p1_set(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned slot, base;
  ErlNifSInt64 until;
  if (!get_slot(env, argv[0], &slot) || !enif_get_uint(env, argv[1], &base) || base > 0x3E || (base & 1) ||
      !enif_get_int64(env, argv[2], &until))
    return enif_make_badarg(env);
  pl_t *p = &pl[slot];
  if (p->active) {
    p->base = (uint8_t)base;
    p->swing_until = swing_clamp(until);
  }
  return enif_make_atom(env, "ok");
}

/* p1_swing(Slot, Until, Hx, Hy, R) -> boolean: a USE was accepted: the swing lasts until tick Until (set at once),
 * and the answer is whether the player is within R of (Hx, Hy), the hotspot (the Blessing): one call for both. */
static ERL_NIF_TERM p1_swing(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned slot;
  ErlNifSInt64 until;
  double hx, hy, r;
  if (!get_slot(env, argv[0], &slot) || !enif_get_int64(env, argv[1], &until) || !enif_get_double(env, argv[2], &hx) ||
      !enif_get_double(env, argv[3], &hy) || !enif_get_double(env, argv[4], &r))
    return enif_make_badarg(env);
  pl_t *p = &pl[slot];
  if (!p->active) return enif_make_atom(env, "false");
  p->swing_until = swing_clamp(until);
  double dx = (double)p->x - hx, dy = (double)p->y - hy;
  return enif_make_atom(env, dx * dx + dy * dy <= r * r ? "true" : "false");
}

static ERL_NIF_TERM p1_pos(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned slot;
  if (!get_slot(env, argv[0], &slot)) return enif_make_badarg(env);
  pl_t *p = &pl[slot];
  if (!p->active) return enif_make_atom(env, "inactive");
  return enif_make_tuple2(env, enif_make_double(env, p->x), enif_make_double(env, p->y));
}

static void p1_load(void) { memset(tmask, 1, sizeof tmask); }

#include "rx_core.c"

#define P1_FUNCS                                                                                              \
  {"p1_set", 3, p1_set, 0}, {"p1_swing", 5, p1_swing, 0}, {"p1_pos", 1, p1_pos, 0}, {"farm_chunk", 3, farm_chunk, 0},                          \
      {"farm_count", 0, farm_count, 0}, {"p1_touch", 1, p1_touch, 0}, {"p1_held", 1, p1_held, 0},               \
      {"p1_open", 6, p1_open, 0}, {"p1_close", 1, p1_close, 0}, {"p1_run", 3, p1_run, 0}, {"p1_layer", 2, p1_layer, 0}, \
      {"p1_terrain", 1, p1_terrain, 0}, {"p1_peek", 2, p1_peek, 0}, {"p1_reset", 0, p1_reset, 0}, RX_FUNCS
