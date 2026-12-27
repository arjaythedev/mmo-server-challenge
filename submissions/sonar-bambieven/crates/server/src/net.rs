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
use sonar::proto::{for_each_frame, parse_client, CMsg};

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
pub enum Seg {
    Own(Vec<u8>),
    Shared(Arc<Vec<u8>>),
}

impl Seg {
    fn bytes(&self) -> &[u8] {
        match self {
            Seg::Own(v) => v,
            Seg::Shared(a) => a,
        }
    }
}

/// What the game thread queues for one connection, plus spare buffers the IO
/// thread hands back so the game thread doesn't allocate every tick.
#[derive(Default)]
pub struct Outbox {
    pub segs: Vec<Seg>,
    pub bytes: usize,
    pub spare: Vec<Vec<u8>>,
}

impl Outbox {
    pub fn push_own(&mut self, v: Vec<u8>) {
        self.bytes += v.len();
        self.segs.push(Seg::Own(v));
    }
    pub fn push_shared(&mut self, a: &Arc<Vec<u8>>) {
        self.bytes += a.len();
        self.segs.push(Seg::Shared(a.clone()));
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
            Peer::Udp(s) => s.kill.store(true, Ordering::Relaxed),
        }
    }
}

pub enum NetEv {
    Open { conn: u32, shared: Peer },
    Msg { conn: u32, msg: CMsg },
    Close { conn: u32 },
}

pub struct IoHandle {
    pub inbox: Mutex<Vec<NetEv>>,
    newconns: Mutex<Vec<TcpStream>>,
    flush: AtomicBool,
    waker: Waker,
    /// Paced receive (udp): the game thread asks for a sweep right before it drains the inbox, so
    /// an input that arrived just before the tick boundary makes that tick instead of the next.
    sweep_req: AtomicU64,
    pub(crate) sweep_done: AtomicU64,
    paced: AtomicBool,
    rx_thread: std::sync::OnceLock<std::thread::Thread>,
    /// client messages the tick-start sweeps picked up / all client messages delivered (stats)
    pub sync_msgs: AtomicU64,
    pub all_msgs: AtomicU64,
}

impl IoHandle {
    pub(crate) fn new(waker: Waker) -> Self {
        IoHandle { inbox: Mutex::new(Vec::new()), newconns: Mutex::new(Vec::new()), flush: AtomicBool::new(false), waker, sweep_req: AtomicU64::new(0), sweep_done: AtomicU64::new(0), paced: AtomicBool::new(false), rx_thread: std::sync::OnceLock::new(), sync_msgs: AtomicU64::new(0), all_msgs: AtomicU64::new(0) }
    }
    /// True once per `tick_flush` (the IO thread starts a new per-tick window).
    pub(crate) fn take_flush(&self) -> bool {
        self.flush.swap(false, Ordering::AcqRel)
    }
    pub(crate) fn set_paced(&self, t: std::thread::Thread) {
        let _ = self.rx_thread.set(t);
        self.paced.store(true, Ordering::Release);
    }
    pub(crate) fn sweep_pending(&self) -> bool {
        self.sweep_req.load(Ordering::Acquire) != self.sweep_done.load(Ordering::Relaxed)
    }
    pub(crate) fn sweep_requested(&self) -> u64 {
        self.sweep_req.load(Ordering::Acquire)
    }
    pub(crate) fn sweep_finished(&self, req: u64) {
        self.sweep_done.store(req, Ordering::Release);
    }
    /// Game thread: ask the receive thread to sweep its ports now (no-op when it isn't paced).
    pub fn request_sweep(&self) {
        if self.paced.load(Ordering::Acquire) {
            self.sweep_req.fetch_add(1, Ordering::AcqRel);
            if let Some(t) = self.rx_thread.get() {
                t.unpark();
            }
        }
    }
    /// Game thread: wait (at most ~3 ms) for the sweep asked for by `request_sweep`.
    pub fn wait_sweep(&self) {
        if !self.paced.load(Ordering::Acquire) {
            return;
        }
        let req = self.sweep_req.load(Ordering::Acquire);
        let t0 = std::time::Instant::now();
        while self.sweep_done.load(Ordering::Acquire) < req && t0.elapsed() < std::time::Duration::from_millis(3) {
            std::hint::spin_loop();
        }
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
    wq: VecDeque<Seg>,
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
        handles.push(Arc::new(IoHandle::new(waker)));
        polls.push(poll);
    }
    for (i, poll) in polls.into_iter().enumerate() {
        let h = handles[i].clone();
        let st = stats.clone();
        std::thread::Builder::new().name(format!("io-{i}")).spawn(move || io_loop(poll, h, st))?;
    }

    let mut lpoll = Poll::new()?;
    let mut listeners = Vec::new();
    for (k, port) in ports.enumerate() {
        let addr: SocketAddr = format!("{bind}:{port}").parse().expect("bad bind address");
        let mut l = TcpListener::bind(addr)?;
        lpoll.registry().register(&mut l, Token(k), Interest::READABLE)?;
        listeners.push(l);
    }
    let hs = handles.clone();
    std::thread::Builder::new().name("accept".into()).spawn(move || {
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
                    let shared = Arc::new(ConnShared { out: Mutex::new(Outbox::default()), kill: AtomicBool::new(false) });
                    local_inbox.push(NetEv::Open { conn: id, shared: Peer::Tcp(shared.clone()) });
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
                close_conn(&mut poll, &mut conns, &mut free, slot, &mut local_inbox, &stats);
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
                    close_conn(&mut poll, &mut conns, &mut free, slot, &mut local_inbox, &stats);
                }
            }
        }
        if !local_inbox.is_empty() {
            h.inbox.lock().unwrap().append(&mut local_inbox);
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
            let b = seg.bytes();
            iov[k] = IoSlice::new(if i == 0 { &b[c.wpos..] } else { b });
            k += 1;
        }
        match c.stream.write_vectored(&iov[..k]) {
            Ok(0) => return false,
            Ok(mut n) => {
                stats.bytes_out.fetch_add(n as u64, Ordering::Relaxed);
                c.queued -= n;
                while n > 0 {
                    let left = c.wq[0].bytes().len() - c.wpos;
                    if n >= left {
                        n -= left;
                        c.wpos = 0;
                        if let Some(Seg::Own(mut v)) = c.wq.pop_front() {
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
                while c.wq.front().map_or(false, |s| s.bytes().len() == c.wpos) {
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
