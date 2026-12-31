"""Miniatures for the Midnight Revue in the packet's coordinate system.

One bitmap unit of the original instrument equals one map unit in these
sets. Positive relief projects toward the audience. Keep the first model
in the frame of the stage and every moving part about its pivot.
"""

import math
import sys
from math import cos, sin, pi, tau

import optics as mat
from carve import Cloud, GILT, CREAM, BRASS, CEDAR, JADE, PEWTER, shade, blend

sys.path.insert(0, str(mat.HERE.parent))
from build_map import write_wad

# Centres of the instruments in MAP01. A small piece of scenery still
# samples its room's Retina field and has its own local footlights.
ORIGINS = {
    "music": (-2080, 928),
    "lights": (1832, 832),
    "engine": (0, -2480),
    "river": (0, 3172),
    "finale": (1184, 3104),
}
BRONZE = (96, 53, 21)
OXBLOOD = (97, 15, 32)
BERRY = (175, 29, 57)
PITCH = (17, 12, 26)
NIGHT = (13, 28, 41)
JADE_GLASS = (101, 246, 180)
AMBER = (255, 182, 63)
FRONT = (0, 0, -1)


class Model(Cloud):
    position_bits = 16

    def __init__(self, stage, pivot=None):
        self.u, self.v = (0, 0) if pivot else (160, 54)
        x, y = pivot or (160, 54)
        self.base_height = 114 - y
        east, north = ORIGINS[stage]
        super().__init__(1878, "promenade", (east + x - 160, north))
        warm = stage in ("music", "engine")
        for side in (-1, 1):
            self.lights.append(
                (
                    east + 113 * side,
                    84,
                    north - 60,
                    *((1.13, 0.70, 0.32) if warm else (0.24, 0.56, 0.79)),
                    167,
                )
            )
        self.lights.append((east - 12, 110, north - 94, 0.66, 0.68, 0.72, 218))

    def lamp(self, x, y, d, rgb, radius):
        self.lights.append(
            (
                self.origin[0] + x - self.u,
                self.base_height + self.v - y,
                self.origin[1] - d,
                *rgb,
                radius,
            )
        )

    def mark(
        self, x, y, d, rx, ry, color, material=mat.STAIN, angle=0.0, alpha=0.98, normal=FRONT, rz=0.075
    ):
        turn = -math.remainder(angle, pi) * 0.5
        self.dot(
            (self.origin[0] + x - self.u, self.base_height + self.v - y, self.origin[1] - d),
            (rx, ry, rz),
            color,
            alpha,
            (0, 0, sin(turn)),
            material,
            normal,
        )

    def line(self, a, b, d, width, color, material=mat.GOLD, alpha=0.98):
        dx, dy = b[0] - a[0], b[1] - a[1]
        length = math.hypot(dx, dy)
        if length < 0.001:
            return
        n = max(1, math.ceil(length / min(0.85, 2.5 * width)))
        angle = math.atan2(dy, dx)
        axis = max(width * 0.68, 1.05 * length / n)
        for i in range(n):
            t = (i + 0.5) / n
            self.mark(a[0] + t * dx, a[1] + t * dy, d, axis, width, color, material, angle, alpha)

    def path(self, points, *args):
        for a, b in zip(points, points[1:]):
            self.line(a, b, *args)

    def oval(self, x, y, d, rx, ry, width, color, material=mat.GOLD, start=0, end=tau):
        n = max(10, math.ceil(max(rx, ry) * abs(end - start) / max(0.5, min(1.8, 4.5 * width))))
        self.path(
            [
                (x + rx * cos(a), y + ry * sin(a))
                for a in (start + (end - start) * k / n for k in range(n + 1))
            ],
            d,
            width,
            color,
            material,
        )

    def panel(self, x, y, w, h, d, color, material=mat.STAIN, pitch=1.04):
        nx, ny = math.ceil(w / pitch), math.ceil(h / pitch)
        dx, dy = w / nx, h / ny
        for j in range(ny):
            for i in range(nx):
                u, v = x + (i + 0.5) * dx, y + (j + 0.5) * dy
                dye = color(u, v) if callable(color) else color
                self.mark(u, v, d, 0.89 * dx, 0.89 * dy, dye, material)

    def boss(self, x, y, d, r, color=BRASS, material=mat.GOLD, pitch=0.44):
        """Cabochon with an actual convex face and rotating surface normals."""
        n = max(2, math.ceil(r / pitch))
        s = r / n
        for j in range(-n, n):
            for i in range(-n, n):
                u, v = (i + 0.5) / n, (j + 0.5) / n
                z = 1 - u * u - v * v
                if z < 0:
                    continue
                z = math.sqrt(z)
                self.mark(
                    x + u * r,
                    y + v * r,
                    d + z * 0.39 * r,
                    s * 0.83,
                    s * 0.83,
                    shade(color, 0.67 + 0.31 * z - 0.14 * v),
                    material,
                    normal=(u, -v, -z),
                    rz=s * 0.42,
                )

    def glitter(self, x, y, d, r, tint=AMBER):
        self.mark(x, y, d, r * 2.7, r * 2.7, tint, mat.LIGHT, alpha=0.12)
        self.mark(x, y, d + 0.01, r * 0.63, r * 0.63, tint, mat.LIGHT)
        for angle in [0, pi / 2]:
            self.mark(x, y, d + 0.02, r * 1.59, r * 0.13, CREAM, mat.LIGHT, angle, 0.9)
        self.mark(x, y, d + 0.03, r * 0.32, r * 0.32, (255, 251, 211), mat.LIGHT)

    def rail(self, x, y, w, h, d, color=CEDAR):
        self.panel(x, y, w, h, d, color, mat.WALNUT, 0.78)
        for height, ink, metal in [
            (0, BRASS, mat.GOLD),
            (0.58, CREAM, mat.LEAD),
            (h - 1.1, BRONZE, mat.GOLD),
            (h - 0.3, PITCH, mat.LACQUER),
        ]:
            self.line((x, y + height), (x + w, y + height), d + 0.51, 0.20, ink, metal)

    def pipe(self, x, top, bottom, d, r, metal=PEWTER):
        """Draw parallel flutes around the near half of a cylinder."""
        n = math.ceil((bottom - top) / 0.75)
        div = max(11, math.ceil(r * 5))
        for i in range(div):
            t = pi * ((i + 0.5) / div - 0.5)
            u, f = sin(t), cos(t)
            axis = max(0.105, r * pi / div * 0.9 * f)
            color = shade(metal, 0.5 + 0.36 * f + 0.24 * cos(7 * t + 2))
            for j in range(n):
                self.mark(
                    x + r * u,
                    top + (j + 0.5) * (bottom - top) / n,
                    d + r * f,
                    axis,
                    0.71,
                    color,
                    mat.SILVER if metal == PEWTER else mat.GOLD,
                    normal=(u, 0, -f),
                )

    def flower(self, x, y, d, r, color=CREAM, count=8):
        for j in range(count):
            t = tau * j / count
            self.mark(
                x + 0.58 * r * cos(t), y + 0.58 * r * sin(t), d, 0.33 * r, 0.115 * r, color, mat.LINEN, t
            )
            self.mark(
                x + 0.48 * r * cos(t),
                y + 0.48 * r * sin(t),
                d + 0.07,
                0.24 * r,
                0.037 * r,
                shade(color, 0.60),
                mat.LEAD,
                t,
            )
        self.boss(x, y, d + 0.48, r * 0.24, GILT, pitch=0.32)


