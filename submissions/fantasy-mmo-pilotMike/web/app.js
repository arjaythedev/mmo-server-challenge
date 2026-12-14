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

// D1–D4: locked paper geometry (client.md / KagiPathLists). No bosses.js.
const PLAYER_R = 7;
const BOSS_TELEGRAPH_TICKS = 20; // server telegraph; paper bar used 18
const BOSS_BAR_W = 40;
const BOSS_HP_H = 4;
const BOSS_CAST_H = 3;
const BOSS_BOB_PX = 3;
const BOSS_BOB_MS = 800;
const PERIOD_BEAT_MS = 1000;
/** Local-box half-width used for ground ellipse (Skree is widest). */
const BOSS_FIG_W = [88, 148, 48, 104, 68, 72];
const BOSS_K = [0.21, 0.21, 0.21, 0.21, 0.28, 0.35];
const BOSS_FILL = ['#6b4f2a', '#4a5560', '#1f6b4a', '#0d5c2e', '#8e1b1b', '#2a2420'];
const BOSS_CAST_ACCENT = ['#c9a227', '#8a8f86', '#7dffb3', '#f0c84b', '#e24b4b', '#3a3a3a'];
const BOSS_HAS_TROPHY = [true, true, true, true, true, false];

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
/** @type {{ t0: number, fromId: number, toId: number, kind: 'trophy' | 'santaKrampus' } | null} */
let periodFx = null;
let prevBossKey = null;
let prevTicksLeft = 0;
/** @type {'idle' | 'telegraph' | 'recovery'} */
let castUi = 'idle';
let dressBossCycle = 0;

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
      noteBossFrame(boss);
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
  // Locked HP/cast bars are canvas (40×4 / 40×3). DOM bars stay as fallback hidden by CSS.
  if (hpFillEl) hpFillEl.style.width = `${(boss.hpBand / 255) * 100}%`;
  if (castFillEl) {
    const telegraph = castUi === 'telegraph' && !periodFx;
    const t = telegraph
      ? Math.max(0, Math.min(1, (BOSS_TELEGRAPH_TICKS - boss.ticksLeft) / BOSS_TELEGRAPH_TICKS))
      : 0;
    castFillEl.style.width = `${t * 100}%`;
  }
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
  if (dressMode && k === 'b') {
    e.preventDefault();
    if (!e.repeat) dressCycleBoss();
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

function noteBossFrame(b) {
  const key = `${b.period}:${b.phase}`;
  if (prevBossKey !== null && prevBossKey !== key) {
    const fromId = bossIdentityCast(prevBossKey);
    const toId = b.castId >>> 0;
    const kind = fromId === 4 && toId === 5 ? 'santaKrampus' : 'trophy';
    periodFx = { t0: performance.now(), fromId, toId, kind };
  }
  prevBossKey = key;
  // Infer cast UI: idle ticks are 40; telegraph/recovery share ≤20.
  const tl = b.ticksLeft >>> 0;
  if (tl > BOSS_TELEGRAPH_TICKS) {
    castUi = 'idle';
  } else if (castUi === 'idle') {
    castUi = 'telegraph';
  } else if (castUi === 'telegraph' && tl > prevTicksLeft + 3) {
    castUi = 'recovery';
  }
  prevTicksLeft = tl;
}

function bossIdentityCast(key) {
  const [period, phase] = key.split(':').map(Number);
  if (period === 4 && phase === 1) return 5;
  if (period === 4) return 4;
  return period;
}

function dressCycleBoss() {
  if (!boss) return;
  const seq = [
    { period: 0, phase: 0, castId: 0 },
    { period: 1, phase: 0, castId: 1 },
    { period: 2, phase: 0, castId: 2 },
    { period: 3, phase: 0, castId: 3 },
    { period: 4, phase: 0, castId: 4 },
    { period: 4, phase: 1, castId: 5 },
  ];
  dressBossCycle = (dressBossCycle + 1) % seq.length;
  const next = seq[dressBossCycle];
  const prev = { ...boss };
  boss = {
    ...boss,
    period: next.period,
    phase: next.phase,
    castId: next.castId,
    ticksLeft: 12,
    aim: 8192,
    hpBand: 200,
  };
  // Force period beat from previous identity.
  prevBossKey = `${prev.period}:${prev.phase}`;
  noteBossFrame(boss);
  updateCombatHud();
}

function bossRow(id) {
  const i = Math.max(0, Math.min(5, id >>> 0));
  return {
    id: i,
    k: BOSS_K[i],
    fill: BOSS_FILL[i],
    accent: BOSS_CAST_ACCENT[i],
    figW: BOSS_FIG_W[i],
    hasTrophy: BOSS_HAS_TROPHY[i],
  };
}

function strokeFill(pathFn, fill, stroke = '#1a1a1a') {
  ctx.beginPath();
  pathFn();
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  ctx.strokeStyle = stroke;
  ctx.stroke();
}

/** Local-box parts. Feet at (0,0), up is −y. Caller supplies scale(k). */
function pathBossBody(id) {
  switch (id) {
    case 0: // Grubnash
      ctx.moveTo(-44, -60); ctx.lineTo(44, -60); ctx.lineTo(30, -4); ctx.lineTo(-30, -4); ctx.closePath();
      ctx.moveTo(-30, -4); ctx.lineTo(-28, 0); ctx.lineTo(-10, 0); ctx.lineTo(-12, -4); ctx.closePath();
      ctx.moveTo(30, -4); ctx.lineTo(28, 0); ctx.lineTo(10, 0); ctx.lineTo(12, -4); ctx.closePath();
      ctx.moveTo(-31, -20); ctx.lineTo(31, -20); ctx.lineTo(32, -13); ctx.lineTo(-32, -13); ctx.closePath();
      break;
    case 1: { // Skree diamond + legs
      ctx.moveTo(0, -78); ctx.lineTo(11, -52); ctx.lineTo(0, -26); ctx.lineTo(-11, -52); ctx.closePath();
      ctx.moveTo(-6, -26); ctx.lineTo(-2, -26); ctx.lineTo(-2, -2); ctx.lineTo(-6, -2); ctx.closePath();
      ctx.moveTo(6, -26); ctx.lineTo(2, -26); ctx.lineTo(2, -2); ctx.lineTo(6, -2); ctx.closePath();
      break;
    }
    case 2:
      ctx.moveTo(-16, -36); ctx.quadraticCurveTo(-24, -18, -18, -2); ctx.lineTo(18, -2);
      ctx.quadraticCurveTo(24, -18, 16, -36); ctx.closePath();
      break;
    case 3:
      ctx.moveTo(-7, 0); ctx.lineTo(7, 0); ctx.lineTo(7, -14); ctx.lineTo(-7, -14); ctx.closePath();
      ctx.moveTo(-52, -12); ctx.lineTo(52, -12); ctx.lineTo(0, -46); ctx.closePath();
      ctx.moveTo(-40, -38); ctx.lineTo(40, -38); ctx.lineTo(0, -68); ctx.closePath();
      ctx.moveTo(-27, -60); ctx.lineTo(27, -60); ctx.lineTo(0, -86); ctx.closePath();
      break;
    case 4:
      ctx.moveTo(0, -62); ctx.quadraticCurveTo(34, -58, 34, -30); ctx.quadraticCurveTo(34, -8, 0, -6);
      ctx.quadraticCurveTo(-34, -8, -34, -30); ctx.quadraticCurveTo(-34, -58, 0, -62); ctx.closePath();
      ctx.moveTo(-26, -10);
      ctx.arc(-18, -10, 8, Math.PI, 0, false);
      ctx.arc(-2, -10, 8, Math.PI, 0, false);
      ctx.arc(14, -10, 8, Math.PI, 0, false);
      break;
    case 5:
      ctx.moveTo(-36, -64); ctx.lineTo(36, -64); ctx.lineTo(28, -4); ctx.lineTo(20, -8); ctx.lineTo(12, -3);
      ctx.lineTo(4, -9); ctx.lineTo(-4, -3); ctx.lineTo(-12, -9); ctx.lineTo(-20, -3); ctx.lineTo(-28, -8); ctx.closePath();
      break;
    default:
      break;
  }
}

function pathBossHead(id) {
  switch (id) {
    case 0:
      ctx.arc(0, -76, 17, 0, Math.PI * 2);
      ctx.moveTo(-17, -78); ctx.lineTo(-36, -88); ctx.lineTo(-15, -84); ctx.closePath();
      ctx.moveTo(17, -78); ctx.lineTo(36, -88); ctx.lineTo(15, -84); ctx.closePath();
      break;
    case 1:
      ctx.arc(0, -86, 8, 0, Math.PI * 2);
      ctx.moveTo(0, -91); ctx.lineTo(17, -85); ctx.lineTo(0, -81); ctx.closePath();
      ctx.moveTo(-7, -92); ctx.lineTo(-11, -100); ctx.lineTo(-3, -93); ctx.closePath();
      ctx.moveTo(7, -92); ctx.lineTo(11, -100); ctx.lineTo(3, -93); ctx.closePath();
      break;
    case 2:
      ctx.arc(0, -56, 20, 0, Math.PI * 2);
      break;
    case 3:
      // star is trophy/head
      break;
    case 4:
      ctx.arc(0, -74, 15, 0, Math.PI * 2);
      ctx.moveTo(-14, -70); ctx.quadraticCurveTo(-10, -52, 0, -50); ctx.quadraticCurveTo(10, -52, 14, -70);
      ctx.moveTo(-15, -84); ctx.lineTo(12, -96); ctx.lineTo(17, -80); ctx.closePath();
      ctx.arc(10, -95, 4.5, 0, Math.PI * 2);
      break;
    case 5:
      ctx.arc(0, -76, 17, 0, Math.PI * 2);
      ctx.moveTo(-14, -86); ctx.quadraticCurveTo(-30, -96, -26, -100); ctx.quadraticCurveTo(-22, -94, -9, -90); ctx.closePath();
      ctx.moveTo(14, -86); ctx.quadraticCurveTo(32, -92, 34, -98); ctx.quadraticCurveTo(28, -91, 10, -90); ctx.closePath();
      break;
    default:
      break;
  }
}

function pathBossTrophy(id) {
  switch (id) {
    case 0:
      ctx.moveTo(-16, -94); ctx.lineTo(-10.6, -100); ctx.lineTo(-5.3, -94); ctx.lineTo(0, -100);
      ctx.lineTo(5.3, -94); ctx.lineTo(10.6, -100); ctx.lineTo(16, -94); ctx.lineTo(16, -86); ctx.lineTo(-16, -86); ctx.closePath();
      ctx.arc(26, -22, 6, Math.PI, 0, false); ctx.lineTo(32, -18); ctx.lineTo(20, -18); ctx.closePath();
      ctx.moveTo(26, -18); ctx.lineTo(26, -13);
      break;
    case 1:
      ctx.moveTo(-7, -68); ctx.quadraticCurveTo(-40, -84, -74, -100); ctx.quadraticCurveTo(-52, -64, -30, -34); ctx.closePath();
      ctx.moveTo(7, -68); ctx.quadraticCurveTo(40, -84, 74, -100); ctx.quadraticCurveTo(52, -64, 30, -34); ctx.closePath();
      break;
    case 2:
      ctx.moveTo(-18, -66); ctx.quadraticCurveTo(-34, -84, -26, -100);
      ctx.moveTo(-8, -72); ctx.quadraticCurveTo(-16, -92, -12, -100);
      ctx.moveTo(18, -66); ctx.quadraticCurveTo(34, -84, 26, -100);
      ctx.moveTo(8, -72); ctx.quadraticCurveTo(16, -92, 12, -100);
      ctx.moveTo(0, -76); ctx.quadraticCurveTo(-8, -94, -6, -100);
      ctx.moveTo(0, -76); ctx.quadraticCurveTo(8, -94, 6, -100);
      break;
    case 3:
      ctx.moveTo(0, -101); ctx.lineTo(2.23, -95.07); ctx.lineTo(8.56, -94.78); ctx.lineTo(3.61, -90.83);
      ctx.lineTo(5.29, -84.72); ctx.lineTo(0, -88.2); ctx.lineTo(-5.29, -84.72); ctx.lineTo(-3.61, -90.83);
      ctx.lineTo(-8.56, -94.78); ctx.lineTo(-2.23, -95.07); ctx.closePath();
      break;
    case 4:
      ctx.moveTo(42, -48); ctx.quadraticCurveTo(62, -46, 62, -26); ctx.quadraticCurveTo(62, -6, 42, -4);
      ctx.quadraticCurveTo(22, -6, 22, -26); ctx.quadraticCurveTo(22, -46, 42, -48); ctx.closePath();
      ctx.moveTo(36, -50); ctx.lineTo(48, -50);
      break;
    default:
      break;
  }
}

function pathKrampusTongue() {
  ctx.moveTo(-3, -62); ctx.lineTo(3, -62); ctx.lineTo(1, -52); ctx.lineTo(5, -48);
  ctx.lineTo(-1, -44); ctx.lineTo(2, -40); ctx.closePath();
}

function fillBossAccent(id, part) {
  if (id === 0 && part === 'trophy') return '#d4a017';
  if (id === 1 && part === 'head') return '#4a5560';
  if (id === 2 && part === 'trophy') return '#7dffb3';
  if (id === 3 && part === 'trophy') return '#f0c84b';
  if (id === 3 && part === 'body') return '#0d5c2e';
  if (id === 4 && part === 'trophy') return '#6b4a2a';
  if (id === 5 && part === 'head') return '#2a2420';
  return BOSS_FILL[id];
}

function drawBossParts(id, opts) {
  const {
    bodyAlpha = 1,
    headAlpha = 1,
    trophyAlpha = 1,
    bodyY = 0,
    headY = 0,
    trophyY = 0,
    bodyRot = 0,
    headRot = 0,
    trophyScale = 1,
    hornClip = null,
    showTongue = id === 5,
  } = opts || {};
  const row = bossRow(id);

  const paint = (alpha, y, rot, scale, pathFn, fill, strokeOnly) => {
    if (alpha <= 0.01) return;
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.translate(0, y);
    ctx.rotate(rot);
    ctx.scale(scale, scale);
    ctx.lineWidth = 2 / (row.k * (scale || 1));
    if (strokeOnly) {
      ctx.beginPath();
      pathFn();
      ctx.strokeStyle = fill;
      ctx.lineWidth = 7;
      ctx.stroke();
    } else {
      strokeFill(pathFn, fill);
    }
    ctx.restore();
  };

  paint(bodyAlpha, bodyY, bodyRot, 1, () => pathBossBody(id), fillBossAccent(id, 'body'), false);

  if (hornClip && id === 5) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(-60, -100 * hornClip, 120, 100 * hornClip + 10);
    ctx.clip();
    paint(headAlpha, headY, headRot, 1, () => pathBossHead(id), fillBossAccent(id, 'head'), false);
    ctx.restore();
  } else {
    paint(headAlpha, headY, headRot, 1, () => pathBossHead(id), fillBossAccent(id, 'head'), false);
  }

  if (id === 5 && showTongue) {
    ctx.save();
    ctx.globalAlpha *= headAlpha;
    ctx.translate(0, headY);
    ctx.lineWidth = 2 / row.k;
    strokeFill(pathKrampusTongue, '#c0392b');
    ctx.restore();
  }

  if (row.hasTrophy || id === 4) {
    const strokeOnly = id === 2;
    paint(
      trophyAlpha,
      trophyY,
      0,
      trophyScale,
      () => pathBossTrophy(id),
      fillBossAccent(id, 'trophy'),
      strokeOnly,
    );
  }

  // B6: small white snow cap on the head / crown
  if (bodyAlpha > 0.4 && headAlpha > 0.4) {
    const capY = id === 3 ? -92 : id === 1 ? -94 : id === 2 ? -72 : id === 5 ? -88 : -90;
    ctx.save();
    ctx.globalAlpha *= Math.min(bodyAlpha, headAlpha) * 0.9;
    ctx.translate(0, headY + (capY - -76) * 0.15);
    ctx.beginPath();
    ctx.ellipse(0, capY, 10, 4.5, 0, Math.PI, 0, true);
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.fill();
    ctx.restore();
  }
}

