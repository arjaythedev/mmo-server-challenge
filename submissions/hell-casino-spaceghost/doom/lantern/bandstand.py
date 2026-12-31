"""Four instruments above the actual MAP01 sectors of the Midnight Revue.

All drawings here are in the player's frame at the playbill stop. Local
X points across the stage, H up and Z away from the audience. Rotate the
sample, its normal and its ellipsoid into the deck BEFORE lighting. That
lets the player see the same probe field across a turn or a walk behind.
"""

import math
import sys
from math import cos, pi, sin, tau

import optics as mat
from carve import BRASS, CEDAR, CREAM, GILT, IRON, JADE, PEWTER, Cloud, shade
from stage import BAY, fixtures, palace

sys.path.insert(0, str(mat.HERE.parent))
from build_map import write_wad

INK = (17, 12, 22)
MIDNIGHT = (14, 37, 60)
AZURE = (23, 96, 142)
TURQUOISE = (26, 167, 157)
VERDIGRIS = (9, 59, 64)
COPPER = (169, 69, 29)
IVORY = (224, 209, 160)
# Engraved in a four by six grid. Strokes separated by spaces lift the burin.
marks = {
    "0": "010516364541301001",
    "1": "052620 1040",
    "2": "05163645440040",
    "3": "061636454233 133342413000",
    "4": "4046 360242",
    "5": "4606033342413000",
    "6": "46260501103041423303",
    "7": "064510",
    "8": "13040516364544331302011030414233",
    "9": "00204145361605041343",
    "N": "00064046",
    "S": "461605041342413000",
    "E": "46060040 0323",
    "W": "0610233046",
    "P": "00063645433303",
    "I": "0646 2620 0040",
}

WINE = (125, 24, 39)
LEAF = (73, 151, 132)
SKY = (104, 226, 235)
MAIZE = (235, 162, 51)
WICK = (255, 233, 148)
CHERRY = (124, 54, 32)
BACK = (0, 0, -1)


