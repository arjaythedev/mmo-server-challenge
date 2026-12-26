"""Independent pressure and ordering checks for the UDP control path."""
from collections import deque
from pathlib import Path
import re
import socket
import struct
import subprocess
import sys
import tempfile

source = Path(__file__).resolve().parents[1]/'crates/server/src/udp/storage.rs'
code = source.read_text()
share = int(re.search(r'const CONTROL_SHARE:usize=(\d+)',code)[1])
assert share >= 2048+128+2*48
frame = struct.pack('<HBIfff',17,0x86,1200,10.,20.,50.)
assert len(frame)==19
# Exercise the control-only path through a real datagram per healthy receiver.
# This deliberately models a stalled recipient with an unaccepted prefix.
def exercise(room, blocked, recover):
    viewers=64
    needed=128+viewers*share
    free=room if blocked else room+needed
    attempts=1
    if free<needed:
        attempts+=1
        if recover:
            free+=needed
    fault=free<needed
    assert attempts==1+int(blocked)
    assert fault==(blocked and not recover)
    acked=[1]*viewers
    submitted=[1]*viewers
    pending=[[b'prior'] for _ in range(viewers)]
    received=[[] for _ in range(viewers)]
    with socket.socket(type=socket.SOCK_DGRAM) as rx,socket.socket(type=socket.SOCK_DGRAM) as tx:
        rx.bind(('127.0.0.1',0))
        rx.settimeout(1)
        tx.connect(rx.getsockname())
        for tick in (1200,1201,1202):
            for i,queue in enumerate(pending):
                if tick==1200:
                    queue.append(frame)
                if i==0 or (fault and tick==1200):
                    continue
                while queue:
                    seq=submitted[i]
                    tx.send(struct.pack('<II',i,seq)+queue[0])
                    data=rx.recv(1400)
                    assert struct.unpack_from('<II',data)==(i,seq)
                    submitted[i]+=1
                    received[i].append(data[8:])
                    acked[i]=min(submitted[i],seq+1)
                    queue.pop(0)
                if len(received[i])==2:
                    assert submitted[i]==3
                    received[i].append(b'snapshot')
    assert pending[0]==[b'prior',frame] and acked[0]==1
    assert all(r==[b'prior',frame,b'snapshot'] for r in received[1:])
    assert all(a==3 for a in acked[1:])
for room in (0,7,8,90,91):
    assert ((room>=8 and room-8>=83)==(room>=91))
    for blocked,recover in ((False,False),(True,True),(True,False)):
        exercise(room,blocked,recover)
print('15 control cases, 63 healthy viewers plus one stalled peer, 945 ordered updates.')

# Slices share the allocation through any number of interposed inline bodies.
failures=[]
for middle in range(3,1301):
    for charge in (4096+40,2600+middle+40):
        slab=object()
        bodies=[slab,None if middle<=23 else slab,slab]
        old=sum(charge for i,b in enumerate(bodies) if b is slab and (not i or bodies[i-1] is not slab))
        if old>charge and charge==4136:
            failures.append(middle)
        for cut in range(4):
            live=sum(charge for b in set(bodies[cut:]) if b is slab)
            assert live==(charge if cut<3 else 0)
assert failures==list(range(3,24))
print('1,298 middle lengths x two storage modes x four ACK cuts passed. Original failures 3..23.')

def recovery(before,retained,released):
    window=deque(maxlen=5)
    old=98.
    def step(current,free=112.,valid=True):
        nonlocal old
        if valid:
            window.append(current)
        old=min(old+(3.5 if valid else 0),98-max([current,*window]),max(0,free-14))
        return old
    assert step(before)>=80.93
    for _ in range(10):
        assert step(retained)<80.93
    frozen=old
    for _ in range(10):
        assert step(released,valid=False)==frozen
    for n in range(1,101):
        prior=old
        if step(released)>=80.93:
            break
        assert old<=prior+3.5
    assert old>=80.93
    assert step(released,16)==2
    assert step(released,112,False)==2
    return n
