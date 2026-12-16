// Frame codec (docs/PROTOCOL.md): u16 len (opcode + payload), u8 opcode, payload, little-endian.

import { unpackMeters, unpackWin } from './roles.js';

const utf8 = new TextDecoder();
const utf8e = new TextEncoder();

// Splits buf (Uint8Array) into whole frames. Bytes of an unfinished frame come back in `rest`;
// the caller prepends them to the next WebSocket message (a message can end mid-frame).
export function readFrames(buf) {
  const frames = [];
  let p = 0;
  while (buf.length - p >= 2) {
    const len = buf[p] | (buf[p + 1] << 8);
    if (len === 0) throw new Error('zero-length frame');
    if (buf.length - p - 2 < len) break;
    frames.push({ op: buf[p + 2], view: new DataView(buf.buffer, buf.byteOffset + p + 3, len - 1) });
    p += 2 + len;
  }
  return { frames, rest: buf.subarray(p) };
}

// Reads 3-bit values, little-endian bit stream, value i at bits 3i..3i+2 (ext.rs: [1..7,0] -> D1 58 1F).
function unpack3(v, at, n) {
  const need = Math.ceil((n * 3) / 8);
  if (v.byteLength - at < need) throw new Error('short packed payload');
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const bit = 3 * i, b = at + (bit >> 3), sh = bit & 7;
    let x = v.getUint8(b) >> sh;
    if (sh > 5) x |= v.getUint8(b + 1) << (8 - sh);
    out[i] = x & 7;
  }
  return out;
}

class Reader {
  constructor(v) { this.v = v; this.p = 0; }
  take(n) {
    if (this.p + n > this.v.byteLength) throw new Error('short payload');
    const at = this.p;
    this.p += n;
    return at;
  }
  u8() { return this.v.getUint8(this.take(1)); }
  u16() { return this.v.getUint16(this.take(2), true); }
  u32() { return this.v.getUint32(this.take(4), true); }
  f32() { return this.v.getFloat32(this.take(4), true); }
  u64() { return this.v.getBigUint64(this.take(8), true); }
  str() {
    const n = this.u8(), at = this.take(n);
    return utf8.decode(new Uint8Array(this.v.buffer, this.v.byteOffset + at, n));
  }
  done() { if (this.p !== this.v.byteLength) throw new Error('trailing bytes'); }
}

// Decodes a server payload (DataView without the opcode) to an object; unknown opcodes give null.
export function decode(op, view) {
  const r = new Reader(view);
  let o;
  switch (op) {
    case 0x81: o = { id: r.u32(), tick: r.u32(), x: r.f32(), y: r.f32(), name: r.str() }; break;
    case 0x82: {
      const tick = r.u32(), n = r.u16(), recs = [];
      for (let i = 0; i < n; i++) recs.push({ id: r.u32(), x: r.f32(), y: r.f32(), flags: r.u8() });
      o = { tick, recs };
      break;
    }
    case 0x83: {
      const tick = r.u32(), n = r.u16(), ids = [];
      for (let i = 0; i < n; i++) ids.push(r.u32());
      o = { tick, ids };
      break;
    }
    case 0x84: o = { id: r.u32(), name: r.str() }; break;
    case 0x85: o = { seq: r.u32(), outcome: r.u16(), balance: Number(r.u64()) }; break;
    case 0x86: o = { tick: r.u32(), x: r.f32(), y: r.f32(), radius: r.f32() }; break;
    case 0x87: o = { tick: r.u32(), lastMoveSeq: r.u32(), x: r.f32(), y: r.f32(), flags: r.u8(), layer: r.u8() }; break;
    case 0x88: o = { opcode: r.u8(), reason: r.u8() }; break;
    case 0xa0: {
      o = { version: r.u8(), seed: r.u64(), roundLen: r.u32(), roundOffset: r.u32() };
      o.targets = { stockingMin: r.u8(), crowns: r.u8(), loads: r.u8(), suits: r.u8() };
      o.teams = r.u8(); o.yourTeam = r.u8();
      break;
    }
    case 0xa1: {
      const u4 = (f) => [f(), f(), f(), f()];
      o = { tick: r.u32(), territory: u4(() => r.u32()), players: u4(() => r.u16()), stocking: u4(() => r.u16()), target: r.u16() };
      Object.assign(o, unpackMeters(r.u16()));
      const pass = r.u8(), win = r.u8(), qx = r.u16(), qy = r.u16();
      Object.assign(o, { suits: pass & 31, volunteer: !!(pass & 128), win: unpackWin(win), queen: qx === 0xffff && qy === 0xffff ? null : { x: qx, y: qy } });
      Object.assign(o, { points: r.u32(), rank: r.u16(), events: [] });
      for (let i = r.u8(); i > 0; i--) o.events.push({ id: r.u32(), kind: r.u8(), team: r.u8(), x: r.u16(), y: r.u16() });
      break;
    }
    case 0xa2: {
      o = { tick: r.u32(), cx: r.u16(), cy: r.u16(), w: r.u8(), h: r.u8() };
      o.cells = unpack3(view, r.p, o.w * o.h);
      r.p += Math.ceil((o.w * o.h * 3) / 8);
      break;
    }
    case 0xa3: {
      o = { tick: r.u32() };
      o.cells = unpack3(view, r.p, 2500); // 50 x 50 regions
      r.p += Math.ceil((2500 * 3) / 8);
      break;
    }
    case 0xa4: {
      o = { round: r.u32(), rows: [] };
      for (let i = r.u8(); i > 0; i--) o.rows.push({ name: r.str(), team: r.u8(), points: r.u32() });
      break;
    }
    case 0xa5: o = { token: r.u64(), restored: r.u8() === 1 }; break; // RESUME_TOKEN; the token is a BigInt
    case 0xa6: { const id = r.u32(), k = r.u8(); o = { id, kind: k & 7, team: (k >> 4) & 3, x: r.u16(), y: r.u16() }; break; } // PINGED
    default: return null;
  }
  r.done();
  return { op, ...o };
}

// Every frame has at least the opcode byte, so len >= 1 and a zero-length frame is never produced.
function frame(op, size, fill) {
  const out = new Uint8Array(3 + size), v = new DataView(out.buffer);
  v.setUint16(0, 1 + size, true);
  out[2] = op;
  fill(v, 3);
  return out;
}

export const enc = {
  hello(name) {
    const b = utf8e.encode(name).subarray(0, 255); // a cut can split a multibyte char; the server strips non-ASCII anyway
    return frame(0x01, 1 + b.length, (v, p) => { v.setUint8(p, b.length); new Uint8Array(v.buffer).set(b, p + 1); });
  },
  move: (seq, dx, dy) => frame(0x02, 12, (v, p) => { v.setUint32(p, seq, true); v.setFloat32(p + 4, dx, true); v.setFloat32(p + 8, dy, true); }),
  use: (seq) => frame(0x03, 4, (v, p) => v.setUint32(p, seq, true)),
  aim: (dx, dy) => {
    const c = (n) => Math.max(-32768, Math.min(32767, Math.round(n)));
    return frame(0xb2, 4, (v, p) => { v.setInt16(p, c(dx), true); v.setInt16(p + 2, c(dy), true); });
  },
  crown: () => frame(0xb4, 0, () => {}),
  teamPick: (t) => frame(0xb3, 1, (v, p) => v.setUint8(p, t)),
  resume: (token) => frame(0xb5, 8, (v, p) => v.setBigUint64(p, token, true)),
  ping: (kind) => frame(0xb6, 1, (v, p) => v.setUint8(p, kind)),
};
