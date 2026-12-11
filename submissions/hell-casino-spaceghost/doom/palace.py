"""Author the palace packet in 32-unit bays. Heights and coordinates are Doom units."""

from dataclasses import dataclass, replace
from itertools import groupby
import struct

BAY = 32


@dataclass(frozen=True)
class Finish:
    floor: str
    top: str
    wall: str
    height: int
    light: int
    step: int = 0
    tag: int = 0
    special: int = 0
    walk: bool = True

    def alter(self, **changes):
        return replace(self, **changes)


cabin = Finish("HCPARQ", "HCCOFF", "WOOD10", 192, 184)
carpet = cabin.alter(floor="HCRUNNER", height=272, light=208)
arcade = cabin.alter(floor="HCTILE", wall="PANEL3", height=144)
garden = cabin.alter(floor="HCTILE", top="HCGLASS", wall="ROCK5", height=224, light=232)
veranda = cabin.alter(
    floor="HCPLANK", top="F_SKY1", wall="CEMENT6", height=256, light=176
)
gallery = cabin.alter(floor="HCPARQ", wall="ROCK4", height=160, light=216)
opera = carpet.alter(wall="ROCKRED2", light=208)
engine = cabin.alter(floor="HCIRON", top="HCIRON", wall="METAL2", height=192, light=176)
private = cabin.alter(floor="HCDAMASK", wall="PANEL4", height=128, light=192)


