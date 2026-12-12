//! Port-owned synchronous fanout. Each UDP port is an indivisible job;
//! one worker processes its viewers and flushes that port before taking
//! another job. Cost-bounded planning and whole-port stealing preserve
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

// Compare measured per-view cost from the same phase. Scale by current
// population so join/leave churn does not leave a permanently stale weight.
fn elapsed_weight(sample:u64,previous:usize,current:usize,fallback:u64)->u64{
    if sample==0||previous==0{return fallback;}
    ((sample as u128*current as u128)/previous as u128).min(u64::MAX as u128) as u64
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
    assert!(workers>0&&weights.len()<=MAX_PORT_JOBS);
    debug_assert!(weights.windows(2).all(|w|w[0]>=w[1]));
    if weights.is_empty(){return PortAssignment{homes:[0;MAX_PORT_JOBS],makespan:0,lower:0,exact:true};}
    let m=workers.min(weights.len());
    let sum=weights.iter().map(|&w|w as u128).sum::<u128>();
    let lower=(weights[0] as u128).max(sum.div_ceil(m as u128));
    let mut loads=[0u128;MAX_PORT_JOBS];
    let mut best_owner=[0usize;MAX_PORT_JOBS];
    for (i,&weight) in weights.iter().enumerate(){
        let worker=(0..m).min_by_key(|&j|(loads[j],j)).unwrap();
        loads[worker]+=weight as u128;best_owner[i]=worker;
    }
    let mut best=loads[..m].iter().copied().max().unwrap();
    let mut remaining=budget;
    let mut exhausted=false;
    let mut current=[0usize;MAX_PORT_JOBS];
    loads.fill(0);
    // Only schedules strictly below the incumbent matter. A completed
    // search covers all non-symmetric improving assignments.
    fn search(weights:&[u64],i:usize,loads:&mut[u128],
        current:&mut[usize;MAX_PORT_JOBS],best_owner:&mut[usize;MAX_PORT_JOBS],
        best:&mut u128,lower:u128,remaining:&mut usize,exhausted:&mut bool){
        if *best==lower{return;}
        if *remaining==0{*exhausted=true;return;}
        *remaining-=1;
        if i==weights.len(){
            let makespan=loads.iter().copied().max().unwrap_or(0);
            if makespan<*best{*best=makespan;*best_owner=*current;}
            return;
        }
        // Try the least-loaded bin first, then every other distinct load.
        // The search uses fixed stack storage, not a heap per node.
        let mut order=[0usize;MAX_PORT_JOBS];
        for (j,dest) in order[..loads.len()].iter_mut().enumerate(){*dest=j;}
        order[..loads.len()].sort_unstable_by_key(|&j|(loads[j],j));
        let mut previous=None;
        for &j in &order[..loads.len()]{
            let old=loads[j];
            if previous==Some(old){continue;}
            previous=Some(old);
            let next=old+weights[i] as u128;
            if next>=*best{continue;}
            loads[j]=next;current[i]=j;
            search(weights,i+1,loads,current,best_owner,best,lower,remaining,exhausted);
            loads[j]=old;
            if *best==lower||*exhausted{return;}
        }
    }
    if best>lower{
        search(weights,0,&mut loads[..m],&mut current,&mut best_owner,
            &mut best,lower,&mut remaining,&mut exhausted);
    }
    let mut homes=[0u64;MAX_PORT_JOBS];
    for (i,&worker) in best_owner[..weights.len()].iter().enumerate(){homes[worker]|=1u64<<i;}
    PortAssignment{homes,makespan:best,lower,exact:best==lower||!exhausted}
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
    makespan*8<=total.div_ceil(workers as u128)*9
}
fn bounded_configured()->bool{
    static ENABLED:OnceLock<bool>=OnceLock::new();
    *ENABLED.get_or_init(||match std::env::var("TIDE_PORT_PARTITION").as_deref().unwrap_or("dynamic"){
        "dynamic"=>false,"bounded"=>true,
        v=>panic!("unknown TIDE_PORT_PARTITION={v}; use dynamic or bounded"),
    })
}

