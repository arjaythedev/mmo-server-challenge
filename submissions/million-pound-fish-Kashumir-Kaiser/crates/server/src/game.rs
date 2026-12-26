//! One authoritative world. Transport ownership never partitions visibility.
use crate::{
    fish::{Input, Place, Worker},
    net::{IoHandle, NetEv, NetStats, Peer},
    view::{Grid, View},
};
use rayon::prelude::*;
use std::{
    collections::HashMap,
    sync::{atomic::Ordering, Arc},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tide::{
    core::{core, step_terrain, unit_dir, HotspotPath},
    map::TerrainMap,
    proto::*,
    rng::SplitMix64,
};

mod spatial_workers;
mod port_phase;
mod fanout_metrics;
use fanout_metrics::Route;
mod current;
use port_phase::PortPhase;
pub(crate) mod spatial_index;
use spatial_workers::SpatialWorkers;
use spatial_index::SpatialIndex;

#[cfg(test)]
pub(crate) fn test_surface_mode(x:f32,y:f32)->u8{current::mode(x,y,0)}

// Compact authoritative movement/visibility row: no heap pointers or
// transport handles. Order wide fields first to keep the hot stride small.
#[repr(C)]
pub struct Player {
    pub id:u32,
    pub x:f32,
    pub y:f32,
    pub seq:u32,
    dir:(f32,f32),
    pub layer:u8,
    role:u8,
    armed:bool,
    boat:bool,
    deep:bool,
    ferry:bool,
    #[cfg(feature="devtools")]
    dev_speed:u8,
}
// Identity and interaction state stays outside the movement scan stride.
// Parallel slot ownership introduces no additional per-player allocation.
pub(crate) struct PlayerCold {
    pub(crate) name:String,
    shared:Peer,
    conn:u32,
    joined:u32,
    fish_epoch:u64,
    use_total:u64,
    last_use:Option<u32>,
    trap_grade:Option<u8>,
    chat_attempt:Option<u32>,
}
impl Player {
    #[inline]
    pub fn mode(&self)->u8{current::mode(self.x,self.y,self.layer)}
    pub fn flags(&self) -> u8 {
        self.flags_in_cell(TerrainMap::cell_of(self.x,self.y))
    }
    #[inline]
    pub(super) fn flags_in_cell(&self,cell:usize) -> u8 {
        debug_assert_eq!(cell,TerrainMap::cell_of(self.x,self.y));
        let mode=current::mode_in_cell(cell,self.layer);
        mode | self.role << 2 | if mode==1&&self.ferry&&self.role==0{16}else{0}
    }
    fn place(&self) -> Place {
        Place {
            x: self.x,
            y: self.y,
            layer: self.mode(),
            still: self.dir == (0., 0.),
        }
    }
}

// Dense active-slot set with a reverse index. Updating a movement command,
// stopping, and disconnecting are O(1); traversing the set is O(movers).
// Slot ownership is authoritative on the simulation thread.
#[derive(Default)]
struct Movers {
    dense: Vec<usize>,
    reverse: Vec<usize>,
}

#[derive(Default)]
struct SurveyPhaseLoads {
    // Set after every successful or failed submission, including near-only
    // ticks. A close can leave this conservatively true for one publication.
    needs_bands:bool,
    ports:Vec<[usize;4]>,
    next:Vec<usize>,
    slots:Vec<Option<(usize,u8,[u64;2])>>,
    far:Vec<[u64;4]>,
}
impl SurveyPhaseLoads {
    #[cfg(test)]
    fn join(&mut self,slot:usize,port:usize)->u8{self.assign(slot,port,0)}
    fn assign(&mut self,slot:usize,port:usize,estimate:u64)->u8 {
        if self.ports.len()<=port{
            self.ports.resize(port+1,[0;4]);
            self.far.resize(port+1,[0;4]);
            self.next.extend((self.next.len()..=port).map(|p|p%4));
        }
        if self.slots.len()<=slot{self.slots.resize(slot+1,None);}
        assert!(self.slots[slot].is_none(),"duplicate survey-phase viewer");
        let start=self.next[port]%4;
        let offset=(0..4).min_by_key(|offset|{
            let candidate=(start+*offset)%4;
            (self.ports[port][candidate],self.far[port][candidate],*offset)
        }).unwrap();
        let phase=(start+offset)%4;
        self.ports[port][phase]+=1;
        self.next[port]=(phase+1)%4;
        self.far[port][phase]+=estimate;
        self.slots[slot]=Some((port,phase as u8,[estimate,0]));
        phase as u8
    }
    fn reduce<const DETAILS:bool>(&mut self,views:&[View])->[crate::udp::PortDemand;16]{
        let mut ports=[crate::udp::PortDemand::default();16];
        let mut needs_bands=false;
        for (slot,view) in self.slots.iter_mut().zip(views){
            let Some((port,phase,charge))=slot.as_mut()else{continue};
            needs_bands|=view.split_active();
            let cost=&view.wire_cost;
            if cost.full{
                let bytes=13*cost.rows.saturating_sub(cost.near) as u64;
                let updated=if !view.split_active(){[bytes,0]}else{
                    match cost.bands{
                        1=>[bytes,charge[1]],
                        2=>[charge[0],bytes],
                        _=>[bytes-bytes/2,bytes/2],
                    }
                };
                // Preserve the other band's estimate between its visits.
                let primary=*phase as usize;
                for band in 0..2{
                    if charge[band]==updated[band]{continue;}
                    let value=&mut self.far[*port][primary^(band*2)];
                    *value=*value-charge[band]+updated[band];
                }
                *charge=updated;
            }
            if let Some(p)=ports.get_mut(*port){
                if DETAILS { p.add(cost); } else { p.add_pressure(cost); }
            }
        }
        self.needs_bands=needs_bands;
        ports
    }
    fn close(&mut self,slot:usize){
        let Some((port,phase,charge))=self.slots.get_mut(slot).and_then(Option::take)else{return;};
        self.far[port][phase as usize]-=charge[0];
        self.far[port][phase as usize^2]-=charge[1];
        self.ports[port][phase as usize]-=1;
    }
}
#[test]
fn first_survey_turns_are_staggered_even_for_sparse_port_joins(){
    let mut phases=SurveyPhaseLoads::default();
    let mut first=[0;4];
    for p in (0..16).rev(){
        let phase=phases.join(p,p) as usize;
        assert_eq!(phase,p%4);
        first[phase]+=1;
    }
    assert_eq!(first,[4;4]);
    for i in 16..64{phases.join(i,i%16);}
    for p in 0..16{
        assert_eq!(phases.ports[p],[1;4]);
        phases.close(p);assert_eq!(phases.join(p,p), (p%4) as u8);
    }
}
#[test]
fn survey_bytes_break_count_ties_and_retire_exactly(){
    let mut loads=SurveyPhaseLoads::default();
    for (i,n) in [500,300,200,400].into_iter().enumerate(){assert_eq!(loads.assign(i,0,n),i as u8);}
    assert_eq!(loads.assign(4,0,130),2);
    let mut views:Vec<View>=(0..5).map(|_|View::default()).collect();
    views[4].wire_cost.full=true;views[4].wire_cost.rows=500;views[4].wire_cost.near=100;
    loads.reduce::<false>(&views);loads.reduce::<true>(&views);
    assert_eq!(loads.far[0][2],200+400*13);
    for i in 0..5{loads.close(i);}
    assert_eq!(loads.ports[0],[0;4]);assert_eq!(loads.far[0],[0;4]);
}
impl Movers {
    const ABSENT:usize=usize::MAX;
    fn set(&mut self,slot:usize,active:bool) {
        if !active {self.remove(slot);return;}
        if self.reverse.len()<=slot {
            self.reverse.resize(slot+1,Self::ABSENT);
        }
        if self.reverse[slot]==Self::ABSENT {
            self.reverse[slot]=self.dense.len();
            self.dense.push(slot);
        }
    }
    fn remove(&mut self,slot:usize) {
        let Some(pos)=self.reverse.get_mut(slot) else{return;};
        if *pos==Self::ABSENT{return;}
        let index=*pos;*pos=Self::ABSENT;
        self.dense.swap_remove(index);
        if index<self.dense.len() {
            self.reverse[self.dense[index]]=index;
        }
    }
}

#[derive(Clone,Copy,Debug)]
enum SimIteration { Scan, Active, Adaptive, Sleeping, Parallel, Simd, SimdParallel, Persistent, PersistentParallel }
impl Default for SimIteration {
    fn default()->Self {
        match std::env::var("TIDE_SIM_ITER").as_deref().unwrap_or("scan") {
            "scan"=>Self::Scan,"active"=>Self::Active,"adaptive"=>Self::Adaptive,
            "sleeping"=>if cfg!(feature="devtools"){Self::Active}else{Self::Sleeping},
            "parallel"=>Self::Parallel,"simd"=>Self::Simd,"simd-parallel"=>Self::SimdParallel,
            "persistent"=>Self::Persistent,"persistent-parallel"=>Self::PersistentParallel,
            value=>panic!("unknown TIDE_SIM_ITER={value}; use scan, active, adaptive, sleeping, parallel, simd, simd-parallel, persistent or persistent-parallel"),
        }
    }
}
impl SimIteration {
    fn indexed(self)->bool {matches!(self,Self::Active|Self::Adaptive|Self::Sleeping)}
    fn sleeping(self)->bool {matches!(self,Self::Sleeping)}
    fn persistent(self)->bool {matches!(self,Self::Persistent|Self::PersistentParallel)}
    fn simd(self)->bool {matches!(self,Self::Simd|Self::SimdParallel)|self.persistent()}
    fn parallel(self)->bool {matches!(self,Self::Parallel|Self::SimdParallel|Self::PersistentParallel)}
    fn use_index(self,active:usize,slots:usize)->bool {
        // A/B heuristic, not a measured crossover: indirect writes win
        // only if they skip enough of the contiguous player scan.
        matches!(self,Self::Active|Self::Sleeping) ||
            matches!(self,Self::Adaptive)&&active<=slots/3
    }
}

#[inline]
fn step_player(p:&mut Player,map:&TerrainMap,movement:crate::movement::Movement,
               table:&crate::movement::AxisTable,cache:&mut u32) {
    #[cfg(feature="devtools")]
    if crate::dev::enabled() && p.dev_speed>1 && !p.ferry {
        (p.x,p.y)=crate::dev::step(map,p.x,p.y,p.dir,p.layer,p.dev_speed);
        *cache=crate::movement::NO_CELL;
        return;
    }
    use crate::movement::Movement;
    if p.layer==0&&table.full_surface{
        (p.x,p.y)=crate::movement::step_open(p.x,p.y,p.dir.0,p.dir.1);
        return;
    }
    (p.x,p.y)=match movement {
        Movement::Reference=>step_terrain(map,p.x,p.y,p.dir.0,p.dir.1,p.layer),
        Movement::Specialized=>crate::movement::step_certified(map,table,cache,p.x,p.y,p.dir.0,p.dir.1,p.layer),
        Movement::Table|Movement::Cached=>crate::movement::step_indexed(
            map,table,cache,movement.cached(),p.x,p.y,p.dir.0,p.dir.1,p.layer),
        Movement::Region=>crate::movement::step_region(
            map,table,cache,p.x,p.y,p.dir.0,p.dir.1,p.layer),
        Movement::Certified=>crate::movement::step_certified(
            map,table,cache,p.x,p.y,p.dir.0,p.dir.1,p.layer),
    };
}

// Only called with AVX2 available and the specialized scalar movement
// contract selected. Gather moving rows into a stack tile, resolve terrain,
// then scatter only those rows. Sparse tiles use the scalar path instead.
fn step_tiles(players:&mut [Option<Player>],map:&TerrainMap,_table:&crate::movement::AxisTable) {
    use crate::movement::{MoveTile,MOVE_LANES};
    #[cfg(feature="devtools")]
    use crate::movement::{Movement,NO_CELL};
    for chunk in players.chunks_mut(MOVE_LANES) {
        let mut tile=MoveTile::default();
        for (i,p) in chunk.iter_mut().enumerate() {
            let Some(p)=p else{continue;};
            if p.dir==(0.,0.){continue;}
            #[cfg(feature="devtools")]
            if crate::dev::enabled()&&p.dev_speed>1&&!p.ferry {
                // A developer override owns no persistent certificate here.
                let mut scratch=NO_CELL;
                step_player(p,map,Movement::Specialized,_table,&mut scratch);
                continue;
            }
            tile.set(i,p.x,p.y,p.dir.0,p.dir.1,p.layer);
        }
        if tile.active.count_ones()>=4 {
            // SAFETY: dispatcher checks AVX2 once, all tile inputs are
            // authoritative finite coordinates/directions; lanes are bounded.
            let result=unsafe {crate::movement::step_tile(map,&tile)};
            for (i,p) in chunk.iter_mut().enumerate() {
                if tile.active&(1<<i)!=0 {
                    let p=p.as_mut().unwrap();
                    (p.x,p.y)=result[i];
                }
            }
        }else{
            for (i,p) in chunk.iter_mut().enumerate() {
                if tile.active&(1<<i)!=0 {
                    let p=p.as_mut().unwrap();
                    // Sparse SIMD fallback has no per-slot clearance storage.
                    // Never issue/reuse a horizon through a shared scratch word.
                    (p.x,p.y)=crate::movement::step(map,p.x,p.y,p.dir.0,p.dir.1,p.layer);
                }
            }
        }
    }
}

// Persistent motion tiles are a derived cache of the authoritative rows.
// Only moving lanes are populated. Commands refresh those lanes immediately;
// simulation writes their results to both the cache and the authoritative row
// before any other subsystem runs. Stationary/vacant rows are never gathered.
#[derive(Default)]
struct MotionTiles {
    tiles:Vec<crate::movement::MoveTile>,
}
impl MotionTiles {
    fn ensure(&mut self,slot:usize) {
        let index=slot/crate::movement::MOVE_LANES;
        if index>=self.tiles.len(){self.tiles.resize_with(index+1,Default::default);}
    }
    fn clear(&mut self,slot:usize) {
        let index=slot/crate::movement::MOVE_LANES;
        if let Some(t)=self.tiles.get_mut(index) {
            t.active&=!(1<<(slot%crate::movement::MOVE_LANES));
        }
    }
    fn sync(&mut self,slot:usize,p:&Player) {
        self.ensure(slot);
        if p.dir==(0.,0.){self.clear(slot);return;}
        let index=slot/crate::movement::MOVE_LANES;
        self.tiles[index].set(slot%crate::movement::MOVE_LANES,p.x,p.y,p.dir.0,p.dir.1,p.layer);
    }
    fn simulate(&mut self,players:&mut[Option<Player>],map:&TerrainMap,parallel:bool) {
        use crate::movement::MOVE_LANES;
        debug_assert_eq!(self.tiles.len(),players.len().div_ceil(MOVE_LANES));
        if parallel {
            self.tiles.par_iter_mut().zip(players.par_chunks_mut(MOVE_LANES))
                .with_min_len(32).for_each(|(tile,rows)|step_cached_tile(tile,rows,map));
        }else{
            for (tile,rows) in self.tiles.iter_mut().zip(players.chunks_mut(MOVE_LANES)) {
                step_cached_tile(tile,rows,map);
            }
        }
    }
}

#[inline]
fn step_cached_tile(tile:&mut crate::movement::MoveTile,rows:&mut[Option<Player>],map:&TerrainMap) {
    if tile.active==0{return;}
    let mut bits=tile.active;
    // Each tile has complete initialized 8-lane storage, even at the
    // end of the slot array. Only active lanes scatter to real slots.
    let result=if bits.count_ones()>=4 {
        // SAFETY: selected only after AVX2 detection with specialized
        // movement and developer overrides disabled.
        Some(unsafe {crate::movement::step_tile(map,tile)})
    }else{None};
    while bits!=0 {
        let i=bits.trailing_zeros() as usize;bits&=bits-1;
        let p=rows[i].as_mut().expect("live persistent motion lane");
        debug_assert_eq!((p.x.to_bits(),p.y.to_bits()),(tile.x[i].to_bits(),tile.y[i].to_bits()));
        debug_assert_eq!((p.dir.0.to_bits(),p.dir.1.to_bits()),(tile.dx[i].to_bits(),tile.dy[i].to_bits()));
        debug_assert_eq!(p.layer,tile.layer[i]);
        let (x,y)=match &result {
            Some(r)=>r[i],
            None=>crate::movement::step(map,tile.x[i],tile.y[i],tile.dx[i],tile.dy[i],tile.layer[i]),
        };
        tile.x[i]=x;tile.y[i]=y;p.x=x;p.y=y;
    }
}

// Alternative partitioning for the same authoritative viewer array.
// Weighted splits preserve contiguous ownership and require no unsafe
// aliasing, job queue locks or per-viewer task allocation.
#[derive(Clone,Copy,Debug)]
enum FanoutMode { Rayon, Fine, Weighted, Spatial, Affine, AffineBalanced, SpatialOwned, PortPhase }
impl Default for FanoutMode {
    fn default()->Self {
        match std::env::var("TIDE_FANOUT").as_deref().unwrap_or("rayon") {
            "rayon"=>Self::Rayon,"fine"=>Self::Fine,"weighted"=>Self::Weighted,"spatial"=>Self::Spatial,
            "affine"=>Self::Affine,"affine-balanced"=>Self::AffineBalanced,
            "spatial-owned"=>Self::SpatialOwned,"port-phase"=>Self::PortPhase,
            value=>panic!("unknown TIDE_FANOUT={value}; use rayon, fine, weighted, spatial, affine, affine-balanced, spatial-owned or port-phase"),
        }
    }
}
#[inline]
fn add_totals(a:(u64,usize),b:(u64,usize))->(u64,usize) {(a.0+b.0,a.1+b.1)}

fn weighted_fanout<F>(views:&mut [View],prefix:&[u64],base:usize,target:u64,process:&F)->(u64,usize)
where F:Fn(usize,&mut View)->(u64,usize)+Sync {
    debug_assert_eq!(prefix.len(),views.len()+1);
    let weight=prefix[views.len()]-prefix[0];
    if views.len()<=1 || weight<=target {
        return views.iter_mut().enumerate().map(|(i,v)|process(base+i,v))
            .fold((0,0),add_totals);
    }
    let middle=prefix[0]+weight/2;
    let split=prefix.partition_point(|&w|w<middle).clamp(1,views.len()-1);
    // Isolate a very expensive viewer rather than letting a one-sided
    // split recurse over a long tail of cheap slots.
    let (left,right)=views.split_at_mut(split);
    let (a,b)=rayon::join(
        ||weighted_fanout(left,&prefix[..=split],base,target,process),
        ||weighted_fanout(right,&prefix[split..],base+split,target,process),
    );
    add_totals(a,b)
}

// Sort disjoint mutable viewer references, not the authoritative rows.
// Morton order groups adjacent spatial cells (even across subject phases)
// into nearby Rayon tasks. Each live viewer has exactly one reference;
// no raw-pointer permutation, mutex or per-viewer allocation.
fn spatial_fanout<F>(players:&[Option<Player>],views:&mut[View],process:&F)->(u64,usize)
where F:Fn(usize,&mut View)->(u64,usize)+Sync {
    debug_assert_eq!(players.len(),views.len());
    let mut order:Vec<_>=views.iter_mut().zip(players).enumerate().filter_map(|(slot,(v,p))|{
        let p=p.as_ref()?;
        Some((crate::view::spatial_order(p.x,p.y),slot,v))
    }).collect();
    order.par_sort_unstable_by_key(|(key,slot,_)|(*key,*slot));
    order.into_par_iter().with_min_len(8).map(|(_,slot,v)|process(slot,v)).reduce(||(0,0),add_totals)
}

// Persistent tile ownership uses the existing Rayon threads (and their
// already configured CPU affinity and UDP TX thread-local state).
// Fixed-size tiles do not move when the authoritative slot array grows.
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
enum AffineJobs{Borrowed,Indexed}
impl AffineJobs{
    fn configured()->Self{
        match std::env::var("TIDE_FAN_AFFINE_JOBS").as_deref().unwrap_or("borrowed"){
            "borrowed"=>Self::Borrowed,"indexed"=>Self::Indexed,
            v=>panic!("unknown TIDE_FAN_AFFINE_JOBS={v}; use borrowed or indexed"),
        }
    }
}

struct AffinePlan {
    tile:usize,
    jobs:AffineJobs,
    workers:usize,
    owners:Vec<usize>,
    weights:Vec<(u64,usize)>,
    loads:Vec<u64>,
    proposed:Vec<usize>,
}
impl Default for AffinePlan {
    fn default()->Self {
        let tile=std::env::var("TIDE_FAN_TILE").ok().map(|v|v.parse::<usize>()
            .expect("TIDE_FAN_TILE integer")).unwrap_or(64);
        assert!(matches!(tile,16|32|64|128|256),"TIDE_FAN_TILE must be 16,32,64,128 or 256");
        Self::with_jobs(tile,AffineJobs::configured())
    }
}
impl AffinePlan {
    #[cfg(test)]
    fn new(tile:usize)->Self{Self::with_jobs(tile,AffineJobs::Borrowed)}
    fn with_jobs(tile:usize,jobs:AffineJobs)->Self {
        assert!(tile!=0);
        Self{tile,jobs,workers:0,owners:Vec::new(),weights:Vec::new(),loads:Vec::new(),proposed:Vec::new()}
    }
    fn prepare(&mut self,n:usize,workers:usize) {
        assert!(workers>0);
        if self.workers!=workers {self.owners.clear();self.workers=workers;}
        let count=n.div_ceil(self.tile);
        self.owners.truncate(count);
        self.owners.extend((self.owners.len()..count).map(|tile|tile%workers));
    }
    fn rebalance(&mut self,mut weight:impl FnMut(usize)->u64)->bool {
        let workers=self.workers;
        if workers<2||self.owners.len()<2{return false;}
        self.loads.resize(workers,0);self.loads.fill(0);
        self.weights.clear();
        for (i,&owner) in self.owners.iter().enumerate() {
            let cost=weight(i);
            self.weights.push((cost,i));
            self.loads[owner]=self.loads[owner].saturating_add(cost);
        }
        let old=self.loads.iter().copied().max().unwrap_or(0);
        let total=self.loads.iter().copied().fold(0u64,u64::saturating_add);
        let ideal=total.div_ceil(workers as u64);
        // Avoid unnecessary migration of cache-hot viewers. Consider a
        // reassignment only when the estimated maximum is >125% of ideal.
        if old<=ideal.saturating_add(ideal/4){return false;}
        self.weights.sort_unstable_by(|a,b|b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
        self.proposed.resize(self.owners.len(),0);
        self.loads.fill(0);
        for &(cost,tile) in &self.weights {
            let previous=self.owners[tile];
            let mut best=previous;
            for i in 0..workers {
                if self.loads[i]<self.loads[best]{best=i;}
            }
            self.proposed[tile]=best;
            self.loads[best]=self.loads[best].saturating_add(cost);
        }
        let new=self.loads.iter().copied().max().unwrap_or(0);
        // Require at least 12.5% predicted improvement (rounded down).
        // Estimates are not promises of actual wall-clock improvement.
        if new<old&&old-new>=old.div_ceil(8) {
            std::mem::swap(&mut self.owners,&mut self.proposed);true
        }else{false}
    }
}
// The indexed path avoids constructing worker-local vectors of mutable
// slice borrows each tick. Each Rayon broadcast index occurs exactly
// once and the immutable owner directory assigns each tile to exactly
// one index. Keep the exclusive input borrow live across the broadcast.
// The wrapper exposes no safe method returning mutable references.
struct AffineTiles<'a>{
    ptr:*mut View,
    len:usize,
    prefetch:Option<&'a [Option<PlayerCold>]>,
    _borrow:std::marker::PhantomData<&'a mut [View]>,
}
// SAFETY: all accesses, including lookahead, stay inside the caller's
// disjoint, exclusively assigned tiles. The peer directory is immutable.
// View: Send is statically required by construction.
unsafe impl Sync for AffineTiles<'_>{}
impl<'a> AffineTiles<'a>{
    fn new(views:&'a mut [View])->Self{
        fn require_send<T:Send>(){}
        require_send::<View>();
        Self{ptr:views.as_mut_ptr(),len:views.len(),prefetch:None,_borrow:std::marker::PhantomData}
    }
    fn scheduled(views:&'a mut [View],prefetch:Option<&'a [Option<PlayerCold>]>)->Self{
        Self{prefetch,..Self::new(views)}
    }
    // SAFETY: jobs is the already claimed, still exclusive part of one
    // worker's schedule. No visit() borrow may overlap this call. A second
    // worker can claim the very next range, even on the same socket.
    #[inline(always)]
    unsafe fn warm<T>(&self,jobs:&[T],i:usize,slot:impl Fn(&T)->usize){
        #[cfg(target_arch="x86_64")]
        if let Some(cold)=self.prefetch{
            if let Some(job)=jobs.get(i+4){
                let s=slot(job);
                assert!(s<self.len);
                unsafe{(&*self.ptr.add(s)).prefetch_fields();}
                if let Some(peer)=cold.get(s){crate::view::prefetch_ref(peer);}
            }
            if let Some(job)=jobs.get(i+2){
                let s=slot(job);
                assert!(s<self.len);
                unsafe{(&*self.ptr.add(s)).prefetch_buffers();}
                if let Some(Some(p))=cold.get(s){
                    if let Peer::Udp(session)=&p.shared{crate::view::prefetch_ref(session.as_ref());}
                }
            }
        }
        #[cfg(not(target_arch="x86_64"))]
        let _=(jobs,i,slot);
    }
    // SAFETY requirement: this tile is owned by the invoking broadcast
    // worker, no other thread accesses its indices, and no tile borrow
    // survives this call. The bounds check precedes raw pointer access.
    unsafe fn visit<F>(&self,base:usize,tile:usize,process:&F)->(u64,usize)
    where F:Fn(usize,&mut View)->(u64,usize)+Sync{
        assert!(base<self.len);
        let len=(self.len-base).min(tile);
        let chunk=unsafe{std::slice::from_raw_parts_mut(self.ptr.add(base),len)};
        let mut totals=(0,0);
        for (i,view) in chunk.iter_mut().enumerate(){
            totals=add_totals(totals,process(base+i,view));
        }
        totals
    }
    // SAFETY: the caller just completed visit() for this slot and retains
    // its exclusive worker ownership through the publication barrier.
    unsafe fn port_cost(&self,slot:usize,phase:usize)->u64{
        assert!(slot<self.len);
        unsafe{(&*self.ptr.add(slot)).port_work_contributions()[phase]}
    }
    unsafe fn take_port_work_delta(&self,slot:usize)->i64{
        assert!(slot<self.len);
        unsafe{(&mut *self.ptr.add(slot)).take_port_work_delta()}
    }
}

fn affine_fanout_indexed<F,G>(views:&mut[View],plan:&AffinePlan,process:&F,finish:&G)->(u64,usize)
where F:Fn(usize,&mut View)->(u64,usize)+Sync,G:Fn()+Sync{
    assert_eq!(plan.workers,rayon::current_num_threads());
    assert_eq!(plan.owners.len(),views.len().div_ceil(plan.tile));
    debug_assert!(plan.owners.iter().all(|&owner|owner<plan.workers));
    let tiles=AffineTiles::new(views);
    // Synchronous join; no references to the source can escape.
    // Scanning the owner directory costs W*T cheap integer comparisons
    // instead of allocating and locking W job vectors. No duplicated
    // tile-index schedule can go stale after churn or rebalance.
    rayon::broadcast(|ctx|{
        let mut totals=(0,0);
        for (tile,&owner) in plan.owners.iter().enumerate(){
            if owner!=ctx.index(){continue;}
            // SAFETY: unique ctx.index for this broadcast, unique tile
            // index in enumerate, disjoint tile*size ranges. The
            // source slice stays exclusively borrowed until join.
            totals=add_totals(totals,unsafe{tiles.visit(tile*plan.tile,plan.tile,process)});
        }
        finish();
        totals
    }).into_iter().fold((0,0),add_totals)
}

fn affine_fanout<F,G>(views:&mut[View],plan:&AffinePlan,process:&F,finish:&G)->(u64,usize)
where F:Fn(usize,&mut View)->(u64,usize)+Sync,G:Fn()+Sync {
    if plan.jobs==AffineJobs::Indexed{return affine_fanout_indexed(views,plan,process,finish);}
    debug_assert_eq!(plan.workers,rayon::current_num_threads());
    debug_assert_eq!(plan.owners.len(),views.len().div_ceil(plan.tile));
    // These borrows are disjoint by construction. The per-worker queue
    // is a scoped allocation, not a shared per-viewer scheduler. One
    // lock acquisition per worker takes its whole job list. The actual
    // worker index from broadcast (not a stealable Rayon job index)
    // determines ownership. Nothing escapes the synchronous broadcast.
    let mut jobs:Vec<std::sync::Mutex<Vec<(usize,&mut[View])>>>=(0..plan.workers)
        .map(|_|std::sync::Mutex::new(Vec::new())).collect();
    for (tile,chunk) in views.chunks_mut(plan.tile).enumerate() {
        jobs[plan.owners[tile]].get_mut().unwrap().push((tile*plan.tile,chunk));
    }
    rayon::broadcast(|ctx|{
        let local=std::mem::take(&mut *jobs[ctx.index()].lock().unwrap());
        let mut totals=(0,0);
        for (base,chunk) in local {
            for (i,view) in chunk.iter_mut().enumerate() {
                totals=add_totals(totals,process(base+i,view));
            }
        }
        // Flush this worker's own TLS now, even when it had no viewers.
        finish();
        totals
    }).into_iter().fold((0,0),add_totals)
}

// Simulation-owned full identity directories. The UDP cookie is never
// used as an authoritative slot index. All representations are exact.
#[derive(Clone,Copy,Debug)]
enum WorldIndexMode { Hash, Paged, Flat }
impl WorldIndexMode {
    fn configured()->Self {
        match std::env::var("TIDE_WORLD_INDEX").as_deref().unwrap_or("hash") {
            "hash"=>Self::Hash,"paged"=>Self::Paged,"flat"=>Self::Flat,
            value=>panic!("unknown TIDE_WORLD_INDEX={value}; use hash, paged or flat"),
        }
    }
}
const SLOT_ABSENT:u32=u32::MAX;
const PAGE_SHIFT:u32=8;
const PAGE_SIZE:usize=1<<PAGE_SHIFT;
const PAGE_DIRECTORY:usize=1024;
const FLAT_SLOTS:usize=65536;
struct SlotPage {
    tag:u32,
    used:u16,
    slots:[u32;PAGE_SIZE],
}
impl SlotPage {
    fn new(tag:u32)->Self {Self{tag,used:0,slots:[SLOT_ABSENT;PAGE_SIZE]}}
}
struct PagedSlots {
    pages:Box<[Option<Box<SlotPage>>]>,
    overflow:HashMap<u32,usize>,
    len:usize,
}
impl PagedSlots {
    fn new()->Self {
        Self{pages:(0..PAGE_DIRECTORY).map(|_|None).collect::<Vec<_>>().into_boxed_slice(),
            overflow:HashMap::new(),len:0}
    }
    #[inline]
    fn address(key:u32)->(u32,usize,usize) {
        let tag=key>>PAGE_SHIFT;
        (tag,tag as usize&(PAGE_DIRECTORY-1),key as usize&(PAGE_SIZE-1))
    }
    #[inline]
    fn get(&self,key:u32)->Option<usize> {
        let (tag,index,slot)=Self::address(key);
        if let Some(page)=&self.pages[index] {
            if page.tag==tag {
                let value=page.slots[slot];
                if value!=SLOT_ABSENT{return Some(value as usize);}
            }
        }
        self.overflow.get(&key).copied()
    }
    fn insert(&mut self,key:u32,value:usize)->Option<usize> {
        // A previously overflowing key may now have an available page.
        // Remove the old representation before choosing the new one.
        let old=self.remove(key);
        let (tag,index,slot)=Self::address(key);
        if value<SLOT_ABSENT as usize &&
            self.pages[index].as_ref().map_or(true,|page|page.tag==tag) {
            let page=self.pages[index].get_or_insert_with(||Box::new(SlotPage::new(tag)));
            debug_assert_eq!(page.slots[slot],SLOT_ABSENT);
            page.slots[slot]=value as u32;page.used+=1;
        }else{self.overflow.insert(key,value);}
        self.len+=1;old
    }
    fn remove(&mut self,key:u32)->Option<usize> {
        let (tag,index,slot)=Self::address(key);
        if let Some(page)=&mut self.pages[index] {
            if page.tag==tag&&page.slots[slot]!=SLOT_ABSENT {
                let old=std::mem::replace(&mut page.slots[slot],SLOT_ABSENT);
                page.used-=1;
                if page.used==0{self.pages[index]=None;}
                self.len-=1;return Some(old as usize);
            }
        }
        let old=self.overflow.remove(&key);
        if old.is_some(){self.len-=1;}
        old
    }
}
// Full key tag in the high half; slot+1 in the low half. Zero is empty,
// even for identity zero. Collisions never overwrite an existing key.
struct FlatSlots {
    entries:Box<[u64]>,
    overflow:HashMap<u32,usize>,
    len:usize,
}
impl FlatSlots {
    fn new()->Self {
        Self{entries:vec![0;FLAT_SLOTS].into_boxed_slice(),overflow:HashMap::new(),len:0}
    }
    #[inline]
    fn index(key:u32)->usize {key as usize&(FLAT_SLOTS-1)}
    #[inline]
    fn get(&self,key:u32)->Option<usize> {
        let entry=self.entries[Self::index(key)];
        let low=entry as u32;
        if low!=0&&(entry>>32) as u32==key{Some((low-1) as usize)}
        else{self.overflow.get(&key).copied()}
    }
    fn insert(&mut self,key:u32,value:usize)->Option<usize> {
        let old=self.remove(key);
        let index=Self::index(key);
        if value<SLOT_ABSENT as usize&&self.entries[index]==0 {
            self.entries[index]=(u64::from(key)<<32)|(value as u64+1);
        }else{self.overflow.insert(key,value);}
        self.len+=1;old
    }
    fn remove(&mut self,key:u32)->Option<usize> {
        let index=Self::index(key);
        let entry=self.entries[index];
        let low=entry as u32;
        if low!=0&&(entry>>32) as u32==key {
            self.entries[index]=0;self.len-=1;Some((low-1) as usize)
        }else{
            let old=self.overflow.remove(&key);
            if old.is_some(){self.len-=1;}
            old
        }
    }
}
enum SlotIndex {
    Hash(HashMap<u32,usize>),
    Paged(PagedSlots),
    Flat(FlatSlots),
}
impl SlotIndex {
    fn new(mode:WorldIndexMode)->Self {
        match mode {
            WorldIndexMode::Hash=>Self::Hash(HashMap::new()),
            WorldIndexMode::Paged=>Self::Paged(PagedSlots::new()),
            WorldIndexMode::Flat=>Self::Flat(FlatSlots::new()),
        }
    }
    #[inline]
    fn get(&self,key:&u32)->Option<usize> {
        match self{Self::Hash(m)=>m.get(key).copied(),Self::Paged(m)=>m.get(*key),Self::Flat(m)=>m.get(*key)}
    }
    fn insert(&mut self,key:u32,value:usize)->Option<usize> {
        match self{Self::Hash(m)=>m.insert(key,value),Self::Paged(m)=>m.insert(key,value),Self::Flat(m)=>m.insert(key,value)}
    }
    fn remove(&mut self,key:&u32)->Option<usize> {
        match self{Self::Hash(m)=>m.remove(key),Self::Paged(m)=>m.remove(*key),Self::Flat(m)=>m.remove(*key)}
    }
    fn len(&self)->usize {
        match self{Self::Hash(m)=>m.len(),Self::Paged(m)=>m.len,Self::Flat(m)=>m.len}
    }
}

// Rebuild the sorted active-slot list only when a join/close changes
// occupancy. On steady ticks the list is already available; on churn
// enumerate one bitmap word per 64 slots instead of reading cold holes.
#[derive(Default)]
struct LiveSlots {
    words:Vec<u64>,
    slots:Vec<usize>,
    dirty:bool,
}
impl LiveSlots {
    fn configured()->Option<Self> {
        match std::env::var("TIDE_GRID_LIVE").as_deref().unwrap_or("off") {
            "off"=>None,"on"=>Some(Self::default()),
            value=>panic!("unknown TIDE_GRID_LIVE={value}; use off or on"),
        }
    }
    fn set(&mut self,slot:usize,on:bool) {
        let word=slot/64;let bit=1u64<<(slot%64);
        if word>=self.words.len() {
            if !on{return;}
            self.words.resize(word+1,0);
        }
        let old=self.words[word];
        let new=if on{old|bit}else{old&!bit};
        if old==new{return;}
        self.words[word]=new;self.dirty=true;
        if !on&&word+1==self.words.len() {
            while self.words.last()==Some(&0){self.words.pop();}
        }
    }
    fn sorted(&mut self)->&[usize] {
        if self.dirty {
            self.slots.clear();
            for (word,&bits) in self.words.iter().enumerate() {
                let mut remaining=bits;
                while remaining!=0 {
                    self.slots.push(word*64+remaining.trailing_zeros() as usize);
                    remaining&=remaining-1;
                }
            }
            self.dirty=false;
        }
        &self.slots
    }
}

// Pending TCP/UDP application handshakes are authoritative in this
// map. Optionally maintain one ordered opening timestamp per pending
// conn. Success, close and replacement remove the same entry, not a
// stale heap record. The original once-per-20-ticks cadence remains.
struct PendingHandshakes{
    entries:HashMap<u32,(Peer,u32)>,
    opened:Option<std::collections::BTreeSet<(u32,u32)>>,
    last_sweep:Option<u32>,
}
impl PendingHandshakes{
    fn configured()->Self{
        let indexed=match std::env::var("TIDE_PENDING_EXPIRY").as_deref().unwrap_or("scan"){
            "scan"=>false,"indexed"=>true,
            v=>panic!("unknown TIDE_PENDING_EXPIRY={v}; use scan or indexed"),
        };
        Self::new(indexed)
    }
    fn new(indexed:bool)->Self{
        Self{entries:HashMap::new(),opened:indexed.then(std::collections::BTreeSet::new),last_sweep:None}
    }
    fn insert(&mut self,conn:u32,peer:Peer,tick:u32){
        let old=self.entries.insert(conn,(peer,tick));
        if let Some(opened)=self.opened.as_mut(){
            if let Some((_,at))=old{assert!(opened.remove(&(at,conn)));}
            assert!(opened.insert((tick,conn)));
        }
    }
    fn remove(&mut self,conn:&u32)->Option<(Peer,u32)>{
        let entry=self.entries.remove(conn)?;
        if let Some(opened)=self.opened.as_mut(){assert!(opened.remove(&(entry.1,*conn)));}
        Some(entry)
    }
    fn expire(&mut self,tick:u32){
        // The ordered index uses the ordinary monotonically increasing
        // tick domain. At the u32 wrap, switch to the wrapping reference
        // predicate permanently (never misorder a live opening).
        if self.last_sweep.is_some_and(|last|tick<last){self.opened=None;}
        self.last_sweep=Some(tick);
        if let Some(opened)=self.opened.as_mut(){
            if let Some(cutoff)=tick.checked_sub(100){
                while let Some(&(at,conn))=opened.first(){
                    if at>cutoff{break;}
                    opened.pop_first();
                    let (peer,actual)=self.entries.remove(&conn).expect("pending deadline");
                    debug_assert_eq!(actual,at);
                    peer.kill();
                }
            }
        }else{
            self.entries.retain(|_,(peer,at)|{
                if tick.wrapping_sub(*at)<100{return true;}
                peer.kill();false
            });
        }
    }
}

// One simulation-owned FIFO. A blocked row fences only subsequent rows
// for the same live generation. Payload and deque replacement are bounded.
const DELAY_LIMIT:usize=64<<20;
const INPUT_LIMIT:usize=48<<20;
enum Delayed{
    Input(CMsg),
    Core([u8;17],usize),
    Frame(Vec<u8>),
    Flags(u8,bool,bool,bool),
}
impl Delayed{
    fn heap(&self)->usize{
        match self{
            Self::Frame(v)|Self::Input(CMsg::Game(v))=>v.capacity(),
            Self::Input(CMsg::Hello{name})=>name.capacity(),
            _=>0,
        }
    }
}
struct PendingRow{slot:usize,id:u32,conn:u32,tick:u32,item:Delayed}
#[derive(Default)]
struct PendingWork{
    rows:std::collections::VecDeque<PendingRow>,
    refused:u64,
    heap:usize,
}
impl PendingWork{
    fn reserve(&mut self,count:usize,heap:usize,limit:usize)->bool{
        let stride=std::mem::size_of::<PendingRow>();
        let old=self.rows.capacity();
        let needed=self.rows.len()+count;
        let bytes=self.heap.saturating_add(heap);
        if needed<=old{return bytes.saturating_add(old*stride)<=limit}
        // Account for old and replacement simultaneously. Do not allow a
        // new request to spend the capacity reserved for completion rows.
        let target=needed.max((old*2).min(old+4096)).max(64);
        if bytes.saturating_add((old+target)*stride)>limit{return false}
        self.rows.try_reserve_exact(target-self.rows.len()).is_ok()
    }
    fn push(&mut self,view:&mut View,row:PendingRow){
        debug_assert!(self.rows.len()<self.rows.capacity());
        let cost=row.item.heap();
        self.heap+=cost;
        view.held_bytes+=cost+std::mem::size_of::<PendingRow>();
        self.rows.push_back(row);
        debug_assert!(self.heap+self.rows.capacity()*std::mem::size_of::<PendingRow>()<=DELAY_LIMIT);
    }
}
fn use_response(p:&Player,c:&mut PlayerCold,rng:&mut SplitMix64,tick:u32,seq:u32)->([u8;17],usize){
    let mut bytes=[0;17];
    if c.last_use.is_some_and(|last|tick.wrapping_sub(last)<core().use_.cooldown_ticks){
        bytes[..5].copy_from_slice(&[3,0,S_REJECT,C_USE,15]);
        return (bytes,5)
    }
    c.last_use=Some(tick);
    let idx=core().roll(rng.f64());
    // The core roll and reward are location independent. Only an idle
    // angler at fishing water can also bring that haul to the bait box.
    c.trap_grade=(p.role==0 && !p.ferry && p.place().trap_spot()).then_some(idx as u8);
    c.use_total+=core().use_.outcomes[idx].reward;
    bytes[0]=15;bytes[2]=S_RESULT;
    bytes[3..7].copy_from_slice(&seq.to_le_bytes());
    bytes[7..9].copy_from_slice(&(idx as u16).to_le_bytes());
    bytes[9..].copy_from_slice(&c.use_total.to_le_bytes());
    (bytes,17)
}

pub struct World {
    tick: u32,
    rng: SplitMix64,
    map: TerrainMap,
    movement:crate::movement::Movement,
    axis_table:crate::movement::AxisTable,
    terrain_cache:Vec<u32>,
    sim_iteration: SimIteration,
    simd_movement:bool,
    motion_tiles:MotionTiles,
    movers: Movers,
    live_slots:Option<LiveSlots>,
    spatial_index:Option<SpatialIndex>,
    fanout_mode: FanoutMode,
    fan_prefetch:bool,
    fanout_prefix: Vec<u64>,
    affine_plan:AffinePlan,
    spatial_workers:SpatialWorkers,
    port_phase:PortPhase,
    adaptive_port:bool,
    big: HotspotPath,
    grid: Grid,
    fish: Worker,
    fish_event_move:bool,
    delayed:PendingWork,
    chat_ingress:crate::chat::Ingress,
    players: Vec<Option<Player>>,
    cold:Vec<Option<PlayerCold>>,
    views: Vec<View>,
    free: Vec<usize>,
    survey_phases:SurveyPhaseLoads,
    meter:fanout_metrics::Meter,
    current:current::Current,
    next_id: u32,
    pending: PendingHandshakes,
    conn: SlotIndex,
    ids: SlotIndex,
    broadcast: Vec<u8>,
}
// The reply frame is already encoded and ordered. Move its allocation
// only into an empty event stream; never overwrite prior reliable events.
// Return the empty old view allocation through the existing reply pool.
#[inline]
fn append_fish_frame(dst:&mut Vec<u8>,src:&mut Vec<u8>,move_owner:bool){
    if move_owner&&dst.is_empty()&&src.len()>=128&&src.capacity()<=src.len().saturating_mul(2){
        std::mem::swap(dst,src);
    }else{
        dst.extend_from_slice(src);
    }
}

fn hotspot(out: &mut Vec<u8>, tick: u32, path: &HotspotPath) {
    let i = begin(out, S_HOTSPOT);
    out.u32(tick)
        .f32(path.x as f32)
        .f32(path.y as f32)
        .f32(core().hotspot.radius as f32);
    end(out, i);
}
fn reject(out: &mut Vec<u8>, op: u8, reason: u8) {
    let i = begin(out, S_REJECT);
    out.u8(op).u8(reason);
    end(out, i);
}
impl World {
    pub fn new(seed: u64, map: TerrainMap) -> Self {
        let big = HotspotPath::new(seed, &map);
        let grid = Grid::default();
        let (aoi, sort, lookup, membership) = grid.configuration();
        eprintln!("aoi_history={}",grid.survey_name());
        eprintln!("visibility aoi={aoi} grid_sort={sort} grid_lookup={lookup} membership={membership} cell_bounds={} grid_record={} info_cache={} mem_storage={} prefetch={} snapshot_parallel_threshold={} shared_aoi_threshold={} group_aoi_threshold={} tile_aoi_threshold={} tile_bulk={} tile_symmetric={} tile_state_order={} tile_representatives={} tile_subgroup={} aoi_batch={} incremental={} dirty_rows={} word_run_layout={}",grid.cell_bounds_name(),grid.record_name(),grid.info_cache_name(),grid.storage_name(),grid.prefetch_distance(),grid.parallel_threshold(),grid.shared_threshold(),grid.group_threshold(),grid.tile_threshold(),grid.tile_bulk_name(),grid.tile_sym_name(),grid.tile_state_order_name(),grid.tile_representatives_name(),grid.tile_subgroup_name(),grid.aoi_batch_size(),grid.incremental_name(),grid.dirty_rows_name(),grid.word_run_layout_name());
        let movement=crate::movement::configured();
        let axis_table=crate::movement::AxisTable::for_map(&map,movement);
        let sim_iteration=SimIteration::default();
        let spatial_index=SpatialIndex::configured(!cfg!(feature="devtools")&&!sim_iteration.simd()&&!sim_iteration.parallel());
        eprintln!("spatial_events={}",spatial_index.as_ref().map_or("off",SpatialIndex::name));
        #[cfg(feature="devtools")]
        let persistent_allowed=!crate::dev::enabled();
        #[cfg(not(feature="devtools"))]
        let persistent_allowed=true;
        let simd_movement=sim_iteration.simd()&&matches!(movement,crate::movement::Movement::Specialized)
            &&crate::movement::avx2_available()&&(!sim_iteration.persistent()||persistent_allowed);
        if sim_iteration.simd()&&!simd_movement {eprintln!("SIMD movement unavailable, incompatible movement mode, or persistent dev overrides; using scalar traversal");}
        let fanout_mode=FanoutMode::default();
        let fan_prefetch=cfg!(target_arch="x86_64")&&std::env::var("TIDE_FAN_PREFETCH").as_deref()==Ok("on");
        let affine_plan=AffinePlan::default();
        let spatial_workers=SpatialWorkers::default();
        let adaptive_port=match std::env::var("TIDE_FAN_PORT_ADAPTIVE").as_deref().unwrap_or("off"){
            "off"=>false,"on"=>true,
            v=>panic!("unknown TIDE_FAN_PORT_ADAPTIVE={v}; use off or on"),
        }&&matches!(fanout_mode,FanoutMode::SpatialOwned);
        let fish_event_move=match std::env::var("TIDE_FISH_EVENT_MOVE").as_deref().unwrap_or("off"){
            "off"=>false,"on"=>true,
            v=>panic!("unknown TIDE_FISH_EVENT_MOVE={v}; use off or on"),
        };
        eprintln!("affine jobs={:?} spatial_rebalance={} adaptive_port={} fish_event_move={}",affine_plan.jobs,spatial_workers.interval(),adaptive_port,fish_event_move);
        let world_index=WorldIndexMode::configured();
        eprintln!("world identity index={world_index:?}");
        eprintln!("simulation iteration={sim_iteration:?} fanout={fanout_mode:?} hot_slot_bytes={} cold_slot_bytes={}",std::mem::size_of::<Option<Player>>(),std::mem::size_of::<Option<PlayerCold>>());
        eprintln!("movement={} tile_preparation={} tile_horizon={} view_reuse={} wire_reuse={}",movement.name(),grid.tile_preparation_name(),grid.tile_horizon_name(),grid.view_reuse_name(),grid.wire_reuse_name());
        Self {
            tick: 0,
            rng: SplitMix64(
                seed ^ SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos() as u64,
            ),
            current:current::Current::new(seed,&map),
            map,
            movement,
            axis_table,
            terrain_cache:Vec::new(),
            sim_iteration,
            simd_movement,
            motion_tiles:MotionTiles::default(),
            movers:Movers::default(),
            live_slots:LiveSlots::configured(),
            spatial_index,
            fanout_mode,fan_prefetch,
            fanout_prefix:Vec::new(),
            affine_plan,
            spatial_workers,
            port_phase:PortPhase::default(),
            adaptive_port,
            big,
            grid,
            fish: Worker::new(
                seed ^ SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos() as u64,
            ),
            fish_event_move,
            delayed:PendingWork::default(),
            chat_ingress:Default::default(),
            players: vec![],
            cold:vec![],
            views: vec![],
            free: vec![],
            survey_phases:SurveyPhaseLoads::default(),
            meter:Default::default(),

            next_id: 1,
            pending: PendingHandshakes::configured(),
            conn: SlotIndex::new(world_index),
            ids: SlotIndex::new(world_index),
            broadcast: Vec::with_capacity(19),
        }
    }
    fn join(&mut self, conn: u32, peer: Peer, raw: String) {
        // A wrapped cursor must never assign zero or an ID still in use.
        let mut id = self.next_id.max(1);
        let first = id;
        while self.ids.get(&id).is_some()||self.grid.survey_id_retired(id,self.tick) {
            id = id.wrapping_add(1).max(1);
            if id == first { peer.kill(); return; }
        }
        self.next_id = id.wrapping_add(1).max(1);
        let mut name: String = raw
            .trim()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || " _-.".contains(*c))
            .collect();
        if name.is_empty() || name.len() > 16 {
            name = format!("Angler{id}")
        }
        let (x,y)=self.spawn_location();
        let slot = self.free.pop().unwrap_or_else(|| {
            self.players.push(None);
            self.cold.push(None);
            self.terrain_cache.push(crate::movement::NO_CELL);
            self.views.push(View::default());
            self.players.len() - 1
        });
        if matches!(&peer,Peer::Udp(_)){
            let v=&mut self.views[slot];
            if !v.quiet_tx.begin_raw(&mut v.events){
                // Admission failed before publishing a player or WELCOME.
                self.views[slot]=View::default();
                self.free.push(slot);
                peer.kill();
                return
            }
        }
        let survey_port=match &peer{Peer::Udp(session)=>session.sock,_=>16};
        let far=self.current.neighbors(x,y).1;
        let survey_phase=self.survey_phases.assign(slot,survey_port,13*far);
        self.views[slot].set_survey_phase(survey_phase);
        self.conn.insert(conn, slot);
        self.ids.insert(id, slot);
        if let Some(live)=self.live_slots.as_mut(){live.set(slot,true);}
        self.views[slot].quiet_tx.control_emitted();
        let out = &mut self.views[slot].events;
        let i = begin(out, S_WELCOME);
        out.u32(id).u32(self.tick).f32(x).f32(y).str(&name);
        end(out, i);
        hotspot(out, self.tick, &self.big);
        debug_assert!(self.players[slot].is_none()&&self.cold[slot].is_none());
        self.terrain_cache[slot]=crate::movement::NO_CELL;
        if self.simd_movement&&self.sim_iteration.persistent() {
            self.motion_tiles.ensure(slot);self.motion_tiles.clear(slot);
        }
        if matches!(self.fanout_mode,FanoutMode::PortPhase){
            let Peer::Udp(session)=&peer else{panic!("port-phase requires UDP")};
            self.port_phase.join(slot,session.sock);
        }else if self.adaptive_port{
            if let Peer::Udp(session)=&peer{self.port_phase.join(slot,session.sock);}
        }
        self.cold[slot]=Some(PlayerCold{name,shared:peer,conn,joined:self.tick,fish_epoch:self.fish.epoch(),use_total:0,last_use:None,trap_grade:None,chat_attempt:None});
        self.players[slot] = Some(Player {
            id,
            x,
            y,
            layer: 0,
            seq: 0,
            role: 0,
            armed: false,
            dir: (0., 0.),
            boat: true,
            deep: false,
            ferry: false,
            #[cfg(feature="devtools")]
            dev_speed:1,
        });
        self.update_spawn_position(slot,x,y);
        if let Some(spatial)=self.spatial_index.as_mut(){
            spatial.join(slot,self.players[slot].as_ref().unwrap());
        }
    }
    fn event(&mut self, event: NetEv) {
        match event {
            NetEv::Open { conn, shared } => {
                self.pending.insert(conn,shared,self.tick);
            }
            NetEv::Close { conn } => {
                self.pending.remove(&conn);
                if let Some(slot) = self.conn.remove(&conn) {
                    self.movers.remove(slot);
                    self.motion_tiles.clear(slot);
                    if let Some(spatial)=self.spatial_index.as_mut(){spatial.close(slot);}
                    let p = self.players[slot].take().unwrap();
                    let cold=self.cold[slot].take().expect("live cold row");
                    self.remove_spawn_position(slot);
                    if self.port_phase.contains(slot){
                        self.port_phase.close(slot,self.views[slot].port_work_contributions());
                    }
                    self.survey_phases.close(slot);
                    self.ids.remove(&p.id);
                    self.grid.survey_retire(p.id,slot,self.tick);
                    self.fish.retire(self.tick,p.id,cold.fish_epoch);
                    self.views[slot] = View::default();
                    if let Some(live)=self.live_slots.as_mut(){live.set(slot,false);}
                    self.free.push(slot);
                }
            }
            NetEv::Msg { conn, msg } => {
                if let Some(slot) = self.conn.get(&conn) {
                    self.handle(slot, msg)
                } else if let Some((peer, _)) = self.pending.remove(&conn) {
                    if let CMsg::Hello { name } = msg {
                        self.join(conn, peer, name)
                    } else {
                        peer.kill()
                    }
                }
            }
        }
    }
    fn spawn_location(&mut self)->(f32,f32){
        self.current.spawn(&self.map,self.players.len()-self.free.len())
    }
    fn update_spawn_position(&mut self,slot:usize,x:f32,y:f32){self.current.update(slot,x,y);}
    fn remove_spawn_position(&mut self,slot:usize){self.current.remove(slot);}
    fn retry_inputs(&mut self){
        if self.delayed.rows.is_empty(){return}
        for row in &self.delayed.rows{self.views[row.slot].held_bytes=0;}
        for _ in 0..self.delayed.rows.len(){
            let row=self.delayed.rows.pop_front().unwrap();
            self.delayed.heap-=row.item.heap();
            let slot=row.slot;
            if !self.players[slot].as_ref().is_some_and(|p|p.id==row.id)
                ||!self.cold[slot].as_ref().is_some_and(|c|c.conn==row.conn){continue}
            self.dispatch(slot,row.tick,row.item,true);
        }
        if self.delayed.rows.is_empty()&&self.delayed.rows.capacity()>4096{
            self.delayed.rows=Default::default();
        }
    }
    fn handle(&mut self,slot:usize,msg:CMsg){
        self.dispatch(slot,self.tick,Delayed::Input(msg),false);
    }
    fn dispatch(&mut self,slot:usize,received:u32,mut item:Delayed,retrying:bool){
        let p=self.players[slot].as_ref().unwrap();
        let v=&mut self.views[slot];
        let c=self.cold[slot].as_mut().unwrap();
        let extra=match &item{
            Delayed::Input(CMsg::Use{..})=>17,
            Delayed::Input(CMsg::Hello{..}|CMsg::Layer{..})=>5,
            #[cfg(feature="devtools")]
            Delayed::Input(CMsg::Game(_))=>256,
            Delayed::Frame(bytes)=>bytes.len(),
            Delayed::Core(_,n)=>*n,
            _=>0,
        };
        let input=matches!(item,Delayed::Input(_));
        let worker_slots=match &item{
            Delayed::Input(CMsg::Game(_))=>2,
            Delayed::Input(CMsg::Layer{..})=>1,
            Delayed::Input(CMsg::Move{..}) if p.armed||p.role!=0=>1,
            _=>0,
        };
        let ready=v.held_bytes==0&&(worker_slots==0||self.fish.room(worker_slots));
        if ready&&self.fish_event_move{
            if let Delayed::Frame(frame)=&mut item{
                if v.quiet_tx.take_reply(&mut v.events,frame){return}
            }
        }
        if !ready||(extra!=0&&!v.quiet_tx.reserve_raw(&mut v.events,extra,true)){
            let n=item.heap()+std::mem::size_of::<PendingRow>();
            if v.held_bytes.saturating_add(n)>crate::net::MAX_BACKLOG{
                c.shared.kill();return
            }
            // Inputs can enter only with space for their output. If raw
            // credit is unavailable freeze the result in the charged row.
            if !self.delayed.reserve(1,item.heap(),if input&&!retrying{INPUT_LIMIT}else{DELAY_LIMIT}){
                // A completion was prefunded before dequeue. A retry
                // just released its own row. Only new input can hit this.
                debug_assert!(input&&!retrying);
                self.delayed.refused=self.delayed.refused.saturating_add(1);
                return
            }
            if let Delayed::Input(CMsg::Use{seq})=&item{
                let (bytes,n)=use_response(p,c,&mut self.rng,received,*seq);
                item=Delayed::Core(bytes,n);
            }
            self.delayed.push(v,PendingRow{slot,id:p.id,conn:c.conn,tick:received,item});
            return
        }
        match item{
            Delayed::Input(msg)=>self.apply_input(slot,msg,received),
            Delayed::Core(bytes,n)=>{
                v.quiet_tx.control_emitted();
                v.events.extend_from_slice(&bytes[..n]);
            }
            Delayed::Frame(mut frame)=>append_fish_frame(&mut v.events,&mut frame,
                self.fish_event_move&&matches!(&c.shared,Peer::Tcp(_))),
            Delayed::Flags(role,boat,deep,ferry)=>{
                let p=self.players[slot].as_mut().unwrap();
                p.role=role;p.boat=boat;p.deep=deep;p.ferry=ferry;
            }
        }
    }
    fn apply_input(&mut self,slot:usize,msg:CMsg,received:u32){
        let p=self.players[slot].as_mut().unwrap();
        let view=&mut self.views[slot];
        if matches!(&msg,CMsg::Use{..}|CMsg::Hello{..}|CMsg::Layer{..}){
            view.quiet_tx.control_emitted();
        }
        let out=&mut view.events;
        match msg {
            CMsg::Move { seq, dx, dy } => {
                let dir=unit_dir(dx,dy);
                // The authoritative direction (and seq) remains unchanged by
                // sleeping. An identical input cannot wake a fixed point.
                let changed=(dir.0.to_bits(),dir.1.to_bits())!=(p.dir.0.to_bits(),p.dir.1.to_bits());
                let wake=self.sim_iteration.indexed()&&(!self.sim_iteration.sleeping()||changed);
                if changed{
                    if let Some(spatial)=self.spatial_index.as_mut(){spatial.direction_changed(slot);}
                    if matches!(self.movement,crate::movement::Movement::Certified|crate::movement::Movement::Specialized){
                        crate::movement::collision_direction_changed(&mut self.terrain_cache[slot],dir);
                    }
                }
                p.dir=dir;
                if self.simd_movement&&self.sim_iteration.persistent(){self.motion_tiles.sync(slot,p);}
                if wake||!self.sim_iteration.indexed(){self.movers.set(slot,p.dir!=(0.,0.));}
                p.seq = seq;
                if (p.armed||p.role!=0) && p.dir != (0., 0.) {
                    self.fish.push_at(received,Input::Leave(p.id));
                    p.armed = false;
                    p.role = 0
                }
            }
            CMsg::Use { seq } => {
                let (bytes,n)=use_response(p,self.cold[slot].as_mut().unwrap(),&mut self.rng,received,seq);
                out.extend_from_slice(&bytes[..n]);
            }
            CMsg::Layer { layer, .. } => {
                if layer >= 4 || !self.map.allowed_at(p.x, p.y, layer) {
                    return reject(out, C_LAYER, 16);
                }
                if !self.map.is_free(layer) && !(match layer { 1 | 3 => p.boat, 2 => p.deep, _ => false }) {
                    return reject(out, C_LAYER, 17);
                }
                if p.layer != layer {
                    self.fish.push_at(received,Input::Leave(p.id));
                    p.armed = false;
                    p.role = 0;
                    p.layer = layer;
                    if matches!(self.movement,crate::movement::Movement::Certified|crate::movement::Movement::Specialized){self.terrain_cache[slot]=crate::movement::NO_CELL;}
                    if self.sim_iteration.sleeping(){self.movers.set(slot,p.dir!=(0.,0.));}
                    if self.simd_movement&&self.sim_iteration.persistent(){self.motion_tiles.sync(slot,p);}
                }
            }
            CMsg::Game(bytes) => {
                let id = p.id;
                let place = p.place();
                let Some(mut action) = crate::fish::command(&bytes) else {
                    return;
                };
                // Only this connection's latest accepted trap result may be
                // packed. The client cannot supply a grade or timestamp.
                if let crate::fish::Action::PackShrimp{haul,..}=&mut action {
                    let c=self.cold[slot].as_ref().unwrap();
                    *haul=c.last_use.zip(c.trap_grade);
                }
                if let crate::fish::Action::RankingEnroll{name,..}=&mut action{*name=self.cold[slot].as_ref().unwrap().name.clone();}
                if let crate::fish::Action::Chat{channel,party,request,text}=action{
                    // Per-connection and per-tick admission before any
                    // spatial query or worker allocation. Floods are dropped.
                    if !self.chat_ingress.allow(&mut self.cold[slot].as_mut().unwrap().chat_attempt,self.tick){return;}
                    let name=self.cold[slot].as_ref().unwrap().name.clone();
                    let nearby=if channel==crate::chat::Channel::Local{
                        self.grid.chat_near(&self.players,id,place.x,place.y,place.layer)
                    }else{Vec::new()};
                    self.fish.push_at(received,Input::Chat(crate::chat::Submission{sender:id,name,channel,party,request,text,nearby}));
                    return;
                }
                #[cfg(feature="devtools")]
                if let crate::fish::Action::DevSpeed{multiplier}=&action{
                    if !crate::dev::enabled(){return;}
                    if !crate::dev::valid_speed(*multiplier)||p.armed||p.role!=0{
                        let i=begin(out,0xb1);
                        serde_json::to_writer(&mut *out,&serde_json::json!({"type":"notice","text":"Dev: Stop fishing and choose a valid speed."})).unwrap();
                        end(out,i);return;
                    }
                    p.dev_speed=*multiplier;
                    self.terrain_cache[slot]=crate::movement::NO_CELL;
                    p.dir=(0.,0.);
                    self.motion_tiles.clear(slot);
                    self.movers.remove(slot);
                    let i=begin(out,0xb1);
                    serde_json::to_writer(&mut *out,&serde_json::json!({"type":"dev_speed","multiplier":p.dev_speed})).unwrap();
                    end(out,i);
                    return;
                }
                #[cfg(feature="devtools")]
                if let crate::fish::Action::DevJump{destination}=&action {
                    if !crate::dev::enabled(){return;}
                    let Some((x,y,layer))=crate::dev::destination(*destination,self.tick) else{
                        let i=begin(out,0xb1);
                        serde_json::to_writer(&mut *out,&serde_json::json!({"type":"notice","text":"Dev: No active sighting at this tick, or unknown destination. Check the atlas schedule."})).unwrap();
                        end(out,i);return;
                    };
                    let layer=if layer==2{2}else{0};
                    let allowed=self.map.allowed_at(x,y,layer)&&(self.map.is_free(layer)||match layer{1|3=>p.boat,2=>p.deep,_=>false});
                    if !allowed{
                        let i=begin(out,0xb1);
                        serde_json::to_writer(&mut *out,&serde_json::json!({"type":"notice","text":"Dev: Unlock the required travel layer first."})).unwrap();
                        end(out,i);return;
                    }
                    // This is deliberately compiled out of scored builds.
                    self.fish.push_at(received,Input::Leave(id));
                    p.x=x;p.y=y;p.layer=layer;p.dir=(0.,0.);p.role=0;p.armed=false;
                    self.terrain_cache[slot]=crate::movement::NO_CELL;
                    self.motion_tiles.clear(slot);
                    self.movers.remove(slot);
                    self.fish.push_at(received,Input::Act(id,p.place(),None,action,false));
                    self.update_spawn_position(slot,x,y);
                    return;
                }
                if matches!(
                    action,
                    crate::fish::Action::Cast | crate::fish::Action::CastBoss { .. } | crate::fish::Action::CastAscended { .. } | crate::fish::Action::CastRoamer { .. } | crate::fish::Action::CastAccess { .. } | crate::fish::Action::Join { .. } | crate::fish::Action::JoinAccess { .. } | crate::fish::Action::DuelInvite { .. } | crate::fish::Action::DuelAnswer { accept:true,.. } | crate::fish::Action::TradeInvite { .. } | crate::fish::Action::TradeAnswer { accept:true,.. }
                ) {
                    p.armed = true
                }
                if let crate::fish::Action::SafetyIgnore{target,name,..}=&mut action{
                    *name=self.ids.get(target).and_then(|s|self.cold[s].as_ref()).map(|c|c.name.clone()).unwrap_or_default();
                }
                let target = action
                    .target()
                    .and_then(|id| self.ids.get(&id))
                    .and_then(|s| self.players[s].as_ref())
                    .map(Player::place);
                // Only an ordinary surface cast reads the global shoal.
                // Shop, inventory, quest, boss and social commands never do.
                let shoal = place.layer!=2 && matches!(&action,
                    crate::fish::Action::Cast | crate::fish::Action::CastAccess{boss:None,species:None,window:None,..})
                    && (place.x - self.big.x as f32).hypot(place.y - self.big.y as f32) <= 200.;
                self.fish.push_at(received,Input::Act(id, place, target, action, shoal));
            }
            CMsg::Hello { .. } => reject(out, C_HELLO, 1),
            CMsg::Ext => {}
        }
    }
    fn reply_slot(&self,id:u32,published:u32)->Option<usize>{
        let slot=self.ids.get(&id)?;
        let joined=self.cold[slot].as_ref()?.joined;
        (published.wrapping_sub(joined)<(1<<31)).then_some(slot)
    }
    fn simulate(&mut self) {
        if self.tick % 20 == 0 {
            self.pending.expire(self.tick);
        }
        let map=&self.map;
        let movement=self.movement;
        let table=&self.axis_table;
        let mut spawn_updated=false;
        if let Some(spatial)=self.spatial_index.as_mut(){
            // Event mode is restricted to scalar traversal. All ordinary
            // movement passes this hook; stationary rows need no spatial
            // work, while flags/layer changes leave the base cell intact.
            if self.sim_iteration.sleeping(){
                let mut i=0;
                while i<self.movers.dense.len(){
                    let slot=self.movers.dense[i];
                    let p=self.players[slot].as_mut().expect("active movement slot");
                    let old=(p.x.to_bits(),p.y.to_bits());
                    step_player(p,map,movement,table,&mut self.terrain_cache[slot]);
                    if let Some(cell)=spatial.after_step(slot,p,table){
                        self.current.update_cell(slot,cell);
                    }
                    if old==(p.x.to_bits(),p.y.to_bits()){self.movers.remove(slot);}else{i+=1;}
                }
            }else if self.sim_iteration.use_index(self.movers.dense.len(),self.players.len()){
                for &slot in &self.movers.dense{
                    let p=self.players[slot].as_mut().expect("active movement slot");
                    step_player(p,map,movement,table,&mut self.terrain_cache[slot]);
                    if let Some(cell)=spatial.after_step(slot,p,table){
                        self.current.update_cell(slot,cell);
                    }
                }
            }else{
                for (slot,(p,cache)) in self.players.iter_mut().zip(&mut self.terrain_cache).enumerate(){
                    if let Some(p)=p{
                        if p.dir!=(0.,0.){
                            step_player(p,map,movement,table,cache);
                            if let Some(cell)=spatial.after_step(slot,p,table){
                                self.current.update_cell(slot,cell);
                            }
                        }
                    }
                }
            }
            spawn_updated=true;
        }else if self.sim_iteration.sleeping() {
            // Static terrain and an unchanged normalized direction make an
            // exact blocked step a fixed point. Do not scan sleeping slots.
            // A swap removal leaves the next unvisited slot at index i.
            let mut i=0;
            while i<self.movers.dense.len(){
                let slot=self.movers.dense[i];
                let p=self.players[slot].as_mut().expect("active movement slot");
                debug_assert_ne!(p.dir,(0.,0.));
                let old=(p.x.to_bits(),p.y.to_bits());
                step_player(p,map,movement,table,&mut self.terrain_cache[slot]);
                self.current.update(slot,p.x,p.y);
                if old==(p.x.to_bits(),p.y.to_bits()){self.movers.remove(slot);}else{i+=1;}
            }
            spawn_updated=true;
        }else if self.sim_iteration.use_index(self.movers.dense.len(),self.players.len()) {
            for &slot in &self.movers.dense {
                let p=self.players[slot].as_mut().expect("active movement slot");
                debug_assert_ne!(p.dir,(0.,0.));
                step_player(p,map,movement,table,&mut self.terrain_cache[slot]);
                self.current.update(slot,p.x,p.y);
            }
            spawn_updated=true;
        }else if self.simd_movement&&self.sim_iteration.persistent() {
            self.motion_tiles.simulate(&mut self.players,map,self.sim_iteration.parallel());
        }else if self.simd_movement {
            if self.sim_iteration.parallel() {
                self.players.par_chunks_mut(256).for_each(|chunk|step_tiles(chunk,map,table));
            }else{
                step_tiles(&mut self.players,map,table);
            }
        }else if self.sim_iteration.parallel() {
            // All moves read only immutable terrain; no player can affect
            // another's step. The worker reply phase remains sequential.
            self.players.par_iter_mut().zip(self.terrain_cache.par_iter_mut()).with_min_len(256).for_each(|(p,cache)|{
                if let Some(p)=p {
                    if p.dir!=(0.,0.){step_player(p,map,movement,table,cache);}
                }
            });
        }else if movement.cached() {
            for (slot,(p,cache)) in self.players.iter_mut().zip(&mut self.terrain_cache).enumerate() {
                if let Some(p)=p {if p.dir!=(0.,0.){
                    step_player(p,map,movement,table,cache);
                    self.current.update(slot,p.x,p.y);
                }}
            }
            spawn_updated=true;
        }else{
            for (slot,player) in self.players.iter_mut().enumerate(){
                if let Some(p)=player{
                    if p.dir!=(0.,0.){
                        // Even a future stateful mode cannot share a certificate
                        // across two players through this scratch-only path.
                        let mut scratch=crate::movement::NO_CELL;
                        step_player(p,map,movement,table,&mut scratch);
                        self.current.update(slot,p.x,p.y);
                    }
                }
            }
            spawn_updated=true;
        }
        if !spawn_updated{
            for index in 0..self.movers.dense.len(){
                let slot=self.movers.dense[index];
                if let Some(p)=self.players[slot].as_ref(){
                    let (x,y)=(p.x,p.y);
                    self.update_spawn_position(slot,x,y);
                }
            }
        }
        if self.tick > 0 && self.tick % 1200 == 0 {
            self.big.seek((self.tick / 1200) as u64, &self.map);
            hotspot(&mut self.broadcast, self.tick, &self.big)
        }
        // Reserve room for one bounded completion before removing it
        // from the channel. Never wait for command space on this thread.
        for _ in 0..crate::fish::REPLY_DRAIN{
            if !self.fish.started()||!self.delayed.reserve(crate::fish::REPLY_ROWS,
                crate::fish::REPLY_BYTES,DELAY_LIMIT){break}
            let Some(mut reply)=self.fish.reply()else{break};
            let published=reply.tick;
            for (id,frame) in &mut reply.frames{
                if let Some(slot)=self.reply_slot(*id,published){
                    self.dispatch(slot,published,Delayed::Frame(std::mem::take(frame)),false);
                }
            }
            for &(id,role,boat,deep,ferry) in &reply.players{
                if let Some(slot)=self.reply_slot(id,published){
                    self.dispatch(slot,published,Delayed::Flags(role,boat,deep,ferry),false);
                }
            }
            self.fish.recycle_reply(reply);
        }
        self.fish.flush(self.tick);
    }
    fn fanout(&mut self, stats: &NetStats, tail:Option<crate::udp::TailWindow>) -> (u64, usize) {
        // In the deferred-ring candidate, all previous tick sends must
        // complete BEFORE publishing any current tick packet. Input,
        // simulation and immutable grid preparation can overlap them.
        static PROFILE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        let profile = *PROFILE.get_or_init(|| std::env::var("TIDE_FANOUT_COUNTERS").as_deref() == Ok("1"));
        // Sample a rotating slot cohort. The odd period visits all four due phases.
        let sample_tick = profile && self.tick % 101 == 0;
        let sample_origin = sample_tick.then(Instant::now);
        let counts: [std::sync::atomic::AtomicU64; 18] = Default::default();
        let worker_ns = sample_tick.then(|| (0..=rayon::current_num_threads())
            .map(|_| std::sync::atomic::AtomicU64::new(0)).collect::<Vec<_>>());
        let finishes = sample_tick.then(|| (0..=rayon::current_num_threads())
            .map(|_| std::sync::atomic::AtomicU64::new(0)).collect::<Vec<_>>());
        let mark_finish = || {
            if let (Some(times), Some(origin)) = (&finishes, sample_origin) {
                let worker = rayon::current_thread_index().unwrap_or(times.len()-1);
                times[worker].store(origin.elapsed().as_nanos() as u64, Ordering::Relaxed);
            }
        };
        self.meter.start();
        crate::udp::before_fanout();
        let previous_wait = sample_origin.map(|t| t.elapsed());
        let live=self.players.len()-self.free.len();
        crate::udp::protect_control(live,rayon::current_num_threads());
        crate::udp::refresh_storage(self.tick);
        let chunks=if self.broadcast.is_empty(){crate::udp::Broadcast::default()}else{
            // The publication is immutable here. No viewer has built events,
            // advanced a survey or consumed this control update yet.
            let cold=&self.cold;
            let peers=||cold.iter().flatten().filter_map(|p|match &p.shared{
                Peer::Udp(s)=>Some(s), Peer::Tcp(_)=>None,
            });
            let population=peers().count();
            match crate::udp::control_or_retry(&self.broadcast,population,self.tick,||{
                for s in peers(){s.retire_pending();}
            }){
                Ok(plan)=>plan,
                Err(_)=>{
                    crate::udp::record_control_fault(self.tick);
                    // Keep surveying. Per-peer credit may still suffice for
                    // departures or a standalone control packet.
                    crate::udp::Broadcast::defer(&self.broadcast)
                }
            }
        };
        let broadcast = &self.broadcast;
        let players = &self.players;
        let cold=&self.cold;
        let queued_snapshot=crate::udp::prepare_queued_snapshot(&mut self.grid.wire);
        let prefetch=self.fan_prefetch.then_some(cold.as_slice());
        let grid = &self.grid;
        let tick = self.tick;
        let mode=self.fanout_mode;
        let phase_cost=self.spatial_workers.phase_cost();
        use std::sync::atomic::AtomicU64;
        #[repr(align(64))]
        #[derive(Default)]
        struct Pressure(AtomicU64,AtomicU64);
        let pressure:[Pressure;64]=std::array::from_fn(|_|Pressure::default());
        let started=Instant::now();
        #[cfg(target_os="linux")]
        crate::udp::port_queue::start_sample(tick%101==0);
        let meter=&self.meter;
        #[cfg(target_os="linux")]
        let late=|now|tail.filter(|w|w.due(now));
        #[cfg(not(target_os="linux"))]
        let late=|_|tail;
        let flush_port=|port|{
            let t=Instant::now();
            crate::udp::flush_current_port(port,stats,late(t));
            fanout_metrics::flush(micros(t.elapsed()));
        };
        let flush_worker=||{
            let t=Instant::now();
            crate::udp::finish_worker(stats,late(t));
            fanout_metrics::flush(micros(t.elapsed()));
            meter.finish(micros(started.elapsed()));
            mark_finish();
        };
        let process=|i:usize,v:&mut View|->(u64,usize) {
                let Some(p)=players[i].as_ref()else{return (0,0);};
                let sample = sample_tick && i % 64 == ((tick / 101) % 64) as usize;
                if sample { v.tile_sample = Some(Box::default()); }
                let timed=i%64==((tick/4)%64) as usize;
                let start = (sample||timed).then(Instant::now);
                let before = sample.then(|| v.partial_counts());
                let peer=&cold[i].as_ref().expect("live cold row").shared;
                v.quiet_tx.before_visibility=Some(v.events.len());
                let mut visibility=crate::udp::Visibility::default();
                let candidates=match peer{
                    Peer::Udp(_)=>v.build_delivery(i,p,cold,grid,tick,Some(&mut visibility)),
                    Peer::Tcp(_)=>v.build(i,p,cold,grid,tick),
                };
                let built = (sample||timed).then(Instant::now);
                let shared_prefix=v.common_prefix.and_then(|(key,rows)|
                    grid.tile_owned_prefix(key,tick)
                        .filter(|prefix|rows==prefix.rows));
                let selection=if v.selection_mode{Some(v.selection.as_slice())}else{None};
                let selected_count=v.selected_count;
                let selected_runs=v.selection_run_count;
                let reliable=(v.events.len()+visibility.bytes) as u64;
                let bytes = match peer {
                    Peer::Udp(s) => crate::udp::send_tick(
                        s,
                        &mut v.wire_cost,
                        &mut v.quiet_tx,
                        &mut v.events,
                        visibility,
                        &chunks,
                        &[],
                        &v.tail,
                        &grid.wire,
                        &mut v.runs,
                        selection,
                        &v.selection_stats,
                        selection.map(|_|selected_count)
                            .or_else(||grid.counts_state().then_some(v.state_count)),
                        queued_snapshot.as_ref(),
                        shared_prefix,
                        tick,
                        stats,
                    ),
                    Peer::Tcp(s) => {
                        let mut o = s.out.lock().unwrap();
                        let mut buf = o.take_spare();
                        buf.extend_from_slice(&v.events);
                        buf.extend_from_slice(broadcast);
                        let mut append_state=|run:std::ops::Range<usize>|{
                            for block in grid.wire[run].chunks(100) {
                                let i = begin(&mut buf, S_STATE);
                                buf.u32(tick).u16(block.len() as u16);
                                buf.extend_from_slice(block.as_flattened());
                                end(&mut buf, i);
                            }
                        };
                        if let Some(selection)=selection{
                            crate::view::StateSelection::for_each_run(selection,&mut append_state);
                        }else{
                            for run in &v.runs{append_state(run.clone());}
                        }
                        buf.extend_from_slice(&v.tail);
                        let n = buf.len();
                        if o.bytes > crate::net::MAX_BACKLOG {
                            peer.kill()
                        } else {
                            o.push_own(buf)
                        }
                        n as u64
                    }
                };
                if matches!(peer,Peer::Udp(_)){
                    if !v.selection_mode{v.wire_cost.near=v.near_records(p,grid);}
                    v.wire_cost.bytes=bytes as usize;
                }
                let times=if timed{
                    let built=built.unwrap();
                    Some((built.duration_since(start.unwrap()).as_nanos() as u64,built.elapsed().as_nanos() as u64))
                }else{None};
                let pieces=if v.selection_mode{selected_runs}else{v.runs.len()};
                let selected=if v.selection_mode{selected_count}else if matches!(peer,Peer::Udp(_)){
                    v.wire_cost.rows
                }else{v.runs.iter().map(|r|r.len()).sum()};
                fanout_metrics::view(selected,pieces,&v.wire_cost,times);
                if let (Some(start), Some(built), Some(before)) = (start, built, before) {
                    let send_ns = built.elapsed().as_nanos() as u64;
                    let after = v.partial_counts();
                    let records = selection.map(|_|selected_count as u64)
                        .unwrap_or_else(||v.runs.iter().map(|r| r.len() as u64).sum());
                    let run_count=selection.map(|_|selected_runs).unwrap_or(v.runs.len());
                    let detail = v.tile_sample.take().unwrap();
                    let near=if matches!(peer,Peer::Udp(_)){v.wire_cost.near as u64}else{v.near_records(p,grid) as u64};
                    let build_ns = built.duration_since(start).as_nanos() as u64;
                    if let Some(workers) = &worker_ns {
                        let index = rayon::current_thread_index().unwrap_or(workers.len()-1);
                        workers[index].fetch_add(build_ns + send_ns, Ordering::Relaxed);
                    }
                    let values = [1, candidates as u64, records, run_count as u64,
                        after.0 - before.0, after.1 - before.1,
                        build_ns, send_ns, near, detail.geometry_ns, detail.membership_ns.saturating_sub(detail.info_ns + detail.run_ns) + detail.departures_ns, detail.exact_lanes + after.1 - before.1, detail.info_ns, detail.leave_ns, detail.run_ns + detail.cached_run_ns, detail.shared_exact_lanes, detail.group_exact_lanes, detail.group_avoided_lanes];
                    for (counter,value) in counts.iter().zip(values) {
                        counter.fetch_add(value, Ordering::Relaxed);
                    }
                }
                if reliable>0{
                    let a=&pressure[i&63];
                    a.0.fetch_add(reliable,Ordering::Relaxed);a.1.fetch_add(1,Ordering::Relaxed);
                }
                if v.selection_mode&&matches!(peer,Peer::Udp(_))&&(v.wire_cost.full||v.wire_cost.rebase){
                    v.finish_survey(tick,v.wire_cost.full,v.wire_cost.rebase);
                }
                if !v.wire_cost.retain{
                    v.quiet_tx.cleanup(&mut v.events);
                }
                let cost=(64+candidates as u64+bytes/32+reliable/4+pieces as u64*3+bytes.div_ceil(1400)*8).min(u32::MAX as u64);
                v.record_port_work(tick,cost);
                if matches!(mode,FanoutMode::Weighted|FanoutMode::AffineBalanced) {
                    // Previous candidate and byte counts approximate the
                    // distance/membership and encoding workload. New viewers
                    // retain a nonzero base cost until their first build.
                    v.work_hint=cost;
                }else if matches!(mode,FanoutMode::SpatialOwned){
                    // Observe the same four subject phases as visibility;
                    // keep the aggregate for cold phases and the control.
                    v.record_spatial_work(tick,cost,phase_cost);
                }
                if sample_tick && !matches!(mode,FanoutMode::Affine|FanoutMode::AffineBalanced|FanoutMode::SpatialOwned|FanoutMode::PortPhase) { mark_finish(); }
                (bytes,candidates)
        };
        let mut route_kind=Route::Other;
        let mut route_workers=rayon::current_num_threads();
        let mut queued_route=false;
        let totals=match mode {
            FanoutMode::Rayon=>self.views.par_iter_mut().enumerate()
                .map(|(i,v)|process(i,v)).reduce(||(0,0),add_totals),
            FanoutMode::Fine=>self.views.par_iter_mut().with_max_len(32).enumerate()
                .map(|(i,v)|process(i,v)).reduce(||(0,0),add_totals),
            FanoutMode::Spatial=>spatial_fanout(players,&mut self.views,&process),
            FanoutMode::PortPhase=>{
                route_kind=Route::Whole;
                self.port_phase.prepare(players,tick);
                self.port_phase.run(AffineTiles::scheduled(&mut self.views,prefetch),tick,&process,&flush_port,&flush_worker)
            }
            FanoutMode::SpatialOwned=>{
                let workers=rayon::current_num_threads();
                // Only a complete UDP directory can replace the ordinary
                // spatial traversal. Async delivery and mixed transports
                // always retain spatial ownership and its tick barrier.
                #[cfg(target_os="linux")]
                let pool=workers>=8&&crate::udp::port_queue::available();
                #[cfg(not(target_os="linux"))]
                let pool=false;
                let eligible=self.adaptive_port&&crate::udp::inline_fanout_available()&&
                    self.port_phase.registered()==players.len()-self.free.len();
                let decision=if eligible&&pool{self.current.decision(tick)}else{current::Admission::Inline};
                let request=decision!=current::Admission::Inline;
                let inline_limit=self.current.workers(workers,tick);
                let limit=if request{6}else{inline_limit};
                route_workers=inline_limit;
                let mut route=if eligible{
                    let allow_cut=limit==6&&!request&&self.current.enabled;
                    self.port_phase.choose(players,tick,limit,allow_cut.then_some(self.views.as_slice()))
                }else{None};
                let whole=matches!(&route,Some(None));
                #[cfg(target_os="linux")]
                {
                    queued_route=request&&whole&&crate::udp::port_queue::begin(true);
                    if !queued_route{crate::udp::port_queue::begin(false);}
                }
                self.current.admit(tick,decision,whole,queued_route);
                if request&&!queued_route{route=None;}
                if eligible&&self.current.enabled&&!request&&matches!(limit,6|8)&&workers==8&&
                    self.port_phase.prepare_ranges(players,&self.views,tick,route.is_some(),limit){
                    route_kind=Route::Ranges;
                    self.port_phase.run_ranges(AffineTiles::scheduled(&mut self.views,prefetch),tick,&process,&flush_port,&flush_worker)
                }else if let Some(cuts)=route{
                    route_workers=limit;
                    if let Some(cuts)=cuts{
                        route_kind=Route::SplitSix;
                        self.port_phase.run_six(AffineTiles::scheduled(&mut self.views,prefetch),tick,cuts,&process,&flush_port,&flush_worker)
                    }else{
                        route_kind=if queued_route{Route::Queued}else{Route::Whole};
                        self.port_phase.cap(limit);
                        self.port_phase.run(AffineTiles::scheduled(&mut self.views,prefetch),tick,&process,&flush_port,&flush_worker)
                    }
                }else{
                    route_kind=Route::Spatial;
                    if let Some(spatial)=self.spatial_index.as_ref(){
                        self.spatial_workers.prepare_indexed(players,&self.views,tick,inline_limit,spatial);
                    }else{
                        self.spatial_workers.prepare(players,&self.views,tick,inline_limit);
                    }
                    self.spatial_workers.run_accounted(&mut self.views,prefetch,&process,&flush_worker,
                        tick as usize%4,Some(&mut self.port_phase))
                }
            }
            FanoutMode::Affine|FanoutMode::AffineBalanced=>{
                self.affine_plan.prepare(self.views.len(),rayon::current_num_threads());
                if matches!(mode,FanoutMode::AffineBalanced)&&tick%32==0 {
                    let tile=self.affine_plan.tile;
                    let views=&self.views;
                    self.affine_plan.rebalance(|i|{
                        let start=i*tile;let end=(start+tile).min(views.len());
                        players[start..end].iter().zip(&views[start..end])
                            .map(|(p,v)|if p.is_some(){v.work_hint.max(64)}else{1})
                            .fold(0u64,u64::saturating_add)
                    });
                }
                affine_fanout(&mut self.views,&self.affine_plan,&process,&flush_worker)
            }
            FanoutMode::Weighted=>{
                self.fanout_prefix.clear();
                self.fanout_prefix.push(0);
                let mut total=0u64;
                for (p,v) in players.iter().zip(&self.views) {
                    total+=if p.is_some(){v.work_hint.max(64)}else{1};
                    self.fanout_prefix.push(total);
                }
                let tasks=(rayon::current_num_threads()*4).max(1) as u64;
                let target=total.div_ceil(tasks).max(64);
                weighted_fanout(&mut self.views,&self.fanout_prefix,0,target,&process)
            }
        };
        let flush_start = sample_tick.then(Instant::now);
        if matches!(mode,FanoutMode::Affine|FanoutMode::AffineBalanced|FanoutMode::SpatialOwned|FanoutMode::PortPhase) {
            crate::udp::finish_affine_tick(stats);
        }else{crate::udp::flush_workers(flush_worker);}
        #[cfg(target_os="linux")]
        if crate::udp::port_queue::active(){
            let wait=crate::udp::port_queue::drain();
            self.current.feedback(tick,wait,micros(started.elapsed()));
        }
        let (median,last)=self.meter.collect(tick,route_kind,route_workers);
        if self.current.enabled&&matches!(mode,FanoutMode::SpatialOwned){
            if route_workers==8&&!queued_route{
                self.port_phase.finish_skew(tick,median,last,route_kind==Route::Ranges);
            }
            self.current.record_route(tick,route_workers,micros(started.elapsed()),totals.0,totals.1,
                players.len()-self.free.len(),queued_route);
        }
        if let (Some(wait), Some(flush)) = (previous_wait, flush_start) {
            let flush_us = flush.elapsed().as_micros();
            let [viewers,candidates,records,runs,hit,miss,build,send,near,geom,member,exact,info,leave,plan,exact_shared,group_exact,group_avoided] = counts.map(|c| c.into_inner());
            let slowest = worker_ns.as_ref().unwrap().iter().enumerate()
                .map(|(i,v)| (v.load(Ordering::Relaxed),i)).max().unwrap();
            let (last_ns,last_worker) = finishes.as_ref().unwrap().iter().enumerate()
                .map(|(i,v)| (v.load(Ordering::Relaxed),i)).max().unwrap();
            eprintln!("fanout_sample tick={tick} viewers={viewers} candidates={candidates} state_records={records} runs={runs} partial_hit_lanes={hit} partial_miss_lanes={miss} view_build_ns_sum={build} send_tick_ns_sum={send} near_records={near} far_only_records={} tile_geometry_ns={geom} membership_ns={member} info_encode_ns={info} leave_encode_ns={leave} state_run_plan_ns={plan} last_worker={last_worker} last_worker_finish_ns={last_ns} tile_direct_exact_lanes={exact} tile_shared_exact_lanes={exact_shared} tile_group_exact_lanes={group_exact} tile_group_avoided_lanes={group_avoided} busiest_sampled_worker={} busiest_sampled_ns={} previous_wait_us={} flush_call_us={flush_us}",records-near,slowest.1,slowest.0,wait.as_micros());
        }
        let mut reliable=0;let mut affected=0;
        for a in pressure{reliable+=a.0.into_inner();affected+=a.1.into_inner();}
        self.current.observe(tick,micros(started.elapsed()),false,reliable,affected,players.len()-self.free.len());
        let details = tick%6000==5999 || sample_tick;
        let demand = if details {
            self.survey_phases.reduce::<true>(&self.views)
        } else {
            self.survey_phases.reduce::<false>(&self.views)
        };
        if self.current.enabled&&matches!(mode,FanoutMode::SpatialOwned)&&!queued_route{
            self.port_phase.forecast(tick,median,last,&demand);
        }
        self.current.capacity(crate::udp::report_demand(tick,&demand,details));
        #[cfg(target_os="linux")]
        if tail.is_none()||!crate::udp::port_queue::tail::outstanding(){
            if let Some(ports)=crate::udp::port_queue::sample(){self.current.service(tick,ports);}
        }
        self.broadcast.clear();
        totals
    }
}
fn micros(d: Duration) -> u64 { d.as_micros() as u64 }

