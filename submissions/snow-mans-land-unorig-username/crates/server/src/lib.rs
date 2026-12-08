pub mod actions;
pub mod names;
pub mod players;
pub mod spawn;
pub mod handshake;
pub mod packer;
pub mod reliable;
pub mod wire;
pub mod grid;
pub mod vis;
use std::net::IpAddr;

pub struct Config {
    pub bind: IpAddr,
    pub port: u16,
    pub seed: u64,
    pub workers: usize,
}

pub fn run(_cfg: Config) -> std::io::Result<()> {
    Ok(())
}
