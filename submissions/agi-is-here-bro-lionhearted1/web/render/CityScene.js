// The world scene. The game client owns networking/state and calls these setters; the scene only draws.
//   scene.setPlayers([{id, x, y, flags, name, look}])   x,y world units; flags & 7 = rank (0-4); look = 32-bit look id (looks.js,
//     e.g. lookFromName(name)); facing/moving are derived from movement, unless the entry supplies face or disables walking
//   scene.setRides([ride])   flights and car rides in progress (rides.js); while a ride runs, its player is drawn where
//     the ride puts them (walking in, hidden aboard, hopping out), whatever position setPlayers gives
//   scene.setMe(id)  scene.setHotspot(x, y, r)|null  scene.setOpportunities([{x, y, kind:'vc'|'raid'|'talent', taken}])
//   scene.setGrade(bool)  scene.setGrid(bool)  scene.setZoom(z)
//   scene.setNames({ near = 90, max = 12 } | false)   names over heads (yourself always, the closest others), drawn
//     NAME_LIFT art px above the feet so they clear the rank crests
//   scene.setClock(() => seconds)   shared clock for the traffic (default Date.now() / 1000); pass server time so every
//     player sees the same cars
//   scene.say(playerId, text)   speech bubble over that player's head for 5 s (chat)
//   scene.emote(playerId, memeId)   a meme (memes.js EMOTE_MEMES, or any id) pops above that player's name tag for ~2.6 s;
//     one at a time per player, nudged sideways so it never covers a nearby name tag (emotes.js has the bar, keys 1-9, 0)
//   scene.plan: the fixed city plan (cityplan.js), e.g. for the minimap
//   events: 'ready', 'player-click' (id), 'opp-click' (index)
import { K, preloadAssets, createTextures, addSwayFrames, applyGrade } from './assets.js';
import { CityShade } from './shaders.js';
import { buildCity } from './cityplan.js';
import { CityRenderer } from './city.js';
import { DemoDay } from './festival.js';
import { bob } from './ambient.js';
import { lookTexture } from './looks.js';
import { Traffic, AirTraffic } from './traffic.js';
import { RideLayer, rideState, rideStops, ridesPlanFor, rideReady, sparkle } from './rides.js';
import { memePop, overlaps } from './memes.js';
import { cityAudio } from './cityaudio.js';
export const VIEW_UNITS = 320;           // world units across the shorter side at zoom 1
export const WORLD = 10000;
export const NAME_LIFT = 35;            // name baseline above the feet: rank crests reach 33
const OPP_ICON = { vc: 'icon_vc', raid: 'icon_raid', talent: 'icon_talent' };

export class CityScene extends Phaser.Scene {
  constructor() {
    super('CityScene');
    this._players = []; this._me = -1; this._hot = null; this._opps = []; this._grade = true; this._grid = false; this._zoom = 1;
    this.ents = new Map(); this.oppSprites = []; this.says = new Map();
  }
  setCameraTarget(x, y) { this._camTarget = x == null ? null : { x, y }; }   // world units; used when there is no 'me' (title screen tour)
  setBubbles(v) { this._noBubbles = !v; }
  say(id, text) { this.says.set(id, { text: String(text), at: this.time ? this.time.now : 0, shown: null }); }
  setPlayers(l) { this._players = l; } setMe(id) { this._me = id; } setHotspot(x, y, r = 200) { this._hot = x == null ? null : { x, y, r }; }
  setOpportunities(l) { this._opps = l; } setGrade(v) { this._grade = !!v; if (this.sys.isActive() && this.cameras.main) this.gradeFX = applyGrade(this.cameras.main, this._grade); } setGrid(v) { this._grid = !!v; }
  setZoom(z) { this._zoom = z; this.fit(); }
  setClock(fn) { this._clock = fn; }
  setNames(o) { this._names = o === false ? null : { near: 90, max: 12, ...(o || {}) }; }
  setRides(l) { this._rides = l || []; }
  emote(id, meme, { life = 2600 } = {}) {
    const e = this.ents.get(id); if (!e || !this.sys.isActive()) return null;
    e.meme?.destroy();
    const lift = NAME_LIFT + 10, x = Math.round(e.spr.x), y = Math.round(e.spr.y) - lift;
    const others = []; for (const [i, o] of this.ents) if (i !== id) { if (o.nameSh?.visible && o.plate) others.push(o.plate); if (o.meme?.active) others.push(o.meme.rect); }
    let dx = 0;
    for (const c of [0, -18, 18, -34, 34, -50, 50]) { const r = { x: x + c - 14, y: y - 28, w: 28, h: 28 }; if (!others.some(o => overlaps(r, o))) { dx = c; break; } }
    const follow = { get x() { return e.spr.x + dx; }, get y() { return e.spr.y - lift; } };
    return (e.meme = memePop(this, x + dx, y, meme, { follow, depth: 6e4 + 1, life, seed: id | 0 }));
  }
  /** Integer camera zoom so every art pixel is a whole number of screen pixels (crisp, no seams). */
  fit() { const c = this.cameras.main; c.setZoom(Math.max(1, Math.round(Math.min(c.width, c.height) / (VIEW_UNITS * K) * this._zoom))); }

