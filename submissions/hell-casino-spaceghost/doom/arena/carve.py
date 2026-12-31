"""The iron and moonlit rings, in the local coordinates of arena.h."""
import math
from pathlib import Path
import subprocess
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lantern"))
import optics
import footlights
from carve import (Cloud, shade, BRASS, GILT, CREAM, IRON, PEWTER, GLASS, HERE,
                   blend, circlet, curve, lamp, medallion, pendant)


def river(c):
    """Individual reflected flecks remain in 3D below the rail. The
    moving moon path and distant shore use the ship's cylindrical field."""
    width, height = 4096, 724
    path = optics.OUT/"waterline.webp"
    if not path.exists():
        path = HERE.parents[1]/"web/lantern/waterline.webp"
    rgb = subprocess.check_output(["magick", path, "-alpha", "off", "-depth", "8", "rgb:-"])
    assert len(rgb) == width*height*3
    water = rgb.translate(bytes(round(x*.69) for x in range(256)))
    for i in range(3900):
        a = c.rng.uniform(-math.pi,math.pi)
        r = c.rng.uniform(239,680)
        # Match the 800-unit cylinder seen from the middle of the ring.
        # Its water is 19 units below the deck, the eye 41 units above.
        u = math.floor((a-math.pi/20)*width/math.tau) % width
        v = math.floor(484+(60/r-41/800)*width/math.tau)
        k = (v*width+u)*3
        col = blend(water[k:k+3], (36,93,115),c.rng.uniform(.1,.5))
        c.dot((r*math.sin(a),-19+c.rng.uniform(-1,1),r*math.cos(a)),
              (c.rng.uniform(4,20),.36,1.3),col,.8,(0,-math.sin(a/2),0),optics.WATER)


def engine_wall(c, z):
    """Two flywheels flank an iron firebrick panel behind the grates."""
    side = -1 if z > 0 else 1
    normal = (0,0,side)
    wall = z-side*74
    def face(x,h,d):
        return x,h,wall+side*d

    def iron(x,h,unused):
        return shade((31,48,53),.87+.18*math.cos(x/7)+.09*math.cos(x/29+h/4))

    c.tile(face(-274,-36,0),(548,0,0),(0,214,0),4.1,iron,optics.IRON,normal)
    for h in (-19,9,76,86,136,166):
        c.tube(face(-274,h,2),face(274,h,2),1.58,BRASS,optics.GOLD,8)
        for x in range(-268,275,9):
            c.dot(face(x,h,3.7),(.72,.72,.32),GILT,normal=normal)
    for x in range(-264,265,44):
        c.rod(face(x,-36,1),face(x,178,1),1.68,IRON,optics.IRON,normal)
        c.rod(face(x+1,-36,2),face(x+1,178,2),.29,PEWTER,optics.SILVER,normal)
    for x in (-220,-111,0,111,220):
        c.tube(face(x,160,8),face(x,160,127),2.9,BRASS,optics.GOLD,10)
        c.dot(face(x,160,127),(2.31,2.31,.31),IRON,normal=normal)
        c.dot(face(x,160,127.6),(1,1,.24),GILT,normal=normal)
        for d in (22,56,96,126):
            tracing = [face(x+3.5*math.sin(i*math.pi/10),160+3.5*math.cos(i*math.pi/10),d)
                       for i in range(21)]
            curve(c,tracing,.67,GILT)
    c.tile(face(-274,177,0),(548,0,0),(0,0,126*side),4.9,
           lambda x,h,d: shade((35,45,53),.8+.21*math.cos(x*.5)),optics.IRON,(0,-1,0))
    for x in (-171,-63,63,171):
        def hub(a,r,d):
            return face(x+r*math.cos(a),64+r*math.sin(a),d)
        for r,d,width,col in ((39,15,3.61,(80,37,23)),(42,17,1.28,BRASS),
                              (41,18,.36,GILT),(36,17,.8,BRASS),
                              (11,19,1.1,BRASS),(6,22,.59,GILT)):
            curve(c,[hub(i*math.tau/96,r,d) for i in range(97)],width,col,optics.GOLD,normal)
        # Turned grooves, bolt holes and the rim's raised inner lip.
        for r,d,w,color in ((43.2,18.1,.19,IRON), (40.2,19,.29,(82,32,22)),
                            (37.7,18.1,.15,GILT), (9,22,.31,IRON), (7.6,23,.21,GILT)):
            steps = 88 if r>20 else 42
            curve(c,[hub(i*math.tau/steps,r,d) for i in range(steps+1)],
                  w,color,normal=normal)
        for i in range(12):
            a = math.tau*i/12+.16
            c.tube(hub(a+.19,7,15),hub(a,37,15),1.84,(151,64,39),optics.IRON,8)
            c.rod(hub(a+.13,11.2,16.94),hub(a,35.5,16.94),.163,
                  (235,142,66),optics.GOLD,normal)
            c.dot(hub(a,38.5,18),(1.23,1.23,.33),IRON,normal=normal)
            c.dot(hub(a,38.5,18.5),(.81,.81,.27),GILT,normal=normal)
            c.dot(hub(a,9.8,22),(.67,.67,.32),GILT,normal=normal)
            c.dot(hub(a,9.8,22.4),(.32,.32,.25),IRON,normal=normal)
        c.tube(face(x,64,0),face(x,64,23),7,BRASS,optics.GOLD,18)
        c.dot(face(x,64,23),(4.4,4.4,.61),IRON,normal=normal)
        c.dot(face(x,64,24),(1.63,1.63,.36),GILT,normal=normal)
        dial(c,x,113,wall+side*6,12,side,False)
    for x in (-229,-116,0,116,229):
        lamp(c,x,93,wall+side*43,False)
        c.rod(face(x,101,43),face(x,152,43),.75,BRASS)


