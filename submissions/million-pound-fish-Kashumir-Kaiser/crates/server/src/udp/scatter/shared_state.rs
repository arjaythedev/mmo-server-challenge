//! Exact worker-local STATE frame and complete packet-body plan reuse.
//! The client-specific DATA headers and TICK_END are never cached. Cache
//! keys are canonical ordered snapshot row spans, not approximate
//! visibility signatures. Collisions, over-budget and cold paths fall back.
use super::*;

const BLOCK_SLOTS:usize=1024;
const PLAN_SLOTS:usize=128;
const MAX_NEW_BLOCKS:usize=2048;
const MAX_NEW_PLANS:usize=256;
// Per worker and publication. Queued plans own their private blocks.
const MAX_PRIVATE_BLOCKS: usize = 128;
#[derive(Debug)]
struct PartialScatter(bool);
impl Default for PartialScatter {
    fn default() -> Self {
        Self(std::env::var("TIDE_TX_PARTIAL_SCATTER").as_deref() == Ok("1")
            && Mode::configured() == Mode::Scatter)
    }
}

// Storage budget, not a geometric bound: 105 selected rows can come
// from 105 disjoint source spans. Over-budget frames use direct packing.
pub(in crate::udp) const MAX_SPANS:usize=53;
const BODY_CAP:usize=DGRAM_MAX-DATA_HDR;
pub(in crate::udp) const MAX_REPEAT_RUNS:usize=128;
const MEMO_SLOTS:usize=256;
const MAX_RECYCLED_FRAMES:usize=BLOCK_SLOTS;
const MAX_RECYCLED_BODIES:usize=MAX_NEW_PLANS;
const MAX_RECYCLED_BODY_CAPACITY:usize=2*MAX_SEGS;
// Current-tick construction budget plus preexisting persistent plan slots.
const MAX_INLINE_BODIES:usize=MAX_NEW_PLANS+PLAN_SLOTS;

// Fixed bitmap avoids allocation, sorting and duplicate indices. Its
// ascending set-bit iteration preserves the original recycle order.
struct DirtySlots<const WORDS:usize>([u64;WORDS]);
impl<const WORDS:usize> Default for DirtySlots<WORDS>{
    fn default()->Self{Self([0;WORDS])}
}
impl<const WORDS:usize> DirtySlots<WORDS>{
    #[inline]
    fn mark(&mut self,slot:usize){self.0[slot/64]|=1u64<<(slot%64);}
    fn take(&mut self)->DirtyIter<WORDS>{
        DirtyIter{bits:std::mem::replace(&mut self.0,[0;WORDS]),word:0}
    }
    #[cfg(test)]
    fn len(&self)->usize{self.0.iter().map(|w|w.count_ones() as usize).sum()}
    #[cfg(test)]
    fn is_empty(&self)->bool{self.0.iter().all(|&w|w==0)}
}
struct DirtyIter<const WORDS:usize>{bits:[u64;WORDS],word:usize}
impl<const WORDS:usize> Iterator for DirtyIter<WORDS>{
    type Item=usize;
    fn next(&mut self)->Option<usize>{
        while self.word<WORDS{
            let bits=&mut self.bits[self.word];
            if *bits!=0{
                let bit=bits.trailing_zeros() as usize;
                *bits&=*bits-1;
                return Some(self.word*64+bit);
            }
            self.word+=1;
        }
        None
    }
}
struct DirtyMode(bool);
impl Default for DirtyMode{
    fn default()->Self{
        Self(match std::env::var("TIDE_TX_CACHE_DIRTY").as_deref().unwrap_or("off"){
            "off"=>false,"on"=>true,
            v=>panic!("unknown TIDE_TX_CACHE_DIRTY={v}; use off or on"),
        })
    }
}
struct ResolveMode(bool);
impl Default for ResolveMode{
    fn default()->Self{
        Self(match std::env::var("TIDE_TX_RESOLVE_ONCE").as_deref().unwrap_or("off"){
            "off"=>false,"on"=>true,
            v=>panic!("unknown TIDE_TX_RESOLVE_ONCE={v}; use off or on"),
        })
    }
}

// Bound the memo independently of population. Only a fully owned
// scatter body can be admitted, and exact runs are checked on every hit.
struct MemoMode(bool);
impl Default for MemoMode{
    fn default()->Self{
        let on=match std::env::var("TIDE_TX_PLAN_MEMO").as_deref().unwrap_or("off"){
            "off"=>false,"on"=>true,
            v=>panic!("unknown TIDE_TX_PLAN_MEMO={v}; use off or on"),
        };
        Self(on&&Mode::configured()==Mode::Scatter)
    }
}
// Prefer an already owned exact consecutive body over hashing the
// same runs again; retain only empty run vectors across publications.
struct HotReuse(bool);
impl Default for HotReuse{
    fn default()->Self{
        Self(match std::env::var("TIDE_TX_PLAN_HOT_REUSE").as_deref().unwrap_or("off"){
            "off"=>false,"on"=>true,
            v=>panic!("unknown TIDE_TX_PLAN_HOT_REUSE={v}; use off or on"),
        })
    }
}
fn memo_hash(runs:&[Range<usize>],count:usize)->u64{
    let mut h=count as u64;
    for run in runs{
        h=(h^run.start as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15);
        h=(h^run.end as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15);
        h^=h>>31;
    }
    h
}
fn memo_slot(hash:u64)->usize{hash as usize&(MEMO_SLOTS-1)}

#[derive(Clone,Copy,Debug,PartialEq,Eq)]
pub(in crate::udp) enum Mode{Off,Copy,Scatter}
impl Mode{
    pub(in crate::udp) fn configured()->Self{
        match std::env::var("TIDE_TX_SHARED_STATE").as_deref().unwrap_or("off"){
            "off"=>Self::Off,"copy"=>Self::Copy,"scatter"=>Self::Scatter,
            v=>panic!("unknown TIDE_TX_SHARED_STATE={v}; use off, copy or scatter"),
        }
    }
}

#[derive(Clone,Copy,Debug,PartialEq,Eq)]
enum ReuseMode{Off,Repeat,Persistent}
impl Default for ReuseMode{
    fn default()->Self{
        match std::env::var("TIDE_TX_SHARED_REUSE").as_deref().unwrap_or("off"){
            "off"=>Self::Off,"repeat"=>Self::Repeat,"persistent"=>Self::Persistent,
            v=>panic!("unknown TIDE_TX_SHARED_REUSE={v}; use off, repeat or persistent"),
        }
    }
}

#[derive(Clone,Copy,Eq)]
struct BlockKey{
    spans:[(u32,u32);MAX_SPANS],
    used:usize,
    count:usize,
    hash:u64,
}
impl Default for BlockKey {
    fn default() -> Self {
        Self { spans: [(0, 0); MAX_SPANS], used: 0, count: 0, hash: 0 }
    }
}
impl PartialEq for BlockKey {
    #[inline]
    fn eq(&self, other: &Self) -> bool {
        self.hash == other.hash && self.count == other.count && self.used == other.used
            && self.spans[..self.used] == other.spans[..other.used]
    }
}
impl BlockKey{
    #[inline]
    fn push(&mut self,start:usize,len:usize)->Option<()>{
        let a=u32::try_from(start).ok()?;
        let b=u32::try_from(start.checked_add(len)?).ok()?;
        if self.used!=0&&self.spans[self.used-1].1==a{
            self.spans[self.used-1].1=b;
        }else{
            if self.used==MAX_SPANS{return None;}
            self.spans[self.used]=(a,b);self.used+=1;
        }
        self.count+=len;
        Some(())
    }
    #[inline]
    fn finish(&mut self){
        let mut h=self.count as u64;
        for &(a,b) in &self.spans[..self.used]{
            h=(h^((u64::from(a)<<32)|u64::from(b))).wrapping_mul(0x9e37_79b9_7f4a_7c15);
            h^=h>>29;
        }
        self.hash=h;
    }
    #[inline]
    fn slot(&self)->usize{self.hash as usize&(BLOCK_SLOTS-1)}
    fn header(&self,tick:u32)->[u8;STATE_HEADER]{
        let mut h=[0;STATE_HEADER];
        h[..2].copy_from_slice(&((7+RECORD*self.count) as u16).to_le_bytes());
        h[2]=tide::proto::S_STATE;
        h[3..7].copy_from_slice(&tick.to_le_bytes());
        h[7..9].copy_from_slice(&(self.count as u16).to_le_bytes());
        h
    }
    fn parts<'a>(&self,records:&'a [[u8;RECORD]],mut emit:impl FnMut(&'a[u8])){
        for &(a,b) in &self.spans[..self.used]{
            emit(records[a as usize..b as usize].as_flattened());
        }
    }
}

// The 1400-byte GSO segmentation is unchanged: every full body is
// padded with zeroes, while a final segment uses only its frame length.
struct FrameBlock{bytes:[u8;BODY_CAP],len:usize}
impl FrameBlock{
    fn new(key:&BlockKey,records:&[[u8;RECORD]],tick:u32)->Self{
        let mut block=Self{bytes:[0;BODY_CAP],len:STATE_HEADER};
        block.write_payload(key,records,tick);
        block
    }
    fn rewrite(&mut self,key:&BlockKey,records:&[[u8;RECORD]],tick:u32){
        self.write_payload(key,records,tick);
        // A partial final STATE can become a full padded segment when
        // its recipient has a separate TICK_END. Never expose stale bytes.
        self.bytes[self.len..].fill(0);
    }
    fn write_payload(&mut self,key:&BlockKey,records:&[[u8;RECORD]],tick:u32){
        self.len=STATE_HEADER;
        self.bytes[..STATE_HEADER].copy_from_slice(&key.header(tick));
        key.parts(records,|part|{
            let end=self.len+part.len();
            self.bytes[self.len..end].copy_from_slice(part);
            self.len=end;
        });
        debug_assert_eq!(self.len,STATE_HEADER+key.count*RECORD);
    }

