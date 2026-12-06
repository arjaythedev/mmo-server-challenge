// Starfall Prospectors browser client. Speaks the challenge core (docs/CORE.md)
// plus Starfall's extensions over the WebSocket bridge (crates/bridge), which
// turns the UDP transport into a plain frame stream.
'use strict';

const OP = { HELLO: 1, MOVE: 2, USE: 3, LAYER: 4, CHAT: 0xa0 };
const S = { WELCOME: 0x81, STATE: 0x82, LEAVE: 0x83, INFO: 0x84, RESULT: 0x85, HOTSPOT: 0x86, TICK_END: 0x87, REJECT: 0x88,
  CHAT: 0xa0, FEED: 0xa1, BOARD: 0xa2 };
const GEMS = [
  { name: 'Quartz', color: '#d9d4cc', reward: 1 },
  { name: 'Amber', color: '#ffb547', reward: 5 },
  { name: 'Sapphire', color: '#4fa3ff', reward: 25 },
  { name: 'Ruby', color: '#ff4d6d', reward: 100 },
  { name: 'Starstone', color: '#ffe066', reward: 1000 },
  { name: 'Void Shard', color: '#d68bff', reward: 10000 },
];
const CELL = 25, GRID = 400, WORLD = 10000, TICK_MS = 50;

const $ = (id) => document.getElementById(id);
const canvas = $('scene'), ctx = canvas.getContext('2d');
const mini = $('mini'), mctx = mini.getContext('2d');

// ------------------------------------------------------------------ state
let ws = null, me = null, joined = false;
let terrain = null;            // Uint8Array(400*400) of layer masks
let terrainImg = null;         // 400x400 canvas, one pixel per cell
const players = new Map();     // id -> {name, x, y, px, py, t, flags}
let hotspot = null;            // {x, y, r}
let moveSeq = 0, useSeq = 0, layerSeq = 0, lastDir = [0, 0];
let lastUseAt = 0, zoom = 1.6;
const bubbles = new Map();     // id -> {text, until}
const popups = [];             // floating "+25 Sapphire" texts
let board = [], online = 0;

// ------------------------------------------------------------------ terrain
fetch('terrain.txt').then((r) => (r.ok ? r.text() : '')).then((txt) => {
  const lines = txt.split('\n').filter((l) => l.length >= GRID);
  terrain = new Uint8Array(GRID * GRID).fill(1);
  if (lines.length === GRID) {
    for (let r = 0; r < GRID; r++) for (let c = 0; c < GRID; c++) terrain[r * GRID + c] = parseInt(lines[r][c], 16) || 0;
  }
  // 4 pixels per cell, with per-pixel grit and darker seams where ground types meet
  const P = 4, SZ = GRID * P;
  terrainImg = document.createElement('canvas');
  terrainImg.width = terrainImg.height = SZ;
  const g = terrainImg.getContext('2d');
  const img = g.createImageData(SZ, SZ);
  const at = (c, r) => (c < 0 || r < 0 || c >= GRID || r >= GRID ? -1 : terrain[r * GRID + c]);
  for (let py = 0; py < SZ; py++) {
    for (let px = 0; px < SZ; px++) {
      const c = (px / P) | 0, r = (py / P) | 0, m = terrain[r * GRID + c];
      const h = (Math.imul(px * 73856093 ^ py * 19349663, 2654435761) >>> 0);
      const n = (h % 23) - 11;
      let col;
      if (m === 2) {
        const vein = Math.sin(px * 0.21 + Math.sin(py * 0.13) * 3) > 0.7 ? 40 : 0;
        col = [225 + (n >> 1), 78 + vein + n, 28 + (vein >> 1)];
      } else if (m === 3) col = [78 + n, 70 + n, 74 + n];
      else col = [158 + n, 116 + n, 80 + n]; // plains (rock spires get boulders drawn on top)
      const ex = px % P, ey = py % P;
      const seam = (ex === 0 && at(c - 1, r) !== m) || (ey === 0 && at(c, r - 1) !== m)
        || (ex === P - 1 && at(c + 1, r) !== m) || (ey === P - 1 && at(c, r + 1) !== m);
      if (seam && m !== 0 && at(c - 1, r) !== 0 && at(c + 1, r) !== 0 && at(c, r - 1) !== 0 && at(c, r + 1) !== 0) col = col.map((v) => v * 0.72);
      img.data.set([col[0], col[1], col[2], 255], (py * SZ + px) * 4);
    }
  }
  g.putImageData(img, 0, 0);
  mctx.imageSmoothingEnabled = false;
});