def dial(c, x, h, z, r, face, moon):
    """Enamel pressure dial or tide clock, facing into the ring."""
    rim = PEWTER if moon else GILT
    edge = (0, 0, face)

    def point(a, size, depth):
        return x+r*size*math.sin(a), h+r*size*math.cos(a), z+face*depth

    for scale, depth, width, dye in ((1, .3, .76, BRASS), (.99, .64, .34, rim),
                                     (.9, .7, .35, IRON), (.49, .84, .09, BRASS)):
        curve(c, [point(i*math.tau/48, scale, depth) for i in range(49)], width,
              dye, normal=edge)
    for i in range(-14, 15):
        for j in range(-14, 15):
            length = math.hypot(i, j)
            if length > 14:
                continue
            d = .68 if length > 12 else 1
            c.dot((x+r*i/15, h+r*j/15, z+face*.45), (r/21, r/21, .16),
                  shade((41, 72, 93) if moon else CREAM, d),
                  material=optics.ENAMEL, normal=edge)
    # Radial grooves under a cast rim. A close dodge brings the bezel
    # within a few steps of the eye, so the raised lips need a finer pitch.
    for radius, d, line, dye in ((1.033,1.07,.09,IRON),(1.008,1.19,.095,rim),
                                  (.966,1.2,.077,BRASS),(.858,.96,.095,rim),
                                  (.45,.81,.062,BRASS),(.43,.81,.059,rim)):
        curve(c,[point(math.pi*i/72,radius,d) for i in range(145)],line,dye,normal=edge)
    for i in range(120):
        a = math.pi*i/60
        c.rod(point(a,.89,1),point(a,.946,1),.086,rim if i%5==0 else BRASS,normal=edge)
    ink = CREAM if moon else (69,36,23)
    # Roman lettering follows the turn of the dial. Counter-rotate the
    # back face's columns so the clock reads correctly from both spawns.
    labels = ("XII","I","II","III","IV","V","VI","VII","VIII","IX","X","XI")
    for i,label in enumerate(labels):
        if not moon and 4<i<8:
            continue
        a = -face*math.pi*i/6
        def numeral(u,v):
            dx,dy = -face*u*.42,v*.49+5.24
            return (x+math.cos(a)*dx+math.sin(a)*dy, h+math.cos(a)*dy-math.sin(a)*dx,
                    z+face*1.08)
        for j,ch in enumerate(label):
            mid = (j-(len(label)-1)/2)*1.48
            if ch=="I":
                c.rod(numeral(mid,-1),numeral(mid,1),.071,ink,normal=edge,pitch=.36)
            else:
                for sign in (-1,1):
                    stop = 0 if ch=="V" else -sign*.54
                    c.rod(numeral(mid+sign*.54,1),numeral(mid+stop,-1),.069,ink,
                          normal=edge,pitch=.36)
        for sign in (-1,1):
            wide = (len(label)-1)*.74+.51
            c.rod(numeral(-wide,sign),numeral(wide,sign),.052,ink,normal=edge,pitch=.38)
    for k in range(6):
        t = k*math.pi/3+.19
        u,v,w = point(t,1.033,1.24)
        c.dot((u,v,w),(.33,.33,.09),IRON,normal=edge)
        c.dot((u,v,w+.09*face),(.27,.27,.081),rim,normal=edge)
        c.rod((u-.21,v-.11,w+.22*face),(u+.21,v+.11,w+.22*face),.057,IRON,normal=edge)
    for a in range(60):
        t = a*math.pi/30
        c.dot(point(t,.368,.88),(.089,.089,.054),ink,normal=edge)
    for i in (range(-30,30) if moon else range(-21,22)):
        a = i*math.pi/30
        dye = GLASS if moon else (172, 31, 24) if i > 13 else IRON
        c.rod(point(a, .84, .94), point(a, .715 if i%5 == 0 else .782, .94),
              .117 if i%5 == 0 else .078, dye, normal=edge,pitch=.31)
    angle = x*.013 + z*.003
    c.rod(point(angle, -.24, 1.34), point(angle, .78, 1.34), .153,
          CREAM if moon else (155, 26, 24), normal=edge,pitch=.69)
    c.dot(point(0, 0, 1.39), (.57,.57,.21), IRON, normal=edge)
    c.dot(point(0, 0, 1.49), (.39,.39,.13), rim, normal=edge)


