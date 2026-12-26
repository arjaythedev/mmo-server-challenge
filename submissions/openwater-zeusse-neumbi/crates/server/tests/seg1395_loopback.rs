#![cfg(all(feature = "bench", target_os = "linux"))]
use std::net::UdpSocket;
use std::os::fd::AsRawFd;
use tide::proto::STATE_RECORD;
use tide_server::net::NetStats;
use tide_server::udp::bench_support::{install_ports, new_session};
use tide_server::udp::{bench_send, flush_workers, send_tick, RelArena, StateOut, STATE_SEG};

#[test]
fn loopback_fifty_segments_split_into_two_messages() {
    install_ports(1).unwrap();
    let sink = UdpSocket::bind("127.0.0.1:0").unwrap();
    let rcvbuf: libc::c_int = 1 << 20;
    unsafe { libc::setsockopt(sink.as_raw_fd(), libc::SOL_SOCKET, libc::SO_RCVBUF, &rcvbuf as *const _ as *const _, std::mem::size_of::<libc::c_int>() as libc::socklen_t); }
    sink.set_nonblocking(true).unwrap();
    let s = new_session(7, sink.local_addr().unwrap(), 0);
    let mut arena = RelArena::default();
    let net = NetStats::default();
    // 49 full STATE segments + 103 records and S_TICK_END in segment 50 = 50 total.
    let rec = vec![[5u8; STATE_RECORD]; 49 * 105 + 103];
    let spans = [(0u32, rec.len() as u32)];
    let out = StateOut { spans: &spans, edge: &[], rec: &rec, bob_frames: &[], tick: 10, move_seq: 0, x: 0.0, y: 0.0, state: 0, layer: 0 };
    let before = bench_send();
    let bytes = send_tick(&s, &mut arena, &[], &[], &[], 10, &net, &out);
    assert!(bytes > 46 * STATE_SEG as u64, "fixture must exceed one 46-segment slice");
    flush_workers(&net);
    let after = bench_send();
    assert_eq!(after.messages - before.messages, 2, "50 segments split into 46 + 4: two messages");
    assert_eq!(after.segments - before.segments, 50, "all 50 segments staged");
    let mut buf = vec![0u8; STATE_SEG + 20];
    let (mut got, mut total) = (0u64, 0u64);
    while let Ok((n, _)) = sink.recv_from(&mut buf) {
        assert!(n > 0 && n <= STATE_SEG, "datagram {n} exceeds STATE_SEG");
        got += 1;
        total += n as u64;
    }
    assert_eq!(got, 50, "exactly 50 datagrams received (46 + 4)");
    assert_eq!(total, bytes, "reassembled datagram bytes equal the packed buffer");
    assert_eq!(net.tx_drops.load(std::sync::atomic::Ordering::Relaxed), 0);
}
