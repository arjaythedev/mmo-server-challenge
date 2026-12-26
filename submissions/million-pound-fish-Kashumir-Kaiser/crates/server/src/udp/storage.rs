// Logical backlog limits do not bound resident memory. Meter capacity before
// growth, including the old allocation while a ring may be moving.
use std::sync::atomic::AtomicUsize;
const GIB:usize=1<<30;
static LIMIT_BYTES:AtomicUsize=AtomicUsize::new(8usize.saturating_mul(GIB));
static LIVE_BYTES:AtomicUsize=AtomicUsize::new(0);
static PEAK_BYTES:AtomicUsize=AtomicUsize::new(0);
static STORAGE_REJECTS:AtomicU64=AtomicU64::new(0);
static OUTSIDE_PEAK:AtomicUsize=AtomicUsize::new(0);

#[derive(Default)]
pub(crate) struct Lease(usize);
impl Lease{
    // A mandatory history slot already exists when it falls out of the
    // five-frame ring. Transfer its accounting from ordinary world RSS
    // exactly once. This is not permission to allocate another buffer.
    pub(crate) fn retained(n:usize)->Self{
        let old=LIVE_BYTES.fetch_add(n,Ordering::AcqRel);
        PEAK_BYTES.fetch_max(old+n,Ordering::Relaxed);
        Self(n)
    }
    pub(crate) fn grow(&mut self,n:usize)->bool{self.claim(n,false)}
    pub(crate) fn scratch(&mut self,n:usize)->bool{
        self.grow(n)||(self.0+n<=512*1024&&self.claim(n,true))
    }
    fn claim(&mut self,n:usize,priority:bool)->bool{
        if n==0{return true}
        let limit=LIMIT_BYTES.load(Ordering::Acquire);
        let limit=if priority{limit}else{limit.saturating_sub(CONTROL_KEEP.load(Ordering::Acquire))};
        match LIVE_BYTES.fetch_update(Ordering::AcqRel,Ordering::Acquire,|v|
            v.checked_add(n).filter(|&next|next<=limit)){
            Ok(old)=>{
                self.0+=n;
                if old+n>PEAK_BYTES.load(Ordering::Relaxed){PEAK_BYTES.fetch_max(old+n,Ordering::Relaxed);}
                true
            }
            Err(_)=>{STORAGE_REJECTS.fetch_add(1,Ordering::Relaxed);false}
        }
    }
    fn resize_down(&mut self,n:usize){
        if n>=self.0{return}
        LIVE_BYTES.fetch_sub(self.0-n,Ordering::AcqRel);self.0=n;
    }
    fn fund(&mut self,n:usize,ticket:&mut Lease)->bool{
        if self.grow(n){return true}
        let protected=n.min(ticket.0);
        if protected==0||!self.grow(n-protected){return false}
        ticket.transfer(self,protected);
        true
    }
    fn transfer(&mut self,to:&mut Self,n:usize){
        assert!(self.0>=n);
        self.0-=n;to.0+=n;
    }
}
impl Drop for Lease{fn drop(&mut self){self.resize_down(0);}}

#[cfg(target_os="linux")]
fn proc_kib(path:&str,key:&str)->Option<usize>{
    std::fs::read_to_string(path).ok()?.lines().find_map(|line|
        line.strip_prefix(key)?.split_whitespace().next()?.parse::<usize>().ok()?.checked_mul(1024))
}

// Lifetime telemetry must not turn a resolved allocator spike into a permanent cap.
#[derive(Default)]
struct Samples{
    outside:[usize;5],next:usize,last:Option<Instant>,
}
impl Samples{
    fn limit(&mut self,old:usize,host:usize,live:usize,outside:usize,free:usize,fresh:bool,valid:bool)->usize{
        if fresh&&valid{
            self.outside[self.next]=outside;
            self.next=(self.next+1)%self.outside.len();
        }
        // An intra-second retry may lower the limit, never age the window.
        let high=self.outside.iter().copied().max().unwrap_or(0).max(outside);
        let guard=host/8;
        let bound=host.saturating_sub(high).saturating_sub(guard)
            .min(live.saturating_add(free.saturating_sub(guard)));
        let step=if fresh&&valid{host/32}else{0};
        bound.min(old.saturating_add(step))
    }
}
#[cfg(target_os="linux")]
fn cgroup_room()->Option<(usize,usize)>{
    use std::path::PathBuf;
    // Look at the process group and its ancestors under a v2 mount.
    let root=PathBuf::from("/sys/fs/cgroup");
    if !root.join("cgroup.controllers").try_exists().ok()?{
        return if root.join("memory.max").try_exists().ok()?{None}else{Some((usize::MAX,usize::MAX))}
    }
    let membership=std::fs::read_to_string("/proc/self/cgroup").ok()?;
    let path=membership.lines().find_map(|s|s.strip_prefix("0::/"))?;
    let mut dir=root.clone();
    for component in path.split('/').filter(|v|!v.is_empty()){
        if component==".."||component=="."{return None}
        dir.push(component);
    }
    let mut ceiling=usize::MAX;
    let mut free=usize::MAX;
    loop{
        let file=dir.join("memory.max");
        if file.try_exists().ok()?{
            let raw=std::fs::read_to_string(file).ok()?;
            if raw.trim()!="max"{
                let limit=raw.trim().parse::<usize>().ok()?;
                let current=std::fs::read_to_string(dir.join("memory.current")).ok()?.trim().parse::<usize>().ok()?;
                ceiling=ceiling.min(limit);
                free=free.min(limit.saturating_sub(current));
            }
        }else if dir!=root{return None}
        if dir==root{break}
        dir.pop();
    }
    Some((ceiling,free))
}

