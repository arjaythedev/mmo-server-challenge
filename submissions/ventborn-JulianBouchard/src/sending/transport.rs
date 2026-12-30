#[cfg(target_os = "linux")]
pub use linux::Transport;
#[cfg(not(target_os = "linux"))]
pub use portable::Transport;

#[cfg(target_os = "linux")]
mod linux {
    use crate::net::Net;
    use crate::sending::card_queues::{NetworkCard, QueueProbe};
    use crate::sending::cores::core_of_thread;
    use crate::sending::packet::PendingPackets;
    use crate::sending::segmented_sender::SegmentedSender;
    use crate::sending::sending_sockets::{open_sending_sockets, open_sending_sockets_on_queue};
    use std::net::{SocketAddr, UdpSocket};
    use std::ops::Range;

    pub struct Transport(SegmentedSender);

    impl Transport {
        pub fn one_per_thread(net: &Net, threads: usize) -> Vec<Transport> {
            let card = NetworkCard::on_default_route();
            let probe = card.as_ref().and_then(|card| QueueProbe::new(card.queues).ok());
            let sockets_on_own_queue = |thread: usize| -> Option<Vec<UdpSocket>> {
                let queue = card.as_ref()?.queue_of_physical_core(core_of_thread(thread))?;
                open_sending_sockets_on_queue(&net.sockets, probe.as_ref()?, queue).ok()
            };
            let mut threads_with_own_queue = 0;
            let transports = (0..threads)
                .map(|thread| {
                    let sockets = match sockets_on_own_queue(thread) {
                        Some(sockets) => {
                            threads_with_own_queue += 1;
                            sockets
                        }
                        None => open_sending_sockets(&net.sockets).expect("cannot open the sending sockets"),
                    };
                    Transport(SegmentedSender::new(sockets))
                })
                .collect();
            println!("{threads_with_own_queue} of {threads} send threads have their own network card queue");
            transports
        }

        pub fn add(&mut self, port_index: usize, to: SocketAddr, pieces: Range<usize>) {
            let SocketAddr::V4(to) = to else {
                unreachable!("the server listens on IPv4")
            };
            self.0.add(port_index, to, pieces);
        }

        pub fn send(&mut self, packets: &PendingPackets) -> u64 {
            self.0.send(packets)
        }
    }
}

#[cfg(not(target_os = "linux"))]
mod portable {
    use crate::net::Net;
    use crate::sending::packet::{PendingPackets, DATAGRAM_BYTES};
    use std::net::{SocketAddr, UdpSocket};
    use std::ops::Range;

    pub struct Transport {
        sockets: Vec<UdpSocket>,
        waiting: Vec<(usize, SocketAddr, Range<usize>)>,
    }

    impl Transport {
        pub fn one_per_thread(net: &Net, threads: usize) -> Vec<Transport> {
            let clone_sockets = || {
                net.sockets
                    .iter()
                    .map(|socket| socket.try_clone().expect("cannot clone a socket"))
                    .collect()
            };
            (0..threads)
                .map(|_| Transport {
                    sockets: clone_sockets(),
                    waiting: vec![],
                })
                .collect()
        }

        pub fn add(&mut self, port_index: usize, to: SocketAddr, pieces: Range<usize>) {
            self.waiting.push((port_index, to, pieces));
        }

        pub fn send(&mut self, packets: &PendingPackets) -> u64 {
            let mut failed = 0;
            for (port_index, to, pieces) in self.waiting.drain(..) {
                for datagram in packets.to_bytes(pieces).chunks(DATAGRAM_BYTES) {
                    failed += self.sockets[port_index].send_to(datagram, to).is_err() as u64;
                }
            }
            failed
        }
    }
}
