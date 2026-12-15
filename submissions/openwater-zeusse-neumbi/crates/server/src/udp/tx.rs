//! Inline UDP transmit (Phase 2.1): fan-out workers pack and send
//! directly — no async sender-thread pool, no global `RETURNED` mutex.
//! `send_batch` reuses a thread-local `SendScratch` (zero heap
//! allocations per call in steady state), and `send_tick` releases the
//! per-session `s.st` lock before packing unreliable frames / sending.

use super::pack::{Packer, StateOut};
use super::session::{Body, RelOut, Session, SessState, NEVER, RESEND_TICKS};
use crate::net::{NetStats, MAX_BACKLOG};
use std::cell::RefCell;
use std::io::ErrorKind;
use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::Ordering;
use std::sync::OnceLock;
use tide::udp::{split_frames, DGRAM_MAX};

thread_local! {
    static TX: RefCell<Tx> = RefCell::new(Tx::default());
}

/// One client's tick: `segs` datagrams of DGRAM_MAX bytes (the last may be shorter).
struct Out {
    addr: SocketAddr,
    buf: Vec<u8>,
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    segs: usize,
}

#[derive(Default)]
struct Tx {
    queues: Vec<Vec<Out>>,
    pool: Vec<Vec<u8>>,
    #[cfg(target_os = "linux")]
    scratch: SendScratch,
}

/// Reusable `sendmmsg` staging buffers, preallocated to batch capacity
/// and cleared per call: `send_batch` performs zero heap allocations.
#[cfg(target_os = "linux")]
#[derive(Default)]
struct SendScratch {
    /// `sockaddr_storage` holds either `sockaddr_in` or `sockaddr_in6`;
    /// `namelens[i]` is the matching `msg_namelen` for `addrs[i]`.
    addrs: Vec<libc::sockaddr_storage>,
    namelens: Vec<libc::socklen_t>,
    iovs: Vec<libc::iovec>,
    cmsgs: Vec<[u64; 4]>,
    msgs: Vec<libc::mmsghdr>,
    segs: Vec<usize>,
}

#[cfg(target_os = "linux")]
impl SendScratch {
    #[inline]
    fn clear(&mut self) {
        self.addrs.clear();
        self.namelens.clear();
        self.iovs.clear();
        self.cmsgs.clear();
        self.msgs.clear();
        self.segs.clear();
    }
    #[inline]
    fn reserve(&mut self, n: usize) {
        if self.addrs.capacity() < n {
            self.addrs.reserve(n - self.addrs.len());
            self.namelens.reserve(n - self.namelens.len());
            self.iovs.reserve(n - self.iovs.len());
            self.cmsgs.reserve(n - self.cmsgs.len());
            self.msgs.reserve(n - self.msgs.len());
            self.segs.reserve(n - self.segs.len());
        }
    }
}

/// Stage a v4/v6 destination into `sockaddr_storage`; returns the
/// `msg_namelen` for it. Zeroes the storage first so no stale bytes leak.
#[cfg(target_os = "linux")]
fn stage_addr(addr: &SocketAddr, ss: &mut libc::sockaddr_storage) -> libc::socklen_t {
    *ss = unsafe { std::mem::zeroed() };
    match addr {
        SocketAddr::V4(v4) => {
            let s = unsafe { &mut *(ss as *mut _ as *mut libc::sockaddr_in) };
            *s = libc::sockaddr_in {
                sin_family: libc::AF_INET as libc::sa_family_t,
                sin_port: v4.port().to_be(),
                sin_addr: libc::in_addr { s_addr: u32::from_ne_bytes(v4.ip().octets()) },
                sin_zero: [0; 8],
            };
            std::mem::size_of::<libc::sockaddr_in>() as libc::socklen_t
        }
        SocketAddr::V6(v6) => {
            let s = unsafe { &mut *(ss as *mut _ as *mut libc::sockaddr_in6) };
            *s = libc::sockaddr_in6 {
                sin6_family: libc::AF_INET6 as libc::sa_family_t,
                sin6_port: v6.port().to_be(),
                sin6_flowinfo: v6.flowinfo(),
                sin6_addr: libc::in6_addr { s6_addr: v6.ip().octets() },
                sin6_scope_id: v6.scope_id(),
            };
            std::mem::size_of::<libc::sockaddr_in6>() as libc::socklen_t
        }
    }
}

