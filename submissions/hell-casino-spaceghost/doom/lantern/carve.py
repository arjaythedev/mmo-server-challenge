"""Carve the Lantern Glass landings in Doom map units and light them with Glassworks."""
import math
from pathlib import Path
import random
import struct
import subprocess

import optics
import panes
import stairwell
import nightboat
from stairwell import floor_height

HERE = Path(__file__).resolve().parent
UNIT = 64.0
BRASS, GILT, CREAM = (156, 100, 44), (238, 185, 94), (255, 231, 178)
CEDAR, VELVET, JADE = (108, 51, 31), (128, 35, 44), (34, 91, 84)
IRON, PEWTER, GLASS = (35, 65, 70), (135, 177, 172), (98, 203, 188)


def shade(color, k):
    return tuple(max(0, min(255, round(c * k))) for c in color)


def blend(a, b, t):
    return tuple(x + (y - x) * t for x, y in zip(a, b))


def yaw(angle):
    # The fourth component is reconstructed as nonnegative by optics.rotation.
    return (0, math.sin(math.remainder(angle, math.tau)/2), 0)


class Cloud:
    position_bits = 12
    base_height = 0

    def __init__(self, seed, probe=None, origin=(0, 0)):
        self.probe, self.origin = probe, origin
        self.lights = []
        self.rng = random.Random(seed)
        self.positions, self.alphas, self.surfaces, self.scales, self.rotations = (
            bytearray() for _ in range(5)
        )

    def dot(self, xyz, radii, color, alpha=0.98, quat=(0, 0, 0), material=None, normal=None):
        x, h, along = xyz
        for component in (x-self.origin[0], h-self.base_height, self.origin[1]-along):  # SPZ is right, up, back.
            self.positions.extend(round(component * (1 << self.position_bits) / UNIT).to_bytes(3, "little", signed=True))
        self.alphas.append(round(alpha * 255))
        rgb = tuple(max(0, min(255, round(c))) for c in color)
        if material is None:
            material = optics.finish(rgb)
        if normal is None:
            # Where the original carving has a thin axis, point its surface
            # into the room. Thin filaments catch light along their upper edge.
            if radii[0] < min(radii[1:]):
                normal = (-1 if x > 0 else 1, 0, 0)
            elif radii[2] < min(radii[:2]):
                normal = (0, 0, -1 if along > 0 else 1)
            else:
                normal = (0, -1 if h > 128 else 1, 0)
        self.surfaces.extend(struct.pack("<6f4B", x, h, -along, normal[0], normal[1], -normal[2], *rgb, material))
        self.scales.extend(round((math.log(r / UNIT) + 10) * 16) for r in radii)
        self.rotations.extend(optics.rotation(quat))

    def rod(self, a, b, radius, color, material=None, normal=None, alpha=.98, *, pitch=None):
        dx, dy, dz = (q - p for p, q in zip(a, b))
        length = math.hypot(dx, dy, dz)
        if not length:
            return
        # Rotate the long X axis onto the segment in right-handed render space.
        norm = math.hypot(dz, dy, length + dx)
        quat = (0, dz / norm, dy / norm) if norm > 1.e-6 else (0, 1, 0)
        count = max(1, math.ceil(length / (pitch or max(4, 4 * radius))))
        for i in range(count):
            t = (i + .5) / count
            self.dot((a[0]+dx*t, a[1]+dy*t, a[2]+dz*t),
                     (length / count * (.59 if pitch else .7), radius, radius),
                     color, alpha, quat, material, normal)

    def tube(self, a, b, radius, color, material, sides=12):
        """A round molding seen at arm's length needs a separate reflection
        along each flute. Sweep parallel filaments in the plane normal to AB.
        """
        dx, dy, dz = (q-p for p,q in zip(a,b))
        length = math.hypot(dx,dy,dz)
        if not length:
            return
        x, y, z = dx/length, dy/length, dz/length
        horizontal = math.hypot(x,z)
        u = (z/horizontal,0,-x/horizontal) if horizontal else (1,0,0)
        v = (y*u[2], z*u[0]-x*u[2], -y*u[0])
        for i in range(sides):
            t = math.tau*i/sides
            n = tuple(math.cos(t)*s+math.sin(t)*d for s,d in zip(u,v))
            p = tuple(c+radius*d for c,d in zip(a,n))
            q = tuple(c+radius*d for c,d in zip(b,n))
            tint = shade(color,.84+.18*n[1]+.12*n[0]-.06*n[2])
            self.rod(p, q, radius*3.6/sides, tint, material, n)

    def inlay(self, a, b, width, color, material=optics.GOLD):
        """A flat line of metal stays sharp at grazing angles. The tangent
        follows the design, while the thin vertical axis stays on the floor.
        """
        x,h,z = a
        dx,dz = b[0]-x,b[2]-z
        length = math.hypot(dx,dz)
        if not length:
            return
        count = math.ceil(length/1.5)
        rot = yaw(math.atan2(dz,dx))
        scales = (length/count*.64, min(.09,width*.41), width)
        for i in range(count):
            t = (i+.5)/count
            self.dot((x+t*dx,h,z+t*dz),scales,color,quat=rot,
                     material=material,normal=(0,1,0))

    def outline(self, pts, width, color, material=optics.GOLD):
        for a, b in zip(pts, pts[1:]):
            self.inlay(a, b, width, color, material)

    def tile(self, corner, across, up, step, color, material=None, normal=None, alpha=.98):
        # Sample an axis-aligned surface. Give each ellipsoid depth along its normal.
        lengths = [math.hypot(*v) for v in (across, up)]
        nx, ny = [max(1, math.ceil(n / step)) for n in lengths]
        depth = min(.54, step*.16)
        radii = tuple(max(depth, abs(across[k]) / nx * .74, abs(up[k]) / ny * .74) for k in range(3))
        for j in range(ny):
            for i in range(nx):
                u, v = (i + .5) / nx, (j + .5) / ny
                pt = tuple(corner[k] + u * across[k] + v * up[k] for k in range(3))
                self.dot(pt, radii, color(*pt) if callable(color) else color,
                         alpha(*pt) if callable(alpha) else alpha, material=material, normal=normal)

    def foot(self, x, h, z, rx, rz, opacity=.65):
        """Two horizontal Gaussians for the contact and softer ambient shadow."""
        for scale, lift, alpha in ((1.9, .06, .50), (1, .14, 1)):
            self.dot((x, h+lift, z), (scale*rx, .065, scale*rz),
                     (12, 9, 14), opacity*alpha, material=optics.LIGHT)

    def write(self, name):
        return optics.write(name, self)


