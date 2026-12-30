use super::client_frames::read_inputs;
use super::protocol::*;
use super::{slot_of, Connection, Event, Net, NO_PEER, SLOT_BITS};
use std::collections::{BTreeMap, HashMap};
use std::hash::BuildHasher;
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::atomic::Ordering::*;

const MAX_PACKETS_PER_TICK: u32 = 256;
const MAX_HELLOS_PER_TICK: u32 = 512;
const MIN_HELLO_BYTES: usize = 32;
const CONNECT_BYTES: usize = 17;
const BYE_BYTES: usize = 5;
const MAX_SEQ_AHEAD: u32 = 256;
const CLEANUP_EVERY: u32 = 1024;
const COOKIE_LIFETIME_TICKS: u32 = 1200;

#[derive(Default)]
pub struct Port {
    pub index: usize,
    pub clients: HashMap<u64, Client>,
    pub messages_ahead: HashMap<u32, BTreeMap<u32, Vec<u8>>>,
    pub events: Vec<(u32, Event)>,
    hellos: u32,
}

pub struct Client {
    session: u32,
    nonce: u64,
}

impl Port {
    pub fn new(index: usize) -> Port {
        Port {
            index,
            ..Port::default()
        }
    }
}

fn peer_key((ip, port): (u32, u16), port_index: usize) -> u64 {
    (ip as u64) << 32 | (port as u64) << 16 | port_index as u64
}

fn address_of(peer: u64) -> SocketAddr {
    (Ipv4Addr::from((peer >> 32) as u32), (peer >> 16) as u16).into()
}

fn port_index_of(peer: u64) -> usize {
    peer as u16 as usize
}

impl Net {
    pub(super) fn start_tick(&self, port: &mut Port) {
        port.hellos = 0;
        if self.tick.load(Relaxed) % CLEANUP_EVERY == port.index as u32 {
            port.clients
                .retain(|&peer, client| self.is_connected(client.session, peer));
            port.messages_ahead
                .retain(|&session, _| self.connection_of(session).session.load(Acquire) == session);
        }
    }

    pub(super) fn on_datagram(&self, port: &mut Port, from: (u32, u16), datagram: &[u8]) {
        let peer = peer_key(from, port.index);
        match datagram.first() {
            Some(&KIND_DATA) if datagram.len() >= DATA_HEADER_BYTES => {
                let session = u32_at(datagram, 1);
                if self.is_connected(session, peer) && self.on_data(port, session, datagram).is_err() {
                    self.disconnect(port, session, peer);
                }
            }
            Some(&KIND_HELLO) if datagram.len() >= MIN_HELLO_BYTES && port.hellos < MAX_HELLOS_PER_TICK => {
                port.hellos += 1;
                let nonce = u64_at(datagram, 1);
                let cookie = self.cookie(peer, nonce, self.cookie_period());
                self.reply(peer, KIND_CHALLENGE, nonce, &cookie.to_le_bytes());
            }
            Some(&KIND_CONNECT) if datagram.len() == CONNECT_BYTES => {
                self.on_connect(port, peer, u64_at(datagram, 1), u64_at(datagram, 9))
            }
            Some(&KIND_BYE) if datagram.len() == BYE_BYTES => {
                let session = u32_at(datagram, 1);
                if self.is_connected(session, peer) {
                    self.disconnect(port, session, peer);
                }
            }
            _ => {}
        }
    }

    fn on_connect(&self, port: &mut Port, peer: u64, nonce: u64, cookie: u64) {
        if !self.is_valid_cookie(peer, nonce, cookie) {
            return;
        }
        let existing = port.clients.get(&peer).map(|client| (client.session, client.nonce));
        if let Some((session, previous_nonce)) = existing.filter(|&(session, _)| self.is_connected(session, peer)) {
            if previous_nonce == nonce {
                return self.reply(peer, KIND_ACCEPT, nonce, &session.to_le_bytes());
            }
            self.disconnect(port, session, peer);
        }
        let Some(slot) = self.take_slot(port.index) else { return };
        let session = self.start_session(slot, peer);
        port.clients.insert(peer, Client { session, nonce });
        let addr = address_of(peer);
        port.events.push((slot, Event::Join { session, addr }));
        self.reply(peer, KIND_ACCEPT, nonce, &session.to_le_bytes());
    }

