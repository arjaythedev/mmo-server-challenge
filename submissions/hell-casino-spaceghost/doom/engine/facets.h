// SPDX-License-Identifier: GPL-2.0-or-later
// Surface descriptors for the shaded deck. Each code fits in Doom's
// existing byte mask. Reuse coplanar walls across BSP splits and leave
// unfamiliar textures in native paint. Zero keeps native paint. 255 marks sky.
#include "r_data.h"

typedef struct {
    uint8_t material, axis;
    int16_t position;
} Facet;
_Static_assert(sizeof(Facet) == 4, "one RGBA8UI texel per facet");
enum { EAST, NORTH, GROUND, OVERHEAD };
enum {
    TEAK = 1, PARQUET, MARBLE, SILK, DAMASK, IRON,
    MAHOGANY, ROSEWOOD, COFFER, GLASS, TRANSOM
};

static Facet palette3d[256];
static int facets;
static uint8_t edges[3];

API const Facet *casino_facets(void) { return palette3d; }

static uint8_t facet(int material, int axis, int intercept) {
    if (!material || intercept % FRACUNIT) return 0;
    int position = intercept / FRACUNIT;
    for (int i=1; i<=facets; ++i) {
        Facet *q = &palette3d[i];
        if (q->material == material && q->axis == axis && q->position == position) return i;
    }
    if (facets == 254) return 0;
    palette3d[++facets] = (Facet){material,axis,position};
    return facets;
}

static void visible_finish(uint8_t id) {
    finishes |= 1 << (palette3d[id].material-1);
}

// Identify each flat once, before R_MapPlane starts sending its spans.
void casino_finish(int lump, int height, int eye) {
    static const char names[][8] = {
        "HCPLANK", "HCPARQ", "HCTILE", "HCRUNNER", "HCDAMASK", "HCIRON"
    };
    finish = 0;
    if (!capture_surfaces) return;
    const char *name = lumpinfo[lump].name;
    if (height >= eye) {
        if (!memcmp(name,"HCCOFF",7)) finish = facet(COFFER,OVERHEAD,height);
        if (!memcmp(name,"HCGLASS",8)) finish = facet(GLASS,OVERHEAD,height);
        if (!memcmp(name,"HCIRON",7)) finish = facet(IRON,OVERHEAD,height);
        return;
    }
    // These are the two stepped landings of the extraction lift.
    // The medallion and brass rings are individual SPZ inlays.
    if (in_ring && (!memcmp(name,"HCWHEEL",8) || !memcmp(name,"HCSEAL",7))) {
        finish = facet(PARQUET,GROUND,height);
        return;
    }
    for (unsigned i=0; i<sizeof(names)/sizeof(*names); ++i) {
        if (!memcmp(name,names[i],8)) {
            finish = facet(i+1,GROUND,height);
            break;
        }
    }
}

// The two wall-length transoms occupy the sides of raised steps in
// MAP01. Keep the other pictures, moving switches and game labels intact.
void casino_edge(line_t *line, int middle, int top, int bottom) {
    static int wood, panel, iron, glass[3], ready;
    // The packing cases in doom/basin.py keep their relief, numbers
    // and diagonal braces. Only replace their underlying paint.
    static const char *const cases[] = {
        "CEMENT5", "ROCKRED2", "PANEL4", "CEMENT3", "ROCK4", "MODWALL1", "ROCK5"
    };
    static const int finish_id[] = {
        MAHOGANY, ROSEWOOD, ROSEWOOD, IRON, MAHOGANY, IRON, MAHOGANY
    };
    static int crate[sizeof(cases)/sizeof(*cases)];
    if (!capture_surfaces) return;
    if (!ready) {
        wood = R_CheckTextureNumForName("WOOD10");
        panel = R_CheckTextureNumForName("PANEL3");
        iron = R_CheckTextureNumForName("METAL2");
        glass[0] = R_CheckTextureNumForName("MARBLE1");
        glass[1] = R_CheckTextureNumForName("MARBLE2");
        glass[2] = R_CheckTextureNumForName("MARBLE3");
        for (unsigned i=0; i<sizeof(cases)/sizeof(*cases); ++i)
            crate[i] = R_CheckTextureNumForName(cases[i]);
        ready = 1;
    }
    edges[0] = edges[1] = edges[2] = 0;
    if (line->dx && line->dy) return;
    int axis = line->dx ? NORTH : EAST;
    int intercept = axis == NORTH ? line->v1->y : line->v1->x;
    int textures[3] = {middle,top,bottom};
    for (int i=0; i<3; ++i) {
        int t = textures[i];
        if (t <= 0) continue;
        int m = t == wood ? MAHOGANY : t == panel ? ROSEWOOD : t == iron ? IRON : 0;
        if (in_ring && !m) {
            for (unsigned i=0; i<sizeof(crate)/sizeof(*crate); ++i)
                if (t == crate[i]) { m = finish_id[i]; break; }
        }
        if (!in_ring && axis == NORTH && (intercept == 288*FRACUNIT || intercept == 320*FRACUNIT)
            && (t == glass[0] || t == glass[1] || t == glass[2])) m = TRANSOM;
        edges[i] = facet(m,axis,intercept);
    }
}

void casino_wall(int x, int lo, int hi, int part) {
    if (!capture_surfaces || !edges[part] || (unsigned)x >= WIDTH) return;
    if (lo < 0) lo = 0;
    if (hi >= HEIGHT) hi = HEIGHT-1;
    if (hi < lo) return;
    memset(&surfaces[x][lo], edges[part], hi-lo+1);
    visible_finish(edges[part]);
}