def organ_key(lit):
    c = Model("music", (160, 89))
    c.lamp(1, -21, 31, (1.45, 1.10, 0.74), 102)
    tint = (253, 169, 48) if lit else (233, 212, 163)
    c.panel(-40, -11, 80, 25, 0, (140, 86, 36), mat.LACQUER, 0.63)
    c.panel(-40, -11, 80, 21, 1, lambda x, y: shade(tint, 0.98 - 0.11 * (y / 11) ** 2), mat.STAIN, 0.48)
    for q in range(11):
        a = q * pi / 22
        for i in range(112):
            c.mark(
                (i - 55.5) * 0.7,
                9 + 1.7 * sin(a),
                -0.45 + 1.7 * cos(a),
                0.58,
                0.205,
                BRASS,
                mat.GOLD,
                normal=(0, -sin(a), -cos(a)),
            )
    for h, color in [(-10, CREAM), (9, BRONZE), (11, BRASS), (13, BRONZE)]:
        c.line((-39, h), (39, h), 1.34, 0.26, color, mat.LEAD)
    for side in [-1, 1]:
        x = side * 32
        c.path([(x - 2, 0), (x, -3), (x + 2, 0), (x, 3), (x - 2, 0)], 1.5, 0.3, BRONZE, mat.LEAD)
        if lit:
            c.glitter(x, 0, 2, 2)
    return c


