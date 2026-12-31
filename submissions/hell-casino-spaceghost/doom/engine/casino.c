// SPDX-License-Identifier: GPL-2.0-or-later
// A browser platform for DoomGeneric. Multiplayer authority belongs to the Nelua server.
#include <emscripten.h>
#include <limits.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "doomgeneric.h"
#include "doomstat.h"
#include "i_system.h"
#include "p_local.h"
#include "i_video.h"
#include "v_video.h"
#include "w_wad.h"
#include "z_zone.h"
#include "am_map.h"

#define WIDTH 640
#define HEIGHT 400
#define PEERS 65536  // server.nelua CAPACITY
#define API EMSCRIPTEN_KEEPALIVE

static uint8_t before_sprites[WIDTH * HEIGHT], sprite_mask[WIDTH * HEIGHT];
// Column-major ownership for the river, walls and visplanes. Zero is
// native paint and 255 is the sky. Never end a plane at an actor's feet.
_Alignas(4) static uint8_t surfaces[WIDTH][HEIGHT];
static int capture_sky, has_sky, capture_surfaces, finishes;
static uint8_t finish;
static uint32_t frame[WIDTH * HEIGHT], palette[256];
static int masked_view, capture_sprites, in_ring, horizon_shift;
static int glass_lights, separate_hand;
#include "wardrobe.h"
int casino_draw_fixture(int type) {
    // These exact map things have sculpted counterparts on the deck.
    // Type 30 marks the old palm sprites, including the former planter
    // in the Glasshouse doorway. Keep every other actor in Doom's pass.
    return !glass_lights || (type != 30 && type != 34 && type != 44 && type != 59 && type != 2028);
}
API void casino_ring(int active, int horizon) {
    in_ring = active;
    horizon_shift = active ? horizon : 0;
}
int casino_private_view(void) { return in_ring; }
int casino_horizon(void) { return horizon_shift; }
static int room_left, room_right, room_south, room_north;
static mobj_t *peers[PEERS];
static int peer_end;
static int peer_pixels, hand_tics;
static int shown[15], seat = 0, in_map = 0;
extern boolean singletics;
extern void AM_Start(void);
extern void P_SetPsprite(player_t *, int, statenum_t);

void DG_Init(void) {}
void DG_SetWindowTitle(const char *title) { (void)title; }
void DG_SleepMs(uint32_t ms) { (void)ms; }
int DG_GetKey(int *down, unsigned char *key) { (void)down; (void)key; return 0; }
uint32_t DG_GetTicksMs(void) { return (uint32_t)emscripten_get_now(); }
// Hide the stock weapon. The hand and indexed cards use the same masked sprite pass.
int casino_seated(void) { return 1; }
static void picture(int x,int y,const char *name,int scale) {
    const uint8_t *src=W_CacheLumpName((char*)name,PU_CACHE);
    const patch_t *p=(const patch_t*)src;
    for(int i=0;i<p->width;i++) {
        const uint8_t *c=src+p->columnofs[i];
        while(c[0]!=255){
            int len=c[1];
            for(int j=0;j<len;j++) {
                int px=x+i*scale, py=y+(c[0]+j)*scale;
                if(px<0 || px+1>=WIDTH || py<0 || py+1>=HEIGHT)continue;
                unsigned off=py*WIDTH+px;
                I_VideoBuffer[off]=c[j+3];
                // Cards keep their printed colours. Only the glove and the
                // chip in hand receive light from the camera position.
                sprite_mask[off] = !seat && glass_lights ? (31 << 3) | 5 : 5;
                if (stitching) cloth[off] = 0;
                if(scale==2){
                    if (stitching) cloth[off+1]=cloth[off+WIDTH]=cloth[off+WIDTH+1]=0;
                    I_VideoBuffer[off+1]=I_VideoBuffer[off+WIDTH]=I_VideoBuffer[off+WIDTH+1]=c[j+3];
                    sprite_mask[off+1]=sprite_mask[off+WIDTH]=sprite_mask[off+WIDTH+1]=5;
                }
            }
            c+=len+4;
        }
    }
}

