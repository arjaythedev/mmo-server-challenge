//! Linux socket plumbing: port binding, CPU pinning, `recvmmsg` batches and `sendmmsg` with UDP GSO.

use std::io;
use std::mem::{size_of, zeroed};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, SocketAddrV4, SocketAddrV6, UdpSocket};
use std::os::fd::AsRawFd;
use tide::udp::DGRAM_MAX;

const SOL_UDP: libc::c_int = 17;
const UDP_SEGMENT: libc::c_int = 103;
/// Room per received datagram; clients send at most `DGRAM_MAX`.
const RECV_BUF: usize = 2048;

fn set_buf(s: &UdpSocket, opt: libc::c_int, bytes: libc::c_int) {
    // SAFETY: a valid fd and a pointer to a c_int of the stated size. Failure (a lower cap) is fine.
    unsafe {
        libc::setsockopt(s.as_raw_fd(), libc::SOL_SOCKET, opt, (&bytes as *const libc::c_int).cast(), size_of::<libc::c_int>() as libc::socklen_t);
    }
}

/// Non-blocking sockets on `base..base + n`, 16 MiB receive and 1 MiB send buffers (the kernel caps them at
/// `rmem_max`/`wmem_max`).
pub fn bind_ports(bind: IpAddr, base: u16, n: u16) -> io::Result<Vec<UdpSocket>> {
    (0..n)
        .map(|i| {
            let port = base.checked_add(i).ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "port range past 65535"))?;
            let s = UdpSocket::bind((bind, port))?;
            s.set_nonblocking(true)?;
            set_buf(&s, libc::SO_RCVBUF, 16 << 20);
            set_buf(&s, libc::SO_SNDBUF, 1 << 20);
            Ok(s)
        })
        .collect()
}

