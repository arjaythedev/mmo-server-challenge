// SPDX-License-Identifier: GPL-2.0-or-later
// A browser platform for DoomGeneric. Multiplayer authority belongs to the Nelua server.
#include <emscripten.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include "doomgeneric.h"
#include "doomstat.h"
#include "p_local.h"
#include "i_video.h"
#include "v_video.h"
#include "w_wad.h"
#include "z_zone.h"
#include "am_map.h"

#define WIDTH 640
#define HEIGHT 400
#define PEERS 1024
#define API EMSCRIPTEN_KEEPALIVE

static uint8_t before_sprites[WIDTH * HEIGHT], sprite_mask[WIDTH * HEIGHT];
static uint32_t frame[WIDTH * HEIGHT], palette[256];
static int masked_view, capture_sprites, in_ring, horizon_shift;
API void casino_ring(int active, int horizon) {
    in_ring = active;
    horizon_shift = active ? horizon : 0;
}
int casino_private_view(void) { return in_ring; }
int casino_horizon(void) { return horizon_shift; }
static int room_left, room_right, room_south, room_north;
static mobj_t *peers[PEERS];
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
                I_VideoBuffer[off]=c[j+3];sprite_mask[off]=5;
                if(scale==2){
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
void casino_column(int x, int lo, int hi, int peer) {
    if (x < 0 || x >= WIDTH) return;
    if (lo < 0) lo = 0;
    if (hi >= HEIGHT) hi = HEIGHT-1;
    if (peer >= 0 && (peer & 2) && hi >= lo) peer_pixels += hi-lo+1;
    // Mark the painted sky separately so a riverboat can cross the horizon.
    // The path tracer needs both layers. Classic props only need the foreground.
    if (capture_sprites && (peer >= 0 || masked_view)) {
        // Bit 4 keeps the table's occupants, flying coins and hand above its own interior.
        uint8_t layer = peer < 0 ? 2 : (peer & 1) ? 5 : 1;
        for (int y=lo; y<=hi; y++) sprite_mask[y*WIDTH+x] = layer;
    }
}
void casino_begin_view(void) {
    peer_pixels = 0;
    if (capture_sprites) memset(sprite_mask,0,sizeof(sprite_mask));
}
void casino_mask(int sprites_drawn) {
    if (!sprites_drawn) {
        if (capture_sprites) memcpy(before_sprites, I_VideoBuffer, sizeof(before_sprites));
        return;
    }
    if (!seat && !in_ring) picture(438,264,hand_tics ? "HCHAND1":"HCHAND0",1);
    if (seat > 1) {
        row(0, seat == 3 ? 5 : 2, 43);
        if (seat == 2) row(5, 5, 77);
        row(10, seat == 3 ? 5 : 2, 113);
    }
    if (capture_sprites) for (int i = 0; i < WIDTH*HEIGHT; i++)
        sprite_mask[i] |= before_sprites[i] != I_VideoBuffer[i];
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
    if(hand_tics) hand_tics--;
    casino_advance_coins();
    doomgeneric_Tick();
    return gamestate == GS_LEVEL && players[consoleplayer].mo != NULL;
}
// Mode 1 returns the clipped foreground for the tracer. Mode 2 keeps the
// classic framebuffer and captures the same foreground for world billboards.
API uint32_t *casino_frame(int mode) {
    extern void D_Display(void);
    masked_view=mode==1;
    capture_sprites=mode!=0;
    D_Display();
    return frame;
}
API void casino_table(int mode) { seat = mode; }
API void casino_card(int slot, int id) {
    if (slot >= 0 && slot < 15) shown[slot] = id == 255 ? 52 : id >= 0 && id < 52 ? id : -1;
}
static void locate(mobj_t *mo, int x, int y) {
    fixed_t fx = x * FRACUNIT, fy = y * FRACUNIT;
    if (mo->x == fx && mo->y == fy) return;
    P_UnsetThingPosition(mo);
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
API void casino_peer(int slot, int x, int y, int active, unsigned int color) {
    if (gamestate != GS_LEVEL || slot < 0 || slot >= PEERS) return;
    mobj_t *mo = peers[slot];
    if (!active) {
        if (mo) P_RemoveMobj(mo);
        peers[slot] = NULL;
        return;
    }
    if (!mo) {
        mo = P_SpawnMobj(x * FRACUNIT, y * FRACUNIT, ONFLOORZ, MT_PLAYER);
        // A lobby actor is only a visual proxy and can never receive Doom damage.
        mo->flags &= ~(MF_SOLID | MF_SHOOTABLE | MF_PICKUP | MF_TRANSLATION);
        mo->flags |= (color & 3) << MF_TRANSSHIFT;
        mo->angle = ANG270;
        peers[slot] = mo;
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
