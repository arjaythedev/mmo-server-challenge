//! Networking: one acceptor thread hands sockets round-robin to N IO threads.
//! Each IO thread runs its own mio (epoll/kqueue) loop, parses frames into
//! `CMsg`s for the game thread, and flushes per-connection output buffers
//! that the game thread fills once per tick.

use mio::net::{TcpListener, TcpStream};
use mio::{Events, Interest, Poll, Token, Waker};
use std::collections::VecDeque;
use std::io::{ErrorKind, IoSlice, Read, Write};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tide::proto::{for_each_frame, parse_client, CMsg};

/// Drop a client whose unsent backlog exceeds this (it can't keep up).
pub const MAX_BACKLOG: usize = 512 << 10;
/// Drop a client that sends more than this many bytes between two ticks.
pub const MAX_BYTES_PER_TICK: usize = 256 << 10;
/// Drop a client that sends more than this many packets between two ticks.
pub const MAX_MSGS_PER_TICK: u32 = 256;
const WAKER: Token = Token(usize::MAX);
const READ_CHUNK: usize = 16 * 1024;

/// One piece of a connection's output: bytes only this client gets, or the
/// tick's broadcast bytes, shared by every client without copying.
/// What the game thread queues for one connection, plus spare buffers the IO
/// thread hands back so the game thread doesn't allocate every tick.
#[derive(Default)]
pub struct Outbox {
    pub segs: Vec<Vec<u8>>,
    pub bytes: usize,
    pub spare: Vec<Vec<u8>>,
}

impl Outbox {
    pub fn push_own(&mut self, v: Vec<u8>) {
        self.bytes += v.len();
        self.segs.push(v);
    }
    /// An empty buffer to fill next tick (recycled when possible).
    pub fn take_spare(&mut self) -> Vec<u8> {
        self.spare.pop().unwrap_or_default()
    }
}

/// Shared between the game thread (fills `out`) and the IO thread (drains it).
pub struct ConnShared {
    pub out: Mutex<Outbox>,
    pub kill: AtomicBool,
}

/// A connected client, over either transport.
#[derive(Clone)]
pub enum Peer {
    Tcp(Arc<ConnShared>),
    Udp(Arc<crate::udp::Session>),
}

impl Peer {
    /// Ask the IO layer to drop this client.
    pub fn kill(&self) {
        match self {
            Peer::Tcp(c) => c.kill.store(true, Ordering::Relaxed),
            Peer::Udp(s) => s.request_kill(),
        }
    }
}

pub enum NetEv {
    Open { conn: u32, shared: Peer },
    Msg { conn: u32, msg: CMsg },
    Close { conn: u32 },
}

// A bounded number of owned batches, not a bounded number of events.
// On saturation append to the final batch rather than drop or reorder.
const MAX_INBOX_BATCHES:usize=64;
const MAX_INBOX_SPARE_EVENTS:usize=32768;
const MAX_INBOX_SPARE_BATCH:usize=8192;

pub(crate) fn publish_events(dst:&mut Vec<NetEv>,src:&mut Vec<NetEv>,swap:bool) {
    if src.is_empty(){return;}
    if swap&&dst.is_empty(){std::mem::swap(dst,src);}
    else{dst.append(src);}
}

