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

use std::collections::{BTreeMap, VecDeque};
use std::time::{Duration, Instant};

pub const K_HELLO: u8 = 1;
pub const K_CHALLENGE: u8 = 2;
pub const K_CONNECT: u8 = 3;
pub const K_ACCEPT: u8 = 4;
pub const K_DATA: u8 = 5;
pub const K_BYE: u8 = 6;

/// Largest datagram either side sends: fits a 1500-byte MTU path with room
/// for IP/UDP headers and tunnels.
pub const DGRAM_MAX: usize = 1400;
/// Largest reliable message body (whole frames only).
pub const REL_MAX: usize = 1300;
pub const DATA_HDR: usize = 1 + 4 + 4 + 4 + 4 + 1 + 1 + 2;
/// Offset of the `nseg` byte in a DATA header.
pub const NSEG_AT: usize = 18;
pub const REL_HDR: usize = 4 + 2;
pub const HELLO_MIN: usize = 32;

/// Client resends an unacked reliable message after this long.
pub const CLIENT_RESEND: Duration = Duration::from_millis(250);
/// Client acks at most this often when it has nothing else to send.
pub const CLIENT_ACK_EVERY: Duration = Duration::from_millis(100);
/// Clients send something at least this often, so the server knows they're
/// alive (a player standing still may have nothing else to send).
pub const CLIENT_KEEPALIVE: Duration = Duration::from_secs(1);
const HANDSHAKE_RETRY: Duration = Duration::from_millis(250);

pub fn put_data_header(out: &mut Vec<u8>, session: u32, ack: u32, tick: u32, rel_next: u32, seg: u8, nseg: u8) -> usize {
    out.push(K_DATA);
    out.extend_from_slice(&session.to_le_bytes());
    out.extend_from_slice(&ack.to_le_bytes());
    out.extend_from_slice(&tick.to_le_bytes());
    out.extend_from_slice(&rel_next.to_le_bytes());
    out.push(seg);
    out.push(nseg);
    let at = out.len();
    out.extend_from_slice(&0u16.to_le_bytes());
    at
}

pub fn set_nrel(out: &mut [u8], at: usize, n: u16) {
    out[at..at + 2].copy_from_slice(&n.to_le_bytes());
}

pub fn put_rel(out: &mut Vec<u8>, seq: u32, body: &[u8]) {
    out.extend_from_slice(&seq.to_le_bytes());
    out.extend_from_slice(&(body.len() as u16).to_le_bytes());
    out.extend_from_slice(body);
}

/// A parsed DATA datagram.
pub struct Data<'a> {
    pub session: u32,
    pub ack: u32,
    pub tick: u32,
    pub rel_next: u32,
    pub seg: u8,
    pub nseg: u8,
    pub rel: Vec<(u32, &'a [u8])>,
    pub unrel: &'a [u8],
}

pub fn parse_data(d: &[u8]) -> Option<Data<'_>> {
    if d.len() < DATA_HDR || d[0] != K_DATA {
        return None;
    }
    let u32at = |i: usize| u32::from_le_bytes(d[i..i + 4].try_into().unwrap());
    let (session, ack, tick, rel_next) = (u32at(1), u32at(5), u32at(9), u32at(13));
    let (seg, nseg) = (d[17], d[18]);
    let nrel = u16::from_le_bytes([d[19], d[20]]) as usize;
    let mut p = DATA_HDR;
    // nrel is the sender's claim: a 21-byte datagram saying 65,535 must not reserve 1.5 MB
    let mut rel = Vec::with_capacity(nrel.min((d.len() - DATA_HDR) / REL_HDR));
    for _ in 0..nrel {
        if d.len() < p + REL_HDR {
            return None;
        }
        let seq = u32at(p);
        let len = u16::from_le_bytes([d[p + 4], d[p + 5]]) as usize;
        p += REL_HDR;
        if d.len() < p + len {
            return None;
        }
        rel.push((seq, &d[p..p + len]));
        p += len;
    }
    // unreliable frames run until the end or until zero padding
    let mut e = p;
    while e + 2 <= d.len() {
        let len = u16::from_le_bytes([d[e], d[e + 1]]) as usize;
        if len == 0 || e + 2 + len > d.len() {
            break;
        }
        e += 2 + len;
    }
    Some(Data { session, ack, tick, rel_next, seg, nseg, rel, unrel: &d[p..e] })
}

