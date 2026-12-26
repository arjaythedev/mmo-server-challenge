// The poach raid. PoachScene draws the office and the people popping up; PoachHud adds
// the timer, combo and hires, a key label on every cubicle, and turns clicks/taps into whacks.
import { sfx } from '../render/sfx.js';
import { cityAudio } from '../render/cityaudio.js';
import { fitCamera, text, box, PAL } from '../render/scenekit.js';
import { applyGrade } from '../render/assets.js';
import { PoachSim, poachParams } from './sims.js';
import { Minigame, rewardRows } from './minigame.js';

const W = 320, H = 180;
const KEYS = ['KeyQ', 'KeyW', 'KeyE', 'KeyA', 'KeyS', 'KeyD', 'KeyZ', 'KeyX', 'KeyC'];
const KIND = { intern: 'intern', dev: 'dev', hr: 'hr' };
const HIRED = ['POACHED!', 'SIGNED!', 'ACQUI-HIRED!', 'EQUITY GRANT!'];
const SUED = ['HR VIOLATION!', 'LAWSUIT!', 'NON-COMPETE!'];
const pick = a => a[Math.floor(Math.random() * a.length)];

/** The raid track is mastered louder than the city music: this brings it to the same level (measured). */
const RAID_GAIN = 0.6;

/** Fades an <audio> element's volume to `to` over `ms`. */
const fade = (el, to, ms) => new Promise(done => {
  const from = el.volume, t0 = performance.now();
  const step = () => { const k = Math.min(1, (performance.now() - t0) / ms); el.volume = from + (to - from) * k; k < 1 ? requestAnimationFrame(step) : done(); };
  step();
});

export class PoachGame extends Minigame {
  constructor(app) { super(app, { scene: 'PoachScene', hud: 'PoachHud', hudClass: PoachHud }); }

  begin() {
    this.sim = new PoachSim(this.gs.seed, this.gs.steps, poachParams(this.app.cfg.poach.sim));
    this.music();
    this.queue = []; this.ev = []; this.line = { text: 'RAID IN PROGRESS - BONK THE TALENT!', tint: PAL.mist, until: 0 };
  }
  stepNo() { return this.sim.step; }
  /** The raid's own music (assets/music/poach/), looped at the music volume; stops when the raid closes. */
  music() {
    const el = this.track = new Audio('assets/music/poach/funny-game.mp3'), full = Math.min(1, (cityAudio.musicVol ?? 0.33) * RAID_GAIN);
    el.loop = true; el.volume = 0;
    if (full > 0) el.play().then(() => fade(el, full, 1200)).catch(() => {});
  }
  stopMusic() { const el = this.track; this.track = null; if (el) fade(el, 0, 700).then(() => { el.pause(); el.src = ''; }); }
  end(...a) { this.stopMusic(); return super.end(...a); }   // fades out as the raid ends, before the results
  close() { this.stopMusic(); super.close(); }

  key(e, down) {
    if (!down || e.repeat) return;
    if (e.code === 'Escape') return this.quit();
    const cell = KEYS.indexOf(e.code);
    if (cell >= 0) { e.preventDefault(); this.whack(cell); }
  }
  whack(cell) { if (!this.ended) this.queue.push(cell); }

  step() {
    const sim = this.sim, ev = this.ev;
    for (const cell of this.queue) { if (this.inputs.length < 6000) { this.inputs.push([sim.step, cell]); sim.whack(cell, ev); } }
    this.queue.length = 0;
    sim.tick(ev);
    for (const e of ev) this.show(e);
    ev.length = 0;
    if (sim.done) this.end(sim.step, 900).then(n => this.app.afterGame(n));
  }

  show(e) {
    const art = this.art, r = Math.floor(e.cell / 3), c = e.cell % 3;
    if (!art) return;
    const say = (text, tint, ms = 900) => { this.line = { text, tint, until: performance.now() + ms }; };
    switch (e.t) {
      case 'spawn': art.popUp(r, c, KIND[e.role]); break;
      case 'escape': art.escape(r, c); break;
      case 'miss': art.pop(r, c, 'MISS', PAL.steel); break;
      case 'bonk': art.pop(r, c, 'AGAIN!', PAL.gold); break;
      case 'hired':
        art.bonk(r, c);
        say(`${e.role === 'dev' ? 'POACHED A 10X DEV!' : pick(HIRED)}  ${this.sim.combo}x COMBO`, e.role === 'dev' ? PAL.gold : PAL.green);
        break;
      case 'lawsuit':
        art.bonk(r, c); art.pop(r, c, pick(SUED), PAL.red);
        say('GASP! "WE RESPECT NON-COMPETES!" (STUNNED)', PAL.coral, 1200);
        break;
    }
  }

