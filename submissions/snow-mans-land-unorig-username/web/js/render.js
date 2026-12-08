// Canvas2D renderer: snow ground, players by role, drop rings, the Yeti Pass, blizzard fog. Reads state, owns none.
import { TEAMS } from './ui.js';
import { ROLE, RULES, markFor, namedIds } from './roles.js';

const PX_PER_UNIT = 3.2; // at 1080p (spec 7.4): the 150-unit fog circle fills the screen height
export const pxPerUnit = (h) => PX_PER_UNIT * (h / 1080);
const FOG_NEAR = 120, FOG_FAR = 150; // units
const SIZE = 10000;
const R = 8; // player radius in units
const FLASH_MS = 80; // a victim of your hit fills white this long (main.js sets flashAt)
const PASS_COLOR = '#7b4fc9'; // purple: no team, ring or threat colour is near it
const SHAG = Array.from({ length: 18 }, (_, i) => { const a = (i / 18) * 2 * Math.PI, m = i % 2 ? 0.8 : 1; return [Math.cos(a) * m, Math.sin(a) * m]; });
const size = (e) => R * (e.role === ROLE.YETI ? 1.6 : 1);

const flakes = Array.from({ length: 90 }, (_, i) => ({ a: (i * 97) % 360, d: 20 + ((i * 53) % 140), s: 0.5 + (i % 5) * 0.25 }));

// Headgear on a head of radius r whose top is at y; each returns the top of what it drew.
function hat(g, x, y, r, color) {
  const b = y + r * 0.35, t = b - r * 1.5;
  g.fillStyle = color; g.strokeStyle = '#fff';
  g.beginPath(); g.moveTo(x - r * 0.8, b); g.lineTo(x + r * 0.8, b); g.lineTo(x + r * 0.45, t); g.closePath(); g.fill(); g.stroke();
  return t;
}
function crown(g, x, y, r) {
  const w = r * 0.8, b = y + r * 0.25, t = b - r;
  g.fillStyle = '#ffd23f'; g.strokeStyle = '#6b4a00';
  g.beginPath(); g.moveTo(x - w, b); g.lineTo(x - w, t); g.lineTo(x - w / 2, b - r * 0.45); g.lineTo(x, t - r * 0.15);
  g.lineTo(x + w / 2, b - r * 0.45); g.lineTo(x + w, t); g.lineTo(x + w, b); g.closePath(); g.fill(); g.stroke();
  return t - r * 0.15;
}

