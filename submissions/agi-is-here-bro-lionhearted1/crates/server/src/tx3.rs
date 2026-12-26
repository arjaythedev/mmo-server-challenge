//! `--fan v3`, the send half: `tx2` with two changes.
//!
//! - A full STATE datagram whose records are one run of the table has only its header in
//!   the worker's buffer. The kernel gathers the records from the table itself, which
//!   nothing changes until every client is sent. These datagrams come first in a
//!   client's tick; everything else is laid out behind them as in `tx2`.
//! - Single records are copied without a bounds check each ([`gather`] checks all first).

use super::*;
use crate::game::{fan::InfoRow, pf};
use crate::simd3::List;
use std::net::SocketAddrV4;
use tide::proto::{STATE_RECORD, S_STATE};

/// Datagram size: DATA header + STATE frame header + 105 records = 1,395 bytes.
pub const SEG: usize = HEAD + PER * STATE_RECORD;
/// Records in a full datagram.
pub const PER: usize = (DGRAM_MAX - HEAD) / STATE_RECORD;
/// DATA header and STATE frame header of a datagram.
const HEAD: usize = DATA_HDR + STATE_FRAME_HDR;
/// TICK_END's bytes (u16 len, op, u32 tick, u32 seq, f32 x, f32 y, u8 flags, u8 layer).
pub const TICK_END_LEN: usize = 21;
/// Largest reliable message that fits a datagram of its own.
const REL_FIT: usize = SEG - DATA_HDR - REL_HDR;
/// Short runs are copied as one block of this many bytes (cheaper than a
/// variable-length copy); the record table and the send buffer have this much slack.
pub const SLACK: usize = 64;
/// Send once this many bytes are waiting (they stay in the L2 cache) ...
const FLUSH_BYTES: usize = 256 << 10;
/// ... or this many clients.
const FLUSH_MSGS: usize = 64;

// (tx2::enable_gso sets the sockets up for both)
const _: () = assert!(SEG == super::tx2::SEG && SEG == 1395 && SEG <= DGRAM_MAX && REL_MAX <= REL_FIT && DATA_HDR + TICK_END_LEN <= SEG);

/// A stored reliable message: its framed length in the arena and when it was last sent.
#[derive(Clone, Copy)]
struct Meta {
    len: u32,
    sent: u32,
}

/// One client's send state. Only the worker building the client touches it
/// (the receive threads only publish `peer_ack` and `recv_next` in the session).
#[derive(Default)]
pub struct Client {
    sess: Option<Arc<Session>>,
    sid: u32,
    addr: Option<SocketAddrV4>,
    /// position and tick of the last survey (see fan3)
    pub survey_tick: u32,
    pub survey_x: f32,
    pub survey_y: f32,
    pub fresh: bool,
    /// next reliable seq, seq of `metas[0]`
    next_seq: u32,
    first_seq: u32,
    /// earliest tick at which an unacked message is due again (NEVER: none waiting)
    due: u32,
    /// framed messages `seq u32, len u16, body` at `head..tail`; beyond is spare
    arena: Vec<u8>,
    head: usize,
    tail: usize,
    metas: VecDeque<Meta>,
    /// where the message being written starts (usize::MAX: none open)
    open: usize,
}

impl Client {
    pub fn new(s: &Arc<Session>) -> Client {
        // continue the session's numbering (1 for real sessions)
        let next = s.st.lock().unwrap().next_seq;
        let addr = match s.addr {
            SocketAddr::V4(a) => Some(a),
            _ => None,
        };
        Client { sid: s.id, addr, sess: Some(s.clone()), fresh: true, next_seq: next, first_seq: next, due: NEVER, open: usize::MAX, ..Default::default() }
    }
    /// Test hook: the client acked everything sent so far.
    #[cfg(test)]
    pub fn ack_all(&self) {
        if let Some(s) = &self.sess {
            s.peer_ack.store(self.next_seq, Ordering::Relaxed);
        }
    }
    /// Address of the session's fields that every tick reads, for prefetching.
    #[inline]
    pub fn acks_ptr(&self) -> *const AtomicU32 {
        // SAFETY: addr_of! computes a field's address in a live Session, reading nothing
        self.sess.as_ref().map_or(std::ptr::null(), |s| unsafe { std::ptr::addr_of!((*Arc::as_ptr(s)).recv_next) })
    }

