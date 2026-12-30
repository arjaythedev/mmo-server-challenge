#[cfg(test)]
pub mod decoder;
mod finish;
mod pending;
#[cfg(test)]
mod tests;

pub use finish::TickSummary;
pub use pending::{PendingPackets, Piece};

use crate::net::protocol::{u16_at, DATA_HEADER_BYTES, MESSAGE_COUNT_OFFSET, MESSAGE_HEADER_BYTES, RECORD_BYTES};
use std::ops::Range;

const STATE_HEADER_BYTES: usize = 9;
const RECORDS_PER_DATAGRAM: usize = 105;
const RECORDS_OFFSET: usize = DATA_HEADER_BYTES + STATE_HEADER_BYTES;
const RECORD_AREA_BYTES: usize = RECORDS_PER_DATAGRAM * RECORD_BYTES;
pub const DATAGRAM_BYTES: usize = RECORDS_OFFSET + RECORD_AREA_BYTES;
const CACHE_LINE: usize = 64;

pub const RECORDS_PER_BLOCK: usize = 16;
const COPY_BYTES: usize = 16;
const BLOCK_BYTES: usize = RECORDS_PER_BLOCK * RECORD_BYTES;
const PADDED_BLOCK_BYTES: usize = BLOCK_BYTES + COPY_BYTES;
type PaddedBlock = [u8; PADDED_BLOCK_BYTES];
const ALL_SELECTED: u16 = u16::MAX;

#[derive(Default)]
pub struct TickPacket {
    buffer: Vec<u8>,
    used: usize,
    pieces: Vec<Piece>,
    first_piece: usize,
    unlisted_from: usize,
    reliable_datagrams: Vec<usize>,
    reliable_end: usize,
    record_datagrams: Vec<usize>,
    record_room: usize,
}

impl TickPacket {
    pub fn begin(&mut self) {
        let start = self.used.next_multiple_of(CACHE_LINE);
        self.first_piece = self.pieces.len();
        self.record_room = 0;
        self.used = start + DATAGRAM_BYTES;
        self.unlisted_from = self.used;
        self.reliable_end = start + DATA_HEADER_BYTES;
        self.record_datagrams.clear();
        self.reliable_datagrams.clear();
        self.reliable_datagrams.push(start);
        self.pieces.push(Piece {
            in_table: false,
            start,
            length: DATAGRAM_BYTES,
        });
        self.grow_buffer();
        self.buffer[start + MESSAGE_COUNT_OFFSET..][..2].fill(0);
    }

    fn grow_buffer(&mut self) {
        let needed = self.used + 2 * DATAGRAM_BYTES + PADDED_BLOCK_BYTES;
        if self.buffer.len() < needed {
            self.buffer.resize(needed * 2, 0);
        }
    }

    #[inline]
    pub fn copy_records(&mut self, block: &PaddedBlock, selected: u16) {
        if self.record_room >= PADDED_BLOCK_BYTES {
            let out = (&mut self.buffer[self.used..][..PADDED_BLOCK_BYTES])
                .try_into()
                .unwrap();
            let length = copy_selected(block, selected, out);
            self.used += length;
            self.record_room -= length;
        } else {
            self.copy_records_across_datagrams(block, selected);
        }
    }

    #[inline(never)]
    fn copy_records_across_datagrams(&mut self, block: &PaddedBlock, selected: u16) {
        let mut records = [0; PADDED_BLOCK_BYTES];
        let length = copy_selected(block, selected, &mut records);
        let mut rest = &records[..length];
        while !rest.is_empty() {
            if self.record_room == 0 {
                self.start_record_datagram();
            }
            let (now, later) = rest.split_at(rest.len().min(self.record_room));
            self.buffer[self.used..][..now.len()].copy_from_slice(now);
            self.used += now.len();
            self.record_room -= now.len();
            rest = later;
        }
    }

