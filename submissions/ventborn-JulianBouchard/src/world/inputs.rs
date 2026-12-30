use super::player::Player;
use super::walker::Walker;
use super::{World, SLOT_REUSE_DELAY};
use crate::game::creature::Creature;
use crate::game::genes::{DISCARD, DISCARD_FOOD};
use crate::game::geometry::normalize;
use crate::game::health::Health;
use crate::game::hotspot::HOTSPOT_RADIUS;
use crate::game::rng::Rng;
use crate::game::terrain::{Terrain, WORLD_SIZE};
use crate::net::client_frames::Input;
use crate::net::protocol::{OP_LAYER, OP_USE, REJECT_COOLDOWN, REJECT_LAYER_BLOCKED, REJECT_LAYER_LOCKED};
use crate::net::{server_frames, Net, MAX_PLAYERS};
use rayon::prelude::*;
use std::f64::consts::TAU;
use std::net::SocketAddr;
use std::sync::atomic::Ordering::Relaxed;

const USE_COOLDOWN_TICKS: u32 = 20;
const USE_WEIGHTS: [u64; 6] = [600, 250, 100, 40, 9, 1];
const USE_REWARDS: [u64; 6] = [1, 5, 25, 100, 1000, 10_000];
const MAX_SILENT_TICKS: u32 = 100;
const SILENCE_CHECK_EVERY: usize = 20;
const SILENCE_CHECKS_PER_TASK: usize = 256;
const MIN_SPAWN_DISTANCE: f64 = 60.0;
const SPAWN_DISTANCE_SPREAD: f64 = 340.0;

impl World {
    pub fn join(&mut self, port_index: usize, slot: u32, session: u32, addr: SocketAddr) {
        let id = self.next_player_id;
        self.next_player_id += 1;
        self.players[slot as usize] = Some(Box::new(Player::new(id, session, addr, port_index, self.tick)));
        self.creatures[slot as usize] = Creature::newborn(id, self.tick);
    }

    pub fn input(&mut self, slot: u32, input: Input) {
        let s = slot as usize;
        if let Input::Hello(name) = input {
            return self.start_playing(slot, name);
        }
        let Some(player) = self.players[s].as_mut().filter(|player| player.playing) else {
            return;
        };
        let (tick, creature, walker) = (self.tick, &mut self.creatures[s], &mut self.hot.walkers[s]);
        let creature_changed = match input {
            Input::Move { seq, dx, dy } => {
                player.move_seq = seq;
                walker.set_heading(normalize(dx, dy));
                false
            }
            Input::Use { seq } => {
                use_item(player, tick, seq, &mut self.rng);
                false
            }
            Input::Layer { layer } => {
                switch_layer(player, walker, self.crowd.position(slot), layer, &self.terrain);
                false
            }
            Input::ChooseManually => {
                creature.genes.player_chooses = true;
                false
            }
            Input::ChoosePart { pick, side } => {
                let chosen = creature.genes.choose_part(pick, side);
                if chosen {
                    creature.grow(tick, if pick == DISCARD { DISCARD_FOOD } else { 0 });
                }
                chosen
            }
            Input::Evolve { pick } => creature.evolve(tick, pick),
            Input::LayEgg { kept_side } => {
                let laid = creature.lay_egg(tick, kept_side);
                if laid {
                    walker.set_heading((0.0, 0.0));
                }
                laid
            }
            Input::FinishSoup { traits } => creature.finish_soup(tick, traits),
            Input::Hello(_) => unreachable!("handled above"),
        };
        if creature_changed {
            self.hot.update(slot, creature);
            self.appearance_changed.push(slot);
            self.progress_changed.push(slot);
        }
    }

