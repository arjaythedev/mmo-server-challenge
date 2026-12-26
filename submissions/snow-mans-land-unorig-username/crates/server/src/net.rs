//! Linux socket plumbing: port binding, CPU pinning, `recvmmsg` batches and `sendmmsg` with UDP GSO.

use crate::packer::Packed;
#[cfg(not(test))]
use libc::sendmmsg;
#[cfg(test)]
use tests::sendmmsg;
use std::io;
use std::mem::{size_of, zeroed};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, SocketAddrV4, SocketAddrV6, UdpSocket};
use std::os::fd::AsRawFd;
use tide::udp::DGRAM_MAX;

const SOL_UDP: libc::c_int = 17;
const UDP_SEGMENT: libc::c_int = 103;
/// Room per received datagram; clients send at most `DGRAM_MAX`.
const RECV_BUF: usize = 2048;

fn set_opt(s: &UdpSocket, level: libc::c_int, opt: libc::c_int, val: libc::c_int) {
    // SAFETY: a valid fd and a pointer to a c_int of the stated size. Failure (a lower cap, no DF) is fine.
    unsafe {
        libc::setsockopt(s.as_raw_fd(), level, opt, (&val as *const libc::c_int).cast(), size_of::<libc::c_int>() as libc::socklen_t);
    }
}

/// Non-blocking sockets on `base..base + n`, 16 MiB receive and 32 MiB send buffers (the kernel caps them at
/// `rmem_max`/`wmem_max`), sending with DF set (IP_PMTUDISC_DO; GSO messages may still exceed the MTU).
pub fn bind_ports(bind: IpAddr, base: u16, n: u16) -> io::Result<Vec<UdpSocket>> {
    (0..n)
        .map(|i| {
            let port = base.checked_add(i).ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "port range past 65535"))?;
            let s = UdpSocket::bind((bind, port))?;
            s.set_nonblocking(true)?;
            set_opt(&s, libc::SOL_SOCKET, libc::SO_RCVBUF, 16 << 20);
            set_opt(&s, libc::SOL_SOCKET, libc::SO_SNDBUF, 32 << 20);
            // DF with no IP ID: under the default WANT mode every send draws one from an ip_idents bucket,
            // an atomic all workers share since the bots come from one address
            set_opt(&s, libc::IPPROTO_IP, libc::IP_MTU_DISCOVER, libc::IP_PMTUDISC_DO);
            // Port 0 does not set SOCK_BINDPORT_LOCK, so disconnecting would drop the port
            if port != 0 {
                fix_txhash(&s)?;
            }
            Ok(s)
        })
        .collect()
}

/// Gives the socket a fixed random sk_txhash, so GSO skbs skip flow dissection and the socket feeds one TX
/// queue: connect() sets it without sending anything, and disconnecting keeps it and the bound port. No route
/// (or a loopback bind) only leaves the kernel default.
fn fix_txhash(s: &UdpSocket) -> io::Result<()> {
    let to = if s.local_addr()?.is_ipv4() { IpAddr::V4(Ipv4Addr::new(10, 255, 255, 1)) } else { IpAddr::V6(Ipv6Addr::new(0xfd00, 0, 0, 0, 0, 0, 0, 1)) };
    if s.connect((to, 9)).is_err() {
        return Ok(());
    }
    // SAFETY: a valid fd and a zeroed sockaddr, whose family is AF_UNSPEC, of the stated size.
    let a: libc::sockaddr = unsafe { zeroed() };
    if unsafe { libc::connect(s.as_raw_fd(), &a, size_of::<libc::sockaddr>() as libc::socklen_t) } != 0 {
        // Still connected, it would drop every client's datagrams
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// Pins the calling thread to CPU `worker % n` of its own affinity mask; errors are ignored. Returns
/// whether that CPU is worker 0's or its hyperthread sibling (false if unknown).
pub fn pin_current(worker: usize) -> bool {
    // SAFETY: cpu_set_t is plain data; the calls only read and write the sets passed by pointer.
    unsafe {
        let mut set: libc::cpu_set_t = zeroed();
        if libc::sched_getaffinity(0, size_of::<libc::cpu_set_t>(), &mut set) != 0 {
            return false;
        }
        let cpus: Vec<usize> = (0..libc::CPU_SETSIZE as usize).filter(|&c| libc::CPU_ISSET(c, &set)).collect();
        if cpus.is_empty() {
            return false;
        }
        let mut one: libc::cpu_set_t = zeroed();
        let me = cpus[worker % cpus.len()];
        libc::CPU_SET(me, &mut one);
        libc::sched_setaffinity(0, size_of::<libc::cpu_set_t>(), &one);
        let sib = std::fs::read_to_string(format!("/sys/devices/system/cpu/cpu{}/topology/thread_siblings_list", cpus[0])).unwrap_or_default();
        me == cpus[0] || in_cpu_list(&sib, me)
    }
}

/// Whether a sysfs CPU list ("0,4" or "0-1") names `cpu`.
fn in_cpu_list(list: &str, cpu: usize) -> bool {
    list.trim().split(',').any(|r| {
        let (a, b) = r.split_once('-').unwrap_or((r, r));
        matches!((a.parse::<usize>(), b.parse::<usize>()), (Ok(a), Ok(b)) if (a..=b).contains(&cpu))
    })
}

fn from_storage(a: &libc::sockaddr_storage) -> SocketAddr {
    // SAFETY: the kernel wrote a sockaddr of family `ss_family`; both kinds fit in sockaddr_storage.
    unsafe {
        if a.ss_family as libc::c_int == libc::AF_INET6 {
            let a = &*(a as *const libc::sockaddr_storage).cast::<libc::sockaddr_in6>();
            SocketAddr::V6(SocketAddrV6::new(Ipv6Addr::from(a.sin6_addr.s6_addr), u16::from_be(a.sin6_port), a.sin6_flowinfo, a.sin6_scope_id))
        } else {
            let a = &*(a as *const libc::sockaddr_storage).cast::<libc::sockaddr_in>();
            SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::from(u32::from_be(a.sin_addr.s_addr)), u16::from_be(a.sin_port)))
        }
    }
}

