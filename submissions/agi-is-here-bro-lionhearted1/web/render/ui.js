// UI kit in the game's pixel style (DOM): buttons, modals, "are you sure?" confirms, toasts, people avatars, and the
// "HQ full: who goes?" hiring decision after a poach. Display only: callers get Promises / events and talk to the server.
//   import { UI } from './ui.js'; const ui = new UI({ base: 'assets/' });
//   if (await ui.confirm({ title: 'Fire Chad?', body: '...', ok: 'FIRE', danger: true })) ...
//   ui.toast('Bought GPU Rack', 'good')          // kinds: info | good | bad | gold
//   const choice = await ui.hireChoice({ newcomer, team, desks, used, bonus })   // see below
//   await ui.profile(player)  /  ui.profileHtml(player)        // profile card (self or inspected player), see below
//   const next = await ui.result({ outcome: 'win', title, subtitle, players, stars, stats, rewards, buttons })  // any game's results
import { rankInfo, DEFAULT_RANKS, CREST_COLOR, POINTS } from './ranks.js';
import { loadPeople, lookAvatar } from './looks.js';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const money = n => { n = Math.round(n || 0); const a = Math.abs(n); return a >= 1e6 ? `$${(a / 1e6).toFixed(1)}M` : a >= 1e4 ? `$${(a / 1e3).toFixed(1)}K` : `$${a.toLocaleString('en-US')}`; };

