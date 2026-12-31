"""Carve three walkable table worlds in the same local coordinates as the browser doors."""
import math
import random

from carve import (Cloud, GILT, CREAM, IRON, BRASS, GLASS, blend, circlet,
                   curve, lamp, pendant, shade, yaw)
import optics


ROOMS = [
    ("crown-keep", 232, (28, 99, 70), (110, 72, 51), (212, 164, 91)),
    ("signal-yard", 232, (130, 43, 49), (60, 76, 91), (196, 152, 99)),
    ("winter-garden", 188, (43, 100, 98), (44, 82, 77), (191, 170, 147)),
]
SOUTH, NORTH, CEILING = -264, 228, 164


def hall(c, kind, width, felt, panel, metal):
    c.lights.append((0,132,0, *optics.WARM, 280))
    for side in (-1, 1):
        c.lights.append((side*81,83,-148, *[optics.WARM,optics.WARM,optics.COOL][kind], 198))
    def pavement(x, h, z):
        ix, iz = math.floor(x/24), math.floor(z/24)
        if kind == 0:
            field = (116, 99, 75) if (ix+iz)%2 else (79, 75, 62)
        elif kind == 1:
            field = (82, 69, 64) if iz%2 else (98, 79, 68)
        else:
            field = (104, 126, 112) if (ix+iz)%2 else (68, 88, 84)
        # Contact shadows keep the rail, chairs and columns grounded as the eye moves.
        rx, rz = (100, 66) if kind == 2 else (161, 88)
        shade_factor = 1 - .39*math.exp(-((x/rx)**4 + (z/rz)**4))
        shade_factor -= .20*math.exp(-(x/22)**2) * math.exp(-((abs(z)-138)/17)**2)
        return shade(field, shade_factor*c.rng.uniform(.93, 1.04))
    c.tile((-width, 0, SOUTH), (width*2, 0, 0), (0, 0, NORTH-SOUTH), 4.5, pavement,
           optics.WALNUT if kind==1 else optics.TILE, alpha=.084)
    for z in range(-240, NORTH, 24):
        c.rod((-width,.45,z),(width,.45,z),.23,shade(panel,.36))
    for x in range(-192,193,24):
        c.rod((x,.45,SOUTH),(x,.45,NORTH),.23,shade(panel,.36))
    # Keys lie flush in the stone. A dark recessed line separates each
    # brass stripe from the enamel cabochons and from the tile grout.
    for side in (-1,1):
        for x in (48,53,94,99):
            for dx,tint,w in ((0,shade(panel,.45),.34),(.26,metal,.126)):
                u=side*(x+dx)
                c.inlay((u,.23,SOUTH),(u,.23,NORTH),w,tint)
        for z in range(-240,NORTH,24):
            for scale, dye, w in ((1,shade(panel,.43),.35),(.96,metal,.16),(.79,metal,.081)):
                c.outline([(side*(74+x*scale),.26,z+y*scale) for x,y in
                           [(-14,0),(0,-11),(14,0),(0,11),(-14,0)]],w,dye)
            for x in (57,91):
                c.dot((side*x,.26,z),(1.4,.088,1.4),shade(panel,.65))
                c.dot((side*x,.36,z),(.86,.09,.86),metal)
            for w,tint,h in ((3.2,shade(panel,.38),.22),(2.52,metal,.29),(2,shade(felt,.75),.37)):
                c.dot((side*74,h,z),(w,.075,w),tint,material=optics.ENAMEL)
    c.tile((-width, CEILING, SOUTH), (width*2, 0, 0), (0, 0, NORTH-SOUTH), 6,
           lambda x,h,z: shade(panel, .63+.25*math.cos(x*.031)*math.sin(z*.057)),
           optics.WALNUT, (0,-1,0), alpha=.084)
    # A stained-glass oculus with lapis and enamel in a different palette per room.
    for r in (39,65,71,95):
        circlet(c,0,154,0,r,r,.85,metal,count=88)
    for j in range(24):
        a = j*math.pi/12
        b = a+math.pi/12
        c.rod((0,154,0),(95*math.cos(a),154,95*math.sin(a)),.56,metal)
        for i in range(18):
            r = 4+i*5
            dye = (metal if 64 < r < 72 else (felt if j%2 else (48,93,131)))
            for k in range(4):
                v = a+(b-a)*(k+.5)/4
                c.dot((r*math.cos(v),155,r*math.sin(v)),(min(4,r*.05),.45,3),
                      shade(dye,.95+.26*math.sin(.103*r)),material=optics.LIGHT)
        c.rod((94*math.cos(a),154,94*math.sin(a)),(94*math.cos(a),145,94*math.sin(a)),.45,metal)
        pendant(c,94*math.cos(a),142,94*math.sin(a),1.65,kind==2)
    # A freestanding pavilion reads as part of the gaming floor from every aisle.
    # Leave its perimeter open at eye level for the approach and retreat on foot.
    for side in (-1, 1):
        x = side*(width-4)
        for z in (-220, -77, 74, 205):
            c.tube((x, 1, z), (x, 143, z), 3.4, shade(panel, .78), optics.WALNUT)
            # Fluted posts carry the upper gallery. Let every bead and
            # brass wire catch the table lights separately as the eye turns.
            for i in range(16):
                a = (i+.5)*math.pi/8
                dx, dz = math.cos(a), math.sin(a)
                def ridge(h, d):
                    return x+d*dx, h, z+d*dz
                v = (dx,0,dz)
                if i%2:
                    c.rod(ridge(9,3.59),ridge(136,3.59),.225,shade(panel,.36),
                          optics.WALNUT,v)
                else:
                    c.rod(ridge(9,3.65),ridge(136,3.65),.19,metal,optics.GOLD,v)
                    for h in (13,83,89,129):
                        c.dot(ridge(h,3.98),(.43,.91,.43),metal,material=optics.GOLD,normal=v)
            for h, r in ((3,7), (10,5), (86,4), (132,6), (142,8)):
                c.dot((x,h,z),(r*.78,1.12,r*.78),shade(panel,.62))
                for u in (-1,1):
                    circlet(c,x,h+u*.94,z,r,r,.33,metal,count=32)
                circlet(c,x,h,z,r+.36,r+.36,.27,shade(metal,.73),count=32)
            curve(c, [(x,122,z), (x-side*5,136,z), (x-side*19,145,z),
                      (x-side*32,149,z)], 1.4, metal)
            if z in (-77, 205):
                lamp(c, x-side*7, 111, z, kind==2)
        c.tube((x,144,SOUTH),(x,144,NORTH),1.7,shade(panel,.6),optics.WALNUT)
        for dh in (-1.7,0,1.7):
            a = x-side*(1.9 if dh==0 else .72)
            c.rod((a,144+dh,SOUTH),(a,144+dh,NORTH),.23,metal)
    # The pietra-dura compass marks the promenade side of the floor.
    for side in (-1,1):
        for i in range(5):
            z = SOUTH+18+i*13
            curve(c, [(side*10,1.7,z), (side*15,1.7,z+5),
                      (side*10,1.7,z+9)], .62, metal)
    def joist(x,y,z,along):
        # A carved dark rebate, two rolled edges and a row of tacks.
        def at(u,h,off):
            return (x+off,y+h,z+u) if along else (x+u,y+h,z+off)
        lo,hi = (SOUTH,NORTH) if along else (-width,width)
        c.tube(at(lo,0,0),at(hi,0,0),2.6,shade(panel,.78),optics.WALNUT,16)
        for d in (-1,1):
            for h,off,w,tint in ((-2.1,1.8,.23,metal),(-.35,2.83,.21,metal),
                                  (-2.63,.61,.14,shade(metal,.69))):
                c.rod(at(lo,h,off*d),at(hi,h,off*d),w,tint,optics.GOLD,(0,-1,0))
        for u in range(lo+8,hi,7):
            c.dot(at(u,-2.83,0),(.43,.21,.43),metal,material=optics.GOLD,normal=(0,-1,0))
    for x in (-width+10, -width/2, 0, width/2, width-10):
        joist(x,157,0,True)
    for z in (-200,-78,56,170):
        joist(0,151,z,False)
        # A continuous rolled brass edge surrounds openwork spandrels.
        for sign in (-1,1):
            def arc(t,h=0,dz=0):
                return sign*(width-115+108*math.cos(t)),68+h+72*math.sin(t),z+dz
            for h in (0,6):
                for i in range(52):
                    t = i*math.pi/104
                    t1 = (i+1)*math.pi/104
                    for shift,stroke,dye in ((-.53,.25,metal),(0,.32,shade(panel,.51)),(.53,.23,metal)):
                        c.rod(arc(t,h+shift),arc(t1,h+shift),stroke,dye,pitch=1.71)
            for i in range(23):
                t = math.pi*(i+1)/48
                a = math.pi*(i+1.5)/48
                b = math.pi*(i+2)/48
                c.rod(arc(t,.74),arc(a,5.34),.18,metal,pitch=1.57)
                c.rod(arc(a,5.34),arc(b,.74),.18,metal,pitch=1.57)
                c.dot(arc(t,0),(.47,.49,.47),metal)
            for dx in range(14,97,9):
                h = 74+72*math.sqrt(1-(1-dx/108)**2)
                u = sign*(width-7-dx)
                c.rod((u,h,z),(u,149,z),.21,metal)
                c.rod((u,h-6,z),(u,h-8,z),.12,metal)
                pendant(c,u,h-8,z,1.3,kind==2)