/// A peer address as `sendmmsg` takes it; each session converts its address once (`to_storage`).
pub type Name = (libc::sockaddr_storage, libc::socklen_t);

pub fn to_storage(a: SocketAddr) -> Name {
    // SAFETY: zeroed sockaddr_storage is valid, and each sockaddr kind written into it fits.
    unsafe {
        let mut s: libc::sockaddr_storage = zeroed();
        let len = match a {
            SocketAddr::V4(v) => {
                let p = &mut *(&mut s as *mut libc::sockaddr_storage).cast::<libc::sockaddr_in>();
                p.sin_family = libc::AF_INET as libc::sa_family_t;
                p.sin_port = v.port().to_be();
                p.sin_addr.s_addr = u32::from(*v.ip()).to_be();
                size_of::<libc::sockaddr_in>()
            }
            SocketAddr::V6(v) => {
                let p = &mut *(&mut s as *mut libc::sockaddr_storage).cast::<libc::sockaddr_in6>();
                p.sin6_family = libc::AF_INET6 as libc::sa_family_t;
                p.sin6_port = v.port().to_be();
                p.sin6_addr.s6_addr = v.ip().octets();
                p.sin6_flowinfo = v.flowinfo();
                p.sin6_scope_id = v.scope_id();
                size_of::<libc::sockaddr_in6>()
            }
        };
        (s, len as libc::socklen_t)
    }
}

pub struct RecvBatch {
    bufs: Vec<u8>,
    addrs: Vec<libc::sockaddr_storage>,
    lens: Vec<usize>,
    /// `recvmmsg` arguments, rebuilt by each `recv` in buffers kept across calls.
    iov: Vec<libc::iovec>,
    hdrs: Vec<libc::mmsghdr>,
}

impl RecvBatch {
    pub fn new(n: usize) -> Self {
        // SAFETY: an all-zero sockaddr_storage is valid.
        let blank: libc::sockaddr_storage = unsafe { zeroed() };
        RecvBatch { bufs: vec![0; n * RECV_BUF], addrs: vec![blank; n], lens: vec![0; n], iov: Vec::with_capacity(n), hdrs: Vec::with_capacity(n) }
    }

