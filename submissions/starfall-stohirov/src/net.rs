//! UDP transport, receive side (docs/PROTOCOL.md -> UDP transport).
//!
//! - One socket per port (16). A few RX threads each own a subset of the
//!   sockets: on Linux they wait in epoll and drain with `recvmmsg`.
//! - RX threads do the stateless cookie handshake, own the address -> session
//!   map and each session's inbound reliable ordering, and turn client frames
//!   into compact events. Events go into a per-RX-thread inbox that the tick
//!   thread swaps out once per tick. Nothing else is shared with the tick
//!   except a few atomics per session (acks both ways, last receive time).
//! - Session slots ("cid") are reference counted: the RX thread holds one
//!   reference while the address is mapped, the tick thread one while it
//!   knows the client. Whoever lets go last frees the slot, and every event
//!   carries the slot's generation so a stale event is ignored.

use std::collections::HashMap;
use std::hash::{BuildHasher, BuildHasherDefault, Hasher};
use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering::*};
use std::sync::{Arc, Mutex};
use std::time::Instant;

pub const DGRAM_MAX: usize = 1400;
pub const DATA_HDR: usize = 21;
pub const NSEG_AT: usize = 18;
pub const REL_HDR: usize = 6;
pub const REL_MAX: usize = 1300;
pub const HELLO_MIN: usize = 32;

pub const K_HELLO: u8 = 1;
pub const K_CHALLENGE: u8 = 2;
pub const K_CONNECT: u8 = 3;
pub const K_ACCEPT: u8 = 4;
pub const K_DATA: u8 = 5;
pub const K_BYE: u8 = 6;

pub const C_HELLO: u8 = 0x01;
pub const C_MOVE: u8 = 0x02;
pub const C_USE: u8 = 0x03;
pub const C_LAYER: u8 = 0x04;
pub const EXT_FIRST: u8 = 0xA0;

pub const MAX_CLIENTS: usize = 1 << 16;
/// Largest extension frame payload we accept from a client.
const MAX_EXT: usize = 512;
/// Per session and second: more frames or bytes than this and it's dropped.
const MAX_FRAMES_PER_S: u32 = 2000;
const MAX_BYTES_PER_S: u32 = 512 * 1024;
const SOCK_BUF: libc::c_int = 64 << 20;

/// Cross-thread state of one session slot.
#[derive(Default)]
pub struct Sess {
    pub gen: AtomicU32,
    /// session id on the wire
    pub sid: AtomicU32,
    /// IPv4 address, octets in memory order
    pub ip: AtomicU32,
    /// port | socket index << 16
    pub port_sock: AtomicU32,
    /// the client's ack: everything of ours below this has arrived
    pub peer_ack: AtomicU32,
    /// our ack: the next reliable seq we expect from the client
    pub recv_next: AtomicU32,
    /// ms since start, last datagram from this client
    pub last_rx: AtomicU32,
    refs: AtomicU32,
}

#[derive(Default)]
pub struct Stats {
    pub dgrams_in: AtomicU64,
    pub bytes_in: AtomicU64,
    pub dgrams_out: AtomicU64,
    pub bytes_out: AtomicU64,
    pub tx_drops: AtomicU64,
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    pub tx_calls: AtomicU64,
    pub accepted: AtomicU64,
    pub closed: AtomicU64,
}

pub const EV_OPEN: u8 = 1;
pub const EV_CLOSE: u8 = 2;
pub const EV_FRAME: u8 = 3;

/// One inbound event. Frames: `op` is the opcode; MOVE: u = seq, a/b = dx/dy;
/// USE: u = seq; LAYER: u = seq, off = layer; HELLO and extensions: payload
/// at `off..off+len` of the inbox arena (HELLO: the cleaned name, maybe empty).
#[derive(Clone, Copy, Default)]
pub struct Ev {
    pub cid: u32,
    pub gen: u32,
    pub kind: u8,
    pub op: u8,
    pub u: u32,
    pub a: f32,
    pub b: f32,
    pub off: u32,
    pub len: u32,
}

#[derive(Default)]
pub struct Inbox {
    pub evs: Vec<Ev>,
    pub bytes: Vec<u8>,
}

impl Inbox {
    pub fn clear(&mut self) {
        self.evs.clear();
        self.bytes.clear();
    }
}

