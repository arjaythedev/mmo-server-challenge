//! Linux UDP socket tuning: buffers, don't-fragment, a fixed `sk_txhash`
//! and socket-level `UDP_SEGMENT` GSO. Every option is best-effort: a
//! refused `setsockopt`/`connect` keeps the previous behaviour, and the
//! caller falls back to the per-message cmsg. Non-Linux is a no-op.
//!
//! `TIDE_TXHASH`, `TIDE_SOCK_GSO` and `TIDE_PMTUDISC_DO` default on; `=0`
//! turns each off. `TIDE_SNDBUF_MB` defaults to 32 (clamped 1..=128). The
//! env is read once per process.

use std::net::UdpSocket;
use std::sync::OnceLock;

#[cfg(any(feature = "bench", test))]
use super::STATE_SEG;

#[cfg(target_os = "linux")]
const SOL_UDP: libc::c_int = 17;
#[cfg(target_os = "linux")]
const UDP_SEGMENT: libc::c_int = 103;

pub(super) const DEFAULT_SNDBUF_MB: usize = 32;
const MIN_SNDBUF_MB: usize = 1;
const MAX_SNDBUF_MB: usize = 128;

fn parse_flag_default_on(raw: Option<&str>) -> bool {
    raw.is_none_or(|v| v != "0")
}

fn parse_sndbuf_mb(raw: Option<&str>) -> usize {
    raw.and_then(|v| v.trim().parse::<usize>().ok())
        .unwrap_or(DEFAULT_SNDBUF_MB)
        .clamp(MIN_SNDBUF_MB, MAX_SNDBUF_MB)
}

fn env_flag(name: &str) -> bool {
    parse_flag_default_on(std::env::var(name).ok().as_deref())
}

/// `TIDE_TXHASH=0` disables the fixed-`sk_txhash` tuning (default on).
pub(super) fn txhash_enabled() -> bool {
    static V: OnceLock<bool> = OnceLock::new();
    *V.get_or_init(|| env_flag("TIDE_TXHASH"))
}

/// `TIDE_SOCK_GSO=0` disables socket-level `UDP_SEGMENT`; default on.
pub(super) fn socket_gso_enabled() -> bool {
    static V: OnceLock<bool> = OnceLock::new();
    *V.get_or_init(|| env_flag("TIDE_SOCK_GSO"))
}

/// `TIDE_PMTUDISC_DO=0` disables the Linux DF socket option; default on.
pub(super) fn pmtudisc_do_enabled() -> bool {
    static V: OnceLock<bool> = OnceLock::new();
    *V.get_or_init(|| env_flag("TIDE_PMTUDISC_DO"))
}

/// Requested socket buffer bytes from `TIDE_SNDBUF_MB` (default 32 MiB).
pub(super) fn sndbuf_bytes() -> usize {
    static V: OnceLock<usize> = OnceLock::new();
    *V.get_or_init(|| parse_sndbuf_mb(std::env::var("TIDE_SNDBUF_MB").ok().as_deref()) << 20)
}

#[cfg(unix)]
fn set_opt(s: &UdpSocket, level: libc::c_int, name: libc::c_int, val: &libc::c_int) -> bool {
    use std::os::fd::AsRawFd;
    let sz = std::mem::size_of::<libc::c_int>() as libc::socklen_t;
    unsafe { libc::setsockopt(s.as_raw_fd(), level, name, val as *const _ as *const _, sz) == 0 }
}

/// Prefer the privileged FORCE buffer option on Linux; fall back to the plain
/// option (or a kernel clamp) when the container/capability refuses it.
#[cfg(target_os = "linux")]
fn set_force_or_plain(s: &UdpSocket, force: libc::c_int, plain: libc::c_int, v: &libc::c_int) {
    if !set_opt(s, libc::SOL_SOCKET, force, v) {
        let _ = set_opt(s, libc::SOL_SOCKET, plain, v);
    }
}

/// Production socket options: large buffers and, on Linux, DF (the kernel
/// then skips hashed IP-id generation for these small datagrams). Refused
/// options are ignored so restricted containers still start.
pub(super) fn set_buffers(s: &UdpSocket, bytes: usize) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        let v = bytes.min(libc::c_int::MAX as usize) as libc::c_int;
        #[cfg(target_os = "linux")]
        {
            set_force_or_plain(s, libc::SO_SNDBUFFORCE, libc::SO_SNDBUF, &v);
            set_force_or_plain(s, libc::SO_RCVBUFFORCE, libc::SO_RCVBUF, &v);
            if pmtudisc_do_enabled() {
                let _ = set_opt(s, libc::IPPROTO_IP, libc::IP_MTU_DISCOVER, &libc::IP_PMTUDISC_DO);
            }
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = set_opt(s, libc::SOL_SOCKET, libc::SO_SNDBUF, &v);
            let _ = set_opt(s, libc::SOL_SOCKET, libc::SO_RCVBUF, &v);
        }
    }
    #[cfg(not(unix))]
    let _ = (s, bytes);
    Ok(())
}