pub(crate) enum Inbox {
    Flat(Vec<NetEv>),
    Batches{limit:usize,pending:Vec<Vec<NetEv>>,spare:Vec<Vec<NetEv>>,spare_events:usize},
}
impl Inbox {
    fn configured()->Self {
        static LIMIT:std::sync::OnceLock<usize>=std::sync::OnceLock::new();
        let limit=*LIMIT.get_or_init(||{
            let v=std::env::var("TIDE_RX_INBOX_BATCHES").as_deref().unwrap_or("0")
                .parse::<usize>().expect("TIDE_RX_INBOX_BATCHES integer");
            assert!(v==0||(2..=MAX_INBOX_BATCHES).contains(&v),
                "TIDE_RX_INBOX_BATCHES must be 0 or 2..=64");
            v
        });
        Self::new(limit)
    }
    fn new(limit:usize)->Self {
        if limit==0{Self::Flat(Vec::new())}
        else{
            assert!((2..=MAX_INBOX_BATCHES).contains(&limit));
            Self::Batches{limit,pending:Vec::with_capacity(limit),spare:Vec::new(),spare_events:0}
        }
    }
    pub(crate) fn publish(&mut self,src:&mut Vec<NetEv>,swap:bool) {
        if src.is_empty(){return;}
        match self {
            Self::Flat(dst)=>publish_events(dst,src,swap),
            Self::Batches{limit,pending,spare,spare_events}=>{
                if pending.len()<*limit {
                    let empty=spare.pop().unwrap_or_default();
                    debug_assert!(empty.is_empty());
                    *spare_events-=empty.capacity();
                    pending.push(std::mem::replace(src,empty));
                }else{
                    pending.last_mut().expect("nonzero batch limit").append(src);
                }
            }
        }
    }
    // The world returns drained vectors from its preceding tick under
    // the same lock used to take the current tick. No additional lock,
    // no extra publication boundary, and no work on live event payloads.
    pub(crate) fn take(&mut self,flat:&mut Vec<NetEv>,batches:&mut Vec<Vec<NetEv>>) {
        debug_assert!(flat.is_empty());
        match self {
            Self::Flat(dst)=>{
                debug_assert!(batches.is_empty());
                std::mem::swap(dst,flat);
            }
            Self::Batches{limit,pending,spare,spare_events}=>{
                // Retained capacity is updated exactly on every pop
                // and accepted push. Avoid rescanning all spare Vec
                // descriptors under the ingress mutex every tick.
                debug_assert_eq!(*spare_events,spare.iter().map(Vec::capacity).sum::<usize>());
                for batch in batches.drain(..) {
                    debug_assert!(batch.is_empty());
                    let cap=batch.capacity();
                    if cap!=0&&cap<=MAX_INBOX_SPARE_BATCH
                        &&spare.len()<*limit&&cap<=MAX_INBOX_SPARE_EVENTS-*spare_events {
                        *spare_events+=cap;
                        spare.push(batch);
                    }
                }
                debug_assert_eq!(*spare_events,spare.iter().map(Vec::capacity).sum::<usize>());
                std::mem::swap(pending,batches);
            }
        }
    }
}

pub struct IoHandle {
    pub(crate) inbox: Mutex<Inbox>,
    newconns: Mutex<Vec<TcpStream>>,
    flush: AtomicBool,
    waker: Waker,
}

impl IoHandle {
    pub(crate) fn new(waker: Waker) -> Self {
        IoHandle {
            inbox: Mutex::new(Inbox::configured()),
            newconns: Mutex::new(Vec::new()),
            flush: AtomicBool::new(false),
            waker,
        }
    }
    /// True once per `tick_flush` (the IO thread starts a new per-tick window).
    pub(crate) fn take_flush(&self) -> bool {
        self.flush.swap(false, Ordering::AcqRel)
    }
    pub fn wake(&self) {
        let _ = self.waker.wake();
    }
    /// Called by the game thread once per tick: flush every connection.
    pub fn tick_flush(&self) {
        self.flush.store(true, Ordering::Release);
        let _ = self.waker.wake();
    }
}

#[derive(Default)]
pub struct NetStats {
    pub bytes_out: AtomicU64,
    pub bytes_in: AtomicU64,
    pub accepted: AtomicU64,
    pub closed: AtomicU64,
    pub slow_kicks: AtomicU64,
    /// UDP datagrams the kernel refused (send buffer full)
    pub tx_drops: AtomicU64,
}

struct IoConn {
    stream: TcpStream,
    id: u32,
    rbuf: Vec<u8>,
    wq: VecDeque<Vec<u8>>,
    wpos: usize, // bytes of the front segment already written
    queued: usize,
    done: Vec<Vec<u8>>, // written Own buffers to hand back
    shared: Arc<ConnShared>,
    msgs: u32,
    bytes: usize,
}

static NEXT_CONN: AtomicU32 = AtomicU32::new(1);

pub(crate) fn next_conn_id() -> u32 {
    NEXT_CONN.fetch_add(1, Ordering::Relaxed)
}

