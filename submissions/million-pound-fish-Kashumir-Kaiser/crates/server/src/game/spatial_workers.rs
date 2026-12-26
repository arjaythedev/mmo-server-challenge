//! Persistent spatial owner ranges over authoritative slots.
//! Immutable Morton-key cuts are reused across ticks; only moved/joined/
//! departed viewer cells require a rebuilt order. The owner schedule is
//! not the subject grid and never limits any viewer's AOI.
use super::{add_totals,AffineTiles,Player,View,spatial_index::SpatialIndex};
use super::port_phase::PortPhase;
use std::{ops::Range,sync::atomic::{AtomicUsize,Ordering}};

// Each cache-line-separated cursor owns the unclaimed suffix of one
// immutable Morton range. The successful CAS is the claim's linearization
// point; no viewer ownership or borrowed data moves between workers.
#[repr(align(64))]
#[derive(Default)]
struct ClaimCursor(AtomicUsize);

#[derive(Clone,Copy)]
struct ClaimPolicy<'a>{
    width:usize,
    // Immutable prefix for precisely this job publication; no live
    // per-view estimate is read while another worker writes its View.
    prefix:Option<&'a [u64]>,
    budget:u64,
}
impl<'a> ClaimPolicy<'a>{
    fn count(width:usize)->Self{Self{width,prefix:None,budget:0}}
    fn weighted(width:usize,prefix:&'a [u64])->Self{
        debug_assert!(!prefix.is_empty());
        let count=prefix.len().saturating_sub(1).max(1) as u64;
        let total=prefix.last().copied().unwrap_or(0);
        let budget=total.div_ceil(count).saturating_mul(width as u64).max(1);
        Self{width,prefix:Some(prefix),budget}
    }
    #[inline]
    fn end(self,start:usize,stop:usize)->usize{
        debug_assert!(start<stop&&self.width>0);
        let upper=start.saturating_add(self.width).min(stop);
        let Some(prefix)=self.prefix else{return upper;};
        let cap=prefix[start].saturating_add(self.budget);
        // The usual full-width case needs one comparison, not a search.
        if prefix[upper]<=cap{return upper;}
        let count=prefix[start..=upper].partition_point(|&sum|sum<=cap);
        // An individually oversized viewer must still be processed once.
        start+(count-1).max(1)
    }
    #[inline]
    fn remaining(self,start:usize,stop:usize)->(u64,usize){
        let count=stop.saturating_sub(start);
        if count==0{return (0,0);}
        // Count tie-break guarantees progress even with a saturated prefix.
        let cost=self.prefix.map_or(count as u64,|p|p[stop]-p[start]);
        (cost,count)
    }
}

#[inline]
fn claim(cursor:&ClaimCursor,end:usize,policy:ClaimPolicy<'_>)->Option<Range<usize>>{
    let mut start=cursor.0.load(Ordering::Relaxed);
    while start<end{
        let stop=policy.end(start,end);
        match cursor.0.compare_exchange_weak(start,stop,Ordering::Relaxed,Ordering::Relaxed){
            Ok(_)=>return Some(start..stop),
            Err(now)=>start=now,
        }
    }
    None
}

// Always drain the home range first to retain spatial/packet cache locality.
// Only an otherwise idle worker claims another range. Select the greatest
// remaining represented work, rather than assuming equal viewer costs.
fn next_claim(cursors:&[ClaimCursor],offsets:&[usize],home:usize,policy:ClaimPolicy<'_>)->Option<Range<usize>>{
    if let Some(range)=claim(&cursors[home],offsets[home+1],policy){return Some(range);}
    loop{
        let mut best=None;
        let mut remaining=(0u64,0usize);
        for (owner,cursor) in cursors.iter().enumerate(){
            let left=policy.remaining(cursor.0.load(Ordering::Relaxed),offsets[owner+1]);
            if left>remaining{remaining=left;best=Some(owner);}
        }
        let owner=best?;
        if let Some(range)=claim(&cursors[owner],offsets[owner+1],policy){return Some(range);}
    }
}

const ABSENT:u32=u32::MAX;
const RADIX:usize=512; // two 9-bit passes cover all 400x400 cells
const INLINE_PORT_DELTAS:usize=16;
#[derive(Clone,Copy,Default,Debug,PartialEq,Eq)]
struct Job{key:u32,slot:usize}
impl Job{
    #[inline] fn order(self)->(u32,usize){(self.key,self.slot)}
}
const END:(u32,usize)=(u32::MAX,usize::MAX);

#[derive(Clone,Copy,PartialEq,Eq)]
enum Partition{Nearest,Minimax}
impl Partition{
    fn configured()->Self{
        match std::env::var("TIDE_FAN_SPATIAL_PARTITION").as_deref().unwrap_or("nearest"){
            "nearest"=>Self::Nearest,"minimax"=>Self::Minimax,
            v=>panic!("unknown TIDE_FAN_SPATIAL_PARTITION={v}; use nearest or minimax"),
        }
    }
}

