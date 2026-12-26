"""Carve the Lantern Glass landings in Doom map units and pack two degree-zero SPZ clouds."""
import gzip
import math
from pathlib import Path
import random
import struct
import subprocess

HERE = Path(__file__).resolve().parent
OUT = HERE.parents[1] / "web" / "lantern"
UNIT = 64.0
BRASS, GILT, CREAM = (156, 100, 44), (238, 185, 94), (255, 231, 178)
CEDAR, VELVET, JADE = (108, 51, 31), (128, 35, 44), (34, 91, 84)
IRON, PEWTER, GLASS = (35, 65, 70), (135, 177, 172), (98, 203, 188)


def shade(color, k):
    return tuple(max(0, min(255, round(c * k))) for c in color)


def blend(a, b, t):
    return tuple(x + (y - x) * t for x, y in zip(a, b))


class Cloud:
    def __init__(self, seed):
        self.rng = random.Random(seed)
        self.positions, self.alphas, self.colors, self.scales, self.rotations = (
            bytearray() for _ in range(5)
        )

    def dot(self, xyz, radii, color, alpha=0.98, quat=(0, 0, 0)):
        x, h, along = xyz
        for component in (x, h, -along):  # SPZ is right, up, back.
            self.positions.extend(round(component * 4096 / UNIT).to_bytes(3, "little", signed=True))
        self.alphas.append(round(alpha * 255))
        for c in color:
            self.colors.append(round(127.5 + (max(0, min(c, 255)) - 127.5) * 0.15 / 0.2820948))
        self.scales.extend(round((math.log(r / UNIT) + 10) * 16) for r in radii)
        self.rotations.extend(round((v + 1) * 127.5) for v in quat)

    def rod(self, a, b, radius, color):
        dx, dy, dz = (q - p for p, q in zip(a, b))
        length = math.hypot(dx, dy, dz)
        if not length:
            return
        # Rotate the long X axis onto the segment in right-handed render space.
        norm = math.hypot(dz, dy, length + dx)
        quat = (0, dz / norm, dy / norm) if norm > 1.e-6 else (0, 1, 0)
        count = max(1, math.ceil(length / max(8, 4 * radius)))
        for i in range(count):
            t = (i + .5) / count
            self.dot((a[0]+dx*t, a[1]+dy*t, a[2]+dz*t),
                     (length / count * .66, radius, radius), color, quat=quat)

    def tile(self, corner, across, up, step, color):
        # Sample an axis-aligned surface. Give each ellipsoid depth along its normal.
        lengths = [math.hypot(*v) for v in (across, up)]
        nx, ny = [max(1, math.ceil(n / step)) for n in lengths]
        radii = tuple(max(.85, abs(across[k]) / nx * .83, abs(up[k]) / ny * .83) for k in range(3))
        for j in range(ny):
            for i in range(nx):
                u, v = (i + .5) / nx, (j + .5) / ny
                pt = tuple(corner[k] + u * across[k] + v * up[k] for k in range(3))
                self.dot(pt, radii, color(*pt) if callable(color) else color)

    def write(self, name):
        count = len(self.alphas)
        header = struct.pack("<4sIIBBBB", b"NGSP", 2, count, 0, 12, 0, 0)
        data = b"".join((header, self.positions, self.alphas, self.colors, self.scales, self.rotations))
        encoded = gzip.compress(data, compresslevel=9, mtime=0)
        (OUT / (name + ".spz")).write_bytes(encoded)
        print(f"{name}: {count:,} splats, {len(encoded):,} bytes")


def floor_height(d, north):
    absolute_y = 3744 - d
    if absolute_y >= 3648:
        return 0
    if absolute_y >= 3456:
        i = (absolute_y - 3456) // 32
        return 8 * (i - 5) if north else 8 * (5 - i)
    return -40 if north else 0


