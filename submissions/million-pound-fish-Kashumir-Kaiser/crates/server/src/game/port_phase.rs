//! Port-owned synchronous fanout. Default jobs are whole ports.
//! One worker processes its viewers and flushes that port before taking
//! another job. Six-worker handoffs fence port ownership. With measured
//! stragglers, six or eight synchronous workers can claim disjoint ranges
//! on the same socket, using independent worker-local output batches.
//! Cost-bounded planning and whole-port stealing preserve
//! exactly-once viewer ownership, independent of visibility membership.
use super::{add_totals,AffineTiles,Player};
use crate::view::View;
use std::{cmp::Reverse,sync::{OnceLock,atomic::{AtomicU64,AtomicUsize,Ordering}},time::Instant};

fn measured()->bool{
    static ENABLED:OnceLock<bool>=OnceLock::new();
    *ENABLED.get_or_init(||match std::env::var("TIDE_PORT_COST").as_deref().unwrap_or("work"){
        "work"=>false,"elapsed"=>true,
        v=>panic!("unknown TIDE_PORT_COST={v}; use work or elapsed"),
    })
}

fn elapsed_weight(sample_ns:u64,sample_work:u64,current_work:u64,fallback_ns:u64,age:u32)->u64{
    if sample_ns==0||sample_work==0||age>=64{return fallback_ns;}
    let measured=((sample_ns as u128*current_work as u128)/sample_work as u128).min(u64::MAX as u128) as u64;
    let old=age as u128;
    (((measured as u128*(64-old))+(fallback_ns as u128*old))/64).min(u64::MAX as u128) as u64
}

const MAX_PORT_JOBS:usize=24;
const PORT_SEARCH_NODES:usize=4096;

// For a tiny indivisible-job problem, start with LPT and improve the
// incumbent using bounded branch-and-bound. u128 sums avoid overflow
// even for MAX_PORT_JOBS saturated u64 measurements. Identical bin loads
// are symmetric for this objective. Budget exhaustion preserves a
// feasible schedule but is explicitly not an optimality certificate.
#[derive(Clone,Debug)]
struct PortAssignment{
    homes:[u64;MAX_PORT_JOBS],
    makespan:u128,
    lower:u128,
    exact:bool,
}
fn bounded_assignment(weights:&[u64],workers:usize,budget:usize)->PortAssignment{
    bounded_assignment_with_history(weights,workers,budget,None)
}
fn bounded_assignment_with_history(weights:&[u64],workers:usize,budget:usize,
                                   previous_owner:Option<&[usize]>)->PortAssignment{
    assert!(workers>0&&weights.len()<=MAX_PORT_JOBS);
    debug_assert!(weights.windows(2).all(|w|w[0]>=w[1]));
    if weights.is_empty(){return PortAssignment{homes:[0;MAX_PORT_JOBS],makespan:0,lower:0,exact:true};}
    let m=workers.min(weights.len());
    let sum=weights.iter().map(|&w|w as u128).sum::<u128>();
    let mut lower=partition_lower_bound(weights,m,sum);
    if m==8&&weights.len()==16{
        // Any triple costs at least the three lightest jobs. With no
        // triple, swapping partners to pair the extremes is minimax.
        let pairs=(0..8).map(|i|weights[i] as u128+weights[15-i] as u128).max().unwrap();
        lower=lower.max(pairs.min(weights[13..].iter().map(|&x|x as u128).sum()));
    }
    let mut loads=[0u128;MAX_PORT_JOBS];
    let mut best_owner=[0usize;MAX_PORT_JOBS];
    for (i,&weight) in weights.iter().enumerate(){
        let worker=(0..m).min_by_key(|&j|(loads[j],j)).unwrap();
        loads[worker]+=weight as u128;best_owner[i]=worker;
    }
    let mut best=loads[..m].iter().copied().max().unwrap();
    let mut best_migrations=previous_owner.map_or(0,|previous|
        best_owner[..weights.len()].iter().enumerate()
            .filter(|(i,worker)|previous.get(*i).is_some_and(|&old|old!=usize::MAX&&old!=**worker))
            .count());
    let has_history=previous_owner.is_some_and(|previous|
        previous.iter().take(weights.len()).any(|&worker|worker!=usize::MAX));
    if has_history{
        let mut loads=[0u128;MAX_PORT_JOBS];
        let mut owners=[usize::MAX;MAX_PORT_JOBS];
        let mut migrations=0;
        for (i,&weight) in weights.iter().enumerate(){
            let preferred=previous_owner.and_then(|p|p.get(i)).copied()
                .filter(|&worker|worker<m).unwrap_or_else(||{
                    (0..m).min_by_key(|&worker|(loads[worker],worker)).unwrap()
                });
            owners[i]=preferred;loads[preferred]+=weight as u128;
            if previous_owner.and_then(|p|p.get(i))
                .is_some_and(|&old|old!=usize::MAX&&old!=preferred){migrations+=1;}
        }
        let makespan=loads[..m].iter().copied().max().unwrap_or(0);
        if makespan<best||makespan==best&&migrations<best_migrations{
            best=makespan;best_owner=owners;best_migrations=migrations;
        }
    }
    if m==8&&weights.len()==16{
        let mut cost=0;
        let mut owners=[0;MAX_PORT_JOBS];
        let mut free=0xffu16;
        for i in 0..8{
            let j=15-i;
            cost=cost.max(weights[i] as u128+weights[j] as u128);
            let w=[i,j].into_iter().filter_map(|k|previous_owner?.get(k).copied())
                .find(|&w|w<8&&(free&(1<<w))!=0).unwrap_or(free.trailing_zeros() as usize);
            free&=!(1<<w);
            owners[i]=w;owners[j]=w;
        }
        if cost<best{
            best=cost;best_owner=owners;
            best_migrations=(0..16).filter(|&i|previous_owner.and_then(|p|p.get(i))
                .is_some_and(|&w|w!=usize::MAX&&w!=owners[i])).count();
        }
    }
    let mut remaining=budget;
    let mut exhausted=false;
    let mut current=[0usize;MAX_PORT_JOBS];
    loads.fill(0);
    // Stop once the completion-time lower bound is reached. The seeded
    // prior-owner assignment remains the tie preference at that bound.
    fn search(weights:&[u64],i:usize,loads:&mut[u128],
        current:&mut[usize;MAX_PORT_JOBS],best_owner:&mut[usize;MAX_PORT_JOBS],
        best:&mut u128,best_migrations:&mut usize,lower:u128,remaining:&mut usize,
        exhausted:&mut bool,previous_owner:Option<&[usize]>,migrations:usize){
        if *best==lower{return;}
        if *remaining==0{*exhausted=true;return;}
        *remaining-=1;
        if i==weights.len(){
            let makespan=loads.iter().copied().max().unwrap_or(0);
            if makespan<*best||(makespan==*best&&migrations<*best_migrations){
                *best=makespan;*best_migrations=migrations;*best_owner=*current;
            }
            return;
        }
        // Try the least-loaded bin first, then every other distinct load.
        // The search uses fixed stack storage, not a heap per node.
        let mut order=[0usize;MAX_PORT_JOBS];
        for (j,dest) in order[..loads.len()].iter_mut().enumerate(){*dest=j;}
        order[..loads.len()].sort_unstable_by_key(|&j|(loads[j],j));
        for (position,&j) in order[..loads.len()].iter().enumerate(){
            let old=loads[j];
            let symmetric=order[..position].iter().any(|&other|{
                if loads[other]!=old{return false;}
                (i..weights.len()).all(|job|{
                    let owner=previous_owner.and_then(|owners|owners.get(job))
                        .copied().unwrap_or(usize::MAX);
                    (owner==j)==(owner==other)
                })
            });
            if symmetric{continue;}
            let next=old+weights[i] as u128;
            if next>*best{continue;}
            loads[j]=next;current[i]=j;
            let moved=previous_owner.and_then(|owners|owners.get(i))
                .is_some_and(|&owner|owner!=usize::MAX&&owner!=j);
            search(weights,i+1,loads,current,best_owner,best,best_migrations,lower,remaining,
                exhausted,previous_owner,migrations+usize::from(moved));
            loads[j]=old;
            if *best==lower||*exhausted{return;}
        }
    }
    if best>lower{
        search(weights,0,&mut loads[..m],&mut current,&mut best_owner,
            &mut best,&mut best_migrations,lower,&mut remaining,&mut exhausted,
            previous_owner,0);
    }
    let mut homes=[0u64;MAX_PORT_JOBS];
    for (i,&worker) in best_owner[..weights.len()].iter().enumerate(){homes[worker]|=1u64<<i;}
    PortAssignment{homes,makespan:best,lower,exact:best==lower||!exhausted}
}

