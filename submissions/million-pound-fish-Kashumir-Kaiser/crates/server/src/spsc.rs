//! Bounded single-producer/single-consumer queues. No shared producer
//! cursor, no per-message node allocation. Exactly one endpoint of each
//! kind exists; operations that advance a cursor require &mut self.
use std::cell::UnsafeCell;
use std::mem::MaybeUninit;
use std::sync::{Arc,atomic::{AtomicBool,AtomicUsize,Ordering}};

#[repr(align(128))]
struct Cursor(AtomicUsize);

struct Shared<T> {
    read:Cursor,
    written:Cursor,
    completed:Cursor,
    closed:AtomicBool,
    mask:usize,
    slots:Box<[UnsafeCell<MaybeUninit<T>>]>,
}
// SAFETY: only the unique Producer writes slots, only the unique Consumer
// reads them. The producer acquires read before reusing a slot; consumer
// acquires written before reading. Cursor releases publish prior access.
// No references into slot storage are returned. T crosses threads by move.
unsafe impl<T:Send> Sync for Shared<T> {}
impl<T> Drop for Shared<T> {
    fn drop(&mut self) {
        let mut r=*self.read.0.get_mut();
        let w=*self.written.0.get_mut();
        while r!=w {
            // Last Arc: neither endpoint can access the remaining slots.
            unsafe {self.slots[r&self.mask].get_mut().assume_init_drop();}
            r=r.wrapping_add(1);
        }
    }
}

// Optional endpoint-local cursors. A cached peer cursor is an acquired
// frontier, never a speculative value. It may underestimate available
// space/work, so refresh it before reporting Full/Empty.
pub struct Producer<T> {
    shared:Arc<Shared<T>>,cached:bool,next:usize,peer_read:usize,
}
pub struct Consumer<T> {
    shared:Arc<Shared<T>>,cached:bool,next:usize,peer_written:usize,
}
// Reverse allocation caches expose no progress handle. Completion
// stores are useful only to the forward delivery barrier.
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
pub(crate) enum CacheSync{Tracked,Untracked,Burst}
pub(crate) struct CacheConsumer<T>{inner:Consumer<T>}
// A progress handle has no slot access.
pub struct Progress<T> { shared:Arc<Shared<T>> }
pub enum PushError<T> { Full(T), Closed(T) }

#[cfg(test)]
pub fn channel<T:Send>(capacity:usize)->(Producer<T>,Consumer<T>,Progress<T>) {
    channel_mode(capacity,false)
}
pub fn channel_mode<T:Send>(capacity:usize,cached:bool)->(Producer<T>,Consumer<T>,Progress<T>) {
    assert!(capacity.is_power_of_two()&&(2..=1024).contains(&capacity));
    let shared=Arc::new(Shared{
        read:Cursor(AtomicUsize::new(0)),written:Cursor(AtomicUsize::new(0)),
        completed:Cursor(AtomicUsize::new(0)),closed:AtomicBool::new(false),
        mask:capacity-1,slots:(0..capacity).map(|_|UnsafeCell::new(MaybeUninit::uninit())).collect(),
    });
    (Producer{shared:shared.clone(),cached,next:0,peer_read:0},
     Consumer{shared:shared.clone(),cached,next:0,peer_written:0},
     Progress{shared})
}
pub(crate) fn cache_channel<T:Send>(capacity:usize,cached:bool)->(Producer<T>,CacheConsumer<T>){
    let (producer,consumer,_)=channel_mode(capacity,cached);
    (producer,CacheConsumer{inner:consumer})
}
// Staging never contains more than the configured publication group
// (<=4). The control lazily allocates a VecDeque; the inline build
// stores four Option<T> owners directly, with no unsafe slot access.
#[cfg(not(feature="udp-inline-stage"))]
pub(crate) type Staging<T>=std::collections::VecDeque<T>;