def stair(cloud, north):
    sign = -1 if north else 1
    for d in range(0, 576, 32):
        y, z = floor_height(d+16, north), sign*d
        wood = CEDAR if north else (57, 91, 91)
        def parquet(x, h, s):
            board = math.floor((x + (int(abs(s)/32) % 2)*32) / 64)
            grain = .92 + .12*math.cos(x*.12 + s*.017) + .06*math.sin(board*13 + d)
            # Warm chandelier pools and blue window light follow the actual fixtures.
            light = .77 + .25*math.exp(-((abs(x)-110)/80)**2)
            light += .18*math.cos((abs(s)-144)*math.tau/192) if north else .16*abs(x)/224
            return shade(wood, grain * light * cloud.rng.uniform(.93, 1.05))
        cloud.tile((-224, y, z), (448, 0, 0), (0, 0, sign*32), 9, parquet)
        def damask(x, h, s):
            thread = min((x+s)%36, (x-s)%36)
            field, braid = (VELVET, (210, 134, 77)) if north else (JADE, (140, 183, 155))
            if 54 < abs(x) < 59 or thread < 2:
                return shade(braid, cloud.rng.uniform(.88, 1.05))
            return shade(field, cloud.rng.uniform(.66, 1.12))
        cloud.tile((-65, y+1.8, z), (130, 0, 0), (0, 0, sign*32), 2.5, damask)
        for x in (-69, 69):
            cloud.rod((x, y+2, z), (x, y+2, z+sign*32), 1.4, GILT if north else PEWTER)
        for x in (-195, -130, 130, 195):
            x += (int(d/32) % 2)*15
            cloud.rod((x, y+.6, z), (x, y+.6, z+sign*32), .65, (65,44,35) if north else IRON)
        if 96 <= d <= 288:
            cloud.rod((-222, y, z), (222, y, z), 1.8, BRASS if north else PEWTER)
            prev = floor_height(d-16, north)
            if prev != y:
                cloud.tile((-224, min(prev, y), z), (448, 0, 0), (0, abs(prev-y), 0), 6, wood)


def curve(cloud, pts, r, c):
    for a, b in zip(pts, pts[1:]):
        cloud.rod(a, b, r, c)


def lamp(cloud, x, h, z, moonlit):
    metal, wick = (PEWTER, (166, 255, 236)) if moonlit else (GILT, (255, 223, 142))
    cloud.dot((x, h, z), (5.4, 8, 5.4), wick)
    cloud.dot((x, h+.7, z), (11, 13, 11), wick, .17)
    cloud.dot((x, h+.7, z), (18, 20, 18), wick, .045)
    for lift, rad in ((-9, 4.5), (-7, 6), (8, 6), (10, 4)):
        cloud.dot((x, h+lift, z), (rad, 1.9, rad), metal)
    for dx, dz in ((4, 3), (-4, 3), (4, -3), (-4, -3)):
        cloud.rod((x+dx, h-7, z+dz), (x+dx, h+7, z+dz), .68, metal)


def ribs(cloud, z, north):
    metal = GILT if north else PEWTER
    fill = (128, 73, 43) if north else (72, 115, 113)
    for side in (-1, 1):
        x = side * 217
        cloud.rod((x, -39, z), (x, 137, z), 5.5, fill)
        for off in (-3.5, 3.5):
            cloud.rod((x+off, 0, z-3.5), (x+off, 128, z-3.5), 1.25, metal)
        for h, w in ((-2, 9), (8, 8), (117, 9), (129, 12)):
            cloud.dot((x, h, z), (w, 2.8, 8), metal)
        # Carved fan brackets beneath the shallow elliptical ceiling rib.
        for k in (0, 1, 2):
            points = []
            for j in range(12):
                a = j * math.pi / 22
                points.append((side*(216-(28+k*13)*math.sin(a)), 124+(17+k*7)*(1-math.cos(a)), z))
            curve(cloud, points, 1.35, metal)
    arch = [(219 * math.cos(i*math.pi/48), 127 + 50*math.sin(i*math.pi/48), z)
            for i in range(49)]
    curve(cloud, arch, 3.8, fill)
    curve(cloud, [(x,h-4,z) for x,h,z in arch], 1.1, metal)


