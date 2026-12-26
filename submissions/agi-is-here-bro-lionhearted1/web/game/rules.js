// JS ports of crates/common/src/ceo.rs: the word filter, name rules and opportunity positions.
// web/test/rules.mjs checks them against the same cases as the Rust tests.

const isWordChar = c => /[\p{L}\p{N}@$]/u.test(c);
const FOLD = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', '@': 'a', 5: 's', $: 's', 7: 't' };
const fold = w => [...w.toLowerCase()].map(c => FOLD[c] || c).join('');
function runs(w) {
  const r = [];
  for (const c of w) { const l = r[r.length - 1]; if (l && l[0] === c) l[1]++; else r.push([c, 1]); }
  return r;
}
function containsRuns(w, b) {
  if (!b.length || b.length > w.length) return false;
  for (let i = 0; i + b.length <= w.length; i++) if (b.every((x, j) => w[i + j][0] === x[0] && w[i + j][1] >= x[1])) return true;
  return false;
}

export class Rules {
  constructor(cfg) {
    this.cfg = cfg;
    this.any = cfg.filter.banned.map(w => runs(fold(w)));
    this.exact = cfg.filter.banned_exact.map(w => runs(fold(w)));
  }
  wordBanned(word) {
    const w = runs(fold(word));
    return this.any.some(b => containsRuns(w, b)) || this.exact.some(b => b.length === w.length && containsRuns(w, b));
  }
  isClean(text) { return !text.split(/[^\p{L}\p{N}@$]+/u).some(w => w && this.wordBanned(w)); }
  mask(text) {
    let out = '', word = '';
    const flush = () => { if (word) { out += this.wordBanned(word) ? '*'.repeat([...word].length) : word; word = ''; } };
    for (const c of text) { if (isWordChar(c)) word += c; else { flush(); out += c; } }
    flush();
    return out;
  }
  /** Why a company name can't be used, or '' if it's fine. Mirrors Ceo::clean_name. */
  nameProblem(name) {
    const n = name.trim(), { min_chars, max_bytes } = this.cfg.names;
    if ([...n].length < min_chars) return `At least ${min_chars} characters`;
    if (new TextEncoder().encode(n).length > max_bytes) return `At most ${max_bytes} characters`;
    if (/\s/.test(n)) return 'No spaces (try Hype_Labs)';
    if (!/^[A-Za-z0-9._-]+$/.test(n)) return 'Letters, numbers and . - _ only';
    if (!this.isClean(n)) return 'Pick a different name';
    return '';
  }
  rankOf(rp) { let r = 0; this.cfg.ranks.forEach((k, i) => { if (rp >= k.min_rp) r = i; }); return r; }
}

export function mix32(a) {
  a = (a ^ (a >>> 16)) >>> 0;
  a = Math.imul(a, 0x7feb352d) >>> 0;
  a = (a ^ (a >>> 15)) >>> 0;
  a = Math.imul(a, 0x846ca68b) >>> 0;
  return (a ^ (a >>> 16)) >>> 0;
}
export const oppHash = (seed, w, r, k) => mix32((seed ^ mix32((w ^ mix32((r ^ mix32(k)) >>> 0)) >>> 0)) >>> 0);
export const HOTSPOT_REGION = 0xffff;
export const oppId = (w, r, k) => w * 1048576 + r * 16 + k;

export const OPP_PROBES = 8;

/** Mirrors ceo::opportunity. kind 0 = pitch (VC table), 1 = poach (rival office). solid(x, y): a building cell. */
export function opportunity(o, seed, w, region, k, hot, world = 10000, solid = () => false) {
  const base = oppHash(seed, w, region, k), kind = (base >>> 16) & 1;
  let x, y;
  if (region === HOTSPOT_REGION) {
    const h = base;
    if (k >= o.hotspot_extra || !hot) return null;
    const s = o.hotspot_spread, clamp = v => Math.min(world - 20, Math.max(20, v));
    x = clamp(Math.trunc(hot.x) + (h % (2 * s + 1)) - s);
    y = clamp(Math.trunc(hot.y) + ((h >>> 8) % (2 * s + 1)) - s);
  } else {
    const perRow = Math.floor(world / o.region), span = o.region - 40;
    if (k >= o.per_region || region >= perRow * perRow) return null;
    let i = 0;
    for (; i < OPP_PROBES; i++) {
      const h = i === 0 ? base : mix32((base ^ Math.imul(i, 0x9e3779b9)) >>> 0);
      x = (region % perRow) * o.region + 20 + h % span;
      y = Math.floor(region / perRow) * o.region + 20 + (h >>> 8) % span;
      if (!solid(x, y)) break;
    }
    if (i === OPP_PROBES) return null;
  }
  return { id: oppId(w, region, k), x, y, kind };
}

/** Opportunities in the regions around (x, y) plus Demo Day's, for the current window. */
export function oppsNear(o, seed, tick, x, y, hot, world = 10000, solid = () => false) {
  const w = Math.floor(tick / o.window_ticks), perRow = Math.floor(world / o.region), out = [];
  const rx = Math.floor(x / o.region), ry = Math.floor(y / o.region);
  for (let gy = ry - 1; gy <= ry + 1; gy++) for (let gx = rx - 1; gx <= rx + 1; gx++) {
    if (gx < 0 || gy < 0 || gx >= perRow || gy >= perRow) continue;
    for (let k = 0; k < o.per_region; k++) out.push(opportunity(o, seed, w, gy * perRow + gx, k, hot, world, solid));
  }
  for (let k = 0; k < o.hotspot_extra; k++) out.push(opportunity(o, seed, w, HOTSPOT_REGION, k, hot, world));
  return out.filter(Boolean);
}
