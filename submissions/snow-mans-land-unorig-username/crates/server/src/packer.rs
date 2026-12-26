//! Per-client tick packer: reliable messages, STATE records and TICK_END into
//! DATA segments, grouped into UDP GSO messages (docs/PROTOCOL.md, UDP transport).

use crate::wire::state_header;
use std::ops::Range;
use tide::proto::{STATE_MAX_RECORDS, STATE_RECORD};
use tide::udp::{put_data_header, put_rel, set_nrel, DGRAM_MAX, NSEG_AT, REL_HDR, REL_MAX};

pub const GSO_MAX_SEGS: usize = 40;
/// STATE frame overhead: len(2) + op(1) + tick(4) + n(2).
const STATE_HDR: usize = 9;

pub struct Hdr {
    pub session: u32,
    pub ack: u32,
    pub tick: u32,
    pub rel_next: u32,
}

/// One client's tick: `len` bytes from `at` in the output, `nseg` segments of `DGRAM_MAX` (the last may be short).
#[derive(Clone, Copy)]
pub struct Packed {
    pub nseg: u8,
    pub at: usize,
    pub len: usize,
}

impl Packed {
    /// (byte start, byte len, segment count) per GSO message, at most `GSO_MAX_SEGS` segments each.
    pub fn msgs(self) -> impl Iterator<Item = (usize, usize, u16)> {
        let (nseg, end) = (self.nseg as usize, self.at + self.len);
        (0..nseg).step_by(GSO_MAX_SEGS).map(move |s| {
            let (a, c) = (self.at + s * DGRAM_MAX, (nseg - s).min(GSO_MAX_SEGS));
            (a, (a + c * DGRAM_MAX).min(end) - a, c as u16)
        })
    }
}

