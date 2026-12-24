// Lean core-loop client: HELLO / MOVE / USE over the official bridge.
import { C, S, P, BOSS_ANCHORS } from './protocol.js';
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
const BOSS_NAMES = ['Grubnas the Goblin King', 'Arakokra', 'Medusa', 'The Tannenbaum', 'Santa', 'Krampus'];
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

// ADR-014: client-only falling presents inside the core hotspot ring.
// All clients sharing the hotspot seed the same field; collection is tab-local.
const PRESENT_COUNT = 20;
const PRESENT_CYCLE_TICKS = 200;
const PRESENT_FALL_TICKS = 16;
const PRESENT_REST_TICKS = 132;
const PRESENT_FADE_TICKS = 16;
const PRESENT_FALL_HEIGHT = 180; // world units above the landing point
const PRESENT_PICKUP_R = 18; // world units; local dot radius is 7
const PRESENT_BODY_W = 8;
const PRESENT_BODY_H = 7;
const PRESENT_LID_H = 2;
const PRESENT_RIBBON_W = 1.5;
const PRESENT_CATCH_MS = 320;
const PRESENT_BODY_COLOR = '#b02a2a';
const PRESENT_LID_COLOR = '#8e1b1b';
const PRESENT_RIBBON_COLOR = '#f0c84b';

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
/** Paper markup k, then display multiples: tier 1–4 at 2×, Santa 3×, Krampus 4×. */
const BOSS_K_MARKUP = [0.21, 0.21, 0.21, 0.21, 0.28, 0.35];
const BOSS_K_MUL = [2, 2, 2, 2, 3, 4];
const BOSS_K = BOSS_K_MARKUP.map((k, i) => k * BOSS_K_MUL[i]);
const BOSS_FILL = ['#6b4f2a', '#4a5560', '#1f6b4a', '#0d5c2e', '#8e1b1b', '#2a2420'];
const BOSS_CAST_ACCENT = ['#c9a227', '#8a8f86', '#7dffb3', '#f0c84b', '#e24b4b', '#3a3a3a'];
const BOSS_HAS_TROPHY = [true, true, true, true, true, false];

// Client-side wizard trophy beat (docs/client.md, 2026-12-20). No server entity/wire.
const WIZARD_K = 0.24;
const WIZARD_FIG_W = 34;
const WIZARD_TEXT_START_MS = 500;
const WIZARD_EXIT_MS = 500;
const WIZARD_MIN_TEXT_MS = 3500;
const WIZARD_MAX_TEXT_MS = 4200;
const WIZARD_ROBE = '#5b3a9a';
const WIZARD_HAT = '#3d2570';
const WIZARD_TRIM = '#d9c8f0';
const WIZARD_BEARD = '#f4f4f4';
const WIZARD_SKIN = '#e8d7c0';
const WIZARD_STAFF = '#7a5a3a';
const WIZARD_ORB_GOLD = '#c9a227';
const WIZARD_ORB_PURPLE = '#b48cff';
const WIZARD_SMOKE_COLORS = ['#8e5bd6', '#ba84ff', '#5834a0'];
const WIZARD_LINE_POOLS = [
  [
    "Grubnas the Goblin King's bell-crown, for strength!",
    "A bell-crown from Grubnas the Goblin King!",
    "That's one piece closer to the summoning!",
  ],
  [
    "A wing-cloak from the Arakokra, for strength!",
    "The Arakokra's wing-cloak, for the summoning!",
    "One wing-cloak, and the summoning draws near!",
  ],
  [
    "Medusa's snake-hat, for the summoning!",
    "A snake-hat from Medusa, for strength!",
    "That's another piece for the summoning!",
  ],
  [
    "The Tannenbaum's star, for the summoning!",
    "A star from the Tannenbaum, for strength!",
    "Another piece for the summoning!",
  ],
];
const WIZARD_SHARED_LINES = [
  'Just one more piece and he can be summoned!',
  'Another piece for the summoning!',
  'His summoning draws near!',
];

// Client-only Christmas market vendors (terrain-picture.md). Drawings and
// proximity speech bubbles only: no inventory, purchase, chat, or server entity.
const VENDOR_ENTER_R = 80;
const VENDOR_STAY_R = 95;
const VENDOR_FADE_IN_MS = 120;
const VENDOR_FADE_OUT_MS = 200;
const VENDOR_STALL_W = 58;
const VENDOR_STALL_H = 66;

// Client-only market townsfolk (README storyline). Drawings that walk the
// square and speak on proximity: no server entity, inventory, or wire.
const NPC_ENTER_R = 80;
const NPC_STAY_R = 95;
const NPC_TOP = 28;
const TOWNSFOLK = [
  {
    id: 'bell',
    name: 'Marta',
    color: '#c4a35a',
    line: "Grubnas stole the town's bell. He grew tired of the ringing and now uses it as a weapon!",
    path: [[4488, 5368], [4488, 5472], [4548, 5472], [4548, 5368]],
    speed: 26,
  },
  {
    id: 'arakokra',
    name: 'Lookout',
    color: '#8aa0b8',
    line: 'The Arakokra came down from the mountains. Watch the north snow if you hear wings.',
    path: [[4712, 5362], [4748, 5362], [4748, 5468], [4712, 5468]],
    speed: 24,
  },
  {
    id: 'nerissa',
    name: 'Fisher',
    color: '#3d8a78',
    line: 'Nerissa was promised an ocean and given a lake. She wants her revenge on the mere.',
    path: [[4556, 5488], [4644, 5488], [4644, 5510], [4556, 5510]],
    speed: 22,
  },
  {
    id: 'tannenbaum',
    name: 'Decorator',
    color: '#2f6b45',
    line: 'The Tannenbaum is the Christmas tree come to life. It walked off its own square.',
    path: [[4568, 5336], [4632, 5336], [4632, 5372], [4568, 5372]],
    speed: 20,
  },
  {
    id: 'wizard',
    name: 'Villager',
    color: '#9a6bb0',
    line: 'After each monster falls, a wizard appears to collect a piece so he can summon Santa. Or is he?',
    path: [[4668, 5328], [4704, 5328], [4704, 5378], [4668, 5378]],
    speed: 23,
  },
];
for (let i = 0; i < TOWNSFOLK.length; i++) {
  const n = TOWNSFOLK[i];
  n.npc = {
    id: n.id,
    name: n.name,
    line: n.line,
    enterR: NPC_ENTER_R,
    stayR: NPC_STAY_R,
    topOffset: NPC_TOP,
  };
  n.pathI = 0;
  n.x = n.path[0][0];
  n.y = n.path[0][1];
  n.rx = n.x;
  n.ry = n.y;
  n.hx = 1;
  n.hy = 0;
}

const $ = (s) => document.querySelector(s);
const canvas = $('#scene');
const ctx = canvas.getContext('2d');
const posEl = $('#pos');
const balEl = $('#bal');
const tickEl = $('#tick');
const presentsEl = $('#presents');
const presentsWrapEl = $('#presents-wrap');
const piecesEl = $('#pieces');
const piecesWrapEl = $('#pieces-wrap');
const toastEl = $('#toast');
const combatEl = $('#combat');
const bossNameEl = $('#boss-name');
const hpFillEl = $('#hp-fill');
const castFillEl = $('#cast-fill');
const mini = $('#minimap');
const mctx = mini.getContext('2d');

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
/** ADR-018: reliable story state ({ period, phase, castId, pieces, defeated }). Authoritative identity. */
/** @type {{ period: number, phase: number, castId: number, pieces: number, defeated: boolean } | null} */
let story = null;
// Ring skin fade: restart when period floor identity or boss anchor position jumps.
let ringFade = { key: '', start: 0 };
let balance = 0;
/** ADR-014: tab-local collected present count. Not server state or balance. */
let presents = 0;
let moveSeq = 0;
let useSeq = 0;
let dir = [0, 0];
const keys = new Set();
let toastTimer = 0;
let lastHud = 0;
/** @type {{ kind: 'result' | 'reject', outcome: number, t0: number } | null} */
let useFx = null;
/** @type {{ t0: number, x: number, y: number, hx: number, hy: number } | null} */
let throwFx = null;
const THROW_FX_MS = 420;
const THROW_FX_RANGE = 150;
const STUN_MS = 1000;
let stunUntil = 0;
let lastTelegraphAim = 0;
let dressMode = false;
let dressOutcome = 1;
/** @type {{ t0: number, fromId: number, toId: number, kind: 'spawn' | 'santaKrampus' } | null} */
let periodFx = null;
/** @type {{ t0: number, id: number } | null} */
let defeatFx = null;
/** @type {{ t0: number, fromId: number, toId: number, line: string, textMs: number, textEnd: number, exitStart: number, totalMs: number, anchorX: number, anchorY: number, puffs: Array<{ angle: number, dist: number, size: number, delay: number, rise: number, color: string }> } | null} */
let wizardFx = null;
/** @type {{ prop: { x: number, y: number, vendor: { id: string, name: string, line: string, enterR: number, stayR: number, topOffset: number } } | null, alpha: number }} */
let vendorTalk = { prop: null, alpha: 0 };
let prevBossKey = null;
let prevTicksLeft = 0;
/** @type {'idle' | 'telegraph' | 'recovery'} */
let castUi = 'idle';
let dressBossCycle = 0;
/** Deterministic present field for the current hotspot, or null before <c>HOTSPOT</c>. */
let presentField = null;
/** @type {Map<number, number>} present index -> cycle already collected in this tab */
let presentTaken = new Map();
/** @type {{ t0: number } | null} */
let catchFx = null;
let dressPresentStart = 0;
let dressPresentTickBase = 0;
/** Dress fixture has no socket, so the boss cast clock runs locally. */
let dressCastPhase = 0;
let dressCastSeenTick = 0;
let dressCastStart = 0;
/** Krampus cycles the six locked telegraphs. Live play derives the index from the telegraph tick. */
let krampusPattern = 5;
let krampusPatternLatched = false;
let dressKrampusSerial = 0;

function startUseFx(kind, outcome) {
  useFx = { kind, outcome: outcome >>> 0, t0: performance.now() };
}

function updatePresentsHud() {
  if (presentsEl) presentsEl.textContent = String(presents);
  if (presentsWrapEl) presentsWrapEl.classList.toggle('empty', presents <= 0);
}

/** Demo cheat: tab-local present grant. No wire, inventory, or server count. */
function giveDemoPresents() {
  presents += 100;
  updatePresentsHud();
  toast(`Demo: +100 presents (${presents})`);
}

function updatePiecesHud() {
  if (!piecesEl) return;
  const n = story ? story.pieces >>> 0 : 0;
  piecesEl.textContent = `${n}/${P.PIECES_TO_SANTA}`;
  if (piecesWrapEl) piecesWrapEl.classList.toggle('full', n >= P.PIECES_TO_SANTA);
}

/** Client input gate (ADR-014): opening a present spends one tab-local present. */
function consumePresent() {
  if (presents <= 0) {
    updatePresentsHud();
    toast('No presents');
    return false;
  }
  presents -= 1;
  updatePresentsHud();
  return true;
}

