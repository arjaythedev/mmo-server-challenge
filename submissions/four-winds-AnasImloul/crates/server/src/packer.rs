use std::sync::LazyLock;
use tide::proto::{end, STATE_RECORD, S_STATE, S_TICK_END};
use tide::udp::{set_nrel, DATA_HDR, DGRAM_MAX, K_DATA, NSEG_AT, REL_HDR};

const NONE: usize = usize::MAX;
pub const STATE_HDR: usize = 2 + 1 + 4 + 2;
/// nseg is a u8. Records stop before reliable resends would, and TICK_END
/// always gets the last word.
const SEGS_REL: usize = 200;
const SEGS_REC: usize = 250;
const SEGS_ALL: usize = 255;

/// On a CPU with AVX-512, records are copied 64 bytes at a time (copy64).
static COPY64: LazyLock<bool> = LazyLock::new(avx512);
/// The most one Packer writes: every datagram full, one reliable message run over, and a record copy's overrun. It is
/// reserved once, so every write after that skips the capacity check.
const TICK_MAX: usize = (SEGS_ALL + 1) * DGRAM_MAX + 64;

#[cfg(target_arch = "x86_64")]
fn avx512() -> bool {
    std::arch::is_x86_feature_detected!("avx512f")
}

#[cfg(not(target_arch = "x86_64"))]
fn avx512() -> bool {
    false
}

/// Copies `bytes` from `s` to `d` in 64-byte moves; reads and writes up to 63 bytes past the end.
#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx512f")]
unsafe fn copy64(s: *const u8, d: *mut u8, bytes: usize) {
    use std::arch::x86_64::{__m512i, _mm512_loadu_si512, _mm512_storeu_si512};
    let mut o = 0;
    while o < bytes {
        unsafe { _mm512_storeu_si512(d.add(o) as *mut __m512i, _mm512_loadu_si512(s.add(o) as *const __m512i)) };
        o += 64;
    }
}

#[cfg(not(target_arch = "x86_64"))]
unsafe fn copy64(_s: *const u8, _d: *mut u8, _bytes: usize) {
    unreachable!("the 64-byte copy needs x86-64")
}

/// Appends `b` with no capacity check: the Packer reserved TICK_MAX when it started.
#[inline(always)]
unsafe fn put(buf: &mut Vec<u8>, b: &[u8]) {
    let at = buf.len();
    debug_assert!(buf.capacity() - at >= b.len());
    unsafe {
        std::ptr::copy_nonoverlapping(b.as_ptr(), buf.as_mut_ptr().add(at), b.len());
        buf.set_len(at + b.len());
    }
}

/// Writes one client's tick into `buf` as fixed-stride DATA datagrams
/// (zero-padded except the last), in the order the protocol wants:
/// reliable messages, then STATE records, then TICK_END.
pub struct Packer {
    segment: usize,
    base: usize,
    start: usize,
    nrel_at: usize,
    nrel: u16,
    segs: usize,
    st_at: usize,
    st_n: u16,
    hdr: (u32, u32, u32, u32),
    copy64: bool,
    /// zero bytes padding full datagrams, reliable messages and STATE frames written (for the byte breakdown)
    pub pad: usize,
    pub rels: usize,
    pub states: usize,
}

impl Packer {
    pub fn new(buf: &mut Vec<u8>, session: u32, ack: u32, tick: u32, rel_next: u32, segment: usize) -> Self {
        assert!((1395..=DGRAM_MAX).contains(&segment));
        buf.reserve(TICK_MAX);
        let mut p = Packer { segment, base: buf.len(), start: 0, nrel_at: 0, nrel: 0, segs: 0, st_at: NONE, st_n: 0, hdr: (session, ack, tick, rel_next), copy64: *COPY64, pad: 0, rels: 0, states: 0 };
        p.open(buf);
        p
    }

    fn open(&mut self, buf: &mut Vec<u8>) {
        self.start = buf.len();
        let (s, a, t, r) = self.hdr;
        let mut h = [0u8; DATA_HDR];
        h[0] = K_DATA;
        h[1..5].copy_from_slice(&s.to_le_bytes());
        h[5..9].copy_from_slice(&a.to_le_bytes());
        h[9..13].copy_from_slice(&t.to_le_bytes());
        h[13..17].copy_from_slice(&r.to_le_bytes());
        h[17] = self.segs as u8;
        unsafe { put(buf, &h) };
        self.nrel_at = self.start + DATA_HDR - 2;
        self.nrel = 0;
        self.segs += 1;
    }

    #[inline]
    fn room(&self, buf: &[u8]) -> usize {
        self.segment - (buf.len() - self.start)
    }

    fn close_state(&mut self, buf: &mut [u8]) {
        if self.st_at != NONE {
            let at = self.st_at;
            buf[at + 7..at + 9].copy_from_slice(&self.st_n.to_le_bytes());
            end(buf, at);
            self.st_at = NONE;
        }
    }

    fn next(&mut self, buf: &mut Vec<u8>, limit: usize) -> bool {
        if self.segs >= limit {
            return false;
        }
        self.close_state(buf);
        set_nrel(buf, self.nrel_at, self.nrel);
        self.pad += self.room(buf);
        let (at, n) = (buf.len(), self.room(buf));
        unsafe {
            std::ptr::write_bytes(buf.as_mut_ptr().add(at), 0, n);
            buf.set_len(at + n);
        }
        self.open(buf);
        true
    }

