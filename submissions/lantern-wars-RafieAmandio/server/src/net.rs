//! Network workers. Each worker thread owns a few of the 16 UDP sockets and
//! every session that talks to them, so session state needs no locks. A
//! worker receives (handshake, acks, client frames -> coordinator inbox) and,
//! for every snapshot the coordinator publishes, builds and sends the tick for
//! each of its players: reliable frames first, then STATE records copied as
//! whole runs out of the snapshot's shared record buffer, then TICK_END.
//!
//! Wire format: docs/PROTOCOL.md (UDP transport). Linux sends with sendmmsg +
//! UDP GSO; other systems fall back to one send_to per datagram (local runs).

use crate::world::*;
use mio::net::UdpSocket;
use mio::{Events, Interest, Poll, Token, Waker};
use std::collections::hash_map::RandomState;
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::hash::{BuildHasher, Hash, Hasher};
use std::io::ErrorKind;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const K_HELLO: u8 = 1;
const K_CHALLENGE: u8 = 2;
const K_CONNECT: u8 = 3;
const K_ACCEPT: u8 = 4;
const K_DATA: u8 = 5;
const K_BYE: u8 = 6;
pub const DGRAM: usize = 1400;
const REL_MAX: usize = 1300;
const HDR: usize = 21;
const HELLO_MIN: usize = 32;
const RESEND_TICKS: u32 = 5;
const NEVER: u32 = u32::MAX;
const IDLE: Duration = Duration::from_secs(5);
const MAX_BACKLOG: usize = 512 << 10;
const MAX_SEGS: usize = 40; // GSO: at most 64 segments / 64 KB per send
const LEAVE_IDS: usize = 300;
const PACE_CHUNK: usize = 32 << 10; // bytes released per pacing step
/// During a fan-out the sockets are swept at most this often: a pacing step is
/// ~0.1 ms, so sweeping at every step is mostly empty recvfrom calls.
const SWEEP: Duration = Duration::from_millis(1);

#[derive(Default)]
pub struct Stats {
    pub bytes: AtomicU64,
    pub dgrams: AtomicU64,
    pub drops: AtomicU64,
    pub retries: AtomicU64, // waits for room in a full send buffer
    pub rel_bytes: AtomicU64, // new reliable bytes queued (INFO/LEAVE churn shows here)
    pub fan_ns_max: AtomicU64,
    pub busy_ns: AtomicU64, // fan-out busy time, all workers
    pub send_ns: AtomicU64, // inside sendmmsg
    pub recv_ns: AtomicU64, // inside recv_all (incl. during pacing waits)
}

/// One worker's counts since its last publish: plain integers, so the per-datagram
/// and per-player paths never write a cache line another worker writes.
#[derive(Default)]
struct Counts {
    bytes: u64,
    dgrams: u64,
    drops: u64,
    retries: u64,
    rel_bytes: u64,
    send_ns: u64,
    recv_ns: u64,
    pad: u64,
}

impl Counts {
    /// Add to the shared stats (once per snapshot) and start over.
    fn publish(&mut self, st: &Stats) {
        let c = std::mem::take(self);
        for (a, v) in [(&st.bytes, c.bytes), (&st.dgrams, c.dgrams), (&st.drops, c.drops), (&st.retries, c.retries), (&st.rel_bytes, c.rel_bytes), (&st.send_ns, c.send_ns), (&st.recv_ns, c.recv_ns), (&PAD, c.pad)] {
            if v > 0 {
                a.fetch_add(v, Relaxed);
            }
        }
    }
}

/// What the coordinator and a worker share.
pub struct Shared {
    pub inbox: Mutex<Vec<In>>,
    pub snaps: Mutex<VecDeque<Arc<Snap>>>,
    pub waker: Waker,
}

struct Rel {
    seq: u32,
    body: Vec<u8>,
    sent: u32,
    tries: u8, // resend backoff: next resend after RESEND_TICKS << tries
}

struct Sess {
    addr: SocketAddr,
    sock: usize,
    id: u32,
    nonce: u64,
    gen: u32,
    slot: u32,
    born: Instant,
    last_rx: Instant,
    out: VecDeque<Rel>,
    out_bytes: usize,
    next_seq: u32,
    recv_next: u32,
    ooo: BTreeMap<u32, Vec<u8>>,
    pending: Vec<u8>, // this tick's reliable frames from the coordinator
    spawned: Vec<u32>, // newcomers given INFO since this viewer's last survey
    last_use: Option<u32>, // USE lives here: answered on arrival, not at the next tick
    balance: u64,
}

pub struct Worker {
    idx: u16,
    socks: Vec<UdpSocket>,
    sess: Vec<Option<Sess>>,
    order: Vec<u32>, // fan-out visit order: sessions grouped by socket
    gens: Vec<u32>,
    free: Vec<u32>,
    by_addr: HashMap<SocketAddr, u32>,
    secret: RandomState,
    t0: Instant,
    inbox: Vec<In>,
    shared: Arc<Shared>,
    stats: Arc<Stats>,
    // scratch
    runs: Vec<(u32, u32)>,
    infos: Vec<u32>,
    leaves: Vec<u32>,
    rel: Vec<u8>,
    rbuf: Vec<u8>,
    uses: Vec<(u32, u32)>, // (session, USE seq) parsed from the datagram in hand
    ubuf: Vec<u8>,
    rng: crate::rules::SplitMix64,
    cur_tick: u32,  // tick of the snapshot being (or last) fanned out
    done_tick: u32, // last tick fully sent to every session
    tick_bytes: usize, // bytes this worker sent last tick (pacing estimate)
    tx: Tx,
    waited: Duration, // pacing waits during the current fan-out
    spk: [u64; 6], // this tick: view, rel, enc ns; INFO count, LEAVE count, rel bytes (spike diagnostics)
    spk_last: Option<Instant>,
    rx_now: Instant, // clock at the start of the current recv_all
}

pub fn spawn(idx: u16, socks: Vec<std::net::UdpSocket>, stats: Arc<Stats>, secret: RandomState) -> std::io::Result<Arc<Shared>> {
    let poll = Poll::new()?;
    let waker = Waker::new(poll.registry(), Token(usize::MAX))?;
    let mut ms = Vec::new();
    for (i, s) in socks.into_iter().enumerate() {
        s.set_nonblocking(true)?;
        set_bufs(&s);
        let mut m = UdpSocket::from_std(s);
        poll.registry().register(&mut m, Token(i), Interest::READABLE)?;
        ms.push(m);
    }
    let shared = Arc::new(Shared { inbox: Mutex::new(Vec::new()), snaps: Mutex::new(VecDeque::new()), waker });
    let rng_seed = secret.hash_one(idx);
    let w = Worker {
        idx,
        socks: ms,
        sess: Vec::new(),
        order: Vec::new(),
        gens: Vec::new(),
        free: Vec::new(),
        by_addr: HashMap::new(),
        secret,
        t0: Instant::now(),
        inbox: Vec::new(),
        shared: shared.clone(),
        stats,
        runs: Vec::new(),
        infos: Vec::new(),
        leaves: Vec::new(),
        rel: Vec::new(),
        rbuf: vec![0u8; 65536],
        tx: Tx::default(),
        uses: Vec::new(),
        ubuf: Vec::new(),
        rng: crate::rules::SplitMix64(rng_seed),
        cur_tick: 0,
        done_tick: 0,
        tick_bytes: 0,
        waited: Duration::ZERO,
        spk: [0; 6],
        spk_last: None,
        rx_now: Instant::now(),
    };
    std::thread::Builder::new().name(format!("net-{idx}")).spawn(move || w.run(poll))?;
    Ok(shared)
}

/// A/B switches for the official box, all OFF by default (read once):
///   LW_ZC=1          MSG_ZEROCOPY on the GSO sends (buffers held until the kernel says done)
///   LW_REUSEPORT=1   every worker gets its own SO_REUSEPORT socket on each of the 16 ports
///                    (kernel 4-tuple hash picks the worker); =cpu: a CBPF program picks
///                    the worker on the CPU that received the packet, workers pinned to those CPUs
///   LW_BUSYPOLL=N    SO_BUSY_POLL N us on every socket (1 means 50); pair with the
///                    net.core.busy_poll / busy_read sysctls
pub struct Flags {
    pub zc: bool,
    pub reuseport: u8, // 0 off, 1 hash, 2 cpu
    pub busy_poll: i32,
    pub skip: bool, // LW_SKIP=1: a worker two snapshots behind skips to catch up (skip_now)
    pub skip_eager: bool, // LW_SKIP=eager: skip whenever a newer snapshot is queued
    pub skip_test: bool, // LW_SKIP=test: LW_SKIP=1, and also run every 40th snapshot dry (correctness check only)
    pub pace: Duration, // LW_PACE_MS=N: a worker spreads its players' ticks over N of the 50 ms (default 40, 0 = no pacing)
    pub stall: Vec<(u32, u64)>, // LW_STALL=tick:ms,...: test only, every worker freezes that long at that tick
}
pub fn flags() -> &'static Flags {
    static F: std::sync::OnceLock<Flags> = std::sync::OnceLock::new();
    F.get_or_init(|| {
        let v = |k: &str| std::env::var(k).unwrap_or_default();
        Flags {
            zc: v("LW_ZC") == "1",
            reuseport: match v("LW_REUSEPORT").as_str() {
                "1" => 1,
                "cpu" => 2,
                _ => 0,
            },
            busy_poll: match v("LW_BUSYPOLL").parse::<i32>() {
                Ok(1) => 50,
                Ok(n) if n > 0 => n,
                _ => 0,
            },
            skip: matches!(v("LW_SKIP").as_str(), "1" | "eager" | "test"),
            skip_eager: v("LW_SKIP") == "eager",
            skip_test: v("LW_SKIP") == "test",
            pace: Duration::from_millis(v("LW_PACE_MS").parse().unwrap_or(40).min(50)),
            stall: v("LW_STALL").split(',').filter_map(|p| p.split_once(':')).filter_map(|(t, ms)| Some((t.parse().ok()?, ms.parse().ok()?))).collect(),
        }
    })
}
/// Straight snapshots one behind before LW_SKIP=1 skips one to clear the backlog.
const LATE_RUN: u32 = 20;

