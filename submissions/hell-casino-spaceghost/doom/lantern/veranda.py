"""Carve the packet's open promenade using the non-walkable bays in MAP01."""
import math

import optics
from carve import BRASS, CREAM, GILT, IRON, JADE, PEWTER, circlet, curve, lamp, pendant
from stage import BAY, columns, salon_lamps, walls

SABLE = (29, 20, 22)
TEAK = (119, 55, 33)
NICKEL = (190, 204, 179)


def gallery(c, x, z, toward_x, toward_z):
    """Join one of the four low square plinths to the adjoining salon roof."""
    def ring(h, r, width, color):
        circlet(c, x, h, z, r, r, width, color, count=24)

    for r, lift, alpha in ((23,.11,.26),(15,.21,.55)):
        c.dot((x,lift,z),(r,.065,r),SABLE,alpha,material=optics.LIGHT)
    c.tube((x,20,z), (x,160,z), 8, IRON, optics.IRON, 16)
    for dx in (-1,1):
        for dz in (-1,1):
            # Join the capital to the underside of the roof across the recess.
            tip = (x+dx*20,159,z+dz*20)
            c.rod((x+dx*6,146,z+dz*6),tip,1.37,BRASS)
            c.rod((x+dx*5,154,z+dz*5),tip,1.83,IRON)
    # Carve the plinth where it meets the upright.
    for side in (-1,1):
        for h,width,tint,distance in ((1,.29,SABLE,16.7),(2,.13,GILT,17.3),
                (5,.17,BRASS,16.6),(12,.2,SABLE,16.8),(15,.12,CREAM,17.1),
                (18,.23,TEAK,16.8),(19,.19,GILT,17.2)):
            offset = side*distance
            c.rod((x+offset,h,z-16),(x+offset,h,z+16),width,tint,normal=(side,0,0),pitch=4)
            c.rod((x-16,h,z+offset),(x+16,h,z+offset),width,tint,normal=(0,0,side),pitch=4)
        for a in (-14,14):
            c.rod((x+a,1,z+side*16.8),(x+a,19,z+side*16.8),.27,BRASS,normal=(0,0,side))
            c.rod((x+side*16.8,1,z+a),(x+side*16.8,19,z+a),.27,BRASS,normal=(side,0,0))
    # Light catches each flute from a different side as the viewer walks by.
    for i in range(12):
        u, v = math.cos(i*math.pi/6), math.sin(i*math.pi/6)
        def p(h, r):
            return (x+r*u,h,z+r*v)
        n = (u,0,v)
        c.rod(p(32,8.5),p(147,8.5),.6,JADE,optics.ENAMEL,n,pitch=9)
        c.rod(p(36,8.9),p(138,8.9),.2,GILT,optics.GOLD,n,pitch=8)
        c.rod(p(24,11.8), p(31,9.45), .3, CREAM, optics.GOLD, n, pitch=1.2)
        c.rod(p(149,9.45), p(156,11.8), .35, CREAM, optics.GOLD, n, pitch=1.2)
        for h, s in ((21,1),(159,-1)):
            curve(c,[p(h,13),p(h+3*s,12),p(h+7*s,9),p(h+13*s,8)],1.46,BRASS,optics.GOLD,n)
    for h, r, w, dye in ((21,13,1.6,BRASS),(25,11,.78,GILT),(32,9,.57,NICKEL),
                         (35,9,.36,BRASS),(139,9,.5,GILT),(142,9,.78,BRASS),
                         (148,10,.73,GILT),(154,12,1.14,BRASS),(159,14,1.52,GILT)):
        ring(h,r,w,dye)
        ring(h+w,r+.42*w,.19,CREAM)
    # The roof ends at the inner side of each post. Seat a bracket under
    # the overhang on the two enclosed sides, away from the open water.
    for dx, dz in ((toward_x,0), (0,toward_z)):
        def corner(a, h):
            return (x+a*dx,h,z+a*dz)
        for h,r,dye in ((158,2.7,IRON),(154,1.04,BRASS),(152,.31,NICKEL)):
            c.rod(corner(0,h),corner(75,h),r,dye)
        arc = [corner(67-59*math.cos(a*.5*math.pi/20),94+59*math.sin(a*.5*math.pi/20)) for a in range(21)]
        curve(c,arc,1.5,IRON,optics.IRON)
        for side in (-1,1):
            curve(c,[(u+side*dz*2,h,v+side*dx*2) for u,h,v in arc],.46,GILT)
        for a,h,r in ((24,137,14),(13,115,4),(46,147,5)):
            curve(c,[corner(a+r*math.cos(i*math.tau/32),h+r*math.sin(i*math.tau/32))
                     for i in range(33)],.94,BRASS)


