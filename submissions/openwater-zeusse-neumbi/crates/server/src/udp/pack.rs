//! Datagram packing (Step 02 split; Phase 2.4 single-copy direct
//! STATE streaming).
//!
//! `Packer` packs one client's tick into STATE_SEG-byte GSO segments
//! of one buffer. Reliable frames are packed first (the wire order),
//! then STATE records stream directly from grid-order spans of
//! pre-packed 13-byte records (`push_state_slice`) so every record is
//! copied exactly once; bobber frames (already serialized) and the
//! TICK_END frame follow.

use std::sync::Arc;
use tide::proto::STATE_RECORD;
use tide::udp::*;

/// Frame header of an S_STATE frame: u16 len, u8 op, u32 tick, u16 count.
const STATE_HDR: usize = 9;
/// Full STATE segment: DATA header, one S_STATE header, 105 records (+ zero padding).
pub const STATE_SEG: usize = DATA_HDR + STATE_HDR + 105 * STATE_RECORD;
const _: () = assert!(STATE_SEG == 1395 && STATE_SEG <= DGRAM_MAX);

/// Wire `seg`/`nseg` fields are `u8`: a tick may span at most 255
/// datagrams, and content (reliable/STATE/bobber) may open at most 254
/// so the final segment remains available for `S_TICK_END`. Anything
/// beyond that is deferred (reliable) or dropped (unreliable STATE),
/// never wrapped to `nseg == 0`.
pub const MAX_SEGMENTS: usize = 255;
const CONTENT_SEGMENTS: usize = MAX_SEGMENTS - 1;

/// Everything `send_tick` needs to stream this tick's unreliable tail
/// after the reliable messages, without an intermediate byte buffer.
pub struct StateOut<'a> {
    /// Contiguous grid-order ranges `[a, b)` into `rec`.
    pub spans: &'a [(u32, u32)],
    pub edge: &'a [u32], // ragged single grid-order indices into `rec`
    pub rec: &'a [[u8; STATE_RECORD]],
    /// Pre-serialized S_BOBBERS frames (may be empty).
    pub bob_frames: &'a [u8],
    pub tick: u32,
    pub move_seq: u32,
    pub x: f32,
    pub y: f32,
    pub state: u8,
    pub layer: u8,
}

#[inline] pub(super) unsafe fn gather(dst: *mut u8, dst_cap: usize, src: &[u8], ks: &[u32]) {
    if ks.is_empty() { return; }
    let last = ks.iter().fold(0, |m, &k| m.max(k)) as usize;
    assert!(last * STATE_RECORD + 16 <= src.len() && ks.len() * STATE_RECORD + 3 <= dst_cap);
    let (mut to, from) = (dst, src.as_ptr());
    // SAFETY: k <= last keeps the 16-byte read in src; i*13+16 <= len*13+3 <= dst_cap keeps the write in dst.
    for &k in ks { std::ptr::copy_nonoverlapping(from.add(k as usize * STATE_RECORD), to, 16); to = to.add(STATE_RECORD); }
}
#[inline] pub(super) fn rec_bytes(rec: &[[u8; STATE_RECORD]]) -> &[u8] { unsafe { std::slice::from_raw_parts(rec.as_ptr() as *const u8, rec.len() * STATE_RECORD) } } // SAFETY: contiguous records

/// Packs one client's tick into STATE_SEG-byte segments of one buffer.
pub struct Packer {
    buf: Vec<u8>,
    start: usize, // where the current datagram begins
    nrel_at: usize,
    n: u16,
    segs: usize,
    hdr: (u32, u32, u32, u32),
    /// Byte offset of the currently open S_STATE frame's length field,
    /// or `usize::MAX` when none is open; its records end the buffer.
    state_at: usize,
    state_count: u32,
    state_tick: u32,
    /// Reliable messages and STATE records refused past the segment cap.
    truncated: usize,
    truncated_rel: usize,
}