function cellMask(x, y) {
  if (!terrain) return 1;
  const c = Math.min(GRID - 1, Math.max(0, Math.floor(x / CELL)));
  const r = Math.min(GRID - 1, Math.max(0, Math.floor(y / CELL)));
  return terrain[r * GRID + c];
}

// ------------------------------------------------------------------ wire
class W {
  constructor() { this.b = []; }
  u8(v) { this.b.push(v & 255); return this; }
  u32(v) { for (let i = 0; i < 4; i++) this.b.push((v >>> (8 * i)) & 255); return this; }
  f32(v) { const a = new Uint8Array(new Float32Array([v]).buffer); this.b.push(...a); return this; }
  str(s) { const e = new TextEncoder().encode(s).slice(0, 255); this.b.push(e.length, ...e); return this; }
}
function send(op, fill) {
  if (!ws || ws.readyState !== 1) return;
  const w = new W();
  if (fill) fill(w);
  const len = w.b.length + 1;
  ws.send(new Uint8Array([len & 255, len >> 8, op, ...w.b]));
}

let pending = new Uint8Array(0);
function onData(buf) {
  let data = new Uint8Array(buf);
  if (pending.length) { const m = new Uint8Array(pending.length + data.length); m.set(pending); m.set(data, pending.length); data = m; }
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let p = 0;
  while (data.length - p >= 2) {
    const len = dv.getUint16(p, true);
    if (len === 0 || data.length - p - 2 < len) break;
    handle(data[p + 2], new R(dv, p + 3, p + 2 + len));
    p += 2 + len;
  }
  pending = data.slice(p);
}
class R {
  constructor(dv, p, end) { this.dv = dv; this.p = p; this.end = end; }
  u8() { return this.dv.getUint8(this.p++); }
  u16() { const v = this.dv.getUint16(this.p, true); this.p += 2; return v; }
  u32() { const v = this.dv.getUint32(this.p, true); this.p += 4; return v; }
  u64() { const lo = this.u32(), hi = this.u32(); return hi * 4294967296 + lo; }
  f32() { const v = this.dv.getFloat32(this.p, true); this.p += 4; return v; }
  str() { const n = this.u8(); const s = new TextDecoder().decode(new Uint8Array(this.dv.buffer, this.dv.byteOffset + this.p, n)); this.p += n; return s; }
}

