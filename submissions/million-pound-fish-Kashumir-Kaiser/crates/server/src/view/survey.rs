//! Alternative viewer-phased temporal AOI, with a 150-unit exit radius.
//!
//! One shared five-publication history replaces persistent per-viewer
//! membership matrices. Historical coordinates are gathered in the
//! CURRENT spatial row order once per publication, not per recipient.
//! Every viewer owns only its survey tick and exceptional INFO arrivals.
//! Actual historic coordinates, not assumed velocities, certify the
//! bounds, so discontinuous dev moves also retain exact geometry.
use super::{append_run, Grid, View, Window, PHASES, SIDE};
use crate::game::{Player,PlayerCold};
use std::collections::HashMap;
use tide::proto::*;

const HISTORY:usize=5;
const AGES:usize=HISTORY-1;
const WIDTH:usize=crate::kernels::WIDE_LANES;
const NEAR2:f32=2500.;
const FULL2:f32=22500.;
// Missing/reused slot is outside every possible finite world circle.
// Keep native kernels on finite operands; an invalid lane is never accepted.
const ABSENT:f32=-1_000_000.;

#[derive(Clone,Copy,Default)]
struct Point {id:u32,x:f32,y:f32}
#[derive(Default)]
struct Frame {tick:Option<u32>,points:Vec<Point>}
#[derive(Default)]
struct Aligned {
    tick:Option<u32>,
    xs:Vec<f32>,
    ys:Vec<f32>,
    // The same identity occupied this slot in the old publication.
    // Store the bits in current spatial row order, once for all viewers.
    present:Vec<u64>,
    all_near_known:bool,
    // Removed identities must be tested at their previous coordinates.
    retired:Vec<Point>,
    // Maximum absolute displacement on EITHER axis for surviving IDs.
    // The previous AOI's current-coordinate search window is expanded
    // by this measured bound plus one unit for native rounding.
    shift:f32,
}
impl Aligned {
    #[inline]
    fn present_mask(&self,start:usize,len:usize)->u64{
        debug_assert!((1..=64).contains(&len));
        let word=start/64;
        let offset=start%64;
        let mut bits=self.present[word]>>offset;
        if offset+len>64{bits|=self.present[word+1]<<(64-offset);}
        bits&all_bits(len)
    }
}
#[derive(Clone,Copy,Default)]
struct Bounds {min_x:f32,max_x:f32,min_y:f32,max_y:f32,count:usize}
#[derive(Clone,Copy,PartialEq,Eq)]
enum Class {Outside,Full,Mixed}
impl Bounds {
    #[inline]
    fn add(&mut self,x:f32,y:f32){
        if self.count==0{
            self.min_x=x;self.max_x=x;self.min_y=y;self.max_y=y;
        }else{
            self.min_x=self.min_x.min(x);self.max_x=self.max_x.max(x);
            self.min_y=self.min_y.min(y);self.max_y=self.max_y.max(y);
        }
        self.count+=1;
    }
    #[inline]
    fn class(self,x:f32,y:f32,r2:f32,len:usize)->Class{
        if self.count==0{return Class::Outside;}
        let axis=|p:f32,a:f32,b:f32|{
            let da=a-p;let db=b-p;
            let lo=if a<=p&&p<=b{0.}else{(da*da).min(db*db)};
            (lo,(da*da).max(db*db))
        };
        let (xl,xh)=axis(x,self.min_x,self.max_x);
        let (yl,yh)=axis(y,self.min_y,self.max_y);
        if xl+yl>r2{Class::Outside}
        else if self.count==len&&xh+yh<=r2{Class::Full}
        else{Class::Mixed}
    }
}
struct CellRun {
    col:usize,start:usize,end:usize,
    now:Bounds,old:[Bounds;AGES],
}

