"""Original palace fittings and four commissioned-style, Doom-palette mural panels."""

from pathlib import Path
from math import sin, cos, pi
from art import Picture


def flatwork(key):
    if key == "HCRUNNER":
        return Path(__file__).with_name("night-lacquer.idx").read_bytes()[:4096]
    if key == "HCCOFF":
        return Path(__file__).with_name("night-lacquer.idx").read_bytes()[4096:]
    data = bytearray()
    for y in range(64):
        for x in range(64):
            grain = (x * 13 + y * 17 + x * y) % 7
            u = x % 32
            v = y % 32
            if key == "HCPARQ":
                a = (x + y) % 32
                b = (x - y) % 32
                along = b if (x // 32 + y // 32) % 2 else a
                color = 77 if along % 8 == 0 else 73 + (along // 8 + grain // 4) % 3
            elif key == "HCDAMASK":
                d = (abs(u - 16) * abs(v - 16)) % 50
                color = 147 if 17 <= d <= 20 else 125 if d < 28 else 126
            elif key == "HCTILE":
                color = (
                    148
                    if u == 0 or v == 0
                    else (
                        131 + grain // 3
                        if (x // 32 + y // 32) % 2
                        else 154 + grain // 3
                    )
                )
            elif key == "HCGLASS":
                d = abs(u - 16) + abs(v - 16)
                color = (
                    68
                    if d % 16 <= 1 or u == 0 or v == 0
                    else (193 if d < 8 else 152 if d < 18 else 52)
                )
            elif key == "HCGILT":
                color = 163 if (x + y) % 8 else 55
            elif key == "HCIRON":
                color = 108 if x % 8 < 2 or y % 8 < 2 else 101 + grain // 3
            elif key == "HCLINEN":
                color = 128 if x % 16 == 0 or y % 16 == 0 else 50 + grain // 4
            elif key == "HCKEYS":
                color = 6 if (x % 9 == 0 or x % 9 < 4 and y < 32) else 85 + grain // 4
            elif key == "HCWATER":
                color = 107 if (x + y * 5) % 23 < 3 else 241
            elif key == "HCSEAL":
                d = (x - 32) ** 2 + (y - 32) ** 2
                color = (
                    163
                    if 490 < d < 590 or abs(x - 32) + abs(y - 32) in (12, 13)
                    else 73 if d < 490 else 75
                )
            elif key == "HCCHART":
                color = (
                    155
                    if abs(y - 32 - 13 * sin(x / 12)) < 2
                    else 144 if x % 12 == 0 or y % 12 == 0 else 130
                )
            data.append(color)
    return data


def stroke(p, points, ink, width=1):
    for (x, y), (xx, yy) in zip(points, points[1:]):
        steps = max(1, int(max(abs(xx - x), abs(yy - y))))
        for i in range(steps + 1):
            p.rect(
                round(x + (xx - x) * i / steps),
                round(y + (yy - y) * i / steps),
                width,
                width,
                ink,
            )


def brass(p, x, y, w, h):
    p.rect(x, y, w, h, 70)
    p.rect(x + 1, y + 1, w - 2, h - 2, 162)
    p.rect(x + 3, y + 3, w - 6, h - 6, 73)


def wood(width=128, style="veneer"):
    p = Picture(width, 128)
    for y in range(128):
        for x in range(width):
            swirl = int(3 * sin(y / 11 + x / 20) + 2 * sin(x / 7))
            p.rows[y][x] = 68 + ((x // 3 + swirl) % 7)
    for x in range(0, width, 32):
        brass(p, x + 2, 89, 28, 31)
        p.rect(x + 6, 93, 20, 23, 75)
    for y in (0, 4, 80, 84, 122, 126):
        p.rect(0, y, width, 1, 163 if y % 4 == 0 else 55)
    if style == "column":
        for x in range(0, width, 32):
            p.rect(x + 3, 5, 25, 74, 129)
            p.rect(x + 7, 11, 17, 62, 133)
            for i in (8, 14, 20):
                p.rect(x + i, 15, 2, 54, 144)
                p.rect(x + i + 1, 15, 1, 54, 52)
            for y, w in [(5, 29), (8, 25), (72, 22), (76, 28)]:
                p.rect(x + 16 - w // 2, y, w, 3, 163)
    elif style == "suite":
        brass(p, width // 2 - 19, 11, 38, 61)
        p.rect(width // 2 - 15, 15, 30, 53, 38)
        p.word("SUITE", width // 2 - 14, 40, 52)
    elif style == "boiler":
        for y in range(128):
            for x in range(width):
                p.rows[y][x] = 102 + (x // 12 + y // 52) % 3
        for x in range(14, width, 32):
            for j in range(17):
                for i in range(17):
                    d = (i - 8) ** 2 + (j - 8) ** 2
                    if d < 70:
                        p.rows[36 + j][x - 8 + i] = 163 if d > 46 else 129
            stroke(p, [(x, 44), (x + 4, 39)], 36)
        for y in (12, 93, 106):
            p.rect(0, y, width, 4, 69)
            p.rect(0, y, width, 1, 61)
    else:
        for x in range(0, width, 64):
            brass(p, x + 4, 9, 56, 64)
            for yy in range(15, 66):
                for xx in range(10, 53):
                    p.rows[yy][x + xx] = 68 + int(4 * sin(xx / 13 + sin(yy / 9))) % 8
            p.rect(x + 29, 24, 6, 28, 68)
    return p.patch()


def chandelier():
    p = Picture(128, 164)
    p.rect(61, 0, 6, 77, 68)
    for y in range(0, 76, 5):
        p.rect(63, y, 3, 3, 55)
    for x in (10, 24, 40, 56, 70, 86, 102, 116):
        y = 102 + int(16 * (1 - abs(x - 63) / 56))
        stroke(p, [(64, 79), (x, 108), (x, y + 9), (64, 131)], 164, 3)
        stroke(p, [(64, 81), (x + 1, 108), (x + 1, y + 8)], 55)
        p.rect(x - 3, y - 14, 7, 14, 52)
        p.rect(x - 1, y - 21, 3, 10, 160)
        p.rect(x, y - 17, 2, 7, 80)
        for j in range(3):
            xx = x - 4 + j * 4
            stroke(
                p, [(xx, y + 9), (xx, y + 18 + j * 2), (xx + 1, y + 22 + j * 2)], 193
            )
    p.polygon([(56, 128), (72, 128), (68, 140), (64, 148), (60, 140)], 162)
    for j in range(5):
        p.rect(54 + j * 4, 125, 3, 6, 52)
    p.rect(62, 145, 4, 12, 52)
    return p.patch(64, 84)


def palm():
    p = Picture(92, 109)
    for y in range(32, 88):
        p.rect(43 + (y % 9) // 4, y, 4, 1, 70)
    for j in range(12):
        a = pi * 2 * j / 12
        x = int(45 + 43 * cos(a))
        y = int(34 + 23 * sin(a))
        mid = (int((x + 45) / 2), int((y + 30) / 2) - 14)
        p.polygon([(46, 36), mid, (x, y), (mid[0] + 4, mid[1] + 9)], 121 + j % 4)
        stroke(p, [(46, 36), mid, (x, y)], 119 if j % 2 else 123)
    p.polygon([(31, 81), (61, 81), (56, 102), (49, 108), (40, 106), (35, 99)], 68)
    p.rect(30, 80, 33, 5, 163)
    p.rect(36, 96, 21, 2, 163)
    return p.patch(46, 108)


def lamps():
    p = Picture(31, 61)
    p.rect(12, 25, 6, 32, 68)
    p.rect(9, 54, 13, 4, 163)
    p.rect(5, 58, 21, 3, 69)
    p.polygon([(7, 12), (12, 5), (20, 5), (25, 13), (22, 25), (9, 25)], 52)
    p.rect(13, 9, 4, 13, 160)
    p.rect(5, 24, 21, 3, 163)
    p.rect(7, 5, 17, 2, 163)
    return p.patch(15, 60)


def fittings():
    panels = Path(__file__).with_name("saloon-panels.idx").read_bytes()
    assert len(panels) == 4 * 128**2
    result = []
    glass = Path(__file__).with_name("pilot-glass.idx").read_bytes()
    for i, name in enumerate(("MWALL1_1", "MWALL2_1", "MWALL3_1")):
        p = Picture(128, 128)
        p.rows = [
            glass[y * 384 + i * 128 : y * 384 + (i + 1) * 128] for y in range(128)
        ]
        result.append((name, p.patch()))
    fascia = Picture(64, 128, 76)
    for y in range(128):
        for x in range(64):
            if y % 32 in (0, 1):
                ink = 69
            elif y % 32 in (4, 28) and 4 < x % 32 < 28:
                ink = 73
            else:
                ink = 75 + ((x // 11 + y // 4) % 2)
            fascia.rows[y][x] = ink
    result.append(("RW19_3", fascia.patch()))
    for i, slot in enumerate(("RW35_1", "WALL64_2", "RW35_2", "W64B_1")):
        p = Picture(128, 128)
        for y in range(128):
            k = (128 * i + y) * 128
            p.rows[y] = panels[k : k + 128]
        result.append((slot, p.patch()))
    trim = Path(__file__).with_name("cabin-finish.idx").read_bytes()
    for i, slot in enumerate(("RW13_1", "WALL54_2")):
        pic = Picture(128, 128)
        pic.rows = [
            trim[i * 16384 + y * 128 : i * 16384 + (y + 1) * 128] for y in range(128)
        ]
        result.append((slot, pic.patch()))
    plaque = Picture(128, 128)
    for y in range(128):
        plaque.rows[y] = list(trim[y * 128 : (y + 1) * 128])
    for y in range(12, 40):
        for x in range(50, 78):
            d = (x - 64) ** 2 + (y - 26) ** 2
            if d < 155:
                plaque.rows[y][x] = 163 if d > 114 else 128
    stroke(plaque, [(60, 20), (64, 26), (64, 16)], 76)
    brass(plaque, 26, 42, 76, 36)
    plaque.rect(30, 46, 68, 28, 75)
    plaque.word("III ABOVE", 37, 49, 52)
    plaque.word("II BELOW", 40, 63, 162)
    result.append(("WALL52_2", plaque.patch()))
    result.extend(
        [
            ("RW15_3", wood(64, "column")),
            ("RW15_4", wood(64, "suite")),
            ("RW33_1", wood(64, "boiler")),
            ("WALL62_1", wood(128, "column")),
        ]
    )
    return result


def gaslights():
    for j, sway in enumerate((-1, 0, 1, 0)):
        p = Picture(29, 67)
        p.polygon(
            [
                (5, 65),
                (11, 60),
                (13, 44),
                (13, 22),
                (16, 22),
                (16, 45),
                (19, 60),
                (25, 65),
            ],
            68,
        )
        p.rect(3, 64, 23, 2, 163)
        for x, y in ((5, 23), (14, 15), (23, 23)):
            stroke(p, [(14, 37), (x, 31), (x, y + 3)], 163, 2)
            p.polygon(
                [
                    (x - 4, y),
                    (x - 2, y - 7),
                    (x + sway, y - 11 - j % 2),
                    (x + 3, y - 5),
                    (x + 4, y),
                    (x, y + 3),
                ],
                160,
            )
            p.rect(x - 1, y - 4, 3, 5, 52)
            p.rect(x - 4, y + 1, 9, 2, 68)
        yield ("TBLU" + "ABCD"[j] + "0", p.patch(14, 66))


def staff():
    pixels = Path(__file__).with_name("river-staff.idx").read_bytes()
    out = []
    for i, slot in enumerate(("CBRAA0", "COL3A0", "COL2A0", "COL4A0")):
        p = Picture(64, 108)
        for y in range(108):
            k = (i * 108 + y) * 64
            p.rows[y] = [None if v == 255 else v for v in pixels[k : k + 64]]
        out.append((slot, p.patch(32, 107)))
    crew = Path(__file__).with_name("packet-crew.idx").read_bytes()
    for i, slot in enumerate(("POL5A0", "POL1A0", "POL4A0", "POL2A0", "COL6A0", "ELECA0", "TRE1A0", "SMITA0")):
        p = Picture(64, 100)
        for y in range(p.h):
            offset = (i * p.h + y) * p.w
            p.rows[y] = [None if v == 255 else v for v in crew[offset:offset + p.w]]
        out.append((slot, p.patch(32, 99)))
    return out


def tip_art():
    result = []
    for i in range(4):
        p = Picture(7, 8)
        rx = (3.2, 2.2, 0.8, 2.4)[i]
        for y in range(8):
            for x in range(7):
                d = ((x - 3) / rx) ** 2 + ((y - 3.5) / 3.7) ** 2
                if d <= 1:
                    p.rows[y][x] = 162 if d > 0.67 else 164 if x < 3 else 163
        p.rect(3, 2, 1, 4, 52)
        result.append(("PUFF" + "ABCD"[i] + "0", p.patch(3, 4)))
    for i in range(2):
        result.append(
            ("HCHAND" + str(i), indexed_picture("tipping-glove.idx", 160, 136, i))
        )
    return result


def indexed_picture(file, width, height, frame=0, left=0, top=0):
    pixels = Path(__file__).with_name(file).read_bytes()
    p = Picture(width, height)
    for y in range(height):
        k = (frame * height + y) * width
        p.rows[y] = [None if v == 255 else v for v in pixels[k : k + width]]
    return p.patch(left, top)


def passengers():
    pixels = Path(__file__).with_name("passenger.idx").read_bytes()
    out = []
    for pose, frame in enumerate("ABCDEFG"):
        for view, suffix in enumerate(("1", "2a8", "3a7", "4a6", "5")):
            p = Picture(48, 80)
            for y in range(76):
                for x in range(44):
                    ink = pixels[(view * 76 + y) * 44 + x]
                    if ink == 255:
                        continue
                    shift = 0
                    if y > 52 and pose in (1, 3):
                        shift = (
                            (1 if x < 22 else -1)
                            * (1 if pose == 1 else -1)
                            * ((y - 52) // 9)
                        )
                    p.rows[y + (pose % 2 if pose < 4 else 0)][x + 2 + shift] = ink
            out.append(("PLAY" + frame + suffix.replace("a", frame), p.patch(24, 76)))
    return out


def native_gratuity():
    out = []
    for i, frame in enumerate("ABCDE"):
        # Native weapon offsets are measured from the top-left of Doom's 320x200 view.
        patch = bytearray(indexed_picture("tipping-glove.idx", 160, 136, int(i > 0)))
        import struct

        struct.pack_into("<hh", patch, 4, -182, -76)
        out.append(("PISG" + frame + "0", bytes(patch)))
    clear = Picture(1, 1).patch()
    out.extend((n, clear) for n in ("PISFA0", "PLSFA0", "PLSFB0"))
    coins = tip_art()[:4]
    for i, n in enumerate(
        ("PLSSA0", "PLSSB0", "PLSEA0", "PLSEB0", "PLSEC0", "PLSED0", "PLSEE0")
    ):
        out.append((n, coins[i % 4][1]))
    return out
