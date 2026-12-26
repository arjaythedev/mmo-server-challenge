// Lantern Wars browser client (v2): lantern-view renderer, core netcode, stalk / catch / carry / bank,
// Hollows, the HUD, the tutorial and the small touches. Shared rules live in rules.js.
import { connect } from './net.js';
import * as R from './rules.js';
import { mockLayer, wireLayer, flagInfo, CARRY } from './team.js';
import { makeArt } from './art.js';
import { sfx, loadSamples } from './audio.js';
import * as UI from './ui.js';

const RAR = ['common', 'uncommon', 'rare', 'epic', 'legendary', 'mythic'];
const RNAME = ['Common', 'Uncommon', 'Rare', 'Epic', 'Legendary', 'Mythic'];
const RCOL = ['#c4cbe0', '#5fe0a8', '#6fa8ff', '#b48cff', '#f5b83b', '#ff7ad9'];
const TCOL = ['#f5b83b', '#5fe0a8', '#b48cff'], THUE = [0.10, 0.42, 0.75], TNAME = ['Amber', 'Jade', 'Violet'];
const GRASS = ['#132b40', '#193e47', '#254d49', '#3a5c44', '#396854', '#576f3b', '#828534'];
const DIRT = ['#2e2030', '#442c33', '#593734', '#6e4a46', '#865a4b', '#92756e'];
const FLOWER = ['#aab3c7', '#6b84cd', '#e0a845', '#d58ad0'];
const INK = '#0d142e';
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(v => v / 16);
const LANTERN = 150, HUSHED = 60;          // lit radius in world units = the 150-unit view rule (full light to 90)
const REACH = 40, LOCK = 52, CHARGE_MS = 320;
const params = new URLSearchParams(location.search);
const $ = id => document.getElementById(id);
const hexRGB = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const esc = s => String(s).replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);

// ------------------------------------------------------------------ assets
const M = (await fetch('sprites/manifest.json').then(r => r.json())).sprites;
const loadImg = src => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
const IMG = {};
await Promise.all([...Object.keys(M).map(k => loadImg('sprites/' + M[k].file).then(i => IMG[k] = i)),
  ...['grass-0', 'grass-1', 'grass-2', 'path', 'plaza', 'plaza-rune', 'planks', 'water'].map(k => loadImg(`sprites/tile/${k}.png`).then(i => IMG['tile/' + k] = i))]);
// festival banner poles: the grey pennant recoloured once per team (light greys take the team colour, by lightness)
for (let t = 0; t < 3; t++) {
  const src = IMG['prop/banner-pole'], c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
  const x = c.getContext('2d'); x.drawImage(src, 0, 0); const d = x.getImageData(0, 0, c.width, c.height), tc = hexRGB(TCOL[t]);
  for (let p = 0; p < d.data.length; p += 4) { const [r, g, b] = [d.data[p], d.data[p + 1], d.data[p + 2]]; if (d.data[p + 3] && Math.max(r, g, b) - Math.min(r, g, b) < 24 && r > 110) { const l = r / 235; d.data[p] = tc[0] * l; d.data[p + 1] = tc[1] * l; d.data[p + 2] = tc[2] * l; } }
  x.putImageData(d, 0, 0); IMG['prop/banner-' + t] = c; M['prop/banner-' + t] = M['prop/banner-pole'];
}
const ART = makeArt();
UI.initPanel(IMG['ui/panel-corner']);
function cnv(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
function pixels(img, fn, sx = 0, w = img.width) {
  const c = cnv(w, img.height), x = c.getContext('2d');
  x.drawImage(img, sx, 0, w, img.height, 0, 0, w, img.height);
  const d = x.getImageData(0, 0, c.width, c.height); fn(d.data, c.width, c.height); x.putImageData(d, 0, 0);
  return c;
}
const span = y => { const h = y < 8 ? 2 * y + 2 : 2 * (15 - y) + 2; return [16 - h, 16 + h]; };
const wob = (x, y, k = 0) => (Math.sin(x * 0.9 + k) + Math.sin(y * 1.7 + x * 0.3 + k * 2)) * 0.25 + 0.5;
const edge = (x, y, s) => { const u = x - 15.5, v = y - 7.5; return [8 + u / 2 + v, 8 - u / 2 + v, 8 - u / 2 - v, 8 + u / 2 - v][s]; };
const SIDES = [[-1, 0], [0, -1], [1, 0], [0, 1]];
const set = (d, p, c) => { d[p] = c[0]; d[p + 1] = c[1]; d[p + 2] = c[2]; };
function eachPx(fn) { for (let y = 0; y < 16; y++) { const [a, b] = span(y); for (let x = a; x < b; x++) fn(x, y); } }

const grassKey = Object.fromEntries(GRASS.map((h, i) => [hexRGB(h).join(), i]));
const shiftGrass = (img, fn) => pixels(img, (d, w) => {
  for (let p = 0; p < d.length; p += 4) {
    const i = grassKey[[d[p], d[p + 1], d[p + 2]].join()];
    if (i !== undefined && d[p + 3]) fn(d, p, i, (p / 4) % w, Math.floor(p / 4 / w));
  }
});
const GRASSV = [0, 1, 2].map(g => [-1, -0.5, 0, 0.5, 1].map(sh => shiftGrass(IMG['tile/grass-' + g], (d, p, i, x, y) => {
  const s = Math.abs(sh) === 0.5 ? (BAYER[(y & 3) * 4 + (x & 3)] < 0.5 ? Math.sign(sh) : 0) : sh;
  set(d, p, hexRGB(GRASS[clamp(i + s, 0, 6)]));
})));
const MISTV = [0, 1, 2].map(g => shiftGrass(IMG['tile/grass-' + g], (d, p, i) => { const c = hexRGB(GRASS[clamp(i - 1, 0, 6)]); set(d, p, [c[0] * 0.6 + 40 * 0.4, c[1] * 0.6 + 52 * 0.4, c[2] * 0.6 + 90 * 0.4]); }));
const MEADOWV = [0, 1, 2].map(g => pixels(GRASSV[g][3], d => { for (let n = 0; n < 6; n++) { const y = 3 + ((n * 7 + g * 3) % 10), [a, b] = span(y), x = a + 2 + ((n * 11 + g * 5) % Math.max(1, b - a - 4)); set(d, (y * 32 + x) * 4, hexRGB(FLOWER[(n + g) % 4])); } }));
function lipGrass(img) {
  const g2 = hexRGB(GRASS[2]), g3 = hexRGB(GRASS[3]), dk = hexRGB(DIRT[0]);
  return Array.from({ length: 16 }, (_, mask) => pixels(img, d => eachPx((x, y) => {
    for (let s = 0; s < 4; s++) {
      if (!(mask & (1 << s))) continue;
      const e = edge(x, y, s), wd = 1.5 + 2.5 * wob(x, y, 2), c = e < wd ? (e > wd - 1 && x % 2 ? g3 : g2) : e < wd + 1 ? dk : null;
      if (c) { set(d, (y * 32 + x) * 4, c); break; }
    }
  })));
}
const tinted = (img, f) => pixels(img, d => { for (let p = 0; p < d.length; p += 4) { const c = f(d[p], d[p + 1], d[p + 2], p); d[p] = c[0]; d[p + 1] = c[1]; d[p + 2] = c[2]; } });
const LIP = {
  [R.K.ROAD]: lipGrass(IMG['tile/path']),
  [R.K.PLAZA]: lipGrass(IMG['tile/plaza']),
  [R.K.RUNE]: lipGrass(IMG['tile/plaza-rune']),
  [R.K.RUIN]: lipGrass(tinted(IMG['tile/plaza'], (r, g, b, p) => ((p * 2654435761) >>> 0) % 13 === 0 ? [30, 32, 52] : [r * 0.72, g * 0.74, b * 0.8])),
  [R.K.GRAVE]: lipGrass(tinted(IMG['tile/path'], (r, g, b) => [r * 0.7, g * 0.62, b * 0.85])),
};
const WATERV = [0, 1, 2].map(f => {
  const w5 = hexRGB('#649cf4'), d0 = hexRGB(DIRT[0]), d1 = hexRGB(DIRT[1]), d2 = hexRGB(DIRT[2]);
  return Array.from({ length: 16 }, (_, mask) => pixels(IMG['tile/water'], d => eachPx((x, y) => {
    for (let s = 0; s < 4; s++) {
      if (!(mask & (1 << s))) continue;
      const e = edge(x, y, s), w = 3 + 2 * wob(x, y), p = (y * 32 + x) * 4;
      if (e < w - 1) { set(d, p, (x + y) % 5 ? d1 : d2); break; }
      if (e < w) { set(d, p, d0); break; }
      if (e < w + 1 && (x + 2 * y) % 3) { set(d, p, w5); break; }
    }
  }), f * 32, 32));
});
// hero strips recoloured per team (the art/scene.py recolor rule)
function rgb2hls(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
  if (mx === mn) return [0, l, 0];
  const s = l <= 0.5 ? (mx - mn) / (mx + mn) : (mx - mn) / (2 - mx - mn), rc = (mx - r) / (mx - mn), gc = (mx - g) / (mx - mn), bc = (mx - b) / (mx - mn);
  return [(((r === mx ? bc - gc : g === mx ? 2 + rc - bc : 4 + gc - rc) / 6) % 1 + 1) % 1, l, s];
}
function hls2rgb(h, l, s) {
  if (!s) return [l, l, l];
  const m2 = l <= 0.5 ? l * (1 + s) : l + s - l * s, m1 = 2 * l - m2;
  const v = hh => { hh = ((hh % 1) + 1) % 1; return hh < 1 / 6 ? m1 + (m2 - m1) * hh * 6 : hh < 0.5 ? m2 : hh < 2 / 3 ? m1 + (m2 - m1) * (2 / 3 - hh) * 6 : m1; };
  return [v(h + 1 / 3), v(h), v(h - 1 / 3)];
}
const HERO = [0, 1, 2].map(t => Object.fromEntries(['hero/walk-down', 'hero/walk-up'].map(k => [k, pixels(IMG[k], d => {
  for (let p = 0; p < d.length; p += 4) {
    if (!d[p + 3]) continue;
    const [, l, s] = rgb2hls(d[p] / 255, d[p + 1] / 255, d[p + 2] / 255);
    if (s < 0.3 && l > 0.35 && l < 0.97) set(d, p, hls2rgb(THUE[t], l * 0.85, 0.55).map(v => v * 255));
  }
})])));
HERO[-1] = { 'hero/walk-down': IMG['hero/walk-down'], 'hero/walk-up': IMG['hero/walk-up'] };
// the Lost: sleepwalkers, drained to a cold grey-blue (the lantern's amber stays: emissive)
HERO.lost = Object.fromEntries(['hero/walk-down', 'hero/walk-up'].map(k => [k, pixels(IMG[k], d => {
  for (let p = 0; p < d.length; p += 4) { if (!d[p + 3]) continue; const [h, l, s] = rgb2hls(d[p] / 255, d[p + 1] / 255, d[p + 2] / 255); if (s > 0.5 && h > 0.05 && h < 0.17 && l > 0.45) continue; const v = 0.3 * d[p] + 0.59 * d[p + 1] + 0.11 * d[p + 2]; set(d, p, [v * 0.62 + 34, v * 0.68 + 40, v * 0.8 + 62]); }
})]));
// drifting mist: a dithered noise sheet, tiled
const MIST = (() => {
  const c = cnv(256, 128), x = c.getContext('2d'), d = x.createImageData(256, 128);
  for (let j = 0; j < 128; j++) for (let i = 0; i < 256; i++) {
    const n = (Math.sin(i / 23 + Math.sin(j / 17) * 2) + Math.sin(j / 11 + i / 41) + Math.sin((i + j) / 29)) / 3;
    if (n * 0.9 + 0.2 > BAYER[(j & 3) * 4 + (i & 3)] + 0.35) { const p = (j * 256 + i) * 4; d.data[p] = 150; d.data[p + 1] = 170; d.data[p + 2] = 215; d.data[p + 3] = 255; }
  }
  x.putImageData(d, 0, 0); return c;
})();

// ------------------------------------------------------------------ the map (same function as terrain.txt)
const MAP = R.buildMap();
const kindAt = (i, j) => (i < 0 || j < 0 || i >= R.N || j >= R.N) ? R.K.GRASS : MAP.kind[j * R.N + i];
const propAt = (i, j) => (i < 0 || j < 0 || i >= R.N || j >= R.N) ? (R.u01(i, j, 20) < 0.5 ? (R.u01(i, j, 21) < 0.35 ? R.P.OAK : R.P.PINE) : 0) : MAP.prop[j * R.N + i];
const featAt = (x, y) => MAP.feat[clamp(Math.floor(y / 400), 0, 24) * 25 + clamp(Math.floor(x / 400), 0, 24)];
const SOFT = k => k === R.K.GRASS || k === R.K.MEADOW || k === R.K.MIST;
const PROP = {
  [R.P.BRAZIER]: { k: 'prop/brazier', light: 'fire' }, [R.P.COTTAGE]: { k: 'prop/cottage', light: 'window' },
  // native-scale buildings and landmarks: anchored at the bottom point of their footprint (base: 8 px below the cell centre)
  [R.P.HOUSE]: { k: 'prop/house-large', light: 'house', base: 1 }, [R.P.INN]: { k: 'prop/inn', light: 'house', base: 1 },
  [R.P.CHAPEL]: { k: 'prop/ruined-chapel', base: 1 }, [R.P.GRAVEYARD]: { k: 'prop/graveyard', base: 1 }, [R.P.ARCH]: { k: 'prop/stone-arch', base: 1 },
  [R.P.OAK]: { k: 'prop/oak', tree: 1 }, [R.P.PINE]: { k: 'prop/pine', tree: 1 }, [R.P.DEADTREE]: { a: ART.deadtree, tree: 1 },
  [R.P.GRAVE]: { a: ART.grave }, [R.P.PILLAR]: { a: ART.pillar }, [R.P.WALL]: { a: ART.wall },
  [R.P.GIANT_TREE]: { k: 'prop/dead-tree', mark: 1, base: 1 }, [R.P.BELL_TOWER]: { k: 'prop/bell-tower', mark: 1, base: 1 },
  // festival plazas: all walk-over art (nothing here is solid)
  [R.P.FEST_BRAZIER]: { k: 'prop/festival-brazier', light: 'fire', base: 1 } /* on the plaza's centre corner */, [R.P.WELL]: { k: 'prop/well' },
  [R.P.STALL]: { vars: ['prop/stall-red', 'prop/stall-teal', 'prop/stall-violet'], light: 'stall' },
  [R.P.LANTERN_POST]: { k: 'prop/lantern-post', light: 'lamp' }, [R.P.BANNER]: { vars: ['prop/banner-0', 'prop/banner-1', 'prop/banner-2'] },
};

// ------------------------------------------------------------------ state
const G = {
  id: null, name: '', tick: 0, tickAt: 0, flags: 0,
  me: { x: 5012, y: 5012, px: 5012, py: 5012, dx: 5012, dy: 5012, face: 'hero/walk-down', flip: false, moving: false, anim: 0 },
  others: new Map(), names: new Map(), hot: null,
  balance: 0, useSeq: 1, moveSeq: 0, dir: [0, 0], lastUse: -1e9,
  pending: new Map(), caught: new Map(), flee: new Map(),
  hold: null, pops: [], parts: [], rings: [], alerts: [], path: [], dread: 0, beat: 0, heartAt: 0, hissAt: 0, moanAt: 0, shriekAt: 0, flareUntil: 0, countAt: 0, lastN: 0, fliers: [], pings: [], eyes: [], texts: [],
  shake: { until: 0, amp: 0 }, stopUntil: 0, flash: null, flood: null, gutter: 0, edge: 0, scatter: [], seenAt: 0, beams: [], leadPos: new Map(), takes: [], lastCarried: [], R: LANTERN, hushK: 0,
  journal: (() => { try { return JSON.parse(localStorage.getItem('lw.journal')) || [0, 0, 0, 0, 0, 0]; } catch { return [0, 0, 0, 0, 0, 0]; } })(),
  tut: null, ui: 'start', banner: null, toasts: [], board: [], keySel: 0, hintsUntil: 0, typed: '', barJump: 0, bar: null,
};
window.lw = G; // for the console
const tickF = () => G.tick + Math.min(2, (performance.now() - G.tickAt) / 50);

// ------------------------------------------------------------------ net + the game layer
const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
let net;
const ctxL = {
  get net() { return net; }, map: MAP, seed: Number(params.get('seed') || 42),
  myId: () => G.id, myName: () => G.name, me: () => G.me, tick: () => G.tick,
  flags: () => G.flags, player: id => G.others.get(id),
  players: () => [...G.others.values()].map(o => ({ id: o.id, x: o.x, y: o.y, flags: o.flags, name: G.names.get(o.id) })),
};
const L = params.get('mock') === '1' ? mockLayer(ctxL) : wireLayer(ctxL); // the real server, unless ?mock=1 asks for the local stand-in
window.lwLayer = L;
const st = L.st;

// join: the title demo keeps playing until WELCOME. No answer, or a link that goes quiet, always says so on screen
const JOIN_MS = 6000, QUIET_MS = 2500, LOST_MS = 10000;
function newSession() {
  L.reset(); G.others.clear(); G.names.clear(); G.pending.clear(); G.caught.clear(); G.flee.clear(); G.leadPos.clear(); G.path = []; G.board = [];
  Object.assign(G, { hot: null, act: undefined, tut: null, banner: null, flood: null, flash: null, toasts: [], texts: [], pops: [], pings: [], alerts: [], beams: [], fliers: [], scatter: [], takes: [], lastCarried: [], hold: null, chorus: null, lesson: null, fill: null, fledT: 0, dir: [0, 0], flags: 0, dread: 0, square: null, teamTold: -1, quiet: false, connErr: '' });
  held.clear();
}
function dropLink(why) {
  const old = net; net = null; G.id = null; newSession(); G.connErr = why; G.ui = 'start'; G.demoT0 = 0; G.demoLoop = undefined;
  if (old) old.ws.close();
}
function start(name) {
  G.name = name; G.connErr = ''; G.ui = 'joining'; G.heardAt = performance.now();
  const me = connect(url, {
    welcome(id, tick, x, y, nm) {
      if (net !== me) return;
      attractEnd(); newSession();
      G.id = id; G.name = nm; G.tick = tick; G.tickAt = G.heardAt = performance.now();
      Object.assign(G.me, { x, y, px: x, py: y, dx: x, dy: y });
      G.ui = null; G.hintsUntil = performance.now() + 25000;
      G.met = !params.has('tutorial') && !!store('lw.met');
      G.basic = false; G.hushTold = !!store('lw.hush'); // basic: a quiet HUD until your first bank
      if (params.has('tutorial') || !store('lw.tut')) { G.basic = true; tutStart(); }
    },
    state(tick, recs) {
      if (net !== me || G.id == null) return;
      for (const r of recs) {
        let o = G.others.get(r.id);
        if (!o) G.others.set(r.id, o = { id: r.id, s: [], x: r.x, y: r.y, flags: r.flags, face: 'hero/walk-down', flip: false, anim: Math.random() * 4, moving: false });
        o.flags = r.flags;
        if (!o.s.length || o.s[o.s.length - 1].t < tick) o.s.push({ t: tick, x: r.x, y: r.y });
        if (o.s.length > 10) o.s.shift();
      }
    },
    leave(tick, ids) { if (net === me && G.id != null) for (const id of ids) G.others.delete(id); },
    info(id, nm) { if (net === me) G.names.set(id, nm); },
    result(seq, oc, bal) { G.balance = bal; G.pending.get(seq) && (G.pending.get(seq).oc = oc); L.result(seq, oc); },
    hotspot(tick, x, y, r) {
      if (net !== me || G.id == null) return;
      const moved = G.hot && (G.hot.x !== x || G.hot.y !== y);
      const was = G.hot; G.hot = { x, y, r }; L.onHotspot(tick, x, y);
      if (moved) { const s = R.squareAt(x, y); if (!minuteCard(was.x, was.y)) banner(s ? `The Great Spirit rises at ${s.name}` : 'The Great Spirit rises', '#cfe0ff'); sfx.horn(); }
    },
    tickEnd(tick, seq, x, y, flags) { if (net !== me || G.id == null) return; const m = G.me; m.px = m.x; m.py = m.y; m.x = x; m.y = y; G.flags = flags; G.tick = tick; G.tickAt = G.heardAt = performance.now(); },
    reject(op, reason) { const m = { 15: 'Too fast: one catch a second', 20: 'No teammate within reach', 21: 'A flare burns 3 carried spirits', 22: 'Slow down' }[reason]; if (m) toast(m, '#8e93b3'); },
    ext: (op, r) => { if (net === me && G.id != null) L.ext(op, r); },
    close() { if (net === me) dropLink(G.id == null ? 'Cannot reach the server' : 'Lost the connection to the server'); },
  });
  net = me;
  me.open.then(() => { me.hello(name); L.hush(false); }, () => {}); // HUSH 0 wakes us: never-awake players are the Lost. A failed open also fires close()
}
setInterval(() => { // a UDP server that dies says nothing, and the bridge's socket stays open
  if (!net) return;
  const quiet = performance.now() - G.heardAt;
  if (G.id == null) { if (quiet > JOIN_MS) dropLink('The server is not answering'); }
  else { G.quiet = quiet > QUIET_MS; if (quiet > LOST_MS) dropLink('Lost the connection to the server'); }
}, 500);
function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { return null; } }

