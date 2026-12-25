use std::io;
use std::mem::size_of;
use std::net::{Ipv4Addr, SocketAddrV4, UdpSocket};
use std::os::fd::AsRawFd;
use std::time::Instant;
use tide::udp::DGRAM_MAX;

const SOCK_BUF: libc::c_int = 32 << 20;

/// Read once at startup. Restrict packet sizes to layouts supported by the packer.
#[derive(Debug)]
pub struct Tuning {
    pub rx_batch: usize,
    pub flush_kib: usize,
    pub segment: usize,
    pub spatial: bool,
    pub pin: bool,
}

impl Tuning {
    pub fn configured() -> Self {
        fn setting(key: &str, choices: &[usize]) -> usize {
            let Ok(value) = std::env::var(key) else { return choices[0] };
            value.parse().ok().filter(|n| choices.contains(n))
                .unwrap_or_else(|| panic!("{key} must be one of {choices:?}"))
        }
        Self {
            rx_batch: setting("FOURWINDS_RX", &[64, 256]),
            flush_kib: setting("FOURWINDS_FLUSH", &[256, 128, 64]),
            // A DATA header, a STATE header and 105 records fit without padding.
            segment: setting("FOURWINDS_SEGMENT", &[1395, DGRAM_MAX]),
            spatial: setting("FOURWINDS_SPATIAL", &[0, 1]) != 0,
            pin: setting("FOURWINDS_PIN", &[1, 0]) != 0,
        }
    }
}

const RX_BUF: usize = 2048;
/// Segments per UDP GSO message: the kernel allows 64, and the IP packet must stay under 64 KB (46 * 1400 + 28).
#[cfg(target_os = "linux")]
const MAX_SEGS: usize = 46;
const FLUSH_CLIENTS: usize = 64;

pub fn bind(ip: Ipv4Addr, port: u16) -> io::Result<UdpSocket> {
    let s = UdpSocket::bind(SocketAddrV4::new(ip, port))?;
    s.set_nonblocking(true)?;
    let fd = s.as_raw_fd();
    setopt(fd, libc::SOL_SOCKET, libc::SO_SNDBUF, SOCK_BUF);
    setopt(fd, libc::SOL_SOCKET, libc::SO_RCVBUF, SOCK_BUF);
    // our datagrams always fit the MTU; DF also spares the kernel the per-datagram IP id
    #[cfg(target_os = "linux")]
    setopt(fd, libc::IPPROTO_IP, libc::IP_MTU_DISCOVER, libc::IP_PMTUDISC_DO);
    #[cfg(target_os = "linux")]
    pin_tx_hash(fd);
    Ok(s)
}

/// A UDP connect gives the socket a random tx hash (sk_txhash) and a disconnect keeps it, so every packet
/// carries it: the kernel picks the TX queue from it without dissecting each packet, and the socket feeds one queue
/// instead of hashing its clients over all of them, so workers don't contend for each other's queue locks.
#[cfg(target_os = "linux")]
fn pin_tx_hash(fd: i32) {
    let to = sockaddr(SocketAddrV4::new(Ipv4Addr::LOCALHOST, 9));
    let mut none: libc::sockaddr = unsafe { std::mem::zeroed() };
    none.sa_family = libc::AF_UNSPEC as libc::sa_family_t;
    let len = size_of::<libc::sockaddr_in>() as libc::socklen_t;
    unsafe {
        if libc::connect(fd, &to as *const _ as *const libc::sockaddr, len) != 0 {
            eprintln!("txhash: connect failed ({}), queue left to the kernel", io::Error::last_os_error());
            return;
        }
        if libc::connect(fd, &none, size_of::<libc::sockaddr>() as libc::socklen_t) != 0 {
            eprintln!("txhash: disconnect failed ({})", io::Error::last_os_error());
        }
    }
}

