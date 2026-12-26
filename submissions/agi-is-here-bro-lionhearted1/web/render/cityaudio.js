// City audio: the background music, the car radio and the faint engine sounds of the traffic.
// Everything here plays only while the city is on screen; pitch, poach, duel (and anything else that pauses or hides
// the city) fade it out, and it fades back in when the city returns.
//
// Music: assets/music/city/tracks.json lists the tracks and the part of the day each one belongs to (morning, day,
//   evening, night, by the same clock as the lighting, shaders.js dayFraction). Each track plays once and then fades
//   into another one for the time of day; when the day part changes mid-track, it fades over early.
// Radio: assets/music/radio/radio.json, the same format (a track's optional "vehicles": ["limo", ...] keeps it to those
//   vehicles; with none listed it plays in any). While you ride (a car or an aircraft) and the radio has tracks,
//   the radio plays from a random point in a random track (like tuning in) and the city music fades out. Empty list: the
//   city music keeps playing. Drop .mp3 files in the folder and list them to fill it.
// Engines: assets/sfx/vehicles/vehicles.json maps every vehicle type to one short loop in that folder (built by
//   the art branch's build_vehicle_sfx.py). Each sound loops all the time at zero volume; every tenth of a second its
//   volume and left-right pan follow the cars, aircraft and rides near the camera. Quiet by design: the music stays on top.
//
//   import { cityAudio, installCityAudio } from './cityaudio.js';
//   installCityAudio({ base: 'assets/', music: 60, sfx: 80 })   // once; Screens does this. Follows 'agiisherebro:settings' live
//   cityAudio.watch(cityScene)                                  // CityScene does this in create()
//   cityAudio.state()                                           // { on, mode, track, part, music, engines } for tests
// Light on phones: music streams through two <audio> elements (no big decoded buffers), engines are ten 2 s loops.
import { dayFraction } from './shaders.js';
import { carsAt, skyAt } from './traffic.js';
import { rideState, rideReady } from './rides.js';
import { K } from './assets.js';

const XF = 4, TICK = 100;                     // crossfade seconds, update ms
const vol = v => Math.pow(Math.max(0, Math.min(100, +v || 0)) / 100, 1.6);
const json = url => fetch(url).then(r => r.ok ? r.json() : null).catch(() => null);

function partOf(f, parts) {
  for (const [name, [a, b]] of Object.entries(parts || {})) if (a <= b ? f >= a && f < b : f >= a || f < b) return name;
  return 'day';
}

class CityAudio {
  constructor() {
    this.musicVol = vol(60); this.sfxVol = vol(80); this.scene = null; this.ctx = null; this.city = null; this.radio = null;
    this.decks = []; this.cur = null; this.mode = 'city'; this.on = false; this.offAt = 0; this.last = {}; this.engines = {};
  }

  install({ base = 'assets/', music = 60, sfx = 80 } = {}) {
    if (this.base) return; this.base = base; this.setVolumes({ music, sfx });
    const A = window.AudioContext || window.webkitAudioContext; if (!A) return;
    this.lists = Promise.all([json(base + 'music/city/tracks.json'), json(base + 'music/radio/radio.json'), json(base + 'sfx/vehicles/vehicles.json')])
      .then(([c, r, v]) => { this.city = c; this.radio = r; this.veh = v; });
    const unlock = () => {
      if (!this.ctx) this.start(A);
      if (this.ctx.state === 'suspended' && !document.hidden) this.ctx.resume();
    };
    addEventListener('pointerdown', unlock, true); addEventListener('keydown', unlock, true);
    addEventListener('agiisherebro:settings', e => this.setVolumes(e.detail || {}));
    document.addEventListener('visibilitychange', () => {
      if (!this.ctx) return;
      if (document.hidden) { this.ctx.suspend(); this.decks.forEach(d => d.el.pause()); }
      else { this.ctx.resume(); if (this.on && this.cur) this.cur.el.play().catch(() => {}); }
    });
  }

  setVolumes({ music, sfx }) {
    if (music != null) this.musicVol = vol(music) * 0.55;
    if (sfx != null) this.sfxVol = vol(sfx) * 0.5;
    if (!this.ctx) return; const t = this.ctx.currentTime;
    this.musicOut.gain.setTargetAtTime(this.musicVol, t, 0.1); this.vehOut.gain.setTargetAtTime(this.sfxVol, t, 0.1);
  }

  watch(scene) { this.scene = scene; if (!this.timer) this.timer = setInterval(() => this.tick(), TICK); }

