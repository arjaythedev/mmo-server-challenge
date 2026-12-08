//! The paint war (spec 5.2, 5.5): teams, the paint map and snowball throws, as pure rules. Phase 2
//! (`tick.rs`) applies them.

pub mod paint;
pub mod teams;
pub mod throws;

pub use paint::*;
pub use teams::*;
pub use throws::*;