    // A cached block's header may refer to a previous tick. Validate
    // ONLY the record bytes, once per exact block key per publication.
    // No collision-prone signature is sufficient for a cache hit.
    fn payload_matches(&self,key:&BlockKey,records:&[[u8;RECORD]])->bool{
        if self.len!=STATE_HEADER+RECORD*key.count{return false;}
        let mut at=STATE_HEADER;
        for &(start, stop) in &key.spans[..key.used] {
            let part = records[start as usize..stop as usize].as_flattened();
            let end = at + part.len();
            if &self.bytes[at..end] != part { return false; }
            at = end;
        }
        at == self.len
    }
}
// Cache storage only: never retain an outstanding sender's allocation
// for mutation. get_mut checks both strong and weak ownership. If a
// queued plan still owns the frame, dropping our Arc leaves it intact.
struct FramePool{
    enabled:bool,
    free:Vec<Arc<FrameBlock>>,
    reused:u64,
    allocated:u64,
}
impl Default for FramePool{
    fn default()->Self{
        let enabled=match std::env::var("TIDE_TX_FRAME_POOL").as_deref().unwrap_or("off"){
            "off"=>false,"on"=>true,
            v=>panic!("unknown TIDE_TX_FRAME_POOL={v}; use off or on"),
        };
        Self{enabled,free:Vec::new(),reused:0,allocated:0}
    }
}
impl FramePool{
    fn recycle(&mut self,mut body:Arc<FrameBlock>){
        if self.enabled&&self.free.len()<MAX_RECYCLED_FRAMES&&Arc::get_mut(&mut body).is_some(){
            self.free.push(body);
        }
    }
    fn make(&mut self,key:&BlockKey,records:&[[u8;RECORD]],tick:u32)->Arc<FrameBlock>{
        if let Some(mut body)=self.free.pop(){
            Arc::get_mut(&mut body).expect("exclusively owned recycled frame").rewrite(key,records,tick);
            self.reused=self.reused.saturating_add(1);
            return body;
        }
        if self.enabled{self.allocated=self.allocated.saturating_add(1);}
        Arc::new(FrameBlock::new(key,records,tick))
    }
}
struct Entry{key:BlockKey,body:Option<Arc<FrameBlock>>,checked:u64}

// Complete packet-body plans are immutable across asynchronous sender
// lifetimes. Multiple plans may point to the same exact frame block.
pub(in crate::udp) struct SharedBody{blocks:Vec<Arc<FrameBlock>>,fresh_headers:bool}
impl SharedBody{
    pub(super) fn fresh_headers(&self)->bool{self.fresh_headers}
    // Only the immutable record bytes, never a cached tick/header or padding.
    pub(super) fn payload(&self,index:usize)->&[u8]{
        let block=&self.blocks[index];&block.bytes[STATE_HEADER..block.len]
    }
    pub(super) fn parts<'a>(&'a self,headers:&'a Plan,tail:&'a[u8],mut emit:impl FnMut(&'a[u8])){
        for i in 0..headers.segs{
            let block=self.blocks.get(i);
            if self.fresh_headers&&block.is_some(){
                // Current combined DATA/STATE header replaces the old
                // cached STATE header without adding another iovec.
                emit(&headers.headers[i][..DATA_HDR+STATE_HEADER]);
            }else{emit(&headers.headers[i][..DATA_HDR]);}
            if let Some(block)=block{
                let start=if self.fresh_headers{STATE_HEADER}else{0};
                let end=if i+1==headers.segs{block.len}
                    else{headers.stride.saturating_sub(DATA_HDR).min(BODY_CAP)};
                emit(&block.bytes[start..end]);
            }
            if i+1==headers.segs{emit(tail);}
        }
    }
}
// A synchronous queue can share one immutable owner per distinct body.
// A token is an index plus allocation identity, not an unsafe pointer.
// Keeping an Arc in the bank prevents allocator address reuse even after
// every direct-map/cache entry referring to that body has been evicted.
pub(in crate::udp) enum BodyRef{
    Owned(Arc<SharedBody>),
    Local{index:usize,identity:usize,fresh_headers:bool},
}
impl BodyRef{
    pub(in crate::udp) fn fresh_headers(&self)->bool{
        match self{
            Self::Owned(body)=>body.fresh_headers(),
            Self::Local{fresh_headers,..}=>*fresh_headers,
        }
    }
    pub(in crate::udp) fn resolve<'a>(&'a self,bank:Option<&'a BodyBank>)->&'a SharedBody{
        match self{
            Self::Owned(body)=>body,
            Self::Local{index,identity,fresh_headers}=>{
                let body=&bank.expect("live inline body bank").owners[*index];
                assert_eq!(Arc::as_ptr(body) as usize,*identity,"inline shared body identity");
                debug_assert_eq!(body.fresh_headers(),*fresh_headers);
                body
            }
        }
    }
}
#[derive(Default)]
pub(in crate::udp) struct BodyBank{
    owners:Vec<Arc<SharedBody>>,
    // Exact allocation identity; a hit is checked against the actual
    // retained owner. Consecutive hits avoid even the directory lookup.
    indices:std::collections::HashMap<usize,usize>,
    last:Option<(usize,usize)>,
}
impl BodyBank{
    fn lookup(&mut self,identity:usize)->Option<usize>{
        if let Some((saved,index))=self.last{
            if saved==identity{return Some(index);}
        }
        let index=*self.indices.get(&identity)?;
        self.last=Some((identity,index));
        Some(index)
    }
    fn token(&self,index:usize,identity:usize)->BodyRef{
        let body=&self.owners[index];
        debug_assert_eq!(Arc::as_ptr(body) as usize,identity);
        BodyRef::Local{index,identity,fresh_headers:body.fresh_headers()}
    }
    fn insert(&mut self,body:Arc<SharedBody>,identity:usize)->BodyRef{
        debug_assert!(self.owners.len()<MAX_INLINE_BODIES);
        let index=self.owners.len();
        self.owners.push(body);
        debug_assert!(!self.indices.contains_key(&identity));
        self.indices.insert(identity,index);
        self.last=Some((identity,index));
        self.token(index,identity)
    }
    fn acquire(&mut self,body:&Arc<SharedBody>)->BodyRef{
        let identity=Arc::as_ptr(body) as usize;
        if let Some(index)=self.lookup(identity){return self.token(index,identity);}
        if self.owners.len()>=MAX_INLINE_BODIES{return BodyRef::Owned(Arc::clone(body));}
        self.insert(Arc::clone(body),identity)
    }
    fn adopt(&mut self,body:Arc<SharedBody>)->BodyRef{
        let identity=Arc::as_ptr(&body) as usize;
        if let Some(index)=self.lookup(identity){return self.token(index,identity);}
        if self.owners.len()>=MAX_INLINE_BODIES{return BodyRef::Owned(body);}
        self.insert(body,identity)
    }
    pub(in crate::udp) fn is_empty(&self)->bool{self.owners.is_empty()}
    #[cfg(test)]
    pub(in crate::udp) fn test_adopt(&mut self,body:Arc<SharedBody>)->BodyRef{self.adopt(body)}
}
// Retain only empty, uniquely owned wrappers and block-vector capacity.
// No plan in this free list may retain a publication or a frame owner.
struct BodyPool{
    enabled:bool,
    free:Vec<Arc<SharedBody>>,
}
impl Default for BodyPool{
    fn default()->Self{
        let enabled=match std::env::var("TIDE_TX_SHARED_BODY_POOL").as_deref().unwrap_or("off"){
            "off"=>false,"on"=>true,
            v=>panic!("unknown TIDE_TX_SHARED_BODY_POOL={v}; use off or on"),
        };
        Self{enabled,free:Vec::new()}
    }
}
impl BodyPool{
    fn take(&mut self,fresh_headers:bool)->Arc<SharedBody>{
        if let Some(mut body)=self.free.pop(){
            let empty=Arc::get_mut(&mut body).expect("exclusive empty shared body");
            debug_assert!(empty.blocks.is_empty());
            empty.fresh_headers=fresh_headers;
            return body;
        }
        Arc::new(SharedBody{blocks:Vec::new(),fresh_headers})
    }
    fn give(&mut self,mut body:Arc<SharedBody>,frames:&mut FramePool){
        if !self.enabled{return;}
        // Strong OR weak outside observers reject mutation. Queued
        // plans remain immutable even when all cache entries are evicted.
        let Some(empty)=Arc::get_mut(&mut body)else{return;};
        for frame in empty.blocks.drain(..){frames.recycle(frame);}
        if self.free.len()<MAX_RECYCLED_BODIES&&empty.blocks.capacity()<=MAX_RECYCLED_BODY_CAPACITY{
            self.free.push(body);
        }
    }
}
struct PlanEntry{hash:u64,body:Arc<SharedBody>}
struct MemoEntry{hash:u64,count:usize,runs:Vec<Range<usize>>,body:Arc<SharedBody>}

