"""Paired brass spandrels and gathered silk in the high saloon."""
import math

import optics
from carve import BRASS, GILT, CREAM, CEDAR, VELVET, PEWTER, curve, shade

WINE = (154, 32, 50)
EMERALD = (18, 101, 86)


def rosette(c, x, h, z, radius):
    """Twelve enamel petals cupped between raised gold rims, lit on both faces."""
    def point(a, r, depth=0):
        return x+math.cos(a)*r*radius, h+math.sin(a)*r*radius, z+depth
    for scale, gauge, color in ((1,2,BRASS), (.92,.65,GILT), (.22,.9,GILT)):
        curve(c, [point(k*math.tau/64, scale) for k in range(65)], gauge, color, optics.GOLD)
    for k in range(12):
        a = k*math.pi/6
        c.rod(point(a, .18), point(a, .95), .78, GILT, optics.GOLD)
        for i in (1, -1):
            t = a+math.pi/12
            curve(c, [point(t, .18), point(t+.13*i, .54), point(t, .89)], 1.34,
                  EMERALD, optics.ENAMEL)
            curve(c, [point(t, .25), point(t+.155*i, .53), point(t, .86)], .44,
                  PEWTER, optics.SILVER)
            c.dot(point(t, .69, i*1.3), (.78, .78, .45), CREAM, material=optics.LIGHT)
    c.dot((x,h,z), (4.4,4.4,2.2), BRASS)
    for side in (-1, 1):
        c.dot((x,h,z+side*2), (3.2,3.2,1.7), (123,239,201), material=optics.LIGHT)
        c.dot((x,h,z+side*2), (8,8,3.2), (89,176,147), .18, material=optics.LIGHT)


def festoon(c, side, z):
    """The silk edge sags at midspan, folding up at the two gathering points."""
    def pleat(u, v):
        span = math.sin(u*math.pi)
        a = math.tau*(v*4+.15*math.sin(u*math.tau))
        w = 1+span*9
        x = side*(83+135*u)
        y = 227-63*u-(17+36*v)*span
        depth = z+(.73*math.sin(a)+.17*math.sin(a*2))*w
        return (x,y,depth), a
    for i in range(80):
        u = (i+.5)/80
        count = 1+math.ceil(20*math.sin(math.pi*u))
        for j in range(count):
            p, a = pleat(u, (j+.5)/count)
            face = (0, -.45, math.copysign(.893, math.sin(a)))
            tint = shade(WINE, .84-.34*math.cos(a)-.17*math.cos(2*a))
            c.dot(p, (1.41, 1.73, 2.43), tint, material=optics.VELVET, normal=face)
        if i % 4 == 2:
            (x,y,d), _ = pleat(u, 1)
            c.rod((x,y,d), (x,y-4,d), .48, BRASS)
            c.dot((x,y-4,d), (.85, 1.21, .85), CREAM, material=optics.SILVER)
    for edge, gauge in ((0,.93),(.87,.63),(1,1.21)):
        curve(c, [pleat(i/96, edge)[0] for i in range(97)], gauge, GILT)
    # Two pairs of heavy tasseled cords at the ends of the swallowtail.
    for x,y in ((side*83,227), (side*218,164)):
        c.dot((x,y,z), (3,4.3,4.6), BRASS)
        for i in (-1,1):
            c.rod((x,y,z), (x+i*3,y-21,z+i*5), .85, GILT)
            c.dot((x+i*3,y-21,z+i*5), (2,2.6,2), GILT)
            c.dot((x+i*3,y-26,z+i*5), (2.6,4,2.5), VELVET)


