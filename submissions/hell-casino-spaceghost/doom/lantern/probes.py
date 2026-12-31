"""Optional offline bake. Run against BenGFly/retina's salida/c_api directory.

The checked-in ambient cubes let artists rebuild SPZ files without Vulkan.
Only the v2 C API is needed, with no bindings or external Python packages.
"""
from array import array
from collections import defaultdict
import ctypes as c
import hashlib
import json
import math
import os
from pathlib import Path
import sys

import channel
import moonlight
import stairwell
from stage import BAY, columns, fixtures, palace, salons, slabs, walls
from tables import ROOMS, NORTH, SOUTH, CEILING

AXES = [(1,0,0), (-1,0,0), (0,1,0), (0,-1,0), (0,0,1), (0,0,-1)]
RESOLUTION, SAMPLES, BOUNCES = 48, 128, 6


def vec(values):
    return (c.c_float * len(values))(*values)


class Retina:
    def __init__(self, folder):
        self.api = c.CDLL(str(folder / "libretina.so"))
        self.api.blood_thread_enter()
        if self.api.retina_api_version() != 2:
            raise RuntimeError("Expected Retina C API v2")
        self.shaders = os.fsencode(folder / "shaders")
        self.h = c.c_uint64()
        if self.api.retina_new(c.byref(self.h)) != 1:
            raise RuntimeError("retina_new failed")

    def call(self, name, *args):
        # Blood's slice ABI is a pointer immediately followed by size_t.
        params = [self.h]
        for a in args:
            params.append(a)
            if isinstance(a, (bytes, c.Array)):
                params.append(c.c_size_t(len(a)))
        code = getattr(self.api, "retina_"+name)(*params)
        if code != 1:
            message = c.create_string_buffer(512)
            self.api.retina_error(self.h, message, c.c_size_t(511))
            raise RuntimeError(f"{name} ({code}) {message.value!r}")

    def geometry(self, dye, quads):
        # One static mesh per finish. The eight authored values are
        # linear reflectance, roughness, emissive radiance and metallic.
        mat = c.c_uint32()
        self.call("add_material", vec([*dye, 0, .01, .005, .003, 0, 1.5, 1, 0, .5, 0,
                                      .05, 0, 0, 0, .5, 0, 0, 0, 0, 0]), c.byref(mat))
        xyz, normals, indices = array("f"), array("f"), array("I")
        for a, b, axis, sign in quads:
            start = len(xyz)//3
            # The coordinate change reverses winding.
            u, v = (axis+1)%3, (axis+2)%3
            if sign > 0:
                u, v = v, u
            normal = [0, 0, 0]
            normal[axis] = sign
            for i, j in ((0,0), (1,0), (1,1), (0,1)):
                p = list(a)
                p[u], p[v] = (a,b)[i][u], (a,b)[j][v]
                xyz.extend((p[0]/25, p[1]/25, -p[2]/25))
                normals.extend((normal[0], normal[1], -normal[2]))
            indices.extend(start+i for i in (0,1,2,0,2,3))
        mesh, obj = c.c_uint64(), c.c_uint64()
        self.call("add_mesh", (c.c_float*len(xyz)).from_buffer(xyz),
                  (c.c_float*len(normals)).from_buffer(normals), (c.c_float*(8*len(quads)))(),
                  (c.c_uint32*len(indices)).from_buffer(indices), None, c.c_size_t(0), c.byref(mesh))
        self.call("add_object", mesh, mat, vec([1,0,0, 0,1,0, 0,0,1, 0,0,0]), c.byref(obj))

    def open(self, size, samples):
        self.size = size
        sky = moonlight.environment()
        self.call("set_panorama", moonlight.WIDTH, moonlight.HEIGHT,
                  (c.c_uint32*len(sky)).from_buffer(sky))
        self.call("set_sun", vec(moonlight.moon()), vec([1.27,.92,.63]), c.c_float(2.3))
        self.call("configure", size, size, 1, samples, BOUNCES, 0)
        self.call("set_exact", 1)
        self.call("set_tracer", 1)
        self.call("open", self.shaders)
        device = c.create_string_buffer(512)
        self.api.retina_device(self.h, device, c.c_size_t(511))
        self.device = device.value.decode()
        print(self.device, flush=True)

    def face(self, position, axis):
        x, h, z = position
        eye = [x/25, h/25, -z/25]
        target = [p+d for p,d in zip(eye, axis)]
        self.call("set_camera", vec(eye), vec(target), *map(c.c_float, (0,90,0,0)))
        self.call("render", 0)
        pixels = (c.c_float*(self.size*self.size*3))()
        self.call("read_plane", 0, pixels)
        return pixels

    def close(self):
        self.call("free")
        self.api.blood_thread_leave()


