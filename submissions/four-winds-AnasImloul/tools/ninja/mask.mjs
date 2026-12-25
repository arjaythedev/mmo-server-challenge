// The core terrain map (docs/CORE.md -> Terrain) from the world: layer 0 on foot, 1 the rooftops, 2 water-walking,
// 3 lava-stepping; `free 3` and `hotspot 2`. Then the map rules checked here exactly as crates/common/src/map.rs
// checks them, and the crowd rule estimated: how much longer the walk between hotspot jumps is than the straight line.

import { reserved, sites } from './shrines.mjs';
import { G } from './model.mjs';

export const FREE = 0x3, HOT = 0x2;

export function terrainMask(w) {
  const m = new Uint8Array(G * G);
  for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) {
    const i = w.i(x, y);
    if ((w.lava[i] || w.water[i] || w.roof[i]) && reserved(x, y)) throw new Error(`Blocked shrine route at ${x},${y}`);
    if (w.lava[i]) { m[i] = 8; continue; }
    if (w.water[i] && !w.deck[i]) { m[i] = 4; continue; }
    if (w.roof[i]) continue;
    let v = 1;
    if (w.deck[i] && w.water[i]) v |= 4;
    for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
      const nx = x + dx, ny = y + dy;
      if (!w.in(nx, ny)) continue;
      const j = w.i(nx, ny);
      if (w.lava[j]) v |= 8;
      else if (w.water[j] && !w.deck[j]) v |= 4;
    }
    m[i] = v;
  }
  for (const [cx, cy] of sites) {
    for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) {
      const i = w.i(x, y);
      if (m[i] !== 1 || w.clear[i]) throw new Error(`Shrine needs open ground at ${x},${y}`);
      m[i] |= HOT;
    }
  }
  return m;
}

export const maskText = (m) => `free ${FREE.toString(16).toUpperCase()}\nhotspot ${HOT.toString(16).toUpperCase()}\n` + [...Array(G)].map((_, y) => [...m.subarray(y * G, (y + 1) * G)].map((v) => v.toString(16).toUpperCase()).join('')).join('\n') + '\n';

/** Breadth-first steps over (cell, layer) states from the seeds, using only `layers`. Returns Int32 distances (-1 unreached), cell-major. */
export function field(m, seeds, layers = 0xf) {
  const d = new Int32Array(G * G * 4).fill(-1), q = new Int32Array(G * G * 4);
  let head = 0, tail = 0;
  for (const [c, l] of seeds) if ((m[c] & layers) >> l & 1 && d[c * 4 + l] < 0) { d[c * 4 + l] = 0; q[tail++] = c * 4 + l; }
  while (head < tail) {
    const s = q[head++], c = s >> 2, l = s & 3, x = c % G, y = (c / G) | 0, nd = d[s] + 1;
    const mc = m[c] & layers;
    for (let k = 0; k < 4; k++) if (k !== l && (mc >> k) & 1 && d[c * 4 + k] < 0) { d[c * 4 + k] = d[s]; q[tail++] = c * 4 + k; }
    for (const [nx, ny] of [[x, y - 1], [x + 1, y], [x, y + 1], [x - 1, y]]) {
      if (nx < 0 || ny < 0 || nx >= G || ny >= G) continue;
      const n = ny * G + nx;
      if (((m[n] & layers) >> l) & 1 && d[n * 4 + l] < 0) { d[n * 4 + l] = nd; q[tail++] = n * 4 + l; }
    }
  }
  return d;
}

/** The rules of a valid map: errors (empty when valid) and the numbers. */
export function validate(m) {
  const errs = [], n = G * G, blocked = m.reduce((s, v) => s + (v === 0), 0);
  if (blocked > 0.2 * n) errs.push(`${((100 * blocked) / n).toFixed(1)}% blocked`);
  let bad = 0;
  for (let wy = 0; wy < G / 10; wy++) for (let wx = 0; wx < G / 10; wx++) {
    let open = false;
    for (let y = wy * 10; y < wy * 10 + 10 && !open; y++) for (let x = wx * 10; x < wx * 10 + 10; x++) if (m[y * G + x]) { open = true; break; }
    if (!open) bad++;
  }
  if (bad) errs.push(`${bad} 10x10 windows fully blocked`);
  const states = m.reduce((s, v) => s + popcount(v), 0), first = m.findIndex((v) => v);
  const all = field(m, [[first, ctz(m[first])]]), reached = all.reduce((s, v) => s + (v >= 0), 0);
  if (reached !== states) errs.push(`not connected: ${states - reached} of ${states} states unreached`);
  if (!m.some((v) => v & HOT)) errs.push('no hotspot cell');
  const fm = m.map((v) => v & FREE), fstates = fm.reduce((s, v) => s + popcount(v), 0), ff = fm.findIndex((v) => v);
  const free = field(fm, [[ff, ctz(fm[ff])]]), freached = free.reduce((s, v) => s + (v >= 0), 0);
  if (freached !== fstates) errs.push(`free layers not connected: ${fstates - freached} of ${fstates} free states unreached`);
  const count = (b) => m.reduce((s, v) => s + ((v >> b) & 1), 0);
  return { errs, blocked, states, layers: [0, 1, 2, 3].map(count), unreachedFree: freeUnreached(fm, free) };
}