pub fn run(mut w: World, ios: Vec<Arc<IoHandle>>, stats: Arc<NetStats>) {
    #[cfg(target_os="linux")]
    crate::udp::port_queue::init(stats.clone());
    #[cfg(target_os="linux")]
    let mut overlap=crate::udp::port_queue::tail::Overlap::new();
    let mut deadline = Instant::now();
    let mut scratch = Vec::new();
    let mut inbox_batches:Vec<Vec<Vec<NetEv>>>=(0..ios.len()).map(|_|Vec::new()).collect();
    let mut samples = Vec::<[u64; 7]>::with_capacity(100);
    let (mut candidates, mut bytes) = (0, 0);
    while !crate::training::requested() {
        let start = Instant::now();
        let mut input_events=0;
        for (io,batches) in ios.iter().zip(&mut inbox_batches) {
            io.inbox.lock().unwrap().take(&mut scratch,batches);
            input_events+=scratch.len();
            for ev in scratch.drain(..) { w.event(ev) }
            for batch in batches.iter_mut(){
                input_events+=batch.len();
                for ev in batch.drain(..){w.event(ev);}
            }
        }
        // Process closes and generation changes before retrying older work.
        w.retry_inputs();
        if w.tick%20==0&&w.delayed.refused!=0{
            eprintln!("delayed_input tick={} refused={} queued={} payload={}",w.tick,
                std::mem::take(&mut w.delayed.refused),w.delayed.rows.len(),w.delayed.heap);
        }
        let input_done = Instant::now();
        w.current.input_events=input_events;
        w.current.input_us=micros(input_done-start);
        w.simulate();
        let sim_done = Instant::now();
        // A second survey is opened only at fanout commit. Joins between
        // this reduction and the next rebuild start with a single history.
        w.grid.select_survey_order(w.survey_phases.needs_bands);
        if let Some(spatial)=w.spatial_index.as_ref(){
            let slots=w.live_slots.as_mut().map(LiveSlots::sorted);
            w.grid.rebuild_indexed(&w.players,&w.cold,slots,spatial);
        }else if let Some(live)=w.live_slots.as_mut(){w.grid.rebuild_live(&w.players,&w.cold,live.sorted());}
        else{w.grid.rebuild(&w.players,&w.cold);}
        // A late, owned tail may overlap input, simulation and grid rebuild.
        // Finish every previous receipt before feedback, routing, residency
        // changes or publishing any new tick. Charge service to its own tick.
        #[cfg(target_os="linux")]
        let prep={
            let prep=micros(start.elapsed());
            if overlap.retire(){
                if let Some(ports)=crate::udp::port_queue::sample(){
                    w.current.service(w.tick.wrapping_sub(1),ports);
                }
            }
            prep
        };
        if w.current.enabled&&w.tick%1200==1196{
            let mut preview=w.big.clone();
            preview.advance(&w.map);
            w.current.preview=Some((preview.x,preview.y));
        }
        let live=w.players.len()-w.free.len();
        w.current.population(live,w.tick);
        let profile=w.current.plan(w.grid.positions(),w.tick,deadline,micros(start.saturating_duration_since(deadline)),w.big.x,w.big.y);
        w.spatial_workers.profile(profile);
        let forecast=w.current.convergence(w.tick,live);
        w.grid.convergence(forecast.is_some());
        w.grid.prepare_shared(w.tick);
        let grid_done = Instant::now();
        #[cfg(target_os="linux")]
        let tail=overlap.window(deadline,prep,w.current.predict_sends(forecast,
            micros(grid_done.saturating_duration_since(deadline))));
        #[cfg(not(target_os="linux"))]
        let tail=None;
        let (b, c) = w.fanout(&stats,tail);
        if let Some(spatial)=w.spatial_index.as_mut(){spatial.finish_tick();}
        let fan_done = Instant::now();
        bytes += b;
        candidates += c;
        for io in &ios { io.tick_flush() }
        w.tick += 1;
        let done = Instant::now();
        w.current.overrun=done.saturating_duration_since(deadline)>=Duration::from_millis(50);
        w.meter.work(micros(done-start));
        samples.push([
            micros(input_done - start),
            micros(sim_done - input_done),
            micros(grid_done - sim_done),
            micros(fan_done - grid_done),
            micros(done - fan_done),
            micros(done - start),
            micros(start.saturating_duration_since(deadline)),
        ]);
        if samples.len() == 100 {
            let mut p95 = [0; 7];
            let mut p99 = [0; 7];
            let mut values = [0; 100];
            for stage in 0..7 {
                for (i, s) in samples.iter().enumerate() { values[i] = s[stage]; }
                values.sort_unstable();
                p95[stage] = values[94];
                p99[stage] = values[98];
            }
            let overruns = samples.iter().filter(|s| s[5] > 50_000).count();
            eprintln!(
                "tick {} online {} fanout p99 {}us candidates/tick {} bytes/player/s {} tx drops {} work p95/p99 {}/{}us input/sim/grid/wake p99 {}/{}/{}/{}us schedule_late p99 {}us work_overruns {}/100",
                w.tick, w.ids.len(), p99[3], candidates / 100,
                bytes / 5 / w.ids.len().max(1) as u64, stats.tx_drops.load(Ordering::Relaxed),
                p95[5], p99[5], p99[0], p99[1], p99[2], p99[4], p99[6], overruns
            );
            w.meter.report(w.tick);
            #[cfg(target_os="linux")]
            overlap.report(w.tick);
            samples.clear();
            bytes = 0;
            candidates = 0;
        }
        deadline += Duration::from_millis(50);
        std::thread::sleep(deadline.saturating_duration_since(Instant::now()));
    }
    crate::udp::finish_pending_ticks();
    #[cfg(target_os="linux")]
    {
        if overlap.retire(){
            if let Some(ports)=crate::udp::port_queue::sample(){
                w.current.service(w.tick.wrapping_sub(1),ports);
            }
        }
        crate::udp::port_queue::stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net::ConnShared;
    #[test]
    fn pending_deadlines_match_scan_for_replacement_close_and_tick_wrap(){
        let mut a=PendingHandshakes::new(false);
        let mut b=PendingHandshakes::new(true);
        let mut rng=SplitMix64(0x5e44);
        let mut peers=Vec::new();
        let mut tick=u32::MAX-1000;
        for step in 0..2000{
            tick=tick.wrapping_add(1);
            for _ in 0..rng.below(8){
                let conn=rng.below(300);
                if rng.below(3)==0{
                    let x=a.remove(&conn);let y=b.remove(&conn);
                    assert_eq!(x.map(|(_,t)|t),y.map(|(_,t)|t));
                }else{
                    let x=Arc::new(ConnShared{out:Default::default(),kill:Default::default()});
                    let y=Arc::new(ConnShared{out:Default::default(),kill:Default::default()});
                    a.insert(conn,Peer::Tcp(x.clone()),tick);
                    b.insert(conn,Peer::Tcp(y.clone()),tick);
                    peers.push((x,y));
                }
            }
            if tick%20==0{
                a.expire(tick);b.expire(tick);
                assert_eq!(a.entries.len(),b.entries.len(),"step={step}");
                for (conn,(_,at)) in &a.entries{assert_eq!(b.entries.get(conn).map(|e|e.1),Some(*at));}
                for (x,y) in &peers{
                    assert_eq!(x.kill.load(Ordering::Relaxed),y.kill.load(Ordering::Relaxed));
                }
                if let Some(index)=&b.opened{assert_eq!(index.len(),b.entries.len());}
            }
        }
    }

    #[test]
    fn event_spatial_grid_matches_scan_with_turns_boundaries_and_reuse(){
        for mode in [spatial_index::Mode::Event,spatial_index::Mode::Horizon]{
            let mut w=World::new(42,TerrainMap::open());
            w.spatial_index=Some(SpatialIndex::new(mode));
            w.sim_iteration=SimIteration::Active;
            w.simd_movement=false;
            w.movement=crate::movement::Movement::Specialized;
            let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
            for conn in 1..=96u32{w.join(conn,peer.clone(),format!("E{conn}"));}
            let mut a=Grid::default();let mut b=Grid::default();
            for g in [&mut a,&mut b]{
                g.force_record("incremental");g.force_persistent_lookup();g.force_dirty_rows(true);
                g.force_shared(0);g.force_group_aoi(0);g.force_tile_aoi(0);
                assert!(g.force_membership("mask"));
            }
            a.force_incremental("reference");b.force_incremental("reuse");
            let mut va=View::default();let mut vb=View::default();
            for tick in 0..72u32{
                w.tick=tick;
                if tick==20{
                    w.event(NetEv::Close{conn:12});
                    w.join(1000,peer.clone(),"Replacement".into());
                }
                if tick==37{w.event(NetEv::Close{conn:25});}
                if tick==48{w.join(1001,peer.clone(),"Later".into());}
                if tick==4||tick==12||tick==28||tick==52||tick==60{
                    for slot in 0..w.players.len(){
                        if w.players[slot].is_none(){continue;}
                        let (dx,dy)=match tick{
                            4=>(1.,0.),12=>(-1.,0.125),28=>(0.,0.),
                            52=>(0.,-1.),_ =>(0.,0.)
                        };
                        if slot%3==0{w.handle(slot,CMsg::Move{seq:tick,dx,dy});}
                    }
                }
                w.simulate();
                let spatial=w.spatial_index.as_ref().unwrap();
                for (slot,p) in w.players.iter().enumerate(){
                    assert_eq!(spatial.base_cell(slot),p.as_ref().map(|p|crate::view::base_cell(p.x,p.y)));
                    assert_eq!(w.current.slot_cell(slot),p.as_ref().map(|p|TerrainMap::cell_of(p.x,p.y)));
                }
                a.rebuild(&w.players,&w.cold);b.rebuild_indexed(&w.players,&w.cold,None,spatial);
                assert_eq!(a.wire.as_slice(),b.wire.as_slice(),"mode={mode:?} tick={tick}");
                let p=w.players[0].as_ref().unwrap();
                va.events.clear();vb.events.clear();
                assert_eq!(va.build(0,p,&w.cold,&a,tick),vb.build(0,p,&w.cold,&b,tick));
                assert_eq!(va.events,vb.events);
                assert_eq!(va.runs,vb.runs);
                assert_eq!(va.tail,vb.tail);
                w.spatial_index.as_mut().unwrap().finish_tick();
            }
            assert!(b.event_reuses()>0);
            if mode==spatial_index::Mode::Horizon{assert!(w.spatial_index.as_ref().unwrap().skipped()>0);}
        }
    }

    #[test]
    fn live_slots_cache_is_sorted_and_tracks_join_close_and_reuse() {
        let mut live=LiveSlots::default();
        for slot in [8193,65,64,0,63,255,1] {live.set(slot,true);}
        assert_eq!(live.sorted(),&[0,1,63,64,65,255,8193]);
        assert!(!live.dirty);
        live.set(65,true);live.set(2,false);
        assert!(!live.dirty);
        live.set(8193,false);live.set(64,false);
        assert_eq!(live.words.len(),4);
        assert_eq!(live.sorted(),&[0,1,63,65,255]);
        live.set(64,true);assert_eq!(live.sorted(),&[0,1,63,64,65,255]);
    }
    #[test]
    fn lazy_incremental_reuses_only_exact_structure_with_moves_churn_and_parallel_publication(){
        for lookup in ["binary","direct","bitmap","persistent"]{
            for membership in ["lanes","mask","grouped","word","word-runs"]{
                let mut w=World::new(42,TerrainMap::open());
                w.live_slots=Some(LiveSlots::default());
                let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
                for conn in 1..=160u32{w.join(conn,peer.clone(),format!("Test{conn}"));}
                let mut grids:Vec<Grid>=(0..4).map(|_|Grid::default()).collect();
                let mut supported=true;
                for (i,mode) in ["reference","lazy","reuse","reuse"].into_iter().enumerate(){
                    grids[i].force_record("incremental");
                    grids[i].force_incremental(mode);
                    grids[i].force_lookup(lookup);
                    grids[i].force_dirty_rows(i==3);
                    grids[i].force_word_run_layout(i==3);
                    grids[i].force_info_cache(true);
                    grids[i].force_parallel(if i>=2{1}else{0});
                    supported&=grids[i].force_membership(membership);
                }
                if !supported{continue;}
                let mut views:Vec<View>=(0..4).map(|_|View::default()).collect();
                let mut old_snapshots=Vec::new();
                // Identity/cardinality changes: close+join keeps count;
                // pure close lowers count; later join grows it.
                for tick in 0..10u32{
                    if tick==3{w.event(NetEv::Close{conn:2});w.join(1000,peer.clone(),"New1000".into());}
                    if tick==6{w.event(NetEv::Close{conn:3});}
                    if tick==8{w.join(1001,peer.clone(),"New1001".into());}
                    for p in w.players.iter_mut().flatten(){
                        let change=if tick>=5&&p.id%7==0{25.}else{0.};
                        p.x=5001.+(p.id%5) as f32*25.+tick as f32/8.+change;
                        p.y=5001.+(p.id%3) as f32*25.+tick as f32/16.;
                    }
                    let slots=w.live_slots.as_mut().unwrap().sorted();
                    let mut counts=[0;4];
                    for (i,grid) in grids.iter_mut().enumerate(){
                        if i==0{grid.rebuild(&w.players,&w.cold);}
                        else{grid.rebuild_live(&w.players,&w.cold,slots);}
                        views[i].events.clear();
                        counts[i]=views[i].build(0,w.players[0].as_ref().unwrap(),&w.cold,grid,tick);
                    }
                    assert_eq!(counts,[counts[0];4]);
                    for i in 1..4{
                        assert_eq!(grids[0].wire.as_slice(),grids[i].wire.as_slice());
                        assert_eq!(views[0].events,views[i].events,"lookup={lookup} membership={membership} tick={tick}");
                        assert_eq!(views[0].runs,views[i].runs);
                        assert_eq!(views[0].tail,views[i].tail);
                    }
                    assert_eq!(grids[1].structural_reuses(),0);
                    if tick==1{assert_eq!(grids[2].structural_reuses(),1);}
                    if tick==3{assert_eq!(grids[2].structural_reuses(),2);}
                    if tick%2==0{
                        let expected=grids[2].wire.to_vec();
                        old_snapshots.push((grids[2].wire.publish(),expected));
                    }
                    for (snapshot,expected) in &old_snapshots{assert_eq!(snapshot.as_slice(),expected.as_slice());}
                }
                assert_eq!(grids[2].structural_reuses(),5);
                assert_eq!(grids[3].structural_reuses(),5);
                assert_eq!(grids[3].dirty_publications(),if lookup=="persistent"{4}else{0});
                if membership=="word-runs"{
                    if lookup=="persistent"{assert!(grids[3].word_rows_rebuilt()<5*1600);}
                    else{assert_eq!(grids[3].word_rows_rebuilt(),5*1600);}
                }else{assert_eq!(grids[3].word_rows_rebuilt(),0);}
            }
        }
    }

    #[test]
    fn live_grid_gather_matches_scan_across_record_modes_and_churn() {
        let mut w=World::new(42,TerrainMap::open());
        w.live_slots=Some(LiveSlots::default());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        for conn in 1..=200u32 {w.join(conn,peer.clone(),format!("Test{conn}"));}
        let mut scan:Vec<Grid>=(0..4).map(|_|Grid::default()).collect();
        let mut indexed:Vec<Grid>=(0..4).map(|_|Grid::default()).collect();
        for (i,mode) in ["full","compact","packed","incremental"].into_iter().enumerate(){
            scan[i].force_record(mode);indexed[i].force_record(mode);
            scan[i].force_hierarchical();indexed[i].force_hierarchical();
        }
        for tick in 0..12u32 {
            if tick==0 {for conn in (1..=200u32).step_by(2){w.event(NetEv::Close{conn});}}
            else if tick%2==1{w.join(1000+tick,peer.clone(),format!("New{tick}"));}
            else{w.event(NetEv::Close{conn:tick});}
            for p in w.players.iter_mut().flatten() {
                p.x=5000.+(p.id%11) as f32*7.+tick as f32;
                p.y=5000.+(p.id%9) as f32*5.;
            }
            if tick==9 {if let Some(p)=w.players.iter_mut().flatten().next(){p.id=1<<24;}}
            let slots=w.live_slots.as_mut().unwrap().sorted();
            let expected:Vec<_>=w.players.iter().enumerate().filter_map(|(i,p)|p.as_ref().map(|_|i)).collect();
            assert_eq!(slots,expected.as_slice());
            for (a,b) in scan.iter_mut().zip(&mut indexed) {
                a.rebuild(&w.players,&w.cold);
                b.rebuild_live(&w.players,&w.cold,slots);
                assert_eq!(a.wire.as_slice(),b.wire.as_slice());
            }
        }
    }

    #[test]
    fn world_indexes_match_hash_under_collisions_replacement_and_churn() {
        for mode in [WorldIndexMode::Paged,WorldIndexMode::Flat] {
            let mut reference=HashMap::new();
            let mut index=SlotIndex::new(mode);
            let mut rng=SplitMix64(623);
            let keys=[0,1,255,256,65535,65536,262144,262145,u32::MAX-1,u32::MAX];
            for step in 0..20000 {
                let key=if step%3==0{keys[rng.below(keys.len() as u32) as usize]}
                    else{rng.below(1024)+rng.below(16)*262144};
                let value=if step%19==0{usize::MAX}else if step%17==0{u32::MAX as usize}
                    else{rng.below(20000) as usize};
                match step%5 {
                    0|1|2=>assert_eq!(index.insert(key,value),reference.insert(key,value)),
                    3=>assert_eq!(index.remove(&key),reference.remove(&key)),
                    _=>assert_eq!(index.get(&key),reference.get(&key).copied()),
                }
                assert_eq!(index.len(),reference.len());
                for &k in &keys {assert_eq!(index.get(&k),reference.get(&k).copied());}
            }
            for (&key,&value) in &reference {assert_eq!(index.get(&key),Some(value));}
            for (key,value) in reference {assert_eq!(index.remove(&key),Some(value));}
            assert_eq!(index.len(),0);
            match index {
                SlotIndex::Paged(m)=>{assert!(m.pages.iter().all(Option::is_none));assert!(m.overflow.is_empty());}
                SlotIndex::Flat(m)=>{assert!(m.entries.iter().all(|&e|e==0));assert!(m.overflow.is_empty());}
                _=>unreachable!(),
            }
        }
    }
    #[test]
    fn world_index_reconnect_does_not_alias_old_connection_or_player() {
        for mode in [WorldIndexMode::Hash,WorldIndexMode::Paged,WorldIndexMode::Flat] {
            let mut w=World::new(42,TerrainMap::open());
            w.conn=SlotIndex::new(mode);w.ids=SlotIndex::new(mode);
            let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
            w.join(1,peer.clone(),"Old".into());
            let slot=w.conn.get(&1).unwrap();
            let old_id=w.players[slot].as_ref().unwrap().id;
            w.event(NetEv::Close{conn:1});
            w.join(262145,peer.clone(),"New".into());
            assert_eq!(w.conn.get(&262145),Some(slot));
            assert_eq!(w.conn.get(&1),None);
            assert_eq!(w.ids.get(&old_id),None);
            let new_id=w.players[slot].as_ref().unwrap().id;
            assert_eq!(w.ids.get(&new_id),Some(slot));
            w.event(NetEv::Msg{conn:1,msg:CMsg::Move{seq:99,dx:0.,dy:0.}});
            assert_eq!(w.players[slot].as_ref().unwrap().seq,0);
            assert_eq!(w.ids.len(),1);
        }
    }

    #[test]
    fn chat_grid_checks_actual_layer_range_and_stale_slots_and_caps_crowds(){
        let mut w=World::new(42,TerrainMap::open());
        for id in 1..=32{
            w.join(id,Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()})),format!("Test{id}"));
            let p=w.players[(id-1) as usize].as_mut().unwrap();p.x=1000.+id as f32;p.y=1000.;p.layer=0;
        }
        w.grid.rebuild(&w.players,&w.cold);
        assert_eq!(w.grid.chat_near(&w.players,1,1001.,1000.,1),(2..=25).collect::<Vec<_>>());
        w.players[1].as_mut().unwrap().layer=2;
        w.players[2].as_mut().unwrap().x=1101.01;
        w.players[3].as_mut().unwrap().id=99;
        let list=w.grid.chat_near(&w.players,1,1001.,1000.,1);
        assert_eq!(list.len(),24);assert!(!list.contains(&2)&&!list.contains(&3)&&!list.contains(&4)&&!list.contains(&99));
        assert_eq!(w.grid.chat_near(&w.players,1,1001.,1000.,2),vec![2]);
        assert!(w.grid.chat_near(&w.players,1,5000.,5000.,0).is_empty());
    }
    #[test]
    fn wide_aoi_matches_view_events_and_runs_in_all_membership_modes(){
        let mut w=World::new(42,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        let mut rng=SplitMix64(517);
        for id in 0..768u32{
            w.join(id,peer.clone(),format!("Test{id}"));
        }
        for mode in ["lanes","mask","grouped","word","word-runs"]{
            if !w.grid.force_membership(mode){continue;}
            for bounds in 0..3 {
                match bounds{0=>w.grid.force_cell_bounds(false),1=>w.grid.force_cell_bounds(true),_=>w.grid.force_subcell_bounds()}
                w.grid.force_shared(0);w.grid.force_group_aoi(0);
                let mut views:Vec<View>=(0..3).map(|_|View::default()).collect();
                for tick in 0..16u32{
                    for (i,p) in w.players.iter_mut().enumerate(){
                        let p=p.as_mut().unwrap();
                        p.x=if i<600{5000.+(i%13) as f32/8.}else{5000.+rng.below(33001) as f32/100.-165.};
                        p.y=if i<600{5000.+(i%17) as f32/8.}else{5000.+rng.below(33001) as f32/100.-165.};
                    }
                    let p=w.players[0].as_mut().unwrap();
                    p.x=5000.+(tick%4) as f32*25.;p.y=5000.+(tick%3) as f32*25.;
                    w.grid.rebuild(&w.players,&w.cold);
                    let mut counts=[0;3];
                    for (i,batch) in [0,32,64].into_iter().enumerate(){
                        w.grid.force_aoi_batch(batch);
                        views[i].events.clear();
                        w.grid.force_state_count(i!=0);
                        counts[i]=views[i].build(0,w.players[0].as_ref().unwrap(),&w.cold,&w.grid,tick);
                        if i!=0 {
                            assert_eq!(views[i].state_count,views[i].runs.iter().map(|r|r.len()).sum::<usize>());
                        }
                    }
                    assert_eq!(counts,[counts[0];3]);
                    for i in 1..3{
                        assert_eq!(views[0].events,views[i].events,"mode={mode} bounds={bounds} tick={tick}");
                        assert_eq!(views[0].runs,views[i].runs);
                        assert_eq!(views[0].tail,views[i].tail);
                    }
                }
            }
        }
    }

    #[test]
    fn grouped_geometry_preserves_noncoincident_viewers_and_hysteresis() {
        let mut w=World::new(42,TerrainMap::open());
        // Tile plans precede grouped geometry and can reorder STATE runs.
        w.grid.force_tile_aoi(0);
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        for id in 0..160u32 {
            w.join(id,peer.clone(),format!("Test{id}"));
            let p=w.players[id as usize].as_mut().unwrap();
            p.x=5002.+(id%7) as f32*25.;p.y=5002.+(id%3) as f32*25.;
        }
        for mode in ["lanes","mask","grouped","word","word-runs"] {
            if !w.grid.force_membership(mode){continue;}
            for bounds in 0..3 {
                match bounds{0=>w.grid.force_cell_bounds(false),1=>w.grid.force_cell_bounds(true),_=>w.grid.force_subcell_bounds()}
                w.grid.force_shared(0);
                let mut exact:Vec<_>=(0..12).map(|_|View::default()).collect();
                let mut cached:Vec<_>=(0..12).map(|_|View::default()).collect();
                for tick in 0..12u32 {
                    for (i,p) in w.players.iter_mut().enumerate() {
                        let p=p.as_mut().unwrap();
                        if i<12 {
                            // Twelve different real positions in one
                            // query-window class; change class over time.
                            p.x=5002.+(tick%3) as f32*25.+i as f32/32.;
                            p.y=5002.+(tick%2) as f32*25.+i as f32/64.;
                        }else {
                            // Subjects cross 50/150/155 boundaries while
                            // each viewer's old known set can differ.
                            let d=match i%4{0=>50.,1=>150.,2=>155.,_=>25.};
                            p.x=5002.+(tick%3) as f32*25.+d+(i%11) as f32/8.-tick as f32/16.;
                            p.y=5002.+(tick%2) as f32*25.+(i%5) as f32/4.;
                        }
                    }
                    w.grid.force_group_aoi(0);
                    w.grid.rebuild(&w.players,&w.cold);
                    let mut counts=[0usize;12];
                    for i in 0..12 {
                        exact[i].events.clear();
                        counts[i]=exact[i].build(i,w.players[i].as_ref().unwrap(),&w.cold,&w.grid,tick);
                    }
                    w.grid.force_group_aoi(2);w.grid.prepare_shared(tick);
                    assert!(w.grid.group_plan_count()>0);
                    for i in 0..12 {
                        cached[i].events.clear();
                        let got=cached[i].build(i,w.players[i].as_ref().unwrap(),&w.cold,&w.grid,tick);
                        assert_eq!(got,counts[i]);
                        assert_eq!(cached[i].events,exact[i].events,"mode={mode} bounds={bounds} tick={tick} viewer={i}");
                        assert_eq!(cached[i].runs,exact[i].runs);
                        assert_eq!(cached[i].tail,exact[i].tail);
                    }
                }
            }
        }
    }

    #[test]
    fn wire_delta_matches_full_refresh_with_flags_movement_and_churn(){
        let mut w=World::new(42,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        for i in 1..=256u32{w.join(i,peer.clone(),format!("W{i}"));}
        let mut a=Grid::default();let mut b=Grid::default();
        for g in [&mut a,&mut b]{
            g.force_record("incremental");g.force_incremental("reuse");
            g.force_persistent_lookup();g.force_dirty_rows(true);
            g.force_info_cache(true);g.force_parallel(0);
            g.force_shared(0);g.force_group_aoi(0);g.force_tile_aoi(0);
            assert!(g.force_membership("mask"));
        }
        a.force_wire_reuse(false);b.force_wire_reuse(true);
        let mut old:Vec<(Arc<Vec<[u8;13]>>,Vec<[u8;13]>)>=Vec::new();
        let mut va=View::default();let mut vb=View::default();
        for tick in 0..32u32{
            if tick==11{
                w.event(NetEv::Close{conn:31});
                w.join(1000,peer.clone(),"Replacement".into());
            }
            if tick==18{w.event(NetEv::Close{conn:40});}
            for (i,p) in w.players.iter_mut().enumerate(){
                let Some(p)=p else{continue;};
                p.x=5001.+(i%7) as f32;
                p.y=5001.+(i%3) as f32;
                if tick>=7&&i%5==0{p.x+=0.5;}
                if tick>=14&&i%7==0{p.x+=25.;}
                p.layer=if tick>=9{(i%4) as u8}else{0};
                p.role=if tick>=21&&i%4==0{1}else{0};
                p.ferry=tick>=23&&i%3==0;
                p.seq=tick; // seq is not a STATE-record field
            }
            a.rebuild(&w.players,&w.cold);b.rebuild(&w.players,&w.cold);
            assert_eq!(a.wire.as_slice(),b.wire.as_slice(),"tick={tick}");
            va.events.clear();vb.events.clear();
            let viewer=w.players[0].as_ref().unwrap();
            assert_eq!(va.build(0,viewer,&w.cold,&a,tick),vb.build(0,viewer,&w.cold,&b,tick));
            assert_eq!(va.events,vb.events);assert_eq!(va.runs,vb.runs);assert_eq!(va.tail,vb.tail);
            let current=b.wire.publish();
            if tick==1{assert!(Arc::ptr_eq(&old[0].0,&current));}
            for (snapshot,expected) in &old{
                assert_eq!(snapshot.as_slice(),expected.as_slice());
            }
            if tick%2==0{old.push((current,a.wire.to_vec()));}
        }
        assert!(b.wire_quiet_reuses()>0);
    }

    #[test]
    fn dense_wire_suffix_matches_restart_with_movement_flags_and_live_readers(){
        let mut w=World::new(42,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        for i in 1..=768u32{w.join(i,peer.clone(),format!("D{i}"));}
        let mut a=Grid::default();let mut b=Grid::default();
        for g in [&mut a,&mut b]{
            g.force_record("incremental");g.force_incremental("reuse");
            g.force_persistent_lookup();g.force_dirty_rows(true);
            g.force_info_cache(true);g.force_parallel(0);g.force_wire_reuse(true);
            g.force_shared(0);g.force_group_aoi(0);g.force_tile_aoi(0);
            assert!(g.force_membership("mask"));
        }
        a.force_wire_dense_suffix(false);b.force_wire_dense_suffix(true);
        let mut va=View::default();let mut vb=View::default();
        let mut old:Vec<(Arc<Vec<[u8;13]>>,Vec<[u8;13]>)>=Vec::new();
        for tick in 0..8u32{
            for (i,p) in w.players.iter_mut().enumerate(){
                let p=p.as_mut().unwrap();
                p.x=5001.+(i%7) as f32;
                p.y=5001.+(i%3) as f32;
                // Tick 1 is unchanged. Tick 2 changes a sparse set.
                // Tick 3 crosses the dense threshold with positions;
                // tick 4 changes flags while positions remain fixed.
                if tick==2&&i%32==0{p.x+=0.125;}
                if tick>=3{p.x+=0.25;}
                // Physical anchoring no longer changes the visual mode.
                // A fishing role changes the actual wire flags on every row.
                p.role=u8::from(tick>=4);
                if tick>=5&&i%2==0{p.y+=0.25;}
                p.seq=tick;
            }
            let before=b.wire_dense_prefix_rows();
            a.rebuild(&w.players,&w.cold);b.rebuild(&w.players,&w.cold);
            assert_eq!(a.wire.as_slice(),b.wire.as_slice(),"tick={tick}");
            if (3..=5).contains(&tick){
                assert!(b.wire_dense_prefix_rows()-before>=193);
            }else{assert_eq!(b.wire_dense_prefix_rows(),before);}
            let viewer=w.players[0].as_ref().unwrap();
            va.events.clear();vb.events.clear();
            assert_eq!(va.build(0,viewer,&w.cold,&a,tick),vb.build(0,viewer,&w.cold,&b,tick));
            assert_eq!(va.events,vb.events);assert_eq!(va.runs,vb.runs);assert_eq!(va.tail,vb.tail);
            let current=b.wire.publish();
            if tick==1{assert!(Arc::ptr_eq(&old[0].0,&current));}
            for (snapshot,expected) in &old{assert_eq!(snapshot.as_slice(),expected.as_slice());}
            if tick%2==0{old.push((current,a.wire.to_vec()));}
        }
        assert!(b.wire_quiet_reuses()>0);
        assert!(b.wire_dense_prefix_rows()>=3*193);
    }

    #[test]
    fn geometry_delta_and_bulk_replay_match_full_cache_through_churn(){
        let mut w=World::new(42,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        for i in 1..=256u32{w.join(i,peer.clone(),format!("D{i}"));}
        let mut a=Grid::default();let mut b=Grid::default();
        for g in [&mut a,&mut b]{
            g.force_record("incremental");g.force_incremental("reuse");
            g.force_persistent_lookup();g.force_dirty_rows(true);g.force_wire_reuse(true);g.force_parallel(0);
            g.force_shared(0);g.force_group_aoi(0);g.force_tile_aoi(4);
            g.force_tile_bulk(true);g.force_tile_state_order(true);
            g.force_tile_symmetric(false);g.force_tile_horizon("off");
            g.force_tile_preparation(true);g.force_state_count(true);
            assert!(g.force_membership("mask"));g.force_partial_reuse();
        }
        a.force_geometry_delta(false);a.force_bulk_replay(false);a.force_tile_extent_delta(false);
        a.force_tile_extent_lookup(false);
        b.force_geometry_delta(true);b.force_bulk_replay(true);b.force_tile_extent_delta(true);
        b.force_tile_extent_lookup(true);
        let mut va:Vec<_>=(0..16).map(|_|View::default()).collect();
        let mut vb:Vec<_>=(0..16).map(|_|View::default()).collect();
        for tick in 0..36u32{
            if tick==19{w.event(NetEv::Close{conn:250});}
            if tick==25{w.event(NetEv::Close{conn:31});w.join(1000,peer.clone(),"Replacement".into());}
            for (i,p) in w.players.iter_mut().enumerate(){
                let Some(p)=p else{continue;};
                let local=i<224;
                p.x=if local{5001.+(i%8) as f32}else{9001.+(i%8) as f32};
                p.y=if local{5001.}else{9001.};
                if i==60&&tick>=13{p.x+=0.25;}
                if !local&&tick>=17{p.x+=25.;}
                if tick>=30&&i%2==0{p.y+=0.5;} // dense refresh fallback
                p.layer=if tick>=10{1}else{0};
                p.seq=tick;
            }
            for g in [&mut a,&mut b]{g.rebuild(&w.players,&w.cold);g.prepare_shared(tick);}
            assert_eq!(a.neighborhood_revision(5000.,5000.),b.neighborhood_revision(5000.,5000.));
            assert_eq!(a.neighborhood_revision(9000.,9000.),b.neighborhood_revision(9000.,9000.));
            for i in 0..16{
                let p=w.players[i].as_ref().unwrap();
                va[i].events.clear();vb[i].events.clear();
                assert_eq!(va[i].build(i,p,&w.cold,&a,tick),vb[i].build(i,p,&w.cold,&b,tick));
                assert_eq!(va[i].events,vb[i].events,"events tick={tick} slot={i}");
                assert_eq!(va[i].runs,vb[i].runs);assert_eq!(va[i].tail,vb[i].tail);
                assert_eq!(va[i].state_count,vb[i].state_count);
            }
        }
        assert!(b.geometry_delta_publications()>0);
        assert!(b.tile_extent_rows_scanned()<a.tile_extent_rows_scanned());
        assert!(vb.iter().map(|v|v.reuse_hits).sum::<usize>()>0);
    }

    #[test]
    fn stationary_membership_reuses_local_runs_and_rebases_distant_changes(){
        for common in [false,true]{
            let mut w=World::new(42,TerrainMap::open());
            let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
            for i in 0..256u32{w.join(i+1,peer.clone(),format!("R{i}"));}
            let mut a=Grid::default();let mut b=Grid::default();
            for g in [&mut a,&mut b]{
                g.force_record("incremental");g.force_incremental("reuse");
                g.force_persistent_lookup();g.force_dirty_rows(true);
                g.force_shared(0);g.force_group_aoi(0);g.force_tile_aoi(4);
                g.force_tile_bulk(true);g.force_tile_state_order(common);
                g.force_tile_symmetric(false);g.force_tile_horizon("off");
                g.force_tile_preparation(true);g.force_state_count(true);
                assert!(g.force_membership("mask"));
            }
            a.force_view_reuse(false);b.force_partial_reuse();
            let mut va:Vec<_>=(0..32).map(|_|View::default()).collect();
            let mut vb:Vec<_>=(0..32).map(|_|View::default()).collect();
            let mut quiet_revision=0;
            for tick in 0..40u32{
                if tick==18{
                    // A distant close changes sorted row offsets but
                    // must not invalidate the local membership plans.
                    w.event(NetEv::Close{conn:241});
                }
                if tick==24{
                    // A local identity change does invalidate all
                    // relevant cached geometry before INFO/LEAVE.
                    w.event(NetEv::Close{conn:100});
                    w.join(1000,peer.clone(),"NewLocal".into());
                }
                for (i,row) in w.players.iter_mut().enumerate(){
                    let Some(p)=row else{continue;};
                    p.x=if i<64{5001.+(i%5) as f32}
                        else if i<128{5050.+(i%9) as f32}
                        else if i<192{5147.+(i%11) as f32}
                        else if i<224{1000.+(tick%12) as f32*25.}
                        else{9000.+(tick%9) as f32*25.};
                    p.y=if i<192{5001.+(i%7) as f32/4.}
                        else if i<224{1000.+(tick%4) as f32*25.}
                        else{9000.-(tick%4) as f32*25.};
                    if tick>=30&&i==42{p.x+=50.;}
                    p.layer=((i as u32+tick)%4) as u8;
                    p.seq=tick; // live wire/tail must never be cached
                }
                a.rebuild(&w.players,&w.cold);b.rebuild(&w.players,&w.cold);
                a.prepare_shared(tick);b.prepare_shared(tick);
                if tick==0{quiet_revision=b.neighborhood_revision(5000.,5000.);}
                if (1..24).contains(&tick){assert_eq!(b.neighborhood_revision(5000.,5000.),quiet_revision);}
                if tick==24{assert_ne!(b.neighborhood_revision(5000.,5000.),quiet_revision);}
                for i in 0..32{
                    let p=w.players[i].as_ref().unwrap();
                    va[i].events.clear();vb[i].events.clear();
                    // Existing reliable event bytes must survive cache hits.
                    va[i].events.extend_from_slice(&[1,2,3]);vb[i].events.extend_from_slice(&[1,2,3]);
                    let ca=va[i].build(i,p,&w.cold,&a,tick);
                    let cb=vb[i].build(i,p,&w.cold,&b,tick);
                    assert_eq!(ca,cb,"common={common} tick={tick} viewer={i}");
                    assert_eq!(va[i].events,vb[i].events);
                    assert_eq!(va[i].runs,vb[i].runs);
                    assert_eq!(va[i].tail,vb[i].tail);
                    assert_eq!(va[i].state_count,vb[i].state_count);
                }
                if tick==16{assert!(vb.iter().any(|v| v.partial_counts().0 > 0));}
                if tick==16{assert!(vb.iter().map(|v|v.reuse_hits).sum::<usize>()>0);}
            }
        }
    }

    #[test]
    fn moving_lane_in_a_dense_cell_repairs_one_word_and_reuses_its_neighbors() {
        let mut world = World::new(53,TerrainMap::open());
        let peer = Peer::Tcp(Arc::new(ConnShared { out: Default::default(), kill: Default::default() }));
        for conn in 1..=384 {
            world.join(conn,peer.clone(),format!("W{conn}"));
        }
        let mut scalar = Grid::default();
        let mut cached = Grid::default();
        for grid in [&mut scalar,&mut cached] {
            grid.force_shared(0);
            grid.force_group_aoi(0);
            grid.force_tile_aoi(4);
            grid.force_tile_bulk(true);
            grid.force_tile_symmetric(false);
            grid.force_tile_horizon("off");
            grid.force_state_count(true);
        }
        scalar.force_view_reuse(false);
        cached.force_partial_reuse();
        // Repeated positions otherwise take the representative path before
        // the per-word cache whose hits this test checks.
        cached.force_tile_hybrid(false);
        let (mut a,mut b)=(View::default(),View::default());
        let mut hit_after_move = false;
        let mut known = std::collections::BTreeSet::new();
        for tick in 0..24 {
            if tick == 11 {
                world.event(NetEv::Close { conn: 26 });
                world.join(2000,peer.clone(),"Replacement".into());
            }
            for (slot,p) in world.players.iter_mut().flatten().enumerate() {
                p.x = if slot < 8 { 5001.0 } else { 5050.0 + (slot % 7) as f32 };
                p.y = 5001.0;
                p.layer = ((tick as usize + slot) % 4) as u8;
                if slot == 0 && tick >= 17 { p.x += 25.0; }
                if slot == 27 { p.x = 5149.0 + (tick % 10) as f32; }
                if slot == 24 { p.x = if tick % 2 == 0 {5050.0} else {5054.0}; }
            }
            let p=world.players[0].as_ref().unwrap();
            for (grid,view) in [(&mut scalar,&mut a),(&mut cached,&mut b)] {
                grid.rebuild(&world.players,&world.cold);
                grid.prepare_shared(tick);
                view.events.clear();
                view.build(0,p,&world.cold,grid,tick);
            }
            let previous = known.clone();
            let mut expected = std::collections::BTreeSet::new();
            known.retain(|id: &u32| id % 4 != tick % 4);
            for other in world.players.iter().flatten().filter(|q| q.id != p.id) {
                let dx = other.x - p.x;
                let dy = other.y - p.y;
                let d = dx*dx + dy*dy;
                let visible = if other.id % 4 == tick % 4 {
                    d <= 22500.0 || (previous.contains(&other.id) && d <= 24025.0)
                } else { d <= 2500.0 };
                if visible { expected.insert(other.id); known.insert(other.id); }
            }
            let mut actual = std::collections::BTreeSet::new();
            for row in b.runs.iter().flat_map(|r| r.clone()) {
                let id = u32::from_le_bytes(cached.wire[row][..4].try_into().unwrap());
                assert!(actual.insert(id), "duplicate STATE at tick {tick}");
            }
            assert_eq!(actual,expected);
            let mut joins = std::collections::BTreeSet::new();
            let mut leaves = std::collections::BTreeSet::new();
            for_each_frame(&b.events,|op,body| {
                match op {
                    S_INFO => { assert!(joins.insert(u32::from_le_bytes(body[..4].try_into().unwrap()))); }
                    S_LEAVE => {
                        assert_eq!(body.len(),6+4*usize::from(u16::from_le_bytes(body[4..6].try_into().unwrap())));
                        for bytes in body[6..].chunks_exact(4) {
                            assert!(leaves.insert(u32::from_le_bytes(bytes.try_into().unwrap())));
                        }
                    }
                    _ => panic!("unexpected view event {op}"),
                }
                true
            }).unwrap();
            assert_eq!(joins,known.difference(&previous).copied().collect());
            assert_eq!(leaves,previous.difference(&known).copied().collect());
            assert_eq!(a.events,b.events);
            assert_eq!(a.runs,b.runs);
            assert_eq!(a.state_count,b.state_count);
            assert_eq!(a.tail,b.tail);
            if tick >= 4 && b.partial_counts().0 > 0 { hit_after_move = true; }
        }
        assert!(hit_after_move);
    }

    #[test]
    fn morton_survey_reorders_quiet_cells_without_moving_journal_rows(){
        let mut w=World::new(42,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        let mut index=SpatialIndex::new(spatial_index::Mode::Event);
        for i in 0..64usize{
            w.join(i as u32+1,peer.clone(),format!("M{i}"));
            let p=w.players[i].as_mut().unwrap();
            p.x=5000.+((15-i%16)%4) as f32*6.25;
            p.y=5000.+((15-i%16)/4) as f32*6.25;
            index.join(i,p);
        }
        let mut reference=Grid::default();
        reference.force_record("full");reference.force_survey(true);
        let mut grid=Grid::default();
        grid.force_survey(true);grid.force_record("incremental");
        grid.force_incremental("reuse");grid.force_persistent_lookup();
        let mut view=View::default();
        for tick in 0..12{
            if tick==1{w.players[0].as_mut().unwrap().x=5000.;}
            if tick==3||tick==7{
                index.close(0);
                let p=w.players[0].as_mut().unwrap();
                p.x=if tick==3{5026.}else{5001.};
                index.join(0,p);
            }
            if tick==5{
                index.close(22);
                w.event(NetEv::Close{conn:23});
                w.join(120,peer.clone(),"Again".into());
                let p=w.players[22].as_mut().unwrap();p.x=5001.;p.y=5001.;
                index.join(22,p);
            }
            grid.rebuild_indexed(&w.players,&w.cold,None,&index);
            reference.rebuild(&w.players,&w.cold);
            assert_eq!(grid.wire.as_slice(),reference.wire.as_slice(),"tick={tick}");
            if tick==0{
                let ids:Vec<_>=grid.wire.iter().map(|r|u32::from_le_bytes(r[..4].try_into().unwrap())).collect();
                let first:Vec<_>=[15,31,47,63,14,30,46,62,11,27,43,59].map(|i:usize|w.players[i].as_ref().unwrap().id).to_vec();
                assert_eq!(&ids[..first.len()],&first);
            }
            grid.prepare_shared(tick);
            view.events.clear();
            view.build(0,w.players[0].as_ref().unwrap(),&w.cold,&grid,tick);
            assert_eq!(view.selected_count,63);
            index.finish_tick();
        }
        assert!(grid.event_reuses()>0);
    }

    #[test]
    fn adaptive_order_changes_without_spatial_events_match_a_full_sort(){
        let mut w=World::new(69,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        let mut index=SpatialIndex::new(spatial_index::Mode::Event);
        for i in 0..131usize{
            w.join(i as u32+1,peer.clone(),format!("Q{i}"));
            let p=w.players[i].as_mut().unwrap();
            p.x=5000.+((i*7)%4) as f32*6.25;
            p.y=5000.+((i*5/4)%4) as f32*6.25;
            index.join(i,p);
        }
        let mut grid=Grid::default();
        grid.force_adaptive_survey();grid.force_record("incremental");
        grid.force_incremental("reuse");grid.force_persistent_lookup();
        let mut view=View::default();
        let mut reference=Grid::default();
        reference.force_record("full");
        for tick in 0..12{
            let needed=matches!(tick,2..=4|7..=8);
            grid.select_survey_order(needed);
            if needed{reference.force_split_survey();}else{reference.force_survey(true);}
            // A fixed mode must ignore a conflicting adaptive hint.
            reference.select_survey_order(!needed);
            if tick==4{w.players[7].as_mut().unwrap().x=5001.;}
            grid.rebuild_indexed(&w.players,&w.cold,None,&index);
            reference.rebuild(&w.players,&w.cold);
            assert_eq!(grid.wire.as_slice(),reference.wire.as_slice(),"tick {tick}");
            grid.prepare_shared(tick);
            view.events.clear();
            view.build(0,w.players[0].as_ref().unwrap(),&w.cold,&grid,tick);
            assert_eq!(view.selected_count,130);
            if tick!=0{assert!(view.events.is_empty(),"duplicate INFO at {tick}");}
            index.finish_tick();
        }
        assert!(grid.event_reuses()>0);
    }

    #[test]
    fn morton_boundary_selection_coalesces_interleaved_ids_without_changing_membership(){
        let mut w=World::new(81,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        for i in 0..=1024u32{w.join(i+1,peer.clone(),format!("B{i}"));}
        let mut grid=Grid::default();
        grid.force_record("incremental");grid.force_survey(true);grid.force_incremental("reuse");
        let mut view=View::default();
        view.set_survey_phase(0);
        for tick in 0..=8u32{
            // 130²+65² < 150² < 140²+65². Both destinations are in
            // one base cell, alternating by ID in the maintenance order.
            let mut expected=Vec::new();
            for (slot,p) in w.players.iter_mut().enumerate(){
                let p=p.as_mut().unwrap();
                if slot==0{p.x=5000.;p.y=5000.;continue;}
                let inside=(slot+tick as usize/4)%2==0;
                p.x=if inside{5130.}else{5140.};p.y=5065.;
                if inside&&tick%4==0{expected.push(p.id);}
            }
            grid.rebuild(&w.players,&w.cold);
            grid.prepare_shared(tick);
            view.events.clear();
            view.build(0,w.players[0].as_ref().unwrap(),&w.cold,&grid,tick);
            let mut actual=Vec::new();
            for span in &view.runs{
                for row in &grid.wire[span.clone()]{
                    actual.push(u32::from_le_bytes(row[..4].try_into().unwrap()));
                }
            }
            assert_eq!(actual,expected);
            assert_eq!(view.selection_run_count,usize::from(tick%4==0));
            assert_eq!(view.selected_count,expected.len());
        }
    }

    #[test]
    fn pinned_survey_recovers_old_departures_and_slot_reuse(){
        for split in [false,true]{
        for phase in 0..4u32{
            for skipped in [1u32,4,12]{
                let mut w=World::new(77,TerrainMap::open());
                let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
                for i in 1..=3{w.join(i,peer.clone(),format!("P{i}"));}
                if split{w.grid.force_split_survey();}else{w.grid.force_survey(true);}
                let mut view=View::default();
                view.set_survey_phase(phase as u8);
                let base=1196+phase;
                let old=w.players[1].as_ref().unwrap().id;
                for tick in base..=base+4+skipped{
                    w.tick=tick;
                    if tick==base+4{
                        w.event(NetEv::Close{conn:2});
                        w.join(4,peer.clone(),"New".into());
                    }
                    for p in w.players.iter_mut().flatten(){p.x=5000.;p.y=5000.;}
                    w.grid.rebuild(&w.players,&w.cold);w.grid.prepare_shared(tick);
                    let p=w.players[0].as_ref().unwrap();
                    view.events.clear();
                    if tick>=base+4&&tick<base+4+skipped{
                        let mut vis=crate::udp::Visibility::default();
                        view.build_delivery(0,p,&w.cold,&w.grid,tick,Some(&mut vis));
                        view.finish_survey(tick,true,true);
                        continue
                    }
                    view.build(0,p,&w.cold,&w.grid,tick);
                    if tick==base+4+skipped{
                        let mut transitions=vec![];
                        for_each_frame(&view.events,|op,body|{
                            let offset=if op==S_LEAVE{6}else{0};
                            transitions.push((op,u32::from_le_bytes(body[offset..offset+4].try_into().unwrap())));
                            true
                        }).unwrap();
                        assert_eq!(transitions,vec![(S_LEAVE,old),(S_INFO,w.players[1].as_ref().unwrap().id)]);
                    }
                }
            }
        }
        }
    }

    #[test]
    fn adaptive_surveys_split_and_reunite_only_on_committed_frames(){
        let mut w=World::new(77,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        for i in 1..=3200u32{w.join(i,peer.clone(),format!("Fish{i}"));}
        w.grid.force_adaptive_survey();
        w.grid.force_record("incremental");
        w.grid.force_incremental("reuse");
        w.grid.force_persistent_lookup();
        let mut view=View::default();view.set_survey_phase(0);
        let mut loads=SurveyPhaseLoads::default();assert_eq!(loads.join(0,0),0);
        for tick in 0..=16u32{
            for p in w.players.iter_mut().flatten(){
                p.y=5000.;
                p.x=if p.id<=5{5000.}else if tick>=4&&p.id>21{5500.}else{5100.};
            }
            w.grid.select_survey_order(loads.needs_bands);
            w.grid.rebuild(&w.players,&w.cold);w.grid.prepare_shared(tick);
            // IDs 1..5 remain in the same subcell throughout. A split
            // starts only after success, then stays through a failed merge.
            let first=w.grid.wire.iter().take(5).map(|r|
                u32::from_le_bytes(r[..4].try_into().unwrap())).collect::<Vec<_>>();
            assert_eq!(first,if (2..=13).contains(&tick){[2,4,1,3,5]}else{[1,2,3,4,5]});
            let p=w.players[0].as_ref().unwrap();
            let mut vis=crate::udp::Visibility::default();
            view.build_delivery(0,p,&w.cold,&w.grid,tick,Some(&mut vis));
            assert!(!vis.failed);
            assert_eq!(view.wire_cost.near,4);
            let full=matches!(tick,0|1|12|13|16);
            let last=if tick>=4{21}else{3200};
            let expected=(2..=last).filter(|&id|id<=5||full||tick<=12&&id%2*2==tick%4).count();
            assert_eq!(view.selected_count,expected,"tick {tick}");
            if !matches!(tick,0|1|4|6){assert_eq!(vis.bytes,0,"duplicate transition at {tick}");}
            // A failed cold survey must stay single. A failed merge
            // retains both prior histories until the next retry commits.
            view.finish_survey(tick,view.wire_cost.full,tick==0||tick==12);
            assert_eq!(view.split_active(),(1..=12).contains(&tick),"tick {tick}");
            view.wire_cost.rows=view.selected_count;
            loads.reduce::<false>(std::slice::from_ref(&view));
            assert_eq!(loads.needs_bands,view.split_active());
            match tick{
                1=>assert_eq!(loads.far[0].iter().sum::<u64>(),3195*13),
                6=>assert_eq!(loads.far[0],[8*13,0,8*13,0]),
                13=>assert_eq!(loads.far[0],[16*13,0,0,0]),
                _=>{}
            }
        }
        loads.close(0);assert_eq!(loads.far[0],[0;4]);
    }

    #[test]
    #[ignore = "19k synthetic crowd, compares real server selections without sockets"]
    fn compare_adaptive_order_with_permanent_bands(){
        // Same subjects, viewers and arrival/leave history. The two runs
        // differ only in whether the grid always separates even and odd IDs.
        let mut w=World::new(77,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        let mut rng=tide::rng::SplitMix64(9047);
        let mut offsets=Vec::new();
        for id in 1..=19000{
            w.join(id,peer.clone(),format!("V{id}"));
            let (x,y)=loop{
                let x=rng.below(65536) as f32/32768.-1.;
                let y=rng.below(65536) as f32/32768.-1.;
                if id>7600 || x*x+y*y<=1.{break (x,y);}
            };
            offsets.push((x,y));
        }
        let mut grids=[Grid::default(),Grid::default()];
        for g in &mut grids{
            g.force_adaptive_survey();g.force_record("incremental");
            g.force_incremental("reuse");g.force_persistent_lookup();
            g.force_convergence(true);
        }
        let mut views:Vec<[View;2]>=(0..96).map(|i|std::array::from_fn(|_|{
            let mut v=View::default();v.set_survey_phase(i%4);v
        })).collect();
        let mut runs=[0usize;2];
        let mut selected=0;
        let mut band_ticks=0;
        let mut reunited=false;
        for tick in 0..36u32{
            // Stress both ordering transitions and the displacement fallback.
            let radius=match tick{0..=11=>320.-tick as f32*2.,12..=19=>175.,_=>900.};
            for (i,(p,&(x,y))) in w.players.iter_mut().zip(&offsets).enumerate(){
                let p=p.as_mut().unwrap();
                let scale=if i<7600{radius}else{4900.};
                p.x=5000.+x*scale;p.y=5000.+y*scale;
            }
            let needs=views.iter().any(|v|v[1].split_active());
            if needs{band_ticks+=1;}else if band_ticks>0{reunited=true;}
            grids[1].select_survey_order(needs);
            for g in &mut grids{g.rebuild(&w.players,&w.cold);g.prepare_shared(tick);}
            for (slot,pair) in views.iter_mut().enumerate(){
                let mut observe=|i:usize|{
                    let (g,v)=(&grids[i],&mut pair[i]);
                    v.events.clear();
                    v.build(slot,w.players[slot].as_ref().unwrap(),&w.cold,g,tick);
                    let mut ids=Vec::with_capacity(v.selected_count);
                    for row in v.runs.iter().flat_map(|r|r.clone()){
                        ids.push(u32::from_le_bytes(g.wire[row][..4].try_into().unwrap()));
                    }
                    let (mut joins,mut leaves)=(Vec::new(),Vec::new());
                    for_each_frame(&v.events,|op,body|{
                        match op{
                            S_INFO=>joins.push(u32::from_le_bytes(body[..4].try_into().unwrap())),
                            S_LEAVE=>for b in body[6..].chunks_exact(4){
                                leaves.push(u32::from_le_bytes(b.try_into().unwrap()));
                            },
                            _=>panic!("unexpected event {op}"),
                        }
                        true
                    }).unwrap();
                    ids.sort_unstable();joins.sort_unstable();leaves.sort_unstable();
                    runs[i]+=v.selection_run_count;
                    (ids,joins,leaves,v.wire_cost.near,v.split_active())
                };
                let a=observe(0);let b=observe(1);
                selected+=a.0.len();
                assert_eq!(a,b,"viewer {slot} tick {tick}");
            }
        }
        eprintln!("19k crowd: 3456 views, {selected} rows, {band_ticks} split ticks, permanent/adaptive runs {runs:?}");
        assert!(band_ticks>0&&reunited&&runs[1]<runs[0]);
    }

    #[test]
    fn convergence_preserves_ordered_rows_boundaries_and_history(){
        for split in [false,true]{compare_dense_history(split);}
    }

    fn compare_dense_history(split:bool){
        let mut w=World::new(77,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        for id in 1..=960{w.join(id,peer.clone(),format!("C{id}"));}
        let mut control=Grid::default();
        let mut peak=Grid::default();
        for grid in [&mut control,&mut peak]{
            if split{grid.force_split_survey();}else{grid.force_adaptive_survey();}
            grid.force_record("incremental");
            grid.force_incremental("reuse");
            grid.force_persistent_lookup();
            grid.force_state_count(true);
        }
        let mut views:Vec<_>=(0..32).map(|i|{
            let mut pair=[View::default(),View::default()];
            for v in &mut pair{v.set_survey_phase(i%4);}
            pair
        }).collect();
        let mut used=[0;2];
        for t in 0..32u32{
            let tick=(u32::MAX-10).wrapping_add(t);
            w.tick=tick;
            if t==8 || t==23{
                let old=w.players[799].as_ref().unwrap().id;
                control.survey_retire(old,799,tick);
                peak.survey_retire(old,799,tick);
                w.event(NetEv::Close{conn:800});
                w.join(800,peer.clone(),"New".into());
            }
            for (i,p) in w.players.iter_mut().enumerate(){
                let p=p.as_mut().unwrap();
                let center=if t<13{5000.}else if t<22{0.}else{10000.};
                let sign=if center==10000.{-1.}else{1.};
                let (dx,dy)=match i{
                    0..=63=>(0.,0.),
                    64..=127=>(50.,0.),
                    128..=191=>(150.,0.),
                    192..=255=>(f32::from_bits(150f32.to_bits()+1),0.),
                    _=>((((i*47+t as usize*5)%448) as i32-224).abs() as f32,((i*37)%191) as f32),
                };
                p.x=center+sign*dx;p.y=center+sign*dy;
                p.layer=(i%3) as u8;
            }
            peak.force_convergence(t!=10);
            for g in [&mut control,&mut peak]{
                g.rebuild(&w.players,&w.cold);g.prepare_shared(tick);
            }
            for (i,[a,b]) in views.iter_mut().enumerate(){
                let p=w.players[i].as_ref().unwrap();
                for (v,grid) in [(&mut *a,&control),(&mut *b,&peak)]{
                    v.events.clear();
                    v.build(i,p,&w.cold,grid,tick);
                }
                assert_eq!(a.runs,b.runs,"t={t}, viewer={i}");
                assert_eq!(a.events,b.events);
                assert_eq!(a.wire_cost.near,b.wire_cost.near);
                assert_eq!(a.selection_stats.max_runs_per_frame(),b.selection_stats.max_runs_per_frame());
                assert_eq!(a.selection_run_count,b.selection_run_count);
                if b.wire_cost.shared_survey{used[b.wire_cost.full as usize]+=1;}
                if t==10 || t==13 || t==22 {assert!(!b.wire_cost.shared_survey);}
            }
        }
        assert!(used[0]>0 && used[1]>0,"split={split} no coverage {used:?}");
    }

    // Isolate the cost of selecting rows and staging INFO/LEAVE. This
    // uses the test-only selection oracle and excludes socket delivery.
    #[test]
    #[ignore = "release comparison of the same moving crowd under each survey schedule"]
    fn compare_moving_surveys(){
        // Also time the worker itself so preemption on a shared host
        // can be distinguished from work spent on the traversal.
        #[cfg(target_os="linux")]
        fn cpu_ns()->u64{
            let mut t=libc::timespec{tv_sec:0,tv_nsec:0};
            // SAFETY: t is a writable timespec for this synchronous call.
            assert_eq!(unsafe{libc::clock_gettime(libc::CLOCK_THREAD_CPUTIME_ID,&mut t)},0);
            t.tv_sec as u64*1_000_000_000+t.tv_nsec as u64
        }
        const N:usize=8000;
        const V:usize=512;
        let mut w=World::new(77,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        for i in 1..=N as u32{w.join(i,peer.clone(),format!("Fish{i:04}"));}
        let mut rng=tide::rng::SplitMix64(143);
        let mut axis=||rng.below(65536) as f32/65536.-0.5;
        let origins:Vec<_>=(0..N).map(|_|(axis(),axis())).collect();
        let mut baseline=None;
        for mode in ["off","on","adaptive","peak","peak","adaptive","on","off"]{
            w.grid=Grid::default();
            match mode{
                "adaptive"|"peak"=>w.grid.force_adaptive_survey(),
                "on"=>w.grid.force_split_survey(),
                _=>w.grid.force_survey(true),
            }
            w.grid.force_record("incremental");w.grid.force_incremental("reuse");
            w.grid.force_persistent_lookup();w.grid.force_state_count(true);
            w.grid.force_convergence(mode=="peak");
            let mut views:Vec<_>=(0..V).map(|i|{
                let mut v=View::default();v.set_survey_phase(((i/2)%4) as u8);v
            }).collect();
            let mut sizes=Vec::new();
            let mut elapsed=std::time::Duration::ZERO;
            let mut messages=0;
            let mut shared=0;
            let mut fragments=0;
            let mut masked=0;
            let mut prep=Duration::ZERO;
            #[cfg(target_os="linux")]
            let mut cpu=[0u64;2];
            let mut inspected=0usize;
            for tick in 0..28u32{
                // Two streams moving towards each other at 5 units/tick.
                let distance=140.-5.*tick as f32;
                for (p,&(x,y)) in w.players.iter_mut().flatten().zip(&origins){
                    p.x=5000.+300.*x+if p.id%4<2{distance}else{-distance};
                    p.y=5000.+250.*y;
                }
                w.grid.select_survey_order(views.iter().any(View::split_active));
                w.grid.rebuild(&w.players,&w.cold);
                #[cfg(target_os="linux")]
                let before=cpu_ns();
                let begin=Instant::now();
                w.grid.prepare_shared(tick);
                if tick>=4{prep+=begin.elapsed();}
                #[cfg(target_os="linux")]
                let ready=cpu_ns();
                let begin=std::time::Instant::now();
                for (i,v) in views.iter_mut().enumerate(){
                    let mut vis=crate::udp::Visibility::default();
                    let p=w.players[i].as_ref().unwrap();
                    let n=v.build_delivery(i,p,&w.cold,&w.grid,tick,Some(&mut vis));
                    assert!(!vis.failed);
                    v.finish_survey(tick,v.wire_cost.full,false);
                    if tick>=4{
                        sizes.push(v.selected_count);
                        messages+=vis.bytes;
                        inspected+=n;
                        shared+=usize::from(v.wire_cost.shared_survey);
                        fragments+=v.selection.len();
                        masked+=v.selection.iter().filter(|s|s.bits!=0).count();
                    }
                }
                if tick>=4{elapsed+=begin.elapsed();}
                #[cfg(target_os="linux")]
                if tick>=4{cpu[0]+=ready-before;cpu[1]+=cpu_ns()-ready;}
            }
            if mode=="adaptive" && baseline.is_none(){baseline=Some((sizes.clone(),messages));}
            if mode=="peak" {
                assert!(shared>0);
                assert_eq!(baseline.as_ref().unwrap(),&(sizes.clone(),messages));
            }
            sizes.sort_unstable();
            #[cfg(target_os="linux")]
            eprintln!("split={mode} cpu_prep_us/tick={} cpu_ns/view={}",cpu[0]/24_000,cpu[1]/sizes.len() as u64);
            eprintln!("split={mode} shared={shared} candidates={inspected} prep_us/tick={}",prep.as_micros()/24);
            eprintln!("split={mode} views={} ns/view={} p99_rows={} max_rows={} rows={} reliable_bytes={messages} selections={fragments} masks={masked}",
                sizes.len(),elapsed.as_nanos()/sizes.len() as u128,sizes[sizes.len()*99/100],
                sizes.last().unwrap(),sizes.iter().sum::<usize>());
        }
    }

    // Independent protocol-semantic oracle: the new mode deliberately
    // uses viewer phase and a 150-unit exit, so do not compare byte order
    // with the old subject-phase/155-retention engine.
    #[test]
    fn history_survey_matches_oracle_through_joins_retires_and_teleports(){
        use std::collections::BTreeSet;
        for (split,mode) in [(false,"full"),(true,"full"),(true,"packed"),(true,"compact"),(true,"incremental")]{
        let mut w=World::new(77,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        for i in 1..=160u32{w.join(i,peer.clone(),format!("H{i}"));}
        if split{w.grid.force_split_survey();}else{w.grid.force_survey(true);}
        w.grid.force_record(mode);w.grid.force_state_count(true);
        if mode=="incremental"{w.grid.force_incremental("reuse");w.grid.force_persistent_lookup();}
        let mut views:Vec<_>=(0..16).map(|_|View::default()).collect();
        let mut known:Vec<BTreeSet<u32>>=(0..16).map(|_|BTreeSet::new()).collect();
        for tick in 0..40u32{
            w.tick=tick;
            if tick==7||tick==19{
                w.event(NetEv::Close{conn:100});
                w.join(100,peer.clone(),"Replacement".into());
            }
            if tick==9{w.event(NetEv::Close{conn:110});}
            for (i,p) in w.players.iter_mut().enumerate(){
                let Some(p)=p.as_mut()else{continue;};
                let center=if tick>=17&&(i%5==0){8000.}else{5000.};
                p.x=center+((i*13)%350) as f32+(tick%7) as f32*3.;
                p.y=center+((i*19)%117) as f32;
                p.layer=(i%4) as u8;
            }
            w.grid.rebuild(&w.players,&w.cold);w.grid.prepare_shared(tick);
            for i in 0..16{
                let p=w.players[i].as_ref().unwrap();
                let due=|id:u32|tick==0||tick%4==(p.id%4+if split{2*(id%2)}else{0})%4;
                let mut near=0;
                let expected:BTreeSet<_>=w.players.iter().flatten().filter(|q|{
                    let dx=q.x-p.x;let dy=q.y-p.y;
                    if q.id!=p.id&&dx*dx+dy*dy<=2500.{near+=1;}
                    q.id!=p.id&&dx*dx+dy*dy<=if due(q.id){22500.}else{2500.}
                }).map(|q|q.id).collect();
                let old=known[i].clone();
                known[i].retain(|&id|!due(id));
                known[i].extend(expected.iter().copied());
                let v=&mut views[i];v.events.clear();
                v.build(i,p,&w.cold,&w.grid,tick);
                let mut actual=BTreeSet::new();
                for row in v.runs.iter().flat_map(|r|r.clone()){
                    assert!(actual.insert(u32::from_le_bytes(w.grid.wire[row][..4].try_into().unwrap())));
                }
                assert_eq!(actual,expected,"tick {tick} viewer {i}");
                assert_eq!(v.wire_cost.near,near,"mode={mode} split={split} tick={tick}");
                assert_eq!(v.state_count,expected.len());
                let(mut info,mut leave)=(BTreeSet::new(),BTreeSet::new());
                for_each_frame(&v.events,|op,body|{
                    match op{
                        S_INFO=>{assert!(info.insert(u32::from_le_bytes(body[..4].try_into().unwrap())));}
                        S_LEAVE=>{for bytes in body[6..].chunks_exact(4){
                            assert!(leave.insert(u32::from_le_bytes(bytes.try_into().unwrap())));
                        }}
                        _=>panic!("unexpected view event {op}"),
                    }true
                }).unwrap();
                assert_eq!(info,known[i].difference(&old).copied().collect());
                assert_eq!(leave,old.difference(&known[i]).copied().collect());
            }
        }
        }
    }

    #[test]
    fn temporal_tile_masks_match_reference_across_phases_movement_and_churn(){
        for mode in ["stationary","guarded"]{
            let mut w=World::new(42,TerrainMap::open());
            let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
            for i in 0..256u32{w.join(i+1,peer.clone(),format!("H{i}"));}
            let mut a=Grid::default();let mut b=Grid::default();
            for g in [&mut a,&mut b]{
                g.force_record("incremental");g.force_incremental("reuse");
                g.force_persistent_lookup();g.force_dirty_rows(true);
                g.force_shared(0);g.force_group_aoi(0);g.force_tile_aoi(4);
                g.force_tile_bulk(true);g.force_tile_state_order(true);
                g.force_tile_symmetric(false);g.force_tile_preparation(true);
                g.force_state_count(true);g.force_aoi_batch(64);
                assert!(g.force_membership("mask"));
            }
            a.force_tile_horizon("off");b.force_tile_horizon(mode);
            let mut va:Vec<_>=(0..32).map(|_|View::default()).collect();
            let mut vb:Vec<_>=(0..32).map(|_|View::default()).collect();
            for tick in 0..24u32{
                if tick==10{
                    w.event(NetEv::Close{conn:100});
                    w.join(1000,peer.clone(),"Replacement".into());
                }
                for (i,p) in w.players.iter_mut().enumerate(){
                    let Some(p)=p.as_mut()else{continue;};
                    let shift=if tick>=14&&i<128{3.}else{0.};
                    let drift=if mode=="guarded"{(tick%4) as f32/4.}else{0.};
                    p.x=if i<64{
                        if (i/4)%2==0{5003.}else{5020.}
                    }else if i<128{
                        if (i/4)%2==0{5062.}else{5070.}
                    }else if i<192{
                        if (i/4)%2==0{5157.}else{5170.}
                    }else{8000.+(tick%8) as f32*25.+(i%4) as f32};
                    if i<192{p.x+=shift+drift;}
                    p.y=5004.+(i%3) as f32/8.+drift;
                    p.layer=((i as u32+tick)%4) as u8; // wire changes, geometry does not
                }
                a.rebuild(&w.players,&w.cold);b.rebuild(&w.players,&w.cold);
                a.prepare_shared(tick);b.prepare_shared(tick);
                for i in 0..32{
                    let p=w.players[i].as_ref().unwrap();
                    va[i].events.clear();vb[i].events.clear();
                    let ca=va[i].build(i,p,&w.cold,&a,tick);
                    let cb=vb[i].build(i,p,&w.cold,&b,tick);
                    assert_eq!(ca,cb,"mode={mode} tick={tick} viewer={i}");
                    assert_eq!(va[i].events,vb[i].events);
                    assert_eq!(va[i].runs,vb[i].runs);
                    assert_eq!(va[i].tail,vb[i].tail);
                    assert_eq!(va[i].state_count,vb[i].state_count);
                }
            }
            assert!(b.tile_horizon_hits()>0,"no cached geometry reused: {mode}");
        }
    }

    #[test]
    fn certified_tile_preparation_matches_reference_across_reuse_and_churn(){
        let mut w=World::new(42,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        for i in 0..256u32{w.join(i+1,peer.clone(),format!("T{i}"));}
        let mut a=Grid::default();let mut b=Grid::default();
        for g in [&mut a,&mut b]{
            g.force_record("incremental");g.force_incremental("reuse");
            g.force_persistent_lookup();g.force_dirty_rows(true);
            g.force_shared(0);g.force_group_aoi(0);g.force_tile_aoi(4);
            g.force_tile_bulk(true);g.force_tile_state_order(true);
            g.force_tile_symmetric(false);g.force_state_count(true);
            assert!(g.force_membership("mask"));
        }
        a.force_tile_preparation(false);b.force_tile_preparation(true);
        let mut va:Vec<_>=(0..32).map(|_|View::default()).collect();
        let mut vb:Vec<_>=(0..32).map(|_|View::default()).collect();
        for tick in 0..20u32{
            if tick==8{
                w.event(NetEv::Close{conn:81});
                w.join(1000,peer.clone(),"Replacement".into());
            }
            for (i,row) in w.players.iter_mut().enumerate(){
                let p=row.as_mut().unwrap();
                let shift=if tick>=12{25.}else{0.};
                p.x=if tick==10{(i%100) as f32*75.}else{5001.+(i%10) as f32*25.+(tick%4) as f32/4.+shift};
                p.y=if tick==10{(i/100) as f32*75.}else{5001.+(i%7) as f32/4.};
                p.layer=(i%4) as u8;
            }
            a.rebuild(&w.players,&w.cold);b.rebuild(&w.players,&w.cold);
            a.prepare_shared(tick);b.prepare_shared(tick);
            assert_eq!(a.tile_plan_count(),b.tile_plan_count());
            for i in 0..32{
                let p=w.players[i].as_ref().unwrap();
                va[i].events.clear();vb[i].events.clear();
                let ca=va[i].build(i,p,&w.cold,&a,tick);
                let cb=vb[i].build(i,p,&w.cold,&b,tick);
                assert_eq!(ca,cb,"tick={tick} viewer={i}");
                assert_eq!(va[i].events,vb[i].events);
                assert_eq!(va[i].runs,vb[i].runs);
                assert_eq!(va[i].tail,vb[i].tail);
                assert_eq!(va[i].state_count,vb[i].state_count);
            }
        }
        assert!(b.structural_reuses()>0);
    }

    #[test]
    fn tile_common_first_preserves_state_set_reliable_order_and_shared_prefix(){
        let mut w=World::new(42,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        for i in 0..640u32{w.join(i,peer.clone(),format!("T{i}"));}
        w.grid.force_cell_bounds(false);
        w.grid.force_group_aoi(0);
        w.grid.force_shared(0);
        w.grid.force_state_count(true);
        w.grid.force_tile_aoi(4);
        for mode in ["lanes","mask","word-runs"]{
            if !w.grid.force_membership(mode){continue;}
            for bulk in [false,true]{
                w.grid.force_tile_bulk(bulk);
                let mut exact:Vec<_>=(0..32).map(|_|View::default()).collect();
                let mut fast:Vec<_>=(0..32).map(|_|View::default()).collect();
                for tick in 0..12u32{
                    for (i,p) in w.players.iter_mut().enumerate(){
                        let p=p.as_mut().unwrap();
                        p.y=5001.+(i%7) as f32/4.;
                        p.x=if i<32{5001.+(i%8) as f32/4.}
                        else if i<320{5026.+(i%9) as f32/8.}
                        else if i<420{5049.+(i%11) as f32/4.}
                        else if i<550{5148.+(i%17) as f32/4.}
                        else{5300.+(i%17) as f32/8.};
                        if i>=320&&i%37==0&&tick%3==0{p.x+=25.;}
                        p.layer=(i%4) as u8;
                    }
                    w.grid.force_tile_state_order(false);
                    w.grid.rebuild(&w.players,&w.cold);
                    w.grid.prepare_shared(tick);
                    for i in 0..32{
                        exact[i].events.clear();
                        exact[i].build(i,w.players[i].as_ref().unwrap(),&w.cold,&w.grid,tick);
                    }
                    w.grid.force_tile_state_order(true);
                    w.grid.prepare_shared(tick);
                    let mut prefix:Option<Vec<usize>>=None;
                    for i in 0..32{
                        fast[i].events.clear();
                        let p=w.players[i].as_ref().unwrap();
                        fast[i].build(i,p,&w.cold,&w.grid,tick);
                        let common=w.grid.tile_common_count(p.x,p.y,tick);
                        assert!(common>=210,"test must exercise several shared frames");
                        let mut got:Vec<_>=fast[i].runs.iter().flat_map(|r|r.clone()).collect();
                        let common_rows=got[..common].to_vec();
                        if let Some(expected)=prefix.as_ref(){assert_eq!(&common_rows,expected);}
                        else{prefix=Some(common_rows);}
                        let mut want:Vec<_>=exact[i].runs.iter().flat_map(|r|r.clone()).collect();
                        got.sort_unstable();want.sort_unstable();
                        assert_eq!(got,want,"state set {mode} {bulk} {tick} {i}");
                        assert_eq!(fast[i].events,exact[i].events,"event order {mode} {bulk} {tick} {i}");
                        assert_eq!(fast[i].tail,exact[i].tail);
                        assert_eq!(fast[i].state_count,exact[i].state_count);
                    }
                }
            }
        }
    }

    #[test]
    fn tile_symmetric_matches_reference_across_ticks(){
        let mut w=World::new(42,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        // Large tiles straddling near/far thresholds, with dimensions
        // spanning multiple 64-bit mask words and all subject phases.
        let n=1152usize;
        for i in 0..n{w.join(i as u32,peer.clone(),format!("T{i}"));}
        w.grid.force_cell_bounds(false);
        // Temporal matrices take precedence over the reciprocal path.
        w.grid.force_tile_horizon("off");
        w.grid.force_tile_state_order(false);
        w.grid.force_group_aoi(0);
        w.grid.force_shared(0);
        w.grid.force_state_count(true);
        w.grid.force_aoi_batch(64);
        for mode in ["mask","word-runs"]{
            if !w.grid.force_membership(mode){continue;}
            let mut exact:Vec<_>=(0..n).map(|_|View::default()).collect();
            let mut fast:Vec<_>=(0..n).map(|_|View::default()).collect();
            let mut matrices=0;
            for tick in 0..8u32{
                for (i,p) in w.players.iter_mut().enumerate(){
                    let p=p.as_mut().unwrap();
                    let dx=[0.,50.,150.,175.][i/288];
                    p.x=5000.+dx+(i%23) as f32;
                    p.y=5001.+(i%17) as f32/2.;
                    if tick>=4&&i%53==0{p.x+=if tick%2==0{26.}else{-26.};}
                    p.layer=(i%4) as u8;
                }
                w.grid.force_tile_aoi(0);
                w.grid.rebuild(&w.players,&w.cold);
                for i in 0..n{
                    exact[i].events.clear();
                    exact[i].build(i,w.players[i].as_ref().unwrap(),&w.cold,&w.grid,tick);
                }
                w.grid.force_tile_aoi(4);
                w.grid.force_tile_bulk(true);
                w.grid.force_tile_symmetric(true);
                w.grid.prepare_shared(tick);
                matrices+=w.grid.tile_sym_count();
                for i in 0..n{
                    fast[i].events.clear();
                    fast[i].build(i,w.players[i].as_ref().unwrap(),&w.cold,&w.grid,tick);
                    assert_eq!(fast[i].runs,exact[i].runs,"runs {mode} {tick} {i}");
                    assert_eq!(fast[i].events,exact[i].events,"events {mode} {tick} {i}");
                    assert_eq!(fast[i].tail,exact[i].tail);
                    assert_eq!(fast[i].state_count,exact[i].state_count);
                }
            }
            assert!(matrices>0,"test must exercise reciprocal geometry");
        }
    }

    #[test]
    fn tile_partial_bulk_matches_reference_with_changing_membership(){
        let mut w=World::new(42,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        for i in 0..384u32{w.join(i,peer.clone(),format!("T{i}"));}
        w.grid.force_cell_bounds(false);
        // Isolate partial bulk membership in reference STATE order.
        w.grid.force_tile_horizon("off");
        w.grid.force_tile_state_order(false);
        w.grid.force_group_aoi(0);
        w.grid.force_shared(0);
        w.grid.force_state_count(true);
        for mode in ["mask","word-runs"]{
            if !w.grid.force_membership(mode){continue;}
            let mut exact:Vec<_>=(0..32).map(|_|View::default()).collect();
            let mut fast:Vec<_>=(0..32).map(|_|View::default()).collect();
            for tick in 0..24u32{
                for (i,p) in w.players.iter_mut().enumerate(){
                    let p=p.as_mut().unwrap();
                    p.y=5001.+(i%5) as f32/16.;
                    p.x=if i<32{5001.+(i%8) as f32/32.}
                    else if i<224{
                        // A mostly known full tile with a changing
                        // minority entering from a different cell.
                        if i%29==0&&tick%3==0{5180.}else{5026.+(i%9) as f32/16.}
                    }else{
                        // A retention-only tile with both sparse and
                        // dense accepted sets on later due ticks.
                        let initially_near=if tick<4{i%19!=0}
                            else if (tick/4)%2==0{i%19==0}else{false};
                        if initially_near{5149.}else{5153.+(i%7) as f32/32.}
                    };
                    p.layer=(i%4) as u8;
                }
                w.grid.force_tile_aoi(0);
                w.grid.rebuild(&w.players,&w.cold);
                for i in 0..32{
                    exact[i].events.clear();
                    exact[i].build(i,w.players[i].as_ref().unwrap(),&w.cold,&w.grid,tick);
                }
                w.grid.force_tile_aoi(4);
                w.grid.force_tile_bulk(true);
                w.grid.prepare_shared(tick);
                assert!(w.grid.tile_plan_count()>0&&w.grid.tile_bulk_ready());
                for i in 0..32{
                    fast[i].events.clear();
                    fast[i].build(i,w.players[i].as_ref().unwrap(),&w.cold,&w.grid,tick);
                    assert_eq!(fast[i].runs,exact[i].runs,"runs {mode} {tick} {i}");
                    assert_eq!(fast[i].events,exact[i].events,"events {mode} {tick} {i}");
                    assert_eq!(fast[i].tail,exact[i].tail);
                    assert_eq!(fast[i].state_count,exact[i].state_count);
                }
            }
        }
    }

    #[test]
    fn tile_join_preserves_dense_views_across_movement_and_sparse_ids(){
        let mut w=World::new(42,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        for i in 0..520u32{
            if i==512{w.next_id=65_536;}
            w.join(i,peer.clone(),format!("Test{i}"));
        }
        w.grid.force_cell_bounds(false);
        // Compare the tile join and streaming scanner in the same order.
        w.grid.force_tile_horizon("off");
        w.grid.force_tile_state_order(false);
        w.grid.force_shared(0);
        w.grid.force_group_aoi(0);
        w.grid.force_state_count(true);
        for mode in ["lanes","mask","grouped","word","word-runs"]{
            if !w.grid.force_membership(mode){continue;}
            let mut exact:Vec<_>=(0..32).map(|_|View::default()).collect();
            let mut tiled:Vec<_>=(0..32).map(|_|View::default()).collect();
            for tick in 0..20u32{
                w.grid.force_aoi_batch(if tick%2==0{0}else{64});
                for (i,p) in w.players.iter_mut().enumerate(){
                    let p=p.as_mut().unwrap();
                    let origin=if tick<12{5000.}else{9820.};
                    if i<32{
                        p.x=origin+1.+(i%8) as f32*2.5;
                        p.y=5001.+(i/8) as f32*4.;
                    }else{
                        // Dense complete cells plus crossing near, entry,
                        // retention and world-edge boundaries.
                        let d=match (i/64)%7{0=>5.,1=>25.,2=>50.,3=>145.,4=>150.,5=>155.,_=>180.};
                        p.x=(origin+d+(i%13) as f32/4.-tick as f32/8.).clamp(0.,10000.);
                        p.y=5002.+(i%11) as f32/4.;
                    }
                    p.layer=(i%4) as u8;
                }
                w.grid.force_tile_aoi(0);
                w.grid.rebuild(&w.players,&w.cold);
                for i in 0..32{
                    exact[i].events.clear();
                    exact[i].build(i,w.players[i].as_ref().unwrap(),&w.cold,&w.grid,tick);
                }
                w.grid.force_tile_aoi(4);
                w.grid.prepare_shared(tick);
                assert!(w.grid.tile_plan_count()>0);
                assert!(w.grid.tile_bulk_ready());
                for i in 0..32{
                    tiled[i].events.clear();
                    tiled[i].build(i,w.players[i].as_ref().unwrap(),&w.cold,&w.grid,tick);
                    assert_eq!(tiled[i].runs,exact[i].runs,"runs {mode} {tick} {i}");
                    assert_eq!(tiled[i].events,exact[i].events,"events {mode} {tick} {i}");
                    assert_eq!(tiled[i].tail,exact[i].tail);
                    assert_eq!(tiled[i].state_count,exact[i].state_count);
                }
            }
        }
    }

    #[test]
    fn shared_exact_geometry_preserves_individual_membership_and_self_exclusion() {
        let mut w=World::new(42,TerrainMap::open());
        // Unshared positions must fall back to the streaming reference.
        w.grid.force_tile_aoi(0);
        w.grid.force_group_aoi(0);
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        for id in 0..160u32 {
            w.join(id,peer.clone(),format!("Test{id}"));
            let p=w.players[id as usize].as_mut().unwrap();
            p.x=5000.+(id%7) as f32*25.;p.y=5000.+(id%3) as f32*20.;
            p.layer=(id%4) as u8;
        }
        for mode in ["lanes","mask","grouped","word","word-runs"] {
            if !w.grid.force_membership(mode){continue;}
            for bounds in [false,true] {
                w.grid.force_cell_bounds(bounds);
                let mut exact:Vec<_>=(0..12).map(|_|View::default()).collect();
                let mut cached:Vec<_>=(0..12).map(|_|View::default()).collect();
                for tick in 0..12u32 {
                    // Distinct earlier histories; then exact coincident
                    // positions, movement, one adjacent float and churn.
                    for (i,p) in w.players.iter_mut().enumerate().take(12) {
                        let p=p.as_mut().unwrap();
                        p.x=if tick<4{5000.+i as f32*15.}else if i==11{
                            f32::from_bits(5000f32.to_bits()+1)
                        }else{5000.};
                        p.y=if tick<4{5000.+(i%3) as f32*25.}else{5000.};
                    }
                    w.grid.force_shared(0);
                    w.grid.rebuild(&w.players,&w.cold);
                    let mut counts=[0usize;12];
                    for i in 0..12 {
                        exact[i].events.clear();
                        counts[i]=exact[i].build(i,w.players[i].as_ref().unwrap(),&w.cold,&w.grid,tick);
                    }
                    w.grid.force_shared(2);w.grid.prepare_shared(tick);
                    for i in 0..12 {
                        cached[i].events.clear();
                        let n=cached[i].build(i,w.players[i].as_ref().unwrap(),&w.cold,&w.grid,tick);
                        assert_eq!(n,counts[i]);
                        assert_eq!(cached[i].events,exact[i].events,"mode={mode} bounds={bounds} tick={tick} viewer={i}");
                        assert_eq!(cached[i].runs,exact[i].runs);
                        assert_eq!(cached[i].tail,exact[i].tail);
                    }
                }
            }
        }
    }

    #[test]
    fn spatial_fanout_visits_each_live_slot_once_after_churn() {
        let mut w=World::new(42,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        for id in 0..123u32 {
            w.join(id,peer.clone(),format!("Test{id}"));
            let p=w.players[id as usize].as_mut().unwrap();
            p.x=((id*7919)%10001) as f32;p.y=((id*5171)%10001) as f32;
        }
        for conn in (0..123u32).step_by(3){w.event(NetEv::Close{conn});}
        for conn in 1000..1019u32{w.join(conn,peer.clone(),format!("Test{conn}"));}
        let total=spatial_fanout(&w.players,&mut w.views,&|slot,v|{
            assert_eq!(v.work_hint,0);
            v.work_hint=slot as u64+1;(1,slot)
        });
        let mut expect=(0,0);
        for (slot,(p,v)) in w.players.iter().zip(&w.views).enumerate(){
            if p.is_some(){assert_eq!(v.work_hint,slot as u64+1);expect.0+=1;expect.1+=slot;}
            else{assert_eq!(v.work_hint,0);}
        }
        assert_eq!(total,expect);
    }

    #[test]
    fn cell_bands_preserve_visibility_events_and_hysteresis() {
        let mut w=World::new(42,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        let mut rng=SplitMix64(432);
        for id in 0..1024u32 {
            w.join(id,peer.clone(),format!("Test{id}"));
            let p=w.players[id as usize].as_mut().unwrap();
            p.x=4800.+rng.below(40001) as f32/100.;
            p.y=4800.+rng.below(40001) as f32/100.;
            p.layer=(id%4) as u8;
        }
        for mode in ["lanes","mask","word"] {
            if !w.grid.force_membership(mode) {continue;}
            let mut exact=View::default();let mut bounded=View::default();let mut subcell=View::default();
            let mut rejected=0usize;
            for tick in 0..32u32 {
                let p=w.players[0].as_mut().unwrap();
                p.x=5000.+(tick%4) as f32*6.;p.y=5000.+(tick%5) as f32*4.;
                // A dense center exercises full spans; changing subjects
                // exercises departure/entry and stable subject phases.
                for (i,p) in w.players.iter_mut().enumerate().skip(1) {
                    let p=p.as_mut().unwrap();
                    if i<256 {p.x=4990.+(i%20) as f32;p.y=4990.+(i/20) as f32;}
                    else if i%7==0 {p.x=4800.+rng.below(40001) as f32/100.;}
                }
                w.grid.rebuild(&w.players,&w.cold);
                exact.events.clear();bounded.events.clear();subcell.events.clear();
                let viewer=w.players[0].as_ref().unwrap();
                w.grid.force_cell_bounds(false);
                let a=exact.build(0,viewer,&w.cold,&w.grid,tick);
                w.grid.force_cell_bounds(true);
                let b=bounded.build(0,viewer,&w.cold,&w.grid,tick);
                assert!(b<=a);rejected+=a-b;
                assert_eq!(exact.runs,bounded.runs,"mode={mode} tick={tick}");
                assert_eq!(exact.events,bounded.events,"mode={mode} tick={tick}");
                assert_eq!(exact.tail,bounded.tail);
                w.grid.force_subcell_bounds();
                let c=subcell.build(0,viewer,&w.cold,&w.grid,tick);
                assert!(c<=a);
                assert_eq!(exact.runs,subcell.runs,"subcell mode={mode} tick={tick}");
                assert_eq!(exact.events,subcell.events,"subcell mode={mode} tick={tick}");
                assert_eq!(exact.tail,subcell.tail);
            }
            assert!(rejected>0,"expected some whole-cell rejections");
        }
    }

    #[test]
    #[ignore = "visibility A/B microbenchmark; run release with --ignored --nocapture"]
    fn benchmark_cell_bounds() {
        // Compare the complete View::build path (membership, fresh info,
        // departures and run construction), not only distance arithmetic.
        let mut w=World::new(42,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        let mut rng=SplitMix64(734);
        for id in 0..4096u32 {
            w.join(id,peer.clone(),format!("Test{id}"));
        }
        for spread in [200u32,1000,10000] {
            for p in w.players.iter_mut().flatten() {
                p.x=5000.-spread as f32/2.+rng.below(spread*100+1) as f32/100.;
                p.y=5000.-spread as f32/2.+rng.below(spread*100+1) as f32/100.;
            }
            w.grid.rebuild(&w.players,&w.cold);
            for enabled in [false,true,true,false] {
                w.grid.force_cell_bounds(enabled);
                let mut views:Vec<View>=(0..128).map(|_|View::default()).collect();
                // Warm the visibility sets before timing steady state.
                for tick in 0..8 {
                    for (i,v) in views.iter_mut().enumerate() {
                        v.events.clear();v.build(i,w.players[i].as_ref().unwrap(),&w.cold,&w.grid,tick);
                    }
                }
                let mut candidates=0usize;let mut emitted=0usize;
                let start=Instant::now();
                for tick in 8..72 {
                    for (i,v) in views.iter_mut().enumerate() {
                        v.events.clear();
                        candidates+=v.build(i,w.players[i].as_ref().unwrap(),&w.cold,&w.grid,tick);
                        emitted+=v.runs.iter().map(|r|r.len()).sum::<usize>();
                        std::hint::black_box((&v.events,&v.runs,&v.tail));
                    }
                }
                eprintln!("cell_bounds={enabled} spread={spread} candidates={candidates} emitted={emitted} elapsed={:?}",start.elapsed());
            }
        }
    }

    #[test]
    fn grid_rebuild_modes_preserve_subjects_across_movement_and_slot_reuse() {
        let mut w=World::new(42,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        let mut rng=SplitMix64(41);
        for conn in 1..=128u32 {w.join(conn,peer.clone(),format!("Test{conn}"));}
        let mut baseline=Grid::default();baseline.force_record("full");
        let mut compact=Grid::default();compact.force_record("compact");compact.force_info_cache(true);
        let mut incremental=Grid::default();incremental.force_record("incremental");incremental.force_info_cache(true);
        let mut packed=Grid::default();packed.force_record("packed");packed.force_info_cache(true);
        compact.force_prefetch(4);packed.force_prefetch(16);incremental.force_prefetch(8);
        let mut par_full=Grid::default();par_full.force_record("full");par_full.force_parallel(1);
        let mut par_packed=Grid::default();par_packed.force_record("packed");par_packed.force_parallel(1);par_packed.force_info_cache(true);
        let mut par_inc=Grid::default();par_inc.force_record("incremental");par_inc.force_parallel(1);par_inc.force_info_cache(true);
        let mut hierarchical=Grid::default();hierarchical.force_hierarchical();hierarchical.force_persistent_lookup();
        let mut persistent_inc=Grid::default();persistent_inc.force_record("incremental");persistent_inc.force_parallel(1);persistent_inc.force_persistent_lookup();
        for tick in 0..16u32 {
            if tick%4!=3 {
                for p in w.players.iter_mut().flatten() {
                    p.x=5000.+(p.id%10) as f32*5.+(rng.below(10) as f32);
                    p.y=5000.+(p.id/10) as f32*5.;
                }
            }
            if tick%4==0 {
                w.event(NetEv::Close{conn:tick+1});
                w.join(200+tick,peer.clone(),format!("New{tick}"));
            }
            let mut expected=Vec::new();
            if tick==12 {
                // Exercise the packed path's wide-ID fallback without losing subjects.
                w.players[0].as_mut().unwrap().id=1<<24;
            }
            for grid in [&mut baseline,&mut compact,&mut incremental,&mut packed,&mut par_full,&mut par_packed,&mut par_inc,&mut hierarchical,&mut persistent_inc] {
                grid.rebuild(&w.players,&w.cold);
                let mut actual=grid.wire.to_vec();actual.sort_unstable();
                if expected.is_empty(){expected=actual;}else{assert_eq!(actual,expected);}
            }
            // Same sorting backend must preserve byte-for-byte record
            // order, not just the multiset, after parallel publication.
            assert_eq!(par_packed.wire.as_slice(),packed.wire.as_slice());
            assert_eq!(par_inc.wire.as_slice(),incremental.wire.as_slice());
            assert_eq!(persistent_inc.wire.as_slice(),incremental.wire.as_slice());
            assert_eq!(par_full.wire.as_slice(),baseline.wire.as_slice());
        }
    }

    #[test]
    fn only_stationary_hauls_by_water_can_be_packed() {
        let mut w=World::new(42,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        w.join(1,peer,"Angler".into());
        for (seq,(dir,role,ferry,eligible)) in [
            ((0.,0.),0,false,true),((0.,1.),0,false,false),
            ((0.,0.),1,false,false),((0.,0.),0,true,false),
        ].into_iter().enumerate(){
            let p=w.players[0].as_mut().unwrap();
            p.x=9712.5;p.y=7637.5;p.layer=0;p.dir=dir;p.role=role;p.ferry=ferry;
            w.tick+=core().use_.cooldown_ticks+1;
            w.handle(0,CMsg::Use{seq:seq as u32});
            let c=w.cold[0].as_ref().unwrap();
            assert_eq!(c.last_use,Some(w.tick));
            assert_eq!(c.trap_grade.is_some(),eligible);
        }
    }

    #[test]
    fn cold_slots_reset_with_new_identity_and_preserve_hot_size() {
        assert_eq!(std::mem::size_of::<Player>(),32);
        let mut w=World::new(42,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        w.join(1,peer.clone(),"First".into());
        w.cold[0].as_mut().unwrap().use_total=987;
        w.cold[0].as_mut().unwrap().last_use=Some(12);
        w.cold[0].as_mut().unwrap().chat_attempt=Some(11);
        w.event(NetEv::Close{conn:1});
        assert!(w.players[0].is_none()&&w.cold[0].is_none());
        w.join(2,peer,"Second".into());
        let c=w.cold[0].as_ref().unwrap();
        assert_eq!((&*c.name,c.use_total,c.last_use,c.chat_attempt),("Second",0,None,None));
        assert_eq!(w.players.len(),w.cold.len());
    }

    #[test]
    fn fish_frame_move_preserves_prior_events_order_and_allocation_identity(){
        for move_owner in [false,true]{
            let mut dst=Vec::with_capacity(64);
            let spare=dst.as_ptr();
            let mut src=vec![17u8;256];
            let payload=src.as_ptr();
            append_fish_frame(&mut dst,&mut src,move_owner);
            assert_eq!(dst,vec![17;256]);
            if move_owner{
                assert_eq!(dst.as_ptr(),payload);
                assert_eq!(src.as_ptr(),spare);
                assert!(src.is_empty());
            }else{assert_eq!(src.len(),256);}
            let mut second=vec![19;512];
            append_fish_frame(&mut dst,&mut second,move_owner);
            assert_eq!(second.len(),512);
            assert_eq!(&dst[..256],&[17;256]);
            assert_eq!(&dst[256..],&[19;512]);
            dst.clear();
            let mut small=vec![2;127];append_fish_frame(&mut dst,&mut small,move_owner);
            assert_eq!(small.len(),127);
            dst.clear();
            let mut oversized=Vec::with_capacity(4096);oversized.resize(128,3);
            append_fish_frame(&mut dst,&mut oversized,move_owner);
            assert_eq!(oversized.len(),128);
            assert_eq!(&dst[..],&[3;128]);
        }
    }

    #[test]
    fn indexed_affine_matches_borrowed_after_shrink_growth_and_rebalance(){
        use std::sync::atomic::{AtomicUsize,Ordering};
        for workers in [1,2,4,8]{
            let pool=rayon::ThreadPoolBuilder::new().num_threads(workers).build().unwrap();
            pool.install(||{
                let mut plan=AffinePlan::with_jobs(16,AffineJobs::Indexed);
                let mut a:Vec<View>=Vec::new();
                let mut b:Vec<View>=Vec::new();
                for n in [0usize,1,16,17,513,23,0,129,1025,37]{
                    a.resize_with(n,View::default);b.resize_with(n,View::default);
                    plan.prepare(n,workers);
                    plan.rebalance(|i|if i%workers==0{10000}else{1});
                    let finish_a:Vec<_>=(0..workers).map(|_|AtomicUsize::new(0)).collect();
                    let finish_b:Vec<_>=(0..workers).map(|_|AtomicUsize::new(0)).collect();
                    let process=|slot:usize,v:&mut View|{
                        assert_eq!(rayon::current_thread_index(),Some(plan.owners[slot/16]));
                        v.work_hint=v.work_hint.wrapping_add(slot as u64+1);
                        (v.work_hint,1)
                    };
                    let actual=affine_fanout_indexed(&mut a,&plan,&process,&||{
                        finish_a[rayon::current_thread_index().unwrap()].fetch_add(1,Ordering::Relaxed);
                    });
                    // Use the exact same ownership directory with the
                    // safe borrowed reference implementation.
                    let mut reference=AffinePlan::new(16);
                    reference.workers=workers;reference.owners=plan.owners.clone();
                    let expected=affine_fanout(&mut b,&reference,&process,&||{
                        finish_b[rayon::current_thread_index().unwrap()].fetch_add(1,Ordering::Relaxed);
                    });
                    assert_eq!(actual,expected);assert_eq!(actual.1,n);
                    assert!(a.iter().zip(&b).all(|(a,b)|a.work_hint==b.work_hint));
                    assert!(finish_a.iter().chain(&finish_b).all(|f|f.load(Ordering::Relaxed)==1));
                }
            });
        }
    }

    #[test]
    fn affine_fanout_uses_exact_worker_ownership_and_visits_every_slot() {
        use std::sync::atomic::{AtomicUsize,Ordering};
        for workers in [1,2,4,8] {
            let pool=rayon::ThreadPoolBuilder::new().num_threads(workers).build().unwrap();
            pool.install(||{
                let mut plan=AffinePlan::new(16);
                let mut views:Vec<View>=Vec::new();
                for n in [0usize,1,15,16,17,129,513,1025] {
                    let old=plan.owners.clone();
                    views.resize_with(n,View::default);
                    plan.prepare(n,workers);
                    assert_eq!(&plan.owners[..old.len()],old.as_slice());
                    for v in &mut views{v.work_hint=0;}
                    let finishes:Vec<_>=(0..workers).map(|_|AtomicUsize::new(0)).collect();
                    let sum=affine_fanout(&mut views,&plan,&|slot,v|{
                        assert_eq!(rayon::current_thread_index(),Some(plan.owners[slot/16]));
                        assert_eq!(v.work_hint,0);
                        v.work_hint=slot as u64+1;(slot as u64,1)
                    },&||{
                        finishes[rayon::current_thread_index().unwrap()].fetch_add(1,Ordering::Relaxed);
                    });
                    assert_eq!(sum,(n as u64*(n as u64).saturating_sub(1)/2,n));
                    for (i,v) in views.iter().enumerate(){assert_eq!(v.work_hint,i as u64+1);}
                    assert!(finishes.iter().all(|f|f.load(Ordering::Relaxed)==1));
                }
            });
        }
    }
    #[test]
    fn affine_balance_keeps_owners_unless_predicted_load_improves() {
        let mut plan=AffinePlan::new(16);
        plan.prepare(16*16,4);
        let before=plan.owners.clone();
        assert!(!plan.rebalance(|_|100));
        assert_eq!(plan.owners,before);
        let cost=|i:usize|if i%4==0{10000}else{100};
        assert!(plan.rebalance(cost));
        let mut a=[0u64;4];let mut b=[0u64;4];
        for i in 0..16{a[before[i]]+=cost(i);b[plan.owners[i]]+=cost(i);}
        assert!(b.into_iter().max().unwrap()<a.into_iter().max().unwrap());
        let balanced=plan.owners.clone();
        assert!(!plan.rebalance(cost));
        assert_eq!(plan.owners,balanced);
    }

    #[test]
    fn weighted_fanout_visits_every_slot_exactly_once() {
        for n in [0usize,1,2,31,32,513] {
            let mut views:Vec<View>=(0..n).map(|_|View::default()).collect();
            let mut prefix=vec![0u64];
            for i in 0..n {
                let cost=if i%17==0 {100_000}else if i%3==0 {1}else{64};
                prefix.push(prefix.last().unwrap()+cost);
            }
            for target in [64,500,50_000,u64::MAX] {
                for v in &mut views {v.work_hint=0;}
                let sum=weighted_fanout(&mut views,&prefix,0,target,&|i,v|{
                    assert_eq!(v.work_hint,0);
                    v.work_hint=i as u64+1;
                    (i as u64,1)
                });
                assert_eq!(sum,((n as u64)*((n as u64).saturating_sub(1))/2,n));
                for (i,v) in views.iter().enumerate(){assert_eq!(v.work_hint,i as u64+1);}
            }
        }
    }

    // The old Specialized scan and sparse SIMD fallback shared a scratch
    // horizon: an open-water player could certify the next blocked player.
    #[test]
    fn specialized_scan_and_sparse_simd_never_share_clearance(){
        use crate::movement::{AxisTable,Movement,NO_CELL};
        let map=TerrainMap::from_cells((0..160000).map(|i|
            if i%400==200{0}else{1}).collect());
        let mut w=World::new(42,map);
        w.movement=Movement::Specialized;
        w.axis_table=AxisTable::for_map(&w.map,w.movement);
        w.spatial_index=None;
        w.sim_iteration=SimIteration::Scan;
        w.simd_movement=false;
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        w.join(1,peer.clone(),"Open".into());
        w.join(2,peer,"Blocked".into());
        for i in 0..2{
            let p=w.players[i].as_mut().unwrap();
            p.x=if i==0{1000.}else{4997.};
            p.y=5000.;p.dir=(1.,0.);p.layer=0;
        }
        w.terrain_cache.fill(NO_CELL);
        w.simulate();
        assert_eq!(w.players[0].as_ref().unwrap().x,1005.);
        assert_eq!(w.players[1].as_ref().unwrap().x,4997.);
        if crate::movement::avx2_available(){
            w.terrain_cache.fill(NO_CELL);
            w.sim_iteration=SimIteration::Simd;w.simd_movement=true;
            w.simulate();
            assert_eq!(w.players[0].as_ref().unwrap().x,1010.);
            assert_eq!(w.players[1].as_ref().unwrap().x,4997.);
        }
    }

    #[test]
    fn persistent_tiles_match_reference_across_commands_and_churn() {
        if !crate::movement::avx2_available(){return;}
        let map=TerrainMap::open();
        let mut w=World::new(42,map);
        w.movement=crate::movement::Movement::Specialized;
        w.sim_iteration=SimIteration::Persistent;
        w.simd_movement=true;
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        for conn in 1..=19 {w.join(conn,peer.clone(),format!("Test{conn}"));}
        let mut rng=SplitMix64(813);
        for tick in 0..32u32 {
            w.sim_iteration=if tick%2==0{SimIteration::Persistent}else{SimIteration::PersistentParallel};
            if tick%8==0 {
                w.event(NetEv::Close{conn:tick/8+1});
                w.join(100+tick,peer.clone(),format!("New{tick}"));
            }
            for slot in 0..w.players.len() {
                if tick%3==0||slot%5==0 {
                    let (dx,dy)=if slot%7==0 {(0.,0.)}else{
                        (rng.f64() as f32*2.-1.,rng.f64() as f32*2.-1.)
                    };
                    w.handle(slot,CMsg::Move{seq:tick,dx,dy});
                    if slot%3==0 {
                        // Open map permits all terrain layers; admission
                        // policy may reject a layer, which is fine here.
                        w.handle(slot,CMsg::Layer{seq:tick,layer:(tick%4) as u8});
                    }
                }
            }
            let expected:Vec<_>=w.players.iter().map(|p|p.as_ref().map(|p|{
                if p.dir==(0.,0.){(p.x,p.y)}
                else{step_terrain(&w.map,p.x,p.y,p.dir.0,p.dir.1,p.layer)}
            })).collect();
            w.simulate();
            for (p,e) in w.players.iter().zip(expected) {
                if let (Some(p),Some((x,y)))=(p,e) {
                    assert_eq!((p.x.to_bits(),p.y.to_bits()),(x.to_bits(),y.to_bits()));
                }
            }
        }
    }

    #[cfg(not(feature="devtools"))]
    #[test]
    fn sleeping_movers_preserve_fixed_points_and_wake_on_direction_layer_and_reuse() {
        let mut map=TerrainMap::open();
        map.cells.fill(3);map.layers=2;map.free=3;map.hot=3;map.open=false;
        let mut w=World::new(42,map);
        w.sim_iteration=SimIteration::Sleeping;
        w.simd_movement=false;
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        w.join(1,peer.clone(),"Sleeper".into());
        {let p=w.players[0].as_mut().unwrap();p.x=10000.;p.y=5000.;}
        w.handle(0,CMsg::Move{seq:1,dx:1.,dy:0.});
        assert_eq!(w.movers.dense.len(),1);
        w.simulate();
        assert!(w.movers.dense.is_empty());
        for seq in 2..20 {
            w.handle(0,CMsg::Move{seq,dx:1.,dy:0.});
            w.simulate();
            let p=w.players[0].as_ref().unwrap();
            assert_eq!((p.x,p.y,p.dir,p.seq),(10000.,5000.,(1.,0.),seq));
            assert!(w.movers.dense.is_empty());
            assert!(!p.place().still);
        }
        w.players[0].as_mut().unwrap().boat=true;
        w.handle(0,CMsg::Layer{seq:20,layer:1});
        assert_eq!(w.players[0].as_ref().unwrap().layer,1);
        assert_eq!(w.movers.dense.len(),1);
        w.simulate();
        assert!(w.movers.dense.is_empty());
        w.handle(0,CMsg::Move{seq:21,dx:-1.,dy:0.});
        w.simulate();
        assert_eq!(w.players[0].as_ref().unwrap().x,9995.);
        w.event(NetEv::Close{conn:1});
        w.join(2,peer,"Replacement".into());
        assert!(w.movers.dense.is_empty());
        w.handle(0,CMsg::Move{seq:1,dx:1.,dy:0.});
        assert_eq!(w.movers.dense.len(),1);
    }

    #[test]
    fn mover_index_follows_start_stop_disconnect_and_slot_reuse() {
        let mut w=World::new(42,TerrainMap::open());
        w.sim_iteration=SimIteration::Active;
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        for conn in 1..=4 {w.join(conn,peer.clone(),format!("Test{conn}"));}
        for slot in 0..4 {
            w.handle(slot,CMsg::Move{seq:1,dx:1.,dy:0.});
        }
        w.handle(1,CMsg::Move{seq:2,dx:0.,dy:0.});
        w.event(NetEv::Close{conn:3});
        w.join(9,peer,"Replacement".into());
        assert_eq!(w.movers.dense.len(),2);
        assert!(w.movers.dense.contains(&0));assert!(w.movers.dense.contains(&3));
        let before:Vec<_>=w.players.iter().map(|p|p.as_ref().map(|p|(p.x,p.y))).collect();
        w.simulate();
        for (i,p) in w.players.iter().enumerate() {
            let p=p.as_ref().unwrap();let (x,y)=before[i].unwrap();
            let expected=if i==0||i==3 {crate::movement::step(&w.map,x,y,1.,0.,p.layer)}else{(x,y)};
            assert_eq!((p.x.to_bits(),p.y.to_bits()),(expected.0.to_bits(),expected.1.to_bits()));
        }
    }

    #[test]
    fn wrapped_join_cursor_skips_live_ids_and_announces_the_seeded_hotspot() {
        for seed in [0, 7, u64::MAX] {
            let mut w = World::new(seed, TerrainMap::open());
            let peer = Peer::Tcp(Arc::new(ConnShared { out: Default::default(), kill: Default::default() }));
            let mut oracle = HotspotPath::new(seed, &w.map);
            w.join(10,peer.clone(),"First".into());
            w.next_id = u32::MAX;
            w.join(11,peer.clone(),"Last".into());
            w.join(12,peer.clone(),"Wrapped".into());
            assert_eq!(w.players[0].as_ref().unwrap().id,1);
            assert_eq!(w.players[1].as_ref().unwrap().id,u32::MAX);
            assert_eq!(w.players[2].as_ref().unwrap().id,2);
            let mut expected = Vec::new();
            hotspot(&mut expected,0,&oracle);
            for (slot, name) in ["First","Last","Wrapped"].into_iter().enumerate() {
                let p = w.players[slot].as_ref().unwrap();
                assert_eq!(p.layer,0);
                let mut frames = Vec::new();
                let at = begin(&mut frames,S_WELCOME);
                frames.u32(p.id).u32(0).f32(p.x).f32(p.y).str(name);
                end(&mut frames,at);
                frames.extend_from_slice(&expected);
                assert_eq!(w.views[slot].events,frames);
            }
            for period in 1..=3 {
                oracle.advance(&w.map);
                w.tick = period * core().hotspot.every_ticks;
                w.broadcast.clear();
                w.simulate();
                expected.clear();
                hotspot(&mut expected,w.tick,&oracle);
                assert_eq!(w.broadcast,expected);
            }
        }
    }

    #[test]
    fn delayed_results_use_receipt_ticks_and_keep_separate_recipient_order(){
        let mut direct=World::new(73,TerrainMap::open());
        let mut deferred=World::new(73,TerrainMap::open());
        for w in [&mut direct,&mut deferred]{
            for conn in 1..=2{
                let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
                w.join(conn,peer,format!("Test{conn}"));
                w.views[conn as usize-1].events.clear();
            }
            w.rng=SplitMix64(73);
        }
        deferred.views[0].held_bytes=1;
        for (tick,seq) in [(100,1),(119,2),(120,3)]{
            for w in [&mut direct,&mut deferred]{
                w.tick=tick;
                w.handle(0,CMsg::Use{seq});
            }
        }
        assert_eq!(direct.views[0].events.len(),17+5+17);
        assert!(deferred.views[0].events.is_empty());
        let balance=direct.cold[0].as_ref().unwrap().use_total;
        assert_eq!(deferred.cold[0].as_ref().unwrap().use_total,balance);
        for slot in 0..2{
            deferred.dispatch(slot,120,Delayed::Frame(vec![1,0,0xb1]),false);
            deferred.dispatch(slot,120,Delayed::Flags(2,true,true,false),false);
        }
        assert_eq!(deferred.players[0].as_ref().unwrap().role,0);
        assert_eq!(deferred.players[1].as_ref().unwrap().role,2);
        assert_eq!(deferred.views[1].events,[1,0,0xb1]);
        deferred.tick=125;
        deferred.retry_inputs();
        direct.views[0].events.extend_from_slice(&[1,0,0xb1]);
        assert_eq!(direct.views[0].events,deferred.views[0].events);
        assert_eq!(deferred.players[0].as_ref().unwrap().role,2);
        assert_eq!(deferred.cold[0].as_ref().unwrap().use_total,balance);
        assert_eq!(direct.rng.0,deferred.rng.0);
        assert!(deferred.delayed.rows.is_empty());
        deferred.views[0].held_bytes=1;
        deferred.dispatch(0,125,Delayed::Flags(3,false,false,false),false);
        deferred.event(NetEv::Close{conn:1});
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        deferred.join(3,peer,"New".into());
        deferred.retry_inputs();
        assert_eq!(deferred.players[0].as_ref().unwrap().role,0);
        assert_eq!(deferred.delayed.heap,0);
        assert!(!deferred.delayed.reserve(1,DELAY_LIMIT,DELAY_LIMIT));
    }

    #[test]
    fn early_use_preserves_the_reward_stream_across_tick_wrap_with_extension_input() {
        let mut control = World::new(73, TerrainMap::open());
        let mut probe = World::new(73, TerrainMap::open());
        for world in [&mut control, &mut probe] {
            world.rng = SplitMix64(73);
            for conn in 1..=2 {
                let peer = Peer::Tcp(Arc::new(ConnShared { out: Default::default(), kill: Default::default() }));
                world.join(conn, peer, format!("Test{conn}"));
            }
            world.tick = u32::MAX - 9;
            world.handle(0, CMsg::Use { seq: 7 });
            world.handle(1, CMsg::Game(br#"{"op":"safety_board","request":1}"#.to_vec()));
            assert!(matches!(world.fish.inputs.last(), Some(Input::Act(_,_,_,crate::fish::Action::SafetyBoard { request: 1 },_))));
            world.views[0].events.clear();
        }
        let balance = probe.cold[0].as_ref().unwrap().use_total;
        probe.tick = 9;
        probe.handle(0, CMsg::Use { seq: 8 });
        let mut rejection = Vec::new();
        reject(&mut rejection, C_USE, 15);
        assert_eq!(probe.views[0].events, rejection);
        assert_eq!(probe.cold[0].as_ref().unwrap().use_total, balance);
        probe.views[0].events.clear();
        for world in [&mut control, &mut probe] {
            world.tick = 10;
            world.handle(0, CMsg::Use { seq: 9 });
            assert!(world.cold[0].as_ref().unwrap().use_total > balance);
        }
        assert_eq!(probe.views[0].events, control.views[0].events);
        assert_eq!(probe.rng.f64().to_bits(), control.rng.f64().to_bits());
        probe.views[1].events.clear();
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut received = false;
        while !received && Instant::now() < deadline {
            probe.simulate();
            for_each_frame(&probe.views[1].events, |op,body| {
                if op == 0xb1 {
                    let message: serde_json::Value = serde_json::from_slice(body).unwrap();
                    received |= message["type"] == "safety_board" && message["request"] == 1;
                }
                true
            }).unwrap();
            if !received { std::thread::sleep(Duration::from_millis(1)); }
        }
        assert!(received, "extension worker did not return its request");
        let extension = probe.views[1].events.clone();
        probe.grid.rebuild(&probe.players,&probe.cold);
        probe.grid.prepare_shared(probe.tick);
        probe.views[1].build(1,probe.players[1].as_ref().unwrap(),&probe.cold,&probe.grid,probe.tick);
        assert!(probe.views[1].events.starts_with(&extension));
    }

    #[test]
    fn cross_layer_visibility_and_churn() {
        let mut w = World::new(42, TerrainMap::open());
        for id in 1..=2 {
            w.join(
                id,
                Peer::Tcp(Arc::new(ConnShared {
                    out: Default::default(),
                    kill: Default::default(),
                })),
                format!("Test{id}"),
            );
        }
        let origin = (
            w.players[0].as_ref().unwrap().x,
            w.players[0].as_ref().unwrap().y,
        );
        let mut observe = |tick: u32, distance: f32, reuse: bool| {
            let p = w.players[1].as_mut().unwrap();
            p.layer = 1;
            p.x = origin.0 + distance;
            p.y = origin.1;
            if reuse {
                p.id = 6;
            }
            w.grid.rebuild(&w.players,&w.cold);
            let v = &mut w.views[0];
            v.events.clear();
            v.build(0,w.players[0].as_ref().unwrap(), &w.cold, &w.grid, tick);
            let mut ops = vec![];
            for_each_frame(&v.events, |op, _| {
                ops.push(op);
                true
            })
            .unwrap();
            (v.runs.iter().map(|r| r.len()).sum::<usize>(), ops)
        };
        assert_eq!(observe(0, 50., false), (1, vec![S_INFO]));
        assert_eq!(observe(1, 90., false).0, 0);
        assert_eq!(observe(2, 150., false).0, 1);
        assert_eq!(observe(6, 155., false).0, 1);
        assert_eq!(observe(10, 155.25, false), (0, vec![S_LEAVE]));
        assert_eq!(observe(11, 49., false), (1, vec![S_INFO]));
        assert_eq!(observe(14, 49., true), (1, vec![S_INFO, S_LEAVE]));
    }
}

#[cfg(all(test, target_os = "linux"))]
mod packing_benchmark {
    use super::*;
    use crate::net::ConnShared;
    use std::{net::UdpSocket, os::fd::AsRawFd};

    /// Isolates the copy-versus-iovec choice from the GSO and batching gains.
    /// Both paths send identical datagrams for the same dense snapshot.
    #[test]
    #[ignore = "loopback packing microbenchmark"]
    fn crowded_snapshot() {
        let mut world = World::new(42, TerrainMap::open());
        let peer = Peer::Tcp(Arc::new(ConnShared {
            out: Default::default(),
            kill: Default::default(),
        }));
        let mut rng = SplitMix64(42);
        for n in 0..4096 {
            world.join(n, peer.clone(), n.to_string());
            let p = world.players[n as usize].as_mut().unwrap();
            p.x = 5000. + (rng.f64() as f32 - 0.5) * 400.;
            p.y = 5000. + (rng.f64() as f32 - 0.5) * 400.;
        }
        let viewer = world.players[0].as_mut().unwrap();
        viewer.x = 5000.;
        viewer.y = 5000.;
        world.grid.rebuild(&world.players,&world.cold);
        let view = &mut world.views[0];
        let checks = view.build(
            0,
            world.players[0].as_ref().unwrap(),
            &world.cold,
            &world.grid,
            0,
        );
        let expected = world
            .players
            .iter()
            .flatten()
            .skip(1)
            .filter(|p| {
                let d = (p.x - 5000.).hypot(p.y - 5000.);
                d <= 50. || (p.id % 4 == 0 && d <= 150.)
            })
            .count();
        assert_eq!(expected, view.runs.iter().map(|r| r.len()).sum::<usize>());
        let rx = UdpSocket::bind("127.0.0.1:0").unwrap();
        let tx = UdpSocket::bind("127.0.0.1:0").unwrap();
        tx.connect(rx.local_addr().unwrap()).unwrap();
        let mut chunks: Vec<Vec<&[u8]>> = vec![vec![]];
        let mut room = 105;
        for range in &view.runs {
            let mut run = range.clone();
            while run.start < run.end {
                if room == 0 {
                    chunks.push(vec![]);
                    room = 105
                }
                let n = room.min(run.len());
                chunks
                    .last_mut()
                    .unwrap()
                    .push(world.grid.wire[run.start..run.start + n].as_flattened());
                room -= n;
                run.start += n;
            }
        }
        let mut buf = Vec::with_capacity(1400);
        let mut iov = Vec::with_capacity(105);
        let mut read = [0; 1400];
        for scatter in [true, false, false, true] {
            let start = Instant::now();
            for _ in 0..2000 {
                for parts in &chunks {
                    let sent = if scatter {
                        iov.clear();
                        iov.extend(parts.iter().map(|p| libc::iovec {
                            iov_base: p.as_ptr() as *mut _,
                            iov_len: p.len(),
                        }));
                        // All slices live in the immutable grid until writev returns.
                        let n =
                            unsafe { libc::writev(tx.as_raw_fd(), iov.as_ptr(), iov.len() as i32) };
                        assert!(n > 0);
                        n as usize
                    } else {
                        buf.clear();
                        for part in parts {
                            buf.extend_from_slice(part)
                        }
                        tx.send(&buf).unwrap()
                    };
                    assert_eq!(rx.recv(&mut read).unwrap(), sent);
                }
            }
            eprintln!(
                "scatter={scatter} candidates={checks} records={expected} spans={} elapsed={:?}",
                view.runs.len(),
                start.elapsed()
            );
        }
    }
}
