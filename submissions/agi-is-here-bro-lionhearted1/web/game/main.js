// AGI is here, bro browser client: the scenes and UI (web/render) wired to the server.
import { sfx } from '../render/sfx.js';
import { CityScene } from '../render/CityScene.js';
import { PitchScene } from '../render/PitchScene.js';
import { PoachScene } from '../render/PoachScene.js';
import { Minimap } from '../render/minimap.js';
import { Hud, money, readyText } from '../render/hud.js';
import { Chat } from '../render/chat.js';
import { UI, employeeName } from '../render/ui.js';
import { Screens } from '../render/screens.js';
import { Net, REASON, TIRED, RENT_MSG, BUY_MSG } from './net.js';
import { HypePad, clock } from './hypepad.js';
import { Rules, oppsNear } from './rules.js';
import { PitchGame } from './pitch.js';
import { PoachGame } from './poach.js';
import { Duels } from './duels.js';
import { wallGrid, wallOwners, cellOf } from './city.js';
import { N as CITY_N, VENUES } from '../render/cityplan.js';
import { lookFromName } from '../render/looks.js';
import { showTutorial, tutorialSeen, helpButton, preloadTutorials } from '../render/tutorial.js';
import { installRideApp } from '../render/rideapp.js';
import { HQScene } from '../render/HQScene.js';
import { setDayLength } from '../render/shaders.js';
import { EmoteBar } from '../render/emotes.js';
import { installPhone } from '../render/phone.js';
import { MEMES } from '../render/memes.js';
import { onMainRoad, roadPath, rideState, rideEnd, vehicleFor, smoothVehicleTime, rideReady } from '../render/rides.js';
import { Replay } from './replay.js';
import { Boot } from '../render/boot.js';

const titleCase = s => s.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
const SHOP = { FURNITURE: 0, CONSUMABLE: 1 }, STAFF_OP = { FIRE: 0, HIRE: 1, GHOST: 2 }, LAND_NEAR = 24;
const HQ_ROOMS = ['basement', 'cafe', 'cowork', 'penthouse', 'volcano'], STAFF = ['intern', 'dev', 'prompt', 'hr'];
const WORLD = 10000, TICK_MS = 50, SPEED = 100, RECENT_FACES = 512;
const COLD_EMAIL = ['Left on read.', 'A polite "not a fit right now".', 'They want a coffee chat!', 'A partner replied personally!', 'Term sheet energy!', 'A16-something wants a call!'];

class App {
  async boot() {
    const boot = new Boot({ config: 1, city: 6, fonts: 0.5, tutorials: 4, 'hq catalog': 0.5, icons: 0.5, sounds: 1, hq: 1 });   // the start screen (index.html): its bar follows these downloads, then it opens onto the city
    this.cfg = await boot.track('config', 1, fetch('/data/ceo.json').then(r => r.json()));
    this.rules = new Rules(this.cfg);
    setDayLength(this.cfg.client.day_minutes);
    this.ranks = this.cfg.ranks;
    this.game = new Phaser.Game({ type: Phaser.AUTO, parent: 'game', backgroundColor: '#1d2b3a', pixelArt: true, roundPixels: true,
      scale: { mode: Phaser.Scale.RESIZE, width: innerWidth, height: innerHeight }, scene: [CityScene] });
    this.game.scene.add('PitchScene', PitchScene); this.game.scene.add('PoachScene', PoachScene); this.game.scene.add('HQScene', HQScene);
    boot.follow('city', 6, () => this.city?.plan ? 1 : Math.min(0.95, this.city?.load?.progress || 0));
    boot.track('fonts', 0.5, document.fonts?.ready);
    preloadTutorials(boot.part('tutorials', 4));
    this.hqCat = await boot.track('hq catalog', 0.5, fetch('assets/hq_catalog.json').then(r => r.json())); this.hqItems = this.cfg.shop.items.map(i => i.id);
    this.thumbs = {}; this.loadThumbs();
    this.ui = new UI({ base: 'assets/' });
    this.hud = new Hud({ base: 'assets/', ui: this.ui });
    this.screens = new Screens({ ui: this.ui });
    boot.track('icons', 0.5, Promise.all([this.ui.atlas, this.ui.iconsReady].filter(Boolean)));
    boot.track('sounds', 1, sfx.raw);   // undefined when the browser has no Web Audio: done at once
    this.chat = new Chat({ base: 'assets/', maxBytes: this.cfg.chat.max_bytes, cooldownMs: this.cfg.chat.cooldown_ticks * TICK_MS });
    this.hud.attachChat(this.chat);
    this.net = new Net();
    // round trip from a MOVE to the tick that acknowledges it: how far ahead of the server our own prediction may run
    this.rtt = 0; this.moveAt = null;
    const move = this.net.move.bind(this.net);
    this.replay = new Replay({ speed: SPEED, world: WORLD, tickMs: TICK_MS });
    this.net.move = (seq, dx, dy) => {
      this.moveAt = { seq, at: performance.now() };
      this.replay.sent(seq, dx, dy, this.moveAt.at);
      move(seq, dx, dy);
    };
    this.pitch = new PitchGame(this); this.poach = new PoachGame(this); this.duels = new Duels(this);
    this.miniEl = document.getElementById('mini'); this.pingEl = document.getElementById('ping'); this.mapTag = document.getElementById('maptag'); this.promptEl = document.getElementById('prompt');
    this.menuEl = document.getElementById('game-menu');
    this.hud.bar.append(this.menuEl);
    this.pad = new HypePad(this, lookFromName);
    this.reset();
    this.wire();
    await new Promise(r => { const c = () => this.city?.plan ? r() : setTimeout(c, 50); c(); });
    this.minimap = new Minimap(this.city.plan, this.miniEl);
    this.walls = wallGrid(this.city.plan); this.wallOwner = wallOwners(this.city.plan);
    this.city.setNames({ near: 90, max: 12 });
    // The title tour runs before a player has joined and started receiving server ticks.
    this.city.setClock(() => this.me.id ? (this.vehicleTime ?? this.clock()) : (this.tour ?? 0));
    this.surge = installRideApp(this.hud, {
      plan: () => this.city.plan, me: () => ({ x: this.me.rx, y: this.me.ry }), ride: () => this.ride,
      clock: () => this.vehicleTime ?? this.clock(), base: 'assets/',
      vehicles: () => this.cfg.rides.vehicles.map(v => ({ type: v.type, mode: v.mode, name: titleCase(v.type), fare: v.fare * 1000 })),
      places: () => [...(this.hot ? [{ name: 'Demo Day', x: this.hot.x, y: this.hot.y, tag: 'LIVE' }] : []), ...VENUES.map(v => ({ name: v.name, x: v.x, y: v.y }))],
    });
    this.surge.on('book', b => this.book(b));
    this.emotes = new EmoteBar({ base: 'assets/', blocked: () => this.busy() || this.onTitle });
    this.emotes.addEventListener('emote', e => { const i = MEMES.findIndex(m => m.id === e.detail.meme); if (i >= 0) this.net.emote(i); });
    installPhone(this);
    this.applySettings(this.screens.settingsNow);
    setInterval(() => {                                    // HQ cash ready counts up on screen: text only, no messages, no rebuild
      const st = this.hqStats, el = this.hud.isOpen && this.hud.tab === 'hq' && (st?.incomePerMin || st?.energyPerHour) && document.querySelector('.hc [data-ready]');
      if (!el) return;
      const ready = this.readyNow() * 1000, energy = this.energyReadyNow(); el.textContent = readyText(ready, energy, st.energyPerHour);
      const b = document.querySelector('.hc [data-collect]'); if (b) b.disabled = !(ready > 0 || energy > 0);
    }, 1000);
    this.game.events.on('step', () => this.frame());
    // a click on an overlay (a panel, the map, a meme) must not also reach the world underneath
    addEventListener('pointerdown', e => { this.downOnWorld = e.target === this.game.canvas; }, true);
    this.city.events.on('player-click', id => this.downOnWorld && this.inspect(id));
    this.city.events.on('opp-click', i => this.downOnWorld && this.clickOpp(this.opps[i]));
    // the HQ art used to load after you entered the city; now the start screen waits for it (the poach music still
    // downloads after you join, in warmUp, so it doesn't slow the start screen)
    { const sc = this.city; if (!sc.textures.exists('hq')) { sc.load.atlas('hq', 'assets/hq.png', 'assets/hq.json'); sc.load.json('hq_catalog', 'assets/hq_catalog.json'); sc.load.start(); } }
    boot.follow('hq', 1, () => this.city.textures.exists('hq') ? 1 : 0);
    await boot.ready(25000);
    await boot.reveal(() => this.title({ intro: true }));   // the name card drops in as the iris opens
  }

