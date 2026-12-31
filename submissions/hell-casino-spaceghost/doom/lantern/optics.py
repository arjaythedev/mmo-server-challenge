"""SPZ v3 writer and interchange with the Blood material and lighting baker."""
import gzip
from functools import cache
import json
import math
import os
from pathlib import Path
import struct
import subprocess
import tempfile

from shadows import shutters

HERE = Path(__file__).resolve().parent
OUT = Path(os.environ.get("CLOUD_DIR", HERE.parents[1] / "web" / "lantern"))
BAKER = Path(os.environ.get("GLASSWORKS", HERE.parents[1] / "build" / "glassworks"))
# Keep the numbers in light.blood's recipe() in sync.
WALNUT, OAK, PLANK, VELVET, KILIM, GOLD, SILVER, IRON, MARBLE, ENAMEL, LINEN, LEATHER, TILE, LACQUER, WATER = range(1, 16)
STAIN, LEAD, LEAF, PETAL = 16, 17, 18, 19
LIGHT = 255
DECK_SIZE = 640
WARM = (2.65, 1.60, .82)
COOL = (.52, 1.52, 2.10)


def rotation(xyz):
    """Keep the three smaller components, at ten bits each including sign."""
    if xyz == (0, 0, 0):
        return b"\0\0\0\xc0"
    q = (*xyz, math.sqrt(max(0, 1 - sum(c * c for c in xyz))))
    largest = max(range(4), key=lambda i: abs(q[i]))
    bits = largest
    for i, v in enumerate(q):
        if i == largest:
            continue
        sign = (v < 0) ^ (q[largest] < 0)
        bits = (bits << 10) | (sign << 9) | round(abs(v) * math.sqrt(2) * 511)
    return bits.to_bytes(4, "little")


def finish(rgb):
    """Default finishes for the original hand-painted stair and table palette."""
    r, g, b = rgb
    if g > 196 and b > 125 and r > 208:
        return LINEN
    if r > 139 and g > 86 and b < g * .82:
        return GOLD
    if b > 145 and g > 130:
        return SILVER
    if r > 1.9*g and b > .58*g or g > r*1.5:
        return VELVET
    if b >= r:
        return IRON
    return WALNUT


@cache
def probes():
    return json.loads((HERE/"irradiance.json").read_text())


def support(field):
    if field == "promenade":
        return 576
    if field == "stairwell":
        return 192
    if field in ("dead-letter-quay", "bonded-freight"):
        return 504
    return 272


def illumination(name, cloud):
    field = cloud.probe or name
    cubes = probes()[field]
    radius = support(field)
    if field == "promenade":
        # Include neighbors right across a seam. Glassworks uses a smooth
        # kernel which vanishes at the radius regardless of tile origin.
        x, z = cloud.origin
        reach = DECK_SIZE/2+radius
        cubes = [p for p in cubes if abs(p[0]-x) <= reach and abs(p[2]-z) <= reach]
    if not cubes:
        raise ValueError(f"{name}: no nearby Retina sample")
    return cubes, radius


def write_lights(f, field, lights):
    for x, h, z, r, g, b, reach in lights:
        panels = shutters(field, x, h, z, reach)
        f.write(struct.pack("<7fI", x, h, -z, r, g, b, reach, len(panels)))
        for panel in panels:
            f.write(struct.pack("<I5f", *panel))


def bake(name, cloud):
    if not BAKER.is_file():
        raise SystemExit("Build the Blood baker with doom/lantern/bake.sh first.")
    count, extra = divmod(len(cloud.surfaces), 28)
    assert count > 0 and not extra
    cubes, radius = illumination(name, cloud)
    with tempfile.TemporaryDirectory() as work:
        src, dst = Path(work)/"samples", Path(work)/"coefficients"
        with src.open("wb") as f:
            f.write(struct.pack("<4sIIf", b"HC4\2", len(cloud.lights), len(cubes), radius))
            for x, h, z, *faces in cubes:
                f.write(struct.pack("<21f", x, h, -z, *(v for rgb in faces for v in rgb)))
            write_lights(f, cloud.probe or name, cloud.lights)
            f.write(cloud.surfaces)
        subprocess.run([BAKER, src, dst], check=True)
        packed = dst.read_bytes()
        if len(packed) != 75 * count:
            raise ValueError(f"{name}: incomplete Blood output")
        return packed[:3*count], packed[3*count:]


@cache
def _deflate():
    """Optional offline compressor. Both paths write ordinary gzip SPZ."""
    try:
        import ctypes as c
        from ctypes.util import find_library
        name = find_library("deflate")
        if not name:
            return None
        lib = c.CDLL(name)
        lib.libdeflate_alloc_compressor.argtypes = [c.c_int]
        lib.libdeflate_alloc_compressor.restype = c.c_void_p
        lib.libdeflate_gzip_compress.argtypes = [c.c_void_p, c.c_void_p, c.c_size_t, c.c_void_p, c.c_size_t]
        lib.libdeflate_gzip_compress.restype = c.c_size_t
        lib.libdeflate_free_compressor.argtypes = [c.c_void_p]
        lib.libdeflate_free_compressor.restype = None
        return lib
    except (ImportError, OSError, AttributeError):
        return None


def pack_cloud(raw):
    packed = gzip.compress(raw, compresslevel=9, mtime=0)
    lib = _deflate()
    if lib is None:
        return packed
    import ctypes
    # Give the compressor room only for a smaller stream. A zero return
    # means it didn't fit. Keep the standard encoder's stream in that case.
    out = ctypes.create_string_buffer(len(packed)-1)
    handle = lib.libdeflate_alloc_compressor(12)
    if not handle:
        return packed
    try:
        size = lib.libdeflate_gzip_compress(handle, raw, len(raw), out, len(out))
    finally:
        lib.libdeflate_free_compressor(handle)
    if size:
        packed = out[:size]
        if gzip.decompress(packed) != raw:
            raise ValueError("SPZ payload changed during compression")
    return packed


def encode(name, cloud):
    count = len(cloud.alphas)
    colors, harmonics = bake(name, cloud)
    header = struct.pack("<4sIIBBBB", b"NGSP", 3, count, 4, cloud.position_bits, 1, 0)
    raw = b"".join((header, cloud.positions, cloud.alphas, colors,
                    cloud.scales, cloud.rotations, harmonics))
    assert len(raw) == 16 + 92 * count
    return pack_cloud(raw), colors, harmonics


def write(name, cloud):
    encoded, colors, harmonics = encode(name, cloud)
    count = len(cloud.alphas)
    dst = OUT / (name + ".spz")
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_bytes(encoded)
    print(f"{name}: {count:,} degree-four splats, {len(encoded):,} bytes", flush=True)
    return colors, harmonics


def stage_light():
    """The live sprite pass samples the same local ambient cubes as Blood."""
    data = bytearray(b"HCL1")
    for name, samples in probes().items():
        if name == "packet":  # No live actors on the distant steamer.
            continue
        label = name.encode("ascii")
        data.extend(struct.pack("<BHH", len(label), len(samples), support(name)))
        data.extend(label)
        for x, h, z, *cube in samples:
            if any(v != int(v) for v in (x, h, z)):
                raise ValueError(f"{name}: non-integer probe centre")
            data.extend(struct.pack("<3h", int(x), int(h), int(z)))
            # expose() in probes.py has range [0.31, 1.146).
            data.extend(round(c * 200) for color in cube for c in color)
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "bounce.bin").write_bytes(data)


if __name__ == "__main__":
    stage_light()