impl Packer {
    pub fn new(buf: Vec<u8>, hdr: (u32, u32, u32, u32)) -> Self {
        let mut p = Packer { buf, start: 0, nrel_at: 0, n: 0, segs: 0, hdr, state_at: usize::MAX, state_count: 0, state_tick: 0, truncated: 0, truncated_rel: 0 };
        p.open();
        p
    }
    fn open(&mut self) {
        self.start = self.buf.len();
        let (s, a, t, r) = self.hdr;
        self.nrel_at = put_data_header(&mut self.buf, s, a, t, r, self.segs as u8, 0);
        self.n = 0;
        self.segs += 1;
    }
    fn room(&self) -> usize {
        STATE_SEG - (self.buf.len() - self.start)
    }
    fn has_content(&self) -> bool {
        self.buf.len() - self.start > DATA_HDR
    }
    /// Patch the open STATE frame's length/count (no-op if none open).
    fn flush_state(&mut self) {
        if self.state_at == usize::MAX {
            return;
        }
        let body = (7 + self.state_count as usize * STATE_RECORD) as u16;
        self.buf[self.state_at..self.state_at + 2].copy_from_slice(&body.to_le_bytes());
        let cnt_at = self.state_at + 7;
        self.buf[cnt_at..cnt_at + 2].copy_from_slice(&(self.state_count as u16).to_le_bytes());
        self.state_at = usize::MAX;
        self.state_count = 0;
    }
    /// Close the current datagram (pad it to full size) and start the next.
    fn next(&mut self) {
        self.flush_state();
        set_nrel(&mut self.buf, self.nrel_at, self.n);
        self.buf.resize(self.start + STATE_SEG, 0);
        self.open();
    }
    /// Advance to a new segment only if opening it keeps `segs <= limit`
    /// (the segment cap reserves the last segment for `S_TICK_END`).
    fn next_within(&mut self, limit: usize) -> bool {
        // Callers count each refused unit exactly once (reliable units
        // in `truncated_rel`, everything else in `truncated`).
        if self.segs >= limit {
            return false;
        }
        self.next();
        true
    }
    /// Non-reliable content refused past the cap (STATE records / frames).
    pub fn truncated(&self) -> usize {
        self.truncated
    }
    /// Reliable messages refused past the cap; callers must not mark
    /// these sent, so they are retried on a later tick.
    pub fn truncated_rel(&self) -> usize {
        self.truncated_rel
    }
    /// Pack one reliable message. Returns false when it would exceed
    /// the segment cap; the caller must defer it (not mark it sent).
    pub fn rel(&mut self, seq: u32, body: &[u8]) -> bool {
        self.flush_state();
        if REL_HDR + body.len() > self.room() && self.has_content() && !self.next_within(CONTENT_SEGMENTS) {
            self.truncated_rel += 1;
            return false;
        }
        put_rel(&mut self.buf, seq, body);
        self.n += 1;
        true
    }
    /// Open a fresh S_STATE frame in the current datagram. The caller
    /// guarantees room for at least one record (or calls `next` first).
    fn open_state(&mut self, tick: u32) {
        debug_assert!(self.state_at == usize::MAX);
        self.state_at = self.buf.len();
        self.state_tick = tick;
        self.state_count = 0;
        self.buf.extend_from_slice(&0u16.to_le_bytes());
        self.buf.push(tide::proto::S_STATE);
        self.buf.extend_from_slice(&tick.to_le_bytes());
        self.buf.extend_from_slice(&0u16.to_le_bytes());
    }
    /// Records that fit in the open STATE frame right now. The frame
    /// header is already written, so `room()` excludes it.
    fn state_fit(&self) -> usize {
        self.room() / STATE_RECORD
    }
    /// Stream one record into the open/next STATE frame (single copy).
    pub fn push_state_one(&mut self, tick: u32, rec: &[u8; STATE_RECORD]) {
        self.push_state_slice(tick, std::slice::from_ref(rec));
    }
    /// Stream a contiguous slice of pre-packed STATE records (one
    /// bulk copy per datagram-fill), splitting frames across segments
    /// so every frame fits one STATE_SEG datagram.
    pub fn push_state_slice(&mut self, tick: u32, recs: &[[u8; STATE_RECORD]]) {
        let mut recs = recs;
        while !recs.is_empty() {
            if self.state_at == usize::MAX || self.state_tick != tick {
                self.flush_state();
                if STATE_HDR + STATE_RECORD > self.room() && self.has_content() && !self.next_within(CONTENT_SEGMENTS) {
                    self.truncated += recs.len();
                    return;
                }
                self.open_state(tick);
            }
            let fit = self.state_fit();
            if fit == 0 {
                if !self.next_within(CONTENT_SEGMENTS) {
                    self.truncated += recs.len();
                    return;
                }
                continue;
            }
            let k = fit.min(recs.len());
            // SAFETY: `recs[..k]` are `k * STATE_RECORD` valid bytes.
            let bytes = unsafe { std::slice::from_raw_parts(recs.as_ptr() as *const u8, k * STATE_RECORD) };
            self.buf.extend_from_slice(bytes);
            self.state_count += k as u32;
            recs = &recs[k..];
        }
    }
    /// Stream every span of grid-order records for this tick.
    pub fn push_state_spans(&mut self, tick: u32, spans: &[(u32, u32)], rec: &[[u8; STATE_RECORD]]) {
        for &(a, b) in spans {
            if a < b {
                self.push_state_slice(tick, &rec[a as usize..b as usize]);
            }
        }
    }
    pub fn push_state_edge(&mut self, tick: u32, rec: &[[u8; STATE_RECORD]], mut ks: &[u32]) {
        if ks.is_empty() { return; } let src = rec_bytes(rec);
        while !ks.is_empty() {
            if self.state_at == usize::MAX || self.state_tick != tick { self.flush_state(); if STATE_HDR + STATE_RECORD > self.room() && self.has_content() && !self.next_within(CONTENT_SEGMENTS) { self.truncated += ks.len(); return; } self.open_state(tick); }
            let fit = self.state_fit(); if fit == 0 { if !self.next_within(CONTENT_SEGMENTS) { self.truncated += ks.len(); return; } continue; }
            let (k, base) = (fit.min(ks.len()), self.buf.len()); let need = k * STATE_RECORD;
            debug_assert_eq!(base, self.buf.len()); self.buf.reserve(need + 3);
            unsafe { let sp = self.buf.spare_capacity_mut(); gather(sp.as_mut_ptr().cast::<u8>(), sp.len(), src, &ks[..k]); self.buf.set_len(base + need); }
            self.state_count += k as u32; ks = &ks[k..];
        }
    }
    pub fn push_tick_end(&mut self, tick: u32, move_seq: u32, x: f32, y: f32, state: u8, layer: u8) {
        self.flush_state();
        // frame: u16 len + u8 op + u32 tick + u32 seq + f32 x + f32 y + u8 + u8 = 21
        // TICK_END may use the reserved final (255th) segment.
        if 21 > self.room() && self.has_content() && !self.next_within(MAX_SEGMENTS) {
            self.truncated += 1;
            return;
        }
        self.buf.extend_from_slice(&19u16.to_le_bytes());
        self.buf.push(tide::proto::S_TICK_END);
        self.buf.extend_from_slice(&tick.to_le_bytes());
        self.buf.extend_from_slice(&move_seq.to_le_bytes());
        self.buf.extend_from_slice(&x.to_le_bytes());
        self.buf.extend_from_slice(&y.to_le_bytes());
        self.buf.push(state);
        self.buf.push(layer);
    }
    /// Unreliable frames; STATE frames are split by record to fill each datagram.
    pub fn unrel(&mut self, frames: &[u8]) {
        self.flush_state();
        let mut p = 0;
        while p + 2 <= frames.len() {
            let len = 2 + u16::from_le_bytes([frames[p], frames[p + 1]]) as usize;
            let f = &frames[p..p + len];
            p += len;
            if len <= self.room() {
                self.buf.extend_from_slice(f);
                continue;
            }
            if f[2] == tide::proto::S_STATE {
                let tick = u32::from_le_bytes([f[3], f[4], f[5], f[6]]);
                let mut recs = &f[STATE_HDR..];
                while !recs.is_empty() {
                    let fit = self.room().saturating_sub(STATE_HDR) / STATE_RECORD;
                    if fit == 0 {
                        if !self.next_within(CONTENT_SEGMENTS) {
                            self.truncated += recs.len() / STATE_RECORD;
                            break;
                        }
                        continue;
                    }
                    let k = fit.min(recs.len() / STATE_RECORD);
                    let body = 1 + 4 + 2 + k * STATE_RECORD;
                    self.buf.extend_from_slice(&(body as u16).to_le_bytes());
                    self.buf.push(tide::proto::S_STATE);
                    self.buf.extend_from_slice(&tick.to_le_bytes());
                    self.buf.extend_from_slice(&(k as u16).to_le_bytes());
                    self.buf.extend_from_slice(&recs[..k * STATE_RECORD]);
                    recs = &recs[k * STATE_RECORD..];
                }
            } else if self.has_content() && !self.next_within(CONTENT_SEGMENTS) {
                self.truncated += 1;
            } else {
                if self.has_content() && len > self.room() {
                    // fits in a fresh (still content-capped) segment break above
                    self.truncated += 1;
                    continue;
                }
                self.buf.extend_from_slice(f);
            }
        }
    }
    pub fn finish(mut self) -> (Vec<u8>, usize) {
        self.flush_state();
        set_nrel(&mut self.buf, self.nrel_at, self.n);
        // Now we know how many datagrams this tick took. The cap above
        // keeps this <= 255; clamp defensively so `nseg` can never wrap.
        let segs = self.segs.min(MAX_SEGMENTS);
        debug_assert_eq!(segs, self.segs, "packer exceeded the 255-segment wire cap");
        self.buf.truncate(segs * STATE_SEG);
        for k in 0..segs {
            self.buf[k * STATE_SEG + NSEG_AT] = segs as u8;
        }
        (self.buf, segs)
    }
}

