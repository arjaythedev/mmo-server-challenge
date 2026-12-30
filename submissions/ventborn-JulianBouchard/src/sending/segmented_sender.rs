use super::packet::{PendingPackets, DATAGRAM_BYTES};
use super::sending_sockets::to_sockaddr;
use std::io::{Error, ErrorKind};
use std::mem::{size_of, zeroed};
use std::net::{SocketAddrV4, UdpSocket};
use std::ops::Range;
use std::os::fd::{AsRawFd, RawFd};

const DATAGRAMS_PER_BUNDLE: usize = 46;
const BUNDLE_BYTES: usize = DATAGRAM_BYTES * DATAGRAMS_PER_BUNDLE;
const MAX_SLICES_PER_BUNDLE: usize = libc::UIO_MAXIOV as usize;

struct Bundle {
    to: libc::sockaddr_in,
    slices: Range<usize>,
}

struct Port {
    socket: UdpSocket,
    waiting: Vec<(SocketAddrV4, Range<usize>)>,
}

pub struct SegmentedSender {
    ports: Vec<Port>,
    bundles: Vec<Bundle>,
    slices: Vec<libc::iovec>,
    headers: Vec<libc::mmsghdr>,
}

// The raw pointers in slices and headers are only used during the send call that wrote them.
unsafe impl Send for SegmentedSender {}

impl SegmentedSender {
    pub fn new(sockets: Vec<UdpSocket>) -> SegmentedSender {
        let ports = sockets
            .into_iter()
            .map(|socket| Port {
                socket,
                waiting: vec![],
            })
            .collect();
        SegmentedSender {
            ports,
            bundles: vec![],
            slices: vec![],
            headers: vec![],
        }
    }

    pub fn add(&mut self, port_index: usize, to: SocketAddrV4, pieces: Range<usize>) {
        self.ports[port_index].waiting.push((to, pieces));
    }

    pub fn send(&mut self, packets: &PendingPackets) -> u64 {
        let SegmentedSender {
            ports,
            bundles,
            slices,
            headers,
        } = self;
        let mut failed = 0;
        for port in ports {
            bundles.clear();
            slices.clear();
            headers.clear();
            for (to, pieces) in port.waiting.drain(..) {
                add_bundles(to_sockaddr(to), packets.slices(pieces), bundles, slices);
            }
            headers.extend(bundles.iter_mut().map(|bundle| header_for(bundle, slices)));
            failed += send_messages(port.socket.as_raw_fd(), headers);
        }
        failed
    }
}

fn add_bundles<'a>(
    to: libc::sockaddr_in,
    parts: impl Iterator<Item = &'a [u8]>,
    bundles: &mut Vec<Bundle>,
    slices: &mut Vec<libc::iovec>,
) {
    let mut first_slice = slices.len();
    let mut room = BUNDLE_BYTES;
    for mut part in parts {
        while !part.is_empty() {
            if room == 0 || slices.len() - first_slice == MAX_SLICES_PER_BUNDLE {
                assert!(room == 0, "one bundle needs more slices than the kernel accepts");
                bundles.push(Bundle {
                    to,
                    slices: first_slice..slices.len(),
                });
                first_slice = slices.len();
                room = BUNDLE_BYTES;
            }
            let (now, later) = part.split_at(part.len().min(room));
            slices.push(libc::iovec {
                iov_base: now.as_ptr().cast_mut().cast(),
                iov_len: now.len(),
            });
            room -= now.len();
            part = later;
        }
    }
    bundles.push(Bundle {
        to,
        slices: first_slice..slices.len(),
    });
}

fn header_for(bundle: &mut Bundle, slices: &mut [libc::iovec]) -> libc::mmsghdr {
    let mut header: libc::mmsghdr = unsafe { zeroed() };
    header.msg_hdr.msg_name = (&mut bundle.to as *mut libc::sockaddr_in).cast();
    header.msg_hdr.msg_namelen = size_of::<libc::sockaddr_in>() as u32;
    header.msg_hdr.msg_iovlen = bundle.slices.len() as _;
    header.msg_hdr.msg_iov = slices[bundle.slices.clone()].as_mut_ptr();
    header
}

