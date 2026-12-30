use super::packet::TickPacket;
use crate::net::protocol::{u16_at, MAX_MESSAGE_BYTES};
use std::collections::VecDeque;

const RESEND_AFTER_TICKS: u32 = 6;
const MAX_BACKLOG_BYTES: usize = 512 * 1024;
const MAX_IDLE_CAPACITY: usize = 16 * 1024;

struct Message {
    length: u16,
    last_sent: Option<u32>,
}

#[derive(Clone, Copy)]
pub struct ReliableBytes {
    pub new: u64,
    pub repeated: u64,
}

pub struct Outbox {
    pub frames: Vec<u8>,
    bytes_in_messages: usize,
    unacknowledged: VecDeque<Message>,
    next_seq: u32,
}

impl Outbox {
    pub fn new() -> Outbox {
        Outbox {
            frames: vec![],
            bytes_in_messages: 0,
            unacknowledged: VecDeque::new(),
            next_seq: 1,
        }
    }

    pub fn is_overflowing(&self) -> bool {
        self.frames.len() > MAX_BACKLOG_BYTES
    }

    pub fn next_seq(&self) -> u32 {
        self.next_seq
    }

    fn first_unacknowledged_seq(&self) -> u32 {
        self.next_seq - self.unacknowledged.len() as u32
    }

    pub fn drop_acknowledged(&mut self, next_seq_to_client: u32) {
        let mut dropped = 0;
        while !self.unacknowledged.is_empty() && self.first_unacknowledged_seq() < next_seq_to_client {
            dropped += self.unacknowledged.pop_front().unwrap().length as usize;
        }
        if dropped == self.frames.len() {
            self.frames.clear();
            if self.frames.capacity() > MAX_IDLE_CAPACITY {
                self.frames = vec![];
            }
        } else if dropped > 0 {
            self.frames.drain(..dropped);
        }
        self.bytes_in_messages -= dropped;
    }

    pub fn split_new_frames_into_messages(&mut self) {
        let mut new_frames = &self.frames[self.bytes_in_messages..];
        while !new_frames.is_empty() {
            let length = length_of_next_message(new_frames);
            self.unacknowledged.push_back(Message {
                length: length as u16,
                last_sent: None,
            });
            self.next_seq += 1;
            new_frames = &new_frames[length..];
        }
        self.bytes_in_messages = self.frames.len();
    }

    pub fn write_due_messages(&mut self, tick: u32, packet: &mut TickPacket) -> ReliableBytes {
        let mut written = ReliableBytes { new: 0, repeated: 0 };
        let first_seq = self.first_unacknowledged_seq();
        let mut start = 0;
        for (seq, message) in (first_seq..).zip(&mut self.unacknowledged) {
            let end = start + message.length as usize;
            if message.last_sent.is_none_or(|sent| tick - sent >= RESEND_AFTER_TICKS) {
                if message.last_sent.is_none() {
                    written.new += message.length as u64;
                } else {
                    written.repeated += message.length as u64;
                }
                message.last_sent = Some(tick);
                packet.add_reliable_message(seq, &self.frames[start..end]);
            }
            start = end;
        }
        written
    }
}

fn length_of_next_message(frames: &[u8]) -> usize {
    let mut length = 0;
    while length < frames.len() {
        let with_next_frame = length + 2 + u16_at(frames, length) as usize;
        if with_next_frame > MAX_MESSAGE_BYTES && length > 0 {
            break;
        }
        length = with_next_frame;
    }
    length
}

impl Default for Outbox {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::net::server_frames;
    use crate::sending::packet::decoder::decode;
    use crate::sending::packet::TickSummary;

    fn send(outbox: &mut Outbox, tick: u32, next_seq_to_client: u32) -> Vec<(u32, Vec<u8>)> {
        let mut packet = TickPacket::default();
        outbox.drop_acknowledged(next_seq_to_client);
        outbox.split_new_frames_into_messages();
        packet.begin();
        outbox.write_due_messages(tick, &mut packet);
        packet.finish(&TickSummary::default(), &[]);
        decode(&packet.pending(&[]).to_bytes(packet.pieces())).messages
    }

    #[test]
    fn unacknowledged_messages_are_repeated_until_acknowledged() {
        let mut outbox = Outbox::new();
        server_frames::reject(&mut outbox.frames, 3, 15);
        let first = outbox.frames.clone();
        assert_eq!(send(&mut outbox, 1, 1), [(1, first.clone())]);
        outbox.frames.extend_from_slice(&server_frames::food_added(1, 2, 3));
        let second = outbox.frames[first.len()..].to_vec();
        assert_eq!(send(&mut outbox, 4, 1), [(2, second.clone())]);
        assert_eq!(send(&mut outbox, 7, 1), [(1, first)]);
        assert_eq!(send(&mut outbox, 10, 2), [(2, second)]);
        assert_eq!(send(&mut outbox, 30, 3), []);
        assert!(outbox.frames.is_empty() && outbox.unacknowledged.is_empty());
    }

    #[test]
    fn a_long_backlog_splits_into_whole_frames_in_order() {
        let mut outbox = Outbox::new();
        (0..500).for_each(|i| server_frames::reject(&mut outbox.frames, i as u8, 15));
        let all_frames = outbox.frames.clone();
        let messages = send(&mut outbox, 1, 1);
        assert!(messages.iter().map(|(seq, _)| *seq).eq(1..3));
        assert!(messages.iter().all(|(_, body)| body.len() % 5 == 0));
        let received: Vec<u8> = messages.into_iter().flat_map(|(_, body)| body).collect();
        assert_eq!(received, all_frames);
    }
}
