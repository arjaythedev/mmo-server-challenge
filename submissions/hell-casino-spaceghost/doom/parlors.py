"""Build the gambling wings, their furniture and the two engine thresholds in map units."""
from furnishings import brass, stroke
from art import Picture

KEY_SHELF = 27


def furnish(p, cabin, engine, garden):
    p.stations = []
    for ring, (x, y, title, mode, renderer, game, finish) in enumerate([
        (-1216, -672, "Furnace Club", "boarding", "doom", "Boarding Party", engine),
        (1216, 704, "Glasshouse", "lantern", "build", "Last Lantern", garden),
    ]):
        # A cross-aisle on either side of the machines connects the long cabin to the outer walk.
        wood = cabin.alter(floor="HCPARQ", height=160, light=184 if not ring else 208)
        felt = wood.alter(floor="HCDAMASK" if not ring else "HCTILE", height=192, light=208)
        metal = finish.alter(height=144, light=200)
        p.rect(x-480, y-320, x+480, y+288, wood)
        if ring:
            p.rect(576, y-192, x-448, y+32, wood)
        else:
            p.rect(x+448, y-192, -576, y+32, wood)
        p.rect(x-416, y-192, x+416, y+192, felt)
        p.rect(x-64, y-320, x+64, y+288, metal.alter(floor="HCRUNNER", top="HCGLASS", height=208, light=232))
        # Deep side piers and a low soffit give the threshold a silhouette in both native maps.
        for dx in (-96,64):
            p.rect(x+dx, y, x+dx+32, y+32, metal.alter(step=112, walk=False, floor="HCGILT"))
        p.rect(x-64, y, x+64, y+32, metal.alter(top="HCGILT", height=115))
        p.place(211+ring, game, x, y)
        p.places[-1].update(portal=mode, ring=4 if mode=="lantern" else ring, engine=renderer, parlor=title)
        for row, dy in enumerate((-256, 224)):
            for n, dx in enumerate((-384, -256, -128, 128, 256, 384)):
                cx, cy = x+dx, y+dy
                skin = "MODWALL2" if (row+n+ring)%2 else "MODWALL1"
                p.rect(cx-32, cy, cx+32, cy+32, wood.alter(wall=skin, step=85, floor="HCGILT",
                                                          walk=False, light=236, key_shelf=KEY_SHELF))
                # The low key shelf belongs to the cabinet, not to its walking aisle.
                ledge = cy+32 if row == 0 else cy-32
                p.rect(cx-32, ledge, cx+32, ledge+32, wood.alter(step=KEY_SHELF, wall="PANEL3", floor="HCIRON", walk=False))
                p.stations.append(dict(game="slots", parlor=title, x=cx, y=cy+(105 if row == 0 else -76), face=180 if row == 0 else 0))
        for game_id, dx, dy, cloth in [
            ("roulette", -320, 0, "HCWHEEL"), ("dice", 320, 0, "HCDICE"), ("war", 160, 64, "HCCARDS"),
        ]:
            cx, cy = x+dx, y+dy
            p.rect(cx-64, cy-32, cx+64, cy+32, wood.alter(step=32, floor="HCBRASS", wall="WOOD10", walk=False))
            p.rect(cx-32, cy-32, cx+32, cy+32, wood.alter(step=34, floor=cloth, wall="WOOD10", walk=False))
            p.stations.append(dict(game=game_id, parlor=title, x=cx, y=cy-72, face=0))
        for dx in (-224,224):
            p.thing(x+dx, y-104, 59)
            p.thing(x+dx, y+164, 34)
    # Beyond the combat rails the architecture is part of each engine's sector map.
    # The legal ring floor, cover and firing lanes retain their shared dimensions.
    for x, y, finish in [(-448,-2368,engine), (1952,2496,garden)]:
        for dx in (-192,160):
            for dy in (-160,64):
                p.rect(x+dx, y+dy, x+dx+32, y+dy+64,
                       finish.alter(step=76, height=164, walk=False, floor="HCGILT", light=200))
        p.rect(x-128, y+128, x+128, y+160, finish.alter(top="HCGLASS", height=196, light=232))


def cabinet_patch(cool):
    p = Picture(64,128,75)
    face = 151 if cool else 38
    # The lower-wall texture is pegged to the top of the cabinet.
    for y in (0,64):
        brass(p, 1,y,62,64)
        p.rect(5,y+4,54,55,face)
        p.polygon([(7,y+18),(17,y+8),(32,y+4),(47,y+8),(57,y+18)],68)
        p.word("BELL" if cool else "LUCK",21,y+10,82)
        p.rect(6,y+21,52,23,5)
        for i, ink in enumerate((36,163,152)):
            a=9+16*i
            p.rect(a,y+23,13,18,52)
            p.polygon([(a+6,y+25),(a+11,y+31),(a+6,y+38),(a+2,y+31)],ink)
            p.rect(a,y+32,13,1,67)
        p.rect(10,y+47,44,3,68)
        for a in (10,24,38,51):
            p.rect(a,y+51,4,3,82)
    return p.patch()


def gaming_felt(key):
    p = Picture(64,64,125)
    for i in (2,5):
        stroke(p,[(i,i),(63-i,i),(63-i,63-i),(i,63-i),(i,i)],162)
    if key == "HCWHEEL":
        from math import atan2, pi
        for y in range(8,56):
            for x in range(8,56):
                dx,dy=x-31.5,y-31.5
                d=dx*dx+dy*dy
                if d<525:
                    band=int((atan2(dy,dx)+pi)*18/pi)%2
                    p.rows[y][x]=163 if d>456 or d<26 else (37 if band else 7) if d>217 else 72
    elif key == "HCDICE":
        for x,y in ((10,12),(33,31)):
            p.rect(x,y,19,19,52)
            for a,b in ((4,4),(13,4),(9,9),(4,13),(13,13)):
                p.rect(x+a,y+b,2,2,6)
    else:
        for i in range(3):
            x,y=10+12*i,13+7*i
            p.rect(x,y,18,24,68)
            p.rect(x+1,y+1,16,22,52)
            p.word("AKQ"[i],x+3,y+4,36)
    return bytes(pixel for row in p.rows for pixel in row)
