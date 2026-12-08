pub mod actions;
pub mod ext;
pub mod game;
pub mod names;
pub mod players;
pub mod spawn;
pub mod handshake;
pub mod packer;
pub mod reliable;
pub mod wire;
pub mod grid;
pub mod vis;
pub mod net;
mod server;
mod stats;
mod tick;
use std::net::IpAddr;

pub struct Config {
    pub bind: IpAddr,
    pub port: u16,
    pub seed: u64,
    pub workers: usize,
    /// Test hook: the first tick's number (always 0 in the real server).
    #[doc(hidden)]
    pub start_tick: u32,
}

/// Blocks running the server on `port..port + 16`; returns early only if a port can't be bound.
pub fn run(cfg: Config) -> std::io::Result<()> {
    server::run(cfg)
}
