"""Expose Doom's clipped sprite columns for WebGPU composition and real multiplayer checks."""
from pathlib import Path
import re

def replace(path, old, new):
    file = Path(path)
    text = file.read_text()
    assert text.count(old) == 1, (path,old)
    file.write_text(text.replace(old, new))

replace('r_main.c','    R_DrawMasked ();', '''    extern void casino_mask(int);
    casino_mask(0);
    R_DrawMasked ();
    casino_mask(1);''')
replace('r_things.c','if (!viewangleoffset)', 'extern int casino_seated(void);\n    if (!viewangleoffset && !casino_seated())')
replace('r_things.c','void R_DrawMaskedColumn (column_t* column)', '''static int casino_peer_column, casino_remaining;
extern void casino_column(int,int,int,int);
extern void casino_post(int);
static int fit_costume(vissprite_t *vis) {
    extern int casino_costume(const vissprite_t *,int,int,int,const short *,const short *);
    return casino_costume(vis, vis->patch+firstspritelump, casino_remaining,
                          centeryfrac, mceilingclip, mfloorclip);
}
#include "overdraw.h"
#include "posts.h"
void R_DrawMaskedColumn (column_t* column)''')
replace('r_things.c','    colfunc ();', '''    casino_column(dc_x,dc_yl,dc_yh,casino_peer_column);
            casino_post(column->length);''')
replace('r_things.c', '    for (dc_x=vis->x1', '''    if (resolving) draw_peer_sprite(vis, patch);
    else for (dc_x=vis->x1''')
replace('r_things.c','vis->mobjflags = thing->flags;', '''vis->mobjflags = thing->flags;
    extern int casino_table_actor(const mobj_t *);
    if (casino_table_actor(thing)) vis->mobjflags |= 0x20000000;
    if (thing->type == MT_PLAYER && !thing->player) {
        vis->mobjflags |= 0x40000000;
        // PLAYA is shared by the idle and first walking pose.
        if (thing->state >= &states[S_PLAY_RUN1] && thing->state <= &states[S_PLAY_RUN4])
            vis->mobjflags |= 0x10000000;
    }''')
# Negative patch numbers identify the spinning, minted tip. Keep Doom's
# regular sprite placement, sorting and clipped column extents.
replace('r_things.c', '    vis->patch = lump;\n    \n    // get light level',
        '''    extern int casino_tip_patch(const mobj_t *,int);
    vis->patch = thing->type == MT_PUFF ? casino_tip_patch(thing, lump) : lump;
    // get light level''')
replace('r_things.c','    patch = W_CacheLumpNum (vis->patch+firstspritelump, PU_CACHE);','''    casino_peer_column = (vis->mobjflags >> 29) & 3;
    // Recover view depth from Doom's 16.16 scale. The upper five mask
    // bits encode round(31*d/(d+256)). Reserve 31 for the held chip.
    if (vis->scale > 0) {
        const int unit = centerx * (FRACUNIT / 256);
        const int denom = unit + vis->scale;
        int depth = (31 * unit + denom / 2) / denom;
        if (depth < 1) depth = 1;
        if (depth > 30) depth = 30;
        casino_peer_column |= depth << 2;
    }
    casino_peer_column |= (queued_owner >= 0 ? queued_owner : fit_costume(vis)) << 8;
    if (vis->patch < 0) {
        extern void casino_draw_tip(const vissprite_t *,int,const short *,const short *,int);
        casino_draw_tip(vis, centeryfrac, mceilingclip, mfloorclip, casino_peer_column);
        casino_peer_column = 0;
        return;
    }
    patch = W_CacheLumpNum (vis->patch+firstspritelump, PU_CACHE);''')
replace('r_things.c','    R_SortVisSprites ();','''    R_SortVisSprites ();
    casino_remaining = vissprite_p - vissprites;
    index_walls(casino_remaining);''')
replace('r_things.c','    R_DrawSprite (spr);','    R_DrawSprite (spr); --casino_remaining;')
replace('r_things.c','    colfunc = basecolfunc;\n}', '    colfunc = basecolfunc;\n    casino_peer_column = 0;\n}')
replace('r_main.c','    R_ClearPlanes ();','    extern void casino_begin_view(void);\n    casino_begin_view();\n    R_ClearPlanes ();')
replace('r_plane.c','    colfunc ();','    extern void casino_column(int,int,int,int);\n                    casino_column(dc_x,dc_yl,dc_yh,-1);\n                    colfunc ();')
replace('r_plane.c','lumpnum = firstflat + flattranslation[pl->picnum];', '''lumpnum = firstflat + flattranslation[pl->picnum];
        extern void casino_finish(int,int,int);
        casino_finish(lumpnum,pl->height,viewz);''')
