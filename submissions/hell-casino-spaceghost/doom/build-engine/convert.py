"""Convert the shipped Hellboat WAD into a native Build board and tile library."""
from collections import defaultdict
from functools import cache
import gzip
import math
from pathlib import Path
import struct

WEB = Path(__file__).resolve().parents[2] / "web"


def name(raw):
    return raw.rstrip(b"\0").decode("ascii")


def lumps(wad):
    _, count, start = struct.unpack_from("<4sII", wad)
    return {name(key): wad[offset:offset+length] for offset, length, key in
            struct.iter_unpack("<II8s", wad[start:start+16*count])}


def materials(data):
    # Compose the same indexed Doom patches that the salon uses in its WAD.
    names = [name(n[0]) for n in struct.iter_unpack("8s", data["PNAMES"][4:])]
    textures = {}
    for directory in ("TEXTURE1", "TEXTURE2"):
        blob = data.get(directory)
        if not blob:
            continue
        count = struct.unpack_from("<I", blob)[0]
        for (off,) in struct.iter_unpack("<I", blob[4:4+4*count]):
            key, _, w, h, _, n = struct.unpack_from("<8sIhhIh", blob, off)
            textures[name(key)] = (w, h, list(struct.iter_unpack("<hhHhh", blob[off+22:off+22+n*10])))
    def tile(key):
        if key == "F_SKY1":
            key = "SKY1"
        if key in data and len(data[key]) == 4096:
            src = data[key]
            return 64, 64, bytes(src[y*64+x] for x in range(64) for y in range(64))
        w, h, patches = textures[key]
        pixels = bytearray(w*h)
        for left, top, patch_id, _, _ in patches:
            patch = data[names[patch_id]]
            pw = struct.unpack_from("<H", patch)[0]
            for px in range(pw):
                x = left+px
                if not 0 <= x < w:
                    continue
                at = struct.unpack_from("<I", patch, 8+4*px)[0]
                while patch[at] != 255:
                    y, length = patch[at:at+2]
                    for j in range(length):
                        dest = top+y+j
                        if 0 <= dest < h:
                            pixels[x*h+dest] = patch[at+3+j]
                    at += length+4
        return w, h, pixels
    return tile


def board(data, tile):
    vertices = list(struct.iter_unpack("<hh", data["VERTEXES"]))
    sides = list(struct.iter_unpack("<hh8s8s8sH", data["SIDEDEFS"]))
    sectors = list(struct.iter_unpack("<hh8s8shhh", data["SECTORS"]))
    # MAP01's convex rooms have one directed boundary at each vertex. Keep both
    # sides of a red wall paired after sorting each loop into Build wall order.
    loops = [dict() for _ in sectors]
    for start, end, _, _, _, face, back in struct.iter_unpack("<7H", data["LINEDEFS"]):
        for v1, v2, side, opposite in ((start,end,face,back),(end,start,back,face)):
            if side != 65535:
                loop = loops[sides[side][5]]
                assert v1 not in loop
                loop[v1] = (v2,side,opposite)
    order, ranges, indices = [], [], {}
    for loop in loops:
        v = next(iter(loop))
        first = len(order)
        for _ in range(len(loop)):
            end, side, other = loop[v]
            assert side not in indices
            indices[side] = len(order)
            order.append((v, end, side, other))
            v = end
        assert v == order[first][0]
        ranges.append((first,len(loop)))
    spawn_x,spawn_y,angle,_,_ = next(t for t in struct.iter_unpack("<hhhhh",data["THINGS"]) if t[3] == 1)
    # The authored sectors are convex rectangles, including split edges for shared walls.
    def contains_spawn(loop):
        xs, ys = zip(*(vertices[v] for v in loop))
        return min(xs) <= spawn_x < max(xs) and min(ys) <= spawn_y < max(ys)
    spawn_sector = next(i for i, loop in enumerate(loops) if contains_spawn(loop))
    # JFBuild's v8 uses the same records and raises the sector/wall counts.
    if len(sectors)>4096 or len(order)>16384:
        raise ValueError("MAP01 exceeds JFBuild v8 board limits")
    version = 8 if len(sectors)>1024 or len(order)>8192 else 7
    out = bytearray(struct.pack("<iiiihhH",version,spawn_x*16,-spawn_y*16,-(sectors[spawn_sector][0]+41)*256,
                                round(-angle*2048/360)%2048,spawn_sector,len(sectors)))
    for (floor, ceil, flat, top, light, _, tag), (first, count) in zip(sectors, ranges):
        shade = max(0,(232-light)//8)
        sky = name(top) == "F_SKY1"
        out += struct.pack("<hhii4hbBBBhhbBBBBBhhh",first,count,-ceil*256,-floor*256,
                           int(sky),0,tile(name(top)),0,0 if sky else shade,0,0,0,
                           tile(name(flat)),0,shade,0,0,0,0,0,tag,0,-1)
    out += struct.pack("<H",len(order))
    for i, (v, end, side, other) in enumerate(order):
        x,y = vertices[v]
        nx,ny = vertices[end]
        px,py,upper,lower,mid,sec = sides[side]
        mate = indices[other] if other != 65535 else -1
        adj = sides[other][5] if mate >= 0 else -1
        picture = mid if mate < 0 else lower if sectors[adj][0] != sectors[sec][0] else upper
        first,count = ranges[sec]
        next_point = first+(i-first+1)%count
        repeat = min(255,max(1,round(math.hypot(nx-x,ny-y)/8)))
        shade = max(0,(232-sectors[sec][4])//8) + (2 if x==nx else 0)
        out += struct.pack("<ii6hb5Bhhh",x*16,-y*16,next_point,mate,adj,int(mate<0),tile(name(picture)),
                           0,shade,0,repeat,8,px%256,py%256,0,0,-1)
    out += struct.pack("<H",0)
    return out


def palette(data):
    rgb = data["PLAYPAL"][:768]
    colors = list(struct.iter_unpack("BBB",rgb))
    @cache
    def nearest(r,g,b):
        return min(range(256),key=lambda i:(colors[i][0]-r)**2+2*(colors[i][1]-g)**2+(colors[i][2]-b)**2)
    blend = bytes(nearest(*((a+b)//8*4 for a,b in zip(c,d))) for c in colors for d in colors)
    return bytes(c//4 for c in rgb) + struct.pack("<H",32) + data["COLORMAP"][:32*256] + blend


def main():
    data = lumps(gzip.decompress((WEB/"doom/freedoom-base.gz").read_bytes()))
    data.update(lumps((WEB/"maps/hellcasino.wad").read_bytes()))
    ids = {}
    level = board(data, lambda key: ids.setdefault(key,len(ids)))
    get_tile = materials(data)
    tiles = [get_tile(key) for key in ids]
    art = bytearray(struct.pack("<4I",1,len(tiles),0,len(tiles)-1))
    for field in (0,1):
        art += b"".join(struct.pack("<H",t[field]) for t in tiles)
    art += bytes(4*len(tiles)) + b"".join(t[2] for t in tiles)
    files = {"hellboat.map":level,"tiles000.art":art,"palette.dat":palette(data)}
    grp = b"KenSilverman" + struct.pack("<I",len(files))
    grp += b"".join(struct.pack("<12sI",n.encode(),len(d)) for n,d in files.items())
    (WEB/"build-engine/hellboat.grp.gz").write_bytes(gzip.compress(grp+b"".join(files.values()),mtime=0))
    print(f"Hellboat: {len(level)} map bytes, {len(tiles)} materials")


if __name__ == "__main__":
    main()