// Farthest feasible prefix endpoint. The prefix is nondecreasing;
// binary search avoids scanning all N jobs for every tested capacity.
fn greedy_end(prefix:&[u64],start:usize,limit:u64)->usize{
    let cap=prefix[start].saturating_add(limit);
    prefix.partition_point(|&sum|sum<=cap)-1
}
fn feasible(prefix:&[u64],workers:usize,limit:u64)->bool{
    let n=prefix.len()-1;
    let mut start=0;
    for _ in 0..workers{
        if start==n{return true;}
        let end=greedy_end(prefix,start,limit);
        if end==start{return false;}
        start=end;
    }
    start==n
}

// Exact minimum of the maximum contiguous estimated load, with at
// most workers nonempty ranges. Empty ranges are valid owners too.
// O(N + workers * log(N) * log(total)) time, O(workers) output storage.
// The previous feasible partition provides an upper bound.
fn minimax_offsets(prefix:&[u64],workers:usize,upper:u64,out:&mut Vec<usize>)->u64{
    assert!(workers>0&&!prefix.is_empty());
    let total=*prefix.last().unwrap();
    let largest=prefix.windows(2).map(|w|w[1]-w[0]).max().unwrap_or(0);
    let mut lo=largest.max(total.div_ceil(workers as u64));
    let mut hi=upper.min(total);
    debug_assert!(lo<=hi&&feasible(prefix,workers,hi));
    while lo<hi{
        let mid=lo+(hi-lo)/2;
        if feasible(prefix,workers,mid){hi=mid;}else{lo=mid+1;}
    }
    out.clear();out.push(0);
    for _ in 0..workers{
        let start=*out.last().unwrap();
        out.push(greedy_end(prefix,start,lo));
    }
    debug_assert_eq!(out.last().copied(),Some(prefix.len()-1));
    lo
}

fn radix(input:&[Job],output:&mut[Job],shift:usize){
    debug_assert_eq!(input.len(),output.len());
    let mut next=[0usize;RADIX];
    for j in input{next[(j.key as usize>>shift)&(RADIX-1)]+=1;}
    let mut at=0;
    for n in &mut next{let count=*n;*n=at;at+=count;}
    for &j in input{
        let bucket=(j.key as usize>>shift)&(RADIX-1);
        output[next[bucket]]=j;next[bucket]+=1;
    }
}

pub(super) struct SpatialWorkers{
    interval:u32,
    baseline:Option<(u32,usize)>,
    partition:Partition,
    delta_order:bool,
    adaptive:bool,
    phase_cost:bool,
    weighted_steal:bool,
    steal_batch:usize,
    cursors:Vec<ClaimCursor>,
    delta_jobs:Vec<Job>,
    workers:usize,
    keys:Vec<u32>,
    indexed_epoch:Option<u64>,
    jobs:Vec<Job>,
    scratch:Vec<Job>,
    cuts:Vec<(u32,usize)>,
    offsets:Vec<usize>,
    prefix:Vec<u64>,
    proposed:Vec<(u32,usize)>,
    proposed_offsets:Vec<usize>,
    #[cfg(test)]
    rebuilds:usize,
}
impl Default for SpatialWorkers{
    fn default()->Self{
        let interval=std::env::var("TIDE_FAN_SPATIAL_REBALANCE").ok().map(|v|v.parse::<u32>()
            .expect("TIDE_FAN_SPATIAL_REBALANCE integer")).unwrap_or(8);
        assert!(matches!(interval,4|8|16|32),"TIDE_FAN_SPATIAL_REBALANCE must be 4,8,16 or 32");
        let mut plan=Self::new(interval);
        plan.partition=Partition::configured();
        plan.delta_order=match std::env::var("TIDE_FAN_SPATIAL_DELTA").as_deref().unwrap_or("off"){
            "off"=>false,"on"=>true,
            v=>panic!("unknown TIDE_FAN_SPATIAL_DELTA={v}; use off or on"),
        };
        plan.adaptive=match std::env::var("TIDE_FAN_SPATIAL_ADAPTIVE").as_deref().unwrap_or("off"){
            "off"=>false,"on"=>true,
            v=>panic!("unknown TIDE_FAN_SPATIAL_ADAPTIVE={v}; use off or on"),
        };
        plan.phase_cost=match std::env::var("TIDE_FAN_SPATIAL_COST").as_deref().unwrap_or("smoothed"){
            "smoothed"=>false,"phase"=>true,
            v=>panic!("unknown TIDE_FAN_SPATIAL_COST={v}; use smoothed or phase"),
        };
        plan.weighted_steal=match std::env::var("TIDE_FAN_SPATIAL_STEAL_COST").as_deref().unwrap_or("count"){
            "count"=>false,"weighted"=>true,
            v=>panic!("unknown TIDE_FAN_SPATIAL_STEAL_COST={v}; use count or weighted"),
        };
        plan.steal_batch=std::env::var("TIDE_FAN_SPATIAL_STEAL").ok()
            .map(|v|v.parse::<usize>().expect("TIDE_FAN_SPATIAL_STEAL integer")).unwrap_or(0);
        assert!(matches!(plan.steal_batch,0|8|16|32|64|128),
            "TIDE_FAN_SPATIAL_STEAL must be 0,8,16,32,64 or 128");
        plan
    }
}
impl SpatialWorkers{
    fn new(interval:u32)->Self{
        Self{interval,baseline:None,partition:Partition::Nearest,delta_order:false,adaptive:false,
            phase_cost:false,weighted_steal:false,steal_batch:0,cursors:Vec::new(),delta_jobs:Vec::new(),workers:0,keys:Vec::new(),indexed_epoch:None,jobs:Vec::new(),scratch:Vec::new(),
            cuts:Vec::new(),offsets:Vec::new(),prefix:Vec::new(),proposed:Vec::new(),
            proposed_offsets:Vec::new(),
            #[cfg(test)]
            rebuilds:0}
    }
    pub(super) fn profile(&mut self,p:super::current::Profile){
        use super::current::Profile::*;
        let (interval,steal)=*self.baseline.get_or_insert((self.interval,self.steal_batch));
        let (period,width)=match p{
            Normal=>(interval,steal),Prepare=>(2,16),Burst=>(1,8),Recovery=>(2,8)
        };
        self.interval=period;
        self.steal_batch=if steal==0{0}else{steal.min(width)};
    }
    pub(super) fn interval(&self)->u32{self.interval}
    pub(super) fn phase_cost(&self)->bool{self.phase_cost}