/// Steers each worker's sockets onto one TX queue, the one whose interrupt runs on the worker's CPU (what XPS
/// would do, which needs root). The kernel picks a socket's queue from its random tx hash, so each socket rerolls
/// the hash (pin_tx_hash) until a probe of a few tiny datagrams to TEST-NET-1 shows up on the target queue's counter.
/// Runs before any client traffic. Without per-queue counters it keeps the first random hash.
#[cfg(target_os = "linux")]
pub fn steer(workers: &[Vec<i32>]) {
    const TRIES: usize = 96;
    let t0 = Instant::now();
    let Some(st) = QueueStats::open() else {
        eprintln!("txq: no per-queue tx counters, keeping random tx hashes");
        workers.iter().flatten().for_each(|&fd| pin_tx_hash(fd));
        return;
    };
    let (target, by_irq) = irq_targets(&st.dev, st.idx.len(), workers.len());
    let to = sockaddr(SocketAddrV4::new(Ipv4Addr::new(192, 0, 2, 1), 9));
    let (mut probes, mut missed) = (0, 0);
    for (w, fds) in workers.iter().enumerate() {
        for &fd in fds {
            let mut hit = false;
            for _ in 0..TRIES {
                if t0.elapsed().as_secs() >= 3 {
                    break;
                }
                pin_tx_hash(fd);
                probes += 1;
                if st.probe(fd, &to) == Some(target[w]) {
                    hit = true;
                    break;
                }
            }
            missed += !hit as usize;
        }
    }
    eprintln!(
        "txq: {} on {} queues, workers to queues {target:?} ({}), {probes} probes, {missed} sockets missed, {} ms",
        st.dev,
        st.idx.len(),
        if by_irq { "by interrupt CPU" } else { "worker index" },
        t0.elapsed().as_millis()
    );
}

/// Queue for each worker: the TX queue whose interrupt fires on that worker's CPU (workers are pinned to CPU = index),
/// or index modulo queues when /proc/interrupts doesn't give one distinct queue per worker.
#[cfg(target_os = "linux")]
fn irq_targets(dev: &str, nq: usize, workers: usize) -> (Vec<usize>, bool) {
    let mut cpu_q: Vec<Option<usize>> = vec![None; workers];
    for l in std::fs::read_to_string("/proc/interrupts").unwrap_or_default().lines() {
        let name = l.split_whitespace().last().unwrap_or("");
        let Some(rest) = name.strip_prefix(dev) else { continue };
        let Some(q) = rest.rsplit('-').next().and_then(|n| n.parse::<usize>().ok()) else { continue };
        if !rest.to_ascii_lowercase().contains("tx") || q >= nq {
            continue;
        }
        let counts: Vec<u64> = l.split_whitespace().skip(1).map_while(|t| t.parse().ok()).collect();
        if let Some((cpu, _)) = counts.iter().enumerate().max_by_key(|&(_, c)| *c) {
            if cpu < workers && cpu_q[cpu].is_none() {
                cpu_q[cpu] = Some(q);
            }
        }
    }
    let mut seen = vec![false; nq];
    if cpu_q.iter().all(|q| q.is_some_and(|q| !std::mem::replace(&mut seen[q], true))) {
        (cpu_q.into_iter().flatten().collect(), true)
    } else {
        ((0..workers).map(|w| w % nq).collect(), false)
    }
}

/// Per-queue tx packet counters of the default-route interface, read with the unprivileged ethtool stats ioctl.
#[cfg(target_os = "linux")]
struct QueueStats {
    dev: String,
    fd: i32,
    n: usize,
    /// stats index of each queue's tx packet counter
    idx: Vec<usize>,
}

#[cfg(target_os = "linux")]
#[repr(C)]
struct IfReq {
    name: [u8; 16],
    data: *mut libc::c_void,
    _pad: [u8; 16],
}

#[cfg(target_os = "linux")]
impl QueueStats {
    const SIOCETHTOOL: libc::c_ulong = 0x8946;
    const GSTRINGS: u32 = 0x1b;
    const GSTATS: u32 = 0x1d;
    const GSSET_INFO: u32 = 0x37;
    const SS_STATS: u32 = 1;