#[derive(Clone, Copy)]
pub struct KillCmd {
    cid: u32,
    gen: u32,
    key: u64,
}

pub struct Net {
    pub sess: Box<[Sess]>,
    free: Mutex<Vec<u32>>,
    pub socks: Vec<UdpSocket>,
    pub nrx: usize,
    pub inbox: Vec<Mutex<Inbox>>,
    kills: Vec<Mutex<Vec<KillCmd>>>,
    pub t0: Instant,
    pub stats: Stats,
    secret: std::collections::hash_map::RandomState,
}

#[inline]
fn key_of(ip: u32, port: u16, sock: u16) -> u64 {
    (ip as u64) << 32 | (port as u64) << 16 | sock as u64
}

impl Net {
    pub fn bind(bind: &str, first_port: u16, nports: u16, nrx: usize) -> std::io::Result<Arc<Net>> {
        let mut socks = Vec::new();
        for p in first_port..first_port + nports {
            let s = UdpSocket::bind(format!("{bind}:{p}"))?;
            s.set_nonblocking(true)?;
            tune_socket(&s);
            socks.push(s);
        }
        let nrx = nrx.clamp(1, socks.len());
        let sess: Vec<Sess> = (0..MAX_CLIENTS).map(|_| Sess::default()).collect();
        // hand out low slots first
        let free: Vec<u32> = (0..MAX_CLIENTS as u32).rev().collect();
        Ok(Arc::new(Net {
            sess: sess.into_boxed_slice(),
            free: Mutex::new(free),
            socks,
            nrx,
            inbox: (0..nrx).map(|_| Mutex::new(Inbox::default())).collect(),
            kills: (0..nrx).map(|_| Mutex::new(Vec::new())).collect(),
            t0: Instant::now(),
            stats: Stats::default(),
            secret: Default::default(),
        }))
    }

    #[inline]
    pub fn now_ms(&self) -> u32 {
        self.t0.elapsed().as_millis() as u32
    }

    fn release(&self, cid: u32) {
        if self.sess[cid as usize].refs.fetch_sub(1, AcqRel) == 1 {
            self.free.lock().unwrap().push(cid);
        }
    }

    /// The tick thread is done with this client (it drops its reference and
    /// asks the owning RX thread to forget the address).
    pub fn kill(&self, cid: u32, gen: u32) {
        let s = &self.sess[cid as usize];
        let ps = s.port_sock.load(Relaxed);
        let (port, sock) = (ps as u16, (ps >> 16) as u16);
        let key = key_of(s.ip.load(Relaxed), port, sock);
        self.kills[sock as usize % self.nrx].lock().unwrap().push(KillCmd { cid, gen, key });
        self.release(cid);
    }

    /// Swap RX thread `i`'s inbox with `into` (which must be empty).
    pub fn take_inbox(&self, i: usize, into: &mut Inbox) {
        std::mem::swap(&mut *self.inbox[i].lock().unwrap(), into);
    }

    fn cookie(&self, ip: u32, port: u16, sock: u16, nonce: u64, epoch: u64) -> u64 {
        self.secret.hash_one((ip, port, sock, nonce, epoch))
    }

    /// Best-effort single datagram (handshake replies, BYE).
    pub fn send_one(&self, sock: usize, ip: u32, port: u16, d: &[u8]) {
        let addr = SocketAddr::from((ip.to_ne_bytes(), port));
        let _ = self.socks[sock].send_to(d, addr);
    }
}

fn tune_socket(s: &UdpSocket) {
    #[cfg(unix)]
    unsafe {
        use std::os::fd::AsRawFd;
        let fd = s.as_raw_fd();
        let sz = std::mem::size_of::<libc::c_int>() as libc::socklen_t;
        let v = SOCK_BUF;
        libc::setsockopt(fd, libc::SOL_SOCKET, libc::SO_SNDBUF, &v as *const _ as *const _, sz);
        libc::setsockopt(fd, libc::SOL_SOCKET, libc::SO_RCVBUF, &v as *const _ as *const _, sz);
        #[cfg(target_os = "linux")]
        {
            // our datagrams never need fragmenting; DF also skips IP id generation
            let df: libc::c_int = libc::IP_PMTUDISC_DO;
            libc::setsockopt(fd, libc::IPPROTO_IP, libc::IP_MTU_DISCOVER, &df as *const _ as *const _, sz);
        }
    }
}

