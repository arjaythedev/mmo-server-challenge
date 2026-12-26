// HQ room close-up: a cosy room-decorating view of the player's office, same palette, outlines and people as the city.
// 3/4 top-down, 16 px tiles, one integer zoom for every room (set by the screen), so bigger turfs look bigger; rooms
// bigger than the screen scroll (drag, wheel or arrow keys).
// Art and data come from assets/hq.png + hq.json (atlas) and assets/hq_catalog.json (rooms, furniture, starter layouts),
// built by the art branch's build_hq.py. This module only draws, animates and reports edits; the game owns the rules.
//
//   scene.setRoom(turfId)           'basement' | 'cafe' | 'cowork' ('loft') | 'penthouse' | 'volcano' ('lair'); loads that room's starter layout
//   scene.setLayout([{ item, x, y }])   up to 64 items; x, y in floor tiles from the top-left (wall items: x only, y is ignored)
//   scene.setEmployees([{ type, look }])   type 'intern' | 'dev' | 'prompt' | 'hr' | any; look as in looks.js. People fill the
//                                   layout's seats in order; anyone beyond the seats shows on the '+N' plaque by the door
//   scene.setMode('view' | 'edit' | 'visit', { owner })   visit is read-only and shows the owner's name on the wall
//   scene.beginPlace(itemId)        edit mode: carry a new item from the catalog (ghost is green where it fits, red where blocked)
//   scene.fits(itemId, x, y, skip?) true if the item fits there (skip = layout index to ignore)
//   events: 'place' { item, x, y }  'move' { index, item, from: { x, y }, x, y }  'store' { index, item, x, y }  'cancel'
// Edit mode: tap an item to pick it up, tap again to put it down; Delete / Backspace / right-click stores the carried item,
// Esc cancels. The layout is changed locally at once; call setLayout to correct it if the server says no.
// Catalog items carry tags: 'seats:N' (desks), 'boost:income' (GPU racks, servers), 'boost:energy' (coffee, beanbags), 'vanity'.
import { PAL, text, box } from './scenekit.js';
import { lookTexture, preloadLooks } from './looks.js';
import { sparkle } from './rides.js';
import { sfx } from './sfx.js';
import { applyRoomShade } from './shaders.js';

const T = 16, WALL = 48, SIDE = 8, LIP = 10, MAX_ITEMS = 64;
const ALIAS = { loft: 'cowork', lair: 'volcano' };
const ROLE = { intern: ['BURNT-OUT INTERN', PAL.coral], dev: ['10X CRACKED DEV', PAL.gold], prompt: ['JUNIOR PROMPT ENGINEER', PAL.green],
  hr: ['HR COMPLIANCE', PAL.mist], pm: ['VIBES PM', PAL.amber], founder: ['FOUNDER', PAL.red] };
const SIDE_COL = { basement: [0x8b9bb4, 0x5a6988], cafe: [0xfec99c, 0xe19a65], loft: [0xc34b35, 0x7a3123], penthouse: [0xe9d4d0, 0xc19c94], lair: [0x52607c, 0x262b44] };
const hash = (a, b = 0) => { let h = (a * 374761393 + b * 668265263) >>> 0; h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0; return (h ^ (h >>> 16)) >>> 0; };

export class HQScene extends Phaser.Scene {
  constructor() { super('HQScene'); this.room = null; this.layout = []; this.staff = []; this.mode = 'view'; this.owner = ''; }
  init(data = {}) { this.start = data; }
  preload() {
    const L = this.load;
    if (!this.textures.exists('hq')) L.atlas('hq', 'assets/hq.png', 'assets/hq.json');
    if (!this.cache.json.exists('hq_catalog')) L.json('hq_catalog', 'assets/hq_catalog.json');
    preloadLooks(this);
    if (!this.cache.bitmapFont.exists('pixel')) L.bitmapFont('pixel', 'assets/fonts/pixel.png', 'assets/fonts/pixel.xml');
    if (!this.cache.bitmapFont.exists('mini')) L.bitmapFont('mini', 'assets/fonts/mini.png', 'assets/fonts/mini.xml');
  }

