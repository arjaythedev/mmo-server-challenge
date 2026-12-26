//! Lock-free per-client reliable arena (#147): bytes + meta owned by `View`; RX publishes `peer_ack`.
use super::pack::{Packer, STATE_SEG}; use super::session::{NEVER, RESEND_TICKS};
use crate::game::InfoRow; use std::collections::VecDeque; use tide::udp::{DATA_HDR, REL_HDR, REL_MAX};
const REL_FIT: usize = STATE_SEG - DATA_HDR - REL_HDR;

#[derive(Clone, Copy)] struct Meta { seq: u32, len: u32, sent_tick: u32 }

pub struct RelArena { // per-client reliable queue; chunk i at its meta offset from `head`
    arena: Vec<u8>,
    meta: VecDeque<Meta>,
    head: usize, tail: usize, next_seq: u32,
    due: u32, // earliest pending `sent_tick`; 0 = due now, NEVER = empty
    open: usize, // start of the open pre-framed message; usize::MAX = none
}

impl Default for RelArena {
    fn default() -> Self { Self { arena: Vec::new(), meta: VecDeque::new(), head: 0, tail: 0, next_seq: 1, due: NEVER, open: usize::MAX } }
}

impl RelArena {
    /// Drop `seq < ack`; compact once the dead prefix is >=4096 and >=half the arena.
    pub fn prune_acked(&mut self, ack: u32) {
        if self.open != usize::MAX { return; } // never move or drop an open message
        while self.meta.front().is_some_and(|m| m.seq < ack) { self.head += self.meta.pop_front().unwrap().len as usize; }
        if self.meta.is_empty() { (self.head, self.tail, self.due) = (0, 0, NEVER); return; }
        if self.head >= 4096 && self.head * 2 >= self.tail {
            self.arena.copy_within(self.head..self.tail, 0);
            self.tail -= self.head; self.head = 0;
        }
    }
    /// Pre-route own events and broadcast chunks ahead of `build_view` (WELCOME before INFO).
    pub fn begin_tick(&mut self, events: &mut Vec<u8>, bchunks: &[std::sync::Arc<Vec<u8>>], ack: Option<u32>) {
        if let Some(a) = ack { self.prune_acked(a); }
        self.frames(events);
        events.clear();
        for b in bchunks { self.frame(b); }
    }
    pub fn enqueue(&mut self, bytes: &[u8]) { // callers split via `split_frames` (framing contract)
        if self.open != usize::MAX { self.close(); } self.spare(REL_HDR + bytes.len());
        let at = self.tail; self.arena[at..at + 4].copy_from_slice(&self.next_seq.to_le_bytes()); self.arena[at + 4..at + 6].copy_from_slice(&(bytes.len() as u16).to_le_bytes());
        self.arena[at + REL_HDR..at + REL_HDR + bytes.len()].copy_from_slice(bytes); self.tail = at + REL_HDR + bytes.len();
        self.meta.push_back(Meta { seq: self.next_seq, len: (REL_HDR + bytes.len()) as u32, sent_tick: NEVER });
        self.next_seq = self.next_seq.wrapping_add(1); self.due = 0;
    }
    #[inline] fn spare(&mut self, n: usize) { if self.arena.len() < self.tail + n { self.arena.resize((self.tail + n) * 3 / 2 + 64, 0); } }
    fn start(&mut self) { self.close(); self.open = self.tail; self.tail += REL_HDR; }
    pub fn frame(&mut self, f: &[u8]) { if !f.is_empty() { self.frame_mut(f.len()).copy_from_slice(f); } }
    pub fn frame_mut(&mut self, len: usize) -> &mut [u8] {
        self.spare(REL_HDR + len); if self.open == usize::MAX || self.tail - self.open - REL_HDR + len > REL_MAX { self.start(); }
        let at = self.tail; self.tail += len; &mut self.arena[at..at + len]
    }
    pub fn frames(&mut self, mut fs: &[u8]) { while fs.len() >= 2 { let len = 2 + u16::from_le_bytes([fs[0], fs[1]]) as usize; if len > fs.len() { break; } self.frame(&fs[..len]); fs = &fs[len..]; } }
    pub fn close(&mut self) {
        if self.open == usize::MAX { return; } let at = std::mem::replace(&mut self.open, usize::MAX); let body = self.tail - at - REL_HDR;
        if body > REL_FIT { self.tail = at; return; }
        self.arena[at..at + 4].copy_from_slice(&self.next_seq.to_le_bytes()); self.arena[at + 4..at + 6].copy_from_slice(&(body as u16).to_le_bytes());
        self.meta.push_back(Meta { seq: self.next_seq, len: (body + REL_HDR) as u32, sent_tick: NEVER }); self.next_seq = self.next_seq.wrapping_add(1); self.due = 0;
    }
    pub fn infos(&mut self, rows: &[InfoRow], ks: &[u32], long: impl Fn(u32) -> Vec<u8>) -> u64 {
        if ks.is_empty() { return 0; }
        let need = |n: usize| n * 32 + (n * 32 / (REL_MAX - 31) + 2) * REL_HDR + 32; let n = ks.len(); self.spare(need(n));
        let mut full = if self.open == usize::MAX { 0 } else { self.open + REL_HDR + REL_MAX }; let (mut tail, mut bytes) = (self.tail, 0usize);
        for (i, &k) in ks.iter().enumerate() {
            #[cfg(target_arch = "x86_64")]
            if i + 8 < n { unsafe { std::arch::x86_64::_mm_prefetch(rows.as_ptr().wrapping_add(ks[i + 8] as usize) as *const i8, std::arch::x86_64::_MM_HINT_T0); } }
            let row = &rows[k as usize].0; let len = u16::from_le_bytes([row[0], row[1]]) as usize + 2;
            if tail + len > full || len == 2 {
                self.tail = tail; if len == 2 { let f = long(k); self.frame(&f); bytes += f.len(); self.spare(need(n - i)); } else { self.start(); }
                full = self.open + REL_HDR + REL_MAX; tail = self.tail; if len == 2 { continue; }
            }
            self.arena[tail..tail + 32].copy_from_slice(row); tail += len; bytes += len;
        }
        self.tail = tail; bytes as u64
    }
    pub fn backlog(&self) -> usize { (if self.open == usize::MAX { self.tail - self.head } else { self.open - self.head }) - self.meta.len() * REL_HDR }
    pub fn len(&self) -> usize { self.meta.len() }
    pub fn is_empty(&self) -> bool { self.meta.is_empty() }
    pub fn next_seq(&self) -> u32 { self.next_seq }
    pub fn due_resends(&self, tick: u32) -> usize { self.meta.iter().filter(|m| m.sent_tick != NEVER && tick.wrapping_sub(m.sent_tick) >= RESEND_TICKS).count() }
    pub fn reset(&mut self) { self.arena.clear(); self.meta.clear(); self.head = 0; self.tail = 0; self.next_seq = 1; self.due = NEVER; self.open = usize::MAX; }
    fn has_due(&self, tick: u32) -> bool { // `due==0` (fresh/unsent) never skipped; NEVER only when empty
        !self.meta.is_empty() && (self.due == 0 || self.due == NEVER || tick.wrapping_sub(self.due) >= RESEND_TICKS)
    }
    pub fn pack_due(&mut self, tick: u32, pk: &mut Packer) {
        self.pack_due_with(tick, |seq, body| pk.rel(seq, body));
    }
    /// Pack due frames through `emit` (true = accepted/stamp sent); stamp only on accept.
    pub fn pack_due_with(&mut self, tick: u32, mut emit: impl FnMut(u32, &[u8]) -> bool) {
        if !self.has_due(tick) { return; }
        let mut off = self.head;
        for m in self.meta.iter_mut() {
            let len = m.len as usize;
            if m.sent_tick == NEVER || tick.wrapping_sub(m.sent_tick) >= RESEND_TICKS {
                if emit(m.seq, &self.arena[off + REL_HDR..off + len]) { m.sent_tick = tick; }
            }
            off += len;
        }
        self.due = if self.meta.is_empty() { NEVER } else if self.meta.iter().any(|m| m.sent_tick == NEVER) { 0 } else { self.meta.iter().map(|m| m.sent_tick).max_by_key(|&st| tick.wrapping_sub(st)).unwrap() };
    }
    #[cfg(test)] pub(crate) fn snapshot(&self) -> Vec<(u32, Vec<u8>, u32)> {
        let mut off = self.head; self.meta.iter().map(|m| { let b = self.arena[off + REL_HDR..off + m.len as usize].to_vec(); off += m.len as usize; (m.seq, b, m.sent_tick) }).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::{BTreeMap, VecDeque};
    use tide::udp::parse_data;
    use crate::udp::STATE_SEG;

