// Starfall Meadow browser client.
//
// Speaks the core frame stream (docs/CORE.md) plus Starfall's extension
// opcodes over the bridge's WebSocket at /ws. The server only tells us about
// lanterns within 150 units, and those 50+ away only every 4th tick, so every
// lantern is drawn from its last two positions, extrapolated a little and
// smoothed. Everything decorative (grass, flowers, fireflies, falling stars)
// is drawn from a hash of world position, so it costs nothing on the wire.

// ------------------------------------------------------------ protocol
const C = { HELLO: 1, MOVE: 2, USE: 3, LAYER: 4, CHAT: 0xa1, EMOTE: 0xa2, STYLE: 0xa3, UNLOCK: 0xa4 };
const S = { WELCOME: 0x81, STATE: 0x82, LEAVE: 0x83, INFO: 0x84, RESULT: 0x85, HOTSPOT: 0x86, TICK_END: 0x87, REJECT: 0x88, CHAT: 0xa1, EMOTE: 0xa2, WALLET: 0xa3, FEED: 0xa4, BOARD: 0xa5 };
const AOI = 150;
const TICK_MS = 50;
const USE_COOLDOWN_MS = 1000;

// USE outcomes, in data/core.json order
const STARS = [
  { name: 'Stardust', color: '#c9d1e6', reward: 1 },
  { name: 'Spark', color: '#7ff0a8', reward: 5 },
  { name: 'Shard', color: '#5cb8ff', reward: 25 },
  { name: 'Comet', color: '#c58bff', reward: 100 },
  { name: 'Nova', color: '#ffb52e', reward: 1000 },
  { name: 'Supernova', color: '#ff4f7a', reward: 10000 },
];
// lantern styles (server: game.rs STYLE_PRICE)
const STYLES = [
  { name: 'Ember', color: '#ffb257', price: 0 },
  { name: 'Moss', color: '#a4ec7c', price: 30 },
  { name: 'Tide', color: '#5fd8ff', price: 100 },
  { name: 'Rose', color: '#ff86b6', price: 300 },
  { name: 'Frost', color: '#d9f0ff', price: 800 },
  { name: 'Sun', color: '#ffe45c', price: 2000 },
  { name: 'Violet', color: '#b993ff', price: 5000 },
  { name: 'Aurora', color: null, price: 12000 },
];
const EMOTES = ['👋', '❤️', '😂', '😮', '✨', '🎵', '💤', '🌟'];
const REJECTS = {
  [C.USE]: { 15: 'The sky needs a moment' },
  [C.CHAT]: { 1: 'That message can’t be sent', 2: 'Talking too fast' },
  [C.EMOTE]: { 2: 'Easy on the emotes' },
  [C.STYLE]: { 4: 'Unlock that style first' },
  [C.UNLOCK]: { 3: 'Not enough Glow yet' },
};

