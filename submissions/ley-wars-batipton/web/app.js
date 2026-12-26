// Ley Wars browser client. Speaks the core contract (docs/CORE.md) plus Ley
// Wars' spell extensions (0xA0+) over the challenge's WebSocket bridge, which
// hands us the plain frame stream: u16 len, u8 opcode, payload.

import { drawGround } from './ground.js?v=1';

// ------------------------------------------------------------ protocol
const C = { HELLO: 1, MOVE: 2, USE: 3, LAYER: 4, BOLT: 0xa0, WARD: 0xa1, DECOY: 0xa2, BLINK: 0xa3, PICK: 0xa4, ELEMENT: 0xa6 };
const S = { WELCOME: 0x81, STATE: 0x82, LEAVE: 0x83, INFO: 0x84, RESULT: 0x85, HOTSPOT: 0x86, TICK_END: 0x87, REJECT: 0x88,
  SELF: 0xa0, OFFER: 0xa1, SPELLS: 0xa2, FX: 0xa3, EVENT: 0xa4, FEED: 0xa6, WORLD: 0xa7 };
const EV = { KILLED: 1, DIED: 2, LEVEL: 3, ATTUNED: 4, REVIVED: 5 };
const K = { BOLT: 1, WARD: 2, DECOY: 3, IMPACT: 4, ARC: 5 };
// bolt elements (index = server element id; 0 = plain, cast by wizards who never chose)
const ELEMENTS = [
  { name: 'Plain', c: '#E8E4FF', glow: '#B49BFF' },
  { name: 'Fire', c: '#FFB347', glow: '#FF5A1F', hot: '#FFF2B0' },
  { name: 'Frost', c: '#BFF3FF', glow: '#5CC8FF', hot: '#FFFFFF' },
  { name: 'Storm', c: '#FFF27A', glow: '#9B8CFF', hot: '#FFFFFF' },
  { name: 'Arcane', c: '#E39BFF', glow: '#9B4DFF', hot: '#FFE6FF' },
];
let myElement = Number(localStorage.getItem('ley.element')) || 1;
const elemOf = new Map(); // wizard id -> element, learned from their bolts
const burning = new Map(); // wizard id -> ms the burn ends

// game numbers mirrored from crates/server/src/game.rs
const MAX_LEVEL = 10, XP_K = 100;
const PLANE_LEVEL = [1, 2, 4, 6];
const PLANES = [
  { name: 'Mortal', fog: [8, 16, 18], c: '#7CE0A3', bg: ['#0E1A1A', '#12262A'], line: 'rgba(124,224,163,.07)' },
  { name: 'Astral', fog: [10, 10, 34], c: '#8FD3FF', bg: ['#0E1030', '#1A1F52'], line: 'rgba(143,211,255,.09)' },
  { name: 'Shadow', fog: [4, 3, 8], c: '#B49BFF', bg: ['#07060E', '#141024'], line: 'rgba(180,155,255,.07)' },
  { name: 'Void', fog: [8, 1, 4], c: '#FF6B8B', bg: ['#120408', '#24070F'], line: 'rgba(255,107,139,.08)' },
];
const UPGRADES = [
  ['Searing Bolt', '+6 bolt damage'],
  ['Quickcast', 'Bolts recharge faster'],
  ['Swift Bolt', '+30% bolt speed and range'],
  ['Split Bolt', '+1 bolt per cast'],
  ['Bulwark Ward', 'Wider ward that lasts 2 s longer'],
  ['Mirror Decoy', '+1 decoy that lasts 2 s longer'],
  ['Bloom Decoy', 'Decoys burst when struck'],
  ['Phase Step', 'Plane Blink recharges 30% faster'],
  ['Vitality', '+25 max health'],
  ['Siphon', '+50% mana from hits and kills'],
  ['Ley Affinity', '+35% mana from the Nexus'],
];
// Wild Surge: the core USE roll (data/core.json odds), shown as a random magic effect
const SURGE = [
  { name: 'Sparkles', c: '#FFF3A8' },
  { name: 'Moth swarm', c: '#B8F2FF' },
  { name: 'Storm cloud', c: '#9FB4FF' },
  { name: 'Fireworks', c: '#FF9BE6' },
  { name: 'Dragon fire', c: '#FF8A3D' },
  { name: 'Meteor shower', c: '#FFD166' },
];
const REJECT = { 1: 'Not while you are a wisp', 2: 'Still recharging', 3: 'Not enough mana', 4: 'Your level has not opened that plane', 12: 'Slow down', 13: 'Aim somewhere else', 15: 'The surge needs a second', 16: 'Cannot shift here', 17: 'Blink first to attune to that plane' };
// robe colors by level 1..10
const ROBE = ['#6E7B8B', '#4C8DFF', '#3FC1C9', '#5BD17A', '#C9D14C', '#FFB347', '#FF7A59', '#FF4F8B', '#C04CFF', '#FFD700'];

const enc = new TextEncoder();
const dec = new TextDecoder();
class W {
  constructor(op) { this.b = []; this.op = op; }
  u8(v) { this.b.push(v & 255); return this; }
  u32(v) { this.b.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255); return this; }
  f32(v) { this.b.push(...new Uint8Array(new Float32Array([v]).buffer)); return this; }
  str(s) { const a = enc.encode(s).slice(0, 255); this.b.push(a.length, ...a); return this; }
  bytes() { const n = this.b.length + 1; return new Uint8Array([n & 255, n >> 8, this.op, ...this.b]); }
}
class R {
  constructor(dv, p, end) { this.dv = dv; this.p = p; this.end = end; }
  u8() { return this.dv.getUint8(this.p++); }
  u16() { const v = this.dv.getUint16(this.p, true); this.p += 2; return v; }
  u32() { const v = this.dv.getUint32(this.p, true); this.p += 4; return v; }
  u64() { const lo = this.dv.getUint32(this.p, true), hi = this.dv.getUint32(this.p + 4, true); this.p += 8; return hi * 4294967296 + lo; }
  f32() { const v = this.dv.getFloat32(this.p, true); this.p += 4; return v; }
  str() { const n = this.u8(); const s = dec.decode(new Uint8Array(this.dv.buffer, this.dv.byteOffset + this.p, n)); this.p += n; return s; }
}