class Fixture(Cloud):
    position_bits = 16

    def __init__(self, place, distance, height, lighting):
        east, north, self.face = place
        angle = self.face * pi / 180
        self.c, self.s = round(cos(angle)), round(sin(angle))
        self.qy, self.qw = -sin(angle / 2), cos(angle / 2)
        x, z = east + self.s * distance, north + self.c * distance
        self.base_height = height
        super().__init__(1879, "promenade", (x, z))
        self.lights = [
            light
            for light in lighting
            if abs(light[0] - x) < light[6] + 48 and abs(light[2] - z) < light[6] + 48
        ]
        self.lamp((-34, 88, -63), (1.69, 1.04, 0.51), 143)
        self.lamp((39, 56, 35), (0.64, 0.97, 1.48), 134)

    def direction(self, q):
        x, h, z = q
        return (x * self.c + z * self.s, h, z * self.c - x * self.s)

    def world(self, q):
        dx, h, dz = self.direction(q)
        return (self.origin[0] + dx, self.base_height + h, self.origin[1] + dz)

    def lamp(self, q, tint, reach):
        self.lights.append((*self.world(q), *tint, reach))

    def dot(self, xyz, radii, color, alpha=0.98, quat=(0, 0, 0), material=None, normal=None):
        i, j, k = quat
        w = math.sqrt(max(0, 1 - i * i - j * j - k * k))
        a, b = self.qy, self.qw
        sign = 1 if b * w >= a * j else -1
        q = (sign * (b * i + a * k), sign * (b * j + a * w), sign * (b * k - a * i))
        super().dot(self.world(xyz), radii, color, alpha, q, material, self.direction(normal or BACK))

    def rod(self, a, b, radius, color, material=None, normal=None, alpha=0.98, *, pitch=None):
        super().rod(
            a, b, radius, color, material, normal, alpha, pitch=pitch or max(0.36, min(0.76, radius * 4))
        )

    def path(self, pts, r, ink, material=mat.GOLD, normal=BACK):
        for a, b in zip(pts, pts[1:]):
            self.rod(a, b, r, ink, material, normal)

    def loop(self, x, h, z, r, w, ink, material=mat.GOLD, flat=False):
        steps = max(26, math.ceil(tau * r / 0.84))
        pts = []
        for n in range(steps + 1):
            u, v = r * cos(tau * n / steps), r * sin(tau * n / steps)
            pts.append((x + u, h, z + v) if flat else (x + u, h + v, z))
        self.path(pts, w, ink, material, (0, 1, 0) if flat else BACK)

    def gem(self, pt, axes, dye, finish=mat.ENAMEL, step=0.32, alpha=0.98):
        x, h, z = pt
        u, v, w = axes
        rows = max(6, math.ceil(pi * v / step))
        for j in range(rows):
            t = pi * ((j + 0.5) / rows - 0.5)
            columns = max(7, math.ceil(tau * max(u, w) * cos(t) / step))
            for i in range(columns):
                a = tau * i / columns
                nx, nh, nz = sin(a) * cos(t), sin(t), cos(a) * cos(t)
                normal = (nx / u, nh / v, nz / w)
                size = math.hypot(*normal)
                normal = tuple(d / size for d in normal)
                self.dot(
                    (x + nx * u, h + nh * v, z + nz * w),
                    (step * 0.67,) * 3,
                    shade(
                        dye,
                        0.78
                        + 0.19 * nh
                        - 0.11 * nx
                        - 0.07 * nz
                        + 0.18 * max(0, 0.7 * nh - 0.67 * nz - 0.24 * nx) ** 11,
                    ),
                    alpha,
                    material=finish,
                    normal=normal,
                )

    def wick(self, p, r, color=WICK):
        self.gem(p, (r, 1.4 * r, r), color, mat.LIGHT, min(0.53, r * 0.53))
        self.dot(p, (r * 2.2,) * 3, color, 0.26, material=mat.LIGHT)
        self.dot(p, (r * 4.2,) * 3, color, 0.088, material=mat.LIGHT)

    def lathe(self, axis, profile, finish, pitch=0.36):
        """Sweep a broken profile along an arbitrary axle. The surface
        normal follows both the cut of the tool and the clock angle."""
        for (s, r, ink), (end, tip, _) in zip(profile, profile[1:]):
            n = max(16, math.ceil(tau * max(r, tip) / pitch))
            slope = math.atan2(r - tip, end - s)
            width = max(0.07, 4.25 * max(r, tip) / n)
            for j in range(n):
                a = tau * j / n
                u, v = cos(a), sin(a)
                normal = axis(sin(slope), cos(slope) * u, cos(slope) * v, True)
                tint = shade(
                    ink,
                    0.72
                    + 0.16 * sin(a * 6) ** 2
                    + 0.21 * normal[1]
                    - 0.1 * normal[2]
                    + 0.08 * cos(3 * a),
                )
                self.rod(
                    axis(s, r * u, r * v),
                    axis(end, tip * u, tip * v),
                    width,
                    tint,
                    finish,
                    normal,
                    pitch=0.86,
                )

    def turned(self, x, z, profile, finish=mat.GOLD):
        def axis(h, u, v, vector=False):
            return (u, h, v) if vector else (x + u, h, z + v)

        self.lathe(axis, profile, finish)

    def bezel(self, x, h, profile, finish=mat.GOLD, pitch=0.33):
        def axis(z, u, v, vector=False):
            return (u, v, z) if vector else (x + u, h + v, z)

        self.lathe(axis, profile, finish, pitch)

    def rivet(self, x, h, z, r=0.27, color=GILT):
        # Domed screw with a slot. Keep the dark ferrule behind the dome.
        self.dot((x, h, z), (r * 1.28, r * 1.28, r * 0.48), INK, material=mat.LEAD)
        self.dot((x, h, z - r * 0.51), (r * 0.91, r * 0.91, r * 0.45), color, material=mat.GOLD)
        self.rod(
            (x - 0.88 * r, h - 0.63 * r, z - r * 1.1),
            (x + 0.88 * r, h + 0.63 * r, z - r * 1.1),
            0.15 * r,
            INK,
        )
        self.dot((x - 0.32 * r, h + 0.57 * r, z - r), (r * 0.32,) * 3, CREAM, material=mat.SILVER)

    def engraved(self, x, h, z, letter, size, ink=INK):
        for outline in marks[letter].split():
            self.path(
                [
                    (x + (int(u) - 2) * size / 6, h + (int(v) - 3) * size / 6, z)
                    for u, v in zip(outline[::2], outline[1::2])
                ],
                size * 0.053,
                ink,
                mat.LEAD,
            )

    def base(self, r):
        self.foot(0, 0, 0, 0.86 * r, 0.73 * r, 0.85)
        self.turned(
            0,
            0,
            [
                (0.35, r, INK),
                (2, r, BRASS),
                (3, r * 0.83, JADE),
                (5, r * 0.81, BRASS),
                (5.4, r * 0.83, GILT),
                (6, r * 0.78, IRON),
                (6.5, 2, BRASS),
            ],
        )
        for j in range(16):
            a = j * tau / 16
            self.dot(
                (r * 0.81 * sin(a), 4, r * 0.81 * cos(a)),
                (0.36, 0.36, 0.36),
                GILT,
                material=mat.GOLD,
                normal=(sin(a), 0, cos(a)),
            )

    def box(self, center, extents, color, finish=mat.WALNUT, step=0.58):
        origin = [q - r for q, r in zip(center, extents)]
        for i in range(3):
            j, k = (i + 1) % 3, (i + 2) % 3
            row = [0] * 3
            up = [0] * 3
            row[j] = 2 * extents[j]
            up[k] = 2 * extents[k]
            for side in (-1, 1):
                p = list(origin)
                if side > 0:
                    p[i] += 2 * extents[i]
                normal = [0] * 3
                normal[i] = side
                self.tile(p, row, up, step, color, finish, normal)