pub fn start(
    bind: &str,
    ports: std::ops::Range<u16>,
    io_threads: usize,
    stats: Arc<NetStats>,
) -> std::io::Result<Vec<Arc<IoHandle>>> {
    let mut handles = Vec::new();
    let mut polls = Vec::new();
    for _ in 0..io_threads {
        let poll = Poll::new()?;
        let waker = Waker::new(poll.registry(), WAKER)?;
        handles.push(Arc::new(IoHandle {
            inbox: Mutex::new(Inbox::configured()),
            newconns: Mutex::new(Vec::new()),
            flush: AtomicBool::new(false),
            waker,
        }));
        polls.push(poll);
    }
    for (i, poll) in polls.into_iter().enumerate() {
        let h = handles[i].clone();
        let st = stats.clone();
        std::thread::Builder::new()
            .name(format!("io-{i}"))
            .spawn(move || {
                crate::affinity::pin(crate::affinity::Role::Io,i);
                io_loop(poll,h,st)
            })?;
    }

    let mut lpoll = Poll::new()?;
    let mut listeners = Vec::new();
    for (k, port) in ports.enumerate() {
        let addr: SocketAddr = format!("{bind}:{port}").parse().expect("bad bind address");
        let mut l = TcpListener::bind(addr)?;
        lpoll
            .registry()
            .register(&mut l, Token(k), Interest::READABLE)?;
        listeners.push(l);
    }
    let hs = handles.clone();
    std::thread::Builder::new()
        .name("accept".into())
        .spawn(move || {
            let mut events = Events::with_capacity(64);
            let mut rr = 0usize;
            loop {
                if lpoll.poll(&mut events, None).is_err() {
                    continue;
                }
                for ev in events.iter() {
                    let l = &listeners[ev.token().0];
                    loop {
                        match l.accept() {
                            Ok((s, _)) => {
                                let _ = s.set_nodelay(true);
                                stats.accepted.fetch_add(1, Ordering::Relaxed);
                                let h = &hs[rr % hs.len()];
                                rr += 1;
                                h.newconns.lock().unwrap().push(s);
                                h.wake();
                            }
                            Err(e) if e.kind() == ErrorKind::WouldBlock => break,
                            Err(e) => {
                                // EMFILE etc: back off briefly instead of spinning
                                eprintln!("accept error: {e}");
                                std::thread::sleep(std::time::Duration::from_millis(5));
                                break;
                            }
                        }
                    }
                }
            }
        })?;
    Ok(handles)
}

fn io_loop(mut poll: Poll, h: Arc<IoHandle>, stats: Arc<NetStats>) {
    let mut events = Events::with_capacity(1024);
    let mut conns: Vec<Option<IoConn>> = Vec::new();
    let mut free: Vec<usize> = Vec::new();
    let mut local_inbox: Vec<NetEv> = Vec::new();
    let mut scratch = vec![0u8; READ_CHUNK];

    loop {
        if let Err(e) = poll.poll(&mut events, None) {
            if e.kind() != ErrorKind::Interrupted {
                eprintln!("poll error: {e}");
            }
            continue;
        }
        let mut flush_all = false;
        for ev in events.iter() {
            if ev.token() == WAKER {
                flush_all |= h.flush.swap(false, Ordering::AcqRel);
                let fresh: Vec<TcpStream> = std::mem::take(&mut *h.newconns.lock().unwrap());
                for mut s in fresh {
                    let slot = free.pop().unwrap_or_else(|| {
                        conns.push(None);
                        conns.len() - 1
                    });
                    if poll
                        .registry()
                        .register(&mut s, Token(slot), Interest::READABLE | Interest::WRITABLE)
                        .is_err()
                    {
                        free.push(slot);
                        continue;
                    }
                    let id = NEXT_CONN.fetch_add(1, Ordering::Relaxed);
                    let shared = Arc::new(ConnShared {
                        out: Mutex::new(Outbox::default()),
                        kill: AtomicBool::new(false),
                    });
                    local_inbox.push(NetEv::Open {
                        conn: id,
                        shared: Peer::Tcp(shared.clone()),
                    });
                    conns[slot] = Some(IoConn {
                        stream: s,
                        id,
                        rbuf: Vec::with_capacity(1024),
                        wq: VecDeque::new(),
                        wpos: 0,
                        queued: 0,
                        done: Vec::new(),
                        shared,
                        msgs: 0,
                        bytes: 0,
                    });
                }
                continue;
            }
            let slot = ev.token().0;
            let mut close = false;
            if let Some(c) = conns.get_mut(slot).and_then(|c| c.as_mut()) {
                if ev.is_readable() || ev.is_read_closed() {
                    close |= !read_conn(c, &mut scratch, &mut local_inbox, &stats);
                }
                if !close && ev.is_writable() {
                    close |= !flush_conn(c, &stats);
                }
                if ev.is_error() {
                    close = true;
                }
            }
            if close {
                close_conn(
                    &mut poll,
                    &mut conns,
                    &mut free,
                    slot,
                    &mut local_inbox,
                    &stats,
                );
            }
        }
        if flush_all {
            for slot in 0..conns.len() {
                let mut close = false;
                if let Some(c) = conns[slot].as_mut() {
                    c.msgs = 0;
                    c.bytes = 0;
                    if c.shared.kill.load(Ordering::Relaxed) {
                        // flush what we can (e.g. a final REJECT), then drop
                        let _ = flush_conn(c, &stats);
                        close = true;
                    } else {
                        close = !flush_conn(c, &stats);
                    }
                }
                if close {
                    close_conn(
                        &mut poll,
                        &mut conns,
                        &mut free,
                        slot,
                        &mut local_inbox,
                        &stats,
                    );
                }
            }
        }
        if !local_inbox.is_empty() {
            h.inbox.lock().unwrap().publish(&mut local_inbox,false);
        }
    }
}

