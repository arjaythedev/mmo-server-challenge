// Lean core-loop client: HELLO / MOVE / USE over the official bridge.
import { C, S, P } from './protocol.js';
import { W, createSplitter } from './wire.js';

const OUTCOMES = ['common', 'uncommon', 'rare', 'epic', 'legendary', 'mythic'];
const REJECT = {
  15: 'Use needs a second to cool down',
  16: 'Layer not allowed here',
  17: 'Layer locked',
};

const $ = (s) => document.querySelector(s);
const canvas = $('#scene');
const ctx = canvas.getContext('2d');
const posEl = $('#pos');
const balEl = $('#bal');
const tickEl = $('#tick');
const toastEl = $('#toast');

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
// Ring skin fade: restart when period floor identity or hotspot position jumps.
let ringFade = { key: '', start: 0 };
let balance = 0;
let moveSeq = 0;
let useSeq = 0;
let dir = [0, 0];
const keys = new Set();
let toastTimer = 0;
let lastHud = 0;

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
      toast(`Use: ${OUTCOMES[outcome] || outcome} · balance ${balance}`);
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
      toast(REJECT[reason] || `Rejected (${reason})`);
      break;
    }
    default:
      // ADR-013 extensions. This reader is one frame, so skipping the payload is safe.
      // Drawing BOSS is the Dec 19 canvas task.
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
  send(new W(C.USE).u32(++useSeq));
}

window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' || !me.id) return;
  const k = e.key.toLowerCase();
  if (e.code === 'Space' || k === 'e') {
    e.preventDefault();
    if (!e.repeat) sendUse();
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
// Static copy of CreateValley() — sample cell centers. Do not fetch a map file.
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
  cells.fill(REGION_CRAG);
  for (let r = 0; r < GRID; r++) {
    const y = (r + 0.5) * TERRAIN_CELL;
    const row = r * GRID;
    for (let c = 0; c < GRID; c++) {
      const x = (c + 0.5) * TERRAIN_CELL;
      const basin = sdRoundedBox(x, y, 5000, 5000, 1000, 1000, 200);
      if (basin > 0) continue;
      cells[row + c] = (basin >= -100 && basin < 0) ? REGION_PINE : REGION_SNOW;
    }
  }
  for (let r = 0; r < GRID; r++) {
    const y = (r + 0.5) * TERRAIN_CELL;
    const row = r * GRID;
    for (let c = 0; c < GRID; c++) {
      if (cells[row + c] === REGION_CRAG) continue;
      const x = (c + 0.5) * TERRAIN_CELL;
      if (insideEllipse(x, y, 5400, 4600, 200, 140)) cells[row + c] = REGION_ICE;
      if (sdRoundedBox(x, y, 4600, 5400, 180, 130, 40) <= 0) cells[row + c] = REGION_COBBLE;
    }
  }
  return cells;
}

const valley = buildValley();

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

const treeParts = makeTree();
const pineParts = makePine();
const stallParts = makeStall();
const PROPS = [
  { x: 4600, y: 5400, w: 40, parts: treeParts },
  { x: 4440, y: 5290, w: 96, parts: makeRoof('west') },
  { x: 4540, y: 5290, w: 96, parts: makeRoof('mid') },
  { x: 4640, y: 5290, w: 96, parts: makeRoof('east') },
  { x: 4707, y: 5191, w: 44, parts: stallParts },
  { x: 4809, y: 5293, w: 44, parts: stallParts },
  { x: 5217, y: 4672, w: 36, parts: pineParts },
  { x: 5327, y: 4783, w: 36, parts: pineParts },
  { x: 5320, y: 4442, w: 36, parts: pineParts },
  { x: 5480, y: 4442, w: 36, parts: pineParts },
];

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
  ctx.fillStyle = REGION_FILL[REGION_CRAG];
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
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, p.w * 0.55 * 0.5, 4, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  });
}

function drawProp(p) {
  withWorld(() => {
    ctx.translate(p.x, p.y);
    ctx.scale(1, -1);
    for (let i = 0; i < p.parts.length; i++) {
      ctx.fillStyle = p.parts[i].color;
      ctx.fill(p.parts[i].path);
    }
  });
}

