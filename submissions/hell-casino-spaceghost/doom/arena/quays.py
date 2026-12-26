"""Sparse lamp strings, iron cranes and a lantern crown for the two native quays."""

import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lantern"))
from carve import Cloud, IRON, PEWTER, BRASS, GILT, curve, lamp


def carve(hunt):
    c = Cloud(178 if hunt else 77)
    metal = PEWTER if hunt else BRASS
    wick = (101, 237, 205) if hunt else (255, 166, 84)
    # Marquetry follows the two steps of the actual lift. The inlay gives
    # arriving passengers a recognizable home mark seen from either arcade.
    for size, height in [(128, 6), (64, 12)]:

        def inlay(x, h, z):
            r = math.hypot(x, z)
            a = math.atan2(z, x)
            if min(abs(r - v) for v in (24, 39, 56, 83, 111)) < 2.2:
                return GILT
            if r < 92 and abs(math.sin(8 * a)) < 0.095:
                return metal
            plank = (
                0.9 + 0.13 * math.sin(z * 0.38 + x * 0.019) + 0.08 * math.sin(x * 0.12)
            )
            tone = (38, 89, 81) if hunt else (119, 57, 35)
            return tuple(round(v * plank) for v in tone)

        c.tile(
            (-size, height + 0.8, -size), (size * 2, 0, 0), (0, 0, size * 2), 3.5, inlay
        )
    # Open ironwork around the central lift leaves sightlines down all four avenues.
    for lat in range(8):
        a = math.tau * lat / 8
        x, z = 100 * math.sin(a), 100 * math.cos(a)
        c.rod((x, 158, z), (x * 0.64, 206, z * 0.64), 2.6, metal)
        lamp(c, x, 146, z, hunt)
    for radius, height in [(100, 157), (96, 163), (67, 205), (61, 211)]:
        curve(
            c,
            [
                (
                    radius * math.sin(k * math.tau / 48),
                    height,
                    radius * math.cos(k * math.tau / 48),
                )
                for k in range(49)
            ],
            2,
            metal,
        )
    for side in (-1, 1):
        for j, z in enumerate((-576, -256, 128, 448)):
            x = side * (860 if j % 2 else 540)
            c.rod((x, 0, z), (x, 245, z), 3.5, IRON)
            c.rod((x, 243, z), (x - side * 152, 200, z + 32), 3.1, metal)
            c.rod((x, 166, z), (x - side * 149, 200, z + 32), 2.3, metal)
            c.rod(
                (x - side * 140, 200, z + 31), (x - side * 140, 131, z + 31), 0.9, IRON
            )
            lamp(c, x - side * 140, 123, z + 31, hunt)
        for ix in (-1, 0, 1):
            z = ix * 416 + side * 86
            pts = []
            for k in range(33):
                x = -768 + k * 48
                h = 206 - 43 * abs(math.sin(k * math.pi / 16))
                pts.append((x, h, z))
                if k % 2 == 1:
                    c.dot((x, h - 3, z), (2.5, 4, 2.5), wick)
                    c.dot((x, h - 3, z), (7, 8, 7), wick, 0.16)
            curve(c, pts, 0.7, IRON)
    c.write("dead-letter-quay" if hunt else "bonded-freight")


if __name__ == "__main__":
    carve(False)
    carve(True)