#[cfg(feature="udp-inline-stage")]
pub(crate) struct Staging<T>{
    slots:[Option<T>;4],
    head:u8,
    len:u8,
}
#[cfg(feature="udp-inline-stage")]
impl<T> Default for Staging<T>{
    fn default()->Self{Self::new()}
}
#[cfg(feature="udp-inline-stage")]
impl<T> Staging<T>{
    pub(crate) fn new()->Self{
        Self{slots:std::array::from_fn(|_|None),head:0,len:0}
    }
    #[inline] pub(crate) fn len(&self)->usize{self.len as usize}
    #[inline] pub(crate) fn is_empty(&self)->bool{self.len==0}
    #[inline] pub(crate) fn push_back(&mut self,item:T){
        assert!(self.len<4,"staging publication group overflow");
        let slot=((self.head+self.len)&3) as usize;
        debug_assert!(self.slots[slot].is_none());
        self.slots[slot]=Some(item);self.len+=1;
    }
    #[inline] pub(crate) fn pop_front(&mut self)->Option<T>{
        if self.len==0{return None;}
        let item=self.slots[self.head as usize].take().expect("occupied staging slot");
        self.head=(self.head+1)&3;self.len-=1;
        Some(item)
    }
    #[cfg(test)]
    fn iter(&self)->impl Iterator<Item=&T>{
        (0..self.len).map(|i|self.slots[((self.head+i)&3) as usize].as_ref().unwrap())
    }
}

impl<T> Producer<T> {
    /// Diagnostic only. The single producer prevents write-frontier movement
    /// during this observation. The consumer may have released slots already.
    pub(crate) fn observed_depth(&self) -> usize {
        let written = self.shared.written.0.load(Ordering::Relaxed);
        written.wrapping_sub(self.shared.read.0.load(Ordering::Acquire))
    }

    // Publish a contiguous FIFO prefix of a producer-local staging
    // queue. Closed or full leaves every untransferred owner intact.
    // The only shared write frontier advances after ALL selected slots
    // are initialized. No user callbacks occur between moves/release.
    pub(crate) fn try_push_prefix(&mut self,pending:&mut Staging<T>,limit:usize)->Result<usize,()>{
        let wanted=pending.len().min(limit);
        if wanted==0{return Ok(0);}
        let s=&self.shared;
        if s.closed.load(Ordering::Acquire){return Err(());}
        let w=if self.cached{self.next}else{s.written.0.load(Ordering::Relaxed)};
        let capacity=s.mask+1;
        let r=if self.cached{
            if capacity-w.wrapping_sub(self.peer_read)<wanted{
                self.peer_read=s.read.0.load(Ordering::Acquire);
            }
            self.peer_read
        }else{s.read.0.load(Ordering::Acquire)};
        let count=wanted.min(capacity-w.wrapping_sub(r));
        if count==0{return Ok(0);}
        for i in 0..count{
            // SAFETY: acquired read frontier proves these slots free;
            // unique producer. pop_front succeeds because count<=len.
            let item=pending.pop_front().unwrap();
            unsafe{(*s.slots[w.wrapping_add(i)&s.mask].get()).write(item);}
        }
        let next=w.wrapping_add(count);
        if self.cached{self.next=next;}
        s.written.0.store(next,Ordering::Release);
        Ok(count)
    }

    pub fn try_push(&mut self,item:T)->Result<(),PushError<T>> {
        let s=&self.shared;
        if s.closed.load(Ordering::Acquire){return Err(PushError::Closed(item));}
        let w=if self.cached{self.next}else{s.written.0.load(Ordering::Relaxed)};
        let r=if self.cached{
            if w.wrapping_sub(self.peer_read)>s.mask{
                self.peer_read=s.read.0.load(Ordering::Acquire);
            }
            self.peer_read
        }else{s.read.0.load(Ordering::Acquire)};
        if w.wrapping_sub(r)>s.mask{return Err(PushError::Full(item));}
        // SAFETY: ring not full relative to the last acquired read
        // frontier. The consumer released every reusable slot before
        // that frontier; a stale read frontier only restricts capacity.
        unsafe {(*s.slots[w&s.mask].get()).write(item);}
        let next=w.wrapping_add(1);
        if self.cached{self.next=next;}
        s.written.0.store(next,Ordering::Release);
        Ok(())
    }
}
impl<T> Consumer<T> {
    // Fresh acquire for the arm-and-recheck sleep protocol. The
    // cached frontier is deliberately not used for this predicate.
    pub fn has_work(&self)->bool{
        let s=&self.shared;
        s.read.0.load(Ordering::Relaxed)!=s.written.0.load(Ordering::Acquire)
    }

