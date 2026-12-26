//! Optional whole-port pipeline. The simulation thread changes owners only
//! after a joined broadcast and acquire checks on all FIFO retirement counts.
use super::*;
pub(crate) mod tail;
use std::sync::mpsc::{sync_channel,Receiver,SyncSender};
const P:usize=16;
const DEPTH:usize=4;
const LIMIT:usize=256*DGRAM_MAX;
type Meta=(SendAddress,usize,usize,usize);
struct Block{
    port:usize,bytes:Arc<Vec<u8>>,meta:Vec<Meta>,receipts:Vec<Option<Receipt>>,segments:usize,
    started:Instant,next:usize,retries:u8,plain_offset:usize,
}
impl Block{
    fn new(port:usize)->Self{
        let mut bytes=vec![0u8;LIMIT];bytes.clear();
        Self{port,bytes:Arc::new(bytes),meta:Vec::with_capacity(256),receipts:Vec::with_capacity(256),segments:0,
             started:Instant::now(),next:0,retries:0,plain_offset:0}
    }
    fn reset(&mut self){
        Arc::get_mut(&mut self.bytes).expect("last sender reference").clear();
        self.meta.clear();self.receipts.clear();self.segments=0;self.next=0;self.retries=0;self.plain_offset=0;
    }
    fn append(&mut self,addr:SendAddress,segs:usize,hdr:(u32,u32,u32,u32),write:impl FnOnce(&mut Packer))->u64{
        assert!(segs>0&&segs<=255&&self.segments+segs<=256);
        if self.segments==0{self.started=Instant::now();}
        let arena=Arc::get_mut(&mut self.bytes).expect("exclusive producer");
        let base=arena.len();
        let mut pk=Packer::new(std::mem::take(arena),hdr);
        write(&mut pk);
        let (bytes,n)=pk.finish_from(base);
        assert_eq!(n,segs,"datagram preflight");
        *arena=bytes;
        let end=arena.len();
        assert!(end<=LIMIT);
        for start in (base..end).step_by(MAX_SEGS*DGRAM_MAX){
            let stop=end.min(start+MAX_SEGS*DGRAM_MAX);
            self.receipts.push(None);
            self.meta.push((addr,start,stop,(stop-start).div_ceil(DGRAM_MAX)));
        }
        self.segments+=n;
        (end-base) as u64
    }
}
#[derive(Default)]
struct Owner{front:Option<Block>,plain:bool}
#[repr(align(64))]
struct Port{
    ready:Mutex<VecDeque<Block>>,owner:Mutex<Owner>,recycle:SyncSender<Block>,
    pending:AtomicU64,
}
struct Dispatcher{
    tails:[tail::Tail;2],
    ports:Vec<Port>,stats:Arc<NetStats>,oldest:AtomicU64,assisted:AtomicU64,
    stop:AtomicBool,
}
struct Lane{
    wake:SyncSender<()>,handle:Mutex<Option<std::thread::JoinHandle<()>>>,
}
struct Pool{
    lanes:Vec<Lane>,empty:Vec<Mutex<Receiver<Block>>>,dispatch:Arc<Dispatcher>,
    stalled:AtomicU64,active:AtomicBool,
}
static POOL:OnceLock<Pool>=OnceLock::new();
#[repr(align(64))]
#[derive(Default)]
struct Service {offered:AtomicU64,accepted:AtomicU64,refused:AtomicU64,oversize:AtomicU64,partial:AtomicU64,retries:AtomicU64,plain:AtomicU64,completed:AtomicU64}
static SERVICE:OnceLock<[Service;P]>=OnceLock::new();
static CLOCK:OnceLock<Instant>=OnceLock::new();
static EPOCH:AtomicU64=AtomicU64::new(0);
pub(crate) fn start_sample(active:bool){
    if !tuning().fanout_counters{return}
    if !active{EPOCH.store(u64::MAX,Ordering::Relaxed);return}
    EPOCH.store(CLOCK.get_or_init(Instant::now).elapsed().as_micros() as u64,Ordering::Release);
}
fn completed(c:&Service,n:usize){
    if n>0&&tuning().fanout_counters{
        let epoch=EPOCH.load(Ordering::Acquire);
        if epoch==u64::MAX{return}
        if let Some(clock)=CLOCK.get(){
            let us=(clock.elapsed().as_micros() as u64).saturating_sub(epoch);
            c.completed.fetch_max(us,Ordering::Relaxed);
        }
    }
}
pub(super) fn account_direct(port:usize,n:usize){
    if let Some(c)=SERVICE.get().and_then(|s|s.get(port)){
        c.offered.fetch_add(n as u64,Ordering::Relaxed);
        c.accepted.fetch_add(n as u64,Ordering::Relaxed);
        completed(c,n);
    }
}
pub(super) fn offered_bytes(q:&[Out],drops:usize,n:usize,extra:usize)->usize{
    if drops==0{n}else{q.iter().map(Out::batch_bytes).sum::<usize>().saturating_add(extra).max(n)}
}
pub(super) fn account(port:usize,q:&[Out],(drops,n):(usize,usize),extra:usize){
    if let Some(c)=SERVICE.get().and_then(|s|s.get(port)){
        let offered=offered_bytes(q,drops,n,extra);
        c.offered.fetch_add(offered as u64,Ordering::Relaxed);
        c.accepted.fetch_add(n as u64,Ordering::Relaxed);
        completed(c,n);
        if drops!=0{c.refused.fetch_add(drops as u64,Ordering::Relaxed);}
    }
}
// A successful retry must not erase the pressure observed earlier in
// the tick. Byte and drop accounting stay at the existing completion sites.
impl Service{
    fn attempt(&self,requested:usize,result:Result<usize,i32>){
        match result{
            Ok(n) if n>0&&n<requested=>{self.partial.fetch_add(1,Ordering::Relaxed);}
            Ok(0)|Err(libc::EAGAIN|libc::EINTR|libc::ENOBUFS)=>{
                self.retries.fetch_add(1,Ordering::Relaxed);
            }
            _=>{}
        }
    }
    fn take(&self,p:usize,diagnostics:bool)->(u64,u64,u64,bool){
        let lost=self.refused.swap(0,Ordering::Relaxed);
        let oversize=self.oversize.swap(0,Ordering::Relaxed);
        let partial=self.partial.swap(0,Ordering::Relaxed);
        let retries=self.retries.swap(0,Ordering::Relaxed);
        let plain=self.plain.swap(0,Ordering::Relaxed);
        let completed=self.completed.swap(0,Ordering::Relaxed);
        if diagnostics&&(partial|retries|plain|lost|oversize|completed)!=0{
            eprintln!("port={p} partial={partial} retries={retries} gso_fallback={plain} lost_segments={lost} unrepresentable_views={oversize} last_submit_us={completed}");
        }
        (self.offered.swap(0,Ordering::Relaxed),self.accepted.swap(0,Ordering::Relaxed),lost,retries>0||partial>0)
    }
}
#[inline]
pub(super) fn attempt(port:usize,requested:usize,result:Result<usize,i32>){
    if let Some(c)=SERVICE.get().and_then(|ports|ports.get(port)){
        c.attempt(requested,result);
    }
}
pub(crate) fn sample()->Option<[(u64,u64,u64,bool);P]>{
    SERVICE.get().map(|ports|{
        let diagnostics=tuning().fanout_counters;
        std::array::from_fn(|p|ports[p].take(p,diagnostics))
    })
}
pub(crate) fn init(stats:Arc<NetStats>){
    if async_senders()==0&&std::env::var("TIDE_CURRENT").as_deref()==Ok("on"){
        SERVICE.get_or_init(||std::array::from_fn(|_|Service::default()));
    }
    if async_senders()!=0||sockets().len()!=P||std::env::var("TIDE_PORT_PIPELINE").as_deref()!=Ok("on"){return}
    POOL.get_or_init(||{
        let mut empty=Vec::new();
        let mut ports=Vec::with_capacity(P);
        for _ in 0..P{
            let (tx,rx)=sync_channel(DEPTH);
            let port=ports.len();
            for _ in 0..DEPTH{tx.send(Block::new(port)).unwrap();}
            empty.push(Mutex::new(rx));
            ports.push(Port{ready:Mutex::new(VecDeque::with_capacity(DEPTH)),
                owner:Mutex::new(Owner::default()),recycle:tx,pending:AtomicU64::new(0)});
        }
        let dispatch=Arc::new(Dispatcher{tails:Default::default(),ports,stats,oldest:AtomicU64::new(0),
            assisted:AtomicU64::new(0),stop:AtomicBool::new(false)});
        let mut lanes=Vec::new();
        for lane in 0..2{
            let d=dispatch.clone();
            let (wake,rx)=sync_channel(1);
            let handle=std::thread::Builder::new().name(format!("port-output-{lane}")).spawn(move||{
                writer(lane,rx,&d);
            }).expect("start bounded port writer");
            lanes.push(Lane{wake,handle:Mutex::new(Some(handle))});
        }
        Pool{lanes,empty,dispatch,stalled:AtomicU64::new(0),active:AtomicBool::new(false)}
    });
}
pub(crate) fn begin(request:bool)->bool{
    let Some(pool)=POOL.get()else{return false};
    debug_assert!(!request || !tail::outstanding());
    pool.active.store(request,Ordering::Release);request
}
pub(crate) fn active()->bool{POOL.get().is_some_and(|p|p.active.load(Ordering::Acquire))}
pub(crate) fn drain()->u64{
    let Some(pool)=POOL.get()else{return 0};
    if !pool.active.load(Ordering::Acquire){return 0}
    // Producers have joined. Help finish outstanding suffixes instead of
    // blocking on an ack from a parked or descheduled lane. Zero pending
    // implies completion AND release of all descriptor references.
    let d=&pool.dispatch;
    let start=Instant::now();
    let mut cursor=0;
    while let Some(p)=next_port(&mut cursor,|i|d.ports[i].pending.load(Ordering::Acquire)>0){
        if !assist(d,p){std::thread::yield_now();}
    }
    pool.active.store(false,Ordering::Release);
    let wait=pool.stalled.swap(0,Ordering::Relaxed);
    let age=d.oldest.swap(0,Ordering::Relaxed);
    let helped=d.assisted.swap(0,Ordering::Relaxed);
    let drain=start.elapsed().as_micros() as u64;
    if tuning().fanout_counters{
        eprintln!("port_pipeline stalled_us={wait} oldest_us={age} drain_us={drain} assists={helped}");
    }
    wait.max(age.saturating_sub(1000)).max(drain)
}
pub(crate) fn stop(){
    if let Some(pool)=POOL.get(){
        drain();
        debug_assert!(!tail::outstanding());
        pool.dispatch.stop.store(true,Ordering::Release);
        for l in &pool.lanes{
            let _=l.wake.try_send(());
            if let Some(handle)=l.handle.lock().unwrap().take(){handle.join().expect("port writer");}
        }
    }
}