/** After an open, the same button throws the armed bolt. */
let presentArmed = false;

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
      presentArmed = false;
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
      collectPresents();
      latchKrampusPattern();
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
    case S.STORY: {
      const period = r.u8();
      const phase = r.u8();
      const castId = r.u8();
      const pieces = r.u8();
      const defeated = r.u8() !== 0;
      applyStory({ period, phase, castId, pieces, defeated });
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

function isStunned() {
  return stunUntil > 0 && performance.now() < stunUntil;
}

function updateDir() {
  let dx = 0;
  let dy = 0;
  if (!isStunned()) {
    if (keys.has('w') || keys.has('arrowup')) dy -= 1;
    if (keys.has('s') || keys.has('arrowdown')) dy += 1;
    if (keys.has('a') || keys.has('arrowleft')) dx -= 1;
    if (keys.has('d') || keys.has('arrowright')) dx += 1;
  }
  if (dx !== dir[0] || dy !== dir[1]) {
    dir = [dx, dy];
    if (!dressMode) send(new W(C.MOVE).u32(++moveSeq).f32(dx).f32(dy));
  }
}

function stepDressMove(dt) {
  if (!dressMode || !me.id || isStunned()) return;
  const dx = dir[0];
  const dy = dir[1];
  if (!dx && !dy) return;
  const len = Math.hypot(dx, dy);
  const step = P.SPEED * dt;
  me.x = Math.max(0, Math.min(P.WORLD_SIZE, me.x + (dx / len) * step));
  me.y = Math.max(0, Math.min(P.WORLD_SIZE, me.y + (dy / len) * step));
  me.hx = dx / len;
  me.hy = dy / len;
}

function sendUse() {
  if (!me.id) return;
  if (!consumePresent()) return;
  presentArmed = true;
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

/** Boss anchor when the local player is inside throw range 150, else null. */
function bossThrowTarget() {
  const st = currentStory();
  if (!st || st.defeated) return null;
  const anchor = anchorForPeriod(st.period);
  const dx = anchor.x - (me.x || me.rx);
  const dy = anchor.y - (me.y || me.ry);
  if (dx * dx + dy * dy > P.ENTER_R * P.ENTER_R) return null;
  return { x: anchor.x, y: anchor.y, dx, dy };
}

/** Throw direction: auto-aim at the boss in range, otherwise facing. */
function throwVector() {
  const target = bossThrowTarget();
  if (target) {
    const len = Math.hypot(target.dx, target.dy) || 1;
    return [target.dx / len, target.dy / len];
  }
  const hx = me.hx || 1;
  const hy = me.hy || 0;
  const len = Math.hypot(hx, hy) || 1;
  return [hx / len, hy / len];
}

function startThrowFx() {
  const [hx, hy] = throwVector();
  const x = Number.isFinite(me.rx) ? me.rx : me.x;
  const y = Number.isFinite(me.ry) ? me.ry : me.y;
  throwFx = { t0: performance.now(), x, y, hx, hy };
}

function sendCast() {
  if (!me.id) return;
  presentArmed = false;
  const [hx, hy] = throwVector();
  const aim = aimOf(hx, hy);
  startThrowFx();
  if (dressMode) {
    toast('Cast');
    return;
  }
  send(new W(C.CAST).i16(aim));
}

/** E/Space/F: open a present to arm, then the same button throws at the boss. */
function sendPresentAction() {
  if (!me.id) return;
  if (presentArmed) {
    sendCast();
    return;
  }
  sendUse();
}

function sendTownTeleport() {
  if (!me.id) return;
  if (dressMode) {
    me.x = me.rx = 4600;
    me.y = me.ry = 5400;
    cam.x = 4600;
    cam.y = 5400;
    toast('Town');
    return;
  }
  send(new W(C.TELEPORT));
  toast('Town');
}

function updateCombatHud() {
  const st = currentStory();
  if (!st || !(me.flags & P.FLAG_ENGAGED)) {
    combatEl.classList.add('hidden');
    combatEl.setAttribute('aria-hidden', 'true');
    return;
  }
  combatEl.classList.remove('hidden');
  combatEl.setAttribute('aria-hidden', 'false');
  bossNameEl.textContent = BOSS_NAMES[st.castId] || `Boss ${st.castId}`;
  // Locked HP/cast bars are canvas (40×4 / 40×3). DOM bars stay as fallback hidden by CSS.
  const hpBand = st.defeated ? 0 : (boss ? boss.hpBand : 255);
  if (hpFillEl) hpFillEl.style.width = `${(hpBand / 255) * 100}%`;
  if (castFillEl) {
    const telegraph = castUi === 'telegraph' && !periodFx && !st.defeated;
    const t = telegraph
      ? Math.max(0, Math.min(1, (BOSS_TELEGRAPH_TICKS - boss.ticksLeft) / BOSS_TELEGRAPH_TICKS))
      : 0;
    castFillEl.style.width = `${t * 100}%`;
  }
}

window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || !me.id) return;
  const k = e.key.toLowerCase();
  if (e.code === 'Space' || k === 'e' || k === 'f') {
    e.preventDefault();
    if (!e.repeat) sendPresentAction();
    return;
  }
  if (k === 'p') {
    e.preventDefault();
    if (!e.repeat) giveDemoPresents();
    return;
  }
  if (k === 't') {
    e.preventDefault();
    if (!e.repeat) sendTownTeleport();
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

// Valley picture (terrain-picture.md). Fills, chamfer, path, edge ink, props.
// Ring floors, snow counts, token paths, and the hotspot glow stay as they are.
// Static copy of the open-pads biome: snow default, pine shore, ice mere, cobble square.
// Sample cell centers. Do not fetch a map file.
const TERRAIN_CELL = 25;
const GRID = 400;
// ?dress=1 still stands on the old free-square west edge.
const FREE_CELL0 = 160;
const FREE_WORLD0 = FREE_CELL0 * TERRAIN_CELL;

const REGION_CRAG = 0;
const REGION_SNOW = 1;
const REGION_PINE = 2;
const REGION_ICE = 3;
const REGION_COBBLE = 4;
const REGION_FILL = ['#6e6258', '#d4e0ec', '#3d5c4a', '#b7c9d4', '#c4a574'];

function sdRoundedBox(x, y, cx, cy, bx, by, r) {
  const qx = Math.abs(x - cx) - bx + r;
  const qy = Math.abs(y - cy) - by + r;
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  return Math.min(Math.max(qx, qy), 0) + outside - r;
}

function insideEllipse(x, y, cx, cy, rx, ry) {
  const dx = (x - cx) / rx;
  const dy = (y - cy) / ry;
  return dx * dx + dy * dy <= 1;
}

function buildValley() {
  const cells = new Uint8Array(GRID * GRID);
  cells.fill(REGION_SNOW);
  for (let r = 0; r < GRID; r++) {
    const y = (r + 0.5) * TERRAIN_CELL;
    const row = r * GRID;
    for (let c = 0; c < GRID; c++) {
      const x = (c + 0.5) * TERRAIN_CELL;
      const basin = sdRoundedBox(x, y, 5000, 5000, 1000, 1000, 200);
      if (basin >= -100 && basin < 0) cells[row + c] = REGION_PINE;
      if (insideEllipse(x, y, 5400, 4600, 200, 140)) cells[row + c] = REGION_ICE;
      if (sdRoundedBox(x, y, 4600, 5400, 180, 130, 40) <= 0) cells[row + c] = REGION_COBBLE;
    }
  }
  return cells;
}

const valley = buildValley();
const REGION_RGB = REGION_FILL.map((hex) => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
});
let miniBase = null;

function regionAt(x, y) {
  const c = Math.floor(x / TERRAIN_CELL);
  const r = Math.floor(y / TERRAIN_CELL);
  if (c < 0 || r < 0 || c >= GRID || r >= GRID) return REGION_CRAG;
  return valley[r * GRID + c];
}

function chainSegments(segs) {
  const key = (x, y) => `${Math.round(x * 1000)},${Math.round(y * 1000)}`;
  const adj = new Map();
  const link = (k, i, atStart) => {
    let list = adj.get(k);
    if (!list) adj.set(k, (list = []));
    list.push({ i, atStart });
  };
  for (let i = 0; i < segs.length; i++) {
    link(key(segs[i].x0, segs[i].y0), i, true);
    link(key(segs[i].x1, segs[i].y1), i, false);
  }
  const used = new Uint8Array(segs.length);
  const lines = [];
  for (let s = 0; s < segs.length; s++) {
    if (used[s]) continue;
    used[s] = 1;
    const seg0 = segs[s];
    const pts = [
      { x: seg0.x0, y: seg0.y0, nx: seg0.nx, ny: seg0.ny },
      { x: seg0.x1, y: seg0.y1, nx: seg0.nx, ny: seg0.ny },
    ];
    let guard = 0;
    let grew = true;
    while (grew && guard++ < segs.length + 2) {
      grew = false;
      for (let end = 0; end < 2; end++) {
        const tip = end === 0 ? pts[0] : pts[pts.length - 1];
        const cands = adj.get(key(tip.x, tip.y));
        if (!cands) continue;
        for (let k = 0; k < cands.length; k++) {
          const cand = cands[k];
          if (used[cand.i]) continue;
          used[cand.i] = 1;
          const seg = segs[cand.i];
          const other = cand.atStart
            ? { x: seg.x1, y: seg.y1, nx: seg.nx, ny: seg.ny }
            : { x: seg.x0, y: seg.y0, nx: seg.nx, ny: seg.ny };
          tip.nx += seg.nx;
          tip.ny += seg.ny;
          if (end === 0) pts.unshift(other);
          else pts.push(other);
          grew = true;
          break;
        }
      }
    }
    let closed = false;
    if (pts.length > 2 && key(pts[0].x, pts[0].y) === key(pts[pts.length - 1].x, pts[pts.length - 1].y)) {
      pts[0].nx += pts[pts.length - 1].nx;
      pts[0].ny += pts[pts.length - 1].ny;
      pts.pop();
      closed = true;
    }
    lines.push({ pts, closed });
  }
  return lines;
}

function addOffset(path, pts, dist, closed) {
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const len = Math.hypot(p.nx, p.ny) || 1;
    const x = p.x + (p.nx / len) * dist;
    const y = p.y + (p.ny / len) * dist;
    if (i === 0) path.moveTo(x, y);
    else path.lineTo(x, y);
  }
  if (closed) path.closePath();
}

// Marching squares on cell centers. A stair becomes a 45° cut of half a cell.
// Lip sits on open snow; the seam sits on the other side of every change.
function buildChamfer() {
  const snowSegs = [];
  const otherSegs = [];
  for (let r = 0; r < GRID - 1; r++) {
    for (let c = 0; c < GRID - 1; c++) {
      const tl = valley[r * GRID + c];
      const tr = valley[r * GRID + c + 1];
      const bl = valley[(r + 1) * GRID + c];
      const br = valley[(r + 1) * GRID + c + 1];
      if (tl === tr && tr === bl && bl === br) continue;
      const x0 = TERRAIN_CELL * c + TERRAIN_CELL / 2;
      const y0 = TERRAIN_CELL * r + TERRAIN_CELL / 2;
      const mid = [
        [x0 + TERRAIN_CELL / 2, y0],
        [x0 + TERRAIN_CELL, y0 + TERRAIN_CELL / 2],
        [x0 + TERRAIN_CELL / 2, y0 + TERRAIN_CELL],
        [x0, y0 + TERRAIN_CELL / 2],
      ];
      const cross = [];
      if (tl !== tr) cross.push(0);
      if (tr !== br) cross.push(1);
      if (bl !== br) cross.push(2);
      if (tl !== bl) cross.push(3);
      const pairs = [];
      if (cross.length === 2) pairs.push([cross[0], cross[1]]);
      else if (cross.length === 4 && tl === br && tr === bl) pairs.push([0, 3], [1, 2]);
      else {
        const gx = x0 + TERRAIN_CELL / 2;
        const gy = y0 + TERRAIN_CELL / 2;
        for (let e = 0; e < cross.length; e++) pairs.push(['c', cross[e], gx, gy]);
      }
      for (let p = 0; p < pairs.length; p++) {
        const pair = pairs[p];
        let xA, yA, xB, yB;
        if (pair[0] === 'c') {
          xA = pair[2];
          yA = pair[3];
          xB = mid[pair[1]][0];
          yB = mid[pair[1]][1];
        } else {
          xA = mid[pair[0]][0];
          yA = mid[pair[0]][1];
          xB = mid[pair[1]][0];
          yB = mid[pair[1]][1];
        }
        const dx = xB - xA;
        const dy = yB - yA;
        const len = Math.hypot(dx, dy);
        if (len < 1e-6) continue;
        let nx = -dy / len;
        let ny = dx / len;
        const mx = (xA + xB) / 2;
        const my = (yA + yB) / 2;
        const ahead = regionAt(mx + nx * 14, my + ny * 14);
        const behind = regionAt(mx - nx * 14, my - ny * 14);
        let snow = false;
        if (ahead === REGION_SNOW && behind !== REGION_SNOW) snow = true;
        else if (behind === REGION_SNOW && ahead !== REGION_SNOW) {
          nx = -nx;
          ny = -ny;
          snow = true;
        }
        const seg = { x0: xA, y0: yA, x1: xB, y1: yB, nx, ny };
        if (snow) snowSegs.push(seg);
        else otherSegs.push(seg);
      }
    }
  }
  const lip = new Path2D();
  const seam = new Path2D();
  const snowLines = chainSegments(snowSegs);
  for (let i = 0; i < snowLines.length; i++) {
    addOffset(lip, snowLines[i].pts, 4, snowLines[i].closed);
    addOffset(seam, snowLines[i].pts, -2, snowLines[i].closed);
  }
  const otherLines = chainSegments(otherSegs);
  for (let i = 0; i < otherLines.length; i++) {
    addOffset(seam, otherLines[i].pts, 0, otherLines[i].closed);
  }
  return { lip, seam };
}

const chamfer = buildChamfer();

function bezierPoint(t, p0, p1, p2, p3) {
  const u = 1 - t;
  return [
    u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
    u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
  ];
}

function bezierTangent(t, p0, p1, p2, p3) {
  const u = 1 - t;
  return [
    3 * u * u * (p1[0] - p0[0]) + 6 * u * t * (p2[0] - p1[0]) + 3 * t * t * (p3[0] - p2[0]),
    3 * u * u * (p1[1] - p0[1]) + 6 * u * t * (p2[1] - p1[1]) + 3 * t * t * (p3[1] - p2[1]),
  ];
}

// Square mouth to mere shore. Widths flare to 110 over the first and last 80 units.
function buildRibbon(halfNominal) {
  const p0 = [4730, 5270];
  const p1 = [4866, 5036];
  const p2 = [5150, 4950];
  const p3 = [5285, 4715];
  const n = 32;
  const pts = new Array(n + 1);
  const normals = new Array(n + 1);
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pts[i] = bezierPoint(t, p0, p1, p2, p3);
    const tan = bezierTangent(t, p0, p1, p2, p3);
    const len = Math.hypot(tan[0], tan[1]) || 1;
    normals[i] = [-tan[1] / len, tan[0] / len];
  }
  const cum = new Array(n + 1);
  cum[0] = 0;
  for (let i = 1; i <= n; i++) {
    cum[i] = cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  const total = cum[n];
  const mouth = 110 / 72;
  const path = new Path2D();
  const left = new Array(n + 1);
  const right = new Array(n + 1);
  for (let i = 0; i <= n; i++) {
    const fromEnd = Math.min(cum[i], total - cum[i]);
    const scale = fromEnd >= 80 ? 1 : mouth + (1 - mouth) * (fromEnd / 80);
    const half = halfNominal * scale;
    left[i] = [pts[i][0] + normals[i][0] * half, pts[i][1] + normals[i][1] * half];
    right[i] = [pts[i][0] - normals[i][0] * half, pts[i][1] - normals[i][1] * half];
  }
  path.moveTo(left[0][0], left[0][1]);
  for (let i = 1; i <= n; i++) path.lineTo(left[i][0], left[i][1]);
  for (let i = n; i >= 0; i--) path.lineTo(right[i][0], right[i][1]);
  path.closePath();
  return path;
}

const pathOuter = buildRibbon(36);
const pathInner = buildRibbon(24);

function addTri(path, ax, ay, bx, by, cx, cy) {
  path.moveTo(ax, ay);
  path.lineTo(bx, by);
  path.lineTo(cx, cy);
  path.closePath();
}

function addDisc(path, cx, cy, r) {
  path.moveTo(cx + r, cy);
  path.arc(cx, cy, r, 0, Math.PI * 2);
  path.closePath();
}

function addBranch(path, x0, y0, x1, y1, thick) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  const nx = (-dy / len) * thick;
  const ny = (dx / len) * thick;
  path.moveTo(x0 + nx, y0 + ny);
  path.lineTo(x1 + nx * 0.45, y1 + ny * 0.45);
  path.lineTo(x1 - nx * 0.45, y1 - ny * 0.45);
  path.lineTo(x0 - nx, y0 - ny);
  path.closePath();
}

// Local +y is screen-up (decreasing world y). Anchor is the bottom center.
function makeTree() {
  const body = new Path2D();
  body.rect(-4, 0, 8, 20);
  addTri(body, -20, 14, 20, 14, 0, 52);
  addTri(body, -15, 40, 15, 40, 0, 76);
  addTri(body, -10, 62, 10, 62, 0, 96);
  const cap = new Path2D();
  addTri(cap, -3.2, 84, 3.2, 84, 0, 96);
  return [
    { color: '#1d2a2e', path: body },
    { color: '#f4f8fa', path: cap },
  ];
}

