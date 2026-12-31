// Exercise the Doom adapter at the texture edges without starting a browser.
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { FRACBITS = 16, SCREENWIDTH = 4 };
typedef unsigned char byte;
typedef struct { byte top, length; } column_t;
static int texturewidthmask[] = { 1 }, textureheight[] = { 128 << FRACBITS };
static short indices[] = { 9, -1 }, *texturecolumnlump[] = { indices };
static byte patch[] = { 70, 2, 0, 11, 12, 0, 255 }, flat[128];
static byte *R_GetColumn(int tex, int x) {
    assert(tex == 0);
    return (x & 1) ? flat : patch + 3;
}

byte *ylookup[4];
int columnofs[SCREENWIDTH];
static byte dc_translation[256], dc_colormap[256], *dc_source;
static int detailshift, dc_texturemid, dc_iscale, centery, dc_x, dc_yl, dc_yh;
static int fallback;
static void normal(void) { abort(); }
static void other(void) { ++fallback; }
static void translated(void) { abort(); }
static void (*colfunc)(void), (*basecolfunc)(void) = normal, (*transcolfunc)(void) = translated;
#define I_Error(...) abort()
#include "../doom/engine/patches.h"

int main(void) {
    for (int i=0; i<128; ++i) flat[i] = (byte)(255-i);
    assert((byte *)casino_masked_column(0,2) == patch);
    byte *wood = (byte *)casino_masked_column(0,3);
    assert(wood[0] == 0 && wood[1] == 128 && wood[132] == 255);
    assert(!memcmp(wood+3,flat,128));

    byte screen[4][SCREENWIDTH] = {0};
    for (int i=0; i<4; ++i) {
        ylookup[i] = screen[i];
        columnofs[i] = i;
    }
    for (int i=0; i<256; ++i) {
        dc_colormap[i] = (byte)(255-i);
        dc_translation[i] = (byte)(i+32);
    }
    // A two-texel patch can start just below zero after inverse-scale
    // rounding. A clipped lower span must agree with the full column.
    dc_source = patch+3;
    dc_texturemid = -1;
    dc_iscale = 1 << FRACBITS;
    dc_yl = 0;
    dc_yh = 3;
    colfunc = basecolfunc;
    casino_post(2);
    dc_x = 1;
    colfunc = transcolfunc;
    casino_post(2);
    dc_x = 2;
    dc_yl = 2;
    casino_post(2);
    for (int y=0; y<4; ++y) {
        byte colour = y < 2 ? 11 : 12;
        assert(screen[y][0] == dc_colormap[colour]);
        assert(screen[y][1] == dc_colormap[dc_translation[colour]]);
        assert(screen[y][2] == (y < 2 ? 0 : screen[y][1]));
        assert(screen[y][3] == 0);
    }
    colfunc = other;
    casino_post(2);
    assert(fallback == 1);
    puts("Clipped patch samples, translated colours and composite posts agree.");
}
