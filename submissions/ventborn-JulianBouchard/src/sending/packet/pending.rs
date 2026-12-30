use std::ops::Range;

#[derive(Clone, Copy)]
pub struct Piece {
    pub in_table: bool,
    pub start: usize,
    pub length: usize,
}

pub struct PendingPackets<'a> {
    buffer: &'a [u8],
    table_records: &'a [u8],
    pieces: &'a [Piece],
}

impl<'a> PendingPackets<'a> {
    pub fn new(buffer: &'a [u8], table_records: &'a [u8], pieces: &'a [Piece]) -> PendingPackets<'a> {
        PendingPackets {
            buffer,
            table_records,
            pieces,
        }
    }

    pub fn slices(&self, pieces: Range<usize>) -> impl Iterator<Item = &'a [u8]> + use<'a> {
        let (buffer, table_records) = (self.buffer, self.table_records);
        self.pieces[pieces].iter().map(move |piece| {
            let source = if piece.in_table { table_records } else { buffer };
            &source[piece.start..piece.start + piece.length]
        })
    }

    #[cfg(any(test, not(target_os = "linux")))]
    pub fn to_bytes(&self, pieces: Range<usize>) -> Vec<u8> {
        self.slices(pieces).collect::<Vec<_>>().concat()
    }
}