  get city() { return this.game.scene.getScene('CityScene'); }
  settings() { return this.screens.settingsNow; }

  reset() {
    this.me = { id: 0, x: 5000, y: 5000, rx: 5000, ry: 5000, flags: 0, name: '', look: 0, dir: 'down' };
    this.ents = new Map(); this.recentFaces = new Map(); this.co = { cash: 0, rp: 0, rank: 0, oppSeed: 0, earned: 0 }; this.tick = 0; this.tickAt = performance.now();
    this.hot = null; this.opps = []; this.taken = new Set(); this.keys = new Set(); this.moveSeq = 0; this.sentDir = [0, 0];
    this.replay.reset(); this.moveAt = null; this.rtt = 0; this.vehicleTime = null;
    this.minigame = null; this.active = null; this.useSeq = 0; this.full = false; this.lastAxis = 'x'; this.joy = null;
    this.pad.reset(); this.hud.set({ market: { scam: null } });
    this.ride = null; this.departingRide = null; this.booking = null; this.owned = null; this.hqStats = null; this.staff = null; this.others = new Map(); this.layerSeq = 0; this.city?.setRides([]);
  }

  // ------------------------------------------------------------ title and connection

  async title({ intro = false } = {}) {
    this.onTitle = true; this.gameUi(false); this.city.setMe(-1); this.city.setPlayers([]);
    let name = localStorage.getItem('agiisherebro.name') || '', look;
    for (;;) {
      const shown = this.screens.title({ name, version: 'v0.2', intro }); intro = false;
      ({ name, look } = await shown);
      const problem = this.rules.nameProblem(name);
      if (!problem) break;
      this.ui.toast(problem, 'bad', 3200);
    }
    this.onTitle = false;
    this.connect(name.trim());
  }

  connect(name) {
    this.screens.loading('Connecting to the city...');
    this.pendingName = name;
    this.net.connect(name);
    clearTimeout(this.welcomeWait);
    this.welcomeWait = setTimeout(() => {          // over the bridge's UDP link a dead server never closes the socket
      if (this.me.id) return;
      this.net.close(); this.screens.hideLoading(); this.lost('Could not reach the city. Is the server running?');
    }, 10000);
  }

  async lost(reason) {
    if (this.lostShown) return;                        // the frame loop and the socket can both report it: one modal
    this.lostShown = true;
    this.minigame && this.closeAllGames();
    this.gameUi(false);
    await this.screens.disconnected(reason);
    this.lostShown = false;
    this.reset();
    this.connect(this.pendingName);
  }

  gameUi(on) {
    for (const el of [this.hud.bar, this.hud.btn, this.chat.el, this.miniEl, this.mapTag, this.menuEl, this.emotes?.el]) if (el) el.style.display = on ? '' : 'none';
    const inMinigame = ['PitchScene', 'PoachScene', 'DuelScene'].includes(this.minigame);
    this.pingEl.style.display = on || inMinigame ? '' : 'none';
    this.pingEl.classList.toggle('in-minigame', inMinigame);
    if (!on) { this.hud.close(); this.promptEl.style.display = 'none'; }
  }

  applySettings(s) { this.city?.setGrade?.(s.grade); this.city?.setBubbles?.(s.bubbles); this.miniEl.style.visibility = this.mapTag.style.visibility = s.minimap ? '' : 'hidden'; }

  // ------------------------------------------------------------ messages

  wire() {
    const on = (t, f) => this.net.addEventListener(t, e => f(e.detail));
    on('close', () => { if (!this.onTitle) this.lost(); });
    on('welcome', w => {
      clearTimeout(this.welcomeWait);
      if (!this.warmed) { this.warmed = true; setTimeout(() => this.warmUp(), 2500); }
      Object.assign(this.me, { id: w.id, x: w.x, y: w.y, rx: w.x, ry: w.y, name: w.name, look: lookFromName(w.name) });
      this.setTick(w.tick);
      this.screens.hideLoading(); this.gameUi(true); this.city.setMe(w.id); this.city.setCameraTarget(null);
      if (w.name !== this.pendingName) this.ui.toast(`That name was not allowed, you are ${w.name}`, 'bad', 4000);
      else this.ui.toast(`Welcome to the city, ${w.name}!`, 'gold');
      localStorage.setItem('agiisherebro.name', this.pendingName);
      this.syncHud();
      if (!tutorialSeen('welcome')) showTutorial(this.ui, 'welcome');
    });
    on('state', s => {
      for (const r of s.recs) {
        if (r.id === this.me.id) continue;
        const e = this.ents.get(r.id);
        if (!e || Number.isNaN(e.rx)) {
          // The first position on re-entry sets a baseline. The jump across the unseen area is not movement.
          this.ents.set(r.id, { ...r, rx: r.x, ry: r.y, name: e?.name ?? '', face: this.recentFaces.get(r.id) });
          this.recentFaces.delete(r.id);
          continue;
        }
        const dx = r.x - e.x, dy = r.y - e.y;
        if (dx || dy) e.face = Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down');
        e.x = r.x; e.y = r.y; e.flags = r.flags;
      }
    });
    on('leave', l => {
      for (const id of l.ids) {
        const face = this.ents.get(id)?.face;
        if (face) {
          this.recentFaces.set(id, face);
          if (this.recentFaces.size > RECENT_FACES) this.recentFaces.delete(this.recentFaces.keys().next().value);
        }
        this.ents.delete(id);
      }
    });
    on('info', i => { const e = this.ents.get(i.id); if (e) e.name = i.name; else this.ents.set(i.id, { id: i.id, x: 0, y: 0, rx: NaN, ry: NaN, flags: 0, name: i.name }); });
    on('tickEnd', t => {
      if (((t.tick - this.tick) | 0) < 0) return;
      this.setTick(t.tick);
      Object.assign(this.me, { x: t.x, y: t.y, flags: t.flags });
      const m = this.moveAt;
      if (m && t.seq === m.seq) { const sample = this.tickAt - m.at; this.rtt = this.rtt ? this.rtt * 0.8 + sample * 0.2 : sample; this.moveAt = null; }
      this.replay.ack(t.seq, t.x, t.y, this.tickAt, this.rtt, t.tick);
    });
    on('hotspot', h => { const moved = this.hot && (this.hot.x !== h.x || this.hot.y !== h.y); this.hot = h; if (moved) this.chat.push({ kind: 'system', text: 'Demo Day moved! Check the map (M).' }); });
    on('result', r => this.ui.toast(`Cold email: ${COLD_EMAIL[r.outcome] || 'sent.'}`, r.outcome >= 3 ? 'gold' : 'info'));
    on('reject', r => {
      if (r.op === 0xb5 && this.booking?.started) { if (r.reason !== 12 || ++this.booking.tries > 10) { this.booking = null; return this.ui.toast('The ride could not start. Try again.', 'bad'); } return setTimeout(() => this.booking && this.net.rideStart(this.booking.v, this.booking.to.x, this.booking.to.y), 100); }
      if (r.op === 0xaf) {        // the server refused the save: the draft stays, so it can be fixed
        this.hqSaving = false; this.hqTeam?.();
        this.ui.toast(r.reason === 18 ? `Not saved: ${this.hqSeats()} desks for a team of ${this.team()}. Add desks or fire someone` : r.reason === 12 ? 'Not saved: wait a second and try again' : 'Not saved: this layout uses furniture you do not own', 'bad', 4000);
      } if (r.op === 0xa8 || r.op === 0xae) this.ui.toast(r.reason === 12 ? 'Slow down a little' : 'That message cannot be sent', 'bad'); });
    on('company', c => this.onCompany(c));
    on('chat', c => {
      if (c.text[0] === '\x02') return this.rideSeen(c.from, c.text.slice(1));
      if (c.text[0] === '\x01') {
        const m = MEMES[+c.text.slice(1)]; if (!m) return;
        const d = this.duels.live, side = !d ? -1 : c.from === this.me.id ? 0 : c.from === d.opp.opp ? 1 : -1;
        if (side >= 0) this.duels.ui.emote(side, m.id); else this.city.emote(c.from, m.id);
        return;
      }
      const self = c.from === this.me.id, e = this.ents.get(c.from);
      this.chat.push({ id: c.from, from: self ? 'You' : e?.name || 'someone', text: c.text, rank: (self ? this.me.flags : e?.flags || 0) & 7, self });
      this.city.say(c.from, c.text);
    });
    on('gameStart', g => this.startGame(g));
    on('gameResult', r => this.active?.settle(r));
    on('gameReject', r => {
      if (this.active && !this.active.ended) return;
      if (this.active) return this.active.settle(r);
      if (r.reason === TIRED) {         // not taken: it is still there once energy refills
        const p = this.opps.find(o => o.id === this.claiming); this.claiming = null;
        return this.ui.toast(`Too tired, refills in ${clock(this.pad.waitFor(this.pad.costOf(p?.kind)))}`, 'bad');
      }
      if (this.claiming) { this.taken.add(this.claiming); this.claiming = null; }
      this.ui.toast({ 1: 'Finish what you are doing first', 2: 'Walk closer', 3: 'Someone beat you to it!', 4: 'That one just expired', 6: 'They left' }[r.reason] || `Not now (${REASON[r.reason]})`, 'bad');
    });
    on('inspectCard', c => this.showProfile(c));
    on('rent', r => this.rented(r));
    on('hqLayout', l => this.openHq(l));
    on('buy', b => b.status ? this.ui.toast(BUY_MSG[b.status] || 'Not now', 'bad') : this.ui.toast('Bought!', 'gold'));
    on('owned', o => { this.owned = o; this.syncHud(); this.hqEl && this.hqTray?.(); });
    on('hqStats', h => { this.hqStats = { ...h, at: performance.now() }; this.syncHud();
      if (this.hqSaving) { this.hqSaving = false; this.hqDirty = false; this.hqSaved = this.hqDraft(); this.myHq = this.hqSaved; this.hqTeam?.(); this.ui.toast('HQ saved', 'gold'); } });
    on('staff', piece => {
      if (piece.flags & 1) this.staffIn = { seats: piece.seats, team: [], waiting: [] };
      if (!this.staffIn) return;
      this.staffIn[piece.list ? 'waiting' : 'team'].push(...piece.people);
      if (!(piece.flags & 2)) return;
      const st = this.staffIn; this.staffIn = null;
      const was = this.waiting(), had = this.staff ? this.team() : null; this.staff = st; this.syncHud(); this.hqEl && this.hqTeam?.();
      if (had !== null && this.team() > had) this.ui.toast(`+${this.team() - had} hire${this.team() - had > 1 ? 's' : ''} joined your team (${this.team()}/${st.seats} desks)`, 'gold', 3500);
      if (this.waiting() > was) this.staffPrompt();
    });
    on('duelOffer', o => this.duels.offer(o));
    on('duelDeclined', d => this.duels.declined(d));
    on('duelTerms', t => this.duels.terms(t));
    on('duelStart', s => this.duels.start(s));
    on('duelOpp', o => this.duels.opponent(o));
    on('duelEnd', e => this.duels.end(e));

    this.chat.addEventListener('send', e => this.net.chat(e.detail.text));
    this.chat.addEventListener('inspect', e => this.inspect(e.detail.id));
    this.chat.input.addEventListener('focus', () => this.keys.clear());
    this.hud.addEventListener('profile', () => this.inspect(this.me.id));
    this.hud.addEventListener('inspect', e => this.inspect(e.detail.id));
    this.hud.addEventListener('hq', () => this.visitHq(this.me.id));
    this.hud.addEventListener('buy', e => { const [k, i] = e.detail.id.split(':'); this.net.buy(k === 'c' ? SHOP.CONSUMABLE : SHOP.FURNITURE, +i); });
    this.hud.addEventListener('use', e => this.net.useItem(+e.detail.id.split(':')[1]));
    this.hud.addEventListener('collect', () => this.net.hqCollect(true));
    this.hud.addEventListener('fire', e => this.staffPrompt(true));
    this.hud.addEventListener('hire', e => this.staffPrompt(true));
    this.hud.addEventListener('ghost', e => this.staffPrompt(true));
    this.hud.addEventListener('team', () => this.staffPrompt(true));
    this.hud.addEventListener('intro', () => { this.hud.close(); showTutorial(this.ui, 'welcome', { force: true }); });
    this.hud.addEventListener('view', e => { if (e.detail.tab === 'hq') this.net.hqCollect(false); });
    this.screens.addEventListener('settings', e => this.applySettings(e.detail));
    this.miniEl.addEventListener('click', () => this.toggleMap());
    this.mapTag.addEventListener('click', e => { e.currentTarget.blur(); this.toggleMap(); });
    this.menuEl.addEventListener('click', () => {
      this.keys.clear();
      this.menu();
    });

    addEventListener('keydown', e => this.keyDown(e));
    addEventListener('keyup', e => this.keys.delete(e.key.toLowerCase()));
    addEventListener('blur', () => this.keys.clear());
    const el = document.getElementById('game');
    el.addEventListener('touchstart', e => { if (this.phone?.on) return; const t = e.touches[0]; this.joy = { x0: t.clientX, y0: t.clientY, dx: 0, dy: 0 }; });
    el.addEventListener('touchmove', e => { const t = e.touches[0]; if (this.joy && !this.phone?.on) { this.joy.dx = t.clientX - this.joy.x0; this.joy.dy = t.clientY - this.joy.y0; } e.preventDefault(); }, { passive: false });
    el.addEventListener('touchend', () => { if (!this.phone?.on) this.joy = null; });
    this.promptEl.addEventListener('click', () => this.claimNearest());
  }

