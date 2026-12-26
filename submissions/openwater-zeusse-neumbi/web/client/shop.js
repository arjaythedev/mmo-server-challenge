// Reef Market shop: sell the cooler, buy boats, open tackle boxes, pick an
// upgrade card, plus the Upgrades/Fishdex/Anglers tabs and catch/boat modals.
import { fishSvg } from '../fish.js';
import * as T from '../terrain.js';
import { ICON, icon, boatSvg, lookFor, st, me, wallet, ents, pb, serverBest, bigCatches, esc, fmt$, fmtLb, tierColor, statEff, kb, TOUCH, zoneName, $ } from './state.js';
import { C, send } from './state.js';
import { W } from './net.js';
import { toast } from './hud.js';

// ------------------------------------------------------------ economy helpers
export function priceOfBox(b, n) { const x = 1 + 0.12 * n; return Math.round(b.base_price * 100 * x * Math.sqrt(x)); }
export function boxOdds(b, se, sl) {
  let e = b.p_epic, l = b.p_legendary;
  if (b.epic_soft != null && se >= b.epic_soft) e += (se - b.epic_soft + 1) * Math.max(0, 0.34 - b.p_epic) / Math.max(1, b.epic_pity - b.epic_soft);
  if (b.p_legendary > 0 && b.legendary_soft != null && sl >= b.legendary_soft) l += (sl - b.legendary_soft + 1) * Math.max(0, 0.34 - b.p_legendary) / Math.max(1, b.legendary_pity - b.legendary_soft);
  l = Math.min(l, 1); e = Math.min(e, 1 - l);
  const rr = Math.min(b.p_rare, 1 - l - e);
  return [Math.max(0, 1 - l - e - rr), rr, e, l];
}
export function marketInfo() {
  const na = T.nearestAtoll(me.x, me.y);
  const a = T.ATOLLS[na[0]];
  return { i: na[0], d: na[1], dist: na[1], name: a.name, x: a.cx, y: a.cy, here: T.atTown(me.x, me.y), north: a.cy < me.y, west: a.cx < me.x };
}
export const townInfo = marketInfo; // legacy name: a Reef Market is the new town
export function myZone() { return T.zoneAt(me.x, me.y); }
export function nearestMarketName(x, y) { return T.ATOLLS[T.nearestAtoll(x, y)[0]].name; }