const CSS = base => `
@font-face{font-family:KenneyPixel;src:url(${base}fonts/KenneyPixel.ttf)} @font-face{font-family:KenneyMini;src:url(${base}fonts/KenneyMini.ttf)}
.ui-btn{display:inline-flex;align-items:center;justify-content:center;gap:4px;height:34px;padding:0 14px;border:2px solid #3f2631;cursor:pointer;font:16px KenneyMini,monospace;color:#fff;
  background:#3d5782;box-shadow:inset 0 -4px 0 rgba(0,0,0,.25),inset 0 2px 0 rgba(255,255,255,.18);image-rendering:pixelated;-webkit-font-smoothing:none}
.ui-btn:hover:not(:disabled){filter:brightness(1.15)} .ui-btn:active:not(:disabled){transform:translateY(2px);box-shadow:inset 0 -2px 0 rgba(0,0,0,.25)}
.ui-btn:disabled,.ui-btn.ok:disabled,.ui-btn.danger:disabled,.ui-btn.gold:disabled{background:#4a5773;color:#8b9bb4;cursor:default;box-shadow:none} .ui-btn:focus-visible{outline:2px solid #fdbe53;outline-offset:1px}
.ui-btn.ok{background:#479f4a} .ui-btn.danger{background:#e84537} .ui-btn.gold{background:#e38628} .ui-btn.ghost{background:#262b44;color:#c0cbdc}
.ui-back{position:fixed;inset:0;z-index:60;background:rgba(29,43,58,.6);display:flex;align-items:center;justify-content:center;opacity:0;transition:opacity .15s}
.ui-back.on{opacity:1}
.ui-panel{min-width:300px;max-width:min(560px,calc(100vw - 24px));max-height:calc(100vh - 40px);overflow:auto;padding:14px 16px;background:#262b44;border:3px solid #3f2631;
  box-shadow:inset 0 0 0 2px #52607c,0 6px 0 rgba(0,0,0,.35);color:#fff;font:16px KenneyPixel,monospace;-webkit-font-smoothing:none;transform:scale(.92);transition:transform .15s}
.ui-back.on .ui-panel{transform:none}
.ui-panel h3{margin:0 0 8px;font:16px KenneyMini;color:#fdbe53;font-weight:normal} .ui-panel .body{color:#c0cbdc;line-height:16px;margin-bottom:12px}
.ui-panel .acts{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap} .ui-panel.res-win .acts,.ui-panel.res-lose .acts,.ui-panel.res-draw .acts,.ui-panel.res-info .acts{justify-content:center}
.ui-toasts{position:fixed;left:50%;top:56px;transform:translateX(-50%);z-index:70;display:flex;flex-direction:column;gap:6px;align-items:center;pointer-events:none}
.ui-toast{padding:6px 12px;background:#262b44;border:2px solid #3f2631;box-shadow:inset 0 0 0 2px #52607c;color:#fff;font:16px KenneyMini;-webkit-font-smoothing:none;animation:ui-in .2s ease-out}
.ui-toast.good{box-shadow:inset 0 0 0 2px #84c669} .ui-toast.bad{box-shadow:inset 0 0 0 2px #e84537} .ui-toast.gold{box-shadow:inset 0 0 0 2px #fdbe53;color:#fdbe53}
.ui-toast.out{opacity:0;transition:opacity .4s} @keyframes ui-in{from{transform:translateY(-8px);opacity:0}}
.ui-av{display:inline-block;flex:none;background-repeat:no-repeat;image-rendering:pixelated}
.ui-hire .new{display:flex;gap:10px;align-items:center;padding:8px;margin-bottom:10px;background:#1d2b3a;border:2px dashed #fdbe53}
.ui-hire .meter{display:flex;gap:2px;margin:6px 0 10px} .ui-hire .meter i{flex:1;height:8px;background:#e84537;border:1px solid #3f2631}
.ui-team{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:6px;margin-bottom:12px}
.ui-emp{display:flex;gap:6px;align-items:center;padding:6px;background:#1d2b3a;border:2px solid #3f2631;cursor:pointer;text-align:left;color:#fff;font:16px KenneyPixel}
.ui-emp:hover{border-color:#e84537} .ui-emp.sel{border-color:#e84537;box-shadow:inset 0 0 0 2px #e84537;background:#3d212d}
.ui-emp .n{font-family:KenneyMini;line-height:16px} .ui-emp .r{color:#8b9bb4} .ui-emp .i{color:#84c669}
.ui-small{color:#8b9bb4}
.ui-prof{min-width:min(460px,calc(100vw - 60px))}
.ui-prof.compact{min-width:0;display:flex;flex-direction:column;align-items:center;gap:4px;text-align:center} .ui-prof.compact .nm{font-size:16px;line-height:20px}
.ui-prof.compact .grid{grid-template-columns:repeat(3,1fr);width:100%} .ui-prof.compact .grid>div{padding:4px}
.pf{min-width:min(520px,calc(100vw - 60px));margin:-6px -8px 0}
.pf-cover{position:relative;height:120px;margin:0 0 -44px;background:#3d5782 center 35%/512px auto no-repeat;image-rendering:pixelated;border:2px solid #3f2631;box-shadow:inset 0 -60px 40px -20px rgba(38,43,68,.95)}
.pf-hq{position:absolute;right:6px;top:6px;padding:2px 6px;background:rgba(38,43,68,.85);border:2px solid #3f2631;font:16px KenneyPixel;color:#c0cbdc}
.pf-deco{position:absolute;right:6px;bottom:6px;display:flex;gap:4px} .pf-deco span{padding:2px;background:rgba(38,43,68,.85);border:2px solid #3f2631}
.pf-head{position:relative;display:flex;align-items:flex-end;gap:12px;padding:0 10px}
.pf-port{padding:8px 12px 4px;background:radial-gradient(circle at 50% 60%,#3d5782,#1d2b3a 70%);border:3px solid var(--rc);box-shadow:0 0 0 2px #3f2631,0 0 14px var(--rc)}
.pf-crest{align-self:flex-end;margin:0 -6px -2px -4px;filter:drop-shadow(0 0 6px var(--rc))} .pf-stars{display:flex;gap:2px;margin-top:2px} .pf-stars.sm{justify-content:center}
.pf-id{padding-bottom:4px} .pf-id .nm{font:32px KenneyMini;line-height:34px;color:#fff;text-shadow:2px 2px 0 #3f2631}
.pf-pill{display:inline-flex;align-items:center;gap:4px;margin:2px 0 4px;padding:2px 8px 2px 4px;background:#1d2b3a;border:2px solid var(--rc);color:var(--rc);font:16px KenneyMini}
.pf .pos{color:var(--rc);font-weight:normal;font-family:KenneyMini}
.pf-xp{margin:10px 10px 8px;padding:8px 10px;background:#1d2b3a;border:2px solid #3f2631} .pf-xp .row{display:flex;justify-content:space-between;align-items:center;font-family:KenneyMini} .pf-xp b{color:#fff;font-weight:normal}
.pf-bar{position:relative;display:flex;gap:2px;height:16px;margin:8px 40px 4px 0;padding:2px;background:#262b44;border:2px solid #3f2631}
.pf-bar i{flex:1;background:#3d212d} .pf-bar i.on{background:linear-gradient(var(--rc) 55%,color-mix(in srgb,var(--rc),#3f2631 35%) 55%)}
.pf-bar span{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);font:16px KenneyPixel;color:#fff;text-shadow:1px 1px 0 #3f2631}
.pf-bar .nx{position:absolute;right:-42px;top:50%;transform:translateY(-55%)}
.pf-unl{margin-top:8px} .pf-unl>div{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
.pf-unl .chip{display:inline-flex;align-items:center;gap:4px;padding:2px 8px 2px 3px;background:#262b44;border:2px solid #3f2631;color:#c0cbdc}
.pf-tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:6px;margin:0 10px}
.pf-tile{display:flex;align-items:center;gap:8px;padding:6px 8px;background:#1d2b3a;border:2px solid #3f2631;box-shadow:inset 0 2px 0 rgba(255,255,255,.05)}
.pf-tile .v{font:16px KenneyMini;color:#fdbe53} .pf-tile .l{color:#8b9bb4}
.pf-rec{display:flex;flex-direction:column;gap:5px;margin:8px 10px 2px}
.pf-wl{display:grid;grid-template-columns:70px 1fr 80px;align-items:center;gap:8px} .pf-wl .l{color:#8b9bb4} .pf-wl .n{text-align:right;color:#8b9bb4}
.pf-wl .n b{color:#84c669;font-weight:normal;font-family:KenneyMini} .pf-wl .n em{color:#ff706d;font-style:normal;font-family:KenneyMini}
.pf-wl .b{display:flex;height:10px;background:#262b44;border:2px solid #3f2631} .pf-wl .b .w{background:#84c669} .pf-wl .b .ls{background:#e84537}
.hc-body .pf{margin:0}
.ui-vs{display:flex;align-items:stretch;gap:10px} .ui-vs .side{flex:1;padding:8px;background:#1d2b3a;border:2px solid #3f2631} .ui-vs .me{box-shadow:inset 0 0 0 2px #fdbe53} .ui-vs .opp{box-shadow:inset 0 0 0 2px #e84537}
.ui-vs .mid{display:flex;align-items:center} .ui-vs .mid span{font:32px KenneyMini;color:#e84537;text-shadow:3px 3px 0 #3f2631;animation:ui-pop .4s cubic-bezier(.2,1.6,.4,1)}
.ui-who{cursor:pointer} .ui-who:hover{text-decoration:underline} .ui-prof .top{display:flex;gap:14px;align-items:center}
.ui-prof .big{padding:6px 10px 2px;background:#1d2b3a;border:2px solid #3f2631} .ui-prof .nm{font:32px KenneyMini;line-height:34px;color:#fff}
.ui-prof .rk{display:flex;align-items:center;gap:4px;font-family:KenneyMini;color:#fdbe53}
.ui-prof .lvl{margin:10px 0;padding:8px;background:#1d2b3a;border:2px solid #3f2631} .ui-prof .lvl .row{display:flex;justify-content:space-between;font-family:KenneyMini}
.ui-prof .bar{height:12px;margin:6px 0;background:#262b44;border:2px solid #3f2631} .ui-prof .bar i{display:block;height:100%;background:linear-gradient(#fdbe53 50%,#e38628 50%)}
.ui-prof .next{display:flex;align-items:center;gap:10px;margin-top:6px} .ui-prof .next>div:not(.unl){display:flex;flex-direction:column;align-items:center} .ui-prof .arr{color:#fdbe53;font-family:KenneyMini}
.ui-prof .unl{display:flex;flex-direction:column;gap:2px;margin-left:8px;color:#c0cbdc} .ui-prof .unl>div{display:flex;align-items:center;gap:4px}
.ui-prof .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(100px,1fr));gap:6px} .ui-prof .grid>div{padding:6px;background:#1d2b3a;border:2px solid #3f2631;text-align:center}
.ui-prof .grid .v{font:16px KenneyMini;color:#fdbe53} .ui-prof .grid .l{color:#8b9bb4}
.ui-prof .hq{display:flex;gap:10px;align-items:center;margin-top:10px} .ui-prof .card{position:relative;width:256px;height:192px;border:2px solid #3f2631;flex:none}
.ui-prof .card img{width:256px;height:192px;image-rendering:pixelated;display:block} .ui-prof .card span{position:absolute}
.ui-res{text-align:center;min-width:min(420px,calc(100vw - 60px))}
.ui-res .ban{position:relative;margin:-4px auto 6px;display:inline-block;padding:6px 28px;background:#e38628;border:3px solid #3f2631;box-shadow:inset 0 -4px 0 rgba(0,0,0,.25),inset 0 3px 0 #fdbe53;
  font:32px KenneyMini;color:#fff;text-shadow:2px 2px 0 #3f2631;animation:ui-pop .35s cubic-bezier(.2,1.6,.4,1);isolation:isolate}
.ui-res .ban::before,.ui-res .ban::after{content:'';position:absolute;top:8px;width:14px;height:100%;background:#c34b35;border:3px solid #3f2631;z-index:-1}
.ui-res .ban::before{left:-16px} .ui-res .ban::after{right:-16px}
.ui-res.lose .ban{background:#52607c;box-shadow:inset 0 -4px 0 rgba(0,0,0,.25),inset 0 3px 0 #8b9bb4;animation:ui-drop .5s ease-out} .ui-res.lose .ban::before,.ui-res.lose .ban::after{background:#3d212d}
.ui-res.draw .ban{background:#3d5782} .ui-res.info .ban{background:#479f4a}
.ui-res .sub{color:#c0cbdc;margin-bottom:8px}
.ui-res .ppl{display:flex;justify-content:center;align-items:flex-end;gap:18px;margin:30px 0 8px} .ui-res .pl{position:relative;display:flex;flex-direction:column;align-items:center;gap:2px;font-family:KenneyMini}
.ui-res .pl.win{filter:drop-shadow(0 0 6px #fdbe53)} .ui-res .pl:not(.win){opacity:.75} .ui-res .crown{position:absolute;top:-26px;animation:ui-bob 1.2s ease-in-out infinite}
.ui-res .vs{font:16px KenneyMini;color:#e84537;margin-bottom:28px}
.ui-res .stars{display:flex;justify-content:center;gap:6px;margin:6px 0} .ui-res .stars span{animation:ui-pop .4s cubic-bezier(.2,1.6,.4,1) both}
.ui-res .stats{display:flex;justify-content:center;gap:8px;margin:8px 0} .ui-res .stats>div{min-width:74px;padding:6px 8px;background:#1d2b3a;border:2px solid #3f2631}
.ui-res .stats .v{font:16px KenneyMini;color:#fdbe53} .ui-res .stats .l{color:#8b9bb4}
.ui-res .rew{display:flex;flex-direction:column;align-items:center;gap:4px;margin:8px 0 2px} .ui-res .rew>div{display:flex;align-items:center;gap:6px;font-family:KenneyMini}
.ui-res .rew .good{color:#84c669} .ui-res .rew .bad{color:#ff706d}
.ui-panel.res-lose{filter:saturate(.75)} .ui-panel.res-win{box-shadow:inset 0 0 0 2px #fdbe53,0 6px 0 rgba(0,0,0,.35)}
.ui-conf{position:absolute;top:-10px;width:6px;height:6px;z-index:61;pointer-events:none;animation:ui-fall linear forwards}
@keyframes ui-fall{to{transform:translateY(105vh) rotate(540deg)}} @keyframes ui-pop{from{transform:scale(.2);opacity:0}}
@keyframes ui-drop{from{transform:translateY(-30px) rotate(-6deg);opacity:0}} @keyframes ui-bob{50%{transform:translateY(-3px)}}
`;

