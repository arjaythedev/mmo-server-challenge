"""Generate Hell Casino's public quays, cashier platforms and gallery."""
import argparse
import gzip
from itertools import combinations
import math
from pathlib import Path

# In 25-unit cells. One diagonal journey is 85 * sqrt(2) cells.
WIDTH = 400
SPACING = 85
HALF = SPACING / 2
SITES = [(30 + SPACING * i, 30 + SPACING * j)
         for i in range(5) for j in range(5) if (i + j) % 2 == 0]


def controls(lane, mouth, earlier):
    """Control points from the mouth of a walk to the central crossing."""
    # The first route used a flat entrance. On the new route the central
    # railings start farther from the cashier and fan out near the bend.
    inside = lane < -.3
    if earlier:
        spread = lane
        start = mouth
        inset, power, length, turn, scale = 4.2, 1.57, .85, .46, 1
        tangent, lift = (.42, .08) if inside else (.8, .24)
    else:
        spread = math.copysign(abs(lane) ** 1.08, lane)
        start = mouth + 1.5 * (1 - abs(spread))
        inset, power, length, turn, scale = 2.15, 2.16, 1.11, .61, 1.25
        tangent, lift = (.36, .106) if inside else (.8, .13)

    y = -10.5 * spread
    height = HALF - y
    bend = math.copysign(1 - (1 - abs(lane)) ** power, lane)
    middle = HALF + (HALF - mouth - inset) * bend
    extent = middle - start
    x1 = start + extent * length * ((1 + lane) / 2) ** tangent
    y1 = y + height * lift * (1 - max(0., lane)) ** 2
    y2 = HALF - height * (turn + (.99 - turn) * min(1., max(0., lane) * 1.45))
    arm = min(extent * .58, (HALF - y2) * (.42 * (1 - abs(lane)) ** 2 + .045))
    return [(start, y), (x1, y1), (middle - scale * arm, max(y1, y2)), (middle, HALF)]


def railing(earlier, open_crossings):
    """Six cubic curves form five separate walks between adjacent stops."""
    cells = set()
    crossings = []
    mouth = 13 if earlier else 11
    for wall in range(6):
        lane = (2 * wall - 5) / 5
        for sign in (-1, 1):
            points = controls(sign * lane, mouth, earlier)
            if sign == 1:
                crossings.append(points[-1][0])
            for i in range(161):
                t = i / 160
                s = 1 - t
                x, y = [HALF + sign * (
                    a * s**3 + 3 * b * s**2 * t + 3 * c * s * t**2 + d * t**3 - HALF
                ) for a, b, c, d in zip(*points)]
                if not earlier:
                    # The middle of each half bows away from the direct
                    # diagonal. Both offsets fade to zero at the crossing.
                    phase = math.pi * ((x - mouth) / (SPACING - 2 * mouth))
                    y += 3.2 * math.sin(2 * phase) * math.sin(phase)**2
                    x += 2.1 * sign * math.sin(math.pi * t)**2
                col = math.floor(x)
                if mouth - 1 <= col <= SPACING - mouth:
                    cells.add((col, math.floor(y)))

    if open_crossings:
        return cells

    # Stagger the openings in the middle three walks. A guest taking
    # either turn must walk through it instead of cutting a corner.
    for k in range(1, 4):
        a, b = crossings[k:k + 2]
        if b - a < 6:
            continue
        for sign in (-1, 1):
            offset = sign * (.5 if earlier else 1)
            gap = 42 - sign if k == 2 else math.floor((a + b - 1) / 2 - offset + .5)
            for x in range(int(a), int(b) + 1):
                if x != gap:
                    cells.add((x, 42 + sign))
    return cells


def terrain(*, pilot=False, earlier=False, open_crossings=False):
    # Everyone starts on foot. A boarding pass unlocks the gallery over
    # the whole map, including cells where railings block the public floor.
    rows = [bytearray(b"5" * WIDTH) for _ in range(WIDTH)]
    for x, y in SITES:
        # The outer eight exchanges lie near the end of a salon.
        # Fit them inside the same salon as their lamp and chip cart.
        outer = min(x, WIDTH - x, y, WIDTH - y) == 30
        for dx in range(-3, 3):
            for dy in range(-3, 3):
                if outer and not pilot and max(abs(dx + .5), abs(dy + .5)) > 2:
                    continue
                if (dx + .5)**2 + (dy + .5)**2 <= 9:
                    rows[y + dy][x + dx] = ord("7")
    rails = railing(earlier or pilot, open_crossings)
    for (x, y), (bx, by) in combinations(SITES, 2):
        if bx - x != SPACING or abs(by - y) != SPACING:
            continue
        for a, b in rails:
            col, row = (x + a, y + b) if by > y else (x + b, y - 1 - a)
            if 0 <= col < WIDTH and 0 <= row < WIDTH and rows[row][col] == ord("5"):
                rows[row][col] = ord("4")
    return b"free 3\nhotspot 2\n" + b"\n".join(rows) + b"\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    variants = parser.add_mutually_exclusive_group()
    variants.add_argument("--write", action="store_true", help="regenerate both current maps")
    variants.add_argument("--earlier", type=Path, help="write the map used in 526e95f")
    variants.add_argument("--pilot", type=Path, help="write the original thirteen round stops to a test file")
    variants.add_argument("--open-crossings", type=Path, help="omit the short cross rails on a test map")
    args = parser.parse_args()
    if args.open_crossings:
        with args.open_crossings.open("xb") as out:
            out.write(terrain(open_crossings=True))
        return
    if args.pilot or args.earlier:
        with (args.pilot or args.earlier).open("xb") as out:
            out.write(terrain(pilot=bool(args.pilot), earlier=True))
        return
    root = Path(__file__).resolve().parents[2]
    land = root / "terrain.txt"
    chart = root / "web/maps/quays.txt.gz"
    data = terrain()
    if args.write:
        land.write_bytes(data)
        chart.write_bytes(gzip.compress(data, compresslevel=9, mtime=0))
    if land.read_bytes() != data or gzip.decompress(chart.read_bytes()) != data:
        raise SystemExit("Maps differ. Regenerate with --write.")
    print(f"Verified {len(SITES)} stops on {data.count(b'7')} cells and {data.count(b'4')} rail cells.")


if __name__ == "__main__":
    main()