// ------------------------------------------------------------ state
let ws = null, rx = new Uint8Array(0);
const me = { id: 0, x: 5000, y: 5000, rx: 5000, ry: 5000, flags: 0, layer: 0, name: '', tick: 0,
  hp: 100, maxHp: 100, mana: 30, xp: 0, level: 1, picks: 0, rdy: [0, 0, 0, 0], attune: 255, wispUntil: 0, surge: 0 };
const ents = new Map();         // id -> { x, y, rx, ry, flags, name, seen }
let spells = [], spellsAt = 0;  // latest S_SPELLS records
let nexus = { x: 5000, y: 5000, r: 200 }, nexusKnown = false;
let offer = { picks: 0, ids: [], ranks: new Array(UPGRADES.length).fill(0) };
let density = new Uint8Array(1024), online = 0;
let moveSeq = 0, useSeq = 0, layerSeq = 0, dir = [0, 0];
const keys = new Set();
let mouse = { x: 0, y: 0, down: false, right: false };
let lastBolt = 0, lastSurge = 0, blinkPending = -1;
const fx = [];
let shake = 0;

const $ = (s) => document.querySelector(s);
const canvas = $('#scene'), ctx = canvas.getContext('2d');
const mini = $('#minimap'), mctx = mini.getContext('2d');
let CW = 0, CH = 0, DPR = 1;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fl = { plane: (f) => f & 3, wisp: (f) => (f >> 2) & 1, level: (f) => ((f >> 3) & 15) + 1, hurt: (f) => f >> 7 };
const xpFor = (lv) => XP_K * (lv - 1) * (lv - 1);

function send(w) { if (ws && ws.readyState === 1) ws.send(w.bytes()); }

// ------------------------------------------------------------ connect
for (const b of document.querySelectorAll('#elements button')) {
  b.classList.toggle('on', Number(b.dataset.el) === myElement);
  b.addEventListener('click', () => {
    myElement = Number(b.dataset.el); localStorage.setItem('ley.element', myElement);
    for (const o of document.querySelectorAll('#elements button')) o.classList.toggle('on', o === b);
  });
}
$('#join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  connect($('#join-name').value.trim() || 'Wizard');
});
function connect(name) {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => send(new W(C.HELLO).str(name));
  ws.onmessage = (ev) => onBytes(new Uint8Array(ev.data));
  ws.onclose = () => banner('The ley line snapped. Reload to return.', '#FF6B8B', 1e9);
  $('#join').classList.add('hidden');
  $('#hud').classList.remove('hidden');
}
function onBytes(chunk) {
  const buf = new Uint8Array(rx.length + chunk.length);
  buf.set(rx); buf.set(chunk, rx.length);
  const dv = new DataView(buf.buffer);
  let p = 0;
  while (buf.length - p >= 2) {
    const len = dv.getUint16(p, true);
    if (buf.length - p - 2 < len) break;
    try { handle(buf[p + 2], new R(dv, p + 3, p + 2 + len)); } catch (e) { console.error('bad frame', buf[p + 2], e); }
    p += 2 + len;
  }
  rx = buf.slice(p);
}

// ------------------------------------------------------------ messages
function ent(id) {
  let e = ents.get(id);
  if (!e) { e = { id, x: NaN, y: NaN, rx: NaN, ry: NaN, flags: 0, name: '', hx: 1, hy: 0 }; ents.set(id, e); }
  return e;
}
function who(id) { return id === me.id ? me : ents.get(id); }

function handle(op, r) {
  switch (op) {
    case S.WELCOME: {
      me.id = r.u32(); me.tick = r.u32(); me.x = me.rx = r.f32(); me.y = me.ry = r.f32(); me.name = r.str();
      send(new W(C.ELEMENT).u8(myElement)); elemOf.set(me.id, myElement);
      $('#myname').textContent = me.name;
      sys(`Welcome, ${esc(me.name)}. Find the glowing Ley Nexus (the gold ring on your map) and drink its mana.`);
      break;
    }
    case S.STATE: {
      r.u32(); const n = r.u16();
      for (let i = 0; i < n; i++) {
        const e = ent(r.u32()); const x = r.f32(), y = r.f32(); e.flags = r.u8();
        if (Number.isNaN(e.rx)) { e.rx = x; e.ry = y; }
        const dx = x - e.x, dy = y - e.y;
        if (dx * dx + dy * dy > 0.01) { const l = Math.hypot(dx, dy); e.hx = dx / l; e.hy = dy / l; }
        e.x = x; e.y = y;
      }
      break;
    }
    case S.LEAVE: { r.u32(); const n = r.u16(); for (let i = 0; i < n; i++) ents.delete(r.u32()); break; }
    case S.INFO: { const e = ent(r.u32()); e.name = r.str(); break; }
    case S.RESULT: {
      r.u32(); const o = r.u16(); me.surge = r.u64();
      surgeFx(me.x, me.y, o, true);
      toast(`Wild Surge: ${SURGE[o].name}!`);
      break;
    }
    case S.HOTSPOT: {
      r.u32(); const x = r.f32(), y = r.f32(), rad = r.f32();
      const moved = nexusKnown && Math.hypot(x - nexus.x, y - nexus.y) > 1;
      nexusKnown = true;
      nexus = { x, y, r: rad };
      if (moved) banner('The Ley Nexus has jumped!', '#FFD166', 2500);
      break;
    }
    case S.TICK_END: {
      me.tick = r.u32(); r.u32(); me.x = r.f32(); me.y = r.f32(); me.flags = r.u8();
      const layer = r.u8();
      if (layer !== me.layer) { banner(`${PLANES[layer].name} plane`, PLANES[layer].c, 1200); addFx({ k: 'blink', x: me.x, y: me.y, c: PLANES[layer].c, t: 0, life: 600 }); }
      me.layer = layer;
      break;
    }
    case S.REJECT: {
      const rop = r.u8(), reason = r.u8();
      if (rop === C.LAYER && reason === 17 && blinkPending >= 0) { blinkPending = -1; break; }
      if (rop === C.BLINK) blinkPending = 1;
      if (rop === C.BOLT && reason === 2) break; // autofire racing the cooldown
      toast(REJECT[reason] || 'Not allowed');
      break;
    }
    case S.SELF: {
      me.hp = r.u16(); me.maxHp = r.u16(); me.mana = r.u32(); me.xp = r.u32(); me.level = r.u8(); me.picks = r.u8();
      for (let i = 0; i < 4; i++) me.rdy[i] = r.u32();
      me.attune = r.u8(); me.wispUntil = r.u32(); me.surge = r.u32();
      break;
    }
    case S.OFFER: {
      offer.picks = r.u8(); const n = r.u8(); offer.ids = [];
      for (let i = 0; i < n; i++) offer.ids.push(r.u8());
      const nu = r.u8(); for (let i = 0; i < nu; i++) offer.ranks[i] = r.u8();
      renderOffer();
      break;
    }
    case S.SPELLS: {
      const tick = r.u32(); const n = r.u16();
      if (tick !== spellsAt) { spells = []; spellsAt = tick; }
      for (let i = 0; i < n; i++) {
        const sp = { kind: r.u8(), extra: r.u8(), owner: r.u32(), x: r.f32(), y: r.f32(), a: r.f32() };
        if (sp.kind === K.IMPACT || sp.kind === K.ARC) { impactFx(sp); continue; }
        if (sp.kind === K.BOLT) { elemOf.set(sp.owner, sp.extra >> 2); boltTrail(sp); }
        spells.push(sp);
      }
      break;
    }
    case S.FX: {
      const n = r.u16();
      for (let i = 0; i < n; i++) {
        const id = r.u32(), surge = r.u8(), dmg = r.u8();
        const e = who(id); if (!e) continue;
        const ex = id === me.id ? me.x : e.x, ey = id === me.id ? me.y : e.y;
        if (surge && id !== me.id) surgeFx(ex, ey, surge - 1, false);
        if (dmg) { addFx({ k: 'dmg', x: ex, y: ey, n: dmg, t: 0, life: 900 }); if (id === me.id) shake = 8; }
      }
      break;
    }
    case S.EVENT: onEvent(r); break;
    case S.FEED: {
      const kind = r.u8(), id = r.u32(), name = r.str();
      if (kind === 1) feed(`<b>${esc(name)}</b> has been crowned Archmage!`, 'sys');
      break;
    }
    case S.WORLD: {
      r.u32(); online = r.u32();
      density = new Uint8Array(r.dv.buffer.slice(r.dv.byteOffset + r.p, r.dv.byteOffset + r.p + 1024));
      $('#online').textContent = `${online.toLocaleString()} wizards online`;
      break;
    }
  }
}