def stair(cloud, north):
    sign = -1 if north else 1
    for d in range(0, 576, 32):
        y, z = floor_height(d+16), sign*d
        wood = CEDAR if north else (57, 91, 91)
        def parquet(x, h, s):
            board = math.floor((x + (int(abs(s)/32) % 2)*32) / 64)
            grain = .92 + .12*math.cos(x*.12 + s*.017) + .06*math.sin(board*13 + d)
            # Warm chandelier pools and blue window light follow the actual fixtures.
            light = .77 + .25*math.exp(-((abs(x)-110)/80)**2)
            light += .18*math.cos((abs(s)-144)*math.tau/192) if north else .16*abs(x)/224
            return shade(wood, grain * light * cloud.rng.uniform(.93, 1.05))
        # The projected weave supplies the fine detail. Preserve the
        # cloud's reflected light without hiding the grain underneath.
        cloud.tile((-224, y, z), (448, 0, 0), (0, 0, sign*32), 5, parquet, optics.OAK, alpha=.047)
        def damask(x, h, s):
            thread = min((x+s)%36, (x-s)%36)
            field, braid = (VELVET, (210, 134, 77)) if north else (JADE, (140, 183, 155))
            if 54 < abs(x) < 59 or thread < 2:
                return shade(braid, cloud.rng.uniform(.88, 1.05))
            return shade(field, cloud.rng.uniform(.66, 1.12))
        cloud.tile((-65, y+1.8, z), (130, 0, 0), (0, 0, sign*32), 1.6, damask, optics.KILIM, alpha=.043)
        trim = GILT if north else PEWTER
        metal = optics.GOLD if north else optics.SILVER
        for side in (-1, 1):
            for border, weight in ((51,.25), (61,.42), (65,.22), (68,.88)):
                x = side*border
                cloud.inlay((x, y+2.18, z), (x, y+2.18, z+sign*32), weight, trim, metal)
            for t in (4,12,20,28):
                cloud.dot((side*56,y+2.36,z+sign*t), (1.3,.14,1.3), trim)
                cloud.dot((side*56,y+2.44,z+sign*t), (.66,.13,.66), IRON)
        for u in (-32,0,32):
            v = z+sign*16
            cloud.outline([(u+dx,y+2.29,v+dz) for dx,dz in [(0,-14),(15,0),(0,14),(-15,0),(0,-14)]],.24,trim,metal)
            # Pick out the four woven flower tips without covering their silk.
            for i in range(4):
                a = i*math.pi/2
                tx, tz = u + 10*math.sin(a), v + 10*math.cos(a)
                cloud.dot((tx,y+2.44,tz),(.46,.09,.46),trim,material=metal)
            cloud.dot((u,y+2.5,v),(1.16,.11,1.16),IRON)
            cloud.dot((u,y+2.61,v),(.68,.08,.68),trim,material=metal)
        prev = floor_height(d-16)
        if y != prev:
            # A thin metal nosing, velvet runner and dark recessed oak.
            # All views of the joined stair agree on which tread is higher.
            facing = (0, 0, sign)
            lip = z+sign*.36
            cloud.tile((-224,y,z),(448,0,0),(0,8,0),1.5,shade(wood,.76),optics.OAK,facing,alpha=.14)
            cloud.tile((-65,y+1.3,lip),(130,0,0),(0,8.9,0),.98,damask,optics.KILIM,facing,alpha=.26)
            for side in (-1,1):
                for x in (51,61,65,68):
                    cloud.rod((side*x,y+1.6,lip),(side*x,prev+2.18,lip),
                              .44,trim,metal,facing,pitch=2)
                for lift,r,tint in ((.55,.52,IRON),(1.36,.32,trim),(6.17,.79,IRON),(7.77,.68,trim)):
                    cloud.rod((side*70,y+lift,lip),(side*223,y+lift,lip),
                              r,tint,metal,facing,pitch=2.7)
                for x in range(76,218,12):
                    cloud.dot((side*x,y+3.9,lip),(.67,.76,.48),trim,material=metal,normal=facing)
            cloud.tube((-65,prev+1.91,lip),(65,prev+1.91,lip),.69,trim,metal,8)
            cloud.rod((-66,y+2.14,lip),(66,y+2.14,lip),.54,IRON,optics.IRON,facing)


