// Openwater client: shared state, protocol constants, chrome helpers,
// boat art and per-player looks. Every module imports the single mutable
// `st` object below; object identities (me/wallet/ents/...) never change.
import * as T from '../terrain.js';

export const C = { HELLO: 1, MOVE: 2, USE: 3, LAYER: 4, CAST: 0xa1, HOOK: 0xa2, FIGHT_END: 0xa3, SELL: 0xa4, BUY_BOAT: 0xa5, OPEN_BOX: 0xa6, PICK: 0xa7, CHAT: 0xa8 };
export const S = { WELCOME: 0x81, STATE: 0x82, LEAVE: 0x83, INFO: 0x84, RESULT: 0x85, HOTSPOT: 0x86, TICK_END: 0x87, REJECT: 0x88, FISH: 0xa1, WALLET: 0xa2, CHAT: 0xa3, FEED: 0xa4, WORLD: 0xa5, BOBBERS: 0xa6 };
export const TRAP = ['a hermit crab', 'a blue crab', 'a stone crab', 'a lobster', 'a sunken coin purse', 'a pirate\u2019s doubloon'];
export const F = { CAST_OK: 1, NIBBLE: 2, BITE: 3, FIGHT: 4, CAUGHT: 5, ESCAPED: 6, SPOOKED: 7, MISSED: 8 };
export const REJECT = { 1: 'Not right now', 2: 'Too far. Cast closer.', 3: 'That\u2019s not open water', 4: 'You need a bigger boat for that water', 5: 'Cooler is full. Sell at a Reef Market.', 6: 'Sail up to a Reef Market first', 7: 'Not enough money', 8: 'You already own that', 9: 'Buy the previous boat first', 10: 'Sold out. Time for a better box.', 11: 'Your cooler is empty', 12: 'Slow down a little', 13: 'Invalid input', 14: 'Pick an upgrade from your box first', 15: 'The trap needs a second to reset', 16: 'You can only anchor inside a Reef Atoll', 17: 'That boat has not been bought' };
export const STYLE_TITLE = ['Fish on! A steady puller', 'Fish on! It darts around', 'Fish on! A bulldog that dives hard', 'Fish on! A runner, watch the long runs', 'Fish on! A jumper, watch for leaps'];
export const ZONE_SUB = ['Reef Shallows \u00b7 everyone can fish here', 'Mid-Sea Channels \u00b7 Bay Cruiser water', 'Abyssal Deep \u00b7 Offshore Contender water'];
export const enc = new TextEncoder();
export const dec = new TextDecoder();
export const $ = (s) => document.querySelector(s);

