// SPDX-License-Identifier: GPL-2.0-or-later
// Reuse Doom's actual patch, facing, pose, order and wall clips. Keep the
// native pixels too. A failed atlas load or a large crowd can always fall
// back to those pixels without missing a visitor.
#define CLOSE_ACTORS 64
#define CANDIDATE_ACTORS 255
typedef struct {
    int32_t pose, first, last, start, inverse, scale, top, east, north, feet;
    uint32_t clips[WIDTH];
} Costume;
_Static_assert(sizeof(Costume) == (10+WIDTH)*4, "wardrobe.js stride");
static Costume wardrobe[CANDIDATE_ACTORS];
static uint8_t cloth[WIDTH*HEIGHT];
static int stitching, costumes, coin_sheet, costume_limit;
static unsigned liveries;

API int casino_costumes(void) { return costumes; }
API const Costume *casino_wardrobe(void) { return wardrobe; }
API const uint8_t *casino_cloth(void) { return cloth; }

// Atlas order also appears in doom/lantern/wardrobe.py.
static int costume_pose(const char *name, int flags) {
    if (!memcmp(name, "PLAY", 4)) {
        int view = name[5]-'1';
        if (view < 0 || view >= 5 || name[4] < 'A' || name[4] > 'G') return -1;
        int step = (flags & 0x10000000) && name[4] <= 'D' ? 1+name[4]-'A' : 0;
        int color = (flags & MF_TRANSLATION) >> MF_TRANSSHIFT;
        return 12+25*color+step*5+view;
    }
    static const char staff[][7] = {
        "CBRAA0", "COL3A0", "COL2A0", "COL4A0", "POL5A0", "POL1A0",
        "POL4A0", "POL2A0", "COL6A0", "ELECA0", "TRE1A0", "SMITA0"
    };
    for (int i=0; i<12; i++) if (!memcmp(staff[i], name, 6)) return i;
    return -1;
}

int casino_costume(const vissprite_t *vis, int lump, int remaining,
                   int center, const short *top, const short *bottom) {
    if (!stitching || !remaining || remaining > costume_limit || costumes >= costume_limit ||
        vis->scale < FRACUNIT/8 || !vis->xiscale || !vis->colormap ||
        vis->x1 < 0 || vis->x1 > vis->x2 || vis->x2 >= WIDTH) return 0;
    // A negative patch carries the toss age. The front and back are
    // struck with the same die, so a half turn covers every pose.
    int pose;
    if (vis->patch < 0) {
        if (!coin_sheet) return 0;
        pose = 112 + ((-1-vis->patch) & 7);
    } else {
        pose = costume_pose(lumpinfo[lump].name, vis->mobjflags);
    }
    if (pose < 0) return 0;
    Costume *c = &wardrobe[costumes++];
    c->pose = pose;
    // Announce the requested livery even on a cold visit. Returning no
    // owner keeps this player in Doom's clipped native foreground until
    // the browser has decoded the matching sheet.
    if (pose >= 12 && pose < 112 && !(liveries & (1u << ((pose-12)/25)))) return 0;
    c->first = vis->x1;
    c->last = vis->x2;
    c->start = vis->startfrac;
    c->inverse = vis->xiscale;
    c->scale = vis->scale;
    c->top = center - ((int64_t)vis->texturemid * vis->scale >> FRACBITS);
    c->east = vis->gx;
    c->north = vis->gy;
    c->feet = vis->gz;
    for (int x=c->first; x<=c->last; ++x)
        c->clips[x] = (uint16_t)(top[x]+1) | ((uint32_t)(uint16_t)bottom[x] << 16);
    return costumes;
}

// Up to 255 candidate IDs fit in the native owner byte. The display layer
// still has a budget of 64 poses. Rank by the pixels left after walls and
// nearer guests, then remap in the original order for the high-res pass.
static void select_costumes(void) {
    // Adjacent pixels often belong to the same pose. Four counters let
    // a long stretch of one colour accumulate independently.
    _Static_assert(WIDTH % 4 == 0, "complete four-pixel groups");
    int counts[4][256] = {{0}};
    int *pixels = counts[0];
    for (int i = 0; i < WIDTH*HEIGHT; i += 4) {
        ++counts[0][cloth[i]];
        ++counts[1][cloth[i+1]];
        ++counts[2][cloth[i+2]];
        ++counts[3][cloth[i+3]];
    }
    for (int k = 1; k <= costumes; ++k)
        pixels[k] += counts[1][k] + counts[2][k] + counts[3][k];

    // Prioritize a visible member of staff or a coin in flight. Keep a
    // request for every missing coat colour even before it has an owner.
    unsigned ready = liveries;
    for (int k = costumes; k; --k) {
        int pose = wardrobe[k-1].pose;
        if (pose < 12 || pose >= 112) {
            if (pixels[k]) pixels[k] += WIDTH*HEIGHT;
        } else {
            unsigned bit = 1u << ((pose-12)/25);
            if (!(ready & bit)) pixels[k] = 2*WIDTH*HEIGHT;
            ready |= bit;
        }
    }

    // Prefer the nearer pose at equal coverage. Fill spare slots with
    // the closest hidden actors so their sheets are ready for a turn.
    for (int i = 0; i < CLOSE_ACTORS; ++i) {
        int best = 1;
        for (int k = 2; k <= costumes; ++k)
            if (pixels[k] >= pixels[best]) best = k;
        pixels[best] = -1;
    }
    uint8_t remap[256] = {0};
    int n = 0;
    for (int k = 1; k <= costumes; ++k) {
        if (pixels[k] >= 0) continue;
        if (k != n+1) wardrobe[n] = wardrobe[k-1];
        remap[k] = ++n;
    }
    costumes = n;
    for (int i = 0; i < WIDTH*HEIGHT; ++i) {
        cloth[i] = remap[cloth[i]];
        if (cloth[i]) I_VideoBuffer[i] = before_sprites[i];
    }
}
