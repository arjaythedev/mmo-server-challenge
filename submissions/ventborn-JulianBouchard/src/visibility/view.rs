use super::crowd::Crowd;
use super::table::{column_of, row_of, SortedTable, COLUMNS, ROWS, ROW_HEIGHT, SIMD_LANES};
use super::{MAX_CHANGE_OF_DISTANCE, NEAR_RADIUS, VIEW_RADIUS};
use crate::game::geometry::distance_squared;
use crate::net::protocol::RECORD_BYTES;
use crate::net::server_frames;
use crate::sending::packet::{TickPacket, RECORDS_PER_BLOCK};
use std::ops::Range;

const MAYBE_CHANGED_RADIUS: f32 = VIEW_RADIUS + MAX_CHANGE_OF_DISTANCE;
const ALWAYS_SEEN_RADIUS: f32 = VIEW_RADIUS - MAX_CHANGE_OF_DISTANCE;
const ROUNDING_TOLERANCE: f32 = 0.05;
const MIN_SHARED_RECORDS: usize = 48;
const _: () = assert!(SIMD_LANES == RECORDS_PER_BLOCK);

type Lanes = [f32; SIMD_LANES];
type LaneMask = u16;

#[derive(Default)]
pub struct ViewWriter {
    ids_out_of_view: Vec<u32>,
}

#[derive(Clone, Copy)]
struct Viewer {
    slot: u32,
    position: (f32, f32),
    index_in_table: usize,
}

impl ViewWriter {
    pub fn write_view(
        &mut self,
        crowd: &Crowd,
        slot: u32,
        tick: u32,
        packet: &mut TickPacket,
        reliable_frames: &mut Vec<u8>,
    ) {
        let viewer = Viewer {
            slot,
            position: crowd.position(slot),
            index_in_table: crowd.index_in_table(slot),
        };
        let is_full_view = crowd.ticks_since_full_view(slot) == 0;
        let just_joined = crowd.joined_since_last_full_view(slot);
        let radius = if is_full_view { VIEW_RADIUS } else { NEAR_RADIUS };
        if is_full_view && !just_joined {
            self.write_full_view_and_changes(crowd, viewer, packet, reliable_frames);
        } else {
            write_records_within(crowd, viewer, radius, packet);
        }
        if just_joined {
            introduce_everyone(crowd, viewer, radius, reliable_frames);
        } else {
            introduce_recently_joined(crowd, viewer, radius, reliable_frames);
        }
        if is_full_view {
            self.write_leave_frames(crowd, viewer, tick, reliable_frames);
        }
    }

    fn write_full_view_and_changes(
        &mut self,
        crowd: &Crowd,
        viewer: Viewer,
        packet: &mut TickPacket,
        reliable_frames: &mut Vec<u8>,
    ) {
        let (table, now) = (&crowd.table, viewer.position);
        let before = crowd.position_before(viewer.slot, super::FULL_VIEW_EVERY);
        for row in rows_within(now.1, MAYBE_CHANGED_RADIUS) {
            let candidates = row_candidates(table, row, now, MAYBE_CHANGED_RADIUS);
            let in_view = row_surely_within(table, row, now, VIEW_RADIUS, &candidates);
            let always_seen = row_surely_within(table, row, now, ALWAYS_SEEN_RADIUS, &in_view);
            write_shared_records(&in_view, viewer.index_in_table, packet);
            for uncertain in [candidates.start..in_view.start, in_view.end..candidates.end] {
                for first in uncertain.clone().step_by(SIMD_LANES) {
                    let others = lanes_of_others(first, uncertain.end, viewer.index_in_table);
                    let seen_now = lanes_within(&table.x, &table.y, first, now, VIEW_RADIUS) & others;
                    let seen_before =
                        lanes_within(&table.previous_x, &table.previous_y, first, before, VIEW_RADIUS) & others;
                    write_selected_records(table, first, seen_now, packet);
                    self.write_changes(crowd, first, seen_now, seen_before, reliable_frames);
                }
            }
            for maybe_new in [in_view.start..always_seen.start, always_seen.end..in_view.end] {
                for first in maybe_new.clone().step_by(SIMD_LANES) {
                    let seen_now = lanes_of_others(first, maybe_new.end, viewer.index_in_table);
                    let seen_before =
                        lanes_within(&table.previous_x, &table.previous_y, first, before, VIEW_RADIUS) & seen_now;
                    self.write_changes(crowd, first, seen_now, seen_before, reliable_frames);
                }
            }
        }
    }

