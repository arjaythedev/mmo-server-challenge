// The zero-copy span datagram: byte-exact wire test. Builds the datagram
// exactly as send_tick's span path does and asserts the bot-side parse
// accepts it (the parse_data + the for_each_frame walk).
use tide::udp::{parse_data, put_data_header};
use tide::proto::{S_STATE, for_each_frame};

#[test]
fn span_datagram_parses() {
    let mut d = Vec::new();
    put_data_header(&mut d, 7, 3, 2717, 1, 2, 6);
    let cnt = 105u16;
    let frame_len = (7 + cnt as usize * 13) as u16;
    d.extend_from_slice(&frame_len.to_le_bytes());
    d.push(S_STATE);
    d.extend_from_slice(&2717u32.to_le_bytes());
    d.extend_from_slice(&cnt.to_le_bytes());
    for i in 0..cnt {
        let mut r = [0u8; 13];
        r[0..4].copy_from_slice(&(1000u32 + i as u32).to_le_bytes());
        d.extend_from_slice(&r);
    }
    assert_eq!(d.len(), 30 + cnt as usize * 13);
    let data = parse_data(&d).expect("the span datagram parses");
    assert_eq!(data.seg, 2);
    assert_eq!(data.nseg, 6);
    assert!(data.rel.is_empty(), "no reliable frames in a span datagram");
    assert_eq!(data.unrel.len(), 9 + cnt as usize * 13);
    // the frame walk: one STATE frame, the payload = the tick + the count
    let mut ops = Vec::new();
    for_each_frame(data.unrel, |op, payload| {
        ops.push(op);
        if op == S_STATE {
            let tick = u32::from_le_bytes(payload[0..4].try_into().unwrap());
            let n = u16::from_le_bytes(payload[4..6].try_into().unwrap()) as usize;
            assert_eq!(tick, 2717);
            assert_eq!(n, cnt as usize);
            assert_eq!(payload.len(), 6 + n * 13, "the STATE length must match n records");
        }
        true
    })
    .expect("the frames walk clean");
    assert_eq!(ops.len(), 1);
}