pub(super) struct SurveyGrid {
    enabled:bool,
    tick:Option<u32>,
    cursor:usize,
    frames:[Frame;HISTORY],
    aligned:[Aligned;AGES],
    cells:Vec<CellRun>,
    row_starts:Vec<usize>,
    id_rows:HashMap<u32,usize>,
    // No wire identity can be reassigned while a past survey can refer
    // to it, even if the u32 allocator wraps immediately after retirement.
    recent_ids:HashMap<u32,u32>,
}
impl Default for SurveyGrid {
    fn default()->Self{
        #[cfg(test)]
        {Self::new(false)}
        #[cfg(not(test))]
        {
            static ENABLED:std::sync::OnceLock<bool>=std::sync::OnceLock::new();
            Self::new(*ENABLED.get_or_init(||match std::env::var("TIDE_AOI_HISTORY").as_deref().unwrap_or("off"){
                "off"=>false,"survey"=>true,
                v=>panic!("unknown TIDE_AOI_HISTORY={v}; use off or survey"),
            }))
        }
    }
}
impl SurveyGrid {
    pub(super) fn new(enabled:bool)->Self{
        Self{enabled,tick:None,cursor:0,frames:Default::default(),aligned:Default::default(),
            cells:Vec::new(),row_starts:Vec::new(),id_rows:HashMap::new(),recent_ids:HashMap::new()}
    }
    pub(super) fn enabled(&self)->bool{self.enabled}
    pub(super) fn retire(&mut self,id:u32,tick:u32){
        if self.enabled{self.recent_ids.insert(id,tick);}
    }
    pub(super) fn retired_recently(&self,id:u32,tick:u32)->bool{
        self.enabled&&self.recent_ids.get(&id).is_some_and(|&old|tick.wrapping_sub(old)<=HISTORY as u32)
    }
    pub(super) fn prepare(&mut self,keys:&[u32],xs:&[f32],ys:&[f32],
                          ids:&[u32],slots:&[usize],tick:u32){
        assert!(self.enabled);
        let n=ids.len();
        debug_assert_eq!(n,keys.len());debug_assert_eq!(n,xs.len());
        debug_assert_eq!(n,ys.len());debug_assert_eq!(n,slots.len());
        if self.tick!=Some(tick){self.cursor=(self.cursor+1)%HISTORY;}
        self.tick=Some(tick);
        self.recent_ids.retain(|_,old|tick.wrapping_sub(*old)<=HISTORY as u32);
        {
            let current=&mut self.frames[self.cursor];
            current.tick=Some(tick);
            let cap=slots.iter().copied().max().map_or(0,|s|s+1);
            current.points.resize(cap,Point::default());
            current.points.fill(Point::default());
            self.id_rows.clear();
            for row in 0..n{
                current.points[slots[row]]=Point{id:ids[row],x:xs[row],y:ys[row]};
                self.id_rows.insert(ids[row],row);
            }
        }
        let current=&self.frames[self.cursor];
        for (age,a) in self.aligned.iter_mut().enumerate(){
            let prior_tick=tick.wrapping_sub(age as u32+1);
            a.tick=None;a.retired.clear();a.shift=0.;a.all_near_known=false;
            let Some(old)=self.frames.iter().find(|f|f.tick==Some(prior_tick))else{continue;};
            a.tick=Some(prior_tick);
            a.xs.resize(n,ABSENT);a.ys.resize(n,ABSENT);
            a.present.resize(n.div_ceil(64),0);a.present.fill(0);
            for row in 0..n{
                let p=old.points.get(slots[row]).copied().unwrap_or_default();
                if p.id==ids[row]{
                    a.xs[row]=p.x;a.ys[row]=p.y;
                    a.present[row/64]|=1u64<<(row%64);
                    a.shift=a.shift.max((p.x-xs[row]).abs()).max((p.y-ys[row]).abs());
                }else{a.xs[row]=ABSENT;a.ys[row]=ABSENT;}
            }
            // The historical viewer is also a surviving row, hence
            // its measured shift is at most a.shift. The old per-viewer
            // guard 2*(shift+viewer)<=99 holds globally if shift<=24.
            a.all_near_known=a.shift<=24.;
            for (slot,p) in old.points.iter().copied().enumerate(){
                if p.id!=0&&current.points.get(slot).map(|q|q.id)!=Some(p.id){
                    a.retired.push(p);
                }
            }
        }
        // Compact metadata only for occupied phase/cell runs. Five
        // independent actual-coordinate extrema are enough to prove
        // all-inside/all-outside without visiting any lane.
        self.cells.clear();self.row_starts.clear();
        self.row_starts.resize(PHASES*SIDE+1,0);
        let mut row=0;
        for grid_row in 0..PHASES*SIDE{
            self.row_starts[grid_row]=self.cells.len();
            while row<n&&keys[row] as usize/SIDE==grid_row{
                let start=row;let key=keys[row];
                let mut now=Bounds::default();
                let mut old=[Bounds::default();AGES];
                while row<n&&keys[row]==key{
                    now.add(xs[row],ys[row]);
                    for age in 0..AGES{
                        let a=&self.aligned[age];
                        if a.tick.is_some()&&a.xs[row]!=ABSENT{old[age].add(a.xs[row],a.ys[row]);}
                    }
                    row+=1;
                }
                self.cells.push(CellRun{col:key as usize%SIDE,start,end:row,now,old});
            }
        }
        self.row_starts[PHASES*SIDE]=self.cells.len();
        debug_assert_eq!(row,n);
    }
}