/// Split a run of whole frames into chunks of at most `REL_MAX` bytes, cut at
/// frame boundaries. A single frame larger than that gets a chunk of its own.
pub fn split_frames(buf: &[u8], mut f: impl FnMut(&[u8])) {
    let mut start = 0;
    let mut p = 0;
    while p + 2 <= buf.len() {
        let len = 2 + u16::from_le_bytes([buf[p], buf[p + 1]]) as usize;
        if p + len > buf.len() {
            break;
        }
        if p + len - start > REL_MAX && p > start {
            f(&buf[start..p]);
            start = p;
        }
        p += len;
    }
    if p > start {
        f(&buf[start..p]);
    }
}

/// Is this whole-frame run made only of frames for the unreliable lane?
pub fn is_unreliable_op(op: u8) -> bool {
    op == crate::proto::S_STATE || op == crate::proto::S_TICK_END
}

enum Phase {
    Hello { nonce: u64, last: Option<Instant> },
    Connect { nonce: u64, cookie: u64, last: Option<Instant> },
    Open { session: u32 },
    Closed,
}

/// A tick's snapshot while its datagrams arrive.
struct TickParts {
    tick: u32,
    parts: Vec<Option<Vec<u8>>>,
    have: usize,
}

struct Pending {
    seq: u32,
    body: Vec<u8>,
    sent: Option<Instant>,
}

/// The client side of one UDP connection. Feed it every datagram that
/// arrives and call [`ClientConn::poll`] regularly (every few ms) to get
/// datagrams to send. Received frames come out as an ordered byte stream.
pub struct ClientConn {
    phase: Phase,
    out: VecDeque<Pending>,
    next_seq: u32,
    recv_next: u32,
    ooo: BTreeMap<u32, Vec<u8>>,
    need_ack: bool,
    last_ack: Option<Instant>,
    unrel_tick: u32,
    parts: Option<TickParts>,
    /// ticks released before all their datagrams arrived
    pub partial_ticks: u64,
    /// snapshots dropped because a newer tick had already arrived
    pub dropped_stale: u64,
    /// snapshots dropped while a reliable message was missing
    pub dropped_gap: u64,
    /// reliable messages received twice (the server resent them)
    pub dup_rel: u64,
}

impl ClientConn {
    pub fn new(nonce: u64) -> Self {
        ClientConn {
            phase: Phase::Hello { nonce, last: None },
            out: VecDeque::new(),
            next_seq: 1,
            recv_next: 1,
            ooo: BTreeMap::new(),
            need_ack: false,
            last_ack: None,
            unrel_tick: 0,
            parts: None,
            partial_ticks: 0,
            dropped_stale: 0,
            dropped_gap: 0,
            dup_rel: 0,
        }
    }

    pub fn is_open(&self) -> bool {
        matches!(self.phase, Phase::Open { .. })
    }
    pub fn is_closed(&self) -> bool {
        matches!(self.phase, Phase::Closed)
    }
    /// Bytes waiting to be acked by the server.
    pub fn unacked(&self) -> usize {
        self.out.iter().map(|p| p.body.len()).sum()
    }

    /// Queue client frames (whole frames) for reliable delivery.
    pub fn queue(&mut self, frames: &[u8]) {
        let (out, next) = (&mut self.out, &mut self.next_seq);
        split_frames(frames, |chunk| {
            out.push_back(Pending { seq: *next, body: chunk.to_vec(), sent: None });
            *next += 1;
        });
    }