// ------------------------------------------------------------------ game layer events
L.on.team = () => { if (st.team === G.teamTold) return; G.teamTold = st.team; banner(`You are ${TNAME[st.team]}`, TCOL[st.team], 1); hud(); }; // NIGHT comes again after every dawn
// the minute's result, kept from SHARE and your own banks until the Great Spirit moves
const periodNow = () => Math.floor((G.tick + 1) / 1200);
function fillOf(p) { return G.fill && G.fill.p === p ? G.fill : (G.fill = { p, mine: 0, share: [0, 0, 0], lit: -1 }); }
function gave(pts) { if (st.shareState === 0) fillOf(periodNow()).mine += pts; } // points count until the bar is full
L.on.share = () => {
  if (st.share.some(v => v)) { const f = fillOf(Math.floor(G.tick / 1200)); f.share = [...st.share]; f.goal = st.goal; }
  hud();
};
function minuteCard(x, y) { // the Great Spirit just moved from (x, y)
  const f = G.fill; G.fill = null; if (!f || G.basic) return false;
  const from = R.squareAt(x, y), name = from ? from.name : 'the square', sum = f.share[0] + f.share[1] + f.share[2];
  if (f.lit < 0 && !f.mine) return false;
  const you = f.mine ? `You gave ${f.mine} of ${Math.max(sum, f.mine)}` : 'Bank to help light the next';
  if (f.lit < 0) { banner(`${name} stayed dark`, '#8e93b3', 1, you); return true; }
  banner(`${TNAME[f.lit]} lit ${name}`, TCOL[f.lit], 1, you);
  if (f.lit === st.team && f.mine) cheer(TCOL[f.lit]);
  return true;
}
function cheer(c) {
  const m = G.me; ring(m.x, m.y, c, 46, 700); ring(m.x, m.y, '#ffffff', 30, 500, 90); burst(m.x, m.y, c, 40); burst(m.x, m.y, '#fae284', 24);
  G.flash = { c, t0: performance.now(), ms: 500 }; shake(3, 260); sfx.horn();
}
L.on.beacon = (b, flipped) => {
  if (G.hot && Math.hypot(b.x - G.hot.x, b.y - G.hot.y) < 50) {
    fillOf(periodNow()).lit = b.team;
    const mineName = b.name === G.name;
    banner(`${TNAME[b.team]} ${flipped ? 'takes' : 'lights'} a beacon${b.name ? `: ${b.name}` : ''}`, TCOL[b.team]);
    G.flash = { c: TCOL[b.team], t0: performance.now(), ms: mineName ? 900 : 500 }; sfx.horn();
  }
  hud();
};
L.on.dawn = (w, c, banked) => { st.rescued.clear(); st.taken.clear(); st.lead = []; G.leadPos.clear(); banner(TNAME[w] ? `Dawn. ${TNAME[w]} wins the night` : 'Dawn. Nobody wins the night', TCOL[w] || '#cfe0ff', 2); toast(`Beacons ${c.join(' / ')}. You banked ${banked}. A new night begins.`, '#fae284'); G.flood = { c: TCOL[w] || '#cfe0ff', t0: performance.now() }; hud(); };
L.on.hunt = (k, on) => {
  if (!on) return;
  const p = L.hollowAt(k, tickF()); if (!p) return;
  const [x] = scr(p[0], p[1]); sfx.hiss(clamp((x - gw / 2) / (gw / 2), -1, 1));
  G.alerts.push({ k, t0: performance.now() });
  if (!G.hushTold && !G.tut && G.id != null) G.lesson = { k, t0: performance.now() };
};
// the first real chase teaches hush: the hint stays until you hush, or it gives up
function lessonTick(now) {
  const l = G.lesson; if (!l) return null;
  const h = st.hunt.get(l.k), on = h && h.mode === 1 && (h.target ?? G.id) === G.id;
  if (st.hushed) l.did = true;
  if (!on || now - l.t0 > 12000) { G.lesson = null; if (l.did) { G.hushTold = true; store('lw.hush', '1'); toast('It lost you', '#9fd0ff'); } return null; }
  return l.did ? 'Stay hushed' : `It sees your light. Hold [${keyName(KEYS.hush)}]${TOUCH ? '' : ' to hush'}`;
}
L.on.catch = c => {
  const p = G.pending.get(c.seq); G.pending.delete(c.seq);
  const at = p || { x: G.me.x, y: G.me.y };
  if (c.verdict) {
    G.pops.push({ oc: c.oc, x: at.x, y: at.y, t0: performance.now(), pts: c.pts, verdict: c.verdict });
    G.journal[c.oc]++; store('lw.journal', JSON.stringify(G.journal));
    setTimeout(() => sfx.reveal(c.oc), 120);
  }
  if (p && p.local !== c.verdict) G.texts.push({ x: at.x, y: at.y, s: ['Missed', 'Good', 'Perfect'][c.verdict], c: '#cfe0ff', t0: performance.now() });
  if (G.tut) tutEvent('catch', c);
  hud();
};
L.on.carry = (reason, other) => {
  const who = G.names.get(other) || 'a teammate';
  if (reason === CARRY.FADE) toast('A carried spirit fades while you hush', '#8e93b3');
  else if (reason === CARRY.PASS_OUT) toast(`Passed your spirits to ${who}`, TCOL[st.team]);
  else if (reason === CARRY.PASS_IN) toast(`${who} passed you spirits`, TCOL[st.team]);
  else if (reason === CARRY.PICKUP) { toast('You picked up dropped spirits', '#fae284'); sfx.reveal(1); }
  hud();
};
L.on.bank = (n, pts, extra = 0) => {
  const firstBank = G.basic;
  if (firstBank) { G.basic = false; G.hintsUntil = performance.now() + 15000; banner('Banked!', TCOL[st.team], 1, `+${pts} for ${TNAME[st.team]}`); cheer(TCOL[st.team]); }
  gave(pts);
  const m = G.me, [sx, sy] = scr(m.dx, m.dy), b = G.bar || { x: gw / 2, y: 20, w: 0, h: 4 };
  const tx = b.x + b.w * Math.min(1, st.share.reduce((a, c) => a + c, 0) / st.goal), ty = b.y + b.h / 2;
  for (let i = 0; i < Math.max(1, n); i++) G.fliers.push({ x0: sx, y0: sy - 14, x1: tx, y1: ty, t0: performance.now() + i * 90, c: TCOL[st.team] });
  G.barJump = performance.now() + 700 + n * 90;
  if (!firstBank) G.texts.push({ x: m.x, y: m.y, s: `+${pts} banked`, c: TCOL[st.team], t0: performance.now(), big: 1 });
  sfx.bank(n);
  // a village's request: its wanted spirits counted double
  if (extra) { // only what the server actually added
    const b = R.nearestBrazier(m.x, m.y), gx = Math.floor(b[0] / 400), gy = Math.floor(b[1] / 400), v = VILLAGES.find(q => q.gx === gx && q.gy === gy), want = R.villageWant(gx, gy, st.night);
    toast(`${v ? v.s : 'The village'} thanks you: ${RNAME[want].toLowerCase()} spirits x2  +${extra}`, RCOL[want]); sfx.bell();
  }
  if (G.tut) tutEvent('bank');
  hud();
};
L.on.caught = (id, x, y, n) => {
  const now = performance.now(), mine = id === G.id, ocs = mine && G.lastCarried.length ? G.lastCarried.map(s => s.oc) : Array.from({ length: n }, (_, i) => i % 3);
  // every carried spirit scatters outward and flees into the dark (everyone in view sees it)
  ocs.forEach((oc, i) => { const a = i / ocs.length * 6.283 + Math.random() * 0.6, sp = 90 + Math.random() * 70; G.scatter.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, oc, t0: now + i * 25, ph: Math.random() * 6 }); });
  if (mine) {
    G.stopUntil = now + 140; G.edge = now; G.gutter = now + 1300; G.lastCarried = [];
    shake(7, 500); sfx.sting(); G.dread = 0;
    setTimeout(() => banner(`A Hollow took ${n} spirit${n > 1 ? 's' : ''}`, '#9fd0ff'), 160); toast('Safe for 5 seconds: run to a fire', '#9fd0ff');
  }
  hud();
};
L.on.pickup = () => hud();
L.on.flare = (id, x, y) => {
  if (id === G.id) toast('Flare! Hollows nearby are stunned', '#fae284');
  G.flash = { c: '#ffffff', t0: performance.now(), ms: 250 }; sfx.flare();
  for (let i = 0; i < 40; i++) G.parts.push({ x, y, vx: Math.cos(i) * 90, vy: Math.sin(i) * 90, t0: performance.now(), life: 600, c: '#fae284', z: 14 });
  hud();
};
// the Lost: one follows you (mode 0), or is home at a fire (mode 1)
L.on.lost = (id, mode, pts) => {
  const lp = G.leadPos.get(id), o = G.others.get(id), x = lp ? lp.x : o ? o.x : G.me.x, y = lp ? lp.y : o ? o.y : G.me.y;
  if (mode === 0) {
    if (!lp && o) G.leadPos.set(id, { x: o.x, y: o.y, e: { id, face: o.face, flip: o.flip, anim: 0, moving: false } });
    sfx.whisper(); burst(x, y - 12, '#cfe0ff', 8);
    if (!G.lostTold) { G.lostTold = true; toast('A Lost one follows your light. Bring it to a fire.', '#cfe0ff'); }
  } else {
    gave(pts); G.leadPos.delete(id); sfx.bank(3); burst(x, y - 12, '#fae284', 22); ring(x, y - 10, '#fae284', 26, 600);
    toast(`A Lost one is home  +${pts}`, '#fae284');
  }
};
L.on.ping = (id, x, y, kind) => { G.pings.push({ id, x, y, kind, t0: performance.now() }); sfx.ping(); };
L.on.trail = (x, y) => { const s = R.squareAt(x, y); banner(s ? `Next: ${s.name}. Follow the lanterns` : 'A lantern trail: the Great Spirit moves soon', '#fae284'); };
L.on.first = (mine) => { if (st.first && st.first.left === 10) { const t = st.first.team; banner(`First Light: ${TNAME[t]}${mine ? ' (you!)' : ''}`, TCOL[t]); } hud(); };
L.on.board = rows => { G.board = rows; };
L.on.showoff = (id, oc, x, y) => {
  shake(oc >= 4 ? 5 : 3, 350);
  if (id !== G.id) toast(`${G.names.get(id) || 'Someone'} caught a${oc === 3 ? 'n' : ''} ${RNAME[oc]} spirit nearby`, RCOL[oc]);
  for (let i = 0; i < 18; i++) G.parts.push({ x, y, vx: (Math.random() - 0.5) * 40, vy: (Math.random() - 0.5) * 40, t0: performance.now(), life: 1200, c: RCOL[oc], z: 20 + i * 3 });
};
function shake(amp, ms) { G.shake = { amp, until: performance.now() + ms }; }

// ------------------------------------------------------------------ keys (rebindable)
const ACTIONS = [['up', 'Walk up'], ['left', 'Walk left'], ['down', 'Walk down'], ['right', 'Walk right'], ['catch', 'Catch (hold, release on the beat)'], ['hush', 'Hush (hold)'], ['flare', 'Flare'], ['pass', 'Pass spirits'], ['ping', 'Ping (twice = help)'], ['map', 'Map and leaderboard']];
const DEF = { up: 'KeyW', left: 'KeyA', down: 'KeyS', right: 'KeyD', catch: 'Space', hush: 'KeyJ', flare: 'KeyK', pass: 'KeyU', ping: 'KeyH', map: 'KeyI' };
let KEYS = { ...DEF, ...(() => { try { return JSON.parse(store('lw.keys')) || {}; } catch { return {}; } })() };
const ARROWS = { ArrowUp: 'up', ArrowLeft: 'left', ArrowDown: 'down', ArrowRight: 'right' };
const MOVEV = { up: [-1, -1], down: [1, 1], left: [-1, 1], right: [1, -1] };
const actionOf = code => ARROWS[code] || Object.keys(KEYS).find(a => KEYS[a] === code);
const view = $('view'), vx = view.getContext('2d');
const TOUCH = matchMedia('(pointer: coarse)').matches; // on-screen controls instead of keys
const keyName = c => TOUCH ? actionOf(c) || c : c === 'Space' ? 'Space' : c.replace(/^Key|^Digit/, '').replace('Arrow', '');
const held = new Set();
let rebinding = null, lastPing = -1e9, pingT = 0;
addEventListener('wheel', e => { if (G.ui === 'map') { e.preventDefault(); if (performance.now() - (G.wheelAt || 0) > 150) { G.wheelAt = performance.now(); mapZoom(e.deltaY > 0 ? 1 : -1); } } }, { passive: false });
addEventListener('keydown', e => {
  sfx.unlock();
  if (rebinding) { e.preventDefault(); if (e.code !== 'Escape') { KEYS[rebinding] = e.code; store('lw.keys', JSON.stringify(KEYS)); } rebinding = null; return; }
  if (G.ui === 'joining') { e.preventDefault(); return; }
  if (G.ui === 'start') { startKey(e); return; }
  if (e.code === 'Escape') { e.preventDefault(); toggle(G.ui === 'map' ? 'map' : 'keys'); return; }
  if (G.ui === 'map' && /^(Equal|Minus|NumpadAdd|NumpadSubtract)$/.test(e.code)) { e.preventDefault(); mapZoom(/Minus|Subtract/.test(e.code) ? 1 : -1); return; }
  if (G.ui === 'keys') {
    e.preventDefault();
    if (e.code === 'ArrowUp') G.keySel = (G.keySel + ACTIONS.length - 1) % ACTIONS.length;
    else if (e.code === 'ArrowDown') G.keySel = (G.keySel + 1) % ACTIONS.length;
    else if (e.code === 'Enter') rebinding = ACTIONS[G.keySel][0];
    else if (e.code === 'KeyR') { KEYS = { ...DEF }; store('lw.keys', JSON.stringify(KEYS)); }
    return;
  }
  if (e.code === 'Enter' && G.tut) { tutEnd(true); return; }
  const a = actionOf(e.code);
  if (!a) return;
  e.preventDefault();
  if (e.repeat) return;
  press(a);
});
function press(a) {
  held.add(a);
  if (MOVEV[a]) steer();
  else if (a === 'catch') holdStart();
  else if (a === 'hush') { L.hush(true); hud(); }
  else if (a === 'flare') { if (st.carried.length < 3) toast('A flare burns 3 carried spirits', '#8e93b3'); else L.flare(); }
  else if (a === 'pass') { if (!st.carried.length) toast('Nothing to pass', '#8e93b3'); else if (L.pass() === false) toast('No teammate within reach', '#8e93b3'); }
  else if (a === 'ping') { const now = performance.now(); clearTimeout(pingT); if (now - lastPing < 350) { lastPing = -1e9; L.ping(1); } else { lastPing = now; pingT = setTimeout(() => G.id != null && L.ping(0), 360); } } // wait for the second tap: the server takes one ping every 2 s
  else if (a === 'map') toggle('map');
}
addEventListener('keyup', e => { const a = actionOf(e.code); if (a) release(a); });
function release(a) {
  if (!held.delete(a)) return;
  if (MOVEV[a]) steer();
  else if (a === 'catch') holdRelease();
  else if (a === 'hush') { L.hush(false); hud(); }
}
// touch: drag anywhere on the left to walk (8 ways, like the keys), buttons on the right
const PADS = [['catch', 30, 32, 22], ['hush', 72, 24, 15], ['flare', 66, 60, 15], ['pass', 28, 74, 13], ['ping', 104, 22, 13]]; // name, x and y from the bottom right corner, radius
const pads = () => G.basic ? PADS.slice(0, 2) : PADS; // the rest after your first bank
const padB = () => TOUCH && narrow ? 96 : 0; // room the pads take from the bottom of a narrow screen
const fingers = new Map(); // pointer id -> { a } a button, or { x0, y0, x, y } the walking thumb
const inBox = (b, x, y) => b && x >= b[0] && y >= b[1] && x < b[0] + b[2] && y < b[1] + b[3];
function thumb(f) {
  const dx = f.x - f.x0, dy = f.y - f.y0, on = Math.hypot(dx, dy) > 6, a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4));
  const want = !on ? [] : { 0: ['right'], 1: ['right', 'down'], 2: ['down'], 3: ['left', 'down'], 4: ['left'], '-4': ['left'], '-3': ['left', 'up'], '-2': ['up'], '-1': ['right', 'up'] }[a];
  for (const d of Object.keys(MOVEV)) want.includes(d) ? held.add(d) : held.delete(d);
  steer();
}
function touchDown(e) {
  if (e.pointerType === 'mouse') return;
  e.preventDefault(); sfx.unlock();
  const x = e.clientX * dpr / scale, y = e.clientY * dpr / scale;
  if (G.ui === 'start') { if (inBox(G.nameBox, x, y)) { const n = prompt('Your name', G.typed); if (n != null) G.typed = n.replace(/[^A-Za-z0-9 _.-]/g, '').slice(0, 16); } else if (inBox(G.goBox, x, y)) joinNow(); return; }
  if (G.ui === 'map') { if (inBox(G.mapBox, x, y)) G.mapZ = ((G.mapZ || 0) + 1) % MAPZ.length; else toggle('map'); return; }
  if (G.ui) { if (G.ui === 'keys') G.ui = null; return; }
  if (G.tut && inBox(G.tutBox, x, y)) { tutEnd(true); return; }
  if (x > gw - 74 && y < 80) { toggle('map'); return; } // the minimap opens the map
  const pad = pads().map(p => [p, Math.hypot(gw - p[1] - x, gh - p[2] - y) - p[3]]).sort((p, q) => p[1] - q[1])[0];
  if (pad[1] < 6) { fingers.set(e.pointerId, { a: pad[0][0] }); press(pad[0][0]); return; }
  if (x < gw * 0.6) fingers.set(e.pointerId, { x0: x, y0: y, x, y });
}
function touchUp(e) { const f = fingers.get(e.pointerId); if (!f) return; fingers.delete(e.pointerId); if (f.a) release(f.a); else { f.x = f.x0; f.y = f.y0; thumb(f); } }
view.style.touchAction = 'none';
view.addEventListener('pointerdown', touchDown);
view.addEventListener('pointermove', e => { const f = fingers.get(e.pointerId); if (f && !f.a) { f.x = e.clientX * dpr / scale; f.y = e.clientY * dpr / scale; thumb(f); } });
view.addEventListener('pointerup', touchUp); view.addEventListener('pointercancel', touchUp);
function drawPads(now) {
  for (const [a, rx, ry, r] of pads()) {
    const x = gw - rx, y = gh - ry, on = held.has(a), off = a === 'flare' && st.carried.length < 3 || a === 'pass' && !st.carried.length;
    bx.globalAlpha = off ? 0.35 : 0.8; bx.fillStyle = on ? '#253868' : UI.FILL; bx.beginPath(); bx.arc(x, y, r, 0, 7); bx.fill();
    pxCircle(x, y, r, on ? '#fae284' : a === 'catch' ? '#f5b83b' : '#8e93b3'); UI.text(bx, a, x, y - 2, a === 'catch' ? '#fae284' : '#dfe6ff', { align: 0.5 }); bx.globalAlpha = 1;
  }
  const f = [...fingers.values()].find(q => !q.a), x = f ? f.x0 : 34, y = f ? f.y0 : gh - 36;
  bx.globalAlpha = f ? 0.8 : 0.4; pxCircle(x, y, 22, '#8e93b3', 2);
  if (f) { const d = Math.hypot(f.x - x, f.y - y) || 1, m = Math.min(1, 16 / d); pxCircle(x + (f.x - x) * m, y + (f.y - y) * m, 7, '#fae284'); } else UI.text(bx, 'walk', x, y - 2, '#dfe6ff', { align: 0.5 });
  bx.globalAlpha = 1;
}
addEventListener('blur', () => { for (const a of [...held]) { held.delete(a); if (a === 'hush') L.hush(false); } G.hold = null; steer(); });
function steer() {
  let dx = 0, dy = 0;
  for (const a of held) if (MOVEV[a]) { dx += MOVEV[a][0]; dy += MOVEV[a][1]; }
  if (dx === G.dir[0] && dy === G.dir[1]) return;
  G.dir = [dx, dy];
  if (net && G.id != null) net.move(++G.moveSeq, dx, dy);
}
function toggle(which) {
  G.ui = G.ui === which ? null : which;
  if (G.ui === 'map') L.requestBoard();
}

// ------------------------------------------------------------------ wisps (client only, seeded) and the catch
const WCH = 200;
function wispsNear(x, y, t, r) {
  const out = [];
  for (let c = Math.floor((x - r) / WCH); c <= Math.floor((x + r) / WCH); c++) for (let d = Math.floor((y - r) / WCH); d <= Math.floor((y + r) / WCH); d++) {
    if (c < 0 || d < 0 || c >= 50 || d >= 50) continue;
    for (let k = 0; k < 2; k++) {
      const id = (c * 50 + d) * 4 + k, ph = R.u01(c, d, 50 + k) * 6.283, sp = 0.15 + R.u01(c, d, 60 + k) * 0.2;
      out.push({ id, x: c * WCH + 20 + R.u01(c, d, 70 + k) * 160 + 18 * Math.sin(t * sp + ph), y: d * WCH + 20 + R.u01(c, d, 80 + k) * 160 + 14 * Math.cos(t * sp * 1.3 + ph) });
    }
  }
  if (G.hot) for (let k = 0; k < 10; k++) { const a = t * 0.2 + k * 0.628, rr = 60 + (k % 3) * 45; out.push({ id: 20000 + k, x: G.hot.x + Math.cos(a) * rr, y: G.hot.y + Math.sin(a) * rr * 0.9 }); }
  if (G.tut && G.tut.wisp) out.push({ ...G.tut.wisp });
  for (const w of out) { const f = G.flee.get(w.id); if (f) { w.x += f.x; w.y += f.y; } }
  return out.filter(w => !G.caught.has(w.id));
}
function wispPeriod(w) { return w.practice ? R.PRACTICE_BEAT : R.BEAT; }
// q in [0,1): time since the wisp's last beat, as a fraction of its period (the beat is at q = 0)
function beatQ(w, tf) { const p = wispPeriod(w); return ((((tf + w.id) % p) + p) % p) / p; }

