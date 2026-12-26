use super::{pack::{StateOut, MAX_SEGMENTS, STATE_SEG}, rel_arena::RelArena, session::Session, sockopt, tx::{self, SendScratch, MAX_SEGS}};
#[cfg(feature = "bench")] use super::tx::{COUNTERS, FLUSH_SEND_MAX_NS};
use crate::net::NetStats;
use std::{net::{SocketAddr, UdpSocket}, os::fd::AsRawFd, sync::{atomic::Ordering, OnceLock}};
use tide::{proto::STATE_RECORD, udp::{set_nrel, DATA_HDR, K_DATA, NSEG_AT, REL_HDR}};
const STATE_HDR: usize = 9;
const PER: usize = 105; const HEAD: usize = DATA_HDR + STATE_HDR;
const CONTENT_SEGMENTS: usize = MAX_SEGMENTS - 1; const FLUSH_MSGS: usize = 64; const FLUSH_BUF: usize = 256 * 1024;
const _: () = assert!(HEAD + PER * STATE_RECORD == STATE_SEG);
const _: () = assert!(MAX_SEGS * 2 + 1 <= libc::UIO_MAXIOV as usize);
fn parse_iovec_enabled(raw: Option<&str>) -> bool { raw.map(str::trim) != Some("0") }
fn parse_zerocopy_enabled(raw: Option<&str>) -> bool { raw.map(str::trim) != Some("0") }
fn iovec_enabled() -> bool {
    static V: OnceLock<bool> = OnceLock::new();
    *V.get_or_init(|| parse_iovec_enabled(std::env::var("TIDE_TX_IOVEC").ok().as_deref()))
}
fn zerocopy_enabled() -> bool {
    static V: OnceLock<bool> = OnceLock::new();
    *V.get_or_init(|| parse_zerocopy_enabled(std::env::var("TIDE_TX_ZEROCOPY").ok().as_deref()))
}
pub(super) fn active() -> bool {
    cfg!(target_os = "linux") && iovec_enabled() && super::txmode::tx_mode() == super::txmode::TxMode::Inline && !super::session::sockets().is_empty()
}
#[derive(Clone, Copy)]
struct Msg { at: usize, len: usize, shared: (usize, usize), own_segs: u32, addr: SocketAddr }
#[derive(Default)]
pub(super) struct IovecBatch {
    buf: Vec<u8>, msgs: Vec<Msg>, shared: Vec<usize>, rest: Vec<(u32, u32)>, descs: Vec<(u32, u32)>,
    rec_ptr: *const [u8; STATE_RECORD], rec_len: usize, sock: Option<usize>, nmsgs: usize, has_shared: bool, sc: SendScratch,
}
#[inline]
fn write_data_hdr(dst: &mut [u8], hdr: (u32, u32, u32, u32), seg: u8) {
    dst[0] = K_DATA;
    dst[1..5].copy_from_slice(&hdr.0.to_le_bytes()); dst[5..9].copy_from_slice(&hdr.1.to_le_bytes());
    dst[9..13].copy_from_slice(&hdr.2.to_le_bytes()); dst[13..17].copy_from_slice(&hdr.3.to_le_bytes());
    dst[17] = seg; dst[18] = 0; dst[19..21].copy_from_slice(&0u16.to_le_bytes());
}
impl IovecBatch {
    fn reset(&mut self) {
        self.buf.clear(); self.msgs.clear(); self.shared.clear(); self.rest.clear();
        self.sock = None; self.nmsgs = 0; self.has_shared = false; self.rec_ptr = std::ptr::null(); self.rec_len = 0;
    }
    pub(super) fn needs_flush(&self) -> bool { self.nmsgs >= FLUSH_MSGS || self.buf.len() >= FLUSH_BUF }
    fn stage(&mut self, sock: usize, addr: SocketAddr, hdr: (u32, u32, u32, u32), arena: &mut RelArena, tick: u32, stats: &NetStats, out: &StateOut, zerocopy: bool) -> (u64, usize, u64) {
        self.stage_with(sock, addr, hdr, arena, tick, stats, out, zerocopy, &|b: &mut IovecBatch, stats: &NetStats| b.flush(stats))
    }
    #[allow(clippy::too_many_arguments)]
    fn stage_with<F: Fn(&mut IovecBatch, &NetStats) -> u64>(&mut self, sock: usize, addr: SocketAddr, hdr: (u32, u32, u32, u32), arena: &mut RelArena, tick: u32, stats: &NetStats, out: &StateOut, zerocopy: bool, flush: &F) -> (u64, usize, u64) {
        let (rec_ptr, rec_len) = (out.rec.as_ptr(), out.rec.len());
        let mut flush_ns = 0u64;
        if !self.msgs.is_empty() && (self.sock != Some(sock) || (self.has_shared && (self.rec_ptr != rec_ptr || self.rec_len != rec_len))) { flush_ns = flush(self, stats); }
        self.sock = Some(sock); let shared_start = self.shared.len(); self.rest.clear();
        let rel_reserve = if arena.is_empty() { 0 } else { arena.len().min((2 * (arena.backlog() + arena.len() * REL_HDR)) / (STATE_SEG - DATA_HDR) + 1).min(CONTENT_SEGMENTS) };
        let max_shared = CONTENT_SEGMENTS - rel_reserve;
        for &(mut a, b) in out.spans { if zerocopy { while a < b && a + PER as u32 <= b && self.shared.len() - shared_start < max_shared { self.shared.push(a as usize); a += PER as u32; } } if a < b { self.rest.push((a, b)); } }
        let shares = self.shared.len() - shared_start;
        if shares > 0 {
            if !self.has_shared { self.rec_ptr = rec_ptr; self.rec_len = rec_len; self.has_shared = true; }
            let head_at = self.buf.len(); self.buf.resize(head_at + shares * HEAD, 0);
            for k in 0..shares {
                let seg = &mut self.buf[head_at + k * HEAD..head_at + (k + 1) * HEAD]; write_data_hdr(seg, hdr, k as u8);
                let s = &mut seg[DATA_HDR..]; s[0..2].copy_from_slice(&((7 + PER * STATE_RECORD) as u16).to_le_bytes()); s[2] = tide::proto::S_STATE;
                s[3..7].copy_from_slice(&out.tick.to_le_bytes()); s[7..9].copy_from_slice(&(PER as u16).to_le_bytes());
            }
        }
        let own_at = self.buf.len();
        let (own_segs, own_len, trunc, trunc_rel) = {
            let mut own = Own { buf: &mut self.buf, hdr, shares, own_at, seg_start: own_at, seg_len: 0, seg_open: false, nrel_at: 0, n: 0, own_segs: 0, state_at: usize::MAX, state_count: 0, state_tick: 0, trunc: 0, trunc_rel: 0 };
            arena.pack_due_with(tick, |seq, body| own.rel(seq, body));
            for &(a, b) in &self.rest { if a < b { own.state_span(out.tick, &out.rec[a as usize..b as usize]); } }
            own.state_edge(out.tick, out.rec, out.edge); own.unrel(out.bob_frames); own.push_tick_end(out.tick, out.move_seq, out.x, out.y, out.state, out.layer); own.finish()
        };
        let total = shares + own_segs; debug_assert!((1..=MAX_SEGMENTS).contains(&total), "iovec packer exceeded 255 segments");
        let head_at = own_at - shares * HEAD;
        for k in 0..shares { self.buf[head_at + k * HEAD + NSEG_AT] = total as u8; }
        for j in 0..own_segs { self.buf[own_at + j * STATE_SEG + NSEG_AT] = total as u8; }
        self.msgs.push(Msg { at: own_at, len: own_len, shared: (shared_start, self.shared.len()), own_segs: own_segs as u32, addr });
        self.nmsgs += total.div_ceil(MAX_SEGS); ((shares * STATE_SEG + own_len) as u64, trunc + trunc_rel, flush_ns)
    }
    pub(super) fn flush(&mut self, stats: &NetStats) -> u64 {
        if self.msgs.is_empty() { return 0; }
        let idx = self.sock.unwrap_or(0);
        match super::session::sockets().get(idx) { Some(sock) => self.flush_to(sock, sockopt::socket_gso(idx), stats), None => { self.reset(); 0 } }
    }
    fn flush_to(&mut self, sock: &UdpSocket, gso: bool, stats: &NetStats) -> u64 {
        if self.msgs.is_empty() { return 0; }
        #[cfg(feature = "bench")] let t0 = std::time::Instant::now();
        self.sc.clear(); self.descs.clear();
        let (mut attempted, mut total_segs) = (0usize, 0usize);
        let (buf_ptr, rec_ptr, rec_len) = (self.buf.as_ptr(), self.rec_ptr, self.rec_len);
        for m in &self.msgs {
            let head_at = m.at - (m.shared.1 - m.shared.0) * HEAD;
            let (is_v6, addr_idx) = self.sc.stage_addr(&m.addr); let (mut si, mut own_off, mut own_left) = (m.shared.0, 0usize, m.own_segs as usize);
            while si < m.shared.1 || own_left > 0 {
                let (iov0, mut iovn, mut segs_in_msg) = (self.sc.iovs.len(), 0usize, 0usize);
                while si < m.shared.1 && segs_in_msg < MAX_SEGS {
                    let hptr = unsafe { buf_ptr.add(head_at + (si - m.shared.0) * HEAD) } as *mut _;
                    self.sc.iovs.push(libc::iovec { iov_base: hptr, iov_len: HEAD });
                    let off = self.shared[si]; assert!(off + PER <= rec_len, "shared STATE record out of bounds");
                    let rec = unsafe { std::slice::from_raw_parts(rec_ptr.add(off), PER) };
                    self.sc.iovs.push(libc::iovec { iov_base: rec.as_ptr() as *mut _, iov_len: PER * STATE_RECORD });
                    iovn += 2; attempted += STATE_SEG; si += 1; segs_in_msg += 1;
                }
                if own_left > 0 && segs_in_msg < MAX_SEGS {
                    let take = own_left.min(MAX_SEGS - segs_in_msg); let bytes = if take == own_left { m.len - own_off } else { take * STATE_SEG };
                    let optr = unsafe { buf_ptr.add(m.at + own_off) } as *mut _;
                    self.sc.iovs.push(libc::iovec { iov_base: optr, iov_len: bytes });
                    iovn += 1; attempted += bytes; own_off += bytes; own_left -= take; segs_in_msg += take;
                }
                debug_assert!(segs_in_msg > 0 && iovn <= libc::UIO_MAXIOV as usize);
                self.sc.addr_idx.push((is_v6, addr_idx)); self.sc.segs.push(segs_in_msg);
                self.descs.push((iov0 as u32, iovn as u32)); total_segs += segs_in_msg;
            }
        }
        let nmsgs = self.descs.len();
        self.sc.msgs.clear();
        if !gso { self.sc.cmsgs.clear(); self.sc.cmsgs.resize(nmsgs, [0u64; 4]); }
        for mi in 0..nmsgs {
            let (is_v6, ai) = self.sc.addr_idx[mi]; let mut h: libc::msghdr = unsafe { std::mem::zeroed() };
            let (name, nlen) = if is_v6 {
                ((&mut self.sc.addrs_v6[ai as usize] as *mut libc::sockaddr_in6).cast(), std::mem::size_of::<libc::sockaddr_in6>() as libc::socklen_t)
            } else {
                ((&mut self.sc.addrs_v4[ai as usize] as *mut libc::sockaddr_in).cast(), std::mem::size_of::<libc::sockaddr_in>() as libc::socklen_t)
            };
            h.msg_name = name; h.msg_namelen = nlen;
            let (i0, n) = self.descs[mi]; h.msg_iov = unsafe { self.sc.iovs.as_mut_ptr().add(i0 as usize) }; h.msg_iovlen = n as _;
            if self.sc.segs[mi] > 1 && !gso { sockopt::stage_segment_cmsg(&mut h, &mut self.sc.cmsgs[mi], STATE_SEG as u16); }
            self.sc.msgs.push(libc::mmsghdr { msg_hdr: h, msg_len: 0 });
        }
        let fd = sock.as_raw_fd();
        let (dropped, bytes, _calls) = tx::send_loop(
            &mut self.sc.msgs, &self.sc.segs,
            |msgs| { let r = unsafe { libc::sendmmsg(fd, msgs.as_mut_ptr(), msgs.len() as u32, 0) }; if r < 0 { Err(std::io::Error::last_os_error().raw_os_error().unwrap_or(0)) } else { Ok(r as usize) } },
            || { let mut pfd = libc::pollfd { fd, events: libc::POLLOUT, revents: 0 }; unsafe { libc::poll(&mut pfd, 1, 1) }; },
        );
        stats.bytes_out.fetch_add(bytes as u64, Ordering::Relaxed);
        if dropped > 0 { stats.tx_drops.fetch_add(dropped as u64, Ordering::Relaxed); }
        #[cfg(feature = "bench")] let elapsed = {
            let (ns, c) = (t0.elapsed().as_nanos() as u64, &COUNTERS);
            c.calls.fetch_add(_calls as u64, Ordering::Relaxed); c.messages.fetch_add(nmsgs as u64, Ordering::Relaxed);
            c.segments.fetch_add(total_segs as u64, Ordering::Relaxed); c.attempted.fetch_add(attempted as u64, Ordering::Relaxed);
            c.sent.fetch_add(bytes as u64, Ordering::Relaxed); c.dropped.fetch_add(dropped as u64, Ordering::Relaxed);
            c.send_ns.fetch_add(ns, Ordering::Relaxed); FLUSH_SEND_MAX_NS.fetch_max(ns, Ordering::Relaxed);
            ns
        };
        #[cfg(not(feature = "bench"))] let elapsed = { let _ = (attempted, total_segs); 0u64 };
        self.reset(); elapsed
    }
}

