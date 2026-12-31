// SPDX-License-Identifier: GPL-2.0-or-later
// Doom clips from back to front. Between masked walls, fuzzy sprites and
// flying coins, resolve all opaque posts from the front. Record costumes
// in projection order before reversing any paint.
#include <limits.h>
#include <stdint.h>
#include <string.h>
extern void R_DrawVisSprite(vissprite_t *, int, int);
extern void casino_count_pixels(int);

enum { PEER_BATCH = 8192, CLIP_CAPACITY = 131072 };
_Static_assert(PEER_BATCH <= INT_MAX / (SCREENWIDTH * SCREENHEIGHT),
               "pixel counter must cover one batch of opaque guests");
typedef struct {
    vissprite_t *sprite;
    short *floor, *ceiling;
    int owner;
} ClippedPeer;
static ClippedPeer batch[PEER_BATCH];
static int queued_owner = -1;
// Variable-width clips. The left margin keeps the base pointers valid
// for a sprite that starts in the rightmost column of the display.
static short floors[SCREENWIDTH+CLIP_CAPACITY], ceilings[SCREENWIDTH+CLIP_CAPACITY];
static int queued, used, resolving, covered_pixels;

typedef struct { uint16_t lo, end; } PeerRun;
// With touching intervals merged, every other pixel is the most
// fragmented column possible.
static PeerRun visible_runs[SCREENWIDTH][(SCREENHEIGHT+1)/2];
static int run_count[SCREENWIDTH];

static void paint_peer(int peer, int length, int lo, int end) {
    dc_yl = lo;
    dc_yh = end-1;
    if (peer & 2) covered_pixels -= end-lo;
    casino_column(dc_x, lo, end-1, peer);
    casino_post(length);
}

// Union [lo, end) with the sorted, disjoint runs in this column.
// Only gaps between runs need colour, lighting and owner writes.
static void draw_peer_post(int peer, int length) {
    int lo = dc_yl, end = dc_yh+1;
    int x = dc_x, n = run_count[x];
    PeerRun *r = visible_runs[x];
    if (peer & 2) covered_pixels += end-lo;
    int a = 0;
    while (a < n && r[a].end < lo) ++a;
    if (a < n && r[a].lo <= lo && r[a].end >= end) return;
    int b = a, y = lo;
    while (b < n && r[b].lo <= end) {
        if (r[b].lo > y) paint_peer(peer, length, y, r[b].lo);
        y = r[b++].end;
    }
    if (y < end) paint_peer(peer, length, y, end);
    if (a < b && r[a].lo < lo) lo = r[a].lo;
    if (y > end) end = y;
    if (b != a+1 && b < n) memmove(r+a+1, r+b, (n-b)*sizeof(*r));
    r[a] = (PeerRun){lo, end};
    run_count[x] = n+1-(b-a);
}

static void flush_peers(void) {
    if (!queued) return;
    short *floor = mfloorclip, *ceiling = mceilingclip;
    resolving = queued >= 8;
    if (resolving) memset(run_count, 0, sizeof run_count);
    covered_pixels = 0;
    for (int i = 0; i < queued; ++i) {
        ClippedPeer *p = &batch[resolving ? queued-1-i : i];
        vissprite_t *spr = p->sprite;
        mfloorclip = p->floor;
        mceilingclip = p->ceiling;
        queued_owner = p->owner;
        R_DrawVisSprite(spr, spr->x1, spr->x2);
    }
    // Only the passenger bit (2) counts, even when a nearer piece of
    // scenery occludes the entire guest. Restore the skipped coverage.
    casino_count_pixels(covered_pixels);
    mfloorclip = floor;
    mceilingclip = ceiling;
    queued_owner = -1;
    resolving = queued = used = 0;
}

static void clipped_peer(vissprite_t *spr) {
    // Coins use a different painter. Fuzz samples its background, which
    // makes the back-to-front order observable.
    if (spr->patch < 0 || !spr->colormap || detailshift ||
        spr->x1 < 0 || spr->x2 >= SCREENWIDTH || spr->x2 < spr->x1) {
        flush_peers();
        R_DrawVisSprite(spr, spr->x1, spr->x2);
        return;
    }
    // Share Doom's immutable clips for guests clear of every wall.
    int open = mfloorclip == screenheightarray && mceilingclip == negonearray;
    int width = open ? 0 : spr->x2-spr->x1+1;
    if (queued == PEER_BATCH || used+width > CLIP_CAPACITY) flush_peers();
    ClippedPeer *p = &batch[queued++];
    p->sprite = spr;
    p->owner = fit_costume(spr);
    if (open) {
        p->floor = mfloorclip;
        p->ceiling = mceilingclip;
        return;
    }
    int x = spr->x1;
    p->floor = floors + SCREENWIDTH + used - x;
    p->ceiling = ceilings + SCREENWIDTH + used - x;
    used += width;
    size_t bytes = width*sizeof(short);
    memcpy(p->floor+x, mfloorclip+x, bytes);
    memcpy(p->ceiling+x, mceilingclip+x, bytes);
}

// A masked wall may intersect thousands of projected players after its
// last column has already been painted. Preserve the order of live posts.
static int wall_pending(const short *columns, int first, int last) {
    for (int x = first; x <= last; ++x)
        if (columns[x] != SHRT_MAX) return 1;
    return 0;
}

// Doom visits sprites in order of increasing scale. A wall already
// behind the current sprite cannot clip a later one. Keep it only if
// it has columns of a masked texture still to draw.
typedef struct {
    drawseg_t *wall[MAXDRAWSEGS];
    int size;
    fixed_t next;
} ClipList;
static ClipList wall_clips;

static void index_walls(int sprites) {
    wall_clips.size = 0;
    wall_clips.next = 0;
    if (!sprites) return;
    for (drawseg_t *end=ds_p; end!=drawsegs; ) {
        drawseg_t *wall = --end;
        if (wall->silhouette || wall->maskedtexturecol)
            wall_clips.wall[wall_clips.size++] = wall;
    }
}

static ClipList *sprite_walls(const vissprite_t *spr) {
    if (spr->scale >= wall_clips.next) {
        int n = 0;
        for (int i=0; i<wall_clips.size; ++i) {
            drawseg_t *w = wall_clips.wall[i];
            if (w->scale1 < spr->scale && w->scale2 < spr->scale &&
                (!w->maskedtexturecol || !wall_pending(w->maskedtexturecol, w->x1, w->x2)))
                continue;
            wall_clips.wall[n++] = w;
        }
        wall_clips.size = n;
        // Compact once per eighth of the current scale. The exact
        // silhouette test still handles every retained wall.
        wall_clips.next = spr->scale + (spr->scale >> 3);
    }
    return &wall_clips;
}
