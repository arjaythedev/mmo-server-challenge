import { deflateSync, inflateSync, crc32 } from 'node:zlib';
import { readFileSync, writeFileSync } from 'node:fs';

export function rgba(hex, a = 255) {
  if (Array.isArray(hex)) return hex;
  const n = parseInt(hex.slice(1, 7), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, hex.length > 7 ? parseInt(hex.slice(7, 9), 16) : a];
}

export const toHex = ([r, g, b]) => '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');

export class Img {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.d = new Uint8ClampedArray(w * h * 4);
  }

  inside(x, y) { return x >= 0 && y >= 0 && x < this.w && y < this.h; }

  set(x, y, c) {
    if (!c || !this.inside(x, y)) return;
    const [r, g, b, a] = rgba(c);
    const o = (y * this.w + x) * 4;
    this.d[o] = r; this.d[o + 1] = g; this.d[o + 2] = b; this.d[o + 3] = a;
  }

  /** Draws a colour over what is there, honouring its alpha. */
  blend(x, y, [r, g, b, a]) {
    if (!a || !this.inside(x, y)) return;
    if (a === 255) { this.set(x, y, [r, g, b, a]); return; }
    const o = (y * this.w + x) * 4, k = a / 255, da = this.d[o + 3] / 255, oa = k + da * (1 - k);
    for (let i = 0; i < 3; i++) this.d[o + i] = Math.round(([r, g, b][i] * k + this.d[o + i] * da * (1 - k)) / oa);
    this.d[o + 3] = Math.round(oa * 255);
  }

  alpha(x, y) { return this.inside(x, y) ? this.d[(y * this.w + x) * 4 + 3] : 0; }

  get(x, y) {
    const o = (y * this.w + x) * 4;
    return [this.d[o], this.d[o + 1], this.d[o + 2], this.d[o + 3]];
  }

  hex(x, y) { return this.alpha(x, y) ? toHex(this.get(x, y)) : null; }

  rect(x, y, w, h, c) {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c);
    return this;
  }

  draw(src, x, y, { flip = false } = {}) {
    for (let j = 0; j < src.h; j++) {
      for (let i = 0; i < src.w; i++) {
        const sx = flip ? src.w - 1 - i : i;
        if (src.alpha(sx, j)) this.blend(x + i, y + j, src.get(sx, j));
      }
    }
    return this;
  }

  flipped() { return new Img(this.w, this.h).draw(this, 0, 0, { flip: true }); }

  scaled(k) {
    const out = new Img(this.w * k, this.h * k);
    for (let y = 0; y < out.h; y++) for (let x = 0; x < out.w; x++) {
      const o = (((y / k) | 0) * this.w + ((x / k) | 0)) * 4, p = (y * out.w + x) * 4;
      out.d[p] = this.d[o]; out.d[p + 1] = this.d[o + 1]; out.d[p + 2] = this.d[o + 2]; out.d[p + 3] = this.d[o + 3];
    }
    return out;
  }
}

/** Builds a map of characters from rows; every row must be the same width. */
export function rows(name, lines) {
  const w = lines[0].length;
  lines.forEach((r, y) => {
    if (r.length !== w) throw new Error(`${name}: row ${y} is ${r.length} wide, expected ${w}: "${r}"`);
  });
  return lines;
}

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hash2(x, y, seed = 0) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise in world pixels; cell is the feature size. */
export function noise(seed, cell = 8) {
  const s = (t) => t * t * (3 - 2 * t);
  return (x, y) => {
    const fx = x / cell, fy = y / cell, i = Math.floor(fx), j = Math.floor(fy), tx = s(fx - i), ty = s(fy - j);
    const a = hash2(i, j, seed) + (hash2(i + 1, j, seed) - hash2(i, j, seed)) * tx;
    const b = hash2(i, j + 1, seed) + (hash2(i + 1, j + 1, seed) - hash2(i, j + 1, seed)) * tx;
    return a + (b - a) * ty;
  };
}

export const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
export const bayer = (x, y) => BAYER4[(y & 3) * 4 + (x & 3)];

export function writePNG(path, img) {
  const raw = Buffer.alloc((img.w * 4 + 1) * img.h);
  for (let y = 0; y < img.h; y++) {
    raw[y * (img.w * 4 + 1)] = 0;
    Buffer.from(img.d.buffer, y * img.w * 4, img.w * 4).copy(raw, y * (img.w * 4 + 1) + 1);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4), crc = Buffer.alloc(4), td = Buffer.concat([Buffer.from(type), data]);
    len.writeUInt32BE(data.length);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.w, 0);
  ihdr.writeUInt32BE(img.h, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  writeFileSync(path, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

/** Reads a non-interlaced PNG: 8-bit RGB, RGBA, grey or grey+alpha, or palette-indexed (1, 2, 4 or 8 bits). */
export function readPNG(path) {
  const buf = readFileSync(path);
  let w = 0, h = 0, type = 0, depth = 8, plte = null, trns = null;
  const idat = [];
  for (let o = 8; o < buf.length;) {
    const len = buf.readUInt32BE(o), kind = buf.toString('ascii', o + 4, o + 8), data = buf.subarray(o + 8, o + 8 + len);
    if (kind === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; type = data[9];
      if (data[12] !== 0 || (type !== 3 && depth !== 8) || ![0, 2, 3, 4, 6].includes(type)) throw new Error(`${path}: unsupported PNG format`);
    } else if (kind === 'PLTE') plte = data;
    else if (kind === 'tRNS') trns = data;
    else if (kind === 'IDAT') idat.push(data);
    o += len + 12;
  }
  const chans = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type], stride = Math.ceil((w * chans * depth) / 8), bpp = Math.max(1, (chans * depth) >> 3);
  const raw = inflateSync(Buffer.concat(idat)), px = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? px[dst + i - bpp] : 0, b = y ? px[dst - stride + i] : 0, c = i >= bpp && y ? px[dst - stride + i - bpp] : 0;
      let v = raw[src + i];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[dst + i] = v & 255;
    }
  }
  const img = new Img(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, o = y * stride;
    let r, g, b, al = 255;
    if (type === 3) {
      const k = (px[o + ((x * depth) >> 3)] >> (8 - depth - ((x * depth) & 7))) & ((1 << depth) - 1);
      [r, g, b] = [plte[k * 3], plte[k * 3 + 1], plte[k * 3 + 2]];
      if (trns && k < trns.length) al = trns[k];
    } else if (type === 0 || type === 4) {
      r = g = b = px[o + x * chans];
      if (type === 4) al = px[o + x * chans + 1];
    } else {
      [r, g, b] = [px[o + x * chans], px[o + x * chans + 1], px[o + x * chans + 2]];
      if (type === 6) al = px[o + x * chans + 3];
    }
    img.d[i * 4] = r; img.d[i * 4 + 1] = g; img.d[i * 4 + 2] = b; img.d[i * 4 + 3] = al;
  }
  return img;
}