struct Own<'a> {
    buf: &'a mut Vec<u8>, hdr: (u32, u32, u32, u32), shares: usize, own_at: usize, seg_start: usize, seg_len: usize, seg_open: bool, nrel_at: usize, n: u16, own_segs: usize, state_at: usize, state_count: u32, state_tick: u32, trunc: usize, trunc_rel: usize,
}
impl<'a> Own<'a> {
    fn room(&self) -> usize { if self.seg_open { STATE_SEG - self.seg_len } else { 0 } } fn has_content(&self) -> bool { self.seg_open && self.seg_len > DATA_HDR }
    fn open(&mut self) {
        let at = self.buf.len(); let mut h = [0u8; DATA_HDR]; write_data_hdr(&mut h, self.hdr, (self.shares + self.own_segs) as u8); self.buf.extend_from_slice(&h);
        self.seg_start = at; self.seg_len = DATA_HDR; self.seg_open = true; self.nrel_at = at + 19; self.n = 0; self.state_at = usize::MAX; self.state_count = 0; self.own_segs += 1;
    }
    fn flush_state(&mut self) {
        if self.state_at == usize::MAX { return; } let at = self.state_at;
        self.buf[at..at + 2].copy_from_slice(&((7 + self.state_count as usize * STATE_RECORD) as u16).to_le_bytes()); self.buf[at + 7..at + 9].copy_from_slice(&(self.state_count as u16).to_le_bytes()); self.state_at = usize::MAX; self.state_count = 0;
    }
    fn next_within(&mut self, reserved: bool) -> bool {
        if self.shares + self.own_segs >= if reserved { MAX_SEGMENTS } else { CONTENT_SEGMENTS } { return false; }
        if self.seg_open { self.flush_state(); set_nrel(&mut self.buf[..], self.nrel_at, self.n); let end = self.seg_start + STATE_SEG; if self.buf.len() < end { self.buf.resize(end, 0); } } self.open(); true
    }
    fn rel(&mut self, seq: u32, body: &[u8]) -> bool {
        debug_assert_eq!(self.buf.len(), self.seg_start + self.seg_len); self.flush_state(); let need = REL_HDR + body.len();
        if (!self.seg_open || (need > self.room() && self.has_content())) && !self.next_within(false) { self.trunc_rel += 1; return false; }
        let mut h = [0u8; REL_HDR]; h[0..4].copy_from_slice(&seq.to_le_bytes()); h[4..6].copy_from_slice(&(body.len() as u16).to_le_bytes());
        self.buf.extend_from_slice(&h); self.buf.extend_from_slice(body); self.seg_len += need; self.n += 1; true
    }
    fn open_state(&mut self, tick: u32) {
        let at = self.seg_start + self.seg_len; let mut s = [0u8; STATE_HDR]; s[2] = tide::proto::S_STATE; s[3..7].copy_from_slice(&tick.to_le_bytes());
        self.buf.extend_from_slice(&s); self.state_at = at; self.state_tick = tick; self.state_count = 0; self.seg_len += STATE_HDR;
    }
    fn state_span(&mut self, tick: u32, mut recs: &[[u8; STATE_RECORD]]) {
        debug_assert_eq!(self.buf.len(), self.seg_start + self.seg_len); if recs.is_empty() { return; } if !self.seg_open && !self.next_within(false) { self.trunc += recs.len(); return; }
        while !recs.is_empty() {
            if self.state_at == usize::MAX || self.state_tick != tick {
                self.flush_state(); if STATE_HDR + STATE_RECORD > self.room() && self.has_content() && !self.next_within(false) { self.trunc += recs.len(); return; } self.open_state(tick);
            }
            let fit = self.room() / STATE_RECORD; if fit == 0 { if !self.next_within(false) { self.trunc += recs.len(); return; } continue; }
            let k = fit.min(recs.len()); let src = unsafe { std::slice::from_raw_parts(recs.as_ptr() as *const u8, k * STATE_RECORD) };
            self.buf.extend_from_slice(src); self.seg_len += k * STATE_RECORD; self.state_count += k as u32; recs = &recs[k..];
        }
    }
    fn state_edge(&mut self, tick: u32, rec: &[[u8; STATE_RECORD]], mut ks: &[u32]) { debug_assert_eq!(self.buf.len(), self.seg_start + self.seg_len); let src = super::pack::rec_bytes(rec); if ks.is_empty() { return; } if !self.seg_open && !self.next_within(false) { self.trunc += ks.len(); return; }
        while !ks.is_empty() {
            if self.state_at == usize::MAX || self.state_tick != tick { self.flush_state(); if STATE_HDR + STATE_RECORD > self.room() && self.has_content() && !self.next_within(false) { self.trunc += ks.len(); return; } self.open_state(tick); }
            let fit = self.room() / STATE_RECORD; if fit == 0 { if !self.next_within(false) { self.trunc += ks.len(); return; } continue; }
            let (k, base) = (fit.min(ks.len()), self.seg_start + self.seg_len); let need = k * STATE_RECORD;
            debug_assert_eq!(base, self.buf.len()); self.buf.reserve(need + 3);
            unsafe { let sp = self.buf.spare_capacity_mut(); super::pack::gather(sp.as_mut_ptr().cast::<u8>(), sp.len(), src, &ks[..k]); self.buf.set_len(base + need); }
            self.seg_len += need; self.state_count += k as u32; ks = &ks[k..];
        }
    }
    fn unrel(&mut self, frames: &[u8]) {
        debug_assert_eq!(self.buf.len(), self.seg_start + self.seg_len); self.flush_state(); let mut p = 0usize;
        while p + 2 <= frames.len() {
            let len = 2 + u16::from_le_bytes([frames[p], frames[p + 1]]) as usize; let f = &frames[p..p + len]; p += len;
            if !self.seg_open && !self.next_within(false) { self.trunc += if f[2] == tide::proto::S_STATE { (f.len() - STATE_HDR) / STATE_RECORD } else { 1 }; continue; }
            if len <= self.room() { self.buf.extend_from_slice(f); self.seg_len += len; continue; }
            if f[2] == tide::proto::S_STATE {
                let tick = u32::from_le_bytes([f[3], f[4], f[5], f[6]]); let mut recs = &f[STATE_HDR..];
                while !recs.is_empty() {
                    if !self.seg_open && !self.next_within(false) { self.trunc += recs.len() / STATE_RECORD; break; }
                    let fit = self.room().saturating_sub(STATE_HDR) / STATE_RECORD; if fit == 0 { if !self.next_within(false) { self.trunc += recs.len() / STATE_RECORD; break; } continue; }
                    let k = fit.min(recs.len() / STATE_RECORD); let total = STATE_HDR + k * STATE_RECORD;
                    let mut h = [0u8; STATE_HDR]; h[0..2].copy_from_slice(&((total - 2) as u16).to_le_bytes()); h[2] = tide::proto::S_STATE; h[3..7].copy_from_slice(&tick.to_le_bytes()); h[7..9].copy_from_slice(&(k as u16).to_le_bytes());
                    self.buf.extend_from_slice(&h); self.buf.extend_from_slice(&recs[..k * STATE_RECORD]); self.seg_len += total; recs = &recs[k * STATE_RECORD..];
                }
            } else if self.has_content() && !self.next_within(false) { self.trunc += 1; }
            else { if self.has_content() && len > self.room() { self.trunc += 1; continue; } self.buf.extend_from_slice(f); self.seg_len += len; }
        }
    }
    fn push_tick_end(&mut self, tick: u32, move_seq: u32, x: f32, y: f32, state: u8, layer: u8) {
        debug_assert_eq!(self.buf.len(), self.seg_start + self.seg_len); self.flush_state(); if (!self.seg_open || (21 > self.room() && self.has_content())) && !self.next_within(true) { self.trunc += 1; return; }
        let mut d = [0u8; 21]; d[0..2].copy_from_slice(&19u16.to_le_bytes()); d[2] = tide::proto::S_TICK_END; d[3..7].copy_from_slice(&tick.to_le_bytes()); d[7..11].copy_from_slice(&move_seq.to_le_bytes());
        d[11..15].copy_from_slice(&x.to_le_bytes()); d[15..19].copy_from_slice(&y.to_le_bytes()); d[19] = state; d[20] = layer; self.buf.extend_from_slice(&d); self.seg_len += 21;
    }
    fn finish(mut self) -> (usize, usize, usize, usize) {
        self.flush_state(); if self.seg_open { set_nrel(&mut self.buf[..], self.nrel_at, self.n); } debug_assert!(self.seg_open && self.own_segs > 0);
        let end = self.seg_start + self.seg_len; let own_len = end - self.own_at; self.buf.truncate(end); (self.own_segs, own_len, self.trunc, self.trunc_rel)
    }
}

