//! Bounded temporal geometry certificates for mixed tiles.
//! Only stable identity sequences and verified coordinate envelopes
//! qualify. Current snapshot row offsets may change anywhere else.
//! No player-pair timers, no unbounded N^2 state, no cached membership.
use super::*;

const MIN_SIDE:usize=8;
const MIN_AGE:u8=2; // three valid snapshots before building a matrix
const MAX_ANCHOR_ROWS:usize=65_536;
const MAX_ENTRIES:usize=8192;
const MAX_WORDS:usize=131_072; // 3 MiB of 24-byte guarded words
const MAX_ATTEMPTS:usize=8192;
const STATIONARY_BUDGET:usize=131_072; // pair-lane evaluations per prep
const GUARDED_BUDGET:usize=32_768;
const RETAIN_PREPS:u64=8; // far and near are separate cache keys

#[derive(Clone,Copy)]
struct AnchorRow{id:u32,x:f32,y:f32}
impl AnchorRow{
    fn matches(self,id:u32,x:f32,y:f32,mode:HorizonMode)->bool{
        if self.id!=id{return false;}
        if mode==HorizonMode::Stationary{
            return self.x.to_bits()==x.to_bits()&&self.y.to_bits()==y.to_bits();
        }
        // Actual authoritative displacement is checked, not extrapolated
        // velocity. f64 and a further full-unit pad make the guard
        // robust to f32 rounding, reversals, and discontinuities.
        (f64::from(x)-f64::from(self.x)).abs()<=1.0&&
        (f64::from(y)-f64::from(self.y)).abs()<=1.0
    }
    fn extent(self,shift_x:f32,shift_y:f32)->ViewerExtent{
        let x=self.x+shift_x;let y=self.y+shift_y;
        ViewerExtent{min_x:x-2.,max_x:x+2.,min_y:y-2.,max_y:y+2.,count:1}
    }
}
struct Anchor{
    version:u64,
    seen:u64,
    age:u8,
    shift_x:f32,
    shift_y:f32,
    rows:Box<[AnchorRow]>,
}
impl Anchor{
    fn common_shift(&self,t:&super::SubjectTile,grid:&Grid,mode:HorizonMode)->Option<(f32,f32)>{
        if self.rows.len()!=t.end-t.start{return None;}
        if self.rows.iter().enumerate().any(|(i,row)|row.id!=grid.ids[t.start+i]){return None;}
        if mode==HorizonMode::Stationary{
            return self.rows.iter().enumerate().all(|(i,row)|{
                let j=t.start+i;
                row.x.to_bits()==grid.xs[j].to_bits()&&row.y.to_bits()==grid.ys[j].to_bits()
            }).then_some((0.,0.));
        }
        let dx=grid.xs[t.start]-self.rows[0].x;
        let dy=grid.ys[t.start]-self.rows[0].y;
        let within=self.rows.iter().enumerate().all(|(i,row)|{
            let j=t.start+i;
            (f64::from(grid.xs[j])-(f64::from(row.x)+f64::from(dx))).abs()<=1.0&&
            (f64::from(grid.ys[j])-(f64::from(row.y)+f64::from(dy))).abs()<=1.0
        });
        within.then_some((dx,dy))
    }
}

#[derive(Clone,Copy,Default)]
pub(super) struct GuardWord{outer:u64,entry:u64,valid:u64}
#[derive(Clone,Copy,Hash,PartialEq,Eq)]
struct PairKey{viewer:u32,subject:u32,far:bool}
struct Matrix{
    key:PairKey,
    a_version:u64,b_version:u64,
    last_used:u64,
    viewer_start:usize,viewer_end:usize,
    stride:usize,
    relative_x:f32,relative_y:f32,
    // Empty matrices record an unprofitable certificate, so we do not
    // repeatedly classify the same ambiguous anchor pair each tick.
    words:Box<[GuardWord]>,
}

#[derive(Default)]
pub(super) struct TemporalCache{
    clock:u64,
    next_version:u64,
    anchors:HashMap<u32,Anchor>,
    index:HashMap<PairKey,usize>,
    entries:Vec<Option<Matrix>>,
    free:Vec<usize>,
    words:usize,
    refs:Vec<[u32;PHASES]>,
    #[cfg(test)]
    hits:usize,
}
impl TemporalCache{
    pub(super) fn clear_refs(&mut self){self.refs.clear();}
    #[cfg(test)]
    pub(super) fn hits(&self)->usize{self.hits}

