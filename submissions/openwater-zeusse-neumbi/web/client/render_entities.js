// Boats, skippers, bobbers, labels, wake trails, the frenzy compass arrow
// and the Archipelago minimap (16 atolls + pulsing frenzy ring + player +
// visible boats, all from core S_HOTSPOT / S_STATE — no S_WORLD).
import * as T from '../terrain.js';
import { st, me, ents, ctx, mini, mctx, sx, sy, pill, oval, roundRect, TAU, FONT, lookFor } from './state.js';

// ------------------------------------------------------------ world: anglers and boats
function bobber(x, y, s) {
  const r = 1.5 * s;
  ctx.fillStyle = 'rgba(0,25,45,.25)'; ctx.beginPath(); ctx.arc(x + r * 0.4, y + r * 0.5, r, 0, TAU); ctx.fill();
  ctx.fillStyle = '#E8392F'; ctx.beginPath(); ctx.arc(x, y, r, Math.PI * 0.25, Math.PI * 1.25); ctx.fill();
  ctx.fillStyle = '#FFFFFF'; ctx.beginPath(); ctx.arc(x, y, r, Math.PI * 1.25, Math.PI * 2.25); ctx.fill();
  ctx.fillStyle = '#1D2730'; ctx.beginPath(); ctx.arc(x, y, r * 0.28, 0, TAU); ctx.fill();
}

function drawPerson(x, y, L, ang, k, walk, seated) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(ang);
  if (!seated) { ctx.fillStyle = 'rgba(20,30,20,.22)'; ctx.beginPath(); oval(ctx, 0.6 * k, 0.9 * k, 2.6 * k, 2.1 * k); ctx.fill(); }
  // feet swinging while walking
  if (!seated && walk) {
    const sw = Math.sin(walk) * 1.3 * k;
    ctx.fillStyle = '#2A2F35';
    ctx.beginPath(); oval(ctx, sw, -1 * k, 0.9 * k, 0.6 * k); oval(ctx, -sw, 1 * k, 0.9 * k, 0.6 * k); ctx.fill();
  }
  ctx.fillStyle = L.shirt; ctx.beginPath(); oval(ctx, -0.2 * k, 0, 1.4 * k, 2.4 * k); ctx.fill();
  ctx.fillStyle = 'rgba(0,0,0,.16)'; ctx.beginPath(); oval(ctx, -0.6 * k, 0.6 * k, 0.9 * k, 1.6 * k); ctx.fill();
  ctx.fillStyle = L.skin; ctx.beginPath(); ctx.arc(0.25 * k, 0, 1.15 * k, 0, TAU); ctx.fill();
  ctx.fillStyle = L.hat; ctx.beginPath(); ctx.arc(0.1 * k, 0, 1.05 * k, 0, TAU); ctx.fill();
  ctx.beginPath(); oval(ctx, 1.05 * k, 0, 0.7 * k, 0.95 * k); ctx.fill();
  ctx.restore();
}

