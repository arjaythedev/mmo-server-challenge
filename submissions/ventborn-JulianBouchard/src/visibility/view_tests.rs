use super::crowd::Crowd;
use super::view::ViewWriter;
use super::{FULL_VIEW_EVERY, NEAR_RADIUS, VIEW_RADIUS};
use crate::game::geometry::normalize;
use crate::game::rng::Rng;
use crate::game::terrain::{STEP_LENGTH, WORLD_SIZE};
use crate::net::protocol::{u16_at, u32_at, OP_INFO, OP_LEAVE, RECORD_BYTES};
use crate::net::server_frames::player_record;
use crate::sending::packet::decoder::decode;
use crate::sending::packet::{TickPacket, TickSummary};
use std::collections::{HashMap, HashSet};

const TOLERANCE: f32 = 0.01;
const MUST_BE_FORGOTTEN_BEYOND: f32 = 180.1;

struct Client {
    known: HashSet<u32>,
    last_shown: HashMap<u32, u32>,
}

struct Walker {
    id: u32,
    heading: (f32, f32),
    past_positions: Vec<(f32, f32)>,
}

impl Walker {
    fn position_before(&self, ticks: usize) -> Option<(f32, f32)> {
        let index = self.past_positions.len().checked_sub(ticks)?;
        self.past_positions.get(index).copied()
    }
}

struct Simulation {
    rng: Rng,
    crowd: Crowd,
    walkers: HashMap<u32, Walker>,
    clients: HashMap<u32, Client>,
    resting_slots: Vec<(u32, u32)>,
    next_id: u32,
    corner: f32,
    width: f64,
    view_writer: ViewWriter,
    packet: TickPacket,
}

fn distance(a: (f32, f32), b: (f32, f32)) -> f32 {
    (a.0 - b.0).hypot(a.1 - b.1)
}

impl Simulation {
    fn random_heading(&mut self) -> (f32, f32) {
        let dx = self.rng.fraction() as f32 - 0.5;
        let dy = self.rng.fraction() as f32 - 0.5;
        normalize(dx, dy)
    }

    fn join(&mut self, slot: u32) {
        let x = self.corner + (self.rng.fraction() * self.width) as f32;
        let y = self.corner + (self.rng.fraction() * self.width) as f32;
        let heading = if self.rng.fraction() < 0.3 {
            (0.0, 0.0)
        } else {
            self.random_heading()
        };
        let id = self.next_id;
        self.next_id += 1;
        self.crowd.add(slot, id, (x, y), &format!("bug-{id}"));
        self.walkers.insert(
            slot,
            Walker {
                id,
                heading,
                past_positions: vec![],
            },
        );
        self.clients.insert(
            slot,
            Client {
                known: HashSet::new(),
                last_shown: HashMap::new(),
            },
        );
    }

    fn rejoin_and_leave(&mut self, tick: u32, leaving: usize) {
        let (rested, resting) = self.resting_slots.iter().partition(|(until, _)| *until <= tick);
        self.resting_slots = resting;
        let rested: Vec<(u32, u32)> = rested;
        rested.into_iter().for_each(|(_, slot)| self.join(slot));
        let mut slots: Vec<u32> = self.walkers.keys().copied().collect();
        slots.sort_unstable();
        for _ in 0..leaving {
            let slot = slots.swap_remove(self.rng.index_below(slots.len()));
            self.crowd.remove(slot);
            self.walkers.remove(&slot);
            self.clients.remove(&slot);
            self.resting_slots.push((tick + FULL_VIEW_EVERY + 1, slot));
        }
    }

    fn walk(&mut self) {
        let mut slots: Vec<u32> = self.walkers.keys().copied().collect();
        slots.sort_unstable();
        for slot in slots {
            let new_heading = (self.rng.fraction() < 0.02).then(|| self.random_heading());
            let walker = self.walkers.get_mut(&slot).unwrap();
            walker.heading = new_heading.unwrap_or(walker.heading);
            let position = &mut self.crowd.positions_mut()[slot as usize];
            position.0 = (position.0 + walker.heading.0 * STEP_LENGTH).clamp(0.0, WORLD_SIZE);
            position.1 = (position.1 + walker.heading.1 * STEP_LENGTH).clamp(0.0, WORLD_SIZE);
            walker.past_positions.push(*position);
        }
    }

    fn check_all_views(&mut self, tick: u32) {
        let slot_of_id: HashMap<u32, u32> = self.walkers.iter().map(|(&slot, w)| (w.id, slot)).collect();
        let mut clients = std::mem::take(&mut self.clients);
        for (&viewer, client) in &mut clients {
            self.check_sees_matches_known(viewer, client, &slot_of_id);
            let (reliable_frames, records) = self.build_view(viewer, tick);
            client.read_reliable_frames(&reliable_frames);
            self.check_records(viewer, client, &records, &slot_of_id, tick);
            self.check_nobody_is_missing(viewer, client, tick);
            let is_full_view = self.crowd.ticks_since_full_view(viewer) == 0;
            let all_present = client.known.iter().all(|id| slot_of_id.contains_key(id));
            assert!(
                !is_full_view || all_present,
                "a player who left the game is still known"
            );
        }
        self.clients = clients;
    }