    /// Handle one datagram from the server; frames it releases are appended
    /// to `stream`, in order. Returns false if the server closed the session.
    pub fn on_datagram(&mut self, d: &[u8], stream: &mut Vec<u8>) -> bool {
        if d.is_empty() {
            return true;
        }
        match (d[0], &self.phase) {
            (K_CHALLENGE, Phase::Hello { nonce, .. }) if d.len() >= 17 => {
                let n = u64::from_le_bytes(d[1..9].try_into().unwrap());
                if n == *nonce {
                    let cookie = u64::from_le_bytes(d[9..17].try_into().unwrap());
                    self.phase = Phase::Connect { nonce: n, cookie, last: None };
                }
            }
            (K_ACCEPT, Phase::Connect { nonce, .. }) if d.len() >= 13 => {
                let n = u64::from_le_bytes(d[1..9].try_into().unwrap());
                if n == *nonce {
                    let session = u32::from_le_bytes(d[9..13].try_into().unwrap());
                    self.phase = Phase::Open { session };
                }
            }
            (K_BYE, Phase::Open { session }) if d.len() >= 5 => {
                if u32::from_le_bytes(d[1..5].try_into().unwrap()) == *session {
                    self.phase = Phase::Closed;
                    return false;
                }
            }
            (K_DATA, Phase::Open { session }) => {
                let session = *session;
                let Some(data) = parse_data(d) else { return true };
                if data.session != session {
                    return true;
                }
                // server acked our messages below data.ack
                while self.out.front().is_some_and(|p| p.seq < data.ack) {
                    self.out.pop_front();
                }
                let mut gap = false;
                for (seq, body) in data.rel {
                    self.need_ack = true;
                    if seq < self.recv_next {
                        self.dup_rel += 1;
                        continue; // a resend we already have
                    }
                    if seq == self.recv_next {
                        stream.extend_from_slice(body);
                        self.recv_next += 1;
                        while let Some(b) = self.ooo.remove(&self.recv_next) {
                            stream.extend_from_slice(&b);
                            self.recv_next += 1;
                        }
                    } else {
                        self.ooo.entry(seq).or_insert_with(|| body.to_vec());
                        gap = true;
                    }
                }
                let _ = gap;
                // Snapshots. A tick's datagrams can arrive in any order: hold
                // them until all are in (or a newer tick shows up), then
                // release them in order. Datagrams for a tick already released
                // are stale. Before the first reliable message (WELCOME) has
                // arrived, snapshots are dropped. After that a missing
                // reliable message doesn't hold them back: a client just
                // doesn't draw a player whose INFO is still being resent.
                let t = data.tick;
                if t < self.unrel_tick {
                    if !data.unrel.is_empty() {
                        self.dropped_stale += 1;
                    }
                    return true;
                }
                if self.parts.as_ref().is_some_and(|p| p.tick < t) {
                    self.release(stream);
                }
                let nseg = (data.nseg as usize).max(1);
                let p = self.parts.get_or_insert_with(|| TickParts { tick: t, parts: vec![None; nseg], have: 0 });
                let i = data.seg as usize;
                if i < p.parts.len() && p.parts[i].is_none() {
                    p.parts[i] = Some(data.unrel.to_vec());
                    p.have += 1;
                }
                if p.have == p.parts.len() {
                    self.release(stream);
                }
            }
            _ => {}
        }
        true
    }

    /// Release the held tick's snapshot (whatever has arrived), in order.
    fn release(&mut self, stream: &mut Vec<u8>) {
        let Some(p) = self.parts.take() else { return };
        self.unrel_tick = p.tick + 1;
        if p.have < p.parts.len() {
            self.partial_ticks += 1;
        }
        if self.recv_next == 1 {
            self.dropped_gap += 1;
            return;
        }
        for b in p.parts.into_iter().flatten() {
            stream.extend_from_slice(&b);
        }
    }

    /// Datagrams to send now: handshake retries, new and resent reliable
    /// messages, and acks.
    pub fn poll(&mut self, now: Instant, mut send: impl FnMut(&[u8])) {
        let due = |last: &Option<Instant>, every: Duration| last.map_or(true, |t| now - t >= every);
        match &mut self.phase {
            Phase::Hello { nonce, last } => {
                if due(last, HANDSHAKE_RETRY) {
                    *last = Some(now);
                    let mut d = vec![0u8; HELLO_MIN];
                    d[0] = K_HELLO;
                    d[1..9].copy_from_slice(&nonce.to_le_bytes());
                    send(&d);
                }
            }
            Phase::Connect { nonce, cookie, last } => {
                if due(last, HANDSHAKE_RETRY) {
                    *last = Some(now);
                    let mut d = vec![K_CONNECT];
                    d.extend_from_slice(&nonce.to_le_bytes());
                    d.extend_from_slice(&cookie.to_le_bytes());
                    send(&d);
                }
            }
            Phase::Closed => {}
            Phase::Open { session } => {
                let session = *session;
                let mut d = Vec::with_capacity(DGRAM_MAX);
                let mut at = put_data_header(&mut d, session, self.recv_next, 0, self.next_seq, 0, 1);
                let mut n = 0u16;
                let mut sent_any = false;
                for p in self.out.iter_mut() {
                    if !due(&p.sent, CLIENT_RESEND) {
                        continue;
                    }
                    if d.len() + REL_HDR + p.body.len() > DGRAM_MAX && n > 0 {
                        set_nrel(&mut d, at, n);
                        send(&d);
                        sent_any = true;
                        d.clear();
                        at = put_data_header(&mut d, session, self.recv_next, 0, self.next_seq, 0, 1);
                        n = 0;
                    }
                    put_rel(&mut d, p.seq, &p.body);
                    p.sent = Some(now);
                    n += 1;
                }
                let ack_due = (self.need_ack && due(&self.last_ack, CLIENT_ACK_EVERY)) || due(&self.last_ack, CLIENT_KEEPALIVE);
                if n > 0 || (ack_due && !sent_any) {
                    set_nrel(&mut d, at, n);
                    send(&d);
                    sent_any = true;
                }
                if sent_any {
                    self.need_ack = false;
                    self.last_ack = Some(now);
                }
            }
        }
    }

