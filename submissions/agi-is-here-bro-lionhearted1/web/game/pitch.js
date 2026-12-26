// The keynote pitch. PitchScene draws the auditorium, CEO and crowd; PitchHud draws
// on top of it: the LARP Meter on the big screen, the balance gauge, the money raised and the fire.
// The LARP Meter fills while you pitch in the green and drains outside it; where it ends decides the stars.
import { sfx } from '../render/sfx.js';
import { fitCamera, text, box, PAL } from '../render/scenekit.js';
import { applyGrade } from '../render/assets.js';
import { PitchSim, pitchPhysics, KEY_PITCH, KEY_LEFT, KEY_RIGHT, progress, safeHalf, redWidth, GAUGE } from './sims.js';
import { Minigame, rewardRows } from './minigame.js';

const W = 320, H = 180, SCREEN = { x: 99, y: 13, w: 122, h: 60 };
const DIAL = { x: 146, y: 67, r: 39, r0: 25 };
const BANDS = [0x84c669, 0xfdbe53, 0xe38628, 0xe84537, 0x7a3123];
const BAR = { x: 202, y: 22, w: 7, h: 46 };
const GAUGE_BOX = { x: 60, y: 1, w: 200, h: 8 };
const pick = a => a[Math.floor(Math.random() * a.length)];
/** Each Space tap (or tap on the big button) keeps you pitching this many steps (60 a second): keep tapping to keep talking. */
const TAP_STEPS = 12;
const cashK = k => k >= 1000 ? `$${(k / 1000).toFixed(1)}M` : `$${Math.round(k)}K`;

export class PitchGame extends Minigame {
  constructor(app) { super(app, { scene: 'PitchScene', hud: 'PitchHud', hudClass: PitchHud }); this.keys = 0; this.touch = 0; }

  begin() {
    this.sim = new PitchSim(this.gs.seed, this.gs.steps, pitchPhysics(this.app.cfg.pitch.physics));
    this.keys = 0; this.tapped = 0; this.burst = 0; this.held = new Set(); this.cpClean = [false, false]; this.peaked = false; this.lineCd = 0; this.countdown = 180; this.started = false; this.heat = 0; this.shown = 0;
    this.lines = this.app.cfg.pitch.lines; this.zone = null;
    sfx.play('crowd_cheer'); sfx.loopStart('crowd_cheer', 0.18);
    this.buttons = touchButtons(b => { this.touch = b; }, () => { this.burst = TAP_STEPS; });
  }
  teardown() { this.buttons.remove(); sfx.loopStop(); }
  sceneData() { const l = this.app.cfg.pitch.lines; return { cheers: l.cheers, gasps: l.gasps }; }

  /** The stars the LARP Meter would give if the pitch ended now. */
  onTrack() {
    const [two, three] = this.app.cfg.pitch.physics.larp_stars, l = this.sim.larp;
    return l >= three ? 3 : l >= two ? 2 : 1;
  }
  /** The payout (in $1K) this pitch is heading for at the player's rank, Demo Day included. */
  target() {
    const r = this.app.cfg.rewards, rank = Math.min(4, this.app.co.rank);
    return r.pitch.cash[rank][this.onTrack()] * (this.gs.demoDay || 1);
  }
  meter() { return this.sim.larp / 100; }
  stepNo() { return this.sim.step; }

  key(e, down) {
    const k = { Space: KEY_PITCH, KeyA: KEY_LEFT, ArrowLeft: KEY_LEFT, KeyD: KEY_RIGHT, ArrowRight: KEY_RIGHT }[e.code];
    if (e.code === 'Escape' && down) return this.quit();
    if (!k) return;
    e.preventDefault();
    if (k === KEY_PITCH) { if (down && !e.repeat) this.burst = TAP_STEPS; return; }   // tapped, not held: a held key only counts once
    if (down) { this.held.add(e.code); this.tapped |= k; } else this.held.delete(e.code);
  }