/// Give the socket a fixed random `sk_txhash`: `connect()` sets it without
/// sending anything, and an `AF_UNSPEC` connect keeps it and the bound port.
/// A connect error (no route, restricted netns, loopback bind) just leaves
/// the kernel default. A failed disconnect is returned: the socket would be
/// left connected and drop every other client's datagrams.
#[cfg(target_os = "linux")]
pub(super) fn fix_txhash(s: &UdpSocket) -> std::io::Result<()> {
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
    use std::os::fd::AsRawFd;
    let dummy = if s.local_addr().map(|a| a.is_ipv4()).unwrap_or(true) {
        IpAddr::V4(Ipv4Addr::new(10, 255, 255, 1))
    } else {
        IpAddr::V6(Ipv6Addr::new(0xfd00, 0, 0, 0, 0, 0, 0, 1))
    };
    if s.connect((dummy, 9)).is_err() {
        return Ok(());
    }
    let unspec: libc::sockaddr = unsafe { std::mem::zeroed() };
    let len = std::mem::size_of::<libc::sockaddr>() as libc::socklen_t;
    if unsafe { libc::connect(s.as_raw_fd(), &unspec, len) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(target_os = "linux"))]
pub(super) fn fix_txhash(_s: &UdpSocket) -> std::io::Result<()> {
    Ok(())
}

/// Set `UDP_SEGMENT` once per socket (a 4-byte int, unlike the `u16` cmsg
/// payload). True when active: `send_batch` then skips the cmsg. False means
/// the option was refused and the per-message cmsg path stays in use.
#[cfg(target_os = "linux")]
pub(super) fn enable_socket_gso(s: &UdpSocket, mss: u16) -> bool {
    set_opt(s, SOL_UDP, UDP_SEGMENT, &(mss as libc::c_int))
}

#[cfg(not(target_os = "linux"))]
pub(super) fn enable_socket_gso(_s: &UdpSocket, _mss: u16) -> bool {
    false
}

/// Bench-only: enable socket-level GSO on `s` when `TIDE_SOCK_GSO` allows.
#[cfg(feature = "bench")]
pub fn bench_enable_socket_gso(s: &UdpSocket) -> bool {
    socket_gso_enabled() && enable_socket_gso(s, STATE_SEG as u16)
}

/// Per bound-port socket-level GSO state, installed with the port table
/// (`session::start` / the bench installer). Absent or false means cmsg.
static SOCKET_GSO: OnceLock<Vec<bool>> = OnceLock::new();

pub(super) fn set_socket_gso(flags: Vec<bool>) {
    let _ = SOCKET_GSO.set(flags);
}

pub(super) fn socket_gso(sock: usize) -> bool {
    SOCKET_GSO.get().is_some_and(|v| v.get(sock) == Some(&true))
}

