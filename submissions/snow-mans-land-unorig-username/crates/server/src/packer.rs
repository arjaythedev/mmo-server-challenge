//! Per-client tick packer: reliable messages, STATE records and TICK_END into
//! DATA segments, grouped into UDP GSO messages (docs/PROTOCOL.md, UDP transport).

use crate::wire::state_header;
use tide::proto::{STATE_MAX_RECORDS, STATE_RECORD};
use tide::udp::{put_data_header, put_rel, set_nrel, DGRAM_MAX, NSEG_AT, REL_HDR};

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
/// `DGRAM_MAX` (a zero frame length ends the unreliable tail), so a GSO message
/// has equal-size segments except possibly its last.
pub fn pack_tick(out: &mut Vec<u8>, h: &Hdr, rel: &[(u32, &[u8])], records: &[u8], tick_end: &[u8]) -> Packed {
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

    /// Splits a released stream into (op, payload), skipping zero padding
    /// (no frame in these tests has a length with a zero low byte).
    fn frames(s: &[u8]) -> Vec<(u8, Vec<u8>)> {
        let (mut v, mut at) = (Vec::new(), 0);
        while at < s.len() {
            if s[at] == 0 {
                at += 1;
                continue;
            }
            let len = u16::from_le_bytes([s[at], s[at + 1]]) as usize;
            v.push((s[at + 2], s[at + 3..at + 2 + len].to_vec()));
            at += 2 + len;
        }
        v
    }

    fn packed(nrecs: usize) -> (Vec<u8>, Packed, Vec<Vec<u8>>) {
        let (mut w, mut i) = (Vec::new(), Vec::new());
        wire::welcome(&mut w, 7, 5, 1.0, 2.0, "me");
        wire::info(&mut i, 8, "you");
        let rel: [(u32, &[u8]); 2] = [(1, &w), (2, &i)];
        let h = Hdr { session: 77, ack: 1, tick: 5, rel_next: 3 };
        let mut out = Vec::new();
        let pk = pack_tick(&mut out, &h, &rel, &recs(nrecs), &te(5));
        let s = segs(&out, &pk);
        (out, pk, s)
    }

    fn released(order: impl Fn(Vec<Vec<u8>>) -> Vec<Vec<u8>>) -> Vec<u8> {
        let (_, _, s) = packed(1000);
        let mut c = open_test_conn(9, 77);
        let mut stream = Vec::new();
        for d in order(s) {
            c.on_datagram(&d, &mut stream);
        }
        stream
    }

    fn check_stream(stream: &[u8]) {
        let f = frames(stream);
        assert_eq!(f[0].0, p::S_WELCOME);
        assert_eq!(f[1].0, p::S_INFO);
        let mut got = Vec::new();
        for (op, b) in &f[2..f.len() - 1] {
            assert_eq!(*op, p::S_STATE);
            assert_eq!(u16::from_le_bytes([b[4], b[5]]) as usize * 13, b.len() - 6);
            got.extend_from_slice(&b[6..]);
        }
        assert_eq!(got, recs(1000));
        assert_eq!(f.last().unwrap().0, p::S_TICK_END);
    }

    #[test]
    fn roundtrip_through_clientconn() {
        check_stream(&released(|s| s));
    }

    #[test]
    fn reordered_segments_still_release() {
        check_stream(&released(|mut s| {
            s.reverse();
            s
        }));
    }

    #[test]
    fn segment_sizes_and_padding() {
        let (_, pk, s) = packed(1000);
        assert!(s.len() > 2 && s.len() == pk.nseg as usize);
        for d in &s[..s.len() - 1] {
            assert_eq!(d.len(), DGRAM_MAX);
            let pad = d.iter().rev().take_while(|&&b| b == 0).count();
            assert!(pad <= 12, "pad {pad}");
        }
        assert!(s.last().unwrap().len() <= DGRAM_MAX);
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
