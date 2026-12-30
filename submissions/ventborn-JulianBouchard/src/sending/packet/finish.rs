use super::{TickPacket, RECORDS_OFFSET, RECORD_AREA_BYTES, STATE_HEADER_BYTES};
use crate::net::protocol::{DATA_HEADER_BYTES, KIND_DATA, MESSAGE_COUNT_OFFSET, OP_STATE, OP_TICK_END, RECORD_BYTES};

pub(super) const TICK_END_BYTES: usize = 21;
pub(super) const SEGMENT_INDEX_OFFSET: usize = 17;
pub(super) const SEGMENT_COUNT_OFFSET: usize = 18;

#[cfg_attr(test, derive(Default))]
pub struct TickSummary {
    pub session: u32,
    pub next_seq_from_client: u32,
    pub tick: u32,
    pub next_seq_to_client: u32,
    pub move_seq: u32,
    pub position: (f32, f32),
    pub flags: u8,
    pub layer: u8,
}

impl TickPacket {
    pub fn finish(&mut self, summary: &TickSummary, table_records: &[u8]) {
        self.list_written_bytes();
        self.grow_buffer();
        self.move_last_records_after_messages(summary.tick, table_records);
        self.write_state_headers(summary.tick);
        self.add_tick_end(summary);
        self.write_data_headers(summary);
    }

    fn move_last_records_after_messages(&mut self, tick: u32, table_records: &[u8]) {
        let room = self.reliable_room().saturating_sub(STATE_HEADER_BYTES) / RECORD_BYTES * RECORD_BYTES;
        let state_at = self.reliable_end;
        let records_at = state_at + STATE_HEADER_BYTES;
        let mut moved = 0;
        while moved < room && !self.record_datagrams.is_empty() {
            let in_last_datagram = RECORD_AREA_BYTES - self.record_room;
            let length = in_last_datagram.min(room - moved);
            self.move_last_records(length, records_at + moved, table_records);
            moved += length;
            self.record_room += length;
            if length == in_last_datagram {
                self.record_datagrams.pop();
                self.shorten_last_piece(RECORDS_OFFSET);
                self.record_room = 0;
            }
        }
        if moved > 0 {
            self.write_state_header(state_at, moved, tick);
            self.reliable_end = records_at + moved;
        }
    }

    fn move_last_records(&mut self, mut left: usize, mut to: usize, table_records: &[u8]) {
        while left > 0 {
            let last = self.pieces[self.pieces.len() - 1];
            let length = left.min(last.length);
            let from = last.start + last.length - length;
            if last.in_table {
                self.buffer[to..to + length].copy_from_slice(&table_records[from..from + length]);
            } else {
                self.buffer.copy_within(from..from + length, to);
            }
            self.shorten_last_piece(length);
            left -= length;
            to += length;
        }
    }

    fn shorten_last_piece(&mut self, length: usize) {
        let last = self.pieces.last_mut().unwrap();
        last.length -= length;
        if last.length == 0 {
            self.pieces.pop();
        }
    }

    fn write_state_headers(&mut self, tick: u32) {
        for i in 0..self.record_datagrams.len() {
            let is_last = i + 1 == self.record_datagrams.len();
            let record_bytes = RECORD_AREA_BYTES - if is_last { self.record_room } else { 0 };
            let start = self.record_datagrams[i];
            self.buffer[start + MESSAGE_COUNT_OFFSET..][..2].fill(0);
            self.write_state_header(start + DATA_HEADER_BYTES, record_bytes, tick);
        }
    }

    fn write_state_header(&mut self, at: usize, record_bytes: usize, tick: u32) {
        let header = &mut self.buffer[at..at + STATE_HEADER_BYTES];
        header[..2].copy_from_slice(&((STATE_HEADER_BYTES - 2 + record_bytes) as u16).to_le_bytes());
        header[2] = OP_STATE;
        header[3..7].copy_from_slice(&tick.to_le_bytes());
        header[7..].copy_from_slice(&((record_bytes / RECORD_BYTES) as u16).to_le_bytes());
    }

    fn add_tick_end(&mut self, summary: &TickSummary) {
        if self.record_datagrams.is_empty() && self.reliable_room() >= TICK_END_BYTES {
            self.write_tick_end(self.reliable_end, summary);
            let length = self.reliable_end + TICK_END_BYTES - self.last_reliable_datagram();
            self.pieces.last_mut().unwrap().length = length;
            return;
        }
        self.pad_reliable_datagram();
        self.unlisted_from = self.used;
        if self.record_datagrams.is_empty() || self.record_room < TICK_END_BYTES {
            let padding = if self.record_datagrams.is_empty() {
                0
            } else {
                self.record_room
            };
            self.buffer[self.used..][..padding + DATA_HEADER_BYTES].fill(0);
            self.record_datagrams.push(self.used + padding);
            self.used += padding + DATA_HEADER_BYTES;
        }
        self.write_tick_end(self.used, summary);
        self.used += TICK_END_BYTES;
        self.list_written_bytes();
    }

    fn write_tick_end(&mut self, at: usize, summary: &TickSummary) {
        let (x, y) = summary.position;
        let frame = &mut self.buffer[at..][..TICK_END_BYTES];
        frame[..3].copy_from_slice(&[TICK_END_BYTES as u8 - 2, 0, OP_TICK_END]);
        write_u32s(
            &mut frame[3..],
            [summary.tick, summary.move_seq, x.to_bits(), y.to_bits()],
        );
        frame[19] = summary.flags;
        frame[20] = summary.layer;
    }

    fn write_data_headers(&mut self, summary: &TickSummary) {
        let count = self.reliable_datagrams.len() + self.record_datagrams.len();
        for (index, &start) in self.reliable_datagrams.iter().chain(&self.record_datagrams).enumerate() {
            let header = &mut self.buffer[start..][..MESSAGE_COUNT_OFFSET];
            header[0] = KIND_DATA;
            write_u32s(
                &mut header[1..],
                [
                    summary.session,
                    summary.next_seq_from_client,
                    summary.tick,
                    summary.next_seq_to_client,
                ],
            );
            header[SEGMENT_INDEX_OFFSET] = index as u8;
            header[SEGMENT_COUNT_OFFSET] = count as u8;
        }
    }
}

#[inline(always)]
fn write_u32s(out: &mut [u8], values: [u32; 4]) {
    for (i, value) in values.into_iter().enumerate() {
        out[4 * i..][..4].copy_from_slice(&value.to_le_bytes());
    }
}