def chair(c, side, z, felt, metal):
    """Turned walnut, brass nails, cabriole legs and a tufted velvet back."""
    oak, dark = (113,55,32), (43,22,20)
    for sign in (-1,1):
        x = sign*11
        for dz in (-7,7):
            c.foot(x+sign,.50,z+dz+side,1.8,1.8)
            points = [(x+sign*dx,h,z+dz+side*dd) for h,dx,dd in
                      [(0,1,1),(2,.6,0),(6,-.5,-.6),(9,-.6,0),(13,0,0)]]
            for a,b in zip(points,points[1:]):
                c.tube(a,b,1.01,oak,optics.WALNUT)
            curve(c,[(u+sign*.72,h,v+side*.55) for u,h,v in points],.17,metal)
            for h in (1.3,9,11):
                c.dot((x,h,z+dz),(1.42,.45,1.42),metal)
        c.rod((x,10,z+side*7),(x,25,z+side*13),1.22,dark)
        c.rod((x+.75,10,z+side*7),(x+.75,25,z+side*13),.31,metal)
        c.rod((x,4,z-7),(x,4,z+7),.49,oak)
    c.tile((-13,14,z-9),(26,0,0),(0,0,18),.74,shade(felt,1.17),optics.VELVET)
    for h,stroke,dye in ((12,.95,oak),(13,.22,metal),(14,.63,felt),(14.6,.14,metal)):
        curve(c,[(x,h,z+dz) for x,dz in [(-13,-9),(13,-9),(13,9),(-13,9),(-13,-9)]],stroke,dye)

    def back(x,h,lift=0):
        return (x,h,z+side*(14+.135*(h-26)-.012*x*x+lift))

    # Tiny diamonds of light between the buttons. Each cushion has a
    # shallow physical relief with a normal for moving specular highlights.
    for j in range(80):
        h = 20+(j+.5)*.2
        for i in range(116):
            x = (i-57.5)*.2
            if h > 34+2*math.cos(x*.18):
                continue
            u, v = (x+h-27)*math.pi/6, (x-h+27)*math.pi/6
            lift = abs(math.sin(u)*math.sin(v))
            color = shade(felt, (.46+.99*math.sqrt(lift))*(1-.08*math.cos(3*x)))
            c.dot(back(x,h,lift*.7), (.15,.15,.11), color, material=optics.VELVET,
                  normal=(x*.02-.23*math.sin(u+v),.16*math.sin(u-v),side))
    for j in range(-2,3):
        for x in range(-12+(j%2)*3,11,6):
            if abs(x)>10:
                continue
            h = 27+3*j
            c.dot(back(x,h,.51),(.39,.39,.21),dark)
            c.dot(back(x,h,.78),(.24,.24,.19),metal,material=optics.GOLD)
            c.dot(back(x-.04,h+.08,.91),(.086,.086,.12),CREAM,material=optics.LIGHT)
            for k in (-1,1):
                for p in range(1,5):
                    u,v = x+side*p*.67,h+k*p*.67
                    if not 20 < v < 34 or abs(u)>11:
                        continue
                    c.rod(back(u,v,.32),back(u+.29*side,v+.29*k,.32),.044,
                          shade(felt,1.56),optics.LINEN,pitch=.22)
    for side_x in (-1,1):
        for j in range(4):
            h = 19.55+j*4.27
            x = 11.72*side_x
            c.tube(back(x,h),back(x,h+4.27),.84,oak,optics.WALNUT,18)
            c.rod(back(x,h,.88),back(x,h+4.27,.88),.073,metal,pitch=.54)
            for delta in (-.54,.54):
                c.rod(back(x+delta,h,.91),back(x+delta,h+4.27,.91),.081,dark,pitch=.55)
        for h in (19,20,31,35,36):
            circlet(c,*back(side_x*11.72,h),1.11,1.11,.13,metal,count=20)
        c.tube(back(x,35.6),back(x,37.77),.7,metal,optics.GOLD)
        c.dot(back(x,37.62),(.67,.84,.67),metal)
        c.dot(back(x,38.4),(.33,.4,.33),CREAM)
    for lift,thickness,dye in ((0,.84,dark),(.62,.32,oak),(.7,.14,metal)):
        curve(c,[back(x*.5,34.3+2*math.cos(x*.09),lift) for x in range(-24,25)],thickness,dye)
        curve(c,[back(x*.5,19.65,lift) for x in range(-24,25)],thickness,dye)
    for i in range(-9,10):
        c.dot(back(i*1.13,20.65,.72),(.23,.23,.23),metal)
    for dx in (-1,1):
        curve(c,[back(dx*(1.3+.19*t)*math.sin(t*.32),36.5+.21*t,.58) for t in range(14)],
              .18,metal)
    c.dot(back(0,37.2,.6),(.8,1.6,.6),metal)


