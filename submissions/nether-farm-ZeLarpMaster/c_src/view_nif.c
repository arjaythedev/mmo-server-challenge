/*
 * The view: what each player is sent of the others, with the staggered 4-tick survey.
 *
 * The rules (docs/CORE.md, "What every player sees"): everyone within 50 units every tick, and at
 * once; everyone within 150 at least every 4th tick; nobody beyond 155; INFO before a player's
 * first position. Entering and leaving the far ring may take 4 ticks.
 *
 * A viewer's visible set lives here between ticks as a bitmap by slot (a few KB per viewer, never
 * freed, so a steady state allocates nothing). A player's phase is its slot's: the viewer's survey
 * is due on a tick when `(slot + tick) & 3 == 0`.
 *
 *   survey tick, `(slot + tick) & 3 == 0` (or the viewer's first, or 4 ticks since its last):
 *       every cell touching the AOI disc (150.25) is visited. The cells wholly inside copy their
 *       records as one run (the viewer's own aside) and set their bits; the rim cells are tested
 *       entry by entry, every record is written and only those inside are kept. So the whole disc
 *       is sent: each player within 150.25 gets one record. The words of the old and the new
 *       bitmap give the joins (INFO) and the leaves (LEAVE) by two bit operations. A joined
 *       slot whose player was freed since the grid was built is no member: its bit and its
 *       records are taken back.
 *   every other tick:
 *       the 50 ring alone (nothing that was not in the set at the last survey can have got from
 *       beyond 150.25 to within 50.25 in 3 ticks: 10 units a tick apart at most, 30 in all; only
 *       a player that is new, `fresh` in its cell entry for the 4 ticks after it joined, may be
 *       missing from the set, and is added on the spot).
 *   A far player (beyond 50.25) is thus sent when the viewer surveys, within 150.25 then: once in
 *   4 ticks, and never beyond 154.75 (the rule's 155 less a margin; the AOI is smaller). A member that
 *   fell behind or left the game stays in the set until the next survey drops it.
 *
 * The 4 ticks are counted as `tick - skew`. `skew` is 0 unless NF_SKIP_PHASE=1: then it is the number of tick
 * numbers skipped so far (coordinator.ex), so the 4 cadences keep taking turns over the ticks that run. Counted by
 * tick number, the tick after a skip carries its own surveys and the skipped tick's. Players move once per tick
 * that runs, so what the ring relies on (3 moves between surveys) holds in this count.
 *
 * A bit means a slot, not a player: a slot is not handed out again for QUARANTINE ticks after its
 * player left (slot_free), which is longer than any viewer goes without a survey, so a bit always
 * means the player that holds the slot, or nobody, and `slot_id` still names the player who left
 * (for its LEAVE). A viewer that was not called for half the quarantine starts over.
 *
 * The grid. Every tick `put_recs` writes the players' records into a table by slot (two tables by
 * tick parity: phase 1 of the next tick writes one while a slow phase 2 may still read the other;
 * only the players published for the tick are in its grid), then 16 `build` calls (one per strip, in
 * parallel) counting-sort that table into cells 8 units wide and 32 tall (NF_CELL_W, NF_CELL_H), row by row: a strip holds the
 * cell rows `cy & 15 == strip`, so the cells of one row, side by side, are one run of entries, with
 * the 13-byte STATE records copied in the same order next to a 6-byte hot entry (position word, slot;
 * see POS_X). The id is the record's first 4 bytes. A viewer visits each row of cells its disc touches as up to three runs:
 * the cells wholly inside the disc (accepted without a distance test: the ring copies them as one
 * block, the survey only checks the set), and the rim cells on either side, tested entry by entry.
 * With a crowd of thousands the rims are a thin ring of cells, not the whole disc.
 *
 * Players are numbered by a dense slot (slot_alloc/slot_free); the set refers to members by slot.
 *
 * view(Tables, Slot, Id, Xi, Yi, Tick, Events) -> {Spans, Total, Bodies}
 *   Tables  the 16-tuple of {Index, Data} binaries `build/1` made (one per strip; {<<>>, <<>>} is an empty strip)
 *   Xi, Yi  the viewer's position in 1/16 units
 *   Spans   [{K, Binary}] of K 13-byte STATE records, or []; Total is K
 *   Bodies  reliable message bodies of at most 1,300 bytes: Events (whole frames, first), then the
 *           INFO frames, then the LEAVE frames (300 ids a frame)
 * The viewer's Slot must be the one its own record was published under (that is how its own entry
 * is left out of the ring's block copies).
 * build(Strip) -> {Index, Data}: see grid_build below.
 *
 * One writer per viewer at a time (a `busy` flag raises ArgumentError for a second one: a phase 2
 * that timed out can still be running when the next tick starts).
 */
#include <erl_nif.h>
#include <stdint.h>
#include <stdatomic.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

#if !defined(__BYTE_ORDER__) || __BYTE_ORDER__ != __ORDER_LITTLE_ENDIAN__
#error "view_nif reads little-endian records with plain loads"
#endif

/* NF_PAD=1 (default; -DNF_PAD=0 for the old layout): the per-player session and view structs (sess_t, vstate; not pl_t and rxs_t, which phase 1 walks) and the
 * per-shard counters sit on 64-byte lines of their own, so two cores writing neighbouring slots or shards never
 * share one. The arrays are static, so the alignment of the type is the alignment of the array. */
#ifndef NF_PAD
#define NF_PAD 1
#endif
#if NF_PAD
#define CL_ALIGN __attribute__((aligned(64)))
#else
#define CL_ALIGN
#endif

#define REC 13
#define ENT 16
#define MAX_SLOTS 65536
#define UNIT 16
/* the radii in 1/16 units, each a quarter unit past the rule so float rounding never loses
 * anyone who is inside it: the near ring 50.25, the AOI 150.25 */
#define NEAR_I (50 * UNIT + 4)
#define AOI_I (150 * UNIT + 4)
#define NEAR2 ((int64_t)NEAR_I * NEAR_I)
#define AOI2 ((int64_t)AOI_I * AOI_I)
#define SHARDS 16
/*
 * The grid: cells of NF_CELL_W x NF_CELL_H units, row-major, covering x, y in [-64, 10112) (the world is
 * [0, 10000]; a player outside the grid is not in any view). Cell row cy belongs to the strip
 * (shard) cy & 15, as its row cy >> 4; the strip's cells are numbered row by row, so the cells
 * cx..cx2 of one row are one run of the strip's entries.
 */
/* The cell is NF_CELL_W x NF_CELL_H units (compile-time, -D to change; a power of two takes a shift, the
 * others a floored division by a constant). Narrower cells shrink the rim that is tested one entry at a
 * time, but grow the index and shorten the runs; the height keeps the rows (and the strips) as they are. */
#ifndef NF_CELL_W
#define NF_CELL_W 8
#endif
#ifndef NF_CELL_H
#define NF_CELL_H 32
#endif
#define CELL_W (NF_CELL_W * UNIT)
#define CELL_H (NF_CELL_H * UNIT)
#define GRID_SPAN (318 * 512) /* [-64, 10112) units, in sixteenths */
static inline int64_t fdiv64(int64_t a, int64_t d) {
  int64_t q = a / d;
  return q - (a % d < 0);
}
#define CELL_DIV(v, d, sh) (((d) & ((d) - 1)) == 0 ? ((v) >> (sh)) : fdiv64((v), (d)))
#define SHIFT_OF(d) ((d) >= 4096 ? 12 : (d) >= 2048 ? 11 : (d) >= 1024 ? 10 : (d) >= 512 ? 9 : (d) >= 256 ? 8 : (d) >= 128 ? 7 : (d) >= 64 ? 6 : 5)
#define CELLX(v) CELL_DIV((int64_t)(v), (int64_t)CELL_W, SHIFT_OF(CELL_W))
#define CELLY(v) CELL_DIV((int64_t)(v), (int64_t)CELL_H, SHIFT_OF(CELL_H))
#define GRID_OFF (64 * UNIT)
#define NCOL ((GRID_SPAN + CELL_W - 1) / CELL_W)
#define NROW ((GRID_SPAN + CELL_H - 1) / CELL_H)
#define STRIP_ROWS ((NROW + SHARDS - 1) / SHARDS)
#define STRIP_CELLS (STRIP_ROWS * NCOL)
/* A grid entry: the position word u32, then the slot u16. In the word: x in grid coordinates (1/16 units from
 * -64) in bits 0..17, y from the top of the entry's cell row in bits 18..30, `fresh` in bit 31. The same
 * integers as fx() gives, so nothing is rounded. Small, because the ring and the survey's rim read an entry
 * for every player they test. */
#define HOT 6
#define POS_XBITS 18
#define POS_YBITS 13
#define POS_X(p) ((int32_t)((p) & ((1u << POS_XBITS) - 1)))
#define POS_Y(p) ((int32_t)(((p) >> POS_XBITS) & ((1u << POS_YBITS) - 1)))
_Static_assert(GRID_SPAN <= 1 << POS_XBITS && CELL_H <= 1 << POS_YBITS, "a position must fit the word");
#define GRID_ENT (HOT + REC)
#define LEAVE_CHUNK 300
#define REL_MAX 1300
#define VIEW_LIMIT ((int64_t)1 << 27)
#define FAR_EVERY 4
/* NF_RSEL: the near ring's rim is tested 64 entries at a time into a mask, then the ones inside are copied: the test
 * passes about every other entry, so a branch on it mispredicts */