    #[inline]
    fn take(&mut self)->Option<(T,usize)>{
        let s=&self.shared;
        let r=if self.cached{self.next}else{s.read.0.load(Ordering::Relaxed)};
        let w=if self.cached{
            if r==self.peer_written{
                self.peer_written=s.written.0.load(Ordering::Acquire);
            }
            self.peer_written
        }else{s.written.0.load(Ordering::Acquire)};
        if r==w{return None;}
        // SAFETY: acquired publication covers every slot before w;
        // consumer never advances past that frontier, and is unique.
        let item=unsafe {(*s.slots[r&s.mask].get()).assume_init_read()};
        let next=r.wrapping_add(1);
        if self.cached{self.next=next;}
        s.read.0.store(next,Ordering::Release);
        Some((item,next))
    }
    // Move a bounded prefix before releasing the read cursor. The
    // caller owns every moved slot and runs callbacks after release.
    // A return count of zero performs no cursor stores.
    #[inline]
    fn take_owned_four(&mut self)->([Option<T>;4],usize,usize){
        let shared=&self.shared;
        let r=if self.cached{self.next}else{shared.read.0.load(Ordering::Relaxed)};
        let w=shared.written.0.load(Ordering::Acquire);
        let count=w.wrapping_sub(r).min(4);
        debug_assert!(w.wrapping_sub(r)<=shared.mask+1);
        let mut owners:[Option<T>;4]=std::array::from_fn(|_|None);
        if count==0{return (owners,r,0);}
        for (i,owner) in owners.iter_mut().take(count).enumerate(){
            // SAFETY: the acquired written frontier covers this prefix.
            // Only this consumer accesses it until the read release.
            *owner=Some(unsafe{(*shared.slots[r.wrapping_add(i)&shared.mask].get()).assume_init_read()});
        }
        let next=r.wrapping_add(count);
        if self.cached{self.next=next;self.peer_written=w;}
        shared.read.0.store(next,Ordering::Release);
        (owners,r,count)
    }

    // Forward queues still publish completion after their callbacks,
    // either for every batch or for the whole bounded quantum.
    // Only the grouped sender consumes this whole ownership array.
    // Completion remains private and is published only after the
    // callback has sent/accounted/recycled every member of the prefix.
    pub(crate) fn consume_owned_group(&mut self,process:impl FnOnce([Option<T>;4],usize))->usize{
        let (owners,r,count)=self.take_owned_four();
        if count!=0{
            process(owners,count);
            self.shared.completed.0.store(r.wrapping_add(count),Ordering::Release);
        }
        count
    }

    pub(crate) fn consume_owned_four(&mut self,completion_burst:bool,mut process:impl FnMut(T))->usize{
        let (owners,r,count)=self.take_owned_four();
        for (i,item) in owners.into_iter().flatten().enumerate(){
            process(item);
            if !completion_burst{
                self.shared.completed.0.store(r.wrapping_add(i+1),Ordering::Release);
            }
        }
        if count!=0&&completion_burst{
            self.shared.completed.0.store(r.wrapping_add(count),Ordering::Release);
        }
        count
    }