function freeUnreached(fm, d) {
  const out = [];
  for (let c = 0; c < G * G && out.length < 5; c++) for (let l = 0; l < 2; l++) if ((fm[c] >> l) & 1 && d[c * 4 + l] < 0) { out.push([c % G, (c / G) | 0, l]); break; }
  return out;
}

const popcount = (v) => (v & 1) + ((v >> 1) & 1) + ((v >> 2) & 1) + ((v >> 3) & 1);
const ctz = (v) => (v & 1 ? 0 : v & 2 ? 1 : v & 4 ? 2 : 3);

/** splitmix64, as the core's hotspot path draws it. */
function splitmix(seed) {
  let s = BigInt.asUintN(64, BigInt(seed));
  return () => {
    s = BigInt.asUintN(64, s + 0x9e3779b97f4a7c15n);
    let z = s;
    z = BigInt.asUintN(64, (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n);
    z = BigInt.asUintN(64, (z ^ (z >> 27n)) * 0x94d049bb133111ebn);
    return Number((z ^ (z >> 31n)) >> 11n) * 2 ** -53;
  };
}
const reflect = (c) => { let t = (((c - 500) % 18000) + 18000) % 18000; if (t > 9000) t = 18000 - t; return 500 + t; };
const hot = (m, x, y) => (m[Math.min(G - 1, Math.max(0, Math.floor(y / 25))) * G + Math.min(G - 1, Math.max(0, Math.floor(x / 25)))] & HOT) !== 0;

/**
 * The hotspot's path for a seed over `periods` minutes, with the walk on free layers between each jump: the worst and
 * mean ratio of walking steps to the straight line, and the share of jumps a walker at 100 units/s covers in 55 s.
 */
export function follow(m, seeds = [1, 2, 3, 7, 42], periods = 40) {
  const fm = m.map((v) => v & FREE);
  let worst = 0, sum = 0, n = 0, late = 0, redraws = 0;
  for (const seed of seeds) {
    const next = splitmix(seed);
    const choose = (draw) => {
      let x, y;
      for (let i = 0; i < 1000; i++) {
        [x, y] = draw();
        if (hot(m, x, y)) return [x, y];
        redraws++;
      }
      // Core snaps the last miss to the nearest eligible centre, breaking ties in row order.
      let best = Infinity, at;
      for (let c = 0; c < m.length; c++) if (m[c] & HOT) {
        const a = (c % G + 0.5) * 25, b = (Math.floor(c / G) + 0.5) * 25;
        const d = (a - x) ** 2 + (b - y) ** 2;
        if (d < best) { best = d; at = [a, b]; }
      }
      if (!at) throw new Error('No shrine sites');
      return at;
    };
    let [x, y] = choose(() => [500 + 9000 * next(), 500 + 9000 * next()]);
    for (let k = 1; k < periods; k++) {
      const [nx, ny] = choose(() => {
        const a = 2 * Math.PI * next();
        return [reflect(x + Math.cos(a) * 3000), reflect(y + Math.sin(a) * 3000)];
      });
      const from = Math.floor(y / 25) * G + Math.floor(x / 25), to = Math.floor(ny / 25) * G + Math.floor(nx / 25);
      const d = field(fm, [[from, 0]], FREE), steps = Math.max(d[to * 4], d[to * 4 + 1]) >= 0 ? Math.min(...[d[to * 4], d[to * 4 + 1]].filter((s) => s >= 0)) : Infinity;
      const straight = Math.abs(nx - x) / 25 + Math.abs(ny - y) / 25, ratio = steps / Math.max(1, straight);
      worst = Math.max(worst, ratio); sum += ratio; n++;
      if ((steps * 25) / Math.SQRT2 > 5300) late++;
      x = nx; y = ny;
    }
  }
  return { worst, mean: sum / n, late, jumps: n, redraws };
}