function hullPath(L, Wd) {
  ctx.beginPath();
  ctx.moveTo(L / 2, 0);
  ctx.bezierCurveTo(L * 0.25, -Wd * 0.62, -L * 0.1, -Wd / 2, -L / 2, -Wd * 0.42);
  ctx.lineTo(-L / 2, Wd * 0.42);
  ctx.bezierCurveTo(-L * 0.1, Wd / 2, L * 0.25, Wd * 0.62, L / 2, 0);
  ctx.closePath();
}
export function drawBoat(x, y, ang, vessel, L, k, spd, t, isMe) {
  const big = vessel === 2, skiff = vessel === 3;
  const len = (big ? 24 : skiff ? 11 : 15) * k, wid = (big ? 8.4 : skiff ? 4.6 : 5.8) * k;
  // wake
  if (spd > 3) {
    const a = Math.min(1, spd / 200);
    ctx.save(); ctx.translate(x, y); ctx.rotate(ang);
    ctx.fillStyle = `rgba(255,255,255,${0.35 * a})`;
    ctx.beginPath(); ctx.moveTo(-len * 0.45, -wid * 0.35); ctx.lineTo(-len * (1.6 + a * 1.6), -wid * (1.6 + a * 1.4)); ctx.lineTo(-len * (1.6 + a * 1.6), -wid * (1.2 + a)); ctx.lineTo(-len * 0.45, 0);
    ctx.lineTo(-len * (1.6 + a * 1.6), wid * (1.2 + a)); ctx.lineTo(-len * (1.6 + a * 1.6), wid * (1.6 + a * 1.4)); ctx.lineTo(-len * 0.45, wid * 0.35); ctx.closePath(); ctx.fill();
    ctx.fillStyle = `rgba(255,255,255,${0.5 * a})`;
    ctx.beginPath(); oval(ctx, -len * 0.75, 0, len * 0.35, wid * 0.3); ctx.fill();
    for (let i = 0; i < 4; i++) {
      const ph = ((t / 300 + i * 0.25) % 1);
      ctx.fillStyle = `rgba(255,255,255,${0.4 * a * (1 - ph)})`;
      ctx.beginPath(); ctx.arc(-len * (0.55 + ph * 1.2), (i % 2 ? 1 : -1) * wid * ph * 0.9, k * (0.6 + ph), 0, TAU); ctx.fill();
    }
    ctx.restore();
  }
  ctx.save(); ctx.translate(x, y); ctx.rotate(ang);
  ctx.fillStyle = 'rgba(0,20,40,.3)'; ctx.save(); ctx.translate(1.2 * k, 1.8 * k); hullPath(len, wid); ctx.fill(); ctx.restore();
  ctx.fillStyle = big ? L.big : L.bay; hullPath(len, wid); ctx.fill();
  ctx.fillStyle = '#F5F7F8'; ctx.save(); ctx.scale(0.8, 0.64); hullPath(len, wid); ctx.fill(); ctx.restore();
  ctx.fillStyle = '#E3E9EC'; ctx.save(); ctx.scale(0.68, 0.5); hullPath(len, wid); ctx.fill(); ctx.restore();
  // outboards
  ctx.fillStyle = '#1F252B';
  const nOut = big ? 4 : 1;
  for (let i = 0; i < nOut; i++) { const oy = (i - (nOut - 1) / 2) * wid * 0.2; roundRect(ctx, -len / 2 - 2 * k, oy - 0.7 * k, 2.2 * k, 1.4 * k, 0.4 * k); ctx.fill(); }
  // console and T-top / hardtop
  ctx.fillStyle = '#D5DCE0'; roundRect(ctx, -len * 0.02, -wid * 0.18, len * 0.14, wid * 0.36, 0.5 * k); ctx.fill();
  ctx.fillStyle = big ? 'rgba(245,247,248,.95)' : 'rgba(36,48,58,.88)';
  roundRect(ctx, -len * 0.14, -wid * 0.3, len * (big ? 0.36 : 0.3), wid * 0.6, 1 * k); ctx.fill();
  if (big) { ctx.fillStyle = '#B6C0C7'; ctx.beginPath(); ctx.arc(len * 0.04, 0, wid * 0.12, 0, TAU); ctx.fill(); }
  ctx.restore();
  // skipper standing aft of the console
  drawPerson(x - Math.cos(ang) * len * 0.22, y - Math.sin(ang) * len * 0.22, L, ang, k * 0.85, 0, true);
  if (isMe) {
    ctx.strokeStyle = 'rgba(255,106,69,.9)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x, y, len * 0.62, 0, TAU); ctx.stroke();
  }
}

