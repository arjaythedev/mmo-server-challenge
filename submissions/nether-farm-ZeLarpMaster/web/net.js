// The wire: frame codec and the WebSocket connection (docs/PROTOCOL.md).
// The bridge speaks UDP to the server; we get and send the plain frame stream
// (`u16 len, u8 opcode, payload`, little-endian), possibly several frames per message.

export const C = { HELLO: 0x01, MOVE: 0x02, USE: 0x03, LAYER: 0x04 };
export const S = { WELCOME: 0x81, STATE: 0x82, LEAVE: 0x83, INFO: 0x84, RESULT: 0x85, HOTSPOT: 0x86, TICK_END: 0x87, REJECT: 0x88 };

const enc = new TextEncoder();
const dec = new TextDecoder();

// A frame under construction: new W(op).u32(..).f32(..).bytes()
export class W {
  constructor(op) { this.op = op; this.b = []; }
  u8(v) { this.b.push(v & 255); return this; }
  u16(v) { this.b.push(v & 255, (v >> 8) & 255); return this; }
  u32(v) { this.b.push(v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255); return this; }
  i32(v) { return this.u32(v | 0); }
  u64(v) { return this.u32(v % 4294967296).u32(Math.floor(v / 4294967296)); }
  f32(v) { this.b.push(...new Uint8Array(new Float32Array([v]).buffer)); return this; }
  str(s) { const a = enc.encode(s).slice(0, 255); this.b.push(a.length, ...a); return this; }
  bytes() { const n = this.b.length + 1; return new Uint8Array([n & 255, n >> 8, this.op, ...this.b]); }
}

// A reader over one frame's payload.
export class R {
  constructor(dv, p, end) { this.dv = dv; this.p = p; this.end = end; }
  left() { return this.end - this.p; }
  u8() { return this.dv.getUint8(this.p++); }
  i8() { return this.dv.getInt8(this.p++); }
  u16() { const v = this.dv.getUint16(this.p, true); this.p += 2; return v; }
  u32() { const v = this.dv.getUint32(this.p, true); this.p += 4; return v; }
  i32() { const v = this.dv.getInt32(this.p, true); this.p += 4; return v; }
  u64() { const lo = this.dv.getUint32(this.p, true), hi = this.dv.getUint32(this.p + 4, true); this.p += 8; return hi * 4294967296 + lo; }
  f32() { const v = this.dv.getFloat32(this.p, true); this.p += 4; return v; }
  str() {
    const n = this.u8();
    const s = dec.decode(new Uint8Array(this.dv.buffer, this.dv.byteOffset + this.p, n));
    this.p += n;
    return s;
  }
}

export class Conn {
  // handlers: Map opcode -> (reader) => void. `onclose(wasOpen)` when the socket ends.
  constructor(handlers, { onopen, onclose } = {}) {
    this.handlers = handlers;
    this.onopen = onopen;
    this.onclose = onclose;
    this.ws = null;
    this.rx = new Uint8Array(0);
    this.open = false;
  }

  connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => { this.open = true; this.onopen && this.onopen(); };
    ws.onmessage = (ev) => this.feed(new Uint8Array(ev.data));
    ws.onclose = () => { const was = this.open; this.open = false; this.onclose && this.onclose(was); };
    ws.onerror = () => {};
    this.ws = ws;
  }

  send(w) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(w.bytes());
  }

  close() { if (this.ws) this.ws.close(); }

  // Split the byte stream into whole frames; a frame may straddle messages.
  feed(chunk) {
    let buf = chunk;
    if (this.rx.length) { buf = new Uint8Array(this.rx.length + chunk.length); buf.set(this.rx); buf.set(chunk, this.rx.length); }
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let p = 0;
    while (buf.length - p >= 2) {
      const len = dv.getUint16(p, true);
      if (len === 0) { p += 2; continue; }
      if (buf.length - p - 2 < len) break;
      const op = buf[p + 2];
      const h = this.handlers.get(op);
      if (h) {
        try { h(new R(dv, p + 3, p + 2 + len)); } catch (e) { console.error('bad frame', op.toString(16), e); }
      }
      p += 2 + len;
    }
    this.rx = buf.slice(p);
  }
}
