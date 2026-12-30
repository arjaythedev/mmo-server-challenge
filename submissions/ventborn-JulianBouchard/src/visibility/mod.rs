pub mod crowd;
pub mod table;
pub mod view;
#[cfg(test)]
mod view_tests;

use crate::game::terrain::STEP_LENGTH;

pub const VIEW_RADIUS: f32 = 150.0;
pub const NEAR_RADIUS: f32 = 50.0;
pub const FULL_VIEW_EVERY: u32 = 4;
pub const MAX_CHANGE_OF_DISTANCE: f32 = 2.0 * STEP_LENGTH * FULL_VIEW_EVERY as f32;