pub(crate) fn refresh_storage(tick:u32){
    if tick%20==0||tick==1{sample_memory(tick);}
}
fn sample_memory(tick:u32){
    #[cfg(target_os="linux")]
    {
        static HISTORY:OnceLock<Mutex<Samples>>=OnceLock::new();
        let mut history=HISTORY.get_or_init(Default::default).lock().unwrap();
        let rss=proc_kib("/proc/self/status","VmRSS:");
        let physical=proc_kib("/proc/meminfo","MemTotal:");
        let available=proc_kib("/proc/meminfo","MemAvailable:");
        let group=cgroup_room();
        let valid=rss.is_some()&&physical.is_some()&&available.is_some()&&group.is_some();
        let live=LIVE_BYTES.load(Ordering::Acquire);
        let outside=rss.unwrap_or(live).saturating_sub(live);
        let peak=OUTSIDE_PEAK.fetch_max(outside,Ordering::Relaxed).max(outside);
        let (cg,room)=group.unwrap_or((usize::MAX,usize::MAX));
        let host=16usize.saturating_mul(GIB).min(physical.unwrap_or(usize::MAX)).min(cg);
        let free=available.unwrap_or(usize::MAX).min(room);
        let old=LIMIT_BYTES.load(Ordering::Acquire);
        let now=Instant::now();
        let fresh=history.last.is_none_or(|t|now.duration_since(t)>=Duration::from_secs(1));
        if valid&&fresh{history.last=Some(now);}
        let limit=history.limit(old,host,live,outside,free,fresh,valid);
        LIMIT_BYTES.store(limit,Ordering::Release);
        if tick%600==0||tick==1{
            eprintln!("udp_storage tick={tick} rss={rss:?} rss_peak={:?} outside_peak={peak} valid={valid} free={free} guard={} limit={limit} live={live} peak={} denied={} control={} global_faults={} deferred={} server_wait={}",
                proc_kib("/proc/self/status","VmHWM:"),host/8,PEAK_BYTES.load(Ordering::Relaxed),STORAGE_REJECTS.load(Ordering::Relaxed),
                CONTROL_KEEP.load(Ordering::Relaxed),CONTROL_FAULTS.load(Ordering::Relaxed),DEFERRED.load(Ordering::Relaxed),SERVER_WAIT.load(Ordering::Relaxed));
        }
    }
}

// Keep one control slot per viewer and space for one protected datagram,
// queue growth and frame metadata. Workers may also need to grow an
// already populated ring. All of this is inside the current total cap.
const CONTROL_SHARE:usize=8192;
const FRAME_BYTES:usize=19;
static CONTROL_KEEP:AtomicUsize=AtomicUsize::new(0);
static CONTROL_FAULTS:AtomicU64=AtomicU64::new(0);
static DEFERRED:AtomicU64=AtomicU64::new(0);

fn control_space(population:usize,workers:usize)->usize{
    population.saturating_mul(CONTROL_SHARE)
        .saturating_add(workers.saturating_mul(2<<20)).saturating_add(128)
}
pub(crate) fn protect_control(population:usize,workers:usize){
    CONTROL_KEEP.store(control_space(population,workers),Ordering::Release);
}

#[derive(Default)]
pub(crate) struct Broadcast{
    frame:[u8;FRAME_BYTES],
    present:bool,
    pub(crate) blocked:bool,
    remaining:AtomicUsize,
}
impl Drop for Broadcast{
    fn drop(&mut self){
        drop(Lease(*self.remaining.get_mut()));
    }
}
impl Broadcast{
    pub(crate) fn defer(bytes:&[u8])->Self{
        let mut out=Self::default();
        out.frame.copy_from_slice(bytes);out.present=true;out.blocked=true;
        out
    }
    fn ticket(&self)->Lease{
        if !self.present||self.blocked{return Lease::default()}
        self.remaining.fetch_update(Ordering::AcqRel,Ordering::Acquire,
            |remaining|remaining.checked_sub(CONTROL_SHARE)).expect("one control share per viewer");
        Lease(CONTROL_SHARE)
    }
}
#[derive(Debug)]
pub(crate) struct GlobalPressure;
fn admit_broadcast(bytes:&[u8],population:usize)->Result<Broadcast,GlobalPressure>{
    if bytes.is_empty()||population==0{return Ok(Broadcast::default())}
    let mut out=Broadcast::default();
    // The sole global producer writes one fixed-size HOTSPOT every 1200 ticks.
    out.frame.copy_from_slice(bytes);
    let amount=population.checked_mul(CONTROL_SHARE).and_then(|n|n.checked_add(128)).ok_or(GlobalPressure)?;
    let mut credit=Lease::default();
    if !credit.claim(amount,true){return Err(GlobalPressure)}
    // These bytes have moved into LIVE_BYTES. Avoid withholding the
    // same amount again when a worker requests ordinary bulk capacity.
    let _=CONTROL_KEEP.fetch_update(Ordering::AcqRel,Ordering::Acquire,|v|Some(v.saturating_sub(amount)));
    *out.remaining.get_mut()=std::mem::take(&mut credit.0);
    out.present=true;
    Ok(out)
}