    pub fn consume(&mut self,process:impl FnOnce(T))->bool{
        let Some((item,next))=self.take()else{return false;};
        // Mark completed only after send/recycle. A panic still leaves
        // the slot correctly consumed and Drop marks the receiver closed.
        process(item);
        self.shared.completed.0.store(next,Ordering::Release);
        true
    }
    // A burst publishes one completion frontier after ALL callbacks
    // return. The read frontier still advances per slot, so producer
    // capacity and object ownership are unchanged. Progress may lag,
    // but it can never claim an unfinished callback has completed.
    pub fn consume_burst(&mut self,limit:usize,mut process:impl FnMut(T))->usize{
        let mut count=0;
        let mut frontier=0;
        while count<limit{
            let Some((item,next))=self.take()else{break;};
            process(item);
            frontier=next;count+=1;
        }
        if count!=0{self.shared.completed.0.store(frontier,Ordering::Release);}
        count
    }
}
impl<T> CacheConsumer<T>{
    pub(crate) fn consume_four(&mut self,mode:CacheSync,mut process:impl FnMut(T))->usize{
        match mode{
            CacheSync::Tracked=>self.inner.consume_burst(4,process),
            CacheSync::Untracked=>{
                let mut count=0;
                while count<4{
                    let Some((item,_))=self.inner.take()else{break;};
                    process(item);count+=1;
                }
                count
            }
            CacheSync::Burst=>{
                let (owners,_,count)=self.inner.take_owned_four();
                // No completion observer on a cache channel. Remaining
                // local owners unwind normally if a callback panics.
                for item in owners.into_iter().flatten(){process(item);}
                count
            }
        }
    }
}

