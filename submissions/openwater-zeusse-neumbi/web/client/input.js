// Input: WASD sailing, Click/Space cast+hook+reel, T crab-trap USE,
// E anchor/auto-sell (LAYER 1/0) or open the Reef Market shop, Enter chat,
// plus touch stick and mouse helpers.
import * as T from '../terrain.js';
import { st, me, wallet, zoneName, $, canvas, screenToWorld, send } from './state.js';
import { W, endFishing } from './net.js';
import { C } from './state.js';
import { modalOpen, hideModal, showTab, marketInfo } from './shop.js';
import { toast } from './hud.js';

// ------------------------------------------------------------ input
const chatInput = $('#chat-input');
let stickDir = null; // touch stick, when held
export function updateDir() {
  let dx = 0, dy = 0;
  if (stickDir) [dx, dy] = stickDir;
  if (st.keys.has('w') || st.keys.has('arrowup')) dy -= 1;
  if (st.keys.has('s') || st.keys.has('arrowdown')) dy += 1;
  if (st.keys.has('a') || st.keys.has('arrowleft')) dx -= 1;
  if (st.keys.has('d') || st.keys.has('arrowright')) dx += 1;
  if (dx !== st.dir[0] || dy !== st.dir[1]) {
    st.dir = [dx, dy];
    send(new W(C.MOVE).u32(++st.moveSeq).f32(dx).f32(dy));
    if ((dx || dy) && st.fishing && !st.fight) endFishing();
  }
}


// Anchor at a Reef Atoll / set sail (core LAYER 1/0). Only inside an atoll
// square; anchoring auto-sells the cooler at any Reef Market.
export function toggleAnchor() {
  if (!T.canAnchor(me.x, me.y)) return;
  if (st.dir[0] || st.dir[1]) { st.keys.clear(); stickDir = null; updateDir(); }
  send(new W(C.LAYER).u32(++st.layerSeq).u8(me.layer === T.LAYER_ANCHOR ? T.LAYER_OPEN : T.LAYER_ANCHOR));
}
export const toggleBoat = toggleAnchor;
// The next step would be refused by the terrain (the same rule the server uses).
export function blockedAhead() {
  if (!st.dir[0] && !st.dir[1]) return false;
  const l = Math.hypot(st.dir[0], st.dir[1]);
  const [nx, ny] = T.stepTerrain(me.x, me.y, Math.fround(st.dir[0] / l), Math.fround(st.dir[1] / l), me.layer);
  return Math.hypot(nx - me.x, ny - me.y) < 0.5;
}
export function boatName() { return wallet.boat > 0 ? st.G.boats[wallet.boat].model : 'Skiff'; }
// The boat you own (Archipelago zone reach is by owned boat level).
export function inBoatName() { return wallet.boat > 0 ? st.G.boats[wallet.boat].model : 'Skiff'; }

// Space or click: hook while a line is out, otherwise cast where the mouse points.
export function primary(px, py) {
  if (st.fight) return;
  if (st.fishing && st.fishing.phase === 'casting') return;
  if (st.fishing && (st.fishing.phase === 'waiting' || st.fishing.phase === 'biting')) {
    send(new W(C.HOOK));
    st.fishing.phase = 'hooking';
    return;
  }
  if (st.fishing) return;
  const p = px != null ? [px, py] : st.mouse;
  if (!p) { toast('Point at the water, then click or press Space to cast'); return; }
  const a = aimAt(p[0], p[1]);
  if (!a.ok) { toast(a.why); return; }
  send(new W(C.CAST).f32(a.x).f32(a.y));
  st.fishing = { phase: 'casting', bx: a.x, by: a.y, splash: 0, from: [me.x, me.y], at: performance.now() };
}

export function aimAt(px, py) {
  const [x, y] = screenToWorld(px, py);
  const d = Math.hypot(x - me.x, y - me.y);
  if (!T.isOpenWater(x, y)) return { x, y, d, ok: false, why: 'Cast onto open water' };
  if (d > st.G.world.cast_range) return { x, y, d, ok: false, why: 'Too far. Get closer to the water.' };
  if (st.dir[0] || st.dir[1]) return { x, y, d, ok: false, why: 'Stop moving to cast' };
  if (wallet.cooler >= wallet.cap) return { x, y, d, ok: false, why: 'Your cooler is full. Sell at a Reef Market.' };
  const z = T.zoneAt(x, y);
  // Archipelago reach: the boat you own gates the zone (Reef Shallows free,
  // Mid-Sea needs the Bay Cruiser, Abyssal Deep the Offshore Contender).
  if (st.G.zones[z].boat_level > wallet.boat) {
    const need = st.G.boats[st.G.zones[z].boat_level].model;
    return { x, y, d, ok: false, why: `${zoneName(z)} water needs the ${need} — buy it at a Reef Market` };
  }
  return { x, y, d, ok: true };
}


