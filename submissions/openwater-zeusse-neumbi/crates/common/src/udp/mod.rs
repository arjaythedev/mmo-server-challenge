//! UDP transport: wire format plus the client side of a connection.
//!
//! The game protocol (frames of `u16 len, u8 op, payload`) is unchanged. UDP
//! only changes how frames travel:
//!
//! - **Reliable lane:** everything except STATE and TICK_END. Frames are
//!   grouped into numbered messages that are resent until acked, and
//!   delivered in order.
//! - **Unreliable lane:** STATE and TICK_END. Sent once; a lost one is simply
//!   replaced by the next tick.
//!
//! [`ClientConn`] turns datagrams back into the ordered frame stream a TCP
//! client would have read, so clients can keep their frame handling. Within a
//! tick the order becomes: reliable frames (events, FEED/WORLD, INFO, LEAVE,
//! CHAT), then STATE, then TICK_END.
//!
//! Datagrams (little-endian), first byte is the kind:
//!
//! | kind | name | body |
//! |---|---|---|
//! | 1 | HELLO | `u64 nonce`, zero-padded to at least [`HELLO_MIN`] bytes |
//! | 2 | CHALLENGE | `u64 nonce, u64 cookie` |
//! | 3 | CONNECT | `u64 nonce, u64 cookie` |
//! | 4 | ACCEPT | `u64 nonce, u32 session` |
//! | 5 | DATA | `u32 session, u32 ack, u32 tick, u32 rel_next, u8 seg, u8 nseg, u16 nrel`, then nrel × `u32 seq, u16 len, bytes`, then unreliable frames to the end |
//! | 6 | BYE | `u32 session` |
//!
//! `ack` is the next reliable sequence number the sender expects from its
//! peer (everything below it arrived). `rel_next` is the sender's own next
//! sequence number: every message below it has been sent at least once, so a
//! receiver that hasn't got them all knows it's behind even if the datagram
//! that carried them was lost. Sequence numbers start at 1. Clients send
//! `tick` 0. A server's datagrams for one tick are numbered `seg` 0..`nseg`;
//! the network may reorder them, so a client holds a tick's snapshot until
//! all of its datagrams are in (or a newer tick shows up) and then releases
//! them in order. A DATA datagram may end in zero padding (a frame length of 0
//! ends it), so a sender can hand the kernel equal-size segments (UDP GSO).
//! No datagram may exceed [`DGRAM_MAX`] bytes. The server answers HELLO with fewer bytes than HELLO, and
//! only creates state for a CONNECT carrying a valid cookie, so a spoofed
//! source address can't make it amplify traffic or allocate sessions.
mod client;
mod codec;

pub use client::ClientConn;
pub use codec::{
    is_unreliable_op, parse_data, put_data_header, put_rel, set_nrel, split_frames, Data, CLIENT_ACK_EVERY,
    CLIENT_KEEPALIVE, CLIENT_RESEND, DATA_HDR, DGRAM_MAX, HELLO_MIN, K_ACCEPT, K_BYE, K_CHALLENGE, K_CONNECT,
    K_DATA, K_HELLO, NSEG_AT, REL_HDR, REL_MAX,
};
