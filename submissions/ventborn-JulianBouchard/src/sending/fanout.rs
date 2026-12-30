use super::outbox::ReliableBytes;
use super::packet::{TickPacket, TickSummary, DATAGRAM_BYTES};
use super::transport::Transport;
use crate::net::Net;
use crate::visibility::crowd::Crowd;
use crate::visibility::view::ViewWriter;
use crate::world::player::Player;
use std::ops::AddAssign;
use std::sync::atomic::Ordering::Relaxed;
use std::sync::Mutex;
use std::time::Instant;

const SLOTS_PER_CHUNK: usize = 128;
const TIME_ONE_PLAYER_IN: usize = 7;
const SEND_WHEN_BUFFERED: usize = 128 * 1024;

#[derive(Clone, Copy, Default)]
pub struct SendTotals {
    pub datagrams: u64,
    pub bytes: u64,
    pub failed: u64,
    pub new_reliable_bytes: u64,
    pub repeated_reliable_bytes: u64,
    pub building_nanos: u64,
    pub kernel_nanos: u64,
}

impl AddAssign for SendTotals {
    fn add_assign(&mut self, other: SendTotals) {
        self.datagrams += other.datagrams;
        self.bytes += other.bytes;
        self.failed += other.failed;
        self.new_reliable_bytes += other.new_reliable_bytes;
        self.repeated_reliable_bytes += other.repeated_reliable_bytes;
        self.building_nanos += other.building_nanos;
        self.kernel_nanos += other.kernel_nanos;
    }
}

#[derive(Clone, Copy)]
pub struct Acknowledgements {
    pub next_seq_to_client: u32,
    pub next_seq_from_client: u32,
}

#[derive(Default)]
pub struct PacketBuilder {
    view: ViewWriter,
    pub packet: TickPacket,
}

impl PacketBuilder {
    pub fn build(
        &mut self,
        slot: u32,
        player: &mut Player,
        tick: u32,
        crowd: &Crowd,
        acknowledgements: Acknowledgements,
    ) -> ReliableBytes {
        let outbox = &mut player.outbox;
        outbox.drop_acknowledged(acknowledgements.next_seq_to_client);
        self.packet.begin();
        self.view
            .write_view(crowd, slot, tick, &mut self.packet, &mut outbox.frames);
        outbox.split_new_frames_into_messages();
        let reliable_bytes = outbox.write_due_messages(tick, &mut self.packet);
        let summary = TickSummary {
            session: player.session,
            next_seq_from_client: acknowledgements.next_seq_from_client,
            tick,
            next_seq_to_client: outbox.next_seq(),
            move_seq: player.move_seq,
            position: crowd.position(slot),
            flags: crowd.flags[slot as usize],
            layer: player.layer,
        };
        self.packet.finish(&summary, &crowd.table.records);
        reliable_bytes
    }
}

struct SendThread {
    builder: PacketBuilder,
    transport: Transport,
}

#[derive(Clone, Copy)]
struct TickContext<'a> {
    tick: u32,
    crowd: &'a Crowd,
    net: &'a Net,
}

pub struct Fanout {
    threads: Vec<Mutex<SendThread>>,
}

impl Fanout {
    pub fn new(net: &Net) -> Fanout {
        let threads = Transport::one_per_thread(net, rayon::current_num_threads())
            .into_iter()
            .map(|transport| {
                Mutex::new(SendThread {
                    builder: PacketBuilder::default(),
                    transport,
                })
            })
            .collect();
        Fanout { threads }
    }

    pub fn send_all(&mut self, tick: u32, players: &mut [Option<Box<Player>>], crowd: &Crowd, net: &Net) -> SendTotals {
        let context = TickContext { tick, crowd, net };
        let chunks = Mutex::new(players.chunks_mut(SLOTS_PER_CHUNK).enumerate());
        let totals_per_thread = rayon::broadcast(|worker| {
            let mut thread = self.threads[worker.index()].lock().unwrap();
            let mut totals = SendTotals::default();
            let next_chunk = || chunks.lock().unwrap().next();
            while let Some((chunk, players)) = next_chunk() {
                for (i, player) in players.iter_mut().enumerate() {
                    if let Some(player) = player.as_mut().filter(|player| player.playing) {
                        let slot = (chunk * SLOTS_PER_CHUNK + i) as u32;
                        thread.serve(slot, player, context, &mut totals);
                    }
                }
            }
            thread.send_buffered(crowd, &mut totals);
            totals
        });
        let mut totals = SendTotals::default();
        totals_per_thread.into_iter().for_each(|of_thread| totals += of_thread);
        totals
    }
}

impl SendThread {
    fn serve(&mut self, slot: u32, player: &mut Player, context: TickContext, totals: &mut SendTotals) {
        let TickContext { tick, crowd, net } = context;
        let connection = &net.connections[slot as usize];
        let acknowledgements = Acknowledgements {
            next_seq_to_client: connection.next_seq_to_client.load(Relaxed),
            next_seq_from_client: connection.next_seq_from_client.load(Relaxed),
        };
        let started = (slot as usize).is_multiple_of(TIME_ONE_PLAYER_IN).then(Instant::now);
        let reliable_bytes = self.builder.build(slot, player, tick, crowd, acknowledgements);
        if let Some(started) = started {
            totals.building_nanos += started.elapsed().as_nanos() as u64 * TIME_ONE_PLAYER_IN as u64;
        }
        let packet = &self.builder.packet;
        let length = packet.length();
        totals.datagrams += length.div_ceil(DATAGRAM_BYTES) as u64;
        totals.bytes += length as u64;
        totals.new_reliable_bytes += reliable_bytes.new;
        totals.repeated_reliable_bytes += reliable_bytes.repeated;
        self.transport.add(player.port_index, player.addr, packet.pieces());
        if packet.buffered_bytes() > SEND_WHEN_BUFFERED {
            self.send_buffered(crowd, totals);
        }
    }

    fn send_buffered(&mut self, crowd: &Crowd, totals: &mut SendTotals) {
        let started = Instant::now();
        let packet = &mut self.builder.packet;
        totals.failed += self.transport.send(&packet.pending(&crowd.table.records));
        packet.clear();
        totals.kernel_nanos += started.elapsed().as_nanos() as u64;
    }
}