def fretwork(c, x, face, moon):
    """Wire inlay across the fluted side and two rows of slotted screws.
    The marks sit within the relief of the existing cover."""
    normal = (face,0,0)
    def point(u,h,d=.7):
        return x+face*(12+d), h, u
    rim = PEWTER if moon else GILT
    inset = (18,46,60) if moon else (51,26,18)
    for sign in (-1,1):
        for u in (10.9,12.6,14):
            for shift,width,dye in ((-.21,.16,inset),(0,.096,rim),(.28,.08,BRASS)):
                c.rod(point(sign*(u+shift),3,.35),point(sign*(u+shift),62,.35),
                      width,dye,normal=normal,pitch=1.9)
        # Two parallel ogees follow the ends of the vertical ribs.
        for lo, hi in ((10,1),(51,-1)):
            for edge in (0,.41):
                for i in range(24):
                    def end(j):
                        return point(sign*.45*j,lo+hi*(edge+5.34*(j/24)**1.56))
                    c.rod(end(i),end(i+1),.10,rim,normal=normal)
        for u in range(1,11,3):
            c.rod(point(sign*(u+.61),19,.56),point(sign*(u+.61),43,.56),
                  .11,inset,normal=normal,pitch=1.24)
    for h in (5,56):
        for u in (-10,-5,0,5,10):
            c.rod(point(u-.38,h-.13),point(u+.38,h+.34),.081,inset,normal=normal)
            for j in range(18):
                a = math.tau*j/18
                c.dot(point(u+.86*math.cos(a),h+.86*math.sin(a),.43),(.11,.105,.105),
                      rim if j < 9 else BRASS,normal=normal)
    for h in (29,54):
        # Narrow light slots set into the embossed band.
        for j in range(-22,23):
            u = .635*j
            c.rod(point(u,h-.4,.64),point(u,h+.4,.64),.12,inset,normal=normal)
        for dh in (-.94,.94):
            c.rod(point(-14,h+dh),point(14,h+dh),.11,rim,normal=normal,pitch=1.5)
    # A mariner's star stands proud of the darker flutes. Facets alternate
    # platinum and enamel, each with a different normal.
    def star(a,r,d):
        return point(r*math.sin(a),38+r*math.cos(a),d)
    for r,dye,thickness in ((5.68,inset,.32),(5.51,BRASS,.15),(5.21,rim,.09)):
        curve(c,[star(math.tau*i/76,r,.79) for i in range(77)],thickness,dye,normal=normal)
    for i in range(8):
        a = math.pi*i/4
        length = 3.1 if i%2 else 4.65
        for sign in (-1,1):
            base = star(a+sign*math.pi/8,1.64,.85)
            n = (face*.89,sign*.45*math.sin(a),-sign*.45*math.cos(a))
            for j in range(10):
                start = blend(base,star(a,.33,1.),j/9)
                c.rod(start,star(a,length,.9),.139,BRASS if sign==1 else rim,
                      optics.GOLD,n,pitch=.75)
    c.dot(star(0,0,1.2),(.22,.63,.63),rim,normal=normal)