impl<T> Drop for Consumer<T> {
    fn drop(&mut self){self.shared.closed.store(true,Ordering::Release);}
}
impl<T> Progress<T> {
    // Only use this fixed-target barrier after joining all producers.
    // Acquire observes the final published cursor, including wrap.
    pub(crate) fn published(&self)->usize{
        self.shared.written.0.load(Ordering::Acquire)
    }
    pub(crate) fn completed_through(&self,target:usize)->bool{
        // Equality, not an ordered integer comparison: cursor wraps.
        // With publication frozen, completion cannot pass target.
        self.shared.closed.load(Ordering::Acquire)||
            self.shared.completed.0.load(Ordering::Acquire)==target
    }
    pub fn drained(&self)->bool {
        let s=&self.shared;
        s.closed.load(Ordering::Acquire)||
            s.completed.0.load(Ordering::Acquire)==s.written.0.load(Ordering::Acquire)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn grouped_forward_completion_waits_for_entire_callback(){
        for cached in [false,true]{
            let (mut p,mut c,progress)=channel_mode(4,cached);
            for x in 0..4{assert!(p.try_push(x).is_ok());}
            assert_eq!(c.consume_owned_group(|owners,n|{
                assert_eq!(n,4);
                assert_eq!(owners,[Some(0),Some(1),Some(2),Some(3)]);
                assert!(!progress.drained());
                assert!(p.try_push(4).is_ok());
                assert!(!progress.drained());
            }),4);
            assert!(!progress.drained());
            assert_eq!(c.consume_owned_group(|owners,n|{
                assert_eq!(n,1);assert_eq!(owners,[Some(4),None,None,None]);
                assert!(!progress.drained());
            }),1);
            assert!(progress.drained());
            assert_eq!(c.consume_owned_group(|_,_|panic!("empty group")),0);
        }
    }

    #[test]
    fn staging_wrap_partial_move_and_drop_once(){
        use std::sync::atomic::AtomicUsize;
        struct Owner(usize,Arc<AtomicUsize>);
        impl Drop for Owner{
            fn drop(&mut self){self.1.fetch_add(1,Ordering::Relaxed);}
        }
        let drops=Arc::new(AtomicUsize::new(0));
        let mut q=Staging::new();
        let mut inserted=0;
        for _ in 0..65{
            while q.len()<4{q.push_back(Owner(inserted,drops.clone()));inserted+=1;}
            let a=q.pop_front().unwrap();
            let b=q.pop_front().unwrap();
            assert_eq!(a.0+1,b.0);
            assert_eq!(b.0+1,q.iter().next().unwrap().0);
            drop(a);drop(b);
            assert_eq!(q.len(),2);
        }
        let mut recovered=std::mem::take(&mut q);
        assert!(q.is_empty());
        assert_eq!(recovered.len(),2);
        drop(recovered.pop_front());
        assert_eq!(drops.load(Ordering::Relaxed),inserted-1);
        drop(recovered);
        assert_eq!(drops.load(Ordering::Relaxed),inserted);
    }

    #[test]
    fn staged_prefix_publication_preserves_partial_fifo_wrap_and_close(){
        for cached in [false,true]{
            for capacity in [2usize,4,8,32]{
                let (mut p,mut c,progress)=channel_mode(capacity,cached);
                let start=usize::MAX-2;
                p.shared.read.0.store(start,Ordering::Relaxed);
                p.shared.written.0.store(start,Ordering::Relaxed);
                p.shared.completed.0.store(start,Ordering::Relaxed);
                p.next=start;p.peer_read=start;c.next=start;c.peer_written=start;
                let mut pending=Staging::new();
                for x in 0usize..4{pending.push_back(x);}
                assert_eq!(progress.published(),start);
                assert!(progress.drained());
                let count=p.try_push_prefix(&mut pending,4).unwrap();
                assert_eq!(count,capacity.min(4));
                assert_eq!(progress.published(),start.wrapping_add(count));
                assert_eq!(pending.len(),4-count);
                let mut seen=0;
                for _ in 0..count{
                    assert!(c.consume(|x|{assert_eq!(x,seen);seen+=1;}));
                }
                while !pending.is_empty(){
                    let n=p.try_push_prefix(&mut pending,4).unwrap();
                    assert!(n!=0);
                    for _ in 0..n{assert!(c.consume(|x|{assert_eq!(x,seen);seen+=1;}));}
                }
                assert_eq!(seen,4);assert!(progress.drained());
                for x in 0..capacity{assert!(p.try_push(x).is_ok());}
                for x in [8,9,10,11]{pending.push_back(x);}
                assert_eq!(p.try_push_prefix(&mut pending,4),Ok(0));
                assert_eq!(pending.iter().copied().collect::<Vec<_>>(),vec![8,9,10,11]);
                assert!(c.consume(|x|assert_eq!(x,0)));
                assert_eq!(p.try_push_prefix(&mut pending,4),Ok(1));
                assert_eq!(pending.iter().copied().collect::<Vec<_>>(),vec![9,10,11]);
                drop(c);
                assert_eq!(p.try_push_prefix(&mut pending,4),Err(()));
                assert_eq!(std::iter::from_fn(||pending.pop_front()).collect::<Vec<_>>(),vec![9,10,11]);
                assert!(pending.is_empty());
            }
        }
    }

    #[test]
    fn forward_owned_burst_reclaims_slots_but_not_completion_early(){
        for cached in [false,true]{
            for completion_burst in [false,true]{
                let (mut p,mut c,progress)=channel_mode(8,cached);
                let start=usize::MAX-2;
                p.shared.read.0.store(start,Ordering::Relaxed);
                p.shared.written.0.store(start,Ordering::Relaxed);
                p.shared.completed.0.store(start,Ordering::Relaxed);
                p.next=start;p.peer_read=start;c.next=start;c.peer_written=start;
                for seq in 0..8{assert!(p.try_push(seq).is_ok());}
                let mut seen=0;
                assert_eq!(c.consume_owned_four(completion_burst,|seq|{
                    assert_eq!(seq,seen);
                    assert_eq!(p.shared.read.0.load(Ordering::Acquire),start.wrapping_add(4));
                    let expected=if completion_burst{start}else{start.wrapping_add(seen)};
                    assert_eq!(p.shared.completed.0.load(Ordering::Acquire),expected);
                    assert!(!progress.drained());
                    assert!(p.try_push(8+seen).is_ok());
                    seen+=1;
                }),4);
                assert_eq!(p.shared.completed.0.load(Ordering::Acquire),start.wrapping_add(4));
                while c.consume_owned_four(completion_burst,|seq|{
                    assert_eq!(seq,seen);assert!(!progress.drained());seen+=1;
                })!=0{}
                assert_eq!(seen,12);assert!(progress.drained());
            }
        }
    }

    #[test]
    fn cache_sync_modes_preserve_fifo_wrap_and_reuse(){
        for cached in [false,true]{
            for mode in [CacheSync::Tracked,CacheSync::Untracked,CacheSync::Burst]{
                let (mut p,mut c)=cache_channel(8,cached);
                let start=usize::MAX-3;
                p.shared.read.0.store(start,Ordering::Relaxed);
                p.shared.written.0.store(start,Ordering::Relaxed);
                p.shared.completed.0.store(start,Ordering::Relaxed);
                p.next=start;p.peer_read=start;c.inner.next=start;c.inner.peer_written=start;
                for round in 0..128usize{
                    let n=round%8+1;
                    for j in 0..n{assert!(p.try_push(round*8+j).is_ok());}
                    let mut seen=0;
                    while c.consume_four(mode,|item|{assert_eq!(item,round*8+seen);seen+=1;})!=0{}
                    assert_eq!(seen,n);
                    assert_eq!(p.shared.read.0.load(Ordering::Acquire),p.shared.written.0.load(Ordering::Acquire));
                    let completed=p.shared.completed.0.load(Ordering::Acquire);
                    if mode==CacheSync::Tracked{
                        assert_eq!(completed,p.shared.written.0.load(Ordering::Acquire));
                    }else{assert_eq!(completed,start);}
                }
                drop(c);assert!(matches!(p.try_push(0),Err(PushError::Closed(0))));
            }
        }
    }

    #[test]
    fn cache_burst_transfers_owners_before_callback_and_unwinds_once(){
        use std::sync::atomic::AtomicUsize;
        struct Mark(Arc<AtomicUsize>);
        impl Drop for Mark{
            fn drop(&mut self){self.0.fetch_add(1,Ordering::Relaxed);}
        }
        let (mut p,mut c)=cache_channel(8,true);
        let drops=Arc::new(AtomicUsize::new(0));
        for _ in 0..8{assert!(p.try_push(Mark(drops.clone())).is_ok());}
        let result=std::panic::catch_unwind(std::panic::AssertUnwindSafe(||{
            c.consume_four(CacheSync::Burst,|item|{
                assert_eq!(p.shared.read.0.load(Ordering::Acquire),4);
                // All four reclaimed slots are already reusable.
                assert!(p.try_push(Mark(drops.clone())).is_ok());
                drop(item);
                panic!("callback failure");
            });
        }));
        assert!(result.is_err());
        assert_eq!(drops.load(Ordering::Relaxed),4);
        drop(c);drop(p);
        assert_eq!(drops.load(Ordering::Relaxed),9);
    }

    #[test]
    fn fixed_drain_target_matches_reference_when_publication_is_frozen(){
        for cached in [false,true]{
            let (mut p,mut c,progress)=channel_mode(8,cached);
            let start=usize::MAX-5;
            p.shared.read.0.store(start,Ordering::Relaxed);
            p.shared.written.0.store(start,Ordering::Relaxed);
            p.shared.completed.0.store(start,Ordering::Relaxed);
            p.next=start;p.peer_read=start;c.next=start;c.peer_written=start;
            for count in [0usize,1,8,3,7,4,2,6]{
                for x in 0..count{assert!(p.try_push(x).is_ok());}
                let target=progress.published();
                assert_eq!(progress.completed_through(target),progress.drained());
                let mut seen=0;
                while c.consume_burst(4,|x|{
                    assert_eq!(x,seen);seen+=1;
                    assert!(!progress.completed_through(target));
                    assert!(!progress.drained());
                })!=0{
                    assert_eq!(progress.completed_through(target),progress.drained());
                }
                assert_eq!(seen,count);assert!(progress.completed_through(target));
            }
            // Preserve the reference's closed-receiver behavior.
            assert!(p.try_push(99).is_ok());
            let target=progress.published();
            assert!(!progress.completed_through(target));
            drop(c);
            assert!(progress.completed_through(target));assert!(progress.drained());
        }
    }

    #[test]
    fn burst_completion_preserves_fifo_and_never_publishes_early(){
        for cached in [false,true]{
            let (mut p,mut c,progress)=channel_mode(8,cached);
            let start=usize::MAX-3;
            p.shared.read.0.store(start,Ordering::Relaxed);
            p.shared.written.0.store(start,Ordering::Relaxed);
            p.shared.completed.0.store(start,Ordering::Relaxed);
            p.next=start;p.peer_read=start;c.next=start;c.peer_written=start;
            assert!(!c.has_work());assert_eq!(c.consume_burst(4,|_|panic!("empty")),0);
            for round in 0..100usize{
                for i in 0..8{assert!(p.try_push(round*8+i).is_ok());}
                assert!(c.has_work());
                assert_eq!(c.consume_burst(0,|_|panic!("zero limit")),0);
                for base in [0,4]{
                    let before=progress.shared.completed.0.load(Ordering::Acquire);
                    let mut seen=0;
                    assert_eq!(c.consume_burst(4,|item|{
                        assert_eq!(item,round*8+base+seen);seen+=1;
                        assert_eq!(progress.shared.completed.0.load(Ordering::Acquire),before);
                        assert!(!progress.drained());
                    }),4);
                    assert_eq!(seen,4);
                    assert_eq!(progress.shared.completed.0.load(Ordering::Acquire),before.wrapping_add(4));
                }
                assert!(!c.has_work());assert!(progress.drained());
            }
            assert!(p.try_push(999).is_ok());
            assert_eq!(c.consume_burst(4,|x|assert_eq!(x,999)),1);
            assert!(progress.drained());
            drop(c);assert!(matches!(p.try_push(42),Err(PushError::Closed(42))));
        }
    }

    #[test]
    fn cached_cursors_preserve_wrap_full_empty_and_completion(){
        for cached in [false,true]{
            for capacity in [2,8,32,128]{
                let (mut p,mut c,progress)=channel_mode(capacity,cached);
                // Start just below usize::MAX to exercise actual cursor
                // wrap as well as physical ring wrap.
                let start=usize::MAX-3;
                let shared=&p.shared;
                shared.read.0.store(start,Ordering::Relaxed);
                shared.written.0.store(start,Ordering::Relaxed);
                shared.completed.0.store(start,Ordering::Relaxed);
                p.next=start;p.peer_read=start;c.next=start;c.peer_written=start;
                assert!(progress.drained());
                for turn in 0..64{
                    for j in 0..capacity{assert!(p.try_push(turn*capacity+j).is_ok());}
                    assert!(matches!(p.try_push(usize::MAX),Err(PushError::Full(usize::MAX))));
                    for j in 0..capacity{
                        assert!(c.consume(|x|{
                            assert_eq!(x,turn*capacity+j);
                            assert!(!progress.drained(),"completion must follow processing");
                        }));
                    }
                    assert!(!c.consume(|_|panic!("unexpected item")));
                    assert!(progress.drained());
                }
                drop(c);
                assert!(matches!(p.try_push(42),Err(PushError::Closed(42))));
            }
        }
    }

    #[test]
    fn cached_cursors_preserve_concurrent_fifo_and_completion(){
        for cached in [false,true]{
            let (mut p,mut c,progress)=channel_mode(8,cached);
            std::thread::scope(|scope|{
                scope.spawn(move||{
                    for seq in 0..20000usize{
                        let mut item=seq;
                        loop{
                            match p.try_push(item){
                                Ok(())=>break,
                                Err(PushError::Full(v))=>{item=v;std::thread::yield_now();}
                                Err(PushError::Closed(_))=>panic!("consumer closed early"),
                            }
                        }
                    }
                });
                for expected in 0..20000usize{
                    while !c.consume(|actual|assert_eq!(actual,expected)){std::thread::yield_now();}
                }
                assert!(progress.drained());
            });
        }
    }

    #[test]
    fn bounded_ring_wraparound_and_completion() {
        let (mut p,mut c,progress)=channel(8);
        for start in (0..800).step_by(8) {
            for x in start..start+8 {assert!(p.try_push(x).is_ok());}
            assert!(matches!(p.try_push(999),Err(PushError::Full(999))));
            assert!(!progress.drained());
            for x in start..start+8 {
                assert!(c.consume(|actual|assert_eq!(actual,x)));
            }
            assert!(!c.consume(|_|panic!("unexpected item")));
            assert!(progress.drained());
        }
        drop(c);
        assert!(matches!(p.try_push(1),Err(PushError::Closed(1))));
    }
}