def ace(c, x, z, red):
    """Cut linen, double key line, mirrored indices and a two-colour suit."""
    ink = (173,28,33) if red else (19,25,33)
    paper = (244,225,185)
    c.foot(x,26.28,z,3.7,5,.49)
    c.tile((x-3.27,26.69,z-4.6),(6.54,0,0),(0,0,9.2),.31,paper,optics.LINEN)
    edge = [(-2.9,-4.23), (2.9,-4.23), (2.9,4.23), (-2.9,4.23), (-2.9,-4.23)]
    c.outline([(x+a,26.8,z+b) for a,b in edge], .051, ink, optics.LINEN)
    for side in (-1,1):
        a,b = x-2*side, z+3.21*side
        for path in [[(-.44,-.67),(0,.69),(.44,-.67)], [(-.35,-.15),(.35,-.15)]]:
            for (p,q),(u,v) in zip(path,path[1:]):
                c.rod((a+p,26.86,b+side*q),(a+u,26.86,b+side*v),.09,ink,
                      optics.LINEN,(0,1,0),pitch=.16)
        c.dot((a,26.85,b-1.35*side),(.23,.06,.31),ink,material=optics.LINEN)
    for i in range(-13,14):
        # The spade flares at the foot, the diamond has straight, tapered edges.
        w = (14-abs(i))*.12 if red else min((14-i)*.16, math.sqrt(max(0,1-((i+2)/7)**2))+.88)
        if not red and i < -5:
            w = .24+.007*(i+7)**2
        y = z+i*.164
        c.rod((x-w,26.89,y),(x+w,26.89,y),.112,ink,optics.LINEN,(0,1,0),pitch=.29)
    c.dot((x,26.98,z),(.28,.047,.39),paper,material=optics.LINEN)


def stakes(c, z):
    """Turned striped chips on a shadowed rail, a red and a black ace."""
    for col, dye in enumerate(((174,39,40), (212,174,105), (39,77,128))):
        x = -25+col*9
        accent = CREAM if col != 1 else (42,67,84)
        c.foot(x,26.28,z,3.23,3.23,.77)
        def at(a,h,r=3):
            return x+r*math.cos(a),h,z+r*math.sin(a)
        for j in range((3,2,5)[col]):
            h = 26.62+j*.91
            for i in range(42):
                a = math.tau*(i+j*.7)/42
                tint = accent if i%7 < 2 else dye
                n = (math.cos(a),0,math.sin(a))
                for y, factor in ((-.29,.66), (0,1), (.29,1.15)):
                    c.dot(at(a,h+y),(.109,.19,.32),shade(tint,factor),quat=yaw(a),
                          material=optics.ENAMEL,normal=n)
                c.dot(at(a,h+.401),(.16,.053,.34),shade(tint,.51),quat=yaw(a),
                      material=optics.ENAMEL)
        c.dot((x,h+.32,z),(1.82,.082,1.82),dye,material=optics.ENAMEL)
        for r,w,color in ((2.46,.24,dye),(2.17,.117,accent),(1.87,.15,dye)):
            c.outline([at(i*math.pi/16,h+.44,r) for i in range(33)],w,color,optics.ENAMEL)
        for i in range(6):
            c.dot(at(i*math.pi/3,h+.43,1.47),(.18,.06,.18),accent)
        c.dot((x,h+.48,z),(.51,.071,.51),accent)
    ace(c,15.7,z,True)
    ace(c,22.91,z+.43,False)


def footrail(c, rx, rz, wood, metal):
    """Turned pedestals, dark flutes and an oval brass rail between them."""
    dark = shade(wood,.53)
    a,b = .67*rx,.54*rz
    for x in (-a,a):
        for z in (-b,b):
            c.foot(x,.65,z,8,7,.81)
            c.tube((x, 1, z), (x, 24, z), 4.4, wood, optics.WALNUT, 24)
            for side in range(16):
                t = side*math.pi/8
                normal = (math.cos(t),0,math.sin(t))
                u,v = x+4.4*normal[0],z+4.4*normal[2]
                c.rod((u,6,v),(u,17,v),.37,dark,optics.WALNUT,normal,pitch=1.33)
            for h,r,w,dye in ((1.6,6,1.3,wood), (2.2,6.4,.51,metal), (3.4,5.3,.97,wood),
                              (5.1,5,.37,metal), (15.6,4.6,.26,metal), (17,5.7,1.32,wood),
                              (19,6.8,.54,metal), (20.5,7.2,1.18,wood)):
                for i in range(28):
                    def edge(j):
                        a=math.pi*j/14
                        return x+r*math.cos(a),h,z+r*math.sin(a)
                    mat = optics.GOLD if dye == metal else optics.WALNUT
                    if w < .5:
                        c.rod(edge(i),edge(i+1),w*.42,dye,mat,pitch=.84)
                    else:
                        c.tube(edge(i),edge(i+1),w,dye,mat,10)
            c.tube((x,19,z), (x,24,z), 7, wood, optics.WALNUT, 26)
    def point(t):
        return a*math.sqrt(2)*math.cos(t), 5, b*math.sqrt(2)*math.sin(t)

    for i in range(120):
        start,stop = point(i*math.tau/120),point((i+1)*math.tau/120)
        c.tube(start,stop,.91,shade(metal,.84),optics.GOLD,20)
        for delta,rgb in ((-.25,shade(wood,.69)),(.72,metal)):
            c.rod((start[0],start[1]+delta,start[2]),(stop[0],stop[1]+delta,stop[2]),
                  .23,rgb,pitch=1.12)
        if i%4 == 0:
            c.tube(start,tuple(v+.23*(w-v) for v,w in zip(start,stop)),
                   1.09,shade(metal,.68),optics.GOLD,16)
        c.dot((start[0],.59,start[2]),(3.66,.05,3.66),(13,9,14),.19,material=optics.LIGHT)