    /// Say goodbye (best effort).
    pub fn bye(&mut self, mut send: impl FnMut(&[u8])) {
        if let Phase::Open { session } = self.phase {
            let mut d = vec![K_BYE];
            d.extend_from_slice(&session.to_le_bytes());
            send(&d);
        }
        self.phase = Phase::Closed;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(op: u8, n: usize) -> Vec<u8> {
        let mut f = ((n + 1) as u16).to_le_bytes().to_vec();
        f.push(op);
        f.extend(std::iter::repeat(7u8).take(n));
        f
    }

    #[test]
    fn split_keeps_whole_frames() {
        let mut buf = Vec::new();
        for i in 0..40 {
            buf.extend(frame(0x80 + (i % 3) as u8, 50 + i));
        }
        let mut total = 0;
        split_frames(&buf, |c| {
            assert!(c.len() <= REL_MAX);
            let used = crate::proto::for_each_frame(c, |_, _| true).unwrap();
            assert_eq!(used, c.len());
            total += c.len();
        });
        assert_eq!(total, buf.len());
    }

    #[test]
    fn reliable_reorders_and_snapshots_wait_only_for_welcome() {
        let mut c = ClientConn::new(9);
        c.phase = Phase::Open { session: 5 };
        let a = frame(0x84, 10);
        let b = frame(0x83, 10);
        let st = frame(crate::proto::S_STATE, 20);
        let dg = |seq: u32, body: &[u8], tick: u32, unrel: &[u8]| {
            let mut d = Vec::new();
            let at = put_data_header(&mut d, 5, 1, tick, seq + 1, 0, 1);
            put_rel(&mut d, seq, body);
            set_nrel(&mut d, at, 1);
            d.extend_from_slice(unrel);
            d
        };
        let mut s = Vec::new();
        // seq 2 arrives first: held back, and before WELCOME (seq 1) its snapshot is dropped
        c.on_datagram(&dg(2, &b, 10, &st), &mut s);
        assert!(s.is_empty());
        assert_eq!(c.dropped_gap, 1);
        // seq 1 arrives: both reliable messages come out in order, then the snapshot
        c.on_datagram(&dg(1, &a, 11, &st), &mut s);
        let mut want = a.clone();
        want.extend(&b);
        want.extend(&st);
        assert_eq!(s, want);
        // after WELCOME, a gap (seq 4 before 3) doesn't hold the snapshot back
        s.clear();
        c.on_datagram(&dg(4, &b, 12, &st), &mut s);
        assert_eq!(s, st);
        // an older tick's snapshot is stale
        s.clear();
        c.on_datagram(&dg(3, &a, 9, &st), &mut s);
        let mut want = a.clone();
        want.extend(&b); // seq 3 releases the buffered seq 4
        assert_eq!(s, want);
        assert_eq!(c.dropped_stale, 1);
    }

    #[test]
    fn a_ticks_segments_are_released_in_order() {
        let mut c = ClientConn::new(1);
        c.phase = Phase::Open { session: 5 };
        c.recv_next = 2; // WELCOME already in
        let seg = |tick: u32, i: u8, n: u8, body: &[u8]| {
            let mut d = Vec::new();
            put_data_header(&mut d, 5, 1, tick, 2, i, n);
            d.extend_from_slice(body);
            d
        };
        let (a, b) = (frame(crate::proto::S_STATE, 20), frame(crate::proto::S_TICK_END, 17));
        let mut s = Vec::new();
        c.on_datagram(&seg(7, 1, 2, &b), &mut s); // TICK_END's datagram first
        assert!(s.is_empty());
        c.on_datagram(&seg(7, 0, 2, &a), &mut s);
        let mut want = a.clone();
        want.extend(&b);
        assert_eq!(s, want);
        // a late copy of tick 7 is stale; a newer tick releases a partial one
        s.clear();
        c.on_datagram(&seg(7, 0, 2, &a), &mut s);
        assert!(s.is_empty());
        c.on_datagram(&seg(8, 0, 2, &a), &mut s);
        c.on_datagram(&seg(9, 0, 1, &b), &mut s);
        let mut want = a.clone();
        want.extend(&b);
        assert_eq!(s, want);
        assert_eq!(c.partial_ticks, 1);
    }
}