#ifndef NF_RSEL
#define NF_RSEL 1
#endif
/* NF_SSEL: the survey's rim goes by the same masks: records outside the disc are not read */
#ifndef NF_SSEL
#define NF_SSEL 1
#endif
/* NF_DIFF8: the survey's end skips 8 unchanged words of the bitmap at a time (most words don't change) */
#ifndef NF_DIFF8
#define NF_DIFF8 1
#endif
#if NF_DIFF8 && !defined(__SSE2__)
#undef NF_DIFF8
#define NF_DIFF8 0
#endif
#if NF_DIFF8
#include <emmintrin.h>
#endif
/* NF_NOFRESH: a strip with no fresh player at all skips the per-run count (a cache miss a run) */
#ifndef NF_NOFRESH
#define NF_NOFRESH 1
#endif
/* NF_GSCAN: the grid build finds its strip's slots without a branch per slot */
#ifndef NF_GSCAN
#define NF_GSCAN 1
#endif
/* ticks a freed slot waits before it is handed out again (see the header) */
#define QUARANTINE 200

static inline int32_t ld32(const uint8_t *p) {
  int32_t v;
  memcpy(&v, p, 4);
  return v;
}

static inline uint16_t ld16(const uint8_t *p) {
  uint16_t v;
  memcpy(&v, p, 2);
  return v;
}

/* a position in 1/16 units: Elixir's trunc(x * 16) for a float32 x (the product is exact) */
static inline int64_t fx(const uint8_t *p) {
  float v;
  memcpy(&v, p, 4);
  if (!(v >= -1e6f && v <= 1e6f)) return 0;
  return (int32_t)(v * 16.0f);
}

typedef struct {
  uint8_t *p;
  size_t len, cap, esz;
  int heap;
} vec;

static void vec_init(vec *v, void *buf, size_t cap, size_t esz) {
  v->p = buf;
  v->len = 0;
  v->cap = cap;
  v->esz = esz;
  v->heap = 0;
}

static int vec_reserve(vec *v, size_t extra) {
  if (v->len + extra <= v->cap) return 1;
  size_t cap = v->cap * 2;
  if (cap < v->len + extra) cap = v->len + extra;
  uint8_t *np = enif_alloc(cap * v->esz);
  if (!np) return 0;
  memcpy(np, v->p, v->len * v->esz);
  if (v->heap) enif_free(v->p);
  v->p = np;
  v->cap = cap;
  v->heap = 1;
  return 1;
}

static void vec_free(vec *v) {
  if (v->heap) enif_free(v->p);
  v->heap = 0;
}


/*
 * The INFO names table: player id -> its INFO frame (<= 31 bytes; the longest real one is 24), read
 * lock-free by the view and written by put_name/drop_name.
 *
 * A two-level radix on the u32 id: 65,536 page pointers, each page 65,536 slots of 32 bytes (a
 * length byte, then the frame). Pages are allocated on first use (calloc: untouched memory costs
 * nothing) and never freed, because a slow phase 2 can still be reading while the next tick's
 * clear drops names. A writer fills the slot under a mutex and release-stores the length last; a
 * reader acquire-loads the length (0: no such id) and copies. Delete only zeroes the length, the
 * bytes stay, so a reader that raced it still copies a whole frame. A slot is only rewritten with
 * the same frame (ids are never reused), so a reader never sees a torn one.
 */
#define NAME_MAX_FRAME 31
#define PAGE_BITS 16
#define PAGE_SLOTS (1u << PAGE_BITS)

typedef struct {
  _Atomic uint8_t len;
  uint8_t frame[NAME_MAX_FRAME];
} name_slot;

static _Atomic(name_slot *) name_pages[1u << PAGE_BITS];
static ErlNifMutex *names_lock;
static ErlNifMutex *slots_lock;

static int sess_load(ErlNifEnv *env); /* sess_core.c, included at the end */

/* NF_WSCAN=1 (read at load; `view_wscan/1` sets it for tests): do_survey starts loading the viewer's old bitmap
 * into the cache before it walks the cells, so the word diff at its end finds it there. Nothing else changes. */
static int wscan_on;
static int fuse_on = 1; /* NF_FUSE=0 turns the fused end of the survey off */
/* NF_PF=0 turns the prefetching of sess_run off (read at load; default on; `view_pf/1` sets it for tests): while a worker
 * runs viewer i of its chunk it loads the lines of viewers i+1 and i+2 (their session, set, record, bitmap, queues). */
static int pf_on = 1;
/* NF_CELLKEY=0 (read at load): see gsel below */
static int cellkey_on = 1;
/* NF_LOCKB=N (0..32, default 8; 0 = off) and NF_RXPF=0 (read at load): see sess_run's group locking, rx_drain's pipeline */
static int lockb_n = 8, rxpf_on = 1;

static int load(ErlNifEnv *env, void **priv, ERL_NIF_TERM info) {
  (void)priv;
  (void)info;
  names_lock = enif_mutex_create("nether_farm_names");
  slots_lock = enif_mutex_create("nether_farm_slots");
  const char *ws = getenv("NF_WSCAN");
  wscan_on = ws != NULL && strcmp(ws, "1") == 0;
  const char *fu = getenv("NF_FUSE");
  if (fu && fu[0] == '0') fuse_on = 0;
  const char *pf = getenv("NF_PF");
  pf_on = pf == NULL || strcmp(pf, "0") != 0;
  const char *ck = getenv("NF_CELLKEY");
  cellkey_on = ck == NULL || strcmp(ck, "0") != 0;
  const char *e2 = getenv("NF_LOCKB"), *e3 = getenv("NF_RXPF");
  if (e2 && *e2) {
    char *end = NULL;
    long g = strtol(e2, &end, 10);
    if (*end == '\0' && g >= 0 && g <= 32) lockb_n = (int)g;
    else fprintf(stderr, "view_nif: NF_LOCKB=%s is not in 0..32; using %d\n", e2, lockb_n);
  }
  rxpf_on = e3 == NULL || strcmp(e3, "0") != 0;
  return names_lock == NULL || slots_lock == NULL || sess_load(env);
}

/* the slot of `id`, or NULL when its page doesn't exist */
static inline name_slot *name_find(uint32_t id) {
  name_slot *page = atomic_load_explicit(&name_pages[id >> PAGE_BITS], memory_order_acquire);
  return page ? page + (id & (PAGE_SLOTS - 1)) : NULL;
}

static ERL_NIF_TERM put_name(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned id;
  ErlNifBinary frame;
  if (!enif_get_uint(env, argv[0], &id) || !enif_inspect_binary(env, argv[1], &frame) ||
      frame.size == 0 || frame.size > NAME_MAX_FRAME)
    return enif_make_badarg(env);
  enif_mutex_lock(names_lock);
  name_slot *page = atomic_load_explicit(&name_pages[id >> PAGE_BITS], memory_order_relaxed);
  if (!page) {
    page = calloc(PAGE_SLOTS, sizeof(name_slot));
    if (!page) {
      enif_mutex_unlock(names_lock);
      return enif_raise_exception(env, enif_make_atom(env, "enomem"));
    }
    atomic_store_explicit(&name_pages[id >> PAGE_BITS], page, memory_order_release);
  }
  name_slot *s = page + (id & (PAGE_SLOTS - 1));
  /* the length goes last; if the slot held this same frame, a racing reader copies the same bytes */
  memcpy(s->frame, frame.data, frame.size);
  atomic_store_explicit(&s->len, (uint8_t)frame.size, memory_order_release);
  enif_mutex_unlock(names_lock);
  return enif_make_atom(env, "ok");
}

static ERL_NIF_TERM drop_name(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned id;
  if (!enif_get_uint(env, argv[0], &id)) return enif_make_badarg(env);
  name_slot *s = name_find(id);
  if (s) atomic_store_explicit(&s->len, 0, memory_order_release);
  return enif_make_atom(env, "ok");
}

/* name(Id) -> Frame | nil (for tests) */
static ERL_NIF_TERM name_get(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned id;
  if (!enif_get_uint(env, argv[0], &id)) return enif_make_badarg(env);
  name_slot *s = name_find(id);
  unsigned len = s ? atomic_load_explicit(&s->len, memory_order_acquire) : 0;
  if (len == 0) return enif_make_atom(env, "nil");
  ERL_NIF_TERM bin;
  memcpy(enif_make_new_binary(env, len, &bin), s->frame, len);
  return bin;
}


/* ------------------------------------------------------------------ slots, tables, sets */

/* Two lines: the first holds what every call reads and writes (the set, its ticks, the busy flag, the delta's buffers),
 * the second what a call touches only when it has a delta to keep or `lost` to check. */
typedef struct {
  uint64_t *bm; /* the set: bit s is slot s */
  uint32_t bm_n, bm_cap; /* words in use, words allocated */
  uint32_t owner; /* the viewer's id; 0: none */
  uint8_t surveyed;
  _Atomic uint8_t busy;
  int64_t last_survey; /* the tick */
  int64_t last_phase; /* the same, less the skipped ticks (`skew`) */
  int64_t d_tick;
  /* What the last call changed in the set, kept so a call whose result the caller threw away can be
   * undone (view_lost): the entries it added (their INFO) and removed (their LEAVE), as id << 32 | slot,
   * and its tick (-1: nothing to undo). `lost[t & 3]` is t when the caller reported the call of tick t lost (the
   * report can come before that call has even run, or while it runs; several in a row are kept). */
  uint64_t *da, *dr;
  uint32_t da_n, da_cap, dr_n, dr_cap;
  _Atomic int64_t lost[4];
} CL_ALIGN vstate;
_Static_assert(!NF_PAD || sizeof(vstate) == 128, "vstate: two lines");