  create() {
    this.cat = this.cache.json.get('hq_catalog'); this.cameras.main.setBackgroundColor('#262b44'); applyRoomShade(this.cameras.main);
    this.fx = this.add.graphics().setDepth(1000); this.glow = this.add.graphics().setDepth(2); this.ui = this.add.graphics().setDepth(960);
    this.objs = []; this.people = []; this.cx = 0; this.cy = 0;
    this.input.mouse?.disableContextMenu();
    this.input.on('pointerdown', p => { this.down = { x: p.x, y: p.y, cx: this.cx, cy: this.cy, drag: false }; });
    this.input.on('pointermove', p => this.onMove(p));
    this.input.on('pointerup', p => { const d = this.down; this.down = null; if (d && !d.drag) this.onTap(p); });
    this.input.on('wheel', (p, o, dx, dy) => this.pan(this.cx + dx / this.cameras.main.zoom, this.cy + dy / this.cameras.main.zoom));
    this.input.keyboard?.on('keydown', e => this.onKey(e));
    this.scale.on('resize', this.refit, this); this.events.once('shutdown', () => this.scale.off('resize', this.refit, this));
    const s = this.start;
    this.setRoom(s.room || 'basement');
    if (s.layout) this.setLayout(s.layout);
    this.setEmployees(s.employees || []); this.setMode(s.mode || 'view', s);
  }

  // ---------------- API ----------------
  setRoom(id) {
    id = ALIAS[id] || id; const r = this.cat.rooms[id] || this.cat.rooms.basement;
    this.roomId = this.cat.rooms[id] ? id : 'basement'; this.room = r; this.theme = r.theme;
    this.W = r.w * T + 2 * SIDE; this.H = WALL + r.h * T + LIP;
    this.lava = r.lava ? new Set([...Array(r.w).keys()].filter(x => !r.lava.bridge.includes(x)).map(x => x + ',' + r.lava.row)) : new Set();
    this.drawShell(); this.layout = []; this.setLayout(this.cat.layouts[this.roomId] || []); this.fit();
  }
  setLayout(list) { this.layout = (list || []).filter(e => this.cat.items[e.item]).slice(0, MAX_ITEMS).map(e => ({ item: e.item, x: e.x | 0, y: this.cat.items[e.item].wall ? 0 : e.y | 0 })); this.carry = null; this.build(); }
  setEmployees(list) { this.staff = (list || []).map(e => ({ type: e.type || 'intern', look: (e.look ?? 0) >>> 0 })); this.seatPeople(); }
  setMode(mode, o = {}) {
    this.mode = mode === 'edit' || mode === 'visit' ? mode : 'view'; this.owner = o.owner || this.owner; if (this.mode !== 'edit') this.carry = null;
    this.drawPlaque();
  }
  beginPlace(id) { if (this.mode !== 'edit' || !this.cat.items[id]) return; this.carry = { item: id, index: -1, x: 0, y: 0 }; sfx.play('pickup'); this.ghostAt(this.lastTile || this.center()); }
  fits(id, x, y, skip = -1) {
    const it = this.cat.items[id], r = this.room; if (!it) return false;
    if (it.wall) {
      if (x < 0 || x + it.w > r.w) return false;
      return !this.layout.some((e, i) => i !== skip && this.cat.items[e.item].wall && x < e.x + this.cat.items[e.item].w && e.x < x + it.w);
    }
    if (x < 0 || y < 0 || x + it.w > r.w || y + it.h > r.h) return false;
    for (let j = y; j < y + it.h; j++) for (let i = x; i < x + it.w; i++) if (this.lava.has(i + ',' + j)) return false;
    return !this.layout.some((e, i) => { const o = this.cat.items[e.item]; return i !== skip && !o.wall && !!o.flat === !!it.flat && x < e.x + o.w && e.x < x + it.w && y < e.y + o.h && e.y < y + it.h; });
  }