    pub fn add_shared_records(&mut self, records: Range<usize>) {
        let (mut start, end) = (records.start * RECORD_BYTES, records.end * RECORD_BYTES);
        while start < end {
            if self.record_room == 0 {
                self.start_record_datagram();
            }
            let length = (end - start).min(self.record_room);
            self.list_written_bytes();
            self.pieces.push(Piece {
                in_table: true,
                start,
                length,
            });
            self.record_room -= length;
            start += length;
        }
    }

    fn start_record_datagram(&mut self) {
        self.grow_buffer();
        self.record_datagrams.push(self.used);
        self.used += RECORDS_OFFSET;
        self.record_room = RECORD_AREA_BYTES;
    }

    fn list_written_bytes(&mut self) {
        if self.used > self.unlisted_from {
            self.pieces.push(Piece {
                in_table: false,
                start: self.unlisted_from,
                length: self.used - self.unlisted_from,
            });
        }
        self.unlisted_from = self.used;
    }

    pub fn add_reliable_message(&mut self, seq: u32, body: &[u8]) {
        if self.reliable_room() < MESSAGE_HEADER_BYTES + body.len() {
            self.start_reliable_datagram();
        }
        self.append_reliable(&seq.to_le_bytes());
        self.append_reliable(&(body.len() as u16).to_le_bytes());
        self.append_reliable(body);
        let count_at = self.last_reliable_datagram() + MESSAGE_COUNT_OFFSET;
        let count = u16_at(&self.buffer, count_at) + 1;
        self.buffer[count_at..count_at + 2].copy_from_slice(&count.to_le_bytes());
    }

    fn start_reliable_datagram(&mut self) {
        self.list_written_bytes();
        self.pad_reliable_datagram();
        self.grow_buffer();
        let start = self.used;
        let after_reliable_pieces = self.first_piece + self.reliable_datagrams.len();
        self.pieces.insert(
            after_reliable_pieces,
            Piece {
                in_table: false,
                start,
                length: DATAGRAM_BYTES,
            },
        );
        self.reliable_datagrams.push(start);
        self.used += DATAGRAM_BYTES;
        self.unlisted_from = self.used;
        self.reliable_end = start + DATA_HEADER_BYTES;
        self.buffer[start + MESSAGE_COUNT_OFFSET..][..2].fill(0);
    }

    fn last_reliable_datagram(&self) -> usize {
        self.reliable_datagrams[self.reliable_datagrams.len() - 1]
    }

    fn reliable_room(&self) -> usize {
        self.last_reliable_datagram() + DATAGRAM_BYTES - self.reliable_end
    }

    fn pad_reliable_datagram(&mut self) {
        let room = self.reliable_room();
        self.buffer[self.reliable_end..][..room].fill(0);
    }

    fn append_reliable(&mut self, bytes: &[u8]) {
        self.buffer[self.reliable_end..][..bytes.len()].copy_from_slice(bytes);
        self.reliable_end += bytes.len();
    }

    pub fn length(&self) -> usize {
        self.pieces[self.first_piece..].iter().map(|piece| piece.length).sum()
    }

    pub fn pieces(&self) -> Range<usize> {
        self.first_piece..self.pieces.len()
    }

    pub fn pending<'a>(&'a self, table_records: &'a [u8]) -> PendingPackets<'a> {
        PendingPackets::new(&self.buffer, table_records, &self.pieces)
    }

    pub fn buffered_bytes(&self) -> usize {
        self.used
    }

    pub fn clear(&mut self) {
        self.used = 0;
        self.pieces.clear();
    }
}

#[inline(always)]
fn copy_selected(block: &PaddedBlock, selected: u16, out: &mut PaddedBlock) -> usize {
    if selected == ALL_SELECTED {
        *out = *block;
        return BLOCK_BYTES;
    }
    let mut length = 0;
    for i in 0..RECORDS_PER_BLOCK {
        out[length..length + COPY_BYTES].copy_from_slice(&block[i * RECORD_BYTES..i * RECORD_BYTES + COPY_BYTES]);
        length += (selected >> i & 1) as usize * RECORD_BYTES;
    }
    length
}