def curve(cloud, pts, r, c, material=None, normal=None, alpha=.98):
    for a, b in zip(pts, pts[1:]):
        cloud.rod(a, b, r, c, material, normal, alpha)


def circlet(c, x, h, z, rx, rz, width, rgb, metal=optics.GOLD, count=48):
    curve(c, [(x+rx*math.cos(i*math.tau/count), h, z+rz*math.sin(i*math.tau/count))
              for i in range(count+1)], width, rgb, metal, (0,1,0))


def medallion(c, x, h, z, r, gold, ink, spokes=12):
    """Mother-of-pearl wind rose with alternating rays and a scalloped edge."""
    def point(a, f):
        return x+r*f*math.cos(a), h, z+r*f*math.sin(a)
    for f,width,color in ((1,.006,gold), (.95,.012,ink), (.927,.004,gold),
                          (.54,.009,gold), (.225,.01,ink), (.21,.006,gold)):
        step = math.tau/(spokes*8)
        for i in range(spokes*8):
            c.inlay(point(i*step,f),point((i+1)*step,f),r*width,color)
    # Engraved subdivisions around the compass, with a longer cut at
    # each point of the rose. Align the flat axis with the pavement.
    for i in range(spokes*8):
        a = i*math.tau/(spokes*8)
        scale = .936 if i%8 == 0 else .948 if i%4 == 0 else .963
        c.inlay(point(a,scale),point(a,.992),r*.0026,gold)
    for i in range(spokes):
        a = i*math.tau/spokes
        tip = point(a, .88 if i%2==0 else .69)
        c.inlay(point(a,.21),tip,r*.007,ink,optics.ENAMEL)
        for side in (-1,1):
            base = point(a+side*math.pi/spokes, .32)
            c.inlay(tip,base,r*.006,gold)
            c.inlay(base,point(a,.21),r*.006,gold)
            c.inlay(point(a,.31),blend(tip,base,.42),r*.007,gold)
        angle = a+math.pi/spokes
        for scale, radius, dye in ((.816,.032,ink),(.816,.019,gold),(.809,.008,CREAM)):
            u,_,v = point(angle,scale)
            lift = .12-radius*3
            c.dot((u,h+lift,v),(r*radius,.064,r*radius),dye,material=optics.GOLD)
        c.outline([point(angle,.745), point(angle+.05,.816), point(angle,.884),
                   point(angle-.05,.816), point(angle,.745)],r*.0028,gold)
    c.dot((x,h,z), (r*.092,.17,r*.092), ink, material=optics.ENAMEL)
    for j in range(8):
        c.inlay(point(j*math.pi/4,.05),point(j*math.pi/4,.17),r*.012,gold)


def pendant(c, x, h, z, radius, moonlit=False):
    """A cut-glass drop, with a brass setting and two opposing highlights."""
    r = radius
    color, trim = (GLASS, PEWTER) if moonlit else (CREAM, GILT)
    c.dot((x,h,z), (r*.69,r*1.43,r*.69), color, .8, material=optics.SILVER)
    c.rod((x-r*.7,h,z),(x,h-r*2,z),r*.17,trim)
    c.rod((x+r*.7,h,z),(x,h-r*2,z),r*.17,trim)
    c.dot((x+r*.28,h+.4*r,z-r*.4),(r*.25,r*.6,r*.25), (255,249,216),
          material=optics.LIGHT)
    c.dot((x,h+1.44*r,z), (r*.7,r*.36,r*.7), trim)


