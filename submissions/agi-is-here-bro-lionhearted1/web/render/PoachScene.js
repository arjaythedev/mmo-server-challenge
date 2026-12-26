// Rival company's office floor close-up (320 x 180 virtual canvas, integer zoom), in the city's palette, outlines,
// people and pixel font. Only drawing and animation; the game client owns the raid rules and calls the hooks:
//   scene.popUp(r, c, kind)   kind: 'intern' (Burnt-out Intern, coffee) | 'dev' (10x Cracked Dev, shades) | 'hr' (HR Compliance, clipboard)
//   scene.bonk(r, c)          hit: 2-frame squash, stars, "BONK!", then ducks
//   scene.escape(r, c)        missed: hops, "NOPE!", ducks
//   scene.hide(r, c) / scene.clear()     scene.pop(r, c, text, colour)  floating text over a cubicle (e.g. "LAWSUIT!")
//   scene.cellRect(r, c) -> {x, y, w, h} in scene pixels (for hit-testing clicks/taps)
import { preloadAssets, applyGrade } from './assets.js';
import { transitionIn } from './transition.js';
import { lookTexture } from './looks.js';
import { PAL, fitCamera, text, box } from './scenekit.js';

const W = 320, H = 180, CX = 97, CY = 66, CW = 42, CH = 34;
const KINDS = { intern: { r: 0 }, dev: { r: 3 }, hr: { r: 2 } };   // outfit rank per kind; each pop-up is a random look
const HIDDEN = 16, POP_STEPS = [16, 10, 4, 0];                      // pop-up: 3 frames from hidden to fully up

export class PoachScene extends Phaser.Scene {
  constructor() { super('PoachScene'); this.demo = false; }
  cellRect(r, c) { return { x: CX + c * CW, y: CY + r * CH, w: CW - 2, h: CH - 2 }; }
  init(data) { this.demo = !!(data && data.demo); this.onEnd = data?.onEnd; this.shake = data?.shake !== false; this.tally = { hires: 0, escaped: 0, lawsuits: 0 }; }                 // scene.start('PoachScene', { demo: true }) runs a scripted demo
  preload() { if (!this.textures.exists('atlas')) preloadAssets(this); }