class Packet:
    def __init__(self):
        self.grid = {}
        self.things = [
            (0, -165, 90, 1, 7),
            (-48, -192, 90, 2, 7),
            (48, -192, 90, 3, 7),
            (96, -192, 90, 4, 7),
            (0, -256, 90, 11, 7),
        ]
        self.places = []

    def rect(self, x0, y0, x1, y1, finish):
        assert not any(n % BAY for n in (x0, y0, x1, y1)) and x1 > x0 and y1 > y0
        for y in range(y0 // BAY, y1 // BAY):
            for x in range(x0 // BAY, x1 // BAY):
                if finish is None:
                    self.grid.pop((x, y), None)
                else:
                    self.grid[x, y] = finish

    def thing(self, x, y, kind, angle=90):
        self.things.append((x, y, angle, kind, 7))

    def place(self, tag, name, x, y, face=0):
        self.places.append(dict(tag=tag, name=name, x=x, y=y, face=face))

    def marker(self, tag, title, x, y, finish, face=0):
        self.rect(
            x - 64,
            y - 64,
            x + 64,
            y + 64,
            finish.alter(tag=tag, floor="HCSEAL" if tag >= 203 else finish.floor),
        )
        self.place(tag, title, x, y, face)


def palace():
    p = Packet()
    r = p.rect
    # Covered cross galleries and paired outside guards join both ends of the packet.
    for y in (-2048, -320, 1536):
        r(-2688, y, 2688, y + 320, arcade)
    for x in (-2688, 2368):
        r(x, -2464, x + 320, 2272, veranda)
    for y in (-2464, 2016):
        r(-2688, y, 2688, y + 256, veranda)
    # Long passenger cabin with a higher skylighted nave and seven separate gas chandeliers.
    r(-640, -1856, 640, 2656, cabin)
    r(-224, -1664, 224, 2528, carpet)
    for y in (-1280, -800, -320, 384, 864, 1344, 1824):
        r(-192, y, 192, y + 128, carpet.alter(top="HCGLASS", height=320, light=240))
        p.thing(0, y + 64, 59)
        for x in (-512, 480):
            r(
                x - 32,
                y,
                x + 64,
                y + 96,
                cabin.alter(top="HCGILT", height=116, light=192),
            )
            r(x, y + 32, x + 32, y + 64, None)
    # Gaming rotunda is deliberately an easy walk from the gangway.
    r(-992, -384, 992, 384, cabin.alter(height=224))
    r(-160, -352, 160, 384, carpet.alter(tag=1))
    for x, tag, title, flat, wall in [
        (-320, 101, "Hold’em Keep", "HCFELT", "CEMENT2"),
        (320, 102, "Five-Card Front", "HCVELVET", "CEMENT3"),
    ]:
        r(
            x - 160,
            -96,
            x + 160,
            96,
            cabin.alter(
                floor=flat, wall=wall, step=36, height=224, tag=tag, walk=False
            ),
        )
        for a in (x - 160, x + 128):
            for b in (-96, 64):
                r(a, b, a + 32, b + 32, cabin.alter(height=224))
        r(
            x - 128,
            -64,
            x + 128,
            64,
            cabin.alter(
                floor=flat, wall="WOOD10", step=40, height=224, tag=tag, walk=False
            ),
        )
        p.place(tag, title, x, 0)
        p.thing(x, 144, 35, 270)
    r(
        -864,
        -64,
        -672,
        64,
        cabin.alter(
            floor="HCFELT", wall="CEMENT2", step=35, height=224, tag=103, walk=False
        ),
    )
    p.place(103, "The Widow’s Twenty-One", -768, 0)
    # The two transoms frame a clear, full-height view down the main aisle.
    for start in (-512, 128):
        for j, pane in enumerate(("MARBLE1", "MARBLE2", "MARBLE3")):
            x = start + j * 128
            r(
                x,
                288,
                x + 128,
                320,
                cabin.alter(
                    step=128,
                    height=224,
                    wall=pane,
                    floor="HCBRASS",
                    light=228,
                    walk=False,
                ),
            )
        p.thing(start + 24, 254, 44)
        p.thing(start + 360, 254, 44)
    for y in (-960, 864, 1824):
        for x in (-176, 176):
            p.thing(x, y, 44)
    for x, tag, title in [
        (-704, 201, "Passage to the next salon"),
        (704, 202, "Mirror passage"),
    ]:
        p.marker(tag, title, x, 288, arcade)
    p.marker(203, "The comp bell", 0, 480, carpet)
    # Port side. A concert salon and portrait gallery open on the covered promenade.
    r(-2368, 192, -960, 1504, opera)
    r(-2048, 0, -1664, 256, arcade)
    r(-2208, 1440, -1824, 1696, arcade)
    r(-1152, 960, -544, 1184, arcade)
    for j in range(4):
        r(
            -2272 + j * 64,
            576,
            -2208 + j * 64,
            1248,
            opera.alter(step=48 - j * 12, wall="WOOD10", height=208),
        )
    r(-2368, 576, -2272, 1248, opera.alter(step=48, wall="ROCKRED2", height=208))
    # Grand piano in two sections, with an ivory keyboard at the lip of its dais.
    r(
        -2240,
        800,
        -2112,
        1024,
        opera.alter(step=88, walk=False, wall="BLAKWAL1", floor="HCIRON"),
    )
    r(
        -2112,
        832,
        -2080,
        992,
        opera.alter(step=72, walk=False, wall="PANEL5", floor="HCKEYS"),
    )
    p.marker(301, "The Orpheum", -1824, 928, opera, 270)
    r(-2368, -1632, -992, -448, gallery)
    r(-2112, -512, -1856, -192, arcade)
    r(-1504, -1856, -1248, -1568, arcade)
    r(-1120, -1184, -576, -928, arcade)
    for x in (-2080, -1792, -1504):
        r(x, -1568, x + 64, -1312, gallery.alter(height=104, wall="PANEL3"))
    p.marker(302, "Portrait Gallery", -1792, -896, gallery, 180)
    # Starboard winter garden, etched glass, fern beds and a tiled viewing walk.
    r(992, 224, 2368, 1504, garden)
    r(1504, 0, 1824, 288, arcade)
    r(1856, 1440, 2112, 1696, arcade)
    r(512, 832, 1088, 1056, arcade)
    for x in (1248, 2016):
        for y in (576, 1120):
            r(
                x - 96,
                y - 64,
                x + 128,
                y + 96,
                garden.alter(step=32, walk=False, floor="HCFELT", wall="WOOD10"),
            )
            p.thing(x, y, 30)
    p.marker(303, "Heron Conservatory", 1632, 928, garden, 90)
    # Aft dining room, long linen tables and the purser’s gilt strongroom.
    r(992, -1632, 2368, -448, cabin.alter(floor="HCDAMASK", wall="PANEL3"))
    r(1664, -512, 1952, -192, arcade)
    r(1248, -1856, 1568, -1568, arcade)
    r(512, -1216, 1088, -928, arcade)
    for x in (1312, 1920):
        r(
            x,
            -1312,
            x + 192,
            -736,
            cabin.alter(step=34, walk=False, floor="HCLINEN", wall="WOOD10"),
        )
        for y in (-1216, -864):
            p.thing(x + 96, y, 34)
    p.marker(304, "Silver Service", 1696, -1056, cabin, 90)
    # Boiler gallery, brass gauge boards and descending grates beneath the stern.
    r(-1216, -2752, 1216, -2080, engine)
    r(-704, -2112, -416, -1952, engine)
    r(416, -2112, 704, -1952, engine)
    for i in range(3):
        r(-512, -2560 - i * 64, 512, -2496 - i * 64, engine.alter(step=-12 * (i + 1)))
    for x in (-864, 704):
        r(x, -2592, x + 192, -2208, engine.alter(step=96, walk=False, floor="HCBRASS"))
    p.marker(305, "Paddlewheel Gallery", 0, -2368, engine, 180)
    # The prow rises in four broad flights to the pilot's chart table.
    r(-512, 2496, 512, 3328, private.alter(wall="BROWN96", height=208))
    for i in range(4):
        r(-512, 2496 + i * 64, 512, 2560 + i * 64, cabin.alter(step=12 * i))
    wheel = private.alter(step=48, wall="BROWN96", height=208, light=224)
    r(-512, 2752, 512, 3328, wheel)
    p.marker(306, "Pilothouse", 0, 3040, wheel)
    r(-224, 3200, 224, 3264, wheel.alter(step=84, floor="HCCHART", walk=False))
    # Unlisted bridal cabin. The service passage doubles back behind the portraits.
    r(-1248, -1536, -1088, -320, private)
    r(-1120, -1536, -736, -1376, private)
    r(-896, -1696, -736, -1376, private)
    r(-1024, -1824, -704, -1632, private.alter(wall="ROCKRED1", special=9))
    p.marker(
        307, "Cabin Zero", -864, -1728, private.alter(wall="ROCKRED1", special=9), 180
    )
    # Riverfront smoking lounges and a southern entrance for each outside walk.
    for x in (-2544, 2496):
        p.thing(x, 1344, 2028)
        p.thing(x, -1408, 2028)
    for x, y in [
        (-544, -640),
        (544, -640),
        (-544, 720),
        (544, 720),
        (-1632, 1344),
        (1824, -1408),
        (0, 3152),
        (0, -2624),
    ]:
        p.thing(x, y, 35, 270)
    # Matching threshold corridors. Their stair wells are a full deck apart on the disk.
    # The boarding stair never acquires a fourth-floor sign.
    stair = cabin.alter(wall="CEMENT5", floor="HCRUNNER", height=192)
    for north in (False, True):
        sign = 1 if north else -1

        def wing(x0, near, x1, far, style):
            a, b = sorted((sign * near, sign * far))
            r(x0, a, x1, b, style)

        wing(-1664, 2688, 1664, 3456, veranda)
        wing(-1920, 2880, -1504, 3264, veranda)
        wing(1504, 2880, 1920, 3264, veranda)
        wing(-448, 2688, 448, 3456, cabin.alter(wall="CEMENT6", height=224))
        wing(-256, 3328, 256, 3584, stair)
        for i in range(6):
            h = i * 8 if north else (5 - i) * 8
            wing(-224, 3456 + 32 * i, 224, 3488 + 32 * i, stair.alter(step=h))
        wing(
            -224,
            3648,
            224,
            3744,
            stair.alter(tag=452 if north else 451, step=40 if north else 0),
        )
        wing(-224, 3744, 224, 3872, stair.alter(step=40 if north else 0, light=184))
        p.thing(0, sign * 3680, 14, 270 if north else 90)
        p.thing(-160, sign * 3552, 34)
        p.thing(160, sign * 3552, 34)
        for x in (-2112, 1760):
            wing(x, 2112, x + 352, 3040, veranda)
        for x in (-1280, -768, 768, 1280):
            p.thing(x, sign * 3008, 2028)
        for x in (-1440, 864):
            wing(
                x, 3140 // 32 * 32, x + 512, 3392, cabin.alter(top="HCCOFF", height=160)
            )
            for dx in (0, 480):
                wing(x + dx, 3168, x + dx + 32, 3200, None)
                wing(x + dx, 3328, x + dx + 32, 3360, None)
            wing(
                x + 96,
                3312 // 32 * 32,
                x + 416,
                3360,
                private.alter(step=28, walk=False, height=160),
            )
    p.place(401, "The grand stair", 0, 3824, 0)
    p.place(402, "The return stair", 0, -3824, 180)
    p.place(403, "Moonlight promenade", 1184, 3104, 90)
    # Wrap the open-air guards in a low gunwale and a recessed sky sector for a real horizon.
    edge = veranda.alter(step=20, walk=False, floor="HCGILT", wall="WOOD10")
    water = veranda.alter(step=-96, height=-88, walk=False, floor="HCWATER")
    for (x, y), style in list(p.grid.items()):
        if style != veranda:
            continue
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            if (x + dx, y + dy) not in p.grid:
                p.grid[x + dx, y + dy] = edge
    for (x, y), style in list(p.grid.items()):
        if style != edge:
            continue
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            if (x + dx, y + dy) not in p.grid:
                p.grid[x + dx, y + dy] = water
    # Roster shares its native Doom coordinates with the coin targeting code.
    p.staff = []
    roster = [
        # Retain existing staff identifiers when adding members at the end.
        (
            -320,
            144,
            35,
            "Lucien, maître d’hôtel",
            "I had the felt brushed for you, darlin’.",
        ),
        (
            320,
            144,
            35,
            "Etienne, table steward",
            "Your usual chair. Mind the loose tooth in the arm.",
        ),
        (80, 480, 31, "Baptiste, the purser", "Your key, sugar. Still warm."),
        (
            -1800,
            1040,
            32,
            "Madame Celeste",
            "The piano plays beautifully since we buried the pianist.",
        ),
        (
            -1730,
            -1000,
            32,
            "Madame Celeste",
            "Oh, I know your face. We’ve had it framed.",
        ),
        (
            1740,
            960,
            31,
            "Beau, the conservatory porter",
            "The magnolias only open after the dinner bell.",
        ),
        (
            1790,
            -1090,
            33,
            "Augustin, silver service",
            "How kind. I’ll lay one more place.",
        ),
        (
            110,
            -2390,
            31,
            "Baptiste, the engineer",
            "She draws hardly any water for a boat this deep.",
        ),
        (110, 3072, 35, "The soundings master", "Still no bottom, sweetheart."),
        (
            -864,
            -1800,
            33,
            "The midnight valet",
            "I pressed your things while you were away.",
        ),
        (
            1256,
            3100,
            33,
            "Augustin, promenade service",
            "Take my wrap. The river knows a chill.",
        ),
        (
            130,
            3632,
            31,
            "The landing porter",
            "Third floor, darlin’. Just one more flight.",
        ),
    ]
    roster.append(
        (
            -768,
            115,
            32,
            "Madame Celeste, the widow",
            "Pull up a chair, sugar. I only collect what you leave on the felt.",
        )
    )
    p.things = [t for t in p.things if t[3] != 35]
    for x, y, kind, title, thanks in roster:
        p.thing(x, y, kind, 270)
        p.staff.append(dict(x=x, y=y, name=title, thanks=thanks))
    return p


def rectangles(grid):
    """Convex sectors also give the ray tracer unambiguous floors around piers and wells."""
    pending = dict(grid)
    sectors = []
    indices = {}
    for x, y in sorted(grid, key=lambda q: (q[1], q[0])):
        if (x, y) not in pending:
            continue
        style = pending[x, y]
        w = 1
        h = 1
        while pending.get((x + w, y)) == style:
            w += 1
        while all(pending.get((xx, y + h)) == style for xx in range(x, x + w)):
            h += 1
        index = len(sectors)
        sectors.append(style)
        for yy in range(y, y + h):
            for xx in range(x, x + w):
                indices[xx, yy] = index
                del pending[xx, yy]
    return sectors, indices


def geometry(p):
    sectors, ids = rectangles(p.grid)
    vertices = {}
    sides = []
    lines = []
    runs = {}

    def vertex(pt):
        return vertices.setdefault(pt, len(vertices))

    def side(s, mid, other, offset):
        trim = sectors[other].wall if other is not None else "PANEL3"
        sides.append((offset, 0, "PANEL8", trim, mid, s))
        return len(sides) - 1

    for (x, y), s in ids.items():
        # Front / right side of each edge. All shared vertices are split at sector junctions.
        for axis, base, k, d, n in [
            ("v", x, y, 1, (x - 1, y)),
            ("h", y + 1, x, 1, (x, y + 1)),
            ("v", x + 1, y, -1, (x + 1, y)),
            ("h", y, x, -1, (x, y - 1)),
        ]:
            other = ids.get(n)
            if other == s or (other is not None and s > other):
                continue
            wall = sectors[s].wall if other is None else "-"
            mid = k * BAY + BAY // 2
            if other is None and sectors[s].wall == "ROCK4":
                wall = (
                    "ROCKRED1"
                    if (k // 4) % 4 == 1
                    else "ROCK4" if (k // 4) % 4 == 3 else "WOOD10"
                )
            if other is None and sectors[s].wall == "ROCKRED2" and axis == "h":
                wall = "WOOD10"
            exit_switch = axis == "h" and base * BAY == 3328 and -64 <= mid < 64
            if exit_switch:
                wall = "SW1WOOD"
            key = (axis, base, d, s, other, wall, 11 if exit_switch else 0)
            runs.setdefault(key, []).append(k)
    for (axis, base, d, s, other, wall, action), segments in runs.items():
        for _, g in groupby(enumerate(sorted(segments)), lambda v: v[1] - v[0]):
            group = list(g)
            lo = group[0][1] * BAY
            hi = (group[-1][1] + 1) * BAY
            a, b = (lo, hi) if d == 1 else (hi, lo)
            A, B = (
                ((base * BAY, a), (base * BAY, b))
                if axis == "v"
                else ((a, base * BAY), (b, base * BAY))
            )
            offset = (a * d) % 128
            tag = 0
            if axis == "h" and abs(base * BAY) == 3744 and other is not None:
                action = 97
                tag = 451 if base > 0 else 452
                if (B[0] > A[0]) != (base > 0):
                    A, B = B, A
                    lines.append(
                        (
                            vertex(A),
                            vertex(B),
                            4,
                            action,
                            tag,
                            side(other, "-", s, 0),
                            side(s, "-", other, 0),
                        )
                    )
                    continue
            lines.append(
                (
                    vertex(A),
                    vertex(B),
                    1 if other is None else 4,
                    action,
                    tag,
                    side(s, wall, other, offset),
                    65535 if other is None else side(other, "-", s, (-b * d) % 128),
                )
            )
    return vertices, sides, lines, sectors


def navigation(p):
    cells = [q for q, s in p.grid.items() if s.walk]
    x0 = min(x for x, y in cells)
    y0 = min(y for x, y in cells)
    w = max(x for x, y in cells) - x0 + 1
    h = max(y for x, y in cells) - y0 + 1
    bits = bytearray((w * h + 7) // 8)
    for x, y in cells:
        i = (y - y0) * w + x - x0
        bits[i // 8] |= 1 << (i % 8)
    return struct.pack("<hhHHH", x0 * BAY, y0 * BAY, w, h, BAY) + bits