export const st = {
  G: null, core: null, ws: null, rx: new Uint8Array(0),
  me: { id: 0, x: 0, y: 0, rx: 0, ry: 0, hx: 1, hy: 0, spd: 0, state: 0, layer: 0, name: '', tick: 0 },
  ents: new Map(),
  wallet: { cents: 0, cooler: 0, cap: 6, boat: 0, vessel: 0, bought: [0, 0, 0], sinceEpic: [0, 0, 0], sinceLeg: [0, 0, 0], stats: [0, 0, 0, 0, 0, 0], dex: 0, box: null, seen: false },
  hotspot: null, // {x, y, r, tick} from core S_HOTSPOT (the Big Frenzy)
  fishing: null, fight: null, dir: [0, 0], keys: new Set(),
  moveSeq: 0, useSeq: 0, layerSeq: 0,
  zoom: 3.2, mouse: null, mouseDown: false, coolerValue: 0,
  pb: new Map(), serverBest: new Map(), bigCatches: [], fx: [],
  boxPrice: null, picking: false, catchArmedAt: 0, launched: false,
  cam: { x: 4787.5, y: 4787.5 }, CW: 0, CH: 0, miniBase: null,
};
export const { me, wallet, ents, pb, serverBest, bigCatches, fx, cam } = st;
export const canvas = $('#scene');
export const ctx = canvas.getContext('2d');
export const mini = $('#minimap');
export const mctx = mini.getContext('2d');
export const sx = (x) => (x - st.cam.x) * st.zoom + st.CW / 2;
export const sy = (y) => (y - st.cam.y) * st.zoom + st.CH / 2;
export function screenToWorld(px, py) { return [st.cam.x + (px - st.CW / 2) / st.zoom, st.cam.y + (py - st.CH / 2) / st.zoom]; }
export const fmt$ = (c) => '$' + (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const fmtLb = (wh) => (wh / 100).toLocaleString('en-US', { minimumFractionDigits: wh < 1000 ? 2 : 1, maximumFractionDigits: wh < 1000 ? 2 : 1 });
export const esc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const tierColor = (r) => st.G.rarities[r].color;
export const statEff = (i, total) => st.G.stats[i].cap * (1 - Math.exp(-total / st.G.stats[i].cap));
export const kb = (k) => `<span class="k">${k}</span>`;
export const TOUCH = window.matchMedia('(pointer: coarse)').matches;
export const zoneName = (z) => T.ZONE_NAMES[z] || st.G?.zones[z]?.name || 'Open water';
export function send(w) { if (st.ws && st.ws.readyState === 1) st.ws.send(w.bytes()); }

export const icon = (d, cls = '') => `<svg class="ico ${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
export const ICON = {
  0: 'M3 12a9 9 0 0 1 18 0ZM12 12v8M8 20.5h8',
  1: 'M8 21l2-12h4l2 12M6.5 9h11M12 9V4.5M15 4.5h2.5M9.3 15h5.4',
  2: 'M2.5 9.5c2.3-1.8 4.7-1.8 7 0s4.7 1.8 7 0 3.4-1.4 5 0M2.5 15.5c2.3-1.8 4.7-1.8 7 0s4.7 1.8 7 0 3.4-1.4 5 0',
  lock: 'M6.5 11h11v9h-11ZM8.8 11V8.2a3.2 3.2 0 0 1 6.4 0V11',
  box: 'M3.5 9h17v10.5h-17ZM3.5 9l2-4h13l2 4M10 9v3.5h4V9',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  book: 'M5 4.5h10.5a3 3 0 0 1 3 3v12H8a3 3 0 0 1-3-3ZM5 16.5a3 3 0 0 1 3-3h10.5',
  up: 'M4 17l5.5-5.5 4 4L20 9M14.5 9H20v5.5',
  bird: 'M2.5 10c3-2.4 5.6-2.2 9.5 1.6 3.9-3.8 6.5-4 9.5-1.6',
  release: 'M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18.5 3v4h-4M5.5 21v-4h4',
  house: 'M4 11l8-6.5 8 6.5M6 9.5V20h12V9.5M10 20v-5h4v5',
  pin: 'M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11ZM12 12.3a2.3 2.3 0 1 0 0-4.6 2.3 2.3 0 0 0 0 4.6Z',
};

// ------------------------------------------------------------ boats
// Side profiles, bow to the right, waterline at y = 0. HULL is the owner's color.
function outboard(xr, fill, leg) {
  return [[`M${xr - 13} -37Q${xr - 14.5} -27 ${xr - 9} -22L${xr} -22L${xr} -36Q${xr - 6} -40 ${xr - 13} -37Z`, fill],
          [`M${xr - 8} -22L${xr - 3} -22L${xr - 3.6} 4L${xr - 7.4} 4Z`, leg]];
}
const BOAT_ART = {
  1: { box: [-68, -52, 126, 60], parts: [
    ['M-62 -30Q-63.5 -21 -58 -16L-49 -16L-49 -29Q-55 -33 -62 -30Z', '#1F252B'],
    ['M-61.5 -27.4Q-56 -30.8 -50 -27.8L-50 -26.4Q-56 -29.2 -61.5 -26Z', 'rgba(255,255,255,.4)'],
    ['M-57 -16L-52 -16L-52.6 4L-56.4 4Z', '#2B3238'],
    ['M-48 -12L28 -14Q44 -15 53 -19L47 -8Q40 1 24 3L-46 3Z', 'HULL'],
    ['M-46 -5L30 -5.5Q41 -6.5 46.5 -8.6L47 -8Q40 1 24 3L-46 3Z', 'rgba(8,20,32,.16)'],
    ['M-48 -12L28 -14Q44 -15 53 -19L52.3 -17.2Q44 -13.2 28 -12L-48 -10Z', '#F5F7F8'],
    ['M-46 -1.8L28 -1.8Q38 -2.2 44.4 -5.2L43.6 -3.6Q38 -0.6 28 -0.2L-46 -0.2Z', '#13222E'],
    ['M-15 -13L-6 -13L-6 -22L-15 -22Z', '#E1E7EA'],
    ['M-16 -22.5L-5 -22.5L-5 -25L-16 -25Z', '#56636D'],
    ['M-3 -13L14 -13.6L14 -25L4 -25Z', '#F5F7F8'],
    ['M4 -25L14 -25L16.6 -31L8.6 -31Z', 'rgba(150,206,232,.9)'],
    ['M-4.6 -13L-4.6 -44L-3 -44L-3 -13Z', '#C5CED4'],
    ['M15.4 -13.4L14 -44L15.6 -44L17 -13.4Z', '#C5CED4'],
    ['M-11 -43.4L23 -43.4L21 -48L-9 -48Z', '#24303A'],
  ], strokes: [['M30 -14L30 -18.5M40 -15L40 -19.5M30 -18.5L46 -21', '#D7DEE3', 0.8]] },
  2: { box: [-92, -120, 178, 128], parts: [
    ...outboard(-79.5, '#AEB7BE', '#2A3036'), ...outboard(-77, '#C3CBD1', '#2A3036'),
    ...outboard(-74.5, '#D7DDE1', '#2A3036'), ...outboard(-72, '#EEF1F3', '#2A3036'),
    ['M-72 -20L40 -22Q62 -24 80 -32L71 -14Q62 0 38 4L-70 4Z', 'HULL'],
    ['M-70 -7L40 -7.6Q56 -9 66 -12.5L71 -14Q62 0 38 4L-70 4Z', 'rgba(8,20,32,.18)'],
    ['M-72 -20L40 -22Q62 -24 80 -32L78.6 -28.8Q62 -21 40 -18.6L-72 -16.6Z', '#F5F7F8'],
    ['M-70 -3.2L40 -3.2Q52 -3.8 61 -7.2L60 -5.2Q52 -1.8 40 -1.4L-70 -1.4Z', '#F5F7F8'],
    ['M8 -12.6L28 -13.2L27.4 -10.6L8 -10.2Z', 'rgba(16,30,44,.85)'],
    ['M-33 -21L-20 -21L-20 -31L-33 -31Z', '#E1E7EA'],
    ['M-34 -31.5L-19 -31.5L-19 -35L-34 -35Z', '#56636D'],
    ['M-14 -21L30 -22L30 -40L2 -40Q-10 -37 -14 -30Z', '#F5F7F8'],
    ['M2 -40L30 -40L33.6 -50L9 -50Z', 'rgba(150,206,232,.9)'],
    ['M-13 -22L-11 -63L-8.6 -63L-10.6 -22Z', '#D1D8DD'],
    ['M33 -50L37 -63L39.4 -63L35.4 -50Z', '#D1D8DD'],
    ['M-22 -62L47 -62Q49.6 -64.5 47 -67L-19 -67Z', '#F5F7F8'],
    ['M-22 -62L47 -62L46.4 -63.6L-21.4 -63.6Z', '#B6C0C7'],
    ['M6 -67Q8 -73.5 15 -73.5Q22 -73.5 24 -67Z', '#F5F7F8'],
  ], strokes: [
    ['M-16 -66L-60 -112', '#CDD5DA', 1.1], ['M-4 -66L-40 -117', '#CDD5DA', 1.1],
    ['M40 -22L40 -27.5M50 -23.6L50 -29M60 -26.4L60 -31M38 -27.5L60 -31L74 -35.5', '#DCE3E8', 0.9],
  ] },
};
const HULL_DEFAULT = { 1: '#79C3BF', 2: '#1D3A5C' };
export function boatSvg(level, { width = 120, hull = HULL_DEFAULT[level], water = true } = {}) {
  const a = BOAT_ART[level]; const [x, y, w, h] = a.box;
  const parts = a.parts.map(([d, f]) => `<path d="${d}" fill="${f === 'HULL' ? hull : f}"/>`).join('');
  const strokes = a.strokes.map(([d, c, sw]) => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${sw}" stroke-linecap="round"/>`).join('');
  let sea = '';
  if (water) {
    let d = `M${x} 0.6`;
    for (let i = x; i < x + w; i += 10) d += 'q2.5 -1.6 5 0t5 0';
    sea = `<rect x="${x}" y="0.6" width="${w}" height="${y + h}" fill="#1B6B93"/><path d="${d}" fill="none" stroke="#E9F7FB" stroke-width="1.3" stroke-linecap="round"/>`;
  }
  return `<svg class="boat-art" viewBox="${x} ${y} ${w} ${h}" width="${width}" height="${(width * h / w).toFixed(1)}" aria-hidden="true">${strokes}${parts}${sea}</svg>`;
}

