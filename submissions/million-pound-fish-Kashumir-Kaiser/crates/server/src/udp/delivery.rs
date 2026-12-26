// Included by udp.rs. Session generations are Arc identities, never slot IDs.
const HARD_LIMIT:usize=768<<10;
const RESERVE_LIMIT:usize=256<<20;
static RESERVED:std::sync::atomic::AtomicUsize=std::sync::atomic::AtomicUsize::new(0);
static EXHAUSTED:AtomicU64=AtomicU64::new(0);
static SERVER_WAIT:AtomicU64=AtomicU64::new(0);
static STALLED_ACK:AtomicU64=AtomicU64::new(0);
static OVERFLOW:AtomicU64=AtomicU64::new(0);
static UNREPRESENTABLE:AtomicU64=AtomicU64::new(0);
static MISSED:AtomicU64=AtomicU64::new(0);
// Completion may arrive after fanout reduction. Count it at the sender,
// in cache-line separated lanes, never by assuming a queued packet arrived.
#[repr(align(64))]
struct AcceptedLane(AtomicU64);
static ACCEPTED_PACKETS:[AcceptedLane;64]=[const{AcceptedLane(AtomicU64::new(0))};64];
// Only the aggregate is read. Give each sender a stable cache line
// instead of having every worker write to every session-ID shard.
// More than 64 senders safely share the atomic counters on wraparound.
static NEXT_ACCEPTED_LANE: AtomicUsize = AtomicUsize::new(0);
thread_local! {
    static ACCEPTED_LANE: &'static AcceptedLane =
        &ACCEPTED_PACKETS[NEXT_ACCEPTED_LANE.fetch_add(1, Ordering::Relaxed) % ACCEPTED_PACKETS.len()];
}
#[inline]
fn accepted_packets(n: usize) {
    if n != 0 {
        ACCEPTED_LANE.with(|lane| lane.0.fetch_add(n as u64, Ordering::Relaxed));
    }
}

#[derive(Default)]
struct Burst {
    // Per-body visibility credit follows the same FIFO as RelQueue.
    credit:VecDeque<u16>, visible:usize, reserved:usize,
    since:Option<u32>, progress:Option<u32>, front:u32,
}
impl Burst{
    fn release(&mut self,bytes:usize){
        let keep=bytes.saturating_sub(MAX_BACKLOG);
        if keep<self.reserved{
            RESERVED.fetch_sub(self.reserved-keep,Ordering::AcqRel);
            self.reserved=keep;
        }
        if keep==0{self.since=None;self.progress=None;}
    }
    fn check(&mut self,tick:u32,front:u32,submitted:u32)->bool{
        if self.since.is_none()||front>=submitted{
            if self.since.is_some(){SERVER_WAIT.fetch_add(1,Ordering::Relaxed);}
            self.progress=None;
            return true
        }
        if self.front!=front{self.front=front;self.progress=None;}
        tick.wrapping_sub(*self.progress.get_or_insert(tick))<100
    }
    fn reserve(&mut self,bytes:usize,visible:usize,tick:u32,front:u32)->bool{
        if bytes>HARD_LIMIT||bytes.saturating_sub(visible)>MAX_BACKLOG{return false}
        let need=bytes.saturating_sub(MAX_BACKLOG);
        if need>self.reserved{
            let delta=need-self.reserved;
            if RESERVED.fetch_update(Ordering::AcqRel,Ordering::Acquire,
                |old|old.checked_add(delta).filter(|&v|v<=RESERVE_LIMIT)).is_err(){return false}
            if self.since.is_none(){self.since=Some(tick);self.progress=None;self.front=front;}
            self.reserved=need;
        }
        true
    }
}
impl Drop for Burst{fn drop(&mut self){self.release(0);}}