let lastTownKey = '';
export const getLastTownKey = () => lastTownKey;
export function renderShop() {
  const ti = marketInfo();
  const away = !ti.here;
  const tName = ti.name;
  const town = ti.here
    ? `<div class="town here">${icon(ICON.house)}<div><b>${esc(tName)} Reef Market</b><small>You’re at the floating market. Sell, buy boats and open tackle boxes here.</small></div></div>`
    : `<div class="town">${icon(ICON.pin)}<div><b>Shop at any Reef Market</b><small>Nearest is ${esc(tName)}. Sail within ${T.TOWN_RADIUS} units of its platform.</small></div><span class="arrow" id="town-arrow">${Math.round(ti.d)} m ${ti.north ? '↑' : '↓'}</span></div>`;
  const boats = st.G.boats.filter((b) => b.level > 0).map((b) => {
    const owned = wallet.boat >= b.level;
    const nextUp = wallet.boat + 1 === b.level;
    const zone = st.G.zones.find((z) => z.boat_level === b.level);
    const price = b.price * 100;
    const short = Math.max(0, price - wallet.cents);
    return `<div class="card boat-card ${owned ? 'owned' : ''} ${away ? 'away' : ''}">
      <div class="boat-plate">${boatSvg(b.level, { width: 132 })}</div>
      <div class="row"><div><div class="title">${esc(b.model)}</div>
      <div class="sub">${b.length_ft}' ${esc(b.name.toLowerCase())} · unlocks ${esc(zoneName(zone.id))} · cooler ${b.cooler}</div></div>
      ${owned ? `<span class="badge own">${icon(ICON.check)}Owned</span>`
        : `<button class="btn" data-boat="${b.level}" ${!nextUp || wallet.cents < price ? 'disabled' : ''}>${fmt$(price)}</button>`}
      </div>${!owned && nextUp && short > 0 ? `<div class="save"><span style="width:${Math.min(100, (wallet.cents / price) * 100).toFixed(1)}%"></span></div><div class="sub">${fmt$(short)} to go</div>` : ''}</div>`;
  }).join('');
  const order = ['common', 'rare', 'epic', 'legendary'];
  const boxes = st.G.boxes.map((b) => {
    const n = wallet.bought[b.tier];
    const price = priceOfBox(b, n);
    const locked = wallet.boat < b.boat_level;
    const soldOut = b.max_bought != null && n >= b.max_bought;
    const o = boxOdds(b, wallet.sinceEpic[b.tier], wallet.sinceLeg[b.tier]);
    const base = [b.p_common, b.p_rare, b.p_epic, b.p_legendary];
    const boosted = [false, false, o[2] > b.p_epic + 1e-9, o[3] > b.p_legendary + 1e-9];
    const bar = o.map((p, i) => p > 0 ? `<span style="flex:${p};background:${st.G.rarities[i].color}"></span>` : '').join('');
    const legend = o.map((p, i) => p > 0 ? `<span class="${boosted[i] ? 'boosted' : ''}"><i class="dot" style="background:${st.G.rarities[i].color}"></i>${order[i]} ${(p * 100).toFixed(p < 0.1 ? 1 : 0)}%${boosted[i] ? ' ▲' : ''}</span>` : '').join('');
    const pity = `Epic within ${b.epic_pity - wallet.sinceEpic[b.tier]}` + (b.legendary_pity ? ` · Legendary within ${b.legendary_pity - wallet.sinceLeg[b.tier]}` : '');
    const epicBox = 1 - Math.pow(1 - (o[2] + o[3]), 3);
    const left = b.max_bought != null ? ` · ${Math.max(0, b.max_bought - n)} left` : '';
    const boostNote = boosted[2] || boosted[3] ? '<div class="sub boost-note">▲ Pity is raising your odds. They reset when you get one.</div>' : '';
    void base;
    return `<div class="card box-card ${locked || soldOut ? 'locked' : ''} ${away ? 'away' : ''}"><div class="row"><div class="box-ico">${icon(locked ? ICON.lock : ICON.box)}</div><div class="grow"><div class="title">${esc(b.name)}</div>
      <div class="sub">${locked ? 'Needs the ' + esc(st.G.boats[b.boat_level].model) : soldOut ? 'Sold out. Move up to a better box.' : 'Pick 1 of 3 upgrades · ' + pity}</div></div>
      <button class="btn" data-box="${b.tier}" ${locked || soldOut || wallet.cents < price || wallet.box ? 'disabled' : ''}>${soldOut ? 'Sold out' : fmt$(price)}</button></div>
      ${soldOut || locked ? '' : `<div class="odds">${bar}</div><div class="odds-legend">${legend}</div>
      <div class="sub odds-meta">Odds per card · ${(epicBox * 100).toFixed(0)}% chance of Epic+ in this box${left}</div>${boostNote}`}</div>`;
  }).join('');
  $('#tab-shop').innerHTML = `${town}<h3>Loot boxes</h3>${boxes}<h3>Boats</h3>${boats}`;
  lastTownKey = `${ti.i}|${ti.here}`;
}

export function renderUpgrades() {
  $('#tab-upgrades').innerHTML = '<p class="lede">Permanent upgrades from tackle boxes. Bonuses stack with diminishing returns toward each cap.</p>' +
    st.G.stats.map((s, i) => {
      const eff = statEff(i, wallet.stats[i]);
      return `<div class="statrow"><div class="row"><b>${esc(s.name)}</b><span class="num">+${(eff * 100).toFixed(1)}%</span></div>
      <div class="meterbar"><span style="width:${(eff / s.cap) * 100}%"></span></div>
      <div class="desc">${esc(s.description)} · ${(wallet.stats[i] * 100).toFixed(1)}% collected · max +${(s.cap * 100).toFixed(0)}%</div></div>`;
    }).join('');
}

export function renderDex() {
  let seen = 0;
  for (let i = 0; i < st.G.species.length; i++) if (wallet.dex & (1 << i)) seen++;
  let html = `<div class="dex-head"><b>${seen}</b> of ${st.G.species.length} species caught<div class="save"><span style="width:${(seen / st.G.species.length * 100).toFixed(1)}%"></span></div></div>`;
  let zone = -1;
  for (const s of st.G.species) {
    if (s.zone !== zone) {
      zone = s.zone;
      const zn = st.G.zones[zone];
      html += `<h3 class="dex-zone">${icon(ICON[zone])}${esc(zoneName(zone))}<small style="margin-left:auto;color:var(--muted);font-weight:600">complete for ${fmt$(zn.dex_reward * 100)}</small></h3>`;
    }
    const caught = !!(wallet.dex & (1 << s.id));
    const mine = pb.get(s.id);
    const sb = serverBest.get(s.id);
    html += `<div class="dex ${caught ? '' : 'unseen'}" style="--tier:${tierColor(s.rarity)}">
      <div class="dex-art">${fishSvg(s.name, { width: 84, silhouette: !caught })}</div>
      <div class="dex-info"><b><i class="dot"></i>${esc(s.name)}</b><small>${s.typical_lo}–${s.typical_hi} lb · record ${s.record_lb} lb · ${s.price == null ? 'release only' : '$' + s.price.toFixed(2) + '/lb'}</small></div>
      <div class="dex-best">${caught ? (mine ? `<b>${fmtLb(mine.wh)} lb</b><small>${mine.n} caught this trip</small>` : '<small>caught before</small>') : '<small>not caught</small>'}
      ${sb ? `<small>server best ${fmtLb(sb.wh)} lb (${esc(sb.name)})</small>` : ''}</div></div>`;
  }
  $('#tab-dex').innerHTML = html;
}

