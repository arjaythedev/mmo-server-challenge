// UI sounds: short 8-bit blips and chimes for everyday taps (menus, tabs, the HypePad, items, maps, chat).
// One file per sound in assets/sfx/ui/, listed in assets/sfx/ui/sounds.json (file, where it plays, length, optional gain),
// built by the art branch's build_sfx.py (synthesized, no samples). Swap a sound by replacing its file.
// Inside pitch, poach and duel no click blips play; the crowd sounds (assets/sfx/crowd/) are played by name there.
//   import { sfx, installUiSounds } from './sfx.js';
//   installUiSounds({ base: 'assets/', volume: 80 })   // once; Screens does this for you. Hooks DOM clicks, keys and windows.
//   sfx.play('select')                                   // any name in sounds.json; unknown names are ignored
//   sfx.setVolume(0..100)                                // 0 mutes. Screens passes the 'Sound effects' setting on every change
// Light on phones: 33 small files (about 660 KB in all), fetched once and decoded on the first tap; nothing runs per frame.

const QUIET = '.du, .mg-touch, .ui-res, .ui-vs, .ui-hire';      // duel typing box, minigame touch buttons, pitch/poach results, duel challenge, poach hires

class Sfx {
  constructor() { this.vol = 0.8; this.last = {}; this.lastAny = 0; this.ctx = null; this.bufs = {}; }
  /** Starts loading the sound files. The AudioContext waits for the first tap or key (browsers need a gesture). */
  load(base = 'assets/') {
    if (this.raw) return; const A = window.AudioContext || window.webkitAudioContext; if (!A) return;
    const folder = sub => { const dir = base + 'sfx/' + sub + '/';   // ui: the UI blips; crowd: the pitch and duel crowd
      return fetch(dir + 'sounds.json').then(r => r.json()).then(list => Promise.all(Object.entries(list.sounds || {}).map(([name, s]) =>
        fetch(dir + s.file).then(r => r.ok ? r.arrayBuffer() : null).then(b => b && [name, b, s.gain ?? 1]).catch(() => null)))).then(l => l.filter(Boolean)).catch(() => []); };
    this.raw = Promise.all([folder('ui'), folder('crowd')]).then(([a, b]) => [...a, ...b]);
    this.bufs = {};
    const unlock = () => {
      if (!this.ctx) { this.ctx = new A(); this.gain = this.ctx.createGain(); this.gain.gain.value = this.vol; this.gain.connect(this.ctx.destination);
        this.raw.then(l => l.forEach(([name, b, g]) => this.ctx.decodeAudioData(b.slice(0), buf => { this.bufs[name] = { buf, g }; }, () => {}))); }
      if (this.ctx.state === 'suspended') this.ctx.resume();
    };
    addEventListener('pointerdown', unlock, true); addEventListener('keydown', unlock, true);
    document.addEventListener('visibilitychange', () => { if (!this.ctx) return; document.hidden ? this.ctx.suspend() : this.ctx.resume(); });
  }
  /** A sound that loops quietly under everything else (the crowd clapping through a pitch or duel), fading in. */
  loopStart(name, level = 0.3, fade = 0.8) {
    this.loopStop(0.2); clearTimeout(this.bedRetry); const s = this.bufs?.[name];
    if (!s || !this.ctx || this.ctx.state !== 'running') { const tries = (this.bedTries = (this.bedTries || 0) + 1);   // sound not unlocked or decoded yet
      if (tries < 20) this.bedRetry = setTimeout(() => this.loopStart(name, level, fade), 250); return; }
    this.bedTries = 0;
    const t = this.ctx.currentTime, src = this.ctx.createBufferSource(), g = this.ctx.createGain();
    src.buffer = s.buf; src.loop = true; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(s.g * level, t + fade);
    src.connect(g); g.connect(this.gain); src.start(0); this.bed = { src, g };
  }
  /** Fades the loop out and stops it. */
  loopStop(fade = 0.8) {
    clearTimeout(this.bedRetry); this.bedTries = 0;
    const b = this.bed; this.bed = null; if (!b || !this.ctx) return;
    const t = this.ctx.currentTime; b.g.gain.cancelScheduledValues(t); b.g.gain.setValueAtTime(b.g.gain.value, t); b.g.gain.linearRampToValueAtTime(0, t + fade); b.src.stop(t + fade + 0.05);
  }
  /** Names of the sounds decoded so far. */
  get loaded() { return Object.keys(this.bufs || {}); }
  setVolume(v) { this.vol = Math.max(0, Math.min(1, (+v || 0) / 100)); if (this.gain) this.gain.gain.value = this.vol; }
  /** Plays a sound. gap: ms before the same sound may play again. Returns true if it played. */
  play(name, { gap = 45, rate = 1 } = {}) {
    const s = this.bufs?.[name], now = performance.now(); if (!s || !this.vol || this.ctx.state !== 'running') return false;
    if (now - (this.last[name] || 0) < gap) return false; this.last[name] = this.lastAny = now;
    const src = this.ctx.createBufferSource(); src.buffer = s.buf; src.playbackRate.value = rate;
    if (name.startsWith('crowd_')) {   // one crowd at a time: the last reaction fades out as the new one fades in
      const t = this.ctx.currentTime, g = this.ctx.createGain(), old = this.crowd;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(s.g, t + 0.12); src.connect(g); g.connect(this.gain);
      if (old) { old.g.gain.cancelScheduledValues(t); old.g.gain.setValueAtTime(old.g.gain.value, t); old.g.gain.linearRampToValueAtTime(0, t + 0.35); old.src.stop(t + 0.4); }
      this.crowd = { src, g }; src.onended = () => { if (this.crowd?.src === src) this.crowd = null; };
    } else if (s.g !== 1) { const g = this.ctx.createGain(); g.gain.value = s.g; src.connect(g); g.connect(this.gain); } else src.connect(this.gain);
    src.start(0);
    return true;
  }
  /** Played anything in the last ms? (so a window opening right after a click doesn't double up) */
  recent(ms) { return performance.now() - this.lastAny < ms; }
}
export const sfx = new Sfx();