fn partition_lower_bound(weights:&[u64],workers:usize,total:u128)->u128{
    if weights.is_empty(){return 0;}
    let m=workers.min(weights.len());
    let mut lower=(weights[0] as u128).max(total.div_ceil(m as u128));
    // Among the heaviest m*k+1 jobs, some worker receives at least
    // k+1. The lightest k+1 jobs in that prefix give a valid bound.
    for k in 1..{
        let end=m*k+1;
        if end>weights.len(){break;}
        let start=end-(k+1);
        let bound=weights[start..end].iter().map(|&w|w as u128).sum();
        lower=lower.max(bound);
    }
    lower
}

fn claim_port(pending:&AtomicU64,home:u64)->Option<usize>{
    let mut old=pending.load(Ordering::Relaxed);
    while old!=0{
        let local=old&home;
        let eligible=if local!=0{local}else{old};
        // Ranks are descending predicted cost. Home jobs have priority;
        // idle workers steal a whole port, never a partially sent port.
        let index=eligible.trailing_zeros() as usize;
        match pending.compare_exchange_weak(old,old&!(1u64<<index),Ordering::Relaxed,Ordering::Relaxed){
            Ok(_)=>return Some(index),Err(now)=>old=now,
        }
    }
    None
}

fn balanced_enough(makespan:u128,total:u128,workers:usize)->bool{
    if workers<2||total==0{return false;}
    // Admit port ownership only when predicted imbalance over the
    // divisible-work average is <=12.5%. An oversized individual port
    // does not get to inflate this admission threshold.
    makespan.saturating_mul(8).saturating_mul(workers as u128)<=total.saturating_mul(9)
}
fn bounded_configured()->bool{
    static ENABLED:OnceLock<bool>=OnceLock::new();
    *ENABLED.get_or_init(||match std::env::var("TIDE_PORT_PARTITION").as_deref().unwrap_or("dynamic"){
        "dynamic"=>false,"bounded"=>true,
        v=>panic!("unknown TIDE_PORT_PARTITION={v}; use dynamic or bounded"),
    })
}

#[derive(Clone,Copy,Debug)]
pub(super) struct SplitPlan {
    // The first 12 slots are whole jobs. Slots 12..16 refer to the
    // four highest predicted costs in the original descending order.
    ranks:[usize;16],
    cuts:[usize;4],
    finish:u128,
}
struct RangeJob{
    port:usize,
    slots:std::ops::Range<usize>,
    cost:u128,
    split:bool,
}
fn range_target()->usize{
    static TARGET:OnceLock<usize>=OnceLock::new();
    *TARGET.get_or_init(||match std::env::var("TIDE_FAN_EARLY_RANGES").as_deref().unwrap_or("0").parse(){
        Ok(n @ (0|64|80|96|128))=>n,
        _=>panic!("TIDE_FAN_EARLY_RANGES must be 0, 64, 80, 96 or 128"),
    })
}

// Each phase predicts its next visit, four ticks away. The totals are
// collected by the existing demand reduction, without a second view scan.
#[derive(Default)]
struct Forecast{
    tick:Option<u32>,bytes:[u64;16],ports:u16,hold:[u8;16],
}
impl Forecast{
    fn observe(&mut self,tick:u32,median:u64,last:u64,ports:&[crate::udp::PortDemand;16]){
        let fresh=self.tick==Some(tick.wrapping_sub(4));
        self.tick=Some(tick);
        self.ports=0;
        let total=ports.iter().map(|p|p.pressure_bytes).sum::<u64>();
        for (port,p) in ports.iter().enumerate(){
            let old=std::mem::replace(&mut self.bytes[port],p.pressure_bytes);
            let growing=fresh&&old!=0&&p.pressure_bytes>old+old/16;
            // A busy tick alone is insufficient. Look for a climbing
            // load, large trains, or a concentrated reliable turnover.
            let busy=p.pressure_bytes>=4<<20&&p.pressure_bytes*20>=total;
            let churn=p.changes>=64<<10||p.large>=4;
            let skew=last.saturating_sub(median)>=1000;
            let hold=&mut self.hold[port];
            if !fresh||!busy||last<28000{*hold=0;}
            if busy&&last>=32000&&(growing||churn&&(skew||last>=40000)){
                *hold=4;
            }
            if *hold>0{self.ports|=1<<port;*hold-=1;}
        }
    }
    fn mask(&self,tick:u32)->u16{
        if self.tick==Some(tick.wrapping_sub(4)){self.ports}else{0}
    }
}
#[derive(Default)]
pub(super) struct PortPhase{
    forecast:[Forecast;4],
    ranges:Vec<RangeJob>,
    lag:[u8;4],
    range_visits:[u8;4],
    active_limit:usize,
    ports:Vec<Vec<usize>>,
    locations:Vec<Option<(usize,usize)>>,
    weights:Vec<[u64;4]>,
    actual_owner:Vec<AtomicUsize>,
    observed:Vec<AtomicU64>,
    observed_variable:Vec<AtomicU64>,
    elapsed:Vec<[u64;4]>,
    sampled_work:Vec<[u64;4]>,
    elapsed_tick:Vec<[Option<u32>;4]>,
    elapsed_observed:Vec<AtomicU64>,
    order:Vec<usize>,
    previous_rank:Vec<usize>,
    previous_owner:Vec<usize>,
    ranked:Vec<(usize,u64)>,
    registered:usize,
    last_sort:Option<u32>,
    sort_scratch:Vec<(u32,usize)>,
    assignment:Option<PortAssignment>,
    global_ns_per_viewer:f64,
    global_ns_per_variable:f64,
    calibration:[f64;5],
}