def embroidery(c, kind, rx, rz, felt, metal):
    """Silk thread lies flat against the velvet, including at the near edge."""
    shade_line = shade(felt,.51)
    for scale, width, color in ((.823,.18,shade_line),(.829,.12,metal),(.85,.12,metal),
                                (.861,.24,shade_line),(.91,.23,metal),(.92,.15,shade_line)):
        c.outline([(scale*rx*math.cos(i*math.pi/96),26.32,scale*rz*math.sin(i*math.pi/96))
                   for i in range(193)], width, color, optics.LINEN)
    for i in range(96):
        a=i*math.tau/96
        c.dot((.887*rx*math.cos(a),26.36,.887*rz*math.sin(a)),
              (.28,.09,.86),metal,quat=yaw(a),material=optics.LINEN)
    def stitch(path,width=.16,color=metal):
        c.outline([(x,26.31,z) for x,z in path], width, color, optics.LINEN)
    for x in (-36,0,36):
        for a,b,w,dye in ((10.4,6.7,.34,shade_line),(10,6.3,.17,metal),(9.3,5.6,.107,metal)):
            points = [(a-2,b),(-a+2,b),(-a,b-2),(-a,2-b),(2-a,-b),(a-2,-b),(a,2-b),(a,b-2),(a-2,b)]
            stitch([(x+u,v-24) for u,v in points],w,dye)
        for sign in (-1,1):
            c.dot((x+7.94*sign,26.36,-24),(.26,.08,.61),metal)
    if kind==0:
        points = [(-16,-4),(-20,9),(-9,2),(0,15),(9,2),(20,9),(16,-4),(-16,-4)]
        for w,color in ((.67,shade_line),(.32,metal)):
            stitch(points,w,color)
        for x,z in points[1:6]:
            c.dot((x,26.44,z),(1.09,.16,1.09),CREAM)
        for x in (-9,0,9):
            stitch([(x-2,-1),(x,1),(x+2,-1),(x,-3),(x-2,-1)])
        stitch([(-16,-5.8),(16,-5.8)],.36)
    elif kind==1:
        # Rail wheel with spokes, hub, and swept wings.
        for r,w in ((3,.34),(9,.23),(10,.35)):
            stitch([(r*math.cos(i*math.pi/24),2+r*math.sin(i*math.pi/24)) for i in range(49)],w)
        for i in range(12):
            a = i*math.pi/6
            stitch([(r*math.cos(a),2+r*math.sin(a)) for r in (3,9)])
        for side in (-1,1):
            for i in range(5):
                z = 9-3*i
                stitch([(11*side, z),((31-3*i)*side,z+3),((28-3*i)*side,z+.6),(11*side,z-1),(11*side,z)])
    else:
        for i in range(7):
            a = i*math.tau/7
            def petal(u,v):
                return u*math.cos(a)+v*math.sin(a),2+u*math.sin(a)-v*math.cos(a)
            stitch([petal(u,v) for u,v in [(3,0),(8,-3),(14,0),(8,3),(3,0)]],.24,(234,182,173))
            stitch([petal(3,0),petal(11,0)])
        c.dot((0,26.4,2),(2,.16,2),CREAM,material=optics.LINEN)


def table_size(kind):
    return (91, 61) if kind == 2 else (148, 81)


def underside(c, kind, metal):
    """Close the oval apron. The floor sees this side of the table."""
    rx, rz = table_size(kind)
    wood = (77, 45, 31)
    down = (0, -1, 0)
    # Wide boards run down the long axis. Leave a mitred border and
    # two narrow brass fillets next to the turned lip at height 18.
    for j in range(-rz, rz+1):
        z = j * 1.5
        if abs(z) >= rz:
            continue
        for i in range(-rx, rx+1):
            x = i * 1.5
            r2 = (x/rx)**2 + (z/rz)**2
            if r2 > 1:
                continue
            seam = .72 if j % 10 == 5 else 1
            grain = .92 + .14*math.sin(z*2 + math.sin(x*.09) + .1*x)
            if r2 > .82:
                seam = .64 + .37*math.cos(r2*57)**2
            c.dot((x, 18.28, z), (1.14, .14, 1.14),
                  shade(wood, seam*grain), material=optics.WALNUT, normal=down)
    for radius, width in ((.908, .17), (.948, .31)):
        def point(i):
            angle = math.tau*i/240
            return (radius*rx*math.cos(angle), 18, radius*rz*math.sin(angle))
        for i in range(240):
            c.rod(point(i), point(i+1), width, metal, optics.GOLD, down, pitch=.74)


