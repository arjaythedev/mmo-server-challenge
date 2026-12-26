"""Export the browser menu and the native M_DOOM patch from one palette. Requires Pillow."""

import argparse
from functools import lru_cache
from pathlib import Path
import struct
import wave

from PIL import Image, ImageDraw
from art import Picture


def entries(wad):
    magic, count, offset = struct.unpack_from("<4sII", wad)
    assert magic == b"IWAD"
    return {
        name.rstrip(b"\0").decode("ascii"): wad[start : start + size]
        for start, size, name in struct.iter_unpack(
            "<II8s", wad[offset : offset + count * 16]
        )
    }


def sprite(patch, palette):
    width, height = struct.unpack_from("<HH", patch)
    image = Image.new("RGBA", (width, height))
    for x in range(width):
        offset = struct.unpack_from("<I", patch, 8 + 4 * x)[0]
        while patch[offset] != 255:
            y, count = patch[offset : offset + 2]
            for j, ink in enumerate(patch[offset + 3 : offset + 3 + count]):
                image.putpixel((x, y + j), (*palette[ink], 255))
            offset += 4 + count
    return image


# Die-cut faces and counters of the Hell Casino nameplate, in native Doom pixels.
LETTERS = {
    "H": (19, ["0,0 6,0 6,11 13,11 13,0 19,0 19,30 13,30 13,17 6,17 6,30 0,30"]),
    "E": (16, ["0,0 16,0 13,5 6,5 6,12 14,12 12,17 6,17 6,24 16,24 14,30 0,30"]),
    "L": (15, ["0,0 6,0 6,24 15,24 13,30 0,30"]),
    "C": (18, ["5,0 18,0 16,6 8,6 6,8 6,22 8,24 18,24 15,30 5,30 0,25 0,5"]),
    "A": (20, ["7,0 14,0 20,30 14,30 13,24 7,24 6,30 0,30", "10,9 8,18 12,18"]),
    "S": (
        17,
        [
            "5,0 17,0 15,6 8,6 6,8 6,10 17,16 17,25 12,30 0,30 2,24 10,24 12,22 12,20 0,14 0,5"
        ],
    ),
    "I": (9, ["0,0 9,0 8,4 7,5 7,25 9,27 9,30 0,30 0,27 2,25 2,5 0,3"]),
    "N": (20, ["0,0 6,0 14,16 14,0 20,0 20,30 14,30 6,14 6,30 0,30"]),
    "O": (
        19,
        [
            "5,0 14,0 19,5 19,25 14,30 5,30 0,25 0,5",
            "8,6 11,6 13,9 13,21 11,24 8,24 6,21 6,9",
        ],
    ),
}