function onEvent(r) {
  const k = r.u8();
  if (k === EV.KILLED) {
    r.u32(); const name = r.str(), mana = r.u32();
    feed(`You vanquished <b>${esc(name)}</b> and took ${mana} mana`, 'kill');
    banner(`+${mana} mana`, '#5BC8FF', 1400);
  } else if (k === EV.DIED) {
    const kid = r.u32(), name = r.str(), lost = r.u32();
    feed(kid ? `<b>${esc(name)}</b> struck you down; ${lost} mana spilled to them` : `You fell; ${lost} mana spilled`, 'kill');
    banner('You are a wisp…', '#B49BFF', 2800);
    addFx({ k: 'burst', x: me.x, y: me.y, c: '#B49BFF', t: 0, life: 900 });
  } else if (k === EV.LEVEL) {
    const lv = r.u8();
    banner(lv >= MAX_LEVEL ? 'ARCHMAGE!' : `Level ${lv}!`, '#FFD166', 2200);
    addFx({ k: 'burst', x: me.x, y: me.y, c: '#FFD166', t: 0, life: 1200 });
    const opened = PLANE_LEVEL.indexOf(lv);
    if (opened > 0) feed(`The <b>${PLANES[opened].name}</b> plane opens to you. Press ${opened + 1} to blink there.`, 'sys');
  } else if (k === EV.ATTUNED) {
    const plane = r.u8();
    if (blinkPending === plane) blinkPending = -1;
  } else if (k === EV.REVIVED) {
    banner('Restored', '#7CE0A3', 1000);
  }
}

// ------------------------------------------------------------ input
function worldAt(sx, sy) { const s = scale(); return [me.rx + (sx - CW / 2) / s, me.ry + (sy - CH / 2) / s]; }
function updateMove() {
  let dx = 0, dy = 0;
  if (keys.has('w') || keys.has('arrowup')) dy -= 1;
  if (keys.has('s') || keys.has('arrowdown')) dy += 1;
  if (keys.has('a') || keys.has('arrowleft')) dx -= 1;
  if (keys.has('d') || keys.has('arrowright')) dx += 1;
  if (dx !== dir[0] || dy !== dir[1]) { dir = [dx, dy]; send(new W(C.MOVE).u32(++moveSeq).f32(dx).f32(dy)); }
}
function cast(op) { const [x, y] = worldAt(mouse.x, mouse.y); send(new W(op).f32(x).f32(y)); }
function blink(plane) {
  if (plane === me.layer) return;
  if (me.level < PLANE_LEVEL[plane]) return toast(`${PLANES[plane].name} opens at level ${PLANE_LEVEL[plane]}`);
  blinkPending = plane;
  // attune (extension), then shift (core LAYER): the server reads them in order
  send(new W(C.BLINK).u8(plane));
  send(new W(C.LAYER).u32(++layerSeq).u8(plane));
}
function surge() { const now = performance.now(); if (now - lastSurge < 1000) return; lastSurge = now; send(new W(C.USE).u32(++useSeq)); }
function pick(i) { if (offer.picks > 0 && i < offer.ids.length) send(new W(C.PICK).u8(i)); }

addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (k === ' ') { e.preventDefault(); surge(); return; }
  if (k === 'q') return cast(C.WARD);
  if (k === 'e') return cast(C.DECOY);
  if ('1234'.includes(k) && k.length === 1) return blink(+k - 1);
  if (k === 'z') return pick(0);
  if (k === 'x') return pick(1);
  if (k === 'c') return pick(2);
  keys.add(k); updateMove();
});
addEventListener('keyup', (e) => { keys.delete(e.key.toLowerCase()); updateMove(); });
addEventListener('blur', () => { keys.clear(); updateMove(); mouse.down = false; });
canvas.addEventListener('mousemove', (e) => { mouse.x = e.clientX; mouse.y = e.clientY; });
canvas.addEventListener('mousedown', (e) => {
  mouse.x = e.clientX; mouse.y = e.clientY;
  if (e.button === 2) cast(C.WARD); else { mouse.down = true; tryBolt(); }
});
addEventListener('mouseup', (e) => { if (e.button === 0) mouse.down = false; });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
function tryBolt() {
  const now = performance.now();
  if (now - lastBolt < 300 || me.tick < me.rdy[0]) return;
  lastBolt = now; cast(C.BOLT);
}

