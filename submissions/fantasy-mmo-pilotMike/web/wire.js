// Frame writers/readers and the WebSocket byte splitter (docs/PROTOCOL.md).

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Length-prefixed frame builder: `u16 len, u8 opcode, payload` (little-endian). */
export class W {
  constructor(op) {
    this.b = [];
    this.op = op;
  }
  u8(v) {
    this.b.push(v & 255);
    return this;
  }
  u16(v) {
    this.b.push(v & 255, (v >> 8) & 255);
    return this;
  }
  i16(v) {
    return this.u16(v);
  }
  u32(v) {
    this.b.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255);
    return this;
  }
  f32(v) {
    const a = new Uint8Array(new Float32Array([v]).buffer);
    this.b.push(...a);
    return this;
  }
  str(s) {
    const a = enc.encode(s).slice(0, 255);
    this.b.push(a.length, ...a);
    return this;
  }
  bytes() {
    const n = this.b.length + 1;
    return new Uint8Array([n & 255, n >> 8, this.op, ...this.b]);
  }
}

/** Little-endian reader over one frame's payload. */
export class R {
  constructor(dv, p, end) {
    this.dv = dv;
    this.p = p;
    this.end = end;
  }
  u8() {
    return this.dv.getUint8(this.p++);
  }
  u16() {
    const v = this.dv.getUint16(this.p, true);
    this.p += 2;
    return v;
  }
  i16() {
    const v = this.dv.getInt16(this.p, true);
    this.p += 2;
    return v;
  }
  u32() {
    const v = this.dv.getUint32(this.p, true);
    this.p += 4;
    return v;
  }
  u64() {
    const lo = this.dv.getUint32(this.p, true);
    const hi = this.dv.getUint32(this.p + 4, true);
    this.p += 8;
    return hi * 4294967296 + lo;
  }
  f32() {
    const v = this.dv.getFloat32(this.p, true);
    this.p += 4;
    return v;
  }
  str() {
    const n = this.u8();
    const s = dec.decode(new Uint8Array(this.dv.buffer, this.dv.byteOffset + this.p, n));
    this.p += n;
    return s;
  }
}

/**
 * Buffer partial WebSocket messages and invoke `onFrame(op, reader)` for each
 * complete length-prefixed frame.
 */
export function createSplitter(onFrame) {
  let rx = new Uint8Array(0);
  return function onBytes(chunk) {
    const buf = new Uint8Array(rx.length + chunk.length);
    buf.set(rx);
    buf.set(chunk, rx.length);
    const dv = new DataView(buf.buffer);
    let p = 0;
    while (buf.length - p >= 2) {
      const len = dv.getUint16(p, true);
      if (buf.length - p - 2 < len) break;
      const op = buf[p + 2];
      try {
        onFrame(op, new R(dv, p + 3, p + 2 + len));
      } catch (e) {
        console.error('bad packet', op, e);
      }
      p += 2 + len;
    }
    rx = buf.slice(p);
  };
}