  setTick(t) { this.tick = t; this.tickAt = performance.now(); }

  onCompany(c) {
    const before = this.co;
    this.co = c;
    if (before.oppSeed && c.rank !== before.rank) {
      const t = this.ranks[c.rank].title;
      if (c.rank > before.rank) this.ui.toast(`Promoted to ${t}!`, 'gold', 4000); else this.ui.toast(`Demoted to ${t}`, 'bad', 3200);
    }
    this.syncHud();
  }

  /** HQ cash ready now, counted up locally from the last S_HQ_STATS (accrued + rate x elapsed, capped), like energy. */
  readyNow() {
    const h = this.hqStats; if (!h) return 0;
    const rate = h.incomePerMin || 0, cap = rate * this.cfg.shop.accrue_cap_minutes;
    return Math.min(Math.max(cap, h.cashReady), h.cashReady + Math.floor(rate * (performance.now() - h.at) / 60000));
  }

  /** The ping badge: the round trip of our own moves (no extra messages), red and flashing when it's high. */
  showPing(sinceTick) {
    const el = this.pingEl; if (!el) return;
    const ms = Math.round(this.rtt), stalled = sinceTick > 1500;
    const [text, cls] = stalled ? ['SERVER NOT ANSWERING', 'bad'] : !ms ? ['PING --', ''] : ms >= 300 ? [`HIGH PING ${ms} ms`, 'bad'] : [`PING ${ms} ms`, ms >= 150 ? 'warn' : ''];
    if (el.textContent !== text) el.textContent = text;
    el.classList.toggle('warn', cls === 'warn');
    el.classList.toggle('bad', cls === 'bad');
  }

  /** HQ energy ready now, counted up the same way (energy per hour, the same cap in minutes). */
  energyReadyNow() {
    const h = this.hqStats; if (!h) return 0;
    const rate = h.energyPerHour || 0, cap = Math.floor(rate * this.cfg.shop.accrue_cap_minutes / 60);
    return Math.min(Math.max(cap, h.energyReady), h.energyReady + Math.floor(rate * (performance.now() - h.at) / 3600000));
  }

  /** Your own card: energy now, how fast it refills, and desks. */
  /** Free pieces of an item: the most any room up to yours gave (they stay yours as you rank up). */
  freeOf(item) { return Math.max(0, ...item.free.slice(0, (this.co.rank || 0) + 1)); }

  myTiles() {
    const e = this.pad?.energyNow?.(), tiles = [];
    if (e) { const perMin = e.regenMs ? 60000 / e.regenMs : 0;
      tiles.push({ icon: 'energy_pallet', v: `${e.value}/${e.max}`, l: 'ENERGY' }, { icon: 'energy_pallet', v: `+${perMin >= 10 ? Math.round(perMin) : perMin.toFixed(1)}/min`, l: 'ENERGY REFILL' }); }
    if (this.staff) tiles.push({ icon: 'desks', v: `${this.team()}/${this.staff.seats}`, l: 'DESKS' });
    return tiles;
  }