    /// Drop what the client acked, before this tick's frames: it keeps the memory in use small.
    pub fn trim(&mut self) {
        if let Some(s) = &self.sess {
            let ack = s.peer_ack.load(Ordering::Relaxed);
            self.pop_acked(ack);
        }
    }
    /// Fetch where its next reliable message will go.
    #[inline]
    pub fn warm(&self) {
        pf(self.arena.as_ptr().wrapping_add(self.tail));
        pf(self.arena.as_ptr().wrapping_add(self.head));
        if let Some(m) = self.metas.back() {
            pf(m as *const Meta);
        }
    }

    /// Drop what the client acked. Runs only when the queue is about to be used, and never
    /// moves a message that is still being written (`open` is its place in the arena).
    fn pop_acked(&mut self, ack: u32) {
        if self.open != usize::MAX {
            return;
        }
        while self.first_seq < ack {
            let Some(m) = self.metas.pop_front() else { break };
            self.head += m.len as usize;
            self.first_seq += 1;
        }
        if self.head == self.tail {
            (self.head, self.tail) = (0, 0);
        } else if self.head >= 4096 && self.head * 2 >= self.tail {
            self.arena.copy_within(self.head..self.tail, 0);
            (self.head, self.tail) = (0, self.tail - self.head);
        }
    }
    /// Bytes waiting for an ack.
    fn backlog(&self) -> usize {
        self.tail - self.head
    }
    /// Make sure `n` more bytes fit the arena.
    #[inline]
    fn spare(&mut self, n: usize) {
        if self.arena.len() < self.tail + n {
            self.arena.resize((self.tail + n) * 3 / 2 + 64, 0);
        }
    }

    /// Append one whole frame to this tick's reliable messages (each at most
    /// REL_MAX bytes of whole frames, like `split_frames`).
    pub fn frame(&mut self, f: &[u8]) {
        self.frame_mut(f.len()).copy_from_slice(f);
    }
    /// The same for a frame of `len` bytes that the caller writes in place, all of it.
    pub fn frame_mut(&mut self, len: usize) -> &mut [u8] {
        self.spare(REL_HDR + len);
        if self.open == usize::MAX || self.tail - self.open - REL_HDR + len > REL_MAX {
            self.start();
        }
        let at = self.tail;
        self.tail += len;
        &mut self.arena[at..at + len]
    }
    /// Finish the open message and start one (its header is written by `close`).
    fn start(&mut self) {
        self.close();
        self.open = self.tail;
        self.tail += REL_HDR;
    }
    /// Append the INFO frames in rows `ks` of table `rows` (`u16 len` first, 0: `long(k)`
    /// builds the frame of row k), as [`Client::frame`] would. Each row is copied
    /// whole and only its frame's length counts. Returns the frames' bytes.
    pub fn infos(&mut self, rows: &[InfoRow], ks: &[u32], long: impl Fn(u32) -> Vec<u8>) -> u64 {
        // n rows, the headers of the messages they fill, and one row's spill
        let need = |n: usize| n * 32 + (n * 32 / (REL_MAX - 31) + 2) * REL_HDR + 32;
        let n = ks.len();
        self.spare(need(n));
        // the open message may still grow to here
        let mut full = if self.open == usize::MAX { 0 } else { self.open + REL_HDR + REL_MAX };
        let mut tail = self.tail;
        let mut bytes = 0;
        for (i, &k) in ks.iter().enumerate() {
            if let Some(&k) = ks.get(i + 8) {
                pf(rows.as_ptr().wrapping_add(k as usize));
            }
            let row = &rows[k as usize].0;
            let len = u16::from_le_bytes([row[0], row[1]]) as usize + 2;
            if tail + len > full || len == 2 {
                self.tail = tail;
                if len == 2 {
                    let f = long(k);
                    self.frame(&f);
                    bytes += f.len();
                    self.spare(need(n - i));
                } else {
                    self.start();
                }
                full = self.open + REL_HDR + REL_MAX;
                tail = self.tail;
                if len == 2 {
                    continue;
                }
            }
            self.arena[tail..tail + 32].copy_from_slice(row);
            tail += len;
            bytes += len;
        }
        self.tail = tail;
        bytes as u64
    }
    /// Append a run of whole frames.
    pub fn frames(&mut self, fs: &[u8]) {
        split_frames(fs, |chunk| {
            // a chunk may be several frames; it never exceeds REL_MAX unless it is one long frame
            self.frame(chunk)
        });
    }
    /// Finish the open message: number it and queue it.
    fn close(&mut self) {
        if self.open == usize::MAX {
            return;
        }
        let at = std::mem::replace(&mut self.open, usize::MAX);
        let body = self.tail - at - REL_HDR;
        if body > REL_FIT {
            // no frame of ours comes near this (they are cut at REL_MAX); it could never be sent
            eprintln!("fan v3: a reliable frame of {body} bytes doesn't fit a datagram, dropped");
            self.tail = at;
            return;
        }
        self.arena[at..at + 4].copy_from_slice(&self.next_seq.to_le_bytes());
        self.arena[at + 4..at + 6].copy_from_slice(&(body as u16).to_le_bytes());
        self.metas.push_back(Meta { len: (body + REL_HDR) as u32, sent: NEVER });
        self.next_seq = self.next_seq.wrapping_add(1);
        self.due = 0;
    }
}

