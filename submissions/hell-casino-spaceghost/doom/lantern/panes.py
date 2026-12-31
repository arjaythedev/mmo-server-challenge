"""Push the lead and the glass relief out from the two screens and fanlight."""
from functools import cache
import math
from pathlib import Path
import struct
import subprocess
import tempfile

import optics

HERE = Path(__file__).resolve().parent
TRANSOM = HERE / "atelier" / "transom.png"


@cache
def triptych(width, height):
    rgb = subprocess.check_output(["magick", TRANSOM, "-resize", f"{width}x{height}!",
                                   "-alpha", "off", "-depth", "8", "rgb:-"])
    if len(rgb) != width*height*3:
        raise ValueError("Unexpected triptych size")
    colors = [rgb[i:i+3] for i in range(0,len(rgb),3)]
    with tempfile.TemporaryDirectory() as work:
        src, dst = Path(work)/"picture", Path(work)/"axes"
        src.write_bytes(struct.pack("<4sII", b"HGP\1", width, height) +
                        b"".join(rgb+b"\xff" for rgb in colors))
        subprocess.run([optics.BAKER, src, dst], check=True)
        axes = dst.read_bytes()
        if len(axes) != 2*width*height:
            raise ValueError("incomplete glass tensor")
    # The dark tracery stands proud of the coloured panes.
    relief = [.42*min(1, max(0, (46-max(rgb))/28)) for rgb in colors]
    return colors, axes, relief


def ellipse(c, s, width, shear, height):
    """Push the Gaussian covariance through a local arch or panel transform."""
    m = math.hypot(c, s)
    amount = min(1, m)
    across, along = (.65-.19*amount)**2, (.65+.27*amount)**2
    avg = (across+along)/2
    k = (across-along)/(2*m) if m else 0
    a, b, d = avg+k*c, k*s, avg-k*c
    # J C Jᵀ for J = [[width, 0], [shear, height]].
    xx = width*width*a
    xy = width*(shear*a+height*b)
    yy = shear*shear*a+2*shear*height*b+height*height*d
    spread = math.hypot(xx-yy, 2*xy)
    # Half of the principal axis angle gives the quaternion.
    q = math.sin(.25*math.atan2(2*xy, xx-yy))
    return (math.sqrt((xx+yy+spread)/2), math.sqrt((xx+yy-spread)/2), .18), (0, 0, q)


def panel(cloud, start, z, opening=None, *, back=False):
    # The wall shader resolves the high-frequency colour on each side
    # of the partition. Geometry carries the raised cames and reflections.
    # The curved fanlight hangs free, so give it more samples per foot.
    width, rows = (768,256) if opening else (384,128)
    colors, axes, relief = triptych(width,rows)
    pitch = 436/width if opening else 1
    face = 1 if back else -1
    for col in range(width):
        x = start+(col+.5)*pitch
        if opening:
            # Parameterise the arch by source column. No rows are lost to
            # nearest-neighbour lookup in the narrow crown of the window.
            lift = opening(x)
            top = 127+49*lift
            height = (67-14*lift)/rows
            slope = opening(x+pitch/2)-opening(x-pitch/2)
        else:
            top, height, slope = rows, 1, 0
        for row in range(rows):
            i = row*width+col
            h = top-(row+.5)*height
            shear = slope*(49+14*(row+.5)/rows)
            shape, q = ellipse((axes[2*i]-128)/127, (axes[2*i+1]-128)/127, pitch, shear, height)
            # Transform the bevel gradient with the inverse transpose.
            left = i-1 if col else i
            right = i+1 if col+1 < width else i
            above = i-width if row else i
            below = i+width if row+1 < rows else i
            du = (relief[right]-relief[left])/2
            dv = (relief[above]-relief[below])/2
            dy = dv/height
            dx = (du-shear*dy)/pitch
            length = math.hypot(dx, dy, 1)
            normal = (-dx/length, -dy/length, face/length)
            finish = optics.LEAD if relief[i] > .2 else optics.STAIN
            alpha = .99 if opening else .055+.39*relief[i]
            cloud.dot((x,h,z+face*relief[i]), shape, colors[i], alpha, q, finish, normal)