#[derive(Default)]
pub(in crate::udp) struct Cache{
    stamp:Option<(u32,usize,usize)>,
    entries:Vec<Option<Entry>>,
    frame_pool:FramePool,
    body_pool:BodyPool,
    plans:Vec<Option<PlanEntry>>,
    keys:Vec<BlockKey>,
    resolve_mode:ResolveMode,
    dirty_mode:DirtyMode,
    dirty_entries:DirtySlots<{BLOCK_SLOTS.div_ceil(64)}>,
    dirty_plans:DirtySlots<{PLAN_SLOTS.div_ceil(64)}>,
    dirty_memo:DirtySlots<{MEMO_SLOTS.div_ceil(64)}>,
    // Indices into this producer's immutable-after-prepare bank.
    // No additional Arc references or raw pointers are retained.
    resolved:Vec<Option<usize>>,
    resolved_hits:usize,
    resolved_hash:Option<u64>,
    new_blocks:usize,
    new_plans:usize,
    partial: PartialScatter,
    private_blocks: usize,
    reuse:ReuseMode,
    epoch:u64,
    last_runs:Vec<Range<usize>>,
    last_count:Option<usize>,
    last_plan:Option<Arc<SharedBody>>,
    memo_mode:MemoMode,
    hot_reuse:HotReuse,
    memo_run_pool:Vec<Vec<Range<usize>>>,
    memo:Vec<Option<MemoEntry>>,
    memo_key:Option<u64>,
    memo_hit:bool,
    #[cfg(test)]
    repeated:usize,
    #[cfg(test)]
    persistent_hits:usize,
}
impl Cache{
    fn release_body(&mut self,body:Arc<SharedBody>){
        self.body_pool.give(body,&mut self.frame_pool);
    }
    fn clear_last_plan(&mut self){
        if let Some(body)=self.last_plan.take(){self.release_body(body);}
    }
    fn clear_repeat(&mut self){
        self.last_count=None;self.last_runs.clear();self.clear_last_plan();
    }
    fn clear_plan_slot(&mut self,index:usize){
        if let Some(entry)=self.plans[index].take(){self.release_body(entry.body);}
    }
    fn clear_memo_slot(&mut self,index:usize){
        if let Some(MemoEntry{mut runs,body,..})=self.memo[index].take(){
            if self.hot_reuse.0&&self.memo_run_pool.len()<MEMO_SLOTS&&
                runs.capacity()<=2*MAX_REPEAT_RUNS{
                runs.clear();
                self.memo_run_pool.push(runs);
            }
            self.release_body(body);
        }
    }
    // Only the producer can mutate this bank. Outstanding plans have
    // their own Arcs, so clearing a tick cannot invalidate queued data.
    pub(in crate::udp) fn end_tick(&mut self){
        if self.stamp.take().is_none(){return;}
        // Release producer-owned complete plans first so unshared frame
        // allocations can become uniquely owned before recycling.
        if self.reuse!=ReuseMode::Persistent{
            if self.dirty_mode.0{
                for slot in self.dirty_plans.take(){self.clear_plan_slot(slot);}
            }else{
                for slot in 0..self.plans.len(){self.clear_plan_slot(slot);}
            }
        }
        self.clear_repeat();
        // Even persistent block reuse must revalidate payloads in the
        // next publication. The whole-plan memo never crosses a stamp.
        if self.dirty_mode.0{
            for slot in self.dirty_memo.take(){self.clear_memo_slot(slot);}
        }else{
            for slot in 0..self.memo.len(){self.clear_memo_slot(slot);}
        }
        self.memo_key=None;self.memo_hit=false;
        if self.reuse!=ReuseMode::Persistent{
            if self.dirty_mode.0{
                // Bitmap iteration preserves ascending slot order.
                for slot in self.dirty_entries.take(){
                    if let Some(body)=self.entries[slot].take().and_then(|e|e.body){self.frame_pool.recycle(body);}
                }
            }else{
                for entry in &mut self.entries{
                    if let Some(body)=entry.take().and_then(|e|e.body){self.frame_pool.recycle(body);}
                }
            }
        }
        self.private_blocks=0;
        self.keys.clear();self.clear_resolved();self.new_blocks=0;self.new_plans=0;
    }
    fn begin(&mut self,tick:u32,records:&[[u8;RECORD]]){
        let stamp=(tick,records.as_ptr() as usize,records.len());
        if self.stamp==Some(stamp){return;}
        self.end_tick();
        self.stamp=Some(stamp);
        if self.reuse==ReuseMode::Persistent{
            self.epoch=self.epoch.checked_add(1).expect("shared payload epoch exhausted");
        }
        self.entries.resize_with(BLOCK_SLOTS,||None);
        self.plans.resize_with(PLAN_SLOTS,||None);
        if self.memo_mode.0{self.memo.resize_with(MEMO_SLOTS,||None);}
    }
    // Split the exact ordered record stream at the reference packet
    // boundaries. Coalesce adjacent pieces, including empty-run gaps.
    // A single excessively fragmented block falls back without encoding.
    fn make_keys(&mut self,records_len:usize,runs:&[Range<usize>],mut count:usize)->Option<()>{
        self.keys.clear();
        let mut spans=runs.iter().filter(|r|!r.is_empty());
        let mut run=spans.next().cloned();
        while count!=0{
            let n=count.min(FIT);
            let mut key=BlockKey::default();
            let mut left=n;
            while left!=0{
                let r=run.as_mut()?;
                if r.end>records_len||r.start>=r.end{return None;}
                let k=left.min(r.len());
                key.push(r.start,k)?;
                r.start+=k;left-=k;
                if std::ops::Range::is_empty(r){run=spans.next().cloned();}
            }
            key.finish();self.keys.push(key);count-=n;
        }
        if run.is_some()||spans.next().is_some(){return None;}
        Some(())
    }
    fn make_keys_selection(&mut self,records_len:usize,
        selection:&[crate::view::StateSelection],mut count:usize)->Option<()>{
        self.keys.clear();
        let keys=&mut self.keys;
        let mut left=count.min(FIT);
        let mut key=BlockKey::default();
        let mut invalid=false;
        crate::view::StateSelection::for_each_run(selection,|mut run|{
            if invalid||run.start>=run.end||run.end>records_len{invalid=true;return;}
            while !run.is_empty(){
                let n=left.min(run.len());
                if n==0||key.push(run.start,n).is_none(){invalid=true;return;}
                run.start+=n;left-=n;count-=n;
                if left==0{
                    key.finish();keys.push(key);key=BlockKey::default();
                    left=count.min(FIT);
                }
            }
        });
        if invalid||count!=0||key.count!=0{return None;}
        Some(())
    }
    #[inline]
    fn find(&self,key:&BlockKey)->Option<&Arc<FrameBlock>>{
        let entry=self.entries[key.slot()].as_ref()?;
        if &entry.key!=key||
            (self.reuse==ReuseMode::Persistent&&entry.checked!=self.epoch){return None;}
        entry.body.as_ref()
    }
    fn clear_resolved(&mut self){
        self.resolved.clear();self.resolved_hits=0;self.resolved_hash=None;
    }
    fn resolve_keys(&mut self)->usize{
        self.clear_resolved();
        let mut hash=self.keys.len() as u64;
        for i in 0..self.keys.len(){
            let key=&self.keys[i];
            let slot=self.find(key).map(|_|key.slot());
            self.resolved.push(slot);
            self.resolved_hits+=usize::from(slot.is_some());
            hash=(hash^key.hash).wrapping_mul(0x9e37_79b9_7f4a_7c15);
            hash^=hash>>31;
        }
        if self.resolved_hits==self.keys.len(){self.resolved_hash=Some(hash);}
        self.resolved_hits
    }
    #[inline]
    fn resolved_ready(&self)->bool{
        self.resolve_mode.0&&self.resolved.len()==self.keys.len()
    }
    #[inline]
    fn find_at(&self,index:usize,key:&BlockKey)->Option<&Arc<FrameBlock>>{
        if !self.resolved_ready(){return self.find(key);}
        let slot=self.resolved[index]?;
        let entry=self.entries[slot].as_ref().expect("resolved entry remains published");
        debug_assert!(&entry.key==key);
        debug_assert!(self.reuse!=ReuseMode::Persistent||entry.checked==self.epoch);
        entry.body.as_ref()
    }
    fn observe(&mut self,key:BlockKey,records:&[[u8;RECORD]],tick:u32){
        let index=key.slot();
        let slot=&mut self.entries[index];
        if self.dirty_mode.0&&self.reuse!=ReuseMode::Persistent&&slot.is_none(){
            self.dirty_entries.mark(index);
        }
        if let Some(entry)=slot.as_mut(){
            if entry.key==key{
                if self.reuse==ReuseMode::Persistent&&entry.checked!=self.epoch{
                    if let Some(body)=&entry.body{
                        if !body.payload_matches(&key,records){
                            // Outstanding plans own the old block; never
                            // rewrite it, even if a new tick uses this key.
                            if let Some(body)=entry.body.take(){self.frame_pool.recycle(body);}
                        }else{
                            #[cfg(test)]
                            {self.persistent_hits+=1;}
                        }
                    }
                    entry.checked=self.epoch;
                }
                // Two-hit admission: do not copy cold one-off blocks
                // merely to populate the cache.
                if entry.body.is_none()&&self.new_blocks<MAX_NEW_BLOCKS{
                    entry.body=Some(self.frame_pool.make(&key,records,tick));
                    self.new_blocks+=1;
                }
                return;
            }
        }
        if let Some(body)=slot.take().and_then(|e|e.body){self.frame_pool.recycle(body);}
        *slot=Some(Entry{key,body:None,checked:self.epoch});
    }
    pub(in crate::udp) fn prepare(&mut self,records:&[[u8;RECORD]],runs:&[Range<usize>],
                                  tick:u32,count:usize)->bool{
        self.begin(tick,records);
        self.memo_hit=false;self.memo_key=None;
        // A complete consecutive body already owns its immutable
        // payload. A successful repeat requires no hash, block-bank
        // read, memo rewrite or additional run allocation.
        if self.hot_reuse.0&&self.memo_mode.0&&self.reuse!=ReuseMode::Off&&
            self.last_count==Some(count)&&self.last_runs.as_slice()==runs&&self.last_plan.is_some(){
            #[cfg(test)]
            {self.repeated+=1;}
            self.memo_hit=true;
            return true;
        }
        if self.memo_mode.0&&runs.len()<=MAX_REPEAT_RUNS{
            let hash=memo_hash(runs,count);
            self.memo_key=Some(hash);
            let hit=self.memo[memo_slot(hash)].as_ref().filter(|entry|
                entry.hash==hash&&entry.count==count&&entry.runs.as_slice()==runs)
                .map(|entry|Arc::clone(&entry.body));
            if let Some(body)=hit{
                // No frame-boundary reconstruction, block hashing or
                // bank lookup. Arc owners survive direct-map eviction.
                self.clear_repeat();
                self.keys.clear();self.clear_resolved();
                self.last_plan=Some(body);
                if self.hot_reuse.0&&self.reuse!=ReuseMode::Off{
                    self.last_runs.extend_from_slice(runs);
                    self.last_count=Some(count);
                }
                self.memo_hit=true;
                return true;
            }
        }
        if self.reuse!=ReuseMode::Off{
            // Adjacent viewers frequently share the complete ordered
            // visibility stream. Reuse only after exact run equality
            // and a successful preparation in this same publication.
            if self.last_count==Some(count)&&self.last_runs.as_slice()==runs{
                #[cfg(test)]
                {self.repeated+=1;}
                return true;
            }
            self.clear_repeat();
        }
        self.clear_last_plan();
        self.clear_resolved();
        if self.make_keys(records.len(),runs,count).is_none(){return false;}
        self.finish_prepare(records,tick,Some(runs),count)
    }
    pub(in crate::udp) fn prepare_selection(&mut self,records:&[[u8;RECORD]],
        selection:&[crate::view::StateSelection],tick:u32,count:usize)->bool{
        self.begin(tick,records);
        self.memo_hit=false;self.memo_key=None;
        self.clear_repeat();self.clear_resolved();
        if self.make_keys_selection(records.len(),selection,count).is_none(){return false;}
        self.finish_prepare(records,tick,None,count)
    }
    fn finish_prepare(&mut self,records:&[[u8;RECORD]],tick:u32,
        repeat_runs:Option<&[Range<usize>]>,count:usize)->bool{
        for i in 0..self.keys.len(){
            let key=self.keys[i];self.observe(key,records,tick);
        }
        // Recheck exact keys after observation: another frame of the
        // same view might have evicted a colliding direct-map slot.
        let hits=if self.resolve_mode.0{self.resolve_keys()}else{self.keys.iter().filter(|k|self.find(k).is_some()).count()};
        let ready=hits!=0&&(!self.partial.0||hits*2>=self.keys.len());
        if ready&&self.reuse!=ReuseMode::Off{
            if let Some(runs)=repeat_runs.filter(|runs|runs.len()<=MAX_REPEAT_RUNS){
                self.last_runs.extend_from_slice(runs);self.last_count=Some(count);
            }
        }
        let missing = self.keys.len() - hits;
        if self.partial.0 && ready && missing > 0
            && missing <= MAX_PRIVATE_BLOCKS - self.private_blocks
            && self.new_plans < MAX_NEW_PLANS
        {
            let mut body=self.body_pool.take(self.reuse==ReuseMode::Persistent);
            let blocks=&mut Arc::get_mut(&mut body).expect("new exclusive shared body").blocks;
            blocks.reserve(self.keys.len());
            for i in 0..self.keys.len(){
                let key=self.keys[i];
                let frame=match self.find_at(i,&key).cloned(){
                    Some(frame)=>frame,
                    None if self.body_pool.enabled=>self.frame_pool.make(&key,records,tick),
                    None=>Arc::new(FrameBlock::new(&key,records,tick)),
                };
                blocks.push(frame);
            }
            self.private_blocks += missing;
            self.new_plans += 1;
            self.last_plan = Some(body);
        }
        ready
    }
    pub(in crate::udp) fn sampled_memo_hit(&self)->bool{self.memo_hit}
    pub(in crate::udp) fn sampled_frame_pool(&self)->(u64,u64,usize){
        (self.frame_pool.reused,self.frame_pool.allocated,self.frame_pool.free.len())
    }
    pub(in crate::udp) fn sampled_blocks(&self) -> (usize,usize,usize) {
        if self.memo_hit{
            let n=self.last_plan.as_ref().expect("memo owns plan").blocks.len();
            return (n,n,self.private_blocks);
        }
        let hits = if self.resolved_ready(){self.resolved_hits}else{self.keys.iter().filter(|k| self.find(k).is_some()).count()};
        (hits, self.keys.len(), self.private_blocks)
    }
    // A complete plan needs no snapshot Arc, no per-client run copy and
    // only one shared ownership increment on a whole-plan hit.
    pub(in crate::udp) fn plan(&mut self)->Option<Arc<SharedBody>>{
        if let Some(body)=&self.last_plan{return Some(Arc::clone(body));}
        let hash=if self.resolved_ready(){
            self.resolved_hash?
        }else{
            let mut hash=self.keys.len() as u64;
            for key in &self.keys{
                self.find(key)?;
                hash=(hash^key.hash).wrapping_mul(0x9e37_79b9_7f4a_7c15);
                hash^=hash>>31;
            }
            hash
        };
        let slot=hash as usize&(PLAN_SLOTS-1);
        if let Some(entry)=&self.plans[slot]{
            if entry.hash==hash&&entry.body.blocks.len()==self.keys.len()&&
                entry.body.blocks.iter().zip(&self.keys).enumerate().all(|(i,(a,k))|
                    self.find_at(i,k).is_some_and(|b|Arc::ptr_eq(a,b))){
                let body=Arc::clone(&entry.body);
                if self.last_count.is_some(){self.last_plan=Some(Arc::clone(&body));}
                return Some(body);
            }
        }
        if self.new_plans>=MAX_NEW_PLANS{return None;}
        let mut body=self.body_pool.take(self.reuse==ReuseMode::Persistent);
        let blocks=&mut Arc::get_mut(&mut body).expect("new exclusive shared body").blocks;
        blocks.reserve(self.keys.len());
        for (i,key) in self.keys.iter().enumerate(){
            blocks.push(Arc::clone(self.find_at(i,key).expect("resident frame")));
        }
        self.new_plans+=1;
        if self.dirty_mode.0&&self.reuse!=ReuseMode::Persistent&&self.plans[slot].is_none(){
            self.dirty_plans.mark(slot);
        }
        if let Some(old)=self.plans[slot].replace(PlanEntry{hash,body:Arc::clone(&body)}){
            self.release_body(old.body);
        }
        if self.last_count.is_some(){self.last_plan=Some(Arc::clone(&body));}
        Some(body)
    }
    // Publish only after the ordinary planner has produced a complete
    // owned body, outside the session lock. A hit already owns it.
    pub(in crate::udp) fn plan_for(&mut self,runs:&[Range<usize>],count:usize)->Option<Arc<SharedBody>>{
        let body=self.plan()?;
        if let Some(hash)=self.memo_key.filter(|_|!self.memo_hit){
            debug_assert_eq!(hash,memo_hash(runs,count));
            debug_assert!(runs.len()<=MAX_REPEAT_RUNS);
            let index=memo_slot(hash);
            let slot=&mut self.memo[index];
            if self.dirty_mode.0&&slot.is_none(){self.dirty_memo.mark(index);}
            let old_body=if let Some(entry)=slot.as_mut(){
                // Reuse the bounded run allocation on a slot replacement.
                entry.hash=hash;entry.count=count;entry.runs.clear();
                entry.runs.extend_from_slice(runs);
                Some(std::mem::replace(&mut entry.body,Arc::clone(&body)))
            }else{
                let mut saved=if self.hot_reuse.0{
                    self.memo_run_pool.pop().unwrap_or_default()
                }else{Vec::new()};
                debug_assert!(saved.is_empty());
                saved.extend_from_slice(runs);
                *slot=Some(MemoEntry{hash,count,runs:saved,body:Arc::clone(&body)});
                None
            };
            if let Some(old)=old_body{self.release_body(old);}
        }
        Some(body)
    }
    // The hot exact-repeat/memo-hit path already owns a complete plan.
    // Avoid plan()'s Arc clone entirely when no memo insertion is due.
    // Misses retain the reference planner and move its returned owner
    // into the bank, rather than incrementing ownership a second time.
    pub(in crate::udp) fn plan_source(&mut self,runs:&[Range<usize>],count:usize,
        bank:Option<&mut BodyBank>)->Option<BodyRef>{
        let Some(bank)=bank else{return self.plan_for(runs,count).map(BodyRef::Owned);};
        if (self.memo_hit||self.memo_key.is_none())&&self.last_plan.is_some(){
            return Some(bank.acquire(self.last_plan.as_ref().unwrap()));
        }
        self.plan_for(runs,count).map(|body|bank.adopt(body))
    }
    pub(in crate::udp) fn plan_source_current(&mut self,
        bank:Option<&mut BodyBank>)->Option<BodyRef>{
        // A partial mask plan has no repeat key or memo entry. Transfer
        // its owner to the outgoing packet instead of cloning it just
        // before the next selection clears the transient slot.
        if self.last_count.is_none() && self.memo_key.is_none() && !self.memo_hit {
            if let Some(body)=self.last_plan.take(){
                return Some(match bank {
                    Some(bank)=>bank.adopt(body),
                    None=>BodyRef::Owned(body),
                });
            }
        }
        let Some(bank)=bank else{return self.plan().map(BodyRef::Owned);};
        if (self.memo_hit||self.memo_key.is_none())&&self.last_plan.is_some(){
            return Some(bank.acquire(self.last_plan.as_ref().unwrap()));
        }
        self.plan().map(|body|bank.adopt(body))
    }
    // Called only after all synchronous queues are drained. An evicted
    // body may now be uniquely owned and eligible for the existing pool.
    // Remaining cache references are released by ordinary end_tick().
    pub(in crate::udp) fn release_inline_bodies(&mut self,bank:&mut BodyBank){
        bank.last=None;bank.indices.clear();
        for body in bank.owners.drain(..){self.release_body(body);}
    }
    // Contiguous A/B backend. A partially shared view copies its cached
    // frames as single spans, and writes uncached frames straight from
    // the authoritative rows. Never materialize a cold frame twice.
    pub(in crate::udp) fn copy_into(&self,mut buf:Vec<u8>,hdr:(u32,u32,u32,u32),layout:Layout,
                                   records:&[[u8;RECORD]],tail:&[u8])->Vec<u8>{
        // A memo hit is only selected by the scatter backend. Keep the
        // contiguous fallback total as well, with fresh per-client headers.
        if self.memo_hit{
            let body=self.last_plan.as_ref().expect("memo owns plan");
            let headers=if body.fresh_headers(){Plan::from_layout(hdr,layout)}else{Plan::data_only(hdr,layout)};
            buf.clear();buf.reserve(layout.total);
            body.parts(&headers,tail,|part|buf.extend_from_slice(part));
            debug_assert_eq!(buf.len(),layout.total);
            return buf;
        }
        let mut header=[0u8;DATA_HDR];
        let (session,ack,tick,rel_next)=hdr;
        header[0]=K_DATA;header[1..5].copy_from_slice(&session.to_le_bytes());
        header[5..9].copy_from_slice(&ack.to_le_bytes());
        header[9..13].copy_from_slice(&tick.to_le_bytes());
        header[13..17].copy_from_slice(&rel_next.to_le_bytes());
        header[NSEG_AT]=layout.segs as u8;
        buf.clear();buf.reserve(layout.total);
        for i in 0..layout.segs{
            header[17]=i as u8;buf.extend_from_slice(&header);
            if let Some(key)=self.keys.get(i){
                if let Some(block)=self.find_at(i,key){
                    let len=if i+1==layout.segs{block.len}
                        else{layout.stride.saturating_sub(DATA_HDR).min(BODY_CAP)};
                    let start=if self.reuse==ReuseMode::Persistent{
                        buf.extend_from_slice(&key.header(tick));STATE_HEADER
                    }else{0};
                    buf.extend_from_slice(&block.bytes[start..len]);
                }else{
                    buf.extend_from_slice(&key.header(tick));
                    key.parts(records,|part|buf.extend_from_slice(part));
                }
            }
            if i+1==layout.segs{buf.extend_from_slice(tail);}
            else{buf.resize((i+1)*layout.stride,0);}
        }
        debug_assert_eq!(buf.len(),layout.total);
        buf
    }
}

