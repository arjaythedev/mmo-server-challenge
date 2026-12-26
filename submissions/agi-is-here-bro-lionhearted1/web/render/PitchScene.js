// Keynote auditorium close-up (320 x 180 virtual canvas, integer zoom). Same palette, outlines, people and pixel font
// as the city. This module only draws and animates; the game client owns the pitch rules and calls the hooks:
//   scene.setState({ valuation: 0..1, wobble: -1..1, label: '$1.2B', flash: bool, rank: 0..4,
//                    checkpoints: [{ at: 0..1, label: 'SEED $10M', passed, clean }], slide: 'OUR VISION' })
//   scene.say(line, good)        CEO speech bubble (green = buzzword, red = privacy slip)
//   scene.react(mood)            crowd: 'cheer' (buzzword/milestone/win), 'gasp' (slip), 'walkout' (fatal line), 'neutral'
//   scene.setCeoLook(look)       the CEO on stage wears this look (looks.js); rank comes from setState
//   scene.shout(textOrMemeId, vcIndex?)   one VC calls out in a comic bubble, pops a meme (a meme id) or an emote icon
//                                ('emo_wow' | 'emo_heart' | 'emo_star' | 'emo_zz' | 'emo_chat' ...); vcIndex 0-63, default: a seated one
// On a cheer everyone bounces for ~0.75 s, on a gasp everyone shakes for ~0.9 s. A few VCs shout parody lines in comic
// bubbles with tails and one pops a meme for the mood; bubbles never overlap each other or the CEO's.
import { preloadAssets, applyGrade } from './assets.js';
import { transitionIn } from './transition.js';
import { PAL, fitCamera, text, box, bubble } from './scenekit.js';
import { lookTexture } from './looks.js';
import { comicBubble, memePop, memeFor, MEMES, overlaps } from './memes.js';

const W = 320, H = 180;
const CHEERS = ['WOO!!', 'TAKE MY MONEY!', '100X!!', 'UNICORN!', 'TO THE MOON!', 'WHERE DO I WIRE?', 'TERM SHEET!', 'IS IT AGENTIC?', 'SAY AGI AGAIN!', 'FOMO!!'];
const GASPS = ['GASP!', 'BOO!', 'SELL!', 'YIKES!', 'RUG PULL!', 'SO... A WRAPPER?', 'WHAT IS THE MOAT?', 'MY LPS!', 'DOWN ROUND!', 'WAIT, WHAT?'];
const ROWS = [128, 142, 156, 170], SEATS_X = [...Array(8)].map((_, i) => 24 + i * 16).concat([...Array(8)].map((_, i) => 184 + i * 16));
const SCREEN = { x: 99, y: 13, w: 122, h: 60 };
const EMOS = { cheer: ['emo_heart', 'emo_star', 'emo_wow'], gasp: ['emo_wow', 'emo_zz', 'emo_chat'] };

export class PitchScene extends Phaser.Scene {
  constructor() { super('PitchScene'); this.st = { valuation: 0.1, wobble: 0, label: '$10M', flash: false, rank: 0, checkpoints: [], slide: 'THE FUTURE OF EVERYTHING' }; this.demo = false; }
  setState(s) { Object.assign(this.st, s); }
  setCeoLook(look) { this.ceoLook = look >>> 0; }
  init(data) { this.cheers = data?.cheers?.length ? data.cheers : CHEERS; this.gasps = data?.gasps?.length ? data.gasps : GASPS; this.demo = !!(data && data.demo); this.onEnd = data?.onEnd; this.demoLose = !!data?.lose; }                 // scene.start('PitchScene', { demo: true }) runs a scripted demo
  preload() { if (!this.textures.exists('atlas')) preloadAssets(this); }