/// One client's message in the worker's buffer.
struct Msg {
    at: usize,
    len: usize,
    /// its first datagrams' records, straight from the table: `Tx3::shared[a..b]`; their
    /// headers are in the buffer, HEAD bytes each, just before `at`
    shared: (usize, usize),
    addr: SocketAddrV4,
    /// session id, for the tests
    #[cfg_attr(not(test), allow(dead_code))]
    key: u32,
}

/// The records of one client's tick, by table index: whole runs, then single ones.
#[derive(Default)]
pub struct Picks {
    runs: Vec<(u32, u32)>,
    pub edge: List,
}

impl Picks {
    pub fn clear(&mut self) {
        self.runs.clear();
        self.edge.clear();
    }
    /// Add the records `a..b` (often empty).
    #[inline]
    pub fn run(&mut self, a: usize, b: usize) {
        if a < b {
            self.runs.push((a as u32, b as u32));
        }
    }
    /// The same without record `k` (the viewer's own).
    #[inline]
    pub fn run_but(&mut self, a: usize, b: usize, k: usize) {
        if a <= k && k < b {
            self.run(a, k);
            self.run(k + 1, b);
        } else {
            self.run(a, b);
        }
    }
}

/// Copies picked records, in order, a datagram's worth at a time.
struct Copier<'a> {
    /// the record table, SLACK bytes spare at its end
    src: &'a [u8],
    runs: std::slice::Iter<'a, (u32, u32)>,
    a: usize,
    b: usize,
    edge: &'a [u32],
}

impl Copier<'_> {
    /// The next `n` records to `dst`, which has SLACK bytes to spare after them
    /// (written over here, and then by whatever comes next).
    #[inline]
    fn copy(&mut self, dst: &mut [u8], n: usize) {
        let (mut o, mut left) = (0, n);
        while left > 0 {
            if self.a == self.b {
                match self.runs.next() {
                    Some(&(a, b)) => (self.a, self.b) = (a as usize, b as usize),
                    None => break,
                }
            }
            let k = left.min(self.b - self.a);
            let (s, len) = (self.a * STATE_RECORD, k * STATE_RECORD);
            if len <= SLACK {
                dst[o..o + SLACK].copy_from_slice(&self.src[s..s + SLACK]);
            } else {
                dst[o..o + len].copy_from_slice(&self.src[s..s + len]);
            }
            self.a += k;
            o += len;
            left -= k;
        }
        let (now, rest) = self.edge.split_at(left);
        self.edge = rest;
        gather(&mut dst[o..], self.src, now);
    }
}

/// Copy the records `ks` of table `src` to `dst`, one after the other. Each copy is 16
/// bytes: a record, and 3 more that the next one overwrites.
#[inline]
fn gather(dst: &mut [u8], src: &[u8], ks: &[u32]) {
    let last = ks.iter().fold(0, |m, &k| m.max(k)) as usize;
    assert!(last * STATE_RECORD + 16 <= src.len() && ks.len() * STATE_RECORD + 3 <= dst.len());
    let (mut to, from) = (dst.as_mut_ptr(), src.as_ptr());
    for &k in ks {
        // SAFETY: k <= last, so the first assert keeps the read inside src; copy i ends
        // at i * 13 + 16 <= ks.len() * 13 + 3, so the second keeps the write inside dst
        unsafe {
            std::ptr::copy_nonoverlapping(from.add(k as usize * STATE_RECORD), to, 16);
            to = to.add(STATE_RECORD);
        }
    }
}

