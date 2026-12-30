use super::table::{column_of, row_of, PlayerColumns, SortedTable, COLUMNS, ROWS};
use super::{FULL_VIEW_EVERY, NEAR_RADIUS, VIEW_RADIUS};
use crate::game::geometry::distance_squared;
use crate::net::protocol::u16_at;
use crate::net::server_frames;
use crate::net::MAX_PLAYERS;

const REMEMBERED_TICKS: usize = FULL_VIEW_EVERY as usize + 1;
const MAX_INFO_BYTES: usize = 63;
const NOWHERE: (f32, f32) = (f32::INFINITY, f32::INFINITY);
const _: () = assert!(crate::world::SLOT_REUSE_DELAY > FULL_VIEW_EVERY);

#[derive(Clone, Copy)]
#[repr(align(64))]
struct InfoFrames {
    length: u8,
    bytes: [u8; MAX_INFO_BYTES],
}

impl InfoFrames {
    const EMPTY: InfoFrames = InfoFrames {
        length: 0,
        bytes: [0; MAX_INFO_BYTES],
    };

    fn new(frames: &[u8]) -> InfoFrames {
        let mut info = InfoFrames::EMPTY;
        info.bytes[..frames.len()].copy_from_slice(frames);
        info.length = frames.len() as u8;
        info
    }

    fn as_bytes(&self) -> &[u8] {
        &self.bytes[..self.length as usize]
    }
}

pub struct RecentChange {
    pub slot: u32,
    y: f32,
    since: u32,
}

pub struct Crowd {
    positions: Vec<(f32, f32)>,
    past_positions: [Vec<(f32, f32)>; REMEMBERED_TICKS],
    tick: u32,
    ids: Vec<u32>,
    pub flags: Vec<u8>,
    infos: Vec<InfoFrames>,
    joined_at: Vec<u32>,
    present: Vec<u32>,
    index_in_present: Vec<u32>,
    index_in_table: Vec<u32>,
    pub table: SortedTable,
    joined_recently: Vec<RecentChange>,
    left_recently: Vec<RecentChange>,
}

impl Crowd {
    pub fn new() -> Crowd {
        Crowd {
            positions: vec![NOWHERE; MAX_PLAYERS],
            past_positions: std::array::from_fn(|_| vec![NOWHERE; MAX_PLAYERS]),
            tick: 0,
            ids: vec![0; MAX_PLAYERS],
            flags: vec![0; MAX_PLAYERS],
            infos: vec![InfoFrames::EMPTY; MAX_PLAYERS],
            joined_at: vec![0; MAX_PLAYERS],
            present: vec![],
            index_in_present: vec![0; MAX_PLAYERS],
            index_in_table: vec![0; MAX_PLAYERS],
            table: SortedTable::new(),
            joined_recently: vec![],
            left_recently: vec![],
        }
    }

    pub fn player_count(&self) -> usize {
        self.present.len()
    }

    pub fn positions(&self) -> &[(f32, f32)] {
        &self.positions
    }

    pub fn positions_mut(&mut self) -> &mut [(f32, f32)] {
        &mut self.positions
    }

    pub fn position(&self, slot: u32) -> (f32, f32) {
        self.positions[slot as usize]
    }

    pub fn id(&self, slot: u32) -> u32 {
        self.ids[slot as usize]
    }

    pub fn info(&self, slot: u32) -> &[u8] {
        self.infos[slot as usize].as_bytes()
    }

    pub fn index_in_table(&self, slot: u32) -> usize {
        self.index_in_table[slot as usize] as usize
    }

    pub fn add(&mut self, slot: u32, id: u32, position: (f32, f32), name: &str) {
        let s = slot as usize;
        let next_tick = self.tick + 1;
        self.positions[s] = position;
        self.ids[s] = id;
        self.infos[s] = InfoFrames::new(&server_frames::info(id, name));
        self.flags[s] = 0;
        self.joined_at[s] = next_tick;
        self.index_in_present[s] = self.present.len() as u32;
        self.present.push(slot);
        self.joined_recently.push(RecentChange {
            slot,
            y: position.1,
            since: next_tick,
        });
    }

    pub fn set_appearance(&mut self, slot: u32, appearance: &[u8]) {
        let info = &mut self.infos[slot as usize];
        let name_end = u16_at(&info.bytes, 0) as usize + 2;
        *info = InfoFrames::new(&[&info.bytes[..name_end], appearance].concat());
    }