function handle(op, r) {
  const now = performance.now();
  switch (op) {
    case S.WELCOME: {
      const id = r.u32(); r.u32(); const x = r.f32(), y = r.f32(); const name = r.str();
      me = { id, name, x, y, px: x, py: y, t: now, layer: 0, flags: 0, balance: 0 };
      joined = true;
      $('login').classList.add('hidden');
      toast(`Welcome, ${name}. Head for the meteor shower!`);
      break;
    }
    case S.INFO: {
      const id = r.u32(), name = r.str();
      const p = players.get(id) || { x: NaN, y: NaN, px: NaN, py: NaN, t: now, flags: 0 };
      p.name = name; players.set(id, p);
      break;
    }
    case S.STATE: {
      r.u32(); const n = r.u16();
      for (let i = 0; i < n; i++) {
        const id = r.u32(), x = r.f32(), y = r.f32(), flags = r.u8();
        let p = players.get(id);
        if (!p) { p = { name: '?', x, y, px: x, py: y, t: now, flags }; players.set(id, p); }
        const cur = lerpPos(p, now);
        p.px = isNaN(cur[0]) ? x : cur[0]; p.py = isNaN(cur[1]) ? y : cur[1];
        p.x = x; p.y = y; p.t = now; p.flags = flags;
        // far players update every 4th tick: stretch their glide to match
        p.span = Math.hypot(x - p.px, y - p.py) > 6 ? TICK_MS * 4 : TICK_MS;
      }
      break;
    }
    case S.LEAVE: {
      r.u32(); const n = r.u16();
      for (let i = 0; i < n; i++) players.delete(r.u32());
      break;
    }
    case S.TICK_END: {
      r.u32(); r.u32(); const x = r.f32(), y = r.f32(); const flags = r.u8(); const layer = r.u8();
      if (!me) break;
      const cur = lerpPos(me, now);
      me.px = cur[0]; me.py = cur[1]; me.x = x; me.y = y; me.t = now; me.span = TICK_MS;
      if (layer !== me.layer) {
        me.layer = layer;
        $('mode').textContent = layer === 1 ? 'Hoverboard' : 'On foot';
        $('mode').classList.toggle('hover', layer === 1);
      }
      me.flags = flags;
      break;
    }
    case S.HOTSPOT: {
      r.u32(); const x = r.f32(), y = r.f32(), rad = r.f32();
      const moved = hotspot && Math.hypot(hotspot.x - x, hotspot.y - y) > 1;
      hotspot = { x, y, r: rad };
      if (moved) toast('The meteor shower moved! Check your map.');
      break;
    }
    case S.RESULT: {
      r.u32(); const outcome = r.u16(); const bal = r.u64();
      if (me) {
        me.balance = bal;
        $('balance').textContent = bal.toLocaleString();
        const g = GEMS[outcome] || GEMS[0];
        const inShower = hotspot && Math.hypot(me.x - hotspot.x, me.y - hotspot.y) <= hotspot.r;
        popups.push({ x: me.x, y: me.y, text: `+${g.reward} ${g.name}${inShower ? ' ✦' : ''}`, color: g.color, t: now });
      }
      break;
    }
    case S.REJECT: {
      const rop = r.u8(), reason = r.u8();
      if (rop === OP.LAYER) hint('No hoverboard pad here: find a dark basalt bank by the lava.', 2500);
      else if (rop === OP.USE && reason === 15) hint('Your pick needs a second to cool down.', 1200);
      else if (rop === OP.CHAT) hint('Slow down: one message every 2 seconds.', 1500);
      break;
    }
    case S.CHAT: {
      const id = r.u32(), text = r.str();
      bubbles.set(id, { text, until: now + 6000 });
      break;
    }
    case S.FEED: {
      const outcome = r.u8(); r.u32(); const name = r.str();
      const g = GEMS[outcome] || GEMS[4];
      const d = document.createElement('div');
      if (outcome === 5) d.className = 'mythic';
      d.textContent = `${name} dug up a ${g.name}!`;
      $('feed').prepend(d);
      while ($('feed').children.length > 4) $('feed').lastChild.remove();
      setTimeout(() => d.remove(), 8000);
      break;
    }
    case S.BOARD: {
      online = r.u32(); const n = r.u8(); board = [];
      for (let i = 0; i < n; i++) board.push({ id: r.u32(), name: r.str(), bal: r.u64() });
      $('online').textContent = `· ${online} online`;
      $('board').innerHTML = '';
      for (const b of board) {
        const li = document.createElement('li');
        if (me && b.id === me.id) li.className = 'me';
        const a = document.createElement('span'); a.textContent = b.name;
        const v = document.createElement('span'); v.textContent = b.bal.toLocaleString();
        li.append(a, v); $('board').append(li);
      }
      break;
    }
  }
}

function lerpPos(p, now) {
  const k = Math.min(1, (now - p.t) / (p.span || TICK_MS));
  if (isNaN(p.px)) return [p.x, p.y];
  return [p.px + (p.x - p.px) * k, p.py + (p.y - p.py) * k];
}

