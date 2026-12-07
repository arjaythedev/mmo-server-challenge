//! UDP transport, send side.
//!
//! A client's whole tick is packed straight into the worker's send arena as
//! DGRAM_MAX-byte segments (zero-padded, so the kernel can split it with UDP
//! GSO; the last segment may be shorter). Each worker batches clients and
//! hands them to the kernel with one `sendmmsg` per run of clients on the
//! same socket. A client's datagrams for a tick go out in one GSO message, so
//! they leave in order.

use crate::net::*;
use std::sync::atomic::Ordering::*;

/// Max segments in one UDP GSO message (kernel limit is 64).
#[cfg(target_os = "linux")]
const GSO_MAX: usize = 60;
/// Flush a worker's batch at this many clients or bytes.
const BATCH: usize = 48;
const BATCH_BYTES: usize = 1 << 20;

/// Set once if the kernel refuses UDP GSO; we send plain datagrams from then on.
#[cfg(target_os = "linux")]
pub static GSO_OFF: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[derive(Clone, Copy)]
struct Ent {
    off: u32,
    len: u32,
    sock: u16,
    port: u16,
    ip: u32,
}

#[derive(Default)]
pub struct Tx {
    pub arena: Vec<u8>,
    ents: Vec<Ent>,
    #[cfg(target_os = "linux")]
    sys: Sys,
}

#[cfg(target_os = "linux")]
#[derive(Default)]
struct Sys {
    hdrs: Vec<libc::mmsghdr>,
    iovs: Vec<libc::iovec>,
    addrs: Vec<libc::sockaddr_in>,
    ctrl: Vec<[u64; 4]>,
}

// mmsghdr holds raw pointers; the vectors are only used by their owning worker.
#[cfg(target_os = "linux")]
unsafe impl Send for Sys {}

impl Tx {
    pub fn new() -> Self {
        Tx { arena: Vec::with_capacity(BATCH_BYTES + (1 << 18)), ..Default::default() }
    }

    /// Queue the bytes `start..` of the arena (whole segments) for one client.
    pub fn commit(&mut self, start: usize, sock: u16, ip: u32, port: u16) {
        self.ents.push(Ent { off: start as u32, len: (self.arena.len() - start) as u32, sock, port, ip });
    }

    pub fn should_flush(&self) -> bool {
        self.ents.len() >= BATCH || self.arena.len() >= BATCH_BYTES
    }

    pub fn flush(&mut self, net: &Net) {
        if self.ents.is_empty() {
            self.arena.clear();
            return;
        }
        let mut i = 0;
        while i < self.ents.len() {
            let s = self.ents[i].sock;
            let mut j = i + 1;
            while j < self.ents.len() && self.ents[j].sock == s {
                j += 1;
            }
            self.send_run(net, i, j);
            i = j;
        }
        self.ents.clear();
        self.arena.clear();
    }

