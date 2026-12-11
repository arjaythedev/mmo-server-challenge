//! Per-client tick packer: reliable messages, STATE records and TICK_END into
//! DATA segments, grouped into UDP GSO messages (docs/PROTOCOL.md, UDP transport).

use crate::wire::state_header;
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

pub struct Packed {
    pub nseg: u8,
    /// (byte start, byte len, segment count) per GSO message.
    pub msgs: Vec<(usize, usize, u16)>,
}

/// `records`: concatenated 13-byte records; `tick_end`: one whole TICK_END frame.
/// Places every `rel` message in order. Non-final segments are zero-padded to
/// `DGRAM_MAX`; the client cuts each segment's unreliable tail at a zero frame
/// length, so padding never enters the stream. A GSO message has equal-size
/// segments except possibly its last.
/// Padding <= 12 B in a non-final segment that carries records, while records
/// remain; up to 21 B only when reliable messages leave a gap too small for one record.
pub fn pack_tick(out: &mut Vec<u8>, h: &Hdr, rel: &[(u32, &[u8])], records: &[u8], tick_end: &[u8]) -> Packed {
    debug_assert!(records.len() % STATE_RECORD == 0);
    debug_assert!(rel.iter().all(|r| r.1.len() <= REL_MAX));
    let base = out.len();
    let (mut rel_i, mut rec_off, mut nseg) = (0, 0, 0usize);
    loop {
        let start = out.len();
        let nrel_at = put_data_header(out, h.session, h.ack, h.tick, h.rel_next, nseg as u8, 0);
        let mut nrel = 0u16;
        while rel_i < rel.len() && out.len() - start + REL_HDR + rel[rel_i].1.len() <= DGRAM_MAX {
            put_rel(out, rel[rel_i].0, rel[rel_i].1);
            rel_i += 1;
            nrel += 1;
        }
        set_nrel(out, nrel_at, nrel);
        let space = DGRAM_MAX - (out.len() - start);
        let rem = (records.len() - rec_off) / STATE_RECORD;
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
            out.extend_from_slice(&records[rec_off..rec_off + n * STATE_RECORD]);
            rec_off += n * STATE_RECORD;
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
    let mut msgs = Vec::new();
    let mut s = 0;
    while s < nseg {
        let c = (nseg - s).min(GSO_MAX_SEGS);
        let a = base + s * DGRAM_MAX;
        let b = if s + c == nseg { out.len() } else { a + c * DGRAM_MAX };
        msgs.push((a, b - a, c as u16));
        s += c;
    }
    Packed { nseg: nseg as u8, msgs }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::handshake::open_test_conn;
    use crate::wire;
    use tide::proto as p;

    const _: () = assert!(tide::udp::DATA_HDR == 21);

    fn recs(n: usize) -> Vec<u8> {
        (0..n as u32).flat_map(|i| wire::record(i + 1, i as f32, 0.5, 1)).collect()
    }

    fn te(tick: u32) -> Vec<u8> {
        let mut v = Vec::new();
        wire::tick_end(&mut v, tick, 3, 1.0, 2.0, 0, 0);
        v
    }

    fn segs(out: &[u8], pk: &Packed) -> Vec<Vec<u8>> {
        let mut v = Vec::new();
        for &(s, l, c) in &pk.msgs {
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
        let rel: Vec<(u32, &[u8])> = bodies.iter().enumerate().map(|(i, b)| (i as u32 + 1, b.as_slice())).collect();
        let h = Hdr { session: 77, ack: 1, tick: 5, rel_next: bodies.len() as u32 + 1 };
        let mut out = Vec::new();
        let pk = pack_tick(&mut out, &h, &rel, &recs(nrecs), &te(5));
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
        assert_eq!(got, recs(nrecs));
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
        let pk = pack_tick(&mut out, &h, &[], &recs(6000), &te(1));
        assert!(pk.msgs.len() >= 2);
        assert!(pk.msgs.iter().all(|m| m.2 as usize <= GSO_MAX_SEGS));
        assert_eq!(pk.msgs.iter().map(|m| m.2 as usize).sum::<usize>(), pk.nseg as usize);
        assert_eq!(pk.msgs.iter().map(|m| m.1).sum::<usize>(), out.len());
    }

    #[test]
    fn empty_tick_is_42_bytes() {
        let mut out = Vec::new();
        let h = Hdr { session: 1, ack: 1, tick: 1, rel_next: 1 };
        let pk = pack_tick(&mut out, &h, &[], &[], &te(1));
        assert_eq!((out.len(), pk.nseg, pk.msgs.clone()), (42, 1, vec![(0, 42, 1)]));
    }
}
