"""Tileable Gaussian finishes and the angular response of the real MAP01 deck."""
import math
import struct
import subprocess
import tempfile
from pathlib import Path

import optics
from carve import Cloud, stair_cloud
from stairwell import floor_height
from promenade import FLOORS, SIZE, reading_lights, wall_pages
from stage import BAY, fixtures, palace

# Same names, in the same order, as the material IDs in doom/engine/facets.h.
FLATS = ("HCPLANK", "HCPARQ", "HCTILE", "HCRUNNER", "HCDAMASK", "HCIRON")
FINISHES = FLATS + ("MAHOGANY", "ROSEWOOD", "HCCOFF", "HCGLASS")


def lossless(path, w, h, data):
    # No premultiplication. Alpha holds angles or components of a sample position.
    assert len(data) == w*h*4 and min(data[3::4]) > 0
    subprocess.run(["magick", "-size", f"{w}x{h}", "-depth", "8", "rgba:-",
                    "-strip", "-define", "webp:lossless=true", path], input=data, check=True)
    if subprocess.check_output(["magick", path, "-depth", "8", "rgba:-"]) != data:
        raise ValueError(f"The codec changed the splats in {path.name}")


class LightBook:
    """An exact dictionary of the RGB spherical harmonics of the room.

    The first three planes contain the mean, position and address
    of a run in the remaining planes. Each row has eight RGB texels.
    One row holds degrees one and two. Two more hold three and four.
    """
    def __init__(self, width, height):
        self.width = width
        self.height = height
        self.plane = bytes([128,128,128,255])*(width*height)
        self.data = bytearray(self.plane*3)
        self.records = {bytes([128])*72: 0}
        self.cursor = 0

    def put(self, index, position, mean, sh):
        code = self.records.get(sh)
        if code is None:
            # No thresholding. The quantized value 128 is precisely zero.
            full = sh[24:] != bytes([128])*48
            rows = 3 if full else 1
            y = self.cursor%self.height
            if y+rows > self.height:
                self.cursor += self.height-y
                y = 0
            page, column = divmod(self.cursor//self.height, self.width//8)
            start = ((page+3)*self.height+y)*self.width+8*column
            if 4*start >= len(self.data):
                self.data.extend(self.plane)
            for i in range(8*rows):
                p = 4*(start + i//8*self.width + i%8)
                self.data[p:p+3] = sh[i*3:i*3+3]
            code = 2*(self.cursor+1)+full
            assert code < (1<<24)
            self.records[sh] = code
            self.cursor += rows
        assert self.data[4*index+3] == 255, "Overlapping light charts"
        # The high byte of each coordinate stays nearly constant across
        # each sector. Store it in alpha so the three RGB planes remain
        # independent pictures of the dye, fine position and dictionary.
        address = code.to_bytes(3, "little")
        for layer, rgb in enumerate((mean, position[1::2], address)):
            p = layer*len(self.plane)+4*index
            self.data[p:p+3] = rgb
            self.data[p+3] = 1 + position[2*layer]

    @property
    def layers(self):
        return len(self.data)//len(self.plane)


class Lightmap:
    """One angular texture per room, even when its SPZ is split between tiles."""
    def __init__(self, width, height):
        self.width, self.height = width, height
        self.slots = {}
        self.clouds = {}

    def add(self, key, cloud):
        self.clouds[key] = cloud
        self.slots[key] = []

    def sample(self, i, j, x, h, z, normal, material, key):
        assert 0 <= i < self.width and 0 <= j < self.height
        # Two unsigned bytes per coordinate, in east, north, height order.
        digits = []
        for p in (x,z,h):
            high,low = divmod(round(p)+8192,256)
            # Zero alpha loses RGB in WebP. Alpha 255 means no sample.
            assert 0 <= high < 254
            digits.extend((high,low))
        self.slots[key].append((j*self.width+i, digits))
        nx,ny,nz = normal
        self.clouds[key].surfaces.extend(struct.pack(
            "<6f4B", x+.32*nx, h+.32*ny, -z-.32*nz, nx,ny,-nz, 128,128,128,material))

    def write(self, name):
        book = LightBook(self.width,self.height)
        for key,tile in self.clouds.items():
            dc, sh = optics.bake(tile.probe, tile)
            for n,(index,digits) in enumerate(self.slots[key]):
                book.put(index, digits, dc[3*n:3*n+3], sh[72*n:72*n+72])
        assert book.layers <= 32, "Lighting atlas exceeds the renderer budget"
        target = optics.OUT/(name+".webp")
        lossless(target,self.width,self.height*book.layers,bytes(book.data))
        samples = sum(map(len,self.slots.values()))
        print(f"{name}: {self.width}x{self.height}, {samples:,} degree-four samples, "
              f"{book.layers} layers, {target.stat().st_size:,} bytes", flush=True)


def gleam(name, lights, grid=None):
    """One row of fixture data and a 64 x 64 occlusion field per lamp.

    The grid is local to the room, right across any SPZ tile boundaries.
    R holds Blood's soft visibility. G is the reflecting surface elevation.
    """
    # The reflected image of a bright bulb remains visible beyond
    # its pool of diffuse light. Cast to twice that radius.
    lights = [(*lamp[:6], min(600, 2*lamp[6])) for lamp in lights]
    columns = 8
    width = columns*64
    height = ((len(lights)+columns-1)//columns)*65
    atlas = bytearray([0,0,0,255])*(width*height)
    levels = bytearray()
    offsets = []
    for n,(x,h,z,r,g,b,reach) in enumerate(lights):
        offset = 4*(n//columns*65*width+n%columns*64)
        offsets.append(offset)
        # First four texels. Signed fixed-point centres and unsigned
        # radius in RG, linear radiance in the three spare blue channels.
        for k,(p,c) in enumerate(((x,r),(z,g),(h,b),(reach,0))):
            struct.pack_into("<HB",atlas,offset+4*k,
                             round(4*p)+(32768 if k<3 else 0), round(48*c))
        step = reach/32
        for j in range(64):
            north = z+(j-31.5)*step
            floor = floor_height(abs(north)) if name == "stairwell" else 0
            for i in range(64):
                if grid is not None:
                    cell = grid.get(((x+(i-31.5)*step)//BAY, north//BAY))
                    floor = cell.step if cell and cell.walk else 0
                levels.append(round(floor)+128)

    with tempfile.TemporaryDirectory() as work:
        src, dst = Path(work)/"receivers", Path(work)/"visibility"
        with src.open("wb") as f:
            f.write(struct.pack("<4sI", b"HCM\1", len(lights)))
            optics.write_lights(f, name, lights)
            f.write(levels)
        subprocess.run([optics.BAKER,src,dst], check=True)
        mask = dst.read_bytes()
    assert len(mask) == len(levels) and any(mask)
    for n,offset in enumerate(offsets):
        for j in range(64):
            at = (n*64+j)*64
            p = offset+4*(j+1)*width
            atlas[p:p+256:4] = mask[at:at+64]
            atlas[p+1:p+256:4] = levels[at:at+64]
    path = optics.OUT/(name+"-gleam.webp")
    lossless(path,width,height,bytes(atlas))
    print(f"{name}: {len(lights)} floor reflections, {path.stat().st_size:,} bytes",flush=True)


def private(name, lights, ring=False):
    """The 3D filigree and the projected panelling share every fixture."""
    gleam(name, lights)
    c = Cloud(1878,name)
    c.lights = lights
    if ring:
        plan = Lightmap(64,48)
        plan.add(name,c)
        for j in range(48):
            for i in range(64):
                x,z = i*5-157.5, j*5-117.5
                metal = abs(x)>112 or abs(z)>80
                plan.sample(i,j,x,.14,z,(0,1,0),optics.IRON if metal else optics.PLANK,name)
    else:
        plan = Lightmap(58,124)
        plan.add(name,c)
        glass = name == "winter-garden"
        for j in range(62):
            z = -264+(j+.5)*492/62
            for i in range(58):
                x = i*8-228
                plan.sample(i,j,x,0,z,(0,1,0),optics.OAK if name == "signal-yard" else optics.TILE,name)
                plan.sample(i,j+62,x,164,z,(0,-1,0),optics.STAIN if glass else optics.WALNUT,name)
    plan.write(name+"-light")


def architecture(grid, sample, quay=False):
    left = min(x for x,_ in grid)
    bottom = min(z for _,z in grid)
    across = 2*(max(x for x,_ in grid)+1-left)
    height = 2*(max(z for _,z in grid)+1-bottom)
    # Ground and ceiling occupy two equally sized grids with a 16-unit
    # step. Extend the edge response into adjacent cells for filtering.
    extend = {(x+i,z+j) for (x,z),s in grid.items() if s.walk
              for i in (-1,0,1) for j in (-1,0,1)}
    for j in range(height):
        for i in range(across):
            x = left*BAY + i*(BAY//2)+BAY//4
            z = bottom*BAY + j*(BAY//2)+BAY//4
            cell = x//BAY,z//BAY
            if cell not in extend:
                continue
            s = grid.get(cell)
            floor = s.step if s and s.walk else 0
            material = FLOORS[s.floor][1] if s and s.floor in FLATS else optics.PLANK
            sample(i,j,x,floor,z,(0,1,0),material)
            if s and s.height > s.step and s.top != "F_SKY1":
                overhead = {"HCIRON":optics.IRON,"HCGLASS":optics.STAIN}.get(s.top,optics.WALNUT)
                sample(i+across,j,x,s.height,z,(0,-1,0),overhead)

    count_walls = 0
    for nx,nz,k,foot,head,wood,a,b,u,v in wall_pages(grid, quay):
        material = optics.IRON if wood in ("METAL2","CEMENT6") else optics.WALNUT
        steps = (head-foot+15)//16
        for i in range(steps):
            h = foot + (head-foot)*(i+.5)/steps
            for j,along in enumerate(range(a+8,b,16)):
                x,z = (k,along) if nx else (along,k)
                sample(u+i,v+j,x,h,z,(nx,0,nz),material)
                count_walls += 1
    return count_walls


def district(name, grid, lights):
    gleam(name, lights, grid)
    plan = Lightmap(256,192)
    tile = Cloud(1878,name)
    tile.lights = lights
    plan.add(name,tile)

    def sample(*args):
        plan.sample(*args,name)

    architecture(grid,sample,True)
    plan.write(name+"-light")


def field():
    # Neutral grey measures the response of the material under the ship's
    # own lights. Bake all three orientations in the same pass per tile.
    ship = palace()
    grid = {p:s for p,s in ship.grid.items() if p not in ship.district_cells}
    lights = [*fixtures(ship), *reading_lights()]
    gleam('promenade', lights, grid)
    left = min(x for x,_ in grid)
    bottom = min(z for _,z in grid)
    across = 2*(max(x for x,_ in grid)+1-left)
    height = 2*(max(z for _,z in grid)+1-bottom)
    gallery = 5*across//2
    width = gallery+56
    plan = Lightmap(width,height)

    def sample(i, j, x, h, z, normal, material, key=None):
        assert 0 <= i < width and 0 <= j < height
        if key is None:
            key = ((x+SIZE//2)//SIZE,(z+SIZE//2)//SIZE)
        if key not in plan.clouds:
            tile = Cloud(1875,"promenade",(key[0]*SIZE,key[1]*SIZE))
            a,b = tile.origin
            tile.lights = [p for p in lights if abs(p[0]-a) <= SIZE/2+p[6]
                           and abs(p[2]-b) <= SIZE/2+p[6]]
            plan.add(key,tile)
        plan.sample(i,j,x,h,z,normal,material,key)

    count_walls = architecture(grid,sample)

    # Three adjacent 56 × 144 charts in the extra strip. The deck and
    # the vault span its full width. The last chart holds two inward faces.
    key = "stairwell"
    stair = stair_cloud(1878)
    gleam(key, stair.lights)
    plan.add(key, stair)
    for j in range(144):
        z = 8*j-572
        h = floor_height(abs(z))
        for i in range(56):
            x = 8*i-220
            sample(gallery+i,j,x,h,z,(0,1,0),
                   optics.KILIM if abs(x) < 65 else optics.OAK,key)
            a = math.pi*((i+.5)/56-.5)
            x, y = 220*math.sin(a), 128+51*math.cos(a)
            dx, dy = -51*math.sin(a), -220*math.cos(a)
            length = math.hypot(dx,dy)
            sample(gallery+i,j+144,x,y,z,(dx/length,dy/length,0),optics.WALNUT,key)
        for side in (-1,1):
            for i in range(22):
                y = 8*i-36
                if z > 0 and y > 10:
                    continue
                u = gallery+i+(28 if side > 0 else 0)
                material = optics.IRON if z > 0 else optics.VELVET if 46 < y < 109 else optics.WALNUT
                sample(u,j+288,side*(220 if z>0 else 223),y,z,(-side,0,0),material,key)

    print(f"{count_walls:,} on walls, {len(plan.slots['stairwell']):,} in the galleries")
    plan.write("footlights")


def fabrics(side=1024):
    names = ("HCRUNNER", "MAHOGANY", "ROSEWOOD") if side == 4096 else FINISHES
    suffix = {1024: "", 2048: "-2x", 4096: "-4x"}[side]
    with tempfile.TemporaryDirectory() as work:
        src, dst = Path(work)/"plane", Path(work)/"twill"
        src.write_bytes(struct.pack("<4sI",b"HCF\1",side))
        subprocess.run([optics.BAKER,src,dst], check=True)
        result = dst.read_bytes()
        layer = side*side*4
        assert len(result) == layer*len(names)
        total = 0
        for i,k in enumerate(names):
            target = optics.OUT/(k+suffix+".webp")
            lossless(target,side,side,result[i*layer:(i+1)*layer])
            total += target.stat().st_size
        print(f"{side*side*len(names):,} surface splats, {total:,} bytes", flush=True)


if __name__=="__main__":
    optics.OUT.mkdir(exist_ok=True,parents=True)
    fabrics()
    fabrics(2048)
    fabrics(4096)
    field()