export function initInput() {
  $('#chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const t = chatInput.value.trim();
  if (t) send(new W(C.CHAT).str(t));
  chatInput.value = ''; chatInput.blur();
});
window.addEventListener('keydown', (e) => {
  if (e.target === chatInput) { if (e.key === 'Escape') chatInput.blur(); return; }
  if (e.target.tagName === 'INPUT' || !me.id) return;
  const k = e.key.toLowerCase();
  if (e.key === 'Enter') {
    if (modalOpen() && !st.picking) { if (performance.now() >= st.catchArmedAt) hideModal(); e.preventDefault(); return; }
    chatInput.focus(); e.preventDefault(); return;
  }
  if (e.key === 'Escape') { if (!st.picking && modalOpen()) hideModal(); return; }
  if (k === 't' && !e.repeat && !modalOpen()) { send(new W(C.USE).u32(++st.useSeq)); return; }
  if (k === 'e' && !e.repeat && T.canAnchor(me.x, me.y)) { toggleAnchor(); return; }
  if (k === 'e') { showTab('shop'); if (!marketInfo().here) { const mi = marketInfo(); toast(`Sail to a Reef Market to shop. ${mi.name} is ${Math.round(mi.d)} units away.`); } return; }
  if (e.code === 'Space') {
    e.preventDefault();
    st.keys.add(' ');
    if (modalOpen()) { if (!st.picking && !e.repeat && performance.now() >= st.catchArmedAt) hideModal(); return; }
    if (st.fight) { st.fight.pressed = true; return; }
    if (e.repeat) return;
    primary();
    return;
  }
  if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) {
    e.preventDefault();
    if (modalOpen() && !st.picking && $('#modal .m-catch') && performance.now() >= st.catchArmedAt) hideModal();
    st.keys.add(k);
    updateDir();
  }
});
window.addEventListener('keyup', (e) => {
  if (e.code === 'Space') { st.keys.delete(' '); if (st.fight) st.fight.pressed = st.mouseDown; return; }
  st.keys.delete(e.key.toLowerCase());
  updateDir();
});
window.addEventListener('blur', () => { st.keys.clear(); st.mouseDown = false; updateDir(); if (st.fight) st.fight.pressed = false; });

// Touch thumb stick: 8 directions, so a wobbly thumb doesn't spam MOVE.
{
  const stickEl = $('#stick'), knob = stickEl.querySelector('span');
  let pid = null;
  const at = (e) => {
    const r = stickEl.getBoundingClientRect();
    let x = e.clientX - (r.left + r.width / 2), y = e.clientY - (r.top + r.height / 2);
    const d = Math.hypot(x, y), max = r.width / 2 - 10;
    if (d > max) { x *= max / d; y *= max / d; }
    knob.style.transform = `translate(${x}px, ${y}px)`;
    if (d < 14) { stickDir = [0, 0]; } else {
      const a = Math.round(Math.atan2(y, x) / (Math.PI / 4)) * (Math.PI / 4);
      stickDir = [Math.round(Math.cos(a) * 100) / 100, Math.round(Math.sin(a) * 100) / 100];
    }
    updateDir();
  };
  stickEl.addEventListener('pointerdown', (e) => { e.preventDefault(); pid = e.pointerId; stickEl.setPointerCapture(pid); stickEl.classList.add('on'); at(e); });
  stickEl.addEventListener('pointermove', (e) => { if (e.pointerId === pid) at(e); });
  const end = (e) => { if (e.pointerId !== pid) return; pid = null; stickDir = null; knob.style.transform = ''; stickEl.classList.remove('on'); updateDir(); };
  stickEl.addEventListener('pointerup', end); stickEl.addEventListener('pointercancel', end);
}

$('#hint').addEventListener('click', () => { if ($('#hint').dataset.act === 'boat') toggleAnchor(); });
const stagePos = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
canvas.addEventListener('pointermove', (e) => { st.mouse = stagePos(e); });
canvas.addEventListener('pointerleave', () => { st.mouse = null; });
canvas.addEventListener('pointerdown', (e) => {
  if (!me.id || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
  e.preventDefault();
  st.mouse = stagePos(e);
  st.mouseDown = true;
  if (st.fight) { st.fight.pressed = true; return; }
  primary(st.mouse[0], st.mouse[1]);
});
window.addEventListener('pointerdown', (e) => {
  if (!st.fight || e.target === canvas || !e.isPrimary) return;
  if (e.target.closest && e.target.closest('#fight')) { st.mouseDown = true; st.fight.pressed = true; }
});
window.addEventListener('pointerup', () => { st.mouseDown = false; if (st.fight) st.fight.pressed = st.keys.has(' '); });
canvas.addEventListener('wheel', (e) => { e.preventDefault(); st.zoom = Math.max(1.2, Math.min(6, st.zoom * (e.deltaY > 0 ? 0.9 : 1.1))); }, { passive: false });
document.addEventListener('contextmenu', (e) => { if (e.target === canvas) e.preventDefault(); });
}
