//! Inline scatter/gather for dense, steady-state snapshots. Borrow the
//! immutable grid for one synchronous sendmsg; never queue borrowed data
//! beyond the tick. Exact same segment packing as Packer with no reliable
//! prefix. ReliablePlan retains a Packer-produced prefix and shares the
//! immutable STATE rows. Oversized or too fragmented plans use Packer.
use super::*;
use std::{mem::size_of,os::fd::AsRawFd,ops::Range,ptr};

pub(super) mod shared_state;
pub(super) use shared_state::{Cache as SharedStateCache,Mode as SharedStateMode};

const RECORD:usize=13;
const STATE_HEADER:usize=9;
const FIT:usize=(DGRAM_MAX-DATA_HDR-STATE_HEADER)/RECORD;
pub(super) const MIN_RECORDS:usize=256;
pub(super) const MAX_RUNS:usize=32;
const MAX_GROUP_RUNS:usize=128;
const MAX_SHAPE_RUNS:usize=256;
const WIRE_SEGS:usize=u8::MAX as usize;
const FULL_PAD:usize=DGRAM_MAX-DATA_HDR-STATE_HEADER-FIT*RECORD;
// Each segment has one header, at most one ordinary record span plus
// extra splits across run boundaries, and optional padding. Tail once.
pub(super) const MAX_IOVS:usize=3*MAX_SEGS+MAX_GROUP_RUNS+2;
// Headers, padding, tail, and an ordered concatenation of source spans
// split at segment boundaries. Clamp to the existing admitted maximum.
#[inline]
fn run_iov_bound(segs:usize,runs:usize)->usize{
    (3*segs+runs+2).min(MAX_IOVS)
}
pub(super) const QUEUED_TAIL:usize=64;
static ZEROES:[u8;DGRAM_MAX]=[0;DGRAM_MAX];

// Admission and wire size are independent of the actual header bytes.
// Compute once on the producer; compact plans materialize headers only
// when the sending thread has the batch in hand.
#[derive(Clone,Copy,Default)]
pub(super) struct Layout {
    count:usize,
    pub(super) segs:usize,
    pub(super) total:usize,
    stride:usize,
}
impl Layout {
    // Exercise synchronous scatter descriptor plumbing on loopback
    // without requiring kernel GSO support or relaxing production admission.
    #[cfg(test)]
    pub(super) fn test_single(count:usize,tail:&[u8])->Self{
        assert!(count>0&&DATA_HDR+STATE_HEADER+RECORD*count+tail.len()<=DGRAM_MAX);
        Self{count,segs:1,total:DATA_HDR+STATE_HEADER+RECORD*count+tail.len(),stride:DGRAM_MAX}
    }
    pub(super) fn new(count:usize,runs:&[Range<usize>],tail:&[u8])->Option<Self>{
        if runs.len()>MAX_RUNS{return None;}
        Self::for_count(count,tail)
    }
    pub(super) fn new_optimized(count:usize,runs:&[Range<usize>],tail:&[u8])->Option<Self>{
        if runs.len()>MAX_RUNS{return None;}
        Self::optimized_for_count(count,tail)
    }
    pub(super) fn optimized_for_count(count:usize,tail:&[u8])->Option<Self>{
        let layout=Self::optimized_wire_layout(count,tail)?;
        (layout.segs<=MAX_SEGS).then_some(layout)
    }
    fn optimized_wire_layout(count:usize,tail:&[u8])->Option<Self>{
        let wide=Self::wire_layout(count,tail);
        let tight=Self::wire_layout_stride(count,tail,DGRAM_MAX-FULL_PAD);
        Some(match (wide,tight){
            (Some(wide),Some(tight)) if tight.segs<=wide.segs=>tight,
            (Some(wide),_)=>wide,
            (None,Some(tight))=>tight,
            (None,None)=>return None,
        })
    }
    pub(super) fn stride(self)->usize{self.stride}
    pub(super) fn for_count(count:usize,tail:&[u8])->Option<Self>{
        let layout=Self::wire_layout(count,tail)?;
        (layout.segs<=MAX_SEGS).then_some(layout)
    }
    fn wire_layout(count:usize,tail:&[u8])->Option<Self>{
        Self::wire_layout_stride(count,tail,DGRAM_MAX)
    }
    fn wire_layout_stride(count:usize,tail:&[u8],stride:usize)->Option<Self>{
        if count<MIN_RECORDS||count>WIRE_SEGS*FIT{return None;}
        if stride> DGRAM_MAX||stride<DATA_HDR+STATE_HEADER+FIT*RECORD{return None;}
        if tail.len()<3||tail.len()>DGRAM_MAX-DATA_HDR||
            tail[2]!=tide::proto::S_TICK_END||
            2+u16::from_le_bytes([tail[0],tail[1]]) as usize!=tail.len(){return None;}
        let state_segs=count.div_ceil(FIT);
        let last_count=count-(state_segs-1)*FIT;
        let last_len=DATA_HDR+STATE_HEADER+RECORD*last_count;
        let separate=tail.len()>stride-last_len;
        let segs=state_segs+usize::from(separate);
        if segs>WIRE_SEGS{return None;}
        let final_len=if separate{DATA_HDR+tail.len()}else{last_len+tail.len()};
        Some(Self{count,segs,total:(segs-1)*stride+final_len,stride})
    }
}
// Validate the complete scatter partition before enqueuing ANY group.
// The one-byte segment count is a wire limit, not a GSO message limit.
// Every nonfinal group contains exactly MAX_SEGS padded datagrams.
#[derive(Default)]
pub(super) struct ScatterGroup{
    pub(super) layout:Layout,
    pub(super) first:usize,
    pub(super) prefix_rows:usize,
    pub(super) prefix_offset:usize,
    runs:Vec<Range<usize>>,
}
impl ScatterGroup{
    pub(super) fn runs(&self)->&[Range<usize>]{&self.runs}
    pub(super) fn suffix_rows(&self)->usize{self.layout.count-self.prefix_rows}
    pub(super) fn tail<'a>(&self,wire:usize,tail:&'a[u8])->&'a[u8]{
        if self.first+self.layout.segs==wire{tail}else{
            let last=self.layout.count-(self.layout.segs-1)*FIT;
            let occupied=DATA_HDR+STATE_HEADER+last*RECORD;
            &ZEROES[..self.layout.stride.saturating_sub(occupied)]
        }
    }
}
// Geometry contains only ordinal row ranges and lengths; it can be
// reused across ticks when the entire input shape matches. No payload,
// Arc owner, recipient header or tail bytes enter the shape key.
#[derive(Clone,Copy,PartialEq,Eq)]
struct GroupShape{count:usize,rows:usize,prefix_rows:usize,tail_len:usize,stride:usize}
#[derive(Default)]
pub(super) struct ScatterGroups{
    groups:Vec<ScatterGroup>,
    last_shape:Option<GroupShape>,
    last_runs:Vec<Range<usize>>,
    used:usize,
    pub(super) wire:usize,
    pub(super) total:usize,
}
impl ScatterGroups{
    #[cfg(test)]
    pub(super) fn prepare(&mut self,count:usize,runs:&[Range<usize>],rows:usize,
        prefix_rows:usize,tail:&[u8])->Option<()>{
        self.prepare_reusing(count,runs,rows,prefix_rows,tail,false)
    }
    pub(super) fn prepare_reusing(&mut self,count:usize,runs:&[Range<usize>],rows:usize,
        prefix_rows:usize,tail:&[u8],reuse:bool)->Option<()>{
        self.prepare_with_layout(count,runs,rows,prefix_rows,tail,reuse,false)
    }
    pub(super) fn prepare_optimized_reusing(&mut self,count:usize,runs:&[Range<usize>],rows:usize,
        prefix_rows:usize,tail:&[u8],reuse:bool)->Option<()>{
        self.prepare_with_layout(count,runs,rows,prefix_rows,tail,reuse,true)
    }
    fn prepare_with_layout(&mut self,count:usize,runs:&[Range<usize>],rows:usize,
        prefix_rows:usize,tail:&[u8],reuse:bool,optimized:bool)->Option<()>{
        // Validate the current tail independently on every attempt.
        let candidate=if optimized{Layout::optimized_wire_layout(count,tail)}
            else{Layout::wire_layout(count,tail)};
        let Some(whole)=candidate.filter(|_|
            tail.len()<=QUEUED_TAIL&&prefix_rows<=count&&prefix_rows%FIT==0)else{
            self.used=0;self.last_shape=None;self.last_runs.clear();
            return None;
        };
        let shape=GroupShape{count,rows,prefix_rows,tail_len:tail.len(),stride:whole.stride};
        if reuse&&self.last_shape==Some(shape)&&self.last_runs.as_slice()==runs{
            debug_assert_eq!((self.wire,self.total),(whole.segs,whole.total));
            return Some(());
        }
        self.used=0;self.last_shape=None;self.last_runs.clear();
        let mut sum=0usize;
        for r in runs{
            if r.start>r.end||r.end>rows||u32::try_from(r.end).is_err(){return None;}
            sum=sum.checked_add(r.len())?;
        }
        if sum!=count{return None;}
        self.wire=whole.segs;self.total=whole.total;
        let groups=whole.segs.div_ceil(MAX_SEGS);
        if self.groups.len()<groups{self.groups.resize_with(groups,ScatterGroup::default);}
        let mut spans=runs.iter().filter(|r|!r.is_empty()).cloned();
        let mut current=spans.next();
        let mut consumed=0;
        for first in (0..whole.segs).step_by(MAX_SEGS){
            let segs=(whole.segs-first).min(MAX_SEGS);
            let n=(count-consumed).min(segs*FIT);
            let shared=prefix_rows.saturating_sub(consumed).min(n);
            let group=&mut self.groups[self.used];
            group.runs.clear();
            group.first=first;group.prefix_rows=shared;group.prefix_offset=consumed.min(prefix_rows);
            let total=if first+segs==whole.segs{whole.total-first*whole.stride}else{segs*whole.stride};
            group.layout=Layout{count:n,segs,total,stride:whole.stride};
            // Consume the prefix and suffix from the SAME ordered cursor.
            // A shared prefix need not store any of its source ranges.
            for (mut left,store) in [(shared,false),(n-shared,true)]{
                while left!=0{
                    let run=current.as_mut()?;
                    let k=left.min(run.len());
                    if store{
                        if let Some(last)=group.runs.last_mut().filter(|r|r.end==run.start){
                            last.end=run.start+k;
                        }else{
                            if group.runs.len()==MAX_GROUP_RUNS{return None;}
                            group.runs.push(run.start..run.start+k);
                        }
                    }
                    run.start+=k;left-=k;
                    if run.is_empty(){current=spans.next();}
                }
            }
            consumed+=n;self.used+=1;
        }
        if consumed!=count||current.is_some(){return None;}
        if reuse&&runs.len()<=MAX_SHAPE_RUNS{
            self.last_runs.extend_from_slice(runs);
            self.last_shape=Some(shape);
        }
        Some(())
    }
    pub(super) fn groups(&self)->&[ScatterGroup]{&self.groups[..self.used]}
    pub(super) fn aligned_prefix(rows:usize)->usize{rows/FIT*FIT}
}

