#!/usr/bin/env python3
"""The archipelago terrain generator: the west coast + nine offshore reef
atolls on a 3x3 grid, skiff channels from the coast to each atoll. The
hotspot lands in the atoll rings, so the crowd packs into a 2D disc
instead of a clipped shore strip — the interest-management lever.

Terrain rules this must satisfy (map.rs validate):
- the free layers (the foot + the skiff) must be fully connected WITHOUT
  the locked layers: the F dock cells are the only foot<->skiff boarding
  points, so skiff channels must link every atoll to the coast
- the (cell, layer) reachability from the first open state
- the locked-layer moats strand new players: every atoll needs a channel
"""
import math

S = 400

def coast(y):
    return 30 + 6 * math.sin(y / 55.0) + 2 * math.sin(y / 23.0)

def main():
    towns = list(range(21, S - 10, 40))
    centers = [(95 + gx * 65, 60 + gy * 145) for gy in range(3) for gx in range(3)]
    jit = [(0.0, 0.0), (2.0, -1.5), (-1.5, 2.0), (1.5, 1.5), (-2.0, -1.0),
           (1.0, 2.0), (-1.0, -2.0), (2.0, 0.8), (-1.5, 1.2)]
    F = set()
    for ty in towns:
        c = int(coast(ty))
        for dx in (-1, 0, 1):
            F.add((ty, c + dx))
    lanes = set()
    for (acx, acy), (jx, jy) in zip(centers, jit):
        ax, ay = acx + jx, acy + jy
        x0 = int(coast(ay)) + 12
        for x in range(x0, int(ax) + 2):
            for dy in range(-3, 4):
                lanes.add((int(ay) + dy, x))  # the integer rows: the floats never match

    def classify(cx, cy):
        if (cy, cx) in F: return 'F'
        if cx < coast(cy) - 1: return '1'
        d = min(math.hypot(cx - acx - jx, cy - acy - jy)
                for (acx, acy), (jx, jy) in zip(centers, jit))
        if d < 6.0: return 'E'
        if (cy, cx) in lanes: return 'E'
        if cx < coast(cy) + 16: return 'E'
        if cx < 120: return 'C'
        return '8'

    lines = ['free 3', 'hotspot 2']
    for cy in range(S):
        lines.append(''.join(classify(cx, cy) for cx in range(S)))
    import sys
    sys.stdout.write('\n'.join(lines) + '\n')

if __name__ == '__main__':
    main()