replace('r_plane.c','    spanfunc ();', '''    extern void casino_plane(int,int,int);
    casino_plane(ds_y,ds_x1,ds_x2);
    spanfunc ();''')

# Capture only solid wall ranges after the BSP has cut the visible columns.
# Masked wall ornaments go through the separate sprite callback above.
replace('r_segs.c', '    R_RenderSegLoop ();', '''    extern void casino_edge(line_t*,int,int,int);
    casino_edge(linedef,midtexture,toptexture,bottomtexture);
    R_RenderSegLoop ();''')
segments = Path('r_segs.c').read_text()
for part, name in enumerate(('midtexture','toptexture','bottomtexture')):
    # The original source wraps the lower wall column on two lines.
    call = re.search(r'R_GetColumn\('+name+r',\s*texturecolumn\);\n([ \t]+)colfunc \(\);', segments)
    assert call, name
    indent = '\n'+call[1]
    replace('r_segs.c', call[0], call[0]+indent+'extern void casino_wall(int,int,int,int);'+
            indent+f'casino_wall(dc_x,dc_yl,dc_yh,{part});')

# The view renders four times as many native pixels. Visplane columns must hold y=399.
replace('i_video.h','#define SCREENWIDTH  320','#define SCREENWIDTH  640')
replace('i_video.h','#define SCREENHEIGHT 200','#define SCREENHEIGHT 400')
# The browser provides the HUD. Vanilla enables its 320-wide status bar again
# on the automap, where its fixed widget coordinates are outside the enlarged bar.
replace('st_stuff.c', 'st_statusbaron = (!fullscreen) || automapactive;', 'st_statusbaron = !fullscreen;')
replace('am_map.c', 'finit_height = SCREENHEIGHT - 32;', 'finit_height = SCREENHEIGHT;')
p=Path('r_defs.h')
p.write_text(re.sub(r'byte(\s+)(pad[1-4]|top\[SCREENWIDTH\]|bottom\[SCREENWIDTH\]);',r'unsigned short\1\2;',p.read_text()).replace('MAXDRAWSEGS\t\t256','MAXDRAWSEGS\t\t2048'))
p=Path('r_plane.c')
p.write_text(p.read_text().replace('!= 0xff)', '!= 0xffff)').replace('= 0xff;', '= 0xffff;').replace('MAXVISPLANES\t128','MAXVISPLANES\t1024').replace('SCREENWIDTH*64','SCREENWIDTH*256').replace('dc_iscale = pspriteiscale>>detailshift;', 'dc_iscale = (pspriteiscale/2)>>detailshift;'))
replace('m_menu.c','screenblocks = 10','screenblocks = 11')
p=Path('d_main.c');p.write_text(p.read_text().replace('viewheight == 200','viewheight == SCREENHEIGHT'))

# The browser runs Doom simulation at TICRATE and presents once per animation frame.
replace('d_main.c', '    if (screenvisible)\n    {\n        D_Display ();\n    }', '')
replace('i_video.c', 'void I_FinishUpdate (void)\n{', '''void I_FinishUpdate (void)
{
    extern void casino_present(void);
    casino_present();
    return;''')
replace('i_video.c', 'colors[i].b = gammatable[usegamma][*palette++];', '''colors[i].b = gammatable[usegamma][*palette++];
        extern void casino_palette(int,int,int,int);
        casino_palette(i, colors[i].r, colors[i].g, colors[i].b);''')

# Match Build's classic vertical freelook. Walls, planes and sprites use the
# same shifted horizon. Restoring the centered view also restores plane slopes.
replace('r_main.c','    R_SetupFrame (player);', """    R_SetupFrame (player);
    extern int casino_private_view(void);
    extern int casino_horizon(void);
    if (casino_private_view())
        viewz = player->mo->floorz + (casino_private_view()==2 ? 20 : casino_private_view()==3 ? 49 : 41)*FRACUNIT;
    int middle = viewheight/2 + casino_horizon();
    if (centery != middle) {
        centery = middle;
        centeryfrac = middle * FRACUNIT;
        for (int row = 0; row < viewheight; ++row) {
            int dy = abs((row - middle) * FRACUNIT + FRACUNIT/2);
            yslope[row] = FixedDiv((viewwidth<<detailshift)/2*FRACUNIT, dy);
        }
    }""")