    pub fn remove(&mut self, slot: u32) {
        let s = slot as usize;
        let position = std::mem::replace(&mut self.positions[s], NOWHERE);
        if position == NOWHERE {
            return;
        }
        self.left_recently.push(RecentChange {
            slot,
            y: position.1,
            since: self.tick + 1,
        });
        let index = self.index_in_present[s] as usize;
        self.present.swap_remove(index);
        if let Some(&moved) = self.present.get(index) {
            self.index_in_present[moved as usize] = index as u32;
        }
    }

    pub fn finish_tick(&mut self) {
        self.tick += 1;
        self.update_recent_changes();
        self.rebuild_table();
        self.past_positions[self.tick as usize % REMEMBERED_TICKS].copy_from_slice(&self.positions);
    }

    fn update_recent_changes(&mut self) {
        let is_recent = |change: &RecentChange| self.tick - change.since < FULL_VIEW_EVERY;
        self.joined_recently.retain(is_recent);
        self.left_recently.retain(is_recent);
        for joined in &mut self.joined_recently {
            joined.y = self.positions[joined.slot as usize].1;
        }
        self.joined_recently.sort_unstable_by(|a, b| a.y.total_cmp(&b.y));
        self.left_recently.sort_unstable_by(|a, b| a.y.total_cmp(&b.y));
    }

    fn rebuild_table(&mut self) {
        self.table.rebuild(&PlayerColumns {
            present: &self.present,
            positions: &self.positions,
            previous_positions: &self.past_positions[(self.tick + 1) as usize % REMEMBERED_TICKS],
            ids: &self.ids,
            flags: &self.flags,
        });
        for (index, &slot) in self.table.slots.iter().enumerate() {
            self.index_in_table[slot as usize] = index as u32;
        }
    }

    #[inline]
    pub fn visit_within(&self, (x, y): (f32, f32), radius: f32, mut visit: impl FnMut(u32)) {
        let (left, right) = (column_of(x - radius), column_of(x + radius).min(COLUMNS - 1));
        for row in row_of(y - radius)..=row_of(y + radius).min(ROWS - 1) {
            let cell_starts = self.table.cell_starts_in(row);
            for i in cell_starts[left] as usize..cell_starts[right + 1] as usize {
                let other = (self.table.x[i], self.table.y[i]);
                if distance_squared(other, (x, y)) <= radius * radius {
                    visit(self.table.slots[i]);
                }
            }
        }
    }

    pub fn joined_since_last_full_view(&self, slot: u32) -> bool {
        self.tick - self.joined_at[slot as usize] < FULL_VIEW_EVERY
    }

    pub fn joined_recently_near(&self, y: f32, reach: f32) -> &[RecentChange] {
        changes_near(&self.joined_recently, y, reach)
    }

    pub fn left_recently_near(&self, y: f32, reach: f32) -> &[RecentChange] {
        changes_near(&self.left_recently, y, reach)
    }

    pub fn ticks_since_full_view(&self, viewer: u32) -> u32 {
        (self.tick + viewer) % FULL_VIEW_EVERY
    }

    pub fn position_before(&self, slot: u32, ticks: u32) -> (f32, f32) {
        let snapshot = (self.tick as usize + REMEMBERED_TICKS - ticks as usize) % REMEMBERED_TICKS;
        self.past_positions[snapshot][slot as usize]
    }

    pub fn sees(&self, viewer: u32, other: u32) -> bool {
        let last_full_view = match self.ticks_since_full_view(viewer) {
            0 => FULL_VIEW_EVERY,
            ticks => ticks,
        };
        let was_within = |ticks_ago, radius: f32| {
            let other_then = self.position_before(other, ticks_ago);
            let viewer_then = self.position_before(viewer, ticks_ago);
            distance_squared(other_then, viewer_then) <= radius * radius
        };
        viewer != other
            && (was_within(last_full_view, VIEW_RADIUS)
                || (1..last_full_view).any(|ticks_ago| was_within(ticks_ago, NEAR_RADIUS)))
    }
}

fn changes_near(changes: &[RecentChange], y: f32, reach: f32) -> &[RecentChange] {
    let first = changes.partition_point(|change| change.y < y - reach);
    let end = changes.partition_point(|change| change.y <= y + reach);
    &changes[first..end]
}

impl Default for Crowd {
    fn default() -> Self {
        Self::new()
    }
}
