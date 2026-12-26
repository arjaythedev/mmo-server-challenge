#!/usr/bin/env python3
"""Writes terrain.txt: the open world plus 16 surge pads where the hotspot lands.

Every cell allows layer 0, so nothing blocks movement. The 16 pads, each
4 x 4 cells (100 x 100 units), sit on a 4 x 4 grid at x and y of 500, 3,500,
6,500 and 9,500: 3,000 units apart, the length of a hotspot jump, so every
jump goes from one pad to a neighbouring one along x or y (docs/CORE.md,
"The hotspot path": a draw that misses a hotspot cell is drawn again). Pad
cells also allow layer 1, and the header restricts the hotspot to layer 1
(`hotspot 2`); layer 1 is free (`free 3`) and means nothing else in the game.

Why: a crowd walking to a diagonal jump converges on one point of the
hotspot circle; on an axis-aligned jump it walks in parallel lanes, so fewer
players are in view of each other while it travels. The idea comes from the
Subota and Hell Casino entries.

    python3 tools/gen_terrain.py > terrain.txt
"""
GRID = 400          # cells per side (25 units each)
PAD_CELLS = 4       # pad side in cells (100 units)
CENTRES = (500, 3500, 6500, 9500)

rows = [["1"] * GRID for _ in range(GRID)]
for cy in CENTRES:
    for cx in CENTRES:
        c0 = (cx - PAD_CELLS * 25 // 2) // 25
        r0 = (cy - PAD_CELLS * 25 // 2) // 25
        for r in range(r0, r0 + PAD_CELLS):
            for c in range(c0, c0 + PAD_CELLS):
                rows[r][c] = "3"
print("free 3")
print("hotspot 2")
for row in rows:
    print("".join(row))
