"""River Bells machines and table fittings for the two gambling wings."""

import json
import math

import optics
from carrier import Cabinet, chip, linework, turning
from carve import BRASS, GILT, circlet, shade, yaw
from stage import BAY, fixtures, palace

INK = (23, 15, 24)
CREAM = (255, 237, 178)
RUBY = (188, 22, 31)
GREEN = (16, 105, 82)
HONEY = (255, 176, 43)
PEARL = (255, 250, 212)

# Stroke centres in a six by eight sign painter's box.
LETTERS = {
    "B": [
        [(0, 0), (0, 8), (3.9, 8), (5.2, 7.5), (5.7, 6.2), (5.2, 4.8), (4, 4.2), (0, 4.2)],
        [(4, 4.2), (5.5, 3.4), (6, 2), (5.5, 0.7), (4, 0), (0, 0)],
    ],
    "E": [[(6, 8), (0, 8), (0, 0), (6, 0)], [(0, 4.2), (4.8, 4.2)]],
    "L": [[(0, 8), (0, 0), (5.6, 0), (5.6, 1.3)]],
    "U": [[(0, 8), (0, 2.3), (0.6, 1), (1.6, 0.2), (3, 0), (4.5, 0.25), (5.4, 1), (6, 2.3), (6, 8)]],
    "C": [
        [
            (6, 6.7),
            (5.1, 7.6),
            (3.5, 8),
            (1.8, 7.6),
            (0.5, 6.2),
            (0, 4),
            (0.5, 1.8),
            (1.8, 0.4),
            (3.5, 0),
            (5.1, 0.4),
            (6, 1.3),
        ]
    ],
    "K": [[(0, 0), (0, 8)], [(0, 3.3), (5.8, 8)], [(2, 4.8), (6, 0)]],
}


def oval(u, v, w, h, sides=24):
    return [
        (u + w * math.cos(i * math.tau / sides), v + h * math.sin(i * math.tau / sides))
        for i in range(sides)
    ]


def glyph(draw, icon):
    """Raised enamel over a dark key line, with a fine reflection on the bevel."""

    def relief(path, dye):
        draw([(1.113 * u, v * 1.103 - 0.14) for u, v in path], 0.09, INK)
        draw(path, 0.16, dye)

    if icon == "seven":
        relief(
            [
                (-4.8, 5.2),
                (4.9, 5.2),
                (4.9, 3.4),
                (3.55, 1.6),
                (2.4, -0.42),
                (1.9, -2.2),
                (1.7, -5.45),
                (-2.5, -5.45),
                (-2.2, -3.1),
                (-1.1, -0.95),
                (2.5, 2.5),
                (-3.1, 2.5),
                (-3.65, 1.3),
                (-4.8, 1.3),
            ],
            RUBY,
        )
        draw([(-4.4, 4.76), (4.4, 4.76), (3.9, 4.2), (-4.4, 3.9)], 0.23, (255, 123, 72))
        draw([(2.1, 1.6), (-0.62, -1.7), (-1.3, -4.85), (-1.84, -4.85), (-1.2, -1.5)], 0.23, HONEY)
    elif icon == "plum":
        relief(oval(0, -0.76, 4.55, 4.4), (108, 33, 117))
        draw(oval(-0.9, 0.4, 3.3, 2.9), 0.21, (160, 55, 115))
        draw(oval(-2, 1.35, 1.2, 0.64), 0.25, (255, 163, 155))
        draw([(0, 1.9), (0.76, 4.5), (2.8, 5.72), (2.94, 5.1), (1.3, 4), (0.4, 1.88)], 0.28, INK)
        draw(
            [(0.18, 3.3), (-0.2, 4.75), (-2.4, 5.87), (-4.74, 5.71), (-3.59, 4.4), (-2.1, 3.7)], 0.27, GREEN
        )
    elif icon == "crown":
        relief([(-4.2, -3.8), (-5.35, 3.35), (-2, 1), (0, 4.88), (2, 1), (5.35, 3.35), (4.2, -3.8)], HONEY)
        for a in (-1, 1):
            draw(oval(a * 2.6, -1, 0.63, 0.91), 0.26, GREEN)
            draw(oval(a * 5.2, 3.6, 0.78, 0.78), 0.25, RUBY)
        draw(oval(0, 4.7, 0.95, 0.95), 0.24, RUBY)
        draw([(0, 1.52), (1.05, -0.37), (0, -2.1), (-1.05, -0.37)], 0.25, RUBY)
        draw([(-3.86, -3.5), (3.86, -3.5), (3.86, -2.78), (-3.86, -2.78)], 0.25, INK)
    elif icon == "star":
        star = [
            (r * math.sin(i * math.pi / 5), r * math.cos(i * math.pi / 5))
            for i in range(10)
            for r in [2.8 if i % 2 else 5.82]
        ]
        relief(star, GREEN)
        for i in range(0, 10, 2):
            draw([(0, 0), star[i], star[i + 1]], 0.26, (74, 186, 136))
        draw(oval(0, 0, 0.85, 0.85), 0.3, HONEY)
    elif icon == "bell":
        relief(oval(0, -4.1, 1.43, 1.4), RUBY)
        relief(oval(0, 4.5, 1.26, 1.21), HONEY)
        bell = [
            (0, 4.55),
            (1.58, 4.22),
            (2.93, 3),
            (3.49, 1.43),
            (3.78, -0.8),
            (4.65, -2.02),
            (5.04, -2.42),
            (5.04, -3.82),
        ]
        relief(bell + [(-u, v) for u, v in bell[:0:-1]], HONEY)
        draw([(-4.4, -2.8), (4.4, -2.8), (3.51, -2.1), (-3.51, -2.1)], 0.27, (152, 65, 17))
        draw([(-1.2, 3.7), (-2.32, 2.48), (-3.06, -1.36), (-1.57, -1.42), (-1.43, 2.4)], 0.26, PEARL)
    else:
        raise ValueError(icon)


