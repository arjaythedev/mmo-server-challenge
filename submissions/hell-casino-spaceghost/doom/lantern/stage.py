"""The same MAP01 surfaces and fixtures feed Retina and the deck carver.

Use (east, height, north) in map units here. Negate north only on export.
"""
from collections import defaultdict
import itertools
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from palace import BAY, palace, rectangles

# RGB radiance and falloff radius for the local lights in Glassworks.
GAS = (2.45, 1.42, .68, 310)
MOON = (.54, 1.38, 2.30, 395)
FIRE = (3.20, .79, .21, 230)


def stage_lamps():
    for z in (672, 896, 1120):
        # The centre lantern hangs higher, over the piano lid.
        yield (-2092,119,z) if z == 896 else (-2136,88,z)


def door_lamps(ship):
    # Both sides of each 32-unit deep pier carry a backlit enamel rose.
    for gate in ship.places:
        if not gate.get("portal"):
            continue
        for face in (-1, 1):
            z = gate["y"] + 16 + face*16
            for side in (-1, 1):
                yield gate, side, face, gate["x"] + side*80, z


def salons():
    """Centres of the four moonlight salons in MAP01."""
    for x in (-1184,1120):
        for z in (-3264,3264):
            yield x, z


def columns():
    for x, z in salons():
        for dx in (-240,240):
            for dz in (-80,80):
                yield x+dx, z+dz, -1 if dx>0 else 1, -1 if dz>0 else 1


def salon_lamps():
    for x, z in salons():
        for dx in (-136,136):
            yield x+dx, 118, z


def fixtures(ship):
    for x, z, _, kind, _ in ship.things:
        cell = ship.grid.get((x//BAY, z//BAY))
        if cell and kind in (34, 44, 59, 2028):
            h = min(cell.height-69, 151) if kind == 59 else cell.step+{34:31, 44:56, 2028:86}[kind]
            yield x, h, z, *(MOON if kind == 2028 else GAS)
    # Uprights flanking the rotunda, footlights on stage, and the fireboxes.
    yield 0, 132, 103, 3.2, 2.25, 1.14, 312
    for light in salon_lamps():
        yield *light, *GAS
    for light in stage_lamps():
        yield *light, *GAS
    for gate, _, face, x, z in door_lamps(ship):
        warm = gate["portal"] in ("boarding", "hunt")
        yield x, 57, z+face*8, *((1.65, .74, .27) if warm else (.45, 1.1, 1.68)), 66
    for side in (-1, 1):
        yield side*168, 118, 3140, *GAS
        yield side*440, 109, -2288, *FIRE
        for z in (-1536, -512, 512, 1536):
            yield side*2624, 108, z, *MOON
        for z in (-142, 142):
            yield 196*side, 91, z, *GAS
        for z in (-1216, -864):
            yield 1664+side*336, 138, z, *GAS
        for z in (672, 896, 1120):
            yield 1664+side*392, 142, z, *MOON
        for z in (-2512, -2304):
            yield side*650, 88, z, *FIRE
        for z in (-3648, -3456, 3456, 3648):
            yield side*203, 96, z, *(MOON if z < 0 else GAS)
    for base in (0, 2240):
        for x in range(3936, 5728, 288):
            for z in (-590, -190, 190, 590):
                if ship.grid[x//BAY,(base+z)//BAY].walk:
                    yield x, 108, base+z, *(GAS if base == 0 else MOON)


def slabs(grid):
    """Combine contiguous sectors for floor and ceiling emitters."""
    sectors, ids = rectangles(grid)
    bounds = [None]*len(sectors)
    for (x, y), i in ids.items():
        if bounds[i] is None:
            bounds[i] = [x*BAY, y*BAY, 0, 0]
        bounds[i][2:] = [(x+1)*BAY, (y+1)*BAY]
    for finish, box in zip(sectors, bounds):
        yield finish, *box


def walls(grid):
    """Maximal exposed wall spans, with the normal pointing into the bay.

    A change in floor exposes the higher sector's riser. A change in
    ceiling exposes the lower sector's fascia. Sky has no upper edge.
    """
    runs = defaultdict(list)
    for (x, z), here in grid.items():
        if here.height < 0:
            continue
        for dx, dz in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            next_bay = grid.get((x+dx, z+dz))
            fixed = x+(dx > 0) if dx else z+(dz > 0)
            key = (-dx, -dz, fixed*BAY)
            along = z if dx else x
            if next_bay is None:
                runs[*key, here.step, here.height, here.wall].append(along)
            else:
                if next_bay.step > here.step:
                    runs[*key, here.step, min(next_bay.step, here.height), next_bay.wall].append(along)
                if next_bay.height < here.height and next_bay.top != "F_SKY1":
                    runs[*key, max(here.step, next_bay.height), here.height, next_bay.wall].append(along)
    for (nx, nz, fixed, foot, head, wood), cells in runs.items():
        for _, run in itertools.groupby(enumerate(sorted(cells)), key=lambda e: e[1]-e[0]):
            values = [t for _, t in run]
            yield nx, nz, fixed, foot, head, wood, values[0]*BAY, (values[-1]+1)*BAY
