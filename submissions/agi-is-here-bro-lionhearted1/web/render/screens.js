// Game screens (DOM, pixel style, built on the UI kit): title / start, settings, how to play, the Esc menu,
// "connecting..." and "lost connection". Display only; the game client decides when to show them.
//   const sc = new Screens({ ui, base: 'assets/' });
//   const { name, look } = await sc.title({ intro });   // PLAY pressed with a valid company name; look = lookFromName(name); intro: the first one, after the start screen
//   sc.loading('Connecting to the city...'); sc.hideLoading();
//   await sc.disconnected();                             // resolves when RECONNECT is pressed
//   sc.menu(); sc.settings(); sc.help();                 // settings persist in localStorage; 'settings' event on change
import { lookFromName } from './looks.js';
import { installUiSounds, sfx } from './sfx.js';
import { installCityAudio } from './cityaudio.js';
import { defaultShaders } from './shaders.js';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const DEFAULT_SETTINGS = { music: 60, sfx: 80, grade: true, shake: true, bubbles: true, minimap: true, reduceMotion: false, shaders: defaultShaders() };
const KEY = 'agiisherebro.settings';
const CSS = `
.sc-title{position:fixed;inset:0;z-index:50;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;color:#fff;font:16px KenneyPixel,monospace;-webkit-font-smoothing:none;
  background:radial-gradient(ellipse at center,rgba(29,43,58,.25) 0%,rgba(29,43,58,.75) 100%);transition:opacity .4s}
.sc-title.out{opacity:0;pointer-events:none}
.sc-title.intro .sc-logo{animation:sc-drop .7s cubic-bezier(.2,1.5,.4,1) .35s both,sc-bob 2.6s ease-in-out 1.05s infinite}
.sc-title.intro .sc-card{animation:sc-rise .55s cubic-bezier(.2,1.2,.4,1) .55s both} .sc-title.intro .sc-foot{animation:sc-fade .5s ease .8s both}
@keyframes sc-drop{0%{transform:translateY(-50px) scale(.9);opacity:0}100%{transform:none;opacity:1}}
@keyframes sc-rise{0%{transform:translateY(40px);opacity:0}100%{transform:none;opacity:1}} @keyframes sc-fade{0%{opacity:0}}
@media (prefers-reduced-motion:reduce){.sc-title.intro .sc-logo,.sc-title.intro .sc-card,.sc-title.intro .sc-foot{animation:none}}
.sc-logo{font:64px KenneyMini;line-height:64px;color:#fdbe53;text-shadow:4px 4px 0 #3f2631,-2px -2px 0 #3f2631,2px -2px 0 #3f2631,-2px 2px 0 #3f2631,0 8px 0 #c34b35;animation:sc-bob 2.6s ease-in-out infinite;text-align:center}
.sc-logo small{display:block;font:16px KenneyMini;line-height:20px;color:#fff;text-shadow:2px 2px 0 #3f2631;margin-top:10px}
@keyframes sc-bob{50%{transform:translateY(-6px)}}
.sc-card{display:flex;flex-direction:column;gap:10px;align-items:center;padding:16px 20px;background:#262b44;border:3px solid #3f2631;box-shadow:inset 0 0 0 2px #52607c,0 6px 0 rgba(0,0,0,.35);min-width:min(380px,calc(100vw - 32px))}
.sc-look{display:flex;flex-direction:column;align-items:center;gap:2px;min-height:96px} .sc-look .hint{font-size:12px;opacity:.7}
.sc-name{width:260px;height:36px;padding:0 8px;text-align:center;background:#1d2b3a;border:2px solid #3f2631;box-shadow:inset 0 0 0 2px #52607c;color:#fff;font:16px KenneyMini;outline:none}
.sc-name:focus{box-shadow:inset 0 0 0 2px #fdbe53} .sc-err{min-height:16px;color:#ff706d}
.sc-row{display:flex;gap:8px;flex-wrap:wrap;justify-content:center} .sc-play{height:44px;padding:0 34px;font-size:16px}
.sc-foot{position:fixed;bottom:10px;left:0;right:0;text-align:center;color:#c0cbdc;font:16px KenneyPixel;text-shadow:1px 1px 0 #3f2631}
.sc-set{display:grid;grid-template-columns:1fr auto;gap:8px 16px;align-items:center;min-width:min(400px,calc(100vw - 60px));text-align:left}
.sc-set h4{grid-column:1/-1;margin:6px 0 0;font:16px KenneyMini;color:#8b9bb4;font-weight:normal}
.sc-set input[type=range]{-webkit-appearance:none;appearance:none;width:160px;height:10px;background:#1d2b3a;border:2px solid #3f2631;outline:none}
.sc-set input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:14px;height:18px;background:#fdbe53;border:2px solid #3f2631;cursor:pointer}
.sc-set input[type=range]::-moz-range-thumb{width:12px;height:16px;background:#fdbe53;border:2px solid #3f2631;border-radius:0;cursor:pointer}
.sc-tog{position:relative;width:46px;height:22px;background:#4a5773;border:2px solid #3f2631;cursor:pointer} .sc-tog i{position:absolute;top:2px;left:2px;width:14px;height:14px;background:#c0cbdc;transition:left .12s}
.sc-tog.on{background:#479f4a} .sc-tog.on i{left:26px;background:#fff}
.sc-seg{display:flex;border:2px solid #3f2631} .sc-seg button{font:inherit;font-size:12px;padding:3px 7px;background:#4a5773;color:#c0cbdc;border:0;cursor:pointer} .sc-seg button+button{border-left:2px solid #3f2631} .sc-seg button.on{background:#479f4a;color:#fff}
.sc-keys{display:grid;grid-template-columns:auto 1fr;gap:6px 12px;text-align:left;align-items:center}
.sc-k{display:inline-block;min-width:20px;padding:2px 6px;margin-right:2px;background:#1d2b3a;border:2px solid #3f2631;box-shadow:inset 0 -3px 0 #3f2631;color:#fdbe53;font:16px KenneyMini;text-align:center}
.sc-steps{margin:10px 0 0;padding-left:18px;text-align:left;line-height:18px;color:#c0cbdc} .sc-steps b{color:#fff;font-weight:normal;font-family:KenneyMini}
.sc-load{position:fixed;inset:0;z-index:80;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;background:#1d2b3a;color:#c0cbdc;font:16px KenneyMini;transition:opacity .3s}
.sc-load.out{opacity:0;pointer-events:none} .sc-dots{display:flex;gap:6px} .sc-dots i{width:10px;height:10px;background:#fdbe53;border:2px solid #3f2631;animation:sc-dot 1s steps(2) infinite}
.sc-dots i:nth-child(2){animation-delay:.2s} .sc-dots i:nth-child(3){animation-delay:.4s} @keyframes sc-dot{50%{transform:translateY(-6px)}}
`;

