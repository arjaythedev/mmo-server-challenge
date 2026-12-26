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
    /// Precondition: `frames` is whole frames and each frame is at most
    /// `REL_MAX` bytes (callers cap their frames), so every message fits.
    pub fn push(&mut self, frames: &[u8]) {
        let mut used = 0;
        tide::udp::split_frames(frames, |chunk| {
            debug_assert!(chunk.len() <= REL_MAX, "frame larger than REL_MAX");
            used += chunk.len();
            let start = self.base + self.buf.len();
            self.buf.extend_from_slice(chunk);
            self.msgs.push_back(Msg { seq: self.next_seq, at: start..start + chunk.len(), sent: None });
            self.next_seq += 1;
        });
        debug_assert_eq!(used, frames.len(), "push needs whole frames");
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
    /// `max_bytes` of wire bytes (body plus `REL_HDR` each), stopping at the
    /// first that doesn't fit to keep order. Replaces `out` with them as
    /// (seq, byte range of `bodies()`), valid until the next `on_ack`. Pass at
    /// least `REL_MAX + REL_HDR` or a full message can never be sent.
    pub fn due(&mut self, tick: u32, max_bytes: usize, out: &mut Vec<(u32, Range<usize>)>) {
        out.clear();
        let mut used = 0;
        for m in self.msgs.iter_mut() {
            if m.sent.is_some_and(|t| tick.wrapping_sub(t) < RESEND_TICKS) {
                continue;
            }
            let wire = m.at.len() + tide::udp::REL_HDR;
            if used + wire > max_bytes {
                break;
            }
            used += wire;
            m.sent = Some(tick);
            out.push((m.seq, m.at.start - self.base..m.at.end - self.base));
        }
    }

    /// The queued message bodies, which `due`'s ranges index.
    pub fn bodies(&self) -> &[u8] {
        &self.buf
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

    /// Deliver `body` and any held successors in order; drop duplicates. Seqs wrap past u32::MAX.
    pub fn accept(&mut self, seq: u32, body: &[u8], mut deliver: impl FnMut(&[u8])) {
        let ahead = seq.wrapping_sub(self.expect);
        if ahead == 0 {
            deliver(body);
            self.expect = self.expect.wrapping_add(1);
            while let Some(b) = self.held.remove(&self.expect) {
                deliver(&b);
                self.expect = self.expect.wrapping_add(1);
            }
        } else if ahead <= HOLD_MAX {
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

    fn due(o: &mut RelOut, tick: u32, max_bytes: usize) -> Vec<(u32, Range<usize>)> {
        let mut v = vec![(0, 0..0)]; // stale entries must not survive
        o.due(tick, max_bytes, &mut v);
        v
    }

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
        let d = due(&mut o, 0, usize::MAX);
        assert_eq!(d.iter().map(|(s, r)| (*s, r.len())).collect::<Vec<_>>(), vec![(1, 1200), (2, 600)]);
        assert_eq!(&o.bodies()[d[1].1.clone()], &f[..]);
        assert_eq!(o.rel_next(), 3);
    }

    #[test]
    fn exactly_rel_max_is_one_message() {
        let mut o = RelOut::new();
        o.push(&frame(REL_MAX - 3));
        let d = due(&mut o, 0, usize::MAX);
        assert_eq!(d.len(), 1);
        assert_eq!(d[0].1.len(), REL_MAX);
    }

    #[test]
    #[cfg(debug_assertions)] // the guard is a debug_assert, so release builds have nothing to trip
    #[should_panic(expected = "REL_MAX")]
    fn oversize_frame_panics_in_debug() {
        RelOut::new().push(&frame(REL_MAX));
    }

    #[test]
    fn ack_drops_acked() {
        let mut o = RelOut::new();
        o.push(&[frame(1000), frame(1000)].concat());
        o.on_ack(2);
        let d = due(&mut o, 100, usize::MAX);
        assert_eq!(d.len(), 1);
        assert_eq!(d[0].0, 2);
        assert_eq!(&o.bodies()[d[0].1.clone()], &frame(1000)[..]);
        o.on_ack(3);
        assert!(due(&mut o, 200, usize::MAX).is_empty());
    }

    #[test]
    fn resend_after_6_ticks_not_before() {
        let mut o = RelOut::new();
        o.push(&frame(10));
        assert_eq!(due(&mut o, 10, usize::MAX).len(), 1);
        assert!(due(&mut o, 15, usize::MAX).is_empty());
        assert_eq!(due(&mut o, 16, usize::MAX).len(), 1);
    }

    #[test]
    fn due_respects_byte_budget() {
        let mut o = RelOut::new();
        o.push(&[frame(1000), frame(1000)].concat());
        let wire = |d: &[(u32, Range<usize>)]| d.iter().map(|(_, r)| r.len() + tide::udp::REL_HDR).sum::<usize>();
        let d = due(&mut o, 1, 1500);
        assert_eq!(d.len(), 1);
        assert!(wire(&d) <= 1500);
        let d = due(&mut o, 1, 1500);
        assert_eq!(d[0].0, 2);
        assert!(wire(&d) <= 1500);
        // 1000 + 6 fits, a second does not (2012 > 2000)
        o.push(&[frame(1000), frame(1000)].concat());
        assert_eq!(due(&mut o, 50, 2000).len(), 1);
    }

    #[test]
    fn backlog_over_limit_requests_drop() {
        let mut o = RelOut::new();
        let f = frame(1000);
        while !o.over_limit() {
            o.push(&f);
        }
        assert!(o.over_limit());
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

    #[test]
    fn relin_holds_and_delivers_across_the_u32_wrap() {
        let mut i = RelIn { expect: u32::MAX - 1, held: BTreeMap::new() };
        let mut got = Vec::new();
        for s in [u32::MAX, 1, u32::MAX - 1, 0, u32::MAX] {
            i.accept(s, &[s as u8], |b| got.push(b[0]));
        }
        assert_eq!(got, vec![254, 255, 0, 1]);
        assert_eq!(i.ack(), 2);
    }
}