static void row(int first, int count, int y) {
    for (int i = 0; i < count; i++) {
        int v = shown[first+i];
        if (v < 0) continue;
        char lump[9];
        snprintf(lump, sizeof(lump), "HCC%02d", v);
        picture((160 - (count*23-3)/2 + i*23)*2,y*2,lump,2);
    }
}
API int casino_peer_pixels(void) { return peer_pixels; }
API const uint8_t *casino_sprite_mask(void) { return sprite_mask; }
API const uint8_t *casino_sky(void) { return capture_sky && has_sky ? &surfaces[0][0] : NULL; }
API const uint8_t *casino_floor(void) { return capture_surfaces && finishes ? &surfaces[0][0] : NULL; }
API int casino_finishes(void) { return capture_surfaces ? finishes : 0; }
API void casino_room_bounds(int left, int right, int south, int north) {
    room_left=left; room_right=right; room_south=south; room_north=north;
}
int casino_table_actor(const mobj_t *thing) {
    if (room_left == room_right) return 0;
    int x = thing->x >> FRACBITS, y = thing->y >> FRACBITS;
    if (x < room_left || x > room_right || y < room_south || y > room_north) return 0;
    int type = thing->spawnpoint.type;
    return thing->type == MT_PLAYER || thing->type == MT_PUFF ||
           type == 31 || type == 32 || type == 33 || type == 35;
}
void casino_count_pixels(int length) {
    peer_pixels = peer_pixels > INT_MAX-length ? INT_MAX : peer_pixels+length;
}

#include "facets.h"

// The sky sector sinks below the promenade. A later visplane can paint
// the top of a brass rail over it, including at the very last column.
void casino_plane(int y, int left, int right) {
    if ((!finish && !has_sky && !finishes) || (unsigned)y >= HEIGHT) return;
    if (left < 0) left = 0;
    if (right >= WIDTH) right = WIDTH-1;
    for (int x=left; x<=right; ++x) surfaces[x][y] = finish;
    if (finish) visible_finish(finish);
}