// ------------------------------------------------------------ HUD
function renderOffer() {
  const box = $('#offer');
  if (!offer.picks || !offer.ids.length) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  $('#offer-left').textContent = offer.picks > 1 ? `(${offer.picks} to choose)` : '';
  $('#cards').innerHTML = offer.ids.map((u, i) => `<button class="card" data-i="${i}"><kbd>${'ZXC'[i]}</kbd><b>${UPGRADES[u][0]}${offer.ranks[u] ? ' ' + 'I'.repeat(offer.ranks[u] + 1) : ''}</b><small>${UPGRADES[u][1]}</small></button>`).join('');
  box.querySelectorAll('.card').forEach((b) => b.addEventListener('click', () => pick(+b.dataset.i)));
}
$('#planes').innerHTML = PLANES.map((p, i) => `<div class="pl" style="--c:${p.c}" id="pl${i}"><b>${i + 1}</b>${p.name}</div>`).join('');
function hud() {
  const lv = me.level;
  $('#lvl').textContent = lv; $('#lvl').style.background = `radial-gradient(circle, ${ROBE[lv - 1]}, #241552)`;
  $('#plane').textContent = PLANES[me.layer].name; $('#plane').style.color = PLANES[me.layer].c;
  $('#hp-fill').style.width = `${(100 * me.hp / Math.max(1, me.maxHp)).toFixed(1)}%`;
  $('#hp-txt').textContent = me.wispUntil ? 'Wisp' : `${me.hp} / ${me.maxHp}`;
  const a = xpFor(lv), b = xpFor(lv + 1);
  $('#xp-fill').style.width = lv >= MAX_LEVEL ? '100%' : `${(100 * (me.xp - a) / (b - a)).toFixed(1)}%`;
  $('#xp-txt').textContent = lv >= MAX_LEVEL ? 'Archmage' : `Level ${lv} · ${me.xp - a} / ${b - a}`;
  $('#mana').textContent = me.mana.toLocaleString();
  $('#surge').textContent = me.surge.toLocaleString();
  const cds = [['bolt', 0, 8, 2], ['ward', 1, 100, 8], ['decoy', 2, 160, 6], ['blink', 3, 160, 5]];
  for (const [n, i, full, cost] of cds) {
    const left = Math.max(0, me.rdy[i] - me.tick);
    const el = $(`#sp-${n}`);
    el.querySelector('i').style.height = `${Math.min(100, 100 * left / full)}%`;
    el.classList.toggle('nomana', me.mana < cost || !!me.wispUntil);
  }
  for (let i = 0; i < 4; i++) {
    const el = $(`#pl${i}`);
    el.classList.toggle('on', me.layer === i);
    el.classList.toggle('locked', me.level < PLANE_LEVEL[i]);
  }
}

let toastT = 0, bannerT = 0;
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('show'), 1800); }
function banner(t, c, ms) { const el = $('#banner'); el.textContent = t; el.style.color = c; el.classList.add('show'); clearTimeout(bannerT); bannerT = setTimeout(() => el.classList.remove('show'), ms); }
function feed(html, cls = '') { const d = document.createElement('div'); d.className = cls; d.innerHTML = html; const f = $('#feed'); f.appendChild(d); while (f.children.length > 12) f.firstChild.remove(); }
function sys(html) { feed(html, 'sys'); }