def orpheum():
    c = Model("music")
    c.panel(-10, -6, 340, 120, -22, OXBLOOD, mat.VELVET)
    # Reflected gaslight breaks up the folded velvet in both wings.
    for side in (-1, 1):
        for row in range(95):
            y = row * 0.86
            extent = 21 + 0.011 * (y - 53) ** 2 + 0.0018 * max(0, 32 - y) ** 3
            for i in range(math.ceil(extent)):
                u = i / extent
                wave = sin(19.6 * u + row * 0.012)
                mx = i if side == -1 else 320 - i
                c.mark(
                    mx,
                    y,
                    4 + wave,
                    1.04,
                    0.93,
                    shade(BERRY, 0.45 + 0.24 * wave + 0.22 * u),
                    mat.VELVET,
                    normal=(side * math.cos(19.6 * u + row * 0.012), 0, -0.65),
                )
            x = extent if side < 0 else 320 - extent
            c.mark(x, y, 5.3, 0.66, 0.89, BRASS, mat.GOLD)
            c.mark(x + side * 2, y, 5.4, 0.20, 0.91, CREAM, mat.LEAD)
        for r in range(4):
            c.line(
                (160 + 160 * side, 53 + r), (160 + 137 * side, 49 + r), 6, 0.46, GILT if r % 2 else BRASS
            )
        c.flower(160 + 138 * side, 50, 6.8, 5.5, GILT)
        # A vine rises between the corner posts and the two outside ranks.
        for t in range(13):
            v = 65 - 3 * t
            x = 160 + side * (113 + 10 * sin(t * 0.33))
            c.line((x, v), (160 + side * (113 + 10 * sin((t + 1) * 0.33)), v - 3), -1, 0.31, GILT)
            a = 0.49 if t % 2 else 2.64
            c.mark(x + 4 * cos(a), v - 4 * sin(a), -0.5, 3, 1.16, JADE, mat.ENAMEL, -a)
            c.flower(x, v, 1, 2.3, CREAM if t % 3 == 0 else GILT, 6)
    # Three banks of speaking pipes under scalloped bronze canopies.
    for k in (-1, 0, 1):
        cx = 160 + k * 82
        y = 6 + 9 * abs(k)
        c.lamp(cx, 26, 29, (1.28, 0.83, 0.32), 76)
        c.panel(cx - 39, y + 18, 78, 68 - y, -16, PITCH, mat.LACQUER)
        for i in range(-6, 7):
            x = cx + i * 5.48
            top = y + 3 + 0.48 * i * i
            c.pipe(x, top, 71, -12, 2.48, PEWTER if i % 3 else GILT)
            c.line((x - 2.1, top), (x + 2.1, top), -9, 0.6, GILT)
            h = 48 + 0.34 * i * i + 2 * abs(k)
            c.mark(x, h, -9, 1.68, 0.74, PITCH, mat.LACQUER)
            c.line((x - 1.48, h + 1), (x + 1.48, h + 1), -8.6, 0.2, BRASS)
        for w in (-1, 1):
            x = cx + 39 * w
            c.pipe(x, y + 14, 74, -6, 3.55, BRASS)
            for h in (y + 13, y + 16, 63, 68):
                c.rail(x - 4.7, h, 9.4, 2, -1, GILT)
            c.flower(x, y + 10, 3, 7, GILT)
        for i in range(5):
            c.oval(
                cx,
                y + 24,
                -4 + i * 0.42,
                34 + i,
                18 + i,
                1.07,
                [PITCH, BRONZE, GILT, BRASS, CREAM][i],
                mat.GOLD if i < 4 else mat.LEAD,
                pi,
                tau,
            )
        for i in range(-6, 7):
            c.boss(cx + 37 * sin(0.2 * i), y + 24 - 21 * cos(0.2 * i), -0.9, 0.77, GILT)
        c.rail(cx - 38, 62, 76, 7, -4, OXBLOOD)
        c.boss(cx, 62, 0, 8, BRASS)
        c.boss(cx, 62, 3.3, 6.55, JADE, mat.ENAMEL)
        c.flower(cx, 62, 6.3, 4.38, GILT)
    c.rail(-4, 70, 328, 42, 3, OXBLOOD)
    c.panel(19, 75, 282, 31, 4, PITCH, mat.LACQUER, 0.95)
    for x in (13, 307):
        c.flower(x, 89, 5.4, 7.6, GILT)
    light = Model("music", (160, 62))
    light.boss(0, 0, 0, 5.6, AMBER)
    light.glitter(0, 0, 2.7, 5.3)
    for j in range(8):
        a = tau * j / 8
        light.glitter(8.5 * sin(a), 8.5 * cos(a), 3, 0.92)
    return {"STAGE": c, "IVORY": organ_key(False), "PRESSED": organ_key(True), "CHIME": light}