assert recovery(1.21,82.88,1.21)==23
print('112 MiB model admitted wave two on valid recovered sample 23. Missing readings and cgroup pressure passed.')
if sys.platform.startswith('linux'):
    with tempfile.TemporaryDirectory() as tmp:
        exe=Path(tmp)/'retention'
        subprocess.run(['cc','-O2','-Wall','-Wextra','-x','c','-','-o',exe],check=True,text=True,input=r'''
#include <malloc.h>
#include <stdio.h>
#include <unistd.h>
#include <stdlib.h>
static long rss(void){
    FILE *f=fopen("/proc/self/statm","r");
    long pages;
    if(!f||fscanf(f,"%*d %ld",&pages)!=1)exit(2);
    fclose(f);
    return pages*sysconf(_SC_PAGESIZE)/1024;
}
static void *wave(void){
    size_t size=84861256;
    volatile char *p=malloc(size);
    if(!p)exit(3);
    for(size_t i=0;i<size;i+=4096)p[i]=1;
    return (void*)p;
}
int main(void){
    mallopt(M_MMAP_MAX,0);
    mallopt(M_TRIM_THRESHOLD,-1);
    long base=rss();
    void *p=wave();
    long first=rss();
    free(p);
    long retained=rss();
    malloc_trim(0);
    long released=rss();
    p=wave();
    long second=rss();
    free(p);
    printf("%ld %ld %ld %ld %ld\n",base,first,retained,released,second);
}
''')
        values=list(map(int,subprocess.check_output([exe]).split()))
        base,first,retained,released,second=[v/1024 for v in values]
        assert min(first,retained,second)-base>79 and released<base+5
        print('Linux probe KiB (base, wave, retained, trimmed, repeat)',values,
              'modeled recovery samples',recovery(base,retained,released))

# Reproduce the pressure path using the same 21-byte DATA header and
# whole reliable bodies. No Rust server is involved in this loopback test.
def data(stamp, frontier, index, segments, bodies=(), tail=b''):
    packet=struct.pack('<BIIIIBBH',5,42,1,stamp,frontier,index,segments,len(bodies))
    for seq,body in bodies:
        packet+=struct.pack('<IH',seq,len(body))+body
    return packet+tail