    #[inline]
    fn write_changes(
        &mut self,
        crowd: &Crowd,
        first: usize,
        seen_now: LaneMask,
        seen_before: LaneMask,
        reliable_frames: &mut Vec<u8>,
    ) {
        let mut changed = seen_now ^ seen_before;
        while changed != 0 {
            let lane = changed.trailing_zeros() as usize;
            changed &= changed - 1;
            let slot = crowd.table.slots[first + lane];
            if seen_before & (1 << lane) != 0 {
                self.ids_out_of_view.push(crowd.id(slot));
            } else if !crowd.joined_since_last_full_view(slot) {
                reliable_frames.extend_from_slice(crowd.info(slot));
            }
        }
    }

    fn write_leave_frames(&mut self, crowd: &Crowd, viewer: Viewer, tick: u32, reliable_frames: &mut Vec<u8>) {
        let left_the_game = crowd
            .left_recently_near(viewer.position.1, MAYBE_CHANGED_RADIUS)
            .iter()
            .filter(|left| crowd.sees(viewer.slot, left.slot))
            .map(|left| crowd.id(left.slot));
        self.ids_out_of_view.extend(left_the_game);
        server_frames::leave(reliable_frames, tick, &self.ids_out_of_view);
        self.ids_out_of_view.clear();
    }
}

fn introduce_everyone(crowd: &Crowd, viewer: Viewer, radius: f32, reliable_frames: &mut Vec<u8>) {
    crowd.visit_within(viewer.position, radius, |other| {
        if other != viewer.slot && !crowd.sees(viewer.slot, other) {
            reliable_frames.extend_from_slice(crowd.info(other));
        }
    });
}

fn introduce_recently_joined(crowd: &Crowd, viewer: Viewer, radius: f32, reliable_frames: &mut Vec<u8>) {
    for joined in crowd.joined_recently_near(viewer.position.1, radius) {
        let is_visible = distance_squared(crowd.position(joined.slot), viewer.position) <= radius * radius;
        if is_visible && !crowd.sees(viewer.slot, joined.slot) {
            reliable_frames.extend_from_slice(crowd.info(joined.slot));
        }
    }
}

fn write_records_within(crowd: &Crowd, viewer: Viewer, radius: f32, packet: &mut TickPacket) {
    let (table, position) = (&crowd.table, viewer.position);
    for row in rows_within(position.1, radius) {
        let candidates = row_candidates(table, row, position, radius);
        let in_view = row_surely_within(table, row, position, radius, &candidates);
        write_shared_records(&in_view, viewer.index_in_table, packet);
        for uncertain in [candidates.start..in_view.start, in_view.end..candidates.end] {
            for first in uncertain.clone().step_by(SIMD_LANES) {
                let seen = lanes_within(&table.x, &table.y, first, position, radius)
                    & lanes_of_others(first, uncertain.end, viewer.index_in_table);
                write_selected_records(table, first, seen, packet);
            }
        }
    }
}

fn write_shared_records(in_view: &Range<usize>, viewer_index: usize, packet: &mut TickPacket) {
    if in_view.contains(&viewer_index) {
        packet.add_shared_records(in_view.start..viewer_index);
        packet.add_shared_records(viewer_index + 1..in_view.end);
    } else {
        packet.add_shared_records(in_view.clone());
    }
}

