//! Client frame parser and server frame writers (docs/PROTOCOL.md).

use tide::proto::{self as p, begin, end, Put, Rd};

pub enum ClientMsg<'a> {
    Hello(&'a [u8]),
    Move { seq: u32, dx: f32, dy: f32 },
    Use { seq: u32 },
    Layer { seq: u32, layer: u8 },
    Aim { dx: i16, dy: i16 },
    TeamPick(u8),
    Crown,
    Resume(u64),
    Ping(u8),
    IgnoredExt,
}

#[derive(Debug, PartialEq)]
pub enum Malformed {
    ZeroLen,
    Truncated,
    UnknownCore(u8),
    BadLen(u8),
}

const C_AIM: u8 = 0xB2;
const C_TEAM_PICK: u8 = 0xB3;
const C_CROWN: u8 = 0xB4;
const C_RESUME: u8 = 0xB5;
const C_PING: u8 = 0xB6;

fn decode(op: u8, b: &[u8]) -> Result<ClientMsg<'_>, Malformed> {
    let mut r = Rd::new(b);
    let bad = Malformed::BadLen(op);
    let m = match op {
        p::C_HELLO => {
            let n = r.u8().ok_or(bad)? as usize;
            if b.len() != 1 + n {
                return Err(Malformed::BadLen(op));
            }
            ClientMsg::Hello(&b[1..])
        }
        p::C_MOVE if b.len() == 12 => ClientMsg::Move { seq: r.u32().unwrap(), dx: r.f32().unwrap(), dy: r.f32().unwrap() },
        p::C_USE if b.len() == 4 => ClientMsg::Use { seq: r.u32().unwrap() },
        p::C_LAYER if b.len() == 5 => ClientMsg::Layer { seq: r.u32().unwrap(), layer: r.u8().unwrap() },
        p::C_MOVE | p::C_USE | p::C_LAYER => return Err(bad),
        C_AIM if b.len() == 4 => ClientMsg::Aim {
            dx: r.u16().unwrap() as i16,
            dy: r.u16().unwrap() as i16,
        },
        C_TEAM_PICK if b.len() == 1 => ClientMsg::TeamPick(b[0]),
        C_CROWN if b.is_empty() => ClientMsg::Crown,
        C_RESUME if b.len() == 8 => ClientMsg::Resume(r.u64().unwrap()),
        C_PING if b.len() == 1 => ClientMsg::Ping(b[0]),
        op if op >= p::EXT_FIRST => ClientMsg::IgnoredExt,
        op => return Err(Malformed::UnknownCore(op)),
    };
    Ok(m)
}

fn walk<'a>(body: &'a [u8], mut f: impl FnMut(ClientMsg<'a>)) -> Result<(), Malformed> {
    let mut at = 0;
    while at < body.len() {
        if body.len() - at < 2 {
            return Err(Malformed::Truncated);
        }
        let len = u16::from_le_bytes([body[at], body[at + 1]]) as usize;
        if len == 0 {
            return Err(Malformed::ZeroLen);
        }
        let frame = body.get(at + 2..at + 2 + len).ok_or(Malformed::Truncated)?;
        f(decode(frame[0], &frame[1..])?);
        at += 2 + len;
    }
    Ok(())
}

/// Validates the whole reliable message body first; delivers nothing if any core frame is malformed.
pub fn parse_frames<'a>(body: &'a [u8], f: impl FnMut(ClientMsg<'a>)) -> Result<(), Malformed> {
    walk(body, |_| {})?;
    walk(body, f)
}

pub fn welcome(out: &mut Vec<u8>, id: u32, tick: u32, x: f32, y: f32, name: &str) {
    let at = begin(out, p::S_WELCOME);
    out.u32(id).u32(tick).f32(x).f32(y).str(name);
    end(out, at);
}

pub fn info(out: &mut Vec<u8>, id: u32, name: &str) {
    let at = begin(out, p::S_INFO);
    out.u32(id).str(name);
    end(out, at);
}

/// A player's finished INFO frame, stored when the name is set. 8 fixed bytes and a name of at most 16.
#[derive(Clone, Default)]
#[repr(align(32))]
pub struct InfoCard {
    frame: [u8; INFO_MAX],
    len: u8,
}

const INFO_MAX: usize = 24;

impl InfoCard {
    pub fn new(id: u32, name: &str) -> Self {
        let mut f = Vec::with_capacity(INFO_MAX);
        info(&mut f, id, name);
        let mut c = InfoCard { len: f.len() as u8, ..Default::default() };
        c.frame[..f.len()].copy_from_slice(&f);
        c
    }
}

