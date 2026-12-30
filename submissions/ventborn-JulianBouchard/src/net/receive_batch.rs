use std::net::UdpSocket;
use std::os::fd::AsRawFd;

pub const DATAGRAMS_PER_BATCH: usize = 128;
const MAX_DATAGRAM_BYTES: usize = 1408;
const NO_ADDRESS: libc::sockaddr_in = unsafe { std::mem::zeroed() };

pub struct ReceiveBatch {
    bytes: Vec<u8>,
    senders: Vec<libc::sockaddr_in>,
    lengths: Vec<usize>,
    #[cfg(target_os = "linux")]
    _pointed_to_by_headers: Vec<libc::iovec>,
    #[cfg(target_os = "linux")]
    headers: Vec<libc::mmsghdr>,
}

impl ReceiveBatch {
    pub fn datagram(&self, i: usize) -> ((u32, u16), &[u8]) {
        let sender = &self.senders[i];
        let ip = u32::from_be(sender.sin_addr.s_addr);
        let port = u16::from_be(sender.sin_port);
        let bytes = &self.bytes[i * MAX_DATAGRAM_BYTES..][..self.lengths[i]];
        ((ip, port), bytes)
    }
}

#[cfg(target_os = "linux")]
impl ReceiveBatch {
    pub fn new() -> ReceiveBatch {
        let mut bytes = vec![0u8; DATAGRAMS_PER_BATCH * MAX_DATAGRAM_BYTES];
        let mut senders = vec![NO_ADDRESS; DATAGRAMS_PER_BATCH];
        let mut slices: Vec<libc::iovec> = bytes
            .chunks_mut(MAX_DATAGRAM_BYTES)
            .map(|datagram| libc::iovec {
                iov_base: datagram.as_mut_ptr().cast(),
                iov_len: MAX_DATAGRAM_BYTES,
            })
            .collect();
        let headers = senders
            .iter_mut()
            .zip(&mut slices)
            .map(|(sender, slice)| header_for(sender, slice))
            .collect();
        ReceiveBatch {
            bytes,
            senders,
            lengths: vec![0; DATAGRAMS_PER_BATCH],
            _pointed_to_by_headers: slices,
            headers,
        }
    }

    pub fn receive(&mut self, socket: &UdpSocket) -> usize {
        let received = unsafe {
            libc::recvmmsg(
                socket.as_raw_fd(),
                self.headers.as_mut_ptr(),
                DATAGRAMS_PER_BATCH as u32,
                libc::MSG_DONTWAIT as _,
                std::ptr::null_mut(),
            )
        };
        let count = received.max(0) as usize;
        for (length, header) in self.lengths.iter_mut().zip(&self.headers[..count]) {
            *length = header.msg_len as usize;
        }
        count
    }
}

#[cfg(target_os = "linux")]
fn header_for(sender: &mut libc::sockaddr_in, slice: &mut libc::iovec) -> libc::mmsghdr {
    let mut header: libc::mmsghdr = unsafe { std::mem::zeroed() };
    header.msg_hdr.msg_name = (sender as *mut libc::sockaddr_in).cast();
    header.msg_hdr.msg_namelen = size_of::<libc::sockaddr_in>() as u32;
    header.msg_hdr.msg_iov = slice;
    header.msg_hdr.msg_iovlen = 1;
    header
}

#[cfg(not(target_os = "linux"))]
impl ReceiveBatch {
    pub fn new() -> ReceiveBatch {
        ReceiveBatch {
            bytes: vec![0; DATAGRAMS_PER_BATCH * MAX_DATAGRAM_BYTES],
            senders: vec![NO_ADDRESS; DATAGRAMS_PER_BATCH],
            lengths: vec![0; DATAGRAMS_PER_BATCH],
        }
    }

    pub fn receive(&mut self, socket: &UdpSocket) -> usize {
        for (i, datagram) in self.bytes.chunks_mut(MAX_DATAGRAM_BYTES).enumerate() {
            let sender = &mut self.senders[i] as *mut libc::sockaddr_in;
            let mut sender_bytes = size_of::<libc::sockaddr_in>() as u32;
            let length = unsafe {
                libc::recvfrom(
                    socket.as_raw_fd(),
                    datagram.as_mut_ptr().cast(),
                    MAX_DATAGRAM_BYTES,
                    libc::MSG_DONTWAIT,
                    sender.cast(),
                    &mut sender_bytes,
                )
            };
            if length < 0 {
                return i;
            }
            self.lengths[i] = length as usize;
        }
        DATAGRAMS_PER_BATCH
    }
}
