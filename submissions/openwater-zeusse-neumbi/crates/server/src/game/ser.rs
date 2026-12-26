//! Wire serialization for `build_view` output (Phase 2.4): the
//! reliable INFO/LEAVE/CHAT frames land in `view.rel` for UDP
//! (STATE streams separately into the Packer) or the single ordered TCP stream `view.out`.

use super::types::*;
use crate::udp::RelArena;
use tide::proto::*;

/// INFO / LEAVE / CHAT (+ STATE/BOBBERS/TICK_END for TCP) in wire order.
pub(super) fn serialize(v: usize, view: &mut View, c: &FanCtx, tl: &mut Tl, tick: u32, vx: f32, vy: f32) {
    let g = c.grid;
    if c.udp {
        let rel = &mut view.rel;
        rel.infos(&g.info_rows, &tl.enters, |k| {
            let q = g.items[k as usize] as usize; let mut f = Vec::new(); let a = begin(&mut f, S_INFO);
            f.u32(c.ids[q]).str(&c.names[q]); end(&mut f, a); f
        });
        write_leaves_rel(rel, &tl.leaves, tick, LEAVE_UDP_IDS);
        write_chat_rel(rel, c, &tl.chat_from);
        write_bobbers(&mut tl.bob_buf, &tl.bobs, tick);
        return;
    }
    // TCP fallback: one reliable ordered stream in `view.out`.
    let out = &mut view.out;
    super::info_table::emit_enters_grid(out, &tl.enters, &g.info_rows, &g.items, c.ids, c.names);
    write_state_tcp(out, g, &tl.state_spans, tl.edge_k.all(), tick);
    write_bobbers(out, &tl.bobs, tick);
    write_leaves(out, &tl.leaves, tick, LEAVE_MAX_IDS);
    write_chat(out, c, &tl.chat_from);
    let a = begin(out, S_TICK_END);
    out.u32(tick).u32(c.move_seq[v]).f32(vx).f32(vy).u8(c.states[v]).u8(c.layers[v]);
    end(out, a);
}

fn write_leaves_rel(rel: &mut RelArena, leaves: &[u32], tick: u32, per: usize) {
    for chunk in leaves.chunks(per) {
        let len = 9 + 4 * chunk.len(); let f = rel.frame_mut(len);
        f[0..2].copy_from_slice(&((len - 2) as u16).to_le_bytes()); f[2] = S_LEAVE; f[3..7].copy_from_slice(&tick.to_le_bytes()); f[7..9].copy_from_slice(&(chunk.len() as u16).to_le_bytes());
        for (d, &id) in f[9..].chunks_exact_mut(4).zip(chunk) { d.copy_from_slice(&id.to_le_bytes()); }
    }
}
fn write_chat_rel(rel: &mut RelArena, c: &FanCtx, from: &[u32]) {
    for &q in from {
        let q = q as usize; let s = &c.chats[c.chat_idx[q] as usize]; let n = s.len().min(255); let len = 8 + n; let f = rel.frame_mut(len);
        f[0..2].copy_from_slice(&((len - 2) as u16).to_le_bytes()); f[2] = S_CHAT; f[3..7].copy_from_slice(&c.ids[q].to_le_bytes()); f[7] = n as u8; f[8..8 + n].copy_from_slice(&s.as_bytes()[..n]);
    }
}

fn write_leaves(out: &mut Vec<u8>, leaves: &[u32], tick: u32, per: usize) {
    for chunk in leaves.chunks(per) {
        let at = begin(out, S_LEAVE);
        out.u32(tick).u16(chunk.len() as u16);
        for &id in chunk {
            out.u32(id);
        }
        end(out, at);
    }
}

fn write_chat(out: &mut Vec<u8>, c: &FanCtx, from: &[u32]) {
    for &q in from {
        let q = q as usize;
        let a = begin(out, S_CHAT);
        out.u32(c.ids[q]).str(&c.chats[c.chat_idx[q] as usize]);
        end(out, a);
    }
}

fn write_bobbers(out: &mut Vec<u8>, bobs: &[(u32, (i8, i8))], tick: u32) {
    for chunk in bobs.chunks(BOBBERS_MAX) {
        let a = begin(out, S_BOBBERS);
        out.u32(tick).u16(chunk.len() as u16);
        for &(id, (bx, by)) in chunk {
            out.u32(id).i8(bx).i8(by);
        }
        end(out, a);
    }
}

fn write_state_tcp(out: &mut Vec<u8>, g: &Grid, spans: &[(u32, u32)], edge: &[u32], tick: u32) {
    let mut at = usize::MAX;
    let mut n = 0usize;
    for &(a, b) in spans {
        let mut s = a;
        while s < b {
            if at == usize::MAX {
                at = begin(out, S_STATE);
                out.u32(tick).u16(0);
                n = 0;
            }
            let take = (STATE_MAX_RECORDS - n).min((b - s) as usize);
            for k in s..s + take as u32 {
                out.extend_from_slice(&g.rec[k as usize]);
            }
            n += take;
            s += take as u32;
            if n == STATE_MAX_RECORDS {
                patch_count(out, at, n);
                end(out, at);
                at = usize::MAX;
            }
        }
    }
    for &k in edge {
        if at == usize::MAX { at = begin(out, S_STATE); out.u32(tick).u16(0); n = 0; }
        out.extend_from_slice(&g.rec[k as usize]);
        n += 1;
        if n == STATE_MAX_RECORDS { patch_count(out, at, n); end(out, at); at = usize::MAX; }
    }
    if at != usize::MAX {
        patch_count(out, at, n);
        end(out, at);
    }
}

/// LEAVE count sits after the u16 len, u8 op and u32 tick.
#[inline]
fn patch_count(out: &mut [u8], at: usize, n: usize) {
    out[at + 7..at + 9].copy_from_slice(&(n as u16).to_le_bytes());
}