  syncHud() {
    const sh = this.cfg.shop, own = this.owned || { furniture: [], held: [] }, st = this.hqStats || {};
    const fx = e => [e.income_per_min && `+$${e.income_per_min}K/min`, e.energy_per_hour && `+${e.energy_per_hour} energy/h`, e.energy_max && `+${e.energy_max} max energy`,
      e.regen_pct && `${e.regen_pct}% faster refill`, e.income_pct && `+${e.income_pct}% game cash`].filter(Boolean).join(', ');
    const shop = [
      ...sh.items.map((it, i) => ({ s: it, i })).filter(({ s }) => s.sale !== false && this.hqCat?.items[s.id]).map(({ s, i }) => ({ id: `f:${i}`, name: this.hqCat.items[s.id].name,
        desc: [fx(s.effects || {}) || 'Decoration', this.freeOf(s) ? `${this.freeOf(s)} free with your HQ` : ''].filter(Boolean).join(' - '), price: s.price * 1000, min_rank: s.min_rank, icon: 'desks', img: this.thumbs?.[s.id], owned: own.furniture[i] || 0 })),
      ...sh.consumables.map((c, i) => ({ id: `c:${i}`, name: c.name, desc: [c.energy && `+${c.energy} energy`, c.cash && `+$${c.cash}K`].filter(Boolean).join(', '), price: c.price * 1000, min_rank: c.min_rank, icon: c.id, owned: own.held[i] || 0 })),
    ];
    const items = [...sh.consumables.map((c, i) => ({ id: `c:${i}`, name: c.name, desc: shop.find(x => x.id === `c:${i}`).desc, icon: c.id, kind: 'consumable', count: own.held[i] || 0 })),
      ...sh.items.map((it, i) => ({ it, i, n: own.furniture[i] || 0 })).filter(x => x.n && this.hqCat?.items[x.it.id]).map(({ it, i, n }) => ({ id: `f:${i}`, name: this.hqCat.items[it.id].name,
        desc: fx(it.effects || {}) || 'Decoration', img: this.thumbs?.[it.id], kind: 'furniture', count: n, placed: (this.myHq || []).filter(e => e[0] === i).length }))];
    this.hud.set({ wallet: { name: this.me.name || 'You', cash: this.co.cash * 1000, rp: this.co.rp, rank: this.co.rank || 0, ranks: this.ranks }, profile: this.myProfile(), shop,
      inventory: { items, slots: 4 }, company: { income_per_min: (st.incomePerMin || 0) * 1000, accrued: this.readyNow() * 1000, energy_per_hour: st.energyPerHour || 0, energy_ready: this.energyReadyNow(), ...this.teamHud() } });
  }

  // ------------------------------------------------------------ profiles, inspect, duels

  lookOf(id) { if (id === this.me.id) return this.me.look; const n = this.ents.get(id)?.name; return n ? lookFromName(n) : id % 4; }
  nameOf(id) { return id === this.me.id ? this.me.name : this.ents.get(id)?.name || 'They'; }
  record(c) { return { pitch: [c.pitchWon || 0, c.pitchLost || 0], raids: [c.raids || 0, 0], duels: [c.duelWon || 0, c.duelLost || 0], bestWpm: c.bestWpm || 0 }; }
  myProfile() {
    const c = this.co;
    return { id: this.me.id, name: this.me.name || 'You', p: this.me.look, rank: c.rank, rp: c.rp, ranks: this.ranks, since: 'today', earned: c.earned * 1000, cash: c.cash * 1000,
      employees: this.team(), record: this.record(c), self: true, income: (this.hqStats?.incomePerMin || 0) * 1000, tiles: this.myTiles() };
  }
  profileFor(id, c) {
    return { id, name: c.name, p: this.lookOf(id), rank: c.rank, rp: c.rp, ranks: this.ranks, earned: (c.earned || 0) * 1000, employees: c.hires || 0, record: this.record(c) };
  }
  inspect(id) {
    if (this.busy()) return;
    id = +id;
    if (id === this.me.id || !id) return this.ui.profile(this.myProfile());
    this.net.inspect(id);
  }
  async showProfile(card) {
    const p = { ...this.profileFor(card.id, card), actions: [{ label: 'VISIT HQ', value: 'visit' }] };
    const v = await this.ui.profile(p);
    if (v === 'duel') this.duels.challenge(p);
    if (v === 'visit') this.visitHq(card.id);
  }

  // ------------------------------------------------------------ opportunities and minigames

  busy() { return !!this.minigame || this.duels.active; }

  updateOpps() {
    if (!this.co.oppSeed) return;
    const o = this.cfg.opportunities, t = this.serverTick();
    const key = `${Math.floor(t / o.window_ticks)}:${Math.floor(this.me.x / o.region)}:${Math.floor(this.me.y / o.region)}:${this.hot?.x}`;
    if (key !== this.oppKey) {
      if (this.oppKey?.split(':')[0] !== key.split(':')[0]) this.taken.clear();
      this.oppKey = key;
      this.opps = oppsNear(o, this.co.oppSeed, t, this.me.x, this.me.y, this.hot, 10000, (x, y) => this.walls[cellOf(y) * CITY_N + cellOf(x)] === 1);
    }
    const busyNear = (x, y) => { for (const e of this.ents.values()) if ((e.flags >> 3 & 3) && (e.x - x) ** 2 + (e.y - y) ** 2 < 30 * 30) return true; return false; };
    for (const p of this.opps) p.taken = this.taken.has(p.id) || busyNear(p.x, p.y);
    this.city.setOpportunities(this.opps.map(p => ({ x: p.x, y: p.y, kind: p.kind ? 'raid' : 'vc', taken: p.taken })));
  }
  serverTick() { return this.tick + Math.floor((performance.now() - this.tickAt) / TICK_MS); }

  nearestOpp() {
    const r = this.cfg.opportunities.claim_range - 4;
    let best = null, bd = r * r;
    for (const p of this.opps) { const d = (p.x - this.me.x) ** 2 + (p.y - this.me.y) ** 2; if (!p.taken && d <= bd) { best = p; bd = d; } }
    return best;
  }
  claimNearest() { const p = this.nearestOpp(); if (p) this.claim(p); }
  clickOpp(p) {
    if (!p || this.busy()) return;
    if ((p.x - this.me.x) ** 2 + (p.y - this.me.y) ** 2 > (this.cfg.opportunities.claim_range - 4) ** 2) return this.ui.toast(p.kind ? 'Walk up to the rival office to raid it' : 'Walk up to the VC table to pitch', 'info');
    this.claim(p);
  }
  async claim(p) {
    if (this.busy() || p.taken || this.ride) return;
    this.stop();
    const game = p.kind ? 'poach' : 'pitch';
    if (!tutorialSeen(game) && await showTutorial(this.ui, game) && (this.busy() || p.taken)) return;
    this.claiming = p.id;
    this.net.claim(p.id);
  }

  startGame(g) {
    this.claiming = null;
    this.active = g.kind === 0 ? this.pitch : this.poach;
    if (g.kind === 0) this.game.scene.getScene('PitchScene').setCeoLook(this.me.look);
    this.minigameOpened(g.kind === 0 ? 'PitchScene' : 'PoachScene');
    this.active.start(g);
  }
  afterGame() { this.active = null; }

  minigameOpened(key) {
    this.minigame = key; this.stop(); this.keys.clear();
    if (key !== 'HQScene') this.help = helpButton(this.ui, { PitchScene: 'pitch', PoachScene: 'poach' }[key] || 'duel', { style: 'position:fixed;top:10px;right:10px;z-index:40' });
    this.game.scene.pause('CityScene'); this.city.scene.setVisible(false);
    this.gameUi(false);
  }
  minigameClosed() {
    sfx.loopStop();   // the crowd never claps on into the city
    if (!this.minigame) return;
    this.minigame = null; this.help?.remove(); this.help = null;
    if (this.promptLater) { this.promptLater = false; setTimeout(() => this.staffPrompt(), 400); }
    this.game.scene.resume('CityScene'); this.city.scene.setVisible(true);
    this.gameUi(true);
  }
  closeAllGames() {
    if (this.minigame === 'HQScene') return this.hqOwner === this.me.id ? this.leaveHqAsk() : this.leaveHq();
    if (this.active && !this.active.ended) this.active.close();
    if (this.duels.active) { this.duels.ui.close(); this.duels.live = null; }
    this.minigameClosed();
  }

  // ------------------------------------------------------------ input and movement

  keyDown(e) {
    if (this.onTitle || this.chat.isTyping || this.hud.isTyping || this.duels.ui.isTyping || document.querySelector('.ui-back, .sc-title')) return;
    if (this.minigame) { if (e.key === 'Escape' && this.duels.active) this.duels.quit(); return; }
    const k = e.key.toLowerCase();
    if (e.target === this.menuEl && (k === 'enter' || k === ' ' || k === 'tab')) return;
    if (k === 'enter') { e.preventDefault(); this.chat.open(); return; }
    if (k === 'tab') { e.preventDefault(); this.hud.toggle(); return; }
    if (k === 'm') return this.toggleMap();
    if (k === 'e' || k === ' ') { e.preventDefault(); return this.claimNearest(); }
    if (k === 'u') { this.net.send(3, w => w.u32(++this.useSeq)); return; }
    if (k === 'escape') {
      if (this.hud.isOpen) return this.hud.close();
      if (this.full) return this.toggleMap();
      return this.menu();
    }
    if (['arrowleft', 'arrowright', 'a', 'd'].includes(k)) this.lastAxis = 'x';
    if (['arrowup', 'arrowdown', 'w', 's'].includes(k)) this.lastAxis = 'y';
    this.keys.add(k);
  }