/// Appends the INFO frames of `slots`. Each copy is a fixed 24 bytes, the next frame overwriting the spare tail,
/// and the cards a few slots ahead are prefetched: a crowd's slots are scattered over the whole table.
pub fn infos(out: &mut Vec<u8>, cards: &[InfoCard], slots: &[usize]) {
    out.reserve(slots.len() * INFO_MAX);
    let mut at = out.len();
    for (_i, &s) in slots.iter().enumerate() {
        #[cfg(target_arch = "x86_64")]
        if let Some(c) = slots.get(_i + 8).and_then(|&n| cards.get(n)) {
            // SAFETY: a prefetch of a live reference; SSE is part of x86_64
            unsafe { std::arch::x86_64::_mm_prefetch::<{ std::arch::x86_64::_MM_HINT_T0 }>((c as *const InfoCard).cast()) };
        }
        let c = &cards[s];
        // SAFETY: `reserve` made room for INFO_MAX bytes per slot and `at` grows by at most INFO_MAX per slot
        // (`len` <= INFO_MAX: `new` copies into the array), so every write ends inside the capacity
        unsafe { std::ptr::copy_nonoverlapping(c.frame.as_ptr(), out.as_mut_ptr().add(at), INFO_MAX) };
        at += c.len as usize;
    }
    // SAFETY: every byte below `at` was written above and `at` is within the capacity
    unsafe { out.set_len(at) };
}

/// Caller keeps `ids.len() <= 320`.
pub fn leave(out: &mut Vec<u8>, tick: u32, ids: &[u32]) {
    let at = begin(out, p::S_LEAVE);
    out.u32(tick).u16(ids.len() as u16);
    for &id in ids {
        out.u32(id);
    }
    end(out, at);
}

pub fn result(out: &mut Vec<u8>, seq: u32, outcome: u16, balance: u64) {
    let at = begin(out, p::S_RESULT);
    out.u32(seq).u16(outcome).u64(balance);
    end(out, at);
}

pub fn hotspot(out: &mut Vec<u8>, tick: u32, x: f32, y: f32, r: f32) {
    let at = begin(out, p::S_HOTSPOT);
    out.u32(tick).f32(x).f32(y).f32(r);
    end(out, at);
}

pub fn tick_end(out: &mut Vec<u8>, tick: u32, last_move_seq: u32, x: f32, y: f32, flags: u8, layer: u8) {
    let at = begin(out, p::S_TICK_END);
    out.u32(tick).u32(last_move_seq).f32(x).f32(y).u8(flags).u8(layer);
    end(out, at);
}

pub fn reject(out: &mut Vec<u8>, op: u8, reason: u8) {
    let at = begin(out, p::S_REJECT);
    out.u8(op).u8(reason);
    end(out, at);
}

/// Writes the STATE header with the length of the whole frame: the caller appends exactly `n` records from `record()`.
pub fn state_header(out: &mut Vec<u8>, tick: u32, n: u16) {
    debug_assert!(n as usize <= p::STATE_MAX_RECORDS);
    let at = begin(out, p::S_STATE);
    out.u32(tick).u16(n);
    end(out, at);
    let len = (1 + 4 + 2 + p::STATE_RECORD * n as usize) as u16;
    out[at..at + 2].copy_from_slice(&len.to_le_bytes());
}

pub fn record(id: u32, x: f32, y: f32, flags: u8) -> [u8; 13] {
    let mut r = [0u8; 13];
    r[0..4].copy_from_slice(&id.to_le_bytes());
    r[4..8].copy_from_slice(&x.to_le_bytes());
    r[8..12].copy_from_slice(&y.to_le_bytes());
    r[12] = flags;
    r
}

#[cfg(test)]
mod tests {
    use super::*;
    use tide::proto::Rd;

    fn frame(op: u8, payload: &[u8]) -> Vec<u8> {
        let mut v = ((payload.len() + 1) as u16).to_le_bytes().to_vec();
        v.push(op);
        v.extend_from_slice(payload);
        v
    }

    fn bad(body: &[u8]) -> Malformed {
        let mut calls = 0;
        let r = parse_frames(body, |_| calls += 1);
        assert_eq!(calls, 0, "callback must not run");
        r.unwrap_err()
    }

    /// Stored cards give the same bytes as `info`, at every name length, after bytes already in the buffer.
    #[test]
    fn infos_match_info() {
        let names: Vec<String> = (0..=16).map(|n| "abcdefghijklmnop"[..n].to_string()).collect();
        let cards: Vec<InfoCard> = names.iter().enumerate().map(|(i, n)| InfoCard::new(u32::MAX - i as u32, n)).collect();
        for slots in [vec![], vec![16], (0..17).rev().collect::<Vec<_>>(), (0..500).map(|i| i * 7 % 17).collect()] {
            let (mut a, mut b) = (vec![9u8; 5], vec![9u8; 5]);
            slots.iter().for_each(|&s| info(&mut a, u32::MAX - s as u32, &names[s]));
            infos(&mut b, &cards, &slots);
            assert_eq!(a, b);
        }
    }