def steam():
    c = Model("engine")
    c.panel(-8, -6, 336, 122, -17, (34, 35, 44), mat.IRON)
    # Raised copper pipes behind two riveted signal housings.
    for side in (-1, 1):
        x = 160 + 117 * side
        for i in range(-3, 4):
            y = x + 12 * i
            c.pipe(y, -6, 117, -12, 4.2, (141, 60, 27))
            for h in (8 + i * 3, 82 - i * 6):
                c.rail(y - 5, h, 10, 4, -7, BRONZE)
        c.lamp(x, 40, 31, (1.66, 0.65, 0.14), 70)
        c.boss(x, 52, -5, 30, BRONZE, pitch=0.8)
        for r, color in [(29, BRASS), (27, BRONZE), (26, GILT), (19, PITCH), (17, GILT)]:
            c.oval(x, 52, 6, r, r, 0.54, color)
        for i in range(12):
            a = tau * i / 12
            c.boss(x + 22.6 * cos(a), 52 + 22.6 * sin(a), 7, 1.79, PEWTER, mat.SILVER)
        c.boss(x, 52, 6, 16, BERRY, mat.ENAMEL)
        c.boss(x, 52, 11, 12, (65, 19, 15), mat.LACQUER)
        c.mark(x - 3.3, 46, 17, 5, 0.81, (237, 166, 104), mat.STAIN, -0.21)
    # The dial, needle and green sectors share the same mechanical pivot
    # 34 units below the window. Angles match leverPosition in revue-art.
    c.lamp(160, 6, 50, (0.49, 0.90, 0.86), 180)
    for y in range(4, 111):
        r2 = 138**2 - (142 - y) ** 2
        if r2 <= 0:
            continue
        reach = math.sqrt(r2)
        for k in range(-math.floor(reach), math.ceil(reach)):
            r = math.hypot(k, 142 - y)
            c.mark(
                160 + k,
                y,
                -5,
                0.85,
                0.91,
                shade((21, 51, 56), 1.28 - 0.47 * (r / 135) ** 3),
                mat.LACQUER,
            )
    for i, (r, size, ink) in enumerate(
        [
            (137, 2, BRONZE),
            (134, 1.45, BRASS),
            (132, 0.45, CREAM),
            (130, 1.1, BRONZE),
            (128, 0.45, GILT),
            (125, 0.37, BRASS),
            (121, 0.28, PEWTER),
            (102, 0.36, GILT),
            (99, 0.56, BRONZE),
            (78, 0.41, BRASS),
            (49, 0.33, BRONZE),
            (47, 0.29, GILT),
        ]
    ):
        c.oval(160, 142, 0.15 * i, r, r, size, ink, mat.GOLD, pi * 1.08, pi * 1.92)
    for j in range(101):
        a = pi * (1.18 + 0.64 * j / 100)
        u, v = cos(a), sin(a)
        r = 118 if j % 5 == 0 else 112 if j % 2 == 0 else 108
        c.line(
            (160 + u * 103, 142 + v * 103),
            (160 + u * r, 142 + v * r),
            2,
            0.59 if j % 5 == 0 else 0.32,
            GILT if j % 5 == 0 else PEWTER,
            mat.LEAD,
        )
        if j % 10 == 0:
            c.boss(160 + u * 93, 142 + v * 93, 1.9, 1.85, GILT)
            c.line((160 + u * 85, 142 + v * 85), (160 + u * 88, 142 + v * 88), 2, 0.4, CREAM)
    for side in (-1, 1):
        for i in range(4):
            x = 160 + side * (31 + i * 4)
            c.line((x, 79 + i * 0.6), (x + side * 8, 79 + i * 0.6), 2, 0.47, BRASS)
            c.line((x, 90 + i * 0.6), (x + side * 8, 90 + i * 0.6), 2, 0.47, BRASS)
    band = Model("engine", (160, 142))
    for i in range(123):
        a = 0.64 * pi * 0.15 * (i - 61) / 61
        for j in range(17):
            r = 102 + j
            color = JADE_GLASS if i % 8 < 3 or j in (0, 16) else (20, 136, 111)
            band.mark(sin(a) * r, -cos(a) * r, 0.08 * j, 0.43, 0.87, color, mat.STAIN, a)
    lever = Model("engine", (160, 142))
    for i in range(1, 9):
        m = i / 8
        lever.line(
            (m * 5 - 2.5, -31),
            (m * 1.9 - 0.95, -112),
            1,
            m * 0.19 + 0.57,
            GILT if i in (1, 8) else BERRY,
            mat.GOLD if i in (1, 8) else mat.ENAMEL,
        )
    lever.path([(-4, -110), (0, -122), (4, -110), (0, -106), (-4, -110)], 3, 0.64, CREAM)
    lever.boss(0, -112, 3.1, 3.3, AMBER)
    lever.glitter(0, -113, 5, 2.88)
    awake = Model("engine", (43, 52))
    awake.boss(0, 0, 0, 13, JADE_GLASS, mat.STAIN)
    awake.glitter(0, 0, 5.5, 6, JADE_GLASS)
    return {"STAGE": c, "BAND": band, "LEVER": lever, "SIGNAL": awake}


