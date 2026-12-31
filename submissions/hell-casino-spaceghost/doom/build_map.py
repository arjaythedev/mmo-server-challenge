#!/usr/bin/env python3
"""Build Hell Casino MAP01 and its shared walk grid. Only the node build needs ZDBSP."""
import argparse
import json
from pathlib import Path
import struct
import subprocess
import tempfile
from art import cabin, cards, flat, wall_lumps
from furnishings import (
    fittings,
    flatwork,
    chandelier,
    palm,
    lamps,
    gaslights,
    staff,
    tip_art,
    indexed_picture,
    passengers,
    native_gratuity,
)
from parlors import cabinet_patch, gaming_felt
from palace import palace, geometry, navigation
from pack_web import pack


def name(value):
    return value.encode("ascii").ljust(8, b"\0")


def records(fmt, rows):
    return b"".join(struct.pack("<" + fmt, *row) for row in rows)


def write_wad(path, lumps):
    body = bytearray(12)
    directory = []
    for key, data in lumps:
        directory.append((len(body), len(data), name(key)))
        body.extend(data)
    body[:12] = struct.pack("<4sii", b"PWAD", len(lumps), len(body))
    path.write_bytes(body + records("ii8s", directory))


def main():
    root = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--builder", default="zdbsp")
    parser.add_argument("--output", type=Path, default=root / "web/maps/hellcasino.wad")
    parser.add_argument("--navigation", type=Path, default=root / "presence/deck.bin")
    args = parser.parse_args()
    p = palace()
    vertices, sides, lines, sectors = geometry(p)
    nav = navigation(p)
    lumps = [
        ("MAP01", b""),
        ("THINGS", records("hhhhh", p.things)),
        ("LINEDEFS", records("7H", lines)),
        (
            "SIDEDEFS",
            records(
                "hh8s8s8sH",
                [
                    (x, y, name(top), name(low), name(mid), s)
                    for x, y, top, low, mid, s in sides
                ],
            ),
        ),
        ("VERTEXES", records("hh", vertices)),
        ("SEGS", b""),
        ("SSECTORS", b""),
        ("NODES", b""),
        (
            "SECTORS",
            records(
                "hh8s8shhh",
                [
                    (
                        s.step,
                        s.height,
                        name(s.floor),
                        name(s.top),
                        s.light,
                        s.special,
                        s.tag,
                    )
                    for s in sectors
                ],
            ),
        ),
        ("REJECT", b""),
        ("BLOCKMAP", b""),
        (
            "UMAPINFO",
            b'map MAP01 { levelname = "Hell Casino - The Palace Packet" next = "MAP01" }\n',
        ),
        ("HCNAV", nav),
        ("HCBASIN", json.dumps(p.basin, separators=(",", ":")).encode()),
        ("HCGAMES", json.dumps(p.stations, separators=(",", ":")).encode()),
        ("HCSTAFF", json.dumps(p.staff, ensure_ascii=False).encode()),
        (
            "HCPLACES",
            json.dumps(p.places, ensure_ascii=False, separators=(",", ":")).encode(),
        ),
        ("F_START", b""),
    ]
    for key in ["HCPLANK", "HCFELT", "HCVELVET", "HCBRASS"]:
        lumps.append((key, flat(key)))
    for key in [
        "HCPARQ",
        "HCCOFF",
        "HCRUNNER",
        "HCDAMASK",
        "HCTILE",
        "HCGLASS",
        "HCGILT",
        "HCIRON",
        "HCLINEN",
        "HCKEYS",
        "HCCHART",
        "HCSEAL",
        "HCWATER",
    ]:
        lumps.append((key, flatwork(key)))
    for key in ("HCWHEEL", "HCDICE", "HCCARDS"):
        lumps.append((key, gaming_felt(key)))
    lumps.append(("F_END", b""))
    lumps.extend([("RW31_1", cabinet_patch(False)), ("RW31_2", cabinet_patch(True))])
    lumps.extend(wall_lumps())
    lumps.extend(fittings())
    lumps.extend(
        [
            ("RW15_1", cabin(True)),
            ("RW15_2", cabin(False)),
            ("RSKY1", indexed_picture("river-evening.idx", 256, 128)),
            ("TITLEPIC", indexed_picture("boarding-title.idx", 320, 200)),
            ("S_START", b""),
            *staff(),
            *passengers(),
            *gaslights(),
            *native_gratuity(),
            *tip_art()[:4],
            ("GOR2A0", chandelier()),
            ("COL1A0", palm()),
            ("COLUA0", lamps()),
            ("S_END", b""),
        ]
    )
    menu = Path(__file__).parent
    lumps.append(("M_DOOM", (menu / "menu-logo.lmp").read_bytes()))
    for i in range(1, 4):
        lumps.append((f"DEMO{i}", (menu / "demos" / f"salon{i}.lmp").read_bytes()))
    lumps.append(("DEHACKED", Path(__file__).with_name("tipping.deh").read_bytes()))
    lumps.extend(cards())
    lumps.extend(tip_art()[4:])
    args.navigation.with_name("staff.bin").write_bytes(
        records("hh", [(s["x"], s["y"]) for s in p.staff])
    )
    with tempfile.TemporaryDirectory() as tmp:
        raw = Path(tmp) / "raw.wad"
        write_wad(raw, lumps)
        subprocess.run(
            [args.builder, "-R", "-o", str(args.output), str(raw)], check=True
        )
    pack(args.output)
    args.navigation.write_bytes(nav)
    # The register needs locations and collision plans before either native engine loads.
    write_wad(
        args.output.with_name("register.wad"),
        [(key, data) for key, data in lumps if key in ("HCNAV", "HCSTAFF", "HCPLACES", "HCGAMES", "HCBASIN")],
    )


if __name__ == "__main__":
    main()