export function renderAnglers() {
  const list = [...ents.values()].filter((e) => !Number.isNaN(e.rx) && e.name)
    .map((e) => ({ e, d: Math.hypot(e.x - me.x, e.y - me.y) })).sort((a, b) => a.d - b.d).slice(0, 40);
  const actName = ['', 'Waiting', 'Bite!', 'Fighting', 'Crab trap'];
  const actCls = ['', '', 'bite', 'fight', 'bite'];
  let html = `<h3>Within sight · ${ents.size}</h3>`;
  if (!list.length) html += '<div class="empty">Nobody else is in sight. Follow the bright spots on your chart to find a crowd.</div>';
  for (const { e, d } of list) {
    const L = lookFor(e.id, false);
    const vessel = (e.state ?? 0) & 3, act = ((e.state ?? 0) >> 2) & 7;
    const boat = vessel === 3 ? 'Anchored' : vessel === 0 ? 'Skiff' : st.G.boats[vessel].model;
    html += `<div class="ang"><span class="av" style="background:${L.shirt}"></span><b>${esc(e.name)}<small>${esc(boat)}</small></b>${act ? `<span class="act ${actCls[act]}">${actName[act]}</span>` : ''}<span class="num">${Math.round(d)} m</span></div>`;
  }
  html += '<h3>Big catches on the radio</h3>';
  if (!bigCatches.length) html += '<div class="empty">Trophies, record-class fish and Epic or Legendary species show up here.</div>';
  for (const c of bigCatches) {
    const s = st.G.species[c.sp];
    html += `<div class="big-catch">${fishSvg(s.name, { width: 64 })}<div><b style="color:${tierColor(s.rarity)}">${esc(s.name)}</b><small>${esc(c.name)}${c.band === 2 ? ' · record-class' : c.band === 1 ? ' · trophy' : ''}</small></div><span class="num">${fmtLb(c.wh)} lb</span></div>`;
  }
  $('#tab-anglers').innerHTML = html;
}

// ------------------------------------------------------------ modals
export function showModal(html) { $('#modal-card').innerHTML = html; $('#modal').classList.remove('hidden'); }
export function hideModal() { $('#modal').classList.add('hidden'); }
export const modalOpen = () => !$('#modal').classList.contains('hidden');

export function showCatch(c) {
  const { s, wh, band, value, bounty, dexReward, flags } = c;
  const r = st.G.rarities[s.rarity];
  const bandTag = band === 2 ? '<span class="band-tag">Record-class</span>' : band === 1 ? '<span class="band-tag">Trophy</span>' : '';
  const extras = [flags & 1 ? `<span class="chip">${icon(ICON.book)}New in your Fishdex</span>` : null,
    !(flags & 1) && flags & 16 ? `<span class="chip">${icon(ICON.up)}Personal best</span>` : null,
    flags & 2 ? `<span class="chip">${icon(ICON.bird)}Frenzy catch</span>` : null].filter(Boolean).join('');
  const release = s.price == null || flags & 4;
  showModal(`<div class="m-catch" style="--tier:${r.color}">
    <div class="catch-plate"><div class="tags"><span class="rarity-tag">${esc(r.name)}</span>${bandTag}</div>
    <div class="fish-art">${fishSvg(s.name, { width: 300 })}</div></div>
    <h2>${esc(s.name)}</h2>
    <div class="weight">${fmtLb(wh)}<small> lb</small></div>
    ${dexReward ? `<p class="value zone-done">${esc(zoneName(s.zone))} Fishdex complete! <b>+${fmt$(dexReward)}</b></p>` : ''}
    ${release ? `<p class="value release">${icon(ICON.release)}Release only: no legal commercial sale. Released for a <b>${fmt$(bounty)}</b> conservation bounty.</p>`
      : `<p class="value">Worth <b>${fmt$(value)}</b> at $${s.price.toFixed(2)}/lb · in your cooler</p>`}
    <p class="facts">Typical ${s.typical_lo}–${s.typical_hi} lb · IGFA record ${s.record_lb} lb</p>
    ${extras ? `<div class="chips">${extras}</div>` : ''}
    <button class="btn big" data-close disabled>Back to fishing</button></div>`);
  // arm after a beat so the Space held from the fight can't dismiss the card
  st.catchArmedAt = performance.now() + 600;
  setTimeout(() => { const b = $('#modal .m-catch .btn'); if (b) b.disabled = false; }, 600);
}