function periodBeatState(now) {
  if (!periodFx) return null;
  const ms = now - periodFx.t0;
  if (ms >= PERIOD_BEAT_MS) {
    periodFx = null;
    return null;
  }
  return { ms, ...periodFx };
}

function drawBossSilhouetteAt(feetX, feetY, id, now, beat) {
  const row = bossRow(id);
  let k = row.k;
  const bob = beat ? 0 : Math.sin((now / BOSS_BOB_MS) * Math.PI * 2) * BOSS_BOB_PX;
  const figWpx = row.figW * k;

  // Ground ellipse before figure
  ctx.beginPath();
  ctx.ellipse(feetX, feetY + 1, 0.7 * figWpx, 5, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.fill();

  let opts = { showTongue: id === 5 };
  if (beat && beat.kind === 'trophy') {
    const ms = beat.ms;
    const from = beat.fromId;
    const to = beat.toId;
    // Outgoing
    if (ms < 620) {
      const sep = ms < 40 ? 0 : Math.min(1, (ms - 40) / 220);
      const fade = ms < 220 ? 1 : Math.max(0, 1 - (ms - 220) / 160);
      const tScale = ms < 40 ? 1 : Math.max(0, 1 - (ms - 40) / 580);
      const handY = -0.55 * 100 * bossRow(to).k;
      const trophyY = ms < 260
        ? -24 * sep
        : -24 + (handY + 24) * Math.min(1, (ms - 260) / 360);
      ctx.save();
      ctx.translate(feetX, feetY + bob);
      ctx.scale(bossRow(from).k, bossRow(from).k);
      drawBossParts(from, {
        bodyAlpha: fade,
        headAlpha: fade,
        trophyAlpha: bossRow(from).hasTrophy && ms < 620 ? 1 : 0,
        bodyY: 10 * sep,
        headY: -16 * sep,
        bodyRot: 0.12 * sep,
        headRot: -0.2 * sep,
        trophyY,
        trophyScale: Math.max(0.01, tScale * (ms < 40 ? 1 : 0.6 + 0.4 * (1 - sep))),
        showTongue: from === 5,
      });
      ctx.restore();
    }
    // Incoming
    if (ms >= 620) {
      const grow = Math.min(1, (ms - 620) / 200);
      const tGrow = ms < 620 ? 0 : Math.min(1, (ms - 620) / 160);
      k = bossRow(to).k;
      ctx.save();
      ctx.translate(feetX, feetY + bob);
      ctx.beginPath();
      ctx.rect(-80 * k, -100 * k * grow - 2, 160 * k, 100 * k * grow + 8);
      ctx.clip();
      ctx.scale(k, k);
      drawBossParts(to, {
        bodyAlpha: grow,
        headAlpha: grow,
        trophyAlpha: tGrow,
        trophyScale: tGrow,
        showTongue: to === 5,
      });
      ctx.restore();
    }
    return { k: bossRow(beat.ms >= 620 ? beat.toId : beat.fromId).k, id: beat.ms >= 620 ? beat.toId : beat.fromId };
  }

  if (beat && beat.kind === 'santaKrampus') {
    const ms = beat.ms;
    if (ms < 60) {
      ctx.save();
      ctx.translate(feetX, feetY + bob);
      ctx.scale(0.28, 0.28);
      ctx.lineWidth = 2 / 0.28;
      // white rim flash
      strokeFill(() => pathBossBody(4), null, '#f4f4f4');
      strokeFill(() => pathBossHead(4), null, '#f4f4f4');
      drawBossParts(4, { showTongue: false });
      ctx.restore();
      return { k: 0.28, id: 4 };
    }
    const kk = ms < 120 ? 0.28 : 0.28 + (0.07) * Math.min(1, (ms - 120) / 200);
    const hornClip = ms < 120 ? 0 : Math.min(1, (ms - 120) / 200);
    const showK = ms >= 60;
    ctx.save();
    ctx.translate(feetX, feetY + bob);
    ctx.scale(kk, kk);
    drawBossParts(showK ? 5 : 4, {
      hornClip: showK ? hornClip : null,
      showTongue: showK && hornClip > 0.55,
    });
    ctx.restore();
    return { k: kk, id: showK ? 5 : 4 };
  }

  ctx.save();
  ctx.translate(feetX, feetY + bob);
  ctx.scale(k, k);
  drawBossParts(id, opts);
  ctx.restore();
  return { k, id };
}

function drawBossTelegraph(now) {
  if (!boss || !hotspot) return;
  if (!(me.flags & P.FLAG_ENGAGED) && me.id) return;
  if (periodFx) return;
  if (castUi !== 'telegraph') return;
  const x = sx(hotspot.x);
  const y = sy(hotspot.y);
  const id = boss.castId >>> 0;
  const t = Math.max(0, Math.min(1, (BOSS_TELEGRAPH_TICKS - boss.ticksLeft) / BOSS_TELEGRAPH_TICKS));
  const flash = boss.ticksLeft <= 1;
  const alpha = flash ? 0.85 : 0.18 + 0.55 * t;
  const [ax, ay] = aimUnit(boss.aim);
  const len = P.ENTER_R * zoom;
  const fill = flash ? '#f4f4f4' : BOSS_CAST_ACCENT[Math.min(5, id)];

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = fill;
  ctx.strokeStyle = fill;

  if (id === 0) {
    // Wedge ±30° (≈5461 aim units) to 150, three banner strips
    const base = ((boss.aim >>> 0) % P.AIM_CIRCLE) * ((Math.PI * 2) / P.AIM_CIRCLE);
    const half = (Math.PI * 2) * (30 / 360);
    const strips = ['#c9a227', '#8c2f2f', '#6b7c3a'];
    for (let i = 0; i < 3; i++) {
      const a0 = base - half + (i * 2 * half) / 3;
      const a1 = base - half + ((i + 1) * 2 * half) / 3;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.arc(x, y, len, a0, a1);
      ctx.closePath();
      ctx.fillStyle = flash ? '#f4f4f4' : strips[i];
      ctx.fill();
    }
  } else if (id === 1 || id === 4) {
    const w = (id === 4 ? 55 : 40) * zoom;
    const hx = -ay;
    const hy = ax;
    const x1 = x + ax * len;
    const y1 = y + ay * len;
    ctx.beginPath();
    ctx.moveTo(x + hx * w * 0.5, y + hy * w * 0.5);
    ctx.lineTo(x - hx * w * 0.5, y - hy * w * 0.5);
    ctx.lineTo(x1 - hx * w * 0.5, y1 - hy * w * 0.5);
    ctx.lineTo(x1 + hx * w * 0.5, y1 + hy * w * 0.5);
    ctx.closePath();
    ctx.fill();
    if (id === 4 && !flash) {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x1, y1);
      ctx.strokeStyle = '#f0c84b';
      ctx.lineWidth = 2;
      ctx.globalAlpha = Math.min(1, alpha + 0.2);
      ctx.stroke();
    }
  } else if (id === 2) {
    // Disk with three gap sectors
    const gaps = 3;
    const gap = (Math.PI * 2) / (gaps * 4);
    for (let i = 0; i < gaps; i++) {
      const a0 = (i * Math.PI * 2) / gaps + gap;
      const a1 = ((i + 1) * Math.PI * 2) / gaps - gap;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.arc(x, y, len, a0, a1);
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = flash ? '#f4f4f4' : '#7dffb3';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, len, 0, Math.PI * 2);
    ctx.stroke();
    // hail flecks
    if (!flash) {
      ctx.strokeStyle = '#f7fbff';
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2 + t;
        ctx.beginPath();
        ctx.moveTo(x + Math.cos(a) * (len - 6), y + Math.sin(a) * (len - 6));
        ctx.lineTo(x + Math.cos(a) * (len + 4), y + Math.sin(a) * (len + 4));
        ctx.stroke();
      }
    }
  } else if (id === 3) {
    const cx = x + ax * 105 * zoom;
    const cy = y + ay * 105 * zoom;
    ctx.beginPath();
    ctx.arc(cx, cy, 45 * zoom, 0, Math.PI * 2);
    ctx.fill();
  } else if (id === 5) {
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, y, 125 * zoom, 0, Math.PI * 2);
    ctx.arc(x, y, 100 * zoom, 0, Math.PI * 2, true);
    ctx.fill('evenodd');
    ctx.strokeStyle = flash ? '#f4f4f4' : '#3a3a3a';
    ctx.beginPath();
    ctx.arc(x, y, 125 * zoom, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, 100 * zoom, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function drawBossFigure(now) {
  if (!boss || !hotspot) return;
  if (!(me.flags & P.FLAG_ENGAGED) && me.id) return;
  const feetX = sx(hotspot.x);
  const feetY = sy(hotspot.y);
  const beat = periodBeatState(now);
  const id = boss.castId >>> 0;
  drawBossSilhouetteAt(feetX, feetY, id, now, beat);
}

function drawBossHud(now) {
  if (!boss || !hotspot) return;
  if (!(me.flags & P.FLAG_ENGAGED) && me.id) return;
  const feetX = sx(hotspot.x);
  const feetY = sy(hotspot.y);
  const beat = periodFx ? { ms: now - periodFx.t0, ...periodFx } : null;
  const id = beat && beat.ms >= 620 ? beat.toId : boss.castId >>> 0;
  const k = BOSS_K[Math.min(5, id)];
  const top = feetY - 100 * k - 12;
  const left = feetX - BOSS_BAR_W / 2;

  // Suppress bars during period beat except HP wipe 700–1000
  let hpFrac = boss.hpBand / 255;
  let showCast = castUi === 'telegraph' && !periodFx;
  if (beat) {
    showCast = false;
    if (beat.ms < 700) hpFrac = 0;
    else hpFrac = Math.min(1, (beat.ms - 700) / 300) * (boss.hpBand / 255);
  }

  ctx.fillStyle = '#2a2320';
  ctx.fillRect(left, top, BOSS_BAR_W, BOSS_HP_H);
  ctx.fillStyle = '#b02a2a';
  ctx.fillRect(left, top, BOSS_BAR_W * hpFrac, BOSS_HP_H);
  ctx.strokeStyle = '#1a1a1a';
  ctx.lineWidth = 1;
  ctx.strokeRect(left, top, BOSS_BAR_W, BOSS_HP_H);

  const castTop = top + BOSS_HP_H + 2;
  // Reserve cast gap always
  if (showCast) {
    const t = Math.max(0, Math.min(1, (BOSS_TELEGRAPH_TICKS - boss.ticksLeft) / BOSS_TELEGRAPH_TICKS));
    const flash = boss.ticksLeft <= 1;
    ctx.fillStyle = '#2a2320';
    ctx.fillRect(left, castTop, BOSS_BAR_W, BOSS_CAST_H);
    ctx.fillStyle = flash ? '#f4f4f4' : BOSS_CAST_ACCENT[Math.min(5, id)];
    ctx.fillRect(left, castTop, BOSS_BAR_W * t, BOSS_CAST_H);
    ctx.strokeStyle = '#1a1a1a';
    ctx.strokeRect(left, castTop, BOSS_BAR_W, BOSS_CAST_H);
  }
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
  // D1–D2: silhouette, then telegraph under dots, then actors, then locked bars.
  drawBossFigure(t);
  drawBossTelegraph(t);

  const list = [];
  for (const e of ents.values()) {
    if (e.id === me.id) continue;
    list.push(e);
  }
  if (me.id) list.push(me);
  list.sort((a, b) => a.ry - b.ry);
  for (const e of list) drawActor(e, e === me);

  drawBossHud(t);

  stepSnow(snowNear, dt, t, 46, 20);
  paintSnow(snowNear, 1.65, 2.3, 'rgba(255,255,255,0.94)');
  // Dress fixture: re-pop only after a flourish has played, so first paint shows the boss.
  if (dressMode && useFx && performance.now() - useFx.t0 > USE_FX_MS + 2000) {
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
  // Stand off the hotspot centre so the boss silhouette (21–35 px) is not under the USE box.
  me.x = me.rx = ox - 55;
  me.y = me.ry = oy + 28;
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
  boss = { period: 0, phase: 0, castId: 0, aim: 8192, ticksLeft: 12, hpBand: 200 };
  prevBossKey = null;
  castUi = 'idle';
  prevTicksLeft = 0;
  noteBossFrame(boss);
  dressBossCycle = 0;
  balance = 42;
  // Space / E still cycles RESULT branches; auto-repop keeps C1 screenshotable without covering the boss on first paint.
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
  get periodFx() { return periodFx; },
  get castUi() { return castUi; },
  get dir() { return dir; },
  sendUse,
  sendCast,
  dressCycleBoss,
  aimOf,
  startUseFx,
};
