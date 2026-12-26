// Minimap, drawn in the browser from the fixed city plan. The stylised map (flat areas, light road
// lines, soft building blocks) is rendered once to an offscreen canvas; each frame only blits it and draws the markers.
//   const mm = new Minimap(plan, canvas);
//   mm.draw({ me: {x, y, dir, vehicle}, players: [{x, y, flags}], opps: [{x, y, kind: 'vc'|'raid'|'talent', taken}],
//             hotspot: {x, y, r}, jumpIn: 23, full: false, t, font,
//             flights: [{x, y, heading}],   aircraft in the air; me.vehicle is the marker for the ride you are aboard
//             pick: { x, y, name, at: {x, y}, mode: 'drive'|'fly', path: [{x, y}], car: bool, note } }
// Drop-off picker (full map): the game turns a tap with mm.toWorld into a spot, passes it through rides.js dropPoint
// and draws it as `pick` (path: roadPath for a car, to preview the route; car: false greys out CAR with `note`). A pin
// marks where the ride ends (`at` = the tapped spot when it was moved to a kerb), a card under the map names it with
// CAR, FLY, GO and X buttons; mm.pickButton(px, py) -> 'drive' | 'fly' | 'go' | 'cancel' | null for a tap there.
// Area map (drawArea / areaWorld): part of the city at any zoom with a trip on it, for the HypePad's Surge app.
// Corner map: the area around you (VIEW world units across), north up, you in the middle; Demo Day as a ring when in
// view, otherwise an arrow on the edge with its countdown. Full map (full: true): the whole city, labelled, with a legend.
// The canvas backing store follows its CSS size (and the device pixel ratio), so callers only size the element.
import { N, G, M, CELL, DISTRICTS, VENUES, CITY } from './cityplan.js';
import { CREST_COLOR } from './ranks.js';

const R = 4;                     // base map pixels per cell
export const VIEW = 1300;        // corner map: world units across
const C = {
  frame: '#3f2631', rim: '#52607c', text: '#ffffff', gold: '#fdbe53', red: '#e84537',
  grass: '#84c669', meadow: '#8bd87d', tree: '#479f4a', median: '#65a556', urban: '#c1ccdd', plaza: '#e9d4d0', tile: '#fec99c', core: '#e38628',
  block: '#8b9bb4', blockSh: '#5a6988', roof: '#84c669', house: '#c19c94', houseSh: '#97695a',
  road: '#ffffff', brick: '#cf8254', bike: '#8b9bb4', water: '#638bb6', waterEdge: '#9daec7', field: '#eaa56c', dirt: '#e19a65', outside: '#4a5773',
};
const GROUND = { [G.GRASS]: C.grass, [G.FLOWERS]: C.meadow, [G.PAVE]: C.urban, [G.STONES]: C.urban, [G.LOT]: C.urban, [G.PLAZA]: C.plaza,
  [G.ROAD]: C.road, [G.RBRIDGE]: C.road, [G.BRIDGE]: C.road, [G.WATER]: C.water, [G.FIELD]: C.field, [G.DIRT]: C.dirt,
  [G.MEDIAN]: C.median, [G.BRICK]: C.brick, [G.BIKE]: C.brick, [G.TILE]: C.tile, [G.CORE]: C.core, [G.ROOF]: C.roof };
/** Venue pins (cells): every venue plaza, where Demo Day, pitches, duels and poaching happen. */
export const LANDMARKS = VENUES.map(v => ({ text: v.name, x: v.cx, y: v.cy }));
const DIR = { right: 0, down: Math.PI / 2, left: Math.PI, up: -Math.PI / 2 };
const OPP = { vc: '#fdbe53', raid: '#ff706d', talent: '#76e4ff' };