def chairs_and_felt(c, kind, felt, metal):
    rx, rz = table_size(kind)
    wood = (73, 44, 31)
    footrail(c,rx,rz,wood,metal)
    for z in range(-rz, rz+1):
        for x in range(-rx, rx+1):
            r = (x/rx)**2+(z/rz)**2
            if r <= 1:
                light = .88 + .20*math.exp(-((x+rx*.32)/(rx*.6))**2 - ((z+12)/rz)**2)
                color = wood if r > .9 else shade(felt, light*c.rng.uniform(.94, 1.05))
                c.dot((x, 26, z), (.72, .097, .72), color, material=optics.WALNUT if r>.9 else optics.VELVET)
    # Quarter-sawn apron with recessed mouldings. Use the true ellipse
    # normal to keep the polished brass highlights travelling around the lip.
    def edge(t,h,offset=0):
        n = math.atan2(rx*math.sin(t),rz*math.cos(t))
        return (rx*math.cos(t)+offset*math.cos(n),h,rz*math.sin(t)+offset*math.sin(n))
    for i in range(1152):
        t = i*math.tau/1152
        a = math.atan2(rx*math.sin(t),rz*math.cos(t))
        n = math.cos(a),0,math.sin(a)
        span = math.hypot(rx*math.sin(t),rz*math.cos(t))*math.tau/1152
        flare = .86+.19*math.cos(a+.7)
        for j in range(20):
            h = 18+j*.41
            grain = flare + .1*math.sin(i*.27+h*.8) + .08*math.sin(h*4+2*math.sin(i*.3))
            if j in (0,3,4,16,18):
                grain *= .61
            c.dot(edge(t,h),(.12,.302,.79*span),shade(wood,grain),quat=yaw(a),
                  material=optics.WALNUT,normal=n)
        if i%24 == 0:
            for shift,r,y,dye in ((.19,1.54,1.81,shade(wood,.4)),(.39,1.25,1.56,metal),
                                   (.54,1.09,1.32,wood),(.68,.67,.84,metal),(.81,.23,.31,CREAM)):
                c.dot(edge(t,21.98,shift),(.094,y,r),dye,quat=yaw(a),normal=n)
            for j in range(18):
                s=j*math.pi/9
                c.dot(edge(t+1.88*math.cos(s)/span*math.tau/1152,21.98+1.67*math.sin(s),.59),
                      (.111,.126,.117),metal,quat=yaw(a),material=optics.GOLD,normal=n)
        if i%6 == 0:
            c.dot(edge(t,24.12,.41),(.16,.19,.18),metal,quat=yaw(a),material=optics.GOLD,normal=n)
    for h,d,w,rgb in ((17.91,0,.26,wood),(18.29,.23,.149,metal),(19,.18,.092,metal),
                      (19.63,.13,.074,metal),(24.71,.26,.14,metal),(25.24,.13,.33,wood),
                      (26,.18,.17,metal),(26.41,-.2,.133,metal)):
        mat = optics.GOLD if rgb == metal else optics.WALNUT
        for i in range(320):
            c.rod(edge(i*math.pi/160,h,d),edge((i+1)*math.pi/160,h,d),
                  w,rgb,mat,pitch=1.11)
    for i in range(56):
        t = i*math.pi/28
        for h,rgb,w in ((26.33,shade(wood,.39),1.3),(26.49,metal,.98),(26.59,CREAM,.46)):
            c.dot(edge(t,h,-2.4),(w,.087,w),rgb)
    embroidery(c,kind,rx,rz,felt,metal)
    for side, z in ((-1, -132), (1, 144)):
        chair(c,side,z,felt,metal)
        stakes(c,side*(rz-18))


