// WebSocket framing + binary decode/encode for the core contract and the
// fishing extensions (docs/PROTOCOL.md). Archipelago notes: the Big Frenzy
// comes from core S_HOTSPOT alone (there is no S_WORLD density broadcast),
// S_RESULT credits the crab-trap reward to the displayed cash (the server
// sends no S_WALLET on USE), and S_WALLET authoritatively resyncs the rest.
import { FightSim } from '../sim.js';
import { C, S, F, TRAP, REJECT, STYLE_TITLE, st, me, wallet, ents, pb, serverBest, bigCatches, LOOKS, esc, fmt$, tierColor, fmtLb, send, zoneName, $, enc, dec } from './state.js';
import { toast, sys, pushFeed, renderHUD } from './hud.js';
import { showCatch, showPick, showBoat, hideModal, showModal, renderDex } from './shop.js';
import { addFx } from './render_world.js';
import { truncateUtf8 } from './utf8.js';


export class W {
  constructor(op) { this.b = []; this.op = op; }
  u8(v) { this.b.push(v & 255); return this; }
  u16(v) { this.b.push(v & 255, (v >> 8) & 255); return this; }
  u32(v) { this.b.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255); return this; }
  f32(v) { const a = new Uint8Array(new Float32Array([v]).buffer); this.b.push(...a); return this; }
  str(s) { const a = truncateUtf8(enc.encode(s), 255); this.b.push(a.length, ...a); return this; }
  bytes() { const n = this.b.length + 1; return new Uint8Array([n & 255, n >> 8, this.op, ...this.b]); }
}
export class R {
  constructor(dv, p, end) { this.dv = dv; this.p = p; this.end = end; }
  u8() { return this.dv.getUint8(this.p++); }
  i8() { return this.dv.getInt8(this.p++); }
  u16() { const v = this.dv.getUint16(this.p, true); this.p += 2; return v; }
  u32() { const v = this.dv.getUint32(this.p, true); this.p += 4; return v; }
  u64() { const lo = this.dv.getUint32(this.p, true), hi = this.dv.getUint32(this.p + 4, true); this.p += 8; return hi * 4294967296 + lo; }
  f32() { const v = this.dv.getFloat32(this.p, true); this.p += 4; return v; }
  f64() { const v = this.dv.getFloat64(this.p, true); this.p += 8; return v; }
  str() { const n = this.u8(); const s = dec.decode(new Uint8Array(this.dv.buffer, this.dv.byteOffset + this.p, n)); this.p += n; return s; }
}
export function connect(name) {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  st.ws = new WebSocket(`${proto}://${location.host}/ws`);
  st.ws.binaryType = 'arraybuffer';
  st.ws.onopen = () => send(new W(C.HELLO).str(name));
  st.ws.onmessage = (ev) => onBytes(new Uint8Array(ev.data));
  st.ws.onclose = () => {
    showModal(`<div class="m-gone"><h2>Lost the connection</h2><p>The server closed the line. Reload to jump back in.</p><button class="btn big" data-reload>Reload</button></div>`);
  };
  $('#join').classList.add('hidden');
  $('#keys').classList.remove('hidden');
  setTimeout(() => $('#keys').classList.add('hidden'), 45000);
}

export function onBytes(chunk) {
  const buf = new Uint8Array(st.rx.length + chunk.length);
  buf.set(st.rx); buf.set(chunk, st.rx.length);
  const dv = new DataView(buf.buffer);
  let p = 0;
  while (buf.length - p >= 2) {
    const len = dv.getUint16(p, true);
    if (buf.length - p - 2 < len) break;
    const op = buf[p + 2];
    try { handle(op, new R(dv, p + 3, p + 2 + len)); } catch (e) { console.error('bad packet', op, e); }
    p += 2 + len;
  }
  st.rx = buf.slice(p);
}

