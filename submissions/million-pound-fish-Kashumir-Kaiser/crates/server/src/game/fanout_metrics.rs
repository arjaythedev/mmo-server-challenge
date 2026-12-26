//! One low-cost summary per 100 ticks. Counts cover all views. Only the
//! two per-view clocks are sampled (a rotating 1/64 within each phase).
use std::{cell::Cell, sync::Mutex};
use crate::udp::WireCost;
mod system;
pub(super) use system::enter;

#[derive(Default,Clone,Copy)]
struct Totals{
    inline:crate::udp::InlineMeter,
    views:u64,rows:u64,runs:u64,probes:u64,ready:u64,bypass:u64,shared:u64,
    samples:u64,build_ns:u64,send_ns:u64,flush_us:u64,
}
impl Totals{
    fn merge(&mut self,v:Self){
        self.inline.merge(v.inline);
        self.shared+=v.shared;
        self.views+=v.views;self.rows+=v.rows;self.runs+=v.runs;
        self.probes+=v.probes;self.ready+=v.ready;self.bypass+=v.bypass;
        self.samples+=v.samples;self.build_ns+=v.build_ns;self.send_ns+=v.send_ns;
        self.flush_us+=v.flush_us;
    }
}
thread_local!{static LOCAL:Cell<Totals>=Cell::default();}

#[inline]
pub(super) fn view(rows:usize,runs:usize,wire:&WireCost,times:Option<(u64,u64)>){
    LOCAL.with(|local|{
        let mut m=local.get();
        m.views+=1;m.rows+=rows as u64;m.runs+=runs as u64;
        m.shared+=u64::from(wire.shared_survey);
        m.probes+=u64::from(wire.cache_attempts);
        m.ready+=u64::from(wire.cache_ready);
        m.bypass+=u64::from(wire.cache_bypass);
        if let Some((build,send))=times{m.samples+=1;m.build_ns+=build;m.send_ns+=send;}
        local.set(m);
    });
}
pub(super) fn flush(us:u64){
    LOCAL.with(|local|{let mut m=local.get();m.flush_us+=us;local.set(m);});
}

#[derive(Default)]
struct Worker{totals:Totals,finish:u64,usage:system::Usage}
#[derive(Default)]
pub(super) struct Meter{
    workers:Vec<Mutex<Worker>>,
    finishes:Vec<u64>,
    system:system::Window,
    phases:[Totals;4],
    routes:[u32;6],
    widths:[u32;3],
    // Finish times are paired from the same tick with the largest gap.
    worst:[u64;4],
    streak:u32,peak:u32,
}
#[derive(Clone,Copy,PartialEq)]
pub(super) enum Route{Other,Whole,SplitSix,Ranges,Spatial,Queued}

impl Meter{
    pub(super) fn start(&mut self){
        self.system.start();
        self.workers.resize_with(rayon::current_num_threads()+1,Default::default);
    }
    // Published once per worker at its flush, including a possible second
    // six-worker suffix pass. No locks or shared increments per viewer.
    pub(super) fn finish(&self,us:u64){
        let i=rayon::current_thread_index().unwrap_or(self.workers.len()-1);
        let mut totals=LOCAL.with(Cell::take);
        totals.inline=crate::udp::take_inline_meter();
        let mut w=self.workers[i].lock().unwrap();
        w.usage.finish();
        w.totals.merge(totals);
        w.finish=w.finish.max(us);
    }
    pub(super) fn collect(&mut self,tick:u32,route:Route,width:usize)->(u64,u64){
        self.routes[route as usize]+=1;
        self.widths[match width{6=>0,8=>1,_=>2}]+=1;
        self.finishes.clear();
        let phase=tick as usize%4;
        for (i,slot) in self.workers.iter_mut().enumerate(){
            let w=std::mem::take(slot.get_mut().unwrap());
            self.system.observe(tick,i,w.finish,w.usage);
            self.phases[phase].merge(w.totals);
            if w.totals.views>0{self.finishes.push(w.finish);}
        }
        let times=&mut self.finishes;
        if times.is_empty(){return (0,0);}
        times.sort_unstable();
        let n=times.len();
        let median=(times[(n-1)/2]+times[n/2])/2;
        let last=times[n-1];
        if last-median>self.worst[0]||self.worst[2]==0{
            self.worst=[last-median,median,last,u64::from(tick)];
        }
        (median,last)
    }
    pub(super) fn work(&mut self,us:u64){
        self.streak=if us>50000{self.streak.saturating_add(1)}else{0};
        self.peak=self.peak.max(self.streak);
    }
    pub(super) fn report(&mut self,tick:u32){
        self.system.report(tick);
        let p=std::mem::take(&mut self.phases);
        let routes=std::mem::take(&mut self.routes);
        let widths=std::mem::take(&mut self.widths);
        let [gap,median,last,at]=std::mem::take(&mut self.worst);
        let [clamps,retries,matches]=crate::udp::retry_window();
        let peak=std::mem::take(&mut self.peak);
        let mut tx=crate::udp::InlineMeter::default();
        for phase in p{tx.merge(phase.inline);}
        eprintln!("inline_window tick={tick} reliable_1_40_41_46_47_plus={:?} deferred={} sendmmsg_calls={} descriptors_requested={} descriptors_accepted={} syscall_worker_us={}",
            tx.sizes,tx.deferred,tx.calls,tx.requested,tx.accepted,tx.ns/1000);
        eprintln!(concat!("fanout_window tick={} workers_6_8_other={:?} routes_other_whole_split6_ranges_spatial_queued={:?}",
            " skew_tick={} median_us={} last_us={} gap_us={} longest_overrun={} ack_clamps={} accepted_retries={} retry_last_clamp_matches={}",
            " phase_views={:?} rows={:?} runs={:?} cache_attempts={:?} cache_ready={:?} cache_bypass={:?}",
            " sample_n={:?} build_ns_per_sample={:?} pack_send_ns_per_sample={:?} worker_flush_us={:?} shared_surveys={}"),
            tick,widths,routes,at,median,last,gap,peak,clamps,retries,matches,
            p.map(|v|v.views),p.map(|v|v.rows),p.map(|v|v.runs),p.map(|v|v.probes),
            p.map(|v|v.ready),p.map(|v|v.bypass),p.map(|v|v.samples),
            p.map(|v|v.build_ns/v.samples.max(1)),p.map(|v|v.send_ns/v.samples.max(1)),p.map(|v|v.flush_us),
            p.iter().map(|v|v.shared).sum::<u64>());
    }
}

#[test]
fn all_phases_include_repeated_worker_flushes_and_streaks_cross_reports(){
    let mut m=Meter::default();
    for t in 0..100{
        m.start();
        for i in 1..=2{
            view(7,2,&Default::default(),Some((4,6)));
            m.finish(i*1000);
        }
        assert_eq!(m.collect(t,Route::SplitSix,6),(2000,2000));
        m.work(if t>=98{50001}else{50000});
    }
    assert_eq!(m.phases.map(|v|v.rows),[350;4]);
    assert_eq!(m.phases.map(|v|v.samples),[50;4]);
    assert_eq!(m.peak,2);
    m.report(100);
    m.work(52000);
    assert_eq!(m.peak,3);
    assert_eq!(m.phases.map(|v|v.views),[0;4]);
}