  create() {
    fitCamera(this, W, H); applyGrade(this.cameras.main, this.grade !== false); this.cameras.main.setBackgroundColor('#262b44'); transitionIn(this, 'pitch'); this.rng = new Phaser.Math.RandomDataGenerator(['pitch']);
    const g = this.add.graphics();
    // back wall with panels, valance, curtains
    g.fillStyle(PAL.plum).fillRect(0, 0, W, 112); for (let x = 40; x < 280; x += 16) g.fillStyle(PAL.ol, 0.5).fillRect(x, 8, 1, 80);
    for (const [x0, dir] of [[0, 1], [W - 40, -1]]) {
      g.fillStyle(PAL.brick).fillRect(x0, 0, 40, 100);
      for (let x = 2; x < 40; x += 6) { g.fillStyle(PAL.brickDk).fillRect(x0 + x, 0, 2, 100); g.fillStyle(PAL.coral).fillRect(x0 + x + 3, 0, 1, 100); }
      g.fillStyle(PAL.ol).fillRect(dir > 0 ? x0 + 40 : x0 - 1, 0, 1, 100); g.fillStyle(PAL.gold).fillRect(dir > 0 ? x0 + 34 : x0 + 2, 52, 4, 3);   // tie-backs
    }
    g.fillStyle(PAL.brickDk).fillRect(0, 0, W, 7); for (let x = 0; x < W; x += 10) g.fillStyle(PAL.brick).fillCircle(x + 5, 6, 5);
    g.fillStyle(PAL.ol).fillRect(0, 11, W, 1);
    // the big screen
    box(g, 96, 10, 128, 66, PAL.ink); g.fillStyle(PAL.ol).fillRect(SCREEN.x, SCREEN.y, SCREEN.w, SCREEN.h);
    g.fillStyle(PAL.slate).fillRect(158, 77, 4, 10);                                        // screen stand
    // stage floor (planks) and its front edge
    g.fillStyle(PAL.wood).fillRect(0, 86, W, 22); for (let y = 90; y < 108; y += 5) g.fillStyle(PAL.woodDk).fillRect(0, y, W, 1);
    for (let x = 7; x < W; x += 23) g.fillStyle(PAL.woodDk).fillRect(x, 86 + (x % 3) * 5, 1, 5);
    g.fillStyle(PAL.woodDk).fillRect(0, 108, W, 4); g.fillStyle(PAL.ol).fillRect(0, 112, W, 1);
    // audience floor, aisle, exit doors + signs
    g.fillStyle(PAL.ink).fillRect(0, 113, W, H - 113); g.fillStyle(PAL.brickDk).fillRect(152, 113, 16, H - 113);
    for (const x of [2, W - 18]) { box(g, x, 116, 16, 24, PAL.ol, PAL.plum); g.fillStyle(PAL.amber).fillRect(x + (x < 100 ? 12 : 2), 128, 2, 2); }
    for (const x of [10, W - 10]) { const t = text(this, x, 101, 'EXIT', { font: 'mini', tint: PAL.white, ox: 0.5, depth: 2 }); const b = t.getTextBounds().global;
      box(this.add.graphics().setDepth(1), Math.round(b.x) - 2, Math.round(b.y) - 1, Math.round(b.width) + 4, Math.round(b.height) + 2, PAL.greenDk); }
    // podium + CEO behind it
    this.ceo = this.add.image(172, 106, lookTexture(this, this.ceoLook ?? 0, 0), 'bare_down_0').setOrigin(0.5, 1).setDepth(5);   // whole body visible, beside the podium
    this.ceoShadow = this.add.image(172, 106, 'shadow').setAlpha(0.3).setDepth(4);
    const pg = this.add.graphics().setDepth(4); box(pg, 142, 86, 18, 18, PAL.woodDk); pg.fillStyle(PAL.wood).fillRect(144, 88, 14, 3); pg.fillStyle(PAL.gold).fillRect(148, 94, 6, 5);
    pg.fillStyle(PAL.ol).fillRect(158, 78, 1, 9); pg.fillStyle(PAL.slate).fillRect(157, 77, 3, 2);                // mic
    // dynamic layers
    this.screenG = this.add.graphics().setDepth(1); this.lightG = this.add.graphics().setDepth(60).setBlendMode(Phaser.BlendModes.ADD);
    this.slideTxt = text(this, 160, 16, '', { font: 'mini', tint: PAL.mist, ox: 0.5, depth: 2 });
    this.valTxt = text(this, 160, 0, '', { font: 'mini', tint: PAL.white, ox: 0.5, depth: 2 });
    this.cpTxt = [];
    // the crowd: people seen from behind, a seat back in front of each
    this.crowd = [];
    ROWS.forEach((y, row) => {
      const seats = this.add.graphics().setDepth(11 + row * 10);
      SEATS_X.forEach((x, i) => {
        const p = this.rng.between(0, 0xffffff), r = this.rng.weightedPick([0, 0, 1, 1, 2, 2, 3, 4]);
        const spr = this.add.image(x, y - 3, lookTexture(this, p, r), 'up_0').setOrigin(0.5, 1).setDepth(10 + row * 10);
        this.crowd.push({ spr, p, r, x, y: y - 3, row, i, phase: (row * 16 + i) * 0.7, mood: 'neutral', until: 0, emote: null, gone: false });
        box(seats, x - 6, y - 8, 12, 6, PAL.brickDk); seats.fillStyle(PAL.brick).fillRect(x - 5, y - 8, 10, 2);
      });
    });
    this.ceoBubble = null; this.shouts = []; this.sayUntil = 0;
    if (this.demo) this.startDemo();
  }