// ------------------------------------------------------------------ connect
function connect(name) {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.binaryType = 'arraybuffer';
  $('status').textContent = 'Connecting…';
  ws.onopen = () => { send(OP.HELLO, (w) => w.str(name)); $('status').textContent = 'Joining…'; };
  ws.onmessage = (e) => onData(e.data);
  ws.onclose = () => {
    joined = false; me = null; players.clear();
    $('login').classList.remove('hidden');
    $('status').textContent = 'Disconnected. Press start to rejoin.';
  };
}
$('login-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('name').value.replace(/[^A-Za-z0-9 _.\-]/g, '').slice(0, 16);
  try { localStorage.setItem('sf-name', name); } catch (_) {}
  connect(name);
});
try { $('name').value = localStorage.getItem('sf-name') || ''; } catch (_) {}

// ------------------------------------------------------------------ input
const keys = new Set();
let touchDir = null;
addEventListener('keydown', (e) => {
  if (document.activeElement === $('chat-in') || document.activeElement === $('name')) return;
  if (!joined) return;
  if (e.key === 'Enter') { e.preventDefault(); openChat(); return; }
  const k = e.key.toLowerCase();
  if (k === ' ' || k === 'e') { e.preventDefault(); mine(); return; }
  if (k === 'f') { toggleHover(); return; }
  keys.add(k);
  steer();
});
addEventListener('keyup', (e) => { keys.delete(e.key.toLowerCase()); steer(); });
addEventListener('blur', () => { keys.clear(); steer(); });
addEventListener('wheel', (e) => { zoom = Math.min(4, Math.max(0.5, zoom * (e.deltaY > 0 ? 0.9 : 1.1))); }, { passive: true });

function steer() {
  let dx = 0, dy = 0;
  if (keys.has('w') || keys.has('arrowup')) dy -= 1;
  if (keys.has('s') || keys.has('arrowdown')) dy += 1;
  if (keys.has('a') || keys.has('arrowleft')) dx -= 1;
  if (keys.has('d') || keys.has('arrowright')) dx += 1;
  if (touchDir) [dx, dy] = touchDir;
  if (dx === lastDir[0] && dy === lastDir[1]) return;
  lastDir = [dx, dy];
  moveSeq++;
  send(OP.MOVE, (w) => w.u32(moveSeq).f32(dx).f32(dy));
}
function mine() {
  const now = performance.now();
  if (now - lastUseAt < 1000) { hint('Your pick needs a second to cool down.', 800); return; }
  lastUseAt = now; useSeq++;
  send(OP.USE, (w) => w.u32(useSeq));
}
function toggleHover() {
  if (!me) return;
  const want = me.layer === 1 ? 0 : 1;
  layerSeq++;
  send(OP.LAYER, (w) => w.u32(layerSeq).u8(want));
}
function openChat() {
  $('chat').classList.remove('hidden');
  $('chat-in').focus();
}
$('chat').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('chat-in').value.trim();
  if (text) send(OP.CHAT, (w) => w.str(text));
  $('chat-in').value = '';
  $('chat-in').blur();
  $('chat').classList.add('hidden');
});
$('chat-in').addEventListener('keydown', (e) => { if (e.key === 'Escape') { $('chat-in').blur(); $('chat').classList.add('hidden'); } });

// touch: hold anywhere to walk toward that point; buttons to mine and hover
if (matchMedia('(pointer: coarse)').matches) $('touch').classList.remove('hidden');
$('t-mine').addEventListener('click', mine);
$('t-hover').addEventListener('click', toggleHover);
canvas.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') aimTouch(e); });
canvas.addEventListener('pointermove', (e) => { if (e.pointerType !== 'mouse' && touchDir) aimTouch(e); });
addEventListener('pointerup', () => { if (touchDir) { touchDir = [0, 0]; steer(); touchDir = null; } });
function aimTouch(e) {
  const dx = e.clientX - innerWidth / 2, dy = e.clientY - innerHeight / 2;
  const l = Math.hypot(dx, dy) || 1;
  touchDir = [Math.round((dx / l) * 100) / 100, Math.round((dy / l) * 100) / 100];
  steer();
}

