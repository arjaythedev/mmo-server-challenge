"""Expose Doom's clipped sprite columns for WebGPU composition and real multiplayer checks."""
from pathlib import Path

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
replace('r_things.c','void R_DrawMaskedColumn (column_t* column)', '''static int casino_peer_column;
extern void casino_column(int,int,int,int);
void R_DrawMaskedColumn (column_t* column)''')
replace('r_things.c','    colfunc ();', '    casino_column(dc_x,dc_yl,dc_yh,casino_peer_column);\n            colfunc ();')
replace('r_things.c','vis->mobjflags = thing->flags;', '''vis->mobjflags = thing->flags;
    extern int casino_table_actor(const mobj_t *);
    if (casino_table_actor(thing)) vis->mobjflags |= 0x20000000;
    if (thing->type == MT_PLAYER && !thing->player) vis->mobjflags |= 0x40000000;''')
replace('r_things.c','    patch = W_CacheLumpNum (vis->patch+firstspritelump, PU_CACHE);','''    casino_peer_column = (vis->mobjflags >> 29) & 3;
    patch = W_CacheLumpNum (vis->patch+firstspritelump, PU_CACHE);''')
replace('r_things.c','    colfunc = basecolfunc;\n}', '    colfunc = basecolfunc;\n    casino_peer_column = 0;\n}')
replace('r_main.c','    R_ClearPlanes ();','    extern void casino_begin_view(void);\n    casino_begin_view();\n    R_ClearPlanes ();')
replace('r_plane.c','    colfunc ();','    extern void casino_column(int,int,int,int);\n                    casino_column(dc_x,dc_yl,dc_yh,-1);\n                    colfunc ();')


# The view renders four times as many native pixels. Visplane columns must hold y=399.
replace('i_video.h','#define SCREENWIDTH  320','#define SCREENWIDTH  640')
replace('i_video.h','#define SCREENHEIGHT 200','#define SCREENHEIGHT 400')
# The browser provides the HUD. Vanilla enables its 320-wide status bar again
# on the automap, where its fixed widget coordinates are outside the enlarged bar.
replace('st_stuff.c', 'st_statusbaron = (!fullscreen) || automapactive;', 'st_statusbaron = !fullscreen;')
replace('am_map.c', 'finit_height = SCREENHEIGHT - 32;', 'finit_height = SCREENHEIGHT;')
p=Path('r_defs.h')
import re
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
    int view = casino_private_view();
    if (view > 0) return;
    for (thing = sec->thinglist""")
replace('r_things.c', 'R_ProjectSprite (thing);', 'if (!view || thing->spawnpoint.type != -view) R_ProjectSprite (thing);')