def orpheum(c):
    # The lip of the existing playable console is 72 units above the
    # Orpheum. Leave the keyboard and its independently carved legs free.
    c.foot(0, 0, 0, 31, 9, 0.87)
    c.box((0, 6, 2), (34.7, 5.7, 7.6), WINE)
    c.box((0, 16, 8), (32.5, 6, 1.9), CEDAR)
    for h, r in ((0.5, 0.26), (1.24, 0.31), (2.9, 0.16), (10, 0.27), (11, 0.48), (11.8, 0.17)):
        c.rod((-35, h, -5.86), (35, h, -5.86), r, GILT if r < 0.32 else BRASS)
    for j in range(-9, 10):
        x = 3.28 * j
        top = 57 - 2.93 * abs(j) + 0.9 * cos(j)
        color = PEWTER if j % 3 else GILT
        c.turned(
            x,
            3,
            [
                (12, 1.12, BRASS),
                (15, 1.42, GILT),
                (16, 1.2, color),
                (top - 2, 1.31, BRASS),
                (top - 1.45, 1.55, color),
                (top, 1.55, INK),
                (top + 0.2, 0.5, INK),
            ],
            mat.SILVER if j % 3 else mat.GOLD,
        )
        c.rod((x - 0.82, top - 7, 1.68), (x + 0.82, top - 7, 1.68), 0.28, INK, mat.LACQUER)
        c.rod((x - 0.9, top - 7.52, 1.56), (x + 0.9, top - 7.52, 1.56), 0.12, GILT)
        # Gold tuning collars and dark inset mouths. Thin lips catch the spill from the two jets.
        for y, width, dye in [
            (16, 0.15, BRASS),
            (17, 0.069, GILT),
            (top - 2.68, 0.08, GILT),
            (top - 1.92, 0.09, INK),
            (top - 0.14, 0.135, GILT),
        ]:
            c.loop(x, y, 3, 1.38, width, dye, flat=True)
        c.rod((x - 0.79, 18, 2.08), (x - 0.81, top - 8.1, 2.02), 0.074, CREAM, mat.SILVER)
        c.rod((x - 0.97, top - 6.56, 1.57), (x + 0.97, top - 6.56, 1.57), 0.097, IVORY, mat.GOLD)
    for side in (-1, 1):
        x = 33 * side
        c.turned(
            x,
            1,
            [
                (11, 2.3, BRASS),
                (13, 2.74, BRASS),
                (14, 1.63, CHERRY),
                (27, 1.63, BRASS),
                (28, 2.55, GILT),
                (30, 1.58, BRASS),
                (32, 0.4, GILT),
            ],
        )
        c.wick((x, 32, 1), 1.43)
        c.lamp((x, 34, 0), (1.86, 1.05, 0.42), 56)
        for j in range(8):
            u = side * (5.4 + j * 3.49)
            c.rod((u, 4, -6), (u, 9, -6), 0.45, CREAM, mat.LEAD)
        c.rod((side * 5, 3, -6.4), (side * 28, 3, -6.4), 0.21, GILT)
        c.path([(side * i, 24 - 4 * sin(i * pi / 32), -1.5) for i in range(33)], 0.22, GILT)
        for i in range(1, 17):
            h = 24 - 4 * sin(i * pi / 16)
            c.dot((side * i * 2, h - 1, -1.48), (0.42, 0.62, 0.37), MAIZE, material=mat.GOLD)
    c.gem((0, 7, -6), (5.11, 4.93, 2.1), LEAF)
    c.loop(0, 7, -6.3, 5.11, 0.38, GILT)
    c.gem((-1, 6, -8.2), (1.52, 1, 0.42), GILT, mat.GOLD)
    c.path([(0.26, 6, -8.2), (0.26, 10, -8.2), (2.1, 9, -8.2)], 0.25, CREAM)
    # Pearl beading, sunburst rosettes, marquetry, and a green roundel around the gilt quaver.
    for z in (-6.0, 9.97):
        for side in (-1, 1):
            for j in range(12):
                x = side * (6 + 2.41 * j)
                for h in (2.13, 10.66):
                    c.rivet(x, h, z, 0.17)
            for j in range(8):
                x = side * (5.4 + j * 3.49)
                c.path(
                    [
                        (x - 1.2, 6.4, z - 0.19),
                        (x, 9.47, z - 0.19),
                        (x + 1.2, 6.4, z - 0.19),
                        (x, 3.56, z - 0.19),
                        (x - 1.2, 6.4, z - 0.19),
                    ],
                    0.13,
                    BRASS,
                )
    c.bezel(
        0,
        7,
        [
            (-5.88, 6.47, BRASS),
            (-6.5, 6.24, INK),
            (-6.58, 5.76, GILT),
            (-6.85, 5.54, INK),
            (-6.78, 4.76, JADE),
            (-6.51, 4.6, LEAF),
        ],
    )
    for j in range(32):
        a = tau * j / 32
        c.dot((5.79 * cos(a), 7 + 5.79 * sin(a), -6.86), (0.095,) * 3, CREAM, material=mat.GOLD)
    for sign in (-1, 1):
        x = sign * 33
        for j in range(6):
            h = 15 + 2 * j
            c.loop(x, h, 1, 1.71, 0.14, GILT, flat=True)
        for i in range(4):
            a = i * tau / 4
            c.path(
                [
                    (x + cos(a) * r, h, 1 + sin(a) * r)
                    for h, r in [(30, 1.7), (31, 2.3), (34, 2.34), (35, 0.39), (36, 0)]
                ],
                0.12,
                GILT,
            )


def feather(c, start, tip, width, ink, bend=0, shining=False):
    """Enamel between fine brass wires. Bend each vane in two planes
    and lift the spine above the barbs so the trim casts a silhouette."""
    x, h, z = start
    dx, dy, dz = [b - a for a, b in zip(start, tip)]
    length = math.hypot(dx, dy)
    u, v = dy / length, -dx / length
    steps = max(14, math.ceil(math.hypot(dx, dy, dz) / 0.51))
    left, right, rib = [], [], []
    for i in range(steps + 1):
        f = i / steps
        w = max(0.07, width * sin(f * pi) ** 0.61)
        arch = bend * sin(f * pi)

        def point(t, d=0):
            return (
                x + dx * f + u * (w * t + arch),
                h + dy * f + v * (w * t + arch),
                z + dz * f - 0.078 * length * sin(f * pi) + 0.46 * w * abs(t) + d,
            )

        for path, t in zip((left, right, rib), (-1, 1, 0)):
            path.append(point(t, -0.19))
        n = max(3, math.ceil(w * 2 / 0.4))
        for j in range(n):
            t = (2 * j + 1) / n - 1
            incline = 0.49 * t
            normal = (incline * u, incline * v, -math.sqrt(1 - incline**2))
            k = 0.49 + 0.52 * f + 0.16 * t + 0.16 * cos(34 * f - 2 * abs(t))
            color = shade(ink, k)
            if f > 0.86:
                color = shade(IVORY, 0.63 + f * 0.32)
            c.dot(point(t), (0.244, 0.275, 0.193), color, 0.97, material=mat.STAIN, normal=normal)
    for edge in (left, right):
        c.path(edge, 0.218, MIDNIGHT, mat.LEAD)
        c.path([(a, b, d - 0.18) for a, b, d in edge], 0.097, BRASS)
    c.path(rib, 0.102, GILT)
    if shining:
        p = rib[round(steps * 0.75)]
        size = 0.61 * width
        c.gem(p, (size, size, size * 0.6), VERDIGRIS, mat.STAIN, 0.23)
        c.loop(*p, size, 0.106, GILT)
        c.dot((p[0] - 0.15, p[1] + 0.18, p[2] - size * 0.59), (0.12,) * 3, SKY, material=mat.LIGHT)


