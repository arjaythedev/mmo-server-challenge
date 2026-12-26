//! The paint war (spec 5.2, 5.5): teams, the paint map, snowball throws, rounds and scores, as pure
//! rules. Phase 2 (`tick.rs`) applies them.

pub mod paint;
pub mod pings;
pub mod resume;
pub mod royal;
pub mod rounds;
pub mod scores;
pub mod teams;
pub mod tele;
pub mod throws;

pub use paint::*;
pub use pings::*;
pub use resume::*;
pub use royal::*;
pub use rounds::*;
pub use scores::*;
pub use teams::*;
pub use tele::*;
pub use throws::*;
