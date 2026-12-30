use super::message_queue::{is_update_tick, MessageBatch, UPDATE_EVERY};
use super::{World, SLOTS_PER_TASK};
use crate::game::food_cells::cell_at;
use crate::net::server_frames::{self, SmallFrame};
use crate::visibility::{MAX_CHANGE_OF_DISTANCE, VIEW_RADIUS};
use rayon::prelude::*;

const MAX_ONLOOKERS: usize = 12;
const EVENTS_PER_TASK: usize = 32;

pub struct NearbyEvent {
    pub at: (f32, f32),
    pub actors: [u32; 2],
    pub urgent: bool,
    pub frame: SmallFrame,
}

impl World {
    pub(super) fn queue_nearby_events(&mut self) {
        let mut batches = std::mem::take(&mut self.message_batches);
        batches.par_extend(self.events.par_iter().with_min_len(EVENTS_PER_TASK).fold(
            MessageBatch::new,
            |mut batch, event| {
                self.queue_nearby_event(event, &mut batch);
                batch
            },
        ));
        self.message_batches = batches;
        self.events.clear();
    }

    fn queue_nearby_event(&self, event: &NearbyEvent, batch: &mut MessageBatch) {
        let [a, b] = event.actors;
        batch.send_now(a, event.frame);
        if b != a {
            batch.send_now(b, event.frame);
        }
        self.grid
            .visit_some_within(event.at, VIEW_RADIUS, MAX_ONLOOKERS, |slot| {
                if slot == a || slot == b {
                    return;
                }
                if event.urgent {
                    batch.send_now(slot, event.frame);
                } else {
                    batch.send_with_next_update(slot, event.frame);
                }
            });
    }

    pub(super) fn queue_appearance_changes(&mut self) {
        self.appearance_changed.sort_unstable();
        self.appearance_changed.dedup();
        let mut batch = MessageBatch::new();
        for slot in self.appearance_changed.drain(..) {
            if self.players[slot as usize].is_none() {
                continue;
            }
            let creature = &self.creatures[slot as usize];
            let frame = server_frames::appearance(creature.id, &creature.genes);
            batch.send_now(slot, frame);
            self.crowd.set_appearance(slot, &frame);
            let position = self.crowd.position(slot);
            self.grid
                .visit_within(position, VIEW_RADIUS + MAX_CHANGE_OF_DISTANCE, |other, _| {
                    if other != slot {
                        batch.send_with_next_update_if_seen(other, slot, frame);
                    }
                });
        }
        self.message_batches.push(batch);
    }

    pub(super) fn write_progress(&mut self) {
        for slot in self.progress_changed.drain(..) {
            let Some(player) = &mut self.players[slot as usize] else {
                continue;
            };
            let creature = &mut self.creatures[slot as usize];
            if std::mem::take(&mut creature.progress_unsent) {
                server_frames::progress(&mut player.outbox.frames, creature);
            }
        }
    }

    pub(super) fn write_food_updates(&mut self) {
        self.food_updates.rebuild(&mut self.food);
        let (tick, updates, food, crowd) = (self.tick, &self.food_updates, &self.food, &self.crowd);
        self.hot
            .seen_food_cell
            .par_chunks_mut(SLOTS_PER_TASK)
            .zip(self.players.par_chunks_mut(SLOTS_PER_TASK))
            .enumerate()
            .for_each(|(chunk, (seen_cells, players))| {
                let first = (0..UPDATE_EVERY)
                    .find(|&slot| is_update_tick(slot, tick))
                    .expect("one of every few slots gets its update now") as usize;
                for i in (first..seen_cells.len()).step_by(UPDATE_EVERY as usize) {
                    let position = crowd.position((chunk * SLOTS_PER_TASK + i) as u32);
                    if !position.0.is_finite() {
                        continue;
                    }
                    let cell = cell_at(position);
                    let player = &mut players[i];
                    updates.write(food, seen_cells[i], cell, || {
                        let player = player.as_mut().expect("everyone in the crowd is a player");
                        &mut player.outbox.frames
                    });
                    seen_cells[i] = Some(cell);
                }
            });
    }
}