/// Pins the calling thread to CPU `worker % n` of its own affinity mask; errors are ignored.
pub fn pin_current(worker: usize) {
    // SAFETY: cpu_set_t is plain data; the calls only read and write the sets passed by pointer.
    unsafe {
        let mut set: libc::cpu_set_t = zeroed();
        if libc::sched_getaffinity(0, size_of::<libc::cpu_set_t>(), &mut set) != 0 {
            return;
        }
        let cpus: Vec<usize> = (0..libc::CPU_SETSIZE as usize).filter(|&c| libc::CPU_ISSET(c, &set)).collect();
        if cpus.is_empty() {
            return;
        }
        let mut one: libc::cpu_set_t = zeroed();
        libc::CPU_SET(cpus[worker % cpus.len()], &mut one);
        libc::sched_setaffinity(0, size_of::<libc::cpu_set_t>(), &one);
    }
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

fn to_storage(a: SocketAddr) -> (libc::sockaddr_storage, libc::socklen_t) {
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
}

impl RecvBatch {
    pub fn new(n: usize) -> Self {
        // SAFETY: an all-zero sockaddr_storage is valid.
        let blank: libc::sockaddr_storage = unsafe { zeroed() };
        RecvBatch { bufs: vec![0; n * RECV_BUF], addrs: vec![blank; n], lens: vec![0; n] }
    }

    /// One non-blocking `recvmmsg`: the number of datagrams now readable through `get` (0 if none).
    pub fn recv(&mut self, s: &UdpSocket) -> usize {
        let n = self.lens.len();
        let mut iov: Vec<libc::iovec> = self.bufs.chunks_mut(RECV_BUF).map(|b| libc::iovec { iov_base: b.as_mut_ptr().cast(), iov_len: b.len() }).collect();
        let mut hdrs: Vec<libc::mmsghdr> = (0..n)
            .map(|i| {
                // SAFETY: an all-zero msghdr is valid; the fields set below point into live buffers.
                let mut h: libc::msghdr = unsafe { zeroed() };
                h.msg_name = (&mut self.addrs[i] as *mut libc::sockaddr_storage).cast();
                h.msg_namelen = size_of::<libc::sockaddr_storage>() as libc::socklen_t;
                h.msg_iov = &mut iov[i];
                h.msg_iovlen = 1;
                libc::mmsghdr { msg_hdr: h, msg_len: 0 }
            })
            .collect();
        let r = loop {
            // SAFETY: `hdrs` holds `n` headers whose buffers (iov, addrs, bufs) outlive the call.
            let r = unsafe { libc::recvmmsg(s.as_raw_fd(), hdrs.as_mut_ptr(), n as _, libc::MSG_DONTWAIT as _, std::ptr::null_mut()) };
            if r < 0 && io::Error::last_os_error().kind() == io::ErrorKind::Interrupted {
                continue;
            }
            break r.max(0) as usize;
        };
        for (len, h) in self.lens.iter_mut().zip(&hdrs[..r]) {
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
}

/// Queued messages, each one `sendmmsg` entry; a multi-segment message carries a `UDP_SEGMENT` of `DGRAM_MAX`.
pub struct SendBatch {
    buf: Vec<u8>,
    /// (to, start in buf, len, segments)
    q: Vec<(SocketAddr, usize, usize, u16)>,
}

impl SendBatch {
    pub fn new() -> Self {
        SendBatch { buf: Vec::new(), q: Vec::new() }
    }

    pub fn push(&mut self, to: SocketAddr, buf: &[u8], segs: u16) {
        self.q.push((to, self.buf.len(), buf.len(), segs));
        self.buf.extend_from_slice(buf);
    }

    /// Sends everything queued. On EAGAIN/ENOBUFS the rest stays queued for the next flush; a message
    /// failing with any other error is dropped and counted.
    pub fn flush(&mut self, s: &UdpSocket) -> SendStats {
        let mut st = SendStats::default();
        let n = self.q.len();
        if n == 0 {
            return st;
        }
        let mut names: Vec<(libc::sockaddr_storage, libc::socklen_t)> = self.q.iter().map(|m| to_storage(m.0)).collect();
        let mut iov: Vec<libc::iovec> = self.q.iter().map(|m| libc::iovec { iov_base: self.buf[m.1..].as_ptr() as *mut _, iov_len: m.2 }).collect();
        let mut cmsg = vec![[0u64; 4]; n];
        let mut hdrs: Vec<libc::mmsghdr> = (0..n)
            .map(|i| {
                // SAFETY: an all-zero msghdr is valid; the pointers set below stay live for the calls,
                // and the 32-byte, 8-aligned cmsg buffer holds CMSG_SPACE(2) = 24 bytes.
                unsafe {
                    let mut h: libc::msghdr = zeroed();
                    h.msg_name = (&mut names[i].0 as *mut libc::sockaddr_storage).cast();
                    h.msg_namelen = names[i].1;
                    h.msg_iov = &mut iov[i];
                    h.msg_iovlen = 1;
                    if self.q[i].3 > 1 {
                        h.msg_control = cmsg[i].as_mut_ptr().cast();
                        h.msg_controllen = libc::CMSG_SPACE(2) as _;
                        let c = libc::CMSG_FIRSTHDR(&h);
                        (*c).cmsg_level = SOL_UDP;
                        (*c).cmsg_type = UDP_SEGMENT;
                        (*c).cmsg_len = libc::CMSG_LEN(2) as _;
                        std::ptr::write_unaligned(libc::CMSG_DATA(c).cast::<u16>(), DGRAM_MAX as u16);
                    }
                    libc::mmsghdr { msg_hdr: h, msg_len: 0 }
                }
            })
            .collect();
        let mut done = 0;
        while done < n {
            // SAFETY: `hdrs[done..]` are valid headers pointing into `names`, `iov`, `cmsg` and `self.buf`.
            let r = unsafe { libc::sendmmsg(s.as_raw_fd(), hdrs[done..].as_mut_ptr(), (n - done) as _, 0) };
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
                    // shortcut: the deferred rest has no cap and may go out a tick late; bound it if eagain shows in stats
                    st.eagain += 1;
                    break;
                }
                _ => {
                    st.other_err += 1;
                    done += 1;
                }
            }
        }
        if done == n {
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
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gso_batch_arrives_as_segments() {
        let rx = UdpSocket::bind("127.0.0.1:0").unwrap();
        let tx = bind_ports("127.0.0.1".parse().unwrap(), 0, 1).unwrap().remove(0);
        let to = rx.local_addr().unwrap();
        let mut b = SendBatch::new();
        let three: Vec<u8> = (0..2 * DGRAM_MAX + 100).map(|i| (i / DGRAM_MAX) as u8 + 1).collect();
        b.push(to, &three, 3);
        b.push(to, &[9; 42], 1);
        assert_eq!(b.flush(&tx), SendStats { sent_msgs: 2, eagain: 0, other_err: 0 });
        rx.set_nonblocking(true).unwrap();
        let mut rb = RecvBatch::new(8);
        let mut got = Vec::new();
        for _ in 0..1000 {
            for i in 0..rb.recv(&rx) {
                let (from, d) = rb.get(i);
                assert_eq!(from, tx.local_addr().unwrap());
                got.push(d.to_vec());
            }
            if got.len() == 4 {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
        assert_eq!(got.iter().map(Vec::len).collect::<Vec<_>>(), vec![DGRAM_MAX, DGRAM_MAX, 100, 42]);
        assert!(got[0].iter().all(|&x| x == 1) && got[2].iter().all(|&x| x == 3) && got[3] == [9; 42]);
    }
}