void casino_column(int x, int lo, int hi, int peer) {
    if (x < 0 || x >= WIDTH) return;
    if (lo < 0) lo = 0;
    if (hi >= HEIGHT) hi = HEIGHT-1;
    if (capture_sky && peer < 0 && hi >= lo) {
        memset(&surfaces[x][lo], 255, hi-lo+1);
        has_sky = 1;
    } else if ((has_sky || finishes) && peer == 0 && hi >= lo) {
        // Masked walls belong to the deck. Moving actors have their own layer.
        memset(&surfaces[x][lo], 0, hi-lo+1);
    }
    if (peer >= 0 && (peer & 2) && hi >= lo) {
        casino_count_pixels(hi-lo+1);
    }
    // Mark the painted sky separately so a riverboat can cross the horizon.
    // The path tracer needs both layers. Classic props only need the foreground.
    if (capture_sprites && (peer >= 0 || masked_view)) {
        // Bit 4 keeps the table's occupants, flying coins and hand above its own interior.
        uint8_t layer = peer < 0 ? 2 : (peer & 1) ? 5 : 1;
        // Doom also draws masked walls (the north exit switch) through
        // R_DrawMaskedColumn. Only a sprite has a positive depth tag.
        // Leave walls in the native backdrop underneath the glass.
        if (glass_lights && peer == 0) layer = 0;
        if (peer > 0 && glass_lights) layer |= ((peer >> 2) & 31) << 3;
        if (stitching && peer >= 0) {
            for (int y=lo; y<=hi; y++) {
                sprite_mask[y*WIDTH+x] = layer;
                cloth[y*WIDTH+x] = peer >> 8;
            }
        } else {
            for (int y=lo; y<=hi; y++) sprite_mask[y*WIDTH+x] = layer;
        }
    }
}
void casino_begin_view(void) {
    peer_pixels = costumes = 0;
    if (has_sky || finishes) memset(surfaces, 0, sizeof(surfaces));
    facets = finish = has_sky = finishes = 0;
    if (stitching) memset(cloth,0,sizeof(cloth));
    if (capture_sprites) memset(sprite_mask,0,sizeof(sprite_mask));
}
// Let a display-resolution compositor follow the same Doom tics as HCHAND.
API int casino_hand(void) {
    if (seat || in_ring || in_map) return 0;
    return hand_tics ? 2 : 1;
}
void casino_mask(int sprites_drawn) {
    if (!sprites_drawn) {
        if (capture_sprites && (stitching || !glass_lights))
            memcpy(before_sprites, I_VideoBuffer, sizeof(before_sprites));
        return;
    }
    if (!separate_hand && casino_hand()) picture(438,264,hand_tics ? "HCHAND1":"HCHAND0",1);
    if (seat > 1) {
        row(0, seat == 3 ? 5 : 2, 43);
        if (seat == 2) row(5, 5, 77);
        row(10, seat == 3 ? 5 : 2, 113);
    }
    if (!capture_sprites) return;
    if (stitching) {
        // The sharper cutout can expose a sliver of the native backing
        // between moving legs. Restore only the pixels we will replace.
        if (costumes > CLOSE_ACTORS) {
            select_costumes();
        } else {
            for (int i = 0; i < WIDTH*HEIGHT; i++)
                if (cloth[i]) I_VideoBuffer[i] = before_sprites[i];
        }
    } else if (!glass_lights) {
        for (int i = 0; i < WIDTH*HEIGHT; i++)
            sprite_mask[i] |= before_sprites[i] != I_VideoBuffer[i];
    }
}
void DG_DrawFrame(void) {}
void casino_palette(int i, int r, int g, int b) {
    palette[i] = 0xff000000u | ((unsigned)b << 16) | ((unsigned)g << 8) | (unsigned)r;
}
void casino_present(void) {
    if (masked_view) {
        for (int i = 0; i < WIDTH*HEIGHT; i++) frame[i] = sprite_mask[i] ? palette[I_VideoBuffer[i]] : 0;
    } else {
        for (int i = 0; i < WIDTH*HEIGHT; i++) frame[i] = palette[I_VideoBuffer[i]];
    }
}
API void casino_boot(void) {
    static char *args[] = {"hellcasino","-iwad","/doom2.wad","-warp","1","-skill","2","-nosound",NULL};
    for (int i = 0; i < 15; i++) shown[i] = -1;
    singletics = true;
    wipegamestate = GS_LEVEL;
    doomgeneric_Create(8, args);
}
API int casino_tick(void) {
    extern void casino_advance_coins(void);
    // Only the four running animation states have a clock. Network peers
    // belong to the BSP sector lists, outside Doom's physics and AI.
    for (int i = 0; i < peer_end; ++i) {
        mobj_t *mo = peers[i];
        if (mo && mo->tics > 0 && --mo->tics == 0) P_SetMobjState(mo, mo->state->nextstate);
    }
    if(hand_tics) hand_tics--;
    casino_advance_coins();
    doomgeneric_Tick();
    return gamestate == GS_LEVEL && players[consoleplayer].mo != NULL;
}
// Mode 1 returns the clipped foreground for the tracer. Mode 2 keeps the
// classic framebuffer and captures the same foreground for world billboards.
API uint32_t *casino_frame(int mode) {
    extern void D_Display(void);
    // Flag 4 enables material lighting. Flag 8 outsources only the overlay.
    glass_lights = mode & 4;
    separate_hand = mode & 8;
    stitching = glass_lights && (mode & 16) && !in_map && in_ring <= 0;
    // Bits 5 through 8 correspond to Doom's four translation ramps.
    liveries = ((unsigned)mode >> 5) & 15;
    coin_sheet = mode & 512;
    costumes = 0;
    masked_view = (mode & 3) == 1;
    capture_sprites = (mode & 3) != 0;
    // The automap can skip R_ClearPlanes. Neither view mask applies there.
    // The private quays use the same MAP01 planes, including a shifted horizon.
    capture_sky = (mode & 2048) && !in_map && !seat;
    capture_surfaces = (mode & 4096) && !in_map && !seat;
    // The compositor can request wider coverage without receiving more poses.
    costume_limit = capture_sprites && (mode & 1024) ? CANDIDATE_ACTORS : CLOSE_ACTORS;
    D_Display();
    return frame;
}
API void casino_table(int mode) { seat = mode; }
API void casino_card(int slot, int id) {
    if (slot >= 0 && slot < 15) shown[slot] = id == 255 ? 52 : id >= 0 && id < 52 ? id : -1;
}
static void locate(mobj_t *mo, int x, int y) {
    fixed_t fx = x * FRACUNIT, fy = y * FRACUNIT;
    if (mo->subsector) {
        if (mo->x == fx && mo->y == fy) return;
        P_UnsetThingPosition(mo);
    }
    mo->x = fx; mo->y = fy;
    P_SetThingPosition(mo);
    mo->z = mo->floorz = mo->subsector->sector->floorheight;
    mo->ceilingz = mo->subsector->sector->ceilingheight;
}
API int casino_pose(int x, int y, double degrees) {
    player_t *p = &players[consoleplayer];
    if (!p->mo || gamestate != GS_LEVEL) return 41;
    locate(p->mo, x, y);
    p->mo->angle = (angle_t)((uint64_t)(fmod(degrees + 720.0,360.0) * (4294967296.0/360.0)));
    return (p->mo->z + p->viewheight) / FRACUNIT;
}
API int casino_capacity(void) { return PEERS; }
API void casino_peer(int slot, int x, int y, int active, unsigned int color) {
    if (gamestate != GS_LEVEL || slot < 0 || slot >= PEERS) return;
    mobj_t *mo = peers[slot];
    if (!active) {
        if (!mo) return;
        P_UnsetThingPosition(mo);
        free(mo);
        peers[slot] = NULL;
        while (peer_end && !peers[peer_end-1]) --peer_end;
        return;
    }
    if (!mo) {
        // Visual proxies can outgrow Doom's fixed zone. Allocate on demand
        // and unlink immediately on LEAVE, even between two Doom tics.
        mo = calloc(1, sizeof(*mo));
        if (!mo) I_Error("Out of memory adding a passenger");
        mo->type = MT_PLAYER;
        mo->info = &mobjinfo[MT_PLAYER];
        mo->flags = MF_NOBLOCKMAP | ((color & 3) << MF_TRANSSHIFT);
        mo->angle = ANG270;
        P_SetMobjState(mo, S_PLAY);
        locate(mo, x, y);
        peers[slot] = mo;
        if (slot >= peer_end) peer_end = slot + 1;
    } else if (mo->x != x * FRACUNIT || mo->y != y * FRACUNIT) {
        mo->angle = R_PointToAngle2(mo->x, mo->y, x * FRACUNIT, y * FRACUNIT);
        if (mo->state == &states[S_PLAY]) P_SetMobjState(mo, S_PLAY_RUN1);
        locate(mo, x, y);
    } else if (mo->state >= &states[S_PLAY_RUN1] && mo->state <= &states[S_PLAY_RUN4]) P_SetMobjState(mo, S_PLAY);
}
enum { COIN_TICS = 17 };
struct coin { mobj_t *mo; int ax, ay, bx, by, age, end_height; };
static struct coin coins[16];
static unsigned next_coin;
enum { DIE = 128 };
static uint8_t die[DIE * DIE];
static int minted;
API uint8_t *casino_die(void) {
    minted = 1;
    return die;
}
int casino_tip_patch(const mobj_t *mo, int patch) {
    if (minted && glass_lights) {
        for (int i = 0; i < 16; ++i)
            if (mo == coins[i].mo) return -1 - coins[i].age;
    }
    return patch;
}