  // ---------------- drawing ----------------
  drawShell() {
    const r = this.room, th = this.theme, W = this.W, H = this.H;
    this.shell?.destroy(); this.lavaImgs?.forEach(o => o.destroy()); this.lavaImgs = [];
    const rt = this.shell = this.add.renderTexture(0, 0, W, H).setOrigin(0).setDepth(0);
    for (let i = 0; i < r.w; i++) {
      const x = SIDE + i * T; ['top', 'mid', 'base'].forEach((p, j) => rt.drawFrame('hq', `t_wall_${th}_${p}`, x, j * T));
      for (let j = 0; j < r.h; j++) rt.drawFrame('hq', `t_floor_${th}_${hash(i, j) % 5 === 0 ? 1 : 0}`, x, WALL + j * T);
    }
    for (const i of r.windows || []) rt.drawFrame('hq', `t_window_${th}`, SIDE + i * T, th === 'basement' ? 2 : th === 'penthouse' ? 4 : 8);
    if (r.door != null) rt.drawFrame('hq', `t_door_${th}`, SIDE + r.door * T, WALL - 2 * T);
    const g = this.make.graphics({ add: false }), [c, dk] = SIDE_COL[th];
    for (const x0 of [0, W - SIDE]) { g.fillStyle(dk).fillRect(x0, 0, SIDE, H); g.fillStyle(c).fillRect(x0 + (x0 ? 0 : 2), 0, SIDE - 2, H - LIP); }
    g.fillStyle(dk).fillRect(0, H - LIP, W, LIP); g.fillStyle(c).fillRect(0, H - LIP, W, 3);                  // the cut-away front wall
    g.fillStyle(PAL.ol).fillRect(SIDE - 1, 0, 1, H - LIP).fillRect(W - SIDE, 0, 1, H - LIP).fillRect(0, H - LIP - 1, W, 1).fillRect(0, H - 1, W, 1).fillRect(0, 0, 1, H).fillRect(W - 1, 0, 1, H);
    g.fillStyle(0x3f2631, 0.18).fillRect(SIDE, WALL, r.w * T, 3);                                         // soft contact shadow under the back wall
    rt.draw(g); g.destroy();
    for (const k of this.lava) { const [i, j] = k.split(',').map(Number); this.lavaImgs.push(this.add.image(SIDE + i * T, WALL + j * T, 'hq', 't_lava_0').setOrigin(0).setDepth(1)); }
    if (r.lava) this.lavaImgs.push(...r.lava.bridge.map(i => this.add.image(SIDE + i * T, WALL + r.lava.row * T, 'hq', `t_floor_${th}_1`).setOrigin(0).setDepth(1)));
    this.drawPlaque();
  }

  drawPlaque() {
    this.plaque?.forEach(o => o.destroy()); this.plaque = []; if (!this.room) return;
    const extra = Math.max(0, this.staff.length - (this.seats?.length || 0)), lines = [];
    if (this.mode === 'visit' && this.owner) lines.push([`${this.owner.toUpperCase()}'S HQ`, PAL.gold]);
    if (extra) lines.push([`+${extra} AT HOME`, PAL.cream]);
    let y = 6;
    for (const [s, tint] of lines) {
      const t = text(this, SIDE + 4, y, s, { font: 'mini', tint, depth: 7 }), b = t.getTextBounds().global, g = this.add.graphics().setDepth(6);
      box(g, b.x - 2, b.y - 2, Math.ceil(b.width) + 4, Math.ceil(b.height) + 4, PAL.woodDk); g.fillStyle(PAL.steel).fillRect(b.x - 1, b.y - 2, 1, 1).fillRect(b.x + b.width, b.y - 2, 1, 1);
      this.plaque.push(t, g); y += 13;
    }
  }