// ------------------------------------------------------------ RX thread

#[derive(Default)]
struct FxHasher(u64);
impl Hasher for FxHasher {
    fn finish(&self) -> u64 {
        self.0
    }
    fn write(&mut self, b: &[u8]) {
        for &x in b {
            self.0 = (self.0.rotate_left(5) ^ x as u64).wrapping_mul(0x51_7cc1_b727_220a_95);
        }
    }
    fn write_u64(&mut self, i: u64) {
        self.0 = (i ^ (i >> 29)).wrapping_mul(0x9E37_79B9_7F4A_7C15);
        self.0 ^= self.0 >> 32;
    }
}

#[derive(Default, Clone)]
struct RxSess {
    nonce: u64,
    win: u32,
    frames: u32,
    bytes: u32,
    ooo: Vec<(u32, Vec<u8>)>,
}

struct Rx {
    net: &'static Net,
    idx: usize,
    map: HashMap<u64, u32, BuildHasherDefault<FxHasher>>,
    per: Vec<RxSess>,
    local: Inbox,
    now: u32,
}

pub fn spawn_rx(net: &Arc<Net>) {
    for i in 0..net.nrx {
        // the server never shuts down: RX threads hold the network for good
        let net: &'static Net = unsafe { &*Arc::into_raw(net.clone()) };
        std::thread::Builder::new()
            .name(format!("rx-{i}"))
            .spawn(move || {
                let mut rx = Rx { net, idx: i, map: HashMap::default(), per: vec![RxSess::default(); MAX_CLIENTS], local: Inbox::default(), now: 0 };
                rx.run();
            })
            .expect("spawn rx");
    }
}

impl Rx {
    fn my_socks(&self) -> Vec<usize> {
        (0..self.net.socks.len()).filter(|s| s % self.net.nrx == self.idx).collect()
    }

    /// Hand what we've gathered to the tick thread, and do what it asked.
    fn publish(&mut self) {
        if !self.local.evs.is_empty() {
            let mut ib = self.net.inbox[self.idx].lock().unwrap();
            let base = ib.bytes.len() as u32;
            ib.bytes.extend_from_slice(&self.local.bytes);
            ib.evs.extend(self.local.evs.iter().map(|e| {
                let mut e = *e;
                e.off += base;
                e
            }));
            drop(ib);
            self.local.clear();
        }
        let cmds = std::mem::take(&mut *self.net.kills[self.idx].lock().unwrap());
        for k in cmds {
            if self.map.get(&k.key) == Some(&k.cid) && self.net.sess[k.cid as usize].gen.load(Relaxed) == k.gen {
                self.map.remove(&k.key);
                self.per[k.cid as usize] = RxSess::default();
                self.net.release(k.cid);
            }
        }
    }