// ------------------------------------------------------------ effects
// ------------------------------------------------------------ elemental bolts
function boltTrail(sp) {
  const el = sp.extra >> 2, E = ELEMENTS[el], plane = sp.extra & 3;
  if (plane !== me.layer || sightAlpha(sp.x, sp.y) <= 0) return;
  const back = (d) => [sp.x - Math.cos(sp.a) * d, sp.y - Math.sin(sp.a) * d];
  if (el === 1) for (let i = 0; i < 3; i++) { const [x, y] = back(Math.random() * 12); addFx({ k: 'mote', x, y, vx: (Math.random() - 0.5) * 14, vy: -12 - Math.random() * 18, c: Math.random() < 0.5 ? '#FF7A1F' : '#FFC24A', r: 1.6 + Math.random() * 1.6, life: 380 + Math.random() * 250 }); }
  else if (el === 2) for (let i = 0; i < 2; i++) { const [x, y] = back(Math.random() * 14); addFx({ k: 'mote', x: x + (Math.random() - 0.5) * 5, y: y + (Math.random() - 0.5) * 5, vx: 0, vy: 4, c: Math.random() < 0.5 ? '#FFFFFF' : '#9EE6FF', r: 1 + Math.random(), twinkle: true, life: 600 + Math.random() * 300 }); }
  else if (el === 3) { const [x, y] = back(16); addFx({ k: 'zap', x, y, x2: sp.x, y2: sp.y, c: E.c, w: 1.2, life: 160 }); }
  else if (el === 4) { const [x, y] = back(8); addFx({ k: 'rune', x, y, a: Math.random() * 6.28, c: E.c, life: 520 }); }
  else { const [x, y] = back(6); addFx({ k: 'mote', x, y, vx: 0, vy: 0, c: E.glow, r: 1.4, life: 250 }); }
}
const impactStats = { hit: 0, blocked: 0, arc: 0, burn: 0 };
function impactFx(sp) {
  impactStats[sp.kind === K.ARC ? 'arc' : sp.owner ? ((sp.extra >> 2) === 1 ? 'burn' : 'hit') : 'blocked']++;
  const el = sp.extra >> 2, E = ELEMENTS[el], plane = sp.extra & 3;
  if (plane !== me.layer) return;
  const { x, y } = sp;
  if (sp.kind === K.ARC) {
    const t = who(sp.owner); if (!t) return;
    const tx = sp.owner === me.id ? me.x : t.x, ty = sp.owner === me.id ? me.y : t.y;
    for (let i = 0; i < 3; i++) addFx({ k: 'zap', x, y: y - 6, x2: tx, y2: ty - 6, c: i ? E.glow : E.c, w: i ? 1 : 2.2, life: 260, delay: i * 50 });
    addFx({ k: 'ring', x: tx, y: ty, c: E.c, t: 0, life: 300 });
    return;
  }
  const hit = sp.owner !== 0;
  if (hit && el === 1) burning.set(sp.owner, performance.now() + 3000);
  const n = hit ? 14 : 8;
  for (let i = 0; i < n; i++) {
    const a = Math.random() * 6.28, v = 20 + Math.random() * (hit ? 60 : 35);
    if (el === 1) addFx({ k: 'mote', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 15, c: i % 3 ? '#FF8A2A' : '#FFE08A', r: 1.5 + Math.random() * 1.8, life: 450 + Math.random() * 300 });
    else if (el === 2) addFx({ k: 'shard', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, a, c: i % 2 ? '#DFFAFF' : '#7FD8FF', life: 500 + Math.random() * 250 });
    else if (el === 3) { if (i < 5) addFx({ k: 'zap', x, y, x2: x + Math.cos(a) * (12 + Math.random() * 14), y2: y + Math.sin(a) * (12 + Math.random() * 14), c: i % 2 ? E.c : E.glow, w: 1.4, life: 220 }); }
    else if (el === 4) { if (i < 6) addFx({ k: 'rune', x: x + Math.cos(a) * 6, y: y + Math.sin(a) * 6, vx: Math.cos(a) * v * 0.5, vy: Math.sin(a) * v * 0.5, a, c: E.c, life: 600 }); }
    else addFx({ k: 'mote', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, c: E.glow, r: 1.3, life: 350 });
  }
  addFx({ k: 'ring', x, y, c: E.glow, t: 0, life: hit ? 380 : 260, big: hit ? 0.45 : 0.25 });
}
function drawBolt(sp, t) {
  const el = sp.extra >> 2, E = ELEMENTS[el], plane = sp.extra & 3, same = plane === me.layer;
  ctx.save();
  ctx.globalAlpha = (same ? 1 : 0.25) * Math.max(0.15, sightAlpha(sp.x, sp.y));
  ctx.translate(sp.x, sp.y); ctx.rotate(sp.a);
  ctx.globalCompositeOperation = 'lighter';
  const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, 11);
  glow.addColorStop(0, E.glow + 'CC'); glow.addColorStop(1, E.glow + '00');
  ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(0, 0, 11, 0, 7); ctx.fill();
  if (el === 1) { // fireball: flickering teardrop
    const fl1 = 1 + Math.sin(t / 40 + sp.x) * 0.15;
    const g = ctx.createLinearGradient(-18 * fl1, 0, 5, 0);
    g.addColorStop(0, 'rgba(255,60,20,0)'); g.addColorStop(0.5, '#FF6A1F'); g.addColorStop(1, '#FFE08A');
    ctx.fillStyle = g; ctx.beginPath(); ctx.moveTo(5, 0); ctx.quadraticCurveTo(0, -5, -18 * fl1, 0); ctx.quadraticCurveTo(0, 5, 5, 0); ctx.fill();
    ctx.fillStyle = E.hot; ctx.beginPath(); ctx.arc(1.5, 0, 2.6, 0, 7); ctx.fill();
  } else if (el === 2) { // frost shard: crystal spear with a sparkle tail
    ctx.strokeStyle = 'rgba(160,230,255,.55)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(-16, 0); ctx.lineTo(-4, 0); ctx.stroke();
    ctx.fillStyle = '#DFFAFF'; ctx.strokeStyle = '#5CC8FF'; ctx.lineWidth = 0.8;
    ctx.beginPath(); ctx.moveTo(7, 0); ctx.lineTo(0, -3); ctx.lineTo(-6, 0); ctx.lineTo(0, 3); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.moveTo(7, 0); ctx.lineTo(1, -1); ctx.lineTo(1, 1); ctx.fill();
  } else if (el === 3) { // storm: jagged bolt redrawn every frame
    ctx.strokeStyle = E.c; ctx.lineWidth = 2; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(5, 0);
    for (let i = 1; i <= 5; i++) ctx.lineTo(5 - i * 4.5, (Math.random() - 0.5) * 7);
    ctx.stroke();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 0.8; ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(4, 0, 2.4, 0, 7); ctx.fill();
  } else if (el === 4) { // arcane: orb ringed by orbiting runes
    ctx.fillStyle = E.c; ctx.beginPath(); ctx.arc(0, 0, 3.6, 0, 7); ctx.fill();
    ctx.fillStyle = E.hot; ctx.beginPath(); ctx.arc(0.5, -0.5, 1.6, 0, 7); ctx.fill();
    ctx.strokeStyle = E.c + 'AA'; ctx.lineWidth = 0.8; ctx.beginPath(); ctx.arc(0, 0, 7, 0, 7); ctx.stroke();
    for (let i = 0; i < 3; i++) { const a = t / 150 + i * 2.09; ctx.fillStyle = E.hot; ctx.fillRect(Math.cos(a) * 7 - 1, Math.sin(a) * 7 - 1, 2, 2); }
  } else {
    ctx.strokeStyle = PLANES[plane].c; ctx.lineWidth = 3; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(-14, 0); ctx.lineTo(0, 0); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(0, 0, 2.6, 0, 7); ctx.fill();
  }
  ctx.restore();
}

function addFx(f) { f.t0 = performance.now(); fx.push(f); if (fx.length > 900) fx.shift(); }
function surgeFx(x, y, o, mine) {
  const n = [10, 14, 12, 26, 30, 60][o];
  const c = SURGE[o].c;
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, sp = (o >= 3 ? 40 : 18) + Math.random() * (o >= 3 ? 70 : 25);
    addFx({ k: 'spark', o, x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - (o === 1 ? 10 : 0), c: o === 3 ? `hsl(${Math.random() * 360},90%,70%)` : c, life: 700 + o * 250 + Math.random() * 400 });
  }
  if (o === 2) addFx({ k: 'cloud', x, y, life: 1800 });
  if (o >= 4) addFx({ k: 'ring', x, y, c, life: 1200, big: o === 5 ? 2.2 : 1.4 });
  if (o === 5) for (let i = 0; i < 14; i++) addFx({ k: 'meteor', x: x + (Math.random() - 0.5) * 220, y: y + (Math.random() - 0.5) * 220, life: 900 + Math.random() * 900, delay: Math.random() * 800 });
  if (mine && o >= 4) shake = 10;
}