// ------------------------------------------------------------------ ui bits
let toastTimer = 0;
function toast(t) { $('toast').textContent = t; $('toast').classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('on'), 2500); }
let hintUntil = 0;
function hint(t, ms) { $('hint').textContent = t; hintUntil = performance.now() + ms; }

// ------------------------------------------------------------------ render
function resize() { canvas.width = innerWidth * devicePixelRatio; canvas.height = innerHeight * devicePixelRatio; }
addEventListener('resize', resize); resize();

const stars = Array.from({ length: 80 }, (_, i) => ({ a: (i * 137.5) % 360, d: (i * 7919) % 1000 / 1000, s: 0.4 + ((i * 31) % 10) / 10 }));

function frame() {
  requestAnimationFrame(frame);
  const now = performance.now();
  const dpr = devicePixelRatio;
  const W = canvas.width, H = canvas.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#16110f';
  ctx.fillRect(0, 0, W, H);
  if (!me) { drawMini(); return; }
  const [cx, cy] = lerpPos(me, now);
  const scale = zoom * dpr;
  ctx.setTransform(scale, 0, 0, scale, W / 2 - cx * scale, H / 2 - cy * scale);

  if (terrainImg) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(terrainImg, 0, 0, terrainImg.width, terrainImg.height, 0, 0, WORLD, WORLD);
    // lava glow pulse and rock spires (boulders) for the cells in view
    const viewR = Math.max(W, H) / scale / 2 + CELL;
    const c0 = Math.max(0, Math.floor((cx - viewR) / CELL)), c1 = Math.min(GRID - 1, Math.floor((cx + viewR) / CELL));
    const r0 = Math.max(0, Math.floor((cy - viewR) / CELL)), r1 = Math.min(GRID - 1, Math.floor((cy + viewR) / CELL));
    const glow = `rgba(255,200,80,${0.07 + 0.06 * Math.sin(now / 400)})`;
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      const m = terrain[r * GRID + c];
      if (m === 2) { ctx.fillStyle = glow; ctx.fillRect(c * CELL, r * CELL, CELL, CELL); }
      else if (m === 0) {
        const j = ((c * 7 + r * 13) % 5) - 2;
        ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.beginPath(); ctx.ellipse(c * CELL + 14, r * CELL + 17, 15, 9, 0, 0, 7); ctx.fill();
        ctx.fillStyle = '#4a3a34'; ctx.beginPath(); ctx.arc(c * CELL + 12.5 + j, r * CELL + 11, 14, 0, 7); ctx.fill();
        ctx.fillStyle = '#6b564c'; ctx.beginPath(); ctx.arc(c * CELL + 9 + j, r * CELL + 7, 6, 0, 7); ctx.fill();
      }
    }
  }

  // the meteor shower
  if (hotspot) {
    const g = ctx.createRadialGradient(hotspot.x, hotspot.y, 0, hotspot.x, hotspot.y, hotspot.r);
    g.addColorStop(0, 'rgba(255,240,180,0.28)'); g.addColorStop(1, 'rgba(255,180,80,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(hotspot.x, hotspot.y, hotspot.r, 0, 7); ctx.fill();
    ctx.strokeStyle = 'rgba(255,220,150,0.5)'; ctx.lineWidth = 2; ctx.setLineDash([8, 10]);
    ctx.beginPath(); ctx.arc(hotspot.x, hotspot.y, hotspot.r, 0, 7); ctx.stroke(); ctx.setLineDash([]);
    for (const s of stars) {
      const ph = ((now / 1000) * s.s + s.d) % 1;
      const ang = (s.a * Math.PI) / 180, rad = Math.sqrt(s.d) * hotspot.r;
      const x = hotspot.x + Math.cos(ang) * rad, y = hotspot.y + Math.sin(ang) * rad;
      ctx.strokeStyle = `rgba(255,240,200,${1 - ph})`; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(x - 30 * (1 - ph) - 6, y - 60 * (1 - ph) - 12); ctx.lineTo(x - 30 * (1 - ph), y - 60 * (1 - ph)); ctx.stroke();
    }
  }

  // players
  for (const [id, p] of players) {
    if (isNaN(p.x)) continue;
    const [x, y] = lerpPos(p, now);
    drawPlayer(x, y, p.flags, false, p.name, bubbles.get(id), now);
  }
  drawPlayer(cx, cy, me.flags, true, me.name, bubbles.get(me.id), now);

  // floating gem texts
  ctx.textAlign = 'center'; ctx.font = '600 12px system-ui';
  for (let i = popups.length - 1; i >= 0; i--) {
    const p = popups[i], age = (now - p.t) / 1500;
    if (age > 1) { popups.splice(i, 1); continue; }
    ctx.fillStyle = p.color; ctx.globalAlpha = 1 - age;
    ctx.fillText(p.text, p.x, p.y - 22 - age * 30);
    ctx.globalAlpha = 1;
  }

  // context hint: hoverboard pads
  if (now > hintUntil) {
    const m = cellMask(me.x, me.y);
    $('hint').textContent = (m === 3 && me.layer === 0) ? 'Basalt bank: press F to ride your hoverboard over the lava'
      : (m === 3 && me.layer === 1) ? 'Press F to step off your hoverboard' : '';
  }
  drawMini();
}