  create() {
    fitCamera(this, W, H); applyGrade(this.cameras.main, this.grade !== false); this.cameras.main.setBackgroundColor('#5a6988'); transitionIn(this, 'poach'); this.rng = new Phaser.Math.RandomDataGenerator(['poach']);
    const g = this.add.graphics();
    // back wall, windows, skirting, ceiling
    g.fillStyle(PAL.cream).fillRect(0, 0, W, 52); g.fillStyle(PAL.ink).fillRect(0, 0, W, 5); g.fillStyle(PAL.ol).fillRect(0, 5, W, 1);
    for (const x of [100, 148, 196]) { box(g, x, 14, 36, 24, PAL.sky); g.fillStyle(PAL.mist).fillRect(x + 17, 14, 2, 24).fillRect(x, 25, 36, 2); g.fillStyle(PAL.white, 0.6).fillRect(x + 3, 17, 6, 1); }
    g.fillStyle(PAL.sand).fillRect(0, 50, W, 3); g.fillStyle(PAL.ol).fillRect(0, 53, W, 1);
    // carpet tiles
    g.fillStyle(PAL.navy).fillRect(0, 54, W, H - 54);
    for (let y = 54; y < H; y += 16) g.fillStyle(PAL.slate).fillRect(0, y, W, 1);
    for (let x = 0; x < W; x += 16) g.fillStyle(PAL.slate).fillRect(x, 54, 1, H - 54);
    // motivational poster with a parody slogan
    box(g, 14, 10, 72, 32, PAL.white); g.fillStyle(PAL.gold).fillRect(16, 12, 68, 3);
    text(this, 50, 18, 'SYNERGY IS', { font: 'mini', tint: PAL.ol, ox: 0.5 }); text(this, 50, 27, 'A LIFESTYLE', { font: 'mini', tint: PAL.brick, ox: 0.5 });
    // water cooler
    box(g, 18, 70, 14, 22, PAL.mist); g.fillStyle(PAL.steel).fillRect(18, 86, 14, 6); box(g, 20, 58, 10, 12, PAL.cyan); g.fillStyle(PAL.white, 0.7).fillRect(22, 60, 2, 7);
    this.add.image(25, 98, 'shadow').setAlpha(0.3);
    // plants (the city's pot trees)
    for (const [x, y] of [[48, 92], [88, 60], [232, 166], [300, 166], [10, 170]]) { this.add.image(x, y + 1, 'shadow').setAlpha(0.3).setDepth(y - 1); this.add.image(x, y, 'atlas', 'pot_tree_g').setOrigin(0.5, 1).setDepth(y); }
    // glass meeting room with a meeting in it
    box(g, 236, 58, 76, 52, PAL.sky); g.fillStyle(PAL.wood).fillRect(258, 80, 32, 12); g.fillStyle(PAL.ol).fillRect(258, 92, 32, 1);
    this.add.image(252, 90, lookTexture(this, this.rng.between(0, 0xffffff), 2), 'bare_right_0').setOrigin(0.5, 1); this.add.image(296, 90, lookTexture(this, this.rng.between(0, 0xffffff), 1), 'bare_left_0').setOrigin(0.5, 1);
    this.glass = this.add.graphics().setDepth(2);
    this.glass.fillStyle(PAL.mist, 0.28).fillRect(236, 58, 76, 52); this.glass.fillStyle(PAL.ol).fillRect(236, 109, 76, 1).fillRect(273, 58, 1, 52);
    this.glass.fillStyle(PAL.white, 0.5).fillRect(240, 62, 1, 10).fillRect(242, 62, 1, 6);
    text(this, 274, 112, 'ALL-HANDS', { font: 'mini', tint: PAL.cream, ox: 0.5, depth: 3 });
    // background desks with people grinding away
    for (const [x, y] of [[40, 128], [40, 158]]) {
      this.add.image(x, y - 6, lookTexture(this, this.rng.between(0, 0xffffff), this.rng.between(0, 3)), 'bare_down_0').setOrigin(0.5, 1).setDepth(y - 6);
      const dg = this.add.graphics().setDepth(y); box(dg, x - 14, y - 6, 28, 8, PAL.wood); box(dg, x - 5, y - 12, 10, 7, PAL.ink); this.add.graphics().setDepth(y + 1).fillStyle(PAL.cyan, 0.8).fillRect(x - 4, y - 11, 8, 5);
    }
    // the 3 x 3 cubicle block: back layer (partition, desk, monitor), the mole, front panel on top
    this.cells = [];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      const { x, y, w } = this.cellRect(r, c), d = 20 + r * 10;
      const back = this.add.graphics().setDepth(d);
      box(back, x, y, w, 9, PAL.steel); back.fillStyle(PAL.mist).fillRect(x, y, w, 2);
      box(back, x + 3, y + 12, w - 6, 5, PAL.wood);
      box(back, x + 23, y + 5, 10, 7, PAL.ink);
      const mon = this.add.graphics().setDepth(d + 1);
      const spr = this.add.image(x + w / 2 - 6, y + 22 + HIDDEN, lookTexture(this, 0, 0), 'bare_down_0').setOrigin(0.5, 1).setDepth(d + 2).setVisible(false);
      const acc = this.add.graphics().setDepth(d + 3);
      const front = this.add.graphics().setDepth(d + 4); box(front, x, y + 22, w, 11, PAL.steel);   // reaches the next row's partition, hiding legs front.fillStyle(PAL.mist).fillRect(x, y + 22, w, 2); front.fillStyle(PAL.slate).fillRect(x + 4, y + 26, w - 8, 1);
      this.cells.push({ r, c, x, y, w, spr, acc, mon, kind: null, off: HIDDEN, state: 'empty', t0: 0, d });
    }
    const base = this.add.graphics().setDepth(60); box(base, CX, CY + 3 * CH - 1, 3 * CW - 2, 8, PAL.slate);      // plinth under the last row
    this.lights = this.add.graphics().setDepth(1); this.fan = this.add.graphics().setDepth(3); this.fx = this.add.graphics().setDepth(90);
    if (this.demo) this.startDemo();
  }
  cell(r, c) { return this.cells[r * 3 + c]; }
  popUp(r, c, kind = 'intern') { const k = this.cell(r, c), K = KINDS[kind] || KINDS.intern; k.kind = kind; if (kind === 'hr' && (this.hrTags = (this.hrTags || 0) + 1) <= 3) this.pop(r, c, "DON'T TAP", PAL.red); k.spr.setTexture(lookTexture(this, (Math.random() * 0x1000000) >>> 0, K.r)); k.state = 'rising'; k.t0 = this.time.now; k.spr.setVisible(true); }
  bonk(r, c) { const k = this.cell(r, c); if (k.state === 'empty') return; if (k.kind === 'hr') this.tally.lawsuits++; else this.tally.hires++; k.state = 'bonked'; k.t0 = this.time.now; this.pop(r, c, 'BONK!', PAL.gold); if (k.kind === 'hr') this.lawsuit(k); }
  /** HR got bonked: a local reaction on that cubicle only (no camera shake: with the colour filter it flashes the whole screen). */
  lawsuit(k) {
    const g = this.add.graphics().setDepth(k.d + 3.5); g.fillStyle(PAL.red, 1).fillRect(k.x, k.y, k.w, 32); g.setAlpha(0.35);
    this.tweens.add({ targets: g, alpha: 0, duration: 450, onComplete: () => g.destroy() });
    if (this.shake) { k.jiggle = this.time.now + 300; }
  }
  escape(r, c) { const k = this.cell(r, c); if (k.state === 'empty') return; this.tally.escaped++; k.state = 'escaping'; k.t0 = this.time.now; this.pop(r, c, 'NOPE!', PAL.coral); }
  hide(r, c) { const k = this.cell(r, c); if (k.state !== 'empty') { k.state = 'sinking'; k.t0 = this.time.now; } }
  clear() { for (const k of this.cells) { k.state = 'empty'; k.off = HIDDEN; k.spr.setVisible(false); k.acc.clear(); } }
  pop(r, c, str, tint) {
    const { x, y, w } = this.cellRect(r, c);
    const t = this.add.container(x + w / 2, y + 6, [text(this, 1, 1, str, { tint: PAL.ol, ox: 0.5, oy: 1 }), text(this, 0, 0, str, { tint, ox: 0.5, oy: 1 })]).setDepth(95);
    this.tweens.add({ targets: t, y: y - 6, alpha: 0, duration: 700, ease: 'Cubic.easeOut', onComplete: () => t.destroy() });
  }

  update() {
    const time = this.time.now;                      // the scene clock, same base as the hooks' timestamps
    const t = time / 1000;
    // ceiling lights (one flickers), monitor glow, the meeting-room fan
    const L = this.lights.clear();
    for (let i = 0; i < 4; i++) { L.fillStyle(0xfff0b0).fillRect(28 + i * 76, 6, 30, 2); L.fillStyle(0xfff0b0, 0.12).fillRect(28 + i * 76 - 6, 8, 42, 6); }   // steady lights (no flicker)
    const F = this.fan.clear(), a = t * 7; F.fillStyle(PAL.ol).fillRect(273, 60, 1, 4);
    F.lineStyle(1, PAL.ol).lineBetween(273 - Math.cos(a) * 7, 64 - Math.sin(a) * 2, 273 + Math.cos(a) * 7, 64 + Math.sin(a) * 2);
    for (const k of this.cells) {
      k.mon.clear().fillStyle(PAL.cyan, 0.75 + 0.1 * Math.sin(t * 0.8 + k.r * 3 + k.c)).fillRect(k.x + 24, k.y + 6, 8, 5);
      const dt = time - k.t0; let frame = 'down_0', squash = 1;
      if (k.state === 'rising') { const i = Math.min(3, Math.floor(dt / 60)); k.off = POP_STEPS[i]; if (i === 3) k.state = 'up'; }
      else if (k.state === 'up') { k.off = 0; }
      else if (k.state === 'bonked') { frame = 'hurt'; squash = Math.floor(dt / 90) % 2 ? 0.8 : 1; k.off = dt > 380 ? Math.min(HIDDEN, (dt - 380) / 12) : 0; if (dt > 520) this.hide(k.r, k.c); }
      else if (k.state === 'escaping') { frame = 'jump_down'; k.off = dt < 160 ? -3 : Math.min(HIDDEN, -3 + (dt - 160) / 8); if (k.off >= HIDDEN) this.hide(k.r, k.c); }
      else if (k.state === 'sinking') { k.off = Math.min(HIDDEN, k.off + 1.5); if (k.off >= HIDDEN) { k.state = 'empty'; k.spr.setVisible(false); } }
      if (k.state === 'empty') { k.acc.clear(); continue; }
      const off = Math.round(k.off), bottom = k.y + 22 + off, panel = k.y + 22, sx = k.x + k.w / 2 - 6, visible = Math.max(0, Math.min(16, panel - (bottom - 16)));
      const jig = k.jiggle && time < k.jiggle ? (Math.floor(time / 40) % 2 ? 1 : -1) : 0;
      k.spr.setFrame(frame === 'hurt' ? frame : 'bare_' + frame).setPosition(sx + jig, bottom).setScale(1, squash); void visible;
      const A = k.acc.clear(), top = bottom - 16 * squash, clip = (yy) => yy < panel;
      if (k.kind === 'dev' && frame !== 'hurt' && clip(top + 9)) A.fillStyle(PAL.ol).fillRect(sx - 5, Math.round(top + 8), 10, 2).fillStyle(PAL.sky).fillRect(sx - 4, Math.round(top + 8), 3, 1).fillRect(sx + 1, Math.round(top + 8), 3, 1);   // shades
      if (k.kind === 'intern' && clip(top + 12)) { box(A, sx + 6, Math.round(top + 10), 3, 4, PAL.white); if (Math.floor(t * 3) % 2) A.fillStyle(PAL.mist, 0.7).fillRect(sx + 7, Math.round(top + 6), 1, 2); }                 // coffee + steam
      if (k.kind === 'hr' && clip(top + 12)) { box(A, sx - 10, Math.round(top + 9), 5, 6, PAL.wood); A.fillStyle(PAL.white).fillRect(sx - 9, Math.round(top + 10), 3, 4); }        // clipboard
      if (k.kind === 'hr' && k.state !== 'bonked' && k.off < 10) {                              // HR: a red "no" sign and a red frame, don't tap
        const cy = Math.round(top - 7), on = Math.floor(t * 4) % 2;
        A.lineStyle(1, PAL.red, 0.9).strokeRect(k.x + 0.5, k.y + 0.5, k.w - 1, 28);
        A.fillStyle(PAL.white).fillCircle(sx, cy, 5).lineStyle(2, on ? PAL.red : PAL.coral).strokeCircle(sx, cy, 5).lineBetween(sx - 3, cy - 3, sx + 3, cy + 3);
      }
      if (k.state === 'bonked') { for (let i = 0; i < 3; i++) { const b = t * 8 + i * 2.1; A.fillStyle(PAL.gold).fillRect(Math.round(sx + Math.cos(b) * 7), Math.round(top - 2 + Math.sin(b) * 2), 2, 2); } }
    }
  }

  /** Sandbox only: random pop-ups, bonks and escapes so the scene can be watched without the game. */
  startDemo() {
    const kinds = ['intern', 'dev', 'hr'];
    this.time.delayedCall(12000, () => { this.demoOver = true; this.clear(); this.onEnd?.({ ...this.tally }); });   // a 12 s raid
    this.time.addEvent({ delay: 260, loop: true, callback: () => {
      if (this.demoOver) return;
      const empty = this.cells.filter(c => c.state === 'empty'), up = this.cells.filter(c => c.state === 'up');
      const k = (up.length >= 3 || !empty.length) && up.length ? up[this.rng.between(0, up.length - 1)] : empty.length ? empty[this.rng.between(0, empty.length - 1)] : null;
      if (!k) return;
      if (k.state === 'empty') this.popUp(k.r, k.c, kinds[this.rng.between(0, 2)]);
      else if (k.state === 'up') { if (this.rng.frac() < 0.6) { this.bonk(k.r, k.c); if (k.kind === 'hr') this.time.delayedCall(250, () => this.pop(k.r, k.c, 'LAWSUIT!', PAL.red)); } else this.escape(k.r, k.c); }
    } });
  }
}