def neck(c):
    # A shaped cross section along the curl of the neck lets light
    # pass over the outside of either bend instead of lighting one side.
    last = None
    for j in range(134):
        t = j / 133
        x = -1 - 5.27 * sin(t * tau) - 5 * t
        h = 37.75 + t * 23
        z = -4 - 2.18 * sin(pi * t)
        r = 1.81 + 1.37 * (1 - t) ** 4
        tangent = math.atan2(-5.27 * tau * cos(t * tau) - 5, 23)
        stripe = []
        for k in range(42):
            a = tau * k / 42
            n = (cos(a) * cos(tangent), -cos(a) * sin(tangent), sin(a))
            q = (x + r * n[0], h + r * n[1], z + r * n[2])
            color = IVORY if 3 <= k <= 16 or 27 <= k <= 35 else PEWTER
            if k in (1, 2, 17, 18, 24, 25, 36, 37):
                color = AZURE
            if k in (0, 19, 23, 38):
                color = MIDNIGHT
            tint = shade(color, 0.87 + 0.13 * n[1] + 0.065 * cos(6 * a + 3 * t))
            c.dot(q, (0.205,) * 3, tint, 0.99, material=mat.ENAMEL, normal=n)
            if k in (26, 35):
                stripe.append(tuple(p + 0.16 * u for p, u in zip(q, n)))
        if last:
            for a, b in zip(last, stripe):
                c.rod(a, b, 0.08, GILT)
        last = stripe


def conservatory(c):
    # A blue heron in cloisonné. A spray of cattails reflects
    # in its base. Each flight feather has a gold shaft and a pale tip.
    c.base(16)
    c.lamp((0, 49, -9), (0.34, 0.94, 1.13), 58)
    for j in range(20):
        a = tau * j / 20
        u, v = cos(a), sin(a)
        height = 12 + 6 * sin(7 * a) + 8 * (v + 1)
        c.path(
            [(8 * u, 6, 8 * v), (10 * u, height * 0.74, 10 * v), (14 * u, height, 14 * v)],
            0.25,
            JADE if j % 3 else GILT,
            mat.ENAMEL,
        )
        if j % 3 == 1:
            c.gem((14 * u, height, 14 * v), (0.64, 2.06, 0.64), CEDAR, mat.WALNUT)
    for sign in (-1, 1):
        x = sign * 3
        foot = (x, 6, 0)
        knee = (x - 1, 19, 1)
        c.tube(foot, knee, 0.62, GILT, mat.GOLD, 8)
        c.tube(knee, (x, 32, 0), 0.79, BRASS, mat.GOLD, 8)
        for t in (-1, 0, 1):
            c.rod(foot, (x + t * 2, 6, -4), 0.34, BRASS)
    c.gem((-0.5, 34, 0), (6.94, 8.75, 5.13), MIDNIGHT, mat.STAIN, 0.47)
    for sign in (-1, 1):
        # Splayed flight feathers tipped in ivory. The enamel changes
        # with depth, with the darkest blue glass at the leading edge.
        for j in range(13):
            t = j / 12
            tip = (sign * (11 + 13.9 * sin(t * 2.15)), 63 - 32 * t + 1.5 * sin(t * tau), 1.7 + 5 * t)
            start = (sign * (3 + 3.4 * t), 34 - 4 * t, -0.5 - 1.19 * t)
            feather(
                c,
                start,
                tip,
                2.59,
                [AZURE, TURQUOISE, JADE, PEWTER][j % 4],
                sign * (1.69 * t - 1.26),
                j % 3 == 0,
            )
        for j in range(8):
            f = j / 7
            tip = (sign * (8 + 8.7 * sin(f * 2.1)), 51 - 22 * f, -0.67 - 0.83 * f)
            feather(
                c,
                (sign * 3, 32, -2.7),
                tip,
                1.94,
                [TURQUOISE, JADE, AZURE][j % 3],
                -sign * 1.4,
                j % 2 == 1,
            )
        for j in range(4):
            f = j / 3
            feather(
                c,
                (sign * (1 + j), 38, -3.97),
                (sign * (6.65 + 0.74 * f), 26 + 5 * f, -4.34),
                1.6,
                SKY,
                sign * 0.64,
            )
    for j in range(-3, 4):
        feather(
            c,
            (j * 1.76, 37, -4.8),
            (j * 0.84, 24.7 + abs(j) * 1.06, -4.62),
            1.21,
            [IVORY, PEWTER, LEAF, AZURE][abs(j)],
            -0.14 * j,
        )
    neck(c)
    for j in range(3):
        feather(
            c,
            (-5, 63, -4),
            (9 + j * 1.56, 66 - 1.88 * j, -2.52),
            0.47,
            AZURE if j == 1 else PEWTER,
            -1.72 + j * 0.56,
        )
    c.gem((-7, 61, -4), (4.83, 3.19, 3.24), IVORY, mat.ENAMEL, 0.25)
    c.gem((-6.9, 63, -4), (4.63, 1.64, 3.23), MIDNIGHT, mat.LACQUER, 0.23)
    for side in (-1, 1):
        z = -4 + side * 3
        c.gem((-8, 61.36, z), (1.26, 1.26, 0.54), MAIZE, mat.STAIN, 0.24)
        c.gem((-8, 61.36, z + side * 0.39), (0.71, 0.67, 0.36), INK, mat.LACQUER, 0.18)
        c.wick((-8.24, 61.72, z + side * 0.63), 0.27)
    for k in range(21):
        x = -11 - k * 0.55
        t = k / 21
        r = 1.47 - t * 1.28
        c.dot((x, 61 - 1.49 * t, -4), (0.37, r * 0.74, r * 0.77), GILT, material=mat.GOLD)
        c.dot((x, 60.32 - 1.01 * t, -4 - r), (0.55, 0.1, 0.17), INK)
    for x, y, z in [(-15, 44, -7), (17, 26, -5), (11, 58, -3)]:
        c.lamp((x, y, z - 2), (0.18, 0.99, 0.93), 21)
    # Split golden bill, a line of blue glass from eye to crest.
    for side in (-1, 1):
        c.rod((-9, 60.38, -4 + side * 1.58), (-22, 59.13, -4 + side * 0.13), 0.102, INK)
        c.path(
            [(-7, 61.5, -4 + side * 3.2), (-5, 61.42, -4 + side * 3.17), (-3, 62.8, -4 + side * 1.82)],
            0.16,
            MIDNIGHT,
        )
    for n in range(20):
        a = n * tau / 20
        c.dot((12.67 * cos(a), 5.27, 12.67 * sin(a)), (0.2, 0.28, 0.2), SKY, material=mat.STAIN)