    #[test]
    fn zero_len_frame() {
        assert_eq!(bad(&[0, 0]), Malformed::ZeroLen);
    }
    #[test]
    fn len_past_end() {
        assert_eq!(bad(&[9, 0, 3, 1, 0, 0, 0]), Malformed::Truncated);
    }
    #[test]
    fn one_trailing_byte() {
        let mut b = frame(3, &[1, 0, 0, 0]);
        b.push(7);
        assert_eq!(bad(&b), Malformed::Truncated);
    }
    #[test]
    fn opcode_0x05() {
        assert_eq!(bad(&frame(5, &[])), Malformed::UnknownCore(5));
    }
    #[test]
    fn server_opcode_from_client() {
        assert_eq!(bad(&frame(0x81, &[0; 4])), Malformed::UnknownCore(0x81));
    }
    #[test]
    fn move_11_and_13() {
        assert_eq!(bad(&frame(2, &[0; 11])), Malformed::BadLen(2));
        assert_eq!(bad(&frame(2, &[0; 13])), Malformed::BadLen(2));
    }
    #[test]
    fn use_3_and_5() {
        assert_eq!(bad(&frame(3, &[0; 3])), Malformed::BadLen(3));
        assert_eq!(bad(&frame(3, &[0; 5])), Malformed::BadLen(3));
    }
    #[test]
    fn layer_4_and_6() {
        assert_eq!(bad(&frame(4, &[0; 4])), Malformed::BadLen(4));
        assert_eq!(bad(&frame(4, &[0; 6])), Malformed::BadLen(4));
    }
    #[test]
    fn hello_str_len_mismatch() {
        assert_eq!(bad(&frame(1, &[3, b'a', b'b'])), Malformed::BadLen(1));
        assert_eq!(bad(&frame(1, &[1, b'a', b'b'])), Malformed::BadLen(1));
        assert_eq!(bad(&frame(1, &[])), Malformed::BadLen(1));
    }
    #[test]
    fn malformed_after_valid_delivers_nothing() {
        let mut b = frame(3, &[1, 0, 0, 0]);
        b.extend_from_slice(&[0, 0]);
        assert_eq!(bad(&b), Malformed::ZeroLen);
    }

    #[test]
    fn nonfinite_move_is_valid() {
        let mut p = 5u32.to_le_bytes().to_vec();
        p.extend_from_slice(&f32::NAN.to_le_bytes());
        p.extend_from_slice(&1.0f32.to_le_bytes());
        let mut got = vec![];
        let b = frame(2, &p);
        parse_frames(&b, |m| got.push(m)).unwrap();
        match got[0] {
            ClientMsg::Move { seq: 5, dx, dy } => assert!(dx.is_nan() && dy == 1.0),
            _ => panic!(),
        }
    }

    #[test]
    fn bad_ext_payloads_are_ignored() {
        let mut b = frame(0xB2, &[0; 3]);
        b.extend(frame(0xB3, &[0; 2]));
        b.extend(frame(0xC7, &[1, 2, 3]));
        let mut got = vec![];
        parse_frames(&b, |m| got.push(m)).unwrap();
        assert_eq!(got.len(), 3);
        assert!(got.iter().all(|m| matches!(m, ClientMsg::IgnoredExt)));
    }

    #[test]
    fn crown_parses_empty_payload_only() {
        let mut b = frame(0xB4, &[]);
        b.extend(frame(0xB4, &[1]));
        let mut got = vec![];
        parse_frames(&b, |m| got.push(m)).unwrap();
        assert_eq!(got.len(), 2);
        assert!(matches!(got[0], ClientMsg::Crown));
        assert!(matches!(got[1], ClientMsg::IgnoredExt));
    }

    #[test]
    fn resume_parses_8_byte_payload_only() {
        let mut b = frame(0xB5, &0x0102_0304_0506_0708u64.to_le_bytes());
        b.extend(frame(0xB5, &[0; 7]));
        b.extend(frame(0xB5, &[0; 9]));
        let mut got = vec![];
        parse_frames(&b, |m| got.push(m)).unwrap();
        assert!(matches!(got[0], ClientMsg::Resume(0x0102_0304_0506_0708)));
        assert!(got[1..].iter().all(|m| matches!(m, ClientMsg::IgnoredExt)));
    }

    #[test]
    fn ping_parses_1_byte_payload_only() {
        let mut b = frame(0xB6, &[4]);
        b.extend(frame(0xB6, &[]));
        b.extend(frame(0xB6, &[1, 2]));
        let mut got = vec![];
        parse_frames(&b, |m| got.push(m)).unwrap();
        assert!(matches!(got[0], ClientMsg::Ping(4)));
        assert!(got[1..].iter().all(|m| matches!(m, ClientMsg::IgnoredExt)));
    }

