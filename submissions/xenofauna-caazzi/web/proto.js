/*
 * Xenofauna wire codec, browser side.
 *
 * The official bridge owns the UDP handshake and reliability, so this file
 * only speaks whole frames: u16 little-endian length (opcode included),
 * u8 opcode, payload. Layouts are frozen in CONTRACT.md and match the Go
 * implementation byte for byte.
 *
 * Loaded as a classic script; also exports CommonJS for `node --test`.
 */
(function (root) {
  'use strict';

  const OP = {
    HELLO: 0x01,
    MOVE: 0x02,
    USE: 0x03,
    LAYER: 0x04,
    WELCOME: 0x81,
    STATE: 0x82,
    LEAVE: 0x83,
    INFO: 0x84,
    RESULT: 0x85,
    HOTSPOT: 0x86,
    TICK_END: 0x87,
    REJECT: 0x88,
  };

  const STATE_RECORD = 13;
  const EXT_FIRST = 0xa0;

  const decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;
  const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

  /** Split a byte stream into whole frames. Returns {frames, consumed}. */
  function decodeFrames(bytes) {
    const frames = [];
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let p = 0;
    while (bytes.length - p >= 2) {
      const len = view.getUint16(p, true);
      if (len === 0) break;
      if (bytes.length - p - 2 < len) break;
      frames.push({ op: bytes[p + 2], payload: bytes.subarray(p + 3, p + 2 + len) });
      p += 2 + len;
    }
    return { frames, consumed: p };
  }

  function Cursor(payload) {
    this.b = payload;
    this.p = 0;
    this.dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  }
  Cursor.prototype.u8 = function () {
    if (this.p + 1 > this.b.length) throw new Error('short u8');
    return this.b[this.p++];
  };
  Cursor.prototype.u16 = function () {
    if (this.p + 2 > this.b.length) throw new Error('short u16');
    const v = this.dv.getUint16(this.p, true);
    this.p += 2;
    return v;
  };
  Cursor.prototype.u32 = function () {
    if (this.p + 4 > this.b.length) throw new Error('short u32');
    const v = this.dv.getUint32(this.p, true);
    this.p += 4;
    return v;
  };
  Cursor.prototype.u64 = function () {
    if (this.p + 8 > this.b.length) throw new Error('short u64');
    const lo = this.dv.getUint32(this.p, true);
    const hi = this.dv.getUint32(this.p + 4, true);
    this.p += 8;
    return hi * 0x100000000 + lo;
  };
  Cursor.prototype.f32 = function () {
    if (this.p + 4 > this.b.length) throw new Error('short f32');
    const v = this.dv.getFloat32(this.p, true);
    this.p += 4;
    return v;
  };
  Cursor.prototype.str = function () {
    const n = this.u8();
    if (this.p + n > this.b.length) throw new Error('short str');
    const s = decoder.decode(this.b.subarray(this.p, this.p + n));
    this.p += n;
    return s;
  };
  Cursor.prototype.done = function () {
    return this.p === this.b.length;
  };

  function decodeWelcome(r) {
    const id = r.u32();
    const tick = r.u32();
    const x = r.f32();
    const y = r.f32();
    const name = r.str();
    if (!r.done()) throw new Error('trailing WELCOME bytes');
    return { id, tick, x, y, name };
  }

  function decodeState(r) {
    const tick = r.u32();
    const n = r.u16();
    const records = new Array(n);
    for (let i = 0; i < n; i++) {
      records[i] = { id: r.u32(), x: r.f32(), y: r.f32(), flags: r.u8() };
    }
    if (!r.done()) throw new Error('trailing STATE bytes');
    return { tick, records };
  }

  function decodeLeave(r) {
    const tick = r.u32();
    const n = r.u16();
    const ids = new Array(n);
    for (let i = 0; i < n; i++) ids[i] = r.u32();
    if (!r.done()) throw new Error('trailing LEAVE bytes');
    return { tick, ids };
  }

  function decodeInfo(r) {
    const id = r.u32();
    const name = r.str();
    if (!r.done()) throw new Error('trailing INFO bytes');
    return { id, name };
  }

  function decodeResult(r) {
    const seq = r.u32();
    const outcome = r.u16();
    const balance = r.u64();
    if (!r.done()) throw new Error('trailing RESULT bytes');
    return { seq, outcome, balance };
  }

  function decodeHotspot(r) {
    const tick = r.u32();
    const x = r.f32();
    const y = r.f32();
    const radius = r.f32();
    if (!r.done()) throw new Error('trailing HOTSPOT bytes');
    return { tick, x, y, radius };
  }

  function decodeTickEnd(r) {
    const tick = r.u32();
    const lastMoveSeq = r.u32();
    const x = r.f32();
    const y = r.f32();
    const flags = r.u8();
    const layer = r.u8();
    if (!r.done()) throw new Error('trailing TICK_END bytes');
    return { tick, lastMoveSeq, x, y, flags, layer };
  }

  function decodeReject(r) {
    const op = r.u8();
    const reason = r.u8();
    if (!r.done()) throw new Error('trailing REJECT bytes');
    return { op, reason };
  }

  /** Decode one server frame. Unknown opcodes (game extensions) pass through. */
  function decodeServer(op, payload) {
    const r = new Cursor(payload);
    switch (op) {
      case OP.WELCOME: return { op, msg: decodeWelcome(r) };
      case OP.STATE: return { op, msg: decodeState(r) };
      case OP.LEAVE: return { op, msg: decodeLeave(r) };
      case OP.INFO: return { op, msg: decodeInfo(r) };
      case OP.RESULT: return { op, msg: decodeResult(r) };
      case OP.HOTSPOT: return { op, msg: decodeHotspot(r) };
      case OP.TICK_END: return { op, msg: decodeTickEnd(r) };
      case OP.REJECT: return { op, msg: decodeReject(r) };
      default:
        if (op >= EXT_FIRST) return { op, msg: payload };
        return null;
    }
  }

  function frame(op, payload) {
    const out = new Uint8Array(3 + payload.length);
    new DataView(out.buffer).setUint16(0, 1 + payload.length, true);
    out[2] = op;
    out.set(payload, 3);
    return out;
  }

  function concat(parts) {
    let n = 0;
    for (const p of parts) n += p.length;
    const out = new Uint8Array(n);
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }

  function encodeHello(name) {
    let b = encoder.encode(name);
    if (b.length > 255) b = b.subarray(0, 255);
    const payload = new Uint8Array(1 + b.length);
    payload[0] = b.length;
    payload.set(b, 1);
    return frame(OP.HELLO, payload);
  }

  function encodeMove(seq, dx, dy) {
    const payload = new Uint8Array(12);
    const dv = new DataView(payload.buffer);
    dv.setUint32(0, seq >>> 0, true);
    dv.setFloat32(4, dx, true);
    dv.setFloat32(8, dy, true);
    return frame(OP.MOVE, payload);
  }

  function encodeUse(seq) {
    const payload = new Uint8Array(4);
    new DataView(payload.buffer).setUint32(0, seq >>> 0, true);
    return frame(OP.USE, payload);
  }

  function encodeLayer(seq, layer) {
    const payload = new Uint8Array(5);
    const dv = new DataView(payload.buffer);
    dv.setUint32(0, seq >>> 0, true);
    dv.setUint8(4, layer & 0xff);
    return frame(OP.LAYER, payload);
  }

  const api = {
    OP,
    STATE_RECORD,
    EXT_FIRST,
    decodeFrames,
    decodeServer,
    Cursor,
    encodeHello,
    encodeMove,
    encodeUse,
    encodeLayer,
    concat,
  };

  root.XenoProto = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