    /// One non-blocking `recvmmsg`: the number of datagrams now readable through `get` (0 if none).
    pub fn recv(&mut self, s: &UdpSocket) -> usize {
        let n = self.lens.len();
        self.iov.clear();
        self.iov.extend(self.bufs.chunks_mut(RECV_BUF).map(|b| libc::iovec { iov_base: b.as_mut_ptr().cast(), iov_len: b.len() }));
        self.hdrs.clear();
        self.hdrs.extend((0..n).map(|i| {
            // SAFETY: an all-zero msghdr is valid; the fields set below point into live buffers.
            let mut h: libc::msghdr = unsafe { zeroed() };
            h.msg_name = (&mut self.addrs[i] as *mut libc::sockaddr_storage).cast();
            h.msg_namelen = size_of::<libc::sockaddr_storage>() as libc::socklen_t;
            h.msg_iov = &mut self.iov[i];
            h.msg_iovlen = 1;
            libc::mmsghdr { msg_hdr: h, msg_len: 0 }
        }));
        let r = loop {
            // SAFETY: `hdrs` holds `n` headers whose buffers (iov, addrs, bufs) outlive the call.
            let r = unsafe { libc::recvmmsg(s.as_raw_fd(), self.hdrs.as_mut_ptr(), n as _, libc::MSG_DONTWAIT as _, std::ptr::null_mut()) };
            if r < 0 && io::Error::last_os_error().kind() == io::ErrorKind::Interrupted {
                continue;
            }
            break r.max(0) as usize;
        };
        for (len, h) in self.lens.iter_mut().zip(&self.hdrs[..r]) {
            *len = h.msg_len as usize;
        }
        r
    }

    pub fn get(&self, i: usize) -> (SocketAddr, &[u8]) {
        (from_storage(&self.addrs[i]), &self.bufs[i * RECV_BUF..][..self.lens[i]])
    }
}

#[derive(Default, Debug, PartialEq)]
pub struct SendStats {
    pub sent_msgs: u32,
    pub eagain: u32,
    pub other_err: u32,
    pub gso_fallback: u32,
}

/// Queued messages, each one `sendmmsg` entry; a multi-segment message carries a `UDP_SEGMENT` of `DGRAM_MAX`.
pub struct SendBatch {
    buf: Vec<u8>,
    /// (to, start in buf, len, segments)
    q: Vec<(Name, usize, usize, u16)>,
    /// `sendmmsg` arguments, rebuilt by each `flush` in buffers kept across calls.
    iov: Vec<libc::iovec>,
    cmsg: Vec<[u64; 4]>,
    hdrs: Vec<libc::mmsghdr>,
    /// Benchmarks only: `flush` drops the queue as if it had all been sent, with no syscall.
    pub dry: bool,
    /// Tests only: `flush` first appends each queued message's (to, bytes, segments) here.
    #[cfg(test)]
    pub tap: Option<Vec<(SocketAddr, Vec<u8>, u16)>>,
}

impl SendBatch {
    pub fn new() -> Self {
        SendBatch {
            buf: Vec::new(),
            q: Vec::new(),
            iov: Vec::new(),
            cmsg: Vec::new(),
            hdrs: Vec::new(),
            dry: false,
            #[cfg(test)]
            tap: None,
        }
    }

    pub fn push(&mut self, to: &Name, buf: &[u8], segs: u16) {
        self.q.push((*to, self.buf.len(), buf.len(), segs));
        self.buf.extend_from_slice(buf);
    }

    /// Queues one client's tick packed in place: `pack` appends it to the batch buffer and returns its
    /// messages at their offsets there (as `packer::pack_tick` does), so it is never copied in user space.
    pub fn push_packed(&mut self, to: &Name, pack: impl FnOnce(&mut Vec<u8>) -> Packed) -> Packed {
        let pk = pack(&mut self.buf);
        self.q.extend(pk.msgs().map(|(at, len, segs)| (*to, at, len, segs)));
        pk
    }