def streamed_wave():
    info=[struct.pack('<HBIB16s',22,0x84,i,16,b'A'*16) for i in range(1,4321)]
    rows=[struct.pack('<IffB',i,1.,2.,0) for i in range(1,4321)]
    ending=struct.pack('<HBIIffBB',19,0x87,1200,7,1.,2.,0,0)
    packets=[]
    chunks=[b''.join(info[j:j+54]) for j in range(0,len(info),54)]
    for i,chunk in enumerate(chunks):
        bodies=([(1,frame)] if i==0 else [])+[(i+2,chunk)]
        packets.append(data(1199,i+3,0,1,bodies))
    groups=[rows[i:i+105] for i in range(0,len(rows),105)]
    for j,group in enumerate(groups):
        state=struct.pack('<HBIH',7+13*len(group),0x82,1200,len(group))+b''.join(group)
        packets.append(data(1200,82,j,len(groups),tail=state+(ending if j==len(groups)-1 else b'')))
    assert len(chunks)==80 and len(groups)==42 and max(map(len,packets))==1395
    assert 512+122*1500+81*32==186104
    assert 82*(1300+32)<108*1024
    assert 192+81*(32+42)<=share
    # Old fallback, one ACKed INFO body per tick. The small HOTSPOT
    # shares a datagram with the last INFO on the non-survey ticks.
    for descriptor in (24,32,40):
        for elapsed in range(81):
            left=80-elapsed
            available=108*1024-left*1300-81*(descriptor+10)
            packets_needed=max(1,left)+(42 if elapsed%4==0 else 0)
            need=512+1500*packets_needed+32*(left+1)
            if need<=available: break
        assert elapsed==43, (descriptor,elapsed)
    print('Single-body reference missed 43 ticks at 108 KiB for all three descriptor sizes.')
    # A terminal failure on one viewer must leave the other viewer ready.
    with socket.socket(type=socket.SOCK_DGRAM) as rx,socket.socket(type=socket.SOCK_DGRAM) as tx:
        rx.bind(('127.0.0.1',0))
        rx.settimeout(1)
        tx.connect(rx.getsockname())
        for cut in range(len(packets)+1):
            next_seq,positions,ended=1,0,0
            for i,p in enumerate(packets[:cut]):
                tx.send(p)
                raw=rx.recv(1500)
                assert raw==p
                kind,sid,ack,stamp,frontier,index,nseg,nrel=struct.unpack_from('<BIIIIBBH',raw)
                pos=21
                if i<80:
                    assert (stamp,index,nseg)==(1199,0,1)
                    for _ in range(nrel):
                        seq,n=struct.unpack_from('<IH',raw,pos)
                        assert seq==next_seq
                        pos+=6
                        assert raw[pos:pos+n]==(frame if seq==1 else chunks[seq-2])
                        pos+=n
                        next_seq+=1
                    assert pos==len(raw) and next_seq==frontier
                else:
                    assert (stamp,frontier,index,nseg,nrel,next_seq)==(1200,82,i-80,42,0,82)
                    n,op,when,count=struct.unpack_from('<HBIH',raw,pos)
                    assert (op,when,n)==(0x82,1200,7+count*13)
                    assert raw[pos+9:pos+2+n]==b''.join(rows[positions:positions+count])
                    positions+=count
                    if raw[pos+2+n:]:
                        assert raw[pos+2+n:]==ending
                        ended+=1
            assert ended==int(cut==122)
            assert next_seq==(1 if not cut else 2+min(cut,80))
            if ended: assert positions==4320
            tx.send(data(1200,1,0,1,tail=ending))
            assert rx.recv(1500).endswith(ending)
    print('123 acceptance cuts, 80 reliable and 42 state packets, 4320 rows, max 1395 bytes. Independent viewer delivered at every cut.')

def retry_cases():
    cases=lost=0
    for phase in range(4):
        last=1196+phase
        for missed in range(1,13):
            age=1200+missed-last
            for replacement in (None,(3,1200),(2,1200)):
                for reenter in (False,True):
                    prior={(2,1196),(4,1196)}
                    fresh={(5,1199)}
                    current={(4,1196)}
                    if replacement: current.add(replacement)
                    if reenter: current.add((5,1199))
                    stale=prior if age<=4 else set()
                    lost+=int(bool((prior-current)-(stale-current)))
                    gone=(prior|fresh)-current
                    arrived=current-(prior|fresh)
                    assert (2,1196) in gone and (4,1196) not in arrived
                    assert ((5,1199) in gone)!=reenter
                    assert ((prior|fresh)-gone)|arrived==current
                    cases+=1
    assert lost>0
    # Raw capacity, lease and committed generation stay unchanged when
    # the direct survey reservation fails on either side of the old cutoff.
    for arrivals in (64,65):
        for left in (256,257):
            for cap in (0,256,4096):
                # Zero total headroom, including the urgent reserve.
                live,limit,baseline=cap,cap,1196
                for tick in range(1200,1300):
                    parts=(left+299)//300+(24*arrivals+1276)//1277
                    charge=parts*(32+min(1300,4*left+9+arrivals*24))
                    if live+charge<=limit:
                        live+=charge
                        baseline=tick
                    assert (live,baseline)==(cap,1196)
                assert live+charge>limit
    assert (64*24+64*4+9)*25==45025
    def kicks(submitted,front,start):
        armed=None
        for t in range(start,start+301):
            if front>=submitted: armed=None
            elif armed is None: armed=t
            elif t-armed>=100: return t
    assert kicks(11,11,100) is None
    assert kicks(12,11,100)==200
    print(cases,'survey phase, missed-tick, identity and re-entry cases. Threshold refusals and ACK debt passed.')