fn close_conn(
    poll: &mut Poll,
    conns: &mut [Option<IoConn>],
    free: &mut Vec<usize>,
    slot: usize,
    inbox: &mut Vec<NetEv>,
    stats: &NetStats,
) {
    if let Some(mut c) = conns[slot].take() {
        let _ = poll.registry().deregister(&mut c.stream);
        inbox.push(NetEv::Close { conn: c.id });
        stats.closed.fetch_add(1, Ordering::Relaxed);
        free.push(slot);
    }
}

/// Returns false if the connection must close.
fn read_conn(c: &mut IoConn, scratch: &mut [u8], inbox: &mut Vec<NetEv>, stats: &NetStats) -> bool {
    loop {
        match c.stream.read(scratch) {
            Ok(0) => return false,
            Ok(n) => {
                stats.bytes_in.fetch_add(n as u64, Ordering::Relaxed);
                c.bytes += n;
                if c.bytes > MAX_BYTES_PER_TICK {
                    return false;
                }
                c.rbuf.extend_from_slice(&scratch[..n]);
                let id = c.id;
                let mut count = 0u32;
                let res = for_each_frame(&c.rbuf, |op, payload| match parse_client(op, payload) {
                    Some(CMsg::Ext) => {
                        count += 1;
                        true
                    }
                    Some(msg) => {
                        count += 1;
                        inbox.push(NetEv::Msg { conn: id, msg });
                        true
                    }
                    None => false,
                });
                match res {
                    Ok(used) => {
                        c.rbuf.drain(..used);
                    }
                    Err(()) => return false,
                }
                c.msgs += count;
                if c.msgs > MAX_MSGS_PER_TICK || c.rbuf.len() > 70_000 {
                    return false;
                }
            }
            Err(e) if e.kind() == ErrorKind::WouldBlock => return true,
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(_) => return false,
        }
    }
}

/// Move the game's output into our write queue and write as much as the socket takes.
fn flush_conn(c: &mut IoConn, stats: &NetStats) -> bool {
    {
        let mut o = c.shared.out.lock().unwrap();
        c.queued += o.bytes;
        o.bytes = 0;
        c.wq.extend(o.segs.drain(..));
        while o.spare.len() < 2 {
            match c.done.pop() {
                Some(v) => o.spare.push(v),
                None => break,
            }
        }
    }
    c.done.clear();
    while !c.wq.is_empty() {
        let mut iov: [IoSlice; 64] = [IoSlice::new(&[]); 64];
        let mut k = 0;
        for (i, seg) in c.wq.iter().take(64).enumerate() {
            let b = seg.as_slice();
            iov[k] = IoSlice::new(if i == 0 { &b[c.wpos..] } else { b });
            k += 1;
        }
        match c.stream.write_vectored(&iov[..k]) {
            Ok(0) => return false,
            Ok(mut n) => {
                stats.bytes_out.fetch_add(n as u64, Ordering::Relaxed);
                c.queued -= n;
                while n > 0 {
                    let left = c.wq[0].len() - c.wpos;
                    if n >= left {
                        n -= left;
                        c.wpos = 0;
                        if let Some(mut v) = c.wq.pop_front() {
                            if c.done.len() < 2 {
                                v.clear();
                                c.done.push(v);
                            }
                        }
                    } else {
                        c.wpos += n;
                        n = 0;
                    }
                }
                // drop empty segments at the front
                while c.wq.front().map_or(false, |s| s.len() == c.wpos) {
                    c.wq.pop_front();
                    c.wpos = 0;
                }
            }
            Err(e) if e.kind() == ErrorKind::WouldBlock => break,
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(_) => return false,
        }
    }
    if c.queued > MAX_BACKLOG {
        stats.slow_kicks.fetch_add(1, Ordering::Relaxed);
        return false;
    }
    true
}