  // ------------------------------------------------------------ setup (first tap or key)
  start(A) {
    const ctx = this.ctx = new A();
    const out = (v) => { const g = ctx.createGain(); g.gain.value = v; return g; };
    this.musicOut = out(this.musicVol); this.musicOut.connect(ctx.destination);
    this.musicDuck = out(0); this.musicDuck.connect(this.musicOut);
    this.vehOut = out(this.sfxVol); this.vehOut.connect(ctx.destination);
    this.vehDuck = out(0); this.vehDuck.connect(this.vehOut);
    for (let i = 0; i < 2; i++) {
      const el = new Audio(); el.preload = 'auto';
      const d = { el, src: ctx.createMediaElementSource(el), lp: ctx.createBiquadFilter(), gain: out(0), track: null, list: null, fading: false, startedAt: 0 };
      d.lp.type = 'lowpass'; d.lp.frequency.value = 20000; d.src.connect(d.lp); d.lp.connect(d.gain); d.gain.connect(this.musicDuck);
      el.addEventListener('ended', () => { if (this.cur === d) this.next(d.list, 2); });
      el.addEventListener('error', () => { if (this.cur === d) { this.cur = null; } });
      this.decks.push(d);
    }
    // phones only let an <audio> element play after it has played once inside a tap: give each one a silent start now
    this.lists.then(() => {
      const t = this.city?.tracks?.[0]; if (!t) return;
      for (const d of this.decks) if (!d.track) { d.el.src = this.url('city', t); d.el.play().then(() => { if (!d.track) d.el.pause(); }).catch(() => {}); }
      this.loadEngines();
    });
  }

  url(list, t) { return `${this.base}music/${list}/${t.file}`; }

  async loadEngines() {
    const v = this.veh; if (!v?.sounds) return;
    await Promise.all(Object.entries(v.sounds).map(async ([name, s]) => {
      try {
        const buf = await fetch(`${this.base}sfx/vehicles/${s.file}`).then(r => r.arrayBuffer()).then(b => new Promise((ok, no) => this.ctx.decodeAudioData(b, ok, no)));
        const src = this.ctx.createBufferSource(), g = this.ctx.createGain(), pan = this.ctx.createStereoPanner ? this.ctx.createStereoPanner() : null;
        src.buffer = buf; src.loop = true; g.gain.value = 0;
        src.connect(g); if (pan) { g.connect(pan); pan.connect(this.vehDuck); } else g.connect(this.vehDuck);
        src.start(0, Math.random() * buf.duration);              // each loop starts somewhere different
        this.engines[name] = { src, g, pan, s, level: 0 };
      } catch { /* a missing or broken file just stays silent */ }
    }));
  }

  // ------------------------------------------------------------ music
  /** Which list should play now: the radio while you ride and it has tracks, else the city music. */
  wanted(ride) { return ride?.aboard && this.radioFor(ride.type).length ? 'radio' : 'city'; }
  /** Radio tracks for this vehicle type: those that list it in "vehicles", plus those that list no vehicles. */
  radioFor(type) { return (this.radio?.tracks || []).filter(t => !t.vehicles?.length || t.vehicles.includes(type)); }
  part() { return partOf(dayFraction(this.now()), this.city?.parts); }
  now() { const s = this.scene; return s?._clock ? s._clock() : Date.now() / 1000; }

  pick(list) {
    const all = list === 'radio' ? this.radioFor(this.rideType) : this.city?.tracks || []; if (!all.length) return null;
    const first = list === 'city' && !this.last.city && all.find(t => t.file === this.city?.first);   // every session opens with the same track
    if (first) { this.last[list] = first; return first; }
    let pool = list === 'radio' ? all : all.filter(t => (t.parts || []).includes(this.part()));
    if (!pool.length) pool = all;
    const fresh = pool.filter(t => t !== this.cur?.track && t !== this.last[list]);
    const t = (fresh.length ? fresh : pool)[Math.floor(Math.random() * (fresh.length ? fresh : pool).length)];
    this.last[list] = t; return t;
  }

  /** Fade the current deck out and the other one in with a new track from list, over secs. */
  next(list, secs = XF) {
    const t = this.pick(list); if (!t) return;
    const ctx = this.ctx, now = ctx.currentTime, old = this.cur, d = this.decks.find(x => x !== old) || this.decks[0];
    if (old) { ramp(old.gain.gain, 0, now, secs); old.fading = true; const o = old; setTimeout(() => { if (this.cur !== o) o.el.pause(); }, secs * 1000 + 200); }
    d.track = t; d.list = list; d.fading = false; d.startedAt = performance.now();
    d.lp.frequency.value = list === 'radio' && this.radio?.lowpass ? this.radio.lowpass : 20000;
    d.el.src = this.url(list, t);
    if (list === 'radio') d.el.addEventListener('loadedmetadata', () => { if (d.track === t && d.el.duration > 30) d.el.currentTime = Math.random() * (d.el.duration - 25); }, { once: true });
    d.gain.gain.cancelScheduledValues(now); d.gain.gain.setValueAtTime(0, now); ramp(d.gain.gain, t.gain ?? 1, now, secs);
    d.el.play().catch(() => {});
    this.cur = d; this.curPart = this.part();
  }

  // ------------------------------------------------------------ every tick
  tick() {
    if (!this.ctx || this.ctx.state !== 'running' || !this.city) return;
    const s = this.scene, on = !!(s && s.sys && s.sys.isActive() && s.sys.settings.visible), now = this.ctx.currentTime;
    if (on !== this.on) {
      this.on = on; ramp(this.musicDuck.gain, on ? 1 : 0, now, on ? 1.5 : 1); ramp(this.vehDuck.gain, on ? 1 : 0, now, on ? 1.5 : 0.8);
      if (on) { this.offAt = 0; if (this.cur?.el.paused) this.cur.el.play().catch(() => {}); } else this.offAt = performance.now();
    }
    if (!on) { if (this.offAt && performance.now() - this.offAt > 1500) { this.decks.forEach(d => d.el.pause()); this.offAt = 0; } return; }
    const t = this.now(), mine = this.myRide(t);
    this.music(mine);
    this.updateEngines(t, mine);
  }