    fn check_sees_matches_known(&self, viewer: u32, client: &Client, slot_of_id: &HashMap<u32, u32>) {
        let seen: HashSet<u32> = self
            .walkers
            .iter()
            .filter(|(&slot, _)| self.crowd.sees(viewer, slot))
            .map(|(_, walker)| walker.id)
            .collect();
        let known_and_present: HashSet<u32> = client
            .known
            .iter()
            .copied()
            .filter(|id| slot_of_id.contains_key(id))
            .collect();
        assert_eq!(seen, known_and_present);
    }

    fn build_view(&mut self, viewer: u32, tick: u32) -> (Vec<u8>, Vec<[u8; RECORD_BYTES]>) {
        let mut reliable_frames = vec![];
        let packet = &mut self.packet;
        packet.clear();
        packet.begin();
        self.view_writer
            .write_view(&self.crowd, viewer, tick, packet, &mut reliable_frames);
        let table_records = &self.crowd.table.records;
        packet.finish(&TickSummary::default(), table_records);
        let bytes = packet.pending(table_records).to_bytes(packet.pieces());
        (reliable_frames, decode(&bytes).records)
    }

    fn check_records(
        &self,
        viewer: u32,
        client: &mut Client,
        records: &[[u8; RECORD_BYTES]],
        slot_of_id: &HashMap<u32, u32>,
        tick: u32,
    ) {
        let mut shown = HashSet::new();
        for record in records {
            let id = u32_at(record, 0);
            let slot = slot_of_id[&id];
            assert!(shown.insert(id), "shown twice");
            assert!(slot != viewer, "shown to itself");
            assert!(client.known.contains(&id), "shown before it was introduced");
            let position = self.crowd.position(slot);
            assert_eq!(*record, player_record(id, position, 0));
            assert!(distance(position, self.crowd.position(viewer)) <= VIEW_RADIUS + TOLERANCE);
            client.last_shown.insert(id, tick);
        }
    }

    fn check_nobody_is_missing(&self, viewer: u32, client: &Client, tick: u32) {
        let viewing = &self.walkers[&viewer];
        for (&slot, other) in self.walkers.iter().filter(|(&slot, _)| slot != viewer) {
            let distance_now = distance(self.crowd.position(slot), self.crowd.position(viewer));
            let ticks_since_shown = client.last_shown.get(&other.id).map_or(u32::MAX, |shown| tick - shown);
            let was_in_view = |ticks: usize| {
                let (Some(a), Some(b)) = (viewing.position_before(ticks), other.position_before(ticks)) else {
                    return false;
                };
                distance(a, b) < VIEW_RADIUS - TOLERANCE
            };
            let stayed_in_view = (1..=FULL_VIEW_EVERY as usize).all(was_in_view);
            assert!(
                distance_now > NEAR_RADIUS - TOLERANCE || ticks_since_shown == 0,
                "a near player is missing"
            );
            assert!(
                !stayed_in_view || ticks_since_shown < FULL_VIEW_EVERY,
                "a player in view was not shown for too long"
            );
            assert!(
                distance_now < MUST_BE_FORGOTTEN_BEYOND || !client.known.contains(&other.id),
                "a player out of view is still known"
            );
        }
    }
}

impl Client {
    fn read_reliable_frames(&mut self, frames: &[u8]) {
        let mut at = 0;
        while at < frames.len() {
            match frames[at + 2] {
                OP_INFO => assert!(self.known.insert(u32_at(frames, at + 3)), "introduced twice"),
                OP_LEAVE => {
                    for i in 0..u16_at(frames, at + 7) as usize {
                        let id = u32_at(frames, at + 9 + 4 * i);
                        assert!(self.known.remove(&id), "left without being known");
                    }
                }
                other => panic!("unexpected frame {other:x}"),
            }
            at += 2 + u16_at(frames, at) as usize;
        }
    }
}

fn simulate(players: u32, corner: f32, width: f64, ticks: u32, leaving_per_tick: usize) {
    let mut simulation = Simulation {
        rng: Rng(7),
        crowd: Crowd::new(),
        walkers: HashMap::new(),
        clients: HashMap::new(),
        resting_slots: vec![],
        next_id: 1000,
        corner,
        width,
        view_writer: ViewWriter::default(),
        packet: TickPacket::default(),
    };
    (0..players).for_each(|slot| simulation.join(slot));
    for tick in 1..=ticks {
        if tick == ticks / 2 {
            simulation.rejoin_and_leave(tick, players as usize / 5);
        } else if tick > 1 {
            simulation.rejoin_and_leave(tick, leaving_per_tick);
        }
        simulation.walk();
        simulation.crowd.finish_tick();
        simulation.check_all_views(tick);
    }
}

#[test]
fn every_viewer_sees_exactly_the_players_it_should() {
    simulate(500, 4000.0, 700.0, 120, 3);
}

#[test]
fn a_dense_crowd_is_seen_exactly() {
    simulate(1500, 5012.0, 260.0, 40, 12);
}

#[test]
fn the_edges_of_the_world_are_seen_exactly() {
    simulate(300, 0.0, 300.0, 80, 4);
    simulate(300, 9700.0, 300.0, 80, 4);
}