pub(crate) fn control_or_retry(bytes:&[u8],population:usize,tick:u32,
    retire:impl FnOnce())->Result<Broadcast,GlobalPressure>{
    if let Ok(plan)=admit_broadcast(bytes,population){return Ok(plan)}
    retire();
    sample_memory(tick);
    admit_broadcast(bytes,population)
}
pub(crate) fn record_control_fault(tick:u32){
    CONTROL_FAULTS.fetch_add(1,Ordering::Relaxed);
    eprintln!("udp_control_pending tick={tick} live={} limit={}",LIVE_BYTES.load(Ordering::Acquire),
        LIMIT_BYTES.load(Ordering::Acquire));
}

impl Session{
    pub(crate) fn retire_pending(&self){
        if !tuning().split_reliable{return}
        let mut st=self.st.lock().unwrap();
        st.acknowledge_mode(self.mailbox.rx.peer_ack.load(Ordering::Acquire),tuning().ack_clear);
    }
}

// Individual slices can be separated by inline bodies. Ownership, never
// adjacency or the observed reference count, determines the one charge.
struct Slab{bytes:Vec<u8>,_lease:Lease}
impl Slab{
    fn fund(bytes:Vec<u8>,stage:&mut Lease)->Arc<Self>{
        let mut lease=Lease::default();
        stage.transfer(&mut lease,bytes.capacity()+40);
        Arc::new(Self{bytes,_lease:lease})
    }
}
impl Body{
    fn private_bytes(&self)->usize{
        match self{Self::Own(bytes)=>bytes.capacity(),_=>0}
    }
}

#[derive(Default)]
pub(crate) struct Visibility{
    bodies:Vec<Body>, storage:Lease, pub(crate) bytes:usize,
    pub(crate) failed:bool,
    chunk:usize,
    priority:bool,
}
impl Visibility{
    // LEAVE bodies have at most 300 ids, INFO has at most 24 bytes.
    // Account for one boundary between the two runs of frame sizes.
    pub(crate) fn begin(&mut self,departures:usize,arrivals:usize)->bool{
        let n=departures.div_ceil(300)+arrivals.saturating_mul(24).div_ceil(REL_MAX-23);
        self.chunk=(departures*4+departures.div_ceil(300)*9+arrivals*24).min(REL_MAX);
        let need=n.saturating_mul(self.chunk+std::mem::size_of::<Body>());
        if !self.storage.grow(need){
            // A small due transition may use protected headroom, but never
            // grant an entire discovery wave access to the control reserve.
            if departures==0||need>CONTROL_SHARE/2||!self.storage.claim(need,true){
                self.failed=true;
                return false
            }
            self.priority=true;
        }
        if self.bodies.try_reserve_exact(n).is_err(){self.failed=true;}
        !self.failed
    }
    pub(crate) fn frame(&mut self,size:usize,append:impl FnOnce(&mut Vec<u8>)){
        if self.failed{return}
        if size>REL_MAX||self.bytes+size>HARD_LIMIT{self.failed=true;return}
        if self.bodies.last().is_none_or(|b|b.bytes().len()+size>REL_MAX){
            let mut bytes=Vec::new();
            if self.bodies.len()==self.bodies.capacity()||bytes.try_reserve_exact(self.chunk).is_err(){
                self.failed=true;return
            }
            self.bodies.push(Body::Own(bytes));
        }
        let Some(Body::Own(bytes))=self.bodies.last_mut()else{unreachable!()};
        let old=bytes.len();
        append(bytes);assert_eq!(bytes.len()-old,size);self.bytes+=size;
    }
}

impl QuietTx{
    pub(crate) fn control_emitted(&mut self){
        self.pending_control=true;
        self.invalidate();
    }
    fn control_ticket(&self,bcast:&Broadcast,priority:bool)->Lease{
        let mut ticket=bcast.ticket();
        if ticket.0==0&&(bcast.present||self.pending_control||self.fixed.is_some()||priority){
            for bytes in [CONTROL_SHARE,2048,512]{
                if ticket.claim(bytes,true){break}
            }
        }
        ticket
    }
    // Allocating a replacement may temporarily keep both buffers alive.
    // A cleared buffer keeps its lease until it is dropped or transferred.
    pub(crate) fn reserve_raw(&mut self,events:&mut Vec<u8>,extra:usize,priority:bool)->bool{
        if !self.metered{return true}
        let Some(need)=events.len().checked_add(extra)else{return false};
        if need<=events.capacity(){return true}
        let capacity=need.max(256).max((events.capacity()*2).min(4096));
        let mut replacement=Lease::default();
        if !replacement.claim(capacity,priority){return false}
        if events.try_reserve_exact(capacity-events.len()).is_err(){return false}
        debug_assert_eq!(events.capacity(),capacity);
        self.raw=replacement;
        true
    }
    pub(crate) fn take_reply(&mut self,events:&mut Vec<u8>,frame:&mut Vec<u8>)->bool{
        if !self.metered||!events.is_empty()||frame.len()<128||frame.capacity()>2*frame.len(){
            return false
        }
        let mut replacement=Lease::default();
        if !replacement.claim(frame.capacity(),true){return false}
        std::mem::swap(events,frame);
        self.raw=replacement;
        true
    }
    pub(crate) fn begin_raw(&mut self,events:&mut Vec<u8>)->bool{
        self.metered=true;
        self.reserve_raw(events,256,true)
    }
    pub(crate) fn cleanup(&mut self,events:&mut Vec<u8>){
        if events.capacity()>4096{
            *events=Vec::new();
            self.raw.resize_down(0);
        }else{events.clear();}
    }
    // The normal refusal path never grows the event vector. Preserve the
    // exact boundary even when gameplay appends events before the retry.
    fn defer_control(&mut self,events:&mut Vec<u8>,frame:&[u8;FRAME_BYTES]){
        self.invalidate();
        self.pending_control=true;
        if let Some((at,old))=self.fixed{
            // Consecutive announcements are 1,200 ticks apart. Fold an
            // older pending frame into the protected raw spare first.
            if !self.reserve_raw(events,FRAME_BYTES,true){
                CONTROL_FAULTS.fetch_add(1,Ordering::Relaxed);
                return
            }
            let n=events.len();
            events.resize(n+FRAME_BYTES,0);
            events.copy_within(at..n,at+FRAME_BYTES);
            events[at..at+FRAME_BYTES].copy_from_slice(&old);
            if let Some(split)=self.before_visibility.as_mut(){*split+=FRAME_BYTES;}
        }
        self.fixed=Some((self.before_visibility.unwrap_or(events.len()),*frame));
    }
}

