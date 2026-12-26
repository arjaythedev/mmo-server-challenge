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
fn queued_frames_counts_frames_not_bundled_chunks() {
    let mut c = ClientConn::new(3);
    let mut buf = Vec::new();
    for _ in 0..120 {
        buf.extend(frame(0xa2, 3)); // tiny frames bundle into few chunks
    }
    c.queue(&buf);
    assert_eq!(c.queued_frames(), 120);
    assert!(c.queued() < 120, "chunks bundle frames: queued={}", c.queued());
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
    // Incomplete tick 8 is discarded on rollover, never replayed.
    assert_eq!(s, b);
    assert_eq!(c.partial_ticks, 1);
}

#[test]
fn missing_segment_tick_does_not_resurrect_after_newer_leave() {
    let mut c = ClientConn::new(1);
    c.phase = Phase::Open { session: 5 };
    c.recv_next = 2; // WELCOME/reliable seq 1 already in
    let seg = |tick: u32, i: u8, n: u8, body: &[u8]| {
        let mut d = Vec::new();
        put_data_header(&mut d, 5, 1, tick, 2, i, n);
        d.extend_from_slice(body);
        d
    };
    let seg_rel = |tick: u32, seq: u32, body: &[u8], unrel: &[u8]| {
        let mut d = Vec::new();
        let at = put_data_header(&mut d, 5, 1, tick, seq + 1, 0, 1);
        put_rel(&mut d, seq, body);
        set_nrel(&mut d, at, 1);
        d.extend_from_slice(unrel);
        d
    };
    // Tick T=10: STATE segment 0 (containing Q) arrives, segment 1 missing.
    let state_t = frame(crate::proto::S_STATE, 24);
    let mut s = Vec::new();
    c.on_datagram(&seg(10, 0, 2, &state_t), &mut s);
    assert!(s.is_empty());
    // Tick T+1=11: LEAVE(Q) reliable (seq 2) + its own complete snapshot.
    let leave = frame(crate::proto::S_LEAVE, 6);
    let state_t1 = frame(crate::proto::S_TICK_END, 17);
    c.on_datagram(&seg_rel(11, 2, &leave, &state_t1), &mut s);
    let mut want = leave.clone();
    want.extend(&state_t1);
    assert_eq!(s, want, "stale tick-10 STATE must not follow the tick-11 LEAVE");
    // The missing tick-10 segment arriving late is stale-dropped.
    s.clear();
    c.on_datagram(&seg(10, 1, 2, &state_t), &mut s);
    assert!(s.is_empty());
    assert!(c.dropped_stale >= 1 && c.partial_ticks >= 1);
}
