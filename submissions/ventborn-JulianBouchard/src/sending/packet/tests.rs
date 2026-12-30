use super::decoder::decode;
use super::finish::TICK_END_BYTES;
use super::*;
use crate::game::rng::Rng;
use crate::net::protocol::u32_at;
use crate::net::server_frames::player_record;

fn table_of(count: u32) -> Vec<u8> {
    (0..count).flat_map(|id| player_record(id, (1.0, 2.0), 0)).collect()
}

fn block_at(table: &[u8], first_record: usize) -> &PaddedBlock {
    table[first_record * RECORD_BYTES..].first_chunk().unwrap()
}

fn copy_range(packet: &mut TickPacket, table: &[u8], records: Range<usize>) {
    for first in records.clone().step_by(RECORDS_PER_BLOCK) {
        let selected = (0..RECORDS_PER_BLOCK).fold(0, |mask, i| mask | (((first + i < records.end) as u16) << i));
        packet.copy_records(block_at(table, first), selected);
    }
}

fn add_records(packet: &mut TickPacket, table: &[u8], count: usize, shared: Range<usize>) {
    let shared = shared.start.min(count)..shared.end.min(count);
    copy_range(packet, table, 0..shared.start);
    packet.add_shared_records(shared.clone());
    copy_range(packet, table, shared.end..count);
}

#[test]
fn any_mix_of_messages_and_records_fits_equal_datagrams_and_loses_nothing() {
    let table = table_of(900);
    let mut packet = TickPacket::default();
    let message_lengths = [
        vec![],
        vec![1300, 1300, 20],
        vec![700, 700],
        vec![1300; 9],
        vec![1352],
        vec![1330],
        vec![1365],
        vec![40],
    ];
    let record_counts = [
        0, 1, 3, 40, 100, 101, 102, 103, 104, 105, 106, 110, 208, 209, 210, 211, 777,
    ];
    let shared_ranges = [0..0, 0..900, 5..6, 40..300, 100..105, 105..210, 90..777];
    let mut earlier: Vec<(Vec<u8>, Range<usize>)> = vec![];
    for lengths in &message_lengths {
        for count in record_counts {
            let shared = shared_ranges[earlier.len() % shared_ranges.len()].clone();
            packet.begin();
            add_records(&mut packet, &table, count, shared);
            for (seq, &length) in lengths.iter().enumerate() {
                packet.add_reliable_message(seq as u32, &vec![7; length]);
            }
            packet.finish(&TickSummary::default(), &table);

            let bytes = packet.pending(&table).to_bytes(packet.pieces());
            let mut decoded = decode(&bytes);
            let received_lengths: Vec<usize> = decoded.messages.iter().map(|(_, body)| body.len()).collect();
            assert_eq!(received_lengths, *lengths);
            decoded.records.sort_unstable_by_key(|record| u32_at(record, 0));
            assert_eq!(
                decoded.records.as_flattened(),
                &table[..count * RECORD_BYTES],
                "{count} records"
            );
            assert_eq!(decoded.tick_ends, 1);

            let message_bytes: usize = lengths.iter().map(|length| length + MESSAGE_HEADER_BYTES).sum();
            let content = message_bytes + count * RECORD_BYTES + TICK_END_BYTES;
            let most_datagrams = content / RECORD_AREA_BYTES + 2 + lengths.len();
            assert!(
                bytes.len().div_ceil(DATAGRAM_BYTES) <= most_datagrams,
                "too many datagrams"
            );
            earlier.push((bytes, packet.pieces()));
        }
    }
    for (bytes, pieces) in earlier {
        let unchanged = packet.pending(&table).to_bytes(pieces) == bytes;
        assert!(unchanged, "a later packet touched an earlier one");
    }
}

#[test]
fn exactly_the_selected_records_are_copied() {
    let table = table_of(400);
    let (mut packet, mut rng) = (TickPacket::default(), Rng(3));
    for _ in 0..300 {
        let mut expected = vec![];
        packet.begin();
        for first in (0..384).step_by(RECORDS_PER_BLOCK) {
            let mut selected = 0;
            for i in 0..RECORDS_PER_BLOCK {
                if rng.next_u64() % 3 > 0 {
                    selected |= 1 << i;
                    expected.push((first + i) as u32);
                }
            }
            packet.copy_records(block_at(&table, first), selected);
        }
        packet.finish(&TickSummary::default(), &table);
        let decoded = decode(&packet.pending(&table).to_bytes(packet.pieces()));
        let mut ids: Vec<u32> = decoded.records.iter().map(|record| u32_at(record, 0)).collect();
        ids.sort_unstable();
        assert_eq!(ids, expected);
    }
}