fn prepare_parts(events:&mut Vec<u8>,mut vis:Visibility,bcast:&Broadcast,rel:&[u8],
    options:&UdpTuning,ticket:&mut Lease,quiet:&mut QuietTx)->Option<(Vec<Body>,usize,Lease)>{
    quiet.prefix=0;
    if vis.failed{return None}
    if events.is_empty()&&!bcast.present&&quiet.fixed.is_none()&&rel.is_empty(){
        let n=vis.bodies.len();
        return Some((vis.bodies,n,vis.storage))
    }
    // Reuse slack in the survey descriptor allocation for the control
    // prefix. No duplicate descriptor table is needed for a broadcast.
    if events.is_empty()&&quiet.fixed.is_none()&&bcast.present&&rel.is_empty()
        &&vis.bodies.len()<vis.bodies.capacity(){
        vis.bodies.insert(0,Body::copy(&bcast.frame,BodyMode::Inline));
        quiet.prefix=1;
        let count=vis.bodies.len();
        return Some((vis.bodies,count,vis.storage))
    }
    let split=quiet.before_visibility.unwrap_or(events.len());
    let cut=quiet.fixed.map_or(split,|p|p.0);
    let mut count=vis.bodies.len()+usize::from(bcast.present)+usize::from(quiet.fixed.is_some());
    let mut event_chunks=0;
    let mut large=0;
    for buf in [&events[..cut],&events[cut..split],&events[split..]]{
        if !buf.is_empty(){split_frames(buf,|c|{
            event_chunks+=1;
            if options.rel_body==BodyMode::Vector||c.len()>INLINE_BODY{large+=1;}
        });}
    }
    count+=event_chunks;
    if !rel.is_empty(){split_frames(rel,|_|count+=1);}
    // A transferable Vec already has a reservation. Move that credit
    // instead of acquiring its capacity again during staging.
    let transfer=split==events.len()&&quiet.fixed.is_none()&&quiet.raw.0==events.capacity()&&
        options.event_move!=EventMove::Off&&events.len()>=128&&events.len()<=MAX_REL_SLAB&&
        events.capacity()<=2*events.len()&&(event_chunks==1||
            (large>1&&options.event_move==EventMove::Shared));
    let extra=if transfer{0}else{events.len()};
    let room=extra+rel.len()+192+count*std::mem::size_of::<Body>();
    if !vis.storage.fund(room,ticket){return None}
    let mut parts=Vec::new();
    parts.try_reserve_exact(count).ok()?;
    if let Some((at,frame))=quiet.fixed.take(){
        split_bodies(&events[..at],options.rel_body,&mut vis.storage,|b|parts.push(b));
        parts.push(Body::copy(&frame,BodyMode::Inline));
        split_bodies(&events[at..split],options.rel_body,&mut vis.storage,|b|parts.push(b));
    }else if transfer{
        quiet.raw.transfer(&mut vis.storage,events.capacity());
        split_events(events,options.rel_body,options.event_move,&mut vis.storage,|b|parts.push(b));
        debug_assert_eq!(events.capacity(),0);
    }else{
        split_bodies(&events[..split],options.rel_body,&mut vis.storage,|b|parts.push(b));
    }
    // Prior queued and gameplay frames (including WELCOME) always lead.
    // Sequence the new announcement before this publication's INFO/LEAVE.
    if bcast.present{parts.push(Body::copy(&bcast.frame,BodyMode::Inline));}
    quiet.prefix=parts.len();
    if !transfer&&split<events.len(){split_bodies(&events[split..],options.rel_body,&mut vis.storage,|b|parts.push(b));}
    parts.append(&mut vis.bodies);
    let event_count=parts.len();
    split_bodies(rel,options.rel_body,&mut vis.storage,|b|parts.push(b));
    Some((parts,event_count,vis.storage))
}

impl Session{
    fn slow_peer(&self,stats:&NetStats){
        EXHAUSTED.fetch_add(1,Ordering::Relaxed);
        stats.slow_kicks.fetch_add(1,Ordering::Relaxed);
        self.request_kill();
    }
}