  async menu() {
    if (await this.screens.menu() === 'leave') { this.onTitle = true; this.net.close(); this.reset(); this.title(); }
  }

  toggleMap() { this.full = !this.full; this.miniEl.classList.toggle('full', this.full); this.miniEl.width = this.full ? Math.min(innerWidth, innerHeight) : 240; this.miniEl.height = this.miniEl.width;
    this.mapTag.classList.toggle('full', this.full); this.mapTag.textContent = this.full ? 'CLOSE MAP (M)' : 'OPEN MAP (M)'; }

  stop() { if (this.sentDir[0] || this.sentDir[1]) { this.sentDir = [0, 0]; this.net.move(++this.moveSeq, 0, 0); } }

  steer() {
    const K = this.keys, typing = this.chat.isTyping || this.hud.isTyping || !!document.querySelector('.ui-back');
    let dx = 0, dy = 0;
    if (!typing && !this.minigame && !this.onTitle) {
      dx = (K.has('arrowright') || K.has('d')) - (K.has('arrowleft') || K.has('a'));
      dy = (K.has('arrowdown') || K.has('s')) - (K.has('arrowup') || K.has('w'));
      if (this.joy && Math.hypot(this.joy.dx, this.joy.dy) > 12) { const j = this.joy; [dx, dy] = Math.abs(j.dx) > Math.abs(j.dy) ? [Math.sign(j.dx), 0] : [0, Math.sign(j.dy)]; }
      else if (dx && dy) { if (this.lastAxis === 'x') dy = 0; else dx = 0; }
    }
    if ((dx || dy) && this.blockedAhead(dx, dy)) { dx = 0; dy = 0; }
    if (dx !== this.sentDir[0] || dy !== this.sentDir[1]) { this.sentDir = [dx, dy]; this.net.move(++this.moveSeq, dx, dy); }
    if (dx || dy) this.me.dir = dx ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down');
  }

  /** Buildings are walls on the server too (terrain.txt); stopping just short of them keeps prediction from
   *  running into a wall the server will refuse. You can always walk out of one. */
  wallAt(x, y) {
    if (x < 0 || y < 0 || x >= WORLD || y >= WORLD) return false;
    const i = cellOf(y) * CITY_N + cellOf(x);
    if (!this.walls?.[i]) return false;
    const hide = this.city.city?.hide;
    return !(hide && hide(this.wallOwner.get(i)));
  }
  blockedAhead(dx, dy) {
    const { rx, ry } = this.me, AHEAD = 12, SIDE = 6;
    if (this.wallAt(rx, ry)) return false;
    const ax = rx + dx * AHEAD, ay = ry + dy * AHEAD;
    return dx ? [ay - SIDE, ay, ay + SIDE].some(y => this.wallAt(ax, y)) : [ax - SIDE, ax, ax + SIDE].some(x => this.wallAt(x, ay));
  }

  // ------------------------------------------------------------ per frame

  frame() {
    const c = this.city;
    if (!c?.plan) return;
    const now = performance.now(), dt = Math.min(0.1, (now - (this.last || now)) / 1000); this.last = now;
    if (this.onTitle || !this.me.id) {
      this.tour = (this.tour || 0) + dt;
      c.setCameraTarget(5000 + Math.cos(this.tour * 0.05) * 700, 5000 + Math.sin(this.tour * 0.05) * 500);
      return;
    }
    if (now - this.tickAt > 5000) { this.net.close(); this.lost('The city stopped answering. The server may have restarted.'); return; }
    if (now - (this.pingShownAt || 0) > 500) { this.pingShownAt = now; this.showPing(now - this.tickAt); }
    const t = this.clock(now), k = 1 - Math.exp(-dt * 14), me = this.me;
    this.vehicleTime = smoothVehicleTime(this.vehicleTime, t, dt);
    let vehicle = null;
    if (this.ride && rideReady(this.ride)) {
      const shown = rideState(this.ride, this.vehicleTime);
      this.autopilot(shown);
      if (this.ride) {
        me.rx = shown.rider.x; me.ry = shown.rider.y;
        if (!shown.rider.visible) vehicle = { ...shown.vehicle, fly: this.ride.mode === 'fly' };
      }
    }
    if (!this.ride) {
      this.steer();
      this.replay.step(me, dt, now, ...this.sentDir);
    }
    const list = [{ id: me.id, x: me.rx, y: me.ry, flags: me.flags, name: me.name, look: me.look,
      face: this.ride ? undefined : me.dir,
      walking: this.ride ? undefined : this.sentDir.some(Boolean) }];
    for (const e of this.ents.values()) {
      if (Number.isNaN(e.rx)) continue;
      if (Math.abs(e.x - e.rx) > 60 || Math.abs(e.y - e.ry) > 60) { e.rx = e.x; e.ry = e.y; }
      // ease toward the server position, then land on it: the city animates walking for any change at all
      e.rx = Math.abs(e.x - e.rx) < 0.1 ? e.x : e.rx + (e.x - e.rx) * k;
      e.ry = Math.abs(e.y - e.ry) < 0.1 ? e.y : e.ry + (e.y - e.ry) * k;
      list.push({ id: e.id, x: e.rx, y: e.ry, flags: e.flags, name: e.name, look: e.name ? lookFromName(e.name) : e.id % 4, face: e.face });
    }
    if (!this.minigame) {
      c.setPlayers(list);
      if (this.hot) c.setHotspot(this.hot.x, this.hot.y, this.hot.r);
      c.setRides(this.ridesNow(this.vehicleTime));
      this.updateOpps();
      const near = !this.busy() && this.nearestOpp();
      this.promptEl.style.display = near ? '' : 'none';
      if (near) this.promptEl.textContent = near.kind ? 'E  RAID THE RIVAL OFFICE' : 'E  PITCH TO THE VCs';
    }
    const every = 1200, jumpIn = (every - this.serverTick() % every) * TICK_MS / 1000;
    this.minimap.draw({ me: { x: vehicle?.x ?? me.rx, y: vehicle?.y ?? me.ry, dir: me.dir, vehicle }, players: list.slice(1), hotspot: this.hot,
      opps: this.opps.map(p => ({ x: p.x, y: p.y, kind: p.kind ? 'raid' : 'vc', taken: p.taken })), jumpIn, full: this.full, font: 'KenneyPixel', t: now / 1000 });
  }

  // ------------------------------------------------------------ rides (rentals; our client drives, the server sees MOVEs)

  /** Latest server time with a short estimate between ticks. */
  clock(now = performance.now()) { return (this.tick * TICK_MS + Math.max(0, Math.min(1000, now - this.tickAt))) / 1000; }

  book({ mode, type, to }) {
    if (this.booking && performance.now() - this.booking.at > 5000) this.booking = null;
    if (this.ride) return this.ui.toast('You are already on a ride', 'bad');
    if (this.booking) return this.ui.toast('Booking your ride...', 'info');
    if (this.busy()) return this.ui.toast('Finish your game or duel first', 'bad');
    if (mode === 'drive' && !onMainRoad(this.city.plan, this.me.x, this.me.y)) return this.ui.toast('Walk to a main road to get a car', 'info');
    const v = this.cfg.rides.vehicles.findIndex(x => x.type === type && x.mode === mode);
    if (v < 0) return;
    this.booking = { mode, type, to, v, at: performance.now(), tries: 0 };
    setTimeout(() => { if (this.booking && !this.ride && performance.now() - this.booking.at >= 5000) { this.booking = null; this.ui.toast('The ride could not start. Try again.', 'bad'); } }, 5100);
    this.net.rent(v);
  }

  rented(r) {
    const b = this.booking;
    if (!b) return;
    if (r.status) { this.booking = null; return this.ui.toast(RENT_MSG[r.status] || 'Not available', 'bad'); }
    this.stop(); b.started = true;
    this.net.rideStart(b.v, b.to.x, b.to.y);
  }