#[cfg(test)]
mod inbox_tests {
    use super::*;
    fn add(src:&mut Vec<NetEv>,start:u32,n:u32){
        src.extend((start..start+n).map(|conn|NetEv::Close{conn}));
    }
    fn drain(src:&mut Vec<NetEv>,out:&mut Vec<u32>){
        for e in src.drain(..) {
            match e{NetEv::Close{conn}=>out.push(conn),_=>panic!("unexpected event")}
        }
    }
    #[test]
    fn owned_inbox_batches_preserve_all_events_and_order_across_ticks(){
        for limit in [0,2,8,32,64] {
            let mut inbox=Inbox::new(limit);
            let mut sources=[Vec::new(),Vec::new(),Vec::new()];
            let mut flat=Vec::new();
            let mut batches=Vec::new();
            let mut next=0u32;
            for tick in 0..20u32 {
                let start=next;
                // Includes empty ticks and many more publications than
                // the cap. Mixed producers retain mutex acquisition order.
                for j in 0..if tick%4==0{0}else{100} {
                    let n=(j*17+tick)%11;
                    let src=&mut sources[j as usize%3];
                    add(src,next,n);next+=n;
                    inbox.publish(src,j%2==0);
                    assert!(src.is_empty());
                }
                inbox.take(&mut flat,&mut batches);
                assert!(batches.len()<=limit);
                let mut actual=Vec::new();
                drain(&mut flat,&mut actual);
                for batch in &mut batches{drain(batch,&mut actual);}
                assert_eq!(actual,(start..next).collect::<Vec<_>>());
                if let Inbox::Batches{pending,spare,spare_events,..}=&inbox {
                    assert!(pending.is_empty());
                    assert!(spare.len()<=limit);
                    assert_eq!(*spare_events,spare.iter().map(Vec::capacity).sum::<usize>());
                    assert!(*spare_events<=MAX_INBOX_SPARE_EVENTS);
                }
            }
        }
    }
    #[test]
    fn inbox_spare_accounting_rejects_oversize_and_debits_exact_pop(){
        let mut inbox=Inbox::new(64);
        let mut flat=Vec::new();
        let mut returned:Vec<Vec<NetEv>>=(0..12).map(|_|Vec::with_capacity(MAX_INBOX_SPARE_BATCH)).collect();
        returned.push(Vec::with_capacity(MAX_INBOX_SPARE_BATCH+1));
        returned.push(Vec::new());
        inbox.take(&mut flat,&mut returned);
        let capacity=match &inbox{
            Inbox::Batches{spare,spare_events,..}=>{
                assert_eq!(*spare_events,spare.iter().map(Vec::capacity).sum::<usize>());
                assert!(*spare_events<=MAX_INBOX_SPARE_EVENTS);
                assert!(spare.iter().all(|v|v.capacity()<=MAX_INBOX_SPARE_BATCH));
                *spare_events
            }
            _=>unreachable!(),
        };
        let mut src=Vec::new();add(&mut src,1,1);
        inbox.publish(&mut src,false);
        let cap=src.capacity();
        if let Inbox::Batches{spare,spare_events,..}=&inbox{
            assert_eq!(*spare_events,capacity-cap);
            assert_eq!(*spare_events,spare.iter().map(Vec::capacity).sum::<usize>());
        }
        inbox.take(&mut flat,&mut returned);
        let mut actual=Vec::new();
        for batch in &mut returned{drain(batch,&mut actual);}
        assert_eq!(actual,vec![1]);
    }

    #[test]
    fn batches_transfer_allocations_before_saturation_and_recycle(){
        let mut inbox=Inbox::new(2);
        let mut a=Vec::with_capacity(16);
        let mut b=Vec::with_capacity(32);
        add(&mut a,1,1);add(&mut b,2,1);
        let (pa,pb)=(a.as_ptr(),b.as_ptr());
        inbox.publish(&mut a,false);inbox.publish(&mut b,false);
        let mut flat=Vec::new();let mut batches=Vec::new();
        inbox.take(&mut flat,&mut batches);
        assert_eq!(batches[0].as_ptr(),pa);assert_eq!(batches[1].as_ptr(),pb);
        for batch in &mut batches{batch.clear();}
        inbox.take(&mut flat,&mut batches);
        add(&mut a,3,1);inbox.publish(&mut a,false);
        assert_eq!(a.as_ptr(),pb);
    }
}