function makePine() {
  const body = new Path2D();
  body.rect(-2, 0, 4, 16);
  addTri(body, -18, 12, 18, 12, 0, 44);
  addTri(body, -13, 34, 13, 34, 0, 64);
  addTri(body, -8, 54, 8, 54, 0, 80);
  const cap = new Path2D();
  addTri(cap, -2.8, 70, 2.8, 70, 0, 80);
  return [
    { color: '#1d2a2e', path: body },
    { color: '#f4f8fa', path: cap },
  ];
}

// Trunk plus four forked branches, 40 × 76. Local +y is screen-up.
function makeBareTree() {
  const wood = new Path2D();
  wood.rect(-2.6, 0, 5.2, 34);
  addBranch(wood, 0, 28, -16, 50, 1.7);
  addBranch(wood, 0, 31, 15, 54, 1.6);
  addBranch(wood, 0, 36, -9, 66, 1.35);
  addBranch(wood, 0, 38, 8, 68, 1.3);
  addBranch(wood, -16, 50, -20, 64, 1.1);
  addBranch(wood, -16, 50, -8, 62, 1.05);
  addBranch(wood, 15, 54, 20, 66, 1.1);
  addBranch(wood, 15, 54, 8, 64, 1.05);
  addBranch(wood, -9, 66, -15, 76, 0.95);
  addBranch(wood, 8, 68, 14, 76, 0.95);
  return [{ color: '#3a2a22', path: wood }];
}

function makeDeer() {
  const body = new Path2D();
  body.rect(-7.2, 0, 1.7, 9);
  body.rect(-2.4, 0, 1.7, 9);
  body.rect(2.2, 0, 1.7, 9);
  body.rect(6.4, 0, 1.7, 9);
  body.moveTo(-9.2, 8);
  body.quadraticCurveTo(-10.4, 16.2, -6.2, 17.2);
  body.lineTo(7.2, 17.6);
  body.quadraticCurveTo(10.4, 16.4, 9.2, 10.2);
  body.lineTo(-8.2, 8.8);
  body.closePath();
  body.moveTo(6.2, 16.2);
  body.lineTo(10.4, 22.4);
  body.lineTo(13.2, 21.2);
  body.lineTo(11.2, 16.4);
  body.closePath();
  addDisc(body, 13.4, 21.6, 2.5);
  const antler = new Path2D();
  addBranch(antler, 12.4, 23.6, 11.1, 30.2, 0.7);
  addBranch(antler, 11.1, 30.2, 8.6, 33.6, 0.55);
  addBranch(antler, 11.1, 30.2, 13.3, 33.2, 0.5);
  addBranch(antler, 13.6, 23.8, 15.5, 29.6, 0.65);
  addBranch(antler, 15.5, 29.6, 14.1, 33.1, 0.5);
  addBranch(antler, 15.5, 29.6, 17.3, 32.6, 0.5);
  return [
    { color: '#6e4a32', path: body },
    { color: '#cbb892', path: antler },
  ];
}

function makeFox() {
  const body = new Path2D();
  body.rect(-5.2, 0, 1.35, 6);
  body.rect(-1.6, 0, 1.35, 6);
  body.rect(2.1, 0, 1.35, 6);
  body.rect(5.1, 0, 1.35, 6);
  body.moveTo(-6.2, 5.2);
  body.quadraticCurveTo(-7.2, 11.2, -3.2, 12.1);
  body.lineTo(6.1, 12.1);
  body.quadraticCurveTo(8.2, 11.1, 7.1, 7.1);
  body.closePath();
  body.moveTo(5.2, 11.1);
  body.lineTo(9.2, 13.2);
  body.lineTo(10.6, 11.4);
  body.lineTo(7.2, 9.4);
  body.closePath();
  addTri(body, 8.1, 13.1, 9.3, 16.6, 10.3, 13.1);
  const tail = new Path2D();
  tail.moveTo(-6.1, 8.1);
  tail.quadraticCurveTo(-12.2, 8.2, -13.2, 12.1);
  tail.quadraticCurveTo(-10.1, 14.2, -6.1, 11.2);
  tail.closePath();
  const tip = new Path2D();
  addDisc(tip, -12.5, 12.5, 1.6);
  return [
    { color: '#c45a28', path: body },
    { color: '#b44e20', path: tail },
    { color: '#f4efe6', path: tip },
  ];
}

function makeHare() {
  const body = new Path2D();
  body.rect(-3.1, 0, 1.5, 5.4);
  body.rect(1.1, 0, 1.5, 5.4);
  addDisc(body, 0, 8.4, 5.1);
  addDisc(body, 4.0, 10.8, 2.9);
  body.moveTo(3.0, 12.6);
  body.quadraticCurveTo(2.0, 21.6, 3.9, 22.2);
  body.quadraticCurveTo(5.4, 20.4, 4.6, 13.2);
  body.closePath();
  body.moveTo(4.4, 12.2);
  body.quadraticCurveTo(5.4, 21.0, 7.0, 20.6);
  body.quadraticCurveTo(7.5, 18.6, 5.6, 12.6);
  body.closePath();
  const belly = new Path2D();
  addDisc(belly, -0.3, 7.6, 2.8);
  const tail = new Path2D();
  addDisc(tail, -5.0, 8.6, 1.9);
  return [
    { color: '#6a513c', path: body },
    { color: '#efe4d4', path: belly },
    { color: '#f4efe6', path: tail },
  ];
}

function makeRoof(which) {
  const left = new Path2D();
  left.moveTo(-48, 0);
  left.lineTo(0, 0);
  left.lineTo(0, 64);
  left.lineTo(-48, 34);
  left.closePath();
  const right = new Path2D();
  right.moveTo(0, 0);
  right.lineTo(48, 0);
  right.lineTo(48, 34);
  right.lineTo(0, 64);
  right.closePath();
  const cap = new Path2D();
  cap.moveTo(-22, 46);
  cap.lineTo(0, 64);
  cap.lineTo(22, 46);
  cap.lineTo(0, 54);
  cap.closePath();
  const parts = [
    { color: '#4a3831', path: left },
    { color: '#332725', path: right },
    { color: '#f4f8fa', path: cap },
  ];
  if (which === 'west' || which === 'east') {
    const win = new Path2D();
    win.rect(which === 'west' ? -27 : 21, 12, 6, 8);
    parts.push({ color: '#e8a060', path: win });
  }
  if (which === 'mid') {
    const chimney = new Path2D();
    chimney.rect(8, 50, 10, 16);
    parts.push({ color: '#241c18', path: chimney });
  }
  return parts;
}

function makeStall() {
  const wood = new Path2D();
  wood.rect(-20, 0, 4, 28);
  wood.rect(16, 0, 4, 28);
  wood.rect(-18, 11, 36, 5);
  const awning = new Path2D();
  awning.moveTo(-22, 24);
  awning.lineTo(22, 24);
  awning.lineTo(13, 38);
  awning.lineTo(-13, 38);
  awning.closePath();
  return [
    { color: '#3a2a22', path: wood },
    { color: '#9c4036', path: awning },
  ];
}

// Client-only market vendor stalls: 58 x 66 cached flat paths. Feet at (0, 0),
// local +y is screen-up, same billboard convention as the other props.
function makeVendorStall(kind) {
  const themes = {
    cocoa: {
      awning: '#6f3b2a',
      stripe: '#f0d9b5',
      body: '#7a4a2e',
      hat: '#f0d9b5',
      item: '#f4e6cc',
      itemAccent: '#5a2f20',
    },
    candy: {
      awning: '#b02a2a',
      stripe: '#f4f4f4',
      body: '#f4f4f4',
      hat: '#b02a2a',
      item: '#f4f4f4',
      itemAccent: '#b02a2a',
    },
    gingerbread: {
      awning: '#2f6b45',
      stripe: '#e0b050',
      body: '#3a7a50',
      hat: '#f0d9b5',
      item: '#a66a3a',
      itemAccent: '#f4f4f4',
    },
  };
  const theme = themes[kind] || themes.cocoa;

  const wood = new Path2D();
  wood.rect(-27, 0, 4, 50);
  wood.rect(23, 0, 4, 50);
  wood.rect(-26, 13, 52, 6);
  wood.rect(-22, 0, 44, 5);

  const body = new Path2D();
  body.moveTo(-9, 19);
  body.quadraticCurveTo(-9, 35, -6, 36);
  body.lineTo(6, 36);
  body.quadraticCurveTo(9, 35, 9, 19);
  body.closePath();

  const skin = new Path2D();
  addDisc(skin, 0, 40, 4.5);
  addDisc(skin, -11, 22, 2.2);
  addDisc(skin, 11, 22, 2.2);

  const hat = new Path2D();
  if (kind === 'candy') {
    hat.moveTo(-5, 43);
    hat.lineTo(5, 43);
    hat.lineTo(0, 50);
    hat.closePath();
  } else if (kind === 'gingerbread') {
    hat.rect(-5, 43, 10, 3);
    hat.rect(-6, 46, 12, 4);
  } else {
    hat.moveTo(-5, 43);
    hat.lineTo(5, 43);
    hat.lineTo(4, 49);
    hat.lineTo(-4, 49);
    hat.closePath();
  }

  const awning = new Path2D();
  awning.moveTo(-29, 50);
  awning.lineTo(29, 50);
  awning.lineTo(18, 66);
  awning.lineTo(-18, 66);
  awning.closePath();

  const stripes = new Path2D();
  const addStripe = (x0, x1) => {
    const t = 18 / 29;
    stripes.moveTo(x0, 50);
    stripes.lineTo(x1, 50);
    stripes.lineTo(x1 * t, 66);
    stripes.lineTo(x0 * t, 66);
    stripes.closePath();
  };
  addStripe(-22, -14);
  addStripe(-4, 4);
  addStripe(14, 22);

  const goods = new Path2D();
  const goodsAccent = new Path2D();
  if (kind === 'candy') {
    // Candy cane: white hooked stick with red bands.
    goods.rect(14, 20, 4, 15);
    goods.rect(14, 31, 8, 4);
    goods.rect(18, 27, 4, 8);
    goodsAccent.moveTo(14, 23);
    goodsAccent.lineTo(18, 24.5);
    goodsAccent.lineTo(18, 27);
    goodsAccent.lineTo(14, 25.5);
    goodsAccent.closePath();
    goodsAccent.moveTo(14, 29);
    goodsAccent.lineTo(18, 30.5);
    goodsAccent.lineTo(18, 33);
    goodsAccent.lineTo(14, 31.5);
    goodsAccent.closePath();
  } else if (kind === 'gingerbread') {
    // Gingerbread figure with white icing eyes and buttons.
    addDisc(goods, 18, 34, 3.5);
    goods.rect(16, 25, 4, 6);
    goods.rect(12, 28, 12, 2.4);
    goods.rect(14.5, 20, 2.4, 6);
    goods.rect(19.1, 20, 2.4, 6);
    addDisc(goodsAccent, 16.7, 35.2, 0.6);
    addDisc(goodsAccent, 19.3, 35.2, 0.6);
    addDisc(goodsAccent, 18, 29.5, 0.6);
    addDisc(goodsAccent, 18, 27, 0.6);
  } else {
    // Hot chocolate mug with a dark cocoa rim.
    goods.rect(13, 20, 10, 10);
    goods.rect(22, 22, 4, 5);
    goodsAccent.rect(13, 27, 10, 3);
  }

  return [
    { color: '#3a2a22', path: wood },
    { color: theme.body, path: body },
    { color: '#e8d7c0', path: skin },
    { color: theme.hat, path: hat },
    { color: theme.item, path: goods },
    { color: theme.itemAccent, path: goodsAccent },
    { color: theme.awning, path: awning },
    { color: theme.stripe, path: stripes },
  ];
}

const treeParts = makeTree();
const pineParts = makePine();
const bareTreeParts = makeBareTree();
const deerParts = makeDeer();
const foxParts = makeFox();
const hareParts = makeHare();
const stallParts = makeStall();
const cocoaStallParts = makeVendorStall('cocoa');
const candyStallParts = makeVendorStall('candy');
const gingerbreadStallParts = makeVendorStall('gingerbread');
const PROPS = [
  { x: 4600, y: 5400, w: 40, parts: treeParts },
  { x: 4440, y: 5290, w: 96, parts: makeRoof('west') },
  { x: 4540, y: 5290, w: 96, parts: makeRoof('mid') },
  { x: 4640, y: 5290, w: 96, parts: makeRoof('east') },
  { x: 4707, y: 5191, w: 44, parts: stallParts },
  { x: 4809, y: 5293, w: 44, parts: stallParts },
  {
    x: 4435, y: 5440, w: VENDOR_STALL_W, parts: cocoaStallParts,
    vendor: {
      id: 'cocoa',
      name: 'Hot Chocolate',
      line: "Here's your overpriced hot chocolate!",
      enterR: VENDOR_ENTER_R,
      stayR: VENDOR_STAY_R,
      topOffset: VENDOR_STALL_H,
    },
  },
  {
    x: 4600, y: 5535, w: VENDOR_STALL_W, parts: candyStallParts,
    vendor: {
      id: 'candy',
      name: 'Candy Cane',
      line: "Here's a candy cane!",
      enterR: VENDOR_ENTER_R,
      stayR: VENDOR_STAY_R,
      topOffset: VENDOR_STALL_H,
    },
  },
  {
    x: 4765, y: 5435, w: VENDOR_STALL_W, parts: gingerbreadStallParts,
    vendor: {
      id: 'gingerbread',
      name: 'Gingerbread',
      line: "Here's a gingerbread man!",
      enterR: VENDOR_ENTER_R,
      stayR: VENDOR_STAY_R,
      topOffset: VENDOR_STALL_H,
    },
  },
  { x: 5217, y: 4672, w: 36, parts: pineParts },
  { x: 5327, y: 4783, w: 36, parts: pineParts },
  { x: 5320, y: 4442, w: 36, parts: pineParts },
  { x: 5480, y: 4442, w: 36, parts: pineParts },
  { x: 5610, y: 4570, w: 40, parts: bareTreeParts },
  { x: 5610, y: 4670, w: 40, parts: bareTreeParts },
];

// Client-only woodland scatter. Same billboard convention as the landmark props:
// drawings, not ents, not collidable, not on the wire.
const TRAIL_P0 = [4730, 5270];
const TRAIL_P1 = [4866, 5036];
const TRAIL_P2 = [5150, 4950];
const TRAIL_P3 = [5285, 4715];
const SCATTER_LANDMARKS = [
  [4600, 5400], [5217, 4672], [5327, 4783], [5320, 4442], [5480, 4442],
  [5610, 4570], [5610, 4670],
];
const SCATTER_BOSSES = [[5000, 4350], [5000, 5650]];