    fn publish_ranges(jobs:&[Job],cuts:&[(u32,usize)],offsets:&mut Vec<usize>){
        offsets.clear();offsets.push(0);
        for &cut in cuts{
            offsets.push(jobs.partition_point(|j|j.order()<cut));
        }
        offsets.push(jobs.len());
    }
    fn max_load(prefix:&[u64],offsets:&[usize])->u64{
        offsets.windows(2).map(|w|prefix[w[1]]-prefix[w[0]]).max().unwrap_or(0)
    }

    // Journal keys have already been applied. Discard stale old jobs,
    // and merge only new/relocated live jobs into the stable Morton order.
    // The journal is unique by slot; equal-cell identity replacement
    // does not need a new job. No slot can occur in both streams.
    fn merge_delta(&mut self){
        self.delta_jobs.sort_unstable_by_key(|j|j.order());
        self.scratch.clear();
        self.scratch.reserve(self.jobs.len().saturating_add(self.delta_jobs.len()));
        let keys=&self.keys;
        let mut old=self.jobs.iter().copied().filter(|j|keys.get(j.slot)==Some(&j.key)).peekable();
        let mut new=self.delta_jobs.iter().copied().peekable();
        while let (Some(a),Some(b))=(old.peek(),new.peek()){
            if a.order()<b.order(){self.scratch.push(old.next().unwrap());}
            else{debug_assert_ne!(a.order(),b.order());self.scratch.push(new.next().unwrap());}
        }
        self.scratch.extend(old);self.scratch.extend(new);
        std::mem::swap(&mut self.jobs,&mut self.scratch);
    }
    pub(super) fn prepare(&mut self,players:&[Option<Player>],views:&[View],tick:u32,workers:usize){
        self.prepare_inner(players,views,tick,workers,None);
    }
    pub(super) fn prepare_indexed(&mut self,players:&[Option<Player>],views:&[View],tick:u32,workers:usize,spatial:&SpatialIndex){
        self.prepare_inner(players,views,tick,workers,Some(spatial));
    }
    fn prepare_inner(&mut self,players:&[Option<Player>],views:&[View],tick:u32,workers:usize,spatial:Option<&SpatialIndex>){
        assert!(workers>0);
        assert_eq!(players.len(),views.len());
        let reset=self.workers!=workers;
        let old_len=self.keys.len();
        let mut dirty=reset||old_len!=players.len();
        let mut merge=false;
        self.delta_jobs.clear();
        self.keys.resize(players.len(),ABSENT);
        self.workers=workers;
        // No job list rebuild for movement within the same base cell.
        // Slot reuse in the same cell is also valid: the job is a slot,
        // never an identity, and its new View is initialized by join().
        if let Some(s)=spatial{
            let delta=self.indexed_epoch==Some(s.previous_epoch());
            let update=|slot:usize,key:&mut u32|{
                let now=s.base_cell(slot).map_or(ABSENT,crate::view::spatial_order_cell);
                let changed=*key!=now;*key=now;changed
            };
            if delta{
                let eligible=self.delta_order&&!reset&&old_len<=players.len()&&
                    s.changed().len()<=self.jobs.len()/8;
                for &slot in s.changed(){
                    let changed=update(slot,&mut self.keys[slot]);dirty|=changed;
                    if eligible&&changed&&self.keys[slot]!=ABSENT{
                        self.delta_jobs.push(Job{key:self.keys[slot],slot});
                    }
                }
                merge=eligible;
            }else{
                for (slot,key) in self.keys.iter_mut().enumerate(){dirty|=update(slot,key);}
            }
            self.indexed_epoch=Some(s.epoch());
        }else{
            self.indexed_epoch=None;
            for (key,p) in self.keys.iter_mut().zip(players){
                let now=p.as_ref().map_or(ABSENT,|p|crate::view::spatial_order(p.x,p.y));
                dirty|=*key!=now;*key=now;
            }
        }
        if reset{
            self.cuts.clear();self.cuts.resize(workers-1,END);
            self.cursors.resize_with(workers,ClaimCursor::default);
        }
        if dirty{
            if merge{
                self.merge_delta();
            }else{
                self.jobs.clear();
                self.jobs.extend(self.keys.iter().enumerate().filter_map(|(slot,&key)|
                    (key!=ABSENT).then_some(Job{key,slot})));
                self.scratch.resize(self.jobs.len(),Job::default());
                radix(&self.jobs,&mut self.scratch,0);
                radix(&self.scratch,&mut self.jobs,9);
            }
            Self::publish_ranges(&self.jobs,&self.cuts,&mut self.offsets);
            #[cfg(test)]
            {self.rebuilds+=1;}
        }
        let scheduled=reset||tick%self.interval==0;
        let weighted_claims=self.weighted_steal&&self.steal_batch!=0&&workers>1;
        // Weighted stealing requires a fresh prefix even when the owner
        // cuts remain unchanged and adaptive rebalancing is disabled.
        if !scheduled&&!self.adaptive&&!weighted_claims{return;}
        // Read current hints even between full rebalance ticks. A migration
        // or new cohort can otherwise leave a single range overloaded for
        // eight ticks. The maximum individual represented weight also
        // bounds any contiguous schedule.
        self.prefix.clear();self.prefix.push(0);
        let mut total=0u64;
        let mut largest=0u64;
        for job in &self.jobs{
            let next=total.saturating_add(views[job.slot].spatial_work_hint(tick,self.phase_cost));
            largest=largest.max(next-total);
            total=next;
            self.prefix.push(total);
        }
        if workers==1||self.jobs.is_empty()||(!scheduled&&!self.adaptive){return;}
        let ideal=total.div_ceil(workers as u64);
        let lower=ideal.max(largest);
        let old=Self::max_load(&self.prefix,&self.offsets);
        // On intervening ticks, avoid searching/churning ownership for
        // small estimated imbalances. The periodic exact pass is retained.
        if !scheduled&&old<=lower.saturating_add(lower/8){return;}
        if self.partition==Partition::Minimax{
            // Skip the search whenever either necessary lower bound is met.
            if !reset&&old==lower{return;}
            let best=minimax_offsets(&self.prefix,workers,old,&mut self.proposed_offsets);
            if reset||best<old{
                self.proposed.clear();
                self.proposed.extend(self.proposed_offsets[1..workers].iter()
                    .map(|&pos|self.jobs.get(pos).map_or(END,|j|j.order())));
                debug_assert_eq!(Self::max_load(&self.prefix,&self.proposed_offsets),best);
                std::mem::swap(&mut self.cuts,&mut self.proposed);
                std::mem::swap(&mut self.offsets,&mut self.proposed_offsets);
            }
            // Retain the existing assignment on ties; no pointless migration.
            return;
        }
        if !reset&&old<=ideal.saturating_add(ideal/4){return;}
        // Contiguous ranges preserve spatial locality; a dense cell
        // can still be split by stable ascending slot order. Pick the
        // closest prefix weight to each ideal cumulative boundary.
        self.proposed.clear();
        for i in 1..workers{
            let target=((total as u128*i as u128)/workers as u128) as u64;
            let mut pos=self.prefix.partition_point(|&cost|cost<target);
            pos=pos.min(self.jobs.len());
            if pos>0&&target.saturating_sub(self.prefix[pos-1])<=self.prefix[pos].saturating_sub(target){
                pos-=1;
            }
            self.proposed.push(self.jobs.get(pos).map_or(END,|j|j.order()));
        }
        Self::publish_ranges(&self.jobs,&self.proposed,&mut self.proposed_offsets);
        let new=Self::max_load(&self.prefix,&self.proposed_offsets);
        // Avoid cache churn from small or noisy predicted improvements.
        if reset||(new<old&&old-new>=old.div_ceil(8)){
            std::mem::swap(&mut self.cuts,&mut self.proposed);
            std::mem::swap(&mut self.offsets,&mut self.proposed_offsets);
        }
    }

