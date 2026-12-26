// HUD: wallet/cooler/zones strip, catch feed + toasts, the 60 Hz fight-bar
// overlay, contextual hints and zone/market banners.
import * as T from '../terrain.js';
import { ICON, icon, st, me, wallet, esc, fmt$, kb, TOUCH, zoneName, $, ZONE_SUB, roundRect, send } from './state.js';
import { W } from './net.js';
import { C } from './state.js';
import { renderShop, renderUpgrades, marketInfo, myZone } from './shop.js';

export function sys(html) {
  const d = document.createElement('div');
  d.className = 'msg sys'; d.innerHTML = html; pushFeed(d);
}
export function pushFeed(el) {
  const feed = $('#feed');
  const atBottom = feed.scrollTop + feed.clientHeight >= feed.scrollHeight - 30;
  feed.appendChild(el);
  while (feed.children.length > 200) feed.firstChild.remove();
  if (atBottom) feed.scrollTop = feed.scrollHeight;
}

let toastTimer;
export function toast(text) {
  const t = $('#toast');
  t.textContent = text; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
}


// ------------------------------------------------------------ HUD
export function renderHUD() {
  if (!st.G) return;
  $('#money').textContent = fmt$(wallet.cents);
  const next = st.G.boats[wallet.boat + 1];
  const goal = $('#goal');
  if (next) {
    const price = next.price * 100;
    const pct = Math.min(100, (wallet.cents / price) * 100);
    goal.innerHTML = `<span class="goal-bar"><span style="width:${pct.toFixed(1)}%"></span></span>${pct >= 100 ? 'Buy the ' + esc(next.model) + '!' : fmt$(price - wallet.cents) + ' to ' + esc(next.model)}`;
    goal.classList.remove('hidden');
  } else goal.classList.add('hidden');
  $('#cooler').textContent = `${wallet.cooler}/${wallet.cap}`;
  $('#cooler').style.color = wallet.cooler >= wallet.cap ? 'var(--bad)' : '';
  $('#cooler-value').textContent = st.coolerValue ? ' ' + fmt$(st.coolerValue) : '';
  $('#sell').disabled = !wallet.cooler;
  renderZones();
  renderShop();
  renderUpgrades();
}

let zonesKey = '';
export function renderZones() {
  const z = Math.max(0, myZone());
  const key = `${z}|${wallet.boat}`;
  if (key === zonesKey) return;
  zonesKey = key;
  $('#zones').innerHTML = st.G.zones.map((zn) => {
    const locked = wallet.boat < zn.boat_level;
    const boat = st.G.boats[zn.boat_level];
    return `<span class="zone-btn ${zn.id === z ? 'active' : ''} ${locked ? 'locked' : ''}" title="${locked ? esc(zoneName(zn.id)) + ' needs the ' + esc(boat.model) : esc(zoneName(zn.id)) + ' water is open to you'}">${icon(locked ? ICON.lock : ICON[zn.id])}<span>${esc(zoneName(zn.id))}</span></span>`;
  }).join('');
}

// ------------------------------------------------------------ fight (60 Hz, real time)
export function stepFight(now) {
  const fight = st.fight;
  if (!fight || fight.done) return;
  const want = Math.floor((now - fight.start) / (1000 / 60));
  while (fight.ticks < want && !fight.done) {
    if (fight.pressed !== fight.lastPressed) { fight.toggles.push(fight.ticks); fight.lastPressed = fight.pressed; }
    const r = fight.sim.step(fight.pressed);
    fight.ticks++;
    if (r) {
      fight.done = r;
      const w = new W(C.FIGHT_END).u16(fight.toggles.length);
      for (const t of fight.toggles) w.u16(t);
      send(w);
      $('#fight-title').textContent = r === 'landed' ? 'Landed it!' : 'The line snapped…';
    }
  }
  drawMeter();
}