    fn open() -> Option<Self> {
        let route = std::fs::read_to_string("/proc/net/route").ok()?;
        let dev = route.lines().skip(1).find_map(|l| {
            let f: Vec<&str> = l.split_whitespace().collect();
            (f.len() > 2 && f[1] == "00000000").then(|| f[0].to_string())
        })?;
        if dev.len() >= 16 {
            return None;
        }
        let fd = unsafe { libc::socket(libc::AF_INET, libc::SOCK_DGRAM, 0) };
        if fd < 0 {
            return None;
        }
        let mut st = QueueStats { dev, fd, n: 0, idx: Vec::new() };
        let mut info = [0u64; 3];
        unsafe {
            std::ptr::write(info.as_mut_ptr() as *mut u32, Self::GSSET_INFO);
        }
        info[1] = 1 << Self::SS_STATS;
        if !st.ioctl(info.as_mut_ptr() as *mut libc::c_void) || info[1] == 0 {
            return None;
        }
        st.n = info[2] as u32 as usize;
        let mut names = vec![0u8; 12 + st.n * 32];
        unsafe {
            let p = names.as_mut_ptr() as *mut u32;
            std::ptr::write_unaligned(p, Self::GSTRINGS);
            std::ptr::write_unaligned(p.add(1), Self::SS_STATS);
            std::ptr::write_unaligned(p.add(2), st.n as u32);
        }
        if !st.ioctl(names.as_mut_ptr() as *mut libc::c_void) {
            return None;
        }
        let mut found: Vec<(usize, usize)> = Vec::new();
        for i in 0..st.n {
            let raw = &names[12 + i * 32..12 + (i + 1) * 32];
            let s = std::str::from_utf8(&raw[..raw.iter().position(|&b| b == 0).unwrap_or(32)]).unwrap_or("");
            // ENA: queue_3_tx_cnt; virtio: tx_queue_3_packets
            let q = s
                .strip_prefix("queue_")
                .and_then(|r| r.strip_suffix("_tx_cnt"))
                .or_else(|| s.strip_prefix("tx_queue_").and_then(|r| r.strip_suffix("_packets")))
                .and_then(|n| n.parse::<usize>().ok());
            if let Some(q) = q {
                found.push((q, i));
            }
        }
        found.sort();
        if found.is_empty() || found.iter().enumerate().any(|(k, &(q, _))| k != q) {
            return None;
        }
        st.idx = found.into_iter().map(|(_, i)| i).collect();
        st.read()?;
        Some(st)
    }

    fn ioctl(&self, data: *mut libc::c_void) -> bool {
        let mut r = IfReq { name: [0; 16], data, _pad: [0; 16] };
        r.name[..self.dev.len()].copy_from_slice(self.dev.as_bytes());
        unsafe { libc::ioctl(self.fd, Self::SIOCETHTOOL as _, &mut r) == 0 }
    }

    fn read(&self) -> Option<Vec<u64>> {
        let mut b = vec![0u64; 1 + self.n];
        unsafe {
            let p = b.as_mut_ptr() as *mut u32;
            std::ptr::write(p, Self::GSTATS);
            std::ptr::write(p.add(1), self.n as u32);
        }
        self.ioctl(b.as_mut_ptr() as *mut libc::c_void).then(|| self.idx.iter().map(|&i| b[1 + i]).collect())
    }

    /// The queue a burst of tiny datagrams from `fd` went out on, if exactly one queue's counter rose by all of them.
    fn probe(&self, fd: i32, to: &libc::sockaddr_in) -> Option<usize> {
        const BURST: u64 = 16;
        let a = self.read()?;
        for _ in 0..BURST {
            unsafe {
                libc::sendto(fd, [0u8].as_ptr() as *const libc::c_void, 1, 0, to as *const _ as *const libc::sockaddr, size_of::<libc::sockaddr_in>() as libc::socklen_t);
            }
        }
        let until = Instant::now() + std::time::Duration::from_millis(20);
        loop {
            let b = self.read()?;
            let mut up = (0..a.len()).filter(|&q| b[q].wrapping_sub(a[q]) >= BURST);
            if let Some(q) = up.next() {
                return up.next().is_none().then_some(q);
            }
            if Instant::now() > until {
                return None;
            }
            std::thread::sleep(std::time::Duration::from_micros(200));
        }
    }
}

#[cfg(target_os = "linux")]
impl Drop for QueueStats {
    fn drop(&mut self) {
        unsafe {
            libc::close(self.fd);
        }
    }
}