function distToTrail(x, y) {
  let best = Infinity;
  for (let i = 0; i <= 28; i++) {
    const pt = bezierPoint(i / 28, TRAIL_P0, TRAIL_P1, TRAIL_P2, TRAIL_P3);
    const d = Math.hypot(x - pt[0], y - pt[1]);
    if (d < best) best = d;
  }
  return best;
}

function scatterBlocked(x, y, tall) {
  if (x < 80 || y < 80 || x > 9920 || y > 9920) return true;
  const region = regionAt(x, y);
  if (region === REGION_COBBLE || region === REGION_ICE || region === REGION_CRAG) return true;
  if (Math.hypot(x - 4600, y - 5400) < 280) return true;
  if (insideEllipse(x, y, 5400, 4600, 236, 176)) return true;
  // Trees grow screen-up, so a south-side trunk can still cover the ribbon.
  if (distToTrail(x, y) < (tall ? 176 : 88)) return true;
  for (let i = 0; i < SCATTER_LANDMARKS.length; i++) {
    const p = SCATTER_LANDMARKS[i];
    if (Math.hypot(x - p[0], y - p[1]) < 56) return true;
  }
  for (let i = 0; i < SCATTER_BOSSES.length; i++) {
    const p = SCATTER_BOSSES[i];
    if (Math.hypot(x - p[0], y - p[1]) < 150) return true;
  }
  return false;
}

function scatterValleyDressing() {
  const rng = mulberry32(0x51ced7);
  const extra = [];
  const step = 118;
  for (let gy = 90; gy < 9910; gy += step) {
    for (let gx = 90; gx < 9910; gx += step) {
      const x = gx + (rng() - 0.5) * 72;
      const y = gy + (rng() - 0.5) * 72;
      const pine = regionAt(x, y) === REGION_PINE;
      const treeChance = pine ? 0.82 : 0.64;
      const animalChance = pine ? 0.08 : 0.18;
      const roll = rng();
      const flip = rng() < 0.5;
      const scale = 0.86 + rng() * 0.28;
      if (roll < treeChance) {
        if (scatterBlocked(x, y, true)) continue;
        const bare = rng() < (pine ? 0.12 : 0.24);
        extra.push({
          x,
          y,
          w: bare ? 40 : 36,
          scale,
          flip,
          parts: bare ? bareTreeParts : pineParts,
        });
      } else if (roll < treeChance + animalChance) {
        if (scatterBlocked(x, y, false)) continue;
        const kind = rng();
        const bob = rng() * Math.PI * 2;
        const wander = {
          hx: x,
          hy: y,
          tx: x,
          ty: y,
          wait: rng() * 1.4,
          spd: kind < 0.42 ? 16 : kind < 0.74 ? 20 : 14,
          reach: kind < 0.42 ? 28 : kind < 0.74 ? 22 : 16,
        };
        if (kind < 0.42) extra.push({ x, y, w: 24, flip, bob, wander, parts: deerParts });
        else if (kind < 0.74) extra.push({ x, y, w: 20, flip, bob, wander, parts: foxParts });
        else extra.push({ x, y, w: 16, flip, bob, wander, parts: hareParts });
      }
    }
  }
  return extra;
}

for (let i = 0, extra = scatterValleyDressing(); i < extra.length; i++) PROPS.push(extra[i]);

function propInView(p) {
  const pad = 130;
  const hw = CW / (2 * zoom) + pad;
  const hh = CH / (2 * zoom) + pad;
  return Math.abs(p.x - cam.x) <= hw && Math.abs(p.y - cam.y) <= hh;
}

function pickAnimalTarget(p) {
  const w = p.wander;
  for (let i = 0; i < 8; i++) {
    const ang = Math.random() * Math.PI * 2;
    const dist = 6 + Math.random() * w.reach;
    const tx = w.hx + Math.cos(ang) * dist;
    const ty = w.hy + Math.sin(ang) * dist;
    if (!scatterBlocked(tx, ty, false)) {
      w.tx = tx;
      w.ty = ty;
      return;
    }
  }
  w.tx = w.hx;
  w.ty = w.hy;
}

function stepAnimals(dt) {
  for (let i = 0; i < PROPS.length; i++) {
    const p = PROPS[i];
    const w = p.wander;
    if (!w) continue;
    if (w.wait > 0) {
      w.wait -= dt;
      continue;
    }
    const dx = w.tx - p.x;
    const dy = w.ty - p.y;
    const d = Math.hypot(dx, dy);
    if (d < 1.2) {
      w.wait = 0.6 + Math.random() * 1.8;
      pickAnimalTarget(p);
      continue;
    }
    const step = Math.min(d, w.spd * dt);
    p.x += (dx / d) * step;
    p.y += (dy / d) * step;
    p.flip = dx < 0;
  }
}

function stepTownsfolk(dt) {
  for (let i = 0; i < TOWNSFOLK.length; i++) {
    const n = TOWNSFOLK[i];
    const dest = n.path[n.pathI];
    const dx = dest[0] - n.x;
    const dy = dest[1] - n.y;
    const d = Math.hypot(dx, dy);
    if (d < 2) {
      n.pathI = (n.pathI + 1) % n.path.length;
    } else {
      const step = Math.min(d, n.speed * dt);
      n.x += (dx / d) * step;
      n.y += (dy / d) * step;
      n.hx = dx / d;
      n.hy = dy / d;
    }
    n.rx = n.x;
    n.ry = n.y;
  }
}

function withWorld(draw) {
  ctx.save();
  ctx.translate(CW / 2, CH / 2);
  ctx.scale(zoom, zoom);
  ctx.translate(-cam.x, -cam.y);
  draw();
  ctx.restore();
}

function drawRegionRuns() {
  const x0 = cam.x - CW / (2 * zoom);
  const y0 = cam.y - CH / (2 * zoom);
  const x1 = cam.x + CW / (2 * zoom);
  const y1 = cam.y + CH / (2 * zoom);
  const c0 = Math.max(0, Math.floor(x0 / TERRAIN_CELL) - 1);
  const r0 = Math.max(0, Math.floor(y0 / TERRAIN_CELL) - 1);
  const c1 = Math.min(GRID - 1, Math.floor(x1 / TERRAIN_CELL) + 1);
  const r1 = Math.min(GRID - 1, Math.floor(y1 / TERRAIN_CELL) + 1);
  const cellPx = TERRAIN_CELL * zoom;
  for (let r = r0; r <= r1; r++) {
    const row = r * GRID;
    let c = c0;
    while (c <= c1) {
      const region = valley[row + c];
      let c2 = c + 1;
      while (c2 <= c1 && valley[row + c2] === region) c2++;
      ctx.fillStyle = REGION_FILL[region];
      ctx.fillRect(sx(c * TERRAIN_CELL), sy(r * TERRAIN_CELL), (c2 - c) * cellPx + 1, cellPx + 1);
      c = c2;
    }
  }
}

function traceRoundedBox(cx, cy, bx, by, r) {
  ctx.beginPath();
  ctx.moveTo(cx - bx + r, cy - by);
  ctx.lineTo(cx + bx - r, cy - by);
  ctx.arcTo(cx + bx, cy - by, cx + bx, cy - by + r, r);
  ctx.lineTo(cx + bx, cy + by - r);
  ctx.arcTo(cx + bx, cy + by, cx + bx - r, cy + by, r);
  ctx.lineTo(cx - bx + r, cy + by);
  ctx.arcTo(cx - bx, cy + by, cx - bx, cy + by - r, r);
  ctx.lineTo(cx - bx, cy - by + r);
  ctx.arcTo(cx - bx, cy - by, cx - bx + r, cy - by, r);
  ctx.closePath();
}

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
  ctx.fillStyle = REGION_FILL[REGION_SNOW];
  ctx.fillRect(0, 0, CW, CH);
  drawRegionRuns();
  withWorld(() => {
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(244, 248, 250, 0.55)';
    ctx.lineWidth = 8;
    ctx.stroke(chamfer.lip);
    ctx.strokeStyle = 'rgba(42, 58, 64, 0.18)';
    ctx.lineWidth = 4;
    ctx.stroke(chamfer.seam);
    ctx.fillStyle = 'rgba(28, 40, 48, 0.06)';
    ctx.fill(pathOuter);
    ctx.fillStyle = 'rgba(28, 40, 48, 0.10)';
    ctx.fill(pathInner);
  });
  ctx.strokeStyle = 'rgba(196,163,90,0.35)';
  ctx.lineWidth = 2;
  ctx.strokeRect(sx(0), sy(0), P.WORLD_SIZE * zoom, P.WORLD_SIZE * zoom);
}

