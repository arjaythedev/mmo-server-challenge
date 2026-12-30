use super::card_queues::QueueProbe;
use super::packet::DATAGRAM_BYTES;
use super::socket_options::set_option;
use std::io::{Error, Result};
use std::mem::{size_of_val, zeroed};
use std::net::{SocketAddr, SocketAddrV4, UdpSocket};
use std::os::fd::{AsRawFd, FromRawFd};

const UDP_SEGMENT: i32 = 103;
const SEND_BUFFER_BYTES: i32 = 212_992;

pub fn open_sending_sockets(receivers: &[UdpSocket]) -> Result<Vec<UdpSocket>> {
    receivers
        .iter()
        .map(|receiver| share_port_of(receiver, open_unbound_socket()?))
        .collect()
}

pub fn open_sending_sockets_on_queue(
    receivers: &[UdpSocket],
    probe: &QueueProbe,
    queue: u32,
) -> Result<Vec<UdpSocket>> {
    receivers
        .iter()
        .map(|receiver| {
            let socket = open_unbound_socket()?;
            probe.move_to_queue(&socket, queue)?;
            share_port_of(receiver, socket)
        })
        .collect()
}

fn open_unbound_socket() -> Result<UdpSocket> {
    let fd = unsafe { libc::socket(libc::AF_INET, libc::SOCK_DGRAM | libc::SOCK_CLOEXEC, 0) };
    if fd < 0 {
        return Err(Error::last_os_error());
    }
    Ok(unsafe { UdpSocket::from_raw_fd(fd) })
}

fn share_port_of(receiver: &UdpSocket, socket: UdpSocket) -> Result<UdpSocket> {
    let SocketAddr::V4(address) = receiver.local_addr()? else {
        unreachable!("the server listens on IPv4")
    };
    let fd = socket.as_raw_fd();
    set_option(fd, libc::SOL_SOCKET, libc::SO_REUSEPORT, 1)?;
    set_option(fd, libc::SOL_SOCKET, libc::SO_SNDBUF, SEND_BUFFER_BYTES)?;
    set_option(fd, libc::IPPROTO_IP, libc::IP_MTU_DISCOVER, libc::IP_PMTUDISC_DO)?;
    set_option(fd, libc::SOL_UDP, UDP_SEGMENT, DATAGRAM_BYTES as i32)?;
    let address = to_sockaddr(address);
    let length = size_of_val(&address) as u32;
    let result = unsafe { libc::bind(fd, (&address as *const libc::sockaddr_in).cast(), length) };
    if result == 0 {
        Ok(socket)
    } else {
        Err(Error::last_os_error())
    }
}

pub fn to_sockaddr(address: SocketAddrV4) -> libc::sockaddr_in {
    let mut name: libc::sockaddr_in = unsafe { zeroed() };
    name.sin_family = libc::AF_INET as u16;
    name.sin_port = address.port().to_be();
    name.sin_addr.s_addr = u32::from_ne_bytes(address.ip().octets());
    name
}