def lamp(cloud, x, h, z, moonlit, *, light=True):
    metal, wick = (PEWTER, (166, 255, 236)) if moonlit else (GILT, (255, 223, 142))
    if light:
        cloud.lights.append((x, h, z, *(optics.COOL if moonlit else optics.WARM), 175))
    cloud.dot((x, h, z), (3.9, 6.1, 3.9), wick, material=optics.LIGHT)
    cloud.dot((x, h-.5, z), (2.4, 4.9, 2.4), (255,252,217), material=optics.LIGHT)
    cloud.dot((x, h+.7, z), (11, 13, 11), wick, .17, material=optics.LIGHT)
    cloud.dot((x, h+.7, z), (18, 20, 18), wick, .045, material=optics.LIGHT)
    for lift, rad in ((-9, 3), (-7, 4.6), (8, 5.5), (10, 3.2)):
        cloud.dot((x, h+lift, z), (rad, 1.1, rad), metal)
    for lift in (-7, 7):
        circlet(cloud, x,h+lift,z,5,5,.51,metal,count=14)
    for i in range(6):
        dx, dz = 5*math.cos(i*math.pi/3), 5*math.sin(i*math.pi/3)
        cloud.rod((x+dx, h-7, z+dz), (x+dx, h+7, z+dz), .31, metal)
        cloud.rod((x+dx,h+8,z+dz), (x,h+13,z), .52, metal)
    pendant(cloud, x, h-12, z, 1.7, moonlit)


def hurricane(c, x, h, z, cool=False):
    """Eight facets of seeded glass around a two-part gas mantle."""
    wick = (176,250,248) if cool else (255,193,84)
    base = (35,63,72) if cool else (98,48,21)
    lip = PEWTER if cool else GILT
    metal = optics.SILVER if cool else optics.GOLD
    for lift,r,dye in ((-9,3.1,base),(-8,4.1,lip),(-7.2,5,base),(-6.7,4.95,lip),
                       (6.2,5.3,lip),(7,5.4,base),(7.6,5.9,lip),(11,2.7,base),(12,1.77,lip)):
        circlet(c,x,h+lift,z,r,r,.28 if dye==lip else .58,dye,metal,count=16)
    for i in range(8):
        a = i*math.pi/4
        u,v = math.cos(a),math.sin(a)
        def at(r,y):
            return x+r*u,h+y,z+r*v
        n = (u,0,v)
        c.rod(at(4.92,-7),at(5.2,7),.36,base,metal,n,pitch=2)
        c.rod(at(5.24,-6.81),at(5.47,6.39),.13,lip,metal,n,pitch=1.1)
        c.rod(at(5.61,7.7),at(1.71,12),.91,base,metal,n)
        c.rod(at(5.87,7.7),at(1.92,12),.26,lip,metal,n)
        c.rod(at(4.42,-6.4),at(4.57,6),.55,(248,245,202),optics.LIGHT,alpha=.34)
        c.dot(at(5.41,5),(.28,.82,.28),lip,material=metal,normal=n)
    c.dot((x,h,z),(3.2,5.1,3.2),wick,material=optics.LIGHT)
    c.dot((x,h-1,z),(1.67,4.12,1.67),(255,253,210),material=optics.LIGHT)
    c.dot((x,h,z),(6.8,8.6,6.8),wick,.19,material=optics.LIGHT)
    c.dot((x,h,z),(15,19,15),wick,.026,material=optics.LIGHT)
    pendant(c,x,h-12,z,1.7,cool)


def standard(c, x, z, north):
    """A fluted iron casting, with a ring of acanthus round the capital."""
    lip = GILT if north else PEWTER
    core = (71,32,23) if north else (22,55,64)
    mid = (128,69,32) if north else (68,107,112)
    metal = optics.GOLD if north else optics.SILVER
    base = floor_height(abs(z))
    c.rod((x,base,z),(x,127,z),3.8,core,metal)
    for j in range(16):
        u,v = math.cos(j*math.pi/8),math.sin(j*math.pi/8)
        def at(r,h):
            return x+r*u,h,z+r*v
        n = (u,0,v)
        c.rod(at(4.35,base+2),at(4.35,121),1.04,core if j%2 else mid,metal,n,pitch=5)
        if j%2 == 0:
            c.rod(at(5.21,base+13),at(5.21,109),.31,lip,metal,n,pitch=4)
            c.rod(at(5.22,107),at(7.2,114),.74,mid,metal,n)
            c.rod(at(5.34,107),at(7.72,114),.21,lip,metal,n)
            c.rod(at(7.2,114),at(5.8,117),.82,lip,metal,n)
            c.dot(at(6,105),(.57,1.39,.57),GILT,material=optics.GOLD,normal=n)
    for y,r in ((base+2,8.4),(base+7,7.1),(base+12,5.7),(109,5.5),
                (117,7.4),(120,8.5),(125,11.5),(127,12.2)):
        c.dot((x,y,z),(.72*r,1.38,.72*r),mid,material=metal)
        circlet(c,x,y,z,r,r,.71,core,metal,count=20)
        circlet(c,x,y+.86,z,r,r,.32,lip,metal,count=20)