# The virtual camera can look through the back of an entry sprite. Negative
# view modes hide only that Doom thing type, leaving passengers and staff in view.
replace('r_things.c', '    for (thing = sec->thinglist', """    extern int casino_private_view(void);
    extern int casino_draw_fixture(int);
    int view = casino_private_view();
    if (view > 0) return;
    for (thing = sec->thinglist""")
replace('r_things.c', 'R_ProjectSprite (thing);', '''if ((!view || thing->spawnpoint.type != -view) &&
            casino_draw_fixture(thing->spawnpoint.type)) R_ProjectSprite (thing);''')

# Sector traversal appends one sprite at a time. Doom stores list pointers
# only after projection is complete, so this vector may grow during a view.
replace('r_things.h', 'vissprites[MAXVISSPRITES]', '*vissprites')
replace('r_things.c', 'vissprites[MAXVISSPRITES];', '*vissprites;\nstatic size_t sprite_capacity;')
replace('r_things.c', '    vissprite_p = vissprites;', '''    if (!vissprites) {
        sprite_capacity = MAXVISSPRITES;
        vissprites = malloc(sprite_capacity * sizeof(*vissprites));
        if (!vissprites) I_Error("Cannot allocate sprite buffer");
    }
    vissprite_p = vissprites;''')
replace('r_things.c', '''    if (vissprite_p == &vissprites[MAXVISSPRITES])
\treturn &overflowsprite;''', '''    if (vissprite_p == vissprites + sprite_capacity) {
        vissprite_t *buffer = realloc(vissprites, 2 * sprite_capacity * sizeof(*buffer));
        if (!buffer) I_Error("Cannot grow sprite buffer");
        vissprites = buffer;
        vissprite_p = buffer + sprite_capacity;
        sprite_capacity *= 2;
    }''')
p = Path('r_things.c')
text = p.read_text()
start = text.index('void R_SortVisSprites (void)\n{')
end = text.index('\n}', start) + 2
replace(p, text[start:end], '''#include "crowd.h"
void R_SortVisSprites (void)
{
    casino_sort_sprites(vissprites, vissprite_p - vissprites, &vsprsortedhead);
}''')

# Resolve a batch before the next masked texture or weapon can paint.
replace('r_things.c', 'R_DrawVisSprite (spr, spr->x1, spr->x2);', 'clipped_peer(spr);')
replace('r_things.c', 'R_RenderMaskedSegRange (ds, r1, r2);', '''if (wall_pending(ds->maskedtexturecol, r1, r2)) {
                    flush_peers();
                    R_RenderMaskedSegRange (ds, r1, r2);
                }''')
replace('r_things.c', '    // render any remaining masked mid textures', '    flush_peers();\n    // render any remaining masked mid textures')

# SW1WOOD is an opaque composite mounted on a two-sided line in MAP01.
p = Path('r_data.c')
p.write_text(p.read_text() + '\n#include "patches.h"\n')
p = Path('r_segs.c')
s = p.read_text()
a = s.index('col = (column_t *)', s.index('R_RenderMaskedSegRange'))
b = s.index('R_DrawMaskedColumn (col);', a)
assert 'R_GetColumn(texnum,maskedtexturecol[dc_x]) -3' in s[a:b]
replace(p, s[a:b], '''extern column_t *casino_masked_column(int, int);
            col = casino_masked_column(texnum, maskedtexturecol[dc_x]);
            ''')

# Keep the remaining draw segments in reverse BSP order.
replace('r_things.c','    for (ds=ds_p-1 ; ds >= drawsegs ; ds--)\n    {','''    ClipList *clip = sprite_walls(spr);
    for (int k = 0; k < clip->size; ++k)
    {
        ds = clip->wall[k];''')

# Set up per-column clipping only when a wall can actually obscure this actor.
s = Path('r_things.c').read_text()
a = s.index('    for (x = spr->x1', s.index('void R_DrawSprite ('))
b = s.index('    // Scan drawsegs',a)
replace('r_things.c', s[a:b], '    int clipped = 0;\n\n')
replace('r_things.c','if (silhouette == 1)', '''if (!silhouette) continue;
        if (!clipped)
        {
            for (x = spr->x1; x <= spr->x2; ++x)
                clipbot[x] = cliptop[x] = -2;
            clipped = 1;
        }
        if (silhouette == 1)''')
replace('r_things.c','    // check for unclipped columns','''    if (!clipped) {
        mfloorclip = screenheightarray;
        mceilingclip = negonearray;
        clipped_peer(spr);
        return;
    }
    // check for unclipped columns''')