static vstate vsa[MAX_SLOTS];
static uint8_t used[MAX_SLOTS];
/* the records of the tick by parity, indexed by slot: the 13-byte record, the `fresh` byte, the tick u16 it was published for. Id 0: free. */
static uint8_t tab[2][MAX_SLOTS][ENT];
/* where each slot's entry sits in the grid of the tick by parity: strip << 24 | index in the strip */
static uint32_t selfloc[2][MAX_SLOTS];
/* The grid cell of each record, worked out once when the record is written (rec_put) instead of by each of the 16
 * strip builds: gsel is t16 << 16 | strip << 8 (strip 0xFF: outside the grid), gcell the entry's position and cell.
 * A build scans gsel alone (4 bytes a slot) and reads the rest for the slots of its own strip. NF_CELLKEY=0 (load) goes
 * back to each build converting every record. A slot freed or never written has id 0 in `tab`, which the build checks. */
static uint32_t gsel[2][MAX_SLOTS];
static struct gcell {
  int32_t x, y;
  uint32_t cell;
} gcell[2][MAX_SLOTS];
/* the tick the records in `tab` were last published for (all shards publish the same tick) */
static _Atomic int64_t cur_tick;
/* tick numbers skipped so far (view_skew; set between ticks, when no view runs) */
static _Atomic int64_t skew;
static inline int64_t phase_of(int64_t tick) { return tick - atomic_load_explicit(&skew, memory_order_acquire); }
/* the id each slot last held (kept after the player left, until the slot is handed out again) */
static uint32_t slot_id[MAX_SLOTS];
/* Freed slots wait in a FIFO, each with the tick it was freed at (the last tick published). */
static uint32_t fq_slot[MAX_SLOTS], fq_head, fq_n, next_slot;
static int64_t fq_tick[MAX_SLOTS];

static void vs_reset(vstate *v, uint32_t owner) {
  v->bm_n = 0;
  v->owner = owner;
  v->surveyed = 0;
  v->last_survey = 0;
  v->last_phase = 0;
  v->da_n = v->dr_n = 0;
  v->d_tick = -1;
  for (int i = 0; i < 4; i++) atomic_store_explicit(&v->lost[i], -1, memory_order_relaxed);
}

/* copy n entries into a delta array (grown, never freed); 0 when out of memory */
static int delta_set(uint64_t **a, uint32_t *cap, uint32_t *len, const uint64_t *src, size_t n) {
  if (n > *cap) {
    uint32_t nc = *cap ? *cap : 16;
    while (nc < n) nc *= 2;
    uint64_t *np = *a ? enif_realloc(*a, (size_t)nc * 8) : enif_alloc((size_t)nc * 8);
    if (!np) {
      *len = 0;
      return 0;
    }
    *a = np;
    *cap = nc;
  }
  if (n) memcpy(*a, src, n * 8);
  *len = (uint32_t)n;
  return 1;
}

/* the bitmap of a viewer's set */
static inline int bm_get(const vstate *v, uint32_t slot) {
  uint32_t w = slot >> 6;
  return w < v->bm_n && ((v->bm[w] >> (slot & 63)) & 1);
}

/* the bitmap covers `words` words (the new words zero); 0 when out of memory */
static int bm_cover(vstate *v, uint32_t words) {
  if (words <= v->bm_n) return 1;
  if (words > v->bm_cap) {
    uint32_t nc = v->bm_cap ? v->bm_cap : 64;
    while (nc < words) nc *= 2;
    uint64_t *np = v->bm ? enif_realloc(v->bm, (size_t)nc * 8) : enif_alloc((size_t)nc * 8);
    if (!np) return 0;
    v->bm = np;
    v->bm_cap = nc;
  }
  memset(v->bm + v->bm_n, 0, (size_t)(words - v->bm_n) * 8);
  v->bm_n = words;
  return 1;
}

/* the bitmap becomes the `words` words of `src`; 0 when out of memory */
static int bm_store(vstate *v, const uint64_t *src, uint32_t words) {
  v->bm_n = 0;
  if (!bm_cover(v, words)) return 0;
  memcpy(v->bm, src, (size_t)words * 8);
  return 1;
}

/* a member the ring added: its bit goes in; 0 when out of memory (the next call surveys) */
static int bm_add(vstate *v, uint32_t slot) {
  if (!bm_cover(v, (slot >> 6) + 1)) {
    v->surveyed = 0;
    return 0;
  }
  v->bm[slot >> 6] |= 1ull << (slot & 63);
  return 1;
}

/*
 * Undo the last call on a viewer whose result the caller threw away (the session update was lost,
 * so its INFO and LEAVE bodies were never queued): what it added leaves the set again, what it
 * removed goes back in, and the next call surveys, which sends exactly what the client is owed.
 * The client's knowledge is then the set it had before that call, however many calls were lost one
 * after the other (each is undone before the next runs).
 */
static void vs_undo(vstate *v) {
  for (uint32_t i = 0; i < v->da_n; i++) {
    uint32_t sl = (uint32_t)v->da[i];
    if ((sl >> 6) < v->bm_n) v->bm[sl >> 6] &= ~(1ull << (sl & 63));
  }
  for (uint32_t i = 0; i < v->dr_n; i++) bm_add(v, (uint32_t)v->dr[i]); /* out of memory: the survey meets it again as new */
  v->da_n = v->dr_n = 0;
  v->d_tick = -1;
  v->surveyed = 0;
}

/* view_lost(Slot, Tick) -> ok: the result of the view call of that tick was thrown away */
static ERL_NIF_TERM view_lost(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned s;
  ErlNifSInt64 tick;
  if (!enif_get_uint(env, argv[0], &s) || s >= MAX_SLOTS || !enif_get_int64(env, argv[1], &tick) || tick < 0)
    return enif_make_badarg(env);
  atomic_store_explicit(&vsa[s].lost[tick & 3], tick, memory_order_release);
  return enif_make_atom(env, "ok");
}

/* slot_alloc(Id) -> Slot | full */
static ERL_NIF_TERM slot_alloc(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned id;
  if (!enif_get_uint(env, argv[0], &id) || id == 0) return enif_make_badarg(env);
  enif_mutex_lock(slots_lock);
  uint32_t s;
  int64_t now = atomic_load_explicit(&cur_tick, memory_order_acquire);
  if (fq_n > 0 && (now - fq_tick[fq_head] >= QUARANTINE || now < fq_tick[fq_head])) {
    s = fq_slot[fq_head];
    fq_head = (fq_head + 1) % MAX_SLOTS;
    fq_n--;
  } else if (next_slot < MAX_SLOTS) {
    s = next_slot++;
  } else {
    enif_mutex_unlock(slots_lock);
    return enif_make_atom(env, "full");
  }
  used[s] = 1;
  memset(tab[0][s], 0, ENT);
  memset(tab[1][s], 0, ENT);
  slot_id[s] = id;
  vs_reset(&vsa[s], 0);
  enif_mutex_unlock(slots_lock);
  return enif_make_uint(env, s);
}

/* reset() -> ok: no players at all: every slot free, every table empty, every set forgotten (a world's start) */
static ERL_NIF_TERM reset_all(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  (void)argv;
  enif_mutex_lock(slots_lock);
  for (uint32_t s = 0; s < next_slot; s++) {
    used[s] = 0;
    vs_reset(&vsa[s], 0);
  }
  memset(tab, 0, sizeof tab);
  memset(selfloc, 0, sizeof selfloc);
  fq_head = fq_n = 0;
  next_slot = 0;
  atomic_store_explicit(&cur_tick, 0, memory_order_release);
  atomic_store_explicit(&skew, 0, memory_order_release);
  enif_mutex_unlock(slots_lock);
  return enif_make_atom(env, "ok");
}

/* slot_free(Slot) -> ok: the table entries go dead and the viewer's set is forgotten */
static ERL_NIF_TERM slot_free(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned s;
  if (!enif_get_uint(env, argv[0], &s) || s >= MAX_SLOTS) return enif_make_badarg(env);
  enif_mutex_lock(slots_lock);
  if (used[s]) {
    used[s] = 0;
    memset(tab[0][s], 0, ENT);
    memset(tab[1][s], 0, ENT);
    vs_reset(&vsa[s], 0);
    uint32_t at = (fq_head + fq_n) % MAX_SLOTS;
    fq_slot[at] = s;
    fq_tick[at] = atomic_load_explicit(&cur_tick, memory_order_acquire);
    fq_n++;
  }
  enif_mutex_unlock(slots_lock);
  return enif_make_atom(env, "ok");
}

/* the strip and the cell (in the strip) of a position in 1/16 units; 0 when it is outside the grid */
static inline int cell_of(int64_t xi, int64_t yi, uint32_t *strip, uint32_t *cell) {
  int64_t gx = xi + GRID_OFF, gy = yi + GRID_OFF;
  if (gx < 0 || gy < 0) return 0;
  int64_t cx = CELLX(gx), cy = CELLY(gy);
  if (cx >= NCOL || cy >= NROW) return 0;
  *strip = (uint32_t)(cy & (SHARDS - 1));
  *cell = (uint32_t)((cy >> 4) * NCOL + cx);
  return 1;
}