    #[test]
    fn lossy_delivery_preserves_order_and_exactly_once() {
        // Fast path: sent at tick 10, not due again at 11, due at 15.
        let mut a = RelArena::default(); a.enqueue(&[1, 0, 0xA0]);
        let mut pk = Packer::new(Vec::new(), (7, 1, 10, 2)); a.pack_due(10, &mut pk);
        let (buf, _) = pk.finish(); assert_eq!(parse_data(&buf).unwrap().rel.len(), 1);
        let mut pk = Packer::new(Vec::new(), (7, 1, 11, 2)); a.pack_due(11, &mut pk);
        let (buf, _) = pk.finish(); assert!(parse_data(&buf).unwrap().rel.is_empty(), "fast-path skips when nothing is due");
        assert_eq!(a.due_resends(15), 1, "due again at RESEND_TICKS");
        // Compaction: pruning 149*48B (head>=4096, head*2>=tail) moves suffix to 0.
        let mut c = RelArena::default(); for i in 0..200u32 { c.enqueue(&vec![i as u8; 48]); }
        c.prune_acked(150); assert_eq!((c.head, c.snapshot()[0].clone()), (0, (150, vec![149u8; 48], NEVER)));
        c.enqueue(&[0xAB; 48]); assert!(c.arena.len() >= c.tail, "enqueue appends at tail after compaction");
        assert_eq!(c.snapshot().last().unwrap(), &(201, vec![0xAB; 48], NEVER));
        // 500 frames over a lossy link: 33% segment drop (LCG), acks delayed 3 ticks.
        let frames: Vec<Vec<u8>> = (0..500u32).map(|i| { let mut f = (i + 1).to_le_bytes().to_vec(); f.resize(48, (i % 251) as u8); f }).collect();
        let mut arena = RelArena::default(); for f in &frames { arena.enqueue(f); } // all queued up front
        let (mut recv_next, mut delivered, mut ooo, mut ackq, mut peer_ack, mut rng, mut dropped_segs) = (1u32, Vec::new(), BTreeMap::new(), VecDeque::new(), 1u32, 0x1234_5678u32, 0usize);
        for tick in 10..10000u32 {
            ackq.push_back((tick + 3, recv_next)); while ackq.front().is_some_and(|&(t, _)| t <= tick) { peer_ack = peer_ack.max(ackq.pop_front().unwrap().1); } arena.prune_acked(peer_ack);
            let mut pk = Packer::new(Vec::new(), (7, recv_next, tick, arena.next_seq())); arena.pack_due(tick, &mut pk);
            let (buf, segs) = pk.finish(); for k in 0..segs {
                rng = rng.wrapping_mul(1664525).wrapping_add(1013904223); if (rng >> 16) % 3 == 0 { dropped_segs += 1; continue; }
                for (seq, body) in parse_data(&buf[k * STATE_SEG..((k + 1) * STATE_SEG).min(buf.len())]).unwrap().rel {
                    if seq < recv_next { continue; }
                    if seq > recv_next { ooo.entry(seq).or_insert_with(|| body.to_vec()); continue; }
                    delivered.push(body.to_vec()); recv_next += 1; while let Some(b) = ooo.remove(&recv_next) { delivered.push(b); recv_next += 1; }
                }
            }
            if delivered.len() == 500 && arena.is_empty() { break; } }
        assert!(dropped_segs > 0, "lossy link actually dropped segments");
        assert_eq!(delivered, frames, "every frame exactly once, in exact order"); assert_eq!((arena.backlog(), arena.len()), (0, 0), "empty once acked");
    }
}