def cover(c, x, moon, metal, light):
    """Do not widen the two 24 by 30 aiming obstructions in the simulation."""
    rim = PEWTER if moon else GILT
    for face in (-1, 1):
        c.tile((x-12, 0, face*15), (24, 0, 0), (0, 64, 0), .89,
               lambda xx,h,z: shade(metal,.78+.23*math.cos((xx-x)*1.31)+.17*h/64),
               optics.IRON, (0, 0, face))
        c.tile((x+face*12, 0, -15), (0, 0, 30), (0, 64, 0), .89,
               lambda xx,h,z: shade(metal,.68+.17*math.cos(z*1.07)+.21*h/64),
               optics.IRON, (face, 0, 0))
        dial(c, x, 41, face*15, 8.42, face, moon)
        def line(x1,h1,x2,h2,width,dye,d=.74):
            p = face*(15+d)
            c.rod((x+x1,h1,p),(x+x2,h2,p),width,dye,normal=(0,0,face),pitch=1.1)
        for sign in (-1,1):
            for u in (8.91,9.62,10.25,11.7):
                line(sign*u,3,sign*u,62,.115,IRON)
                line(sign*(u-.21),3,sign*(u-.21),62,.078,rim,.84)
            for h in (10,24,26,28,30,51,53,55,57,61):
                line(0,h,sign*11,h,.072,IRON)
                line(0,h+.17,sign*11,h+.17,.082,rim)
            for j in range(24):
                for h in (29,54):
                    u = sign*j*.42
                    line(u,h-.65,u+.23,h+.65,.082,BRASS,1)
            for h in (13,16,19,22):
                line(0,h-.64,sign*7.1,h-.64,.11,IRON,.97)
                line(0,h+.63,sign*7.1,h+.63,.087,rim,.97)
                for j in range(10):
                    u = sign*(j+.5)*.65
                    line(u,h-.43,u,h+.43,.081,IRON,1.14)
        for u in range(-8,9,4):
            for h in (5,25,53,61):
                line(u-.3,h-.17,u+.3,h+.17,.08,IRON,1.02)
        fretwork(c,x,face,moon)
        # Fluted escutcheon on the narrow face. Keep the silhouette of
        # the native obstacle while the two highlights turn independently.
        side = (face,0,0)
        for v in range(-9,10,3):
            dy = abs(v)*.58
            for offset,depth,r,tint,material in ((0,.02,.68,IRON,optics.IRON),
                    (0,.25,.35,rim,optics.GOLD),(-.24,.49,.096,CREAM,optics.ENAMEL)):
                c.rod((x+face*(12+depth),11+dy,v+offset),
                      (x+face*(12+depth),50-dy,v+offset),r,tint,material,side)
            for h in (11+dy,50-dy):
                c.dot((x+face*12.5,h,v),(.22,.93,.59),BRASS,normal=side)
                c.dot((x+face*12.74,h,v),(.13,.53,.31),rim,normal=side)
        for h in (5,56):
            for v in (-10,-5,0,5,10):
                c.dot((x+face*12.23,h,v),(.25,.91,.91),IRON,normal=side)
                c.dot((x+face*12.58,h+.12,v),(.22,.47,.47),rim,normal=side)
        for u in range(-8, 9, 4):
            for h in (5, 25, 53, 61):
                c.dot((x+u, h, face*15.6), (.45, .45, .33), rim)
        for h in (13, 16, 19, 22):
            c.rod((x-7, h, face*15.28), (x+7, h, face*15.28), .88, (39, 26, 23))
            c.rod((x-6, h, face*15.73), (x+6, h, face*15.73), .36, light, optics.LIGHT)
    c.tile((x-12, 64, -15), (24, 0, 0), (0, 0, 30), 1.3, BRASS, optics.GOLD)
    for h in (3, 7, 9, 26, 29, 51, 54, 58, 63):
        pts = [(x+dx, h, dz) for dx,dz in [(-12,-15),(12,-15),(12,15),(-12,15),(-12,-15)]]
        if h in (29, 54):
            curve(c, pts, .8, light, optics.LIGHT)
        else:
            curve(c, pts, .84 if h in (3, 63) else .36, rim)
            curve(c, [(u,y-.51,z) for u,y,z in pts], .15, (24,24,26),optics.IRON)
    for dx in (-11, 11):
        for dz in (-14, 14):
            c.tube((x+dx, 2, dz), (x+dx, 64, dz), 1.1, rim, optics.GOLD)
    for dz in (-18, 18):
        c.lights.append((x, 15, dz, *(optics.COOL if moon else optics.WARM), 61))


