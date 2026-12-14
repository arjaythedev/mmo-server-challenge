// Lean core-loop client: HELLO / MOVE / USE over the official bridge.
import { C, S, P } from './protocol.js';
import { W, createSplitter } from './wire.js';

// Gift labels on the six RESULT outcomes (paper 2026-12-13). Toast stays DOM.
const OUTCOMES = [
  'Coal in the Toe',
  'A Satsuma',
  'Tin of Cocoa',
  'Frosted Snow Globe',
  'Reindeer Bell',
  'The Unopened Gift',
];
const PERSONAL = ['Hit', 'Miss', 'Out of range', 'Cast cooling down'];
const BOSS_NAMES = ['Goblin King', 'Arakokra', 'Medusa', 'Interim', 'Santa', 'Krampus'];
const REJECT = {
  15: 'Use needs a second to cool down',
  16: 'Layer not allowed here',
  17: 'Layer locked',
};

// C1: locked USE box at the local dot only (client.md paper). Do not invent a new HUD box.
const USE_BOX_BODY_W = 14;
const USE_BOX_BODY_H = 11;
const USE_BOX_LID_W = 15;
const USE_BOX_LID_H = 4;
const USE_BOX_RIBBON_W = 2;
const USE_BOX_RIBBON_H = 15;
const USE_FX_MS = 350;

const $ = (s) => document.querySelector(s);
const canvas = $('#scene');
const ctx = canvas.getContext('2d');
const posEl = $('#pos');
const balEl = $('#bal');
const tickEl = $('#tick');
const toastEl = $('#toast');
const combatEl = $('#combat');
const bossNameEl = $('#boss-name');
const hpFillEl = $('#hp-fill');
const castFillEl = $('#cast-fill');

let ws = null;
let CW = 0;
let CH = 0;
let zoom = 2.4;
const cam = { x: P.WORLD_SIZE / 2, y: P.WORLD_SIZE / 2 };

const me = {
  id: 0,
  x: 0,
  y: 0,
  rx: 0,
  ry: 0,
  hx: 1,
  hy: 0,
  name: '',
  tick: 0,
  layer: 0,
  flags: 0,
};
const ents = new Map();
let hotspot = null; // { x, y, r, tick }
/** @type {{ period: number, phase: number, castId: number, aim: number, ticksLeft: number, hpBand: number } | null} */
let boss = null;
let balance = 0;
let moveSeq = 0;
let useSeq = 0;
let dir = [0, 0];
const keys = new Set();
let toastTimer = 0;
let lastHud = 0;
/** @type {{ kind: 'result' | 'reject', outcome: number, t0: number } | null} */
let useFx = null;
let dressMode = false;
let dressOutcome = 1;

function startUseFx(kind, outcome) {
  useFx = { kind, outcome: outcome >>> 0, t0: performance.now() };
}

/** Aim units: 0 = +x, CCW, full circle = 65536 (ADR-013). */
function aimOf(dx, dy) {
  let units = (Math.atan2(dy, dx) * P.AIM_CIRCLE) / (Math.PI * 2);
  units %= P.AIM_CIRCLE;
  if (units < 0) units += P.AIM_CIRCLE;
  if (units >= P.AIM_CIRCLE / 2) units -= P.AIM_CIRCLE;
  return Math.round(units);
}

function aimUnit(aim) {
  const rad = ((aim >>> 0) % P.AIM_CIRCLE) * ((Math.PI * 2) / P.AIM_CIRCLE);
  return [Math.cos(rad), Math.sin(rad)];
}

function send(w) {
  if (ws && ws.readyState === 1) ws.send(w.bytes());
}

function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2800);
}

function sanitizeName(raw) {
  let s = '';
  for (const ch of String(raw)) {
    const c = ch.charCodeAt(0);
    const ok =
      (c >= 48 && c <= 57) ||
      (c >= 65 && c <= 90) ||
      (c >= 97 && c <= 122) ||
      ch === ' ' ||
      ch === '_' ||
      ch === '-' ||
      ch === '.';
    if (ok) s += ch;
  }
  s = s.trim().slice(0, 16);
  return s || 'Wanderer';
}

