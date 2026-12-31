"""Magnolias for the Heron Conservatory. Only plant in raised, solid sectors."""
import math

import optics
from carve import BRASS, GILT, CREAM, PEWTER, IRON, blend, curve, shade

BARK = (89, 53, 33)
MOSS = (31, 54, 25)
MINT = (82, 148, 75)
CERAMIC = (25, 64, 67)


def blade(c, root, bearing, length, rise, dye, *, petal=False, tip=0.0):
    """Grow a tapered surface from the rib, bending the two halves together.

    Yaw maps the local X axis to the bearing. Pitch follows the derivative
    of the arch. Folding about that tangent inclines the normal of each half
    toward the edge of a leaf and toward the centre of a cupped petal.
    """
    x, y, z = root
    dx, dz = math.cos(bearing), math.sin(bearing)
    az = math.remainder(bearing, math.tau) * .5
    ca, sa = math.cos(az), math.sin(az)
    arch = length * (-.38 if petal else .36)
    finish = optics.PETAL if petal else optics.LEAF

    def rib(t):
        return (x+dx*length*t, y+rise*t+arch*t*(1-t), z+dz*length*t)

    # The tips of the magnolia's outer petals are wider than their bases.
    breadths = (.11, .245, .325, .245) if petal else (.12, .207, .17, .066)
    margin = [[], []]
    for i, breadth in enumerate(breadths):
        t = (i+.5)/len(breadths)
        u, h, v = rib(t)
        dy = rise+arch*(1-2*t)
        pitch = math.atan2(dy, length)
        cp, sp = math.cos(.5*pitch), math.sin(.5*pitch)
        # Compose Y, Z, X in SPZ's right-handed frame. The implicit W
        # component is positive in Cloud.dot, even on the back of a limb.
        qx, qy, qz, qw = sa*sp, sa*cp, ca*sp, ca*cp
        width = length*breadth
        for half, side in enumerate((-1, 1)):
            fold = side*(.49-.24*t if petal else -.35+.15*t)
            cf, sf = math.cos(fold*.5), math.sin(fold*.5)
            sign = 1 if qw*cf >= qx*sf else -1
            q = (sign*(qx*cf+qw*sf), sign*(qy*cf+qz*sf), sign*(qz*cf-qy*sf))
            nx, ny = -math.sin(pitch)*math.cos(fold), math.cos(pitch)*math.cos(fold)
            nz = math.sin(fold)
            normal = (dx*nx+dz*nz, ny, dz*nx-dx*nz)
            offset = side*width*.5
            center = (u-dz*offset, h+offset*math.tan(fold), v+dx*offset)
            if petal:
                tone = blend(dye, (232, 209, 172), t*.74+tip*.08)
            else:
                tone = shade(dye, .5+.46*t+.13*side)
            radii = (.15*math.hypot(length, dy), length*(.035 if petal else .019), .42*width)
            c.dot(center, radii, tone, .98, q, finish, normal)
            # The rim follows the same fold as the blade. Lay a much
            # thinner stroke along it to separate overlapping leaves.
            edge = (u-2*dz*offset, h+2*offset*math.tan(fold), v+2*dx*offset)
            margin[half].append((edge, normal))
            if not petal and length > 12 and i < 3:
                vein = rib(i*.25)
                c.rod(vein, edge, .058, shade(dye, 1.27), optics.LEAF, normal)
    if petal or length > 10:
        for half, edge in enumerate(margin):
            tint = (197, 84, 95) if petal else shade(dye, (.52, 1.36)[half])
            width = length*(.014 if petal else .008)
            prev = root
            for point, n in edge:
                c.rod(prev, point, width, tint, finish, n)
                prev = point
            c.rod(prev, rib(1), width, tint, finish, edge[-1][1])

    if not petal:
        ridge = shade(dye, 1.56)
        curve(c, [rib(t) for t in (0, .38, .7, 1)], length*.009, ridge, finish)


def flower(c, x, h, z, radius):
    """Two whorls of rosy tepals, an ivory throat and a cone of stamens."""
    tint = blend((145, 22, 56), (237, 105, 130), c.rng.random())
    phase = c.rng.uniform(0, math.tau)
    for i in range(9):
        angle = phase + i*math.tau/9
        dx, dz = math.sin(angle), math.cos(angle)
        # Cant the blossom slightly to expose the centre below the canopy.
        inside = i % 2
        rise = radius*(.34+.53*inside+.42*math.sin(phase+angle))
        blade(c, (x, h, z), math.pi/2-angle, radius*(.99-.32*inside), rise,
              tint, petal=True, tip=inside)
        u, v = x+dx*radius*.14, z+dz*radius*.14
        c.dot((u,h+radius*.29,v), (.115,.35,.115), GILT, material=optics.GOLD)
        c.dot((u,h+radius*.36,v), (.14,.14,.14), CREAM, material=optics.GOLD)
    c.dot((x,h+radius*.28,z), (.62,.91,.62), (221,148,39), material=optics.PETAL)