  music(mine) {
    if (this.musicVol <= 0) { this.decks.forEach(d => d.el.pause()); this.silent = true; return; }
    if (this.silent) { this.silent = false; if (this.cur) this.cur.el.play().catch(() => {}); }
    const want = this.wanted(mine), d = this.cur, type = mine?.aboard ? mine.type : null;
    if (want === 'radio' && type !== this.rideType && d?.list === 'radio') { this.rideType = type; return this.next('radio', 2); }   // a new vehicle, its own station
    this.rideType = type;
    if (!d) return this.next(want, 2.5);
    if (d.list !== want) { this.mode = want; return this.next(want, 2); }
    this.mode = want;
    const el = d.el, left = el.duration - el.currentTime;
    if (!d.fading && Number.isFinite(left) && left < XF + 0.3) return this.next(want, XF);
    if (want === 'city' && !d.fading && performance.now() - d.startedAt > 20000) {   // the day moved on: change early
      const p = this.part(); if (p !== this.curPart && !(d.track.parts || []).includes(p)) return this.next('city', 6);
    }
  }

  /** Your own ride now, if any: { type, x, y (art px), aboard }. */
  myRide(t) {
    const s = this.scene; if (!s?._rides) return null;
    for (const r of s._rides) {
      if (r.id !== s._me || t < r.startAt || !rideReady(r)) continue;
      const st = rideState(r, t); if (st.done) continue;
      return { type: r.type, x: st.vehicle.x * K, y: st.vehicle.y * K, aboard: !st.rider.visible };
    }
    return null;
  }

  updateEngines(t, mine) {
    const map = this.veh?.vehicles, s = this.scene; if (!map || !Object.keys(this.engines).length) return;
    const v = s.cameras.main.worldView, cx = this.ear?.x ?? v.centerX, cy = this.ear?.y ?? v.centerY, acc = {};   // ear: tests can listen elsewhere
    const add = (type, x, y, extra = 1) => {
      let m = map[type]; if (!m) return; let k = 1; if (Array.isArray(m)) [m, k] = m;
      const e = this.engines[m]; if (!e) return;
      const dx = x - cx, dy = y - cy, R = e.s.range || 300; if (Math.abs(dx) > R || Math.abs(dy) > R) return;
      const d = Math.hypot(dx, dy); if (d >= R) return;
      const w = (1 - d / R) ** 2 * k * extra, a = acc[m] || (acc[m] = { w: 0, p: 0 });
      a.w += w; a.p += w * Math.max(-1, Math.min(1, dx / R * 1.6));
    };
    const hot = s._hot, hx = hot ? hot.x * K : 0, hy = hot ? hot.y * K : 0, hr = 12 * 25 * K;   // the festival grounds hide traffic
    for (const c of carsAt(t)) { if (hot && Math.hypot(c.x - hx, c.y - hy) < hr) continue; add(c.type, c.x, c.y); }
    for (const a of skyAt(t)) add(a.type, a.x, a.y);
    for (const r of s._rides || []) {
      if (t < r.startAt || !rideReady(r)) continue; const st = rideState(r, t); if (st.done) continue;
      add(r.type, st.vehicle.x * K, st.vehicle.y * K, (r.id === s._me && !st.rider.visible ? 0.6 : 1) * (st.vehicle.alpha ?? 1));
    }
    const now = this.ctx.currentTime;
    for (const [name, e] of Object.entries(this.engines)) {
      const a = acc[name], level = a ? (e.s.gain ?? 0.5) * (1 - Math.exp(-a.w * 1.5)) : 0;
      e.level = level; e.g.gain.setTargetAtTime(level, now, 0.15);
      if (e.pan && a && a.w > 0) e.pan.pan.setTargetAtTime(a.p / a.w, now, 0.2);
    }
  }

  state() {
    const d = this.cur, eng = {}; for (const [k, e] of Object.entries(this.engines)) if (e.level > 0.001) eng[k] = +e.level.toFixed(3);
    return { on: this.on, ctx: this.ctx?.state || 'none', mode: this.mode, track: d?.track?.title || null, list: d?.list || null,
      playing: d ? !d.el.paused : false, time: d ? +d.el.currentTime.toFixed(1) : 0, part: this.city ? this.part() : null,
      music: +this.musicVol.toFixed(3), engines: eng };
  }
}

function ramp(p, v, now, secs) { p.cancelScheduledValues(now); p.setValueAtTime(p.value, now); p.linearRampToValueAtTime(v, now + Math.max(0.01, secs)); }

export const cityAudio = new CityAudio();
export function installCityAudio(o) { cityAudio.install(o); }
if (typeof window !== 'undefined') window.cityAudio = cityAudio;