function connect(name) {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.binaryType = 'arraybuffer';
  const onBytes = createSplitter(handle);
  ws.onopen = () => send(new W(C.HELLO).str(name));
  ws.onmessage = (ev) => onBytes(new Uint8Array(ev.data));
  ws.onclose = () => toast('Connection closed — reload to rejoin');
  $('#join').classList.add('hidden');
}

function handle(op, r) {
  switch (op) {
    case S.WELCOME: {
      me.id = r.u32();
      me.tick = r.u32();
      me.x = me.rx = r.f32();
      me.y = me.ry = r.f32();
      me.name = r.str();
      cam.x = me.rx;
      cam.y = me.ry;
      toast(`Joined as ${me.name}`);
      break;
    }
    case S.STATE: {
      const tick = r.u32();
      const n = r.u16();
      for (let i = 0; i < n; i++) {
        const id = r.u32();
        const x = r.f32();
        const y = r.f32();
        const flags = r.u8();
        let e = ents.get(id);
        if (!e) {
          e = { id, x, y, rx: x, ry: y, hx: 1, hy: 0, name: '', flags, tick };
          ents.set(id, e);
        } else {
          const dx = x - e.x;
          const dy = y - e.y;
          if (dx * dx + dy * dy > 0.01) {
            const l = Math.hypot(dx, dy);
            e.hx = dx / l;
            e.hy = dy / l;
          }
          e.x = x;
          e.y = y;
          e.flags = flags;
          e.tick = tick;
        }
      }
      break;
    }
    case S.LEAVE: {
      r.u32();
      const n = r.u16();
      for (let i = 0; i < n; i++) ents.delete(r.u32());
      break;
    }
    case S.INFO: {
      const id = r.u32();
      const name = r.str();
      let e = ents.get(id);
      if (!e) {
        e = { id, x: 0, y: 0, rx: NaN, ry: NaN, hx: 1, hy: 0, name, flags: 0, tick: 0 };
        ents.set(id, e);
      } else {
        e.name = name;
      }
      break;
    }
    case S.RESULT: {
      r.u32();
      const outcome = r.u16();
      balance = r.u64();
      startUseFx('result', outcome);
      toast(`${OUTCOMES[outcome] || outcome} · balance ${balance}`);
      break;
    }
    case S.HOTSPOT: {
      const tick = r.u32();
      hotspot = { tick, x: r.f32(), y: r.f32(), r: r.f32() };
      break;
    }
    case S.TICK_END: {
      me.tick = r.u32();
      r.u32(); // lastMoveSeq
      const x = r.f32();
      const y = r.f32();
      const dx = x - me.x;
      const dy = y - me.y;
      if (dx * dx + dy * dy > 0.01) {
        const l = Math.hypot(dx, dy);
        me.hx = dx / l;
        me.hy = dy / l;
      }
      me.x = x;
      me.y = y;
      me.flags = r.u8();
      me.layer = r.p < r.end ? r.u8() : 0;
      break;
    }
    case S.REJECT: {
      const _rop = r.u8();
      const reason = r.u8();
      if (reason === 15) startUseFx('reject', 0);
      toast(REJECT[reason] || `Rejected (${reason})`);
      break;
    }
    case S.BOSS: {
      const period = r.u8();
      const phase = r.u8();
      const castId = r.u8();
      const aim = r.i16();
      const ticksLeft = r.u16();
      const hpBand = r.u8();
      boss = { period, phase, castId, aim, ticksLeft, hpBand };
      break;
    }
    case S.PERSONAL: {
      const outcome = r.u8();
      const hpBand = r.u8();
      if (boss) boss.hpBand = hpBand;
      toast(`Cast: ${PERSONAL[outcome] || outcome}`);
      break;
    }
    default:
      break;
  }
}

