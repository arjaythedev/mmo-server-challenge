import sys
path=sys.argv[1]; lo=int(sys.argv[2]); hi=int(sys.argv[3])
wins=[]; cur=None
for line in open(path):
    parts=line.split()
    if not parts: continue
    if parts[0]=='window':
        cur={'ts':parts[1][3:],'ticks':int(parts[2][6:])}; wins.append(cur); continue
    cur[parts[0]]={int(a):int(b) for a,b in (p.split(':') for p in parts[1:])}
def pct(h,ps):
    tot=sum(h.values()); out=[]; 
    if tot==0: return [0]*len(ps)+[0,0]
    ks=sorted(h)
    for p in ps:
        need=max(1,int(-(-p*tot//1))); c=0
        for k in ks:
            c+=h[k]
            if c>=need: out.append(k); break
    mean=sum(k*v for k,v in h.items())/tot
    return out+[ks[-1], round(mean,1)]
def merge(ws,key):
    m={}
    for w in ws:
        for k,v in w.get(key,{}).items(): m[k]=m.get(k,0)+v
    return m
sel=[]
for w in wins:
    if w['ticks']==0: continue
    n=sum(w.get('vis_all',{}).values())/w['ticks']
    w['n']=n
    if lo<=n<=hi: sel.append(w)
print(f"windows={len(sel)} ticks={sum(w['ticks'] for w in sel)} viewers/tick min={min(w['n'] for w in sel):.0f} max={max(w['n'] for w in sel):.0f} from {sel[0]['ts']} to {sel[-1]['ts']}")
print("metric            samples   p50  p90  p99  max  mean")
for key in ['vis_all','vis_hot','near_all','near_hot','block_all','block_hot','cell_all','cell_hot']:
    h=merge(sel,key); r=pct(h,[.5,.9,.99])
    print(f"{key:14s} {sum(h.values()):10d} {r[0]:5d}{r[1]:5d}{r[2]:5d}{r[3]:5d} {r[4]:6}")
if len(sys.argv)>4:
    print("per window: ts n vis_p99 vis_max near_p99 near_max block_p99 hot_n")
    for w in sel:
        a=pct(w['vis_all'],[.99]); b=pct(w['near_all'],[.99]); c=pct(w['block_all'],[.99])
        print(w['ts'][11:19], round(w['n']), a[0],a[1],b[0],b[1],c[0], round(sum(w.get('vis_hot',{}).values())/w['ticks']))
