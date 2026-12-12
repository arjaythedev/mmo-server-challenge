"""Generate Ternhaven's tropical mainland and the northwest Leviathan Trench."""
import json
from pathlib import Path

root = Path(__file__).resolve().parents[1]
village = json.loads((root / 'web' / 'village.json').read_text())
COLS = (330, 355, 380)
ROWS = (305, 330, 355, 380)
COAST_PROFILE = [[244,322,328],[249,308,344],[257,294,353],[265,283,369],[275,276,379],[285,263,386],[295,260,393],[306,267,394],[317,278,391],[327,283,394],[337,274,392],[347,260,394],[357,254,393],[367,266,394],[377,283,394],[386,299,392],[392,309,390],[395,323,383],[398,341,364]]
RIDGE_PEAKS = [[296,279,12,15],[292,300,12,16],[305,321,11,16],[294,344,13,16],[283,358,11,12]]
DEPTHS = json.loads((root / 'web' / 'depths.json').read_text())
ABYSS_X, ABYSS_Y = DEPTHS['center']
ABYSS_RADIUS = DEPTHS['radius']
PRACTICE_X, PRACTICE_Y = DEPTHS['practice']['center']
PRACTICE_RADIUS = DEPTHS['practice']['radius']
TOWN = json.loads((root / 'web' / 'starter-town.json').read_text())
BLOCKED = {tuple(c[:2]) for c in TOWN['props'] if c[2] in ('home','cottage','tree','well','stall')} | {tuple(c[:2]) for c in TOWN['forest']}
TOWN_PROPS = {tuple(c[:2]) for c in TOWN['props']}
TOWN_ROADS = {tuple(c) for c in TOWN['roads']}
DOCKS = TOWN['docks']
CENTRAL_ISLANDS = json.loads((root / 'web' / 'central-islands.json').read_text())
OCEAN_ROCKS = {tuple(p) for p in json.loads((root / 'web' / 'ocean-rocks.json').read_text())}
CENTRAL_CELLS = {}
for island in CENTRAL_ISLANDS:
    cx, cy, edge = island['cx'], island['cy'], island['edge']
    obstacles = {tuple(p[:2]) for p in island['plots'] + island['trees'] + island.get('features', [])}
    roads = {tuple(p) for p in island['roads']}
    profile = island['profile']
    for (a,l,r),(b,L,R) in zip(profile,profile[1:]):
        for dy in range(a,b+1):
            left,right = (l*(b-dy)+L*(dy-a))//(b-a), (r*(b-dy)+R*(dy-a))//(b-a)
            for dx in range(left,right+1):
                road = (dx,dy) in roads
                h = 0
                for rx0,ry0,rx,ry in island['ridge']:
                    aa,bb=rx*rx,ry*ry
                    full=aa*bb
                    rest=full-(dx-rx0)**2*bb-(dy-ry0)**2*aa
                    if rest>0: h=max(h,12*rest//full)
                CENTRAL_CELLS[cx+dx,cy+dy] = 0 if (dx,dy) in obstacles or (not road and h>=10) else 8
    for dx in range(edge+1,edge+6): CENTRAL_CELLS[cx+dx,cy] = 8
    CENTRAL_CELLS[cx+edge+5,cy+1] = 10

def district(x, y):
    ix, iy = (x - 318) // 25, (y - 293) // 25
    return (COLS[ix], ROWS[iy], ix == 2) if 0 <= ix < 3 and 0 <= iy < 4 else None

def coast_row(y):
    if y < COAST_PROFILE[0][0] or y > COAST_PROFILE[-1][0]:
        return None
    for (a, l, r), (b, L, R) in zip(COAST_PROFILE, COAST_PROFILE[1:]):
        if a <= y <= b:
            dy, span = y-a, b-a
            return ((l*(span-dy)+L*dy)//span, (r*(span-dy)+R*dy)//span)

COAST_ROWS = [coast_row(y) for y in range(400)]

def mainland(x, y):
    bounds = COAST_ROWS[y] if 0 <= y < 400 else None
    return bool(bounds and bounds[0] <= x <= bounds[1]
                and not any(x >= d['start'] and abs(y-d['row']) <= 2 for d in DOCKS))

def ridge_height(x, y):
    if not mainland(x, y) or district(x, y):
        return 0
    height = 0
    for cx, cy, rx, ry in RIDGE_PEAKS:
        a, b = rx*rx, ry*ry
        full = a*b
        rest = full - (x-cx)**2*b - (y-cy)**2*a
        if rest > 0:
            height = max(height, 12*rest//full)
    return height

def shore_distance(x, y):
    for r in range(1, 7):
        for i in range(-r, r+1):
            if (not mainland(x+i,y-r) or not mainland(x+i,y+r)
                    or not mainland(x-r,y+i) or not mainland(x+r,y+i)):
                return r
    return 7

def palm_cell(x, y):
    return (not district(x,y) and mainland(x,y) and ridge_height(x,y)<3
            and x%3==1 and y%3==1 and (x,y) not in TOWN_PROPS and (x,y) not in TOWN_ROADS and (x,y) not in BLOCKED and 2<=shore_distance(x,y)<=6
            and (x*31+y*17)%7<5)

def terrain(x, y):
    if (x,y) in CENTRAL_CELLS: return CENTRAL_CELLS[x,y]
    if (x,y) in OCEAN_ROCKS: return 0
    if (x,y) in BLOCKED: return 0
    if y == TOWN['ferryRow'] - 1 and 389 <= x <= 391: return 0
    if any(y == d['row'] and d['start'] <= x <= d['end'] for d in DOCKS): return 1
    if any(x == d['end'] and y == d['row']+1 for d in DOCKS): return 3
    if mainland(x,y):
        return 0 if ridge_height(x,y)>=10 or palm_cell(x,y) else 1
    return 6 if ((x-ABYSS_X)**2+(y-ABYSS_Y)**2 <= ABYSS_RADIUS**2 or
                 (x-PRACTICE_X)**2+(y-PRACTICE_Y)**2 <= PRACTICE_RADIUS**2) else 2

rows = [''.join(format(terrain(x, y), 'X') for x in range(400)) for y in range(400)]
# Keep the authored collision/visual masks as the source of truth. Widen
# surface connectivity only at actual walkable coastlines; no structures,
# reefs, mountains, or deep-diving requirements are removed.
base = [[int(c,16) for c in row] for row in rows]
surface = [row[:] for row in base]
coast_access = []
# Rounded beaches and pier corners also touch water diagonally. Prefer
# existing edge launches and only use a corner when no edge is open.
EDGES = ((1,0),(0,1),(-1,0),(0,-1))
CORNERS = ((1,1),(-1,1),(-1,-1),(1,-1))
def surface_water(x,y):
    return 0 <= x < 400 and 0 <= y < 400 and base[y][x] & 2 and not base[y][x] & 9
for y in range(400):
    for x in range(400):
        m = base[y][x]
        layer = 0 if m & 1 else 3 if m & 8 else -1
        if layer < 0: continue
        directions = [(u,v) for u,v in EDGES if surface_water(x+u,y+v)]
        if not directions:
            directions = [(u,v) for u,v in CORNERS if surface_water(x+u,y+v)]
        if not directions: continue
        u,v = next(((u,v) for u,v in directions if surface_water(x+2*u,y+2*v)), directions[0])
        coast_access.append([x,y,u,v,layer])
        surface[y][x] |= 2
surface_rows = [''.join(format(c,'X') for c in row) for row in surface]
(root / 'terrain.txt').write_text('free B\nhotspot B\n' + '\n'.join(surface_rows) + '\n')

# Optional longer cast animations on clear starter beaches. All other
# shoreline casts, including docks, use the adjacent coast_access target.
def open_water(x,y):
    return 0 <= x < 400 and 0 <= y < 400 and rows[y][x] == '2'
shore = []
for y in range(244,399):
    for x in range(252,396):
        if rows[y][x] != '1' or any(abs(y-d['row']) <= 3 and d['start']-2 <= x <= d['end']+2 for d in DOCKS):
            continue
        directions = [(u,v) for u,v in EDGES if open_water(x+u,y+v) and open_water(x+2*u,y+2*v)]
        if not directions:
            continue
        def score(d):
            u,v = d
            return sum(open_water(a,b) for a,b in ((x+2*u-v,y+2*v+u),(x+2*u+v,y+2*v-u),(x+3*u,y+3*v)))
        u,v=max(directions,key=score)
        shore.append([x,y,u,v])
if TOWN.get('shoreFishing') != shore or TOWN.get('coastAccess') != coast_access:
    TOWN['shoreFishing'] = shore
    TOWN['coastAccess'] = coast_access
    (root / 'web' / 'starter-town.json').write_text(json.dumps(TOWN,ensure_ascii=False,separators=(',',':'))+'\n')
