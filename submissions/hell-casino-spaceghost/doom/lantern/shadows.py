"""Opaque faces from the Retina scene in the local coordinates of each light."""
from functools import cache


@cache
def _scene(rings, packet):
    from probes import scene
    return scene(rings, packet=packet)


@cache
def _opaque(field):
    batches, eyes = _scene(field in ("boiler-ring", "moonwake-ring"), field == "packet")
    origin, _ = eyes[field]
    panels = []
    for material, faces in batches.items():
        # Translucent glass and the area emitters have nonzero radiance.
        if any(material[4:7]):
            continue
        for a, b, axis, _ in faces:
            # Subtract the same origin as the probes and flip north to back.
            lo = (a[0]-origin[0], a[1]-origin[1], origin[2]-b[2])
            hi = (b[0]-origin[0], b[1]-origin[1], origin[2]-a[2])
            panels.append((lo, hi, axis))
    return panels


@cache
def shutters(field, x, h, z, reach):
    """Cull once per lamp, including shadow casters in neighbouring deck tiles."""
    light = (x, h, -z)
    nearby = []
    for lo, hi, axis in _opaque(field):
        plane = lo[axis]
        if abs(plane-light[axis]) < .5:
            continue
        distance = sum(max(a-p, p-b, 0)**2 for p, a, b in zip(light, lo, hi))
        if distance < reach*reach:
            u, v = ((1,2), (0,2), (0,1))[axis]
            nearby.append((distance, (axis, plane, lo[u], hi[u], lo[v], hi[v])))
    # Opaque hits can end the search early.
    return tuple(panel for _, panel in sorted(nearby))
