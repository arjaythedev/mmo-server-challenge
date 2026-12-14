"""Two districts of the Hellboat coliseum built from the server's collision plan."""

from pathlib import Path
import re


def furnish_districts(p, iron, garden, cabin):
    data = {}
    for kind, args in re.findall(
        r"^(\w+)\(([-,0-9]+)\)$",
        (Path(__file__).resolve().parents[1] / "basin.h").read_text(),
        re.M,
    ):
        data.setdefault(kind, []).append([int(v) for v in args.split(",")])
    p.basin = data
    promenade_cells = set(p.grid)
    for hunt, cy in [(False, 0), (True, 2240)]:
        cx = 4800

        def room(x0, y0, x1, y1, finish):
            p.rect(cx + x0, cy + y0, cx + x1, cy + y1, finish)

        base = (iron if hunt else cabin).alter(
            floor="HCPLANK",
            top="F_SKY1",
            height=352,
            wall="ROCKRED2" if hunt else "CEMENT5",
            light=184,
        )
        roof = base.alter(top="HCCOFF", floor="HCTILE", height=192, light=216)
        hall = base.alter(
            floor="HCDAMASK" if not hunt else "HCIRON",
            top="HCGLASS",
            height=256,
            wall="PANEL3",
            light=208,
        )
        room(*data["BOUNDS"][0], base)
        # Boathouses and bonded stores flank a long open floodway. Side aisles loop
        # back to the square; both the warehouses and arcade have a second way out.
        room(-1024, -768, -352, 768, roof)
        room(384, -768, 1024, 768, hall)
        room(-1024, -96, 1024, 64, base.alter(floor="HCRUNNER", light=224))
        room(-96, -768, 64, 768, base.alter(floor="HCIRON", light=208))
        for lane in (-704, -384, 320, 640):
            for left, right in [(-1024, -736), (-576, -352), (384, 640), (800, 1024)]:
                room(
                    left,
                    lane,
                    right,
                    lane + 32,
                    roof.alter(top="HCGILT", height=137, light=184),
                )
        if hunt:
            # Flooded slips flank the night post; short iron footbridges cross the water.
            for left in (-320, 288):
                room(
                    left,
                    -768,
                    left + 64,
                    768,
                    base.alter(step=-12, floor="HCWATER", top="F_SKY1", light=160),
                )
                for near in (-640, -256, -32, 288, 576):
                    room(
                        left,
                        near,
                        left + 64,
                        near + 64,
                        iron.alter(floor="HCIRON", height=288, light=224),
                    )
            for near in (-608, 256):
                room(
                    -992,
                    near,
                    -768,
                    near + 192,
                    hall.alter(floor="HCCHART", height=128, light=176),
                )
        else:
            # Three low tiers lead up to the west loading bays and striped weigh floor.
            for i in range(3):
                room(
                    -1024 + i * 32,
                    -704,
                    -992 + i * 32,
                    640,
                    roof.alter(step=24 - i * 8, floor="HCIRON", light=180 + i * 8),
                )
            room(
                448,
                352,
                960,
                640,
                hall.alter(floor="HCPARQ", top="HCCOFF", height=240, light=192),
            )
        for n, (x, y, xx, yy) in enumerate(data["PIER"]):
            texture = (
                ("METAL2", "MODWALL1", "ROCK5", "PANEL3")[n % 4]
                if hunt
                else ("WOOD10", "PANEL4", "CEMENT3", "ROCK4")[n % 4]
            )
            # Walk bounds and full-height cover use the very same rectangles as the simulation.
            room(
                x,
                y,
                xx,
                yy,
                base.alter(
                    step=144 + n % 3 * 32,
                    height=384,
                    walk=False,
                    wall=texture,
                    floor="HCGILT",
                ),
            )
            room(
                x,
                y,
                xx,
                y + 32,
                base.alter(
                    step=156 + n % 3 * 32,
                    height=384,
                    walk=False,
                    wall=texture,
                    floor="HCBRASS",
                ),
            )
        for x, y in data["CACHE"]:
            room(
                x - 32,
                y - 32,
                x + 32,
                y + 32,
                hall.alter(floor="HCCARDS", top="HCGILT", height=144, light=248),
            )
        # A raised, skylit rotunda visible down the four principal routes.
        room(
            -128,
            -128,
            128,
            128,
            garden.alter(step=6, top="HCGLASS", floor="HCWHEEL", height=320, light=240),
        )
        room(
            -64,
            -64,
            64,
            64,
            garden.alter(step=12, top="HCGILT", floor="HCSEAL", height=368, light=248),
        )
    p.district_cells = p.grid.keys() - promenade_cells
    for tag, name, mode, site, x, y, parlor in [
        (213, "Bonded Freight", "extraction", 2, -1760, 896, "Orpheum coliseum"),
        (214, "Dead Letter Quay", "hunt", 3, 1664, -1024, "Silver Service"),
    ]:
        metal = iron.alter(step=0, height=192, walk=True, floor="HCIRON", light=200)
        p.rect(x - 128, y - 128, x + 128, y + 128, metal)
        p.rect(
            x - 64, y, x + 64, y + 32, metal.alter(top="HCGILT", height=116, light=232)
        )
        for dx in (-96, 64):
            p.rect(
                x + dx,
                y,
                x + dx + 32,
                y + 32,
                metal.alter(step=116, walk=False, floor="HCGILT"),
            )
        p.place(tag, name, x, y)
        p.places[-1].update(portal=mode, ring=site, engine="build", parlor=parlor)