// Deterministic byte oracle for the grouped transport tests. Construct
// the same exact frame keys without depending on cache admission/hashes.
#[cfg(test)]
pub(in crate::udp) fn test_body(records:&[[u8;RECORD]],runs:&[Range<usize>],tick:u32,count:usize,
    fresh_headers:bool)->Arc<SharedBody>{
    let mut cache=Cache::default();
    cache.make_keys(records.len(),runs,count).expect("test suffix frame keys");
    Arc::new(SharedBody{blocks:cache.keys.iter().map(|key|Arc::new(FrameBlock::new(key,records,tick))).collect(),
        fresh_headers})
}

#[cfg(test)]
mod tests{
    use super::*;
    use tide::proto::{begin,end,Put,S_TICK_END};
    fn tail(tick:u32,seq:u32)->Vec<u8>{
        let mut b=Vec::new();let at=begin(&mut b,S_TICK_END);
        b.u32(tick).u32(seq).f32(1.).f32(2.).u8(0).u8(0);end(&mut b,at);b
    }
    fn reference(records:&[[u8;RECORD]],runs:&[Range<usize>],hdr:(u32,u32,u32,u32),tail:&[u8])->(Vec<u8>,usize){
        Packer::new(Vec::new(),hdr).finish_tick_mode(records,runs,hdr.2,
            runs.iter().map(|r|r.len()).sum(),tail,false,false,false)
    }
    #[test]
    fn persistent_payloads_keep_fresh_headers_and_old_queued_plans(){
        let mut records:Vec<[u8;RECORD]>=(0..2000usize).map(|i|
            std::array::from_fn(|j|((i*11+j*19)%253) as u8)).collect();
        let runs=[0..2*FIT,3*FIT..4*FIT];
        let count=3*FIT;
        let mut cache=Cache{reuse:ReuseMode::Persistent,..Cache::default()};
        let h=(17,19,42,23);let t=tail(h.2,99);
        let layout=Layout::for_count(count,&t).unwrap();
        assert!(!cache.prepare(&records,&runs,h.2,count));
        assert!(cache.prepare(&records,&runs,h.2,count));
        let first=cache.plan().expect("complete plan");
        let old_want=reference(&records,&runs,h,&t).0;
        let mut old=CompactPlan::default();
        old.fill_shared(h,layout,first.clone(),&t);
        assert_eq!(old.materialize(),old_want);
        assert!(cache.prepare(&records,&runs,h.2,count));
        assert!(Arc::ptr_eq(&cache.plan().unwrap(),&first));
        assert_eq!(cache.repeated,1);

        cache.end_tick();
        let h2=(71,91,43,32);let t2=tail(h2.2,7);
        assert!(cache.prepare(&records,&runs,h2.2,count));
        assert_eq!(cache.new_blocks,0);
        assert_eq!(cache.persistent_hits,3);
        let second=cache.plan().unwrap();
        assert!(Arc::ptr_eq(&first,&second));
        let mut fresh=CompactPlan::default();
        fresh.fill_shared(h2,layout,second,&t2);
        assert_eq!(fresh.materialize(),reference(&records,&runs,h2,&t2).0);
        assert_eq!(cache.copy_into(Vec::new(),h2,layout,&records,&t2),fresh.materialize());

        // Same addresses, count and run keys, different actual bytes.
        // Only the modified block is replaced.
        cache.end_tick();
        records[FIT+1][12]^=0x0f;
        let h3=(3,4,44,5);let t3=tail(h3.2,6);
        assert!(cache.prepare(&records,&runs,h3.2,count));
        assert_eq!(cache.new_blocks,1);
        let third=cache.plan().unwrap();
        assert!(!Arc::ptr_eq(&first,&third));
        assert!(Arc::ptr_eq(&first.blocks[0],&third.blocks[0]));
        assert!(!Arc::ptr_eq(&first.blocks[1],&third.blocks[1]));
        assert!(Arc::ptr_eq(&first.blocks[2],&third.blocks[2]));
        let mut now=CompactPlan::default();
        now.fill_shared(h3,layout,third,&t3);
        assert_eq!(now.materialize(),reference(&records,&runs,h3,&t3).0);
        assert_eq!(old.materialize(),old_want);
        assert_eq!(cache.copy_into(Vec::new(),h3,layout,&records,&t3),now.materialize());
    }
    #[test]
    fn repeat_path_requires_exact_order_and_current_snapshot(){
        let records:Vec<[u8;RECORD]>=(0..2000usize).map(|i|[i as u8;RECORD]).collect();
        let mut cache=Cache{reuse:ReuseMode::Repeat,..Cache::default()};
        let a=[0..2*FIT,3*FIT..4*FIT];
        let b=[3*FIT..4*FIT,0..2*FIT];
        let count=3*FIT;
        assert!(!cache.prepare(&records,&a,1,count));
        assert!(cache.prepare(&records,&a,1,count));
        let first=cache.plan().unwrap();
        assert!(cache.prepare(&records,&a,1,count));
        assert_eq!(cache.repeated,1);
        assert!(Arc::ptr_eq(&first,&cache.plan().unwrap()));
        assert!(cache.prepare(&records,&b,1,count));
        assert_eq!(cache.repeated,1);
        let h=(1,2,1,3);let t=tail(1,4);let layout=Layout::for_count(count,&t).unwrap();
        assert_eq!(cache.copy_into(Vec::new(),h,layout,&records,&t),reference(&records,&b,h,&t).0);
        cache.end_tick();
        assert!(!cache.prepare(&records,&a,2,count));
        assert_eq!(cache.repeated,1);
    }