function pickTarget(wisps) {
  const m = G.me; let best = null, bd = LOCK;
  for (const w of wisps) {
    if (G.tut && G.tut.only && !w.tut) continue;
    const d = Math.hypot(w.x - m.dx, w.y - m.dy);
    if (d < bd) { bd = d; best = w; }
  }
  return best;
}
let target = null;
function holdStart() { G.hold = { t0: performance.now() }; if (target) sfx.charge(); }
function holdRelease() {
  const h = G.hold, now = performance.now(); G.hold = null;
  if (!h || !target) return;
  const w = target, near = Math.hypot(w.x - G.me.dx, w.y - G.me.dy) < (w.great ? R.CHORUS_R : REACH * (w.practice ? 1.8 : 1));
  if (now - h.t0 < CHARGE_MS || !near) { fizzle(w, now - h.t0 < CHARGE_MS ? 'Hold longer' : 'Get closer'); return; }
  if (now - G.lastUse < 1000) { fizzle(w, 'Too fast'); return; }
  const releaseQ = Math.round(tickF() * 4), offset = ((w.id % 20) + 20) % 20, period = wispPeriod(w);
  const local = R.judge(releaseQ, w.practice ? w.id % 40 : offset, period);
  G.lastUse = now;
  const seq = G.useSeq++;
  L.aim(releaseQ, w.great ? R.CHORUS_WISP : w.practice ? w.id % 40 : offset, !!w.practice);
  net.use(seq);
  G.pending.set(seq, { x: w.x, y: w.y, local });
  if (local) {
    if (w.great) G.beams.push({ t0: now, local }); else G.caught.set(w.id, now + 25000);
    burst(w.x, w.y, local === 2 ? '#ffffff' : '#9fe8c8', local === 2 ? 26 : 12);
    ring(w.x, w.y, local === 2 ? '#ffffff' : '#9fe8c8', local === 2 ? 30 : 18, 320);
    if (local === 2) { ring(w.x, w.y, '#fae284', 22, 420, 90); G.flareUntil = now + 300; shake(3, 220); G.stopUntil = now + 110; sfx.perfect(st.streak + 1); G.texts.push({ x: w.x, y: w.y, s: 'Perfect', c: '#fae284', t0: now }); }
    else { sfx.good(); G.texts.push({ x: w.x, y: w.y, s: 'Good', c: '#9fe8c8', t0: now }); }
  } else {
    fizzle(w, 'Missed the beat', true); ring(w.x, w.y, '#575a79', 14, 260); shake(1.5, 140); sfx.whiff();
    const f = G.flee.get(w.id) || { x: 0, y: 0 }, a = Math.atan2(w.y - G.me.dy, w.x - G.me.dx); f.x += Math.cos(a) * 40; f.y += Math.sin(a) * 40; G.flee.set(w.id, f);
  }
  if (G.tut) tutEvent('release', local);
}
function fizzle(w, why, sent) {
  sfx.fizzle(); const fz = w.great ? { x: G.me.dx, y: G.me.dy } : w; G.texts.push({ x: fz.x, y: fz.y, s: why, c: '#8e93b3', t0: performance.now() });
  for (let i = 0; i < 8; i++) G.parts.push({ x: w.x, y: w.y, vx: (Math.random() - 0.5) * 20, vy: (Math.random() - 0.5) * 20, t0: performance.now(), life: 700, c: '#575a79', z: 10 + Math.random() * 6, up: 1 });
  if (!sent && G.tut) tutEvent('fizzle');
}
function burst(x, y, c, n) { for (let i = 0; i < n; i++) { const a = i / n * 6.283 + Math.random() * 0.3, sp = 45 + Math.random() * 70; G.parts.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, t0: performance.now(), life: 380 + Math.random() * 300, c, z: 10, star: i % 4 === 0 }); } }
// a pixel shockwave on the ground: grows to r, thins, fades
function ring(x, y, c, r, life, delay = 0) { G.rings.push({ x, y, c, r, life, t0: performance.now() + delay }); }
function drawRings(now) {
  G.rings = G.rings.filter(q => now - q.t0 < q.life);
  for (const q of G.rings) { const a = (now - q.t0) / q.life; if (a < 0) continue; const [x, y] = scr(q.x, q.y); bx.globalAlpha = 1 - a; pxCircle(x, y - 10, 3 + (q.r - 3) * (1 - (1 - a) ** 3), q.c, a > 0.5 ? 2 : 0); }
  bx.globalAlpha = 1;
}

// ------------------------------------------------------------------ tutorial: walk, catch, bank (about 20 s)
function tutStart() {
  const m = G.me;
  G.tut = { step: 0, t0: performance.now(), from: [m.x, m.y], misses: 0, only: false };
  tutStep(1);
}
function tutStep(n) {
  const t = G.tut, m = G.me; t.step = n; t.stepAt = performance.now();
  const lines = {
    1: [TOUCH ? 'Drag on the left to walk' : `[${keyName(KEYS.up)}${keyName(KEYS.left)}${keyName(KEYS.down)}${keyName(KEYS.right)}] to walk`, 'A wisp drifts close.'],
    2: [`Hold [${keyName(KEYS.catch)}], release on the glow`, 'The ring closes on the beat.'],
    3: ['Bank it at the fire', 'Spirits only score once banked.'],
  };
  t.h = lines[n][0]; t.p = lines[n][1];
  if (n === 1) t.wisp = { id: 1000003, x: m.x + 70, y: m.y - 10, tut: 1, practice: true };
  if (n === 2) { t.only = true; t.wisp.practice = true; }
  if (n === 3) { t.only = false; t.wisp = null; }
}
function tutEvent(e, v) {
  const t = G.tut; if (!t) return;
  if (t.step === 2 && e === 'release') { if (v === 2) banner('PERFECT', '#fae284'); if (v) setTimeout(() => G.tut && tutStep(3), 900); else if (++t.misses >= 2) t.p = 'Release when the shrinking ring touches the wisp and it flashes.'; }
  if (t.step === 3 && e === 'bank') tutEnd(false);
}
function tutUpdate(now) {
  const t = G.tut, m = G.me;
  if (t.step === 1) {
    if (t.wisp) { const a = Math.atan2(m.dy - t.wisp.y, m.dx - t.wisp.x), d = Math.hypot(m.dx - t.wisp.x, m.dy - t.wisp.y); if (d > 26) { t.wisp.x += Math.cos(a) * 0.5; t.wisp.y += Math.sin(a) * 0.5; } }
    if (Math.hypot(m.x - t.from[0], m.y - t.from[1]) > 25 || now - t.stepAt > 7000) tutStep(2);
  }
  // reaching the fire with empty hands also counts, so a spirit lost on the way cannot lock the tutorial
  if (t.step === 3 && !st.carried.length) { const b = R.nearestBrazier(m.x, m.y); if (b && b[2] < R.BANK_R) tutEnd(false); }
}
function tutEnd(skipped) {
  G.tut = null; store('lw.tut', '1'); G.hintsUntil = performance.now() + 15000;
  if (!skipped) { G.basic = false; setTimeout(() => G.id != null && !G.met && banner('Follow the light', '#bcd4ff'), 2700); }
}

// ------------------------------------------------------------------ render setup
// click a row on the keys screen to rebind it
view.addEventListener('mousedown', e => {
  if (G.ui !== 'keys' || !G.keyRows) return;
  const x = e.offsetX * dpr / scale, y = e.offsetY * dpr / scale;
  const i = G.keyRows.findIndex(r => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + 9);
  if (i >= 0) { G.keySel = i; rebinding = ACTIONS[i][0]; }
});
let buf, bx, gw, gh, scale, dpr, lvl, narrow = false;
function resize() {
  dpr = devicePixelRatio || 1;
  view.width = Math.round(innerWidth * dpr); view.height = Math.round(innerHeight * dpr);
  // frame the camera to the lantern: 400 to 480 game pixels across, room for the 150-unit circle and the HUD corners
  narrow = view.width / view.height < 0.8; // a phone held upright: fewer, bigger pixels and a stacked HUD
  scale = Math.max(1, Math.floor(view.width / (narrow ? 250 : 400)));
  gw = Math.ceil(view.width / scale); gh = Math.ceil(view.height / scale);
  buf = cnv(gw, gh); bx = buf.getContext('2d', { willReadFrequently: true });
  lvl = new Float32Array(gw * gh);
}
resize();
addEventListener('resize', resize);
let camX = 0, camY = 0;
const scr = (x, y) => [Math.round((x - y) / R.CELL * 16 - camX), Math.round((x + y) / R.CELL * 8 - camY)];
const wdist = (x, y) => Math.hypot(x - G.me.dx, y - G.me.dy);

function tileImg(i, j, frame) {
  const k = kindAt(i, j), g = Math.floor(R.u01(i, j, 30) * 3);
  if (k === R.K.GRASS) {
    const n = (Math.sin(i * 0.45 + 1.3) + Math.sin(j * 0.38 + i * 0.2) + Math.sin((i - j) * 0.21 + 4)) / 6 + 0.5 + (R.u01(i, j, 31) - 0.5) * 0.08;
    return GRASSV[g][n > 0.74 ? 4 : n > 0.66 ? 3 : n < 0.28 ? 0 : n < 0.36 ? 1 : 2];
  }
  if (k === R.K.MIST) return MISTV[g];
  if (k === R.K.MEADOW) return MEADOWV[g];
  if (k === R.K.BRIDGE) return IMG['tile/planks'];
  let mask = 0;
  if (k === R.K.WATER) { for (let s = 0; s < 4; s++) { const n = kindAt(i + SIDES[s][0], j + SIDES[s][1]); if (n !== R.K.WATER && n !== R.K.BRIDGE) mask |= 1 << s; } return WATERV[frame][mask]; }
  for (let s = 0; s < 4; s++) if (SOFT(kindAt(i + SIDES[s][0], j + SIDES[s][1]))) mask |= 1 << s;
  return LIP[k][mask];
}
function interp(o, rt) {
  const s = o.s;
  if (!s.length) return [o.x, o.y];
  if (rt >= s[s.length - 1].t) return [s[s.length - 1].x, s[s.length - 1].y];
  if (rt <= s[0].t) return [s[0].x, s[0].y];
  for (let i = s.length - 1; i > 0; i--) if (s[i - 1].t <= rt) { const a = s[i - 1], b = s[i], f = (rt - a.t) / (b.t - a.t); return [a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f]; }
  return [s[0].x, s[0].y];
}
function face(e, ddx, ddy, dt) {
  const sx = ddx - ddy, sy = ddx + ddy;
  e.moving = Math.abs(ddx) + Math.abs(ddy) > 0.01;
  if (e.moving) { if (sy < -0.01) e.face = 'hero/walk-up'; else if (sy > 0.01) e.face = 'hero/walk-down'; if (Math.abs(sx) > 0.01) e.flip = sx < 0; e.anim += dt * 8; }
  else e.anim = 0;
}
const px = (x, y, c, w = 1, h = 1) => { bx.fillStyle = c; bx.fillRect(Math.round(x), Math.round(y), w, h); };
function pxCircle(cx, cy, r, c, gap = 0, sq = 1) {
  bx.fillStyle = c;
  const n = Math.max(12, Math.ceil(r * 7)); let lx, ly;
  for (let i = 0; i < n; i++) {
    if (gap && Math.floor(i / gap) % 2) continue;
    const a = i / n * Math.PI * 2, x = Math.round(cx + Math.cos(a) * r), y = Math.round(cy + Math.sin(a) * r * sq);
    if (x === lx && y === ly) continue; bx.fillRect(x, y, 1, 1); lx = x; ly = y;
  }
}