fn setopt(fd: i32, level: libc::c_int, name: libc::c_int, v: libc::c_int) -> bool {
    unsafe { libc::setsockopt(fd, level, name, &v as *const _ as *const libc::c_void, size_of::<libc::c_int>() as libc::socklen_t) == 0 }
}

fn errno() -> i32 {
    io::Error::last_os_error().raw_os_error().unwrap_or(0)
}

pub fn sockaddr(a: SocketAddrV4) -> libc::sockaddr_in {
    let mut s: libc::sockaddr_in = unsafe { std::mem::zeroed() };
    s.sin_family = libc::AF_INET as libc::sa_family_t;
    s.sin_port = a.port().to_be();
    s.sin_addr = libc::in_addr { s_addr: u32::from_ne_bytes(a.ip().octets()) };
    #[cfg(any(target_os = "macos", target_os = "freebsd"))]
    {
        s.sin_len = size_of::<libc::sockaddr_in>() as u8;
    }
    s
}

fn from_sockaddr(s: &libc::sockaddr_in) -> SocketAddrV4 {
    SocketAddrV4::new(Ipv4Addr::from(s.sin_addr.s_addr.to_ne_bytes()), u16::from_be(s.sin_port))
}

pub fn send_to(fd: i32, a: SocketAddrV4, d: &[u8]) {
    let sa = sockaddr(a);
    unsafe {
        libc::sendto(
            fd,
            d.as_ptr() as *const libc::c_void,
            d.len(),
            0,
            &sa as *const _ as *const libc::sockaddr,
            size_of::<libc::sockaddr_in>() as libc::socklen_t,
        );
    }
}

// ------------------------------------------------------------ receive

pub struct Rx {
    buf: Vec<u8>,
    names: Vec<libc::sockaddr_in>,
    lens: Vec<usize>,
    #[cfg(target_os = "linux")]
    iovs: Vec<libc::iovec>,
    #[cfg(target_os = "linux")]
    hdrs: Vec<libc::mmsghdr>,
}

impl Rx {
    pub fn new(batch: usize) -> Self {
        Rx {
            buf: vec![0; batch * RX_BUF],
            names: vec![unsafe { std::mem::zeroed() }; batch],
            lens: vec![0; batch],
            #[cfg(target_os = "linux")]
            iovs: vec![libc::iovec { iov_base: std::ptr::null_mut(), iov_len: 0 }; batch],
            #[cfg(target_os = "linux")]
            hdrs: (0..batch).map(|_| unsafe { std::mem::zeroed() }).collect(),
        }
    }

    pub fn capacity(&self) -> usize { self.lens.len() }

    pub fn get(&self, i: usize) -> (SocketAddrV4, &[u8]) {
        (from_sockaddr(&self.names[i]), &self.buf[i * RX_BUF..i * RX_BUF + self.lens[i]])
    }

    /// Up to one batch of datagrams; a datagram that can't be used gets length 0.
    #[cfg(target_os = "linux")]
    pub fn recv(&mut self, fd: i32) -> usize {
        for i in 0..self.lens.len() {
            self.iovs[i] = libc::iovec { iov_base: unsafe { self.buf.as_mut_ptr().add(i * RX_BUF) } as *mut _, iov_len: RX_BUF };
            let h = &mut self.hdrs[i];
            h.msg_hdr = unsafe { std::mem::zeroed() };
            h.msg_hdr.msg_name = &mut self.names[i] as *mut _ as *mut libc::c_void;
            h.msg_hdr.msg_namelen = size_of::<libc::sockaddr_in>() as libc::socklen_t;
            h.msg_hdr.msg_iov = &mut self.iovs[i];
            h.msg_hdr.msg_iovlen = 1;
            h.msg_len = 0;
        }
        loop {
            let r = unsafe { libc::recvmmsg(fd, self.hdrs.as_mut_ptr(), self.lens.len() as u32, libc::MSG_DONTWAIT, std::ptr::null_mut()) };
            if r < 0 {
                if errno() == libc::EINTR {
                    continue;
                }
                return 0;
            }
            let n = r as usize;
            for i in 0..n {
                let h = &self.hdrs[i];
                let ok = h.msg_hdr.msg_namelen as usize == size_of::<libc::sockaddr_in>() && h.msg_hdr.msg_flags & libc::MSG_TRUNC == 0;
                self.lens[i] = if ok { h.msg_len as usize } else { 0 };
            }
            return n;
        }
    }