pub(crate) fn available()->bool{POOL.get().is_some()}

fn refused(port:usize,bytes:usize,segments:usize,stats:&NetStats){
    stats.tx_drops.fetch_add(segments as u64,Ordering::Relaxed);
    if let Some(c)=SERVICE.get().and_then(|s|s.get(port)){
        c.offered.fetch_add(bytes as u64,Ordering::Relaxed);
        c.refused.fetch_add(segments as u64,Ordering::Relaxed);
    }
}
pub(super) fn capacity_failure(port:usize,tick:u32,segments:usize){
    static LAST:AtomicU64=AtomicU64::new(0);
    let key=tick as u64+1;
    // This is a protocol limit, separate from kernel tx_drops.
    if let Some(c)=SERVICE.get().and_then(|s|s.get(port)){
        c.oversize.fetch_add(1,Ordering::Relaxed);
    }
    if LAST.swap(key,Ordering::Relaxed)!=key{
        eprintln!("UDP tick {tick} cannot represent {segments} segments on port {port}");
    }
}

thread_local!{static BUILDING:RefCell<Option<Block>>=const{RefCell::new(None)};}
fn publish(block:Block){
    let pool=POOL.get().unwrap();
    let p=block.port;
    let port=&pool.dispatch.ports[p];
    let idle={
        let mut fifo=port.ready.lock().unwrap();
        fifo.push_back(block);
        port.pending.fetch_add(1,Ordering::Release)==0
    };
    // A full channel already contains a wake token. The queue, not
    // that token, owns the data, so an assistant can always find it.
    if idle{let _=pool.lanes[p%2].wake.try_send(());}
}
fn acquire(port:usize)->Block{
    let pool=POOL.get().unwrap();
    let rx=pool.empty[port].lock().unwrap();
    if let Ok(block)=rx.try_recv(){return block}
    let start=Instant::now();
    loop{
        if !assist(&pool.dispatch,port){std::thread::yield_now();}
        if let Ok(block)=rx.try_recv(){
            pool.stalled.fetch_add(start.elapsed().as_micros() as u64,Ordering::Relaxed);
            return block
        }
    }
}
pub(super) fn pack(receipt:Receipt,port:usize,addr:SendAddress,segs:usize,hdr:(u32,u32,u32,u32),
                   write:impl FnOnce(&mut Packer))->u64{
    BUILDING.with(|cell|{
        let mut slot=cell.borrow_mut();
        if slot.as_ref().is_some_and(|b|b.segments+segs>256){
            publish(slot.take().unwrap());
        }
        let block=slot.get_or_insert_with(||acquire(port));
        assert_eq!(block.port,port);
        let first=block.meta.len();
        let bytes=block.append(addr,segs,hdr,write);
        for (i,r) in block.receipts[first..].iter_mut().enumerate(){*r=Some(receipt.offset(i*MAX_SEGS));}
        if block.segments>=192||block.meta.len()>=BATCH||
            (block.meta.len()%8==0&&block.started.elapsed()>=Duration::from_micros(250)){
            publish(slot.take().unwrap());
        }
        bytes
    })
}
// Only the exceptional or reliable path brings preframed packets.
// The producer has released the session mutex before acquiring a block.
pub(super) fn framed(port:usize,addr:SendAddress,data:&[u8],segments:usize,receipt:Receipt){
    BUILDING.with(|cell|{
        let mut slot=cell.borrow_mut();
        if slot.as_ref().is_some_and(|b|b.segments+segments>256){publish(slot.take().unwrap());}
        let b=slot.get_or_insert_with(||acquire(port));
        assert_eq!(b.port,port);
        if b.segments==0{b.started=Instant::now();}
        let buf=Arc::get_mut(&mut b.bytes).unwrap();
        let start=buf.len();
        buf.extend_from_slice(data);
        b.meta.push((addr,start,buf.len(),segments));
        b.receipts.push(Some(receipt));
        b.segments+=segments;
        if b.segments>=192||b.meta.len()>=BATCH{publish(slot.take().unwrap());}
    });
}
pub(super) fn flush(port:usize){
    BUILDING.with(|cell|if let Some(b)=cell.borrow_mut().take(){
        assert_eq!(b.port,port);
        publish(b);
    });
}