def limb(c, a, b, radius, taper):
    """Bark ridges follow the narrowing trunk all the way around."""
    x, y, z = (v-u for u, v in zip(a, b))
    length = math.hypot(x, y, z)
    along = x/length, y/length, z/length
    size = math.hypot(x, z)
    u = (z/size, 0, -x/size) if size else (1, 0, 0)
    v = along[1]*u[2], -size/length, -along[1]*u[0]
    sections = 11 if radius < 4 else 29
    for j in range(sections):
        t = j*math.tau/sections
        n = tuple(math.cos(t)*r+math.sin(t)*s for r, s in zip(u, v))
        k = radius*(.98+.04*math.sin(7*t)+.05*math.cos(3*t))
        p = tuple(f+k*d for f, d in zip(a, n))
        q = tuple(f+k*taper*d for f, d in zip(b, n))
        color = shade(BARK, .79+.31*n[1]+.08*math.sin(t*4)+.27*math.sin(t*7.3))
        c.rod(p, q, radius*3.45/sections, color, optics.PLANK, n, pitch=3.25)
        if j % 2 and radius > 3:
            mid = tuple((s+r)*.5+k*.09*d for s, r, d in zip(p, q, n))
            curve(c, (p, mid, q), .148, shade(color, 1.87), optics.PLANK, n)


def tree(c, x, z, side, seed):
    """Fork each trunk twice. Spread the crowns away from the hanging lantern."""
    foot = x, 33, z
    elbow = x-side*9, 63, z+8
    fork = x+side*6, 84, z+2
    c.foot(x, 33, z, 13, 12)
    for j in range(8):
        a = j * math.pi/4
        dx, dz = math.cos(a), math.sin(a)
        c.rod((x+17*dx, 34, z+17*dz), (x+6*dx, 42, z+6*dz), 3, BARK, optics.WALNUT)
    for a, b, radius in ((foot, elbow, 8), (elbow, fork, 5.5)):
        limb(c, a, b, radius, .75)
    for i in range(7):
        t = seed+i*2.4
        w = 24 if i > 3 else 18
        dx, dz = math.cos(t)*w, math.sin(t)*w
        base = elbow if i < 2 else fork
        knee = (x+dx, base[1]+14, z+dz)
        head = (x+dx*1.67, 100+9*i, z+dz*1.56)
        limb(c, base, knee, 3.4, .66)
        limb(c, knee, head, 1.95, .64)
        for j in range(8):
            a = j*math.tau/8+t
            bud = (head[0]+15*math.cos(a), head[1]+c.rng.uniform(-6, 15), head[2]+15*math.sin(a))
            c.rod(head, bud, .98, BARK, optics.WALNUT)
            for k in range(4):
                p = tuple(v+c.rng.uniform(-8, 8) for v in bud)
                c.rod(bud, p, .45, BARK, optics.WALNUT)
                for pos in range(4):
                    dye = blend(MOSS, MINT, c.rng.random())
                    blade(c, p, a+pos*math.pi/2+c.rng.uniform(-.5, .5),
                         c.rng.uniform(6, 12), c.rng.uniform(-5, 7), shade(dye, .7+.08*i))
                if k == 0:
                    flower(c, *p, c.rng.uniform(4, 7.5))
                elif k == 1:
                    c.dot(p, (1.5, 2.6, 1.5), (237, 138, 145), material=optics.LINEN)


