//! UDP receive loop: `epoll` + `recvmmsg` batching (Step 02 split).
//!
//! Phase 2.5: one RX thread owns a chunk of up to 8 sockets (2 threads
//! for the default 16 ports, `min(ports, 2)` in general) registered in
//! a single mio `Poll` (`epoll_create1(EPOLL_CLOEXEC)` on Linux, tokens
//! are thread-local socket indexes). Ready sockets are drained with
//! `recvmmsg` in budgeted rounds (a flooding port cannot starve its
//! siblings; leftovers stay in a pending queue). Phase 2.1 fix kept: every
//! reused `mmsghdr` slot gets its `msg_namelen`/`msg_len` reset before
//! each `recvmmsg` call — the kernel writes back the actual name
//! length, and a stale shorter value would truncate the next sender
//! address on that slot. Rate-limit windows roll lazily inside
//! `on_datagram` via `CURRENT_TICK` (no per-tick flush scan here).

use super::session::{IoThread, SessionKey, IDLE_TIMEOUT};
use mio::{Events, Poll};
#[cfg(not(target_os = "linux"))]
use std::io::ErrorKind;
use std::net::SocketAddr;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

/// Datagrams per `recvmmsg` call per socket (preallocated once).
const RX_BATCH: usize = 128;
/// Per-socket batches serviced per RX round before moving to the
/// next socket (fairness across ports sharing one RX thread).
const RX_BUDGET_BATCHES: usize = 4;
/// Normal per-socket sweep cadence once its queue has drained.
const SWEEP_INTERVAL: Duration = Duration::from_millis(50);
/// Hard bound on deferral: a budget-saturated socket still sweeps at
/// least this often (wall-clock), regardless of pending RX work.
const SWEEP_MAX_DEFER: Duration = Duration::from_secs(1);

/// Sweep eligibility for one socket. Drained sockets sweep on the short
/// cadence; a socket that stays in `pending` (full budget every round)
/// is swept anyway once `SWEEP_MAX_DEFER` elapses, and an explicit kill
/// is never deferred behind a flooding port's queue.
fn sweep_eligible(elapsed: Duration, in_pending: bool, has_kill: bool) -> bool {
    has_kill || elapsed >= SWEEP_MAX_DEFER || (!in_pending && elapsed >= SWEEP_INTERVAL)
}

/// Preallocated `recvmmsg` staging for one socket (Phase 2.5: one per
/// socket owned by this thread; buffers are never reallocated).
#[cfg(target_os = "linux")]
#[allow(dead_code)] // `iovs` storage must outlive the `msg_iov` pointers into it
struct RxBatch {
    bufs: Vec<Vec<u8>>,
    addrs: Vec<libc::sockaddr_storage>,
    iovs: Vec<libc::iovec>,
    msgs: Vec<libc::mmsghdr>,
}

#[cfg(target_os = "linux")]
impl RxBatch {
    fn new() -> Self {
        const B: usize = RX_BATCH;
        // Legitimate datagrams are <=1400 B (DGRAM_MAX); anything larger
        // is truncated and fails parsing downstream, like garbage.
        let bufs: Vec<Vec<u8>> = (0..B).map(|_| vec![0u8; 2048]).collect();
        let mut addrs: Vec<libc::sockaddr_storage> = (0..B).map(|_| unsafe { std::mem::zeroed() }).collect();
        let mut iovs: Vec<libc::iovec> = bufs
            .iter()
            .map(|b| libc::iovec { iov_base: b.as_ptr() as *mut _, iov_len: b.len() })
            .collect();
        let msgs: Vec<libc::mmsghdr> = (0..B)
            .map(|i| {
                let mut h: libc::msghdr = unsafe { std::mem::zeroed() };
                h.msg_name = unsafe { addrs.as_mut_ptr().add(i) } as *mut _;
                h.msg_namelen = std::mem::size_of::<libc::sockaddr_storage>() as libc::socklen_t;
                h.msg_iov = unsafe { iovs.as_mut_ptr().add(i) };
                h.msg_iovlen = 1;
                libc::mmsghdr { msg_hdr: h, msg_len: 0 }
            })
            .collect();
        // SAFETY of the raw pointers into `bufs`/`addrs`/`iovs`: their
        // heap allocations stay put for the batch's lifetime (only the
        // Vec headers move on return; nothing reallocates afterwards),
        // and contents are mutated only through these pointers by the
        // kernel. `iovs` itself is retained in the struct for this.
        RxBatch { bufs, addrs, iovs, msgs }
    }
}

