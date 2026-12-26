//! Bench-only bridges for the full-send mode (Bench v2 B4, #83).
//!
//! Installs loopback UDP port sockets into the production [`SOCKETS`] table
//! without spawning the production RX threads, builds synthetic production
//! `Session`s for benchmark viewers, and exposes socket-buffer/queue helpers.
//! Compiled only with `--features bench`; production never calls this and the
//! default build is unaffected.

use super::{rel_arena::RelArena, session::{Session, SOCKETS}, sockopt};
use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicU32};

/// Default production socket-buffer request (32 MiB), exposed for bench
/// callers; derived from `sockopt` so it cannot drift.
pub const SOCK_BUF: usize = super::sockopt::DEFAULT_SNDBUF_MB << 20;

/// Production reliable resend window, exposed for bench fixtures (kept in
/// sync by construction).
pub const RESEND_TICKS: u32 = super::session::RESEND_TICKS;

/// Apply the production socket options (buffers + Linux don't-fragment) at
/// `bytes`: the same helper `udp::start` uses, so bench and production cannot
/// drift.
pub fn set_bufs(s: &UdpSocket, bytes: usize) -> std::io::Result<()> {
    sockopt::set_buffers(s, bytes)
}

/// Actual `(SO_SNDBUF, SO_RCVBUF)` via `getsockopt` (Linux reports 2× the
/// value requested on set, and the local sysctl may clamp lower). A failed
/// `getsockopt` is returned as an error, never silently reported as `(0, 0)`.
pub fn sock_bufs(s: &UdpSocket) -> std::io::Result<(usize, usize)> {
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        let get = |opt: libc::c_int| -> std::io::Result<usize> {
            let (mut v, mut len) = (0 as libc::c_int, std::mem::size_of::<libc::c_int>() as libc::socklen_t);
            let r = unsafe { libc::getsockopt(s.as_raw_fd(), libc::SOL_SOCKET, opt, &mut v as *mut _ as *mut _, &mut len) };
            if r == 0 { Ok(v.max(0) as usize) } else { Err(std::io::Error::last_os_error()) }
        };
        Ok((get(libc::SO_SNDBUF)?, get(libc::SO_RCVBUF)?))
    }
    #[cfg(not(unix))]
    {
        let _ = s;
        Err(std::io::Error::from(std::io::ErrorKind::Unsupported))
    }
}

/// Bind `n` nonblocking loopback UDP port sockets with the production socket
/// options and install them as the process `SOCKETS` table (exactly once).
/// Returns each socket's actual `(SO_SNDBUF, SO_RCVBUF)`.
pub fn install_ports(n: usize) -> std::io::Result<Vec<(usize, usize)>> {
    let (mut socks, mut gso) = (Vec::with_capacity(n), Vec::with_capacity(n));
    for _ in 0..n {
        let s = UdpSocket::bind("127.0.0.1:0")?;
        s.set_nonblocking(true)?;
        sockopt::set_buffers(&s, sockopt::sndbuf_bytes())?;
        gso.push(sockopt::socket_gso_enabled() && sockopt::enable_socket_gso(&s, super::STATE_SEG as u16));
        socks.push(s);
    }
    let bufs = socks.iter().map(sock_bufs).collect::<std::io::Result<_>>()?;
    SOCKETS.set(socks).map_err(|_| std::io::Error::other("udp sockets already installed"))?;
    sockopt::set_socket_gso(gso);
    Ok(bufs)
}

/// Synthetic production-style UDP session for one benchmark viewer slot.
pub fn new_session(id: u32, addr: SocketAddr, sock: usize) -> Session {
    Session {
        id,
        addr,
        sock,
        kill: AtomicBool::new(false),
        peer_ack: AtomicU32::new(1), recv_next: AtomicU32::new(1),
    }
}

/// Synthetic ideal-client ACK via production [`RelArena::prune_acked`]; returns # acked.
pub fn ack_all(arena: &mut RelArena) -> usize {
    let before = arena.len(); arena.prune_acked(arena.next_seq()); before - arena.len()
}

/// Cumulative client ACK (B8): pop `seq < ack` via the production prune path.
pub fn ack_upto(arena: &mut RelArena, ack: u32) -> usize {
    let before = arena.len(); arena.prune_acked(ack); before - arena.len()
}

/// `(queued reliable messages, queued bytes)` for the fixture assertions.
pub fn out_len(arena: &RelArena) -> (usize, usize) { (arena.len(), arena.backlog()) }

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net::NetStats;

    /// The production ack path in `IoThread::on_datagram`: `seq < ack` is
    /// pruned via the published `peer_ack` in `send_tick`; in-order input
    /// advances `recv_next`.
    #[test]
    fn on_datagram_ack_prunes_recycles_and_advances() {
        use crate::net::IoHandle;
        use crate::udp::session::{IoThread, Local};
        use mio::net::UdpSocket as MioUdp;
        use mio::{Poll, Token, Waker};
        use std::collections::hash_map::RandomState;
        use std::sync::{atomic::Ordering, Arc};
        use std::time::Instant;
        use tide::udp::{put_data_header, put_rel, set_nrel};

        let std_sock = UdpSocket::bind("127.0.0.1:0").unwrap();
        std_sock.set_nonblocking(true).unwrap();
        let poll = Poll::new().unwrap();
        let waker = Waker::new(poll.registry(), Token(usize::MAX)).unwrap();
        let mut th = IoThread::new(0, vec![MioUdp::from_std(std_sock)], Arc::new(IoHandle::new(waker)), Arc::new(NetStats::default()), RandomState::new());
        let addr = "127.0.0.1:54321".parse().unwrap();
        let s = Arc::new(new_session(43, addr, 0));
        th.sessions.insert((addr, 0), Local { s: s.clone(), conn: 7, nonce: 9, sock_local: 0, last_rx: Instant::now(), rl_tick: 0, rl_count: 0, bytes: 0, recv_next: 1, ooo: Default::default() });
        let mut arena = RelArena::default(); arena.enqueue(&[1, 0, 0xA0]);
        let mut d = Vec::new();
        let at = put_data_header(&mut d, 43, 2, 0, 0, 0, 0);
        set_nrel(&mut d, at, 1);
        put_rel(&mut d, 1, &[1, 0, 0xA0]);
        th.on_datagram(&d, addr, 0);
        assert_eq!(s.peer_ack.load(Ordering::Relaxed), 2, "wire ack published to peer_ack");
        arena.prune_acked(s.peer_ack.load(Ordering::Acquire)); assert_eq!(out_len(&arena), (0, 0), "seq < ack pruned");
        assert_eq!(s.recv_next.load(Ordering::Relaxed), 2, "in-order rel advanced recv_next");
    }
}