  /** A ride the server announced (yours included), as hex: u8 vehicle, f32 from x, y, to x, y, u32 start tick.
   *  The server repeats it every 2 s while it lasts, so players who come into view see it too. */
  rideSeen(id, hex) {
    if (!/^[0-9a-f]{42}$/.test(hex) || this.others.get(id)?.hex === hex) return;
    const word = k => parseInt(hex.slice(2 + k * 8, 10 + k * 8), 16), dv = new DataView(new ArrayBuffer(4));
    const f = k => { dv.setUint32(0, word(k)); const v = dv.getFloat32(0); return Number.isFinite(v) ? Math.min(WORLD, Math.max(0, v)) : NaN; };
    const veh = this.cfg.rides.vehicles[parseInt(hex.slice(0, 2), 16)], from = { x: f(0), y: f(1) }, to = { x: f(2), y: f(3) }, start = word(4);
    if (!veh || [from.x, from.y, to.x, to.y].some(Number.isNaN) || start > this.tick + 200) return;
    const ride = { id, mode: veh.mode, type: veh.type, rank: id === this.me.id ? this.co.rank || 0 : (this.ents.get(id)?.flags || 0) & 7, from,
      path: veh.mode === 'fly' ? [to] : roadPath(this.city.plan, from, to), startAt: start * TICK_MS / 1000, hex };
    if (id !== this.me.id) return this.others.set(id, ride);
    if (!this.booking?.started) return;
    this.booking = null; this.ride = ride;
    if (ride.mode === 'fly') this.net.layer(++this.layerSeq, this.cfg.rides.fly_layer);
    this.hud.close();
  }

  /** Rides drawn this frame: yours and everyone else's still running. */
  ridesNow(t) {
    for (const [id, r] of this.others) if (!this.ents.has(id) || (rideReady(r) && t > rideEnd(r) + 1)) this.others.delete(id);
    if (this.departingRide && (this.ride || t >= rideEnd(this.departingRide))) this.departingRide = null;
    const own = this.ride ?? this.departingRide;
    return [...(own ? [own] : []), ...this.others.values()];
  }

  // ------------------------------------------------------------ team

  team() { return this.staff?.team.length || 0; }
  waiting() { return this.staff?.waiting.length || 0; }
  /** A person's lasting name and face come from their tier and id. */
  who(p) { const t = this.cfg.staff.tiers[p.tier] || this.cfg.staff.tiers[0], name = employeeName(t.id, p.id); return { name, tier: t, look: lookFromName(name) }; }
  teamHud() {
    const tiers = this.cfg.staff.tiers, st = this.staff || { team: [], waiting: [] };
    const sum = (list, i) => list.filter(p => p.tier === i);
    return { desks: st.seats || 0, desks_used: this.team(),
      employees: tiers.map((t, i) => { const ps = sum(st.team, i); return { id: String(i), name: t.name, count: ps.length, income_per_min: ps.length ? Math.round(ps.reduce((a, p) => a + p.income, 0) / ps.length * 1000) : 0 }; }),
      waiting: tiers.map((t, i) => { const ps = sum(st.waiting, i); return { id: String(i), name: t.name, count: ps.length, hire_cost: ps.length ? Math.min(...ps.map(p => p.cost)) * 1000 : 0 }; }) };
  }

  /** The whole office at once: tap a team member to fire them, tap a new hire to take them (the rest are ghosted).
   *  Opens by itself when a raid leaves people waiting, or from MANAGE TEAM in the HQ tab. */
  async staffPrompt(force = false) {
    if (this.minigame || this.prompting) { if (!force) this.promptLater = true; return; }
    if (!this.staff || (!this.waiting() && !force)) return;
    this.prompting = true;
    const seats = this.staff.seats, usd = k => `$${(k * 1000).toLocaleString()}`, esc = t => String(t).replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
    const team = this.staff.team.map(p => ({ ...p, ...this.who(p), fire: false }));
    const fresh = this.staff.waiting.map(p => ({ ...p, ...this.who(p), take: false })).sort((a, b) => b.income - a.income);
    let free = Math.max(0, seats - team.length), cash = this.co.cash || 0;
    for (const p of fresh) if (free > 0 && cash >= p.cost) { p.take = true; free--; cash -= p.cost; }
    const card = (p, kind, j) => { const on = kind === 'team' ? p.fire : p.take;
      return `<button class="of-card ${kind} ${on ? 'on' : ''}" data-kind="${kind}" data-j="${j}">${this.ui.look(p.look, 0, 2)}
        <div class="n">${esc(p.name.split(',')[0])}</div><div class="r">${esc(p.tier.name)}</div><div class="m">+${usd(p.income)}/min</div>
        ${kind === 'new' ? `<div class="c">hire ${usd(p.cost)}</div>` : ''}
        <div class="tag">${kind === 'team' ? (p.fire ? 'FIRED' : 'tap to fire') : (p.take ? 'HIRED' : 'will be ghosted')}</div></button>`; };
    let back;
    const check = () => {
      const kept = team.filter(p => !p.fire).length + fresh.filter(p => p.take).length, cost = fresh.filter(p => p.take).reduce((a, p) => a + p.cost, 0);
      const income = fresh.filter(p => p.take).reduce((a, p) => a + p.income, 0) - team.filter(p => p.fire).reduce((a, p) => a + p.income, 0);
      return { kept, cost, income, why: kept > seats ? `${kept} people, ${seats} desks: fire someone or take fewer` : cost > (this.co.cash || 0) ? `Hiring costs ${usd(cost)}, you have ${usd(this.co.cash || 0)}` : '' };
    };
    const paint = () => {
      const c = check(), empty = Math.max(0, seats - c.kept);
      back.querySelector('.of-team').innerHTML = team.map((p, j) => card(p, 'team', j)).join('') + Array.from({ length: Math.min(empty, 12) }, () => '<div class="of-card empty">empty desk</div>').join('') || '<div class="ui-small">Nobody yet. Raid a rival office to poach people.</div>';
      back.querySelector('.of-new').innerHTML = fresh.map((p, j) => card(p, 'new', j)).join('') || '<div class="ui-small">Nobody waiting.</div>';
      back.querySelector('.of-sum').innerHTML = `<span class="${c.kept > seats ? 'bad' : ''}">DESKS ${c.kept}/${seats}</span><span>HIRING ${usd(c.cost)}</span><span>INCOME ${c.income >= 0 ? '+' : '-'}${usd(Math.abs(c.income))}/min</span>`;
      back.querySelector('.of-why').textContent = c.why;
      const go = [...back.querySelectorAll('.acts button')].pop(); if (go) go.disabled = !!c.why;
    };
    const html = `<style>.of-sec{font:16px KenneyMini;color:#fdbe53;margin:6px 0 4px} .of-grid{display:flex;flex-wrap:wrap;gap:6px;max-height:220px;overflow-y:auto}
      .of-card{width:104px;padding:4px;background:#262b44;border:2px solid #3f2631;color:#c0cbdc;font:16px KenneyPixel;line-height:13px;text-align:center;cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:1px}
      .of-card .n{color:#fff} .of-card .r{font-size:13px;color:#8b9bb4} .of-card .m{color:#63c74d} .of-card .c{color:#fdbe53} .of-card .tag{font:11px KenneyMini;color:#8b9bb4}
      .of-card.team.on{background:#5a1f2a;border-color:#e43b44;opacity:.75} .of-card.team.on .tag{color:#ff706d}
      .of-card.new.on{background:#1f4a2a;border-color:#63c74d} .of-card.new.on .tag{color:#63c74d} .of-card.new:not(.on){opacity:.6}
      .of-card.empty{cursor:default;justify-content:center;min-height:90px;color:#52607c;border-style:dashed}
      .of-sum{display:flex;gap:14px;justify-content:center;margin-top:8px;font:16px KenneyMini} .of-sum .bad,.of-why{color:#ff706d} .of-why{text-align:center;min-height:16px}</style>
      <div class="of-sec">YOUR OFFICE - tap someone to fire them</div><div class="of-grid of-team"></div>
      <div class="of-sec">NEW HIRES - tap to hire (the rest are ghosted)</div><div class="of-grid of-new"></div>
      <div class="of-sum"></div><div class="ui-small of-why"></div>`;
    const v = await this.ui.modal({ title: fresh.length ? `YOUR OFFICE - ${fresh.length} NEW HIRE${fresh.length > 1 ? 'S' : ''} WAITING` : 'YOUR OFFICE', html, cancelValue: 'later',
      buttons: [{ label: fresh.length ? 'DECIDE LATER' : 'CLOSE', kind: 'ghost', value: 'later' }, { label: 'FINALISE', kind: 'gold', value: 'go' }],
      onMount: b => { back = b; b.addEventListener('click', ev => { const c = ev.target.closest('.of-card[data-kind]'); if (!c) return;
        const p = c.dataset.kind === 'team' ? team[+c.dataset.j] : fresh[+c.dataset.j]; if (c.dataset.kind === 'team') p.fire = !p.fire; else p.take = !p.take; paint(); }); paint(); } });
    if (v === 'go' && !check().why) {
      const staffNews = () => new Promise(res => { const was = this.staff, t0 = performance.now(); const poll = () => this.staff !== was || performance.now() - t0 > 1500 ? setTimeout(res, 120) : setTimeout(poll, 50); poll(); });
      const fired = team.filter(p => p.fire).map(p => p.id), taken = fresh.filter(p => p.take).map(p => p.id), ghosted = fresh.filter(p => !p.take).map(p => p.id);
      if (fired.length) { this.net.staff(STAFF_OP.FIRE, fired); await staffNews(); }
      if (taken.length) { this.net.staff(STAFF_OP.HIRE, taken); await staffNews(); }
      if (ghosted.length) { this.net.staff(STAFF_OP.GHOST, ghosted); await staffNews(); }
      this.ui.toast(`Team set: ${this.team()}/${this.staff.seats} desks`, 'gold');
    } else if (v !== 'go' && this.waiting()) this.ui.toast(`${this.waiting()} new hire${this.waiting() > 1 ? 's' : ''} waiting in the HypePad HQ tab`, 'info');
    this.prompting = false;
  }