const RETRIES:u8=4;
impl Block{
    // One turn is at most one syscall and MAX_SEGS datagrams. The first
    // unaccepted message remains at the front even after GSO fallback.
    fn batch(&self,q:&mut Vec<Out>,plain:bool){
        debug_assert!(q.is_empty());
        let mut left=MAX_SEGS.min(BATCH);
        let mut push=|addr,start,end,n|q.push(Out::new(self.port,addr,
            PacketBuf::Shared{bytes:self.bytes.clone(),range:start..end},n));
        if plain{
            let (addr,start,end,_)=self.meta[self.next];
            for i in (start+self.plain_offset..end).step_by(DGRAM_MAX).take(left){
                push(addr,i,end.min(i+DGRAM_MAX),1);
            }
        }else{
            let mut prefix=0;
            for (i,&(addr,start,end,n)) in self.meta.iter().enumerate().skip(self.next){
                if n>left{break}
                // A dependent snapshot cannot share a syscall with its
                // prerequisites. Coalesce only adjacent auxiliary packets.
                if i!=self.next{
                    match (&self.receipts[self.next],&self.receipts[i]){
                        (Some(Receipt::Group(a,k)),Some(Receipt::Group(b,j)))
                            if Arc::ptr_eq(a,b)&&*j==*k+prefix&&*j<a.aux=>{}
                        (_,Some(Receipt::Group(_,j))) if *j!=0=>break,
                        _=>{}
                    }
                }
                prefix+=n;
                push(addr,start,end,n);
                left-=n;
            }
        }
    }
    fn progress(&mut self,q:&[Out],plain:&mut bool,result:Result<usize,i32>,stats:&NetStats){
        match result{
            Ok(n) if n>0=>{
                if *plain{
                    if let Some(r)=&self.receipts[self.next]{r.accept(self.plain_offset/DGRAM_MAX,n);}
                }else{
                    for i in self.next..self.next+n{
                        if let Some(r)=&self.receipts[i]{r.accept(0,self.meta[i].3);}
                    }
                }
                let bytes=q[..n].iter().map(Out::batch_bytes).sum::<usize>();
                account_direct(self.port,bytes);
                stats.bytes_out.fetch_add(bytes as u64,Ordering::Relaxed);
                self.retries=0;
                if *plain{
                    self.plain_offset+=bytes;
                    let (_,start,end,_)=self.meta[self.next];
                    if start+self.plain_offset==end{self.next+=1;self.plain_offset=0;}
                }else{self.next+=n;}
            }
            Err(code) if !*plain&&unsupported_gso(code,self.meta[self.next].3)=>{
                if let Some(c)=SERVICE.get().map(|ports|&ports[self.port]){
                    c.plain.fetch_add(1,Ordering::Relaxed);
                }
                *plain=true;self.retries=0;
            }
            failure=>{
                let temporary=matches!(failure,Ok(0)|Err(libc::EINTR|libc::EAGAIN|libc::ENOBUFS));
                self.retries+=1;
                if temporary&&self.retries<=RETRIES{return}
                // Count actual terminal transport loss. Never drop an
                // unattempted destination or advance any accepted prefix twice.
                let (_,start,end,n)=self.meta[self.next];
                if matches!(&self.receipts[self.next],Some(Receipt::Single(..))){MISSED.fetch_add(1,Ordering::Relaxed);}
                refused(self.port,end-start-self.plain_offset,n-self.plain_offset/DGRAM_MAX,stats);
                self.next+=1;self.plain_offset=0;self.retries=0;
            }
        }
    }
}
fn next_port(cursor:&mut usize,ready:impl Fn(usize)->bool)->Option<usize>{
    for _ in 0..P{
        let p=*cursor;
        *cursor=(p+1)%P;
        if ready(p){return Some(p)}
    }
    None
}
struct Descriptors{bank:TxDescriptors,scratch:ScatterScratch,q:Vec<Out>}
impl Descriptors{
    fn new()->Self{Self{bank:TxDescriptors::new(true),scratch:ScatterScratch::default(),q:Vec::with_capacity(BATCH)}}
    // Both dedicated writers and assistants use the exact same turn.
    // Never wait on a different writer's socket or share descriptor storage.
    fn turn(&mut self,d:&Dispatcher,p:usize,helper:bool,socket:&UdpSocket)->bool{
        let port=&d.ports[p];
        let mut guard=match port.owner.try_lock(){
            Ok(g)=>g,
            Err(std::sync::TryLockError::WouldBlock)=>return false,
            Err(_)=>panic!("port writer failed during a send"),
        };
        let Owner{front,plain}=&mut *guard;
        if front.is_none(){*front=port.ready.lock().unwrap().pop_front();}
        let Some(block)=front.as_mut()else{return false};
        if block.receipts[block.next].as_ref().is_some_and(|r|!r.ready(block.plain_offset/DGRAM_MAX)){
            // An earlier prefix failed. Retire this dependent offer without
            // transmitting a snapshot with an unsubmitted INFO frontier.
            let (_,a,b,n)=block.meta[block.next];
            refused(p,b-a,n,&d.stats);
            block.next+=1;block.plain_offset=0;block.retries=0;
        }else{
        block.batch(&mut self.q,*plain);
        let mut result=Ok(0);
        submit_descriptors::<false,Out,true>(socket,&self.q,&mut self.scratch,true,
            None,0,&mut self.bank,true,None,false,Some(&mut result));
        if result!=Ok(self.q.len()){attempt(p,self.q.len(),result);}
        block.progress(&self.q,plain,result,&d.stats);
        self.q.clear();
        }
        if helper{d.assisted.fetch_add(1,Ordering::Relaxed);}
        if block.next==block.meta.len(){
            let mut done=front.take().unwrap();
            d.oldest.fetch_max(done.started.elapsed().as_micros() as u64,Ordering::Relaxed);
            done.reset();
            // Conservation: this block was removed from a depth-four pool.
            assert!(port.recycle.try_send(done).is_ok());
            port.pending.fetch_sub(1,Ordering::Release);
        }
        true
    }
}
thread_local!{static HELPER:RefCell<Option<Box<Descriptors>>>=const{RefCell::new(None)};}
fn assist(d:&Dispatcher,p:usize)->bool{
    HELPER.with(|cell|cell.borrow_mut().get_or_insert_with(||Box::new(Descriptors::new())).turn(d,p,true,&sockets()[p]))
}
fn writer(lane:usize,wake:Receiver<()>,d:&Dispatcher){
    let mut cursor=lane;
    let mut tx=Descriptors::new();
    while !d.stop.load(Ordering::Acquire){
        if d.tails[lane].send(sockets(),&d.stats){continue;}
        if let Some(p)=next_port(&mut cursor,|i|i%2==lane&&d.ports[i].pending.load(Ordering::Acquire)>0){
            if !tx.turn(d,p,false,&sockets()[p]){std::thread::yield_now();}
        }else if wake.recv().is_err(){return}
    }
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn recovered_attempts_signal_pressure_once_without_charging_bytes_twice(){
        let ports:[Service;2]=Default::default();
        let c=&ports[1];
        // A six-message inline batch accepted in two prefixes with an
        // intervening queue stall. The final call consumes only the suffix.
        c.attempt(6,Ok(2));
        c.attempt(4,Err(libc::EAGAIN));
        c.attempt(4,Ok(4));
        c.offered.store(600,Ordering::Relaxed);
        c.accepted.store(600,Ordering::Relaxed);
        assert_eq!(c.partial.load(Ordering::Relaxed),1);
        assert_eq!(c.retries.load(Ordering::Relaxed),1);
        assert_eq!(ports[0].take(0,false),(0,0,0,false));
        assert_eq!(c.take(1,false),(600,600,0,true));
        assert_eq!(c.take(1,false),(0,0,0,false));
        for result in [Ok(0),Ok(2),Err(libc::EAGAIN),Err(libc::ENOBUFS),Err(libc::EINTR)]{
            c.attempt(3,result);c.attempt(3,Ok(3));
            assert!(c.take(1,false).3);
        }
        for result in [Ok(3),Err(libc::EINVAL),Err(libc::EMSGSIZE)]{
            c.attempt(3,result);
            assert!(!c.take(1,false).3);
        }
    }
    fn destination()->SendAddress{test_send_address("127.0.0.1:1234".parse().unwrap())}
    #[test]
    fn preflight_and_final_arena_match_the_inline_wire(){
        let hdr=(1,2,3,4);
        let mut tail=[0u8;21];tail[0]=19;tail[2]=tide::proto::S_TICK_END;
        let rows=vec![[7u8;13];26774];
        let mut block=Block::new(0);
        let ptr=block.bytes.as_ptr();
        for bodies in [&[][..],&[12usize,1321,66,1200][..],&[1373][..]]{
            for count in [0,1,102,103,104,105,106,209,210,211,21999,26773,26774]{
                block.reset();
                block.append(destination(),1,hdr,|pk|pk.unrel(&tail));
                let original=block.bytes.as_ref().clone();
                let mut size=Size::new();
                for &n in bodies{size.reliable(n);}
                let segs=size.finish(count,tail.len());
                let write=|pk:&mut Packer|{
                    for (i,&n) in bodies.iter().enumerate(){pk.rel(i as u32,&vec![8;n]);}
                    pk.state_counted(&rows,&[0..count],3,count,true);
                    pk.unrel(&tail);
                };
                if segs>255{assert!(count>=26773);continue}
                let mut reference=Packer::new(Vec::new(),hdr);
                write(&mut reference);
                let (wire,n)=reference.finish();
                assert_eq!(segs,n);
                block.append(destination(),segs,hdr,write);
                assert_eq!(ptr,block.bytes.as_ptr());
                assert_eq!(&block.bytes[..original.len()],original.as_slice());
                assert_eq!(&block.bytes[original.len()..],wire.as_slice());
            }
        }
        assert_eq!(Size::new().finish(26773,21),255);
        assert_eq!(Size::new().finish(26774,21),256);
    }
    #[test]
    fn failed_prefix_fences_only_its_own_snapshot(){
        let s=super::super::delivery_tests::session();
        let next=super::super::delivery_tests::session();
        let r=flight(&s,10,2,3,SequenceIndex::default());
        let mut b=Block::new(0);
        for i in 0..4{
            b.append(destination(),1,(42,1,if i<2{0}else{10},1),|pk|{
                if i<2{pk.rel(i+1,&[1,0,tide::proto::S_INFO]);}
                else{pk.unrel(&[1,0,tide::proto::S_TICK_END]);}
            });
            *b.receipts.last_mut().unwrap()=Some(if i==3{Receipt::Single(next.clone(),10)}
                else{r.offset(i as usize)});
        }
        let stats=NetStats::default();let mut q=Vec::new();let mut plain=false;
        b.batch(&mut q,plain);assert_eq!(q.len(),2);
        b.progress(&q,&mut plain,Ok(1),&stats);q.clear();
        b.batch(&mut q,plain);assert_eq!(q.len(),1);
        b.progress(&q,&mut plain,Err(libc::EIO),&stats);q.clear();
        assert_eq!(b.next,2);
        assert!(!b.receipts[b.next].as_ref().unwrap().ready(0));
        assert!(b.receipts[b.next+1].as_ref().unwrap().ready(0));
        assert_eq!(s.snapshot.load(Ordering::Acquire),0);
    }
    #[test]
    fn blocked_port_cannot_own_two_turns_before_its_ready_peer(){
        for lane in 0..2{
            let mut cursor=0;
            for _ in 0..4{
                for p in (lane..P).step_by(2){assert_eq!(next_port(&mut cursor,|i|i%2==lane),Some(p));}
            }
        }
    }
    #[test]
    fn assistant_drains_parked_writer_but_cannot_take_a_held_turn(){
        let socket=UdpSocket::bind("127.0.0.1:0").unwrap();
        let receiver=UdpSocket::bind("127.0.0.1:0").unwrap();
        receiver.set_read_timeout(Some(Duration::from_secs(1))).unwrap();
        let address=test_send_address(receiver.local_addr().unwrap());
        let (tx,rx)=sync_channel(DEPTH);
        let mut ready=VecDeque::new();
        for id in [7,8]{
            let mut block=Block::new(0);
            block.append(address,1,(id,0,1,0),|pk|pk.unrel(&[1,0,tide::proto::S_TICK_END]));
            ready.push_back(block);
        }
        let port=Port{ready:Mutex::new(ready),owner:Mutex::new(Owner::default()),
            recycle:tx,pending:AtomicU64::new(2)};
        let d=Dispatcher{tails:Default::default(),ports:vec![port],stats:Arc::new(NetStats::default()),
            stop:AtomicBool::new(false),oldest:AtomicU64::new(0),assisted:AtomicU64::new(0)};
        let mut tx=Descriptors::new();
        let held=d.ports[0].owner.lock().unwrap();
        assert!(!tx.turn(&d,0,true,&socket));
        assert_eq!(d.ports[0].pending.load(Ordering::Acquire),2);
        drop(held);
        for id in [7u32,8]{
            assert!(tx.turn(&d,0,true,&socket));
            let mut data=[0;DGRAM_MAX];
            assert_eq!(receiver.recv(&mut data).unwrap(),DATA_HDR+3);
            assert_eq!(u32::from_le_bytes(data[1..5].try_into().unwrap()),id);
            assert!(rx.try_recv().unwrap().bytes.is_empty());
        }
        assert_eq!(d.ports[0].pending.load(Ordering::Acquire),0);
        assert_eq!(d.assisted.load(Ordering::Relaxed),2);
        assert!(!tx.turn(&d,0,true,&socket));
    }

    #[test]
    fn partial_then_refused_gso_then_plain_preserves_accepted_prefix(){
        let mut block=Block::new(0);
        let tail=[1,0,tide::proto::S_TICK_END];
        let hdr=(1,2,3,4);
        block.append(destination(),1,hdr,|pk|pk.unrel(&tail));
        block.append(destination(),3,hdr,|pk|{
            pk.state_counted(&[[1u8;13];211],&[0..211],3,211,false);pk.unrel(&tail);
        });
        block.append(destination(),1,hdr,|pk|pk.unrel(&tail));
        let stats=NetStats::default();
        let mut plain=false;
        let mut q=Vec::new();
        for (result,index,offset) in [(Ok(1),1,0),(Err(libc::EAGAIN),1,0),
            (Err(libc::EINVAL),1,0),(Ok(2),1,2800),(Ok(1),2,0)]{
            block.batch(&mut q,plain);
            block.progress(&q,&mut plain,result,&stats);
            assert_eq!((block.next,block.plain_offset),(index,offset));
            q.clear();
        }
        assert_eq!(stats.bytes_out.load(Ordering::Relaxed),block.meta[2].1 as u64);
        for _ in 0..=RETRIES{
            block.batch(&mut q,plain);
            block.progress(&q,&mut plain,Err(libc::EAGAIN),&stats);
            q.clear();
        }
        assert_eq!(stats.tx_drops.load(Ordering::Relaxed),1);
        assert_eq!(block.next,3);
        block.reset();
    }
}