    pub(super) fn run<F,G>(&self,views:&mut[View],process:&F,finish:&G)->(u64,usize)
    where F:Fn(usize,&mut View)->(u64,usize)+Sync,G:Fn()+Sync{
        self.run_accounted(views,None,process,finish,0,None)
    }
    pub(super) fn run_accounted<F,G>(&self,views:&mut[View],cold:Option<&[Option<super::PlayerCold>]>,process:&F,finish:&G,
        phase:usize,mut port_phase:Option<&mut PortPhase>)->(u64,usize)
    where F:Fn(usize,&mut View)->(u64,usize)+Sync,G:Fn()+Sync{
        assert!(self.workers<=rayon::current_num_threads());
        debug_assert_eq!(self.offsets.len(),self.workers+1);
        debug_assert_eq!(self.offsets.last().copied(),Some(self.jobs.len()));
        #[cfg(debug_assertions)]
        {
            // Validate the exact publication consumed by the unsafe visit.
            assert_eq!(self.offsets.first(), Some(&0));
            assert!(self.offsets.windows(2).all(|w| w[0] <= w[1]));
            let mut visited = vec![false; views.len()];
            for job in &self.jobs {
                assert!(!std::mem::replace(&mut visited[job.slot], true));
            }
            assert!(visited.iter().zip(&self.keys).all(|(&seen,&key)| seen == (key != ABSENT)));
        }
        let tiles=AffineTiles::scheduled(views,cold);
        let steal=self.steal_batch!=0&&self.workers>1;
        let policy=if steal&&self.weighted_steal{
            assert_eq!(self.prefix.len(),self.jobs.len()+1);
            ClaimPolicy::weighted(self.steal_batch,&self.prefix)
        }else{ClaimPolicy::count(self.steal_batch)};
        if steal{
            debug_assert_eq!(self.cursors.len(),self.workers);
            for (cursor,&start) in self.cursors.iter().zip(&self.offsets){
                cursor.0.store(start,Ordering::Relaxed);
            }
        }
        let port_lookup=port_phase.as_deref();
        let workers=rayon::broadcast(|ctx|{
            let worker=ctx.index();
            let mut totals=(0,0);
            let mut port_deltas=[0i64;INLINE_PORT_DELTAS];
            let mut overflow_deltas=Vec::<(usize,i64)>::new();
            if worker>=self.workers{return (totals,port_deltas,overflow_deltas)}
            super::fanout_metrics::enter();
            let mut visit=|range:Range<usize>|{
                let claimed=&self.jobs[range];
                for (i,job) in claimed.iter().enumerate(){
                    // SAFETY: look ahead only inside this successful claim.
                    unsafe{tiles.warm(claimed,i,|j|j.slot);}
                    // SAFETY: prepare enumerates each live slot exactly once.
                    // Static ranges are disjoint; in steal mode successful
                    // monotone CAS claims partition each immutable range.
                    // No borrow survives visit(), and broadcast joins before
                    // any new publication or cursor reset.
                    totals=add_totals(totals,unsafe{tiles.visit(job.slot,1,process)});
                    let delta=unsafe{tiles.take_port_work_delta(job.slot)};
                    if delta!=0{
                        if let Some(port)=port_lookup.and_then(|p|p.port_for_slot(job.slot)){
                            if let Some(value)=port_deltas.get_mut(port){
                                *value=value.saturating_add(delta);
                            }else if let Some((_,value))=overflow_deltas.iter_mut().find(|(at,_)|*at==port){
                                *value=value.saturating_add(delta);
                            }else{overflow_deltas.push((port,delta));}
                        }
                    }
                }
            };
            if steal{
                while let Some(range)=next_claim(&self.cursors,&self.offsets,worker,policy){
                    visit(range);
                }
            }else{
                visit(self.offsets[worker]..self.offsets[worker+1]);
            }
            finish();
            (totals,port_deltas,overflow_deltas)
        });
        let mut totals=(0,0);
        for (worker_totals,deltas,overflow) in workers{
            totals=add_totals(totals,worker_totals);
            if let Some(ports)=port_phase.as_deref_mut(){
                ports.apply_inline_work_deltas(phase,&deltas);
                ports.apply_work_deltas(phase,&overflow);
            }
        }
        totals
    }
}