/// Split this tick's broadcast bytes into shared reliable chunks (once per tick).
pub fn chunk_broadcast(bcast: &[u8]) -> Vec<Arc<Vec<u8>>> {
    let mut v = Vec::new();
    split_frames(bcast, |c| v.push(Arc::new(c.to_vec())));
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn over_255_segments_never_wraps_and_keeps_tick_end() {
        let mut pk = Packer::new(Vec::new(), (7, 1, 42, 2));
        // Far more STATE than fits in 255 datagrams (~106 records/segment).
        let recs = vec![[9u8; STATE_RECORD]; 40_000];
        pk.push_state_slice(42, &recs);
        assert!(pk.truncated() > 0, "overflow STATE must be counted, not wrapped");
        pk.push_tick_end(42, 3, 1.5, -2.5, 1, 0);
        let (buf, segs) = pk.finish();
        assert!(segs <= 255 && segs > 0, "segs={segs}");
        for k in 0..segs {
            assert_eq!(buf[k * STATE_SEG + NSEG_AT], segs as u8, "nseg at segment {k}");
        }
        // S_TICK_END frame (len 19, op, tick 42) must survive in the tail.
        let needle = [19u8, 0, tide::proto::S_TICK_END];
        assert!(buf.windows(3).any(|w| w == needle), "S_TICK_END preserved");
    }

    #[test]
    fn reliable_past_cap_is_refused_for_deferral() {
        let mut pk = Packer::new(Vec::new(), (7, 1, 1, 2));
        let body = vec![5u8; 1200]; // roughly one segment per message
        let mut accepted = 0usize;
        for seq in 0..400u32 {
            if pk.rel(seq, &body) {
                accepted += 1;
            }
        }
        assert!(accepted > 250 && accepted < 400, "accepted={accepted}");
        // Each refusal counted exactly once, in the reliable counter only.
        assert_eq!(pk.truncated_rel(), 400 - accepted);
        assert_eq!(pk.truncated(), 0);
        pk.push_tick_end(1, 0, 0.0, 0.0, 0, 0);
        let (_buf, segs) = pk.finish();
        assert!((1..=255).contains(&segs));
    }

    #[test]
    fn state_seg_is_exact_105_records_and_106_spills() {
        assert_eq!(DATA_HDR + STATE_HDR + 105 * STATE_RECORD, STATE_SEG);
        let recs = vec![[3u8; STATE_RECORD]; 105];
        let mut pk = Packer::new(Vec::new(), (7, 1, 1, 2));
        pk.push_state_slice(1, &recs);
        let (buf, segs) = pk.finish();
        assert_eq!((buf.len(), segs), (STATE_SEG, 1), "105 records fill one segment exactly");
        let at = DATA_HDR;
        assert_eq!(u16::from_le_bytes([buf[at], buf[at + 1]]), (7 + 105 * STATE_RECORD) as u16);
        assert_eq!((buf[at + 2], u16::from_le_bytes([buf[at + 7], buf[at + 8]])), (tide::proto::S_STATE, 105));
        assert_eq!(&buf[STATE_SEG - STATE_RECORD..], &recs[104][..], "no trailing padding");
        let recs = vec![[4u8; STATE_RECORD]; 106];
        let mut pk = Packer::new(Vec::new(), (7, 1, 1, 2));
        pk.push_state_slice(1, &recs);
        let (buf, segs) = pk.finish();
        assert_eq!(segs, 2, "106th record spills onto segment 2");
        assert_eq!(buf.len(), STATE_SEG + DATA_HDR + STATE_HDR + STATE_RECORD);
        assert_eq!(&buf[buf.len() - STATE_RECORD..], &recs[105][..]);
    }
}
