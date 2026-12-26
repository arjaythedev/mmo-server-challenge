//! Bench-feature loopback fixture in its own test process: `install_ports`
//! fills the process-global `SOCKETS` `OnceLock`, so it must never share a
//! binary with tests that expect it empty (e.g. the fanout UDP parity test).
#![cfg(feature = "bench")]

use std::net::UdpSocket;
use std::sync::atomic::Ordering;
use tide::proto::STATE_RECORD;
use tide_server::net::NetStats;
use tide_server::udp::bench_support::{
    ack_all, install_ports, new_session, out_len, set_bufs, sock_bufs, RESEND_TICKS, SOCK_BUF,
};
use tide_server::udp::{bench_send, flush_workers, send_tick, RelArena, StateOut};

/// Deterministic session/reliable/ack fixture: real `send_tick` arena,
/// RESEND window and ack path, no false slow-kick, then a real loopback
/// `flush_workers` send.
#[test]
fn send_tick_lock_resend_ack_branch() {
    let port_bufs = install_ports(1).unwrap();
    let sink = UdpSocket::bind("127.0.0.1:0").unwrap();
    set_bufs(&sink, SOCK_BUF).unwrap();
    let sink_bufs = sock_bufs(&sink).unwrap();
    sink.set_nonblocking(true).unwrap();
    eprintln!("port socket (SNDBUF, RCVBUF) {port_bufs:?}; sink {sink_bufs:?}");
    let s = new_session(7, sink.local_addr().unwrap(), 0);
    let mut arena = RelArena::default();
    let net = NetStats::default();
    let rec = vec![[0u8; STATE_RECORD]; 8];
    let spans = [(0u32, 4u32)];
    let out = StateOut { spans: &spans, edge: &[], rec: &rec, bob_frames: &[], tick: 10, move_seq: 0, x: 0.0, y: 0.0, state: 0, layer: 0 };
    let rel = [1u8, 0, 0xA0]; // one reliable Ext frame
    let segs0 = bench_send().segments;
    let t0 = 10;
    let n1 = send_tick(&s, &mut arena, &[], &[], &rel, t0, &net, &out);
    assert_eq!(out_len(&arena).0, 1, "reliable frame queued in the arena");
    let n_suppress = send_tick(&s, &mut arena, &[], &[], &[], t0 + RESEND_TICKS - 1, &net, &out);
    assert!(n_suppress < n1, "within RESEND_TICKS the frame is not repacked: {n_suppress} < {n1}");
    let n_resend = send_tick(&s, &mut arena, &[], &[], &[], t0 + RESEND_TICKS, &net, &out);
    assert_eq!(n_resend, n1, "at RESEND_TICKS the unacked frame is resent");
    assert_eq!(ack_all(&mut arena), 1, "ideal ack prunes seq < next_seq");
    assert_eq!(out_len(&arena), (0, 0));
    let n_acked = send_tick(&s, &mut arena, &[], &[], &[], t0 + RESEND_TICKS + 1, &net, &out);
    assert_eq!(n_acked, n_suppress, "acked frame is not packed again");
    let n_reuse = send_tick(&s, &mut arena, &[], &[], &rel, t0 + RESEND_TICKS + 2, &net, &out);
    assert_eq!(n_reuse, n1, "new reliable frame packs from the arena");
    assert_eq!(out_len(&arena), (1, 3), "new frame queued after reuse");
    assert!(!s.kill.load(Ordering::Relaxed), "no false slow-kick/deadlock");
    flush_workers(&net);
    let mut got = 0u64;
    let mut buf = [0u8; 2048];
    while sink.recv_from(&mut buf).is_ok() {
        got += 1;
    }
    let ticks = [n1, n_suppress, n_resend, n_acked, n_reuse];
    let expected = ticks.iter().filter(|&&n| n > 0).count() as u64;
    assert_eq!(bench_send().segments - segs0, expected, "one staged segment per tick");
    assert_eq!(got, expected, "exact loopback datagram count");
    assert_eq!(net.tx_drops.load(Ordering::Relaxed), 0);
}