#[cfg(test)]
mod storage_tests{
    use super::*;
    use tide::proto::{S_INFO,S_LEAVE};
    #[test]
    fn bounded_recovery_and_invalid_measurements(){
        let mut h=Samples::default();
        let mut cap=9800;
        for _ in 0..10{
            cap=h.limit(cap,11200,0,8288,11200,true,true);
            assert_eq!(cap,1512);
        }
        for valid in [true,false]{
            cap=h.limit(cap,11200,0,121,11200,!valid,valid);
            assert_eq!(cap,1512);
        }
        for i in 1..=23{
            let before=cap;
            cap=h.limit(cap,11200,0,121,11200,true,true);
            assert!(cap<=before+350);
            assert_eq!(cap>=8093,i==23);
        }
        assert_eq!(h.limit(cap,11200,0,121,1600,true,true),200);
        assert_eq!(h.limit(200,11200,0,121,11200,true,false),200);
    }

    #[test]
    fn slab_outlives_inline_holes_until_last_owner(){
        for moved in [false,true]{
            for middle in 3..=1300usize{
                let mut buf=Vec::with_capacity(4096);
                for n in [1300,middle,1300]{
                    buf.extend_from_slice(&((n-2) as u16).to_le_bytes());
                    buf.resize(buf.len()+n-2,S_INFO);
                }
                let mut stage=Lease::default();
                assert!(stage.grow(4160));
                let mut parts=Vec::new();
                if moved{
                    split_events(&mut buf,BodyMode::Slab,EventMove::Shared,&mut stage,|b|parts.push(b));
                }else{
                    split_bodies(&buf,BodyMode::Slab,&mut stage,|b|parts.push(b));
                }
                assert_eq!(parts.len(),3);
                let slab=match &parts[0]{
                    Body::Slice{data,..}|Body::VecSlice{data,..}=>Arc::downgrade(data),
                    _=>panic!("first slice"),
                };
                let charge=if moved{4136}else{2600+middle+40};
                assert_eq!(stage.0,4160-charge);
                assert_eq!(slab.upgrade().unwrap()._lease.0,charge);
                assert_eq!(slab.strong_count(),if middle<=INLINE_BODY{2}else{3});
                let mut st=SessState{next_seq:1,submitted_next:1,..Default::default()};
                if middle%3==0{
                    parts.push(Body::copy(&[1,0,S_INFO],BodyMode::Inline));
                    assert!(st.commit_parts(&mut parts,4,1,&mut stage));
                    st.submitted_next=5;
                    st.acknowledge_mode(5,true);
                    assert!(slab.upgrade().is_none()&&st.out.is_empty());
                    continue
                }
                assert!(st.commit_parts(&mut parts,3,1,&mut stage));
                assert_eq!(st.backing.0,0);
                st.submitted_next=4;
                for ack in 2..=3{
                    st.acknowledge_mode(ack,false);
                    assert_eq!(slab.upgrade().unwrap()._lease.0,charge);
                }
                if middle%2==0{st.acknowledge_mode(4,true);}
                drop(st);
                assert!(slab.upgrade().is_none());
            }
        }
    }