function updateDir() {
  let dx = 0;
  let dy = 0;
  if (keys.has('w') || keys.has('arrowup')) dy -= 1;
  if (keys.has('s') || keys.has('arrowdown')) dy += 1;
  if (keys.has('a') || keys.has('arrowleft')) dx -= 1;
  if (keys.has('d') || keys.has('arrowright')) dx += 1;
  if (dx !== dir[0] || dy !== dir[1]) {
    dir = [dx, dy];
    send(new W(C.MOVE).u32(++moveSeq).f32(dx).f32(dy));
  }
}

function sendUse() {
  if (!me.id) return;
  if (dressMode) {
    // Fixture: cycle outcomes so ?dress=1 can screenshot the flourish without a socket.
    const outcome = dressOutcome % OUTCOMES.length;
    dressOutcome += 1;
    balance += [1, 5, 25, 100, 1000, 10000][outcome] || 1;
    startUseFx('result', outcome);
    toast(`${OUTCOMES[outcome]} · balance ${balance}`);
    return;
  }
  send(new W(C.USE).u32(++useSeq));
}

function sendCast() {
  if (!me.id) return;
  const aim = aimOf(me.hx || 1, me.hy || 0);
  send(new W(C.CAST).i16(aim));
}

function updateCombatHud() {
  if (!boss || !(me.flags & P.FLAG_ENGAGED)) {
    combatEl.classList.add('hidden');
    combatEl.setAttribute('aria-hidden', 'true');
    return;
  }
  combatEl.classList.remove('hidden');
  combatEl.setAttribute('aria-hidden', 'false');
  bossNameEl.textContent = BOSS_NAMES[boss.castId] || `Boss ${boss.castId}`;
  hpFillEl.style.width = `${(boss.hpBand / 255) * 100}%`;
  // Cast bar: fill while telegraph/resolve/recovery has ticks left; idle empties.
  const phaseMax = boss.ticksLeft > 0 ? Math.max(boss.ticksLeft, 1) : 1;
  const castPct = boss.ticksLeft > 0 ? Math.min(100, (boss.ticksLeft / 40) * 100) : 0;
  castFillEl.style.width = `${castPct}%`;
  void phaseMax;
}

window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || !me.id) return;
  const k = e.key.toLowerCase();
  if (e.code === 'Space' || k === 'e') {
    e.preventDefault();
    if (!e.repeat) sendUse();
    return;
  }
  if (k === 'f') {
    e.preventDefault();
    if (!e.repeat) sendCast();
    return;
  }
  if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) {
    e.preventDefault();
    keys.add(k);
    updateDir();
  }
});

window.addEventListener('keyup', (e) => {
  keys.delete(e.key.toLowerCase());
  updateDir();
});

window.addEventListener('blur', () => {
  keys.clear();
  updateDir();
});

$('#join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  connect(sanitizeName($('#join-name').value));
});

function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  CW = window.innerWidth;
  CH = window.innerHeight;
  canvas.width = Math.floor(CW * dpr);
  canvas.height = Math.floor(CH * dpr);
  canvas.style.width = CW + 'px';
  canvas.style.height = CH + 'px';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener('resize', resize);
resize();

const sx = (x) => (x - cam.x) * zoom + CW / 2;
const sy = (y) => (y - cam.y) * zoom + CH / 2;

function lerpEntity(e, k) {
  if (Number.isNaN(e.rx)) {
    e.rx = e.x;
    e.ry = e.y;
  }
  e.rx += (e.x - e.rx) * k;
  e.ry += (e.y - e.ry) * k;
  if (Math.hypot(e.x - e.rx, e.y - e.ry) > 60) {
    e.rx = e.x;
    e.ry = e.y;
  }
}

// Density square (terrain.txt CreateDensity): cell 25; free/hotspot layer 0 on
// cells [160, 240); north edge row 239 is digit 3; elsewhere locked digit 2.
// Static client copy — do not fetch terrain.txt.
const TERRAIN_CELL = 25;
const FREE_CELL0 = 160;
const FREE_CELL1 = 240;
const FREE_WORLD0 = FREE_CELL0 * TERRAIN_CELL;
const FREE_WORLD1 = FREE_CELL1 * TERRAIN_CELL;

