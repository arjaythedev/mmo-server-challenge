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
//! batch. Reliable messages are kept until the client acks them and
//! resent every `RESEND_TICKS` until then.
//!
//! Step 02 (Issue #4 PR1) split the former 751-line `udp.rs` and
//! removed the `--senders` async pool + global `RETURNED` mutex
//! (Phase 2.1): TX is always inline on the fan-out workers. Phase 2.5
//! (PR3) collapsed the 16 RX threads to 2, replaced SipHash with a
//! zero-dep FxHasher session map, and made rate-limit windows lazy
//! via `CURRENT_TICK` (no per-tick flush scan or wake storm).

#[cfg(test)]
mod gate41_tests;
mod pack;
mod rx;
mod session;
mod tx;

pub(crate) use session::CURRENT_TICK;
pub use pack::{chunk_broadcast, Packer, StateOut};
pub use session::{start, Session, SessState};
pub use tx::{flush_workers, send_tick};