RADIUS = 5 * 15.2 / math.tau


def reel(c, at, face, index, *, full=False):
    """Paint one continuous skin on a curved drum.

    If a background layer is sorted by centre depth, a nearer sample of
    bare ivory can cover raised enamel in the next row. Resolve visibility
    on the unrolled strip first. Every point then owns a single pigment.
    """
    radius = RADIUS if full else 18
    strip = ["bell", "plum", "seven", "star", "crown"]
    height = 38 if full else 12
    rows = 800 if full else 156
    step = 2 * height / rows
    bands = [[] for _ in range(rows)]
    for i, row in enumerate(bands):
        v = -height + (i + 0.5) * step
        row.append((-7.26, 7.26, 0, (246, 228, 181)))
        if abs(abs(math.remainder(v, 15.2)) - 7.33) < 0.101:
            row.append((-7.26, 7.26, 0.045, (144, 73, 27)))

    def draw(path, lift, dye):
        # Half-open edges let opposing sides share an exact vertex.
        edges = list(zip(path, path[1:] + path[:1]))
        for k in range(rows):
            y = -height + (k + 0.5) * step - offset
            if abs(y) > 7:
                continue
            hits = sorted(
                u + (y - b) * (w - u) / (e - b) for (u, b), (w, e) in edges if (b <= y) != (e <= y)
            )
            for left, right in zip(hits[::2], hits[1::2]):
                if right - left > 0.025:
                    bands[k].append((left, right, lift, dye))

    for j in range(-2, 3) if full else (-1, 0, 1):
        offset = j * 15.2
        glyph(draw, strip[(index + j) % len(strip)])

    for i, row in enumerate(bands):
        v = -height + (i + 0.5) * step
        a = v / radius
        s, t = math.sin(a), math.cos(a)
        quat = (face * math.sin(a / 2), 0, 0)
        normal = (0, s, t * face)
        boundaries = sorted({x for left, right, _, _ in row for x in (left, right)})
        spans = []
        for left, right in zip(boundaries, boundaries[1:]):
            if right - left < 1e-5:
                continue
            u = (left + right) / 2
            lift, dye = next((depth, ink) for start, end, depth, ink in reversed(row) if start <= u < end)
            if spans and spans[-1][2:] == (lift, dye):
                left = spans.pop()[0]
            spans.append((left, right, lift, dye))
        for left, right, lift, dye in spans:
            h, d = 52 + (radius + lift) * s, 6 + lift * t + radius * (t - 1)
            material = optics.ENAMEL if dye == INK else optics.STAIN
            # Fine filaments at every painted boundary. Longer ellipses
            # in the middle preserve solid colour at a lower cost.
            width = right - left
            cap = 0.14 if full else 0.21
            inner = min(cap, width / 3)
            segments = max(1, math.ceil((width - 2 * inner) / (0.39 if full else 0.64)))
            for j in range(segments + 2):
                if j == 0 or j == segments + 1:
                    pitch = inner
                    u = left + pitch * 0.5 if j == 0 else right - pitch * 0.5
                else:
                    pitch = (width - 2 * inner) / segments
                    u = left + inner + (j - 0.5) * pitch
                fade = 1 - 0.24 * (abs(u) / 7.28) ** 5 + 0.035 * math.cos(u - 0.23)
                if not full:
                    fade -= 0.29 * (abs(v) / height) ** 3
                axes = (max(0.028, 0.69 * pitch), 0.72 * step, 0.16 * step)
                c.dot(at(u, h, d), axes, shade(dye, fade), quat=quat, normal=normal, material=material)


