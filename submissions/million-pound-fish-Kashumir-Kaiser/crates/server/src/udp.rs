//! UDP transport (see `tide::udp` for the wire format).
//!
//! One IO thread per port. Each owns its socket's receive side: handshakes,
//! acks, client messages, timeouts. A client always talks to one port, so its
//! session lives on one thread and replies leave from the same port.
//!
//! Sending happens in the fan-out: the worker that built a client's update
//! also packs it into datagrams (reliable messages first, then the STATE
//! snapshot) and queues them in a per-worker batch that goes out with one
//! `sendmmsg` per 64 datagrams. Reliable messages are kept until the client
//! acks them and resent every `RESEND_TICKS` until then.

use crate::net::{
    next_conn_id, IoHandle, NetEv, NetStats, Peer, MAX_BACKLOG, MAX_BYTES_PER_TICK,
    MAX_MSGS_PER_TICK,
};
use mio::net::UdpSocket as MioUdp;
use mio::{Events, Interest, Poll, Token, Waker};
use std::cell::RefCell;
use std::collections::hash_map::RandomState;
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::hash::{BuildHasher, Hash, Hasher};
use std::io::ErrorKind;
use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tide::proto::{for_each_frame, parse_client, CMsg};
use tide::udp::*;
#[cfg(target_os="linux")]
mod scatter;
#[cfg(target_os="linux")]
pub(crate) mod port_queue;
#[cfg(target_os="linux")]
pub(crate) use port_queue::tail::Window as TailWindow;
#[cfg(not(target_os="linux"))]
pub(crate) type TailWindow = ();
include!("udp/storage.rs");
include!("udp/delivery.rs");

/// Resend an unacked reliable message after this many ticks (clients ack
/// every 100 ms, so this only fires for real losses).
const RESEND_TICKS: u32 = 5;
/// Drop a client we haven't heard from in this long.
const IDLE_TIMEOUT: Duration = Duration::from_secs(5);
const NEVER: u32 = u32::MAX;
const SOCK_BUF: usize = 32 << 20;
pub(crate) const STATE_RECORDS_PER_DGRAM:usize=(DGRAM_MAX-DATA_HDR-9)/13;

// Resolve configuration once, outside the packet and per-viewer loops.
#[derive(Debug)]
struct UdpTuning {
    fanout_counters:bool,
    lazy_limits:bool,
    early_unlock:bool,
    sharded_pool:bool,
    split_reliable:bool,
    send_queue:usize,
    size_classes:bool,
    ring_capacity:usize,
    ring_cache:bool,
    ring_wake_gate:bool,
    ring_completion_burst:bool,
    ring_read_burst:bool,
    ring_sparse:bool,
    ring_coalesce:bool,
    ring_fused_wake:bool,
    ring_group_send:bool,
    ring_quantum:RingQuantum,
    ring_publish:usize,
    ring_retry_notify:usize,
    ring_drain_once:bool,
    ring_tick_overlap:bool,
    ring_drain_round:bool,
    dirty_flush:bool,
    recycle_try:bool,
    recycle_stage:bool,
    shared_classes:bool,
    recycle_affine:bool,
    recycle_reverse:usize,
    reverse_sync:spsc::CacheSync,
    class_refill:usize,
    batch_cache:usize,
    lazy_queue:bool,
    direct_pack:bool,
    planned_pack:bool,
    selection_plan:bool,
    #[cfg(target_os="linux")]
    shared_state:scatter::SharedStateMode,
    queued_scatter:bool,
    snapshot_move:bool,
    iov_reuse:bool,
    header_reuse:bool,
    scatter_fused:bool,
    grouped_scatter:bool,
    grouped_shape_reuse:bool,
    reliable_meta_pool:bool,
    tx_desc:TxDescMode,
    shared_gso:bool,
    batch_classify:bool,
    batch_width:usize,
    ready_group:usize,
    reliable_gso:usize,
    batch_bytes:usize,
    inline_snapshot:bool,
    inline_owner_bank:bool,
    inline_body_bank:bool,
    contiguous_send:bool,
    compact_scatter:bool,
    compact_pool:bool,
    inline_local_pool:bool,
    ack_fast:bool,
    scatter:bool,
    batch_stats:bool,
    resend_hint:bool,
    quiet_tx:QuietMode,
    rel_body:BodyMode,
    flat_reorder:bool,
    rx_index:RxIndexMode,
    recv_buf:usize,
    send_buf:usize,
    busy_poll:u32,
    rx_budget:usize,
    rx_adaptive:bool,
    poll_ms:u64,
    gro:bool,
    idle_index:bool,
    batch_clock:bool,
    ready_only:bool,
    fast_frame:bool,
    fast_data:bool,
    inbox_swap:bool,
    reorder_hint:bool,
    ack_owner:bool,
    ack_clear:bool,
    single_pack:bool,
    event_move:EventMove,
    rel_scan_avx2:bool,
}
impl UdpTuning {
    fn read()->Self {
        fn flag(name:&str)->bool {
            match std::env::var(name).as_deref().unwrap_or("off") {
                "off"=>false,"on"=>true,
                value=>panic!("unknown {name}={value}; use off or on"),
            }
        }
        fn integer(name:&str,default:usize,min:usize,max:usize)->usize {
            let n=std::env::var(name).ok().map(|v|v.parse::<usize>()
                .unwrap_or_else(|_|panic!("{name} must be an integer"))).unwrap_or(default);
            assert!((min..=max).contains(&n),"{name} must be in {min}..={max}");
            n
        }
        Self{fanout_counters:std::env::var("TIDE_FANOUT_COUNTERS").as_deref()==Ok("1"),lazy_limits:flag("TIDE_RX_LAZY_LIMITS"),early_unlock:flag("TIDE_TX_EARLY_UNLOCK"),
            recv_buf:integer("TIDE_UDP_RCVBUF",SOCK_BUF,64<<10,128<<20),
            send_buf:integer("TIDE_UDP_SNDBUF",SOCK_BUF,64<<10,128<<20),
            busy_poll:integer("TIDE_UDP_BUSY_POLL",0,0,100) as u32,
            rx_budget:integer("TIDE_RX_BUDGET",256,64,8192),
            rx_adaptive:flag("TIDE_RX_ADAPTIVE"),
            poll_ms:integer("TIDE_RX_POLL_MS",20,1,20) as u64,
            gro:flag("TIDE_RX_GRO"),
            idle_index:flag("TIDE_RX_IDLE_INDEX"),
            batch_clock:flag("TIDE_RX_BATCH_CLOCK"),
            ready_only:flag("TIDE_RX_READY_ONLY"),
            fast_frame:flag("TIDE_RX_FAST_FRAME"),
            fast_data:flag("TIDE_RX_FAST_DATA"),
            inbox_swap:flag("TIDE_RX_INBOX_SWAP"),
            reorder_hint:flag("TIDE_RX_REORDER_HINT"),
            sharded_pool:flag("TIDE_TX_SHARDED_POOL"),split_reliable:flag("TIDE_UDP_SPLIT_RELIABLE"),
            size_classes:flag("TIDE_TX_SIZE_CLASSES"),
            direct_pack:flag("TIDE_TX_DIRECT_PACK"),
            planned_pack:flag("TIDE_TX_PLANNED_PACK"),
            selection_plan:flag("TIDE_TX_SELECTION_PLAN"),
            #[cfg(target_os="linux")]
            shared_state:scatter::SharedStateMode::configured(),
            queued_scatter:flag("TIDE_TX_QUEUED_SCATTER"),
            snapshot_move:flag("TIDE_TX_SNAPSHOT_MOVE"),
            iov_reuse:flag("TIDE_TX_IOV_REUSE"),
            header_reuse:flag("TIDE_TX_HEADER_REUSE"),
            scatter_fused:flag("TIDE_TX_SCATTER_FUSED"),
            grouped_scatter:flag("TIDE_TX_GROUPED_SCATTER"),
            grouped_shape_reuse:flag("TIDE_TX_GROUP_SHAPE_REUSE"),
            reliable_meta_pool:flag("TIDE_TX_REL_META_POOL"),
            tx_desc:TxDescMode::configured(),
            shared_gso:flag("TIDE_TX_SHARED_GSO"),
            batch_classify:flag("TIDE_TX_BATCH_CLASSIFY"),
            batch_width:integer("TIDE_TX_BATCH_WIDTH",32,1,BATCH),
            ready_group:integer("TIDE_TX_READY_GROUP",0,0,BATCH),
            reliable_gso:integer("TIDE_TX_RELIABLE_GSO",MAX_SEGS,MAX_SEGS,WIRE_SEGS),
            batch_bytes:integer("TIDE_TX_BATCH_BYTES",0,0,4<<20),
            inline_snapshot:flag("TIDE_TX_INLINE_SNAPSHOT"),
            inline_owner_bank:flag("TIDE_TX_INLINE_OWNER_BANK"),
            inline_body_bank:flag("TIDE_TX_INLINE_BODY_BANK"),
            contiguous_send:flag("TIDE_TX_CONTIG_SEND"),
            ring_cache:flag("TIDE_TX_RING_CACHE"),
            ring_wake_gate:flag("TIDE_TX_RING_WAKE_GATE"),
            ring_completion_burst:flag("TIDE_TX_RING_COMPLETION_BURST"),
            ring_read_burst:flag("TIDE_TX_RING_READ_BURST"),
            ring_sparse:flag("TIDE_TX_RING_SPARSE"),
            ring_coalesce:flag("TIDE_TX_RING_COALESCE"),
            ring_fused_wake:flag("TIDE_TX_RING_FUSED_WAKE"),
            ring_group_send:flag("TIDE_TX_RING_GROUP_SEND"),
            ring_quantum:RingQuantum::configured(),
            ring_publish:integer("TIDE_TX_RING_PUBLISH",1,1,4),
            ring_retry_notify:integer("TIDE_TX_RING_RETRY_NOTIFY",1,1,1024),
            ring_drain_once:flag("TIDE_TX_RING_DRAIN_ONCE"),
            ring_tick_overlap:match std::env::var("TIDE_TX_TICK_BARRIER").as_deref().unwrap_or("end"){
                "end"=>false,"pre-fanout"=>true,
                v=>panic!("unknown TIDE_TX_TICK_BARRIER={v}; use end or pre-fanout"),
            },
            ring_drain_round:match std::env::var("TIDE_TX_DRAIN_WAIT").as_deref().unwrap_or("reference"){
                "reference"=>false,"round"=>true,
                v=>panic!("unknown TIDE_TX_DRAIN_WAIT={v}; use reference or round"),
            },
            dirty_flush:flag("TIDE_TX_DIRTY_FLUSH"),
            recycle_try:flag("TIDE_TX_RECYCLE_TRY"),
            recycle_stage:flag("TIDE_TX_RECYCLE_STAGE"),
            shared_classes:flag("TIDE_TX_SHARED_CLASSES"),
            recycle_affine:flag("TIDE_TX_RECYCLE_AFFINE"),
            recycle_reverse:integer("TIDE_TX_RECYCLE_REVERSE",0,0,32),
            reverse_sync:match std::env::var("TIDE_TX_REVERSE_SYNC").as_deref().unwrap_or("tracked"){
                "tracked"=>spsc::CacheSync::Tracked,
                "untracked"=>spsc::CacheSync::Untracked,
                "burst"=>spsc::CacheSync::Burst,
                v=>panic!("unknown TIDE_TX_REVERSE_SYNC={v}; use tracked, untracked or burst"),
            },
            class_refill:integer("TIDE_TX_CLASS_REFILL",8,1,BATCH),
            batch_cache:integer("TIDE_TX_BATCH_CACHE",0,0,16),
            lazy_queue:flag("TIDE_TX_LAZY_QUEUE"),
            compact_scatter:flag("TIDE_TX_SCATTER_COMPACT"),
            compact_pool:flag("TIDE_TX_SCATTER_POOL"),
            inline_local_pool:flag("TIDE_TX_INLINE_LOCAL_POOL"),
            ack_fast:flag("TIDE_REL_ACK_FAST"),
            ack_owner:flag("TIDE_REL_ACK_OWNER"),
            ack_clear:flag("TIDE_REL_ACK_CLEAR"),
            single_pack:flag("TIDE_TX_SINGLE_PACK"),
            event_move:EventMove::configured(),
            rel_scan_avx2:match std::env::var("TIDE_REL_SCAN").as_deref().unwrap_or("scalar"){
                "scalar"=>false,"auto"=>rel_avx2_available(),
                "avx2"=>{assert!(rel_avx2_available(),"TIDE_REL_SCAN=avx2 requires udp-queue-soa and AVX2");true}
                v=>panic!("unknown TIDE_REL_SCAN={v}; use scalar, auto or avx2"),
            },
            scatter:flag("TIDE_TX_SCATTER"),
            batch_stats:flag("TIDE_NET_STATS_BATCH"),
            resend_hint:flag("TIDE_TX_RESEND_HINT"),
            quiet_tx:QuietMode::configured(),
            rel_body:BodyMode::configured(),
            flat_reorder:flag("TIDE_RX_FLAT_REORDER"),
            rx_index:RxIndexMode::configured(),
            ring_capacity:std::env::var("TIDE_TX_RING").ok().map(|v|v.parse::<usize>()
                .expect("TIDE_TX_RING integer")).unwrap_or(0),
            send_queue:std::env::var("TIDE_TX_QUEUE").ok().map(|v|v.parse::<usize>()
                .expect("TIDE_TX_QUEUE nonnegative integer")).unwrap_or(0)}
    }
}
static TUNING:OnceLock<UdpTuning>=OnceLock::new();
#[inline]
fn tuning()->&'static UdpTuning {TUNING.get_or_init(UdpTuning::read)}

// Traffic diagnostics do not participate in admission, retransmission,
// rate limits or gameplay. Aggregate them on the owner thread and publish
// at natural flush boundaries, or after a bounded amount of traffic.
// Keep real kernel send failures counted exactly (no estimated bytes).
const STATS_BYTES:u64=1<<20;
#[derive(Default)]
struct TrafficDelta { rx:u64, tx:u64, drops:u64 }
impl TrafficDelta {
    #[inline]
    fn received(&mut self,stats:&NetStats,n:u64) {
        if !tuning().batch_stats {
            stats.bytes_in.fetch_add(n,Ordering::Relaxed);
        }else{
            self.rx+=n;
            if self.rx>=STATS_BYTES {self.publish(stats);}
        }
    }
    #[inline]
    fn sent(&mut self,stats:&NetStats,bytes:usize,dropped:usize) {
        if !tuning().batch_stats {
            stats.bytes_out.fetch_add(bytes as u64,Ordering::Relaxed);
            if dropped!=0 {stats.tx_drops.fetch_add(dropped as u64,Ordering::Relaxed);}
        }else{
            self.tx+=bytes as u64;self.drops+=dropped as u64;
            if self.tx>=STATS_BYTES||self.drops>=32{self.publish(stats);}
        }
    }
    #[inline]
    fn publish(&mut self,stats:&NetStats) {
        if self.rx!=0 {stats.bytes_in.fetch_add(std::mem::take(&mut self.rx),Ordering::Relaxed);}
        if self.tx!=0 {stats.bytes_out.fetch_add(std::mem::take(&mut self.tx),Ordering::Relaxed);}
        if self.drops!=0 {stats.tx_drops.fetch_add(std::mem::take(&mut self.drops),Ordering::Relaxed);}
    }
}

// A short reliable message (e.g. a single LEAVE or small client input)
// fits in the same-sized payload area as a Vec on the 64-bit target.
// Shared slabs avoid a separate allocation for each REL_MAX-sized chunk.
const INLINE_BODY:usize=23;
const MAX_REL_SLAB:usize=64<<10;
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
enum BodyMode { Vector, Inline, Slab }
impl BodyMode {
    fn configured()->Self {
        match std::env::var("TIDE_REL_BODY").as_deref().unwrap_or("vec") {
            "vec"=>Self::Vector,"inline"=>Self::Inline,"slab"=>Self::Slab,
            v=>panic!("unknown TIDE_REL_BODY={v}; use vec, inline or slab"),
        }
    }
}
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
enum EventMove { Off, Single, Shared }
impl EventMove {
    fn configured()->Self {
        match std::env::var("TIDE_REL_EVENT_MOVE").as_deref().unwrap_or("off") {
            "off"=>Self::Off,"single"=>Self::Single,"shared"=>Self::Shared,
            v=>panic!("unknown TIDE_REL_EVENT_MOVE={v}; use off, single or shared"),
        }
    }
}
enum Body {
    Own(Vec<u8>),
    Inline {len:u8,data:[u8;INLINE_BODY]},
    Slice {data:Arc<Slab>,start:u32,end:u32},
    VecSlice {data:Arc<Slab>,start:u32,end:u32},
}
impl Body {
    #[inline]
    fn copy(bytes:&[u8],mode:BodyMode)->Self {
        if mode!=BodyMode::Vector&&bytes.len()<=INLINE_BODY {
            let mut data=[0;INLINE_BODY];
            data[..bytes.len()].copy_from_slice(bytes);
            Self::Inline{len:bytes.len() as u8,data}
        }else{Self::Own(bytes.to_vec())}
    }
    #[inline]
    fn bytes(&self)->&[u8] {
        match self {
            Self::Own(v)=>v,
            Self::Inline{len,data}=>&data[..*len as usize],
            Self::Slice{data,start,end}=>&data.bytes[*start as usize..*end as usize],
            Self::VecSlice{data,start,end}=>&data.bytes[*start as usize..*end as usize],
        }
    }
}

// Preserve the original whole-frame chunk boundaries and sequence count.
// In slab mode copy a bounded, already-owned tick stream once; the chunks
// share it until cumulatively acknowledged. Avoid retaining unparsed tails
// by allocating only the valid frame prefix.
#[cfg(test)]
fn body_chunks(buf:&[u8],mode:BodyMode,emit:impl FnMut(Body)){
    let mut stage=Lease::default();
    assert!(stage.grow(buf.len()+64));
    split_bodies(buf,mode,&mut stage,emit);
}
fn split_bodies(buf:&[u8],mode:BodyMode,stage:&mut Lease,mut emit:impl FnMut(Body)) {
    if mode==BodyMode::Slab && buf.len()>REL_MAX && buf.len()<=MAX_REL_SLAB {
        let mut used=0usize;
        split_frames(buf,|c|used+=c.len());
        if used>REL_MAX {
            let shared=Slab::fund(buf[..used].to_vec(),stage);
            let mut offset=0usize;
            split_frames(&buf[..used],|c|{
                let end=offset+c.len();
                if c.len()<=INLINE_BODY {
                    emit(Body::copy(c,mode));
                }else{
                    emit(Body::Slice{data:shared.clone(),start:offset as u32,end:end as u32});
                }
                offset=end;
            });
            return;
        }
    }
    split_frames(buf,|c|emit(Body::copy(c,mode)));
}

// Transfer only fully framed, bounded allocations. The shared form
// owns the original Vec allocation, not a copy into Arc<[u8]>.
// Retaining a large capacity for a tiny payload would be counterproductive.
#[cfg(test)]
fn event_chunks(buf:&mut Vec<u8>,mode:BodyMode,transfer:EventMove,emit:impl FnMut(Body)){
    let mut stage=Lease::default();
    assert!(stage.grow(buf.capacity()+64));
    split_events(buf,mode,transfer,&mut stage,emit);
}
fn split_events(buf:&mut Vec<u8>,mode:BodyMode,transfer:EventMove,stage:&mut Lease,mut emit:impl FnMut(Body)) {
    if transfer!=EventMove::Off&&buf.len()>=128&&buf.len()<=MAX_REL_SLAB
        &&buf.capacity()<=2*buf.len() {
        let (mut used,mut chunks,mut noninline)=(0usize,0usize,0usize);
        split_frames(buf,|c|{
            used+=c.len();chunks+=1;
            if mode==BodyMode::Vector||c.len()>INLINE_BODY{noninline+=1;}
        });
        if used==buf.len()&&chunks==1 {
            emit(Body::Own(std::mem::take(buf)));
            return;
        }
        if used==buf.len()&&chunks>1&&noninline>1&&transfer==EventMove::Shared {
            let data=Slab::fund(std::mem::take(buf),stage);
            let mut start=0usize;
            split_frames(&data.bytes,|c|{
                let end=start+c.len();
                if mode!=BodyMode::Vector&&c.len()<=INLINE_BODY {
                    emit(Body::copy(c,mode));
                }else{
                    emit(Body::VecSlice{data:data.clone(),start:start as u32,end:end as u32});
                }
                start=end;
            });
            return;
        }
    }
    split_bodies(buf,mode,stage,emit);
}

struct RelOut {
    seq: u32,
    body: Body,
    sent_tick: u32,
}

// Physical A/B: keep the reference interleaved queue or isolate the
// 8-byte sequence/timestamp rows from cold payload ownership. Both rings
// have identical logical indices; only due messages load payload rows.
#[cfg(feature="udp-queue-soa")]
#[derive(Clone,Copy)]
#[repr(C)]
struct RelMeta {seq:u32,sent_tick:u32}

fn rel_avx2_available()->bool {
    #[cfg(all(feature="udp-queue-soa",target_arch="x86_64"))]
    {std::is_x86_feature_detected!("avx2")}
    #[cfg(not(all(feature="udp-queue-soa",target_arch="x86_64")))]
    {false}
}

// Four repr(C) metadata rows occupy eight u32 lanes. Odd lanes hold
// timestamps; even lanes are ignored. Compare unsigned wrapping ages
// by flipping the sign bit before the signed AVX2 comparison.
#[cfg(all(feature="udp-queue-soa",target_arch="x86_64"))]
#[inline]
#[target_feature(enable="avx2")]
unsafe fn rel_masks4(rows:&[RelMeta],tick:u32,track:bool)->(u32,u32){
    use std::arch::x86_64::*;
    assert!(rows.len()>=4);
    let values=unsafe{_mm256_loadu_si256(rows.as_ptr().cast::<__m256i>())};
    let age=_mm256_sub_epi32(_mm256_set1_epi32(tick as i32),values);
    let sign=_mm256_set1_epi32(i32::MIN);
    let threshold=_mm256_set1_epi32((RESEND_TICKS^0x8000_0000) as i32);
    let young=_mm256_cmpgt_epi32(threshold,_mm256_xor_si256(age,sign));
    let never=_mm256_cmpeq_epi32(values,_mm256_set1_epi32(NEVER as i32));
    let quiet=_mm256_andnot_si256(never,young);
    let bits=(_mm256_movemask_ps(_mm256_castsi256_ps(quiet)) as u32>>1)&0x55;
    let mask=(bits&1)|((bits>>1)&2)|((bits>>2)&4)|((bits>>3)&8);
    let max_age=if track&&mask!=0 {
        // All non-quiet and sequence lanes contribute zero. The
        // largest quiet age gives the smallest remaining resend wait.
        let odd=_mm256_setr_epi32(0,-1,0,-1,0,-1,0,-1);
        let q=_mm256_and_si256(age,_mm256_and_si256(quiet,odd));
        let halves=_mm_max_epu32(_mm256_castsi256_si128(q),_mm256_extracti128_si256::<1>(q));
        let folded=_mm_max_epu32(halves,_mm_shuffle_epi32::<0x4e>(halves));
        _mm_extract_epi32::<1>(folded) as u32
    }else{0};
    (mask,max_age)
}

#[inline]
fn rel_quiet(sent:u32,tick:u32)->bool {
    sent!=NEVER&&tick.wrapping_sub(sent)<RESEND_TICKS
}

#[cfg(all(feature="udp-queue-soa",target_arch="x86_64"))]
#[target_feature(enable="avx2")]
unsafe fn rel_quiet_slice(rows:&[RelMeta],tick:u32,track:bool)->Option<u32>{
    let mut wait=RESEND_TICKS;
    let mut blocks=rows.chunks_exact(4);
    for block in &mut blocks {
        let (quiet,max_age)=unsafe{rel_masks4(block,tick,track)};
        if quiet!=15{return None;}
        if track{wait=wait.min(RESEND_TICKS-max_age);}
    }
    for m in blocks.remainder(){
        if !rel_quiet(m.sent_tick,tick){return None;}
        if track{wait=wait.min(RESEND_TICKS-tick.wrapping_sub(m.sent_tick));}
    }
    Some(wait)
}

#[cfg(all(feature="udp-queue-soa",target_arch="x86_64"))]
#[target_feature(enable="avx2")]
unsafe fn rel_emit_slice(rows:&mut[RelMeta],offset:usize,bodies:&VecDeque<Body>,
                        tick:u32,track:bool,next_wait:&mut u32,
                        emit:&mut impl FnMut(u32,&[u8])){
    let mut blocks=rows.chunks_exact_mut(4);
    let mut at=offset;
    for block in &mut blocks{
        let (quiet,max_age)=unsafe{rel_masks4(block,tick,track)};
        if track&&quiet!=0{*next_wait=(*next_wait).min(RESEND_TICKS-max_age);}
        let mut due=(!quiet)&15;
        while due!=0 {
            let lane=due.trailing_zeros() as usize;
            due&=due-1;
            let m=&mut block[lane];
            emit(m.seq,bodies[at+lane].bytes());m.sent_tick=tick;
        }
        at+=4;
    }
    for (i,m) in blocks.into_remainder().iter_mut().enumerate(){
        let age=tick.wrapping_sub(m.sent_tick);
        if rel_quiet(m.sent_tick,tick) {
            if track{*next_wait=(*next_wait).min(RESEND_TICKS-age);}
        }else{emit(m.seq,bodies[at+i].bytes());m.sent_tick=tick;}
    }
}

#[derive(Default)]
struct RelQueue {
    #[cfg(not(feature="udp-queue-soa"))]
    entries:VecDeque<RelOut>,
    #[cfg(feature="udp-queue-soa")]
    meta:VecDeque<RelMeta>,
    #[cfg(feature="udp-queue-soa")]
    bodies:VecDeque<Body>,
}
impl RelQueue {
    fn capacity(&self)->usize{
        #[cfg(not(feature="udp-queue-soa"))]
        {self.entries.capacity()}
        #[cfg(feature="udp-queue-soa")]
        {self.meta.capacity().min(self.bodies.capacity())}
    }
    #[inline]
    fn len(&self)->usize {
        #[cfg(not(feature="udp-queue-soa"))]
        {self.entries.len()}
        #[cfg(feature="udp-queue-soa")]
        {debug_assert_eq!(self.meta.len(),self.bodies.len());self.meta.len()}
    }
    #[inline]
    fn is_empty(&self)->bool{self.len()==0}
    #[inline]
    fn front_seq(&self)->Option<u32>{
        #[cfg(not(feature="udp-queue-soa"))]
        {self.entries.front().map(|m|m.seq)}
        #[cfg(feature="udp-queue-soa")]
        {self.meta.front().map(|m|m.seq)}
    }
    #[inline]
    fn back_seq(&self)->Option<u32>{
        #[cfg(not(feature="udp-queue-soa"))]
        {self.entries.back().map(|m|m.seq)}
        #[cfg(feature="udp-queue-soa")]
        {self.meta.back().map(|m|m.seq)}
    }
    #[inline]
    fn push_back(&mut self,m:RelOut){
        #[cfg(not(feature="udp-queue-soa"))]
        {self.entries.push_back(m);}
        #[cfg(feature="udp-queue-soa")]
        {
            self.meta.push_back(RelMeta{seq:m.seq,sent_tick:m.sent_tick});
            self.bodies.push_back(m.body);
            debug_assert_eq!(self.meta.len(),self.bodies.len());
        }
    }
    #[inline]
    fn pop_front(&mut self)->Option<RelOut>{
        #[cfg(not(feature="udp-queue-soa"))]
        {self.entries.pop_front()}
        #[cfg(feature="udp-queue-soa")]
        {
            let m=self.meta.pop_front()?;
            let body=self.bodies.pop_front().expect("reliable queue body");
            Some(RelOut{seq:m.seq,sent_tick:m.sent_tick,body})
        }
    }
    #[inline]
    fn clear(&mut self){
        #[cfg(not(feature="udp-queue-soa"))]
        {self.entries.clear();}
        #[cfg(feature="udp-queue-soa")]
        {self.meta.clear();self.bodies.clear();}
    }
    // Return the earliest remaining deadline, or reject if any suffix
    // row is due. A newly appended NEVER tail makes the whole suffix
    // ineligible immediately; there is no need to scan its old prefix.
    // The caller separately accounts for the already certified prefix.
    #[inline]
    fn quiet_wait(&self,skip:usize,tick:u32,vector:bool,track:bool)->Option<u32>{
        if skip>=self.len(){return Some(RESEND_TICKS);}
        #[cfg(not(feature="udp-queue-soa"))]
        let last=self.entries.back().unwrap().sent_tick;
        #[cfg(feature="udp-queue-soa")]
        let last=self.meta.back().unwrap().sent_tick;
        if !rel_quiet(last,tick){return None;}
        #[cfg(all(feature="udp-queue-soa",target_arch="x86_64"))]
        if vector {
            let (a,b)=self.meta.as_slices();
            let first=a.len();
            let a=&a[skip.min(first)..];
            let b=&b[skip.saturating_sub(first).min(b.len())..];
            // Startup detection (or the explicit test guard) is required.
            return unsafe{
                Some(rel_quiet_slice(a,tick,track)?.min(rel_quiet_slice(b,tick,track)?))
            };
        }
        let _=vector;
        #[cfg(not(feature="udp-queue-soa"))]
        let rows=self.entries.iter().skip(skip).map(|m|m.sent_tick);
        #[cfg(feature="udp-queue-soa")]
        let rows=self.meta.iter().skip(skip).map(|m|m.sent_tick);
        let mut wait=RESEND_TICKS;
        for sent in rows{
            if !rel_quiet(sent,tick){return None;}
            if track{wait=wait.min(RESEND_TICKS-tick.wrapping_sub(sent));}
        }
        Some(wait)
    }
    #[cfg(test)]
    #[inline]
    fn all_quiet(&self,skip:usize,tick:u32,vector:bool)->bool{
        self.quiet_wait(skip,tick,vector,false).is_some()
    }
    #[inline]
    fn emit_due(&mut self,skip:usize,tick:u32,track:bool,next_wait:&mut u32,
                vector:bool,mut emit:impl FnMut(u32,&[u8])){
        #[cfg(all(feature="udp-queue-soa",target_arch="x86_64"))]
        if vector {
            let (a,b)=self.meta.as_mut_slices();
            let first=a.len();
            let sa=skip.min(first);
            let sb=skip.saturating_sub(first).min(b.len());
            // Logical deque offsets remain valid even when either ring
            // wraps at a different physical index.
            unsafe{
                rel_emit_slice(&mut a[sa..],sa,&self.bodies,tick,track,next_wait,&mut emit);
                rel_emit_slice(&mut b[sb..],first+sb,&self.bodies,tick,track,next_wait,&mut emit);
            }
            return;
        }
        let _=vector;
        #[cfg(not(feature="udp-queue-soa"))]
        for m in self.entries.iter_mut().skip(skip){
            let age=tick.wrapping_sub(m.sent_tick);
            if m.sent_tick!=NEVER&&age<RESEND_TICKS {
                if track{*next_wait=(*next_wait).min(RESEND_TICKS-age);}
                continue;
            }
            emit(m.seq,m.body.bytes());m.sent_tick=tick;
        }
        #[cfg(feature="udp-queue-soa")]
        for (i,m) in self.meta.iter_mut().enumerate().skip(skip){
            let age=tick.wrapping_sub(m.sent_tick);
            if m.sent_tick!=NEVER&&age<RESEND_TICKS {
                if track{*next_wait=(*next_wait).min(RESEND_TICKS-age);}
                continue;
            }
            emit(m.seq,self.bodies[i].bytes());m.sent_tick=tick;
        }
    }
    fn iter(&self)->impl Iterator<Item=(u32,u32,&Body)>+'_{
        #[cfg(not(feature="udp-queue-soa"))]
        {self.entries.iter().map(|m|(m.seq,m.sent_tick,&m.body))}
        #[cfg(feature="udp-queue-soa")]
        {self.meta.iter().zip(&self.bodies).map(|(m,b)|(m.seq,m.sent_tick,b))}
    }
}


// The receiver never stores more than 64 out-of-order messages. The
// optional descending flat array retains its allocation between bursts;
// releasing the smallest sequence is normally a pop from the end.
enum Reorder {
    Tree(BTreeMap<u32,Body>),
    Flat(Vec<(u32,Body)>),
}
impl Default for Reorder {
    fn default()->Self {Self::Tree(BTreeMap::new())}
}
impl Reorder {
    fn new(flat:bool)->Self {if flat{Self::Flat(Vec::new())}else{Self::default()}}
    #[inline]
    fn insert(&mut self,seq:u32,bytes:&[u8],mode:BodyMode) {
        match self {
            Self::Tree(tree)=>{
                if tree.len()<64{tree.entry(seq).or_insert_with(||Body::copy(bytes,mode));}
            }
            Self::Flat(items)=>{
                if items.len()<64 {
                    if let Err(i)=items.binary_search_by(|(s,_)|seq.cmp(s)) {
                        items.insert(i,(seq,Body::copy(bytes,mode)));
                    }
                }
            }
        }
    }
    #[inline]
    fn lowest(&self)->Option<u32> {
        match self {
            Self::Tree(tree)=>tree.first_key_value().map(|(&seq,_)|seq),
            Self::Flat(items)=>items.last().map(|(seq,_)|*seq),
        }
    }
    #[inline]
    fn remove(&mut self,seq:u32)->Option<Body> {
        match self {
            Self::Tree(tree)=>tree.remove(&seq),
            Self::Flat(items)=>{
                if items.last().is_some_and(|(s,_)|*s==seq) {
                    return items.pop().map(|(_,body)|body);
                }
                // Defensive exact lookup also preserves the tree behavior
                // on unusual sequence histories (including wraparound).
                let i=items.binary_search_by(|(s,_)|seq.cmp(s)).ok()?;
                Some(items.remove(i).1)
            }
        }
    }
}

// In the lazy physical layout the common never-reordered session
// retains only a null pointer and a mode bit. Allocate the original
// container on the first actual gap and reuse it thereafter.
struct ReorderSlot {
    #[cfg(not(feature="udp-lazy-reorder"))]
    state:Reorder,
    #[cfg(feature="udp-lazy-reorder")]
    state:Option<Box<Reorder>>,
    #[cfg(feature="udp-lazy-reorder")]
    flat:bool,
}
impl Default for ReorderSlot {
    fn default()->Self{Self::new(false)}
}
impl ReorderSlot {
    fn new(flat:bool)->Self{
        #[cfg(not(feature="udp-lazy-reorder"))]
        {Self{state:Reorder::new(flat)}}
        #[cfg(feature="udp-lazy-reorder")]
        {Self{state:None,flat}}
    }
    #[inline]
    fn insert(&mut self,seq:u32,bytes:&[u8],mode:BodyMode){
        #[cfg(not(feature="udp-lazy-reorder"))]
        self.state.insert(seq,bytes,mode);
        #[cfg(feature="udp-lazy-reorder")]
        {
            let flat=self.flat;
            self.state.get_or_insert_with(||Box::new(Reorder::new(flat))).insert(seq,bytes,mode);
        }
    }
    #[inline]
    fn lowest(&self)->Option<u32>{
        #[cfg(not(feature="udp-lazy-reorder"))]
        {self.state.lowest()}
        #[cfg(feature="udp-lazy-reorder")]
        {self.state.as_deref().and_then(Reorder::lowest)}
    }
    #[inline]
    fn remove(&mut self,seq:u32)->Option<Body>{
        #[cfg(not(feature="udp-lazy-reorder"))]
        {self.state.remove(seq)}
        #[cfg(feature="udp-lazy-reorder")]
        {self.state.as_deref_mut()?.remove(seq)}
    }
}

// Shared parser/ordering algorithm used by both ownership backends.
#[derive(Default)]
struct RxReliable {
    next:u32,
    ooo:ReorderSlot,
    // Exact minimum of accepted out-of-order keys in hint mode. Updated
    // only on reorder mutations, not on the common in-order arrival.
    next_pending:Option<u32>,
}
impl RxReliable {
    fn new()->Self {Self{next:1,ooo:ReorderSlot::new(tuning().flat_reorder),next_pending:None}}
    fn receive(&mut self,rel:ReliableIter<'_>,conn:u32,inbox:&mut Vec<NetEv>,count:&mut u32)->bool {
        let cfg=tuning();
        self.receive_mode(rel,conn,inbox,count,cfg.fast_frame,cfg.reorder_hint,cfg.rel_body)
    }
    fn receive_mode(&mut self,rel:ReliableIter<'_>,conn:u32,inbox:&mut Vec<NetEv>,count:&mut u32,
                    fast_frame:bool,hint:bool,mode:BodyMode)->bool {
        let mut ok=true;
        for (seq,body) in rel {
            if seq<self.next {continue;}
            if seq>self.next {
                self.ooo.insert(seq,body,mode);
                if hint{self.next_pending=self.ooo.lowest();}
                continue;
            }
            ok&=deliver_mode(body,conn,inbox,count,fast_frame);
            self.next+=1;
            // If the minimum is strictly greater than the expected
            // sequence, or the buffer is empty, that key cannot exist.
            // A smaller minimum is not grounds to skip the exact lookup.
            while !hint||self.next_pending.is_some_and(|min|min<=self.next) {
                let Some(body)=self.ooo.remove(self.next)else{break;};
                if hint{self.next_pending=self.ooo.lowest();}
                ok&=deliver_mode(body.bytes(),conn,inbox,count,fast_frame);
                self.next+=1;
            }
        }
        ok
    }
}

// Earliest possible resend deadline for the prefix that existed at
// the end of the previous send. ACK removal can only make this bound
// conservative (too early). Newly appended messages never use it.
#[derive(Default)]
struct ResendHint { at:u32, wait:u32 }
impl ResendHint {
    #[inline]
    fn remaining(&self,tick:u32)->u32 {
        self.wait.saturating_sub(tick.wrapping_sub(self.at))
    }
    #[inline]
    fn record(&mut self,tick:u32,wait:u32) {
        self.at=tick;
        // Preserve the original NEVER sentinel at u32::MAX.
        self.wait=if tick==NEVER{0}else{wait};
    }
}

#[derive(Default)]
pub struct SessState {
    out: RelQueue,
    submitted_next:u32,
    burst:Burst,
    rings:Lease,backing:Lease,
    waiting:VecDeque<Waiting>,
    next_seq: u32,
    out_bytes: usize,
    rx: RxReliable,
    resend:ResendHint,
}
impl SessState {
    fn acknowledge(&mut self,ack:u32) {
        self.acknowledge_mode(ack,tuning().ack_clear);
    }
    fn acknowledge_mode(&mut self,ack:u32,clear:bool) {
        let ack=ack.min(self.submitted_next);
        // Entries are assigned consecutively by send_tick and only a
        // prefix can be removed. Check the actual endpoints and length
        // before using the no-wrap interval proof. For an entire covered
        // interval, destruction is still required, but reading each body
        // length and subtracting it is not.
        if clear&&self.out.len()>=4 {
            let first=self.out.front_seq().unwrap();
            let last=self.out.back_seq().unwrap();
            if last<ack&&last.checked_sub(first).is_some_and(|n|n as usize==self.out.len()-1) {
                self.out.clear();
                self.out_bytes=0;
                self.burst.release(0);
                self.burst.visible=0;self.burst.credit.clear();
                self.release_empty();
                return;
            }
        }
        // Keep the whole prefix charged until every owned body is gone.
        // Release once per ACK instead of a contended RMW per packet.
        let mut freed=0;
        while self.out.front_seq().is_some_and(|seq|seq<ack) {
            let m=self.out.pop_front().unwrap();
            self.out_bytes-=m.body.bytes().len();
            freed+=m.body.private_bytes();
            self.burst.visible-=self.burst.credit.pop_front().unwrap_or(0) as usize;
        }
        self.backing.resize_down(self.backing.0.saturating_sub(freed));
        self.burst.release(self.out_bytes);
        self.release_empty();
    }
}

// A View has one owner during fanout, and is destroyed on disconnect
// before its slot can be reused. In split-reliable mode only that
// viewer's send_tick mutates SessState: RX only publishes frontiers.
// The following is an owner-local certificate, not shared lock state.
// No new atomic or cross-worker notification is needed.
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
enum QuietMode{Off,Empty,Deadline}
impl QuietMode{
    fn configured()->Self{
        match std::env::var("TIDE_TX_QUIET").as_deref().unwrap_or("off"){
            "off"=>Self::Off,"empty"=>Self::Empty,"deadline"=>Self::Deadline,
            v=>panic!("unknown TIDE_TX_QUIET={v}; use off, empty or deadline"),
        }
    }
}
const QUIET_EMPTY:u32=u32::MAX;
#[derive(Default)]
pub(crate) struct QuietTx {
    pending_control:bool,
    prefix:usize,
    metered:bool,
    raw:Lease,
    pub(crate) before_visibility:Option<usize>,
    fixed:Option<(usize,[u8;FRAME_BYTES])>,
    last:u32,
    next:u32,
    ack:u32,
    // 0: no certificate. MAX: empty queue. Otherwise conservative
    // remaining ticks until ANY existing reliable entry could be due.
    wait:u32,
}
impl QuietTx {
    #[inline]
    fn invalidate(&mut self){self.wait=0;}
    #[inline]
    fn resume(&mut self,tick:u32,read_ack:impl FnOnce()->u32)->Option<u32>{
        if self.wait==0||tick!=self.last.wrapping_add(1){return None;}
        if self.wait!=QUIET_EMPTY{
            // The equality check is deliberately conservative: even an
            // ACK which would remove nothing falls back. No ACK read is
            // needed at all when the send-owned queue is empty.
            if self.wait<=1||read_ack()!=self.ack{return None;}
            self.wait-=1;
            // Preserve the reference NEVER sentinel's conservative
            // invalidation at the wrap tick. The current prefix is still
            // quiet, but make the following tick use the ordinary path.
            if tick==NEVER{self.wait=0;}
        }
        self.last=tick;
        Some(self.next)
    }
    #[inline]
    fn record(&mut self,mode:QuietMode,st:&SessState,ack:Option<u32>,tick:u32,track:bool){
        if mode==QuietMode::Off{return;}
        self.last=tick;self.next=st.submitted_next;
        if st.out.is_empty(){
            debug_assert_eq!(st.out_bytes,0);
            self.wait=QUIET_EMPTY;
        }else if mode==QuietMode::Deadline&&track{
            if let Some(ack)=ack{
                self.ack=ack;
                self.wait=st.resend.remaining(tick);
                debug_assert!(self.wait<=RESEND_TICKS);
            }else{self.wait=0;}
        }else{self.wait=0;}
    }
}

// Receive-owned reordering and send-owned reliable backlog exchange only
// monotonically advancing cumulative sequence frontiers. No payload or
// mutable container is shared between the two owners in split mode.
// Group by exclusive writer. The opt-in alignment places RX and TX
// frontiers on separate 64-byte lines on the scoring x86-64 target,
// and isolates them from session lock/identity fields. The unaligned
// control retains three adjacent u32 atomics.
#[repr(C)]
#[cfg_attr(feature="udp-mailbox-isolated",repr(align(64)))]
struct RxFrontier {
    peer_ack:AtomicU32,recv_next:AtomicU32,
    // Diagnostic only. This range cannot retire queued data.
    last_clamp:AtomicU64,
}
#[repr(C)]
#[cfg_attr(feature="udp-mailbox-isolated",repr(align(64)))]
struct TxFrontier {published_next:AtomicU32}
#[repr(C)]
struct ReliableMailbox {rx:RxFrontier,tx:TxFrontier}
static ACK_CLAMPS:AtomicU64=AtomicU64::new(0);
static REL_RETRIES:AtomicU64=AtomicU64::new(0);
static CLAMP_RETRIES:AtomicU64=AtomicU64::new(0);
pub(crate) fn retry_window()->[u64;3]{
    [&ACK_CLAMPS,&REL_RETRIES,&CLAMP_RETRIES].map(|v|v.swap(0,Ordering::Relaxed))
}
impl ReliableMailbox {
    fn new()->Self {Self{
        rx:RxFrontier{peer_ack:AtomicU32::new(1),recv_next:AtomicU32::new(1),last_clamp:AtomicU64::new(0)},
        tx:TxFrontier{published_next:AtomicU32::new(1)},
    }}
    #[inline]
    fn acknowledge(&self,ack:u32,fast:bool) {
        self.acknowledge_mode(ack,fast,tuning().ack_owner);
    }
    // Exactly one receive owner per Session calls this; the send side
    // only loads peer_ack. No other thread writes the ACK frontier.
    fn acknowledge_mode(&self,ack:u32,fast:bool,owner:bool) {
        // The cumulative ACK never decreases. If the incoming sequence
        // is already covered, no later sender publication can make it
        // advance. In this case skip the acquire of the TX frontier.
        let observed=if fast {
            let old=self.rx.peer_ack.load(Ordering::Relaxed);
            if ack<=old{return;}
            Some(old)
        }else{None};
        // Never retain an ACK for messages not yet assigned/published.
        // A malformed high ACK cannot suppress future reliable messages.
        let published=self.tx.published_next.load(Ordering::Acquire);
        if ack>published{
            self.rx.last_clamp.store((published as u64)<<32|ack as u64,Ordering::Relaxed);
            ACK_CLAMPS.fetch_add(1,Ordering::Relaxed);
        }
        let ack=ack.min(published);
        let old=observed.unwrap_or_else(||self.rx.peer_ack.load(Ordering::Relaxed));
        if ack>old {
            // The unique receiver is the only writer, so its observed
            // old value cannot be changed by another writer. Keep the
            // reference atomic max as an independent A/B alternative.
            if owner{self.rx.peer_ack.store(ack,Ordering::Release);}
            else{self.rx.peer_ack.fetch_max(ack,Ordering::Release);}
        }
    }
    fn clamped(&self,seq:u32)->bool{
        let range=self.rx.last_clamp.load(Ordering::Relaxed);
        (range>>32) as u32<=seq&&seq<(range as u32)
    }
    // Count only retries accepted by the kernel, including prefix sends.
    // A matching range is correlation, not proof the original ACK was valid.
    fn accepted_retry(&self,seq:u32){
        REL_RETRIES.fetch_add(1,Ordering::Relaxed);
        if self.clamped(seq){CLAMP_RETRIES.fetch_add(1,Ordering::Relaxed);}
    }
    #[inline]
    fn publish_next(&self,next:u32,fast:bool) {
        // The session mutex serializes TX publication. Only the numeric
        // frontier is shared: no reliable payload is accessed through
        // it. A repeated value needs no second release store.
        if !fast||self.tx.published_next.load(Ordering::Relaxed)!=next {
            self.tx.published_next.store(next,Ordering::Release);
        }
    }
}

// Only requested disconnects cross ownership. Ordinary RX, ACK and
// timeout updates never acquire this notification lock.
type KillQueue=Arc<Mutex<Vec<(SocketAddr,u32)>>>;
struct KillNotice {conn:u32,queue:KillQueue}

// The native-address build stores typed Linux sockaddr values by
// value, not raw pointers. They are created once at session admission;
// queued packets own their destination even after a disconnect.
#[cfg(all(target_os="linux",feature="udp-native-address"))]
#[derive(Clone,Copy)]
enum NativeAddress {
    V4(libc::sockaddr_in),
    V6(libc::sockaddr_in6),
}
#[cfg(all(target_os="linux",feature="udp-native-address"))]
impl NativeAddress {
    fn new(addr:SocketAddr)->Self{
        match addr {
            SocketAddr::V4(v)=>Self::V4(libc::sockaddr_in{
                sin_family:libc::AF_INET as libc::sa_family_t,
                sin_port:v.port().to_be(),
                sin_addr:libc::in_addr{s_addr:u32::from_ne_bytes(v.ip().octets())},
                sin_zero:[0;8],
            }),
            SocketAddr::V6(v)=>Self::V6(libc::sockaddr_in6{
                sin6_family:libc::AF_INET6 as libc::sa_family_t,
                sin6_port:v.port().to_be(),
                sin6_flowinfo:v.flowinfo().to_be(),
                sin6_addr:libc::in6_addr{s6_addr:v.ip().octets()},
                sin6_scope_id:v.scope_id(),
            }),
        }
    }
    #[inline]
    fn raw(&self)->(*mut libc::c_void,libc::socklen_t){
        // Linux sendmsg/sendmmsg read the destination bytes. The
        // descriptor ABI takes a mutable pointer, but no user address
        // storage is written. The typed value lives through the call.
        match self{
            Self::V4(v)=>(std::ptr::from_ref(v).cast_mut().cast(),std::mem::size_of::<libc::sockaddr_in>() as _),
            Self::V6(v)=>(std::ptr::from_ref(v).cast_mut().cast(),std::mem::size_of::<libc::sockaddr_in6>() as _),
        }
    }
}
#[cfg(all(target_os="linux",feature="udp-native-address"))]
type SendAddress=NativeAddress;
#[cfg(not(all(target_os="linux",feature="udp-native-address")))]
type SendAddress=SocketAddr;

#[cfg(test)]
fn test_send_address(addr:SocketAddr)->SendAddress{
    #[cfg(all(target_os="linux",feature="udp-native-address"))]
    {NativeAddress::new(addr)}
    #[cfg(not(all(target_os="linux",feature="udp-native-address")))]
    {addr}
}

pub struct Session {
    pub id: u32,
    pub addr: SocketAddr,
    #[cfg(all(target_os="linux",feature="udp-native-address"))]
    native_addr:NativeAddress,
    pub sock: usize,
    pub kill: AtomicBool,
    snapshot:AtomicU32,
    st: Mutex<SessState>,
    mailbox:ReliableMailbox,
    kill_notice:Option<KillNotice>,
}
impl Session {
    #[inline]
    fn send_address(&self)->SendAddress{
        #[cfg(all(target_os="linux",feature="udp-native-address"))]
        {self.native_addr}
        #[cfg(not(all(target_os="linux",feature="udp-native-address")))]
        {self.addr}
    }
    pub(crate) fn request_kill(&self) {
        if let Some(notice)=&self.kill_notice {
            if !self.kill.swap(true,Ordering::AcqRel) {
                notice.queue.lock().unwrap().push((self.addr,notice.conn));
            }
        }else{self.kill.store(true,Ordering::Relaxed);}
    }
}

/// The server's sockets, one per port. Fan-out workers send on them too.
static SOCKETS: OnceLock<Vec<UdpSocket>> = OnceLock::new();

fn sockets() -> &'static [UdpSocket] {
    SOCKETS.get().map(|v| v.as_slice()).unwrap_or(&[])
}

/// Sender threads (when `--senders N` > 0): fan-out workers hand packed
/// batches to these instead of calling sendmmsg themselves, so the kernel's
/// send work happens off the tick's critical path. One channel per thread;
/// a socket always uses the same thread, so a client's datagrams stay in order.
// The bounded backend applies backpressure rather than dropping any
// queued reliable or unreliable segments. Keep FIFO ownership per socket.
enum SendQueue {
    Unbounded(std::sync::mpsc::Sender<Vec<Out>>),
    Bounded(std::sync::mpsc::SyncSender<Vec<Out>>),
}
impl SendQueue {
    fn channel(capacity:usize)->(Self,std::sync::mpsc::Receiver<Vec<Out>>) {
        if capacity==0 {
            let (tx,rx)=std::sync::mpsc::channel();
            (Self::Unbounded(tx),rx)
        }else{
            let (tx,rx)=std::sync::mpsc::sync_channel(capacity);
            (Self::Bounded(tx),rx)
        }
    }
    fn send(&self,q:Vec<Out>)->Result<(),std::sync::mpsc::SendError<Vec<Out>>> {
        match self {
            Self::Unbounded(tx)=>tx.send(q),
            Self::Bounded(tx)=>tx.send(q),
        }
    }
}
static SENDERS:OnceLock<Vec<SendQueue>>=OnceLock::new();

use crate::spsc::{self,Producer,Consumer,Progress,PushError};
type SendBatch=Vec<Out>;

// One outstanding sample per process. Queue ownership keeps a nonempty Vec's
// allocation alive until after its send, including ring staging and fallbacks.
static PROBE_ADDR: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
static PROBE_TIME: Mutex<Option<Instant>> = Mutex::new(None);
thread_local! { static PROBE_SEQ: std::cell::Cell<u32> = const { std::cell::Cell::new(0) }; }

#[inline]
fn probe_due(enabled:bool)->bool {
    enabled && PROBE_SEQ.with(|n| { let i=n.get(); n.set(i.wrapping_add(1)); i % 4096 == 0 })
}

// Inline workers dispatch and service the same batch synchronously.
// Sample actual syscalls without competing for the async handoff slot.
#[inline]
fn sample_inline(enabled:bool,descriptors:usize)->Option<(Instant,Instant,usize)> {
    if descriptors==0 || !probe_due(enabled){return None}
    let now=Instant::now();
    Some((now,now,descriptors))
}

fn sample_dispatch(q: &SendBatch) {
    if !probe_due(tuning().fanout_counters) || PROBE_ADDR.load(Ordering::Relaxed) != 0 { return; }
    let mut time = PROBE_TIME.lock().unwrap();
    if PROBE_ADDR.load(Ordering::Relaxed) == 0 {
        *time = Some(Instant::now());
        PROBE_ADDR.store(q.as_ptr() as usize, Ordering::Release);
    }
}

fn sample_service(q: &SendBatch) -> Option<(Instant,Instant,usize)> {
    if !tuning().fanout_counters || PROBE_ADDR.load(Ordering::Acquire) != q.as_ptr() as usize {
        return None;
    }
    let queued = PROBE_TIME.lock().unwrap().take()?;
    PROBE_ADDR.store(0, Ordering::Release);
    Some((queued, Instant::now(), q.len()))
}

fn report_service(sample: Option<(Instant,Instant,usize)>, socket: usize, grouped: usize, drops: usize) {
    if let Some((queued, started, descriptors)) = sample {
        let service = started.elapsed();
        eprintln!("udp_send_sample socket={socket} descriptors={descriptors} service_batches={grouped} dispatch_to_service_us={} service_us={} service_drops={drops}",
            started.duration_since(queued).as_micros(), service.as_micros());
    }
}
// Bound service in four-owner subquanta, keeping the same ownership
// and completion primitives. Adaptive scheduling uses only the
// already acquired ready snapshot, never a queue-length estimate.
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
enum RingQuantum{Fixed(usize),Adaptive}
impl RingQuantum{
    fn configured()->Self{
        match std::env::var("TIDE_TX_RING_QUANTUM").as_deref().unwrap_or("4"){
            "4"=>Self::Fixed(4),"8"=>Self::Fixed(8),"16"=>Self::Fixed(16),
            "adaptive"=>Self::Adaptive,
            v=>panic!("unknown TIDE_TX_RING_QUANTUM={v}; use 4, 8, 16 or adaptive"),
        }
    }
    #[inline]
    fn limit(self,sparse:bool,ready:u64)->usize{
        match self{
            Self::Fixed(n)=>n,
            Self::Adaptive if sparse=>match ready.count_ones(){
                1=>16,2=>8,_=>4,
            },
            Self::Adaptive=>4,
        }
    }
}

// Only the experiment changes the physical cache-line layout.
// Separate the mutable ready word and sleep arm from each other and
// the immutable thread handle / configuration. 128B also separates
// neighboring 64B lines on the target; the control stays transparent.
#[cfg_attr(feature="udp-wake-isolated",repr(align(128)))]
#[cfg_attr(not(feature="udp-wake-isolated"),repr(transparent))]
#[derive(Default)]
struct WakeArm(AtomicBool);
impl std::ops::Deref for WakeArm{
    type Target=AtomicBool;
    #[inline] fn deref(&self)->&AtomicBool{&self.0}
}
#[cfg_attr(feature="udp-wake-isolated",repr(align(128)))]
#[cfg_attr(not(feature="udp-wake-isolated"),repr(transparent))]
#[derive(Default)]
struct WakeReady(AtomicU64);
impl std::ops::Deref for WakeReady{
    type Target=AtomicU64;
    #[inline] fn deref(&self)->&AtomicU64{&self.0}
}

// Every gate mutation is an acquire/release RMW. The producer
// publishes its lane before notifying; an idle receiver arms and
// rechecks every lane before sleeping. If notification precedes arm,
// the arm acquires the RMW chain. If it follows arm, one notifier
// disarms and unparks; the retained token covers the race with park.
#[repr(align(64))]
#[cfg_attr(feature="udp-wake-isolated",repr(C))]
#[derive(Default)]
struct RingWake {
    thread:OnceLock<std::thread::Thread>,
    sparse:bool,
    coalesce:bool,
    fused:bool,
    armed:WakeArm,
    ready:WakeReady,
}
impl RingWake {
    const ARM:u64=1u64<<63;
    const LANES:u64=Self::ARM-1;
    #[inline]
    fn unpark(&self){
        if let Some(t)=self.thread.get(){t.unpark();}
    }
    #[inline]
    fn publish_lane(&self,lane:usize,gated:bool){
        if self.fused{
            debug_assert!(self.sparse&&gated&&lane<63);
            // One RMW both publishes readiness and samples sleep state.
            // If the receiver armed first, the first mark in its empty
            // epoch supplies a retained token. If the mark came first,
            // the receiver's arm RMW acquires it and sees pending work.
            let before=self.ready.fetch_or(1u64<<lane,Ordering::AcqRel);
            if before&Self::ARM!=0&&before&Self::LANES==0{self.unpark();}
            return;
        }
        // Publication of the forward written cursor precedes this
        // mark. The sender's exchange acquires the ready-bit RMW
        // chain. Never clear an individual lane bit after servicing
        // it: a concurrent producer may already have marked it.
        if self.sparse{
            debug_assert!(lane<64);
            let before=self.ready.fetch_or(1u64<<lane,Ordering::AcqRel);
            // Every nonempty ready epoch starts with a notifier.
            // An exchange that consumes this mark must acquire the
            // whole RMW chain; if not exchanged, arm/recheck sees the
            // pending mask or the first notifier supplies a token.
            if self.coalesce&&before!=0{return;}
        }
        self.notify(gated);
    }
    #[inline]
    fn take_ready(&self)->u64{
        if self.fused{self.ready.fetch_and(Self::ARM,Ordering::AcqRel)&Self::LANES}
        else{self.ready.swap(0,Ordering::AcqRel)}
    }
    #[inline]
    fn has_ready(&self)->bool{
        let mask=self.ready.load(Ordering::Acquire);
        if self.fused{mask&Self::LANES!=0}else{mask!=0}
    }
    #[inline]
    fn other_ready(&self,lane:usize)->bool{
        debug_assert!(self.sparse&&lane<64);
        let mask=self.ready.load(Ordering::Acquire);
        let lanes=if self.fused{mask&Self::LANES}else{mask};
        lanes&!(1u64<<lane)!=0
    }
    #[inline]
    fn notify(&self,gated:bool){
        if self.fused{
            // Explicit drain/retry notification can claim the arm
            // independently. Clearing it never clears a lane mark.
            let before=self.ready.fetch_and(Self::LANES,Ordering::AcqRel);
            if before&Self::ARM!=0{self.unpark();}
        }else if !gated||self.armed.swap(false,Ordering::AcqRel){
            self.unpark();
        }
    }
    #[inline]
    fn arm(&self){
        if self.fused{self.ready.fetch_or(Self::ARM,Ordering::AcqRel);}
        else{self.armed.swap(true,Ordering::AcqRel);}
    }
    #[inline]
    fn disarm(&self){
        if self.fused{self.ready.fetch_and(Self::LANES,Ordering::AcqRel);}
        else{self.armed.swap(false,Ordering::AcqRel);}
    }
}
// The optional reverse receiver is claimed together with its unique
// forward producer. Lane identity cannot be mismatched by claim order.
struct RingEndpoint {
    high_water: usize,
    publications: usize,
    index:usize,
    outgoing:Producer<SendBatch>,
    returned:Option<spsc::CacheConsumer<ReturnRecord>>,
    // Lazily allocated, bounded by ring_publish <= 4. Only this
    // endpoint's owner can stage, publish or recover these batches.
    pending:spsc::Staging<SendBatch>,
}
impl RingEndpoint {
    fn observe_depth(&mut self, sender: usize) {
        if !tuning().fanout_counters { return; }
        let depth = self.outgoing.observed_depth();
        self.high_water = self.high_water.max(depth);
        self.publications += 1;
        if self.publications == 4096 {
            eprintln!("udp_ring_sample sender={sender} lane={} publications={} observed_queue_high_water_batches={}",self.index,self.publications,self.high_water);
            self.high_water=0;
            self.publications=0;
        }
    }
}
struct RingSender {
    available:Mutex<Vec<RingEndpoint>>,
    progress:Vec<Progress<SendBatch>>,
    wake:Arc<RingWake>,
}
static RING_SENDERS:OnceLock<Vec<RingSender>>=OnceLock::new();
fn async_senders()->usize {
    RING_SENDERS.get().map(|v|v.len()).or_else(||SENDERS.get().map(|v|v.len())).unwrap_or(0)
}
pub(crate) fn inline_fanout_available()->bool{async_senders()==0}

// Recycling is optional caching, not delivery. A failed try_lock
// discards only ownership of an already-processed allocation; the
// closure and its captured values are dropped without holding the lock.
fn recycle_with<T>(lock:&Mutex<T>,nonblocking:bool,f:impl FnOnce(&mut T))->bool{
    if nonblocking{
        match lock.try_lock(){
            Ok(mut value)=>{f(&mut *value);true}
            Err(_)=>false,
        }
    }else{
        f(&mut *lock.lock().unwrap());true
    }
}

// Return traffic is allocation caching only. Never wait for space
// or notify a sleeping world worker: on Full/Closed, drop the record.
#[cfg(not(feature="udp-reverse-compact"))]
type ReturnRecord=PreparedRecycle;
#[cfg(feature="udp-reverse-compact")]
type ReturnRecord=CompactReturn;

struct ReverseSender {
    tx:Producer<ReturnRecord>,
    budget:usize,
}
impl ReverseSender {
    fn offer(&mut self,q:SendBatch,compact_pool:bool,classified:bool)->bool{
        if q.len()>BATCH{return false;}
        #[cfg(not(feature="udp-reverse-compact"))]
        let record={
            let mut record=PreparedRecycle::new(q,compact_pool);
            if !record.limit_retained(self.budget,classified){return false;}
            record
        };
        #[cfg(feature="udp-reverse-compact")]
        let Some(record)=CompactReturn::new(q,self.budget,compact_pool,classified)else{return false;};
        self.tx.try_push(record).is_ok()
    }
}

fn complete_batch(q:SendBatch,st:&NetStats,delta:&mut TrafficDelta,
                  preferred:Option<&Mutex<RecyclePool>>,returned:Option<&mut ReverseSender>) {
    let sock=q[0].socket_index();
    let sample = sample_service(&q);
    let (dropped,bytes)=send_batch(&sockets()[sock],&q);
    report_service(sample, sock, 1, dropped);
    delta.sent(st,bytes,dropped);
    recycle_completed(q,preferred,returned);
}

fn recycle_completed(mut q:SendBatch,preferred:Option<&Mutex<RecyclePool>>,returned:Option<&mut ReverseSender>){
    let sock=q[0].socket_index();
    let cfg=tuning();
    if let Some(returned)=returned{
        // Every syscall and accounting operation is already complete.
        // The forward completion frontier is published by the caller
        // only after this nonblocking ownership transfer returns.
        returned.offer(q,cfg.compact_pool,cfg.size_classes);
        return;
    }
    let nonblocking=cfg.recycle_try;
    if let Some(pool)=preferred.or_else(||recycle_pool(sock)) {
        if cfg.recycle_stage&&q.len()<=BATCH{
            // Extract shared ownership, release snapshots, and reset
            // compact plans before acquiring the common pool lock.
            let mut prepared=PreparedRecycle::new(q,cfg.compact_pool);
            recycle_with(pool,nonblocking,|pool|pool.accept_prepared(&mut prepared));
            // Rejected allocations remain in prepared and are dropped
            // only after recycle_with has released the mutex.
        }else{
            recycle_with(pool,nonblocking,move|pool|pool.give(q));
        }
    }else{
        // Move capture is important: a busy pool drops the batch
        // immediately rather than retaining another unbounded queue.
        recycle_with(&RETURNED,nonblocking,move|r|{
            if r.len()<1<<16 {r.extend(q.drain(..).filter_map(|o|o.buf.recycle()));}
        });
    }
}

// Only adjacent same-socket complete batches, with a total <=BATCH.
// Do not move entries or join scatter plans. Every original vector
// remains the owner of its data and is recycled independently.
#[cfg(target_os="linux")]
fn contiguous_group_end(owners:&[Option<SendBatch>;4],start:usize,count:usize)->usize{
    let first=owners[start].as_ref().expect("owned batch");
    debug_assert!(!first.is_empty());
    let cfg=tuning();
    let width=cfg.batch_width;
    let mut end=start+1;
    let mut len=first.len();
    let mut bytes=if cfg.batch_bytes!=0{first.iter().map(Out::batch_bytes).sum::<usize>()}else{0};
    while end<count&&len<width{
        let next=owners[end].as_ref().expect("owned batch");
        if next.is_empty()||next[0].socket_index()!=first[0].socket_index()||next.len()>width-len{break;}
        if cfg.batch_bytes!=0{
            let additional=next.iter().map(Out::batch_bytes).sum::<usize>();
            if batch_would_exceed(len,bytes,additional,cfg.batch_bytes){break;}
            bytes+=additional;
        }
        len+=next.len();end+=1;
    }
    if end>start+1&&owners[start..end].iter().flatten().flatten().any(|o|o.buf.is_scatter()||matches!(&o.receipt,Some(Receipt::Group(f,_)) if f.aux>0||f.total!=o.segment_count())){
        return start+1;
    }
    end
}

#[cfg(target_os="linux")]
fn send_contiguous_group(sock:&UdpSocket,owners:&[Option<SendBatch>],shared_gso:bool)->(usize,usize){
    let first=&owners[0].as_ref().expect("owned batch")[0];
    let mut refs=[first;BATCH];
    let mut len=0;
    let mut boundaries=0u64;
    for batch in owners.iter().flatten(){
        debug_assert!(!batch.is_empty());
        for out in batch{
            debug_assert!(out.socket_index()==first.socket_index()&&!out.buf.is_scatter());
            refs[len]=out;len+=1;
        }
        // Bit i marks the original batch ending with descriptor i.
        boundaries|=1u64<<(len-1);
    }
    send_chunk_mode::<false,_>(sock,&refs[..len],&mut ScatterScratch::default(),shared_gso,None,boundaries)
}

fn complete_owned_group(mut owners:[Option<SendBatch>;4],count:usize,st:&NetStats,
                        delta:&mut TrafficDelta,preferred:Option<&Mutex<RecyclePool>>,
                        mut returned:Option<&mut ReverseSender>){
    let mut start=0;
    while start<count{
        #[cfg(target_os="linux")]
        {
            let end=contiguous_group_end(&owners,start,count);
            if end>start+1{
                let sock=owners[start].as_ref().unwrap()[0].socket_index();
                let probe = if tuning().fanout_counters { owners[start..end].iter().flatten().find_map(sample_service) } else { None };
                let (dropped,bytes)=send_contiguous_group(&sockets()[sock],&owners[start..end],tuning().shared_gso);
                report_service(probe, sock, end-start, dropped);
                delta.sent(st,bytes,dropped);
                for slot in &mut owners[start..end]{
                    recycle_completed(slot.take().unwrap(),preferred,returned.as_deref_mut());
                }
                start=end;continue;
            }
        }
        complete_batch(owners[start].take().unwrap(),st,delta,preferred,returned.as_deref_mut());
        start+=1;
    }
}

fn ring_worker(mut lanes:Vec<Consumer<SendBatch>>,wake:Arc<RingWake>,st:Arc<NetStats>,
               sender:usize,mut returns:Option<Vec<ReverseSender>>) {
    let _=wake.thread.set(std::thread::current());
    let mut delta=TrafficDelta::default();
    let cfg=tuning();
    let pools=RECYCLE_BY_LANE.get().and_then(|groups|groups.get(sender));
    let mut carry=0u64;
    loop {
        let mut did_work=false;
        // Exchange only at round boundaries. Marks concurrent with a
        // service quantum remain in the atomic ready mask for the next
        // round. Full quanta are carried locally without an atomic RMW.
        let snapshot=if wake.sparse{
            wake.take_ready()|std::mem::take(&mut carry)
        }else{0};
        let quantum=cfg.ring_quantum.limit(wake.sparse,snapshot);
        let adaptive=cfg.ring_quantum==RingQuantum::Adaptive&&wake.sparse;
        let mut ready=DirtySockets(snapshot);
        let mut scan=0..lanes.len();
        while let Some(index)=if wake.sparse{ready.next()}else{scan.next()}{
            let lane=&mut lanes[index];
            let preferred=pools.and_then(|group|group.get(index));
            let mut returned=returns.as_mut().and_then(|group|group.get_mut(index));
            // The reference remains one four-batch service. Larger
            // quanta use the identical bounded subgroups and complete
            // each subgroup before attempting another.
            let mut count=0;
            let mut last=0;
            while count<quantum{
                last=if cfg.ring_group_send&&cfg.ring_read_burst&&cfg.ring_completion_burst&&cfg!(target_os="linux"){
                    lane.consume_owned_group(|owners,n|
                        complete_owned_group(owners,n,&st,&mut delta,preferred,returned.as_deref_mut()))
                }else{
                    let mut process=|q|complete_batch(q,&st,&mut delta,preferred,returned.as_deref_mut());
                    if cfg.ring_read_burst{
                        lane.consume_owned_four(cfg.ring_completion_burst,&mut process)
                    }else if cfg.ring_completion_burst{
                        lane.consume_burst(4,&mut process)
                    }else{
                        let mut n=0;
                        while n<4&&lane.consume(&mut process){n+=1;}
                        n
                    }
                };
                count+=last;
                if last<4{break;}
                // Don't let a hot lane monopolize the sender when
                // another producer becomes ready during an extended
                // adaptive quantum. The current snapshot still runs.
                if adaptive&&count<quantum&&wake.other_ready(index){break;}
            }
            did_work|=count!=0;
            if wake.sparse&&last==4{
                // Full final subgroup may leave work, including an
                // early adaptive yield. Short subgroup is covered by
                // concurrent publication marks. Never clear those.
                carry|=1u64<<index;
            }
        }
        delta.publish(&st);
        if !did_work {
            if cfg.ring_wake_gate{
                wake.arm();
                // Arm first, then acquire-check the ready mask or all
                // lanes. Publication before arm is covered by the RMW
                // chain; publication after arm sends a retained token.
                let pending=if wake.sparse{wake.has_ready()}else{lanes.iter().any(|lane|lane.has_work())};
                if !pending{std::thread::park();}
                wake.disarm();
            }else if !wake.sparse||!wake.has_ready(){
                // Original unconditional notifications retain a token.
                std::thread::park();
            }
        }
    }
}
#[derive(Clone,Copy)]
struct DrainTarget{sender:usize,lane:usize,target:usize}
thread_local!{
    static DRAIN_TARGETS:RefCell<Vec<DrainTarget>>=const{RefCell::new(Vec::new())};
}

// All targets were captured after joining every producer. Retire only
// lanes whose actual completion (not read cursor) has reached the target.
// Notify each still-pending sender once per stalled notification epoch,
// not once per lane per poll. A short spin avoids a scheduler handoff
// for a just-finishing syscall; yield thereafter on shared SMT cores.
fn drain_rounds(pending:&mut Vec<DrainTarget>,
                completed:impl Fn(DrainTarget)->bool,notify:impl Fn(usize)){
    let mut stalled=0usize;
    while !pending.is_empty(){
        let old=pending.len();
        pending.retain(|&p|!completed(p));
        if pending.is_empty(){break;}
        if pending.len()!=old{stalled=0;}
        if stalled%64==0{
            // Capture order is sender-major; retain preserves it.
            let mut last=None;
            for p in pending.iter(){
                if last!=Some(p.sender){notify(p.sender);last=Some(p.sender);}
            }
        }
        if stalled<8{std::hint::spin_loop();}
        else{std::thread::yield_now();}
        stalled=stalled.wrapping_add(1);
    }
}

fn drain_rings() {
    if let Some(senders)=RING_SENDERS.get() {
        // Fan-out is joined and all worker batches flushed first. A
        // viewer may migrate between producers on the next tick, so wait
        // for completion (not just pop) before publishing that next tick.
        let cfg=tuning();
        if cfg.ring_drain_round{
            DRAIN_TARGETS.with(|storage|{
                let mut pending=storage.borrow_mut();
                pending.clear();
                for (sender,s) in senders.iter().enumerate(){
                    for (lane,p) in s.progress.iter().enumerate(){
                        let target=p.published();
                        if !p.completed_through(target){
                            pending.push(DrainTarget{sender,lane,target});
                        }
                    }
                }
                drain_rounds(&mut pending,|p|senders[p.sender].progress[p.lane].completed_through(p.target),
                    |sender|senders[sender].wake.notify(cfg.ring_wake_gate));
            });
            return;
        }
        for s in senders {
            if cfg.ring_drain_once{
                // No producer can publish after the joined fan-out
                // and caller flush, until this tick barrier returns.
                // Capture each immutable target once. A completed lane
                // never needs to be visited again in this barrier.
                for p in &s.progress{
                    let target=p.published();
                    while !p.completed_through(target){
                        s.wake.notify(cfg.ring_wake_gate);
                        std::thread::yield_now();
                    }
                }
            }else{
                while s.progress.iter().any(|p|!p.drained()) {
                    s.wake.notify(cfg.ring_wake_gate);
                    std::thread::yield_now();
                }
            }
        }
    }
}
/// Buffers coming back from sender threads, for the fan-out workers to reuse.
static RETURNED: Mutex<Vec<Vec<u8>>> = Mutex::new(Vec::new());

// One recycle cache per asynchronous sender. A worker refills from the
// sender associated with its socket, and uses try_lock so a recycling
// operation never stalls its fan-out on that lock. All retained allocations
// have bounded capacity; reliable data itself is never discarded here.
const RECYCLE_BUDGET:usize=64<<20;
const MAX_RECYCLED_BATCHES:usize=64;
#[cfg(target_os="linux")]
const MAX_RECYCLED_PLANS:usize=256;
// One bounded stack staging record per processed batch. No new heap
// allocation is needed for its ownership slots. Prepared buffers that
// fail the pool's existing capacity checks stay here until unlock.
struct PreparedRecycle {
    buffers:[Option<Vec<u8>>;BATCH],
    buffer_count:usize,
    #[cfg(target_os="linux")]
    compact:[Option<Box<scatter::CompactPlan>>;BATCH],
    #[cfg(target_os="linux")]
    compact_count:usize,
    batch:Option<Vec<Out>>,
}
impl PreparedRecycle {
    fn new(mut batch:Vec<Out>,compact_pool:bool)->Self{
        assert!(batch.len()<=BATCH);
        let mut result=Self{
            buffers:std::array::from_fn(|_|None),buffer_count:0,
            #[cfg(target_os="linux")]
            compact:std::array::from_fn(|_|None),
            #[cfg(target_os="linux")]
            compact_count:0,
            batch:None,
        };
        #[cfg(not(target_os="linux"))]
        let _=compact_pool;
        for out in batch.drain(..){
            let buf=out.buf;
            #[cfg(target_os="linux")]
            let buf=match buf{
                PacketBuf::ScatterCompact(mut plan) if compact_pool=>{
                    plan.reset();
                    result.compact[result.compact_count]=Some(plan);
                    result.compact_count+=1;
                    continue;
                }
                other=>other,
            };
            if let Some(buf)=buf.recycle(){
                result.buffers[result.buffer_count]=Some(buf);
                result.buffer_count+=1;
            }
        }
        result.batch=Some(batch);
        result
    }
    // Bound all retained heap capacity per return slot, including the
    // empty Out vector and fixed-size plan boxes. Plan reset and
    // Arc::into_inner above ensure no retained external snapshot owner.
    // The fixed-size record and ring cursor storage are separate.
    fn limit_retained(&mut self,mut remaining:usize,classified:bool)->bool{
        let mut any=false;
        if let Some(batch)=self.batch.as_ref(){
            let cost=batch.capacity().saturating_mul(std::mem::size_of::<Out>());
            if batch.capacity()<=2*BATCH&&cost!=0&&cost<=remaining{
                remaining-=cost;any=true;
            }else{self.batch=None;}
        }
        for slot in &mut self.buffers[..self.buffer_count]{
            if let Some(buf)=slot.as_ref(){
                let cap=buf.capacity();
                if cap!=0&&cap<=remaining&&(!classified||SizePool::capacity_class(cap).is_some()){
                    remaining-=cap;any=true;
                }else{*slot=None;}
            }
        }
        #[cfg(target_os="linux")]
        for slot in &mut self.compact[..self.compact_count]{
            if let Some(plan)=slot.as_ref(){
                let cost=plan.retained_capacity();
                if cost<=remaining{remaining-=cost;any=true;}
                else{*slot=None;}
            }
        }
        let _=remaining;
        any
    }

    #[cfg(test)]
    fn retained_capacity(&self)->usize{
        let total=self.batch.as_ref().map_or(0,|q|q.capacity()*std::mem::size_of::<Out>())
            +self.buffers.iter().flatten().map(Vec::capacity).sum::<usize>();
        #[cfg(target_os="linux")]
        let total=total+self.compact.iter().flatten().map(|plan|plan.retained_capacity()).sum::<usize>();
        total
    }
}

// Compact reverse records reuse the already allocated Out vector.
// Its elements are no longer packets: only owned reusable buffers or
// reset plan boxes survive. No Arc snapshot owner crosses this ring.
#[cfg(any(feature="udp-reverse-compact",test))]
struct CompactReturn {
    batch:Vec<Out>,
}
#[cfg(any(feature="udp-reverse-compact",test))]
impl CompactReturn {
    fn new(mut batch:Vec<Out>,budget:usize,compact_pool:bool,classified:bool)->Option<Self>{
        if batch.len()>BATCH||batch.capacity()>2*BATCH{return None;}
        let batch_cost=batch.capacity().saturating_mul(std::mem::size_of::<Out>());
        if batch_cost==0||batch_cost>budget{return None;}
        let mut remaining=budget-batch_cost;
        #[cfg(not(target_os="linux"))]
        let _=compact_pool;
        // Stable compaction within the existing allocation. The
        // record admits owners in original message order (cache policy
        // only); oversized batches are discarded rather than copied.
        batch.retain_mut(|out|{
            // Recycled buffers must not pin a session, a failed flight or
            // its storage lease until a producer happens to need a buffer.
            out.receipt=None;
            let buf=std::mem::replace(&mut out.buf,PacketBuf::Own(Vec::new()));
            #[cfg(target_os="linux")]
            let buf=match buf{
                PacketBuf::ScatterCompact(mut plan) if compact_pool=>{
                    let cost=plan.retained_capacity();
                    if cost>remaining{return false;}
                    remaining-=cost;plan.reset();
                    out.buf=PacketBuf::ScatterCompact(plan);
                    return true;
                }
                other=>other,
            };
            let Some(mut buf)=buf.recycle()else{return false;};
            let cap=buf.capacity();
            if cap==0||cap>remaining||classified&&SizePool::capacity_class(cap).is_none(){return false;}
            remaining-=cap;
            buf.clear();
            out.buf=PacketBuf::Own(buf);
            true
        });
        Some(Self{batch})
    }
    #[cfg(test)]
    fn retained_capacity(&self)->usize{
        self.batch.capacity()*std::mem::size_of::<Out>()+
            self.batch.iter().map(|out|match &out.buf{
                PacketBuf::Own(v)=>v.capacity(),
                #[cfg(target_os="linux")]
                PacketBuf::ScatterCompact(plan)=>plan.retained_capacity(),
                _=>unreachable!("non-recyclable return owner"),
            }).sum::<usize>()
    }
}

// Physical capacity classes, not payload lengths. Keep the original
// shared count/byte budgets across all classes. Only allocate the
// extra directory when the capacity-aware shared experiment is active.
#[derive(Default)]
struct SharedClasses {
    bins:[Vec<Vec<u8>>;CLASS_COUNT],
    count:usize,
    #[cfg(feature="udp-class-bitmap")]
    occupied:u16,
}
impl SharedClasses {
    #[inline]
    fn push(&mut self,i:usize,buf:Vec<u8>){
        self.bins[i].push(buf);self.count+=1;
        #[cfg(feature="udp-class-bitmap")]
        {self.occupied|=1u16<<i;}
    }
    #[inline]
    fn pop(&mut self,i:usize)->Option<Vec<u8>>{
        let buf=self.bins[i].pop()?;
        self.count-=1;
        #[cfg(feature="udp-class-bitmap")]
        if self.bins[i].is_empty(){self.occupied&=!(1u16<<i);}
        Some(buf)
    }
}
struct RecyclePool {
    buffers:Vec<Vec<u8>>,
    classes:Option<Box<SharedClasses>>,
    batches:Vec<Vec<Out>>,
    #[cfg(target_os="linux")]
    compact:Vec<Box<scatter::CompactPlan>>,
    bytes:usize,
    limit:usize,
}
impl RecyclePool {
    #[cfg(test)]
    fn new(limit:usize)->Self{Self::with_classes(limit,false)}

    fn with_classes(limit:usize,classes:bool)->Self {
        Self{buffers:Vec::new(),classes:classes.then(||Box::new(SharedClasses::default())),
            batches:Vec::new(),bytes:0,limit,
            #[cfg(target_os="linux")]
            compact:Vec::new()}
    }
    #[inline]
    fn can_keep(&self,cap:usize)->bool{
        if cap>self.limit.saturating_sub(self.bytes){return false;}
        if let Some(classes)=&self.classes{
            classes.count<4096&&SizePool::capacity_class(cap).is_some()
        }else{self.buffers.len()<4096}
    }
    #[inline]
    fn keep_buffer(&mut self,buf:Vec<u8>){
        let cap=buf.capacity();
        debug_assert!(self.can_keep(cap));
        self.bytes+=cap;
        if let Some(classes)=self.classes.as_mut(){
            let i=SizePool::capacity_class(cap).expect("admitted shared class");
            classes.push(i,buf);
        }else{self.buffers.push(buf);}
    }
    fn give(&mut self,mut batch:Vec<Out>) {
        for out in batch.drain(..) {
            let buf=out.buf;
            #[cfg(target_os="linux")]
            let buf=match buf{
                PacketBuf::ScatterCompact(plan) if tuning().compact_pool=>{
                    self.keep_compact(plan);continue;
                }
                other=>other,
            };
            if let Some(buf)=buf.recycle() {
                let cap=buf.capacity();
                if self.can_keep(cap){self.keep_buffer(buf);}
            }
        }
        if self.batches.len()<MAX_RECYCLED_BATCHES && batch.capacity()<=2*BATCH {
            self.batches.push(batch);
        }
    }
    fn accept_prepared(&mut self,prepared:&mut PreparedRecycle){
        // Same admission checks and per-kind FIFO insertion as give.
        // Reserve only accepted entries; rejected values are not taken.
        for slot in &mut prepared.buffers[..prepared.buffer_count]{
            if let Some(buf)=slot.as_ref(){
                let cap=buf.capacity();
                if self.can_keep(cap){self.keep_buffer(slot.take().unwrap());}
            }
        }
        #[cfg(target_os="linux")]
        for slot in &mut prepared.compact[..prepared.compact_count]{
            if self.compact.len()>=MAX_RECYCLED_PLANS{break;}
            if let Some(plan)=slot.take(){self.compact.push(plan);}
        }
        if self.batches.len()<MAX_RECYCLED_BATCHES&&
            prepared.batch.as_ref().is_some_and(|b|b.capacity()<=2*BATCH){
            self.batches.push(prepared.batch.take().unwrap());
        }
    }
    fn refill_batches(&mut self,local:&mut Vec<Vec<Out>>,limit:usize){
        debug_assert!(local.is_empty());
        debug_assert!(limit<=16);
        for _ in 0..limit{
            let Some(batch)=self.batches.pop()else{break;};
            debug_assert!(batch.is_empty()&&batch.capacity()<=2*BATCH);
            local.push(batch);
        }
        // Match repeated pool.batch() LIFO order when the local cache
        // is subsequently popped. Empty batches carry no socket identity.
        local.reverse();
    }
    fn refill(&mut self,local:&mut Vec<Vec<u8>>) {
        // Compatibility path; classified pools normally feed SizePool
        // directly. If used here, drain a bounded number of buffers.
        if let Some(classes)=self.classes.as_mut(){
            let mut left=BATCH;
            #[cfg(feature="udp-class-bitmap")]
            let indices=ClassBits(classes.occupied);
            #[cfg(not(feature="udp-class-bitmap"))]
            let indices=0..CLASS_COUNT;
            for i in indices{
                while left!=0{
                    let Some(buf)=classes.pop(i)else{break;};
                    self.bytes-=buf.capacity();
                    local.push(buf);left-=1;
                }
                if left==0{break;}
            }
        }else{
            for _ in 0..BATCH {
                let Some(buf)=self.buffers.pop()else{break;};
                self.bytes-=buf.capacity();
                local.push(buf);
            }
        }
    }

    // Caller reserved the local descriptor slots before taking this
    // lock. Transfer only the requested two eligible classes, and
    // never remove an allocation that the local budget cannot admit.
    #[cfg(test)]
    fn refill_sizes(&mut self,local:&mut SizePool,need:usize,limit:usize)->usize{
        let Some(i)=SizePool::request_class(need)else{return 0;};
        self.refill_sizes_class(local,i,limit)
    }
    fn refill_sizes_class(&mut self,local:&mut SizePool,i:usize,limit:usize)->usize{
        let Some(classes)=self.classes.as_mut()else{return 0;};
        let mut moved=0;
        #[cfg(feature="udp-class-bitmap")]
        let indices=ClassBits(classes.occupied&(3u16<<i));
        #[cfg(not(feature="udp-class-bitmap"))]
        let indices=i..=(i+1).min(CLASS_COUNT-1);
        for j in indices{
            while moved<limit&&local.bins[j].len()<CLASS_LIMIT{
                let Some(buf)=classes.bins[j].last()else{break;};
                let cap=buf.capacity();
                if cap>LOCAL_CLASS_BUDGET.saturating_sub(local.bytes){break;}
                debug_assert_eq!(SizePool::capacity_class(cap),Some(j));
                debug_assert!(local.bins[j].len()<local.bins[j].capacity());
                let buf=classes.pop(j).unwrap();
                self.bytes-=cap;
                local.push_class(j,buf,cap);
                moved+=1;
            }
            if moved==limit{break;}
        }
        moved
    }
    #[cfg(target_os="linux")]
    fn keep_compact(&mut self,mut plan:Box<scatter::CompactPlan>){
        plan.reset();
        if self.compact.len()<MAX_RECYCLED_PLANS{self.compact.push(plan);}
    }
    #[cfg(target_os="linux")]
    fn refill_compact(&mut self,local:&mut Vec<Box<scatter::CompactPlan>>){
        debug_assert!(local.is_empty());
        let at=self.compact.len().saturating_sub(BATCH);
        local.extend(self.compact.drain(at..));
    }
    fn batch(&mut self)->Option<Vec<Out>> {self.batches.pop()}
}
static RECYCLE:OnceLock<Vec<Mutex<RecyclePool>>>=OnceLock::new();
static RECYCLE_BY_LANE:OnceLock<Vec<Vec<Mutex<RecyclePool>>>>=OnceLock::new();
fn recycle_pool(sock:usize)->Option<&'static Mutex<RecyclePool>> {
    let pools=RECYCLE.get()?;
    pools.get(sock%pools.len())
}

pub(crate) fn io_groups(count:usize)->usize{
    let groups=std::env::var("TIDE_UDP_IO").ok()
        .map(|s|s.parse::<usize>().expect("TIDE_UDP_IO integer")).unwrap_or(count);
    assert!(groups>0&&groups<=count,"TIDE_UDP_IO must be 1..=UDP port count");
    groups
}
pub fn start(
    bind: &str,
    ports: std::ops::Range<u16>,
    senders: usize,
    stats: Arc<NetStats>,
) -> std::io::Result<Vec<Arc<IoHandle>>> {
    eprintln!("udp tuning {:?}",tuning());
    eprintln!("udp layout mailbox_isolated={} queue_soa={} session_bytes={} session_align={} mailbox_bytes={} queue_bytes={} metadata_stride={} body_bytes={}",
        cfg!(feature="udp-mailbox-isolated"),cfg!(feature="udp-queue-soa"),
        std::mem::size_of::<Session>(),std::mem::align_of::<Session>(),
        std::mem::size_of::<ReliableMailbox>(),std::mem::size_of::<RelQueue>(),
        if cfg!(feature="udp-queue-soa"){8}else{std::mem::size_of::<RelOut>()},
        std::mem::size_of::<Body>());
    eprintln!("udp wake layout isolated={} wake_bytes={} align={} arm_offset={} ready_offset={}",
        cfg!(feature="udp-wake-isolated"),std::mem::size_of::<RingWake>(),std::mem::align_of::<RingWake>(),
        std::mem::offset_of!(RingWake,armed),std::mem::offset_of!(RingWake,ready));
    eprintln!("udp recycle layout class_bitmap={} local_class_bytes={} shared_class_bytes={}",
        cfg!(feature="udp-class-bitmap"),std::mem::size_of::<SizePool>(),std::mem::size_of::<SharedClasses>());
    #[cfg(target_os="linux")]
    eprintln!("udp tx descriptors mode={:?} bank_bytes={} batch_width={} batch_bytes={} inline_snapshot={}",tuning().tx_desc,std::mem::size_of::<TxDescriptors>(),tuning().batch_width,tuning().batch_bytes,tuning().inline_snapshot);
    eprintln!("udp send layout native_address={} address_bytes={} out_bytes={} compact_out={} socket_bytes={} segment_bytes={} inline_stage={} stage_bytes={} endpoint_bytes={}",
        cfg!(all(target_os="linux",feature="udp-native-address")),std::mem::size_of::<SendAddress>(),std::mem::size_of::<Out>(),
        cfg!(feature="udp-compact-out"),std::mem::size_of::<OutSocket>(),std::mem::size_of::<OutSegments>(),
        cfg!(feature="udp-inline-stage"),std::mem::size_of::<spsc::Staging<SendBatch>>(),std::mem::size_of::<RingEndpoint>());
    eprintln!("udp receive layout lazy_reorder={} local_bytes={} rx_reliable_bytes={} reorder_slot_bytes={} rel_scan_avx2={}",
        cfg!(feature="udp-lazy-reorder"),std::mem::size_of::<Local>(),
        std::mem::size_of::<RxReliable>(),std::mem::size_of::<ReorderSlot>(),tuning().rel_scan_avx2);
    assert!(!tuning().gro||cfg!(target_os="linux")&&std::env::var("TIDE_RX_BATCH").as_deref()!=Ok("0"),
            "TIDE_RX_GRO=on requires Linux batched receive");
    if senders > 0 {
        let cfg=tuning();
        let ring=cfg.ring_capacity;
        eprintln!("udp tick barrier={} (ring overlap={}) drain_wait={}",if cfg.ring_tick_overlap&&ring!=0{"pre-fanout"}else{"end"},cfg.ring_tick_overlap&&ring!=0,if cfg.ring_drain_round{"round"}else{"reference"});
        let reverse=cfg.recycle_reverse!=0&&cfg.sharded_pool&&ring!=0;
        let affine=cfg.recycle_affine&&cfg.sharded_pool&&ring!=0&&!reverse;
        if cfg.sharded_pool&&!affine&&!reverse {
            let classified=cfg.shared_classes&&cfg.size_classes;
            let pools=(0..senders).map(|_|Mutex::new(RecyclePool::with_classes(RECYCLE_BUDGET/senders,classified))).collect();
            RECYCLE.set(pools).map_err(|_|std::io::Error::other("udp recycle pools already started"))?;
        }
        if ring>0 {
            assert!(ring.is_power_of_two()&&(2..=1024).contains(&ring),
                "TIDE_TX_RING must be 0 or a power of two in 2..=1024");
            // Global Rayon workers plus the simulation/calling thread.
            let producers=rayon::current_num_threads()+1;
            let return_budget=if reverse{
                let depth=cfg.recycle_reverse;
                assert!(depth.is_power_of_two()&&(2..=32).contains(&depth),
                    "TIDE_TX_RECYCLE_REVERSE must be 0 or a power of two in 2..=32");
                let slots=senders.checked_mul(producers).and_then(|n|n.checked_mul(depth))
                    .expect("reverse recycle slot count");
                let limit=RECYCLE_BUDGET/slots;
                eprintln!("udp reverse recycle slots={} retained_bytes_per_slot={} record_bytes={} compact={} sync={:?}",
                    slots,limit,std::mem::size_of::<ReturnRecord>(),cfg!(feature="udp-reverse-compact"),cfg.reverse_sync);
                limit
            }else{0};
            if affine{
                let count=senders.checked_mul(producers).expect("recycle lane count");
                let limit=RECYCLE_BUDGET/count;
                let classified=cfg.shared_classes&&cfg.size_classes;
                let pools=(0..senders).map(|_|(0..producers).map(|_|
                    Mutex::new(RecyclePool::with_classes(limit,classified))).collect()).collect();
                RECYCLE_BY_LANE.set(pools).map_err(|_|std::io::Error::other("udp lane recycle pools already started"))?;
                eprintln!("udp recycle affinity lanes={} bytes_per_lane={}",count,limit);
            }
            let mut groups=Vec::with_capacity(senders);
            for i in 0..senders {
                let mut txs=Vec::with_capacity(producers);
                let mut rxs=Vec::with_capacity(producers);
                let mut progress=Vec::with_capacity(producers);
                let mut returns=reverse.then(||Vec::with_capacity(producers));
                for lane in 0..producers {
                    let (tx,rx,p)=spsc::channel_mode(ring,cfg.ring_cache);
                    let returned=if let Some(returns)=returns.as_mut(){
                        // Separate bounded queue in the opposite direction;
                        // only the sender owns its producer endpoint.
                        let (back,front)=spsc::cache_channel(cfg.recycle_reverse,cfg.ring_cache);
                        returns.push(ReverseSender{tx:back,budget:return_budget});
                        Some(front)
                    }else{None};
                    txs.push(RingEndpoint{high_water:0,publications:0,index:lane,outgoing:tx,returned,pending:spsc::Staging::new()});rxs.push(rx);progress.push(p);
                }
                let wake=Arc::new(RingWake{sparse:cfg.ring_sparse&&producers<=64,
                    coalesce:cfg.ring_coalesce,
                    fused:cfg.ring_fused_wake&&cfg.ring_sparse&&cfg.ring_wake_gate&&producers<=63,
                    ..RingWake::default()});
                groups.push(RingSender{available:Mutex::new(txs),progress,wake:wake.clone()});
                let st=stats.clone();
                std::thread::Builder::new().name(format!("udp-ring-{i}")).spawn(move||{
                    crate::affinity::pin(crate::affinity::Role::Send,i);
                    ring_worker(rxs,wake,st,i,returns);
                })?;
            }
            RING_SENDERS.set(groups).map_err(|_|std::io::Error::other("udp rings already started"))?;
        }else{
            let mut txs=Vec::new();
            for i in 0..senders {
                let (tx,rx)=SendQueue::channel(tuning().send_queue);
                txs.push(tx);
                let st=stats.clone();
                std::thread::Builder::new().name(format!("udp-send-{i}")).spawn(move||{
                    crate::affinity::pin(crate::affinity::Role::Send,i);
                    let mut delta=TrafficDelta::default();
                    while let Ok(q)=rx.recv() {
                        complete_batch(q,&st,&mut delta,None,None);
                        if tuning().batch_stats {
                            // Drain only already queued work, never wait for
                            // extra batches just to amortize diagnostics.
                            for q in rx.try_iter().take(7) {complete_batch(q,&st,&mut delta,None,None);}
                        }
                        delta.publish(&st);
                    }
                })?;
            }
            let _=SENDERS.set(txs);
        }
    }
    let mut socks = Vec::new();
    for port in ports {
        let s = UdpSocket::bind(format!("{bind}:{port}"))?;
        s.set_nonblocking(true)?;
        set_buffers(&s,port);
        socks.push(s);
    }
    let clones: Vec<UdpSocket> = socks
        .iter()
        .map(|s| s.try_clone())
        .collect::<Result<_, _>>()?;
    SOCKETS
        .set(socks)
        .map_err(|_| std::io::Error::other("udp already started"))?;
    let secret=RandomState::new();
    let count=clones.len();
    let groups=io_groups(count);
    let mut assignments:Vec<Vec<(usize,UdpSocket)>>=(0..groups).map(|_|Vec::new()).collect();
    for (i,sock) in clones.into_iter().enumerate() {
        assignments[i%groups].push((i,sock));
    }
    let mut handles=Vec::with_capacity(groups);
    for (group,sockets) in assignments.into_iter().enumerate() {
        let poll=Poll::new()?;
        let waker=Waker::new(poll.registry(),Token(usize::MAX))?;
        let h=Arc::new(IoHandle::new(waker));
        handles.push(h.clone());
        let mut threads=Vec::with_capacity(sockets.len());
        // Each member still owns its port index, receive session map,
        // cookie state, and the exact socket from which it replies.
        for (idx,s) in sockets {
            let mut sock=MioUdp::from_std(s);
            poll.registry().register(&mut sock,Token(threads.len()),Interest::READABLE)?;
            threads.push(IoThread::new(idx,sock,h.clone(),stats.clone(),secret.clone()));
        }
        std::thread::Builder::new().name(format!("udp-{group}")).spawn(move||{
            crate::affinity::pin(crate::affinity::Role::Io,group);
            if groups==count {
                threads.pop().unwrap().run(poll);
            }else{
                run_group(threads,poll,h);
            }
        })?;
    }
    Ok(handles)
}

fn set_buffers(s:&UdpSocket,port:u16) {
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        let fd=s.as_raw_fd();
        let cfg=tuning();
        // Linux reports the doubled, kernel-capped socket buffer. Log
        // actual values: requested bytes alone do not establish capacity.
        let set=|level:libc::c_int,opt:libc::c_int,value:libc::c_int,label:&str| {
            let len=std::mem::size_of::<libc::c_int>() as libc::socklen_t;
            let rc=unsafe{libc::setsockopt(fd,level,opt,(&value as *const libc::c_int).cast(),len)};
            if rc!=0 {eprintln!("udp port={port} {label} requested={value}: {}",std::io::Error::last_os_error());}
        };
        let get=|opt:libc::c_int|->Option<libc::c_int> {
            let mut value:libc::c_int=0;
            let mut len=std::mem::size_of::<libc::c_int>() as libc::socklen_t;
            let rc=unsafe{libc::getsockopt(fd,libc::SOL_SOCKET,opt,(&mut value as *mut libc::c_int).cast(),&mut len)};
            (rc==0).then_some(value)
        };
        set(libc::SOL_SOCKET,libc::SO_SNDBUF,cfg.send_buf as libc::c_int,"SO_SNDBUF");
        set(libc::SOL_SOCKET,libc::SO_RCVBUF,cfg.recv_buf as libc::c_int,"SO_RCVBUF");
        #[cfg(target_os="linux")]
        {
            // Same don't-fragment setting as the original backend.
            set(libc::IPPROTO_IP,libc::IP_MTU_DISCOVER,libc::IP_PMTUDISC_DO,"IP_MTU_DISCOVER");
            if cfg.gro {
                // Unsupported kernels report an error and keep ordinary
                // datagrams. The ancillary-aware receiver works either way.
                set(crate::rx_batch::SOL_UDP,crate::rx_batch::UDP_GRO,1,"UDP_GRO");
            }
            if cfg.busy_poll>0 {
                set(libc::SOL_SOCKET,libc::SO_BUSY_POLL,cfg.busy_poll as libc::c_int,"SO_BUSY_POLL");
                eprintln!("udp port={port} busy_poll_us={:?}",get(libc::SO_BUSY_POLL));
            }
        }
        eprintln!("udp port={port} sndbuf_requested={} sndbuf_actual={:?} rcvbuf_requested={} rcvbuf_actual={:?}",
            cfg.send_buf,get(libc::SO_SNDBUF),cfg.recv_buf,get(libc::SO_RCVBUF));
    }
}

// ------------------------------------------------------------ receive side

struct Local {
    s: Arc<Session>,
    conn: u32,
    nonce: u64,
    last_rx: Instant,
    idle_check:Option<Instant>,
    msgs: u32,
    bytes: usize,
    rate_epoch:u64,
    rx:Option<RxReliable>,
}
impl Local {
    #[inline]
    fn rate_window(&mut self,epoch:u64) {
        if self.rate_epoch!=epoch {
            self.rate_epoch=epoch;self.msgs=0;self.bytes=0;
        }
    }
}

// Session cookies are random, not dense connection IDs. The address
// map is authoritative for misses, connect, close and IPv6. Tagged hits
// compare the complete IPv4 identity without chasing the shared Arc.
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
enum RxIndexMode { Hash, Direct, Tagged, Tagged4 }
impl RxIndexMode {
    fn configured()->Self {
        match std::env::var("TIDE_RX_INDEX").as_deref().unwrap_or("hash") {
            "hash"=>Self::Hash,"direct"=>Self::Direct,
            "tagged"=>Self::Tagged,"tagged4"=>Self::Tagged4,
            v=>panic!("unknown TIDE_RX_INDEX={v}; use hash, direct, tagged or tagged4"),
        }
    }
}
const RX_INDEX_SLOTS:usize=4096;
const NO_RX_ROW:usize=usize::MAX;
const EMPTY_RX_TAG:u32=u32::MAX;

#[derive(Clone,Copy)]
#[repr(C)]
struct RxTag {addr:u64,id:u32,row:u32}
impl RxTag {
    const EMPTY:Self=Self{addr:0,id:0,row:EMPTY_RX_TAG};
    #[inline]
    fn key(addr:&SocketAddr)->Option<u64>{
        match addr{
            SocketAddr::V4(a)=>Some((u64::from(u32::from(*a.ip()))<<16)|u64::from(a.port())),
            SocketAddr::V6(_)=>None,
        }
    }
    #[inline]
    fn matches(&self,key:u64,id:u32)->bool{
        self.row!=EMPTY_RX_TAG&&self.addr==key&&self.id==id
    }
}
struct TaggedCache {
    tags:Box<[RxTag]>,
    // Same 4096 tags in both modes. Four-way sets have one tiny local
    // replacement cursor; single-way mode does not allocate cursors.
    next:Box<[u8]>,
    ways:usize,
}
impl TaggedCache {
    fn new(ways:usize)->Self{
        assert!(ways==1||ways==4);
        Self{tags:vec![RxTag::EMPTY;RX_INDEX_SLOTS].into_boxed_slice(),
             next:vec![0;if ways==4{RX_INDEX_SLOTS/ways}else{0}].into_boxed_slice(),ways}
    }
    #[inline]
    fn set(&self,id:u32)->usize{
        ((id>>1) as usize)&(RX_INDEX_SLOTS/self.ways-1)
    }
    #[inline]
    fn hit(&self,addr:&SocketAddr,id:u32)->Option<usize>{
        let key=RxTag::key(addr)?;
        let at=self.set(id)*self.ways;
        self.tags[at..at+self.ways].iter().find(|t|t.matches(key,id)).map(|t|t.row as usize)
    }
    fn remember(&mut self,addr:&SocketAddr,id:u32,row:usize){
        let Some(key)=RxTag::key(addr)else{return;};
        let Ok(row)=u32::try_from(row)else{return;};
        if row==EMPTY_RX_TAG{return;}
        let set=self.set(id);
        let at=set*self.ways;
        let tags=&mut self.tags[at..at+self.ways];
        let slot=if let Some(i)=tags.iter().position(|t|t.matches(key,id)){
            // Update the unique tag on dense swap-remove relocation.
            i
        }else if let Some(i)=tags.iter().position(|t|t.row==EMPTY_RX_TAG){
            i
        }else if self.ways==1{0}
        else{
            let i=self.next[set] as usize;
            self.next[set]=((i+1)&(self.ways-1)) as u8;
            i
        };
        tags[slot]=RxTag{addr:key,id,row};
    }
    fn invalidate(&mut self,addr:&SocketAddr,id:u32,row:usize){
        let Some(key)=RxTag::key(addr)else{return;};
        let at=self.set(id)*self.ways;
        for t in &mut self.tags[at..at+self.ways] {
            if t.matches(key,id)&&t.row as usize==row{*t=RxTag::EMPTY;}
        }
    }
}
enum DirectCache {
    Legacy(Box<[usize]>),
    Tagged(TaggedCache),
}
impl DirectCache {
    fn new(mode:RxIndexMode)->Self{
        match mode{
            RxIndexMode::Direct=>Self::Legacy(vec![NO_RX_ROW;RX_INDEX_SLOTS].into_boxed_slice()),
            RxIndexMode::Tagged=>Self::Tagged(TaggedCache::new(1)),
            RxIndexMode::Tagged4=>Self::Tagged(TaggedCache::new(4)),
            RxIndexMode::Hash=>unreachable!("hash mode has no direct cache"),
        }
    }
    #[inline]
    fn bucket(id:u32)->usize{((id>>1) as usize)&(RX_INDEX_SLOTS-1)}
    #[inline]
    fn hit(&self,rows:&[Local],addr:&SocketAddr,id:u32)->Option<usize>{
        match self {
            Self::Legacy(cache)=>{
                let hint=cache[Self::bucket(id)];
                rows.get(hint).filter(|l|l.s.id==id&&l.s.addr==*addr).map(|_|hint)
            }
            Self::Tagged(cache)=>{
                let hint=cache.hit(addr,id)?;
                // RX exclusively owns both structures. Every mutation
                // invalidates the removed tag and rewrites a moved tag;
                // misses publish tags only after authoritative checks.
                debug_assert!(rows.get(hint).is_some_and(|l|l.s.id==id&&l.s.addr==*addr));
                Some(hint)
            }
        }
    }
    fn remember(&mut self,addr:&SocketAddr,id:u32,row:usize){
        match self{
            Self::Legacy(cache)=>cache[Self::bucket(id)]=row,
            Self::Tagged(cache)=>cache.remember(addr,id,row),
        }
    }
    fn invalidate(&mut self,addr:&SocketAddr,id:u32,row:usize){
        match self {
            Self::Legacy(cache)=>{
                let at=Self::bucket(id);
                if cache[at]==row{cache[at]=NO_RX_ROW;}
            }
            Self::Tagged(cache)=>cache.invalidate(addr,id,row),
        }
    }
}
struct DirectSessions {
    rows:Vec<Local>,
    addresses:HashMap<SocketAddr,usize>,
    cache:DirectCache,
}
impl DirectSessions {
    fn new(mode:RxIndexMode)->Self {
        Self{rows:Vec::new(),addresses:HashMap::new(),cache:DirectCache::new(mode)}
    }
    #[inline]
    fn data(&mut self,addr:&SocketAddr,id:u32)->Option<&mut Local> {
        let index=if let Some(i)=self.cache.hit(&self.rows,addr,id){
            i
        }else{
            let i=*self.addresses.get(addr)?;
            // Invalid IDs never mutate the cache or session.
            if self.rows[i].s.id!=id{return None;}
            self.cache.remember(addr,id,i);
            i
        };
        self.rows.get_mut(index)
    }
    fn insert(&mut self,addr:SocketAddr,l:Local) {
        debug_assert_eq!(addr,l.s.addr);
        assert!(!self.addresses.contains_key(&addr),"duplicate UDP address");
        let i=self.rows.len();
        let id=l.s.id;
        self.addresses.insert(addr,i);
        self.rows.push(l);
        self.cache.remember(&addr,id,i);
    }
    fn remove(&mut self,addr:&SocketAddr)->Option<Local> {
        let i=self.addresses.remove(addr)?;
        let l=self.rows.swap_remove(i);
        self.cache.invalidate(addr,l.s.id,i);
        if let Some(moved)=self.rows.get(i) {
            *self.addresses.get_mut(&moved.s.addr).expect("live UDP row")=i;
            self.cache.remember(&moved.s.addr,moved.s.id,i);
        }
        Some(l)
    }
}
enum RxSessions {
    Hash(HashMap<SocketAddr,Local>),
    Direct(DirectSessions),
}
impl RxSessions {
    fn new(mode:RxIndexMode)->Self {
        if mode==RxIndexMode::Hash{Self::Hash(HashMap::new())}else{Self::Direct(DirectSessions::new(mode))}
    }
    fn get(&self,addr:&SocketAddr)->Option<&Local> {
        match self {
            Self::Hash(m)=>m.get(addr),
            Self::Direct(m)=>m.addresses.get(addr).map(|&i|&m.rows[i]),
        }
    }
    #[inline]
    fn data(&mut self,addr:&SocketAddr,id:u32)->Option<&mut Local> {
        match self {
            Self::Hash(m)=>m.get_mut(addr).filter(|l|l.s.id==id),
            Self::Direct(m)=>m.data(addr,id),
        }
    }
    fn insert(&mut self,addr:SocketAddr,l:Local) {
        match self {
            Self::Hash(m)=>{assert!(m.insert(addr,l).is_none(),"duplicate UDP address");}
            Self::Direct(m)=>m.insert(addr,l),
        }
    }
    fn remove(&mut self,addr:&SocketAddr)->Option<Local> {
        match self {Self::Hash(m)=>m.remove(addr),Self::Direct(m)=>m.remove(addr)}
    }
    fn get_mut(&mut self,addr:&SocketAddr)->Option<&mut Local> {
        match self {
            Self::Hash(m)=>m.get_mut(addr),
            Self::Direct(m)=>{let i=*m.addresses.get(addr)?;m.rows.get_mut(i)}
        }
    }
    fn reset_limits(&mut self) {
        let reset=|l:&mut Local|{l.msgs=0;l.bytes=0;};
        match self {
            Self::Hash(m)=>m.values_mut().for_each(reset),
            Self::Direct(m)=>m.rows.iter_mut().for_each(reset),
        }
    }
    fn dead(&self,now:Instant,out:&mut Vec<SocketAddr>) {
        let expired=|l:&Local|l.s.kill.load(Ordering::Relaxed)||now-l.last_rx>IDLE_TIMEOUT;
        match self {
            Self::Hash(m)=>out.extend(m.iter().filter(|(_,l)|expired(l)).map(|(a,_)|*a)),
            Self::Direct(m)=>out.extend(m.rows.iter().filter(|l|expired(l)).map(|l|l.s.addr)),
        }
    }
}

// One scheduled check per live address, never one entry per datagram.
// A packet only refreshes last_rx. When its old deadline becomes due,
// either expire exactly as the scan would (strict > 5 seconds), or
// reschedule from the latest activity. Early disconnect removes the
// existing entry, so churn cannot grow stale heap entries.
#[derive(Default)]
struct IdleIndex {
    deadlines:BTreeSet<(Instant,SocketAddr)>,
    kills:KillQueue,
    notices:Vec<(SocketAddr,u32)>,
}
impl IdleIndex {
    fn schedule(&mut self,addr:SocketAddr,last_rx:Instant)->Instant {
        let deadline=last_rx+IDLE_TIMEOUT;
        assert!(self.deadlines.insert((deadline,addr)),"duplicate idle deadline");
        deadline
    }
    fn remove(&mut self,addr:SocketAddr,check:Option<Instant>) {
        if let Some(check)=check{self.deadlines.remove(&(check,addr));}
    }
    fn collect(&mut self,sessions:&mut RxSessions,now:Instant,out:&mut Vec<SocketAddr>) {
        while let Some(&(at,addr))=self.deadlines.first() {
            // The reference uses now-last_rx > IDLE_TIMEOUT, not >=.
            if at>=now{break;}
            self.deadlines.pop_first();
            let Some(l)=sessions.get_mut(&addr)else{continue;};
            debug_assert_eq!(l.idle_check,Some(at));
            if now-l.last_rx>IDLE_TIMEOUT||l.s.kill.load(Ordering::Acquire) {
                l.idle_check=None;out.push(addr);
            }else{
                l.idle_check=Some(self.schedule(addr,l.last_rx));
            }
        }
        // Reuse both vectors and hold the lock only for swapping. A
        // stale notice after close/reconnect must not kill the new peer.
        std::mem::swap(&mut *self.kills.lock().unwrap(),&mut self.notices);
        for (addr,conn) in self.notices.drain(..) {
            if sessions.get(&addr).is_some_and(|l|l.conn==conn&&l.s.kill.load(Ordering::Acquire)){
                out.push(addr);
            }
        }
    }
}

struct IoThread {
    idx: usize,
    sock: MioUdp,
    h: Arc<IoHandle>,
    stats: Arc<NetStats>,
    secret: RandomState,
    sessions:RxSessions,
    inbox: Vec<NetEv>,
    t0: Instant,
    rate_epoch:u64,
    lazy_limits:bool,
    #[cfg(target_os="linux")]
    width:crate::rx_batch::AdaptiveWidth,
    traffic:TrafficDelta,
    idle:Option<IdleIndex>,
}

impl IoThread {
    fn new(
        idx: usize,
        sock: MioUdp,
        h: Arc<IoHandle>,
        stats: Arc<NetStats>,
        secret: RandomState,
    ) -> Self {
        IoThread {
            idx,
            sock,
            h,
            stats,
            secret,
            sessions:RxSessions::new(tuning().rx_index),
            inbox: Vec::new(),
            t0: Instant::now(),
            rate_epoch:0,
            lazy_limits:tuning().lazy_limits,
            #[cfg(target_os="linux")]
            width:crate::rx_batch::AdaptiveWidth::default(),
            traffic:TrafficDelta::default(),
            idle:tuning().idle_index.then(IdleIndex::default),
        }
    }

    fn cookie(&self, addr: SocketAddr, nonce: u64, epoch: u64) -> u64 {
        let mut h = self.secret.build_hasher();
        (addr, nonce, epoch).hash(&mut h);
        h.finish()
    }

    fn epoch(&self) -> u64 {
        self.t0.elapsed().as_secs() / 10
    }

    fn reply(&self, addr: SocketAddr, d: &[u8]) {
        let _ = self.sock.send_to(d, addr);
    }

    fn reset_limits(&mut self) {
        if self.lazy_limits {
            self.rate_epoch=self.rate_epoch.wrapping_add(1);
        }else{
            self.sessions.reset_limits();
        }
    }

    // Return true on budget exhaustion: the grouped event loop must
    // keep polling without sleep until potentially unread sockets drain.
    fn receive(&mut self,rx:&mut ReceiveScratch,mut budget:usize)->bool {
        let cfg=tuning();
        while budget>0 {
            #[cfg(target_os="linux")]
            if let Some(batch)=rx.batch.as_mut() {
                let max=batch.width();
                let width=if cfg.rx_adaptive{self.width.request(max)}else{max};
                match batch.receive_width(&self.sock,width) {
                    Ok(0)=>{
                        if cfg.rx_adaptive{self.width.observe(width,0,max);}
                        return false;
                    }
                    Ok(n)=>{
                        if cfg.rx_adaptive{self.width.observe(width,n,max);}
                        budget=budget.saturating_sub(n);
                        let mut bytes=0u64;
                        // Timestamp a received syscall batch, not the
                        // poll interval. Only validated DATA uses this.
                        let received_at=cfg.batch_clock.then(Instant::now);
                        for i in 0..n {
                            if let Some((packets,addr))=batch.packets(i) {
                                budget=budget.saturating_sub(packets.len().saturating_sub(1));
                                for d in packets {
                                    bytes+=d.len() as u64;
                                    self.on_datagram(d,addr,received_at);
                                }
                            }
                        }
                        self.traffic.received(&self.stats,bytes);
                        continue;
                    }
                    Err(e) if e.kind()==ErrorKind::Interrupted=>continue,
                    Err(e) if !cfg.gro&&e.raw_os_error()==Some(libc::ENOSYS)=>{
                        rx.batch=None;
                    }
                    Err(e)=>{
                        if cfg.rx_adaptive&&e.kind()==ErrorKind::WouldBlock{
                            self.width.observe(width,0,max);
                        }
                        return false;
                    }
                }
            }
            match self.sock.recv_from(&mut rx.buf) {
                Ok((n,addr))=>{
                    budget-=1;
                    self.traffic.received(&self.stats,n as u64);
                    self.on_datagram(&rx.buf[..n],addr,None);
                }
                Err(e) if e.kind()==ErrorKind::Interrupted=>continue,
                Err(_)=>return false,
            }
        }
        true
    }
    fn sweep(&mut self,now:Instant,dead:&mut Vec<SocketAddr>) {
        if let Some(index)=self.idle.as_mut(){index.collect(&mut self.sessions,now,dead);}
        else{self.sessions.dead(now,dead);}
        for a in dead.drain(..) {self.close(a,true);}
    }
    fn publish(&mut self) {
        self.traffic.publish(&self.stats);
        if !self.inbox.is_empty() {
            self.h.inbox.lock().unwrap().publish(&mut self.inbox,tuning().inbox_swap);
        }
    }
    fn run(mut self,mut poll:Poll) {
        let mut events=Events::with_capacity(64);
        let mut rx=ReceiveScratch::new();
        let mut last_sweep=Instant::now();
        let mut dead=Vec::new();
        let wait=Duration::from_millis(tuning().poll_ms);
        loop {
            let _=poll.poll(&mut events,Some(wait));
            if self.h.take_flush(){self.reset_limits();}
            // Keep the original one-port drain-until-WouldBlock behavior.
            self.receive(&mut rx,usize::MAX);
            let now=Instant::now();
            if now-last_sweep>=Duration::from_millis(50) {
                last_sweep=now;self.sweep(now,&mut dead);
            }
            self.publish();
        }
    }

    fn close(&mut self, addr: SocketAddr, say_bye: bool) {
        if let Some(l) = self.sessions.remove(&addr) {
            if let Some(index)=self.idle.as_mut(){index.remove(addr,l.idle_check);}
            if say_bye {
                let mut d = [0u8; 5];
                d[0] = K_BYE;
                d[1..].copy_from_slice(&l.s.id.to_le_bytes());
                self.reply(addr, &d);
            }
            l.s.kill.store(true, Ordering::Release);
            let mut st=l.s.st.lock().unwrap();
            st.out.clear();st.out_bytes=0;st.burst=Burst::default();
            drop(st);
            self.inbox.push(NetEv::Close { conn: l.conn });
            self.stats.closed.fetch_add(1, Ordering::Relaxed);
        }
    }

    fn on_datagram(&mut self, d: &[u8], addr: SocketAddr, received_at:Option<Instant>) {
        if d.is_empty() {
            return;
        }
        let u64at = |i: usize| u64::from_le_bytes(d[i..i + 8].try_into().unwrap());
        match d[0] {
            K_HELLO if d.len() >= HELLO_MIN => {
                let nonce = u64at(1);
                let mut r = [0u8;17];
                r[0] = K_CHALLENGE;
                r[1..9].copy_from_slice(&nonce.to_le_bytes());
                r[9..17].copy_from_slice(&self.cookie(addr, nonce, self.epoch()).to_le_bytes());
                self.reply(addr, &r);
            }
            K_CONNECT if d.len() >= 17 => {
                let (nonce, cookie) = (u64at(1), u64at(9));
                let e = self.epoch();
                if cookie != self.cookie(addr, nonce, e)
                    && cookie != self.cookie(addr, nonce, e.wrapping_sub(1))
                {
                    return;
                }
                if let Some(l) = self.sessions.get(&addr) {
                    if l.nonce == nonce {
                        // our ACCEPT was lost: say it again
                        self.reply(addr, &accept_packet(nonce, l.s.id));
                        return;
                    }
                    self.close(addr, false); // a new connection from the same address
                }
                let conn = next_conn_id();
                let id = (self.cookie(addr, nonce, u64::MAX) as u32) | 1;
                let s = Arc::new(Session {snapshot:AtomicU32::new(0),
                    id,
                    addr,
                    #[cfg(all(target_os="linux",feature="udp-native-address"))]
                    native_addr:NativeAddress::new(addr),
                    sock: self.idx,
                    kill: AtomicBool::new(false),
                    st: Mutex::new(SessState {
                        next_seq:1,submitted_next:1,rx:RxReliable::new(),..Default::default()
                    }),
                    mailbox:ReliableMailbox::new(),
                    kill_notice:self.idle.as_ref().map(|index|KillNotice{conn,queue:index.kills.clone()}),
                });
                let last_rx=Instant::now();
                let idle_check=self.idle.as_mut().map(|index|index.schedule(addr,last_rx));
                self.sessions.insert(
                    addr,
                    Local {
                        s: s.clone(),
                        conn,
                        nonce,
                        last_rx,
                        idle_check,
                        msgs: 0,
                        bytes: 0,
                        rate_epoch:self.rate_epoch,
                        rx:tuning().split_reliable.then(RxReliable::new),
                    },
                );
                self.stats.accepted.fetch_add(1, Ordering::Relaxed);
                self.inbox.push(NetEv::Open {
                    conn,
                    shared: Peer::Udp(s),
                });
                self.reply(addr, &accept_packet(nonce, id));
            }
            K_DATA => {
                let Some(data) = parse_client_data(d) else { return };
                let Some(l)=self.sessions.data(&addr,data.session)else{return;};
                // A CONNECT and its first DATA can share a batch. Never
                // move a new session's timestamp backwards.
                let now=received_at.unwrap_or_else(Instant::now);
                l.last_rx=l.last_rx.max(now);
                if self.lazy_limits {l.rate_window(self.rate_epoch);}
                l.bytes += d.len();
                let conn = l.conn;
                let mut ok = l.bytes <= MAX_BYTES_PER_TICK;
                let mut count = 0u32;
                if let Some(rx)=l.rx.as_mut() {
                    l.s.mailbox.acknowledge(data.ack,tuning().ack_fast);
                    // ACK-only DATA never touches the session mutex or
                    // the send-owned reliable queue.
                    if data.rel.len()!=0 {
                        let before=rx.next;
                        ok&=rx.receive(data.rel,conn,&mut self.inbox,&mut count);
                        if rx.next!=before {
                            l.s.mailbox.rx.recv_next.store(rx.next,Ordering::Release);
                        }
                    }
                }else{
                    let mut st=l.s.st.lock().unwrap();
                    st.acknowledge(data.ack);
                    ok&=st.rx.receive(data.rel,conn,&mut self.inbox,&mut count);
                }
                l.msgs += count;
                if !ok || l.msgs > MAX_MSGS_PER_TICK {
                    self.close(addr, true);
                }
            }
            K_BYE => {
                if self.sessions.get(&addr).is_some_and(|l| {
                    d.len() >= 5 && u32::from_le_bytes(d[1..5].try_into().unwrap()) == l.s.id
                }) {
                    self.close(addr, false);
                }
            }
            _ => {}
        }
    }
}

// One group owns one receive scratch allocation instead of one per port.
// Ports are still registered individually and never share session maps.
struct ReceiveScratch {
    buf:Vec<u8>,
    #[cfg(target_os="linux")]
    batch:Option<crate::rx_batch::RxBatch>,
}
impl ReceiveScratch {
    fn new()->Self {
        Self{
            buf:vec![0;65536],
            #[cfg(target_os="linux")]
            batch:if std::env::var("TIDE_RX_BATCH").as_deref()==Ok("0") {None}
                else{Some(crate::rx_batch::RxBatch::new(tuning().gro))},
        }
    }
}
fn run_group(mut ports:Vec<IoThread>,mut poll:Poll,h:Arc<IoHandle>) {
    let mut events=Events::with_capacity(64);
    let mut rx=ReceiveScratch::new();
    let mut dead=Vec::new();
    let mut last_sweep=Instant::now();
    let mut first=0usize;
    let mut pending=false;
    let mut ready=vec![false;ports.len()];
    // Bounded round-robin service. Draining every socket also handles
    // edge-triggered readiness after a budget-limited receive. If any
    // port might still have packets, the next poll must not sleep.
    let cfg=tuning();
    let per_port_budget=cfg.rx_budget;
    let wait=Duration::from_millis(cfg.poll_ms);
    loop {
        let timeout=if pending {Duration::ZERO}else{wait};
        let _=poll.poll(&mut events,Some(timeout));
        if h.take_flush() {
            for port in &mut ports {port.reset_limits();}
        }
        pending=false;
        let n=ports.len();
        if cfg.ready_only {
            for event in &events {
                if let Some(flag)=ready.get_mut(event.token().0){*flag=true;}
            }
            // Periodic recovery probe retains the old all-port behavior
            // after a non-WouldBlock socket error or a missed notification.
            if last_sweep.elapsed()>=Duration::from_millis(50){ready.fill(true);}
        }
        for i in 0..n {
            let idx=(first+i)%n;
            if cfg.ready_only&&!ready[idx]{continue;}
            let exhausted=ports[idx].receive(&mut rx,per_port_budget);
            // Edge-triggered readiness is retained until receive drains
            // or errors. A budget-limited port is never stranded asleep.
            ready[idx]=exhausted;
            pending|=exhausted;
        }
        first=(first+1)%n;
        let now=Instant::now();
        if now-last_sweep>=Duration::from_millis(50) {
            last_sweep=now;
            for port in &mut ports {port.sweep(now,&mut dead);}
        }
        // Combine the group counters before the single publication.
        let mut received=0u64;
        for port in &mut ports {received+=std::mem::take(&mut port.traffic.rx);}
        if received!=0 {ports[0].stats.bytes_in.fetch_add(received,Ordering::Relaxed);}
        // Append all port-local ordered events under one inbox lock.
        if ports.iter().any(|p|!p.inbox.is_empty()) {
            let mut inbox=h.inbox.lock().unwrap();
            for port in &mut ports {inbox.publish(&mut port.inbox,cfg.inbox_swap);}
        }
    }
}

// The server consumes only the reliable lane of client DATA. Validate the
// entire reliable region before touching session state, then borrow it.
// No vector allocation, even if an untrusted header advertises 65535 frames.
#[inline]
fn accept_packet(nonce: u64, id: u32) -> [u8;13] {
    let mut r = [0;13];
    r[0] = K_ACCEPT;
    r[1..9].copy_from_slice(&nonce.to_le_bytes());
    r[9..13].copy_from_slice(&id.to_le_bytes());
    r
}

struct ClientData<'a> {
    session: u32,
    ack: u32,
    rel: ReliableIter<'a>,
}
enum ReliableIter<'a> {
    Many{bytes:&'a[u8],left:usize},
    // Already validated and decoded by the one-message DATA fast path.
    Single(Option<(u32,&'a[u8])>),
}
#[inline]
fn le16(b: &[u8]) -> usize {
    u16::from_le_bytes([b[0], b[1]]) as usize
}
#[inline]
fn le32(b: &[u8]) -> u32 {
    u32::from_le_bytes(b[..4].try_into().unwrap())
}
impl<'a> Iterator for ReliableIter<'a> {
    type Item = (u32, &'a [u8]);
    #[inline]
    fn next(&mut self) -> Option<Self::Item> {
        match self{
            Self::Single(item)=>item.take(),
            Self::Many{bytes,left}=>{
                if *left==0{return None;}
                // Constructor has already checked every header and payload length.
                let seq=le32(bytes);
                let len=le16(&bytes[4..]);
                let (head,rest)=bytes.split_at(REL_HDR+len);
                *bytes=rest;*left-=1;
                Some((seq,&head[REL_HDR..]))
            }
        }
    }
    fn size_hint(&self) -> (usize, Option<usize>) {
        let n=match self{Self::Single(item)=>usize::from(item.is_some()),Self::Many{left,..}=>*left};
        (n,Some(n))
    }
}
impl ExactSizeIterator for ReliableIter<'_> {}

#[inline]
fn parse_client_data(d: &[u8]) -> Option<ClientData<'_>> {
    parse_client_data_mode(d,tuning().fast_data)
}

#[inline]
fn parse_client_data_mode(d:&[u8],fast:bool)->Option<ClientData<'_>>{
    if d.len() < DATA_HDR || d[0] != K_DATA { return None; }
    let n = le16(&d[19..]);
    if fast&&n==1{
        // Validate the entire reliable region before touching any
        // session state. Unreliable/padding tails are ignored exactly
        // as in the reference. Decode the header once, not again when
        // the reliable iterator is consumed.
        let h=d.get(DATA_HDR..DATA_HDR+REL_HDR)?;
        let end=DATA_HDR+REL_HDR+le16(&h[4..]);
        let body=d.get(DATA_HDR+REL_HDR..end)?;
        return Some(ClientData{session:le32(&d[1..]),ack:le32(&d[5..]),
            rel:ReliableIter::Single(Some((le32(h),body)))});
    }
    let mut p = DATA_HDR;
    // Each message requires at least its six-byte reliable header.
    if n > (d.len() - DATA_HDR) / REL_HDR { return None; }
    for _ in 0..n {
        let h = d.get(p..p + REL_HDR)?;
        p += REL_HDR + le16(&h[4..]);
        if p > d.len() { return None; }
    }
    Some(ClientData {
        session: le32(&d[1..]),
        ack: le32(&d[5..]),
        rel: ReliableIter::Many { bytes: &d[DATA_HDR..p], left: n },
    })
}

/// Parse a reliable message's frames into game messages. False on garbage.
#[inline]
fn deliver_mode(body:&[u8],conn:u32,inbox:&mut Vec<NetEv>,count:&mut u32,fast:bool)->bool {
    if fast&&body.len()>=3&&le16(body)+2==body.len() {
        // An exact, nonzero length proves this is one complete frame.
        // Fixed core messages need neither the generic frame loop nor
        // Rd's cursor. All reads are gated by the exact frame size.
        use tide::proto::{C_MOVE,C_USE,C_LAYER};
        let msg=match (body[2],body.len()) {
            (C_MOVE,15)=>{
                let dx=f32::from_bits(le32(&body[7..11]));
                let dy=f32::from_bits(le32(&body[11..15]));
                if !dx.is_finite()||!dy.is_finite(){return false;}
                Some(CMsg::Move{seq:le32(&body[3..7]),dx,dy})
            }
            (C_USE,7)=>Some(CMsg::Use{seq:le32(&body[3..7])}),
            (C_LAYER,8)=>Some(CMsg::Layer{seq:le32(&body[3..7]),layer:body[7]}),
            (op,_)=>parse_client(op,&body[3..]),
        };
        match msg {
            Some(CMsg::Ext)=>{*count+=1;true}
            Some(msg)=>{*count+=1;inbox.push(NetEv::Msg{conn,msg});true}
            None=>false,
        }
    }else{
        deliver_reference(body,conn,inbox,count)
    }
}

fn deliver_reference(body: &[u8], conn: u32, inbox: &mut Vec<NetEv>, count: &mut u32) -> bool {
    match for_each_frame(body, |op, payload| match parse_client(op, payload) {
        Some(CMsg::Ext) => {
            *count += 1;
            true
        }
        Some(msg) => {
            *count += 1;
            inbox.push(NetEv::Msg { conn, msg });
            true
        }
        None => false,
    }) {
        Ok(used) => used == body.len(),
        Err(()) => false,
    }
}

// ------------------------------------------------------------ send side
//
// A client's whole tick is packed into one buffer of DGRAM_MAX-byte
// segments (the last may be shorter; the others are zero-padded) and handed
// to the kernel as a single message with UDP_SEGMENT, which splits it into
// datagrams far more cheaply than sending each one through the stack.
// sendmmsg then batches 64 clients per system call.

thread_local! {
    static TX: RefCell<Tx> = RefCell::new(Tx::default());
}

/// One client's tick: `segs` datagrams of DGRAM_MAX bytes (the last may be shorter).
// Most ticks fit one GSO message and keep unique ownership. Large ticks
// share one immutable allocation across non-overlapping GSO slices.
enum PacketBuf {
    Own(Vec<u8>),
    OwnStride { bytes:Vec<u8>, stride:usize },
    Shared { bytes: Arc<Vec<u8>>, range: std::ops::Range<usize> },
    #[cfg(target_os="linux")]
    Scatter(Box<scatter::OwnedPlan>),
    #[cfg(target_os="linux")]
    ScatterReliable(Box<scatter::ReliablePlan>),
    #[cfg(target_os="linux")]
    ScatterCompact(Box<scatter::CompactPlan>),
}
impl PacketBuf {
    fn gso_stride(&self)->usize{
        if let Self::OwnStride{stride,..}=self{return *stride;}
        #[cfg(target_os="linux")]
        match self{
            Self::Scatter(plan)=>plan.stride(),
            Self::ScatterCompact(plan)=>plan.stride(),
            _=>DGRAM_MAX,
        }
        #[cfg(not(target_os="linux"))]
        {DGRAM_MAX}
    }
    #[cfg(target_os="linux")]
    fn is_scatter(&self)->bool{matches!(self,Self::Scatter(_)|Self::ScatterCompact(_)|Self::ScatterReliable(_))}
    #[cfg(target_os="linux")]
    fn materialize_scatter(&self,sources:Option<&scatter::InlineSources>,segs:usize)->Option<Vec<u8>>{
        let stride=self.gso_stride();
        let bytes=match self{
            Self::Scatter(plan)=>plan.materialize(),
            Self::ScatterReliable(plan)=>plan.materialize_in(sources),
            Self::ScatterCompact(plan)=>plan.materialize_in(sources),
            _=>return None,
        };
        Some(expand_gso_stride(bytes,segs,stride))
    }
    #[inline]
    fn bytes(&self) -> &[u8] {
        match self {
            Self::Own(v) => v,
            Self::OwnStride{bytes,..}=>bytes,
            Self::Shared { bytes,range } => &bytes[range.clone()],
            #[cfg(target_os="linux")]
            Self::Scatter(_)|Self::ScatterCompact(_)|Self::ScatterReliable(_)=>unreachable!("scatter is not contiguous"),
        }
    }
    fn recycle(self) -> Option<Vec<u8>> {
        match self {
            Self::Own(v) => Some(v),
            Self::OwnStride{bytes,..}=>Some(bytes),
            // Exactly one owner can recover the original allocation, even
            // if chunks are completed concurrently by different workers.
            Self::Shared { bytes,.. } => Arc::into_inner(bytes),
            #[cfg(target_os="linux")]
            Self::ScatterReliable(plan)=>Some(plan.into_prefix()),
            #[cfg(target_os="linux")]
            Self::Scatter(_)|Self::ScatterCompact(_)=>None,
        }
    }
}

// Ordinary owned buffers are sent with the standard GSO stride. Widen a
// tight scatter stream before retrying so every later datagram keeps its
// original segment boundary and numbering.
fn expand_gso_stride(bytes:Vec<u8>,segs:usize,stride:usize)->Vec<u8>{
    if segs<=1||stride==DGRAM_MAX{return bytes;}
    assert!(stride<DGRAM_MAX&&segs>0);
    let last=(segs-1)*stride;
    assert!(bytes.len()>=last,"scatter stream shorter than its GSO layout");
    let extra=(DGRAM_MAX-stride)*(segs-1);
    let mut widened=Vec::with_capacity(bytes.len()+extra);
    for i in 0..segs-1{
        let start=i*stride;
        widened.extend_from_slice(&bytes[start..start+stride]);
        widened.resize(widened.len()+(DGRAM_MAX-stride),0);
    }
    widened.extend_from_slice(&bytes[last..]);
    widened
}

// Socket indices originate only from the UDP port Range<u16>;
// production GSO grouping admits at most WIRE_SEGS.
// Checked conversions guard future producers rather than truncating.
#[cfg(feature="udp-compact-out")]
type OutSocket=u16;
#[cfg(not(feature="udp-compact-out"))]
type OutSocket=usize;
#[cfg(feature="udp-compact-out")]
type OutSegments=u8;
#[cfg(not(feature="udp-compact-out"))]
type OutSegments=usize;

struct Out {
    receipt:Option<Receipt>,
    sock:OutSocket,
    addr:SendAddress,
    buf:PacketBuf,
    #[cfg_attr(not(target_os="linux"),allow(dead_code))]
    segs:OutSegments,
}
impl Out{
    #[inline]
    fn new(sock:usize,addr:SendAddress,buf:PacketBuf,segs:usize)->Self{
        #[cfg(feature="udp-compact-out")]
        let (sock,segs)=(u16::try_from(sock).expect("UDP socket index"),
            u8::try_from(segs).expect("UDP segment count"));
        Self{sock,addr,buf,segs,receipt:None}
    }
    #[inline]
    fn socket_index(&self)->usize{self.sock as usize}
    /// Exact payload accounting without walking fragments. Every scatter
    /// layout already carries its complete packed byte length.
    #[inline]
    fn batch_bytes(&self)->usize{
        match &self.buf{
            PacketBuf::Own(v)=>v.len(),
            PacketBuf::OwnStride{bytes,..}=>bytes.len(),
            PacketBuf::Shared{range,..}=>range.len(),
            #[cfg(target_os="linux")]
            PacketBuf::Scatter(plan)=>plan.total(),
            #[cfg(target_os="linux")]
            PacketBuf::ScatterReliable(plan)=>plan.total,
            #[cfg(target_os="linux")]
            PacketBuf::ScatterCompact(plan)=>plan.total(),
        }
    }
    #[inline]
    #[cfg_attr(not(target_os="linux"),allow(dead_code))]
    fn segment_count(&self)->usize{self.segs as usize}
    #[inline]
    fn gso_stride(&self)->usize{self.buf.gso_stride()}
}

#[cfg(target_os="linux")]
impl AsRef<Out> for Out{
    #[inline]
    fn as_ref(&self)->&Out{self}
}

// Classify actual allocation capacity, not current payload length. A
// buffer goes into the largest power-of-two class it can fully satisfy.
// A lookup probes its requested class and at most one larger class.
const CLASS_MIN_LOG:u32=11;
const CLASS_MAX_LOG:u32=19;
const CLASS_COUNT:usize=(CLASS_MAX_LOG-CLASS_MIN_LOG+1) as usize;
const LOCAL_CLASS_BUDGET:usize=8<<20;
const CLASS_LIMIT:usize=64;

#[cfg(feature="udp-class-bitmap")]
struct ClassBits(u16);
#[cfg(feature="udp-class-bitmap")]
impl Iterator for ClassBits{
    type Item=usize;
    #[inline]
    fn next(&mut self)->Option<usize>{
        if self.0==0{return None;}
        let i=self.0.trailing_zeros() as usize;
        self.0&=self.0-1;
        Some(i)
    }
}

#[derive(Default)]
struct SizePool {
    bins:[Vec<Vec<u8>>;CLASS_COUNT],
    // Reliable packet storage is charged at exact wire capacity. Rounding
    // up to a power of two can exceed a flight's existing reservation.
    wire:Vec<Vec<Vec<u8>>>,
    bytes:usize,
    #[cfg(feature="udp-class-bitmap")]
    occupied:u16,
}
impl SizePool {
    const fn wire_limit(n:usize)->usize{
        // Preserve the existing small-packet classes. Whole-buffer
        // rounding leaves enough spare space for one of each larger size.
        const SINGLES:usize=16*BATCH;
        const OTHER_BYTES:usize=(LOCAL_CLASS_BUDGET/2-SINGLES*DGRAM_MAX)/(MAX_SEGS-1);
        if n==1{return SINGLES}
        if n>MAX_SEGS{return 1}
        let slots=OTHER_BYTES/(n*DGRAM_MAX);
        if slots>CLASS_LIMIT{CLASS_LIMIT}else{slots}
    }
    const WIRE_BUDGET:usize={
        let mut n=1;
        let mut total=0;
        while n<=WIRE_SEGS{
            let slots=Self::wire_limit(n);
            assert!(slots>0);
            total+=n*DGRAM_MAX*slots;
            n+=1;
        }
        total
    };
    // Keep at most half the existing per-worker budget in exact sizes.
    // A one-segment buffer (1400 bytes) is too small for every normal bin.
    fn give_wire(&mut self,buf:Vec<u8>) {
        const {assert!(SizePool::WIRE_BUDGET<=LOCAL_CLASS_BUDGET/2);}
        let cap=buf.capacity();
        let n=cap/DGRAM_MAX;
        debug_assert!((1..=WIRE_SEGS).contains(&n)&&cap==n*DGRAM_MAX);
        if cap>LOCAL_CLASS_BUDGET.saturating_sub(self.bytes){return}
        if self.wire.len()<n{self.wire.resize_with(n,Vec::new);}
        let bin=&mut self.wire[n-1];
        // A worker can finish a partial batch on all sixteen ports.
        // The single-datagram class also serves quiet snapshots, so keep
        // enough of those buffers to survive a complete worker flush.
        let limit=Self::wire_limit(n);
        if bin.len()<limit{
            self.bytes+=cap;
            bin.push(buf);
        }
    }
    fn take_wire(&mut self,segments:usize)->Option<Vec<u8>> {
        let mut buf=self.wire.get_mut(segments.checked_sub(1)?)?.pop()?;
        debug_assert_eq!(buf.capacity(),segments*DGRAM_MAX);
        self.bytes-=buf.capacity();
        buf.clear();
        Some(buf)
    }
    fn capacity_class(cap:usize)->Option<usize> {
        if cap<(1<<CLASS_MIN_LOG)||cap>(1<<CLASS_MAX_LOG){return None;}
        Some((cap.ilog2()-CLASS_MIN_LOG) as usize)
    }
    fn rounded(need:usize)->usize {
        let need=need.max(1<<CLASS_MIN_LOG);
        if need>1<<CLASS_MAX_LOG {need}else{need.next_power_of_two()}
    }
    #[cfg(test)]
    #[inline]
    fn request_class(need:usize)->Option<usize>{
        Self::capacity_class(Self::rounded(need))
    }
    #[inline]
    fn push_class(&mut self,i:usize,buf:Vec<u8>,cap:usize){
        debug_assert_eq!(buf.capacity(),cap);
        self.bytes+=cap;self.bins[i].push(buf);
        #[cfg(feature="udp-class-bitmap")]
        {self.occupied|=1u16<<i;}
    }
    // Reserve descriptor capacity outside the shared mutex. No packet
    // allocations are made here; bins still obey the existing limits.
    #[cfg(test)]
    fn prepare_refill(&mut self,need:usize,limit:usize)->bool{
        let Some(i)=Self::request_class(need)else{return false;};
        self.prepare_refill_class(i,limit);true
    }
    fn prepare_refill_class(&mut self,i:usize,limit:usize){
        for j in i..=(i+1).min(CLASS_COUNT-1){
            let free=CLASS_LIMIT-self.bins[j].len();
            self.bins[j].reserve(limit.min(free));
        }
    }
    #[cfg(test)]
    fn take(&mut self,need:usize)->Option<Vec<u8>> {
        let i=Self::request_class(need)?;
        self.take_class(i)
    }
    #[inline]
    fn take_class(&mut self,i:usize)->Option<Vec<u8>>{
        #[cfg(feature="udp-class-bitmap")]
        let indices=ClassBits(self.occupied&(3u16<<i));
        #[cfg(not(feature="udp-class-bitmap"))]
        let indices=i..=(i+1).min(CLASS_COUNT-1);
        for j in indices {
            if let Some(mut buf)=self.bins[j].pop() {
                self.bytes-=buf.capacity();
                #[cfg(feature="udp-class-bitmap")]
                if self.bins[j].is_empty(){self.occupied&=!(1u16<<j);}
                buf.clear();return Some(buf);
            }
        }
        None
    }
    fn give(&mut self,buf:Vec<u8>) {
        let cap=buf.capacity();
        let Some(i)=Self::capacity_class(cap)else{return;};
        if self.bins[i].len()<CLASS_LIMIT && cap<=LOCAL_CLASS_BUDGET.saturating_sub(self.bytes) {
            self.push_class(i,buf,cap);
        }
    }
}

// For <=64 socket indices, the bits are exactly the nonempty queues.
// Out-of-range sockets use the original full scan, never a smaller
// socket limit. Ascending set-bit traversal preserves flush ordering.
#[derive(Default)]
struct DirtySockets(u64);
impl DirtySockets {
    #[inline]
    fn mark(&mut self,sock:usize){
        if sock<64{self.0|=1u64<<sock;}
    }
    #[inline]
    fn clear(&mut self,sock:usize){
        if sock<64{self.0&=!(1u64<<sock);}
    }
    #[inline]
    fn take_marked(&mut self) -> Self {
        Self(std::mem::take(&mut self.0))
    }
}
impl Iterator for DirtySockets {
    type Item=usize;
    #[inline]
    fn next(&mut self)->Option<usize>{
        if self.0==0{return None;}
        let sock=self.0.trailing_zeros() as usize;
        self.0&=self.0-1;
        Some(sock)
    }
}

#[derive(Default)]
struct Tx {
    queues: Vec<Vec<Out>>,
    flights:FlightPool,
    #[cfg(target_os="linux")]
    pending:Vec<Continuations>,
    // Only tracked when byte-limited batching is enabled. Reset on flush.
    queued_bytes:Vec<usize>,
    dirty:DirtySockets,
    empty_batches:Vec<Vec<Out>>,
    pool: Vec<Vec<u8>>,
    sizes: SizePool,
    #[cfg(target_os="linux")]
    compact:Vec<Box<scatter::CompactPlan>>,
    #[cfg(target_os="linux")]
    reliable:Vec<Box<scatter::ReliablePlan>>,
    #[cfg(target_os="linux")]
    shared_state:scatter::SharedStateCache,
    #[cfg(target_os="linux")]
    packing:[PackingHistory;8],
    #[cfg(target_os="linux")]
    grouped_scratch:scatter::ScatterGroups,
    #[cfg(target_os="linux")]
    inline_sources:scatter::InlineSources,
    rings:Vec<Option<RingEndpoint>>,
    traffic:TrafficDelta,
}

/// Maximum descriptors per sendmmsg and recycling record. Runtime width
/// defaults to the historical 32; a byte budget may flush earlier.
const BATCH: usize = 64;
// The inline producer may have a partially filled batch on every
// socket. Keep enough empty compact plans for the observed queue
// footprint, bounded independently of population and port count.
#[cfg(target_os="linux")]
fn local_compact_limit(ports:usize,width:usize,inline:bool)->usize{
    if inline{BATCH.max(ports.clamp(1,32)*width.min(BATCH))}else{BATCH}
}
/// UDP GSO allows at most 64 segments (and 64 KB) per message.
const MAX_SEGS: usize = 40;
// Only contiguous inline reliable snapshots can opt into 46. Keep the
// scatter plan's stack arrays, async senders and queued ABI unchanged.
const WIRE_SEGS:usize=46;
const _:()=assert!(WIRE_SEGS*DGRAM_MAX<=65507);

#[inline]
fn batch_would_exceed(count:usize,queued:usize,next:usize,budget:usize)->bool{
    budget!=0&&count!=0&&queued.saturating_add(next)>budget
}

// Retry notification is separate from actual capacity checks: always
// retry the push, notify on the first full result and every N full
// results thereafter. No timer, sleep, drop, or retry count limit.
#[derive(Default)]
struct RingRetry{until_notify:usize,spins:u8}
impl RingRetry{
    #[inline]
    fn notify_due(&mut self,stride:usize)->bool{
        if self.until_notify==0{
            self.until_notify=stride-1;true
        }else{self.until_notify-=1;false}
    }
    #[inline]
    fn wait(&mut self){
        if self.spins<32{std::hint::spin_loop();self.spins+=1;}
        else{std::thread::yield_now();}
    }
}

impl Tx {
    fn claim_ring(&mut self,index:usize,s:&RingSender){
        if self.rings.len()<=index{self.rings.resize_with(index+1,||None);}
        if self.rings[index].is_none(){
            // Identity and producer endpoint are claimed together.
            // The unique consumer at this lane index returns allocations
            // to the same pool throughout this endpoint's lifetime.
            self.rings[index]=s.available.lock().unwrap().pop();
        }
    }

    fn pool_for(&mut self,sock:usize)->Option<&'static Mutex<RecyclePool>>{
        if let Some(pools)=RECYCLE_BY_LANE.get(){
            let senders=RING_SENDERS.get()?;
            let index=sock%senders.len();
            self.claim_ring(index,&senders[index]);
            let lane=self.rings[index].as_ref()?.index;
            return pools.get(index)?.get(lane);
        }
        recycle_pool(sock)
    }

    // Absorb only a bounded burst on an actual allocation/cache miss.
    // No return-side completion is required by the forward tick barrier.
    // Take the receiver temporarily to permit moving owners into self;
    // this TLS Tx cannot be reentered by the callbacks.
    fn drain_return(&mut self,sock:usize)->bool{
        let cfg=tuning();
        if cfg.recycle_reverse==0||!cfg.sharded_pool{return false;}
        let Some(senders)=RING_SENDERS.get()else{return false;};
        let index=sock%senders.len();
        self.claim_ring(index,&senders[index]);
        if let Some(mut rx)=self.rings[index].as_mut().and_then(|endpoint|endpoint.returned.take()){
            rx.consume_four(cfg.reverse_sync,|record|self.accept_reverse(record,cfg.size_classes,cfg.batch_cache.max(1)));
            self.rings[index].as_mut().unwrap().returned=Some(rx);
        }
        // Even if no endpoint was available, use local allocation
        // fallback rather than touching a global return pool.
        true
    }

    fn accept_reverse(&mut self,record:ReturnRecord,classified:bool,batches:usize){
        #[cfg(not(feature="udp-reverse-compact"))]
        self.accept_return(record,classified,batches);
        #[cfg(feature="udp-reverse-compact")]
        self.accept_compact_return(record,classified,batches);
    }

    #[cfg(any(feature="udp-reverse-compact",test))]
    fn accept_compact_return(&mut self,mut record:CompactReturn,classified:bool,batches:usize){
        for out in record.batch.drain(..){
            match out.buf{
                PacketBuf::Own(buf)=>{
                    if classified{self.sizes.give(buf);}
                    else if self.pool.len()<256{self.pool.push(buf);}
                }
                PacketBuf::OwnStride{bytes,..}=>{
                    if classified{self.sizes.give(bytes);}
                    else if self.pool.len()<256{self.pool.push(bytes);}
                }
                #[cfg(target_os="linux")]
                PacketBuf::ScatterCompact(plan)=>{
                    if self.compact.len()<BATCH{self.compact.push(plan);}
                }
                _=>unreachable!("non-recyclable return owner"),
            }
        }
        if self.empty_batches.len()<batches{self.empty_batches.push(record.batch);}
    }

    #[cfg(any(not(feature="udp-reverse-compact"),test))]
    fn accept_return(&mut self,record:PreparedRecycle,classified:bool,batches:usize){
        for buf in record.buffers.into_iter().take(record.buffer_count).flatten(){
            if classified{self.sizes.give(buf);}
            else if self.pool.len()<256{self.pool.push(buf);}
        }
        #[cfg(target_os="linux")]
        for plan in record.compact.into_iter().take(record.compact_count).flatten(){
            if self.compact.len()<BATCH{self.compact.push(plan);}
        }
        if let Some(batch)=record.batch{
            debug_assert!(batch.is_empty()&&batch.capacity()<=2*BATCH);
            if self.empty_batches.len()<batches{self.empty_batches.push(batch);}
        }
    }

    fn refill(&mut self,sock:usize) {
        if async_senders()==0{return;}
        if self.drain_return(sock){return;}
        if let Some(pool)=self.pool_for(sock) {
            if let Ok(mut pool)=pool.try_lock(){pool.refill(&mut self.pool);}
        }else{
            let mut r=RETURNED.lock().unwrap();
            let n=r.len().min(BATCH);
            let at=r.len()-n;
            self.pool.extend(r.drain(at..));
        }
    }
    fn buf(&mut self,sock:usize,need:usize)->Vec<u8> {
        let cfg=tuning();
        if cfg.size_classes {
            // Derive the request key once for lookup, reservation,
            // direct refill, and the retry. Allocation still uses the
            // exact same rounded capacity on a miss.
            let rounded=SizePool::rounded(need);
            let class=SizePool::capacity_class(rounded);
            if let Some(buf)=class.and_then(|i|self.sizes.take_class(i)){return buf;}
            // Inline owns every completed buffer locally. No sender
            // return endpoint or shared recycler can refill this miss.
            if cfg.inline_local_pool&&async_senders()==0{return Vec::with_capacity(rounded);}
            if self.drain_return(sock){
                // Returned owners entered the local size classes directly.
            }else if let Some(pool)=self.pool_for(sock).filter(|_|cfg.shared_classes){
                if let Some(i)=class{
                    self.sizes.prepare_refill_class(i,cfg.class_refill);
                    if let Ok(mut pool)=pool.try_lock(){
                        pool.refill_sizes_class(&mut self.sizes,i,cfg.class_refill);
                    }
                }
            }else{
                self.refill(sock);
                // Reference: classify arbitrary returned buffers
                // outside the shared lock, into the local cache.
                for buf in self.pool.drain(..){self.sizes.give(buf);}
            }
            return class.and_then(|i|self.sizes.take_class(i))
                .unwrap_or_else(||Vec::with_capacity(rounded));
        }
        if self.pool.is_empty(){self.refill(sock);}
        let mut b=self.pool.pop().unwrap_or_else(||Vec::with_capacity(4*DGRAM_MAX));
        b.clear();b
    }
    fn recycle(&mut self,buf:Vec<u8>) {
        let options=tuning();
        if options.size_classes{
            let cap=buf.capacity();
            if options.inline_local_pool&&cap%DGRAM_MAX==0&&
                (DGRAM_MAX..=WIRE_SEGS*DGRAM_MAX).contains(&cap)&&async_senders()==0{
                self.sizes.give_wire(buf);
            }else{self.sizes.give(buf);}
        }else if self.pool.len()<256{self.pool.push(buf);}
    }
    #[cfg(target_os="linux")]
    fn keep_local_compact(&mut self,mut plan:Box<scatter::CompactPlan>,limit:usize){
        plan.reset();
        if self.compact.len()<limit{self.compact.push(plan);}
    }
    // The inline cache owns only reset boxes. A bounded expansion
    // avoids discarding the excess of multi-port partial batches at
    // each tick boundary and immediately reallocating the same boxes.
    fn recycle_out(&mut self,buf:PacketBuf){
        #[cfg(target_os="linux")]
        let buf=match buf{
            PacketBuf::ScatterCompact(plan) if tuning().compact_pool=>{
                let cfg=tuning();
                let limit=local_compact_limit(self.queues.len(),cfg.batch_width,
                    cfg.inline_local_pool&&async_senders()==0);
                self.keep_local_compact(plan,limit);
                return;
            }
            PacketBuf::ScatterReliable(mut plan)
                if tuning().inline_local_pool&&async_senders()==0=>{
                    let (prefix,metadata)=plan.recycle_inline();
                    self.recycle(prefix);
                    self.inline_sources.keep_reliable_metadata(metadata);
                    if self.reliable.len()<BATCH{self.reliable.push(plan);}
                    return;
                }
            other=>other,
        };
        if let Some(buf)=buf.recycle(){self.recycle(buf);}
    }
    #[cfg(target_os="linux")]
    fn compact_plan(&mut self,sock:usize)->Box<scatter::CompactPlan>{
        let cfg=tuning();
        if cfg.compact_pool {
            if let Some(plan)=self.compact.pop(){return plan;}
            if !(cfg.inline_local_pool&&async_senders()==0)&&!self.drain_return(sock){
                if let Some(pool)=self.pool_for(sock){
                    if let Ok(mut pool)=pool.try_lock(){pool.refill_compact(&mut self.compact);}
                }
            }
            if let Some(plan)=self.compact.pop(){return plan;}
        }
        Box::default()
    }
    #[cfg(target_os="linux")]
    fn reliable_plan(&mut self,pk:&mut Packer,records:&Arc<Vec<[u8;13]>>,
        runs:&[std::ops::Range<usize>],tick:u32,count:usize,tail:&[u8],socket:usize,
        metadata_pool:bool,inline_owners:bool)->Option<Box<scatter::ReliablePlan>>{
        if count<scatter::MIN_RECORDS{return None;}
        let next=scatter::ReliablePlan::new_configured(pk,records,runs,tick,count,tail,socket,
            metadata_pool&&!inline_owners,inline_owners.then_some(&mut self.inline_sources))?;
        if inline_owners{
            if let Some(mut reusable)=self.reliable.pop(){*reusable=next;return Some(reusable);}
        }
        Some(Box::new(next))
    }
    fn replacement_batch(&mut self,sock:usize)->Vec<Out>{
        let cfg=tuning();
        if cfg.recycle_reverse!=0&&cfg.sharded_pool&&RING_SENDERS.get().is_some(){
            if let Some(batch)=self.empty_batches.pop(){return batch;}
            self.drain_return(sock);
            return self.empty_batches.pop().unwrap_or_else(||Vec::with_capacity(BATCH));
        }
        let limit=cfg.batch_cache;
        if limit==0{
            return self.pool_for(sock)
                .and_then(|pool|pool.try_lock().ok().and_then(|mut pool|pool.batch()))
                .unwrap_or_else(||Vec::with_capacity(BATCH));
        }
        if let Some(batch)=self.empty_batches.pop(){return batch;}
        // Allocate the tiny producer-local descriptor cache before the
        // lock. Empty vectors are usable on any socket/sender shard.
        self.empty_batches.reserve(limit);
        if let Some(pool)=self.pool_for(sock){
            if let Ok(mut pool)=pool.try_lock(){
                pool.refill_batches(&mut self.empty_batches,limit);
            }
        }
        self.empty_batches.pop().unwrap_or_else(||Vec::with_capacity(BATCH))
    }
    fn push(&mut self, sock: usize, out: Out, stats: &NetStats) {
        self.push_one(sock,out,stats);
        #[cfg(target_os="linux")]
        if let Some(p)=self.pending.get_mut(sock){
            if !p.trains.is_empty(){
                p.visits+=1;
                if p.visits>=tuning().ready_group {self.drain_port(sock,stats);}
            }
        }
    }
    fn push_one(&mut self, sock: usize, out: Out, stats: &NetStats) {
        debug_assert_eq!(sock,out.socket_index());
        let cfg=tuning();
        if self.queues.len() <= sock {
            self.queues.resize_with(sock + 1, Vec::new);
            if cfg.batch_bytes!=0{self.queued_bytes.resize(sock+1,0);}
        }
        let bytes=if cfg.batch_bytes!=0{out.batch_bytes()}else{0};
        // Flush the preceding FIFO prefix BEFORE adding an item that
        // would exceed the target. An oversized indivisible GSO message
        // is still sent intact, alone; the budget is not a delivery cap.
        if cfg.batch_bytes!=0&&batch_would_exceed(self.queues[sock].len(),self.queued_bytes[sock],bytes,cfg.batch_bytes){
            self.flush_one(sock,stats);
        }
        if cfg.lazy_queue&&self.queues[sock].capacity()==0&&async_senders()!=0{
            let replacement=self.replacement_batch(sock);
            self.queues[sock]=replacement;
        }
        self.queues[sock].push(out);
        if cfg.batch_bytes!=0{self.queued_bytes[sock]=self.queued_bytes[sock].saturating_add(bytes);}
        if cfg.dirty_flush{self.dirty.mark(sock);}
        if self.queues[sock].len()>=cfg.batch_width||
            cfg.batch_bytes!=0&&self.queued_bytes[sock]>=cfg.batch_bytes{
            self.flush_one(sock, stats);
        }
    }
    fn enqueue_ring(&mut self,index:usize,s:&RingSender,mut q:SendBatch,stats:&NetStats)->Result<(),SendBatch> {
        self.claim_ring(index,s);
        let Some(endpoint)=self.rings[index].as_mut()else{return Err(q);};
        let cfg=tuning();
        if cfg.ring_publish>1{
            debug_assert!(endpoint.pending.len()<cfg.ring_publish);
            endpoint.pending.push_back(q);
            if endpoint.pending.len()==cfg.ring_publish{
                self.flush_pending_ring(index,s,stats);
            }
            return Ok(());
        }
        let mut retry=RingRetry::default();
        loop {
            match endpoint.outgoing.try_push(q) {
                Ok(())=>{
                    endpoint.observe_depth(index);
                    s.wake.publish_lane(endpoint.index,cfg.ring_wake_gate);
                    return Ok(());
                }
                Err(PushError::Closed(batch))=>return Err(batch),
                Err(PushError::Full(batch))=>{
                    q=batch;
                    if retry.notify_due(cfg.ring_retry_notify){
                        s.wake.publish_lane(endpoint.index,cfg.ring_wake_gate);
                    }
                    retry.wait();
                }
            }
        }
    }

    fn flush_pending_ring(&mut self,index:usize,s:&RingSender,stats:&NetStats){
        let Some(endpoint)=self.rings.get_mut(index).and_then(Option::as_mut)else{return;};
        if endpoint.pending.is_empty(){return;}
        let cfg=tuning();
        let mut retry=RingRetry::default();
        while !endpoint.pending.is_empty(){
            match endpoint.outgoing.try_push_prefix(&mut endpoint.pending,4){
                Ok(0)=>{
                    if retry.notify_due(cfg.ring_retry_notify){
                        s.wake.publish_lane(endpoint.index,cfg.ring_wake_gate);
                    }
                    retry.wait();
                }
                Ok(_)=>{
                    endpoint.observe_depth(index);
                    s.wake.publish_lane(endpoint.index,cfg.ring_wake_gate);
                    retry=RingRetry::default();
                }
                Err(())=>break,
            }
        }
        if endpoint.pending.is_empty(){return;}
        // Receiver closed: only the unpublished owners remain here.
        // Send them inline in staging order, exactly once. A queue
        // may already contain later packets for this socket, so only
        // install a recycled empty vector in a genuinely vacant slot.
        let mut failed=std::mem::take(&mut endpoint.pending);
        while let Some(mut q)=failed.pop_front(){
            let sock=q[0].socket_index();
            let sample = sample_service(&q);
            let (dropped,bytes)=send_batch(&sockets()[sock],&q);
            report_service(sample, sock, 1, dropped);
            self.traffic.sent(stats,bytes,dropped);
            for o in q.drain(..){
                self.recycle_out(o.buf);
            }
            if cfg.lazy_queue&&self.queues[sock].capacity()==0&&q.capacity()<=2*BATCH{
                self.queues[sock]=q;
            }
        }
        // Reuse the bounded staging descriptor allocation after fallback.
        self.rings[index].as_mut().unwrap().pending=failed;
    }
    fn flush_one(&mut self, sock: usize, stats: &NetStats) {
        // All exit paths leave this socket empty (including inline
        // fallback if an async sender closes). Clear before dispatch.
        if tuning().dirty_flush{self.dirty.clear(sock);}
        // A worker may finish a port without ever allocating a queue
        // (e.g. all sends took the immediate path). No socket index panic.
        if let Some(bytes)=self.queued_bytes.get_mut(sock){*bytes=0;}
        if self.queues.get(sock).is_none_or(Vec::is_empty) {
            return;
        }
        let count=async_senders();
        if count>0 {
            let q=if tuning().lazy_queue{
                // No replacement allocation until another packet is
                // actually queued for this socket. The sent batch
                // retains its original allocation and ownership.
                std::mem::take(&mut self.queues[sock])
            }else{
                let replacement=self.replacement_batch(sock);
                std::mem::replace(&mut self.queues[sock],replacement)
            };
            // Never silently lose a batch if an asynchronous worker
            // exits. Account for failure and use the existing inline send
            // path rather than wedging all future traffic on this socket.
            let index=sock%count;
            sample_dispatch(&q);
            let result=if let Some(senders)=RING_SENDERS.get() {
                self.enqueue_ring(index,&senders[index],q,stats)
            }else{
                SENDERS.get().unwrap()[index].send(q).map_err(|e|e.0)
            };
            match result {
                Ok(())=>return,
                Err(mut q)=>{
                    let sample = sample_service(&q);
                    let (dropped,bytes)=send_batch(&sockets()[sock],&q);
                    report_service(sample, sock, 1, dropped);
                    self.traffic.sent(stats,bytes,dropped);
                    for o in q.drain(..) {
                        self.recycle_out(o.buf);
                    }
                    if tuning().lazy_queue&&q.capacity()<=2*BATCH{
                        self.queues[sock]=q;
                    }
                    return;
                }
            }
        }
        let mut q = std::mem::take(&mut self.queues[sock]);
        let sample=sample_inline(tuning().fanout_counters,q.len());
        #[cfg(target_os="linux")]
        let (dropped,bytes)={
            debug_assert!(!port_queue::active(),"queued ticks bypass Tx");
            WIDENED.with(|v|v.set(0));
            let result=send_batch_in(&sockets()[sock],&q,Some(&self.inline_sources));
            port_queue::account(sock,&q,result,WIDENED.with(|v|v.replace(0)));
            result
        };
        #[cfg(not(target_os="linux"))]
        let (dropped, bytes) = send_batch(&sockets()[sock], &q);
        report_service(sample,sock,1,dropped);
        self.traffic.sent(stats,bytes,dropped);
        for o in q.drain(..) {
            self.recycle_out(o.buf);
            self.flights.retire(o.receipt);
        }
        self.queues[sock] = q;
    }
    fn drain_port(&mut self,sock:usize,stats:&NetStats){
        self.drain_port_with_tail(sock,stats,None);
    }
    fn drain_port_with_tail(&mut self,sock:usize,stats:&NetStats,window:Option<TailWindow>){
        #[cfg(not(target_os="linux"))]
        let _=window;
        self.flush_one(sock,stats);
        #[cfg(target_os="linux")]
        if self.pending.get(sock).is_some_and(|p|!p.trains.is_empty()){
            let mut pending=std::mem::take(&mut self.pending[sock]);
            // Every preceding group has now completed synchronously.
            // The receipt guard in walk_inline rejects an incomplete
            // prefix, including partial fallback to plain datagrams.
            while !pending.trains.is_empty(){
                pending.round(sock,tuning().reliable_gso,|out|self.push_one(sock,out,stats));
                // Prefixes stay synchronous. Only the last independent
                // round can transfer, and offer rechecks every receipt.
                if pending.trains.is_empty(){
                    if let Some(w)=window.filter(|w|w.predictive()){
                        port_queue::tail::offer(w,self,sock);
                    }
                }
                self.flush_one(sock,stats);
            }
            pending.visits=0;
            pending.bytes=0;
            self.pending[sock]=pending;
        }
    }
    fn flush_all(&mut self, stats: &NetStats) {
        // Auto-flush can clear dirty even when a later group is owed.
        #[cfg(target_os="linux")]
        for sock in 0..self.pending.len(){
            if !self.pending[sock].trains.is_empty(){self.drain_port(sock,stats);}
        }
        if tuning().dirty_flush&&self.queues.len()<=64{
            debug_assert_eq!(self.dirty.0,self.queues.iter().enumerate()
                .filter(|(_,q)|!q.is_empty()).fold(0u64,|mask,(i,_)|mask|(1u64<<i)));
            for sock in self.dirty.take_marked() {
                self.flush_one(sock, stats);
            }
        }else{
            for s in 0..self.queues.len() {
                self.flush_one(s, stats);
            }
        }
        // Crucially, flush even when there are no dirty socket queues:
        // full socket batches may already have moved into staging.
        // This runs on every actual producer before the fan-out join.
        if tuning().ring_publish>1{
            if let Some(senders)=RING_SENDERS.get(){
                for (index,sender) in senders.iter().enumerate().take(self.rings.len()){
                    self.flush_pending_ring(index,sender,stats);
                }
            }
        }
        self.traffic.publish(stats);
        #[cfg(target_os="linux")]
        {
            // All synchronous queues have been consumed. No local token
            // escapes this producer; release publication owners only now.
            debug_assert!(self.queues.iter().all(Vec::is_empty));
            self.shared_state.release_inline_bodies(&mut self.inline_sources.bodies);
            self.inline_sources.clear();
            self.shared_state.end_tick();
        }
    }
}

/// Flush only the current producer. Affine broadcast calls this on each
/// actual Rayon worker before the joined fan-out completes.
pub(crate) fn flush_current_port(port:usize,stats:&NetStats,late:Option<TailWindow>) {
    // The queued pipeline has one producer per socket. Synchronous range
    // jobs own disjoint viewers and flush only their thread-local batch.
    debug_assert_eq!(async_senders(),0);
    #[cfg(target_os="linux")]
    if port_queue::active(){port_queue::flush(port);return}
    #[cfg(not(target_os="linux"))]
    let _=late;
    TX.with(|cell|{
        let mut tx=cell.borrow_mut();
        #[cfg(target_os="linux")]
        if let Some(window)=late{port_queue::tail::offer(window,&mut tx,port);}
        tx.drain_port_with_tail(port,stats,late);
    });
}
pub(crate) fn finish_worker(stats:&NetStats,late:Option<TailWindow>) {
    #[cfg(not(target_os="linux"))]
    let _=late;
    TX.with(|cell|{
        let mut tx=cell.borrow_mut();
        #[cfg(target_os="linux")]
        if let Some(window)=late{
            // Spatial workers may still own final batches on multiple ports.
            for port in 0..tx.queues.len(){
                if window.predictive() && tx.pending.get(port).is_some_and(|p|!p.trains.is_empty()){
                    tx.drain_port_with_tail(port,stats,Some(window));
                }else if !tx.queues[port].is_empty(){
                    port_queue::tail::offer(window,&mut tx,port);
                }
            }
        }
        tx.flush_all(stats);
    });
}
pub(crate) fn flush_current_worker(stats:&NetStats) {
    finish_worker(stats,None);
}
// Only bounded SPSC rings use deferred completion. Channels and
// synchronous sends keep their existing semantics. In the candidate,
// tick N's packets can be in flight during tick N+1 preparation, but
// must complete before ANY N+1 packet is published. Thus migration of
// a viewer to another producer cannot invert ticks. Out owns all bytes
// (including shared Arc snapshots); no authoritative row is borrowed.
#[inline]
fn overlap_rings()->bool{tuning().ring_tick_overlap&&RING_SENDERS.get().is_some()}
pub(crate) fn before_fanout(){
    if overlap_rings(){drain_rings();}
}
pub(crate) fn finish_pending_ticks(){
    if overlap_rings(){drain_rings();}
}
fn end_fanout_barrier(){
    if !overlap_rings(){drain_rings();}
}

/// All pool producers have already flushed. Avoid a second broadcast.
/// The caller flush also publishes staged prefixes in the overlap mode.
pub(crate) fn finish_affine_tick(stats:&NetStats) {
    flush_current_worker(stats);
    end_fanout_barrier();
}

/// Send what's batched on every fan-out worker (call after the fan-out).
/// The calling thread too: a small fan-out (a few players) runs on it, not on
/// the pool, and its batch would otherwise wait until BATCH clients piled up.
pub fn flush_workers(finish:impl Fn()+Sync) {
    finish();
    rayon::broadcast(|_| finish());
    end_fanout_barrier();
}

/// Returns (datagrams dropped, bytes sent). Datagrams the kernel won't take
/// right now are dropped: they're this tick's data, and the reliable ones
/// will be resent.
#[cfg(target_os = "linux")]
fn send_batch(sock: &UdpSocket, q: &[Out]) -> (usize, usize) {
    send_batch_in(sock,q,None)
}
#[cfg(target_os="linux")]
fn send_batch_in(sock:&UdpSocket,q:&[Out],sources:Option<&scatter::InlineSources>)->(usize,usize){
    walk_inline(q,|chunk|send_chunk(sock,chunk,sources))
}

// Independent descriptors share syscalls. A dependent range may start
// only after the preceding syscall has committed that flight's prefix.
// Adjacent reliable-only packets can share a call, never its snapshot.
#[cfg(target_os="linux")]
fn walk_inline(q:&[Out],mut submit:impl FnMut(&[Out])->(usize,usize))->(usize,usize){
    let (mut i,mut lost,mut bytes)=(0,0,0);
    while i<q.len(){
        let limit=(i+BATCH).min(q.len());
        let mut end=i+1;
        if let Some((f,k))=q[i].receipt.as_ref().and_then(Receipt::flight){
            if f.accepted.load(Ordering::Acquire)!=k{
                lost+=q[i].segment_count();
                i+=1;
                continue
            }
            if k<f.aux{
                while end<limit&&matches!(&q[end].receipt,Some(Receipt::Group(b,j))
                    if std::ptr::eq(f,b.as_ref())&&*j==k+end-i&&*j<f.aux){end+=1;}
            }else if f.aux==0{
                end=independent_end(q,end,limit);
            }
        }else{
            end=independent_end(q,end,limit);
        }
        let (d,b)=submit(&q[i..end]);
        lost+=d;bytes+=b;i=end;
    }
    (lost,bytes)
}
#[cfg(target_os="linux")]
fn independent_end(q:&[Out],mut end:usize,limit:usize)->usize{
    while end<limit{
        if let Some((f,k))=q[end].receipt.as_ref().and_then(Receipt::flight){
            // Two nonempty ranges of the same flight cannot both start
            // at its current accepted offset. Other flights can share
            // a syscall, even when their own offsets are nonzero.
            if f.aux!=0||f.accepted.load(Ordering::Acquire)!=k{break}
        }
        end+=1;
    }
    end
}

#[cfg(target_os="linux")]
thread_local!{
    // Only consulted at the outer inline accounting boundary. The FIFO
    // already uses the standard stride and accounts plain sends directly.
    static WIDENED:std::cell::Cell<usize>=const{std::cell::Cell::new(0)};
}

// Read once per worker at the tick barrier. Includes automatic byte and
// width flushes which are invisible to the final port-drain timer.
#[derive(Default,Clone,Copy)]
pub(crate) struct InlineMeter{
    pub(crate) sizes:[u64;3],pub(crate) deferred:u64,pub(crate) calls:u64,
    pub(crate) requested:u64,pub(crate) accepted:u64,pub(crate) ns:u64,
}
impl InlineMeter{
    pub(crate) fn merge(&mut self,b:Self){
        for (n,v) in self.sizes.iter_mut().zip(b.sizes){*n+=v;}
        self.deferred+=b.deferred;self.calls+=b.calls;self.requested+=b.requested;
        self.accepted+=b.accepted;self.ns+=b.ns;
    }
}
thread_local!{static INLINE_METER:std::cell::Cell<InlineMeter>=Default::default();}
pub(crate) fn take_inline_meter()->InlineMeter{INLINE_METER.with(std::cell::Cell::take)}
#[cfg(target_os="linux")]
fn unsupported_gso(errno:i32,segments:usize)->bool{
    segments>1&&matches!(errno,libc::EINVAL|libc::EMSGSIZE|libc::EOPNOTSUPP|libc::ENOPROTOOPT)
}
#[cfg(target_os="linux")]
#[derive(Default,Debug,PartialEq,Eq)]
struct PlainResult{bytes:usize,accepted:usize,drops:usize,extra:usize}

#[cfg(target_os="linux")]
fn retry_plain(row:&Out,sources:Option<&scatter::InlineSources>,
    mut send:impl FnMut(&[u8])->bool)->PlainResult{
    let n=row.segment_count();
    let expanded=match &row.buf{
        PacketBuf::OwnStride{bytes,stride}=>Some(expand_gso_stride(bytes.clone(),n,*stride)),
        other=>other.materialize_scatter(sources,n),
    };
    let payload=expanded.as_deref().unwrap_or_else(||row.buf.bytes());
    debug_assert_eq!(payload.len().div_ceil(DGRAM_MAX),n);
    let mut result=PlainResult{extra:payload.len()-row.batch_bytes(),..Default::default()};
    for data in payload.chunks(DGRAM_MAX){
        if !send(data){break}
        if let Some(r@(Receipt::Group(..)|Receipt::Inline(_)))=&row.receipt{r.accept(result.accepted,1);}
        result.accepted+=1;result.bytes+=data.len();
    }
    result.drops=n-result.accepted;
    if matches!(&row.receipt,Some(Receipt::Single(..))){
        if result.drops==0{row.accepted();}else{
            accepted_packets(result.accepted);
            MISSED.fetch_add(1,Ordering::Relaxed);
        }
    }
    result
}

// Linux descriptor storage is independent of the packet/plan owners.
// Keep the original stack implementation and two persistent alternatives.
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
enum TxDescMode{Stack,Rearm,Template}
impl TxDescMode{
    fn configured()->Self{
        match std::env::var("TIDE_TX_DESC").as_deref().unwrap_or("stack"){
            "stack"=>Self::Stack,"rearm"=>Self::Rearm,"template"=>Self::Template,
            v=>panic!("unknown TIDE_TX_DESC={v}; use stack, rearm or template"),
        }
    }
}

// Raw pointer fields in retained headers are never dereferenced between
// calls. All submitted rows receive fresh pointers/counts on every call.
// No owner is retained by this storage and it is never shared or sent.
#[cfg(target_os="linux")]
struct TxDescriptors{
    #[cfg(not(feature="udp-native-address"))]
    addrs:[std::mem::MaybeUninit<libc::sockaddr_storage>;BATCH],
    iovs:[std::mem::MaybeUninit<libc::iovec>;BATCH],
    cmsgs:[std::mem::MaybeUninit<[u64;4]>;BATCH],
    shared_control:std::mem::MaybeUninit<[u64;4]>,
    msgs:[std::mem::MaybeUninit<libc::mmsghdr>;BATCH],
    control_ready:u64,
    shared_ready:bool,
}
#[cfg(target_os="linux")]
impl TxDescriptors{
    fn new(initialized:bool)->Self{
        use std::mem::MaybeUninit;
        let mut bank=Self{
            #[cfg(not(feature="udp-native-address"))]
            addrs:[const{MaybeUninit::uninit()};BATCH],
            iovs:[const{MaybeUninit::uninit()};BATCH],
            cmsgs:[const{MaybeUninit::uninit()};BATCH],
            shared_control:MaybeUninit::uninit(),
            msgs:[const{MaybeUninit::uninit()};BATCH],
            control_ready:0,shared_ready:false,
        };
        if initialized{
            // Linux mmsghdr contains only integer and raw pointer fields.
            // A zero header is valid and the actual fields are rearmed
            // before every use. Only the persistent path reads these.
            for row in &mut bank.msgs{row.write(unsafe{std::mem::zeroed()});}
        }
        bank
    }
}

// Sender-local descriptor capacity; entries themselves are rebuilt from
// owned plans every syscall. Raw addresses never cross thread boundaries.
#[cfg(target_os="linux")]
thread_local! {
    static SCATTER_IOVS:RefCell<ScatterScratch>=const{RefCell::new(ScatterScratch{fragments:Vec::new(),headers:Vec::new(),retained_headers:Vec::new()})};
    static TX_DESCRIPTORS:RefCell<Option<Box<TxDescriptors>>>=const{RefCell::new(None)};
}
#[cfg(target_os="linux")]
#[derive(Default)]
struct ScatterScratch {
    fragments:Vec<libc::iovec>,
    headers:Vec<scatter::Plan>,
    // Initialized sender-local byte storage, never an owner or pointer.
    // Retained rows are rearmed before any iovec can reference them.
    retained_headers:Vec<scatter::Plan>,
}
#[cfg(target_os="linux")]
impl ScatterScratch {
    fn clear(&mut self){self.fragments.clear();self.headers.clear();}
}
// Count both scatter forms in a single traversal. Reference mode
// retains the earlier independent probes and exact reservation sizes.
#[cfg(target_os="linux")]
#[derive(Clone,Copy,Debug,Default,PartialEq,Eq)]
struct BatchKinds{scatter:usize,compact:usize,iov_bound:usize}
#[cfg(target_os="linux")]
impl BatchKinds{
    #[cfg(test)]
    fn count(q:&[Out])->Self{Self::count_mode(q,false)}
    #[inline]
    fn count_mode<'a>(q:impl IntoIterator<Item=&'a Out>,tight:bool)->Self{
        let mut result=Self::default();
        for o in q {
            match &o.buf{
                PacketBuf::Scatter(plan)=>{
                    result.scatter+=1;
                    if tight{result.iov_bound+=plan.iov_bound();}
                }
                PacketBuf::ScatterReliable(plan)=>{
                    result.scatter+=1;
                    if tight{result.iov_bound+=plan.iov_bound();}
                }
                PacketBuf::ScatterCompact(plan)=>{
                    result.scatter+=1;result.compact+=1;
                    if tight{result.iov_bound+=plan.iov_bound();}
                }
                _=>{}
            }
        }
        result
    }
}
#[cfg(target_os = "linux")]
fn send_chunk(sock: &UdpSocket, q: &[Out],sources:Option<&scatter::InlineSources>) -> (usize, usize) {
    let cfg=tuning();
    let kinds=cfg.batch_classify.then(||BatchKinds::count_mode(q,cfg.scatter_fused));
    if cfg.contiguous_send&&!kinds.map_or_else(||q.iter().any(|o|o.buf.is_scatter()),|k|k.scatter!=0){
        return send_contiguous_chunk(sock,q,cfg.shared_gso);
    }
    if cfg.iov_reuse&&kinds.map_or_else(||q.iter().any(|o|o.buf.is_scatter()),|k|k.scatter!=0){
        return SCATTER_IOVS.with(|scratch|{
            if let Ok(mut scratch)=scratch.try_borrow_mut(){
                scratch.clear();
                let result=send_chunk_with_in(sock,q,&mut scratch,cfg.shared_gso,kinds,sources);
                // Retain only capacity, not pointers to dropped plans.
                scratch.clear();result
            }else{
                // Defensive reentrant fallback: no overlapping borrows.
                send_chunk_with_in(sock,q,&mut ScatterScratch::default(),cfg.shared_gso,kinds,sources)
            }
        });
    }
    send_chunk_with_in(sock,q,&mut ScatterScratch::default(),cfg.shared_gso,kinds,sources)
}
#[cfg(target_os="linux")]
fn send_contiguous_chunk(sock:&UdpSocket,q:&[Out],shared_gso:bool)->(usize,usize){
    debug_assert!(q.iter().all(|o|!o.buf.is_scatter()));
    send_chunk_mode::<false,_>(sock,q,&mut ScatterScratch::default(),shared_gso,None,0)
}
#[cfg(target_os="linux")]
#[cfg(test)]
fn send_chunk_with(sock:&UdpSocket,q:&[Out],scratch:&mut ScatterScratch,shared_gso:bool,kinds:Option<BatchKinds>)->(usize,usize) {
    send_chunk_with_in(sock,q,scratch,shared_gso,kinds,None)
}
#[cfg(target_os="linux")]
fn send_chunk_with_in(sock:&UdpSocket,q:&[Out],scratch:&mut ScatterScratch,shared_gso:bool,kinds:Option<BatchKinds>,
    sources:Option<&scatter::InlineSources>)->(usize,usize){
    send_chunk_mode_in::<true,_>(sock,q,scratch,shared_gso,kinds,0,sources)
}
// Compile the same descriptor construction, kernel accounting and
// retry loop twice. MIXED=false has no scatter scratch preparation,
// header/range traversal, fragment branch or scatter-error retry.
#[cfg(target_os="linux")]
fn send_chunk_mode<const MIXED:bool,T:AsRef<Out>>(sock:&UdpSocket,q:&[T],scratch:&mut ScatterScratch,
                                    shared_gso:bool,kinds:Option<BatchKinds>,boundaries:u64)->(usize,usize) {
    send_chunk_mode_in::<MIXED,_>(sock,q,scratch,shared_gso,kinds,boundaries,None)
}
#[cfg(target_os="linux")]
fn send_chunk_mode_in<const MIXED:bool,T:AsRef<Out>>(sock:&UdpSocket,q:&[T],scratch:&mut ScatterScratch,
    shared_gso:bool,kinds:Option<BatchKinds>,boundaries:u64,sources:Option<&scatter::InlineSources>)->(usize,usize){
    let mode=tuning().tx_desc;
    if mode==TxDescMode::Stack{
        return send_chunk_stack_in::<MIXED,_>(sock,q,scratch,shared_gso,kinds,boundaries,sources);
    }
    TX_DESCRIPTORS.with(|storage|{
        if let Ok(mut slot)=storage.try_borrow_mut(){
            let bank=slot.get_or_insert_with(||Box::new(TxDescriptors::new(true)));
            send_chunk_storage_in::<MIXED,_,true>(sock,q,scratch,shared_gso,kinds,boundaries,
                bank.as_mut(),mode==TxDescMode::Template,sources,tuning().scatter_fused)
        }else{
            // Nested scatter materialization retry must never alias or
            // overwrite the outer call's live descriptors.
            send_chunk_stack_in::<MIXED,_>(sock,q,scratch,shared_gso,kinds,boundaries,sources)
        }
    })
}

// Keep the large fixed stack bank out of the persistent caller's frame.
#[cfg(target_os="linux")]
#[cfg(test)]
fn send_chunk_stack<const MIXED:bool,T:AsRef<Out>>(sock:&UdpSocket,q:&[T],scratch:&mut ScatterScratch,
                                    shared_gso:bool,kinds:Option<BatchKinds>,boundaries:u64)->(usize,usize){
    send_chunk_stack_in::<MIXED,_>(sock,q,scratch,shared_gso,kinds,boundaries,None)
}
#[cfg(target_os="linux")]
#[inline(never)]
fn send_chunk_stack_in<const MIXED:bool,T:AsRef<Out>>(sock:&UdpSocket,q:&[T],scratch:&mut ScatterScratch,
    shared_gso:bool,kinds:Option<BatchKinds>,boundaries:u64,sources:Option<&scatter::InlineSources>)->(usize,usize){
    let mut bank=TxDescriptors::new(false);
    send_chunk_storage_in::<MIXED,_,false>(sock,q,scratch,shared_gso,kinds,boundaries,&mut bank,false,sources,tuning().scatter_fused)
}

#[cfg(target_os="linux")]
#[cfg(test)]
fn send_chunk_storage<const MIXED:bool,T:AsRef<Out>,const REARM:bool>(
    sock:&UdpSocket,q:&[T],scratch:&mut ScatterScratch,shared_gso:bool,
    kinds:Option<BatchKinds>,boundaries:u64,bank:&mut TxDescriptors,template:bool)->(usize,usize) {
    send_chunk_storage_in::<MIXED,_,REARM>(sock,q,scratch,shared_gso,kinds,boundaries,bank,template,None,false)
}
#[cfg(target_os="linux")]
fn send_chunk_storage_in<const MIXED:bool,T:AsRef<Out>,const REARM:bool>(
    sock:&UdpSocket,q:&[T],scratch:&mut ScatterScratch,shared_gso:bool,
    kinds:Option<BatchKinds>,boundaries:u64,bank:&mut TxDescriptors,template:bool,
    sources:Option<&scatter::InlineSources>,fused:bool)->(usize,usize){
    submit_descriptors::<MIXED,T,REARM>(sock,q,scratch,shared_gso,kinds,boundaries,bank,template,sources,fused,None)
}
// A queued sender can request one nonblocking syscall. Its caller owns
// retry scheduling, so no failed suffix is consumed by the inline loop.
#[cfg(target_os="linux")]
fn submit_descriptors<const MIXED:bool,T:AsRef<Out>,const REARM:bool>(
    sock:&UdpSocket,q:&[T],scratch:&mut ScatterScratch,shared_gso:bool,
    kinds:Option<BatchKinds>,boundaries:u64,bank:&mut TxDescriptors,template:bool,
    sources:Option<&scatter::InlineSources>,fused:bool,attempt:Option<&mut Result<usize,i32>>)->(usize,usize){
    use std::{mem::size_of, os::fd::AsRawFd, ptr};
    const SOL_UDP: libc::c_int = 17;
    const UDP_SEGMENT: libc::c_int = 103;
    assert!(q.len() <= BATCH);

    // Destructure disjoint storage so no backing array can be moved
    // during synchronous submission. The stack reference initializes
    // only the submitted prefix, while persistent headers start valid.
    let TxDescriptors{
        #[cfg(not(feature="udp-native-address"))]
        addrs,
        iovs,cmsgs,shared_control,msgs,control_ready,shared_ready,
    }=bank;
    // Pin the first offload stride to shared storage for this syscall.
    // Other strides get independent controls. No prescan of a full batch
    // or rewrite of a control already referenced by an earlier row.
    let mut shared_stride=None;
    let shared_ptr=shared_control.as_mut_ptr();
    let mut shared_len:libc::size_t=0;
    // The normal contiguous batch keeps its original stack iovecs. For
    // queued scatter, build all fragment descriptors before taking any
    // pointers into the scratch vector, so no later push can move them.
    let ScatterScratch{fragments,headers,retained_headers}=scratch;
    let mut fragment_ranges=[(0usize,0usize);BATCH];
    if MIXED{
        debug_assert!(fragments.is_empty()&&headers.is_empty());
        let reuse_headers=tuning().header_reuse;
        if fused{
            // A caller may provide counts without layout bounds (legacy
            // reference tests). Compute both in one pass only if needed.
            let k=kinds.filter(|k|k.scatter==0||k.iov_bound!=0)
                .unwrap_or_else(||BatchKinds::count_mode(q.iter().map(|o|o.as_ref()),true));
            fragments.reserve(k.iov_bound);
            // Initialize all backing rows BEFORE issuing references.
            // iter_mut yields disjoint rows, no subsequent resize or
            // reborrow of the whole header bank occurs before sendmmsg.
            let storage=if reuse_headers{retained_headers}else{headers};
            if storage.len()<k.compact{storage.resize_with(k.compact,scatter::Plan::empty);}
            let mut rows=storage[..k.compact].iter_mut();
            for (i,o) in q.iter().map(|o|o.as_ref()).enumerate(){
                let start=fragments.len();
                let emit=|part:&[u8]|fragments.push(libc::iovec{
                    iov_base:part.as_ptr() as *mut _,iov_len:part.len(),
                });
                match &o.buf{
                    PacketBuf::Scatter(plan)=>plan.parts(emit),
                    PacketBuf::ScatterReliable(plan)=>plan.parts_in(sources,emit),
                    PacketBuf::ScatterCompact(plan)=>{
                        let row=rows.next().expect("compact header count");
                        plan.rearm_headers_fused(row);
                        plan.parts_in(row,sources,emit);
                    }
                    _=>continue,
                }
                let len=fragments.len()-start;
                assert!(len>0&&len<=scatter::MAX_IOVS);
                fragment_ranges[i]=(start,len);
            }
            debug_assert!(rows.next().is_none());
            debug_assert!(fragments.len()<=k.iov_bound);
        }else{
            // Reference: construct all headers, then all fragments.
            let scatter_count=kinds.map_or_else(||q.iter().filter(|o|o.as_ref().buf.is_scatter()).count(),|k|k.scatter);
            fragments.reserve(scatter_count*scatter::MAX_IOVS);
            let mut header_count=0;
            if scatter_count!=0{
                let count=kinds.map_or_else(||q.iter().filter(|o|matches!(&o.as_ref().buf,PacketBuf::ScatterCompact(_))).count(),|k|k.compact);
                if reuse_headers{
                    retained_headers.reserve(count.saturating_sub(retained_headers.len()));
                    for o in q.iter().map(|o|o.as_ref()){
                        if let PacketBuf::ScatterCompact(plan)=&o.buf{
                            if let Some(row)=retained_headers.get_mut(header_count){
                                plan.rearm_headers(row);
                            }else{
                                retained_headers.push(plan.headers());
                            }
                            header_count+=1;
                        }
                    }
                }else{
                    headers.reserve(count);
                    for o in q.iter().map(|o|o.as_ref()){
                        if let PacketBuf::ScatterCompact(plan)=&o.buf{headers.push(plan.headers());}
                    }
                    header_count=headers.len();
                }
                debug_assert_eq!(header_count,count);
                let mut header_iter=if reuse_headers{retained_headers[..header_count].iter()}else{headers.iter()};
                for (i,o) in q.iter().map(|o|o.as_ref()).enumerate(){
                    let start=fragments.len();
                    let emit=|part:&[u8]|fragments.push(libc::iovec{
                        iov_base:part.as_ptr() as *mut _,iov_len:part.len(),
                    });
                    match &o.buf{
                        PacketBuf::Scatter(plan)=>plan.parts(emit),
                        PacketBuf::ScatterReliable(plan)=>plan.parts_in(sources,emit),
                        PacketBuf::ScatterCompact(plan)=>plan.parts_in(header_iter.next().expect("compact headers"),sources,emit),
                        _=>continue,
                    }
                    let len=fragments.len()-start;
                    assert!(len>0&&len<=scatter::MAX_IOVS);
                    fragment_ranges[i]=(start,len);
                }
                debug_assert!(header_iter.next().is_none());
            }
        }
    }
    for (i, o) in q.iter().map(|o|o.as_ref()).enumerate() {
        // sockaddr_storage is aligned/sized for both Internet address
        // families; msg_namelen limits the kernel read to the written type.
        #[cfg(feature="udp-native-address")]
        let (addr,addr_len)=o.addr.raw();
        #[cfg(not(feature="udp-native-address"))]
        let (addr,addr_len)={
        let addr = addrs[i].as_mut_ptr();
        let addr_len = match o.addr {
            SocketAddr::V4(v4) => {
                unsafe { addr.cast::<libc::sockaddr_in>().write(libc::sockaddr_in {
                    sin_family: libc::AF_INET as libc::sa_family_t,
                    sin_port: v4.port().to_be(),
                    sin_addr: libc::in_addr {
                        s_addr: u32::from_ne_bytes(v4.ip().octets()),
                    },
                    sin_zero: [0; 8],
                }); }
                size_of::<libc::sockaddr_in>()
            }
            SocketAddr::V6(v6) => {
                unsafe { addr.cast::<libc::sockaddr_in6>().write(libc::sockaddr_in6 {
                    sin6_family: libc::AF_INET6 as libc::sa_family_t,
                    sin6_port: v6.port().to_be(),
                    sin6_flowinfo: v6.flowinfo().to_be(),
                    sin6_addr: libc::in6_addr { s6_addr: v6.ip().octets() },
                    sin6_scope_id: v6.scope_id(),
                }); }
                size_of::<libc::sockaddr_in6>()
            }
        };
        (addr.cast::<libc::c_void>(),addr_len as libc::socklen_t)
        };
        let (iov,iov_len)=if MIXED&&fragment_ranges[i].1!=0 {
            let (first,len)=fragment_ranges[i];
            // Initialized, immovable descriptor range. The underlying
            // records, header and tail are owned by q for this syscall.
            (fragments[first..first+len].as_mut_ptr(),len)
        }else{
            let bytes=o.buf.bytes();
            (iovs[i].write(libc::iovec{
                iov_base:bytes.as_ptr() as *mut _,iov_len:bytes.len(),
            }) as *mut libc::iovec,1)
        };
        let row=if REARM{
            // SAFETY: persistent construction initialized every row.
            // No stale pointer is read or dereferenced.
            unsafe{msgs[i].assume_init_mut()}
        }else{
            msgs[i].write(libc::mmsghdr{msg_hdr:unsafe{std::mem::zeroed()},msg_len:0})
        };
        let h=&mut row.msg_hdr;
        h.msg_name = addr;
        h.msg_namelen = addr_len;
        h.msg_iov = iov;
        h.msg_iovlen = iov_len as _;
        // Both kernel output and optional control state must be
        // rearmed, particularly when a GSO slot becomes plain UDP.
        h.msg_control=ptr::null_mut();
        h.msg_controllen=0;
        h.msg_flags=0;
        row.msg_len=0;
        if o.segment_count() > 1 {
            // Linux ancillary headers require alignment; u64 backing words
            // supply it on our Linux targets. The initialized storage is
            // large enough for the header and the u16 GSO segment size.
            let stride=o.gso_stride();
            let share=shared_gso&&shared_stride.is_none_or(|v|v==stride);
            if share&&shared_len!=0 {
                // Linux reads ancillary data for sendmsg/sendmmsg. It
                // does not write the user control buffer. All GSO
                // messages here use the same constant segment size.
                h.msg_control=shared_ptr.cast();
                h.msg_controllen=shared_len as _;
            }else{
                unsafe {
                    let space = libc::CMSG_SPACE(2) as usize;
                    assert!(space <= size_of::<[u64; 4]>());
                    let storage=if share{shared_ptr}else{cmsgs[i].as_mut_ptr()};
                    h.msg_control=storage.cast();
                    h.msg_controllen=space as _;
                    // sendmmsg reads (never writes) ancillary bytes.
                    // Cached storage contains only the constant
                    // UDP_SEGMENT header and segment size, no pointers.
                    let bit=1u64<<i;
                    let initialized=REARM&&template&&if share{*shared_ready}else{*control_ready&bit!=0};
                    if !initialized{
                        storage.write([0;4]);
                        let c = libc::CMSG_FIRSTHDR(&*h);
                        assert!(!c.is_null());
                        (*c).cmsg_level=SOL_UDP;
                        (*c).cmsg_type=UDP_SEGMENT;
                        (*c).cmsg_len=libc::CMSG_LEN(2) as _;
                        if REARM&&template{
                            if share{*shared_ready=true;}else{*control_ready|=bit;}
                        }
                    }
                    let c=libc::CMSG_FIRSTHDR(&*h);
                    assert!(!c.is_null());
                    ptr::write_unaligned(libc::CMSG_DATA(c) as *mut u16,stride as u16);
                    if share{shared_stride=Some(stride);shared_len=space as _;}
                }
            }
        }
    }
    if let Some(outcome)=attempt{
        // SAFETY: identical descriptor preparation and lifetimes to the
        // synchronous loop. The kernel consumes only the accepted prefix.
        let n=unsafe{libc::sendmmsg(sock.as_raw_fd(),msgs.as_mut_ptr().cast(),q.len() as u32,libc::MSG_DONTWAIT)};
        *outcome=if n<0{Err(std::io::Error::last_os_error().raw_os_error().unwrap_or(libc::EIO))}
            else{Ok(n as usize)};
        return (0,0)
    }
    let (mut done, mut bytes, mut dropped) = (0usize, 0usize, 0usize);
    let mut retries=0;
    while done < q.len() {
        let requested=q.len()-done;
        let began=Instant::now();
        // SAFETY: every descriptor in this slice is initialized and points
        // to live address, iovec, optional ancillary data and packet storage.
        // sendmmsg is synchronous; it cannot retain these pointers.
        let r = unsafe {
            libc::sendmmsg(sock.as_raw_fd(), msgs.as_mut_ptr().add(done).cast(),
                requested as u32, 0)
        };
        let error=(r<0).then(std::io::Error::last_os_error);
        let ns=began.elapsed().as_nanos() as u64;
        INLINE_METER.with(|m|{
            let mut v=m.get();v.calls+=1;v.ns+=ns;
            v.requested+=requested as u64;v.accepted+=r.max(0) as u64;m.set(v);
        });
        if r <= 0 {
            if let Some(err)=error {
                port_queue::attempt(q[done].as_ref().socket_index(),requested,
                    Err(err.raw_os_error().unwrap_or(libc::EIO)));
                if err.kind()==ErrorKind::Interrupted&&retries<4{retries+=1;continue;}
                // sendmmsg with zero progress cannot have sent the
                // failing message. On a layout-specific rejection, retry
                // only that message with its ordinary 1,400-byte layout.
                if (err.kind()==ErrorKind::WouldBlock || err.raw_os_error()==Some(libc::ENOBUFS))&&retries<4{
                    retries+=1;std::thread::yield_now();continue
                }
                let row=q[done].as_ref();
                if unsupported_gso(err.raw_os_error().unwrap_or(0),row.segment_count()){
                    let result=retry_plain(row,sources,|data|{
                        let one=Out::new(row.socket_index(),row.addr,PacketBuf::Own(data.to_vec()),1);
                        let (lost,n)=send_chunk_with_in(sock,std::slice::from_ref(&one),
                            &mut ScatterScratch::default(),false,None,None);
                        debug_assert!(lost!=0||n==data.len());
                        lost==0
                    });
                    // This descriptor has now been resolved once. Never
                    // fall through and charge its already accepted prefix.
                    debug_assert_eq!(result.accepted+result.drops,row.segment_count());
                    WIDENED.with(|v|v.set(v.get().saturating_add(result.extra)));
                    bytes+=result.bytes;dropped+=result.drops;
                    done+=1;retries=0;continue
                }
            }else{
                port_queue::attempt(q[done].as_ref().socket_index(),requested,Ok(0));
                if retries<4{retries+=1;std::thread::yield_now();continue}
            }
            if boundaries!=0&&q[done].as_ref().receipt.is_none(){
                // Preserve the old per-batch failure scope. A failed
                // message drops only the remainder of its ORIGINAL
                // batch. Later original batches still get an attempt.
                let end=done+(boundaries>>done).trailing_zeros() as usize+1;
                debug_assert!(end<=q.len());
                dropped+=q[done..end].iter().map(|o|o.as_ref().segment_count()).sum::<usize>();
                done=end;continue;
            }
            // One tracked client cannot discard a healthy suffix.
            // Independent auxiliary batches belong to a single flight.
            let row=q[done].as_ref();
            if let Some(receipt)=&row.receipt{
                if matches!(receipt,Receipt::Group(f,_) if f.aux>0){break}
                if matches!(receipt,Receipt::Single(..)){MISSED.fetch_add(1,Ordering::Relaxed);}
                dropped+=row.segment_count();done+=1;retries=0;continue
            }
            break;
        }
        if (r as usize)<requested{
            port_queue::attempt(q[done].as_ref().socket_index(),requested,Ok(r as usize));
        }
        retries=0;
        for i in done..done + r as usize {
            q[i].as_ref().accepted();
            bytes += unsafe { msgs[i].assume_init_ref() }.msg_len as usize;
        }
        done += r as usize;
    }
    (dropped+q[done..].iter().map(|o| o.as_ref().segment_count()).sum::<usize>(), bytes)
}

#[cfg(all(test, target_os = "linux"))]
mod send_batch_tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn offload_rejection_commits_exact_plain_prefix(){
        let addr=test_send_address("127.0.0.1:7000".parse().unwrap());
        let rows=Arc::new(vec![[17u8;13];300]);
        let mut tail=[0u8;21];tail[0]=19;tail[2]=tide::proto::S_TICK_END;
        let runs=[0..300];
        for code in [libc::EINVAL,libc::EMSGSIZE,libc::EOPNOTSUPP,libc::ENOPROTOOPT]{
            assert!(unsupported_gso(code,3));assert!(!unsupported_gso(code,1));
            for scatter in [false,true]{for cut in 0..=3{
                let s=delivery_tests::session();
                let layout=scatter::Layout::new_optimized(300,&runs,&tail).unwrap();
                let plan=scatter::Plan::from_layout((42,1,99,1),layout);
                let owned=scatter::OwnedPlan::new(plan,&rows,&runs,&tail);
                let buf=if scatter{PacketBuf::Scatter(Box::new(owned))}
                    else{PacketBuf::OwnStride{bytes:owned.materialize(),stride:layout.stride()}};
                let r=flight(&s,99,0,3,SequenceIndex::default());
                let row=Out::new(0,addr,buf,3).tracked(r.offset(0));
                let mut offset=0;
                let result=retry_plain(&row,None,|bytes|{
                    assert_eq!(parse_data(bytes).unwrap().seg as usize,offset);
                    if offset==cut{return false}
                    offset+=1;true
                });
                let bytes=[0,1400,2800,4021][cut];
                assert_eq!(result.accepted,cut);
                assert_eq!(result.bytes,bytes);
                assert_eq!(result.drops,3-cut);
                let offered=port_queue::offered_bytes(std::slice::from_ref(&row),result.drops,result.bytes,result.extra);
                assert_eq!(offered,4021);
                assert_eq!(offered-result.bytes,[4021,2621,1221,0][cut]);
                assert!(r.ready(cut));
                assert_eq!(s.snapshot.load(Ordering::Acquire),if cut==3{99}else{0});
            }}
        }
        assert!(!unsupported_gso(libc::EAGAIN,3));
    }

    #[test]
    #[ignore = "uses the process-wide socket table, run in a separate test invocation"]
    fn oversized_inline_loopback(){
        SOCKETS.set(vec![UdpSocket::bind("127.0.0.1:0").unwrap()]).unwrap();
        let stats=NetStats::default();
        let mut clients=Vec::new();
        let mut total=0;
        // Cross the per-socket byte ceiling. Some snapshots fit in a
        // single 46-segment descriptor while the others require two.
        for i in 0..40u8{
            let socket=UdpSocket::bind("127.0.0.1:0").unwrap();
            socket.set_read_timeout(Some(Duration::from_secs(1))).unwrap();
            let mut s=delivery_tests::session();
            let session=Arc::get_mut(&mut s).unwrap();
            session.addr=socket.local_addr().unwrap();
            #[cfg(feature="udp-native-address")]
            {session.native_addr=NativeAddress::new(session.addr);}
            let segments=41+i as usize%16;
            let mut snapshot=vec![i;segments*DGRAM_MAX-19];
            for (j,packet) in snapshot.chunks_mut(DGRAM_MAX).enumerate(){packet[0]=j as u8;}
            let mut storage=Lease::default();
            assert!(storage.grow(snapshot.capacity()+512));
            total+=Prepared{snapshot,segments,aux:Vec::new(),sequences:SequenceIndex::default()}
                .send(&s,33,false,&stats,storage);
            clients.push((s,socket,segments,i));
        }
        flush_current_worker(&stats);
        let meter=take_inline_meter();
        let mut received=0;
        let mut packet=[0;DGRAM_MAX];
        for (s,socket,segments,id) in clients{
            assert_eq!(s.snapshot.load(Ordering::Acquire),33);
            for j in 0..segments{
                let n=socket.recv(&mut packet).unwrap();
                assert_eq!(n,if j+1==segments{DGRAM_MAX-19}else{DGRAM_MAX});
                assert_eq!(packet[0],j as u8);
                assert!(packet[1..n].iter().all(|&x|x==id));
                received+=n as u64;
            }
            socket.set_nonblocking(true).unwrap();
            assert_eq!(socket.recv(&mut packet).unwrap_err().kind(),std::io::ErrorKind::WouldBlock);
        }
        assert_eq!(total,received);
        assert_eq!(meter.sizes,[0,18,22]);
        assert_eq!(meter.deferred,if tuning().ready_group==0{0}else{
            (0..40).filter(|i|41+i%16>tuning().reliable_gso).count() as u64
        });
        eprintln!("loopback bytes={received} sendmmsg={} descriptors={} deferred={}",
            meter.calls,meter.accepted,meter.deferred);
    }

    #[test]
    fn ready_groups_mix_clients_only_after_their_own_accepted_prefix(){
        let addr=test_send_address("127.0.0.1:7000".parse().unwrap());
        for limit in [40,46]{
            for failure in [None,Some(0),Some(1),Some(2)]{
                let sessions:Vec<_>=(0..4).map(|_|delivery_tests::session()).collect();
                let mut pending=Continuations::default();
                let mut queue=Vec::new();
                for (i,s) in sessions.iter().enumerate(){
                    let total=2*limit+1+i;
                    let mut t=Train{addr,bytes:Arc::new(vec![i as u8;total*DGRAM_MAX-17]),
                        receipt:flight(s,12,0,total,SequenceIndex::default()),next:0};
                    queue.push(t.take(0,limit));
                    pending.trains.push(t);
                }
                let mut lost=0;
                for pass in 0..3{
                    let mut calls=0;
                    let (drops,_)=walk_inline(&queue,|q|{
                        calls+=1;
                        let mut rejected=0;
                        for out in q{
                            let i=out.buf.bytes()[0] as usize;
                            let Some(Receipt::Group(f,start))=&out.receipt else{panic!()};
                            assert_eq!(*start,pass*limit);
                            assert!(Arc::ptr_eq(&f.session,&sessions[i]));
                            assert_eq!(out.segment_count(),if pass<2{limit}else{i+1});
                            if i==1&&failure==Some(pass){
                                // A partial plain fallback must block all later groups.
                                out.receipt.as_ref().unwrap().accept(0,1);
                                rejected+=out.segment_count()-1;
                            }else{
                                assert!(i!=1||failure.is_none_or(|fail|pass<fail));
                                out.accepted();
                            }
                        }
                        (rejected,0)
                    });
                    lost+=drops;
                    assert_eq!(calls,if failure.is_some_and(|i|i<pass){2}else{1});
                    queue.clear();
                    pending.round(0,limit,|out|queue.push(out));
                }
                assert!(pending.trains.is_empty()&&queue.is_empty());
                assert_eq!(lost,failure.map_or(0,|f|(2-f)*limit+1));
                for (i,s) in sessions.iter().enumerate(){
                    assert_eq!(s.snapshot.load(Ordering::Acquire),if i==1&&failure.is_some(){0}else{12});
                }
            }
        }
    }

    #[test]
    fn flight_failure_is_local_at_every_descriptor_boundary(){
        let addr=test_send_address("127.0.0.1:7000".parse().unwrap());
        for rows in [4201usize,20000]{
            let total=Size::new().finish(rows,21);
            let parts=total.div_ceil(MAX_SEGS);
            for budget in [0,262144]{for start in 0..BATCH{for fail in 0..parts{
                let bad=delivery_tests::session();
                let receipt=flight(&bad,55,0,total,SequenceIndex::default());
                let mut queue=Vec::new();
                let mut seen=vec![0u8;start+63];
                let mut accepted=Vec::new();
                let mut lost=0;
                let mut used=0;
                let mut flush=|q:&mut Vec<Out>|{
                    let (d,_)=walk_inline(q,|batch|{
                        let mut dropped=0;
                        for row in batch{
                            if let Some(Receipt::Group(_,pos))=&row.receipt{
                                assert_eq!(batch.iter().filter(|r|matches!(r.receipt,Some(Receipt::Group(..)))).count(),1);
                                if *pos==fail*MAX_SEGS{dropped+=row.segment_count();continue}
                                accepted.push(*pos);
                                row.accepted();
                            }else{seen[row.buf.bytes()[0] as usize]+=1;}
                        }
                        (dropped,0)
                    });
                    lost+=d;q.clear();
                };
                for i in 0..start+parts+63{
                    let row=if (start..start+parts).contains(&i){
                        let pos=(i-start)*MAX_SEGS;
                        let n=(total-pos).min(MAX_SEGS);
                        Out::new(0,addr,PacketBuf::Own(vec![0;n*DGRAM_MAX]),n).tracked(receipt.offset(pos))
                    }else{
                        let id=if i<start{i}else{i-parts};
                        Out::new(0,addr,PacketBuf::Own(vec![id as u8;42]),1)
                    };
                    if queue.len()==BATCH||batch_would_exceed(queue.len(),used,row.batch_bytes(),budget){
                        flush(&mut queue);used=0;
                    }
                    used+=row.batch_bytes();queue.push(row);
                }
                flush(&mut queue);drop(flush);
                assert!(seen.iter().all(|&n|n==1));
                assert_eq!(accepted,(0..fail).map(|i|i*MAX_SEGS).collect::<Vec<_>>());
                assert_eq!(lost,total-fail*MAX_SEGS);
                assert_eq!(bad.snapshot.load(Ordering::Acquire),0);
            }}}
        }
    }

    fn loopback_batch(tx: UdpSocket, rx: UdpSocket) {
        rx.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let addr = rx.local_addr().unwrap();
        let q: Vec<_> = (0..BATCH + 3).map(|i| Out::new(0,test_send_address(addr),PacketBuf::Own(vec![i as u8; 8 + i]),1)).collect();
        assert_eq!(send_batch(&tx, &[]), (0, 0));
        let expected_bytes = q.iter().map(|o| o.buf.bytes().len()).sum();
        for mode in 0..3{
            if mode!=0{
                for chunk in q.chunks(BATCH){
                    let kinds=BatchKinds::count(chunk);
                    assert_eq!(kinds,BatchKinds::default());
                    let actual=if mode==1{
                        send_chunk_with(&tx,chunk,&mut ScatterScratch::default(),true,Some(kinds))
                    }else{send_contiguous_chunk(&tx,chunk,true)};
                    assert_eq!(actual,(0,chunk.iter().map(|o|o.buf.bytes().len()).sum()));
                }
            }else{assert_eq!(send_batch(&tx,&q),(0,expected_bytes));}
            let mut buf=[0;128];
            for o in &q{
                let (n,source)=rx.recv_from(&mut buf).unwrap();
                assert_eq!(source,tx.local_addr().unwrap());assert_eq!(&buf[..n],o.buf.bytes());
            }
        }
    }

    #[test]
    fn fused_scatter_preparation_matches_reference_mixed_loopback(){
        let socket=UdpSocket::bind("127.0.0.1:0").unwrap();
        let receiver=UdpSocket::bind("127.0.0.1:0").unwrap();
        receiver.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let addr=test_send_address(receiver.local_addr().unwrap());
        let rows=Arc::new((0..20).map(|i|[i as u8;13]).collect::<Vec<_>>());
        let runs=[0..2,4..6,7..8];let tail=[1,0,tide::proto::S_TICK_END];
        let count=5;
        let layout=scatter::Layout::test_single(count,&tail);
        let mut sources=scatter::InlineSources::default();
        let mut cache=scatter::SharedStateCache::default();
        let mut bank=TxDescriptors::new(true);
        let mut scratch=ScatterScratch::default();
        for width in [1usize,12,31,3,16]{
            let mut q=Vec::new();let mut expected=Vec::new();
            for i in 0..width{
                let h=(i as u32+1,2,width as u32,4);
                if i%5==0{
                    q.push(Out::new(0,addr,PacketBuf::Own(vec![i as u8;7]),1));
                    expected.push(vec![i as u8;7]);continue;
                }
                expected.push(Packer::new(Vec::new(),h).finish_tick_mode(&rows,&runs,h.2,count,&tail,false,false,false).0);
                let mut plan=Box::<scatter::CompactPlan>::default();
                if i%3==0{
                    let body=scatter::shared_state::test_body(&rows,&runs,h.2,count,i%2==0);
                    let body=sources.bodies.test_adopt(body);
                    plan.fill_shared_source(h,layout,body,&tail);
                }else{plan.fill_in(h,layout,&rows,&runs,&tail,Some(&mut sources));}
                q.push(Out::new(0,addr,PacketBuf::ScatterCompact(plan),1));
            }
            let kinds=BatchKinds::count_mode(&q,true);
            assert!(kinds.iov_bound<=kinds.scatter*scatter::MAX_IOVS);
            if kinds.scatter!=0{assert!(kinds.iov_bound<kinds.scatter*scatter::MAX_IOVS);}
            for fused in [false,true]{
                scratch.clear();
                assert_eq!(send_chunk_storage_in::<true,_,true>(&socket,&q,&mut scratch,true,
                    Some(kinds),0,&mut bank,true,Some(&sources),fused),
                    (0,expected.iter().map(Vec::len).sum()));
                if fused{assert!(scratch.fragments.len()<=kinds.iov_bound);}
                let mut buf=[0u8;DGRAM_MAX];
                for want in &expected{
                    let (n,source)=receiver.recv_from(&mut buf).unwrap();
                    assert_eq!(source,socket.local_addr().unwrap());
                    assert_eq!(&buf[..n],want.as_slice());
                }
                scratch.clear();
            }
            drop(q);cache.release_inline_bodies(&mut sources.bodies);sources.clear();
        }
        assert_eq!(Arc::strong_count(&rows),1);
    }

    #[test]
    fn inline_body_bank_sends_shared_and_plain_packets_without_gso(){
        let socket=UdpSocket::bind("127.0.0.1:0").unwrap();
        let receiver=UdpSocket::bind("127.0.0.1:0").unwrap();
        receiver.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let addr=test_send_address(receiver.local_addr().unwrap());
        let rows=vec![[17u8;13];4];let runs=[0..4];let tail=[1,0,tide::proto::S_TICK_END];
        let layout=scatter::Layout::test_single(4,&tail);
        let mut cache=scatter::SharedStateCache::default();
        let mut sources=scatter::InlineSources::default();
        let mut q=Vec::new();let mut expected=Vec::new();
        for i in 0..12u32{
            let h=(i+1,i+2,42,i+3);
            let body=scatter::shared_state::test_body(&rows,&runs,h.2,4,i%2==0);
            let body=if i%2==0{
                // A real immutable body is held in the local directory.
                sources.bodies.test_adopt(body)
            }else{scatter::shared_state::BodyRef::Owned(body)};
            let mut plan=Box::<scatter::CompactPlan>::default();
            plan.fill_shared_source(h,layout,body,&tail);
            expected.push(Packer::new(Vec::new(),h).finish_tick_mode(&rows,&runs,h.2,4,&tail,false,false,false).0);
            q.push(Out::new(0,addr,PacketBuf::ScatterCompact(plan),1));
        }
        q.insert(3,Out::new(0,addr,PacketBuf::Own(vec![42;7]),1));
        expected.insert(3,vec![42;7]);
        assert_eq!(send_batch_in(&socket,&q,Some(&sources)),(0,expected.iter().map(Vec::len).sum()));
        let mut buf=[0u8;DGRAM_MAX];
        for want in expected{
            let (n,source)=receiver.recv_from(&mut buf).unwrap();
            assert_eq!(source,socket.local_addr().unwrap());
            assert_eq!(&buf[..n],&want);
        }
        drop(q);cache.release_inline_bodies(&mut sources.bodies);
        assert!(sources.bodies.is_empty());sources.clear();
    }

    #[test]
    fn inline_source_bank_sends_mixed_local_and_owned_packets(){
        let socket=UdpSocket::bind("127.0.0.1:0").unwrap();
        let receiver=UdpSocket::bind("127.0.0.1:0").unwrap();
        receiver.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let addr=test_send_address(receiver.local_addr().unwrap());
        let rows=Arc::new(vec![[17u8;13];4]);
        let other=Arc::new(vec![[19u8;13];4]);
        let tail=[1,0,tide::proto::S_TICK_END];
        let runs=[0..4];
        let layout=scatter::Layout::test_single(4,&tail);
        assert_eq!(layout.segs,1);
        let mut sources=scatter::InlineSources::default();
        let mut q=Vec::new();let mut expected=Vec::new();
        for i in 0..16u32{
            let owner=if i%3==0{&other}else{&rows};
            let hdr=(i+1,i+2,42,i+3);
            let mut plan=Box::<scatter::CompactPlan>::default();
            plan.fill_in(hdr,layout,owner,&runs,&tail,Some(&mut sources));
            expected.push(Packer::new(Vec::new(),hdr).finish_tick_mode(owner,&runs,hdr.2,4,&tail,false,false,false).0);
            q.push(Out::new(0,addr,PacketBuf::ScatterCompact(plan),1));
        }
        q.insert(5,Out::new(0,addr,PacketBuf::Own(vec![71;9]),1));
        expected.insert(5,vec![71;9]);
        assert_eq!(send_batch_in(&socket,&q,Some(&sources)),(0,expected.iter().map(Vec::len).sum()));
        let mut bytes=[0u8;DGRAM_MAX];
        for want in expected{
            let (n,source)=receiver.recv_from(&mut bytes).unwrap();
            assert_eq!(source,socket.local_addr().unwrap());
            assert_eq!(&bytes[..n],&want);
        }
        drop(q);sources.clear();
        assert_eq!(Arc::strong_count(&rows),1);
        assert_eq!(Arc::strong_count(&other),1);
    }

    #[test]
    fn packet_metadata_preserves_socket_and_segment_values(){
        let addr=test_send_address("127.0.0.1:12345".parse().unwrap());
        for sock in [0usize,1,255,256,32768,u16::MAX as usize]{
            for segs in [0usize,1,2,MAX_SEGS,64,255]{
                let out=Out::new(sock,addr,PacketBuf::Own(vec![7]),segs);
                assert_eq!(out.socket_index(),sock);
                assert_eq!(out.segment_count(),segs);
                assert_eq!(out.buf.bytes(),&[7]);
            }
        }
        #[cfg(feature="udp-compact-out")]
        {
            assert_eq!(std::mem::size_of::<OutSocket>(),2);
            assert_eq!(std::mem::size_of::<OutSegments>(),1);
            assert!(std::panic::catch_unwind(||Out::new(65536,addr,PacketBuf::Own(Vec::new()),1)).is_err());
            assert!(std::panic::catch_unwind(||Out::new(0,addr,PacketBuf::Own(Vec::new()),256)).is_err());
            #[allow(dead_code)]
            struct ReferenceOut{receipt:Option<Receipt>,sock:usize,addr:SendAddress,buf:PacketBuf,segs:usize}
            assert!(std::mem::size_of::<Out>()<=std::mem::size_of::<ReferenceOut>());
        }
        #[cfg(not(feature="udp-compact-out"))]
        {
            assert_eq!(std::mem::size_of::<OutSocket>(),std::mem::size_of::<usize>());
            assert_eq!(std::mem::size_of::<OutSegments>(),std::mem::size_of::<usize>());
        }
    }

    #[test]
    fn persistent_descriptors_rearm_live_prefix_after_gso_and_width_changes(){
        let tx=UdpSocket::bind("127.0.0.1:0").unwrap();
        let receivers=[UdpSocket::bind("127.0.0.1:0").unwrap(),UdpSocket::bind("127.0.0.1:0").unwrap()];
        for rx in &receivers{rx.set_read_timeout(Some(Duration::from_secs(2))).unwrap();}
        let addr=receivers[0].local_addr().unwrap();
        let probe=[Out::new(0,test_send_address(addr),PacketBuf::Own(vec![17;DGRAM_MAX+7]),2)];
        let gso=send_chunk_stack::<false,_>(&tx,&probe,&mut ScatterScratch::default(),false,None,0).0==0;
        let mut recv=[0u8;DGRAM_MAX];
        if gso{
            assert_eq!(receivers[0].recv_from(&mut recv).unwrap().0,DGRAM_MAX);
            assert_eq!(receivers[0].recv_from(&mut recv).unwrap().0,7);
        }
        for template in [false,true]{
            let mut bank=TxDescriptors::new(true);
            let mut scratch=ScatterScratch::default();
            for round in 0..24usize{
                let n=[1,7,33,64,3,63][round%6];
                let shared=round%2==0;
                // Simulate stale output/optional input fields, without
                // changing any constant ancillary template bytes.
                for slot in &mut bank.msgs{
                    let row=unsafe{slot.assume_init_mut()};
                    row.msg_len=u32::MAX;
                    row.msg_hdr.msg_flags=i32::MAX;
                    row.msg_hdr.msg_control=std::ptr::null_mut();
                    row.msg_hdr.msg_controllen=999;
                    row.msg_hdr.msg_iovlen=999;
                    row.msg_hdr.msg_namelen=0;
                }
                let q:Vec<_>=(0..n).map(|i|{
                    let addr=receivers[(i+round)%2].local_addr().unwrap();
                    let len=if gso&&(i+round)%3==0{DGRAM_MAX+11}else{8+i};
                    Out::new(0,test_send_address(addr),PacketBuf::Own(vec![(round+i) as u8;len]),len.div_ceil(DGRAM_MAX))
                }).collect();
                let expected=q.iter().map(|o|o.buf.bytes().len()).sum::<usize>();
                for reuse in [false,true]{
                    let result=if reuse{
                        if round%2==0{
                            send_chunk_storage::<false,_,true>(&tx,&q,&mut scratch,shared,None,0,&mut bank,template)
                        }else{
                            send_chunk_storage::<true,_,true>(&tx,&q,&mut scratch,shared,Some(BatchKinds::default()),0,&mut bank,template)
                        }
                    }else{
                        send_chunk_stack::<false,_>(&tx,&q,&mut scratch,shared,None,0)
                    };
                    assert_eq!(result,(0,expected));
                    for (i,out) in q.iter().enumerate(){
                        for bytes in out.buf.bytes().chunks(DGRAM_MAX){
                            let (n,source)=receivers[(i+round)%2].recv_from(&mut recv).unwrap();
                            assert_eq!(source,tx.local_addr().unwrap());
                            assert_eq!(&recv[..n],bytes);
                        }
                    }
                }
                for (i,out) in q.iter().enumerate(){
                    let row=unsafe{bank.msgs[i].assume_init_ref()};
                    assert_eq!(row.msg_len as usize,out.buf.bytes().len());
                    if out.segment_count()==1{
                        assert!(row.msg_hdr.msg_control.is_null());
                        assert_eq!(row.msg_hdr.msg_controllen,0);
                    }else{
                        assert!(!row.msg_hdr.msg_control.is_null());
                    }
                }
                if n<BATCH{assert_eq!(unsafe{bank.msgs[n].assume_init_ref()}.msg_len,u32::MAX);}
            }
            if template&&gso{assert!(bank.shared_ready&&bank.control_ready!=0);}
            if !template{assert!(!bank.shared_ready&&bank.control_ready==0);}
        }
    }

    #[test]
    fn byte_limited_batches_keep_fifo_and_indivisible_messages(){
        assert!(!batch_would_exceed(0,0,1000,100));
        assert!(!batch_would_exceed(1,70,30,100));
        assert!(batch_would_exceed(1,70,31,100));
        assert!(batch_would_exceed(1,usize::MAX,1,100));
        assert!(!batch_would_exceed(1,usize::MAX,1,0));
        let sizes=[25usize,75,1,101,30,60,11,100,100];
        let mut groups=Vec::new();let mut group=Vec::new();let mut bytes=0;
        for size in sizes{
            if batch_would_exceed(group.len(),bytes,size,100){groups.push(std::mem::take(&mut group));bytes=0;}
            group.push(size);bytes+=size;
            if group.len()==2||bytes>=100{groups.push(std::mem::take(&mut group));bytes=0;}
        }
        if !group.is_empty(){groups.push(group);}
        assert_eq!(groups.iter().flatten().copied().collect::<Vec<_>>(),sizes);
        assert!(groups.iter().all(|g|g.len()<=2&&(g.len()==1||g.iter().sum::<usize>()<=100)));
        assert_eq!(groups,vec![vec![25,75],vec![1],vec![101],vec![30,60],vec![11],vec![100],vec![100]]);
    }

    #[test]
    fn grouped_failure_boundary_above_bit_31_is_not_truncated(){
        let tx=UdpSocket::bind("127.0.0.1:0").unwrap();
        let rx=UdpSocket::bind("127.0.0.1:0").unwrap();
        rx.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let addr=rx.local_addr().unwrap();
        let q:Vec<_>=(0..64).map(|i|Out::new(0,test_send_address(addr),
            PacketBuf::Own(vec![i as u8;if i==32{65536}else{8}]),1)).collect();
        let mut bank=TxDescriptors::new(true);
        assert_eq!(send_chunk_storage::<false,_,true>(&tx,&q,&mut ScatterScratch::default(),
            false,None,(1u64<<39)|(1u64<<63),&mut bank,true),(8,56*8));
        let mut buf=[0u8;16];
        for i in (0..32).chain(40..64){let (n,_)=rx.recv_from(&mut buf).unwrap();assert_eq!(&buf[..n],&[i as u8;8]);}
    }

    #[test]
    fn persistent_group_failure_scope_keeps_later_batch(){
        let tx=UdpSocket::bind("127.0.0.1:0").unwrap();
        let rx=UdpSocket::bind("127.0.0.1:0").unwrap();
        rx.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let addr=rx.local_addr().unwrap();
        let q:Vec<_>=[8usize,65536,8,8,8].into_iter().enumerate().map(|(i,len)|Out::new(0,test_send_address(addr),PacketBuf::Own(vec![i as u8;len]),1)).collect();
        let refs:Vec<_>=q.iter().collect();
        let mut bank=TxDescriptors::new(true);
        for template in [false,true]{
            assert_eq!(send_chunk_storage::<false,_,true>(&tx,&refs,&mut ScatterScratch::default(),
                true,None,(1<<2)|(1<<4),&mut bank,template),(2,24));
            let mut buf=[0u8;32];
            for tag in [0u8,3,4]{
                let (n,_)=rx.recv_from(&mut buf).unwrap();
                assert_eq!(&buf[..n],&[tag;8]);
            }
        }
    }

    #[test]
    fn grouped_contiguous_send_preserves_fifo_and_original_failure_scope(){
        let tx=UdpSocket::bind("127.0.0.1:0").unwrap();
        let rx=UdpSocket::bind("127.0.0.1:0").unwrap();
        rx.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let addr=rx.local_addr().unwrap();
        let make=|tag:u8,len:usize,sock:usize|Out::new(sock,test_send_address(addr),PacketBuf::Own(vec![tag;len]),1);
        // Datagram > maximum UDP payload fails. The rest of that
        // original batch is dropped, but the next batch is attempted.
        let owners=[Some(vec![make(1,8,0),make(2,65536,0),make(3,8,0)]),
            Some(vec![make(4,8,0),make(5,8,0)]),None,None];
        assert_eq!(contiguous_group_end(&owners,0,2),2);
        assert_eq!(send_contiguous_group(&tx,&owners[..2],false),(2,24));
        let mut buf=[0u8;32];
        for tag in [1u8,4,5]{
            let (n,source)=rx.recv_from(&mut buf).unwrap();
            assert_eq!(source,tx.local_addr().unwrap());
            assert_eq!(&buf[..n],&[tag;8]);
        }
        // Compare successful groups against independent original sends.
        let owners=[Some(vec![make(6,8,0),make(7,8,0)]),
            Some(vec![make(8,8,0)]),Some(vec![make(9,8,1)]),None];
        assert_eq!(contiguous_group_end(&owners,0,3),2);
        assert_eq!(contiguous_group_end(&owners,2,3),3);
        assert_eq!(send_contiguous_group(&tx,&owners[..2],true),(0,24));
        for tag in [6u8,7,8]{
            let (n,_)=rx.recv_from(&mut buf).unwrap();
            assert_eq!(&buf[..n],&[tag;8]);
        }
        let owners=[Some((0..BATCH).map(|_|make(1,8,0)).collect()),
            Some(vec![make(2,8,0)]),None,None];
        assert_eq!(contiguous_group_end(&owners,0,2),1);
    }

    #[test]
    fn mixed_gso_strides_share_only_matching_controls() {
        let tx = UdpSocket::bind("127.0.0.1:0").unwrap();
        let rx = UdpSocket::bind("127.0.0.1:0").unwrap();
        rx.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let addr = test_send_address(rx.local_addr().unwrap());
        let mut bank = TxDescriptors::new(true);
        let mut scratch = ScatterScratch::default();
        let mut packet = [0; DGRAM_MAX];
        // Reuse all descriptor slots with a different shared stride every turn.
        for (a, b) in [(1400,1395), (1395,1400), (1390,1395)] {
            let q: Vec<_> = [a, b, 0, a, b].into_iter().enumerate().map(|(i,stride)| {
                let bytes = vec![i as u8 + 1; stride * 2 + 17];
                if stride == 0 {
                    Out::new(0,addr,PacketBuf::Own(bytes),1)
                } else {
                    Out::new(0,addr,PacketBuf::OwnStride{bytes,stride},3)
                }
            }).collect();
            let mut outcome = Ok(0);
            submit_descriptors::<false,_,true>(&tx,&q,&mut scratch,true,None,0,
                &mut bank,true,None,false,Some(&mut outcome));
            // SAFETY: bank initialization and submission initialized these rows.
            let control = |i:usize| unsafe { bank.msgs[i].assume_init_ref() }.msg_hdr.msg_control;
            assert_eq!(control(0),control(3));
            assert_ne!(control(0),control(1));
            assert_ne!(control(0),control(4));
            assert!(control(2).is_null());
            if let Err(code) = outcome {
                assert!(unsupported_gso(code,3));
                continue;
            }
            assert_eq!(outcome, Ok(q.len()));
            for row in &q {
                for expected in row.buf.bytes().chunks(row.gso_stride()) {
                    let n = rx.recv(&mut packet).unwrap();
                    assert_eq!(&packet[..n], expected);
                }
            }
        }
    }

    #[test]
    fn shared_gso_control_matches_independent_control_on_loopback(){
        // Some CI kernels do not support UDP_SEGMENT. Probe the
        // reference first; if it succeeds, require byte-for-byte parity.
        fn attempt(shared:bool,contiguous:bool)->Option<Vec<Vec<u8>>>{
            let tx=UdpSocket::bind("127.0.0.1:0").unwrap();
            let rx=UdpSocket::bind("127.0.0.1:0").unwrap();
            rx.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            let addr=rx.local_addr().unwrap();
            let payloads=[vec![11;DGRAM_MAX+33],vec![22;17],vec![33;2*DGRAM_MAX+9],vec![44;DGRAM_MAX]];
            let q:Vec<_>=payloads.into_iter().map(|bytes|{
                let segs=bytes.len().div_ceil(DGRAM_MAX);
                Out::new(0,test_send_address(addr),PacketBuf::Own(bytes),segs)
            }).collect();
            let (drops,bytes)=if contiguous{
                send_contiguous_chunk(&tx,&q,shared)
            }else{send_chunk_with(&tx,&q,&mut ScatterScratch::default(),shared,shared.then(||BatchKinds::count(&q)))};

            if drops!=0{return None;}
            assert_eq!(bytes,q.iter().map(|o|o.buf.bytes().len()).sum::<usize>());
            let expected:Vec<_>=q.iter().flat_map(|o|o.buf.bytes().chunks(DGRAM_MAX)).map(|b|b.to_vec()).collect();
            let mut result=Vec::new();let mut buf=[0;DGRAM_MAX];
            for e in &expected{
                let (n,source)=rx.recv_from(&mut buf).unwrap();
                assert_eq!(source,tx.local_addr().unwrap());assert_eq!(&buf[..n],e.as_slice());
                result.push(buf[..n].to_vec());
            }
            Some(result)
        }
        if let Some(reference)=attempt(false,false){
            for (shared,contiguous) in [(true,false),(false,true),(true,true)]{
                assert_eq!(attempt(shared,contiguous),Some(reference.clone()));
            }
        }
    }

    #[cfg(feature="udp-native-address")]
    #[test]
    fn native_destination_encodes_all_fields_and_is_owned(){
        use std::net::{Ipv4Addr,Ipv6Addr,SocketAddrV4,SocketAddrV6};
        for addr in [
            SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::new(192,0,2,17),0x1234)),
            SocketAddr::V6(SocketAddrV6::new(Ipv6Addr::LOCALHOST,0xabcd,0x10203040,29)),
            SocketAddr::V6(SocketAddrV6::new("::ffff:192.0.2.17".parse().unwrap(),65535,3,7)),
        ]{
            let native=NativeAddress::new(addr);
            let copy=native;
            let (ptr,len)=copy.raw();
            match addr{
                SocketAddr::V4(v)=>{
                    assert_eq!(len as usize,std::mem::size_of::<libc::sockaddr_in>());
                    let a=unsafe{&*ptr.cast::<libc::sockaddr_in>()};
                    assert_eq!(a.sin_family,libc::AF_INET as libc::sa_family_t);
                    assert_eq!(u16::from_be(a.sin_port),v.port());
                    assert_eq!(a.sin_addr.s_addr.to_ne_bytes(),v.ip().octets());
                    assert_eq!(a.sin_zero,[0;8]);
                }
                SocketAddr::V6(v)=>{
                    assert_eq!(len as usize,std::mem::size_of::<libc::sockaddr_in6>());
                    let a=unsafe{&*ptr.cast::<libc::sockaddr_in6>()};
                    assert_eq!(a.sin6_family,libc::AF_INET6 as libc::sa_family_t);
                    assert_eq!(u16::from_be(a.sin6_port),v.port());
                    assert_eq!(u32::from_be(a.sin6_flowinfo),v.flowinfo());
                    assert_eq!(a.sin6_scope_id,v.scope_id());
                    assert_eq!(a.sin6_addr.s6_addr,v.ip().octets());
                }
            }
        }
    }

    #[test]
    fn stack_batch_ipv4_and_chunk_boundary() {
        loopback_batch(UdpSocket::bind("127.0.0.1:0").unwrap(),
            UdpSocket::bind("127.0.0.1:0").unwrap());
    }

    #[test]
    fn stack_batch_ipv6_when_available() {
        // IPv6 can be disabled in a developer's Linux network namespace.
        if let (Ok(tx), Ok(rx)) = (UdpSocket::bind("[::1]:0"), UdpSocket::bind("[::1]:0")) {
            loopback_batch(tx, rx);
        }
    }
}

#[cfg(not(target_os = "linux"))]
fn send_batch(sock: &UdpSocket, q: &[Out]) -> (usize, usize) {
    let (mut dropped, mut bytes) = (0, 0);
    for o in q {
        if o.receipt.as_ref().is_some_and(|r|!r.ready(0)){dropped+=o.segment_count();continue}
        let mut all=true;
        for (pos,d) in o.buf.bytes().chunks(DGRAM_MAX).enumerate(){
            let mut retry=0;
            loop{
                match sock.send_to(d,o.addr){
                    Ok(n) if n==d.len()=>{
                        bytes+=n;
                        if let Some(r@(Receipt::Group(..)|Receipt::Inline(_)))=&o.receipt{r.accept(pos,1);}
                        break
                    }
                    Err(e) if retry<4&&matches!(e.kind(),ErrorKind::WouldBlock|ErrorKind::Interrupted)=>{
                        retry+=1;std::thread::yield_now();
                    }
                    _=>{
                        if matches!(&o.receipt,Some(Receipt::Single(..))){accepted_packets(pos);}
                        all=false;dropped+=o.segment_count()-pos;break
                    }
                }
            }
            if !all{break}
        }
        if all&&matches!(&o.receipt,Some(Receipt::Single(..))){o.accepted();}
    }
    (dropped, bytes)
}

// Survey snapshots are already in wire order. Keep a partial span or
// bitmask across datagram boundaries instead of expanding it into runs.
struct SelectionCursor<'a> {
    items: std::slice::Iter<'a, crate::view::StateSelection>,
    current: crate::view::StateSelection,
}
impl<'a> SelectionCursor<'a> {
    #[inline]
    fn new(items: &'a [crate::view::StateSelection]) -> Self {
        Self { items: items.iter(), current: Default::default() }
    }

    // One capacity check for the whole STATE payload. The frame count
    // bounds every destination slice, even if a survey count is wrong.
    #[inline]
    fn append(&mut self, buf: &mut Vec<u8>, records: &[[u8; 13]], count: usize) {
        assert!(count <= STATE_RECORDS_PER_DGRAM);
        let bytes = count * 13;
        let start = buf.len();
        buf.reserve(bytes);
        let (mut dst, _) = buf.spare_capacity_mut()[..bytes].as_chunks_mut::<13>();
        while !dst.is_empty() {
            let item = &mut self.current;
            while item.base == item.end {
                *item = *self.items.next().expect("selection population count");
            }
            let (row, n) = if item.bits == 0 {
                let row = item.base;
                let n = (item.end - row).min(dst.len());
                item.base += n;
                (row, n)
            } else {
                let mut bits = item.bits;
                // When the word contains no eight consecutive rows, copy
                // selected records directly with fixed-width loads. Long
                // runs below still use a single bulk copy per span.
                let pairs = bits & (bits >> 1);
                let quads = pairs & (pairs >> 2);
                if quads & (quads >> 4) == 0 {
                    let rows = &records[item.base..item.end];
                    while bits != 0 && !dst.is_empty() {
                        dst[0].write_copy_of_slice(&rows[bits.trailing_zeros() as usize]);
                        dst = &mut dst[1..];
                        bits &= bits - 1;
                    }
                    item.bits = bits;
                    if bits == 0 { item.base = item.end; }
                    continue;
                }
                let first = bits.trailing_zeros();
                let row = item.base + first as usize;
                let n = ((bits >> first).trailing_ones() as usize).min(dst.len());
                assert!(row + n <= item.end, "mask outside selection");
                let stop = first + n as u32;
                item.bits = bits.checked_shr(stop).unwrap_or(0);
                item.base = if item.bits == 0 { item.end } else { row + n };
                (row, n)
            };
            let (span, rest) = dst.split_at_mut(n);
            span.as_flattened_mut().write_copy_of_slice(records[row..row+n].as_flattened());
            dst = rest;
        }
        // SAFETY: every row of the reserved prefix was initialized before
        // advancing dst. No reference into the buffer survives this call.
        unsafe { buf.set_len(start + bytes); }
    }
}

/// Packs one client's tick into DGRAM_MAX-byte segments of one buffer.
struct Packer {
    buf: Vec<u8>,
    start: usize, // where the current datagram begins
    nrel_at: usize,
    n: u16,
    segs: usize,
    header: [u8; DATA_HDR],
}

impl Packer {
    fn new(buf: Vec<u8>, hdr: (u32, u32, u32, u32)) -> Self {
        let (s,a,t,r) = hdr;
        let mut header = [0; DATA_HDR];
        header[0] = K_DATA;
        header[1..5].copy_from_slice(&s.to_le_bytes());
        header[5..9].copy_from_slice(&a.to_le_bytes());
        header[9..13].copy_from_slice(&t.to_le_bytes());
        header[13..17].copy_from_slice(&r.to_le_bytes());
        let mut p = Packer {
            buf,
            start: 0,
            nrel_at: 0,
            n: 0,
            segs: 0,
            header,
        };
        p.open();
        p
    }
    fn open(&mut self) {
        assert!(self.segs<255,"DATA segment index overflow");
        self.start = self.buf.len();
        self.header[17] = self.segs as u8;
        self.nrel_at = self.start + DATA_HDR - 2;
        self.buf.extend_from_slice(&self.header);
        self.n = 0;
        self.segs += 1;
    }
    fn room(&self) -> usize {
        DGRAM_MAX - (self.buf.len() - self.start)
    }
    fn has_content(&self) -> bool {
        self.buf.len() - self.start > DATA_HDR
    }
    /// Close the current datagram (pad it to full size) and start the next.
    fn next(&mut self) {
        set_nrel(&mut self.buf, self.nrel_at, self.n);
        self.buf.resize(self.start + DGRAM_MAX, 0);
        self.open();
    }
    fn rel(&mut self, seq: u32, body: &[u8]) {
        assert!(body.len()<=DGRAM_MAX-DATA_HDR-REL_HDR);
        if REL_HDR + body.len() > self.room() && self.has_content() {
            self.next();
        }
        put_rel(&mut self.buf, seq, body);
        self.n += 1;
    }
    /// Unreliable frames; STATE frames are split by record to fill each datagram.
    fn unrel(&mut self, frames: &[u8]) {
        const STATE_HDR: usize = 3 + 4 + 2;
        let mut p = 0;
        while p + 2 <= frames.len() {
            let len = 2 + u16::from_le_bytes([frames[p], frames[p + 1]]) as usize;
            let f = &frames[p..p + len];
            p += len;
            if len <= self.room() {
                self.buf.extend_from_slice(f);
                continue;
            }
            if f[2] == tide::proto::S_STATE {
                let tick = &f[3..7];
                let mut recs = &f[STATE_HDR..];
                while !recs.is_empty() {
                    let fit = self.room().saturating_sub(STATE_HDR) / tide::proto::STATE_RECORD;
                    if fit == 0 {
                        self.next();
                        continue;
                    }
                    let k = fit.min(recs.len() / tide::proto::STATE_RECORD);
                    let body = 1 + 4 + 2 + k * tide::proto::STATE_RECORD;
                    self.buf.extend_from_slice(&(body as u16).to_le_bytes());
                    self.buf.push(tide::proto::S_STATE);
                    self.buf.extend_from_slice(tick);
                    self.buf.extend_from_slice(&(k as u16).to_le_bytes());
                    self.buf
                        .extend_from_slice(&recs[..k * tide::proto::STATE_RECORD]);
                    recs = &recs[k * tide::proto::STATE_RECORD..];
                }
            } else {
                if self.has_content() {
                    self.next();
                }
                self.buf.extend_from_slice(f);
            }
        }
    }
    /// Emit exact-size STATE headers and copy spans directly to the final
    /// datagram buffer. The count of each frame is known before its copy.
    #[cfg(test)]
    fn state(&mut self,records:&[[u8;13]],runs:&[std::ops::Range<usize>],tick:u32) {
        self.state_counted(records,runs,tick,runs.iter().map(|r|r.len()).sum(),false);
    }
    fn state_counted(&mut self,records:&[[u8;13]],runs:&[std::ops::Range<usize>],tick:u32,remaining:usize,direct:bool) {
        if direct{self.state_impl::<true>(records,runs,tick,remaining);}
        else{self.state_impl::<false>(records,runs,tick,remaining);}
    }
    fn state_selected(&mut self,records:&[[u8;13]],selection:&[crate::view::StateSelection],
                      tick:u32,mut remaining:usize){
        let mut cursor=SelectionCursor::new(selection);
        let mut header=[0u8;9];
        header[2]=tide::proto::S_STATE;
        header[3..7].copy_from_slice(&tick.to_le_bytes());
        while remaining!=0{
            let capacity=self.room().saturating_sub(9)/13;
            if capacity==0{self.next();continue;}
            let count=remaining.min(capacity);
            header[..2].copy_from_slice(&(7+13*count as u16).to_le_bytes());
            header[7..9].copy_from_slice(&(count as u16).to_le_bytes());
            self.buf.extend_from_slice(&header);
            cursor.append(&mut self.buf,records,count);
            remaining-=count;
        }
        debug_assert!(cursor.current.base==cursor.current.end&&cursor.items.all(|r|r.base==r.end));
    }
    // Monomorphize both paths: the backend selection is outside the
    // frame/span loops, not a branch on every copied record.
    fn state_impl<const DIRECT:bool>(&mut self, records:&[[u8;13]],runs:&[std::ops::Range<usize>],tick:u32,mut remaining:usize) {
        let mut spans = runs.iter().cloned().filter(|r| !r.is_empty());
        let mut next = spans.next();
        let mut header = [0u8; 9];
        header[2] = tide::proto::S_STATE;
        header[3..7].copy_from_slice(&tick.to_le_bytes());
        while remaining != 0 {
            let capacity = self.room().saturating_sub(9) / 13;
            if capacity == 0 { self.next(); continue; }
            let count = remaining.min(capacity);
            header[..2].copy_from_slice(&(7 + 13 * count as u16).to_le_bytes());
            header[7..9].copy_from_slice(&(count as u16).to_le_bytes());
            let frame_len=9+13*count;
            self.buf.reserve(frame_len);
            let at=self.buf.len();
            let dst=self.buf.as_mut_ptr();
            let mut written=9;
            if DIRECT {
                // SAFETY: reserve provides at least frame_len writable
                // bytes past len. Header is distinct initialized storage.
                unsafe {std::ptr::copy_nonoverlapping(header.as_ptr(),dst.add(at),9);}
            }else{self.buf.extend_from_slice(&header);}
            let mut left=count;
            while left!=0 {
                let run=next.as_mut().expect("visibility run count");
                let n=left.min(run.len());
                let bytes=records[run.start..run.start+n].as_flattened();
                if DIRECT {
                    // SAFETY: n <= left, so written+bytes.len() never
                    // exceeds frame_len. Source is bounds-checked and
                    // disjoint from this owned packet buffer. No operation
                    // in the direct branch can reallocate the destination.
                    unsafe {std::ptr::copy_nonoverlapping(bytes.as_ptr(),dst.add(at+written),bytes.len());}
                    written+=bytes.len();
                }else{self.buf.extend_from_slice(bytes);}
                run.start+=n;left-=n;
                if std::ops::Range::is_empty(run){next=spans.next();}
            }
            if DIRECT {
                // All frame bytes are initialized; expose them exactly
                // once. If a checked source slice panics, len is unchanged.
                debug_assert_eq!(written,frame_len);
                unsafe {self.buf.set_len(at+frame_len);}
            }
            remaining-=count;
        }
        debug_assert!(next.is_none());
    }

    // For a quiet reliable lane, all STATE segment boundaries are
    // known before copying any records. Build final headers directly,
    // reserve once, and append only the exact bytes and padding needed.
    // This is deliberately an owned path: asynchronous senders must
    // never borrow the mutable next-tick spatial snapshot.
    fn planned_state_tail(&mut self,records:&[[u8;13]],runs:&[std::ops::Range<usize>],
                          tick:u32,count:usize,tail:&[u8])->Option<usize> {
        let mut spans=runs.iter().cloned().filter(|r|!r.is_empty());
        let mut next=spans.next();
        let result=self.planned_layout(tick,count,tail,|buf,n|{
            let mut left=n;
            while left!=0 {
                let run=next.as_mut().expect("visibility run count");
                let k=left.min(run.len());
                buf.extend_from_slice(records[run.start..run.start+k].as_flattened());
                run.start+=k;left-=k;
                if std::ops::Range::is_empty(run){next=spans.next();}
            }
        });
        debug_assert!(result.is_none()||next.is_none());
        result
    }

    fn planned_selection_tail(&mut self,records:&[[u8;13]],selection:&[crate::view::StateSelection],
                              tick:u32,count:usize,tail:&[u8])->Option<usize> {
        let mut cursor=SelectionCursor::new(selection);
        let result=self.planned_layout(tick,count,tail,|buf,n|cursor.append(buf,records,n));
        debug_assert!(result.is_none()||
            (cursor.current.base==cursor.current.end&&cursor.items.all(|r|r.base==r.end)));
        result
    }

    // The same final headers, segment padding and tail policy apply whether
    // rows come from expanded runs or directly from the survey masks.
    #[inline]
    fn planned_layout(&mut self,tick:u32,count:usize,tail:&[u8],
                      mut emit:impl FnMut(&mut Vec<u8>,usize))->Option<usize> {
        const HEAD:usize=DATA_HDR+9;
        const FIT:usize=(DGRAM_MAX-HEAD)/13;
        // Small snapshots and every reliable prefix retain the existing
        // packer. Restrict the tail to the ordinary single TICK_END frame.
        if self.segs!=1||self.start!=0||self.n!=0||self.buf.len()!=DATA_HDR
            ||count<=FIT||tail.len()<3||tail.len()>DGRAM_MAX-DATA_HDR
            ||tail[2]!=tide::proto::S_TICK_END
            ||2+u16::from_le_bytes([tail[0],tail[1]]) as usize!=tail.len(){
            return None;
        }
        let state_segs=count.div_ceil(FIT);
        let last_count=count-(state_segs-1)*FIT;
        let last_len=HEAD+13*last_count;
        let separate=tail.len()>DGRAM_MAX-last_len;
        let segs=state_segs.checked_add(usize::from(separate))?;
        // Keep the original fallback for extreme segment counts, rather
        // than changing the established u8 wire fields or output policy.
        if segs>u8::MAX as usize{return None;}
        let final_len=if separate{DATA_HDR+tail.len()}else{last_len+tail.len()};
        let total=(segs-1).checked_mul(DGRAM_MAX)?.checked_add(final_len)?;
        let mut h=[0u8;HEAD];
        h[..DATA_HDR].copy_from_slice(&self.header);
        h[NSEG_AT]=segs as u8;
        h[DATA_HDR..DATA_HDR+2].copy_from_slice(&((7+13*FIT) as u16).to_le_bytes());
        h[DATA_HDR+2]=tide::proto::S_STATE;
        h[DATA_HDR+3..DATA_HDR+7].copy_from_slice(&tick.to_le_bytes());
        h[DATA_HDR+7..HEAD].copy_from_slice(&(FIT as u16).to_le_bytes());
        self.buf.clear();
        self.buf.reserve(total);
        let mut remaining=count;
        for seg in 0..state_segs {
            let n=remaining.min(FIT);
            h[17]=seg as u8;
            // All complete segments use the same header except index;
            // patch the length/count only on the last partial segment.
            if n!=FIT {
                h[DATA_HDR..DATA_HDR+2].copy_from_slice(&((7+13*n) as u16).to_le_bytes());
                h[DATA_HDR+7..HEAD].copy_from_slice(&(n as u16).to_le_bytes());
            }
            self.buf.extend_from_slice(&h);
            emit(&mut self.buf,n);
            remaining-=n;
            if seg+1<segs{self.buf.resize((seg+1)*DGRAM_MAX,0);}
        }
        debug_assert!(remaining==0);
        if separate {
            h[17]=state_segs as u8;
            self.buf.extend_from_slice(&h[..DATA_HDR]);
        }
        self.buf.extend_from_slice(tail);
        debug_assert_eq!(self.buf.len(),total);
        Some(segs)
    }

    // Exact final layout when the entire quiet snapshot fits one
    // datagram. This also covers zero visible STATE records. The
    // existing general packer handles all reliable or multi-segment
    // cases and unusual tails.
    fn single_state_tail(&mut self,records:&[[u8;13]],runs:&[std::ops::Range<usize>],
                         tick:u32,count:usize,tail:&[u8])->bool {
        if self.segs!=1||self.start!=0||self.n!=0||self.buf.len()!=DATA_HDR
            ||tail.len()<3||tail.len()>DGRAM_MAX-DATA_HDR
            ||tail[2]!=tide::proto::S_TICK_END
            ||2+u16::from_le_bytes([tail[0],tail[1]]) as usize!=tail.len(){
            return false;
        }
        let head=if count==0{0}else{9};
        let Some(frame)=count.checked_mul(13).and_then(|n|n.checked_add(head))else{return false;};
        if frame>DGRAM_MAX-DATA_HDR-tail.len(){return false;}
        self.buf.reserve(frame+tail.len());
        self.buf[NSEG_AT]=1;
        // nrel and segment index already zero from Packer::open.
        if count!=0 {
            let mut h=[0u8;9];
            h[..2].copy_from_slice(&((7+13*count) as u16).to_le_bytes());
            h[2]=tide::proto::S_STATE;
            h[3..7].copy_from_slice(&tick.to_le_bytes());
            h[7..9].copy_from_slice(&(count as u16).to_le_bytes());
            self.buf.extend_from_slice(&h);
            for run in runs {
                if !run.is_empty(){self.buf.extend_from_slice(records[run.clone()].as_flattened());}
            }
        }
        self.buf.extend_from_slice(tail);
        debug_assert_eq!(self.buf.len(),DATA_HDR+frame+tail.len());
        true
    }
    fn single_state_selection(&mut self,records:&[[u8;13]],selection:&[crate::view::StateSelection],
                              tick:u32,count:usize,tail:&[u8])->bool{
        if self.segs!=1||self.start!=0||self.n!=0||self.buf.len()!=DATA_HDR
            ||tail.len()<3||tail.len()>DGRAM_MAX-DATA_HDR
            ||tail[2]!=tide::proto::S_TICK_END
            ||2+u16::from_le_bytes([tail[0],tail[1]]) as usize!=tail.len(){return false;}
        let head=if count==0{0}else{9};
        let Some(frame)=count.checked_mul(13).and_then(|n|n.checked_add(head))else{return false;};
        if frame>DGRAM_MAX-DATA_HDR-tail.len(){return false;}
        debug_assert_eq!(crate::view::StateSelection::count(selection),count);
        self.buf.reserve(frame+tail.len());
        self.buf[NSEG_AT]=1;
        if count!=0{
            let mut h=[0u8;9];
            h[..2].copy_from_slice(&((7+13*count) as u16).to_le_bytes());
            h[2]=tide::proto::S_STATE;
            h[3..7].copy_from_slice(&tick.to_le_bytes());
            h[7..9].copy_from_slice(&(count as u16).to_le_bytes());
            self.buf.extend_from_slice(&h);
            SelectionCursor::new(selection).append(&mut self.buf,records,count);
        }
        self.buf.extend_from_slice(tail);
        debug_assert_eq!(self.buf.len(),DATA_HDR+frame+tail.len());
        true
    }

    // Share immutable, current-tick STATE source bytes across clients
    // whose reliable queues differ. The first N records in runs were
    // already copied from the identical tile-plan common prefix.
    // Slice by *record ordinal*, not run count: a private adjacent run
    // can coalesce with the last shared run.
    fn state_prefixed(&mut self,records:&[[u8;13]],runs:&[std::ops::Range<usize>],
                      tick:u32,mut remaining:usize,prefix:&[u8]){
        let prefix_rows=prefix.len()/13;
        debug_assert_eq!(prefix.len()%13,0);
        debug_assert!(prefix_rows<=remaining);
        let mut spans=runs.iter().cloned().filter(|r|!r.is_empty());
        let mut next=spans.next();
        let mut skip=prefix_rows;
        // Seek only once to the private suffix, however many packets it
        // takes to send the shared prefix at the recipient's live offsets.
        while skip!=0{
            let run=next.as_mut().expect("common STATE run ordinal");
            let n=skip.min(run.len());
            run.start+=n;skip-=n;
            if run.start==run.end{next=spans.next();}
        }
        #[cfg(debug_assertions)]
        {
            let mut matched=0usize;
            for run in runs{
                if matched==prefix_rows{break;}
                if run.is_empty(){continue;}
                let n=(prefix_rows-matched).min(run.len());
                debug_assert_eq!(
                    records[run.start..run.start+n].as_flattened(),
                    &prefix[matched*13..(matched+n)*13],
                    "common prefix differs from current publication");
                matched+=n;
            }
            debug_assert_eq!(matched,prefix_rows);
        }
        let mut common_at=0usize;
        let mut header=[0u8;9];
        header[2]=tide::proto::S_STATE;
        header[3..7].copy_from_slice(&tick.to_le_bytes());
        while remaining!=0{
            let capacity=self.room().saturating_sub(9)/13;
            if capacity==0{self.next();continue;}
            let count=remaining.min(capacity);
            header[..2].copy_from_slice(&(7+13*count as u16).to_le_bytes());
            header[7..9].copy_from_slice(&(count as u16).to_le_bytes());
            self.buf.reserve(9+13*count);
            self.buf.extend_from_slice(&header);
            let common=(prefix_rows-common_at).min(count);
            if common!=0{
                self.buf.extend_from_slice(&prefix[common_at*13..(common_at+common)*13]);
                common_at+=common;
            }
            let mut private=count-common;
            while private!=0{
                let run=next.as_mut().expect("private STATE run ordinal");
                let n=private.min(run.len());
                self.buf.extend_from_slice(records[run.start..run.start+n].as_flattened());
                run.start+=n;private-=n;
                if run.start==run.end{next=spans.next();}
            }
            remaining-=count;
        }
        debug_assert_eq!(common_at,prefix_rows);
        debug_assert!(next.is_none());
    }

    fn finish_tick_prefixed(mut self,records:&[[u8;13]],runs:&[std::ops::Range<usize>],
                   tick:u32,count:usize,tail:&[u8],direct:bool,planned:bool,
                   prefix:Option<&[u8]>)->(Vec<u8>,usize){
        // Quiet cases keep their dedicated single/planned/scatter paths.
        // This is for a true per-recipient reliable prefix only.
        let Some(prefix)=prefix.filter(|p|p.len()>=64*13&&p.len()%13==0
            &&p.len()/13<=count&&(self.n!=0||self.segs>1))else{
            return self.finish_tick(records,runs,tick,count,tail,direct,planned);
        };
        self.state_prefixed(records,runs,tick,count,prefix);
        self.unrel(tail);
        self.finish()
    }

    fn finish_tick_selection(self,records:&[[u8;13]],selection:&[crate::view::StateSelection],
                   tick:u32,count:usize,tail:&[u8])->(Vec<u8>,usize){
        let options=tuning();
        self.finish_tick_selection_mode(records,selection,tick,count,tail,options.single_pack,options.selection_plan)
    }

    #[inline]
    fn finish_tick_selection_mode(mut self,records:&[[u8;13]],selection:&[crate::view::StateSelection],
                   tick:u32,count:usize,tail:&[u8],single:bool,planned:bool)->(Vec<u8>,usize){
        if single&&self.single_state_selection(records,selection,tick,count,tail){
            return (self.buf,1);
        }
        if planned&&count>STATE_RECORDS_PER_DGRAM {
            if let Some(segs)=self.planned_selection_tail(records,selection,tick,count,tail){
                return (self.buf,segs);
            }
        }
        self.state_selected(records,selection,tick,count);
        self.unrel(tail);
        self.finish()
    }

    fn finish_tick(self,records:&[[u8;13]],runs:&[std::ops::Range<usize>],
                   tick:u32,count:usize,tail:&[u8],direct:bool,planned:bool)->(Vec<u8>,usize) {
        self.finish_tick_mode(records,runs,tick,count,tail,direct,planned,tuning().single_pack)
    }
    fn finish_tick_mode(mut self,records:&[[u8;13]],runs:&[std::ops::Range<usize>],
                   tick:u32,count:usize,tail:&[u8],direct:bool,planned:bool,single:bool)->(Vec<u8>,usize) {
        if single&&self.single_state_tail(records,runs,tick,count,tail){
            return (self.buf,1);
        }
        if planned {
            if let Some(segs)=self.planned_state_tail(records,runs,tick,count,tail) {
                return (self.buf,segs);
            }
        }
        self.state_counted(records,runs,tick,count,direct);
        self.unrel(tail);
        self.finish()
    }

    fn finish(self) -> (Vec<u8>, usize) {self.finish_from(0)}
    fn finish_from(mut self,base:usize) -> (Vec<u8>, usize) {
        set_nrel(&mut self.buf, self.nrel_at, self.n);
        assert!((1..=255).contains(&self.segs),"invalid DATA segment count");
        // now we know how many datagrams this tick took
        for k in 0..self.segs {
            self.buf[base + k * DGRAM_MAX + NSEG_AT] = self.segs as u8;
        }
        (self.buf, self.segs)
    }
}

// One immutable copy of the authoritative encoded wire rows per tick.
// It is shared by eligible queued views and survives the next rebuild
// even when channel-based senders have not yet finished this tick.
// Default/portable configurations do not allocate it. Inline fan-out
// can explicitly opt in to batched scatter instead of per-view sendmsg.
pub(crate) fn prepare_queued_snapshot(records:&mut crate::view::WireRows)->Option<Arc<Vec<[u8;13]>>> {
    #[cfg(target_os="linux")]
    if tuning().queued_scatter&&(async_senders()>0||tuning().inline_snapshot)&&records.len()>=scatter::MIN_RECORDS {
        return Some(if tuning().snapshot_move{records.publish()}else{Arc::new(records.to_vec())});
    }
    let _=records;
    None
}

// Learn separately for ordinary scatter and fragmented selections on
// each worker. Probe in bursts: two-hit admission needs adjacent samples.
// The cache decision never disqualifies an otherwise usable scatter plan.
#[cfg(target_os="linux")]
#[derive(Default)]
struct PackingHistory{ attempts:u8, hits:u8, skip:u8 }
#[cfg(target_os="linux")]
impl PackingHistory{
    fn admit(&mut self)->bool{
        if self.skip==0{return true;}
        self.skip-=1;
        false
    }
    fn observe(&mut self,ready:bool){
        self.attempts+=1;
        self.hits+=u8::from(ready);
        if self.attempts==32{
            if self.hits<4{self.skip=96;}
            self.attempts=0;
            self.hits=0;
        }
    }
}
#[cfg(target_os="linux")]
#[derive(Clone,Copy,Debug,PartialEq)]
struct PackingChoice{direct:bool,shared:bool,feedback:Option<usize>}
#[cfg(target_os="linux")]
fn packing_choice(runs:usize,peak:usize,can_share:bool,
                  admit:impl FnOnce(usize)->bool)->PackingChoice{
    let direct=PackingChoice{direct:true,shared:false,feedback:None};
    if peak>scatter::shared_state::MAX_SPANS{return direct;}
    let scatter=runs<=scatter::MAX_RUNS;
    let long=runs>scatter::shared_state::MAX_REPEAT_RUNS;
    let shape=if runs<=8{0}else if scatter{1}else if !long{2}else{3};
    let bucket=shape+4*usize::from(peak>24);
    if !can_share||!admit(bucket){
        return PackingChoice{direct:!scatter,shared:false,feedback:None};
    }
    // Expansion has value only when the exact repeat/memo lookup can use
    // it. Larger shapes build keys straight from spans and masks.
    PackingChoice{direct:long,shared:true,feedback:Some(bucket)}
}

/// The survey leaves the reusable range list empty. Preserve an existing
/// list from the other visibility modes, which can also provide a selection.
#[inline]
fn prepare_state_runs<'a>(
    runs: &mut Vec<std::ops::Range<usize>>,
    selection: Option<&'a [crate::view::StateSelection]>,
    direct: bool,
) -> Option<&'a [crate::view::StateSelection]> {
    if !runs.is_empty() { return None; }
    let items = selection?;
    if direct { return Some(items); }
    crate::view::StateSelection::expand(items, runs);
    None
}

#[cfg(all(test,target_os="linux"))]
#[test]
fn fragmented_packing_respects_exact_limits_and_recovers(){
    let mut history=PackingHistory::default();
    let ordinary=packing_choice(32,32,true,|_|false);
    assert!(!ordinary.direct&&!ordinary.shared);
    assert!(packing_choice(32,32,true,|_|true).shared);
    let narrow=packing_choice(4,4,true,|_|true).feedback;
    let wide=packing_choice(26,4,true,|_|true).feedback;
    assert_ne!(narrow,wide);
    assert_ne!(wide,packing_choice(33,4,true,|_|true).feedback);
    assert!(!packing_choice(33,12,true,|_|true).direct);
    assert!(packing_choice(129,53,true,|_|true).shared);
    for peak in [54,105]{
        let over=packing_choice(200,peak,true,|_|panic!());
        assert!(over.direct&&!over.shared);
    }
    for _ in 0..32{assert!(history.admit());history.observe(false);}
    for _ in 0..96{
        let cold=packing_choice(40,10,true,|_|history.admit());
        assert!(cold.direct&&!cold.shared);
    }
    for _ in 0..32{assert!(history.admit());history.observe(true);}
    assert!(history.admit());
    let mut stats=crate::view::SelectionStats::default();
    for i in 0..105{stats.push_span(i*2,i*2+1,STATE_RECORDS_PER_DGRAM);}
    assert_eq!(stats.max_runs_per_frame(),105);
    assert!(!packing_choice(stats.run_count(),stats.max_runs_per_frame(),true,|_|panic!()).shared);
}

#[test]
fn deferred_pack_dispatch_preserves_spans_masks_and_existing_runs() {
    use crate::view::StateSelection as Item;
    let items = [
        Item { base: 2, end: 63, bits: 0 },
        Item { base: 63, end: 72, bits: 0 },
        Item { base: 72, end: 136, bits: 0x5555_5555_5555_5555 },
    ];
    let mut runs = Vec::with_capacity(40);
    let allocated = runs.as_ptr();
    let selected = prepare_state_runs(&mut runs, Some(&items), true).unwrap();
    assert!(std::ptr::eq(selected, &items[..]));
    assert!(runs.is_empty());
    assert!(prepare_state_runs(&mut runs, Some(&items), false).is_none());
    let mut expected = vec![2..73];
    expected.extend((74..136).step_by(2).map(|i| i..i+1));
    assert_eq!(runs, expected);
    assert_eq!(runs.as_ptr(), allocated);
    for direct in [false, true] {
        assert!(prepare_state_runs(&mut runs, Some(&items), direct).is_none());
        assert_eq!(runs, expected);
    }
    runs.clear();
    assert!(prepare_state_runs(&mut runs, None, true).is_none());
    assert!(runs.is_empty());
}

/// Queue one tick's output for a client and send it: reliable messages
/// (`events`, the shared broadcast chunks, `rel`) are added to the client's
/// resend queue, then everything due goes out with the unreliable snapshot.
/// Returns the bytes queued.
pub(crate) fn send_tick(
    s: &Arc<Session>,
    traffic:&mut WireCost,
    quiet: &mut QuietTx,
    events: &mut Vec<u8>,
    visibility:Visibility,
    bcast: &Broadcast,
    rel: &[u8],
    unrel: &[u8],
    records: &[[u8; 13]],
    runs: &mut Vec<std::ops::Range<usize>>,
    selection:Option<&[crate::view::StateSelection]>,
    selection_stats:&crate::view::SelectionStats,
    state_count_hint:Option<usize>,
    queued_snapshot:Option<&Arc<Vec<[u8;13]>>>,
    common_prefix:Option<crate::view::CommonPrefix<'_>>,
    tick: u32,
    stats: &NetStats,
) -> u64 {
    let options=tuning();
    // OnceLock sender configuration is fixed before the first tick.
    let inline=inline_fanout_available();
    #[cfg(target_os="linux")]
    let inline_owners=options.inline_owner_bank&&inline;
    #[cfg(target_os="linux")]
    let inline_bodies=options.inline_body_bank&&inline;
    let sampled = options.fanout_counters && tick % 101 == 0 && s.id % 64 == (tick / 101) % 64;
    let split=options.split_reliable;
    // The count is needed for exact STATE header packing anyway. Compute
    // it before acquiring the session lock and reuse it for sizing.
    let state_count=state_count_hint.unwrap_or_else(||runs.iter().map(|r|r.len()).sum());
    // Only split RX establishes exclusive TX ownership. A new reliable
    // event, any changed ACK for a nonempty queue, a reached deadline,
    // or a missed tick restores the locked authoritative path.
    let quiet_mode=if split{options.quiet_tx}else{QuietMode::Off};
    let measure=options.fanout_counters&&tick%101==0;
    let cached=if !measure&&!quiet.pending_control&&quiet_mode!=QuietMode::Off&&events.is_empty()&&!visibility.failed&&visibility.bytes==0&&!bcast.present&&rel.is_empty(){
        quiet.resume(tick,||s.mailbox.rx.peer_ack.load(Ordering::Acquire))
    }else{None};
    let mut ticket=quiet.control_ticket(bcast,visibility.priority);
    let mut packet_storage=Lease::default();
    let mut hold=false;
    let (mut st,skip,next_wait,hdr,observed_ack)=if let Some(next)=cached{
        // The reliable frontier was already published by the last
        // locked tick. A current recv_next is still required on EVERY
        // DATA header. No state/packet delivery is skipped.
        (None,0,RESEND_TICKS,
            (s.id,s.mailbox.rx.recv_next.load(Ordering::Acquire),tick,next),None)
    }else{
        if quiet_mode!=QuietMode::Off{quiet.invalidate();}
        // Retire ACKs even on pressure. Never report a failed process
        // allocation as a per-peer backlog or acknowledgement fault.
        let mut st=s.st.lock().unwrap();
        if s.kill.load(Ordering::Acquire){return 0}
        let observed_ack=if split&&(!options.ack_owner||!st.out.is_empty()){
            let ack=s.mailbox.rx.peer_ack.load(Ordering::Acquire);
            st.acknowledge_mode(ack,options.ack_clear);
            Some(ack)
        }else{None};
        let old_len=st.out.len();
        let remaining=if options.resend_hint{st.resend.remaining(tick)}else{0};
        let skip=if remaining>0{old_len}else{0};
        let next_wait=if skip>0{remaining}else{RESEND_TICKS};
        let front=st.out.front_seq().unwrap_or(st.next_seq);
        let submitted=st.submitted_next;
        if !st.burst.check(tick,front,submitted){
            STALLED_ACK.fetch_add(1,Ordering::Relaxed);
            stats.slow_kicks.fetch_add(1,Ordering::Relaxed);
            drop(st);s.request_kill();return 0
        }
        let pending=st.waiting.iter().flat_map(|w|w.parts.iter())
            .fold(st.out_bytes,|n,b|n.saturating_add(b.bytes().len()));
        let raw=events.len()+FRAME_BYTES*(usize::from(quiet.fixed.is_some())+usize::from(bcast.present));
        if pending.saturating_add(raw)>HARD_LIMIT{drop(st);s.slow_peer(stats);return 0}
        let mut incomplete=visibility.failed;
        let staged_visibility=visibility.bytes!=0;
        let visibility=if incomplete{Visibility::default()}else{visibility};
        let mut parts=prepare_parts(events,visibility,bcast,rel,options,&mut ticket,quiet);
        if parts.is_none()&&staged_visibility&&(bcast.present||quiet.pending_control||quiet.fixed.is_some()){
            incomplete=true;
            parts=prepare_parts(events,Visibility::default(),bcast,rel,options,&mut ticket,quiet);
        }
        let item=if let Some((parts,events,stage))=parts{
            Waiting{parts,events,stage,prefix:quiet.prefix}
        }else{
            // No input was moved. Keep it ahead of future events and
            // re-survey rather than publish STATE with missing INFO.
            if bcast.present{quiet.defer_control(events,&bcast.frame);}
            traffic.retain=true;
            Waiting{parts:Vec::new(),events:0,stage:Lease::default(),prefix:0}
        };
        traffic.rebase=incomplete||(traffic.retain&&staged_visibility);
        hold=match st.submit_ordered(item,tick,&mut ticket){
            Ok(drained)=>!drained||traffic.rebase||traffic.retain,
            Err(AdmitError::PeerLimit)=>{drop(st);s.slow_peer(stats);return 0}
            Err(AdmitError::Storage)=>true,
        };
        quiet.pending_control=traffic.retain||quiet.fixed.is_some()||!st.waiting.is_empty();
        let recv_next=if split{s.mailbox.rx.recv_next.load(Ordering::Acquire)}else{st.rx.next};
        let hdr=(s.id,recv_next,tick,st.submitted_next);
        (Some(st),skip,next_wait,hdr,observed_ack)
    };
    #[cfg(not(target_os="linux"))]
    let _=queued_snapshot;
    #[cfg(target_os="linux")]
    let queued=port_queue::active();
    #[cfg(not(target_os="linux"))]
    let queued=false;
    if hold{
        quiet.invalidate();
        return stream_pressure(s,st,tick,hdr,stats,traffic,records,runs,selection,state_count,unrel,false)
    }
    let quiet_wait=st.as_ref().map_or(Some(next_wait),|state|
        state.out.quiet_wait(skip,tick,options.rel_scan_avx2,options.resend_hint)
            .map(|wait|wait.min(next_wait)));
    let mut layout=Size::new();
    if quiet_wait.is_none(){
        if let Some(state)=st.as_ref(){
            for (_,sent,body) in state.out.iter().skip(skip){
                if !rel_quiet(sent,tick){
                    let len=body.bytes().len();
                    layout.reliable(len);
                    if sent==NEVER{traffic.new+=len;}else{traffic.retry+=len;}
                    traffic.frames+=REL_HDR;
                }
            }
        }
    }
    let segments=layout.finish(state_count,unrel.len());
    let overflow=segments>255;
    let snapshot=if overflow{Size::new().finish(state_count,unrel.len())}else{segments};
    let base=if overflow{Size::new()}else{layout};
    let first=state_count.min(base.room.saturating_sub(9)/13);
    traffic.frames+=9*(usize::from(first>0)+(state_count-first).div_ceil(STATE_RECORDS_PER_DGRAM));
    traffic.datagrams=snapshot+if overflow&&traffic.new+traffic.retry!=0{layout.segments}else{0};
    traffic.rows=state_count;
    traffic.tail=unrel.len();
    if let Some(state)=st.as_ref(){
        traffic.backlog=state.out_bytes;
        if measure{traffic.metadata=state.out.metadata()+state.burst.credit.capacity()*2;
            traffic.allocation=state.out.allocation();}
        if state.burst.since.is_some(){quiet.invalidate();}
    }
    if overflow{
        OVERFLOW.fetch_add(1,Ordering::Relaxed);
        if snapshot>255{
            UNREPRESENTABLE.fetch_add(1,Ordering::Relaxed);
            MISSED.fetch_add(1,Ordering::Relaxed);
            traffic.missed_snapshot=true;
            traffic.skipped=snapshot;
            traffic.missing=snapshot*DATA_HDR+state_count*13+unrel.len()+9*state_count.div_ceil(STATE_RECORDS_PER_DGRAM);
            #[cfg(target_os="linux")]
            port_queue::capacity_failure(s.sock,tick,snapshot);
        }
    }
    let write=|pk:&mut Packer,runs:&[std::ops::Range<usize>]|{
        if let Some(items)=selection{pk.state_selected(records,items,tick,state_count);}
        else{pk.state_counted(records,runs,tick,state_count,options.direct_pack);}
        pk.unrel(unrel);
    };
    if quiet_wait.is_none()||overflow{
        quiet.invalidate();
        if let Some(state)=st.as_mut(){state.resend.wait=0;}
        if overflow&&tick==0{
            if snapshot<=255{MISSED.fetch_add(1,Ordering::Relaxed);}
            traffic.missed_snapshot=true;
            traffic.skipped=traffic.datagrams;
            traffic.missing=traffic.logical();return 0
        }
        let stamp=s.snapshot.load(Ordering::Acquire);
        // Charge the actual planned datagrams, the sequence index and
        // allocation headers. A dense snapshot cannot consume the ticket
        // needed to drain one control packet.
        let entries=st.as_ref().map_or(0,|v|v.out.len()-skip);
        let need=512+traffic.datagrams*1500+entries*32;
        if !packet_storage.fund(need,&mut ticket){
            return stream_pressure(s,st,tick,hdr,stats,traffic,records,runs,selection,state_count,unrel,true)
        }
        let plan=Prepared::encode(st.as_deref(),skip,hdr,stamp,overflow,snapshot<=255,snapshot,|pk|write(pk,runs));
        debug_assert_eq!(plan.segments,if snapshot<=255{snapshot}else{0});
        drop(st);
        if sampled&&plan.segments!=0{
            eprintln!("udp_pack_sample tick={tick} session={} path=reliable state_records={state_count} datagrams={} contiguous_bytes_written={}",
                s.id,plan.aux.len()+plan.segments,plan.snapshot.len()+plan.aux.iter().map(Vec::len).sum::<usize>());
        }
        return plan.send(s,tick,queued,stats,packet_storage)
    }
    let wait=quiet_wait.unwrap();
    if let Some(state)=st.as_mut(){
        if options.resend_hint{state.resend.record(tick,wait);}
        if state.burst.since.is_none(){quiet.record(quiet_mode,state,observed_ack,tick,options.resend_hint);}
    }
    drop(st);
    #[cfg(target_os="linux")]
    if queued{
        let receipt=if segments==1{Receipt::Single(s.clone(),tick)}else{flight(s,tick,0,segments,SequenceIndex::default())};
        return port_queue::pack(receipt,s.sock,s.send_address(),segments,hdr,|pk|write(pk,runs))
    }
    let tracked=|buf,n|Out::new(s.sock,s.send_address(),buf,n).tracked(Receipt::Single(s.clone(),tick));
    let single_capacity=DGRAM_MAX.saturating_sub(DATA_HDR+9+unrel.len())/13;
    if options.single_pack&&state_count<=single_capacity{
        let packet=TX.with(|tx|{
            let tx=&mut *tx.borrow_mut();
            let buf=if options.inline_local_pool&&options.size_classes&&inline{
                tx.sizes.take_wire(1).unwrap_or_else(||Vec::with_capacity(DGRAM_MAX))
            }else{tx.buf(s.sock,if options.size_classes{DGRAM_MAX}else{0})};
            let mut pk=Packer::new(buf,hdr);
            let single=if let Some(items)=selection{
                pk.single_state_selection(records,items,tick,state_count,unrel)
            }else{pk.single_state_tail(records,runs,tick,state_count,unrel)};
            if !single{tx.recycle(pk.buf);return None}
            let total=pk.buf.len() as u64;
            tx.push(s.sock,tracked(PacketBuf::Own(pk.buf),1),stats);
            Some(total)
        });
        if let Some(total)=packet{
            if sampled{eprintln!("udp_pack_sample tick={tick} session={} path=single_state state_records={state_count} datagrams=1 contiguous_bytes_written={total}",s.id);}
            return total;
        }
    }
    // Queued, reliable, pressure and single-packet output all read the
    // survey selection directly. Only expand for the remaining run-based
    // packers, retaining the View's allocation across worker migrations.
    // Smaller snapshots cannot enter any scatter plan. Keep their
    // original masks all the way to the contiguous packer too.
    #[cfg(target_os="linux")]
    let share_enabled=options.shared_state!=scatter::SharedStateMode::Off&&unrel.len()<=scatter::QUEUED_TAIL;
    #[cfg(target_os="linux")]
    let choice=if selection.is_some()&&runs.is_empty()&&common_prefix.is_none(){
        if state_count<scatter::MIN_RECORDS{
            PackingChoice{direct:true,shared:false,feedback:None}
        }else if selection_stats.max_runs_per_frame()>scatter::shared_state::MAX_SPANS{
            // Also reject over-capacity keys before a multi-group attempt.
            traffic.cache_bypass=u16::from(share_enabled);
            PackingChoice{direct:true,shared:false,feedback:None}
        }else if state_count>(MAX_SEGS-1)*STATE_RECORDS_PER_DGRAM&&
            scatter::Layout::for_count(state_count,unrel).is_none(){
            // Oversized snapshots retain the multi-group scatter path.
            PackingChoice{direct:!options.grouped_scatter||queued_snapshot.is_none(),shared:false,feedback:None}
        }else{
            let choice=packing_choice(selection_stats.run_count(),selection_stats.max_runs_per_frame(),
                share_enabled,|bucket|TX.with(|tx|tx.borrow_mut().packing[bucket].admit()));
            traffic.cache_bypass=u16::from(share_enabled&&!choice.shared);
            choice
        }
    }else{PackingChoice{direct:false,shared:share_enabled,feedback:None}};
    #[cfg(target_os="linux")]
    let selection_direct=choice.direct;
    #[cfg(not(target_os="linux"))]
    let selection_direct={let _=selection_stats;true};
    let direct_selection=prepare_state_runs(runs,selection,selection_direct);
    let runs=runs.as_slice();
    #[cfg(target_os="linux")]
    if direct_selection.is_none()&&options.grouped_scatter {
        if let Some(snapshot)=queued_snapshot{
            let prefix=common_prefix.as_ref().and_then(|p|{
                let owner=p.owner?;
                let bytes=p.rows.checked_mul(13)?;
                let end=p.start.checked_add(bytes)?;
                if p.rows>state_count||p.bytes.len()!=bytes||end>owner.len(){return None;}
                let rows=scatter::ScatterGroups::aligned_prefix(p.rows);
                (rows!=0).then_some((owner,p.start,rows))
            });
            // Leave ordinary small unshared views to the existing compact
            // and full-frame memo paths. All larger views and aligned
            // common prefixes can use this combined plan.
            if state_count>=scatter::MIN_RECORDS&&(prefix.is_some()||scatter::Layout::for_count(state_count,unrel).is_none()){
                let mut groups=TX.with(|tx|std::mem::take(&mut tx.borrow_mut().grouped_scratch));
                if groups.prepare_optimized_reusing(state_count,runs,records.len(),prefix.map_or(0,|p|p.2),unrel,options.grouped_shape_reuse).is_some(){

                    let (wire,total)=(groups.wire,groups.total);
                    TX.with(|tx|{
                        let tx=&mut *tx.borrow_mut();
                        let receipt=if groups.groups().len()==1{Receipt::Single(s.clone(),tick)}else{flight(s,tick,0,wire,SequenceIndex::default())};
                        for group in groups.groups(){
                            let runs=group.runs();
                            let count=group.suffix_rows();
                            let probe=count!=0&&options.shared_state==scatter::SharedStateMode::Scatter;
                            traffic.cache_attempts+=u16::from(probe);
                            let body=if probe&&tx.shared_state.prepare(records,runs,tick,count){
                                traffic.cache_ready+=1;
                                tx.shared_state.plan_source(runs,count,
                                    inline_bodies.then_some(&mut tx.inline_sources.bodies))
                            }else{None};
                            let mut plan=tx.compact_plan(s.sock);
                            plan.fill_group_in(hdr,group,groups.wire,snapshot,group.tail(groups.wire,unrel),
                                prefix.map(|(owner,start,_)|(owner,start)),body,
                                inline_owners.then_some(&mut tx.inline_sources));
                            tx.push(s.sock,Out::new(s.sock,s.send_address(),PacketBuf::ScatterCompact(plan),group.layout.segs).tracked(receipt.offset(group.first)),stats);
                        }
                        tx.grouped_scratch=groups;
                    });
                    if sampled{eprintln!("udp_pack_sample tick={tick} session={} path=grouped_scatter state_records={state_count} datagrams={} contiguous_bytes_written=0",s.id,wire);}
                    return total as u64;
                }
                TX.with(|tx|tx.borrow_mut().grouped_scratch=groups);
            }
        }
    }
    #[cfg(target_os="linux")]
    if direct_selection.is_none(){if let (Some(prefix),Some(snapshot))=(common_prefix.as_ref(),queued_snapshot){
        if let (Some(owner),Some(layout))=(prefix.owner,scatter::Layout::for_count(state_count,unrel)){
            // Trim the shared prefix before admitting the compact suffix.
            let mut scratch=scatter::CompactPlan::suffix_scratch();
            let used=scatter::CompactPlan::prefix_suffix(runs,prefix.rows,&mut scratch);
            if let Some(suffix)=used.map(|n|&scratch[..n]).filter(|suffix|
                prefix.rows<=state_count&&prefix.bytes.len()==prefix.rows*13&&
                scatter::CompactPlan::fits(suffix,unrel)){
            TX.with(|tx|{
                    let tx=&mut *tx.borrow_mut();
                    let mut plan=tx.compact_plan(s.sock);
                    plan.fill_prefix_in(hdr,layout,snapshot,suffix,unrel,owner,prefix.start,prefix.rows,
                        inline_owners.then_some(&mut tx.inline_sources));
                    tx.push(s.sock,tracked(PacketBuf::ScatterCompact(plan),layout.segs),stats);
                });
                return layout.total as u64;
            }
        }
    }}
    #[cfg(target_os="linux")]
    if choice.shared{
        if let Some(layout)=scatter::Layout::optimized_for_count(state_count,unrel){
            let prepare_start = sampled.then(Instant::now);
            let ready = TX.with(|tx|{
                let mut tx=tx.borrow_mut();
                let ready=if let Some(selection)=direct_selection{
                    tx.shared_state.prepare_selection(records,selection,tick,state_count)
                }else{tx.shared_state.prepare(records,runs,tick,state_count)};
                if let Some(bucket)=choice.feedback{tx.packing[bucket].observe(ready);}
                ready
            });
            traffic.cache_attempts+=1;
            traffic.cache_ready+=u16::from(ready);
            if sampled {
                let prepare_ns = prepare_start.unwrap().elapsed().as_nanos();
                let (hits,blocks,private_so_far,memo_hit,frame_reused,frame_allocated,frame_free) = TX.with(|tx| {
                    let tx=tx.borrow();
                    let (hits,blocks,private_so_far)=tx.shared_state.sampled_blocks();
                    let (reused,allocated,free)=tx.shared_state.sampled_frame_pool();
                    (hits,blocks,private_so_far,tx.shared_state.sampled_memo_hit(),reused,allocated,free)
                });
                eprintln!("udp_plan_sample tick={tick} session={} ready={ready} memo_hit={memo_hit} resident_blocks={hits} inspected_blocks={blocks} private_blocks_this_worker_tick={private_so_far} eligibility_and_prepare_ns={prepare_ns} frame_reused_total={frame_reused} frame_allocated_total={frame_allocated} frame_free={frame_free}",s.id);
            }
            if ready {

                TX.with(|tx|{
                    let tx=&mut *tx.borrow_mut();
                    let build_start = sampled.then(Instant::now);
                    let shared=if options.shared_state==scatter::SharedStateMode::Scatter{
                        let bank=inline_bodies.then_some(&mut tx.inline_sources.bodies);
                        if direct_selection.is_some(){tx.shared_state.plan_source_current(bank)}
                        else{tx.shared_state.plan_source(runs,state_count,bank)}
                    }else{None};
                    let scatter = shared.is_some();
                    let buf=if let Some(body)=shared{
                        let mut plan=tx.compact_plan(s.sock);
                        plan.fill_shared_source(hdr,layout,body,unrel);
                        PacketBuf::ScatterCompact(plan)
                    }else{
                        let need=if options.size_classes{layout.total}else{0};
                        let buf=tx.buf(s.sock,need);
                        PacketBuf::OwnStride{
                            bytes:tx.shared_state.copy_into(buf,hdr,layout,records,unrel),
                            stride:layout.stride(),
                        }
                    };
                    let enqueue_start = sampled.then(Instant::now);
                    tx.push(s.sock,tracked(buf,layout.segs),stats);
                    if let (Some(start), Some(enqueue)) = (build_start, enqueue_start) {
                        eprintln!("udp_pack_sample tick={tick} session={} shared_scatter={scatter} state_records={state_count} datagrams={} contiguous_bytes_written={} plan_or_copy_ns={} enqueue_ns={}",s.id,layout.segs,if scatter {0} else {layout.total},enqueue.duration_since(start).as_nanos(),enqueue.elapsed().as_nanos());
                    }
                });
                return layout.total as u64;
            }
        }
    }
    #[cfg(target_os="linux")]
    if direct_selection.is_none()&&state_count>=scatter::MIN_RECORDS&&(options.scatter&&inline||
        queued_snapshot.is_some()&&unrel.len()<=scatter::QUEUED_TAIL) {
        if let Some(layout)=scatter::Layout::new_optimized(state_count,runs,unrel) {


            if let Some(snapshot)=queued_snapshot {
                TX.with(|tx|{
                    let tx=&mut *tx.borrow_mut();
                    let buf=if options.compact_scatter&&scatter::CompactPlan::fits(runs,unrel){
                        let mut plan=tx.compact_plan(s.sock);
                        plan.fill_in(hdr,layout,snapshot,runs,unrel,
                            inline_owners.then_some(&mut tx.inline_sources));
                        PacketBuf::ScatterCompact(plan)
                    }else{
                        let plan=scatter::Plan::from_layout(hdr,layout);
                        PacketBuf::Scatter(Box::new(scatter::OwnedPlan::new(plan,snapshot,runs,unrel)))
                    };
                    tx.push(s.sock,tracked(buf,layout.segs),stats);
                });
                if sampled {
                    eprintln!("udp_pack_sample tick={tick} session={} path=queued_scatter state_records={state_count} datagrams={} contiguous_bytes_written=0",s.id,layout.segs);
                }
                return layout.total as u64;
            }
            let plan=scatter::Plan::from_layout(hdr,layout);
            if let Some(n)=plan.send(&sockets()[s.sock],s.sock,s.send_address(),records,runs,unrel) {
                accepted_packets(layout.segs);
                s.snapshot.store(tick,Ordering::Release);
                port_queue::account_direct(s.sock,n);
                TX.with(|tx|tx.borrow_mut().traffic.sent(stats,n,0));
                if sampled {
                    eprintln!("udp_pack_sample tick={tick} session={} path=inline_scatter state_records={state_count} datagrams={} contiguous_bytes_written=0",s.id,layout.segs);
                }
                return plan.total as u64;
            }
            return TX.with(|tx|{
                let tx=&mut *tx.borrow_mut();
                let need=if options.size_classes{plan.total}else{0};
                let pk=Packer::new(tx.buf(s.sock,need),hdr);
                let (buf,segs)=pk.finish_tick(records,runs,tick,state_count,unrel,options.direct_pack,options.planned_pack);
                let total=buf.len() as u64;
                // Plan::new admits at most MAX_SEGS.
                debug_assert!(segs<=MAX_SEGS);
                if sampled {
                    eprintln!("udp_pack_sample tick={tick} session={} path=scatter_fallback state_records={state_count} datagrams={segs} contiguous_bytes_written={total}",s.id);
                }
                tx.push(s.sock,tracked(PacketBuf::Own(buf),segs),stats);
                total
            });
        }
    }
    if segments>MAX_SEGS{
        if !packet_storage.grow(512+segments*1500){
            return stream_pressure(s,None,tick,hdr,stats,traffic,records,runs,selection,state_count,unrel,true)
        }
        let plan=Prepared::encode(None,0,hdr,0,false,true,segments,|pk|write(pk,runs));
        return plan.send(s,tick,false,stats,packet_storage)
    }
    TX.with(|tx| {
        let tx = &mut *tx.borrow_mut();
        // Reserve a quiet packet using its exact record count.
        const STATE_PER_DGRAM:usize=(DGRAM_MAX-DATA_HDR-9)/13;
        let need=if options.size_classes {
            state_count.div_ceil(STATE_PER_DGRAM).saturating_mul(DGRAM_MAX)
                .saturating_add(DATA_HDR+9+unrel.len())
        }else{0};
        let pk=Packer::new(tx.buf(s.sock,need),hdr);
        let (buf,segs)=if let Some(items)=direct_selection{
            pk.finish_tick_selection(records,items,tick,state_count,unrel)
        }else{
            pk.finish_tick_prefixed(records,runs,tick,state_count,unrel,options.direct_pack,
                options.planned_pack,common_prefix.as_ref().map(|p|p.bytes))
        };
        let total = buf.len() as u64;
        if sampled {
            eprintln!("udp_pack_sample tick={tick} session={} path=contiguous state_records={state_count} datagrams={segs} contiguous_bytes_written={total}",s.id);
        }
        debug_assert!(segs<=MAX_SEGS);
        tx.push(s.sock,tracked(PacketBuf::Own(buf),segs),stats);
        total
    })
}

// Match the shared transport parser even on truncated headers, arbitrary
// reliable sizes and ignored unreliable tails. No state is changed unless
// the entire reliable prefix is valid.
#[cfg(test)]
mod client_data_tests {
    use super::*;

    #[test]
    fn reliable_minimum_hint_preserves_order_limits_duplicates_and_errors(){
        use tide::proto::put_client;
        // Same reliable iterator used by production, with one or more
        // frames per DATA. Force gaps, a full reorder buffer, duplicates,
        // malformed bodies and finally release all accepted messages.
        for flat in [false,true] {
            let mut a=RxReliable{next:1,ooo:ReorderSlot::new(flat),next_pending:None};
            let mut b=RxReliable{next:1,ooo:ReorderSlot::new(flat),next_pending:None};
            let mut ia=Vec::new();let mut ib=Vec::new();
            let(mut ca,mut cb)=(0,0);
            let mut seqs=vec![1,3,3,7,5,2,4,6,7];
            seqs.extend((10..=100).rev());
            seqs.extend(8..=100);
            seqs.extend([101,103,102,102,104,105]);
            for (i,group) in seqs.chunks(4).enumerate() {
                let mut data=Vec::new();
                for (j,&seq) in group.iter().enumerate() {
                    let mut body=Vec::new();
                    if seq==103{body.extend_from_slice(&[0,0]);}
                    else{put_client(&mut body,&CMsg::Use{seq:seq*16+(j as u32)});}
                    put_rel(&mut data,seq,&body);
                }
                let rel=||ReliableIter::Many{bytes:&data,left:group.len()};
                let x=a.receive_mode(rel(),51,&mut ia,&mut ca,false,false,BodyMode::Inline);
                let y=b.receive_mode(rel(),51,&mut ib,&mut cb,false,true,BodyMode::Inline);
                assert_eq!((x,a.next,ca),(y,b.next,cb),"group {i}");
                assert_eq!(b.next_pending,b.ooo.lowest());
                assert_eq!(a.ooo.lowest(),b.ooo.lowest());
                let serialize=|events:&mut Vec<NetEv>|events.drain(..).map(|ev|match ev {
                    NetEv::Msg{conn,msg}=>{let mut v=Vec::new();put_client(&mut v,&msg);(conn,v)}
                    _=>panic!("unexpected event"),
                }).collect::<Vec<_>>();
                assert_eq!(serialize(&mut ia),serialize(&mut ib));
            }
        }
    }

    #[test]
    fn exact_single_frame_delivery_matches_reference() {
        use tide::proto::{put_client,C_MOVE,C_USE,C_LAYER};
        fn run(body:&[u8],fast:bool)->(bool,u32,Vec<(u32,Vec<u8>)>) {
            let mut inbox=Vec::new();
            let mut count=17;
            let ok=deliver_mode(body,123,&mut inbox,&mut count,fast);
            let frames=inbox.into_iter().map(|ev|match ev {
                NetEv::Msg{conn,msg}=>{
                    let mut bytes=Vec::new();put_client(&mut bytes,&msg);(conn,bytes)
                }
                _=>panic!("unexpected event"),
            }).collect();
            (ok,count,frames)
        }
        let mut bodies=vec![vec![],vec![0,0],vec![1,0,0xa1],vec![1,0,0x05]];
        for msg in [
            CMsg::Move{seq:u32::MAX,dx:-0.0,dy:f32::from_bits(1)},
            CMsg::Move{seq:5,dx:f32::MAX,dy:-f32::MAX},
            CMsg::Move{seq:6,dx:f32::INFINITY,dy:0.0},
            CMsg::Move{seq:7,dx:f32::from_bits(0x7fc01234),dy:1.0},
            CMsg::Use{seq:u32::MAX},CMsg::Layer{seq:42,layer:255},
            CMsg::Hello{name:"Angler".into()},CMsg::Game(vec![1,2,3]),
            CMsg::Game(vec![0;513]),
        ] {
            let mut bytes=Vec::new();put_client(&mut bytes,&msg);
            bodies.push(bytes.clone());
            for end in 0..bytes.len(){bodies.push(bytes[..end].to_vec());}
            let mut trailing=bytes.clone();trailing.push(0);bodies.push(trailing);
            let mut double=bytes.clone();double.extend_from_slice(&bytes);bodies.push(double);
        }
        for op in [C_MOVE,C_USE,C_LAYER,0xb0,0xff,0x00] {
            for len in 0..32usize {
                let mut body=((len+1) as u16).to_le_bytes().to_vec();
                body.push(op);body.extend((0..len).map(|i|(i*31) as u8));
                bodies.push(body);
            }
        }
        for body in bodies {assert_eq!(run(&body,false),run(&body,true),"{body:?}");}
    }

    #[test]
    fn event_buffer_swap_preserves_publish_order_and_transfers_allocation() {
        use crate::net::publish_events;
        fn event(conn:u32)->NetEv{NetEv::Close{conn}}
        fn ids(events:&[NetEv])->Vec<u32>{events.iter().map(|e|match e {
            NetEv::Close{conn}=>*conn,_=>panic!("unexpected event"),
        }).collect()}
        for swap in [false,true] {
            let mut dst=Vec::with_capacity(8);
            let mut src=Vec::with_capacity(32);
            src.extend([event(1),event(2)]);
            let ptr=src.as_ptr();
            publish_events(&mut dst,&mut src,swap);
            if swap{assert_eq!(dst.as_ptr(),ptr);}
            assert!(src.is_empty());
            src.extend([event(3),event(4)]);
            publish_events(&mut dst,&mut src,swap);
            publish_events(&mut dst,&mut src,swap);
            assert_eq!(ids(&dst),vec![1,2,3,4]);
            assert!(src.is_empty());
            dst.clear();src.push(event(5));
            publish_events(&mut dst,&mut src,swap);
            assert_eq!(ids(&dst),vec![5]);
            assert!(src.is_empty());
        }
    }

    fn compare(bytes: &[u8]) {
        let a = tide::udp::parse_data(bytes);
        for fast in [false,true]{
            let b=parse_client_data_mode(bytes,fast);
            assert_eq!(a.is_some(),b.is_some());
            if let (Some(a),Some(b))=(&a,b){
                assert_eq!((a.session,a.ack),(b.session,b.ack));
                assert_eq!(a.rel.len(),b.rel.len());
                assert_eq!(a.rel,b.rel.collect::<Vec<_>>());
            }
        }
    }

    #[test]
    fn borrowed_data_matches_original_parser() {
        use tide::rng::SplitMix64;
        let mut rng = SplitMix64(90);
        for n in [0,1,2,8,64,220] {
            let mut d = Vec::new();
            let at = put_data_header(&mut d,33,55,7,99,0,1);
            set_nrel(&mut d,at,n);
            for seq in 0..n {
                let body: Vec<_> = (0..rng.below(16)).map(|_| rng.below(256) as u8).collect();
                put_rel(&mut d,seq as u32,&body);
            }
            d.extend_from_slice(&[3,0,0x82,0,0,0,0]);
            for end in 0..=d.len() { compare(&d[..end]); }
        }
        for _ in 0..5000 {
            let len = rng.below(200) as usize;
            let mut d: Vec<_> = (0..len).map(|_| rng.below(256) as u8).collect();
            if len >= DATA_HDR {
                d[0] = K_DATA;
                d[19..21].copy_from_slice(&(rng.below(12) as u16).to_le_bytes());
            }
            compare(&d);
        }
        let mut d = Vec::new();
        let at = put_data_header(&mut d,1,1,0,1,0,1);
        set_nrel(&mut d,at,u16::MAX);
        assert!(parse_client_data(&d).is_none());
    }

    #[test]
    fn single_reliable_header_is_decoded_once_with_exact_iterator_length(){
        for size in [0,1,7,15,255,1300,1400,65535]{
            let mut d=Vec::new();
            let at=put_data_header(&mut d,17,91,13,1,0,1);
            set_nrel(&mut d,at,1);
            let body:Vec<u8>=(0..size).map(|i|(i*31) as u8).collect();
            put_rel(&mut d,u32::MAX,&body);
            compare(&d);
            if size>0{compare(&d[..d.len()-1]);}
            d.extend_from_slice(&[0,1,2,3]);
            compare(&d);
            let mut rel=parse_client_data_mode(&d,true).unwrap().rel;
            assert!(matches!(&rel,ReliableIter::Single(_)));
            assert_eq!(rel.len(),1);
            assert_eq!(rel.next(),Some((u32::MAX,body.as_slice())));
            assert_eq!(rel.len(),0);
            assert!(rel.next().is_none());
        }
    }

    #[test]
    fn accept_bytes_match_wire_contract() {
        let nonce = 0x0102030405060708u64;
        let id = 0x12345678u32;
        let mut old = vec![K_ACCEPT];
        old.extend_from_slice(&nonce.to_le_bytes());
        old.extend_from_slice(&id.to_le_bytes());
        assert_eq!(accept_packet(nonce,id).as_slice(),old.as_slice());
    }
}

#[cfg(test)]
mod packing_tests {
    use super::*;

    fn old_state(pk: &mut Packer, records: &[[u8;13]], runs: &[std::ops::Range<usize>], tick: u32) {
        // Write records straight into the final GSO buffer. Each frame stays
        // inside a segment even when reliable data uses part of its capacity.
        let mut spans = runs.iter().cloned();
        let mut next = spans.next();
        while next.is_some() {
            let capacity = pk.room().saturating_sub(9) / 13;
            if capacity == 0 {
                pk.next();
                continue;
            }
            let at = pk.buf.len();
            pk.buf.extend_from_slice(&[0, 0, tide::proto::S_STATE]);
            pk.buf.extend_from_slice(&tick.to_le_bytes());
            pk.buf.extend_from_slice(&[0, 0]);
            let mut count = 0;
            while count < capacity {
                let Some(run) = next.as_mut() else { break };
                let n = run.len().min(capacity - count);
                pk.buf
                    .extend_from_slice(records[run.start..run.start + n].as_flattened());
                run.start += n;
                count += n;
                if run.start == run.end {
                    next = spans.next()
                }
            }
            pk.buf[at..at + 2].copy_from_slice(&(7 + 13 * count as u16).to_le_bytes());
            pk.buf[at + 7..at + 9].copy_from_slice(&(count as u16).to_le_bytes());
        }

    }

    #[test]
    fn fast_ack_frontiers_match_reference_with_duplicate_high_and_stale_acks(){
        let a=ReliableMailbox::new();let b=ReliableMailbox::new();let c=ReliableMailbox::new();
        let mut rng=tide::rng::SplitMix64(291);
        let mut published=1u32;let mut expected=1u32;
        for i in 0..100000 {
            if i%3==0 {published=published.saturating_add(rng.below(8));}
            a.publish_next(published,false);b.publish_next(published,true);c.publish_next(published,true);
            let ack=match i%7{
                0=>0,1=>expected,2=>expected.saturating_sub(1),
                3=>u32::MAX,4=>published,_=>rng.below(published.saturating_add(32)),
            };
            a.acknowledge_mode(ack,false,false);b.acknowledge_mode(ack,true,false);
            c.acknowledge_mode(ack,i%2==0,true);
            expected=expected.max(ack.min(published));
            assert_eq!(a.rx.peer_ack.load(Ordering::Acquire),expected);
            assert_eq!(b.rx.peer_ack.load(Ordering::Acquire),expected);
            assert_eq!(c.rx.peer_ack.load(Ordering::Acquire),expected);
            assert_eq!(b.tx.published_next.load(Ordering::Acquire),published);
        }
        for (mailbox,owner) in [(&b,false),(&c,true)] {
            mailbox.publish_next(u32::MAX,true);mailbox.acknowledge_mode(u32::MAX,true,owner);
            assert_eq!(mailbox.rx.peer_ack.load(Ordering::Acquire),u32::MAX);
            mailbox.acknowledge_mode(1,true,owner);
            assert_eq!(mailbox.rx.peer_ack.load(Ordering::Acquire),u32::MAX);
        }
    }

    #[test]
    fn owned_event_chunks_match_reference_and_preserve_allocation(){
        use tide::proto::{begin,end,S_INFO};
        fn frames(n:usize,len:usize)->Vec<u8>{
            let mut out=Vec::with_capacity(n*(len+3));
            for i in 0..n{
                let at=begin(&mut out,S_INFO);
                out.resize(out.len()+len,i as u8);
                end(&mut out,at);
            }
            out
        }
        for mode in [BodyMode::Vector,BodyMode::Inline,BodyMode::Slab] {
            for transfer in [EventMove::Off,EventMove::Single,EventMove::Shared] {
                for (n,len) in [(0,0),(1,10),(1,128),(2,97),(4,700),(100,13),(1,1400),(100,800)] {
                    for tail in [false,true] {
                        let mut buf=frames(n,len);
                        if tail{buf.push(255);}
                        let mut expected=Vec::new();body_chunks(&buf,mode,|b|expected.push(b.bytes().to_vec()));
                        let ptr=buf.as_ptr();
                        let mut actual=Vec::new();event_chunks(&mut buf,mode,transfer,|b|actual.push(b));
                        assert_eq!(expected,actual.iter().map(|b|b.bytes().to_vec()).collect::<Vec<_>>());
                        if tail||transfer==EventMove::Off{assert!(!buf.is_empty()||n==0);}
                        if !tail&&transfer!=EventMove::Off&&n==1&&len==128{
                            assert!(buf.is_empty());
                            assert_eq!(actual[0].bytes().as_ptr(),ptr);
                            assert!(matches!(&actual[0],Body::Own(_)));
                        }
                        if !tail&&transfer==EventMove::Shared&&n==4&&len==700{
                            assert!(buf.is_empty());
                            assert_eq!(actual[0].bytes().as_ptr(),ptr);
                            assert!(actual.iter().all(|b|matches!(b,Body::VecSlice{..})));
                        }
                    }
                }
            }
        }
        let mut oversized=frames(1,128);
        oversized.reserve(65536);
        let mut result=Vec::new();
        event_chunks(&mut oversized,BodyMode::Vector,EventMove::Shared,|b|result.push(b));
        assert!(!oversized.is_empty());
        assert_eq!(result[0].bytes(),oversized.as_slice());
    }

    #[cfg(all(feature="udp-queue-soa",target_arch="x86_64"))]
    #[test]
    fn avx2_reliable_masks_match_unsigned_wrapping_reference(){
        if !rel_avx2_available(){return;}
        let mut rng=tide::rng::SplitMix64(917);
        for tick in [0,1,4,5,99,0x8000_0000,u32::MAX-4,u32::MAX]{
            let ages=[0,1,2,3,4,5,6,u32::MAX,0x8000_0000,0x7fff_ffff];
            for i in 0..2000 {
                let rows:[RelMeta;4]=std::array::from_fn(|lane|{
                    let sent=if i%11==lane{NEVER}else{
                        tick.wrapping_sub(ages[rng.below(ages.len() as u32) as usize])
                    };
                    RelMeta{seq:rng.below(u32::MAX),sent_tick:sent}
                });
                let mut mask=0;let mut max_age=0;
                for (lane,m) in rows.iter().enumerate(){
                    if rel_quiet(m.sent_tick,tick){
                        mask|=1<<lane;max_age=max_age.max(tick.wrapping_sub(m.sent_tick));
                    }
                }
                assert_eq!(unsafe{rel_masks4(&rows,tick,true)},(mask,max_age));
                assert_eq!(unsafe{rel_masks4(&rows,tick,false)},(mask,0));
            }
        }
    }

    #[test]
    fn lazy_reorder_slot_retains_exact_tree_and_flat_semantics(){
        for flat in [false,true] {
            let mut slot=ReorderSlot::new(flat);
            let mut control=Reorder::new(flat);
            #[cfg(feature="udp-lazy-reorder")]
            assert!(slot.state.is_none());
            for seq in 0..10{assert!(slot.remove(seq).is_none());assert!(slot.lowest().is_none());}
            #[cfg(feature="udp-lazy-reorder")]
            assert!(slot.state.is_none());
            for i in 0..200u32{
                let seq=(i*47)%113+1;
                let body=i.to_le_bytes();
                slot.insert(seq,&body,BodyMode::Inline);
                control.insert(seq,&body,BodyMode::Inline);
                assert_eq!(slot.lowest(),control.lowest());
            }
            #[cfg(feature="udp-lazy-reorder")]
            assert!(slot.state.is_some());
            for seq in 0..120 {
                assert_eq!(slot.remove(seq).map(|b|b.bytes().to_vec()),control.remove(seq).map(|b|b.bytes().to_vec()));
                assert_eq!(slot.lowest(),control.lowest());
            }
            assert!(slot.lowest().is_none());
        }
    }

    #[test]
    fn early_ack_is_diagnostic_only_and_does_not_credit_future_sends(){
        let m=ReliableMailbox::new();
        m.publish_next(4,true);
        m.acknowledge_mode(7,true,true);
        assert_eq!(m.rx.peer_ack.load(Ordering::Acquire),4);
        assert!(!m.clamped(3)&&m.clamped(4)&&m.clamped(6)&&!m.clamped(7));
        m.publish_next(7,true);
        assert_eq!(m.rx.peer_ack.load(Ordering::Acquire),4);
        m.acknowledge_mode(6,true,true);
        assert_eq!(m.rx.peer_ack.load(Ordering::Acquire),6);
        m.acknowledge_mode(11,true,true);
        assert!(!m.clamped(6)&&m.clamped(7)&&!m.clamped(11));
    }

    #[test]
    fn reliable_layout_keeps_writer_frontiers_separate_when_enabled(){
        let m=ReliableMailbox::new();
        let rx=&m.rx as *const RxFrontier as usize;
        let tx=&m.tx as *const TxFrontier as usize;
        if cfg!(feature="udp-mailbox-isolated"){
            assert_eq!(rx%64,0);assert_eq!(tx%64,0);
            assert!(tx-rx>=64);
            assert!(std::mem::align_of::<Session>()>=64);
        }else{
            assert_eq!(tx-rx,std::mem::size_of::<RxFrontier>());
            assert!(std::mem::size_of::<ReliableMailbox>()<=24);
        }
        #[cfg(feature="udp-queue-soa")]
        assert_eq!(std::mem::size_of::<RelMeta>(),8);
    }

    #[test]
    fn reliable_queue_layout_matches_reference_under_wrap_and_churn(){
        let mut q=RelQueue::default();
        let mut control=VecDeque::<(u32,u32,Vec<u8>)>::new();
        let mut rng=tide::rng::SplitMix64(413);
        let mut seq=1u32;
        for i in 0..2000u32{
            let tick=if i<1000{i}else{(u32::MAX-500).wrapping_add(i-1000)};
            for _ in 0..rng.below(6){
                let data:Vec<u8>=(0..rng.below(90)).map(|_|rng.below(256) as u8).collect();
                q.push_back(RelOut{seq,body:Body::copy(&data,BodyMode::Inline),sent_tick:NEVER});
                control.push_back((seq,NEVER,data));seq+=1;
            }
            for _ in 0..rng.below(7){
                let x=q.pop_front();let y=control.pop_front();
                assert_eq!(x.map(|m|(m.seq,m.sent_tick,m.body.bytes().to_vec())),y);
            }
            assert_eq!(q.len(),control.len());
            assert_eq!(q.front_seq(),control.front().map(|m|m.0));
            assert_eq!(q.back_seq(),control.back().map(|m|m.0));
            let skip=(rng.below(16) as usize).min(q.len());
            let quiet=control.iter().skip(skip).all(|m|m.1!=NEVER&&tick.wrapping_sub(m.1)<RESEND_TICKS);
            assert_eq!(q.all_quiet(skip,tick,false),quiet);
            if rel_avx2_available(){assert_eq!(q.all_quiet(skip,tick,true),quiet);}
            let track=i%2==0;
            let (mut expected_wait,mut actual_wait)=(RESEND_TICKS,RESEND_TICKS);
            let mut expected=Vec::new();let mut actual=Vec::new();
            for (s,sent,body) in control.iter_mut().skip(skip){
                let age=tick.wrapping_sub(*sent);
                if *sent!=NEVER&&age<RESEND_TICKS {
                    if track{expected_wait=expected_wait.min(RESEND_TICKS-age);}
                }else{expected.push((*s,body.clone()));*sent=tick;}
            }
            q.emit_due(skip,tick,track,&mut actual_wait,rel_avx2_available()&&i%3!=0,|s,b|actual.push((s,b.to_vec())));
            assert_eq!(actual,expected);assert_eq!(actual_wait,expected_wait);
            assert_eq!(q.iter().map(|(s,t,b)|(s,t,b.bytes().to_vec())).collect::<Vec<_>>(),
                control.iter().cloned().collect::<Vec<_>>());
            if i%17==0{q.clear();control.clear();assert!(q.is_empty());}
        }
    }

    #[test]
    fn whole_ack_clear_matches_prefix_reference(){
        fn make(first:u32,n:usize,mode:BodyMode)->SessState {
            let mut st=SessState{submitted_next:u32::MAX,..Default::default()};
            for i in 0..n {
                let seq=first.wrapping_add(i as u32);
                let data=vec![i as u8;(i*17)%65];
                let body=Body::copy(&data,mode);
                st.out_bytes+=body.bytes().len();
                st.out.push_back(RelOut{seq,body,sent_tick:i as u32});
            }
            st
        }
        for first in [1,100,u32::MAX-20,u32::MAX-2]{
            for n in [0,1,3,4,16,64] {
                for mode in [BodyMode::Vector,BodyMode::Inline,BodyMode::Slab] {
                    let mut a=make(first,n,mode);let mut b=make(first,n,mode);
                    for ack in [0,first,first.saturating_add(1),first.saturating_add(3),
                                first.saturating_add(n as u32),u32::MAX,1,5]{
                        a.acknowledge_mode(ack,false);b.acknowledge_mode(ack,true);
                        assert_eq!(a.out_bytes,b.out_bytes);
                        assert_eq!(a.out.len(),b.out.len());
                        for ((xs,xt,xb),(ys,yt,yb)) in a.out.iter().zip(b.out.iter()) {
                            assert_eq!((xs,xt,xb.bytes()),(ys,yt,yb.bytes()));
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn survey_masks_and_spans_match_reference_at_every_first_frame_split() {
        use crate::view::StateSelection as Item;
        let records: Vec<[u8; 13]> = (0..2304)
            .map(|row|std::array::from_fn(|i| (row * 31 + i * 7) as u8)).collect();
        let hdr = (98, 7, 99, 4);
        let mut tail = [0; 21];
        tail[0] = 19;
        tail[2] = tide::proto::S_TICK_END;
        let mut mixed = vec![Item::default()];
        let masks = [1 << 63, u64::MAX, 0xaaaa_aaaa_aaaa_aaaa, 0x5e9c_d032_4e98_0922,
            0xff00_0000_00ff_0000, 0x8100_0000_00ff_0001, 0x7f, 0];
        for i in 0..32 {
            let base = i * 64;
            mixed.push(Item { base, end:base + 64, bits:masks[i % masks.len()] });
        }
        mixed.push(Item { base:2048, end:2304, bits:0 });
        for len in [0,1,2,3,7,8,9,16,mixed.len()] {
            let items = &mixed[..len];
            let mut runs = Vec::new();
            Item::expand(items, &mut runs);
            let count = Item::count(items);
            for first in 0..=STATE_RECORDS_PER_DGRAM {
                // Start partway through an arena like the queued writer. The
                // reliable body leaves exactly 'first' rows of STATE room.
                let base = if first == STATE_RECORDS_PER_DGRAM { 0 } else { 17 };
                let setup = || {
                    let mut pk = Packer::new(vec![0xfe; base], hdr);
                    if base != 0 {
                        let bytes = DGRAM_MAX - DATA_HDR - REL_HDR - 9 - first * 13;
                        pk.rel(3, &vec![42; bytes]);
                    }
                    pk
                };
                let mut reference = setup();
                old_state(&mut reference, &records, &runs, hdr.2);
                reference.unrel(&tail);
                let expected = reference.finish_from(base);
                let mut pk = setup();
                pk.state_selected(&records, items, hdr.2, count);
                pk.unrel(&tail);
                assert_eq!(pk.finish_from(base), expected, "items={len} first={first}");
                if base == 0 && expected.1 == 1 {
                    let mut pk = setup();
                    assert!(pk.single_state_selection(&records,items,hdr.2,count,&tail));
                    assert_eq!(pk.buf,expected.0);
                }
            }
        }
    }

    #[test]
    fn quiet_single_datagram_packer_matches_reference(){
        use tide::proto::{begin,end,S_TICK_END,S_INFO,Put};
        let hdr=(99,123,77,51);
        let records:Vec<[u8;13]>=(0..300).map(|i|std::array::from_fn(|j|(i*19+j*17) as u8)).collect();
        let mut tail=Vec::new();
        let at=begin(&mut tail,S_TICK_END);
        tail.u32(hdr.2).u32(7).f32(1.).f32(2.).u8(0).u8(0);
        end(&mut tail,at);
        for n in 0..=140 {
            for fragmented in [false,true]{
                let runs=if fragmented {
                    (0..n).flat_map(|i|[2*i..2*i+1,2*i+1..2*i+1]).collect::<Vec<_>>()
                }else{vec![0..n]};
                for reliable in [false,true]{
                    for tail_kind in 0..4 {
                        let mut extra=tail.clone();
                        if tail_kind==1{extra.extend_from_slice(&tail);}
                        else if tail_kind==2{extra[2]=S_INFO;}
                        else if tail_kind==3{extra.clear();}
                        let mut a=Packer::new(Vec::new(),hdr);
                        let mut b=Packer::new(Vec::new(),hdr);
                        if reliable{a.rel(1,&[1,0,S_INFO]);b.rel(1,&[1,0,S_INFO]);}
                        let expected=a.finish_tick_mode(&records,&runs,hdr.2,n,&extra,false,false,false);
                        let actual=b.finish_tick_mode(&records,&runs,hdr.2,n,&extra,false,false,true);
                        assert_eq!(expected,actual,"n={n} fragmented={fragmented} reliable={reliable} tail={tail_kind}");
                    }
                }
            }
        }
    }

    fn selection_fixture(mut n:usize,fragmented:bool)->Vec<crate::view::StateSelection>{
        use crate::view::StateSelection as Item;
        let mut items=vec![Item::default()];
        let mut base=0;
        if fragmented{
            for mask in [0xaaaa_aaaa_aaaa_aaaau64,0xff00_0000_001f_0000,0x8100_0000_00ff_0001,
                         u64::MAX].into_iter().cycle(){
                let used=mask.count_ones() as usize;
                if n<used{break;}
                items.push(Item{base,end:base+64,bits:mask});
                n-=used;
                base+=64;
            }
        }
        items.push(Item{base,end:base+n,bits:0});
        items
    }

    #[test]
    fn planned_selection_parity(){
        use crate::view::StateSelection as Item;
        use tide::proto::{S_TICK_END,S_INFO};
        const FIT:usize=STATE_RECORDS_PER_DGRAM;
        let records:Vec<[u8;13]>=(0..(256*FIT*3)).map(|i|
            std::array::from_fn(|j|((i*17+j*31)%251) as u8)).collect();
        let hdr=(u32::MAX,231,8765,9000);
        let mut tail=vec![0;21];
        tail[0]=19;
        tail[2]=S_TICK_END;
        let duplicate=[&tail[..],&tail[..]].concat();
        let mut max_tail=vec![0;DGRAM_MAX-DATA_HDR];
        max_tail[..2].copy_from_slice(&((DGRAM_MAX-DATA_HDR-2) as u16).to_le_bytes());
        max_tail[2]=S_TICK_END;
        let tails:[&[u8];5]=[&tail,&max_tail,&[],&[1,0,S_INFO],&duplicate];
        // Cover both sides of the GSO boundary, including a final
        // state segment with just enough space for a TICK_END.
        for n in (0..=3*FIT).chain([
            MAX_SEGS*FIT-2,MAX_SEGS*FIT-1,MAX_SEGS*FIT,MAX_SEGS*FIT+1,
            254*FIT,255*FIT-2,255*FIT-1,255*FIT,256*FIT,
        ]){
            for fragmented in [false,true]{
                let items=selection_fixture(n,fragmented);
                assert_eq!(Item::count(&items),n);
                let mut runs=Vec::new();
                Item::expand(&items,&mut runs);
                for reliable in [false,true]{
                    let setup=||{
                        let mut pk=Packer::new(Vec::with_capacity(19),hdr);
                        if reliable{pk.rel(1,&[1,0,S_INFO]);}
                        pk
                    };
                    for (i,extra) in tails.iter().copied().enumerate(){
                        let mut probe=setup();
                        let before=probe.buf.clone();
                        let got=probe.planned_selection_tail(&records,&items,hdr.2,n,extra);
                        let mut size=Size::new();
                        if reliable{size.reliable(3);}
                        let segments=size.finish(n,extra.len());
                        let eligible=!reliable&&n>FIT&&i<2&&segments<=255;
                        assert_eq!(got,eligible.then_some(segments),"n={n} tail={i}");
                        if got.is_none(){assert_eq!(probe.buf,before);}
                        if segments>255{continue;}
                        let mut reference=setup();
                        old_state(&mut reference,&records,&runs,hdr.2);
                        reference.unrel(extra);
                        let expected=reference.finish();
                        for single in [false,true]{
                            let actual=setup().finish_tick_selection_mode(&records,&items,hdr.2,n,extra,single,true);
                            assert_eq!(actual,expected,"n={n} fragmented={fragmented} reliable={reliable} tail={i}");
                        }
                    }
                }
            }
        }
    }

    #[test]
    #[ignore="paired selection packet benchmark, run in release with --nocapture"]
    fn bench_selection_plan(){
        use std::hint::black_box;
        let records:Vec<[u8;13]>=(0..16384).map(|i|
            std::array::from_fn(|j|((i*17+j*31)%251) as u8)).collect();
        let hdr=(u32::MAX,231,8765,9000);
        let mut tail=[0;21];
        tail[0]=19;
        tail[2]=tide::proto::S_TICK_END;
        for n in [64,STATE_RECORDS_PER_DGRAM+1,256,1024,4096]{
            for fragmented in [false,true]{
                let items=selection_fixture(n,fragmented);
                let rounds=3_000_000/n;
                let measure=|planned:bool|{
                    let mut buf=Vec::with_capacity(n*16+2048);
                    let start=std::time::Instant::now();
                    for _ in 0..rounds{
                        buf.clear();
                        let pk=Packer::new(buf,black_box(hdr));
                        let (out,segs)=pk.finish_tick_selection_mode(black_box(&records),black_box(&items),
                            hdr.2,n,black_box(&tail),true,black_box(planned));
                        black_box((&out,segs));
                        buf=out;
                    }
                    start.elapsed().as_nanos() as f64/rounds as f64
                };
                measure(false);
                measure(true);
                let mut samples=[[0.;11];2];
                let mut ratios=[0.;11];
                for i in 0..11{
                    for variant in [i%2,1-i%2]{
                        samples[variant][i]=measure(variant==1);
                    }
                    ratios[i]=samples[1][i]/samples[0][i];
                }
                for row in &mut samples{row.sort_by(f64::total_cmp);}
                ratios.sort_by(f64::total_cmp);
                eprintln!("selection_plan n={n} fragmented={fragmented} baseline_ns={:.1} planned_ns={:.1} paired_change={:+.2}%",
                          samples[0][5],samples[1][5],(ratios[5]-1.)*100.);
            }
        }
    }

    #[test]
    fn planned_owned_packer_matches_reference_and_preserves_fallbacks(){
        use tide::proto::{begin,end,S_TICK_END,S_INFO,Put};
        const FIT:usize=(DGRAM_MAX-DATA_HDR-9)/13;
        let records:Vec<[u8;13]>=(0..(256*FIT+500)).map(|i|
            std::array::from_fn(|j|(i.wrapping_mul(17).wrapping_add(j*31)%251) as u8)).collect();
        let hdr=(u32::MAX,231,8765,9000);
        let mut tail=Vec::new();
        let at=begin(&mut tail,S_TICK_END);
        tail.u32(hdr.2).u32(7).f32(1.).f32(2.).u8(0).u8(0);
        end(&mut tail,at);
        for n in [0,1,FIT-1,FIT,FIT+1,2*FIT-1,2*FIT,2*FIT+1,MAX_SEGS*FIT,MAX_SEGS*FIT+1,254*FIT,255*FIT,256*FIT]{
            for fragmented in [false,true]{
                let runs=if fragmented {
                    let mut runs=Vec::new();let mut start=0;let mut left=n;
                    while left>0{
                        let k=(1+start%31).min(left);
                        runs.push(start..start+k);runs.push(start+k..start+k);
                        start+=k;left-=k;
                    }
                    runs
                }else{vec![0..n]};
                for reliable in [false,true]{
                    for tail_kind in [0,1,2]{
                        let mut extra=tail.clone();
                        if tail_kind==1{extra.extend_from_slice(&tail);}
                        else if tail_kind==2{extra[2]=S_INFO;}
                        let mut old=Packer::new(Vec::new(),hdr);
                        let mut new=Packer::new(Vec::with_capacity(19),hdr);
                        if reliable{old.rel(1,&[1,0,S_INFO]);new.rel(1,&[1,0,S_INFO]);}
                        let mut layout=Size::new();
                        if reliable{layout.reliable(3);}
                        // Tails with two frames can straddle segments. At
                        // the limit, verify explicit rejection, never a u8 wrap.
                        if layout.finish(n,extra.len())>255{
                            assert!(n>=255*FIT);
                            continue
                        }
                        let (expected,segs)=old.finish_tick(&records,&runs,hdr.2,n,&extra,false,false);
                        let (actual,got)=new.finish_tick(&records,&runs,hdr.2,n,&extra,true,true);
                        assert_eq!(got,segs);
                        assert_eq!(actual,expected,"n={n} reliable={reliable} fragmented={fragmented} tail={tail_kind}");
                    }
                }
            }
        }
    }

    #[test]
    fn exact_state_headers_match_previous_packer() {
        use tide::rng::SplitMix64;
        use tide::proto::{begin,end,S_INFO,S_TICK_END,Put};
        let mut rng = SplitMix64(189);
        let records: Vec<[u8;13]> = (0..16000).map(|_| std::array::from_fn(|_|rng.below(256) as u8)).collect();
        for trial in 0..400 {
            let tick = rng.below(u32::MAX);
            let hdr = (1,2,tick,4);
            let mut reference = Packer::new(Vec::new(),hdr);
            let mut actual = Packer::new(Vec::new(),hdr);
            let mut direct=Packer::new(Vec::new(),hdr);
            let mut expected_header = Vec::new();
            put_data_header(&mut expected_header,1,2,tick,4,0,0);
            assert_eq!(actual.buf,expected_header);
            for seq in 0..rng.below(8) {
                let mut body = Vec::new();
                let at = begin(&mut body,S_INFO);
                body.u32(seq);
                body.extend((0..rng.below(200)).map(|_|rng.below(256) as u8));
                end(&mut body,at);
                actual.rel(seq,&body);
                direct.rel(seq,&body);
                reference.rel(seq,&body);
            }
            let mut runs = Vec::new();
            let mut pos = 0;
            let limit = if trial % 10 == 0 {16000} else {rng.below(1800) as usize};
            while pos < limit {
                let len = (1 + rng.below(230) as usize).min(limit-pos);
                runs.push(pos..pos+len);
                pos += len + rng.below(25) as usize;
            }
            old_state(&mut reference,&records,&runs,tick);
            actual.state(&records,&runs,tick);
            direct.state_counted(&records,&runs,tick,runs.iter().map(|r|r.len()).sum(),true);
            let mut tail=Vec::new();
            let at=begin(&mut tail,S_TICK_END);
            tail.u32(tick).u32(0).f32(0.).f32(0.).u8(0).u8(0);
            end(&mut tail,at);
            reference.unrel(&tail);
            actual.unrel(&tail);
            direct.unrel(&tail);
            let expected=reference.finish();
            assert_eq!(actual.finish(),expected,"safe trial {trial}");
            assert_eq!(direct.finish(),expected,"direct trial {trial}");
        }
    }

    #[cfg(target_os="linux")]
    #[cfg(target_os="linux")]
    #[test]
    fn inline_compact_pool_covers_multi_port_batches_and_releases_owners(){
        assert_eq!(local_compact_limit(0,64,true),BATCH);
        assert_eq!(local_compact_limit(16,32,true),512);
        assert_eq!(local_compact_limit(16,64,true),1024);
        assert_eq!(local_compact_limit(usize::MAX,usize::MAX,true),2048);
        assert_eq!(local_compact_limit(16,64,false),BATCH);
        let rows=Arc::new(vec![[0;13];300]);
        let runs=[0..300];let tail=[1,0,tide::proto::S_TICK_END];
        let layout=scatter::Layout::new(300,&runs,&tail).unwrap();
        let mut tx=Tx::default();
        let limit=local_compact_limit(16,64,true);
        let mut live=Vec::new();
        for _ in 0..limit+17{
            let mut plan=Box::<scatter::CompactPlan>::default();
            plan.fill((1,2,3,4),layout,&rows,&runs,&tail);
            live.push(plan);
        }
        assert_eq!(Arc::strong_count(&rows),limit+18);
        for plan in live{tx.keep_local_compact(plan,limit);}
        assert_eq!(tx.compact.len(),limit);
        assert_eq!(Arc::strong_count(&rows),1);
        let mut plan=tx.compact.pop().unwrap();
        let ptr=&*plan as *const scatter::CompactPlan;
        plan.fill((9,8,7,6),layout,&rows,&runs,&tail);
        let expected=Packer::new(Vec::new(),(9,8,7,6))
            .finish_tick_mode(&rows,&runs,7,300,&tail,false,false,false).0;
        assert_eq!(plan.materialize(),expected);
        tx.keep_local_compact(plan,limit);
        assert_eq!(Arc::strong_count(&rows),1);
        assert_eq!(&**tx.compact.last().unwrap() as *const scatter::CompactPlan,ptr);
    }

    #[test]
    fn compact_plan_pool_bounds_and_reuses_boxes_without_snapshot_refs(){
        let mut pool=RecyclePool::new(4096);
        let rows=Arc::new(vec![[0;13];300]);
        let runs=[0..300];
        let mut tail=vec![19,0,tide::proto::S_TICK_END];tail.resize(21,0);
        let layout=scatter::Layout::new(300,&runs,&tail).unwrap();
        let mut plan=Box::<scatter::CompactPlan>::default();
        let ptr=&*plan as *const scatter::CompactPlan;
        plan.fill((1,2,3,4),layout,&rows,&runs,&tail);
        assert_eq!(Arc::strong_count(&rows),2);
        pool.keep_compact(plan);
        assert_eq!(Arc::strong_count(&rows),1);
        let mut local=Vec::new();
        pool.refill_compact(&mut local);
        let mut plan=local.pop().unwrap();
        assert_eq!(&*plan as *const scatter::CompactPlan,ptr);
        plan.fill((9,8,7,6),layout,&rows,&runs,&tail);
        pool.keep_compact(plan);
        for _ in 0..MAX_RECYCLED_PLANS+17{pool.keep_compact(Box::default());}
        assert_eq!(pool.compact.len(),MAX_RECYCLED_PLANS);
        assert_eq!(Arc::strong_count(&rows),1);
        pool.refill_compact(&mut local);
        assert_eq!(local.len(),BATCH);
        assert_eq!(pool.compact.len(),MAX_RECYCLED_PLANS-BATCH);
    }

    #[test]
    fn dirty_socket_mask_matches_reference_after_full_and_partial_flushes(){
        // Model pushes, immediate full-batch flushes, empty flushes
        // and final ordered flush across the bitmap boundary.
        let mut rng=tide::rng::SplitMix64(625);
        for ports in [1usize,16,32,63,64,65,129]{
            let mut counts=vec![0usize;ports];
            let mut dirty=DirtySockets::default();
            for step in 0..10000{
                let sock=rng.below(ports as u32) as usize;
                if step%11==0{
                    counts[sock]=0;dirty.clear(sock);
                }else{
                    counts[sock]+=1;dirty.mark(sock);
                    if counts[sock]==BATCH{counts[sock]=0;dirty.clear(sock);}
                }
                let reference:Vec<_>=counts.iter().enumerate().filter(|(_,n)|**n!=0).map(|(i,_)|i).collect();
                assert_eq!(DirtySockets(dirty.0).collect::<Vec<_>>(),
                    reference.iter().copied().filter(|&i|i<64).collect::<Vec<_>>());
                if step%97==0{
                    let selected=if ports<=64{dirty.take_marked().collect::<Vec<_>>()}else{reference.clone()};
                    assert_eq!(selected,reference);
                    for i in selected{counts[i]=0;dirty.clear(i);}
                    assert_eq!(dirty.0,0);
                }
            }
        }
    }

    #[test]
    fn nonblocking_recycle_skips_busy_cache_without_retaining_values(){
        use std::sync::atomic::AtomicUsize;
        struct DropMark<'a>(&'a AtomicUsize);
        impl Drop for DropMark<'_>{
            fn drop(&mut self){self.0.fetch_add(1,Ordering::Relaxed);}
        }
        let lock=Mutex::new(0usize);
        let drops=AtomicUsize::new(0);
        let guard=lock.lock().unwrap();
        let marker=DropMark(&drops);
        assert!(!recycle_with(&lock,true,move|value|{
            *value+=1;drop(marker);
        }));
        assert_eq!(drops.load(Ordering::Relaxed),1);
        assert_eq!(*guard,0);drop(guard);
        for nonblocking in [false,true]{
            assert!(recycle_with(&lock,nonblocking,|value|*value+=1));
        }
        assert_eq!(*lock.lock().unwrap(),2);
    }

    #[test]
    fn adaptive_quantum_is_bounded_and_yields_to_new_lanes(){
        let mode=RingQuantum::Adaptive;
        assert_eq!(mode.limit(false,u64::MAX),4);
        for bits in [0u64,1,3,7,15,u64::MAX]{
            let expected=match bits.count_ones(){1=>16,2=>8,_=>4};
            assert_eq!(mode.limit(true,bits),expected);
            for n in [4,8,16]{assert_eq!(RingQuantum::Fixed(n).limit(true,bits),n);}
        }
        for fused in [false,true]{
            let wake=RingWake{sparse:true,fused,..RingWake::default()};
            let (mut p,mut c,progress)=spsc::channel_mode(32,true);
            for seq in 0..20{assert!(p.try_push(seq).is_ok());}
            wake.publish_lane(0,true);
            let snapshot=wake.take_ready();
            assert_eq!(mode.limit(true,snapshot),16);
            assert!(!wake.other_ready(0));
            let mut count=0;
            let quantum=mode.limit(true,snapshot);
            let mut last=0;
            while count<quantum{
                last=c.consume_owned_four(true,|seq|assert!(seq>=count&&seq<count+4));
                count+=last;
                wake.publish_lane(1,true);
                if last<4||wake.other_ready(0){break;}
            }
            assert_eq!(count,4);assert_eq!(last,4);
            assert_eq!(wake.take_ready(),1<<1);
            // Carry the busy lane; remaining work is neither dropped
            // nor prematurely completed by the adaptive yield.
            assert!(!progress.drained());
            while c.consume_owned_four(true,|seq|{assert_eq!(seq,count);count+=1;})!=0{}
            assert_eq!(count,20);assert!(progress.drained());
            wake.arm();
            assert!(!wake.other_ready(0));wake.disarm();
        }
    }

    #[test]
    fn wake_layout_keeps_atomic_alignment(){
        let arm=std::mem::offset_of!(RingWake,armed);
        let ready=std::mem::offset_of!(RingWake,ready);
        assert_eq!(ready%std::mem::align_of::<AtomicU64>(),0);
        #[cfg(feature="udp-wake-isolated")]
        {
            assert_eq!(arm%128,0);assert_eq!(ready%128,0);
            assert!(arm.abs_diff(ready)>=128);
            assert!(std::mem::align_of::<RingWake>()>=128);
        }
        #[cfg(not(feature="udp-wake-isolated"))]
        {
            let _=arm;
            assert_eq!(std::mem::size_of::<WakeArm>(),std::mem::size_of::<AtomicBool>());
            assert_eq!(std::mem::size_of::<WakeReady>(),std::mem::size_of::<AtomicU64>());
        }
    }

    #[test]
    fn fused_ready_arm_preserves_marks_and_barrier_wakes(){
        let wake=RingWake{sparse:true,fused:true,..RingWake::default()};
        wake.publish_lane(1,true);wake.arm();
        assert!(wake.has_ready());
        assert_eq!(wake.take_ready(),1<<1);
        assert_eq!(wake.ready.load(Ordering::Acquire),RingWake::ARM);
        wake.disarm();assert!(!wake.has_ready());
        wake.arm();wake.publish_lane(62,true);wake.publish_lane(3,true);
        assert!(wake.has_ready());
        wake.notify(true); // explicit tick-barrier wake clears arm only
        assert_eq!(wake.ready.load(Ordering::Acquire),(1u64<<62)|(1<<3));
        wake.disarm();
        assert_eq!(wake.take_ready(),(1u64<<62)|(1<<3));
        let wake=Arc::new(RingWake{sparse:true,fused:true,..RingWake::default()});
        let worker=wake.clone();
        let (ready_tx,ready_rx)=std::sync::mpsc::sync_channel(0);
        let (done_tx,done_rx)=std::sync::mpsc::sync_channel(0);
        let thread=std::thread::spawn(move||{
            worker.thread.set(std::thread::current()).unwrap();
            for lane in 0..63{
                worker.arm();
                assert!(!worker.has_ready());
                ready_tx.send(()).unwrap();
                let deadline=Instant::now()+Duration::from_secs(2);
                while !worker.has_ready(){
                    assert!(Instant::now()<deadline,"fused ready wake timeout");
                    std::thread::park_timeout(Duration::from_millis(10));
                }
                worker.disarm();
                assert_eq!(worker.take_ready(),1u64<<lane);
                done_tx.send(()).unwrap();
            }
        });
        for lane in 0..63{
            ready_rx.recv_timeout(Duration::from_secs(2)).unwrap();
            wake.publish_lane(lane,true);
            done_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        }
        thread.join().unwrap();
    }

    #[test]
    fn coalesced_ready_epochs_and_retry_notifications(){
        let wake=RingWake{sparse:true,coalesce:true,..RingWake::default()};
        wake.arm();
        wake.publish_lane(2,true);
        assert!(!wake.armed.load(Ordering::Acquire));
        // Model arm while a previous epoch is still pending. The
        // recheck observes work, so a repeated notifier is unnecessary.
        wake.arm();
        wake.publish_lane(2,true);
        wake.publish_lane(5,true);
        assert!(wake.armed.load(Ordering::Acquire));
        assert!(wake.has_ready());
        wake.disarm();
        assert_eq!(wake.take_ready(),(1<<2)|(1<<5));
        wake.arm();
        assert!(!wake.has_ready());
        wake.publish_lane(1,true);
        assert!(!wake.armed.load(Ordering::Acquire));
        assert_eq!(wake.take_ready(),1<<1);
        for stride in [1usize,2,8,32,64,1024]{
            let mut retry=RingRetry::default();
            for n in 0..4097{assert_eq!(retry.notify_due(stride),n%stride==0);}
        }
    }

    #[test]
    fn sparse_ready_snapshot_keeps_new_marks_and_full_quantum_carry(){
        let wake=RingWake{sparse:true,..RingWake::default()};
        let mut pairs:Vec<_>=(0..8).map(|_|spsc::channel_mode(16,true)).collect();
        for index in [6usize,2]{
            for seq in 0..9{
                assert!(pairs[index].0.try_push((index,seq)).is_ok());
                wake.publish_lane(index,true);
            }
        }
        let mut carry=0u64;
        let mut seen=Vec::new();
        for round in 0..6{
            let ready=wake.take_ready()|std::mem::take(&mut carry);
            if round==0{
                assert_eq!(ready,(1<<2)|(1<<6));
                // Publish after the exchange to both a selected lane
                // and an initially absent lane. Neither bit may vanish.
                assert!(pairs[2].0.try_push((2,9)).is_ok());
                wake.publish_lane(2,true);
                assert!(pairs[0].0.try_push((0,0)).is_ok());
                wake.publish_lane(0,true);
            }
            for index in DirtySockets(ready){
                let count=pairs[index].1.consume_owned_four(true,|x|seen.push(x));
                if count==4{carry|=1u64<<index;}
            }
            if round==0{assert_eq!(wake.ready.load(Ordering::Acquire),(1<<2)|1);}
        }
        assert_eq!(seen.iter().filter(|x|x.0==2).map(|x|x.1).collect::<Vec<_>>(),(0..10).collect::<Vec<_>>());
        assert_eq!(seen.iter().filter(|x|x.0==6).map(|x|x.1).collect::<Vec<_>>(),(0..9).collect::<Vec<_>>());
        assert_eq!(seen.iter().filter(|x|x.0==0).count(),1);
        assert!(pairs.iter().all(|(_,_,p)|p.drained()));
        assert!(!wake.has_ready());assert_eq!(carry,0);
        wake.arm();assert!(!wake.has_ready());
        assert!(pairs[7].0.try_push((7,0)).is_ok());
        wake.publish_lane(7,true);
        assert!(!wake.armed.load(Ordering::Acquire));
        assert!(wake.has_ready());
        wake.disarm();
        assert_eq!(wake.take_ready(),1<<7);
        assert!(pairs[7].1.consume(|x|assert_eq!(x,(7,0))));
    }

    #[test]
    fn round_drain_waits_for_completion_on_every_lane_and_sender(){
        use std::cell::Cell;
        // Simulate independently finishing lanes; repeated checks must
        // retire only those completed through their captured target.
        let mut pending=vec![
            DrainTarget{sender:0,lane:0,target:4},
            DrainTarget{sender:0,lane:1,target:9},
            DrainTarget{sender:1,lane:0,target:3},
        ];
        let polls=Cell::new([0usize;3]);
        let notifications=Cell::new([0usize;2]);
        drain_rounds(&mut pending,|p|{
            let index=if p.sender==0{p.lane}else{2};
            let mut n=polls.get();n[index]+=1;polls.set(n);
            n[index]>=p.target
        },|sender|{
            let mut n=notifications.get();n[sender]+=1;notifications.set(n);
        });
        assert!(pending.is_empty());
        assert_eq!(polls.get(),[4,9,3]);
        assert!(notifications.get().into_iter().all(|n|n>=1&&n<9));
    }
    #[test]
    fn ring_wake_gate_handles_publication_before_and_after_arm(){
        // Deterministic race-order cases plus a two-thread handshake.
        let wake=RingWake::default();
        let (mut p,mut c,progress)=spsc::channel_mode(8,true);
        assert!(p.try_push(1).is_ok());
        wake.notify(true);wake.arm();
        assert!(c.has_work());wake.disarm();
        assert!(c.consume(|x|assert_eq!(x,1)));assert!(progress.drained());
        wake.arm();assert!(!c.has_work());
        assert!(p.try_push(2).is_ok());
        wake.notify(true);
        assert!(!wake.armed.load(Ordering::Acquire));
        assert!(c.has_work());wake.disarm();
        assert!(c.consume(|x|assert_eq!(x,2)));assert!(progress.drained());
        let wake=Arc::new(RingWake::default());
        let (mut p,mut c,progress)=spsc::channel_mode(8,true);
        let (armed_rx_tx,armed_rx)=std::sync::mpsc::sync_channel(0);
        let (done_tx,done_rx)=std::sync::mpsc::sync_channel(0);
        let other=wake.clone();
        let worker=std::thread::spawn(move||{
            other.thread.set(std::thread::current()).unwrap();
            for expected in 0..100usize{
                other.arm();
                assert!(!c.has_work());
                armed_rx_tx.send(()).unwrap();
                // A retained unpark token is sufficient even if the
                // producer notifies before the actual park call.
                let until=Instant::now()+Duration::from_secs(2);
                while !c.has_work(){
                    assert!(Instant::now()<until,"lost ring notification");
                    std::thread::park_timeout(Duration::from_millis(10));
                }
                other.disarm();
                assert!(c.consume(|x|assert_eq!(x,expected)));
                done_tx.send(()).unwrap();
            }
        });
        for x in 0..100usize{
            armed_rx.recv_timeout(Duration::from_secs(2)).unwrap();
            assert!(p.try_push(x).is_ok());wake.notify(true);
            done_rx.recv_timeout(Duration::from_secs(2)).unwrap();
            assert!(progress.drained());
        }
        worker.join().unwrap();
    }

    #[test]
    fn staged_recycling_matches_reference_admission_and_keeps_rejections(){
        let addr="127.0.0.1:7000".parse().unwrap();
        fn batch(addr:SocketAddr,sizes:&[usize])->Vec<Out>{
            let mut q=Vec::with_capacity(BATCH);
            for &size in sizes{
                q.push(Out::new(0,test_send_address(addr),PacketBuf::Own(Vec::with_capacity(size)),1));
            }
            q
        }
        for limit in [0,1024,4096,65536]{
            let mut a=RecyclePool::new(limit);
            let mut b=RecyclePool::new(limit);
            for _ in 0..MAX_RECYCLED_BATCHES+3{
                let q=batch(addr,&[1024,2048,4096,512]);
                let ptr=q.as_ptr();
                let mut prepared=PreparedRecycle::new(q,false);
                assert_eq!(prepared.buffer_count,4);
                assert!(prepared.batch.as_ref().unwrap().is_empty());
                let before=b.buffers.len();
                b.accept_prepared(&mut prepared);
                a.give(batch(addr,&[1024,2048,4096,512]));
                assert_eq!(a.bytes,b.bytes);
                assert_eq!(a.buffers.iter().map(Vec::capacity).collect::<Vec<_>>(),
                    b.buffers.iter().map(Vec::capacity).collect::<Vec<_>>());
                assert_eq!(a.batches.len(),b.batches.len());
                if let Some(q)=&prepared.batch{
                    assert_eq!(q.as_ptr(),ptr);
                    assert_eq!(b.batches.len(),MAX_RECYCLED_BATCHES);
                }else{
                    assert_eq!(b.batches.last().unwrap().as_ptr(),ptr);
                }
                assert_eq!(prepared.buffers.iter().flatten().count()+b.buffers.len()-before,4);
            }
        }
        // Two shared chunks: only the last Arc owner returns the
        // allocation, even though the chunks themselves are disjoint.
        let mut q=Vec::with_capacity(BATCH);
        let data=Arc::new(vec![0u8;2048]);let ptr=data.as_ptr();
        for start in [0,1024]{
            q.push(Out::new(0,test_send_address(addr),PacketBuf::Shared{bytes:data.clone(),range:start..start+1024},1));
        }
        drop(data);
        let prepared=PreparedRecycle::new(q,false);
        assert_eq!(prepared.buffer_count,1);
        assert_eq!(prepared.buffers[0].as_ref().unwrap().as_ptr(),ptr);
    }

    #[test]
    fn class_lookup_and_occupancy_match_reference_during_churn(){
        let mut local=SizePool::default();
        let mut reference:[Vec<usize>;CLASS_COUNT]=std::array::from_fn(|_|Vec::new());
        let mut bytes=0usize;
        let mut rng=tide::rng::SplitMix64(702);
        for step in 0..12000{
            let i=rng.below(CLASS_COUNT as u32) as usize;
            let cap=1usize<<(CLASS_MIN_LOG as usize+i);
            if step%3!=0{
                let buf=Vec::with_capacity(cap);
                let actual=buf.capacity();
                local.give(buf);
                if reference[i].len()<CLASS_LIMIT&&actual<=LOCAL_CLASS_BUDGET-bytes{
                    reference[i].push(actual);bytes+=actual;
                }
            }else{
                let expected=(i..=(i+1).min(CLASS_COUNT-1)).find_map(|j|reference[j].pop());
                let actual=local.take_class(i).map(|buf|buf.capacity());
                assert_eq!(actual,expected);
                if let Some(cap)=expected{bytes-=cap;}
            }
            assert_eq!(local.bytes,bytes);
            #[cfg(feature="udp-class-bitmap")]
            assert_eq!(local.occupied,reference.iter().enumerate().filter(|(_,bin)|!bin.is_empty())
                .fold(0u16,|mask,(j,_)|mask|(1u16<<j)));
        }
        let mut shared=SharedClasses::default();
        for i in (0..CLASS_COUNT).step_by(2){
            shared.push(i,Vec::with_capacity(1usize<<(CLASS_MIN_LOG as usize+i)));
        }
        #[cfg(feature="udp-class-bitmap")]
        assert_eq!(ClassBits(shared.occupied).collect::<Vec<_>>(),(0..CLASS_COUNT).step_by(2).collect::<Vec<_>>());
        for i in 0..CLASS_COUNT{
            assert_eq!(shared.pop(i).is_some(),i%2==0);
        }
        assert_eq!(shared.count,0);
        #[cfg(feature="udp-class-bitmap")]
        assert_eq!(shared.occupied,0);
    }

    #[cfg(not(feature="udp-reverse-compact"))]
    #[test]
    fn reverse_recycling_bounds_capacity_and_returns_original_owners(){
        let addr="127.0.0.1:7000".parse().unwrap();
        fn batch(addr:SocketAddr)->Vec<Out>{
            let mut q=Vec::with_capacity(BATCH);
            for cap in [2048,4096,8192,524289]{
                q.push(Out::new(0,test_send_address(addr),PacketBuf::Own(Vec::with_capacity(cap)),1));
            }
            q
        }
        let mut q=batch(addr);
        let q_ptr=q.as_ptr();
        let buf_ptr=q[0].buf.bytes().as_ptr();
        // Make byte-slice pointers refer to actual nonempty storage.
        if let PacketBuf::Own(v)=&mut q[0].buf{v.push(7);}
        let mut record=PreparedRecycle::new(q,false);
        let batch_cost=BATCH*std::mem::size_of::<Out>();
        assert!(record.limit_retained(batch_cost+2048+4096,true));
        assert_eq!(record.retained_capacity(),batch_cost+2048+4096);
        assert_eq!(record.batch.as_ref().unwrap().as_ptr(),q_ptr);
        assert_eq!(record.buffers[0].as_ref().unwrap().as_ptr(),buf_ptr);
        assert!(record.buffers[2].is_none()&&record.buffers[3].is_none());
        let (back,mut front,_)=spsc::channel_mode(2,true);
        let mut returned=ReverseSender{tx:back,budget:batch_cost+8192};
        assert!(returned.tx.try_push(record).is_ok());
        assert!(returned.offer(batch(addr),false,true));
        // Optional return loss on full is safe; both existing records
        // remain accessible and no forward payload is involved.
        assert!(!returned.offer(batch(addr),false,true));
        let mut local=Tx::default();
        assert_eq!(front.consume_burst(4,|r|{
            assert!(r.retained_capacity()<=batch_cost+8192);
            local.accept_return(r,true,2);
        }),2);
        assert!(local.sizes.bytes<=LOCAL_CLASS_BUDGET);
        assert_eq!(local.empty_batches.len(),2);
        assert_eq!(local.empty_batches[0].as_ptr(),q_ptr);
        assert!(local.sizes.bins.iter().flatten().any(|v|v.as_ptr()==buf_ptr));
        assert!(!front.has_work());
        drop(front);
        assert!(!returned.offer(batch(addr),false,true));
        let mut record=PreparedRecycle::new(batch(addr),false);
        assert!(!record.limit_retained(0,true));
        assert_eq!(record.retained_capacity(),0);
    }

    #[test]
    fn exact_packet_reuse_is_bounded_and_shares_the_worker_budget(){
        let mut pool=SizePool::default();
        assert!(pool.take_wire(0).is_none()&&pool.take_wire(WIRE_SEGS+1).is_none());
        for n in 1..=WIRE_SEGS{
            let mut packet=vec![123;n*DGRAM_MAX];
            packet.truncate(17);
            let ptr=packet.as_ptr();
            pool.give_wire(packet);
            assert!(pool.take_wire(n+1).is_none());
            let borrowed=pool.take_wire(n).unwrap();
            assert!(borrowed.is_empty());
            assert_eq!(borrowed.as_ptr(),ptr);
            assert_eq!(borrowed.capacity(),n*DGRAM_MAX);
            assert_eq!(pool.bytes,0);
        }
        for n in 1..=WIRE_SEGS{
            let slots=if n==1{16*BATCH}else{CLASS_LIMIT};
            for _ in 0..=slots{pool.give_wire(Vec::with_capacity(n*DGRAM_MAX));}
            assert!(pool.wire[n-1].len()<=slots);
        }
        assert_eq!(pool.wire[0].len(),16*BATCH);
        assert!(pool.bytes<=LOCAL_CLASS_BUDGET/2);
        for _ in 0..CLASS_LIMIT{pool.give(Vec::with_capacity(1<<CLASS_MAX_LOG));}
        assert!(pool.bytes<=LOCAL_CLASS_BUDGET);
        for n in 1..=WIRE_SEGS{
            while let Some(buf)=pool.take_wire(n){assert_eq!(buf.capacity(),n*DGRAM_MAX);}
        }
        assert_eq!(pool.bytes,pool.bins.iter().flatten().map(Vec::capacity).sum::<usize>());
    }

    #[test]
    fn inline_sampling_tracks_real_batches_only_when_enabled(){
        PROBE_SEQ.with(|n|n.set(0));
        assert!(sample_inline(false,8).is_none());
        assert!(sample_inline(true,0).is_none());
        for i in 0..=4096{
            let sample=sample_inline(true,23);
            assert_eq!(sample.is_some(),i%4096==0);
            if let Some((queued,started,n))=sample{
                assert_eq!(queued,started);
                assert_eq!(n,23);
            }
        }
    }

    #[test]
    fn compact_reverse_record_reuses_batch_and_bounds_every_owner(){
        let addr="127.0.0.1:7000".parse().unwrap();
        let mut q=Vec::with_capacity(BATCH);
        let shared=Arc::new(vec![7u8;2048]);
        let shared_ptr=shared.as_ptr();
        for start in [0,1024]{
            q.push(Out::new(0,test_send_address(addr),PacketBuf::Shared{bytes:shared.clone(),range:start..start+1024},1));
        }
        drop(shared);
        for cap in [4096,8192,524289]{
            q.push(Out::new(0,test_send_address(addr),PacketBuf::Own(Vec::with_capacity(cap)),1));
        }
        let session=delivery_tests::session();
        q[1].receipt=Some(Receipt::Single(session.clone(),1));
        q[2].receipt=Some(flight(&session,2,0,1,SequenceIndex::default()));
        q[2].accepted();
        let ptr=q.as_ptr();
        let batch_cost=q.capacity()*std::mem::size_of::<Out>();
        let record=CompactReturn::new(q,batch_cost+6144,false,true).unwrap();
        assert!(record.batch.iter().all(|out|out.receipt.is_none()));
        assert_eq!(Arc::strong_count(&session),1);
        assert_eq!(record.batch.as_ptr(),ptr);
        assert_eq!(record.batch.len(),2);
        assert_eq!(record.retained_capacity(),batch_cost+6144);
        assert!(matches!(&record.batch[0].buf,PacketBuf::Own(v) if v.is_empty()&&v.as_ptr()==shared_ptr));
        let mut local=Tx::default();
        local.accept_compact_return(record,true,1);
        assert_eq!(local.empty_batches[0].as_ptr(),ptr);
        assert!(local.empty_batches[0].is_empty());
        assert_eq!(local.sizes.bytes,6144);
        assert!(local.sizes.bins.iter().flatten().any(|v|v.as_ptr()==shared_ptr));
        assert!(CompactReturn::new(Vec::with_capacity(BATCH),0,false,true).is_none());
        assert!(CompactReturn::new(Vec::with_capacity(2*BATCH+1),usize::MAX,false,true).is_none());
    }

    #[test]
    fn selected_reverse_record_round_trip_and_full_close(){
        let addr="127.0.0.1:7000".parse().unwrap();
        for mode in [spsc::CacheSync::Tracked,spsc::CacheSync::Untracked,spsc::CacheSync::Burst]{
            let (back,mut front)=spsc::cache_channel(2,true);
            let mut returned=ReverseSender{tx:back,budget:1<<20};
            let make=||{
                let mut q=Vec::with_capacity(BATCH);
                q.push(Out::new(0,test_send_address(addr),PacketBuf::Own(Vec::with_capacity(2048)),1));
                q
            };
            let first=make();let ptr=first.as_ptr();
            assert!(returned.offer(first,false,true));
            assert!(returned.offer(make(),false,true));
            assert!(!returned.offer(make(),false,true));
            let mut local=Tx::default();
            assert_eq!(front.consume_four(mode,|r|local.accept_reverse(r,true,2)),2);
            assert_eq!(local.sizes.bytes,4096);
            assert_eq!(local.empty_batches[0].as_ptr(),ptr);
            assert_eq!(front.consume_four(mode,|_|panic!("empty return lane")),0);
            drop(front);
            assert!(!returned.offer(make(),false,true));
        }
    }

    #[test]
    fn reverse_return_respects_local_cache_limits(){
        let addr="127.0.0.1:7000".parse().unwrap();
        for classified in [false,true]{
            let mut local=Tx::default();
            for _ in 0..300{
                let mut q=Vec::with_capacity(BATCH);
                q.push(Out::new(0,test_send_address(addr),PacketBuf::Own(Vec::with_capacity(2048)),1));
                let mut record=PreparedRecycle::new(q,false);
                assert!(record.limit_retained(1<<20,classified));
                local.accept_return(record,classified,4);
            }
            assert_eq!(local.empty_batches.len(),4);
            if classified{
                assert!(local.pool.is_empty());
                assert_eq!(local.sizes.bins[0].len(),CLASS_LIMIT);
                assert_eq!(local.sizes.bytes,CLASS_LIMIT*2048);
            }else{assert_eq!(local.pool.len(),256);}
        }
    }

    #[test]
    fn lane_recycle_identity_survives_reverse_endpoint_claims(){
        let lanes=5;
        let mut available=Vec::new();
        let mut consumers=Vec::new();
        let mut pools=Vec::new();
        for lane in 0..lanes{
            let (p,c,_)=spsc::channel_mode(8,true);
            available.push((lane,p));consumers.push(c);
            pools.push(Mutex::new(RecyclePool::with_classes(RECYCLE_BUDGET/lanes,true)));
        }
        let mut owners=Vec::new();
        for expected in (0..lanes).rev(){
            let (lane,mut p)=available.pop().unwrap();
            assert_eq!(lane,expected);
            let mut q=Vec::<Out>::with_capacity(BATCH);
            let addr="127.0.0.1:7000".parse().unwrap();
            q.push(Out::new(0,test_send_address(addr),PacketBuf::Own(Vec::with_capacity(2048)),1));
            let ptr=q.as_ptr();
            assert!(p.try_push(q).is_ok());
            owners.push((lane,ptr,p));
        }
        for (lane,c) in consumers.iter_mut().enumerate(){
            assert!(c.consume(|q|pools[lane].lock().unwrap().give(q)));
        }
        for (lane,ptr,_p) in owners{
            let mut pool=pools[lane].lock().unwrap();
            let batch=pool.batch().unwrap();
            assert_eq!(batch.as_ptr(),ptr);
            assert_eq!(pool.bytes,2048);
            assert!(pool.batch().is_none());
        }
        assert!(pools.iter().map(|p|p.lock().unwrap().limit).sum::<usize>()<=RECYCLE_BUDGET);
    }

    #[test]
    fn shared_class_refill_only_moves_eligible_capacity_and_keeps_budgets(){
        let mut pool=RecyclePool::with_classes(64<<20,true);
        let mut expected_bytes=0;
        for cap in [512usize,2048,3072,4096,6144,8192,16384,524288,524289]{
            for _ in 0..4{
                let buf=Vec::with_capacity(cap);
                if pool.can_keep(buf.capacity()){
                    expected_bytes+=buf.capacity();
                    pool.keep_buffer(buf);
                }
            }
        }
        assert_eq!(pool.bytes,expected_bytes);
        assert_eq!(pool.classes.as_ref().unwrap().count,28);
        assert!(pool.buffers.is_empty());
        let mut local=SizePool::default();
        for (need,limit) in [(4095,1),(8192,8),(2000,32),(524288,4)]{
            let i=SizePool::request_class(need).unwrap();
            assert!(local.prepare_refill(need,limit));
            let shared_before=pool.bytes;let local_before=local.bytes;
            let before=pool.classes.as_ref().unwrap().count;
            let counts:[usize;CLASS_COUNT]=std::array::from_fn(|j|local.bins[j].len());
            let moved=pool.refill_sizes(&mut local,need,limit);
            assert!(moved<=limit);
            assert_eq!(pool.classes.as_ref().unwrap().count,before-moved);
            assert_eq!(shared_before-pool.bytes,local.bytes-local_before);
            for j in 0..CLASS_COUNT{
                if j!=i&&j!=(i+1).min(CLASS_COUNT-1){assert_eq!(local.bins[j].len(),counts[j]);}
                assert!(local.bins[j].len()<=CLASS_LIMIT);
                for buf in &local.bins[j]{assert_eq!(SizePool::capacity_class(buf.capacity()),Some(j));}
            }
            assert!(local.bytes<=LOCAL_CLASS_BUDGET);
            if let Some(buf)=local.take(need){assert!(buf.capacity()>=need);assert!(buf.is_empty());}
        }
        let bytes=pool.bytes;
        assert!(!local.prepare_refill(524289,8));
        assert_eq!(pool.refill_sizes(&mut local,524289,8),0);
        assert_eq!(pool.bytes,bytes);
        assert_eq!(pool.bytes,pool.classes.as_ref().unwrap().bins.iter().flatten().map(Vec::capacity).sum::<usize>());
        assert_eq!(local.bytes,local.bins.iter().flatten().map(Vec::capacity).sum::<usize>());
    }

    #[test]
    fn shared_class_staging_and_rejected_capacity_are_exact(){
        let addr="127.0.0.1:7000".parse().unwrap();
        let mut pool=RecyclePool::with_classes(8192,true);
        let mut q=Vec::with_capacity(BATCH);
        for cap in [1024,2048,4096,8192,2048]{
            q.push(Out::new(0,test_send_address(addr),PacketBuf::Own(Vec::with_capacity(cap)),1));
        }
        let mut prepared=PreparedRecycle::new(q,false);
        pool.accept_prepared(&mut prepared);
        assert_eq!(pool.bytes,8192);
        assert_eq!(pool.classes.as_ref().unwrap().count,3);
        assert_eq!(prepared.buffers.iter().flatten().map(Vec::capacity).collect::<Vec<_>>(),vec![1024,8192]);
        let mut local=SizePool::default();
        assert!(local.prepare_refill(2048,8));
        assert_eq!(pool.refill_sizes(&mut local,2048,8),3);
        assert_eq!(pool.bytes,0);assert_eq!(pool.classes.as_ref().unwrap().count,0);
        assert_eq!(local.bytes,8192);
        assert_eq!(local.take(2048).unwrap().capacity(),2048);
    }

    #[test]
    fn local_batch_refill_is_bounded_and_preserves_pop_order(){
        let mut pool=RecyclePool::new(0);
        let mut order=Vec::new();
        for _ in 0..MAX_RECYCLED_BATCHES{
            let q=Vec::<Out>::with_capacity(BATCH);
            order.push(q.as_ptr());pool.batches.push(q);
        }
        for limit in [1,4,8,16,16,16,16]{
            let mut local=Vec::with_capacity(limit);
            let expected=limit.min(order.len());
            pool.refill_batches(&mut local,limit);
            assert_eq!(local.len(),expected);
            while let Some(q)=local.pop(){
                assert!(q.is_empty());assert_eq!(q.as_ptr(),order.pop().unwrap());
            }
            assert_eq!(pool.batches.len(),order.len());
        }
        assert!(pool.batches.is_empty());
    }

    #[test]
    fn sharded_recycle_retains_only_bounded_capacity_and_reuses_batch() {
        let mut pool=RecyclePool::new(4096);
        let addr="127.0.0.1:7000".parse().unwrap();
        let mut batch=Vec::with_capacity(BATCH);
        for size in [1024,2048,4096] {
            batch.push(Out::new(0,test_send_address(addr),PacketBuf::Own(Vec::with_capacity(size)),1));
        }
        let ptr=batch.as_ptr();
        pool.give(batch);
        assert_eq!(pool.bytes,3072);
        let reused=pool.batch().unwrap();
        assert_eq!(reused.as_ptr(),ptr);assert!(reused.is_empty());
        let mut local=Vec::new();pool.refill(&mut local);
        assert_eq!(local.len(),2);assert_eq!(pool.bytes,0);
        assert!(pool.buffers.is_empty());
    }

    #[test]
    fn reliable_storage_preserves_chunk_bytes_and_partial_acks() {
        let mut buf=Vec::new();
        for n in [1usize,7,21,22,1000,299,12,1280,20,3] {
            buf.extend_from_slice(&(n as u16).to_le_bytes());
            buf.extend((0..n).map(|i|(i%251) as u8));
        }
        // A malformed trailing frame was ignored by the original splitter.
        buf.extend_from_slice(&[200,0,12]);
        let mut expected=Vec::new();
        split_frames(&buf,|c|expected.push(c.to_vec()));
        for mode in [BodyMode::Vector,BodyMode::Inline,BodyMode::Slab] {
            let mut state=SessState{submitted_next:u32::MAX,..Default::default()};
            body_chunks(&buf,mode,|body|{
                state.out_bytes+=body.bytes().len();
                let seq=state.out.len() as u32+1;
                state.out.push_back(RelOut{seq,body,sent_tick:NEVER});
            });
            assert_eq!(state.out.len(),expected.len());
            for ((_,_,body),c) in state.out.iter().zip(&expected){assert_eq!(body.bytes(),c.as_slice());}
            for i in 0..expected.len() {
                state.acknowledge(i as u32+2);
                assert_eq!(state.out_bytes,expected[i+1..].iter().map(Vec::len).sum::<usize>());
                for ((_,_,body),c) in state.out.iter().zip(&expected[i+1..]) {assert_eq!(body.bytes(),c.as_slice());}
            }
        }
        for n in 0..=INLINE_BODY+1 {
            let data=vec![37;n];
            let body=Body::copy(&data,BodyMode::Inline);
            assert_eq!(body.bytes(),&data);
            assert_eq!(matches!(body,Body::Inline{..}),n<=INLINE_BODY);
        }
    }

    #[test]
    fn flat_reorder_matches_tree_limit_duplicates_and_release_order() {
        let (mut tree,mut flat)=(Reorder::new(false),Reorder::new(true));
        for i in 0..100u32 {
            let seq=(i*73)%97+1;
            let data=[i as u8;15];
            tree.insert(seq,&data,BodyMode::Vector);
            flat.insert(seq,&data,BodyMode::Inline);
            // Duplicates must retain the first accepted body.
            tree.insert(seq,&[255],BodyMode::Vector);
            flat.insert(seq,&[255],BodyMode::Inline);
        }
        for seq in 0..100u32 {
            let a=tree.remove(seq);let b=flat.remove(seq);
            assert_eq!(a.as_ref().map(Body::bytes),b.as_ref().map(Body::bytes));
        }
        for seq in (1..=64u32).rev() {
            tree.insert(seq,&seq.to_le_bytes(),BodyMode::Slab);
            flat.insert(seq,&seq.to_le_bytes(),BodyMode::Slab);
        }
        for seq in 1..=64 {
            assert_eq!(tree.remove(seq).unwrap().bytes(),flat.remove(seq).unwrap().bytes());
        }
    }

    #[test]
    fn direct_receive_index_checks_full_address_and_cookie_under_collisions_and_reuse() {
        fn local(addr:SocketAddr,id:u32,conn:u32)->Local {
            Local{s:Arc::new(Session{snapshot:AtomicU32::new(0),id,addr,#[cfg(all(target_os="linux",feature="udp-native-address"))] native_addr:NativeAddress::new(addr),sock:0,kill:AtomicBool::new(false),
                st:Mutex::new(SessState::default()),mailbox:ReliableMailbox::new(),kill_notice:None}),
                conn,nonce:0,last_rx:Instant::now(),idle_check:None,msgs:1,bytes:11,rate_epoch:0,rx:None}
        }
        for mode in [RxIndexMode::Direct,RxIndexMode::Tagged,RxIndexMode::Tagged4] {
        let mut control=RxSessions::new(RxIndexMode::Hash);
        let mut direct=RxSessions::new(mode);
        let addresses:Vec<SocketAddr>=(10000..10100).map(|port|SocketAddr::from(([127,0,0,1],port))).collect();
        let id=|i:usize|1+((i as u32)<<13); // deliberately one cache bucket
        for (i,&a) in addresses.iter().enumerate(){
            control.insert(a,local(a,id(i),i as u32));direct.insert(a,local(a,id(i),i as u32));
        }
        for i in (0..addresses.len()).step_by(3){
            let a=addresses[i];
            assert_eq!(direct.remove(&a).unwrap().conn,control.remove(&a).unwrap().conn);
        }
        for (i,a) in addresses.iter().enumerate(){
            for cookie in [id(i),id((i+1)%100),0,u32::MAX] {
                assert_eq!(direct.data(a,cookie).map(|l|l.conn),control.data(a,cookie).map(|l|l.conn));
            }
            if i%3==0 {
                control.insert(*a,local(*a,7,900+i as u32));
                direct.insert(*a,local(*a,7,900+i as u32));
            }
        }
        control.reset_limits();direct.reset_limits();
        for (i,a) in addresses.iter().enumerate(){
            let cookie=if i%3==0{7}else{id(i)};
            for map in [&mut control,&mut direct] {
                let l=map.data(a,cookie).unwrap();assert_eq!((l.msgs,l.bytes),(0,0));
                if i%2==0{l.s.kill.store(true,Ordering::Relaxed);}
            }
        }
        let (mut a,mut b)=(Vec::new(),Vec::new());
        let now=Instant::now();control.dead(now,&mut a);direct.dead(now,&mut b);
        a.sort_unstable();b.sort_unstable();assert_eq!(a,b);
        let v6:SocketAddr="[::1]:10000".parse().unwrap();
        direct.insert(v6,local(v6,7,321));
        assert_eq!(direct.data(&v6,7).unwrap().conn,321);
        assert_ne!(direct.data(&addresses[0],7).unwrap().conn,321);
        // Same cookie and port on distinct addresses, IPv4-mapped IPv6,
        // and IPv6 scope/flow differences must remain distinct.
        let extra=[
            SocketAddr::from(([127,0,0,2],10000)),
            SocketAddr::from(([192,0,2,10],10000)),
            "[::ffff:127.0.0.1]:10000".parse().unwrap(),
            SocketAddr::V6(std::net::SocketAddrV6::new("fe80::1".parse().unwrap(),10000,1,2)),
            SocketAddr::V6(std::net::SocketAddrV6::new("fe80::1".parse().unwrap(),10000,1,3)),
            SocketAddr::V6(std::net::SocketAddrV6::new("fe80::1".parse().unwrap(),10000,2,2)),
        ];
        control.insert(v6,local(v6,7,321));
        for (i,&addr) in extra.iter().enumerate(){
            direct.insert(addr,local(addr,7,2000+i as u32));
            control.insert(addr,local(addr,7,2000+i as u32));
        }
        let mut keys=addresses.clone();keys.extend(extra);keys.push(v6);
        let mut rng=tide::rng::SplitMix64(703);
        for i in 0..10000u32{
            let addr=keys[rng.below(keys.len() as u32) as usize];
            if i%7==0{
                assert_eq!(direct.remove(&addr).map(|l|l.conn),control.remove(&addr).map(|l|l.conn));
                direct.insert(addr,local(addr,7,i+3000));
                control.insert(addr,local(addr,7,i+3000));
            }
            let cookie=if i%5==0{9}else{7};
            assert_eq!(direct.data(&addr,cookie).map(|l|l.conn),control.data(&addr,cookie).map(|l|l.conn),
                "mode={mode:?} step={i}");
        }
        }
    }

    #[test]
    fn four_way_tags_retain_colliding_identities_and_update_exact_row(){
        assert_eq!(std::mem::size_of::<RxTag>(),16);
        let mut c=TaggedCache::new(4);
        let addresses:Vec<_>=(0..5).map(|i|SocketAddr::from(([127,0,0,1],1000+i))).collect();
        for (i,a) in addresses[..4].iter().enumerate(){c.remember(a,7,i);}
        for (i,a) in addresses[..4].iter().enumerate(){assert_eq!(c.hit(a,7),Some(i));}
        assert_eq!(c.hit(&addresses[0],9),None);
        c.remember(&addresses[2],7,99);
        assert_eq!(c.hit(&addresses[2],7),Some(99));
        c.invalidate(&addresses[2],7,99);
        assert_eq!(c.hit(&addresses[2],7),None);
        c.remember(&addresses[4],7,12);
        assert_eq!(c.hit(&addresses[4],7),Some(12));
        assert_eq!(c.hit(&addresses[0],7),Some(0));
        c.remember(&addresses[2],7,14);
        assert_eq!(c.hit(&addresses[2],7),Some(14));
        assert_eq!(c.tags.iter().filter(|t|t.row!=EMPTY_RX_TAG).count(),4);
    }

    #[test]
    fn idle_index_matches_scan_for_refresh_expiry_kill_and_reconnect() {
        for direct in [RxIndexMode::Hash,RxIndexMode::Direct,RxIndexMode::Tagged,RxIndexMode::Tagged4] {
            let origin=Instant::now();
            let mut sessions=RxSessions::new(direct);
            let mut index=IdleIndex::default();
            let mut dead=Vec::new();
            let mut reference=Vec::new();
            for i in 0..256u32 {
                let addr=SocketAddr::from(([127,0,0,1],10000+i as u16));
                let last_rx=origin+Duration::from_millis(i as u64);
                let check=index.schedule(addr,last_rx);
                sessions.insert(addr,Local{
                    s:Arc::new(Session{snapshot:AtomicU32::new(0),id:i*2+1,addr,#[cfg(all(target_os="linux",feature="udp-native-address"))] native_addr:NativeAddress::new(addr),sock:0,kill:AtomicBool::new(false),
                        st:Mutex::new(SessState::default()),mailbox:ReliableMailbox::new(),
                        kill_notice:Some(KillNotice{conn:i,queue:index.kills.clone()})}),
                    conn:i,nonce:0,last_rx,idle_check:Some(check),msgs:0,bytes:0,rate_epoch:0,rx:None,
                });
            }
            // Remove one live session, queue a stale external request,
            // then reconnect at the same address with a distinct conn.
            let reused=SocketAddr::from(([127,0,0,1],10000));
            let old=sessions.remove(&reused).unwrap();
            index.remove(reused,old.idle_check);
            old.s.request_kill();old.s.request_kill();
            let check=index.schedule(reused,origin);
            sessions.insert(reused,Local{
                s:Arc::new(Session{snapshot:AtomicU32::new(0),id:999,addr:reused,#[cfg(all(target_os="linux",feature="udp-native-address"))] native_addr:NativeAddress::new(reused),sock:0,kill:AtomicBool::new(false),
                    st:Mutex::new(SessState::default()),mailbox:ReliableMailbox::new(),
                    kill_notice:Some(KillNotice{conn:999,queue:index.kills.clone()})}),
                conn:999,nonce:0,last_rx:origin,idle_check:Some(check),msgs:0,bytes:0,rate_epoch:0,rx:None,
            });
            for step in 0..240u64 {
                let now=origin+Duration::from_millis(step*50);
                for i in 1..256u32 {
                    let addr=SocketAddr::from(([127,0,0,1],10000+i as u16));
                    if let Some(l)=sessions.get_mut(&addr) {
                        if l.last_rx<=now && i%3==0 && step%5==0{l.last_rx=now;}
                        if i%11==0&&step==20{l.s.request_kill();l.s.request_kill();}
                    }
                }
                // The first few artificial sweeps precede some join
                // timestamps. Instant subtraction saturates; the index
                // must still never expire a future timestamp.
                sessions.dead(now,&mut reference);
                index.collect(&mut sessions,now,&mut dead);
                dead.sort_unstable();dead.dedup();reference.sort_unstable();
                assert_eq!(dead,reference,"direct={direct:?} step={step}");
                for addr in dead.drain(..) {
                    let l=sessions.remove(&addr).unwrap();index.remove(addr,l.idle_check);
                }
                reference.clear();
                let count=match &sessions{RxSessions::Hash(m)=>m.len(),RxSessions::Direct(m)=>m.rows.len()};
                assert_eq!(index.deadlines.len(),count);
                if step==100{assert!(sessions.get(&reused).is_some(),"exact 5s boundary");}
                if step==101{assert!(sessions.get(&reused).is_none());}
            }
        }
    }

    #[test]
    fn quiet_certificate_empty_deadline_ack_gap_and_wrap(){
        let mut q=QuietTx::default();
        let mut st=SessState{next_seq:7,submitted_next:7,..Default::default()};
        assert_eq!(q.resume(1,||panic!("invalid certificate read ACK")),None);
        q.record(QuietMode::Empty,&st,None,1,true);
        assert_eq!(q.resume(2,||panic!("empty queue read ACK")),Some(7));
        assert_eq!(q.resume(4,||0),None); // missing publication
        let body=Body::copy(&[1,2,3],BodyMode::Inline);
        st.out_bytes=3;
        st.out.push_back(RelOut{seq:6,body,sent_tick:10});
        st.resend.record(10,RESEND_TICKS);
        q.record(QuietMode::Deadline,&st,Some(6),10,true);
        assert_eq!(q.resume(11,||6),Some(7));
        assert_eq!(q.resume(12,||7),None); // ACK changed
        q.record(QuietMode::Deadline,&st,Some(6),10,true);
        for tick in 11..15{assert_eq!(q.resume(tick,||6),Some(7));}
        assert_eq!(q.resume(15,||6),None); // exact resend boundary
        q.record(QuietMode::Empty,&st,Some(6),10,true);
        assert_eq!(q.resume(11,||6),None);
        st.resend.record(20,0);
        q.record(QuietMode::Deadline,&st,Some(6),20,true);
        assert_eq!(q.resume(21,||6),None);
        st.out.clear();st.out_bytes=0;
        q.record(QuietMode::Empty,&st,None,NEVER,true);
        assert_eq!(q.resume(0,||panic!("empty queue read ACK")),Some(7));
        q.invalidate();
        assert_eq!(q.resume(1,||0),None);
    }

    #[test]
    fn quiet_certificate_matches_reference_reliable_queue_under_loss_and_churn(){
        for mode in [QuietMode::Empty,QuietMode::Deadline]{
            let mut q=QuietTx::default();
            let mut a=SessState{next_seq:1,submitted_next:1,..Default::default()};
            let mut b=SessState{next_seq:1,submitted_next:1,..Default::default()};
            let mut rng=tide::rng::SplitMix64(0x81a4);
            let mut ack=1;
            let mut tick=NEVER-100;
            let mut skipped=0;
            let mut empty_hits=0;
            let mut deadline_hits=0;
            for _ in 0..20_000{
                tick=tick.wrapping_add(if rng.below(11)==0{2}else{1});
                if rng.below(6)==0{ack=a.next_seq;}
                let new=if rng.below(13)==0{rng.below(4)+1}else{0};
                let mut expected=Vec::new();
                a.acknowledge_mode(ack,false);
                for _ in 0..new{
                    let seq=a.next_seq;a.next_seq+=1;
                    let bytes=seq.to_le_bytes();
                    let body=Body::copy(&bytes,BodyMode::Inline);
                    a.out_bytes+=bytes.len();
                    a.out.push_back(RelOut{seq,body,sent_tick:NEVER});
                }
                let mut wait=RESEND_TICKS;
                a.out.emit_due(0,tick,true,&mut wait,false,|seq,bytes|expected.push((seq,bytes.to_vec())));
                a.submitted_next=a.next_seq;
                a.resend.record(tick,wait);
                let mut actual=Vec::new();
                let empty=b.out.is_empty();
                let hit=if new==0{q.resume(tick,||ack)}else{None};
                if let Some(next)=hit{
                    assert_eq!(next,b.next_seq);
                    assert_eq!(next,a.next_seq);
                    skipped+=1;
                    if empty{empty_hits+=1;}else{deadline_hits+=1;}
                    assert!(b.out.all_quiet(0,tick,false));
                }else{
                    q.invalidate();
                    b.acknowledge_mode(ack,true);
                    let old_len=b.out.len();
                    let remaining=b.resend.remaining(tick);
                    let skip=if remaining>0{old_len}else{0};
                    let mut wait=if skip>0{remaining}else{RESEND_TICKS};
                    for _ in 0..new{
                        let seq=b.next_seq;b.next_seq+=1;
                        let bytes=seq.to_le_bytes();
                        let body=Body::copy(&bytes,BodyMode::Inline);
                        b.out_bytes+=bytes.len();
                        b.out.push_back(RelOut{seq,body,sent_tick:NEVER});
                    }
                    b.out.emit_due(skip,tick,true,&mut wait,false,|seq,bytes|actual.push((seq,bytes.to_vec())));
                    b.submitted_next=b.next_seq;
                    b.resend.record(tick,wait);
                    q.record(mode,&b,Some(ack),tick,true);
                }
                assert_eq!(expected,actual,"mode={mode:?} tick={tick}");
                assert_eq!(a.next_seq,b.next_seq);
                assert_eq!(a.out_bytes,b.out_bytes);
                assert_eq!(a.out.iter().map(|(s,t,b)|(s,t,b.bytes().to_vec())).collect::<Vec<_>>(),
                           b.out.iter().map(|(s,t,b)|(s,t,b.bytes().to_vec())).collect::<Vec<_>>());
            }
            assert!(skipped>0&&empty_hits>0);
            if mode==QuietMode::Deadline{assert!(deadline_hits>0);}
        }
    }

    #[test]
    fn quiet_scatter_wait_matches_full_scan_with_wrap_and_ack_removal(){
        let mut q=RelQueue::default();
        let mut rng=tide::rng::SplitMix64(0x7719);
        for tick in [0,1,4,5,100,NEVER-4,NEVER-1,NEVER]{
            for _ in 0..400{
                q.clear();
                for seq in 0..24{
                    let sent=if rng.below(9)==0{NEVER}
                        else{tick.wrapping_sub(rng.below(8))};
                    q.push_back(RelOut{seq,sent_tick:sent,
                        body:Body::copy(&seq.to_le_bytes(),BodyMode::Inline)});
                }
                for _ in 0..rng.below(8){q.pop_front();}
                for skip in 0..=q.len()+1{
                    let mut expected=Some(RESEND_TICKS);
                    for (_,sent,_) in q.iter().skip(skip){
                        if !rel_quiet(sent,tick){expected=None;break;}
                        expected=expected.map(|w|w.min(RESEND_TICKS-tick.wrapping_sub(sent)));
                    }
                    assert_eq!(q.quiet_wait(skip,tick,false,true),expected);
                    assert_eq!(q.quiet_wait(skip,tick,false,false).is_some(),expected.is_some());
                    if rel_avx2_available(){
                        assert_eq!(q.quiet_wait(skip,tick,true,true),expected);
                        assert_eq!(q.quiet_wait(skip,tick,true,false).is_some(),expected.is_some());
                    }
                }
            }
        }
    }

    #[test]
    fn resend_hint_skips_only_not_due_prefix() {
        // Model queue mutation, varying tick gaps, ACKs and newly assigned
        // messages using the production deadline arithmetic.
        let mut original:VecDeque<(u32,u32)>=VecDeque::new();
        let mut indexed=original.clone();
        let mut hint=ResendHint::default();
        let mut rng=tide::rng::SplitMix64(745);
        let mut tick=u32::MAX-30;
        let mut seq=1u32;
        for _ in 0..20_000 {
            tick=tick.wrapping_add(rng.below(8));
            let remove=(rng.below(12) as usize).min(original.len());
            original.drain(..remove);indexed.drain(..remove);
            let rem=hint.remaining(tick);
            let skip=if rem>0{indexed.len()}else{0};
            let mut wait=if skip>0{rem}else{RESEND_TICKS};
            for _ in 0..rng.below(12) {
                original.push_back((seq,NEVER));indexed.push_back((seq,NEVER));seq+=1;
            }
            let mut expected=Vec::new();
            for (seq,sent) in &mut original {
                if *sent==NEVER||tick.wrapping_sub(*sent)>=RESEND_TICKS {
                    expected.push(*seq);*sent=tick;
                }
            }
            let mut actual=Vec::new();
            for (seq,sent) in indexed.iter_mut().skip(skip) {
                let age=tick.wrapping_sub(*sent);
                if *sent!=NEVER&&age<RESEND_TICKS {
                    wait=wait.min(RESEND_TICKS-age);continue;
                }
                actual.push(*seq);*sent=tick;
            }
            hint.record(tick,wait);
            assert_eq!(actual,expected);
            assert_eq!(indexed,original);
        }
    }

    #[test]
    fn shared_gso_slices_keep_bytes_and_recycle_once() {
        let len = MAX_SEGS * DGRAM_MAX * 2 + 123;
        let v: Vec<u8> = (0..len).map(|i| (i%251) as u8).collect();
        let ptr = v.as_ptr();
        let bytes = Arc::new(v);
        let stride = MAX_SEGS * DGRAM_MAX;
        let mut chunks = Vec::new();
        for start in (0..len).step_by(stride) {
            let end = (start+stride).min(len);
            chunks.push(PacketBuf::Shared {bytes:bytes.clone(),range:start..end});
        }
        assert!(Arc::into_inner(bytes).is_none());
        let mut at=0;
        let mut recovered=None;
        for chunk in chunks {
            let slice=chunk.bytes();
            assert_eq!(slice.as_ptr(),ptr.wrapping_add(at));
            assert!(slice.iter().enumerate().all(|(i,&b)| b==((at+i)%251) as u8));
            at+=slice.len();
            if let Some(buf)=chunk.recycle() { assert!(recovered.is_none()); recovered=Some(buf); }
        }
        assert_eq!(at,len);
        let v=recovered.expect("last owner recovers allocation");
        assert_eq!(v.as_ptr(),ptr);
        assert_eq!(v.len(),len);
    }
    #[test]
    fn owned_reliable_common_prefix_matches_general_packer_at_boundaries(){
        use tide::proto::{begin,end,Put,S_TICK_END};
        let records:Vec<[u8;13]>=(0..630usize).map(|i|
            std::array::from_fn(|j|((i*37+j*19)%251) as u8)).collect();
        let hdr=(7u32,19u32,77u32,31u32);
        let mut tail=Vec::new();
        let at=begin(&mut tail,S_TICK_END);
        tail.u32(hdr.2).u32(91).f32(100.25).f32(101.75).u8(0).u8(0);
        end(&mut tail,at);
        for total in [104usize,105,106,210,420,421,526] {
            for common in [64usize,104,105,106,210,420]{
                if common>total{continue;}
                let source=records[..common].as_flattened().to_vec();
                // Test an already coalesced run, a split through common
                // rows, and an empty run preceding the shared prefix.
                let variants=[
                    vec![0..total],
                    vec![0..common/2,common/2..total],
                    vec![0..0,0..total],
                ];
                for runs in variants{
                    for rel_len in [3usize,24,1280]{
                        let body=vec![0x6au8;rel_len];
                        let mut old=Packer::new(Vec::new(),hdr);
                        let mut new=Packer::new(Vec::new(),hdr);
                        old.rel(5,&body);
                        new.rel(5,&body);
                        let (a,a_segs)=old.finish_tick(&records,&runs,hdr.2,total,&tail,true,true);
                        let (b,b_segs)=new.finish_tick_prefixed(&records,&runs,hdr.2,total,
                            &tail,true,true,Some(&source));
                        assert_eq!(b_segs,a_segs,"total={total} common={common} rel={rel_len}");
                        assert_eq!(b,a,"total={total} common={common} rel={rel_len}");
                    }
                }
            }
        }
    }


}