    #[cfg(target_os = "linux")]
    fn run(&mut self) {
        use std::os::fd::AsRawFd;
        const B: usize = 64;
        const BUF: usize = 2048;
        let socks = self.my_socks();
        let ep = unsafe { libc::epoll_create1(0) };
        assert!(ep >= 0, "epoll_create1");
        for &s in &socks {
            let mut ev = libc::epoll_event { events: libc::EPOLLIN as u32, u64: s as u64 };
            unsafe { libc::epoll_ctl(ep, libc::EPOLL_CTL_ADD, self.net.socks[s].as_raw_fd(), &mut ev) };
        }
        let mut bufs = vec![0u8; B * BUF];
        let mut names: Vec<libc::sockaddr_in> = vec![unsafe { std::mem::zeroed() }; B];
        let mut iovs: Vec<libc::iovec> = (0..B).map(|i| libc::iovec { iov_base: bufs[i * BUF..].as_mut_ptr() as *mut _, iov_len: BUF }).collect();
        let mut hdrs: Vec<libc::mmsghdr> = vec![unsafe { std::mem::zeroed() }; B];
        let mut events: Vec<libc::epoll_event> = vec![libc::epoll_event { events: 0, u64: 0 }; 32];
        loop {
            let n = unsafe { libc::epoll_wait(ep, events.as_mut_ptr(), events.len() as i32, 5) };
            self.now = self.net.now_ms();
            for e in 0..n.max(0) as usize {
                let s = events[e].u64 as usize;
                let fd = self.net.socks[s].as_raw_fd();
                loop {
                    for i in 0..B {
                        iovs[i].iov_base = bufs[i * BUF..].as_mut_ptr() as *mut _;
                        iovs[i].iov_len = BUF;
                        let h = &mut hdrs[i].msg_hdr;
                        h.msg_name = &mut names[i] as *mut _ as *mut _;
                        h.msg_namelen = std::mem::size_of::<libc::sockaddr_in>() as u32;
                        h.msg_iov = &mut iovs[i];
                        h.msg_iovlen = 1;
                        h.msg_control = std::ptr::null_mut();
                        h.msg_controllen = 0;
                        h.msg_flags = 0;
                        hdrs[i].msg_len = 0;
                    }
                    let r = unsafe { libc::recvmmsg(fd, hdrs.as_mut_ptr(), B as u32, libc::MSG_DONTWAIT, std::ptr::null_mut()) };
                    if r <= 0 {
                        break;
                    }
                    let mut bytes = 0u64;
                    for i in 0..r as usize {
                        let len = hdrs[i].msg_len as usize;
                        bytes += len as u64;
                        let sa = names[i];
                        if sa.sin_family as i32 != libc::AF_INET {
                            continue;
                        }
                        let ip = sa.sin_addr.s_addr;
                        let port = u16::from_be(sa.sin_port);
                        let d = &bufs[i * BUF..i * BUF + len.min(BUF)];
                        // SAFETY of borrows: `d` lives in `bufs`, which on_dgram doesn't touch
                        let d: &[u8] = unsafe { std::slice::from_raw_parts(d.as_ptr(), d.len()) };
                        self.on_dgram(s, ip, port, d);
                    }
                    self.net.stats.dgrams_in.fetch_add(r as u64, Relaxed);
                    self.net.stats.bytes_in.fetch_add(bytes, Relaxed);
                    self.publish();
                    if (r as usize) < B {
                        break;
                    }
                }
            }
            self.publish();
        }
    }

    #[cfg(not(target_os = "linux"))]
    fn run(&mut self) {
        let socks = self.my_socks();
        let mut buf = vec![0u8; 2048];
        loop {
            let mut any = false;
            self.now = self.net.now_ms();
            for &s in &socks {
                for _ in 0..256 {
                    match self.net.socks[s].recv_from(&mut buf) {
                        Ok((n, SocketAddr::V4(a))) => {
                            any = true;
                            self.net.stats.dgrams_in.fetch_add(1, Relaxed);
                            self.net.stats.bytes_in.fetch_add(n as u64, Relaxed);
                            let ip = u32::from_ne_bytes(a.ip().octets());
                            let d: &[u8] = unsafe { std::slice::from_raw_parts(buf.as_ptr(), n) };
                            self.on_dgram(s, ip, a.port(), d);
                        }
                        Ok(_) => {}
                        Err(_) => break,
                    }
                }
            }
            self.publish();
            if !any {
                std::thread::sleep(std::time::Duration::from_micros(500));
            }
        }
    }

