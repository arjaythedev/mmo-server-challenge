//! Wire serialization for `build_view` output (Phase 2.4): the
//! reliable INFO/LEAVE/CHAT frames land in the thread-local
//! `rel_buf` for UDP (STATE streams separately into the Packer) or
//! in the single ordered TCP stream `view.out`.

use super::types::*;
use tide::proto::*;

/// INFO / LEAVE / CHAT (+ STATE/BOBBERS/TICK_END for TCP) in wire order.
pub(super) fn serialize(v: usize, view: &mut View, c: &FanCtx, tl: &mut Tl, tick: u32, vx: f32, vy: f32) {
    let g = c.grid;
    if c.udp {
        let rel = &mut tl.rel_buf;
        for &q in &tl.enters {
            let q = q as usize;
            let a = begin(rel, S_INFO);
            rel.u32(c.ids[q]).str(&c.names[q]);
            end(rel, a);
        }
        write_leaves(rel, &tl.leaves, tick, LEAVE_UDP_IDS);
        write_chat(rel, c, &tl.chat_from);
        write_bobbers(&mut tl.bob_buf, &tl.bobs, tick);
        return;
    }
    // TCP fallback: one reliable ordered stream in `view.out`.
    let out = &mut view.out;
    for &q in &tl.enters {
        let q = q as usize;
        let a = begin(out, S_INFO);
        out.u32(c.ids[q]).str(&c.names[q]);
        end(out, a);
    }
    write_state_tcp(out, g, &tl.state_spans, tick);
    write_bobbers(out, &tl.bobs, tick);
    write_leaves(out, &tl.leaves, tick, LEAVE_MAX_IDS);
    write_chat(out, c, &tl.chat_from);
    let a = begin(out, S_TICK_END);
    out.u32(tick).u32(c.move_seq[v]).f32(vx).f32(vy).u8(c.states[v]).u8(c.layers[v]);
    end(out, a);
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

fn write_state_tcp(out: &mut Vec<u8>, g: &Grid, spans: &[(u32, u32)], tick: u32) {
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