/// `rel`: reliable messages as (seq, byte range of `bodies`); `spans`: half-open index ranges of `table`
/// holding the 13-byte records, in send order, `nrec` records in all; `tick_end`: one whole TICK_END
/// frame. Writes at the end of `out` and returns where (`Packed`).
/// Places every `rel` message in order. Non-final segments are zero-padded to
/// `DGRAM_MAX`; the client cuts each segment's unreliable tail at a zero frame
/// length, so padding never enters the stream. A GSO message has equal-size
/// segments except possibly its last.
/// Padding <= 12 B in a non-final segment that carries records, while records
/// remain; up to 21 B only when reliable messages leave a gap too small for one record.
#[allow(clippy::too_many_arguments)]
pub fn pack_tick(out: &mut Vec<u8>, h: &Hdr, rel: &[(u32, Range<usize>)], bodies: &[u8], table: &[[u8; STATE_RECORD]], spans: &[(u32, u32)], nrec: usize, tick_end: &[u8]) -> Packed {
    debug_assert_eq!(spans.iter().map(|s| (s.1 - s.0) as usize).sum::<usize>(), nrec);
    debug_assert!(rel.iter().all(|r| r.1.len() <= REL_MAX));
    let base = out.len();
    // span cursor: records before `rec_i` are packed; the next is `off` into span `si`
    let (mut rel_i, mut rec_i, mut nseg, mut si, mut off) = (0, 0, 0usize, 0, 0);
    loop {
        let start = out.len();
        let nrel_at = put_data_header(out, h.session, h.ack, h.tick, h.rel_next, nseg as u8, 0);
        let mut nrel = 0u16;
        while rel_i < rel.len() && out.len() - start + REL_HDR + rel[rel_i].1.len() <= DGRAM_MAX {
            put_rel(out, rel[rel_i].0, &bodies[rel[rel_i].1.clone()]);
            rel_i += 1;
            nrel += 1;
        }
        set_nrel(out, nrel_at, nrel);
        let space = DGRAM_MAX - (out.len() - start);
        let rem = nrec - rec_i;
        let need_all = if rem > 0 { STATE_HDR + rem * STATE_RECORD } else { 0 } + tick_end.len();
        let mut last = rel_i == rel.len() && need_all <= space;
        let mut n = if last { rem } else { (space.max(STATE_HDR) - STATE_HDR) / STATE_RECORD };
        if nseg == 254 && !last {
            // shortcut: a tick over 255 segments is cut here, size the cap so records stay bounded.
            debug_assert!(false, "tick needs more than 255 segments");
            last = true;
            n = (space.saturating_sub(STATE_HDR + tick_end.len())) / STATE_RECORD;
        }
        let n = n.min(rem).min(STATE_MAX_RECORDS);
        if n > 0 {
            state_header(out, h.tick, n as u16);
            // one copy per piece of a span inside this frame
            let mut left = n;
            while left > 0 {
                let (a, b) = (spans[si].0 as usize + off, spans[si].1 as usize);
                let c = (b - a).min(left);
                out.extend_from_slice(table[a..a + c].as_flattened());
                (left, off) = (left - c, off + c);
                if a + c == b {
                    (si, off) = (si + 1, 0);
                }
            }
            rec_i += n;
        }
        if last {
            out.extend_from_slice(tick_end);
        } else {
            out.resize(start + DGRAM_MAX, 0);
        }
        nseg += 1;
        if last {
            break;
        }
    }
    for i in 0..nseg {
        out[base + i * DGRAM_MAX + NSEG_AT] = nseg as u8;
    }
    Packed { nseg: nseg as u8, at: base, len: out.len() - base }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::handshake::open_test_conn;
    use crate::wire;
    use tide::proto as p;

    const _: () = assert!(tide::udp::DATA_HDR == 21);

    fn recs(n: usize) -> Vec<[u8; 13]> {
        (0..n as u32).map(|i| wire::record(i + 1, i as f32, 0.5, 1)).collect()
    }

    fn all(n: usize) -> Vec<(u32, u32)> {
        if n == 0 { vec![] } else { vec![(0, n as u32)] }
    }

    fn te(tick: u32) -> Vec<u8> {
        let mut v = Vec::new();
        wire::tick_end(&mut v, tick, 3, 1.0, 2.0, 0, 0);
        v
    }

    fn segs(out: &[u8], pk: &Packed) -> Vec<Vec<u8>> {
        let mut v = Vec::new();
        for (s, l, c) in pk.msgs() {
            let m = &out[s..s + l];
            for i in 0..c as usize {
                v.push(m[i * DGRAM_MAX..((i + 1) * DGRAM_MAX).min(l)].to_vec());
            }
        }
        v
    }

    /// Strict split of a released stream into (op, payload): every frame has
    /// len >= 1 and the parse ends exactly at the end of the stream.
    fn frames(s: &[u8]) -> Vec<(u8, Vec<u8>)> {
        let (mut v, mut at) = (Vec::new(), 0);
        while at < s.len() {
            assert!(at + 2 <= s.len(), "truncated length at {at}");
            let len = u16::from_le_bytes([s[at], s[at + 1]]) as usize;
            assert!(len >= 1, "zero-length frame at {at}");
            assert!(at + 2 + len <= s.len(), "frame past end at {at}");
            v.push((s[at + 2], s[at + 3..at + 2 + len].to_vec()));
            at += 2 + len;
        }
        assert_eq!(at, s.len());
        v
    }

    /// A reliable body that is one whole frame (op S_INFO) of `total` bytes.
    fn rbody(total: usize, tag: u8) -> Vec<u8> {
        let mut b = ((total - 2) as u16).to_le_bytes().to_vec();
        b.push(p::S_INFO);
        b.resize(total, tag);
        b
    }

    fn pack(bodies: &[Vec<u8>], nrecs: usize) -> (Packed, Vec<Vec<u8>>) {
        let mut at = 0;
        let rel: Vec<(u32, Range<usize>)> = bodies.iter().zip(1..).map(|(b, seq)| {
            at += b.len();
            (seq, at - b.len()..at)
        }).collect();
        let h = Hdr { session: 77, ack: 1, tick: 5, rel_next: bodies.len() as u32 + 1 };
        let mut out = Vec::new();
        let pk = pack_tick(&mut out, &h, &rel, &bodies.concat(), &recs(nrecs), &all(nrecs), nrecs, &te(5));
        let s = segs(&out, &pk);
        (pk, s)
    }

    fn feed(s: &[Vec<u8>]) -> Vec<u8> {
        let mut c = open_test_conn(9, 77);
        let mut stream = Vec::new();
        for d in s {
            c.on_datagram(d, &mut stream);
        }
        stream
    }

    /// Reliable frames in order, then STATE frames carrying exactly `nrecs` records, then TICK_END.
    fn check_stream(stream: &[u8], bodies: &[Vec<u8>], nrecs: usize) {
        let f = frames(stream);
        let k = bodies.len();
        for (i, b) in bodies.iter().enumerate() {
            assert_eq!(f[i].0, b[2]);
            assert_eq!(f[i].1, b[3..]);
        }
        let mut got = Vec::new();
        for (op, b) in &f[k..f.len() - 1] {
            assert_eq!(*op, p::S_STATE);
            assert_eq!(u16::from_le_bytes([b[4], b[5]]) as usize * 13, b.len() - 6);
            got.extend_from_slice(&b[6..]);
        }
        assert_eq!(got, recs(nrecs).concat());
        assert_eq!(f.last().unwrap().0, p::S_TICK_END);
    }

    fn welcome_info() -> Vec<Vec<u8>> {
        let (mut w, mut i) = (Vec::new(), Vec::new());
        wire::welcome(&mut w, 7, 5, 1.0, 2.0, "me");
        wire::info(&mut i, 8, "you");
        vec![w, i]
    }

    /// (nrel, records carried) of one segment, via the client's parser.
    fn seg_info(d: &[u8]) -> (usize, usize) {
        let data = tide::udp::parse_data(d).unwrap();
        let mut n = 0;
        tide::udp::split_frames(data.unrel, |f| {
            if f[0] == p::S_STATE {
                n += u16::from_le_bytes([f[5], f[6]]) as usize;
            }
        });
        (data.rel.len(), n)
    }

    #[test]
    fn roundtrip_through_clientconn() {
        let b = welcome_info();
        let (_, s) = pack(&b, 1000);
        check_stream(&feed(&s), &b, 1000);
    }

    #[test]
    fn reordered_segments_still_release() {
        let b = welcome_info();
        let (_, mut s) = pack(&b, 1000);
        s.reverse();
        check_stream(&feed(&s), &b, 1000);
    }

    #[test]
    fn segment_sizes_and_padding() {
        let b = welcome_info();
        let (pk, s) = pack(&b, 1000);
        assert!(s.len() > 2 && s.len() == pk.nseg as usize);
        let mut left = 1000;
        for d in &s[..s.len() - 1] {
            assert_eq!(d.len(), DGRAM_MAX);
            let (_, n) = seg_info(d);
            left -= n;
            assert!(left > 0, "records must remain after a non-final segment");
            let pad = d.iter().rev().take_while(|&&x| x == 0).count();
            assert!(pad <= if n > 0 { 12 } else { 21 }, "pad {pad}");
        }
        assert!(s.last().unwrap().len() <= DGRAM_MAX);
    }

    #[test]
    fn nseg_in_every_header() {
        let (pk, s) = pack(&welcome_info(), 1000);
        assert!(s.iter().all(|d| d[NSEG_AT] == pk.nseg));
        assert_eq!(s.len(), pk.nseg as usize);
    }

    #[test]
    fn reliable_spill_moves_whole_messages_to_later_segments() {
        let b = vec![rbody(1300, 1), rbody(1300, 2), rbody(1300, 3), rbody(40, 4)];
        let (_, s) = pack(&b, 50);
        let nrel: Vec<usize> = s.iter().map(|d| seg_info(d).0).collect();
        // 1306 + 1306 does not fit one segment; the 46 B message fits after the third.
        assert_eq!(&nrel[..3], &[1, 1, 2]);
        assert_eq!(nrel.iter().sum::<usize>(), 4);
        check_stream(&feed(&s), &b, 50);
    }

    #[test]
    fn reliable_only_segment_then_records() {
        // 21 + 1306 + 58 leaves a 15 B gap: no room for a STATE header plus a record.
        let b = vec![rbody(1300, 1), rbody(52, 2)];
        let (_, s) = pack(&b, 200);
        assert_eq!(seg_info(&s[0]), (2, 0));
        assert_eq!(s[0].len(), DGRAM_MAX);
        assert!(s.len() > 2);
        assert_eq!(seg_info(&s[1]).0, 0);
        check_stream(&feed(&s), &b, 200);
    }

    #[test]
    fn gso_messages_capped() {
        let mut out = Vec::new();
        let h = Hdr { session: 1, ack: 1, tick: 1, rel_next: 1 };
        let pk = pack_tick(&mut out, &h, &[], &[], &recs(6000), &all(6000), 6000, &te(1));
        assert!(pk.msgs().count() >= 2);
        assert!(pk.msgs().all(|m| m.2 as usize <= GSO_MAX_SEGS));
        assert_eq!(pk.msgs().map(|m| m.2 as usize).sum::<usize>(), pk.nseg as usize);
        assert_eq!(pk.msgs().map(|m| m.1).sum::<usize>(), out.len());
    }

    #[test]
    fn empty_tick_is_42_bytes() {
        let mut out = Vec::new();
        let h = Hdr { session: 1, ack: 1, tick: 1, rel_next: 1 };
        let pk = pack_tick(&mut out, &h, &[], &[], &[], &[], 0, &te(1));
        assert_eq!((out.len(), pk.nseg, pk.msgs().collect::<Vec<_>>()), (42, 1, vec![(0, 42, 1)]));
    }

    /// Random spans (empty, 1-row, long, crossing segment and STATE frame boundaries, behind one or many
    /// reliable messages) stream exactly the concatenated rows of the table.
    #[test]
    fn spans_stream_their_rows_in_order() {
        let table = recs(9000);
        let mut rng = tide::rng::SplitMix64(0x5BA5);
        for case in 0..300 {
            let mut spans = Vec::new();
            for _ in 0..rng.below(40) {
                let a = rng.below(9000);
                let len = [0, 1, 1, 2, 3, 50, 101, 200, 400][rng.below(9) as usize];
                spans.push((a, (a + len).min(9000)));
            }
            let nrec: usize = spans.iter().map(|s| (s.1 - s.0) as usize).sum();
            let mut bodies = welcome_info();
            if case % 3 == 0 {
                bodies.push(rbody(1300, 1));
            }
            let mut at = 0;
            let rel: Vec<(u32, Range<usize>)> = bodies.iter().zip(1..).map(|(b, seq)| {
                at += b.len();
                (seq, at - b.len()..at)
            }).collect();
            let h = Hdr { session: 77, ack: 1, tick: 5, rel_next: bodies.len() as u32 + 1 };
            let mut out = Vec::new();
            let pk = pack_tick(&mut out, &h, &rel, &bodies.concat(), &table, &spans, nrec, &te(5));
            let f = frames(&feed(&segs(&out, &pk)));
            let got: Vec<u8> = f[bodies.len()..f.len() - 1].iter().flat_map(|(_, b)| b[6..].to_vec()).collect();
            let want: Vec<u8> = spans.iter().flat_map(|&(a, b)| table[a as usize..b as usize].concat()).collect();
            assert_eq!(got, want, "case {case}");
        }
    }
}