    #[cfg(target_os = "linux")]
    fn send_run(&mut self, net: &Net, a: usize, b: usize) {
        use std::os::fd::AsRawFd;
        let gso = !GSO_OFF.load(Relaxed);
        let fd = net.socks[self.ents[a].sock as usize].as_raw_fd();
        let sys = &mut self.sys;
        sys.hdrs.clear();
        sys.iovs.clear();
        sys.addrs.clear();
        sys.ctrl.clear();
        // (offset, len, segment size or 0) per message
        let mut parts: Vec<(usize, usize, bool)> = Vec::with_capacity((b - a) * 2);
        let mut owners: Vec<usize> = Vec::with_capacity((b - a) * 2);
        for (k, e) in self.ents[a..b].iter().enumerate() {
            let (off, len) = (e.off as usize, e.len as usize);
            if gso {
                let mut p = 0;
                while p < len {
                    let n = (len - p).min(GSO_MAX * DGRAM_MAX);
                    parts.push((off + p, n, n > DGRAM_MAX));
                    owners.push(k);
                    p += n;
                }
            } else {
                let mut p = 0;
                while p < len {
                    let n = (len - p).min(DGRAM_MAX);
                    parts.push((off + p, n, false));
                    owners.push(k);
                    p += n;
                }
            }
        }
        let n = parts.len();
        sys.addrs.reserve(n);
        sys.iovs.reserve(n);
        sys.ctrl.resize(n, [0; 4]);
        for (i, &(off, len, _)) in parts.iter().enumerate() {
            let e = &self.ents[a + owners[i]];
            sys.addrs.push(libc::sockaddr_in {
                sin_family: libc::AF_INET as libc::sa_family_t,
                sin_port: e.port.to_be(),
                sin_addr: libc::in_addr { s_addr: e.ip },
                sin_zero: [0; 8],
            });
            sys.iovs.push(libc::iovec { iov_base: unsafe { self.arena.as_mut_ptr().add(off) } as *mut _, iov_len: len });
        }
        for (i, &(_, _, seg)) in parts.iter().enumerate() {
            let mut h: libc::msghdr = unsafe { std::mem::zeroed() };
            h.msg_name = &mut sys.addrs[i] as *mut _ as *mut _;
            h.msg_namelen = std::mem::size_of::<libc::sockaddr_in>() as u32;
            h.msg_iov = &mut sys.iovs[i];
            h.msg_iovlen = 1;
            if seg {
                unsafe {
                    h.msg_control = sys.ctrl[i].as_mut_ptr() as *mut _;
                    h.msg_controllen = libc::CMSG_SPACE(2) as _;
                    let c = libc::CMSG_FIRSTHDR(&h);
                    (*c).cmsg_level = libc::SOL_UDP;
                    (*c).cmsg_type = libc::UDP_SEGMENT;
                    (*c).cmsg_len = libc::CMSG_LEN(2) as _;
                    std::ptr::write_unaligned(libc::CMSG_DATA(c) as *mut u16, DGRAM_MAX as u16);
                }
            }
            sys.hdrs.push(libc::mmsghdr { msg_hdr: h, msg_len: 0 });
        }
        let (mut done, mut bytes, mut waits) = (0usize, 0u64, 0);
        let mut retry_plain = None;
        while done < n {
            let r = unsafe { libc::sendmmsg(fd, sys.hdrs[done..].as_mut_ptr(), (n - done).min(1024) as u32, 0) };
            net.stats.tx_calls.fetch_add(1, Relaxed);
            if r > 0 {
                for h in &sys.hdrs[done..done + r as usize] {
                    bytes += h.msg_len as u64;
                }
                done += r as usize;
                continue;
            }
            let err = std::io::Error::last_os_error();
            match err.raw_os_error() {
                Some(libc::EINTR) => continue,
                Some(libc::EAGAIN) if waits < 4 => {
                    // socket buffer full: wait a moment for the NIC to drain it
                    waits += 1;
                    let mut p = libc::pollfd { fd, events: libc::POLLOUT, revents: 0 };
                    unsafe { libc::poll(&mut p, 1, 2) };
                }
                Some(libc::EIO) | Some(libc::EINVAL) | Some(libc::ENOPROTOOPT) if gso && parts[done].2 => {
                    // no UDP GSO here: send plain datagrams from now on
                    eprintln!("udp: GSO unavailable ({err}); sending plain datagrams");
                    GSO_OFF.store(true, Relaxed);
                    retry_plain = Some(a + owners[done]);
                    break;
                }
                _ => {
                    // drop the rest of this run (it's one tick's data; reliable parts get resent)
                    let lost: usize = parts[done..].iter().map(|p| p.1.div_ceil(DGRAM_MAX)).sum();
                    net.stats.tx_drops.fetch_add(lost as u64, Relaxed);
                    break;
                }
            }
        }
        let dgrams: usize = parts[..done].iter().map(|p| p.1.div_ceil(DGRAM_MAX)).sum();
        net.stats.dgrams_out.fetch_add(dgrams as u64, Relaxed);
        net.stats.bytes_out.fetch_add(bytes, Relaxed);
        if let Some(from) = retry_plain {
            // the rest of this run again, without GSO
            self.send_run(net, from, b);
        }
    }

