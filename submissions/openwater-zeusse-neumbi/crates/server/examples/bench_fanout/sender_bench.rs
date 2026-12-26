//! Real sender-thread wiring for `bench_fanout --tx-mode sender` (E2.4b).
//!
//! In `send-null` this binds a loopback discard sink (never read) plus one
//! sender socket per bench port, so the E2.4a sender threads exercise the real
//! kernel send path (`sendmmsg`/GSO) while the inline side sends on the fan-out
//! workers. In `pack` no port socket is attached: senders pop and recycle
//! blocks without a kernel send, exactly like inline `pack` (no send), which
//! keeps the M0-comparable A/B workload identical.
//!
//! Sender busy time is read from the sender counters and exposed as the
//! documented `send_worker_ms` metric (summed sender-thread ms per tick), since
//! send work no longer runs on the fan-out workers.

use std::net::{SocketAddr, UdpSocket};
use std::sync::Arc;

use tide_server::net::NetStats;
use tide_server::udp::{drain_or_wake, sender_busy_ns, start_senders_on, stop_senders};

pub struct SenderBench {
    /// Kept alive for the run; never read.
    _sink: Option<UdpSocket>,
    /// Per-port sender sockets (`try_clone`d by the sender threads).
    _ports: Vec<UdpSocket>,
    dest: SocketAddr,
    last_busy_ns: u64,
}

#[cfg(unix)]
fn set_buf(sock: &UdpSocket, opt: libc::c_int, bytes: libc::c_int) {
    use std::os::fd::AsRawFd;
    unsafe {
        libc::setsockopt(
            sock.as_raw_fd(),
            libc::SOL_SOCKET,
            opt,
            &bytes as *const _ as *const _,
            std::mem::size_of::<libc::c_int>() as libc::socklen_t,
        );
    }
}

#[cfg(not(unix))]
fn set_buf(_sock: &UdpSocket, _opt: i32, _bytes: i32) {}

impl SenderBench {
    /// Start the sender pool. `send`: attach real sockets (only `send-null`);
    /// otherwise every port drains and recycles without sending.
    pub fn start(send: bool, nports: usize, stats: Arc<NetStats>) -> Self {
        let (sink, ports, dest) = if send {
            let sink = UdpSocket::bind("127.0.0.1:0").expect("sender sink socket");
            set_buf(&sink, libc::SO_RCVBUF, 8 << 20);
            let ports: Vec<UdpSocket> = (0..nports)
                .map(|_| {
                    let s = UdpSocket::bind("127.0.0.1:0").expect("sender port socket");
                    set_buf(&s, libc::SO_SNDBUF, 32 << 20);
                    s
                })
                .collect();
            let dest = sink.local_addr().expect("sink addr");
            (Some(sink), ports, dest)
        } else {
            (None, Vec::new(), "127.0.0.1:9".parse().unwrap())
        };
        start_senders_on(nports, &ports, 0, stats);
        SenderBench { _sink: sink, _ports: ports, dest, last_busy_ns: sender_busy_ns() }
    }

    /// Destination for enqueued blocks (loopback sink or the discard port).
    pub fn dest(&self) -> SocketAddr {
        self.dest
    }

    /// Tick-end handoff: wake the sender threads.
    pub fn wake(&self, stats: &NetStats) {
        drain_or_wake(stats);
    }

    /// Sender-thread busy ms accumulated since the previous call.
    pub fn busy_delta(&mut self) -> f64 {
        let now = sender_busy_ns();
        let d = now.saturating_sub(self.last_busy_ns);
        self.last_busy_ns = now;
        d as f64 / 1e6
    }

    /// Stop (wake, final drain, join) and return the remaining busy ms.
    pub fn finish(&mut self) -> f64 {
        stop_senders();
        self.busy_delta()
    }
}