/// A fan-out worker's send buffer and the messages waiting in it (all for one socket).
#[derive(Default)]
pub struct Tx3 {
    buf: Vec<u8>,
    /// end of the finished messages
    used: usize,
    msgs: Vec<Msg>,
    /// first records of the datagrams sent straight from the table
    shared: Vec<u32>,
    /// what is left of a client's runs once those are taken out
    rest: Vec<(u32, u32)>,
    send: SendBufs3,
}

impl Tx3 {
    /// Lay out one client's tick and queue it: the picked records of table `rec`, its
    /// TICK_END, and the reliable messages due. It waits in the buffer until the next
    /// flush. Returns its bytes.
    ///
    /// Everything's place is known before the first byte is written: datagrams straight
    /// from the table (only their headers, side by side), full STATE datagrams, one with
    /// the remaining records and TICK_END, then (rarely) datagrams for reliable messages
    /// that didn't fit in that one.
    #[allow(clippy::too_many_arguments)]
    pub fn queue(&mut self, sock: usize, cl: &mut Client, rec: &[u8], picks: &Picks, tick_end: &[u8; TICK_END_LEN], tick: u32, stats: &NetStats) -> u64 {
        let Some(s) = cl.sess.take() else { return 0 };
        let n = self.queue_for(sock, &s, cl, rec, picks, tick_end, tick, stats);
        cl.sess = Some(s);
        n
    }