// ------------------------------------------------------------ per-player look
const SHIRTS = ['#3B82C4', '#2BA88A', '#D9A62E', '#8E6AD1', '#D0607F', '#3FA7C9', '#7A9A3A', '#C9773A'];
const SKINS = ['#F1C7A0', '#D9A47A', '#B47A52', '#8A5A3A', '#E8B994'];
export const LOOKS = new Map();
export function lookFor(id, isMe) {
  const key = isMe ? 'me' : id;
  let L = LOOKS.get(key);
  if (!L) {
    let h = Math.imul(id ^ 0x9e3779b9, 0x85ebca6b) >>> 0; h = (h ^ (h >>> 13)) >>> 0; h = Math.imul(h, 0xc2b2ae35) >>> 0; h = (h ^ (h >>> 16)) >>> 0;
    const shirt = isMe ? '#FF6A45' : SHIRTS[h % SHIRTS.length];
    L = { shirt, skin: SKINS[(h >>> 3) % SKINS.length], hat: (h >>> 5) % 2 ? '#F2EAD3' : '#24323E',
      bay: mix(shirt, '#FFFFFF', 0.28), big: mix(shirt, '#0E1A28', 0.5), phase: (h % 628) / 100 };
    LOOKS.set(key, L);
  }
  return L;
}

