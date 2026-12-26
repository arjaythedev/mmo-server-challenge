//! Alternative viewer-phased temporal AOI, with a 150-unit exit radius.
//!
//! One shared five-publication history replaces persistent per-viewer
//! membership matrices. Historical coordinates are gathered in the
//! CURRENT spatial row order once per publication, not per recipient.
//! Every viewer owns only its survey tick and exceptional INFO arrivals.
//! Actual historic coordinates, not assumed velocities, certify the
//! bounds, so discontinuous dev moves also retain exact geometry.
use super::{append_run, Grid, GridLookup, View, Window, PHASES, SIDE};
use crate::game::{Player,PlayerCold};
use std::collections::HashMap;
use std::sync::Arc;
use tide::proto::*;

use super::CompactRecord;

// A coordinate at the inclusive world edge belongs to the last quarter.
// This key is for permutation only. Distance tests still read the original f32.
#[inline]
pub(super) fn subcell(x:f32,y:f32)->u8{
    fn axis(v:f32)->u8{
        let q=((v/6.25) as u32).min(4*SIDE as u32-1) as u8;
        (q&1)|((q&2)<<1)
    }
    axis(x)|(axis(y)<<1)
}
// A subject keeps its band across movement, worker migration and reordering.
// Each band retains the 4x4 Morton traversal inside its cell.
#[inline]
pub(super) fn order_code(id:u32,x:f32,y:f32,split:bool)->u8{
    subcell(x,y)|if split{((id&1) as u8)<<4}else{0}
}
pub(super) fn sort_key(r:CompactRecord,players:&[Option<Player>],split:bool)->(u32,u8,u32){
    let p=players[r.slot].as_ref().expect("live survey row");
    (r.key,order_code(r.id,p.x,p.y,split),r.id)
}

#[derive(Default)]
pub(super) struct PublicationOrder{
    pub(super) canonical:Vec<CompactRecord>,
    pub(super) slot_rows:Vec<usize>,
    groups:Vec<std::ops::Range<usize>>,
    codes:Vec<u8>,
}
impl PublicationOrder{
    // Stable counting sort within each occupied cell. Revisit multi-row
    // cells even on a quiet base-cell journal. A different permutation
    // invalidates layout reuse, including the historical inverse slot map.
    pub(super) fn publish(&mut self,out:&mut Vec<CompactRecord>,players:&[Option<Player>],
                          unchanged:bool,split:bool)->bool{
        let source=&self.canonical;
        if !unchanged{
            self.slot_rows.resize(players.len(),usize::MAX);
            self.slot_rows.fill(usize::MAX);
            self.codes.resize(source.len(),0);
            self.groups.clear();
            out.clone_from(source);
            let mut first=0;
            for (i,r) in source.iter().enumerate(){
                self.slot_rows[r.slot]=i;
                if i+1==source.len()||source[i+1].key!=r.key{
                    if first<i{self.groups.push(first..i+1);}
                    first=i+1;
                }
            }
        }
        let mut same=unchanged;
        for group in &self.groups{
            let mut offsets=[0usize;32];
            let mut moved=!unchanged;
            for i in group.clone(){
                let code=sort_key(source[i],players,split).1;
                moved|=self.codes[i]!=code;
                self.codes[i]=code;
                offsets[code as usize]+=1;
            }
            if !moved{continue}
            let mut at=group.start;
            for n in &mut offsets{let count=*n;*n=at;at+=count;}
            for i in group.clone(){
                let next=&mut offsets[self.codes[i] as usize];
                same&=out[*next].slot==source[i].slot;
                out[*next]=source[i];
                *next+=1;
            }
        }
        same
    }
}

const HISTORY:usize=5;
const AGES:usize=HISTORY-1;
const WIDTH:usize=crate::kernels::WIDE_LANES;
const NEAR2:f32=2500.;
const FULL2:f32=22500.;
// Missing/reused slot is outside every possible finite world circle.
// Keep native kernels on finite operands; an invalid lane is never accepted.
const ABSENT:f32=-1_000_000.;

