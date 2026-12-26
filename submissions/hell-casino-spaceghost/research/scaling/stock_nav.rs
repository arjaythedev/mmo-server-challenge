// Optional replay fixture. Compile against the same referee checkout as tide-bot.
// Copy the referee’s nav.rs beside this file for the optional replay build.
#[allow(dead_code)]
mod nav;

use nav::{Nav, Step};
use std::cell::RefCell;
use std::sync::{Arc, OnceLock};
use tide::map::{Field, TerrainMap};

static NAV: OnceLock<Arc<Nav>> = OnceLock::new();
thread_local! {
    static FIELD: RefCell<Option<(u32, u32, Field)>> = const { RefCell::new(None) };
}

/// Return the referee's next walking waypoint on the common floor. Both tested
/// maps allow the entire route on foot. A missing route invalidates the trial.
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
    let nav = NAV.get_or_init(|| {
        let map = match std::env::var("CASINO_REFERENCE_MAP") {
            Ok(file) => TerrainMap::load(&file).expect("read referee map"),
            Err(_) => TerrainMap::open(),
        };
        map.validate().expect("valid referee map");
        let seed = std::env::var("HOTSPOT_SEED").unwrap().parse().unwrap();
        Nav::new(map, seed, 1)
    });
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