def firebox(c, x, z, side, number):
    """Cast door with a separate grate, firebed and raised hinge plates."""
    n = (0, 0, side)
    soot = (23, 31, 35)
    c.lights.append((x, 19, z+side*9, 3.9, 1.23, .32, 121))

    def pt(u, h, d):
        return x+u, h, z+side*d

    c.tile(pt(-19,0,0), (38,0,0), (0,36,0), 1.1,
           lambda u,h,v: shade(IRON, .57 + .12*math.cos(h*.71) + .31*h/36),
           optics.IRON, n)
    # Two different scales of variation create islands of clinker and
    # curling tongues of fire. Keep the near-black gaps between embers.
    for i in range(32):
        h = 7+i*.64
        for j in range(-21,22):
            u = j*.64
            fire = .73+.17*math.sin(u*1.17+math.sin(h*.56))+.1*math.sin(u*.44-h*.66)
            t = max(.025, fire + .25 - (i/31)**2 + c.rng.uniform(-.18,.19))
            c.dot(pt(u,h,.88), (.48,.54,.21), (320*t,140*t*t,40*t**3), material=optics.LIGHT)
    for u in range(-14,15,4):
        c.tube(pt(u,6,2),pt(u,28,2),.72,soot,optics.IRON,8)
        c.rod(pt(u+.51,6,2.51),pt(u+.51,28,2.51),.11,(206,75,24),optics.LIGHT)
    for a,b,w,dye in ((5.2,28.8,15,BRASS), (4.3,29.7,16,soot), (2.2,33.8,18,IRON)):
        pts = [pt(u,h,3) for u,h in [(-w,a),(w,a),(w,b-2),(w-2,b),(2-w,b),(-w,b-2),(-w,a)]]
        curve(c,pts,.62,dye,normal=n)
        curve(c,[(u,h+.4,v+side*.54) for u,h,v in pts],.116,
              GILT if dye == BRASS else PEWTER,normal=n)
    for u in (-17,17):
        for h in (8,24):
            c.tube(pt(u,h-2.5,3),pt(u,h+2.5,3),.95,BRASS,optics.GOLD,10)
            for j in (-2,2):
                c.rod(pt(u-1,h+j,4),pt(u+1,h+j,4),.31,soot,optics.IRON,n)
        for h in (3,15,31):
            c.dot(pt(u,h,3.5),(.54,.54,.31),GILT,normal=n)
    # Enamel number plate with engraved Roman numerals I through III.
    c.tile(pt(-5,29.6,3.2),(10,0,0),(0,5,0),.47,soot,optics.ENAMEL,n)
    for k in range(number):
        u = (k-(number-1)*.5)*1.62
        c.rod(pt(u,30.7,3.6),pt(u,33.6,3.6),.19,CREAM,optics.ENAMEL,n)
        for h in (30.7,33.6):
            c.rod(pt(u-.56,h,3.6),pt(u+.56,h,3.6),.13,CREAM,optics.ENAMEL,n)


def stacks(c, z):
    side = -1 if z > 0 else 1
    for x in (-118, -100, 98, 125):
        # Alternating copper strips catch the reflection along the pipe.
        for k in range(24):
            a = math.tau*k/24
            u, v = math.cos(a), math.sin(a)
            color = shade((169, 89, 53), .66+.26*u+.15*side*v)
            c.rod((x+u*6, 0, z+v*6), (x+u*6, 76, z+v*6), .91, color,
                  optics.GOLD, (u, 0, v))
        for dx in (-4.3,-1.2,3.6):
            c.rod((x+dx,0,z+side*5.9),(x+dx,75,z+side*5.9),.18,GILT,optics.GOLD)
        for h in (11, 39, 70):
            circlet(c, x, h, z, 6.75, 6.75, 1.2, IRON, optics.IRON)
            for dy in (-1, 1):
                circlet(c, x, h+dy, z, 7, 7, .57, BRASS)
                circlet(c, x, h+1.52*dy, z, 7.17, 7.17, .135, GILT)
            for k in range(12):
                a = k*math.pi/6
                u,v = math.cos(a), math.sin(a)
                c.dot((x+7.64*u,h,z+7.64*v),(.63,.65,.63),BRASS,normal=(u,0,v))
                c.dot((x+8*u,h,z+8*v),(.37,.37,.37),GILT,normal=(u,0,v))
                c.rod((x+8.27*u-.36*v,h,z+8.27*v+.36*u),
                      (x+8.27*u+.36*v,h,z+8.27*v-.36*u),.103,IRON,optics.IRON,(u,0,v))
        elbow = [(x,76+12*math.sin(k*math.pi/16),z-side*12*(1-math.cos(k*math.pi/16)))
                 for k in range(9)]
        elbow.append((x,88,z-39*side))
        for a,b in zip(elbow,elbow[1:]):
            c.tube(a,b,5.91,(176,86,48),optics.GOLD,20)
    for number, x in enumerate((-60, 0, 60), 1):
        firebox(c, x, z, side, number)
        for _ in range(32):
            size = c.rng.uniform(.15, .6)
            c.dot((x+c.rng.uniform(-16,16), c.rng.uniform(30, 83), z+side*c.rng.uniform(0,15)),
                  (size, size*1.8, size), (255,160,78), material=optics.LIGHT)


