use super::finish::{SEGMENT_COUNT_OFFSET, SEGMENT_INDEX_OFFSET};
use super::{DATAGRAM_BYTES, STATE_HEADER_BYTES};
use crate::net::protocol::*;

#[derive(Default)]
pub struct DecodedPacket {
    pub messages: Vec<(u32, Vec<u8>)>,
    pub records: Vec<[u8; RECORD_BYTES]>,
    pub tick_ends: usize,
}

pub fn decode(bytes: &[u8]) -> DecodedPacket {
    let mut decoded = DecodedPacket::default();
    let count = bytes.len().div_ceil(DATAGRAM_BYTES);
    for (index, datagram) in bytes.chunks(DATAGRAM_BYTES).enumerate() {
        assert_eq!(datagram[0], KIND_DATA);
        assert_eq!(datagram[SEGMENT_INDEX_OFFSET] as usize, index);
        assert_eq!(datagram[SEGMENT_COUNT_OFFSET] as usize, count);
        decoded.read_datagram(datagram);
    }
    decoded
}

impl DecodedPacket {
    fn read_datagram(&mut self, datagram: &[u8]) {
        let mut at = DATA_HEADER_BYTES;
        for _ in 0..u16_at(datagram, MESSAGE_COUNT_OFFSET) {
            let body_at = at + MESSAGE_HEADER_BYTES;
            let end = body_at + u16_at(datagram, at + 4) as usize;
            self.messages
                .push((u32_at(datagram, at), datagram[body_at..end].to_vec()));
            at = end;
        }
        while at + 2 <= datagram.len() && u16_at(datagram, at) != 0 {
            let end = at + 2 + u16_at(datagram, at) as usize;
            self.read_frame(&datagram[at..end]);
            at = end;
        }
        assert!(
            datagram[at..].iter().all(|&b| b == 0),
            "only zero padding may follow the frames"
        );
    }

    fn read_frame(&mut self, frame: &[u8]) {
        match frame[2] {
            OP_STATE => {
                let (records, rest) = frame[STATE_HEADER_BYTES..].as_chunks();
                assert_eq!((records.len(), rest.len()), (u16_at(frame, 7) as usize, 0));
                self.records.extend(records);
            }
            OP_TICK_END => self.tick_ends += 1,
            other => panic!("frame {other:x} must be sent reliably"),
        }
    }
}