fn visibility_charge(mut bytes:&[u8])->Option<u16>{
    let mut credit=0;
    while !bytes.is_empty(){
        if bytes.len()<3{return None}
        let n=2+u16::from_le_bytes([bytes[0],bytes[1]]) as usize;
        if n<3||n>bytes.len()||n>REL_MAX{return None}
        if matches!(bytes[2],tide::proto::S_INFO|tide::proto::S_LEAVE){credit+=n;}
        bytes=&bytes[n..];
    }
    u16::try_from(credit).ok()
}
#[derive(Debug,PartialEq,Eq)]
enum AdmitError{PeerLimit,Storage}
struct Waiting{
    parts:Vec<Body>,events:usize,stage:Lease,prefix:usize,
}
impl SessState{
    #[cfg(test)]
    fn enqueue(&mut self,parts:&mut Vec<Body>,events:usize,tick:u32)->bool{
        let mut stage=Lease::default();
        stage.grow(parts.iter().map(|b|b.private_bytes()).sum())&&
            self.commit_parts(parts,events,tick,&mut stage)
    }
    #[cfg(test)]
    fn commit_parts(&mut self,parts:&mut Vec<Body>,events:usize,tick:u32,stage:&mut Lease)->bool{
        self.admit_parts(parts,events,tick,stage,&mut Lease::default()).is_ok()
    }
    #[cfg(test)]
    fn admit_parts(&mut self,parts:&mut Vec<Body>,events:usize,tick:u32,stage:&mut Lease,
                   ticket:&mut Lease)->Result<(),AdmitError>{
        let n=parts.len();
        self.admit_group(parts,events,tick,stage,ticket,n,false)
    }
    fn admit_group(&mut self,parts:&mut Vec<Body>,events:usize,tick:u32,stage:&mut Lease,
                   ticket:&mut Lease,take:usize,control:bool)->Result<(),AdmitError>{
        use AdmitError::*;
        if take==0{return Ok(())}
        let Ok(count)=u32::try_from(take)else{return Err(PeerLimit)};
        if self.next_seq.checked_add(count).is_none(){return Err(PeerLimit)}
        let mut total=self.out_bytes;
        let mut visible=self.burst.visible;
        let old=self.burst.credit.len();
        // Keep four slots free after bulk admission. A reply may consume
        // them without reallocating even a very large queue.
        let additional=if control{
            if old==0{take.max(4)}else{take}
        }else{take+4};
        let Some(target)=old.checked_add(additional)else{return Err(PeerLimit)};
        #[cfg(feature="udp-queue-soa")]
        let ring=std::mem::size_of::<Body>()+std::mem::size_of::<RelMeta>()+2;
        #[cfg(not(feature="udp-queue-soa"))]
        let ring=std::mem::size_of::<RelOut>()+2;
        let Some(need)=target.checked_mul(ring)else{return Err(PeerLimit)};
        if target>self.burst.credit.capacity()||target>self.out.capacity(){
            // Reserve the replacement before growth. Old capacity remains
            // charged until all allocations are accounted, including errors.
            if !self.rings.fund(need,ticket){return Err(Storage)}
            #[cfg(feature="udp-queue-soa")]
            let ready=self.out.meta.try_reserve_exact(additional).is_ok()&&
                self.out.bodies.try_reserve_exact(additional).is_ok();
            #[cfg(not(feature="udp-queue-soa"))]
            let ready=self.out.entries.try_reserve_exact(additional).is_ok();
            let ready=ready&&self.burst.credit.try_reserve_exact(additional).is_ok();
            self.rings.resize_down(self.out.metadata()+self.burst.credit.capacity()*2);
            if !ready{return Err(Storage)}
        }
        let mut backing=0;
        for (i,b) in parts[..take].iter().enumerate(){
            backing+=b.private_bytes();
            let bytes=b.bytes();
            let Some(next)=total.checked_add(bytes.len()).filter(|&n|n<=HARD_LIMIT&&bytes.len()<=REL_MAX)
                else{self.burst.credit.truncate(old);return Err(PeerLimit)};
            let Some(v)=(if i<events{visibility_charge(bytes)}else{Some(0)})
                else{self.burst.credit.truncate(old);return Err(PeerLimit)};
            self.burst.credit.push_back(v);
            visible+=v as usize;total=next;
        }
        let front=self.out.front_seq().unwrap_or(self.next_seq);
        if total.saturating_sub(visible)>MAX_BACKLOG{
            self.burst.credit.truncate(old);return Err(PeerLimit)
        }
        if backing>stage.0||!self.burst.reserve(total,visible,tick,front){
            self.burst.credit.truncate(old);return Err(Storage)
        }
        stage.transfer(&mut self.backing,backing);
        self.out_bytes=total;self.burst.visible=visible;
        for body in parts.drain(..take){
            self.out.push_back(RelOut{seq:self.next_seq,body,sent_tick:NEVER});
            self.next_seq+=1;
        }
        Ok(())
    }
    // Prefix bodies contain previously emitted gameplay in FIFO order.
    // Only unsequenced survey data can be bypassed. Try bounded groups
    // and halve on storage refusal so accepted bodies can free credit.
    fn drain_group(&mut self,w:&mut Waiting,tick:u32,ticket:&mut Lease,control:bool)
        ->Result<bool,AdmitError>{
        let mut remaining=if control{w.prefix}else{w.parts.len()};
        while remaining!=0{
            let mut n=remaining.min(256);
            loop{
                match self.admit_group(&mut w.parts,w.events,tick,&mut w.stage,ticket,n,control){
                    Ok(())=>{
                        w.events=w.events.saturating_sub(n);
                        w.prefix=w.prefix.saturating_sub(n);
                        remaining-=n;
                        break
                    }
                    Err(AdmitError::Storage) if n>1=>n=n.div_ceil(2),
                    Err(AdmitError::Storage)=>return Ok(false),
                    Err(e)=>return Err(e),
                }
            }
        }
        Ok(true)
    }
    fn submit_ordered(&mut self,mut item:Waiting,tick:u32,ticket:&mut Lease)->Result<bool,AdmitError>{
        if self.waiting.is_empty(){
            if item.parts.is_empty(){return Ok(true)}
            if self.drain_group(&mut item,tick,ticket,true)?&&self.drain_group(&mut item,tick,ticket,false)?{
                return Ok(true)
            }
            let total=item.parts.iter().fold(self.out_bytes,|n,b|n.saturating_add(b.bytes().len()));
            if total>HARD_LIMIT{return Err(AdmitError::PeerLimit)}
            self.waiting.push_back(item);
            return Ok(false)
        }
        if !item.parts.is_empty(){
            let total=self.waiting.iter().flat_map(|p|p.parts.iter()).chain(item.parts.iter())
                .fold(self.out_bytes,|n,b|n.saturating_add(b.bytes().len()));
            if total>HARD_LIMIT{return Err(AdmitError::PeerLimit)}
            self.waiting.push_back(item);
        }
        let mut pending=std::mem::take(&mut self.waiting);
        for control in [true,false]{
            let mut blocked=false;
            for w in &mut pending{
                if !self.drain_group(w,tick,ticket,control)?{blocked=true;break}
            }
            if blocked{
                pending.retain(|w|!w.parts.is_empty());
                self.waiting=pending;
                return Ok(false)
            }
        }
        Ok(true)
    }
    fn release_empty(&mut self){
        if self.out.is_empty(){
            self.backing.resize_down(0);
            if self.rings.0>4096{
                self.out=RelQueue::default();
                self.burst.credit=VecDeque::new();
                self.rings.resize_down(0);
            }
        }
    }
    fn accepted(&mut self,seq:u32,tick:u32)->bool{
        let Some(base)=self.out.front_seq() else{return false};
        let index=seq.wrapping_sub(base) as usize;
        #[cfg(feature="udp-queue-soa")]
        let row=self.out.meta.get_mut(index);
        #[cfg(not(feature="udp-queue-soa"))]
        let row=self.out.entries.get_mut(index);
        if let Some(m)=row.filter(|m|m.seq==seq){
            let retry=m.sent_tick!=NEVER;
            m.sent_tick=tick;
            if seq==self.submitted_next{
                if self.burst.since.is_some()&&base==seq{
                    self.burst.front=base;
                    self.burst.progress=Some(tick);
                }
                self.submitted_next+=1;
            }
            return retry;
        }
        false
    }
}

// One INFO/LEAVE burst, gameplay update or resend commonly fits in a
// single reliable body. Keep its exact (segment, sequence) inline. A
// second body promotes the index without losing gaps in resend order.
#[derive(Default)]
enum SequenceIndex {
    #[default]
    Empty,
    One((usize,u32)),
    Many(Vec<(usize,u32)>),
}
impl SequenceIndex {
    fn push(&mut self,entry:(usize,u32)){
        match self{
            Self::Empty=>*self=Self::One(entry),
            Self::One(first)=>*self=Self::Many(vec![*first,entry]),
            Self::Many(entries)=>entries.push(entry),
        }
    }
    fn entries(&self)->&[(usize,u32)]{
        match self{
            Self::Empty=>&[],
            Self::One(entry)=>std::slice::from_ref(entry),
            Self::Many(entries)=>entries,
        }
    }
    fn allocation(&self)->usize{
        match self{
            Self::Many(entries)=>entries.capacity()*std::mem::size_of::<(usize,u32)>(),
            _=>0,
        }
    }
}