    #[test]
    fn dirty_slot_bitmap_is_sorted_unique_and_resets(){
        let mut bits=DirtySlots::<16>::default();
        for i in [1023,64,0,63,64,1023,512,65]{bits.mark(i);}
        assert_eq!(bits.len(),6);
        assert_eq!(bits.take().collect::<Vec<_>>(),vec![0,63,64,65,512,1023]);
        assert!(bits.is_empty());
        assert_eq!(bits.take().next(),None);
    }

    #[test]
    fn dirty_cache_cleanup_matches_full_bank_and_retains_no_stale_memo(){
        let rows:Vec<[u8;RECORD]>=(0..12*FIT).map(|i|[i as u8;RECORD]).collect();
        for reuse in [ReuseMode::Off,ReuseMode::Repeat,ReuseMode::Persistent]{
            let mut a=Cache{reuse,dirty_mode:DirtyMode(false),memo_mode:MemoMode(true),
                resolve_mode:ResolveMode(true),partial:PartialScatter(false),..Cache::default()};
            let mut b=Cache{reuse,dirty_mode:DirtyMode(true),memo_mode:MemoMode(true),
                resolve_mode:ResolveMode(true),partial:PartialScatter(false),..Cache::default()};
            for tick in 1..=4{
                let hdr=(1,2,tick,3);let t=tail(tick,4);
                let layout=Layout::for_count(3*FIT,&t).unwrap();
                for start in [0,0,1,1,0,2,2,1,0]{
                    let runs=[start*FIT..(start+3)*FIT];
                    let ready=a.prepare(&rows,&runs,tick,3*FIT);
                    assert_eq!(ready,b.prepare(&rows,&runs,tick,3*FIT));
                    assert_eq!(a.sampled_memo_hit(),b.sampled_memo_hit());
                    if ready{
                        let aa=a.plan_for(&runs,3*FIT);
                        let bb=b.plan_for(&runs,3*FIT);
                        assert_eq!(aa.is_some(),bb.is_some());
                        if let Some(body)=bb{
                            let mut plan=CompactPlan::default();
                            plan.fill_shared(hdr,layout,body,&t);
                            assert_eq!(plan.materialize(),reference(&rows,&runs,hdr,&t).0);
                        }
                    }
                }
                assert_eq!(b.dirty_memo.len(),b.memo.iter().filter(|v|v.is_some()).count());
                if reuse!=ReuseMode::Persistent{
                    assert_eq!(b.dirty_entries.len(),b.entries.iter().filter(|v|v.is_some()).count());
                    assert_eq!(b.dirty_plans.len(),b.plans.iter().filter(|v|v.is_some()).count());
                }
                a.end_tick();b.end_tick();
                assert!(b.dirty_entries.is_empty()&&b.dirty_plans.is_empty()&&b.dirty_memo.is_empty());
                assert!(b.memo.iter().all(Option::is_none));
                for (x,y) in a.entries.iter().zip(&b.entries){
                    assert_eq!(x.is_some(),y.is_some());
                }
                for (x,y) in a.plans.iter().zip(&b.plans){
                    assert_eq!(x.is_some(),y.is_some());
                }
                // Repeated flushes do not double-release the owners.
                b.end_tick();
            }
        }
    }

    #[test]
    fn resolved_slots_match_reference_with_collisions_and_publication_changes(){
        let mut rows:Vec<[u8;RECORD]>=(0..8*FIT+BLOCK_SLOTS*4).map(|i|
            std::array::from_fn(|j|((i*17+j*19)%251) as u8)).collect();
        // Find two different full-frame keys with the same bank slot.
        let mut starts=vec![None;BLOCK_SLOTS];
        let mut pair=None;
        for start in 0..=BLOCK_SLOTS{
            let mut k=BlockKey::default();k.push(start,FIT).unwrap();k.finish();
            if let Some(old)=starts[k.slot()]{pair=Some((old,start));break;}
            starts[k.slot()]=Some(start);
        }
        let (a,b)=pair.expect("pigeonhole collision");
        let collision=[a..a+FIT,b..b+FIT,3*FIT..4*FIT];
        let ordinary=[0..3*FIT];
        let reordered=[2*FIT..3*FIT,0..2*FIT];
        for reuse in [ReuseMode::Off,ReuseMode::Repeat,ReuseMode::Persistent]{
            let mut old=Cache{reuse,resolve_mode:ResolveMode(false),partial:PartialScatter(true),
                memo_mode:MemoMode(false),..Cache::default()};
            let mut new=Cache{reuse,resolve_mode:ResolveMode(true),partial:PartialScatter(true),
                memo_mode:MemoMode(false),..Cache::default()};
            let mut retained=Vec::new();
            for tick in 1..=4{
                rows[tick as usize][0]^=1;
                let hdr=(17,22,tick,33);let t=tail(tick,44);
                let layout=Layout::for_count(3*FIT,&t).unwrap();
                for runs in [&ordinary[..],&ordinary[..],&collision[..],&collision[..],
                    &reordered[..],&ordinary[..],&reordered[..],&reordered[..]]{
                    let ready=old.prepare(&rows,runs,tick,3*FIT);
                    assert_eq!(ready,new.prepare(&rows,runs,tick,3*FIT));
                    assert_eq!(old.sampled_blocks(),new.sampled_blocks());
                    if !ready{continue;}
                    let want=reference(&rows,runs,hdr,&t).0;
                    assert_eq!(new.copy_into(Vec::new(),hdr,layout,&rows,&t),want);
                    let a=old.plan();let b=new.plan();
                    assert_eq!(a.is_some(),b.is_some());
                    if let Some(body)=b{
                        let mut plan=CompactPlan::default();
                        plan.fill_shared(hdr,layout,body,&t);
                        assert_eq!(plan.materialize(),want);
                        retained.push((plan,want));
                    }
                }
                old.end_tick();new.end_tick();
                for (plan,want) in &retained{assert_eq!(&plan.materialize(),want);}
            }
        }
    }