export function handle(op, r) {
  switch (op) {
    case S.WELCOME: {
      me.id = r.u32(); me.tick = r.u32(); me.x = me.rx = r.f32(); me.y = me.ry = r.f32(); me.name = r.str();
      sys(`You’re on the air as <b>${esc(me.name)}</b>. Sail the archipelago and click the water to cast.`);
      break;
    }
    case S.STATE: {
      const tick = r.u32(); const n = r.u16();
      for (let i = 0; i < n; i++) {
        const id = r.u32(), x = r.f32(), y = r.f32(), st = r.u8();
        let e = ents.get(id);
        if (!e) { e = { id, x, y, rx: x, ry: y, name: '', hx: 1, hy: 0, spd: 0, bdx: 0, bdy: 0 }; ents.set(id, e); }
        if (Number.isNaN(e.rx)) { e.rx = x; e.ry = y; }
        const dx = x - e.x, dy = y - e.y;
        if (dx * dx + dy * dy > 0.01) { const l = Math.hypot(dx, dy); e.hx = dx / l; e.hy = dy / l; }
        e.x = x; e.y = y; e.state = st; e.tick = tick;
      }
      break;
    }
    case S.LEAVE: { r.u32(); const n = r.u16(); for (let i = 0; i < n; i++) { const id = r.u32(); ents.delete(id); LOOKS.delete(id); } break; }
    case S.INFO: {
      const id = r.u32(), name = r.str();
      let e = ents.get(id);
      if (!e) { e = { id, x: 0, y: 0, rx: NaN, ry: NaN, hx: 1, hy: 0, spd: 0, bdx: 0, bdy: 0 }; ents.set(id, e); }
      e.name = name;
      break;
    }
    case S.BOBBERS: {
      r.u32(); const n = r.u16();
      for (let i = 0; i < n; i++) {
        const id = r.u32(), bdx = r.i8(), bdy = r.i8();
        const e = ents.get(id);
        if (e) { e.bdx = bdx; e.bdy = bdy; }
      }
      break;
    }
    case S.RESULT: {
      r.u32(); const outcome = r.u16(); r.u64();
      const reward = st.core?.use?.outcomes?.[outcome]?.reward ?? [1, 5, 25, 100, 1000, 10000][outcome] ?? 0;
      wallet.cents += reward; // no S_WALLET on USE: cash moves on S_RESULT, S_WALLET resyncs later
      const found = TRAP[outcome] || 'something';
      toast(`Crab trap: caught ${found} (+${fmt$(reward)})`);
      renderHUD();
      break;
    }
    case S.HOTSPOT: {
      const tick = r.u32(), x = r.f32(), y = r.f32(), rad = r.f32();
      const moved = st.hotspot && Math.hypot(x - st.hotspot.x, y - st.hotspot.y) > 1;
      st.hotspot = { x, y, r: rad, tick };
      if (moved) toast('The Big Frenzy moved! Follow the gold ring on your chart.');
      break;
    }
    case S.TICK_END: {
      me.tick = r.u32(); r.u32();
      const x = r.f32(), y = r.f32();
      const dx = x - me.x, dy = y - me.y;
      if (dx * dx + dy * dy > 0.01) { const l = Math.hypot(dx, dy); me.hx = dx / l; me.hy = dy / l; }
      me.x = x; me.y = y; me.state = r.u8();
      me.layer = r.p < r.end ? r.u8() : 0; // core terrain layer (0 on foot, 1 skiff, 2 bay boat, 3 offshore boat)
      break;
    }
    case S.FISH: onFish(r); break;
    case S.WALLET: onWallet(r); break;
    case S.CHAT: {
      const from = r.u32(), text = r.str();
      const e = from === me.id ? me : ents.get(from);
      const name = from === me.id ? me.name : (e && e.name) || 'someone';
      if (e) { e.chat = text; e.chatUntil = performance.now() + 6000; }
      const d = document.createElement('div');
      d.className = 'msg chat' + (from === me.id ? ' mine' : '');
      d.innerHTML = `<b>${esc(name)}</b> ${esc(text)}`;
      pushFeed(d);
      break;
    }
    case S.FEED: onFeed(r); break;
    case S.REJECT: {
      const rop = r.u8(), reason = r.u8();
      if (rop === C.CAST) st.fishing = null;
      if (rop === C.FIGHT_END || rop === C.HOOK) endFishing();
      toast(REJECT[reason] || 'Not allowed');
      break;
    }
  }
}
export function onFish(r) {
  const t = r.u8();
  const now = performance.now();
  if (t === F.CAST_OK) {
    const bx = r.f32(), by = r.f32(), zone = r.u8(), frenzy = r.u8();
    const from = st.fishing && st.fishing.from ? st.fishing : { from: [me.x, me.y], at: now };
    st.fishing = { phase: 'waiting', bx, by, zone, frenzy, splash: 0, from: from.from, at: from.at };
    setTimeout(() => addFx({ kind: 'splash', x: bx, y: by, big: 0.6 }), Math.max(0, 320 - (now - from.at)));
    if (frenzy) toast('You cast into the frenzy. Bites come faster here.');
  } else if (t === F.NIBBLE) {
    if (st.fishing) { st.fishing.splash = now; addFx({ kind: 'ring', x: st.fishing.bx, y: st.fishing.by }); }
  } else if (t === F.BITE) {
    const w = r.u16();
    if (st.fishing) { st.fishing.phase = 'biting'; st.fishing.splash = now; st.fishing.until = now + w; addFx({ kind: 'splash', x: st.fishing.bx, y: st.fishing.by, big: 1 }); }
  } else if (t === F.FIGHT) {
    const seed = r.u32(), style = r.u8();
    const p = { h: r.f64(), fill: r.f64(), drain: r.f64(), sc: r.f64(), rs: r.f64(), style, max_ticks: 0 };
    p.max_ticks = r.u16();
    st.fight = { sim: new FightSim(seed, p), p, start: now, ticks: 0, pressed: st.keys.has(' ') || st.mouseDown, lastPressed: false, toggles: [], done: null };
    if (st.fishing) st.fishing.phase = 'fighting';
    $('#fight-title').textContent = STYLE_TITLE[style] || 'Fish on!';
    $('#fight').classList.remove('hidden');
  } else if (t === F.CAUGHT) {
    const sp = r.u16(), wh = r.u32(), band = r.u8(), value = r.u64(), bounty = r.u64(), dexReward = r.u64(), flags = r.u8();
    const s = st.G.species[sp];
    const p = pb.get(sp) || { wh: 0, n: 0 };
    p.n++; if (wh > p.wh) p.wh = wh; pb.set(sp, p);
    if (!(flags & 4)) st.coolerValue += value;
    if (st.fishing) addFx({ kind: 'splash', x: st.fishing.bx, y: st.fishing.by, big: 1.2 });
    endFishing();
    showCatch({ s, wh, band, value, bounty, dexReward, flags });
    if ($('#tab-dex').classList.contains('active')) renderDex();
  } else if (t === F.ESCAPED) {
    const reason = r.u8(), sp = r.u16(); r.u8();
    const s = sp === 0xffff ? null : st.G.species[sp];
    const msg = [
      s ? `The ${s.name} won the fight and snapped the line` : 'The line snapped and it got away',
      s ? `Too slow. The ${s.name} spat the hook.` : 'Too slow. It spat the hook.',
      null,
      s ? `The ${s.name} wore you out` : 'It wore you out',
      'Server rejected that fight (too fast)',
      'Server rejected that fight (too slow)',
    ][reason];
    if (msg) toast(msg);
    endFishing();
  } else if (t === F.SPOOKED) {
    toast('Spooked it. Wait for the bobber to go under.');
    endFishing();
  } else if (t === F.MISSED) {
    toast('Missed it. Hook the moment the bobber goes under.');
    endFishing();
  }
}