// ------------------------------------------------------------------ the frame
let last = performance.now(), stepT = 0, ambT = 0;
function frameLoop(now) {
  requestAnimationFrame(frameLoop);
  if (now < G.stopUntil) return; // hitstop: hold the frame
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  if (G.id == null) attract(now);
  if (G.ui === 'map' && now - (G.boardAt || 0) > 3000) { G.boardAt = now; L.requestBoard(); } // the board stays live while you look
  const tf = tickF(), m = G.me, t = now / 1000;
  if (G.id != null) L.tick();
  actTick(now);
  if (st.carried.length) G.lastCarried = st.carried.slice();
  if (G.tut) tutUpdate(now);
  if (!G.met && G.id != null && G.hot && Math.hypot(G.hot.x - m.x, G.hot.y - m.y) < MET_R) { G.met = true; store('lw.met', '1'); toast('Catch and bank to fill its bar', '#bcd4ff'); }

  // self: extrapolate one tick, ease toward it
  const f = Math.min(1, (now - G.tickAt) / 50), tx = m.x + (m.x - m.px) * f, ty = m.y + (m.y - m.py) * f;
  const k = Math.min(1, dt * 18), odx = m.dx, ody = m.dy;
  m.dx += (tx - m.dx) * k; m.dy += (ty - m.dy) * k;
  if (Math.hypot(tx - m.dx, ty - m.dy) > 40) { m.dx = tx; m.dy = ty; }
  face(m, m.dx - odx, m.dy - ody, dt);
  if (m.moving) m.ang = Math.atan2((m.dx - odx) + (m.dy - ody), (m.dx - odx) - (m.dy - ody));
  explore(now);
  { const P = G.path, q = P[0]; if (!q || Math.hypot(q.x - m.dx, q.y - m.dy) > 4) { P.unshift({ x: m.dx, y: m.dy }); if (P.length > 40) P.pop(); } }
  if (m.moving && now - stepT > 260) { stepT = now; sfx.step(); G.parts.push({ x: m.dx + (Math.random() - 0.5) * 6, y: m.dy + (Math.random() - 0.5) * 6, vx: 0, vy: 0, t0: now, life: 450, c: '#6e4a46', z: 0, up: 1 }); }
  // others: 4.5 ticks behind so far players glide
  for (const o of G.others.values()) {
    const [x, y] = interp(o, tf - 4.5), [x2, y2] = interp(o, tf - 5.5);
    face(o, x - x2, y - y2, dt); o.x = x; o.y = y;
    if (o.s.length && o.s[o.s.length - 1].t < G.tick - 100) G.others.delete(o.id);
  }
  // lantern radius: hush shrinks it; it flickers
  G.hushK += ((st.hushed ? 1 : 0) - G.hushK) * Math.min(1, dt * 6);
  let Rl = LANTERN + (HUSHED - LANTERN) * G.hushK + Math.sin(t * 13) * 1.2 + Math.sin(t * 7.3) * 1.1;
  if (now < G.gutter) Rl *= 0.3 + 0.45 * R.u01(Math.floor(now / 70), 9, 9); // the lantern gutters after a Hollow
  // dread: how close the nearest Hollow that can take you is (you carry, you are not hushed, not at a fire)
  {
    const reach = R.hollowReach(st.carried.length, st.hushed), b = R.nearestBrazier(m.x, m.y);
    let dn = 1e9;
    const safe = (b && b[2] < 60) || [...st.beacons.values()].some(v => Math.hypot(v.x - m.x, v.y - m.y) < 60);
    if (reach && !safe && graceLeft() <= 0) { const tk = Math.floor(tf); for (let k = 0; k < R.HOLLOWS; k++) { if ((st.stun.get(k) || 0) > tk || (st.sated.get(k) || 0) > tk) continue; const p = L.hollowAt(k, tf); if (p) dn = Math.min(dn, wdist(p[0], p[1])); } }
    const want = reach && dn < 1e9 ? clamp((DREAD_R - dn) / (DREAD_R - reach), 0, 1) ** 1.3 : 0;
    G.dread += (want - G.dread) * Math.min(1, dt * (want > G.dread ? 5 : 2));
    G.reach = reach;
  }
  if (G.dread > 0.35) Rl *= 1 - G.dread * 0.18 * R.u01(Math.floor(now / 55), 7, 7); // the flame shivers
  if (now < G.flareUntil) Rl += 22 * (G.flareUntil - now) / 300; // a perfect catch flares your lantern
  G.R = Rl;
  lostTick(now, dt, tf);

  // wisps flee your light (not while you hush)
  const wisps = wispsNear(m.dx, m.dy, tf / 20, Rl + 60);
  for (const w of wisps) {
    const d = Math.hypot(w.x - m.dx, w.y - m.dy), fl = G.flee.get(w.id) || { x: 0, y: 0 };
    if (w.practice) continue;
    if (!st.hushed && d < 85) { const a = Math.atan2(w.y - m.dy, w.x - m.dx), sp = (85 - d) / 85 * 75 * dt; fl.x += Math.cos(a) * sp; fl.y += Math.sin(a) * sp; }
    else if (d > 160) { fl.x *= 1 - dt * 0.2; fl.y *= 1 - dt * 0.2; }
    if (!st.hushed && d < 85 && !G.tut && !G.hushTold && !G.fleeTold && G.id != null && (G.fledT = (G.fledT || 0) + dt) > 4) { G.fleeTold = true; toast(`Wisps flee your light. Hold [${keyName(KEYS.hush)}] to creep`, '#fae284'); }
    G.flee.set(w.id, fl);
  }
  for (const [id, until] of G.caught) if (until < now) G.caught.delete(id);
  target = G.target = pickTarget(wisps); G.wisps = wisps;
  // the chorus: the Great Spirit is the target when you stand near it before dawn
  if (G.act === 2 && G.hot && st.shareState === 0 && Math.hypot(G.hot.x - m.dx, G.hot.y - m.dy) < R.CHORUS_R) target = G.target = G.chorus || (G.chorus = { id: 0, great: true, x: 0, y: 0 });
  if (G.chorus) { G.chorus.x = G.hot ? G.hot.x : 0; G.chorus.y = G.hot ? G.hot.y : 0; }

  // camera (with shake)
  const sh = now < G.shake.until ? G.shake.amp * ((G.shake.until - now) / 400) : 0;
  camX = Math.round((m.dx - m.dy) / R.CELL * 16 - gw / 2 + (Math.random() - 0.5) * sh);
  camY = Math.round((m.dx + m.dy) / R.CELL * 8 - gh / 2 + 8 + (Math.random() - 0.5) * sh);
  bx.imageSmoothingEnabled = false;
  bx.fillStyle = INK; bx.fillRect(0, 0, gw, gh);

  // ground
  const toT = (X, Y) => [((X + camX) / 16 + (Y + camY) / 8) / 2, ((Y + camY) / 8 - (X + camX) / 16) / 2];
  const cs = [toT(0, 0), toT(gw, 0), toT(0, gh + 100), toT(gw, gh + 100)];
  const i0 = Math.floor(Math.min(...cs.map(c => c[0]))) - 1, i1 = Math.ceil(Math.max(...cs.map(c => c[0]))) + 1;
  const j0 = Math.floor(Math.min(...cs.map(c => c[1]))) - 1, j1 = Math.ceil(Math.max(...cs.map(c => c[1]))) + 1;
  const draw = [], lights = [], frame = Math.floor(t * 2.5) % 3, marks = [], trees = [];
  for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
    const sx = (i - j) * 16 - camX, sy = (i + j + 1) * 8 - camY;
    if (sx < -70 || sx > gw + 70 || sy < -16 || sy > gh + 100) continue;
    if (sy < gh + 8) {
      bx.drawImage(tileImg(i, j, frame), sx - 16, sy - 8);
      // mirror lakes hold the stars
      if (kindAt(i, j) === R.K.WATER && R.u01(i, j, 41) < 0.4 && Math.sin(t * 2 + i * 7 + j) > -0.3) px(sx - 8 + Math.floor(R.u01(i, j, 42) * 16), sy - 3 + Math.floor(R.u01(i, j, 43) * 6), '#dfe8ff');
    }
    const pc = propAt(i, j);
    if (!pc) continue;
    const P = PROP[pc], wx = (i + 0.5) * R.CELL, wy = (j + 0.5) * R.CELL;
    const ox = P.tree ? Math.round((R.u01(i, j, 32) - 0.5) * 8) : 0, oy = P.tree ? Math.round((R.u01(i, j, 33) - 0.5) * 4) : 0;
    const it = { y: sy + oy + (P.base ? 8 : 0), x: sx + ox, P, wx, wy, h: R.u01(i, j, 34) };
    if (P.vars) it.k = P.vars[Math.floor(it.h * P.vars.length)];
    draw.push(it);
    if (P.light === 'fire') lights.push([sx, sy - 8, 20, 60]);
    if (P.light === 'lamp') lights.push([sx + 4, sy - 26, 6, 32]);
    if (P.light === 'stall') lights.push([sx, sy - 14, 5, 26]);
    if (P.light === 'window') lights.push([sx - 6, sy - 10, 4, 22]);
    if (P.light === 'house') lights.push([sx, sy - 14, 6, 34]);
    if (P.mark) marks.push(it);
    if (P.tree) trees.push(it);
  }
  // beacons, the Great Spirit, loot, players
  for (const b of st.beacons.values()) { const [x, y] = scr(b.x, b.y); if (x > -60 && x < gw + 60 && y > -20 && y < gh + 60) { draw.push({ y, x, k: 'prop/beacon', s: 2 }); lights.push([x, y - 20, 30, 80]); } }
  const hot = G.hot && scr(G.hot.x, G.hot.y);
  if (hot) { const calm = st.shareState !== 0; lights.push([hot[0], hot[1] - GS_Y, calm ? 15 : 40, calm ? 50 : 110]); }
  for (const v of st.loot.values()) { const [x, y] = scr(v.x, v.y); lights.push([x, y - 4, 5, 25]); }
  const myTeam = st.team >= 0 ? st.team : (G.flags & 3) - 1;
  let ppl = [...G.others.values()].filter(o => !st.rescued.has(o.id) && !st.taken.has(o.id))
    .map(o => { const lost = L.isLost(o.id, o.flags), lp = lost && G.leadPos.get(o.id); return { e: lp ? lp.e : o, t: L.teamOf(o.id, o.flags), fi: flagInfo(o.flags), lost, wx: lp ? lp.x : o.x, wy: lp ? lp.y : o.y }; });
  // led Lost ones stay with you even when their player has left your network view
  for (const id of st.lead) { const lp = G.leadPos.get(id); if (lp && !G.others.has(id)) ppl.push({ e: lp.e, t: -1, fi: flagInfo(0), lost: true, wx: lp.x, wy: lp.y }); }
  const lostFar = [];
  ppl.push({ e: m, t: myTeam, me: true, fi: { hushed: st.hushed, carried: st.carried.length, tier: Math.min(3, Math.floor(st.streak / 3)) } });
  for (const p of ppl) {
    const [x, y] = p.me ? scr(m.dx, m.dy) : scr(p.wx, p.wy), d = p.me ? 0 : wdist(p.wx, p.wy);
    if (x < -30 || x > gw + 30 || y < -10 || y > gh + 40) continue;
    if (d > Rl) { if (p.lost && lostFar.length < 40) lostFar.push([x + (p.e.flip ? -7 : 7) + Math.round(Math.sin(t * 1.1 + p.e.id) * 1.5), y - 9 + Math.round(Math.sin(t * 2.3 + p.e.id))]); continue; }
    p.sx = x; p.sy = y; p.alpha = clamp((Rl - d) / 30, 0, 1);
    draw.push({ y, x, hero: p });
  }
  // lanterns: yours lights the view; teammates close together merge into a bigger light
  const lit = ppl.filter(p => p.sx !== undefined).slice(0, 60);
  for (const p of lit) {
    if (p.me) { lights.push([p.sx + (m.flip ? -7 : 7), p.sy - 9, Rl * 0.6, Rl]); continue; }
    if (p.lost) { lights.push([p.sx + (p.e.flip ? -7 : 7), p.sy - 9, 3, 16 * p.alpha]); continue; }
    const sing = G.act === 2 && G.hot && Math.hypot(p.wx - G.hot.x, p.wy - G.hot.y) < R.CHORUS_R && (((tf % R.BEAT) + R.BEAT) % R.BEAT) < 3 ? 1.6 : 1;
    let n = 0; for (const q of lit) if (q !== p && q.t === p.t && Math.abs(q.sx - p.sx) < 36 && Math.abs(q.sy - p.sy) < 18) n++;
    lights.push([p.sx + (p.e.flip ? -7 : 7), p.sy - 9, (p.fi.hushed ? 4 : 10 + 2 * p.fi.carried + 4 * Math.min(4, n)) * sing, (p.fi.hushed ? 20 : 45 + 3 * p.fi.carried + 8 * Math.min(4, n)) * p.alpha * sing]);
  }
  for (const id of st.lead) { const p = ppl.find(q => q.lost && G.leadPos.get(id) && q.e === G.leadPos.get(id).e); if (p && p.sx !== undefined) lights.push([p.sx, p.sy - 10, 8, 30]); }
  // far off, a Lost one is only its lantern bobbing in the dark
  for (const [x, y] of lostFar) { lights.push([x, y, 2, 11]); px(x, y, '#f5b83b'); }
  // lantern garlands between a plaza's posts: a sagging rope, a paper lantern every 12 px (overhead, so drawn last below)
  const garlands = [];
  for (const f of MAP.festivals) {
    const [fx, fy] = scr((f.x0 + f.S / 2) * R.CELL, (f.y0 + f.S / 2) * R.CELL); if (!f.posts.length || fx < -400 || fx > gw + 400 || fy < -300 || fy > gh + 300) continue;
    const pts = f.posts.map(([i, j]) => { const [x, y] = scr((i + 0.5) * R.CELL, (j + 0.5) * R.CELL); return [x + 5, y - 33]; }).sort((a, b) => Math.atan2(a[1] - fy, a[0] - fx) - Math.atan2(b[1] - fy, b[0] - fx));
    const pairs = pts.map((a, k) => [a, pts[(k + 1) % pts.length]]);
    if (f.extra) for (let k = 0; k < pts.length >> 1; k += 2) pairs.push([pts[k], pts[k + (pts.length >> 1)]]); // some squares string lanterns right across
    for (const [a, b] of pairs) { garlands.push([a, b]); const n = Math.floor(Math.hypot(b[0] - a[0], b[1] - a[1]) / 12); for (let q = 1; q < n; q++) { const u = q / n; lights.push([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u + Math.sin(u * Math.PI) * 8 + 3, 2, 12]); } }
  }
  draw.sort((a, b) => a.y - b.y || a.x - b.x);
  const watch = draw.filter(d => d.hero && (d.hero.me || d.hero.lost)).map(d => [d.x - 8, d.y - 26, d.x + 8, d.y]);
  for (const d of draw) {
    if (d.hero) { drawHero(d.hero, t); continue; }
    const k = d.k || d.P.k, sc = d.s || (d.P && d.P.s) || 1;
    if (d.alpha !== undefined) bx.globalAlpha = d.alpha;
    { // the iso rule: a tall thing drawn after (in front of) someone you care about goes see-through over them
      const mf = k && M[k], w = mf ? mf.w * sc : d.P.a.img.width, h = mf ? mf.h * sc : d.P.a.img.height;
      const x0 = mf ? d.x - mf.anchorX * sc : d.x - d.P.a.ax, y0 = mf ? d.y - mf.anchorY * sc - (d.lift || 0) : d.y - d.P.a.ay;
      if (h > 20 && watch.some(r => r[3] < d.y && r[2] > x0 && r[0] < x0 + w && r[3] > y0 && r[1] < y0 + h)) bx.globalAlpha = 0.45;
    }
    // ponytail: 2x upscale of 1x art mixes pixel sizes; swap for native 2x sprites when art/ has them
    if (k) { const mf = M[k]; bx.drawImage(IMG[k], d.x - mf.anchorX * sc, d.y - mf.anchorY * sc - (d.lift || 0), mf.w * sc, mf.h * sc); }
    else bx.drawImage(d.P.a.img, d.x - d.P.a.ax, d.y - d.P.a.ay);
    bx.globalAlpha = 1;
  }
  // you stay visible behind buildings and trees: a faint copy drawn over everything (where nothing covers
  // you it lands on identical pixels, so it only shows where something is in front)
  { const me = draw.find(d => d.hero && d.hero.me); if (me) drawHero({ ...me.hero, alpha: 0.4 }, t); }
  for (const [a, b] of garlands) {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.ceil(len), nl = Math.floor(len / 12);
    for (let q = 0; q <= n; q++) { const u = q / n; px(Math.round(a[0] + (b[0] - a[0]) * u), Math.round(a[1] + (b[1] - a[1]) * u + Math.sin(u * Math.PI) * 8), '#3a2a2a'); }
    for (let q = 1; q < nl; q++) { const u = q / nl, x = Math.round(a[0] + (b[0] - a[0]) * u), y = Math.round(a[1] + (b[1] - a[1]) * u + Math.sin(u * Math.PI) * 8); px(x - 1, y + 1, '#c0601e', 3, 4); px(x - 1, y + 1, '#f5b83b', 3, 3); px(x, y + 2, '#fae284'); }
  }
  for (const w of wisps) { const [x, y] = scr(w.x, w.y); w.sx = x; w.sy = y - 10 + Math.round(Math.sin(t * 2.5 + w.id) * 2); if (wdist(w.x, w.y) < Rl) lights.push([x, w.sy, 3, 14]); }

  for (const [x, y] of trailPts(t)) lights.push([x, y + 6, 3, 18]);
  drawMist(t, 0.12);
  darkness(lights);

  // ---- above the darkness
  // landmarks stand above the fog: the giant dead tree and the bell tower
  for (const it of marks) if (wdist(it.wx, it.wy) > Rl - 10) { const mf = M[it.P.k]; bx.globalAlpha = 0.6; bx.drawImage(IMG[it.P.k], it.x - mf.anchorX, it.y - mf.anchorY); bx.globalAlpha = 1; }
  for (const b of st.beacons.values()) if (scr(b.x, b.y)[1] < gh + 60) pillar(b.x, b.y, TCOL[b.team], t); // one far below must not cut the whole screen
  if (G.hot && st.shareState === 0) pillar(G.hot.x, G.hot.y, '#bcd4ff', t, 3, GS_S * M['spirit/great'].anchorY + 8);
  if (hot) { // the Great Spirit: whole pixels, drawn above the dark so its true colours never wash out; it fades when you stand under it
    const mf = M['spirit/great'], sx = Math.round(hot[0] - mf.anchorX * GS_S), sy = Math.round(hot[1] - mf.anchorY * GS_S - 4 - Math.round(Math.sin(t * 1.6) * 2));
    const [mx, my] = scr(m.dx, m.dy), under = mx > sx - 6 && mx < sx + mf.w * GS_S + 6 && my > sy && my < sy + mf.h * GS_S + 20;
    bx.globalAlpha = st.shareState !== 0 ? 0.35 : under ? 0.5 : 1; bx.drawImage(IMG['spirit/great'], sx, sy, mf.w * GS_S, mf.h * GS_S); bx.globalAlpha = 1;
    if (under) { const me = draw.find(d => d.hero && d.hero.me); if (me) drawHero(me.hero, t); } // you stay solid in front of it
  }
  drawHollows(t);
  drawEyes(now, dt, Rl);
  for (const w of wisps) {
    if (wdist(w.x, w.y) > Rl - 6) continue;
    const q = beatQ(w, tf), on = target === w, glow = q < 0.12 || q > 0.96;
    px(w.sx, w.sy, glow ? '#ffffff' : '#ebf5ff'); px(w.sx + 1, w.sy, '#96beff'); px(w.sx, w.sy + 1, '#96beff'); px(w.sx - 1, w.sy, '#5a78c8'); px(w.sx, w.sy - 1, '#5a78c8');
    if (glow) { px(w.sx + 2, w.sy, '#cfe0ff'); px(w.sx - 2, w.sy, '#cfe0ff'); px(w.sx, w.sy + 2, '#cfe0ff'); px(w.sx, w.sy - 2, '#cfe0ff'); }
    if (on) drawRing(w, q, now);
  }
  if (target && target.great) { const [x, y] = scr(target.x, target.y); target.sx = x; target.sy = y - GS_Y; drawRing(target, beatQ(target, tf), now); }
  drawChorus(now, tf);
  for (const v of st.loot.values()) { if (wdist(v.x, v.y) > Rl) continue; const [x, y] = scr(v.x, v.y); for (let i = 0; i < Math.min(v.n, 6); i++) px(x + Math.round(Math.cos(t * 3 + i) * 4), y - 4 + Math.round(Math.sin(t * 3 + i) * 2), RCOL[i % 3]); }
  drawScatter(now);
  drawTakes(now, t);
  drawTethers(now);
  drawCarried(t, now); drawGrace();
  drawRings(now);
  G.alerts = G.alerts.filter(a => now - a.t0 < 900);
  for (const a of G.alerts) { const p = L.hollowAt(a.k, tf); if (!p) continue; const [x, y] = scr(p[0], p[1]), hop = Math.round(Math.max(0, 1 - (now - a.t0) / 150) * 4); UI.text(bx, '!', x, y - 58 - hop, '#ff5a5a', { align: 0.5, k: 2 }); }
  drawPops(now);
  drawParts(now);
  if (st.trail && G.tick < st.trail.tick) drawTrail(t);
  // mist drifts over everything, thicker in the dark and in mist fields
  drawMist(t, (featAt(m.dx, m.dy) === R.F.MIST ? 0.09 : 0.035) + G.hushK * 0.03);
  if (G.dread > 0.02) dreadEdge(G.dread, clamp(1 - (now - G.beat) / 260, 0, 1));
  if (now - G.edge < 900) coldEdge((now - G.edge) / 900);
  if (G.flash) { const a = 1 - (now - G.flash.t0) / G.flash.ms; if (a <= 0) G.flash = null; else { bx.globalAlpha = a * 0.3; bx.fillStyle = G.flash.c; bx.fillRect(0, 0, gw, gh); bx.globalAlpha = 1; } }
  if (G.flood) { const a = 1 - (now - G.flood.t0) / 4000; if (a <= 0) G.flood = null; else { bx.globalAlpha = a * 0.45; bx.fillStyle = G.flood.c; bx.fillRect(0, 0, gw, gh); bx.globalAlpha = 1; } }

  overlay(ppl, now);
  drawHUD(now, t);
  vx.imageSmoothingEnabled = false;
  vx.drawImage(buf, 0, 0, gw * scale, gh * scale);
  ambience(now, dt);
}

function drawMist(t, a) {
  bx.globalAlpha = a;
  const mx = Math.round(((t * 7) % 256) - camX % 256), my = Math.round(((t * 2) % 128) - camY % 128);
  for (let x = mx - 512; x < gw; x += 256) for (let y = my - 256; y < gh; y += 128) bx.drawImage(MIST, x, y);
  bx.globalAlpha = 1;
}
function drawHero(p, t) {
  const e = p.e, key = e.face, im = p.lost ? HERO.lost[key] : HERO[p.t] ? HERO[p.t][key] : HERO[-1][key], mf = M[key], fw = mf.w / mf.frames, fr = Math.floor(e.anim) % mf.frames;
  bx.save(); bx.globalAlpha = p.alpha * (p.fi.hushed ? 0.75 : 1);
  if (e.flip) { bx.translate(p.sx * 2, 0); bx.scale(-1, 1); }
  bx.drawImage(im, fr * fw, 0, fw, mf.h, p.sx - mf.anchorX, p.sy - mf.anchorY, fw, mf.h);
  bx.restore();
  // others' carried spirits: a few dots orbit them
  if (p.lost) return;
  if (!p.me) for (let i = 0; i < p.fi.carried; i++) { const a = t * 2 + i * 6.283 / p.fi.carried; px(p.sx + Math.cos(a) * 10, p.sy - 12 + Math.sin(a) * 4, '#cfe0ff'); }
  // the streak grows the lantern flame
  const tier = p.fi.tier;
  if (tier > 0) { const lx = p.sx + (e.flip ? -9 : 9), ly = p.sy - 13; for (let h = 0; h < tier * 2; h++) px(lx + (Math.sin(t * 20 + h) > 0.6 ? 1 : 0), ly - h, h < tier ? '#fae284' : '#f5b83b'); }
}

// darkness (art/scene.py, lantern): each light is full inside r, falls to 0 at z (world units), in 4 hard
// Bayer-dithered bands. Unlit = x0.05 tinted navy. Emissive pixels (fire, lanterns, windows) stay bright.
const DREAD_R = 170; // dread starts this far out, before the Hollow reaches your light's edge
const U = 0.905; // light metric px per world unit (iso: pools are 2:1 ellipses)
const WARMQ = [1.3, 1.02, 0.66], TINT = [255, 190, 110], NAVY = [5, 7, 15];
// past your light the world is ~30% and navy (you can read the ground, the lantern pools still lead); each act
// tints the night: dusk a little violet, the witching hour drained and blood-dark, the chorus cold blue and lifting.
// To go back to the darker night (~12%): [[0.125, 0.12, 0.19], [0.12, 0.085, 0.105], [0.11, 0.135, 0.2]]
const MOONS = [[0.30, 0.29, 0.44], [0.29, 0.21, 0.26], [0.26, 0.32, 0.47]];
const MULQS = MOONS.map(MOON => [0, 1, 2, 3, 4].map(q => WARMQ.map((w, i) => MOON[i] * (1 - q / 4) + (q / 4) * w)));
const ADDQ = [0, 1, 2, 3, 4].map(q => TINT.map((t, i) => t * 0.12 * q / 4 + NAVY[i] * 1.5 * (1 - q / 4)));
const EMISSIVE = new Set(['#a96427', '#d38b28', '#f5b83b', '#fae284'].map(h => { const [r, g, b] = hexRGB(h); return r << 16 | g << 8 | b; }));
function darkness(lights) {
  const MULQ = MULQS[G.act || 0];
  lvl.fill(0);
  for (const [lx, ly, r0, z0] of lights) {
    const r = r0 * U, z = z0 * U; if (z <= 0) continue;
    const xa = Math.max(0, Math.floor(lx - z)), xb = Math.min(gw - 1, Math.ceil(lx + z)), ya = Math.max(0, Math.floor(ly - z / 2)), yb = Math.min(gh - 1, Math.ceil(ly + z / 2));
    for (let y = ya; y <= yb; y++) { const dy2 = ((y - ly) * 2) ** 2, row = y * gw; for (let x = xa; x <= xb; x++) { const v = (z - Math.sqrt((x - lx) ** 2 + dy2)) / Math.max(1, z - r); if (v > lvl[row + x]) lvl[row + x] = v > 1 ? 1 : v; } }
  }
  const img = bx.getImageData(0, 0, gw, gh), d = img.data;
  for (let y = 0, p = 0; y < gh; y++) for (let x = 0; x < gw; x++, p++) {
    const o = p * 4, q = Math.max(0, Math.min(4, Math.floor(lvl[p] * 4 + BAYER[(y & 3) * 4 + (x & 3)] - 0.5)));
    if (EMISSIVE.has(d[o] << 16 | d[o + 1] << 8 | d[o + 2])) continue;
    const mq = MULQ[q], aq = ADDQ[q];
    d[o] = d[o] * mq[0] + aq[0]; d[o + 1] = d[o + 1] * mq[1] + aq[1]; d[o + 2] = d[o + 2] * mq[2] + aq[2];
  }
  bx.putImageData(img, 0, 0);
}