// B5: two screen-space layers, no sprites. The cap is the array length (58).
// Far flakes stay about 1px; near flakes stay under a token head so the crowd,
// names, ring, and free/locked seam still read at zoom 2.4.
const SNOW_FAR_N = 40;
const SNOW_NEAR_N = 18;

function makeSnow(n) {
  const flakes = new Array(n);
  const w = Math.max(CW, 1);
  const h = Math.max(CH, 1);
  for (let i = 0; i < n; i++) {
    flakes[i] = {
      x: Math.random() * w,
      y: Math.random() * h,
      s: 0.72 + Math.random() * 0.56,
      phase: Math.random() * Math.PI * 2,
    };
  }
  return flakes;
}

const snowFar = makeSnow(SNOW_FAR_N);
const snowNear = makeSnow(SNOW_NEAR_N);

function stepSnow(flakes, dt, t, vy, sway) {
  const wob = t * 0.001;
  const spanX = CW + 16;
  for (let i = 0; i < flakes.length; i++) {
    const f = flakes[i];
    f.y += vy * f.s * dt;
    f.x += Math.sin(wob * (0.6 + f.s) + f.phase) * sway * dt;
    if (f.y > CH + 8) {
      f.y = -8;
      f.x = Math.random() * Math.max(CW, 1);
    }
    if (f.x > CW + 8) f.x -= spanX;
    else if (f.x < -8) f.x += spanX;
  }
}

function paintSnow(flakes, rx, ry, fill) {
  ctx.save();
  ctx.shadowColor = 'rgba(48, 68, 88, 0.55)';
  ctx.shadowOffsetY = 1;
  ctx.fillStyle = fill;
  ctx.beginPath();
  for (let i = 0; i < flakes.length; i++) {
    const f = flakes[i];
    ctx.moveTo(f.x + rx, f.y);
    ctx.ellipse(f.x, f.y, rx, ry, 0, 0, Math.PI * 2);
  }
  ctx.fill();
  ctx.restore();
}

function drawGround() {
  // B1 + B2: locked cells cooler slate; free layer-0 interior keeps soft snow.
  ctx.fillStyle = '#9aafc2';
  ctx.fillRect(0, 0, CW, CH);
  const fx = sx(FREE_WORLD0);
  const fy = sy(FREE_WORLD0);
  const fs = (FREE_WORLD1 - FREE_WORLD0) * zoom;
  ctx.fillStyle = '#d4e0ec';
  ctx.fillRect(fx, fy, fs, fs);
  ctx.strokeStyle = 'rgba(196,163,90,0.35)';
  ctx.lineWidth = 2;
  ctx.strokeRect(sx(0), sy(0), P.WORLD_SIZE * zoom, P.WORLD_SIZE * zoom);
}

function drawHotspot() {
  if (!hotspot) return;
  const x = sx(hotspot.x);
  const y = sy(hotspot.y);
  const r = hotspot.r * zoom;
  // B4: one warm glow at the ritual center
  const glow = ctx.createRadialGradient(x, y, 0, x, y, r * 0.55);
  glow.addColorStop(0, 'rgba(255, 196, 120, 0.45)');
  glow.addColorStop(0.45, 'rgba(232, 140, 70, 0.18)');
  glow.addColorStop(1, 'rgba(232, 140, 70, 0)');
  ctx.beginPath();
  ctx.arc(x, y, r * 0.55, 0, Math.PI * 2);
  ctx.fillStyle = glow;
  ctx.fill();
  // B3: warmer fill + keep radius-200 ring (P.HOTSPOT_R)
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(232, 140, 70, 0.16)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(232, 160, 90, 0.75)';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y, 4, 0, Math.PI * 2);
  ctx.fillStyle = '#f0a060';
  ctx.fill();
}