    fn update_anchors(&mut self,c:&TileCache,grid:&Grid,mode:HorizonMode){
        let mut rows=0usize;
        for t in &c.subjects{
            let n=t.end-t.start;
            if n<MIN_SIDE||n>MAX_ANCHOR_ROWS-rows{continue;}
            rows+=n;
            let shift=self.anchors.get(&t.key).and_then(|a|a.common_shift(t,grid,mode));
            if let Some((shift_x,shift_y))=shift{
                let a=self.anchors.get_mut(&t.key).unwrap();
                a.seen=self.clock;a.age=a.age.saturating_add(1);
                a.shift_x=shift_x;a.shift_y=shift_y;
            }else{
                self.next_version=self.next_version.checked_add(1).expect("tile anchor version exhausted");
                let positions=(t.start..t.end).map(|i|AnchorRow{
                    id:grid.ids[i],x:grid.xs[i],y:grid.ys[i]}).collect::<Vec<_>>().into_boxed_slice();
                self.anchors.insert(t.key,Anchor{
                    version:self.next_version,seen:self.clock,age:0,shift_x:0.,shift_y:0.,rows:positions});
            }
        }
        // The identity sequence, not merely the row count or global grid
        // epoch, controls reuse. A relocated or reused identity invalidates
        // its tile while unrelated tiles retain their versions.
        let clock=self.clock;
        self.anchors.retain(|_,a|a.seen==clock);
    }

    fn prune(&mut self){
        let clock=self.clock;
        let anchors=&self.anchors;
        for (i,slot) in self.entries.iter_mut().enumerate(){
            let stale=slot.as_ref().is_some_and(|m|
                clock-m.last_used>RETAIN_PREPS||
                !anchors.get(&m.key.viewer).is_some_and(|a|a.version==m.a_version)||
                !anchors.get(&m.key.subject).is_some_and(|a|a.version==m.b_version));
            if stale{
                let m=slot.take().unwrap();
                self.words-=m.words.len();
                self.index.remove(&m.key);
                self.free.push(i);
            }
        }
    }