    fn on_dgram(&mut self, sock: usize, ip: u32, port: u16, d: &[u8]) {
        if d.is_empty() {
            return;
        }
        let u32at = |i: usize| u32::from_le_bytes(d[i..i + 4].try_into().unwrap());
        let u64at = |i: usize| u64::from_le_bytes(d[i..i + 8].try_into().unwrap());
        let key = key_of(ip, port, sock as u16);
        match d[0] {
            K_HELLO if d.len() >= HELLO_MIN => {
                // stateless: a cookie bound to the address, answered with fewer bytes
                let nonce = u64at(1);
                let epoch = (self.now / 10_000) as u64;
                let mut r = [0u8; 17];
                r[0] = K_CHALLENGE;
                r[1..9].copy_from_slice(&nonce.to_le_bytes());
                r[9..17].copy_from_slice(&self.net.cookie(ip, port, sock as u16, nonce, epoch).to_le_bytes());
                self.net.send_one(sock, ip, port, &r);
            }
            K_CONNECT if d.len() >= 17 => {
                let (nonce, cookie) = (u64at(1), u64at(9));
                let e = (self.now / 10_000) as u64;
                if cookie != self.net.cookie(ip, port, sock as u16, nonce, e)
                    && cookie != self.net.cookie(ip, port, sock as u16, nonce, e.wrapping_sub(1))
                {
                    return;
                }
                if let Some(&cid) = self.map.get(&key) {
                    if self.per[cid as usize].nonce == nonce {
                        // our ACCEPT was lost: say it again
                        let sid = self.net.sess[cid as usize].sid.load(Relaxed);
                        self.accept(sock, ip, port, nonce, sid);
                        return;
                    }
                    self.close(key, cid, false); // a new connection from the same address
                }
                let Some(cid) = self.net.free.lock().unwrap().pop() else { return };
                let s = &self.net.sess[cid as usize];
                let gen = s.gen.fetch_add(1, Relaxed).wrapping_add(1);
                let sid = (self.net.cookie(ip, port, sock as u16, nonce, u64::MAX ^ gen as u64) as u32) | 1;
                s.sid.store(sid, Relaxed);
                s.ip.store(ip, Relaxed);
                s.port_sock.store(port as u32 | (sock as u32) << 16, Relaxed);
                s.peer_ack.store(1, Relaxed);
                s.recv_next.store(1, Relaxed);
                s.last_rx.store(self.now, Relaxed);
                s.refs.store(2, Release);
                self.map.insert(key, cid);
                self.per[cid as usize] = RxSess { nonce, win: self.now, ..Default::default() };
                self.local.evs.push(Ev { cid, gen, kind: EV_OPEN, ..Default::default() });
                self.net.stats.accepted.fetch_add(1, Relaxed);
                self.accept(sock, ip, port, nonce, sid);
            }
            K_DATA if d.len() >= DATA_HDR => {
                let Some(&cid) = self.map.get(&key) else { return };
                let s = &self.net.sess[cid as usize];
                if u32at(1) != s.sid.load(Relaxed) {
                    return;
                }
                s.last_rx.store(self.now, Relaxed);
                s.peer_ack.fetch_max(u32at(5), Relaxed);
                let gen = s.gen.load(Relaxed);
                let nrel = u16::from_le_bytes([d[19], d[20]]) as usize;
                let mut recv_next = s.recv_next.load(Relaxed);
                let mut ok = true;
                let mut p = DATA_HDR;
                let mut nframes = 0u32;
                for _ in 0..nrel {
                    if p + REL_HDR > d.len() {
                        break;
                    }
                    let seq = u32at(p);
                    let len = u16::from_le_bytes([d[p + 4], d[p + 5]]) as usize;
                    p += REL_HDR;
                    if p + len > d.len() {
                        break;
                    }
                    let body = &d[p..p + len];
                    p += len;
                    if seq < recv_next {
                        continue; // a resend we already have
                    }
                    if seq > recv_next {
                        let o = &mut self.per[cid as usize].ooo;
                        if o.len() < 64 && seq - recv_next < 1024 && !o.iter().any(|m| m.0 == seq) {
                            o.push((seq, body.to_vec()));
                        }
                        continue;
                    }
                    ok &= self.deliver(cid, gen, body, &mut nframes);
                    recv_next += 1;
                    while let Some(i) = self.per[cid as usize].ooo.iter().position(|m| m.0 == recv_next) {
                        let (_, b) = self.per[cid as usize].ooo.swap_remove(i);
                        ok &= self.deliver(cid, gen, &b, &mut nframes);
                        recv_next += 1;
                    }
                }
                s.recv_next.store(recv_next, Release);
                // flood control, per second
                let r = &mut self.per[cid as usize];
                if self.now.wrapping_sub(r.win) >= 1000 {
                    r.win = self.now;
                    r.frames = 0;
                    r.bytes = 0;
                }
                r.frames += nframes;
                r.bytes += d.len() as u32;
                if !ok || r.frames > MAX_FRAMES_PER_S || r.bytes > MAX_BYTES_PER_S {
                    self.close(key, cid, true);
                }
            }
            K_BYE if d.len() >= 5 => {
                if let Some(&cid) = self.map.get(&key) {
                    if u32at(1) == self.net.sess[cid as usize].sid.load(Relaxed) {
                        self.close(key, cid, false);
                    }
                }
            }
            _ => {}
        }
    }