// ------------------------------------------------------------ drawing helpers
// ------------------------------------------------------------ drawing helpers
export const TAU = Math.PI * 2;
export const FONT = 'ui-rounded, "SF Pro Rounded", system-ui, -apple-system, "Segoe UI", sans-serif';
export function hexRgb(h) { const n = parseInt(h.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; }
export function mix(a, b, k) { const A = hexRgb(a), B = hexRgb(b); return `rgb(${Math.round(A[0] + (B[0] - A[0]) * k)},${Math.round(A[1] + (B[1] - A[1]) * k)},${Math.round(A[2] + (B[2] - A[2]) * k)})`; }
export function oval(g, x, y, rx, ry) { g.moveTo(x + rx, y); g.ellipse(x, y, rx, ry, 0, 0, TAU); }
export function roundRect(g, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, Math.abs(h) / 2, w / 2));
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}
// Stable per-cell noise for world decoration.
export function hash(ix, iy, s = 0) {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ Math.imul(s + 1, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
export function pill(text, x, y, bg, ink, weight = 700, size = 12) {
  ctx.font = `${weight} ${size}px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const w = ctx.measureText(text).width + 16, h = size + 8;
  ctx.fillStyle = 'rgba(0,12,24,.22)'; roundRect(ctx, x - w / 2, y - h / 2 + 2, w, h, h / 2); ctx.fill();
  ctx.fillStyle = bg; roundRect(ctx, x - w / 2, y - h / 2, w, h, h / 2); ctx.fill();
  ctx.beginPath(); ctx.moveTo(x - 4, y + h / 2 - 1); ctx.lineTo(x, y + h / 2 + 4); ctx.lineTo(x + 4, y + h / 2 - 1); ctx.fill();
  ctx.fillStyle = ink; ctx.fillText(text, x, y + 0.5);
  ctx.textBaseline = 'alphabetic';
}