def proscenium(c, z, moon, metal, light):
    """A pierced fan above the top of the playable space. Each cast lip,
    tooth and enamel inset has its own depth, visible walking underneath."""
    face = -1 if z > 0 else 1
    normal = (0, 0, face)
    border = PEWTER if moon else GILT
    enamel = (30, 74, 109) if moon else (93, 38, 32)

    def point(x, h, depth):
        return x, h, z + depth*face

    def arch(x):
        return 142 - .00287*x*x

    def tracing(samples, width, tint, material=optics.GOLD):
        curve(c, samples, width, tint, material, normal)

    def circle(a, r, depth):
        return point(r*math.cos(a), 119+r*math.sin(a), depth)

    for sign in (-1, 1):
        for k in (-1, 0, 1):
            x = sign*(128+3.8*k)
            c.tube(point(x, 1, 0), point(x, 96, 0), 1.87, metal, optics.IRON, 10)
            c.rod(point(x, 1, 2), point(x, 96, 2), .41,
                  light if k == 0 else border, normal=normal)
        for h in (6, 10, 87, 91, 94):
            a, b = sign*121, sign*135
            c.tube(point(a,h,0), point(b,h,0), 1.27, BRASS, optics.GOLD, 8)

        # The pierced triangles let the sky and the engine room show through.
        for i in range(9):
            x = 32 + 10*i
            t = math.tau*i/9
            h = 105 - .002*(x-40)**2
            top = point(sign*x, arch(x), .5)
            base = point(sign*(x-6), h, .5)
            tip = point(sign*(x+4), h+2, .5)
            tracing([top, base, tip, top], .47, border)
            c.rod(base, point(sign*(x-6), h+6, .5), .62, light, optics.LIGHT)
            c.dot(point(sign*x, arch(x)-3, 1), (1.19,1.32,.34), shade(GILT,.92+.08*math.cos(t)))

    for lane, width, depth, dye, finish in ((6.4,1.24,0,BRASS,optics.GOLD),
                                            (5.67,.35,1.7,CREAM,optics.GOLD),
                                            (3,1.95,0,enamel,optics.ENAMEL),
                                            (0,1.3,0,border,optics.GOLD),
                                            (-.7,.52,1.4,light,optics.LIGHT)):
        tracing([point(x, arch(x)+lane, depth) for x in range(-128,129,2)], width, dye, finish)
    for x in range(-126,127,4):
        c.dot(point(x, arch(x)+3, 2.1), (.52,.57,.42), GILT, normal=normal)

    for r, width, depth, tint in ((19,.54,2,CREAM), (20.2,.81,1,BRASS), (22,.46,1,light),
                                  (26,.37,1,IRON), (27.2,.7,2,GILT), (28.6,.31,1,border)):
        tracing([circle(math.tau*i/120,r,depth) for i in range(121)], width, tint)
    for k in range(60):
        a = math.tau*k/60
        c.rod(circle(a,22,2), circle(a,26 if k%5 == 0 else 24.1,2),
              .63 if k%5 == 0 else .28, border, normal=normal)
    for j in range(-33,34):
        for k in range(-33,34):
            x, h = j*.57, k*.57
            r = math.hypot(x,h)
            if r > 19:
                continue
            if moon and r <= 16.9 and math.hypot(x-6.6,h-4.2) > 15:
                c.dot(point(x,119+h,2), (.42,.42,.14), shade(CREAM,.9+.1*math.cos(x*.39)),
                      material=optics.LIGHT)
            else:
                c.dot(point(x,119+h,0), (.43,.43,.17), shade(enamel,1.2-.53*r/19),
                      material=optics.ENAMEL, normal=normal)
    if moon:
        # Trace the two intersecting circular arcs at the edge of the
        # crescent. Their hairlines cover the steps in the ivory fill.
        for x0,y0,r in ((0,0,16.9),(6.6,4.2,15)):
            for i in range(280):
                a = i*math.tau/280
                x = x0+r*math.cos(a)
                y = y0+r*math.sin(a)
                if math.hypot(x,y)<=16.91 and math.hypot(x-6.6,y-4.2)>=14.99:
                    c.dot(point(x,119+y,2.38),(.32,.32,.19),CREAM,material=optics.LIGHT)
        for u,v,s in ((6,7,3.5),(10,0,1.7),(-2,11,1),(-4,3,1.55),
                      (5,-5,.84),(1,6,.68),(11,-7,.65)):
            for i in range(8):
                a = math.pi*i/4
                r = s*(.5 if i%2 else 1)
                c.rod(point(u,119+v,.62),point(u+r*math.sin(a),119+v+r*math.cos(a),.62),
                      .14 if i%2 else .23,CREAM,optics.LIGHT,normal,pitch=.86)
        for k in range(60):
            t = k*math.pi/30
            c.dot(circle(t,18,.51),(.19,.19,.13),GILT,normal=normal)
    else:
        for i in range(12):
            a = i*math.tau/12
            tracing([circle(a-.24,4.5,2),circle(a,17.8,2),circle(a+.24,4.5,2)], .51, GILT)
            c.rod(circle(a,5,2), circle(a,14,2), .72, light, optics.LIGHT)
        for r, color in ((5.2,GILT),(4,BRASS),(2.8,CREAM)):
            tracing([circle(math.tau*i/32,r,2) for i in range(33)], .73, color)
        c.dot(point(0,119,2), (1.9,1.9,.51), light, material=optics.LIGHT)