  /** Item sprites (frames, chair layer, front layer) for the current layout. */
  build() {
    this.objs.forEach(o => o.parts.forEach(p => p.destroy())); this.objs = [];
    this.layout.forEach((e, i) => this.objs.push(this.makeItem(e, i)));
    this.seats = []; this.objs.forEach(o => (o.it.seats || []).forEach(([sx, sy, dir]) => this.seats.push({ o, x: o.px + sx, y: o.py + sy, dir })));
    this.blocked = new Set(); this.layout.forEach(e => { const it = this.cat.items[e.item]; if (!it.wall && !it.flat) for (let j = 0; j < it.h; j++) for (let i = 0; i < it.w; i++) this.blocked.add((e.x + i) + ',' + (e.y + j)); });
    this.coffee = this.layout.map(e => ({ e, it: this.cat.items[e.item] })).filter(({ it }) => it.tags.includes('boost:energy') && !it.flat && it.cat === 'tech')
      .map(({ e, it }) => ({ x: e.x + (it.w >> 1), y: e.y + it.h })).filter(s => s.y < this.room.h && !this.blocked.has(s.x + ',' + s.y));
    this.seatPeople();    this.shadeLights = this.roomLights();
  }
  /** Light pools for the room lighting (render/shaders.js): the lava row, then lamps, the aquarium and big screens. */
  roomLights() {
    const out = [], r = this.room;
    if (r.lava) for (const f of [0.25, 0.75]) out.push({ x: SIDE + r.w * T * f, y: WALL + (r.lava.row + 0.5) * T, r: r.w * T * 0.4, k: 0.2, c: [1, 0.5, 0.25] });
    const kinds = { floor_lamp: [1, 0.8, 0.5, 0.16], aquarium: [0.5, 0.85, 1, 0.12], big_screen: [0.65, 0.8, 1, 0.1] };
    this.objs.forEach(o => { const k = kinds[o.e.item]; if (k) out.push({ x: o.px + o.it.w * T / 2, y: o.py + 8, r: 56, k: k[3], c: k.slice(0, 3) }); });
    return out;
  }

  makeItem(e, index, ghost = false) {
    const it = this.cat.items[e.item], parts = [];
    let px, py, depth;
    if (it.wall) { px = SIDE + e.x * T; py = Math.max(2, Math.round((WALL - it.height) / 2) + 2); depth = 5; }
    else { px = SIDE + e.x * T; py = WALL + (e.y + it.h) * T - it.height; depth = it.flat ? 1.5 : 10 + WALL + (e.y + it.h) * T; }
    const add = (f, d) => { const s = this.add.image(px, py, 'hq', f).setOrigin(0).setDepth(d); parts.push(s); return s; };
    if (it.back) add(`i_${e.item}_back`, depth - 0.4);
    const main = add(`i_${e.item}_0`, depth);
    if (it.front) add(`i_${e.item}_front`, depth + 0.4);
    if (ghost) parts.forEach(p => p.setAlpha(0.7).setDepth(950));
    return { e, it, index, px, py, depth, parts, main, seed: hash(index + 7, e.x * 31 + e.y) % 1000 / 100 };
  }

  /** Employees into seats: seated typing at desks, a few get up for coffee and chat there. */
  seatPeople() {
    this.people.forEach(p => { p.spr.destroy(); p.pip.destroy(); }); this.people = [];
    if (!this.seats) return;
    const n = Math.min(this.staff.length, this.seats.length);
    for (let i = 0; i < n; i++) {
      const s = this.seats[i], e = this.staff[i], key = lookTexture(this, e.look, 0);
      const spr = this.add.image(s.x, s.y, key, `${s.dir}_0`).setOrigin(0.5, 1).setDepth(s.o.depth + (s.dir === 'up' ? 0.2 : -0.2));
      const pip = this.add.graphics().setDepth(spr.depth + 0.01), role = ROLE[e.type] || [String(e.type).toUpperCase(), PAL.steel];
      box(pip, -1, -1, 3, 2, role[1]);
      const p = { s, e, spr, pip, role, i, seed: hash(i, 99), walk: null };
      if (this.coffee.length && p.seed % 5 === 0 && this.people.filter(q => q.walk !== null).length < 4) p.walk = this.route(s, this.coffee[p.seed % this.coffee.length]);
      this.people.push(p);
    }
    this.drawPlaque();
  }

