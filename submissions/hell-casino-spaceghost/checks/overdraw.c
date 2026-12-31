// Verify the opaque sprite pass against Doom's back-to-front overwrite order.
// Use small stand-ins for Doom's column and sprite callbacks.
#include <assert.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { SCREENWIDTH = 80, SCREENHEIGHT = 400, MAXDRAWSEGS = 8 };
typedef struct {
    int x1, x2, patch, colormap, mobjflags;
    int id, y, height, scale;
    int startfrac, xiscale;
} vissprite_t;
typedef int fixed_t;
typedef struct {
    int x1, x2, scale1, scale2, silhouette;
    short *maskedtexturecol;
} drawseg_t;
static drawseg_t drawsegs[MAXDRAWSEGS], *ds_p;
static short negonearray[SCREENWIDTH], screenheightarray[SCREENWIDTH];
static int casino_remaining, detailshift;
static int dc_x, dc_yl, dc_yh;
static short top[SCREENWIDTH], bottom[SCREENWIDTH], *mfloorclip = bottom, *mceilingclip = top;
static int expected[SCREENWIDTH][SCREENHEIGHT], actual[SCREENWIDTH][SCREENHEIGHT];
static int hidden, drawn, original, current;
static void casino_post(int);
static void casino_column(int, int, int, int);
static int registered, passengers;

static int fit_costume(vissprite_t *s) {
    ++registered;
    assert(s->id == registered);
    // Simulate both a cold sheet and a ready sheet near the camera.
    return casino_remaining <= 64 && s->id % 3 ? s->id : 0;
}
#include "../doom/engine/overdraw.h"
enum { FRACBITS = 16, FRACUNIT = 1<<FRACBITS };
typedef uint8_t byte;
typedef struct { int columnofs[2]; byte data[17]; } patch_t;
static fixed_t sprtopscreen, spryscale, dc_texturemid;
static int casino_peer_column;
static byte *dc_source;
#define LONG(x) (x)
#include "../doom/engine/posts.h"

void casino_count_pixels(int n) {
    assert(n >= 0);
    hidden += n;
}

static void casino_column(int x, int a, int b, int peer) {
    assert(x == dc_x && a == dc_yl && b == dc_yh && peer == current);
    if (peer & 2) drawn += b-a+1;
}

static void casino_post(int length) {
    assert(length == 1);
    assert(dc_yl >= 0 && dc_yl <= dc_yh && dc_yh < SCREENHEIGHT);
    for (int y=dc_yl; y<=dc_yh; ++y) actual[dc_x][y] = current;
}

static void post(int a, int b, int reference) {
    if (a <= mceilingclip[dc_x]) a = mceilingclip[dc_x] + 1;
    if (b >= mfloorclip[dc_x]) b = mfloorclip[dc_x] - 1;
    if (a > b) return;
    if (reference) {
        if (current & 2) original += b-a+1;
        for (int y=a; y<=b; ++y) expected[dc_x][y] = current;
    } else {
        dc_yl = a;
        dc_yh = b;
        if (resolving) draw_peer_post(current, 1);
        else {
            casino_column(dc_x, a, b, current);
            casino_post(1);
        }
    }
}

static void sprite(vissprite_t *s, int reference) {
    // Distinguish the paint order of every sprite while matching Doom's
    // separate passenger bit. Opaque scenery must never inflate the counter.
    current = 4*s->id | ((s->mobjflags >> 29) & 3);
    for (dc_x=s->x1; dc_x<=s->x2; ++dc_x) {
        int y = s->y, h = s->height;
        // Independent opaque posts, with holes and single-pixel details.
        if (s->id % 2 && h > 4) {
            post(y, y+1, reference);
            post(y+4, y+h-1, reference);
        } else post(y, y+h-1, reference);
    }
}

void R_DrawVisSprite(vissprite_t *s, int a, int b) {
    assert(s->x1 == a && s->x2 == b);
    int owner = queued_owner >= 0 ? queued_owner : fit_costume(s);
    assert(owner == (passengers - s->id < 64 && s->id % 3 ? s->id : 0));
    sprite(s, 0);
}

static unsigned roll(unsigned n) {
    static uint32_t state = 123;
    state = 1664525*state + 1013904223;
    return (state >> 7) % n;
}

