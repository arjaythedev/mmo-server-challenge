// SPDX-License-Identifier: GPL-2.0-or-later
// During front-to-back resolution, let hidden posts stay entirely in
// local variables. Only prepare the column globals when paint is needed.
static void draw_peer_sprite(vissprite_t *vis, patch_t *patch) {
    const int top = sprtopscreen, scale = spryscale, mid = dc_texturemid;
    fixed_t frac = vis->startfrac;
    int skipped = 0;
    for (int x=vis->x1; x<=vis->x2; ++x, frac += vis->xiscale) {
        byte *post = (byte *)patch + LONG(patch->columnofs[frac>>FRACBITS]);
        const int ceiling = mceilingclip[x]+1, floor = mfloorclip[x];
        for (; post[0]!=255; post+=post[1]+4) {
            const int a = top + scale*post[0], b = a + scale*post[1];
            int lo = (a+FRACUNIT-1)>>FRACBITS, end = ((b-1)>>FRACBITS)+1;
            if (lo < ceiling) lo = ceiling;
            if (end > floor) end = floor;
            if (lo >= end) continue;
            const PeerRun *r = visible_runs[x];
            if (run_count[x] && r[0].lo <= lo && r[0].end >= end) {
                skipped += end-lo;
                continue;
            }
            dc_x = x;
            dc_yl = lo;
            dc_yh = end-1;
            dc_source = post+3;
            dc_texturemid = mid - (post[0]<<FRACBITS);
            draw_peer_post(casino_peer_column, post[1]);
        }
    }
    dc_texturemid = mid;
    dc_x = vis->x2+1;
    if (casino_peer_column & 2) covered_pixels += skipped;
}
