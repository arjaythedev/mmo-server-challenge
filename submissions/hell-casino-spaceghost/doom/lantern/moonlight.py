"""Illuminate the deck from the same cylinder as the browser's exterior."""
from array import array
from functools import cache
import math
import subprocess

from optics import HERE

WIDTH, HEIGHT = 1024, 512
# Centre of the luminous disc in the 4,096 by 724 cylinder.
MOON_X, MOON_Y = 619, 172
RADIUS = 4096/math.tau
PHASE = math.pi/20


def moon():
    # Retina uses a right-handed camera. MAP01 north is negative Z.
    a = MOON_X/RADIUS + PHASE
    h = math.atan((484-MOON_Y)/RADIUS)
    return math.sin(a)*math.cos(h), math.sin(h), -math.cos(a)*math.cos(h)


def rgb9e5(r, g, b):
    """Linear radiance with three unsigned mantissas and a shared exponent."""
    value = max(r, g, b)
    if value <= 0:
        return 0
    e = min(31, max(0, math.frexp(value)[1]+15))
    scale = 2.0**(24-e)
    if value*scale >= 511.5 and e < 31:
        scale *= .5
        e += 1
    return (min(511, round(r*scale)) | (min(511, round(g*scale)) << 9) |
            (min(511, round(b*scale)) << 18) | (e << 27))


def linear(v):
    s = v / 255
    return s / 12.92 if s <= .04045 else ((s+.055)/1.055)**2.4


@cache
def environment():
    # The fourth channel describes orientation. Let all splats, including
    # those with small orientation bytes, contribute their full radiance.
    path = HERE.parents[1]/"web/lantern/waterline.webp"
    rgb = subprocess.check_output(["magick", path, "-alpha", "off", "-depth", "8", "rgb:-"])
    if len(rgb) != 4096*724*3:
        raise ValueError("Rebuild the 4,096 by 724 river first")
    lut = [linear(i) for i in range(256)]
    night = (.038, .082, .165)
    sky, water = (.044,.099,.261), (.032,.076,.12)
    result = array("I")
    # The centre column looks north. Integrate in linear space before
    # quantization. Four neighbouring azimuths cover a lookup texel.
    shift = round(RADIUS*PHASE)
    columns = [[3*((4*i+j-2048-shift) % 4096) for j in range(4)] for i in range(WIDTH)]
    for j in range(HEIGHT):
        elevation = math.pi*(.5-(j+.5)/HEIGHT)
        t = math.tan(elevation)
        y = 484 - RADIUS*t
        # Outside the vertical reach of the painted cylinder continue
        # into the dark zenith and the unlit water below the steamer.
        fill = sky if y < 0 else water
        fade = min(1, max(0, -y/135, (y-724)/260))
        if fade == 1:
            result.extend([rgb9e5(*fill)] * WIDTH)
            continue
        span = RADIUS*(1+t*t)*math.pi/HEIGHT
        if y > 628:
            d = math.exp((628-y)/96)
            span *= d
            y = 724 - 96*d
        lo = max(0, min(723, round(y-span/2)))
        hi = min(724, max(lo+1, round(y+span/2)))
        rows = [3*4096*k for k in range(lo, hi)]
        weight = 2.25*(1-fade)/(4*len(rows))
        r0, g0, b0 = [a + fade*(b-a) for a,b in zip(night,fill)]
        for column in columns:
            r = g = b = 0.0
            for row in rows:
                for u in column:
                    k = row + u
                    r += lut[rgb[k]]
                    g += lut[rgb[k+1]]
                    b += lut[rgb[k+2]]
            result.append(rgb9e5(r0+weight*r, g0+weight*g, b0+weight*b))
    return result
