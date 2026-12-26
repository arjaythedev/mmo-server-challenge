// World rendering: layered ocean depth shading around the nearest Reef
// Atoll (turquoise shallows <=450u, deep-teal mid-sea 450..1150u, abyssal
// indigo beyond, with zone-ring buoys), the 16 coral-sand Reef Atolls with
// wooden floating Fish Market platforms, structures, the Big Frenzy from
// core S_HOTSPOT, splash effects and the cast aim reticle.
import * as T from '../terrain.js';
import { st, me, cam, ctx, canvas, sx, sy, screenToWorld, pill, oval, roundRect, hash, TAU, FONT, fx, TOUCH } from './state.js';
import { modalOpen, marketInfo } from './shop.js';
import { aimAt } from './input.js';

export function frenzyList() {
  return st.hotspot ? [{ zone: 0, x: st.hotspot.x, y: st.hotspot.y, r: st.hotspot.r || 200, big: true }] : [];
}
function atollNearView(a, pad) {
  return Math.abs(a.cx - st.cam.x) < st.CW / 2 / st.zoom + pad && Math.abs(a.cy - st.cam.y) < st.CH / 2 / st.zoom + pad;
}
// Ocean: abyssal indigo base, then a deep-teal halo (Mid-Sea, r=1150) and a
// turquoise halo (Reef Shallows, r=450) around every visible atoll, finished
// with world-anchored animated wave shimmer (brighter in the shallows).
export function drawWater(t) {
  const base = ctx.createLinearGradient(0, 0, st.CW, st.CH);
  base.addColorStop(0, '#16266B'); base.addColorStop(0.55, '#132257'); base.addColorStop(1, '#0D1B4A');
  ctx.fillStyle = base; ctx.fillRect(0, 0, st.CW, st.CH);
  for (const rad of [T.ZONE1_MAX, T.ZONE0_MAX]) {
    for (const a of T.ATOLLS) {
      if (!atollNearView(a, rad + 60)) continue;
      const px = sx(a.cx), py = sy(a.cy), R = rad * st.zoom;
      const g = ctx.createRadialGradient(px, py, 0, px, py, R);
      if (rad === T.ZONE1_MAX) {
        g.addColorStop(0, 'rgba(24,110,140,.95)'); g.addColorStop(0.75, 'rgba(18,88,122,.85)'); g.addColorStop(1, 'rgba(15,64,105,.55)');
      } else {
        g.addColorStop(0, 'rgba(64,196,196,.98)'); g.addColorStop(0.7, 'rgba(46,168,188,.92)'); g.addColorStop(1, 'rgba(38,150,176,.75)');
      }
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(px, py, R, 0, TAU); ctx.fill();
    }
  }
  // wave shimmer, anchored to the world so it doesn't swim with the camera
  const cell = 34 * Math.max(1, 2.6 / st.zoom);
  const cx0 = Math.floor((st.cam.x - st.CW / 2 / st.zoom) / cell), cx1 = Math.ceil((st.cam.x + st.CW / 2 / st.zoom) / cell);
  const cy0 = Math.floor((st.cam.y - st.CH / 2 / st.zoom) / cell), cy1 = Math.ceil((st.cam.y + st.CH / 2 / st.zoom) / cell);
  ctx.lineCap = 'round'; ctx.lineWidth = Math.max(1, st.zoom * 0.45);
  for (let iy = cy0; iy <= cy1; iy++) for (let ix = cx0; ix <= cx1; ix++) {
    const h = hash(ix, iy);
    const wx = (ix + hash(ix, iy, 1)) * cell, wy = (iy + hash(ix, iy, 2)) * cell;
    const a = Math.sin(t / 1300 + h * 40);
    if (a <= 0.15) continue;
    const z = T.zoneAt(wx, wy);
    const alpha = (a - 0.15) * (z === 0 ? 0.5 : z === 1 ? 0.3 : 0.18);
    ctx.strokeStyle = `rgba(255,255,255,${alpha})`;
    const px = sx(wx), py = sy(wy), w = (3 + h * 4) * st.zoom;
    ctx.beginPath(); ctx.moveTo(px - w, py); ctx.quadraticCurveTo(px - w / 2, py - 1.1 * st.zoom, px, py); ctx.quadraticCurveTo(px + w / 2, py + 1.1 * st.zoom, px + w, py); ctx.stroke();
    if (z === 0 && h > 0.82 && a > 0.8) { ctx.fillStyle = `rgba(255,255,255,${(a - 0.8) * 3})`; ctx.fillRect(px + w * 0.4, py - 2, 2, 2); }
  }
  ctx.lineCap = 'butt';
}
// Subtle dashed zone rings with bobbing buoys at the 450u / 1150u lines.
export function drawZoneRings(t) {
  for (const a of T.ATOLLS) {
    if (!atollNearView(a, T.ZONE1_MAX + 80)) continue;
    for (const [rad, col] of [[T.ZONE0_MAX, 'rgba(255,255,255,.28)'], [T.ZONE1_MAX, 'rgba(255,194,77,.20)']]) {
      const px = sx(a.cx), py = sy(a.cy), R = rad * st.zoom;
      ctx.strokeStyle = col; ctx.lineWidth = 1.2; ctx.setLineDash([7, 7]); ctx.lineDashOffset = -t / 160;
      ctx.beginPath(); ctx.arc(px, py, R, 0, TAU); ctx.stroke(); ctx.setLineDash([]);
      for (let k = 0; k < 12; k++) {
        const ang = k / 12 * TAU + t / 9000;
        const bx = px + Math.cos(ang) * R, by = py + Math.sin(ang) * R;
        if (bx < -12 || bx > st.CW + 12 || by < -12 || by > st.CH + 12) continue;
        const bob = Math.sin(t / 600 + k * 1.7 + rad) * 0.4 * st.zoom, r = 1.7 * st.zoom;
        ctx.fillStyle = rad === T.ZONE0_MAX ? '#FF6A45' : '#FFC24D';
        ctx.beginPath(); ctx.arc(bx, by + bob, r, 0, TAU); ctx.fill();
        ctx.fillStyle = '#fff'; ctx.fillRect(bx - r, by + bob - r * 0.25, r * 2, r * 0.5);
      }
    }
  }
}
// A Reef Atoll: coral-sand square (the layer-1 cells), coral speckles, and a
// wooden floating Fish Market platform with a roof, glowing lanterns and
// mooring buoys. The active Big Frenzy atoll gets pulsing gold rings.
export function drawAtolls(t) {
  const ti = me.id ? marketInfo() : null;
  const half = T.SQUARE_CELLS * T.CELL / 2;
  for (const a of T.ATOLLS) {
    if (!atollNearView(a, 320)) continue;
    const px = sx(a.cx), py = sy(a.cy), z = st.zoom, H = half * z;
    const hot = st.hotspot && Math.hypot(st.hotspot.x - a.cx, st.hotspot.y - a.cy) < 320;
    // sand apron + shallows glow
    const g = ctx.createRadialGradient(px, py, 0, px, py, H * 1.7);
    g.addColorStop(0, 'rgba(240,220,160,.5)'); g.addColorStop(0.6, 'rgba(180,220,180,.18)'); g.addColorStop(1, 'rgba(180,220,180,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(px, py, H * 1.7, 0, TAU); ctx.fill();
    ctx.fillStyle = 'rgba(0,20,40,.25)'; roundRect(ctx, px - H + 2 * z, py - H + 3 * z, H * 2, H * 2, 6 * z); ctx.fill();
    ctx.fillStyle = '#EED9A6'; roundRect(ctx, px - H, py - H, H * 2, H * 2, 6 * z); ctx.fill();
    ctx.fillStyle = '#F3E2B6'; roundRect(ctx, px - H * 0.78, py - H * 0.78, H * 1.56, H * 1.56, 5 * z); ctx.fill();
    // coral speckles, world-anchored
    for (let k = 0; k < 14; k++) {
      const h1 = hash(a.index, k, 31), h2 = hash(a.index, k, 32);
      const cxp = sx(a.cx - half + h1 * half * 2), cyp = sy(a.cy - half + h2 * half * 2), r = (1.6 + h1 * 2.6) * z;
      ctx.fillStyle = k % 3 ? 'rgba(64,132,120,.7)' : 'rgba(236,120,120,.55)';
      ctx.beginPath(); oval(ctx, cxp, cyp, r, r * 0.7); ctx.fill();
    }
    // wooden market platform
    const Wd = 88 * z, Ht = 58 * z;
    ctx.fillStyle = 'rgba(0,20,40,.3)'; roundRect(ctx, px - Wd / 2 + 2 * z, py - Ht / 2 + 3 * z, Wd, Ht, 2 * z); ctx.fill();
    ctx.fillStyle = '#B58A5A'; roundRect(ctx, px - Wd / 2, py - Ht / 2, Wd, Ht, 2 * z); ctx.fill();
    ctx.strokeStyle = 'rgba(80,50,20,.35)'; ctx.lineWidth = 1;
    for (let x = -Wd / 2 + 6 * z; x < Wd / 2; x += 7 * z) { ctx.beginPath(); ctx.moveTo(px + x, py - Ht / 2); ctx.lineTo(px + x, py + Ht / 2); ctx.stroke(); }
    // market roof + striped awning
    ctx.fillStyle = '#D0573F'; roundRect(ctx, px - Wd * 0.34, py - Ht * 0.42, Wd * 0.68, Ht * 0.52, 1.5 * z); ctx.fill();
    ctx.fillStyle = '#B0432F'; ctx.fillRect(px - Wd * 0.34, py - Ht * 0.02, Wd * 0.68, Ht * 0.1);
    for (let k = 0; k < 6; k++) { ctx.fillStyle = k % 2 ? '#FFFFFF' : '#2BA88A'; ctx.fillRect(px + Wd * 0.34, py - Ht * 0.4 + k * Ht * 0.13, 3.5 * z, Ht * 0.13); }
    // lanterns on the corners (warm glow, gentle pulse)
    for (const [lx, ly] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const x = px + lx * Wd / 2, y = py + ly * Ht / 2, pulse = 0.75 + 0.25 * Math.sin(t / 420 + lx * 2 + ly);
      ctx.fillStyle = '#3A2A18'; ctx.fillRect(x - 0.5 * z, y - 3 * z, z, 4 * z);
      const lg = ctx.createRadialGradient(x, y - 3.4 * z, 0, x, y - 3.4 * z, 5 * z);
      lg.addColorStop(0, `rgba(255,205,110,${0.85 * pulse})`); lg.addColorStop(1, 'rgba(255,170,60,0)');
      ctx.fillStyle = lg; ctx.beginPath(); ctx.arc(x, y - 3.4 * z, 5 * z, 0, TAU); ctx.fill();
      ctx.fillStyle = '#FFD86B'; ctx.beginPath(); ctx.arc(x, y - 3.4 * z, 0.9 * z, 0, TAU); ctx.fill();
    }
    // mooring buoys around the square
    for (let k = 0; k < 8; k++) {
      const ang = k / 8 * TAU + a.index, bx = px + Math.cos(ang) * H * 1.18, by = py + Math.sin(ang) * H * 1.18;
      ctx.fillStyle = '#E8392F'; ctx.beginPath(); ctx.arc(bx, by + Math.sin(t / 600 + k) * 0.4 * z, 1.3 * z, 0, TAU); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.fillRect(bx - 1.3 * z, by - 0.3 * z, 2.6 * z, 0.6 * z);
    }
    if (hot) {
      for (let k = 0; k < 3; k++) {
        const p = ((t / 1400 + k / 3) % 1);
        ctx.strokeStyle = `rgba(255,210,63,${0.75 * (1 - p)})`; ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.arc(px, py, (H * 0.7 + p * H * 1.5), 0, TAU); ctx.stroke();
      }
    }
    const here = ti && ti.i === a.index && ti.here;
    ctx.strokeStyle = here ? 'rgba(255,214,107,.9)' : 'rgba(255,255,255,.4)';
    ctx.lineWidth = here ? 2 : 1.2; ctx.setLineDash([5, 6]); ctx.lineDashOffset = -t / 120;
    ctx.beginPath(); ctx.arc(px, py, T.TOWN_RADIUS * z, 0, TAU); ctx.stroke(); ctx.setLineDash([]);
    if (z >= 1.4 || here) pill(`${a.name}`, px, py - H - 12 * z, here ? '#FFB547' : 'rgba(7,22,34,.82)', here ? '#2A1700' : '#fff', here ? 800 : 700, 12);
  }
}
// Anchor hint chevrons when inside an atoll square.
export function drawAnchorHint(t) {
  if (!me.id || st.fishing || st.fight || !T.canAnchor(me.x, me.y)) return;
  const px = sx(me.x), py = sy(me.y), anchored = me.layer === T.LAYER_ANCHOR;
  const b = Math.sin(t / 260) * 2;
  ctx.fillStyle = 'rgba(255,181,71,.9)';
  for (let k = 0; k < 3; k++) {
    const a = 0.35 + 0.65 * Math.max(0, Math.sin(t / 220 - k * 0.9));
    ctx.globalAlpha = a;
    const cx = px + (anchored ? 18 - k * 5 : 6 + k * 5) * st.zoom + b * (anchored ? -1 : 1);
    const s = anchored ? -1 : 1;
    ctx.beginPath(); ctx.moveTo(cx, py - 2.2 * st.zoom); ctx.lineTo(cx + s * 2.4 * st.zoom, py); ctx.lineTo(cx, py + 2.2 * st.zoom); ctx.lineTo(cx - s * 0.8 * st.zoom, py); ctx.closePath(); ctx.fill();
  }
  ctx.globalAlpha = 1;
  pill(anchored ? `${TOUCH ? 'Tap' : 'E'} · set sail` : `${TOUCH ? 'Tap' : 'E'} · anchor & sell`, px + 12 * st.zoom, py - 8 * st.zoom, '#FFB547', '#0A1C2B', 800, 12);
}


// ------------------------------------------------------------ structures
// Rigs, wrecks and reefs from game_data. Fish hang around them.
export function inView(x, y, pad) {
  return Math.abs(x - cam.x) < st.CW / 2 / st.zoom + pad && Math.abs(y - cam.y) < st.CH / 2 / st.zoom + pad;
}
function fishShadows(s, i, t, n, spread) {
  for (let k = 0; k < n; k++) {
    const h = hash(i, k, 7), dirn = hash(i, k, 8) > 0.5 ? 1 : -1;
    const a = dirn * t / (5200 + h * 4000) + h * TAU;
    const rr = s.r * (0.35 + spread * hash(i, k, 9));
    const x = s.x + Math.cos(a) * rr, y = s.y + Math.sin(a) * rr * 0.9;
    const L = (2.2 + h * 1.8) * st.zoom, ang = a + dirn * Math.PI / 2;
    ctx.save(); ctx.translate(sx(x), sy(y)); ctx.rotate(ang);
    ctx.fillStyle = 'rgba(4,24,40,.28)';
    ctx.beginPath(); oval(ctx, 0, 0, L, L * 0.34); ctx.fill();
    ctx.beginPath(); ctx.moveTo(-L * 0.8, 0); ctx.lineTo(-L * 1.35, -L * 0.32); ctx.lineTo(-L * 1.35, L * 0.32); ctx.closePath(); ctx.fill();
    ctx.restore();
  }
}
function drawReef(s, i, t) {
  const px = sx(s.x), py = sy(s.y), R = s.r * st.zoom;
  const g = ctx.createRadialGradient(px, py, 0, px, py, R * 1.1);
  g.addColorStop(0, 'rgba(120,214,206,.38)'); g.addColorStop(0.6, 'rgba(90,190,196,.18)'); g.addColorStop(1, 'rgba(90,190,196,0)');
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(px, py, R * 1.1, 0, TAU); ctx.fill();
  const n = 9 + Math.floor(hash(i, 0, 3) * 6);
  for (let k = 0; k < n; k++) {
    const a = hash(i, k, 4) * TAU, d = Math.sqrt(hash(i, k, 5)) * s.r * 0.62;
    const x = sx(s.x + Math.cos(a) * d), y = sy(s.y + Math.sin(a) * d), r = (2.2 + hash(i, k, 6) * 3.8) * st.zoom;
    ctx.fillStyle = 'rgba(18,70,84,.55)'; ctx.beginPath(); oval(ctx, x + r * 0.15, y + r * 0.2, r, r * 0.8); ctx.fill();
    ctx.fillStyle = k % 3 ? 'rgba(64,132,120,.75)' : 'rgba(150,110,92,.6)'; ctx.beginPath(); oval(ctx, x, y, r * 0.85, r * 0.66); ctx.fill();
    if (k % 4 === 0) { ctx.fillStyle = 'rgba(236,120,120,.55)'; ctx.beginPath(); ctx.arc(x - r * 0.2, y - r * 0.15, r * 0.25, 0, TAU); ctx.fill(); }
  }
  fishShadows(s, i, t, 5, 0.6);
}
function drawWreck(s, i, t) {
  const px = sx(s.x), py = sy(s.y), R = s.r * st.zoom;
  const g = ctx.createRadialGradient(px, py, 0, px, py, R);
  g.addColorStop(0, 'rgba(10,40,64,.32)'); g.addColorStop(1, 'rgba(10,40,64,0)');
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(px, py, R, 0, TAU); ctx.fill();
  const ang = hash(i, 0, 11) * Math.PI, Lh = s.r * 0.62 * st.zoom, W = Lh * 0.3;
  ctx.save(); ctx.translate(px, py); ctx.rotate(ang);
  ctx.fillStyle = 'rgba(8,30,46,.55)';
  ctx.beginPath(); ctx.moveTo(-Lh, -W * 0.8); ctx.lineTo(Lh * 0.55, -W); ctx.quadraticCurveTo(Lh * 1.05, 0, Lh * 0.55, W); ctx.lineTo(-Lh, W * 0.8); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(120,170,170,.28)'; ctx.lineWidth = Math.max(1, st.zoom * 0.5);
  for (let k = -3; k <= 2; k++) { const x = k * Lh * 0.26; ctx.beginPath(); ctx.moveTo(x, -W * 0.8); ctx.lineTo(x, W * 0.8); ctx.stroke(); }
  ctx.beginPath(); ctx.moveTo(-Lh, 0); ctx.lineTo(Lh * 0.8, 0); ctx.stroke();
  // broken mast breaking the surface
  const mx = Lh * 0.1, my = -W * 0.1;
  ctx.strokeStyle = 'rgba(255,255,255,' + (0.25 + 0.15 * Math.sin(t / 500 + i)) + ')'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.arc(mx, my, (1.6 + 0.4 * Math.sin(t / 420 + i)) * st.zoom, 0, TAU); ctx.stroke();
  ctx.fillStyle = '#3B2E26'; ctx.beginPath(); ctx.arc(mx, my, 0.7 * st.zoom, 0, TAU); ctx.fill();
  ctx.restore();
  fishShadows(s, i, t, 6, 0.5);
}
function drawRig(s, i, t) {
  const px = sx(s.x), py = sy(s.y), z = st.zoom;
  const S = 18 * z, leg = 24 * z;
  fishShadows(s, i, t, 8, 0.75);
  // legs + foam where they meet the water
  for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const lx = px + dx * leg, ly = py + dy * leg;
    ctx.strokeStyle = `rgba(255,255,255,${0.35 + 0.2 * Math.sin(t / 380 + dx * 2 + dy)})`; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.arc(lx, ly, (2.6 + 0.5 * Math.sin(t / 300 + dx + dy * 3)) * z, 0, TAU); ctx.stroke();
    ctx.fillStyle = '#4A5560'; ctx.beginPath(); ctx.arc(lx, ly, 1.7 * z, 0, TAU); ctx.fill();
    ctx.strokeStyle = '#5E6A75'; ctx.lineWidth = 0.9 * z; ctx.beginPath(); ctx.moveTo(lx, ly); ctx.lineTo(px + dx * S * 0.8, py + dy * S * 0.8); ctx.stroke();
  }
  // shadow, deck
  ctx.fillStyle = 'rgba(0,16,32,.35)'; roundRect(ctx, px - S + 5 * z, py - S + 6 * z, S * 2, S * 2, 2 * z); ctx.fill();
  ctx.fillStyle = '#8C969E'; roundRect(ctx, px - S, py - S, S * 2, S * 2, 1.5 * z); ctx.fill();
  ctx.fillStyle = '#A9B2B8'; roundRect(ctx, px - S + z, py - S + z, S * 2 - 2 * z, S * 2 - 2 * z, 1.2 * z); ctx.fill();
  ctx.strokeStyle = 'rgba(60,70,80,.35)'; ctx.lineWidth = 1;
  for (let k = 1; k < 4; k++) { const x = px - S + k * S / 2; ctx.beginPath(); ctx.moveTo(x, py - S + z); ctx.lineTo(x, py + S - z); ctx.stroke(); }
  // helipad
  const hx = px + S * 0.42, hy = py + S * 0.42, hr = S * 0.48;
  ctx.fillStyle = '#2F3A44'; ctx.beginPath(); ctx.arc(hx, hy, hr, 0, TAU); ctx.fill();
  ctx.strokeStyle = '#FFC24D'; ctx.lineWidth = Math.max(1, 0.5 * z); ctx.beginPath(); ctx.arc(hx, hy, hr * 0.8, 0, TAU); ctx.stroke();
  ctx.fillStyle = '#fff'; ctx.font = `800 ${Math.round(hr * 0.9)}px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('H', hx, hy + 0.5); ctx.textBaseline = 'alphabetic';
  // modules, crane, derrick
  ctx.fillStyle = '#E8DFC8'; roundRect(ctx, px - S * 0.85, py + S * 0.05, S * 0.75, S * 0.75, z); ctx.fill();
  ctx.fillStyle = '#D0573F'; roundRect(ctx, px - S * 0.85, py + S * 0.05, S * 0.75, S * 0.2, z * 0.6); ctx.fill();
  ctx.fillStyle = '#4C7FA8'; roundRect(ctx, px + S * 0.05, py - S * 0.85, S * 0.75, S * 0.6, z); ctx.fill();
  ctx.strokeStyle = '#E0A43A'; ctx.lineWidth = 1.1 * z; ctx.lineCap = 'round';
  const ca = hash(i, 1, 12) * TAU + Math.sin(t / 7000 + i) * 0.4;
  ctx.beginPath(); ctx.moveTo(px - S * 0.6, py - S * 0.6); ctx.lineTo(px - S * 0.6 + Math.cos(ca) * S * 1.3, py - S * 0.6 + Math.sin(ca) * S * 1.3); ctx.stroke();
  ctx.strokeStyle = '#59636C'; ctx.lineWidth = 0.8 * z;
  const dx0 = px - S * 0.55, dy0 = py - S * 0.55, dr = S * 0.32;
  ctx.strokeRect(dx0 - dr, dy0 - dr, dr * 2, dr * 2);
  ctx.beginPath(); ctx.moveTo(dx0 - dr, dy0 - dr); ctx.lineTo(dx0 + dr, dy0 + dr); ctx.moveTo(dx0 + dr, dy0 - dr); ctx.lineTo(dx0 - dr, dy0 + dr); ctx.stroke();
  // flare boom + flame
  const fx0 = px + S, fy0 = py - S * 0.2, fx1 = fx0 + 9 * z, fy1 = fy0 - 6 * z;
  ctx.strokeStyle = '#6B747C'; ctx.lineWidth = 0.9 * z; ctx.beginPath(); ctx.moveTo(fx0, fy0); ctx.lineTo(fx1, fy1); ctx.stroke();
  const fl = 1 + 0.25 * Math.sin(t / 90 + i) + 0.15 * Math.sin(t / 37 + i * 3);
  const fg = ctx.createRadialGradient(fx1, fy1, 0, fx1, fy1, 5 * z * fl);
  fg.addColorStop(0, 'rgba(255,240,180,.95)'); fg.addColorStop(0.35, 'rgba(255,160,60,.8)'); fg.addColorStop(1, 'rgba(255,90,40,0)');
  ctx.fillStyle = fg; ctx.beginPath(); ctx.arc(fx1, fy1, 5 * z * fl, 0, TAU); ctx.fill();
  ctx.lineCap = 'butt';
}
export function drawStructures(t, y0, y1) {
  if (!st.G.structures) return;
  st.G.structures.forEach((s, i) => {
    if (s.y < y0 - 80 || s.y > y1 + 80 || !inView(s.x, s.y, 80)) return;
    if (s.kind === 'reef') drawReef(s, i, t);
    else if (s.kind === 'wreck') drawWreck(s, i, t);
  });
}
export function drawRigs(t, y0, y1) {
  if (!st.G.structures) return;
  st.G.structures.forEach((s, i) => {
    if (s.kind !== 'rig' || s.y < y0 - 80 || s.y > y1 + 80 || !inView(s.x, s.y, 80)) return;
    drawRig(s, i, t);
  });
}
// ------------------------------------------------------------ frenzy: birds over the Big Frenzy
function gull(x, y, s, flap, ang) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(ang);
  const w = 7 * s * (0.8 + 0.2 * flap);
  ctx.beginPath(); ctx.moveTo(-1.5 * s, -w); ctx.quadraticCurveTo(1.8 * s, -w * 0.4, 0, 0); ctx.quadraticCurveTo(1.8 * s, w * 0.4, -1.5 * s, w);
  ctx.stroke();
  if (ctx.strokeStyle === '#f7f9fa') { ctx.fillStyle = '#F7F9FA'; ctx.beginPath(); oval(ctx, 0.2 * s, 0, 2.2 * s, 0.9 * s); ctx.fill(); ctx.fillStyle = '#26323C'; ctx.beginPath(); ctx.arc(2.2 * s, 0, 0.5 * s, 0, TAU); ctx.fill(); }
  ctx.restore();
}
export function drawFrenzies(t, top) {
  for (const f of frenzyList()) {
    const x = sx(f.x), y = sy(f.y), r = f.r * st.zoom;
    if (x < -r - 60 || y < -r - 60 || x > st.CW + r + 60 || y > st.CH + r + 60) continue;
    const big = true;
    if (!top) {
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, big ? 'rgba(255,230,150,.16)' : 'rgba(255,255,255,.12)');
      g.addColorStop(0.75, big ? 'rgba(255,230,150,.07)' : 'rgba(255,255,255,.05)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
      ctx.strokeStyle = big ? 'rgba(255,210,63,.6)' : 'rgba(255,255,255,.45)'; ctx.lineWidth = 2;
      ctx.setLineDash([10, 10]); ctx.lineDashOffset = -t / 50; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.stroke(); ctx.setLineDash([]);
      // bait busting the surface
      ctx.fillStyle = 'rgba(255,255,255,.85)'; ctx.strokeStyle = 'rgba(255,255,255,.6)'; ctx.lineWidth = 1;
      for (let k = 0; k < 46; k++) {
        const a = hash(k, 1, f.zone) * TAU + t / 4000, rr = Math.sqrt(hash(k, 2, f.zone)) * r * 0.85;
        const px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr;
        const hop = Math.sin(t / 180 + k * 1.9);
        if (hop > 0.3) { ctx.beginPath(); ctx.arc(px, py, (0.4 + hop * 0.6) * st.zoom, 0, TAU); ctx.fill(); }
        else if (hop < -0.6) { ctx.beginPath(); ctx.arc(px, py, (1 - hop) * 1.2 * st.zoom, 0, TAU); ctx.stroke(); }
      }
      continue;
    }
    // birds working the school (with shadows on the water)
    const n = big ? 12 : 8;
    for (let k = 0; k < n; k++) {
      const sp = 0.00035 + hash(k, 3, f.zone) * 0.0003;
      const a = t * sp * (k % 2 ? 1 : -1) + k * 1.3;
      const rr = r * (0.25 + 0.6 * hash(k, 4, f.zone));
      const gx = x + Math.cos(a) * rr, gy = y + Math.sin(a) * rr;
      const ang = a + (k % 2 ? Math.PI / 2 : -Math.PI / 2);
      const s = Math.max(0.9, st.zoom * 0.55) * (k % 3 ? 0.85 : 1.1);
      const flap = Math.sin(t / 110 + k * 1.7);
      ctx.strokeStyle = 'rgba(0,25,50,.22)'; ctx.lineWidth = 2.2 * s; ctx.lineCap = 'round';
      gull(gx + 9 * s, gy + 14 * s, s, flap, ang);
      ctx.strokeStyle = '#F7F9FA'; ctx.lineWidth = 2.2 * s;
      gull(gx, gy, s, flap, ang);
    }
    const ly = Math.max(64, Math.min(st.CH - 30, y - r - 14));
    const lx = Math.max(130, Math.min(st.CW - 130, x));
    pill('Big Frenzy · bites come fast', lx, ly, '#FFD23F', '#2A1700', 750, 12);
  }
}

// ------------------------------------------------------------ effects + aim
// ------------------------------------------------------------ effects
export function addFx(f) { f.t0 = performance.now(); fx.push(f); if (fx.length > 60) fx.shift(); }
export function drawFx(t) {
  for (let i = fx.length - 1; i >= 0; i--) {
    const f = fx[i];
    const age = (t - f.t0) / 1000;
    const x = sx(f.x), y = sy(f.y);
    if (f.kind === 'splash') {
      const life = 0.9;
      if (age > life) { fx.splice(i, 1); continue; }
      const p = age / life;
      ctx.strokeStyle = `rgba(255,255,255,${0.9 * (1 - p)})`; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(x, y, (2 + p * 9 * f.big) * st.zoom, 0, TAU); ctx.stroke();
      ctx.fillStyle = `rgba(255,255,255,${0.9 * (1 - p)})`;
      for (let k = 0; k < 8; k++) {
        const a = k / 8 * TAU + f.t0;
        const d = (1 + p * 7 * f.big) * st.zoom;
        ctx.beginPath(); ctx.arc(x + Math.cos(a) * d, y + Math.sin(a) * d - Math.sin(p * Math.PI) * 3 * st.zoom, 0.6 * st.zoom, 0, TAU); ctx.fill();
      }
    } else if (f.kind === 'ring') {
      if (age > 0.6) { fx.splice(i, 1); continue; }
      const p = age / 0.6;
      ctx.strokeStyle = `rgba(255,255,255,${0.8 * (1 - p)})`; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(x, y, (1.5 + p * 4) * st.zoom, 0, TAU); ctx.stroke();
    } else if (f.kind === 'text') {
      if (age > 1.8) { fx.splice(i, 1); continue; }
      const p = age / 1.8;
      ctx.globalAlpha = Math.min(1, (1 - p) * 2);
      ctx.font = `900 20px ${FONT}`; ctx.textAlign = 'center';
      ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(42,23,0,.55)';
      ctx.strokeText(f.text, x, y - 30 - p * 40); ctx.fillStyle = '#FFC874'; ctx.fillText(f.text, x, y - 30 - p * 40);
      ctx.globalAlpha = 1;
    }
  }
}

// Aim: range ring and a reticle that says whether a click would cast.
export function drawAim(t) {
  if (!me.id || !st.mouse || st.fishing || st.fight || modalOpen()) { canvas.classList.remove('aim'); return; }
  const [wx, wy] = screenToWorld(st.mouse[0], st.mouse[1]);
  const water = T.isOpenWater(wx, wy);
  canvas.classList.toggle('aim', water);
  if (!water) return;
  const a = aimAt(st.mouse[0], st.mouse[1]);
  const x = sx(me.rx), y = sy(me.ry);
  ctx.strokeStyle = 'rgba(255,255,255,.22)'; ctx.lineWidth = 1.2; ctx.setLineDash([4, 6]);
  ctx.beginPath(); ctx.arc(x, y, st.G.world.cast_range * st.zoom, 0, TAU); ctx.stroke();
  const col = a.ok ? '#A6F7D3' : '#FF9A7E';
  ctx.strokeStyle = col; ctx.globalAlpha = 0.8;
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(st.mouse[0], st.mouse[1]); ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
  const r = 7 + Math.sin(t / 200) * 1.2;
  ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(st.mouse[0], st.mouse[1], r, 0, TAU); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(st.mouse[0] - r - 4, st.mouse[1]); ctx.lineTo(st.mouse[0] - r + 3, st.mouse[1]); ctx.moveTo(st.mouse[0] + r - 3, st.mouse[1]); ctx.lineTo(st.mouse[0] + r + 4, st.mouse[1]); ctx.stroke();
  if (!a.ok) {
    ctx.font = `700 12px ${FONT}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    const w = ctx.measureText(a.why).width + 14;
    ctx.fillStyle = 'rgba(7,22,34,.85)'; roundRect(ctx, st.mouse[0] + 14, st.mouse[1] - 10, w, 20, 10); ctx.fill();
    ctx.fillStyle = '#FFD0C2'; ctx.fillText(a.why, st.mouse[0] + 21, st.mouse[1] + 0.5); ctx.textBaseline = 'alphabetic';
  }
}