const enc = new TextEncoder();
const dec = new TextDecoder();
class W {
  constructor(op) { this.b = [op]; }
  u8(v) { this.b.push(v & 255); return this; }
  u32(v) { this.b.push(v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255); return this; }
  f32(v) { this.b.push(...new Uint8Array(new Float32Array([v]).buffer)); return this; }
  str(s) { const a = enc.encode(s).slice(0, 255); this.b.push(a.length, ...a); return this; }
  bytes() { const n = this.b.length; return new Uint8Array([n & 255, n >> 8, ...this.b]); }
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
let ws = null;
let rxBuf = new Uint8Array(0);
const me = { id: 0, name: '', x: 5000, y: 5000, rx: NaN, ry: NaN, vx: 0, vy: 0, t: 0, flags: 0, trail: [], chat: '', chatUntil: 0, emote: -1, emoteUntil: 0 };
const ents = new Map();
const hot = { x: 5000, y: 5000, r: 200, known: false };
const wallet = { glow: 0, unlocked: 1, style: 0 };
let starlight = 0;
let serverTick = 0, tickAt = 0;
let moveSeq = 0, useSeq = 0;
let sentDir = [0, 0], sentAt = 0;
let lastUse = -1e9;
let lastCatch = null;
let online = 0;
let board = [];
const keys = new Set();
let pointer = null; // { x, y } screen px while held
let zoomMul = 1;
const particles = [];
const falling = [];

const $ = (s) => document.querySelector(s);
const canvas = $('#scene');
const ctx = canvas.getContext('2d');
const mini = $('#mini');
const mctx = mini.getContext('2d');
let CW = 0, CH = 0, DPR = 1;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => Math.floor(n).toLocaleString('en-US');
const short = (n) => (n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k' : String(Math.round(n)));

function resize() {
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  CW = window.innerWidth; CH = window.innerHeight;
  canvas.width = Math.round(CW * DPR); canvas.height = Math.round(CH * DPR);
}
window.addEventListener('resize', resize);
resize();

// a stable pseudo-random number for a world cell
function hash(x, y, k) {
  let n = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(k, 1442695041)) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function hslHex(h, sat, l) {
  sat /= 100; l /= 100;
  const f = (n) => {
    const k = (n + h / 30) % 12;
    const c = l - sat * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}
// aurora: a slowly turning hue, in 24 steps so each has one cached sprite
const AURORA = Array.from({ length: 24 }, (_, i) => hslHex(i * 15, 95, 72));
function styleColor(s, t, id) {
  if (s !== 7) return STYLES[s].color;
  return AURORA[(Math.floor(t / 300) + id) % 24];
}

// glow sprites, one per color, drawn once
const sprites = new Map();
function sprite(color) {
  let s = sprites.get(color);
  if (s) return s;
  s = document.createElement('canvas');
  s.width = s.height = 96;
  const g = s.getContext('2d');
  const gr = g.createRadialGradient(48, 48, 0, 48, 48, 48);
  gr.addColorStop(0, '#ffffff');
  gr.addColorStop(0.12, color);
  gr.addColorStop(0.3, color + '88');
  gr.addColorStop(0.6, color + '22');
  gr.addColorStop(1, color + '00');
  g.fillStyle = gr;
  g.fillRect(0, 0, 96, 96);
  if (sprites.size > 64) sprites.clear();
  sprites.set(color, s);
  return s;
}

// ------------------------------------------------------------ connection
function send(w) { if (ws && ws.readyState === 1) ws.send(w.bytes()); }

function connect(name) {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => send(new W(C.HELLO).str(name));
  ws.onmessage = (ev) => onBytes(new Uint8Array(ev.data));
  ws.onclose = () => $('#gone').classList.remove('hidden');
  $('#join').classList.add('hidden');
  for (const id of ['#me', '#board', '#mini', '#log', '#bar']) $(id).classList.remove('hidden');
}

function onBytes(chunk) {
  const buf = new Uint8Array(rxBuf.length + chunk.length);
  buf.set(rxBuf); buf.set(chunk, rxBuf.length);
  const dv = new DataView(buf.buffer);
  let p = 0;
  while (buf.length - p >= 2) {
    const len = dv.getUint16(p, true);
    if (buf.length - p - 2 < len) break;
    if (len > 0) {
      try { handle(buf[p + 2], new R(dv, p + 3, p + 2 + len)); } catch (e) { console.error('bad frame', buf[p + 2], e); }
    }
    p += 2 + len;
  }
  rxBuf = buf.slice(p);
}

function ent(id) {
  let e = ents.get(id);
  if (!e) {
    e = { id, name: '', x: NaN, y: NaN, rx: NaN, ry: NaN, vx: 0, vy: 0, t: 0, flags: 0, trail: [], chat: '', chatUntil: 0, emote: -1, emoteUntil: 0 };
    ents.set(id, e);
  }
  return e;
}

// a new position for a lantern seen at tick t
function observe(e, x, y, t) {
  if (!Number.isNaN(e.x) && t > e.t) {
    const dt = t - e.t;
    let vx = (x - e.x) / dt, vy = (y - e.y) / dt;
    const sp = Math.hypot(vx, vy);
    if (sp > 6) { vx = vy = 0; if (sp * dt > 40) { e.rx = x; e.ry = y; } }
    e.vx = vx; e.vy = vy;
  }
  if (Number.isNaN(e.rx)) { e.rx = x; e.ry = y; }
  e.x = x; e.y = y; e.t = t;
}

function handle(op, r) {
  switch (op) {
    case S.WELCOME: {
      me.id = r.u32(); serverTick = r.u32(); tickAt = performance.now();
      const x = r.f32(), y = r.f32();
      me.name = r.str();
      observe(me, x, y, serverTick);
      $('#me-name').textContent = me.name;
      sys(`Welcome, <b>${esc(me.name)}</b>. Follow the golden glow to the Starfall and press <span class="k">Space</span> to catch stars.`);
      break;
    }
    case S.STATE: {
      const t = r.u32(); const n = r.u16();
      for (let i = 0; i < n; i++) {
        const id = r.u32(), x = r.f32(), y = r.f32(), fl = r.u8();
        const e = ent(id);
        observe(e, x, y, t);
        const flash = (fl >> 3) & 7, was = (e.flags >> 3) & 7;
        if (flash && flash !== was) burst(e.x, e.y, flash - 1, false);
        e.flags = fl;
      }
      break;
    }
    case S.LEAVE: { r.u32(); const n = r.u16(); for (let i = 0; i < n; i++) ents.delete(r.u32()); break; }
    case S.INFO: { const id = r.u32(); ent(id).name = r.str(); break; }
    case S.RESULT: {
      r.u32(); const i = r.u16(); starlight = r.u64();
      lastCatch = { i, shown: false };
      burst(me.x, me.y, i, true);
      $('#me-star').textContent = fmt(starlight);
      break;
    }
    case S.HOTSPOT: {
      r.u32(); const x = r.f32(), y = r.f32(), rad = r.f32();
      const moved = hot.known && (Math.abs(x - hot.x) > 1 || Math.abs(y - hot.y) > 1);
      Object.assign(hot, { x, y, r: rad, known: true });
      if (moved) sys('The Starfall has moved! Look for the golden arrow.');
      break;
    }
    case S.TICK_END: {
      const t = r.u32(); r.u32();
      const x = r.f32(), y = r.f32();
      me.flags = r.u8();
      serverTick = t; tickAt = performance.now();
      observe(me, x, y, t);
      break;
    }
    case S.REJECT: {
      const o = r.u8(), why = r.u8();
      const m = (REJECTS[o] || {})[why];
      if (m) toast(m, '#ff9aa8');
      break;
    }
    case S.CHAT: {
      const id = r.u32(), text = r.str();
      const e = id === me.id ? me : ents.get(id);
      const name = id === me.id ? me.name : (e && e.name) || 'a lantern';
      if (e) { e.chat = text; e.chatUntil = performance.now() + 6000; }
      line(`<b>${esc(name)}</b> ${esc(text)}`, 'chat');
      break;
    }
    case S.EMOTE: {
      const id = r.u32(), k = r.u8();
      const e = id === me.id ? me : ents.get(id);
      if (e) { e.emote = k; e.emoteUntil = performance.now() + 2600; }
      break;
    }
    case S.WALLET: {
      wallet.glow = r.u64(); wallet.unlocked = r.u8(); wallet.style = r.u8(); const doubled = r.u8();
      $('#me-glow').textContent = fmt(wallet.glow);
      $('#me-dot').style.color = (styleColor(wallet.style, performance.now(), me.id));
      if (lastCatch && !lastCatch.shown) {
        lastCatch.shown = true;
        const st = STARS[lastCatch.i];
        const glow = st.reward * (doubled ? 2 : 1);
        toast(`${st.name}!`, st.color, `+${fmt(st.reward)} starlight · +${fmt(glow)} Glow${doubled ? ' (×2 in the Starfall)' : ''}`);
      }
      if (!$('#shop').classList.contains('hidden')) renderShop();
      break;
    }
    case S.FEED: {
      const i = r.u8(), id = r.u32(), name = r.str();
      const st = STARS[i];
      line(`✦ <b>${esc(name)}</b> caught a <span style="color:${st.color};font-weight:700">${st.name}</span>!`, 'feed');
      break;
    }
    case S.BOARD: {
      online = r.u32(); const n = r.u8(); board = [];
      for (let i = 0; i < n; i++) board.push({ id: r.u32(), score: r.u64(), name: r.str() });
      renderBoard();
      break;
    }
  }
}

// ------------------------------------------------------------ HUD
function line(html, cls) {
  const box = $('#msgs');
  const d = document.createElement('div');
  d.className = 'msg ' + cls;
  d.innerHTML = html;
  const stick = box.scrollTop + box.clientHeight >= box.scrollHeight - 8;
  box.appendChild(d);
  while (box.children.length > 80) box.firstChild.remove();
  if (stick) box.scrollTop = box.scrollHeight;
}
const sys = (html) => line(html, 'sys');

let toastTimer = 0;
function toast(text, color, sub) {
  const t = $('#toast');
  t.style.color = color || '#fff';
  t.innerHTML = esc(text) + (sub ? `<small>${esc(sub)}</small>` : '');
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 1800);
}

function renderBoard() {
  $('#online').textContent = `${fmt(online)} online`;
  const ol = $('#top');
  if (!board.length) { ol.innerHTML = '<li class="empty">No stars caught yet</li>'; return; }
  ol.innerHTML = board.map((b, i) => `<li class="${b.id === me.id ? 'mine' : ''}"><span class="n">${i === 0 ? '👑 ' : `${i + 1}. `}${esc(b.name)}</span><span class="s">${fmt(b.score)}</span></li>`).join('');
}

function renderShop() {
  $('#styles').innerHTML = STYLES.map((s, i) => {
    const have = (wallet.unlocked >> i) & 1;
    const c = (styleColor(i, performance.now(), 0));
    const orb = i === 7
      ? 'background: conic-gradient(#ff6b9d,#ffd36b,#7ff0a8,#5fd8ff,#b993ff,#ff6b9d); box-shadow: 0 0 16px #b993ff'
      : `background: radial-gradient(circle, #fff 0 15%, ${c} 40%, ${c}00 72%); box-shadow: 0 0 16px ${c}`;
    const cls = ['style', wallet.style === i ? 'on' : '', have ? '' : 'locked', !have && wallet.glow < s.price ? 'cant' : ''].join(' ');
    const pr = have ? (wallet.style === i ? 'Lit' : 'Owned') : `${fmt(s.price)} Glow`;
    return `<div class="${cls}" data-style="${i}"><div class="orb" style="${orb}"></div><div class="nm">${s.name}</div><div class="pr">${pr}</div></div>`;
  }).join('');
}
$('#styles').addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-style]');
  if (!el) return;
  const i = +el.dataset.style;
  send(new W((wallet.unlocked >> i) & 1 ? C.STYLE : C.UNLOCK).u8(i));
});
function toggleShop(on) {
  const s = $('#shop');
  const show = on ?? s.classList.contains('hidden');
  s.classList.toggle('hidden', !show);
  if (show) renderShop();
}
$('#open-shop').onclick = () => toggleShop();
document.querySelector('[data-close]').onclick = () => toggleShop(false);