export function drawMeter() {
  const fight = st.fight;
  const c = $('#meter'), g = c.getContext('2d');
  const k = c.width / 150, W = 150, H = 420;
  g.setTransform(k, 0, 0, k, 0, 0);
  g.clearRect(0, 0, W, H);
  const tx = 24, tw = 70, ty = 6, th = H - 12;
  const grad = g.createLinearGradient(0, ty, 0, ty + th);
  grad.addColorStop(0, '#4DB8D2'); grad.addColorStop(0.35, '#1C7CA6'); grad.addColorStop(1, '#082842');
  roundRect(g, tx, ty, tw, th, 16); g.fillStyle = grad; g.fill();
  g.save(); roundRect(g, tx, ty, tw, th, 16); g.clip();
  g.fillStyle = 'rgba(255,255,255,.06)';
  for (let i = 0; i < 3; i++) { g.beginPath(); g.moveTo(tx + 8 + i * 22, ty); g.lineTo(tx + 20 + i * 22, ty); g.lineTo(tx + i * 22 - 6, ty + th * 0.7); g.lineTo(tx + i * 22 - 18, ty + th * 0.7); g.fill(); }
  g.strokeStyle = 'rgba(255,255,255,.14)'; g.lineWidth = 1; g.beginPath();
  for (let i = 1; i < 10; i++) { const yy = ty + th * i / 10; g.moveTo(tx, yy); g.lineTo(tx + (i % 5 ? 6 : 12), yy); }
  g.stroke();
  g.restore();
  roundRect(g, tx + 0.5, ty + 0.5, tw - 1, th - 1, 16); g.lineWidth = 1; g.strokeStyle = 'rgba(255,255,255,.18)'; g.stroke();
  const sim = fight && fight.sim; if (!sim) return;
  const y = (v) => ty + th - v * th;
  const inside = sim.inside;
  roundRect(g, tx + 6, y(sim.bar + sim.h), tw - 12, sim.h * th, 11);
  g.fillStyle = inside ? 'rgba(112,236,182,.42)' : 'rgba(112,236,182,.18)'; g.fill();
  g.lineWidth = 2; g.strokeStyle = inside ? '#A6F7D3' : 'rgba(166,247,211,.55)'; g.stroke();
  const mid = y(sim.bar + sim.h / 2);
  g.strokeStyle = inside ? 'rgba(220,255,240,.7)' : 'rgba(220,255,240,.35)'; g.lineWidth = 2; g.lineCap = 'round'; g.beginPath();
  for (let i = -1; i <= 1; i++) { g.moveTo(tx + tw / 2 - 9, mid + i * 5); g.lineTo(tx + tw / 2 + 9, mid + i * 5); }
  g.stroke();
  // jumpers telegraph a leap ~0.4 s ahead (peek with a copy of the sim)
  if (sim.style === 4 && !fight.done) {
    const peek = Object.assign(Object.create(Object.getPrototypeOf(sim)), sim);
    let leap = false;
    for (let i = 0; i < 24 && !leap; i++) { peek.step(fight.pressed); if (peek.tgt >= 0.85 && peek.spd > 0.05) leap = true; }
    if (leap && !(sim.tgt >= 0.85 && sim.spd > 0.05)) {
      const a = 0.55 + 0.45 * Math.sin(performance.now() / 60);
      g.fillStyle = `rgba(255,214,107,${a})`; g.font = '800 13px ui-rounded, system-ui'; g.textAlign = 'center';
      g.fillText('LEAP!', tx + tw / 2, ty + 20);
      g.strokeStyle = `rgba(255,214,107,${a})`; g.lineWidth = 3;
      roundRect(g, tx + 1.5, ty + 1.5, tw - 3, th * 0.22, 14); g.stroke();
    }
  }
  const wig = inside ? 0 : Math.sin(performance.now() / 45) * 3;
  drawFishIcon(g, tx + tw / 2 + wig, y(sim.fish), 32, inside ? '#FFD86B' : '#FF9A52');
  const px = tx + tw + 14, pw = 14;
  roundRect(g, px, ty, pw, th, 7); g.fillStyle = 'rgba(2,12,22,.7)'; g.fill();
  const prog = Math.max(0, Math.min(1, sim.prog));
  const pc = prog < 0.3 ? '#FF6B5B' : prog < 0.65 ? '#FFC24D' : '#5BD6A0';
  if (prog * th > 4) { roundRect(g, px + 3, y(prog) + 3, pw - 6, prog * th - 6, 4); g.fillStyle = pc; g.fill(); }
  g.fillStyle = 'rgba(255,255,255,.5)'; g.fillRect(px + 2, ty + 2, pw - 4, 2);
}