fn send_messages(socket: RawFd, headers: &mut [libc::mmsghdr]) -> u64 {
    let mut done = 0;
    let mut failed = 0;
    let mut flags = libc::MSG_DONTWAIT;
    while done < headers.len() {
        let left = &mut headers[done..];
        let sent = unsafe { libc::sendmmsg(socket, left.as_mut_ptr(), left.len() as u32, flags as _) };
        if sent > 0 {
            done += sent as usize;
            flags = libc::MSG_DONTWAIT;
            continue;
        }
        match Error::last_os_error().kind() {
            ErrorKind::WouldBlock => flags = 0,
            ErrorKind::Interrupted => {}
            _ => {
                failed += 1;
                done += 1;
            }
        }
    }
    failed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sending::card_queues::QueueProbe;
    use crate::sending::packet::Piece;
    use crate::sending::sending_sockets::{open_sending_sockets, open_sending_sockets_on_queue};
    use std::net::{Ipv4Addr, SocketAddr};
    use std::time::Duration;

    const LENGTHS: [usize; 7] = [
        1,
        700,
        DATAGRAM_BYTES,
        DATAGRAM_BYTES + 1,
        3 * DATAGRAM_BYTES,
        BUNDLE_BYTES,
        BUNDLE_BYTES + 2 * DATAGRAM_BYTES + 5,
    ];

    fn receiver_with_shared_port() -> UdpSocket {
        let socket = socket2::Socket::new(socket2::Domain::IPV4, socket2::Type::DGRAM, None).unwrap();
        socket.set_reuse_port(true).unwrap();
        socket.bind(&SocketAddr::from((Ipv4Addr::LOCALHOST, 0)).into()).unwrap();
        socket.into()
    }

    fn ipv4_address_of(socket: &UdpSocket) -> SocketAddrV4 {
        match socket.local_addr().unwrap() {
            SocketAddr::V4(address) => address,
            SocketAddr::V6(_) => unreachable!("the tests only use IPv4"),
        }
    }

    fn test_byte(client: usize, i: usize, round: u8) -> u8 {
        (i * 7 + client) as u8 ^ round
    }

    fn receive_exactly(client: &UdpSocket, length: usize, server: SocketAddrV4) -> Vec<u8> {
        client.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let (mut received, mut datagram) = (vec![], [0; 2000]);
        while received.len() < length {
            let (size, from) = client.recv_from(&mut datagram).unwrap();
            assert!(size == DATAGRAM_BYTES || received.len() + size == length);
            assert_eq!(from, SocketAddr::V4(server));
            received.extend_from_slice(&datagram[..size]);
        }
        received
    }

    fn check_every_client_gets_its_bytes(open_senders: impl Fn(&[UdpSocket]) -> std::io::Result<Vec<UdpSocket>>) {
        let receiver = receiver_with_shared_port();
        let server = ipv4_address_of(&receiver);
        let mut sender = SegmentedSender::new(open_senders(&[receiver]).unwrap());
        let clients = LENGTHS.map(|length| (UdpSocket::bind("127.0.0.1:0").unwrap(), length));
        for round in 0..3 {
            let (mut bytes, mut pieces) = (vec![], vec![]);
            for (c, (client, length)) in clients.iter().enumerate() {
                let (start, first_piece) = (bytes.len(), pieces.len());
                bytes.extend((0..*length).map(|i| test_byte(c, i, round)));
                let middle = start + length / 3;
                let first_in_table = c % 2 == 1;
                pieces.push(Piece {
                    in_table: first_in_table,
                    start,
                    length: middle - start,
                });
                pieces.push(Piece {
                    in_table: !first_in_table,
                    start: middle,
                    length: bytes.len() - middle,
                });
                sender.add(0, ipv4_address_of(client), first_piece..pieces.len());
            }
            let unreachable_client = SocketAddrV4::new(*server.ip(), 0);
            sender.add(0, unreachable_client, 0..1);
            assert_eq!(sender.send(&PendingPackets::new(&bytes, &bytes, &pieces)), 1);
            for (c, (client, length)) in clients.iter().enumerate() {
                let expected: Vec<u8> = (0..*length).map(|i| test_byte(c, i, round)).collect();
                assert!(receive_exactly(client, *length, server) == expected, "client {c}");
            }
        }
    }

    #[test]
    fn every_byte_reaches_its_own_client_in_order_even_past_the_bundle_limit() {
        check_every_client_gets_its_bytes(open_sending_sockets);
        let probe = QueueProbe::new(8).unwrap();
        for queue in [0, 5] {
            check_every_client_gets_its_bytes(|receivers| open_sending_sockets_on_queue(receivers, &probe, queue));
        }
    }
}