$('#emotes').innerHTML = EMOTES.map((e, i) => `<button data-emote="${i}" title="Emote (${i + 1})">${e}</button>`).join('');
$('#emotes').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-emote]');
  if (b) send(new W(C.EMOTE).u8(+b.dataset.emote));
});

function tryCatch() {
  const now = performance.now();
  if (now - lastUse < USE_COOLDOWN_MS) return;
  lastUse = now;
  send(new W(C.USE).u32(++useSeq));
}
$('#catch').onclick = tryCatch;

// ------------------------------------------------------------ input
$('#join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  connect($('#join-name').value.trim().slice(0, 16));
});

const chat = $('#chat');
chat.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter') {
    const t = chat.value.trim();
    if (t) send(new W(C.CHAT).str(t.slice(0, 100)));
    chat.value = '';
    chat.blur();
  } else if (e.key === 'Escape') chat.blur();
});

const MOVE_KEYS = { KeyW: [0, -1], ArrowUp: [0, -1], KeyS: [0, 1], ArrowDown: [0, 1], KeyA: [-1, 0], ArrowLeft: [-1, 0], KeyD: [1, 0], ArrowRight: [1, 0] };
window.addEventListener('keydown', (e) => {
  if (!ws || document.activeElement === chat || document.activeElement === $('#join-name')) return;
  if (MOVE_KEYS[e.code]) { keys.add(e.code); e.preventDefault(); return; }
  if (e.code === 'Space') { e.preventDefault(); tryCatch(); return; }
  if (e.code === 'Enter') { e.preventDefault(); chat.focus(); return; }
  if (e.code === 'KeyB') { toggleShop(); return; }
  if (e.code === 'Escape') { toggleShop(false); return; }
  const d = /^Digit([1-8])$/.exec(e.code);
  if (d) send(new W(C.EMOTE).u8(+d[1] - 1));
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => { keys.clear(); pointer = null; });

canvas.addEventListener('pointerdown', (e) => { if (ws) { pointer = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); } });
canvas.addEventListener('pointermove', (e) => { if (pointer) { pointer.x = e.clientX; pointer.y = e.clientY; } });
const release = () => { pointer = null; };
canvas.addEventListener('pointerup', release);
canvas.addEventListener('pointercancel', release);
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  zoomMul = Math.min(2.4, Math.max(0.55, zoomMul * Math.exp(-e.deltaY * 0.0012)));
}, { passive: false });