def clock(cloud):
    # A double-sided, suspended enamel clock marks the shared threshold at eleven.
    for z in (-5, 5):
        for x in range(-21, 22, 2):
            for y in range(-21, 22, 2):
                r = math.hypot(x, y)
                if r < 21:
                    color = (241, 222, 176) if r < 18 else BRASS
                    cloud.dot((x, 125+y, z), (1.5, 1.5, .65), shade(color, 1+.08*y/21))
        for r, color in ((18.2, IRON), (20.5, GILT), (22, BRASS)):
            curve(cloud, [(r*math.sin(j*math.tau/72),125+r*math.cos(j*math.tau/72),z)
                          for j in range(73)], .85, color)
        front = z * 1.8
        for n in range(60):
            a = n * math.tau / 60
            r = 15 if n % 5 else 12.8
            cloud.rod((r*math.sin(a),125+r*math.cos(a),front),
                      (17*math.sin(a),125+17*math.cos(a),front), .6 if n%5 else 1, IRON)
        cloud.rod((0, 125, front), (0, 139, front), .9, IRON)
        cloud.rod((0, 125, front), (-6 if z<0 else 6, 134, front), 1.2, IRON)
    cloud.rod((0, 148, 0), (0, 177, 0), 1.7, GILT)


def fanlight(cloud):
    """Shape the packet's original leaded-glass triptych over the open arch."""
    glass = (HERE.parent / "pilot-glass.idx").read_bytes()
    base = gzip.decompress((OUT.parent / "doom" / "freedoom-base.gz").read_bytes())
    _, count, directory = struct.unpack_from("<4sII", base)
    palette = next(offset for offset, _, name in struct.iter_unpack("<II8s", base[directory:directory+16*count])
                   if name.rstrip(b"\0") == b"PLAYPAL")
    def opening(x):
        return math.sqrt(max(0, 1-(x/218)**2))
    for x in range(-216, 218, 2):
        bottom, top = 60+63*opening(x), 127+49*opening(x)
        for h in range(math.ceil(bottom), math.ceil(top), 2):
            i = int((x+218)/436*384)
            j = min(127, int((top-h)/(top-bottom)*128))
            index = palette + 3*glass[j*384+i]
            cloud.dot((x, h, 0), (1.55, 1.55, .8), base[index:index+3])
    for lift, spread in ((60, 63), (127, 49)):
        curve(cloud, [(x, lift+spread*opening(x), 0) for x in range(-218,219,2)], 2, GILT)
    for x in (-72, 72):
        cloud.rod((x,60+63*opening(x),0), (x,127+49*opening(x),0), 1.8, BRASS)


def warm_landing():
    c = Cloud(1878)
    stair(c, True)
    # Timber panels, incised brass bands and ruby glass panels lead up to the clock.
    for side in (-1, 1):
        x = side*223
        for bay in range(6):
            z = -96*(bay+1)
            def walnut(x, y, s):
                grain = .85 + .15*math.sin(s*.22 + 1.6*math.sin(y*.075))
                return shade(CEDAR, grain * (1.22 if 56 < y < 122 else .8))
            c.tile((x,-40,z), (0,0,96), (0,207,0), 9, walnut)
            c.tile((x-side*1.7,46,z+12), (0,0,72), (0,63,0), 5,
                   lambda x,y,s: blend((77,27,35),(164,70,51), .48+.32*math.cos((y-s)*.17)))
            for h in (8, 34, 43, 112, 125, 151):
                c.rod((x-side*4,h,z), (x-side*4,h,z+96), 1.4, GILT if h in (43,112) else BRASS)
            for dz in (11, 85):
                c.rod((x-side*3, 43, z+dz), (x-side*3, 112, z+dz), 1.6, BRASS)
            lamp(c, x-side*12, 90, z+48, False)
    for z in range(0, -577, -96):
        ribs(c, z, True)
    def coffer(x, y, z):
        coff = math.floor(x/45) + math.floor(z/40)
        return shade((113, 80, 57) if coff%2 else (139, 102, 67), .82+.14*math.cos(x*.18))
    c.tile((-225,179,-576), (450,0,0), (0,0,576), 10, coffer)
    for z in (-144, -336, -528):
        c.rod((0, 176, z), (0, 139, z), 1.5, BRASS)
        for j in range(8):
            a = math.tau*j/8
            x, s = 30*math.sin(a), z+30*math.cos(a)
            c.rod((0,136,z), (x,126,s), 1.8, BRASS)
            lamp(c, x, 135, s, False)
    fanlight(c)
    clock(c)
    c.write("gilt-stair")


