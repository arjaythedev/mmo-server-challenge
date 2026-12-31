"""Validate the linear-light bake, without requiring a GPU or Retina."""
from pathlib import Path
import gzip
import json
import math
import sys

LANTERN = Path(__file__).resolve().parents[1] / "doom" / "lantern"
sys.path.insert(0, str(LANTERN))
import channel
import moonlight
import stairwell
from stage import GAS, columns, fixtures, salon_lamps
from optics import pack_cloud
from panes import ellipse
from footlights import LightBook
from probes import AXES, BAY, RESOLUTION, SAMPLES, irradiance, palace, scene


def test_light_book():
    # A deliberately small chart with two columns of records, two
    # unused texels per row and a partial run at the end of a column.
    w, h = 18, 5
    book = LightBook(w,h)
    none = bytes([128])*72
    short = bytes(range(24)) + none[24:]
    long = bytes(range(184,256))
    records = [short, long, long, long[::-1], none, short, bytes(72), short]
    address = []
    for i,record in enumerate(records):
        book.put(i,[1,0,253,255,32,i],bytes([4,5,i]),record)
    assert book.layers == 5
    # Unpack as the fragment shader does, including the padding before
    # a record whose third row would straddle a texture boundary.
    def read(i,layer):
        j = 4*(layer*w*h+i)
        return book.data[j:j+4]
    for i,record in enumerate(records):
        dc,low,idx = (read(i,k) for k in range(3))
        assert list(dc) == [4,5,i,2] and list(low) == [0,255,i,254] and idx[3] == 33
        code = int.from_bytes(idx[:3],"little")
        address.append(code)
        actual = bytearray(none)
        if code:
            strip,y = divmod((code>>1)-1,h)
            page,x = divmod(strip,w//8)
            for j in range(24 if code&1 else 8):
                actual[3*j:3*j+3] = read((y+j//8)*w+8*x+j%8,3+page)[:3]
        assert actual == record
    assert address == [2,5,5,13,0,2,23,2]
    assert read(len(records),0)[3] == 255


def test_integral(n=32):
    # A hemisphere under constant radiance integrates to that same colour.
    gray = [.17, .43, .81]
    for rgb in irradiance(lambda axis: gray * (n*n), n):
        assert all(abs(a-b) < 1e-8 for a,b in zip(rgb,gray))

    # Check the signed basis, the projected solid angle and the two pole
    # rotations with an analytic sky. Its diffuse average is 1/2 + N/3.
    def gradient(axis):
        pixels = []
        for row in range(n):
            for col in range(n):
                u, v = (2*col+1)/n-1, 1-(2*row+1)/n
                faces = [(1,v,u), (-1,v,-u), (u,1,v), (-u,-1,v), (-u,v,1), (u,v,-1)]
                d = faces[AXES.index(axis)]
                pixels.extend(.5 + .5*x/math.hypot(*d) for x in d)
        return pixels

    for axis, rgb in zip(AXES,irradiance(gradient,n)):
        for component, value in zip(axis,rgb):
            assert abs(.5+component/3-value) < .0003, (axis,rgb)


def test_moonlight():
    assert moonlight.linear(0) == 0 and moonlight.linear(255) == 1
    # Reproject the moon into the browser's cylinder, with the sign
    # change between Retina's Z axis and the northing on the deck.
    x, h, z = moonlight.moon()
    assert abs(math.hypot(x,h,z)-1) < 1e-12 and x > 0 and z < 0
    u = (math.atan2(x,-z)-math.pi/20)*4096/math.tau
    v = 484-4096/math.tau*h/math.hypot(x,z)
    assert abs(u-619) < 1e-9 and abs(v-172) < 1e-9
    # Decode the RGB9E5 words the way the shader will. Cover zero,
    # fractional radiance, exponent rollover, subnormals and saturation.
    for rgb in ((0,0,0), (.063,.081,.162), (1,2,4), (.99999,.31,.44),
                (2**-24,2**-23,0), (13,65408,120000)):
        packed = moonlight.rgb9e5(*rgb)
        unit = 2.0**((packed >> 27)-24)
        for k,c in enumerate(rgb):
            actual = ((packed >> (9*k)) & 511)*unit
            assert abs(min(c,65408)-actual) <= .5*unit


def test_deck_lights():
    ship = palace()
    lamps = set(fixtures(ship))
    assert len(set(columns())) == 16
    for x,z,_,_ in columns():
        plinth = ship.grid[x//BAY,z//BAY]
        assert not plinth.walk and plinth.step == 20
    lights = set(salon_lamps())
    assert len(lights) == 8 and all((*p,*GAS) in lamps for p in lights)
    # Both independent MAP01 approaches climb towards a single crest.
    for d in range(16,576,32):
        for sign in (-1,1):
            stair = ship.grid[0,sign*(3744-d)//BAY]
            assert stair.step == stairwell.floor_height(d)+40
    assert len(set(stairwell.lamps())) == 42


def test_windows():
    # Rebuild each 2D covariance from the two stored radii and the SPZ
    # quaternion. The arch transform includes a large shear at the ends.
    for angle in (0, math.pi/4, -math.pi/3, math.pi/2):
        c, s = math.cos(angle), math.sin(angle)
        for width, shear, height in ((1, 0, 1), (436/384, 4.9, .51), (436/384, -1.2, .42)):
            (r, t, _), (qx, qy, qz) = ellipse(c*c-s*s, 2*c*s, width, shear, height)
            assert qx == qy == 0 and 0 < t <= r
            a = 2*math.asin(qz)
            u, v = math.cos(a), math.sin(a)
            for x, y in ((1, 0), (0, 1), (1, -1)):
                # Along the edge and across it in the original image.
                i, j = width*x + shear*y, height*y
                expected = (.46*(i*c+j*s))**2 + (.92*(j*c-i*s))**2
                actual = (r*(x*u+y*v))**2 + (t*(y*u-x*v))**2
                assert abs(expected-actual) < 1.e-9
    assert ellipse(0, 0, 1, 0, 1)[0] == (.65, .65, .18)


def test_shutters():
    from shadows import shutters
    # The private ring's iron cover blocks the overhead lamp. The wall
    # marked at the same coordinates on the public deck stays independent.
    rings = shutters("boiler-ring", 0, 122, 0, 263)
    cover = (0, 66, 0, 64, -15, 15)
    assert cover in rings
    assert (0, -366, 0, 64, 2353, 2383) not in shutters("promenade", -432, 122, -2368, 263)
    assert cover not in shutters("boiler-ring", 0, 122, 0, 40)
    # The packet's lowest balcony intercepts light from the one above.
    for deck, windows in zip(channel.DECKS, channel.LIGHTS, strict=True):
        assert deck[1] == len(windows) and set(windows) <= set("012")
    ship = shutters("packet", *channel.pos(158,135,0), 120)
    assert any(axis == 1 and plane == 74+5-136 for axis,plane,*_ in ship)
    # The winter garden's top panes emit light. The top of its table
    # casts a shadow, with north and south reversed for SPZ coordinates.
    table = shutters("winter-garden", 0, 132, 0, 280)
    assert (1, 26, -91, 91, -61, 61) in table
    assert all(axis != 1 or plane != 164 for axis, plane, *_ in table)
    assert (2, -61, -91, 91, 0, 26) in table
    assert all(a < b and c < d for _, _, a, b, c, d in (*table, *rings))


def test_probes():
    stored = json.loads((LANTERN / "irradiance.json").read_text())
    layout = scene(True)[1] | scene(False)[1] | scene(packet=True)[1]
    assert stored.keys() == layout.keys()
    ship = palace()
    for name, (origin, samples) in layout.items():
        data = stored[name]
        assert len(data) == len(samples), name
        assert len({tuple(p[:3]) for p in data}) == len(data)
        for p, eye in zip(data, samples):
            assert p[:3] == [a-b for a,b in zip(eye,origin)], (name,p[:3])
            if name == "stairwell":
                x,h,z = p[:3]
                assert h-stairwell.floor_height(abs(z)) in (27,103)
                assert -224 < x < 224 and abs(z) < 576
            if name == "packet":
                x,h,z = p[:3]
                assert -1100 < x < 1200 and -136 < h < 540 and 1400 < z < 2400
            elif origin[0] < 9000:  # Table pavilions are outside MAP01.
                x,h,z = eye
                sector = ship.grid[x//BAY,z//BAY]
                assert sector.walk and sector.step < h < sector.height, (name, eye)
            assert len(p) == 9
            for face in p[3:]:
                assert len(face) == 3 and all(.31 <= x < 1.15 for x in face)
        assert len({tuple(p[3]) for p in data}) > 1, name
    count = sum(map(len, stored.values()))
    print(f"{count} ambient cubes, {count*6*RESOLUTION**2*SAMPLES:,} primary paths")


if __name__ == "__main__":
    # The optional compressor must leave the entire SPZ byte stream intact.
    for raw in (b"", bytes(range(256)), bytes(range(256))*512):
        encoded = pack_cloud(raw)
        assert gzip.decompress(encoded) == raw
        assert len(encoded) <= len(gzip.compress(raw, compresslevel=9, mtime=0))
    test_integral()
    test_light_book()
    test_moonlight()
    test_deck_lights()
    test_windows()
    test_probes()
    test_shutters()