def horizon(c, horizon, moon, radius):
    """A crescent, a scattering of stars and the distant floodplain."""
    x, y = moon

    def dusk(u, v):
        t = min(1, max(0, v / horizon))
        return blend(
            blend((12, 19, 50), (110, 101, 117), t * t),
            (204, 159, 122),
            0.52 * math.exp(-math.hypot(x - u, y - v) / 22),
        )

    c.panel(-14, -8, 348, horizon + 12, -44, dusk, mat.STAIN, 1.12)
    rng = c.rng
    for _ in range(210):
        u, v = rng.uniform(-8, 328), rng.uniform(-4, horizon - 4)
        size = rng.uniform(0.16, 0.52)
        if v < horizon * 0.78:
            c.glitter(u, v, -40, size, (175, 213, 244))
    c.mark(x, y, -38, 2.45 * radius, 2.45 * radius, AMBER, mat.LIGHT, alpha=0.085)
    for i in range(-math.ceil(4 * radius), math.ceil(4 * radius)):
        for j in range(-math.ceil(4 * radius), math.ceil(4 * radius)):
            u, v = (i + 0.5) * 0.25, (j + 0.5) * 0.25
            if (
                u * u + v * v < radius**2
                and (u + radius * 0.36) ** 2 + (v + 0.31 * radius) ** 2 > (0.93 * radius) ** 2
            ):
                c.mark(x + u, y + v, -36, 0.22, 0.22, (255, 234, 185), mat.LIGHT)
    for row in range(3):
        for i in range(270):
            x = i * 1.3 - 14
            height = 2 + 4 * (1 + sin(x * 0.065 + 1.35 * row)) + rng.random() * 4
            h = horizon + row * 0.76
            color = shade((34, 62, 83), 1.3 - 0.3 * row + 0.04 * rng.random())
            c.mark(x, h - 0.37 * height, -34 + row * 3, 2, 0.34 * height, color, mat.STAIN)


def cattails(c, x, y, d, hue):
    rng = c.rng
    for i in range(11):
        t = (i - 5) / 5
        tx, ty = x + 22 * t, y - (1 - 0.53 * t * t) * rng.uniform(17, 32)
        stem = shade(hue, rng.uniform(0.79, 1.38))
        for j in range(30):
            u = j / 30
            v = math.sqrt(1 - u * u)
            c.mark(
                x + (tx - x) * u * u,
                y - (y - ty) * u,
                d + 0.13 * j,
                0.32 + 1.06 * v,
                1.27,
                shade(stem, 0.68 + 0.42 * u),
                mat.LEAD,
                0.72 * t * u,
            )
        c.line((x, y), (x + 0.27 * (tx - x), y + 0.52 * (ty - y)), d + 4, 0.12, PEWTER, mat.LEAD, 0.65)
        if i in (3, 6, 8):
            c.line((tx, ty), (tx + t * 3, ty - 8), d + 4, 0.9, BRONZE, mat.VELVET)
            c.line((tx - 0.7, ty), (tx + t * 3 - 0.7, ty - 8), d + 4.1, 0.21, GILT, mat.LEAD)


def conservatory():
    c = Model("lights")
    horizon(c, 85, (257, 19), 12.5)
    c.panel(-12, 82, 344, 34, -28, NIGHT, mat.WATER)
    c.lamp(258, 13, 24, (0.31, 0.8, 1.39), 130)
    for k in range(-1, 5):
        x = 38 + 80 * k
        c.pipe(x - 40, 31, 98, -16, 1.6, JADE)
        for a, b in [(-41, -14), (39, -15)]:
            c.line((x + a, 29), (x + a, 99), b, 0.33, PEWTER, mat.LEAD)
        for r, ink in [(40, BRASS), (38, JADE), (36.2, PEWTER)]:
            c.oval(x, 35, -14, r, 28, 0.62, ink, mat.LEAD, pi, tau)
        for j in range(7):
            a = pi + (j + 1) * pi / 8
            c.line((x, 29), (x + 39 * cos(a), 34 + 26 * sin(a)), -13, 0.28, JADE, mat.LEAD)
        c.flower(x, 29, -10, 3.41, PEWTER)
    for i in range(58):
        x = c.rng.uniform(-8, 328)
        y = c.rng.uniform(58, 88)
        c.mark(x, y, -13, 6.6, 2, JADE, mat.LACQUER, angle=c.rng.random() * pi, alpha=0.46)
    for i in range(27):
        x = i * 13 - 8
        cattails(c, x, c.rng.uniform(108, 119), -8 + (i % 3) * 2, (33, 78, 59))
    for i in range(16):
        x = 4 + i * 21
        c.flower(x, 100 + 4 * sin(i * 2), 2, 4 + 1.4 * cos(i), (235, 157, 176) if i % 4 else CREAM, 6)
    # Glass wings overlap the body only near their hinges. The same lit
    # insect can cross each of the three clocked paths.
    bug = Model("lights", (160, 54))
    bug.mark(0, 1, 0, 6.5, 6.5, (60, 160, 140), mat.LIGHT, alpha=0.29)
    for h in (-2.5, 0, 2.5):
        bug.boss(0, h, 1, 1.94, PITCH, mat.LACQUER)
    for side in (-1, 1):
        bug.path([(0, -3), (side * 1.8, -5), (side * 3.8, -6)], 2, 0.21, PEWTER, mat.LEAD)
        bug.glitter(3.8 * side, -6, 2.2, 0.45)
    bug.boss(0, 2, 3, 2.08, AMBER)
    wing = Model("lights", (160, 54))
    for j in range(65):
        a = tau * j / 65
        x = 4.2 + 3.9 * cos(a)
        y = 1.85 * sin(a) - 0.37 * x
        wing.mark(x, y, 1, 0.26, 0.22, (185, 231, 220), mat.LEAD, alpha=0.93)
        if j % 3 == 0:
            wing.line((0.29, 0), (x, y), 0, 0.175, JADE_GLASS, mat.STAIN, 0.29)
    halo = Model("lights", (160, 54))
    halo.boss(0, 0, 0, 2.57, JADE_GLASS, mat.STAIN)
    halo.glitter(0, 0, 1.3, 5.16, (231, 255, 102))
    return {"STAGE": c, "BEETLE": bug, "WING": wing, "GLOW": halo}