  step() {
    let keys = this.touch | this.tapped;
    this.tapped = 0;
    for (const c of this.held) keys |= { Space: KEY_PITCH, KeyA: KEY_LEFT, ArrowLeft: KEY_LEFT, KeyD: KEY_RIGHT, ArrowRight: KEY_RIGHT }[c];
    if (this.countdown > 0) {
      if (this.countdown % 60 === 0) this.hud?.toast(['GO!', '1', '2', '3'][this.countdown / 60], PAL.gold);
      if (--this.countdown === 0) { this.started = true; this.hud?.toast('PITCH!', PAL.green); }
      return;
    }
    if (this.burst > 0) { keys |= KEY_PITCH; this.burst--; }
    if (keys !== this.keys) {
      this.keys = keys;
      if (this.inputs.length < 6000) this.inputs.push([this.sim.step, keys]);
    }
    const r = this.sim.tick(keys), art = this.art;
    art?.setState({ slide: '', label: '', valuation: 0, wobble: 0, checkpoints: [], rank: this.app.co.rank });
    if (!r || !art) return;
    if (this.lineCd > 0) this.lineCd--;
    if (r.raising) {   // the crowd: a cheer on getting into the green, a gasp on leaving it
      const zone = r.outside ? 'out' : 'green';
      if (zone !== this.zone) { this.zone = zone; sfx.play(zone === 'green' ? 'crowd_yeah' : 'crowd_shocked', { gap: zone === 'green' ? 4500 : 1500 }); }
    }
    if (r.raising && this.lineCd === 0) {
      const good = !r.outside;
      art.say(pick(good ? this.lines.good : this.lines.bad), good); art.react(good ? 'cheer' : 'gasp');
      this.lineCd = good ? 65 : 48;
      if (!good) this.hud?.flash();
    }
    if (this.sim.larp >= 100 && !this.peaked) { this.peaked = true; this.hud?.explode(); this.hud?.toast(this.lines.banners.larpgod, PAL.red); art.react('cheer', this.lines.memes.larpgod); sfx.play('crowd_yeah', { gap: 3000 }); }
    if (r.checkpoint) {
      this.cpClean[r.checkpoint.i] = r.checkpoint.clean;
      art.react(r.checkpoint.clean ? 'cheer' : 'gasp', r.checkpoint.clean ? [this.lines.memes.seed, this.lines.memes.series_a][r.checkpoint.i] : this.lines.memes.flat);
      sfx.play(r.checkpoint.clean ? 'crowd_yeah' : 'crowd_shocked', { gap: 1500 });
      this.hud?.toast(r.checkpoint.clean ? [this.lines.banners.seed, this.lines.banners.series_a][r.checkpoint.i] : this.lines.banners.flat, r.checkpoint.clean ? PAL.gold : PAL.steel);
    }
    if (this.sim.status !== 'playing') this.finish();
  }

  finish() {
    const s = this.sim.status, art = this.art;
    sfx.loopStop(1.5);
    if (s === 'won') { art.say(this.lines.win, true); art.react('cheer', this.lines.memes.win); this.hud?.confetti(); sfx.play('crowd_yeah', { gap: 3000 }); }
    else { art.say(pick(this.lines.fatal), false); art.react('walkout'); sfx.play('crowd_boo', { gap: 0 }); }
    this.end(this.sim.step, s === 'won' ? 1600 : 2600).then(n => this.app.afterGame(n));
  }

  async showResult(v) {
    const sim = this.sim, grade = v && !v.reason ? v.grade : sim.grade(), won = grade > 0;
    const title = ['INVESTORS WALKED OUT', 'SEED ROUND SECURED', 'SERIES B FUNDED', 'DECACORN KEYNOTE'][grade];
    const why = { collapsed: 'You hit the red zone. The VCs left mid-sentence.', drained: 'Your LARP Meter ran dry. The VCs got bored and left.', timedout: 'The keynote ran out of time.', playing: 'You walked off stage.' }[sim.status];
    sfx.play(won ? 'win' : 'lose');
    return this.app.ui.result({
      outcome: won ? 'win' : 'lose', title, stars: won ? grade : null,
      subtitle: won ? (this.gs.demoDay ? `Keynote at Demo Day: ${this.gs.demoDay}x rewards!` : 'Keynote pitch') : why,
      stats: [{ label: 'RAISED', value: cashK(v && !v.reason ? Math.max(0, v.cash) : 0) }, { label: 'LARP METER', value: `${Math.round(sim.larp)}%` }],
      rewards: rewardRows(v), buttons: [{ label: 'BACK TO CITY', kind: 'ok', value: 'back' }],
    });
  }

  draw(delta) { this.hud?.paint(this, delta); }
}

