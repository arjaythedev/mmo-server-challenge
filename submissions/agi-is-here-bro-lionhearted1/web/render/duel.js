// Typing duel (PvP, "later" in GAME_SPEC): an arena scene (Phaser, 320 x 180, city palette and people) with a cheering
// crowd, a scoreboard, two racing lanes and confetti, plus a DOM typing panel (crisp text, real keyboard input).
// Display only; the game client owns matchmaking, the seed/passage and the result:
//   const duel = new DuelUI({ game, base: 'assets/' });
//   duel.start({ me: { name, rank, p }, opp: { name, rank, p }, text, lp: { win, lose } });     // p = look id (looks.js); countdown 3-2-1, then typing
//   duel.setOpponent(chars, wpm)                                             // from the server
//   duel.addEventListener('progress' | 'finish', e => e.detail)               // { chars, errors, wpm, acc, ms }
//   duel.addEventListener('help', ...)                                       // the panel's "?" button: showTutorial(ui, 'duel', { force: true })
//   duel.emote(side, memeIdOrMood)                                           // 0 = you, 1 = rival: a meme pops above that racer
//   (memes also pop on their own when a racer pulls ahead or falls behind, and on the win and the loss)
//   duel.result({ won, rp })  /  duel.close()
import { preloadAssets, applyGrade } from './assets.js';
import { transitionIn } from './transition.js';
import { lookTexture } from './looks.js';
import { memePop, memeFor } from './memes.js';
import { PAL, fitCamera, text, box } from './scenekit.js';

const W = 320, H = 180, TRACK = { x0: 40, x1: 284, y: [86, 106] };
const HYPE = ['WOO!!', 'SPEED!', 'CLUTCH!', 'GG!', 'TYPE GOD!', 'NO WAY!'], OOF = ['OOF', 'TYPO!', 'NOOO'];