pub(super) fn send_tick(s: &Session, arena: &mut RelArena, tick: u32, hdr: (u32, u32, u32, u32), stats: &NetStats, out: &StateOut) -> u64 {
    #[cfg(feature = "bench")] let t0 = std::time::Instant::now();
    tx::TX.with(|tx| {
        let tx = &mut *tx.borrow_mut();
        let (total, trunc, _pre_flush_ns) = tx.iovec.stage(s.sock, s.addr, hdr, arena, tick, stats, out, zerocopy_enabled());
        if trunc > 0 { stats.pack_truncated.fetch_add(trunc as u64, Ordering::Relaxed); }
        #[cfg(feature = "bench")] let (t_stage, pre_flush_ns) = (t0.elapsed().as_nanos() as u64, _pre_flush_ns);
        #[cfg(feature = "bench")] let mut post_flush_ns = 0u64;
        if tx.iovec.needs_flush() {
            #[cfg(feature = "bench")] { post_flush_ns = tx.iovec.flush(stats); }
            #[cfg(not(feature = "bench"))] { let _ = tx.iovec.flush(stats); }
        }
        #[cfg(feature = "bench")] {
            let t_end = t0.elapsed().as_nanos() as u64; let c = &COUNTERS;
            c.pack_ns.fetch_add(t_stage.saturating_sub(pre_flush_ns), Ordering::Relaxed);
            c.queue_ns.fetch_add((t_end - t_stage).saturating_sub(post_flush_ns), Ordering::Relaxed);
        }
        total
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{net::Ipv4Addr, time::Duration};
    use tide::{proto::{for_each_frame, S_BOBBERS, S_STATE, S_TICK_END}, udp::{parse_data, put_data_header, put_rel, ClientConn, K_ACCEPT, K_CHALLENGE}};
    fn out<'a>(tick: u32, spans: &'a [(u32, u32)], rec: &'a [[u8; STATE_RECORD]], bob: &'a [u8]) -> StateOut<'a> {
        StateOut { spans, edge: &[], rec, bob_frames: bob, tick, move_seq: 3, x: 1.5, y: -2.5, state: 1, layer: 0 }
    }
    fn datagrams(b: &IovecBatch, rec: &[[u8; STATE_RECORD]]) -> Vec<Vec<u8>> {
        let mut out = Vec::new(); for m in &b.msgs {
            let (shares, head_at) = (m.shared.1 - m.shared.0, m.at - (m.shared.1 - m.shared.0) * HEAD);
            for k in 0..shares { let mut d = b.buf[head_at + k * HEAD..head_at + (k + 1) * HEAD].to_vec(); let off = b.shared[m.shared.0 + k]; assert!(off + PER <= rec.len()); for r in &rec[off..off + PER] { d.extend_from_slice(r); } out.push(d); }
            let (mut pos, segs) = (0usize, m.own_segs as usize);
            for j in 0..segs { let len = if j + 1 == segs { m.len - pos } else { STATE_SEG }; out.push(b.buf[m.at + pos..m.at + pos + len].to_vec()); pos += len; }
        }
        out
    }
    fn pk_ds(buf: &[u8], segs: usize) -> Vec<Vec<u8>> { (0..segs).map(|k| buf[k * STATE_SEG..if k + 1 == segs { buf.len() } else { (k + 1) * STATE_SEG }].to_vec()).collect() }
    fn check_wire(ds: &[Vec<u8>], expect: Option<&[u8]>) -> usize {
        let total = ds.len(); assert!((1..=MAX_SEGMENTS).contains(&total)); for (i, d) in ds.iter().enumerate() { let p = parse_data(d).unwrap(); assert_eq!((p.seg as usize, p.nseg as usize), (i, total)); assert!(if i + 1 < total { d.len() == STATE_SEG } else { d.len() >= DATA_HDR && d.len() <= STATE_SEG }); }
        if let Some(e) = expect { assert_eq!(ds.iter().flatten().copied().collect::<Vec<u8>>().as_slice(), e); } total
    }
    fn client(session: u32, marker: bool) -> ClientConn {
        let (mut c, mut s) = (ClientConn::new(7), Vec::new());
        let mut d = vec![K_CHALLENGE]; d.extend_from_slice(&7u64.to_le_bytes()); d.extend_from_slice(&99u64.to_le_bytes()); c.on_datagram(&d, &mut s);
        let mut d = vec![K_ACCEPT]; d.extend_from_slice(&7u64.to_le_bytes()); d.extend_from_slice(&session.to_le_bytes()); c.on_datagram(&d, &mut s);
        if marker { let mut d = Vec::new(); let at = put_data_header(&mut d, session, 1, 0, 2, 0, 1); put_rel(&mut d, 1, b"\x01\x00\xA0"); set_nrel(&mut d, at, 1); c.on_datagram(&d, &mut s); } c
    }
    fn feed(c: &mut ClientConn, ds: &[Vec<u8>]) -> Vec<u8> { let mut s = Vec::new(); for d in ds { assert!(c.on_datagram(d, &mut s)); } s }
    struct Parts { rel: Vec<Vec<u8>>, state: Vec<[u8; STATE_RECORD]>, bob: Vec<Vec<u8>>, end: Option<Vec<u8>> }
    fn parts(stream: &[u8], tick: u32) -> Parts {
        let (mut rel, mut state, mut bob, mut end, mut done) = (Vec::new(), Vec::new(), Vec::new(), None, false);
        let used = for_each_frame(stream, |op, p| {
            assert!(!done, "frame after S_TICK_END"); let mut f = ((p.len() + 1) as u16).to_le_bytes().to_vec(); f.push(op); f.extend_from_slice(p);
            match op {
                S_STATE => { assert_eq!(u32::from_le_bytes(p[0..4].try_into().unwrap()), tick); assert_eq!(u16::from_le_bytes([p[4], p[5]]) as usize * STATE_RECORD, p.len() - 6); for r in p[6..].chunks_exact(STATE_RECORD) { state.push(r.try_into().unwrap()); } }
                S_BOBBERS => bob.push(f), S_TICK_END => { assert!(end.is_none()); end = Some(f); done = true; } _ => rel.push(f),
            } true }).expect("frame stream");
        assert_eq!(used, stream.len()); Parts { rel, state, bob, end }
    }
    fn same(mut a: Parts, mut b: Parts, tick: u32) { assert_eq!(a.rel, b.rel, "reliable tick {tick}"); a.state.sort(); b.state.sort(); assert_eq!((&a.state, &a.bob, &a.end), (&b.state, &b.bob, &b.end), "unreliable tick {tick}"); assert!(a.end.is_some()); }
    fn sink() -> UdpSocket {
        let s = UdpSocket::bind("127.0.0.1:0").unwrap(); let v: libc::c_int = 1 << 20; unsafe { libc::setsockopt(s.as_raw_fd(), libc::SOL_SOCKET, libc::SO_RCVBUF, &v as *const _ as *const _, std::mem::size_of::<libc::c_int>() as libc::socklen_t); }
        s.set_read_timeout(Some(Duration::from_secs(2))).unwrap(); s
    }
    #[test]
    fn parse_iovec_enabled_defaults_on_unless_zero() {
        assert!(parse_iovec_enabled(None) && parse_iovec_enabled(Some("1")) && parse_iovec_enabled(Some("on")));
        assert!(!parse_iovec_enabled(Some("0")) && !parse_iovec_enabled(Some(" 0 ")));
        assert!(parse_zerocopy_enabled(None) && parse_zerocopy_enabled(Some("1")) && parse_zerocopy_enabled(Some("on")) && !parse_zerocopy_enabled(Some("0")) && !parse_zerocopy_enabled(Some(" 0 ")));
    }
    #[test]
    fn matches_pack_reference_byte_for_byte_via_udp_client() {
        let pool: Vec<[u8; STATE_RECORD]> = (0..28_000usize + 5).map(|i| {
            let (mut r, v) = ([0u8; STATE_RECORD], (i as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15));
            for (k, b) in r.iter_mut().enumerate() { *b = (v >> (k * 7 % 56)) as u8 ^ (i as u8).wrapping_add(k as u8); }
            r
        }).collect();
        let (mut rng, mut saw_shared, mut saw_trunc, mut saw_tick_end, mut saw_edge) = (0x1234_5678u64, [false; 2], false, false, false);
        let edge = [0usize, 1, 15, 16, 17, 30, 60, 104, 105, 106, 27_000, 210, 250, 500, 5_000];
        for i in 0..(200 + edge.len()) {
            let (tick, id) = (100 + i as u32, i as u32 + 1);
            let n = match i % 8 { 0 => 0, 1 => 1, 2 => 37, 3 => 105, 4 => 106, 5 => 500, 6 => 5_000, _ => if i == 199 { 27_000 } else { (rng % 300 + 1) as usize } };
            let mut spans = Vec::new();
            if i >= 200 { let l = edge[i - 200] as u32; spans.push((0, l)); spans.push((1000, 1000 + l)); }
            else if n > 0 {
                if n > 2_000 || i % 4 == 0 { spans.push((0, n as u32)); }
                else {
                    let (mut cur, mut rem) = (0usize, n);
                    while rem > 0 {
                        rng = rng.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                        let take = ((rng >> 33) as usize % 250 + 1).min(rem);
                        let off = cur + ((rng >> 20) as usize % 3);
                        spans.push((off as u32, (off + take) as u32)); cur = off + take; rem -= take;
                    }
                    if i % 16 == 0 { spans.push((0, 0)); }
                }
            }
            let (rec, mut bob) = (&pool[..], Vec::new());
            for j in 0..(if i % 3 == 0 { i % 3 + 1 } else { 0 }) {
                let blen = 8 + (i * 7 + j * 5) % 90;
                bob.extend_from_slice(&((blen + 1) as u16).to_le_bytes()); bob.push(tide::proto::S_BOBBERS);
                for k in 0..blen { bob.push((i + j + k) as u8); }
            }
            let mut rel_frames = Vec::new();
            if i % 5 == 0 {
                for j in 0..1 + i % 3 { let blen = 17 + i % 40; let mut f = ((blen + 1) as u16).to_le_bytes().to_vec(); f.push(0xA0); f.extend(std::iter::repeat_n((i + j) as u8, blen)); rel_frames.push(f); }
            }
            let en = match i % 9 { 0 => 0, 1 => 1, 2 => 7, 3 => 105, 4 => 106, 5 => 200, _ => (rng % 50) as usize }; let ek: Vec<u32> = (0..en).map(|j| ((i * 97 + j * 131) % 27_000) as u32).collect(); let mut o = out(tick, &spans, rec, &bob); o.edge = &ek;
            for (zi, zc) in [false, true].into_iter().enumerate() {
                let mut arenas = [RelArena::default(), RelArena::default()];
                if !rel_frames.is_empty() { for a in &mut arenas { a.enqueue(&[1u8, 0, 0xA0]); for f in &rel_frames { a.enqueue(f); } } }
                let (hdr, addr) = ((id, 1, tick, arenas[0].next_seq()), SocketAddr::from((Ipv4Addr::LOCALHOST, 7000 + (i % 200) as u16)));
                let mut pk = super::super::pack::Packer::new(Vec::new(), hdr);
                arenas[1].pack_due(tick, &mut pk); pk.push_state_spans(o.tick, o.spans, o.rec); pk.push_state_edge(o.tick, o.rec, o.edge); pk.unrel(o.bob_frames);
                pk.push_tick_end(o.tick, o.move_seq, o.x, o.y, o.state, o.layer);
                let trunc_pk = pk.truncated() + pk.truncated_rel();
                let (ref_buf, ref_segs) = pk.finish();
                let mut batch = IovecBatch::default(); let (total, trunc, _) = batch.stage(0, addr, hdr, &mut arenas[0], tick, &NetStats::default(), &o, zc);
                let (msg, got) = (&batch.msgs[0], datagrams(&batch, o.rec)); let shares = msg.shared.1 - msg.shared.0;
                if zc { saw_shared[zi] |= shares > 0; } else { assert_eq!(shares, 0); } saw_trunc |= trunc > 0; saw_edge |= !ek.is_empty();
                assert_eq!(check_wire(&got, None), shares + msg.own_segs as usize);
                assert_eq!((total as usize, trunc), (got.iter().map(Vec::len).sum::<usize>(), trunc_pk), "client {i} zc={zc}");
                let mut cn = client(id, true); let sn = feed(&mut cn, &got); let mut cp = client(id, true); let sp = feed(&mut cp, &pk_ds(&ref_buf, ref_segs));
                let (pn, pp) = (parts(&sn, tick), parts(&sp, tick)); saw_tick_end |= pn.end.is_some() && pp.end.is_some(); same(pn, pp, tick);
            }
        }
        assert!(!saw_shared[0] && saw_shared[1], "shared={saw_shared:?}");
        assert!(saw_trunc && saw_tick_end && saw_edge, "trunc={saw_trunc} tick_end={saw_tick_end} edge={saw_edge}");
    }
    #[test]
    fn over_255_state_and_reliable_cap_truncate_and_defer() {
        let (stats, tick, hdr) = (NetStats::default(), 42u32, (7, 1, 42, 1));
        let rec: Vec<[u8; STATE_RECORD]> = (0..27_000usize).map(|i| [(i * 37 % 251) as u8; STATE_RECORD]).collect();
        let spans = [(0u32, 27_000u32)]; let o = out(tick, &spans, &rec, &[]);
        let mut pk = super::super::pack::Packer::new(Vec::new(), hdr); pk.push_state_spans(tick, o.spans, o.rec); pk.push_tick_end(tick, o.move_seq, o.x, o.y, o.state, o.layer);
        let pk_trunc = pk.truncated() + pk.truncated_rel(); let (ref_buf, ref_segs) = pk.finish(); assert_eq!((ref_segs, pk_trunc), (255, 330));
        let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, 7000));
        for zc in [false, true] {
            let mut batch = IovecBatch::default(); let (total, trunc, _) = batch.stage(0, addr, hdr, &mut RelArena::default(), tick, &stats, &o, zc);
            assert_eq!((total as usize, trunc), (ref_buf.len(), 330)); let ds = datagrams(&batch, &rec); assert_eq!(check_wire(&ds, Some(&ref_buf)), 255);
            let mut cn = client(7, true); let sn = feed(&mut cn, &ds); let mut cp = client(7, true); let sp = feed(&mut cp, &pk_ds(&ref_buf, ref_segs));
            assert_eq!(parts(&sn, tick).state.len(), 254 * 105); same(parts(&sn, tick), parts(&sp, tick), tick);
        }
        let mut arena = RelArena::default(); arena.enqueue(&[1u8, 0, 0xA0]); let mut batch = IovecBatch::default();
        let (_, trunc, _) = batch.stage(0, addr, hdr, &mut arena, tick, &stats, &o, true); assert_eq!(trunc, 331);
        let snap = arena.snapshot(); assert!(snap.len() == 1 && snap[0].2 == tick);
        let ds = datagrams(&batch, &rec); assert_eq!(check_wire(&ds, None), 255);
        let mut pa = RelArena::default(); pa.enqueue(&[1u8, 0, 0xA0]); let mut pk = super::super::pack::Packer::new(Vec::new(), hdr); pa.pack_due(tick, &mut pk); pk.push_state_spans(tick, o.spans, o.rec); pk.push_tick_end(tick, o.move_seq, o.x, o.y, o.state, o.layer); let (rb, rs) = pk.finish();
        let mut cn = client(7, false); let sn = feed(&mut cn, &ds); let pn = parts(&sn, tick); assert!(pn.rel.len() == 1 && pn.end.is_some() && pn.state.len() == 253 * 105 + 104);
        let mut cp = client(7, false); let sp = feed(&mut cp, &pk_ds(&rb, rs)); same(pn, parts(&sp, tick), tick);
    }
    #[test]
    fn reliable_burst_past_cap_defers_unmarked() {
        let (stats, tick) = (NetStats::default(), 55u32); let o = out(tick, &[], &[], &[]);
        let frames: Vec<Vec<u8>> = (0..300usize).map(|i| { let mut f = 1301u16.to_le_bytes().to_vec(); f.push(0xA0); f.extend(std::iter::repeat_n((i % 251) as u8, 1300)); f }).collect();
        let mut a_pk = RelArena::default(); for f in &frames { a_pk.enqueue(f); }
        let mut pk = super::super::pack::Packer::new(Vec::new(), (9, 1, tick, a_pk.next_seq())); a_pk.pack_due(tick, &mut pk);
        assert_eq!((pk.truncated_rel(), pk.truncated()), (46, 0)); pk.push_state_spans(tick, o.spans, o.rec); pk.push_tick_end(tick, o.move_seq, o.x, o.y, o.state, o.layer);
        let (ref_buf, ref_segs) = pk.finish(); let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, 7000));
        for zc in [false, true] {
            let mut a = RelArena::default(); for f in &frames { a.enqueue(f); } let mut batch = IovecBatch::default();
            let (total, trunc, _) = batch.stage(0, addr, (9, 1, tick, 301), &mut a, tick, &stats, &o, zc);
            assert_eq!((trunc, total as usize), (46, ref_buf.len())); let snap = a.snapshot(); assert_eq!(snap.len(), 300);
            assert!(snap[..254].iter().all(|m| m.2 == tick) && snap[254..].iter().all(|m| m.2 != tick));
            let ds = datagrams(&batch, &[]); assert_eq!(check_wire(&ds, Some(&ref_buf)), 254);
            let mut cn = client(9, true); let sn = feed(&mut cn, &ds); let mut cp = client(9, true); let sp = feed(&mut cp, &pk_ds(&ref_buf, ref_segs));
            same(parts(&sn, tick), parts(&sp, tick), tick);
        }
    }
    #[test]
    fn iovec_counts_shared_and_flat() {
        let (stats, tick) = (NetStats::default(), 10u32);
        let rec: Vec<[u8; STATE_RECORD]> = vec![[7u8; STATE_RECORD]; 5000]; let spans = [(0u32, 5000u32)]; let o = out(tick, &spans, &rec, &[]);
        let r = sink(); let mut batch = IovecBatch::default(); batch.stage(0, r.local_addr().unwrap(), (1, 1, tick, 1), &mut RelArena::default(), tick, &stats, &o, false);
        let sender = UdpSocket::bind("127.0.0.1:0").unwrap(); sender.set_nonblocking(true).unwrap(); let gso = sockopt::enable_socket_gso(&sender, STATE_SEG as u16); batch.flush_to(&sender, gso, &stats);
        assert_eq!((batch.sc.segs.clone(), batch.descs.iter().map(|d| d.1).collect::<Vec<_>>(), batch.sc.iovs.len()), (vec![46, 2], vec![1, 1], 2)); assert_eq!(stats.tx_drops.load(Ordering::Relaxed), 0);
        let rec: Vec<[u8; STATE_RECORD]> = vec![[3u8; STATE_RECORD]; 6000]; let mut mix = vec![(0u32, 4200u32)]; for k in 0..7 { let a = 5000 + k * 104; mix.push((a as u32, (a + 104) as u32)); }
        let o = out(tick, &mix, &rec, &[]); let r = sink(); let mut batch = IovecBatch::default(); batch.stage(0, r.local_addr().unwrap(), (2, 1, tick, 1), &mut RelArena::default(), tick, &stats, &o, true);
        assert_eq!(batch.msgs[0].shared.1 - batch.msgs[0].shared.0, 40);
        let sender = UdpSocket::bind("127.0.0.1:0").unwrap(); sender.set_nonblocking(true).unwrap(); let gso = sockopt::enable_socket_gso(&sender, STATE_SEG as u16); batch.flush_to(&sender, gso, &stats);
        assert_eq!((batch.sc.segs.clone(), batch.descs.iter().map(|d| d.1).collect::<Vec<_>>()), (vec![46, 1], vec![81, 1]));
        assert!(batch.descs.iter().all(|&(_, n)| n <= 93 && n as usize <= libc::UIO_MAXIOV as usize));
    }
    #[test]
    fn loopback_multiiovec_fifty_segments() {
        let sink = UdpSocket::bind("127.0.0.1:0").unwrap(); let rcvbuf: libc::c_int = 1 << 20;
        unsafe { libc::setsockopt(sink.as_raw_fd(), libc::SOL_SOCKET, libc::SO_RCVBUF, &rcvbuf as *const _ as *const _, std::mem::size_of::<libc::c_int>() as libc::socklen_t) };
        sink.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let sender = UdpSocket::bind("127.0.0.1:0").unwrap(); sender.set_nonblocking(true).unwrap();
        let gso = sockopt::enable_socket_gso(&sender, STATE_SEG as u16);
        let rec: Vec<[u8; STATE_RECORD]> = (0..49 * 105 + 103).map(|i| [(i % 251) as u8; STATE_RECORD]).collect();
        let (spans, tick) = ([(0u32, rec.len() as u32)], 10u32); let o = out(tick, &spans, &rec, &[]);
        let mut pk = super::super::pack::Packer::new(Vec::new(), (7, 1, tick, 1));
        pk.push_state_spans(tick, o.spans, o.rec); pk.push_tick_end(tick, o.move_seq, o.x, o.y, o.state, o.layer);
        let (expect, ref_segs) = pk.finish(); assert_eq!(ref_segs, 50, "fixture must be 50 segments");
        let (mut batch, stats) = (IovecBatch::default(), NetStats::default());
        let (total, trunc, _) = batch.stage(0, sink.local_addr().unwrap(), (7, 1, tick, 1), &mut RelArena::default(), tick, &stats, &o, true);
        assert_eq!((total as usize, trunc), (expect.len(), 0));
        assert_eq!((batch.msgs[0].shared.1 - batch.msgs[0].shared.0, batch.msgs[0].own_segs, batch.nmsgs), (49, 1, 2));
        let _ = batch.flush_to(&sender, gso, &stats);
        assert_eq!((stats.tx_drops.load(Ordering::Relaxed), stats.bytes_out.load(Ordering::Relaxed)), (0, expect.len() as u64));
        assert_eq!((batch.sc.segs.clone(), batch.descs.iter().map(|d| d.1).collect::<Vec<_>>()), (vec![46, 4], vec![92, 7]));
        let (mut got, mut got_n) = (Vec::new(), 0usize); let mut buf = vec![0u8; STATE_SEG + 16];
        while let Ok((n, _)) = sink.recv_from(&mut buf) { let p = parse_data(&buf[..n]).unwrap(); assert_eq!((p.seg as usize, p.nseg as usize), (got_n, 50)); got.extend_from_slice(&buf[..n]); got_n += 1; }
        assert_eq!(got_n, 50, "50 datagrams received");
        assert_eq!(got, expect, "reassembled loopback datagrams match Packer byte-for-byte");
    }
    #[test]
    fn multi_client_batch_and_sock_rec_change_flush() {
        let mut sinks = Vec::new();
        for _ in 0..3 {
            let s = UdpSocket::bind("127.0.0.1:0").unwrap(); let v: libc::c_int = 1 << 20;
            unsafe { libc::setsockopt(s.as_raw_fd(), libc::SOL_SOCKET, libc::SO_RCVBUF, &v as *const _ as *const _, std::mem::size_of::<libc::c_int>() as libc::socklen_t) };
            s.set_read_timeout(Some(Duration::from_secs(2))).unwrap(); sinks.push(s);
        }
        let (r1, r2, r3) = (&sinks[0], &sinks[1], &sinks[2]);
        let (s1, s2) = (UdpSocket::bind("127.0.0.1:0").unwrap(), UdpSocket::bind("127.0.0.1:0").unwrap());
        s1.set_nonblocking(true).unwrap(); s2.set_nonblocking(true).unwrap();
        let (g1, g2) = (sockopt::enable_socket_gso(&s1, STATE_SEG as u16), sockopt::enable_socket_gso(&s2, STATE_SEG as u16));
        let (p1, p2) = (s1.local_addr().unwrap().port(), s2.local_addr().unwrap().port());
        let mut rec_a: Vec<[u8; STATE_RECORD]> = (0..210).map(|i| [0x11 ^ (i as u8); STATE_RECORD]).collect();
        let rec_b: Vec<[u8; STATE_RECORD]> = (0..210).map(|i| [0xA0 | (i as u8 & 0x0F); STATE_RECORD]).collect();
        let (sp1, sp2) = ([(0u32, 210u32)], [(200u32, 210u32)]);
        let (sp3, sp4) = ([(0u32, 200u32)], [(105u32, 210u32)]);
        let sp5 = [(0u32, 105u32)];
        let tick = 10u32;
        let packed = |id: u32, o: &StateOut| -> (Vec<u8>, usize) {
            let mut pk = super::super::pack::Packer::new(Vec::new(), (id, 1, o.tick, 1));
            pk.push_state_spans(o.tick, o.spans, o.rec); pk.push_tick_end(o.tick, o.move_seq, o.x, o.y, o.state, o.layer);
            pk.finish()
        };
        let (e1, n1) = { let o = out(tick, &sp1, &rec_a, &[]); packed(1, &o) };
        let (e2, n2) = { let o = out(tick, &sp2, &rec_a, &[]); packed(2, &o) };
        let (e3, n3) = { let o = out(tick, &sp3, &rec_a[..200], &[]); packed(3, &o) };
        let (e4, n4) = { let o = out(tick, &sp4, &rec_b, &[]); packed(4, &o) };
        let (e5, n5) = { let o = out(tick, &sp5, &rec_b, &[]); packed(5, &o) };
        let stats = NetStats::default();
        let mut batch = IovecBatch::default();
        let flush = |b: &mut IovecBatch, stats: &NetStats| -> u64 {
            let (sock, gso) = if b.sock == Some(1) { (&s2, g2) } else { (&s1, g1) };
            b.flush_to(sock, gso, stats)
        };
        let mut arena = RelArena::default();
        { let o = out(tick, &sp1, &rec_a, &[]); batch.stage_with(0, r1.local_addr().unwrap(), (1, 1, tick, 1), &mut arena, tick, &stats, &o, true, &flush); }
        { let o = out(tick, &sp2, &rec_a, &[]); batch.stage_with(0, r2.local_addr().unwrap(), (2, 1, tick, 1), &mut arena, tick, &stats, &o, true, &flush); }
        assert_eq!(batch.msgs.len(), 2, "clients 1+2 staged as one multi-client batch");
        { let o = out(tick, &sp3, &rec_a[..200], &[]); batch.stage_with(0, r3.local_addr().unwrap(), (3, 1, tick, 1), &mut arena, tick, &stats, &o, true, &flush); }
        assert_eq!(batch.msgs.len(), 1, "rec_len change flushed clients 1+2 and staged client 3");
        { let o = out(tick, &sp4, &rec_b, &[]); batch.stage_with(0, r3.local_addr().unwrap(), (4, 1, tick, 1), &mut arena, tick, &stats, &o, true, &flush); }
        rec_a.fill([0xFF; STATE_RECORD]);
        { let o = out(tick, &sp5, &rec_b, &[]); batch.stage_with(1, r1.local_addr().unwrap(), (5, 1, tick, 1), &mut arena, tick, &stats, &o, true, &flush); }
        let _ = batch.flush_to(&s2, g2, &stats);
        let drain = |sock: &UdpSocket, n: usize| -> Vec<(u16, Vec<u8>)> {
            let mut v = Vec::new(); let mut buf = vec![0u8; STATE_SEG + 16];
            for _ in 0..n { let (k, from) = sock.recv_from(&mut buf).unwrap(); v.push((from.port(), buf[..k].to_vec())); }
            v
        };
        let by_port = |ds: &[(u16, Vec<u8>)], port: u16| -> (usize, Vec<u8>) {
            let (mut n, mut b) = (0usize, Vec::new());
            for (p, d) in ds { if *p == port { n += 1; b.extend_from_slice(d); } }
            (n, b)
        };
        let d1 = drain(r1, n1 + n5);
        assert!(d1.iter().all(|(p, _)| *p == p1 || *p == p2), "r1 receives only s1/s2");
        assert_eq!(by_port(&d1, p1), (n1, e1), "client 1 flushed with client 2 on rec_len change (unpoisoned rec_a)");
        assert_eq!(by_port(&d1, p2), (n5, e5), "client 5 left on s2");
        assert_eq!(by_port(&drain(r2, n2), p1), (n2, e2), "client 2 batched with client 1 on s1");
        assert_eq!(by_port(&drain(r3, n3 + n4), p1), (n3 + n4, [e3, e4].concat()), "client 3 flushed on rec_base change; client 4 on socket change");
    }
}