// One player at screen (x, y), k px per unit. Looks (spec 14.7): Elf hat, Queen crown, Yeti 1.6x shaggy with a team
// scarf, gift box over a carrier, ice block over a frozen Elf, a puddle for a melted Queen, a snow cap on an idle player.
// The name shows only when named; flash: your hit just landed on them, so the team colour turns white. Returns the top of what it drew.
function person(g, x, y, k, e, named, flash = false) {
  const team = flash ? '#fff' : TEAMS[e.team & 3].color, r = size(e) * k, lw = Math.max(1.5, k * 0.6);
  g.fillStyle = 'rgba(0,0,0,0.15)';
  g.beginPath(); g.ellipse(x, y + r * 0.8, r, r * 0.45, 0, 0, 7); g.fill();
  let top = y - r; // top of the look so far: headgear, then the gift box and the name go above it
  g.lineWidth = lw;
  if (e.out && e.role === ROLE.QUEEN) { // melted
    g.globalAlpha = 0.6; g.fillStyle = team;
    g.beginPath(); g.ellipse(x, y + r * 0.5, r * 1.5, r * 0.5, 0, 0, 7); g.fill();
    g.globalAlpha = 1; g.strokeStyle = '#fff'; g.stroke();
    top = crown(g, x, y, r * 0.55);
  } else {
    if (e.role === ROLE.YETI) {
      g.fillStyle = '#f3f7fa'; g.strokeStyle = '#6b8394';
      g.beginPath(); for (const [u, v] of SHAG) g.lineTo(x + u * r, y + v * r); g.closePath(); g.fill(); g.stroke();
      g.fillStyle = team;
      g.fillRect(x - r * 0.75, y - r * 0.3, r * 1.5, r * 0.32); g.fillRect(x + r * 0.25, y - r * 0.3, r * 0.3, r * 0.8);
    } else {
      g.fillStyle = team; g.strokeStyle = '#fff';
      g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); g.stroke();
    }
    if (e.role === ROLE.QUEEN) top = crown(g, x, top, r);
    else if (e.role !== ROLE.YETI) top = hat(g, x, top, r, team);
    if (e.snowman) { // idle: a snow cap on the usual look (a full snowman was 2.6x tall and walled off the ring)
      g.fillStyle = '#fff'; g.strokeStyle = '#8fa6b5';
      g.beginPath(); g.ellipse(x, top, r * 0.75, r * 0.32, 0, 0, 7); g.fill(); g.stroke();
      top -= r * 0.32;
    }
    if (e.out) { // frozen
      g.fillStyle = 'rgba(170,215,240,0.6)'; g.strokeStyle = '#eaf7ff';
      g.fillRect(x - r * 1.2, top, r * 2.4, y + r - top); g.strokeRect(x - r * 1.2, top, r * 2.4, y + r - top);
    }
  }
  if (e.gift) { // white box, team ribbon
    const b = r * 0.9, gx = x - b / 2, gy = top - b - r * 0.15;
    g.fillStyle = '#fff'; g.fillRect(gx, gy, b, b);
    g.fillStyle = team; g.fillRect(x - b * 0.12, gy, b * 0.24, b); g.fillRect(gx, gy + b * 0.38, b, b * 0.24);
    g.strokeStyle = '#12202b'; g.lineWidth = 1.5; g.strokeRect(gx, gy, b, b);
    top = gy;
  }
  if (named && e.name) {
    const fs = Math.round(Math.max(11, 4 * k));
    g.font = `${fs}px system-ui, sans-serif`;
    g.textAlign = 'center'; g.fillStyle = '#12202b';
    g.fillText(e.name, x, top - r * 0.3);
    top -= r * 0.3 + fs;
  }
  return top;
}

// Prey: a white pip on the body. Threat: a red rim with a dark outline, so both read on any team colour or snow.
function mark(g, x, y, r, m) {
  g.beginPath();
  if (m === 'prey') { g.arc(x, y, Math.max(3, r * 0.28), 0, 7); g.fillStyle = '#fff'; g.fill(); g.strokeStyle = '#12202b'; g.lineWidth = 1.5; g.stroke(); return; }
  g.arc(x, y, r + 4, 0, 7); g.strokeStyle = '#12202b'; g.lineWidth = 6; g.stroke(); g.strokeStyle = '#d11'; g.lineWidth = 3; g.stroke();
}

function ring(g, x, y, r, color, dash) {
  g.save();
  g.setLineDash(dash ? [14, 10] : []); g.lineWidth = 4; g.strokeStyle = color;
  g.beginPath(); g.arc(x, y, r, 0, 7); g.stroke();
  g.restore();
}

// A label (centre x, baseline y, width w) moves by step until it is clear of every placed one (lh: row height); it is
// then placed. Returns its y.
export function placeLabel(placed, x, y, w, lh, step) {
  while (placed.some((p) => Math.abs(p.x - x) < (p.w + w) / 2 && Math.abs(p.y - y) < lh)) y += step;
  placed.push({ x, y, w });
  return y;
}

