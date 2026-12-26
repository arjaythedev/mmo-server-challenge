"""Build the fighting decks as sparse, transparent SPZ installations inside MAP01."""
import math
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lantern"))
from carve import Cloud, shade, BRASS, GILT, CREAM, IRON, PEWTER, curve


def carve(moon):
    c = Cloud(793 if moon else 112)
    metal = (75,104,124) if moon else (136,66,42)
    light = (116,233,225) if moon else (255,143,67)
    accent = (51,97,121) if moon else (124,50,46)
    def ring(x,h,z,rx,rh,rz,width,color):
        pts = [(x+rx*math.cos(t*math.tau/96), h+rh*math.sin(t*math.tau/96),
                z+rz*math.sin(t*math.tau/96)) for t in range(97)]
        curve(c,pts,width,color)
    # Baked light on the floor, with a plank grain and a brass perimeter inlay.
    def deck(x,h,z):
        row=math.floor(z/12)
        seam=abs((x+row*31)%68-34)>33 or z%12<.85
        wood=(60,47,42) if moon else (85,47,29)
        side=abs(x)>112 or abs(z)>80
        if side: wood=metal
        lightpool=max(0,(1-abs(abs(x)-78)/60)*(1-abs(z)/93))
        return shade(wood,.85+.21*lightpool+.10*math.sin(.67*z+math.sin(x*.08))+
                     .06*math.cos(x*.055+row)-(.26 if seam else 0))
    c.tile((-146,-.6,-106),(292,0,0),(0,0,212),2.7,deck)
    # Lights, structural ribs and chimney pipes occupy different depths on the actual decks.
    # Crossing the doorway changes their parallax just like the native masonry around them.
    for z in (-169, 174):
        if moon:
            for x in (-136, -68, 68, 136):
                c.rod((x,4,z),(x,92,z),2.2,PEWTER)
                c.rod((x,84,z),(x*.75,105,z-12),1.2,PEWTER)
                c.rod((x*.75,105,z-12),(x*.75,91,z-12),.7,IRON)
                c.dot((x*.75,88,z-12),(3,5,3),CREAM)
                c.dot((x*.75,88,z-12),(8,10,8),light,.16)
        else:
            for x in (-118,-100,98,125):
                c.rod((x,0,z),(x,76,z),5,IRON)
                for h in (12,41,69):
                    c.rod((x,h-1,z),(x,h+1,z),6,BRASS)
                c.rod((x,76,z),(x,88,z+8),4.5,IRON)
                c.rod((x,88,z+8),(x,88,z+30),4.5,IRON)
            for x in (-60,0,60):
                c.rod((x-9,14,z),(x+9,14,z),1.6,light)
    # The illuminated boundary and a marquetry compass surround an open native floor.
    for x in (-146,146):
        for h,r,col in [(2,1.2,light),(11,1.3,BRASS),(19,1.1,GILT)]:
            c.rod((x,h,-106),(x,h,106),r,col)
    for z in (-106,106):
        for h,r,col in [(2,1.2,light),(11,1.3,BRASS),(19,1.1,GILT)]:
            c.rod((-146,h,z),(146,h,z),r,col)
    for rad in (29,32,62,63):
        ring(0,1,0,rad,0,rad,.72,BRASS if rad%2 else GILT)
    for i in range(16):
        a=i*math.tau/16
        length=58 if i%2==0 else 43
        tip=(length*math.cos(a),1,length*math.sin(a))
        for skew in (-.205,.205):
            c.rod(tip,(24*math.cos(a+skew),1,24*math.sin(a+skew)),.65,GILT)
    # Fluted square cover with corner beads and an enamel band at the real collision boxes.
    for x in (-78,78):
        for face in (-1,1):
            c.tile((x-12,0,face*15),(24,0,0),(0,64,0),2.1,
                   lambda xx,h,z: shade(metal,.69+.18*math.cos(xx*1.1)+.19*h/64))
            c.tile((x+face*12,0,-15),(0,0,30),(0,64,0),2.1,
                   lambda xx,h,z: shade(metal,.64+.16*math.cos(z*.9)+.18*h/64))
        c.tile((x-12,64,-15),(24,0,0),(0,0,30),2,GILT)
        for hh in (4,8,26,29,53,56,62):
            pts=[(x+dx,hh,dz) for dx,dz in [(-12,-15),(12,-15),(12,15),(-12,15),(-12,-15)]]
            curve(c,pts,1.5,light if hh in (29,56) else BRASS)
        for dx in (-10,10):
            for dz in (-13,13):
                c.rod((x+dx,8,dz),(x+dx,64,dz),1.4,GILT)
    # Matching proscenia read from either starting mark, with plenty of open space
    # between ribs for the engine's real paddlewheel gallery or moon deck to show through.
    for z in (-130,130):
        c.tile((-102,110,z),(204,0,0),(0,22,0),2.5,
               lambda x,h,z: shade(accent,.47+.25*math.cos(x*.035)+.22*math.sin(h*.12+x*.036)))
        for sign in (-1,1):
            x=sign*128
            for offset in (-4,0,4):
                c.rod((x+offset,1,z),(x+offset,100,z),1.65,metal if offset else light)
            for lane in (0,4,9):
                curve(c,[(x,95+lane,z),(sign*90,122+lane,z),(sign*40,137+lane,z),(0,139+lane,z)],1.45,GILT if lane else light)
            for i in range(5):
                px=sign*(32+i*15)
                c.rod((px,110,z),(px+sign*12,130-i*2,z),.9,PEWTER if moon else GILT)
        for rad in (20,23,27):
            ring(0,119,z,rad,rad,0,1.4,light if rad==23 else GILT)
        if moon:
            for k in range(100):
                a=c.rng.uniform(0,math.tau); r=18*math.sqrt(c.rng.random())
                x=r*math.cos(a); y=r*math.sin(a)
                if (x-7)**2+(y-4)**2>16**2:
                    c.dot((x,119+y,z-math.copysign(2,z)),(2.3,2.3,.9),CREAM)
            for k in range(125):
                x=c.rng.uniform(-97,97); h=c.rng.uniform(112,132)
                if abs(x)>31: c.dot((x,h,z-math.copysign(1.2,z)),(.6,.65,.6),CREAM)
        else:
            for i in range(10):
                a=i*math.tau/10
                c.rod((4*math.cos(a),119+4*math.sin(a),z),(18*math.cos(a),119+18*math.sin(a),z),1.45,GILT)
            c.dot((0,119,z),(5,5,2),light)
    for x in (-144,144):
        for z in (-104,-52,0,52,104):
            c.rod((x,0,z),(x,36,z),2.0,metal)
            c.dot((x,37,z),(3,4,3),CREAM)
            c.dot((x,37,z),(6,7,6),light,.24)
        for dz in (-89,-31,31,89):
            curve(c,[(x,54,dz),(x,84,dz),(x*.81,108,dz),(x*.58,119,dz)],2,metal)
            c.rod((x*.81,106,dz),(x*.58,117,dz),.9,light)
    c.write("moonwake-ring" if moon else "boiler-ring")


if __name__ == "__main__":
    carve(False)
    carve(True)