// Only accepted descriptor prefixes can retire a flight. All segments before
// the snapshot are independent reliable-only DATA. Each due sequence is
// indexed separately so a retry gap cannot stamp an unrelated queue entry.
struct Flight{
    session:Arc<Session>,tick:u32,aux:usize,total:usize,_storage:Lease,
    sequences:SequenceIndex,accepted:std::sync::atomic::AtomicUsize,
}
impl Drop for Flight{
    fn drop(&mut self){
        if self.total>self.aux&&*self.accepted.get_mut()!=self.total{
            MISSED.fetch_add(1,Ordering::Relaxed);
        }
    }
}
// One inline descriptor owns its whole flight, even when sent as plain
// datagrams or handed to a tail writer. Keep only empty boxes on the
// producing worker. Taking the flight runs its normal drop checks and
// releases the lease, sequence storage and session at the original fence.
#[derive(Default)]
struct FlightPool{
    empty:Vec<Box<Option<Flight>>>,
}
impl FlightPool{
    fn issue(&mut self,s:&Arc<Session>,tick:u32,total:usize,sequences:SequenceIndex,storage:Lease)->Receipt{
        debug_assert!((1..=WIRE_SEGS).contains(&total));
        let mut slot=self.empty.pop().unwrap_or_default();
        debug_assert!(slot.is_none());
        *slot=Some(Flight{session:s.clone(),tick,aux:0,total,sequences,_storage:storage,
            accepted:AtomicUsize::new(0)});
        Receipt::Inline(slot)
    }
    fn retire(&mut self,receipt:Option<Receipt>){
        if let Some(Receipt::Inline(mut slot))=receipt{
            if self.empty.len()<BATCH{
                *slot=None;
                self.empty.push(slot);
            }
        }
    }
}
enum Receipt{
    Single(Arc<Session>,u32),
    Group(Arc<Flight>,usize),
    Inline(Box<Option<Flight>>),
}
impl Receipt{
    fn offset(&self,n:usize)->Self{
        match self{
            Self::Single(s,t)=>Self::Single(s.clone(),*t),
            Self::Group(f,i)=>Self::Group(f.clone(),i+n),
            Self::Inline(_)=>unreachable!("an inline flight has only one owner"),
        }
    }
    #[inline]
    fn flight(&self)->Option<(&Flight,usize)>{
        match self{
            Self::Single(..)=>None,
            Self::Group(f,i)=>Some((f,*i)),
            Self::Inline(slot)=>Some((slot.as_ref().as_ref().expect("active inline flight"),0)),
        }
    }
    fn ready(&self,offset:usize)->bool{
        self.flight().is_none_or(|(f,i)|f.accepted.load(Ordering::Acquire)==i+offset)
    }
    fn accept(&self,offset:usize,n:usize){
        if let Self::Single(s,t)=self{
            accepted_packets(n);
            s.snapshot.store(*t,Ordering::Release);
            return
        }
        let (f,i)=self.flight().unwrap();
        let begin=i+offset;
        if f.accepted.load(Ordering::Acquire)!=begin{return}
        let end=begin+n;
        let s=&f.session;
        accepted_packets(n);
        let sequences=f.sequences.entries();
        let at=sequences.partition_point(|&(seg,_)|seg<begin);
        if sequences.get(at).is_some_and(|&(seg,_)|seg<end){
            let mut st=s.st.lock().unwrap();
            for &(seg,seq) in &sequences[at..]{
                if seg>=end{break}
                if st.accepted(seq,f.tick){s.mailbox.accepted_retry(seq);}
            }
            s.mailbox.publish_next(st.submitted_next,true);
        }
        if end==f.total&&f.total>f.aux{s.snapshot.store(f.tick,Ordering::Release);}
        f.accepted.store(end,Ordering::Release);
    }
}
impl Out{
    fn tracked(mut self,receipt:Receipt)->Self{self.receipt=Some(receipt);self}
    fn accepted(&self){
        if let Some(r)=&self.receipt{r.accept(0,self.segment_count());}
    }
}

// Mirrors rel, state_counted/state_selected and the single TICK_END frame.
// Only the already-open segment and the last segment can be partly full.
#[derive(Clone,Copy)]
struct Size{segments:usize,room:usize}
impl Size{
    const BODY:usize=DGRAM_MAX-DATA_HDR;
    fn new()->Self{Self{segments:1,room:Self::BODY}}
    fn reliable(&mut self,n:usize){
        let len=REL_HDR+n;
        if self.room<len{self.segments+=1;self.room=Self::BODY;}
        self.room-=len;
    }
    fn finish(mut self,count:usize,tail:usize)->usize{
        let first=count.min(self.room.saturating_sub(9)/13);
        if first>0{self.room-=9+13*first;}
        if count>first{
            let rows=(Self::BODY-9)/13;
            let extra=(count-first).div_ceil(rows);
            self.segments+=extra;
            self.room=Self::BODY-9-13*(count-first-(extra-1)*rows);
        }
        self.segments+usize::from(tail>self.room)
    }
}


fn flight(s:&Arc<Session>,tick:u32,aux:usize,total:usize,sequences:SequenceIndex)->Receipt{
    funded_flight(s,tick,aux,total,sequences,Lease::default())
}
fn funded_flight(s:&Arc<Session>,tick:u32,aux:usize,total:usize,sequences:SequenceIndex,storage:Lease)->Receipt{
    Receipt::Group(Arc::new(Flight{session:s.clone(),tick,aux,total,sequences,_storage:storage,
        accepted:std::sync::atomic::AtomicUsize::new(0)}),0)
}

// One continuation per session, never a second copy of its payload.
// The flight holds the storage lease until the last descriptor retires.
#[cfg(target_os="linux")]
struct Train{addr:SendAddress,bytes:Arc<Vec<u8>>,receipt:Receipt,next:usize}
#[cfg(target_os="linux")]
impl Train{
    fn take(&mut self,sock:usize,limit:usize)->Out{
        let start=self.next;
        let end=(start+limit*DGRAM_MAX).min(self.bytes.len());
        self.next=end;
        Out::new(sock,self.addr,PacketBuf::Shared{bytes:self.bytes.clone(),range:start..end},
            (end-start).div_ceil(DGRAM_MAX)).tracked(self.receipt.offset(start/DGRAM_MAX))
    }
}
#[cfg(target_os="linux")]
#[derive(Default)]
struct Continuations{trains:Vec<Train>,visits:usize,bytes:usize}
#[cfg(target_os="linux")]
impl Continuations{
    fn round(&mut self,sock:usize,limit:usize,mut emit:impl FnMut(Out)){
        self.trains.retain_mut(|t|{
            emit(t.take(sock,limit));
            t.next<t.bytes.len()
        });
    }
}