    #[cfg(not(target_os = "linux"))]
    pub fn recv(&mut self, fd: i32) -> usize {
        let mut n = 0;
        while n < self.lens.len() {
            let mut len = size_of::<libc::sockaddr_in>() as libc::socklen_t;
            #[cfg(all(feature = "scheduler-trace", target_os = "macos"))]
            let trace = crate::scheduler::Probe::start();
            let r = unsafe {
                libc::recvfrom(
                    fd,
                    self.buf.as_mut_ptr().add(n * RX_BUF) as *mut libc::c_void,
                    RX_BUF,
                    libc::MSG_DONTWAIT,
                    &mut self.names[n] as *mut _ as *mut libc::sockaddr,
                    &mut len,
                )
            };
            if r < 0 {
                let interrupted = errno() == libc::EINTR;
                #[cfg(all(feature = "scheduler-trace", target_os = "macos"))]
                trace.finish("recvfrom");
                if interrupted {
                    continue;
                }
                break;
            }
            #[cfg(all(feature = "scheduler-trace", target_os = "macos"))]
            trace.finish("recvfrom");
            self.lens[n] = if len as usize == size_of::<libc::sockaddr_in>() { r as usize } else { 0 };
            n += 1;
        }
        n
    }
}

// ------------------------------------------------------------ send

/// One client's tick: `segs` datagrams of the configured segment size in `buf[off..off+len]`
/// (only the last may be shorter).
struct Out {
    q: usize,
    addr: libc::sockaddr_in,
    off: usize,
    len: usize,
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    segs: usize,
}

/// Per-worker send arena. Clients' ticks are packed back to back into `buf`
/// and handed to the kernel in batches: on Linux one `sendmmsg` per socket,
/// each client as one UDP GSO message (split every MAX_SEGS segments).
pub struct Tx {
    pub segment: usize,
    flush_bytes: usize,
    pub buf: Vec<u8>,
    outs: Vec<Out>,
    pub bytes: u64,
    pub dgrams: u64,
    pub drops: u64,
    /// time spent handing batches to the kernel
    pub send_ns: u64,
    #[cfg(target_os = "linux")]
    ent: Vec<(usize, usize, usize, libc::sockaddr_in)>,
    #[cfg(target_os = "linux")]
    iovs: Vec<libc::iovec>,
    #[cfg(target_os = "linux")]
    names: Vec<libc::sockaddr_in>,
    #[cfg(target_os = "linux")]
    cmsgs: Vec<[u64; 4]>,
    #[cfg(target_os = "linux")]
    hdrs: Vec<libc::mmsghdr>,
}

impl Tx {
    pub fn new(tuning: &Tuning) -> Self {
        let flush_bytes = tuning.flush_kib << 10;
        Tx {
            segment: tuning.segment,
            flush_bytes,
            buf: Vec::with_capacity(flush_bytes + 512 * DGRAM_MAX),
            outs: Vec::with_capacity(FLUSH_CLIENTS),
            bytes: 0,
            dgrams: 0,
            drops: 0,
            send_ns: 0,
            #[cfg(target_os = "linux")]
            ent: Vec::new(),
            #[cfg(target_os = "linux")]
            iovs: Vec::new(),
            #[cfg(target_os = "linux")]
            names: Vec::new(),
            #[cfg(target_os = "linux")]
            cmsgs: Vec::new(),
            #[cfg(target_os = "linux")]
            hdrs: Vec::new(),
        }
    }

    pub fn push(&mut self, q: usize, addr: SocketAddrV4, off: usize, segs: usize) {
        let len = self.buf.len() - off;
        self.outs.push(Out { q, addr: sockaddr(addr), off, len, segs });
    }

    pub fn should_flush(&self) -> bool {
        self.outs.len() >= FLUSH_CLIENTS || self.buf.len() >= self.flush_bytes
    }