#[derive(Clone,Copy,Default)]
struct Point {id:u32,x:f32,y:f32,life:u8,born:u32}
#[derive(Clone,Copy)]
struct Known{slot:u32,id:u32,born:u32}
struct MembershipList{members:Vec<Known>,_storage:crate::udp::Lease}
#[derive(Default)]
struct Frame{
    tick:Option<u32>,points:Vec<Point>,step:f32,
    // Sorted occupied cells only. A row range is two binary searches.
    spatial:Vec<(u32,u32)>,
    retained:std::sync::OnceLock<crate::udp::Lease>,
}
impl Frame{
    fn bytes(&self)->usize{
        self.points.capacity()*std::mem::size_of::<Point>()+
            self.spatial.capacity()*std::mem::size_of::<(u32,u32)>()+std::mem::size_of::<Frame>()+16
    }
    fn visit(&self,slot:usize,mut emit:impl FnMut(Known)){
        let center=self.points[slot];
        let w=Window::new(center.x,center.y,151.);
        for row in w.ly..=w.hy{
            let lo=(row as usize*SIDE+w.lo) as u32;
            let hi=(row as usize*SIDE+w.hi) as u32;
            let start=self.spatial.partition_point(|&(key,_)|key<lo);
            let end=start+self.spatial[start..].partition_point(|&(key,_)|key<=hi);
            for &(_,s) in &self.spatial[start..end]{
                if s as usize==slot{continue}
                let q=self.points[s as usize];
                if within(q,center.x,center.y,FULL2){emit(Known{slot:s,id:q.id,born:q.born});}
            }
        }
    }
}
#[derive(Clone,Copy)]
enum PriorView<'a>{Shared(&'a Frame,usize),Compact(&'a [Known])}
impl PriorView<'_>{
    fn visit(self,mut emit:impl FnMut(Known)){
        match self{
            Self::Shared(frame,slot)=>frame.visit(slot,emit),
            Self::Compact(rows)=>{for &row in rows{emit(row);}}
        }
    }
    fn contains(self,target:usize,id:u32,born:u32)->bool{
        match self{
            Self::Shared(frame,slot)=>{
                let center=frame.points[slot];
                frame.points.get(target).is_some_and(|q|q.id==id&&q.born==born&&within(*q,center.x,center.y,FULL2))
            }
            Self::Compact(rows)=>rows.binary_search_by_key(&(target as u32),|q|q.slot)
                .is_ok_and(|i|rows[i].id==id&&rows[i].born==born),
        }
    }
}
#[derive(Clone,Copy)]
struct Retirement {slot:usize,id:u32}
#[derive(Default)]
struct Aligned {
    tick:Option<u32>,
    frame:usize,
    xs:Vec<f32>,
    ys:Vec<f32>,
    // Only the steady age-four publication allocates aligned coordinates.
    // Store the bits in current spatial row order, once for all viewers.
    present:Vec<u64>,
    all_near_known:bool,
    // Current positions of identities missing from this near-only age.
    // One box per age keeps distant joins out of the viewer's hot path.
    arrivals:Bounds,
    // Removed identities must be tested at their previous coordinates.
    retired:Vec<Point>,
    // Maximum absolute displacement on EITHER axis for surviving IDs.
    // The previous AOI's current-coordinate search window is expanded
    // by this measured bound plus one unit for native rounding.
    shift:f32,
}
impl Aligned {
    #[inline]
    fn near_survived(&self,x:f32,y:f32)->bool{
        // Conservative square, with an extra unit for f32 rounding.
        // Inconclusive bounds leave the ordinary identity masks in charge.
        let b=&self.arrivals;
        b.count==0 || x+51.0 < b.min_x || x-51.0 > b.max_x ||
            y+51.0 < b.min_y || y-51.0 > b.max_y
    }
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
        // Most occupied cells away from a crowd contain one point.
        // A lone historical survivor still cannot certify missing lanes.
        if self.count==1{
            let dx=self.min_x-x;
            let dy=self.min_y-y;
            return if dx*dx+dy*dy>r2{Class::Outside}
                else if len==1{Class::Full}else{Class::Mixed};
        }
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
// Store the steady historical and two current classifications together.
// An inconclusive interval ALWAYS re-enters the point-versus-run kernel.
#[inline]
fn group_class(a:Bounds,b:Bounds,len:usize,r2:f32)->u16{
    if a.count==0||b.count==0{return 1}
    let axis=|lo:f32,hi:f32,u:f32,v:f32|{
        let far=(lo-v).abs().max((hi-u).abs());
        let near=(lo-v).max(u-hi).max(0.);
        (near*near,far*far)
    };
    let (x,u)=axis(a.min_x,a.max_x,b.min_x,b.max_x);
    let (y,v)=axis(a.min_y,a.max_y,b.min_y,b.max_y);
    if x+y>r2+0.125{1}else if b.count==len&&u+v<r2-0.125{2}else{0}
}
#[inline]
fn shared_class(bits:u16,b:Bounds,x:f32,y:f32,r2:f32,len:usize)->Class{
    match bits&3{1=>Class::Outside,2=>Class::Full,_=>b.class(x,y,r2,len)}
}
struct CellRun {
    col:usize,start:usize,mid:usize,end:usize,
    now:Bounds,old:Bounds,tenure:u8,
}

// One compact traversal per dense source cell, never a recipient list.
// Only adjacent intervals with the same certificates can be joined.
// A missing column has no rows. A skipped occupied cell leaves a gap.
const REACH:usize=8;
#[derive(Clone,Copy)]
struct Span { first:u32,end:u32,now:Class,old:Class,near:Class }
#[derive(Default)]
struct Traversal { full:Vec<Span>,near:Vec<Span> }
impl Traversal {
    fn append(list:&mut Vec<Span>,index:usize,now:Class,old:Class,near:Class){
        // One run per occupied cell at most, including a fully occupied map.
        debug_assert!(index<SIDE*SIDE);
        let first=index as u32;
        if let Some(s)=list.last_mut(){
            if s.end==first && (s.now,s.old,s.near)==(now,old,near){
                s.end+=1;
                return;
            }
        }
        list.push(Span{first,end:first+1,now,old,near});
    }
    fn add(&mut self,c:&CellRun,index:usize,bits:u16){
        let class=|code:u16|match code&3 {1=>Class::Outside,2=>Class::Full,_=>Class::Mixed};
        let (near,now,old)=(class(bits),class(bits>>2),class(bits>>4));
        // A previously visible subject still needs a LEAVE on its due
        // phase. Only discard a range outside both publications.
        if now!=Class::Outside || old!=Class::Outside {
            Self::append(&mut self.full,index,now,old,near);
        }
        if near!=Class::Outside {
            // Use only with a measured displacement certificate. Missing
            // identities must still pass through the age-specific mask.
            let prev=if usize::from(c.tenure)>=AGES{Class::Full}else{Class::Mixed};
            Self::append(&mut self.near,index,near,prev,near);
        }
    }
}

pub(super) struct SurveyGrid {
    enabled:bool,
    pub(super) combine:bool,
    pub(super) converging:bool,
    traversals:Vec<Traversal>,
    pub(super) split:bool,
    pub(super) adaptive:bool,
    tick:Option<u32>,
    layout_epoch:Option<u64>,
    cursor:usize,
    frames:[Arc<Frame>;HISTORY],
    aligned:[Aligned;AGES],
    cells:Vec<CellRun>,
    plans:Vec<u16>,
    owners:Vec<usize>,
    row_starts:Vec<usize>,
    // Direct authoritative slot lookup; the row identity is checked by
    // the viewer before the index is trusted.
    slot_rows:Vec<usize>,
    // No wire identity can be reassigned while a past survey can refer
    // to it, even if the u32 allocator wraps immediately after retirement.
    recent_ids:HashMap<u32,u32>,
    retirement_ticks:[Option<u32>;8],
    retirements:[Vec<Retirement>;8],
}
impl Default for SurveyGrid {
    fn default()->Self{
        #[cfg(test)]
        {Self::new(false)}
        #[cfg(not(test))]
        {
            static ENABLED:std::sync::OnceLock<bool>=std::sync::OnceLock::new();
            let mut g=Self::new(*ENABLED.get_or_init(||match std::env::var("TIDE_AOI_HISTORY").as_deref().unwrap_or("off"){
                "off"=>false,"survey"=>true,
                v=>panic!("unknown TIDE_AOI_HISTORY={v}; use off or survey"),
            }));
            if g.enabled{
                g.combine=std::env::var("TIDE_SURVEY_CONVERGENCE").as_deref()==Ok("on");
                match std::env::var("TIDE_SURVEY_SPLIT").as_deref().unwrap_or("off"){
                    "adaptive"=>{g.split=true;g.adaptive=true;},
                    "on"=>g.split=true,"off"=>{},v=>panic!("unknown TIDE_SURVEY_SPLIT={v}"),
                }
            }
            g
        }
    }
}
impl SurveyGrid {
    pub(super) fn new(enabled:bool)->Self{
        Self{enabled,combine:false,converging:false,traversals:Vec::new(),
            split:false,adaptive:false,tick:None,layout_epoch:None,cursor:0,frames:Default::default(),aligned:Default::default(),
            plans:Vec::new(),owners:Vec::new(),cells:Vec::new(),row_starts:Vec::new(),slot_rows:Vec::new(),recent_ids:HashMap::new(),
            retirement_ticks:[None;8],retirements:std::array::from_fn(|_|Vec::new())}
    }
    pub(super) fn enabled(&self)->bool{self.enabled}
    pub(super) fn prior_slot_rows(&self)->Option<&[usize]>{
        self.tick.map(|_|self.slot_rows.as_slice())
    }
    pub(super) fn retire(&mut self,id:u32,slot:usize,tick:u32){
        if self.enabled{
            self.recent_ids.insert(id,tick);
            let index=tick as usize%8;
            if self.retirement_ticks[index]!=Some(tick){
                self.retirements[index].clear();
                self.retirement_ticks[index]=Some(tick);
            }
            self.retirements[index].push(Retirement{slot,id});
        }
    }
    pub(super) fn retired_recently(&self,id:u32,tick:u32)->bool{
        self.enabled&&self.recent_ids.get(&id).is_some_and(|&old|tick.wrapping_sub(old)<=HISTORY as u32)
    }
    pub(super) fn prepare(&mut self,keys:&[u32],xs:&[f32],ys:&[f32],
                          ids:&[u32],slots:&[usize],tick:u32,layout_epoch:u64){
        assert!(self.enabled);
        let n=ids.len();
        debug_assert_eq!(n,keys.len());debug_assert_eq!(n,xs.len());
        debug_assert_eq!(n,ys.len());debug_assert_eq!(n,slots.len());
        let same_layout=self.tick==Some(tick.wrapping_sub(1))
            &&self.layout_epoch==Some(layout_epoch);
        if self.tick!=Some(tick){self.cursor=(self.cursor+1)%HISTORY;}
        self.tick=Some(tick);
        self.recent_ids.retain(|_,old|tick.wrapping_sub(*old)<=HISTORY as u32);
        // The current publication already visits every slot. Fold one-step
        // displacement and continuous identity age into that same walk.
        // Reuse the ring slot only after the last cohort releases it.
        let mut owner=std::mem::take(&mut self.frames[self.cursor]);
        if Arc::get_mut(&mut owner).is_none(){
            owner.retained.get_or_init(||crate::udp::Lease::retained(owner.bytes()));
            owner=Arc::default();
        }
        let current=Arc::get_mut(&mut owner).unwrap();
        let prior=&self.frames[(self.cursor+HISTORY-1)%HISTORY];
        let continuous=prior.tick==Some(tick.wrapping_sub(1));
        current.tick=Some(tick);
        current.step=if continuous{0.}else{10000.};
        let cap=if same_layout{self.slot_rows.len()}else{slots.iter().copied().max().map_or(0,|s|s+1)};
        current.points.resize(cap,Point::default());
        current.points.fill(Point::default());
        current.spatial.clear();
        current.spatial.reserve(n);
        if !same_layout{
            self.slot_rows.resize(cap,usize::MAX);
            self.slot_rows.fill(usize::MAX);
        }
        for row in 0..n{
            let slot=slots[row];let id=ids[row];let (x,y)=(xs[row],ys[row]);
            let mut life=0;
            let mut born=tick;
            if let Some(p)=prior.points.get(slot).filter(|p|continuous&&p.id==id){
                current.step=current.step.max((x-p.x).abs()).max((y-p.y).abs());
                life=p.life.saturating_add(1);born=p.born;
            }
            current.points[slot]=Point{id,x,y,life,born};
            current.spatial.push((keys[row],slot as u32));
            if !same_layout{self.slot_rows[slot]=row;}
            debug_assert_eq!(self.slot_rows[slot],row);
        }
        self.frames[self.cursor]=owner;
        let mut shift=0.;
        for (age,a) in self.aligned.iter_mut().enumerate(){
            // Sum conservative per-step extrema, including teleports. The
            // one-unit search margin below covers four f32 additions.
            shift+=self.frames[(self.cursor+HISTORY-age)%HISTORY].step;
            a.frame=(self.cursor+HISTORY-1-age)%HISTORY;
            let old=&self.frames[a.frame];
            a.tick=old.tick.filter(|&t|t==tick.wrapping_sub(age as u32+1));
            a.retired.clear();a.shift=shift;a.all_near_known=shift<=24.;
            if a.tick.is_none(){continue}
            for elapsed in 0..=age{
                let stamp=tick.wrapping_sub(elapsed as u32);
                let index=stamp as usize%8;
                if self.retirement_ticks[index]!=Some(stamp){continue;}
                for event in &self.retirements[index]{
                    if let Some(&p)=old.points.get(event.slot).filter(|p|p.id==event.id){
                        a.retired.push(p);
                    }
                }
            }
            // A y-band query precedes the exact historical distance test.
            a.retired.sort_unstable_by_key(|p|(p.y.to_bits(),p.id));
        }
        self.layout_epoch=Some(layout_epoch);
        let (young,steady)=self.aligned.split_at_mut(AGES-1);
        let steady=&mut steady[0];
        // Near-only publications need identity, not coordinates, once
        // displacement is certified. One bit per row and age lets a
        // 64-lane batch span cells with different arrival histories.
        // Start with survivors so quiet publications need no bit writes.
        for a in young.iter_mut(){
            a.arrivals=Bounds::default();
            a.present.clear();
            if n>=WIDTH{a.present.resize(n.div_ceil(WIDTH),u64::MAX);}
        }
        let historical=&self.frames[steady.frame];
        steady.xs.resize(n,ABSENT);steady.ys.resize(n,ABSENT);
        steady.present.resize(n.div_ceil(WIDTH),0);steady.present.fill(u64::MAX);
        // One historical bounds visit per current row. Short ages still
        // use exact historic points whenever displacement is uncertain.
        self.cells.clear();self.row_starts.clear();
        self.row_starts.resize(SIDE+1,0);
        let mut row=0;
        for grid_row in 0..SIDE{
            self.row_starts[grid_row]=self.cells.len();
            while row<n&&keys[row] as usize/SIDE==grid_row{
                let start=row;let key=keys[row];
                let mut now=Bounds::default();
                let mut old=Bounds::default();
                let mut tenure=u8::MAX;
                while row<n&&keys[row]==key{
                    now.add(xs[row],ys[row]);
                    let slot=slots[row];
                    let life=self.frames[self.cursor].points[slot].life;
                    tenure=tenure.min(life);
                    if life>=AGES as u8&&steady.tick.is_some(){
                        let p=historical.points[slot];
                        debug_assert_eq!(p.id,ids[row]);
                        steady.xs[row]=p.x;steady.ys[row]=p.y;
                        old.add(p.x,p.y);
                    }else{
                        steady.xs[row]=ABSENT;steady.ys[row]=ABSENT;
                        let keep=!(1u64<<(row%WIDTH));
                        steady.present[row/WIDTH]&=keep;
                        if usize::from(life)<young.len(){
                            for a in &mut young[usize::from(life)..]{
                                a.arrivals.add(xs[row],ys[row]);
                                if n>=WIDTH{a.present[row/WIDTH]&=keep;}
                            }
                        }
                    }
                    row+=1;
                }
                let mid=if self.split{start+ids[start..row].partition_point(|id|id&1==0)}else{row};
                debug_assert!(!self.split||ids[start..mid].iter().all(|id|id&1==0)&&ids[mid..row].iter().all(|id|id&1==1));
                self.cells.push(CellRun{col:key as usize%SIDE,start,mid,end:row,now,old,tenure});
            }
        }
        self.row_starts[SIDE]=self.cells.len();
        debug_assert_eq!(row,n);
        // Allocate at most 128 dense-source windows (56.25 KiB), indexed
        // by the viewer's actual row. No snapshot survives a publication.
        self.owners.clear();self.owners.resize(n,usize::MAX);self.plans.clear();
        for y in 0..SIDE{
            for a in &self.cells[self.row_starts[y]..self.row_starts[y+1]]{
                if a.end-a.start<32||self.plans.len()>=128*225{continue}
                let start=self.plans.len();
                self.plans.resize(start+225,0);
                self.owners[a.start..a.end].fill(start+112);
                let reach=if self.converging{REACH}else{7};
                let index=start/225;
                if self.converging{
                    if index==self.traversals.len(){self.traversals.push(Traversal::default());}
                    self.traversals[index].full.clear();
                    self.traversals[index].near.clear();
                }
                for r in y.saturating_sub(reach)..=(y+reach).min(SIDE-1){
                    let row=&self.cells[self.row_starts[r]..self.row_starts[r+1]];
                    let lo=row.partition_point(|b|b.col+reach<a.col);
                    for (offset,b) in row[lo..].iter().enumerate(){
                        if b.col>a.col+reach{break}
                        let len=b.end-b.start;
                        let mut bits=group_class(a.now,b.now,len,NEAR2)|(group_class(a.now,b.now,len,FULL2)<<2);
                        bits|=group_class(a.old,b.old,len,FULL2)<<4;
                        if r.abs_diff(y)<=7 && b.col.abs_diff(a.col)<=7{
                            self.plans[start+(r+7-y)*15+b.col+7-a.col]=bits;
                        }
                        if self.converging{
                            self.traversals[index].add(b,self.row_starts[r]+lo+offset,bits);
                        }
                    }
                }
            }
        }
    }
}

#[derive(Default)]
pub(super) struct SurveyView {
    last:Option<u32>,
    baseline:Option<Arc<Frame>>,
    compact:Option<MembershipList>,
    prior_count:Option<usize>,
    proposal:Option<Arc<Frame>>,
    pub(super) phase:Option<u8>,
    // Only subjects not known at last survey, announced immediately
    // by the near path. Ordinary existing subjects require no set.
    fresh:HashMap<u32,(usize,u32,u32)>,
    retry:bool,
    fresh_storage:crate::udp::Lease,
}
impl SurveyView{
    fn compact_old(&mut self,slot:usize){
        let Some(old)=&self.baseline else{return};
        // Reuse the count from the last failed reconciliation. In a
        // dense cohort the cost comparison now takes constant time.
        let n=self.prior_count.unwrap_or_else(||{
            let mut n=0;
            old.visit(slot,|_|n+=1);
            n
        });
        let bytes=n*std::mem::size_of::<Known>();
        // Keep a dense cohort shared if copying would cost more per viewer.
        if bytes>old.bytes()/Arc::strong_count(old){return}
        let mut storage=crate::udp::Lease::default();
        let mut members=Vec::new();
        if !storage.grow(bytes)||members.try_reserve_exact(n).is_err(){return}
        old.visit(slot,|q|members.push(q));
        members.sort_unstable_by_key(|q|q.slot);
        self.compact=Some(MembershipList{members,_storage:storage});
        self.baseline=None;
    }
    // Only commit a UDP survey after its reliable transitions are either
    // queued or retained in the ordered FIFO. Roll back just this tick's
    // speculative near arrivals when the transition could not be staged.
    pub(super) fn finish(&mut self,tick:u32,full:bool,failed:bool){
        self.retry=failed;
        let proposed=self.proposal.take();
        if failed{
            if !full{self.fresh.retain(|_,v|v.1!=tick);}
        }else if full{
            if self.fresh.capacity()>256{
                self.fresh=HashMap::new();
                self.fresh_storage=Default::default();
            }else{self.fresh.clear();}
            self.last=Some(tick);
            self.baseline=proposed;
            self.compact=None;
            self.prior_count=None;
        }
    }
}
// Leave space for reliable transitions before a full view reaches 40
// datagrams. Hysteresis keeps a moving crowd from oscillating on the cut.
const SPLIT_ROWS:usize=30*crate::udp::STATE_RECORDS_PER_DGRAM;
const QUIET_ROWS:usize=8*crate::udp::STATE_RECORDS_PER_DGRAM;
const QUIET_SURVEYS:u8=4;
impl View{
    pub(crate) fn finish_survey(&mut self,tick:u32,full:bool,failed:bool){
        if let Some(second)=self.second_survey.as_mut(){
            let (a,b)=(self.survey.proposal.is_some(),second.proposal.is_some());
            self.survey.finish(tick,a,failed);
            second.finish(tick,b,failed);
            if !self.adaptive_survey{return}
            if failed||self.selected_count>QUIET_ROWS{self.quiet_surveys=0;}
            else if a&&b{
                // Both bands have just committed the very same frame.
                self.second_survey=None;self.quiet_surveys=0;
            }else if a||b{self.quiet_surveys=self.quiet_surveys.saturating_add(1);}
        }else{
            self.survey.finish(tick,full,failed);
            if self.adaptive_survey&&full&&!failed&&self.selected_count>SPLIT_ROWS{
                // A successful unsplit publication knows both bands.
                // Share its frame without copying a membership list.
                self.wire_cost.bands=3;
                self.second_survey=Some(Box::new(SurveyView{
                    last:self.survey.last,baseline:self.survey.baseline.clone(),..Default::default()
                }));
            }
        }
    }
    fn fuse_near(&self,g:&SurveyGrid,id:u32,tick:u32,x:f32,y:f32)->bool{
        let Some(other)=&self.second_survey else{return false};
        let phase=self.survey.phase.map(u32::from).unwrap_or(id%4);
        if tick%2==phase%2||self.survey.retry||other.retry{return false}
        let (Some(a),Some(b))=(self.survey.last,other.last)else{return false};
        let age=tick.wrapping_sub(a).max(tick.wrapping_sub(b)) as usize;
        // Only the current near set must have survived both baselines.
        // Missing identities at the younger age are a subset of those
        // at the older age, whose displacement bound also covers both.
        (1..AGES).contains(&age)&&g.aligned[age-1].all_near_known
            &&g.aligned[age-1].near_survived(x,y)
    }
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
fn mask(class:Class,start:usize,end:usize,xs:&[f32],ys:&[f32],x:f32,y:f32,r2:f32,grid:&Grid)->u64{
    match class{
        Class::Outside=>0,
        Class::Full=>all_bits(end-start),
        Class::Mixed=>{
            // A short scalar tail is disproportionately expensive for
            // small windows. Round to a full AVX2 vector where the
            // published arrays permit it, discarding all extra lanes.
            let stop=(start+(end-start).next_multiple_of(8)).min(xs.len());
            grid.kernel.masks_wide(&xs[start..stop],&ys[start..stop],x,y,r2).0&all_bits(end-start)
        }
    }
}
#[inline]
fn append_except(runs:&mut Vec<std::ops::Range<usize>>,a:usize,b:usize,own:usize)->usize{
    if own<a||own>=b{append_run(runs,a,b);return b-a;}
    if a<own{append_run(runs,a,own);}
    if own+1<b{append_run(runs,own+1,b);}
    b-a-1
}
fn select_except(runs:&mut Vec<std::ops::Range<usize>>,selection:&mut Vec<super::StateSelection>,
                 stats:&mut super::SelectionStats,selected_count:&mut usize,
                 a:usize,b:usize,own:usize)->usize{
    #[cfg(test)]
    let count=append_except(runs,a,b,own);
    #[cfg(not(test))]
    let count=if own<a||own>=b{b-a}else{b-a-1};
    if own<a||own>=b{
        if a<b{
            super::StateSelection::append_span(selection,a,b);
            stats.push_span(a,b,crate::udp::STATE_RECORDS_PER_DGRAM);
        }
    }else{
        if a<own{
            super::StateSelection::append_span(selection,a,own);
            stats.push_span(a,own,crate::udp::STATE_RECORDS_PER_DGRAM);
        }
        if own+1<b{
            super::StateSelection::append_span(selection,own+1,b);
            stats.push_span(own+1,b,crate::udp::STATE_RECORDS_PER_DGRAM);
        }
    }
    *selected_count+=count;
    count
}
// Survey rows contain one CellRun per distinct occupied column in
// spatial-key order. The published rank is exactly an index into that
// slice, even when a column contains many players or the row is empty.
// Direct and binary profiles keep the original search as a fallback.
#[inline]
fn window_cells(grid:&Grid,y:usize,lo:usize,hi:usize)->&[CellRun]{
    let g=&grid.survey;
    let row=&g.cells[g.row_starts[y]..g.row_starts[y+1]];
    let rank=match grid.lookup{
        GridLookup::Persistent=>&grid.persistent.rows[y].rank,
        GridLookup::Bitmap=>&grid.bitmap.rows[y],
        _=>{
            let start=row.partition_point(|c|c.col<lo);
            let end=row.partition_point(|c|c.col<=hi);
            return &row[start..end];
        }
    };
    &row[rank.rank(lo)..rank.rank(hi+1)]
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

// A scratch pair lives on the worker, never on each of the 22k views.
#[derive(Default)]
struct ScratchRows<T>{
    rows:Vec<T>, lease:crate::udp::Lease, failed:bool, unmetered:bool,
}
impl<T:Default> ScratchRows<T>{
    fn push(&mut self,value:T){
        if self.unmetered{self.rows.push(value);return}
        if self.failed{return}
        if self.rows.len()==self.rows.capacity(){
            let n=self.rows.capacity().max(32);
            if !self.lease.scratch(n*std::mem::size_of::<T>())||self.rows.try_reserve_exact(n).is_err(){
                self.failed=true;return
            }
        }
        self.rows.push(value);
    }
    fn reset(&mut self){
        if self.failed||self.rows.capacity()>32768{*self=Self::default();}
        else{self.rows.clear();}
    }
}
type Scratch=(ScratchRows<u32>,ScratchRows<usize>);
thread_local!{
    static SURVEY_ROWS:std::cell::RefCell<Scratch>=Default::default();
}

// The ordinary tick loop calls this exactly once per living viewer per
// publication. Cold joins perform a complete survey. The same stable
// viewer cohort surveys at least once in every four consecutive ticks.
pub(super) fn build<const COUNT:bool>(view:&mut View,p:&Player,cold:&[Option<PlayerCold>],
    grid:&Grid,slot:usize,tick:u32,delivery:Option<&mut crate::udp::Visibility>)->usize{
    // Non-UDP views do not consume a UDP allowance or share its
    // worker cache. Keep the ordinary Vec behavior for this path.
    if delivery.is_none(){
        let mut tmp=Scratch::default();
        tmp.0.unmetered=true;tmp.1.unmetered=true;
        return collect::<COUNT>(view,p,cold,grid,slot,tick,None,&mut tmp)
    }
    SURVEY_ROWS.with(|cell|{
        let mut rows=cell.borrow_mut();
        let n=collect::<COUNT>(view,p,cold,grid,slot,tick,delivery,&mut rows);
        rows.0.reset();rows.1.reset();
        n
    })
}
fn collect<const COUNT:bool>(view:&mut View,p:&Player,cold:&[Option<PlayerCold>],
    grid:&Grid,slot:usize,tick:u32,mut delivery:Option<&mut crate::udp::Visibility>,
    (left,info_rows):&mut Scratch)->usize{
    debug_assert!(left.rows.is_empty()&&info_rows.rows.is_empty());
    view.adaptive_survey=grid.survey.adaptive;
    debug_assert!(!view.adaptive_survey||grid.survey.split||!view.split_active());
    let split=grid.survey.split&&(!view.adaptive_survey||view.second_survey.is_some());
    let candidates=if split&&!view.fuse_near(&grid.survey,p.id,tick,p.x,p.y){
        scan::<COUNT,true>(view,p,grid,slot,tick,0,&mut delivery,left,info_rows)+
        scan::<COUNT,true>(view,p,grid,slot,tick,1,&mut delivery,left,info_rows)
    }else{
        scan::<COUNT,false>(view,p,grid,slot,tick,0,&mut delivery,left,info_rows)
    };
    let events=&mut view.events;
    let udp=delivery.is_some();
    let failed=left.failed||info_rows.failed||delivery.as_ref().is_some_and(|out|out.failed);
    let (left,info_rows)=(&left.rows,&info_rows.rows);
    let leave_frame=|events:&mut Vec<u8>,ids:&[u32]|{
        let at=begin(events,S_LEAVE);
        events.u32(tick).u16(ids.len() as u16);
        for id in ids{events.u32(*id);}
        end(events,at);
    };
    if failed{
        if let Some(out)=delivery{out.failed=true;}
    }else if let Some(out)=delivery{
        if (!left.is_empty()||!info_rows.is_empty())&&out.begin(left.len(),info_rows.len()){
            for ids in left.chunks(300){
                out.frame(9+4*ids.len(),|buf|leave_frame(buf,ids));
            }
            for &row in info_rows{
                let n=if grid.info_cache.enabled(){grid.info[grid.slots[row]].len as usize}
                    else{8+cold[grid.slots[row]].as_ref().unwrap().name.len()};
                out.frame(n,|buf|grid.append_info(cold,row,buf));
                if out.failed{break}
            }
        }
    }else{
        for ids in left.chunks(300){leave_frame(events,ids);}
        for &row in info_rows{grid.append_info(cold,row,events);}
    }
    if !udp{view.finish_survey(tick,view.wire_cost.full,false);}
    candidates
}

// Both bands see the same publication and append to a single selection.
// Each commits its own history only after the combined INFO/LEAVE succeeds.
fn scan<const COUNT:bool,const SPLIT:bool>(view:&mut View,p:&Player,grid:&Grid,
    slot:usize,tick:u32,band:u32,delivery:&mut Option<&mut crate::udp::Visibility>,
    left:&mut ScratchRows<u32>,info_rows:&mut ScratchRows<usize>)->usize{
    let View{survey,second_survey,runs,selection,selection_stats,selected_count,state_count,wire_cost,..}=view;
    let phase=survey.phase.unwrap_or((p.id%PHASES as u32) as u8)^(band as u8*2);
    let state=if SPLIT&&band==1{second_survey.get_or_insert_with(Default::default).as_mut()}else{survey};
    let g=&grid.survey;
    assert_eq!(g.tick,Some(tick),"temporal history must be published before fanout");
    let own=g.slot_rows.get(slot).copied()
        .filter(|&row|row<grid.ids.len()&&grid.slots[row]==slot&&grid.ids[row]==p.id)
        .expect("viewer slot must identify its current spatial row");
    let age=state.last.map(|t|tick.wrapping_sub(t) as usize);
    // Reconcile both histories together before returning to one pass.
    let merge=SPLIT&&band==1&&view.quiet_surveys>=QUIET_SURVEYS&&wire_cost.full;
    let survey=merge||state.retry||age.is_none_or(|a|a>=4)||tick%4==u32::from(phase);
    wire_cost.full|=survey;
    if survey{wire_cost.bands|=1<<band;}
    if survey{state.proposal=Some(g.frames[g.cursor].clone());}
    // A normally scheduled view uses the aligned index below. For a
    // missed publication, reconstruct exact membership from its cohort.
    if age.is_some_and(|a|a>AGES+1){state.compact_old(slot);}
    let pinned=if age.is_some_and(|a|a>AGES){
        if let Some(list)=state.compact.as_ref(){
            Some(PriorView::Compact(&list.members))
        }else{
            let old=state.baseline.as_deref().expect("committed survey lost its frame");
            debug_assert_eq!(old.tick,state.last);
            Some(PriorView::Shared(old,slot))
        }
    }else{None};
    let prior=age.filter(|&a|a<=AGES).map(|a|{
        assert!((1..=AGES).contains(&a),"live viewer missed temporal publication");
        let stamp=tick.wrapping_sub(a as u32);
        let aligned=&g.aligned[a-1];
        assert_eq!(aligned.tick,Some(stamp));
        let center=g.frames[aligned.frame].points[slot];
        assert_eq!(center.id,p.id,"viewer history identity");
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
    // A near-only pass never emits LEAVE. If every selected identity
    // was already visible, even packed edge masks need no prior lookup.
    let known_near=near_known&&prior.is_some_and(|(_,_,a)|a.near_survived(p.x,p.y));
    let r2=if survey{FULL2}else{NEAR2};
    let now=Window::new(p.x,p.y,if survey{151.}else{51.});
    let before=if survey{prior.map(|(_,center,a)|Window::new(center.x,center.y,151.+a.shift))}else{None};
    if survey{
        let current=&g.frames[g.cursor];
        for (&id,&(s,_,birth)) in &state.fresh{
            let still=current.points.get(s).is_some_and(|q|q.id==id&&q.born==birth&&within(*q,p.x,p.y,FULL2));
            if !still{left.push(id);}
        }
        if let Some(old)=pinned{
            let mut seen=0;
            old.visit(|q|{
                seen+=1;
                if SPLIT&&q.id&1!=band{return}
                if !current.points.get(q.slot as usize).is_some_and(|r|
                    r.id==q.id&&r.born==q.born&&within(*r,p.x,p.y,FULL2)){
                    left.push(q.id);
                }
            });
            state.prior_count=Some(seen);
        }
        if let Some((_,center,a))=prior{
            let start=a.retired.partition_point(|q|q.y<center.y-151.);
            for &q in &a.retired[start..]{
                if q.y>center.y+151.{break}
                if SPLIT&&q.id&1!=band{continue}
                if q.id!=p.id&&within(q,center.x,center.y,FULL2){left.push(q.id);}
            }
        }
    }
    let y0=before.map_or(now.ly,|w|w.ly.min(now.ly));
    let y1=before.map_or(now.hy,|w|w.hy.max(now.hy));
    let plan=g.owners[own];
    let key=grid.keys[own] as usize;
    // Only the steady survey and displacement-certified near views
    // have exact prior data in current spatial order. Other ages, cold
    // joins and uncertified near views retain their original lookup.
    let wide=!SPLIT&&(age==Some(AGES)||near_known&&grid.ids.len()>=WIDTH);
    // Dense traversals cover a bounded square. Check the actual current
    // and expanded historical windows, including both axes. Large jumps
    // and irregular histories keep the ordinary scan.
    let shared=if g.converging && plan!=usize::MAX &&
        (survey && age==Some(AGES) || !survey && near_known && grid.ids.len()>=WIDTH) {
        let fits=|w:Window| (w.ly as usize).abs_diff(key/SIDE)<=REACH &&
            (w.hy as usize).abs_diff(key/SIDE)<=REACH &&
            w.lo.abs_diff(key%SIDE)<=REACH && w.hi.abs_diff(key%SIDE)<=REACH;
        if fits(now) && before.is_none_or(fits){
            let spans=&g.traversals[plan/225];
            Some(if survey{spans.full.as_slice()}else{spans.near.as_slice()})
        }else{None}
    }else{None};
    wire_cost.shared_survey|=shared.is_some();
    // With no exceptional announcements or older pinned baseline, the
    // difference mask is already the exact ordered list of new subjects.
    // Only near-only scans can add to fresh during this scan.
    let direct_info=g.converging && survey && pinned.is_none() && state.fresh.is_empty();
    let mut candidates=0usize;
    let mut emit=|first:usize,stop:usize,curr:Class,prev:Class,near:Class|{
        let prev=if known_near{Class::Full}else{prev};
        candidates+=stop-first;
        // Steady interiors: no per-lane distance evaluation,
        // membership access, or INFO/LEAVE bookkeeping at all.
        if curr==Class::Full&&prev==Class::Full{
            let count=select_except(runs,selection,selection_stats,selected_count,first,stop,own);
            if near==Class::Full{wire_cost.near+=count;}
            else if near==Class::Mixed{
                // Never rebuild membership or fragment a full span
                // just to measure the 50-unit boundary.
                for start in (first..stop).step_by(WIDTH){
                    let end=(start+WIDTH).min(stop);
                    let bits=mask(near,start,end,&grid.xs,&grid.ys,p.x,p.y,NEAR2,grid);
                    wire_cost.near+=bits.count_ones() as usize-usize::from((start..end).contains(&own));
                }
            }
            if COUNT{*state_count+=count;}
            return;
        }
        for start in (first..stop).step_by(WIDTH){
            let end=(start+WIDTH).min(stop);
            let own_bit=if (start..end).contains(&own){1u64<<(own-start)}else{0};
            let (current,near_bits)=if g.converging && survey &&
                curr==Class::Mixed && near==Class::Mixed {
                let stop=(start+(end-start).next_multiple_of(8)).min(grid.xs.len());
                let (outer,inner)=grid.kernel.nested_wide(&grid.xs[start..stop],
                    &grid.ys[start..stop],p.x,p.y,FULL2,NEAR2);
                let valid=all_bits(end-start)&!own_bit;
                (outer&valid,Some(inner&valid))
            }else{
                (mask(curr,start,end,&grid.xs,&grid.ys,p.x,p.y,r2,grid)&!own_bit,None)
            };
            if current==0&&!survey{continue;}
            let previous=prior.map_or(0,|(age,center,a)|{
                match prev{
                    Class::Full=>all_bits(end-start),
                    Class::Outside=>0,
                    Class::Mixed if near_known&&!a.present.is_empty()=>a.present_mask(start,end-start),
                    Class::Mixed if age==AGES-1=>{
                        mask(prev,start,end,&a.xs,&a.ys,center.x,center.y,FULL2,grid)
                    }
                    Class::Mixed=>{
                        let old=&g.frames[a.frame];
                        // Only a full survey can issue LEAVE. Otherwise
                        // old membership matters solely on current bits.
                        let mut pending=if survey{all_bits(end-start)}else{current};
                        let mut bits=0;
                        while pending!=0{
                            let offset=pending.trailing_zeros() as usize;
                            pending&=pending-1;
                            let row=start+offset;
                            if let Some(&q)=old.points.get(grid.slots[row]){
                                if q.id==grid.ids[row]&&(near_known||within(q,center.x,center.y,FULL2)){
                                    bits|=1u64<<offset;
                                }
                            }
                        }
                        bits
                    }
                }
            })&!own_bit;
            let mut enter=current&!previous;
            if direct_info{
                while enter!=0{
                    info_rows.push(start+enter.trailing_zeros() as usize);
                    enter&=enter-1;
                }
            }
            while enter!=0{
                let i=start+enter.trailing_zeros() as usize;
                enter&=enter-1;
                let id=grid.ids[i];
                let target=grid.slots[i];
                let birth=g.frames[g.cursor].points[target].born;
                if pinned.is_some_and(|old|old.contains(target,id,birth)){continue}
                if !state.fresh.get(&id).is_some_and(|&(s,_,b)|s==target&&b==birth){
                    info_rows.push(i);
                    if !survey{
                        if state.fresh.len()==state.fresh.capacity(){
                            if let Some(out)=delivery.as_deref_mut(){
                                // Include hash table control bytes and spare buckets.
                                if !state.fresh_storage.grow(state.fresh.len().max(4)*64)||
                                    state.fresh.try_reserve(1).is_err(){
                                    out.failed=true;continue
                                }
                            }
                        }
                        state.fresh.insert(id,(target,tick,birth));
                    }
                }
            }
            if survey{
                let mut leave=previous&!current;
                while leave!=0{
                    left.push(grid.ids[start+leave.trailing_zeros() as usize]);
                    leave&=leave-1;
                }
            }
            if current!=0{
                let selected=current.count_ones() as usize;
                // Morton order often leaves a single contiguous run even
                // on a mixed edge. Coalesce it before packet dispatch.
                let low=current.trailing_zeros() as usize;
                if selected==end-start || (g.converging && low+selected+current.leading_zeros() as usize==64){
                    let first=start+low;
                    super::StateSelection::append_span(selection,first,first+selected);
                    selection_stats.push_span(first,first+selected,crate::udp::STATE_RECORDS_PER_DGRAM);
                }else{
                    selection.push(super::StateSelection{base:start,end,bits:current});
                    selection_stats.push_mask(start,end,current,crate::udp::STATE_RECORDS_PER_DGRAM);
                }
                #[cfg(test)]
                append_bits(runs,start,current);
                *selected_count+=selected;
                wire_cost.near+=if !survey||near==Class::Full{selected}
                    else if near==Class::Outside{0}
                    else{near_bits.unwrap_or_else(||current&mask(near,start,end,
                        &grid.xs,&grid.ys,p.x,p.y,NEAR2,grid)).count_ones() as usize};
                if COUNT{*state_count+=selected;}
            }
        }
    };
    if let Some(spans)=shared{
        for s in spans{
            let cells=&g.cells[s.first as usize..s.end as usize];
            // Unsplit interiors are one contiguous interval. Split views
            // keep their stable per-cell ID bands and original row order.
            if !SPLIT && s.now==Class::Full && s.old==Class::Full{
                emit(cells[0].start,cells.last().unwrap().end,s.now,s.old,s.near);
                continue;
            }
            for c in cells{
                let first=if SPLIT&&band==1{c.mid}else{c.start};
                let stop=if SPLIT&&band==0{c.mid}else{c.end};
                if first==stop{continue}
                let len=c.end-c.start;
                let curr=if s.now==Class::Mixed{c.now.class(p.x,p.y,r2,len)}else{s.now};
                if !survey && curr==Class::Outside{continue}
                let prev=if survey && s.old==Class::Mixed{
                    let (_,center,_)=prior.unwrap();
                    c.old.class(center.x,center.y,FULL2,len)
                }else{s.old};
                if curr==Class::Outside && prev==Class::Outside{continue}
                let near=if !survey || curr==Class::Outside{curr}
                    else if s.near==Class::Mixed && curr==Class::Full{
                        c.now.class(p.x,p.y,NEAR2,len)
                    }else{s.near};
                emit(first,stop,curr,prev,near);
            }
        }
        return candidates
    }
    for y in grid.scan_rows(0,y0,y1){
            let Some((lo,hi))=union_columns(now,before,y)else{continue;};
            let cells=window_cells(grid,y,lo,hi);
            // A row window is contiguous even across empty columns.
            // Fuse short cells into wide masks. Large occupied cells
            // keep their cheaper whole-cell certificates. Candidates
            // count all lanes actually inspected in either path.
            let packed=match cells{
                [first,_,..,last] if wide&&last.end-first.start<=cells.len()*(WIDTH/2)=>Some(last.end),
                _=>None,
            };
            let groups=if packed.is_some(){&cells[..1]}else{cells};
            for c in groups{
                let first=if SPLIT&&band==1{c.mid}else{c.start};
                let last=if SPLIT&&band==0{c.mid}else{c.end};
                if first==last{continue}
                let (stop,curr,prev,near)=if let Some(end)=packed{
                    // Four 25-unit rows apart implies at least 75 units
                    // of vertical separation, safely outside NEAR2.
                    let near=if survey&&y.abs_diff(key/SIDE)>3{Class::Outside}else{Class::Mixed};
                    (end,Class::Mixed,Class::Mixed,near)
                }else{
                    let len=c.end-c.start;
                    let bits=if plan!=usize::MAX&&y.abs_diff(key/SIDE)<=7&&c.col.abs_diff(key%SIDE)<=7{
                        g.plans[plan+y*15+c.col-(key/SIDE*15+key%SIDE)]
                    }else{0};
                    let curr=shared_class(bits>>if survey{2}else{0},c.now,p.x,p.y,r2,len);
                    if !survey&&curr==Class::Outside{continue;}
                    let prev=prior.map_or(Class::Outside,|(age,center,_)|{
                        if near_known&&usize::from(c.tenure)>age{Class::Full}
                        else if age==AGES-1{shared_class(bits>>4,c.old,center.x,center.y,FULL2,len)}
                        else{Class::Mixed}
                    });
                    if curr==Class::Outside&&prev==Class::Outside{continue;}
                    let near=if survey&&curr!=Class::Outside{
                        shared_class(bits,c.now,p.x,p.y,NEAR2,len)
                    }else{curr};
                    (last,curr,prev,near)
                };
                emit(first,stop,curr,prev,near);
            }
    }
    candidates
}

#[cfg(test)]
mod tests{
    use super::*;
    fn prepare_lookup(grid:&mut Grid,mut keys:Vec<u32>,tick:u32){
        keys.sort_unstable();
        let slots:Vec<_>=(0..keys.len()).collect();
        let ids:Vec<_>=(1..=keys.len() as u32).collect();
        let xs:Vec<_>=keys.iter().map(|key|(key%400) as f32*25.).collect();
        let ys:Vec<_>=keys.iter().map(|key|(key/400) as f32*25.).collect();
        let rows:Vec<_>=(0..=SIDE).map(|r|
            keys.partition_point(|&key|key<(r*SIDE) as u32)).collect();
        grid.persistent.capture(&mut grid.keys,&mut grid.rows);
        grid.keys=keys;
        grid.rows=rows;
        grid.persistent.rebuild(&grid.keys,&grid.rows);
        grid.bitmap.rebuild(&grid.keys,&grid.rows);
        grid.survey.prepare(&grid.keys,&xs,&ys,&ids,&slots,tick,u64::from(tick));
    }
    #[test]
    fn occupied_windows_match_binary_search_after_layout_changes(){
        let mut grid=Grid::default();
        grid.force_survey(true);
        let mut rng=tide::rng::SplitMix64(174);
        for tick in 0..8{
            let mut keys=vec![0,0,63,64,127,128,255,256,399,159_999];
            // Duplicate columns, whole empty rows and movement within
            // a row. Prefixes shift even on unmodified later rows.
            for _ in 0..3000{
                let row=2*rng.below(200);
                let col=rng.below(400);
                keys.push(row*400+col);
            }
            prepare_lookup(&mut grid,keys,tick);
            for y in 0..SIDE{
                for (lo,hi) in [(0,0),(0,399),(63,64),(126,128),(254,256),(383,399),(399,399)]{
                    let slice=|grid:&Grid|{
                        let cells=window_cells(grid,y,lo,hi);
                        (cells.as_ptr(),cells.len())
                    };
                    grid.lookup=GridLookup::Binary;
                    let expected=slice(&grid);
                    for mode in [GridLookup::Bitmap,GridLookup::Persistent]{
                        grid.lookup=mode;
                        assert_eq!(slice(&grid),expected,"tick={tick} row={y} {lo}..={hi} {mode:?}");
                    }
                }
            }
        }
    }

    #[test]
    fn coalesced_cells_and_packed_masks_match_scalar_frame_accounting(){
        use super::super::{SelectionStats,StateSelection};
        let mut rng=tide::rng::SplitMix64(2026);
        for cap in [1,2,7,31,32,63,64,65,crate::udp::STATE_RECORDS_PER_DGRAM]{
            for _ in 0..80{
                let mut stats=SelectionStats::default();
                let mut items=vec![];
                let mut expected=vec![];
                let mut count=0;
                let mut base=0;
                for i in 0..24{
                    let end=base+64;
                    if i%6<3{
                        let own=if i%6==2{base+31}else{usize::MAX};
                        select_except(&mut expected,&mut items,&mut SelectionStats::default(),&mut count,base,end,own);
                        if own==usize::MAX{stats.push_span(base,end,cap);}
                        else{
                            stats.push_span(base,own,cap);
                            stats.push_span(own+1,end,cap);
                        }
                        if i==2{
                            assert_eq!(items.len(),2);
                            assert_eq!(items[0].end,own);
                            assert_eq!(items[1].base,own+1);
                        }
                    }else{
                        let bits=match i{
                            3=>u64::MAX,4=>0xaaaa_aaaa_aaaa_aaaa,5=>1<<63,
                            _=>rng.next_u64()>>rng.below(16)
                        };
                        stats.push_mask(base,end,bits,cap);
                        if bits!=0{
                            items.push(StateSelection{base,end,bits});
                            append_bits(&mut expected,base,bits);
                            count+=bits.count_ones() as usize;
                        }
                    }
                    base=end;
                }
                let mut actual=vec![];
                StateSelection::expand(&items,&mut actual);
                assert_eq!(actual,expected);
                assert_eq!(count,StateSelection::count(&items));
                assert_eq!((stats.run_count(),stats.max_runs_per_frame()),StateSelection::classify(&items,cap));
            }
        }
    }

    #[test]
    #[ignore="isolated survey costs, use --release --ignored --nocapture"]
    fn benchmark_survey_windows_and_masks(){
        use super::super::{SelectionStats,StateSelection};
        use std::{hint::black_box,time::Instant};
        let mut grid=Grid::default();
        grid.force_survey(true);
        let mut rng=tide::rng::SplitMix64(115);
        let keys:Vec<_>=(0..22000).map(|_|rng.below((SIDE*SIDE) as u32)).collect();
        let mut queries=Vec::new();
        for (i,&key) in keys.iter().enumerate(){
            let (x,y)=(key as usize%SIDE,key as usize/SIDE);
            let radius=if i%4==0{7}else{2};
            for row in y.saturating_sub(radius)..=(y+radius).min(SIDE-1){
                queries.push((row,x.saturating_sub(radius),(x+radius).min(SIDE-1)));
            }
        }
        prepare_lookup(&mut grid,keys,0);
        let windows=|grid:&Grid|queries.iter().map(|&(y,lo,hi)|
            window_cells(grid,y,lo,hi).len()).sum::<usize>();
        grid.lookup=GridLookup::Binary;
        let hits=windows(&grid);
        let items:Vec<_>=(0..16384).map(|i|StateSelection{
            base:i*64,end:(i+1)*64,bits:if i%4==0{u64::MAX}else{rng.next_u64()|1}
        }).collect();
        let cap=crate::udp::STATE_RECORDS_PER_DGRAM;
        let expected=StateSelection::classify(&items,cap);
        for trial in 0..7{
            for optimized in [trial%2==0,trial%2!=0]{
                grid.lookup=if optimized{GridLookup::Persistent}else{GridLookup::Binary};
                let start=Instant::now();
                for _ in 0..6{assert_eq!(windows(black_box(&grid)),hits);}
                let window_ns=start.elapsed().as_secs_f64()*1e9/(6*queries.len()) as f64;
                let start=Instant::now();
                for _ in 0..32{
                    let got=if optimized{
                        let mut stats=SelectionStats::default();
                        for item in black_box(&items){
                            stats.push_mask(item.base,item.end,item.bits,cap);
                        }
                        (stats.run_count(),stats.max_runs_per_frame())
                    }else{StateSelection::classify(black_box(&items),cap)};
                    assert_eq!(got,expected);
                }
                let mask_ns=start.elapsed().as_secs_f64()*1e9/(32*items.len()) as f64;
                eprintln!("optimized={optimized} ns/window={window_ns:.3} ns/mask={mask_ns:.3}");
            }
        }
    }

    #[test]
    fn old_cell_lookup_and_compaction_keep_exact_identity_at_the_boundary(){
        let mut g=SurveyGrid::new(true);
        g.prepare(&[0,6,6,399],&[0.,150.,150.01,9999.],&[0.;4],
            &[1,2,3,4],&[0,2,1,3],70,1);
        let mut view=SurveyView::default();
        view.baseline=Some(g.frames[g.cursor].clone());
        let mut found=Vec::new();
        view.baseline.as_ref().unwrap().visit(0,|q|found.push(q.id));
        assert_eq!(found,vec![2]);
        view.compact_old(0);
        assert!(view.baseline.is_none());
        let old=PriorView::Compact(&view.compact.as_ref().unwrap().members);
        assert!(old.contains(2,2,70));
        assert!(!old.contains(2,2,71)&&!old.contains(2,3,70));
        view.finish(76,true,true);
        assert!(view.compact.is_some());
        view.finish(77,true,false);
        assert!(view.compact.is_none());
    }
    #[test]
    fn retry_keeps_previous_departures_and_rolls_back_only_unpublished_arrivals(){
        let mut state=SurveyView::default();
        state.finish(40,true,false);
        state.fresh.insert(10,(3,41,40));
        state.fresh.insert(11,(4,42,40));
        state.finish(42,false,true);
        assert_eq!(state.last,Some(40));
        assert!(state.retry&&state.fresh.contains_key(&10)&&!state.fresh.contains_key(&11));
        state.finish(43,true,true);
        assert_eq!(state.last,Some(40));
        assert!(state.fresh.contains_key(&10));
        state.finish(44,true,false);
        assert_eq!(state.last,Some(44));
        assert!(!state.retry&&state.fresh.is_empty());
    }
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
    fn identity_batches_follow_current_order_across_churn_and_tick_wrap(){
        const N:usize=5137;
        let mut g=SurveyGrid::new(true);
        let mut ids:Vec<_>=(1..=N as u32).collect();
        let mut slots:Vec<_>=(0..N).collect();
        let mut history=Vec::new();
        for t in 0..10usize{
            let tick=(u32::MAX-5).wrapping_add(t as u32);
            for slot in (t..N).step_by(103){
                g.retire(ids[slot],slot,tick);
                ids[slot]+=N as u32;
            }
            // Cross cell boundaries while retaining the displacement
            // certificate. Retirement replaces identities in-place.
            let x=|slot:usize|5000.+(slot%17) as f32*25.+((slot+t)%5) as f32-2.;
            let y=|slot:usize|5000.+(slot%9) as f32*25.;
            let key=|slot:usize|super::super::base_cell(x(slot),y(slot));
            slots.sort_unstable_by_key(|&slot|(key(slot),slot));
            let keys:Vec<_>=slots.iter().copied().map(key).collect();
            let xs:Vec<_>=slots.iter().copied().map(x).collect();
            let ys:Vec<_>=slots.iter().copied().map(y).collect();
            let ordered:Vec<_>=slots.iter().map(|&slot|ids[slot]).collect();
            g.prepare(&keys,&xs,&ys,&ordered,&slots,tick,t as u64);
            history.push(ids.clone());
            for age in 1..=t.min(AGES){
                let a=&g.aligned[age-1];
                assert!(a.all_near_known);
                for start in (0..N).step_by(61){
                    let n=WIDTH.min(N-start);
                    let expected=(0..n).fold(0,|bits,i|{
                        let slot=slots[start+i];
                        bits|(u64::from(ids[slot]==history[t-age][slot])<<i)
                    });
                    assert_eq!(a.present_mask(start,n),expected,"tick={tick} age={age} start={start}");
                }
            }
        }
    }

    #[test]
    fn rounded_vector_tails_cannot_include_the_next_cell(){
        let mut grid=Grid::default();
        let xs:Vec<_>=(0..2*WIDTH+3).map(|i|match i%8{
            0=>ABSENT,1=>50.,2=>50.001,3=>150.,4=>150.001,_=>0.,
        }).collect();
        let ys=vec![0.;xs.len()];
        for name in ["scalar","auto","avx2-asm","avx512"]{
            let Ok(kernel)=crate::kernels::Dispatch::select(name)else{continue};
            grid.kernel=kernel;
            for start in 0..xs.len(){
                for end in start+1..=(start+WIDTH).min(xs.len()){
                    for radius in [NEAR2,FULL2]{
                        let expected=(start..end).fold(0,|bits,i|
                            bits|(u64::from(xs[i]*xs[i]<=radius)<<(i-start)));
                        let got=mask(Class::Mixed,start,end,&xs,&ys,0.,0.,radius,&grid);
                        assert_eq!(got,expected,"{name} {start}..{end} radius²={radius}");
                    }
                }
            }
        }
    }

    #[test]
    fn near_fusion_uses_both_ages_and_rejects_boundary_arrivals(){
        // Exercise the small scalar publication and an unaligned mask tail.
        for n in [3,WIDTH+1]{
            let mut g=SurveyGrid::new(true);
            let slots:Vec<_>=(0..n).collect();
            let mut ids:Vec<_>=(1..=n as u32).collect();
            let mut xs=vec![100.;n];
            let ys=vec![100.;n];
            xs[n-2]=150.;
            xs[n-1]=9000.;
            let keys:Vec<_>=xs.iter().map(|&x|super::super::base_cell(x,100.)).collect();
            let tick=1u32;
            for ago in (0..=4).rev(){
                if ago==2{ids[n-2]+=1000;}
                if ago==0{ids[n-1]+=1000;}
                g.prepare(&keys,&xs,&ys,&ids,&slots,tick.wrapping_sub(ago),u64::from(4-ago));
            }
            let mut view=View::default();
            view.set_survey_phase(0);
            view.survey.last=Some(tick-1);
            view.second_survey=Some(Box::new(SurveyView{
                last:Some(tick.wrapping_sub(3)),..Default::default()
            }));
            // The subject at 50 units survived the newer baseline only.
            assert!(g.aligned[0].near_survived(100.,100.));
            assert!(!g.aligned[2].near_survived(100.,100.));
            assert!(!view.fuse_near(&g,1,tick,100.,100.));
            // The same distant join alone previously disabled all fusion.
            assert!(view.fuse_near(&g,1,tick,90.,100.));
            assert!(view.fuse_near(&g,1,tick,100.,160.));
            assert!(!view.fuse_near(&g,1,tick,9000.,100.));
            view.second_survey.as_mut().unwrap().retry=true;
            assert!(!view.fuse_near(&g,1,tick,90.,100.));
            view.second_survey.as_mut().unwrap().retry=false;
            view.set_survey_phase(1);
            assert!(!view.fuse_near(&g,1,tick,90.,100.));
            view.set_survey_phase(0);
            g.aligned[2].all_near_known=false;
            assert!(!view.fuse_near(&g,1,tick,90.,100.));
        }
    }
    #[test]
    fn near_survival_certificate_never_hides_new_ids(){
        let mut g=SurveyGrid::new(true);
        let n=2*WIDTH+7;
        let mut ids:Vec<_>=(1..=n as u32).collect();
        let mut slots:Vec<_>=(0..n).collect();
        let mut history=Vec::new();
        let (mut hits,mut misses)=(0,0);
        for t in 0..17usize{
            if t%5!=0{ids[(t*37)%n]+=n as u32;}
            let pos=|s:usize|(25.*(s%17) as f32+(t%5) as f32,25.*(s/17) as f32);
            let key=|s:usize|super::super::base_cell(pos(s).0,pos(s).1);
            slots.sort_unstable_by_key(|&s|(key(s),ids[s]));
            let keys:Vec<_>=slots.iter().copied().map(key).collect();
            let xs:Vec<_>=slots.iter().map(|&s|pos(s).0).collect();
            let ys:Vec<_>=slots.iter().map(|&s|pos(s).1).collect();
            let ordered:Vec<_>=slots.iter().map(|&s|ids[s]).collect();
            g.prepare(&keys,&xs,&ys,&ordered,&slots,t as u32,t as u64);
            history.push(ids.clone());
            for age in 1..=t.min(AGES-1){
                let a=&g.aligned[age-1];
                for (&x,&y) in xs.iter().zip(&ys){
                    if !a.near_survived(x,y){misses+=1;continue}
                    hits+=1;
                    for s in 0..n{
                        let dx=pos(s).0-x;let dy=pos(s).1-y;
                        if dx*dx+dy*dy<=NEAR2{assert_eq!(ids[s],history[t-age][s]);}
                    }
                }
            }
        }
        assert!(hits>0&&misses>0);
    }
    #[test]
    fn shared_near_guard_survives_wrap_and_rejects_teleport(){
        let mut g=SurveyGrid::new(true);
        let key=4*SIDE as u32+4;
        let keys=[key,key];
        let ids=[1,2];let slots=[0,1];
        g.prepare(&keys,&[101.,110.],&[101.,101.],&ids,&slots,u32::MAX,1);
        g.prepare(&keys,&[107.,116.],&[101.,101.],&ids,&slots,0,1);
        assert!(g.aligned[0].all_near_known);
        assert_eq!(g.aligned[0].tick,Some(u32::MAX));
        assert_eq!(g.cells[0].tenure,1);
        let far=[key,4*SIDE as u32+360];
        g.prepare(&far,&[107.,9000.],&[101.,101.],&ids,&slots,1,2);
        assert!(!g.aligned[0].all_near_known);
        g.prepare(&far,&[107.,9000.],&[101.,101.],&[1,3],&slots,2,3);
        assert_eq!(g.cells[1].tenure,0);
        g.prepare(&far,&[107.,9000.],&[101.,101.],&[1,3],&slots,3,3);
        assert!(g.aligned[..3].iter().all(|a|a.xs.is_empty()&&a.ys.is_empty()&&a.present.is_empty()));
        assert_eq!(g.aligned[3].present_mask(0,2),1);
        assert_eq!(g.cells.iter().map(|c|c.old.count).sum::<usize>(),1);
    }
    #[test]
    fn occupied_bounds_never_claim_missing_identity_as_known(){
        let mut b=Bounds::default();b.add(100.,100.);
        assert!(b.class(100.,100.,FULL2,1)==Class::Full);
        assert!(b.class(100.,100.,FULL2,2)==Class::Mixed);
        assert!(b.class(251.,100.,FULL2,1)==Class::Outside);
    }
}