  /** Shortest path over free floor tiles from a seat to a spot in front of the coffee machine (BFS, rooms are small). */
  route(seat, goal) {
    const r = this.room, sx = Math.floor((seat.x - SIDE) / T), sy = Math.floor((seat.y - 1 - WALL) / T), key = (x, y) => x + ',' + y;
    const free = (x, y) => x >= 0 && y >= 0 && x < r.w && y < r.h && !this.blocked.has(key(x, y)) && !this.lava.has(key(x, y));
    const prev = new Map([[key(sx, sy), null]]), q = [[sx, sy]];
    while (q.length) {
      const [x, y] = q.shift(); if (x === goal.x && y === goal.y) break;
      for (const [dx, dy] of seat.dir === 'up' && x === sx && y === sy ? [[0, 1], [1, 0], [-1, 0]] : [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
        const nx = x + dx, ny = y + dy; if (prev.has(key(nx, ny)) || !free(nx, ny)) continue; prev.set(key(nx, ny), [x, y]); q.push([nx, ny]);
      }
    }
    if (!prev.has(key(goal.x, goal.y))) return null;
    const pts = []; for (let c = [goal.x, goal.y]; c; c = prev.get(key(...c))) pts.unshift({ x: SIDE + c[0] * T + 8, y: WALL + c[1] * T + 13 });
    pts[0] = { x: seat.x, y: seat.y }; let len = 0; for (let i = 1; i < pts.length; i++) len += Math.abs(pts[i].x - pts[i - 1].x) + Math.abs(pts[i].y - pts[i - 1].y);
    const walk = len / 22, stay = 5 + (seat.x % 3), sit = 14 + (hash(seat.x, seat.y) % 12);
    return { pts, len, walk, stay, sit, period: sit + 2 * walk + stay, off: hash(seat.y, seat.x) % 17 };
  }

  // ---------------- camera ----------------
  /** Keep the room clear of a bottom toolbar `px` tall (the host's furniture tray). */
  setInset(px) { this.inset = Math.max(0, px | 0); this.cameras.main.setViewport(0, 0, this.scale.width, Math.max(120, this.scale.height - this.inset)); this.fit(); }
  refit() { this.inset ? this.setInset(this.inset) : this.fit(); }
  fit() {
    const c = this.cameras.main, sw = this.scale.width, sh = c.height;
    // One zoom for every room, set by the screen alone, so rooms keep their real sizes: the basement sits small in the
    // middle and the Volcano Lair is bigger than the screen and scrolls. The loft (the middle tier) is the yardstick: it fits.
    const ref = this.cat.rooms.cowork, rw = ref.w * T + 2 * SIDE + 16, rh = WALL + ref.h * T + LIP + 16;
    c.setZoom(Math.max(sw < 320 ? 1 : 2, Math.min(6, Math.floor(Math.min(sw / rw, sh / rh))))); this.pan(this.W / 2, this.H / 2);
  }
  pan(x, y) {
    const c = this.cameras.main, hw = c.width / c.zoom / 2, hh = c.height / c.zoom / 2;
    this.cx = this.W <= 2 * hw - 16 ? this.W / 2 : Phaser.Math.Clamp(x, hw - 8, this.W - hw + 8);
    this.cy = this.H <= 2 * hh - 16 ? this.H / 2 : Phaser.Math.Clamp(y, hh - 8, this.H - hh + 8);
    c.centerOn(Math.round(this.cx), Math.round(this.cy));
  }
  center() { return { x: this.room.w >> 1, y: this.room.h >> 1 }; }

  // ---------------- input ----------------
  tileAt(p) { const w = this.cameras.main.getWorldPoint(p.x, p.y); return { x: Math.floor((w.x - SIDE) / T), y: Math.floor((w.y - WALL) / T), wy: w.y }; }
  onMove(p) {
    const d = this.down;
    if (d && p.isDown && (d.drag || Math.abs(p.x - d.x) + Math.abs(p.y - d.y) > 6)) { d.drag = true; const z = this.cameras.main.zoom; this.pan(d.cx - (p.x - d.x) / z, d.cy - (p.y - d.y) / z); return; }
    if (this.mode === 'edit') { this.lastTile = this.tileAt(p); if (this.carry) this.ghostAt(this.lastTile); }
  }
  onTap(p) {
    const t = this.tileAt(p);
    if (this.mode !== 'edit') return this.poke(p);
    if (p.rightButtonReleased?.() || p.button === 2) return this.storeCarry();
    if (this.carry) return this.drop(t);
    const hit = this.pick(t); if (hit < 0) return;
    const e = this.layout[hit], it = this.cat.items[e.item]; this.carry = { item: e.item, index: hit, x: e.x, y: e.y, from: { x: e.x, y: e.y } };
    sfx.play('pickup'); this.objs[hit].parts.forEach(s => s.setAlpha(0.25)); this.ghostAt({ x: e.x + (it.w >> 1), y: e.y + it.h - 1 });
  }
  onKey(e) {
    if (this.mode !== 'edit' || !this.carry) { const k = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] }[e.key]; if (k) this.pan(this.cx + k[0], this.cy + k[1]); return; }
    if (e.key === 'Escape') this.cancel(); else if (e.key === 'Delete' || e.key === 'Backspace') this.storeCarry();
  }
  /** The top-most item under a tile (wall items when the tap is on the wall). */
  pick(t) {
    let best = -1, bd = -1;
    this.layout.forEach((e, i) => {
      const it = this.cat.items[e.item], o = this.objs[i];
      const inside = it.wall ? t.wy < WALL && t.x >= e.x && t.x < e.x + it.w : t.y >= e.y && t.y < e.y + it.h && t.x >= e.x && t.x < e.x + it.w;
      if (inside && o.depth > bd) { best = i; bd = o.depth; }
    });
    return best;
  }
  ghostAt(t) {
    const c = this.carry, it = this.cat.items[c.item];
    c.x = Phaser.Math.Clamp(t.x - (it.w >> 1), 0, this.room.w - it.w); c.y = it.wall ? 0 : Phaser.Math.Clamp(t.y - it.h + 1, 0, this.room.h - it.h);
    c.ok = this.fits(c.item, c.x, c.y, c.index);
    this.ghost?.parts.forEach(s => s.destroy()); this.ghost = this.makeItem(c, -1, true);
  }
  drop(t) {
    const c = this.carry; this.ghostAt(t); if (!c.ok) { this.cameras.main.shake(80, 0.004); sfx.play('bump', { gap: 120 }); return; }
    sfx.play('place');
    if (c.index < 0) { this.layout.push({ item: c.item, x: c.x, y: c.y }); this.events.emit('place', { item: c.item, x: c.x, y: c.y }); }
    else { Object.assign(this.layout[c.index], { x: c.x, y: c.y }); this.events.emit('move', { index: c.index, item: c.item, from: c.from, x: c.x, y: c.y }); }
    this.endCarry();
  }
  storeCarry() {
    const c = this.carry; if (!c) return; sfx.play('store');
    if (c.index >= 0) { this.layout.splice(c.index, 1); this.events.emit('store', { index: c.index, item: c.item, x: c.from.x, y: c.from.y }); }
    this.endCarry();
  }
  cancel() { if (this.carry) { sfx.play('back'); this.endCarry(); this.events.emit('cancel'); } }
  endCarry() { this.carry = null; this.ghost?.parts.forEach(s => s.destroy()); this.ghost = null; this.build(); }
  /** View / visit: tap a person to see their role for a moment. */
  poke(p) {
    const w = this.cameras.main.getWorldPoint(p.x, p.y), hit = this.people.find(q => Math.abs(q.spr.x - w.x) < 7 && w.y < q.spr.y - 6 && w.y > q.spr.y - 22);
    if (!hit) return; sfx.play('poke');
    this.tag?.forEach(o => o.destroy());
    const t = text(this, hit.spr.x, hit.spr.y - 26, hit.role[0], { font: 'mini', tint: hit.role[1], ox: 0.5, depth: 1002 }), b = t.getTextBounds().global, g = this.add.graphics().setDepth(1001);
    box(g, Math.round(b.x) - 2, Math.round(b.y) - 2, Math.ceil(b.width) + 4, Math.ceil(b.height) + 4, PAL.ink); this.tag = [t, g]; this.tagUntil = this.time.now + 2500;
  }

  // ---------------- animation ----------------
  update(time) {
    const t = time / 1000, fx = this.fx.clear(), gl = this.glow.clear();
    if (this.tag && time > this.tagUntil) { this.tag.forEach(o => o.destroy()); this.tag = null; }
    for (const o of this.objs) {
      const it = o.it;
      if (it.frames > 1) { const rate = { leds: 2, screen: 1.2, bulbs: 1.6, spin: 4, fish: 1.4, steam: 0.7 }[it.idle] || 1; o.main.setFrame(`i_${o.e.item}_${Math.floor(t * rate + o.seed) % it.frames}`); }
      if (it.idle === 'steam') for (let i = 0; i < 3; i++) {
        const k = (t * 0.6 + i / 3 + o.seed) % 1, x = o.px + it.w * 8 + Math.round(Math.sin(k * 6 + i) * 2) - (o.e.item === 'boiler' ? 9 : 0), y = o.py - 2 - Math.round(k * 12);
        fx.fillStyle(0xe9d4d0, 0.8 * (1 - k)).fillRect(x, y, k > 0.5 ? 2 : 1, k > 0.5 ? 2 : 1);
      }
      if (it.sparkle) sparkle(fx, o.px + it.w * 8, o.py + 8, t, o.seed, it.sparkle === 'gold');
    }
    if (this.theme === 'penthouse') for (const i of this.room.windows) for (let k = 0; k < 3; k++) {     // skyline windows switching on and off
      const h = hash(i, k), on = Math.floor(t / (3 + h % 5) + h) % 3; if (on) continue;
      fx.fillStyle(0xfdbe53).fillRect(SIDE + i * T + 2 + h % 12, 4 + 14 + (h >> 4) % 14, 1, 1);
    }
    if (this.lavaImgs?.length) {                                   // lava: tile frames swap, a warm glow breathes on the floor beside it
      const f = Math.floor(t * 2.5) % 2, row = this.room.lava.row, a = 0.12 + 0.05 * Math.sin(t * 2);
      this.lavaImgs.forEach((o, i) => { if (o.frame.name.startsWith('t_lava')) o.setFrame(`t_lava_${(f + i) % 2}`); });
      gl.fillStyle(0xe38628, a).fillRect(SIDE, WALL + row * T - 6, this.room.w * T, 6).fillRect(SIDE, WALL + (row + 1) * T, this.room.w * T, 6);
      gl.fillStyle(0xe38628, a * 0.5).fillRect(SIDE, WALL + row * T - 12, this.room.w * T, 6).fillRect(SIDE, WALL + (row + 1) * T + 6, this.room.w * T, 6);
    }
    if (this.room.rank >= 3) this.aura(fx, t);
    if (this.theme === 'basement') { const k = (t * 0.25) % 1; fx.fillStyle(0xffffff, 0.12 * Math.sin(k * Math.PI)).fillRect(SIDE + this.room.windows[0] * T + 3, 6, 10, 4); }
    this.people.forEach(p => this.animPerson(p, t));
    this.drawEdit(t);
  }

  /** The top rooms' aura: gold motes drift up through the room and twinkle (flat pixels, no glow); the lair also sends
   *  embers up off the lava. */
  aura(fx, t) {
    const r = this.room, w = r.w * T, h = r.h * T, n = Math.round(r.w * r.h / 5);
    for (let i = 0; i < n; i++) {
      const s = hash(i, 77), period = 7 + s % 6, k = ((t + (s >>> 6) % 97 / 9.7) / period) % 1;
      const x = SIDE + 2 + (s >>> 3) % (w - 4) + Math.round(Math.sin(t * 0.8 + i) * 3), y = WALL + Math.round((h - 4) * (1 - k));
      const a = Math.sin(k * Math.PI), tw = Math.floor(t * 3 + i) % 4 === 0;
      fx.fillStyle(i % 4 ? 0xfdbe53 : 0xffffff, 0.85 * a).fillRect(x, y, 1, 1);
      if (tw) fx.fillStyle(0xfdbe53, 0.6 * a).fillRect(x - 1, y, 3, 1).fillRect(x, y - 1, 1, 3);
    }
    if (r.lava) for (let i = 0; i < r.w * 2; i++) {
      const s = hash(i, 91), k = ((t + (s >>> 5) % 50 / 10) / (1.6 + s % 5 * 0.3)) % 1, x = SIDE + (s >>> 2) % w + Math.round(Math.sin(t * 2 + i) * 2);
      if (r.lava.bridge.includes(Math.floor((x - SIDE) / T))) continue;
      fx.fillStyle([0xe38628, 0xfdbe53, 0xf28462][i % 3], 1 - k).fillRect(x, WALL + r.lava.row * T + 4 - Math.round(k * 22), 1, 1);
    }
  }

  animPerson(p, t) {
    const { s, spr, pip, walk } = p; let x = s.x, y = s.y, dir = s.dir, seated = true, moving = false;
    if (walk) {
      const k = (t + walk.off) % walk.period, a = walk.sit, b = a + walk.walk, c = b + walk.stay;
      if (k >= a) {
        seated = false; const d = k < b ? (k - a) / walk.walk : k < c ? 1 : 1 - (k - c) / walk.walk; moving = k < b || k >= c;
        let rem = d * walk.len, i = 1;
        for (; i < walk.pts.length; i++) { const L = Math.abs(walk.pts[i].x - walk.pts[i - 1].x) + Math.abs(walk.pts[i].y - walk.pts[i - 1].y); if (rem <= L) break; rem -= L; }
        const A = walk.pts[Math.min(i, walk.pts.length - 1) - 1], B = walk.pts[Math.min(i, walk.pts.length - 1)], L = Math.max(1, Math.abs(B.x - A.x) + Math.abs(B.y - A.y)), u = Math.min(1, rem / L);
        x = A.x + (B.x - A.x) * u; y = A.y + (B.y - A.y) * u;
        const back = k >= c, dx = (B.x - A.x) * (back ? -1 : 1), dy = (B.y - A.y) * (back ? -1 : 1);
        dir = !moving ? 'up' : Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
      }
    }
    if (seated) {
      const beat = Math.floor(t * 4 + p.seed % 7) % 2, bob = dir === 'down' && Math.floor(t * 2 + p.seed) % 4 === 0 ? 1 : 0;
      spr.setFrame(`${dir}_${beat ? 1 : 3}`).setPosition(x, y + bob).setDepth(s.o.depth + (dir === 'up' ? 0.2 : -0.2));
    } else spr.setFrame(`${dir}_${moving ? Math.floor(t * 8) % 4 : 0}`).setPosition(Math.round(x), Math.round(y)).setDepth(10 + y + 0.5);
    pip.setPosition(Math.round(spr.x), Math.round(spr.y) - 22).setDepth(spr.depth + 0.01);
  }

  drawEdit(t) {
    const g = this.ui.clear(); if (this.mode !== 'edit') return;
    const r = this.room;
    g.fillStyle(0xffffff, 0.16);
    for (let i = 0; i <= r.w; i++) g.fillRect(SIDE + i * T, WALL, 1, r.h * T);
    for (let j = 0; j <= r.h; j++) g.fillRect(SIDE, WALL + j * T, r.w * T, 1);
    for (const k of this.lava) { const [i, j] = k.split(',').map(Number); g.fillStyle(0xe84537, 0.25).fillRect(SIDE + i * T, WALL + j * T, T, T); }
    const c = this.carry; if (!c) return;
    const it = this.cat.items[c.item], col = c.ok ? 0x84c669 : 0xe84537, a = 0.35 + 0.1 * Math.sin(t * 6);
    const x = SIDE + c.x * T, y = it.wall ? 2 : WALL + c.y * T, w = it.w * T, h = it.wall ? WALL - 4 : it.h * T;
    g.fillStyle(col, a).fillRect(x, y, w, h); g.fillStyle(col, 1).fillRect(x, y, w, 1).fillRect(x, y + h - 1, w, 1).fillRect(x, y, 1, h).fillRect(x + w - 1, y, 1, h);
    this.ghost?.parts.forEach(s => s.setTint(c.ok ? 0xffffff : 0xff706d));
  }
}