#[inline]
fn morton(x:f32,y:f32)->u32{
    // The authoritative 25-unit terrain grid covers 400x400 cells.
    // Interleave nine bits per coordinate, independent of socket ownership.
    fn spread(mut n:u32)->u32{
        n&=0x1ff;
        n=(n|(n<<8))&0x0000ff00ff;
        n=(n|(n<<4))&0x000f0f0f;
        n=(n|(n<<2))&0x00333333;
        (n|(n<<1))&0x00555555
    }
    spread((x/25.0).clamp(0.0,399.0) as u32)
        |(spread((y/25.0).clamp(0.0,399.0) as u32)<<1)
}
impl PortPhase{
    pub(super) fn join(&mut self,slot:usize,port:usize){
        if self.ports.len()<=port{
            self.ports.resize_with(port+1,Vec::new);
            self.weights.resize(port+1,[0;4]);
            self.actual_owner.resize_with(port+1,||AtomicUsize::new(usize::MAX));
            self.observed.resize_with(port+1,AtomicU64::default);
            self.observed_variable.resize_with(port+1,AtomicU64::default);
            self.elapsed.resize(port+1,[0;4]);
            self.sampled_work.resize(port+1,[0;4]);
            self.elapsed_tick.resize(port+1,[None;4]);
            self.elapsed_observed.resize_with(port+1,AtomicU64::default);
        }
        if self.locations.len()<=slot{self.locations.resize(slot+1,None);}
        assert!(self.locations[slot].is_none(),"duplicate port-phase viewer");
        let pos=self.ports[port].len();
        self.ports[port].push(slot);
        self.locations[slot]=Some((port,pos));
        for phase in 0..4{self.weights[port][phase]=self.weights[port][phase].saturating_add(64);}
        self.registered+=1;
    }
    pub(super) fn contains(&self,slot:usize)->bool{
        self.locations.get(slot).is_some_and(|entry|entry.is_some())
    }
    pub(super) fn registered(&self)->usize{self.registered}
    pub(super) fn port_for_slot(&self,slot:usize)->Option<usize>{
        self.locations.get(slot).and_then(|entry|entry.map(|(port,_)|port))
    }
    pub(super) fn close(&mut self,slot:usize,contribution:[u64;4]){
        let (port,pos)=self.locations[slot].take().expect("registered port-phase viewer");
        self.registered-=1;
        let list=&mut self.ports[port];
        assert_eq!(list.swap_remove(pos),slot);
        if pos<list.len(){self.locations[list[pos]]=Some((port,pos));}
        if list.is_empty(){
            self.weights[port]=[0;4];self.elapsed[port]=[0;4];
            self.sampled_work[port]=[0;4];self.elapsed_tick[port]=[None;4];
            self.actual_owner[port].store(usize::MAX,Ordering::Relaxed);
        }else{
            for (weight,old) in self.weights[port].iter_mut().zip(contribution){
                *weight=weight.saturating_sub(old);
            }
        }
    }
    pub(super) fn apply_work_deltas(&mut self,phase:usize,deltas:&[(usize,i64)]){
        for &(port,delta) in deltas{
            let weight=&mut self.weights[port][phase];
            if delta>=0{*weight=weight.saturating_add(delta as u64);}
            else{*weight=weight.saturating_sub(delta.unsigned_abs());}
        }
    }
    pub(super) fn apply_inline_work_deltas(&mut self,phase:usize,deltas:&[i64]){
        for (port,&delta) in deltas.iter().take(self.weights.len()).enumerate(){
            let weight=&mut self.weights[port][phase];
            if delta>=0{*weight=weight.saturating_add(delta as u64);}
            else{*weight=weight.saturating_sub(delta.unsigned_abs());}
        }
    }
    fn resort(&mut self,players:&[Option<Player>],tick:u32,first:bool){
        // Adaptive ownership may skip the scheduled modulo-16 tick.
        // Remember the last real sort, and compute each Morton key once.
        if tick%16!=0&&!self.last_sort.map_or(first,|t|tick.wrapping_sub(t)>=16){return;}
        for (port,slots) in self.ports.iter_mut().enumerate(){
            self.sort_scratch.clear();
            self.sort_scratch.extend(slots.iter().map(|&slot|{
                let p=players[slot].as_ref().expect("live port-phase viewer");
                (morton(p.x,p.y),slot)
            }));
            self.sort_scratch.sort_unstable();
            for (i,((_,slot),dest)) in self.sort_scratch.iter().copied().zip(slots.iter_mut()).enumerate(){
                *dest=slot;self.locations[slot]=Some((port,i));
            }
        }
        self.last_sort=Some(tick);
    }
    fn order_ranked(&mut self){
        self.previous_owner.resize(self.ports.len(),usize::MAX);
        for (port,owner) in self.previous_owner.iter_mut().enumerate(){
            *owner=self.actual_owner[port].load(Ordering::Relaxed);
        }
        self.assignment=None;
        self.previous_rank.resize(self.ports.len(),usize::MAX);
        self.previous_rank.fill(usize::MAX);
        for (rank,&port) in self.order.iter().enumerate(){self.previous_rank[port]=rank;}
        let previous_rank=&self.previous_rank;
        self.ranked.sort_unstable_by_key(|&(p,cost)|(Reverse(cost),previous_rank[p],p));
        self.order.clear();self.order.extend(self.ranked.iter().map(|&(p,_)|p));
        self.assignment=None;
    }
    fn reset_observation(&self){
        for &p in &self.order{self.observed[p].store(0,Ordering::Relaxed);}
    }
    fn build_assignment(&self,workers:usize,budget:usize)->Option<PortAssignment>{
        if self.ranked.len()>MAX_PORT_JOBS{return None;}
        let mut weights=[0u64;MAX_PORT_JOBS];
        let mut owners=[usize::MAX;MAX_PORT_JOBS];
        for (i,&(port,cost)) in self.ranked.iter().enumerate(){
            weights[i]=cost;
            owners[i]=self.previous_owner.get(port).copied()
                .filter(|&owner|owner<workers.min(self.ranked.len())).unwrap_or(usize::MAX);
        }
        Some(bounded_assignment_with_history(&weights[..self.ranked.len()],workers,budget,
            Some(&owners[..self.ranked.len()])))
    }
    fn estimated_cost(&self,port:usize,phase:usize,tick:u32,work:u64,viewers:usize,variable:u64)->u64{
        if !measured(){return work;}
        // Calibrate fixed viewer overhead separately from geometry and
        // transmission work. Cold defaults preserve the old 2 us/viewer.
        let fixed=if self.global_ns_per_viewer>0.0{self.global_ns_per_viewer}else{2000.0};
        let variable_rate=if self.global_ns_per_variable>0.0{self.global_ns_per_variable}else{31.0};
        let fallback=(viewers as f64*fixed+variable as f64*variable_rate)
            .clamp(1.0,u64::MAX as f64) as u64;
        let age=self.elapsed_tick[port][phase].map_or(64,|at|tick.wrapping_sub(at));
        elapsed_weight(self.elapsed[port][phase],self.sampled_work[port][phase],work,
            fallback,age)
    }
    pub(super) fn prepare(&mut self,players:&[Option<Player>],tick:u32){
        self.resort(players,tick,false);
        let phase=(tick%4) as usize;
        self.ranked.clear();
        for (p,slots) in self.ports.iter().enumerate(){
            if slots.is_empty(){continue;}
            let n=slots.len();
            let cold=(n as u64).saturating_mul(64);
            let work=self.weights[p][phase].max(cold);
            let cost=self.estimated_cost(p,phase,tick,work,n,work.saturating_sub(cold));
            self.ranked.push((p,cost));
        }
        self.order_ranked();
        let budget=if bounded_configured(){PORT_SEARCH_NODES}else{0};
        self.assignment=self.build_assignment(rayon::current_num_threads(),budget);
        self.reset_observation();
    }
    // Same phase/candidate/byte units as the spatial scheduler. This
    // estimates a lower-cost-model alternative before running either
    // scheduler; no benchmark client or map-specific behavior is used.
    #[cfg(test)]
    fn prepare_adaptive(&mut self,players:&[Option<Player>],tick:u32,workers:usize)->bool{
        self.choose(players,tick,workers,None).is_some()
    }
    // None means spatial fallback. A viable port route is either a whole
    // assignment or a complete split schedule, never an unowned suffix.
    pub(super) fn choose(&mut self,players:&[Option<Player>],tick:u32,workers:usize,
        split_views:Option<&[View]>)->Option<Option<SplitPlan>>{
        self.ranked.clear();
        if workers<2{return None;}
        let phase=(tick%4) as usize;
        for (p,slots) in self.ports.iter().enumerate(){
            if slots.is_empty(){continue;}
            let cold=(slots.len() as u64).saturating_mul(64);
            let work=self.weights[p][phase].max(cold);
            let cost=self.estimated_cost(p,phase,tick,work,slots.len(),work.saturating_sub(cold));
            self.ranked.push((p,cost));
        }
        if self.ranked.len()<workers||self.ranked.len()>MAX_PORT_JOBS{return None;}
        self.order_ranked();
        let use_bounded=bounded_configured();
        let total=self.ranked.iter().map(|&(_,cost)|cost as u128).sum::<u128>();
        let plan=self.build_assignment(workers,if use_bounded{PORT_SEARCH_NODES}else{0})?;
        let mut split=None;
        let may_cut=workers==6&&self.order.len()==16&&self.registered>=1024&&split_views.is_some();
        if may_cut{
            self.resort(players,tick,true);
            split=self.split_six(split_views.unwrap(),tick).filter(|p|
                balanced_enough(p.finish,total,6)&&p.finish*100<plan.makespan*96);
        }
        if split.is_none()&&!balanced_enough(plan.makespan,total,workers){return None;}
        self.assignment=Some(plan);
        if !may_cut{self.resort(players,tick,true);}
        self.reset_observation();
        Some(split)
    }
    fn split_six(&self,views:&[View],tick:u32)->Option<SplitPlan>{
        if self.order.len()!=16||self.registered<1024{return None}
        let phase=tick as usize%4;
        let cost=|rank:usize|self.ranked[rank].1 as u128;
        let mut pairs:[usize;6]=[0,1,2,3,4,5];
        pairs.sort_by_key(|&r|cost(4+r)+cost(15-r));
        let mut ranks=[0;16];
        let mut load=[0u128;6];
        let mut cuts=[0usize;4];
        for (w,r) in pairs.into_iter().enumerate(){
            ranks[w*2]=4+r;ranks[w*2+1]=15-r;
            load[w]=cost(4+r)+cost(15-r);
        }
        // Assign the largest suffix to the lightest whole pair. E and F
        // produce the four prefixes in order 0/3 and 1/2 respectively.
        let mut prefix_load=[0u128;2];
        for i in [0,1,2,3]{
            ranks[12+i]=i;
            let port=self.order[i];
            let slots=&self.ports[port];
            let sum=self.weights[port][phase] as u128;
            if slots.len()<3||sum==0{return None}
            let mut prefix=0u128;
            for (j,&slot) in slots.iter().enumerate(){
                prefix+=views[slot].port_work_contributions()[phase] as u128;
                if prefix*3>=sum{cuts[i]=j+1;break}
            }
            if cuts[i]==0||cuts[i]>=slots.len()||prefix>=sum{return None}
            let time=(cost(i)*prefix).div_ceil(sum);
            let lane=usize::from(i==1||i==2);
            prefix_load[lane]+=time;
            load[i]=load[i].max(prefix_load[lane])+cost(i)-time;
        }
        for lane in 0..2{load[4+lane]+=prefix_load[lane];}
        Some(SplitPlan{ranks,cuts,finish:load.into_iter().max()?})
    }
    pub(super) fn run_six<F,H,G>(&mut self,tiles:AffineTiles<'_>,tick:u32,plan:SplitPlan,
        process:&F,flush:&H,finish:&G)->(u64,usize)
    where F:Fn(usize,&mut View)->(u64,usize)+Sync,H:Fn(usize)+Sync,G:Fn()+Sync{
        assert!(rayon::current_num_threads()>=6);
        let phase=tick as usize%4;
        let SplitPlan{ranks,cuts,..}=plan;
        let hand:[AtomicUsize;4]=Default::default();
        let part=|rank:usize,start:usize,end:usize,worker:usize|{
            let port=self.order[ranks[rank]];
            let mut total=(0,0);
            let mut cost=0u64;
            let claimed=&self.ports[port][start..end];
            for (i,&slot) in claimed.iter().enumerate(){
                // SAFETY: same exclusive claim as visit below, including both lookahead slots.
                unsafe{tiles.warm(claimed,i,|&s|s);}
                // SAFETY: ports are disjoint and split intervals are
                // half-open, exhaustive and claimed exactly once.
                total=add_totals(total,unsafe{tiles.visit(slot,1,process)});
                cost+=unsafe{tiles.port_cost(slot,phase)};
                let _=unsafe{tiles.take_port_work_delta(slot)};
            }
            flush(port);
            self.actual_owner[port].store(worker,Ordering::Relaxed);
            self.observed[port].fetch_add(cost,Ordering::Relaxed);
            total
        };
        let len=|rank:usize|self.ports[self.order[ranks[rank]]].len();
        let mut total=rayon::broadcast(|ctx|{
            let w=ctx.index();let mut t=(0,0);
            if w>=6{return t}
            super::fanout_metrics::enter();
            if w>=4{
                for i in [[0,3],[1,2]][w-4]{
                    t=add_totals(t,part(12+i,0,cuts[i],w));
                    hand[i].store(1,Ordering::Release);
                }
            }
            for r in w*2..w*2+2{t=add_totals(t,part(r,0,len(r),w));}
            if w<4&&hand[w].load(Ordering::Acquire)==1{
                t=add_totals(t,part(12+w,cuts[w],len(12+w),w));
                hand[w].store(2,Ordering::Release);
            }
            finish();t
        }).into_iter().fold((0,0),add_totals);
        // Never spin waiting on a descheduled producer. The first join
        // proves all missing suffixes are ready for exclusive transfer.
        if hand.iter().any(|a|a.load(Ordering::Acquire)!=2){
            let rest=rayon::broadcast(|ctx|{
                let i=ctx.index();
                if i>=4||hand[i].load(Ordering::Acquire)==2{return (0,0)}
                super::fanout_metrics::enter();
                let t=part(12+i,cuts[i],len(12+i),i);finish();t
            }).into_iter().fold((0,0),add_totals);
            total=add_totals(total,rest);
        }
        for &port in &self.order{
            self.weights[port][phase]=self.observed[port].load(Ordering::Relaxed);
            self.elapsed_tick[port][phase]=None;
        }
        total
    }
    // Compare joined worker completion times within a survey phase.
    // A uniformly slow tick gets no extra flushes. Two observations
    // enable eight visits, then reassess using whole ports or spatial jobs.
    pub(super) fn finish_skew(&mut self,tick:u32,median:u64,last:u64,ranged:bool){
        let phase=tick as usize%4;
        if ranged{
            self.range_visits[phase]=self.range_visits[phase].saturating_sub(1);
            return
        }
        let lag=&mut self.lag[phase];
        if median>0&&last>=30000&&last-median>=2000.max(median/8){
            *lag+=1;
            if *lag>=2{self.range_visits[phase]=8;*lag=0;}
        }else{*lag=lag.saturating_sub(1);}
    }
    pub(super) fn forecast(&mut self,tick:u32,median:u64,last:u64,ports:&[crate::udp::PortDemand;16]){
        if range_target()!=0{self.forecast[tick as usize%4].observe(tick,median,last,ports);}
    }
    // Called after choose() has ranked the live ports. The single-owner
    // queued pipeline may never use this inline-only range scheduler.
    pub(super) fn prepare_ranges(&mut self,players:&[Option<Player>],views:&[View],tick:u32,
                                 already_sorted:bool,workers:usize)->bool{
        self.prepare_ranges_for(players,views,tick,already_sorted,workers,range_target())
    }
    fn prepare_ranges_for(&mut self,players:&[Option<Player>],views:&[View],tick:u32,
                            already_sorted:bool,workers:usize,target:usize)->bool{
        let phase=tick as usize%4;
        let predicted=if target==0{0}else{self.forecast[phase].mask(tick)};
        let reactive=workers==8&&self.range_visits[phase]>0;
        if (!reactive&&predicted==0)||self.registered<1024||self.ranked.len()!=16{return false;}
        self.active_limit=workers;
        if !already_sorted{self.resort(players,tick,true);}
        self.ranges.clear();
        let total=self.ranked.iter().map(|r|r.1 as u128).sum::<u128>().max(1);
        let mut divided=false;
        for (rank,&(port,cost)) in self.ranked.iter().enumerate(){
            let slots=&self.ports[port];
            let parts=if port<16&&predicted&(1u16<<port)!=0{
                slots.len().div_ceil(target).clamp(2,32)
            }else if reactive&&rank<4{
                (32*cost as u128).div_ceil(total).clamp(2,8) as usize
            }else{1}.min((slots.len()/32).max(1));
            let work=self.weights[port][phase] as u128;
            let mut start=0;
            let mut assigned=0;
            if parts>1&&work>0{
                let mut prefix=0;
                let mut cut=1;
                for (i,&slot) in slots.iter().enumerate(){
                    prefix+=views[slot].port_work_contributions()[phase] as u128;
                    if i+1-start<32||slots.len()-i-1<32{continue;}
                    if prefix*parts as u128>=work*cut{
                        let end_cost=cost as u128*prefix.min(work)/work;
                        self.ranges.push(RangeJob{port,slots:start..i+1,
                            cost:end_cost-assigned,split:true});
                        start=i+1;assigned=end_cost;divided=true;
                        cut+=1;
                        if cut==parts as u128{break}
                    }
                }
            }
            self.ranges.push(RangeJob{port,slots:start..slots.len(),
                cost:cost as u128-assigned,split:start>0});
            self.observed[port].store(0,Ordering::Relaxed);
            self.elapsed_observed[port].store(0,Ordering::Relaxed);
        }
        self.ranges.sort_unstable_by_key(|j|(Reverse(j.cost),j.port,j.slots.start));
        divided
    }
    pub(super) fn run_ranges<F,H,G>(&mut self,tiles:AffineTiles<'_>,tick:u32,
        process:&F,flush:&H,finish:&G)->(u64,usize)
    where F:Fn(usize,&mut View)->(u64,usize)+Sync,H:Fn(usize)+Sync,G:Fn()+Sync{
        assert_eq!(rayon::current_num_threads(),8);
        #[cfg(target_os="linux")]
        assert!(!crate::udp::port_queue::active());
        let phase=tick as usize%4;
        let next=AtomicUsize::new(0);
        let totals=rayon::broadcast(|ctx|{
            let mut total=(0,0);
            if ctx.index()>=self.active_limit{return total}
            super::fanout_metrics::enter();
            while let Some(job)=self.ranges.get(next.fetch_add(1,Ordering::Relaxed)){
                let port=job.port;
                let started=Instant::now();
                let mut work=0u64;
                let claimed=&self.ports[port][job.slots.clone()];
                for (i,&slot) in claimed.iter().enumerate(){
                    // SAFETY: same exclusive claim as visit below, including both lookahead slots.
                    unsafe{tiles.warm(claimed,i,|&s|s);}
                    // SAFETY: join/close keep ports disjoint. prepare_ranges
                    // partitions each port by adjacent half-open cuts. An
                    // atomic claim owns that complete range until flush.
                    total=add_totals(total,unsafe{tiles.visit(slot,1,process)});
                    work=work.saturating_add(unsafe{tiles.port_cost(slot,phase)});
                    let _=unsafe{tiles.take_port_work_delta(slot)};
                }
                flush(port);
                self.observed[port].fetch_add(work,Ordering::Relaxed);
                self.elapsed_observed[port].fetch_add(started.elapsed().as_nanos() as u64,Ordering::Relaxed);
                self.actual_owner[port].store(if job.split{usize::MAX}else{ctx.index()},Ordering::Relaxed);
            }
            finish();
            total
        }).into_iter().fold((0,0),add_totals);
        for &port in &self.order{
            self.weights[port][phase]=self.observed[port].load(Ordering::Relaxed);
            self.sampled_work[port][phase]=self.weights[port][phase];
            self.elapsed[port][phase]=self.elapsed_observed[port].load(Ordering::Relaxed);
            self.elapsed_tick[port][phase]=Some(tick);
        }
        totals
    }