    #[test]
    fn frame_pool_reuses_unique_storage_and_zeroes_padding(){
        let rows:Vec<[u8;RECORD]>=(0..FIT+2).map(|i|[(i%251+1) as u8;RECORD]).collect();
        let mut full=BlockKey::default();full.push(0,FIT).unwrap();full.finish();
        let mut small=BlockKey::default();small.push(1,1).unwrap();small.finish();
        let mut pool=FramePool{enabled:true,free:Vec::new(),reused:0,allocated:0};
        let frame=pool.make(&full,&rows,1);
        let ptr=Arc::as_ptr(&frame);
        pool.recycle(frame);
        assert_eq!(pool.free.len(),1);
        let mut frame=pool.make(&small,&rows,2);
        assert_eq!(Arc::as_ptr(&frame),ptr);
        let want=FrameBlock::new(&small,&rows,2);
        assert_eq!(frame.len,want.len);
        assert_eq!(frame.bytes,want.bytes);
        assert!(frame.bytes[frame.len..].iter().all(|&b|b==0));
        // A live queued owner must not enter the mutable free pool.
        let queued=Arc::clone(&frame);
        pool.recycle(frame);
        assert!(pool.free.is_empty());
        frame=pool.make(&full,&rows,3);
        assert!(!Arc::ptr_eq(&frame,&queued));
        assert_eq!(queued.bytes,want.bytes);
        pool.recycle(frame);
        // A weak observer is also sufficient to reject recycling.
        let frame=pool.make(&small,&rows,4);
        let weak=Arc::downgrade(&frame);
        pool.recycle(frame);
        assert!(pool.free.is_empty());
        assert!(weak.upgrade().is_none());
    }

    #[test]
    fn frame_pool_publication_cleanup_preserves_outstanding_plan(){
        let mut rows:Vec<[u8;RECORD]>=(0..4*FIT).map(|i|[i as u8;RECORD]).collect();
        let runs=[0..3*FIT];let count=3*FIT;
        let mut cache=Cache{reuse:ReuseMode::Off,partial:PartialScatter(false),
            memo_mode:MemoMode(false),frame_pool:FramePool{enabled:true,free:Vec::new(),reused:0,allocated:0},..Cache::default()};
        let h=(1,2,3,4);let t=tail(h.2,5);
        let layout=Layout::for_count(count,&t).unwrap();
        assert!(!cache.prepare(&rows,&runs,h.2,count));
        assert!(cache.prepare(&rows,&runs,h.2,count));
        let mut queued=CompactPlan::default();
        queued.fill_shared(h,layout,cache.plan().unwrap(),&t);
        let expected=queued.materialize();
        cache.end_tick();
        assert!(cache.frame_pool.free.is_empty());
        rows[0][0]^=1;
        let h2=(6,7,4,8);let t2=tail(h2.2,9);
        assert!(!cache.prepare(&rows,&runs,h2.2,count));
        assert!(cache.prepare(&rows,&runs,h2.2,count));
        let mut current=CompactPlan::default();
        current.fill_shared(h2,layout,cache.plan().unwrap(),&t2);
        assert_eq!(current.materialize(),reference(&rows,&runs,h2,&t2).0);
        assert_eq!(queued.materialize(),expected);
        drop(current);
        cache.end_tick();
        assert_eq!(cache.frame_pool.free.len(),3);
        assert_eq!(queued.materialize(),expected);
    }

    #[test]
    fn inline_shared_body_bank_avoids_per_plan_owners_and_survives_eviction(){
        let rows:Vec<[u8;RECORD]>=(0..8*FIT).map(|i|[i as u8;RECORD]).collect();
        let runs=[0..3*FIT];let count=3*FIT;
        let mut cache=Cache{reuse:ReuseMode::Repeat,partial:PartialScatter(false),
            memo_mode:MemoMode(true),hot_reuse:HotReuse(true),
            body_pool:BodyPool{enabled:true,free:Vec::new()},..Cache::default()};
        let mut bank=BodyBank::default();
        assert!(!cache.prepare(&rows,&runs,1,count));
        assert!(cache.prepare(&rows,&runs,1,count));
        let first=cache.plan_source(&runs,count,Some(&mut bank)).unwrap();
        assert!(matches!(&first,BodyRef::Local{..}));
        let ptr=Arc::as_ptr(&bank.owners[0]);
        let refs=Arc::strong_count(&bank.owners[0]);
        let mut queued=Vec::new();
        for i in 0..64u32{
            assert!(cache.prepare(&rows,&runs,1,count));
            let body=cache.plan_source(&runs,count,Some(&mut bank)).unwrap();
            let h=(i+1,2,1,4);let t=tail(h.2,i);
            let mut plan=CompactPlan::default();
            plan.fill_shared_source(h,Layout::for_count(count,&t).unwrap(),body,&t);
            queued.push((plan,reference(&rows,&runs,h,&t).0));
        }
        assert_eq!(bank.owners.len(),1);
        assert_eq!(Arc::strong_count(&bank.owners[0]),refs);
        // Explicit cache eviction cannot reclaim or overwrite the bank's
        // retained body, even if a new publication starts before drain.
        cache.end_tick();
        assert_eq!(Arc::strong_count(&bank.owners[0]),1);
        assert_eq!(Arc::as_ptr(&bank.owners[0]),ptr);
        let next_rows=vec![[99u8;RECORD];rows.len()];
        assert!(!cache.prepare(&next_rows,&runs,2,count));
        assert!(cache.prepare(&next_rows,&runs,2,count));
        let next=cache.plan_source(&runs,count,Some(&mut bank)).unwrap();
        assert_eq!(bank.owners.len(),2);
        assert!(!std::ptr::eq(first.resolve(Some(&bank)),next.resolve(Some(&bank))));
        for (mut plan,expected) in queued{
            let headers=plan.headers();
            let mut actual=Vec::new();
            plan.parts_with_bodies(&headers,None,Some(&bank),|part|actual.extend_from_slice(part));
            assert_eq!(actual,expected);plan.reset();
        }
        drop(first);drop(next);
        cache.release_inline_bodies(&mut bank);
        assert!(bank.is_empty()&&bank.indices.is_empty()&&bank.last.is_none());
        cache.end_tick();
        assert_eq!(cache.body_pool.free.len(),2);
    }

    #[test]
    fn partial_mask_packet_owns_its_body_after_publication(){
        use crate::view::StateSelection;
        for inline in [false,true] {
            let mut rows:Vec<[u8;RECORD]>=(0..1024).map(|i|[i as u8;RECORD]).collect();
            // Three shared frames, then one private frame. More than
            // MAX_REPEAT_RUNS spans take the direct mask path.
            let spans:Vec<_>=(0..140).map(|i|4*i..4*i+3).collect();
            assert!(spans.len()>MAX_REPEAT_RUNS);
            let mut items:Vec<_>=spans.iter().map(|r|StateSelection{
                base:r.start,end:r.end,bits:0,
            }).collect();
            let mut cache=Cache{partial:PartialScatter(true),reuse:ReuseMode::Repeat,..Cache::default()};
            let count=4*FIT;
            assert!(!cache.prepare_selection(&rows,&items,17,count));
            assert!(cache.prepare_selection(&rows,&items,17,count));
            let mut mixed=spans.clone();
            for (item,span) in items[105..].iter_mut().zip(&mut mixed[105..]){
                item.base+=256;
                item.end+=256;
                *span=item.base..item.end;
            }
            assert!(cache.prepare_selection(&rows,&items,17,count));
            assert_eq!(cache.private_blocks,1);
            let mut bank=BodyBank::default();
            let body=cache.plan_source_current(inline.then_some(&mut bank)).unwrap();
            assert!(cache.last_plan.is_none());
            let hdr=(1,2,17,3);
            let tail=tail(17,4);
            let expected=reference(&rows,&mixed,hdr,&tail).0;
            let mut packet=CompactPlan::default();
            packet.fill_shared_source(hdr,Layout::for_count(count,&tail).unwrap(),body,&tail);
            cache.end_tick();
            rows.fill([0;RECORD]);
            let mut actual=Vec::new();
            packet.parts_with_bodies(&packet.headers(),None,Some(&bank),|p|actual.extend_from_slice(p));
            assert_eq!(actual,expected);
            packet.reset();
            cache.release_inline_bodies(&mut bank);
        }
    }

    #[test]
    fn inline_shared_body_bank_capacity_falls_back_to_owned(){
        let mut bank=BodyBank::default();
        let mut tokens=Vec::new();
        for _ in 0..MAX_INLINE_BODIES{
            let body=Arc::new(SharedBody{blocks:Vec::new(),fresh_headers:true});
            tokens.push(bank.adopt(body));
        }
        let overflow=Arc::new(SharedBody{blocks:Vec::new(),fresh_headers:false});
        let token=bank.acquire(&overflow);
        assert!(matches!(&token,BodyRef::Owned(_)));
        assert_eq!(Arc::strong_count(&overflow),2);
        let first=Arc::clone(&bank.owners[0]);
        let again=bank.acquire(&first);
        assert!(matches!(&again,BodyRef::Local{index:0,..}));
        assert_eq!(bank.owners.len(),MAX_INLINE_BODIES);
        assert!(std::ptr::eq(again.resolve(Some(&bank)),first.as_ref()));
        assert!(!token.resolve(None).fresh_headers());
        assert!(tokens.iter().all(|token|token.resolve(Some(&bank)).fresh_headers()));
    }