def chandelier(c, z, cluster):
    """Tension rods support a gilded gallery and a double fringe of drops."""
    c.tube((0,176,z),(0,128,z),1.29,BRASS,optics.GOLD,10)
    for y,r,dye in ((170,6,GILT),(164,3,BRASS),(158,2,GILT),(131,7,BRASS),(128,6,GILT),
                    (126,29,BRASS),(127,30,GILT),(124,27,GILT),(122,26,BRASS)):
        circlet(c,0,y,z,r,r,.69,dye,count=50)
    for i,(x,h,s) in enumerate(cluster):
        c.rod((0,162,z),(x,128,s),.47,BRASS,optics.GOLD)
        c.tube((0,129,z),(x,126,s),.82,BRASS,optics.GOLD,7)
        hurricane(c,x,h,s)
        for j in range(5):
            a = (5*i+j)*math.tau/40
            u,v = 26*math.sin(a), z+26*math.cos(a)
            c.rod((u,122,v),(u,125,v),.29,GILT,optics.GOLD)
            pendant(c,u,120-2.1*math.cos(1.26*j),v,1.34)
    pendant(c,0,121,z,4.7)


def ribs(cloud, z, north):
    metal = GILT if north else PEWTER
    fill = (128, 73, 43) if north else (72, 115, 113)
    for side in (-1, 1):
        x = side * 217
        standard(cloud,x,z,north)
        # Carved fan brackets beneath the shallow elliptical ceiling rib.
        for k in (0, 1, 2):
            points = []
            for j in range(12):
                a = j * math.pi / 22
                points.append((side*(216-(28+k*13)*math.sin(a)), 124+(17+k*7)*(1-math.cos(a)), z))
            curve(cloud,points,.87,fill)
            for face in (-1,1):
                curve(cloud,[(x,h+.58,z+.66*face) for x,h,z in points],.29,metal)
    arch = [(219 * math.cos(i*math.pi/48), 127 + 50*math.sin(i*math.pi/48), z)
            for i in range(49)]
    curve(cloud, arch, 2.5, fill)
    for d in (-4,3):
        curve(cloud, [(x,h+d,z) for x,h,z in arch], .71, metal)
    for i,(x,h,_) in enumerate(arch[2:-2]):
        cloud.dot((x,h,z-2.7),(.82,1.18,.46),metal)
        if i%3==1:
            cloud.rod((x,h-4,z),(x,h-9,z),.24,metal)
            pendant(cloud,x,h-11,z,1.4,not north)


def clock(cloud):
    # A double-sided, suspended enamel clock marks the shared threshold at eleven.
    for z in (-5, 5):
        for i in range(-42, 43):
            x = i*.5
            for j in range(-42, 43):
                y = j*.5
                r = math.hypot(x, y)
                if r < 21:
                    color = (241, 222, 176) if r < 18 else BRASS
                    cloud.dot((x,125+y,z), (.36,.36,.16), shade(color, 1+.08*y/21),
                              material=optics.LIGHT)
        front = z * 1.24
        for r, width, color in ((8,.11,BRASS),(15,.12,BRASS),(17.8,.32,IRON),
                                (18.4,.27,GILT),(20.5,.58,GILT),(21.5,.33,BRASS)):
            curve(cloud, [(r*math.sin(j*math.tau/128),125+r*math.cos(j*math.tau/128),front)
                          for j in range(129)], width, color)
        for n in range(60):
            a = n * math.tau / 60
            r = 16 if n % 5 else 14.5
            cloud.rod((r*math.sin(a),125+r*math.cos(a),front),
                      (17*math.sin(a),125+17*math.cos(a),front),
                      .14 if n%5 else .26, IRON, pitch=.43)
            if n%2==0:
                cloud.dot((19.42*math.sin(a),125+19.42*math.cos(a),front),
                          (.32,.32,.32),GILT)
        for j,letters in enumerate(("XII","I","II","III","IV","V","VI","VII","VIII","IX","X","XI")):
            a = (1 if z<0 else -1)*j*math.tau/12
            def pos(x,y):
                t = x*(1 if z<0 else -1)
                return (12*math.sin(a)+t*math.cos(a)+y*math.sin(a),
                        125+12*math.cos(a)+y*math.cos(a)-t*math.sin(a), front)
            for k,letter in enumerate(letters):
                dx = (k-(len(letters)-1)*.5)*1.35
                if letter == "I":
                    cloud.rod(pos(dx,-1.45),pos(dx,1.45),.21,IRON,pitch=.43)
                else:
                    for s in (-1,1):
                        cloud.rod(pos(dx+.56*s,1.45),pos(dx-.56*s*(letter=="X"),-1.45),.17,IRON,pitch=.43)
        hand = 1.18*front
        cloud.rod((0, 123, hand), (0, 139, hand), .39, IRON, pitch=.6)
        cloud.rod((0, 125, hand), (-5 if z<0 else 5, 133.67, hand), .55, IRON, pitch=.6)
        cloud.dot((0,125,hand*1.08),(.73,.73,.33),BRASS)
    cloud.tube((0, 147, 0), (0, 177, 0), 1.45, GILT, optics.GOLD)


