// Wire layer: the core frames from docs/PROTOCOL.md over the bridge's WebSocket (/ws).
// Every frame both ways is u16 len (bytes after it), u8 opcode, payload. Little-endian.
// Extension frames (0xA0..0xFF) are handed to onExt untouched.

const enc = new TextEncoder(), dec = new TextDecoder();

export const OP = {
  HELLO: 0x01, MOVE: 0x02, USE: 0x03, LAYER: 0x04,
  WELCOME: 0x81, STATE: 0x82, LEAVE: 0x83, INFO: 0x84, RESULT: 0x85, HOTSPOT: 0x86, TICK_END: 0x87, REJECT: 0x88,
};

export function frame(op, build) {
  const body = [];
  const w = {
    u8: v => body.push(v & 255),
    u16: v => body.push(v & 255, (v >> 8) & 255),
    u32: v => { const b = new DataView(new ArrayBuffer(4)); b.setUint32(0, v >>> 0, true); body.push(...new Uint8Array(b.buffer)); },
    f32: v => { const b = new DataView(new ArrayBuffer(4)); b.setFloat32(0, v, true); body.push(...new Uint8Array(b.buffer)); },
    str: s => { const b = enc.encode(s).slice(0, 255); body.push(b.length, ...b); },
  };
  if (build) build(w);
  const out = new Uint8Array(3 + body.length);
  out[0] = (body.length + 1) & 255; out[1] = (body.length + 1) >> 8; out[2] = op;
  out.set(body, 3);
  return out;
}

// Reader over one frame's payload.
export class Rd {
  constructor(dv, off, end) { this.dv = dv; this.o = off; this.end = end; }
  u8() { return this.dv.getUint8(this.o++); }
  u16() { const v = this.dv.getUint16(this.o, true); this.o += 2; return v; }
  u32() { const v = this.dv.getUint32(this.o, true); this.o += 4; return v; }
  f32() { const v = this.dv.getFloat32(this.o, true); this.o += 4; return v; }
  u64() { const lo = this.u32(), hi = this.u32(); return hi * 4294967296 + lo; }
  str() { const n = this.u8(); const s = dec.decode(new Uint8Array(this.dv.buffer, this.dv.byteOffset + this.o, n)); this.o += n; return s; }
}

// h: { welcome, state(tick, recs[{id,x,y,flags}]), leave(tick, ids), info(id,name), result(seq,outcome,balance),
//      hotspot(tick,x,y,r), tickEnd(tick,seq,x,y,flags,layer), reject(op,reason), ext(op, Rd), close() }
export function connect(url, h) {
  const ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';
  let pend = new Uint8Array(0);
  ws.onmessage = ev => {
    const b = new Uint8Array(ev.data);
    const all = new Uint8Array(pend.length + b.length);
    all.set(pend); all.set(b, pend.length);
    const dv = new DataView(all.buffer);
    let o = 0;
    while (all.length - o >= 2) {
      const len = dv.getUint16(o, true);
      if (all.length - o - 2 < len) break;
      if (len > 0) dispatch(dv.getUint8(o + 2), new Rd(dv, o + 3, o + 2 + len));
      o += 2 + len;
    }
    pend = all.slice(o);
  };
  ws.onclose = () => h.close && h.close();
  function dispatch(op, r) {
    switch (op) {
      case OP.WELCOME: { const id = r.u32(), tick = r.u32(), x = r.f32(), y = r.f32(); h.welcome(id, tick, x, y, r.str()); break; }
      case OP.STATE: {
        const tick = r.u32(), n = r.u16(), recs = new Array(n);
        for (let i = 0; i < n; i++) recs[i] = { id: r.u32(), x: r.f32(), y: r.f32(), flags: r.u8() };
        h.state(tick, recs); break;
      }
      case OP.LEAVE: { const tick = r.u32(), n = r.u16(), ids = []; for (let i = 0; i < n; i++) ids.push(r.u32()); h.leave(tick, ids); break; }
      case OP.INFO: { const id = r.u32(); h.info(id, r.str()); break; }
      case OP.RESULT: { const seq = r.u32(), oc = r.u16(); h.result(seq, oc, r.u64()); break; }
      case OP.HOTSPOT: { const t = r.u32(), x = r.f32(), y = r.f32(); h.hotspot(t, x, y, r.f32()); break; }
      case OP.TICK_END: { const t = r.u32(), s = r.u32(), x = r.f32(), y = r.f32(), f = r.u8(); h.tickEnd(t, s, x, y, f, r.u8()); break; }
      case OP.REJECT: { const op2 = r.u8(); h.reject(op2, r.u8()); break; }
      default: if (op >= 0xA0 && h.ext) h.ext(op, r);
    }
  }
  const send = f => ws.readyState === 1 && ws.send(f);
  return {
    ws,
    open: new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; }),
    hello: name => send(frame(OP.HELLO, w => w.str(name))),
    move: (seq, dx, dy) => send(frame(OP.MOVE, w => { w.u32(seq); w.f32(dx); w.f32(dy); })),
    use: seq => send(frame(OP.USE, w => w.u32(seq))),
    send,
  };
}
