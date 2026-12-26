//! World size and the on-foot layer. Where a player may stand is the core terrain map (crate::map,
//! loaded from terrain.txt); the city's buildings come from crate::city.

pub const WORLD: f32 = 10000.0;
/// Core layer 0: on foot, free for everyone.
pub const LAYER_FOOT: u8 = 0;
