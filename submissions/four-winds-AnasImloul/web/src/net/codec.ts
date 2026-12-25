// Reading and writing frames: u16 length, u8 opcode, payload, little-endian (docs/PROTOCOL.md).

const text = new TextEncoder(), untext = new TextDecoder();

export class Writer {
  private readonly b: number[];
  constructor(op: number) { this.b = [op]; }
  u8(v: number): this { this.b.push(v & 255); return this; }
  u16(v: number): this { return this.u8(v).u8(v >> 8); }
  u32(v: number): this { return this.u16(v & 0xffff).u16(v >>> 16); }
  u64(v: bigint | number | string): this { const n = BigInt(v); return this.u32(Number(n & 0xffffffffn)).u32(Number(n >> 32n)); }
  f32(v: number): this { const d = new DataView(new ArrayBuffer(4)); d.setFloat32(0, v, true); for (let i = 0; i < 4; i++) this.u8(d.getUint8(i)); return this; }
  str(s: string): this { const b = text.encode(s).slice(0, 255); this.u8(b.length); for (const x of b) this.u8(x); return this; }
  frame(): Uint8Array<ArrayBuffer> { const out = new Uint8Array(this.b.length + 2); out[0] = this.b.length & 255; out[1] = this.b.length >> 8; out.set(this.b, 2); return out; }
}

export class Reader {
  constructor(private readonly dv: DataView, private p: number, readonly end: number) {}
  get remaining() { return this.end - this.p; }
  u8(): number { return this.dv.getUint8(this.p++); }
  u16(): number { const v = this.dv.getUint16(this.p, true); this.p += 2; return v; }
  u32(): number { const v = this.dv.getUint32(this.p, true); this.p += 4; return v; }
  u64(): bigint { const v = this.dv.getBigUint64(this.p, true); this.p += 8; return v; }
  f32(): number { const v = this.dv.getFloat32(this.p, true); this.p += 4; return v; }
  str(): string { const n = this.u8(), v = untext.decode(new Uint8Array(this.dv.buffer, this.dv.byteOffset + this.p, n)); this.p += n; return v; }
  list<T>(n: number, f: (r: Reader) => T): T[] { return Array.from({ length: n }, () => f(this)); }
}