    pub fn rel(&mut self, buf: &mut Vec<u8>, seq: u32, body: &[u8]) -> bool {
        if REL_HDR + body.len() > self.room(buf) && !self.next(buf, SEGS_REL) {
            return false;
        }
        // a message no datagram can hold (frames are built to fit REL_MAX) must not reach the unchecked writes
        if REL_HDR + body.len() > self.room(buf) {
            return false;
        }
        let mut h = [0u8; REL_HDR];
        h[0..4].copy_from_slice(&seq.to_le_bytes());
        h[4..6].copy_from_slice(&(body.len() as u16).to_le_bytes());
        unsafe {
            put(buf, &h);
            put(buf, body);
        }
        self.nrel += 1;
        self.rels += 1;
        true
    }

    fn open_state(&mut self, buf: &mut Vec<u8>) {
        self.st_at = buf.len();
        self.states += 1;
        let mut h = [0u8; STATE_HDR];
        h[2] = S_STATE;
        h[3..7].copy_from_slice(&self.hdr.2.to_le_bytes());
        unsafe { put(buf, &h) };
        self.st_n = 0;
    }

    /// Writes the records `recs[k]` of every run [first index, count], in order. Returns how many went out (fewer when
    /// the tick ran out of datagrams). Each run is copied in 64-byte chunks (32 without AVX-512) that may run past its
    /// end into the buffer's spare room (the next write or the padding covers them), so a short run costs a couple of
    /// unaligned moves instead of a memcpy call.
    pub fn records_runs(&mut self, buf: &mut Vec<u8>, recs: &[[u8; STATE_RECORD]], runs: &[[u32; 2]]) -> usize {
        const CH: usize = 32;
        let mut done = 0;
        for &[k0, len] in runs {
            let (mut k, mut left) = (k0 as usize, len as usize);
            while left > 0 {
                if self.st_at == NONE || self.room(buf) < STATE_RECORD {
                    if self.room(buf) < STATE_HDR + STATE_RECORD && !self.next(buf, SEGS_REC) {
                        return done;
                    }
                    self.open_state(buf);
                }
                let c = (self.room(buf) / STATE_RECORD).min(left);
                let bytes = c * STATE_RECORD;
                let src = &recs[k..k + c];
                let over = if self.copy64 { 64 } else { CH };
                if (recs.len() - k - c) * STATE_RECORD >= over {
                    let at = buf.len();
                    unsafe {
                        let (s, d) = (src.as_ptr() as *const u8, buf.as_mut_ptr().add(at));
                        if self.copy64 {
                            copy64(s, d, bytes);
                        } else {
                            let mut o = 0;
                            while o < bytes {
                                std::ptr::write_unaligned(d.add(o) as *mut [u8; CH], std::ptr::read_unaligned(s.add(o) as *const [u8; CH]));
                                o += CH;
                            }
                        }
                        buf.set_len(at + bytes);
                    }
                } else {
                    unsafe { put(buf, src.as_flattened()) };
                }
                self.st_n += c as u16;
                k += c;
                left -= c;
                done += c;
            }
        }
        done
    }

    pub fn frame(&mut self, buf: &mut Vec<u8>, f: &[u8]) -> bool {
        self.close_state(buf);
        assert!(f.len() <= self.segment - DATA_HDR);
        if f.len() > self.room(buf) && !self.next(buf, SEGS_ALL) {
            return false;
        }
        unsafe { put(buf, f) };
        true
    }

    /// Returns the number of datagrams.
    pub fn finish(mut self, buf: &mut [u8]) -> usize {
        self.close_state(buf);
        set_nrel(buf, self.nrel_at, self.nrel);
        for k in 0..self.segs {
            buf[self.base + k * self.segment + NSEG_AT] = self.segs as u8;
        }
        self.segs
    }
}

pub fn tick_end(tick: u32, move_seq: u32, x: f32, y: f32, flags: u8, layer: u8) -> [u8; 21] {
    let mut f = [0u8; 21];
    f[0..2].copy_from_slice(&19u16.to_le_bytes());
    f[2] = S_TICK_END;
    f[3..7].copy_from_slice(&tick.to_le_bytes());
    f[7..11].copy_from_slice(&move_seq.to_le_bytes());
    f[11..15].copy_from_slice(&x.to_le_bytes());
    f[15..19].copy_from_slice(&y.to_le_bytes());
    f[19] = flags;
    f[20] = layer;
    f
}

#[test]
fn full_state_segments_preserve_records_and_tick_end() {
    let recs: Vec<_> = (0..215).map(|i| [i as u8; STATE_RECORD]).collect();
    let end = tick_end(8, 9, 0., 0., 0, 0);
    for segment in [1395, DGRAM_MAX] {
        let mut buf = vec![0xff; 37];
        let mut pk = Packer::new(&mut buf, 1, 1, 8, 1, segment);
        assert_eq!(pk.records_runs(&mut buf, &recs, &[[0, 20], [20, 195]]), 215);
        assert!(pk.frame(&mut buf, &end));
        assert_eq!(pk.finish(&mut buf), 3);
        for (i, d) in buf[37..].chunks(segment).enumerate() {
            let data = tide::udp::parse_data(d).unwrap();
            assert_eq!((data.seg, data.nseg, data.tick), (i as u8, 3, 8));
            let rows = &recs[i * 105..recs.len().min((i + 1) * 105)];
            let (frame, tail) = data.unrel.split_at(STATE_HDR + rows.len() * STATE_RECORD);
            assert_eq!(frame[2], S_STATE);
            assert_eq!(&frame[STATE_HDR..], rows.as_flattened());
            if i == 2 {
                assert_eq!(tail, end);
            } else {
                assert!(tail.is_empty());
                assert_eq!(&d[1395..], vec![0; segment - 1395]);
            }
        }
    }
}
