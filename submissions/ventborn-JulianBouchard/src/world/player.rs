use crate::sending::outbox::Outbox;
use std::net::SocketAddr;

pub struct Player {
    pub id: u32,
    pub session: u32,
    pub addr: SocketAddr,
    pub port_index: usize,
    pub playing: bool,
    pub layer: u8,
    pub move_seq: u32,
    pub outbox: Outbox,
    pub joined_at: u32,
    pub last_use: Option<u32>,
    pub balance: u64,
}

impl Player {
    pub fn new(id: u32, session: u32, addr: SocketAddr, port_index: usize, tick: u32) -> Player {
        Player {
            id,
            session,
            addr,
            port_index,
            playing: false,
            layer: 0,
            move_seq: 0,
            outbox: Outbox::new(),
            joined_at: tick,
            last_use: None,
            balance: 0,
        }
    }
}