    #[allow(clippy::too_many_arguments)]
    fn queue_for(&mut self, sock: usize, s: &Session, cl: &mut Client, rec: &[u8], picks: &Picks, tick_end: &[u8; TICK_END_LEN], tick: u32, stats: &NetStats) -> u64 {
        cl.close();
        // most clients most ticks: nothing new and nothing due, so the queue stays untouched
        let rel = cl.due <= tick;
        if rel {
            cl.pop_acked(s.peer_ack.load(Ordering::Relaxed));
            if cl.backlog() > MAX_BACKLOG {
                // the client stopped acking: drop it
                stats.slow_kicks.fetch_add(1, Ordering::Relaxed);
                s.kill.store(true, Ordering::Relaxed);
                return 0;
            }
        }

        if self.used >= FLUSH_BYTES || self.msgs.len() >= FLUSH_MSGS {
            self.flush(sock, rec, stats);
        }
        // STATE datagrams: those that are one run of the table each, then `full` ones,
        // then `last` records with TICK_END, which gets a datagram of its own if it
        // doesn't fit behind them
        let share0 = self.shared.len();
        self.rest.clear();
        let mut n = picks.edge.all().len();
        for &(mut a, b) in &picks.runs {
            while a + PER as u32 <= b {
                self.shared.push(a);
                a += PER as u32;
            }
            if a < b {
                self.rest.push((a, b));
                n += (b - a) as usize;
            }
        }
        let shares = self.shared.len() - share0;
        let (full, last) = (n / PER, n % PER);
        let last_len = if last > 0 { HEAD + last * STATE_RECORD } else { DATA_HDR };
        let alone = last_len + TICK_END_LEN > SEG;
        let states = full + 1 + alone as usize;
        // the datagram with TICK_END, without reliable messages
        let end_len = if alone { DATA_HDR } else { last_len } + TICK_END_LEN;

        // Reliable messages: as in v1, those that fit go into the datagram with TICK_END,
        // the others into datagrams of their own (receivers order them by seq)
        let is_due = |m: &Meta| m.sent == NEVER || tick.wrapping_sub(m.sent) >= RESEND_TICKS;
        let (mut n_inline, mut inline, mut extra, mut fill) = (0u16, 0usize, 0usize, SEG);
        if rel {
            for m in cl.metas.iter().filter(|m| is_due(m)) {
                let len = m.len as usize;
                if end_len + inline + len <= SEG {
                    inline += len;
                    n_inline += 1;
                } else {
                    if fill + len > SEG {
                        extra += 1;
                        fill = DATA_HDR;
                    }
                    fill += len;
                }
            }
        }
        let total = shares + states + extra;

        // room for it all
        let need = self.used + shares * HEAD + (states + extra) * SEG + SLACK;
        if self.buf.len() < need {
            // (only while the player count grows: the buffer never shrinks)
            self.buf.resize(need + need / 4 + FLUSH_BYTES, 0);
        }
        let first = self.used + shares * HEAD;
        let (heads, out) = self.buf[self.used..need].split_at_mut(shares * HEAD);

        // K_DATA, session, ack, tick, rel_next, seg, nseg, nrel; then a STATE frame's head
        let mut h = [0u8; HEAD];
        h[0] = K_DATA;
        h[1..5].copy_from_slice(&cl.sid.to_le_bytes());
        h[5..9].copy_from_slice(&s.recv_next.load(Ordering::Relaxed).to_le_bytes());
        h[9..13].copy_from_slice(&tick.to_le_bytes());
        h[13..17].copy_from_slice(&cl.next_seq.to_le_bytes());
        h[NSEG_AT] = total as u8;
        h[DATA_HDR..].copy_from_slice(&state_head(tick, PER));

        for (d, out) in heads.chunks_exact_mut(HEAD).enumerate() {
            h[NSEG_AT - 1] = d as u8;
            out.copy_from_slice(&h);
        }
        let mut from = Copier { src: rec, runs: self.rest.iter(), a: 0, b: 0, edge: picks.edge.all() };
        for d in 0..full {
            let out = &mut out[d * SEG..];
            h[NSEG_AT - 1] = (shares + d) as u8;
            out[..HEAD].copy_from_slice(&h);
            from.copy(&mut out[HEAD..], PER);
        }
        let mut seg = full;
        let mut o = full * SEG;
        if alone {
            h[NSEG_AT - 1] = (shares + seg) as u8;
            out[o..o + DATA_HDR].copy_from_slice(&h[..DATA_HDR]);
            out[o + DATA_HDR..o + HEAD].copy_from_slice(&state_head(tick, last));
            from.copy(&mut out[o + HEAD..], last);
            out[o + last_len..o + SEG].fill(0);
            seg += 1;
            o += SEG;
        }
        // the datagram with TICK_END: reliable messages, records, TICK_END
        h[NSEG_AT - 1] = (shares + seg) as u8;
        out[o..o + DATA_HDR].copy_from_slice(&h[..DATA_HDR]);
        set_nrel(out, o + DATA_HDR - 2, n_inline);
        let mut end = o + end_len + inline;
        if last > 0 && !alone {
            let at = o + DATA_HDR + inline;
            out[at..at + STATE_FRAME_HDR].copy_from_slice(&state_head(tick, last));
            from.copy(&mut out[at + STATE_FRAME_HDR..], last);
        }
        out[end - TICK_END_LEN..end].copy_from_slice(tick_end);

        if rel {
            // the same choices as above, now copying
            let (mut p, mut due) = (cl.head, NEVER);
            let (mut w, mut room) = (o + DATA_HDR, SEG - end_len);
            let (mut xb, mut xe, mut xn) = (o, SEG, 0u16); // the current extra datagram
            for m in cl.metas.iter_mut() {
                let len = m.len as usize;
                let body = &cl.arena[p..p + len];
                p += len;
                if !is_due(m) {
                    due = due.min(m.sent + RESEND_TICKS);
                    continue;
                }
                m.sent = tick;
                due = due.min(tick + RESEND_TICKS);
                if len <= room {
                    room -= len;
                    out[w..w + len].copy_from_slice(body);
                    w += len;
                    continue;
                }
                if xe + len > SEG {
                    // pad the previous datagram, start the next
                    out[end..xb + SEG].fill(0);
                    xb += SEG;
                    seg += 1;
                    h[NSEG_AT - 1] = (shares + seg) as u8;
                    out[xb..xb + DATA_HDR].copy_from_slice(&h[..DATA_HDR]);
                    (xe, xn) = (DATA_HDR, 0);
                }
                out[xb + xe..xb + xe + len].copy_from_slice(body);
                xe += len;
                xn += 1;
                set_nrel(out, xb + DATA_HDR - 2, xn);
                end = xb + xe;
            }
            cl.due = due;
            debug_assert_eq!(w, o + DATA_HDR + inline);
            debug_assert_eq!(shares + seg + 1, total);
        }
        if let Some(addr) = cl.addr {
            self.msgs.push(Msg { at: first, len: end, shared: (share0, share0 + shares), addr, key: cl.sid });
            self.used = first + end;
        } else {
            // (the server binds IPv4; there are no other clients)
            self.shared.truncate(share0);
        }
        (shares * SEG + end) as u64
    }