def panorama(c, rgb, width, height, radius, arc, center_z, horizon, pitch, yaw=0):
    """Spend small Gaussians on edges. Quiet 2x2 areas share a single ellipse."""
    angle_step = math.radians(arc) / width
    def sample(i, j, span, color):
        a = yaw + (i + span/2 - width/2) * angle_step
        c.dot((radius*math.sin(a), horizon + (height*.54-j-span/2)*pitch,
               center_z + radius*math.cos(a)),
              (radius*angle_step*.76*span, pitch*.76*span, .75), color,
              quat=(0, -math.sin(a/2), 0))
    for j in range(0, height, 2):
        for i in range(0, width, 2):
            offsets = [3*((j+dy)*width+i+dx) for dy in (0,1) for dx in (0,1)]
            pixels = [rgb[o:o+3] for o in offsets]
            if all(max(channel)-min(channel) <= 13 for channel in zip(*pixels)):
                sample(i, j, 2, [sum(channel)/4 for channel in zip(*pixels)])
            else:
                for n, color in enumerate(pixels):
                    sample(i+n%2, j+n//2, 1, color)


def moon_landing():
    c = Cloud(1891)
    stair(c, False)
    # The open ironwork lets a passenger see the approaching packet through the windows.
    for z in range(0, 577, 96):
        ribs(c, z, False)
        for side in (-1, 1):
            x = side*220
            if z == 576:
                continue
            for h in (11, 36, 116):
                c.rod((x,h,z), (x,h,z+96), 1.65, PEWTER)
            for i in range(6):
                center = z + i*16+8
                curve(c, [(x,22+11*math.sin(j*math.tau/16),center+7*math.cos(j*math.tau/16))
                          for j in range(17)], 1.05, GLASS)
            if z % 192 == 0:
                lamp(c, side*211, 70, z+47, True)
    # Curved cyclorama far off the deck. The iron rail, mist and ripples have independent depth.
    width, height, radius = 608, 228, 1040
    rgb = subprocess.check_output(["magick", str(HERE/"river.webp"), "-resize", f"{width}x{height}!",
                                   "-depth", "8", "rgb:-"])
    panorama(c, rgb, width, height, radius, 178, 150, 69.5, 3)
    for i in range(0, width, 3):
        a = (i+.5-width/2) * math.radians(178) / width
        top = rgb[3*i:3*i+3]
        for row in range(31):
            h = 68+height*.54*3+row*32
            c.dot((radius*math.sin(a),h,150+radius*math.cos(a)), (13,26,1.4),
                  blend(top, (20,28,47), min(1, row/19)), quat=(0,-math.sin(a/2),0))
    for _ in range(850):
        x = c.rng.uniform(-960,960)
        z = c.rng.uniform(300,1100)
        if abs(x)<238 and z<655:
            continue
        c.dot((x, -26+c.rng.uniform(-.9,.9), z), (c.rng.uniform(4,20),.6,1.7),
              blend((29,67,71), (134,189,177), c.rng.random()), .67)
    c.write("moon-deck")


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    warm_landing()
    moon_landing()
