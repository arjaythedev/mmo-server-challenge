"""Prepare the Hellboat crew and solo cast. Takes the Freedoom IWAD and two original RGBA sheets."""
from pathlib import Path
import struct
import sys
from PIL import Image

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from menu_art import entries, sprite

OUT = HERE.parents[1] / "web"
CELL = 160


def cut_sheet(path, rows):
    sheet = Image.open(path).convert("RGBA")
    tiles = []
    for r in range(rows):
        for c in range(4):
            tile = sheet.crop((c*sheet.width//4, r*sheet.height//rows,
                               (c+1)*sheet.width//4, (r+1)*sheet.height//rows))
            # The dim halo outside the painted silhouette should not set its scale.
            tiles.append(tile.crop(tile.getchannel("A").point(lambda a: 255 if a > 38 else 0).getbbox()))
    return tiles


def atlas(tiles, path, pixel_rows=0):
    canvas = Image.new("RGBA", (4*CELL, len(tiles)//4*CELL))
    for r in range(len(tiles)//4):
        row = tiles[r*4:r*4+4]
        scale = (CELL-6) / max(max(im.size) for im in row)
        for c, im in enumerate(row):
            im = im.resize((round(im.width*scale), round(im.height*scale)),
                           Image.Resampling.NEAREST if r < pixel_rows else Image.Resampling.LANCZOS)
            canvas.alpha_composite(im, (c*CELL+(CELL-im.width)//2, (r+1)*CELL-im.height))
    canvas.save(path, quality=90, method=6)


def main():
    wad, crew_sheet, mob_sheet = sys.argv[1:]
    lumps = entries(Path(wad).read_bytes())
    palette = lumps["PLAYPAL"][:768]
    colors = list(struct.iter_unpack("BBB", palette))
    monsters = [sprite(lumps[prefix+frame+"1"], colors)
                for prefix, frames in [("TROO", "ACEH"), ("SARG", "ACEH"), ("HEAD", "ABCE")]
                for frame in frames]
    atlas(monsters + cut_sheet(mob_sheet, 3), OUT/"arena/mobs.webp", 3)
    crew = cut_sheet(crew_sheet, 2)
    originals = (HERE.parent/"river-staff.idx").read_bytes()
    house = []
    for n in range(4):
        inks = originals[n*64*108:(n+1)*64*108]
        im = Image.new("RGBA", (64,108))
        im.putdata([(*colors[col],255) if col != 255 else (0,0,0,0) for col in inks])
        house.append(im.crop(im.getbbox()))
    atlas(crew + house, OUT/"art/packet-crew.webp")
    # Native patches use index 255 as transparent. Exclude it from color matching.
    swatch = Image.new("P", (1, 1))
    swatch.putpalette(palette[:765] + palette[:3])
    pixels = bytearray()
    for im in crew:
        im.thumbnail((62, 99), Image.Resampling.LANCZOS)
        frame = Image.new("RGBA", (64, 100))
        frame.alpha_composite(im, ((64-im.width)//2, 100-im.height))
        inks = frame.convert("RGB").quantize(palette=swatch).tobytes()
        pixels.extend(255 if alpha < 96 else 0 if col == 255 else col
                      for alpha, col in zip(frame.getchannel("A").tobytes(), inks))
    (HERE.parent/"packet-crew.idx").write_bytes(pixels)


if __name__ == "__main__":
    main()