  /** Follow the ride until the rider is out and close enough to take control on the ground. */
  autopilot(shown) {
    const r = this.ride, t = this.clock(), st = rideState(r, t), me = this.me;
    const ex = st.rider.x - me.x, ey = st.rider.y - me.y, d = Math.hypot(ex, ey);
    const walkable = r.mode !== 'fly' || !this.walls?.[cellOf(me.y) * CITY_N + cellOf(me.x)];
    if ((st.droppedOff && shown.droppedOff && d <= LAND_NEAR && walkable) || t > rideEnd(r) + 5) {
      this.stop();
      if (r.mode === 'fly') this.net.layer(++this.layerSeq, 0);
      this.net.rideEnd();
      me.rx = me.x; me.ry = me.y; me.dir = shown.rider.dir;
      r.released = true;
      this.departingRide = r;
      this.ride = null;
      return;
    }
    let dx = 0, dy = 0;
    if (d > 3) { dx = Math.round(ex / d * 8) / 8; dy = Math.round(ey / d * 8) / 8; }
    if (dx !== this.sentDir[0] || dy !== this.sentDir[1]) { this.sentDir = [dx, dy]; this.net.move(++this.moveSeq, dx, dy); }
  }

  // ------------------------------------------------------------ HQ rooms (layout on the server; furniture fit is the scene's)

  visitHq(id) {
    if (this.busy() || this.ride) return this.ui.toast('Finish what you are doing first', 'bad');
    this.hqWant = id; this.net.hqVisit(id);
  }

  openHq(l) {
    if (l.id === this.me.id) this.myHq = l.items;
    const mineOpen = this.minigame === 'HQScene' && this.hqOwner === this.me.id && l.id === this.me.id;
    if (this.hqWant !== l.id && !mineOpen) return;
    if (mineOpen && l.room !== this.hqRoom) { this.leaveHq(); this.ui.toast('New rank: your HQ moved to a new room. Its free pieces are in the furniture bar', 'gold', 4000); }
    else if (this.minigame === 'HQScene') { this.hqWant = null; this.hqScene.setLayout(this.hqLayout(l)); this.hqTray?.(); return; }
    this.hqOwner = l.id; this.hqRoom = l.room;
    this.hqWant = null;
    const mine = l.id === this.me.id;
    this.hud.close(); this.minigameOpened('HQScene');
    const data = { room: HQ_ROOMS[l.room] || 'basement', mode: mine ? 'edit' : 'visit', owner: l.name,
      employees: mine ? (this.staff?.team || []).slice(0, 200).map(p => ({ type: p.tier >= 2 ? 'dev' : p.tier ? 'prompt' : 'intern', look: this.who(p).look })) : [] };
    if (l.items.length) data.layout = this.hqLayout(l);
    this.game.scene.start('HQScene', data);
    const sc = this.hqScene, save = () => { this.hqDirty = true; this.hqTeam?.(); };   // a draft: nothing is sent until SAVE
    this.hqDirty = false; this.hqSaving = false; if (mine) this.hqSaved = l.items;
    sc.events.off('place').off('move').off('store');
    if (mine) sc.events.on('place', save).on('move', save).on('store', save).on('place', () => this.hqTray?.()).on('store', () => this.hqTray?.());
    this.hqBar(mine, data.room);
    const inset = () => { const els = [...document.querySelectorAll('.hq-bar')].filter(e => e.getClientRects().length); if (this.minigame !== 'HQScene' || !sc.cameras) return;
      sc.setInset(els.length ? innerHeight - Math.min(...els.map(e => e.getBoundingClientRect().top)) + 6 : 0); };
    const hold = () => sc.cat ? inset() : setTimeout(hold, 60); hold(); this.hqInset = inset;
    const onResize = () => setTimeout(inset, 50); addEventListener('resize', onResize); sc.events.once('shutdown', () => removeEventListener('resize', onResize));
    const ready = () => sc.cat ? this.hqTray?.() : setTimeout(ready, 60); ready();   // counts need the room's furniture loaded
  }
  get hqScene() { return this.game.scene.getScene('HQScene'); }
  /** Once the city is up, fetch what the first HQ visit and raid need, so they open without a wait. Music still streams. */
  warmUp() {
    const sc = this.city;
    if (sc?.load && !sc.textures.exists('hq')) { sc.load.atlas('hq', 'assets/hq.png', 'assets/hq.json'); sc.load.json('hq_catalog', 'assets/hq_catalog.json'); sc.load.start(); }
    fetch('assets/music/poach/funny-game.mp3').catch(() => {});
  }
  /** The layout being edited, as [item index, x, y]. */
  hqDraft() { return (this.hqScene?.layout || []).filter(e => this.hqItems.includes(e.item)).map(e => [this.hqItems.indexOf(e.item), e.x, e.y]); }
  hqSeats(list = this.hqDraft()) { return (this.cfg.staff.base_seats || 0) + list.reduce((a, [i]) => a + (this.cfg.shop.items[i]?.effects?.seats || 0), 0); }
  hqSaveNow() {
    const d = this.hqDraft();
    if (!d.length) return this.ui.toast('Place at least one piece before saving', 'bad');
    if (this.hqSeats(d) < this.team() && this.hqSeats(d) < (this.staff?.seats || 0)) return this.ui.toast(`Not saved: ${this.hqSeats(d)} desks for a team of ${this.team()}. Add desks or fire someone`, 'bad', 4000);
    this.hqSaving = true; this.net.hqSet(d); this.hqTeam?.();
  }
  hqUndo() {
    const sc = this.hqScene, saved = this.hqSaved || [];
    sc.setLayout(saved.length ? this.hqLayout({ items: saved }) : sc.cat.layouts[sc.roomId] || []);
    this.hqDirty = false; this.hqTray?.(); this.hqTeam?.();
  }
  async leaveHqAsk() {
    if (!this.hqDirty) return this.leaveHq();
    const v = await this.ui.modal({ title: 'UNSAVED CHANGES', html: '<div class="ui-small">Your HQ changes are not saved yet.</div>', cancelValue: 'stay',
      buttons: [{ label: 'KEEP EDITING', kind: 'ghost', value: 'stay' }, { label: 'DISCARD', kind: 'ghost', value: 'drop' }, { label: 'SAVE AND LEAVE', kind: 'gold', value: 'save' }] });
    if (v === 'drop') { this.hqDirty = false; this.leaveHq(); }
    else if (v === 'save') { this.hqSaveNow(); const t0 = performance.now(), wait = () => !this.hqSaving ? (!this.hqDirty && this.leaveHq()) : performance.now() - t0 < 3000 && setTimeout(wait, 80); wait(); }
  }
  hqLayout(l) { return l.items.map(([i, x, y]) => ({ item: this.hqItems[i], x, y })).filter(e => e.item); }

