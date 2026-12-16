#!/usr/bin/env python3
"""Writes terrain.txt at the entry root (docs/CORE.md -> Terrain): nine rooftop pads for Santa's ring.

Every cell is '1' (layer 0, on foot) except nine 7 x 7-cell pads of '3' (layers 0 and 1), so layer-0
movement is the same as on the open map. `free 3`: every player has layers 0 and 1. `hotspot 2`: the
ring only lands in cells that allow layer 1, so always on a pad.

Pads are centred on x and y in {2000, 5000, 8000}. A 7-cell block can't be centred on a cell edge,
so each pad is the cell holding its centre plus 3 cells each side: columns (and rows) 77-83, 197-203
and 317-323, which is x (and y) in [1925, 2100), [4925, 5100) and [7925, 8100).

    python3 dev/gen_terrain.py
"""
import os

GRID, CELL, HALF = 400, 25, 3
PADS = [v // CELL for v in (2000, 5000, 8000)]  # 80, 200, 320


def on_pad(i):
    return any(abs(i - p) <= HALF for p in PADS)


rows = ["".join("3" if on_pad(r) and on_pad(c) else "1" for c in range(GRID)) for r in range(GRID)]
path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "terrain.txt")
with open(path, "w", newline="\n") as f:
    f.write("free 3\nhotspot 2\n" + "\n".join(rows) + "\n")