// Arrow on a circle around the screen centre, pointing at (tx, ty) screen coordinates. lab: its label {text, k, w} from
// hud.js, measured again only when its text or size changes. goal: the one goal arrow (spec 14.9), 1.6x in white with a
// 3-px ink edge, pulsing 1.0-1.1 at 1 Hz, with a 16-px haloed label; any other arrow is 0.7x at alpha 0.55. placed: this
// frame's arrow labels, so arrows pointing the same way stack their labels instead of overprinting.
function arrow(g, w, h, tx, ty, color, lab, placed, goal, time) {
  const cx = w / 2, cy = h / 2, dx = tx - cx, dy = ty - cy, d = Math.hypot(dx, dy) || 1, u = Math.max(0.8, h / 1080); // font scale as in hud.js
  const rad = Math.min(w, h) * 0.42, x = cx + (dx / d) * rad, y = cy + (dy / d) * rad;
  const sc = goal ? 1.6 * (1.05 - 0.05 * Math.cos((time / 1000) * 2 * Math.PI)) : 0.7, px = Math.round((goal ? 16 : 13) * u);
  g.save();
  g.globalAlpha = goal ? 1 : 0.55;
  g.save(); g.translate(x, y); g.rotate(Math.atan2(dy, dx)); g.scale(sc, sc);
  g.fillStyle = goal ? '#fff' : color; g.strokeStyle = goal ? '#12202b' : '#fff'; g.lineWidth = (goal ? 3 : 2) / sc;
  g.beginPath(); g.moveTo(16, 0); g.lineTo(-10, -11); g.lineTo(-10, 11); g.closePath(); g.fill(); g.stroke();
  g.restore();
  g.font = `${goal ? 800 : 600} ${px}px system-ui, sans-serif`; g.textAlign = 'center';
  if (lab.k !== px) { lab.k = px; lab.w = g.measureText(lab.text).width; }
  const lx = x - (dx / d) * 40 * u, step = (y > cy ? -17 : 17) * u; // stack toward the centre; clear by 15 so sub-pixel offsets cost no extra row
  const ly = placeLabel(placed, lx, y - (dy / d) * 40 * u + 4 * u, lab.w, 15 * u, step);
  if (goal) { g.lineJoin = 'round'; g.lineWidth = 3 * u; g.strokeStyle = '#fff'; g.strokeText(lab.text, lx, ly); }
  g.fillStyle = '#12202b'; g.fillText(lab.text, lx, ly);
  g.restore();
}

// The lift-off label ("Santa lifts off m:ss", plus "(no sleigh this time)" when the lift loads none; built in hud.js) and
// the 4-team paint share bar above the drop ring (X, Y, Rp in px), held on screen; at the top centre when the ring is off screen.
function ringLabel(g, w, h, X, Y, Rp, fu, ring) {
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v)), vis = Math.hypot(X - clamp(X, 0, w), Y - clamp(Y, 0, h)) < Rp;
  const lx = vis ? clamp(X, w * 0.25, w * 0.75) : w / 2, ly = vis ? clamp(Y - Rp - 30 * fu, 40 * fu, h - 80 * fu) : 40 * fu;
  g.font = `700 ${Math.round(18 * fu)}px system-ui, sans-serif`; g.textAlign = 'center'; g.fillStyle = '#12202b';
  g.fillText(ring.label.text, lx, ly);
  const bw = 180 * fu, bh = 10 * fu, bx = lx - bw / 2, by = ly + 8 * fu, sum = ring.share.reduce((a, b) => a + b, 0);
  g.fillStyle = '#fff'; g.fillRect(bx, by, bw, bh);
  let at = bx;
  ring.share.forEach((n, i) => { if (sum) { g.fillStyle = TEAMS[i].color; g.fillRect(at, by, (n / sum) * bw, bh); at += (n / sum) * bw; } });
  g.strokeStyle = '#12202b'; g.lineWidth = 1.5; g.strokeRect(bx, by, bw, bh);
}