def rail(c, nx, nz, k, a, b):
    """A teak cap, metal fillets and open ironwork on the 20-unit gunwale."""
    def p(u,h,v=0):
        return (k+v*nx,h,u) if nx else (u,h,k+v*nz)
    n = (nx,0,nz)
    up = (0,1,0)
    # Run elongated ellipses parallel to the boards. A grazing view exposes
    # the width of an ordinary round rod as a soft stripe across the water.
    def strip(h,v,rise,depth,dye,material,normal,pitch=9):
        # Taper the pitch over the last few units so the end grain does
        # not bleed through the return of a perpendicular cap.
        edge = min(pitch, (b-a)/4)
        steps = math.ceil((b-a-2*edge)/pitch)
        span = (b-a-2*edge)/steps
        def board(u, length):
            r = length*.63
            radii = (depth,rise,r) if nx else (r,rise,depth)
            c.dot(p(u,h,v),radii,dye,material=material,normal=normal)
        for i in range(steps):
            board(a+edge+(i+.5)*span, span)
        for u, s in ((a,1), (b,-1)):
            for mid, length in ((.087,.2),(.36,.37),(.78,.57)):
                board(u+mid*s*edge, length*edge)

    for h, radius, dye in ((16,.4,SABLE),(17.8,1.3,TEAK),(19.4,.61,GILT)):
        strip(h,1.3,radius,.23,dye,optics.GOLD if dye==GILT else optics.WALNUT,n,6)
    for h,v,width,dye in ((1.2,1.42,.27,SABLE),(4.5,1.31,.13,CREAM),(5.1,1.32,.12,SABLE),
                          (6.6,1.41,.13,BRASS),(13.8,1.3,.16,BRASS),(15.6,1.32,.27,SABLE),
                          (16,1.55,.15,GILT),(18.9,1.61,.12,CREAM),(20,1.36,.14,CREAM)):
        strip(h,v,width,.14,dye,optics.GOLD if dye!=SABLE else optics.IRON,n,6)
    for u in range(a+9,b-7,18):
        # Surround each tack on the existing fascia with an enamel boss.
        for s in (-1,1):
            rim = [p(u+x,10+s*y,2.58) for x,y in ((-6,0),(-2,1.1),(0,3.3),(2,1.1),(6,0))]
            curve(c,rim,.143,GILT,optics.GOLD,n)
        c.dot(p(u,10,2.61),(1.29,1.4,1.29),JADE,material=optics.ENAMEL,normal=n)
        c.dot(p(u,10.7,3.11),(.42,.21,.42),CREAM,material=optics.GOLD,normal=n)
    for v,dye in ((-2,TEAK),(-7,(147,71,38)),(-12,TEAK),(-17,(96,37,24)),
                  (-22,TEAK),(-27,(138,62,28)),(-31,TEAK)):
        strip(20.7,v,.17,3.13,dye,optics.WALNUT,up,13)
    for v,width,dye in ((1,.42,BRASS),(0,.18,CREAM),(-2,.17,SABLE),(-6,.42,GILT),
                        (-8,.19,BRASS),(-19,.23,SABLE),(-27,.25,BRASS),(-31,.5,GILT)):
        strip(21,v,.08,width,dye,optics.GOLD if dye!=SABLE else optics.WALNUT,up,8)
    for h, v, r, depth, tint, mat, normal in (
        (30.1,-4,1.12,1.55,SABLE,optics.WALNUT,n),
        (30.6,-3,.27,.56,BRASS,optics.GOLD,n),
        (31.1,-4,.78,1.56,TEAK,optics.LACQUER,up),
        (31.8,-4,.2,.93,GILT,optics.GOLD,up),
        (32,-4.3,.1,.22,CREAM,optics.GOLD,up)):
        strip(h,v,r,depth,tint,mat,normal,5)
    for h, v, r, tint in ((28.7,-2.8,.2,SABLE),(29.5,-2.45,.14,BRASS),(30.2,-2.34,.13,GILT),
                          (30.8,-2.41,.15,TEAK),(31.4,-2.52,.12,CREAM),(32.12,-4.45,.095,CREAM)):
        strip(h,v,r,.12,tint,optics.GOLD if tint!=SABLE else optics.IRON,n,4)
    # Stay within the existing raised curb. Repeat the same spacing on
    # backwards-facing sections, ending each run with a pair of finials.
    for i, u in enumerate(range(a,b+1,16)):
        column = i%4 == 0 or u==b
        radius = .9 if column else .45
        c.rod(p(u,21,-4),p(u,30,-4),radius,IRON,optics.IRON,n)
        c.rod(p(u,22,-3.35),p(u,29,-3.35),radius*.34,PEWTER,optics.SILVER,n)
        for h in (22,29):
            c.dot(p(u,h,-4),(radius*1.7,.39,radius*1.7),BRASS,material=optics.GOLD)
        if u in (a,b):
            for v, width, ink in ((1.1,.68,SABLE),(1.75,.43,BRASS),(2.17,.16,GILT)):
                c.rod(p(u,1.1,v),p(u,19,v),width,ink,optics.GOLD,n,pitch=2)
            c.rod(p(u,30,-4),p(u,30,0),1.45,TEAK)
            c.rod(p(u,31.6,-4),p(u,31.6,0),.31,GILT)
        if column:
            for side in (-1,1):
                c.rod(p(u+side*.78,22,-3.5),p(u+side*.78,30,-3.5),.16,GILT,optics.GOLD,n)
            for h,r,v,tint in ((32.1,1.45,.17,SABLE),(32.35,1.34,.18,BRASS),
                               (32.56,1.17,.1,GILT),(33.02,.71,.43,JADE),
                               (33.48,.62,.14,BRASS),(33.72,.31,.2,GILT)):
                c.dot(p(u,h,-4),(r,v,r),tint,normal=n)
            c.dot(p(u,33.41,-3.5),(.18,.16,.18),CREAM,material=optics.GOLD)
            for lift,v,tint in ((0,-3.5,BRASS),(.17,-3.18,GILT)):
                curve(c,[p(u+du,32.65+dh+lift,v) for du,dh in (
                    (-.84,-.57),(-.62,.22),(0,.93),(.62,.22),(.84,-.57))],.11,tint,optics.GOLD,n)
        if u+16 <= b:
            curve(c,[p(u+x,h,-4) for x,h in ((0,25.5),(8,22),(16,25.5),(8,29),(0,25.5))],
                  .31,BRASS,optics.GOLD,n)
            for side in (-1,1):
                curve(c,[p(u+x,25.5+side*y,-3.65) for x,y in ((0,.3),(8,4),(16,.3))],
                      .102,GILT,optics.GOLD,n)
            # Brass lozenge and a cut enamel drop on each spindle.
            c.dot(p(u+8,25.5,-4),(.74,1.63,.74),JADE,material=optics.ENAMEL,normal=n)
            points = [(8,22),(6.36,25.5),(8,29),(9.64,25.5),(8,22)]
            for radius,tint,d in ((.24,SABLE,-3.45),(.108,GILT,-3.17)):
                curve(c,[p(u+x,h,d) for x,h in points],radius,tint,optics.GOLD,n)
            c.rod(p(u+8,22,-3.58),p(u+8,29,-3.58),.12,JADE,optics.ENAMEL,n,pitch=2)
            c.rod(p(u+8,24.3,-3.1),p(u+8,26.7,-3.1),.23,BRASS,optics.GOLD,n,pitch=.92)
            c.dot(p(u+8,26.3,-2.85),(.21,.23,.21),CREAM,material=optics.GOLD,normal=n)