def crown(c, metal):
    # Masonry courses are staggered over real cylindrical walls. Corbels
    # carry crenellations and each slit window has a recessed lantern.
    stone = (144, 111, 76)
    for x in (-145,145):
        for z in (85,196):
            def tower(a, h, r=15):
                return x+r*math.cos(a), h, z+r*math.sin(a)
            c.foot(x,.42,z,15,15)
            for h,r,w,ink in ((.76,16.78,.91,shade(stone,.46)),(1.61,16.74,.47,stone),
                              (2.22,16.33,.37,BRASS),(2.95,15.76,.83,shade(stone,.72))):
                circlet(c,x,h,z,r,r,w,ink,optics.TILE,104)
            # Rough faces and two thin bevels leave a real shadow joint between
            # courses. The outside edge of the bevel sits proud of the wall.
            chisel = random.Random(3086 + 4*x + z)
            for course in range(16):
                h = 3+course*6
                for block in range(16):
                    start = (block+(course%2)*.5)*math.pi/8
                    dye = shade(stone, c.rng.uniform(.77,1.12))
                    for i in range(9):
                        a = start+(i+.5)*math.pi/72
                        n = (math.cos(a),0,math.sin(a))
                        for j in range(9):
                            y = h+(j+.5)*2/3
                            fleck = chisel.uniform(.89,1.11)
                            if i == 0 or j == 0:
                                fleck *= .59
                            if i == 8 or j == 8:
                                fleck *= 1.19
                            c.dot(tower(a,y,15+chisel.uniform(-.05,.05)),(.18,.45,.45),
                                  shade(dye, fleck*(.91-.18*math.sin(a+1.1))),
                                  quat=yaw(a), material=optics.TILE, normal=n)
                    c.rod(tower(start,h,15.14),tower(start,h+5.96,15.14),.097,shade(stone,.29),
                          optics.TILE,pitch=2)
                    c.rod(tower(start-.011,h,15.19),tower(start-.011,h+5.78,15.19),
                          .066,shade(dye,1.56),optics.TILE,pitch=2)
                    for height, radius, width, accent in ((h,15.18,.123,.26),(h-.224,15.25,.083,1.56)):
                        curve(c,[tower(start+i*math.pi/32,height,radius) for i in range(5)],
                              width,shade(dye,accent),optics.TILE)
            for h in (9,37,73,98,102):
                for offset, radius, width, accent in ((-.7,15.54,.23,.4),(-.05,15.67,.44,.8),
                                                     (.41,15.72,.18,1.32),(.75,15.68,.16,.46)):
                    circlet(c,x,h+offset,z,radius,radius,width,shade(stone,accent),optics.TILE,104)
                circlet(c,x,h+.74,z,15.96,15.96,.131,metal,count=112)
            for i in range(12):
                a = i*math.pi/6
                n = (math.cos(a),0,math.sin(a))
                for j in range(7):
                    t = a+(j-3)*.034
                    for k in range(5):
                        r = 15.4+.078*k*k
                        c.dot(tower(t,93.6+1.6*k,r),(.53,1.14,.41),
                              shade(stone,.4 if j==0 else 1.21 if j==6 else .86),
                              quat=yaw(t),material=optics.TILE,normal=n)
                for j in range(-5,6):
                    t = a+j*.032
                    for k in range(14):
                        h = 102+.6*k
                        tint = .47 if j==-5 else 1.25 if j==5 else .81
                        if k in (2, 8):
                            tint *= .44
                        c.dot(tower(t,h,17),(.76,.45,.39),shade(stone,tint),quat=yaw(t),
                              material=optics.TILE,normal=n)
                for side in (-1,1):
                    t = a+.167*side
                    c.rod(tower(t,103,17.63),tower(t,109.5,17.63),.091,
                          shade(stone,1.5 if side>0 else .46),optics.TILE,n,pitch=1.2)
                for h,r,w,ink in ((109,17.5,.16,shade(stone,.48)),(109.4,17.4,.39,stone),
                                  (109.79,17.76,.124,shade(stone,1.38))):
                    curve(c,[tower(a+u*.035,h,r) for u in range(-5,6)],w,ink,optics.TILE,n)
                c.dot(tower(a,101,17.91),(.162,.96,.78),BRASS,quat=yaw(a),
                      material=optics.GOLD,normal=n)
                c.dot(tower(a,101.14,18.09),(.126,.51,.43),CREAM,quat=yaw(a),
                      material=optics.GOLD,normal=n)
            for h,r,w,ink in ((101,17.39,.33,metal),(102,17.67,.31,shade(stone,.45)),
                              (102.67,17.85,.42,stone),(103.12,17.95,.12,CREAM)):
                circlet(c,x,h,z,r,r,w,ink,optics.TILE,116)
            for u in (-.82,0,.82):
                base = u-math.pi/2
                n = (math.cos(base),0,math.sin(base))
                dye = (252,179,65)
                for j in range(-8,9):
                    a = base+.023*j
                    roof = 68.8+math.sqrt(64-j*j)*.43
                    c.rod(tower(a,54,15.47),tower(a,roof,15.47),.34,(30,21,23),pitch=.77)
                    if 0<abs(j)<7:
                        c.rod(tower(a,55.5,15.96),tower(a,roof-.58,15.96),.24,
                              blend(dye,CREAM,.43 if abs(j)>3 else .98),optics.LIGHT,pitch=1.28)
                # Nine voussoirs and a raised keystone follow the round window.
                for j in range(9):
                    t = (j+.5)*math.pi/9
                    for k in range(-2,3):
                        b = t+k*math.pi/45
                        r = 3.76 if j==4 else 3.45
                        a = base+r*math.cos(b)/15.8
                        h = 68.8+r*math.sin(b)
                        dye2 = shade(stone,.48 if k==-2 else 1.36 if k==2 else .92)
                        c.dot(tower(a,h,16.19),(.39,.78,.36),dye2,quat=yaw(a),
                              material=optics.TILE,normal=n)
                for r,w,ink in ((2.84,.124,IRON),(3.11,.093,metal),(4.21,.125,shade(stone,1.28))):
                    curve(c,[tower(base+r*math.cos(k*math.pi/32)/15.8,
                                   68.8+r*math.sin(k*math.pi/32),16.57)
                             for k in range(33)],w,ink,optics.TILE,n)
                for k in (-1,1):
                    for offset,r,ink in ((.188,.114,IRON),(.205,.114,metal),(.233,.348,stone)):
                        a = base+k*offset
                        c.rod(tower(a,53.7,16.27),tower(a,68.8,16.27),r,ink,pitch=1)
                for h,w,ink in ((54,.53,stone),(54.74,.17,metal),(61,.124,IRON),
                                (65,.124,IRON),(68.8,.18,IRON)):
                    curve(c,[tower(base+i*.033,h,16.5) for i in range(-7,8)],w,ink)
                for k in (-1,0,1):
                    a = base+.088*k
                    c.rod(tower(a,54,16.48),tower(a,70.81,16.48),.106,IRON,pitch=1.6)
                c.dot(tower(base,65,17),(4,8,3),dye,.095,material=optics.LIGHT)
    # Rich blue enamel with rolled gold edges. Two fine cords hold
    # the sign below the roof above the dealer.
    face = NORTH-7
    crest = [(-30,127),(-32,145),(-17,134),(0,153),(17,134),(32,145),(30,127),(-30,127)]
    for x in (-24,24):
        c.rod((x,140,face),(x,164,face),.19,BRASS,optics.GOLD,pitch=2)
    blue = (22,45,75)
    for z,normal in ((face-1.28,(0,0,-1)),(face+1.28,(0,0,1))):
        for a,b in zip(crest,crest[1:]):
            x,y = a
            u,v = b
            dx,dy = u-x,v-y
            n = math.hypot(dx,dy)
            def line(d,depth=0):
                ox,oy = -dy*d/n,dx*d/n
                return (x+ox,y+oy,z+depth*normal[2]),(u+ox,v+oy,z+depth*normal[2])
            c.rod(*line(0),1.31,blue,optics.TILE,normal,pitch=.9)
            for offset,rgb,width in ((-1.45,BRASS,.31),(-1.18,GILT,.22),(-.98,CREAM,.114),
                                     (.95,BRASS,.17),(1.33,GILT,.27),(1.56,CREAM,.108)):
                c.rod(*line(offset,1.05),width,rgb,optics.GOLD,normal,pitch=.88)
            for step in range(1,round(n/1.84)):
                t = step/round(n/1.84)
                c.dot((x+dx*t,y+dy*t,z+1.5*normal[2]),(.28,.28,.19),GILT,
                      material=optics.GOLD,normal=normal)
        for i in range(-4,5):
            x,h = i*6,131
            for depth,rx,ry,rgb in ((.1,2.93,3.23,BRASS),(.35,2.57,2.82,GILT),
                                   (.61,2.17,2.47,IRON),(.88,1.48,1.98,(141,31,46) if i%2 else GLASS)):
                c.dot((x,h,z+depth*normal[2]),(rx,ry,.22),rgb,
                      material=optics.GOLD,normal=normal)
            c.dot((x-.47,h+.82,z+1.28*normal[2]),(.43,.51,.14),CREAM,material=optics.LIGHT)
    for x,h in crest[1:6:2]:
        pendant(c,x,h+4,face,2.36)
    for x in (-61, 61):
        c.rod((x, 158, 50), (x, 116, 50), 1.3, metal)
        lamp(c, x, 109, 50, False)


def signals(c, metal):
    for x in (-155, 155):
        for dx in (-9, 9):
            c.tube((x+dx, 0, 190), (x+dx, 151, 190), 2.33, IRON, optics.IRON)
            c.rod((x+dx,0,187.6),(x+dx,151,187.6),.45,metal)
        for h in range(10,132,18):
            for sign in (-1,1):
                a,b = (x+9*sign,h,190),(x-9*sign,h+18,190)
                c.tube(a,b,.91,metal,optics.GOLD,8)
                c.dot((a[0],h,187),(.76,.76,.53),GILT)
            c.rod((x-9,h,190),(x+9,h,190),.8,metal)
        # A distant semaphore boom with a weighted winch, cable and lamp.
        c.tube((x,120,190), (x*.38,145,178),2.32,IRON,optics.IRON)
        c.rod((x,151,190),(x*.38,145,178),.36,metal)
        c.rod((x,94,190),(x*.42,142,178),.65,metal)
        c.rod((x*.38,145,178), (x*.38,91,178), .31, CREAM)
        lamp(c,x*.38,84,178,False,light=False)
        for r in (8,10):
            curve(c,[(x+r*math.cos(i*math.pi/22),58+r*math.sin(i*math.pi/22),186)
                     for i in range(45)],.7,metal)
        for i in range(8):
            a = i*math.pi/4
            c.rod((x,58,186),(x+9*math.cos(a),58+9*math.sin(a),186),.51,metal)
    for i in range(9):
        x = -115+i*29
        h = 109+16*(x/115)**2
        c.rod((x,h,163), (x+29,109+16*((x+29)/115)**2,163), .9, metal)
        for j in range(20):
            col = ((172,49,50), (236,181,93), (62,117,142))[i%3]
            z = 163+1.28*math.sin(.38*j+i)
            c.rod((x+j*.6,h-1,z),(x+j*.6,h-1-(20-j)*.86,z),.41,
                  shade(col,.87+.14*math.sin(.38*j+i)),optics.LINEN,pitch=.93)
        c.rod((x,h-1,162),(x,h-18,162),.28,CREAM)
    for x in (-68,-34,0,34,68):
        c.rod((x,150,37), (x,116,37), .9, metal)
        lamp(c, x, 108, 37, False)


