"""Ship Freedoom's graphics without its campaign levels or music."""
import argparse
import gzip
import re
import struct
from pathlib import Path

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("freedoom", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    raw = args.freedoom.read_bytes()
    magic, count, offset = struct.unpack_from("<4sii", raw)
    assert magic == b"IWAD"
    body = bytearray(12)
    entries = []
    geometry = {b"THINGS", b"LINEDEFS", b"SIDEDEFS", b"VERTEXES", b"SEGS", b"SSECTORS",
                b"NODES", b"SECTORS", b"REJECT", b"BLOCKMAP", b"BEHAVIOR"}
    sprites = False
    for start, size, name in struct.iter_unpack("<ii8s", raw[offset:offset+count*16]):
        key = name.rstrip(b"\0")
        if key == b"S_END":
            sprites = False
        if sprites and key[:4] not in (b"PLAY",b"PISG",b"PISF",b"TFOG",b"PUFF",b"COLU",b"CBRA",b"CAND",b"ELEC"):
            continue
        if key == b"S_START":
            sprites = True
        if key in geometry or re.fullmatch(rb"MAP\d\d|DEMO\d", key):
            continue
        if key.startswith((b"DS", b"DP", b"D_")) and key not in (b"D_RUNNIN", b"DSPISTOL"):
            continue
        entries.append(struct.pack("<ii8s",len(body),size,name))
        body.extend(raw[start:start+size])
    body[:12] = struct.pack("<4sii", b"IWAD", len(entries), len(body))
    body.extend(b"".join(entries))
    args.output.write_bytes(gzip.compress(body,compresslevel=9,mtime=0))

if __name__ == "__main__":
    main()
