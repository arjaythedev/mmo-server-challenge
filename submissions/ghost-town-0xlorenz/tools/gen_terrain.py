#!/usr/bin/env python3
"""Generate terrain.txt (400x400 cells, 25 units each, 10,000x10,000 world).

South-to-North Haunted Frontier (no swamps!):
  - Bottom (y = 8400..9500): 4 Southern Starter Safe Havens (Wisps only outside towns)
  - Mid-South -> Central (y = 3500..7600): Mines, Rail Yards, Canyons (Poltergeists -> Banshees)
  - North (y = 0..3500): Shadowlands, Abyssal North & 3 Cursed Catacombs (Revenants & Abyssal Lords)

Layers:
  Layer 0 (free): Open Ghost Town Frontier
  Layer 1 (locked -> Crypt Cloak): 2 Northern Cursed Catacombs (+100% plasma)
  Layer 2 (free, hotspot): 16 Spectral Convergence Sites on a 3,000-unit 4x4 grid

Cell hex masks:
  0 = solid canyon rock / obsidian outcrop / cemetery fence (blocked for all)
  1 = open Ghost Town Frontier (layer 0)
  2 = deep Cursed Catacomb (layer 1 only)
  3 = Crypt Gate / entrance (layer 0 + layer 1)
  5 = Spectral Convergence Site (layer 0 + layer 2, hotspot-eligible)
"""
import math
import os

GRID = 400
CELL = 25.0

# 7 Safe Zones (4 Southern Starter Towns + 2 Mid Camps + 1 Northern Shelter)
SAFE_ZONES = [
    (1850.0, 8950.0),  # 0: Willow Creek (South starter)
    (4150.0, 8820.0),  # 1: Deadman's Haven (South starter)
    (6350.0, 8980.0),  # 2: Redrock Crossing (South starter)
    (8350.0, 8750.0),  # 3: Dusty Outpost (South starter)
    (3150.0, 5650.0),  # 4: Lantern Camp (Mid-west safe camp)
    (7050.0, 5450.0),  # 5: Iron Rail Camp (Mid-east safe camp)
    (5050.0, 2950.0),  # 6: Frostwatch Shelter (North safe camp)
]

# 2 Northern Cursed Catacombs (Layer 1 — unlocked with Crypt Cloak; center-north is the Crown Citadel Boss Arena!)
CATACOMBS = [
    (1550.0, 1150.0, 660.0, 460.0,  0.22),  # Sunken Ossuary (NW)
    (8450.0, 1220.0, 640.0, 480.0, -0.28),  # Brimstone Crypt (NE)
]

# Hand-placed scenic canyon rock outcrops & obsidian spires (away from safe zones & roads)
ROCK_OUTCROPS = [
    (2850.0, 7750.0, 55.0),
    (5350.0, 7900.0, 52.0),
    (7450.0, 7650.0, 58.0),
    (1450.0, 6100.0, 62.0),
    (4950.0, 6250.0, 58.0),
    (8650.0, 6050.0, 64.0),
    (2250.0, 4150.0, 62.0),
    (5950.0, 4250.0, 56.0),
    (7950.0, 3950.0, 65.0),
    (3550.0, 2150.0, 60.0),
    (6650.0, 2200.0, 60.0),
]

# 4 fenced cemeteries (same centres as the server landmarks). Each is a 9x9-cell iron fence with a
# 3-cell gate in the middle of the south side, so the inside stays reachable for players and bots.
# web/app.js (fenceRing) draws the fence on exactly these cells: keep the two in sync.
CEMETERIES = [
    (1890.0, 8580.0),  # Willow Creek Cemetery
    (3890.0, 8430.0),  # Boot Hill Cemetery
    (6540.0, 8600.0),  # Redrock Graveyard
    (8200.0, 8360.0),  # Dry Gulch Graves
]
FENCE_HALF_CELLS = 4
GATE_HALF_CELLS = 1

# 16 Spectral Convergence Sites on an axis-aligned 4x4 grid (3,000-unit spacing)
CONVERGENCE_COORDS = (500, 3500, 6500, 9500)
CONVERGENCE_HALF_CELLS = 2  # 4x4 cells = 100x100 units per site

def rot_ellipse_norm(cx, cy, ox, oy, rx, ry, ang):
    dx = cx - ox
    dy = cy - oy
    ca = math.cos(ang)
    sa = math.sin(ang)
    lx = dx * ca + dy * sa
    ly = -dx * sa + dy * ca
    return math.hypot(lx / rx, ly / ry)

def generate():
    grid = [[1 for _ in range(GRID)] for _ in range(GRID)]

    for r in range(GRID):
        cy = (r + 0.5) * CELL
        for c in range(GRID):
            cx = (c + 0.5) * CELL

            wiggle = (
                0.06 * math.sin(cx * 0.0065 + cy * 0.003)
                + 0.04 * math.cos(cx * 0.011 - cy * 0.008)
            )

            # Keep Safe Zones completely clear
            near_safe = False
            for sx, sy in SAFE_ZONES:
                if math.hypot(cx - sx, cy - sy) < 300.0:
                    near_safe = True
                    break
            if near_safe:
                continue

            # 3 Northern Cursed Catacombs (Layer 1)
            for kx, ky, rx, ry, ang in CATACOMBS:
                d = rot_ellipse_norm(cx, cy, kx, ky, rx, ry, ang) + wiggle * 0.75
                if d < 0.86:
                    grid[r][c] = 2  # deep catacomb (layer 1 only)
                elif d < 1.00:
                    grid[r][c] = 3  # crypt gate border (layer 0 + layer 1)

            # Scenic rock outcrops on open frontier
            if grid[r][c] == 1:
                for bx, by, br in ROCK_OUTCROPS:
                    if math.hypot(cx - bx, cy - by) + 12.0 * math.sin(cx * 0.04) * math.cos(cy * 0.04) < br:
                        grid[r][c] = 0
                        break

    # Solid cemetery fences, open at the south gate
    for gx, gy in CEMETERIES:
        gc, gr = int(gx // CELL), int(gy // CELL)
        n = FENCE_HALF_CELLS
        for dr in range(-n, n + 1):
            for dc in range(-n, n + 1):
                on_ring = max(abs(dr), abs(dc)) == n
                in_gate = dr == n and abs(dc) <= GATE_HALF_CELLS
                if on_ring and not in_gate:
                    grid[gr + dr][gc + dc] = 0

    # Mark 16 Spectral Convergence Sites (Layer 0 + Layer 2 = mask 5)
    for sy in CONVERGENCE_COORDS:
        cy0 = int(sy // CELL)
        for sx in CONVERGENCE_COORDS:
            cx0 = int(sx // CELL)
            for dr in range(-CONVERGENCE_HALF_CELLS, CONVERGENCE_HALF_CELLS):
                for dc in range(-CONVERGENCE_HALF_CELLS, CONVERGENCE_HALF_CELLS):
                    grid[cy0 + dr][cx0 + dc] = 5

    os.makedirs("data", exist_ok=True)
    out_path = "terrain.txt"
    with open(out_path, "w", encoding="utf-8") as f:
        f.write("free 5\n")
        f.write("hotspot 4\n")
        for row in grid:
            f.write("".join(f"{v:X}" for v in row) + "\n")

    counts = {}
    for row in grid:
        for v in row:
            counts[v] = counts.get(v, 0) + 1
    total = GRID * GRID
    print(f"Wrote {out_path} ({total} cells)")
    for k in sorted(counts):
        print(f"  mask {k:X}: {counts[k]:6d} ({100.0 * counts[k] / total:.2f}%)")

if __name__ == "__main__":
    generate()
