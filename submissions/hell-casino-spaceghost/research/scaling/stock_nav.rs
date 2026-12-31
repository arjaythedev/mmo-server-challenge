// Optional replay fixture. Compile against the same referee checkout as tide-bot.
// Copy the referee’s nav.rs beside this file for the optional replay build.
#[allow(dead_code)]
mod nav;

use nav::{Nav, Step};
use std::cell::RefCell;
use std::sync::{Arc, OnceLock};
use tide::map::{Field, TerrainMap, FAR};
use tide::rng::SplitMix64;

static NAV: OnceLock<Arc<Nav>> = OnceLock::new();
thread_local! {
    static FIELD: RefCell<Option<(u32, u32, Field)>> = const { RefCell::new(None) };
}

fn navigation() -> &'static Nav {
    NAV.get_or_init(|| {
        let map = match std::env::var("CASINO_REFERENCE_MAP") {
            Ok(file) => TerrainMap::load(&file).expect("read referee map"),
            Err(_) => TerrainMap::open(),
        };
        map.validate().expect("valid referee map");
        let seed = std::env::var("HOTSPOT_SEED").unwrap().parse().unwrap();
        Nav::new(map, seed, 1)
    })
}

/// Choose the closest of four random destinations more than eight cells away,
/// then follow that field, keeping the same arrival tolerance for the trip.
/// Return 1 for another waypoint, 0 on arrival and -1 if no trip was found.
///
/// # Safety
/// All four output pointers must be valid and distinct. The caller keeps
/// target and slack between steps and resets target to zero after each trip.
#[no_mangle]
pub unsafe extern "C" fn score_walk_goal(
    x: f32,
    y: f32,
    seed: u64,
    target: *mut u32,
    slack: *mut u32,
    to_x: *mut f32,
    to_y: *mut f32,
) -> i32 {
    let nav = navigation();
    if *target == 0 {
        let mut rng = SplitMix64(seed);
        let cell = TerrainMap::cell_of(x, y);
        let best = (0..4)
            .map(|_| rng.below(nav.waypoints.len() as u32) as usize)
            .map(|i| (nav.waypoints[i].1.get(cell, 0), i))
            .filter(|&(d, _)| d > 8 && d < FAR)
            .min_by_key(|&(d, _)| d);
        let Some((_, index)) = best else {
            return -1;
        };
        *target = 1 + index as u32;
        *slack = rng.below(8);
    }
    let field = &nav.waypoints[*target as usize - 1].1;
    match nav.plan(field, x, y, 0, *slack as u16) {
        Step::Arrived => 0,
        Step::Goto(a, b) => {
            *to_x = a;
            *to_y = b;
            1
        }
        Step::Switch(_) | Step::Lost => std::process::abort(),
    }
}

/// Once inside, try eight personal stops on the open side of the rails.
/// Like the referee, keep the current seat when every direct path is blocked.
/// The replay uses an independent deterministic stream for each guest and visit.
///
/// # Safety
/// Both output pointers must be valid and distinct.
#[no_mangle]
pub unsafe extern "C" fn score_chase_stop(
    x: f32,
    y: f32,
    hot_x: f32,
    hot_y: f32,
    seed: u64,
    to_x: *mut f32,
    to_y: *mut f32,
) {
    let mut rng = SplitMix64(seed);
    let map = &navigation().map;
    (*to_x, *to_y) = (x, y);
    for _ in 0..8 {
        let angle = rng.f64() as f32 * std::f32::consts::TAU;
        let distance = rng.f64().sqrt() as f32 * 300.0;
        let a = (hot_x + distance * angle.cos()).clamp(0., 10000.);
        let b = (hot_y + distance * angle.sin()).clamp(0., 10000.);
        if map.line_clear(x, y, a, b, 0) {
            (*to_x, *to_y) = (a, b);
            return;
        }
    }
}

/// Return the referee's next walking waypoint on the common floor.
/// A missing route invalidates the trial.
///
/// # Safety
/// Both output pointers must be valid for writing one f32 during this call.
#[no_mangle]
pub unsafe extern "C" fn score_chase_goal(
    x: f32,
    y: f32,
    hot_x: f32,
    hot_y: f32,
    to_x: *mut f32,
    to_y: *mut f32,
) -> i32 {
    let nav = navigation();
    FIELD.with(|slot| {
        let mut current = slot.borrow_mut();
        let key = (hot_x.to_bits(), hot_y.to_bits());
        if current.as_ref().is_none_or(|(x, y, _)| (*x, *y) != key) {
            let cells = Field::circle_seeds(&nav.map, hot_x, hot_y, 200.0);
            *current = Some((key.0, key.1, Field::build(&nav.map, cells)));
        }
        match nav.plan(&current.as_ref().unwrap().2, x, y, 0, 0) {
            Step::Arrived => 0,
            Step::Goto(a, b) => {
                *to_x = a;
                *to_y = b;
                1
            }
            Step::Switch(_) | Step::Lost => std::process::abort(),
        }
    })
}