def rail(c, a, b, moon):
    """Pierced balustrade below the original handrail."""
    length = math.dist(a,b)
    x,z = a
    dx,dz = (b[0]-x)/length,(b[1]-z)/length
    def at(s,h,d=0):
        return x+s*dx+d*dz, h, z+s*dz-d*dx
    tint = PEWTER if moon else GILT
    n = (dz,0,-dx)
    for h in (8.86,12.86,17.39,20.52):
        c.rod(at(0,h),at(length,h),.164,shade(IRON,1.25),optics.IRON,n,pitch=2.76)
        c.rod(at(0,h+.29),at(length,h+.29),.13,tint,optics.GOLD,n,pitch=2.76)
    count = round(length/14)
    step = length/count
    for j in range(count):
        u = j*step
        c.rod(at(u,1),at(u,19),.56,BRASS,optics.GOLD,n)
        c.rod(at(u,1,.7),at(u,19,.7),.13,tint,optics.GOLD,n,pitch=1.64)
        for h in (4,15):
            c.dot(at(u,h),(.89,1,.89),tint,normal=n)
        for sign in (-1,1):
            curve(c,[at(u+.5*step+step*.5*math.cos(i*math.pi/12),
                        6+sign*3.3*math.sin(i*math.pi/12)) for i in range(13)],.24,
                  tint,optics.GOLD,n)
        c.dot(at(u+.5*step,6),(.47,.77,.47),tint,normal=n)