    #[test]
    fn shared_body_pool_reuses_exclusive_wrapper_and_frames_only(){
        let mut rows:Vec<[u8;RECORD]>=(0..4*FIT).map(|i|[i as u8;RECORD]).collect();
        let runs=[0..3*FIT];let count=3*FIT;
        for dirty in [false,true]{
            let mut cache=Cache{reuse:ReuseMode::Repeat,partial:PartialScatter(false),
                memo_mode:MemoMode(true),dirty_mode:DirtyMode(dirty),hot_reuse:HotReuse(true),
                body_pool:BodyPool{enabled:true,free:Vec::new()},
                frame_pool:FramePool{enabled:true,free:Vec::new(),reused:0,allocated:0},..Cache::default()};
            assert!(!cache.prepare(&rows,&runs,1,count));
            assert!(cache.prepare(&rows,&runs,1,count));
            let first=cache.plan_for(&runs,count).unwrap();
            let ptr=Arc::as_ptr(&first);
            let blocks=first.blocks.as_ptr();
            drop(first);
            cache.end_tick();
            assert_eq!(cache.body_pool.free.len(),1);
            assert!(cache.body_pool.free[0].blocks.is_empty());
            assert_eq!(Arc::as_ptr(&cache.body_pool.free[0]),ptr);
            assert_eq!(cache.frame_pool.free.len(),3);
            rows[0][0]^=1;
            assert!(!cache.prepare(&rows,&runs,2,count));
            assert!(cache.prepare(&rows,&runs,2,count));
            let next=cache.plan_for(&runs,count).unwrap();
            assert_eq!(Arc::as_ptr(&next),ptr);
            assert_eq!(next.blocks.as_ptr(),blocks);
            let h=(1,2,2,4);let t=tail(h.2,5);
            let mut queued=CompactPlan::default();
            queued.fill_shared(h,Layout::for_count(count,&t).unwrap(),next,&t);
            let expected=reference(&rows,&runs,h,&t).0;
            cache.end_tick();
            assert!(cache.body_pool.free.is_empty()&&cache.frame_pool.free.is_empty());
            rows[0][0]^=1;
            assert!(!cache.prepare(&rows,&runs,3,count));
            assert!(cache.prepare(&rows,&runs,3,count));
            let fresh=cache.plan_for(&runs,count).unwrap();
            assert_ne!(Arc::as_ptr(&fresh),ptr);
            assert_eq!(queued.materialize(),expected);
            let weak=Arc::downgrade(&fresh);
            drop(fresh);cache.end_tick();
            assert!(weak.upgrade().is_none());
            assert!(cache.body_pool.free.is_empty());
        }
    }

    #[test]
    fn shared_body_pool_capacity_and_private_frame_reclamation(){
        let rows=vec![[7u8;RECORD];FIT];
        let mut key=BlockKey::default();key.push(0,FIT).unwrap();key.finish();
        let mut frames=FramePool{enabled:true,free:Vec::new(),reused:0,allocated:0};
        let mut pool=BodyPool{enabled:true,free:Vec::new()};
        let mut body=pool.take(false);
        Arc::get_mut(&mut body).unwrap().blocks.push(frames.make(&key,&rows,1));
        pool.give(body,&mut frames);
        assert_eq!(frames.free.len(),1);
        let reused=pool.take(true);
        assert!(reused.fresh_headers&&reused.blocks.is_empty());
        pool.give(reused,&mut frames);
        let mut large=Arc::new(SharedBody{blocks:Vec::with_capacity(MAX_RECYCLED_BODY_CAPACITY+1),fresh_headers:false});
        Arc::get_mut(&mut large).unwrap().blocks.push(frames.make(&key,&rows,2));
        pool.give(large,&mut frames);
        assert_eq!(pool.free.len(),1);
        assert_eq!(frames.free.len(),1);
        for _ in 0..MAX_RECYCLED_BODIES+5{
            pool.give(Arc::new(SharedBody{blocks:Vec::new(),fresh_headers:false}),&mut frames);
        }
        assert_eq!(pool.free.len(),MAX_RECYCLED_BODIES);
        assert!(pool.free.iter().all(|b|b.blocks.is_empty()));
    }

    #[test]
    fn hot_plan_reuse_skips_rehash_and_recycles_only_empty_runs(){
        let mut rows:Vec<[u8;RECORD]>=(0..12*FIT).map(|i|[i as u8;RECORD]).collect();
        let runs=[0..2*FIT,3*FIT..4*FIT];
        let count=3*FIT;
        for dirty in [false,true]{
            let mut cache=Cache{reuse:ReuseMode::Repeat,memo_mode:MemoMode(true),
                hot_reuse:HotReuse(true),dirty_mode:DirtyMode(dirty),
                partial:PartialScatter(false),..Cache::default()};
            let h=(17,19,42,23);let t=tail(h.2,99);
            let layout=Layout::for_count(count,&t).unwrap();
            assert!(!cache.prepare(&rows,&runs,h.2,count));
            assert!(cache.prepare(&rows,&runs,h.2,count));
            let first=cache.plan_for(&runs,count).unwrap();
            let mut queued=CompactPlan::default();
            queued.fill_shared(h,layout,Arc::clone(&first),&t);
            let expected=reference(&rows,&runs,h,&t).0;
            assert_eq!(queued.materialize(),expected);
            let slot=memo_slot(memo_hash(&runs,count));
            let saved_ptr=cache.memo[slot].as_ref().unwrap().runs.as_ptr();
            assert!(cache.prepare(&rows,&runs,h.2,count));
            assert!(cache.memo_hit&&cache.memo_key.is_none());
            assert!(Arc::ptr_eq(&first,&cache.plan_for(&runs,count).unwrap()));
            assert_eq!(cache.memo[slot].as_ref().unwrap().runs.as_ptr(),saved_ptr);
            assert_eq!(cache.copy_into(Vec::new(),h,layout,&rows,&t),expected);
            cache.end_tick();
            assert!(cache.memo.iter().all(Option::is_none));
            assert_eq!(cache.memo_run_pool.len(),1);
            assert!(cache.memo_run_pool[0].is_empty());
            assert_eq!(cache.memo_run_pool[0].as_ptr(),saved_ptr);
            // Recycle run storage but never reuse the old body across ticks.
            rows[1][0]^=1;
            let h2=(71,91,43,32);let t2=tail(h2.2,7);
            assert!(!cache.prepare(&rows,&runs,h2.2,count));
            assert!(cache.prepare(&rows,&runs,h2.2,count));
            let next=cache.plan_for(&runs,count).unwrap();
            assert!(!Arc::ptr_eq(&first,&next));
            assert_eq!(cache.memo[slot].as_ref().unwrap().runs.as_ptr(),saved_ptr);
            let mut fresh=CompactPlan::default();
            fresh.fill_shared(h2,Layout::for_count(count,&t2).unwrap(),next,&t2);
            assert_eq!(fresh.materialize(),reference(&rows,&runs,h2,&t2).0);
            assert_eq!(queued.materialize(),expected);
        }
    }

    #[test]
    fn nonconsecutive_plan_memo_is_exact_and_publication_local(){
        let mut records:Vec<[u8;RECORD]>=(0..2000usize).map(|i|
            std::array::from_fn(|j|((i*11+j*19)%253) as u8)).collect();
        let mut cache=Cache{reuse:ReuseMode::Off,memo_mode:MemoMode(true),..Cache::default()};
        let a=[0..2*FIT,3*FIT..4*FIT];
        let b=[3*FIT..4*FIT,0..2*FIT];
        let count=3*FIT;
        let h=(17,19,42,23);let t=tail(h.2,99);
        let layout=Layout::for_count(count,&t).unwrap();
        assert!(!cache.prepare(&records,&a,h.2,count));
        assert!(cache.prepare(&records,&a,h.2,count));
        let first=cache.plan_for(&a,count).unwrap();
        assert!(cache.prepare(&records,&b,h.2,count));
        assert!(!cache.memo_hit);
        // The same blocks in a different order are a different body.
        let second=cache.plan_for(&b,count).unwrap();
        assert!(!Arc::ptr_eq(&first,&second));
        // Reinstall a if the two memo slots collided; then simulate a
        // nonconsecutive lookup without depending on hash distribution.
        let hash=memo_hash(&a,count);
        if memo_slot(hash)==memo_slot(memo_hash(&b,count)){
            cache.memo[memo_slot(hash)]=Some(MemoEntry{hash,count,runs:a.to_vec(),body:Arc::clone(&first)});
        }
        assert!(cache.prepare(&records,&a,h.2,count));
        assert!(cache.memo_hit&&cache.keys.is_empty());
        assert!(Arc::ptr_eq(&first,&cache.plan_for(&a,count).unwrap()));
        let old=reference(&records,&a,h,&t);
        assert_eq!(cache.copy_into(Vec::new(),h,layout,&records,&t),old.0);
        // Force a matching hash with the wrong ordered run list.
        cache.memo[memo_slot(hash)]=Some(MemoEntry{hash,count,runs:b.to_vec(),body:second});
        assert!(cache.prepare(&records,&a,h.2,count));
        assert!(!cache.memo_hit);
        let again=cache.plan_for(&a,count).unwrap();
        let mut queued=CompactPlan::default();
        queued.fill_shared(h,layout,again,&t);
        assert_eq!(queued.materialize(),old.0);
        // Same allocation and run list, different publication and bytes.
        records[1][12]^=1;
        let h2=(71,91,43,32);let t2=tail(h2.2,7);
        assert!(!cache.prepare(&records,&a,h2.2,count));
        assert!(!cache.memo_hit);
        assert!(cache.prepare(&records,&a,h2.2,count));
        let fresh=cache.plan_for(&a,count).unwrap();
        assert!(!Arc::ptr_eq(&first,&fresh));
        let mut now=CompactPlan::default();
        now.fill_shared(h2,layout,fresh,&t2);
        assert_eq!(now.materialize(),reference(&records,&a,h2,&t2).0);
        assert_eq!(queued.materialize(),old.0);
    }