export function drawFishIcon(g, x, y, s, color) {
  g.save(); g.translate(x, y);
  g.fillStyle = color; g.strokeStyle = 'rgba(30,18,4,.55)'; g.lineWidth = 1.5; g.lineJoin = 'round';
  g.beginPath();
  g.moveTo(-s * 0.55, 0);
  g.bezierCurveTo(-s * 0.4, -s * 0.36, s * 0.2, -s * 0.36, s * 0.42, -s * 0.04);
  g.lineTo(s * 0.72, -s * 0.3); g.quadraticCurveTo(s * 0.64, 0, s * 0.72, s * 0.3); g.lineTo(s * 0.42, s * 0.04);
  g.bezierCurveTo(s * 0.2, s * 0.32, -s * 0.4, s * 0.32, -s * 0.55, 0);
  g.closePath(); g.fill(); g.stroke();
  g.beginPath(); g.moveTo(-s * 0.1, -s * 0.26); g.quadraticCurveTo(s * 0.1, -s * 0.48, s * 0.26, -s * 0.2); g.fill(); g.stroke();
  g.fillStyle = 'rgba(255,255,255,.35)'; g.beginPath(); g.ellipse(-s * 0.05, -s * 0.1, s * 0.3, s * 0.07, -0.1, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#FFFFFF'; g.beginPath(); g.arc(-s * 0.32, -s * 0.06, s * 0.085, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#14100A'; g.beginPath(); g.arc(-s * 0.335, -s * 0.06, s * 0.05, 0, Math.PI * 2); g.fill();
  g.restore();
}


// ------------------------------------------------------------ hints, banners
export function setHint(html, cls = '', act = '') {
  const h = $('#hint');
  if (h.dataset.v !== html + cls) { h.innerHTML = html; h.dataset.v = html + cls; h.className = cls; }
  if (h.dataset.act !== act) { h.dataset.act = act; h.style.pointerEvents = act ? 'auto' : ''; h.style.cursor = act ? 'pointer' : ''; }
}
export function updateHint(t) {
  if (!me.id) return setHint('');
  if (st.fight) return setHint('');
  const fishing = st.fishing;
  if (fishing && fishing.phase === 'biting') return setHint(TOUCH ? 'Bite! Tap now' : `Bite! Press ${kb('Space')} or click`, 'alert');
  if (fishing && fishing.phase === 'waiting') return setHint('Wait for the bobber to go under.');
  if (fishing && fishing.phase === 'hooking') return setHint('Setting the hook…');
  if (fishing) return setHint('');
  const ti = marketInfo();
  const anchored = me.layer === T.LAYER_ANCHOR;
  if (T.canAnchor(me.x, me.y)) {
    const key = TOUCH ? 'Tap here' : `Press ${kb('E')}`;
    return setHint(anchored ? `${key} to set sail${wallet.cooler ? ' (your catch sells at the Reef Market)' : ''}` : `${key} to anchor at ${esc(ti.name)}${wallet.cooler ? ' and auto-sell your catch' : ''}`, 'good', 'boat');
  }
  if (anchored) return setHint(`Anchored at ${esc(ti.name)}. ${TOUCH ? 'Tap here' : ''} Sail to the open layer-0 water to move freely.`, 'good');
  if (ti.here) {
    if (wallet.cooler) return setHint(`${esc(ti.name)} Reef Market · ${kb('Sell catch')} up top, boats &amp; boxes in the shop`, 'good');
    return setHint(`${esc(ti.name)} Reef Market · boats, boxes &amp; the shop are here. ${kb('E')} anchors in the atoll square.`, 'good');
  }
  if (wallet.cooler >= wallet.cap) return setHint(`Cooler full. Head to a Reef Market (${esc(ti.name)}, ${Math.round(ti.d)} units ${ti.north ? 'north' : 'south'})`);
  if (wallet.boat === 0 && wallet.cents >= st.G.boats[1].price * 100) return setHint(`You can afford the ${esc(st.G.boats[1].model)}. Buy it at any Reef Market.`, 'good');
  if (st.dir[0] || st.dir[1]) return setHint('');
  return setHint(TOUCH ? 'Tap the water to cast' : `Point at the water and click or press ${kb('Space')} to cast`);
}

let lastZone = null, lastMarketBanner = -1, bannerTimer = 0;
export function resetBanners() { lastZone = null; lastMarketBanner = -1; }
export function banner(title, sub) {
  const b = $('#banner');
  b.querySelector('b').textContent = title; b.querySelector('span').textContent = sub;
  b.classList.add('show');
  clearTimeout(bannerTimer); bannerTimer = setTimeout(() => b.classList.remove('show'), 2600);
}
export function checkBanners() {
  if (!me.id) return;
  const z = myZone();
  if (lastZone !== null && z !== lastZone && z >= 0) banner(zoneName(z), ZONE_SUB[z]);
  lastZone = z;
  const ti = marketInfo();
  if (ti.d < 220 && ti.i !== lastMarketBanner) { lastMarketBanner = ti.i; banner(ti.name, 'Reef Market · sell your catch, buy boats and boxes'); }
  if (ti.d > 400) lastMarketBanner = -1;
}