/// Clients per sendmmsg. Default 32 (Phase 2.1: raised from the exp-0009
/// local optimum of 8 now that staging is allocation-free; sweep via
/// env on the loopback bench). `TIDE_FLUSH_BATCH` overrides.
fn flush_batch() -> usize {
    static V: OnceLock<usize> = OnceLock::new();
    *V.get_or_init(|| std::env::var("TIDE_FLUSH_BATCH").ok().and_then(|s| s.parse().ok()).unwrap_or(32).clamp(1, 256))
}
/// UDP GSO allows at most 64 segments (and 64 KB) per message.
const MAX_SEGS: usize = 40;

impl Tx {
    fn buf(&mut self) -> Vec<u8> {
        let mut b = self.pool.pop().unwrap_or_else(|| Vec::with_capacity(4 * DGRAM_MAX));
        b.clear();
        b
    }
    fn push(&mut self, sock: usize, out: Out, stats: &NetStats) {
        if self.queues.len() <= sock {
            self.queues.resize_with(sock + 1, Vec::new);
        }
        self.queues[sock].push(out);
        if self.queues[sock].len() >= flush_batch() {
            self.flush_one(sock, stats);
        }
    }
    fn flush_one(&mut self, sock: usize, stats: &NetStats) {
        if self.queues[sock].is_empty() {
            return;
        }
        let mut q = std::mem::take(&mut self.queues[sock]);
        #[cfg(target_os = "linux")]
        let (dropped, bytes) = send_batch(&super::session::sockets()[sock], &q, &mut self.scratch);
        #[cfg(not(target_os = "linux"))]
        let (dropped, bytes) = send_batch(&super::session::sockets()[sock], &q);
        stats.bytes_out.fetch_add(bytes as u64, Ordering::Relaxed);
        if dropped > 0 {
            stats.tx_drops.fetch_add(dropped as u64, Ordering::Relaxed);
        }
        for o in q.drain(..) {
            if self.pool.len() < 256 {
                self.pool.push(o.buf);
            }
        }
        self.queues[sock] = q;
    }
    fn flush_all(&mut self, stats: &NetStats) {
        for s in 0..self.queues.len() {
            self.flush_one(s, stats);
        }
    }
}

/// Send what's batched on every fan-out worker (call after the fan-out).
/// The calling thread too: a small fan-out (a few players) runs on it, not on
/// the pool, and its batch would otherwise wait until BATCH clients piled up.
pub fn flush_workers(stats: &NetStats) {
    TX.with(|tx| tx.borrow_mut().flush_all(stats));
    rayon::broadcast(|_| TX.with(|tx| tx.borrow_mut().flush_all(stats)));
}

