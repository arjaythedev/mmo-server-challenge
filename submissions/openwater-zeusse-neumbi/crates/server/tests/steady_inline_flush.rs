//! Real-socket steady-inline fanout (#215 round 1): own binary so
//! `install_ports` (process-global OnceLock) cannot leak into lib tests
//! that expect an empty socket table. Verifies the `steady_inline=true`
//! path in `World::fanout` (via bench-gated `bench_fanout`) sends every
//! datagram with no `flush_workers` barrier call.
#![cfg(all(feature = "bench", target_os = "linux"))]
use std::net::UdpSocket;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;
use tide::map::TerrainMap;
use tide_server::game::World;
use tide_server::net::{NetStats, Peer};
use tide_server::udp::bench_support::{install_ports, new_session};
use tide_server::udp::socket_count;
#[test]
fn steady_inline_fanout_flushes_real_sockets_without_barrier() {
    install_ports(2).unwrap();
    assert_eq!(socket_count(), 2, "steady_inline requires installed sockets");
    let recv: Vec<UdpSocket> = (0..2).map(|_| { let s = UdpSocket::bind("127.0.0.1:0").unwrap(); s.set_read_timeout(Some(Duration::from_millis(250))).unwrap(); s }).collect();
    let mut w = World::new_seeded(42, TerrainMap::open());
    w.udp = true;
    for i in 0..4u32 {
        let sock = (i % 2) as usize;
        let s = new_session(i + 1, recv[sock].local_addr().unwrap(), sock);
        w.add_player(1000 + i, Peer::Udp(Arc::new(s)), &format!("p{i}"));
        w.xs[i as usize] = 5000.0 + (i % 2) as f32 * 30.0;
        w.ys[i as usize] = 5000.0 + (i / 2) as f32 * 30.0;
    }
    for _ in 0..3 { w.encode_and_grid(); w.end_tick(); }
    w.encode_and_grid();
    w.views[1].urgent_use = true;
    let stats = NetStats::default();
    assert!(w.bench_fanout(&stats) > 0, "fanout delivered bytes");
    assert!(stats.bytes_out.load(Ordering::Relaxed) > 0, "real socket flush accounted bytes (no flush_workers call made)");
    assert!(w.views.iter().all(|v| !v.urgent_use), "urgent_use cleared by steady-inline fanout");
    let mut buf = [0u8; 8192];
    for (sock, r) in recv.iter().enumerate() {
        let mut got = 0usize;
        while r.recv_from(&mut buf).is_ok() { got += 1; }
        assert!(got > 0, "receiver on socket {sock} got datagrams without flush_workers");
    }
}
