//! Gate 4.1 (Step 04) UDP malformed-frame disconnect audit:
//! a reliable DATA frame whose body fails `parse_client` must make
//! `IoThread::on_datagram` close the session, enqueue `NetEv::Close`
//! and send `K_BYE` — while a valid unknown extension opcode
//! (`0xA0..=0xFF`, `CMsg::Ext`) is accepted silently and a valid
//! core frame is delivered normally.

use super::session::{IoThread, Local, Session};
use crate::net::{IoHandle, NetEv, NetStats};
use mio::{Poll, Token, Waker};
use std::collections::hash_map::RandomState;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tide::proto::{C_MOVE, CMsg};
use tide::udp::{put_data_header, put_rel, set_nrel, K_BYE};

/// Build an `IoThread` with one established session (id 43, conn 7)
/// whose "client" is a real bound socket we can listen on for K_BYE.
fn thread_with_session() -> (IoThread, SocketAddr, std::net::UdpSocket, Arc<Session>) {
    // No CURRENT_TICK write: tests run in parallel and the rate-limit
    // test owns that global; these tests send <=2 datagrams/session.
    let recv_sock = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    recv_sock.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
    let addr = recv_sock.local_addr().unwrap();
    let std_sock = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    std_sock.set_nonblocking(true).unwrap();
    let poll = Poll::new().unwrap();
    let waker = Waker::new(poll.registry(), Token(usize::MAX)).unwrap();
    let mut th = IoThread::new(
        0,
        vec![mio::net::UdpSocket::from_std(std_sock)],
        Arc::new(IoHandle::new(waker)),
        Arc::new(NetStats::default()),
        RandomState::new(),
    );
    let s = Arc::new(Session {
        id: 43,
        addr,
        sock: 0,
        kill: AtomicBool::new(false),
        peer_ack: AtomicU32::new(1), recv_next: AtomicU32::new(1),
    });
    th.sessions.insert(
        (addr, 0),
        Local { s: s.clone(), conn: 7, nonce: 9, sock_local: 0, last_rx: Instant::now(), rl_tick: 0, rl_count: 0, bytes: 0, recv_next: 1, ooo: Default::default() },
    );
    (th, addr, recv_sock, s)
}

fn data_dgram(seq: u32, frame: &[u8]) -> Vec<u8> {
    let mut d = Vec::new();
    let at = put_data_header(&mut d, 43, 0, 0, 0, 0, 0);
    set_nrel(&mut d, at, 1);
    put_rel(&mut d, seq, frame);
    d
}

fn frame(op: u8, payload: &[u8]) -> Vec<u8> {
    let mut f = ((payload.len() + 1) as u16).to_le_bytes().to_vec();
    f.push(op);
    f.extend_from_slice(payload);
    f
}

#[test]
fn malformed_frame_closes_session_and_sends_kbye() {
    // Unknown core opcode 0x05 (< 0xA0): parse_client -> None.
    let (mut th, addr, recv_sock, sess) = thread_with_session();
    th.on_datagram(&data_dgram(1, &frame(0x05, &[1, 2, 3])), addr, 0);
    assert!(!th.sessions.contains_key(&(addr, 0)), "malformed frame must close the session");
    assert!(sess.kill.load(Ordering::Relaxed), "closed session must be killed");
    assert!(th.inbox.iter().any(|e| matches!(e, NetEv::Close { conn: 7 })), "Close must reach the game thread: {:?}", th.inbox.len());
    // K_BYE + session id actually left on the wire.
    let mut buf = [0u8; 16];
    let (n, _) = recv_sock.recv_from(&mut buf).expect("K_BYE must be sent to the client");
    assert_eq!(&buf[..n], &[K_BYE, 43, 0, 0, 0], "K_BYE carries the session id");
}

#[test]
fn short_move_frame_closes_session_and_sends_kbye() {
    // Valid opcode, short payload (8 of 12 bytes): malformed too.
    let (mut th, addr, recv_sock, _) = thread_with_session();
    th.on_datagram(&data_dgram(1, &frame(C_MOVE, &[0; 8])), addr, 0);
    assert!(!th.sessions.contains_key(&(addr, 0)), "short C_MOVE must close the session");
    let mut buf = [0u8; 16];
    let (n, _) = recv_sock.recv_from(&mut buf).expect("K_BYE must be sent");
    assert_eq!(buf[0], K_BYE);
    assert_eq!(n, 5);
}

#[test]
fn valid_extension_frame_is_accepted_without_disconnect() {
    let (mut th, addr, recv_sock, sess) = thread_with_session();
    // Unknown extension opcode 0xA0 (and 0xFF): silently counted, kept.
    th.on_datagram(&data_dgram(1, &frame(0xA0, &[9, 9, 9])), addr, 0);
    th.on_datagram(&data_dgram(2, &frame(0xFF, &[])), addr, 0);
    assert!(th.sessions.contains_key(&(addr, 0)), "extension frames must not disconnect");
    assert!(!sess.kill.load(Ordering::Relaxed));
    assert!(!th.inbox.iter().any(|e| matches!(e, NetEv::Close { .. })), "no Close event");
    assert!(th.inbox.is_empty(), "Ext pushes no game message");
    recv_sock.set_read_timeout(Some(Duration::from_millis(200))).unwrap();
    let mut buf = [0u8; 16];
    assert!(recv_sock.recv_from(&mut buf).is_err(), "no K_BYE for extension traffic");
}

#[test]
fn valid_move_frame_is_delivered() {
    let (mut th, addr, _, _) = thread_with_session();
    let mut p = 3u32.to_le_bytes().to_vec();
    p.extend_from_slice(&1.0f32.to_le_bytes());
    p.extend_from_slice(&(-2.0f32).to_le_bytes());
    th.on_datagram(&data_dgram(1, &frame(C_MOVE, &p)), addr, 0);
    assert!(th.sessions.contains_key(&(addr, 0)));
    assert!(
        th.inbox.iter().any(|e| matches!(e, NetEv::Msg { conn: 7, msg: CMsg::Move { seq: 3, .. } })),
        "valid C_MOVE must be delivered, inbox={:?}", th.inbox.len()
    );
}