pub(super) struct Plan {
    headers:[[u8;DATA_HDR+STATE_HEADER];MAX_SEGS],
    counts:[usize;MAX_SEGS],
    segs:usize,
    pub(super) total:usize,
    stride:usize,
}
impl Plan {
    // Fully initialized backing row. It will be rearmed before any
    // pointer to its live prefix is published to a send descriptor.
    pub(super) fn empty()->Self{
        Self{headers:[[0;DATA_HDR+STATE_HEADER];MAX_SEGS],counts:[0;MAX_SEGS],segs:0,total:0,stride:DGRAM_MAX}
    }
    #[cfg(test)]
    pub(super) fn new(hdr:(u32,u32,u32,u32),count:usize,
                      runs:&[Range<usize>],tail:&[u8])->Option<Self> {
        Some(Self::from_layout(hdr,Layout::new(count,runs,tail)?))
    }
    pub(super) fn from_layout(hdr:(u32,u32,u32,u32),layout:Layout)->Self{
        let Layout{count,segs,total,stride}=layout;
        let mut plan=Self{headers:[[0;DATA_HDR+STATE_HEADER];MAX_SEGS],
            counts:[0;MAX_SEGS],segs,total,stride};
        let (session,ack,tick,rel_next)=hdr;
        let mut remaining=count;
        for (i,h) in plan.headers[..segs].iter_mut().enumerate() {
            h[0]=K_DATA;h[1..5].copy_from_slice(&session.to_le_bytes());
            h[5..9].copy_from_slice(&ack.to_le_bytes());
            h[9..13].copy_from_slice(&tick.to_le_bytes());
            h[13..17].copy_from_slice(&rel_next.to_le_bytes());
            h[17]=i as u8;h[NSEG_AT]=segs as u8;
            let n=remaining.min(FIT);plan.counts[i]=n;remaining-=n;
            if n>0 {
                h[DATA_HDR..DATA_HDR+2].copy_from_slice(&((7+RECORD*n) as u16).to_le_bytes());
                h[DATA_HDR+2]=tide::proto::S_STATE;
                h[DATA_HDR+3..DATA_HDR+7].copy_from_slice(&tick.to_le_bytes());
                h[DATA_HDR+7..DATA_HDR+9].copy_from_slice(&(n as u16).to_le_bytes());
            }
        }
        debug_assert_eq!(remaining,0);
        plan
    }

    // Rearm only the live prefix of a sender-owned, initialized bank.
    // Complete STATE headers differ only in segment index; the final
    // partial STATE and any tail-only segment are rebuilt explicitly.
    fn rearm(&mut self,hdr:(u32,u32,u32,u32),layout:Layout,data_only:bool){
        self.rearm_numbered(hdr,layout,data_only,0,layout.segs as u8);
    }
    fn rearm_numbered(&mut self,hdr:(u32,u32,u32,u32),layout:Layout,data_only:bool,
        first:u8,wire:u8){
        self.segs=layout.segs;
        self.total=layout.total;
        self.stride=layout.stride;
        let (session,ack,tick,rel_next)=hdr;
        let mut base=[0u8;DATA_HDR+STATE_HEADER];
        base[0]=K_DATA;
        base[1..5].copy_from_slice(&session.to_le_bytes());
        base[5..9].copy_from_slice(&ack.to_le_bytes());
        base[9..13].copy_from_slice(&tick.to_le_bytes());
        base[13..17].copy_from_slice(&rel_next.to_le_bytes());
        base[NSEG_AT]=wire;
        if data_only{
            for (i,h) in self.headers[..layout.segs].iter_mut().enumerate(){
                *h=base;h[17]=first+i as u8;
            }
            self.counts[..layout.segs].fill(0);
            return;
        }
        let mut full=base;
        full[DATA_HDR..DATA_HDR+2].copy_from_slice(&((7+RECORD*FIT) as u16).to_le_bytes());
        full[DATA_HDR+2]=tide::proto::S_STATE;
        full[DATA_HDR+3..DATA_HDR+7].copy_from_slice(&tick.to_le_bytes());
        full[DATA_HDR+7..DATA_HDR+9].copy_from_slice(&(FIT as u16).to_le_bytes());
        let mut remaining=layout.count;
        for i in 0..layout.segs{
            let n=remaining.min(FIT);
            let h=&mut self.headers[i];
            if n==0{*h=base;}else{
                *h=full;
                if n!=FIT{
                    h[DATA_HDR..DATA_HDR+2].copy_from_slice(&((7+RECORD*n) as u16).to_le_bytes());
                    h[DATA_HDR+7..DATA_HDR+9].copy_from_slice(&(n as u16).to_le_bytes());
                }
            }
            h[17]=first+i as u8;
            self.counts[i]=n;
            remaining-=n;
        }
        debug_assert_eq!(remaining,0);
    }

    // Shared STATE blocks already contain the complete frame header.
    // Build only the per-client DATA headers, not duplicate STATE bytes.
    fn data_only(hdr:(u32,u32,u32,u32),layout:Layout)->Self{
        let mut result=Self{headers:[[0;DATA_HDR+STATE_HEADER];MAX_SEGS],
            counts:[0;MAX_SEGS],segs:layout.segs,total:layout.total,stride:layout.stride};
        let mut base=[0u8;DATA_HDR+STATE_HEADER];
        let (session,ack,tick,rel_next)=hdr;
        base[0]=K_DATA;base[1..5].copy_from_slice(&session.to_le_bytes());
        base[5..9].copy_from_slice(&ack.to_le_bytes());
        base[9..13].copy_from_slice(&tick.to_le_bytes());
        base[13..17].copy_from_slice(&rel_next.to_le_bytes());
        base[NSEG_AT]=layout.segs as u8;
        for (i,h) in result.headers[..layout.segs].iter_mut().enumerate(){
            *h=base;h[17]=i as u8;
        }
        result
    }