/// Returns (datagrams dropped, bytes sent). Datagrams the kernel won't take
/// right now are dropped: they're this tick's data, and the reliable ones
/// will be resent. All staging vectors live in the caller's thread-local
/// `SendScratch` — zero allocations per call after warmup.
#[cfg(target_os = "linux")]
fn send_batch(sock: &UdpSocket, q: &[Out], sc: &mut SendScratch) -> (usize, usize) {
    use std::os::fd::AsRawFd;
    const SOL_UDP: libc::c_int = 17;
    const UDP_SEGMENT: libc::c_int = 103;
    sc.clear();
    sc.reserve(q.len());
    for o in q {
        // Both families are staged (IPv6 was previously silently dropped).
        let mut ss: libc::sockaddr_storage = unsafe { std::mem::zeroed() };
        let namelen = stage_addr(&o.addr, &mut ss);
        sc.addrs.push(ss);
        sc.namelens.push(namelen);
        sc.iovs.push(libc::iovec { iov_base: o.buf.as_ptr() as *mut _, iov_len: o.buf.len() });
        sc.segs.push(o.segs);
        sc.cmsgs.push([0u64; 4]);
    }
    let n = sc.iovs.len();
    sc.msgs.reserve(n - sc.msgs.len());
    for i in 0..n {
        let mut h: libc::msghdr = unsafe { std::mem::zeroed() };
        h.msg_name = &mut sc.addrs[i] as *mut _ as *mut _;
        h.msg_namelen = sc.namelens[i];
        h.msg_iov = &mut sc.iovs[i];
        h.msg_iovlen = 1;
        if sc.segs[i] > 1 {
            unsafe {
                h.msg_control = sc.cmsgs[i].as_mut_ptr() as *mut _;
                h.msg_controllen = libc::CMSG_SPACE(2) as _;
                let c = libc::CMSG_FIRSTHDR(&h);
                (*c).cmsg_level = SOL_UDP;
                (*c).cmsg_type = UDP_SEGMENT;
                (*c).cmsg_len = libc::CMSG_LEN(2) as _;
                std::ptr::write_unaligned(libc::CMSG_DATA(c) as *mut u16, DGRAM_MAX as u16);
            }
        }
        sc.msgs.push(libc::mmsghdr { msg_hdr: h, msg_len: 0 });
    }
    let (mut done, mut bytes, mut skipped) = (0usize, 0usize, 0usize);
    while done < sc.msgs.len() {
        let r = unsafe { libc::sendmmsg(sock.as_raw_fd(), sc.msgs[done..].as_mut_ptr(), (sc.msgs.len() - done) as u32, 0) };
        if r <= 0 {
            match std::io::Error::last_os_error().kind() {
                ErrorKind::Interrupted => continue,
                // Socket-wide backpressure: the rest of the batch waits
                // for the next flush (reliable frames are resent).
                ErrorKind::WouldBlock => break,
                // Destination-specific failure (e.g. EMSGSIZE on a
                // low-MTU path): drop only this entry and try the next
                // client instead of discarding the rest of the batch.
                _ => {
                    skipped += sc.segs[done];
                    done += 1;
                }
            }
            continue;
        }
        for m in &sc.msgs[done..done + r as usize] {
            bytes += m.msg_len as usize;
        }
        done += r as usize;
    }
    (skipped + sc.segs[done..].iter().sum::<usize>(), bytes)
}

#[cfg(not(target_os = "linux"))]
fn send_batch(sock: &UdpSocket, q: &[Out]) -> (usize, usize) {
    let (mut dropped, mut bytes) = (0, 0);
    for o in q {
        for d in o.buf.chunks(DGRAM_MAX) {
            match sock.send_to(d, o.addr) {
                Ok(n) => bytes += n,
                Err(_) => dropped += 1,
            }
        }
    }
    (dropped, bytes)
}

/// Take a recycled staging buffer from the session pool (Phase 2.4):
/// acked reliable chunks return their allocations here, so steady
/// state copies frame bytes into pooled buffers with zero heap allocs.
fn pooled(st: &mut SessState, chunk: &[u8]) -> Vec<u8> {
    let mut v = st.spare_rel.pop().unwrap_or_default();
    v.clear();
    v.extend_from_slice(chunk);
    v
}

