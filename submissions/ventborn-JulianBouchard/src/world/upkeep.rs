use super::message_queue::is_update_tick;
use super::updates::NearbyEvent;
use super::{World, SLOTS_PER_TASK};
use crate::game::hotspot::HOTSPOT_RADIUS;
use crate::net::server_frames;
use rayon::prelude::*;

const BASE_MEAT_DROPPED: u16 = 4;
const LEVELS_PER_EXTRA_MEAT: u16 = 3;

struct Death {
    slot: u32,
    killer: u32,
}

impl World {
    pub(super) fn move_hotspot(&mut self) {
        self.hotspot.jump(&self.terrain);
        let (tick, at) = (self.tick, self.hotspot.position());
        self.players
            .par_iter_mut()
            .with_min_len(SLOTS_PER_TASK)
            .flatten()
            .filter(|player| player.playing)
            .for_each(|player| server_frames::hotspot(&mut player.outbox.frames, tick, at, HOTSPOT_RADIUS));
        self.food.move_bloom(at, &self.terrain, &mut self.rng);
    }

    pub(super) fn walk(&mut self) {
        let (tick, terrain) = (self.tick, &self.terrain);
        self.hot
            .walkers
            .par_iter_mut()
            .zip(self.crowd.positions_mut())
            .with_min_len(SLOTS_PER_TASK)
            .for_each(|(walker, at)| {
                if walker.is_walking() {
                    walker.turn(tick);
                    *at = terrain.step(*at, walker.heading, walker.layer);
                }
            });
    }

    pub(super) fn advance_creatures(&mut self) {
        let tick = self.tick;
        let creatures = self
            .creatures
            .par_iter_mut()
            .zip(&mut self.players)
            .zip(&mut self.crowd.flags);
        let deaths: Vec<Death> = self
            .hot
            .par_due_slots(tick, creatures)
            .filter_map(|(slot, mut hot, ((creature, player), flags))| {
                let level = creature.level();
                let killer = creature.health.last_attacker;
                let died = creature.advance(tick);
                *flags = creature.health.flags(tick, level);
                if let Some([points, full]) = creature.take_health_update(tick, is_update_tick(slot, tick)) {
                    let player = player.as_mut().expect("only taken slots have changes");
                    server_frames::health(&mut player.outbox.frames, points, full);
                }
                *hot.next_change = creature.next_change(tick);
                hot.update(creature);
                died.then_some(Death { slot, killer })
            })
            .collect();
        for death in deaths {
            self.report_death(death);
        }
    }

    fn report_death(&mut self, Death { slot, killer }: Death) {
        let at = self.crowd.position(slot);
        let creature = &self.creatures[slot as usize];
        self.events.push(NearbyEvent {
            at,
            actors: [slot, slot],
            urgent: false,
            frame: server_frames::death(creature.id, killer),
        });
        let pieces = BASE_MEAT_DROPPED + creature.level() / LEVELS_PER_EXTRA_MEAT;
        self.food.drop_meat(self.tick, at, pieces, &self.terrain, &mut self.rng);
        self.progress_changed.push(slot);
    }
}
