// Openwater — Archipelago Reef Fishing MMO browser client (boot + main
// loop + wiring). The game itself lives in web/client/: state.js (shared
// state), net.js (protocol), hud.js, shop.js, input.js, render_world.js
// and render_entities.js. Terrain geometry mirrors
// crates/common/src/archipelago.rs in web/terrain.js.
import * as T from './terrain.js';
import { st, me, wallet, ents, cam, canvas, ctx, $, TOUCH } from './client/state.js';
import { connect } from './client/net.js';
import { renderHUD, renderZones, stepFight, updateHint, checkBanners } from './client/hud.js';
import { renderShop, renderAnglers, showTab, initShop, marketInfo, getLastTownKey } from './client/shop.js';
import { initInput } from './client/input.js';
import { drawWater, drawZoneRings, drawStructures, drawRigs, drawAtolls, drawFrenzies, drawFx, drawAim, drawAnchorHint } from './client/render_world.js';
import { drawAngler, drawLabels, buildMinimapBase, drawMinimap, drawCompass } from './client/render_entities.js';

if (TOUCH) {
  document.querySelector('.join-keys').innerHTML = '<span>Thumb stick to sail</span><span>Tap the water to cast</span><span>Tap to hook, hold to reel</span><span>T / button: crab trap</span>';
  document.querySelector('.fight-help').textContent = 'Hold your finger down to raise the bar. Keep the fish inside it.';
}

function resize() {
  const stage = $('#stage');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  st.CW = stage.clientWidth; st.CH = stage.clientHeight;
  canvas.width = Math.round(st.CW * dpr); canvas.height = Math.round(st.CH * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
new ResizeObserver(resize).observe($('#stage'));
resize();

// The archipelago terrain map: /data/terrain.txt first, then
// /data/archipelago_terrain.txt (see terrain.js loadTerrainData).
T.loadTerrainData();
fetch('data/core.json').then((r) => r.json()).then((c) => { st.core = c; }).catch(() => {});
fetch('data/game_data.json').then((r) => r.json()).then((g) => {
  st.G = g;
  buildMinimapBase();
  const emerald = T.ATOLLS[5]; // the join screen floats over Emerald Reef
  me.rx = me.x = emerald.cx + 220; me.ry = me.y = emerald.cy + 60;
  renderHUD();
  $('#join-name').focus();
}).catch(() => {});

$('#join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!st.G) return;
  connect($('#join-name').value.trim() || 'Angler');
});

initShop();
initInput();

// ------------------------------------------------------------ frame
let lastFrame = performance.now(), slowTimer = 0;
function frame(t) {
  requestAnimationFrame(frame);
  if (!st.G || !st.CW) return;
  const dt = Math.min(0.1, (t - lastFrame) / 1000); lastFrame = t;
  stepFight(t);
  const k = 1 - Math.pow(0.0005, dt); // ~same feel at any refresh rate
  if (me.id) {
    const px = me.rx, py = me.ry;
    me.rx += (me.x - me.rx) * k; me.ry += (me.y - me.ry) * k;
    if (Math.hypot(me.x - me.rx, me.y - me.ry) > 60) { me.rx = me.x; me.ry = me.y; }
    me.spd = me.spd * 0.85 + (Math.hypot(me.rx - px, me.ry - py) / Math.max(dt, 1e-3)) * 0.15;
    cam.x = me.rx; cam.y = me.ry;
  } else {
    cam.x = me.rx + Math.sin(t / 9000) * 40; cam.y = me.ry + Math.cos(t / 11000) * 30;
  }
  const y0 = cam.y - st.CH / 2 / st.zoom - 30, y1 = cam.y + st.CH / 2 / st.zoom + 30;
  drawWater(t);
  drawZoneRings(t);
  drawStructures(t, y0, y1);
  drawRigs(t, y0, y1);
  drawAtolls(t);
  drawFrenzies(t, false);
  drawAnchorHint(t);
  // people, sorted so lower ones draw in front
  const list = [];
  for (const e of ents.values()) {
    if (Number.isNaN(e.rx)) { e.rx = e.x; e.ry = e.y; }
    const px = e.rx, py = e.ry;
    e.rx += (e.x - e.rx) * k; e.ry += (e.y - e.ry) * k;
    if (Math.hypot(e.x - e.rx, e.y - e.ry) > 60) { e.rx = e.x; e.ry = e.y; }
    e.spd = (e.spd || 0) * 0.85 + (Math.hypot(e.rx - px, e.ry - py) / Math.max(dt, 1e-3)) * 0.15;
    list.push(e);
  }
  if (me.id) list.push(me);
  list.sort((a, b) => a.ry - b.ry);
  for (const e of list) drawAngler(e, e === me, t);
  drawFx(t);
  drawFrenzies(t, true);
  drawCompass(t);
  const taken = [[st.CW / 2 - 200, 0, st.CW / 2 + 200, 40]]; // keep clear of the hint pill
  const byNear = list.slice().sort((a, b) => (b === me) - (a === me) || Math.hypot(a.rx - me.rx, a.ry - me.ry) - Math.hypot(b.rx - me.rx, b.ry - me.ry));
  for (const e of byNear) drawLabels(e, e === me, t, taken);
  drawAim(t);
  drawMinimap(t);
  if (me.id) {
    updateHint(t);
    checkBanners();
    renderZones();
    if (t > slowTimer) {
      slowTimer = t + 500;
      const ti = marketInfo();
      const key = `${ti.i}|${ti.here}`;
      if (key !== getLastTownKey()) { renderShop(); if (ti.here) showTab('shop'); }
      const ar = $('#town-arrow'); if (ar) ar.textContent = `${Math.round(ti.d)} units ${ti.north ? '↑' : '↓'}`;
      const nearby = `${ents.size + 1} nearby`;
      $('#online').textContent = nearby; $('#chart-online').textContent = nearby;
      if ($('#tab-anglers').classList.contains('active') && t % 2000 < 600) renderAnglers();
    }
  }
}
requestAnimationFrame(frame);

// Debug handle for automated play-testing.



// Debug handle for automated play-testing.
window.__tide = { me, ents, wallet, st, get fishing() { return st.fishing; }, get fight() { return st.fight; }, get hotspot() { return st.hotspot; }, stepFight };
