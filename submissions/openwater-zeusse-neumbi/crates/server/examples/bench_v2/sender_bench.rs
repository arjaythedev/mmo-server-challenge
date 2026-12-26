//! Loopback socket/sink backend for `--mode inline-send` (Bench v2 B4, #83).
//!
//! Binds the 16 (or `--ports`) production-style nonblocking UDP port sockets via
//! the bench-only server hook, plus one discard sink per port, each drained and
//! counted by its own helper thread. No root, no raw sockets, no ENA model: this
//! is local loopback, so the evidence labels the gate `full-send-local`/
//! topology-limited.

use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
#[cfg(not(target_os = "linux"))]
use std::time::Duration;
use tide_server::udp::bench_support;

/// Bound production port sockets and their actual `(SO_SNDBUF, SO_RCVBUF)`.
pub struct Ports {
    pub bufs: Vec<(usize, usize)>,
}

impl Ports {
    pub fn install(n: usize) -> std::io::Result<Self> {
        Ok(Self { bufs: bench_support::install_ports(n)? })
    }

    pub fn sndbuf(&self) -> (usize, usize) { (self.bufs.iter().map(|b| b.0).min().unwrap_or(0), self.bufs.iter().map(|b| b.0).max().unwrap_or(0)) }

    pub fn rcvbuf(&self) -> (usize, usize) { (self.bufs.iter().map(|b| b.1).min().unwrap_or(0), self.bufs.iter().map(|b| b.1).max().unwrap_or(0)) }
}

/// One local discard sink: a bound loopback UDP socket with a large receive
/// buffer, drained by a counting thread so the sender measures the real
/// kernel path instead of immediately hitting a full receive queue.
pub struct DiscardSink {
    addr: SocketAddr,
    recv_buf: (usize, usize),
    stop: Arc<AtomicBool>,
    dgrams: Arc<AtomicU64>,
    bytes: Arc<AtomicU64>,
    handle: Option<std::thread::JoinHandle<()>>,
}

impl DiscardSink {
    pub fn bind(bytes: usize) -> std::io::Result<Self> {
        let sock = UdpSocket::bind("127.0.0.1:0")?;
        bench_support::set_bufs(&sock, bytes)?;
        let recv_buf = bench_support::sock_bufs(&sock)?;
        sock.set_nonblocking(cfg!(target_os = "linux"))?;
        let addr = sock.local_addr()?;
        let stop = Arc::new(AtomicBool::new(false));
        let dgrams = Arc::new(AtomicU64::new(0));
        let bytes = Arc::new(AtomicU64::new(0));
        let (st, dg, by) = (stop.clone(), dgrams.clone(), bytes.clone());
        let handle = std::thread::Builder::new()
            .name("bench-sink".into())
            .spawn(move || drain(sock, st, dg, by))?;
        Ok(Self { addr, recv_buf, stop, dgrams, bytes, handle: Some(handle) })
    }

    pub fn addr(&self) -> SocketAddr { self.addr }
    pub fn recv_buf(&self) -> (usize, usize) { self.recv_buf }
    /// Datagrams and payload bytes received so far (no stop/join).
    pub fn counts(&self) -> (u64, u64) { (self.dgrams.load(Ordering::Relaxed), self.bytes.load(Ordering::Relaxed)) }

    /// Let the drain thread empty the kernel queue after the last send,
    /// so a warmup-boundary snapshot does not count warmup leftovers.
    pub fn quiesce(&self) -> (u64, u64) { std::thread::sleep(std::time::Duration::from_millis(30)); self.counts() }

    /// Stop and join the drain thread, returning `(datagrams, payload bytes)`.
    pub fn finish(&mut self) -> (u64, u64) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(h) = self.handle.take() { let _ = h.join(); }
        (self.dgrams.load(Ordering::Relaxed), self.bytes.load(Ordering::Relaxed))
    }
}

impl Drop for DiscardSink {
    fn drop(&mut self) { self.finish(); }
}

/// Poll the socket, then drain batches with the kernel `recvmmsg` path.
#[cfg(target_os = "linux")]
fn drain(sock: UdpSocket, stop: Arc<AtomicBool>, dgrams: Arc<AtomicU64>, bytes: Arc<AtomicU64>) {
    use std::os::fd::AsRawFd;
    const N: usize = 32;
    // Each bench datagram is at most DGRAM_MAX; 4 KiB leaves headroom while
    // keeping the per-drain-thread working set small (many sinks share cores).
    const SZ: usize = 4096;
    let mut bufs = vec![0u8; N * SZ];
    let mut iovs: Vec<libc::iovec> = (0..N)
        .map(|i| libc::iovec { iov_base: bufs[i * SZ..].as_mut_ptr() as *mut _, iov_len: SZ })
        .collect();
    let mut msgs: Vec<libc::mmsghdr> = (0..N).map(|_| unsafe { std::mem::zeroed() }).collect();
    for i in 0..N {
        msgs[i].msg_hdr.msg_iov = &mut iovs[i];
        msgs[i].msg_hdr.msg_iovlen = 1;
    }
    let fd = sock.as_raw_fd();
    let mut pfd = libc::pollfd { fd, events: libc::POLLIN, revents: 0 };
    loop {
        // Once stopped, poll with a zero timeout until the kernel queue is
        // empty so every delivered datagram is counted before the join.
        let stopping = stop.load(Ordering::Relaxed);
        let pr = unsafe { libc::poll(&mut pfd, 1, if stopping { 0 } else { 20 }) };
        if pr > 0 {
            loop {
                let r = unsafe { libc::recvmmsg(fd, msgs.as_mut_ptr(), N as u32, libc::MSG_DONTWAIT, std::ptr::null_mut()) };
                if r <= 0 { break; }
                let mut got = 0u64;
                for m in &msgs[..r as usize] { got += m.msg_len as u64; }
                dgrams.fetch_add(r as u64, Ordering::Relaxed);
                bytes.fetch_add(got, Ordering::Relaxed);
            }
        } else if stopping {
            break;
        }
    }
}

#[cfg(not(target_os = "linux"))]
fn drain(sock: UdpSocket, stop: Arc<AtomicBool>, dgrams: Arc<AtomicU64>, bytes: Arc<AtomicU64>) {
    // Blocking socket with a timeout: the old nonblocking+timeout combination
    // returned WouldBlock immediately and busy-spun a core.
    sock.set_read_timeout(Some(Duration::from_millis(20))).ok();
    let mut buf = vec![0u8; 65_536];
    let count = |n: usize| {
        dgrams.fetch_add(1, Ordering::Relaxed);
        bytes.fetch_add(n as u64, Ordering::Relaxed);
    };
    while !stop.load(Ordering::Relaxed) {
        match sock.recv_from(&mut buf) {
            Ok((n, _)) => count(n),
            Err(e) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {}
            Err(_) => std::thread::sleep(Duration::from_millis(1)),
        }
    }
    sock.set_read_timeout(Some(Duration::from_millis(0))).ok();
    while let Ok((n, _)) = sock.recv_from(&mut buf) { count(n); }
}