const GS_S = 1, GS_Y = 36; // the Great Spirit at its native scale (2x mixed pixel sizes with the 1x world); its chest above its spot
const skyTop = () => G.id == null ? 64 : narrow ? 144 : 56; // world beams never cross the HUD panels or the title
function pillar(wx, wy, col, t, half = 4, foot = 18) {
  const [x, yw] = scr(wx, wy), top = skyTop(), y0 = Math.min(yw, !TOUCH && (x < 112 || x > gw - 104) && G.id != null ? gh - 54 + foot : gh + foot), y = y0 - foot + 18; // never through the bottom panels
  if (x < -6 || x > gw + 6 || y - 18 < top) return;
  const dim = hexRGB(col).map(v => Math.round(v * 0.55)), pulse = Math.sin(t * 3 + wx) > 0.6;
  for (let i = -half; i <= half; i++) {
    const band = Math.abs(i);
    bx.fillStyle = band <= 1 ? (pulse ? '#ffffff' : '#ffffe6') : band < half ? col : `rgb(${dim})`;
    if (band === half) for (let yy = top + 6; yy < y - 18; yy += 2) bx.fillRect(x + i, yy + ((x + i) & 1), 1, 1);
    else { bx.fillRect(x + i, top + 6, 1, Math.max(0, y - 24 - top)); if (band > 1) for (let yy = top; yy < top + 6; yy += 2) bx.fillRect(x + i, yy + ((x + i) & 1), 1, 1); }
  }
}
function drawRing(w, q, now) {
  const x = w.sx, y = w.sy;
  // the beat cue: a ring that closes on the wisp and lands exactly on the beat
  const r = 5 + 15 * (1 - q), hit = q < 0.1;
  pxCircle(x, y, 7, '#24305a');
  pxCircle(x, y, r, hit ? '#ffffff' : w.practice ? '#fae284' : '#cfe0ff', hit ? 0 : 2);
  if (hit) pxCircle(x, y, 8, '#fae284');
  // holding Space tightens your own ring to the target size
  if (G.hold) { const c = clamp((now - G.hold.t0) / CHARGE_MS, 0, 1); pxCircle(x, y, 18 - 11 * c, c >= 1 ? '#f5b83b' : '#8e93b3'); }
}
// the kit Hollow: 4-frame drift. In your light it is drawn as is; past it the body sinks to 45% and the
// eyes stay bright (art/scene.py); far out only the eyes show.
const HOL = (() => {
  const im = IMG['creature/hollow'], mf = M['creature/hollow'], fw = mf.w / mf.frames, out = { lit: [], dark: [], eyes: [], red: [], ax: mf.anchorX, ay: mf.anchorY };
  for (let f = 0; f < mf.frames; f++) {
    const mk = () => { const c = cnv(fw, mf.h), x = c.getContext('2d'); x.drawImage(im, f * fw, 0, fw, mf.h, 0, 0, fw, mf.h); return [c, x]; };
    const [lit] = mk(), [dk, dx] = mk(), [ey, ex] = mk();
    const dd = dx.getImageData(0, 0, fw, mf.h), ed = ex.getImageData(0, 0, fw, mf.h);
    for (let o = 0; o < dd.data.length; o += 4) {
      const bright = dd.data[o] + dd.data[o + 1] + dd.data[o + 2] > 450;
      if (!bright) { for (let i = 0; i < 3; i++) dd.data[o + i] *= 0.45; ed.data[o + 3] = 0; }
    }
    dx.putImageData(dd, 0, 0); ex.putImageData(ed, 0, 0);
    const [rd, rx] = mk(), rdd = rx.getImageData(0, 0, fw, mf.h);
    for (let o = 0; o < rdd.data.length; o += 4) { if (ed.data[o + 3]) { rdd.data[o] = 255; rdd.data[o + 1] = rdd.data[o + 1] > 200 ? 150 : 60; rdd.data[o + 2] = 60; } else rdd.data[o + 3] = 0; }
    rx.putImageData(rdd, 0, 0);
    out.lit.push(lit); out.dark.push(dk); out.eyes.push(ey); out.red.push(rd);
  }
  return out;
})();
function drawHollowAt(x, y, d, t, k, alpha = 1, th = 0) {
  const f = Math.floor(t * 6 + k * 1.7) % HOL.lit.length, lit = lvl[clamp(Math.round(y - 4), 0, gh - 1) * gw + clamp(Math.round(x), 0, gw - 1)];
  const set = lit > 0.45 ? HOL.lit : d < G.R ? HOL.dark : HOL.eyes; // past your light only the eyes show
  const bob = Math.round(Math.sin(t * (2 + 6 * th) + k) * (1 + th));
  bx.globalAlpha = alpha; bx.drawImage(set[f], x - HOL.ax, y - HOL.ay + bob);
  if (th > 0 && set !== HOL.eyes) { bx.globalAlpha = alpha * Math.min(1, th * 1.6); bx.drawImage(HOL.red[f], x - HOL.ax, y - HOL.ay + bob); }
  bx.globalAlpha = 1;
}
function drawHollows(t) {
  const tick = Math.floor(tickF()), Rl = G.R;
  for (let k = 0; k < R.HOLLOWS; k++) {
    const p = L.hollowAt(k, tickF());
    if (!p) continue;
    const d = wdist(p[0], p[1]);
    if (d > Rl + 130) continue;
    let [x, y] = scr(p[0], p[1]);
    if (x < -20 || x > gw + 20 || y < -10 || y > gh + 60) continue;
    const stunned = (st.stun.get(k) || 0) > tick, sated = (st.sated.get(k) || 0) > tick;
    const reach = R.hollowReach(st.carried.length, st.hushed);
    const th = reach && !stunned && !sated ? clamp((DREAD_R - d) / (DREAD_R - reach), 0, 1) : 0;
    if (th > 0) { const [mx, my] = scr(G.me.dx, G.me.dy), a = Math.atan2(my - y, mx - x); x += Math.round(Math.cos(a) * (1 + 4 * th)); y += Math.round(Math.sin(a) * 2 * th); if (th > 0.55 && Math.random() < 0.35) x += Math.random() < 0.5 ? -1 : 1; } // it leans in and twitches
    const hunting = st.hunt.get(k);
    if (hunting && hunting.mode === 1 && d < Rl) { bx.globalAlpha = 0.6; pxCircle(x, y, 9, '#8a1c2c', 2); bx.globalAlpha = 1; }
    drawHollowAt(x, y, d, t, k, stunned ? 0.35 + 0.3 * Math.sin(t * 30) : sated ? 0.6 : 1, th);
  }
}
// eyes in the fog: they blink, and back away when your light comes near
function drawEyes(now, dt, Rl) {
  const m = G.me;
  if (G.eyes.length < 6 && Math.random() < dt * 0.8) { const a = Math.random() * 6.283, d = Rl + 25 + Math.random() * 70; G.eyes.push({ x: m.dx + Math.cos(a) * d, y: m.dy + Math.sin(a) * d, t0: now, life: 5000 + Math.random() * 7000, ph: Math.random() * 9 }); }
  G.eyes = G.eyes.filter(e => now - e.t0 < e.life);
  for (const e of G.eyes) {
    const d = wdist(e.x, e.y);
    if (d < Rl + 18) { const a = Math.atan2(e.y - m.dy, e.x - m.dx); e.x += Math.cos(a) * 70 * dt; e.y += Math.sin(a) * 70 * dt; }
    const age = (now - e.t0) / e.life, open = Math.sin(now / 700 + e.ph) < 0.92 && age > 0.05 && age < 0.95;
    if (!open || d < Rl) continue;
    const [x, y] = scr(e.x, e.y), c = e.ph > 7.5 ? '#c86b6b' : '#c8d2f0';
    px(x - 2, y - 12, c); px(x + 2, y - 12, c);
  }
}
// screen points of the carried spirits, strung along the path you walked (newest closest)
function trailPts(t) {
  const n = Math.min(st.carried.length, 6), out = [], P = G.path;
  for (let i = 0; i < n; i++) {
    const q = P[Math.min(P.length - 1, 4 + i * 5)] || { x: G.me.dx, y: G.me.dy }, [x, y] = scr(q.x, q.y);
    out.push([x, y - 16 + Math.round(Math.sin(t * 3 + i * 1.3) * 2)]);
  }
  return out;
}
function drawCarried(t, now) {
  const n = st.carried.length;
  if (n !== G.lastN) { if (n > G.lastN) G.countAt = now; G.lastN = n; }
  if (!n) return;
  const pts = trailPts(t);
  for (let i = pts.length - 1; i >= 0; i--) {
    const s = st.carried[n - 1 - i], key = 'spirit/' + RAR[s.oc], mf = M[key], [x, y] = pts[i];
    bx.drawImage(IMG[key], x - Math.round(mf.w / 2), y - Math.round(mf.h / 2));
  }
  // the count over your head: big enough to read at a glance, it hops when it grows
  const [hx, hy] = scr(G.me.dx, G.me.dy), hop = now - G.countAt < 180 ? 2 : 0, s = String(n), w = UI.textW(s) + 12;
  UI.plate(bx, hx - (w >> 1), hy - 44 - hop, w, 11);
  px(hx - (w >> 1) + 3, hy - 41 - hop, '#cfe0ff', 3, 3); px(hx - (w >> 1) + 4, hy - 42 - hop, '#ffffff');
  UI.text(bx, s, hx - (w >> 1) + 8, hy - 41 - hop, '#fae284');
}
// just after a Hollow took your spirits none can touch you: a ring at your feet drains, with the seconds left.
// It ends 4 ticks early, so the screen never says safe after the server stopped.
const graceLeft = () => (st.graceUntil - 4 - tickF()) / 20;
function drawGrace() {
  const left = graceLeft(); if (left <= 0) return;
  const [x, y] = scr(G.me.dx, G.me.dy), n = Math.ceil(56 * left * 20 / R.GRACE_TICKS), s = `safe ${Math.ceil(left)}`, w = UI.textW(s) + 8;
  for (let i = 0; i < n; i++) { const a = i / 56 * 6.283 - 1.571; px(Math.round(x + Math.cos(a) * 17), Math.round(y + Math.sin(a) * 8.5), i % 2 ? '#9fd0ff' : '#ffffff', 2, 1); }
  UI.plate(bx, x - (w >> 1), y + 12, w, 11); UI.text(bx, s, x, y + 15, '#9fd0ff', { align: 0.5 });
}
function drawPops(now) {
  const t2 = now / 1000;
  G.pops = G.pops.filter(p => now - p.t0 < 1750);
  for (const p of G.pops) {
    const a = (now - p.t0) / 1000, key = 'spirit/' + RAR[p.oc], mf = M[key];
    let [x, y] = scr(p.x, p.y);
    y -= Math.round(6 + (a < 0.35 ? Math.sin(a / 0.35 * Math.PI) * 10 : 0) + Math.max(0, a - 1) * 10);
    // after the reveal the spirit flies into your orbit
    const [mx, my] = scr(G.me.dx, G.me.dy), f = clamp((a - 1.1) / 0.6, 0, 1);
    const tp = trailPts(t2)[Math.max(0, st.carried.length - 1)] || [mx, my - 14];
    x += (tp[0] - x) * f; y += (tp[1] - y) * f;
    if (f >= 1 && !p.landed) { p.landed = true; G.countAt = now; for (let i = 0; i < 6; i++) G.parts.push({ x: G.me.dx, y: G.me.dy, vx: (Math.random() - 0.5) * 50, vy: (Math.random() - 0.5) * 50, t0: now, life: 400, c: RCOL[p.oc], z: 14, up: 1 }); }
    bx.globalAlpha = 1 - f * 0.9;
    bx.drawImage(IMG[key], x - mf.anchorX, y - mf.anchorY);
    bx.globalAlpha = 1;
  }
}
function drawScatter(now) {
  G.scatter = G.scatter.filter(p => now - p.t0 < 1700);
  for (const p of G.scatter) {
    const a = (now - p.t0) / 1000; if (a < 0) continue;
    const e = 1 - Math.exp(-a * 1.6), k = 1 / 1.6, wob = Math.sin(a * 9 + p.ph) * 6 * a;
    const [x, y] = scr(p.x + p.vx * e * k * 1.6 - p.vy / 120 * wob, p.y + p.vy * e * k * 1.6 + p.vx / 120 * wob), key = 'spirit/' + RAR[p.oc], mf = M[key];
    bx.globalAlpha = clamp(1 - (a - 0.8) / 0.9, 0, 1);
    bx.drawImage(IMG[key], x - mf.anchorX, y - mf.anchorY - 8 - Math.round(a * 10));
    px(x, y - 8, '#ffffff');
  }
  bx.globalAlpha = 1;
}
// dread: the night closes in from the edges, a dither band that pulses with the heartbeat
const VIG = new Map(); // level (0..8) -> a dithered oval vignette at the current buffer size
function vignette(L) {
  const key = gw + 'x' + gh + ':' + L; if (VIG.has(key)) return VIG.get(key);
  const c = cnv(gw, gh), x = c.getContext('2d'), d = x.createImageData(gw, gh), cut = 1.02 - L * 0.06;
  for (let y = 0; y < gh; y++) for (let i = 0; i < gw; i++) {
    const ex = (i - gw / 2) / (gw / 2), ey = (y - gh / 2) / (gh / 2), e = Math.sqrt(ex * ex * 0.8 + ey * ey * 0.75);
    const v = e - cut + (BAYER[(y & 3) * 4 + (i & 3)] - 0.5) * 0.22;
    if (v > 0) { const o = (y * gw + i) * 4; d.data[o] = 4; d.data[o + 1] = 6; d.data[o + 2] = 16; d.data[o + 3] = v > 0.12 ? 255 : 200; }
  }
  x.putImageData(d, 0, 0); VIG.set(key, c); return c;
}
function dreadEdge(a, pulse) { const L = Math.round(clamp(a * 7 + pulse * 1.5, 0, 9)); if (L) bx.drawImage(vignette(L), 0, 0); }
// the screen edge flashes cold blue, dithered, then drains
function coldEdge(a) {
  const w = Math.round(26 * (1 - a) + 4), cols = ['#e6f3ff', '#8fd0ff', '#3f7fd8', '#1c3a7a'];
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    const d = Math.min(x, y, gw - 1 - x, gh - 1 - y); if (d >= w) { x = Math.max(x, gw - w - 1); continue; }
    const v = 1 - d / w - a * 0.6 + BAYER[(y & 3) * 4 + (x & 3)] * 0.5 - 0.25; if (v <= 0) continue;
    bx.fillStyle = cols[clamp(Math.floor((1 - v) * 4), 0, 3)]; bx.fillRect(x, y, 1, 1);
  }
}
function drawParts(now) {
  G.parts = G.parts.filter(p => now - p.t0 < p.life);
  for (const p of G.parts) {
    const a = (now - p.t0) / 1000, [x, y] = scr(p.x + p.vx * a, p.y + p.vy * a);
    bx.globalAlpha = 1 - (now - p.t0) / p.life;
    const yy = y - p.z - (p.up ? a * 12 : 0); px(x, yy, p.c);
    if (p.star && now - p.t0 < p.life * 0.6) { px(x - 1, yy, p.c); px(x + 1, yy, p.c); px(x, yy - 1, p.c); px(x, yy + 1, p.c); }
  }
  bx.globalAlpha = 1;
}
function drawTrail(t) {
  const [hx, hy] = scr(st.trail.x, st.trail.y), cx = gw / 2, cy = gh / 2, a = Math.atan2(hy - cy, hx - cx);
  const ph = (t % 1.6) / 1.6;
  for (let i = 0; i < 26; i++) {
    const d = (ph * 1.3 - i * 0.012) * Math.max(gw, gh), x = cx + Math.cos(a) * d, y = cy - 50 + Math.sin(a) * d * 0.6 - Math.sin(ph * Math.PI) * 20;
    bx.globalAlpha = 1 - i / 26; px(x, y, i < 3 ? '#ffffff' : '#fae284', i < 2 ? 2 : 1, i < 2 ? 2 : 1);
  }
  bx.globalAlpha = 1;
}

// world popups, names, pings and edge arrows: pixel text in the game buffer
function overlay(ppl, now) {
  nameReset(now);
  for (const p of ppl) {
    if (p.sx === undefined || p.me || wdist(p.e.x, p.e.y) > 60) continue;
    const nm = G.names.get(p.e.id); if (nm && nameFits(nm, p.sx, p.sy - 34)) { bx.globalAlpha = p.alpha; UI.text(bx, nm, p.sx, p.sy - 34, TCOL[p.t] || '#ccd', { align: 0.5 }); bx.globalAlpha = 1; }
  }
  G.texts = G.texts.filter(x => now - x.t0 < 1400);
  const low = G.banner ? 72 : 0; // under a banner the catch text goes below your feet
  for (const x of G.texts) { const a = (now - x.t0) / 1400, [sx, sy] = scr(x.x, x.y); bx.globalAlpha = clamp(1 - a * a, 0, 1); UI.text(bx, x.s, sx, x.big ? sy + 14 + a * 6 : sy - 30 - a * 6 + low, x.c, { align: 0.5, k: x.big ? 2 : 1 }); bx.globalAlpha = 1; }
  for (const p of G.pops) { const a = (now - p.t0) / 1000; if (a > 1.2) continue; const [x, y] = scr(p.x, p.y); UI.text(bx, `${RNAME[p.oc]} +${p.pts}`, x, y - 44 - a * 6 + low + (low && 24), RCOL[p.oc], { align: 0.5 }); }
  // bank: spirits stream into the Great Spirit bar
  G.fliers = G.fliers.filter(f => now - f.t0 < 800);
  for (const f of G.fliers) {
    const a = (now - f.t0) / 800; if (a < 0) continue;
    const e = a * a * (3 - 2 * a), x = f.x0 + (f.x1 - f.x0) * e, y = f.y0 + (f.y1 - f.y0) * e - Math.sin(a * Math.PI) * 30;
    px(x - 1, y - 1, f.c, 3, 3); px(x, y, '#ffffff');
  }
  // pings
  G.pings = G.pings.filter(p => now - p.t0 < 6000);
  for (const p of G.pings) {
    const [x, y] = scr(p.x, p.y), c = p.kind ? '#ff8a8a' : TCOL[st.team] || '#cfe0ff', s = p.kind ? 'HELP' : 'HERE';
    if (x > 0 && x < gw && y > 0 && y < gh) { if (G.banner) continue; UI.text(bx, s, x, y - 38 - Math.round(Math.sin(now / 150) * 2), c, { align: 0.5 }); const r = ((now - p.t0) % 1000) / 1000 * 18; pxCircle(x, y, r, c, 2); }
    else edgeArrow(x, y, c, s, now);
  }
  // the goal (Great Spirit or brazier), and the next spot once the lantern trail shows it
  const tgt = G.id != null && goalTarget();
  if (tgt) { const [x, y] = scr(tgt.x, tgt.y); if (x < 12 || x > gw - 12 || y < 30 || y > gh - 12) edgeArrow(x, y - 30, tgt.c, `${Math.round(Math.hypot(tgt.x - G.me.x, tgt.y - G.me.y) / 10) * 10} M`, now); }
  if (st.trail && G.tick < st.trail.tick && !(tgt && tgt.x === st.trail.x)) { const [x, y] = scr(st.trail.x, st.trail.y); edgeArrow(x, y, '#fae284', 'NEXT', now); }
  // the catch hint under you while learning
  if (target && !G.tut && (st.catches < 2 || target.great) && G.id != null && !G.banner && !G.lesson) { const s2 = `hold [${keyName(KEYS.catch)}], release on the glow`, w2 = UI.textW(s2); scrim(gw / 2 - w2 / 2 - 3, gh - 72 - padB(), w2 + 6, 10); UI.text(bx, s2, gw / 2, gh - 70 - padB(), '#fae284', { align: 0.5 }); }
}
// a pixel arrow: every pixel in the triangle, rotated by a
function pxArrow(cx, cy, a, size, c, outline = UI.INK) {
  const ca = Math.cos(a), sa = Math.sin(a), R0 = size + 1;
  const inside = (u, v, s) => u <= s && u >= -s * 0.7 && Math.abs(v) <= (s - u) * 0.62;
  for (let y = -R0 - 1; y <= R0 + 1; y++) for (let x = -R0 - 1; x <= R0 + 1; x++) {
    const u = x * ca + y * sa, v = -x * sa + y * ca;
    if (inside(u, v, size)) px(cx + x, cy + y, c);
    else if (inside(u, v, size + 1.4)) px(cx + x, cy + y, outline);
  }
}
function edgeArrow(x, y, c, label, now = performance.now()) {
  if (G.banner || gh < 220) return; // a banner owns the screen while it shows; a phone on its side has no room, and the top bar and minimap point the way
  const cx = gw / 2, cy = gh / 2, a = Math.atan2(y - cy, x - cx);
  const tt = Math.min((gw / 2 - (narrow ? 34 : 90)) / Math.abs(Math.cos(a) || 1e-9), (gh / 2 - (narrow ? 150 : 58)) / Math.abs(Math.sin(a) || 1e-9));
  const ex = Math.round(cx + Math.cos(a) * tt), ey = Math.round(cy + Math.sin(a) * tt);
  pxArrow(ex, ey, a, 5, Math.floor(now / 400) % 2 ? c : '#ffffff');
  const lw2 = UI.textW(label), lx = Math.round(ex - Math.cos(a) * (10 + lw2 / 2)), ly = Math.round(ey - Math.sin(a) * 12 - 2);
  scrim(lx - lw2 / 2 - 2, ly - 2, lw2 + 4, 9); UI.text(bx, label, lx, ly, c, { align: 0.5 });
}
// where the HUD arrow points: the brazier while carrying (or in the tutorial's bank step), else the beam
// the village request to show: the nearest village within 2,000 units that wants a spirit you carry, else the nearest
function requestTarget() {
  const m = G.me, have = new Set(st.carried.filter(s => !s.unknown).map(s => s.oc)); let best = null;
  for (const v of VILLAGES) {
    const x = (v.i + 0.5) * 25, y = (v.j + 0.5) * 25, d = Math.hypot(x - m.x, y - m.y); if (d > 2000) continue;
    const want = R.villageWant(v.gx, v.gy, st.night), score = d - (have.has(want) ? 5000 : 0);
    if (!best || score < best.score) best = { v, x, y, d, want, score, match: have.has(want) };
  }
  return best;
}
// in a crowd a name is drawn only where it covers no other text: names already drawn, yours, or the banner
let nameBoxes = [];
function nameFits(s, x, y) {
  const w = UI.textW(s) + 2, b = [x - w / 2, y - 1, w, 8];
  if (nameBoxes.some(q => b[0] < q[0] + q[2] && b[0] + b[2] > q[0] && b[1] < q[1] + q[3] && b[1] + b[3] > q[1])) return false;
  nameBoxes.push(b); return true;
}
function nameReset(now) {
  nameBoxes = [[gw / 2 - 20, gh / 2 - 50, 40, 16]]; // the count over your head
  if (G.texts.length || G.pops.some(p => now - p.t0 < 1200)) nameBoxes.push([gw / 2 - 60, gh / 2 - 72, 120, 48], [gw / 2 - 60, gh / 2 + 8, 120, 52]);
  if (G.banner) { const w = UI.textW(G.banner.s) * 2 + 8; nameBoxes.push([gw / 2 - w / 2, gh * 0.27 - 6, w, 30]); }
}
const GS_NEAR = 1500, MET_R = 200; // the plot around the Great Spirit
// until your first visit everything points at the Great Spirit, where the players are. It always jumps one square
// over, so its current square is the best aim until the trail shows the next one, 10 s before the jump
function lightTarget() {
  if (!G.hot) return null;
  const m = G.me, tr = st.trail && G.tick < st.trail.tick ? st.trail : null;
  const inTime = tr && (Math.hypot(G.hot.x - m.x, G.hot.y - m.y) - MET_R) / 5 + 60 < tr.tick - G.tick, to = tr && !inTime ? tr : G.hot;
  return { x: to.x, y: to.y, c: '#bcd4ff', what: 'Follow the light' };
}
function goalTarget() {
  const m = G.me, hotD = G.hot ? Math.hypot(G.hot.x - m.x, G.hot.y - m.y) : 1e9, brz = R.nearestBrazier(m.x, m.y);
  const gs = G.hot && { x: G.hot.x, y: G.hot.y, c: '#bcd4ff', what: 'the Great Spirit' };
  const fire = brz && { x: brz[0], y: brz[1], c: '#f5b83b', what: st.lead.length ? 'a fire, lead them home' : 'the nearest fire' };
  if (G.tut) return G.tut.step === 3 ? fire : null;
  if (!G.met && !st.lead.length && st.carried.length < 3) return lightTarget();
  if (G.act === 2 && gs) return gs; // the chorus: everyone, from anywhere (5 units a tick crosses the valley in about a minute)
  const rq = requestTarget();
  if (G.met && rq && rq.match) return { x: rq.x, y: rq.y, c: RCOL[rq.want], what: `${rq.v.s}, wants your ${RNAME[rq.want].toLowerCase()}`, rq };
  if (st.lead.length || st.carried.length >= 3) return fire;
  if (gs && hotD < GS_NEAR) return gs;
  { let best = null, bd = 600; for (const o of G.others.values()) if (L.isLost(o.id, o.flags) && !st.rescued.has(o.id) && !st.taken.has(o.id) && !st.lead.includes(o.id)) { const d = Math.hypot(o.x - m.x, o.y - m.y); if (d < bd) { bd = d; best = o; } } if (best) return { x: best.x, y: best.y, c: '#e8d2a8', what: 'a Lost one, lead them home' }; }
  if (rq) return { x: rq.x, y: rq.y, c: RCOL[rq.want], what: `${rq.v.s} wants ${RNAME[rq.want].toLowerCase()} x2`, rq, dim: !st.carried.length };
  return st.carried.length ? fire : gs;
}
// ticks until the chorus wakes, when it is within the last minute of the witching hour
function chorusSoon() { const n = ((G.tick % R.NIGHT_TICKS) + R.NIGHT_TICKS) % R.NIGHT_TICKS, to = R.NIGHT_TICKS * 0.8 - n; return to > 0 && to <= 1200 ? to : 0; }

// ambience: bells far away, whispers in the dark, and the Hollows: heard before they are seen
function ambience(now, dt) {
  if (G.id == null) return;
  if (now > ambT) { ambT = now + 9000 + Math.random() * 16000; (Math.random() < 0.4 ? sfx.bell : sfx.whisper)(); }
  // the nearest Hollow, and which side of the screen it is on
  let near = 1e9, np = null; const tick = tickF();
  for (let k = 0; k < R.HOLLOWS; k++) { const p = L.hollowAt(k, tick); if (p) { const d = wdist(p[0], p[1]); if (d < near) { near = d; np = p; } } }
  const pan = np ? clamp((scr(np[0], np[1])[0] - gw / 2) / (gw / 2), -1, 1) : 0;
  // even with empty hands you hear them before you see them: a growl under 200 units, moans out to 320
  sfx.dread(Math.max(G.dread, near < 200 ? (200 - near) / 200 * 0.3 : 0), pan);
  if (near < 320 && now > G.moanAt) { sfx.moan(pan, 0.4 + 0.6 * (320 - near) / 320); G.moanAt = now + 4000 + Math.random() * 7000 * (near / 320); }
  if (G.dread > 0.85 && now > G.shriekAt) { sfx.shriek(pan); G.shriekAt = now + 9000; shake(2, 200); }
  // the heartbeat speeds up as it closes; a hiss when it first notices you; one plain hint, once
  if (G.dread > 0.06 && now > G.heartAt) { sfx.heart(0.35 + G.dread * 0.65); G.beat = now; G.heartAt = now + 950 - 600 * G.dread; }
  if (G.dread > 0.5 && now > G.hissAt) { sfx.hiss(pan); G.hissAt = now + 7000; }
}