  say(line, good = true) {
    this.ceoBubble?.destroy();
    this.ceoBubble = comicBubble(this, line, { x: 252, y: 96, tailTo: { x: 184, y: 96 },   // right of the game's LARP dial, which covers the stage above the CEO
       font: 'pixel', fill: good ? PAL.ink : PAL.plum, line: good ? PAL.green : PAL.red, tint: good ? PAL.green : PAL.coral, depth: 80 });
    const r = this.ceoBubble.rect, dx = Math.max(2 - r.x, Math.min(0, W - 2 - (r.x + r.w)));
    if (dx) { this.ceoBubble.x += dx; r.x += dx; }
    this.sayUntil = this.time.now + 1600;
  }
  /** The crowd reacts. A meme pops only when one is given (a key moment: pass its id); otherwise the crowd shouts and emotes. */
  react(mood, meme = null) {
    const now = this.time.now;
    if (mood === 'walkout') return this.walkout();
    if (mood === 'neutral') return this.restore();
    const pool = mood === 'cheer' ? this.cheers || CHEERS : this.gasps || GASPS, which = this.rng.between(0, 5);
    const seated = this.crowd.filter(c => !c.gone && c.row < 3);
    this.crowd.forEach(c => { if (c.gone) return; c.mood = mood; c.until = now + (mood === 'cheer' ? 750 : 920); });
    const order = seated.filter((c, k) => (k + which) % 5 === 0);
    order.forEach((c, k) => {
      if (k === 0) this.shout(meme ? (MEMES.some(m => m.id === meme) ? meme : memeFor(mood, this.rng.between(0, 99))) : EMOS[mood][this.rng.between(0, 2)], c.i + c.row * SEATS_X.length, mood);
      else if (k === 1) this.time.delayedCall(60, () => this.shout(EMOS[mood][this.rng.between(0, 2)], c.i + c.row * SEATS_X.length, mood));
      else if (k < 5) this.time.delayedCall(k * 90, () => this.shout(pool[this.rng.between(0, pool.length - 1)], c.i + c.row * SEATS_X.length, mood));
    });
  }
  /** One VC calls out: a parody line in a comic bubble, or a meme (pass its id). Skipped if there is no free spot. */
  shout(what, vcIndex, mood = 'cheer') {
    const live = this.crowd.filter(c => !c.gone), c = this.crowd[vcIndex] && !this.crowd[vcIndex].gone ? this.crowd[vcIndex] : live[this.rng.between(0, live.length - 1)];
    if (!c) return null;
    this.shouts = (this.shouts || []).filter(o => o.active);
    const taken = [...this.shouts.map(o => o.rect), ...(this.ceoBubble?.active ? [this.ceoBubble.rect] : [])];
    const headY = c.y - 21, meme = MEMES.some(m => m.id === what), icons = this.cache.json.get('uiicons')?.icons, emo = icons?.[what];
    for (const dx of [0, -10, 10, -20, 20, -30, 30]) {
      let o;
      if (emo) {                                                       // a 16 px emote bubble pops over the head and floats off
        const r = { x: c.x + dx - 8, y: headY - 17, w: 16, h: 16 };
        if (r.x < 1 || r.x + r.w > W - 1 || taken.some(t => overlaps(r, t))) continue;
        const img = this.add.image(0, 0, 'ui', emo[1] / 16 * 16 + emo[0] / 16).setOrigin(0.5, 1);
        o = this.add.container(c.x + dx, headY - 1, [img]).setDepth(75 + c.row).setScale(0.5); o.rect = r;
        this.time.delayedCall(60, () => o.active && o.setScale(1.25)); this.time.delayedCall(120, () => o.active && o.setScale(1));
        this.tweens.add({ targets: o, y: headY - 7, alpha: 0, delay: 1100, duration: 300, onComplete: () => o.destroy() });
      } else if (meme) {
        const r = { x: c.x + dx - 14, y: headY - 30, w: 28, h: 28 };
        if (r.x < 1 || r.x + r.w > W - 1 || taken.some(t => overlaps(r, t))) continue;
        o = memePop(this, c.x + dx, headY - 2, what, { depth: 75 + c.row, life: 1500 });
      } else {
        const cheer = mood !== 'gasp';
        o = comicBubble(this, what, { x: c.x + dx, y: headY - 3, tailTo: { x: c.x, y: headY }, fill: cheer ? PAL.cream : PAL.ink, line: PAL.ol, tint: cheer ? PAL.ol : PAL.coral, depth: 75 + c.row });
        const r = o.rect;
        if (r.x < 1 || r.x + r.w > W - 1 || taken.some(t => overlaps(r, t))) { o.destroy(); continue; }
        const y0 = o.y, life = 1100 + this.rng.between(0, 300);
        o.y = y0 + 4; this.time.delayedCall(50, () => { if (o.active) o.y = y0 - 1; }); this.time.delayedCall(100, () => { if (o.active) o.y = y0; });   // pop up, overshoot, settle
        this.tweens.add({ targets: o, y: y0 - 5, alpha: 0, delay: life, duration: 260, onComplete: () => o.destroy() });
      }
      this.shouts.push(o); return o;
    }
    return null;
  }
  walkout() {                       // the fatal line: VCs get up and file out through the side exits
    this.crowd.forEach(c => {
      if (c.gone) return; c.gone = true; c.mood = 'walk'; c.emote?.destroy(); c.emote = null;
      const left = c.x < 160, door = left ? 10 : W - 10, dist = Math.abs(c.x - door); c.dir = left ? 'left' : 'right';
      const d0 = c.row * 120 + this.rng.between(0, 300);
      this.tweens.add({ targets: c.spr, y: c.y - 4, duration: 150, delay: d0 });
      this.tweens.add({ targets: c.spr, x: door, duration: dist * 22, delay: d0 + 200, onComplete: () => c.spr.setVisible(false) });
    });
  }
  restore() { this.crowd.forEach(c => { this.tweens.killTweensOf(c.spr); c.gone = false; c.mood = 'neutral'; c.emote?.destroy(); c.emote = null; c.spr.setVisible(true).setPosition(c.x, c.y).setFrame('up_0'); }); }