#[derive(Default)]
pub(super) struct SurveyView {
    last:Option<u32>,
    // Only subjects not known at last survey, announced immediately
    // by the near path. Ordinary existing subjects require no set.
    fresh:HashMap<u32,usize>,
    info_rows:Vec<usize>,
}
#[inline]
fn within(p:Point,x:f32,y:f32,r2:f32)->bool{
    let dx=p.x-x;let dy=p.y-y;dx*dx+dy*dy<=r2
}
#[inline]
fn all_bits(n:usize)->u64{u64::MAX>>(64-n)}
#[inline]
fn append_bits(runs:&mut Vec<std::ops::Range<usize>>,base:usize,mut bits:u64){
    while bits!=0{
        let first=bits.trailing_zeros() as usize;
        let len=(bits>>first).trailing_ones() as usize;
        append_run(runs,base+first,base+first+len);
        if first+len==64{break;}
        bits&=u64::MAX<<(first+len);
    }
}
#[inline]
fn mask(class:Class,xs:&[f32],ys:&[f32],x:f32,y:f32,r2:f32,grid:&Grid)->u64{
    match class{
        Class::Outside=>0,
        Class::Full=>all_bits(xs.len()),
        Class::Mixed=>grid.kernel.masks_wide(xs,ys,x,y,r2).0,
    }
}
#[inline]
fn append_except(runs:&mut Vec<std::ops::Range<usize>>,a:usize,b:usize,own:usize)->usize{
    if own<a||own>=b{append_run(runs,a,b);return b-a;}
    if a<own{append_run(runs,a,own);}
    if own+1<b{append_run(runs,own+1,b);}
    b-a-1
}
fn columns(w:Window,row:usize)->Option<(usize,usize)>{
    (w.ly as usize<=row&&row<=w.hy as usize).then_some((w.lo,w.hi))
}
fn union_columns(a:Window,b:Option<Window>,row:usize)->Option<(usize,usize)>{
    match (columns(a,row),b.and_then(|w|columns(w,row))){
        (None,None)=>None,(Some(x),None)|(None,Some(x))=>Some(x),
        (Some((al,ah)),Some((bl,bh)))=>Some((al.min(bl),ah.max(bh))),
    }
}