def magnolia(c, x, h, z, radius):
    """Open petals curve back from a ring of gold stamens."""
    tint = blend((239,154,159), CREAM, c.rng.random())
    phase = c.rng.uniform(0,math.tau)
    for i in range(9):
        angle = i*math.tau/9+phase
        dx, dz = math.sin(angle), math.cos(angle)
        length = radius*(.7 if i%2 else 1)
        tip = (x+dx*length, h+radius*.71, z+dz*length)
        knee = (x+dx*length*.57, h+radius*.16, z+dz*length*.57)
        c.rod((x,h,z),knee,length*.20,shade(tint,.76),optics.LINEN)
        c.rod(knee,tip,length*.20,tint,optics.LINEN,pitch=.56)
        c.dot((x+dx*.69,h+radius*.48,z+dz*.69),(.17,.52,.17),
              GILT,material=optics.LIGHT)


def garden(c, metal):
    for side in (-1, 1):
        # Fine greenhouse ribs catch the moon above the open magnolia walk.
        for z in (-95,60,184):
            curve(c,[(side*(183-96*math.sin(i*math.pi/40)),97+60*math.sin(i*math.pi/40),z)
                     for i in range(21)],.73,metal)
    for side in (-1,1):
        for z in (-150,-30,91,177):
            x = side*(146+c.rng.uniform(-7,7))
            # Fluted stone urn with bronze rim.
            for i in range(44):
                a = i*math.tau/44
                dx,dz = math.cos(a),math.sin(a)
                curve(c,[(x+r*dx,h,z+r*dz) for h,r in ((2,10),(4,7),(14,14),(21,16))],
                      1.47,shade((99,74,50),1.18 if i%2 else .72),optics.TILE,(dx,0,dz))
            for h,r in ((2,11),(5,9),(17,15),(21,17)):
                circlet(c,x,h,z,r,r,.76,metal)
            c.dot((x,19,z), (11,2.5,11), (47,32,25))
            for i in range(8):
                a = math.tau*i/8+c.rng.random()*.3
                end = (x+19*math.cos(a), c.rng.uniform(63,95), z+19*math.sin(a))
                bend = (x+6*math.cos(a), 47, z+6*math.sin(a))
                bark = (82,58,40)
                c.tube((x,17,z),bend,1.8,bark,optics.WALNUT,8)
                c.tube(bend,end,1.08,bark,optics.WALNUT,8)
                for j in range(18):
                    px=end[0]+c.rng.gauss(0,7)
                    py=end[1]+c.rng.gauss(0,6)
                    pz=end[2]+c.rng.gauss(0,7)
                    c.rod(end,(px,py,pz),.36,bark,optics.WALNUT)
                    for leaf in range(4):
                        t = a+math.pi*leaf/2+c.rng.uniform(-.32,.32)
                        dx,dz = math.sin(t),math.cos(t)
                        length = c.rng.uniform(3,7)
                        rise = c.rng.uniform(-2.3,3.7)
                        tip = (px+dx*length,py+rise,pz+dz*length)
                        dye = shade((43,97,62),c.rng.uniform(.6,1.37))
                        for k in (-1,1):
                            mid = (px+dx*length*.5+k*dz*.56,py+rise*.5+.44,
                                   pz+dz*length*.5-k*dx*.56)
                            curve(c,[(px,py,pz),mid,tip],.57,shade(dye,1+.19*k),optics.VELVET)
                        c.rod((px,py+.48,pz),tip,.15,shade(dye,1.54))
                    if j%5==0:
                        magnolia(c,px,py+1.3,pz,c.rng.uniform(2.1,4.2))
    for x in (-70,0,70):
        c.rod((x,155,80), (x,114,80), .8, metal)
        lamp(c,x,107,80,True)