def ribs(c, z):
    """An elliptical arch behind the chandelier. No legs on the playable carpet."""
    def span(a, trim=0, offset=0):
        return (221-trim)*math.sin(a), 151+(100-trim)*math.cos(a), z+offset
    for i in (-1, 1):
        x = i*220
        # Return into the wall where the side aisle roof meets the clerestory.
        c.rod((x,119,z), (x,267,z), 4.15, CEDAR, optics.WALNUT)
        for dx, dz in ((-3,-4),(-3,4),(-6,0)):
            c.rod((x+i*dx,119,z+dz), (x+i*dx,268,z+dz), 1.04, BRASS)
        for h in (121,133,161,192,216,259):
            c.dot((x,h,z), (7.2,2,7.2), BRASS)
            c.dot((x,h+2,z), (7.5,.83,7.5), GILT)
        c.rod((x,114,z), (x,129,z), 1, GILT)
        c.dot((x,113,z), (2.8,5.4,2.8), CREAM, material=optics.LIGHT)
        for j in (-1,1):
            c.rod((x,174,z+j*3), (i*170,261,z+j*3), 1.67, BRASS)
        festoon(c, i, z)
        rosette(c, i*181, 243, z, 19)
    for h, r, color in ((264, 3.5, CEDAR), (266, 1, GILT), (260, 1.41, BRASS)):
        c.rod((-222,h,z), (222,h,z), r, color)
    for trim, offset, gauge, tint in ((0,0,3.81,CEDAR), (-2,3,1,GILT), (-2,-3,1,GILT),
                                      (8,0,1.11,BRASS), (14,0,.8,GILT)):
        curve(c, [span((k/96-.5)*math.pi,trim,offset) for k in range(97)], gauge, tint)
    for j in range(48):
        a = math.pi*(j/48-.5)
        curve(c, [span(a,0), span(a+math.pi/96,14), span(a+math.pi/48,0)], .72, GILT)
        c.dot(span(a,8), (.97,.97,.97), CREAM, material=optics.LIGHT)
    for x in range(-160,161,20):
        edge = 151+100*math.sqrt(1-(x/221)**2)
        c.rod((x,edge,z), (x,262,z), .8, GILT)
        c.dot((x,edge,z), (1.2,1.2,1.2), GILT)