/// LW_SKIP: run this snapshot dry? `behind` = newer snapshots queued, `late` = how
/// many in a row had any. One behind is 50-98 ms late, and 5% of ticks may be over
/// 50 ms late, but only 0.5% may be missed: so send it, unless the backlog stands.
/// Two behind is over the 100 ms limit already: skip.
fn skip_now(behind: usize, late: &mut u32, eager: bool) -> bool {
    if behind == 0 {
        *late = 0;
        return false;
    }
    *late += 1;
    if behind == 1 && !eager && *late <= LATE_RUN {
        return false;
    }
    if behind == 1 {
        *late = 0; // the next one is the newest
    }
    true
}

/// Frames carried over from a skipped snapshot go out under the sending tick's number
/// (PROTOCOL.md, Ticks). A HOTSPOT from the previous period keeps its own: its spot
/// is right only for that tick.
fn restamp(b: &mut [u8], tick: u32) {
    let every = crate::rules::HOT_EVERY;
    let mut p = 0;
    while p + 7 <= b.len() {
        let len = u16::from_le_bytes([b[p], b[p + 1]]) as usize;
        let old = u32::from_le_bytes(b[p + 3..p + 7].try_into().unwrap());
        if b[p + 2] == S_LEAVE || b[p + 2] == S_HOTSPOT && old / every == tick / every {
            b[p + 3..p + 7].copy_from_slice(&tick.to_le_bytes());
        }
        p += 2 + len;
    }
}

/// Snapshots a worker ran dry under LW_SKIP (bookkeeping only, nothing sent).
pub static SKIPPED: AtomicU64 = AtomicU64::new(0);
/// Zero-copy counters: sends made zero-copy, completions the kernel had to copy
/// anyway (SO_EE_CODE_ZEROCOPY_COPIED: zero-copy buys nothing there), ENOBUFS fallbacks.
pub static ZC: [AtomicU64; 3] = [const { AtomicU64::new(0) }; 3];
/// Workers, for LW_REUSEPORT=cpu pinning.
pub static NW: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(1);

/// One SO_REUSEPORT UDP socket on 0.0.0.0:port.
#[cfg(target_os = "linux")]
pub fn reuseport_socket(port: u16) -> std::io::Result<std::net::UdpSocket> {
    use std::os::fd::FromRawFd;
    unsafe {
        let fd = libc::socket(libc::AF_INET, libc::SOCK_DGRAM | libc::SOCK_CLOEXEC, 0);
        if fd < 0 {
            return Err(std::io::Error::last_os_error());
        }
        let s = std::net::UdpSocket::from_raw_fd(fd);
        let one: libc::c_int = 1;
        if libc::setsockopt(fd, libc::SOL_SOCKET, libc::SO_REUSEPORT, &one as *const _ as *const _, 4) != 0 {
            return Err(std::io::Error::last_os_error());
        }
        let a = libc::sockaddr_in { sin_family: libc::AF_INET as _, sin_port: port.to_be(), sin_addr: libc::in_addr { s_addr: 0 }, sin_zero: [0; 8] };
        if libc::bind(fd, &a as *const _ as *const _, std::mem::size_of::<libc::sockaddr_in>() as _) != 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(s)
    }
}