    #[test]
    fn shared_state_frame_copy_and_scatter_preserve_exact_bytes(){
        let records:Vec<[u8;RECORD]>=(0..8000usize).map(|i|
            std::array::from_fn(|j|((i*17+j*31)%251) as u8)).collect();
        for count in [MIN_RECORDS,3*FIT,3*FIT+1,8*FIT-2,8*FIT,12*FIT]{
            let mut runs=Vec::new();
            let mut left=count;let mut at=0;
            while left!=0{
                let k=(6+at%7).min(left);
                runs.push(at..at+k);runs.push(at+k..at+k);
                at+=k+3;left-=k;
            }
            assert!(runs.len()>MAX_RUNS);
            let mut cache=Cache{reuse:ReuseMode::Off,..Cache::default()};
            let h=(17,19,42,23);let t=tail(h.2,99);
            let layout=Layout::for_count(count,&t).unwrap();
            assert!(!cache.prepare(&records,&runs,h.2,count));
            // Keys can collide in a direct-mapped bank, so test copy
            // even if not all blocks are resident.
            assert!(cache.prepare(&records,&runs,h.2,count));
            let want=reference(&records,&runs,h,&t);
            assert_eq!(layout.segs,want.1);
            assert_eq!(cache.copy_into(Vec::new(),h,layout,&records,&t),want.0);
            if let Some(body)=cache.plan(){
                let same=cache.plan().unwrap();assert!(Arc::ptr_eq(&same,&body));
                let mut plan=CompactPlan::default();
                plan.fill_shared(h,layout,body,&t);
                assert_eq!(plan.materialize(),want.0);
                // A later publication cannot change a queued template.
                cache.end_tick();
                assert_eq!(plan.materialize(),want.0);
                plan.reset();assert!(plan.shared.is_none());
            }
        }
    }
    #[test]
    fn shared_state_reuses_segments_across_distinct_views_and_releases_epoch(){
        let records:Vec<[u8;RECORD]>=(0..2000usize).map(|i|
            std::array::from_fn(|j|((i*11+j*19)%253) as u8)).collect();
        let a=[0..3*FIT];let b=[0..2*FIT,4*FIT..5*FIT];
        let mut cache=Cache{reuse:ReuseMode::Off,..Cache::default()};
        assert!(!cache.prepare(&records,&a,17,3*FIT));
        assert!(cache.prepare(&records,&a,17,3*FIT));
        let first=cache.new_blocks;
        assert!(cache.prepare(&records,&b,17,3*FIT));
        assert!(cache.new_blocks-first<3);
        let h=(1,2,17,3);let t=tail(h.2,1);let layout=Layout::for_count(3*FIT,&t).unwrap();
        assert_eq!(cache.copy_into(Vec::new(),h,layout,&records,&t),reference(&records,&b,h,&t).0);
        cache.end_tick();
        assert!(!cache.prepare(&records,&b,17,3*FIT));
        assert_eq!(cache.new_blocks,0);
    }
    #[test]
    fn partial_scatter_owns_private_frames_until_sender_release() {
        let mut records: Vec<[u8; RECORD]> = (0..6*FIT).map(|i| [i as u8; RECORD]).collect();
        let seed = [0..3*FIT];
        let mixed = [0..2*FIT, 4*FIT..5*FIT];
        let mut cache = Cache { partial: PartialScatter(true), reuse: ReuseMode::Off, ..Cache::default() };
        let count = 3*FIT;
        let hdr = (1, 2, 17, 3);
        let tail = tail(17, 4);
        assert!(!cache.prepare(&records, &seed, 17, count));
        assert!(cache.prepare(&records, &seed, 17, count));
        assert!(cache.prepare(&records, &mixed, 17, count));
        assert_eq!(cache.private_blocks, 1);
        let expected = reference(&records, &mixed, hdr, &tail).0;
        let mut queued = CompactPlan::default();
        queued.fill_shared(hdr, Layout::for_count(count, &tail).unwrap(), cache.plan().unwrap(), &tail);
        cache.end_tick();
        records.fill([0; RECORD]);
        assert_eq!(queued.materialize(), expected);
    }

    #[test]
    fn mixed_persistent_plan_uses_new_headers_and_falls_back_at_private_budget() {
        let count = 3*FIT;
        let mut rows: Vec<[u8; RECORD]> = (0..7*FIT).map(|i| [i as u8; RECORD]).collect();
        let seed = [0..3*FIT];
        let mixed = [0..2*FIT,4*FIT..5*FIT];
        let mut c = Cache { partial: PartialScatter(true), reuse: ReuseMode::Persistent, ..Cache::default() };
        assert!(!c.prepare(&rows,&seed,8,count));
        assert!(c.prepare(&rows,&seed,8,count));
        c.end_tick();
        let hdr = (55,27,9,111);
        let t = tail(9,72);
        let layout = Layout::for_count(count,&t).unwrap();
        assert!(c.prepare(&rows,&mixed,9,count));
        assert_eq!(c.private_blocks,1);
        let mut queued = CompactPlan::default();
        queued.fill_shared(hdr,layout,c.plan().unwrap(),&t);
        let expected = reference(&rows,&mixed,hdr,&t).0;
        c.end_tick();
        rows[4*FIT][3] ^= 0xff;
        let other = [0..2*FIT,5*FIT..6*FIT];
        c.begin(10,&rows);
        c.private_blocks = MAX_PRIVATE_BLOCKS;
        assert!(c.prepare(&rows,&other,10,count));
        assert!(c.plan().is_none());
        let next = (12,94,10,36);
        let nt = tail(10,73);
        assert_eq!(c.copy_into(Vec::new(),next,layout,&rows,&nt),reference(&rows,&other,next,&nt).0);
        assert_eq!(queued.materialize(),expected);
    }

    #[test]
    fn client_decodes_mixed_plan_after_reliable_gap_and_reverse_delivery() {
        use tide::proto::{for_each_frame, S_INFO, S_STATE, S_WELCOME};
        use tide::udp::{ClientConn, K_ACCEPT, K_CHALLENGE, parse_data, put_data_header, put_rel, set_nrel};
        let mut client = ClientConn::new(9);
        let mut stream = Vec::new();
        let mut challenge = vec![K_CHALLENGE];
        challenge.u64(9).u64(123);
        client.on_datagram(&challenge, &mut stream);
        let mut accept = vec![K_ACCEPT];
        accept.u64(9).u32(55);
        client.on_datagram(&accept, &mut stream);

        let mut welcome = Vec::new();
        let at = begin(&mut welcome,S_WELCOME);
        welcome.u32(1).u32(1).f32(1.).f32(2.).str("Viewer");
        end(&mut welcome,at);
        let mut infos = Vec::new();
        let rows: Vec<[u8; RECORD]> = (0..6*FIT).map(|i| {
            let mut row = [0; RECORD];
            row[..4].copy_from_slice(&(i as u32+2).to_le_bytes());
            row[4..8].copy_from_slice(&(i as f32+0.25).to_le_bytes());
            row[8..12].copy_from_slice(&(i as f32+0.5).to_le_bytes());
            row[12]=(i%4) as u8;
            row
        }).collect();
        let seed = [0..3*FIT];
        let mixed = [0..2*FIT,4*FIT..5*FIT];
        let expected: Vec<_> = mixed.iter().flat_map(|r| rows[r.clone()].iter().copied()).collect();
        let mut sequence = 2;
        let reliable = |seq: u32, body: &[u8]| {
            let mut d = Vec::new();
            let h = put_data_header(&mut d,55,1,1,seq+1,0,1);
            put_rel(&mut d,seq,body);
            set_nrel(&mut d,h,1);
            assert!(d.len()<=DGRAM_MAX);
            d
        };
        for group in expected.chunks(32) {
            let mut chunk = Vec::new();
            for row in group {
                let at = begin(&mut chunk,S_INFO);
                chunk.u32(u32::from_le_bytes(row[..4].try_into().unwrap())).str("Subject");
                end(&mut chunk,at);
            }
            let packet = reliable(sequence,&chunk);
            client.on_datagram(&packet,&mut stream);
            client.on_datagram(&packet,&mut stream);
            infos.extend_from_slice(&chunk);
            sequence += 1;
        }
        assert!(stream.is_empty());
        client.on_datagram(&reliable(1,&welcome),&mut stream);
        client.on_datagram(&reliable(1,&welcome),&mut stream);
        let mut prefix=welcome;
        prefix.extend_from_slice(&infos);
        assert_eq!(stream,prefix);
        stream.clear();

        let hdr=(55,17,9,sequence);
        let end_frame=tail(9,72);
        let count=expected.len();
        let layout=Layout::for_count(count,&end_frame).unwrap();
        let mut cache=Cache { partial:PartialScatter(true),reuse:ReuseMode::Persistent,..Cache::default() };
        assert!(!cache.prepare(&rows,&seed,8,count));
        assert!(cache.prepare(&rows,&seed,8,count));
        cache.end_tick();
        assert!(cache.prepare(&rows,&mixed,9,count));
        let mut queued=CompactPlan::default();
        queued.fill_shared(hdr,layout,cache.plan().unwrap(),&end_frame);
        cache.end_tick();
        drop(rows);
        let bytes=queued.materialize();
        let packets:Vec<_>=bytes.chunks(DGRAM_MAX).collect();
        for (i,packet) in packets.iter().enumerate().rev() {
            let data=parse_data(packet).unwrap();
            assert_eq!((data.session,data.ack,data.tick,data.rel_next),hdr);
            assert_eq!((data.seg as usize,data.nseg as usize),(i,packets.len()));
            let mut stale=packet.to_vec();
            stale[1..5].copy_from_slice(&54u32.to_le_bytes());
            client.on_datagram(&stale,&mut stream);
            client.on_datagram(packet,&mut stream);
            client.on_datagram(packet,&mut stream);
        }
        let mut records=Vec::new();
        let mut ends=0;
        let consumed=for_each_frame(&stream,|op,body|{
            assert_eq!(ends,0,"frame after TICK_END");
            match op {
                S_STATE=>{
                    assert_eq!(&body[..4],&9u32.to_le_bytes());
                    let n=u16::from_le_bytes(body[4..6].try_into().unwrap()) as usize;
                    assert_eq!(body.len(),6+n*RECORD);
                    records.extend(body[6..].chunks_exact(RECORD).map(|r| <[u8;RECORD]>::try_from(r).unwrap()));
                }
                S_TICK_END=>{assert_eq!(body,&end_frame[3..]);ends+=1;}
                _=>panic!("unexpected frame {op}"),
            }
            true
        }).unwrap();
        assert_eq!(consumed,stream.len());
        assert_eq!(ends,1);
        assert_eq!(records,expected);
    }

    #[test]
    fn shared_state_rejects_unbounded_fragmentation_and_bad_counts(){
        let records=vec![[0u8;RECORD];1000];
        let runs:Vec<_>=(0..300).map(|i|2*i..2*i+1).collect();
        let mut c=Cache{reuse:ReuseMode::Off,..Cache::default()};
        assert!(!c.prepare(&records,&runs,1,300));
        assert_eq!(c.new_blocks,0);
        assert!(!c.prepare(&records,&[0..300],1,301));
        assert!(!c.prepare(&records,&[0..1001],1,1001));
    }
}