function buildBase(plan) {
  const cv = document.createElement('canvas'); cv.width = cv.height = N * R;
  const g = cv.getContext('2d');
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const v = plan.ground[y * N + x]; g.fillStyle = GROUND[v] || C.grass; g.fillRect(x * R, y * R, R, R);
    if (v === G.WATER) {                                            // a lighter bank where water meets land
      g.fillStyle = C.waterEdge;
      if (plan.g(x, y - 1) !== G.WATER) g.fillRect(x * R, y * R, R, 1);
      if (plan.g(x, y + 1) !== G.WATER) g.fillRect(x * R, y * R + R - 1, R, 1);
    }
  }
  for (const d of DISTRICTS) {                                      // a soft tint per district, roads and paths kept clear
    const tint = TINT[d.id]; if (!tint) continue;
    g.fillStyle = tint;
    for (let y = d.y0; y < d.y1; y++) for (let x = d.x0; x < d.x1; x++) if (!CLEAR.has(plan.ground[y * N + x])) g.fillRect(x * R, y * R, R, R);
  }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {          // centre lines on the avenues
    const m = plan.mark[y * N + x]; if (!m || plan.ground[y * N + x] !== G.ROAD) continue;
    g.fillStyle = 'rgba(253,190,83,.75)';
    if (m & M.YE) g.fillRect(x * R + R - 1, y * R, 1, R); if (m & M.YN) g.fillRect(x * R, y * R, R, 1);
  }
  for (const o of plan.objects) if (o.k === 'tree') { g.fillStyle = C.tree; g.beginPath(); g.arc((o.x + o.w / 2) * R, (o.y + o.h - 0.5) * R, R * 0.7, 0, 6.2832); g.fill(); }
  for (const o of plan.objects) {                                   // buildings: rounded soft blocks with a drop shadow
    if (o.k !== 'building' || o.podium) continue;
    const x = o.x * R + 1, y = o.y * R + 1, w = o.w * R - 2, h = o.h * R - 2, sub = o.x < CITY[0] || o.x >= CITY[1] || o.y < CITY[0] || o.y >= CITY[1];
    g.fillStyle = sub ? C.houseSh : C.blockSh; g.beginPath(); g.roundRect(x + 1, y + 1, w, h, 2); g.fill();
    g.fillStyle = sub ? C.house : C.block; g.beginPath(); g.roundRect(x, y, w, h, 2); g.fill();
  }
  return cv;
}
const CLEAR = new Set([G.ROAD, G.RBRIDGE, G.BRIDGE, G.BRICK, G.BIKE, G.TILE, G.CORE, G.WATER, G.MEDIAN, G.PAVE]);
const TINT = { startup: 'rgba(255,112,109,.16)', university: 'rgba(253,190,83,.18)', datacentre: 'rgba(139,155,180,.22)', tensor: 'rgba(118,180,220,.16)',
  unicorn: 'rgba(242,132,98,.16)', cache: 'rgba(157,174,199,.20)', convention: 'rgba(118,228,255,.12)', kernel: 'rgba(132,198,105,.14)',
  latency: 'rgba(0,154,220,.13)', venue: 'rgba(253,190,83,.14)' };

function pill(ctx, text, x, y, fg, align = 'center') {
  const w = Math.ceil(ctx.measureText(text).width) + 10, h = 16, x0 = Math.round(align === 'center' ? x - w / 2 : align === 'right' ? x - w : x), y0 = Math.round(y);
  ctx.fillStyle = C.frame; ctx.fillRect(x0 - 1, y0 - 1, w + 2, h + 2);
  ctx.fillStyle = 'rgba(38,43,68,.94)'; ctx.fillRect(x0, y0, w, h);
  ctx.fillStyle = fg; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(text, x0 + 5, y0 + h / 2 + 1);
}
function arrow(ctx, x, y, a, k, fill) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(a); ctx.fillStyle = fill; ctx.strokeStyle = C.frame; ctx.lineWidth = 2; ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.moveTo(k, 0); ctx.lineTo(-k * 0.75, -k * 0.8); ctx.lineTo(-k * 0.3, 0); ctx.lineTo(-k * 0.75, k * 0.8); ctx.closePath();
  ctx.stroke(); ctx.fill(); ctx.restore();
}
function dot(ctx, x, y, r, fill) {
  ctx.fillStyle = C.frame; ctx.beginPath(); ctx.arc(x, y, r + 1.5, 0, 6.2832); ctx.fill();
  ctx.fillStyle = fill; ctx.beginPath(); ctx.arc(x, y, r, 0, 6.2832); ctx.fill();
}
function planeIcon(ctx, x, y, heading, k = 1, fill = '#ffffff') {      // a little aircraft seen from above
  ctx.save(); ctx.translate(x, y); ctx.rotate(heading * Math.PI / 4); ctx.scale(k, k); ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.moveTo(7, 0); ctx.lineTo(1, -1.5); ctx.lineTo(-1, -6); ctx.lineTo(-3, -6); ctx.lineTo(-2, -1.5); ctx.lineTo(-5, -1.5); ctx.lineTo(-6.5, -3.5);
  ctx.lineTo(-7.5, -3.5); ctx.lineTo(-6.5, 0); ctx.lineTo(-7.5, 3.5); ctx.lineTo(-6.5, 3.5); ctx.lineTo(-5, 1.5); ctx.lineTo(-2, 1.5); ctx.lineTo(-3, 6); ctx.lineTo(-1, 6); ctx.lineTo(1, 1.5); ctx.closePath();
  ctx.strokeStyle = C.frame; ctx.lineWidth = 2.5 / k; ctx.stroke(); ctx.fillStyle = fill; ctx.fill(); ctx.restore();
}
function vehicleIcon(ctx, x, y, vehicle, size, fill) {
  if (vehicle.fly) {
    planeIcon(ctx, x, y, vehicle.heading ?? 6, size, fill);
    return;
  }
  ctx.save(); ctx.translate(x, y); ctx.rotate(DIR[vehicle.dir] ?? 0); ctx.scale(size, size);
  ctx.fillStyle = C.frame; ctx.fillRect(-8, -5, 16, 10);
  ctx.fillStyle = fill; ctx.fillRect(-7, -4, 14, 8);
  ctx.fillStyle = '#c0cbdc'; ctx.fillRect(1, -3, 3, 6);
  ctx.fillStyle = C.gold; ctx.fillRect(6, -4, 1, 2); ctx.fillRect(6, 2, 1, 2);
  ctx.restore();
}
function oppIcon(ctx, x, y, kind, taken, k = 1) {
  const s = 4 * k; ctx.globalAlpha = taken ? 0.35 : 1; ctx.fillStyle = C.frame;
  if (kind === 'raid') {                                            // rival office: a little building with a door
    ctx.fillRect(x - s - 1.5, y - s - 1.5, s * 2 + 3, s * 2 + 3); ctx.fillStyle = OPP.raid; ctx.fillRect(x - s, y - s, s * 2, s * 2);
    ctx.fillStyle = C.frame; ctx.fillRect(x - k, y, k * 2, s);
  } else if (kind === 'talent') {                                   // talent: a diamond
    const d = (e, c) => { ctx.fillStyle = c; ctx.beginPath(); ctx.moveTo(x, y - e); ctx.lineTo(x + e, y); ctx.lineTo(x, y + e); ctx.lineTo(x - e, y); ctx.fill(); };
    d(s + 2.5, C.frame); d(s, OPP.talent);
  } else {                                                          // VC table: a gold coin
    dot(ctx, x, y, s, OPP.vc); ctx.fillStyle = C.frame; ctx.fillRect(x - k / 2, y - s + 1.5 * k, k, s * 2 - 3 * k);
  }
  ctx.globalAlpha = 1;
}