// ------------------------------------------------------------------ the attract demo (title screen)
// A seeded 26 s replay of a night's best moments, played through the real renderer while you type your name:
// lead a Lost one, catch on the beat, outrun a Hollow, bank at a fire, then sing the Great Spirit down.
const DEMO_LEN = 26, DEMO_ID = 990001, DEMO_K = 9;
const DEMO_BEATS = [
  [0.4, 'Lead the Lost home'], [4.6, 'Catch spirits on the beat'], [8.6, 'Outrun the Hollows'],
  [16.6, 'Bank at a fire'], [19.6, 'Sing the Great Spirit down, together'],
];
function demoRoute() {
  if (G.demoRoute !== undefined) return G.demoRoute;
  // one of the nine squares, picked by the seed; walk in along the festival road from the west
  const f = MAP.festivals[Math.floor(R.u01(Number(params.get('seed') || 42), 1, 2) * 9)], cx = f.x, cy = f.y;
  const pts = [[cx - 470, cy], [cx - 40, cy + 4]], total = Math.hypot(430, 4);
  return (G.demoRoute = { pts, len: [0, total], total, b: [cx, cy], name: f.name });
}
function routeAt(rt, u) {
  const d = clamp(u, 0, 1) * rt.total; let i = 1; while (i < rt.len.length - 1 && rt.len[i] < d) i++;
  const f = (d - rt.len[i - 1]) / Math.max(1e-6, rt.len[i] - rt.len[i - 1]), a = rt.pts[i - 1], b = rt.pts[i];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
}
function demoClear() {
  for (const id of [...G.others.keys()]) if (id >= DEMO_ID) G.others.delete(id);
  st.carried = []; st.carriedPts = 0; st.lead = []; G.leadPos.clear(); st.hunt.clear(); st.rescued.clear(); st.taken.clear();
  G.hot = null; G.act = undefined; G.beams = []; G.texts = []; G.pops = []; G.flood = null; G.banner = null; G.toasts = []; G.alerts = []; G.dread = 0; G.demoFired = null;
}
function attract(now) {
  const rt = demoRoute(); if (!rt) return;
  if (!G.demoT0) G.demoT0 = now;
  const e = ((now - G.demoT0) / 1000) % DEMO_LEN, loop = Math.floor((now - G.demoT0) / 1000 / DEMO_LEN), m = G.me;
  if (G.demoLoop !== loop) { G.demoLoop = loop; demoClear(); G.demoFired = new Set(); }
  const once = (k, fn) => { if (!G.demoFired.has(k)) { G.demoFired.add(k); fn(); } };
  // the clock: the witching hour of night 1 (a fixed, pretty tick), the camera walks the road to the fire
  G.tick = R.NIGHT_TICKS + 14000 + Math.floor(e * 20) + loop * DEMO_LEN * 20; G.tickAt = now;
  if (G.act === undefined) G.act = 1;
  if (st.team < 0) st.team = 0; // the replay plays amber
  const [x, y] = routeAt(rt, e / 16.5); m.px = m.x; m.py = m.y; m.x = x; m.y = y;
  if (Math.hypot(m.dx - x, m.dy - y) > 60) { m.dx = x; m.dy = y; }
  G.demoCap = DEMO_BEATS.filter(b => e >= b[0]).pop();
  const fake = (id, wx, wy, flags = 0) => { let o = G.others.get(id); if (!o) G.others.set(id, o = { id, s: [], x: wx, y: wy, flags, face: 'hero/walk-down', flip: false, anim: 0, moving: false }); o.s.push({ t: G.tick, x: wx, y: wy }); if (o.s.length > 12) o.s.shift(); };
  // 1. a Lost one stands on the road ahead; it follows from the moment you pass it
  const lp0 = routeAt(rt, 0.16); if (!st.lead.length && !st.rescued.has(DEMO_ID)) fake(DEMO_ID, lp0[0] + 6, lp0[1] - 4);
  if (e > 2.4) once('lead', () => { st.lead = [DEMO_ID]; L.on.lost(DEMO_ID, 0, 0); G.toasts = []; });
  // 2. two catches on the beat
  const catchFx = (oc, pts, perfect) => { const a = Math.random() * 6.283, wx = m.dx + Math.cos(a) * 26, wy = m.dy + Math.sin(a) * 14; burst(wx, wy, perfect ? '#ffffff' : '#9fe8c8', perfect ? 26 : 12); ring(wx, wy, perfect ? '#ffffff' : '#9fe8c8', perfect ? 30 : 18, 320); if (perfect) { ring(wx, wy, '#fae284', 22, 420, 90); shake(3, 220); G.flareUntil = now + 300; G.texts.push({ x: wx, y: wy, s: 'Perfect', c: '#fae284', t0: now }); } G.pops.push({ oc, x: wx, y: wy, t0: now, pts, verdict: perfect ? 2 : 1 }); st.carried.push({ oc, pts }); st.carriedPts += pts; };
  if (e > 5.6) once('c1', () => catchFx(2, 8, true));
  if (e > 7.2) once('c2', () => catchFx(3, 24, true));
  if (e > 7.9) once('c3', () => catchFx(1, 4, false));
  // 3. a Hollow comes out of the dark behind you, closes, then loses you
  if (e > 8.6 && e < 14.5) {
    const back = routeAt(rt, Math.max(0, e / 16.5 - 0.02)), dx = x - back[0], dy = y - back[1], dl = Math.hypot(dx, dy) || 1;
    const gap = e < 11 ? 150 - (e - 8.6) * 32 : 73 + (e - 11) * 30, hx = x - dx / dl * gap + dy / dl * 14, hy = y - dy / dl * gap - dx / dl * 14;
    const tk = Math.floor(G.tick); st.hunt.set(DEMO_K, { mode: 1, target: G.id, px: hx, py: hy, x: hx, y: hy, tick: tk });
    once('hunt', () => L.on.hunt(DEMO_K, true));
  } else if (e >= 14.5) once('lost-you', () => { st.hunt.delete(DEMO_K); });
  // 4. home: the carried spirits and the Lost one, banked at the fire
  if (e > 16.7) once('bank', () => { const n = st.carried.length, pts = st.carriedPts; st.carried = []; st.carriedPts = 0; st.lead = []; st.rescued.add(DEMO_ID); L.on.bank(n, pts); L.on.lost(DEMO_ID, 1, 5); G.toasts = []; });
  // 5. the chorus: lanterns gather round the Great Spirit by the fire and catch on its beat
  if (e > 19.6) {
    const hx = rt.b[0] + 60, hy = rt.b[1] - 55; G.hot = { x: hx, y: hy, r: 200 };
    once('chorus', () => { G.act = 2; G.flood = { c: ACT[2].wash, t0: now }; banner(ACT[2].name, ACT[2].c); });
    for (let i = 0; i < 6; i++) { const a = i / 6 * 6.283 + 0.4, r = 70 + (i % 2) * 22; fake(DEMO_ID + 1 + i, hx + Math.cos(a) * r, hy + Math.sin(a) * r * 0.9, ((i % 3) + 1) | (((i * 3) % 6) << 3)); }
    for (const tq of [21.05, 22.05, 23.05, 24.05]) if (e > tq) once('beam' + tq, () => G.beams.push({ t0: now, local: 2 }));
  }
}
function attractEnd() { demoClear(); st.team = -1; G.demoT0 = 0; G.demoLoop = undefined; G.demoCap = null; G.act = undefined; }

// ------------------------------------------------------------------ the night's acts (from the shared tick)
const ACT = [
  { name: 'Dusk', sub: 'The Hollows are few. Learn the beat.', c: '#c9a0ff', wash: '#6a4a8a' },
  { name: 'The witching hour', sub: 'Every Hollow walks. Spirits are worth double.', c: '#ff6a6a', wash: '#6a0a18' },
  { name: 'The chorus before dawn', sub: 'Gather at the Great Spirit. Catch on its beat, together.', c: '#bcd4ff', wash: '#3a5aa8' },
];
function actTick(now) {
  if (G.id == null) return;
  const a = G.forceAct ?? R.actOf(Math.floor(tickF())); // forceAct: console preview of an act's look
  if (a === G.act) return;
  const first = G.act === undefined; G.act = a;
  sfx.bed(a);
  if (first && a === 0) return; // joining at dusk: the tutorial speaks
  banner(ACT[a].name, ACT[a].c, 1); toast(ACT[a].sub, ACT[a].c);
  if (!first) { G.flood = { c: ACT[a].wash, t0: now }; sfx.toll(a + 1); shake(a === 1 ? 2.5 : 1.5, 500); }
}

// before dawn: the Great Spirit beats; every beat a wide ring rolls out from it, and your catches beam up to it
function drawChorus(now, tf) {
  if (G.act !== 2 || !G.hot) { G.beams.length = 0; return; }
  const [x, y] = scr(G.hot.x, G.hot.y), q = ((tf % R.BEAT) + R.BEAT) % R.BEAT / R.BEAT;
  if (x > -80 && x < gw + 80 && y > -80 && y < gh + 120) { const r = 10 + q * 95; bx.globalAlpha = Math.max(0, 1 - q * 1.2); pxCircle(x, y - 6, r, '#ffffff', q < 0.35 ? 0 : 2); pxCircle(x, y - 6, r * 0.72, '#bcd4ff', 2); if (q < 0.15) pxCircle(x, y - GS_Y, 10, '#fae284'); bx.globalAlpha = 1; }
  G.beams = G.beams.filter(b => now - b.t0 < 500);
  const [mx, my] = scr(G.me.dx, G.me.dy);
  const top = skyTop();
  for (const b of G.beams) { const a = (now - b.t0) / 500, n = Math.ceil(Math.hypot(x - mx, y - GS_Y - my + 12) / 2); for (let i = 0; i < n; i++) if ((i + Math.floor(now / 40)) % 3 !== 0) { const f = i / n, yy = my - 12 + (y - GS_Y - my + 12) * f; if (yy > top) px(mx + (x - mx) * f, yy, b.local === 2 ? '#ffffff' : '#bcd4ff'); } if (y - GS_Y > top + 20) { bx.globalAlpha = 1 - a; pxCircle(x, y - GS_Y, 6 + a * 14, '#fae284', 0); bx.globalAlpha = 1; } }
}

// ------------------------------------------------------------------ the Lost (client side: following, Hollows taking them)
function lostTick(now, dt, tf) {
  const m = G.me;
  // the ones you lead walk your footsteps, each a little further back
  st.lead.forEach((id, k) => {
    const lp = G.leadPos.get(id); if (!lp) return;
    const q = G.path[Math.min(G.path.length - 1, 10 + k * 8)] || { x: m.dx, y: m.dy };
    const dx = q.x - lp.x, dy = q.y - lp.y, d = Math.hypot(dx, dy), step = Math.min(d, (d > 30 ? 175 : 95) * dt);
    if (d > 2) { lp.x += dx / d * step; lp.y += dy / d * step; face(lp.e, dx / d * step, dy / d * step, dt * 0.6); } else face(lp.e, 0, 0, dt);
  });
  // walk close to a free Lost one and it follows (not while you hush: it cannot see your light)
  if (!st.hushed && st.lead.length < R.LOST_MAX && now - (G.lostAskAt || 0) > 400) {
    for (const o of G.others.values()) {
      if (!L.isLost(o.id, o.flags) || st.rescued.has(o.id) || st.taken.has(o.id) || st.lead.includes(o.id)) continue;
      const d = Math.hypot(o.x - m.dx, o.y - m.dy);
      if (d < 130 && !G.lostHint) { G.lostHint = true; toast('A Lost one sleepwalks nearby. Walk close: it follows your light.', '#9fb4e8'); }
      if (d < R.LOST_R) { G.lostAskAt = now; L.lost(0, o.id); break; }
    }
  }
  // bring them to a fire
  if (st.lead.length && now - (G.lostDropAt || 0) > 500) { const b = R.nearestBrazier(m.x, m.y); if (b && b[2] < R.BANK_R) { G.lostDropAt = now; for (const id of [...st.lead]) L.lost(1, id); } }
  // Hollows take Lost ones they pass (client side, at most one every 6 s, only what you can see)
  if (now - (G.takeAt || 0) < 6000) return;
  const tick = Math.floor(tf), near = [];
  for (let k = 0; k < R.HOLLOWS; k++) { if ((st.stun.get(k) || 0) > tick || (st.sated.get(k) || 0) > tick) continue; const p = L.hollowAt(k, tf); if (p && Math.abs(p[0] - m.dx) < 420 && Math.abs(p[1] - m.dy) < 420) near.push([k, p]); }
  if (!near.length) return;
  for (const o of G.others.values()) {
    if (!L.isLost(o.id, o.flags) || st.rescued.has(o.id) || st.taken.has(o.id)) continue;
    const lp = G.leadPos.get(o.id), x = lp ? lp.x : o.x, y = lp ? lp.y : o.y;
    if (Math.abs(x - m.dx) > 400 || Math.abs(y - m.dy) > 400) continue;
    const hit = near.find(([, p]) => Math.hypot(p[0] - x, p[1] - y) < 20);
    if (!hit) continue;
    G.takeAt = now; st.taken.add(o.id);
    const led = st.lead.includes(o.id); if (led) { L.dropLost(o.id); G.leadPos.delete(o.id); }
    G.takes.push({ x, y, t0: now, e: lp ? lp.e : { id: o.id, face: o.face, flip: o.flip, anim: 0 } });
    const [sx] = scr(x, y), pan = clamp((sx - gw / 2) / (gw / 2), -1, 1), d = Math.hypot(x - m.dx, y - m.dy);
    if (d < G.R + 120) { sfx.shriek(pan); shake(led ? 3 : 1.5, 260); } else sfx.moan(pan, 0.6);
    if (led) toast('A Hollow took the Lost one', '#ff8a8a');
    break;
  }
}
// a Lost one taken: it jerks, rises off the ground, its lantern falls and goes out; red eyes behind it
// the ones you lead: a dotted amber thread from your lantern to theirs, and a small flame over each head
function drawTethers(now) {
  const [mx, my] = scr(G.me.dx, G.me.dy);
  for (const id of st.lead) {
    const lp = G.leadPos.get(id); if (!lp) continue;
    const [x, y] = scr(lp.x, lp.y), n = Math.ceil(Math.hypot(x - mx, y - my) / 3), ph = Math.floor(now / 90);
    for (let i = 1; i < n; i++) if ((i + ph) % 2 === 0) { const f = i / n, qx = Math.round(mx + 7 + (x + 7 - mx - 7) * f), qy = Math.round(my - 9 + (y - my) * f); px(qx, qy, (i + ph) % 4 === 0 ? '#fae284' : '#f5b83b', 2, 1); }
    const b = Math.round(Math.sin(now / 200 + id) * 1.5); px(x - 1, y - 30 + b, '#f5b83b', 3, 3); px(x, y - 31 + b, '#fae284');
  }
}
function drawTakes(now, t) {
  G.takes = G.takes.filter(k => now - k.t0 < 1300);
  for (const k of G.takes) {
    const a = (now - k.t0) / 1300, [x, y] = scr(k.x, k.y), jit = a < 0.55 ? (Math.random() < 0.5 ? -1 : 1) : 0;
    drawHero({ e: k.e, t: -1, lost: true, fi: { hushed: false, carried: 0, tier: 0 }, sx: x + jit, sy: Math.round(y - a * a * 10), alpha: Math.max(0, 1 - a * 1.2) }, t);
    const lx = x + (k.e.flip ? -7 : 7), ly = Math.min(y, y - 9 + a * a * 30); px(lx, ly, a < 0.6 ? '#f5b83b' : a < 0.8 ? '#a96427' : '#3a2a2a');
    if (a > 0.08 && a < 0.85) { px(x - 3, y - 24, '#ff3040', 2, 1); px(x + 2, y - 24, '#ff3040', 2, 1); }
  }
}

// ------------------------------------------------------------------ map overlay (I)
let VILLAGES = []; // filled with the map's names below (villages with their brazier cell)
const MAPIMG = (() => {
  const c = cnv(400, 400), x = c.getContext('2d'), d = x.createImageData(400, 400);
  const COL = { [R.K.GRASS]: [44, 80, 66], [R.K.ROAD]: [168, 112, 78], [R.K.PLAZA]: [150, 152, 184], [R.K.RUNE]: [188, 212, 255], [R.K.WATER]: [64, 112, 196], [R.K.BRIDGE]: [176, 110, 60], [R.K.RUIN]: [104, 108, 150], [R.K.GRAVE]: [116, 80, 116], [R.K.MIST]: [70, 88, 130], [R.K.MEADOW]: [70, 112, 80] };
  for (let p = 0; p < 160000; p++) { const c2 = COL[MAP.kind[p]], tree = MAP.prop[p] === R.P.OAK || MAP.prop[p] === R.P.PINE; d.data.set(MAP.solid[p] ? [150, 104, 84, 255] : [c2[0] * (tree ? 0.55 : 1), c2[1] * (tree ? 0.68 : 1), c2[2] * (tree ? 0.62 : 1), 255], p * 4); }
  for (const [i, j] of MAP.sites) for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) d.data.set([245, 184, 59, 255], ((j + b) * 400 + i + a) * 4);
  x.putImageData(d, 0, 0); return c;
})();
// ------------------------------------------------------------------ fog of war: the cells you have walked near
const SEEN = new Uint8Array(R.N * R.N);
try { const b = atob(store('lw.seen') || ''); for (let i = 0; i < b.length && i * 8 < SEEN.length; i++) for (let k = 0; k < 8; k++) if (b.charCodeAt(i) >> k & 1) SEEN[i * 8 + k] = 1; } catch {}
const MAPCOL = (() => { const d = MAPIMG.getContext('2d').getImageData(0, 0, 400, 400).data, o = new Uint32Array(160000); for (let p = 0; p < 160000; p++) o[p] = d[p * 4] << 16 | d[p * 4 + 1] << 8 | d[p * 4 + 2]; return o; })();
G.seenGen = 0;
let seenDirty = false, seenSaved = 0;
function explore(now) {
  if (G.id == null || now - G.seenAt < 200) return;
  { const s = R.squareAt(G.me.x, G.me.y, 150); if (s && s.n !== G.square) toast(s.name, '#fae284'); if (s) G.square = s.n; else if (!R.squareAt(G.me.x, G.me.y)) G.square = null; } // the name of the square you walk into
  G.seenAt = now;
  const ci = Math.floor(G.me.x / 25), cj = Math.floor(G.me.y / 25), r = 6;
  for (let j = cj - r; j <= cj + r; j++) for (let i = ci - r; i <= ci + r; i++) {
    if (i < 0 || j < 0 || i >= R.N || j >= R.N || (i - ci) ** 2 + (j - cj) ** 2 > r * r) continue;
    const p = j * R.N + i; if (!SEEN[p]) { SEEN[p] = 1; seenDirty = true; }
  }
  if (seenDirty) { G.seenGen++; seenDirty = false; if (now - seenSaved > 5000) { seenSaved = now; const b = new Uint8Array(SEEN.length / 8); for (let p = 0; p < SEEN.length; p++) if (SEEN[p]) b[p >> 3] |= 1 << (p & 7); let s = ''; for (const v of b) s += String.fromCharCode(v); store('lw.seen', btoa(s)); } }
}