def carve(moon):
    c = Cloud(793 if moon else 112)
    metal = (75,104,124) if moon else (136,66,42)
    light = (116,233,225) if moon else (255,143,67)
    accent = (51,97,121) if moon else (124,50,46)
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
    c.tile((-146,.14,-106),(292,0,0),(0,0,212),1.38,deck,optics.PLANK,alpha=.10)
    for row in range(-8, 9):
        z = row*12
        c.rod((-146,.46,z),(146,.46,z),.35,(42,26,28))
        c.rod((-146,.48,z+.8),(146,.48,z+.8),.18,shade(metal,1.18))
        for x in range((-row*31+144)%68-144, 144, 68):
            c.rod((x,.47,z),(x,.47,z+12),.35,(42,26,28))
            for dx in (-1.6,1.6):
                for dz in (2.3,9.7):
                    c.dot((x+dx,.55,z+dz),(.52,.18,.52),BRASS)
    c.lights.append((0,122,0,*(optics.COOL if moon else optics.WARM),263))
    if moon:
        river(c)
    # Lights, structural ribs and chimney pipes occupy different depths on the actual decks.
    # Crossing the doorway changes their parallax just like the native masonry around them.
    for z in (-169, 174):
        if moon:
            for x in (-136, -68, 68, 136):
                c.tube((x,4,z),(x,92,z),2.2,PEWTER,optics.SILVER,20)
                for h in (15,26,54,57,82,88):
                    circlet(c,x,h,z,2.71,2.71,.31,BRASS,count=24)
                    circlet(c,x,h+.63,z,2.71,2.71,.23,GILT,count=24)
                for side in (-1,1):
                    for xx in (-1.34,0,1.34):
                        v = z+side*(2.16 if xx else 2.48)
                        c.rod((x+xx,4,v),(x+xx,91,v),.16,shade(IRON,1.15),optics.IRON,(0,0,side))
                c.rod((x,84,z),(x*.75,105,z-12),1.2,PEWTER)
                c.rod((x*.75,105,z-12),(x*.75,91,z-12),.7,IRON)
                lamp(c,x*.75,79,z-12,True)
            for k in range(290):
                r = c.rng.uniform(.16,.65)
                c.dot((c.rng.uniform(-143,143),c.rng.uniform(61,188),z*1.21),
                      (r,r,.21),CREAM,material=optics.LIGHT)
        else:
            stacks(c,z)
            engine_wall(c,z)
        for i in range(-11,12):
            x = i*12
            h = 81+23*(i/11)**2
            if i<11:
                c.rod((x,h,z),(x+12,81+23*((i+1)/11)**2,z),.41,IRON)
            pendant(c,x,h-3,z,1.71,moon)
            c.dot((x,h-2,z),(4,5,4),light,.16,material=optics.LIGHT)
    # The illuminated boundary and a marquetry compass surround an open native floor.
    for x in (-146,146):
        rail(c,(x,-106),(x,106),moon)
        for h,r,col in [(2,.7,light),(11,1.3,BRASS),(19,1.1,GILT)]:
            c.tube((x,h,-106),(x,h,106),r,col,optics.GOLD)
    for z in (-106,106):
        rail(c,(-146,z),(146,z),moon)
        for h,r,col in [(2,.7,light),(11,1.3,BRASS),(19,1.1,GILT)]:
            c.tube((-146,h,z),(146,h,z),r,col,optics.GOLD)
    medallion(c,0,1.21,0,63,PEWTER if moon else GILT,accent,16)
    for i in range(96):
        a = i*math.pi/48
        c.inlay((60*math.cos(a),1.2,60*math.sin(a)),
                (62*math.cos(a),1.2,62*math.sin(a)),.34,light,optics.ENAMEL)
    for x in (-78,78):
        cover(c,x,moon,metal,light)
    # Matching proscenia read from either starting mark. Leave the sides
    # of the gallery open for the engine portals.
    for z in (-130,130):
        proscenium(c, z, moon, metal, light)
    for x in (-144,144):
        for z in (-104,-52,0,52,104):
            c.tube((x,0,z),(x,36,z),1.8,metal,optics.IRON)
            for h in (6,18,32):
                circlet(c,x,h,z,3.18,3.18,.74,BRASS,count=14)
            c.dot((x,37,z),(2,3,2),CREAM,material=optics.LIGHT)
            c.dot((x,37,z),(6,7,6),light,.21,material=optics.LIGHT)
            c.lights.append((x,37,z,*(optics.COOL if moon else optics.WARM),77))
        for dz in (-89,-31,31,89):
            rib = [(x,38,dz), (x,84,dz), (x*.81,108,dz), (x*.58,125,dz), (0,150,dz)]
            # Retain a view of the native ceiling and portals between the ribs.
            for a,b in zip(rib,rib[1:]):
                c.tube(a,b,1.89,metal,optics.IRON,9)
                c.rod((a[0],a[1]-1.8,dz),(b[0],b[1]-1.8,dz),.28,light,optics.LIGHT)
            for k in range(12):
                u = k/12
                c.dot((x*.58*u,147-25*u,dz),(.52,.74,.52),GILT)
    for x in (-83.5,0,83.5):
        h = 149 if x == 0 else 124
        c.tube((x,h,-128),(x,h,128),.94,BRASS,optics.GOLD,8)
    name = "moonwake-ring" if moon else "boiler-ring"
    c.write(name)
    footlights.private(name, c.lights, ring=True)


if __name__ == "__main__":
    carve(False)
    carve(True)
