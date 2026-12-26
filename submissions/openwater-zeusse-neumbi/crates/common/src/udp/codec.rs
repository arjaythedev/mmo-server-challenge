use std::time::Duration;

pub const K_HELLO: u8 = 1;
pub const K_CHALLENGE: u8 = 2;
pub const K_CONNECT: u8 = 3;
pub const K_ACCEPT: u8 = 4;
pub const K_DATA: u8 = 5;
pub const K_BYE: u8 = 6;

/// Largest datagram either side sends: fits a 1500-byte MTU path with room
/// for IP/UDP headers and tunnels.
pub const DGRAM_MAX: usize = 1400;
/// Largest reliable message body (whole frames only).
pub const REL_MAX: usize = 1300;
pub const DATA_HDR: usize = 1 + 4 + 4 + 4 + 4 + 1 + 1 + 2;
/// Offset of the `nseg` byte in a DATA header.
pub const NSEG_AT: usize = 18;
pub const REL_HDR: usize = 4 + 2;
pub const HELLO_MIN: usize = 32;

/// Client resends an unacked reliable message after this long.
pub const CLIENT_RESEND: Duration = Duration::from_millis(250);
/// Client acks at most this often when it has nothing else to send.
pub const CLIENT_ACK_EVERY: Duration = Duration::from_millis(100);
/// Clients send something at least this often, so the server knows they're
/// alive (a player standing still may have nothing else to send).
pub const CLIENT_KEEPALIVE: Duration = Duration::from_secs(1);

pub fn put_data_header(out: &mut Vec<u8>, session: u32, ack: u32, tick: u32, rel_next: u32, seg: u8, nseg: u8) -> usize {
    out.push(K_DATA);
    out.extend_from_slice(&session.to_le_bytes());
    out.extend_from_slice(&ack.to_le_bytes());
    out.extend_from_slice(&tick.to_le_bytes());
    out.extend_from_slice(&rel_next.to_le_bytes());
    out.push(seg);
    out.push(nseg);
    let at = out.len();
    out.extend_from_slice(&0u16.to_le_bytes());
    at
}

pub fn set_nrel(out: &mut [u8], at: usize, n: u16) {
    out[at..at + 2].copy_from_slice(&n.to_le_bytes());
}

pub fn put_rel(out: &mut Vec<u8>, seq: u32, body: &[u8]) {
    out.extend_from_slice(&seq.to_le_bytes());
    out.extend_from_slice(&(body.len() as u16).to_le_bytes());
    out.extend_from_slice(body);
}

/// A parsed DATA datagram.
pub struct Data<'a> {
    pub session: u32,
    pub ack: u32,
    pub tick: u32,
    pub rel_next: u32,
    pub seg: u8,
    pub nseg: u8,
    pub rel: Vec<(u32, &'a [u8])>,
    pub unrel: &'a [u8],
}

pub fn parse_data(d: &[u8]) -> Option<Data<'_>> {
    if d.len() < DATA_HDR || d[0] != K_DATA {
        return None;
    }
    let u32at = |i: usize| u32::from_le_bytes(d[i..i + 4].try_into().unwrap());
    let (session, ack, tick, rel_next) = (u32at(1), u32at(5), u32at(9), u32at(13));
    let (seg, nseg) = (d[17], d[18]);
    let nrel = u16::from_le_bytes([d[19], d[20]]) as usize;
    let mut p = DATA_HDR;
    let mut rel = Vec::with_capacity(nrel);
    for _ in 0..nrel {
        if d.len() < p + REL_HDR {
            return None;
        }
        let seq = u32at(p);
        let len = u16::from_le_bytes([d[p + 4], d[p + 5]]) as usize;
        p += REL_HDR;
        if d.len() < p + len {
            return None;
        }
        rel.push((seq, &d[p..p + len]));
        p += len;
    }
    // unreliable frames run until the end or until zero padding
    let mut e = p;
    while e + 2 <= d.len() {
        let len = u16::from_le_bytes([d[e], d[e + 1]]) as usize;
        if len == 0 || e + 2 + len > d.len() {
            break;
        }
        e += 2 + len;
    }
    Some(Data { session, ack, tick, rel_next, seg, nseg, rel, unrel: &d[p..e] })
}

/// Split a run of whole frames into chunks of at most `REL_MAX` bytes, cut at
/// frame boundaries. A single frame larger than that gets a chunk of its own.
pub fn split_frames(buf: &[u8], mut f: impl FnMut(&[u8])) {
    let mut start = 0;
    let mut p = 0;
    while p + 2 <= buf.len() {
        let len = 2 + u16::from_le_bytes([buf[p], buf[p + 1]]) as usize;
        if p + len > buf.len() {
            break;
        }
        if p + len - start > REL_MAX && p > start {
            f(&buf[start..p]);
            start = p;
        }
        p += len;
    }
    if p > start {
        f(&buf[start..p]);
    }
}

/// Is this whole-frame run made only of frames for the unreliable lane?
pub fn is_unreliable_op(op: u8) -> bool {
    op == crate::proto::S_STATE || op == crate::proto::S_TICK_END
}