    pub fn flush(&mut self, fds: &[i32]) {
        if self.outs.is_empty() {
            self.buf.clear();
            return;
        }
        let t = Instant::now();
        for (q, &fd) in fds.iter().enumerate() {
            self.send_socket(q, fd);
        }
        self.outs.clear();
        self.send_ns += t.elapsed().as_nanos() as u64;
        self.buf.clear();
    }

    #[cfg(target_os = "linux")]
    fn send_socket(&mut self, q: usize, fd: i32) {
        const SOL_UDP: libc::c_int = 17;
        const UDP_SEGMENT: libc::c_int = 103;
        self.ent.clear();
        for o in self.outs.iter().filter(|o| o.q == q) {
            let mut s = 0;
            while s < o.segs {
                let k = MAX_SEGS.min(o.segs - s);
                let off = o.off + s * self.segment;
                let len = (o.len - s * self.segment).min(k * self.segment);
                self.ent.push((off, len, k, o.addr));
                s += k;
            }
        }
        let n = self.ent.len();
        if n == 0 {
            return;
        }
        self.iovs.clear();
        self.names.clear();
        self.cmsgs.clear();
        self.cmsgs.resize(n, [0; 4]);
        self.hdrs.clear();
        for &(off, len, _, addr) in &self.ent {
            self.iovs.push(libc::iovec { iov_base: unsafe { self.buf.as_mut_ptr().add(off) } as *mut _, iov_len: len });
            self.names.push(addr);
        }
        for i in 0..n {
            let mut h: libc::msghdr = unsafe { std::mem::zeroed() };
            h.msg_name = &mut self.names[i] as *mut _ as *mut libc::c_void;
            h.msg_namelen = size_of::<libc::sockaddr_in>() as libc::socklen_t;
            h.msg_iov = &mut self.iovs[i];
            h.msg_iovlen = 1;
            if self.ent[i].2 > 1 {
                unsafe {
                    h.msg_control = self.cmsgs[i].as_mut_ptr() as *mut libc::c_void;
                    h.msg_controllen = libc::CMSG_SPACE(2) as _;
                    let c = libc::CMSG_FIRSTHDR(&h);
                    (*c).cmsg_level = SOL_UDP;
                    (*c).cmsg_type = UDP_SEGMENT;
                    (*c).cmsg_len = libc::CMSG_LEN(2) as _;
                    std::ptr::write_unaligned(libc::CMSG_DATA(c) as *mut u16, self.segment as u16);
                }
            }
            self.hdrs.push(libc::mmsghdr { msg_hdr: h, msg_len: 0 });
        }
        let mut done = 0;
        while done < n {
            let r = unsafe { libc::sendmmsg(fd, self.hdrs[done..].as_mut_ptr(), (n - done) as u32, 0) };
            if r < 0 {
                match errno() {
                    libc::EINTR => continue,
                    libc::EAGAIN | libc::ENOBUFS => {
                        self.drops += self.ent[done..].iter().map(|e| e.2 as u64).sum::<u64>();
                        break;
                    }
                    _ => {
                        self.drops += self.ent[done].2 as u64;
                        done += 1;
                        continue;
                    }
                }
            }
            let r = r as usize;
            for i in done..done + r {
                self.bytes += self.hdrs[i].msg_len as u64;
                self.dgrams += self.ent[i].2 as u64;
            }
            done += r;
        }
    }

    #[cfg(not(target_os = "linux"))]
    fn send_socket(&mut self, q: usize, fd: i32) {
        for o in self.outs.iter().filter(|o| o.q == q) {
            for d in self.buf[o.off..o.off + o.len].chunks(self.segment) {
                #[cfg(all(feature = "scheduler-trace", target_os = "macos"))]
                let trace = crate::scheduler::Probe::start();
                let r = unsafe {
                    libc::sendto(
                        fd,
                        d.as_ptr() as *const libc::c_void,
                        d.len(),
                        0,
                        &o.addr as *const _ as *const libc::sockaddr,
                        size_of::<libc::sockaddr_in>() as libc::socklen_t,
                    )
                };
                #[cfg(all(feature = "scheduler-trace", target_os = "macos"))]
                trace.finish("sendto");
                if r < 0 {
                    self.drops += 1;
                } else {
                    self.bytes += r as u64;
                    self.dgrams += 1;
                }
            }
        }
    }
}