    /// Send everything waiting on socket `sock` and start the buffer over.
    pub fn flush(&mut self, sock: usize, rec: &[u8], stats: &NetStats) {
        if !self.msgs.is_empty() {
            let (dropped, bytes) = self.send_all(sock, rec);
            #[cfg(test)]
            testkit::log_sent(self.msgs.iter().map(|m| m.key));
            stats.bytes_out.fetch_add(bytes as u64, Ordering::Relaxed);
            if dropped > 0 {
                stats.tx_drops.fetch_add(dropped as u64, Ordering::Relaxed);
            }
            self.msgs.clear();
            self.shared.clear();
        }
        self.used = 0;
    }

    /// Test hook: message `m` as the kernel will see it.
    #[cfg(test)]
    fn whole(&self, m: &Msg, rec: &[u8]) -> Vec<u8> {
        let mut v = Vec::new();
        for (i, &k) in self.shared[m.shared.0..m.shared.1].iter().enumerate() {
            let h = m.at - (m.shared.1 - m.shared.0 - i) * HEAD;
            v.extend_from_slice(&self.buf[h..h + HEAD]);
            v.extend_from_slice(&rec[k as usize * STATE_RECORD..][..SEG - HEAD]);
        }
        v.extend_from_slice(&self.buf[m.at..m.at + m.len]);
        v
    }

    fn send_all(&mut self, sock: usize, rec: &[u8]) -> (usize, usize) {
        #[cfg(test)]
        if testkit::NOSEND.load(Ordering::Relaxed) {
            return (0, self.msgs.iter().map(|m| (m.shared.1 - m.shared.0) * SEG + m.len).sum());
        }
        #[cfg(test)]
        if testkit::CAPTURE.lock().unwrap().is_some() {
            let all: Vec<(u32, Vec<u8>)> = self.msgs.iter().map(|m| (m.key, self.whole(m, rec))).collect();
            return testkit::intercept_v2(all.iter().map(|m| (m.0, &m.1[..])), SEG).unwrap();
        }
        let step = max_segs();
        self.send.clear();
        for m in &self.msgs {
            // over --gso-segs datagrams: several messages, in order
            let shared = &self.shared[m.shared.0..m.shared.1];
            let mut head = m.at - shared.len() * HEAD;
            let mut room = 0;
            for &k in shared {
                if room == 0 {
                    self.send.start(m.addr);
                    room = step;
                }
                self.send.push(&self.buf[head..head + HEAD]);
                self.send.push(&rec[k as usize * STATE_RECORD..][..SEG - HEAD]);
                head += HEAD;
                room -= 1;
            }
            let mut own = &self.buf[m.at..m.at + m.len];
            while !own.is_empty() {
                if room == 0 {
                    self.send.start(m.addr);
                    room = step;
                }
                let (now, rest) = own.split_at(own.len().min(room * SEG));
                self.send.push(now);
                (own, room) = (rest, 0);
            }
        }
        self.send.send(&sockets()[sock])
    }
}

/// The header of a STATE frame of `n` records.
#[inline]
fn state_head(tick: u32, n: usize) -> [u8; STATE_FRAME_HDR] {
    let mut h = [0u8; STATE_FRAME_HDR];
    h[0..2].copy_from_slice(&((STATE_FRAME_HDR - 2 + n * STATE_RECORD) as u16).to_le_bytes());
    h[2] = S_STATE;
    h[3..7].copy_from_slice(&tick.to_le_bytes());
    h[7..9].copy_from_slice(&(n as u16).to_le_bytes());
    h
}

/// `sendmmsg` arrays, reused.
#[cfg(target_os = "linux")]
#[derive(Default)]
struct SendBufs3 {
    addrs: Vec<libc::sockaddr_in>,
    /// first iovec and bytes of every message
    firsts: Vec<(usize, usize)>,
    iovs: Vec<libc::iovec>,
    hdrs: Vec<libc::mmsghdr>,
}