// A fresh contiguous snapshot can be sliced into GSO descriptors. Each
// independent auxiliary DATA is a distinct descriptor with nseg=1.
struct Prepared{
    aux:Vec<Vec<u8>>,snapshot:Vec<u8>,segments:usize,
    sequences:SequenceIndex,
}
impl Prepared{
    #[cfg(test)]
    fn build(st:Option<&SessState>,skip:usize,hdr:(u32,u32,u32,u32),stamp:u32,
             overflow:bool,snapshot_fits:bool,write:impl FnOnce(&mut Packer))->Self{
        Self::encode(st,skip,hdr,stamp,overflow,snapshot_fits,0,write)
    }
    fn encode(st:Option<&SessState>,skip:usize,hdr:(u32,u32,u32,u32),stamp:u32,
             overflow:bool,snapshot_fits:bool,segments:usize,write:impl FnOnce(&mut Packer))->Self{
        let (id,ack,tick,mut next)=hdr;
        // The caller has already funded exactly this many datagrams.
        // A cache miss uses the original allocation and admission rules.
        let snapshot_buffer=||{
            if !snapshot_fits{return Vec::new()}
            let cfg=tuning();
            if cfg.inline_local_pool&&cfg.size_classes&&(1..=cfg.reliable_gso).contains(&segments)&&async_senders()==0{
                if let Some(buf)=TX.with(|tx|tx.borrow_mut().sizes.take_wire(segments)){return buf}
            }
            Vec::with_capacity(segments*DGRAM_MAX)
        };
        let mut pk=Packer::new(if overflow{Vec::with_capacity(DGRAM_MAX)}else{snapshot_buffer()},
            (id,ack,if overflow{stamp}else{tick},next));
        let mut aux=Vec::new();
        let mut sequences=SequenceIndex::default();
        if let Some(st)=st{
            for (seq,sent,body) in st.out.iter().skip(skip){
                if rel_quiet(sent,tick){continue}
                let b=body.bytes();
                if overflow&&pk.room()<REL_HDR+b.len(){
                    aux.push(pk.finish().0);
                    pk=Packer::new(Vec::with_capacity(DGRAM_MAX),(id,ack,stamp,next));
                }
                pk.rel(seq,b);
                sequences.push((aux.len()+pk.segs-1,seq));
                if seq==next{next+=1;}
                pk.header[13..17].copy_from_slice(&next.to_le_bytes());
                pk.buf[pk.start+13..pk.start+17].copy_from_slice(&next.to_le_bytes());
            }
        }
        if overflow{
            if pk.n!=0{aux.push(pk.finish().0);}
            pk=Packer::new(snapshot_buffer(),(id,ack,tick,next));
        }
        let (snapshot,segments)=if snapshot_fits{write(&mut pk);pk.finish()}else{(Vec::new(),0)};
        Self{aux,snapshot,segments,sequences}
    }
    fn send(self,s:&Arc<Session>,tick:u32,queued:bool,stats:&NetStats,mut storage:Lease)->u64{
        let Self{aux,snapshot,segments,sequences}=self;
        let total=snapshot.len()+aux.iter().map(Vec::len).sum::<usize>();
        let prefix=aux.len();
        let held=128+aux.capacity()*std::mem::size_of::<Vec<u8>>()+prefix*DGRAM_MAX+
            snapshot.capacity()+sequences.allocation();
        debug_assert!(held<=storage.0);
        storage.resize_down(held);
        let addr=s.send_address();
        #[cfg(target_os="linux")]
        if queued{
            let receipt=funded_flight(s,tick,prefix,prefix+segments,sequences,storage);
            for (i,data) in aux.iter().enumerate(){
                port_queue::framed(s.sock,addr,data,1,receipt.offset(i));
            }
            for (j,data) in snapshot.chunks(MAX_SEGS*DGRAM_MAX).enumerate(){
                port_queue::framed(s.sock,addr,data,data.len().div_ceil(DGRAM_MAX),receipt.offset(prefix+j*MAX_SEGS));
            }
            // framed() copied the payload into its bounded writer arena.
            if tuning().inline_local_pool&&tuning().size_classes&&segments<=MAX_SEGS{
                TX.with(|tx|tx.borrow_mut().recycle(snapshot));
            }
            return total as u64
        }
        let _=queued;
        // A single ordinary descriptor can still share the normal batch.
        #[cfg(target_os="linux")]
        let limit=if async_senders()==0{tuning().reliable_gso}else{MAX_SEGS};
        #[cfg(not(target_os="linux"))]
        let limit=MAX_SEGS;
        #[cfg(target_os="linux")]
        if prefix==0&&segments>0&&async_senders()==0{
            INLINE_METER.with(|m|{
                let mut v=m.get();
                v.sizes[usize::from(segments>MAX_SEGS)+usize::from(segments>WIRE_SEGS)]+=1;
                v.deferred+=u64::from(segments>limit&&tuning().ready_group!=0);
                m.set(v);
            });
        }
        if prefix==0&&segments<=limit&&segments!=0{
            TX.with(|tx|{
                let tx=&mut *tx.borrow_mut();
                let receipt=if tuning().inline_local_pool&&async_senders()==0{
                    tx.flights.issue(s,tick,segments,sequences,storage)
                }else{funded_flight(s,tick,0,segments,sequences,storage)};
                let out=Out::new(s.sock,addr,PacketBuf::Own(snapshot),segments).tracked(receipt);
                tx.push(s.sock,out,stats);
            });
            return total as u64
        }
        let receipt=funded_flight(s,tick,prefix,prefix+segments,sequences,storage);
        #[cfg(target_os="linux")]
        if prefix==0&&segments>limit&&tuning().ready_group!=0&&async_senders()==0{
            TX.with(|tx|{
                let tx=&mut *tx.borrow_mut();
                let sock=s.sock;
                if tx.pending.len()<=sock{tx.pending.resize_with(sock+1,Default::default);}
                // Limit live bytes per producer and socket independently
                // of the global lease and the descriptor/byte send budget.
                if tx.pending[sock].bytes+snapshot.capacity()>2<<20{tx.drain_port(sock,stats);}
                let mut train=Train{addr,bytes:Arc::new(snapshot),receipt,next:0};
                let first=train.take(sock,limit);
                tx.pending[sock].bytes+=train.bytes.capacity();
                tx.pending[sock].trains.push(train);
                tx.push(sock,first,stats);
            });
            return total as u64
        }
        // Keep the existing per-socket FIFO even with legacy senders.
        // Flush both sides of each fence. A short batch cannot make the
        // next batch ready until its entire suffix has been resolved.
        TX.with(|tx|{
            let tx=&mut *tx.borrow_mut();
            tx.flush_one(s.sock,stats);
            for (i,data) in aux.into_iter().enumerate(){
                tx.push(s.sock,Out::new(s.sock,addr,PacketBuf::Own(data),1)
                    .tracked(receipt.offset(i)),stats);
                if (i+1)%MAX_SEGS==0{tx.flush_one(s.sock,stats);}
            }
            tx.flush_one(s.sock,stats);
            let bytes=Arc::new(snapshot);
            for start in (0..bytes.len()).step_by(limit*DGRAM_MAX){
                let end=(start+limit*DGRAM_MAX).min(bytes.len());
                let buf=PacketBuf::Shared{bytes:bytes.clone(),range:start..end};
                tx.push(s.sock,Out::new(s.sock,addr,buf,(end-start).div_ceil(DGRAM_MAX))
                    .tracked(receipt.offset(prefix+start/DGRAM_MAX)),stats);
                tx.flush_one(s.sock,stats);
            }
        });
        total as u64
    }
}

// Static per-producer storage fits inside the worker reserve. Synchronous
// nonblocking sends release this buffer before the next datagram reuses it.
// No queued descriptor or async sender ever owns a borrowed slice.
thread_local!{
    static EMERGENCY:RefCell<[u8;DGRAM_MAX]>=const{RefCell::new([0;DGRAM_MAX])};
}
fn stream_header(buf:&mut [u8],hdr:(u32,u32,u32,u32),index:usize,count:usize,nrel:usize){
    buf[0]=K_DATA;
    for (dst,v) in buf[1..17].chunks_exact_mut(4).zip([hdr.0,hdr.1,hdr.2,hdr.3]){
        dst.copy_from_slice(&v.to_le_bytes());
    }
    buf[17]=index as u8;buf[18]=count as u8;
    set_nrel(buf,19,nrel as u16);
}