/** Which sound a click on el makes, or null. Checked most specific first. */
function clickSound(el) {
  const c = (sel) => el.closest(sel);
  if (c(QUIET)) return null;
  // HypePad
  if (c('[data-trade=buy],[data-buy],[data-turf]')) return 'buy';
  if (c('[data-trade=sell]')) return 'sell';
  if (c('[data-collect]')) return 'collect';
  if (c('[data-fire]')) return 'back';
  if (c('[data-use],[data-show]')) return 'equip';
  if (c('[data-tk],[data-q],[data-sg-zoom],[data-sg-mode]')) return 'cursor';
  if (c('.hc-tab,[data-by],[data-goto]')) return 'tab';
  if (c('[data-sg-book]')) return 'book';
  if (c('[data-sg-to]')) return 'pin';
  if (c('[data-sg-map]')) return null;                    // the pad closes and the big map opens: those make the sound
  if (c('.hc-padbtn')) return null;                       // the open/close sound comes from the pad itself
  if (c('.hc-chatsend,.cc-send')) return 'send';
  if (c('[data-who],[data-profile],.ui-who')) return 'select';
  // emotes
  if (c('.emb-edit')) return 'menu';
  if (c('.emp .slot,.emp .pick')) return 'cursor';
  if (c('.emp .reset')) return 'back';
  if (c('.emp .ok')) return 'select';
  if (c('.emb button,.emb [data-e]')) return 'emote';
  // tutorial, title, settings
  if (c('.tut-nav [data-a=next]')) return 'page';
  if (c('.tut-nav [data-a=back]')) return 'back';
  if (c('.tut-help')) return 'select';
  if (c('.sc-play')) return 'start';
  if (c('.sc-tog')) return c('.sc-tog').classList.contains('on') ? 'toggle_off' : 'toggle_on';   // runs before the toggle flips
  if (c('#prompt')) return 'interact';
  if (c('#mini')) return null;                            // map open/close comes from the class change
  // the UI kit's buttons
  const b = c('.ui-btn'); if (b) return b.classList.contains('danger') ? 'back' : b.classList.contains('ghost') ? 'cursor' : 'select';
  if (c('.hc .x,.ui-panel .x')) return 'back';
  if (c('.hc-btn,.hc button,.ui-panel button,.sg button')) return 'select';
  return null;
}