    pub(super) fn prepare(&mut self,c:&TileCache,grid:&Grid,due:usize,mode:HorizonMode){
        debug_assert!(mode.enabled());
        self.clock=self.clock.checked_add(1).expect("tile certificate clock exhausted");
        self.refs.clear();self.refs.resize(c.pairs.len(),[NO_PLAN;PHASES]);
        if c.plans.is_empty(){return;}
        self.update_anchors(c,grid,mode);
        self.prune();
        let mut budget=if mode==HorizonMode::Stationary{STATIONARY_BUDGET}else{GUARDED_BUDGET};
        let mut attempts=0usize;
        'viewers:for a in &c.subjects{
            let Some(aa)=self.anchors.get(&a.key).filter(|a|a.age>=MIN_AGE)else{continue;};
            // Only currently addressable viewers can consume a matrix.
            if !grid.ids[a.start..a.end].iter().any(|&id|id<DENSE_IDS){continue;}
            let cell=a.key as usize%(SIDE*SIDE);
            let Some(plan)=c.directory.get(cell).and_then(|&i|c.plans.get(i as usize))
                .filter(|p|p.key as usize==cell)else{continue;};
            // Every covered viewer consumes the exact/grouped engine
            // before reaching this cache. Never build an unused matrix.
            if grid.tile_hybrid.0&&c.representative_covers(plan,grid,*a){continue;}
            let phase=a.key as usize/(SIDE*SIDE);
            for pi in plan.range.start..plan.range.end{
                let pair=c.pairs[pi];
                if pair.class!=Class::Mixed{continue;}
                let b=c.subjects[pair.tile as usize];
                let Some(bb)=self.anchors.get(&b.key).filter(|b|b.age>=MIN_AGE)else{continue;};
                if attempts>=MAX_ATTEMPTS{break 'viewers;}
                attempts+=1;
                let far=b.key as usize/(SIDE*SIDE)==due;
                let key=PairKey{viewer:a.key,subject:b.key,far};
                if let Some(&idx)=self.index.get(&key){
                    let relative_x=aa.shift_x-bb.shift_x;
                    let relative_y=aa.shift_y-bb.shift_y;
                    let reusable=self.entries[idx].as_ref().is_some_and(|m|
                        m.a_version==aa.version&&m.b_version==bb.version&&
                        m.relative_x.to_bits()==relative_x.to_bits()&&
                        m.relative_y.to_bits()==relative_y.to_bits());
                    if reusable{
                        let m=self.entries[idx].as_mut().expect("published temporal matrix");
                        m.last_used=self.clock;m.viewer_start=a.start;m.viewer_end=a.end;
                        if !m.words.is_empty(){
                            self.refs[pi][phase]=idx as u32;
                            #[cfg(test)]
                            {self.hits+=1;}
                        }
                        continue;
                    }
                    let stale=self.entries[idx].take().expect("published temporal matrix");
                    self.words-=stale.words.len();self.free.push(idx);self.index.remove(&key);
                }
                if self.index.len()>=MAX_ENTRIES{continue;}
                let an=a.end-a.start;
                let bn=b.end-b.start;
                let stride=bn.div_ceil(64);
                let (Some(cost),Some(words))=(an.checked_mul(bn),an.checked_mul(stride))
                    else{continue;};
                if cost>budget||words>MAX_WORDS-self.words{continue;}
                budget-=cost;
                let r2=if far{24025.}else{2500.};
                let mut masks=Vec::with_capacity(words);
                let mut stable=0usize;
                for (i,v) in aa.rows.iter().enumerate(){
                    for (j,subjects) in bb.rows.chunks(64).enumerate(){
                        let w=if mode==HorizonMode::Stationary{
                            let start=b.start+j*64;let end=start+subjects.len();
                            let (outer,entry)=grid.kernel.masks_wide(&grid.xs[start..end],
                                &grid.ys[start..end],grid.xs[a.start+i],grid.ys[a.start+i],r2);
                            GuardWord{outer,entry,valid:low_mask(subjects.len())}
                        }else{guard_word(*v,subjects,aa.shift_x,aa.shift_y,
                            bb.shift_x,bb.shift_y,r2)};
                        stable+=w.valid.count_ones() as usize;
                        masks.push(w);
                    }
                }
                // Avoid replacing the wide exact path with mostly
                // uncertain scalar work. Negative results also get an
                // anchor-version key, and expire with the same policy.
                if stable*4<cost*3{masks.clear();}
                let masks=masks.into_boxed_slice();
                self.words+=masks.len();
                let m=Matrix{key,a_version:aa.version,b_version:bb.version,last_used:self.clock,
                    viewer_start:a.start,viewer_end:a.end,stride,
                    relative_x:aa.shift_x-bb.shift_x,relative_y:aa.shift_y-bb.shift_y,words:masks};
                let useful=!m.words.is_empty();
                let idx=if let Some(i)=self.free.pop(){self.entries[i]=Some(m);i}
                    else{let i=self.entries.len();self.entries.push(Some(m));i};
                self.index.insert(key,idx);
                if useful{self.refs[pi][phase]=idx as u32;}
            }
        }
    }

    #[inline]
    pub(super) fn row(&self,pair:usize,phase:usize,viewer:usize)->Option<&[GuardWord]>{
        let index=self.refs.get(pair)?[phase] as usize;
        let m=self.entries.get(index)?.as_ref()?;
        if viewer<m.viewer_start||viewer>=m.viewer_end{return None;}
        let start=(viewer-m.viewer_start)*m.stride;
        m.words.get(start..start+m.stride)
    }
}

#[inline]
fn low_mask(n:usize)->u64{if n==64{u64::MAX}else{(1u64<<n)-1}}

fn guard_word(viewer:AnchorRow,subjects:&[AnchorRow],viewer_x:f32,viewer_y:f32,
              subject_x:f32,subject_y:f32,r2:f32)->GuardWord{
    let v=viewer.extent(viewer_x,viewer_y);
    let mut word=GuardWord::default();
    for (i,s) in subjects.iter().enumerate(){
        let bit=1u64<<i;
        match classify(s.extent(subject_x,subject_y),v,r2){
            Class::Outside=>word.valid|=bit,
            Class::Full=>{word.valid|=bit;word.outer|=bit;word.entry|=bit;}
            Class::Shell=>{word.valid|=bit;word.outer|=bit;}
            Class::Mixed=>{},
        }
    }
    word
}