export class Minimap {
  constructor(plan, canvas) {
    this.plan = plan; this.canvas = canvas; this.ctx = canvas.getContext('2d');
    this.base = buildBase(plan); this.fullCache = null;
    this.districts = DISTRICTS.filter(d => d.kind === 'campus').map(d => ({ name: d.name, x: (d.x0 + d.x1) / 2, y: (d.y0 + d.y1) / 2 }));
    this.greenways = DISTRICTS.filter(d => d.kind === 'greenway').map(d => ({ name: d.name.replace(' Greenway', ''), x: (d.x0 + d.x1) / 2 - 12, y: (d.y0 + d.y1) / 2 - 12 }));
  }
  /** Match the backing store to the element's CSS size; returns the CSS size, or null while hidden. */
  fit() {
    const cv = this.canvas, w = cv.clientWidth, h = cv.clientHeight; if (!w || !h) return null;
    const dpr = Math.min(2, window.devicePixelRatio || 1), W = Math.round(w * dpr), H = Math.round(h * dpr);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0); return { w, h };
  }
  /** The city square on the full map, in CSS pixels, leaving room for the title and the close hint. */
  fullRect(w, h) { const side = Math.max(50, Math.min(w - 24, h - 84)); return { x: Math.round((w - side) / 2), y: Math.round((h - side) / 2) + 10, side }; }
  /** Canvas backing-store pixel on the full map -> the drop-off card's button there ('drive', 'fly', 'go', 'cancel'), or null. */
  pickButton(px, py) {
    const dpr = this.canvas.width / (this.canvas.clientWidth || 1), x = px / dpr, y = py / dpr;
    const b = (this.pickRects || []).find(b => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h); return b && !b.off ? b.id : null;
  }
  /** Canvas backing-store pixel on the full map (e.g. a click) -> world units, or null outside the city. */
  toWorld(px, py) {
    const cv = this.canvas, r = this.fullRect(cv.clientWidth, cv.clientHeight), dpr = cv.width / (cv.clientWidth || 1);
    const cx = (px / dpr - r.x) / r.side, cy = (py / dpr - r.y) / r.side;
    return cx < 0 || cy < 0 || cx >= 1 || cy >= 1 ? null : { x: cx * N * CELL, y: cy * N * CELL };
  }
  draw(s) {
    const sz = this.fit(); if (!sz) return;
    const ctx = this.ctx; ctx.font = `16px ${s.font || 'KenneyPixel, monospace'}`; ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    if (s.full) this.drawFull(s, sz.w, sz.h); else this.drawCorner(s, sz.w, sz.h);
  }

  drawCorner(s, w, h) {
    const ctx = this.ctx, me = s.me || { x: N * CELL / 2, y: N * CELL / 2 }, t = s.t || 0, B = 3;      // B: frame width
    const iw = w - B * 2, ih = h - B * 2, scale = iw / VIEW, cx = B + iw / 2, cy = B + ih / 2;
    const P = (x, y) => [cx + (x - me.x) * scale, cy + (y - me.y) * scale];
    ctx.fillStyle = C.frame; ctx.fillRect(0, 0, w, h);
    ctx.save(); ctx.beginPath(); ctx.rect(B, B, iw, ih); ctx.clip();
    ctx.fillStyle = C.outside; ctx.fillRect(B, B, iw, ih);
    const k = R / CELL, vh = ih / scale;
    ctx.drawImage(this.base, (me.x - VIEW / 2) * k, (me.y - vh / 2) * k, VIEW * k, vh * k, B, B, iw, ih);
    for (const o of s.opps || []) { const [x, y] = P(o.x, o.y); if (x > 0 && y > 0 && x < w && y < h) oppIcon(ctx, x, y, o.kind, o.taken); }
    for (const f of s.flights || []) { const [x, y] = P(f.x, f.y); if (x > -8 && y > -8 && x < w + 8 && y < h + 8) planeIcon(ctx, x, y, f.heading, 0.9); }
    for (const p of s.players || []) { const [x, y] = P(p.x, p.y); if (x > -4 && y > -4 && x < w + 4 && y < h + 4) dot(ctx, x, y, 2.5, CREST_COLOR[Math.min(4, (p.flags || 0) & 7)]); }
    if (s.hotspot) this.demoCorner(s, P, w, h, B, t);
    if (me.vehicle) vehicleIcon(ctx, cx, cy, me.vehicle, 1.2, C.gold);
    else arrow(ctx, cx, cy, DIR[me.dir] ?? -Math.PI / 2, 7, C.gold);
    ctx.restore();
    ctx.strokeStyle = C.rim; ctx.lineWidth = 1; ctx.strokeRect(B - 0.5, B - 0.5, iw + 1, ih + 1);
    pill(ctx, 'N', w / 2, 1, C.text);
  }
  demoCorner(s, P, w, h, B, t) {
    const ctx = this.ctx, [x, y] = P(s.hotspot.x, s.hotspot.y), r = Math.max(6, (s.hotspot.r || 300) * (w - B * 2) / VIEW), pulse = 0.5 + 0.5 * Math.sin(t * 4);
    const label = `Demo Day${s.jumpIn != null ? ` ${Math.max(0, Math.ceil(s.jumpIn))} s` : ''}`;
    if (x > B && y > B && x < w - B && y < h - B) {
      ctx.strokeStyle = C.frame; ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(x, y, r + pulse * 2, 0, 6.2832); ctx.stroke();
      ctx.strokeStyle = C.gold; ctx.lineWidth = 2; ctx.stroke(); dot(ctx, x, y, 3, C.red);
      pill(ctx, label, Math.min(w - 40, Math.max(40, x)), Math.max(B + 2, Math.min(h - 22, y - r - 20)), C.gold);
      return;
    }
    const cx = w / 2, cy = h / 2, dx = x - cx, dy = y - cy, m = 12;      // off-map: an arrow on the edge, pointing at it
    const f = Math.min((cx - m) / Math.abs(dx || 1e-6), (cy - m) / Math.abs(dy || 1e-6)), ex = cx + dx * f, ey = cy + dy * f;
    arrow(ctx, ex, ey, Math.atan2(dy, dx), 7 + pulse * 1.5, C.gold);
    const right = ex > cx, ly = Math.max(B + 2, Math.min(h - 22, ey + (ey < cy ? 10 : -26)));
    pill(ctx, label, ex + (right ? -14 : 14), ly, C.gold, right ? 'right' : 'left');
  }

  drawFull(s, w, h) {
    const ctx = this.ctx, t = s.t || 0, r = this.fullRect(w, h), sc = r.side / (N * CELL), dpr = this.canvas.width / w;
    const P = (x, y) => [r.x + x * sc, r.y + y * sc], Pc = (x, y) => [r.x + x * r.side / N, r.y + y * r.side / N];
    ctx.fillStyle = '#1d2b3a'; ctx.fillRect(0, 0, w, h);
    const px = Math.round(r.side * dpr);                            // the map, downscaled once per size
    if (!this.fullCache || this.fullCache.width !== px) {
      const cv = document.createElement('canvas'); cv.width = cv.height = px; const g = cv.getContext('2d');
      g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'; g.drawImage(this.base, 0, 0, px, px); this.fullCache = cv;
    }
    ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fillRect(r.x + 5, r.y + 5, r.side, r.side);
    ctx.drawImage(this.fullCache, r.x, r.y, r.side, r.side);
    ctx.strokeStyle = C.frame; ctx.lineWidth = 4; ctx.strokeRect(r.x - 2, r.y - 2, r.side + 4, r.side + 4);
    ctx.strokeStyle = C.rim; ctx.lineWidth = 1; ctx.strokeRect(r.x - 4.5, r.y - 4.5, r.side + 9, r.side + 9);
    const big = r.side >= 640 ? 2 : 1;
    for (const d of this.districts) { const [x, y] = Pc(d.x, d.y); this.label(d.name.toUpperCase(), x, y, big, s.font); }
    if (big > 1) for (const d of this.greenways) { const [x, y] = Pc(d.x, d.y); this.label(d.name, x, y, 1, s.font, '#2f6b3a'); }
    ctx.font = `16px ${s.font || 'KenneyPixel, monospace'}`;
    for (const l of LANDMARKS) { const [x, y] = Pc(l.x, l.y); dot(ctx, x, y, 2.5, C.text); pill(ctx, l.text, x, y + 5, C.text); }
    for (const o of s.opps || []) { const [x, y] = P(o.x, o.y); oppIcon(ctx, x, y, o.kind, o.taken, 0.75); }
    for (const f of s.flights || []) { const [x, y] = P(f.x, f.y); planeIcon(ctx, x, y, f.heading, 1); }
    for (const p of s.players || []) { const [x, y] = P(p.x, p.y); dot(ctx, x, y, 2, CREST_COLOR[Math.min(4, (p.flags || 0) & 7)]); }
    if (s.hotspot) {
      const [x, y] = P(s.hotspot.x, s.hotspot.y), pulse = 0.5 + 0.5 * Math.sin(t * 4), rr = Math.max(8, (s.hotspot.r || 300) * sc);
      ctx.strokeStyle = C.frame; ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(x, y, rr + pulse * 3, 0, 6.2832); ctx.stroke();
      ctx.strokeStyle = C.gold; ctx.lineWidth = 2; ctx.stroke(); dot(ctx, x, y, 3, C.red);
      pill(ctx, `DEMO DAY${s.jumpIn != null ? ` - jumps in ${Math.max(0, Math.ceil(s.jumpIn))} s` : ''}`, x, Math.max(r.y + 2, y - rr - 22), C.gold);
    }
    if (s.hover) { const [x, y] = P(s.hover.x, s.hover.y); ctx.strokeStyle = C.text; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(x, y, 6, 0, 6.2832); ctx.stroke(); }
    this.pickRects = []; if (s.pick) this.pickRoute(s, P);
    if (s.me) { const [x, y] = P(s.me.x, s.me.y); if (s.me.vehicle) vehicleIcon(ctx, x, y, s.me.vehicle, 1.3, C.gold); else arrow(ctx, x, y, DIR[s.me.dir] ?? -Math.PI / 2, 9, C.gold); pill(ctx, 'YOU', x, y + 11, C.gold); }
    if (s.pick) this.pickCard(s, r, w);
    this.banner('CITY MAP', w / 2, Math.max(4, r.y - 36), s.font);
    this.compass(r.x + r.side - 26, r.y + 34);
    if (!s.pick) this.legend(r.x + 10, r.y + r.side - 10);          // the card sits there while picking
    ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillStyle = 'rgba(255,255,255,.75)'; ctx.fillText(s.pick ? 'Tap another spot to change it. M or Esc to close' : 'Tap a spot to pick a drop-off. M or Esc to close', w / 2, Math.min(h - 18, r.y + r.side + 10));
  }
  pickRoute(s, P) {                                                // the way there and a pin where the ride ends
    const ctx = this.ctx, k = s.pick, [px, py] = P(k.x, k.y), t = s.t || 0;
    const pts = k.mode === 'drive' ? (k.path && k.path.length ? [s.me, ...k.path, k] : [k]) : s.me ? [s.me, k] : [k];
    const line = (wd, c, dash) => { ctx.setLineDash(dash); ctx.lineDashOffset = -t * 12; ctx.lineWidth = wd; ctx.strokeStyle = c; ctx.lineJoin = 'round'; ctx.beginPath();
      pts.forEach((q, i) => { const [x, y] = P(q.x, q.y); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.stroke(); ctx.setLineDash([]); };
    if (pts.length > 1) { line(5, C.frame, []); line(3, C.gold, k.mode === 'fly' ? [6, 5] : [8, 4]); }
    if (k.at && Math.hypot(k.at.x - k.x, k.at.y - k.y) > 30) {           // the tapped spot, moved to the kerb
      const [ax, ay] = P(k.at.x, k.at.y); ctx.strokeStyle = C.text; ctx.lineWidth = 1; ctx.setLineDash([2, 2]); ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(px, py); ctx.stroke(); ctx.setLineDash([]);
      ctx.strokeStyle = C.frame; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(ax, ay, 4, 0, 6.2832); ctx.stroke(); ctx.strokeStyle = C.text; ctx.lineWidth = 1.5; ctx.stroke();
    }
    const bob = Math.round(Math.sin(t * 4) * 1.5), y0 = py - 18 + bob;     // map pin: a round head on a point
    ctx.fillStyle = 'rgba(0,0,0,.3)'; ctx.beginPath(); ctx.ellipse(px, py + 1, 4, 2, 0, 0, 6.2832); ctx.fill();
    ctx.fillStyle = C.frame; ctx.beginPath(); ctx.arc(px, y0, 7.5, Math.PI * 0.85, Math.PI * 0.15); ctx.lineTo(px, py + bob); ctx.closePath(); ctx.fill();
    ctx.fillStyle = C.red; ctx.beginPath(); ctx.arc(px, y0, 6, Math.PI * 0.85, Math.PI * 0.15); ctx.lineTo(px, py - 2 + bob); ctx.closePath(); ctx.fill();
    dot(ctx, px, y0, 2, C.text);
  }
  pickCard(s, r, w) {                                              // DROP-OFF card: where, CAR / FLY, GO, X
    const ctx = this.ctx, k = s.pick, cw = Math.min(r.side - 16, 330), ch = k.note && !k.car ? 62 : 48, x0 = Math.round(r.x + (r.side - cw) / 2), y0 = Math.round(r.y + r.side - ch - 10);
    ctx.fillStyle = C.frame; ctx.fillRect(x0 - 2, y0 - 2, cw + 4, ch + 4); ctx.fillStyle = 'rgba(38,43,68,.96)'; ctx.fillRect(x0, y0, cw, ch);
    ctx.fillStyle = C.gold; ctx.fillRect(x0, y0, cw, 2);
    ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.fillStyle = C.gold; ctx.fillText('DROP-OFF', x0 + 8, y0 + 12);
    const name = (k.name || '').toUpperCase(); ctx.fillStyle = C.text; let nm = name;
    while (nm.length > 3 && ctx.measureText(nm).width > cw - 92) nm = nm.slice(0, -2);
    ctx.fillText(nm === name ? nm : nm + '..', x0 + 74, y0 + 12);
    const btn = (id, text, bx, bw, on, fill, off) => {
      const by = y0 + 22, bh = 20; this.pickRects.push({ id, x: bx, y: by, w: bw, h: bh, off });
      ctx.globalAlpha = off ? 0.45 : 1; ctx.fillStyle = C.frame; ctx.fillRect(bx - 1, by - 1, bw + 2, bh + 2);
      ctx.fillStyle = on ? fill : '#3a4466'; ctx.fillRect(bx, by, bw, bh); ctx.fillStyle = on ? 'rgba(255,255,255,.35)' : 'rgba(255,255,255,.12)'; ctx.fillRect(bx, by, bw, 2);
      ctx.fillStyle = on ? C.frame : C.text; ctx.textAlign = 'center'; ctx.fillText(text, bx + bw / 2, by + bh / 2 + 1); ctx.globalAlpha = 1;
    };
    const gap = 6, bw = Math.floor((cw - 16 - gap * 3) / 4);
    btn('drive', 'CAR', x0 + 8, bw, k.mode === 'drive', C.gold, !k.car);
    btn('fly', 'FLY', x0 + 8 + (bw + gap), bw, k.mode === 'fly', C.gold, false);
    btn('go', 'GO', x0 + 8 + (bw + gap) * 2, bw, true, C.grass, k.mode === 'drive' && !k.car);
    btn('cancel', 'X', x0 + 8 + (bw + gap) * 3, bw, false, C.red, false);
    if (k.note && !k.car) { ctx.textAlign = 'left'; ctx.fillStyle = 'rgba(255,255,255,.75)'; ctx.fillText(k.note, x0 + 8, y0 + ch - 9); }
  }
  /** Area map for an app screen (the HypePad's Surge): part of the city at any zoom, with the trip on it.
   *  s: { me, view: { x, y, span } (span = world units across; omit to fit the trip), route: [{x, y}], mode: 'drive'|'fly',
   *       pin: {x, y}, tapped: {x, y} (the spot tapped when it moved to a kerb), car: { x, y, dir | heading, fly }, hotspot, t, font }
   *  mm.areaWorld(px, py) turns a canvas pixel (backing store) into world units for the last view drawn. */
  drawArea(s) {
    const sz = this.fit(); if (!sz) return; const { w, h } = sz, ctx = this.ctx, t = s.t || 0, W = N * CELL;
    let v = s.view;
    if (!v) {                                                           // fit me, the route, the pin and the car, with a margin
      const pts = [s.me, s.pin, s.tapped, s.car, ...(s.route || [])].filter(Boolean);
      const xs = pts.map(p => p.x), ys = pts.map(p => p.y), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      const span = Math.min(W, Math.max(900, (x1 - x0) * 1.35 + 240, (y1 - y0) * 1.35 * w / h + 240));
      v = { x: (x0 + x1) / 2, y: (y0 + y1) / 2, span };
    }
    const sc = w / v.span, vh = h / sc, cl = (c, half) => half * 2 >= W ? W / 2 : Math.max(half, Math.min(W - half, c));   // keep the view inside the city
    v = { ...v, x: cl(v.x, v.span / 2), y: cl(v.y, vh / 2) }; this.areaView = { ...v, w, h };
    const P = (x, y) => [w / 2 + (x - v.x) * sc, h / 2 + (y - v.y) * sc], k = R / CELL;
    ctx.font = `16px ${s.font || 'KenneyPixel, monospace'}`;
    ctx.fillStyle = C.outside; ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = sc * CELL / R * (this.canvas.width / w) < 1;           // crisp pixels when zoomed in
    ctx.drawImage(this.base, (v.x - v.span / 2) * k, (v.y - vh / 2) * k, v.span * k, vh * k, 0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    const inV = (x, y, m = 0) => x > -m && y > -m && x < w + m && y < h + m;
    if (v.span > 2600) for (const d of this.districts) { const [x, y] = [w / 2 + (d.x * CELL - v.x) * sc, h / 2 + (d.y * CELL - v.y) * sc]; if (inV(x, y)) this.label(d.name.toUpperCase(), x, y, 1, s.font); }
    ctx.font = `16px ${s.font || 'KenneyPixel, monospace'}`;
    for (const l of LANDMARKS) { const [x, y] = P(l.x * CELL, l.y * CELL); if (inV(x, y, 30)) { dot(ctx, x, y, 2.5, C.text); pill(ctx, l.text, x, y + 5, C.text); } }
    if (s.hotspot) { const [x, y] = P(s.hotspot.x, s.hotspot.y), rr = Math.max(8, 200 * sc), pulse = 0.5 + 0.5 * Math.sin(t * 4);
      if (inV(x, y, rr)) { ctx.strokeStyle = C.frame; ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(x, y, rr + pulse * 2, 0, 6.2832); ctx.stroke(); ctx.strokeStyle = C.gold; ctx.lineWidth = 2; ctx.stroke(); } }
    const route = s.route && s.route.length ? s.route : null;
    if (route && route.length > 1) {
      const line = (wd, c, dash) => { ctx.setLineDash(dash); ctx.lineDashOffset = -t * 12; ctx.lineWidth = wd; ctx.strokeStyle = c; ctx.lineJoin = 'round'; ctx.beginPath();
        route.forEach((q, i) => { const [x, y] = P(q.x, q.y); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.stroke(); ctx.setLineDash([]); };
      line(6, C.frame, []); line(4, C.gold, s.mode === 'fly' ? [6, 5] : [10, 4]);
    }
    if (s.tapped && s.pin && Math.hypot(s.tapped.x - s.pin.x, s.tapped.y - s.pin.y) > 30) {
      const [ax, ay] = P(s.tapped.x, s.tapped.y), [px, py] = P(s.pin.x, s.pin.y);
      ctx.strokeStyle = C.text; ctx.lineWidth = 1; ctx.setLineDash([2, 2]); ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(px, py); ctx.stroke(); ctx.setLineDash([]);
      ctx.strokeStyle = C.frame; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(ax, ay, 4, 0, 6.2832); ctx.stroke(); ctx.strokeStyle = C.text; ctx.lineWidth = 1.5; ctx.stroke();
    }
    if (s.pin) { const [px, py] = P(s.pin.x, s.pin.y), bob = Math.round(Math.sin(t * 4) * 1.5), y0 = py - 18 + bob;
      ctx.fillStyle = 'rgba(0,0,0,.3)'; ctx.beginPath(); ctx.ellipse(px, py + 1, 4, 2, 0, 0, 6.2832); ctx.fill();
      ctx.fillStyle = C.frame; ctx.beginPath(); ctx.arc(px, y0, 7.5, Math.PI * 0.85, Math.PI * 0.15); ctx.lineTo(px, py + bob); ctx.closePath(); ctx.fill();
      ctx.fillStyle = C.red; ctx.beginPath(); ctx.arc(px, y0, 6, Math.PI * 0.85, Math.PI * 0.15); ctx.lineTo(px, py - 2 + bob); ctx.closePath(); ctx.fill(); dot(ctx, px, y0, 2, C.text); }
    if (s.me) { const [x, y] = P(s.me.x, s.me.y); if (s.me.vehicle) vehicleIcon(ctx, x, y, s.me.vehicle, 1.2, C.gold); else arrow(ctx, x, y, DIR[s.me.dir] ?? -Math.PI / 2, 8, C.gold); if (!s.car) pill(ctx, 'YOU', x, y + 10, C.gold); }
    if (s.car) {
      const [x, y] = P(s.car.x, s.car.y);
      vehicleIcon(ctx, x, y, s.car, s.car.fly ? 1.4 : 1, s.car.fly ? C.gold : C.red);
    }
    ctx.strokeStyle = C.frame; ctx.lineWidth = 2; ctx.strokeRect(1, 1, w - 2, h - 2);
  }
  areaWorld(px, py) {
    const v = this.areaView; if (!v) return null; const dpr = this.canvas.width / (this.canvas.clientWidth || 1), sc = v.w / v.span;
    const x = v.x + (px / dpr - v.w / 2) / sc, y = v.y + (py / dpr - v.h / 2) / sc, W = N * CELL;
    return x < 0 || y < 0 || x >= W || y >= W ? null : { x, y };
  }
  label(text, x, y, k, font, fill = '#3d5782') {                    // district name: big letters with a light outline
    const ctx = this.ctx; ctx.font = `${16 * k}px ${font || 'KenneyPixel, monospace'}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round'; ctx.lineWidth = 3 * k; ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.strokeText(text, x, y);
    ctx.fillStyle = fill; ctx.fillText(text, x, y);
  }
  banner(text, x, y, font) {                                         // ribbon title in the HUD's colours
    const ctx = this.ctx; ctx.font = `32px ${font || 'KenneyPixel, monospace'}`;
    const w = Math.ceil(ctx.measureText(text).width) + 36, h = 30, x0 = Math.round(x - w / 2), y0 = Math.round(y);
    ctx.fillStyle = C.frame; ctx.fillRect(x0 - 12, y0 + 6, w + 24, h - 4);
    ctx.fillStyle = '#c34b35'; ctx.fillRect(x0 - 10, y0 + 8, w + 20, h - 8);
    ctx.fillStyle = C.frame; ctx.fillRect(x0 - 2, y0 - 2, w + 4, h + 4);
    ctx.fillStyle = '#e38628'; ctx.fillRect(x0, y0, w, h); ctx.fillStyle = C.gold; ctx.fillRect(x0, y0, w, 3);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = C.frame; ctx.fillText(text, x + 2, y0 + h / 2 + 3); ctx.fillStyle = '#ffffff'; ctx.fillText(text, x, y0 + h / 2 + 1);
    ctx.font = `16px ${font || 'KenneyPixel, monospace'}`;
  }
  compass(x, y) {
    const ctx = this.ctx, k = 14;
    dot(ctx, x, y, k, 'rgba(38,43,68,.94)'); ctx.strokeStyle = C.rim; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(x, y, k - 3, 0, 6.2832); ctx.stroke();
    const tri = (a, c) => { ctx.save(); ctx.translate(x, y); ctx.rotate(a); ctx.fillStyle = c; ctx.beginPath(); ctx.moveTo(0, -k + 4); ctx.lineTo(4, 0); ctx.lineTo(-4, 0); ctx.fill(); ctx.restore(); };
    tri(0, C.red); tri(Math.PI, '#c0cbdc');
    ctx.textAlign = 'center'; ctx.textBaseline = 'bottom'; ctx.fillStyle = C.text; ctx.fillText('N', x, y - k - 1);
  }
  legend(x, yBottom) {
    const ctx = this.ctx, rows = [['you', 'You'], ['player', 'Founders'], ['demo', 'Demo Day'], ['venue', 'Venue'], ['bay', 'Drop-off'], ['vc', 'VC table'], ['raid', 'Rival office'], ['plane', 'Flight']];
    const w = 116, h = rows.length * 16 + 8, y = yBottom - h;
    ctx.fillStyle = C.frame; ctx.fillRect(x - 1, y - 1, w + 2, h + 2); ctx.fillStyle = 'rgba(38,43,68,.94)'; ctx.fillRect(x, y, w, h);
    rows.forEach(([k, text], i) => {
      const yy = y + 12 + i * 16, ix = x + 12;
      if (k === 'you') arrow(ctx, ix, yy, -Math.PI / 2, 6, C.gold);
      else if (k === 'player') dot(ctx, ix, yy, 3, CREST_COLOR[3]);
      else if (k === 'demo') { ctx.strokeStyle = C.gold; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(ix, yy, 5, 0, 6.2832); ctx.stroke(); }
      else if (k === 'plane') planeIcon(ctx, ix, yy, 7, 0.8);
      else if (k === 'venue') dot(ctx, ix, yy, 2.5, C.text);
      else if (k === 'bay') { ctx.fillStyle = C.frame; ctx.fillRect(ix - 5, yy - 5, 10, 10); ctx.fillStyle = C.road; ctx.fillRect(ix - 4, yy - 4, 8, 8); ctx.fillStyle = C.median; ctx.fillRect(ix - 2, yy - 1, 4, 5); }
      else oppIcon(ctx, ix, yy, k, false, 0.8);
      ctx.fillStyle = C.text; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(text, x + 24, yy + 1);
    });
  }
}
