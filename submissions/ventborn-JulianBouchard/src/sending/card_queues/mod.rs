#[cfg(test)]
mod tests;

use super::socket_options::{filter_step, set_filter};
use std::fs::{read_dir, read_to_string};
use std::io::{Error, Result};
use std::mem::{size_of, zeroed};
use std::net::{Ipv4Addr, SocketAddr, UdpSocket};
use std::os::fd::{AsRawFd, RawFd};
use std::time::Duration;

const MAX_ATTEMPTS: usize = 1000;
const PROBE_TIMEOUT: Duration = Duration::from_secs(1);
const PACKET_HASH: u32 = (libc::SKF_AD_OFF + libc::SKF_AD_RXHASH) as u32;
const UDP_HEADER_BYTES: u32 = 8;

pub struct NetworkCard {
    pub queues: u32,
    core_of_queue: Vec<Option<usize>>,
}

impl NetworkCard {
    pub fn on_default_route() -> Option<NetworkCard> {
        let name = name_on_default_route(&read_to_string("/proc/net/route").ok()?)?;
        let queues = read_dir(format!("/sys/class/net/{name}/queues"))
            .ok()?
            .flatten()
            .filter(|queue| queue.file_name().to_string_lossy().starts_with("tx-"))
            .count();
        let interrupts = read_to_string("/proc/interrupts").ok()?;
        let core_of_queue = (0..queues)
            .map(|queue| core_handling_interrupt(interrupt_of_queue(&interrupts, &name, queue)?))
            .collect();
        (queues > 1).then_some(NetworkCard {
            queues: queues as u32,
            core_of_queue,
        })
    }

    pub fn queue_of_physical_core(&self, core: usize) -> Option<u32> {
        let siblings = read_to_string(format!(
            "/sys/devices/system/cpu/cpu{core}/topology/thread_siblings_list"
        ))
        .unwrap_or_default();
        self.queue_of_core(first_number_in(&siblings).unwrap_or(core))
    }

    fn queue_of_core(&self, core: usize) -> Option<u32> {
        self.core_of_queue
            .iter()
            .position(|&c| c == Some(core))
            .map(|queue| queue as u32)
    }
}

fn name_on_default_route(routes: &str) -> Option<String> {
    routes
        .lines()
        .map(|line| line.split_whitespace().collect::<Vec<_>>())
        .find(|fields| fields.len() > 7 && fields[1] == "00000000" && fields[7] == "00000000")
        .map(|fields| fields[0].to_string())
}

fn interrupt_of_queue(interrupts: &str, card: &str, queue: usize) -> Option<u32> {
    let is_this_queue = |name: &str| {
        name.strip_prefix(card)
            .is_some_and(|rest| rest.starts_with('-') && rest.rsplit('-').next() == Some(&queue.to_string()))
    };
    let line = interrupts
        .lines()
        .find(|line| line.split_whitespace().last().is_some_and(is_this_queue))?;
    line.split(':').next()?.trim().parse().ok()
}

fn core_handling_interrupt(interrupt: u32) -> Option<usize> {
    read_to_string(format!("/proc/irq/{interrupt}/effective_affinity_list"))
        .ok()?
        .trim()
        .parse()
        .ok()
}

fn first_number_in(list: &str) -> Option<usize> {
    list.split(|c: char| !c.is_ascii_digit()).next()?.parse().ok()
}

pub struct QueueProbe {
    echo: UdpSocket,
    queues: u32,
}

impl QueueProbe {
    pub fn new(queues: u32) -> Result<QueueProbe> {
        let echo = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0))?;
        echo.set_read_timeout(Some(PROBE_TIMEOUT))?;
        shorten_packets_to_queue_number(echo.as_raw_fd(), queues)?;
        Ok(QueueProbe { echo, queues })
    }

    // Linux picks the send queue from the socket's hash, and every connect() draws a new random hash.
    pub fn move_to_queue(&self, socket: &UdpSocket, queue: u32) -> Result<()> {
        for _ in 0..MAX_ATTEMPTS {
            socket.connect(self.address()?)?;
            socket.send(&vec![0; self.queues as usize])?;
            if self.receive()?.0 == queue {
                return disconnect_keeping_hash(socket.as_raw_fd());
            }
        }
        Err(Error::other("this kernel does not keep a socket on one queue"))
    }

    fn receive(&self) -> Result<(u32, SocketAddr)> {
        let (length, from) = self.echo.recv_from(&mut vec![0; self.queues as usize])?;
        Ok((length as u32 - 1, from))
    }

    fn address(&self) -> Result<SocketAddr> {
        self.echo.local_addr()
    }
}

// Computes the queue from the packet's hash as the kernel does, and cuts the packet to queue + 1 bytes.
fn shorten_packets_to_queue_number(socket: RawFd, queues: u32) -> Result<()> {
    use libc::{
        BPF_ABS, BPF_ADD, BPF_ALU, BPF_AND, BPF_K, BPF_LD, BPF_MEM, BPF_MISC, BPF_MUL, BPF_RET, BPF_RSH, BPF_ST,
        BPF_TAX, BPF_W, BPF_X,
    };
    const BPF_A: u32 = 0x10;
    let mut steps = [
        filter_step(BPF_LD | BPF_W | BPF_ABS, PACKET_HASH),
        filter_step(BPF_ST, 0),
        filter_step(BPF_ALU | BPF_RSH | BPF_K, 16),
        filter_step(BPF_ALU | BPF_MUL | BPF_K, queues),
        filter_step(BPF_MISC | BPF_TAX, 0),
        filter_step(BPF_LD | BPF_MEM, 0),
        filter_step(BPF_ALU | BPF_AND | BPF_K, 0xFFFF),
        filter_step(BPF_ALU | BPF_MUL | BPF_K, queues),
        filter_step(BPF_ALU | BPF_RSH | BPF_K, 16),
        filter_step(BPF_ALU | BPF_ADD | BPF_X, 0),
        filter_step(BPF_ALU | BPF_RSH | BPF_K, 16),
        filter_step(BPF_ALU | BPF_ADD | BPF_K, UDP_HEADER_BYTES + 1),
        filter_step(BPF_RET | BPF_A, 0),
    ];
    set_filter(socket, libc::SO_ATTACH_FILTER, &mut steps)
}

fn disconnect_keeping_hash(socket: RawFd) -> Result<()> {
    let mut no_peer: libc::sockaddr = unsafe { zeroed() };
    no_peer.sa_family = libc::AF_UNSPEC as u16;
    let result = unsafe { libc::connect(socket, &no_peer, size_of::<libc::sockaddr>() as u32) };
    if result == 0 {
        Ok(())
    } else {
        Err(Error::last_os_error())
    }
}