    #[test]
    fn aim_and_team_pick_parse() {
        let mut p = vec![];
        p.extend_from_slice(&(-120i16).to_le_bytes());
        p.extend_from_slice(&7i16.to_le_bytes());
        let mut b = frame(0xB2, &p);
        b.extend(frame(0xB3, &[2]));
        b.extend(frame(1, &[2, b'h', b'i']));
        b.extend(frame(4, &[9, 0, 0, 0, 3]));
        let mut got = vec![];
        parse_frames(&b, |m| got.push(m)).unwrap();
        assert!(matches!(got[0], ClientMsg::Aim { dx: -120, dy: 7 }));
        assert!(matches!(got[1], ClientMsg::TeamPick(2)));
        assert!(matches!(got[2], ClientMsg::Hello(b"hi")));
        assert!(matches!(got[3], ClientMsg::Layer { seq: 9, layer: 3 }));
    }

    #[test]
    fn tick_end_is_21_bytes() {
        let mut o = vec![];
        tick_end(&mut o, 1, 2, 3.0, 4.0, 5, 6);
        assert_eq!(o.len(), 21);
        assert_eq!(u16::from_le_bytes([o[0], o[1]]), 19);
        assert_eq!(o[2], 0x87);
    }

    #[test]
    fn record_layout() {
        let r = record(0x01020304, 1.5, -2.5, 9);
        assert_eq!(&r[0..4], &0x01020304u32.to_le_bytes());
        assert_eq!(&r[4..8], &1.5f32.to_le_bytes());
        assert_eq!(&r[8..12], &(-2.5f32).to_le_bytes());
        assert_eq!(r[12], 9);
    }

    /// Splits one frame, checks its opcode and returns a reader on the payload.
    fn open(o: &[u8], op: u8) -> Rd<'_> {
        assert_eq!(u16::from_le_bytes([o[0], o[1]]) as usize, o.len() - 2);
        assert_eq!(o[2], op);
        Rd::new(&o[3..])
    }

    #[test]
    fn writers_round_trip() {
        let mut o = vec![];
        welcome(&mut o, 7, 8, 1.0, 2.0, "bob");
        let mut r = open(&o, 0x81);
        assert_eq!((r.u32(), r.u32(), r.f32(), r.f32(), r.str()), (Some(7), Some(8), Some(1.0), Some(2.0), Some("bob")));
        assert!(r.done());

        o.clear();
        info(&mut o, 7, "bob");
        let mut r = open(&o, 0x84);
        assert_eq!((r.u32(), r.str()), (Some(7), Some("bob")));
        assert!(r.done());

        o.clear();
        leave(&mut o, 5, &[1, 2, 3]);
        let mut r = open(&o, 0x83);
        assert_eq!((r.u32(), r.u16()), (Some(5), Some(3)));
        assert_eq!((r.u32(), r.u32(), r.u32()), (Some(1), Some(2), Some(3)));
        assert!(r.done());

        o.clear();
        result(&mut o, 4, 2, 1 << 40);
        let mut r = open(&o, 0x85);
        assert_eq!((r.u32(), r.u16(), r.u64()), (Some(4), Some(2), Some(1 << 40)));
        assert!(r.done());

        o.clear();
        hotspot(&mut o, 9, 1.0, 2.0, 3.0);
        let mut r = open(&o, 0x86);
        assert_eq!((r.u32(), r.f32(), r.f32(), r.f32()), (Some(9), Some(1.0), Some(2.0), Some(3.0)));
        assert!(r.done());

        o.clear();
        tick_end(&mut o, 1, 2, 3.0, 4.0, 5, 6);
        let mut r = open(&o, 0x87);
        assert_eq!((r.u32(), r.u32(), r.f32(), r.f32(), r.u8(), r.u8()), (Some(1), Some(2), Some(3.0), Some(4.0), Some(5), Some(6)));
        assert!(r.done());

        o.clear();
        reject(&mut o, 3, 15);
        let mut r = open(&o, 0x88);
        assert_eq!((r.u8(), r.u8()), (Some(3), Some(15)));
        assert!(r.done());

        o.clear();
        state_header(&mut o, 11, 2);
        o.extend_from_slice(&record(1, 1.0, 2.0, 3));
        o.extend_from_slice(&record(2, 4.0, 5.0, 6));
        let mut r = open(&o, 0x82);
        assert_eq!((r.u32(), r.u16()), (Some(11), Some(2)));
        for (id, x, y, f) in [(1, 1.0, 2.0, 3), (2, 4.0, 5.0, 6)] {
            assert_eq!((r.u32(), r.f32(), r.f32(), r.u8()), (Some(id), Some(x), Some(y), Some(f)));
        }
        assert!(r.done());
    }
}