impl RelQueue{
    fn at_index(&self,i:usize)->(u32,u32,&Body){
        #[cfg(feature="udp-queue-soa")]
        {let m=&self.meta[i];(m.seq,m.sent_tick,&self.bodies[i])}
        #[cfg(not(feature="udp-queue-soa"))]
        {let m=&self.entries[i];(m.seq,m.sent_tick,&m.body)}
    }
}
fn stream_prefix(st:&mut SessState,mailbox:&ReliableMailbox,tick:u32,hdr:(u32,u32,u32,u32),buf:&mut [u8;DGRAM_MAX],
                 mut send:impl FnMut(&[u8])->bool)->bool{
    st.resend.wait=0;
    let mut index=0;
    // A frame has a length and opcode in addition to its reliable header.
    let mut seqs=[0u32;Size::BODY/(REL_HDR+3)];
    while index<st.out.len(){
        let mut used=DATA_HDR;
        let mut count=0;
        let mut next=st.submitted_next;
        while index<st.out.len()&&count<seqs.len(){
            let (seq,sent,body)=st.out.at_index(index);
            if rel_quiet(sent,tick){index+=1;continue}
            let bytes=body.bytes();
            if used+REL_HDR+bytes.len()>DGRAM_MAX{break}
            buf[used..used+4].copy_from_slice(&seq.to_le_bytes());
            buf[used+4..used+6].copy_from_slice(&(bytes.len() as u16).to_le_bytes());
            used+=REL_HDR;
            buf[used..used+bytes.len()].copy_from_slice(bytes);
            used+=bytes.len();
            seqs[count]=seq;count+=1;index+=1;
            if seq==next{next+=1;}
        }
        if count==0{break}
        if tick==hdr.2{return false}
        stream_header(buf,(hdr.0,hdr.1,hdr.2,next),0,1,count);
        if !send(&buf[..used]){return false}
        for &seq in &seqs[..count]{if st.accepted(seq,tick){mailbox.accepted_retry(seq);}}
    }
    st.submitted_next==st.next_seq
}

fn stream_state(buf:&mut [u8;DGRAM_MAX],hdr:(u32,u32,u32,u32),records:&[[u8;13]],
    runs:&[std::ops::Range<usize>],selection:Option<&[crate::view::StateSelection]>,
    count:usize,tail:&[u8],mut send:impl FnMut(&[u8])->bool)->bool{
    let segments=Size::new().finish(count,tail.len());
    if segments>255||tail.len()>Size::BODY{return false}
    let mut segment=0;
    let mut rows=0;
    let mut remaining=count;
    let mut ready=true;
    let mut append=|run:std::ops::Range<usize>|{
        if !ready{return}
        for record in &records[run]{
            if remaining==0{ready=false;return}
            if rows==0{
                let n=remaining.min(STATE_RECORDS_PER_DGRAM);
                let frame=&mut buf[DATA_HDR..DATA_HDR+9];
                frame[..2].copy_from_slice(&((7+n*13) as u16).to_le_bytes());
                frame[2]=tide::proto::S_STATE;
                frame[3..7].copy_from_slice(&hdr.2.to_le_bytes());
                frame[7..9].copy_from_slice(&(n as u16).to_le_bytes());
            }
            let start=DATA_HDR+9+13*rows;
            buf[start..start+13].copy_from_slice(record);
            rows+=1;remaining-=1;
            if rows==STATE_RECORDS_PER_DGRAM&&remaining>0{
                stream_header(buf,hdr,segment,segments,0);
                if !send(&buf[..start+13]){ready=false;return}
                rows=0;segment+=1;
            }
        }
    };
    if let Some(items)=selection{crate::view::StateSelection::for_each_run(items,&mut append);}
    else{for run in runs{append(run.clone());}}
    if !ready||remaining!=0{return false}
    let mut used=DATA_HDR+if rows==0{0}else{9+13*rows};
    if used+tail.len()>DGRAM_MAX{
        stream_header(buf,hdr,segment,segments,0);
        if !send(&buf[..used]){return false}
        used=DATA_HDR;segment+=1;
    }
    if segment+1!=segments{return false}
    stream_header(buf,hdr,segment,segments,0);
    buf[used..used+tail.len()].copy_from_slice(tail);
    send(&buf[..used+tail.len()])
}

fn stream_pressure(s:&Arc<Session>,st:Option<std::sync::MutexGuard<'_,SessState>>,
    tick:u32,hdr:(u32,u32,u32,u32),stats:&NetStats,traffic:&mut WireCost,
    records:&[[u8;13]],runs:&[std::ops::Range<usize>],selection:Option<&[crate::view::StateSelection]>,
    count:usize,tail:&[u8],allow_state:bool)->u64{
    // A held update may have no snapshot plan at all. Recompute the
    // independent reliable layout since it differs from a combined batch.
    let mut prefix=Size::new();
    let mut due=0usize;
    if let Some(state)=st.as_ref(){
        for (_,last,body) in state.out.iter(){
            if !rel_quiet(last,tick){
                let n=body.bytes().len();
                prefix.reliable(n);due+=1;
                if !allow_state{
                    traffic.frames+=REL_HDR;
                    if last==NEVER{traffic.new+=n;}else{traffic.retry+=n;}
                }
            }
        }
    }
    let snapshots=if allow_state{Size::new().finish(count,tail.len())}else{0};
    traffic.datagrams=if due==0{0}else{prefix.segments};
    traffic.datagrams+=snapshots;
    if allow_state{
        traffic.frames=due*REL_HDR+9*count.div_ceil(STATE_RECORDS_PER_DGRAM);
    }
    let mut sent=0usize;
    let mut attempts=0usize;
    let mut packets=0usize;
    let socket=sockets().get(s.sock);
    let mut send=|data:&[u8]|{
        let Some(sock)=socket else{return false};
        attempts+=1;
        for _ in 0..=4{
            match sock.send_to(data,s.addr){
                Ok(n) if n==data.len()=>{
                    sent+=n;packets+=1;
                    #[cfg(target_os="linux")]
                    port_queue::account_direct(s.sock,n);
                    return true
                }
                Err(e) if matches!(e.kind(),ErrorKind::Interrupted|ErrorKind::WouldBlock)=>continue,
                _=>break,
            }
        }
        stats.tx_drops.fetch_add(1,Ordering::Relaxed);
        false
    };
    let complete=EMERGENCY.with(|slot|{
        let mut buf=slot.borrow_mut();
        let mut next=hdr.3;
        if let Some(mut state)=st{
            let stamp=s.snapshot.load(Ordering::Acquire);
            let drained=stream_prefix(&mut state,&s.mailbox,tick,(hdr.0,hdr.1,stamp,next),&mut buf,&mut send);
            next=state.submitted_next;
            s.mailbox.publish_next(next,true);
            drop(state);
            if !drained{return false}
        }
        allow_state&&stream_state(&mut buf,(hdr.0,hdr.1,tick,next),records,runs,selection,count,tail,&mut send)
    });
    traffic.finish_stream(attempts,packets,complete);
    accepted_packets(packets);
    if complete{
        s.snapshot.store(tick,Ordering::Release);
    }else{
        DEFERRED.fetch_add(1,Ordering::Relaxed);
        if traffic.missing==0{MISSED.fetch_add(1,Ordering::Relaxed);}
        traffic.missing=traffic.missing.max(traffic.logical().saturating_sub(sent)).max(42);

    }
    stats.bytes_out.fetch_add(sent as u64,Ordering::Relaxed);
    sent as u64
}