def frieze(c, nx, nz, k, a, b):
    """Walnut panels, a gilt cornice and alternating river stars."""
    n = (nx,0,nz)
    def p(u,h,d=2):
        return (k+d*nx,h,u) if nx else (u,h,k+d*nz)

    def draw(points, radius, tint, d, finish=optics.GOLD):
        curve(c, [p(u,y,d) for u,y in points], radius, tint, finish, n)

    for h,depth,r,tint,finish in (
            (160,1,.39,CREAM,optics.GOLD),(162,2,1.3,BRASS,optics.GOLD),
            (164,3,.33,GILT,optics.GOLD),(166,2,.76,SABLE,optics.WALNUT),
            (169,2,.54,TEAK,optics.WALNUT),(177,1,.43,GILT,optics.GOLD),
            (246,2,.62,SABLE,optics.IRON),(248,1,.42,CREAM,optics.GOLD),
            (251,2.5,1.65,TEAK,optics.WALNUT),(253,3,.54,GILT,optics.GOLD),
            (255,3.5,.31,CREAM,optics.GOLD)):
        c.rod(p(a,h,depth),p(b,h,depth),r,tint,finish,n,pitch=5)

    for m in range(a+4,b,8):
        c.rod(p(m,168),p(m,174),1.1,SABLE,optics.WALNUT,n)
        c.rod(p(m,168,3),p(m,174,3),.61,BRASS,optics.GOLD,n)
        c.rod(p(m,168,3.6),p(m,174,3.6),.14,GILT,optics.GOLD,n)
    for start in range(a,b,96):
        stop = min(start+96,b)
        m = (start+stop)*.5
        if stop-start < 64:
            draw([(m,184),(m,231)],.4,BRASS,2.1)
            continue
        # Inlay fits inside the existing raised moulding.
        s = (stop-start)/96
        def outline(points,width,color,d):
            draw([(m+u*s,208+h) for u,h in points],width,color,d)
        def star(r):
            return [(r*(1 if i%2==0 else .39)*math.cos(i*math.pi/8),
                     r*(1 if i%2==0 else .39)*math.sin(i*math.pi/8)) for i in range(17)]
        outline(star(21),.86,BRASS,2)
        outline(star(17),.36,GILT,3)
        for side in (-1,1):
            for sign in (-1,1):
                outline([(side*u,sign*h) for u,h in ((4,22),(19,21),(23,18),(22,15),
                         (19,16),(21,19),(32,19),(31,7),(25,4),(27,0))],.45,BRASS,2.3)
                outline([(side*u,sign*h) for u,h in ((9,22),(24,22),(26,16),(33,16))],.19,GILT,2.58)
        c.dot(p(m,208,3),(3.4,3.4,3.4),JADE,normal=n,material=optics.ENAMEL)
        c.dot(p(m-1,209.8,4.8),(.88,.72,.88),CREAM,normal=n,material=optics.GOLD)