// The ordinary tick loop calls this exactly once per living viewer per
// publication. Cold joins perform a complete survey. The same stable
// viewer cohort surveys at least once in every four consecutive ticks.
pub(super) fn build<const COUNT:bool>(view:&mut View,p:&Player,cold:&[Option<PlayerCold>],
                                     grid:&Grid,tick:u32)->usize{
    let g=&grid.survey;
    assert_eq!(g.tick,Some(tick),"temporal history must be published before fanout");
    let own=g.id_rows[&p.id];
    let state=&mut view.survey;
    let age=state.last.map(|t|tick.wrapping_sub(t) as usize);
    let survey=age.is_none_or(|a|a>=4)||tick%4==p.id%4;
    let prior=age.map(|a|{
        assert!((1..=AGES).contains(&a),"live viewer missed temporal publication");
        let stamp=tick.wrapping_sub(a as u32);
        let aligned=&g.aligned[a-1];
        assert_eq!(aligned.tick,Some(stamp));
        // Alignment has already validated slot and identity.
        assert_ne!(aligned.present_mask(own,1),0,"viewer history identity");
        let center=Point{id:p.id,x:aligned.xs[own],y:aligned.ys[own]};
        (a-1,center,aligned)
    });
    // For a near-only tick, certify that a surviving subject visible
    // within 50 now was within 150 at the last survey. Use measured
    // maximum axis displacement, not a hard-coded speed assumption.
    // Manhattan distance bounds Euclidean displacement; the 1-unit
    // slack covers the much smaller f32 rounding error in this world.
    let near_known=!survey&&prior.is_some_and(|(_,center,a)|{
        a.all_near_known||{
            let viewer=(center.x-p.x).abs().max((center.y-p.y).abs());
            2.0*(a.shift+viewer)<=99.0
        }
    });
    let r2=if survey{FULL2}else{NEAR2};
    let now=Window::new(p.x,p.y,if survey{151.}else{51.});
    let before=if survey{prior.map(|(_,center,a)|Window::new(center.x,center.y,151.+a.shift))}else{None};
    view.left.clear();state.info_rows.clear();
    if survey{
        let current=&g.frames[g.cursor];
        for (&id,&s) in &state.fresh{
            let still=current.points.get(s).is_some_and(|q|q.id==id&&within(*q,p.x,p.y,FULL2));
            if !still{view.left.push(id);}
        }
        if let Some((_,center,a))=prior{
            for &q in &a.retired{
                if q.id!=p.id&&within(q,center.x,center.y,FULL2){view.left.push(q.id);}
            }
        }
    }
    let y0=before.map_or(now.ly,|w|w.ly.min(now.ly)) as usize;
    let y1=before.map_or(now.hy,|w|w.hy.max(now.hy)) as usize;
    let mut candidates=0usize;
    for phase in 0..PHASES{
        for y in y0..=y1{
            let Some((lo,hi))=union_columns(now,before,y)else{continue;};
            let r=phase*SIDE+y;
            let row=&g.cells[g.row_starts[r]..g.row_starts[r+1]];
            let a=row.partition_point(|c|c.col<lo);
            let b=row.partition_point(|c|c.col<=hi);
            for c in &row[a..b]{
                let len=c.end-c.start;
                let curr=c.now.class(p.x,p.y,r2,len);
                if !survey&&curr==Class::Outside{continue;}
                let prev=prior.map_or(Class::Outside,|(age,center,_)|{
                    let bounds=c.old[age];
                    if near_known{
                        if bounds.count==len{Class::Full}else if bounds.count==0{Class::Outside}else{Class::Mixed}
                    }else{bounds.class(center.x,center.y,FULL2,len)}
                });
                if curr==Class::Outside&&prev==Class::Outside{continue;}
                candidates+=len;
                // Steady interiors: no per-lane distance evaluation,
                // membership access, or INFO/LEAVE bookkeeping at all.
                if curr==Class::Full&&prev==Class::Full{
                    let count=append_except(&mut view.runs,c.start,c.end,own);
                    if COUNT{view.state_count+=count;}
                    continue;
                }
                for start in (c.start..c.end).step_by(WIDTH){
                    let end=(start+WIDTH).min(c.end);
                    let own_bit=if (start..end).contains(&own){1u64<<(own-start)}else{0};
                    let current=mask(curr,&grid.xs[start..end],&grid.ys[start..end],p.x,p.y,r2,grid)&!own_bit;
                    if current==0&&!survey{continue;}
                    let previous=prior.map_or(0,|(_,center,a)|{
                        if near_known&&prev==Class::Mixed{
                            // Mixed only because some identities joined
                            // since the survey: no old distance math.
                            a.present_mask(start,end-start)
                        }else{mask(prev,&a.xs[start..end],&a.ys[start..end],center.x,center.y,FULL2,grid)}
                    })&!own_bit;
                    let mut enter=current&!previous;
                    while enter!=0{
                        let i=start+enter.trailing_zeros() as usize;
                        enter&=enter-1;
                        let id=grid.ids[i];
                        if !state.fresh.contains_key(&id){
                            state.info_rows.push(i);
                            if !survey{state.fresh.insert(id,grid.slots[i]);}
                        }
                    }
                    if survey{
                        let mut leave=previous&!current;
                        while leave!=0{
                            view.left.push(grid.ids[start+leave.trailing_zeros() as usize]);
                            leave&=leave-1;
                        }
                    }
                    if current!=0{append_bits(&mut view.runs,start,current);}
                    if COUNT{view.state_count+=current.count_ones() as usize;}
                }
            }
        }
    }
    for ids in view.left.chunks(300){
        let at=begin(&mut view.events,S_LEAVE);
        view.events.u32(tick).u16(ids.len() as u16);
        for id in ids{view.events.u32(*id);}
        end(&mut view.events,at);
    }
    for &row in &state.info_rows{grid.append_info(cold,row,&mut view.events);}
    if survey{state.fresh.clear();state.last=Some(tick);}
    candidates
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn all_wide_spans_exclude_self_and_keep_contiguous_order(){
        let mut runs=Vec::new();
        append_bits(&mut runs,0,u64::MAX&!(1u64<<23));
        assert_eq!(runs,vec![0..23,24..64]);
        runs.clear();assert_eq!(append_except(&mut runs,0,1000,500),999);
        assert_eq!(runs,vec![0..500,501..1000]);
    }
    #[test]
    fn aligned_identity_masks_cover_unaligned_and_partial_words(){
        let mut a=Aligned::default();
        let n=197usize;
        a.present.resize(n.div_ceil(64),0);
        for i in 0..n{
            if i%7!=0&&i%11!=0{a.present[i/64]|=1u64<<(i%64);}
        }
        for start in 0..n{
            for len in 1..=64.min(n-start){
                let expected=(0..len).fold(0u64,|bits,i|
                    bits|((((start+i)%7!=0&&(start+i)%11!=0) as u64)<<i));
                assert_eq!(a.present_mask(start,len),expected);
            }
        }
    }
    #[test]
    fn shared_near_guard_survives_wrap_and_rejects_teleport(){
        let mut g=SurveyGrid::new(true);
        let key=4*SIDE as u32+4;
        let keys=[key,key];
        let ids=[1,2];let slots=[0,1];
        g.prepare(&keys,&[101.,110.],&[101.,101.],&ids,&slots,u32::MAX);
        g.prepare(&keys,&[107.,116.],&[101.,101.],&ids,&slots,0);
        assert!(g.aligned[0].all_near_known);
        assert_eq!(g.aligned[0].tick,Some(u32::MAX));
        assert_eq!(g.aligned[0].present_mask(0,2),3);
        let far=[key,4*SIDE as u32+360];
        g.prepare(&far,&[107.,9000.],&[101.,101.],&ids,&slots,1);
        assert!(!g.aligned[0].all_near_known);
        g.prepare(&far,&[107.,9000.],&[101.,101.],&[1,3],&slots,2);
        assert_eq!(g.aligned[0].present_mask(0,2),1);
    }
    #[test]
    fn occupied_bounds_never_claim_missing_identity_as_known(){
        let mut b=Bounds::default();b.add(100.,100.);
        assert!(b.class(100.,100.,FULL2,1)==Class::Full);
        assert!(b.class(100.,100.,FULL2,2)==Class::Mixed);
        assert!(b.class(251.,100.,FULL2,1)==Class::Outside);
    }
}