def nave(c, ship):
    for x, z, _, kind, _ in ship.things:
        if kind == 59 and x == 0 and ship.grid[4,z//32].height == 320:
            # Align the span with the aft edge of each raised glass bay.
            # The lantern hangs 64 units forward of the truss.
            ribs(c, z-64)


def crown(c, pos, normal):
    """A raised compass rose on one 32 by 48 return above the pilot glass."""
    # A dark reveal separates the rim from the ceiling and the glazing bar.
    c.tile(pos(-15, -23, .4), (0, 0, 30) if normal[0] else (30, 0, 0),
           (0, 46, 0), 3, (14, 53, 54), optics.LACQUER, normal)
    for pad, depth, width, tint in ((1, .7, 1, BRASS), (2, 1.3, .45, GILT),
                                    (4, 1.1, .21, PEWTER)):
        w, h = 16-pad, 24-pad
        curve(c, [pos(u, y, depth) for u,y in ((-w, -h), (w, -h), (w, h),
              (-w, h), (-w, -h))], width, tint, optics.GOLD, normal)

    def polar(a, r, depth):
        return pos(math.cos(a)*r, math.sin(a)*r, depth)
    for r, d, width, tint in ((10.5, 1.3, .94, BRASS), (10, 1.9, .46, GILT),
                               (8.3, 1.3, .32, EMERALD), (2, 2.3, .36, GILT)):
        curve(c, [polar(i*math.tau/48, r, d) for i in range(49)], width, tint,
              optics.ENAMEL if tint == EMERALD else optics.GOLD, normal)
    for i in range(8):
        a = i*math.pi/4
        tip = polar(a, 6.8 if i%2 else 9.3, 1.92)
        for side in (-1, 1):
            root = polar(a+side*.33, 3.35, 2.1)
            c.rod(polar(a, 2, 2.8), root, .69, GILT, optics.GOLD, normal)
            c.rod(root, tip, .41, CREAM if side > 0 else BRASS, optics.GOLD, normal)
        c.rod(polar(a, 2, 2.8), tip, .53, EMERALD, optics.ENAMEL, normal)
        c.dot(polar(a+math.pi/8, 8, 1.86), (.54,)*3, PEWTER, material=optics.LIGHT)
    c.dot(pos(0, 0, 2.54), (1.6,)*3, (127, 250, 215), material=optics.LIGHT)
    for side in (-1, 1):
        # Between the wheel and either rail, a fan of chased palm leaves.
        for n in range(-3, 4):
            x = 3.5*n
            h = 18.8-abs(n)*1.17
            a = pos(.44*x, side*11.8, 1.31)
            b = pos(x, side*h, 1.77)
            c.rod(a, b, .83, EMERALD, optics.ENAMEL, normal)
            c.rod(a, pos(x, side*h, 2.47), .27, GILT, optics.GOLD, normal)
            c.dot(pos(x, side*h, 2.39), (.54,)*3, CREAM, material=optics.GOLD, normal=normal)


def cushion(c, pos, normal, wide, high, ink):
    """Tuck the leather into brass buttons and pipe the seams under the rail."""
    cells = max(1, round(wide/24))
    pitch = wide/cells
    h = (high+2)*.5
    for y, gauge, tint in ((3, .86, BRASS), (5, .22, GILT), (7.7, .23, GILT),
                            (high-5, .36, BRASS), (high-3, .92, GILT)):
        c.rod(pos(0, y, 1.4), pos(wide, y, 1.4), gauge, tint, optics.GOLD, normal)
    for y in (4, high-2):
        c.rod(pos(0, y, 2.06), pos(wide, y, 2.06), .24, CREAM, optics.GOLD, normal)
    # Let light catch the upper curve of each padded diamond. The hollow
    # around the button sinks below the welt.
    start = pos(0, 0, 0)[2 if normal[0] else 0]
    def leather(x, y, z):
        u = (z if normal[0] else x) - start
        d, v = 2*((u/pitch)%1-.5), (y-h)/9.5
        gap = abs(d)+abs(v)
        value = 1+.18*math.sin(v*math.pi)-.41*math.exp(-11*(d*d+v*v))
        return shade(ink, value-.28*math.exp(-26*(gap-1)**2))
    span = (0, 0, wide) if normal[0] else (wide, 0, 0)
    c.tile(pos(0, 1, .62), span, (0, high-3, 0), 2.85, leather, optics.LEATHER, normal)
    for i in range(cells):
        mid = pitch*(i+.5)
        for side in (-1, 1):
            for up in (-1, 1):
                a = pos(mid+side*pitch/2, h, 1.1)
                b = pos(mid, h+up*9.5, 1.1)
                c.rod(a, b, .46, shade(ink, .49), optics.LEATHER, normal)
                c.rod(pos(mid+side*pitch/2, h-.51, 1.23), pos(mid, h+up*9.5-.51, 1.23),
                      .21, shade(ink, 1.72), optics.LEATHER, normal)
        c.dot(pos(mid, h, 1.5), (1.62,)*3, shade(ink, .44), material=optics.LEATHER, normal=normal)
        c.dot(pos(mid, h, 2.51), (1.19,)*3, BRASS, material=optics.GOLD, normal=normal)
        c.dot(pos(mid-.2, h+.22, 3.38), (.82,)*3, GILT, material=optics.GOLD, normal=normal)
        c.dot(pos(mid-.46, h+.44, 3.99), (.31,)*3, CREAM, material=optics.GOLD, normal=normal)


def millwork(c, walls):
    for nx, nz, k, foot, head, wood, a, b in walls:
        normal = (nx, 0, nz)
        def pos(u, h, d):
            return (k+nx*d, foot+h, a+u) if nx else (a+u, foot+h, k+nz*d)
        if wood.startswith("MARBLE") and foot == 224 and head == 272:
            # Only the short upper beam ends. The triptychs start at deck level.
            crown(c, lambda x, y, d: pos(x+16, y+24, d), normal)
        elif wood in ("CEMENT2", "CEMENT3") and foot == 0:
            cushion(c, pos, normal, b-a, head, EMERALD if wood == "CEMENT2" else WINE)