function wantDir() {
  let dx = 0, dy = 0;
  for (const k of keys) { const v = MOVE_KEYS[k]; if (v) { dx += v[0]; dy += v[1]; } }
  if (!dx && !dy && pointer) {
    const z = zoom();
    const wx = (pointer.x - CW / 2) / z, wy = (pointer.y - CH / 2) / z;
    if (Math.hypot(wx, wy) > 8) { dx = wx; dy = wy; }
  }
  const l = Math.hypot(dx, dy);
  return l > 0 ? [dx / l, dy / l] : [0, 0];
}

function steer(now) {
  const d = wantDir();
  const stopped = !d[0] && !d[1], wasStopped = !sentDir[0] && !sentDir[1];
  if (stopped && wasStopped) return;
  const turned = Math.abs(d[0] - sentDir[0]) + Math.abs(d[1] - sentDir[1]) > 0.04;
  if ((turned && now - sentAt >= 45) || stopped !== wasStopped) {
    send(new W(C.MOVE).u32(++moveSeq).f32(d[0]).f32(d[1]));
    sentDir = d; sentAt = now;
  }
}

// ------------------------------------------------------------ effects
function burst(x, y, i, mine) {
  const st = STARS[i];
  const n = [8, 12, 18, 28, 60, 120][i] * (mine ? 1.4 : 1);
  for (let k = 0; k < n && particles.length < 2500; k++) {
    const a = Math.random() * Math.PI * 2, sp = (0.6 + Math.random() * 1.6) * (1 + i * 0.35);
    particles.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0, max: 0.6 + Math.random() * 0.6 + i * 0.15, c: st.color, s: 1 + Math.random() * (1 + i * 0.3) });
  }
  if (i >= 3) particles.push({ ring: true, x, y, life: 0, max: 0.9 + i * 0.2, c: st.color, s: 20 + i * 14 });
}

function spawnFalling(dt) {
  if (!hot.known) return;
  const rate = 26; // stars a second
  let n = rate * dt;
  while (n > 0) {
    if (Math.random() < n) {
      const a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * hot.r;
      const hue = Math.random();
      falling.push({ gx: hot.x + Math.cos(a) * d, gy: hot.y + Math.sin(a) * d, h: 140 + Math.random() * 120, sp: 260 + Math.random() * 160, c: hue < 0.06 ? STARS[4].color : hue < 0.25 ? STARS[2].color : '#fff4d0' });
    }
    n -= 1;
  }
}