def fanlight(cloud):
    def opening(x):
        return math.sqrt(max(0, 1-(x/218)**2))
    panes.panel(cloud, -218, 0, opening)
    for lift, spread in ((60,63),(127,49)):
        for offset,radius,dye in ((0,1.63,IRON),(-1,.42,GILT),(1,.71,BRASS)):
            for depth in (-1.35,1.35):
                curve(cloud,[(x,lift+spread*opening(x)+offset,depth)
                             for x in range(-218,219,2)],radius,dye)
    for x in (-109,109):
        lo, hi = 60+63*opening(x), 127+49*opening(x)
        cloud.tube((x,lo,0),(x,hi,0),1.14,BRASS,optics.GOLD,sides=9)
        for z in (-1.4,1.4):
            for dx in (-.4,.68):
                cloud.rod((x+dx,lo,z),(x+dx,hi,z),.18,GILT,pitch=1.75)


def staircase_panel(c, side, z):
    """Bolection frame, silk panel and gilt acanthus around a gas sconce."""
    def pos(u, h, relief=0):
        return side*(220-relief), h, z+u
    face = (-side,0,0)
    for inset, width, color in [(0,1.3,(57,29,25)), (1.3,.64,BRASS), (3.1,.28,GILT)]:
        w, bottom, top = 36-inset, 46+inset, 108-inset
        curve(c, [pos(u,h,inset*.22) for u,h in (
            (-w+5,bottom),(w-5,bottom),(w,bottom+5),(w,top-5),(w-5,top),
            (-w+5,top),(-w,top-5),(-w,bottom+5),(-w+5,bottom)
        )], width, color, optics.GOLD if inset else optics.WALNUT, face)
    for sign in (-1,1):
        # The two fronds curl back around the candle, with raised veins.
        curve(c, [pos(sign*7,57), pos(sign*25,57), pos(sign*25,79),
                  pos(sign*29,86), pos(sign*29,96)], .32, BRASS, optics.GOLD, face)
        scroll = []
        for i in range(32):
            t = i/31
            a, r = .78+6.45*t, 12-10*t
            scroll.append(pos(sign*(16+r*math.cos(a)),70+r*math.sin(a),.58))
        curve(c, scroll, .52, GILT, optics.GOLD, face)
        for i in range(5):
            u = sign*(4+i*3.8)
            curve(c, [pos(u,54), pos(u+sign*1.8,56), pos(u,58),
                      pos(u-sign*1.8,56), pos(u,54)], .27, BRASS, optics.GOLD, face)
    c.dot(pos(0,59,.9), (1.1,6.25,2.8), GILT, material=optics.GOLD, normal=face)
    c.dot(pos(0,59,1.8), (.52,3.8,1.6), (25,67,62), material=optics.ENAMEL, normal=face)
    # Continuous turned handrail, with two brackets and a dark reveal below.
    c.rod(pos(-48,32,1),pos(48,32,1),1.14,(55,25,19),optics.WALNUT,face)
    c.tube(pos(-48,34,7),pos(48,34,7),1.64,BRASS,optics.GOLD,15)
    for u in (-29,29):
        for r,w,dye in ((3.6,.61,IRON),(3.3,.35,GILT),(2.4,.23,BRASS)):
            curve(c,[pos(u+r*math.cos(j*math.pi/10),23+r*math.sin(j*math.pi/10),1.65)
                     for j in range(21)],w,dye,optics.GOLD,face)
        curve(c,[pos(u,24),pos(u,25,3),pos(u,27,6),pos(u,32,7)],.79,BRASS,optics.GOLD)
        curve(c,[pos(u,31,6),pos(u,29,4),pos(u,26,1)],.35,GILT,optics.GOLD)
        c.dot(pos(u,23,2),(.72,1.54,1.54),IRON,material=optics.IRON,normal=face)
        c.dot(pos(u,23,2.47),(.46,.87,.87),GILT,material=optics.GOLD,normal=face)