impl IoThread {
    /// Drain one socket with `recvmmsg` for at most `RX_BUDGET_BATCHES`
    /// batches this round. Returns true when a full final batch hints
    /// the kernel queue may still hold datagrams: the caller keeps the
    /// socket in its pending queue and resumes it next round, after
    /// servicing every sibling socket — a flooding port must not
    /// starve the other ports sharing this RX thread. Returns false
    /// once the queue is drained (`EAGAIN`/short batch/error).
    #[cfg(target_os = "linux")]
    fn drain_sock(&mut self, local: usize, batch: &mut RxBatch) -> bool {
        use std::os::fd::AsRawFd;
        let fd = self.socks[local].as_raw_fd();
        for _ in 0..RX_BUDGET_BATCHES {
            for m in batch.msgs.iter_mut() {
                m.msg_hdr.msg_namelen = std::mem::size_of::<libc::sockaddr_storage>() as libc::socklen_t;
                m.msg_len = 0;
            }
            let n = unsafe {
                libc::recvmmsg(fd, batch.msgs.as_mut_ptr(), batch.msgs.len() as u32, libc::MSG_DONTWAIT, std::ptr::null_mut())
            };
            if n <= 0 {
                return false; // WouldBlock, or a transient error (e.g. ICMP unreachable)
            }
            for i in 0..n as usize {
                let len = (batch.msgs[i].msg_len as usize).min(batch.bufs[i].len());
                let a = &batch.addrs[i];
                let addr: Option<SocketAddr> = if a.ss_family == libc::AF_INET as u16 {
                    let s = unsafe { &*(a as *const libc::sockaddr_storage as *const libc::sockaddr_in) };
                    Some(SocketAddr::from((std::net::Ipv4Addr::from(u32::from_be(s.sin_addr.s_addr)), u16::from_be(s.sin_port))))
                } else if a.ss_family == libc::AF_INET6 as u16 {
                    let s = unsafe { &*(a as *const libc::sockaddr_storage as *const libc::sockaddr_in6) };
                    Some(SocketAddr::from((std::net::Ipv6Addr::from(s.sin6_addr.s6_addr), u16::from_be(s.sin6_port))))
                } else {
                    None
                };
                batch.msgs[i].msg_len = 0;
                if let Some(addr) = addr {
                    self.stats.bytes_in.fetch_add(len as u64, Ordering::Relaxed);
                    let buf = &batch.bufs[i][..len];
                    self.on_datagram(buf, addr, local);
                }
            }
            if (n as usize) < batch.msgs.len() {
                return false;
            }
        }
        true
    }

    /// Non-Linux twin of the budget above (`recv_from` per datagram).
    #[cfg(not(target_os = "linux"))]
    fn drain_sock_plain(&mut self, local: usize, buf: &mut [u8]) -> bool {
        for _ in 0..RX_BUDGET_BATCHES * RX_BATCH {
            match self.socks[local].recv_from(buf) {
                Ok((n, addr)) => {
                    self.stats.bytes_in.fetch_add(n as u64, Ordering::Relaxed);
                    self.on_datagram(&buf[..n], addr, local);
                }
                Err(e) if e.kind() == ErrorKind::WouldBlock => return false,
                Err(e) if e.kind() == ErrorKind::Interrupted => continue,
                Err(_) => return false,
            }
        }
        true
    }