// ------------------------------------------------------------ drawing
function zoom() { return (Math.max(CW, CH) / 640) * zoomMul; }

function drawGround(cx, cy, z, t) {
  ctx.fillStyle = '#0a1a26';
  ctx.fillRect(0, 0, CW, CH);
  const vw = CW / z / 2, vh = CH / z / 2;
  // soft patches of moonlit grass
  const B = 420;
  for (let gx = Math.floor((cx - vw) / B) - 1; gx <= Math.floor((cx + vw) / B) + 1; gx++) {
    for (let gy = Math.floor((cy - vh) / B) - 1; gy <= Math.floor((cy + vh) / B) + 1; gy++) {
      const px = (gx + hash(gx, gy, 1)) * B, py = (gy + hash(gx, gy, 2)) * B;
      const rr = (0.5 + hash(gx, gy, 3)) * B * 0.9;
      const sx = (px - cx) * z + CW / 2, sy = (py - cy) * z + CH / 2;
      const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, rr * z);
      const tone = hash(gx, gy, 4);
      g.addColorStop(0, tone < 0.5 ? 'rgba(40,90,80,0.35)' : 'rgba(50,60,120,0.3)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(sx - rr * z, sy - rr * z, rr * z * 2, rr * z * 2);
    }
  }
  // grass, flowers, mushrooms, stones, fireflies
  const G = 40;
  const x0 = Math.floor((cx - vw) / G) - 1, x1 = Math.floor((cx + vw) / G) + 1;
  const y0 = Math.floor((cy - vh) / G) - 1, y1 = Math.floor((cy + vh) / G) + 1;
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(1, z * 0.6);
  for (let gx = x0; gx <= x1; gx++) {
    if (gx < 0 || gx * G > 10000) continue;
    for (let gy = y0; gy <= y1; gy++) {
      if (gy < 0 || gy * G > 10000) continue;
      const r = hash(gx, gy, 7);
      const px = (gx + hash(gx, gy, 8)) * G, py = (gy + hash(gx, gy, 9)) * G;
      const sx = (px - cx) * z + CW / 2, sy = (py - cy) * z + CH / 2;
      const sway = Math.sin(t / 900 + gx * 0.7 + gy * 0.3) * 1.2 * z;
      if (r < 0.62) {
        ctx.strokeStyle = r < 0.3 ? 'rgba(90,150,120,0.55)' : 'rgba(70,120,140,0.5)';
        ctx.beginPath();
        for (let b = -1; b <= 1; b++) {
          ctx.moveTo(sx + b * 1.6 * z, sy);
          ctx.lineTo(sx + b * 2.6 * z + sway, sy - (4 + 2 * hash(gx, gy, 10 + b)) * z);
        }
        ctx.stroke();
      } else if (r < 0.74) {
        const fc = ['#f6a6c8', '#fff1a8', '#a9c8ff', '#d4b0ff'][Math.floor(hash(gx, gy, 11) * 4)];
        ctx.fillStyle = fc;
        for (let k = 0; k < 3; k++) {
          ctx.beginPath();
          ctx.arc(sx + (hash(gx, gy, 12 + k) - 0.5) * 8 * z, sy + (hash(gx, gy, 15 + k) - 0.5) * 8 * z, 0.9 * z, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (r < 0.77) {
        const pulse = 0.55 + 0.45 * Math.sin(t / 700 + r * 50);
        ctx.fillStyle = `rgba(120,255,220,${0.18 * pulse})`;
        ctx.beginPath(); ctx.arc(sx, sy - 1.5 * z, 5 * z, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#9ff7e0';
        ctx.beginPath(); ctx.ellipse(sx, sy - 1.5 * z, 2 * z, 1.2 * z, 0, Math.PI, 0); ctx.fill();
        ctx.fillStyle = '#d8fff3';
        ctx.fillRect(sx - 0.35 * z, sy - 1.5 * z, 0.7 * z, 2 * z);
      } else if (r < 0.8) {
        ctx.fillStyle = 'rgba(110,125,150,0.55)';
        ctx.beginPath(); ctx.ellipse(sx, sy, 3.2 * z, 2 * z, hash(gx, gy, 20) * 3, 0, Math.PI * 2); ctx.fill();
      } else if (r > 0.985) {
        const fx = sx + Math.sin(t / 1300 + r * 99) * 9 * z, fy = sy + Math.cos(t / 1700 + r * 77) * 7 * z;
        const on = 0.5 + 0.5 * Math.sin(t / 400 + r * 300);
        ctx.fillStyle = `rgba(230,255,150,${0.25 + 0.6 * on})`;
        ctx.beginPath(); ctx.arc(fx, fy, (0.8 + on * 0.6) * z, 0, Math.PI * 2); ctx.fill();
      }
    }
  }
  // the edge of the meadow
  const ex0 = (0 - cx) * z + CW / 2, ey0 = (0 - cy) * z + CH / 2;
  const ex1 = (10000 - cx) * z + CW / 2, ey1 = (10000 - cy) * z + CH / 2;
  ctx.fillStyle = 'rgba(2,4,14,0.85)';
  if (ex0 > 0) ctx.fillRect(0, 0, ex0, CH);
  if (ex1 < CW) ctx.fillRect(ex1, 0, CW - ex1, CH);
  if (ey0 > 0) ctx.fillRect(0, 0, CW, ey0);
  if (ey1 < CH) ctx.fillRect(0, ey1, CW, CH - ey1);
}

function drawStarfall(cx, cy, z, t, dt) {
  if (!hot.known) return;
  const sx = (hot.x - cx) * z + CW / 2, sy = (hot.y - cy) * z + CH / 2;
  const R = hot.r * z;
  if (sx + R * 1.6 < 0 || sx - R * 1.6 > CW || sy + R * 1.6 < 0 || sy - R * 1.6 > CH) { falling.length = 0; return; }
  const pulse = 0.85 + 0.15 * Math.sin(t / 500);
  const g = ctx.createRadialGradient(sx, sy, R * 0.1, sx, sy, R * 1.25);
  g.addColorStop(0, `rgba(255,214,120,${0.16 * pulse})`);
  g.addColorStop(0.75, `rgba(255,190,90,${0.08 * pulse})`);
  g.addColorStop(1, 'rgba(255,190,90,0)');
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(sx, sy, R * 1.25, 0, Math.PI * 2); ctx.fill();
  ctx.setLineDash([2 * z, 4 * z]);
  ctx.strokeStyle = `rgba(255,214,120,${0.35 * pulse})`;
  ctx.lineWidth = Math.max(1, z * 0.7);
  ctx.beginPath(); ctx.arc(sx, sy, R, t / 4000, t / 4000 + Math.PI * 2); ctx.stroke();
  ctx.setLineDash([]);
  // falling stars
  spawnFalling(dt);
  ctx.lineCap = 'round';
  for (let i = falling.length - 1; i >= 0; i--) {
    const f = falling[i];
    f.h -= f.sp * dt;
    const gx = (f.gx - cx) * z + CW / 2, gy = (f.gy - cy) * z + CH / 2;
    if (f.h <= 0) {
      falling.splice(i, 1);
      particles.push({ x: f.gx, y: f.gy, vx: 0, vy: 0, life: 0, max: 0.5, c: f.c, s: 2.2, land: true });
      continue;
    }
    const hx = gx + f.h * 0.45 * z, hy = gy - f.h * z;
    const tail = 28 * z;
    const lg = ctx.createLinearGradient(hx, hy, hx + tail * 0.45, hy - tail);
    lg.addColorStop(0, f.c);
    lg.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.strokeStyle = lg;
    ctx.lineWidth = Math.max(1, 1.2 * z);
    ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(hx + tail * 0.45, hy - tail); ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(hx, hy, Math.max(1, 1.1 * z), 0, Math.PI * 2); ctx.fill();
  }
  if (falling.length > 400) falling.splice(0, falling.length - 400);
}

function drawParticles(cx, cy, z, dt) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life += dt;
    if (p.life >= p.max) { particles.splice(i, 1); continue; }
    const k = 1 - p.life / p.max;
    const sx = (p.x - cx) * z + CW / 2, sy = (p.y - cy) * z + CH / 2;
    ctx.globalAlpha = k;
    if (p.ring) {
      ctx.strokeStyle = p.c;
      ctx.lineWidth = 2 * z * k;
      ctx.beginPath(); ctx.arc(sx, sy, p.s * z * (1 - k * k), 0, Math.PI * 2); ctx.stroke();
    } else {
      p.x += p.vx * dt * 20; p.y += p.vy * dt * 20;
      p.vx *= 0.96; p.vy *= 0.96;
      ctx.fillStyle = p.c;
      ctx.beginPath(); ctx.arc(sx, sy, p.s * z * (p.land ? 1 + (1 - k) * 2 : k + 0.3), 0, Math.PI * 2); ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

function place(e, est, dt) {
  if (Number.isNaN(e.x)) return false;
  const ahead = Math.min(5, Math.max(0, est - e.t));
  const tx = e.x + e.vx * ahead, ty = e.y + e.vy * ahead;
  if (Number.isNaN(e.rx) || Math.hypot(tx - e.rx, ty - e.ry) > 60) { e.rx = tx; e.ry = ty; }
  const a = 1 - Math.exp(-dt * 14);
  e.rx += (tx - e.rx) * a; e.ry += (ty - e.ry) * a;
  const last = e.trail[e.trail.length - 1];
  if (!last || Math.hypot(last[0] - e.rx, last[1] - e.ry) > 2.2) {
    e.trail.push([e.rx, e.ry]);
    if (e.trail.length > 9) e.trail.shift();
  }
  return true;
}

function drawLantern(e, cx, cy, z, t, isMe, labels) {
  const sx = (e.rx - cx) * z + CW / 2, sy = (e.ry - cy) * z + CH / 2;
  if (sx < -60 || sx > CW + 60 || sy < -60 || sy > CH + 60) return;
  const style = e.flags & 7;
  const col = (styleColor(style, t, e.id));
  const bob = Math.sin(t / 420 + e.id) * 1.2 * z;
  // wisp tail
  ctx.fillStyle = col;
  for (let i = 0; i < e.trail.length; i++) {
    const p = e.trail[i];
    const k = (i + 1) / e.trail.length;
    ctx.globalAlpha = 0.25 * k;
    ctx.beginPath(); ctx.arc((p[0] - cx) * z + CW / 2, (p[1] - cy) * z + CH / 2 + bob, (1 + 2.2 * k) * z, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalAlpha = 1;
  // shadow, glow, core
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.beginPath(); ctx.ellipse(sx, sy + 5 * z, 3.6 * z, 1.4 * z, 0, 0, Math.PI * 2); ctx.fill();
  const flicker = 1 + 0.06 * Math.sin(t / 90 + e.id * 3);
  const size = (isMe ? 30 : 26) * z * flicker;
  ctx.drawImage(sprite(col), sx - size / 2, sy - size / 2 + bob - 3 * z, size, size);
  if (e.flags & 128) { // halo: has caught a Supernova
    ctx.strokeStyle = 'rgba(255,120,160,0.8)';
    ctx.lineWidth = Math.max(1, 0.8 * z);
    ctx.beginPath(); ctx.ellipse(sx, sy - 10 * z + bob, 5 * z, 1.8 * z, 0, 0, Math.PI * 2); ctx.stroke();
  }
  if (e.flags & 64) { // crown: top five
    ctx.font = `${Math.round(7 * z)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText('👑', sx, sy - 11 * z + bob);
  }
  if (isMe) {
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(sx, sy - 3 * z + bob, 9 * z, 0, Math.PI * 2); ctx.stroke();
  }
  const now = performance.now();
  let top = sy - (e.flags & 64 ? 18 : 12) * z + bob;
  if (labels && e.name) {
    ctx.font = `600 ${Math.round(Math.max(11, 4.2 * z))}px Avenir Next, Segoe UI, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillText(e.name, sx + 1, top + 1);
    ctx.fillStyle = isMe ? '#ffffff' : 'rgba(233,236,255,0.85)';
    ctx.fillText(e.name, sx, top);
    top -= Math.max(13, 5 * z);
  }
  if (e.emoteUntil > now && e.emote >= 0) {
    const k = Math.min(1, (e.emoteUntil - now) / 400);
    ctx.globalAlpha = k;
    ctx.font = `${Math.round(Math.max(18, 8 * z))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(EMOTES[e.emote], sx, top - (1 - k) * 8);
    ctx.globalAlpha = 1;
    top -= Math.max(20, 9 * z);
  }
  if (e.chatUntil > now && e.chat) {
    ctx.font = `500 ${Math.round(Math.max(12, 4.4 * z))}px Avenir Next, Segoe UI, sans-serif`;
    const w = Math.min(ctx.measureText(e.chat).width, 260) + 16, h = Math.max(20, 7 * z);
    ctx.globalAlpha = Math.min(1, (e.chatUntil - now) / 500);
    ctx.fillStyle = 'rgba(240,244,255,0.94)';
    roundRect(sx - w / 2, top - h, w, h, 8);
    ctx.fill();
    ctx.fillStyle = '#1a2040';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(e.chat, sx, top - h / 2, 260);
    ctx.textBaseline = 'alphabetic';
    ctx.globalAlpha = 1;
  }
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

function drawDark(cx, cy, z) {
  // your lantern lights what the server lets you see: 150 units
  const sx = (me.rx - cx) * z + CW / 2, sy = (me.ry - cy) * z + CH / 2;
  const g = ctx.createRadialGradient(sx, sy, (AOI - 30) * z, sx, sy, (AOI + 40) * z);
  g.addColorStop(0, 'rgba(3,6,22,0)');
  g.addColorStop(1, 'rgba(3,6,22,0.62)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, CW, CH);
}

let whereHtml = '';
function drawPointer(cx, cy, z, t) {
  if (!hot.known) return;
  const dx = hot.x - me.x, dy = hot.y - me.y, d = Math.hypot(dx, dy);
  const inside = d <= hot.r;
  const html = inside
    ? '<b>You’re in the Starfall!</b> Catches give double Glow.'
    : `The Starfall is <b>${short(d)}</b> away ${compass(dx, dy)}`;
  if (html !== whereHtml) { whereHtml = html; $('#where').innerHTML = html; }
  const sx = (hot.x - cx) * z + CW / 2, sy = (hot.y - cy) * z + CH / 2;
  if (sx > 40 && sx < CW - 40 && sy > 40 && sy < CH - 40) return;
  const a = Math.atan2(dy, dx);
  // stay clear of the panels: more room at the bottom (action bar)
  const m = 46, mb = 110;
  const ky = Math.sin(a) > 0 ? CH / 2 - mb : CH / 2 - m;
  let k = Math.min((CW / 2 - m) / Math.abs(Math.cos(a) || 1e-9), ky / Math.abs(Math.sin(a) || 1e-9));
  // then step inward along the ray until clear of every HUD panel
  const boxes = ['#me', '#board', '#mini', '#log', '#bar'].map((q) => $(q).getBoundingClientRect());
  const hit = (x, y) => boxes.some((b) => b.width && x > b.left - 40 && x < b.right + 40 && y > b.top - 30 && y < b.bottom + 30);
  while (k > 60 && hit(CW / 2 + Math.cos(a) * k, CH / 2 + Math.sin(a) * k)) k -= 8;
  const px = CW / 2 + Math.cos(a) * k, py = CH / 2 + Math.sin(a) * k;
  ctx.save();
  ctx.translate(px, py);
  ctx.rotate(a);
  const p = 1 + 0.12 * Math.sin(t / 250);
  ctx.scale(p, p);
  ctx.fillStyle = '#ffd36b';
  ctx.shadowColor = '#ffd36b'; ctx.shadowBlur = 14;
  ctx.beginPath(); ctx.moveTo(16, 0); ctx.lineTo(-8, -10); ctx.lineTo(-3, 0); ctx.lineTo(-8, 10); ctx.closePath(); ctx.fill();
  ctx.restore();
  ctx.font = '700 12px Avenir Next, Segoe UI, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffd36b';
  ctx.fillText(`Starfall ${short(d)}`, px - Math.cos(a) * 30, py - Math.sin(a) * 30 + 4);
}
function compass(dx, dy) {
  const dirs = ['east', 'south-east', 'south', 'south-west', 'west', 'north-west', 'north', 'north-east'];
  return dirs[(Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) + 8) % 8];
}

let miniAt = 0;
function drawMini(t) {
  if (t - miniAt < 100) return;
  miniAt = t;
  const W = mini.width, k = W / 10000;
  mctx.clearRect(0, 0, W, W);
  mctx.fillStyle = 'rgba(14,34,44,0.9)';
  mctx.fillRect(0, 0, W, W);
  if (hot.known) {
    const p = 0.7 + 0.3 * Math.sin(t / 300);
    mctx.fillStyle = `rgba(255,211,107,${0.25 * p})`;
    mctx.beginPath(); mctx.arc(hot.x * k, hot.y * k, Math.max(10, hot.r * k * 2.5), 0, Math.PI * 2); mctx.fill();
    mctx.fillStyle = '#ffd36b';
    mctx.beginPath(); mctx.arc(hot.x * k, hot.y * k, Math.max(4, hot.r * k), 0, Math.PI * 2); mctx.fill();
  }
  mctx.fillStyle = 'rgba(200,220,255,0.7)';
  for (const e of ents.values()) if (!Number.isNaN(e.x)) mctx.fillRect(e.x * k - 1, e.y * k - 1, 2, 2);
  mctx.strokeStyle = 'rgba(159,232,255,0.6)';
  mctx.lineWidth = 2;
  mctx.beginPath(); mctx.arc(me.x * k, me.y * k, AOI * k * 3, 0, Math.PI * 2); mctx.stroke();
  mctx.fillStyle = '#9fe8ff';
  mctx.beginPath(); mctx.arc(me.x * k, me.y * k, 5, 0, Math.PI * 2); mctx.fill();
}

let lastFrame = performance.now();
function frame(t) {
  const dt = Math.min(0.1, (t - lastFrame) / 1000);
  lastFrame = t;
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  const z = zoom();
  const est = serverTick + Math.min(6, (t - tickAt) / TICK_MS);
  if (ws) steer(t);
  if (me.id) place(me, est, dt);
  const cx = Number.isNaN(me.rx) ? 5000 : me.rx, cy = Number.isNaN(me.ry) ? 5000 : me.ry;
  drawGround(cx, cy, z, t);
  drawStarfall(cx, cy, z, t, dt);
  const list = [];
  for (const e of ents.values()) if (e.id !== me.id && place(e, est, dt)) list.push(e);
  list.sort((a, b) => a.ry - b.ry);
  const labels = list.length < 60;
  for (const e of list) {
    const near = Math.hypot(e.rx - me.rx, e.ry - me.ry) < 70;
    drawLantern(e, cx, cy, z, t, false, labels || near);
  }
  if (me.id) drawLantern(me, cx, cy, z, t, true, true);
  drawParticles(cx, cy, z, dt);
  if (me.id) { drawDark(cx, cy, z); drawPointer(cx, cy, z, t); drawMini(t); }
  // the catch button's cooldown
  const left = Math.max(0, 1 - (performance.now() - lastUse) / USE_COOLDOWN_MS);
  $('#cd').style.width = `${left * 100}%`;
  if (wallet.style === 7) $('#me-dot').style.color = (styleColor(7, t, me.id));
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