export function drawAngler(e, isMe, t) {
  const x = sx(e.rx), y = sy(e.ry);
  if (x < -80 || x > st.CW + 80 || y < -80 || y > st.CH + 80) return;
  const L = lookFor(e.id, isMe);
  const pstate = e.state ?? 0;
  let vessel = pstate & 3;
  const act = (pstate >> 2) & 7;
  // Archipelago vessel bits: 0 Skiff, 1 Bay Cruiser, 2 Offshore Contender,
  // 3 Anchored at a Reef Atoll (layer 1). Everyone is in a boat here.
  const anchoredBat = vessel === 3;
  const k = st.zoom * (isMe ? 1.6 : 1.5);
  // where the line goes
  let bob = null;
  if (isMe && st.fishing) {
    if (st.fishing.phase === 'casting' || (st.fishing.at && t - st.fishing.at < 320)) {
      const p = Math.min(1, (t - st.fishing.at) / 320);
      const bx = st.fishing.from[0] + (st.fishing.bx - st.fishing.from[0]) * p, by = st.fishing.from[1] + (st.fishing.by - st.fishing.from[1]) * p;
      bob = [bx, by, Math.sin(p * Math.PI) * 14];
    } else bob = [st.fishing.bx, st.fishing.by, 0];
  } else if (!isMe && act > 0) bob = [e.rx + e.bdx, e.ry + e.bdy, 0];
  let ang = Math.atan2(e.hy ?? 0, e.hx ?? 1);
  if (bob && vessel === 0) ang = Math.atan2(bob[1] - e.ry, bob[0] - e.rx);
  drawBoat(x, y, Math.atan2(e.hy ?? 0, e.hx ?? 1), vessel === 1 || vessel === 2 ? vessel : 3, L, st.zoom, e.spd || 0, t, isMe);
  if (anchoredBat) { ctx.strokeStyle = 'rgba(255,247,200,.95)'; ctx.lineWidth = 1.4; ctx.beginPath(); ctx.arc(x, y, 4.2 * st.zoom, 0, TAU); ctx.stroke(); pill('\u2693', x, y - 8 * st.zoom, '#FFD86B', '#0A1C2B', 900, 11); }
  else {
    if (isMe) { ctx.strokeStyle = 'rgba(255,106,69,.85)'; ctx.lineWidth = 2; ctx.beginPath(); oval(ctx, x + 0.5 * k, y + 0.8 * k, 3.6 * k, 3 * k); ctx.stroke(); }
    const walking = (e.spd || 0) > 2;
    drawPerson(x, y, L, ang, k, walking ? t / 90 + L.phase : 0, false);
  }
  if (bob) {
    const bx = sx(bob[0]), by = sy(bob[1]) - bob[2] * st.zoom * 0.5;
    const biting = act === 2 || (isMe && st.fishing && st.fishing.phase === 'biting');
    const fighting = act === 3 || (isMe && st.fight);
    const rodA = Math.atan2(by - y, bx - x);
    const tipX = x + Math.cos(rodA) * 5 * k, tipY = y + Math.sin(rodA) * 5 * k;
    ctx.strokeStyle = '#2A2F35'; ctx.lineWidth = Math.max(1, 0.5 * k); ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(x + Math.cos(rodA + 0.6) * 1.4 * k, y + Math.sin(rodA + 0.6) * 1.4 * k); ctx.lineTo(tipX, tipY); ctx.stroke();
    const jig = fighting ? Math.sin(t / 30) * 1.6 * st.zoom : biting ? Math.sin(t / 45) * 0.8 * st.zoom : 0;
    ctx.strokeStyle = fighting ? 'rgba(255,255,255,.95)' : 'rgba(255,255,255,.7)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(tipX, tipY);
    const sag = fighting ? 0 : 6 * st.zoom * 0.5;
    ctx.quadraticCurveTo((tipX + bx) / 2 + sag * 0.3, (tipY + by) / 2 + sag, bx + jig, by); ctx.stroke();
    if (fighting) {
      // the fish thrashing at the end of a tight line
      for (let i = 0; i < 3; i++) {
        const ph = ((t / 500 + i / 3) % 1);
        ctx.strokeStyle = `rgba(255,255,255,${0.7 * (1 - ph)})`; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(bx + jig, by, (1 + ph * 5) * st.zoom, 0, TAU); ctx.stroke();
      }
    } else {
      // resting ripples
      const ph = (t / 1600 + (e.id % 7) / 7) % 1;
      ctx.strokeStyle = `rgba(255,255,255,${0.45 * (1 - ph)})`; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(bx, by, (1.5 + ph * 4) * st.zoom, 0, TAU); ctx.stroke();
      if (biting) {
        const s2 = st.zoom * (0.8 + 0.2 * Math.sin(t / 60));
        bobber(bx + jig, by, s2 * 0.7);
        for (let i = 0; i < 2; i++) {
          const p2 = ((t / 350 + i / 2) % 1);
          ctx.strokeStyle = `rgba(255,255,255,${0.9 * (1 - p2)})`; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.arc(bx, by, (1.5 + p2 * 6) * st.zoom, 0, TAU); ctx.stroke();
        }
        if (isMe) pill('BITE!', bx, by - 7 * st.zoom - 8, '#FFB547', '#2A1700', 900, 14);
        else pill('!', bx, by - 5 * st.zoom - 6, '#FFB547', '#2A1700', 900, 12);
      } else bobber(bx, by, st.zoom);
    }
  }
}