    pub(super) fn run(mut self, mut poll: Poll) {
        let mut events = Events::with_capacity(64);
        #[cfg(target_os = "linux")]
        let mut batches: Vec<RxBatch> = self.socks.iter().map(|_| RxBatch::new()).collect();
        #[cfg(not(target_os = "linux"))]
        let mut buf = vec![0u8; 65536];
        // Sockets with receive work left after their budget expired.
        // Retained across rounds and resumed without waiting for a new
        // readiness event; order is the order they first became ready.
        let mut pending: Vec<usize> = Vec::new();
        let mut still: Vec<usize> = Vec::new();
        // Per-socket sweep timestamps: a socket skipped while pending
        // stays due and sweeps on the first round after it drains.
        let mut last_sweep: Vec<Instant> = self.socks.iter().map(|_| Instant::now()).collect();
        let mut swept: Vec<bool> = vec![false; self.socks.len()];
        loop {
            // 20 ms timeout only bounds idle-sweep latency when idle;
            // readiness wakes `poll` immediately, and pending work
            // polls with a zero timeout (work-conserving, but every
            // round still services all siblings + sweep + inbox).
            let timeout = if pending.is_empty() { Duration::from_millis(20) } else { Duration::ZERO };
            let _ = poll.poll(&mut events, Some(timeout));
            for ev in events.iter() {
                let local = ev.token().0;
                if local < self.socks.len() && ev.is_readable() && !pending.contains(&local) {
                    pending.push(local);
                }
            }
            #[cfg(target_os = "linux")]
            for &local in &pending {
                if self.drain_sock(local, &mut batches[local]) {
                    still.push(local);
                }
            }
            #[cfg(not(target_os = "linux"))]
            for &local in &pending {
                if self.drain_sock_plain(local, &mut buf) {
                    still.push(local);
                }
            }
            std::mem::swap(&mut pending, &mut still);
            still.clear();
            let now = Instant::now();
            // Per-socket sweep eligibility: normally a session is removed
            // only once ITS socket has drained (`pending` excludes it) —
            // between budget rounds its queue may still hold CONNECT
            // retries/keepalives that must be processed first. But a
            // budget-saturated socket must not defer cleanup forever:
            // `sweep_eligible` forces a sweep on a wall-clock cadence
            // (and immediately for an explicit kill) even while pending.
            if last_sweep.iter().any(|t| now - *t >= SWEEP_INTERVAL) {
                // Probe non-pending sockets once: a datagram that
                // arrived after the poll snapshot must be consumed
                // before its sessions become sweep-eligible.
                for local in 0..self.socks.len() {
                    if !pending.contains(&local) {
                        #[cfg(target_os = "linux")]
                        let more = self.drain_sock(local, &mut batches[local]);
                        #[cfg(not(target_os = "linux"))]
                        let more = self.drain_sock_plain(local, &mut buf);
                        if more {
                            pending.push(local);
                        }
                    }
                }
                swept.fill(false);
                let mut any = false;
                for sl in 0..self.socks.len() {
                    let has_kill = self.sessions.iter().any(|((_, ssl), l)| *ssl == sl && l.s.kill.load(Ordering::Relaxed));
                    if sweep_eligible(now - last_sweep[sl], pending.contains(&sl), has_kill) {
                        swept[sl] = true;
                        any = true;
                    }
                }
                if any {
                    let dead: Vec<SessionKey> = self
                        .sessions
                        .iter()
                        .filter(|((_, sl), l)| swept[*sl] && (l.s.kill.load(Ordering::Relaxed) || now - l.last_rx > IDLE_TIMEOUT))
                        .map(|(k, _)| *k)
                        .collect();
                    for sl in 0..self.socks.len() {
                        if swept[sl] {
                            last_sweep[sl] = now;
                        }
                    }
                    for (a, sock_local) in dead {
                        self.close(a, sock_local, true);
                    }
                }
            }
            if !self.inbox.is_empty() {
                self.h.inbox.lock().unwrap().append(&mut self.inbox);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn budget_saturated_socket_still_sweeps_on_wall_clock() {
        // Drained socket: short cadence as before.
        assert!(sweep_eligible(SWEEP_INTERVAL, false, false));
        assert!(!sweep_eligible(Duration::from_millis(10), false, false));
        // Pending (budget burned every round): not eligible immediately,
        // but forced once the max deferral elapses — never starved.
        assert!(!sweep_eligible(Duration::from_millis(500), true, false));
        assert!(sweep_eligible(SWEEP_MAX_DEFER, true, false));
        assert!(sweep_eligible(Duration::from_secs(30), true, false));
        // Explicit kill is never deferred behind RX work.
        assert!(sweep_eligible(Duration::ZERO, true, true));
    }
}
