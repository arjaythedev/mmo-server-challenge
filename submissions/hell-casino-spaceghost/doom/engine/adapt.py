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
    if (thing->type == MT_PLAYER && !thing->player) vis->mobjflags |= 0x40000000;''')
replace('r_things.c','    patch = W_CacheLumpNum (vis->patch+firstspritelump, PU_CACHE);','''    casino_peer_column = (vis->mobjflags & 0x40000000) != 0;
    patch = W_CacheLumpNum (vis->patch+firstspritelump, PU_CACHE);''')
replace('r_things.c','    colfunc = basecolfunc;\n}', '    colfunc = basecolfunc;\n    casino_peer_column = 0;\n}')
replace('r_main.c','    R_ClearPlanes ();','    extern void casino_begin_view(void);\n    casino_begin_view();\n    R_ClearPlanes ();')
replace('r_plane.c','    colfunc ();','    extern void casino_column(int,int,int,int);\n                    casino_column(dc_x,dc_yl,dc_yh,-1);\n                    colfunc ();')


# The view renders four times as many native pixels. Visplane columns must hold y=399.
replace('i_video.h','#define SCREENWIDTH  320','#define SCREENWIDTH  640')
replace('i_video.h','#define SCREENHEIGHT 200','#define SCREENHEIGHT 400')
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