// Name tags skip any spot already taken, so crowds stay readable; you and the
// anglers nearest you win.
export function drawLabels(e, isMe, t, taken) {
  const x = sx(e.rx), y = sy(e.ry);
  if (x < -80 || x > st.CW + 80 || y < -80 || y > st.CH + 80) return;
  const vessel = (e.state ?? 0) & 3;
  const up = (vessel === 2 ? 9 : vessel === 1 ? 7 : vessel === 3 ? 6.5 : 6) * st.zoom + 14;
  const nm = isMe ? me.name : e.name;
  if (nm && (isMe || st.zoom >= 1.8)) {
    ctx.font = `${isMe ? 800 : 650} 11px ${FONT}`;
    const w = ctx.measureText(nm).width + 16;
    const r = [x - w / 2 - 2, y - up - 10, x + w / 2 + 2, y - up + 10];
    if (isMe || !taken.some((q) => r[0] < q[2] && r[2] > q[0] && r[1] < q[3] && r[3] > q[1])) {
      taken.push(r);
      pill(nm, x, y - up, isMe ? '#FF6A45' : 'rgba(7,22,34,.78)', '#fff', isMe ? 800 : 650, 11);
    }
  }
  if (e.chat && performance.now() < e.chatUntil) {
    ctx.font = `600 13px ${FONT}`;
    const text = e.chat.length > 44 ? e.chat.slice(0, 43) + '…' : e.chat;
    const w = Math.min(280, ctx.measureText(text).width + 20);
    const bx = x - w / 2, by = y - up - 44;
    ctx.fillStyle = 'rgba(0,12,24,.2)'; roundRect(ctx, bx, by + 2, w, 26, 12); ctx.fill();
    ctx.fillStyle = '#FFFFFF'; roundRect(ctx, bx, by, w, 26, 12); ctx.fill();
    ctx.beginPath(); ctx.moveTo(x - 5, by + 25); ctx.lineTo(x, by + 31); ctx.lineTo(x + 5, by + 25); ctx.fill();
    ctx.fillStyle = '#0B1D2C'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, x, by + 13.5); ctx.textBaseline = 'alphabetic';
  }
}


