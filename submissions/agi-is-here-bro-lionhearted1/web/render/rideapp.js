// Surge: a ride booking app on the HypePad (a parody ride-hailing app). It plugs into a Hud (render/hud.js) from the
// outside, so hud.js stays as it is: it adds a RIDE tab and draws the app in the pad's body when that tab is on.
//
//   const surge = installRideApp(hud, {
//     plan:  () => cityPlan,                  // the CityScene's plan (cityplan.js)
//     me:    () => ({ x, y }),                // where the player stands (world units)
//     rank:  () => 0..4,                      // picks the car / aircraft class shown
//     ride:  () => myRide | null,             // the player's ride in progress (same object RideLayer draws), for the trip screen
//     places:() => [{ name, x, y, tag }],     // quick destinations, e.g. Demo Day first (tag 'LIVE'), then the venues
//     quote: (mode, to) => ({ fare, surge }), // optional: the server's price. Without it the app shows no price
//     vehicles: () => [{ type, mode: 'drive' | 'fly', name, fare }],   // optional: every vehicle for hire with its own fare ($);
//             replaces the one-class-by-rank choice (rank and quote are then unused); cars still need a main-road pickup
//     base: 'assets/',                        // where vehicles.png/json live (thumbnails in the vehicle list)
//   });
//   surge.on('book', ({ mode, type, to, fare }) => ...)   (fare only with `vehicles`)
//     to = dropPoint(plan, spot, mode): send { mode, to } to the server, start the ride on its yes
//   surge.on('map', () => ...)                      open the full map's drop-off picker (minimap pick), if the game wants a bigger map
// The app has its own map (minimap.js drawArea): tap it to drop a pin, drag to pan, +/- or the wheel to zoom. During the
// ride it follows the car along the route. The corner minimap and the full map are not touched.
//   surge.setDrop({ x, y, name })                   a spot picked on the map becomes the destination
//   hud.open('ride')                                opens the pad on the app
// The app only shows and reports; prices, who may ride and where the ride ends are the game's call.
import { dropPoint, onMainRoad, vehicleFor, rideReady, rideState, rideTimes, roadPath } from './rides.js';
import { Minimap } from './minimap.js';
import { sfx } from './sfx.js';