/* one player's record into the table of the tick (shared by put_recs and p1_run in p1_core.c) */
static inline void rec_put(ErlNifSInt64 tick, unsigned slot, const uint8_t *rec, unsigned fresh) {
  uint8_t *e = tab[tick & 1][slot];
  memcpy(e, rec, REC);
  e[13] = (uint8_t)fresh;
  uint16_t t16 = (uint16_t)tick;
  memcpy(e + 14, &t16, 2); /* the tick it was published for: the grid takes this tick's players only */
  if (cellkey_on) {
    int par = (int)(tick & 1);
    int64_t xi = fx(rec + 4), yi = fx(rec + 8);
    uint32_t strip, cell;
    if (cell_of(xi, yi, &strip, &cell)) {
      gcell[par][slot] = (struct gcell){(int32_t)xi, (int32_t)yi, cell};
      gsel[par][slot] = (uint32_t)t16 << 16 | strip << 8;
    } else {
      gsel[par][slot] = (uint32_t)t16 << 16 | 0xFF00u;
    }
  }
}

static inline void rec_publish(ErlNifSInt64 tick) { atomic_store_explicit(&cur_tick, tick, memory_order_release); }

/*
 * put_recs(Tick, Players) -> ok: Players is a list of tuples whose first element is the 13-byte
 * record and third the slot (`Snapshot.publish`'s `{rec, key, slot, fresh}`).
 */
static ERL_NIF_TERM put_recs(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  ErlNifSInt64 tick;
  if (!enif_get_int64(env, argv[0], &tick)) return enif_make_badarg(env);
  ERL_NIF_TERM list = argv[1], head;
  while (enif_get_list_cell(env, list, &head, &list)) {
    const ERL_NIF_TERM *t;
    int arity;
    ErlNifBinary rec;
    unsigned slot, fresh = 0;
    if (!enif_get_tuple(env, head, &arity, &t) || arity < 3 || !enif_inspect_binary(env, t[0], &rec) ||
        rec.size != REC || !enif_get_uint(env, t[2], &slot) || slot >= MAX_SLOTS ||
        (arity > 3 && (!enif_get_uint(env, t[3], &fresh) || fresh > 255)))
      return enif_make_badarg(env);
    rec_put(tick, slot, rec.data, fresh);
  }
  rec_publish(tick);
  if (!enif_is_empty_list(env, list)) return enif_make_badarg(env);
  return enif_make_atom(env, "ok");
}

/* view_wscan(On) -> Previous (tests: the differential of NF_WSCAN) */
static ERL_NIF_TERM view_wscan(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  int was = wscan_on;
  wscan_on = enif_is_identical(argv[0], enif_make_atom(env, "true"));
  return enif_make_atom(env, was ? "true" : "false");
}

/* view_fuse(On) -> Previous (tests) */
static ERL_NIF_TERM view_fuse(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  int was = fuse_on;
  fuse_on = enif_is_identical(argv[0], enif_make_atom(env, "true"));
  return enif_make_atom(env, was ? "true" : "false");
}

/* view_pf(On) -> Previous (tests) */
static ERL_NIF_TERM view_pf(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  int was = pf_on;
  pf_on = enif_is_identical(argv[0], enif_make_atom(env, "true"));
  return enif_make_atom(env, was ? "true" : "false");
}

/* view_lockb(N) -> Previous (tests: NF_LOCKB at runtime) and view_rxpf(On) -> Previous (tests: NF_RXPF) */
static ERL_NIF_TERM view_lockb(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  int n, was = lockb_n;
  if (!enif_get_int(env, argv[0], &n) || n < 0 || n > 32) return enif_make_badarg(env);
  lockb_n = n;
  return enif_make_int(env, was);
}

static ERL_NIF_TERM view_rxpf(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  int was = rxpf_on;
  rxpf_on = enif_is_identical(argv[0], enif_make_atom(env, "true"));
  return enif_make_atom(env, was ? "true" : "false");
}

/* view_cellkey(On) -> Previous (tests: only between a reset and the first publish, the tables must agree with it) */
static ERL_NIF_TERM view_cellkey(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  int was = cellkey_on;
  cellkey_on = enif_is_identical(argv[0], enif_make_atom(env, "true"));
  return enif_make_atom(env, was ? "true" : "false");
}

/* view_skew(N) -> ok: N tick numbers were skipped since the start. Called between ticks only. */
static ERL_NIF_TERM view_skew(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  ErlNifSInt64 n;
  if (!enif_get_int64(env, argv[0], &n) || n < 0) return enif_make_badarg(env);
  atomic_store_explicit(&skew, n, memory_order_release);
  return enif_make_atom(env, "ok");
}

/* view_set(Slot) -> [Id]: the ids in a viewer's set (for tests) */
static ERL_NIF_TERM view_set(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned s;
  if (!enif_get_uint(env, argv[0], &s) || s >= MAX_SLOTS) return enif_make_badarg(env);
  vstate *v = &vsa[s];
  ERL_NIF_TERM list = enif_make_list(env, 0);
  for (uint32_t w = 0; w < v->bm_n; w++)
    for (uint64_t m = v->bm[w]; m; m &= m - 1) {
      uint32_t sl = w * 64 + (uint32_t)__builtin_ctzll(m);
      list = enif_make_list_cell(env, enif_make_uint(env, slot_id[sl]), list);
    }
  return list;
}

/* ------------------------------------------------------------------ per-thread scratch */

typedef struct {
  uint64_t *bmnew; /* the survey's bitmap of the set it is building (MAX_SLOTS / 64 words) */
  /* grid build scratch: the entries of the strip being built, and its counters */
  struct bent {
    uint32_t cell;
    int32_t x, y;
    uint16_t slot;
    uint8_t fresh;
  } *bl;
  uint32_t *cstart, *cfresh, *cfill;
  uint8_t *rbuf; /* the records of the call */
  size_t rlen, rcap;
  uint16_t *gidx; /* NF_GSCAN: the slots of the strip being built */
} tls_t;

static __thread tls_t tl;

static int tls_init(tls_t *t) {
  if (!t->bmnew) {
    t->bmnew = calloc(MAX_SLOTS / 64, sizeof(uint64_t));
    if (!t->bmnew) return 0;
  }
  if (!t->gidx) {
    t->gidx = calloc(MAX_SLOTS + 4, 2);
    if (!t->gidx) return 0;
  }
  if (!t->bl) {
    t->bl = calloc(MAX_SLOTS, sizeof(*t->bl));
    t->cstart = calloc(STRIP_CELLS + 1, 4);
    t->cfresh = calloc(STRIP_CELLS + 1, 4);
    t->cfill = calloc(STRIP_CELLS + 1, 4);
    if (!t->bl || !t->cstart || !t->cfresh || !t->cfill) return 0;
  }
  return 1;
}


/* ------------------------------------------------------------------ the grid */

/*
 * build(Strip) -> {Index, Data}: the cells of strip `Strip` (cell rows cy with cy & 15 == Strip) of the
 * tick the records were last published for, by counting sort over the table of records (slot order, so
 * the entries of a cell are in slot order).
 *   Index: STRIP_CELLS + 1 u32 starts (entry numbers; the cells of a strip are numbered row by row, so a
 *          run of cells of a row is the entries from start[first] to start[last + 1]), then as many u32
 *          counts of `fresh` entries before each cell.
 *   Data:  n entries of 6 bytes (position word u32, see POS_X; slot u16), then the n 13-byte STATE
 *          records in the same order.
 * Every strip is built by one call, in parallel; a strip reads all of the table and keeps its rows.
 */