// Period floor (terrain-plan ring skin). Position from HOTSPOT; identity from
// tick / 1200 % 5, Krampus after tick 600 of Santa's period. Not from walk mask.
const RING_OUTER = P.HOTSPOT_R * 1.5; // chase checkpoint
const RING_FADE_MS = 1500;
const PERIOD_FLOOR = [
  '#c4a574', // Goblin King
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

function ringFloorColor(tick) {
  const period = Math.floor(tick / P.HOTSPOT_PERIOD) % 5;
  if (period === 4 && tick % P.HOTSPOT_PERIOD >= P.HOTSPOT_PERIOD / 2) {
    return KRAMPUS_FLOOR;
  }
  return PERIOD_FLOOR[period];
}

function drawRingSkin(now) {
  if (!hotspot) return;
  const tick = me.tick || hotspot.tick;
  const color = ringFloorColor(tick);
  const key = `${color}@${hotspot.x.toFixed(1)},${hotspot.y.toFixed(1)}`;
  if (key !== ringFade.key) {
    ringFade = { key, start: now };
  }
  const fade = Math.min(1, Math.max(0, (now - ringFade.start) / RING_FADE_MS));
  if (fade <= 0) return;

  const x = sx(hotspot.x);
  const y = sy(hotspot.y);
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
  drawRingSkin(t);
  drawEdgeInk();
  drawPropShadows();
  stepSnow(snowFar, dt, t, 18, 12);
  paintSnow(snowFar, 1.05, 1.2, 'rgba(255,255,255,0.82)');
  drawHotspot();

  const list = [];
  for (const e of ents.values()) {
    if (e.id === me.id) continue;
    list.push(e);
  }
  if (me.id) list.push(me);
  for (let i = 0; i < PROPS.length; i++) list.push(PROPS[i]);
  list.sort((a, b) => (a.parts ? a.y : a.ry) - (b.parts ? b.y : b.ry));
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (item.parts) drawProp(item);
    else drawActor(item, item === me);
  }

  stepSnow(snowNear, dt, t, 46, 20);
  paintSnow(snowNear, 1.65, 2.3, 'rgba(255,255,255,0.94)');

  if (t - lastHud > 100) {
    lastHud = t;
    if (me.id) {
      posEl.textContent = `${me.rx.toFixed(0)}, ${me.ry.toFixed(0)}`;
      balEl.textContent = String(balance);
      tickEl.textContent = String(me.tick);
    }
  }
}
// Screenshot fixture. Same fields the draw loop already reads; no socket.
// Landmark flags reuse this crowd. ?dress=1 keeps the open-snow ring shot.
function dressFixtureAt(hx, hy, px, py) {
  $('#join').classList.add('hidden');
  const face = -Math.PI / 5;
  me.id = 1;
  me.tick = 0;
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
  hotspot = { x: hx, y: hy, r: P.HOTSPOT_R, tick: 0 };
  // Full strength for the dress shot (fade already elapsed).
  ringFade = { key: `${ringFloorColor(0)}@${hx.toFixed(1)},${hy.toFixed(1)}`, start: performance.now() - RING_FADE_MS };
}

function dressFixture() {
  // Hotspot on free snow. Camera on the r=200 ring so zoom 2.4 frames
  // period floor inward, the blend, and permanent tint past 300.
  const hx = FREE_WORLD0 + 400;
  const hy = 5000;
  dressFixtureAt(hx, hy, hx + P.HOTSPOT_R, hy);
}

const dress = new URLSearchParams(location.search).get('dress');
if (dress === '1') dressFixture();
else if (dress === 'square') dressFixtureAt(4600, 5400, 4600, 5400);
else if (dress === 'mere') dressFixtureAt(5400, 4600, 5400, 4600);
else if (dress === 'path') dressFixtureAt(5008, 4992, 5008, 4992);

requestAnimationFrame(frame);

// Debug handle for manual / automated checks.
window.__fpm = { me, ents, get hotspot() { return hotspot; }, get balance() { return balance; }, get dir() { return dir; } };