    /// Sends everything queued. On EAGAIN/ENOBUFS the rest stays queued for the next flush. A multi-segment
    /// message the kernel will not segment (EINVAL, EOPNOTSUPP, EIO) goes out as its single datagrams instead
    /// and is counted; a message failing with any other error is dropped and counted.
    pub fn flush(&mut self, s: &UdpSocket) -> SendStats {
        let mut st = SendStats::default();
        let n = self.q.len();
        if n == 0 {
            return st;
        }
        #[cfg(test)]
        if let Some(t) = &mut self.tap {
            t.extend(self.q.iter().map(|m| (from_storage(&m.0 .0), self.buf[m.1..m.1 + m.2].to_vec(), m.3)));
        }
        if self.dry {
            // clear, not replace: the buffers keep their capacity as after a real flush
            self.q.clear();
            self.buf.clear();
            st.sent_msgs = n as u32;
            return st;
        }
        self.build();
        let mut done = 0;
        while done < self.q.len() {
            // SAFETY: `hdrs[done..]` are valid headers pointing into `q`, `iov`, `cmsg` and `buf`.
            let r = unsafe { sendmmsg(s.as_raw_fd(), self.hdrs[done..].as_mut_ptr(), (self.q.len() - done) as _, 0) };
            if r > 0 {
                st.sent_msgs += r as u32;
                done += r as usize;
                continue;
            }
            if r == 0 {
                break;
            }
            match io::Error::last_os_error().raw_os_error() {
                Some(libc::EINTR) => {}
                Some(libc::EAGAIN | libc::ENOBUFS) => {
                    // the rest goes with the next flush; `tick::send` drops what its last flush leaves
                    st.eagain += 1;
                    break;
                }
                Some(libc::EINVAL | libc::EOPNOTSUPP | libc::EIO) if self.q[done].3 > 1 => {
                    // shortcut: rebuilds every header per refused message; rebuild from `done` if gso_fallback shows in stats
                    st.gso_fallback += 1;
                    let (to, at, len, _) = self.q[done];
                    self.q.splice(done..=done, (0..len).step_by(DGRAM_MAX).map(|o| (to, at + o, (len - o).min(DGRAM_MAX), 1)));
                    self.build();
                }
                _ => {
                    st.other_err += 1;
                    done += 1;
                }
            }
        }
        if done == self.q.len() {
            self.q.clear();
            self.buf.clear();
        } else {
            let cut = self.q[done].1;
            self.q.drain(..done);
            self.q.iter_mut().for_each(|m| m.1 -= cut);
            self.buf.drain(..cut);
        }
        st
    }

    /// Drops whatever an EAGAIN left queued.
    pub fn clear(&mut self) {
        self.q.clear();
        self.buf.clear();
    }