// A gilded cylinder spins once in 16 tics. The face and reeded edge
// occupy the original PUFF sprite bounds. Doom supplies wall clipping,
// sprite order, depth and the same parabolic trajectory on either deck.
void casino_draw_tip(const vissprite_t *vis, int center, const short *top,
                     const short *bottom, int peer) {
    if (vis->scale <= 0) return;
    const float angle = (-1 - vis->patch) * (3.14159265f/8);
    const float face = fabsf(cosf(angle)), rim = .116f*sinf(angle);
    const float scale = (float)vis->scale / FRACUNIT;
    const float mid = (float)center/FRACUNIT + (4.0f - (float)vis->texturemid/FRACUNIT)*scale;
    const float height = scale * 3.76f;
    const int low = (int)fmaxf(0, ceilf(mid-height-.5f));
    const int high = (int)fminf(HEIGHT-1, floorf(mid+height-.5f));
    for (int x = vis->x1; x <= vis->x2 && x < WIDTH; ++x) {
        if (x < 0) continue;
        const float u = ((vis->startfrac + (x-vis->x1+.5f)*vis->xiscale)/FRACUNIT-3.5f)/3.35f;
        const float edge = fmaxf(0, fabsf(u)-fabsf(rim));
        const float a = face < .01f ? 2 : (u+rim)/face;
        const int first = top[x] >= low ? top[x]+1 : low;
        const int last = bottom[x] <= high ? bottom[x]-1 : high;
        int lo = HEIGHT, hi = -1;
        for (int y = first; y <= last; ++y) {
            const float b = (y+.5f-mid)/height;
            const float r2 = 1-b*b;
            if (edge*edge > face*face*r2) continue;
            int color = (y+vis->patch) & 2 ? 162 : 164;
            if (a*a < r2) {
                unsigned i = (unsigned)((a+1)*(DIE/2)), j = (unsigned)((b+1)*(DIE/2));
                if (i < DIE && j < DIE) color = die[j*DIE+i];
            }
            I_VideoBuffer[y*WIDTH+x] = color;
            if (y < lo) lo = y;
            hi = y;
        }
        if (lo <= hi) casino_column(x,lo,hi,peer);
    }
}