export class Screens extends EventTarget {
  constructor({ ui, base = 'assets/', title = 'AGI IS HERE, BRO', tagline = 'larp. raise. poach. repeat.' }) {
    super(); Object.assign(this, { ui, base, titleText: title, tagline }); const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    this.s = { ...DEFAULT_SETTINGS, ...(JSON.parse(localStorage.getItem(KEY) || '{}')) };
    installUiSounds({ base, volume: this.s.sfx });   // UI blips (render/sfx.js), at the 'Sound effects' volume
    installCityAudio({ base, music: this.s.music, sfx: this.s.sfx });   // city music, car radio, engines (render/cityaudio.js)
  }
  get settingsNow() { return { ...this.s }; }
  /** Title screen over the live city. Your look comes from your name (looks.js), previewed as you type.
   *  Resolves { name, look } when PLAY is pressed with a valid name. */
  async title({ name = localStorage.getItem('agiisherebro.name') || '', online = null, version = 'v0.1', intro = false } = {}) {
    await this.ui.atlas;
    return new Promise(res => {
      const el = document.createElement('div'); el.className = 'sc-title' + (intro ? ' intro' : '');
      el.innerHTML = `<div class="sc-logo">${esc(this.titleText)}<small>${esc(this.tagline)}</small></div>
        <div class="sc-card"><div class="sc-look"><span class="av"></span><span class="hint">your name picks your look</span></div>
          <input class="sc-name" maxlength="16" placeholder="Your company name" value="${esc(name)}" autocomplete="off" spellcheck="false"><div class="sc-err"></div>
          <button class="ui-btn ok sc-play">PLAY</button>
          <div class="sc-row"><button class="ui-btn ghost" data-a="settings">SETTINGS</button><button class="ui-btn ghost" data-a="help">HOW TO PLAY</button></div></div>
        <div class="sc-foot">${online != null ? `${online.toLocaleString('en-US')} founders online - ` : ''}${esc(version)} - art: Kenney, Pixel-Boy &amp; AAA (CC0)</div>`;
      document.body.appendChild(el);
      const inp = el.querySelector('.sc-name'), err = el.querySelector('.sc-err');
      const nameNow = () => inp.value.replace(/\s+/g, ' ').trim();
      const show = () => { const n = nameNow(), av = el.querySelector('.av'); av.innerHTML = this.ui.look(lookFromName(n || 'founder'), 0, 4); av.style.opacity = n ? 1 : 0.4; };
      inp.addEventListener('input', show);
      el.querySelector('[data-a="settings"]').onclick = () => this.settings(); el.querySelector('[data-a="help"]').onclick = () => this.help();
      const play = () => {
        const n = nameNow(), look = lookFromName(n);
        if (n.length < 2) { err.textContent = 'Name your company (2-16 letters)'; inp.focus(); return; }
        if (!/^[A-Za-z0-9 .\-_']+$/.test(n)) { err.textContent = 'Letters, numbers, spaces and . - _ only'; inp.focus(); return; }
        localStorage.setItem('agiisherebro.name', n);
        el.classList.add('out'); setTimeout(() => el.remove(), 400); res({ name: n, look });
      };
      el.querySelector('.sc-play').onclick = play;
      inp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') play(); }); inp.addEventListener('keyup', e => e.stopPropagation());
      show(); inp.focus();
    });
  }
  /** Settings modal: sliders and toggles, saved immediately; dispatches 'settings' with all values on each change. */
  settings() {
    const tog = (k, label) => `<span>${label}</span><button class="sc-tog${this.s[k] ? ' on' : ''}" data-t="${k}" aria-pressed="${this.s[k]}"><i></i></button>`;
    const seg = (k, label, opts) => `<span>${label}</span><span class="sc-seg" role="group">${opts.map(([v, t]) => `<button class="${this.s[k] === v ? 'on' : ''}" data-g="${k}" data-v="${v}" aria-pressed="${this.s[k] === v}">${t}</button>`).join('')}</span>`;
    const sl = (k, label) => `<span>${label}</span><input type="range" min="0" max="100" value="${this.s[k]}" data-s="${k}">`;
    const html = `<div class="sc-set"><h4>SOUND</h4>${sl('music', 'Music')}${sl('sfx', 'Sound effects')}
      <h4>VIEW</h4>${tog('grade', 'Cosy colour filter')}${tog('minimap', 'Minimap')}${tog('bubbles', 'Chat bubbles over heads')}${seg('shaders', 'Lighting shaders', [['off', 'OFF'], ['low', 'LOW'], ['mid', 'MID'], ['high', 'HIGH']])}
      <h4>COMFORT</h4>${tog('shake', 'Screen shake')}${tog('reduceMotion', 'Reduce motion')}</div>`;
    return this.ui.modal({ title: 'SETTINGS', html, buttons: [{ label: 'RESET', kind: 'ghost', value: 'reset' }, { label: 'DONE', kind: 'ok', value: true }], cancelValue: true,
      onMount: back => {
        back.querySelectorAll('[data-t]').forEach(b => b.onclick = () => { const k = b.dataset.t; this.s[k] = !this.s[k]; b.classList.toggle('on', this.s[k]); this.save(); });
        back.querySelectorAll('[data-g]').forEach(b => b.onclick = () => { const k = b.dataset.g; this.s[k] = b.dataset.v; b.parentNode.querySelectorAll('button').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); }); this.save(); });
        back.querySelectorAll('[data-s]').forEach(r => r.oninput = () => { this.s[r.dataset.s] = +r.value; this.save(); });
      } }).then(v => { if (v === 'reset') { this.s = { ...DEFAULT_SETTINGS }; this.save(); return this.settings(); } });
  }
  save() { sfx.setVolume(this.s.sfx); localStorage.setItem(KEY, JSON.stringify(this.s)); this.dispatchEvent(new CustomEvent('settings', { detail: { ...this.s } }));
    window.dispatchEvent(new CustomEvent('agiisherebro:settings', { detail: { ...this.s } }));   // for parts that follow a setting live (lighting shaders) 
  }
  help() {
    const k = (...ks) => `<div>${ks.map(x => `<span class="sc-k">${x}</span>`).join('')}</div>`;
    const html = `<div class="sc-keys">${k('W', 'A', 'S', 'D')}<span>Walk (or the arrow keys, or drag on touch screens)</span>${k('ENTER')}<span>Chat with people nearby</span>
      ${k('TAB')}<span>HypePad: shop, market, HQ, top players, chat</span>${k('M')}<span>City map - click a spot to travel there</span>${k('ESC')}<span>Menu / close</span></div>
      <ol class="sc-steps"><li><b>Find opportunities</b> - glowing icons around the city.</li><li><b>Pitch</b> to VCs for cash, or <b>poach</b> a rival office for employees.</li>
      <li>Employees earn money while you play. <b>Collect</b> it in the HypePad.</li><li>Buy items, move to a bigger HQ, trade shares, climb the <b>five ranks</b>.</li>
      <li>Rush to <b>Demo Day</b> (gold ring on the map): double rewards. It moves every minute.</li></ol>`;
    return this.ui.modal({ title: 'HOW TO PLAY', html, buttons: [{ label: 'GOT IT', kind: 'ok', value: true }], cancelValue: true });
  }
  /** Esc menu. Resolves 'resume' | 'leave'. */
  async menu() {
    for (;;) {
      const v = await this.ui.modal({ title: 'MENU', html: '<div class="ui-small">The city keeps going while this is open.</div>', cancelValue: 'resume',
        buttons: [{ label: 'LEAVE', kind: 'danger', value: 'leave' }, { label: 'HOW TO PLAY', kind: 'ghost', value: 'help' }, { label: 'SETTINGS', kind: 'ghost', value: 'settings' }, { label: 'RESUME', kind: 'ok', value: 'resume' }] });
      if (v === 'settings') { await this.settings(); continue; }
      if (v === 'help') { await this.help(); continue; }
      if (v === 'leave' && !await this.ui.confirm({ title: 'Leave the city?', body: 'Nothing is saved yet: your cash, team and rank go with you, and next time you start over in Mom\'s Basement.', ok: 'LEAVE', danger: true })) continue;
      return v;
    }
  }
  loading(text = 'Connecting to the city...') {
    if (!this.load) { this.load = document.createElement('div'); this.load.className = 'sc-load'; document.body.appendChild(this.load); }
    this.load.classList.remove('out'); this.load.innerHTML = `<div class="sc-logo" style="font-size:32px;line-height:32px">${esc(this.titleText)}</div><div class="sc-dots"><i></i><i></i><i></i></div><div>${esc(text)}</div>`;
  }
  hideLoading() { this.load?.classList.add('out'); }
  disconnected(reason = 'The connection to the city was lost.') {
    return this.ui.modal({ title: 'LOST CONNECTION', html: `${esc(reason)}<br><span class="ui-small">Progress isn't saved yet, so reconnecting starts a fresh company.</span>`, buttons: [{ label: 'RECONNECT', kind: 'ok', value: true }], cancelValue: true });
  }
}