    fn accept(&self, sock: usize, ip: u32, port: u16, nonce: u64, sid: u32) {
        let mut r = [0u8; 13];
        r[0] = K_ACCEPT;
        r[1..9].copy_from_slice(&nonce.to_le_bytes());
        r[9..13].copy_from_slice(&sid.to_le_bytes());
        self.net.send_one(sock, ip, port, &r);
    }

    /// The RX side ends a session (BYE, a malformed core frame, a flood).
    fn close(&mut self, key: u64, cid: u32, say_bye: bool) {
        if self.map.remove(&key).is_none() {
            return;
        }
        let s = &self.net.sess[cid as usize];
        if say_bye {
            let mut r = [0u8; 5];
            r[0] = K_BYE;
            r[1..5].copy_from_slice(&s.sid.load(Relaxed).to_le_bytes());
            let ps = s.port_sock.load(Relaxed);
            self.net.send_one((ps >> 16) as usize, s.ip.load(Relaxed), ps as u16, &r);
        }
        let gen = s.gen.load(Relaxed);
        self.per[cid as usize] = RxSess::default();
        self.local.evs.push(Ev { cid, gen, kind: EV_CLOSE, ..Default::default() });
        self.net.stats.closed.fetch_add(1, Relaxed);
        self.net.release(cid);
    }

    /// One reliable message's frames. False on a malformed core frame.
    fn deliver(&mut self, cid: u32, gen: u32, body: &[u8], n: &mut u32) -> bool {
        let mut p = 0;
        while p < body.len() {
            if p + 3 > body.len() {
                return false;
            }
            let len = u16::from_le_bytes([body[p], body[p + 1]]) as usize;
            if len == 0 || p + 2 + len > body.len() {
                return false;
            }
            let op = body[p + 2];
            let pl = &body[p + 3..p + 2 + len];
            p += 2 + len;
            *n += 1;
            let f32at = |i: usize| f32::from_le_bytes(pl[i..i + 4].try_into().unwrap());
            let u32at = |i: usize| u32::from_le_bytes(pl[i..i + 4].try_into().unwrap());
            let mut ev = Ev { cid, gen, kind: EV_FRAME, op, ..Default::default() };
            match op {
                C_HELLO => {
                    if pl.is_empty() || pl.len() != 1 + pl[0] as usize {
                        return false;
                    }
                    let name = clean_name(&pl[1..]);
                    ev.off = self.local.bytes.len() as u32;
                    ev.len = name.len() as u32;
                    self.local.bytes.extend_from_slice(&name);
                }
                C_MOVE => {
                    if pl.len() != 12 {
                        return false;
                    }
                    (ev.u, ev.a, ev.b) = (u32at(0), f32at(4), f32at(8));
                }
                C_USE => {
                    if pl.len() != 4 {
                        return false;
                    }
                    ev.u = u32at(0);
                }
                C_LAYER => {
                    if pl.len() != 5 {
                        return false;
                    }
                    ev.u = u32at(0);
                    ev.off = pl[4] as u32;
                }
                op if op >= EXT_FIRST => {
                    if pl.len() > MAX_EXT {
                        continue; // ours to judge: ignore oversized game messages
                    }
                    ev.off = self.local.bytes.len() as u32;
                    ev.len = pl.len() as u32;
                    self.local.bytes.extend_from_slice(pl);
                }
                _ => return false, // unknown core opcode
            }
            self.local.evs.push(ev);
        }
        true
    }
}

/// HELLO names: ASCII letters, digits, space, `_ - .`; anything else is
/// stripped. Empty or longer than 16 bytes: empty (the server picks one).
fn clean_name(raw: &[u8]) -> Vec<u8> {
    let s = String::from_utf8_lossy(raw);
    let kept: String = s.trim().chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '_' | '-' | '.')).collect();
    let t = kept.trim();
    if t.is_empty() || t.len() > 16 {
        Vec::new()
    } else {
        t.as_bytes().to_vec()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn names() {
        assert_eq!(clean_name(b"  Salty_Sam42 "), b"Salty_Sam42".to_vec());
        assert_eq!(clean_name("Zoë!".as_bytes()), b"Zo".to_vec());
        assert_eq!(clean_name(b"abcdefghijklmnopq"), Vec::<u8>::new());
        assert_eq!(clean_name(b"!!!"), Vec::<u8>::new());
    }
}