function drawPlayer(x, y, flags, mine, name, bubble, now) {
  const hover = flags & 1, digging = flags & 2;
  if (hover) {
    ctx.fillStyle = 'rgba(127,216,255,0.25)'; ctx.beginPath(); ctx.ellipse(x, y + 5, 11, 5, 0, 0, 7); ctx.fill();
    ctx.strokeStyle = '#7fd8ff'; ctx.lineWidth = 2; ctx.beginPath(); ctx.ellipse(x, y + 5, 10, 4, 0, 0, 7); ctx.stroke();
  }
  ctx.fillStyle = mine ? '#ffb547' : '#e8d9c8';
  ctx.beginPath(); ctx.arc(x, y - (hover ? 3 : 0), 6, 0, 7); ctx.fill();
  ctx.strokeStyle = '#2b1d12'; ctx.lineWidth = 1.5; ctx.stroke();
  if (digging) {
    const a = Math.sin(now / 60) * 0.8;
    ctx.strokeStyle = '#cfcfcf'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(x + 4, y - 2); ctx.lineTo(x + 4 + Math.cos(a) * 9, y - 2 + Math.sin(a) * 9); ctx.stroke();
  }
  ctx.textAlign = 'center'; ctx.font = '10px system-ui';
  ctx.fillStyle = mine ? '#ffd28a' : 'rgba(244,233,220,0.85)';
  ctx.fillText(name || '', x, y - 11);
  if (bubble && bubble.until > now) {
    ctx.font = '11px system-ui';
    const w = Math.min(220, ctx.measureText(bubble.text).width + 12);
    ctx.fillStyle = 'rgba(20,14,12,0.85)';
    ctx.fillRect(x - w / 2, y - 38, w, 16);
    ctx.fillStyle = '#f4e9dc';
    ctx.fillText(bubble.text, x, y - 26, 208);
  }
}

function drawMini() {
  const s = mini.width;
  mctx.fillStyle = '#16110f'; mctx.fillRect(0, 0, s, s);
  if (terrainImg) mctx.drawImage(terrainImg, 0, 0, s, s);
  const k = s / WORLD;
  if (hotspot) {
    mctx.strokeStyle = '#fff2b0'; mctx.lineWidth = 2;
    mctx.beginPath(); mctx.arc(hotspot.x * k, hotspot.y * k, Math.max(4, hotspot.r * k), 0, 7); mctx.stroke();
  }
  mctx.fillStyle = '#e8d9c8';
  for (const p of players.values()) if (!isNaN(p.x)) mctx.fillRect(p.x * k - 1, p.y * k - 1, 2, 2);
  if (me) { mctx.fillStyle = '#ffb547'; mctx.fillRect(me.x * k - 2.5, me.y * k - 2.5, 5, 5); }
}
requestAnimationFrame(frame);
