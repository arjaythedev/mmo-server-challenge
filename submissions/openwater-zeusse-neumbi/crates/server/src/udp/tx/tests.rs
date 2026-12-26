use super::*;
use std::net::Ipv4Addr;
fn v4(ip: [u8; 4], port: u16) -> SocketAddr { SocketAddr::from((Ipv4Addr::from(ip), port)) }
fn v6(port: u16) -> SocketAddr { SocketAddr::from((std::net::Ipv6Addr::LOCALHOST, port)) }
#[test]
fn max_segs_times_state_seg_fits_gso_limit() {
    assert_eq!((MAX_SEGS, STATE_SEG, MAX_SEGS * STATE_SEG), (46, 1395, 64_170));
    assert!(MAX_SEGS * STATE_SEG <= 65_507);
}
#[test]
fn send_scratch_stages_ipv4_only_without_v6() {
    let sock = UdpSocket::bind("127.0.0.1:0").unwrap();
    let sink = UdpSocket::bind("127.0.0.1:0").unwrap();
    let mut sc = SendScratch::default();
    let a = sink.local_addr().unwrap();
    let b = v4([127, 0, 0, 2], 7102);
    let data = [1u8; 4];
    let _ = send_batch(&sock, [(a, &data[..], 1), (b, &data[..], 1)], &mut sc, false);
    assert!(sc.addrs_v6.is_empty(), "IPv4-only batch keeps addrs_v6 empty");
    assert_eq!(sc.addr_idx, vec![(false, 0), (false, 1)]);
    assert_eq!(sc.addrs_v4.len(), 2);
    let s4 = &sc.addrs_v4[0];
    assert_eq!(s4.sin_family, libc::AF_INET as libc::sa_family_t);
    assert_eq!(u16::from_be(s4.sin_port), a.port());
    assert_eq!(s4.sin_addr.s_addr, u32::from_ne_bytes([127, 0, 0, 1]));
    assert_eq!(s4.sin_zero, [0; 8]);
    let h = &sc.msgs[0].msg_hdr;
    assert_eq!(h.msg_namelen as usize, std::mem::size_of::<libc::sockaddr_in>());
    assert_eq!(h.msg_name as *const _ as *const libc::sockaddr_in, &sc.addrs_v4[0] as *const _);
}
#[test]
fn send_scratch_stages_ipv6_only() {
    let sock = UdpSocket::bind("127.0.0.1:0").unwrap();
    let mut sc = SendScratch::default();
    let data = [2u8; 4];
    let _ = send_batch(&sock, [(v6(7101), &data[..], 1)], &mut sc, false);
    assert!(sc.addrs_v4.is_empty());
    assert_eq!(sc.addr_idx, vec![(true, 0)]);
    assert_eq!(sc.addrs_v6.len(), 1);
    let s6 = &sc.addrs_v6[0];
    assert_eq!(s6.sin6_family, libc::AF_INET6 as libc::sa_family_t);
    assert_eq!(u16::from_be(s6.sin6_port), 7101);
    assert_eq!(s6.sin6_addr.s6_addr, std::net::Ipv6Addr::LOCALHOST.octets());
    let h = &sc.msgs[0].msg_hdr;
    assert_eq!(h.msg_namelen as usize, std::mem::size_of::<libc::sockaddr_in6>());
    assert_eq!(h.msg_name as *const _ as *const libc::sockaddr_in6, &sc.addrs_v6[0] as *const _);
}
#[test]
fn send_scratch_stages_mixed_v4_and_v6_second_pass_headers() {
    let sock = UdpSocket::bind("127.0.0.1:0").unwrap();
    let mut sc = SendScratch::default();
    let data = [3u8; 4];
    let batch = [
        (v4([127, 0, 0, 1], 7100), &data[..], 1),
        (v6(7101), &data[..], 1),
        (v4([127, 0, 0, 2], 7102), &data[..], 1),
    ];
    let _ = send_batch(&sock, batch, &mut sc, false);
    assert_eq!(sc.addr_idx, vec![(false, 0), (true, 0), (false, 1)]);
    assert_eq!((sc.addrs_v4.len(), sc.addrs_v6.len()), (2, 1));
    let (h0, h1, h2) = (&sc.msgs[0].msg_hdr, &sc.msgs[1].msg_hdr, &sc.msgs[2].msg_hdr);
    assert_eq!(h0.msg_namelen as usize, std::mem::size_of::<libc::sockaddr_in>());
    assert_eq!(h1.msg_namelen as usize, std::mem::size_of::<libc::sockaddr_in6>());
    assert_eq!(h2.msg_namelen as usize, std::mem::size_of::<libc::sockaddr_in>());
    assert_eq!(h0.msg_name as *const _ as *const libc::sockaddr_in, &sc.addrs_v4[0] as *const _);
    assert_eq!(h1.msg_name as *const _ as *const libc::sockaddr_in6, &sc.addrs_v6[0] as *const _);
    assert_eq!(h2.msg_name as *const _ as *const libc::sockaddr_in, &sc.addrs_v4[1] as *const _);
    let p4 = unsafe { &*(h2.msg_name as *const libc::sockaddr_in) };
    assert_eq!(u16::from_be(p4.sin_port), 7102);
    let p6 = unsafe { &*(h1.msg_name as *const libc::sockaddr_in6) };
    assert_eq!(u16::from_be(p6.sin6_port), 7101);
}
#[test]
fn send_loop_bounds_polls_and_handles_errors() {
    let mut msgs: [libc::mmsghdr; 6] = unsafe { std::mem::zeroed() };
    for (m, len) in msgs.iter_mut().zip([10u32, 20, 30, 40, 50, 60]) { m.msg_len = len; }
    let mut script = [Err(libc::EINTR), Err(libc::EAGAIN), Ok(1), Err(libc::ENOBUFS), Ok(1), Err(libc::EAGAIN), Ok(1), Err(libc::EAGAIN), Ok(1), Err(libc::EAGAIN)].into_iter();
    let mut polls = 0;
    assert_eq!(send_loop(&mut msgs, &[2, 3, 1, 4, 2, 5], |_| script.next().unwrap(), || polls += 1), (7, 100, 10));
    assert_eq!(polls, 4, "EINTR is free, partial progress never resets the 4-poll budget");
    let mut msgs2: [libc::mmsghdr; 3] = unsafe { std::mem::zeroed() };
    for (m, len) in msgs2.iter_mut().zip([10u32, 20, 30]) { m.msg_len = len; }
    let mut script2 = [Err(libc::EMSGSIZE), Ok(1), Ok(0)].into_iter();
    assert_eq!(send_loop(&mut msgs2, &[2, 3, 4], |_| script2.next().unwrap(), || panic!("no poll")), (6, 20, 3));
}