    fn start_session(&self, slot: u32, peer: u64) -> u32 {
        let session = (self.joins.fetch_add(1, Relaxed) % 0xFFFF + 1) << SLOT_BITS | slot;
        let connection = &self.connections[slot as usize];
        connection.next_seq_to_client.store(1, Relaxed);
        connection.next_seq_from_client.store(1, Relaxed);
        connection.last_heard.store(self.tick.load(Relaxed), Relaxed);
        connection.packets_this_tick.store(0, Relaxed);
        connection.peer.store(peer, Relaxed);
        connection.session.store(session, Release);
        session
    }

    fn on_data(&self, port: &mut Port, session: u32, datagram: &[u8]) -> Result<(), &'static str> {
        let connection = self.connection_of(session);
        let tick = self.tick.load(Relaxed);
        let packets = if connection.last_heard.load(Relaxed) == tick {
            connection.packets_this_tick.load(Relaxed) + 1
        } else {
            1
        };
        if packets > MAX_PACKETS_PER_TICK {
            return Err("too many packets in one tick");
        }
        connection.packets_this_tick.store(packets, Relaxed);
        connection.last_heard.store(tick, Relaxed);
        let acknowledged = u32_at(datagram, 5).max(connection.next_seq_to_client.load(Relaxed));
        connection.next_seq_to_client.store(acknowledged, Relaxed);
        if u16_at(datagram, MESSAGE_COUNT_OFFSET) == 0 {
            return Ok(());
        }
        read_messages(port, session, connection, datagram)
    }

    fn connection_of(&self, session: u32) -> &Connection {
        &self.connections[slot_of(session) as usize]
    }

    pub(super) fn is_connected(&self, session: u32, peer: u64) -> bool {
        let connection = self.connection_of(session);
        session != 0 && connection.session.load(Acquire) == session && connection.peer.load(Relaxed) == peer
    }

    fn disconnect(&self, port: &mut Port, session: u32, peer: u64) {
        self.connection_of(session).peer.store(NO_PEER, Relaxed);
        port.clients.remove(&peer);
        port.messages_ahead.remove(&session);
        port.events.push((slot_of(session), Event::Leave));
    }

    fn cookie_period(&self) -> u32 {
        self.tick.load(Relaxed) / COOKIE_LIFETIME_TICKS
    }

    fn cookie(&self, peer: u64, nonce: u64, period: u32) -> u64 {
        self.cookie_key.hash_one((peer, nonce, period))
    }

    fn is_valid_cookie(&self, peer: u64, nonce: u64, cookie: u64) -> bool {
        let period = self.cookie_period();
        [period, period.saturating_sub(1)]
            .iter()
            .any(|&period| self.cookie(peer, nonce, period) == cookie)
    }

    fn reply(&self, peer: u64, kind: u8, nonce: u64, body: &[u8]) {
        let mut datagram = vec![kind];
        datagram.extend_from_slice(&nonce.to_le_bytes());
        datagram.extend_from_slice(body);
        let _ = self.sockets[port_index_of(peer)].send_to(&datagram, address_of(peer));
    }
}

fn read_messages(port: &mut Port, session: u32, connection: &Connection, datagram: &[u8]) -> Result<(), &'static str> {
    let slot = slot_of(session);
    let Port {
        messages_ahead, events, ..
    } = port;
    let mut read = |body: &[u8]| read_inputs(body, |input| events.push((slot, Event::Input(input))));
    let mut expected = connection.next_seq_from_client.load(Relaxed);
    let mut at = DATA_HEADER_BYTES;
    for _ in 0..u16_at(datagram, MESSAGE_COUNT_OFFSET) {
        let body_at = at + MESSAGE_HEADER_BYTES;
        if datagram.len() < body_at || datagram.len() < body_at + u16_at(datagram, at + 4) as usize {
            return Err("message cut short");
        }
        let seq = u32_at(datagram, at);
        let end = body_at + u16_at(datagram, at + 4) as usize;
        let body = &datagram[body_at..end];
        if seq == expected {
            read(body)?;
            expected += 1;
            while let Some(next) = messages_ahead
                .get_mut(&session)
                .and_then(|messages| messages.remove(&expected))
            {
                read(&next)?;
                expected += 1;
            }
        } else if seq > expected && seq - expected < MAX_SEQ_AHEAD {
            messages_ahead.entry(session).or_default().insert(seq, body.to_vec());
        }
        at = end;
    }
    connection.next_seq_from_client.store(expected, Relaxed);
    Ok(())
}