// s: {w, h, cam: [x, y], self (with role, out), ents, drop: {x, y, r} | null, next: {x, y, r} | null, time (ms),
//     ring: {share: [4], label: {text}} | null, pass: {x, y, suits, from, to} | null, queen: {x, y} | null, overlays: [fn(g, view)],
//     goal: 'ring' | 'next' | 'queen' | null, labels: {ring, next, pass, queen} (arrow labels {text, k, w} or null)}
export function draw(g, s) {
  const { w, h } = s, k = PX_PER_UNIT * (h / 1080), [cx, cy] = s.cam, fu = Math.max(0.8, h / 1080); // fu: font scale as in hud.js
  const sx = (x) => w / 2 + (x - cx) * k, sy = (y) => h / 2 + (y - cy) * k;
  g.fillStyle = '#58626b'; g.fillRect(0, 0, w, h); // beyond the world edge
  g.fillStyle = '#eef4f8';
  const x0 = sx(0), y0 = sy(0), x1 = sx(SIZE), y1 = sy(SIZE);
  g.fillRect(x0, y0, x1 - x0, y1 - y0);
  if (s.paint) { // only the visible part of the 400 x 400 canvas (a 32000 px destination is slow to clip)
    const u = 25 * k, c0 = Math.max(0, Math.floor((-x0) / u)), r0 = Math.max(0, Math.floor((-y0) / u));
    const c1 = Math.min(400, Math.ceil((w - x0) / u)), r1 = Math.min(400, Math.ceil((h - y0) / u));
    if (c1 > c0 && r1 > r0) { g.imageSmoothingEnabled = true; g.drawImage(s.paint, c0, r0, c1 - c0, r1 - r0, x0 + c0 * u, y0 + r0 * u, (c1 - c0) * u, (r1 - r0) * u); }
  }
  g.strokeStyle = 'rgba(120,150,170,0.22)'; g.lineWidth = 1; g.beginPath(); // faint grid so motion reads
  const half = Math.max(w, h) / 2 / k + 50;
  for (let gx = Math.max(0, Math.floor((cx - half) / 50) * 50); gx <= Math.min(SIZE, cx + half); gx += 50) { g.moveTo(sx(gx), 0); g.lineTo(sx(gx), h); }
  for (let gy = Math.max(0, Math.floor((cy - half) / 50) * 50); gy <= Math.min(SIZE, cy + half); gy += 50) { g.moveTo(0, sy(gy)); g.lineTo(w, sy(gy)); }
  g.stroke();

  if (s.drop) {
    ring(g, sx(s.drop.x), sy(s.drop.y), s.drop.r * k, '#e0a800', false);
    g.fillStyle = 'rgba(224,168,0,0.10)'; g.beginPath(); g.arc(sx(s.drop.x), sy(s.drop.y), s.drop.r * k, 0, 7); g.fill();
  }
  if (s.next) ring(g, sx(s.next.x), sy(s.next.y), s.next.r * k, '#7a8fa0', true);
  if (s.pass) { // the stampede lane from the old drop to the new one, and the gate on its 50-unit zone
    const p = s.pass, X = sx(p.x), Y = sy(p.y), u = 6 * k;
    g.save(); g.setLineDash([18, 14]); g.lineWidth = 3; g.strokeStyle = 'rgba(123,79,201,0.55)';
    g.beginPath(); g.moveTo(sx(p.from.x), sy(p.from.y)); g.lineTo(sx(p.to.x), sy(p.to.y)); g.stroke(); g.restore();
    g.fillStyle = 'rgba(123,79,201,0.12)'; g.strokeStyle = PASS_COLOR; g.lineWidth = 2;
    g.beginPath(); g.arc(X, Y, RULES.pass * k, 0, 7); g.fill(); g.stroke();
    g.fillStyle = PASS_COLOR; g.strokeStyle = '#fff';
    for (const [rx, ry, rw, rh] of [[-3, -4, 1, 5], [2, -4, 1, 5], [-3.6, -4.8, 7.2, 1.2]]) { g.fillRect(X + rx * u, Y + ry * u, rw * u, rh * u); g.strokeRect(X + rx * u, Y + ry * u, rw * u, rh * u); }
    g.font = `700 ${Math.round(15 * fu)}px system-ui, sans-serif`; g.textAlign = 'center'; g.fillStyle = '#4a2a8a';
    g.fillText(`Yeti Pass: ${p.suits} suit${p.suits === 1 ? '' : 's'}`, X, Y + 2 * u + 16 * fu);
  }

  const all = [...s.ents, s.self].filter(Boolean).sort((a, b) => a.y - b.y), me = s.self, named = me ? namedIds(me, s.ents) : new Set();
  for (const e of all) if (e !== me) person(g, sx(e.x), sy(e.y), k, e, named.has(e.id), s.time - e.flashAt < FLASH_MS);
  if (me) { // you after the crowd, so it can't hide you: a white ring at your feet and YOU over your name
    const X = sx(me.x), Y = sy(me.y), r = size(me) * k;
    g.beginPath(); g.ellipse(X, Y + r * 0.8, r * 1.6, r * 0.75, 0, 0, 7);
    g.strokeStyle = '#12202b'; g.lineWidth = 9 * fu; g.stroke(); g.strokeStyle = '#fff'; g.lineWidth = 5 * fu; g.stroke();
    const top = person(g, X, Y, k, me, true) - 4 * fu;
    g.font = `800 ${Math.round(15 * fu)}px system-ui, sans-serif`; g.textAlign = 'center';
    g.strokeStyle = '#fff'; g.lineWidth = 4 * fu; g.strokeText('YOU', X, top); g.fillStyle = '#12202b'; g.fillText('YOU', X, top);
  }
  if (me) for (const e of all) { // after everyone, so the crowd can't cover a mark
    const m = markFor(me, e, Math.hypot(e.x - me.x, e.y - me.y));
    if (m) mark(g, sx(e.x), sy(e.y), size(e) * k, m);
  }

  // blizzard: fog from FOG_NEAR to FOG_FAR units around the player, drifting flakes inside it
  const fx = sx(s.self ? s.self.x : cx), fy = sy(s.self ? s.self.y : cy);
  const fog = g.createRadialGradient(fx, fy, FOG_NEAR * k, fx, fy, FOG_FAR * k);
  fog.addColorStop(0, 'rgba(236,243,248,0)'); fog.addColorStop(1, 'rgba(236,243,248,1)');
  g.fillStyle = fog; g.fillRect(0, 0, w, h);
  g.fillStyle = 'rgba(255,255,255,0.8)';
  const t = s.time / 1000;
  for (const f of flakes) {
    const a = ((f.a + t * 12 * f.s) * Math.PI) / 180, d = (f.d + ((t * 30 * f.s) % 40)) * k;
    g.fillRect(fx + Math.cos(a) * d, fy + Math.sin(a) * d - ((t * 60 * f.s) % 30), 2 * f.s + 1, 2 * f.s + 1);
  }

  // markers on top of the fog: Queen halos out to the fog's edge, arrows to what is off screen, the ring countdown
  const placed = [], px = s.self ? s.self.x : cx, py = s.self ? s.self.y : cy, view = h / 2 / k, pulse = 0.5 + 0.5 * Math.sin(s.time / 160);
  for (const e of all) {
    if (e.role !== ROLE.QUEEN || e.out || Math.hypot(e.x - px, e.y - py) > FOG_FAR) continue;
    g.strokeStyle = `rgba(255,200,40,${0.45 + 0.4 * pulse})`; g.lineWidth = Math.max(3, R * k * 0.35);
    g.beginPath(); g.arc(sx(e.x), sy(e.y), R * k * (1.8 + 0.35 * pulse), 0, 7); g.stroke();
  }
  const lab = s.labels || {}, far = (p, r) => Math.hypot(p.x - px, p.y - py) > r; // arrow labels are in seconds, from hud.js
  if (s.drop && lab.ring && far(s.drop, view)) arrow(g, w, h, sx(s.drop.x), sy(s.drop.y), '#e0a800', lab.ring, placed, s.goal === 'ring', s.time);
  if (s.next) { // its arrow only when it is the goal
    if (!far(s.next, view)) { g.font = `600 ${Math.round(14 * fu)}px system-ui, sans-serif`; g.textAlign = 'center'; g.fillStyle = '#4b6070'; g.fillText("Santa's next ring", sx(s.next.x), sy(s.next.y)); }
    else if (s.goal === 'next' && lab.next) arrow(g, w, h, sx(s.next.x), sy(s.next.y), '#7a8fa0', lab.next, placed, true, s.time);
  }
  // the gate fades into the fog from FOG_NEAR, well inside the screen's half height
  if (s.pass && lab.pass && far(s.pass, FOG_NEAR)) arrow(g, w, h, sx(s.pass.x), sy(s.pass.y), PASS_COLOR, lab.pass, placed, false, s.time);
  // her halo shows over the fog out to FOG_FAR, the arrow takes over past it
  if (s.queen && s.self && lab.queen && far(s.queen, FOG_FAR)) arrow(g, w, h, sx(s.queen.x), sy(s.queen.y), TEAMS[s.self.team & 3].color, lab.queen, placed, s.goal === 'queen', s.time);
  if (s.drop && s.ring?.label) ringLabel(g, w, h, sx(s.drop.x), sy(s.drop.y), s.drop.r * k, fu, s.ring);
  for (const fn of s.overlays || []) fn(g, { w, h, k, sx, sy, cam: s.cam, next: s.next });
}