    /// The `sendmmsg` arguments for everything queued.
    fn build(&mut self) {
        let n = self.q.len();
        self.iov.clear();
        self.iov.extend(self.q.iter().map(|m| libc::iovec { iov_base: self.buf[m.1..].as_ptr() as *mut _, iov_len: m.2 }));
        if self.cmsg.len() < n {
            self.cmsg.resize(n, [0; 4]);
        }
        self.hdrs.clear();
        self.hdrs.extend((0..n).map(|i| {
            // SAFETY: an all-zero msghdr is valid; the pointers set below stay live for the calls (the kernel
            // only reads the name), and the 32-byte, 8-aligned cmsg buffer holds CMSG_SPACE(2) = 24 bytes.
            unsafe {
                let mut h: libc::msghdr = zeroed();
                h.msg_name = (&self.q[i].0 .0 as *const libc::sockaddr_storage).cast_mut().cast();
                h.msg_namelen = self.q[i].0 .1;
                h.msg_iov = &mut self.iov[i];
                h.msg_iovlen = 1;
                if self.q[i].3 > 1 {
                    h.msg_control = self.cmsg[i].as_mut_ptr().cast();
                    h.msg_controllen = libc::CMSG_SPACE(2) as _;
                    let c = libc::CMSG_FIRSTHDR(&h);
                    (*c).cmsg_level = SOL_UDP;
                    (*c).cmsg_type = UDP_SEGMENT;
                    (*c).cmsg_len = libc::CMSG_LEN(2) as _;
                    std::ptr::write_unaligned(libc::CMSG_DATA(c).cast::<u16>(), DGRAM_MAX as u16);
                }
                libc::mmsghdr { msg_hdr: h, msg_len: 0 }
            }
        }));
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::cell::Cell;

    thread_local! {
        /// How many more messages this thread's sends take before they fail with EAGAIN, as from a full
        /// socket buffer; None for no limit.
        pub(crate) static ROOM: Cell<Option<u32>> = const { Cell::new(None) };
    }

    /// `libc::sendmmsg` for `SendBatch::flush` in tests, with `ROOM` applied.
    pub(super) unsafe fn sendmmsg(fd: libc::c_int, hdrs: *mut libc::mmsghdr, vlen: libc::c_uint, flags: libc::c_int) -> libc::c_int {
        let room = ROOM.get();
        if room == Some(0) {
            // SAFETY: errno is this thread's own int.
            unsafe { *libc::__errno_location() = libc::EAGAIN };
            return -1;
        }
        // SAFETY: the caller's contract, with at most `vlen` headers passed on.
        let r = unsafe { libc::sendmmsg(fd, hdrs, room.map_or(vlen, |n| vlen.min(n)), flags) };
        if r > 0 {
            ROOM.set(room.map(|n| n - r as u32));
        }
        r
    }

    /// Up to `n` datagrams that reach `rx`, each checked to come from `from`.
    fn drain(rb: &mut RecvBatch, rx: &UdpSocket, from: SocketAddr, n: usize) -> Vec<Vec<u8>> {
        let mut got = Vec::new();
        for _ in 0..1000 {
            for i in 0..rb.recv(rx) {
                let (a, d) = rb.get(i);
                assert_eq!(a, from);
                got.push(d.to_vec());
            }
            if got.len() >= n {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
        got
    }

    fn get_opt(s: &UdpSocket, level: libc::c_int, opt: libc::c_int) -> libc::c_int {
        let (mut v, mut l): (libc::c_int, _) = (0, size_of::<libc::c_int>() as libc::socklen_t);
        // SAFETY: a valid fd and a c_int of the stated size for the kernel to write.
        assert_eq!(unsafe { libc::getsockopt(s.as_raw_fd(), level, opt, (&mut v as *mut libc::c_int).cast(), &mut l) }, 0);
        v
    }

    /// Two flushes through one batch, the second with the order and the receivers swapped, so it reuses the
    /// first's buffers with the GSO message in the other slot: each message reaches its own address, split
    /// into its segments, from a socket that sets DF on every datagram (IP_PMTUDISC_DO).
    #[test]
    fn gso_batch_arrives_as_segments() {
        let rx = [(); 2].map(|_| UdpSocket::bind("127.0.0.1:0").unwrap());
        let tx = bind_ports("127.0.0.1".parse().unwrap(), 0, 1).unwrap().remove(0);
        assert_eq!(get_opt(&tx, libc::IPPROTO_IP, libc::IP_MTU_DISCOVER), libc::IP_PMTUDISC_DO);
        let from = tx.local_addr().unwrap();
        let (mut b, mut rb) = (SendBatch::new(), RecvBatch::new(8));
        let three: Vec<u8> = (0..2 * DGRAM_MAX + 100).map(|i| (i / DGRAM_MAX) as u8 + 1).collect();
        for k in 0..2 {
            let (to3, to1) = (to_storage(rx[k].local_addr().unwrap()), to_storage(rx[1 - k].local_addr().unwrap()));
            if k == 0 {
                b.push(&to3, &three, 3);
                b.push(&to1, &[9; 42], 1);
            } else {
                b.push(&to1, &[9; 42], 1);
                b.push(&to3, &three, 3);
            }
            assert_eq!(b.flush(&tx), SendStats { sent_msgs: 2, eagain: 0, other_err: 0, gso_fallback: 0 });
            let got = drain(&mut rb, &rx[k], from, 3);
            assert_eq!(got.iter().map(Vec::len).collect::<Vec<_>>(), vec![DGRAM_MAX, DGRAM_MAX, 100]);
            assert!((0..3).all(|i| got[i].iter().all(|&x| x == i as u8 + 1)));
            assert_eq!(drain(&mut rb, &rx[1 - k], from, 1), vec![vec![9; 42]]);
        }
    }

    /// With UDP checksums off (SO_NO_CHECK) the kernel refuses every GSO send with EINVAL, as a device
    /// without checksum offload does with EIO: each refused message goes out in its place as its datagrams.
    #[test]
    fn refused_gso_message_goes_out_as_datagrams() {
        let rx = [(); 2].map(|_| UdpSocket::bind("127.0.0.1:0").unwrap());
        let tx = bind_ports("127.0.0.1".parse().unwrap(), 0, 1).unwrap().remove(0);
        set_opt(&tx, libc::SOL_SOCKET, libc::SO_NO_CHECK, 1);
        let from = tx.local_addr().unwrap();
        let (mut b, mut rb) = (SendBatch::new(), RecvBatch::new(8));
        let three: Vec<u8> = (0..2 * DGRAM_MAX + 100).map(|i| (i / DGRAM_MAX) as u8 + 1).collect();
        let two = &three[..DGRAM_MAX + 7];
        b.push(&to_storage(rx[0].local_addr().unwrap()), &three, 3);
        b.push(&to_storage(rx[1].local_addr().unwrap()), &[9; 42], 1);
        b.push(&to_storage(rx[1].local_addr().unwrap()), two, 2);
        assert_eq!(b.flush(&tx), SendStats { sent_msgs: 6, eagain: 0, other_err: 0, gso_fallback: 2 });
        let dgrams = |m: &[u8]| m.chunks(DGRAM_MAX).map(<[u8]>::to_vec).collect::<Vec<_>>();
        assert_eq!(drain(&mut rb, &rx[0], from, 3), dgrams(&three));
        assert_eq!(drain(&mut rb, &rx[1], from, 3), [vec![vec![9; 42]], dgrams(two)].concat());
        assert_eq!(b.flush(&tx), SendStats::default(), "the queue is empty");
    }

    /// After the connect and disconnect that fix the txhash, a socket on a wildcard address keeps its port and
    /// both receives from and sends to peers it never connected to.
    #[test]
    fn fixed_txhash_socket_talks_to_any_peer() {
        let port = UdpSocket::bind("0.0.0.0:0").unwrap().local_addr().unwrap().port();
        let s = bind_ports("0.0.0.0".parse().unwrap(), port, 1).unwrap().remove(0);
        assert_eq!(s.local_addr().unwrap(), SocketAddr::from(([0, 0, 0, 0], port)));
        assert_eq!(s.peer_addr().unwrap_err().kind(), io::ErrorKind::NotConnected);
        let at: SocketAddr = ([127, 0, 0, 1], port).into();
        let peers = [(); 2].map(|_| UdpSocket::bind("127.0.0.1:0").unwrap());
        let (mut b, mut rb) = (SendBatch::new(), RecvBatch::new(8));
        for (i, p) in peers.iter().enumerate() {
            p.send_to(&[i as u8; 5], at).unwrap();
            assert_eq!(drain(&mut rb, &s, p.local_addr().unwrap(), 1), vec![vec![i as u8; 5]]);
            b.push(&to_storage(p.local_addr().unwrap()), &[i as u8 + 7; 3], 1);
        }
        assert_eq!(b.flush(&s).sent_msgs, 2);
        for (i, p) in peers.iter().enumerate() {
            assert_eq!(drain(&mut rb, p, at, 1), vec![vec![i as u8 + 7; 3]]);
        }
    }

    /// Behind a queued message, the batch gets the same bytes and GSO messages, shifted to their place, as
    /// packing into a fresh buffer gives.
    #[test]
    fn push_packed_appends_in_place() {
        use crate::packer::{pack_tick, Hdr};
        let addr = "127.0.0.1:9".parse().unwrap();
        let to = to_storage(addr);
        let table: Vec<[u8; 13]> = (0..6000).map(|i| crate::wire::record(i, i as f32, 0.5, 1)).collect();
        let spans: Vec<(u32, u32)> = (0..6000).rev().map(|i| (i, i + 1)).collect();
        let pack = |out: &mut Vec<u8>| pack_tick(out, &Hdr { session: 1, ack: 1, tick: 1, rel_next: 1 }, &[], &[], &table, &spans, 6000, &[1, 0, 0x87]);
        let mut b = SendBatch::new();
        b.push(&to, &[9; 42], 1);
        let pk = b.push_packed(&to, pack);
        let mut fresh = Vec::new();
        let want = pack(&mut fresh);
        assert!(want.msgs().count() >= 2 && pk.msgs().map(|m| m.0 - 42).eq(want.msgs().map(|m| m.0)));
        assert_eq!(b.buf[42..], fresh[..]);
        assert!(b.q[1..].iter().map(|m| (from_storage(&m.0 .0), m.0 .1, m.1 - 42, m.2, m.3)).eq(want.msgs().map(|m| (addr, to.1, m.0, m.1, m.2))));
    }

    /// The socket fills after `k` sends (EAGAIN), anywhere in the queue: the rest stays queued at its new
    /// offsets, another client's tick packs in behind it, and the next flush sends both, so every datagram
    /// arrives once, in order and cut where packing cut it. With GSO refused (SO_NO_CHECK) every send is one
    /// datagram and the fallback splices the leftover queue.
    #[test]
    fn partial_send_keeps_the_rest_queued_in_order() {
        use crate::packer::{pack_tick, Hdr, GSO_MAX_SEGS};
        let table: Vec<[u8; 13]> = (0..4400).map(|i| crate::wire::record(i, i as f32, 0.5, 1)).collect();
        let table = &table;
        let pack = |n: usize| move |out: &mut Vec<u8>| pack_tick(out, &Hdr { session: n as u32, ack: 1, tick: 1, rel_next: 1 }, &[], &[], table, &[(0, n as u32)], n, &[1, 0, 0x87]);
        // the GSO messages of a tick of `n` records, each as the datagrams it arrives as
        let msgs = |n: usize| -> Vec<Vec<Vec<u8>>> {
            let mut out = Vec::new();
            let pk = pack(n)(&mut out);
            pk.msgs().map(|(at, len, _)| out[at..at + len].chunks(DGRAM_MAX).map(<[u8]>::to_vec).collect()).collect()
        };
        let (a, b2) = ([vec![vec![9; 42]]].into_iter().chain(msgs(4400)).chain(msgs(300)).collect::<Vec<_>>(), msgs(150));
        assert!(a.len() == 4 && a[1].len() == GSO_MAX_SEGS && a[2..].iter().chain(&b2).all(|m| m.len() > 1) && b2.len() == 1);
        for refuse in [false, true] {
            // what one send carries: a message, or a datagram once the kernel refuses GSO
            let unit = |m: &[Vec<Vec<u8>>]| -> Vec<Vec<Vec<u8>>> { if refuse { m.concat().into_iter().map(|d| vec![d]).collect() } else { m.to_vec() } };
            let (a, b2) = (unit(&a), unit(&b2));
            for k in 0..=a.len() {
                let rx = [(); 2].map(|_| UdpSocket::bind("127.0.0.1:0").unwrap());
                rx.iter().for_each(|r| set_opt(r, libc::SOL_SOCKET, libc::SO_RCVBUF, 4 << 20));
                let tx = bind_ports("127.0.0.1".parse().unwrap(), 0, 1).unwrap().remove(0);
                set_opt(&tx, libc::SOL_SOCKET, libc::SO_NO_CHECK, refuse as libc::c_int);
                let (from, to) = (tx.local_addr().unwrap(), [0, 1].map(|i| to_storage(rx[i].local_addr().unwrap())));
                let (mut b, mut rb) = (SendBatch::new(), RecvBatch::new(64));
                b.push(&to[0], &[9; 42], 1);
                b.push_packed(&to[0], pack(4400));
                b.push_packed(&to[0], pack(300));
                ROOM.set(Some(k as u32));
                let st = b.flush(&tx);
                ROOM.set(None);
                assert_eq!((st.sent_msgs, st.eagain, st.other_err), (k as u32, (k < a.len()) as u32, 0), "refuse {refuse}, k {k}");
                let (sent, rest) = (a[..k].concat(), a[k..].concat());
                if k > 0 {
                    assert_eq!(drain(&mut rb, &rx[0], from, sent.len()), sent, "refuse {refuse}, k {k}");
                }
                b.push_packed(&to[1], pack(150));
                let st = b.flush(&tx);
                assert_eq!((st.sent_msgs, st.eagain, st.other_err), ((a.len() - k + b2.len()) as u32, 0, 0), "refuse {refuse}, k {k}");
                if k < a.len() {
                    assert_eq!(drain(&mut rb, &rx[0], from, rest.len()), rest, "refuse {refuse}, k {k}");
                }
                assert_eq!(drain(&mut rb, &rx[1], from, b2.concat().len()), b2.concat(), "refuse {refuse}, k {k}");
                assert!(b.q.is_empty() && b.buf.is_empty());
            }
        }
    }

    #[test]
    fn cpu_lists_parse_as_sysfs_writes_them() {
        assert!(in_cpu_list("0,4\n", 4) && in_cpu_list("2-3", 3) && !in_cpu_list("0-1", 4) && !in_cpu_list("", 0));
    }

    #[test]
    fn dry_batch_drops_the_queue_unsent() {
        let rx = UdpSocket::bind("127.0.0.1:0").unwrap();
        let tx = bind_ports("127.0.0.1".parse().unwrap(), 0, 1).unwrap().remove(0);
        let mut b = SendBatch { dry: true, ..SendBatch::new() };
        b.push(&to_storage(rx.local_addr().unwrap()), &[7; 42], 1);
        assert_eq!(b.flush(&tx), SendStats { sent_msgs: 1, eagain: 0, other_err: 0, gso_fallback: 0 });
        assert_eq!(b.flush(&tx), SendStats::default(), "the queue is empty");
        rx.set_nonblocking(true).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        assert!(rx.recv(&mut [0; 64]).is_err(), "nothing was sent");
    }
}