    // This exercises the actual global ledger. Run alone to avoid changing
    // the allowance underneath other parallel transport tests.
    #[test]
    #[ignore="isolated process storage budget"]
    fn shared_control_under_pressure(){
        let base=LIVE_BYTES.load(Ordering::Acquire);
        let limit=LIMIT_BYTES.load(Ordering::Acquire);
        let keep=CONTROL_KEEP.load(Ordering::Acquire);
        let mut frame=[0u8;FRAME_BYTES];
        frame[0]=17;frame[2]=tide::proto::S_HOTSPOT;
        frame[3..7].copy_from_slice(&1200u32.to_le_bytes());
        for left in [0,7,8,90,91]{
            protect_control(64,8);
            LIMIT_BYTES.store(base+control_space(64,8)+left,Ordering::Release);
            let plan=admit_broadcast(&frame,64).unwrap();
            let mut peers=Vec::new();
            for i in 0..64{
                let s=delivery_tests::session();
                let mut ticket=plan.ticket();
                let (parts,events,stage)=prepare_parts(&mut Vec::new(),Visibility::default(),
                    &plan,&[],tuning(),&mut ticket,&mut QuietTx::default()).unwrap();
                let mut st=s.st.lock().unwrap();
                assert_eq!(st.submit_ordered(Waiting{parts,events,stage,prefix:1},1200,&mut ticket),Ok(true));
                assert_eq!(st.out.len(),1);
                assert_eq!(st.out.iter().next().unwrap().2.bytes(),&frame);
                let mut packet=Lease::default();
                assert!(packet.fund(2048,&mut ticket));
                if i!=0{st.accepted(1,1200);}
                st.acknowledge_mode(u32::MAX,true);
                assert_eq!(st.out.len(),usize::from(i==0));
                assert!(!s.kill.load(Ordering::Relaxed));
                drop(st);peers.push(s);
            }
            drop(peers);drop(plan);
            assert_eq!(LIVE_BYTES.load(Ordering::Acquire),base);
        }
        // No broadcast and no ordinary credit. First force complete
        // refusal, then restore only protected capacity and retry.
        for (len,op) in [(17,tide::proto::S_RESULT),(28,tide::proto::S_WELCOME),(5,tide::proto::S_REJECT)]{
            protect_control(1,1);
            LIMIT_BYTES.store(base+control_space(1,1)+256,Ordering::Release);
            let mut quiet=QuietTx::default();
            let mut raw=Vec::new();
            assert!(quiet.begin_raw(&mut raw));
            raw.resize(len,0);
            raw[0]=(len-2) as u8;raw[2]=op;
            if op==tide::proto::S_WELCOME{raw.extend_from_slice(&frame);}
            let expected=raw.clone();
            quiet.control_emitted();
            let plan=Broadcast::default();
            LIMIT_BYTES.store(base+quiet.raw.0,Ordering::Release);
            let mut ticket=quiet.control_ticket(&plan,false);
            assert!(prepare_parts(&mut raw,Visibility::default(),&plan,&[],tuning(),
                &mut ticket,&mut quiet).is_none());
            assert!(quiet.pending_control&&raw==expected);
            LIMIT_BYTES.store(base+quiet.raw.0+control_space(1,1),Ordering::Release);
            let mut ticket=quiet.control_ticket(&plan,false);
            let (parts,events,stage)=prepare_parts(&mut raw,Visibility::default(),&plan,&[],
                tuning(),&mut ticket,&mut quiet).unwrap();
            let mut st=SessState{next_seq:1,submitted_next:1,..Default::default()};
            assert_eq!(st.submit_ordered(Waiting{parts,events,stage,prefix:quiet.prefix},1201,&mut ticket),Ok(true));
            assert_eq!(st.out.at_index(0).2.bytes(),expected.as_slice());
        }
        assert_eq!(LIVE_BYTES.load(Ordering::Acquire),base);
        protect_control(1,1);
        LIMIT_BYTES.store(base+control_space(1,1)+2096,Ordering::Release);
        {
            let plan=admit_broadcast(&frame,1).unwrap();
            let mut ticket=plan.ticket();
            let mut ring=Lease::default();
            assert!(ring.fund(10122,&mut ticket));
            assert_eq!(ring.0,10122);
        }
        protect_control(1,1);
        LIMIT_BYTES.store(base+control_space(1,1)+335008,Ordering::Release);
        {
            let plan=admit_broadcast(&frame,1).unwrap();
            let mut quiet=QuietTx::default();
            let mut ticket=quiet.control_ticket(&plan,false);
            let (parts,events,stage)=prepare_parts(&mut Vec::new(),wave(12960,16),&plan,&[],
                tuning(),&mut ticket,&mut quiet).unwrap();
            let mut st=SessState{next_seq:1,submitted_next:1,..Default::default()};
            assert_eq!(st.submit_ordered(Waiting{parts,events,stage,prefix:quiet.prefix},1200,&mut ticket),Ok(true));
            assert_eq!(st.out.at_index(0).2.bytes(),frame.as_slice());
            assert_eq!(st.out.len(),241);
            assert_eq!(st.next_seq,242);
        }
        assert_eq!(LIVE_BYTES.load(Ordering::Acquire),base);
        protect_control(1,1);
        // Force a prefix-only admission. A later RESULT must fit the
        // pre-reserved ring without consuming or renumbering the INFO.
        LIMIT_BYTES.store(base+control_space(1,1)+335008,Ordering::Release);
        {
            let plan=admit_broadcast(&frame,1).unwrap();
            let mut quiet=QuietTx::default();
            let mut ticket=plan.ticket();
            let (parts,events,stage)=prepare_parts(&mut Vec::new(),wave(12960,16),&plan,&[],
                tuning(),&mut ticket,&mut quiet).unwrap();
            ticket.resize_down(200);
            LIMIT_BYTES.store(LIVE_BYTES.load(Ordering::Acquire),Ordering::Release);
            let mut st=SessState{next_seq:1,submitted_next:1,..Default::default()};
            assert_eq!(st.submit_ordered(Waiting{parts,events,stage,prefix:quiet.prefix},1200,&mut ticket),Ok(false));
            assert_eq!(st.out.len(),1);
            assert_eq!(st.out.at_index(0).2.bytes(),frame.as_slice());
            let mut raw=vec![0;17];raw[0]=15;raw[2]=tide::proto::S_RESULT;
            quiet.control_emitted();
            let absent=Broadcast::default();
            LIMIT_BYTES.store(LIVE_BYTES.load(Ordering::Acquire)+512,Ordering::Release);
            let mut retry=quiet.control_ticket(&absent,false);
            let (parts,events,stage)=prepare_parts(&mut raw,Visibility::default(),&absent,&[],
                tuning(),&mut retry,&mut quiet).unwrap();
            // Leave just the preallocated queue positions available.
            retry.resize_down(0);
            assert_eq!(st.submit_ordered(Waiting{parts,events,stage,prefix:quiet.prefix},1201,&mut retry),Ok(false));
            assert_eq!(st.out.len(),2);
            assert_eq!(st.out.at_index(1).2.bytes(),raw.as_slice());
            LIMIT_BYTES.store(base+control_space(1,1)+400000,Ordering::Release);
            let empty=Waiting{parts:Vec::new(),events:0,stage:Lease::default(),prefix:0};
            assert_eq!(st.submit_ordered(empty,1202,&mut retry),Ok(true));
            assert!(st.waiting.is_empty());
            assert_eq!(st.out.len(),242);
            for (i,(seq,_,body)) in st.out.iter().enumerate(){
                assert_eq!(seq,i as u32+1);
                if i>=2{assert_eq!(body.bytes()[2],S_INFO);}
            }
        }
        assert_eq!(LIVE_BYTES.load(Ordering::Acquire),base);
        protect_control(1,1);
        LIMIT_BYTES.store(base+control_space(1,1)+108*1024,Ordering::Release);
        {
            let plan=admit_broadcast(&frame,1).unwrap();
            let mut ticket=plan.ticket();
            let (parts,events,stage)=prepare_parts(&mut Vec::new(),wave(4320,16),&plan,&[],
                tuning(),&mut ticket,&mut QuietTx::default()).unwrap();
            let mut st=SessState{next_seq:1,submitted_next:1,..Default::default()};
            assert_eq!(st.submit_ordered(Waiting{parts,events,stage,prefix:1},1200,&mut ticket),Ok(true));
            assert_eq!(st.out.len(),81);
            assert!(!Lease::default().fund(186104,&mut ticket));
            let mut buf=[0u8;DGRAM_MAX];
            assert!(!stream_prefix(&mut st,&ReliableMailbox::new(),1200,(42,1,1199,1),&mut buf,|_|false));
            assert_eq!(st.submitted_next,1);
            assert!(stream_prefix(&mut st,&ReliableMailbox::new(),1200,(42,1,1199,1),&mut buf,|_|true));
            assert_eq!(st.submitted_next,82);
        }
        assert_eq!(LIVE_BYTES.load(Ordering::Acquire),base);
        LIMIT_BYTES.store(base,Ordering::Release);
        for arrivals in [64,65]{
            for left in [256,257]{
                for _ in 0..100{
                    let mut vis=Visibility::default();
                    assert!(!vis.begin(left,arrivals));
                    assert!(vis.bodies.capacity()==0&&vis.storage.0==0);
                }
            }
        }
        assert!(admit_broadcast(&frame,64).is_err());
        let mut quiet=QuietTx::default();
        let mut raw=vec![1,0,S_INFO];
        let cap=raw.capacity();
        quiet.defer_control(&mut raw,&frame);
        assert_eq!(quiet.fixed,Some((3,frame)));
        assert_eq!(raw.capacity(),cap);
        assert!(quiet.pending_control);
        LIMIT_BYTES.store(limit,Ordering::Release);
        CONTROL_KEEP.store(keep,Ordering::Release);
    }