def case(c, x, z):
    """Dark faience panels and a brass cap on all four sides of the planter."""
    c.tile((x-112, 32.6, z-80), (224, 0, 0), (0, 0, 160), 4.8,
           lambda *_: shade((47, 41, 28), c.rng.uniform(.74, 1.22)), optics.OAK, (0, 1, 0))
    for dx, dz in ((1,0), (-1,0), (0,1), (0,-1)):
        extent, wide = (112, 80) if dx else (80, 112)
        def at(u, h, out=0):
            return (x+dx*(extent+out)+dz*u, h, z+dz*(extent+out)-dx*u)
        face = dx, 0, dz
        c.tile(at(-wide, 0, .5), (2*wide*dz, 0, -2*wide*dx), (0, 32, 0), 2.6,
               CERAMIC, optics.TILE, face)
        # The dark breaks between the mouldings matter at passenger eye
        # height. Narrow ribbons of gilt catch light along their upper lip.
        ink, bronze = (9, 17, 24), (93, 48, 20)
        def strip(h, width, out, dye, metal=optics.GOLD):
            c.rod(at(-wide, h, out), at(wide, h, out), width, dye, metal, face, pitch=3.2)

        for h in (3.2, 28.4):
            strip(h, 1.25, 1.0, bronze)
            strip(h-1.41, .28, 1.92, ink, optics.IRON)
            strip(h-.66, .24, 2.21, BRASS)
            strip(h+.26, .37, 2.24, GILT)
            strip(h+.54, .097, 2.63, CREAM)
            strip(h+1.48, .24, 2, ink, optics.IRON)
        strip(31.8, .96, 1.63, BRASS)
        strip(32.2, .29, 2.75, GILT)
        strip(32.44, .09, 3, CREAM)
        strip(5.86, .15, 1.76, GILT)
        strip(25.86, .15, 1.76, GILT)

        # Each lozenge is a separate setting. A short stalk and two
        # rolled leaves cradle the ivory enamel. The bead sits proud.
        for u in range(16-wide, wide, 32):
            def point(i, y, lift=2.05):
                return at(u+i, 16+y, lift)
            def wire(path, r, dye, metal=optics.GOLD, lift=2.05):
                curve(c, [point(i, y, lift) for i, y in path], r, dye, metal, face)

            for s in (-1, 1):
                wire([(-16,0), (-7,6*s), (0,9.4*s), (7,6*s), (16,0)], .41, bronze)
                wire([(-16,0), (-7,6*s), (0,9.4*s), (7,6*s), (16,0)], .16, GILT, lift=2.48)
                wire([(-12,0), (0,7.6*s), (12,0)], .105, PEWTER, optics.SILVER)
                wire([(s*6.3,-3), (s*9.8,1), (s*7.4,2.4), (s*6.9,1), (s*8.1,.81)], .17, GILT)
                wire([(0,-5), (s*3,-4), (s*5,-2), (s*5.8,1.5),
                      (s*3,.2), (s*1,-2.2), (0,-5)], .2, GILT)
                c.rod(point(s*1.5,-3,1.5), point(s*5,.2,1.5), 1.08,
                      (46, 163, 136), optics.ENAMEL, face)
                wire([(s*.82,-4), (s*4.2,-.95)], .085, CREAM, lift=2.55)
                wire([(0,-1.85), (s*1.93,.8), (s*1.61,3.5), (0,5.9)], .21, BRASS)
                wire([(s*3.4,8), (s*9.2,8.1), (s*14.8,4.4)], .13, GILT)
                wire([(s*3.4,-8), (s*9.2,-8.1), (s*14.8,-4.4)], .13, GILT)
            for i,y,r in ((-16,0,1.35),(0,-5.3,.74),(0,1.76,1.31)):
                length = 2.3 if y > 0 else r
                c.dot(point(i,y,2.41), (r,length,r), BRASS if y <= 0 else CREAM,
                      material=optics.GOLD if y <= 0 else optics.ENAMEL, normal=face)
                c.dot(point(i-.2*r,y+.27*length,2.5+r), (.27*r,.18*length,.27*r), CREAM,
                      material=optics.GOLD, normal=face)


def grove(c, x, z):
    case(c, x, z)
    for side in (-1, 1):
        tree(c, x+side*53, z-side*20, side, c.rng.random()*math.tau)
    for j in range(62):
        u, v = x+c.rng.uniform(-96, 96), z+c.rng.uniform(-66, 66)
        root = u, 33, v
        c.foot(u, 33.3, v, 8, 7)
        for k in range(11):
            bearing = j+k*2.4
            dx, dz = math.cos(bearing), math.sin(bearing)
            length = c.rng.uniform(8, 19)
            knee = (u+dx*length*.32, 47+k*1.43, v+dz*length*.32)
            dye = shade(blend(MOSS, MINT, c.rng.random()), .84+k*.035)
            elbow = u+dx*length*.075, 37+k*.78, v+dz*length*.075
            c.rod(root, elbow, .84, shade(dye, .48), optics.LEAF)
            c.rod(elbow, knee, .38, shade(dye, .75), optics.LEAF)
            blade(c, knee, bearing, length, k*1.52-9, dye)
        if j % 3 == 0:
            for stem in range(3):
                tip = (u+stem*3, 57+c.rng.random()*13, v+stem*2)
                c.rod(root, tip, .34, MOSS, optics.LEAF)
                for i in range(4):
                    a = stem+i*2.4
                    blade(c, tip, a, 4.6, 4+i, blend((190, 32, 12), (241, 134, 72), i/4), petal=True)
