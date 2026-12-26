//! UDP transport (see `tide::udp` for the wire format).
//!
//! Two `epoll` RX threads own the receive side (`rx`, Phase 2.5: up
//! to 8 sockets each at the default 16 ports, `min(ports, 2)` in
//! general): handshakes, acks, client messages, timeouts (`session`).
//! A client always talks to one port, so its session lives on one
//! thread and replies leave from the same port. Sending is inline in
//! the fan-out (`tx`): the worker that built a client's update packs
//! it (`pack`) into datagrams — reliable messages first, then the
//! STATE snapshot — and sends with `sendmmsg`/GSO from a thread-local
//! batch. `--tx-mode sender` (E2.3, default off) instead packs into
//! bounded per-port `TxBlock`s and enqueues (`txmode`); E2.4a sender
//! threads (`sender`) own the port sockets and drain them (the bench runs
//! the real sender threads via `sender_bench`). Reliable
//! messages are kept until the client acks them and resent every
//! `RESEND_TICKS` until then.
//!
//! Step 02 (Issue #4 PR1) split the former 751-line `udp.rs` and
//! removed the `--senders` async pool + global `RETURNED` mutex
//! (Phase 2.1): TX is always inline on the fan-out workers. Phase 2.5
//! (PR3) collapsed the 16 RX threads to 2, replaced SipHash with a
//! zero-dep FxHasher session map, and made rate-limit windows lazy
//! via `CURRENT_TICK` (no per-tick flush scan or wake storm).

#[cfg(test)]
mod gate41_tests;
#[cfg(feature = "bench")]
pub mod bench_support;
mod pack;
mod rel_arena;
mod rx;
mod session;
mod sockopt;
mod tx;
// Zero-copy multi-iovec STATE TX straight from `grid.rec` (#149).
#[cfg(target_os = "linux")]
mod tx_iovec;
// E2.2 (#35): bounded per-port TxBlock queue/pool, default unused.
#[allow(dead_code)]
mod txqueue;
// E2.3 (#36): sender-mode enqueue plumbing over `txqueue`, default inline.
mod txmode;

pub(crate) use session::CURRENT_TICK;
pub use pack::{chunk_broadcast, Packer, StateOut, STATE_SEG};
pub use rel_arena::RelArena;
pub use session::{start, Session};
pub use tx::sender::{drain_or_wake, sender_busy_ns, producer_wakeups, start_senders, start_senders_on, stop_senders};
pub use tx::{flush_workers, send_tick};
#[cfg(feature = "bench")]
pub use sockopt::bench_enable_socket_gso;
#[cfg(feature = "bench")]
pub use tx::{bench_send, send_packed_batch, BenchSend};
#[cfg(test)]
pub(crate) use tx::take_queued;
pub use txmode::{drain_local, enqueue, init_tx_queues, parse_tx_mode_arg, set_tx_mode, tx_mode, txq_snapshot, TxMode, TxqSnapshot};

/// Installed UDP port-socket count (0 before `start` / in unit fixtures).
pub fn socket_count() -> usize {
    session::sockets().len()
}

/// Flush one socket's queued datagrams on the calling (fan-out) worker:
/// the steady-chunk scheduler calls this right after a socket's chunk so
/// its clients are served early instead of at the tick-end barrier. Safe
/// no-op when no socket is installed (unit fixtures keep datagrams queued
/// for inspection; `World::fanout`'s `flush_workers` tail still accounts
/// them) or when `sock` is out of range.
pub fn flush_socket(sock: usize, stats: &crate::net::NetStats) {
    let socks = session::sockets();
    if socks.is_empty() || sock >= socks.len() {
        return;
    }
    tx::TX.with(|tx| tx.borrow_mut().flush_one(sock, stats));
}