API void casino_toss(int ax, int ay, int bx, int by, int local, int ground) {
    if (gamestate != GS_LEVEL) return;
    double dx = bx - ax, dy = by - ay, distance = hypot(dx, dy);
    if (distance < 1) return;
    if (local) hand_tics = 9;
    struct coin *c = &coins[next_coin++ % 16];
    if (c->mo) P_RemoveMobj(c->mo);

    // Start at the extended right hand. A close recipient shortens the reach.
    double forward = fmin(30.0, distance * 0.35);
    double right = fmin(14.0, distance * 0.2);
    c->ax = ax + lround((dx * forward + dy * right) / distance);
    c->ay = ay + lround((dy * forward - dx * right) / distance);
    c->bx = bx;
    c->by = by;
    c->age = 0;
    c->end_height = ground ? 2 : 39;
    c->mo = P_SpawnMobj(c->ax * FRACUNIT, c->ay * FRACUNIT, ONFLOORZ, MT_PUFF);
    c->mo->z += 27 * FRACUNIT;
    c->mo->flags |= MF_NOGRAVITY;
    c->mo->tics = -1;
}
void casino_advance_coins(void) {
    for (unsigned i = 0; i < 16; i++) {
        struct coin *c = &coins[i];
        if (!c->mo) continue;
        int t = ++c->age;
        if (t > COIN_TICS) {
            P_RemoveMobj(c->mo);
            c->mo = NULL;
            continue;
        }
        locate(c->mo, c->ax + (c->bx - c->ax) * t / COIN_TICS,
                      c->ay + (c->by - c->ay) * t / COIN_TICS);
        int height = 27 + (c->end_height - 27) * t / COIN_TICS + t * (COIN_TICS - t) / 4;
        c->mo->z = c->mo->subsector->sector->floorheight + height * FRACUNIT;
        c->mo->frame = (t / 2) % 4 | FF_FULLBRIGHT;
    }
}
API void casino_map(int open) {
    if (gamestate != GS_LEVEL || !!open == in_map) return;
    if (open) AM_Start(); else AM_Stop();
    in_map = !!open;
}
