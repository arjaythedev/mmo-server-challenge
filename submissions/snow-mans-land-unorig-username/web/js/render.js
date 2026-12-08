// Canvas2D renderer: snow ground, players and snowmen, drop rings, blizzard fog. Reads state, owns none.
import { TEAMS } from './ui.js';

const PX_PER_UNIT = 3.2; // at 1080p (spec 7.4): the 150-unit fog circle fills the screen height
export const pxPerUnit = (h) => PX_PER_UNIT * (h / 1080);
const FOG_NEAR = 120, FOG_FAR = 150; // units
const SIZE = 10000;
const R = 8; // player radius in units

const flakes = Array.from({ length: 90 }, (_, i) => ({ a: (i * 97) % 360, d: 20 + ((i * 53) % 140), s: 0.5 + (i % 5) * 0.25 }));

export function fmtClock(secs) {
  secs = Math.max(0, Math.ceil(secs));
  return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
}

function person(g, x, y, scale, e) {
  const t = TEAMS[e.team & 3];
  g.fillStyle = 'rgba(0,0,0,0.15)';
  g.beginPath(); g.ellipse(x, y + R * scale * 0.8, R * scale, R * scale * 0.45, 0, 0, 7); g.fill();
  if (e.snowman) {
    const r = R * scale;
    g.fillStyle = '#fff'; g.strokeStyle = '#8fa6b5'; g.lineWidth = Math.max(1, scale * 0.4);
    for (const [dy, k] of [[0.5, 1], [-0.8, 0.75], [-1.8, 0.55]]) {
      g.beginPath(); g.arc(x, y + dy * r, r * k, 0, 7); g.fill(); g.stroke();
    }
    g.fillStyle = t.color; // scarf in the team colour
    g.fillRect(x - r * 0.6, y - 1.35 * r, r * 1.2, r * 0.28);
    g.fillRect(x + r * 0.2, y - 1.35 * r, r * 0.28, r * 0.8);
  } else {
    g.fillStyle = t.color; g.strokeStyle = '#fff'; g.lineWidth = Math.max(1.5, scale * 0.6);
    g.beginPath(); g.arc(x, y, R * scale, 0, 7); g.fill(); g.stroke();
  }
  if (e.name) {
    g.font = `${Math.round(Math.max(11, 4 * scale))}px system-ui, sans-serif`;
    g.textAlign = 'center'; g.fillStyle = '#12202b';
    g.fillText(e.name, x, y - R * scale * (e.snowman ? 2.6 : 1.5));
  }
}

function ring(g, x, y, r, color, dash) {
  g.save();
  g.setLineDash(dash ? [14, 10] : []); g.lineWidth = 4; g.strokeStyle = color;
  g.beginPath(); g.arc(x, y, r, 0, 7); g.stroke();
  g.restore();
}

// Arrow on a circle around the screen centre, pointing at (tx, ty) screen coordinates.
function arrow(g, w, h, tx, ty, color, label) {
  const cx = w / 2, cy = h / 2, dx = tx - cx, dy = ty - cy, d = Math.hypot(dx, dy) || 1;
  const rad = Math.min(w, h) * 0.42, a = Math.atan2(dy, dx), x = cx + (dx / d) * rad, y = cy + (dy / d) * rad;
  g.save();
  g.translate(x, y); g.rotate(a);
  g.fillStyle = color; g.strokeStyle = '#fff'; g.lineWidth = 2;
  g.beginPath(); g.moveTo(16, 0); g.lineTo(-10, -11); g.lineTo(-10, 11); g.closePath(); g.fill(); g.stroke();
  g.restore();
  const u = Math.max(0.8, h / 1080); // font scale as in hud.js
  g.font = `600 ${Math.round(13 * u)}px system-ui, sans-serif`; g.textAlign = 'center'; g.fillStyle = '#12202b';
  g.fillText(label, x - (dx / d) * 40 * u, y - (dy / d) * 40 * u + 4 * u);
}

// s: {w, h, cam: [x, y], self, ents, drop: {x, y, r} | null, next: {x, y, r, secs} | null, time (ms), overlays: [fn(g, view)]}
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
    g.font = `700 ${Math.round(28 * fu)}px system-ui, sans-serif`; g.textAlign = 'center'; g.fillStyle = '#9a6f00';
    g.fillText('5x', sx(s.drop.x), sy(s.drop.y) + 10 * fu);
  }
  if (s.next) ring(g, sx(s.next.x), sy(s.next.y), s.next.r * k, '#7a8fa0', true);

  const all = [...s.ents, s.self].filter(Boolean).sort((a, b) => a.y - b.y);
  for (const e of all) person(g, sx(e.x), sy(e.y), k, e);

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

  // markers on top of the fog: arrows to off-screen drops, the countdown
  const px = s.self ? s.self.x : cx, py = s.self ? s.self.y : cy, view = h / 2 / k;
  if (s.drop) {
    const d = Math.hypot(s.drop.x - px, s.drop.y - py);
    if (d > view) arrow(g, w, h, sx(s.drop.x), sy(s.drop.y), '#e0a800', `5x Supply Drop ${Math.round(d)}`);
  }
  if (s.next) {
    const d = Math.hypot(s.next.x - px, s.next.y - py);
    if (d > view) arrow(g, w, h, sx(s.next.x), sy(s.next.y), '#7a8fa0', `next ${Math.round(d)}`);
    else { g.font = `600 ${Math.round(14 * fu)}px system-ui, sans-serif`; g.textAlign = 'center'; g.fillStyle = '#4b6070'; g.fillText('next drop', sx(s.next.x), sy(s.next.y)); }
    g.font = `700 ${Math.round(18 * fu)}px system-ui, sans-serif`; g.textAlign = 'center'; g.fillStyle = '#12202b';
    g.fillText(`Incoming: Supply Drop in ${fmtClock(s.next.secs)}`, w / 2, 32 * fu);
  }
  for (const fn of s.overlays || []) fn(g, { w, h, k, sx, sy, cam: s.cam, next: s.next });
}