// ------------------------------------------------------------ drawing
function resize() { DPR = Math.min(2, devicePixelRatio || 1); CW = innerWidth; CH = innerHeight; canvas.width = CW * DPR; canvas.height = CH * DPR; }
addEventListener('resize', resize); resize();
// The server shows you everyone within 150 units (and nobody past 155), so the
// camera frames that circle: the shorter screen side spans 2 x SIGHT_VIEW units,
// and past SIGHT the world fades into fog instead of wizards popping out.
const SIGHT = 150, SIGHT_VIEW = 158, FOG_FROM = 118;
function scale() { return Math.min(CW, CH) / (2 * SIGHT_VIEW); }
// wizards and decoys fade out near the edge of sight
function sightAlpha(x, y) { const d = Math.hypot(x - me.rx, y - me.ry); return Math.max(0, Math.min(1, (SIGHT + 2 - d) / 28)); }

function drawWizard(x, y, f, name, hx, isMe, t, ghost, el = 0, burnId = 0) {
  const lv = fl.level(f), wisp = fl.wisp(f), plane = fl.plane(f);
  const other = plane !== me.layer;
  const fade = isMe ? 1 : sightAlpha(x, y);
  if (fade <= 0) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.globalAlpha = (ghost ? 0.85 : other ? 0.28 : 1) * fade;
  if (wisp) {
    const g = ctx.createRadialGradient(0, -6, 0, 0, -6, 12);
    g.addColorStop(0, 'rgba(255,255,255,.95)'); g.addColorStop(0.4, PLANES[plane].c); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, -6 + Math.sin(t / 200) * 2, 12, 0, 7); ctx.fill();
    ctx.restore();
    return;
  }
  // aura grows with level
  if (lv >= 3) {
    const r = 9 + lv * 1.6 + Math.sin(t / 300 + x) * 1.5;
    const g = ctx.createRadialGradient(0, 0, 4, 0, 0, r);
    g.addColorStop(0, ROBE[lv - 1] + '66'); g.addColorStop(1, ROBE[lv - 1] + '00');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); ctx.fill();
  }
  // shadow
  ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.beginPath(); ctx.ellipse(0, 6, 7, 3, 0, 0, 7); ctx.fill();
  // robe
  ctx.fillStyle = ROBE[lv - 1];
  ctx.beginPath(); ctx.moveTo(-7, 6); ctx.quadraticCurveTo(-5, -6, 0, -8); ctx.quadraticCurveTo(5, -6, 7, 6); ctx.closePath(); ctx.fill();
  ctx.fillStyle = 'rgba(0,0,0,.18)'; ctx.fillRect(-1, -6, 2, 12);
  // face + hat
  ctx.fillStyle = '#F1D3B8'; ctx.beginPath(); ctx.arc(0, -10, 3.4, 0, 7); ctx.fill();
  if (lv >= MAX_LEVEL) {
    ctx.fillStyle = '#FFD700';
    ctx.beginPath(); ctx.moveTo(-5, -12); ctx.lineTo(-5, -17); ctx.lineTo(-2.5, -14.5); ctx.lineTo(0, -18.5); ctx.lineTo(2.5, -14.5); ctx.lineTo(5, -17); ctx.lineTo(5, -12); ctx.closePath(); ctx.fill();
  } else {
    ctx.fillStyle = ROBE[lv - 1];
    ctx.beginPath(); ctx.moveTo(-5.5, -12); ctx.lineTo(5.5, -12); ctx.lineTo(hx * 2, -21); ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.25)'; ctx.fillRect(-5.5, -12.8, 11, 1.4);
  }
  // staff orb
  ctx.strokeStyle = '#7A5A3A'; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.moveTo(hx * 8, 6); ctx.lineTo(hx * 8, -12); ctx.stroke();
  {
    const E = ELEMENTS[el], ox = hx * 8, oy = -13;
    if (el) {
      const g = ctx.createRadialGradient(ox, oy, 0, ox, oy, 6 + Math.sin(t / 180 + x) * 1);
      g.addColorStop(0, E.glow + 'AA'); g.addColorStop(1, E.glow + '00');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(ox, oy, 7, 0, 7); ctx.fill();
    }
    ctx.fillStyle = el ? E.c : PLANES[plane].c; ctx.beginPath(); ctx.arc(ox, oy, 2.2, 0, 7); ctx.fill();
  }
  if (burnId && (burning.get(burnId) || 0) > performance.now() && Math.random() < 0.5) {
    addFx({ k: 'mote', x: x + (Math.random() - 0.5) * 10, y: y - Math.random() * 12, vx: (Math.random() - 0.5) * 6, vy: -22 - Math.random() * 14, c: Math.random() < 0.5 ? '#FF6A1F' : '#FFC24A', r: 1.4 + Math.random(), life: 420 });
  }
  if (fl.hurt(f)) { ctx.strokeStyle = 'rgba(255,80,100,.8)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(0, -2, 11, 0, 7); ctx.stroke(); }
  ctx.globalAlpha = (other ? 0.4 : 1) * fade;
  ctx.font = '600 6px system-ui'; ctx.textAlign = 'center';
  ctx.fillStyle = isMe ? '#FFFFFF' : '#D8D0FF';
  ctx.fillText(`${name}${lv > 1 ? ' · ' + lv : ''}`, 0, -24);
  ctx.restore();
}