  preload() { preloadAssets(this); }
  create() {
    createTextures(this); this.catalog = this.cache.json.get('catalog'); addSwayFrames(this, this.catalog);
    this.plan = buildCity(this.catalog);
    const cam = this.cameras.main; cam.roundPixels = false; cam.setBackgroundColor('#1d2b3a'); cam.setBounds(-64, -64, WORLD * K + 128, WORLD * K + 128);
    this.scale.on('resize', () => { cam.setSize(this.scale.width, this.scale.height); this.fit(); }); this.fit();
    this.city = new CityRenderer(this, this.plan);
    this.demo = new DemoDay(this, this.city);
    this.traffic = new Traffic(this); this.sky = new AirTraffic(this); this.rideLayer = new RideLayer(this);
    const ui = this.cache.json.get('uiicons'); this.uiFrame = n => { const p = ui.icons[n]; return p[1] / 16 * (ui.size[0] / 16) + p[0] / 16; };
    this.overlay = this.add.graphics().setDepth(1e5);                         // rank pips, self marker
    this.gridG = this.add.graphics().setDepth(1e5 + 1);
    this.gradeImg = this.add.image(0, 0, 'grade').setDepth(1e6).setVisible(false);
    this.gradeFX = applyGrade(cam, this._grade);
    this.shade = new CityShade(this, this.plan, this.catalog);      // sun, shadows, day and night (render/shaders.js)
    cityAudio.watch(this);                                          // music and engine sounds follow this scene (render/cityaudio.js)
    this.lastT = 0; this.events.emit('ready', this);
  }
  /** Names over heads: yourself in gold, the closest others in cream, hidden while riding aboard. */
  drawNames(me) {
    const o = this._names, show = new Set();
    if (o && me) {
      show.add(me.id);
      this._players.filter(p => p.id !== me.id && Math.hypot(p.x - me.x, p.y - me.y) < o.near)
        .sort((a, b) => Math.hypot(a.x - me.x, a.y - me.y) - Math.hypot(b.x - me.x, b.y - me.y)).slice(0, o.max).forEach(p => show.add(p.id));
    }
    for (const [id, e] of this.ents) {
      const on = show.has(id) && e.spr.visible && e.pname;
      if (!on) { e.name?.setVisible(false); e.nameSh?.setVisible(false); continue; }
      if (!e.name) {                                                 // a dark tag behind the name, so it reads on any ground
        e.nameSh = this.add.graphics();
        e.name = this.add.bitmapText(0, 0, 'mini', '').setOrigin(0, 0);
      }
      const mine = id === this._me;
      if (e.name.text !== e.pname) { e.name.setText(e.pname); e.nameW = Math.max(1, Math.round(e.name.getTextBounds(true).local.width) - 1); }
      const w = e.nameW + 6, h = 9, x0 = Math.round(e.spr.x) - (w >> 1), y0 = Math.round(e.spr.y) - NAME_LIFT - 8;
      if (e.plateKey !== w * 2 + mine) {                             // the tag is redrawn only when its width or owner changes
        e.plateKey = w * 2 + mine;
        e.nameSh.clear().fillStyle(mine ? 0xe38628 : 0x3f2631, 1).fillRect(0, 0, w, 1).fillRect(0, h - 1, w, 1).fillRect(0, 1, 1, h - 2).fillRect(w - 1, 1, 1, h - 2)
          .fillStyle(0x262b44, 0.82).fillRect(1, 1, w - 2, h - 2);
      }
      e.name.setPosition(x0 + 3, y0 - 1).setTint(mine ? 0xfdbe53 : 0xfbf5e6).setVisible(true).setDepth(5e4 + (mine ? 1 : 0));
      e.nameSh.setPosition(x0, y0).setDepth(5e4 - 0.5 + (mine ? 1 : 0)).setVisible(true);
      e.plate = { x: x0, y: y0, w, h };
    }
  }
  ent(p) {
    let e = this.ents.get(p.id);
    if (!e) {
      const spr = this.add.image(0, 0, lookTexture(this, p.look ?? p.id, 0), 'down_0').setOrigin(0.5, 1).setInteractive();
      spr.on('pointerdown', () => this.events.emit('player-click', p.id));
      e = { spr, crest: this.add.image(0, 0, 'ui', 0).setOrigin(0.5, 1), emo: this.add.image(0, 0, 'ui', 0).setOrigin(0.5, 1).setVisible(false), sh: this.add.image(0, 0, 'shadow').setAlpha(0.3), glow: this.add.image(0, 0, 'glow').setBlendMode(Phaser.BlendModes.ADD).setVisible(false), lx: p.x, ly: p.y, dir: 'down', moveT: -9 };
      this.ents.set(p.id, e);
    }
    return e;
  }
  update(time) {
    const t = time / 1000, dt = Math.min(0.1, t - this.lastT), cam = this.cameras.main, seen = new Set(), now = this._clock ? this._clock() : Date.now() / 1000;
    ridesPlanFor(this._rides, 4);                                 // car ride plans: a few milliseconds a frame (rides.js)
    const riding = new Map();
    for (const r of this._rides || []) {
      if (now < r.startAt || !rideReady(r) || r.released) continue;
      const st = rideState(r, now);
      if (!st.done && (!st.droppedOff || r.id === this._me)) riding.set(r.id, st.rider);
    }
    const ride = p => { const r = riding.get(p.id); return r ? { ...p, x: r.x, y: r.y - (r.hop || 0), ridingAs: r } : p; };
    const me = (p => p && ride(p))(this._players.find(p => p.id === this._me));
    this.lastT = t;
    const goal = me ? (me.ridingAs || me) : this._camTarget;     // riding: the ride's path, without the boarding hop
    if (goal) {                                                   // ease toward it; snap only on a far jump (teleport, first frame)
      const gx = goal.x * K, gy = goal.y * K, c = this._camAt;
      if (!c || Math.hypot(gx - c.x, gy - c.y) > 400) this._camAt = { x: gx, y: gy };
      else { const k = 1 - Math.exp(-14 * dt); c.x += (gx - c.x) * k; c.y += (gy - c.y) * k; }
      // Keep the city aligned to screen pixels so zoom doesn't magnify each camera step.
      const zoom = cam.zoom;
      cam.centerOn(Math.round(this._camAt.x * zoom) / zoom, Math.round(this._camAt.y * zoom) / zoom);
    }
    this.demo.set(this._hot); this.demo.update(t, dt); this.city.setFocus(me ? me.x * K : null, me ? me.y * K : null);
    this.city.update(cam.worldView, t);
    const g = this.overlay; g.clear();
    this.traffic.update(cam.worldView, now, this._hot, g, rideStops(this._rides, now)); this.sky.update(cam.worldView, now, g); this.shade?.update(cam.worldView, now);
    this.rideLayer.update(this._rides || [], now, g);
    for (const p0 of this._players) {
      const p = ride(p0); seen.add(p.id); this.ent(p).pname = p.name; const e = this.ent(p), dx = p.x - e.lx, dy = p.y - e.ly;
      const x = p.ridingAs ? p.x * K : Math.round(p.x * K), y = p.ridingAs ? p.y * K : Math.round(p.y * K);
      if (dx || dy) { e.moveT = t; e.dir = Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down'); e.lx = p.x; e.ly = p.y; }
      if (p.ridingAs) e.dir = p.ridingAs.dir;
      else if (p.face) e.dir = p.face;
      const moving = p.ridingAs ? p.ridingAs.walking : p.walking !== false && t - e.moveT < 0.15;
      const rank = Math.min(4, (p.flags || 0) & 7);
      const k = moving ? Math.floor(t * 8 + p.id * 0.37) % 4 : 0;          // 4-frame walk cycle (Ninja Adventure), frame 0 when idle
      const tex = lookTexture(this, p.look ?? p.id, rank);                   // rank outfit + headwear, the player's skin and hair
      if (e.spr.texture.key !== tex) e.spr.setTexture(tex);
      e.spr.setFrame(`${e.dir}_${k}`).setPosition(x, y + 1).setDepth(y);
      e.crest.setFrame(this.uiFrame('crestS' + rank)).setPosition(x, y - 18 - (rank >= 3 ? 1 : 0)).setDepth(y + 0.4);   // rank crest over the head (league badge)
      if (rank >= 3 && Math.floor(t * 3 + p.id) % (rank === 4 ? 2 : 5) === 0) {                     // sparkles for the top two ranks
        const a = (t * 5 + p.id) % 6.283, sx = Math.round(x + Math.cos(a) * 7), sy = Math.round(y - 10 + Math.sin(a * 1.3) * 8);
        g.fillStyle(rank === 4 ? 0xfdbe53 : 0xffffff, 1).fillRect(sx, sy, 1, 1).fillStyle(0xffffff, 0.7).fillRect(sx - 1, sy, 3, 1).fillRect(sx, sy - 1, 1, 3); }
      e.sh.setPosition(x, y - 1).setDepth(y - 0.5);
      const act = (p.flags >> 3) & 3, emo = (p.flags >> 5) & 7;      // flags bits 3-4 activity, 5-7 short emote (GAME_SPEC section 11)
      const bub = act ? ['', 'emo_pitch', 'emo_poach', 'emo_trade'][act] : emo ? ['', 'emo_chat', 'emo_wow', 'emo_heart', 'emo_star', 'emo_zz', 'emo_chat', 'emo_chat'][emo] : null;
      const talk = this.bubbleFor(p.id, e, x, y);
      e.emo.setVisible(!!bub && !talk); if (bub && !talk) e.emo.setFrame(this.uiFrame(bub)).setPosition(x + 6, y - 14 + bob(t, p.id)).setDepth(y + 0.5);
      e.glow.setVisible(rank >= 4).setPosition(x, y - 8).setDepth(y - 0.4).setAlpha(0.35 + 0.15 * Math.sin(t * 3));
      if (p.ridingAs && !p.ridingAs.visible) { e.spr.setVisible(false); e.crest.setVisible(false); e.sh.setVisible(false); e.emo.setVisible(false); e.glow.setVisible(false); e.talk?.setVisible(false); continue; }
      e.spr.setVisible(true); e.crest.setVisible(true); e.sh.setVisible(true);
      if (p.id === this._me) { const b = bob(t); g.fillStyle(0xfdbe53, 1).fillRect(x - 2, y - 33 + b, 5, 1).fillRect(x - 1, y - 32 + b, 3, 1).fillRect(x, y - 31 + b, 1, 1); }
    }
    for (const [id, e] of this.ents) if (!seen.has(id)) { e.spr.destroy(); e.sh.destroy(); e.glow.destroy(); e.emo.destroy(); e.crest.destroy(); e.talk?.destroy(); e.name?.destroy(); e.nameSh?.destroy(); e.meme?.destroy(); this.ents.delete(id); }
    this.drawNames(me);

    while (this.oppSprites.length < this._opps.length) {
      const i = this.oppSprites.length, s = this.add.image(0, 0, 'atlas', 'icon_vc').setOrigin(0.5, 1).setInteractive();
      s.on('pointerdown', () => this.events.emit('opp-click', i)); this.oppSprites.push(s);
    }
    const hot = this._hot;
    this.oppSprites.forEach((s, i) => {
      const o = this._opps[i]; s.setVisible(!!o); if (!o) return;
      const x = Math.round(o.x * K), y = Math.round(o.y * K), markerY = y - 4 + bob(t, o.x);
      s.setTexture('atlas', OPP_ICON[o.kind] || 'icon_vc').setPosition(x, markerY).setDepth(y).setAlpha(o.taken ? 0.35 : 1);
      if (hot && !o.taken && (o.kind === 'vc' || o.kind === 'raid') && (o.x - hot.x) ** 2 + (o.y - hot.y) ** 2 <= hot.r ** 2) {
        const center = markerY - s.height / 2;
        g.lineStyle(1, 0xfdbe53, 0.35 + 0.12 * Math.sin(t * 4 + o.x)).strokeCircle(x, center, 11);
        sparkle(g, x, center, t, (o.x + o.y * 7) % 97, true);
      }
    });
    if (this._grid) this.drawGrid(cam.worldView); else this.gridG.clear();
    this.gradeImg.setVisible(this._grade && !this.gradeFX).setPosition(cam.worldView.centerX, cam.worldView.centerY).setDisplaySize(cam.worldView.width + 2, cam.worldView.height + 2);
  }
  /** Chat speech bubble: pixel font (ASCII; other characters show as '?'), wrapped, up to 40 characters, 5 s. */
  bubbleFor(id, e, x, y) {
    const s = this.says.get(id), now = this.time.now;
    if (!s || now - s.at > 5000 || this._noBubbles) { if (e.talk) { e.talk.destroy(); e.talk = null; } if (s) this.says.delete(id); return false; }
    if (s.shown !== s.text || !e.talk) {
      e.talk?.destroy(); s.shown = s.text;
      let clean = s.text.replace(/[^\x20-\x7e]/g, '?'); if (clean.length > 40) clean = clean.slice(0, 38) + '..';   // full text is in the log
      const txt = this.add.bitmapText(0, 0, 'mini', clean).setMaxWidth(60).setTint(0x3f2631), b = txt.getTextBounds().local;
      const w = Math.ceil(b.width) + 6, h = Math.ceil(b.height) + 4, g = this.add.graphics();
      g.fillStyle(0x3f2631).fillRect(-w / 2 - 1, -h - 4, w + 2, h + 2).fillStyle(0xffffff).fillRect(-w / 2, -h - 3, w, h);
      g.fillStyle(0x3f2631).fillTriangle(-3, -3, 3, -3, 0, 1).fillStyle(0xffffff).fillTriangle(-2, -4, 2, -4, 0, -1);
      txt.setPosition(Math.round(-w / 2 + 3), -h - 1);
      e.talk = this.add.container(0, 0, [g, txt]);
    }
    const fade = Math.min(1, (5000 - (now - s.at)) / 400);
    e.talk.setPosition(Math.round(x), Math.round(y - 30)).setDepth(6e4 + y * 1e-3).setAlpha(fade);
    return true;
  }
  drawGrid(v) {
    const g = this.gridG.clear().lineStyle(1, 0xffffff, 0.3), s = 16;
    for (let x = Math.floor(v.x / s) * s; x <= v.right; x += s) g.lineBetween(x, v.y, x, v.bottom);
    for (let y = Math.floor(v.y / s) * s; y <= v.bottom; y += s) g.lineBetween(v.x, y, v.right, y);
  }
}