def bayou(name, level, moon):
    c = Model(name)
    horizon(c, level, moon, 8.4 if name == "river" else 14.5)
    rng = c.rng
    # Broken bands of reflected sky narrow towards the opposite shore.
    c.panel(
        -14,
        level,
        348,
        120 - level,
        -29,
        lambda u, v: blend((59, 100, 116), (12, 31, 53), min(1, (v - level) / (113 - level))),
        mat.LEAD,
        0.99,
    )
    for i in range(4500):
        y = rng.uniform(level, 116)
        x = rng.uniform(-15, 335)
        span = (y - level) / (114 - level)
        bright = abs(x - moon[0]) < rng.uniform(2, 5 + span * 32)
        light = (245, 202, 146) if bright else blend((52, 121, 156), (127, 208, 225), rng.random() ** 2)
        c.mark(
            x,
            y,
            -28 + 9 * span,
            rng.uniform(0.48, 4.85) * (0.66 + span),
            0.19 + rng.random() * 0.23,
            light if i % 4 else NIGHT,
            mat.STAIN,
            rng.uniform(-0.08, 0.08),
            rng.uniform(0.12, 0.64),
        )
    # Cypress trunks with irregular knees and trailing Spanish moss.
    for side in (-1, 1):
        for row in range(10):
            x = 160 + side * (128 + 3.1 * row + rng.uniform(-5, 4))
            h = rng.uniform(18, 50) + row * 2
            y = level + row * (7 if name == "river" else 3.3)
            if name == "river":
                c.mark(x + side * 12, y + 9, -12, 12, 8, shade(JADE, 0.72), mat.STAIN)
            else:
                x += side * 7
            # Foreshortened foot of a bald cypress.
            ink = shade((23, 56, 62), 1.1 - 0.062 * row)
            bend = side * rng.uniform(-5, 6)
            for j in range(68):
                t = j / 67
                z = 1 - t
                radius = (0.48 + 0.08 * row) * (1 + 0.74 * z + 4 * z**14)
                c.mark(x + bend * t, y - t * h, -14, radius, 1.55, ink, mat.STAIN, alpha=0.97)
                c.mark(
                    x + bend * t - side * 0.86 * radius,
                    y - t * h,
                    -13.9,
                    0.2 * radius,
                    1.1,
                    shade(PEWTER, 0.58),
                    mat.LEAD,
                    alpha=0.5,
                )
            for j in range(22):
                t = 0.36 + 0.029 * j
                y0 = y - h * t
                dx = rng.uniform(1, 14) * (-1 if j % 2 else 1)
                c.line((x + bend * t, y0 + 5), (x + dx, y0 - 3), -12, 0.35, ink, mat.LEAD)
                for _ in range(7):
                    u = x + dx + rng.uniform(-6, 6)
                    v = y0 + rng.uniform(-9, 0)
                    c.mark(
                        u,
                        v,
                        -10,
                        rng.uniform(1.9, 4),
                        rng.uniform(1, 2.2),
                        shade(ink, rng.uniform(0.6, 1.4)),
                        mat.STAIN,
                        rng.uniform(-0.42, 0.42),
                    )
                if j % 3 == 0:
                    length = rng.uniform(6, 18)
                    for k in range(17):
                        f = k / 17
                        u = x + dx + 0.22 * sin(f * 6)
                        c.mark(
                            u,
                            y0 + f * length - 3,
                            -8,
                            0.15 + 0.2 * (1 - f),
                            0.77,
                            shade(JADE, 1.5 - f),
                            mat.LEAD,
                            alpha=0.84,
                        )
            c.mark(x, y + 1, -7, 7.5, 0.54, JADE, mat.LEAD, alpha=0.72)
            for j in range(11):
                c.mark(
                    x + rng.uniform(-6, 6),
                    y + j,
                    -17,
                    rng.uniform(1.8, 6),
                    0.57,
                    ink,
                    mat.STAIN,
                    alpha=0.64 - j * 0.04,
                )
    for j in range(86):
        x = rng.uniform(29, 291)
        if j % 7 == 0:
            c.glitter(x, level - 1, -30, 0.48)
        c.mark(x, level - 0.5, -31, 0.66, 0.4, AMBER, mat.LIGHT)
    return c


