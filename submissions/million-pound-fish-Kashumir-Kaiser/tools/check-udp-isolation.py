"""Independent mixed-flight model. Real loopback delivery, injected descriptor failures."""
import socket
import errno
import select
import re
from pathlib import Path
from contextlib import ExitStack
from math import ceil

def batches(rows, start, cap):
    segments = ceil(rows / 105) + int(rows % 105 in (0,104))
    sizes = [min(40, segments - i) for i in range(0, segments, 40)]
    packets = [(i, 1, 42) for i in range(start)]
    packets += [(-i-1, n, 1400*n) for i, n in enumerate(sizes)]
    last=42 if rows%105 in (0,104) else 51+13*(rows%105)
    packets[-1]=(-len(sizes),sizes[-1],1400*(sizes[-1]-1)+last)
    packets += [(start+i, 1, 42) for i in range(63)]
    batch, used = [], 0
    for item in packets:
        if len(batch) == 64 or (cap and used+item[2] > cap):
            yield batch
            batch, used = [], 0
        batch.append(item)
        used += item[2]
    if batch:
        yield batch

def exercise(old, rows, start, cap, fail, rx, tx):
    got, prefix, lost = [], [], 0
    for chunk in batches(rows, start, cap):
        if old and chunk[0][0] < -1 and len(prefix) != -1-chunk[0][0]:
            lost += sum(x[1] for x in chunk)
            continue
        for tag, n, size in chunk:
            if tag < 0:
                if -1-tag == fail:
                    # Force a real terminal UDP message-size error.
                    try:
                        tx.sendto(bytes(65536),rx[0].getsockname())
                    except OSError as error:
                        assert error.errno == errno.EMSGSIZE
                    else:
                        raise AssertionError("oversized UDP send unexpectedly accepted")
                if -1-tag != len(prefix) or -1-tag == fail:
                    lost += n
                    continue
                prefix.append(-1-tag)
            else:
                tx.sendto(bytes([tag])*size,rx[tag].getsockname())
                got.append(rx[tag].recv(1400)[0])
    assert not select.select(rx,[],[],0)[0]
    if not old:
        assert prefix == list(range(fail))
        assert lost == ceil(rows/105)-40*fail
        assert got == list(range(start+63))
    return sum(tag >= start for tag in got)

with ExitStack() as stack:
    tx = stack.enter_context(socket.socket(type=socket.SOCK_DGRAM))
    rx = [stack.enter_context(socket.socket(type=socket.SOCK_DGRAM)) for _ in range(126)]
    for dest in rx:
        dest.bind(('127.0.0.1', 0))
        dest.settimeout(1)
    assert exercise(True, 4201, 63, 0, 0, rx, tx) == 0
    cases = 0
    for rows in (4201, 20000):
        for start in range(64):
            for cap in (0, 262144):
                for fail in range(ceil(rows/4200)):
                    assert exercise(False, rows, start, cap, fail, rx, tx) == 63
                    cases += 1
    print(f'{cases} partial-flight cases passed. Original 0/63, isolated 63/63.')

# Reconstruct both kinds of compact payload, then inject a failure at each
# possible prefix of the widened plain datagrams. Inspect actual UDP bytes.
from itertools import product
codes = (errno.EINVAL, errno.EMSGSIZE, errno.EOPNOTSUPP, errno.ENOPROTOOPT)
source = Path(__file__).resolve().parents[1] / 'crates/server/src'
udp = (source/'udp.rs').read_text()
gate = udp.split('fn unsupported_gso(',1)[1].split('}',1)[0]
assert 'unsupported_gso(' in (source/'udp/port_queue.rs').read_text()
assert 'unsupported_gso(err.raw_os_error()' in udp
fallback_codes={getattr(errno,name) for name in re.findall(r'libc::(E[A-Z]+)',gate)}
assert 'segments>1' in gate and fallback_codes==set(codes)
def supported_fallback(code, count):
    return count>1 and code in fallback_codes
assert not supported_fallback(errno.EAGAIN,3)

with socket.socket(type=socket.SOCK_DGRAM) as rx, socket.socket(type=socket.SOCK_DGRAM) as tx:
    rx.bind(('127.0.0.1', 0))
    rx.settimeout(1)
    tx.connect(rx.getsockname())
    for kind, code, cut in product(('stride', 'scatter'), codes, range(4)):
        fragments = [bytes([i+1])*n for i,n in enumerate((1395,1395,1221))]
        packed = b''.join(fragments)
        if kind == 'stride':
            fragments = [packed[i:i+1395] for i in range(0,len(packed),1395)]
        plain = [p.ljust(1400,b'\0') for p in fragments[:-1]] + fragments[-1:]
        assert supported_fallback(code,3) and not supported_fallback(code,1)
        accepted, offsets, stamp = 0, [], 0
        for index, part in enumerate(plain):
            if index == cut:
                break
            tx.send(part)
            data = rx.recv(1400)
            offsets.append(data[0]-1)
            accepted += len(data)
        if len(offsets)==3:
            stamp=99
        assert offsets == list(range(cut))
        assert accepted == (0,1400,2800,4021)[cut] and (stamp==99)==(cut==3)
        assert sum(map(len,plain))-accepted == (4021,2621,1221,0)[cut]
    print('32 modeled offload rejections passed with UDP byte checks.')

# Scaled allocation experiment, not the Rust allocator or the server. Touch
# the chunks so that RSS counts resident pages. Retained capacity and RSS
# can diverge because a process can keep freed pages mapped.
import sys
if sys.platform.startswith('linux'):
    def rss():
        with open('/proc/self/status') as status:
            return {k:int(rest.split()[0]) for k,rest in
                    (line.split(':',1) for line in status if ':' in line)
                    if k in ('VmRSS','VmHWM')}
    print('Independent 256-viewer allocation probe in KiB. Baseline',rss())
    for width in (8,16,8,16):
        n=21999
        per=1300//(8+width)
        entry=ceil(n/per)
        assert entry == {8:272,16:408}[width]
        departure=ceil(n/300)
        chunks=[[bytearray(b'I'*1300) for _ in range(entry)] for _ in range(256)]
        for owner in chunks:
            owner.extend(bytearray(b'L'*1300) for _ in range(departure))
        del owner
        full=rss()
        for i in range(128):
            chunks[i].clear()
        assert sum(map(len,chunks))==128*(entry+departure)
        half=rss()
        chunks.clear()
        assert not chunks
        print(width,'byte names, entry + exit',full,'after half ACK',half,'after disconnect',rss())