/** Hooks the whole DOM UI. Safe to call more than once. */
export function installUiSounds({ base = 'assets/', volume } = {}) {
  if (volume != null) sfx.setVolume(volume);
  if (sfx.installed) return sfx; sfx.installed = true; sfx.load(base);
  // clicks (capture, so a handler that stops propagation still gets its sound)
  addEventListener('click', e => { const t = e.target instanceof Element && e.target; const n = t && clickSound(t); if (n) sfx.play(n); }, true);
  // keys: Enter sends chat, E / space at a prompt, moving the slider previews the new volume
  addEventListener('keydown', e => {
    const t = e.target; if (e.repeat || (t instanceof Element && t.closest(QUIET))) return;
    if (e.key === 'Enter' && t?.matches?.('.cc-in,.hc-chatin,.hc input[type=text]') && t.value.trim()) return sfx.play('send');
    const p = document.getElementById('prompt'), padBtn = document.querySelector('.hc-padbtn'); if (padBtn && !padBtn.offsetParent) return;   // game UI hidden: a minigame is on
    const typing = t?.matches?.('input,textarea,[contenteditable]');
    const bar = document.querySelector('.emb'); if (/^[0-9]$/.test(e.key) && bar && bar.offsetParent && !typing && !e.ctrlKey && !e.metaKey && !e.altKey && !document.querySelector('.ui-back')) return sfx.play('emote');
    if ((e.key === 'e' || e.key === 'E' || e.key === ' ') && p && p.style.display !== 'none' && !t?.matches?.('input,textarea') && !document.querySelector('.ui-back')) sfx.play('interact');
  }, true);
  addEventListener('input', e => { if (e.target?.matches?.('input[type=range][data-s=sfx]')) sfx.play('cursor', { gap: 90 }); else if (e.target?.matches?.('input[type=range]')) sfx.play('cursor', { gap: 90, rate: 0.8 }); }, true);
  // windows, the HypePad, the big map and toasts, watched instead of wired so the game and HypePad files stay as they are
  const quiet = el => el.closest?.(QUIET) || el.querySelector?.(QUIET);
  new MutationObserver(list => {
    for (const m of list) {
      const el = m.target;
      if (m.type === 'attributes') {
        const was = (m.oldValue || '').split(/\s+/);
        if (el.classList.contains('hc-pad')) { const on = el.classList.contains('open'); if (on !== was.includes('open') && (on || !sfx.recent(150))) sfx.play(on ? 'pad_open' : 'pad_close', { gap: 120 }); }   // a button that closes the pad keeps its own sound
        else if (el.id === 'mini') { const on = el.classList.contains('full'); if (on !== was.includes('full')) sfx.play(on ? 'map_open' : 'map_close', { gap: 120 }); }
        continue;
      }
      for (const n of m.addedNodes) {
        if (!(n instanceof Element)) continue;
        if (n.classList.contains('ui-back') && !quiet(n) && !sfx.recent(90)) sfx.play('menu');
        else if (n.classList.contains('ui-toast') && !sfx.recent(300)) {
          const k = n.classList; sfx.play(k.contains('gold') ? 'fanfare' : k.contains('bad') ? 'error' : k.contains('good') ? 'notify' : 'cursor', { gap: 200 });
        }
      }
      for (const n of m.removedNodes) if (n instanceof Element && n.classList.contains('ui-back') && !quiet(n) && !sfx.recent(400)) sfx.play('back');   // Esc / tap outside (a window fades out for 160 ms after its button)
    }
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
  return sfx;
}