/// Queue one tick's output for a client and send it: reliable messages
/// (`events`, the shared broadcast chunks, `rel`) are added to the client's
/// resend queue, then everything due goes out with the unreliable snapshot.
/// Returns the bytes queued.
///
/// Phase 2.1: `s.st` is held only to enqueue, snapshot the header, pack
/// due reliable messages and stamp `sent_tick`; it is dropped before
/// STATE streaming, `finish` and the `tx.push`/`sendmmsg` send, so no
/// fan-out worker ever blocks on a session lock across kernel TX work.
/// Phase 2.4: reliable frame copies reuse pooled buffers and STATE
/// records stream single-copy from grid-order spans into the Packer.
pub fn send_tick(s: &Session, events: &[u8], bcast: &[std::sync::Arc<Vec<u8>>], rel: &[u8], tick: u32, stats: &NetStats, out: &StateOut) -> u64 {
    let mut pk;
    {
        let mut guard = s.st.lock().unwrap();
        let st: &mut SessState = &mut guard;
        let add = |st: &mut SessState, body: Body| {
            st.out_bytes += body.bytes().len();
            let seq = st.next_seq;
            st.next_seq += 1;
            st.out.push_back(RelOut { seq, body, sent_tick: NEVER });
        };
        split_frames(events, |c| { let b = pooled(st, c); add(st, Body::Own(b)); });
        for b in bcast {
            add(st, Body::Shared(b.clone()));
        }
        split_frames(rel, |c| { let b = pooled(st, c); add(st, Body::Own(b)); });
        if st.out_bytes > MAX_BACKLOG {
            // the client stopped acking: drop it
            stats.slow_kicks.fetch_add(1, Ordering::Relaxed);
            s.kill.store(true, Ordering::Relaxed);
            return 0;
        }
        let hdr = (s.id, st.recv_next, tick, st.next_seq);
        pk = TX.with(|tx| {
            let tx = &mut *tx.borrow_mut();
            let mut pk = Packer::new(tx.buf(), hdr);
            for m in st.out.iter_mut() {
                if m.sent_tick != NEVER && tick.wrapping_sub(m.sent_tick) < RESEND_TICKS {
                    continue;
                }
                // Past the 255-segment cap the packer refuses the message:
                // leave sent_tick untouched so it is retried next tick.
                if pk.rel(m.seq, m.body.bytes()) {
                    m.sent_tick = tick;
                }
            }
            pk
        });
        drop(guard);
    }
    // Lock-free from here: direct STATE streaming, finish, inline send.
    // Wire order inside the datagrams: reliable (packed above), then
    // STATE spans, bobber frames, TICK_END.
    pk.push_state_spans(out.tick, out.spans, out.rec);
    pk.unrel(out.bob_frames);
    pk.push_tick_end(out.tick, out.move_seq, out.x, out.y, out.state, out.layer);
    let truncated = pk.truncated() + pk.truncated_rel();
    if truncated > 0 {
        stats.pack_truncated.fetch_add(truncated as u64, Ordering::Relaxed);
    }
    let (buf, segs) = pk.finish();
    let total = buf.len() as u64;
    TX.with(|tx| {
        let tx = &mut *tx.borrow_mut();
        if segs <= MAX_SEGS {
            tx.push(s.sock, Out { addr: s.addr, buf, segs }, stats);
        } else {
            // too many segments for one message: send in slices
            for chunk in buf.chunks(MAX_SEGS * DGRAM_MAX) {
                let segs = chunk.len().div_ceil(DGRAM_MAX);
                let mut b = tx.buf();
                b.extend_from_slice(chunk);
                tx.push(s.sock, Out { addr: s.addr, buf: b, segs }, stats);
            }
            tx.pool.push(buf);
        }
    });
    total
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use std::net::{Ipv4Addr, Ipv6Addr};

    #[test]
    fn stage_addr_handles_ipv4_and_ipv6() {
        let mut ss: libc::sockaddr_storage = unsafe { std::mem::zeroed() };
        let n4 = stage_addr(&SocketAddr::from((Ipv4Addr::new(127, 0, 0, 1), 7100)), &mut ss);
        assert_eq!(n4 as usize, std::mem::size_of::<libc::sockaddr_in>());
        assert_eq!(ss.ss_family, libc::AF_INET as u16);
        let s4 = unsafe { &*(&ss as *const libc::sockaddr_storage as *const libc::sockaddr_in) };
        assert_eq!(u16::from_be(s4.sin_port), 7100);
        assert_eq!(Ipv4Addr::from(u32::from_be(s4.sin_addr.s_addr)), Ipv4Addr::new(127, 0, 0, 1));

        let n6 = stage_addr(&SocketAddr::from((Ipv6Addr::LOCALHOST, 7101)), &mut ss);
        assert_eq!(n6 as usize, std::mem::size_of::<libc::sockaddr_in6>());
        assert_eq!(ss.ss_family, libc::AF_INET6 as u16);
        let s6 = unsafe { &*(&ss as *const libc::sockaddr_storage as *const libc::sockaddr_in6) };
        assert_eq!(u16::from_be(s6.sin6_port), 7101);
        assert_eq!(s6.sin6_addr.s6_addr, Ipv6Addr::LOCALHOST.octets());
    }
}
