pub mod client_frames;
pub mod protocol;
mod receive_batch;
pub mod server_frames;
mod sessions;
#[cfg(test)]
mod tests;

use client_frames::Input;
use protocol::KIND_BYE;
use rayon::prelude::*;
use receive_batch::{ReceiveBatch, DATAGRAMS_PER_BATCH};
use sessions::Port;
use socket2::{Domain, Protocol, Socket, Type};
use std::cell::RefCell;
use std::hash::RandomState;
use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering::*};
use std::sync::{Arc, Mutex};

const SLOT_BITS: u32 = 16;
pub const MAX_PLAYERS: usize = 1 << SLOT_BITS;
const MAX_BATCHES_PER_TICK: usize = 32_768 / DATAGRAMS_PER_BATCH;
const CONSECUTIVE_SLOTS_PER_PORT: usize = 128;
const SOCKET_BUFFER_SIZES: [usize; 4] = [16 << 20, 8 << 20, 4 << 20, 2 << 20];
const NO_PEER: u64 = 0;

pub enum Event {
    Join { session: u32, addr: SocketAddr },
    Input(Input),
    Leave,
}

#[repr(align(32))]
pub struct Connection {
    session: AtomicU32,
    pub next_seq_to_client: AtomicU32,
    pub next_seq_from_client: AtomicU32,
    pub last_heard: AtomicU32,
    peer: AtomicU64,
    packets_this_tick: AtomicU32,
}

impl Connection {
    fn unused() -> Connection {
        Connection {
            session: 0.into(),
            next_seq_to_client: 1.into(),
            next_seq_from_client: 1.into(),
            last_heard: 0.into(),
            peer: NO_PEER.into(),
            packets_this_tick: 0.into(),
        }
    }
}

pub struct Net {
    pub tick: AtomicU32,
    pub connections: Vec<Connection>,
    pub sockets: Vec<UdpSocket>,
    free_slots: Vec<Mutex<Vec<u32>>>,
    pub datagrams_received: AtomicU64,
    ports: Vec<Mutex<Port>>,
    joins: AtomicU32,
    cookie_key: RandomState,
}

thread_local!(static RECEIVE_BATCH: RefCell<ReceiveBatch> = RefCell::new(ReceiveBatch::new()));

fn slot_of(session: u32) -> u32 {
    session & (MAX_PLAYERS as u32 - 1)
}

fn port_owning_slot(slot: u32, ports: usize) -> usize {
    slot as usize / CONSECUTIVE_SLOTS_PER_PORT % ports
}

fn open_socket(port: u16) -> std::io::Result<UdpSocket> {
    let socket = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
    for size in SOCKET_BUFFER_SIZES {
        if socket.set_send_buffer_size(size).is_ok() && socket.set_recv_buffer_size(size).is_ok() {
            break;
        }
    }
    #[cfg(target_os = "linux")]
    socket.set_reuse_port(true)?;
    socket.bind(&SocketAddr::from(([0, 0, 0, 0], port)).into())?;
    #[cfg(target_os = "linux")]
    crate::sending::socket_options::deliver_incoming_to_first_socket(&socket)?;
    Ok(socket.into())
}

fn free_slots_of_port(port_index: usize, ports: usize) -> Vec<u32> {
    (0..MAX_PLAYERS as u32)
        .rev()
        .filter(|&slot| port_owning_slot(slot, ports) == port_index)
        .collect()
}

impl Net {
    pub fn open(first_port: u16, port_count: u16) -> std::io::Result<Arc<Net>> {
        let ports = port_count as usize;
        Ok(Arc::new(Net {
            tick: 0.into(),
            connections: (0..MAX_PLAYERS).map(|_| Connection::unused()).collect(),
            sockets: (first_port..first_port + port_count)
                .map(open_socket)
                .collect::<std::io::Result<_>>()?,
            free_slots: (0..ports)
                .map(|index| Mutex::new(free_slots_of_port(index, ports)))
                .collect(),
            datagrams_received: 0.into(),
            ports: (0..ports).map(|index| Mutex::new(Port::new(index))).collect(),
            joins: 0.into(),
            cookie_key: RandomState::new(),
        }))
    }

    pub fn take_events(&self, mut each: impl FnMut(usize, u32, Event)) {
        self.ports
            .par_iter()
            .with_max_len(1)
            .for_each(|port| self.receive(&mut port.lock().unwrap()));
        for (port_index, port) in self.ports.iter().enumerate() {
            for (slot, event) in port.lock().unwrap().events.drain(..) {
                each(port_index, slot, event);
            }
        }
    }

    fn receive(&self, port: &mut Port) {
        self.start_tick(port);
        RECEIVE_BATCH.with_borrow_mut(|batch| {
            let mut received = 0;
            for _ in 0..MAX_BATCHES_PER_TICK {
                let count = batch.receive(&self.sockets[port.index]);
                for (from, datagram) in (0..count).map(|i| batch.datagram(i)) {
                    self.on_datagram(port, from, datagram);
                }
                received += count as u64;
                if count < DATAGRAMS_PER_BATCH {
                    break;
                }
            }
            self.datagrams_received.fetch_add(received, Relaxed);
        });
    }

    fn take_slot(&self, port_index: usize) -> Option<u32> {
        let (before, from_here) = self.free_slots.split_at(port_index);
        from_here
            .iter()
            .chain(before)
            .find_map(|slots| slots.lock().unwrap().pop())
    }

    pub fn release_slot(&self, slot: u32) {
        let port_index = port_owning_slot(slot, self.free_slots.len());
        self.free_slots[port_index].lock().unwrap().push(slot);
    }

    pub fn close(&self, port_index: usize, slot: u32, addr: SocketAddr) {
        let session = self.connections[slot as usize].session.swap(0, AcqRel);
        let mut bye = vec![KIND_BYE];
        bye.extend_from_slice(&session.to_le_bytes());
        let _ = self.sockets[port_index].send_to(&bye, addr);
    }
}