#[cfg(target_os = "linux")]
impl SendBufs3 {
    fn clear(&mut self) {
        self.addrs.clear();
        self.firsts.clear();
        self.iovs.clear();
        self.hdrs.clear();
    }
    /// Begin a message; `push` adds its pieces.
    fn start(&mut self, v4: SocketAddrV4) {
        self.firsts.push((self.iovs.len(), 0));
        self.addrs.push(libc::sockaddr_in {
            sin_family: libc::AF_INET as libc::sa_family_t,
            sin_port: v4.port().to_be(),
            sin_addr: libc::in_addr { s_addr: u32::from_ne_bytes(v4.ip().octets()) },
            sin_zero: [0; 8],
        });
    }
    fn push(&mut self, piece: &[u8]) {
        if let Some(f) = self.firsts.last_mut() {
            f.1 += piece.len();
        }
        self.iovs.push(libc::iovec { iov_base: piece.as_ptr() as *mut _, iov_len: piece.len() });
    }
    /// Send every message. The caller keeps what the pieces point to untouched from
    /// `push` until this returns. Returns (datagrams dropped, bytes sent), and waits
    /// for a full send buffer, as `send_batch` does.
    fn send(&mut self, sock: &UdpSocket) -> (usize, usize) {
        use std::os::fd::AsRawFd;
        let n = self.firsts.len();
        assert_eq!(n, self.addrs.len());
        for (i, a) in self.addrs.iter_mut().enumerate() {
            let end = self.firsts.get(i + 1).map_or(self.iovs.len(), |f| f.0);
            let v = &mut self.iovs[self.firsts[i].0..end];
            // SAFETY: msghdr is plain data (integers and pointers); all-zero is valid
            let mut h: libc::msghdr = unsafe { std::mem::zeroed() };
            h.msg_name = a as *mut _ as *mut _;
            h.msg_namelen = std::mem::size_of::<libc::sockaddr_in>() as libc::socklen_t;
            h.msg_iov = v.as_mut_ptr();
            h.msg_iovlen = v.len() as _;
            self.hdrs.push(libc::mmsghdr { msg_hdr: h, msg_len: 0 });
        }
        let (mut done, mut bytes, mut dropped, mut waits) = (0usize, 0usize, 0usize, 0);
        while done < n {
            let rest = &mut self.hdrs[done..];
            // SAFETY: `rest` is a valid array of `rest.len()` headers; each points into
            // addrs and iovs, and those into the send buffer and the record table, none
            // of which change before this returns
            let r = unsafe { libc::sendmmsg(sock.as_raw_fd(), rest.as_mut_ptr(), rest.len() as u32, 0) };
            SENDMMSG_CALLS.fetch_add(1, Ordering::Relaxed);
            if r > 0 {
                bytes += rest[..r as usize].iter().map(|m| m.msg_len as usize).sum::<usize>();
                done += r as usize;
                continue;
            }
            match std::io::Error::last_os_error().raw_os_error() {
                Some(libc::EINTR) => {}
                Some(libc::EAGAIN) | Some(libc::ENOBUFS) => {
                    waits += 1;
                    if waits > 4 {
                        break;
                    }
                    let ms = (TX_WAIT_US.load(Ordering::Relaxed) / 1000).max(1);
                    let mut p = libc::pollfd { fd: sock.as_raw_fd(), events: libc::POLLOUT, revents: 0 };
                    // SAFETY: one valid pollfd on the stack
                    unsafe { libc::poll(&mut p, 1, ms as libc::c_int) };
                }
                // an error for this one message (e.g. a queued ICMP error): skip it
                _ => {
                    dropped += self.firsts[done].1.div_ceil(SEG);
                    done += 1;
                }
            }
        }
        (dropped + self.firsts[done..].iter().map(|f| f.1.div_ceil(SEG)).sum::<usize>(), bytes)
    }
}

#[cfg(not(target_os = "linux"))]
#[derive(Default)]
struct SendBufs3(Vec<(Vec<u8>, SocketAddrV4)>);