// Sample each integer screen row against the unrounded post bounds.
// Use both orientations and leave holes between opaque posts.
static void projected(void) {
    patch_t patch = {
        {offsetof(patch_t,data), offsetof(patch_t,data)+11},
        {0,1,0,7,0, 5,1,0,8,0, 255, 2,1,0,9,0, 255}
    };
    memset(expected, 0, sizeof expected);
    memset(actual, 0, sizeof actual);
    memset(run_count, 0, sizeof run_count);
    covered_pixels = drawn = 0;
    mfloorclip = bottom;
    mceilingclip = top;
    int total = 0;
    for (int i=1; i<=128; ++i) {
        vissprite_t s = {.x1=7, .x2=70, .xiscale=FRACUNIT/32};
        if (i%2) {
            s.startfrac = 2*FRACUNIT-1;
            s.xiscale = -s.xiscale;
        }
        sprtopscreen = (int)roll(450*FRACUNIT) - 70*FRACUNIT;
        spryscale = (int)roll(83*FRACUNIT)+1;
        dc_texturemid = 42*FRACUNIT;
        for (int x=s.x1; x<=s.x2; ++x) {
            top[x] = (int)roll(100)-1;
            bottom[x] = SCREENHEIGHT - (int)roll(100);
            const int col = (x-s.x1>=32) ^ (i%2);
            for (int y=top[x]+1; y<bottom[x]; ++y) {
                int delta = y*FRACUNIT - sprtopscreen;
                if (delta<0) continue;
                int row = delta/spryscale;
                if (col ? row!=2 : row!=0 && row!=5) continue;
                if (i & 2) ++total;
                if (!expected[x][y]) expected[x][y] = i;
            }
        }
        casino_peer_column = current = i;
        draw_peer_sprite(&s, &patch);
        assert(dc_texturemid==42*FRACUNIT && dc_x==s.x2+1);
    }
    assert(!memcmp(expected,actual,sizeof expected));
    assert(covered_pixels>0 && total==covered_pixels+drawn);
}

static void check(int n, int mode) {
    passengers = n;
    registered = 0;
    vissprite_t *v = calloc(n, sizeof(*v));
    assert(v);
    for (int i=0; i<n; ++i) {
        int x = roll(SCREENWIDTH);
        v[i] = (vissprite_t){x,x+(int)roll(SCREENWIDTH-x),0,1,0x40000000,
                             i+1,(int)roll(600)-100,1+(int)roll(256), i, 0, 0};
        if (mode == 1) {
            v[i].y = (i < 200) ? 0 : 2*(i%200);
            v[i].height = i < 200 ? SCREENHEIGHT : 1;
            v[i].x1 = v[i].x2 = 0;
        }
        if (mode == 2) {
            if (i % 53 == 15) v[i].mobjflags = 0;
            if (i % 71 == 34) v[i].patch = -1;
            if (i % 79 == 63) v[i].colormap = 0;
            if (i % 337 == 203) flush_peers();
        }
        if (mode == 4) v[i].mobjflags = (i%3 == 0 ? 0x40000000 : i%3 == 1 ? 0x20000000 : 0);
        if (mode == 3) {
            v[i].x1=0; v[i].x2=SCREENWIDTH-1;
            v[i].y=0; v[i].height=SCREENHEIGHT;
        }
        for (int j=v[i].x1; j<=v[i].x2; ++j) {
            top[j] = mode % 2 ? -1 : (int)roll(120)-1;
            bottom[j] = mode % 2 ? SCREENHEIGHT : SCREENHEIGHT-roll(110);
        }
        mceilingclip = mode % 2 ? negonearray : top;
        mfloorclip = mode % 2 ? screenheightarray : bottom;
        casino_remaining = n-i;
        sprite(&v[i],1);
        clipped_peer(&v[i]);
        assert(mceilingclip == (mode % 2 ? negonearray : top));
        assert(mfloorclip == (mode % 2 ? screenheightarray : bottom));
        assert(casino_remaining == n-i);
    }
    flush_peers();
    assert(registered == n && queued_owner == -1);
    assert(!queued && !resolving && hidden+drawn==original);
    assert(!memcmp(expected,actual,sizeof expected));
    free(v);
}

static void walls(void) {
    short glass[4] = {0, 0, SHRT_MAX, 4};
    drawsegs[0] = (drawseg_t){.silhouette=1, .scale1=10, .scale2=30};
    drawsegs[1] = (drawseg_t){.scale1=200, .scale2=150};
    drawsegs[2] = (drawseg_t){2, 3, 7, 6, 0, glass};
    drawsegs[3] = (drawseg_t){.silhouette=1, .scale1=60, .scale2=80};
    ds_p = drawsegs+4;
    index_walls(4);
    ClipList *c = sprite_walls(&(vissprite_t){.scale=30});
    assert(c->size==3 && c->wall[0]==drawsegs+3 && c->wall[1]==drawsegs+2 && c->wall[2]==drawsegs);
    c = sprite_walls(&(vissprite_t){.scale=50});
    assert(c->size==2 && c->wall[1]==drawsegs+2);
    glass[3] = SHRT_MAX;
    c = sprite_walls(&(vissprite_t){.scale=60});
    assert(c->size==1 && c->wall[0]==drawsegs+3);
    assert(sprite_walls(&(vissprite_t){.scale=100})->size==0);
}

int main(void) {
    walls();
    for (int x=0; x<SCREENWIDTH; ++x) {
        negonearray[x] = -1;
        screenheightarray[x] = SCREENHEIGHT;
    }
    const int sizes[] = {1,7,8,63,64,65,71,72,127,128,511,512,576,577,1089,4096,4161,PEER_BATCH,PEER_BATCH+1};
    for (unsigned i=0; i<sizeof sizes/sizeof *sizes; ++i)
        for (int j=0; j<5; ++j) check(sizes[i], j);
    assert(hidden>0);
    projected();
    printf("Clipped sprite order matches for %d pixels, %d hidden.\n", original, hidden);
}
