//! Reliable lane: numbered messages of whole frames, resent until acked
//! (`RelOut`), and the matching in-order receiver (`RelIn`).

use std::collections::{BTreeMap, VecDeque};
use std::ops::Range;

pub use tide::udp::REL_MAX;
pub const RESEND_TICKS: u32 = 6;
pub const BACKLOG_LIMIT: usize = 256 * 1024;
const HOLD_MAX: u32 = 64;

struct Msg {
    seq: u32,
    at: Range<usize>, // absolute stream offsets; `buf` starts at `base`
    sent: Option<u32>,
}

pub struct RelOut {
    next_seq: u32,
    buf: Vec<u8>,
    base: usize,
    msgs: VecDeque<Msg>,
}

impl RelOut {
    pub fn new() -> Self {
        RelOut { next_seq: 1, buf: Vec::new(), base: 0, msgs: VecDeque::new() }
    }

    /// Queue whole frames; messages are cut only at frame boundaries.
    pub fn push(&mut self, frames: &[u8]) {
        tide::udp::split_frames(frames, |chunk| {
            let start = self.base + self.buf.len();
            self.buf.extend_from_slice(chunk);
            self.msgs.push_back(Msg { seq: self.next_seq, at: start..start + chunk.len(), sent: None });
            self.next_seq += 1;
        });
    }

    /// Peer expects `ack` next: everything below it has arrived.
    pub fn on_ack(&mut self, ack: u32) {
        while self.msgs.front().is_some_and(|m| m.seq < ack) {
            self.msgs.pop_front();
        }
        let keep = self.msgs.front().map_or(self.base + self.buf.len(), |m| m.at.start);
        self.buf.drain(..keep - self.base);
        self.base = keep;
    }

    /// Messages never sent or unacked for `RESEND_TICKS`, oldest first, up to
    /// `max_bytes` of bodies (stops at the first that doesn't fit, keeping order).
    pub fn due(&mut self, tick: u32, max_bytes: usize) -> Vec<(u32, Range<usize>)> {
        let mut out = Vec::new();
        let mut used = 0;
        for m in self.msgs.iter_mut() {
            if m.sent.is_some_and(|t| tick.wrapping_sub(t) < RESEND_TICKS) {
                continue;
            }
            if used + m.at.len() > max_bytes {
                break;
            }
            used += m.at.len();
            m.sent = Some(tick);
            out.push((m.seq, m.at.clone()));
        }
        out
    }

    pub fn body(&self, r: Range<usize>) -> &[u8] {
        &self.buf[r.start - self.base..r.end - self.base]
    }

    pub fn rel_next(&self) -> u32 {
        self.next_seq
    }

    pub fn over_limit(&self) -> bool {
        self.buf.len() > BACKLOG_LIMIT
    }
}

pub struct RelIn {
    expect: u32,
    held: BTreeMap<u32, Vec<u8>>,
}

impl RelIn {
    pub fn new() -> Self {
        RelIn { expect: 1, held: BTreeMap::new() }
    }

    /// Deliver `body` and any held successors in order; drop duplicates.
    pub fn accept(&mut self, seq: u32, body: &[u8], mut deliver: impl FnMut(&[u8])) {
        if seq == self.expect {
            deliver(body);
            self.expect += 1;
            while let Some(b) = self.held.remove(&self.expect) {
                deliver(&b);
                self.expect += 1;
            }
        } else if seq > self.expect && seq - self.expect <= HOLD_MAX {
            self.held.entry(seq).or_insert_with(|| body.to_vec());
        }
    }

    /// Next sequence number expected (the `ack` field to send).
    pub fn ack(&self) -> u32 {
        self.expect
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(n: usize) -> Vec<u8> {
        let mut f = ((n + 1) as u16).to_le_bytes().to_vec();
        f.push(0x84);
        f.extend(std::iter::repeat(7u8).take(n));
        f
    }

    #[test]
    fn push_splits_at_frame_boundaries() {
        let mut o = RelOut::new();
        let f = frame(597); // 600 bytes on the wire
        o.push(&[f.clone(), f.clone(), f.clone()].concat());
        let d = o.due(0, usize::MAX);
        assert_eq!(d.iter().map(|(s, r)| (*s, r.len())).collect::<Vec<_>>(), vec![(1, 1200), (2, 600)]);
        assert_eq!(o.body(d[1].1.clone()), &f[..]);
        assert_eq!(o.rel_next(), 3);
    }

    #[test]
    fn ack_drops_acked() {
        let mut o = RelOut::new();
        o.push(&[frame(1000), frame(1000)].concat());
        o.on_ack(2);
        let d = o.due(100, usize::MAX);
        assert_eq!(d.len(), 1);
        assert_eq!(d[0].0, 2);
        assert_eq!(o.body(d[0].1.clone()), &frame(1000)[..]);
        o.on_ack(3);
        assert!(o.due(200, usize::MAX).is_empty());
    }

    #[test]
    fn resend_after_6_ticks_not_before() {
        let mut o = RelOut::new();
        o.push(&frame(10));
        assert_eq!(o.due(10, usize::MAX).len(), 1);
        assert!(o.due(15, usize::MAX).is_empty());
        assert_eq!(o.due(16, usize::MAX).len(), 1);
    }

    #[test]
    fn due_respects_byte_budget() {
        let mut o = RelOut::new();
        o.push(&[frame(1000), frame(1000)].concat());
        assert_eq!(o.due(1, 1500).len(), 1);
        let d = o.due(1, 1500);
        assert_eq!(d.len(), 1);
        assert_eq!(d[0].0, 2);
    }

    #[test]
    fn backlog_over_limit_requests_drop() {
        let mut o = RelOut::new();
        let f = frame(1000);
        while !o.over_limit() {
            o.push(&f);
        }
        o.on_ack(o.rel_next());
        assert!(!o.over_limit());
    }

    #[test]
    fn relin_in_order_dedup_and_hold() {
        let mut i = RelIn::new();
        let mut got = Vec::new();
        for s in [1u32, 3, 2, 2, 4] {
            i.accept(s, &[s as u8], |b| got.push(b[0]));
        }
        assert_eq!(got, vec![1, 2, 3, 4]);
        assert_eq!(i.ack(), 5);
    }
}