export function showPick() {
  const b = wallet.box;
  st.picking = true;
  const box = st.G.boxes[b.tier];
  const html = b.cards.map((c, i) => {
    const r = st.G.rarities[c.tier], s = st.G.stats[c.stat];
    return `<button class="ucard" data-pick="${i}" disabled aria-label="${esc(r.name + ' ' + s.name)}">
    <div class="face back"><svg viewBox="0 0 40 40" aria-hidden="true"><path d="M20 5v19a6 6 0 0 1-12 0v-2.5M20 5l-3 3M8 21.5l-2.5 3"/></svg></div>
    <div class="face front" style="--tier:${r.color}"><div class="tier">${esc(r.name)}</div>
    <div class="val">+${(c.boost * 100).toFixed(1)}%</div><div class="name">${esc(s.name)}</div>
    <div class="desc">${esc(s.description)}</div></div></button>`;
  }).join('');
  showModal(`<div class="m-pick"><h2>${esc(box.name)}</h2><p>${st.boxPrice != null ? 'Paid ' + fmt$(st.boxPrice) + ' · ' : ''}Choose one upgrade to keep</p>
    <div class="cards">${html}</div></div>`);
  st.boxPrice = null;
  const els = [...document.querySelectorAll('.ucard')];
  els.forEach((el, i) => setTimeout(() => { el.classList.add('flip'); el.disabled = false; }, 300 + i * 380));
}

export function showBoat(level) {
  const b = st.G.boats[level];
  const zone = st.G.zones.find((z) => z.boat_level === level);
  showModal(`<div class="m-boat"><div class="boat-plate big">${boatSvg(level, { width: 300, hull: lookFor(me.id, true)[level === 1 ? 'bay' : 'big'] })}</div>
    <h2>${esc(b.model)}</h2>
    <p>${b.length_ft}' ${esc(b.name.toLowerCase())} · cooler holds ${b.cooler} · <b>${esc(zone.name)}</b> water is open</p>
    <p>Your new hull is rigged at every Reef Market. Press ${TOUCH ? 'the anchor button' : kb('E')} inside any Reef Atoll to anchor and auto-sell your cooler.</p>
    <button class="btn big" data-close>Let’s go</button></div>`);
}


// ------------------------------------------------------------ side panel + top bar
export function initShop() {
$('#modal').addEventListener('click', (e) => {
  const t = e.target;
  if (t.closest('[data-reload]')) return location.reload();
  const pick = t.closest('[data-pick]');
  if (pick) { if (!pick.disabled) send(new W(C.PICK).u8(+pick.dataset.pick)); return; }
  if (st.picking) return;
  if (t.closest('[data-close]:not([disabled])') || (t.id === 'modal' && !$('#modal .m-catch'))) hideModal();
});
  $('#side').addEventListener('click', (e) => {
  const tab = e.target.closest('[data-tab]');
  if (tab) showTab(tab.dataset.tab);
  const boat = e.target.closest('[data-boat]');
  if (boat) shopAction(() => send(new W(C.BUY_BOAT).u8(+boat.dataset.boat)));
  const box = e.target.closest('[data-box]');
  if (box) shopAction(() => send(new W(C.OPEN_BOX).u8(+box.dataset.box)));
});
  $('#sell').addEventListener('click', () => shopAction(() => send(new W(C.SELL))));
}

export function showTab(name) {
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + name));
  if (name === 'dex') renderDex();
  if (name === 'anglers') renderAnglers();
}
export function shopAction(fn) {
  if (st.fight || (st.fishing && st.fishing.phase !== 'waiting')) return toast('Land your fish first');
  if (!marketInfo().here) { const ti = marketInfo(); return toast(`Sail to a Reef Market first. ${ti.name} is ${Math.round(ti.d)} units ${ti.north ? 'north' : 'south'}`); }
  fn();
}