/** A row of pixel flame tongues rising from baseY: gold at the root, then amber, red at the tips. */
function flames(g, x0, x1, baseY, height, t, seed, skip = null) {
  for (let x = x0; x < x1; x += 2) {
    if (skip && x >= skip.x - 2 && x <= skip.x + skip.w + 1) continue;
    const n = (Math.sin(x * 0.71 + t * 9 + seed) * 0.5 + 0.5) * (Math.sin(x * 0.23 - t * 5.3 + seed * 3) * 0.5 + 0.5);
    const h = Math.round(height * (0.35 + 0.65 * n));
    if (h < 2) continue;
    g.fillStyle(PAL.red, 0.9).fillRect(x, baseY - h, 2, h);
    g.fillStyle(PAL.amber).fillRect(x, baseY - Math.round(h * 0.7), 2, Math.round(h * 0.7));
    g.fillStyle(PAL.gold).fillRect(x, baseY - Math.round(h * 0.4), 2, Math.round(h * 0.4));
    if (h > 6) g.fillStyle(0xfff0b0).fillRect(x, baseY - Math.round(h * 0.15), 2, Math.round(h * 0.15));
  }
}

function touchButtons(onChange, onTap) {
  const el = document.createElement('div');
  el.className = 'mg-touch';
  el.innerHTML = '<button data-k="2">&lt;</button><button data-k="1" class="hold">TAP TO PITCH</button><button data-k="4">&gt;</button>';
  const down = new Map();
  const sync = () => onChange([...down.values()].reduce((a, b) => a | b, 0));
  el.querySelectorAll('button').forEach(b => {
    b.addEventListener('pointerdown', e => { e.preventDefault(); if (b.dataset.k === '1') return onTap(); b.setPointerCapture(e.pointerId); down.set(e.pointerId, +b.dataset.k); sync(); });
    const up = e => { down.delete(e.pointerId); sync(); };
    b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up);
  });
  document.body.appendChild(el);
  return el;
}

/** Overlay scene: same 320 x 180 virtual canvas as PitchScene, drawn on top. */
class PitchHud extends Phaser.Scene {
  init({ ctl }) { this.ctl = ctl; ctl.hud = this; this.parts = []; this.needle = 0; this.flashT = 0; this.boom = 0; }
  create() {
    fitCamera(this, W, H); applyGrade(this.cameras.main, this.ctl.app.settings().grade);
    this.g = this.add.graphics(); this.fire = this.add.graphics().setDepth(5); this.fx = this.add.graphics().setDepth(6);
    const labels = this.ctl.app.cfg.pitch.meter_labels;
    this.title = text(this, DIAL.x, SCREEN.y + 2, 'LARP METER', { font: 'mini', tint: PAL.mist, ox: 0.5, depth: 2 });
    this.band = text(this, DIAL.x, DIAL.y - 16, labels[0].toUpperCase(), { font: 'mini', tint: BANDS[0], ox: 0.5, depth: 2 });
    this.val = text(this, BAR.x - 3, BAR.y + BAR.h, '$0K', { font: 'mini', tint: PAL.white, ox: 1, oy: 0.5, depth: 2 });
    this.goal = text(this, BAR.x + BAR.w / 2, SCREEN.y + 2, '', { font: 'mini', tint: PAL.gold, ox: 0.5, depth: 2 });
    this.lo = text(this, GAUGE_BOX.x - 2, GAUGE_BOX.y, 'BORING', { font: 'mini', tint: PAL.cream, ox: 1, depth: 2 });
    this.hi = text(this, GAUGE_BOX.x + GAUGE_BOX.w + 2, GAUGE_BOX.y, 'SEC RAID', { font: 'mini', tint: PAL.cream, depth: 2 });
    this.hint = text(this, W / 2, 118, 'TAP SPACE TO PITCH  -  A / D TO BALANCE', { font: 'mini', tint: PAL.gold, ox: 0.5, depth: 7 });
    this.note = text(this, W / 2, 40, '', { tint: PAL.gold, ox: 0.5, depth: 7 }).setAlpha(0);
  }
  // Scene events outlive a restart, so per-frame work lives in update() rather than an 'update' listener.
  update(t, d) { this.ctl.frame(d); }
  flash() { this.flashT = 8; }
  toast(s, tint) { this.note.setText(s).setTint(tint).setAlpha(1).setY(44); this.tweens.add({ targets: this.note, y: 34, alpha: 0, duration: 1400, delay: 500 }); }
  explode() {
    this.boom = 1;
    for (let i = 0; i < 90; i++) { const a = Math.random() * Math.PI * 2, v = 0.6 + Math.random() * 2.4;
      const life = 40 + Math.random() * 30; this.parts.push({ x: DIAL.x, y: DIAL.y - 12, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 1, life, max: life, k: 1 }); }
  }
  confetti() {
    for (let i = 0; i < 70; i++) this.parts.push({ x: 40 + Math.random() * 240, y: -4, vx: (Math.random() - 0.5) * 0.6, vy: 0.4 + Math.random() * 0.8, life: 160, k: 2, c: [PAL.gold, PAL.green, PAL.cyan, PAL.coral][i % 4] });
  }

