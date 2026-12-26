"""Independent finite checks for the current, packet and deadline models."""
import hashlib, json, struct
from collections import Counter
from itertools import product
from math import hypot, ceil
from pathlib import Path

root = Path(__file__).resolve().parents[1]
def read(name):
    return (root / name).read_text()
if not __debug__:
    raise RuntimeError("Checks require Python assertions")
cfg = json.loads(read('data/core.json'))
for section, values in {'world':dict(size=10000,tick_hz=20,speed=100,near=50,aoi=150,aoi_keep=155,far_every=4),
                        'terrain':dict(cell=25,grid=400,layers=4),
                        'hotspot':dict(every_ticks=1200,radius=200,margin=500,max_jump=3000)}.items():
    assert values.items() <= cfg[section].items()
rust = read('crates/server/src/game/current.rs')
proof = read('verified/Current.lean')
for fragment in ('online<crate::harbor::spawn_count()', 'in crate::harbor::roads()',
                 "WATER[i]==b'L' && map.allowed(i,0)",
                 'col as u16*25+12,row as u16*25+12', 'abs_diff(4775)',
                 'phase>=1196','tick>=1200&&phase<700','self.safe<8','peak>=143',
                 'max(0.)','2500.125','2499.875'):
    assert fragment in rust, fragment
for fragment in ('t % 1200','1196 ≤ phase t','phase t < 700','min (n+1) 8',
                 '6430776000','1028966400','308874','26773','66000000','22937600'):
    assert fragment in proof, fragment
for f, parts in [('crates/common/src/map.rs',['if d<best.0','(0..self.cells.len()).filter']),
                 ('crates/server/src/udp/port_queue.rs',['P:usize=16','DEPTH:usize=4','LIMIT:usize=256*DGRAM_MAX']),
                 ('config/threshold.env',['TIDE_CURRENT=on','TIDE_PORT_PIPELINE=on'])]:
    assert all(p in read(f) for p in parts)