def engine(c):
    c.base(12)
    c.turned(
        0,
        2,
        [
            (5, 7, BRASS),
            (8, 8, GILT),
            (9, 7, WINE),
            (30, 7, BRASS),
            (32, 8, BRASS),
            (34, 6, WINE),
            (36, 5, GILT),
            (38, 5, BRASS),
        ],
        mat.ENAMEL,
    )
    c.lamp((0, 52, -22), (1.03, 0.66, 0.39), 61)
    for side in (-1, 1):
        x = side * 8
        c.turned(
            x,
            0,
            [
                (6, 2, GILT),
                (9, 2.2, BRASS),
                (10, 1.36, CHERRY),
                (33, 1.36, BRASS),
                (34, 2, GILT),
                (38, 1.53, GILT),
            ],
        )
        for y in (11, 17, 24, 30):
            c.loop(x, y, 0, 1.49, 0.26, BRASS, flat=True)
    # A porcelain dial with a cast brass surround, milled edges and
    # recessed screws. Every fifth and tenth division differs.
    c.bezel(
        0,
        44,
        [
            (-4.16, 11.81, INK),
            (-4.47, 12.02, GILT),
            (-4.71, 12.24, COPPER),
            (-4.86, 12.97, BRASS),
            (-4.54, 13.51, GILT),
            (-4.46, 13.64, INK),
            (-4.1, 13.69, BRASS),
            (-3.76, 13.87, CHERRY),
            (2.5, 13.86, GILT),
            (3.4, 13.94, BRASS),
            (4, 13.45, BRASS),
            (4.22, 12, INK),
        ],
        pitch=0.27,
    )
    for face in (-1, 1):
        normal = (0, 0, face)
        # Pack the dial as a flat surface so the hand can skim the face
        # without any of its markings poking through at an angle.
        for j in range(-28, 29):
            width = math.sqrt(max(0, 12.31**2 - (j * 0.434) ** 2))
            if not width:
                continue
            c.rod(
                (-width, 44 + j * 0.434, 4 * face),
                (width, 44 + j * 0.434, 4 * face),
                0.295,
                IVORY if face < 0 else IRON,
                mat.LEAD,
                normal,
                pitch=0.59,
            )
        for r, w, ink in [(12.12, 0.13, INK), (11.68, 0.09, BRASS), (8.78, 0.067, BRASS)]:
            c.loop(0, 44, face * 4.38, r, w, ink)
    for i in range(72):
        a = tau * i / 72
        u, v = sin(a), cos(a)
        if i % 9 == 0:
            c.rivet(12.81 * u, 44 + 12.81 * v, -4.97, 0.28)
        else:
            c.rod((12.61 * u, 44 + 12.61 * v, -4.94), (13.13 * u, 44 + 13.13 * v, -4.88), 0.08, MAIZE)
    for j in range(81):
        u, v = sin((j - 40) * 0.019 * pi), cos((j - 40) * 0.019 * pi)
        r = 8.98 if not j % 10 else 9.69 if not j % 5 else 10.57
        color = INK if j < 63 else WINE
        c.rod(
            (r * u, 44 + r * v, -4.47),
            (u * 11.4, 44 + 11.4 * v, -4.47),
            0.142 if j % 5 == 0 else 0.087,
            color,
            mat.LEAD,
        )
        if j % 10 == 0:
            c.engraved(7.42 * u, 44 + 7.42 * v, -4.53, str(j // 10), 1.62, color)
    for j, letter in enumerate("PSI"):
        c.engraved(1.74 * (j - 1), 39.61, -4.51, letter, 1.83)
    c.path([(-3.77, 38.13, -4.48), (3.77, 38.13, -4.48)], 0.09, BRASS)
    for s in (-1, 1):
        c.path(
            [
                (s * 5.72, 35.66, -4.61),
                (s * 4, 35.66, -4.61),
                (s * 3.26, 36.35, -4.61),
                (s * 3.86, 36.77, -4.61),
                (s * 4.17, 36.46, -4.61),
            ],
            0.125,
            COPPER,
        )
    c.gem((0, 44, -5.21), (1.25, 1.25, 0.79), GILT, mat.GOLD, 0.21)
    c.rivet(0, 44, -6.06, 0.37)
    c.box((0, 22, -6.53), (5.6, 5, 1.25), INK, mat.LACQUER)
    for side in (-1, 1):
        c.gem((side * 2.75, 22, -8.15), (1.69, 2.8, 1.3), SKY if side < 0 else WINE, mat.STAIN, 0.34)
    # Dogleg copper line terminating in a safety whistle.
    c.tube((7, 22, 3), (16, 22, 3), 1.25, BRASS, mat.GOLD, 21)
    c.turned(
        16,
        3,
        [
            (21, 1.52, BRASS),
            (46, 1.56, GILT),
            (48, 2.6, IRON),
            (49, 2.1, JADE),
            (54, 2.32, GILT),
            (55, 2.6, GILT),
            (56, 2.39, IRON),
            (58, 0.47, IRON),
        ],
    )
    # The lever sits in front of the dial, low enough to leave it legible.
    c.tube((0, 12, -8), (-17, 33, -12), 1.54, COPPER, mat.GOLD, 28)
    c.tube((-17, 33, -12), (-17, 33, -6), 2.1, CEDAR, mat.WALNUT)
    c.gem((-17, 33, -13.5), (3.8, 3.8, 3.6), WINE, mat.LACQUER, 0.26)
    c.loop(-17, 33, -13.6, 3.78, 0.136, BRASS, flat=True)
    c.gem((0, 12, -8), (2.57, 2.57, 2.1), BRASS, mat.GOLD)
    for s in (-1, 1):
        x = s * 2.75
        c.loop(x, 22, -8.25, 2.64, 0.13, GILT)
        for y in (18.34, 25.74):
            c.rivet(s * 4.4, y, -7.93, 0.23)
        c.gem((x - 0.43, 23.34, -9.3), (0.5, 0.52, 0.17), PEWTER, mat.SILVER, 0.14)
        c.loop(-17, 33 + s * 0.41, -13.6, 3.82, 0.065, MAIZE, flat=True)
        c.rod((x * 2.92 - 0.44, 10, -1.56), (x * 2.92 - 0.44, 28, -1.56), 0.14, GILT)
    for y in (30.6, 29.88, 14.91):
        c.loop(0, y, 2, 7.3, 0.17, GILT, flat=True)
    for y in (25, 26.67, 39.32, 44.67, 47.91, 54.91):
        r = 1.69 if y < 47 else 2.51
        c.loop(16, y, 3, r, 0.167, MAIZE, flat=True)
    c.rod((-16.8, 32.3, -13.6), (-1.8, 13.91, -10.35), 0.19, GILT)
    c.gem((-18, 34.61, -16.62), (0.74, 0.55, 0.18), CREAM, mat.SILVER, 0.18)
    c.rivet(0, 12, -10.17, 0.66)


def pilot(c):
    c.foot(0, 0, 3, 18, 9)
    c.box((0, 2, 3), (20, 1.58, 9), CHERRY)
    c.box((0, 4, 3), (18, 0.55, 7), BRASS, mat.GOLD)
    for side in (-1, 1):
        x = side * 11
        c.turned(
            x,
            5,
            [
                (4, 3.47, GILT),
                (7, 3.47, BRASS),
                (9, 2.63, CEDAR),
                (34, 2.63, GILT),
                (36, 3.11, BRASS),
                (39, 2.35, GILT),
            ],
        )
        c.tube((x, 37, 5), (0, 37, 5), 2.28, CHERRY, mat.WALNUT, 26)
        c.tube((x, 13, 5), (0, 37, 5), 1.71, BRASS, mat.GOLD, 8)
    c.lamp((15, 41, -32), (0.69, 0.95, 0.97), 79)
    c.tube((0, 37, 5), (0, 37, -7), 3.21, IRON, mat.IRON, 42)
    for i in range(8):
        a = tau * i / 8
        u, v = sin(a), cos(a)

        def spoke(r, b, d, vector=False):
            return (
                (u * r + v * b, v * r - u * b, d)
                if vector
                else (u * r + v * b, 37 + v * r - u * b, d - 3)
            )

        # The topmost striker is porcelain so the pilot can see the helm
        # return to centre. Turn the wooden grips on the same spindle.
        body = IVORY if i == 0 else CHERRY
        c.lathe(
            spoke,
            [
                (5, 1.59, BRASS),
                (7.61, 1.69, CHERRY),
                (8, 1.34, CEDAR),
                (8.93, 1.39, GILT),
                (9.41, 1.51, BRASS),
                (10, 1.32, CHERRY),
                (11.91, 0.79, CHERRY),
                (13.21, 0.94, COPPER),
                (16.57, 1.38, BRASS),
                (17, 1.61, INK),
                (17.41, 1.51, GILT),
                (18, 1.41, CEDAR),
                (22, 1.3, BRASS),
                (22.82, 1.88, GILT),
                (23.3, 1.53, INK),
                (23.83, 1.51, body),
                (24.57, 1.02, body),
                (26.35, 1.31, body),
                (27.61, 1.66, body),
                (28.22, 1.59, BRASS),
                (28.68, 1.56, GILT),
                (29, 1.28, body),
                (29.38, 0.81, body),
                (29.5, 0.12, CEDAR),
            ],
            mat.WALNUT,
            pitch=0.34,
        )
        for r, diameter in (
            (8.19, 1.38),
            (11, 1.04),
            (15.67, 1.3),
            (24, 1.31),
            (26.82, 1.51),
            (28.14, 1.61),
        ):
            c.path(
                [
                    spoke(r, diameter * cos(t * tau / 24), diameter * sin(t * tau / 24))
                    for t in range(25)
                ],
                0.092,
                GILT,
            )
        c.path(
            [spoke(r, -0.35, -d) for r, d in [(9.7, 1.31), (11.9, 0.76), (13.2, 0.97), (16.2, 1.33)]],
            0.094,
            GILT,
        )
        c.rivet(*spoke(20, 0, -2.15), 0.53)
    # Laminated mahogany felloe with two gold rails, compass points
    # between the spokes and recessed pairs of bronze screws.
    c.bezel(
        0,
        37,
        [
            (-3, 17.88, CEDAR),
            (-4.6, 18.09, GILT),
            (-4.95, 18.45, INK),
            (-5.03, 18.89, CHERRY),
            (-5.08, 21.09, INK),
            (-4.96, 21.5, GILT),
            (-4.6, 21.91, CEDAR),
            (-3, 22.12, CHERRY),
            (-1.4, 21.84, BRASS),
            (-1.03, 21.15, CHERRY),
            (-1, 18.63, BRASS),
            (-1.51, 18.13, CEDAR),
            (-3, 17.88, CEDAR),
        ],
        mat.WALNUT,
        0.34,
    )
    for r in (18.63, 21.37):
        c.loop(0, 37, -5.23, r, 0.149, GILT)
        c.loop(0, 37, -0.89, r, 0.129, BRASS)
    for j in range(8):
        a = tau * (j + 0.5) / 8

        def p(dt, r=20):
            return (sin(a + dt) * r, 37 + cos(a + dt) * r, -5.33)

        for sign in (-1, 1):
            c.rivet(*p(sign * 0.252), 0.208)
            c.path([p(sign * 0.136), p(0, 19.22), p(-sign * 0.136), p(0, 20.78)], 0.104, MAIZE)
        c.dot(p(0), (0.24, 0.24, 0.16), PEWTER, material=mat.ENAMEL)
    c.bezel(
        0,
        37,
        [
            (-8.41, 5.38, INK),
            (-8.54, 5.56, GILT),
            (-8.23, 6.23, BRASS),
            (-7.19, 6.98, INK),
            (-6.85, 6.96, GILT),
            (-6.3, 7.28, BRASS),
            (-3.18, 7.27, CHERRY),
            (-0.95, 6.97, BRASS),
            (-0.67, 5.52, GILT),
            (-0.41, 2.88, IRON),
        ],
        pitch=0.25,
    )
    # Gimballed compass, sixteen alternating rays and a ruby north point.
    c.tile(
        (-5.75, 31.25, -8.14),
        (11.5, 0, 0),
        (0, 11.5, 0),
        0.29,
        VERDIGRIS,
        mat.ENAMEL,
        BACK,
        lambda x, h, z: 0.99 if x * x + (h - 37) ** 2 <= 31 else 0,
    )
    for j in range(32):
        a = tau * j / 32

        def point(r, z=-8.48):
            return (sin(a) * r, 37 + cos(a) * r, z)

        c.rod(point(4.82), point(5.21), 0.075, IVORY, mat.GOLD)
        if j % 2:
            continue
        span = 3.68 if j % 8 == 0 else 3.26 if j % 4 == 0 else 2.45
        for side in (-1, 1):
            for k in range(14):
                t = k / 14
                x, h, z = point(0.56 + t * (span - 0.56))
                b = side * 0.37 * (1 - t)
                color = WINE if j == 0 else CREAM if side < 0 else BRASS
                c.dot(
                    (x + b * cos(a), h - b * sin(a), z),
                    (0.17 * (1 - 0.35 * t), 0.17 * (1 - 0.35 * t), 0.086),
                    color,
                    material=mat.GOLD,
                )
    for (x, h), letter in zip(((0, 4.18), (4.18, 0), (0, -4.18), (-4.18, 0)), "NESW"):
        c.engraved(x, 37 + h, -8.52, letter, 1.06, CREAM)
    c.gem((0, 37, -8.6), (0.69, 0.69, 0.45), GILT, mat.GOLD, 0.16)
    c.rivet(0, 37, -8.97, 0.23)
    c.lamp((0, 38, -13), (0.82, 0.51, 0.22), 22)


def quaver(c):
    c.gem((0, 0, 0), (1.56, 1.18, 0.58), GILT, mat.GOLD, 0.22)
    c.loop(0, 0, -0.17, 1.14, 0.135, CREAM)
    for sign in (-1, 1):
        c.path(
            [
                (1.33, 0, 0),
                (1.33, 6.95, 0),
                (3.29, 5.83, 0),
                (4.04, 4.4, 0),
                (4.25, 3.28, 0),
                (3.53, 2.74, 0),
            ],
            0.32,
            MAIZE,
        )
        c.path(
            [
                (1.33, 0.24, 0.33 * sign),
                (1.33, 6.95, 0.33 * sign),
                (3.29, 5.83, 0.33 * sign),
                (4.04, 4.4, 0.33 * sign),
            ],
            0.14,
            CREAM,
        )
    c.dot((0, 1, 0), (2.48, 3.72, 1.63), MAIZE, 0.153, material=mat.LIGHT)
    c.dot((0, 0, 0), (0.84, 0.29, 0.78), CREAM, 0.84, material=mat.LIGHT)


def glowworm(c):
    for side in (-1, 1):
        outline = []
        for i in range(23):
            a = tau * i / 22
            outline.append(
                (side * (1.19 + 0.94 * cos(a) - 0.23 * sin(a)), 2.03 + 0.57 * cos(a) + 0.44 * sin(a), 0)
            )
        c.path(outline, 0.089, GILT)
        c.rod((side * 0.36, 1.55, 0), (side * 1.94, 2.54, 0), 0.35, SKY, mat.STAIN, alpha=0.42)
    c.gem((0, 0.9, 0), (0.34, 0.58, 0.36), INK, mat.LACQUER, 0.16)
    c.wick((0, 0, 0), 0.72)
    c.dot((0, 0, 0), (2.88, 2.88, 1.78), SKY, 0.24, material=mat.LIGHT)
    c.rod((-2.68, 0, 0), (2.68, 0, 0), 0.073, WICK, mat.LIGHT, alpha=0.7)


def glint(c):
    c.gem((0, 0, 0), (0.34, 0.34, 0.14), IVORY, mat.SILVER, 0.13)
    for x, h, span in [(0, 1, 5.33), (1, 0, 3.51), (0.82, 0.82, 1.74), (-0.82, 0.82, 1.74)]:
        for j in range(-12, 13):
            t = j / 12
            r = max(0.068, (1 - abs(t)) * 0.23)
            c.dot(
                (x * t * span, h * t * span, 0),
                (r + abs(x) * 0.13, r + abs(h) * 0.19, 0.14),
                CREAM,
                1 - abs(t) * 0.97,
                material=mat.LIGHT,
            )
    c.dot((0, 0, 0), (1.18, 1.18, 0.51), WICK, 0.66, material=mat.LIGHT)
    c.dot((0, 0, 0), (3.25, 3.25, 1.68), MAIZE, 0.21, material=mat.LIGHT)


def plume(c):
    for j in range(64):
        a = tau * (j + 0.26) / 64
        r = 0.89 + 0.22 * cos(5 * a)
        tone = CREAM if j % 3 else PEWTER
        # The warm plume scatters the footlights. Clear droplets on
        # the outside of the plume also transmit the cool light beyond.
        normal = (0.96 * cos(a), 0.28, 0.96 * sin(a))
        c.dot(
            (r * cos(a), 0.24 * cos(3 * a), r * sin(a)),
            (0.48, 0.61, 0.48),
            tone,
            0.06,
            material=mat.WATER,
            normal=normal,
        )
        if j % 2 == 0:
            c.dot(
                (1.39 * r * cos(a), 0.31 * sin(7 * a), 1.39 * r * sin(a)),
                (0.13, 0.11, 0.13),
                IVORY,
                0.135,
                material=mat.STAIN,
                normal=normal,
            )


def needle(c):
    # The hand tapers to a knife-edge, with a black enamel counterweight.
    for j in range(52):
        f = j / 51
        x, y = 7.22 * f, 8.52 * f
        c.dot((x, y, -4.97), (0.53 - 0.45 * f, 0.47 - 0.35 * f, 0.14), WINE, material=mat.ENAMEL)
        c.dot((x - 0.14, y, -5.12), (0.105, 0.145, 0.07), COPPER, material=mat.GOLD)
    c.rod((-2.06, -2.35, -5.08), (0, 0, -5.1), 0.265, INK, mat.LACQUER)
    c.gem((-2.06, -2.35, -5.08), (0.52, 0.49, 0.26), WINE, mat.ENAMEL, 0.22)


# Each moving part is born at its rest position in the same field as
# its base. Keep its coordinates relative to its hinge or centre.
parts = {
    "music": [("NOTE", quaver, (-13, 49, 3))],
    "lights": [("FLY", glowworm, (-15, 44, -7))],
    "engine": [("NEEDLE", needle, (0, 44, 0)), ("PLUME", plume, (16, 58, 3))],
    "river": [("LUSTRE", glint, (20, 37, -6))],
}


def publish():
    out = mat.OUT / "revue"
    out.mkdir(parents=True, exist_ok=True)
    ship = palace()
    lighting = list(fixtures(ship))
    stops = {p["tag"]: p for p in ship.places}
    for tag, kind, distance, carve in [
        (301, "music", 160, orpheum),
        (303, "lights", 104, conservatory),
        (305, "engine", 112, engine),
        (306, "river", 160, pilot),
    ]:
        p = stops[tag]
        point = (p["x"], p["y"], p["face"])
        # Take the base height from the sector under the instrument.
        a = p["face"] * pi / 180
        x, z = p["x"] + round(sin(a)) * distance, p["y"] + round(cos(a)) * distance
        base = ship.grid[x // BAY, z // BAY].step
        c = Fixture(point, distance, base, lighting)
        carve(c)
        models = {"BODY": c}
        for name, part, pivot in parts[kind]:
            m = Fixture(point, distance, base, lighting)
            px, py, pz = c.world(pivot)
            m.origin = (px, pz)
            m.base_height = py
            part(m)
            models[name] = m
        path = out / (kind + "-stand.wad")
        write_wad(path, [(name, mat.encode(kind, model)[0]) for name, model in models.items()])
        print(
            path.name,
            {name: len(v.alphas) for name, v in models.items()},
            path.stat().st_size,
            flush=True,
        )


if __name__ == "__main__":
    publish()