export class DuelScene extends Phaser.Scene {
  constructor() { super('DuelScene'); this.prog = [0, 0]; this.names = ['YOU', 'RIVAL']; this.wpm = [0, 0]; }
  preload() { if (!this.textures.exists('atlas')) preloadAssets(this); }
  init(data) { this.racers = data?.racers || [{ name: 'YOU', rank: 0, p: 0 }, { name: 'RIVAL', rank: 2, p: 1 }]; this.prog = [0, 0]; this.wpm = [0, 0]; this.done = false; this.lead = 0; this.leadT = 0; this.memes = [null, null]; this.memeN = 0; }
  create() {
    fitCamera(this, W, H); applyGrade(this.cameras.main, true); this.cameras.main.setBackgroundColor('#262b44'); transitionIn(this, 'duel');
    this.rng = new Phaser.Math.RandomDataGenerator(['duel']);
    const g = this.add.graphics();
    g.fillStyle(PAL.plum).fillRect(0, 0, W, 66);                                       // stands
    for (let r = 0; r < 3; r++) { g.fillStyle(r % 2 ? PAL.brickDk : PAL.brick).fillRect(0, 18 + r * 16, W, 14); g.fillStyle(PAL.ol).fillRect(0, 31 + r * 16, W, 1); }
    box(g, 112, 2, 96, 30, PAL.ink); g.fillStyle(PAL.ol).fillRect(115, 5, 90, 24);      // scoreboard
    g.fillStyle(PAL.greenDk).fillRect(0, 66, W, 54);                                    // infield + track
    for (const [i, y] of TRACK.y.entries()) { g.fillStyle(PAL.sand).fillRect(0, y - 9, W, 18); g.fillStyle(PAL.cream).fillRect(0, y - 9, W, 1).fillRect(0, y + 8, W, 1); void i; }
    for (let y = 77; y < 116; y += 4) for (let k = 0; k < 2; k++) g.fillStyle((y / 4 + k) % 2 ? PAL.white : PAL.ol).fillRect(TRACK.x1 + 8 + k * 4, y, 4, 4);   // checkered finish
    g.fillStyle(PAL.white).fillRect(TRACK.x0, 76, 1, 40);
    g.fillStyle(PAL.ink).fillRect(0, 120, W, H - 120); g.fillStyle(PAL.ol).fillRect(0, 120, W, 1);   // the typing panel sits here (DOM)
    // the crowd: people facing us, three rows
    this.crowd = [];
    for (let r = 0; r < 3; r++) for (let i = 0; i < 18; i++) {
      const x = 10 + i * 17.5 + (r % 2) * 8; if (x > 108 && x < 212 && r === 0) continue;
      const p = this.rng.between(0, 0xffffff), rk = this.rng.weightedPick([0, 0, 1, 1, 2, 3, 4]), y = 32 + r * 16;
      this.crowd.push({ spr: this.add.image(x, y, lookTexture(this, p, rk), 'down_0').setOrigin(0.5, 1).setDepth(2 + r), p, rk, x, y, ph: i * 0.9 + r, mood: 'idle', until: 0, emo: null });
    }
    // racers, name tags, scoreboard text
    this.run = this.racers.map((rc, k) => this.add.image(TRACK.x0, TRACK.y[k] + 6, lookTexture(this, rc.p | 0, rc.rank | 0), 'right_0').setOrigin(0.5, 1).setDepth(10 + k));
    this.tags = this.racers.map((rc, k) => text(this, TRACK.x0 - 34, TRACK.y[k] - 4, rc.name.slice(0, 7).toUpperCase(), { font: 'mini', tint: k ? PAL.coral : PAL.gold, depth: 12 }));
    this.board = [text(this, 160, 7, '', { font: 'mini', tint: PAL.gold, ox: 0.5, depth: 5 }), text(this, 160, 17, '', { font: 'mini', tint: PAL.coral, ox: 0.5, depth: 5 })];
    this.big = text(this, 160, 88, '', { font: 'pixel', tint: PAL.white, ox: 0.5, oy: 0.5, depth: 50 });
    this.confetti = this.add.particles(160, 0, 'puff', { lifespan: 2600, speedX: { min: -80, max: 80 }, speedY: { min: 20, max: 90 }, gravityY: 30, quantity: 3, frequency: -1,
      tint: [0xe84537, 0xfdbe53, 0x009adc, 0x84c669, 0xff706d, 0xffffff], scale: { min: 1, max: 2 }, rotate: { min: 0, max: 360 }, emitZone: { type: 'random', source: new Phaser.Geom.Rectangle(-160, -4, 320, 4) } }).setDepth(60);
  }
  /** Progress 0..1 and live WPM for both racers (index 0 = you). Milestones make the crowd cheer. */
  setProgress(me, opp, wpmMe, wpmOpp) {
    const before = this.prog.map(p => Math.floor(p * 4)); this.prog = [me, opp]; this.wpm = [wpmMe | 0, wpmOpp | 0];
    if (this.prog.some((p, k) => Math.floor(p * 4) > before[k] && p < 1)) this.react('cheer');
    const d = me - opp, lead = d > 0.03 ? 1 : d < -0.03 ? -1 : this.lead;          // who leads, with a little slack so it does not flicker
    if (lead !== this.lead && lead && !this.done && this.time.now - this.leadT > 2500 && Math.max(me, opp) > 0.08) {
      this.leadT = this.time.now; const ahead = lead > 0 ? 0 : 1;
      this.emote(ahead, 'ahead'); this.emote(1 - ahead, 'behind');
    }
    this.lead = lead;
  }
  /** A meme above a racer (0 = you, 1 = rival): a meme id or a mood. One at a time per racer. */
  emote(side, what, { caption = false, life = 1700 } = {}) {
    if (!this.run?.[side]) return null;
    this.memes[side]?.destroy();
    const s = this.run[side], follow = { get x() { return s.x; }, get y() { return s.y - 21; } };
    return (this.memes[side] = memePop(this, s.x, s.y - 21, what, { follow, caption, life, depth: 45 + side, seed: this.memeN++ * 7 + side }));
  }
  say(str, tint = PAL.white, hold = 650) { this.tweens.killTweensOf(this.big); this.big.setText(str).setTint(tint).setScale(1.6).setAlpha(1);
    this.tweens.add({ targets: this.big, scale: 1, duration: 250, ease: 'Back.easeOut' }); if (hold) this.tweens.add({ targets: this.big, alpha: 0, delay: hold, duration: 250 }); }
  react(mood, ms = 900) {
    const now = this.time.now, pool = mood === 'cheer' ? HYPE : OOF;
    this.crowd.forEach((c, k) => { c.mood = mood; c.until = now + ms; c.emo?.destroy(); c.emo = null;
      if ((k + Math.floor(now / 50)) % 7 === 0) c.emo = this.add.container(c.x, c.y - 17, [text(this, 1, 1, pool[k % pool.length], { font: 'mini', tint: PAL.ol, ox: 0.5, oy: 1 }), text(this, 0, 0, pool[k % pool.length], { font: 'mini', tint: mood === 'cheer' ? PAL.green : PAL.coral, ox: 0.5, oy: 1 })]).setDepth(40); });
  }
  finish(winner) {                                  // 0 = you won, 1 = rival won
    this.done = true; this.react('cheer', 4000); for (let i = 0; i < 6; i++) this.time.delayedCall(i * 250, () => this.confetti.explode(40));
    this.say(winner === 0 ? 'YOU WIN!' : `${this.racers[1].name.toUpperCase()} WINS`, winner === 0 ? PAL.gold : PAL.coral, 0);
    this.emote(winner, 'win', { caption: true, life: 4000 }); this.emote(1 - winner, 'lose', { caption: true, life: 4000 });
  }
  update() {
    const t = this.time.now / 1000;
    this.run.forEach((s, k) => { const rc = this.racers[k], x = TRACK.x0 + (TRACK.x1 - TRACK.x0) * Math.min(1, this.prog[k]), moving = !this.done && this.prog[k] > 0 && this.prog[k] < 1;
      s.x += (x - s.x) * 0.25; s.setFrame(`${moving ? 'right' : 'down'}_${moving ? Math.floor(t * 10) % 4 : 0}`); });
    this.board[0].setText(`${this.racers[0].name.slice(0, 8).toUpperCase()} ${this.wpm[0]} WPM`); this.board[1].setText(`${this.racers[1].name.slice(0, 8).toUpperCase()} ${this.wpm[1]} WPM`);
    for (const c of this.crowd) {
      if (c.mood !== 'idle' && this.time.now > c.until) { c.mood = 'idle'; c.emo?.destroy(); c.emo = null; }
      const cheer = c.mood === 'cheer', dy = cheer ? -Math.round(Math.abs(Math.sin(t * 9 + c.ph)) * 3) : Math.round(Math.sin(t * 1.4 + c.ph) * 0.5);
      c.spr.setFrame(cheer ? 'cheer' : 'down_0').setPosition(c.x + (c.mood === 'oof' ? Math.round(Math.sin(t * 20 + c.ph)) : 0), c.y + dy);
    }
  }
}

