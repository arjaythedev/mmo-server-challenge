"""Filter each independent firing, movement or hand pose before packing it."""
import subprocess

from wardrobe import ART, HERE, OUT, Sheet, cut, fit, floor_plates


def rivals():
    # First boot forward, passing, opposite boot forward, opposite passing.
    # Each anchor follows the torso, measured from the trimmed left edge.
    combatant("marshal", [
        ("marshal", 0, 787, [0,399,799,1198,1598,1998], [164,142,133,173,170]),
        ("march3", 0, 512, [0,307,610,935,1228,1536], [137,147,157,160,126]),
        ("march2", 0, 512, [0,307,614,921,1228,1536], [112,113,111,121,112]),
        ("march1", 1, 512, [0,307,602,944,1228,1536], [150,159,174,152,128]),
        ("march3", 1, 512, [0,307,614,932,1228,1536], [134,157,144,150,122]),
        ("march2", 1, 512, [0,307,614,921,1228,1536], [116,121,112,106,114]),
    ])
    combatant("diver", [
        ("diver", 0, 793, [0,413,829,1201,1599,1983], [185,146,155,136,171]),
        ("diver-step", 0, 724, [0,402,(874,500,805),1302,1773,2172], [176,174,221,186,162]),
        ("diver-pass", 0, 724, [0,456,902,1303,1721,2172], [159,157,141,146,151]),
        ("diver-port", 0, 724, [0,390,838,1345,1766,2172], [170,202,242,156,161]),
        ("diver-lift", 0, 724, [0,451,890,1310,1743,2172], [177,159,143,130,159]),
        ("diver-aim", 0, 724, [0,416,842,1296,1733,2172], [161,134,149,135,171]),
    ])


def combatant(coat, rows):
    cell = 512
    atlas = Sheet(5*cell, 6*cell)
    for pose, (name, row, height, edges, anchors) in enumerate(rows):
        for angle, painting in enumerate(cut(ART/(name+".png"), edges, row, height)):
            w, h, _ = painting
            assert 145 <= w <= 490 and 445 <= h <= 772
            tall = 485 if pose in (1, 3) else 496
            target = (cell//2-round(anchors[angle]*tall/h), 504-tall, round(w*tall/h), tall)
            assert target[0] >= 2 and target[0]+target[2] <= cell-2
            assert 2 <= target[0] and target[0]+target[2] <= cell-2, (name, angle, w, h, target)
            tile = fit(painting, (cell, cell), target, limit=512)
            atlas.place(tile, cell, cell, cell*angle, cell*pose)
    atlas.publish(coat+".webp")


def equipment():
    # Adjacent cells are the idle and recoil poses. Keep the player's
    # eye aligned with the sight even when the glove hangs to one side.
    cell = 512
    atlas = Sheet(6*cell, 3*cell)
    for group, (name, positions) in enumerate([
        ("tools", [(18,3,144), (18,2,179)]),
        ("rack", [(44,13,14), (38,15,18)]),
        ("coils", [(14,10,4), (21,16,4)]),
    ]):
        for pose, offsets in enumerate(positions):
            row = cut(ART/f"diver-{name}.png", [0,512,1024,1536], pose, cell)
            for slot, (painting, x) in enumerate(zip(row, offsets, strict=True)):
                w, h, _ = painting
                assert h > 280 and 300 < w <= cell-x
                target = (x, cell-h+2, w, h)
                tile = fit(painting, (cell, cell), target, limit=cell)
                atlas.place(tile, cell, cell, (slot*2+pose)*cell, group*cell)
    atlas.publish("salvage.webp")


def armory(name, cell, cols, rows):
    # Use the authored atlas and its offsets verbatim. Filtering a connected
    # sheet would push the neighbouring barrel into the silhouette above it.
    src = HERE.parents[1]/"web"/"arena"/name
    pixels = subprocess.check_output(["magick", str(src), "-depth", "8", "rgba:-"])
    pitch = cell*cols*4
    assert len(pixels) == pitch*cell*rows
    size = cell*2
    atlas = Sheet(cols*size, rows*size)
    for row in range(rows):
        for col in range(cols):
            start = row*cell*pitch+col*cell*4
            tile = b"".join(pixels[i:i+cell*4] for i in range(start, start+pitch*cell, pitch))
            if not any(tile[3::4]):
                continue
            patch = fit((cell, cell, tile), (size, size), (0, 0, size, size))
            atlas.place(patch, size, size, col*size, row*size)
    atlas.publish(name)


def floor_cast():
    floor_plates([
        ("marshal", "floor-marshal", 5, 6, 128, 128),
        ("diver", "floor-diver", 5, 6, 128, 128),
        ("mobs", "floor-mobs", 4, 6, 80, 80),
    ])


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    rivals()
    equipment()
    armory("packet.webp", 256, 4, 3)
    armory("mobs.webp", 160, 4, 6)
    floor_cast()