    pub(super) fn cap(&mut self,limit:usize){self.active_limit=limit;}
    pub(super) fn run<F,H,G>(&mut self,tiles:AffineTiles<'_>,tick:u32,process:&F,flush_port:&H,finish:&G)->(u64,usize)
    where F:Fn(usize,&mut View)->(u64,usize)+Sync,H:Fn(usize)+Sync,G:Fn()+Sync{
        let next=AtomicUsize::new(0);
        let assignment=self.assignment.as_ref();
        let pending=AtomicU64::new(if assignment.is_some(){(1u64<<self.order.len())-1}else{0});
        if let Some(plan)=assignment{
            debug_assert!(plan.makespan>=plan.lower);
            debug_assert_eq!(plan.homes.iter().fold(0u64,|mask,&home|mask|home),pending.load(Ordering::Relaxed));
            if tick%101==0&&std::env::var("TIDE_FANOUT_COUNTERS").as_deref()==Ok("1"){
                eprintln!("port_schedule tick={tick} ports={} predicted={} lower={} exact={}",self.order.len(),plan.makespan,plan.lower,plan.exact);
            }
        }
        let ports=&self.ports;
        let order=&self.order;
        let actual_owner=&self.actual_owner;
        let observed=&self.observed;
        let observed_variable=&self.observed_variable;
        let elapsed_observed=&self.elapsed_observed;
        let limit=std::mem::take(&mut self.active_limit);
        let use_elapsed=measured();
        #[cfg(target_os="linux")]
        let use_elapsed=use_elapsed&&!crate::udp::port_queue::active();
        let totals=rayon::broadcast(|ctx|{
            let mut total=(0,0);
            if limit!=0&&ctx.index()>=limit{return total;}
            super::fanout_metrics::enter();
            let home=assignment.and_then(|plan|plan.homes.get(ctx.index())).copied().unwrap_or(0);
            loop{
                let job=if assignment.is_some(){
                    let Some(job)=claim_port(&pending,home)else{break;};
                    job
                }else{next.fetch_add(1,Ordering::Relaxed)};
                let Some(&port)=order.get(job)else{break};
                actual_owner[port].store(ctx.index(),Ordering::Relaxed);
                let started=use_elapsed.then(Instant::now);
                let mut cost=(0,0);
                let mut work=0u64;
                let claimed=&ports[port];
                for (i,&slot) in claimed.iter().enumerate(){
                    // SAFETY: same exclusive claim as visit below, including both lookahead slots.
                    unsafe{tiles.warm(claimed,i,|&s|s);}
                    // SAFETY: join/close enforce unique membership and
                    // each job is claimed exactly once. The immutable
                    // directory and exclusive views borrow live until join.
                    let one=unsafe{tiles.visit(slot,1,process)};
                    // Port ownership publishes the sampled total below;
                    // do not leave a per-view delta for a later mode.
                    let _=unsafe{tiles.take_port_work_delta(slot)};
                    work=work.saturating_add(unsafe{tiles.port_cost(slot,tick as usize%4)});
                    cost=add_totals(cost,one);
                }
                flush_port(port);
                if let Some(started)=started{
                    elapsed_observed[port].store(started.elapsed().as_nanos().min(u64::MAX as u128) as u64,Ordering::Relaxed);
                }
                observed[port].store(work,Ordering::Relaxed);
                observed_variable[port].store(
                    work.saturating_sub((ports[port].len() as u64).saturating_mul(64)),
                    Ordering::Relaxed);
                total=add_totals(total,cost);
            }
            finish();
            total
        }).into_iter().fold((0,0),add_totals);
        let phase=(tick%4) as usize;
        let mut publication=[0.0f64;5];
        for &p in &self.order{
            self.weights[p][phase]=self.observed[p].load(Ordering::Relaxed);
            if use_elapsed{
                // Include the complete port flush in elapsed work.
                self.elapsed[p][phase]=self.elapsed_observed[p].load(Ordering::Relaxed);
                self.sampled_work[p][phase]=self.weights[p][phase];
                self.elapsed_tick[p][phase]=Some(tick);
                let n=self.ports[p].len() as f64;
                let v=observed_variable[p].load(Ordering::Relaxed) as f64;
                let t=self.elapsed[p][phase] as f64;
                publication[0]+=n*n;
                publication[1]+=n*v;
                publication[2]+=v*v;
                publication[3]+=n*t;
                publication[4]+=v*t;
            }
        }
        if use_elapsed{
            for (total,sample) in self.calibration.iter_mut().zip(publication){
                *total=*total*0.875+sample;
            }
            let [n2,nv,v2,nt,vt]=self.calibration;
            let ridge_n=n2.max(1.0)*0.01;
            let ridge_v=v2.max(1.0)*0.01;
            let n_prior=nt+ridge_n*2000.0;
            let v_prior=vt+ridge_v*31.0;
            let determinant=(n2+ridge_n)*(v2+ridge_v)-nv*nv;
            if determinant>1.0{
                let fixed=(n_prior*(v2+ridge_v)-v_prior*nv)/determinant;
                let variable=(v_prior*(n2+ridge_n)-n_prior*nv)/determinant;
                let fixed=fixed.clamp(1.0,1_000_000.0);
                let variable=variable.clamp(1.0,1_000_000.0);
                self.global_ns_per_viewer=if self.global_ns_per_viewer>0.0{
                    self.global_ns_per_viewer*0.75+fixed*0.25
                }else{fixed};
                self.global_ns_per_variable=if self.global_ns_per_variable>0.0{
                    self.global_ns_per_variable*0.75+variable*0.25
                }else{variable};
            }
        }
        totals
    }
}

#[cfg(test)]
mod tests{
    use super::*;
    fn oracle(weights:&[u64],loads:&mut[u128],i:usize)->u128{
        if i==weights.len(){return *loads.iter().max().unwrap();}
        let mut best=u128::MAX;
        for j in 0..loads.len(){
            loads[j]+=weights[i] as u128;
            best=best.min(oracle(weights,loads,i+1));
            loads[j]-=weights[i] as u128;
        }
        best
    }
    fn check_partition(weights:&[u64],workers:usize,plan:&PortAssignment){
        let mut seen=0u64;
        let mut max=0u128;
        for (i,&home) in plan.homes.iter().enumerate(){
            if i>=workers{assert_eq!(home,0);}
            assert_eq!(seen&home,0);seen|=home;
            let sum=weights.iter().enumerate().filter(|(i,_)|home&(1u64<<*i)!=0)
                .map(|(_,w)|*w as u128).sum::<u128>();
            max=max.max(sum);
        }
        assert_eq!(seen,(1u64<<weights.len())-1);
        assert_eq!(max,plan.makespan);
        assert!(plan.lower<=plan.makespan);
    }
    #[test]
    fn bounded_port_assignment_matches_small_exhaustive_oracle(){
        for n in 1..=6usize{
            for code in 0..3usize.pow(n as u32){
                let mut value=code;
                let mut weights=Vec::new();
                for _ in 0..n{weights.push((value%3+1) as u64);value/=3;}
                weights.sort_unstable_by(|a,b|b.cmp(a));
                for workers in 1..=3{
                    let greedy=bounded_assignment(&weights,workers,0);
                    let plan=bounded_assignment(&weights,workers,4096);
                    check_partition(&weights,workers,&greedy);
                    check_partition(&weights,workers,&plan);
                    assert!(plan.exact);
                    assert_eq!(plan.makespan,oracle(&weights,&mut vec![0;workers],0));
                    assert!(plan.makespan<=greedy.makespan);
                }
            }
        }
        // LPT 17/13, optimal 15/15.
        let weights=[8,7,6,5,4];
        let greedy=bounded_assignment(&weights,2,0);
        let plan=bounded_assignment(&weights,2,4096);
        assert_eq!(greedy.makespan,17);
        assert_eq!(plan.makespan,15);assert!(plan.exact);
        let weights=[u64::MAX;16];
        let plan=bounded_assignment(&weights,6,4096);
        check_partition(&weights,6,&plan);
        assert_eq!(plan.makespan,3*u64::MAX as u128);
    }
    #[test]
    fn port_claims_are_disjoint_even_with_idle_helpers(){
        let weights=[100,95,90,85,80,75,70,65,60,55,50,45,40,35,30,25];
        let plan=bounded_assignment(&weights,6,4096);
        let pending=AtomicU64::new((1<<weights.len())-1);
        let hits:[AtomicUsize;16]=Default::default();
        std::thread::scope(|scope|{
            for home in plan.homes[..6].iter().copied().chain([0,0]){
                let pending=&pending;let hits=&hits;
                scope.spawn(move||{
                    while let Some(index)=claim_port(pending,home){
                        hits[index].fetch_add(1,Ordering::Relaxed);
                    }
                });
            }
        });
        assert_eq!(pending.load(Ordering::Relaxed),0);
        assert!(hits.iter().all(|h|h.load(Ordering::Relaxed)==1));
    }
    #[test]
    fn adaptive_port_admission_rejects_indivisible_hotspot(){
        assert!(balanced_enough(100,600,6));
        assert!(!balanced_enough(200,600,6));
        assert!(balanced_enough(112,600,6));
        assert!(!balanced_enough(113,600,6));
        assert!(!balanced_enough(1,1,1));
        assert!(!balanced_enough(0,0,6));
    }
    #[test]
    fn split_handoffs_cover_every_view_once(){
        use crate::game::World;
        use crate::net::{ConnShared,Peer};
        use std::sync::Arc;
        use tide::map::TerrainMap;
        let mut world=World::new(42,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        let mut plan=PortPhase::default();
        for i in 0..1056usize{
            world.join((i+1) as u32,peer.clone(),format!("P{i}"));
            plan.join(i,i%16);
            world.views[i].record_port_work(1,if i%16>=12{102}else{100});
            plan.apply_work_deltas(1,&[(i%16,world.views[i].take_port_work_delta())]);
        }
        let hits:Vec<_>=(0..1056).map(|_|AtomicUsize::new(0)).collect();
        let flushed:[AtomicUsize;16]=Default::default();
        let pool=rayon::ThreadPoolBuilder::new().num_threads(8).build().unwrap();
        pool.install(||{
            let cuts=plan.choose(&world.players,1,6,Some(&world.views))
                .expect("balanced port plan").expect("profitable split");
            assert_eq!(&plan.order[..4],&[12,13,14,15]);
            assert_eq!(cuts.cuts,[22;4]);
            assert_eq!(cuts.ranks[12..],[0,1,2,3]);
            let totals=plan.run_six(AffineTiles::scheduled(&mut world.views,Some(&world.cold)),1,cuts,&|i,v|{
                hits[i].fetch_add(1,Ordering::Relaxed);
                v.record_port_work(1,100);(1,1)
            },&|p|{flushed[p].fetch_add(1,Ordering::Relaxed);},&||{});
            assert_eq!(totals,(1056,1056));
        });
        assert!(hits.iter().all(|n|n.load(Ordering::Relaxed)==1));
        for (r,&p) in plan.order.iter().enumerate(){
            assert_eq!(flushed[p].load(Ordering::Relaxed),if r<4{2}else{1});
        }
    }
    #[test]
    fn forecast_only_splits_the_next_matching_phase_and_recovers(){
        let mut ports=[crate::udp::PortDemand::default();16];
        for p in &mut ports{p.pressure_bytes=5<<20;}
        let mut forecast=Forecast::default();
        forecast.observe(u32::MAX-3,32000,33000,&ports);
        assert_eq!(forecast.mask(0),0);
        ports[13].pressure_bytes=6<<20;
        ports[9].large=6;
        ports[1].changes=100000;
        forecast.observe(0,34000,36000,&ports);
        assert_eq!(forecast.mask(4),(1<<13)|(1<<9)|(1<<1));
        assert_eq!(forecast.mask(5),0);
        assert_eq!(forecast.mask(8),0);
        ports[1].changes=0;ports[9].large=0;
        for t in [4,8,12,16]{forecast.observe(t,32000,32000,&ports);}
        assert_eq!(forecast.mask(20),0);
        ports[9].large=12;
        forecast.observe(20,48000,49000,&ports);
        assert_eq!(forecast.mask(24),1<<9);
        forecast.observe(24,24000,25000,&ports);
        assert_eq!(forecast.mask(28),0);
    }
    #[test]
    fn skew_triggers_only_in_measured_phase_and_ranges_visit_once(){
        use crate::game::World;
        use crate::net::{ConnShared,Peer};
        use std::sync::Arc;
        use tide::map::TerrainMap;
        let mut world=World::new(42,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        let mut plan=PortPhase::default();
        let hits:Vec<_>=(0..1600).map(|_|AtomicUsize::new(0)).collect();
        for i in 0..hits.len(){
            world.join((i+1) as u32,peer.clone(),format!("J{i}"));
            plan.join(i,i%16);
            world.views[i].record_port_work(1,if i%16==3{600}else{100});
            plan.apply_work_deltas(1,&[(i%16,world.views[i].take_port_work_delta())]);
        }
        plan.finish_skew(0,51000,53000,false);
        plan.finish_skew(1,30000,50000,false);
        assert_eq!(plan.range_visits,[0;4]);
        plan.finish_skew(5,31000,51000,false);
        assert_eq!(plan.range_visits,[0,8,0,0]);
        let sorted=plan.choose(&world.players,9,8,None).is_some();
        assert!(plan.prepare_ranges(&world.players,&world.views,9,sorted,8));
        assert!(plan.ranges.len()>16);
        assert!(plan.ranges.windows(2).all(|w|w[0].cost>=w[1].cost));
        let flushed=AtomicUsize::new(0);
        let pool=rayon::ThreadPoolBuilder::new().num_threads(8).build().unwrap();
        pool.install(||{
            let total=plan.run_ranges(AffineTiles::scheduled(&mut world.views,Some(&world.cold)),9,&|i,v|{
                hits[i].fetch_add(1,Ordering::Relaxed);v.record_port_work(9,128);(1,1)
            },&|_|{flushed.fetch_add(1,Ordering::Relaxed);},&||{});
            assert_eq!(total,(1600,1600));
        });
        assert_eq!(flushed.load(Ordering::Relaxed),plan.ranges.len());
        assert!(hits.iter().all(|n|n.load(Ordering::Relaxed)==1));
        assert!(plan.weights.iter().all(|w|w[1]==12800));
        for i in 0..8{plan.finish_skew(9+4*i,30000,50000,true);}
        assert_eq!(plan.range_visits,[0;4]);
        // All ports, including the lowest-ranked, must be eligible.
        plan.forecast[1].tick=Some(37);plan.forecast[1].ports=u16::MAX;
        for n in &hits{n.store(0,Ordering::Relaxed);}
        let sorted=plan.choose(&world.players,41,6,None).is_some();
        assert!(plan.prepare_ranges_for(&world.players,&world.views,41,sorted,6,80));
        assert_eq!(plan.ranges.len(),32);
        pool.install(||{
            let total=plan.run_ranges(AffineTiles::scheduled(&mut world.views,Some(&world.cold)),41,&|i,v|{
                assert!(rayon::current_thread_index().unwrap()<6);
                hits[i].fetch_add(1,Ordering::Relaxed);
                v.record_port_work(41,222);(1,1)
            },&|_|{},&||{});
            assert_eq!(total,(1600,1600));
        });
        assert!(hits.iter().all(|h|h.load(Ordering::Relaxed)==1));
        assert!(plan.weights.iter().all(|w|w[1]==22200));
    }
    #[test]
    fn opposite_pairs_certify_eight_workers_without_search(){
        let w=[108,107,106,105,104,103,102,101,99,98,97,96,95,94,93,92];
        let plan=bounded_assignment(&w,8,0);
        assert_eq!(plan.makespan,200);assert!(plan.exact);
        check_partition(&w,8,&plan);
    }
    #[test]
    fn adaptive_port_switches_after_skew_and_refreshes_morton_order(){
        use crate::game::World;
        use crate::net::{ConnShared,Peer};
        use std::sync::Arc;
        use tide::map::TerrainMap;
        let mut world=World::new(42,TerrainMap::open());
        let peer=Peer::Tcp(Arc::new(ConnShared{out:Default::default(),kill:Default::default()}));
        let mut plan=PortPhase::default();
        for i in 0..12usize{
            world.join((i+1) as u32,peer.clone(),format!("P{i}"));
            plan.join(i,i%6);
            world.views[i].record_port_work(1,100);
            plan.apply_work_deltas(1,&[(i%6,world.views[i].take_port_work_delta())]);
        }
        let pool=rayon::ThreadPoolBuilder::new().num_threads(3).build().unwrap();
        pool.install(||{
            assert!(plan.prepare_adaptive(&world.players,1,3));
            assert_eq!(plan.last_sort,Some(1));
            // All views and each nonempty port must be processed exactly once.
            let hits:[AtomicUsize;12]=Default::default();
            let flushed:[AtomicUsize;6]=Default::default();
            let totals=plan.run(AffineTiles::scheduled(&mut world.views,Some(&world.cold)),1,&|slot,view|{
                view.record_port_work(1,65);
                hits[slot].fetch_add(1,Ordering::Relaxed);
                (1,1)
            },&|port|{flushed[port].fetch_add(1,Ordering::Relaxed);},&||{});
            assert_eq!(totals,(12,12));
            assert!(hits.iter().all(|n|n.load(Ordering::Relaxed)==1));
            assert!(flushed.iter().all(|n|n.load(Ordering::Relaxed)==1));
            // Spatial workers feed phase-specific changes back to the port scheduler.
            world.views[0].record_port_work(17,10000);
            plan.apply_work_deltas(17%4,&[(0,world.views[0].take_port_work_delta())]);
            assert!(!plan.prepare_adaptive(&world.players,17,3));
            assert_eq!(plan.last_sort,Some(1));
            for (i,v) in world.views.iter_mut().enumerate(){
                v.record_port_work(18,100);
                plan.apply_work_deltas(18%4,&[(i%6,v.take_port_work_delta())]);
            }
            plan.close(0,world.views[0].port_work_contributions());plan.join(0,5);
            assert!(plan.prepare_adaptive(&world.players,18,3));
            assert_eq!(plan.last_sort,Some(18));
            assert_eq!(plan.registered(),12);
            for (port,slots) in plan.ports.iter().enumerate(){
                for (pos,&slot) in slots.iter().enumerate(){
                    assert_eq!(plan.locations[slot],Some((port,pos)));
                }
            }
        });
    }
    #[test]
    fn port_phase_owns_each_live_slot_once_after_reuse(){
        let mut plan=PortPhase::default();
        plan.join(0,2);plan.join(1,2);plan.join(2,0);
        plan.close(0,[64;4]);plan.join(0,1);plan.close(2,[64;4]);
        plan.join(3,1);plan.join(2,2);
        assert_eq!(plan.ports,vec![vec![],vec![0,3],vec![1,2]]);
        assert_eq!(plan.registered(),4);
        assert!(plan.contains(0)&&plan.contains(3)&&!plan.contains(4));
        for (port,slots) in plan.ports.iter().enumerate(){
            for (pos,&slot) in slots.iter().enumerate(){
                assert_eq!(plan.locations[slot],Some((port,pos)));
            }
        }
        let players=vec![None,None,None,None];
        plan.weights[1][1]=100;plan.weights[2][1]=500;
        plan.prepare(&players,1);
        assert_eq!(plan.order,vec![2,1]);
        let mut views:Vec<View>=(0..4).map(|_|View::default()).collect();
        let hits:[AtomicUsize;4]=Default::default();
        let flushed:[AtomicUsize;3]=Default::default();
        let total=plan.run(AffineTiles::new(&mut views),1,&|slot,view|{
            hits[slot].fetch_add(1,Ordering::Relaxed);
            // Production records the phase contribution in the viewer
            // callback. Two 66-unit views should replace each port estimate.
            view.record_port_work(1,66);
            (32,1)
        },&|port|{flushed[port].fetch_add(1,Ordering::Relaxed);},&||{});
        assert_eq!(total,(128,4));
        assert!(hits.iter().all(|n|n.load(Ordering::Relaxed)==1));
        assert_eq!(flushed.map(|n|n.into_inner()),[0,1,1]);
        assert_eq!(plan.weights[1][1],132);
        assert_eq!(plan.weights[2][1],132);
    }
    #[test]
    fn elapsed_cost_scales_and_saturates(){
        assert_eq!(elapsed_weight(1000,10,20,5,0),2000);
        assert_eq!(elapsed_weight(1000,10,5,5,0),500);
        assert_eq!(elapsed_weight(0,10,20,5,0),5);
        assert_eq!(elapsed_weight(1000,0,20,5,0),5);
        assert_eq!(elapsed_weight(u64::MAX,1,2,5,0),u64::MAX);
        assert_eq!(elapsed_weight(1000,10,20,5,64),5);
    }
    #[test]
    fn morton_key_distinguishes_all_cells(){
        let mut seen=vec![false;1<<18];
        for y in 0..400{for x in 0..400{
            let k=morton(x as f32*25.0+12.5,y as f32*25.0+12.5) as usize;
            assert!(!seen[k]);seen[k]=true;
        }}
    }
}
