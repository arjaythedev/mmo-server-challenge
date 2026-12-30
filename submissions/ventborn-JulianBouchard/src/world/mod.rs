mod feeding;
mod food_updates;
pub mod grid;
pub mod hot_state;
mod inputs;
pub mod message_queue;
pub mod player;
pub mod updates;
mod upkeep;
pub mod walker;

use crate::combat::fighter_grid::FighterGrid;
use crate::combat::shots::Shot;
use crate::game::creature::Creature;
use crate::game::food::Food;
use crate::game::hotspot::{Hotspot, HOTSPOT_TICKS};
use crate::game::rng::Rng;
use crate::game::terrain::Terrain;
use crate::net::{Event, Net, MAX_PLAYERS};
use crate::profile::{Step, StepTimer};
use crate::visibility::crowd::Crowd;
use crate::visibility::FULL_VIEW_EVERY;
use food_updates::FoodUpdates;
use grid::Grid;
use hot_state::HotState;
use message_queue::{MessageBatch, MessageQueue, UPDATE_EVERY};
use player::Player;
use std::collections::VecDeque;
use std::sync::atomic::Ordering::Relaxed;
use updates::NearbyEvent;

pub const SLOT_REUSE_DELAY: u32 = 10;
const SLOTS_PER_TASK: usize = 1024;
const _: () = assert!(UPDATE_EVERY == FULL_VIEW_EVERY && SLOT_REUSE_DELAY > UPDATE_EVERY);

pub struct World {
    pub tick: u32,
    pub players: Vec<Option<Box<Player>>>,
    pub creatures: Vec<Creature>,
    pub crowd: Crowd,
    pub hot: HotState,
    pub food: Food,
    pub hotspot: Hotspot,
    terrain: Terrain,
    vents: Vec<(f32, f32)>,
    rng: Rng,
    freed_slots: VecDeque<(u32, u32)>,
    next_player_id: u32,
    appearance_changed: Vec<u32>,
    progress_changed: Vec<u32>,
    pub(crate) grid: Grid,
    food_updates: FoodUpdates,
    message_queue: MessageQueue,
    pub(crate) fighters: FighterGrid,
    pub(crate) shots: Vec<Shot>,
    pub(crate) events: Vec<NearbyEvent>,
    pub(crate) message_batches: Vec<MessageBatch>,
    pub(crate) paired: Vec<bool>,
}

impl World {
    pub fn new(hotspot_seed: u64, game_seed: u64) -> World {
        let terrain = load_terrain();
        let hotspot = Hotspot::new(hotspot_seed, &terrain);
        let mut rng = Rng(game_seed);
        World {
            tick: 0,
            players: (0..MAX_PLAYERS).map(|_| None).collect(),
            creatures: (0..MAX_PLAYERS).map(|_| Creature::newborn(0, 0)).collect(),
            crowd: Crowd::new(),
            hot: HotState::new(),
            food: Food::new(&terrain, &mut rng, hotspot.position()),
            hotspot,
            terrain,
            vents: parse_vents(include_str!("../../data/vents.txt")),
            rng,
            freed_slots: VecDeque::new(),
            next_player_id: 1,
            appearance_changed: vec![],
            progress_changed: vec![],
            grid: Grid::new(MAX_PLAYERS),
            food_updates: FoodUpdates::new(),
            message_queue: MessageQueue::new(),
            fighters: FighterGrid::new(),
            shots: vec![],
            events: vec![],
            message_batches: vec![],
            paired: vec![false; MAX_PLAYERS],
        }
    }

    pub fn population(&self) -> usize {
        self.crowd.player_count()
    }

    pub fn step(&mut self, net: &Net, timer: &mut StepTimer) {
        rayon::scope(|_| self.step_in_thread_pool(net, timer));
    }

    fn step_in_thread_pool(&mut self, net: &Net, timer: &mut StepTimer) {
        self.tick += 1;
        net.tick.store(self.tick, Relaxed);
        self.release_freed_slots(net);
        if self.tick.is_multiple_of(HOTSPOT_TICKS) {
            self.move_hotspot();
        }
        self.apply_events(net);
        self.remove_silent_players(net);
        timer.finish(Step::Inputs);
        self.walk();
        timer.finish(Step::Walk);
        self.grid.rebuild(self.crowd.positions());
        timer.finish(Step::Sort);
        self.fight();
        timer.finish(Step::Fight);
        self.advance_creatures();
        timer.finish(Step::Upkeep);
        self.feed();
        timer.finish(Step::Feed);
        self.crowd.finish_tick();
        timer.finish(Step::Sort);
        self.queue_nearby_events();
        self.queue_appearance_changes();
        self.write_progress();
        self.deliver_messages();
        timer.finish(Step::Messages);
        self.write_food_updates();
        timer.finish(Step::Food);
    }

    fn release_freed_slots(&mut self, net: &Net) {
        while let Some((_, slot)) = self.freed_slots.pop_front_if(|(due, _)| *due <= self.tick) {
            net.release_slot(slot);
        }
    }

    fn apply_events(&mut self, net: &Net) {
        net.take_events(|port_index, slot, event| match event {
            Event::Join { session, addr } => self.join(port_index, slot, session, addr),
            Event::Input(input) => self.input(slot, input),
            Event::Leave => self.remove(net, slot),
        });
    }

    fn deliver_messages(&mut self) {
        let batches = std::mem::take(&mut self.message_batches);
        self.message_queue
            .deliver(self.tick, &batches, &mut self.players, |viewer, other| {
                self.crowd.sees(viewer, other)
            });
    }
}

fn load_terrain() -> Terrain {
    match std::env::var("TERRAIN") {
        Ok(path) => {
            let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("cannot read {path}: {e}"));
            Terrain::parse(&text)
        }
        Err(_) => Terrain::parse(include_str!("../../data/terrain.txt")),
    }
}

fn parse_vents(text: &str) -> Vec<(f32, f32)> {
    text.lines()
        .map(|line| {
            let (x, y) = line.split_once(' ').expect("a vent is two numbers");
            (x.parse().expect("vent x"), y.parse().expect("vent y"))
        })
        .collect()
}