    #[test]
    fn pressure_stream_preserves_every_accepted_cut(){
        let mut h=[0u8;FRAME_BYTES];h[0]=17;h[2]=tide::proto::S_HOTSPOT;
        h[3..7].copy_from_slice(&1200u32.to_le_bytes());
        let mut rows=vec![[0u8;13];4320];
        for (i,r) in rows.iter_mut().enumerate(){r[..4].copy_from_slice(&(i as u32+1).to_le_bytes());}
        let mut tail=[0u8;21];tail[0]=19;tail[2]=tide::proto::S_TICK_END;
        tail[3..7].copy_from_slice(&1200u32.to_le_bytes());
        let rx=UdpSocket::bind("127.0.0.1:0").unwrap();
        rx.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let tx=UdpSocket::bind("127.0.0.1:0").unwrap();
        tx.connect(rx.local_addr().unwrap()).unwrap();
        for cut in 0..=122{
            let plan=admit_broadcast(&h,1).unwrap();
            let mut ticket=plan.ticket();
            let (mut parts,events,mut stage)=prepare_parts(&mut Vec::new(),wave(4320,16),
                &plan,&[],tuning(),&mut ticket,&mut QuietTx::default()).unwrap();
            let mut st=SessState{next_seq:1,submitted_next:1,..Default::default()};
            st.admit_parts(&mut parts,events,1200,&mut stage,&mut ticket).unwrap();
            let mut buf=[0u8;DGRAM_MAX];
            let mut accepted=0;
            let mut ended=false;
            let mut infos=0;
            let mut positions=0;
            let mut submit=|packet:&[u8]|{
                if accepted==cut{return false}
                assert!(packet.len()<=1395);
                if cut==122{
                    let mut received=[0u8;DGRAM_MAX];
                    assert_eq!(tx.send(packet).unwrap(),packet.len());
                    let len=rx.recv(&mut received).unwrap();
                    assert_eq!(&received[..len],packet);
                }
                let data=parse_data(packet).unwrap();
                if accepted<80{
                    assert_eq!((data.tick,data.nseg,data.seg),(1199,1,0));
                    for (seq,body) in data.rel{
                        if seq==1{assert_eq!(body,h.as_slice());}
                        else{assert_eq!(body.len(),1296);infos+=54;}
                    }
                }else{
                    assert_eq!(infos,4320);
                    assert_eq!((data.tick,data.nseg,data.seg),(1200,42,(accepted-80) as u8));
                    for_each_frame(data.unrel,|op,body|{
                        if op==tide::proto::S_STATE{positions+=(body.len()-6)/13;}
                        else{assert_eq!(op,tide::proto::S_TICK_END);assert!(!ended);ended=true;}
                        true
                    }).unwrap();
                }
                accepted+=1;true
            };
            let prefix=stream_prefix(&mut st,&ReliableMailbox::new(),1200,(42,1,1199,1),&mut buf,&mut submit);
            let done=prefix&&stream_state(&mut buf,(42,1,1200,st.submitted_next),&rows,
                &[0..rows.len()],None,rows.len(),&tail,&mut submit);
            assert_eq!(accepted,cut);
            assert_eq!(prefix,cut>=80);
            assert_eq!(done,cut==122);
            assert_eq!(ended,done);
            if done{assert_eq!(positions,4320);}
            let next=if cut==0{1}else{2+cut.min(80) as u32};
            assert_eq!(st.submitted_next,next);
            st.acknowledge_mode(u32::MAX,true);
            assert_eq!(st.out.len(),(82-next) as usize);
        }
    }