def cabinet(c, ship, station):
    face = 1 if station["face"] == 180 else -1
    x = station["x"]
    z = station["y"] - (73 if face == 1 else -76)
    sector = ship.grid[x // BAY, (z - face) // BAY]
    assert sector.key_shelf == 27 and sector.step == 85
    cool = sector.wall == "MODWALL2"
    enamel = (12, 69, 76) if cool else (114, 14, 37)
    bezel(c, x, z, face, cool, enamel)


def bezel(c, x=0, z=0, face=-1, cool=False, enamel=(114, 14, 37), *, close_up=False):
    normal = (0, 0, face)

    def at(u, h, d):
        return (x - face * u, h, z + face * d)

    def plate(u, h, d, w, b, dye, finish, pitch=0.87):
        c.tile(at(u - w / 2, h - b / 2, d), (-face * w, 0, 0), (0, b, 0), pitch, dye, finish, normal)

    def line(path, d, width, dye=GILT, finish=optics.GOLD):
        for (u, v), (a, b) in zip(path, path[1:]):
            c.rod(at(u, v, d), at(a, b, d), width, dye, finish, normal, pitch=min(0.92, 4 * width))

    def flute(u, h, a, b, d, r):
        # Half-round extrusion. Sample the transverse profile much more
        # finely than its length to separate the gold leaf from its shadow.
        filaments = 26 if close_up else 16
        for j in range(filaments):
            angle = ((j + 0.5) / filaments - 0.5) * math.pi
            n, f = math.sin(angle), math.cos(angle)
            nx, ny = (n, 0) if u == a else (0, n)
            tint = shade(
                (203, 138, 53), 0.46 + 0.33 * f + 0.19 * ny - 0.23 * nx + 0.2 * math.cos(5 * angle)
            )
            tint = CREAM if j == filaments // 3 else tint
            p, q = at(u + r * nx, h + r * ny, d + r * f), at(a + r * nx, b + r * ny, d + r * f)
            c.rod(
                p,
                q,
                max(0.047, r * 2.36 / filaments),
                tint,
                optics.GOLD,
                (-face * nx, ny, face * f),
                pitch=0.97,
            )
        for k in (-r, r):
            x0, y0 = (k, 0) if u == a else (0, k)
            c.rod(
                at(u + x0, h + y0, d), at(a + x0, b + y0, d), 0.075, INK, optics.ENAMEL, normal, pitch=0.77
            )

    def border(w, b, t, d, thickness):
        for k in (-w, w):
            flute(k, b, k, t, d, thickness)
        for k in (b, t):
            flute(-w, k, w, k, d, thickness)

    def stud(u, h, d, r):
        c.dot(at(u, h, d), (r, r, 0.64 * r), BRASS, material=optics.GOLD, normal=normal)
        c.dot(
            at(u - 0.23 * r, h + 0.31 * r, d + 0.58 * r),
            (0.33 * r, 0.31 * r, 0.19 * r),
            CREAM,
            material=optics.LIGHT,
        )

    # Recess the wheels behind a deep bezel. The black backing closes
    # the slots between drums when looking along the row.
    if close_up:
        plate(0, 52, 0.86, 61, 34, enamel, optics.LACQUER, 0.48)
        for w, b, t in ((30, 35.6, 68.4), (29, 36.7, 67.3), (25, 38.5, 65.5)):
            border(w, b, t, 1.5, 0.36)
        for i in range(-10, 11):
            for h in (37.7, 66.3):
                c.dot(at(i * 2.45, h, 2.12), (0.39, 0.39, 0.34), PEARL, material=optics.LIGHT)
                c.dot(at(i * 2.45, h, 2.21), (0.76, 0.76, 0.53), HONEY, 0.39, material=optics.LIGHT)
        for side in (-1, 1):
            for h in (38.6, 65.4):
                stud(side * 27.1, h, 1.97, 0.78)
            for h in (44, 60):
                line(
                    [
                        (side * u, h + v)
                        for u, v in ((26, 0), (27.1, 3.2), (28.2, 0), (27.1, -3.2), (26, 0))
                    ],
                    1.64,
                    0.24,
                )
    else:
        plate(0, 55.9, 0.86, 63.4, 56.4, enamel, optics.LACQUER)
        border(27.4, 28.7, 81.2, 1.37, 0.37)
    plate(0, 52, 1.71, 50, 26, INK, optics.ENAMEL)
    for h in (39.5, 64.5):
        c.tile(
            at(-25, h, 1),
            (-face * 50, 0, 0),
            (0, 0, face * 4),
            0.76,
            BRASS,
            optics.GOLD,
            (0, 1 if h < 52 else -1, 0),
        )
        flute(-25, h, 25, h, 5, 0.95)
    for u in (-24, -8, 8, 24):
        c.tile(
            at(u, 39, 1), (0, 26, 0), (0, 0, face * 5), 0.87, BRASS, optics.GOLD, (1 if u > 0 else -1, 0, 0)
        )
        flute(u, 39, u, 65, 5.41, 0.95)
        for h in (39.6, 64.4):
            stud(u, h, 6.17, 0.74)
    for side in (-1, 1):
        # Pointers mark the pay line from either end of the bank.
        for j in range(20):
            v = (j - 9.5) * 0.2
            line(
                [(26.65 * side, 52 + v), ((20.8 + 2.86 * abs(v)) * side, 52 + v)],
                6.77,
                0.16,
                RUBY,
                optics.STAIN,
            )

    if close_up:
        return

    first = x // 128 + (0 if cool else 1)
    for j, u in enumerate((-16, 0, 16)):
        reel(c, lambda a, h, d: at(a + u, h, d), face, first + 2 * j)

    # Marquee with a gold bevel, pin lights and a shadow beneath the lip.
    plate(0, 73.1, 1.7, 36, 12.2, INK, optics.LACQUER)
    border(18, 67, 79.2, 2.37, 0.38)
    for i, letter in enumerate("BELL" if cool else "LUCK"):
        for stroke in LETTERS[letter]:
            path = [(u + i * 8.36 - 15.54, 69.1 + v) for u, v in stroke]
            world = [(x - face * u, h) for u, h in path]
            linework(c, world, face, z * face + 2.27, 1.83, BRASS, optics.GOLD)
            linework(c, world, face, z * face + 2.71, 1.12, PEARL, optics.LIGHT)
    for i in range(-12, 13):
        h = 82.95 - 0.005 * i * i * 5
        c.dot(at(2.06 * i, h, 1.9), (0.4, 0.4, 0.38), PEARL, material=optics.LIGHT)
        c.dot(at(2.06 * i, h, 2.2), (0.8, 0.8, 0.65), HONEY, 0.22, material=optics.LIGHT)
    for side in (-1, 1):
        for k in (2.64, 3.66):
            line(
                [
                    ((22.5 + a * k) * side, 73 + v * k * 1.57)
                    for a, v in ((-1, 0), (0, 1), (1, 0), (0, -1), (-1, 0))
                ],
                2,
                0.216,
            )
        stud(22.5 * side, 73, 2.58, 1.03)

    # Fluted escutcheon with a return slot above the five keys.
    plate(0, 33.72, 1.7, 26, 5.4, BRASS, optics.GOLD)
    plate(0, 33.8, 2.1, 21.8, 2.12, INK, optics.LACQUER, 0.52)
    for h in (32.3, 35.29):
        line([(-11.6, h), (11.6, h)], 2.5, 0.31)
    for u in (-1, 1):
        for k in range(6):
            v = 2.6 - 0.3 * k
            line([((15 + 1.82 * k) * u, 33.7 - v), ((15 + 1.82 * k) * u, 33.7 + v)], 1.65, 0.29)
        stud(12 * u, 33.75, 2.21, 0.46)
    # Cased keys, thin brass fillets, a return rail and steel pull lever.
    for side in (-1, 1):
        flute(side * 29, 27, side * 29, 84, 1.55, 1.12)
        flute(side * 31, 27, side * 31, 84, 1.41, 0.46)
        for h in range(32, 82, 7):
            stud(29 * side, h, 2.8, 0.38)
    for h in (27.85, 84.04):
        flute(-31.5, h, 31.5, h, 1.63, 0.76)
    c.tile(
        at(-31, 27.17, 1),
        (-face * 62, 0, 0),
        (0, 0, face * 30),
        0.91,
        (64, 25, 29),
        optics.LACQUER,
        (0, 1, 0),
    )
    for d in (8, 26, 29.3):
        c.inlay(at(-30, 27.34, d), at(30, 27.34, d), 0.14, GILT)
    for h, r in ((26.63, 1.02), (24.48, 0.35), (20.66, 0.22), (6.74, 0.3)):
        flute(-31.8, h, 31.8, h, 32.86, r)
    for k in range(-2, 3):
        u, v = x + 9 * k, z + face * 18
        c.foot(u, 27.44, v, 3.6, 3.6)
        turning(c, u, [(27.51, 3.62), (28.3, 3.55), (28.92, 3.1), (28.96, 2.97)], GILT, optics.GOLD, v)
        turning(
            c,
            u,
            [(28.85, 2.96), (30.59, 2.96), (30.98, 2.58), (31.07, 0)],
            RUBY if k else (239, 164, 46),
            optics.LACQUER,
            v,
        )
        for h, r in ((28.1, 3.61), (30.6, 2.99)):
            circlet(c, u, h, v, r, r, 0.097, CREAM, count=84)
    stem = at(28, 61.4, 9.9)
    c.tube(at(28, 34.1, 1.36), stem, 0.56, (168, 162, 154), optics.SILVER, 16)
    for j in range(19):
        phi = math.pi * ((j + 0.5) / 19 - 0.5)
        ring = math.ceil(39 * math.cos(phi))
        for k in range(ring):
            a = math.tau * k / ring
            n = (math.cos(a) * math.cos(phi), math.sin(phi), math.sin(a) * math.cos(phi))
            pt = tuple(p + 2.41 * d for p, d in zip(stem, n))
            c.dot(
                pt, (0.27, 0.27, 0.27), shade(RUBY, 0.78 + 0.28 * n[1]), normal=n, material=optics.LACQUER
            )
    c.dot(at(27.34, 62.52, 12.1), (0.48, 0.3, 0.26), PEARL, material=optics.LIGHT)

    # Each side has a brass vent grille. The rear service door and both
    # side walls have matching frames even in a view from behind the bank.
    for side in (-1, 1):

        def point(u, h):
            return x + side * 32.6, h, z - face * u

        for (u, h), (a, b) in zip(
            [(2, 3), (30, 3), (30, 82), (2, 82)], [(30, 3), (30, 82), (2, 82), (2, 3)]
        ):
            c.rod(point(u, h), point(a, b), 0.45, GILT, optics.GOLD, (side, 0, 0), pitch=1.62)
        for h in range(36, 58, 3):
            c.rod(point(7, h), point(25, h), 0.85, INK, optics.IRON, (side, 0, 0), pitch=1.25)
            c.rod(
                point(7, h + 0.47), point(25, h + 0.47), 0.42, BRASS, optics.GOLD, (side, 0, 0), pitch=1.25
            )
    for u in (-28, 28):
        c.rod(at(u, 4, -32.7), at(u, 81, -32.7), 0.59, BRASS, optics.GOLD, (0, 0, -face))
    for h in (4, 61, 81):
        c.rod(at(-28, h, -32.7), at(28, h, -32.7), 0.59, BRASS, optics.GOLD, (0, 0, -face))


def die(c, x, z, angle, dye, pip, faces, *, rolling=False):
    """Carved billiard ivory and oxblood lacquer with brass-ringed pips."""
    h0 = 0 if rolling else 40.22
    ca, sa = math.cos(angle), math.sin(angle)

    def turn(p):
        u, h, v = p
        return ca * u - sa * v, h, sa * u + ca * v

    def add(p, axes, n, d, finish=optics.LACQUER):
        u, h, v = turn(p)
        c.dot((x + u, h + h0, z + v), axes, d, quat=yaw(angle), material=finish, normal=turn(n))

    if not rolling:
        c.foot(x, 34.64, z, 6.1, 6.1)
    steps = 80 if rolling else 42
    delta = 11.2 / steps
    rim = 64 if rolling else 32
    for axis, count in enumerate(faces):
        for side in (-1, 1):
            number = count if side == 1 else 7 - count

            def local(u, v, w):
                return [(w * side, u, v), (u, w * side, v), (u, v, w * side)][axis]

            def ellipsoid(r, t):
                return tuple(abs(q) for q in local(r, r, t))

            pips = [(0, 0)] if number % 2 else []
            if number >= 2:
                pips += [(-3, -3), (3, 3)]
            if number >= 4:
                pips += [(-3, 3), (3, -3)]
            if number == 6:
                pips += [(-3, 0), (3, 0)]
            for i in range(steps):
                for j in range(steps):
                    u, v = delta * (i + 0.5) - 5.6, delta * (j + 0.5) - 5.6
                    if any((u - a) ** 2 + (v - b) ** 2 < 0.97**2 for a, b in pips):
                        continue
                    at = local(u, v, 5.6)
                    inset = [max(-4.04, min(4.04, a)) for a in at]
                    diff = [a - b for a, b in zip(at, inset)]
                    length = math.hypot(*diff)
                    n = [a / length for a in diff]
                    surface = [a + 1.56 * b for a, b in zip(inset, n)]
                    bevel = 1 - abs(n[axis])
                    tone = 0.83 + 0.12 * n[1] + 0.06 * n[0] - 0.4 * bevel - 0.055 * (v / 5.6) ** 2
                    if dye == PEARL:
                        tone -= 0.06
                    add(surface, ellipsoid(delta * 0.74, delta * 0.27), n, shade(dye, tone))
            normal = local(0, 0, 1)
            for a, b in pips:
                # The body is cut away here. Several concentric rings
                # follow the side of the bore and a concave enamel centre.
                def ring(radius, w, width, samples, d, finish):
                    for j in range(samples):
                        phi = math.tau * j / samples
                        u, v = math.cos(phi), math.sin(phi)
                        pt = local(a + u * radius, b + v * radius, w)
                        add(
                            pt,
                            ellipsoid(width, 0.4 * width),
                            normal,
                            shade(d, 0.91 + 0.16 * v - 0.06 * u),
                            finish,
                        )

                ring(0.995, 5.608, 0.091, rim, GILT, optics.GOLD)
                ring(0.95, 5.645, 0.048, 64, CREAM, optics.GOLD)
                ring(0.86, 5.601, 0.072, rim, INK, optics.ENAMEL)
                ring(0.805, 5.51, 0.078, rim, BRASS, optics.GOLD)
                levels = 6 if rolling else 3
                for j in range(levels):
                    r = (j + 0.5) / levels
                    tint = shade(pip, 1.12 - 0.29 * r * r)
                    ring(
                        0.785 * r,
                        5.416 + 0.067 * r * r,
                        0.58 / levels,
                        round(math.tau * (j + 0.5)),
                        tint,
                        optics.STAIN,
                    )
                add(local(a - 0.33, b + 0.39, 5.54), ellipsoid(0.118, 0.07), normal, CREAM, optics.LIGHT)


def aces(c, x, z):
    for side in (-1, 1):
        u = x + side * 10.4
        # Standing cards on the brass rest, with the suit echoed at both corners.
        c.tile((u - 9.3, 36, z), (18.6, 0, 0), (0, 25.6, 0), 0.38, PEARL, optics.LINEN, (0, 0, -1))
        c.tile(
            (u - 9.3, 36, z + 0.6),
            (18.6, 0, 0),
            (0, 25.6, 0),
            0.49,
            (115, 21, 32),
            optics.VELVET,
            (0, 0, 1),
        )
        for k in range(-6, 7):
            t = k / 3.5
            for sign in (-1, 1):

                def end(d):
                    return u + 9 * d, 48.8 + 12 * (d + t) * sign, z + 0.84

                c.rod(
                    end(max(-1, -1 - t)), end(min(1, 1 - t)), 0.12, GILT, optics.GOLD, (0, 0, 1), pitch=0.45
                )
        color = INK if side < 0 else RUBY

        def draw(path, width):
            for (a, b), (d, e) in zip(path, path[1:]):
                c.rod(
                    (u + a, b, z - 0.33),
                    (u + d, e, z - 0.33),
                    width,
                    color,
                    optics.ENAMEL,
                    (0, 0, -1),
                    pitch=0.28,
                )

        for k in (-1, 1):
            for path in [[(-1.38, 0), (0, 3.43), (1.38, 0)], [(-1, 0.86), (1, 0.86)]]:
                draw([((a - 6.53) * k, 48.8 + (b + 7.47) * k) for a, b in path], 0.265)
        for i in range(-40, 41):
            y = i * 0.15
            width = (6.12 - abs(y)) * 0.81
            if side < 0:
                if y >= -0.7:
                    width = (6.12 - y) * 0.73
                else:
                    r = math.sqrt(max(0, 2.5**2 - (y + 0.7) ** 2))
                    if r:
                        for sign in (-1, 1):
                            draw([(sign * 2.46 - r, 48.8 + y), (sign * 2.46 + r, 48.8 + y)], 0.15)
                    width = 0.53 + 0.125 * max(0, -y - 2) ** 2
            draw([(-width, 48.8 + y), (width, 48.8 + y)], 0.14)
    for k in (-1, 1):
        v = z + 1.6 * k
        c.foot(x, 34.66, v, 19, 2.4)
        c.tube((x - 23, 36, v), (x + 23, 36, v), 1.37, GILT, optics.GOLD, 18)
        c.tube((x + k * 21.1, 35.2, v), (x + k * 21.1, 48.8, v), 0.67, BRASS, optics.GOLD)


# Same clockwise sequence as the single-zero table in web/parlor-art.js.
POCKETS = [
    0,
    32,
    15,
    19,
    4,
    21,
    2,
    25,
    17,
    34,
    6,
    27,
    13,
    36,
    11,
    30,
    8,
    23,
    10,
    5,
    24,
    16,
    33,
    1,
    20,
    14,
    31,
    9,
    22,
    18,
    29,
    7,
    28,
    12,
    35,
    3,
    26,
]
DIGITS = [
    [(0, 0), (0, 2), (1, 2), (1, 0), (0, 0)],
    [(0.17, 1.67), (0.6, 2), (0.6, 0)],
    [(0, 2), (1, 2), (1, 1), (0, 1), (0, 0), (1, 0)],
    [(0, 2), (1, 2), (1, 1), (0.2, 1), (1, 1), (1, 0), (0, 0)],
    [(0, 2), (0, 1), (1, 1), (1, 2), (1, 0)],
    [(1, 2), (0, 2), (0, 1), (1, 1), (1, 0), (0, 0)],
    [(1, 2), (0, 2), (0, 0), (1, 0), (1, 1), (0, 1)],
    [(0, 2), (1, 2), (0.27, 0)],
    [(0, 0), (0, 2), (1, 2), (1, 0), (0, 0), (0, 1), (1, 1)],
    [(0, 0), (1, 0), (1, 2), (0, 2), (0, 1), (1, 1)],
]


def wheel(c, x, z, *, spinning=False):
    turning(
        c,
        x,
        [(34.7, 28), (36, 28.6), (38.4, 28.2), (39.03, 27.6), (39.1, 25.6), (38.6, 24.9)],
        (112, 39, 20),
        optics.LACQUER,
        z,
    )
    for r, h in ((28.68, 36.1), (28.47, 37.44), (27.6, 39.07), (25.2, 39.08), (20.5, 38.7), (15, 38.7)):
        circlet(c, x, h, z, r, r, 0.21, GILT, count=240)
    for i, number in enumerate(POCKETS):
        a = math.tau * i / 37

        def point(r, h, offset=0):
            angle = a + offset
            return (x + r * math.sin(angle), h, z + r * math.cos(angle))

        dye = GREEN if number == 0 else RUBY if i % 2 else INK
        for k in range(16):
            offset = (k - 7.5) * math.tau / (16 * 37)
            c.rod(
                point(15, 38.5, offset),
                point(25, 38.5, offset),
                0.177,
                dye,
                optics.ENAMEL,
                (0, 1, 0),
                pitch=0.56,
            )
        t = math.pi / 37
        c.rod(point(15, 38.8, t), point(20.7, 38.8, t), 0.14, GILT, optics.GOLD, (0, 1, 0), pitch=0.6)
        label = str(number)
        for j, digit in enumerate(label):
            path = [
                point(21.48 + v * 1.28, 38.83, (u - 0.5 + 1.48 * (j - (len(label) - 1) / 2)) / 22)
                for u, v in DIGITS[int(digit)]
            ]
            for a0, a1 in zip(path, path[1:]):
                c.rod(a0, a1, 0.102, PEARL, optics.LIGHT, (0, 1, 0), pitch=0.26)
    if not spinning:
        pearl(c, x + 4.2, z - 17.4)
    turning(
        c,
        x,
        [(38.5, 15), (39.5, 10), (40.8, 9), (41.3, 7), (41.6, 4), (42.1, 3.75)],
        (120, 41, 24),
        optics.LACQUER,
        z,
    )
    turning(
        c,
        x,
        [(41.7, 3.91), (42.4, 4), (43.64, 2.54), (45.8, 1.18), (47, 2.09), (48.1, 0.94), (48.6, 0)],
        GILT,
        optics.GOLD,
        z,
    )
    # Inlaid brass star around the spindle. Keep it below the handle.
    for i in range(24):
        angle = math.tau * i / 24

        def radial(r, h, t):
            return (x + r * math.sin(angle + t), h, z + r * math.cos(angle + t))

        outer = radial(13.61 if i % 2 == 0 else 11.45, 39.33, 0)
        for s in (-1, 1):
            c.rod(radial(9.38, 40.71, s * 0.071), outer, 0.091, GILT, optics.GOLD, (0, 1, 0), pitch=0.32)
    for h, r in ((39.77, 10), (40.87, 8.98), (41.71, 4.36), (42.51, 3.98)):
        circlet(c, x, h, z, r, r, 0.12, CREAM, count=192)
    for a in (0.51, 0.51 + math.pi / 2):
        dx, dz = 8.34 * math.sin(a), 8.34 * math.cos(a)
        c.tube((x - dx, 45, z - dz), (x + dx, 45, z + dz), 0.47, GILT, optics.GOLD)
        for sign in (-1, 1):
            c.dot((x + dx * sign, 45, z + dz * sign), (0.91, 0.91, 0.91), GILT, material=optics.GOLD)


def pearl(c, x, z):
    c.foot(x, 38.88, z, 1.05, 1.05, 0.58)
    for i in range(18):
        angle = math.pi * ((i + 0.5) / 18 - 0.5)
        r = 1.24 * math.cos(angle)
        steps = math.ceil(math.tau * r / 0.25)
        for j in range(steps):
            a = math.tau * j / steps
            nx, ny, nz = math.sin(a) * r / 1.24, math.sin(angle), math.cos(a) * r / 1.24
            tint = shade(PEARL, 0.76 + 0.25 * ny - 0.17 * nx)
            c.dot(
                (x + 1.24 * nx, 39.82 + 1.24 * ny, z + 1.24 * nz),
                (0.18, 0.18, 0.18),
                tint,
                material=optics.LACQUER,
                normal=(nx, ny, nz),
            )
    c.dot((x - 0.41, 41.06, z + 0.27), (0.27, 0.19, 0.29), PEARL, material=optics.LIGHT)


class DisplayWheel(Cabinet):
    """A tilted instrument in brass trunnions for the low deck camera.

    Centre, normal and covariance must all turn together. Light the result
    in map space so it picks up the same lanterns as the baize below.
    """

    def __init__(self, cloud, x, z):
        self.cloud = cloud
        self.x, self.z = x, z
        angle = math.radians(42)
        self.s, self.c = math.sin(angle), math.cos(angle)
        self.a, self.b = math.sin(angle / 2), math.cos(angle / 2)

    def rotate(self, x, h, z):
        return x, self.c * h + self.s * z, self.c * z - self.s * h

    def dot(self, xyz, radii, color, alpha=0.98, quat=(0, 0, 0), material=None, normal=None):
        u, h, v = xyz
        dx, dh, dz = self.rotate(u, h - 34.7, v)
        # Left-multiply by the X rotation in SPZ's right-handed frame.
        i, j, k = quat
        w = math.sqrt(max(0, 1 - i * i - j * j - k * k))
        a, b = self.a, self.b
        rot = (a * w + b * i, b * j - a * k, b * k + a * j)
        if b * w - a * i < 0:
            rot = tuple(-r for r in rot)
        n = self.rotate(*(normal or (0, 1, 0)))
        self.cloud.dot((self.x + dx, 54.5 + dh, self.z + dz), radii, color, alpha, rot, material, n)


def display(c, x, z):
    wheel(DisplayWheel(c, x, z), 0, 0)
    for s in (-1, 1):
        px = x + s * 30.6
        c.foot(px, 34.77, z, 3.1, 4.44)
        turning(
            c,
            px,
            [
                (34.91, 3.33),
                (35.96, 3.31),
                (36.94, 1.45),
                (51.8, 1.17),
                (53.04, 2),
                (55.72, 2),
                (57.26, 0.63),
                (57.67, 0),
            ],
            GILT,
            optics.GOLD,
            z,
        )
        c.tube((x + s * 26.8, 55.2, z), (px, 55.2, z), 1.08, BRASS, optics.GOLD)
        for d in (-1, 1):
            c.rod((px, 35, z + d * 7.4), (px, 45.6, z), 0.38, BRASS, optics.GOLD, (s, 0, 0))
    c.foot(x, 34.75, z, 19, 9.2, 0.44)


def table(c, x, z, game):
    # Raised veneer over the exposed edge of the stock key shelf.
    for h, r in ((31.1, 0.28), (29.5, 0.12), (23.15, 0.19), (20.76, 0.22)):
        for i in range(6):
            t = i / 5
            c.rod(
                (x - 63, h + (t - 0.5) * r * 2, z - 33),
                (x + 63, h + (t - 0.5) * r * 2, z - 33),
                r * 0.277,
                shade(GILT, 0.7 + 0.3 * t),
                optics.GOLD,
                (0, 0, -1),
                pitch=1.44,
            )
    for side in (-1, 1):
        c.tube(
            (x + side * 31.7, 34.57, z - 31.7),
            (x + side * 31.7, 34.57, z + 31.7),
            0.46,
            GILT,
            optics.GOLD,
            20,
        )
        c.tube(
            (x - 31.7, 34.57, z + side * 31.7),
            (x + 31.7, 34.57, z + side * 31.7),
            0.46,
            GILT,
            optics.GOLD,
            20,
        )

    c.tile((x - 32, 34.49, z - 32), (64, 0, 0), (0, 0, 64), 0.77, (19, 78, 66), optics.VELVET, (0, 1, 0))
    for side in (-1, 1):
        # Side rails and the house rack stay clear of the playable centre.
        c.tile(
            (x + side * 32, 32.43, z - 32),
            (side * 32, 0, 0),
            (0, 0, 64),
            0.94,
            (86, 34, 35),
            optics.LEATHER,
            (0, 1, 0),
        )
        for u in (34, 61):
            c.tube((x + side * u, 32.82, z - 31), (x + side * u, 32.82, z + 31), 0.5, GILT, optics.GOLD)
        for i, dye in enumerate((GREEN, RUBY, INK)):
            u, v = (x + (40 + 7.4 * i) * side, z + side * 9)
            c.foot(u, 32.68, v, 2.6, 2.6)
            for j in range(9 + (i + side) % 4 * 3):
                chip(c, u, 33.13 + j * 0.64, v, dye)
    if game == "dice":
        die(c, x - 8.04, z - 5, -0.38, PEARL, RUBY, (4, 6, 2))
        die(c, x + 8.25, z + 1.93, 0.53, RUBY, PEARL, (2, 3, 1))
    elif game == "war":
        aces(c, x, z)
    elif game == "roulette":
        display(c, x, z)
    else:
        raise ValueError(game)


class Fitting(Cabinet):
    """Bound one instrument including the falloff of the widest splat."""

    def __init__(self, x, z):
        super().__init__(1891, "promenade", (x, z))
        self.radius = 0

    def dot(self, xyz, radii, *args, **kwargs):
        # The painter uses sqrt(2 log 510) standard deviations. Round
        # outward for log-scale quantisation (1/16) and 1/64 positions.
        distance = math.hypot(xyz[0] - self.origin[0], xyz[2] - self.origin[1])
        self.radius = max(self.radius, distance + 3.67 * max(radii) + 0.02)
        super().dot(xyz, radii, *args, **kwargs)


def furnish(ship):
    lamps = list(fixtures(ship))
    for door in ship.places:
        name = door.get("parlor")
        if not name:
            continue
        fittings = []
        for station in ship.stations:
            if station["parlor"] != name:
                continue
            x, y = station["x"], station["y"]
            key = station["game"]
            if key == "slots":
                face = 1 if station["face"] == 180 else -1
                y -= 73 if face == 1 else -76
                key += f"-{len(fittings) + 1:02d}"
                cloud = Fitting(x, y)
                cabinet(cloud, ship, station)
                cloud.lights.append((x, 73, y + face * 19, 0.64, 0.44, 0.24, 59))
                width = 34
            else:
                y += 72
                cloud = Fitting(x, y)
                table(cloud, x, y, key)
                width = 64
            cloud.lights.extend(
                p for p in lamps if abs(p[0] - x) <= width + p[6] and abs(p[2] - y) <= 34 + p[6]
            )
            asset = door["engine"] + "-" + key
            cloud.write("deck/" + asset)
            fittings.append([asset, x, y, width, len(cloud.alphas), math.ceil(cloud.radius)])
        if fittings:
            yield [door["x"], door["y"], fittings]


if __name__ == "__main__":
    rooms = list(furnish(palace()))
    (optics.OUT / "fittings.js").write_text(
        "// Generated by doom/lantern/reels.py. Room centre and fittings.\n"
        "// Each row gives the key, east, north, half-width, SH4 count and bounding radius.\n"
        "export const parlors = [\n"
        + "".join(
            f"  [{x}, {z}, [\n" + "".join("    " + json.dumps(row) + ",\n" for row in rows) + "  ]],\n"
            for x, z, rows in rooms
        )
        + "];\n"
    )