const CSS = `
.du{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:30;width:min(760px,calc(100vw - 24px));padding:12px 14px;background:#262b44;border:3px solid #3f2631;
  box-shadow:inset 0 0 0 2px #52607c;color:#fff;font:16px KenneyMini,monospace;-webkit-font-smoothing:none}
.du-txt{font:16px KenneyMini;line-height:24px;letter-spacing:1px;color:#52607c;min-height:72px;word-wrap:break-word;cursor:text}
.du-txt .ok{color:#fff} .du-txt .bad{color:#fff;background:#e84537} .du-txt .cur{box-shadow:-2px 0 0 #fdbe53;animation:du-b 1s steps(1) infinite} @keyframes du-b{50%{box-shadow:none}}
.du-stats{display:flex;gap:16px;margin-top:8px;color:#8b9bb4;font:16px KenneyPixel} .du-stats b{color:#fdbe53;font-weight:normal;font-family:KenneyMini}
.du-in{position:absolute;opacity:0;pointer-events:none;width:1px;height:1px}
.du-help{margin-left:auto;width:24px;height:22px;padding:0;font:16px KenneyMini,monospace;color:#fdbe53;background:#262b44;border:2px solid #3f2631;box-shadow:inset 0 -3px 0 #4a5773;cursor:pointer}
`;
export class DuelUI extends EventTarget {
  constructor({ game }) {
    super(); this.game = game; const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    this.el = document.createElement('div'); this.el.className = 'du'; this.el.style.display = 'none';
    this.el.innerHTML = `<div class="du-txt"></div><div class="du-hint" style="visibility:hidden;color:#ff706d;font:16px KenneyMini;text-align:center;margin-top:4px">TYPO! PRESS BACKSPACE TO FIX THE RED LETTER</div><div class="du-stats"><span>WPM <b class="w">0</b></span><span>ACC <b class="a">100%</b></span><span>TIME <b class="t">0.0s</b></span><span class="du-lp"></span><button class="du-help" title="How to play" aria-label="How to play">?</button></div><input class="du-in" autocomplete="off" autocapitalize="off" spellcheck="false">`;
    document.body.appendChild(this.el); this.txt = this.el.querySelector('.du-txt'); this.inp = this.el.querySelector('.du-in');
    this.el.addEventListener('mousedown', e => { e.preventDefault(); this.inp.focus(); });
    this.inp.addEventListener('keydown', e => e.stopPropagation()); this.inp.addEventListener('keyup', e => e.stopPropagation());
    this.inp.addEventListener('input', () => this.onType());
    this.el.querySelector('.du-help').addEventListener('click', () => this.dispatchEvent(new CustomEvent('help')));
  }
  get scene() { return this.game.scene.getScene('DuelScene'); }
  get isTyping() { return this.el.style.display !== 'none'; }
  start({ me, opp, text: passage, lp = null }) {
    clearTimeout(this.countdown);
    this.el.querySelector('.du-lp').innerHTML = lp && (lp.win || lp.lose) ? `AT STAKE <b style="color:#63c74d">+${lp.win}</b> / <b style="color:#ff706d">-${lp.lose}</b> LP` : '';
    this.el.querySelector('.du-hint').style.visibility = 'hidden';
    this.text = passage; this.typed = ''; this.errors = 0; this.keys = 0; this.t0 = 0; this.oppChars = 0; this.oppWpm = 0; this.finished = false; this.streak = 0;
    if (!this.game.scene.getScene('DuelScene')) this.game.scene.add('DuelScene', DuelScene);
    this.game.scene.start('DuelScene', { racers: [me, opp] }); this.el.style.display = ''; this.inp.value = ''; this.render(); this.inp.disabled = true;
    let n = 3; const tick = () => { const s = this.scene; if (s?.say) s.say(n ? String(n) : 'GO!', n ? 0xffffff : 0x84c669);
      if (n-- > 0) this.countdown = setTimeout(tick, 800); else { this.inp.disabled = false; this.inp.focus(); this.t0 = performance.now(); this.timer = setInterval(() => this.stats(), 100); } };
    this.countdown = setTimeout(tick, 400);
  }
  setOpponent(chars, wpm) { this.oppChars = chars; this.oppWpm = wpm; this.push(); if (!this.finished && chars >= this.text.length) this.end(1); }
  correctPrefix() { let i = 0; while (i < this.typed.length && this.typed[i] === this.text[i]) i++; return i; }
  onType() {
    if (!this.t0 || this.finished) { this.inp.value = this.typed; return; }
    let v = this.inp.value.slice(0, this.text.length);
    const bad = [...v].findIndex((c, k) => c !== this.text[k]);
    if (bad >= 0 && v.length > bad + 1) { v = v.slice(0, bad + 1); this.inp.value = v; }   // no typing past a mistake: fix it first
    const grew = v.length > this.typed.length;
    if (grew) for (let k = this.typed.length; k < v.length; k++) {       // every new character counts (fast typing, paste)
      this.keys++; if (v[k] !== this.text[k]) { this.errors++; this.streak = 0; if (this.errors % 3 === 0) this.scene?.react('oof', 500); } else if (++this.streak % 40 === 0) this.scene?.react('cheer'); }
    this.typed = v; this.render(); this.push();
    this.el.querySelector('.du-hint').style.visibility = bad >= 0 ? 'visible' : 'hidden';
    if (this.typed === this.text) this.end(0);
  }
  wpm() { const min = Math.max(1 / 60, (performance.now() - this.t0) / 60000); return Math.round(this.correctPrefix() / 5 / min); }
  push() { const s = this.scene; if (s?.setProgress) s.setProgress(this.correctPrefix() / this.text.length, this.oppChars / this.text.length, this.wpm(), this.oppWpm);
    this.dispatchEvent(new CustomEvent('progress', { detail: { chars: this.correctPrefix(), errors: this.errors, wpm: this.wpm() } })); }
  stats() { if (!this.t0) return; this.el.querySelector('.w').textContent = this.wpm(); this.el.querySelector('.a').textContent = Math.round(100 * (this.keys - this.errors) / Math.max(1, this.keys)) + '%';
    this.el.querySelector('.t').textContent = ((performance.now() - this.t0) / 1000).toFixed(1) + 's'; }
  render() {
    const esc = c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c] || c), out = [];
    for (let i = 0; i < this.text.length; i++) { const c = this.text[i], tch = this.typed[i];
      out.push(`<span class="${tch === undefined ? (i === this.typed.length ? 'cur' : '') : tch === c ? 'ok' : 'bad'}">${esc(c)}</span>`); }
    this.txt.innerHTML = out.join('');
  }
  end(winner) {
    this.finished = true; clearTimeout(this.countdown); clearInterval(this.timer); this.stats(); this.inp.blur(); this.scene?.finish(winner);
    this.dispatchEvent(new CustomEvent('finish', { detail: { winner, wpm: this.wpm(), acc: Math.round(100 * (this.keys - this.errors) / Math.max(1, this.keys)), ms: performance.now() - this.t0 } }));
  }
  emote(side, what) { return this.scene?.emote?.(side, what); }
  close() { clearTimeout(this.countdown); clearInterval(this.timer); this.el.style.display = 'none'; this.game.scene.stop('DuelScene'); }
}
/** A satirical passage from a seed (the server sends the seed so both players type the same words). */
export function duelText(seed, words = 24) {
  const W = ['synergy', 'agentic', 'pivot', 'runway', 'moat', 'unicorn', 'tokens', 'GPU', 'pre-revenue', 'vibe', 'disrupt', 'scale', 'hype', 'roadmap', 'stealth',
    'prompt', 'wrapper', 'pitch', 'deck', 'burn', 'growth', 'founder', 'demo', 'series', 'seed', 'latency', 'alignment', 'inference', 'blitz', 'hustle'];
  let a = seed >>> 0; const r = () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return Array.from({ length: words }, () => W[Math.floor(r() * W.length)]).join(' ');
}