function drawBoss() {
  if (!boss || !hotspot) return;
  if (!(me.flags & P.FLAG_ENGAGED) && me.id) return;
  const x = sx(hotspot.x);
  const y = sy(hotspot.y);
  const bodyR = 14;
  ctx.beginPath();
  ctx.arc(x, y, bodyR, 0, Math.PI * 2);
  ctx.fillStyle = '#5c1f2a';
  ctx.fill();
  ctx.strokeStyle = '#c4a35a';
  ctx.lineWidth = 2;
  ctx.stroke();
  // Telegraph aim line while ticks remain (idle is ticksLeft>0 too; still readable).
  if (boss.ticksLeft > 0) {
    const [ax, ay] = aimUnit(boss.aim);
    const len = P.ENTER_R * zoom;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + ax * len, y + ay * len);
    ctx.strokeStyle = 'rgba(240, 208, 144, 0.85)';
    ctx.lineWidth = 2;
    ctx.stroke();
    // Wedge hint for the boss telegraph
    const half = (4096 / P.AIM_CIRCLE) * Math.PI * 2;
    const base = ((boss.aim >>> 0) % P.AIM_CIRCLE) * ((Math.PI * 2) / P.AIM_CIRCLE);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.arc(x, y, len * 0.55, base - half, base + half);
    ctx.closePath();
    ctx.fillStyle = 'rgba(196, 163, 90, 0.18)';
    ctx.fill();
  }
  ctx.font = '12px "IBM Plex Sans", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#f0d090';
  ctx.fillText(BOSS_NAMES[boss.castId] || 'Boss', x, y - bodyR - 8);
}

function drawCloak(x, y, e, r, color) {
  const hx = e.hx || 1;
  const hy = e.hy || 0;
  const px = -hy;
  const py = hx;
  const half = r * 0.95;
  const tail = r * 1.9;
  ctx.beginPath();
  ctx.moveTo(x + px * half + hx * r * 0.2, y + py * half + hy * r * 0.2);
  ctx.lineTo(x - px * half + hx * r * 0.2, y - py * half + hy * r * 0.2);
  ctx.lineTo(x - hx * tail, y - hy * tail);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function drawActor(e, isMe) {
  const x = sx(e.rx);
  const y = sy(e.ry);
  const r = isMe ? 7 : 5.5;
  const color = isMe ? '#f0a060' : '#7ec8e3';
  drawCloak(x, y, e, r, color);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + e.hx * (r + 6), y + e.hy * (r + 6));
  ctx.strokeStyle = isMe ? '#ffe0c0' : '#c8e8f4';
  ctx.lineWidth = 2;
  ctx.stroke();
  const headR = r * 0.46;
  const headY = y - r * 0.58;
  ctx.beginPath();
  ctx.arc(x, headY, headR, 0, Math.PI * 2);
  ctx.fillStyle = '#f3e0c8';
  ctx.fill();
  let top = headY - headR;
  if (isMe) {
    const brim = headY - headR * 0.15;
    const peak = brim - r * 0.85;
    ctx.beginPath();
    ctx.moveTo(x - headR, brim);
    ctx.lineTo(x + headR, brim);
    ctx.lineTo(x, peak);
    ctx.closePath();
    ctx.fillStyle = '#8e1b1b';
    ctx.fill();
    top = peak;
  }
  if (e.name) {
    ctx.font = '11px "IBM Plex Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = isMe ? '#f0a060' : 'rgba(232,238,246,0.75)';
    ctx.fillText(e.name, x, top - 6);
  }
}

