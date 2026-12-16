pub mod actions;
#[doc(hidden)]
pub mod bench;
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
#[cfg(test)]
mod vis_ref;
pub mod net;
mod server;
mod stats;
mod tick;
#[cfg(test)]
mod fuzz;
use std::net::IpAddr;
use tide::map::TerrainMap;

pub struct Config {
    pub bind: IpAddr,
    pub port: u16,
    pub seed: u64,
    pub workers: usize,
    /// Test hook: the first tick's number (always 0 in the real server).
    #[doc(hidden)]
    pub start_tick: u32,
    /// The terrain map (`load_terrain`); the hotspot path depends on it.
    pub map: TerrainMap,
}

/// The map at `path` (--terrain), which must exist and be valid; with no path, `default` (main: terrain.txt
/// in the working directory, and run.sh runs from the entry folder) if it exists, else the open map. Logs which one.
pub fn load_terrain(path: Option<&str>, default: &str) -> Result<TerrainMap, String> {
    let path = match path {
        Some(p) => p,
        None if std::path::Path::new(default).exists() => default,
        None => {
            eprintln!("terrain: no {default}, open map");
            return Ok(TerrainMap::open());
        }
    };
    let m = TerrainMap::load(path)?;
    let s = m.validate().map_err(|e| format!("{path}: invalid map: {}", e.join("; ")))?;
    // spawns ignore the map and layer 0 walks without it (actions::step)
    if m.cells.iter().any(|&c| c & 1 == 0) {
        return Err(format!("{path}: the server supports only maps that allow layer 0 in every cell"));
    }
    eprintln!("terrain: {path} ({} layers, free {:X}, hotspot {:X}, {} hotspot cells)", s.layers, m.free, m.hot, (0..s.cells).filter(|&i| m.is_hot(i)).count());
    Ok(m)
}

/// Blocks running the server on `port..port + 16`; returns early only if a port can't be bound.
pub fn run(cfg: Config) -> std::io::Result<()> {
    server::run(cfg)
}