/// Attach the per-message `UDP_SEGMENT` cmsg for `mss`, using `cmsg` as
/// storage. Only used when socket-level GSO is inactive.
#[cfg(target_os = "linux")]
pub(super) fn stage_segment_cmsg(h: &mut libc::msghdr, cmsg: &mut [u64; 4], mss: u16) {
    unsafe {
        h.msg_control = cmsg.as_mut_ptr() as *mut _;
        h.msg_controllen = libc::CMSG_SPACE(2) as _;
        let c = libc::CMSG_FIRSTHDR(h);
        (*c).cmsg_level = SOL_UDP;
        (*c).cmsg_type = UDP_SEGMENT;
        (*c).cmsg_len = libc::CMSG_LEN(2) as _;
        std::ptr::write_unaligned(libc::CMSG_DATA(c) as *mut u16, mss);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flag_parser_defaults_on_unless_zero() {
        assert!(parse_flag_default_on(None));
        assert!(!parse_flag_default_on(Some("0")));
        assert!(parse_flag_default_on(Some("1")));
        assert!(parse_flag_default_on(Some("on")));
    }

    #[test]
    fn sndbuf_parser_defaults_invalid_and_clamps() {
        assert_eq!(parse_sndbuf_mb(None), DEFAULT_SNDBUF_MB);
        assert_eq!(parse_sndbuf_mb(Some("64")), 64);
        assert_eq!(parse_sndbuf_mb(Some("0")), MIN_SNDBUF_MB);
        assert_eq!(parse_sndbuf_mb(Some("1")), 1);
        assert_eq!(parse_sndbuf_mb(Some("128")), MAX_SNDBUF_MB);
        assert_eq!(parse_sndbuf_mb(Some("999")), MAX_SNDBUF_MB);
        assert_eq!(parse_sndbuf_mb(Some("nope")), DEFAULT_SNDBUF_MB);
    }

    #[cfg(unix)]
    #[test]
    fn loopback_ipv4_socket_options_succeed_or_fall_back() {
        use std::time::Duration;
        let s = UdpSocket::bind("127.0.0.1:0").unwrap();
        s.set_nonblocking(true).unwrap();
        set_buffers(&s, sndbuf_bytes()).unwrap();
        fix_txhash(&s).unwrap();
        let gso = enable_socket_gso(&s, STATE_SEG as u16);
        #[cfg(not(target_os = "linux"))]
        assert!(!gso);
        #[cfg(target_os = "linux")]
        let _ = gso;
        let peer = UdpSocket::bind("127.0.0.1:0").unwrap();
        peer.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        s.send_to(b"ok", peer.local_addr().unwrap()).unwrap();
        let mut b = [0u8; 8];
        let (n, _) = peer.recv_from(&mut b).unwrap();
        assert_eq!(&b[..n], b"ok");
    }

    #[cfg(target_os = "linux")]
    use crate::udp::tx::{send_batch, SendScratch};

    #[cfg(target_os = "linux")]
    fn free_port() -> u16 {
        UdpSocket::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
    }

    /// The txhash fix keeps the bound port, leaves the socket unconnected and
    /// still able to send/receive on loopback (a connect error is non-fatal).
    #[cfg(target_os = "linux")]
    #[test]
    fn fix_txhash_keeps_port_and_socket_usable() {
        use std::time::Duration;
        let port = free_port();
        let s = UdpSocket::bind(("127.0.0.1", port)).unwrap();
        s.set_nonblocking(true).unwrap();
        fix_txhash(&s).unwrap();
        assert_eq!(s.local_addr().unwrap().port(), port, "bound port preserved");
        assert!(s.peer_addr().is_err(), "must not stay connected");
        let peer = UdpSocket::bind("127.0.0.1:0").unwrap();
        peer.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        s.send_to(b"hi", peer.local_addr().unwrap()).unwrap();
        let mut b = [0u8; 8];
        let (n, from) = peer.recv_from(&mut b).unwrap();
        assert_eq!((&b[..n], from.port()), (b"hi".as_slice(), port));
    }

    /// Send `data` as `segs` GSO segments (`gso`: socket option already set,
    /// else the per-message cmsg) and return the datagrams the peer receives.
    #[cfg(target_os = "linux")]
    fn sent_segments(sock: &UdpSocket, gso: bool, data: &[u8], segs: usize) -> Vec<Vec<u8>> {
        use std::time::Duration;
        let recv = UdpSocket::bind("127.0.0.1:0").unwrap();
        recv.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let mut sc = SendScratch::default();
        let (dropped, bytes, _) = send_batch(sock, [(recv.local_addr().unwrap(), data, segs)], &mut sc, gso);
        assert_eq!((dropped, bytes), (0, data.len()));
        let mut out = Vec::new();
        let mut buf = vec![0u8; STATE_SEG];
        for _ in 0..segs {
            let (n, _) = recv.recv_from(&mut buf).unwrap();
            out.push(buf[..n].to_vec());
        }
        out
    }

    /// Socket-level `UDP_SEGMENT` cuts and bytes are identical to the cmsg
    /// path; an unsupported kernel just keeps the cmsg fallback.
    #[cfg(target_os = "linux")]
    #[test]
    fn socket_gso_segments_like_cmsg() {
        let data = vec![7u8; 2 * STATE_SEG + 10];
        let plain = UdpSocket::bind("127.0.0.1:0").unwrap();
        let opt = UdpSocket::bind("127.0.0.1:0").unwrap();
        if !enable_socket_gso(&opt, STATE_SEG as u16) {
            eprintln!("UDP_SEGMENT unsupported here; cmsg fallback stays");
            return;
        }
        let cmsg = sent_segments(&plain, false, &data, 3);
        let socket = sent_segments(&opt, true, &data, 3);
        assert_eq!(socket, cmsg, "socket-level GSO must match cmsg bytes and cuts");
        assert_eq!(socket.iter().map(Vec::len).collect::<Vec<_>>(), vec![STATE_SEG, STATE_SEG, 10]);
    }
}