    fn parts<'a>(&'a self,records:&'a [[u8;RECORD]],runs:impl IntoIterator<Item=Range<usize>>,
                 tail:&'a [u8],mut emit:impl FnMut(&'a [u8])) {
        let mut spans=runs.into_iter().filter(|r|!r.is_empty());
        let mut run=spans.next();
        for i in 0..self.segs {
            let mut left=self.counts[i];
            let head_len=DATA_HDR+if left>0{STATE_HEADER}else{0};
            let body_len=RECORD*left;
            emit(&self.headers[i][..head_len]);
            while left>0 {
                let span=run.as_mut().expect("scatter visibility count");
                let n=left.min(span.len());
                emit(records[span.start..span.start+n].as_flattened());
                span.start+=n;left-=n;
                if std::ops::Range::is_empty(span){run=spans.next();}
            }
            if i+1==self.segs {
                emit(tail);
            }else{
                let pad=self.stride-head_len-body_len;
                if pad>0{emit(&ZEROES[..pad]);}
            }
        }
        debug_assert!(run.is_none());
    }

    pub(super) fn stride(&self)->usize{self.stride}

    pub(super) fn send(&self,sock:&UdpSocket,port:usize,addr:SendAddress,records:&[[u8;RECORD]],
                        runs:&[Range<usize>],tail:&[u8])->Option<usize> {
        let mut iovs=[const {libc::iovec{iov_base:ptr::null_mut(),iov_len:0}};MAX_IOVS];
        let mut n=0usize;
        let mut total=0usize;
        self.parts(records,runs.iter().cloned(),tail,|bytes|{
            iovs[n]=libc::iovec{iov_base:bytes.as_ptr() as *mut _,iov_len:bytes.len()};
            n+=1;total+=bytes.len();
        });
        debug_assert_eq!(total,self.total);
        #[cfg(feature="udp-native-address")]
        let (address_ptr,addrlen)=addr.raw();
        #[cfg(not(feature="udp-native-address"))]
        let mut address:libc::sockaddr_storage=unsafe{std::mem::zeroed()};
        #[cfg(not(feature="udp-native-address"))]
        let (address_ptr,addrlen)={
        let address_ptr=&mut address as *mut libc::sockaddr_storage;
        let addrlen=match addr {
            SocketAddr::V4(v)=>{
                unsafe {address_ptr.cast::<libc::sockaddr_in>().write(libc::sockaddr_in {
                    sin_family:libc::AF_INET as libc::sa_family_t,sin_port:v.port().to_be(),
                    sin_addr:libc::in_addr{s_addr:u32::from_ne_bytes(v.ip().octets())},sin_zero:[0;8]
                });}
                size_of::<libc::sockaddr_in>()
            }
            SocketAddr::V6(v)=>{
                unsafe {address_ptr.cast::<libc::sockaddr_in6>().write(libc::sockaddr_in6 {
                    sin6_family:libc::AF_INET6 as libc::sa_family_t,sin6_port:v.port().to_be(),
                    sin6_flowinfo:v.flowinfo().to_be(),sin6_addr:libc::in6_addr{s6_addr:v.ip().octets()},
                    sin6_scope_id:v.scope_id()
                });}
                size_of::<libc::sockaddr_in6>()
            }
        };
        (address_ptr.cast::<libc::c_void>(),addrlen as libc::socklen_t)
        };
        let mut control=[0u64;4];
        let mut msg:libc::msghdr=unsafe{std::mem::zeroed()};
        msg.msg_name=address_ptr;msg.msg_namelen=addrlen;
        msg.msg_iov=iovs.as_mut_ptr();msg.msg_iovlen=n as _;
        // This path always has multiple segments. Keep its selected stride.
        unsafe {
            let space=libc::CMSG_SPACE(2) as usize;
            assert!(space<=size_of::<[u64;4]>());
            msg.msg_control=control.as_mut_ptr().cast();msg.msg_controllen=space as _;
            let c=libc::CMSG_FIRSTHDR(&msg);
            assert!(!c.is_null());
            (*c).cmsg_level=17;(*c).cmsg_type=103;
            (*c).cmsg_len=libc::CMSG_LEN(2) as _;
            ptr::write_unaligned(libc::CMSG_DATA(c) as *mut u16,self.stride as u16);
        }
        // SAFETY: all iovecs point to initialized live borrowed data,
        // stack headers or static padding. None are mutated during this
        // synchronous syscall. UDP sendmsg is atomic; an error leaves the
        // whole message unsent, so the caller can use the owned fallback.
        for _ in 0..=4 {
            let sent=unsafe{libc::sendmsg(sock.as_raw_fd(),&msg,0)};
            if sent>=0 {
                debug_assert_eq!(sent as usize,self.total);
                return Some(sent as usize);
            }
            let err=std::io::Error::last_os_error();
            port_queue::attempt(port,1,Err(err.raw_os_error().unwrap_or(libc::EIO)));
            if err.kind()!=ErrorKind::Interrupted{return None;}
        }
        None
    }
}

// Queue only ownership, offsets and initialized headers; never queue
// raw pointers. The sender constructs iovecs after taking the batch,
// and keeps the Arc-backed immutable tick snapshot live through sendmmsg.
// The bounded run/normal tail arrays require no separate allocations.
pub(super) struct OwnedPlan {
    plan:Plan,
    records:Arc<Vec<[u8;RECORD]>>,
    runs:[Range<usize>;MAX_RUNS],
    run_count:usize,
    tail:[u8;QUEUED_TAIL],
    tail_len:usize,
}
impl OwnedPlan {
    pub(super) fn new(plan:Plan,records:&Arc<Vec<[u8;RECORD]>>,
                      runs:&[Range<usize>],tail:&[u8])->Self {
        assert!(runs.len()<=MAX_RUNS&&tail.len()<=QUEUED_TAIL);
        let mut owned_runs=std::array::from_fn(|_|0..0);
        owned_runs[..runs.len()].clone_from_slice(runs);
        let mut owned_tail=[0;QUEUED_TAIL];
        owned_tail[..tail.len()].copy_from_slice(tail);
        Self{plan,records:Arc::clone(records),runs:owned_runs,
            run_count:runs.len(),tail:owned_tail,tail_len:tail.len()}
    }
    #[cfg(test)]
    pub(super) fn segs(&self)->usize{self.plan.segs}
    pub(super) fn total(&self)->usize{self.plan.total}
    pub(super) fn stride(&self)->usize{self.plan.stride()}
    pub(super) fn iov_bound(&self)->usize{run_iov_bound(self.plan.segs,self.run_count)}
    pub(super) fn parts<'a>(&'a self,emit:impl FnMut(&'a[u8])){
        self.plan.parts(&self.records,self.runs[..self.run_count].iter().cloned(),&self.tail[..self.tail_len],emit);
    }
    pub(super) fn materialize(&self)->Vec<u8>{
        let mut buf=Vec::with_capacity(self.total());
        self.parts(|part|buf.extend_from_slice(part));
        debug_assert_eq!(buf.len(),self.total());
        buf
    }
}

// Reliable frames are still encoded once by the authoritative Packer.
// Its completed segments and last partial segment become one owned
// prefix. The rest of the message references the immutable STATE
// snapshot, small private headers, static padding and a private tail.
// No raw pointers are retained; sender-side descriptors borrow this
// owner only for the duration of the synchronous sendmmsg call.
struct ReliableSegment {
    header:[u8;DATA_HDR+STATE_HEADER],
    header_len:usize,
    count:usize,
    pad:usize,
}
// Metadata contains only owned value arrays, never snapshot references,
// payload buffers or kernel pointers. Separate from the existing prefix
// recycler so all completion/error paths return only what they own.
const REL_META_SHARDS:usize=16;
const REL_META_PER_SHARD:usize=32;
const REL_META_RUN_CAP:usize=2*MAX_IOVS;
const REL_META_SEG_CAP:usize=2*(MAX_SEGS+2);