function drawEdgeInk() {
  withWorld(() => {
    ctx.lineJoin = 'round';
    ctx.lineCap = 'butt';
    traceRoundedBox(4600, 5400, 172, 122, 32);
    ctx.strokeStyle = 'rgba(70, 62, 52, 0.35)';
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(5400, 4600, 200, 140, 0, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(60, 95, 110, 0.45)';
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(5400, 4600, 192, 132, 0, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(240, 250, 252, 0.25)';
    ctx.lineWidth = 8;
    ctx.stroke();
  });
}

function drawPropShadows() {
  withWorld(() => {
    ctx.fillStyle = 'rgba(28, 40, 48, 0.28)';
    for (let i = 0; i < PROPS.length; i++) {
      const p = PROPS[i];
      if (!propInView(p)) continue;
      const s = p.scale || 1;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, p.w * 0.55 * 0.5 * s, 4, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  });
}

function drawProp(p, now) {
  withWorld(() => {
    ctx.translate(p.x, p.y);
    const s = p.scale || 1;
    ctx.scale(p.flip ? -s : s, -s);
    if (p.bob) ctx.translate(0, Math.sin((now || 0) / 460 + p.bob) * 0.9);
    for (let i = 0; i < p.parts.length; i++) {
      ctx.fillStyle = p.parts[i].color;
      ctx.fill(p.parts[i].path);
    }
  });
}

// Period floor / boss anchor (ADR-015, ADR-018). Position from BOSS_ANCHORS;
// identity is the reliable STORY state (defeat-driven, no longer tick % period).
// The fallback tick rule only applies before STORY arrives.
const RING_OUTER = P.HOTSPOT_R * 1.5; // chase checkpoint
const RING_FADE_MS = 1500;
const PERIOD_FLOOR = [
  '#c4a574', // Grubnas the Goblin King
  '#8a8078', // Arakokra
  '#2a3e4e', // Medusa
  '#2f6b45', // Tannenbaum
  '#e0b050', // Santa
];
const KRAMPUS_FLOOR = '#2a2420';

function hexRgba(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

/** Current boss story: server STORY state, falling back to the local BOSS frame. */
function currentStory() {
  if (story) return story;
  if (boss) {
    return {
      period: boss.period >>> 0,
      phase: boss.phase >>> 0,
      castId: boss.castId >>> 0,
      pieces: 0,
      defeated: false,
    };
  }
  return null;
}

function anchorForPeriod(period) {
  const i = Math.max(0, Math.min(BOSS_ANCHORS.length - 1, (period >>> 0)));
  return BOSS_ANCHORS[i];
}

function storyFloorColor(st) {
  const p = (st.period >>> 0) % 5;
  if (p === 4 && (st.phase >>> 0) === 1) return KRAMPUS_FLOOR;
  return PERIOD_FLOOR[p];
}

function ringFadeKey() {
  const st = currentStory();
  if (!st) return '';
  const color = storyFloorColor(st);
  const anchor = anchorForPeriod(st.period);
  return `${color}@${anchor.x.toFixed(1)},${anchor.y.toFixed(1)}`;
}

function drawRingSkin(now) {
  // The floor sits at the boss anchor even when no BOSS frame is in range.
  const st = currentStory();
  if (!me.id || !st) return;
  const color = storyFloorColor(st);
  const anchor = anchorForPeriod(st.period);
  const key = ringFadeKey();
  if (key !== ringFade.key) {
    ringFade = { key, start: now };
  }
  const fade = Math.min(1, Math.max(0, (now - ringFade.start) / RING_FADE_MS));
  if (fade <= 0) return;

  const x = sx(anchor.x);
  const y = sy(anchor.y);
  const rInner = P.HOTSPOT_R * zoom;
  const rOuter = RING_OUTER * zoom;

  ctx.save();
  ctx.globalAlpha = fade;

  // r ≤ 200: period floor, full strength
  ctx.beginPath();
  ctx.arc(x, y, rInner, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();

  // 200 < r ≤ 300: blend back to permanent biome (already under this layer)
  const grad = ctx.createRadialGradient(x, y, rInner, x, y, rOuter);
  grad.addColorStop(0, hexRgba(color, 1));
  grad.addColorStop(1, hexRgba(color, 0));
  ctx.beginPath();
  ctx.arc(x, y, rOuter, 0, Math.PI * 2);
  ctx.arc(x, y, rInner, 0, Math.PI * 2, true);
  ctx.fillStyle = grad;
  ctx.fill();

  // Faint track at the chase checkpoint
  ctx.beginPath();
  ctx.arc(x, y, rOuter, 0, Math.PI * 2);
  ctx.strokeStyle = hexRgba(color, 0.4);
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.restore();
}

function drawHotspot() {
  if (!hotspot) return;
  const x = sx(hotspot.x);
  const y = sy(hotspot.y);
  const r = hotspot.r * zoom;
  // B4: one warm glow at the ritual center; the ring is the present-drop visual.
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

// Client-side wizard trophy beat: purple smoke, a flat-path wizard, a seeded
// readable speech bubble, and an extended linger on the four trophy periods.
function wizardMulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ADR-014 presents. Deterministic field seeded from quantized hotspot position
// plus the canonical period jump tick, so nearby tabs draw the same shower.
function presentSeed(qx, qy, jumpTick) {
  let h = 2166136261 >>> 0;
  const mix = (v) => {
    h ^= v >>> 0;
    h = Math.imul(h, 16777619) >>> 0;
  };
  mix(qx);
  mix(qy);
  mix(jumpTick);
  mix(0x9e3779b9);
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function wizardSeed(fromId, toId, b) {
  return (
    Math.imul((fromId + 1) >>> 0, 73856093) ^
    Math.imul((toId + 1) >>> 0, 19349663) ^
    Math.imul(((b.period >>> 0) + 1), 83492791) ^
    Math.imul(((b.phase >>> 0) + 1), 2654435761) ^
    0x51a7c0de
  ) >>> 0;
}

function pickWizardLine(fromId, toId, b) {
  const bossPool = WIZARD_LINE_POOLS[fromId] || WIZARD_LINE_POOLS[0];
  const pool = bossPool.concat(WIZARD_SHARED_LINES);
  const rng = wizardMulberry32(wizardSeed(fromId, toId, b) ^ 0x9e3779b9);
  return pool[Math.floor(rng() * pool.length) % pool.length];
}

function makeWizardPuffs(seed) {
  const rng = wizardMulberry32(seed ^ 0x85ebca6b);
  const puffs = [];
  const n = 8 + Math.floor(rng() * 5);
  for (let i = 0; i < n; i++) {
    puffs.push({
      angle: rng() * Math.PI * 2,
      dist: 12 + rng() * 34,
      size: 7 + rng() * 13,
      delay: rng() * 0.28,
      rise: 10 + rng() * 26,
      color: WIZARD_SMOKE_COLORS[Math.floor(rng() * WIZARD_SMOKE_COLORS.length)],
    });
  }
  return puffs;
}

function startWizardFx(t0, fromId, toId, b, anchor) {
  if (!(fromId >= 0 && fromId <= 3)) {
    wizardFx = null;
    return;
  }
  const line = pickWizardLine(fromId, toId, b);
  const textMs = Math.max(
    WIZARD_MIN_TEXT_MS,
    Math.min(WIZARD_MAX_TEXT_MS, 1500 + line.length * 45),
  );
  const textEnd = WIZARD_TEXT_START_MS + textMs;
  const exitStart = textEnd - 100;
  const totalMs = textEnd + WIZARD_EXIT_MS;
  const seed = wizardSeed(fromId, toId, b);
  wizardFx = {
    t0,
    fromId,
    toId,
    line,
    textMs,
    textEnd,
    exitStart,
    totalMs,
    anchorX: anchor ? anchor.x : NaN,
    anchorY: anchor ? anchor.y : NaN,
    puffs: makeWizardPuffs(seed),
  };
}

function wizardAnchor() {
  const fx = wizardFx;
  if (fx && Number.isFinite(fx.anchorX) && Number.isFinite(fx.anchorY)) {
    return { x: fx.anchorX, y: fx.anchorY };
  }
  const st = currentStory();
  if (st) {
    const anchor = anchorForPeriod(st.period);
    if (anchor) return anchor;
  }
  return hotspot;
}

function wizardPose(now) {
  if (!wizardFx) return null;
  const fx = wizardFx;
  const ms = now - fx.t0;
  if (ms >= fx.totalMs) {
    wizardFx = null;
    return null;
  }
  const anchor = wizardAnchor();
  if (!anchor) return null;
  const feetX = sx(anchor.x);
  const feetY = sy(anchor.y);
  const side = feetX > CW * 0.62 ? -1 : 1;
  const enter = Math.min(1, Math.max(0, ms / 450));
  const enterEase = 1 - Math.pow(1 - enter, 3);
  const exitDur = Math.max(1, fx.totalMs - fx.exitStart);
  const exitQ = Math.min(1, Math.max(0, (ms - fx.exitStart) / exitDur));
  const exitEase = exitQ * exitQ * (3 - 2 * exitQ);
  const alpha = Math.max(0, Math.min(enterEase, 1 - exitEase));
  const scale = Math.max(0.01, (0.65 + 0.35 * enterEase) * (1 - 0.35 * exitEase));
  const rise = (1 - enterEase) * 14;
  const bob = ms >= 450 && exitQ <= 0
    ? Math.sin((now / BOSS_BOB_MS) * Math.PI * 2) * BOSS_BOB_PX
    : 0;
  const x = feetX + side * 56;
  const y = feetY + rise + bob;
  const wk = WIZARD_K * scale;
  const toK = BOSS_K[Math.min(5, fx.toId >>> 0)];
  const handX = feetX;
  const handY = feetY - 0.55 * 100 * toK;
  return { fx, ms, feetX, feetY, side, x, y, wk, alpha, exitQ, handX, handY };
}

function drawWizardSmoke(now, front) {
  const pose = wizardPose(now);
  if (!pose) return;
  const { fx, ms } = pose;
  let phase = 0;
  const baseX = pose.x;
  let baseY = pose.feetY - 8;
  let smokeAlpha = pose.alpha;
  if (!front) {
    if (ms >= 450) return;
    phase = ms / 450;
    smokeAlpha = Math.max(pose.alpha, Math.min(1, ms / 150));
  } else {
    if (ms < fx.exitStart) return;
    const exitDur = Math.max(1, fx.totalMs - fx.exitStart);
    phase = Math.min(1, (ms - fx.exitStart) / exitDur);
    baseY = pose.feetY - 12;
  }
  if (phase <= 0) return;
  ctx.save();
  for (let i = 0; i < fx.puffs.length; i++) {
    const puff = fx.puffs[i];
    const delay = puff.delay * (front ? 0.5 : 0.7);
    const p = (phase - delay) / (1 - delay);
    if (p <= 0 || p >= 1) continue;
    const alpha = Math.sin(Math.PI * p) * (front ? 0.55 : 0.5) * smokeAlpha;
    if (alpha <= 0.005) continue;
    const drift = (front ? 1 : 0.65) * (5 + puff.dist * p);
    const px = baseX + Math.cos(puff.angle) * drift;
    const py = baseY - puff.rise * p - 5 * p + Math.sin(puff.angle) * 5 * p;
    const radius = puff.size * (0.45 + 0.9 * p);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = puff.color;
    ctx.beginPath();
    ctx.arc(px, py, radius, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function presentsTick() {
  if (!dressMode) return me.tick >>> 0;
  return (dressPresentTickBase + Math.floor((performance.now() - dressPresentStart) / P.TICK_MS)) >>> 0;
}

function ensurePresentField() {
  if (!hotspot) return null;
  const hTick = hotspot.tick >>> 0;
  const periodNumber = Math.floor(hTick / P.HOTSPOT_PERIOD);
  const jumpTick = periodNumber * P.HOTSPOT_PERIOD;
  const qx = Math.round(hotspot.x * 10);
  const qy = Math.round(hotspot.y * 10);
  const key = `${qx}:${qy}:${jumpTick}`;
  if (presentField && presentField.key === key) return presentField;

  const rng = mulberry32(presentSeed(qx, qy, jumpTick));
  const radius = hotspot.r || P.HOTSPOT_R;
  const list = [];
  for (let i = 0; i < PRESENT_COUNT; i++) {
    const angle = rng() * Math.PI * 2;
    const rad = Math.sqrt(rng()) * radius * 0.82;
    const offset = Math.floor(rng() * PRESENT_CYCLE_TICKS);
    list.push({
      i,
      x: hotspot.x + Math.cos(angle) * rad,
      y: hotspot.y + Math.sin(angle) * rad,
      offset,
    });
  }
  list.sort((a, b) => a.y - b.y || a.i - b.i);
  presentField = { key, x: hotspot.x, y: hotspot.y, r: radius, jumpTick, presents: list };
  presentTaken = new Map();
  return presentField;
}

function presentState(p, tick) {
  const local = (tick >>> 0) + p.offset;
  const phase = local % PRESENT_CYCLE_TICKS;
  const cycle = Math.floor(local / PRESENT_CYCLE_TICKS);
  if (phase < PRESENT_FALL_TICKS) {
    const u = phase / PRESENT_FALL_TICKS;
    return { kind: 'falling', cycle, height: 1 - u * u, alpha: 1 };
  }
  const restEnd = PRESENT_FALL_TICKS + PRESENT_REST_TICKS;
  if (phase < restEnd) return { kind: 'landed', cycle, height: 0, alpha: 1 };
  const fadeEnd = restEnd + PRESENT_FADE_TICKS;
  if (phase < fadeEnd) {
    return { kind: 'fading', cycle, height: 0, alpha: 1 - (phase - restEnd) / PRESENT_FADE_TICKS };
  }
  return { kind: 'hidden', cycle, height: 0, alpha: 0 };
}

function drawPresent(p, st) {
  const baseX = sx(p.x);
  const baseY = sy(p.y);
  const w = PRESENT_BODY_W * zoom;
  const h = PRESENT_BODY_H * zoom;
  const lidH = PRESENT_LID_H * zoom;
  const ribW = Math.max(1, PRESENT_RIBBON_W * zoom);
  const drop = st.kind === 'falling' ? st.height : 0;
  const shadowScale = 1 - drop * 0.45;
  const y = baseY - drop * PRESENT_FALL_HEIGHT * zoom;

  ctx.save();
  ctx.globalAlpha = st.alpha;
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.beginPath();
  ctx.ellipse(baseX, baseY + 1, w * 0.55 * shadowScale, Math.max(2, 5 * shadowScale), 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = PRESENT_BODY_COLOR;
  ctx.fillRect(Math.round(baseX - w / 2), Math.round(y - h), w, h);
  ctx.fillStyle = PRESENT_LID_COLOR;
  ctx.fillRect(Math.round(baseX - (w + 2) / 2), Math.round(y - h - lidH), w + 2, lidH);
  ctx.fillStyle = PRESENT_RIBBON_COLOR;
  ctx.fillRect(Math.round(baseX - ribW / 2), Math.round(y - h - lidH), ribW, h + lidH);
  ctx.restore();
}

function drawPresentField() {
  const field = ensurePresentField();
  if (!field) return;
  const tick = presentsTick();
  for (let i = 0; i < field.presents.length; i++) {
    const p = field.presents[i];
    const st = presentState(p, tick);
    if (st.kind === 'hidden') continue;
    if (presentTaken.get(p.i) === st.cycle) continue;
    drawPresent(p, st);
  }
}

function collectPresents() {
  if (!me.id || !hotspot) return;
  const field = ensurePresentField();
  if (!field) return;
  const tick = me.tick >>> 0;
  const r2 = PRESENT_PICKUP_R * PRESENT_PICKUP_R;
  let got = false;
  for (let i = 0; i < field.presents.length; i++) {
    const p = field.presents[i];
    const st = presentState(p, tick);
    if (st.kind !== 'landed') continue;
    if (presentTaken.get(p.i) === st.cycle) continue;
    const dx = p.x - me.x;
    const dy = p.y - me.y;
    if (dx * dx + dy * dy > r2) continue;
    presentTaken.set(p.i, st.cycle);
    presents += 1;
    got = true;
  }
  if (got) {
    catchFx = { t0: performance.now() };
    updatePresentsHud();
  }
}

function drawCatchFx() {
  if (!catchFx || !me.id) return;
  const elapsed = performance.now() - catchFx.t0;
  if (elapsed >= PRESENT_CATCH_MS) {
    catchFx = null;
    return;
  }
  const u = elapsed / PRESENT_CATCH_MS;
  const x = sx(me.rx);
  const y = sy(me.ry) - 28;
  ctx.save();
  ctx.globalAlpha = 1 - u;
  const lidY = y - 4 - u * 10;
  ctx.fillStyle = PRESENT_LID_COLOR;
  ctx.fillRect(x - 8, lidY, 16, 4);
  ctx.fillStyle = PRESENT_RIBBON_COLOR;
  ctx.fillRect(x - 1, lidY, 2, 4);
  const bits = [
    { dx: -9, dy: 2, c: '#f4f4f4' },
    { dx: 8, dy: -2, c: PRESENT_RIBBON_COLOR },
    { dx: 0, dy: -12, c: '#f4f4f4' },
  ];
  for (let i = 0; i < bits.length; i++) {
    const b = bits[i];
    ctx.fillStyle = b.c;
    const bx = x + b.dx * (0.6 + u * 0.8);
    const by = y + b.dy * (0.4 + u * 0.9);
    ctx.fillRect(bx - 2, by - 2, 4, 4);
  }
  ctx.restore();
}

function pathWizardRobe() {
  ctx.moveTo(-13, -3);
  ctx.lineTo(-9, -46);
  ctx.lineTo(-7, -55);
  ctx.lineTo(7, -55);
  ctx.lineTo(9, -46);
  ctx.lineTo(13, -3);
  ctx.lineTo(8, 0);
  ctx.lineTo(-8, 0);
  ctx.closePath();
}

function pathWizardTrim() {
  ctx.moveTo(-12.6, -8);
  ctx.lineTo(12.6, -8);
  ctx.lineTo(13, -3);
  ctx.lineTo(8, 0);
  ctx.lineTo(-8, 0);
  ctx.lineTo(-13, -3);
  ctx.closePath();
}

function pathWizardBeard() {
  ctx.moveTo(-8, -58);
  ctx.quadraticCurveTo(-10, -42, 0, -35);
  ctx.quadraticCurveTo(10, -42, 8, -58);
  ctx.closePath();
}

function pathWizardHat() {
  ctx.moveTo(-15, -68);
  ctx.lineTo(0, -100);
  ctx.lineTo(15, -68);
  ctx.closePath();
  ctx.moveTo(-17, -68);
  ctx.lineTo(17, -68);
  ctx.lineTo(14, -64);
  ctx.lineTo(-14, -64);
  ctx.closePath();
}

function drawWizardFigure(now) {
  const pose = wizardPose(now);
  if (!pose) return;
  const { fx, ms, x, y, wk, alpha, side } = pose;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.ellipse(x, y + 1, 0.7 * WIZARD_FIG_W * wk, 5 * (wk / WIZARD_K), 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.fill();
  ctx.restore();

  if (alpha > 0.01) {
    const armP = Math.min(1, Math.max(0, (ms - 300) / 350));
    const armEase = 1 - Math.pow(1 - armP, 3);
    const shoulderX = x - side * 6 * wk;
    const shoulderY = y - 44 * wk;
    const restX = x - side * 10 * wk;
    const restY = y - 26 * wk;
    const armX = restX + (pose.handX - restX) * armEase;
    const armY = restY + (pose.handY - restY) * armEase;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(shoulderX, shoulderY);
    ctx.lineTo(armX, armY);
    ctx.strokeStyle = '#1a1a1a';
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(shoulderX, shoulderY);
    ctx.lineTo(armX, armY);
    ctx.strokeStyle = WIZARD_ROBE;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(armX, armY, 2.6, 0, Math.PI * 2);
    ctx.fillStyle = WIZARD_SKIN;
    ctx.fill();
    ctx.strokeStyle = '#1a1a1a';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(x, y);
    ctx.scale(wk, wk);
    ctx.lineWidth = 2 / wk;
    ctx.strokeStyle = '#1a1a1a';

    // Staff behind the body, orb in gold and purple.
    ctx.beginPath();
    ctx.moveTo(side * 13, 0);
    ctx.lineTo(side * 13, -82);
    ctx.strokeStyle = '#1a1a1a';
    ctx.lineWidth = 4 / wk;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(side * 13, 0);
    ctx.lineTo(side * 13, -82);
    ctx.strokeStyle = WIZARD_STAFF;
    ctx.lineWidth = 2.4 / wk;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(side * 13, -84, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = WIZARD_ORB_GOLD;
    ctx.fill();
    ctx.strokeStyle = '#1a1a1a';
    ctx.lineWidth = 2 / wk;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(side * 13, -84, 2.1, 0, Math.PI * 2);
    ctx.fillStyle = WIZARD_ORB_PURPLE;
    ctx.fill();

    ctx.lineWidth = 2 / wk;
    ctx.strokeStyle = '#1a1a1a';
    ctx.beginPath();
    pathWizardRobe();
    ctx.fillStyle = WIZARD_ROBE;
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    pathWizardTrim();
    ctx.fillStyle = WIZARD_TRIM;
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, -62, 8, 0, Math.PI * 2);
    ctx.fillStyle = WIZARD_SKIN;
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    pathWizardBeard();
    ctx.fillStyle = WIZARD_BEARD;
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    pathWizardHat();
    ctx.fillStyle = WIZARD_HAT;
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-11.5, -74);
    ctx.lineTo(11.5, -74);
    ctx.lineTo(13, -70);
    ctx.lineTo(-13, -70);
    ctx.closePath();
    ctx.fillStyle = WIZARD_TRIM;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  if (ms >= 560 && ms <= 720) {
    const q = (ms - 560) / 160;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.sin(Math.PI * q) * alpha);
    for (let i = 0; i < 8; i++) {
      const ang = (i / 8) * Math.PI * 2 + 0.25;
      const r0 = 3 + q * 8;
      const r1 = r0 + 3 + (1 - q) * 5;
      ctx.beginPath();
      ctx.moveTo(pose.handX + Math.cos(ang) * r0, pose.handY + Math.sin(ang) * r0);
      ctx.lineTo(pose.handX + Math.cos(ang) * r1, pose.handY + Math.sin(ang) * r1);
      ctx.strokeStyle = i % 2 ? WIZARD_ORB_GOLD : WIZARD_ORB_PURPLE;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(pose.handX, pose.handY, 2 + 4 * q, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(186,132,255,0.55)';
    ctx.fill();
    ctx.restore();
  }
  return fx;
}

function wrapWizardLine(text, maxWidth) {
  ctx.font = '11px "IBM Plex Sans", sans-serif';
  const words = text.split(' ');
  const lines = [];
  let cur = '';
  for (let i = 0; i < words.length; i++) {
    const next = cur ? `${cur} ${words[i]}` : words[i];
    if (cur && ctx.measureText(next).width > maxWidth) {
      lines.push(cur);
      cur = words[i];
    } else {
      cur = next;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function drawWizardBubble(now, pose) {
  const fx = pose.fx;
  if (pose.ms < WIZARD_TEXT_START_MS || pose.ms > fx.textEnd) return;
  const fadeIn = Math.min(1, (pose.ms - WIZARD_TEXT_START_MS) / 150);
  const fadeOut = Math.min(1, (fx.textEnd - pose.ms) / 200);
  const alpha = Math.max(0, Math.min(fadeIn, fadeOut));
  if (alpha <= 0.01) return;

  const maxTextW = Math.max(60, Math.min(220, CW - 32));
  const lines = wrapWizardLine(fx.line, maxTextW);
  ctx.save();
  ctx.font = '11px "IBM Plex Sans", sans-serif';
  let maxW = 0;
  for (let i = 0; i < lines.length; i++) {
    maxW = Math.max(maxW, ctx.measureText(lines[i]).width);
  }
  const padX = 9;
  const padY = 7;
  const lineH = 14;
  const bw = Math.max(48, Math.min(maxTextW + padX * 2, maxW + padX * 2));
  const bh = lines.length * lineH + padY * 2;
  const headTop = pose.y - 100 * pose.wk;
  let bx = pose.x - bw / 2;
  if (bx < 8) bx = 8;
  if (bx + bw > CW - 8) bx = Math.max(8, CW - 8 - bw);
  let by = headTop - bh - 10;
  if (by < 8) by = 8;
  const tailX = Math.max(bx + 12, Math.min(bx + bw - 12, pose.x));

  ctx.globalAlpha = alpha;
  ctx.fillStyle = 'rgba(30,20,50,0.88)';
  ctx.strokeStyle = 'rgba(186,132,255,0.55)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(tailX - 5, by + bh);
  ctx.lineTo(pose.x, headTop - 2);
  ctx.lineTo(tailX + 5, by + bh);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.rect(bx, by, bw, bh);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#f4efff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], bx + bw / 2, by + padY + lineH * (i + 0.5));
  }
  ctx.restore();
}

function drawWizardFront(now) {
  const pose = wizardPose(now);
  if (!pose) return;
  drawWizardSmoke(now, true);
  drawWizardBubble(now, pose);
}

function talkSpec(p) {
  return p ? (p.vendor || p.npc || null) : null;
}

function nearestVendorTarget() {
  if (!me.id) return null;
  let target = null;
  let best = Infinity;
  const consider = (p, x, y) => {
    const spec = talkSpec(p);
    if (!spec) return;
    const d = Math.hypot(me.rx - x, me.ry - y);
    const active = vendorTalk.prop === p;
    const limit = active ? spec.stayR : spec.enterR;
    if (d <= limit && d < best) {
      best = d;
      target = p;
    }
  };
  for (let i = 0; i < PROPS.length; i++) consider(PROPS[i], PROPS[i].x, PROPS[i].y);
  for (let i = 0; i < TOWNSFOLK.length; i++) consider(TOWNSFOLK[i], TOWNSFOLK[i].x, TOWNSFOLK[i].y);
  return target;
}

function stepVendorTalk(dt) {
  const target = nearestVendorTarget();
  if (vendorTalk.prop && target !== vendorTalk.prop) {
    vendorTalk.alpha -= (dt * 1000) / VENDOR_FADE_OUT_MS;
    if (vendorTalk.alpha <= 0) {
      vendorTalk.alpha = 0;
      vendorTalk.prop = target;
    }
    return;
  }
  if (!target) {
    vendorTalk.alpha = Math.max(0, vendorTalk.alpha - (dt * 1000) / VENDOR_FADE_OUT_MS);
    return;
  }
  if (!vendorTalk.prop) {
    vendorTalk.prop = target;
    vendorTalk.alpha = 0;
  }
  vendorTalk.alpha = Math.min(1, vendorTalk.alpha + (dt * 1000) / VENDOR_FADE_IN_MS);
}

function wrapVendorLine(text, maxWidth) {
  ctx.font = '11px "IBM Plex Sans", sans-serif';
  const words = text.split(' ');
  const lines = [];
  let cur = '';
  for (let i = 0; i < words.length; i++) {
    const next = cur ? `${cur} ${words[i]}` : words[i];
    if (cur && ctx.measureText(next).width > maxWidth) {
      lines.push(cur);
      cur = words[i];
    } else {
      cur = next;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function drawVendorTalk() {
  const p = vendorTalk.prop;
  const alpha = vendorTalk.alpha;
  const v = talkSpec(p);
  if (!p || !v || !me.id || alpha <= 0.01) return;
  const maxTextW = Math.max(60, Math.min(220, CW - 32));
  const lines = wrapVendorLine(v.line, maxTextW);
  ctx.save();
  ctx.font = '11px "IBM Plex Sans", sans-serif';
  let maxW = 0;
  for (let i = 0; i < lines.length; i++) {
    maxW = Math.max(maxW, ctx.measureText(lines[i]).width);
  }
  const padX = 9;
  const padY = 7;
  const lineH = 14;
  const bw = Math.max(48, Math.min(maxTextW + padX * 2, maxW + padX * 2));
  const bh = lines.length * lineH + padY * 2;
  const headX = sx(p.x);
  const headY = sy(p.y - v.topOffset);
  let bx = headX - bw / 2;
  if (bx < 8) bx = 8;
  if (bx + bw > CW - 8) bx = Math.max(8, CW - 8 - bw);
  let by = headY - bh - 10;
  if (by < 8) by = 8;
  const tailX = Math.max(bx + 12, Math.min(bx + bw - 12, headX));

  ctx.globalAlpha = alpha;
  ctx.fillStyle = 'rgba(48, 28, 18, 0.90)';
  ctx.strokeStyle = 'rgba(240, 200, 120, 0.65)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(tailX - 5, by + bh);
  ctx.lineTo(headX, headY - 2);
  ctx.lineTo(tailX + 5, by + bh);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.rect(bx, by, bw, bh);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#fff4dc';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < lines.length; i++) {
    ctx.fillText(lines[i], bx + bw / 2, by + padY + lineH * (i + 0.5));
  }
  ctx.restore();
}

/** ADR-018: reliable STORY transitions drive identity beats (defeat, wizard grab, spawn). */
function applyStory(next) {
  const prev = story;
  story = next;
  const now = performance.now();
  const nextKey = `${next.period}:${next.phase}`;
  const prevKey = prev ? `${prev.period}:${prev.phase}` : null;
  if (!prev) {
    // First STORY on join: no transition beat.
    prevBossKey = nextKey;
    defeatFx = null;
    updatePiecesHud();
    return;
  }
  const sameIdentity = prevKey === nextKey;
  if (!prev.defeated && next.defeated && sameIdentity) {
    // The live boss fell at HP 0. Trophy bosses drop a piece and summon the wizard.
    const anchor = anchorForPeriod(next.period);
    defeatFx = { t0: now, id: next.castId >>> 0 };
    periodFx = null;
    if (next.period >= 0 && next.period <= 3) {
      startWizardFx(now, next.castId >>> 0, next.castId >>> 0, next, anchor);
    } else {
      wizardFx = null;
    }
  } else if (prev.defeated && !next.defeated && !sameIdentity) {
    // Next identity spawns after the defeat hold.
    defeatFx = null;
    const fromId = prev.castId >>> 0;
    const toId = next.castId >>> 0;
    const kind = fromId === 4 && toId === 5 ? 'santaKrampus' : 'spawn';
    periodFx = { t0: now, fromId, toId, kind };
    prevBossKey = nextKey;
  } else if (!prev.defeated && !next.defeated && !sameIdentity) {
    // Fallback identity replacement (fixture / story out of order).
    defeatFx = null;
    periodFx = { t0: now, fromId: prev.castId >>> 0, toId: next.castId >>> 0, kind: 'spawn' };
    prevBossKey = nextKey;
  }
  updatePiecesHud();
}

function noteBossFrame(b) {
  prevBossKey = `${b.period}:${b.phase}`;
  // Idle lasts 40 ticks and holds aim at 0, so ticksLeft ≤ 20 is not enough to
  // mean telegraph. Aim stays set through telegraph, resolve, and recovery.
  const tl = b.ticksLeft >>> 0;
  const aim = b.aim | 0;
  const prevUi = castUi;
  if (aim === 0) {
    if (castUi === 'idle' && tl > prevTicksLeft + 3 && tl <= BOSS_TELEGRAPH_TICKS) {
      castUi = 'telegraph';
    } else {
      castUi = 'idle';
    }
  } else if (castUi === 'idle' || (castUi === 'recovery' && tl > prevTicksLeft + 3)) {
    castUi = 'telegraph';
  } else if (castUi === 'telegraph' && tl > prevTicksLeft + 3) {
    castUi = 'recovery';
  }
  if (castUi === 'telegraph') lastTelegraphAim = aim;
  if (castUi === 'idle' || (boss && (boss.castId >>> 0) !== 5)) krampusPatternLatched = false;
  if (dressMode && castUi === 'telegraph' && prevUi !== 'telegraph' && boss && (boss.castId >>> 0) === 5) {
    krampusPattern = dressKrampusSerial % 6;
    dressKrampusSerial += 1;
    krampusPatternLatched = true;
  }
  if (prevUi === 'telegraph' && castUi === 'recovery') maybeStruckByBoss();
  prevTicksLeft = tl;
}

function attackShapeId(castId) {
  const id = castId >>> 0;
  return id === 5 ? krampusPattern : id;
}

function latchKrampusPattern() {
  if (dressMode || !boss || (boss.castId >>> 0) !== 5) return;
  if (castUi !== 'telegraph' || krampusPatternLatched) return;
  const tl = boss.ticksLeft >>> 0;
  const clamped = tl > BOSS_TELEGRAPH_TICKS ? BOSS_TELEGRAPH_TICKS : tl < 1 ? 1 : tl;
  const start = (me.tick - (BOSS_TELEGRAPH_TICKS - clamped)) >>> 0;
  krampusPattern = start % 6;
  krampusPatternLatched = true;
}

function aimDelta(a, b) {
  let d = ((a >>> 0) - (b >>> 0)) & 0xffff;
  if (d > 32768) d = 65536 - d;
  return d;
}

function playerInBossShape(castId, originX, originY, aim, x, y) {
  const dx = x - originX;
  const dy = y - originY;
  const distSq = dx * dx + dy * dy;
  const id = castId >>> 0;
  if (id === 0) {
    if (distSq > P.ENTER_R * P.ENTER_R) return false;
    if (distSq <= 1e-6) return true;
    return aimDelta(aimOf(dx, dy), aim) <= 5461;
  }
  if (id === 1 || id === 4) {
    const [ax, ay] = aimUnit(aim);
    const along = dx * ax + dy * ay;
    if (along < 0 || along > P.ENTER_R) return false;
    const px = dx - ax * along;
    const py = dy - ay * along;
    const half = id === 4 ? 27.5 : 20;
    return px * px + py * py <= half * half;
  }
  if (id === 2) {
    if (distSq > P.ENTER_R * P.ENTER_R) return false;
    if (distSq <= 1e-6) return true;
    let ang = Math.atan2(dy, dx);
    if (ang < 0) ang += Math.PI * 2;
    const sector = (Math.PI * 2) / 3;
    const gap = sector / 4;
    const local = ang % sector;
    return local >= gap && local <= sector - gap;
  }
  if (id === 3) {
    const [ax, ay] = aimUnit(aim);
    const cx = originX + ax * 105;
    const cy = originY + ay * 105;
    const ox = x - cx;
    const oy = y - cy;
    return ox * ox + oy * oy <= 45 * 45;
  }
  if (id === 5) {
    return distSq >= 100 * 100 && distSq <= 125 * 125;
  }
  return false;
}

function maybeStruckByBoss() {
  if (!me.id) return;
  const st = currentStory();
  if (!st || st.defeated) return;
  const anchor = anchorForPeriod(st.period);
  const castId = st.castId >>> 0;
  if (!playerInBossShape(attackShapeId(castId), anchor.x, anchor.y, lastTelegraphAim, me.x, me.y)) return;
  stunUntil = performance.now() + STUN_MS;
  updateDir();
}

// Dress fixture steps through the ADR-018 arc: defeats, wizard grabs, spawns,
// Santa -> Krampus, and the Krampus-defeat loop back to Grubnas.
const DRESS_STORY_SEQ = [
  { period: 0, phase: 0, castId: 0, pieces: 0, defeated: false },
  { period: 0, phase: 0, castId: 0, pieces: 1, defeated: true },
  { period: 1, phase: 0, castId: 1, pieces: 1, defeated: false },
  { period: 1, phase: 0, castId: 1, pieces: 2, defeated: true },
  { period: 2, phase: 0, castId: 2, pieces: 2, defeated: false },
  { period: 2, phase: 0, castId: 2, pieces: 3, defeated: true },
  { period: 4, phase: 0, castId: 4, pieces: 3, defeated: false },
  { period: 4, phase: 0, castId: 4, pieces: 3, defeated: true },
  { period: 4, phase: 1, castId: 5, pieces: 3, defeated: false },
  { period: 4, phase: 1, castId: 5, pieces: 3, defeated: true },
  { period: 0, phase: 0, castId: 0, pieces: 0, defeated: false },
];

function dressCycleBoss() {
  if (!boss) return;
  dressBossCycle = (dressBossCycle + 1) % DRESS_STORY_SEQ.length;
  const next = DRESS_STORY_SEQ[dressBossCycle];
  boss = {
    ...boss,
    period: next.period,
    phase: next.phase,
    castId: next.castId,
    ticksLeft: 40,
    aim: 0,
    hpBand: next.defeated ? 0 : 200,
  };
  resetDressCast();
  dressKrampusSerial = 0;
  krampusPatternLatched = false;
  if (!story) {
    story = { ...next };
    prevBossKey = `${next.period}:${next.phase}`;
    updatePiecesHud();
  } else {
    applyStory({ ...next });
  }
  if (hotspot) hotspot.tick = me.tick;
  noteBossFrame(boss);
  updateCombatHud();
}

function resetDressCast() {
  dressCastPhase = 0;
  dressCastSeenTick = 0;
  dressCastStart = performance.now();
}

function dressCastTick() {
  return Math.floor((performance.now() - dressCastStart) / P.TICK_MS) >>> 0;
}

function tickDressCast(tick) {
  if (boss.ticksLeft > 0) boss.ticksLeft--;
  if (boss.ticksLeft > 0) return;
  if (dressCastPhase === 0) {
    dressCastPhase = 1;
    boss.aim = (tick * 512) % P.AIM_CIRCLE;
    boss.ticksLeft = 20;
  } else if (dressCastPhase === 1) {
    dressCastPhase = 2;
    boss.ticksLeft = 1;
  } else if (dressCastPhase === 2) {
    dressCastPhase = 3;
    boss.ticksLeft = 19;
  } else {
    dressCastPhase = 0;
    boss.aim = 0;
    boss.ticksLeft = 40;
  }
}

function stepDressBoss() {
  if (!dressMode || !boss) return;
  const tick = dressCastTick();
  if (tick === dressCastSeenTick) return;
  const st = currentStory();
  while (dressCastSeenTick !== tick) {
    dressCastSeenTick = (dressCastSeenTick + 1) >>> 0;
    if (st && st.defeated) {
      boss.aim = 0;
      boss.ticksLeft = 40;
      dressCastPhase = 0;
      continue;
    }
    tickDressCast(dressCastSeenTick);
  }
  noteBossFrame(boss);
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
    case 0: // Grubnas the Goblin King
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

// Original Saint Nick parts (KagiPathLists row 4): coat, fur hem, skin, beard, hat, pom, sack.
function pathSantaCoat() {
  ctx.moveTo(0, -62); ctx.quadraticCurveTo(34, -58, 34, -30); ctx.quadraticCurveTo(34, -8, 0, -6);
  ctx.quadraticCurveTo(-34, -8, -34, -30); ctx.quadraticCurveTo(-34, -58, 0, -62); ctx.closePath();
}

function pathSantaHem() {
  ctx.moveTo(-26, -10);
  ctx.arc(-18, -10, 8, Math.PI, 0, false);
  ctx.arc(-2, -10, 8, Math.PI, 0, false);
  ctx.arc(14, -10, 8, Math.PI, 0, false);
}

function pathSantaHead() {
  ctx.arc(0, -74, 15, 0, Math.PI * 2);
}

function pathSantaBeard() {
  ctx.moveTo(-14, -70); ctx.quadraticCurveTo(-10, -52, 0, -50); ctx.quadraticCurveTo(10, -52, 14, -70);
  ctx.closePath();
}

function pathSantaHat() {
  ctx.moveTo(-15, -84); ctx.lineTo(12, -96); ctx.lineTo(17, -80); ctx.closePath();
}

function pathSantaPom() {
  ctx.arc(10, -95, 4.5, 0, Math.PI * 2);
}

function pathSantaSack() {
  ctx.moveTo(42, -48); ctx.quadraticCurveTo(62, -46, 62, -26); ctx.quadraticCurveTo(62, -6, 42, -4);
  ctx.quadraticCurveTo(22, -6, 22, -26); ctx.quadraticCurveTo(22, -46, 42, -48); ctx.closePath();
  ctx.moveTo(36, -50); ctx.lineTo(48, -50);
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

  if (id === 4) {
    paint(bodyAlpha, bodyY, bodyRot, 1, pathSantaCoat, '#8e1b1b', false);
    paint(bodyAlpha, bodyY, bodyRot, 1, pathSantaHem, '#f4f4f4', false);
    paint(trophyAlpha, trophyY, 0, trophyScale, pathSantaSack, '#6b4a2a', false);
    paint(headAlpha, headY, headRot, 1, pathSantaHead, '#e8c39a', false);
    paint(headAlpha, headY, headRot, 1, pathSantaBeard, '#f4f4f4', false);
    paint(headAlpha, headY, headRot, 1, pathSantaHat, '#8e1b1b', false);
    paint(headAlpha, headY, headRot, 1, pathSantaPom, '#f4f4f4', false);
    return;
  }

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
  const duration = periodFx.kind === 'spawn' ? 500 : PERIOD_BEAT_MS;
  if (ms >= duration) {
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
  if (beat && beat.kind === 'spawn') {
    // ADR-018: a fresh boss grows in at its anchor after the defeat hold.
    const ms = beat.ms;
    const to = beat.toId >>> 0;
    const grow = Math.min(1, ms / 400);
    const tGrow = Math.max(0, Math.min(1, (ms - 150) / 250));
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
      trophyScale: Math.max(0.01, tGrow),
      showTongue: to === 5,
    });
    ctx.restore();
    return { k, id: to };
  }

  if (beat && beat.kind === 'santaKrampus') {
    const ms = beat.ms;
    const santaK = BOSS_K[4];
    const krampusK = BOSS_K[5];
    if (ms < 60) {
      ctx.save();
      ctx.translate(feetX, feetY + bob);
      ctx.scale(santaK, santaK);
      ctx.lineWidth = 2 / santaK;
      // white rim flash
      strokeFill(() => pathBossBody(4), null, '#f4f4f4');
      strokeFill(() => pathBossHead(4), null, '#f4f4f4');
      drawBossParts(4, { showTongue: false });
      ctx.restore();
      return { k: santaK, id: 4 };
    }
    const kk = ms < 120 ? santaK : santaK + (krampusK - santaK) * Math.min(1, (ms - 120) / 200);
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
  if (!boss) return;
  if (!(me.flags & P.FLAG_ENGAGED) && me.id) return;
  if (periodFx) return;
  const st = currentStory();
  if (st && st.defeated) return;
  if (castUi !== 'telegraph') return;
  const anchor = anchorForPeriod(st ? st.period : boss.period);
  const x = sx(anchor.x);
  const y = sy(anchor.y);
  const id = attackShapeId(st ? st.castId >>> 0 : boss.castId >>> 0);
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

/** ADR-018: outgoing figure falls at HP 0. Trophy bosses separate and shrink the piece. */
function drawBossDefeatAt(feetX, feetY, now) {
  const fx = defeatFx;
  if (!fx) return;
  const ms = now - fx.t0;
  if (ms < 0 || ms >= 800) return;
  const from = fx.id >>> 0;
  const row = bossRow(from);
  const hasTrophy = from >= 0 && from <= 3;
  const figWpx = row.figW * row.k;
  ctx.beginPath();
  ctx.ellipse(feetX, feetY + 1, 0.7 * figWpx, 5, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.fill();
  ctx.save();
  if (hasTrophy) {
    const sep = ms < 40 ? 0 : Math.min(1, (ms - 40) / 220);
    const fade = ms < 220 ? 1 : Math.max(0, 1 - (ms - 220) / 160);
    const tScale = ms < 40 ? 1 : Math.max(0, 1 - (ms - 40) / 580);
    const handY = -55;
    const trophyY = ms < 260
      ? -24 * sep
      : -24 + (handY + 24) * Math.min(1, (ms - 260) / 360);
    ctx.translate(feetX, feetY);
    ctx.scale(row.k, row.k);
    drawBossParts(from, {
      bodyAlpha: fade,
      headAlpha: fade,
      trophyAlpha: ms < 620 ? 1 : 0,
      bodyY: 10 * sep,
      headY: -16 * sep,
      bodyRot: 0.12 * sep,
      headRot: -0.2 * sep,
      trophyY,
      trophyScale: Math.max(0.01, tScale * (ms < 40 ? 1 : 0.6 + 0.4 * (1 - sep))),
      showTongue: from === 5,
    });
  } else {
    const fade = Math.max(0, 1 - ms / 420);
    const sep = Math.min(1, ms / 260) * 0.6;
    ctx.translate(feetX, feetY);
    ctx.scale(row.k, row.k);
    drawBossParts(from, {
      bodyAlpha: fade,
      headAlpha: fade,
      trophyAlpha: 0,
      bodyY: 8 * sep,
      headY: -10 * sep,
      bodyRot: 0.08 * sep,
      headRot: -0.14 * sep,
      showTongue: from === 5,
    });
  }
  ctx.restore();
}

/** Screen-edge arrow toward the live boss when it is off-camera or still out of engage range. */
function drawBossGuide() {
  if (!me.id) return;
  const st = currentStory();
  if (!st || st.defeated) return;
  const anchor = anchorForPeriod(st.period);
  const px = Number.isFinite(me.rx) ? me.rx : me.x;
  const py = Number.isFinite(me.ry) ? me.ry : me.y;
  const dx = anchor.x - px;
  const dy = anchor.y - py;
  const dist = Math.hypot(dx, dy);
  if (dist < 12) return;

  const tx = sx(anchor.x);
  const ty = sy(anchor.y);
  const padL = 34;
  const padR = 34;
  const padT = 58;
  const padB = 88;
  const onScreen = tx >= padL && tx <= CW - padR && ty >= padT && ty <= CH - padB;
  if (onScreen && dist <= P.ENTER_R) return;

  const ang = Math.atan2(dy, dx);
  let ax;
  let ay;
  ctx.save();
  if (onScreen) {
    const bob = Math.sin(performance.now() / 220) * 4;
    ax = tx;
    ay = ty - 78 + bob;
    ctx.translate(ax, ay);
    ctx.rotate(Math.PI / 2);
  } else {
    const cx = CW / 2;
    const cy = CH / 2;
    const ux = Math.cos(ang);
    const uy = Math.sin(ang);
    let tHit = Infinity;
    if (ux > 0.001) tHit = Math.min(tHit, (CW - padR - cx) / ux);
    else if (ux < -0.001) tHit = Math.min(tHit, (padL - cx) / ux);
    if (uy > 0.001) tHit = Math.min(tHit, (CH - padB - cy) / uy);
    else if (uy < -0.001) tHit = Math.min(tHit, (padT - cy) / uy);
    ax = cx + ux * tHit;
    ay = cy + uy * tHit;
    ctx.translate(ax, ay);
    ctx.rotate(ang);
  }
  ctx.fillStyle = '#e2b84a';
  ctx.strokeStyle = '#3a2a10';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(22, 0);
  ctx.lineTo(-14, -15);
  ctx.lineTo(-6, 0);
  ctx.lineTo(-14, 15);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  if (!onScreen) {
    const name = BOSS_NAMES[st.castId] || 'Boss';
    ctx.save();
    ctx.font = '600 12px "IBM Plex Sans", sans-serif';
    ctx.fillStyle = 'rgba(26, 20, 8, 0.82)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const label = `${name} · ${Math.round(dist)}`;
    const tw = ctx.measureText(label).width;
    const inwardX = ax - Math.cos(ang) * 28;
    const inwardY = ay - Math.sin(ang) * 28;
    const lx = Math.max(12 + tw / 2, Math.min(CW - 12 - tw / 2, inwardX));
    const ly = Math.max(padT + 10, Math.min(CH - padB + 8, inwardY));
    ctx.fillText(label, lx, ly);
    ctx.restore();
  }
}

function drawBossFigure(now) {
  const st = currentStory();
  if (!st) return;
  if (!(me.flags & P.FLAG_ENGAGED) && me.id) return;
  const anchor = anchorForPeriod(st.period);
  const feetX = sx(anchor.x);
  const feetY = sy(anchor.y);
  if (st.defeated) {
    drawBossDefeatAt(feetX, feetY, now);
    return;
  }
  const beat = periodBeatState(now);
  const id = st.castId >>> 0;
  drawBossSilhouetteAt(feetX, feetY, id, now, beat);
}

function drawBossHud(now) {
  const st = currentStory();
  if (!st) return;
  if (!(me.flags & P.FLAG_ENGAGED) && me.id) return;
  const anchor = anchorForPeriod(st.period);
  const feetX = sx(anchor.x);
  const feetY = sy(anchor.y);
  const beat = periodFx ? { ms: now - periodFx.t0, ...periodFx } : null;
  const id = st.castId >>> 0;
  const k = BOSS_K[Math.min(5, id)];
  const top = feetY - 100 * k - 12;
  const left = feetX - BOSS_BAR_W / 2;
  const baseHpFrac = boss ? boss.hpBand / 255 : (st.defeated ? 0 : 1);

  // Suppress bars during transitions; defeated hold shows an empty HP strip only.
  let hpFrac = baseHpFrac;
  let showCast = castUi === 'telegraph' && !periodFx && !st.defeated;
  if (beat) {
    showCast = false;
    if (beat.kind === 'spawn') {
      hpFrac = Math.min(1, beat.ms / 400) * baseHpFrac;
    } else if (beat.ms < 700) {
      hpFrac = 0;
    } else {
      hpFrac = Math.min(1, (beat.ms - 700) / 300) * baseHpFrac;
    }
  }
  if (st.defeated) {
    hpFrac = 0;
    showCast = false;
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
  const color = isMe ? '#f0a060' : (e.color || '#7ec8e3');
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
function drawHitRing() {
  if (!isStunned() || !me.id) return;
  const left = Math.max(0, stunUntil - performance.now());
  const pulse = 0.55 + 0.45 * Math.sin((STUN_MS - left) / 80);
  const x = sx(me.rx);
  const y = sy(me.ry);
  ctx.save();
  ctx.strokeStyle = `rgba(220, 36, 36, ${0.75 + 0.25 * pulse})`;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(x, y, 20 + 4 * pulse, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = `rgba(255, 90, 70, ${0.35 + 0.25 * pulse})`;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(x, y, 26 + 3 * pulse, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function drawArmedPresent() {
  if (!presentArmed || !me.id) return;
  const [hx, hy] = throwVector();
  const x = sx(me.rx) + hx * 14;
  const y = sy(me.ry) + hy * 14;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(Math.atan2(hy, hx));
  ctx.fillStyle = '#b02a2a';
  ctx.fillRect(-5, -4, 10, 8);
  ctx.fillStyle = '#f0c84b';
  ctx.fillRect(-1.2, -4, 2.4, 8);
  ctx.restore();
}

function drawThrowFx() {
  if (!throwFx || !me.id) return;
  const elapsed = performance.now() - throwFx.t0;
  if (elapsed >= THROW_FX_MS) {
    throwFx = null;
    return;
  }
  const u = elapsed / THROW_FX_MS;
  const dist = THROW_FX_RANGE * u;
  const x = sx(throwFx.x + throwFx.hx * dist);
  const y = sy(throwFx.y + throwFx.hy * dist);
  const fade = u > 0.75 ? 1 - (u - 0.75) / 0.25 : 1;
  ctx.save();
  ctx.globalAlpha = fade;
  ctx.strokeStyle = 'rgba(240,200,75,0.9)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(sx(throwFx.x), sy(throwFx.y));
  ctx.lineTo(x, y);
  ctx.stroke();
  ctx.translate(x, y);
  ctx.rotate(Math.atan2(throwFx.hy, throwFx.hx) + u * 4);
  ctx.fillStyle = '#b02a2a';
  ctx.fillRect(-8, -6, 16, 12);
  ctx.fillStyle = '#f0c84b';
  ctx.fillRect(-1.8, -6, 3.6, 12);
  ctx.restore();
}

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
    stepDressMove(dt);
    stepDressBoss();
    lerpEntity(me, k);
    cam.x = me.rx;
    cam.y = me.ry;
  }

  for (const e of ents.values()) lerpEntity(e, k);

  stepAnimals(dt);
  stepTownsfolk(dt);
  drawGround();
  drawRingSkin(t);
  drawEdgeInk();
  drawPropShadows();
  stepSnow(snowFar, dt, t, 18, 12);
  paintSnow(snowFar, 1.05, 1.2, 'rgba(255,255,255,0.82)');
  drawHotspot();

  // Landscaping stays under the boss. Santa, Krampus, and The Tannenbaum share
  // the square tree anchor, so the figure has to paint after props.
  const props = [];
  for (let i = 0; i < PROPS.length; i++) {
    if (propInView(PROPS[i])) props.push(PROPS[i]);
  }
  props.sort((a, b) => a.y - b.y);
  for (let i = 0; i < props.length; i++) drawProp(props[i], t);

  drawPresentField();
  // D1–D2: wizard back smoke, silhouette, telegraph, wizard figure, actors, locked bars.
  drawWizardSmoke(t, false);
  drawBossFigure(t);
  drawBossTelegraph(t);
  drawWizardFigure(t);

  const actors = [];
  for (const e of ents.values()) {
    if (e.id === me.id) continue;
    actors.push(e);
  }
  if (me.id) actors.push(me);
  for (let i = 0; i < TOWNSFOLK.length; i++) {
    if (propInView(TOWNSFOLK[i])) actors.push(TOWNSFOLK[i]);
  }
  actors.sort((a, b) => a.ry - b.ry);
  for (let i = 0; i < actors.length; i++) {
    drawActor(actors[i], actors[i] === me);
  }

  drawBossHud(t);

  stepSnow(snowNear, dt, t, 46, 20);
  paintSnow(snowNear, 1.65, 2.3, 'rgba(255,255,255,0.94)');
  drawWizardFront(t);
  stepVendorTalk(dt);
  drawVendorTalk();
  // Dress fixture: re-pop only after a flourish has played, so first paint shows the boss.
  if (dressMode && useFx && performance.now() - useFx.t0 > USE_FX_MS + 2000) {
    startUseFx('result', 1);
  }
  drawCatchFx();
  drawUseFx();
  drawHitRing();
  drawArmedPresent();
  drawThrowFx();
  drawBossGuide();
  if (stunUntil && performance.now() >= stunUntil) {
    stunUntil = 0;
    updateDir();
  }

  if (t - lastHud > 100) {
    lastHud = t;
    if (me.id) {
      posEl.textContent = `${me.rx.toFixed(0)}, ${me.ry.toFixed(0)}`;
      balEl.textContent = String(balance);
      tickEl.textContent = String(me.tick);
      updatePresentsHud();
      updatePiecesHud();
    }
    updateCombatHud();
  }
  drawMinimap();
}

function buildMinimapBase() {
  const N = mini.width;
  miniBase = document.createElement('canvas');
  miniBase.width = N;
  miniBase.height = N;
  const m = miniBase.getContext('2d');
  const img = m.createImageData(N, N);
  const data = img.data;
  const world = P.WORLD_SIZE;
  for (let py = 0; py < N; py++) {
    const wy = ((py + 0.5) / N) * world;
    const r = Math.min(GRID - 1, Math.max(0, Math.floor(wy / TERRAIN_CELL)));
    for (let px = 0; px < N; px++) {
      const wx = ((px + 0.5) / N) * world;
      const c = Math.min(GRID - 1, Math.max(0, Math.floor(wx / TERRAIN_CELL)));
      const rgb = REGION_RGB[valley[r * GRID + c]];
      const i = (py * N + px) * 4;
      data[i] = rgb[0];
      data[i + 1] = rgb[1];
      data[i + 2] = rgb[2];
      data[i + 3] = 255;
    }
  }
  m.putImageData(img, 0, 0);
  const s = N / world;
  m.font = '600 18px "IBM Plex Sans", sans-serif';
  m.textAlign = 'center';
  m.fillStyle = 'rgba(26, 20, 8, 0.72)';
  m.fillText('Market', 4600 * s, 5400 * s - 10);
  m.fillText('Mere', 5400 * s, 4600 * s - 10);
}

function drawMinimap() {
  if (!miniBase) buildMinimapBase();
  const N = mini.width;
  const s = N / P.WORLD_SIZE;
  mctx.drawImage(miniBase, 0, 0);

  if (hotspot) {
    mctx.strokeStyle = '#e85d5d';
    mctx.lineWidth = 2;
    mctx.beginPath();
    mctx.arc(hotspot.x * s, hotspot.y * s, Math.max(4, hotspot.r * s), 0, Math.PI * 2);
    mctx.stroke();
  }

  const st = currentStory();
  if (st) {
    const anchor = anchorForPeriod(st.period);
    mctx.fillStyle = '#c4a35a';
    mctx.fillRect(anchor.x * s - 3.5, anchor.y * s - 3.5, 7, 7);
  }

  for (const e of ents.values()) {
    if (e.id === me.id) continue;
    const x = Number.isFinite(e.rx) ? e.rx : e.x;
    const y = Number.isFinite(e.ry) ? e.ry : e.y;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    mctx.fillStyle = '#7ec8e3';
    mctx.fillRect(x * s - 1.5, y * s - 1.5, 3, 3);
  }

  if (!me.id) return;
  const vw = (CW / zoom) * s;
  const vh = (CH / zoom) * s;
  mctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
  mctx.lineWidth = 1.5;
  mctx.strokeRect(me.rx * s - vw / 2, me.ry * s - vh / 2, vw, vh);
  mctx.save();
  mctx.translate(me.rx * s, me.ry * s);
  mctx.rotate(Math.atan2(me.hy, me.hx));
  mctx.fillStyle = '#f0a060';
  mctx.strokeStyle = '#fff';
  mctx.lineWidth = 2;
  mctx.beginPath();
  mctx.moveTo(9, 0);
  mctx.lineTo(-6, -6);
  mctx.lineTo(-3, 0);
  mctx.lineTo(-6, 6);
  mctx.closePath();
  mctx.stroke();
  mctx.fill();
  mctx.restore();
}

// Screenshot fixture. Same fields the draw loop already reads; no socket.
// Landmark flags reuse this crowd. ?dress=1 keeps the open-snow ring shot
// plus the engaged boss / USE flourish state from the phase-2 dressing track.
function dressFixtureAt(hx, hy, px, py, period = 0) {
  dressMode = true;
  const dressHint = document.getElementById('dress-boss-hint');
  if (dressHint) dressHint.hidden = false;
  $('#join').classList.add('hidden');
  const face = -Math.PI / 5;
  me.id = 1;
  me.tick = period * P.HOTSPOT_PERIOD;
  dressPresentTickBase = me.tick;
  dressPresentStart = performance.now();
  me.name = 'Mara';
  me.x = me.rx = px;
  me.y = me.ry = py;
  me.hx = Math.cos(face);
  me.hy = Math.sin(face);
  cam.x = px;
  cam.y = py;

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
    let x = px + (slot - 3.5) * 26 + (band % 2 ? 8 : 0);
    const ry = py + bands[band];
    if (band === 2 && Math.abs(x - px) < 20) x += Math.sign(x - px || 1) * 12;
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
  hotspot = { x: hx, y: hy, r: P.HOTSPOT_R, tick: me.tick };
  me.flags = P.FLAG_ENGAGED;
  boss = {
    period,
    phase: 0,
    castId: period === 4 ? 4 : period,
    aim: 0,
    ticksLeft: 40,
    hpBand: 200,
  };
  story = {
    period,
    phase: 0,
    castId: boss.castId,
    pieces: Math.min(P.PIECES_TO_SANTA, period),
    defeated: false,
  };
  defeatFx = null;
  periodFx = null;
  // Full strength for the dress shot (fade already elapsed).
  ringFade = { key: ringFadeKey(), start: performance.now() - RING_FADE_MS };
  prevBossKey = `${period}:0`;
  wizardFx = null;
  vendorTalk = { prop: null, alpha: 0 };
  castUi = 'idle';
  prevTicksLeft = 0;
  resetDressCast();
  noteBossFrame(boss);
  const seqAt = DRESS_STORY_SEQ.findIndex(
    (s) => s.period === period && s.phase === 0 && s.castId === boss.castId && !s.defeated,
  );
  dressBossCycle = seqAt >= 0 ? seqAt : 0;
  balance = 42;
  presents = 3;
  updatePresentsHud();
  updatePiecesHud();
  // Space / E still cycles RESULT branches; auto-repop keeps C1 screenshotable without covering the boss on first paint.
  dressOutcome = 2;
  toast(`${OUTCOMES[1]} · balance ${balance}`);
  updateCombatHud();
}

function dressFixture() {
  // Hotspot on free snow. Camera on the r=200 ring so zoom 2.4 frames
  // the present ring; period 0 floor/boss sit at the fixed anchor (ADR-015).
  const hx = FREE_WORLD0 + 400;
  const hy = 5000;
  dressFixtureAt(hx, hy, hx + P.HOTSPOT_R, hy, 0);
}

const dress = new URLSearchParams(location.search).get('dress');
if (dress === '1') dressFixture();
else if (dress === 'square') dressFixtureAt(4600, 5400, 4600, 5488, 4);
else if (dress === 'market') dressFixtureAt(4600, 5400, 4510, 5435, 4);
else if (dress === 'mere') dressFixtureAt(5400, 4600, 5400, 4600, 2);
else if (dress === 'path') dressFixtureAt(5008, 4992, 5008, 4992, 0);

requestAnimationFrame(frame);

// Debug handle for manual / automated checks.
window.__fpm = {
  me,
  ents,
  get hotspot() { return hotspot; },
  get boss() { return boss; },
  get story() { return story; },
  get defeatFx() { return defeatFx; },
  get balance() { return balance; },
  get presents() { return presents; },
  get presentField() { return presentField; },
  get catchFx() { return catchFx; },
  get useFx() { return useFx; },
  get throwFx() { return throwFx; },
  get presentArmed() { return presentArmed; },
  get stunUntil() { return stunUntil; },
  get lastTelegraphAim() { return lastTelegraphAim; },
  get periodFx() { return periodFx; },
  get wizardFx() { return wizardFx; },
  get bossGuide() {
    const st = currentStory();
    if (!st || st.defeated || !me.id) return null;
    const anchor = anchorForPeriod(st.period);
    const px = Number.isFinite(me.rx) ? me.rx : me.x;
    const py = Number.isFinite(me.ry) ? me.ry : me.y;
    return {
      x: anchor.x,
      y: anchor.y,
      dist: Math.hypot(anchor.x - px, anchor.y - py),
      name: BOSS_NAMES[st.castId] || 'Boss',
    };
  },
  get vendorTalk() {
    const p = vendorTalk.prop;
    const spec = talkSpec(p);
    return spec ? { id: spec.id, name: spec.name, line: spec.line, alpha: vendorTalk.alpha } : null;
  },
  get townsfolk() {
    return TOWNSFOLK.map((n) => ({ id: n.id, name: n.name, x: n.x, y: n.y, line: n.line }));
  },
  get castUi() { return castUi; },
  get dressCastPhase() { return dressCastPhase; },
  get krampusPattern() { return krampusPattern; },
  get dir() { return dir; },
  sendUse,
  sendCast,
  sendPresentAction,
  collectPresents,
  dressCycleBoss,
  aimOf,
  startUseFx,
};