// Written by the exclusive View owner, reduced once after workers join.
#[derive(Default,Clone,Copy)]
pub(crate) struct WireCost{
    pub(crate) shared_survey:bool,
    pub(crate) cache_attempts:u16,pub(crate) cache_ready:u16,pub(crate) cache_bypass:u16,
    pub(crate) retain:bool,pub(crate) rebase:bool,
    pub(crate) full:bool,pub(crate) bands:u8,pub(crate) near:usize,pub(crate) rows:usize,
    pub(crate) bytes:usize,tail:usize,frames:usize,new:usize,retry:usize,
    streamed:bool,attempted:usize,accepted:usize,missed_snapshot:bool,
    datagrams:usize,skipped:usize,missing:usize,backlog:usize,metadata:usize,allocation:usize,
}
impl WireCost{
    fn finish_stream(&mut self,attempted:usize,accepted:usize,complete:bool){
        debug_assert!(accepted<=attempted&&attempted<=self.datagrams);
        self.streamed=true;
        self.attempted=attempted;
        self.accepted=accepted;
        self.missed_snapshot=!complete;
        self.skipped=self.datagrams.saturating_sub(attempted);
        debug_assert!(self.skipped<=self.datagrams);
    }
    fn logical(&self)->usize{
        self.datagrams*DATA_HDR+self.frames+self.rows*13+self.tail+self.new+self.retry
    }
}
impl RelQueue{
    fn metadata(&self)->usize{
        #[cfg(feature="udp-queue-soa")]
        {self.meta.capacity()*std::mem::size_of::<RelMeta>()+self.bodies.capacity()*std::mem::size_of::<Body>()}
        #[cfg(not(feature="udp-queue-soa"))]
        {self.entries.capacity()*std::mem::size_of::<RelOut>()}
    }
    // Slab backing is reported once in the process ledger.
    fn allocation(&self)->usize{
        self.iter().map(|(_,_,body)|body.private_bytes()).sum()
    }
}
#[derive(Default,Clone,Copy,Debug)]
pub(crate) struct PortDemand{
    pub(crate) pressure_bytes:u64,pub(crate) large:u64,pub(crate) changes:u64,
    viewers:u64,near:u64,far:u64,first:u64,retries:u64,headers:u64,frames:u64,
    planned:u64,stream_attempts:u64,stream_accepted:u64,missed_snapshots:u64,
    padding:u64,packets:u64,unrepresentable:u64,tail:u64,near_floor:u64,
    backlog:u64,metadata:u64,backing:u64,
}
impl PortDemand{
    // Only these counters feed live pressure and the link warning.
    // Expand the rest on sampled ticks, when the complete report is read.
    #[inline]
    pub(crate) fn add_pressure(&mut self,w:&WireCost){
        self.pressure_bytes+=w.bytes as u64;
        self.large+=u64::from(w.datagrams>MAX_SEGS);
        self.changes+=w.new as u64;
        let near=w.near as u64;
        self.viewers+=1;
        self.unrepresentable+=w.missing as u64;
        self.near_floor+=if near==0{42}else{near*13+30*near.div_ceil(105)+21};
    }
    pub(crate) fn add(&mut self,w:&WireCost){
        self.add_pressure(w);
        self.near+=w.near as u64;self.far+=w.rows.saturating_sub(w.near) as u64;
        self.first+=w.new as u64;self.retries+=w.retry as u64;
        debug_assert!(w.skipped<=w.datagrams);
        self.planned+=w.datagrams as u64;
        self.missed_snapshots+=u64::from(w.missed_snapshot);
        let offered=w.datagrams.saturating_sub(w.skipped);
        if w.streamed{
            self.stream_attempts+=w.attempted as u64;
            self.stream_accepted+=w.accepted as u64;
        }
        self.headers+=(offered*DATA_HDR) as u64;self.frames+=w.frames as u64;
        self.padding+=w.bytes.saturating_sub(w.logical().saturating_sub(w.missing)) as u64;
        self.packets+=offered as u64;
        self.tail+=w.tail as u64;
        self.backlog+=w.backlog as u64;self.metadata+=w.metadata as u64;
        self.backing+=w.allocation as u64;
    }
}
pub(crate) fn report_demand(tick:u32,ports:&[PortDemand;16],details:bool)->bool{
    let mut floor=0;let mut affected=0u16;let mut viewers=0;
    for (i,p) in ports.iter().enumerate(){
        if p.viewers!=0{affected|=1<<i;}
        floor+=p.near_floor;viewers+=p.viewers;
    }
    if floor>250_000_000{
        eprintln!("link_insufficient tick={tick} viewers={viewers} active_ports={affected:#06x} near_floor={floor} missing_capacity={}",floor-250_000_000);
    }
    if details{
        let accepted=ACCEPTED_PACKETS.iter().map(|lane|lane.0.load(Ordering::Relaxed)).sum::<u64>();
        eprintln!("demand tick={tick} accepted_total={accepted} phase={} ports={ports:?} reserved={} exhausted={} stalled_ack={} split={} snapshot_unrepresentable={} missed={}",
            tick%4,RESERVED.load(Ordering::Relaxed),EXHAUSTED.load(Ordering::Relaxed),STALLED_ACK.load(Ordering::Relaxed),
            OVERFLOW.load(Ordering::Relaxed),UNREPRESENTABLE.load(Ordering::Relaxed),MISSED.load(Ordering::Relaxed));
    }
    floor>78_125_000||ports.iter().any(|p|p.unrepresentable>0)
}