function draw(now) {
  const dt = Math.min(0.1, (now - (draw.last || now)) / 1000); draw.last = now;
  const k = 1 - Math.exp(-dt * 14);
  me.rx += (me.x - me.rx) * k; me.ry += (me.y - me.ry) * k;
  if (Math.hypot(me.x - me.rx, me.y - me.ry) > 60) { me.rx = me.x; me.ry = me.y; }
  for (const e of ents.values()) {
    if (Number.isNaN(e.x)) continue;
    e.rx += (e.x - e.rx) * k; e.ry += (e.y - e.ry) * k;
    if (Math.hypot(e.x - e.rx, e.y - e.ry) > 60) { e.rx = e.x; e.ry = e.y; }
  }
  if (mouse.down) tryBolt();

  const P = PLANES[me.layer];
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  const bg = ctx.createLinearGradient(0, 0, 0, CH); bg.addColorStop(0, P.bg[0]); bg.addColorStop(1, P.bg[1]);
  ctx.fillStyle = bg; ctx.fillRect(0, 0, CW, CH);
  const s = scale();
  const sx = shake ? (Math.random() - 0.5) * shake : 0, sy = shake ? (Math.random() - 0.5) * shake : 0;
  shake = Math.max(0, shake - dt * 30);
  ctx.translate(CW / 2 + sx, CH / 2 + sy); ctx.scale(s, s); ctx.translate(-me.rx, -me.ry);
  const vw = CW / s / 2 + 30, vh = CH / s / 2 + 30;

  // the land itself (paint only: the core map is open)
  drawGround(ctx, me.rx, me.ry, vw, vh, s * DPR, me.layer);
  // world edge
  ctx.strokeStyle = 'rgba(255,107,139,.6)'; ctx.lineWidth = 3; ctx.strokeRect(0, 0, 10000, 10000);

  // the Ley Nexus (it pours on the Mortal plane)
  const t = now;
  {
    const { x, y, r } = nexus;
    const mortal = me.layer === 0;
    const g = ctx.createRadialGradient(x, y, 10, x, y, r);
    g.addColorStop(0, mortal ? 'rgba(255,209,102,.28)' : 'rgba(255,209,102,.08)'); g.addColorStop(0.8, 'rgba(255,170,60,.08)'); g.addColorStop(1, 'rgba(255,170,60,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
    ctx.strokeStyle = `rgba(255,209,102,${mortal ? 0.7 : 0.25})`; ctx.lineWidth = 2;
    ctx.setLineDash([14, 10]); ctx.lineDashOffset = -t / 40; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.stroke(); ctx.setLineDash([]);
    for (let i = 0; i < 6; i++) {
      const a = t / 1500 + (i * Math.PI) / 3;
      ctx.fillStyle = 'rgba(255,230,150,.7)';
      ctx.beginPath(); ctx.arc(x + Math.cos(a) * r * 0.55, y + Math.sin(a) * r * 0.55, 3, 0, 7); ctx.fill();
    }
    ctx.fillStyle = 'rgba(255,240,190,.9)'; ctx.beginPath(); ctx.arc(x, y, 6 + Math.sin(t / 250) * 2, 0, 7); ctx.fill();
  }

  // wards: glowing barrier cells (25 x 25) that stop bolts on their plane
  for (const sp of spells) {
    if (sp.kind !== K.WARD) continue;
    const c = PLANES[sp.extra].c;
    ctx.save(); ctx.globalAlpha = sp.extra === me.layer ? 0.9 : 0.25;
    ctx.fillStyle = c + '40'; ctx.strokeStyle = c; ctx.lineWidth = 1.5;
    ctx.fillRect(sp.x - 12.5, sp.y - 12.5, 25, 25); ctx.strokeRect(sp.x - 11.5, sp.y - 11.5, 23, 23);
    ctx.font = '12px serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#fff'; ctx.globalAlpha *= 0.6 + 0.4 * Math.sin(t / 200 + sp.x);
    ctx.fillText('ᚱ', sp.x, sp.y + 4);
    ctx.restore();
  }

  // wizards, decoys (indistinguishable from the caster), y-sorted
  const list = [];
  for (const e of ents.values()) if (!Number.isNaN(e.rx)) list.push({ y: e.ry, x: e.rx, f: e.flags, name: e.name || '…', hx: e.hx, me: false, el: elemOf.get(e.id) || 0, id: e.id });
  for (const sp of spells) if (sp.kind === K.DECOY) {
    const o = who(sp.owner);
    list.push({ y: sp.y, x: sp.x, f: sp.extra, name: (o && o.name) || '…', hx: Math.cos(sp.a) >= 0 ? 1 : -1, me: false, ghost: false, el: elemOf.get(sp.owner) || 0 });
  }
  list.push({ y: me.ry, x: me.rx, f: me.flags, name: me.name, hx: Math.sign(worldAt(mouse.x, mouse.y)[0] - me.rx) || 1, me: true, el: myElement, id: me.id });
  list.sort((a, b) => a.y - b.y);
  for (const w of list) drawWizard(w.x, w.y, w.f, w.name, w.hx, w.me, t, w.ghost, w.el, w.id || 0);

  // bolts
  for (const sp of spells) if (sp.kind === K.BOLT) drawBolt(sp, t);

  // effects
  for (let i = fx.length - 1; i >= 0; i--) {
    const f = fx[i]; const age = now - f.t0 - (f.delay || 0);
    if (age > f.life) { fx.splice(i, 1); continue; }
    if (age < 0) continue;
    const u = age / f.life;
    ctx.save(); ctx.globalAlpha = 1 - u;
    if (f.k === 'spark') {
      const a = age / 1000;
      const x = f.x + f.vx * a, y = f.y + f.vy * a + (f.o === 3 ? 30 * a * a : 0);
      ctx.fillStyle = f.c;
      if (f.o === 1) { ctx.beginPath(); ctx.ellipse(x, y, 2.5, 1.2 + Math.abs(Math.sin(age / 60)) * 1.5, 0, 0, 7); ctx.fill(); }
      else { ctx.beginPath(); ctx.arc(x, y, f.o >= 3 ? 1.8 : 1.3, 0, 7); ctx.fill(); }
    } else if (f.k === 'cloud') {
      ctx.fillStyle = 'rgba(120,130,170,.8)';
      for (let j = 0; j < 4; j++) { ctx.beginPath(); ctx.arc(f.x - 12 + j * 8, f.y - 34 + (j % 2) * 3, 7, 0, 7); ctx.fill(); }
      if (Math.floor(age / 120) % 4 === 0) { ctx.strokeStyle = '#FFF6A0'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(f.x, f.y - 30); ctx.lineTo(f.x - 4, f.y - 18); ctx.lineTo(f.x + 2, f.y - 16); ctx.lineTo(f.x - 2, f.y - 4); ctx.stroke(); }
    } else if (f.k === 'ring' || f.k === 'burst' || f.k === 'blink') {
      ctx.strokeStyle = f.c; ctx.lineWidth = 3 * (1 - u);
      ctx.beginPath(); ctx.arc(f.x, f.y, 10 + u * 60 * (f.big || 1), 0, 7); ctx.stroke();
    } else if (f.k === 'meteor') {
      const y0 = f.y - 120 * (1 - u);
      ctx.strokeStyle = '#FFB347'; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.moveTo(f.x + 40 * (1 - u) + 12, y0 - 18); ctx.lineTo(f.x + 40 * (1 - u), y0); ctx.stroke();
    } else if (f.k === 'mote') {
      const a = age / 1000;
      ctx.globalCompositeOperation = 'lighter';
      if (f.twinkle) ctx.globalAlpha = (1 - u) * (0.5 + 0.5 * Math.sin(age / 50));
      ctx.fillStyle = f.c; ctx.beginPath(); ctx.arc(f.x + f.vx * a, f.y + f.vy * a, f.r * (1 - u * 0.6), 0, 7); ctx.fill();
    } else if (f.k === 'shard') {
      const a = age / 1000;
      ctx.translate(f.x + f.vx * a, f.y + f.vy * a + 40 * a * a); ctx.rotate(f.a + age / 120);
      ctx.fillStyle = f.c; ctx.beginPath(); ctx.moveTo(3, 0); ctx.lineTo(0, -1.2); ctx.lineTo(-3, 0); ctx.lineTo(0, 1.2); ctx.fill();
    } else if (f.k === 'zap') {
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = f.c; ctx.lineWidth = f.w; ctx.lineJoin = 'round';
      const dx = f.x2 - f.x, dy = f.y2 - f.y, len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len, segs = Math.max(3, Math.round(len / 7));
      ctx.beginPath(); ctx.moveTo(f.x, f.y);
      for (let k = 1; k < segs; k++) { const j = (Math.random() - 0.5) * 7; ctx.lineTo(f.x + dx * k / segs + nx * j, f.y + dy * k / segs + ny * j); }
      ctx.lineTo(f.x2, f.y2); ctx.stroke();
    } else if (f.k === 'rune') {
      const a = age / 1000;
      ctx.globalCompositeOperation = 'lighter';
      ctx.translate(f.x + (f.vx || 0) * a, f.y + (f.vy || 0) * a); ctx.rotate(f.a + age / 300);
      ctx.strokeStyle = f.c; ctx.lineWidth = 0.8; const r = 2.2 + u * 2;
      ctx.beginPath(); ctx.moveTo(0, -r); ctx.lineTo(r, 0); ctx.lineTo(0, r); ctx.lineTo(-r, 0); ctx.closePath(); ctx.stroke();
    } else if (f.k === 'dmg') {
      ctx.fillStyle = '#FF6B8B'; ctx.font = '800 9px system-ui'; ctx.textAlign = 'center';
      ctx.fillText(`-${f.n}`, f.x, f.y - 26 - u * 20);
    }
    ctx.restore();
  }

  // aim line
  if (!me.wispUntil) {
    const [ax, ay] = worldAt(mouse.x, mouse.y);
    ctx.strokeStyle = PLANES[me.layer].c + '55'; ctx.lineWidth = 1; ctx.setLineDash([3, 5]);
    ctx.beginPath(); ctx.moveTo(me.rx, me.ry); ctx.lineTo(ax, ay); ctx.stroke(); ctx.setLineDash([]);
  }

  // edge of sight: fog past the 150-unit circle the server shows you
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  {
    const fx0 = CW / 2, fy0 = CH / 2;
    const fog = ctx.createRadialGradient(fx0, fy0, FOG_FROM * s, fx0, fy0, (SIGHT + 6) * s);
    const [r0, g0, b0] = P.fog;
    fog.addColorStop(0, `rgba(${r0},${g0},${b0},0)`);
    fog.addColorStop(0.7, `rgba(${r0},${g0},${b0},.45)`);
    fog.addColorStop(1, `rgba(${r0},${g0},${b0},.82)`);
    ctx.fillStyle = fog; ctx.fillRect(0, 0, CW, CH);
  }

  // off-screen Nexus pointer
  const ndx = nexus.x - me.rx, ndy = nexus.y - me.ry, nd = Math.hypot(ndx, ndy);
  if (nd > SIGHT + nexus.r * 0.5) {
    const a = Math.atan2(ndy, ndx), R0 = Math.min(CW, CH) / 2 - 40;
    ctx.save(); ctx.translate(CW / 2 + Math.cos(a) * R0, CH / 2 + Math.sin(a) * R0); ctx.rotate(a);
    ctx.fillStyle = '#FFD166'; ctx.beginPath(); ctx.moveTo(12, 0); ctx.lineTo(-6, -8); ctx.lineTo(-6, 8); ctx.closePath(); ctx.fill();
    ctx.rotate(-a); ctx.font = '700 12px system-ui'; ctx.textAlign = 'center'; ctx.fillText(`Nexus ${Math.round(nd)}`, 0, 24);
    ctx.restore();
  }
  if (me.layer !== 0) { ctx.fillStyle = PLANES[me.layer].c + '14'; ctx.fillRect(0, 0, CW, CH); }

  drawMini();
  hud();
  // console handle for poking at the client
window.ley = { me, ents, get nexus() { return nexus; }, get spells() { return spells; }, impactStats, send, W, C };
requestAnimationFrame(draw);
}

function drawMini() {
  const W = mini.width, sc = W / 10000;
  mctx.fillStyle = '#120E28'; mctx.fillRect(0, 0, W, W);
  for (let i = 0; i < 1024; i++) {
    const d = density[i]; if (!d) continue;
    mctx.fillStyle = `rgba(180,155,255,${Math.min(0.9, 0.15 + d / 40)})`;
    mctx.fillRect((i % 32) * W / 32, Math.floor(i / 32) * W / 32, W / 32, W / 32);
  }
  mctx.strokeStyle = '#FFD166'; mctx.lineWidth = 2;
  mctx.beginPath(); mctx.arc(nexus.x * sc, nexus.y * sc, Math.max(4, nexus.r * sc), 0, 7); mctx.stroke();
  mctx.fillStyle = '#fff'; mctx.beginPath(); mctx.arc(me.x * sc, me.y * sc, 3, 0, 7); mctx.fill();
}

requestAnimationFrame(draw);