def cypress(c, side, kind):
    """A pair of fluted bald cypresses frame the change of bank at either end
    of the painted horizon. Keep the silhouette in 3D, including the moss,
    so a player walking the galleries can look through the branches.
    """
    seed = 1791 + 11*kind + side
    r, detail = random.Random(seed), random.Random(seed+101)
    bark, shade_leaf, tint, fringe = [
        ((65,43,29), (41,38,17), (153,119,38), (158,129,63)),
        ((34,28,32), (18,27,27), (67,89,90), (96,102,104)),
        ((39,35,29), (14,37,26), (68,114,62), (83,123,98)),
    ][kind]
    x, z = 459*side, r.uniform(-13,13)
    lean = r.uniform(-25,25)
    def centre(h):
        return (x+8*math.sin(h*.032), h, z+lean*h/225+3*math.cos(.075*h))

    # Flare the trunk into buttresses at the water and wind fine strips
    # of bark over the changing radius, from the knees to the upper fork.
    levels = [(-46,43), (-29,31), (2,20), (32,16), (75,14),
              (104,12), (138,9), (172,6), (192,4), (229,1)]
    for (lo,w), (hi,b) in zip(levels,levels[1:]):
        c.rod(centre(lo),centre(hi),.34*(w+b),shade(bark,.57),optics.LIGHT)
    for i in range(70):
        angle = math.tau*i/70
        flute = .93+.17*math.sin(7*angle)+r.uniform(-.043,.043)
        light = (.68+.58*math.cos(angle))*r.uniform(.55,1.41)
        for j,(h,w) in enumerate(levels):
            bx, _, bz = centre(h)
            a = angle+.28*math.sin(.016*h)+.003*h
            end = (bx+w*flute*math.cos(a), h, bz+w*flute*math.sin(a))
            if j:
                c.rod(start,end,.082*w,shade(bark,light+r.uniform(.15,.57)),
                      optics.LIGHT,pitch=7)
                # Furrows break into uneven ribbons along the twist. Pull
                # the lit lip above the diffuse wood to keep the bark sharp.
                outward = (math.cos(a),0,math.sin(a))
                p = start
                for step in range(1,7):
                    mid = blend(start,end,step/6)
                    off = .16*w+detail.uniform(.15,.83)
                    q = tuple(qi+d*off for qi,d in zip(mid,outward))
                    dye = shade(bark,light*detail.uniform(.85,2.)+.09)
                    c.rod(p,q,detail.uniform(.18,.55),dye,optics.LIGHT,pitch=8)
                    p = q
            start = end

    # Flattened sprays of needles with a lit upper edge. Use blunt ovals
    # below the sprays to deepen the shade without drawing a solid canopy.
    for i in range(31):
        h = 48+i*5.42+r.uniform(-6,5)
        ax, _, az = centre(h)
        theta = i*2.4+r.random()
        dx, dz = math.cos(theta), math.sin(theta)
        length = (134-.36*h)*r.uniform(.58,1.17)
        high = r.uniform(8,43)
        branch = (ax, h, az)
        for j,t in enumerate((.28,.63,1.)):
            sx = ax+length*t*dx
            sy = h+high*t+9*math.sin(1.4*math.pi*t)
            sz = az+length*t*dz
            c.rod(branch,(sx,sy,sz),4.1-1.35*j,shade(bark,.73),optics.LIGHT)
            branch = (sx,sy,sz)
            for _ in range(1+j):
                a = theta+r.uniform(-1.27,1.27)
                bx, by, bz = sx+18*math.cos(a), sy+r.uniform(4,25), sz+18*math.sin(a)
                c.rod(branch,(bx,by,bz),.83,bark,optics.LIGHT,pitch=10)
                c.dot((bx,by,bz),(10.3,2.7,11),shade_leaf,.71,material=optics.LIGHT)
                for k in range(40):
                    phi = r.random()*math.tau
                    f = math.sqrt(r.random())
                    px, pz = bx+21*f*math.cos(phi), bz+24*f*math.sin(phi)
                    rise = r.gauss(0,3.8)-3*f*f
                    py = by+rise
                    edge = max(0,min(1,.13+.073*rise+.3*math.sin(phi)+.2*f))
                    dye = shade(blend(shade_leaf,tint,edge),r.uniform(.72,1.37))
                    c.dot((px,py,pz),(r.uniform(.9,3.),r.uniform(.41,1.04),1.14),
                          dye,.93,yaw(phi),optics.LIGHT)
                    # A sunward fan of needles at the end of each spray.
                    if rise > .25 or k%5 == 0:
                        for _ in range(4):
                            a = phi+detail.uniform(-.76,.76)
                            ux, uz = math.cos(a), math.sin(a)
                            bright = max(0,min(1,edge+.16*math.sin(phi)+detail.uniform(-.25,.25)))
                            dye = shade(blend(shade_leaf,tint,bright),detail.uniform(.79,1.47))
                            c.dot((px+ux*3,py+detail.uniform(-.3,2.1),pz+uz*3),
                                  (detail.uniform(.75,1.57),.23,.39),dye,.96,yaw(a),optics.LIGHT)

            if r.random() < .64:
                # Draped Spanish moss. Hang several tapered wisps from
                # the same knot with a slight curl at the bottom.
                drop = r.uniform(15,58)
                for k in range(6):
                    px, pz = sx+r.gauss(0,3), sz+r.gauss(0,3)
                    start = (px,sy,pz)
                    dye = shade(fringe,r.uniform(.37,.96))
                    for m in range(r.randint(2,6)):
                        end = (px+math.sin(k+m), sy-drop*(m+1)/6, pz+math.cos(k+m)*2)
                        c.rod(start,end,.58-.081*m,dye,optics.LIGHT,alpha=.84,pitch=9)
                        start = end


    # Flooded root shelf. Short knees emerge from the sedge. Horizontal
    # ripples interrupt the reflected trunk below the waterline.
    ripple = [(191,94,37),(37,67,95),(27,78,67)][kind]
    water = [(43,24,21),(10,17,23),(5,23,22)][kind]
    for _ in range(330):
        d = detail.random()
        c.dot((x+detail.gauss(0,18),-47-74*d,z+detail.gauss(0,17+12*d)),
              (4,.86,detail.uniform(7,24)),
              blend(water,bark,detail.random()*.48),.6*(1-d),material=optics.LIGHT)
    for _ in range(39):
        a = detail.uniform(0,math.tau)
        dx, dz = math.sin(a), math.cos(a)
        reach = detail.uniform(46,82)
        root = centre(detail.uniform(-32,7))
        knee = (x+reach*dx,detail.uniform(-43,-29),z+reach*dz)
        elbow = (x+31*dx,detail.uniform(-31,-16),z+31*dz)
        for p,q,w in ((root,elbow,4.2),(elbow,knee,2.6),(knee,(knee[0],-49,knee[2]),2)):
            c.rod(p,q,w,shade(bark,.53),optics.LIGHT)
            for k in range(3):
                v = (dz*(k-1)*w,1.35*w,dx*(1-k)*w)
                c.rod(tuple(a+b for a,b in zip(p,v)), tuple(a+b for a,b in zip(q,v)),
                      .21*w,shade(bark,detail.uniform(.54,1.29)),optics.LIGHT)
        for _ in range(31):
            px = knee[0]+detail.gauss(0,8.)
            pz = knee[2]+detail.gauss(0,8.)
            base = (px,-46,pz)
            bow = detail.uniform(-12,12)
            h = detail.uniform(8,33)
            mid = (px,-46+.61*h,pz+bow*.22)
            tip = (px+detail.gauss(0,6.),-46+h,pz+bow)
            dye = blend(shade_leaf,tint,detail.random()**2)
            c.rod(base,mid,1,shade(dye,.51),optics.LIGHT,pitch=11)
            c.rod(mid,tip,.43,dye,optics.LIGHT,pitch=11)
        for k in range(10):
            h = detail.uniform(-68,-47)
            dye = shade(ripple,detail.uniform(.34,1.18))
            c.dot((knee[0],h,knee[2]+detail.gauss(0,9)),(4,.21,detail.uniform(1,8)),
                  dye,.54,material=optics.LIGHT)


if __name__ == "__main__":
    import footlights
    for k, (name, width, felt, panel, metal) in enumerate(ROOMS):
        cloud = Cloud(1878+k)
        hall(cloud, k, width, felt, panel, metal)
        chairs_and_felt(cloud, k, felt, metal)
        (crown, signals, garden)[k](cloud, metal)
        for bank in (-1,1):
            cypress(cloud, bank, k)
        underside(cloud, k, metal)
        cloud.write(name)
        footlights.private(name, cloud.lights)