#[cfg(test)]
mod delivery_tests{
    use super::*;
    #[test]
    fn unsampled_demand_preserves_all_pressure_inputs() {
        let mut light = PortDemand::default();
        let mut full = PortDemand::default();
        for near in [0, 1, 104, 105, 106, 26773] {
            let w = WireCost {near, rows:near+3, missing:usize::from(near==26773),
                bytes:399, frames:9, datagrams:2, ..Default::default()};
            light.add_pressure(&w);
            full.add(&w);
        }
        assert_eq!((light.viewers,light.near_floor,light.unrepresentable),
                   (full.viewers,full.near_floor,full.unrepresentable));
        assert_eq!(light.unrepresentable,1);
        assert_eq!(light.near_floor,42+13*(1+104+105+106+26773)+30*(1+1+1+2+255)+21*5);
        assert_eq!(full.headers,12*DATA_HDR as u64);
    }
    use tide::proto::{begin,end,Put,S_INFO,S_LEAVE,S_TICK_END};
    #[test]
    fn deferred_and_partial_offer_counts_never_wrap(){
        for (plan,tried,sent,done) in [(0,0,0,false),(122,1,0,false),(122,80,79,false),(122,122,122,true)]{
            let mut cost=WireCost{datagrams:plan,..Default::default()};
            cost.finish_stream(tried,sent,done);
            let mut port=PortDemand::default();
            port.add(&cost);
            assert_eq!((port.planned,port.packets,port.stream_attempts,port.stream_accepted,port.missed_snapshots),
                (plan as u64,tried as u64,tried as u64,sent as u64,u64::from(!done)));
        }
    }
    pub(super) fn session()->Arc<Session>{
        let addr="127.0.0.1:7000".parse().unwrap();
        Arc::new(Session{id:42,addr,sock:0,kill:AtomicBool::new(false),snapshot:AtomicU32::new(0),
            #[cfg(all(target_os="linux",feature="udp-native-address"))]
            native_addr:NativeAddress::new(addr),
            st:Mutex::new(SessState{next_seq:1,submitted_next:1,..Default::default()}),
            mailbox:ReliableMailbox::new(),kill_notice:None})
    }
    fn receiver()->ClientConn{
        let mut rx=ClientConn::new(11);
        let mut c=[0u8;17];c[0]=K_CHALLENGE;c[1..9].copy_from_slice(&11u64.to_le_bytes());
        let mut out=Vec::new();
        rx.on_datagram(&c,&mut out);
        rx.on_datagram(&accept_packet(11,42),&mut out);
        assert!(rx.is_open());rx
    }
    fn add(st:&mut SessState,frames:&[u8]){
        let mut bodies=Vec::new();
        body_chunks(frames,BodyMode::Slab,|b|bodies.push(b));
        let len=bodies.len();
        assert!(st.enqueue(&mut bodies,len,1));
    }
    fn tail(t:u32)->Vec<u8>{
        let mut v=Vec::new();let at=begin(&mut v,S_TICK_END);
        v.u32(t).u32(7).f32(1.).f32(2.).u8(0).u8(0);end(&mut v,at);
        assert_eq!(v.len(),21);v
    }
    #[test]
    fn exact_buffer_and_single_sequence_match_reference_across_gso_boundaries(){
        let rows=vec![[73;13];MAX_SEGS*STATE_RECORDS_PER_DGRAM];
        for count in [0,1,102,103,104,105,106,210,1100,4079,4198]{
            let s=session();
            let mut st=s.st.lock().unwrap();
            let body=[1,0,S_INFO];
            add(&mut st,&body);
            let hdr=(s.id,1,7,1);
            let tail=tail(hdr.2);
            let mut size=Size::new();
            size.reliable(body.len());
            let n=size.finish(count,tail.len());
            let mut expected=Packer::new(Vec::new(),(s.id,1,7,2));
            expected.rel(1,&body);
            expected.state(&rows,&[0..count],hdr.2);
            expected.unrel(&tail);
            let (reference,segments)=expected.finish();
            assert_eq!(segments,n);
            let cached=vec![0xfe;n*DGRAM_MAX];
            let ptr=cached.as_ptr();
            let reuse=tuning().inline_local_pool&&tuning().size_classes&&n<=MAX_SEGS&&async_senders()==0;
            if reuse{TX.with(|tx|tx.borrow_mut().sizes.give_wire(cached));}
            let packet=Prepared::encode(Some(&st),0,hdr,0,false,true,n,|pk|{
                pk.state_counted(&rows,&[0..count],hdr.2,count,true);
                pk.unrel(&tail);
            });
            assert_eq!(packet.snapshot,reference);
            assert_eq!(packet.snapshot.capacity(),n*DGRAM_MAX);
            if reuse{assert_eq!(packet.snapshot.as_ptr(),ptr);}
            assert_eq!(packet.sequences.entries(),&[(0,1)]);
            assert_eq!(packet.sequences.allocation(),0);
            let r=flight(&s,7,0,n,packet.sequences);
            drop(st);
            assert_eq!(s.mailbox.tx.published_next.load(Ordering::Acquire),1);
            r.accept(0,1);
            assert_eq!(s.mailbox.tx.published_next.load(Ordering::Acquire),2);
            if n>1{
                assert_eq!(s.snapshot.load(Ordering::Acquire),0);
                r.accept(1,n-1);
            }
            assert_eq!(s.snapshot.load(Ordering::Acquire),7);
        }
        let mut index=SequenceIndex::default();
        for row in [(0,1),(0,4),(1,7),(41,31)]{index.push(row);}
        assert_eq!(index.entries(),&[(0,1),(0,4),(1,7),(41,31)]);
        assert!(index.allocation()>=std::mem::size_of_val(index.entries()));
    }

    #[test]
    fn inline_flight_reuses_only_empty_storage_and_resets_every_prefix(){
        let mut pool=FlightPool::default();
        let mut previous=None;
        for cut in 0..=3{
            let s=session();
            let weak=Arc::downgrade(&s);
            let mut st=s.st.lock().unwrap();
            for _ in 0..3{add(&mut st,&[1,0,S_INFO]);}
            drop(st);
            let mut seq=SequenceIndex::default();
            for i in 0..3{seq.push((i,i as u32+1));}
            let mut lease=Lease::default();
            assert!(lease.grow(512));
            let receipt=pool.issue(&s,27,3,seq,lease);
            let (f,_)=receipt.flight().unwrap();
            let ptr=f as *const Flight;
            if let Some(p)=previous{assert_eq!(p,ptr);}
            previous=Some(ptr);
            assert!(receipt.ready(0));
            receipt.accept(1,1); // Cannot acknowledge an unaccepted prefix.
            assert!(receipt.ready(0));
            for i in 0..cut{receipt.accept(i,1);}
            assert!(receipt.ready(cut));
            assert_eq!(s.mailbox.tx.published_next.load(Ordering::Acquire),cut as u32+1);
            assert_eq!(s.snapshot.load(Ordering::Acquire),if cut==3{27}else{0});
            drop(s);
            pool.retire(Some(receipt));
            assert!(weak.upgrade().is_none());
            assert_eq!(pool.empty.len(),1);
            assert!(pool.empty[0].is_none());
        }
        let s=session();
        let pending:Vec<_>=(0..2*BATCH).map(|_|pool.issue(&s,28,1,SequenceIndex::Empty,Lease::default())).collect();
        for receipt in pending{receipt.accept(0,1);pool.retire(Some(receipt));}
        assert_eq!(pool.empty.len(),BATCH);
        assert_eq!(Arc::strong_count(&s),1);
        let shared=flight(&s,29,0,2,SequenceIndex::Empty);
        pool.retire(Some(shared.offset(0)));
        shared.accept(0,2);
        assert_eq!(s.snapshot.load(Ordering::Acquire),29);
    }