    #[cfg(not(target_os = "linux"))]
    fn send_run(&mut self, net: &Net, a: usize, b: usize) {
        let (mut bytes, mut n, mut drops) = (0u64, 0u64, 0u64);
        for e in &self.ents[a..b] {
            let addr = std::net::SocketAddr::from((e.ip.to_ne_bytes(), e.port));
            for d in self.arena[e.off as usize..(e.off + e.len) as usize].chunks(DGRAM_MAX) {
                match net.socks[e.sock as usize].send_to(d, addr) {
                    Ok(k) => {
                        bytes += k as u64;
                        n += 1;
                    }
                    Err(_) => drops += 1,
                }
            }
        }
        net.stats.dgrams_out.fetch_add(n, Relaxed);
        net.stats.bytes_out.fetch_add(bytes, Relaxed);
        net.stats.tx_drops.fetch_add(drops, Relaxed);
    }
}

/// Packs one client's tick into DGRAM_MAX-byte segments at the end of `buf`:
/// reliable messages first, then STATE records (split to fill each segment),
/// then TICK_END in the last segment.
pub struct Packer<'a> {
    pub buf: &'a mut Vec<u8>,
    base: usize,
    seg0: usize,
    segs: usize,
    nrel: u16,
    hdr: [u8; DATA_HDR],
}

pub const S_STATE: u8 = 0x82;
pub const S_TICK_END: u8 = 0x87;
const STATE_HDR: usize = 2 + 1 + 4 + 2;
const TICK_END_LEN: usize = 2 + 1 + 18;
pub const REC: usize = 13;

impl<'a> Packer<'a> {
    pub fn new(buf: &'a mut Vec<u8>, sid: u32, ack: u32, tick: u32, rel_next: u32) -> Self {
        let mut hdr = [0u8; DATA_HDR];
        hdr[0] = K_DATA;
        hdr[1..5].copy_from_slice(&sid.to_le_bytes());
        hdr[5..9].copy_from_slice(&ack.to_le_bytes());
        hdr[9..13].copy_from_slice(&tick.to_le_bytes());
        hdr[13..17].copy_from_slice(&rel_next.to_le_bytes());
        let base = buf.len();
        let mut p = Packer { buf, base, seg0: base, segs: 0, nrel: 0, hdr };
        p.open();
        p
    }

    fn open(&mut self) {
        self.seg0 = self.buf.len();
        self.hdr[17] = self.segs as u8;
        self.buf.extend_from_slice(&self.hdr);
        self.nrel = 0;
        self.segs += 1;
    }

    #[inline]
    fn room(&self) -> usize {
        DGRAM_MAX - (self.buf.len() - self.seg0)
    }

    fn next(&mut self) {
        let at = self.seg0 + 19;
        self.buf[at..at + 2].copy_from_slice(&self.nrel.to_le_bytes());
        self.buf.resize(self.seg0 + DGRAM_MAX, 0);
        self.open();
    }

    pub fn rel(&mut self, seq: u32, body: &[u8]) {
        if REL_HDR + body.len() > self.room() {
            self.next();
        }
        self.buf.extend_from_slice(&seq.to_le_bytes());
        self.buf.extend_from_slice(&(body.len() as u16).to_le_bytes());
        self.buf.extend_from_slice(body);
        self.nrel += 1;
    }

