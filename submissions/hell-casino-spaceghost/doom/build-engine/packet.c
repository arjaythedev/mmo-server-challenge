// "Build Engine & Tools" Copyright (c) 1993-1997 Ken Silverman
// Ken Silverman's official web site: "http://www.advsys.net/ken"
// See the included license file "BUILDLIC.TXT" for license info.
// Browser platform for JFBuild's unmodified 8-bit sector renderer.
#include <emscripten.h>
#include "build.h"
#include "baselayer.h"
#include "cache1d.h"

enum { WIDTH = 640, HEIGHT = 400 };
static unsigned char indexed[WIDTH * HEIGHT];
static uint32_t pixels[WIDTH * HEIGHT], colors[256];
static short current_sector = -1;
int xres, yres, bytesperline, imageSize, fullscreen, bpp;
intptr_t frameplace;
char videomodereset, offscreenrendering;
const char *build_version = "JFBuild 6400c34", *build_date = "", *build_time = "";

int initsystem(void) { return 0; }
void getvalidmodes(void) {}
void faketimerhandler(void) {}
int setvideomode(int w, int h, int bits, int fs) {
    if (w != WIDTH || h != HEIGHT || bits != 8) return -1;
    xres = bytesperline = w;
    yres = h;
    imageSize = w * h;
    bpp = bits;
    frameplace = (intptr_t)indexed;
    return 0;
}
int setsysgamma(float shader, float system) { return -1; }
int setpalette(int start, int num, unsigned char *pal) { return 0; }
// JFBuild already writes diagnostics to stdout. The browser has no startup
// window or in-game OSD to echo them to.
void initputs(const char *s) {}
void debugprintf(const char *fmt, ...) {
    va_list args;
    va_start(args, fmt);
    vfprintf(stderr, fmt, args);
    va_end(args);
}
void OSD_Puts(const char *s) {}

EMSCRIPTEN_KEEPALIVE int packet_boot(void) {
    int x, y, z;
    short angle;
    pathsearchmode = 1;
    if (initgroupfile("hellboat.grp") < 0) return 0;
    if (initengine() || setgamemode(0, WIDTH, HEIGHT, 8) ||
        loadpics("tiles000.art", 2 << 20) < 0 ||
        loadboard("hellboat.map", 0, &x, &y, &z, &angle, &current_sector) < 0) {
        fprintf(stderr, "Hellboat: %s\n", engineerrstr ? engineerrstr : "invalid map or tiles");
        return 0;
    }
    // Square Doom map units occupy 16 Build xy units and 256 Build z units.
    // Match the horizontal 90 degree view and the 640 x 400 Doom sprite layer.
    setaspect(65536, 65536);
    visibility = 96;
    for (int i = 0; i < 256; ++i) {
        const unsigned char *p = palette + i * 3;
        colors[i] = 0xff000000u | ((uint32_t)p[2] * 4 << 16) |
                    ((uint32_t)p[1] * 4 << 8) | (uint32_t)p[0] * 4;
    }
    return numsectors;
}
EMSCRIPTEN_KEEPALIVE uint32_t *packet_frame(int x, int y, int eye, int angle, int horizon) {
    x *= 16;
    y *= -16;
    updatesector(x, y, &current_sector);
    if (current_sector < 0) return NULL;
    drawrooms(x, y, -eye * 256, angle & 2047, 100 + horizon/2, current_sector);
    drawmasks();
    for (size_t i = 0; i < sizeof(indexed); ++i) pixels[i] = colors[indexed[i]];
    return pixels;
}