// Generated employee names (client-side flavour, GAME_SPEC: employees are counts per type; names are optional)
const FIRST = ['Chad', 'Priya', 'Kai', 'Mo', 'Lena', 'Raj', 'Zoe', 'Ade', 'Sam', 'Yuki', 'Ivy', 'Omar', 'Nina', 'Theo', 'Ana', 'Leo'];
const TAG = ['Prompt Whisperer', 'Vibe Coder', 'Slide Wizard', 'Hype Engineer', 'Token Burner', 'Agent Herder', 'Demo Polisher', '10x (self-reported)'];
export function employeeName(type, k) { const h = [...type].reduce((a, c) => a * 31 + c.charCodeAt(0), k * 7919) >>> 0; return `${FIRST[h % FIRST.length]}, ${TAG[(h >>> 5) % TAG.length]}`; }

export class UI {
  constructor({ base = 'assets/' } = {}) {
    this.base = base; const st = document.createElement('style'); st.textContent = CSS(base); document.head.appendChild(st);
    this.toasts = document.createElement('div'); this.toasts.className = 'ui-toasts'; document.body.appendChild(this.toasts);
    this.atlas = Promise.all([fetch(base + 'atlas.json').then(r => r.json()).then(j => (this.frames = j.frames, j)), loadPeople(base)]).then(([j]) => j);
    this.iconsReady = fetch(base + 'ui/icons.json').then(r => r.json()).then(j => (this.icons = j, j));
  }
  /** A person's sprite as an inline element (frame from the main atlas), scaled k times. */
  avatar(frame, k = 2) {
    const f = this.frames?.[frame]?.frame, sw = 1024 * k; if (!f) return `<i class="ui-av" style="width:${16 * k}px;height:${16 * k}px"></i>`;
    return `<i class="ui-av" style="width:${f.w * k}px;height:${f.h * k}px;background-image:url(${this.base}atlas.png);background-size:${sw}px auto;background-position:-${f.x * k}px -${f.y * k}px"></i>`;
  }
  /** A player's look (looks.js) in their rank outfit, scaled k times; frame 'face' gives the 38 x 38 portrait. */
  look(look, rank = 0, k = 2, frame = 'down_0') { return lookAvatar(look | 0, Math.min(4, rank | 0), k, frame); }
  /** A 16 x 16 HUD icon (ui/icons.png), scaled k times. */
  icon(name, k = 2) {
    const p = this.icons?.icons[name], [W, H] = this.icons?.size || [256, 48]; if (!p) return '';
    return `<i class="ui-av" style="width:${16 * k}px;height:${16 * k}px;background-image:url(${this.base}ui/icons.png);background-size:${W * k}px ${H * k}px;background-position:-${p[0] * k}px -${p[1] * k}px"></i>`;
  }
  /** General results screen for any game (duel, pitch, poach, rank-up...). Resolves with the clicked button's value.
   *  outcome: 'win' | 'lose' | 'draw' | 'info'     title / subtitle: text (defaults per outcome)
   *  players: [{ name, p, rank, winner }]          stars: 0-3 (shown when given)
   *  stats:   [{ label, value }]                   rewards: [{ icon, text, good }]
   *  buttons: [{ label, kind, value }]             (default: one CONTINUE button) */
  async result({ outcome = 'info', title, subtitle = '', players = [], stars = null, stats = [], rewards = [], buttons = [{ label: 'CONTINUE', kind: 'ok', value: 'ok' }] } = {}) {
    await Promise.all([this.atlas, this.iconsReady]);
    const T = { win: 'YOU WON!', lose: 'YOU LOST', draw: 'DRAW', info: 'RESULTS' };
    const html = `<div class="ui-res ${outcome}"><div class="ban"><span>${esc(title || T[outcome])}</span></div>${subtitle ? `<div class="sub">${esc(subtitle)}</div>` : ''}
      ${players.length ? `<div class="ppl">${players.map((p, i) => `${i ? '<span class="vs">VS</span>' : ''}<div class="pl${p.winner ? ' win' : ''}">${p.winner ? `<div class="crown">${this.icon('trophy', 2)}</div>` : ''}${this.look(p.p, p.rank, 3)}<div>${esc(p.name)}</div></div>`).join('')}</div>` : ''}
      ${stars != null ? `<div class="stars">${[0, 1, 2].map(i => `<span style="animation-delay:${0.25 + i * 0.25}s">${this.icon(i < stars ? 'star' : 'star_off', 3)}</span>`).join('')}</div>` : ''}
      ${stats.length ? `<div class="stats">${stats.map(x => `<div><div class="v">${esc(x.value)}</div><div class="l">${esc(x.label)}</div></div>`).join('')}</div>` : ''}
      ${rewards.length ? `<div class="rew">${rewards.map(r => `<div class="${r.good === false ? 'bad' : 'good'}">${r.icon ? this.icon(r.icon, 2) : ''}<span>${esc(r.text)}</span></div>`).join('')}</div>` : ''}</div>`;
    return this.modal({ title: '', html, buttons, cancelValue: buttons[buttons.length - 1].value, onMount: back => {
      back.querySelector('.ui-panel').classList.add('res-' + outcome); back.querySelector('h3').remove();
      if (outcome === 'win') for (let i = 0; i < 60; i++) {                     // pixel confetti
        const c = document.createElement('i'); c.className = 'ui-conf';
        c.style.cssText = `left:${Math.random() * 100}%;background:${['#e84537', '#fdbe53', '#009adc', '#84c669', '#ff706d', '#ffffff'][i % 6]};animation-duration:${1.6 + Math.random() * 1.6}s;animation-delay:${Math.random() * 0.8}s`;
        back.appendChild(c);
      }
    } });
  }
  /** Profile card HTML (used by ui.profile and the HypePad's ME tab).
   *  p: { name, p (look), rank, rp, ranks: [{ title, min_rp }], pos, earned, cash?, employees, income, turf: { id, name },
   *       decorations: [icon names], tiles: [{ icon, v, l }] (extra stat tiles, shown first), record: { pitch: [won, lost], raids: [won, lost], duels: [won, lost], bestWpm }, unlocks: [{ icon, text }], self } */
  profileHtml(p, { compact = false } = {}) {
    const ri = rankInfo(p.rp || 0, p.ranks || DEFAULT_RANKS), r = ri.rank, cur = { title: ri.title }, nxt = ri.next, look = p.p >>> 0, pct = ri.starPct;
    const starRow = k => Array.from({ length: ri.stars }, (_, i) => this.icon(i < ri.earned ? 'star' : 'star_off', k)).join('');
    const rec = (k, label) => { const x = p.record?.[k]; return x ? `<div><div class="v">${x[0]}<span class="ui-small">-${x[1]}</span></div><div class="l">${label}</div></div>` : ''; };
    const stat = (v, l) => `<div><div class="v">${esc(v)}</div><div class="l">${l}</div></div>`;
    if (compact) return `<div class="ui-prof compact"><div class="big">${this.look(look, r, 4)}</div><div class="nm">${esc(p.name)}</div>
      <div class="rk">${this.icon('crest' + r, 2)}<span>${esc(cur.title)}</span></div><div class="pf-stars sm">${starRow(1)}</div><div class="ui-small">${(p.rp | 0).toLocaleString('en-US')} ${POINTS.label}${p.pos ? ` - #${p.pos}` : ''}</div>
      <div class="grid">${rec('duels', 'DUELS W-L')}${p.record?.bestWpm ? stat(p.record.bestWpm, 'BEST WPM') : ''}${stat(money(p.earned), 'EARNED')}</div></div>`;
    // full card: HQ cover, framed portrait, rank-coloured accents, segmented progress, icon stat tiles, W/L bars
    const RC = CREST_COLOR[r], seg = 20, lit = Math.round(pct / 100 * seg);
    const wl = (k, label) => { const x = p.record?.[k]; if (!x) return ''; const t = x[0] + x[1] || 1;
      return `<div class="pf-wl"><span class="l">${label}</span><div class="b"><i class="w" style="width:${x[0] / t * 100}%"></i><i class="ls" style="width:${x[1] / t * 100}%"></i></div><span class="n"><b>${x[0]}</b>W <em>${x[1]}</em>L</span></div>`; };
    const tile = (icon, v, l) => `<div class="pf-tile">${this.icon(icon, 2)}<div><div class="v">${esc(v)}</div><div class="l">${l}</div></div></div>`;
    return `<div class="ui-prof pf" style="--rc:${RC}">
      <div class="pf-cover"${p.turf ? ` style="background-image:url(${this.base}ui/turf_${esc(p.turf.id)}.png)"` : ''}><div class="pf-hq">${p.turf ? `HQ: ${esc(p.turf.name)}` : ''}</div>
        <div class="pf-deco">${(p.decorations || []).slice(0, 4).map(d => `<span>${this.icon(d, 2)}</span>`).join('')}</div></div>
      <div class="pf-head"><div class="pf-port">${this.look(look, r, 2, 'face')}</div>
        <div class="pf-crest">${this.icon('crest' + r, 4)}</div><div class="pf-id"><div class="nm">${esc(p.name)}</div><div class="pf-pill"><span>${esc(cur.title)}</span></div><div class="pf-stars">${starRow(2)}</div>
          <div class="ui-small">${p.pos ? `<b class="pos">#${p.pos}</b> on the leaderboard` : ''}${p.since ? ` - founded ${esc(p.since)}` : ''}</div></div></div>
      <div class="pf-xp"><div class="row"><span>${this.icon('rp', 1)} ${(p.rp | 0).toLocaleString('en-US')} ${POINTS.label}</span><span class="ui-small">${ri.earned < ri.stars ? `<b>${ri.toNextStar.toLocaleString('en-US')}</b> ${POINTS.label} to the next star` : nxt ? `promotion at <b>${nxt.min_rp.toLocaleString('en-US')}</b> ${POINTS.label}` : 'Every star earned. The singularity is you.'}${nxt ? ` - <b>${ri.toNextRank.toLocaleString('en-US')}</b> to <b>${esc(nxt.title)}</b>` : ''}</span></div>
        <div class="pf-bar">${Array.from({ length: seg }, (_, k) => `<i class="${k < lit ? 'on' : ''}"></i>`).join('')}<span>${Math.round(pct)}%</span>
          ${nxt ? `<div class="nx" title="Next: ${esc(nxt.title)}">${this.icon('crest' + (r + 1), 2)}</div>` : ''}</div>
        ${nxt && p.self && (p.unlocks || []).length ? `<div class="pf-unl"><span class="ui-small">UNLOCKS AT ${esc(nxt.title.toUpperCase())}</span><div>${(p.unlocks || []).map(u => `<span class="chip">${this.icon(u.icon, 1)}${esc(u.text)}</span>`).join('')}</div></div>` : ''}</div>
      <div class="pf-tiles">${(p.tiles || []).map(t => tile(t.icon, t.v, t.l)).join('')}${tile('cash', money(p.earned), 'CASH EARNED')}${p.cash != null ? tile('coin', money(p.cash), 'CASH') : ''}${tile('employees', p.employees ?? 0, 'EMPLOYEES')}${p.income != null ? tile('income', '+' + money(p.income) + '/m', 'INCOME') : ''}${p.record?.bestWpm ? tile('time', p.record.bestWpm + ' WPM', 'BEST TYPING') : ''}</div>
      <div class="pf-rec">${wl('pitch', 'PITCHES')}${wl('raids', 'RAIDS')}${wl('duels', 'DUELS')}</div></div>`;
  }
  /** Profile card in a modal. Other players get CHALLENGE TO A DUEL; p.actions = [{ label, value, kind? }] adds buttons
   *  (e.g. VISIT HQ). Resolves 'duel' | 'close' | an action's value. */
  async profile(p) {
    await Promise.all([this.atlas, this.iconsReady]);
    return this.modal({ title: p.self ? 'YOUR PROFILE' : 'FOUNDER PROFILE', html: this.profileHtml(p), cancelValue: 'close',
      buttons: [...(p.self ? [{ label: 'CLOSE', kind: 'ok', value: 'close' }] : [{ label: 'CLOSE', kind: 'ghost', value: 'close' }]),
        ...(p.actions || []).map(a => ({ kind: 'ok', ...a })), ...(p.self ? [] : [{ label: 'CHALLENGE TO A DUEL', kind: 'gold', value: 'duel' }])] });
  }
  /** VS screen before a duel: both compact profile cards facing off. Resolves 'accept' | 'decline'.
   *  title: e.g. 'CHAD CHALLENGES YOU' (incoming) or 'CHALLENGE SENT' (outgoing); waiting: true hides ACCEPT (waiting for them).
   *  lp: { win, lose }, the LP at stake for this player, shown prominently. */
  async versus({ me, opp, title = 'TYPING DUEL', waiting = false, stakes = '', lp = null }) {
    await Promise.all([this.atlas, this.iconsReady]);
    const html = `<div class="ui-vs"><div class="side me">${this.profileHtml(me, { compact: true })}</div><div class="mid"><span>VS</span></div><div class="side opp">${this.profileHtml(opp, { compact: true })}</div></div>
      ${lp && (lp.win || lp.lose) ? `<div style="text-align:center;margin-top:8px;font:16px KenneyMini;color:#c0cbdc">AT STAKE: WIN <b style="color:#63c74d">+${lp.win} LP</b> / LOSE <b style="color:#ff706d">-${lp.lose} LP</b></div>` : ''}
      ${stakes ? `<div class="ui-small" style="text-align:center;margin-top:4px">${esc(stakes)}</div>` : ''}`;
    return this.modal({ title, html, cancelValue: 'decline', buttons: waiting ? [{ label: 'CANCEL', kind: 'ghost', value: 'decline' }]
      : [{ label: 'DECLINE', kind: 'ghost', value: 'decline' }, { label: 'ACCEPT', kind: 'ok', value: 'accept' }] });
  }
  /** Generic modal. buttons: [{ label, kind, value }]. Resolves with the clicked button's value (Esc = cancel value). */
  modal({ title = '', html = '', buttons = [{ label: 'OK', kind: 'ok', value: true }], cancelValue = null, onMount } = {}) {
    return new Promise(res => {
      const back = document.createElement('div'); back.className = 'ui-back';
      back.innerHTML = `<div class="ui-panel" role="dialog" aria-modal="true"><h3>${esc(title)}</h3><div class="body">${html}</div><div class="acts">${buttons.map((b, i) =>
        `<button class="ui-btn ${b.kind || ''}" data-i="${i}">${esc(b.label)}</button>`).join('')}</div></div>`;
      const done = v => { removeEventListener('keydown', key, true); back.classList.remove('on'); setTimeout(() => back.remove(), 160); res(v); };
      const key = e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); done(cancelValue); } if (e.key === 'Enter' && !e.target.closest?.('input')) { e.preventDefault(); const last = buttons.length - 1; done(buttons[last].value); } };
      back.addEventListener('click', e => { if (e.target === back) return done(cancelValue); const b = e.target.closest('[data-i]'); if (b && !b.disabled) done(buttons[+b.dataset.i].value); });
      addEventListener('keydown', key, true); document.body.appendChild(back); requestAnimationFrame(() => back.classList.add('on'));
      back.querySelector('.acts button:last-child')?.focus(); onMount?.(back, done);
    });
  }
  /** "Are you sure?" Resolves true/false. */
  confirm({ title = 'Are you sure?', body = '', ok = 'YES', cancel = 'CANCEL', danger = false } = {}) {
    return this.modal({ title, html: body, cancelValue: false, buttons: [{ label: cancel, kind: 'ghost', value: false }, { label: ok, kind: danger ? 'danger' : 'ok', value: true }] });
  }
  toast(text, kind = 'info', ms = 2600) {
    const t = document.createElement('div'); t.className = 'ui-toast ' + kind; t.textContent = text; this.toasts.appendChild(t);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 400); }, ms);
  }
  /** After a poach when every desk is taken: show the newcomer, the whole team, and let the player pick who goes.
   *  newcomer { type, role, income_per_min, frame }   team [{ id (type), name (role), count, income_per_min, frame }]
   *  Resolves { action: 'fire', type } (fire one of that type, hire the newcomer) | { action: 'bonus' } | { action: 'upgrade' }.
   *  (Server: GAME_SPEC pays the referral bonus automatically today; this needs the hire held while the player decides.) */
  async hireChoice({ newcomer, team, desks, used, bonus = 0, timeoutMs = 0 }) {
    await this.atlas; let pick = null;
    const people = team.flatMap(t => Array.from({ length: t.count }, (_, k) => ({ ...t, k })));
    const html = `<div class="ui-hire"><div class="new">${this.avatar(newcomer.frame, 3)}<div><div style="font-family:KenneyMini;color:#fdbe53">NEW HIRE WAITING</div>
        <div>${esc(employeeName(newcomer.type, 999))}</div><div class="ui-small">${esc(newcomer.role)} - <span style="color:#84c669">+${money(newcomer.income_per_min)}/min</span></div></div></div>
      <div>Your HQ is full: <b style="color:#ff706d">${used}/${desks}</b> desks. Pick someone to let go, or keep your team.</div>
      <div class="meter">${Array.from({ length: Math.min(desks, 40) }, () => '<i></i>').join('')}</div>
      <div class="ui-team">${people.map((p, i) => `<button class="ui-emp" data-p="${i}">${this.avatar(p.frame, 2)}<div><div class="n">${esc(employeeName(p.id, p.k))}</div>
        <div class="r">${esc(p.name)}</div><div class="i">+${money(p.income_per_min)}/min</div></div></button>`).join('')}</div></div>`;
    return this.modal({ title: 'NO DESKS LEFT', html, cancelValue: { action: 'bonus' },
      buttons: [{ label: 'UPGRADE HQ', kind: 'gold', value: { action: 'upgrade' } }, { label: bonus ? `KEEP TEAM (+${money(bonus)})` : 'KEEP TEAM', kind: 'ghost', value: { action: 'bonus' } },
                { label: 'FIRE & HIRE', kind: 'danger', value: 'fire' }],
      onMount: (back, done) => {
        const go = back.querySelector('.acts button:last-child'); go.disabled = true;
        back.querySelectorAll('.ui-emp').forEach(b => b.onclick = () => { back.querySelectorAll('.ui-emp').forEach(x => x.classList.remove('sel')); b.classList.add('sel'); pick = people[+b.dataset.p]; go.disabled = false; go.textContent = `FIRE ${employeeName(pick.id, pick.k).split(',')[0].toUpperCase()} & HIRE`; });
        if (timeoutMs) setTimeout(() => done({ action: 'bonus' }), timeoutMs);
      } }).then(v => v === 'fire' ? { action: 'fire', type: pick.id, who: employeeName(pick.id, pick.k) } : v);
  }
}
