//! Gate 4.1 malformed-frame audit (Step 04): every case the bots
//! never send, asserted explicitly against `parse_client` /
//! `for_each_frame`. `parse_client` returning `None` is the signal
//! both transports use to drop the connection (TCP in `net.rs`,
//! UDP `deliver` in `udp/session.rs`, which then closes the session
//! and sends `K_BYE`).

use super::*;

fn move_payload(dx: f32, dy: f32) -> Vec<u8> {
    let mut p = 7u32.to_le_bytes().to_vec();
    p.extend_from_slice(&dx.to_le_bytes());
    p.extend_from_slice(&dy.to_le_bytes());
    p
}

#[test]
fn unknown_core_opcodes_below_ext_are_malformed() {
    for op in [0x00u8, 0x05, 0x7F, 0x9F] {
        assert!(parse_client(op, &[1, 2, 3, 4]).is_none(), "opcode {op:#04x} must be malformed");
        assert!(parse_client(op, &[]).is_none(), "opcode {op:#04x} empty must be malformed");
    }
}

#[test]
fn unknown_extension_opcodes_are_accepted_as_ext() {
    for op in [EXT_FIRST, 0xB7, 0xFF] {
        assert!(matches!(parse_client(op, &[9, 9, 9]), Some(CMsg::Ext)), "opcode {op:#04x} must be Ext");
        assert!(matches!(parse_client(op, &[]), Some(CMsg::Ext)), "opcode {op:#04x} empty must be Ext");
    }
}

#[test]
fn short_and_trailing_payloads_are_malformed() {
    // C_MOVE needs exactly 12 bytes (u32 seq + f32 dx + f32 dy).
    assert!(parse_client(C_MOVE, &move_payload(1.0, 0.0)[..8]).is_none(), "short C_MOVE");
    assert!(parse_client(C_MOVE, &move_payload(1.0, 0.0)[..11]).is_none(), "short C_MOVE");
    let mut trailing = move_payload(1.0, 0.0);
    trailing.push(0);
    assert!(parse_client(C_MOVE, &trailing).is_none(), "trailing byte on C_MOVE");
    assert!(matches!(parse_client(C_MOVE, &move_payload(1.0, -2.0)), Some(CMsg::Move { seq: 7, .. })));
    // C_USE needs exactly 4 bytes.
    assert!(parse_client(C_USE, &[1, 2, 3]).is_none(), "short C_USE");
    assert!(parse_client(C_USE, &[1, 2, 3, 4, 5]).is_none(), "trailing byte on C_USE (5 bytes)");
    assert!(matches!(parse_client(C_USE, &[1, 2, 3, 4]), Some(CMsg::Use { seq: _ })));
    // C_LAYER needs exactly 5 bytes.
    assert!(parse_client(C_LAYER, &[1, 2, 3, 4]).is_none(), "short C_LAYER");
    assert!(parse_client(C_LAYER, &[1, 2, 3, 4, 1, 9]).is_none(), "trailing byte on C_LAYER");
    // Truncated HELLO string / invalid UTF-8.
    assert!(parse_client(C_HELLO, &[5, b'a', b'b']).is_none(), "short HELLO");
    assert!(parse_client(C_HELLO, &[1, 0xFF]).is_none(), "non-UTF8 HELLO");
}

#[test]
fn non_finite_floats_are_malformed() {
    for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        assert!(parse_client(C_MOVE, &move_payload(bad, 0.0)).is_none(), "C_MOVE dx={bad}");
        assert!(parse_client(C_MOVE, &move_payload(0.0, bad)).is_none(), "C_MOVE dy={bad}");
        let mut cast = bad.to_le_bytes().to_vec();
        cast.extend_from_slice(&0.0f32.to_le_bytes());
        assert!(parse_client(C_CAST, &cast).is_none(), "C_CAST x={bad}");
        let mut cast_y = 0.0f32.to_le_bytes().to_vec();
        cast_y.extend_from_slice(&bad.to_le_bytes());
        assert!(parse_client(C_CAST, &cast_y).is_none(), "C_CAST y={bad}");
    }
    // Finite extremes are fine.
    assert!(parse_client(C_MOVE, &move_payload(f32::MAX, f32::MIN)).is_some());
}

#[test]
fn zero_length_frame_is_an_error() {
    assert_eq!(for_each_frame(&[0, 0], |_, _| true), Err(()), "len==0 frame must error");
    assert_eq!(for_each_frame(&[0, 0, C_MOVE], |_, _| true), Err(()));
    // A valid frame followed by a zero-length frame errors too.
    let mut buf = vec![5, 0, C_USE, 1, 2, 3, 4, 0, 0];
    let mut seen = 0;
    assert_eq!(for_each_frame(&buf, |_, _| { seen += 1; true }), Err(()));
    assert_eq!(seen, 1, "first frame delivered before the bad one");
    buf.truncate(7);
    assert_eq!(for_each_frame(&buf, |_, _| true), Ok(7));
    // Incomplete frame: Ok(consumed so far), callback not called.
    let mut called = false;
    assert_eq!(for_each_frame(&[10, 0, C_USE, 1], |_, _| { called = true; true }), Ok(0));
    assert!(!called);
}