  update() {
    const time = this.time.now;                      // the scene clock, same base as the hooks' timestamps
    const t = time / 1000, s = this.st;
    const talking = time < this.sayUntil, ceoTex = lookTexture(this, this.ceoLook ?? 0, s.rank | 0);
    if (this.ceo.texture.key !== ceoTex) this.ceo.setTexture(ceoTex);
    this.ceo.setFrame(`bare_down_${talking ? Math.floor(t * 6) % 2 * 2 : 0}`);
    if (!talking && this.ceoBubble) { this.ceoBubble.destroy(); this.ceoBubble = null; }
    // the slide: title, funding-round lines, the valuation pillar
    const g = this.screenG.clear(), base = SCREEN.y + SCREEN.h - 3, maxH = SCREEN.h - 20;
    g.fillStyle(PAL.blue, 0.10 + 0.04 * Math.sin(t * 2)).fillRect(SCREEN.x, SCREEN.y, SCREEN.w, SCREEN.h);
    this.slideTxt.setText(s.slide || '');
    s.checkpoints.forEach((cp, i) => {
      const y = Math.round(base - cp.at * maxH), col = cp.passed ? (cp.clean ? PAL.gold : PAL.slate) : PAL.sand;
      for (let x = SCREEN.x + 4; x < SCREEN.x + 70; x += 4) g.fillStyle(col).fillRect(x, y, 2, 1);
      if (!this.cpTxt[i]) this.cpTxt[i] = text(this, 0, 0, '', { font: 'mini', depth: 2 });
      this.cpTxt[i].setText(cp.passed ? (cp.clean ? '*' + cp.label : 'x FLAT ROUND') : cp.label).setPosition(SCREEN.x + 72, y - 4).setTint(col);
    });
    const h = Math.max(2, Math.round(s.valuation * maxH)), lean = Math.round((s.wobble || 0) * 10), cx = 134, top = base - h;
    for (let y = 0; y < h; y++) {                                       // the pillar leans with the wobble, banded blue -> green
      const k = y / Math.max(1, h), off = Math.round(lean * k), w = 16;
      g.fillStyle(s.flash ? PAL.red : (k > 0.66 ? PAL.green : k > 0.33 ? PAL.greenDk : PAL.sky)).fillRect(cx - w / 2 + off, base - y - 1, w, 1);
      g.fillStyle(PAL.ol).fillRect(cx - w / 2 + off - 1, base - y - 1, 1, 1).fillRect(cx + w / 2 + off, base - y - 1, 1, 1);
    }
    g.fillStyle(s.flash ? PAL.coral : PAL.gold).fillRect(cx - 9 + lean, top - 1, 18, 2);
    this.valTxt.setText(s.label || '').setPosition(cx + lean, top - 9);
    // spotlights sweep the stage
    const L = this.lightG.clear();
    for (const [x0, d] of [[44, 1], [276, -1]]) { const tx = 160 - d * (10 + Math.sin(t * 0.6 + x0) * 30); L.fillStyle(0xfff0b0, 0.09).fillTriangle(x0, 0, tx - 22, 108, tx + 22, 108); }
    // the crowd
    for (const c of this.crowd) {
      if (c.mood !== 'walk' && c.mood !== 'neutral' && time > c.until) { c.mood = 'neutral'; c.emote?.destroy(); c.emote = null; }
      if (c.mood === 'walk') { c.spr.setFrame(`${c.dir}_${Math.floor(t * 8 + c.i) % 4}`); continue; }
      let dx = 0, dy = 0, frame = 'up_0';
      if (c.mood === 'cheer') { dy = -Math.round(Math.abs(Math.sin(t * 9 + c.phase)) * 4); frame = 'jump_up'; }
      else if (c.mood === 'gasp') dx = Math.round(Math.sin(t * 22 + c.phase) * 1.5);
      else dy = Math.round(Math.sin(t * 1.6 + c.phase) * 0.6 - 0.4);              // breathing
      c.spr.setFrame(frame).setPosition(c.x + dx, c.y + dy);
      c.emote?.setPosition(c.x + dx, c.y + dy - 16);
    }
  }