    fn start_playing(&mut self, slot: u32, name: String) {
        let s = slot as usize;
        if self.players[s].as_ref().is_none_or(|player| player.playing) {
            return;
        }
        let (x, y) = self.spawn_point();
        let player = self.players[s].as_mut().expect("this slot was just found taken");
        let name = if name.is_empty() {
            format!("vent-{}", player.id)
        } else {
            name
        };
        player.playing = true;
        self.creatures[s].health = Health::newborn(self.tick);
        self.hot.walkers[s] = Walker::default();
        self.hot.update(slot, &self.creatures[s]);
        let out = &mut player.outbox.frames;
        server_frames::welcome(out, player.id, self.tick, (x, y), &name);
        server_frames::hotspot(out, self.tick, self.hotspot.position(), HOTSPOT_RADIUS);
        self.crowd.add(slot, player.id, (x, y), &name);
    }

    fn spawn_point(&mut self) -> (f32, f32) {
        loop {
            let vent = self.vents[self.rng.index_below(self.vents.len())];
            let angle = self.rng.fraction() * TAU;
            let distance = MIN_SPAWN_DISTANCE + SPAWN_DISTANCE_SPREAD * self.rng.fraction().sqrt();
            let x = vent.0 + (angle.cos() * distance) as f32;
            let y = vent.1 + (angle.sin() * distance) as f32;
            let in_world = (0.0..=WORLD_SIZE).contains(&x) && (0.0..=WORLD_SIZE).contains(&y);
            if in_world && self.terrain.is_open(x, y, 0) {
                return (x, y);
            }
        }
    }

    pub fn remove(&mut self, net: &Net, slot: u32) {
        if let Some(player) = self.players[slot as usize].take() {
            net.close(player.port_index, slot, player.addr);
            self.crowd.remove(slot);
            self.hot.clear(slot);
            self.freed_slots.push_back((self.tick + SLOT_REUSE_DELAY, slot));
        }
    }

    pub(super) fn remove_silent_players(&mut self, net: &Net) {
        let (tick, players) = (self.tick, &self.players);
        let first = tick as usize % SILENCE_CHECK_EVERY;
        let should_go = |slot: &usize| {
            players[*slot].as_ref().is_some_and(|player| {
                let last_heard = net.connections[*slot].last_heard.load(Relaxed);
                let is_silent = tick.saturating_sub(last_heard) > MAX_SILENT_TICKS;
                let never_said_hello = !player.playing && tick - player.joined_at > MAX_SILENT_TICKS;
                is_silent || player.outbox.is_overflowing() || never_said_hello
            })
        };
        let gone: Vec<usize> = (0..(MAX_PLAYERS - first).div_ceil(SILENCE_CHECK_EVERY))
            .into_par_iter()
            .with_min_len(SILENCE_CHECKS_PER_TASK)
            .map(|i| first + i * SILENCE_CHECK_EVERY)
            .filter(should_go)
            .collect();
        gone.into_iter().for_each(|slot| self.remove(net, slot as u32));
    }
}

fn use_item(player: &mut Player, tick: u32, seq: u32, rng: &mut Rng) {
    let out = &mut player.outbox.frames;
    if player.last_use.is_some_and(|last| tick - last < USE_COOLDOWN_TICKS) {
        return server_frames::reject(out, OP_USE, REJECT_COOLDOWN);
    }
    player.last_use = Some(tick);
    let outcome = rng.weighted_index(&USE_WEIGHTS);
    player.balance += USE_REWARDS[outcome];
    server_frames::use_result(out, seq, outcome as u16, player.balance);
}

fn switch_layer(player: &mut Player, walker: &mut Walker, (x, y): (f32, f32), layer: u8, terrain: &Terrain) {
    let out = &mut player.outbox.frames;
    if !terrain.is_open(x, y, layer) {
        server_frames::reject(out, OP_LAYER, REJECT_LAYER_BLOCKED);
    } else if !terrain.can_switch_to(layer) {
        server_frames::reject(out, OP_LAYER, REJECT_LAYER_LOCKED);
    } else {
        player.layer = layer;
        walker.layer = layer;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_players_always_start_on_open_ground() {
        let mut world = World::new(1, 2);
        for _ in 0..5000 {
            let (x, y) = world.spawn_point();
            assert!(world.terrain.is_open(x, y, 0));
        }
    }
}