def coffered_barrel(c,north):
    """The two galleries share a sprung vault. Lay each shingle tangent
    to the ellipse, with its thin axis along the inward normal.
    """
    sign = -1 if north else 1
    trim,edge = (BRASS,GILT) if north else (IRON,PEWTER)
    metal = optics.GOLD if north else optics.SILVER
    base = (86,46,36) if north else (15,47,64)
    enamel = (110,42,36) if north else (20,99,106)
    fields = 10
    angle = math.pi/fields
    def pos(u,z,h=0):
        a = u*angle
        return (220*math.sin(a),128+51*math.cos(a)-h,sign*z)
    for i in range(-fields//2,fields//2):
        for j in range(14):
            u = i+(j+.5)/14
            a = u*angle
            dx,dy = 220*math.cos(a),-51*math.sin(a)
            length = math.hypot(dx,dy)
            quat = (0,0,math.sin(.5*math.atan2(dy,dx)))
            normal = (dy/length,-dx/length,0)
            for k in range(96):
                # Alternate the heartwood direction across each bay.
                rib = min(j,13-j,k%16,15-k%16)
                grain = .93+.09*math.cos(j+.64*math.sin(.55*k+1.25*u))
                tint = (trim if rib == 1 else base if rib == 0 else
                        blend(base,enamel,.22 if (i+k//16)%2 else .64))
                c.dot(pos(u,k*6+3),(length*angle*.72/14,.17,4.24),
                      shade(tint,grain),.55 if rib == 1 else .08,quat,metal if rib == 1 else optics.WALNUT,normal)
        for inset,color,width in ((0,trim,1.55),(-.028,edge,.33),(.028,edge,.33)):
            h = 1.8 if inset else .95
            c.rod(pos(i+inset,0,h),pos(i+inset,576,h),width,color,metal,pitch=4)
        for bay in range(6):
            mid = bay*96+48
            # Eight leaves in a brass bezel. Keep each petal on the curve
            # even where the roof turns down sharply into the cornice.
            def point(a,r):
                return pos(i+.5+.25*r*math.cos(a),mid+19*r*math.sin(a),2.34)
            for r,w,dye in ((1.22,.49,trim),(1.12,.21,edge),(.34,.41,edge)):
                curve(c,[point(j*math.tau/32,r) for j in range(33)],w,dye,metal)
            for j in range(8):
                a = j*math.pi/4
                peak = point(a,.77 if j%2 else 1.05)
                curve(c,[point(a,.33),point(a-.21,.64),peak,
                         point(a+.21,.64),point(a,.33)],.56 if j%2 else .81,
                      edge if j%2 else trim,metal)
                c.dot(peak,(.5,.5,.5),CREAM if north else GLASS,material=metal)
            c.dot(pos(i+.5,mid,2.92),(2.8,.67,2.8),edge,material=metal)
            c.dot(pos(i+.5,mid,3.6),(1.45,.79,1.45),enamel,material=optics.ENAMEL)


def openwork(c,x,z):
    # A baluster is mortised into the rail in front of each pair of
    # scrolls. The large vessel remains visible through the ironwork.
    face = (1 if x<0 else -1,0,0)
    def at(u,h,relief=0):
        return (x+face[0]*relief,h,z+u)
    # Follow the tread line below the open scrolls. The plinth closes
    # the narrow gap between the flat rail and the descending steps.
    for d in range(0,96,32):
        h = floor_height(z+d+16)
        c.tile(at(d,h), (0,0,32), (0,10-h,0), 2.4, (27,60,69), optics.IRON,face,alpha=.08)
        c.rod(at(d,h+3,1),at(d+32,h+3,1),.8, PEWTER,optics.SILVER,face)
        for u in (d+4,d+28):
            c.rod(at(u,h+2,1),at(u,9,1),.74,IRON,optics.IRON,face)
        if h < -12:
            y = (10+h)/2
            for dh,du in ((9,8),(7,6)):
                curve(c,[at(d+16+a,y+b,1.8) for a,b in
                         ((0,dh),(du,0),(0,-dh),(-du,0),(0,dh))],
                      .45,GILT if dh == 9 else PEWTER,optics.SILVER,face)
            c.dot(at(d+16,y,2),(.65,2.55,2.55),GLASS,material=optics.ENAMEL,normal=face)
    for h in (10,36,116):
        c.tube(at(0,h),at(96,h),1.25,PEWTER,optics.SILVER,8)
        c.rod(at(0,h-2),at(96,h-2),.62,IRON,optics.IRON,face)
        c.rod(at(0,h+1.67),at(96,h+1.67),.32,GILT,optics.GOLD,face)
    for j in range(4):
        u = 12+24*j
        for sign in (-1,1):
            points = []
            for k in range(21):
                t = k/20
                angle,r = 1.15+t*6.8,11.4-10*t
                du = 4.92+.57*r*math.cos(angle)
                points.append(at(u+sign*du,22.7+r*math.sin(angle)))
            curve(c,[at(u,11),at(u+sign*7,15),at(u+sign*10,24),*points],.67,IRON,optics.IRON,face)
            curve(c,[(a+face[0]*.46,b+.42,d) for a,b,d in points],.28,PEWTER,optics.SILVER,face)
            c.dot(points[-1],(1.1,.76,.76),GILT,material=optics.GOLD)
        for offset in (0,12):
            c.rod(at(u-offset,11),at(u-offset,36),.68,IRON,optics.IRON,face)
        curve(c,[at(u,29,1),at(u-3,23,1),at(u,17,1),at(u+3,23,1),
                 at(u,29,1)],.64,PEWTER,optics.SILVER,face)
        c.dot(at(u,23,1.5),(.91,2.9,1.44),GLASS,material=optics.ENAMEL,normal=face)
        c.dot(at(u,25,2.4),(.29,.6,.45),CREAM,material=optics.LIGHT)


def hanger(c, x, h, z, moonlit):
    """Cut steel chain with alternating links and a fluted mounting plate."""
    hue = PEWTER if moonlit else BRASS
    kind = optics.SILVER if moonlit else optics.GOLD
    top, bottom = 119, h+12
    c.tube((x,top,z),(x,132,z),.95,hue,kind,8)
    for y, radius in ((120,2.4),(123,4),(127,6),(129,8)):
        c.dot((x,y,z),(radius,.86,radius),hue,material=kind)
        circlet(c,x,y-.8,z,radius,radius,.36,GILT,kind,count=14)
    n = max(1,round((top-bottom)/4.2))
    for k in range(n):
        t = bottom+(k+.5)*(top-bottom)/n
        axis = (k%2)*math.pi/2+math.pi/6
        def link(a):
            return (x+1.19*math.cos(axis)*math.cos(a),t+2.83*math.sin(a),
                    z+1.19*math.sin(axis)*math.cos(a))
        curve(c,[link(j*math.tau/10) for j in range(11)],.29,hue,kind)


def stair_cloud(seed):
    cloud = Cloud(seed, "stairwell")
    # Lights on both sides of the arch illuminate the common crest.
    for x,h,z in stairwell.lamps():
        color = optics.COOL if z > 0 else optics.WARM
        cloud.lights.append((x,h,z,*color,175))
    return cloud


def warm_landing():
    c = stair_cloud(1878)
    stair(c, True)
    # Timber panels, incised brass bands and ruby glass panels lead up to the clock.
    for side in (-1, 1):
        x = side*223
        for bay in range(6):
            z = -96*(bay+1)
            def walnut(x, y, s):
                grain = .85 + .15*math.sin(s*.22 + 1.6*math.sin(y*.075))
                return shade(CEDAR, grain * (1.22 if 56 < y < 122 else .8))
            c.tile((x,-40,z), (0,0,96), (0,207,0), 5, walnut, optics.WALNUT,alpha=.073)
            c.tile((x-side*1.7,46,z+12), (0,0,72), (0,63,0), 2.5,
                   lambda x,y,s: blend((77,27,35),(164,70,51), .48+.32*math.cos((y-s)*.17)), optics.VELVET,alpha=.085)
            for h in (8, 34, 43, 112, 125, 151):
                c.rod((x-side*4,h,z), (x-side*4,h,z+96), .74, GILT if h in (43,112) else BRASS)
                c.rod((x-side*4.5,h+.77,z), (x-side*4.5,h+.77,z+96), .25, BRASS)
            for dz in (11, 85):
                c.rod((x-side*3, 43, z+dz), (x-side*3, 112, z+dz), .76, BRASS)
            staircase_panel(c, side, z+48)
    for x,h,z in stairwell.side_lamps():
        if z < 0:
            hanger(c,x,h,z,False)
            hurricane(c,x,h,z)
    for z in range(0, -577, -96):
        ribs(c, z, True)
    coffered_barrel(c,True)
    for z, cluster in stairwell.chandeliers():
        chandelier(c,z,cluster)
    fanlight(c)
    clock(c)
    c.write("gilt-stair")


def moon_landing():
    c = stair_cloud(1891)
    stair(c, False)
    coffered_barrel(c,False)
    # The open ironwork lets a passenger see the approaching packet through the windows.
    for z in range(0, 577, 96):
        if z:  # A single frame supports the glass at the common crest.
            ribs(c, z, False)
        for side in (-1, 1):
            x = side*220
            if z == 576:
                continue
            openwork(c,x,z)
    for x,h,z in stairwell.side_lamps():
        if z > 0:
            hanger(c,x,h,z,True)
            hurricane(c,x,h,z,True)
    c.write("moon-deck")
    # One rigid hull in the depth sort, free to rock independently of the pier.
    ship = Cloud(1903, "packet")
    nightboat.packet(ship)
    dc, harmonics = ship.write("belle")
    nightboat.reflection(ship, dc, harmonics)


if __name__ == "__main__":
    warm_landing()
    moon_landing()