#[derive(Default)]
pub(super) struct PortPhase{
    ports:Vec<Vec<usize>>,
    locations:Vec<Option<(usize,usize)>>,
    weights:Vec<[u64;4]>,
    observed:Vec<AtomicU64>,
    elapsed:Vec<[u64;4]>,
    sampled_population:Vec<[usize;4]>,
    elapsed_observed:Vec<AtomicU64>,
    order:Vec<usize>,
    ranked:Vec<(usize,u64)>,
    registered:usize,
    last_sort:Option<u32>,
    sort_scratch:Vec<(u32,usize)>,
    assignment:Option<PortAssignment>,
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
            self.observed.resize_with(port+1,AtomicU64::default);
            self.elapsed.resize(port+1,[0;4]);
            self.sampled_population.resize(port+1,[0;4]);
            self.elapsed_observed.resize_with(port+1,AtomicU64::default);
        }
        if self.locations.len()<=slot{self.locations.resize(slot+1,None);}
        assert!(self.locations[slot].is_none(),"duplicate port-phase viewer");
        let pos=self.ports[port].len();
        self.ports[port].push(slot);
        self.locations[slot]=Some((port,pos));
        self.registered+=1;
    }
    pub(super) fn contains(&self,slot:usize)->bool{
        self.locations.get(slot).is_some_and(|entry|entry.is_some())
    }
    pub(super) fn registered(&self)->usize{self.registered}
    pub(super) fn close(&mut self,slot:usize){
        let (port,pos)=self.locations[slot].take().expect("registered port-phase viewer");
        self.registered-=1;
        let list=&mut self.ports[port];
        assert_eq!(list.swap_remove(pos),slot);
        if pos<list.len(){self.locations[list[pos]]=Some((port,pos));}
        if list.is_empty(){self.weights[port]=[0;4];self.elapsed[port]=[0;4];self.sampled_population[port]=[0;4];}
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
        let ports=&self.ports;
        self.ranked.sort_unstable_by_key(|&(p,cost)|Reverse((cost,ports[p].len(),p)));
        self.order.clear();self.order.extend(self.ranked.iter().map(|&(p,_)|p));
        self.assignment=None;
    }
    fn reset_observation(&self){
        for &p in &self.order{self.observed[p].store(0,Ordering::Relaxed);}
    }
    fn build_assignment(&self,workers:usize,budget:usize)->Option<PortAssignment>{
        if self.ranked.len()>MAX_PORT_JOBS{return None;}
        let mut weights=[0u64;MAX_PORT_JOBS];
        for (dest,&(_,cost)) in weights.iter_mut().zip(&self.ranked){*dest=cost;}
        Some(bounded_assignment(&weights[..self.ranked.len()],workers,budget))
    }
    pub(super) fn prepare(&mut self,players:&[Option<Player>],tick:u32){
        self.resort(players,tick,false);
        let phase=(tick%4) as usize;
        self.ranked.clear();
        let use_elapsed=measured();
        for (p,slots) in self.ports.iter().enumerate(){
            if slots.is_empty(){continue;}
            let n=slots.len();
            let cold=(n as u64).saturating_mul(64);
            let work=self.weights[p][phase].max(cold);
            // Cold estimate uses 2 microseconds per viewer, in the same
            // units as measured samples. Never mix nanoseconds and bytes.
            let cost=if use_elapsed{elapsed_weight(self.elapsed[p][phase],self.sampled_population[p][phase],n,(n as u64).saturating_mul(2000))}else{work};
            self.ranked.push((p,cost));
        }
        self.order_ranked();
        if bounded_configured(){
            self.assignment=self.build_assignment(rayon::current_num_threads(),PORT_SEARCH_NODES);
        }
        self.reset_observation();
    }
    // Same phase/candidate/byte units as the spatial scheduler. This
    // estimates a lower-cost-model alternative before running either
    // scheduler; no benchmark client or map-specific behavior is used.
    pub(super) fn prepare_adaptive(&mut self,players:&[Option<Player>],views:&[View],tick:u32,workers:usize,phase_cost:bool)->bool{
        self.ranked.clear();
        if workers<2{return false;}
        for (p,slots) in self.ports.iter().enumerate(){
            if slots.is_empty(){continue;}
            let cost=slots.iter().fold(0u64,|sum,&slot|
                sum.saturating_add(views[slot].spatial_work_hint(tick,phase_cost)));
            self.ranked.push((p,cost));
        }
        if self.ranked.len()<workers||self.ranked.len()>MAX_PORT_JOBS{return false;}
        self.order_ranked();
        let use_bounded=bounded_configured();
        let Some(plan)=self.build_assignment(workers,if use_bounded{PORT_SEARCH_NODES}else{0})else{return false;};
        let total=self.ranked.iter().map(|&(_,cost)|cost as u128).sum::<u128>();
        if !balanced_enough(plan.makespan,total,workers){return false;}
        if use_bounded{self.assignment=Some(plan);}
        self.resort(players,tick,true);
        self.reset_observation();
        true
    }
    pub(super) fn run<F,H,G>(&mut self,views:&mut[View],tick:u32,process:&F,flush_port:&H,finish:&G)->(u64,usize)
    where F:Fn(usize,&mut View)->(u64,usize)+Sync,H:Fn(usize)+Sync,G:Fn()+Sync{
        let tiles=AffineTiles::new(views);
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
        let observed=&self.observed;
        let elapsed_observed=&self.elapsed_observed;
        let use_elapsed=measured();
        let totals=rayon::broadcast(|ctx|{
            let mut total=(0,0);
            let home=assignment.and_then(|plan|plan.homes.get(ctx.index())).copied().unwrap_or(0);
            loop{
                let job=if assignment.is_some(){
                    let Some(job)=claim_port(&pending,home)else{break;};
                    job
                }else{next.fetch_add(1,Ordering::Relaxed)};
                let Some(&port)=order.get(job)else{break};
                let started=use_elapsed.then(Instant::now);
                let mut cost=(0,0);
                for &slot in &ports[port]{
                    // SAFETY: join/close enforce unique membership and
                    // each job is claimed exactly once. The immutable
                    // directory and exclusive views borrow live until join.
                    cost=add_totals(cost,unsafe{tiles.visit(slot,1,process)});
                }
                flush_port(port);
                if let Some(started)=started{
                    elapsed_observed[port].store(started.elapsed().as_nanos().min(u64::MAX as u128) as u64,Ordering::Relaxed);
                }
                observed[port].store(
                    (ports[port].len() as u64).saturating_mul(64)
                        .saturating_add(cost.1 as u64).saturating_add(cost.0/32),
                    Ordering::Relaxed);
                total=add_totals(total,cost);
            }
            finish();
            total
        }).into_iter().fold((0,0),add_totals);
        let phase=(tick%4) as usize;
        for &p in &self.order{
            self.weights[p][phase]=self.observed[p].load(Ordering::Relaxed);
            if use_elapsed{
                // Latest same-phase measurement reacts to hotspot migration.
                // Each port is claimed once and the broadcast joins first.
                self.elapsed[p][phase]=self.elapsed_observed[p].load(Ordering::Relaxed);
                self.sampled_population[p][phase]=self.ports[p].len();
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
            world.views[i].record_spatial_work(1,100,true);
        }
        let pool=rayon::ThreadPoolBuilder::new().num_threads(3).build().unwrap();
        pool.install(||{
            assert!(plan.prepare_adaptive(&world.players,&world.views,1,3,true));
            assert_eq!(plan.last_sort,Some(1));
            // All views and each nonempty port must be processed exactly once.
            let hits:[AtomicUsize;12]=Default::default();
            let flushed:[AtomicUsize;6]=Default::default();
            let totals=plan.run(&mut world.views,1,&|slot,_|{
                hits[slot].fetch_add(1,Ordering::Relaxed);
                (1,1)
            },&|port|{flushed[port].fetch_add(1,Ordering::Relaxed);},&||{});
            assert_eq!(totals,(12,12));
            assert!(hits.iter().all(|n|n.load(Ordering::Relaxed)==1));
            assert!(flushed.iter().all(|n|n.load(Ordering::Relaxed)==1));
            world.views[0].record_spatial_work(17,10000,true);
            assert!(!plan.prepare_adaptive(&world.players,&world.views,17,3,true));
            assert_eq!(plan.last_sort,Some(1));
            for v in &mut world.views{v.record_spatial_work(18,100,true);}
            plan.close(0);plan.join(0,5);
            assert!(plan.prepare_adaptive(&world.players,&world.views,18,3,true));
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
        plan.close(0);plan.join(0,1);plan.close(2);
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
        let total=plan.run(&mut views,1,&|slot,_|{
            hits[slot].fetch_add(1,Ordering::Relaxed);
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
        assert_eq!(elapsed_weight(1000,10,20,5),2000);
        assert_eq!(elapsed_weight(1000,10,5,5),500);
        assert_eq!(elapsed_weight(0,10,20,5),5);
        assert_eq!(elapsed_weight(1000,0,20,5),5);
        assert_eq!(elapsed_weight(u64::MAX,1,2,5),u64::MAX);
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
