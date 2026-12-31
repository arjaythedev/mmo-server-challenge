"""Cut the high-resolution costumes to fit the poses and clips from R_DrawVisSprite."""
import struct
import subprocess
import tempfile
from pathlib import Path

from engrave import CLOTH as S, embroider
from optics import BAKER, HERE, OUT

ART = HERE/"atelier"
# Display pixels per Doom patch pixel. The Blood filter samples each source pixel at S × S.
DETAIL = 8
STAFF = ("CBRAA0", "COL3A0", "COL2A0", "COL4A0", "POL5A0", "POL1A0",
         "POL4A0", "POL2A0", "COL6A0", "ELECA0", "TRE1A0", "SMITA0")


def patterns():
    wad = (HERE.parents[1]/"web/maps/hellcasino.wad").read_bytes()
    n, offset = struct.unpack_from("<II", wad, 4)
    return {name.rstrip(b"\0").decode(): wad[p:p+size]
            for p, size, name in struct.iter_unpack("<II8s", wad[offset:offset+16*n])}


def bounds(mask, width):
    indices = [i for i, on in enumerate(mask) if on]
    cols = [i % width for i in indices]
    rows = [i // width for i in indices]
    return min(cols), min(rows), max(cols)-min(cols)+1, max(rows)-min(rows)+1


def native(data):
    # Read the actual opaque column spans of the corresponding WAD patch.
    w, h = struct.unpack_from("<HH", data)
    mask = bytearray(w*h)
    for x in range(w):
        at = struct.unpack_from("<I", data, 8+4*x)[0]
        while data[at] != 255:
            top, length = data[at:at+2]
            for y in range(top, top+length):
                mask[y*w+x] = 1
            at += 4+length
    return tuple(DETAIL*z for z in bounds(mask, w))


def cut(sheet, edges, row, height):
    # Decode a whole row once. A sloped stride can put a heel underneath
    # the painting next to it. An (upper, y, lower) edge changes column at y.
    pitch = edges[-1]
    pixels = subprocess.check_output([
        "magick", str(sheet), "-crop", f"{pitch}x{height}+0+{row*height}", "+repage",
        "-channel", "A", "-level", "5%,96%", "+channel", "-depth", "8", "rgba:-"])
    assert len(pixels) == pitch*height*4

    def edge(x, y):
        if isinstance(x, int):
            return x
        return x[0] if y < x[1] else x[2]

    for a, b in zip(edges, edges[1:]):
        left = min(edge(a, 0), edge(a, height-1))
        width = max(edge(b, 0), edge(b, height-1))-left
        image = bytearray(4*width*height)
        for j in range(height):
            lo, hi = edge(a, j), edge(b, j)
            src = 4*(j*pitch+lo)
            dst = 4*(j*width+lo-left)
            count = 4*(hi-lo)
            image[dst:dst+count] = pixels[src:src+count]
        x, y, w, h = bounds((v >= 90 for v in image[3::4]), width)
        yield w, h, b"".join(image[(j*width+x)*4:(j*width+x+w)*4] for j in range(y,y+h))


def company():
    # Four members of the house, then the eight paintings in the register.
    yield from cut(ART/"service.png", [0,390,900,1328,1774], 0, 887)
    yield from cut(ART/"officers.png", [0,328,637,960,1290], 0, 609)
    yield from cut(ART/"officers.png", [0,316,664,939,1290], 1, 609)


def passenger(name):
    standing = "traveller" if name == "stride" else name+"-stand"
    yield from cut(ART/f"{standing}.png", [0,418,850,1240,1690,2172], 0, 724)
    # RUN1..RUN4. Contact, passing, opposite contact, opposite passing.
    # Use individually drawn legs and coat tails, even when mirrored by Doom.
    for side in "ab":
        # The veteran's longer steps leave narrow gaps between boots.
        edges = [0,300,590,925,1240,1536]
        if name == "veteran":
            edges[2:4] = (577, 920)
        for row in range(2):
            yield from cut(ART/f"{name}-{side}.png", edges, row, 512)


def fit(painting, size, target, limit=360):
    # Keep high frequency detail in the source. Integrate the projected
    # Gaussian footprints down to the size of the destination patch.
    source_w, source_h, pixels = painting
    x, y, w, h = target
    scale = min(1., limit/max(source_w,source_h))
    iw, ih = round(source_w*scale), round(source_h*scale)
    if scale < 1:
        pixels = subprocess.check_output([
            "magick", "-size", f"{source_w}x{source_h}", "-depth", "8", "rgba:-",
            "-filter", "Lanczos", "-resize", f"{iw}x{ih}!", "rgba:-"], input=pixels)
    samples = embroider(pixels, iw, ih)
    return subprocess.check_output([
        "magick", "-size", f"{iw*S}x{ih*S}", "-depth", "8", "rgba:-",
        "-filter", "Lanczos", "-resize", f"{w}x{h}!",
        "-channel", "RGB", "-unsharp", "0x1.8+1.05+0.01", "+channel",
        "-background", "none", "-extent", f"{size[0]}x{size[1]}-{x}-{y}", "rgba:-",
    ], input=samples)


def green_coat(image):
    # The traveller keeps the first of PLAY's four translations. The
    # other three passengers have their own paint and silhouette.
    with tempfile.TemporaryDirectory() as work:
        src, dst = Path(work)/"coat", Path(work)/"liveries"
        src.write_bytes(struct.pack("<4sII", b"HL4\1", 384, 640) + image)
        subprocess.run([BAKER, src, dst], check=True)
        strips = dst.read_bytes()
        assert len(strips) == 4*len(image)
        return strips[:len(image)]


class Sheet:
    def __init__(self, width, height):
        self.w, self.h = width, height
        self.pixels = bytearray(4*width*height)

    def place(self, image, w, h, x, y):
        assert len(image) == w*h*4
        assert 0 <= x <= self.w-w and 0 <= y <= self.h-h
        for j in range(h):
            at = ((y+j)*self.w+x)*4
            self.pixels[at:at+4*w] = image[j*4*w:(j+1)*4*w]

    def publish(self, name):
        subprocess.run(["magick", "-size", f"{self.w}x{self.h}", "-depth", "8", "rgba:-",
                        "-quality", "96", "-define", "webp:method=6", "-strip", str(OUT/name)],
                       input=self.pixels, check=True)


def wardrobe():
    OUT.mkdir(parents=True, exist_ok=True)
    lumps = patterns()
    house = Sheet(6*512, 2*864)
    portraits = Sheet(4*512, 3*512)
    for i, (painting, name) in enumerate(zip(company(), STAFF, strict=True)):
        uniform = fit(painting, (512, 864), native(lumps[name]), limit=864)
        house.place(uniform, 512, 864, 512*(i%6), 864*(i//6))
        portrait = (i+8)%12
        portraits.place(uniform[:512*512*4], 512, 512, 512*(portrait%4), 512*(portrait//4))
    portraits.publish("portraits.webp")
    house.publish("wardrobe.webp")

    # Load a livery only when Doom projects its first guest. Each sheet
    # has one row per gait and one column per direction before mirroring.
    for colour, name in enumerate(("stride", "veteran", "navigator", "rider")):
        passenger_sheet(lumps, name).publish(f"livery-{colour}.webp")


def passenger_sheet(lumps, name):
    sheet = Sheet(5*384, 5*640)
    for i, painting in enumerate(passenger(name)):
        target = native(lumps["PLAYA" + ("1","2A8","3A7","4A6","5")[i%5]])
        if i >= 5:
            # Keep the two stride heights and the boots on the native baseline.
            h = 584 if (i//5)%2 else 608
            w = min(376, round(h*painting[0]/painting[1]))
            target = ((384-w)//2, 608-h, w, h)
        traveller = fit(painting, (384, 640), target, limit=864)
        if name == "stride":
            traveller = green_coat(traveller)
        sheet.place(traveller, 384, 640, 384*(i%5), 640*(i//5))
    assert i == 24
    return sheet


def floor_costumes():
    """One tile and one wood reflection for each of Doom's 112 standing poses."""
    sheets = [("wardrobe", "floor-crew", 6, 2, 128, 216)]
    sheets.extend((f"livery-{i}", f"floor-guests-{i}", 5, 5, 96, 160) for i in range(4))
    floor_plates(sheets)


def floor_plates(sheets):
    """Filter separate poses of a 4× source sheet, with an independent bleed."""
    for name, dest, cols, rows, w, h in sheets:
        # Each box covers four by four samples of a single high-resolution
        # costume. The per-pose filter never sees a neighbouring patch.
        data = subprocess.check_output([
            "magick", str(OUT/(name+".webp")), "-colorspace", "RGB", "-filter", "Box",
            "-resize", "25%", "-colorspace", "sRGB", "-depth", "8", "rgba:-",
        ])
        stride = 4*w*cols
        assert len(data) == stride*h*rows
        sheet = Sheet(cols*(w+32), 2*rows*(h+32))
        with tempfile.TemporaryDirectory() as directory:
            src, dst = Path(directory)/"uniform", Path(directory)/"floor"
            for i in range(cols*rows):
                # The last eight crew members use the first 800 of 864 rows.
                height = 200 if name == "wardrobe" and i >= 4 else h
                start = (i//cols)*h*stride + (i%cols)*w*4
                frame = b"".join(data[p:p+4*w] for p in range(start,start+height*stride,stride))
                src.write_bytes(struct.pack("<4sII", b"HCR\3", w, height) + frame)
                subprocess.run([BAKER, src, dst], check=True)
                sheet.place(dst.read_bytes(), w+32, 2*(height+32),
                            (i%cols)*(w+32), 2*(i//cols)*(h+32))
        sheet.publish(dest+".webp")


def floor_mint():
    """Eight spinning dies, thirteen angular spreads from contact to high flight."""
    sheet = Sheet(8*128, 13*128)
    with tempfile.TemporaryDirectory() as directory:
        src, dst = Path(directory)/"die", Path(directory)/"polish"
        for i in range(8):
            pose = subprocess.check_output([
                "magick", str(OUT/"mint.webp"), "-crop", f"640x640+{640*(i%4)}+{640*(i//4)}",
                "+repage", "-colorspace", "RGB", "-filter", "Mitchell", "-resize", "112x128!",
                "-colorspace", "sRGB", "-depth", "8", "rgba:-",
            ])
            src.write_bytes(b"HGI\1" + pose)
            subprocess.run([BAKER, src, dst], check=True)
            sheet.place(dst.read_bytes(), 128, 128*13, i*128, 0)
    sheet.publish("floor-mint.webp")


if __name__ == "__main__":
    wardrobe()
    floor_costumes()
    floor_mint()