#[cfg(not(target_os = "linux"))]
impl SendBufs3 {
    fn clear(&mut self) {
        self.0.clear();
    }
    fn start(&mut self, addr: SocketAddrV4) {
        self.0.push((Vec::new(), addr));
    }
    fn push(&mut self, piece: &[u8]) {
        if let Some((m, _)) = self.0.last_mut() {
            m.extend_from_slice(piece);
        }
    }
    fn send(&mut self, sock: &UdpSocket) -> (usize, usize) {
        let (mut dropped, mut bytes) = (0, 0);
        for (p, a) in &self.0 {
            for d in p.chunks(SEG) {
                match sock.send_to(d, a) {
                    Ok(n) => bytes += n,
                    Err(_) => dropped += 1,
                }
            }
        }
        (dropped, bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Lossy delivery: a third of the datagrams vanish and acks come late, yet every
    /// reliable frame arrives once, in order, and every datagram is well formed.
    #[test]
    fn reliable_frames_survive_loss() {
        let mut x = 99u32;
        let mut rnd = move |n: u32| {
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            x % n
        };
        let stats = NetStats::default();
        let sess = testkit::session(7, 0, "127.0.0.1:9".parse().unwrap());
        let mut cl = Client::new(&sess);
        let mut tx = Tx3::default();
        let table: Vec<u8> = (0..400 * STATE_RECORD + SLACK).map(|i| i as u8).collect();
        // INFO rows of all lengths, every eighth name too long for a row
        let (mut rows, mut long) = (Vec::new(), Vec::new());
        for k in 0..64usize {
            let n = if k % 8 == 7 { 40 } else { 6 + k % 27 };
            let mut f = vec![k as u8 + 1; n];
            f[..2].copy_from_slice(&(n as u16 - 2).to_le_bytes());
            let mut r = [0xEEu8; 32];
            r[..2].fill(0);
            if n <= 32 {
                r[..n].copy_from_slice(&f);
            }
            rows.push(InfoRow(r));
            long.push(f);
        }
        let (mut sent, mut got) = (Vec::new(), Vec::new());
        let mut next = 0u32; // the receiver's next expected seq (the session starts at 0 here)
        let mut held: BTreeMap<u32, Vec<u8>> = BTreeMap::new();
        let mut extra = 0;
        for tick in 0..3000u32 {
            let mut picks = Picks::default();
            let (cut, recs) = (rnd(200) as usize, rnd(400) as usize);
            let recs = recs.max(cut);
            picks.run(0, cut);
            picks.run(cut, recs);
            let singles = rnd(130) as usize;
            for _ in 0..singles {
                picks.edge.push(rnd(400));
            }
            // some ticks bring a few frames, some a burst that needs datagrams of its own
            // (trim may come at any time, and INFO rows between other frames)
            for _ in 0..if tick >= 2900 { 0 } else if rnd(40) == 0 { 300 } else { rnd(4) } {
                if rnd(3) == 0 {
                    cl.trim();
                }
                if rnd(4) == 0 {
                    let ks: Vec<u32> = (0..rnd(90)).map(|_| rnd(64)).collect();
                    cl.infos(&rows, &ks, |k| long[k as usize].clone());
                    for &k in &ks {
                        let r = &rows[k as usize].0;
                        let n = r[0] as usize;
                        sent.extend_from_slice(if n == 0 { &long[k as usize] } else { &r[..n + 2] });
                    }
                }
                let most = if rnd(9) == 0 { 1200 } else { 30 };
                let len = 3 + rnd(most) as usize;
                let mut f = vec![rnd(251) as u8 + 1; len];
                f[0..2].copy_from_slice(&((len - 2) as u16).to_le_bytes());
                cl.frame(&f);
                sent.extend_from_slice(&f);
            }
            let end = [0u8; TICK_END_LEN];
            let mut end = end;
            end[0] = TICK_END_LEN as u8 - 2;
            tx.queue(0, &mut cl, &table, &picks, &end, tick, &stats);
            let m = tx.msgs.pop().unwrap();
            let msg = &tx.whole(&m, &table)[..];
            let n = msg.len().div_ceil(SEG);
            let (mut state, mut ends) = (0, 0);
            for (i, d) in msg.chunks(SEG).enumerate() {
                let p = parse_data(d).unwrap();
                assert_eq!((p.session, p.tick, p.seg as usize, p.nseg as usize), (7, tick, i, n));
                for_each_frame(p.unrel, |op, f| {
                    if op == S_STATE {
                        let k = u16::from_le_bytes([f[4], f[5]]) as usize;
                        assert_eq!(f.len(), 6 + k * STATE_RECORD);
                        state += k;
                    } else {
                        ends += 1;
                    }
                    true
                })
                .unwrap();
                extra += (p.unrel.is_empty() && !p.rel.is_empty()) as u32;
                if rnd(3) == 0 && tick < 2900 {
                    continue; // lost
                }
                for (seq, body) in p.rel {
                    if seq >= next {
                        held.insert(seq, body.to_vec());
                    }
                }
            }
            assert_eq!((state, ends), (recs + singles, 1));
            while let Some(b) = held.remove(&next) {
                got.extend_from_slice(&b);
                next += 1;
            }
            if rnd(3) == 0 {
                sess.peer_ack.store(next, Ordering::Relaxed);
            }
            tx.used = 0;
            tx.shared.clear();
        }
        assert!(extra > 50, "the overflow datagrams are not exercised");
        assert_eq!(got.len(), sent.len());
        assert!(got == sent);
        assert!(cl.backlog() == 0 || cl.due != NEVER);
    }
}
