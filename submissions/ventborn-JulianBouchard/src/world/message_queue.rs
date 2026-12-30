use super::player::Player;
use crate::net::server_frames::SmallFrame;
use crate::net::MAX_PLAYERS;
use rayon::prelude::*;

pub const UPDATE_EVERY: u32 = 4;
const SLOTS_PER_SHARD: usize = 2048;
const SHARDS: usize = MAX_PLAYERS / SLOTS_PER_SHARD;
const NOBODY: u32 = u32::MAX;

#[derive(Clone)]
struct Message {
    to: u32,
    only_if_sees: u32,
    urgent: bool,
    frame: SmallFrame,
}

pub struct MessageBatch {
    shards: Vec<Vec<Message>>,
}

pub fn is_update_tick(slot: u32, tick: u32) -> bool {
    (tick + slot).is_multiple_of(UPDATE_EVERY)
}

impl MessageBatch {
    pub fn new() -> MessageBatch {
        MessageBatch {
            shards: vec![vec![]; SHARDS],
        }
    }

    pub fn send_now(&mut self, to: u32, frame: SmallFrame) {
        self.push(Message {
            to,
            only_if_sees: NOBODY,
            urgent: true,
            frame,
        });
    }

    pub fn send_with_next_update(&mut self, to: u32, frame: SmallFrame) {
        self.push(Message {
            to,
            only_if_sees: NOBODY,
            urgent: false,
            frame,
        });
    }

    pub fn send_with_next_update_if_seen(&mut self, to: u32, subject: u32, frame: SmallFrame) {
        self.push(Message {
            to,
            only_if_sees: subject,
            urgent: false,
            frame,
        });
    }

    fn push(&mut self, message: Message) {
        self.shards[message.to as usize / SLOTS_PER_SHARD].push(message);
    }
}

impl Default for MessageBatch {
    fn default() -> Self {
        Self::new()
    }
}

type WaitingByTick = [Vec<Message>; UPDATE_EVERY as usize];

pub struct MessageQueue {
    waiting: Vec<WaitingByTick>,
}

impl MessageQueue {
    pub fn new() -> MessageQueue {
        MessageQueue {
            waiting: vec![Default::default(); SHARDS],
        }
    }

    pub fn deliver(
        &mut self,
        tick: u32,
        batches: &[MessageBatch],
        players: &mut [Option<Box<Player>>],
        sees: impl Fn(u32, u32) -> bool + Sync,
    ) {
        self.waiting
            .par_iter_mut()
            .zip(players.par_chunks_mut(SLOTS_PER_SHARD))
            .enumerate()
            .for_each(|(shard, (waiting, players))| {
                let messages = batches.iter().flat_map(|batch| &batch.shards[shard]);
                deliver_shard(tick, waiting, messages, players, &sees);
            });
    }
}

fn deliver_shard<'a>(
    tick: u32,
    waiting: &mut WaitingByTick,
    messages: impl Iterator<Item = &'a Message>,
    players: &mut [Option<Box<Player>>],
    sees: impl Fn(u32, u32) -> bool,
) {
    let mut write_to_outbox = |message: &Message| {
        if let Some(player) = &mut players[message.to as usize % SLOTS_PER_SHARD] {
            if message.only_if_sees == NOBODY || sees(message.to, message.only_if_sees) {
                player.outbox.frames.extend_from_slice(&message.frame);
            }
        }
    };
    let due = &mut waiting[(UPDATE_EVERY - tick % UPDATE_EVERY) as usize % UPDATE_EVERY as usize];
    due.iter().for_each(&mut write_to_outbox);
    due.clear();
    for message in messages {
        if message.urgent || is_update_tick(message.to, tick) {
            write_to_outbox(message);
        } else {
            waiting[(message.to % UPDATE_EVERY) as usize].push(message.clone());
        }
    }
}

impl Default for MessageQueue {
    fn default() -> Self {
        Self::new()
    }
}