static ERL_NIF_TERM grid_build(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  unsigned strip;
  if (!enif_get_uint(env, argv[0], &strip) || strip >= SHARDS) return enif_make_badarg(env);
  tls_t *t = &tl;
  if (!tls_init(t)) return enif_raise_exception(env, enif_make_atom(env, "enomem"));
  int64_t tick = atomic_load_explicit(&cur_tick, memory_order_acquire);
  int par = (int)(tick & 1);
  uint16_t t16 = (uint16_t)tick;
  uint32_t ns = __atomic_load_n(&next_slot, __ATOMIC_RELAXED);
  const uint8_t(*tb)[ENT] = tab[par];
  struct bent *bl = t->bl;
  uint32_t *cstart = t->cstart, *cfresh = t->cfresh, *cfill = t->cfill;
  memset(cstart, 0, (STRIP_CELLS + 1) * 4);
  memset(cfresh, 0, (STRIP_CELLS + 1) * 4);
  uint32_t m = 0;
  if (cellkey_on) {
    const uint32_t want = (uint32_t)t16 << 16 | strip << 8;
    const uint32_t *gs = gsel[par];
    const struct gcell *gc = gcell[par];
#if NF_GSCAN
    uint16_t *gi = t->gidx;
    uint32_t ng = 0, s0 = 0;
    for (; s0 + 4 <= ns; s0 += 4) {
#pragma GCC unroll 4
      for (uint32_t k = 0; k < 4; k++) {
        gi[ng] = (uint16_t)(s0 + k);
        ng += gs[s0 + k] == want;
      }
    }
    for (; s0 < ns; s0++) {
      gi[ng] = (uint16_t)s0;
      ng += gs[s0] == want;
    }
    for (uint32_t g = 0; g < ng; g++) {
      uint32_t s = gi[g];
#else
    for (uint32_t s = 0; s < ns; s++) {
      if (gs[s] != want) continue;
#endif
      const uint8_t *r = tb[s];
      uint32_t id = (uint32_t)ld32(r);
      if (!id) continue;
      uint32_t cell = gc[s].cell;
      uint8_t fr = r[13] != 0;
      bl[m].cell = cell;
      bl[m].x = gc[s].x;
      bl[m].y = gc[s].y;
      bl[m].slot = (uint16_t)s;
      bl[m].fresh = fr;
      m++;
      cstart[cell + 1]++;
      cfresh[cell + 1] += fr;
    }
  } else {
    for (uint32_t s = 0; s < ns; s++) {
      const uint8_t *r = tb[s];
      uint32_t id = (uint32_t)ld32(r);
      if (!id || ld16(r + 14) != t16) continue;
      int64_t xi = fx(r + 4), yi = fx(r + 8);
      uint32_t st, cell;
      if (!cell_of(xi, yi, &st, &cell) || st != strip) continue;
      uint8_t fr = r[13] != 0;
      bl[m].cell = cell;
      bl[m].x = (int32_t)xi;
      bl[m].y = (int32_t)yi;
      bl[m].slot = (uint16_t)s;
      bl[m].fresh = fr;
      m++;
      cstart[cell + 1]++;
      cfresh[cell + 1] += fr;
    }
  }
  for (uint32_t i = 0; i < STRIP_CELLS; i++) {
    cstart[i + 1] += cstart[i];
    cfresh[i + 1] += cfresh[i];
  }
  memcpy(cfill, cstart, STRIP_CELLS * 4);
  ERL_NIF_TERM ib, db;
  uint8_t *ix = enif_make_new_binary(env, 2 * (STRIP_CELLS + 1) * 4, &ib);
  uint8_t *dp = enif_make_new_binary(env, (size_t)m * GRID_ENT, &db);
  memcpy(ix, cstart, (STRIP_CELLS + 1) * 4);
  memcpy(ix + (STRIP_CELLS + 1) * 4, cfresh, (STRIP_CELLS + 1) * 4);
  uint8_t *hot = dp, *recs = dp + (size_t)m * HOT;
  for (uint32_t k = 0; k < m; k++) {
    uint32_t pos = cfill[bl[k].cell]++;
    uint8_t *h = hot + (size_t)pos * HOT;
    int64_t gy = (int64_t)bl[k].y + GRID_OFF;
    uint32_t w = (uint32_t)(bl[k].x + GRID_OFF) | (uint32_t)(gy - CELLY(gy) * CELL_H) << POS_XBITS |
                 (uint32_t)bl[k].fresh << 31;
    memcpy(h, &w, 4);
    memcpy(h + 4, &bl[k].slot, 2);
    memcpy(recs + (size_t)pos * REC, tb[bl[k].slot], REC);
    selfloc[par][bl[k].slot] = (strip << 24) | pos;
  }
  return enif_make_tuple2(env, ib, db);
}

/* ------------------------------------------------------------------ the view */

typedef struct {
  ERL_NIF_TERM term;
  const uint8_t *starts, *fresh, *hot, *recs;
  uint32_t n, self; /* entries; the viewer's own entry in this strip, or SELF_NONE */
  uint32_t nfresh;  /* fresh entries in the whole strip */
  int loaded, empty;
} shard_t;

#define SELF_NONE 0xFFFFFFFFu

typedef struct {
  int64_t xi, yi, tick;
  int64_t gx, gy; /* the viewer in grid coordinates */
  uint32_t id, slot, selfloc;
  vstate *vs;
  tls_t *t;
  vec infos, leaves;
  uint64_t ids_buf[2][512]; /* the first 512 INFO and LEAVE entries live here */
  shard_t *chunk;          /* the chunk's strip tables, shared by the viewers of one call */
  shard_t shards[SHARDS]; /* this viewer's copies of the strips it touched */
} vctx;

enum { RC_OK = 0, RC_BADARG = 1, RC_NOMEM = 2 };

static inline int push64(vec *v, uint64_t e) {
  if (!vec_reserve(v, 1)) return 0;
  ((uint64_t *)v->p)[v->len++] = e;
  return 1;
}

/* the chunk's strip tables: one decode per strip per NIF call, shared by every viewer of the call (the
   tuple's binaries live as long as the call's env, and so does this table, which sits on the call's stack) */
static void chunk_init(shard_t *ch, const ERL_NIF_TERM *tabs) {
  for (int i = 0; i < SHARDS; i++) {
    ch[i].term = tabs[i];
    ch[i].loaded = 0;
  }
}

/* decode strip `ch` of the tables (RC_BADARG when it isn't what build made); a failure leaves it unloaded */
static int chunk_load(ErlNifEnv *env, shard_t *ch) {
  const ERL_NIF_TERM *t;
  int arity;
  ErlNifBinary bi, bd;
  if (!enif_get_tuple(env, ch->term, &arity, &t) || arity != 2 || !enif_inspect_binary(env, t[0], &bi) ||
      !enif_inspect_binary(env, t[1], &bd))
    return RC_BADARG;
  ch->empty = 1;
  ch->n = 0;
  ch->self = SELF_NONE;
  if (bi.size == 0 && bd.size == 0) {
    ch->loaded = 1;
    return RC_OK;
  }
  if (bi.size != 2 * (STRIP_CELLS + 1) * 4 || bd.size % GRID_ENT != 0) return RC_BADARG;
  uint32_t n = (uint32_t)(bd.size / GRID_ENT);
  if (bd.size / GRID_ENT > MAX_SLOTS || (uint32_t)ld32(bi.data + STRIP_CELLS * 4) != n) return RC_BADARG;
  ch->starts = bi.data;
  ch->fresh = bi.data + (STRIP_CELLS + 1) * 4;
  ch->hot = bd.data;
  ch->recs = bd.data + (size_t)n * HOT;
  ch->n = n;
  ch->nfresh = (uint32_t)ld32(ch->fresh + STRIP_CELLS * 4);
  ch->empty = n == 0;
  ch->loaded = 1;
  return RC_OK;
}

/* the viewer's copy of strip `strip` (decoded into the chunk's table on first use), with its own entry in it */
static int shard_get(ErlNifEnv *env, vctx *c, unsigned strip, shard_t **out) {
  shard_t *s = &c->shards[strip];
  *out = s;
  if (s->loaded) return RC_OK;
  shard_t *g = &c->chunk[strip];
  if (!g->loaded) {
    int rc = chunk_load(env, g);
    if (rc != RC_OK) return rc;
  }
  *s = *g;
  uint32_t sl = c->selfloc;
  if ((sl >> 24) == strip && (sl & 0xFFFFFF) < s->n && (uint32_t)ld32(s->recs + (size_t)(sl & 0xFFFFFF) * REC) == c->id)
    s->self = sl & 0xFFFFFF;
  return RC_OK;
}

static inline int64_t isqrt64(int64_t v) {
  int64_t r = (int64_t)sqrt((double)v);
  while (r * r > v) r--;
  while ((r + 1) * (r + 1) <= v) r++;
  return r;
}

/* one row of cells against the disc of squared radius r2 around the viewer: the cells cx0..cx1 touch
 * it; the cells a..b (possibly none: a > b) lie wholly inside it; the rest are the rims */
typedef struct {
  int64_t cx0, cx1, a, b;
} rowplan;

static inline int row_plan(const vctx *c, int64_t cy, int64_t r2, rowplan *rp) {
  int64_t glo = cy * CELL_H, ghi = glo + CELL_H - 1;
  int64_t dmin = c->gy < glo ? glo - c->gy : c->gy > ghi ? c->gy - ghi : 0;
  int64_t d1 = c->gy - glo, d2 = c->gy - ghi;
  if (d1 < 0) d1 = -d1;
  if (d2 < 0) d2 = -d2;
  int64_t dmax = d1 > d2 ? d1 : d2;
  int64_t rem_out = r2 - dmin * dmin;
  if (rem_out < 0) return 0;
  int64_t hw = isqrt64(rem_out);
  int64_t cx0 = CELLX(c->gx - hw), cx1 = CELLX(c->gx + hw);
  if (cx0 < 0) cx0 = 0;
  if (cx1 > NCOL - 1) cx1 = NCOL - 1;
  if (cx0 > cx1) return 0;
  int64_t a = cx1 + 1, b = cx1;
  int64_t rem_in = r2 - dmax * dmax;
  if (rem_in >= 0) {
    int64_t hi = isqrt64(rem_in);
    int64_t wa = CELLX(c->gx - hi + CELL_W - 1), wb = CELLX(c->gx + hi - (CELL_W - 1));
    if (wa < cx0) wa = cx0;
    if (wb > cx1) wb = cx1;
    if (wa <= wb) a = wa, b = wb;
  }
  rp->cx0 = cx0;
  rp->cx1 = cx1;
  rp->a = a;
  rp->b = b;
  return 1;
}

/* the entries of the cells [ca, cb) of the strip's local row j */
static inline int run_of(const shard_t *s, int64_t j, int64_t ca, int64_t cb, uint32_t *lo, uint32_t *hi) {
  size_t base = (size_t)j * NCOL;
  *lo = (uint32_t)ld32(s->starts + 4 * (base + (size_t)ca));
  *hi = (uint32_t)ld32(s->starts + 4 * (base + (size_t)cb));
  return (*lo <= *hi && *hi <= s->n) ? RC_OK : RC_BADARG;
}

/* room for `n` more records, so that emit_nc needs no check */
static inline int reserve_recs(tls_t *t, size_t n) {
  size_t bytes = n * REC;
  if (t->rlen + bytes <= t->rcap) return 1;
  size_t nc = t->rcap ? t->rcap * 2 : 16384;
  while (nc < t->rlen + bytes) nc *= 2;
  uint8_t *np = t->rbuf ? enif_realloc(t->rbuf, nc) : enif_alloc(nc);
  if (!np) return 0;
  t->rbuf = np;
  t->rcap = nc;
  return 1;
}

/* a record into room reserved by reserve_recs: the 13 bytes as two overlapping 8-byte stores */
static inline void emit_nc(tls_t *t, const uint8_t *e) {
  memcpy(t->rbuf + t->rlen, e, 8);
  memcpy(t->rbuf + t->rlen + 5, e + 5, 8);
  t->rlen += REC;
}

static inline int emit_run(tls_t *t, const uint8_t *src, size_t n) {
  size_t bytes = n * REC;
  if (!n) return 1; /* an empty run may come with a NULL src (memcpy forbids that) */
  if (t->rlen + bytes > t->rcap) {
    size_t nc = t->rcap ? t->rcap * 2 : 16384;
    while (nc < t->rlen + bytes) nc *= 2;
    uint8_t *np = t->rbuf ? enif_realloc(t->rbuf, nc) : enif_alloc(nc);
    if (!np) return 0;
    t->rbuf = np;
    t->rcap = nc;
  }
  memcpy(t->rbuf + t->rlen, src, bytes);
  t->rlen += bytes;
  return 1;
}

/* the bits of the entries [lo, hi) of a strip, and their records into the call's output (the survey
 * sends the whole disc): `test` is 0 for cells wholly inside the AOI, whose records go as one run
 * (but the viewer's own); a rim run writes every record and keeps only those inside */
static inline int bits_emit(vctx *c, const shard_t *s, int64_t cy, uint32_t lo, uint32_t hi, int test, uint64_t *bmn) {
  if (lo >= hi) return RC_OK;
  tls_t *t = c->t;
  if (!reserve_recs(t, hi - lo)) return RC_NOMEM;
  if (!test) {
    for (uint32_t i = lo; i < hi; i++) {
      uint32_t slot = ld16(s->hot + (size_t)i * HOT + 4);
      bmn[slot >> 6] |= 1ull << (slot & 63);
    }
    if (s->self != SELF_NONE && s->self >= lo && s->self < hi) {
      if (!emit_run(t, s->recs + (size_t)lo * REC, s->self - lo) ||
          !emit_run(t, s->recs + (size_t)(s->self + 1) * REC, hi - s->self - 1))
        return RC_NOMEM;
    } else if (!emit_run(t, s->recs + (size_t)lo * REC, hi - lo)) {
      return RC_NOMEM;
    }
    return RC_OK;
  }
  uint8_t *dst = t->rbuf + t->rlen;
  const int64_t ox = c->gx, oy = c->gy - cy * CELL_H; /* the viewer, from the row's top */
#if NF_SSEL
  for (uint32_t b = lo; b < hi; b += 64) {
    uint32_t n = hi - b < 64 ? hi - b : 64;
    const uint8_t *hb = s->hot + (size_t)b * HOT;
    uint64_t m = 0;
    for (uint32_t k = 0; k < n; k++) {
      uint32_t p = (uint32_t)ld32(hb + (size_t)k * HOT);
      int64_t dx = POS_X(p) - ox, dy = POS_Y(p) - oy;
      m |= (uint64_t)((uint64_t)(dx * dx + dy * dy) <= (uint64_t)AOI2) << k;
    }
    for (; m; m &= m - 1) {
      uint32_t i = b + (uint32_t)__builtin_ctzll(m);
      uint32_t slot = ld16(s->hot + (size_t)i * HOT + 4);
      bmn[slot >> 6] |= 1ull << (slot & 63);
      const uint8_t *r = s->recs + (size_t)i * REC;
      memcpy(dst, r, 8);
      memcpy(dst + 5, r + 5, 8);
      dst += REC;
    }
  }
#else
  for (uint32_t i = lo; i < hi; i++) {
    const uint8_t *h = s->hot + (size_t)i * HOT;
    uint32_t p = (uint32_t)ld32(h), slot = ld16(h + 4);
    int64_t dx = POS_X(p) - ox, dy = POS_Y(p) - oy;
    uint64_t m = (uint64_t)(dx * dx + dy * dy) <= (uint64_t)AOI2;
    bmn[slot >> 6] |= m << (slot & 63);
    const uint8_t *r = s->recs + (size_t)i * REC;
    memcpy(dst, r, 8);
    memcpy(dst + 5, r + 5, 8);
    dst += m * REC;
  }
#endif
  t->rlen = (size_t)(dst - t->rbuf);
  return RC_OK;
}

/* take the records of player `id` out of the call's output (the rare slow path of a player freed
 * between the grid build and this call; its slot still names it: slot_id is kept until the slot is reused) */
static void drop_records(tls_t *t, uint32_t id) {
  uint8_t *w = t->rbuf;
  for (const uint8_t *r = t->rbuf, *end = t->rbuf + t->rlen; r < end; r += REC) {
    if ((uint32_t)ld32(r) == id) continue;
    if (w != r) memmove(w, r, REC);
    w += REC;
  }
  t->rlen = (size_t)(w - t->rbuf);
}

/* The rows of cells a disc touches, with their three runs' bounds, all worked out before any entry is read:
 * the index loads of the rows then overlap instead of waiting behind each row's entry loop. */
typedef struct {
  const shard_t *s;
  int64_t cy, a, b1;
  uint32_t lo, l1, l2, hi; /* left rim [lo, l1), inside [l1, l2), right rim [l2, hi) */
} rowrun;
#define MAX_ROWS (2 * AOI_I / CELL_H + 3)

static inline __attribute__((always_inline)) int rows_plan(ErlNifEnv *env, vctx *c, int64_t reach, int64_t r2,
                                                           rowrun *rows, int *count) {
  int64_t cy0 = CELLY(c->gy - reach), cy1 = CELLY(c->gy + reach);
  if (cy0 < 0) cy0 = 0;
  if (cy1 > NROW - 1) cy1 = NROW - 1;
  int n = 0;
  for (int64_t cy = cy0; cy <= cy1; cy++) {
    rowplan rp;
    if (!row_plan(c, cy, r2, &rp)) continue;
    shard_t *s;
    int rc = shard_get(env, c, (unsigned)(cy & (SHARDS - 1)), &s);
    if (rc != RC_OK) return rc;
    if (s->empty) continue;
    int64_t j = cy >> 4;
    rowrun *r = &rows[n++];
    r->s = s;
    r->cy = cy;
    r->a = rp.a;
    r->b1 = rp.b + 1;
    if ((rc = run_of(s, j, rp.cx0, rp.a, &r->lo, &r->l1)) != RC_OK ||
        (rc = run_of(s, j, rp.a, rp.b + 1, &r->l1, &r->l2)) != RC_OK ||
        (rc = run_of(s, j, rp.b + 1, rp.cx1 + 1, &r->l2, &r->hi)) != RC_OK)
      return rc;
  }
  *count = n;
  return RC_OK;
}

#if NF_DIFF8
/* 8 words of two bitmaps are equal */
static inline int same8(const uint64_t *a, const uint64_t *b) {
  __m128i x = _mm_setzero_si128();
  for (int i = 0; i < 8; i += 2)
    x = _mm_or_si128(x, _mm_xor_si128(_mm_loadu_si128((const __m128i *)(const void *)(a + i)),
                                      _mm_loadu_si128((const __m128i *)(const void *)(b + i))));
  return _mm_movemask_epi8(_mm_cmpeq_epi8(x, _mm_setzero_si128())) == 0xFFFF;
}
#endif

/*
 * The survey: the new set is every player inside the AOI (the viewer itself aside), as a bitmap, and
 * their records go out (bits_emit); what is in it and not in the old one joined (INFO), what is in the
 * old one and not in it left (LEAVE: the id its slot held).
 */
static int do_survey(ErlNifEnv *env, vctx *c) {
  vstate *vs = c->vs;
  uint64_t *bmn = c->t->bmnew;
  uint32_t nw = (__atomic_load_n(&next_slot, __ATOMIC_RELAXED) + 63) / 64;
  if (nw > MAX_SLOTS / 64) nw = MAX_SLOTS / 64;
  memset(bmn, 0, (size_t)nw * 8);
  if (wscan_on) {
    /* the old set is ~3 KB that no one touched for 4 ticks: its loads overlap the cell walk below */
    const char *p = (const char *)vs->bm;
    for (uint32_t b = 0, n = vs->bm_n * 8; b < n; b += 64) __builtin_prefetch(p + b, 0, 1);
  }
  rowrun rows[MAX_ROWS];
  int nr, rc = rows_plan(env, c, AOI_I, AOI2, rows, &nr);
  if (rc != RC_OK) return rc;
  for (int i = 0; i < nr; i++) {
    const rowrun *r = &rows[i];
    if ((rc = bits_emit(c, r->s, r->cy, r->lo, r->l1, 1, bmn)) != RC_OK ||
        (rc = bits_emit(c, r->s, r->cy, r->l1, r->l2, 0, bmn)) != RC_OK ||
        (rc = bits_emit(c, r->s, r->cy, r->l2, r->hi, 1, bmn)) != RC_OK)
      return rc;
  }
  if ((c->slot >> 6) < nw) bmn[c->slot >> 6] &= ~(1ull << (c->slot & 63));

  const uint8_t(*tb)[ENT] = tab[c->tick & 1];
  if (fuse_on) {
    /* the diff and the store in one pass: a word equal to the old one is neither stored nor looked at again. A
       failure part way leaves the words before it stored, and every join among them is in c->infos (and every
       leave in c->leaves), which is what view_lost takes back. */
    uint32_t on = vs->bm_n;
    if (nw > on && !bm_cover(vs, nw)) return RC_NOMEM;
    uint64_t *bmo = vs->bm;
    uint32_t top = nw > on ? nw : on;
#if NF_DIFF8
    const uint32_t both = nw < on ? nw : on; /* the words both sets have */
#endif
    for (uint32_t w = 0; w < top; w++) {
#if NF_DIFF8
      while (!(w & 7) && w + 8 <= both && same8(bmn + w, bmo + w)) w += 8;
      if (w >= top) break;
#endif
      uint64_t n = w < nw ? bmn[w] : 0, o = bmo[w];
      if (n == o) continue;
      uint64_t joined = n & ~o, left = o & ~n;
      while (joined) {
        uint32_t b = (uint32_t)__builtin_ctzll(joined), slot = w * 64 + b;
        joined &= joined - 1;
        uint32_t id = (uint32_t)ld32(tb[slot]);
        if (!id) { /* freed since the grid was built: not a member, and its records go back out */
          n &= ~(1ull << b);
          drop_records(c->t, slot_id[slot]);
          continue;
        }
        if (!push64(&c->infos, (uint64_t)id << 32 | slot)) return RC_NOMEM;
      }
      while (left) {
        uint32_t slot = w * 64 + (uint32_t)__builtin_ctzll(left);
        left &= left - 1;
        if (!push64(&c->leaves, (uint64_t)slot_id[slot] << 32 | slot)) return RC_NOMEM;
      }
      bmo[w] = n;
    }
    vs->bm_n = nw;
  } else {
    const uint64_t *bmo = vs->bm;
    uint32_t on = vs->bm_n;
    for (uint32_t w = 0; w < nw || w < on; w++) {
      uint64_t n = w < nw ? bmn[w] : 0, o = w < on ? bmo[w] : 0;
      uint64_t joined = n & ~o, left = o & ~n;
      while (joined) {
        uint32_t b = (uint32_t)__builtin_ctzll(joined), slot = w * 64 + b;
        joined &= joined - 1;
        uint32_t id = (uint32_t)ld32(tb[slot]);
        if (!id) { /* freed since the grid was built: not a member, and its records go back out */
          bmn[w] &= ~(1ull << b);
          drop_records(c->t, slot_id[slot]);
          continue;
        }
        if (!push64(&c->infos, (uint64_t)id << 32 | slot)) return RC_NOMEM;
      }
      while (left) {
        uint32_t slot = w * 64 + (uint32_t)__builtin_ctzll(left);
        left &= left - 1;
        if (!push64(&c->leaves, (uint64_t)slot_id[slot] << 32 | slot)) return RC_NOMEM;
      }
    }
    if (!bm_store(vs, bmn, nw)) return RC_NOMEM;
  }
  vs->surveyed = 1;
  vs->last_survey = c->tick;
  vs->last_phase = phase_of(c->tick);
  return RC_OK;
}

/* the ring's entry i, already known to be inside the near ring */
static inline __attribute__((always_inline)) int ring_one(vctx *c, const shard_t *s, uint32_t i) {
  const uint8_t *r = s->recs + (size_t)i * REC;
  uint32_t id = (uint32_t)ld32(r);
  if (id == c->id) return RC_OK;
  const uint8_t *h = s->hot + (size_t)i * HOT;
  if ((uint32_t)ld32(h) >> 31) {
    /* new within the last ticks: maybe not in the set yet */
    vstate *vs = c->vs;
    uint32_t slot = ld16(h + 4);
    if (!bm_get(vs, slot) && (!push64(&c->infos, (uint64_t)id << 32 | slot) || !bm_add(vs, slot))) return RC_NOMEM;
  }
  emit_nc(c->t, r);
  return RC_OK;
}

/* the ring over the entries [lo, hi): each one tested against the near ring (`test`), or known to be inside */
static inline __attribute__((always_inline)) int ring_range(vctx *c, const shard_t *s, int64_t cy, uint32_t lo,
                                                            uint32_t hi, int test) {
  if (!reserve_recs(c->t, hi - lo)) return RC_NOMEM;
  const int64_t ox = c->gx, oy = c->gy - cy * CELL_H;
#if NF_RSEL
  if (test) {
    for (uint32_t b = lo; b < hi; b += 64) {
      uint32_t n = hi - b < 64 ? hi - b : 64;
      const uint8_t *h = s->hot + (size_t)b * HOT;
      uint64_t m = 0;
      for (uint32_t k = 0; k < n; k++) {
        uint32_t p = (uint32_t)ld32(h + (size_t)k * HOT);
        int64_t dx = POS_X(p) - ox, dy = POS_Y(p) - oy;
        m |= (uint64_t)((uint64_t)(dx * dx + dy * dy) <= (uint64_t)NEAR2) << k;
      }
      for (; m; m &= m - 1)
        if (ring_one(c, s, b + (uint32_t)__builtin_ctzll(m)) != RC_OK) return RC_NOMEM;
    }
    return RC_OK;
  }
#endif
  for (uint32_t i = lo; i < hi; i++) {
    if (test) {
      uint32_t p = (uint32_t)ld32(s->hot + (size_t)i * HOT);
      int64_t dx = POS_X(p) - ox, dy = POS_Y(p) - oy;
      if ((uint64_t)(dx * dx + dy * dy) > (uint64_t)NEAR2) continue;
    }
    if (ring_one(c, s, i) != RC_OK) return RC_NOMEM;
  }
  return RC_OK;
}

/* a run of entries wholly inside the ring: copied as it is, except the viewer and the fresh ones */
static int ring_whole(vctx *c, const shard_t *s, int64_t cy, int64_t ca, int64_t cb, uint32_t lo, uint32_t hi) {
  if (lo == hi) return RC_OK;
  if (!NF_NOFRESH || s->nfresh) {
    size_t base = (size_t)(cy >> 4) * NCOL;
    uint32_t f0 = (uint32_t)ld32(s->fresh + 4 * (base + (size_t)ca)), f1 = (uint32_t)ld32(s->fresh + 4 * (base + (size_t)cb));
    if (f1 != f0) return ring_range(c, s, cy, lo, hi, 0);
  }
  if (s->self != SELF_NONE && s->self >= lo && s->self < hi) {
    if (!emit_run(c->t, s->recs + (size_t)lo * REC, s->self - lo) ||
        !emit_run(c->t, s->recs + (size_t)(s->self + 1) * REC, hi - s->self - 1))
      return RC_NOMEM;
    return RC_OK;
  }
  return emit_run(c->t, s->recs + (size_t)lo * REC, hi - lo) ? RC_OK : RC_NOMEM;
}

/* the other ticks: the near ring alone */
static int do_ring(ErlNifEnv *env, vctx *c) {
  rowrun rows[MAX_ROWS];
  int nr, rc = rows_plan(env, c, NEAR_I, NEAR2, rows, &nr);
  if (rc != RC_OK) return rc;
  for (int i = 0; i < nr; i++) {
    const rowrun *r = &rows[i];
    if ((rc = ring_range(c, r->s, r->cy, r->lo, r->l1, 1)) != RC_OK ||
        (rc = ring_whole(c, r->s, r->cy, r->a, r->b1, r->l1, r->l2)) != RC_OK ||
        (rc = ring_range(c, r->s, r->cy, r->l2, r->hi, 1)) != RC_OK)
      return rc;
  }
  return RC_OK;
}

/*
 * The part of a viewer's call that view_bodies and the native sessions (sess_core.c) share:
 * vctx_open (the context, the viewer's busy flag), view_scan (set upkeep, the scan, the delta for
 * view_lost), vctx_close. What each does with the result (terms, or bodies queued on the session)
 * is theirs.
 */
#define VC_BUSY 3 /* vctx_open: another call is working on the viewer */

static int vctx_open(vctx *c, shard_t *chunk, uint32_t slot, uint32_t id, int64_t xi, int64_t yi,
                     int64_t tick) {
  c->xi = xi;
  c->yi = yi;
  c->tick = tick;
  c->id = id;
  c->slot = slot;
  c->chunk = chunk;
  for (int i = 0; i < SHARDS; i++) c->shards[i].loaded = 0;
  c->gx = xi + GRID_OFF;
  c->gy = yi + GRID_OFF;
  c->selfloc = selfloc[tick & 1][slot];
  c->vs = &vsa[slot];
  c->t = &tl;
  if (!tls_init(c->t)) return RC_NOMEM;
  if (atomic_exchange_explicit(&c->vs->busy, 1, memory_order_acquire)) return VC_BUSY;
  vec_init(&c->infos, c->ids_buf[0], 512, 8);
  vec_init(&c->leaves, c->ids_buf[1], 512, 8);
  c->t->rlen = 0;
  return RC_OK;
}

static void vctx_close(vctx *c) {
  vec_free(&c->infos);
  vec_free(&c->leaves);
  atomic_store_explicit(&c->vs->busy, 0, memory_order_release);
}

/* the records land in c->t->rbuf[0..rlen), the INFO and LEAVE ids in c->infos and c->leaves.
   `resurvey`: the viewer's last call was skipped, survey this time. */
static int view_scan(ErlNifEnv *env, vctx *c, int resurvey) {
  vstate *vs = c->vs;
  int64_t tick = c->tick;
  if (vs->owner != c->id) vs_reset(vs, c->id);
  if (resurvey) vs->surveyed = 0;
  /* the caller threw away the result of the call recorded in the delta: take it back */
  if (vs->d_tick >= 0 && atomic_load_explicit(&vs->lost[vs->d_tick & 3], memory_order_acquire) == vs->d_tick) {
    atomic_store_explicit(&vs->lost[vs->d_tick & 3], -1, memory_order_relaxed);
    vs_undo(vs);
  }
  /* not called for half the quarantine: a slot may have been reused, the bits mean nothing */
  if (vs->surveyed && tick - vs->last_survey > QUARANTINE / 2) vs_reset(vs, c->id);
  int64_t phase = phase_of(tick);
  int survey = !vs->surveyed || phase - vs->last_phase >= FAR_EVERY || phase < vs->last_phase ||
               ((c->slot + (uint32_t)phase) & 3) == 0;
  /* a survey tick sends the whole disc, the other ticks the near ring alone */
  int rc = survey ? do_survey(env, c) : do_ring(env, c);
  /* what this call did to the set, for view_lost (a failed call counts as lost at once) */
  if (delta_set(&vs->da, &vs->da_cap, &vs->da_n, (const uint64_t *)c->infos.p, c->infos.len) &&
      delta_set(&vs->dr, &vs->dr_cap, &vs->dr_n, (const uint64_t *)c->leaves.p, c->leaves.len))
    vs->d_tick = tick;
  else
    vs->d_tick = -1, rc = rc ? rc : RC_NOMEM;
  if (rc != RC_OK) {
    if (vs->d_tick >= 0) atomic_store_explicit(&vs->lost[tick & 3], tick, memory_order_release);
    /* the set may be half updated: the next call starts over */
    vs->surveyed = 0;
  }
  return rc;
}

/* where frames go: a list of binaries, or packed into message bodies */
typedef struct {
  int pack;
  ERL_NIF_TERM list; /* newest first */
  vec buf;
  uint32_t count;
} sink;

static void sink_flush(ErlNifEnv *env, sink *s) {
  ERL_NIF_TERM b;
  memcpy(enif_make_new_binary(env, s->buf.len, &b), s->buf.p, s->buf.len);
  s->list = enif_make_list_cell(env, b, s->list);
  s->buf.len = 0;
  s->count = 0;
}

/* room for one frame of n bytes: the pointer to write it at (NULL: out of memory) */
static uint8_t *sink_frame(ErlNifEnv *env, sink *s, size_t n) {
  if (!s->pack) {
    ERL_NIF_TERM b;
    uint8_t *w = enif_make_new_binary(env, n, &b);
    s->list = enif_make_list_cell(env, b, s->list);
    return w;
  }
  if (s->count > 0 && s->buf.len + n > REL_MAX) sink_flush(env, s);
  if (!vec_reserve(&s->buf, n)) return NULL;
  uint8_t *w = s->buf.p + s->buf.len;
  s->buf.len += n;
  s->count++;
  return w;
}


/* a signed position in 1/16 units that is a sane size */
static int get_pos(ErlNifEnv *env, ERL_NIF_TERM t, int64_t *out) {
  ErlNifSInt64 v;
  if (!enif_get_int64(env, t, &v) || v > VIEW_LIMIT || v < -VIEW_LIMIT) return 0;
  *out = v;
  return 1;
}

static ERL_NIF_TERM view_bodies(ErlNifEnv *env, int argc, const ERL_NIF_TERM argv[]) {
  (void)argc;
  vctx c;
  const ERL_NIF_TERM *tabs;
  int arity;
  unsigned slot, id;
  ErlNifSInt64 tick;
  if (!enif_get_tuple(env, argv[0], &arity, &tabs) || arity != SHARDS || !enif_get_uint(env, argv[1], &slot) ||
      slot >= MAX_SLOTS || !enif_get_uint(env, argv[2], &id) || id == 0 || !get_pos(env, argv[3], &c.xi) ||
      !get_pos(env, argv[4], &c.yi) || !enif_get_int64(env, argv[5], &tick) || tick < 0)
    return enif_make_badarg(env);
  shard_t chunk[SHARDS];
  chunk_init(chunk, tabs);
  int rc0 = vctx_open(&c, chunk, slot, id, c.xi, c.yi, tick);
  if (rc0 == RC_NOMEM) return enif_raise_exception(env, enif_make_atom(env, "enomem"));
  if (rc0 == VC_BUSY) return enif_make_badarg(env);

  ERL_NIF_TERM result;
  sink sk;
  uint8_t sink_buf[2048];
  sk.pack = 1;
  sk.list = enif_make_list(env, 0);
  sk.count = 0;
  vec_init(&sk.buf, sink_buf, sizeof sink_buf, 1);

  vstate *vs = c.vs;
  int rc = view_scan(env, &c, 0);
  if (rc != RC_OK) {
    result = rc == RC_BADARG ? enif_make_badarg(env) : enif_raise_exception(env, enif_make_atom(env, "enomem"));
    goto out;
  }

  /* the frames in order: the caller's events, the INFO frames, then the LEAVE frames */
  ERL_NIF_TERM rest = argv[6], head;
  while (enif_get_list_cell(env, rest, &head, &rest)) {
    ErlNifBinary eb;
    if (!enif_inspect_binary(env, head, &eb)) {
      result = enif_make_badarg(env);
      vs->surveyed = 0;
      atomic_store_explicit(&vs->lost[tick & 3], tick, memory_order_release);
      goto out;
    }
    uint8_t *w = sink_frame(env, &sk, eb.size);
    if (!w) {
      result = enif_raise_exception(env, enif_make_atom(env, "enomem"));
      atomic_store_explicit(&vs->lost[tick & 3], tick, memory_order_release);
      goto out;
    }
    memcpy(w, eb.data, eb.size);
  }
  if (!enif_is_empty_list(env, rest)) {
    result = enif_make_badarg(env);
    atomic_store_explicit(&vs->lost[tick & 3], tick, memory_order_release);
    goto out;
  }
  const uint64_t *in = (const uint64_t *)c.infos.p;
  for (size_t i = 0; i < c.infos.len; i++) {
    name_slot *ns = name_find((uint32_t)(in[i] >> 32));
    unsigned len = ns ? atomic_load_explicit(&ns->len, memory_order_acquire) : 0;
    /* No name: the player left and a slow phase 2 ran after the next tick's clear dropped it.
     * Skip its INFO rather than crash the shard: it is gone anyway. */
    if (len == 0) continue;
    uint8_t *w = sink_frame(env, &sk, len);
    if (!w) {
      result = enif_raise_exception(env, enif_make_atom(env, "enomem"));
      atomic_store_explicit(&vs->lost[tick & 3], tick, memory_order_release);
      goto out;
    }
    memcpy(w, ns->frame, len);
  }
  const uint64_t *lv = (const uint64_t *)c.leaves.p;
  size_t nl = c.leaves.len;
  for (size_t s0 = 0; s0 < nl; s0 += LEAVE_CHUNK) {
    size_t e = s0 + LEAVE_CHUNK < nl ? s0 + LEAVE_CHUNK : nl, m = e - s0;
    uint8_t *w = sink_frame(env, &sk, 9 + 4 * m);
    if (!w) {
      result = enif_raise_exception(env, enif_make_atom(env, "enomem"));
      atomic_store_explicit(&vs->lost[tick & 3], tick, memory_order_release);
      goto out;
    }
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
  if (sk.count > 0) sink_flush(env, &sk);
  ERL_NIF_TERM frames;
  enif_make_reverse_list(env, sk.list, &frames);

  size_t k = c.t->rlen / REC;
  ERL_NIF_TERM spans = enif_make_list(env, 0);
  if (k > 0) {
    ERL_NIF_TERM bin;
    memcpy(enif_make_new_binary(env, c.t->rlen, &bin), c.t->rbuf, c.t->rlen);
    spans = enif_make_list1(env, enif_make_tuple2(env, enif_make_uint64(env, k), bin));
  }
  result = enif_make_tuple3(env, spans, enif_make_uint64(env, k), frames);

out:
  vec_free(&sk.buf);
  vctx_close(&c);
  return result;
}

/* the native sessions and the phase 2 chunk (SESS_FUNCS): same shared object, they use the view's state */
#include "sess_core.c"

static ErlNifFunc funcs[] = {SESS_FUNCS, {"view", 7, view_bodies, 0}, {"build", 1, grid_build, 0}, {"reset", 0, reset_all, 0}, {"view_lost", 2, view_lost, 0},   {"slot_alloc", 1, slot_alloc, 0},
                             {"slot_free", 1, slot_free, 0}, {"put_recs", 2, put_recs, 0},
                             {"view_set", 1, view_set, 0}, {"view_wscan", 1, view_wscan, 0}, {"view_fuse", 1, view_fuse, 0}, {"view_pf", 1, view_pf, 0}, {"view_lockb", 1, view_lockb, 0}, {"view_rxpf", 1, view_rxpf, 0}, {"view_cellkey", 1, view_cellkey, 0}, {"view_skew", 1, view_skew, 0},   {"put_name", 2, put_name, 0},
                             {"drop_name", 1, drop_name, 0}, {"name", 1, name_get, 0}};

ERL_NIF_INIT(Elixir.NetherFarm.ViewNif, funcs, load, NULL, NULL, NULL)
