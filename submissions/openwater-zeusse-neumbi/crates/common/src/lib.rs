//! Shared rules for the Tidepool MMO challenge: game data, terrain, wire
//! protocol, the fight minigame and every formula the load-test bot checks.
//! The server, the bot and (via a JS port) the browser client all use these.

pub mod archipelago;
pub mod core;
pub mod data;
pub mod map;
pub mod proto;
pub mod rng;
pub mod rules;
pub mod sim;
pub mod terrain;
pub mod udp;

pub use data::{game, Game};