export function endFishing() {
  st.fishing = null; st.fight = null;
  $('#fight').classList.add('hidden');
}

export function onWallet(r) { // authoritative cash/cooler/boat sync (also after a crab-trap haul)
  const prevBoat = wallet.boat;
  wallet.cents = r.u64(); wallet.cooler = r.u8(); wallet.cap = r.u8(); wallet.boat = r.u8(); wallet.vessel = r.u8();
  for (let i = 0; i < 3; i++) wallet.bought[i] = r.u16();
  for (let i = 0; i < 3; i++) wallet.sinceEpic[i] = r.u8();
  for (let i = 0; i < 3; i++) wallet.sinceLeg[i] = r.u8();
  for (let i = 0; i < 6; i++) wallet.stats[i] = r.f64();
  wallet.dex = r.u32();
  const hasBox = r.u8();
  wallet.box = null;
  if (hasBox) {
    const tier = r.u8(); const cards = [];
    for (let i = 0; i < 3; i++) cards.push({ stat: r.u8(), tier: r.u8(), boost: r.f64() });
    wallet.box = { tier, cards };
  }
  const kind = r.u8();
  if (kind === 1) {
    const n = r.u16(), total = r.u64();
    toast(`Sold ${n} fish for ${fmt$(total)}`);
    addFx({ kind: 'text', x: me.x, y: me.y, text: '+' + fmt$(total) });
    st.coolerValue = 0;
  }
  if (kind === 2) { const lvl = r.u8(); st.launched = false; if (wallet.seen) showBoat(lvl); }
  if (kind === 3) { r.u8(); st.boxPrice = r.u64(); }
  if (kind === 4) {
    const statIdx = r.u8(), boost = r.f64();
    toast(`Kept +${(boost * 100).toFixed(1)}% ${st.G.stats[statIdx].name}`);
  }
  if (!wallet.cooler) st.coolerValue = 0;
  wallet.seen = true;
  renderHUD();
  if (wallet.box && !st.picking) showPick();
  if (!wallet.box && st.picking) { st.picking = false; hideModal(); }
  void prevBoat;
}
export function onFeed(r) {
  const type = r.u8(), pid = r.u32(), name = r.str(), sp = r.u16(), wh = r.u32(), band = r.u8(), extra = r.u8();
  const s = sp < st.G.species.length ? st.G.species[sp] : null;
  const who = `<b>${esc(name)}</b>`;
  const fish = s ? `<span style="color:${tierColor(s.rarity)}">${fmtLb(wh)} lb ${esc(s.name)}</span>` : '';
  let html = '', cls = '';
  if (type === 1) {
    html = `${band === 2 ? 'Record-class! ' : band === 1 ? 'Trophy! ' : ''}${who} landed a ${fish}`;
    bigCatches.unshift({ sp, wh, name, band, at: Date.now() });
    if (bigCatches.length > 12) bigCatches.pop();
  } else if (type === 2) {
    html = `New server best: ${who}’s ${fish}`;
    serverBest.set(sp, { wh, name });
  } else if (type === 3) html = `${who} just bought a ${esc(st.G.boats[extra]?.model || 'boat')}`;
  else if (type === 4) html = `${who} pulled a <span style="color:var(--legendary)">Legendary</span> upgrade from a ${esc(st.G.boxes[extra]?.name || 'box')}`;
  else if (type === 5) html = `${who} completed the ${esc(st.G.zones[extra]?.name || '')} Fishdex`;
  else if (type === 6) { html = extra === 0 ? 'The Big Frenzy moved. Birds are diving somewhere new, so check your chart.' : `Birds diving on bait: feeding frenzy ${esc(zoneName(extra))}`; cls = 'sys'; }
  else return;
  const d = document.createElement('div');
  d.className = 'msg ' + cls;
  d.innerHTML = html;
  pushFeed(d);
  void pid;
}