/** C1: three-rect gift box at the local player only. Sizes locked; toast stays DOM. */
function drawUseFx() {
  if (!useFx || !me.id) return;
  const elapsed = performance.now() - useFx.t0;
  if (elapsed >= USE_FX_MS) {
    useFx = null;
    return;
  }
  const u = elapsed / USE_FX_MS;
  const x = sx(me.rx);
  // Sit just above the local silhouette so the locked 14×11 box clears the hat.
  const y = sy(me.ry) - 28;
  const reject = useFx.kind === 'reject';
  const outcome = useFx.outcome;
  const lidOpen = !reject && outcome !== 5;
  const shake = reject ? Math.sin(elapsed * 0.09) * 2.2 : 0;
  const pop = u < 0.12 ? 0.55 + (u / 0.12) * 0.45 : 1;
  const fade = u > 0.72 ? 1 - (u - 0.72) / 0.28 : 1;
  const openT = lidOpen ? Math.min(1, Math.max(0, (u - 0.08) / 0.22)) : 0;
  const lidAng = openT * -0.95;

  ctx.save();
  ctx.globalAlpha = fade;
  ctx.translate(x + shake, y);
  ctx.scale(pop, pop);

  // Body (centred on feet of the box).
  ctx.fillStyle = '#b02a2a';
  ctx.fillRect(-USE_BOX_BODY_W / 2, -USE_BOX_BODY_H / 2, USE_BOX_BODY_W, USE_BOX_BODY_H);

  // Vertical ribbon behind the lid hinge.
  ctx.fillStyle = '#f0c84b';
  ctx.fillRect(-USE_BOX_RIBBON_W / 2, -USE_BOX_RIBBON_H / 2, USE_BOX_RIBBON_W, USE_BOX_RIBBON_H);

  // Contents after the lid starts to open.
  if (lidOpen && openT > 0.15) {
    const rise = (u - 0.2) * 28;
    if (outcome === 0) {
      // Coal lump: drop then bounce once.
      const drop = Math.min(1, Math.max(0, (u - 0.18) / 0.35));
      const bounce = drop < 0.7 ? drop * 14 : 14 - (drop - 0.7) * 10;
      ctx.beginPath();
      ctx.ellipse(0, -USE_BOX_BODY_H / 2 + bounce, 3.2, 2.4, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#1d1a18';
      ctx.fill();
    } else {
      const bits = [
        { dx: -4, dy: -rise * 0.85, w: 3.5, h: 3.5, c: '#f4f4f4' },
        { dx: 1, dy: -rise, w: 3, h: 3, c: '#d4a017' },
        { dx: 4.5, dy: -rise * 0.7, w: 2.8, h: 2.8, c: '#8e1b1b' },
      ];
      for (const b of bits) {
        ctx.fillStyle = b.c;
        ctx.fillRect(b.dx - b.w / 2, -USE_BOX_BODY_H / 2 + b.dy - b.h / 2, b.w, b.h);
      }
    }
  }

  // Rising name for gifts and the shut mythic (not coal, not reject).
  if (!reject && outcome !== 0 && u > 0.2) {
    const name = OUTCOMES[outcome] || '';
    if (name) {
      ctx.font = '10px "IBM Plex Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = `rgba(240, 208, 144, ${Math.min(1, (u - 0.2) / 0.25) * fade})`;
      ctx.fillText(name, 0, -USE_BOX_BODY_H / 2 - 10 - (u - 0.2) * 22);
    }
  }

  // Lid hinged at the top edge of the body.
  ctx.save();
  ctx.translate(0, -USE_BOX_BODY_H / 2);
  ctx.rotate(lidAng);
  ctx.fillStyle = '#8e1b1b';
  ctx.fillRect(-USE_BOX_LID_W / 2, -USE_BOX_LID_H, USE_BOX_LID_W, USE_BOX_LID_H);
  ctx.fillStyle = '#f0c84b';
  ctx.fillRect(-USE_BOX_RIBBON_W / 2, -USE_BOX_LID_H, USE_BOX_RIBBON_W, USE_BOX_LID_H);
  ctx.restore();

  ctx.restore();
}

let lastFrame = performance.now();
function frame(t) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (t - lastFrame) / 1000);
  lastFrame = t;
  const k = 1 - Math.pow(0.0005, dt);

  if (me.id) {
    lerpEntity(me, k);
    cam.x = me.rx;
    cam.y = me.ry;
  }

  for (const e of ents.values()) lerpEntity(e, k);

  drawGround();
  stepSnow(snowFar, dt, t, 18, 12);
  paintSnow(snowFar, 1.05, 1.2, 'rgba(255,255,255,0.82)');
  drawHotspot();
  drawBoss();

  const list = [];
  for (const e of ents.values()) {
    if (e.id === me.id) continue;
    list.push(e);
  }
  if (me.id) list.push(me);
  list.sort((a, b) => a.ry - b.ry);
  for (const e of list) drawActor(e, e === me);

  stepSnow(snowNear, dt, t, 46, 20);
  paintSnow(snowNear, 1.65, 2.3, 'rgba(255,255,255,0.94)');
  // Dress fixture: re-pop the gift every ~0.9 s so a screenshot can catch C1.
  if (dressMode && (!useFx || performance.now() - useFx.t0 > USE_FX_MS + 550)) {
    startUseFx('result', 1);
  }
  drawUseFx();

  if (t - lastHud > 100) {
    lastHud = t;
    if (me.id) {
      posEl.textContent = `${me.rx.toFixed(0)}, ${me.ry.toFixed(0)}`;
      balEl.textContent = String(balance);
      tickEl.textContent = String(me.tick);
    }
    updateCombatHud();
  }
}
// Screenshot fixture. Same fields the draw loop already reads; no socket.
function dressFixture() {
  dressMode = true;
  $('#join').classList.add('hidden');
  // Sit on the free/locked seam so B2 tint reads at zoom 2.4 (center is all free).
  const ox = FREE_WORLD0 + 120;
  const oy = 5000;
  const face = -Math.PI / 5;
  me.id = 1;
  me.name = 'Mara';
  me.x = me.rx = ox;
  me.y = me.ry = oy;
  me.hx = Math.cos(face);
  me.hy = Math.sin(face);
  cam.x = ox;
  cam.y = oy;

  const names = [
    'Bram', 'Nia', 'Holt', 'Wren', 'Ivo', 'Sable', 'Quinn', 'Tess',
    'Lark', 'Owen', 'Pia', 'Jory', 'Nell', 'Cal', 'Vesper', 'Rhys',
    'Anwen', 'Tor', 'Kest', 'Brin', 'Moss', 'Pip', 'Hester', 'Colm',
    'Ysolde', 'Fen', 'Audra', 'Leif', 'Soren', 'Tam', 'Ewan', 'Greer',
    'Ned', 'Cora', 'Flint', 'Maren', 'Ash', 'Bree', 'Torin', 'Willa',
  ];
  const bands = [-36, -18, 0, 18, 36];
  for (let i = 0; i < 40; i++) {
    const band = i % bands.length;
    const slot = Math.floor(i / bands.length);
    let x = ox + (slot - 3.5) * 26 + (band % 2 ? 8 : 0);
    const ry = oy + bands[band];
    if (band === 2 && Math.abs(x - ox) < 20) x += Math.sign(x - ox || 1) * 12;
    const heading = ((i * 47) % 360) * Math.PI / 180;
    const id = i + 2;
    ents.set(id, {
      id,
      name: names[i],
      x,
      y: ry,
      rx: x,
      ry,
      hx: Math.cos(heading),
      hy: Math.sin(heading),
    });
  }
  hotspot = { x: ox, y: oy, r: P.HOTSPOT_R, tick: 0 };
  me.flags = P.FLAG_ENGAGED;
  boss = { period: 0, phase: 0, castId: 0, aim: 8192, ticksLeft: 16, hpBand: 200 };
  balance = 42;
  // Gift burst visible on first paint; Space / E cycles RESULT branches.
  startUseFx('result', 1);
  dressOutcome = 2;
  toast(`${OUTCOMES[1]} · balance ${balance}`);
  updateCombatHud();
}

if (new URLSearchParams(location.search).get('dress') === '1') dressFixture();

requestAnimationFrame(frame);

// Debug handle for manual / automated checks.
window.__fpm = {
  me,
  ents,
  get hotspot() { return hotspot; },
  get boss() { return boss; },
  get balance() { return balance; },
  get useFx() { return useFx; },
  get dir() { return dir; },
  sendUse,
  sendCast,
  aimOf,
  startUseFx,
};