// ------------------------------------------------------------------ the HUD: four quiet corners, drawn in the game buffer
const icon = (k, x, y) => bx.drawImage(IMG['ui/icon-' + k], Math.round(x) - 4, Math.round(y) - 4); // 16 px icon at (x, y)
const fmtTime = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function drawHUD(now, t) {
  bx.globalAlpha = 1;
  if (G.ui === 'start' || G.ui === 'joining') { drawStart(now); return; }
  // a map or keys screen owns the frame: dim the world and skip the corners
  if (G.ui === 'map' || G.ui === 'keys') { scrim(); if (G.ui === 'map') drawMap(now); else drawKeysPanel(now); return; }
  const counts = [0, 0, 0]; for (const b of st.beacons.values()) counts[b.team]++;
  // top-left: the night, and beacons per team (the leader's count in its colour)
  if (!G.basic) {
    UI.panel(bx, 3, 3, 96, 34);
    icon('moon', 7, 6); UI.text(bx, fmtTime(Math.max(0, st.dawnTick - G.tick) / 20), 26, 9, '#e8ecff'); UI.text(bx, ['dusk', 'witching x2', 'chorus'][G.act || 0], 26 + UI.textW(fmtTime(Math.max(0, st.dawnTick - G.tick) / 20)) + 4, 9, ACT[G.act || 0].c);
    const top = Math.max(...counts), solo = top > 0 && counts.filter(c => c === top).length === 1;
    let x = 26; for (let i = 0; i < 3; i++) { px(x, 22, TCOL[i], 3, 3); x += 5; x += UI.text(bx, String(counts[i]), x, 21, solo && counts[i] === top ? TCOL[i] : '#cfd6f0') + 6; }
    icon('beacon', 7, 16);
  }
  // top-centre: the Great Spirit bar, no panel, just the kit frame and two lines
  const top0 = narrow ? 92 : 0, cw = narrow ? gw - 16 : Math.min(170, gw - 2 * 112), cx = Math.round((gw - cw) / 2), sum = st.share[0] + st.share[1] + st.share[2];
  const lead = sum ? st.share.indexOf(Math.max(...st.share)) : -1;
  const g = goalTarget(), soon = chorusSoon(), rq2 = G.met && !G.tut && !(g && g.rq) && requestTarget(), line2 = G.basic ? 0 : soon ? 1 : rq2 ? 2 : 0, gy = top0 + (G.basic ? 3 : 31); // before your first bank: only the goal line
  if (G.basic) { if (g) px(cx - 4, top0, UI.FILL, cw + 8, 12); } else {
    px(cx - 4, top0, UI.FILL, cw + 8, line2 ? 52 : 41); // solid, so beams and bright ground never cut the text
    UI.text(bx, 'great spirit', cx + 2, top0 + 5, '#bcd4ff');
    UI.text(bx, st.shareState === 1 ? `${TNAME[lead]} lit a beacon` : lead >= 0 ? `${TNAME[lead]} ahead ${sum}/${st.goal}` : `0/${st.goal}`, cx + cw - 2, top0 + 5, lead >= 0 ? TCOL[lead] : UI.DIM, { align: 1 });
    const bw = cw, by = top0 + 13, bump = now < G.barJump + 300 && now > G.barJump ? 1 : 0;
    barFrame(cx, by - bump, bw);
    G.bar = { x: cx + 4, y: by + 4 - bump, w: bw - 8, h: 5 };
    let fx = G.bar.x; for (let i = 0; i < 3; i++) { const w = Math.round(G.bar.w * Math.min(1, st.share[i] / st.goal)); if (w > 0) { px(fx, G.bar.y, TCOL[i], Math.min(w, G.bar.x + G.bar.w - fx), G.bar.h); px(fx, G.bar.y, '#ffffff', Math.min(w, G.bar.x + G.bar.w - fx), 1); fx += w; } }
  }
  if (g) { // the one goal worth walking to now, bright, with its arrow
    const dx = g.x - G.me.x, dy = g.y - G.me.y;
    pxArrow(cx + 5, gy + 2, Math.atan2((dx + dy) * 8, (dx - dy) * 16), 4, g.c);
    const x = cx + 13 + UI.text(bx, `${Math.round(Math.hypot(dx, dy) / 10) * 10} m `, cx + 13, gy, '#ffffff');
    G.goalEnd = x + UI.text(bx, g.what, x, gy, g.c);
    const d = Math.hypot(dx, dy); if (d > GS_NEAR && G.goalEnd < cx + cw - 30) G.goalEnd += 4 + UI.text(bx, `${Math.round(d / 100)}s walk`, G.goalEnd + 4, gy, UI.DIM);
  } else G.goalEnd = cx;
  if (line2 === 1) UI.text(bx, `the great spirit wakes in ${fmtTime(soon / 20)}`, cx + 13, top0 + 43, '#bcd4ff');
  else if (line2 === 2) { // tonight's nearest request, quiet, for when you catch what it wants
    let x = cx + 13 + UI.text(bx, `${rq2.v.s} wants `, cx + 13, top0 + 43, UI.DIM);
    x += UI.text(bx, RNAME[rq2.want].toLowerCase(), x, top0 + 43, RCOL[rq2.want]);
    UI.text(bx, ` x2  ${Math.round(rq2.d / 10) * 10} m`, x, top0 + 43, UI.DIM);
  }
  const trailIn = !G.basic && st.trail && G.tick < st.trail.tick ? Math.ceil((st.trail.tick - G.tick) / 20) : 0;
  const room = s2 => G.goalEnd + 6 + UI.textW(s2) < cx + cw;
  if (trailIn && room(`moves in ${trailIn}s`)) UI.text(bx, `moves in ${trailIn}s`, cx + cw - 2, top0 + 31, '#fae284', { align: 1 });
  else if (!G.basic && st.first && st.first.left && room(`${TNAME[st.first.team]} x2`)) UI.text(bx, `${TNAME[st.first.team]} x2`, cx + cw - 2, top0 + 31, TCOL[st.first.team], { align: 1 });
  // bottom-left: you (name in team colour), what you carry, banked, streak
  const blY = TOUCH ? 40 : gh - 51, team = st.team >= 0 ? st.team : 0;
  UI.panel(bx, 3, blY, 104, 48);
  icon('lantern', 7, blY + 4); UI.text(bx, G.name || '...', 26, blY + 7, TCOL[team]);
  if (st.hushed) UI.text(bx, 'hushed', 26, blY + 14, '#9fb4e8'); else UI.text(bx, `${st.banked} banked`, 26, blY + 14, '#fae284');
  icon('spirit', 7, blY + 20);
  if (st.carried.length) { UI.text(bx, `${st.carried.length} carried`, 26, blY + 22, '#e8ecff'); UI.text(bx, `${st.carriedPts} pts`, 26, blY + 29, '#fae284'); st.carried.slice(0, 10).forEach((s, i) => px(70 + (i % 5) * 4, blY + 22 + Math.floor(i / 5) * 4, RCOL[s.oc], 3, 3)); }
  else UI.text(bx, 'nothing yet', 26, blY + 22, UI.DIM);
  if (st.lead.length) UI.text(bx, `leading ${st.lead.length}`, 26, blY + 37, '#cfe0ff');
  if (st.streak) { icon('flame', 64, blY + 26); UI.text(bx, `x${Math.min(3, 1 + 0.25 * st.streak).toFixed(2).replace(/\.?0+$/, '')}`, 82, blY + 33, '#f5b83b'); }
  // bottom-right: the minimap
  drawMinimap(gw - 71, TOUCH ? 2 : gh - 78, now);
  if (TOUCH) drawPads(now);
  // bottom-centre: the tutorial, or key hints that fade after it
  const midW = narrow ? gw - 8 : gw - 2 * 112, midX = narrow ? 4 : 112, pb = padB();
  const lesson = lessonTick(now);
  if (lesson) { const y0 = gh - 36 - pb; UI.panel(bx, midX, y0, midW, 32); UI.text(bx, lesson, gw / 2, y0 + 13, '#fae284', { align: 0.5 }); }
  else if (G.tut) {
    const lines = UI.wrap(G.tut.p, midW - 20), h = 36 + lines.length * 8, y0 = gh - h - 4 - pb;
    UI.panel(bx, midX, y0, midW, h); G.tutBox = [midX, y0, midW, h];
    UI.text(bx, G.tut.h, gw / 2, y0 + 9, '#fae284', { align: 0.5 });
    lines.forEach((l, i) => UI.text(bx, l, gw / 2, y0 + 20 + i * 8, '#e8ecff', { align: 0.5 }));
    UI.text(bx, `${G.tut.step}/3 ${TOUCH ? 'tap to skip' : '[enter] skip'}`, gw / 2, y0 + h - 14, UI.DIM, { align: 0.5 });
  } else {
    const a = G.hintsUntil ? clamp((G.hintsUntil - now) / 2000, 0, 1) : 0;
    const k = n => keyName(KEYS[n]);
    if (TOUCH) { /* the buttons are the hints */ }
    else if (a > 0) {
      bx.globalAlpha = a;
      UI.text(bx, `[${k('catch')}] catch  [${k('hush')}] hush${G.basic ? '' : `  [${k('flare')}] flare`}`, gw / 2, gh - 24, '#cfd6f0', { align: 0.5 });
      if (!G.basic) UI.text(bx, `[${k('pass')}] pass  [${k('ping')}] ping  [${k('map')}] map  [esc] keys`, gw / 2, gh - 11, '#cfd6f0', { align: 0.5 });
      bx.globalAlpha = 1;
    } else { const full = 'catch. carry home. bank. most beacons at dawn wins.'; UI.text(bx, UI.textW(full) < midW - 6 ? full : 'catch, carry, bank.', gw / 2, gh - 9, '#5f6a96', { align: 0.5 }); }
  }
  // toasts, above the bottom centre
  G.toasts = G.toasts.filter(x => now - x.t0 < 4000);
  { let yy = gh - (G.tut ? 82 : lesson ? 48 : 42) - pb; // wrapped to the gap between the bottom panels, newest at the bottom
    for (const x of G.toasts.slice(0, 3)) { const ls = UI.wrap(x.s, midW - 12); bx.globalAlpha = clamp((4000 - (now - x.t0)) / 500, 0, 1); for (let j = ls.length - 1; j >= 0; j--) { UI.text(bx, ls[j], gw / 2, yy, x.c, { align: 0.5 }); yy -= 9; } bx.globalAlpha = 1; } }
  if (G.quiet) { const s = 'The server has gone quiet. Waiting...', w = UI.textW(s) + 24, y = Math.round(gh < 220 ? gh / 2 + 24 : gh / 2 - 84); UI.panel(bx, Math.round((gw - w) / 2), y, w, 32); UI.text(bx, s, gw / 2, y + 13, '#ff8a8a', { align: 0.5 }); }
  // banner: big, short-lived
  if (G.banner) {
    const a = (now - G.banner.t0) / 2600;
    if (a > 1) G.banner = null;
    else { bx.globalAlpha = clamp(Math.min(a * 8, (1 - a) * 4), 0, 1); const k = UI.textW(G.banner.s) * 2 > gw - 12 ? 1 : 2; (k === 1 ? UI.wrap(G.banner.s, gw - 12) : [G.banner.s]).forEach((l, i) => UI.text(bx, l, gw / 2, Math.round(gh * 0.27) - Math.round((1 - Math.min(1, a * 6)) * 4) + i * 10, G.banner.c, { align: 0.5, k })); if (G.banner.sub) UI.text(bx, G.banner.sub, gw / 2, Math.round(gh * 0.27) + (k === 1 ? 22 : 14), '#e8ecff', { align: 0.5 }); bx.globalAlpha = 1; }
  }
}
// a 50% checker of night over the whole frame (no alpha blends: pixel dither)
const SCRIM = (() => { const c = cnv(2, 2), x = c.getContext('2d'); x.fillStyle = '#05070f'; x.fillRect(0, 0, 1, 1); x.fillRect(1, 1, 1, 1); return c; })();
function scrim(x = 0, y = 0, w = gw, h = gh) { bx.fillStyle = bx.createPattern(SCRIM, 'repeat'); bx.fillRect(x, y, w, h); }
// the kit bar frame, stretched: 8 px caps, the middle column repeated
function barFrame(x, y, w) {
  const im = IMG['ui/bar-frame'], cap = 8;
  bx.drawImage(im, 0, 0, cap, 14, x, y, cap, 14);
  for (let i = cap; i < w - cap; i++) bx.drawImage(im, 35, 0, 1, 14, x + i, y, 1, 14);
  bx.drawImage(im, 70 - cap, 0, cap, 14, x + w - cap, y, cap, 14);
}
// minimap: rotated like the screen (up is up), 1 px = 1 tile, fog of war from SEEN
const MM = cnv(49, 49), MMX = MM.getContext('2d'), MMD = MMX.createImageData(49, 49);
function drawMinimap(x0, y0, now) {
  const cx = x0 + 34, cy = y0 + 41, r = 24, m = G.me, Q = Math.SQRT1_2 * 25;
  bx.drawImage(IMG['ui/minimap-ring'], x0, y0);
  const d = MMD.data;
  for (let v = -r; v <= r; v++) for (let u = -r; u <= r; u++) {
    const o = ((v + r) * 49 + u + r) * 4;
    if (u * u + v * v > r * r) { d[o + 3] = 0; continue; }
    const i = Math.floor((m.x + (u + v) * Q) / 25), j = Math.floor((m.y + (v - u) * Q) / 25);
    let c = 0x05070f;
    if (i >= 0 && j >= 0 && i < R.N && j < R.N) { const p = j * R.N + i; c = SEEN[p] ? MAPCOL[p] : 0x080b1a; }
    d[o] = c >> 16; d[o + 1] = c >> 8 & 255; d[o + 2] = c & 255; d[o + 3] = 255;
  }
  MMX.putImageData(MMD, 0, 0); bx.drawImage(MM, cx - r, cy - r);
  const mark = (wx, wy, c, sz, clampEdge) => {
    let u = ((wx - m.x) - (wy - m.y)) / Math.SQRT2 / 25, v = ((wx - m.x) + (wy - m.y)) / Math.SQRT2 / 25, dd = Math.hypot(u, v);
    if (dd > r - 2) { if (!clampEdge) return; u *= (r - 2) / dd; v *= (r - 2) / dd; }
    px(cx + u - (sz >> 1), cy + v - (sz >> 1), c, sz, sz);
  };
  for (const b of [...st.beacons.values()].sort((p, q) => wdist(p.x, p.y) - wdist(q.x, q.y)).slice(0, 4)) { mark(b.x, b.y, UI.INK, 4, true); mark(b.x, b.y, TCOL[b.team], 2, true); }
  for (const s of R.SQUARES) mark(s.x, s.y, '#fae284', 3, false);
  if (G.hot) { mark(G.hot.x, G.hot.y, UI.INK, 5, true); mark(G.hot.x, G.hot.y, Math.floor(now / 300) % 2 ? '#ffffff' : '#bcd4ff', 3, true); }
  if (st.trail && G.tick < st.trail.tick) mark(st.trail.x, st.trail.y, Math.floor(now / 200) % 2 ? '#fae284' : '#ffffff', 3, true);
  for (const p of G.pings) if (Math.floor((now - p.t0) / 250) % 2 === 0) mark(p.x, p.y, p.kind ? '#ff8a8a' : '#ffffff', 2, true);
  const tick = tickF();
  for (let k = 0; k < R.HOLLOWS; k++) { const p = L.hollowAt(k, tick); if (p && wdist(p[0], p[1]) < G.R) mark(p[0], p[1], '#c8b8ff', 2, false); }
  pxArrow(cx, cy, m.ang ?? Math.PI / 2, 3, '#ffffff');
}
// the map (I): an illustrated night map of the whole valley. The land is drawn from the seed (no secret), the
// parts you have walked are inked in full colour, the rest sits dim under a fog dither. Plus tonight's board.
// Baked per zoom level as an iso texture: tile (i, j) -> X = (i - j) * a + 400a, Y = (i + j) * a / 2.
// zoom levels: [texture px per tile (half-width), integer draw scale]. Level 0 shows about 3,000 units across;
// the last fits the whole valley (its density is set from the panel width at draw time).
const MAPZ = [[1.5, 2], [1, 2], [1, 1], [0.5, 1]];
const B4 = (x, y) => BAYER[(y & 3) * 4 + (x & 3)];
const hash2 = (x, y) => { let h = (x * 374761393 + y * 668265263) | 0; h = (h ^ (h >>> 13)) * 1274126177 | 0; return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
const WMAP = (() => {
  const N = R.N, tree = new Uint8Array(N * N), dens = new Float32Array(N * N);
  for (let p = 0; p < N * N; p++) { const q = MAP.prop[p]; tree[p] = q === R.P.OAK || q === R.P.PINE || q === R.P.DEADTREE ? 1 : 0; }
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { let n = 0, c = 0; for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) { const x = i + a, y = j + b; if (x < 0 || y < 0 || x >= N || y >= N) continue; n += tree[y * N + x]; c++; } dens[j * N + i] = n / c; }
  const things = { house: [], chapel: [], grave: [], arch: [], bell: [], deadtree: [] };
  for (let p = 0; p < N * N; p++) {
    const q = MAP.prop[p], i = p % N, j = (p / N) | 0;
    const k = q === R.P.HOUSE || q === R.P.INN || q === R.P.COTTAGE ? 'house' : q === R.P.CHAPEL ? 'chapel' : q === R.P.GRAVEYARD ? 'grave' : q === R.P.ARCH ? 'arch' : q === R.P.BELL_TOWER ? 'bell' : q === R.P.GIANT_TREE ? 'deadtree' : null;
    if (k) things[k].push([i, j]);
  }
  // names: short and eerie, from the seed
  const PRE = ['Ash', 'Bell', 'Grey', 'Wither', 'Candle', 'Raven', 'Mourn', 'Gloam', 'Thorn', 'Dusk', 'Pale', 'Still', 'Crow', 'Wick', 'Barrow', 'Moth', 'Fern', 'Marrow', 'Elder', 'Owl', 'Black', 'Lantern', 'Salt', 'Sorrow', 'Briar', 'Winter', 'Frost', 'Tallow', 'Rook', 'Ember', 'Hazel', 'Rush', 'Cold', 'Nettle', 'Yew', 'Silver'];
  const SUF = ['mere', 'grove', ' Hill', 'moor', 'fen', 'wick', 'stead', 'ford', 'dell', 'hythe', 'holm', 'reach'];
  // names go in front of a public vote: re-roll anything that reads as rude (English or Indonesian)
  const RUDE = /end|cock|tit|ass|bum|willy|knob|dick|fanny|wank|twat|prick|piss|shit|fuk|fuck|cum|anal|nob|bellend|kontol|memek|anjing|babi|bangsat|tai|ngentot|pantat|tetek|peler|jembut|coli|bego|goblok/;
  // villages take their first word from a seeded deck, so none repeats before all 36 are used, and no name is used twice
  const deck = PRE.map((p, k) => [R.u01(k, 3, 72), p]).sort((a, b) => a[0] - b[0]).map(v => v[1]), used = new Set(); let nth = 0;
  const vname = (i, j) => { const p = deck[nth++ % deck.length]; for (let r = 0; ; r++) { const n = p + SUF[Math.floor(R.u01(i, j, 61 + r) * SUF.length)]; if (r > 60 || !used.has(n) && !RUDE.test(n.toLowerCase().replace(/\s/g, '')) && !p.toLowerCase().endsWith(n.slice(p.length).trim().toLowerCase())) { used.add(n); return n; } } };
  // the nine squares first: they are always named on the map
  const names = R.SQUARES.map(s => ({ i: s.x / 25 - 0.5, j: s.y / 25 - 0.5, s: s.name, v: 0, sq: 1 }));
  for (let gy = 0; gy < R.GN; gy++) for (let gx = 0; gx < R.GN; gx++) if (MAP.feat[gy * R.GN + gx] === R.F.VILLAGE) { const [i, j] = MAP.sites[gy * R.GN + gx]; names.push({ i, j, gx, gy, s: vname(gx, gy), v: 1 }); }
  for (const [i, j] of things.bell) { let r = 0, n; do n = PRE[Math.floor(R.u01(i, j, 70 + r++) * PRE.length)] + ' Bell'; while (RUDE.test(n.toLowerCase().replace(/\s/g, '')) && r < 20); names.push({ i, j, s: n, v: 0 }); }
  for (const [i, j] of things.deadtree) names.push({ i, j, s: 'the ' + ['Hanged', 'Weeping', 'Crooked', 'Widow', 'Old'][Math.floor(R.u01(i, j, 71) * 5)] + ' Tree', v: 0 });
  return { dens, things, names, lv: [] };
})();
VILLAGES = WMAP.names.filter(n => n.v);
const onFest = (i, j) => R.PLAZAS.lines.some(l => Math.abs(i + 0.5 - l / 25) < 2 || Math.abs(j + 0.5 - l / 25) < 2);
function bakeLevel(a) {
  if (WMAP.lv[a]) return WMAP.lv[a];
  const N = R.N, W = Math.ceil(800 * a) + 2, H = Math.ceil(400 * a) + 2;
  const col = new Uint8ClampedArray(W * H * 4), dim = new Uint8ClampedArray(W * H * 4), fi = new Float32Array(W * H).fill(-1), fj = new Float32Array(W * H);
  const kindAt = (i, j) => i < 0 || j < 0 || i >= N || j >= N ? -1 : MAP.kind[j * N + i];
  for (let Y = 0; Y < H; Y++) for (let X = 0; X < W; X++) {
    const u = (X - 400 * a) / a, v = 2 * Y / a, ci = (u + v) / 2, cj = (v - u) / 2;
    if (ci < 0 || cj < 0 || ci >= N || cj >= N) continue;
    const i = ci | 0, j = cj | 0, p = j * N + i, k = MAP.kind[p], o = (Y * W + X) * 4, b = B4(X, Y), h = hash2(X, Y);
    let c;
    if (k === R.K.WATER) {
      const shore = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([di, dj]) => { const q = kindAt(i + di, j + dj); return q >= 0 && q !== R.K.WATER && q !== R.K.BRIDGE; });
      c = shore ? [74, 118, 178] : h < 0.025 ? [170, 205, 245] : (X + 2 * Y) % 7 === 0 ? [52, 92, 156] : [36, 66, 124];
    } else if (k === R.K.BRIDGE) c = [168, 116, 70];
    else if (MAP.zone[p] >= 2 || onFest(i, j) && k === R.K.ROAD) c = b < 0.4 ? [238, 196, 128] : [206, 158, 98]; // the squares and the festival road between them
    else if (k === R.K.ROAD || k === R.K.PLAZA || k === R.K.RUNE) c = (X & 1) === 0 && (Y & 1) === 0 && h < 0.5 ? [214, 158, 96] : [124, 92, 66]; // a warm path, lightly flecked
    else if (MAP.solid[p]) c = [120, 84, 70];
    else {
      const base = k === R.K.MEADOW ? [62, 96, 64] : k === R.K.RUIN ? [86, 90, 118] : k === R.K.GRAVE ? [92, 70, 98] : k === R.K.MIST ? [64, 80, 116] : [44, 74, 54];
      const d = WMAP.dens[p];
      if (d > 0.18 + b * 0.25) c = (X + Y * 3) % 5 === 0 || h < 0.06 ? [52, 92, 62] : [20, 44, 34];   // forest canopy
      else c = b < 0.12 ? base.map(v => v + 14) : base;
    }
    col[o] = c[0]; col[o + 1] = c[1]; col[o + 2] = c[2]; col[o + 3] = 255;
    const g = c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11, fog = b < 0.125 && h < 0.5;
    const m = (v, k) => (g * 0.6 + v * 0.4) * k; // fogged: mostly grey, a little of the land's hue so forest, water and road still read
    dim[o] = fog ? 44 : m(c[0], 0.38) + 8; dim[o + 1] = fog ? 52 : m(c[1], 0.42) + 11; dim[o + 2] = fog ? 86 : m(c[2], 0.52) + 24; dim[o + 3] = 255;
    fi[Y * W + X] = ci; fj[Y * W + X] = cj;
  }
  const c = cnv(W, H);
  return (WMAP.lv[a] = { a, W, H, col, dim, fi, fj, c, g: c.getContext('2d'), img: new ImageData(W, H), gen: -1 });
}
// ink the explored part: colour where the (bilinear, dithered) explored amount beats the Bayer threshold
function inkLevel(L) {
  if (L.gen === G.seenGen) return;
  L.gen = G.seenGen;
  const N = R.N, s = (i, j) => i < 0 || j < 0 || i >= N || j >= N ? 0 : SEEN[j * N + i], d = L.img.data;
  for (let Y = 0, q = 0; Y < L.H; Y++) for (let X = 0; X < L.W; X++, q++) {
    const o = q * 4, ci = L.fi[q] - 0.5, cj = L.fj[q] - 0.5;
    if (ci < -1) { d[o + 3] = 0; continue; }
    const i = Math.floor(ci), j = Math.floor(cj), u = ci - i, v = cj - j;
    const e = s(i, j) * (1 - u) * (1 - v) + s(i + 1, j) * u * (1 - v) + s(i, j + 1) * (1 - u) * v + s(i + 1, j + 1) * u * v;
    const src = e > B4(X, Y) * 0.9 + 0.05 ? L.col : L.dim;
    d[o] = src[o]; d[o + 1] = src[o + 1]; d[o + 2] = src[o + 2]; d[o + 3] = 255;
  }
  L.g.putImageData(L.img, 0, 0);
}
// tiny glyphs, one string per row ('.' = clear)
const GLYPH = {
  house: ['.r.', 'rrr', 'bwb'], chapel: ['..s..', '.sss.', 's.s.s', 'sssss'], grave: ['.+.+.', '+++++', '.+.+.'], arch: ['sss', 's.s', 's.s'],
  bell: ['.s.', 'sys', 's.s', 'sss', 'sss'], deadtree: ['b.b.b', '.bbb.', '..b..', '..b..'], brazier: ['.y.', 'yoy', '.s.'],
};
// one per square, bigger and brighter than the rest
const SQGLYPH = { bell: 'sqBell', market: 'sqMarket', graves: 'sqGraves', tree: 'sqTree', crown: 'sqCrown', chapel: 'sqChapel', wells: 'sqWells', arches: 'sqArch', stones: 'sqStones' };
Object.assign(GLYPH, {
  sqBell: ['...w...', '..www..', '..wyw..', '..www..', '..w.w..', '.wwwww.'], sqMarket: ['.ooooo.', 'oyoyoyo', 'w.....w', 'w.yyy.w', 'wwwwwww'],
  sqGraves: ['...w...', '..www..', 'w..w..w', 'ww.w.ww', 'w..w..w'], sqTree: ['w..w..w', '.w.w.w.', '..www..', '...w...', '...w...', '..www..'],
  sqCrown: ['y..y..y', 'yy.y.yy', 'yyyyyyy', 'yoyoyoy', 'yyyyyyy'], sqChapel: ['...o...', '..www..', '.wwwww.', 'ww.o.ww', 'ww.o.ww'],
  sqWells: ['..www..', '.w...w.', '.wwwww.', 'ww.w.ww', 'wwwwwww'], sqArch: ['.wwwww.', 'ww...ww', 'w.....w', 'w..y..w', 'w.yyy.w'],
  sqStones: ['...w...', '.w...w.', 'w..y..w', '.w...w.', '...w...'],
});
const GCOL = { r: '#9a5e4a', b: '#5a3a3a', w: '#fae284', s: '#9aa0c0', y: '#f5b83b', o: '#fae284', '+': '#a49ab8' };
function glyph(k, x, y) { const g = GLYPH[k], h = g.length, w = g[0].length; for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) { const ch = g[r][c]; if (ch !== '.') px(x - (w >> 1) + c, y - h + 1 + r, GCOL[ch]); } }
const TINTED = new Map();
function iconTint(k, col) { const key = k + col; if (!TINTED.has(key)) { const im = IMG[k], c = cnv(im.width, im.height), x = c.getContext('2d'); x.drawImage(im, 0, 0); x.globalCompositeOperation = 'source-atop'; x.globalAlpha = 0.55; x.fillStyle = col; x.fillRect(0, 0, c.width, c.height); TINTED.set(key, c); } return TINTED.get(key); }
const GREY = new Map();
function greyed(k) { if (!GREY.has(k)) { const im = IMG[k], c = cnv(im.width, im.height), x = c.getContext('2d'); x.drawImage(im, 0, 0); const d = x.getImageData(0, 0, c.width, c.height); for (let p = 0; p < d.data.length; p += 4) { const g = (d.data[p] * 0.3 + d.data[p + 1] * 0.59 + d.data[p + 2] * 0.11) * 0.35; d.data[p] = g + 8; d.data[p + 1] = g + 10; d.data[p + 2] = g + 22; } x.putImageData(d, 0, 0); GREY.set(k, c); } return GREY.get(k); }
const VIGC = new Map();
function mapVignette(w, h) {
  const key = w + 'x' + h; if (VIGC.has(key)) return VIGC.get(key);
  const c = cnv(w, h), x = c.getContext('2d'), d = x.createImageData(w, h);
  for (let y = 0; y < h; y++) for (let X = 0; X < w; X++) { const e = Math.hypot((X - w / 2) / (w / 2), (y - h / 2) / (h / 2)); if (e > 0.82 + B4(X, y) * 0.32) { const o = (y * w + X) * 4; d.data[o] = 5; d.data[o + 1] = 7; d.data[o + 2] = 15; d.data[o + 3] = 255; } }
  x.putImageData(d, 0, 0); VIGC.set(key, c); return c;
}
function mapZoom(dz) { G.mapZ = clamp((G.mapZ || 0) + dz, 0, MAPZ.length - 1); }
const SPIRITS = ['common', 'uncommon', 'rare', 'epic', 'legendary', 'mythic'];
function drawMap(now) {
  const t = now / 1000, boardW = 148, w = gw - 12, h = gh - 12, x0 = 6, y0 = 6;
  UI.panel(bx, x0, y0, w, h);
  const mx0 = x0 + 8, my0 = y0 + 16, mw = narrow ? w - 16 : w - boardW - 20, mh = narrow ? Math.round(h * 0.52) : h - 34; G.mapBox = [mx0, my0, mw, mh];
  const z = G.mapZ || 0, last = z === MAPZ.length - 1, fit = Math.min((mw - 8) / 802, (mh - 8) / 402); // the valley diamond fills the panel (density varies, drawn at 1x)
  const [ta, sc] = last ? [fit, 1] : MAPZ[z], L = bakeLevel(ta), a = ta * sc; inkLevel(L);
  UI.text(bx, 'the valley', mx0, y0 + 6, '#bcd4ff');
  UI.text(bx, TOUCH ? 'tap the map to zoom' : `[+][-] zoom`, mx0 + mw, y0 + 6, UI.DIM, { align: 1 });
  px(mx0, my0, '#0a1026', mw, mh);
  // camera: you at the centre, clamped so the valley stays on screen; the whole valley is centred
  const toT = (wx, wy) => { const i = wx / 25, j = wy / 25; return [(i - j) * a + 400 * a, (i + j) * a / 2]; };
  const [tx, ty] = toT(G.me.x, G.me.y).map(v => v / sc);
  const cam = (c, size, view) => size <= view ? size / 2 : clamp(c, view / 2, size - view / 2);
  const camX = Math.round(cam(tx * sc, L.W * sc, mw)), camY = Math.round(cam(ty * sc, L.H * sc, mh));
  const ox = mx0 + Math.round(mw / 2) - camX, oy = my0 + Math.round(mh / 2) - camY;
  const at = (wx, wy) => { const [X, Y] = toT(wx, wy); return [Math.round(ox + X), Math.round(oy + Y)]; };
  const atT = (i, j) => [Math.round(ox + (i - j) * a + 400 * a), Math.round(oy + (i + j) * a / 2)];
  const inMap = (x, y, m = 2) => x >= mx0 + m && x < mx0 + mw - m && y >= my0 + m && y < my0 + mh - m;
  bx.save(); bx.beginPath(); bx.rect(mx0, my0, mw, mh); bx.clip();
  bx.drawImage(L.c, ox, oy, L.W * sc, L.H * sc);
  // villages, landmarks, braziers
  const T = WMAP.things;
  if (a >= 2) { for (const [i, j] of T.house) { const [x, y] = atT(i + 0.5, j + 0.5); if (inMap(x, y)) glyph('house', x, y); } for (const k of ['chapel', 'grave', 'arch']) for (const [i, j] of T[k]) { const [x, y] = atT(i + 0.5, j + 0.5); if (inMap(x, y)) glyph(k, x, y); } }
  else for (const n of WMAP.names) if (n.v) { const [x, y] = atT(n.i + 0.5, n.j + 0.5); if (inMap(x, y) && (!last || SEEN[n.j * R.N + n.i])) { if (last) glyph('house', x, y); else { glyph('house', x - 2, y); glyph('house', x + 2, y - 1); } } }
  if (a >= 1) for (const k of ['bell', 'deadtree']) for (const [i, j] of T[k]) { const [x, y] = atT(i + 0.5, j + 0.5); if (inMap(x, y)) glyph(k, x, y); }
  if (!last) for (const [i, j] of MAP.sites) { const [x, y] = atT(i + 0.5, j + 0.5); if (inMap(x, y)) glyph('brazier', x, y); }
  for (const s of R.SQUARES) { const [x, y] = at(s.x, s.y); if (inMap(x, y)) glyph(SQGLYPH[s.look], x, y + 1); }
  // beacons in team colours, the next spot's lantern trail, the Great Spirit's beam, pings, you
  for (const b of st.beacons.values()) { const [x, y] = at(b.x, b.y); if (inMap(x, y)) { if (a >= 2) bx.drawImage(iconTint('ui/icon-beacon', TCOL[b.team]), x - 12, y - 18); else { px(x - 2, y - 2, UI.INK, 5, 5); px(x - 1, y - 1, TCOL[b.team], 3, 3); } } }
  if (st.trail && G.tick < st.trail.tick) {
    const [x, y] = at(st.trail.x, st.trail.y), on = Math.floor(now / 250) % 2;
    if (G.hot) { const [hx, hy] = at(G.hot.x, G.hot.y), n = Math.max(1, Math.round(Math.hypot(x - hx, y - hy) / 3)); for (let s = 1; s < n; s++) if ((s + Math.floor(now / 120)) % 3 === 0) { const qx = Math.round(hx + (x - hx) * s / n), qy = Math.round(hy + (y - hy) * s / n); if (inMap(qx, qy)) px(qx, qy, '#fae284'); } }
    if (inMap(x, y)) { if (on) bx.drawImage(IMG['ui/icon-lantern'], x - 12, y - 16); else px(x - 1, y - 1, '#fae284', 3, 3); }
  }
  if (G.hot) {
    const [x, y] = at(G.hot.x, G.hot.y);
    if (inMap(x, y, -40)) {
      for (let yy = Math.max(my0, y - 40); yy < y; yy++) { const f = (y - yy) / 40; px(x, yy, '#ffffff'); if (B4(x, yy) > f) { px(x - 1, yy, '#bcd4ff'); px(x + 1, yy, '#bcd4ff'); } }
      const r = 3 + (t * 6) % 7; bx.globalAlpha = 1 - (r - 3) / 7; pxCircle(x, y, r, '#bcd4ff', 1); bx.globalAlpha = 1;
      glyph('brazier', x, y); px(x - 1, y - 1, '#ffffff', 3, 3);
    }
  }
  for (const p of G.pings) { const [x, y] = at(p.x, p.y); if (inMap(x, y)) bx.drawImage(p.kind ? iconTint('ui/icon-ping', '#ff5a6a') : IMG['ui/icon-ping'], x - 12, y - 20); }
  { const [x, y] = at(G.me.x, G.me.y), an = G.me.ang ?? Math.PI / 2; pxCircle(x, y, 6 + Math.round(Math.sin(t * 4)), '#ffffff', 1); pxArrow(x, y, Math.atan2(Math.sin(an) / 2, Math.cos(an)), 4, '#ffffff'); }
  bx.drawImage(mapVignette(mw, mh), mx0, my0);
  // names: villages always, landmarks when zoomed in; no overlaps
  const taken = [], shown = new Set(); { const [x, y] = at(G.me.x, G.me.y); taken.push([x - 8, y - 8, 16, 16]); }
  for (const n of WMAP.names) {
    if (!n.sq && !n.v && a < 2) continue;
    if (last && !n.sq && !SEEN[n.j * R.N + n.i]) continue; // the whole valley: the squares, and villages you have been to
    const [x, y] = atT(n.i + 0.5, n.j + 0.5), tw = UI.textW(n.s), r = [x - tw / 2 - 6, y, tw + 12, 11];
    if (!inMap(r[0], y, 8) || !inMap(r[0] + r[2], y + 8, 8) || taken.some((q, k) => !(n.sq && k === 0) && r[0] < q[0] + q[2] && q[0] < r[0] + r[2] && r[1] < q[1] + q[3] && q[1] < r[1] + r[3])) continue;
    if (shown.has(n.s)) continue; shown.add(n.s);
    taken.push(r); UI.text(bx, n.s, x, y + 3, n.sq ? '#fae284' : n.v ? '#e8d2a8' : '#a8b0d8', { align: 0.5 });
    if (n.v) { const c = RCOL[R.villageWant(n.gx, n.gy, st.night)], qx = Math.round(x - tw / 2 - 5), qy = y + 5; px(qx, qy - 2, UI.INK, 5, 5); px(qx + 1, qy - 1, c, 3, 3); }
  }
  bx.restore();
  // compass rose: world north is up-right on this map
  { const cx = mx0 + mw - 14, cy = my0 + 14, dirs = [[1, -0.5, '#fae284'], [1, 0.5, '#8e93b3'], [-1, 0.5, '#8e93b3'], [-1, -0.5, '#8e93b3']];
    for (const [dx, dy, c] of dirs) for (let s = 1; s <= 6; s++) px(cx + Math.round(dx * s), cy + Math.round(dy * s), c);
    px(cx - 1, cy - 1, '#dfe6ff', 3, 3); UI.text(bx, 'n', cx + 8, cy - 9, '#fae284'); }
  // legend strip
  if (!narrow) { let lx = mx0 + 2; const ly = my0 + mh + 9;
    const item = (draw, s) => { draw(lx + 3, ly + 4); lx += 9; lx += UI.text(bx, s, lx, ly, UI.DIM) + 8; };
    item((x, y) => glyph('brazier', x, y), 'brazier'); item((x, y) => { px(x - 2, y - 4, UI.INK, 5, 5); px(x - 1, y - 3, TCOL[0], 3, 3); }, 'beacon');
    item((x, y) => glyph('house', x, y), 'village'); item((x, y) => glyph('bell', x, y), 'landmark');
    item((x, y) => { px(x, y - 6, '#ffffff', 1, 5); px(x - 1, y - 2, '#bcd4ff', 3, 3); }, 'great spirit'); item((x, y) => pxArrow(x, y - 2, 0, 3, '#ffffff'), 'you'); }
  // right: teams, tonight's best, your journal
  const rx = narrow ? x0 + 10 : x0 + w - boardW - 6, rw = narrow ? w - 20 : boardW - 4, right = rx + rw;
  let y = narrow ? my0 + mh + 8 : y0 + 6;
  icon('moon', rx - 2, y - 3); UI.text(bx, `${fmtTime(Math.max(0, st.dawnTick - G.tick) / 20)} to dawn`, rx + 18, y, '#e8ecff'); y += 13;
  const counts = [0, 0, 0]; for (const b of st.beacons.values()) counts[b.team]++;
  const order = [0, 1, 2].sort((p, q) => counts[q] - counts[p] || st.share[q] - st.share[p]);
  UI.text(bx, 'teams', rx, y, '#bcd4ff'); UI.text(bx, 'beacons  spirit', right, y, UI.DIM, { align: 1 }); y += 10;
  order.forEach((tm, n) => {
    if (n === 0 && (counts[tm] || st.share[tm])) bx.drawImage(IMG['ui/icon-crown'], rx - 6, y - 7);
    px(rx + 10, y + 1, TCOL[tm], 4, 4); UI.text(bx, TNAME[tm], rx + 17, y, TCOL[tm]);
    UI.text(bx, String(counts[tm]), right - 46, y, TCOL[tm], { align: 1 }); UI.text(bx, String(st.share[tm]), right, y, '#fae284', { align: 1 }); y += 10;
  });
  y += 4; UI.text(bx, 'tonight', rx, y, '#bcd4ff'); UI.text(bx, 'banked', right, y, UI.DIM, { align: 1 }); y += 10;
  const rows = G.board.slice(0, 10).map((r, i) => [r, i + 1]), mi = G.board.findIndex(r => r.id === G.id);
  if (mi >= 10) rows.push([G.board[mi], mi + 1]);
  for (const [r, rank] of rows) {
    const me = r.id === G.id;
    if (me) px(rx - 2, y - 2, '#253868', rw + 4, 9);
    UI.text(bx, String(rank), rx + 8, y, UI.DIM, { align: 1 }); px(rx + 12, y + 1, TCOL[r.team] || '#888', 3, 3);
    UI.text(bx, String(r.name).slice(0, 14), rx + 18, y, me ? '#ffffff' : '#cfd6f0'); UI.text(bx, String(r.banked), right, y, '#fae284', { align: 1 }); y += 8;
  }
  y += 5; UI.text(bx, `journal ${G.journal.filter(n => n).length}/6`, rx, y, '#bcd4ff');
  UI.text(bx, TOUCH ? 'tap here to close' : `[${keyName(KEYS.map)}] close`, right, y, UI.DIM, { align: 1 }); y += 9;
  { const ws = SPIRITS.map(s => M['spirit/' + s].w), gap = Math.max(0, Math.floor((rw - ws.reduce((p, q) => p + q, 0)) / 5)), base = Math.min(y + 30, y0 + h - 8);
    let sx = rx; SPIRITS.forEach((s, i) => { const k = 'spirit/' + s, mf = M[k]; bx.drawImage(G.journal[i] ? IMG[k] : greyed(k), sx, base - mf.h); sx += mf.w + gap; }); }
}
// keys (Esc): arrows select, Enter or click rebinds, R resets
function drawKeysPanel(now) {
  const w = 230, h = 30 + ACTIONS.length * 11 + 16, x0 = Math.round((gw - w) / 2), y0 = Math.max(4, Math.round((gh - h) / 2));
  UI.panel(bx, x0, y0, w, h);
  UI.text(bx, 'keys', x0 + 10, y0 + 7, '#bcd4ff');
  G.keyRows = [];
  ACTIONS.forEach(([a, label], i) => {
    const y = y0 + 20 + i * 11, sel = i === G.keySel;
    if (sel) px(x0 + 6, y - 2, '#253868', w - 12, 10);
    UI.text(bx, label.replace(/\s*\(.*\)/, ''), x0 + 12, y, sel ? '#ffffff' : '#cfd6f0');
    if (rebinding === a) UI.text(bx, Math.floor(now / 300) % 2 ? 'press a key' : '', x0 + w - 12, y, '#fae284', { align: 1 });
    else { const kn = keyName(KEYS[a]); UI.keycap(bx, kn, x0 + w - 12 - UI.textW(kn) - 4, y - 2); }
    G.keyRows.push({ x: x0 + 6, y: y - 2, w: w - 12 });
  });
  UI.text(bx, '[up][down] select [enter] rebind [r] reset', x0 + w / 2, y0 + h - 14, UI.DIM, { align: 0.5 });
}
// start: type your name on the canvas
function drawStart(now) {
  bx.fillStyle = 'rgba(5,7,15,0.22)'; bx.fillRect(0, 0, gw, gh);
  const w = 210, h = 60, x0 = Math.round((gw - w) / 2), y0 = narrow ? Math.round(gh * 0.62) : gh - h - 22; G.nameBox = [x0, y0, w, 38]; G.goBox = [x0, y0 + 38, w, 24];
  scrim(0, 0, gw, 62);
  if (G.demoCap) { const a = Math.min(1, (((now - G.demoT0) / 1000) % DEMO_LEN - G.demoCap[0]) * 3); bx.globalAlpha = Math.max(0, a); UI.text(bx, G.demoCap[1].toLowerCase(), gw / 2, 51, '#fae284', { align: 0.5 }); bx.globalAlpha = 1; }
  UI.text(bx, 'lantern wars', gw / 2, 10, '#f5b83b', { align: 0.5, k: 3 });
  UI.text(bx, narrow ? 'catch spirits. carry them home.' : 'catch spirits in the dark. carry them home.', gw / 2, 36, '#cfd6f0', { align: 0.5 });
  UI.panel(bx, x0, y0, w, h);
  if (G.connErr) { const w2 = UI.textW(G.connErr) + 16; UI.panel(bx, Math.round((gw - w2) / 2), y0 - 32, w2, 28); UI.text(bx, G.connErr, gw / 2, y0 - 21, '#ff8a8a', { align: 0.5 }); }
  if (G.ui === 'joining') { UI.text(bx, 'finding the valley' + '.'.repeat(Math.floor(now / 400) % 4), gw / 2, y0 + 26, '#fae284', { align: 0.5 }); return; }
  UI.text(bx, 'your name', x0 + 14, y0 + 12, UI.DIM);
  UI.plate(bx, x0 + 12, y0 + 21, w - 24, 13);
  const caret = Math.floor(now / 450) % 2 ? '_' : ' ';
  UI.text(bx, (G.typed || '') + caret, x0 + 16, y0 + 25, '#ffffff');
  UI.text(bx, (TOUCH ? '' : '[enter] ') + (G.connErr ? 'try again' : 'enter the night'), gw / 2, y0 + 48, '#fae284', { align: 0.5 });
  UI.text(bx, narrow ? 'catch on the beat. bank at braziers.' : TOUCH ? 'drag to walk. catch on the beat. bank at braziers.' : 'wasd walk. space catch on the beat. j hush. bank at braziers.', gw / 2, narrow ? y0 + h + 8 : gh - 14, UI.DIM, { align: 0.5 });
}
function joinNow() { const n = G.typed.replace(/[^A-Za-z0-9 _.-]/g, '').trim().slice(0, 16) || 'Wanderer'; store('lw.name', n); start(n); }
function startKey(e) {
  e.preventDefault();
  if (e.code === 'Enter') { joinNow(); return; }
  if (e.code === 'Backspace') G.typed = G.typed.slice(0, -1);
  else if (e.key.length === 1 && /[A-Za-z0-9 _.-]/.test(e.key) && G.typed.length < 16) G.typed += e.key;
}
function hud() {}
function banner(text, color, rank = 0, sub = '') { // dawn's result (2) outranks a new act or your team (1), which outrank the rest
  const now = performance.now(); if (G.banner && now - G.banner.t0 < 2600 && rank < G.banner.rank) return;
  G.banner = { s: text, c: color, t0: now, rank, sub };
}
function toast(text, color = '#e8ecff') { G.toasts = G.toasts.filter(x => x.s !== text); G.toasts.unshift({ s: text, c: color, t0: performance.now() }); }

// ------------------------------------------------------------------ start
G.typed = store('lw.name') || '';
if (params.has('autostart')) start(G.typed || 'Wanderer');
requestAnimationFrame(frameLoop);
loadSamples();