header,hot,*rows=read('terrain.txt').splitlines()
surface=json.loads(read('web/surface.json'))
assert (header,hot)==('free 3','hotspot 2')
assert all(len(a)==400 and all(len(r)==400 for r in a) for a in [rows,surface])
masks=''.join(rows)
kinds=''.join(surface)
assert Counter(masks)=={'1':156314,'3':48,'5':3638}
assert set(kinds)==set('WVPDSsdLCRF')
assert all(m=={'P':'3','V':'5'}.get(k,'1') for m,k in zip(masks,kinds))
anchors=[(i%400,i//400) for i,c in enumerate(masks) if c=='3']
expected=[(x+a,y) for y in range(189,193) for x in (63,183,303) for a in range(4)]
assert anchors==expected
# A spanning tree over all layer-0 cells (left, else up) plus one
# vertical edge per other legal state. Each edge decreases this rank.
states=0
for i,m in enumerate(map(int,masks)):
    assert m&1
    if i:
        parent=i-1 if i%400 else i-400
        assert parent<i and int(masks[parent])&1
    for l in range(4):
        if m&(1<<l):
            states+=1
            if l: assert l in (1,2) and m&1
            for target in range(4):
                for unlocked in (False,True):
                    result=16 if not m&(1<<target) else 17 if target==2 and not unlocked else 0
                    assert (result==0)==(target==0 or (m==3 and target==1) or (m==5 and target==2 and unlocked))
assert states==163686
# Every representable f32 straddling a boundary in the closed world.
# Monotonic division and truncation cover the intervening intervals.
def single(x):
    return struct.unpack('<f',struct.pack('<f',x))[0]
for t in range(0,10001,25):
    bits=struct.unpack('<I',struct.pack('<f',t))[0]
    for b in range(max(0,bits-1),bits+2):
        x=struct.unpack('<f',struct.pack('<I',b))[0]
        if 0<=x<=10000:
            assert min(399,int(single(x/25)))==min(399,int(x//25)),(t,x)
# A horizontal displacement of at most 3000 plus a generous f64 guard
# cannot reach the far site. Pair every far-center candidate with its
# nearer same-row candidate. Squared-distance margins are huge even
# after allowing 0.01 units for reflection and comparison error.
for c,r in anchors:
    if c>=303:
        assert (c-120,r) in anchors and (c+0.5)*25-1500>4675.01
    if c<67:
        assert (c+120,r) in anchors and (c+0.5)*25+1500<4574.99
assert hypot(3087.5,87.5)+1e-6<3088.74
assert hypot(2350.01,100.01)<2999.99 and 3650>3000.01
assert 4725-3000.01>500 and 4825+3000.01<9500
# Town arrivals start on a village square or a walkable road. Eleven
# dock cells are valid for navigation but excluded from the town deck.
town=json.loads(read('web/starter-town.json'))
starts=[tuple(p) for p in town['spawns']]
roads=[tuple(p) for p in town['roads']]
assert len(set(starts))==len(starts)==12
assert len(set(roads))==len(roads)==546
assert all(0<=c<400 and 0<=r<400 for c,r in starts+roads)
assert Counter(surface[r][c] for c,r in roads)=={'L':535,'D':11}
eligible=[(c,r) for c,r in roads if surface[r][c]=='L' and int(rows[r][c])&1]
assert len(eligible)==535 and len(set(starts+eligible))==542
sites=[]
for cells,offset,jitter in [(starts,12.5,0.),(eligible,12.,1.5)]:
    for c,r in cells:
        assert surface[r][c]=='L' and int(rows[r][c])&1
        x,y=25*c+offset,25*r+offset
        for u,v in product((x-jitter,x+jitter),(y-jitter,y+jitter)):
            assert (u//25,v//25)==(c,r)
        sites.append((x,y,jitter))
# Every legal event lies within 50 units per axis of its venue center.
# Bound distance to that box, including both extremes of launch jitter.
bounds=[]
for cx in (1625,4625,7625):
    gaps=[(abs(x-cx),abs(y-4775),50+j) for x,y,j in sites]
    lo=min(hypot(max(0,x-w),max(0,y-w)) for x,y,w in gaps)
    hi=max(hypot(x+w,y+w) for x,y,w in gaps)
    bounds.append((int(lo),ceil(hi)))
assert bounds==[(7042,9263),(4281,6802),(2149,5031)]
print('Town launch sites',len(starts),'village,',len(eligible),'road, distance bounds',bounds)
# The town capacity is independent of the heavier burst scheduling policy.
town_limit=len(starts)+4*len(eligible)
assert town_limit==2152
source=''.join(rust.split())
assert f'constTOWN_LIMIT:usize={town_limit:_};' in source and 'online>=TOWN_LIMIT' in source
assert 'constFLEET_LIMIT:usize=5_000;' in source and 'online>FLEET_LIMIT' in source
assert 'constWORLD_SAMPLES:usize=16;' in source
assert 'fnspawn(&mutself,map:&TerrainMap,online:usize)' in source
assert 'self.rng.below(10_000_000)asf32/1000.' in source
assert 'if!map.allowed_at(x,y,0){continue}' in source
# All candidate draws fit exactly in f32 before division. By monotonicity
# the two endpoints of every pixel bound all draws for that pixel.
for pixel in range(10_000):
    low=single((1000*pixel)/1000)
    high=single((1000*pixel+999)/1000)
    assert pixel==low<=high<pixel+1
    assert int(single(low/25))==int(single(high/25))==pixel//25
# Every layer-zero cell is legal including all terrain types. Verify that
# the Cartesian product admits every pixel on both axes.
assert all(int(mask)&1 for mask in masks)
assert len(masks)*25**2==100_000_000
world_max=[]
for cx in (1625,4625,7625):
    assert sum(abs(25*(a+0.5)-cx)<=50 and abs(25*(b+0.5)-4775)<=50 for a,b in anchors)==16
    # Include the whole event footprint. The farthest point is a corner.
    world_max.append(ceil(max(hypot(abs(x-cx)+50,abs(y-4775)+50)
                              for x,y in product((0,10000),repeat=2))))
assert world_max==[9941,7567,9313]
print('Town limit',town_limit,'world pixels',len(masks)*25**2,
      'maximum distance bounds',world_max)
print('Map',states,'states, anchors',len(anchors),'SHA256',hashlib.sha256(masks.encode()).hexdigest())
# Exact pooled samples. Each representative stands for 5500 connections.
def replay(swap):
    hist=Counter()
    for first in [10,40]:
        stamp=debt=0
        last=current=10**9
        for t in range(6000):
            w=70 if 100<=t<104 else 40 if 244<=t<252 else 50
            offset=50-first if swap and 104<=t<244 else first
            value=debt+offset
            if t-stamp>=600:stamp,last,current=t,current,10**9
            current=min(current,value)
            hist[1+min(2000,value-min(last,current))]+=5500
            debt=max(0,debt+w-50)
    n=sum(hist.values())
    assert n==66000000
    return [next(b for b in sorted(hist) if sum(v for k,v in hist.items() if k<=b)>=(p*n+99)//100) for p in (95,99)]
assert replay(False)==[1,81] and replay(True)==[1,111]
for n,target in [(4400,257259200),(8000,850544000),(8800,1028966400),(11000,1607738000),(22000,6430776000)]:
    assert n*(13*(n-1)+30*ceil((n-1)/105)+21)==target
assert 13*142*141<256*1024<13*143*142
assert 13*4*142*141<2**20<13*568*567
print('Both 66M-sample schedules, UDP floors and boundary crowd passed.')

# Independent models. The Rust tests also compare actual emitted bytes.
def planned(room,rows):
    first=min(rows,max(0,room-9)//13)
    if first:
        room-=9+13*first
    extra=(rows-first+104)//105
    if extra:
        room=1379-9-13*(rows-first-105*(extra-1))
    return 1+extra+(room<21)

def packed(room,rows):
    segments=1
    while rows:
        if room<22:
            segments+=1
            room=1379
        take=min(rows,(room-9)//13)
        room-=9+13*take
        rows-=take
    return segments+(room<21)

cases=0
for room in range(1380):
    for rows in (0,1,2,102,103,104,105,106,208,209,210,211,4199,4200,21999,26773,26774):
        assert planned(room,rows)==packed(room,rows)
        cases+=1
assert planned(1379,26773)==255 and planned(1379,26774)==256
# Every possible ready subset on both parity lanes and every starting
# cursor. A blocked first socket stays ready at every subsequent turn.
cycles=0
for lane in range(2):
    for mask in range(1,256):
        ready={lane+2*i for i in range(8) if mask>>i&1}
        for cursor in range(16):
            order=sorted(ready,key=lambda p:(p-cursor)%16)
            actual=[]
            for _ in range(2*len(ready)):
                while cursor not in ready:
                    cursor=(cursor+1)%16
                actual.append(cursor)
                cursor=(cursor+1)%16
            assert actual==order*2
            cycles+=1
# All pair permutations cover exactly the twelve unsplit ranks.
from itertools import permutations
for ranks in permutations(range(6)):
    jobs=[j for i in ranks for j in (4+i,15-i)]+[0,1,2,3]
    assert sorted(jobs)==list(range(16))
    assert set(jobs[12:])==set(range(4))
assert Counter(p%4 for p in range(16))=={k:4 for k in range(4)}
print(cases,'packet layouts,',cycles,'ready-lane rotations, 720 split schedules passed.')

# Exercise the very tables included in the server build. These are
# finite checks of the controller model, not end-to-end timing samples.
import re
policy_source=read('crates/server/src/game/adaptive_policy.rs')
def table(name):
    return json.loads(re.search(r'const '+name+r': .*? = (\[.*?\]);',policy_source).group(1))
worker=table('WORKER_POLICY')
widths=table('FORECAST_WIDTHS')
for eight,six,probe,wins in product(range(2),repeat=4):
    key=eight+2*six+4*probe+8*wins
    assert worker[key]==(6 if eight and (wins if six else probe) else 8)

def simulate_workers(cost,old=False,seed=1200):
    samples=[{} for _ in range(4)]
    history=[]
    for i in range(700):
        t=(seed+i)&0xffffffff
        p=t%4
        s=samples[p]
        def fresh(w):
            return w in s and ((t-s[w][0])&0xffffffff)<=32
        wins=6 in s and 8 in s and s[6][1]*100<s[8][1]*96
        if old:
            chosen=6 if fresh(8) and fresh(6) and wins else 8
        else:
            chosen=worker[int(fresh(8))+2*fresh(6)+4*(t//4%4==p)+8*wins]
        s[chosen]=(t,cost(i,chosen))
        history.append(chosen)
    return history
faster_six=lambda i,w:31000 if w==6 else 37000
original=simulate_workers(faster_six,True)
updated=simulate_workers(faster_six)
assert original.count(8)==700 and updated.count(6)>600
for seed in [*range(1200,1216),0xffffff00]:
    for first in (6,8):
        run=simulate_workers(lambda i,w:31000 if (i<350)==(w==first) else 37000,seed=seed)
        assert run[:350].count(first)>280 and run[350:].count(14-first)>280
        for p in range(4):
            turns=run[p::4]
            for i in range(len(turns)-13):
                assert set(turns[i:i+14])=={6,8}
print('700 eligible ticks, six faster: old',dict(Counter(original)),'new',dict(Counter(updated)))

# Scan unordered cell pairs once. Test both axes, asymmetric diagonals,
# world edges and a one-cell change at the 91-unit horizon.
def visited(a,b):
    if a==b:return True
    x,y=sorted((a,b))
    dy=y//400-x//400
    return dy<len(widths) and abs(y%400-x%400)<=widths[dy]
for dx,dy in product(range(400),repeat=2):
    possible=(25*max(0,dx-1))**2+(25*max(0,dy-1))**2<=91**2
    assert visited(0,400*dy+dx)==possible
    assert visited(399,400*dy+399-dx)==possible
for a,b in [((1024,1000),(1100,1000)),((1000,1024),(1000,1100)),
            ((1100,1024.99),(1049.99,1100)),((0,9899),(0,9975))]:
    def cell(p):return int(p[0]//25)+400*int(p[1]//25)
    x,y=cell(a),cell(b)
    assert max(abs(x%400-y%400),abs(x//400-y//400))==4
    assert 50<hypot(a[0]-b[0],a[1]-b[1])<=91
    assert visited(x,y)*2*200*200==80000
print('160,000 cell separations in each orientation and 80,000 directed approach pairs passed.')

def ledger(q,a,c):
    return max(0,min(2**64-1,q+a-c))
for cap in (78125000,250000000):
    for target in range(16):
        port=[0]*16
        global_debt=0
        for t in range(4):
            for p in range(16):
                offered,service=(1000000,0) if p==target else (100000,cap//16)
                port[p]=ledger(port[p],offered,service)
            global_debt=ledger(global_debt,2500000,cap)
        assert global_debt==0 and port[target]==sum(port)==4000000
        assert ledger(port[target],1000000,250000)==4750000
        assert ledger(4750000,0,cap//16)==0
        for _ in range(4):
            port[target]=ledger(port[target],1000000,0)
        assert port[target]==8000000
print('32 isolated stall models passed with 4 MB local debt, 8 MB projected and zero global debt.')

# Counterexample: each endpoint of a cell pair receives both directions.
# The old loop inspected the middle cell before its left edge in 3 orders.
def policy_number(name):
    return int(re.search(r'const '+name+r': u64 = (\d+);',policy_source).group(1))
approach_limit=policy_number('APPROACH_LIMIT')
local_limit=policy_number('LOCAL_BYTE_LIMIT')
assert (approach_limit,local_limit)==(80000,1048576)
def snapshot(order,population,step,old=False,prior=(0,0,0)):
    near=[0]*3
    possible=[0]*3
    def alert(i):
        return possible[i]>=approach_limit or 13*near[i]>=local_limit and 13*near[i]>prior[i]
    early=False
    for i in order:
        n=population[i]
        near[i]+=n*(n-1)
        for j in range(i+1,3):
            delta=step*(j-i)
            weight=2*n*population[j]
            if delta<=50:
                near[i]+=weight
                near[j]+=weight
            elif delta<=91:
                possible[i]+=weight
                possible[j]+=weight
        early|=alert(i)
    return (early if old else any(alert(i) for i in range(3))),near,possible
orders=list(permutations(range(3)))
counts=(141,142,141)
assert sum(snapshot(o,counts,75,old=True)[0] for o in orders)==3
for o in orders:
    active,near,approach=snapshot(o,counts,75)
    assert active and near==[19740,20022,19740] and approach==[40044,80088,40044]
    assert sum(near)*13<local_limit and max(counts)<143
    assert not snapshot(o,(141,141,141),75)[0]
    active,near,_=snapshot(o,(130,130,130),40)
    assert active and near[1]*13==1096810
    assert not snapshot(o,(130,130,130),40,prior=[n*13 for n in near])[0]
print('424 players, three cells: old 3/6, completed totals 6/6. Threshold and stable-history controls passed.')

# Ambiguous occupied bounds in the 16x16 two-corner regression. Count
# them independently of the runtime stencil to confirm budget exhaustion.
def ambiguous_pairs(order):
    for a in order:
        x,y=a%16,a//16
        for b in range(a+1,256):
            dx,dy=25*abs(b%16-x),25*(b//16-y)
            if max(0,dx-23)**2+max(0,dy-23)**2<=2500<=(dx+23)**2+(dy+23)**2:
                yield a,b
forward=list(ambiguous_pairs(range(256)))
backward=list(ambiguous_pairs(reversed(range(256))))
assert len(forward)>512 and set(forward[:512])!=set(backward[:512])
assert sorted(backward)[:512]==forward[:512]
print(len(forward),'ambiguous cell pairs, deterministic selection of 512 passed.')

# Burst with a complete route, four warmup phases, 40 ms of fanout and
# 1,001 us of waiting on each trial. The delay gate stops each trial.
# At tick t the scheduler can only use the service report from t-1.
interval=int(re.search(r'const TRIAL_INTERVAL: u32 = (\d+);',policy_source).group(1))
assert interval==120 and 'let constrained=sent<arrived||lost>0;' in rust
def trials(period,legacy=False,failures=()):
    after=0
    starts=[]
    for t in range(700):
        if t>=4 and t>=after:
            starts.append(t)
            after=t+interval
        recovered=period and t%period==0
        if t in failures or (legacy and recovered):
            after=t+interval
    return starts
expected=list(range(4,700,interval))
assert trials(0,True)==trials(0)==expected
for period in range(1,interval):
    assert not trials(period,True)
    assert trials(period)==expected
for t in range(700):
    # A real failure at the end of t can only affect later ticks.
    before=[x for x in expected if x<=t]
    assert trials(1,failures=[t])==before+list(range(t+interval,700,interval))
assert not trials(1,failures=range(700))
print('Recovered attempts every 1..119 ticks: 0 vs 6 trials in 700 ticks. All 700 failure offsets and continuous stalls passed.')

# Independent admission model with u32 wrapping and one route choice per
# tick. Try continuous rejection, transient rejection and each phase origin.
def trial_replay(origin,blocked,old=False,losses=(),ticks=700):
    requests=[];starts=[]
    cooldown=sweep=None
    rejected=0
    for step in range(ticks):
        t=(origin+step)%2**32
        phase=t%4
        if cooldown is not None and (t-cooldown)%2**32>=interval:cooldown=None
        if sweep is not None and (t-sweep)%2**32>=4:sweep=None;rejected=0
        if step>=4 and cooldown is None and not rejected&(1<<phase):
            requests.append(step)
            weights=([4]+[1]*15) if blocked(step,phase) else [1]*16
            bound=max(max(weights),ceil(sum(weights)/6))
            if old:cooldown=t
            if bound*8*6<=9*sum(weights):
                starts.append(step);cooldown=t;sweep=None;rejected=0
            elif not old:
                if sweep is None:sweep=t
                rejected|=1<<phase
        if step in losses:cooldown=t
    return requests,starts
for i,j in product(range(4),repeat=2):
    block=lambda step,phase:phase==j
    expected=list(range(4+int(i==j),700,120))
    for origin in [i,2**32-8+i]:
        assert trial_replay(origin,block)[1]==expected
        if i==j:assert trial_replay(origin,block,True)==(list(range(4,700,120)),[])
assert trial_replay(0,lambda t,p:True)==(list(range(4,700)),[])
assert trial_replay(0,lambda t,p:t<333)[1][0]==333
assert trial_replay(0,lambda t,p:False,losses=[5,10])[1][:2]==[4,130]
assert trial_replay(0,lambda t,p:False,losses=[5])[1][:2]==[4,125]
print('16 origin/rejection pairs including wrap, all-phase rejection and true loss passed.',
      'Blocked phase 0 starts:',trial_replay(0,lambda t,p:p==0)[1])

def greedy(lengths,limit):
    parts=[]
    for n in lengths:
        assert 0<n<=limit
        if not parts or parts[-1]+n>limit:parts.append(0)
        parts[-1]+=n
    return parts
def burst(n,width):
    incoming=greedy([8+width]*n,1300)
    leaving=greedy([9+4*min(n-k,300) for k in range(0,n,300)],1300)
    entry=greedy([6+x for x in incoming],1379)
    both=greedy([6+x for x in incoming+leaving],1379)
    # Each auxiliary packet is independent. The header of the final one
    # has the same 1/1 layout as the first, irrespective of total count.
    combined=len(entry)-1+packed(1379-entry[-1],n)
    assert sum(incoming+leaving)<=768*1024
    return combined,len(entry),packed(1379,n),sum(incoming+leaving),len(both)
assert burst(14000,16)==(393,260,134,392423,307)
assert burst(21999,8)==(482,272,210,440646,346)
assert burst(21999,16)==(617,408,210,616638,482)
for n,segs in [(253*105,254),(254*105,255),(26773,255),(26774,256)]:
    assert planned(1379,n)==packed(1379,n)==segs
# Every possible first refusal, including FIFO boundaries and a partial
# GSO fallback. New plans must exclude accepted messages until retry due.
for count in [260,307,272,346,408,482]:
    for accepted in range(count+1):
        ack=min(2**32-1,accepted+1)
        retained=list(range(ack,count+1))
        assert len(retained)==count-accepted
        assert (accepted==count)==(not retained)
        assert list(range(1,accepted+1))+retained==list(range(1,count+1))
# Reliable bodies at even indices are still waiting on their retry timers.
# The odd indices are either due retries or first submissions.
for cut in range(41):
    due=list(range(1,80,2))
    sent=[9 if i%2==0 else (5 if i<40 else None) for i in range(80)]
    ready=lambda t:[i for i,stamp in enumerate(sent) if stamp is None or t-stamp>=5]
    assert ready(10)==due
    for i in due[:cut]:sent[i]=10
    assert ready(11)==due[cut:]
    assert ready(14)==sorted(due[cut:]+list(range(0,80,2)))
    assert ready(15)==list(range(80))
limit=256*1024**2
charge=616638-512*1024
assert 2906*charge<=limit<2907*charge
assert 22000*charge==2031700000
print('Burst entry and departure, 254..256 segments, 26,773/26,774 rows and every ACK cut passed.')

def floor(n):
    return n*(13*(n-1)+30*ceil((n-1)/105)+21)
for limit,n in [(78125000,2424),(250000000,4337)]:
    assert floor(n-1)<=limit<floor(n)
for n in (16000,20000,22000):
    print('All-near floor',n,floor(n),'bytes/tick',round(floor(n)*160/1e9,3),'Gbit/s')