WOOD = (.34,.14,.067,.54, 0,0,0,0)
METAL = (.22,.28,.32,.32, 0,0,0,.6)
BRASS = (.82,.49,.18,.25, 0,0,0,.72)
GLASS = (.09,.38,.4,.28, .35,.86,1.52,.05)
FINISH = dict(HCGLASS=GLASS, HCIRON=METAL, METAL2=METAL, HCGILT=BRASS, HCBRASS=BRASS,
              HCRUNNER=(.38,.03,.06,.8,0,0,0,0), HCTILE=(.31,.4,.39,.34,0,0,0,0),
              HCLINEN=(.68,.56,.41,.86,0,0,0,0), HCFELT=(.04,.22,.15,.85,0,0,0,0),
              HCWATER=(.018,.09,.13,.1,0,0,0,.5))


def scene(rings=False, *, packet=False):
    faces = defaultdict(list)

    def quad(material, a, b, normal):
        axis = next(i for i,n in enumerate(normal) if n)
        if all(i == axis or a[i] < b[i] for i in range(3)):
            faces[material].append((a, b, axis, normal[axis]))

    def luminous(x, h, z, r, g, b, size):
        quad((0,0,0,.7, 18*r,18*g,18*b,0), (x-size,h,z-size), (x+size,h,z+size), (0,-1,0))

    if packet:
        return faces, channel.stage(quad, luminous, WOOD, METAL, BRASS, FINISH["HCWATER"])

    ship = palace()

    def box(material, x, z, dx, dz, height):
        quad(material, (x-dx,height,z-dz), (x+dx,height,z+dz), (0,1,0))
        for sign in (-1,1):
            xx, zz = x+sign*dx, z+sign*dz
            quad(material, (xx,0,z-dz), (xx,height,z+dz), (sign,0,0))
            quad(material, (x-dx,0,zz), (x+dx,height,zz), (0,0,sign))

    for s, x, z, xx, zz in slabs(ship.grid):
        quad(FINISH.get(s.floor,WOOD), (x,s.step,z), (xx,s.step,zz), (0,1,0))
        if s.top != "F_SKY1":
            quad(FINISH.get(s.top,WOOD), (x,s.height,z), (xx,s.height,zz), (0,-1,0))
    for nx, nz, k, low, high, texture, a, b in walls(ship.grid):
        p,q = ((k,low,a),(k,high,b)) if nx else ((a,low,k),(b,high,k))
        quad(FINISH.get(texture,WOOD), p, q, (nx,0,nz))
    for x,z,_,_ in columns():
        bay = ship.grid[x//BAY,z//BAY]
        assert bay.floor == "HCGILT" and bay.step == 20 and not bay.walk
        box(METAL, x, z, 8, 8, 160)
    for x,h,z,r,g,b,reach in fixtures(ship):
        luminous(x,h,z,r,g,b, reach*.047)

    # Each cloud uses the local coordinates of the corresponding browser
    # camera. Keep all rays in MAP01 coordinates until the bake is finished.
    eyes = {}
    if rings:
        # The rings share the public map's walls and sky but have private
        # cover. Trace a second scene so the boilers can't shadow the lobby.
        for name, x, z, light in (("boiler-ring",-432,-2368,(1,.63,.27)),
                                  ("moonwake-ring",1952,2500,(.32,.72,1))):
            eyes[name] = (x,0,z), [(x+i,h,z+j) for i in (-105,0,105) for j in (-76,0,76)
                                     for h in (34,94)]
            for side in (-1,1):
                v = x + side*78
                box(METAL, v, z, 12, 15, 64)
                for dz in (-18,18):
                    luminous(v,19,z+dz,*light,3)
                for dz in (-104,-52,0,52,104):
                    luminous(x+144*side,37,z+dz,*light,4)
            luminous(x,122,z,*light,14)
            # Sample the far side of each rail as well. These probes light
            # the machinery and the lanterns seen through the proscenium.
            for edge in (-169,174):
                side = 1 if edge < 0 else -1
                lip = z + edge
                eyes[name][1].extend((x+i,h,lip+side*28) for i in (-60,0,60) for h in (27,92))
                if name == "moonwake-ring":
                    for i in (-136,-68,68,136):
                        luminous(x+i*.75,79,lip-12,.52,1.52,2.10,4)
                    continue
                # The firebeds are vertical area lights. Their bars stand
                # in front of the emitter and occlude it in the ray scene.
                for i in (-60,0,60):
                    u = x+i
                    box(METAL,u,lip,19,.72,36)
                    v = lip+side*.89
                    quad((0,0,0,.9, 12,3.6,.78,0), (u-14,7,v), (u+14,28,v), (0,0,side))
                    for j in range(-14,15,4):
                        box(METAL,u+j,lip+2*side,.71,.71,28)
                for i in (-118,-100,98,125):
                    box(BRASS,x+i,lip,5.4,5.4,76)
                for i in (-229,-116,0,116,229):
                    luminous(x+i,93,lip-31*side,1,.63,.27,5)
        return faces, eyes

    eyes["stairwell"] = stairwell.stage(quad, luminous, WOOD, METAL, BRASS)
    for z in (3216,3408,3600):
        luminous(0,175,z,1.4,.78,.32,17)
    # Select a walkable position close to the middle of each occupied
    # square. Never trace from inside a cabinet or a solid pier.
    for name, origin, spacing in (("promenade",(0,0,0),256), ("bonded-freight",(4800,0,0),192),
                                  ("dead-letter-quay",(4800,0,2240),192)):
        candidates = defaultdict(list)
        for (i,j),sector in ship.grid.items():
            if not sector.walk or sector.height-sector.step < 64:
                continue
            x, z = i*BAY+BAY//2, j*BAY+BAY//2
            if name == "promenade":
                if (i,j) in ship.district_cells:
                    continue
            elif (i,j) not in ship.district_cells or abs(z-origin[2]) >= 768:
                continue
            gx, gz = (x-origin[0])//spacing, (z-origin[2])//spacing
            dx, dz = x-origin[0]-gx*spacing-spacing//2, z-origin[2]-gz*spacing-spacing//2
            candidates[gx,gz].append((dx*dx+dz*dz, x, sector.step+44, z))
        samples = [min(candidates[k])[1:] for k in sorted(candidates)]
        if name == "promenade":
            # The scenery extends up to the trusses. Trace the upper gallery
            # separately from the light reflected off the carpet and rails.
            for x,h,z in samples.copy():
                s = ship.grid[x//BAY,z//BAY]
                if abs(x) < 384 and s.height-s.step >= 160:
                    samples.append((x,s.height-38,z))
            # Trace both the light on the sheltered seats and the spill
            # through the columns onto the open boards at the rail.
            for x,z in salons():
                for dx in (-192,-96,0,96,192):
                    for h in (42,98):
                        samples.append((x+dx,h,z))
                for dx in (-288,288):
                    for h in (39,94):
                        samples.append((x+dx,h,z))
            for x in (-1824,1824):
                for sign in (-1,1):
                    for z in (3088,3200):
                        samples.append((x,32,sign*z))
            for gate in ship.places:
                if gate.get("portal"):
                    for dz in (-72, 104):
                        samples.append((gate["x"],47,gate["y"]+dz))
        eyes[name] = origin, samples
    # The tabletop pavilions live in their own frames in the browser.
    # Stage them beyond MAP01 so they cannot shadow the native salons.
    for i, (name, w, felt, panel, metal) in enumerate(ROOMS):
        x = 9000+1800*i
        eyes[name] = (x,0,0), [(x+dx,h,z) for dx in (-w+46,0,w-46)
                                for z in (-168,0,153) for h in (38,97)]
        quad(WOOD, (x-w,0,SOUTH), (x+w,0,NORTH), (0,1,0))
        quad(GLASS if i==2 else WOOD, (x-w,CEILING,SOUTH), (x+w,CEILING,NORTH), (0,-1,0))
        dye = tuple((v/255)**2.2 for v in felt)
        rx, rz = (91,61) if i==2 else (148,81)
        box((*dye,.8,0,0,0,0), x, 0, rx, rz, 26)
        post = tuple((v/255)**2.2 for v in panel)
        for side in (-1,1):
            for z in (-220,-77,74,205):
                box((*post,.56,0,0,0,0), x+side*(w-4), z, 3.4, 3.4, 143)
            for z in (-77,205):
                lamp = (.48,.92,1.25) if i == 2 else (1,.8,.55)
                luminous(x+side*(w-11),111,z,*lamp,8)
        luminous(x,132,0,1.8,1.2,.78,23)
    return faces, eyes


def irradiance(face, n):
    """Cosine convolution of a 90-degree cubemap in linear light."""
    sums = [[0.,0.,0.] for _ in AXES]
    weights = [0.]*6
    for axis in AXES:
        data = face(axis)
        x,y,z = axis
        # Retina uses forward × Y except when looking straight up or
        # down, when its camera uses forward × Z instead.
        right = (-z,0,x) if not y else (y,0,0)
        up = (0,1,0) if not y else (0,0,1)
        for j in range(n):
            for i in range(n):
                u,v = (2*i+1)/n-1, 1-(2*j+1)/n
                direction = [a+u*b+v*d for a,b,d in zip(axis, right, up)]
                # Solid angle contributes r^-3, the unit cosine r^-1.
                area = 1/(1+u*u+v*v)**2
                for k,t in enumerate(direction):
                    side = 2*k+(t<0)
                    w = abs(t)*area
                    weights[side] += w
                    for channel in range(3):
                        value = data[3*(j*n+i)+channel]
                        if not math.isfinite(value):
                            raise ArithmeticError("non-finite Retina light")
                        sums[side][channel] += max(0,value)*w
    return [[v/w for v in rgb] for rgb,w in zip(sums,weights)]


def expose(cube):
    # The native plate already contains direct light. Compress the probe
    # into the ambient range so lit windows and gas lamps retain headroom.
    return [[round(base+.76*value/(value+.22),5)
             for base,value in zip((.31,.32,.386),rgb)] for rgb in cube]


def checkpoints(folder, device, batches, eyes):
    """An offline CPU bake can span hours. Resume only the same trace."""
    root = os.environ.get("RETINA_CACHE")
    if not root:
        return None
    key = hashlib.sha256(Path(__file__).read_bytes())
    key.update(repr((device, list(batches.items()), eyes, moonlight.moon())).encode())
    key.update(moonlight.environment())
    for path in [folder / "libretina.so", *sorted((folder / "shaders").glob("*"))]:
        if path.is_file():
            key.update(path.name.encode())
            key.update(hashlib.sha256(path.read_bytes()).digest())
    cache = Path(root) / key.hexdigest()
    cache.mkdir(parents=True, exist_ok=True)
    return cache


def trace(folder, layout):
    batches, eyes = layout
    engine = Retina(folder)
    result = {}
    try:
        for finish, faces in batches.items():
            engine.geometry(finish, faces)
        engine.open(RESOLUTION, SAMPLES)
        cache = checkpoints(folder, engine.device, batches, eyes)
        for room, (origin, samples) in eyes.items():
            result[room] = []
            for i,p in enumerate(samples):
                local = [a-b for a,b in zip(p,origin)]
                path = cache / f"{room}-{i}.json" if cache else None
                if path and path.is_file():
                    cube = json.loads(path.read_text())
                else:
                    light = irradiance(lambda axis: engine.face(p, axis), engine.size)
                    cube = expose(light)
                    if path:
                        scratch = path.with_suffix(f".{os.getpid()}.tmp")
                        scratch.write_text(json.dumps(cube))
                        scratch.replace(path)
                result[room].append([*local,*cube])
                print(room, i+1, "/", len(samples), local, flush=True)
    finally:
        engine.close()
    return result


def main():
    if len(sys.argv) != 2:
        raise SystemExit("usage: python3 probes.py PATH/TO/retina/salida/c_api")
    folder = Path(sys.argv[1]).resolve()
    result = trace(folder, scene(True))
    result.update(trace(folder, scene(False)))
    result.update(trace(folder, scene(packet=True)))
    # One line per physical probe keeps diffs readable.
    rows = [f'  "{name}": [\n    '+",\n    ".join(map(json.dumps,batch))+"\n  ]"
            for name,batch in result.items()]
    Path(__file__).with_name("irradiance.json").write_text("{\n"+",\n".join(rows)+"\n}\n")


if __name__ == "__main__":
    main()
