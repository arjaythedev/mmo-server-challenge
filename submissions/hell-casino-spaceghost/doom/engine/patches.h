// SPDX-License-Identifier: GPL-2.0-or-later
// The browser engine builds this with Doom's r_data.c.
#include <stdint.h>
#include <string.h>

column_t *casino_masked_column(int tex, int x) {
    byte *pixels = R_GetColumn(tex, x);
    if (texturecolumnlump[tex][x & texturewidthmask[tex]] > 0)
        return (column_t *)(pixels - 3);

    // SW1WOOD has both representations. The wood around the switch
    // still has patch posts. The opaque composite in the centre is a
    // flat column, so it needs its own header and terminator.
    static byte post[3 + 255 + 2];
    int height = textureheight[tex] >> FRACBITS;
    if (height < 1 || height > 255)
        I_Error("Unsupported masked composite height %d", height);
    post[0] = 0;
    post[1] = (byte)height;
    memcpy(post + 3, pixels, height);
    post[3 + height] = 0;
    post[4 + height] = 0xff;
    return (column_t *)post;
}

// Doom's wall columns wrap at 128 texels. A sprite post ends at its
// own last texel. Rounding the inverse scale can put the first sample
// just above the post, particularly on the tips of boots and sleeves.
void casino_post(int length) {
    if (detailshift || (colfunc != basecolfunc && colfunc != transcolfunc)) {
        colfunc();
        return;
    }
    extern byte *ylookup[];
    extern int columnofs[];
    byte *out = ylookup[dc_yl] + columnofs[dc_x];
    const byte *translate = colfunc == transcolfunc ? dc_translation : NULL;
    int64_t frac = dc_texturemid + (int64_t)(dc_yl - centery) * dc_iscale;
    for (int y = dc_yl; y <= dc_yh; ++y) {
        int i = frac >> FRACBITS;
        if (i < 0) i = 0;
        if (i >= length) i = length - 1;
        byte c = dc_source[i];
        *out = dc_colormap[translate ? translate[c] : c];
        out += SCREENWIDTH;
        frac += dc_iscale;
    }
}