def lanterns():
    c = Model("river", (160, 67))
    for sign in (-1, 1):
        x = 21 * sign
        c.mark(x, 4, 0, 6, 1.31, NIGHT, mat.WATER)
        c.pipe(x, -10, 2, 0.1, 2.1, OXBLOOD)
        for y in (-12, -7, -2, 2):
            c.line((x - 3, y), (x + 3, y), 3, 0.75, BRASS)
        c.boss(x, -9.5, 2, 2.82, AMBER)
        c.glitter(x, -9.5, 3.8, 4.3)
        for i in range(8):
            c.mark(x + sin(i * 0.73), 4 + i * 1.3, 0, 2.26, 0.42, AMBER, mat.LIGHT, 0.1, 0.76 - i * 0.09)
    return c


def shallows():
    c = Model("river", (63, 67))
    c.lamp(5, -26, 29, (0.46, 0.91, 1.76), 88)
    for j in range(58):
        u = j - 28
        y0 = 2 - (1 - abs(u / 30) ** 3) * (7 - 1.7 * sin(j * 0.28) - 2.3 * cos(j * 0.19))
        for k in range(12):
            c.mark(
                u,
                y0 + (2 - y0) * k / 12,
                0.27 * k,
                0.98,
                0.72,
                shade((175, 122, 67), 1.08 - 0.039 * k),
                mat.PLANK,
            )
        c.mark(u, 2.3 + 0.49 * sin(j * 0.51), 4, 1.25, 0.33, PEWTER, mat.LEAD)
    for i in range(15):
        x = i * 2.81 - 20
        c.boss(x, -1.5 - 0.9 * sin(i), 4, 1.9 if i % 3 else 1.2, (139, 84, 48), mat.LEATHER)
    for k in range(12):
        c.mark(10 + k * 0.59, -7, 3, 0.41, 2 + (k % 4) * 0.69, JADE, mat.ENAMEL, 0.8 - k * 0.16)
    # Flecks of a cold sky on wet gravel by the waterline.
    for _ in range(123):
        x = c.rng.uniform(-29, 29)
        y = c.rng.uniform(0.6, 3.7)
        c.boss(x, y, 5, c.rng.uniform(0.25, 0.68), PEWTER, mat.SILVER, pitch=0.26)
    return c


def pilot():
    c = bayou("river", 24, (229, 10))
    c.lamp(16, 42, 6, (0.86, 0.66, 0.13), 114)
    for x in (12, 302):
        cattails(c, x, 111, -3, (55, 77, 46))
    launch = Model("river", (160, 93))
    # A carved bow, twin wakes, striped canopy and a brass smokestack.
    for side in (-1, 1):
        tip = (0, -15)
        for end in (8, 10, 12):
            launch.path([tip, (side * 7, -6), (side * end, 9)], -0.32, 0.75, PEWTER, mat.WATER, 0.59)
            launch.path([tip, (side * 7, -6), (side * end, 9)], -0.11, 0.22, CREAM, mat.LIGHT, 0.54)
    for i in range(46):
        y = -14 + i * 0.5
        reach = 2 + min(7, i * 0.5)
        launch.line((-reach, y), (reach, y), 0, 0.52, BRASS if i < 5 else CREAM, mat.LEAD)
        for side in (-1, 1):
            launch.mark(side * reach, y, 0.93, 0.52, 0.55, BRONZE, mat.GOLD)
    launch.panel(-6.5, -6, 13, 12, 2, (149, 23, 27), mat.ENAMEL, 0.31)
    for i in (-4, -2, 0, 2, 4):
        launch.line((i, -6), (i, 6), 2.7, 0.41, CREAM)
    launch.pipe(0, -11, -2, 2, 1.87, BRONZE)
    launch.boss(0, -11, 5, 1.77, BRASS)
    launch.glitter(0, -11, 6, 1.27)
    return {"STAGE": c, "GATE": lanterns(), "SHOAL": shallows(), "BOW": launch}