// Membership blocks need not align with cached 64-lane geometry words.
#[inline]
fn slice(row:&[GuardWord],offset:usize,len:usize)->(u16,u16,u16){
    let i=offset/64;let shift=offset%64;
    let mut outer=row[i].outer>>shift;
    let mut entry=row[i].entry>>shift;
    let mut valid=row[i].valid>>shift;
    if shift+len>64{
        outer|=row[i+1].outer<<(64-shift);
        entry|=row[i+1].entry<<(64-shift);
        valid|=row[i+1].valid<<(64-shift);
    }
    let bits=all_lanes(len);
    (outer as u16&bits,entry as u16&bits,valid as u16&bits)
}

// All certified lanes bypass coordinate loads and distance arithmetic.
// For at most two uncertain lanes, evaluate only those exact original
// rounded operations. Larger uncertain blocks use the ordinary SIMD
// kernel instead. Never approximate an entry or retention boundary.
#[inline]
pub(super) fn resolve(row:&[GuardWord],offset:usize,xs:&[f32],ys:&[f32],
                      px:f32,py:f32,r2:f32,kernel:Dispatch)->(u16,u16){
    let (mut outer,mut entry,valid)=slice(row,offset,xs.len());
    let mut uncertain=all_lanes(xs.len())&!valid;
    if uncertain==0{return (outer,entry);}
    if uncertain.count_ones()>2{return kernel.masks(xs,ys,px,py,r2);}
    while uncertain!=0{
        let i=uncertain.trailing_zeros() as usize;
        let bit=1u16<<i;uncertain&=uncertain-1;
        let dx=xs[i]-px;let dy=ys[i]-py;
        let d=dx*dx+dy*dy;
        if d<=r2{
            outer|=bit;
            if d<=crate::kernels::ENTRY_SQ{entry|=bit;}
        }
    }
    (outer,entry)
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn guard_covers_real_positions_and_exact_boundary_masks(){
        let kernel=Dispatch::select("scalar").unwrap();
        let mut rng=tide::rng::SplitMix64(0x418d);
        let mut stable=0;
        let mut ambiguous=0;
        for origin in [0.,5000.,9800.]{
            for r2 in [2500.,24025.]{
                for _ in 0..64{
                    let v=AnchorRow{id:1,x:origin+10.,y:origin+10.};
                    let subjects:Vec<_>=(0..137).map(|i|{
                        let d=if i%3==0{50.}else if i%3==1{150.}else{155.};
                        AnchorRow{id:i as u32+2,x:v.x+d+(rng.below(2401) as f32-1200.)/100.,
                            y:v.y+(rng.below(2001) as f32-1000.)/100.}
                    }).collect();
                    let words:Vec<_>=subjects.chunks(64).map(|s|guard_word(v,s,0.,0.,0.,0.,r2)).collect();
                    stable+=words.iter().map(|w|w.valid.count_ones()).sum::<u32>();
                    ambiguous+=subjects.len() as u32-words.iter().map(|w|w.valid.count_ones()).sum::<u32>();
                    let px=v.x+(rng.below(201) as f32-100.)/100.;
                    let py=v.y+(rng.below(201) as f32-100.)/100.;
                    let xs:Vec<_>=subjects.iter().map(|s|s.x+(rng.below(201) as f32-100.)/100.).collect();
                    let ys:Vec<_>=subjects.iter().map(|s|s.y+(rng.below(201) as f32-100.)/100.).collect();
                    // Filter only in-envelope offsets after f32 rounding.
                    if !v.matches(v.id,px,py,HorizonMode::Guarded)||
                        !subjects.iter().enumerate().all(|(i,s)|s.matches(s.id,xs[i],ys[i],HorizonMode::Guarded)){
                        continue;
                    }
                    for i in (0..xs.len()).step_by(3){
                        let end=(i+16).min(xs.len());
                        assert_eq!(resolve(&words,i,&xs[i..end],&ys[i..end],px,py,r2,kernel),
                            kernel.masks(&xs[i..end],&ys[i..end],px,py,r2));
                    }
                }
            }
        }
        assert!(stable>0&&ambiguous>0);
    }
    #[test]
    fn identity_and_envelope_changes_invalidate_anchor(){
        let a=AnchorRow{id:7,x:5000.,y:5000.};
        assert!(a.matches(7,5000.,5000.,HorizonMode::Stationary));
        assert!(!a.matches(7,5000.5,5000.,HorizonMode::Stationary));
        assert!(a.matches(7,5001.,4999.,HorizonMode::Guarded));
        assert!(!a.matches(7,5001.25,5000.,HorizonMode::Guarded));
        assert!(!a.matches(8,5000.,5000.,HorizonMode::Guarded));
    }
}