// ------------------------------------------------------------ minimap ("Archipelago chart")
export function buildMinimapBase() {
  const N = mini.width;
  st.miniBase = document.createElement('canvas'); st.miniBase.width = N; st.miniBase.height = N;
  const m = st.miniBase.getContext('2d');
  const s = N / T.WORLD;
  const g = m.createLinearGradient(0, 0, N, N);
  g.addColorStop(0, '#16266B'); g.addColorStop(1, '#0D1B4A');
  m.fillStyle = g; m.fillRect(0, 0, N, N);
  for (const a of T.ATOLLS) {
    const x = a.cx * s, y = a.cy * s;
    m.fillStyle = 'rgba(24,110,140,.8)'; m.beginPath(); m.arc(x, y, T.ZONE1_MAX * s, 0, TAU); m.fill();
    m.fillStyle = 'rgba(54,180,190,.9)'; m.beginPath(); m.arc(x, y, T.ZONE0_MAX * s, 0, TAU); m.fill();
  }
  for (const a of T.ATOLLS) {
    const x = a.cx * s, y = a.cy * s, h = T.SQUARE_CELLS * T.CELL * s;
    m.fillStyle = '#EED9A6'; m.fillRect(x - h / 2, y - h / 2, h, h);
    m.fillStyle = '#B58A5A'; m.fillRect(x - h * 0.28, y - h * 0.2, h * 0.56, h * 0.4);
    m.fillStyle = '#D0573F'; m.fillRect(x - h * 0.2, y - h * 0.2, h * 0.4, h * 0.2);
  }
  if (st.G?.structures) for (const s2 of st.G.structures) {
    const x = s2.x * s, y = s2.y * s;
    if (s2.kind === 'rig') { m.fillStyle = '#C9D1D6'; m.fillRect(x - 2, y - 2, 4, 4); }
    else if (s2.kind === 'wreck') { m.strokeStyle = 'rgba(255,255,255,.6)'; m.lineWidth = 1; m.beginPath(); m.moveTo(x - 2, y); m.lineTo(x + 2, y); m.stroke(); }
    else { m.fillStyle = 'rgba(140,224,214,.65)'; m.beginPath(); m.arc(x, y, 1.4, 0, TAU); m.fill(); }
  }
  m.font = `700 8px ${FONT}`; m.fillStyle = 'rgba(255,255,255,.85)'; m.textAlign = 'center';
  for (const a of T.ATOLLS) {
    const lx = Math.max(28, Math.min(N - 28, a.cx * s));
    const ly = a.cy * s - 10 < 12 ? a.cy * s + 14 : Math.min(N - 6, a.cy * s - 10);
    m.fillText(a.name, lx, ly);
  }
  m.fillStyle = 'rgba(255,255,255,.5)';
  m.fillText('REEF SHALLLOWS', 60, 14); m.fillText('ABYSSAL DEEP', N - 66, N - 8);
}
export function drawMinimap(t) {
  if (!st.miniBase) return;
  const N = mini.width, s = N / T.WORLD;
  mctx.drawImage(st.miniBase, 0, 0);
  if (st.hotspot) {
    const pr = (st.hotspot.r * s) + Math.sin(t / 220) * 3;
    mctx.strokeStyle = '#FFD23F'; mctx.lineWidth = 3;
    mctx.beginPath(); mctx.arc(st.hotspot.x * s, st.hotspot.y * s, Math.max(9, pr), 0, TAU); mctx.stroke();
    mctx.fillStyle = '#FFD23F'; mctx.beginPath(); mctx.arc(st.hotspot.x * s, st.hotspot.y * s, 3, 0, TAU); mctx.fill();
  }
  mctx.fillStyle = 'rgba(255,255,255,.85)';
  for (const e of ents.values()) {
    if (Number.isNaN(e.rx) || e === me) continue;
    mctx.beginPath(); mctx.arc(e.rx * s, e.ry * s, 2, 0, TAU); mctx.fill();
  }
  if (!me.id) return;
  const vw = st.CW / st.zoom * s, vh = st.CH / st.zoom * s;
  mctx.strokeStyle = 'rgba(255,255,255,.7)'; mctx.lineWidth = 1.5;
  mctx.strokeRect(me.rx * s - vw / 2, me.ry * s - vh / 2, vw, vh);
  mctx.save(); mctx.translate(me.rx * s, me.ry * s); mctx.rotate(Math.atan2(me.hy, me.hx));
  mctx.fillStyle = '#FF6A45'; mctx.strokeStyle = '#fff'; mctx.lineWidth = 2;
  mctx.beginPath(); mctx.moveTo(9, 0); mctx.lineTo(-6, -6); mctx.lineTo(-3, 0); mctx.lineTo(-6, 6); mctx.closePath(); mctx.stroke(); mctx.fill();
  mctx.restore();
}
// Off-screen Big Frenzy compass arrow at the screen edge.
export function drawCompass(t) {
  if (!me.id || !st.hotspot) return;
  const hx = st.hotspot.x, hy = st.hotspot.y;
  if (Math.abs(hx - st.cam.x) < st.CW / 2 / st.zoom && Math.abs(hy - st.cam.y) < st.CH / 2 / st.zoom) return;
  const ang = Math.atan2(hy - me.y, hx - me.x);
  const pad = 46;
  const dx = Math.cos(ang), dy = Math.sin(ang);
  const scaleX = dx !== 0 ? (st.CW / 2 - pad) / Math.abs(dx) : Infinity;
  const scaleY = dy !== 0 ? (st.CH / 2 - pad) / Math.abs(dy) : Infinity;
  const sc = Math.min(scaleX, scaleY);
  const x = st.CW / 2 + dx * sc, y = st.CH / 2 + dy * sc;
  const pulse = 1 + Math.sin(t / 200) * 0.12;
  ctx.save(); ctx.translate(x, y); ctx.rotate(ang); ctx.scale(pulse, pulse);
  ctx.fillStyle = '#FFD23F'; ctx.strokeStyle = 'rgba(42,23,0,.6)'; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(16, 0); ctx.lineTo(-8, -9); ctx.lineTo(-3, 0); ctx.lineTo(-8, 9); ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.restore();
  const d = Math.round(Math.hypot(hx - me.x, hy - me.y));
  pill(`Big Frenzy ${d}u`, x, y - 20, '#FFD23F', '#2A1700', 800, 11);
}

