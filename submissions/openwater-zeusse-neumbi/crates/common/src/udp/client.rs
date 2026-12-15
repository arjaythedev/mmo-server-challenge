use std::collections::{BTreeMap, VecDeque};
use std::time::{Duration, Instant};

use super::codec::*;

const HANDSHAKE_RETRY: Duration = Duration::from_millis(250);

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
    /// Reliable messages queued but not yet acked.
    pub fn queued(&self) -> usize {
        self.out.len()
    }
    /// Protocol frames inside the queued chunks (one chunk may bundle
    /// several frames, so this differs from [`ClientConn::queued`]).
    pub fn queued_frames(&self) -> usize {
        self.out
            .iter()
            .map(|p| {
                let mut n = 0usize;
                let _ = crate::proto::for_each_frame(&p.body, |_, _| {
                    n += 1;
                    true
                });
                n
            })
            .sum()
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
                // A newer tick supersedes any held older tick BEFORE its
                // reliable frames are appended: replaying the older STATE
                // after a newer LEAVE would resurrect the departed player.
                // A held tick is by construction incomplete (complete ticks
                // release immediately), so discard it; release only if a
                // future change ever leaves a complete tick held.
                let t0 = data.tick;
                if self.parts.as_ref().is_some_and(|p| p.tick < t0) {
                    if self.parts.as_ref().is_some_and(|p| p.have >= p.parts.len()) {
                        self.release(stream);
                    } else {
                        self.discard_held();
                    }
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
                // Unreachable after the pre-reliable eviction above, but
                // never replay an older held tick here either.
                if self.parts.as_ref().is_some_and(|p| p.tick < t) {
                    self.discard_held();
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

    /// Drop the held (incomplete) tick without emitting it: a newer tick
    /// has superseded it, and its segments must never surface later.
    /// `unrel_tick` advances past it so late segments are stale-dropped.
    fn discard_held(&mut self) {
        let Some(p) = self.parts.take() else { return };
        self.unrel_tick = p.tick + 1;
        self.partial_ticks += 1;
        self.dropped_stale += 1;
        if self.recv_next == 1 {
            self.dropped_gap += 1;
        }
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
#[path = "client_tests.rs"]
mod tests;