#[derive(Default)]
pub(super) struct ReliableBuffers{
    runs:Vec<Range<usize>>,
    segments:Vec<ReliableSegment>,
}
type ReliableBin=std::sync::Mutex<Vec<ReliableBuffers>>;
fn reliable_bin(socket:usize)->&'static ReliableBin{
    static POOL:std::sync::OnceLock<[ReliableBin;REL_META_SHARDS]>=std::sync::OnceLock::new();
    &POOL.get_or_init(||std::array::from_fn(|_|std::sync::Mutex::new(Vec::new())))[socket%REL_META_SHARDS]
}
struct ReliableMetadata{
    buffers:ReliableBuffers,
    pool:Option<&'static ReliableBin>,
}
impl Default for ReliableMetadata{
    fn default()->Self{Self{buffers:ReliableBuffers::default(),pool:None}}
}
impl ReliableMetadata{
    fn acquire(pool:Option<&'static ReliableBin>,segments:usize,local:Option<ReliableBuffers>)->Self{
        let mut buffers=local.or_else(||pool.and_then(|bin|bin.try_lock().ok().and_then(|mut bin|bin.pop())))
            .unwrap_or_default();
        debug_assert!(buffers.runs.is_empty()&&buffers.segments.is_empty());
        buffers.segments.reserve(segments);
        Self{buffers,pool}
    }
    fn into_buffers(mut self)->ReliableBuffers{
        self.pool=None;
        self.buffers.runs.clear();self.buffers.segments.clear();
        std::mem::take(&mut self.buffers)
    }
}
impl Drop for ReliableMetadata{
    fn drop(&mut self){
        let Some(bin)=self.pool else{return;};
        // Bound both descriptor count and retained capacity. A busy/full
        // bin merely loses a reuse opportunity; it cannot delay delivery.
        if self.buffers.runs.capacity()>REL_META_RUN_CAP||
            self.buffers.segments.capacity()>REL_META_SEG_CAP{return;}
        if let Ok(mut entries)=bin.try_lock(){
            if entries.len()<REL_META_PER_SHARD{
                self.buffers.runs.clear();self.buffers.segments.clear();
                entries.push(std::mem::take(&mut self.buffers));
            }
        }
    }
}
pub(super) struct ReliablePlan {
    prefix:Vec<u8>,
    records:Option<Source<Vec<[u8;RECORD]>>>,
    metadata:ReliableMetadata,
    tail:[u8;QUEUED_TAIL],
    tail_len:usize,
    pub(super) segs:usize,
    pub(super) total:usize,
}
impl ReliablePlan {
    // On failure the Packer remains byte-for-byte untouched, including
    // its reliable frontier. No resend bookkeeping is repeated.
    #[cfg(test)]
    pub(super) fn new(pk:&mut Packer,records:&Arc<Vec<[u8;RECORD]>>,
                      runs:&[Range<usize>],tick:u32,count:usize,tail:&[u8])->Option<Self>{
        Self::new_inner(pk,records,runs,tick,count,tail,None,None)
    }
    pub(super) fn new_configured(pk:&mut Packer,records:&Arc<Vec<[u8;RECORD]>>,
                      runs:&[Range<usize>],tick:u32,count:usize,tail:&[u8],socket:usize,pool:bool,
                      sources:Option<&mut InlineSources>)->Option<Self>{
        Self::new_inner(pk,records,runs,tick,count,tail,pool.then(||reliable_bin(socket)),sources)
    }
    fn new_inner(pk:&mut Packer,records:&Arc<Vec<[u8;RECORD]>>,
                      runs:&[Range<usize>],tick:u32,count:usize,tail:&[u8],
                      pool:Option<&'static ReliableBin>,mut sources:Option<&mut InlineSources>)->Option<Self>{
        if count<MIN_RECORDS||count>MAX_SEGS*FIT||runs.len()>MAX_IOVS||
            (pk.n==0&&pk.segs==1)||pk.segs==0||pk.segs>MAX_SEGS||
            tail.len()<3||tail.len()>QUEUED_TAIL||
            tail[2]!=tide::proto::S_TICK_END||
            2+u16::from_le_bytes([tail[0],tail[1]]) as usize!=tail.len(){return None;}
        if pk.start!=(pk.segs-1)*DGRAM_MAX||pk.nrel_at!=pk.start+DATA_HDR-2{return None;}
        let used=pk.buf.len().checked_sub(pk.start)?;
        if !(DATA_HDR..=DGRAM_MAX).contains(&used){return None;}
        let mut rows=0usize;
        let mut nonempty=0usize;
        for r in runs{
            if r.start>r.end||r.end>records.len(){return None;}
            rows=rows.checked_add(r.len())?;
            nonempty+=usize::from(!r.is_empty());
        }
        if rows!=count{return None;}

        let mut remaining=count;
        let mut index=pk.segs-1;
        let local=sources.as_deref_mut().and_then(|s|s.reliable_metadata.pop());
        let mut metadata=ReliableMetadata::acquire(pool,count.div_ceil(FIT)+2,local);
        let segments=&mut metadata.buffers.segments;
        let total=loop{
            let first=index==pk.segs-1;
            let used=if first{used}else{DATA_HDR};
            let room=DGRAM_MAX-used;
            let n=remaining.min(room.saturating_sub(STATE_HEADER)/RECORD);
            let mut header=[0u8;DATA_HDR+STATE_HEADER];
            let mut len=if first{0}else{DATA_HDR};
            if !first{
                header[..DATA_HDR].copy_from_slice(&pk.header);
                header[17]=index as u8;
            }
            if n!=0{
                header[len..len+2].copy_from_slice(&((7+RECORD*n) as u16).to_le_bytes());
                header[len+2]=tide::proto::S_STATE;
                header[len+3..len+7].copy_from_slice(&tick.to_le_bytes());
                header[len+7..len+9].copy_from_slice(&(n as u16).to_le_bytes());
                len+=STATE_HEADER;
            }
            remaining-=n;
            let occupied=used+if n!=0{STATE_HEADER+RECORD*n}else{0};
            let done=remaining==0&&tail.len()<=DGRAM_MAX-occupied;
            let pad=if done{0}else{DGRAM_MAX-occupied};
            segments.push(ReliableSegment{header,header_len:len,count:n,pad});
            if done{break index*DGRAM_MAX+occupied+tail.len();}
            index+=1;
            if index>=MAX_SEGS{return None;}
        };
        let segs=index+1;
        // At most one header and padding per generated segment, one
        // record span per run plus every intervening segment boundary,
        // and one prefix and tail. Check before taking ownership.
        if 3*segs+nonempty+2>MAX_IOVS{return None;}
        for seg in segments.iter_mut().skip(1){seg.header[NSEG_AT]=segs as u8;}
        let mut prefix=std::mem::take(&mut pk.buf);
        set_nrel(&mut prefix,pk.nrel_at,pk.n);
        for i in 0..pk.segs{prefix[i*DGRAM_MAX+NSEG_AT]=segs as u8;}
        let mut owned_tail=[0;QUEUED_TAIL];
        owned_tail[..tail.len()].copy_from_slice(tail);
        metadata.buffers.runs.extend(runs.iter().filter(|r|!r.is_empty()).cloned());
        let records=Source::acquire(records,sources.map(|s|&mut s.records));
        Some(Self{prefix,records:Some(records),metadata,
            tail:owned_tail,tail_len:tail.len(),segs,total})
    }
    pub(super) fn prefix_bytes(&self)->usize{self.prefix.len()}
    pub(super) fn into_prefix(self)->Vec<u8>{self.prefix}
    pub(super) fn recycle_inline(&mut self)->(Vec<u8>,ReliableBuffers){
        self.records=None;
        self.tail_len=0;self.segs=0;self.total=0;
        let prefix=std::mem::take(&mut self.prefix);
        let metadata=std::mem::take(&mut self.metadata);
        (prefix,metadata.into_buffers())
    }
    pub(super) fn iov_bound(&self)->usize{run_iov_bound(self.segs,self.metadata.buffers.runs.len())}
    pub(super) fn parts<'a>(&'a self,mut emit:impl FnMut(&'a[u8])){
        self.parts_in(None,emit);
    }
    pub(super) fn parts_in<'a>(&'a self,sources:Option<&'a InlineSources>,mut emit:impl FnMut(&'a[u8])){
        let records=self.records.as_ref().expect("live reliable scatter")
            .resolve(sources.and_then(|s|s.records.as_ref()));
        emit(&self.prefix);
        let mut spans=self.metadata.buffers.runs.iter().cloned();
        let mut run=spans.next();
        for seg in &self.metadata.buffers.segments{
            if seg.header_len!=0{emit(&seg.header[..seg.header_len]);}
            let mut left=seg.count;
            while left!=0{
                let span=run.as_mut().expect("reliable scatter record count");
                let n=left.min(span.len());
                emit(records[span.start..span.start+n].as_flattened());
                span.start+=n;left-=n;
                if std::ops::Range::is_empty(span){run=spans.next();}
            }
            if seg.pad!=0{emit(&ZEROES[..seg.pad]);}
        }
        debug_assert!(run.is_none());
        emit(&self.tail[..self.tail_len]);
    }
    pub(super) fn materialize(&self)->Vec<u8>{
        self.materialize_in(None)
    }
    pub(super) fn materialize_in(&self,sources:Option<&InlineSources>)->Vec<u8>{
        let mut out=Vec::with_capacity(self.total);
        self.parts_in(sources,|bytes|out.extend_from_slice(bytes));
        debug_assert_eq!(out.len(),self.total);
        out
    }
}

// Compact queue metadata: no 40-element segment header/count arrays.
// Keep full session, ACK, tick and reliable frontier values. The u32
// range endpoints are used only after checked conversion; otherwise
// the existing full-width plan is selected. No new population limit.
// Inline workers own their entire synchronous queue until flush_all.
// One Arc per distinct source in the normal publication is sufficient.
// Mismatching sources remain individually owned, including all async
// plans. Local tokens are identities only, never dereferenced pointers.
#[derive(Default)]
pub(super) struct InlineSources{
    records:Option<Arc<Vec<[u8;RECORD]>>>,
    prefix:Option<Arc<Vec<u8>>>,
    reliable_metadata:Vec<ReliableBuffers>,
    pub(super) bodies:shared_state::BodyBank,
}
impl InlineSources{
    pub(super) fn clear(&mut self){
        debug_assert!(self.bodies.is_empty());
        self.records=None;self.prefix=None;
    }
    pub(super) fn keep_reliable_metadata(&mut self,buffers:ReliableBuffers){
        if buffers.runs.capacity()<=REL_META_RUN_CAP&&
            buffers.segments.capacity()<=REL_META_SEG_CAP&&
            self.reliable_metadata.len()<BATCH{
            self.reliable_metadata.push(buffers);
        }
    }
}
enum Source<T>{
    Owned(Arc<T>),
    Local(usize),
}
impl<T> Source<T>{
    fn acquire(owner:&Arc<T>,bank:Option<&mut Option<Arc<T>>>)->Self{
        if let Some(bank)=bank{
            if bank.is_none(){*bank=Some(Arc::clone(owner));}
            if bank.as_ref().is_some_and(|saved|Arc::ptr_eq(saved,owner)){
                return Self::Local(Arc::as_ptr(owner) as usize);
            }
        }
        Self::Owned(Arc::clone(owner))
    }
    fn resolve<'a>(&'a self,bank:Option<&'a Arc<T>>)->&'a T{
        match self{
            Self::Owned(owner)=>owner.as_ref(),
            Self::Local(identity)=>{
                let owner=bank.expect("inline scatter source must remain live until queue flush");
                assert_eq!(Arc::as_ptr(owner) as usize,*identity,"inline scatter source mismatch");
                owner.as_ref()
            }
        }
    }
}