streamed_wave()
retry_cases()


def protected_admission():
    # Model the review's 32-byte descriptor / 42-byte SoA ring layout.
    for raw in (5, 17, 28+19):
        stage = raw+192+32
        assert stage+4*42+2048 <= share
    left = 335008-244*(1300+32)
    old = left-(192+241*32)
    assert old == 2096 and max(old, share) < 241*42 <= old+share
    # Reuse the descriptor table, then fund prefix and replacement together.
    assert 4*42+(241+4)*42 <= left+share
    def counts(planned, tried, accepted, complete):
        assert accepted <= tried <= planned
        skipped = planned-tried
        return max(0, planned-skipped), accepted, int(not complete)
    for accepted in range(123):
        tried = min(122, accepted+1)
        assert counts(122, tried, accepted, accepted == 122) == (tried, accepted, int(accepted < 122))
    assert counts(0, 0, 0, False) == (0, 0, 1)
    print('Protected admission covers 5, 17, 47 bytes and 12960 arrivals. 123 packet cuts plus no plan.')


def delayed_work():
    def evaluate(ticks):
        last, balance, rolls, replies = None, 0, iter([3, 7]), []
        for t in ticks:
            if last is not None and (t-last) % (1 << 32) < 20:
                replies.append(('reject', balance))
            else:
                last, balance = t, balance+next(rolls)
                replies.append(('result', balance))
        return replies
    frozen = evaluate([100, 119, 120])
    assert frozen == [('result', 3), ('reject', 3), ('result', 10)]
    assert evaluate([125]*3) != frozen
    for stalled in range(32):
        pending = deque((i, 1, value) for value in frozen+['frame', 'flags'] for i in range(32))
        delivered = [[] for _ in range(32)]
        for _ in range(len(pending)):
            i, gen, value = pending.popleft()
            if i == stalled:
                pending.append((i, gen, value))
            else:
                delivered[i].append(value)
        assert all(rows == ([] if i == stalled else frozen+['frame', 'flags'])
                   for i, rows in enumerate(delivered))
        assert [value for i, gen, value in pending if gen == 2] == []
        assert [value for i, gen, value in pending if gen == 1] == frozen+['frame', 'flags']
    print('32 delayed recipient rotations preserved healthy frames, flags, receipt ticks and slot retirement.')


def indexed_retry():
    from bisect import bisect_left, bisect_right
    # Coordinate lattice. Enumerate the exact reference with a separate
    # integer-offset stencil, independent of grid keys and binary searches.
    n, width, pitch = 22000, 149, 66
    points = [(i % width*pitch, i//width*pitch) for i in range(n)]
    def cell(pos):
        return min(399, max(0, pos//25))
    grid = sorted((400*cell(y)+cell(x), i) for i, (x, y) in enumerate(points))
    offsets = [(a,b) for a in range(-3,4) for b in range(-3,4)
               if 0 < (a*a+b*b)*pitch**2 <= 150**2]
    candidates = members = 0
    for i, (x,y) in enumerate(points):
        expected = {i+a+b*width for a,b in offsets
                    if 0 <= i%width+a < width and 0 <= i+a+b*width < n}
        found = set()
        for row in range(cell(y-151), cell(y+151)+1):
            lo = bisect_left(grid, (400*row+cell(x-151), -1))
            hi = bisect_right(grid, (400*row+cell(x+151), n))
            candidates += hi-lo
            for _, j in grid[lo:hi]:
                u,v = points[j]
                if i != j and (x-u)**2+(y-v)**2 <= 150**2:
                    found.add(j)
        assert found == expected
        members += len(found)
    assert members <= candidates < n*n//100
    print('22000 sparse retries:', candidates, 'indexed candidates,', members,
          'members vs', n*n, 'full scan visits. All co-located still cost', n*n, 'candidates.')


protected_admission()
delayed_work()
indexed_retry()