#[cfg(test)]
mod tests{
    use super::*;
    use crate::game::World;
    use crate::net::{ConnShared,Peer};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize,Ordering};
    use tide::map::TerrainMap;
    #[test]
    fn spatial_steal_claims_cover_skewed_ranges_without_duplicates(){
        let offsets=[0usize,0,3,3,7,503,521];
        for width in [8,16,32,64,128]{
            let cursors:Vec<_>=offsets[..offsets.len()-1].iter()
                .map(|&start|ClaimCursor(AtomicUsize::new(start))).collect();
            let visits:Vec<_>=(0..521).map(|_|AtomicUsize::new(0)).collect();
            std::thread::scope(|scope|{
                for home in 0..cursors.len(){
                    let cursors=&cursors;
                    let visits=&visits;
                    let offsets=&offsets;
                    scope.spawn(move||{
                        while let Some(range)=next_claim(cursors,offsets,home,ClaimPolicy::count(width)){
                            assert!(!range.is_empty()&&range.len()<=width);
                            assert!(offsets.windows(2).any(|w|w[0]<=range.start&&range.end<=w[1]));
                            for i in range{visits[i].fetch_add(1,Ordering::Relaxed);}
                        }
                    });
                }
            });
            assert!(visits.iter().all(|v|v.load(Ordering::Relaxed)==1));
            for (i,cursor) in cursors.iter().enumerate(){
                assert_eq!(cursor.0.load(Ordering::Relaxed),offsets[i+1]);
            }
        }
    }

    #[test]
    fn phase_specific_cost_keeps_cold_fallback_and_resets(){
        let mut v=View::default();
        assert_eq!(v.spatial_work_hint(0,true),64);
        v.record_spatial_work(0,100,true);
        assert_eq!(v.spatial_work_hint(1,true),100);
        v.record_spatial_work(1,500,true);
        assert_eq!(v.spatial_work_hint(4,true),100);
        assert_eq!(v.spatial_work_hint(5,true),500);
        assert_eq!(v.spatial_work_hint(5,false),200);
        v.record_spatial_work(5,u64::MAX,true);
        assert_eq!(v.spatial_work_hint(1,true),u32::MAX as u64);
        v=View::default();
        assert_eq!(v.spatial_work_hint(1,true),64);
    }

    #[test]
    fn weighted_spatial_claims_choose_cost_not_count_and_bound_width(){
        let prefix=[0,1,2,3,4,5,6,7,8,108,208];
        let offsets=[0,0,8,10];
        let cursors:Vec<_>=offsets[..3].iter()
            .map(|&start|ClaimCursor(AtomicUsize::new(start))).collect();
        let policy=ClaimPolicy{width:4,prefix:Some(&prefix),budget:3};
        // Eight cheap jobs lose to two heavy jobs; oversized jobs are alone.
        assert_eq!(next_claim(&cursors,&offsets,0,policy),Some(8..9));
        assert_eq!(next_claim(&cursors,&offsets,0,policy),Some(9..10));
        assert_eq!(next_claim(&cursors,&offsets,0,policy),Some(0..3));
        assert_eq!(next_claim(&cursors,&offsets,0,policy),Some(3..6));
        assert_eq!(next_claim(&cursors,&offsets,0,policy),Some(6..8));
        assert_eq!(next_claim(&cursors,&offsets,0,policy),None);
        let saturated=[0,u64::MAX,u64::MAX,u64::MAX];
        let p=ClaimPolicy::weighted(2,&saturated);
        assert_eq!(p.end(1,3),3);
        assert!(p.remaining(1,3)>(0,0));
    }

    #[test]
    fn weighted_spatial_claims_cover_concurrent_skewed_jobs(){
        let offsets=[0usize,0,5,31,31,520,521];
        let mut prefix=vec![0u64];
        for i in 0..521{
            prefix.push(prefix.last().copied().unwrap()+if i%17==0{50000}else{64+(i%19) as u64});
        }
        for width in [8,16,32,64,128]{
            let policy=ClaimPolicy::weighted(width,&prefix);
            let cursors:Vec<_>=offsets[..offsets.len()-1].iter()
                .map(|&start|ClaimCursor(AtomicUsize::new(start))).collect();
            let visits:Vec<_>=(0..521).map(|_|AtomicUsize::new(0)).collect();
            std::thread::scope(|scope|{
                for home in 0..cursors.len(){
                    let cursors=&cursors;
                    let visits=&visits;
                    let offsets=&offsets;
                    let prefix=&prefix;
                    scope.spawn(move||{
                        while let Some(range)=next_claim(cursors,offsets,home,policy){
                            assert!(!range.is_empty()&&range.len()<=width);
                            assert!(offsets.windows(2).any(|w|w[0]<=range.start&&range.end<=w[1]));
                            assert!(range.len()==1||prefix[range.end]-prefix[range.start]<=policy.budget);
                            for i in range{visits[i].fetch_add(1,Ordering::Relaxed);}
                        }
                    });
                }
            });
            assert!(visits.iter().all(|v|v.load(Ordering::Relaxed)==1));
        }
    }

    #[test]
    fn weighted_spatial_prefix_is_refreshed_without_adaptive_rebalance(){
        let mut w=World::new(42,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        for i in 1..=8u32{w.join(i,peer.clone(),format!("W{i}"));}
        let mut plan=SpatialWorkers::new(8);
        plan.phase_cost=true;
        plan.weighted_steal=true;
        plan.steal_batch=8;
        plan.prepare(&w.players,&w.views,0,2);
        let cuts=plan.offsets.clone();
        for v in &mut w.views{v.record_spatial_work(1,1000,true);}
        plan.prepare(&w.players,&w.views,1,2);
        assert_eq!(plan.offsets,cuts);
        assert_eq!(plan.prefix.last().copied(),Some(8000));
        assert_eq!(plan.prefix.len(),plan.jobs.len()+1);
    }

    #[test]
    fn adaptive_spatial_rebalances_before_periodic_tick_and_visits_once(){
        let mut w=World::new(42,TerrainMap::open());
        let mut plan=SpatialWorkers::new(8);
        plan.partition=Partition::Minimax;
        plan.adaptive=true;
        plan.steal_batch=16;
        let pool=rayon::ThreadPoolBuilder::new().num_threads(4).build().unwrap();
        pool.install(||{
            plan.prepare(&w.players,&w.views,0,4);
            let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
            for i in 0..128u32{
                w.join(i+1,peer.clone(),format!("A{i}"));
                let p=w.players[i as usize].as_mut().unwrap();
                p.x=5000.;p.y=5000.;
            }
            // The initial empty publication left all cuts at END.
            // Rebalance immediately rather than wait for tick 8.
            plan.prepare(&w.players,&w.views,1,4);
            assert_eq!(plan.offsets,[0,32,64,96,128]);
            let visits:Vec<_>=(0..128).map(|_|AtomicUsize::new(0)).collect();
            let finishes=AtomicUsize::new(0);
            for on in [false,true]{
                let totals=plan.run_accounted(&mut w.views,on.then_some(w.cold.as_slice()),&|slot,_|{
                    visits[slot].fetch_add(1,Ordering::Relaxed);
                    (1,1)
                },&||{finishes.fetch_add(1,Ordering::Relaxed);},0,None);
                assert_eq!(totals,(128,128));
            }
            assert!(visits.iter().all(|v|v.load(Ordering::Relaxed)==2));
            assert_eq!(finishes.load(Ordering::Relaxed),8);
        });
    }

    #[test]
    fn minimax_spatial_partition_matches_exhaustive_small_oracle(){
        // Enumerate every contiguous cut, including empty owners.
        fn oracle(prefix:&[u64],start:usize,workers:usize)->u64{
            let n=prefix.len()-1;
            if workers==1{return prefix[n]-prefix[start];}
            (start..=n).map(|end|(prefix[end]-prefix[start]).max(
                oracle(prefix,end,workers-1))).min().unwrap()
        }
        for n in 0..=6usize{
            for code in 0..3usize.pow(n as u32){
                let mut c=code;
                let mut prefix=vec![0u64];
                for _ in 0..n{
                    let next=*prefix.last().unwrap()+(c%3+1) as u64;
                    prefix.push(next);c/=3;
                }
                let total=*prefix.last().unwrap();
                for workers in 1..=5{
                    let mut offsets=Vec::new();
                    let best=minimax_offsets(&prefix,workers,total,&mut offsets);
                    assert_eq!(best,oracle(&prefix,0,workers));
                    assert_eq!(offsets.len(),workers+1);
                    assert_eq!(offsets[0],0);
                    assert_eq!(*offsets.last().unwrap(),n);
                    assert!(offsets.windows(2).all(|w|w[0]<=w[1]));
                    assert_eq!(SpatialWorkers::max_load(&prefix,&offsets),best);
                    assert!(feasible(&prefix,workers,best));
                    if best>0{assert!(!feasible(&prefix,workers,best-1));}
                }
            }
        }
    }

    #[test]
    fn minimax_spatial_partition_handles_saturation_and_existing_upper_bound(){
        let prefix=[0,1,u64::MAX-1,u64::MAX,u64::MAX];
        let mut offsets=Vec::new();
        let best=minimax_offsets(&prefix,3,u64::MAX,&mut offsets);
        assert_eq!(best,u64::MAX-2);
        assert_eq!(minimax_offsets(&prefix,3,best,&mut offsets),best);
        assert_eq!(SpatialWorkers::max_load(&prefix,&offsets),best);
    }

    #[test]
    fn spatial_owned_radix_matches_stable_morton_order(){
        let mut rng=tide::rng::SplitMix64(7821);
        for n in [0,1,31,1024,20000]{
            let jobs:Vec<_>=(0..n).map(|slot|Job{key:rng.below(1<<18),slot}).collect();
            let mut want=jobs.clone();
            want.sort_unstable_by_key(|j|j.order());
            let mut scratch=vec![Job::default();n];
            let mut actual=vec![Job::default();n];
            radix(&jobs,&mut scratch,0);radix(&scratch,&mut actual,9);
            assert_eq!(actual,want);
        }
    }

    #[test]
    fn sparse_spatial_delta_merge_matches_full_rebuild(){
        let mut plan=SpatialWorkers::new(4);
        plan.keys=(0..512).map(|i|(i%17) as u32).collect();
        plan.jobs=plan.keys.iter().enumerate().map(|(slot,&key)|Job{key,slot}).collect();
        plan.jobs.sort_unstable_by_key(|j|j.order());
        // Move earlier and later, remove, and append a new slot.
        plan.keys[1]=99;plan.keys[100]=0;plan.keys[222]=ABSENT;plan.keys.push(5);
        plan.delta_jobs=vec![Job{key:99,slot:1},Job{key:0,slot:100},Job{key:5,slot:512}];
        plan.merge_delta();
        let mut expected:Vec<_>=plan.keys.iter().enumerate().filter_map(|(slot,&key)|
            (key!=ABSENT).then_some(Job{key,slot})).collect();
        expected.sort_unstable_by_key(|j|j.order());
        assert_eq!(plan.jobs,expected);
        assert!(plan.jobs.windows(2).all(|p|p[0].order()<p[1].order()));
    }

    #[test]
    fn event_indexed_schedule_matches_reference_after_churn(){
        use crate::game::spatial_index::Mode;
        let mut w=World::new(42,TerrainMap::open());
        w.spatial_index=Some(SpatialIndex::new(Mode::Event));
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        for i in 1..=128u32{w.join(i,peer.clone(),format!("J{i}"));}
        let mut a=SpatialWorkers::new(4);
        let mut b=SpatialWorkers::new(4);
        b.delta_order=true;
        for tick in 0..40u32{
            if tick==10{
                w.event(crate::net::NetEv::Close{conn:30});
                w.join(1000,peer.clone(),"Replacement".into());
            }
            if tick==15{w.event(crate::net::NetEv::Close{conn:40});}
            if tick==20{w.join(1001,peer.clone(),"New".into());}
            for (slot,p) in w.players.iter_mut().enumerate(){
                let Some(p)=p else{continue;};
                if tick%5==0&&slot%3==0{
                    p.x=(p.x+25.).min(10000.);
                    w.spatial_index.as_mut().unwrap().after_step(slot,p,&w.axis_table);
                }
                w.views[slot].work_hint=64+(slot%7) as u64*300;
            }
            let threads=if tick<24{4}else{6};
            a.prepare(&w.players,&w.views,tick,threads);
            b.prepare_indexed(&w.players,&w.views,tick,threads,w.spatial_index.as_ref().unwrap());
            assert_eq!(a.keys,b.keys);
            assert_eq!(a.jobs,b.jobs);
            assert_eq!(a.cuts,b.cuts);
            assert_eq!(a.offsets,b.offsets);
            assert_eq!(a.rebuilds,b.rebuilds);
            w.spatial_index.as_mut().unwrap().finish_tick();
        }
    }

    #[test]
    fn spatial_owned_visits_live_slots_once_and_reuses_unchanged_ranges(){
        let mut w=World::new(42,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        let n=513usize;
        for i in 0..n{
            w.join(i as u32,peer.clone(),format!("T{i}"));
            let p=w.players[i].as_mut().unwrap();
            p.x=5001.+(i%3) as f32;p.y=5001.;
            w.views[i].work_hint=64+(i%17) as u64*300;
        }
        // Synthetic empty slots test scheduling only; no world
        // simulation or identity lookup is performed in this test.
        for i in (0..n).step_by(19){w.players[i]=None;}
        for workers in [1usize,3,6,8]{
            let pool=rayon::ThreadPoolBuilder::new().num_threads(workers).build().unwrap();
            let mut plan=SpatialWorkers::new(4);
            pool.install(||{
                plan.prepare(&w.players,&w.views,0,workers);
                let live=w.players.iter().flatten().count();
                let rebuilds=plan.rebuilds;
                let saved=plan.offsets.clone();
                let cuts=plan.cuts.clone();
                plan.prepare(&w.players,&w.views,1,workers);
                assert_eq!(plan.rebuilds,rebuilds);
                assert_eq!(plan.offsets,saved);assert_eq!(plan.cuts,cuts);
                let finishes=AtomicUsize::new(0);
                let visits:Vec<_>=(0..n).map(|_|AtomicUsize::new(0)).collect();
                let owners:Vec<_>=(0..n).map(|_|AtomicUsize::new(usize::MAX)).collect();
                let result=plan.run(&mut w.views,&|slot,_|{
                    visits[slot].fetch_add(1,Ordering::Relaxed);
                    owners[slot].store(rayon::current_thread_index().unwrap(),Ordering::Relaxed);
                    (1,slot)
                },&||{finishes.fetch_add(1,Ordering::Relaxed);});
                assert_eq!(result.0,live as u64);
                assert_eq!(finishes.load(Ordering::Relaxed),workers);
                for i in 0..n{assert_eq!(visits[i].load(Ordering::Relaxed),usize::from(w.players[i].is_some()));}
                for worker in 0..workers{
                    for job in &plan.jobs[plan.offsets[worker]..plan.offsets[worker+1]]{
                        assert_eq!(owners[job.slot].load(Ordering::Relaxed),worker);
                    }
                }
                // Crossing cell boundaries invalidates the order;
                // removing a slot must remove exactly its one job.
                let moved=w.players[1].as_mut().unwrap();
                moved.x=if moved.x<6000.{7000.}else{5000.};
                plan.prepare(&w.players,&w.views,4,workers);
                assert_eq!(plan.rebuilds,rebuilds+1);
                let keys:Vec<_>=plan.jobs.iter().map(|j|j.order()).collect();
                assert!(keys.windows(2).all(|p|p[0]<p[1]));
                assert_eq!(plan.jobs.len(),live);
            });
        }
    }
}