const CLASS = { drive: ['Surge Pool', 'SurgeX', 'Surge Comfort', 'Surge Black', 'Surge Black'], fly: ['Surge Drone', 'Surge Air', 'Surge Air', 'Surge Jet', 'Surge Jet'] };
const DRIVERS = ['Chad, ex-founder', 'Priya, between rounds', 'Kevin, pivoting', 'Gary the robotaxi', 'Moe, 3 side hustles', 'Dana, angel investor', 'Raj, stealth mode', 'Tess, ex-FAANG'];
const LINES = {
  arrive: ['Your driver is waiting for a gap in traffic.', 'Your driver is pivoting to your location.'],
  board: ['Hop in. Seatbelt, then synergy.'],
  drive: ['Disrupting the commute.', 'Your driver has thoughts about your pitch deck.', 'Taking the scenic route to product-market fit.'],
  exit: ["You've arrived. Rate your ride in your head."],
};
const hash = s => { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const secs = s => s >= 60 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${Math.max(0, Math.round(s))} s`;

const CSS = `
.sg{display:flex;flex-direction:column;gap:6px;font:16px KenneyPixel;color:#c0cbdc}
.sg-top{display:flex;align-items:center;gap:8px;padding:4px 8px;background:#262b44;border:2px solid #3f2631;box-shadow:inset 0 0 0 1px #52607c}
.sg-logo{font:32px KenneyPixel;line-height:24px;color:#fdbe53;text-shadow:2px 2px 0 #3f2631;letter-spacing:1px}
.sg-tag{color:#8b9bb4;line-height:14px} .sg-x{margin-left:auto;padding:2px 6px;background:#c34b35;border:2px solid #3f2631;color:#fff;font:16px KenneyMini}
.sg-h{font:16px KenneyMini;color:#fff;margin:2px 0 0}
.sg-dest{display:flex;align-items:center;gap:8px;padding:6px;background:#262b44;border:2px solid #3f2631}
.sg-dest .pin{width:10px;height:10px;background:#c34b35;border:2px solid #3f2631;border-radius:50% 50% 50% 0;transform:rotate(-45deg);flex:none}
.sg-dest .nm{flex:1;color:#fff;font-family:KenneyMini} .sg-dest .nm i{font-style:normal;color:#8b9bb4;font-family:KenneyPixel}
.sg-places{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:4px}
.sg-place{display:flex;align-items:center;gap:6px;height:28px;padding:0 6px;background:#3d5782;border:2px solid #3f2631;color:#c0cbdc;cursor:pointer;font:16px KenneyPixel;text-align:left}
.sg-place:hover{background:#4f749c} .sg-place.on{background:#fdbe53;color:#3f2631} .sg-place b{font-weight:normal;padding:0 3px;background:#c34b35;color:#fff;font-size:12px}
.sg-opts{display:grid;grid-template-columns:1fr 1fr;gap:6px} .sg-fleet{max-height:220px;overflow-y:scroll;padding-right:4px;scrollbar-width:auto;scrollbar-color:#fdbe53 #1d2b3a} .sg-fleet::-webkit-scrollbar{width:10px} .sg-fleet::-webkit-scrollbar-thumb{background:#fdbe53;border:2px solid #3f2631} .sg-fleet::-webkit-scrollbar-track{background:#1d2b3a}
.sg-fleet .sg-opt .car{width:48px;height:30px;background-size:48px 30px}
.sg-opt{display:flex;align-items:center;gap:8px;padding:6px;background:#262b44;border:2px solid #3f2631;box-shadow:inset 0 0 0 1px #52607c;cursor:pointer;text-align:left;color:#c0cbdc;font:16px KenneyPixel}
.sg-opt.on{box-shadow:inset 0 0 0 2px #fdbe53} .sg-opt:disabled{opacity:.5;cursor:default}
.sg-opt .car{flex:none;width:40px;height:24px;image-rendering:pixelated;background-size:40px 24px}
.sg-opt .t{display:flex;flex-direction:column;line-height:14px} .sg-opt .t b{font:16px KenneyMini;color:#fff;font-weight:normal}
.sg-opt .p{margin-left:auto;text-align:right;line-height:14px} .sg-opt .p b{color:#fdbe53;font:16px KenneyMini;font-weight:normal}
.sg-surge{display:inline-block;padding:0 3px;background:#e38628;color:#3f2631}
.sg-book{height:36px;background:#479f4a;border:2px solid #3f2631;box-shadow:inset 0 -3px 0 #3d5782;color:#fff;font:16px KenneyMini;cursor:pointer}
.sg-book:disabled{background:#52607c;cursor:default;color:#c0cbdc}
.sg-note{color:#8b9bb4;line-height:14px}
.sg-trip{display:flex;flex-direction:column;gap:6px;padding:8px;background:#262b44;border:2px solid #3f2631;box-shadow:inset 0 0 0 1px #52607c}
.sg-trip .big{font:16px KenneyMini;color:#fff} .sg-trip .row{display:flex;align-items:center;gap:8px}
.sg-bar{height:8px;background:#1d2b3a;border:2px solid #3f2631} .sg-bar i{display:block;height:100%;background:#fdbe53}
.sg-face{flex:none;width:32px;height:32px;background:#3d5782;border:2px solid #3f2631;color:#fdbe53;font:16px KenneyMini;display:flex;align-items:center;justify-content:center}
.sg-stars{color:#fdbe53}
.sg-mapwrap{position:relative;height:230px;flex:none;border:2px solid #3f2631;background:#4a5773}
.sg-map{display:block;width:100%;height:100%;cursor:crosshair;touch-action:none}
.sg-zoom{position:absolute;right:6px;top:6px;display:flex;flex-direction:column;gap:4px}
.sg-zoom button{width:28px;height:28px;padding:0;background:#262b44;border:2px solid #3f2631;box-shadow:inset 0 0 0 1px #52607c;color:#fdbe53;font:16px KenneyMini;cursor:pointer}
.sg-hint{position:absolute;left:6px;top:6px;padding:1px 6px;background:rgba(38,43,68,.9);border:2px solid #3f2631;color:#c0cbdc;font:16px KenneyPixel;pointer-events:none}
@media (max-width:620px){.hc-pad .hc-tabs{overflow-x:auto;scrollbar-width:none}.hc-pad .hc-tabs .hc-tab{flex:none;padding:0 8px}   /* 7 tabs: scroll the row on phones so RIDE stays reachable */
  .sg-places{grid-template-columns:1fr 1fr}.sg-opts{grid-template-columns:1fr}.sg-mapwrap{height:190px}}
`;

/** A small side-on car or plane in the shared palette (pixels on a canvas, flat colours, dark outline). */
function iconUrl(kind, body) {
  const c = document.createElement('canvas'); c.width = 20; c.height = 12; const g = c.getContext('2d');
  const px = (x, y, w, h, col) => { g.fillStyle = col; g.fillRect(x, y, w, h); };
  if (kind === 'fly') {
    px(2, 4, 16, 4, '#3f2631'); px(3, 5, 14, 2, body); px(7, 1, 4, 10, '#3f2631'); px(8, 2, 2, 8, body); px(1, 2, 3, 4, '#3f2631'); px(2, 3, 1, 2, body);
    px(14, 5, 2, 1, '#c0cbdc'); px(17, 5, 2, 2, '#3f2631');
  } else {
    px(4, 1, 11, 5, '#3f2631'); px(5, 2, 9, 4, body); px(6, 2, 3, 3, '#c0cbdc'); px(10, 2, 3, 3, '#c0cbdc');
    px(1, 5, 18, 5, '#3f2631'); px(2, 6, 16, 3, body); px(2, 6, 16, 1, '#fdbe53'); px(17, 7, 1, 1, '#fdbe53');
    px(3, 8, 4, 4, '#3f2631'); px(13, 8, 4, 4, '#3f2631'); px(4, 9, 2, 2, '#8b9bb4'); px(14, 9, 2, 2, '#8b9bb4');
  }
  return c.toDataURL();
}

/** Side-view thumbnails of every vehicle (data URLs, 48 x 30), from the vehicles atlas. */
function vehicleThumbs(base) {
  const out = {}, img = new Image();
  const ready = fetch(base + 'vehicles.json').then(r => r.json()).then(j => new Promise(res => { img.onload = () => res(j.frames); img.src = base + 'vehicles.png'; })).then(frames => {
    for (const [k, f] of Object.entries(frames)) {
      const m = k.match(/^(.+)_(?:right_0|a2_0)$/); if (!m) continue;
      const { x, y, w, h } = f.frame, c = document.createElement('canvas'), z = Math.min(48 / w, 30 / h); c.width = 48; c.height = 30;
      const g = c.getContext('2d'); g.imageSmoothingEnabled = false; g.drawImage(img, x, y, w, h, Math.round((48 - w * z) / 2), Math.round((30 - h * z) / 2), Math.round(w * z), Math.round(h * z));
      out[m[1]] = c.toDataURL();
    }
  }).catch(() => {});
  return { out, ready };
}

export function installRideApp(hud, opts = {}) {
  if (!document.getElementById('sg-css')) { const st = document.createElement('style'); st.id = 'sg-css'; st.textContent = CSS; document.head.appendChild(st); }
  const ls = {}, app = { mode: 'drive', dest: null, picked: null };
  app.on = (ev, fn) => ((ls[ev] ||= []).push(fn), app);
  const emit = (ev, d) => (ls[ev] || []).forEach(f => f(d));
  const icons = { tab: iconUrl('drive', '#c34b35'), drive: iconUrl('drive', '#c34b35'), fly: iconUrl('fly', '#c0cbdc') };
  const thumbs = opts.vehicles ? vehicleThumbs(opts.base || 'assets/') : null; thumbs?.ready.then(() => hud.render());

  const tabs = hud.pad.querySelector('.hc-tabs'), tab = document.createElement('button');   // the RIDE tab, after the others
  tab.className = 'hc-tab'; tab.dataset.tab = 'ride'; tab.innerHTML = `<i style="display:inline-block;width:20px;height:12px;background:url(${icons.tab}) 0 0/20px 12px;image-rendering:pixelated"></i>RIDE`;
  tab.onclick = () => { hud.tab = 'ride'; hud.render(); }; tabs.appendChild(tab);
  const open0 = hud.open.bind(hud); hud.open = function (t) { open0(t); if (this.tab === 'ride') tab.scrollIntoView({ block: 'nearest', inline: 'nearest' }); };

  hud.tabs = { ...hud.tabs, ride() {
    if (!this.icons) return;
    // rebuild only when it changed, and keep the list scrolled where it was
    const h = html(); lastKey = key(); if (h === rideHtml && this.body.dataset.tab === 'ride' && this.body.querySelector('[data-sg-slot]')) return;
    const keep = [...this.body.querySelectorAll('.sg-fleet')].map(e => e.scrollTop), top = this.body.dataset.tab === 'ride' ? this.body.scrollTop : 0;
    rideHtml = h; this.body.dataset.tab = 'ride'; this.lastHtml = null; this.body.innerHTML = h;
    const slot = this.body.querySelector('[data-sg-slot]'); if (slot) slot.prepend(mapCv);
    this.body.querySelectorAll('.sg-fleet').forEach((e, i) => { e.scrollTop = keep[i] || 0; }); this.body.scrollTop = top;
  } };
  let rideHtml = null;

  const plan = () => opts.plan && opts.plan(), me = () => (opts.me && opts.me()) || { x: 0, y: 0 }, rank = () => (opts.rank && opts.rank()) || 0;
  const places = () => (opts.places && opts.places()) || [];
  const clock = () => opts.clock?.() ?? Date.now() / 1000;
  const carOk = () => { const p = plan(), m = me(); return !!(p && onMainRoad(p, m.x, m.y)); };
  const fleet = () => (opts.vehicles && opts.vehicles()) || null;
  const pick = () => { const v = fleet(); if (!v || !v.length) return null; const ok = x => x.mode === 'fly' || carOk();
    let cur = v.find(x => x.type === app.veh); if (!cur || !ok(cur)) cur = v.find(ok) || v[0]; app.veh = cur.type; app.mode = cur.mode; return cur; };
  const target = mode => { const p = plan(); return p && app.dest ? dropPoint(p, app.dest, mode) : null; };

  function tripHtml(r) {
    if (!rideReady(r)) return '<div class="sg-trip"><div class="big">Preparing your ride…</div></div>';
    const t = clock(), st = rideState(r, t), tm = rideTimes(r), fly = r.mode === 'fly', who = DRIVERS[hash(r.startAt) % DRIVERS.length];
    const stars = (4.7 + (hash(r.id + 'r') % 30) / 100).toFixed(2), name = fleet()?.find(v => v.type === r.type)?.name || (fly ? CLASS.fly[Math.min(4, r.rank | 0)] : CLASS.drive[Math.min(4, r.rank | 0)]);
    const ph = st.phase, k = /arrive|open$/.test(ph) ? 'arrive' : /board|close$/.test(ph) ? 'board' : /drive|takeoff|cruise|land/.test(ph) ? 'drive' : 'exit';
    if (app.phase && app.phase !== k && app.rideId === r.id) sfx.play(k === 'board' ? 'select' : k === 'exit' ? 'notify' : 'cursor', { gap: 500 });   // hop in, you're here
    app.phase = k; app.rideId = r.id;
    const line = LINES[k][hash(r.startAt + k) % LINES[k].length].replace('driver', fly ? 'pilot' : 'driver');
    const big = k === 'arrive' ? `${fly ? 'Pilot' : 'Driver'} arrives in ${secs(tm.pickup - t)}` : k === 'exit' ? "You're here" : `Drop-off in ${secs(tm.dropoff - t)}`;
    const pct = Math.round(100 * Math.min(1, Math.max(0, (t - r.startAt) / Math.max(1, tm.dropoff - r.startAt))));
    const to = r.path && r.path[r.path.length - 1], dn = to && nearPlace(to);
    return `<div class="sg-trip"><div class="big">${big}</div><div class="sg-bar"><i style="width:${pct}%"></i></div>
      <div class="row"><div class="sg-face">${esc(who[0])}</div><div style="flex:1;line-height:14px"><span style="color:#fff">${esc(who)}</span><br><span class="sg-stars">${stars}</span> &middot; ${esc(name)} &middot; ${esc(String(r.type).replace(/_/g, ' '))}</div></div>
      <div class="sg-note">${esc(line)}</div>${dn ? `<div class="sg-note">Drop-off: ${esc(dn)}</div>` : ''}</div>`;
  }
  function nearPlace(p) { let best = null, bd = 1e9; for (const q of places()) { const d = Math.hypot(q.x - p.x, q.y - p.y); if (d < bd) { bd = d; best = q; } } return best && bd < 400 ? best.name : app.dest && app.dest.name; }

  function optHtml(mode) {
    const r = rank(), off = mode === 'drive' && !carOk(), type = vehicleFor(mode, r), to = target(mode), q = to && opts.quote ? opts.quote(mode, to) : null;
    const price = q && q.fare != null ? `<b>$${Math.round(q.fare).toLocaleString('en-US')}</b>${q.surge > 1.05 ? `<br><span class="sg-surge">${q.surge.toFixed(1)}x</span>` : ''}` : '';
    return `<button class="sg-opt${app.mode === mode ? ' on' : ''}" data-sg-mode="${mode}"${off ? ' disabled' : ''}>
      <span class="car" style="background-image:url(${icons[mode]})"></span><span class="t"><b>${CLASS[mode][Math.min(4, r)]}</b>${off ? 'Pickup on a main road only' : mode === 'fly' ? 'From anywhere' : esc(type.replace(/_/g, ' '))}</span><span class="p">${price}</span></button>`;
  }
  function vehHtml(v) {
    const off = v.mode === 'drive' && !carOk(), img = thumbs?.out[v.type] || icons[v.mode];
    return `<button class="sg-opt${app.veh === v.type ? ' on' : ''}" data-sg-veh="${esc(v.type)}"${off ? ' disabled' : ''}>
      <span class="car" style="background-image:url(${img})"></span><span class="t"><b>${esc(v.name)}</b>${off ? 'Pickup on a main road only' : v.mode === 'fly' ? 'Flies from anywhere' : 'Car'}</span><span class="p"><b>$${Math.round(v.fare || 0).toLocaleString('en-US')}</b></span></button>`;
  }
  const bigMap = () => ls.map && ls.map.length ? '<button class="sg-place" data-sg-map>BIG MAP</button>' : '';
  const mapHtml = hint => `<div class="sg-mapwrap" data-sg-slot><div class="sg-zoom"><button data-sg-zoom="in" title="Zoom in">+</button><button data-sg-zoom="out" title="Zoom out">-</button><button data-sg-zoom="fit" title="Show the whole trip">o</button></div>${hint ? `<div class="sg-hint">${hint}</div>` : ''}</div>`;
  function html() {
    const r = opts.ride && opts.ride();
    const head = `<div class="sg-top"><span class="sg-logo">SURGE</span><span class="sg-tag">Rides priced by vibes.<br>Now with 0% chance of being on time.</span></div>`;
    if (r) return `<div class="sg">${head}${mapHtml('')}${tripHtml(r)}</div>`;
    const veh = pick();
    if (!veh && app.mode === 'drive' && !carOk()) app.mode = 'fly';
    const to = target(app.mode), ps = places();
    const dest = to ? `<div class="sg-dest"><span class="pin"></span><span class="nm">${esc(to.name || 'Picked spot')}${to.venue ? (app.mode === 'fly' ? ' <i>(lands on the plaza)</i>' : ' <i>(drop-off bay)</i>') : to.snapped ? ' <i>(nearest curb)</i>' : ''}</span>${bigMap()}</div>`
      : `<div class="sg-dest"><span class="pin"></span><span class="nm"><i>Tap the map or pick a place below</i></span>${bigMap()}</div>`;
    return `<div class="sg">${head}<div class="sg-h">Where to?</div>${mapHtml(to ? 'Tap to move the pin' : 'Tap the map to drop a pin')}${dest}
      <div class="sg-places">${ps.map((p, i) => `<button class="sg-place${app.dest && app.dest.x === p.x && app.dest.y === p.y ? ' on' : ''}" data-sg-to="${i}">${p.tag ? `<b>${esc(p.tag)}</b>` : ''}${esc(p.name)}</button>`).join('')}</div>
      <div class="sg-h">Ride</div><div class="sg-opts${veh ? ' sg-fleet' : ''}">${veh ? fleet().map(vehHtml).join('') : optHtml('drive') + optHtml('fly')}</div>
      <button class="sg-book" data-sg-book${to ? '' : ' disabled'}>${to ? `BOOK ${(veh ? veh.name : CLASS[app.mode][Math.min(4, rank())]).toUpperCase()}${veh ? ` - $${Math.round(veh.fare || 0).toLocaleString('en-US')}` : ''}` : 'PICK A DROP-OFF'}</button>
      ${carOk() ? '' : '<div class="sg-note">Cars pick you up on a main road (the big avenues). Flights pick you up anywhere.</div>'}</div>`;
  }

  hud.body.addEventListener('click', e => {
    if (hud.tab !== 'ride') return;
    const b = e.target.closest('[data-sg-to],[data-sg-mode],[data-sg-veh],[data-sg-map],[data-sg-book],[data-sg-zoom]'); if (!b || b.disabled) return;
    if (b.dataset.sgZoom) return zoom(b.dataset.sgZoom);
    if (b.dataset.sgTo != null) { const p = places()[+b.dataset.sgTo]; app.dest = p && { x: p.x, y: p.y, name: p.name }; app.tapped = null; app.view = null; }
    else if (b.dataset.sgMode) { app.mode = b.dataset.sgMode; app.view = null; }
    else if (b.dataset.sgVeh) { app.veh = b.dataset.sgVeh; app.mode = fleet().find(v => v.type === app.veh).mode; app.view = null; }
    else if (b.hasAttribute('data-sg-map')) return emit('map', {});
    else if (b.hasAttribute('data-sg-book')) { const to = target(app.mode); if (!to) return; const v = pick(); emit('book', v ? { mode: v.mode, type: v.type, to, fare: v.fare } : { mode: app.mode, type: vehicleFor(app.mode, rank()), to }); }
    hud.render();
  });

  // ---- the app's map: tap to drop a pin, drag to pan, wheel or +/- to zoom; follows the car during the ride ----
  const mapCv = document.createElement('canvas'); mapCv.className = 'sg-map'; let mm = null, routeKey = '', routeCache = null, drag = null;
  const W = 400 * 25;
  const curView = () => mm && mm.areaView ? { x: mm.areaView.x, y: mm.areaView.y, span: mm.areaView.span } : null;
  function zoom(how) {
    if (how === 'fit') { app.view = null; return; }
    const v = curView(); if (!v) return; const f = how === 'in' ? 0.6 : 1 / 0.6; app.view = { ...v, span: Math.max(500, Math.min(W, v.span * f)) };
  }
  mapCv.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, v: curView(), moved: false }; try { mapCv.setPointerCapture(e.pointerId); } catch (_) {} });
  mapCv.addEventListener('pointermove', e => { if (!drag || !drag.v) return; const dx = e.clientX - drag.x, dy = e.clientY - drag.y; if (Math.abs(dx) + Math.abs(dy) > 6) drag.moved = true;
    if (drag.moved) { const sc = mm.areaView.w / drag.v.span; app.view = { ...drag.v, x: drag.v.x - dx / sc, y: drag.v.y - dy / sc }; } });
  mapCv.addEventListener('pointerup', e => { const d = drag; drag = null; if (!d || d.moved || !mm || (opts.ride && opts.ride())) return;
    const r = mapCv.getBoundingClientRect(), dpr = mapCv.width / (r.width || 1), w = mm.areaWorld((e.clientX - r.left) * dpr, (e.clientY - r.top) * dpr); if (!w) return;
    app.dest = { x: w.x, y: w.y, name: '' }; app.tapped = w; app.view = null; sfx.play('pin'); hud.render(); });   // then fit the trip, so the pin and route show
  mapCv.addEventListener('wheel', e => { e.preventDefault(); e.stopPropagation(); zoom(e.deltaY < 0 ? 'in' : 'out'); }, { passive: false });
  function mapState() {
    const t = clock(), r = opts.ride && opts.ride(), live = places().find(p => p.tag === 'LIVE'), hotspot = live && { x: live.x, y: live.y };
    if (r) { const vehicle = rideReady(r) ? rideState(r, t).vehicle : r.from, end = r.path[r.path.length - 1];
      return { view: app.view, mode: r.mode, route: r.mode === 'fly' ? [r.from, end] : [r.from, ...r.path], pin: end, car: { ...vehicle, fly: r.mode === 'fly' }, hotspot, t }; }
    const m = me(), to = target(app.mode), p = plan();
    let route = null;
    if (to && p) { const k = [app.mode, Math.round(m.x / 25), Math.round(m.y / 25), Math.round(to.x), Math.round(to.y)].join();
      if (k !== routeKey) { routeKey = k; routeCache = app.mode === 'drive' && carOk() ? [m, ...roadPath(p, m, to), to] : [m, to]; } route = routeCache; }
    return { view: app.view || (to ? null : { x: m.x, y: m.y, span: 4500 }), me: m, mode: app.mode, route, pin: to, tapped: app.tapped, hotspot, t };
  }
  const drawMap = () => { if (!mapCv.isConnected || !hud.isOpen || hud.tab !== 'ride') return; const p = plan(); if (!p) return;
    if (!mm || mm.plan !== p) mm = new Minimap(p, mapCv); mm.drawArea({ ...mapState(), font: 'KenneyPixel' }); };

  // Keep the trip screen live (ETA, progress) and redraw when a ride starts or ends, without touching hud.js's loops.
  let lastKey = '';
  const key = () => { const r = opts.ride && opts.ride(); return r ? 'r' + r.startAt + ':' + rideReady(r) + ':' + Math.floor(clock() * 2) : 'n' + carOk(); };
  const loop = () => { if (hud.isOpen && hud.tab === 'ride' && key() !== lastKey && !drag) hud.render(); drawMap(); requestAnimationFrame(loop); }; requestAnimationFrame(loop);

  app.setDrop = d => { if (d) sfx.play('pin'); app.dest = d ? { x: d.x, y: d.y, name: d.name } : null; app.tapped = d && { x: d.x, y: d.y }; app.view = null; if (d && d.mode) app.mode = d.mode; if (hud.tab === 'ride') hud.render(); };
  app.icons = icons;
  return app;
}