  /** Sandbox only: a scripted pitch so the scene can be watched without the game. */
  startDemo() {
    const lines = ['AGENTIC AGI AT SCALE!', '10X ARR, ZERO HUMANS!', 'DISRUPTING REALITY ITSELF!', 'WE ARE PRE-REVENUE & PROUD!'];
    const slips = ['We deeply value user privacy...', 'It is honestly just an API wrapper.'];
    let v = 0.08, step = 0;
    this.setState({ checkpoints: [{ at: 0.35, label: 'SEED $10M' }, { at: 0.7, label: 'SERIES A $100M' }] });
    this.time.addEvent({ delay: 1500, loop: true, callback: () => {
      step++;
      if (this.ended) return;
      if (v >= 1) { this.ended = true; this.react('cheer'); this.say('...AND THAT IS WHY WE ARE AGI.', true);        // clean finish
        const clean = this.st.checkpoints.filter(c => c.clean).length;
        this.time.delayedCall(1800, () => this.onEnd?.({ outcome: 'win', stars: 1 + clean, valuation: this.st.label, credibility: 60 + clean * 15 })); return; }
      if (this.demoLose && step === 6) { this.ended = true; this.react('walkout'); this.say('It is honestly just an API wrapper.', false);      // the fatal line
        this.time.delayedCall(3200, () => this.onEnd?.({ outcome: 'lose', stars: 0, valuation: this.st.label, credibility: 12 })); return; }
      const slip = step % 5 === 0;
      if (slip) { this.say(slips[step % 2], false); this.react('gasp'); this.setState({ flash: true, wobble: 0.8 }); }
      else { v = Math.min(1, v + 0.12); this.say(lines[step % lines.length], true); this.react('cheer'); this.setState({ flash: false, wobble: Math.sin(step) * 0.4 }); }
      for (const cp of this.st.checkpoints) if (!cp.passed && v >= cp.at) { cp.passed = true; cp.clean = !slip; }
      const m = Math.round(Math.pow(10, 1 + v * 3)); this.setState({ valuation: v, label: m >= 1000 ? `$${(m / 1000).toFixed(1)}B` : `$${m}M` });
    } });
  }
}