def water_glints(name):
    c = Model(name, (160, 87))
    for j in range(580):
        w = 96 if name == "finale" else 120
        x = c.rng.uniform(-w, w)
        y = c.rng.uniform(0, 25 if name == "finale" else 66)
        ink = AMBER if name == "finale" and j % 4 else (132, 202, 232)
        c.mark(
            x, y, 0, c.rng.uniform(0.8, 3.16), 0.19, ink, mat.LIGHT, 0.038, 0.13 + c.rng.random() * 0.35
        )
    # Catch the moon in the wave crests.
    c.lamp(41, -14, 42, (0.95, 1.39, 2.24), 171)
    for j in range(156):
        x = c.rng.uniform(-w, w)
        y = c.rng.uniform(1, 24)
        a = 0.2 + 0.6 * cos(1.1 * y + sin(0.14 * x))
        c.mark(x, y, 0.12, 1.46, 0.21, PEWTER, mat.SILVER, 0.05, 0.41, normal=(0, sin(a), -cos(a)))
    return c


def paddle_wash():
    """Relight a moving reflection from the four planes in Glassworks.

    The plate stores premultiplied light in sRGB. Composite nine rays
    per crest in linear light, widening their footprint with distance
    from the prow. The visible portion here is the lower three decks.
    """
    import subprocess

    plate = mat.OUT / "wake.webp"
    if not plate.is_file():
        plate = mat.HERE.parents[1] / "web" / "lantern" / "wake.webp"
    data = subprocess.check_output(["magick", plate, "-depth", "8", "rgba:-"])
    assert len(data) == 2304 * 768 * 4 * 4
    linear = [v / 3294.6 if v < 11 else ((v / 255 + 0.055) / 1.055) ** 2.4 for v in range(256)]

    def sample(x, y, step):
        light = [0.0, 0.0, 0.0]
        weight = 0.0
        for du in (-step, 0, step):
            for dv in (-step, 0, step):
                u, v = x + du, y + dv
                if u < 0 or v < 0 or u >= 2304 or v >= 768:
                    continue
                remain = 1.0
                for layer in range(4):
                    off = 4 * (u + 2304 * (v + layer * 768))
                    if not data[off + 3]:
                        continue
                    for k in range(3):
                        light[k] += remain * linear[data[off + k]]
                    remain *= 1 - data[off + 3] / 255
                    if remain < 0.005:
                        break
                weight += 1 - remain
        if weight < 0.7:
            return None
        dye = tuple(min(255, round(255 * (value / weight) ** 0.45455)) for value in light)
        return dye, weight / 9

    c = Model("finale", (160, 85))
    c.lamp(-44, -18, 56, (1.64, 0.95, 0.40), 172)
    for j in range(54):
        y = j * 0.5
        for i in range(295):
            x = (i - 147) * 0.76
            phase = 1.36 * y + 0.24 * sin(x / 7.1) + sin(x / 17 - y * 0.52)
            # A cross current displaces the narrow vertical windows.
            u = round(1152 + (x + (0.7 + 0.075 * y) * sin(phase)) / 0.096)
            v = round(32 + (y + 0.92 + (0.45 + 0.081 * y) * cos(phase)) / 0.096)
            point = sample(u, v, 3 + j // 9)
            if not point:
                continue
            dye, a = point
            gain = (0.36 + 0.56 * c.rng.random()) * (1 - y / 39)
            c.mark(
                x,
                y,
                0,
                0.9 + 0.74 * c.rng.random(),
                0.21,
                dye,
                mat.STAIN,
                0.042 * cos(phase),
                a * gain,
                normal=(0.1, 0.6 * sin(phase), -0.8),
            )
    return c


def crossing():
    c = bayou("finale", 69, (248, 21))
    c.lamp(229, 20, 21, (0.71, 1.13, 1.72), 146)
    cattails(c, 12, 109, 6, JADE)
    cattails(c, 312, 111, 7, JADE)
    return {"STAGE": c, "WAKE": water_glints("finale"), "WASH": paddle_wash()}


def build(name, make):
    out = mat.OUT / "revue"
    out.mkdir(exist_ok=True, parents=True)
    path = out / (name + ".wad")
    clouds = make()
    if name == "river":
        clouds["GLINTS"] = water_glints(name)
    write_wad(path, [(k, mat.encode(name, cloud)[0]) for k, cloud in clouds.items()])
    print(
        name, len(clouds), sum(len(c.alphas) for c in clouds.values()), path.stat().st_size, flush=True
    )


if __name__ == "__main__":
    acts = {
        "music": orpheum,
        "lights": conservatory,
        "engine": steam,
        "river": pilot,
        "finale": crossing,
    }
    for name in sys.argv[1:] or acts:
        build(name, acts[name])