  async showResult(v) {
    const sim = this.sim, ok = v && !v.reason, stars = ok ? v.grade : 0;
    const title = ['RAID FAILED', 'INTERN SCRAPER', 'TALENT RAID', 'HOSTILE TAKEOVER'][stars];
    sfx.play(stars ? 'win' : 'lose');
    return this.app.ui.result({
      outcome: stars ? 'win' : 'lose', title, stars: stars || null,
      subtitle: this.gs.demoDay ? `Raid at Demo Day: ${this.gs.demoDay}x LP!` : 'Rival office raid',
      stats: [{ label: 'POACHED', value: sim.interns + sim.devs }, { label: '10X DEVS', value: sim.devs }, { label: 'LAWSUITS', value: sim.lawsuits }, { label: 'BEST COMBO', value: `${sim.maxCombo}x` }],
      rewards: rewardRows(v), buttons: [{ label: 'BACK TO CITY', kind: 'ok', value: 'back' }],
    });
  }

  draw() { this.hud?.paint(this); }
}

class PoachHud extends Phaser.Scene {
  init({ ctl }) { this.ctl = ctl; ctl.hud = this; }
  create() {
    fitCamera(this, W, H); applyGrade(this.cameras.main, this.ctl.app.settings().grade);
    this.g = this.add.graphics();
    this.time_ = text(this, 8, 2, '', { tint: PAL.white, depth: 2 });
    this.hired = text(this, 96, 2, '', { tint: PAL.green, depth: 2 });
    this.combo = text(this, 186, 2, '', { tint: PAL.gold, depth: 2 });
    this.sued = text(this, 252, 2, '', { tint: PAL.coral, depth: 2 });
    this.line = text(this, W / 2, H - 10, '', { font: 'mini', ox: 0.5, depth: 2 });
    this.caps = KEYS.map(k => text(this, 0, 0, k.slice(3), { font: 'mini', tint: PAL.gold, ox: 0.5, depth: 3 }));
    this.input.on('pointerdown', p => {
      const art = this.ctl.art;
      for (let i = 0; i < 9; i++) { const q = art.cellRect(Math.floor(i / 3), i % 3);
        if (p.worldX >= q.x && p.worldX < q.x + q.w && p.worldY >= q.y && p.worldY < q.y + q.h + 10) return this.ctl.whack(i); }
    });
    this.events.once('shutdown', () => this.input.off('pointerdown'));
  }
  update(t, d) { this.ctl.frame(d); }
  paint(ctl) {
    const sim = ctl.sim, g = this.g.clear(), art = ctl.art;
    box(g, 0, 0, W, 11, PAL.ink);
    const secs = sim.timeLeft / 60;
    this.time_.setText(`TIME ${secs.toFixed(1)}s`).setTint(secs < 5 ? PAL.red : PAL.white);
    this.hired.setText(`HIRED ${sim.interns + sim.devs}`);
    this.combo.setText(`COMBO ${sim.combo}x`);
    this.sued.setText(sim.lawsuits ? `SUED ${sim.lawsuits}` : '');
    if (sim.stun > 0) g.fillStyle(PAL.red, 0.16).fillRect(0, 11, W, H - 11);
    if (art?.cellRect) this.caps.forEach((cap, i) => { const q = art.cellRect(Math.floor(i / 3), i % 3);
      box(g, q.x + 2, q.y + 1, 7, 7, PAL.ink); cap.setPosition(q.x + 6, q.y + 1); });
    const l = ctl.line, live = performance.now() < l.until;
    this.line.setText(live ? l.text : 'RAID IN PROGRESS - BONK THE TALENT!  (Q W E / A S D / Z X C)').setTint(live ? l.tint : PAL.mist);
    box(g, 0, H - 12, W, 12, PAL.ink);
  }
}