  paint(ctl, delta) {
    const sim = ctl.sim, g = this.g.clear(), f = this.fire.clear(), fx = this.fx.clear(), t = this.time.now / 1000, dt = delta / 16.7;
    this.needle += (ctl.meter() - this.needle) * Math.min(1, 0.25 * dt);
    const v = this.needle, band = Math.min(4, Math.floor(v * 5)), heat = Math.max(0, (v - 0.55) / 0.45);
    this.hint.setVisible(!ctl.started);

    box(g, SCREEN.x, SCREEN.y, SCREEN.w, SCREEN.h, PAL.ink);
    for (let y = SCREEN.y; y < SCREEN.y + SCREEN.h; y += 3) g.fillStyle(PAL.blue, 0.12).fillRect(SCREEN.x, y, SCREEN.w, 1);
    if (this.flashT > 0) { this.flashT--; g.fillStyle(PAL.red, 0.25).fillRect(SCREEN.x, SCREEN.y, SCREEN.w, SCREEN.h); }

    // the dial: five bands on a half ring, shaking harder as it heats up
    const shake = heat > 0 ? (Math.random() - 0.5) * heat * 2.4 : 0, cx = DIAL.x + shake, cy = DIAL.y;
    for (let i = 0; i < 5; i++) {
      const a0 = Math.PI + i * Math.PI / 5, a1 = a0 + Math.PI / 5;
      g.fillStyle(BANDS[i], i === band ? 1 : 0.75).beginPath().arc(cx, cy, DIAL.r, a0, a1).arc(cx, cy, DIAL.r0, a1, a0, true).closePath().fillPath();
      g.lineStyle(1, PAL.ol).beginPath().moveTo(cx + Math.cos(a0) * DIAL.r0, cy + Math.sin(a0) * DIAL.r0).lineTo(cx + Math.cos(a0) * DIAL.r, cy + Math.sin(a0) * DIAL.r).strokePath();
    }
    g.lineStyle(1, PAL.ol).beginPath().arc(cx, cy, DIAL.r, Math.PI, 0).strokePath().beginPath().arc(cx, cy, DIAL.r0, Math.PI, 0).strokePath();
    ctl.app.cfg.pitch.physics.larp_stars.forEach((pct, i) => {          // where 2 and 3 stars start: gold pips outside the ring
      const a = Math.PI + pct / 100 * Math.PI, got = v * 100 >= pct;
      for (let k = 0; k <= i + 1; k++) {
        const ak = a + (k - (i + 1) / 2) * 0.09, x = Math.round(cx + Math.cos(ak) * (DIAL.r + 4)), y = Math.round(cy + Math.sin(ak) * (DIAL.r + 4));
        g.fillStyle(PAL.ol).fillRect(x - 2, y - 2, 4, 4).fillStyle(got ? PAL.gold : PAL.slate).fillRect(x - 1, y - 1, 2, 2);
      }
    });
    const a = Math.PI + v * Math.PI, wob = heat > 0.5 ? Math.sin(t * 40) * 0.05 * heat : 0;
    g.lineStyle(3, PAL.ol).lineBetween(cx, cy, cx + Math.cos(a + wob) * (DIAL.r - 2), cy + Math.sin(a + wob) * (DIAL.r - 2));
    g.lineStyle(1, PAL.white).lineBetween(cx, cy, cx + Math.cos(a + wob) * (DIAL.r - 3), cy + Math.sin(a + wob) * (DIAL.r - 3));
    g.fillStyle(PAL.ol).fillCircle(cx, cy, 4).fillStyle(PAL.gold).fillCircle(cx, cy, 2);
    this.band.setText(ctl.app.cfg.pitch.meter_labels[band].toUpperCase()).setTint(BANDS[band]).setX(cx);
    this.band.setAlpha(band === 4 && Math.floor(t * 4) % 2 ? 0.5 : 1);

    // money raised so far, climbing to this pitch's payout, with the funding-round lines
    const p = progress(sim.height);
    box(g, BAR.x, BAR.y, BAR.w, BAR.h, PAL.ol);
    const fill = Math.round(p * BAR.h);
    g.fillStyle(PAL.green).fillRect(BAR.x, BAR.y + BAR.h - fill, BAR.w, fill);
    GAUGE.checkpoints.forEach((h, i) => {
      const y = BAR.y + BAR.h - Math.round(progress(h) * BAR.h), col = sim.passed[i] ? (ctl.sim.clean > i || i === 0 && ctl.sim.clean ? PAL.gold : PAL.steel) : PAL.sand;
      g.fillStyle(col).fillRect(BAR.x - 3, y, BAR.w + 6, 1);
    });
    const goal = ctl.target();
    this.goal.setText(cashK(goal));
    this.val.setText(cashK(Math.floor(p * goal))).setY(BAR.y + BAR.h - fill);

    // the balance gauge (the prototype's: green zone shrinks, red ends grow)
    const k = GAUGE_BOX.w / GAUGE.w, red = redWidth(sim.height, sim.ph.red) * k, green = safeHalf(sim.height, sim.ph.green) * (GAUGE.w / 2 / 92) * 2 * k;
    const gx = GAUGE_BOX.x, gy = GAUGE_BOX.y, gw = GAUGE_BOX.w, gh = GAUGE_BOX.h, mid = gx + gw / 2;
    box(g, gx, gy, gw, gh, PAL.ink);
    g.fillStyle(PAL.gold, 0.2).fillRect(gx + red, gy, gw - 2 * red, gh);
    g.fillStyle(PAL.green).fillRect(mid - green / 2, gy, green, gh);
    g.fillStyle(PAL.red).fillRect(gx, gy, red, gh).fillRect(gx + gw - red, gy, red, gh);
    const nx = Math.max(gx, Math.min(gx + gw, mid + sim.wobble * (GAUGE.w / 2 / 92) * k));
    g.fillStyle(PAL.ol).fillRect(Math.round(nx) - 2, gy - 1, 4, gh + 3).fillStyle(PAL.white).fillRect(Math.round(nx) - 1, gy, 2, gh + 1);

    // fire stays on the meter's screen: flame tongues along its bottom edge past HIGH, embers rising inside it
    // the CEO's speech bubble sits under the screen on the stage below this layer: keep flames and embers off it
    const cb = this.ctl.art?.ceoBubble, keep = cb?.active && cb.visible !== false && cb.rect ? cb.rect : null;
    const inKeep = (x, y) => keep && x >= keep.x - 2 && x <= keep.x + keep.w + 1 && y >= keep.y - 2 && y <= keep.y + keep.h + 1;
    if (heat > 0) flames(f, SCREEN.x, SCREEN.x + SCREEN.w, SCREEN.y + SCREEN.h + 1, 3 + heat * 14, t, 1, keep);
    if (band === 4) g.fillStyle(PAL.red, 0.08 + 0.06 * Math.sin(t * 9)).fillRect(SCREEN.x, SCREEN.y, SCREEN.w, SCREEN.h);
    const rate = heat * heat * 2.5 * dt + (this.boom ? 2 : 0);
    for (let n = rate; n > 0; n--) {
      if (Math.random() > n) break;
      const life = 24 + Math.random() * 30;
      this.parts.push({ x: SCREEN.x + Math.random() * SCREEN.w, y: SCREEN.y + SCREEN.h - 8 - Math.random() * 8,
        vx: (Math.random() - 0.5) * 0.4, vy: -0.35 - Math.random() * (0.4 + heat * 0.6), life, max: life, k: 0 });
    }
    for (let i = this.parts.length - 1; i >= 0; i--) {
      const q = this.parts[i];
      q.x += q.vx * dt; q.y += q.vy * dt; q.life -= dt;
      if (q.k === 2) { q.vx += (Math.random() - 0.5) * 0.05; fx.fillStyle(q.c).fillRect(Math.round(q.x), Math.round(q.y), 2, 1); }
      else {
        if (q.k === 1) q.vy += 0.03 * dt;
        const a = q.life / (q.max || 60), col = a > 0.8 ? 0xfff0b0 : a > 0.6 ? PAL.gold : a > 0.4 ? PAL.amber : a > 0.2 ? PAL.red : 0x52607c;
        if (!inKeep(q.x, q.y)) f.fillStyle(col, a > 0.2 ? 1 : a * 3).fillRect(Math.round(q.x + Math.sin(q.y * 0.4) * 0.6), Math.round(q.y), a > 0.6 ? 2 : 1, a > 0.6 ? 2 : 1);
      }
      const off = q.k === 2 ? q.y > H + 8 : q.x < SCREEN.x || q.x >= SCREEN.x + SCREEN.w || q.y < SCREEN.y || q.y >= SCREEN.y + SCREEN.h;
      if (q.life <= 0 || off) this.parts.splice(i, 1);
    }
    if (this.boom) { this.boom = Math.max(0, this.boom - 0.02 * dt); fx.fillStyle(0xfff0b0, this.boom * 0.5).fillRect(SCREEN.x, SCREEN.y, SCREEN.w, SCREEN.h); }
  }
}