def nameplate(palette):
    width = sum(LETTERS[c][0] + 2 if c != " " else 7 for c in "HELL CASINO")
    mask = Image.new("1", (width, 32))
    pen = ImageDraw.Draw(mask)
    x = 0
    for c in "HELL CASINO":
        if c == " ":
            x += 7
            continue
        advance, shapes = LETTERS[c]
        for i, shape in enumerate(shapes):
            points = [tuple(map(int, pair.split(","))) for pair in shape.split()]
            pen.polygon([(x + u, v) for u, v in points], fill=i == 0)
        x += advance + 2
    face = set()
    for x in range(width):
        reach = abs(2 * x / width - 1)
        height = 34 + round(11 * reach**2)
        for y in range(height):
            if mask.getpixel((x, int(31 * y / height))):
                face.add((x + 2, y + 2))
    card = Picture(width + 7, 53)

    @lru_cache(maxsize=None)
    def ink(rgb):
        return min(
            range(256), key=lambda i: sum((a - b) ** 2 for a, b in zip(palette[i], rgb))
        )

    for depth, color in [
        (5, (38, 13, 17)),
        (4, (66, 29, 22)),
        (3, (109, 51, 31)),
        (2, (147, 72, 39)),
        (1, (65, 36, 26)),
    ]:
        for x, y in face:
            card.rows[y + depth][x + depth] = ink(color)
    for x, y in face:
        if (x - 1, y) not in face or (x, y - 1) not in face:
            rgb = (253, 217, 145)
        elif (x + 1, y) not in face or (x, y + 1) not in face:
            rgb = (80, 40, 25)
        else:
            # The polished brass reflects the lamp above and red felt below.
            if y < 14:
                rgb = (241 - y * 2, 205 - y * 3, 146 - y * 3)
            elif y < 18:
                rgb = (126 + (y - 14) * 20, 88 + (y - 14) * 17, 61 + (y - 14) * 12)
            else:
                d = min(24, y - 18)
                rgb = (211 - d * 3, 132 - d * 3, 58 - d)
            if (x + 3 * y) % 31 == 0:
                rgb = tuple(min(255, v + 12) for v in rgb)
        card.rows[y][x] = ink(rgb)
    # Vanilla draws M_DOOM at (94,2). Its patch offset centers the wider boat name.
    return card.patch(94 - (320 - card.w) // 2, 0)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("iwad", type=Path, help="Freedoom Phase 2 v0.13.0")
    args = parser.parse_args()
    lumps = entries(args.iwad.read_bytes())
    palette = list(struct.iter_unpack("BBB", lumps["PLAYPAL"][:768]))
    root = Path(__file__).resolve().parents[1]
    output = root / "web/art/menu"
    output.mkdir(parents=True, exist_ok=True)
    logo = nameplate(palette)
    (root / "doom/menu-logo.lmp").write_bytes(logo)
    sprite(logo, palette).save(output / "hell-casino.png", optimize=True)

    art = {
        key: sprite(lumps[key], palette)
        for key in (
            "M_NGAME",
            "M_OPTION",
            "M_RDTHIS",
            "M_DEMOS",
            "M_PAUSE",
            "M_CHAT",
            "M_WEAP",
            "M_SKULL1",
            "M_SKULL2",
        )
    }

    def cut(key, x, end):
        return art[key].crop((x, 0, end, 15))

    def word(parts):
        image = Image.new("RGBA", (sum(p.width for p in parts), 15))
        x = 0
        for part in parts:
            image.paste(part, (x, 0))
            x += part.width
        return image

    gap = Image.new("RGBA", (5, 15))
    r, e = cut("M_RDTHIS", 0, 11), cut("M_DEMOS", 11, 21)
    resume = word(
        [
            r,
            e,
            cut("M_DEMOS", 44, 57),
            cut("M_PAUSE", 28, 40),
            cut("M_DEMOS", 21, 34),
            e,
            gap,
            cut("M_NGAME", 40, 88),
        ]
    )
    watch = word(
        [
            cut("M_WEAP", 0, 16),
            cut("M_RDTHIS", 21, 32),
            cut("M_RDTHIS", 50, 62),
            cut("M_CHAT", 0, 13),
            cut("M_RDTHIS", 62, 74),
            gap,
            cut("M_DEMOS", 0, 44),
        ]
    )
    atlas = Image.new("RGBA", (256, 64))
    for image, xy in [
        (art["M_NGAME"], (0, 0)),
        (resume, (0, 16)),
        (art["M_OPTION"], (0, 32)),
        (art["M_RDTHIS"], (0, 48)),
        (watch, (128, 0)),
        (art["M_SKULL1"], (128, 18)),
        (art["M_SKULL2"], (148, 18)),
    ]:
        atlas.paste(image, xy)
    atlas.save(output / "menu.png", optimize=True)
    for lump, filename in [("DSPSTOP", "move.wav"), ("DSSWTCHN", "choose.wav")]:
        data = lumps[lump]
        fmt, rate, count = struct.unpack_from("<HHI", data)
        assert fmt == 3 and 32 < count <= len(data) - 8
        with wave.open(str(output / filename), "wb") as sound:
            sound.setparams((1, 1, rate, 0, "NONE", "not compressed"))
            sound.writeframes(data[8 + 16 : 8 + count - 16])


if __name__ == "__main__":
    main()