#[inline]
fn write_selected_records(table: &SortedTable, first: usize, selected: LaneMask, packet: &mut TickPacket) {
    if selected != 0 {
        let block = table.records[first * RECORD_BYTES..].first_chunk().unwrap();
        packet.copy_records(block, selected);
    }
}

#[inline(always)]
fn lanes_within(xs: &[f32], ys: &[f32], first: usize, (x, y): (f32, f32), radius: f32) -> LaneMask {
    let xs: &Lanes = xs[first..first + SIMD_LANES].try_into().unwrap();
    let ys: &Lanes = ys[first..first + SIMD_LANES].try_into().unwrap();
    (0..SIMD_LANES).fold(0, |mask, lane| {
        let distance_squared = (xs[lane] - x) * (xs[lane] - x) + (ys[lane] - y) * (ys[lane] - y);
        mask | (((distance_squared <= radius * radius) as LaneMask) << lane)
    })
}

#[inline]
fn lanes_of_others(first: usize, end: usize, viewer_index: usize) -> LaneMask {
    let count = end - first;
    let filled = if count < SIMD_LANES {
        (1 << count) - 1
    } else {
        LaneMask::MAX
    };
    let viewer_lane = viewer_index.wrapping_sub(first);
    if viewer_lane < SIMD_LANES {
        filled & !(1 << viewer_lane)
    } else {
        filled
    }
}

fn rows_within(y: f32, radius: f32) -> Range<usize> {
    row_of(y - radius)..(row_of(y + radius) + 1).min(ROWS)
}

fn row_edges(row: usize) -> (f32, f32) {
    (row as f32 * ROW_HEIGHT, (row + 1) as f32 * ROW_HEIGHT)
}

fn row_candidates(table: &SortedTable, row: usize, (x, y): (f32, f32), radius: f32) -> Range<usize> {
    let (top, bottom) = row_edges(row);
    let nearest_dy = (top - y).max(y - bottom).max(0.0);
    let half_width = (radius * radius - nearest_dy * nearest_dy).max(0.0).sqrt() + ROUNDING_TOLERANCE;
    let cell_starts = table.cell_starts_in(row);
    let first_column = column_of(x - half_width);
    let end_column = (column_of(x + half_width) + 1).min(COLUMNS);
    prefetch(cell_starts.as_ptr().wrapping_add(COLUMNS + first_column));
    cell_starts[first_column] as usize..cell_starts[end_column] as usize
}

fn row_surely_within(
    table: &SortedTable,
    row: usize,
    (x, y): (f32, f32),
    radius: f32,
    candidates: &Range<usize>,
) -> Range<usize> {
    let none = candidates.start..candidates.start;
    let (top, bottom) = row_edges(row);
    let farthest_dy = (y - top).max(bottom - y);
    if farthest_dy >= radius {
        return none;
    }
    let half_width = (radius * radius - farthest_dy * farthest_dy).sqrt() - ROUNDING_TOLERANCE;
    let first_column = if x - half_width <= 0.0 {
        0
    } else {
        column_of(x - half_width) + 1
    };
    let end_column = column_of(x + half_width).min(COLUMNS);
    if half_width <= 0.0 || first_column >= end_column {
        return none;
    }
    let cell_starts = table.cell_starts_in(row);
    let within = cell_starts[first_column] as usize..cell_starts[end_column] as usize;
    if within.len() < MIN_SHARED_RECORDS {
        none
    } else {
        within
    }
}

#[inline(always)]
fn prefetch(address: *const u32) {
    #[cfg(target_arch = "x86_64")]
    unsafe {
        use std::arch::x86_64::{_mm_prefetch, _MM_HINT_T0};
        _mm_prefetch::<_MM_HINT_T0>(address.cast());
    }
    #[cfg(not(target_arch = "x86_64"))]
    let _ = address;
}