def pavilion(c, grid, east, north):
    """Tie the two stepped balconies to MAP01's paired 32 by 64 pedestals."""
    def post(x, z):
        # One fluted upright per bay. Keep all work below the capitals
        # inside the solid footprint, including each 13-unit end collar.
        cell = grid[x//BAY, z//BAY]
        assert not cell.walk and (cell.floor, cell.step, cell.height) == ("HCGILT", 76, 164)
        c.tube((x, 76, z), (x, 164, z), 7.4, IRON, optics.IRON, 16)
        for i in range(12):
            u, v = math.cos(i*math.pi/6), math.sin(i*math.pi/6)

            def edge(r, h):
                return (x+r*u, h, z+r*v)

            n = (u, 0, v)
            c.rod(edge(7.9, 88), edge(7.9, 151), .74, JADE, optics.ENAMEL, n, pitch=6)
            c.rod(edge(8.58, 90), edge(8.58, 149), .25, GILT, optics.GOLD, n, pitch=5)
            for h, direction in ((76, 1), (164, -1)):
                curve(c, [edge(r, h+direction*a) for a, r in ((1, 12), (6, 10), (9, 7.5))],
                      1.55, BRASS, optics.GOLD, n)
                c.dot(edge(11.35, h+direction*5.2), (1, 1.25, 1), GILT, material=optics.GOLD, normal=n)
        for h, direction in ((76, 1), (164, -1)):
            for a, r, w, tint in ((1, 13, 1.32, BRASS), (3, 12.5, .52, GILT),
                                   (8, 9, 1, BRASS), (10, 8.6, .45, GILT), (14, 8.25, .21, NICKEL)):
                circlet(c, x, h+direction*a, z, r, r, w, tint, count=24)

    def lintel(x, z, dx, dz, length):
        def point(t, h, d=0):
            return x+dx*t-dz*d, h, z+dz*t+dx*d

        # Overlapping fascia and a line of gilt diamonds. Use the same
        # moulding on either side of the span so it reads from the rail.
        for h, r, ink in ((183, 1.4, BRASS), (187, 2.78, IRON), (194, 3.1, IRON), (199, 2.1, BRASS)):
            c.rod(point(0, h), point(length, h), r, ink)
        for side in (-1, 1):
            n = (-side*dz, 0, side*dx)
            for h, w in ((184, .52), (196, .57), (199, .24)):
                c.rod(point(0, h, side*4), point(length, h, side*4), w, GILT, optics.GOLD, n)
            for j in range(0, length, 16):
                curve(c, [point(j+t, h, side*4.5) for t, h in
                          ((0, 190), (8, 195), (16, 190), (8, 185), (0, 190))], .46, BRASS, optics.GOLD, n)
                c.dot(point(j+8, 190, side*4.8), (1.1, 1.41, 1.1), NICKEL, material=optics.SILVER, normal=n)

        for end, sign in ((0, 1), (length, -1)):
            # Swept wrought-iron knee and a pierced roundel in its spandrel.
            def corner(u, h, d=0):
                return point(end+sign*u, h, d)

            arc = [(80-72*math.cos(a*math.pi/56), 123+59*math.sin(a*math.pi/56)) for a in range(29)]
            curve(c, [corner(u, h) for u, h in arc], 2.2, IRON, optics.IRON)
            for side in (-1, 1):
                curve(c, [corner(u, h, side*2.75) for u, h in arc], .57, GILT)
            for u, h, r in ((31, 168, 13.1), (16, 149, 5), (52, 176, 4.4)):
                curve(c, [corner(u+r*math.cos(a*math.tau/36), h+r*math.sin(a*math.tau/36))
                          for a in range(37)], .93, BRASS, optics.GOLD)
            for i in range(8):
                angle = i*math.pi/4
                c.rod(corner(31, 168), corner(31+13*math.cos(angle), 168+13*math.sin(angle)), .42, GILT)

    for sign in (-1, 1):
        x = east + sign*176
        lintel(x, north-112, 0, 1, 224)
        lintel(east-176, north+sign*112, 1, 0, 352)
        for z in (north-112, north+112):
            for offset in (-16, 16):
                post(x, z+offset)
            # The long arches spring from the centre of the double bay.
            # Catch each knee on a saddle between the paired columns.
            inward = x-sign*7
            for h, r, ink in ((122, 2.8, IRON), (125, 1.07, GILT), (152, 2, BRASS)):
                c.rod((inward,h,z-16), (inward,h,z+16), r, ink)
            for side in (-1,1):
                curve(c, [(inward, h, z+side*v) for h,v in
                          ((111,16), (120,6), (123,0), (130,4), (138,12), (150,13))],
                      1.2, BRASS)
            c.tube((inward,123,z), (inward,160,z), 2.4, IRON, optics.IRON, 10)
            # The existing sector above the columns starts at 164.
            # Seat both ends of the cornice inside its lower edge.
            c.rod((x, 163, z-28), (x, 163, z+28), 2.13, BRASS)
            c.rod((x, 166, z-28), (x, 166, z+28), .8, GILT)
        for h, w, ink in ((192, 3.6, IRON), (196, 1.0, GILT)):
            c.rod((x, h, north+112), (x, h, north+160), w, ink)
            c.rod((x, h, north+160), (east+sign*120, h, north+160), w, ink)
        c.tube((x, 152, north+133), (x, 191, north+160), 1.86, BRASS, optics.GOLD, 8)
    for dx in range(-112, 113, 32):
        cell = grid[(east+dx)//BAY, (north+160)//BAY]
        assert cell.height == 196 and cell.walk
    c.rod((east-128, 194, north+160), (east+128, 194, north+160), 2.3, BRASS)


def veranda(c, grid):
    pavilion(c, grid, -448, -2384)
    pavilion(c, grid, 1952, 2480)
    # Sixteen small gilt plinths support the four corner salons. Exclude
    # these from the long ironwork and leave every walkable bay clear.
    plinths = set()
    for x,z,tx,tz in columns():
        key = (x//BAY,z//BAY)
        cell = grid[key]
        assert cell.floor=="HCGILT" and cell.step==20 and not cell.walk
        plinths.add(key)
        gallery(c,x,z,tx,tz)
    for x,h,z in salon_lamps():
        top = grid[x//BAY,z//BAY].height
        assert top >= h+13
        c.rod((x,h+11,z),(x,top,z),.84,IRON,optics.IRON)
        c.rod((x+.8,h+12,z),(x+.8,top,z),.21,GILT)
        for y,r,metal in ((h+13,1.84,GILT),(top-5,2,BRASS),(top-2,3.5,GILT),(top-1,5,IRON)):
            circlet(c,x,y,z,r,r,.65,metal,count=14)
        lamp(c,x,h,z,False,light=False)
        pendant(c,x,h-13,z,1.89)
    for nx,nz,k,foot,head,wood,a,b in walls(grid):
        if (foot,head,wood)==(160,256,"WOOD10"):
            frieze(c,nx,nz,k,a,b)
        if (foot,head,wood) != (0,20,"WOOD10"):
            continue
        fixed = k//BAY - (nx+nz > 0)
        key = (fixed,a//BAY) if nx else (a//BAY,fixed)
        if key not in plinths:
            rail(c,nx,nz,k,a,b)