    #[test]
    fn combined_boundaries_selection_and_counted_paths_agree(){
        let rows=vec![[3;13];26774];
        for (n,expected) in [(253*105,254),(254*105,255),(26773,255),(26774,256)]{
            assert_eq!(Size::new().finish(n,21),expected);
            let items:Vec<_>=(0..n).step_by(64).map(|base|{
                let end=(base+64).min(n);
                crate::view::StateSelection{base,end,bits:u64::MAX>>(64-(end-base))}
            }).collect();
            let build=|direct|Prepared::build(None,0,(42,1,2,1),1,expected>255,expected<=255,|pk|{
                if direct{pk.state_selected(&rows,&items,2,n);}
                else{pk.state_counted(&rows,&[0..n],2,n,true);}
                pk.unrel(&tail(2));
            });
            let a=build(false);let b=build(true);
            assert_eq!(a.snapshot,b.snapshot);
            assert_eq!(a.segments,if expected>255{0}else{expected});
        }
    }
    #[test]
    fn all_entry_and_departure_bursts_reorder_and_drain(){
        for (n,len,combined,aux,snap,pending,gone) in [
            (14000,16,393,260,134,392423,307),
            (21999,8,482,272,210,440646,346),
            (21999,16,617,408,210,616638,482)]{
            let mut info=Vec::new();
            let name="a".repeat(len);
            for i in 0..n{
                let at=begin(&mut info,S_INFO);info.u32(i as u32+1).str(&name);end(&mut info,at);
            }
            let mut leave=Vec::new();
            for first in (0..n).step_by(300){
                let size=(n-first).min(300);
                let at=begin(&mut leave,S_LEAVE);leave.u32(2).u16(size as u16);
                for i in first..first+size{leave.u32(i as u32+1);}
                end(&mut leave,at);
            }
            for departed in [false,true]{
                let s=session();let mut st=s.st.lock().unwrap();
                add(&mut st,&info);
                let count=if departed{add(&mut st,&leave);0}else{n};
                assert_eq!(st.out_bytes,if departed{pending}else{n*(len+8)});
                assert_eq!(st.burst.reserved,st.out_bytes.saturating_sub(MAX_BACKLOG));
                let mut size=Size::new();
                for (_,_,b) in st.out.iter(){size.reliable(b.bytes().len());}
                assert_eq!(size.finish(count,21),if departed{gone}else{combined});
                let rows=vec![[7;13];count];
                let mut expected=info.clone();if departed{expected.extend_from_slice(&leave);}
                let plan=Prepared::build(Some(&st),0,(42,1,3,1),0,true,true,|pk|{
                    pk.state_counted(&rows,&[0..count],3,count,true);pk.unrel(&tail(3));
                });
                assert_eq!(plan.aux.len(),if departed{gone}else{aux});
                assert_eq!(plan.segments,if departed{1}else{snap});
                let mut rx=receiver();let mut stream=Vec::new();
                for packet in plan.aux.iter().rev(){
                    let d=parse_data(packet).unwrap();
                    assert_eq!((d.tick,d.seg,d.nseg,d.unrel.len()),(0,0,1,0));
                    assert_eq!(d.rel_next,d.rel.last().unwrap().0+1);
                    assert!(rx.on_datagram(packet,&mut stream));
                }
                rx.on_datagram(&plan.aux[0],&mut stream);
                assert!(rx.dup_rel>0);assert_eq!(stream,expected);
                for packet in plan.snapshot.chunks(DGRAM_MAX).rev(){
                    let d=parse_data(packet).unwrap();assert!(d.rel.is_empty());
                    assert_eq!(d.nseg as usize,plan.segments);
                    rx.on_datagram(packet,&mut stream);
                }
                for packet in plan.snapshot.chunks(DGRAM_MAX){expected.extend_from_slice(parse_data(packet).unwrap().unrel);}
                assert_eq!(stream,expected);assert!(stream.ends_with(&tail(3)));
                let len=plan.aux.len();let total=len+plan.segments;
                let r=flight(&s,3,len,total,plan.sequences);
                st.acknowledge_mode(u32::MAX,true);assert!(!st.out.is_empty());drop(st);
                r.accept(0,1);
                s.mailbox.acknowledge_mode(u32::MAX,true,true);
                let mut st=s.st.lock().unwrap();
                assert_eq!(s.mailbox.rx.peer_ack.load(Ordering::Acquire),st.submitted_next);
                st.acknowledge_mode(u32::MAX,true);
                assert!(!st.out.is_empty());assert_eq!(st.out.front_seq(),Some(st.submitted_next));
                assert!(st.out.iter().all(|(_,t,_)|t==NEVER));
                assert!(!r.ready(len));drop(st);
                r.accept(1,len-1);assert!(r.ready(len));
                assert_eq!(s.snapshot.load(Ordering::Relaxed),0);
                r.accept(len,plan.segments);assert_eq!(s.snapshot.load(Ordering::Relaxed),3);
                let mut st=s.st.lock().unwrap();st.acknowledge_mode(u32::MAX,false);
                assert_eq!((st.out_bytes,st.burst.reserved,st.burst.visible),(0,0,0));
            }
        }
    }
    #[test]
    fn delayed_snapshot_loss_and_reliable_hole_recover_independently(){
        let mut rx=receiver();let mut out=Vec::new();
        let packet=|tick,seg,nseg,seq| {
            let mut bytes=Vec::new();
            let at=put_data_header(&mut bytes,42,1,tick,seq+1,seg,nseg);
            if seq>0{put_rel(&mut bytes,seq,&[1,0,S_INFO]);set_nrel(&mut bytes,at,1);}
            else{bytes.extend(tail(tick));}
            bytes
        };
        rx.on_datagram(&packet(0,0,1,1),&mut out);
        // The earlier snapshot is missing its first part. A reliable-only
        // packet can occupy that slot without claiming the current tick.
        rx.on_datagram(&packet(1,1,3,0),&mut out);
        rx.on_datagram(&packet(1,0,1,3),&mut out);
        rx.on_datagram(&packet(2,0,1,0),&mut out);
        assert_eq!(rx.partial_ticks,1);assert!(out.ends_with(&tail(2)));
        let before=out.len();
        rx.on_datagram(&packet(1,0,1,2),&mut out);
        rx.on_datagram(&packet(1,0,1,3),&mut out);
        assert_eq!(&out[before..],&[1,0,S_INFO,1,0,S_INFO]);
        assert_eq!(rx.dup_rel,1);
    }
    #[test]
    fn failed_suffix_is_due_immediately_and_cannot_touch_reused_slot(){
        let old=session();let new=session();
        let mut st=old.st.lock().unwrap();
        let mut frames=Vec::new();
        for i in 0..4{
            let at=begin(&mut frames,S_INFO);
            frames.u32(i);frames.extend_from_slice(&[1;1000]);end(&mut frames,at);
        }
        add(&mut st,&frames);
        let build=|st:&SessState,tick|Prepared::build(Some(st),0,(42,1,tick,st.submitted_next),0,
            false,true,|pk|pk.unrel(&tail(tick)));
        let a=build(&st,8);
        assert_eq!(a.segments,4);
        for (i,d) in a.snapshot.chunks(DGRAM_MAX).enumerate(){
            assert_eq!(parse_data(d).unwrap().rel_next,i as u32+2);
        }
        drop(st);
        let accepted=flight(&old,8,0,a.segments,a.sequences);
        accepted.accept(0,2);
        let mut st=old.st.lock().unwrap();
        st.acknowledge_mode(999,true);
        assert_eq!(st.out.front_seq(),Some(3));
        let b=build(&st,9);assert_eq!(b.sequences.entries(),&[(0,3),(1,4)]);
        assert_eq!(old.snapshot.load(Ordering::Relaxed),0);
        drop(st);
        assert_eq!(new.st.lock().unwrap().submitted_next,1);
        assert_eq!(new.snapshot.load(Ordering::Relaxed),0);
    }
    #[test]
    fn no_credit_for_gameplay_and_no_keepalive_without_ack(){
        let mut b=Burst::default();
        assert!(!b.reserve(MAX_BACKLOG+1,0,0,1));
        assert!(!b.reserve(HARD_LIMIT+1,HARD_LIMIT,0,1));
        assert!(b.reserve(MAX_BACKLOG+10,10,u32::MAX-50,1));
        assert!(b.check(u32::MAX-50,1,2));
        assert!(b.check(48,1,2));assert!(!b.check(49,1,2));
        assert!(b.check(49,2,3));assert!(!b.check(149,2,3));
        for tick in 150..=500{assert!(b.check(tick,11,11));}
        assert!(b.check(501,11,12));assert!(b.check(600,11,12));
        assert!(!b.check(601,11,12));
        b.release(MAX_BACKLOG);assert_eq!(b.reserved,0);
    }
}