/// Steer the reuseport group of `s` by receiving CPU: socket index = cpu % nw,
/// i.e. worker cpu % nw (the group's sockets were bound in worker order).
#[cfg(target_os = "linux")]
pub fn attach_cpu_bpf(s: &std::net::UdpSocket, nw: usize) -> std::io::Result<()> {
    use std::os::fd::AsRawFd;
    const SKF_AD_CPU: u32 = (-0x1000i32 + 36) as u32; // SKF_AD_OFF + SKF_AD_CPU
    let mut prog = [
        libc::sock_filter { code: 0x20, jt: 0, jf: 0, k: SKF_AD_CPU },   // BPF_LD|BPF_W|BPF_ABS: A = cpu
        libc::sock_filter { code: 0x94, jt: 0, jf: 0, k: nw as u32 },    // BPF_ALU|BPF_MOD|BPF_K: A %= nw
        libc::sock_filter { code: 0x16, jt: 0, jf: 0, k: 0 },            // BPF_RET|BPF_A
    ];
    let fp = libc::sock_fprog { len: prog.len() as u16, filter: prog.as_mut_ptr() };
    const SO_ATTACH_REUSEPORT_CBPF: libc::c_int = 51;
    let r = unsafe { libc::setsockopt(s.as_raw_fd(), libc::SOL_SOCKET, SO_ATTACH_REUSEPORT_CBPF, &fp as *const _ as *const _, std::mem::size_of::<libc::sock_fprog>() as _) };
    if r != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

/// LW_REUSEPORT=cpu: pin worker `idx` to the allowed CPUs c with c % nw == idx.
#[cfg(target_os = "linux")]
fn pin_worker(idx: usize) {
    let nw = NW.load(Relaxed).max(1);
    unsafe {
        let mut all: libc::cpu_set_t = std::mem::zeroed();
        if libc::sched_getaffinity(0, std::mem::size_of::<libc::cpu_set_t>(), &mut all) != 0 {
            return;
        }
        let mut mine: libc::cpu_set_t = std::mem::zeroed();
        let mut n = 0;
        for c in 0..libc::CPU_SETSIZE as usize {
            if libc::CPU_ISSET(c, &all) && c % nw == idx {
                libc::CPU_SET(c, &mut mine);
                n += 1;
            }
        }
        if n > 0 && libc::sched_setaffinity(0, std::mem::size_of::<libc::cpu_set_t>(), &mine) == 0 {
            eprintln!("LW_REUSEPORT=cpu: worker {idx} pinned to {n} CPUs (c % {nw} == {idx})");
        }
    }
}
#[cfg(not(target_os = "linux"))]
fn pin_worker(_: usize) {}

/// 32 MB socket buffers: forced past rmem_max/wmem_max when we hold
/// CAP_NET_ADMIN (Linux), else the biggest the OS allows (macOS caps at 8 MB).
fn set_bufs(s: &std::net::UdpSocket) {
    use std::os::fd::AsRawFd;
    let sz = std::mem::size_of::<libc::c_int>() as libc::socklen_t;
    let set = |opt: libc::c_int, v: libc::c_int| unsafe { libc::setsockopt(s.as_raw_fd(), libc::SOL_SOCKET, opt, &v as *const _ as *const _, sz) } == 0;
    #[cfg(target_os = "linux")]
    let pairs = [(libc::SO_SNDBUF, libc::SO_SNDBUFFORCE), (libc::SO_RCVBUF, libc::SO_RCVBUFFORCE)];
    #[cfg(not(target_os = "linux"))]
    let pairs = [(libc::SO_SNDBUF, libc::SO_SNDBUF), (libc::SO_RCVBUF, libc::SO_RCVBUF)];
    // DF set: the kernel skips the shared IP-id hash per datagram (J-021)
    #[cfg(target_os = "linux")]
    unsafe {
        let v: libc::c_int = libc::IP_PMTUDISC_DO;
        libc::setsockopt(s.as_raw_fd(), libc::IPPROTO_IP, libc::IP_MTU_DISCOVER, &v as *const _ as *const _, sz);
    }
    #[cfg(target_os = "linux")]
    {
        let f = flags();
        if f.busy_poll > 0 && !set(libc::SO_BUSY_POLL, f.busy_poll) {
            eprintln!("LW_BUSYPOLL: SO_BUSY_POLL {} failed: {}", f.busy_poll, std::io::Error::last_os_error());
        }
        const SO_ZEROCOPY: libc::c_int = 60;
        if f.zc && !set(SO_ZEROCOPY, 1) {
            eprintln!("LW_ZC: SO_ZEROCOPY failed ({}): sending with copies", std::io::Error::last_os_error());
            ZC_OFF.store(true, Relaxed);
        }
    }
    for (opt, force) in pairs {
        let mut v: libc::c_int = 32 << 20;
        if set(force, v) {
            continue;
        }
        while v >= 1 << 20 && !set(opt, v) {
            v /= 2;
        }
    }
}

/// Bytes handed to the kernel per wall-clock millisecond (a 256 ms ring), so
/// the coordinator can report the worst 1 ms send burst: the shape the NIC sees.
/// Zero padding added to non-last GSO segments (bytes).
/// Diagnostic: ns in view(), reliable handling, packet encoding.
pub static DIAG: [AtomicU64; 4] = [const { AtomicU64::new(0) }; 4]; // view, rel, enc ns; INFO count
pub static PAD: AtomicU64 = AtomicU64::new(0);
pub static BURST: [AtomicU64; 256] = [const { AtomicU64::new(0) }; 256];

pub fn now_ms() -> u64 {
    static T0: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
    T0.get_or_init(Instant::now).elapsed().as_millis() as u64
}

impl Worker {
    /// Read everything waiting on our sockets and hand client frames to the coordinator.
    fn recv_all(&mut self) {
        let t = Instant::now();
        self.rx_now = t; // one clock read per batch, not per datagram
        let mut buf = std::mem::take(&mut self.rbuf);
        for s in 0..self.socks.len() {
            loop {
                match self.socks[s].recv_from(&mut buf) {
                    Ok((n, addr)) => self.on_dgram(s, &buf[..n], addr),
                    Err(e) if e.kind() == ErrorKind::WouldBlock => break,
                    Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
        }
        self.rbuf = buf;
        if !self.inbox.is_empty() {
            self.shared.inbox.lock().unwrap().append(&mut self.inbox);
        }
        self.tx.cnt.recv_ns += t.elapsed().as_nanos() as u64;
    }

    /// recv_all, unless the last sweep started less than SWEEP ago.
    fn sweep(&mut self) {
        if self.rx_now.elapsed() >= SWEEP {
            self.recv_all();
        }
    }

    fn run(mut self, mut poll: Poll) {
        if flags().reuseport == 2 {
            pin_worker(self.idx as usize);
        }
        self.tx.zc = flags().zc && !ZC_OFF.load(Relaxed);
        let mut events = Events::with_capacity(64);
        let mut last_sweep = Instant::now();
        let mut late = 0u32;
        loop {
            let _ = poll.poll(&mut events, Some(Duration::from_millis(10)));
            self.recv_all();
            loop {
                let (snap, mut behind) = {
                    let mut q = self.shared.snaps.lock().unwrap();
                    let Some(snap) = q.pop_front() else { break };
                    (snap, q.len())
                };
                if let Some(&(_, ms)) = flags().stall.iter().find(|s| s.0 == snap.tick) {
                    std::thread::sleep(Duration::from_millis(ms));
                    behind = self.shared.snaps.lock().unwrap().len();
                }
                // LW_SKIP: run this one dry (events, view, INFO/LEAVE carried into the
                // next sent tick) and catch up.
                if flags().skip && (skip_now(behind, &mut late, flags().skip_eager) || flags().skip_test && snap.tick % 40 == 7) {
                    self.fanout(&snap, true);
                    self.tx.cnt.publish(&self.stats);
                    SKIPPED.fetch_add(1, Relaxed);
                    continue;
                }
                let t = Instant::now();
                self.waited = Duration::ZERO;
                self.spk = [0; 6];
                self.tx.send_ns = 0;
                self.fanout(&snap, false);
                // busy time only: deliberate pacing waits don't count
                let busy = t.elapsed().saturating_sub(self.waited).as_nanos() as u64;
                if busy > 40_000_000 && self.spk_last.is_none_or(|l| l.elapsed() >= Duration::from_secs(2)) {
                    self.spk_last = Some(Instant::now());
                    let ms = |ns: u64| ns as f64 / 1e6;
                    let k = &self.spk;
                    eprintln!(
                        "spike w{} tick {} | busy {:.1} wall {:.1} | view {:.1} rel {:.1} enc {:.1} send {:.1} ms | info {} leave {} rel {} KB | queued behind {}",
                        self.idx, snap.tick, ms(busy), t.elapsed().as_secs_f64() * 1e3, ms(k[0]), ms(k[1]), ms(k[2]), ms(self.tx.send_ns), k[3], k[4], k[5] >> 10, behind
                    );
                }
                self.stats.fan_ns_max.fetch_max(busy, Relaxed);
                self.stats.busy_ns.fetch_add(busy, Relaxed);
                self.tx.cnt.publish(&self.stats);
            }
            if last_sweep.elapsed() >= Duration::from_millis(100) {
                last_sweep = Instant::now();
                let now = last_sweep;
                for i in 0..self.sess.len() {
                    let dead = self.sess[i].as_ref().is_some_and(|s| now - s.last_rx > IDLE || (s.slot == u32::MAX && now - s.born > IDLE));
                    if dead {
                        self.close(i as u32, true);
                    }
                }
                if !self.inbox.is_empty() {
                    self.shared.inbox.lock().unwrap().append(&mut self.inbox);
                }
            }
        }
    }

    /// Receive until `due`, unless a newer snapshot is already waiting.
    fn wait_until(&mut self, due: Instant) {
        let t = Instant::now();
        self.wait_inner(due);
        self.waited += t.elapsed();
    }

    fn wait_inner(&mut self, due: Instant) {
        loop {
            self.sweep();
            let now = Instant::now();
            if now >= due || !self.shared.snaps.lock().unwrap().is_empty() {
                return;
            }
            std::thread::sleep((due - now).min(Duration::from_millis(1)));
        }
    }

    fn cookie(&self, addr: SocketAddr, nonce: u64, epoch: u64) -> u64 {
        let mut h = self.secret.build_hasher();
        (addr, nonce, epoch).hash(&mut h);
        h.finish()
    }

    fn key(&self, i: u32) -> SessKey {
        SessKey { worker: self.idx, idx: i, gen: self.gens[i as usize] }
    }

    fn close(&mut self, i: u32, bye: bool) {
        let Some(s) = self.sess[i as usize].take() else { return };
        if bye {
            let mut d = vec![K_BYE];
            d.extend_from_slice(&s.id.to_le_bytes());
            let _ = self.socks[s.sock].send_to(&d, s.addr);
        }
        self.by_addr.remove(&s.addr);
        self.inbox.push(In::Close(self.key(i)));
        self.gens[i as usize] += 1;
        self.free.push(i);
    }

    fn on_dgram(&mut self, sock: usize, d: &[u8], addr: SocketAddr) {
        let u64at = |i: usize| u64::from_le_bytes(d[i..i + 8].try_into().unwrap());
        match d.first() {
            Some(&K_HELLO) if d.len() >= HELLO_MIN => {
                let nonce = u64at(1);
                let mut r = vec![K_CHALLENGE];
                r.extend_from_slice(&nonce.to_le_bytes());
                r.extend_from_slice(&self.cookie(addr, nonce, self.t0.elapsed().as_secs() / 10).to_le_bytes());
                let _ = self.socks[sock].send_to(&r, addr);
            }
            Some(&K_CONNECT) if d.len() >= 17 => {
                let (nonce, cookie) = (u64at(1), u64at(9));
                let e = self.t0.elapsed().as_secs() / 10;
                if cookie != self.cookie(addr, nonce, e) && cookie != self.cookie(addr, nonce, e.wrapping_sub(1)) {
                    return;
                }
                if let Some(&i) = self.by_addr.get(&addr) {
                    let s = self.sess[i as usize].as_ref().unwrap();
                    if s.nonce == nonce {
                        let id = s.id;
                        return self.accept(sock, addr, nonce, id); // our ACCEPT was lost
                    }
                    self.close(i, false);
                }
                let i = self.free.pop().unwrap_or_else(|| {
                    self.sess.push(None);
                    self.gens.push(0);
                    (self.sess.len() - 1) as u32
                });
                let id = (self.cookie(addr, nonce, u64::MAX) as u32) | 1;
                let now = Instant::now();
                self.sess[i as usize] = Some(Sess {
                    addr,
                    sock,
                    id,
                    nonce,
                    gen: self.gens[i as usize],
                    slot: u32::MAX,
                    born: now,
                    last_rx: now,
                    out: VecDeque::new(),
                    out_bytes: 0,
                    next_seq: 1,
                    recv_next: 1,
                    ooo: BTreeMap::new(),
                    pending: Vec::new(),
                    spawned: Vec::new(),
                    last_use: None,
                    balance: 0,
                });
                self.by_addr.insert(addr, i);
                self.accept(sock, addr, nonce, id);
            }
            Some(&K_DATA) if d.len() >= HDR => {
                let Some(&i) = self.by_addr.get(&addr) else { return };
                let key = self.key(i);
                let s = self.sess[i as usize].as_mut().unwrap();
                let u32at = |p: usize| u32::from_le_bytes(d[p..p + 4].try_into().unwrap());
                if u32at(1) != s.id {
                    return;
                }
                s.last_rx = self.rx_now;
                let ack = u32at(5);
                while s.out.front().is_some_and(|m| m.seq < ack) {
                    s.out_bytes -= s.out.pop_front().unwrap().body.len();
                }
                let nrel = u16::from_le_bytes([d[19], d[20]]) as usize;
                let mut p = HDR;
                let mut ok = true;
                for _ in 0..nrel {
                    if d.len() < p + 6 {
                        ok = false;
                        break;
                    }
                    let seq = u32at(p);
                    let len = u16::from_le_bytes([d[p + 4], d[p + 5]]) as usize;
                    p += 6;
                    if d.len() < p + len {
                        ok = false;
                        break;
                    }
                    let body = &d[p..p + len];
                    p += len;
                    if seq < s.recv_next {
                        continue;
                    }
                    if seq > s.recv_next {
                        if s.ooo.len() < 64 {
                            s.ooo.entry(seq).or_insert_with(|| body.to_vec());
                        }
                        continue;
                    }
                    ok &= parse_frames(body, key, &mut self.inbox, &mut self.uses);
                    s.recv_next += 1;
                    while let Some(b) = s.ooo.remove(&s.recv_next) {
                        ok &= parse_frames(&b, key, &mut self.inbox, &mut self.uses);
                        s.recv_next += 1;
                    }
                }
                for k in 0..self.uses.len() {
                    let (u, seq) = self.uses[k];
                    self.on_use(u, seq);
                }
                self.uses.clear();
                if !ok {
                    self.close(i, true); // malformed core frame
                }
            }
            Some(&K_BYE) if d.len() >= 5 => {
                if let Some(&i) = self.by_addr.get(&addr) {
                    if self.sess[i as usize].as_ref().unwrap().id.to_le_bytes() == d[1..5] {
                        self.close(i, false);
                    }
                }
            }
            _ => {}
        }
    }

    /// USE is answered the moment it arrives, in its own datagram: reliable only,
    /// naming the last tick already sent in full (PROTOCOL.md, seg/nseg).
    fn on_use(&mut self, i: u32, seq: u32) {
        let Some(s) = self.sess[i as usize].as_mut().filter(|s| s.slot != u32::MAX) else { return };
        let tick = self.cur_tick;
        let mut body = Vec::with_capacity(20);
        let key = SessKey { worker: self.idx, idx: i, gen: s.gen };
        if s.last_use.is_some_and(|t| tick.wrapping_sub(t) < crate::rules::USE_COOLDOWN) {
            frame(&mut body, S_REJECT, |o| o.extend_from_slice(&[C_USE, 15]));
            self.inbox.push(In::Msg(key, Msg::UseRejected));
        } else {
            s.last_use = Some(tick);
            let (o, reward) = crate::rules::roll_use(&mut self.rng);
            s.balance += reward;
            let bal = s.balance;
            // the game (coordinator) judges the catch and answers with CATCH
            self.inbox.push(In::Msg(key, Msg::Used { seq, outcome: o as u8, tick }));
            frame(&mut body, S_RESULT, |b| {
                b.extend_from_slice(&seq.to_le_bytes());
                b.extend_from_slice(&o.to_le_bytes());
                b.extend_from_slice(&bal.to_le_bytes());
            });
        }
        let rseq = s.next_seq;
        s.next_seq += 1;
        s.out_bytes += body.len();
        self.ubuf.clear();
        let mut pk = Pk::new(&mut self.ubuf, (s.id, s.recv_next, self.done_tick, s.next_seq));
        pk.rel(rseq, &body);
        pk.finish();
        s.out.push_back(Rel { seq: rseq, body, sent: tick, tries: 0 });
        let _ = self.socks[s.sock].send_to(&self.ubuf, s.addr);
    }

    fn accept(&self, sock: usize, addr: SocketAddr, nonce: u64, id: u32) {
        let mut r = vec![K_ACCEPT];
        r.extend_from_slice(&nonce.to_le_bytes());
        r.extend_from_slice(&id.to_le_bytes());
        let _ = self.socks[sock].send_to(&r, addr);
    }

    // ------------------------------------------------------------ fan-out

    /// `dry`: bookkeeping only (events, view history, INFO/LEAVE owed), nothing sent;
    /// the reliable frames wait in `pending` for the next sent tick.
    fn fanout(&mut self, snap: &Snap, dry: bool) {
        self.cur_tick = snap.tick;
        let we = &snap.events[self.idx as usize];
        for ev in &we.evs {
            let Some(s) = self.sess[ev.key.idx as usize].as_mut().filter(|s| s.gen == ev.key.gen) else { continue };
            if ev.kill {
                self.close(ev.key.idx, true);
                continue;
            }
            if ev.slot != u32::MAX {
                s.slot = ev.slot;
            }
            s.pending.extend_from_slice(&we.bytes[ev.a as usize..ev.b as usize]);
        }
        // Paced by bytes: this tick's bytes (estimated from the last tick) leave
        // evenly over LW_PACE_MS, a PACE_CHUNK at a time, so a heavy stretch of players
        // doesn't bunch. A worker that is behind (another snapshot already queued)
        // doesn't wait.
        let (t0, n) = (Instant::now(), self.sess.len());
        let est = self.tick_bytes.max(PACE_CHUNK) as f64 * 1.25; // RFC 9002 7.7: pace a bit faster than the estimate
        let (mut sent, mut mark) = (0usize, PACE_CHUNK);
        let carried = flags().skip && !dry; // pending may hold frames of skipped snapshots
        // socket by socket, so each pacing step fills one socket's sendmmsg
        let mut order = std::mem::take(&mut self.order);
        order.clear();
        for k in 0..self.socks.len() {
            order.extend((0..n as u32).filter(|&i| self.sess[i as usize].as_ref().is_some_and(|s| s.sock == k)));
        }
        for (j, &i) in order.iter().enumerate() {
            let i = i as usize;
            if sent >= mark {
                mark = sent + PACE_CHUNK;
                self.tx.flush(&self.socks);
                self.wait_until(t0 + flags().pace.mul_f64((sent as f64 / est).min(1.0)));
            } else if j % 128 == 127 {
                self.sweep(); // keep inbound flowing during a long fan-out
            }
            let Some(s) = self.sess[i].as_mut() else { continue };
            if s.slot == u32::MAX {
                continue;
            }
            let slot = s.slot as usize;
            // diagnostics time every 16th viewer and scale up: clock reads were 3% of CPU
            let timed = j % 16 == 0;
            let clk = || if timed { Some(Instant::now()) } else { None };
            let ns = |a: Option<Instant>, b: Option<Instant>| a.zip(b).map_or(0, |(a, b)| 16 * (b - a).as_nanos() as u64);
            let tv = clk();
            view(snap, slot, &mut s.spawned, &mut self.runs, &mut self.infos, &mut self.leaves);
            let tv1 = clk();
            self.spk[0] += ns(tv, tv1);
            self.spk[3] += self.infos.len() as u64;
            self.spk[4] += self.leaves.len() as u64;
            // reliable: coordinator events, broadcast, then INFO / LEAVE
            let rel = &mut self.rel;
            rel.clear();
            rel.append(&mut s.pending);
            if carried {
                restamp(rel, snap.tick);
            }
            rel.extend_from_slice(&snap.bcast);
            for &it in &self.infos {
                let q = snap.islot[it as usize] as usize;
                let nm = &snap.names[q];
                frame(rel, S_INFO, |o| {
                    o.extend_from_slice(&snap.iid[it as usize].to_le_bytes());
                    o.extend_from_slice(&nm[..1 + nm[0] as usize]);
                });
            }
            for ids in self.leaves.chunks(LEAVE_IDS) {
                frame(rel, S_LEAVE, |o| {
                    o.extend_from_slice(&snap.tick.to_le_bytes());
                    o.extend_from_slice(&(ids.len() as u16).to_le_bytes());
                    for id in ids {
                        o.extend_from_slice(&id.to_le_bytes());
                    }
                });
            }
            if dry {
                s.pending.extend_from_slice(rel);
                continue;
            }
            self.tx.cnt.rel_bytes += rel.len() as u64;
            self.spk[5] += rel.len() as u64;
            split_frames(rel, |c| {
                s.out.push_back(Rel { seq: s.next_seq, body: c.to_vec(), sent: NEVER, tries: 0 });
                s.next_seq += 1;
                s.out_bytes += c.len();
            });
            if s.out_bytes > MAX_BACKLOG {
                self.close(i as u32, true); // stopped acking
                continue;
            }
            let tick = snap.tick;
            let tv2 = clk();
            self.spk[1] += ns(tv1, tv2);
            let mut pk = Pk::new(&mut self.tx.buf, (s.id, s.recv_next, tick, s.next_seq));
            for m in s.out.iter_mut() {
                if m.sent == NEVER {
                    pk.rel(m.seq, &m.body);
                    m.sent = tick;
                } else if tick.wrapping_sub(m.sent) >= RESEND_TICKS << m.tries {
                    pk.rel(m.seq, &m.body);
                    m.sent = tick;
                    m.tries = (m.tries + 1).min(3);
                }
            }
            pk.state(tick, &snap.recs, &self.runs);
            pk.tick_end(tick, snap.move_seq[slot], snap.x[slot], snap.y[slot], snap.flags[slot], snap.layer[slot]);
            let (start, pad) = pk.finish();
            self.tx.cnt.pad += pad;
            self.spk[2] += ns(tv2, clk());
            sent += self.tx.buf.len() - start;
            let (sock, addr) = (s.sock, s.addr);
            self.tx.push(sock, addr, start, &self.socks);
        }
        self.order = order;
        self.tx.flush(&self.socks);
        if dry {
            return; // pacing estimate and diagnostics describe sent ticks only
        }
        self.tick_bytes = sent;
        for k in 0..4 {
            DIAG[k].fetch_add(self.spk[k], Relaxed);
        }
        self.done_tick = snap.tick;
    }
}

/// Parse a reliable message's frames. False = malformed core frame.
fn parse_frames(b: &[u8], key: SessKey, inbox: &mut Vec<In>, uses: &mut Vec<(u32, u32)>) -> bool {
    let mut p = 0;
    while p < b.len() {
        if b.len() - p < 3 {
            return false;
        }
        let len = u16::from_le_bytes([b[p], b[p + 1]]) as usize;
        if len == 0 || b.len() - p - 2 < len {
            return false;
        }
        let (op, pl) = (b[p + 2], &b[p + 3..p + 2 + len]);
        p += 2 + len;
        let f32at = |i: usize| f32::from_le_bytes(pl[i..i + 4].try_into().unwrap());
        let u32at = |i: usize| u32::from_le_bytes(pl[i..i + 4].try_into().unwrap());
        let msg = match (op, pl.len()) {
            (C_HELLO, n) if n >= 1 && n == 1 + pl[0] as usize => Msg::Hello(String::from_utf8_lossy(&pl[1..]).into_owned()),
            (C_MOVE, 12) => Msg::Move { seq: u32at(0), dx: f32at(4), dy: f32at(8) },
            (C_USE, 4) => {
                uses.push((key.idx, u32at(0)));
                continue;
            }
            (C_LAYER, 5) => Msg::Layer { layer: pl[4] },
            (op, n) if op >= 0xA0 => match crate::world::ext_len(op) {
                Some(len) if len == n => {
                    let mut d = [0u8; 6];
                    d[..n].copy_from_slice(pl);
                    Msg::Ext { op, d }
                }
                _ => continue, // unknown or malformed extension: ignored
            },
            _ => return false,
        };
        inbox.push(In::Msg(key, msg));
    }
    true
}

/// Cut a run of whole frames into reliable messages of at most REL_MAX bytes.
fn split_frames(b: &[u8], mut f: impl FnMut(&[u8])) {
    let (mut start, mut p) = (0, 0);
    while p + 2 <= b.len() {
        let len = 2 + u16::from_le_bytes([b[p], b[p + 1]]) as usize;
        if p + len - start > REL_MAX && p > start {
            f(&b[start..p]);
            start = p;
        }
        p += len;
    }
    if p > start {
        f(&b[start..p]);
    }
}

/// Who `slot` sees this tick. Each viewer surveys every SURVEY ticks,
/// staggered by join tick: on a
/// survey tick q is in view iff within 150, INFO / LEAVE come from comparing
/// with the last survey (both positions SURVEY ticks ago), and every row in
/// view goes out. In between only rows within 50 go out; anyone there was in
/// view at the last survey (at most 80 away then), except newcomers, who get
/// INFO at once and are remembered in `spawned` until the next survey. So far
/// rows go every 4th tick and entering / leaving takes at most 3 ticks.
/// Players move at most 5 a tick, 40 of relative motion in 4 ticks: a survey
/// cell wholly within 110 holds nobody whose membership changed (unless it
/// holds a newcomer), and nobody beyond 190 was in view at the last survey.
fn view(snap: &Snap, slot: usize, spawned: &mut Vec<u32>, runs: &mut Vec<(u32, u32)>, infos: &mut Vec<u32>, leaves: &mut Vec<u32>) {
    const AOI2: f32 = 150.0 * 150.0;
    const NEAR2: f32 = 50.0 * 50.0;
    const OLD2: f32 = 130.0 * 130.0;
    const GONE2: f32 = 170.0 * 170.0;
    let vx4_l = |lo: f32, hi: f32, v: f32| (v - lo).abs().max((hi - v).abs()); // farthest edge
    runs.clear();
    infos.clear();
    leaves.clear();
    let t = snap.tick;
    let vb = snap.born[slot];
    let age = (t - vb) % SURVEY;
    let (survey, vnew) = (age == 0, vb == t);
    let last = t - age; // this viewer's latest survey (this tick on a survey tick)
    let (vx, vy, v4x, v4y) = (snap.x[slot], snap.y[slot], snap.x4[slot], snap.y4[slot]);
    if vnew {
        spawned.clear();
    }
    let me = snap.item_of[slot];
    fn push(runs: &mut Vec<(u32, u32)>, a: u32, b: u32) {
        if a >= b {
            return;
        }
        match runs.last_mut() {
            Some(l) if l.1 == a => l.1 = b,
            _ => runs.push((a, b)),
        }
    }
    let range = |runs: &mut Vec<(u32, u32)>, a: u32, b: u32| {
        if (a..b).contains(&me) {
            push(runs, a, me);
            push(runs, me + 1, b);
        } else {
            push(runs, a, b);
        }
    };
    let out = if survey { 190.0f32 } else { 50.0 };
    let (_, gy0) = cell_xy(0.0, (vy - out).max(0.0));
    let (_, gy1) = cell_xy(0.0, (vy + out).max(0.0));
    for gy in gy0..=gy1 {
        let (top, bot) = (gy as f32 * CELL, (gy + 1) as f32 * CELL);
        let dy_min = (top - vy).max(vy - bot).max(0.0);
        let dy_max = (vy - top).abs().max((bot - vy).abs());
        if dy_min > out {
            continue;
        }
        let w = (out * out - dy_min * dy_min).sqrt();
        let (gx0, _) = cell_xy((vx - w).max(0.0), 0.0);
        let (gx1, _) = cell_xy((vx + w).max(0.0), 0.0);
        for gx in gx0..=gx1 {
            let c = gy * GRID + gx;
            let (a, b) = (snap.st[2 * c], snap.st[2 * c + 2]);
            if a == b {
                continue;
            }
            let (left, right) = (gx as f32 * CELL, (gx + 1) as f32 * CELL);
            let dx_min = (left - vx).max(vx - right).max(0.0);
            let dx_max = (vx - left).abs().max((right - vx).abs());
            let dmin2 = dx_min * dx_min + dy_min * dy_min;
            let dmax2 = dx_max * dx_max + dy_max * dy_max;
            if dmin2 > out * out {
                continue;
            }
            let fresh = snap.cell_new[c / 64] >> (c % 64) & 1 == 1;
            let mut sel = [0u32; 64];
            if !survey {
                if !fresh && dmax2 <= NEAR2 {
                    range(runs, a, b);
                    continue;
                }
                let mut c0 = a;
                while c0 < b {
                    let c1 = (c0 + 64).min(b);
                    let mut n = 0usize;
                    for i in c0..c1 {
                        let (dx, dy) = (snap.ix[i as usize] - vx, snap.iy[i as usize] - vy);
                        sel[n] = i;
                        n += ((i != me) & (dx * dx + dy * dy <= NEAR2)) as usize;
                    }
                    for &i in &sel[..n] {
                        if fresh && snap.iborn[i as usize] > last {
                            let id = snap.iid[i as usize];
                            if !spawned.contains(&id) {
                                spawned.push(id);
                                infos.push(i);
                            }
                        }
                        push(runs, i, i + 1);
                    }
                    c0 = c1;
                }
                continue;
            }
            // in view now and at the last survey: every item of the cell is within
            // 150 now, and was within 150 of the viewer's old spot (items move at
            // most 20 units in SURVEY ticks), so no INFO/LEAVE can come from it
            let (ox, oy) = ((vx4_l(left, right, v4x)), (vx4_l(top, bot, v4y)));
            if !vnew && !fresh && dmax2 <= AOI2 && ox * ox + oy * oy <= OLD2 {
                range(runs, a, b);
                continue;
            }
            // out of view now and at the last survey: nothing to send or announce
            let (nx, ny) = ((left - v4x).max(v4x - right).max(0.0), (top - v4y).max(v4y - bot).max(0.0));
            if !fresh && dmin2 > AOI2 && (vnew || nx * nx + ny * ny > GONE2) {
                continue;
            }
            // branch-free selection in 64-item chunks: `now` is a coin flip in the
            // boundary band, so a branch on it mispredicts; transitions are rare
            let mut c0 = a;
            while c0 < b {
                let c1 = (c0 + 64).min(b);
                let mut n = 0usize;
                for i in c0..c1 {
                    let u = i as usize;
                    let (dx, dy) = (snap.ix[u] - vx, snap.iy[u] - vy);
                    let d2 = dx * dx + dy * dy;
                    let now = (d2 <= AOI2) & (i != me);
                    let (pdx, pdy) = (snap.i4x[u] - v4x, snap.i4y[u] - v4y);
                    let mut was = !vnew & (pdx * pdx + pdy * pdy <= AOI2) & (i != me);
                    if fresh && t - snap.iborn[u] < SURVEY && !vnew && i != me {
                        was = spawned.contains(&snap.iid[u]); // joined since the last survey
                    }
                    if now != was {
                        if now {
                            infos.push(i);
                        } else {
                            leaves.push(snap.iid[u]);
                        }
                    }
                    sel[n] = i;
                    n += now as usize;
                }
                for &i in &sel[..n] {
                    push(runs, i, i + 1);
                }
                c0 = c1;
            }
        }
    }
    if survey {
        if !vnew {
            for d in &snap.departed {
                let was = if t - d.born < SURVEY {
                    spawned.contains(&d.id)
                } else {
                    let (x, y) = d.p[(t - d.t0) as usize];
                    let (dx, dy) = (x - v4x, y - v4y);
                    dx * dx + dy * dy <= AOI2
                };
                if was {
                    leaves.push(d.id);
                }
            }
        }
        spawned.clear();
    }
}

/// Packs one client's tick as DGRAM-byte segments (the last may be shorter,
/// the others zero-padded) so the whole tick goes to the kernel as one GSO send.
struct Pk<'a> {
    buf: &'a mut Vec<u8>,
    first: usize, // where this client's packet starts
    start: usize, // where the current datagram starts
    nrel_at: usize,
    n: u16,
    segs: usize,
    pad: u64, // zero bytes added so far
    hdr: (u32, u32, u32, u32),
}

impl<'a> Pk<'a> {
    fn new(buf: &'a mut Vec<u8>, hdr: (u32, u32, u32, u32)) -> Self {
        let first = buf.len();
        let mut p = Pk { buf, first, start: first, nrel_at: 0, n: 0, segs: 0, pad: 0, hdr };
        p.open();
        p
    }
    fn open(&mut self) {
        self.start = self.buf.len();
        let (s, a, t, r) = self.hdr;
        self.buf.push(K_DATA);
        for v in [s, a, t, r] {
            self.buf.extend_from_slice(&v.to_le_bytes());
        }
        self.buf.extend_from_slice(&[self.segs as u8, 0, 0, 0]);
        self.nrel_at = self.start + 19;
        self.n = 0;
        self.segs += 1;
    }
    fn room(&self) -> usize {
        DGRAM - (self.buf.len() - self.start)
    }
    fn next(&mut self) {
        self.buf[self.nrel_at..self.nrel_at + 2].copy_from_slice(&self.n.to_le_bytes());
        self.pad += (self.start + DGRAM - self.buf.len()) as u64;
        self.buf.resize(self.start + DGRAM, 0);
        self.open();
    }
    fn rel(&mut self, seq: u32, body: &[u8]) {
        if 6 + body.len() > self.room() && self.buf.len() - self.start > HDR {
            self.next();
        }
        self.buf.extend_from_slice(&seq.to_le_bytes());
        self.buf.extend_from_slice(&(body.len() as u16).to_le_bytes());
        self.buf.extend_from_slice(body);
        self.n += 1;
    }
    /// STATE records from runs of the shared record buffer, as few frames as fit.
    fn state(&mut self, tick: u32, recs: &[u8], runs: &[(u32, u32)]) {
        let mut left: usize = runs.iter().map(|r| (r.1 - r.0) as usize).sum();
        let (mut r, mut at) = (0usize, runs.first().map_or(0, |r| r.0));
        while left > 0 {
            let fit = self.room().saturating_sub(9) / REC;
            if fit == 0 {
                self.next();
                continue;
            }
            let mut k = fit.min(left);
            left -= k;
            frame(self.buf, S_STATE, |o| {
                o.extend_from_slice(&tick.to_le_bytes());
                o.extend_from_slice(&(k as u16).to_le_bytes());
                while k > 0 {
                    let take = k.min((runs[r].1 - at) as usize);
                    o.extend_from_slice(&recs[at as usize * REC..(at as usize + take) * REC]);
                    k -= take;
                    at += take as u32;
                    if at == runs[r].1 && r + 1 < runs.len() {
                        r += 1;
                        at = runs[r].0;
                    }
                }
            });
        }
    }
    fn tick_end(&mut self, tick: u32, seq: u32, x: f32, y: f32, flags: u8, layer: u8) {
        if self.room() < 21 {
            self.next();
        }
        frame(self.buf, S_TICK_END, |o| {
            for v in [tick.to_le_bytes(), seq.to_le_bytes(), x.to_le_bytes(), y.to_le_bytes()] {
                o.extend_from_slice(&v);
            }
            o.extend_from_slice(&[flags, layer]);
        });
    }
    /// Patch the counts in; returns where this client's packet starts and its zero padding.
    fn finish(self) -> (usize, u64) {
        self.buf[self.nrel_at..self.nrel_at + 2].copy_from_slice(&self.n.to_le_bytes());
        for k in 0..self.segs {
            self.buf[self.first + k * DGRAM + 18] = self.segs as u8;
        }
        (self.first, self.pad)
    }
}

/// Set when SO_ZEROCOPY is refused: every worker then sends with copies.
static ZC_OFF: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Packed client ticks waiting for one batched send per socket.
#[derive(Default)]
struct Tx {
    buf: Vec<u8>,
    q: Vec<(usize, SocketAddr, usize, usize)>, // (sock, addr, start, segs)
    send_ns: u64, // this worker's send time (spike diagnostics)
    cnt: Counts,
    // LW_ZC: a flushed buffer stays pinned by the kernel until every zero-copy
    // send from it completes; it is reused only then.
    zc: bool,
    zc_next: Vec<u32>,               // per socket: id the kernel gives the next zero-copy send
    zc_done: Vec<u32>,               // per socket: every id below this has completed
    zc_early: Vec<Vec<(u32, u32)>>,  // per socket: completed ranges past zc_done (out of order)
    inflight: VecDeque<(Vec<u8>, Vec<(usize, u32)>)>, // buffer, (socket, ids needed below)
}

impl Tx {
    fn push(&mut self, sock: usize, addr: SocketAddr, start: usize, socks: &[UdpSocket]) {
        self.q.push((sock, addr, start, self.buf.len() - start));
        if self.q.len() >= 64 || self.buf.len() >= 1 << 20 {
            self.flush(socks);
        }
    }
    fn flush(&mut self, socks: &[UdpSocket]) {
        let mut bytes = 0u64;
        let mut need: Vec<(usize, u32)> = Vec::new();
        for s in 0..socks.len() {
            let mut sends: Vec<(SocketAddr, &[u8])> = Vec::new();
            for &(sock, addr, a, len) in &self.q {
                if sock == s {
                    // GSO takes at most MAX_SEGS segments per send
                    for c in self.buf[a..a + len].chunks(MAX_SEGS * DGRAM) {
                        sends.push((addr, c));
                    }
                }
            }
            let t = Instant::now();
            let (b, d, x, z) = send_all(&socks[s], &sends, self.zc, &mut self.cnt.retries);
            if z > 0 {
                if self.zc_next.len() < socks.len() {
                    for v in [&mut self.zc_next, &mut self.zc_done] {
                        v.resize(socks.len(), 0);
                    }
                    self.zc_early.resize(socks.len(), Vec::new());
                }
                self.zc_next[s] = self.zc_next[s].wrapping_add(z);
                need.push((s, self.zc_next[s]));
            }
            let ns = t.elapsed().as_nanos() as u64;
            self.cnt.send_ns += ns;
            self.send_ns += ns;
            bytes += b;
            self.cnt.dgrams += d;
            self.cnt.drops += x;
        }
        self.cnt.bytes += bytes;
        BURST[(now_ms() % 256) as usize].fetch_add(bytes, Relaxed);
        self.q.clear();
        if need.is_empty() {
            self.buf.clear();
        } else {
            let cap = self.buf.capacity();
            let full = std::mem::take(&mut self.buf);
            self.inflight.push_back((full, need));
            self.buf = self.free_buf(socks).unwrap_or_else(|| Vec::with_capacity(cap));
        }
    }

    /// A buffer the kernel no longer holds, oldest in flight first.
    fn free_buf(&mut self, socks: &[UdpSocket]) -> Option<Vec<u8>> {
        let ready = |tx: &Tx, need: &[(usize, u32)]| need.iter().all(|&(s, id)| tx.zc_done[s].wrapping_sub(id) as i32 >= 0);
        let t = Instant::now();
        loop {
            let (_, need) = self.inflight.front()?;
            if !ready(self, need) {
                for &(s, _) in need.clone().iter() {
                    self.reap(s, &socks[s]);
                }
            }
            let (_, need) = self.inflight.front()?;
            if ready(self, need) {
                let (mut b, _) = self.inflight.pop_front().unwrap();
                b.clear();
                return Some(b);
            }
            // many buffers out and none back yet: wait a little, else allocate
            if self.inflight.len() < 64 || t.elapsed() > Duration::from_millis(2) {
                return None;
            }
            std::hint::spin_loop();
        }
    }

    /// Read zero-copy completions off the socket's error queue.
    #[cfg(target_os = "linux")]
    fn reap(&mut self, s: usize, sock: &UdpSocket) {
        use std::os::fd::AsRawFd;
        #[repr(C)]
        struct ExtErr {
            errno: u32,
            origin: u8,
            kind: u8,
            code: u8,
            pad: u8,
            info: u32, // first id
            data: u32, // last id
        }
        loop {
            let mut ctrl = [0u64; 16];
            let mut m: libc::msghdr = unsafe { std::mem::zeroed() };
            m.msg_control = ctrl.as_mut_ptr() as *mut _;
            m.msg_controllen = std::mem::size_of_val(&ctrl) as _;
            if unsafe { libc::recvmsg(sock.as_raw_fd(), &mut m, libc::MSG_ERRQUEUE | libc::MSG_DONTWAIT) } < 0 {
                return;
            }
            let mut c = unsafe { libc::CMSG_FIRSTHDR(&m) };
            while !c.is_null() {
                let (lvl, ty) = unsafe { ((*c).cmsg_level, (*c).cmsg_type) };
                if lvl == libc::SOL_IP && ty == libc::IP_RECVERR {
                    let e: ExtErr = unsafe { std::ptr::read_unaligned(libc::CMSG_DATA(c) as *const ExtErr) };
                    if e.origin == 5 {
                        // SO_EE_ORIGIN_ZEROCOPY: ids info..=data are done
                        let n = e.data.wrapping_sub(e.info).wrapping_add(1) as u64;
                        if e.code & 1 != 0 {
                            ZC[1].fetch_add(n, Relaxed); // SO_EE_CODE_ZEROCOPY_COPIED
                        }
                        self.done_range(s, e.info, e.data.wrapping_add(1));
                    }
                }
                c = unsafe { libc::CMSG_NXTHDR(&m, c) };
            }
        }
    }
    #[cfg(not(target_os = "linux"))]
    fn reap(&mut self, _: usize, _: &UdpSocket) {}

    /// Mark ids lo..hi done; zc_done advances over every contiguous range.
    fn done_range(&mut self, s: usize, lo: u32, hi: u32) {
        self.zc_early[s].push((lo, hi));
        loop {
            let d = self.zc_done[s];
            let Some(k) = self.zc_early[s].iter().position(|&(a, _)| d.wrapping_sub(a) as i32 >= 0) else { break };
            let (_, b) = self.zc_early[s].swap_remove(k);
            if b.wrapping_sub(d) as i32 > 0 {
                self.zc_done[s] = b;
            }
        }
    }
}

/// Longest send_all waits on a full send buffer that takes nothing more before dropping the rest.
#[cfg(target_os = "linux")]
const SEND_WAIT: Duration = Duration::from_millis(5);

/// Returns (bytes sent, datagrams sent, datagrams dropped, zero-copy sends).
#[cfg(target_os = "linux")]
fn send_all(sock: &UdpSocket, sends: &[(SocketAddr, &[u8])], mut zc: bool, retries: &mut u64) -> (u64, u64, u64, u32) {
    use std::os::fd::AsRawFd;
    const MSG_ZEROCOPY: libc::c_int = 0x4000000;
    let mut zsent = 0u32;
    const UDP_SEGMENT: libc::c_int = 103;
    type Scratch = (Vec<libc::sockaddr_in>, Vec<libc::iovec>, Vec<[u64; 4]>, Vec<libc::mmsghdr>);
    thread_local! {
        // reused every call: no allocations in the send path (J-020)
        static SCRATCH: std::cell::RefCell<Scratch> = const { std::cell::RefCell::new((Vec::new(), Vec::new(), Vec::new(), Vec::new())) };
    }
    SCRATCH.with_borrow_mut(|(addrs, iovs, cms, msgs)| {
    addrs.clear();
    iovs.clear();
    msgs.clear();
    cms.clear();
    cms.resize(sends.len(), [0u64; 4]);
    for (addr, b) in sends {
        let SocketAddr::V4(v4) = addr else { continue };
        addrs.push(libc::sockaddr_in {
            sin_family: libc::AF_INET as libc::sa_family_t,
            sin_port: v4.port().to_be(),
            sin_addr: libc::in_addr { s_addr: u32::from_ne_bytes(v4.ip().octets()) },
            sin_zero: [0; 8],
        });
        iovs.push(libc::iovec { iov_base: b.as_ptr() as *mut _, iov_len: b.len() });
    }
    for i in 0..iovs.len() {
        let mut h: libc::msghdr = unsafe { std::mem::zeroed() };
        h.msg_name = &mut addrs[i] as *mut _ as *mut _;
        h.msg_namelen = std::mem::size_of::<libc::sockaddr_in>() as libc::socklen_t;
        h.msg_iov = &mut iovs[i];
        h.msg_iovlen = 1;
        if iovs[i].iov_len > DGRAM {
            unsafe {
                h.msg_control = cms[i].as_mut_ptr() as *mut _;
                h.msg_controllen = libc::CMSG_SPACE(2) as _;
                let c = libc::CMSG_FIRSTHDR(&h);
                (*c).cmsg_level = 17; // SOL_UDP
                (*c).cmsg_type = UDP_SEGMENT;
                (*c).cmsg_len = libc::CMSG_LEN(2) as _;
                std::ptr::write_unaligned(libc::CMSG_DATA(c) as *mut u16, DGRAM as u16);
            }
        }
        msgs.push(libc::mmsghdr { msg_hdr: h, msg_len: 0 });
    }
    let segs = |i: &libc::iovec| i.iov_len.div_ceil(DGRAM) as u64;
    let (mut done, mut bytes, mut dgrams, mut drops) = (0usize, 0u64, 0u64, 0u64);
    let mut full_since: Option<Instant> = None;
    while done < msgs.len() {
        let fl = if zc { MSG_ZEROCOPY } else { 0 };
        let r = unsafe { libc::sendmmsg(sock.as_raw_fd(), msgs[done..].as_mut_ptr(), (msgs.len() - done) as u32, fl) };
        if r <= 0 {
            let e = std::io::Error::last_os_error();
            if e.kind() == ErrorKind::Interrupted {
                continue;
            }
            if zc && e.raw_os_error() == Some(libc::ENOBUFS) {
                // out of pinned-page budget (optmem / memlock): send the rest with copies
                ZC[2].fetch_add(1, Relaxed);
                zc = false;
                continue;
            }
            if e.kind() == ErrorKind::WouldBlock {
                // send buffer full: it drains at line rate, so wait briefly for room
                if full_since.get_or_insert_with(Instant::now).elapsed() < SEND_WAIT {
                    *retries += 1;
                    let mut p = libc::pollfd { fd: sock.as_raw_fd(), events: libc::POLLOUT, revents: 0 };
                    unsafe { libc::poll(&mut p, 1, 1) };
                    continue;
                }
                break;
            }
            // this one message can't go (sendmmsg reports the first's error): the rest still can
            drops += segs(&iovs[done]);
            done += 1;
            continue;
        }
        if zc {
            zsent += r as u32;
            ZC[0].fetch_add(r as u64, Relaxed);
        }
        bytes += msgs[done..done + r as usize].iter().map(|m| m.msg_len as u64).sum::<u64>();
        full_since = None;
        dgrams += iovs[done..done + r as usize].iter().map(segs).sum::<u64>();
        done += r as usize;
    }
    drops += iovs[done..].iter().map(segs).sum::<u64>();
    (bytes, dgrams, drops, zsent)
    })
}

/// Portable fallback (macOS local runs): one send_to per datagram.
#[cfg(not(target_os = "linux"))]
fn send_all(sock: &UdpSocket, sends: &[(SocketAddr, &[u8])], _zc: bool, _retries: &mut u64) -> (u64, u64, u64, u32) {
    let (mut bytes, mut dgrams, mut drops) = (0, 0, 0);
    for (addr, b) in sends {
        for d in b.chunks(DGRAM) {
            match sock.send_to(d, *addr) {
                Ok(n) => {
                    bytes += n as u64;
                    dgrams += 1;
                }
                Err(_) => drops += 1,
            }
        }
    }
    (bytes, dgrams, drops, 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// LW_SKIP=1 sends up to 20 in a row one tick late, then skips one; two behind
    /// skips at once; eager skips whenever anything newer is queued.
    #[test]
    fn skip_policy() {
        let mut late = 0;
        assert!(!skip_now(0, &mut late, false));
        for _ in 0..LATE_RUN {
            assert!(!skip_now(1, &mut late, false));
        }
        assert!(skip_now(1, &mut late, false));
        assert!(!skip_now(1, &mut late, false)); // counts afresh
        assert!(skip_now(2, &mut late, false));
        assert!(!skip_now(0, &mut late, false) && late == 0);
        assert!(skip_now(1, &mut late, true));
    }

    /// A send buffer far too small for the batch: send_all waits for room instead of
    /// dropping the rest, and one unsendable message doesn't take the others with it.
    #[cfg(target_os = "linux")]
    #[test]
    fn full_send_buffer_waits() {
        use std::os::fd::AsRawFd;
        let rx = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        let tx = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        tx.set_nonblocking(true).unwrap();
        let small: libc::c_int = 4096;
        unsafe { libc::setsockopt(tx.as_raw_fd(), libc::SOL_SOCKET, libc::SO_SNDBUF, &small as *const _ as *const _, 4) };
        let to = rx.local_addr().unwrap();
        let sock = UdpSocket::from_std(tx);
        let (ok, bad) = (vec![1u8; 1000], vec![1u8; 70_000]); // bad: over UDP's limit (EMSGSIZE)
        let mut retries = 0;
        let sends: Vec<(SocketAddr, &[u8])> = (0..50).map(|i| (to, if i == 10 { &bad[..] } else { &ok[..] })).collect();
        let (bytes, dgrams, drops, _) = send_all(&sock, &sends, false, &mut retries);
        assert_eq!((bytes, dgrams, drops), (49_000, 49, 50)); // bad counts as its 50 segments
        eprintln!("send waits: {retries}"); // plain loopback drains at once: 0 unless lo is shaped
    }

    #[test]
    fn restamp_carried_frames() {
        let mk = |leave: u32, hot: u32| {
            let mut b = Vec::new();
            frame(&mut b, S_REJECT, |o| o.extend_from_slice(&[C_USE, 15])); // shorter than a tick field
            frame(&mut b, S_LEAVE, |o| {
                o.extend_from_slice(&leave.to_le_bytes());
                o.extend_from_slice(&[1, 0, 7, 0, 0, 0]);
            });
            frame(&mut b, S_HOTSPOT, |o| {
                o.extend_from_slice(&hot.to_le_bytes());
                o.extend_from_slice(&[9; 12]);
            });
            frame(&mut b, S_INFO, |o| o.extend_from_slice(&[1, 2, 3, 4, 1, b'x']));
            b
        };
        let mut b = mk(100, 100);
        restamp(&mut b, 102);
        assert_eq!(b, mk(102, 102));
        let mut b = mk(1199, 1199); // the hotspot moved at 1200
        restamp(&mut b, 1200);
        assert_eq!(b, mk(1200, 1199));
    }

    /// LW_ZC bookkeeping: zc_done advances only over contiguous completions.
    #[test]
    fn zc_done_ranges() {
        let mut tx = Tx { zc_done: vec![0], zc_early: vec![Vec::new()], ..Default::default() };
        tx.done_range(0, 3, 5); // out of order: 0..3 not done yet
        assert_eq!(tx.zc_done[0], 0);
        tx.done_range(0, 0, 3);
        assert_eq!(tx.zc_done[0], 5);
        tx.done_range(0, 5, 6);
        assert_eq!(tx.zc_done[0], 6);
        // across the u32 wrap
        tx.zc_done[0] = u32::MAX - 1;
        tx.done_range(0, 1, 4);
        tx.done_range(0, u32::MAX - 1, 1);
        assert_eq!(tx.zc_done[0], 4);
        assert!(tx.zc_early[0].is_empty());
    }
    use crate::rules::{Map, SplitMix64};

    /// view() against the rules done the slow way: q's record goes out iff
    /// it's within 50, or within 150 and due; INFO when the distance drops to
    /// 150 or less, LEAVE when it rises past 150 (or q left while in view).
    /// Offline view() timing at the bench's shape: 14,400 players, 40% in a
    /// hotspot-sized crowd. cargo test --release view_bench -- --ignored --nocapture
    #[test]
    #[ignore]
    fn view_bench() {
        let mut w = World::new(1, Map::open(), 1);
        let key = |i: u32| SessKey { worker: 0, idx: i, gen: 0 };
        let n = 14_400u32;
        for i in 0..n {
            w.spawn_span = if i % 5 < 2 { std::env::var("SPAN").ok().and_then(|v| v.parse().ok()).unwrap_or(550.0) } else { 9950.0 };
            w.apply(In::Msg(key(i), Msg::Hello("x".into())));
        }
        let mut rng = SplitMix64(7);
        let (mut runs, mut infos, mut leaves) = (Vec::new(), Vec::new(), Vec::new());
        let mut spawned = vec![Vec::new(); n as usize];
        let (mut t_view, mut items) = (std::time::Duration::ZERO, 0usize);
        let ticks: u32 = std::env::var("VIEW_TICKS").ok().and_then(|v| v.parse().ok()).unwrap_or(40);
        for t in 0..ticks {
            for i in 0..n {
                let a = rng.f64() as f32 * 6.3;
                w.apply(In::Msg(key(i), Msg::Move { seq: t, dx: a.cos(), dy: a.sin() }));
            }
            let snap = w.step();
            if t < 8 {
                continue;
            }
            let t0 = std::time::Instant::now();
            for v in 0..snap.x.len() {
                view(&snap, v, &mut spawned[v], &mut runs, &mut infos, &mut leaves);
                items += runs.iter().map(|r| (r.1 - r.0) as usize).sum::<usize>();
            }
            t_view += t0.elapsed();
        }
        eprintln!("view: {:.2} ms/tick, {:.0} records/viewer", t_view.as_secs_f64() * 1e3 / (ticks - 8) as f64, items as f64 / (ticks - 8) as f64 / n as f64);
    }

    /// view() against an independent model of the rules: each viewer keeps a
    /// visible set; on its survey ticks (every SURVEY from its join) the set
    /// becomes everyone within 150 (INFO for new members, LEAVE for the rest,
    /// departed included) and every member's row goes out; on other ticks rows
    /// go out for everyone within 50, and anyone there not yet visible gets INFO.
    #[test]
    fn view_matches_brute_force() {
        use std::collections::{HashMap, HashSet};
        let mut w = World::new(1, Map::open(), 1);
        w.spawn_span = 600.0; // a dense crowd
        let mut rng = SplitMix64(9);
        let key = |i: u32| SessKey { worker: 0, idx: i, gen: 0 };
        let n = 600u32;
        let (mut runs, mut infos, mut leaves) = (Vec::new(), Vec::new(), Vec::new());
        let mut spawned = vec![Vec::new(); n as usize];
        let mut vis: HashMap<u32, HashSet<u32>> = HashMap::new();
        let mut checked = 0;
        for t in 0..80u32 {
            for i in 0..n {
                if t == 0 || (t % 3 == 0 && i % 40 == t % 40) {
                    if t > 0 {
                        w.apply(In::Close(key(i)));
                    }
                    w.apply(In::Msg(key(i), Msg::Hello("x".into())));
                }
                let a = rng.f64() as f32 * 6.3;
                w.apply(In::Msg(key(i), Msg::Move { seq: t, dx: a.cos(), dy: a.sin() }));
            }
            let snap = w.step();
            for v in 0..snap.x.len() {
                if snap.item_of[v] == u32::MAX {
                    continue;
                }
                view(&snap, v, &mut spawned[v], &mut runs, &mut infos, &mut leaves);
                let vid = snap.iid[snap.item_of[v] as usize];
                let survey = (snap.tick - snap.born[v]) % crate::world::SURVEY == 0;
                let old = vis.entry(vid).or_default();
                let d2 = |q: usize| (snap.x[q] - snap.x[v]).powi(2) + (snap.y[q] - snap.y[v]).powi(2);
                let within = |r2: f32| -> HashSet<u32> {
                    (0..snap.iid.len()).filter(|&i| snap.islot[i] as usize != v && d2(snap.islot[i] as usize) <= r2).map(|i| snap.iid[i]).collect()
                };
                let (want, want_info, want_leave): (HashSet<u32>, HashSet<u32>, HashSet<u32>) = if survey {
                    let now = within(22500.0);
                    let r = (now.clone(), &now - old, &*old - &now);
                    *old = now;
                    r
                } else {
                    let near = within(2500.0);
                    let info = &near - old;
                    old.extend(info.iter().copied());
                    (near, info, HashSet::new())
                };
                let got: HashSet<u32> = runs.iter().flat_map(|r| r.0..r.1).map(|i| snap.iid[i as usize]).collect();
                let got_info: HashSet<u32> = infos.iter().map(|&i| snap.iid[i as usize]).collect();
                let got_leave: HashSet<u32> = leaves.iter().copied().collect();
                assert_eq!(got.len(), runs.iter().map(|r| (r.1 - r.0) as usize).sum::<usize>(), "duplicate rows");
                assert_eq!(got_info.len(), infos.len(), "duplicate INFO");
                assert_eq!(got_leave.len(), leaves.len(), "duplicate LEAVE");
                assert_eq!(got, want, "records, viewer slot {v} tick {}", snap.tick);
                assert_eq!(got_info, want_info, "INFO, viewer slot {v} tick {}", snap.tick);
                assert_eq!(got_leave, want_leave, "LEAVE, viewer slot {v} tick {}", snap.tick);
                checked += want.len();
            }
        }
        assert!(checked > 100_000, "crowd too thin: {checked}");
    }
}