    /// STATE frames for whole 13-byte records, filling each segment.
    pub fn state(&mut self, tick: u32, mut recs: &[u8]) {
        while !recs.is_empty() {
            let room = self.room();
            if room < STATE_HDR + REC {
                self.next();
                continue;
            }
            let k = ((room - STATE_HDR) / REC).min(recs.len() / REC);
            let body = 1 + 4 + 2 + k * REC;
            self.buf.extend_from_slice(&(body as u16).to_le_bytes());
            self.buf.push(S_STATE);
            self.buf.extend_from_slice(&tick.to_le_bytes());
            self.buf.extend_from_slice(&(k as u16).to_le_bytes());
            self.buf.extend_from_slice(&recs[..k * REC]);
            recs = &recs[k * REC..];
        }
    }

    pub fn tick_end(&mut self, tick: u32, move_seq: u32, x: f32, y: f32, flags: u8, layer: u8) {
        // u16 len, op, then 18 bytes: tick, lastMoveSeq, x, y, flags, layer
        let mut f = [0u8; TICK_END_LEN];
        if self.room() < f.len() {
            self.next();
        }
        f[0..2].copy_from_slice(&((TICK_END_LEN - 2) as u16).to_le_bytes());
        f[2] = S_TICK_END;
        f[3..7].copy_from_slice(&tick.to_le_bytes());
        f[7..11].copy_from_slice(&move_seq.to_le_bytes());
        f[11..15].copy_from_slice(&x.to_le_bytes());
        f[15..19].copy_from_slice(&y.to_le_bytes());
        f[19] = flags;
        f[20] = layer;
        self.buf.extend_from_slice(&f);
    }

    /// Close the last segment and stamp `nseg` on every segment. Returns the
    /// start offset of this client's bytes.
    pub fn finish(self) -> usize {
        let at = self.seg0 + 19;
        self.buf[at..at + 2].copy_from_slice(&self.nrel.to_le_bytes());
        for k in 0..self.segs {
            self.buf[self.base + k * DGRAM_MAX + NSEG_AT] = self.segs as u8;
        }
        self.base
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packs_whole_records_and_ends_with_tick_end() {
        let mut buf = vec![0xEEu8; 7]; // someone else's bytes before ours
        let recs: Vec<u8> = (0..300 * REC).map(|i| (i % 251) as u8).collect();
        let mut p = Packer::new(&mut buf, 9, 3, 77, 5);
        p.rel(4, &[1, 2, 3]);
        p.state(77, &recs);
        p.tick_end(77, 1, 10.0, 20.0, 0, 0);
        let base = p.finish();
        assert_eq!(base, 7);
        let ours = &buf[7..];
        let segs = ours.len().div_ceil(DGRAM_MAX);
        assert!(ours.len() > (segs - 1) * DGRAM_MAX);
        let mut got = Vec::new();
        let mut tick_end = 0;
        for (k, d) in ours.chunks(DGRAM_MAX).enumerate() {
            assert_eq!(d[0], K_DATA);
            assert_eq!(d[17] as usize, k);
            assert_eq!(d[18] as usize, segs);
            let nrel = u16::from_le_bytes([d[19], d[20]]) as usize;
            let mut p = DATA_HDR;
            for _ in 0..nrel {
                let len = u16::from_le_bytes([d[p + 4], d[p + 5]]) as usize;
                p += REL_HDR + len;
            }
            while p + 2 <= d.len() {
                let len = u16::from_le_bytes([d[p], d[p + 1]]) as usize;
                if len == 0 {
                    break;
                }
                let op = d[p + 2];
                if op == S_STATE {
                    let n = u16::from_le_bytes([d[p + 7], d[p + 8]]) as usize;
                    assert_eq!(len, 7 + n * REC);
                    got.extend_from_slice(&d[p + 9..p + 9 + n * REC]);
                } else {
                    assert_eq!(op, S_TICK_END);
                    assert_eq!(len, 19, "TICK_END is op + 18 bytes");
                    assert_eq!(k, segs - 1);
                    tick_end += 1;
                }
                p += 2 + len;
            }
        }
        assert_eq!(got, recs);
        assert_eq!(tick_end, 1);
    }
}