    #[test]
    fn pending_control_keeps_its_offset_and_raw_capacity_lease(){
        let mut quiet=QuietTx::default();
        let mut raw=Vec::new();
        assert!(quiet.begin_raw(&mut raw));
        raw.extend_from_slice(&[1,0,tide::proto::S_WELCOME]);
        let mut h=[0u8;FRAME_BYTES];h[0]=17;h[2]=tide::proto::S_HOTSPOT;
        quiet.defer_control(&mut raw,&h);
        raw.extend_from_slice(&[1,0,tide::proto::S_RESULT]);
        let (parts,_,_stage)=prepare_parts(&mut raw,wave(1,8),&Broadcast::default(),&[],
            tuning(),&mut Lease::default(),&mut quiet).unwrap();
        assert_eq!(parts.iter().map(|b|b.bytes()[2]).collect::<Vec<_>>(),
            vec![tide::proto::S_WELCOME,h[2],tide::proto::S_RESULT,S_INFO]);
        assert!(quiet.fixed.is_none());
        quiet.cleanup(&mut raw);
        assert_eq!(quiet.raw.0,raw.capacity());
        assert!(quiet.reserve_raw(&mut raw,5000,true));
        assert_eq!(quiet.raw.0,raw.capacity());
        quiet.cleanup(&mut raw);
        assert_eq!(quiet.raw.0,0);
    }

    fn wave(n:usize,width:usize)->Visibility{
        let mut v=Visibility::default();
        assert!(v.begin(0,n));
        for id in 1..=n{
            v.frame(8+width,|b|{
                b.extend_from_slice(&((6+width) as u16).to_le_bytes());
                b.push(S_INFO);b.extend_from_slice(&(id as u32).to_le_bytes());
                b.push(width as u8);b.extend_from_slice(&[65;16][..width]);
            });
        }
        assert!(!v.failed);
        v
    }
    fn commit(st:&mut SessState,v:Visibility){
        let (mut parts,count,mut budget)=prepare_parts(&mut Vec::new(),v,&Broadcast::default(),&[],tuning(),&mut Lease::default(),&mut QuietTx::default()).unwrap();
        let pointers=parts.iter().map(|b|b.bytes().as_ptr()).collect::<Vec<_>>();
        let old=st.out.len();
        assert!(st.commit_parts(&mut parts,count,1,&mut budget));
        assert!(parts.is_empty());
        assert!(st.out.iter().skip(old).map(|(_,_,b)|b.bytes().as_ptr()).eq(pointers));
    }
    #[test]
    fn direct_visibility_rolls_back_and_reclaims_after_partial_ack(){
        let mut st=SessState{next_seq:1,submitted_next:1,..Default::default()};
        for width in [8,16,16,8]{
            let n=21999;
            commit(&mut st,wave(n,width));
            let before=st.backing.0;
            assert_eq!(st.out_bytes,n*(8+width));
            assert!(before>=st.out_bytes);
            assert_eq!(st.burst.reserved,st.out_bytes.saturating_sub(MAX_BACKLOG));
            let first=st.out.front_seq().unwrap();
            let count=st.out.len();
            let saved=st.next_seq;
            let mut rejected=wave(128,width).bodies;
            let len=rejected.len();
            assert!(!st.commit_parts(&mut rejected,len,2,&mut Lease::default()));
            assert_eq!((st.next_seq,st.out.len(),st.backing.0),(saved,count,before));
            assert_eq!(st.burst.credit.len(),count);
            st.submitted_next=st.next_seq;
            st.acknowledge_mode(first+(count/2) as u32,true);
            assert!(st.backing.0>0&&st.backing.0<before);
            st.acknowledge_mode(saved,width==16);
            assert_eq!((st.backing.0,st.rings.0,st.burst.reserved),(0,0,0));
            assert!(st.out.is_empty());
        }
    }
    #[test]
    #[ignore="isolated process RSS probe"]
    fn visibility_wave_rss(){
        let base=LIVE_BYTES.load(Ordering::Acquire);
        let sample=|label:&str|{
            #[cfg(target_os="linux")]
            eprintln!("{label} rss={:?} peak={:?} charged={}",proc_kib("/proc/self/status","VmRSS:"),
                proc_kib("/proc/self/status","VmHWM:"),LIVE_BYTES.load(Ordering::Acquire));
        };
        for width in [8,16,8,16]{
            let mut sessions=Vec::new();
            sample("before");
            for _ in 0..256{
                let mut st=SessState{next_seq:1,submitted_next:1,..Default::default()};
                commit(&mut st,wave(21999,width));
                sessions.push(st);
            }
            sample("entry");
            for st in sessions.iter_mut().take(128){
                st.submitted_next=st.next_seq;
                st.acknowledge_mode(u32::MAX,true);
                assert_eq!((st.rings.0,st.backing.0),(0,0));
            }
            sample("half acknowledged");
            drop(sessions);sample("closed");
            assert_eq!(LIVE_BYTES.load(Ordering::Acquire),base);
        }
    }
}