pub(super) struct CompactPlan {
    hdr:(u32,u32,u32,u32),
    layout:Layout,
    records:Option<Source<Vec<[u8;RECORD]>>>,
    shared:Option<shared_state::BodyRef>,
    prefix:Option<(Source<Vec<u8>>,usize,usize)>,
    wide_runs:Vec<(u32,u32)>,
    wire_first:u8,
    wire_count:u8,
    runs:[(u32,u32);MAX_RUNS],
    run_count:u8,
    tail:[u8;QUEUED_TAIL],
    tail_len:u8,
}
impl Default for CompactPlan {
    fn default()->Self{
        Self{hdr:(0,0,0,0),layout:Layout::default(),records:None,shared:None,prefix:None,wide_runs:Vec::new(),wire_first:0,wire_count:0,
            runs:[(0,0);MAX_RUNS],run_count:0,tail:[0;QUEUED_TAIL],tail_len:0}
    }
}
impl CompactPlan {
    pub(super) fn fits(runs:&[Range<usize>],tail:&[u8])->bool{
        runs.len()<=MAX_RUNS&&tail.len()<=QUEUED_TAIL&&
            runs.iter().all(|r|r.start<=r.end&&u32::try_from(r.end).is_ok())
    }
    #[cfg(test)]
    pub(super) fn fill(&mut self,hdr:(u32,u32,u32,u32),layout:Layout,
                        records:&Arc<Vec<[u8;RECORD]>>,runs:&[Range<usize>],tail:&[u8]){
        self.fill_in(hdr,layout,records,runs,tail,None);
    }
    pub(super) fn fill_in(&mut self,hdr:(u32,u32,u32,u32),layout:Layout,
                        records:&Arc<Vec<[u8;RECORD]>>,runs:&[Range<usize>],tail:&[u8],
                        sources:Option<&mut InlineSources>){
        assert!(Self::fits(runs,tail));
        debug_assert!(self.records.is_none()&&self.shared.is_none());
        self.hdr=hdr;self.layout=layout;
        for (dest,run) in self.runs.iter_mut().zip(runs){
            *dest=(u32::try_from(run.start).expect("compact run start"),
                   u32::try_from(run.end).expect("compact run end"));
        }
        self.run_count=runs.len() as u8;
        self.tail[..tail.len()].copy_from_slice(tail);
        self.tail_len=tail.len() as u8;
        self.records=Some(Source::acquire(records,sources.map(|s|&mut s.records)));
    }
    #[cfg(test)]
    pub(super) fn fill_shared(&mut self,hdr:(u32,u32,u32,u32),layout:Layout,
                              shared:Arc<shared_state::SharedBody>,tail:&[u8]){
        self.fill_shared_source(hdr,layout,shared_state::BodyRef::Owned(shared),tail);
    }
    pub(super) fn fill_shared_source(&mut self,hdr:(u32,u32,u32,u32),layout:Layout,
                              shared:shared_state::BodyRef,tail:&[u8]){
        assert!(tail.len()<=QUEUED_TAIL);
        debug_assert!(self.records.is_none()&&self.shared.is_none());
        self.hdr=hdr;self.layout=layout;self.run_count=0;
        self.tail[..tail.len()].copy_from_slice(tail);self.tail_len=tail.len() as u8;
        self.shared=Some(shared);
    }
    // A publication-owned prefix replaces the first ordered STATE rows.
    // Only suffix runs are retained; packet boundaries remain unchanged.
    pub(super) fn prefix_suffix(runs:&[Range<usize>],mut rows:usize,out:&mut [Range<usize>;MAX_RUNS])->Option<usize>{
        let mut used=0;
        for r in runs{
            let n=rows.min(r.len());rows-=n;
            if n<r.len(){
                *out.get_mut(used)?=r.start+n..r.end;used+=1;
            }
        }
        (rows==0).then_some(used)
    }
    pub(super) fn suffix_scratch()->[Range<usize>;MAX_RUNS]{std::array::from_fn(|_|0..0)}
    #[cfg(test)]
    pub(super) fn fill_prefix(&mut self,hdr:(u32,u32,u32,u32),layout:Layout,
        records:&Arc<Vec<[u8;RECORD]>>,suffix:&[Range<usize>],tail:&[u8],
        owner:&Arc<Vec<u8>>,start:usize,rows:usize){
        self.fill_prefix_in(hdr,layout,records,suffix,tail,owner,start,rows,None);
    }
    pub(super) fn fill_prefix_in(&mut self,hdr:(u32,u32,u32,u32),layout:Layout,
        records:&Arc<Vec<[u8;RECORD]>>,suffix:&[Range<usize>],tail:&[u8],
        owner:&Arc<Vec<u8>>,start:usize,rows:usize,mut sources:Option<&mut InlineSources>){
        self.fill_in(hdr,layout,records,suffix,tail,sources.as_deref_mut());
        self.prefix=Some((Source::acquire(owner,sources.map(|s|&mut s.prefix)),start,rows*RECORD));
    }
    // Global wire numbering is independent of local GSO group size.
    // All shared suffix bodies start on a full STATE-frame boundary.
    #[cfg(test)]
    pub(super) fn fill_group(&mut self,hdr:(u32,u32,u32,u32),group:&ScatterGroup,wire:usize,
        records:&Arc<Vec<[u8;RECORD]>>,tail:&[u8],prefix:Option<(&Arc<Vec<u8>>,usize)>,
        body:Option<Arc<shared_state::SharedBody>>){
        self.fill_group_in(hdr,group,wire,records,tail,prefix,body.map(shared_state::BodyRef::Owned),None);
    }
    pub(super) fn fill_group_in(&mut self,hdr:(u32,u32,u32,u32),group:&ScatterGroup,wire:usize,
        records:&Arc<Vec<[u8;RECORD]>>,tail:&[u8],prefix:Option<(&Arc<Vec<u8>>,usize)>,
        body:Option<shared_state::BodyRef>,mut sources:Option<&mut InlineSources>){
        debug_assert!(self.records.is_none()&&self.shared.is_none()&&self.prefix.is_none());
        self.hdr=hdr;self.layout=group.layout;
        self.wire_first=group.first as u8;self.wire_count=wire as u8;
        self.tail[..tail.len()].copy_from_slice(tail);self.tail_len=tail.len() as u8;
        if group.prefix_rows!=0{
            let (owner,start)=prefix.expect("validated publication prefix");
            self.prefix=Some((Source::acquire(owner,sources.as_deref_mut().map(|s|&mut s.prefix)),
                start+group.prefix_offset*RECORD,group.prefix_rows*RECORD));
        }
        if let Some(body)=body{self.shared=Some(body);return;}
        let runs=group.runs();
        if runs.len()<=MAX_RUNS{
            for (dest,r) in self.runs.iter_mut().zip(runs){*dest=(r.start as u32,r.end as u32);}
            self.run_count=runs.len() as u8;
        }else{
            self.wide_runs.extend(runs.iter().map(|r|(r.start as u32,r.end as u32)));
        }
        self.records=Some(Source::acquire(records,sources.map(|s|&mut s.records)));
    }
    fn wire_headers(&self,bank:&mut Plan){
        if self.wire_count!=0{
            for (i,h) in bank.headers[..bank.segs].iter_mut().enumerate(){
                h[17]=self.wire_first+i as u8;h[NSEG_AT]=self.wire_count;
            }
        }
    }
    // The pool owns no snapshot reference. Logical lengths are reset;
    // stale unused range/tail bytes are never consumed.
    pub(super) fn reset(&mut self){
        self.records=None;self.shared=None;self.prefix=None;self.run_count=0;self.tail_len=0;
        self.wide_runs.clear();self.wire_first=0;self.wire_count=0;
    }
    pub(super) fn total(&self)->usize{self.layout.total}
    pub(super) fn stride(&self)->usize{self.layout.stride}
    pub(super) fn retained_capacity(&self)->usize{
        std::mem::size_of::<Self>()+self.wide_runs.capacity()*std::mem::size_of::<(u32,u32)>()
    }
    pub(super) fn iov_bound(&self)->usize{
        let segs=self.layout.segs;
        if self.shared.is_some(){
            return if self.prefix.is_none(){2*segs+1}else{3*segs+1};
        }
        let runs=if self.wide_runs.is_empty(){self.run_count as usize}else{self.wide_runs.len()};
        run_iov_bound(segs,runs)
    }
    pub(super) fn rearm_headers_fused(&self,bank:&mut Plan){
        let data_only=self.prefix.is_none()&&self.shared.as_ref().is_some_and(|body|!body.fresh_headers());
        let (first,wire)=if self.wire_count==0{(0,self.layout.segs as u8)}else{(self.wire_first,self.wire_count)};
        bank.rearm_numbered(self.hdr,self.layout,data_only,first,wire);
    }
    pub(super) fn rearm_headers(&self,bank:&mut Plan){
        let data_only=self.prefix.is_none()&&self.shared.as_ref().is_some_and(|body|!body.fresh_headers());
        bank.rearm(self.hdr,self.layout,data_only);self.wire_headers(bank);
    }
    pub(super) fn headers(&self)->Plan{
        let mut bank=if self.prefix.is_none()&&self.shared.as_ref().is_some_and(|body|!body.fresh_headers()){
            Plan::data_only(self.hdr,self.layout)
        }else{Plan::from_layout(self.hdr,self.layout)};
        self.wire_headers(&mut bank);bank
    }
    #[cfg(test)]
    pub(super) fn parts<'a>(&'a self,headers:&'a Plan,emit:impl FnMut(&'a[u8])){
        self.parts_in(headers,None,emit);
    }
    pub(super) fn parts_in<'a>(&'a self,headers:&'a Plan,sources:Option<&'a InlineSources>,emit:impl FnMut(&'a[u8])){
        self.parts_with_bodies(headers,sources,sources.map(|s|&s.bodies),emit);
    }
    // Body bank is separately injectable for exact cache-eviction tests.
    fn parts_with_bodies<'a>(&'a self,headers:&'a Plan,sources:Option<&'a InlineSources>,
        bodies:Option<&'a shared_state::BodyBank>,emit:impl FnMut(&'a[u8])){
        if let Some(shared)=&self.shared{
            let shared=shared.resolve(bodies);
            if let Some((owner,start,len))=&self.prefix{
                let mut prefix=&owner.resolve(sources.and_then(|s|s.prefix.as_ref()))[*start..*start+*len];
                let mut block=0;
                let mut emit=emit;
                for i in 0..headers.segs{
                    let n=headers.counts[i];
                    let head_len=DATA_HDR+if n!=0{STATE_HEADER}else{0};
                    emit(&headers.headers[i][..head_len]);
                    if n!=0{
                        if !prefix.is_empty(){
                            debug_assert_eq!(n,FIT);
                            emit(&prefix[..n*RECORD]);prefix=&prefix[n*RECORD..];
                        }else{
                            let bytes=shared.payload(block);
                            debug_assert_eq!(bytes.len(),n*RECORD);
                            emit(bytes);block+=1;
                        }
                    }
                    if i+1==headers.segs{emit(&self.tail[..self.tail_len as usize]);}
                    else{let pad=headers.stride-head_len-n*RECORD;if pad!=0{emit(&ZEROES[..pad]);}}
                }
                debug_assert!(prefix.is_empty());
            }else{shared.parts(headers,&self.tail[..self.tail_len as usize],emit);}
            return;
        }
        let records=self.records.as_ref().expect("live compact scatter")
            .resolve(sources.and_then(|s|s.records.as_ref()));
        let ranges=if self.wide_runs.is_empty(){&self.runs[..self.run_count as usize]}else{self.wide_runs.as_slice()};
        let runs=ranges.iter().map(|&(start,end)|start as usize..end as usize);
        if let Some((owner,start,len))=&self.prefix{
            let mut prefix=&owner.resolve(sources.and_then(|s|s.prefix.as_ref()))[*start..*start+*len];
            let mut spans=runs.filter(|r|!r.is_empty());
            let mut run=spans.next();
            let mut emit=emit;
            for i in 0..headers.segs{
                let mut left=headers.counts[i];
                let head_len=DATA_HDR+if left>0{STATE_HEADER}else{0};
                let body_len=RECORD*left;
                emit(&headers.headers[i][..head_len]);
                let n=left.min(prefix.len()/RECORD);
                if n!=0{emit(&prefix[..n*RECORD]);prefix=&prefix[n*RECORD..];left-=n;}
                while left!=0{
                    let span=run.as_mut().expect("prefix scatter suffix");
                    let n=left.min(span.len());
                    emit(records[span.start..span.start+n].as_flattened());
                    span.start+=n;left-=n;
                    if span.is_empty(){run=spans.next();}
                }
                if i+1==headers.segs{emit(&self.tail[..self.tail_len as usize]);}
                else{let pad=headers.stride-head_len-body_len;if pad!=0{emit(&ZEROES[..pad]);}}
            }
            debug_assert!(prefix.is_empty()&&run.is_none());
        }else{headers.parts(records,runs,&self.tail[..self.tail_len as usize],emit);}
    }
    #[cfg(test)]
    pub(super) fn materialize(&self)->Vec<u8>{self.materialize_in(None)}
    pub(super) fn materialize_in(&self,sources:Option<&InlineSources>)->Vec<u8>{
        let headers=self.headers();
        let mut buf=Vec::with_capacity(self.layout.total);
        self.parts_in(&headers,sources,|part|buf.extend_from_slice(part));
        debug_assert_eq!(buf.len(),self.layout.total);
        buf
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tide::proto::S_TICK_END;
    #[test]
    fn grouped_scatter_matches_reference_across_gso_and_wire_boundaries(){
        let rows=Arc::new((0..WIRE_SEGS*FIT+512).map(|i|
            std::array::from_fn(|j|((i*17+j*29)%251) as u8)).collect::<Vec<[u8;RECORD]>>());
        let mut scratch=ScatterGroups::default();
        let mut plan=CompactPlan::default();
        let mut bank=Plan::from_layout((0,0,0,0),Layout{count:FIT,segs:1,total:DGRAM_MAX,stride:DGRAM_MAX});
        let hdr=(19,23,42,57);
        // Include separate tail-only group when the final state segment
        // fills the entire last GSO group; also test the u8 ceiling.
        for count in [MIN_RECORDS,MAX_SEGS*FIT-1,MAX_SEGS*FIT,
            MAX_SEGS*FIT+1,2*MAX_SEGS*FIT,254*FIT,255*FIT-1]{
            let runs=[0..count/2,count/2+3..count+3];
            for tail_len in [3usize,21,QUEUED_TAIL]{
                let mut tail=vec![0;tail_len];
                tail[..2].copy_from_slice(&((tail_len-2) as u16).to_le_bytes());
                tail[2]=S_TICK_END;
                if Size::new().finish(count,tail.len())>WIRE_SEGS{
                    assert!(scratch.prepare(count,&runs,rows.len(),0,&tail).is_none());
                    continue
                }
                let (expected,segs)=Packer::new(Vec::new(),hdr)
                    .finish_tick_mode(&rows,&runs,hdr.2,count,&tail,false,false,false);
                for requested in [0,FIT,MAX_SEGS*FIT-FIT,MAX_SEGS*FIT, count]{
                    let prefix_rows=ScatterGroups::aligned_prefix(requested.min(count));
                    let mut prefix=vec![0x77;11];
                    for row in runs.iter().flat_map(|r|r.clone()).take(prefix_rows){
                        prefix.extend_from_slice(&rows[row]);
                    }
                    let prefix=Arc::new(prefix);
                    let admitted=scratch.prepare(count,&runs,rows.len(),prefix_rows,&tail);
                    admitted.unwrap();
                    assert_eq!(scratch.wire,segs);
                    assert_eq!(scratch.total,expected.len());
                    for cached in [None,Some(false),Some(true)]{
                        let mut actual=Vec::new();
                        for group in scratch.groups(){
                            assert!(group.layout.segs<=MAX_SEGS);
                            let body=cached.filter(|_|group.suffix_rows()!=0).map(|fresh|
                                shared_state::test_body(&rows,group.runs(),hdr.2,group.suffix_rows(),fresh));
                            plan.fill_group(hdr,group,scratch.wire,&rows,group.tail(scratch.wire,&tail),
                                Some((&prefix,11)),body);
                            plan.rearm_headers(&mut bank);
                            let mut n=0;let base=actual.len();
                            plan.parts(&bank,|part|{n+=1;actual.extend_from_slice(part);});
                            assert!(n<=plan.iov_bound()&&plan.iov_bound()<=MAX_IOVS);
                            let mut fused=Plan::empty();
                            plan.rearm_headers_fused(&mut fused);
                            let mut exact=Vec::new();
                            plan.parts(&fused,|part|exact.extend_from_slice(part));
                            assert_eq!(exact,actual[base..]);
                            assert_eq!(actual.len()-base,group.layout.total);
                            plan.reset();
                        }
                        assert_eq!(actual,expected);
                    }
                }
            }
        }
    }

    #[test]
    fn inline_source_bank_reuses_one_owner_and_preserves_packet_bytes(){
        let rows=Arc::new((0..1200).map(|i|[i as u8;RECORD]).collect::<Vec<_>>());
        let runs=[0..200,250..450,500..900];let count=800;
        let tail=[1,0,S_TICK_END];let layout=Layout::for_count(count,&tail).unwrap();
        let prefix_rows=FIT;
        let mut bytes=vec![0x77;17];
        for row in runs.iter().flat_map(|r|r.clone()).take(prefix_rows){bytes.extend_from_slice(&rows[row]);}
        let prefix=Arc::new(bytes);
        let mut suffix=CompactPlan::suffix_scratch();
        let used=CompactPlan::prefix_suffix(&runs,prefix_rows,&mut suffix).unwrap();
        let mut sources=InlineSources::default();
        let mut pending=Vec::new();
        for i in 0..64u32{
            let hdr=(i+1,i+2,42,i+3);
            let mut plan=CompactPlan::default();
            plan.fill_prefix_in(hdr,layout,&rows,&suffix[..used],&tail,&prefix,17,prefix_rows,Some(&mut sources));
            let expected=Packer::new(Vec::new(),hdr).finish_tick_mode(&rows,&runs,hdr.2,count,&tail,false,false,false).0;
            assert_eq!(plan.materialize_in(Some(&sources)),expected);
            pending.push((plan,expected));
        }
        assert_eq!(Arc::strong_count(&rows),2);
        assert_eq!(Arc::strong_count(&prefix),2);
        // The bank must never be overwritten while a local token exists.
        let different=Arc::new(vec![[99;RECORD];rows.len()]);
        let mut fallback=CompactPlan::default();
        fallback.fill_in((1,2,42,4),layout,&different,&runs,&tail,Some(&mut sources));
        assert_eq!(Arc::strong_count(&different),2);
        assert_eq!(fallback.materialize(),Packer::new(Vec::new(),(1,2,42,4))
            .finish_tick_mode(&different,&runs,42,count,&tail,false,false,false).0);
        assert!(std::panic::catch_unwind(||pending[0].0.materialize()).is_err());
        for (plan,expected) in &mut pending{
            assert_eq!(plan.materialize_in(Some(&sources)),*expected);
            plan.reset();
        }
        fallback.reset();sources.clear();
        assert_eq!(Arc::strong_count(&rows),1);
        assert_eq!(Arc::strong_count(&prefix),1);
        assert_eq!(Arc::strong_count(&different),1);
    }

    #[test]
    fn inline_source_bank_grouped_shared_and_wide_runs_match_owned(){
        let count=MAX_SEGS*FIT+FIT;
        let rows=Arc::new((0..count+256).map(|i|[i as u8;RECORD]).collect::<Vec<_>>());
        let runs=[0..count/2,count/2+3..count+3];
        let hdr=(1,2,42,4);let tail=[1,0,S_TICK_END];
        let prefix_rows=FIT;
        let mut bytes=vec![0x77;11];
        for row in runs.iter().flat_map(|r|r.clone()).take(prefix_rows){bytes.extend_from_slice(&rows[row]);}
        let prefix=Arc::new(bytes);
        let mut groups=ScatterGroups::default();
        groups.prepare(count,&runs,rows.len(),prefix_rows,&tail).unwrap();
        let mut sources=InlineSources::default();
        let mut actual=Vec::new();
        let expected=Packer::new(Vec::new(),hdr).finish_tick_mode(&rows,&runs,hdr.2,count,&tail,false,false,false).0;
        for (i,group) in groups.groups().iter().enumerate(){
            let body=(i==0&&group.suffix_rows()!=0).then(||shared_state::test_body(&rows,group.runs(),hdr.2,group.suffix_rows(),false));
            let mut plan=CompactPlan::default();
            plan.fill_group_in(hdr,group,groups.wire,&rows,group.tail(groups.wire,&tail),Some((&prefix,11)),
                body.map(shared_state::BodyRef::Owned),Some(&mut sources));
            actual.extend_from_slice(&plan.materialize_in(Some(&sources)));
        }
        assert_eq!(actual,expected);
        assert_eq!(Arc::strong_count(&rows),2);
        assert_eq!(Arc::strong_count(&prefix),2);
        sources.clear();
        assert_eq!(Arc::strong_count(&rows),1);
        assert_eq!(Arc::strong_count(&prefix),1);
    }

    #[test]
    fn grouped_shape_reuse_is_exact_and_payload_independent(){
        let count=MAX_SEGS*FIT+FIT;
        let mut rows=Arc::new((0..count+8).map(|i|[i as u8;RECORD]).collect::<Vec<_>>());
        let runs=[0..count/2,count/2+3..count+3];
        let mut scratch=ScatterGroups::default();
        let mut plan=CompactPlan::default();
        let mut tail=vec![0;21];tail[..2].copy_from_slice(&19u16.to_le_bytes());
        tail[2]=S_TICK_END;
        for tick in 1..=3u32{
            Arc::get_mut(&mut rows).unwrap()[1][0]^=tick as u8;
            tail[3]=tick as u8;
            let h=(tick+4,tick+5,tick,tick+6);
            scratch.prepare_reusing(count,&runs,rows.len(),0,&tail,true).unwrap();
            assert!(scratch.last_shape.is_some());
            let (expected,segs)=Packer::new(Vec::new(),h)
                .finish_tick_mode(&rows,&runs,tick,count,&tail,false,false,false);
            let mut actual=Vec::new();
            assert_eq!(scratch.wire,segs);
            for group in scratch.groups(){
                plan.fill_group(h,group,scratch.wire,&rows,group.tail(scratch.wire,&tail),None,None);
                actual.extend_from_slice(&plan.materialize());plan.reset();
            }
            assert_eq!(actual,expected);
        }
        // Same count and lengths but reordered ranges must rebuild.
        let reversed=[runs[1].clone(),runs[0].clone()];
        scratch.prepare_reusing(count,&reversed,rows.len(),0,&tail,true).unwrap();
        assert_eq!(scratch.groups()[0].runs()[0].start,reversed[0].start);
        assert_eq!(scratch.last_runs,reversed);
        // A malformed tail, row bound, or incomplete prefix must not hit.
        tail[2]=0;
        assert!(scratch.prepare_reusing(count,&reversed,rows.len(),0,&tail,true).is_none());
        assert!(scratch.last_shape.is_none());
        tail[2]=S_TICK_END;
        assert!(scratch.prepare_reusing(count,&reversed,count,0,&tail,true).is_none());
        assert!(scratch.prepare_reusing(count,&reversed,rows.len(),1,&tail,true).is_none());
        scratch.prepare_reusing(count,&reversed,rows.len(),FIT,&tail,true).unwrap();
        assert_eq!(scratch.groups()[0].prefix_rows,FIT);
    }

    #[test]
    fn grouped_scatter_wide_runs_and_preflight_rejection(){
        let rows=Arc::new((0..1000).map(|i|[i as u8;RECORD]).collect::<Vec<_>>());
        let hdr=(1,2,3,4);let tail=[1,0,S_TICK_END];
        let runs:Vec<_>=(0..100).map(|i|i*4..i*4+3).collect();
        let mut scratch=ScatterGroups::default();
        scratch.prepare(300,&runs,rows.len(),0,&tail).unwrap();
        let mut plan=CompactPlan::default();
        let group=&scratch.groups()[0];
        plan.fill_group(hdr,group,scratch.wire,&rows,&tail,None,None);
        assert_eq!(plan.wide_runs.len(),100);
        assert_eq!(plan.materialize(),Packer::new(Vec::new(),hdr)
            .finish_tick_mode(&rows,&runs,hdr.2,300,&tail,false,false,false).0);
        plan.reset();
        assert!(plan.wide_runs.is_empty());
        let too_many:Vec<_>=(0..MAX_GROUP_RUNS+1).map(|i|i*3..i*3+2).collect();
        assert!(scratch.prepare(2*too_many.len(),&too_many,rows.len(),0,&tail).is_none());
        assert!(scratch.prepare(301,&runs,rows.len(),0,&tail).is_none());
        assert!(scratch.prepare(300,&runs,rows.len(),1,&tail).is_none());
        // A rejected partial plan cannot poison the next preparation.
        scratch.prepare(300,&runs,rows.len(),0,&tail).unwrap();
        assert_eq!(scratch.groups().len(),1);
    }

    #[test]
    fn common_prefix_scatter_matches_regular_scatter_at_segment_boundaries(){
        let rows=Arc::new((0..1200).map(|i|[i as u8;RECORD]).collect::<Vec<_>>());
        let runs=[0..200,250..450,500..900];
        let count=800;
        let tail=[1,0,S_TICK_END];
        let layout=Layout::for_count(count,&tail).unwrap();
        let hdr=(12,34,56,78);
        let mut plain=CompactPlan::default();
        plain.fill(hdr,layout,&rows,&runs,&tail);
        let expected=plain.materialize();
        for n in [1,FIT-1,FIT,FIT+1,199,200,201,400,799,800]{
            let mut bytes=vec![0x77;17];
            for row in runs.iter().flat_map(|r|r.clone()).take(n){bytes.extend_from_slice(&rows[row]);}
            let owner=Arc::new(bytes);
            let mut scratch=CompactPlan::suffix_scratch();
            let used=CompactPlan::prefix_suffix(&runs,n,&mut scratch).unwrap();
            let mut plan=CompactPlan::default();
            plan.fill_prefix(hdr,layout,&rows,&scratch[..used],&tail,&owner,17,n);
            drop(owner);
            assert_eq!(plan.materialize(),expected);
            plan.reset();assert!(plan.prefix.is_none());
        }
    }

    #[test]
    fn retained_header_bank_matches_fresh_prefix_for_all_admitted_counts(){
        let mut bank=Plan::from_layout((1,2,3,4),Layout{count:FIT*MAX_SEGS,segs:MAX_SEGS,total:0,stride:DGRAM_MAX});
        // Counts are visited in reverse, so previously used rows contain
        // deliberately stale values when a smaller layout is installed.
        for count in (MIN_RECORDS..=MAX_SEGS*FIT).rev(){
            for tail_len in [3usize,21,QUEUED_TAIL]{
                let mut tail=vec![0;tail_len];
                tail[..2].copy_from_slice(&((tail_len-2) as u16).to_le_bytes());
                tail[2]=S_TICK_END;
                let Some(layout)=Layout::for_count(count,&tail)else{continue;};
                let hdr=(count as u32,!(count as u32),tail_len as u32,u32::MAX-count as u32);
                for data_only in [false,true,false]{
                    let fresh=if data_only{Plan::data_only(hdr,layout)}else{Plan::from_layout(hdr,layout)};
                    bank.rearm(hdr,layout,data_only);
                    assert_eq!(bank.segs,fresh.segs);
                    assert_eq!(bank.total,fresh.total);
                    assert_eq!(&bank.counts[..bank.segs],&fresh.counts[..fresh.segs]);
                    assert_eq!(&bank.headers[..bank.segs],&fresh.headers[..fresh.segs]);
                }
            }
        }
    }

    #[test]
    fn reliable_scatter_matches_reference_at_every_residual_boundary(){
        let records=Arc::new((0..MAX_SEGS*FIT+32).map(|i|
            std::array::from_fn(|j|((i*17+j*31)%251) as u8)).collect::<Vec<_>>());
        let hdr=(11,22,33,44);
        let mut tail=vec![19,0,S_TICK_END];
        tail.extend_from_slice(&33u32.to_le_bytes());
        tail.extend_from_slice(&7u32.to_le_bytes());
        tail.extend_from_slice(&1f32.to_le_bytes());tail.extend_from_slice(&2f32.to_le_bytes());
        tail.extend_from_slice(&[0,0]);
        for room in 0..=DGRAM_MAX-DATA_HDR-REL_HDR-1{
            for count in [256,3*FIT-1,3*FIT,3*FIT+1,MAX_SEGS*FIT-5]{
                let runs=[0..count/3,count/3..count/3,count/3+7..count+7];
                let len=DGRAM_MAX-DATA_HDR-REL_HDR-room;
                let body=vec![0x6a;len];
                let mut old=Packer::new(Vec::new(),hdr);
                let mut new=Packer::new(Vec::new(),hdr);
                // Every seventh case also contains a completed
                // reliable-only segment before the partial segment.
                if room%7==0&&len>16{
                    let first=vec![0x44;DGRAM_MAX-DATA_HDR-REL_HDR];
                    old.rel(1,&first);new.rel(1,&first);
                }
                old.rel(2,&body);new.rel(2,&body);
                let before=new.buf.clone();
                let plan=ReliablePlan::new(&mut new,&records,&runs,hdr.2,count,&tail);
                old.state_counted(&records,&runs,hdr.2,count,false);old.unrel(&tail);
                let (expected,segs)=old.finish();
                if let Some(plan)=plan{
                    let mut parts=0;
                    plan.parts(|_|parts+=1);
                    assert!(parts<=plan.iov_bound()&&plan.iov_bound()<=MAX_IOVS);
                    assert_eq!(plan.segs,segs);
                    assert_eq!(plan.total,expected.len());
                    assert_eq!(plan.materialize(),expected,"room={room} count={count}");
                    assert_eq!(Arc::strong_count(&records),2);
                    assert_eq!(plan.into_prefix().len(),before.len());
                    assert_eq!(Arc::strong_count(&records),1);
                }else{
                    assert_eq!(new.buf,before);
                    assert!(segs>MAX_SEGS,"unexpected rejection room={room} count={count}");
                }
            }
        }
    }

    #[test]
    fn reliable_metadata_pool_preserves_bytes_and_reuses_only_released_storage(){
        static BIN:ReliableBin=std::sync::Mutex::new(Vec::new());
        let rows=Arc::new((0..MAX_SEGS*FIT+20).map(|i|[i as u8;RECORD]).collect::<Vec<_>>());
        let tail=[1,0,S_TICK_END];
        let hdr=(17,99,42,5);
        let make=|count:usize,rel_len:usize,pooled:bool|{
            let runs=[0..count/2,count/2..count/2,count/2+7..count+7];
            let mut pk=Packer::new(Vec::new(),hdr);
            pk.rel(1,&vec![0xa5;rel_len]);
            let mut want=Packer::new(Vec::new(),hdr);
            want.rel(1,&vec![0xa5;rel_len]);
            want.state_counted(&rows,&runs,hdr.2,count,false);want.unrel(&tail);
            let expected=want.finish().0;
            let plan=ReliablePlan::new_inner(&mut pk,&rows,&runs,hdr.2,count,&tail,
                if pooled{Some(&BIN)}else{None},None).unwrap();
            assert_eq!(plan.materialize(),expected);
            plan
        };
        let first=make(8*FIT,100,true);
        let saved=first.materialize();
        let old_runs=first.metadata.buffers.runs.as_ptr();
        let old_segments=first.metadata.buffers.segments.as_ptr();
        let second=make(3*FIT,500,true);
        assert_ne!(second.metadata.buffers.runs.as_ptr(),old_runs);
        assert_eq!(first.materialize(),saved);
        drop(second);
        // Return the first plan only after all its parts are finished.
        let _prefix=first.into_prefix();
        assert_eq!(BIN.lock().unwrap().len(),2);
        let third=make(3*FIT,10,true);
        assert_eq!(third.metadata.buffers.runs.as_ptr(),old_runs);
        assert_eq!(third.metadata.buffers.segments.as_ptr(),old_segments);
        let fresh=make(3*FIT,10,false);
        assert_eq!(third.materialize(),fresh.materialize());
        drop(third);drop(fresh);
        assert_eq!(Arc::strong_count(&rows),1);
        // Failed admission after constructing segments returns metadata
        // without consuming the reliable Packer's bytes.
        let mut pk=Packer::new(Vec::new(),hdr);
        pk.rel(1,&[0x44;128]);
        let before=pk.buf.clone();
        let count=MAX_SEGS*FIT;
        assert!(ReliablePlan::new_inner(&mut pk,&rows,&[0..count],hdr.2,count,&tail,Some(&BIN),None).is_none());
        assert_eq!(pk.buf,before);
        assert_eq!(BIN.lock().unwrap().len(),2);
    }

    #[test]
    fn reliable_metadata_pool_never_waits_for_busy_bin(){
        static BIN:ReliableBin=std::sync::Mutex::new(Vec::new());
        let guard=BIN.lock().unwrap();
        let mut meta=ReliableMetadata::acquire(Some(&BIN),4,None);
        meta.buffers.runs.push(0..1);
        drop(meta);
        assert!(guard.is_empty());
    }

    #[test]
    fn reliable_scatter_rejects_excess_fragmentation_without_mutation(){
        let records=Arc::new(vec![[0;RECORD];512]);
        let hdr=(1,2,3,4);
        let mut pk=Packer::new(Vec::new(),hdr);
        pk.rel(1,&[7;12]);
        let before=pk.buf.clone();
        let tail=[1,0,S_TICK_END];
        let runs:Vec<_>=(0..256).map(|i|2*i..2*i+1).collect();
        assert!(ReliablePlan::new(&mut pk,&records,&runs,hdr.2,256,&tail).is_none());
        assert_eq!(pk.buf,before);
    }

    #[test]
    fn compact_scatter_matches_full_headers_and_releases_snapshot_on_reset(){
        let records=Arc::new((0..MAX_SEGS*FIT+64).map(|i|
            std::array::from_fn(|j|((i*17+j*31)%251) as u8)).collect::<Vec<_>>());
        let mut compact=Box::<CompactPlan>::default();
        let address=&*compact as *const CompactPlan;
        let mut rng=tide::rng::SplitMix64(773);
        for i in 0..2000u32{
            let count=MIN_RECORDS+rng.below((MAX_SEGS*FIT-MIN_RECORDS+1) as u32) as usize;
            let split=1+rng.below((count-1) as u32) as usize;
            let runs=[0..split,split..split,split+7..count+7];
            let hdr=(i,i.wrapping_mul(79),i.wrapping_mul(17),u32::MAX-i);
            let mut tail=vec![19,0,S_TICK_END];
            tail.extend_from_slice(&hdr.2.to_le_bytes());
            tail.extend_from_slice(&7u32.to_le_bytes());
            tail.extend_from_slice(&1f32.to_le_bytes());tail.extend_from_slice(&2f32.to_le_bytes());
            tail.extend_from_slice(&[0,0]);
            let Some(layout)=Layout::new(count,&runs,&tail)else{continue;};
            compact.fill(hdr,layout,&records,&runs,&tail);
            let full=OwnedPlan::new(Plan::new(hdr,count,&runs,&tail).unwrap(),&records,&runs,&tail);
            assert_eq!(compact.materialize(),full.materialize());
            assert_eq!(Arc::strong_count(&records),3);
            compact.reset();
            assert_eq!(Arc::strong_count(&records),2);
            assert_eq!(&*compact as *const CompactPlan,address);
        }
        assert_eq!(Arc::strong_count(&records),1);
        assert!(std::mem::size_of::<CompactPlan>()<std::mem::size_of::<OwnedPlan>());
        #[cfg(target_pointer_width="64")]
        assert!(!CompactPlan::fits(&[0..u32::MAX as usize+1],&[0;21]));
    }

    #[test]
    fn owned_scatter_keeps_snapshot_alive_and_matches_contiguous_packer(){
        let n=MAX_SEGS*FIT-17;
        let mut current:Vec<[u8;RECORD]>=(0..n+16).map(|i|
            std::array::from_fn(|j|((i*17+j*31)%251) as u8)).collect();
        let snapshot=Arc::new(current.clone());
        let hdr=(11,22,33,44);
        let mut tail=vec![19,0,S_TICK_END];
        tail.extend_from_slice(&33u32.to_le_bytes());
        tail.extend_from_slice(&7u32.to_le_bytes());
        tail.extend_from_slice(&1f32.to_le_bytes());
        tail.extend_from_slice(&2f32.to_le_bytes());
        tail.extend_from_slice(&[0,0]);
        let runs=[0..n/3,n/3+3..n/2,n/2..n+3];
        let count=runs.iter().map(|r|r.len()).sum();
        let plan=Plan::new(hdr,count,&runs,&tail).unwrap();
        let queued=OwnedPlan::new(plan,&snapshot,&runs,&tail);
        let mut pk=Packer::new(Vec::new(),hdr);
        pk.state_counted(&current,&runs,hdr.2,count,false);pk.unrel(&tail);
        let (expected,segs)=pk.finish();
        assert_eq!(Arc::strong_count(&snapshot),2);
        drop(snapshot);
        current.fill([0xff;RECORD]);
        tail.fill(0);
        let mut parts=0;
        queued.parts(|_|parts+=1);
        assert!(parts<=MAX_IOVS);
        assert_eq!(queued.segs(),segs);
        assert_eq!(queued.materialize(),expected);
    }
    #[test]
    fn scatter_parts_match_owned_gso_packing() {
        let records:Vec<_>=(0..MAX_SEGS*FIT+64).map(|i|[i as u8;RECORD]).collect();
        let mut tail=vec![19,0,S_TICK_END];
        tail.extend_from_slice(&10u32.to_le_bytes());tail.extend_from_slice(&7u32.to_le_bytes());
        tail.extend_from_slice(&1f32.to_le_bytes());tail.extend_from_slice(&2f32.to_le_bytes());
        tail.extend_from_slice(&[0,0]);
        for n in [256,3*FIT-1,3*FIT,3*FIT+1,15*FIT,MAX_SEGS*FIT-5,MAX_SEGS*FIT] {
            for gap in [0,1,16] {
                let runs=[0..n/3,n/3+gap..n+gap];
                let hdr=(1,2,10,3);
                let Some(plan)=Plan::new(hdr,n,&runs,&tail) else{continue;};
                let mut actual=Vec::new();
                plan.parts(&records,runs.iter().cloned(),&tail,|bytes|actual.extend_from_slice(bytes));
                let mut pk=Packer::new(Vec::new(),hdr);
                pk.state_counted(&records,&runs,10,n,false);pk.unrel(&tail);
                let (expected,segs)=pk.finish();
                assert_eq!(actual,expected);assert_eq!(plan.segs,segs);assert_eq!(plan.total,actual.len());
            }
        }
    }

}