  /** A small bar over the room: furniture to place (edit) and the way out. */
  hqBar(mine, room) {
    const bar = this.hqEl = document.createElement('div');
    bar.style.cssText = 'position:fixed;left:50%;bottom:12px;transform:translateX(-50%);display:flex;flex-wrap:wrap;justify-content:center;align-items:flex-end;gap:6px;z-index:40;font:16px KenneyMini';
    const btn = (label, fn) => { const b = document.createElement('button'); b.className = 'hc-btn'; b.textContent = label; b.onclick = fn; bar.appendChild(b); return b; };
    if (mine) {
      bar.appendChild(this.furnitureTray(room));
      const tools = document.createElement('div'), tip = document.createElement('span');
      tools.style.cssText = 'display:flex;gap:4px;align-items:center';
      tip.className = 'hc-mini'; tip.style.cssText = 'padding:0 6px;background:#262b44;border:2px solid #3f2631;color:#c0cbdc';
      const store = btn('STORE', () => { this.hqScene.storeCarry(); this.hqTray?.(); }), cancel = btn('CANCEL', () => this.hqScene.cancel());
      store.title = 'Put the piece you are holding back in storage (Delete / Backspace / right-click)';
      const clear = btn('CLEAR ALL', () => { this.hqScene.setLayout([]); this.hqDirty = true; this.hqTray?.(); this.hqTeam?.(); });
      const undo = btn('UNDO CHANGES', () => this.hqUndo()), saveB = btn('SAVE', () => this.hqSaveNow());
      clear.title = 'Put everything in storage and start from an empty room'; saveB.style.cssText = 'background:#63c74d;color:#181425';
      tools.append(tip, store, cancel, clear, undo, saveB); bar.appendChild(tools);
      this.hqButtons = () => { undo.disabled = !this.hqDirty; saveB.disabled = !this.hqDirty || this.hqSaving; saveB.textContent = this.hqSaving ? 'SAVING...' : this.hqDirty ? 'SAVE *' : 'SAVED'; };
      const sync = () => { const c = this.hqScene?.carry; store.disabled = !c || c.index < 0; cancel.disabled = !c;
        tip.textContent = !c ? 'Tap furniture to move it' : c.index < 0 ? 'Tap a free spot to place it' : 'Tap a spot to move it, or STORE it'; this.hqTeam?.(); };
      clearInterval(this.hqTools); this.hqTools = setInterval(sync, 150); sync();
    }
    if (mine) { const t = document.createElement('span'); t.className = 'hc-mini'; t.style.cssText = 'align-self:center;padding:0 8px;background:#262b44;border:2px solid #3f2631;color:#fdbe53';
      const set = () => { const e = this.pad?.energyNow?.(), st = this.hqStats || {}, regen = e?.regenMs ? 60000 / e.regenMs : 0; this.hqButtons?.();
        t.style.color = this.hqDirty && this.hqSeats() < this.team() ? '#ff706d' : '#fdbe53';
        t.textContent = `TEAM ${this.team()}/${this.hqDirty ? `${this.hqSeats()} DESKS (SAVED ${this.staff?.seats || 0})` : `${this.staff?.seats || 0} DESKS`}${this.waiting() ? ` (${this.waiting()} WAITING)` : ''}  -  INCOME +$${((st.incomePerMin || 0) * 1000).toLocaleString()}/MIN`
          + (e ? `  -  ENERGY ${e.value}/${e.max} (+${regen >= 10 ? Math.round(regen) : regen.toFixed(1)}/MIN${st.energyPerHour ? `, +${st.energyPerHour}/H FROM FURNITURE` : ''})` : ''); }; set(); this.hqTeam = set; bar.appendChild(t); }
    btn('LEAVE HQ', () => mine ? this.leaveHqAsk() : this.leaveHq());
    bar.classList.add('hq-bar');
    document.body.appendChild(bar);
  }
  /** The furniture you can place in this room: picture, name, how many left, what it does. Click a card to carry it. */
  furnitureTray(room) {
    const tray = document.createElement('div'), items = this.hqCat.items, alias = { volcano: 'lair', cowork: 'loft' }[room];
    tray.className = 'hq-tray';
    if (!document.getElementById('hq-tray-css')) {
      const st = document.createElement('style'); st.id = 'hq-tray-css';
      st.textContent = `.hq-tray{display:flex;gap:4px;max-width:min(92vw,900px);overflow-x:auto;padding:4px;background:#262b44;border:2px solid #3f2631}
.hq-card{flex:none;width:86px;display:flex;flex-direction:column;align-items:center;gap:1px;padding:3px;background:#3a4466;border:2px solid #3f2631;color:#c0cbdc;font:16px KenneyPixel;cursor:pointer;line-height:13px;text-align:center}
.hq-card:hover{background:#52607c} .hq-card.out{opacity:.5;filter:grayscale(1)} .hq-card.out .l{color:#8b9bb4} .hq-card img{width:48px;height:48px;image-rendering:pixelated}
.hq-traywrap{display:flex;align-items:stretch;gap:4px} .hq-arrow{flex:none;width:34px;background:#3a4466;border:2px solid #3f2631;color:#fdbe53;font:20px KenneyMini;cursor:pointer} .hq-arrow:hover{background:#52607c}
.hq-card .n{color:#fff} .hq-card .l{color:#fdbe53} .hq-card .fx{color:#63c74d;font-size:13px}`;
      document.head.appendChild(st);
    }
    const left = id => { const i = this.hqItems.indexOf(id), sh = this.cfg.shop.items[i]; return this.freeOf(sh) + ((this.owned?.furniture || [])[i] || 0) - this.hqScene.layout.filter(e => e.item === id).length; };
    const fx = e => [e.seats && `+${e.seats} seat${e.seats > 1 ? 's' : ''}`, e.income_per_min && `+$${e.income_per_min}K/min`, e.energy_per_hour && `+${e.energy_per_hour} en/h`, e.regen_pct && `+${e.regen_pct}% refill`, e.income_pct && `+${e.income_pct}% cash`].filter(Boolean)[0] || '';
    const cards = this.hqItems.filter(id => items[id] && (!items[id].rooms || items[id].rooms.includes(room) || items[id].rooms.includes(alias))).map(id => {
      const c = document.createElement('button'), sh = this.cfg.shop.items[this.hqItems.indexOf(id)];
      c.className = 'hq-card'; c.title = items[id].desc || items[id].name;
      c.insertAdjacentHTML('beforeend', `<img src="${this.thumbs[id] || ''}" alt="">`);
      c.insertAdjacentHTML('beforeend', `<div class="n">${items[id].name}</div><div class="l"></div><div class="fx">${fx(sh.effects || {})}</div>`);
      c.onclick = () => left(id) > 0 ? this.hqScene.beginPlace(id) : (this.ui.toast('None left: buy more in the HypePad SHOP', 'info'));
      return { id, c };
    });
    const refresh = () => { cards.forEach(({ id, c }) => { const n = left(id); c.classList.toggle('out', n <= 0); c.querySelector('.l').textContent = n > 0 ? `${n} left` : 'not owned - SHOP'; });
      [...cards].sort((a, b) => a.c.classList.contains('out') - b.c.classList.contains('out')).forEach(({ c }) => tray.appendChild(c)); };
    refresh(); this.hqTray = refresh;
    tray.append(...cards.map(x => x.c));
    const wrap = document.createElement('div'), arrow = (t, d) => { const b = document.createElement('button'); b.className = 'hq-arrow'; b.textContent = t; b.onclick = () => tray.scrollBy({ left: d * 280, behavior: 'smooth' }); return b; };
    wrap.className = 'hq-traywrap'; wrap.append(arrow('<', -1), tray, arrow('>', 1));
    return wrap;
  }

  /** 48 x 48 pictures of every furniture item (hq.png frame i_<id>_0), for the SHOP and the HQ tray. */
  async loadThumbs() {
    const [j, im] = await Promise.all([fetch('assets/hq.json').then(r => r.json()), new Promise(r => { const i = new Image(); i.onload = () => r(i); i.src = 'assets/hq.png'; })]);
    for (const id of Object.keys(this.hqCat.items)) {
      const f = j.frames[`i_${id}_0`]?.frame; if (!f) continue;
      const cv = document.createElement('canvas'), k = Math.min(48 / f.w, 48 / f.h), g = cv.getContext('2d');
      cv.width = cv.height = 48; g.imageSmoothingEnabled = false;
      g.drawImage(im, f.x, f.y, f.w, f.h, (48 - f.w * k) / 2, (48 - f.h * k) / 2, f.w * k, f.h * k);
      this.thumbs[id] = cv.toDataURL();
    }
    this.syncHud();
  }

  leaveHq() {
    clearInterval(this.hqTools);
    this.hqEl?.remove(); this.hqEl = null;
    this.game.scene.stop('HQScene'); this.minigameClosed();
  }

}

let lastOops = 0;
function oops(e) {
  console.error(e);
  if (performance.now() - lastOops < 5000) return;
  lastOops = performance.now();
  app.ui?.toast('Something went wrong on this page. If it keeps happening, reload.', 'bad', 4000);
}
addEventListener('error', e => oops(e.error || e.message));
addEventListener('unhandledrejection', e => oops(e.reason));

const app = new App();
window.agiIsHereBro = app;
app.boot().catch(e => {
  console.error(e);
  document.getElementById('err').textContent = `Could not start the game: ${e?.message || e}\nIs the server running? Reload to try again.`;
});
