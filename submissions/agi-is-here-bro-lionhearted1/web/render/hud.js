// HUD: a status bar (cash, rank points, rank, employees, income) and the HypePad, a pixel-art tablet with
// SHOP / MARKET / HQ tabs. Plain DOM + CSS over the game canvas (crisp pixel font, easy scrolling and forms, and the
// market chart lives in its own element so a chart library can mount there).
// The HUD only draws; the game client owns state and networking:
//   const hud = new Hud({ base: 'assets/' }); hud.set({ wallet, shop, market, company }); hud.open('shop') / close() / toggle()
//   hud.addEventListener('buy' | 'trade' | 'collect' | 'turf' | 'fire', e => e.detail)
//   hud.addEventListener('view', e => e.detail.tab)   the tab on screen, or null once the pad closes (subscribe/unsubscribe here)
//   hud.chartHost: the chart's element; hud.setChartRenderer((el, ticker) => ...) replaces the built-in pixel chart.
// Data shapes (all optional, merged on each set()):
//   wallet  { name, cash, rp, ranks? (render/ranks.js), energy?, energy_max?, regen_s? }   the top-left card: crest, stars,
//           progress, cash/energy/income/team; click = 'profile'
//   shop    [{ id, name, desc, price, min_rank, icon, owned, max_owned }]
//   market  { tickers: [{ sym, name, icon, price, change, history: [price...] }], holdings: { SYM: qty } }
//           or { scam: { sym, price, change, mine, tf, tfs: ['1M'...], tape: [{ t, side, price, qty }], busy,
//                        estimate(side, qty) -> { ok, text } } }   one token: chart, timeframes, tape, BUY/SELL
//           (events 'tf' { tf } and 'trade' { sym, side: 'buy'|'sell', qty }; the chart renderer gets (el, scam))
//   company { turf, turfs: [{ id, name, rank, price, desks }], employees: [{ id, name, count, income_per_min }],
//             desks_used, desks, income_per_min, accrued }
//   inventory { items: [{ id, name, desc, icon, kind: 'consumable'|'upgrade'|'cosmetic', count, effect, armed, displayed }], slots: 4 }
//             (events 'use' { id } to arm/disarm a consumable, 'display' { id, on } for HQ-card decorations)
//   board   { by: 'rp' | 'cash', top: [{ id, name, rank, rp, cash, p }], me: {...} }   (event 'board' { by } on sort change, 'inspect' { id } on a row click)
// Pass { ui } (render/ui.js) to get 'are you sure?' confirms before big buys, firing, moving HQ and selling.

import { rankInfo, DEFAULT_RANKS, CREST_COLOR, POINTS } from './ranks.js';
import { loadPeople, lookAvatar } from './looks.js';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const money = n => { n = Math.round(n || 0); const a = Math.abs(n), s = n < 0 ? '-' : '';
  return a >= 1e9 ? `${s}$${(a / 1e9).toFixed(1)}B` : a >= 1e6 ? `${s}$${(a / 1e6).toFixed(1)}M` : a >= 1e4 ? `${s}$${(a / 1e3).toFixed(1)}K` : `${s}$${a.toLocaleString('en-US')}`; };
/** The HQ collect line: cash ready, plus the energy that comes with it when the HQ makes energy. */
export const readyText = (cash, energy, perHour) => `ready ${money(cash)}${perHour ? ` + ${energy || 0} energy` : ''}`;

const CSS = base => `
@font-face{font-family:KenneyPixel;src:url(${base}fonts/KenneyPixel.ttf)} @font-face{font-family:KenneyMini;src:url(${base}fonts/KenneyMini.ttf)}
.hc{font:16px KenneyMini,monospace;color:#fff;-webkit-font-smoothing:none;image-rendering:pixelated;user-select:none}
.hc .ico{display:inline-block;width:32px;height:32px;flex:none;background:url(${base}ui/icons.png) no-repeat;background-size:var(--sw) var(--sh);image-rendering:pixelated}
.hc .ico.s{width:16px;height:16px;background-size:calc(var(--sw) / 2) calc(var(--sh) / 2)}
.hc-bar{position:fixed;left:10px;top:10px;display:flex;gap:8px;max-width:calc(100% - 20px);z-index:20}
.hc-me{display:flex;align-items:center;gap:8px;padding:4px 10px 4px 6px;background:rgba(38,43,68,.94);border:2px solid #3f2631;box-shadow:inset 0 0 0 2px #52607c;cursor:pointer}
.hc-me:hover{box-shadow:inset 0 0 0 2px #fdbe53} .hc-me .mid{min-width:150px}
.hc-me .nm{display:flex;align-items:baseline;gap:6px;font:16px KenneyMini;color:#fff} .hc-me .nm .t{font:16px KenneyPixel}
.hc-me .st{display:flex;align-items:center;gap:1px} .hc-me .st .hc-mini{margin-left:6px}
.hc-me .xp{height:6px;margin-top:2px;background:#1d2b3a;border:2px solid #3f2631} .hc-me .xp i{display:block;height:100%}
.hc-me .res{display:flex;flex-direction:column;gap:1px;padding-left:8px;border-left:2px solid #3f2631} .hc-me .res>div{display:flex;align-items:center;gap:4px;font:16px KenneyPixel}
.hc-me .res b{font-weight:normal;color:#fdbe53;font-family:KenneyMini}
.hc-chip{display:flex;align-items:center;gap:4px;height:36px;padding:0 10px 0 4px;background:rgba(38,43,68,.92);border:2px solid #3f2631;box-shadow:inset 0 0 0 2px #52607c;color:#fff}
.hc-chip b{font-weight:normal;color:#fdbe53} .hc-chip i.t{font-style:normal;color:#c0cbdc;font-family:KenneyMini;font-size:16px}
.hc-padbtn{position:fixed;right:14px;bottom:14px;z-index:20;display:flex;align-items:center;gap:6px;height:44px;padding:0 12px 0 6px;cursor:pointer;
  background:#262b44;border:2px solid #3f2631;box-shadow:inset 0 0 0 2px #52607c;color:#fdbe53;font:16px KenneyMini}
.hc-padbtn:hover{box-shadow:inset 0 0 0 2px #fdbe53}
.hc-pad{position:fixed;right:16px;bottom:68px;z-index:21;width:min(760px,calc(100vw - 32px));height:min(560px,calc(100vh - 110px));box-sizing:border-box;
  border-style:solid;border-width:32px;border-image:url(${base}ui/pad_frame.png) 16 fill / 32px stretch;
  transform:translateY(calc(100% + 90px));transition:transform .22s cubic-bezier(.2,.9,.3,1.1);display:flex;flex-direction:column}
.hc-pad.open{transform:none}
.hc-pad .cam{position:absolute;top:-21px;left:50%;width:6px;height:6px;margin-left:-3px;background:#52607c;box-shadow:0 0 0 2px #3f2631}
.hc-status{display:flex;justify-content:space-between;align-items:center;height:18px;margin:-8px -8px 4px;padding:0 4px;color:#8b9bb4;font:16px KenneyPixel}
.hc-status .x{cursor:pointer;color:#c0cbdc} .hc-status .x:hover{color:#fdbe53}
.hc-tabs{display:flex;gap:4px;margin:0 -8px 6px}
.hc-tab{flex:1;display:flex;align-items:center;justify-content:center;gap:4px;height:36px;background:#3d5782;border:2px solid #3f2631;color:#c0cbdc;cursor:pointer;font:16px KenneyMini}
.hc-tab.on{background:#fdbe53;color:#3f2631} .hc-tab:hover:not(.on){background:#4f749c}
.hc-body{flex:1;overflow:auto;margin:0 -8px -8px;padding:4px;background:#1d2b3a;border:2px solid #3f2631;scrollbar-width:thin;scrollbar-color:#52607c #1d2b3a}
.hc-body::-webkit-scrollbar{width:10px;height:10px} .hc-body::-webkit-scrollbar-thumb{background:#52607c;border:2px solid #1d2b3a} .hc-body::-webkit-scrollbar-thumb:hover{background:#8b9bb4} .hc-body::-webkit-scrollbar-track{background:#1d2b3a}
.hc-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(176px,1fr));gap:6px}
.hc-card{display:flex;flex-direction:column;gap:4px;padding:6px;background:#262b44;border:2px solid #3f2631;box-shadow:inset 0 0 0 1px #52607c}
.hc-card .h{display:flex;gap:6px;align-items:center} .hc-card .n{line-height:16px}
.hc-card .d{font:16px KenneyPixel;color:#c0cbdc;line-height:14px;min-height:28px}
.hc-card .f{display:flex;justify-content:space-between;align-items:center;margin-top:auto}
.hc-card.locked{opacity:.55} .hc-price{color:#fdbe53;display:flex;align-items:center;gap:2px}
.hc-btn{height:28px;padding:0 10px;background:#479f4a;border:2px solid #3f2631;box-shadow:inset 0 -3px 0 #3d5782;color:#fff;font:16px KenneyMini;cursor:pointer}
.hc-btn:hover:not(:disabled){background:#84c669;color:#3f2631} .hc-btn:disabled{background:#4a5773;color:#8b9bb4;cursor:default;box-shadow:none}
.hc-btn.red{background:#e84537} .hc-btn.red:hover:not(:disabled){background:#ff706d}
.hc-mkt{display:grid;grid-template-columns:200px 1fr;gap:6px;height:100%}
.hc-tk{display:flex;align-items:center;gap:6px;padding:4px;background:#262b44;border:2px solid #3f2631;cursor:pointer;margin-bottom:4px}
.hc-tk.on{border-color:#fdbe53} .hc-tk .s{flex:1} .hc-tk .p{text-align:right} .up{color:#84c669} .dn{color:#ff706d}
.hc-chart{position:relative;height:190px;background:#262b44;border:2px solid #3f2631}
.hc-chart canvas{width:100%;height:100%;image-rendering:pixelated;display:block}
.hc-trade{display:flex;gap:6px;align-items:center;margin-top:6px;flex-wrap:wrap}
.hc-qty{display:flex;align-items:center;border:2px solid #3f2631;background:#262b44} .hc-qty button{width:26px;height:26px;background:#3d5782;border:0;color:#fff;font:16px KenneyMini;cursor:pointer}
.hc-qty span{min-width:44px;text-align:center}
.hc-mini{font:16px KenneyPixel;color:#8b9bb4}
.hc-en{display:flex;gap:1px;padding:1px;background:#262b44;border:2px solid #3f2631} .hc-en i{width:7px;height:6px;background:#3a4466}
.hc-scam{display:grid;grid-template-columns:1fr 190px;grid-template-rows:auto 1fr auto;gap:6px;height:100%;min-height:320px}
.hc-scam .top{grid-column:1/-1;display:flex;align-items:center;gap:8px} .hc-scam .px{color:#fdbe53} .hc-scam .tfs{margin-left:auto;display:flex;gap:4px}
.hc-scam .tfs .hc-tab{flex:none;height:26px;padding:0 8px} .hc-scam .hc-chart{height:auto;min-height:180px;overflow:hidden}
.hc-tape{overflow-y:auto;padding:2px 6px;background:#262b44;border:2px solid #3f2631;font:16px KenneyPixel} .hc-tape div{display:flex;justify-content:space-between;gap:6px}
.hc-scam .tfw{margin-left:auto;display:flex;flex-direction:column;align-items:flex-end;gap:2px} .hc-scam .tfs .hc-tab.on{background:#fdbe53;color:#3f2631}
.hc-scam .tk{grid-row:2/4;grid-column:2;display:flex;flex-direction:column;gap:5px} .hc-scam .sides{display:flex;gap:4px} .hc-scam .sides .hc-tab{flex:1;height:30px}
.hc-scam .sides [data-mode=buy].on{background:#63c74d;color:#262b44} .hc-scam .sides [data-mode=sell].on{background:#e43b44;color:#fff}
.hc-scam .amtw{display:flex;align-items:center;gap:4px;background:#262b44;border:2px solid #3f2631;padding:0 6px} .hc-scam .amtw .hc-amt{flex:1;min-width:0;border:0;background:none}
.hc-scam .unit{color:#fdbe53;font:16px KenneyMini} .hc-scam .pcts{display:flex;gap:3px} .hc-scam .pcts .hc-btn{flex:1;padding:0 2px}
.hc-scam .pv div{display:flex;justify-content:space-between;line-height:16px} .hc-scam .pv b{color:#fff;font-weight:normal}
.hc-scam .book{grid-column:1;font:16px KenneyPixel;background:#262b44;border:2px solid #3f2631;padding:2px 6px} .hc-scam .book>div:not(.hc-sec){display:grid;grid-template-columns:50px 1fr 1fr;gap:6px;line-height:14px;position:relative}
.hc-scam .book .ask{color:#e43b44;background:linear-gradient(270deg,rgba(228,59,68,.22) var(--w),transparent var(--w))} .hc-scam .book .bid{color:#63c74d;background:linear-gradient(270deg,rgba(99,199,77,.22) var(--w),transparent var(--w))}
.hc-scam .book .mid{color:#fdbe53;border-top:1px solid #3a4466;border-bottom:1px solid #3a4466} .hc-scam .book span:last-child{text-align:right}
.hc-scam .go{height:34px;background:#63c74d;color:#262b44} .hc-scam .go.red{background:#e43b44;color:#fff} .hc-scam .why{color:#ff706d;min-height:14px} .hc-scam .hc-tape{max-height:90px}
.hc-amt{width:110px;height:28px;box-sizing:border-box;padding:0 6px;background:#262b44;border:2px solid #3f2631;color:#fff;font:16px KenneyMini;outline:none} .hc-amt:focus{border-color:#fdbe53}
.hc-about{display:flex;flex-direction:column;gap:6px} .hc-about a{color:#fdbe53} .hc-status .ab{cursor:pointer;color:#c0cbdc;margin-right:8px} .hc-status .ab:hover{color:#fdbe53}
.hc-hq{display:grid;grid-template-columns:260px 1fr;gap:8px}
.hc-turf{width:256px;height:192px;border:2px solid #3f2631;image-rendering:pixelated}
.hc-meter{height:10px;background:#262b44;border:2px solid #3f2631;margin:4px 0} .hc-meter i{display:block;height:100%;background:#84c669}
.hc-chan{display:flex;gap:4px;margin-bottom:4px} .hc-chan .hc-tab{flex:none;padding:0 10px;height:28px}
.hc-chatlog{height:calc(100% - 96px);min-height:120px;overflow-y:auto;padding:4px 6px;display:flex;flex-direction:column;gap:4px;background:#262b44;border:2px solid #3f2631;font:16px KenneyMini}
.hc-chatlog .cc-m{line-height:18px}
.hc-chatrow{display:flex;gap:4px;margin-top:6px} .hc-chatrow .cc-in{height:34px}
.hc-lbs{display:flex;flex-direction:column;gap:4px}
.hc-lb{cursor:pointer;display:flex;align-items:center;gap:8px;padding:4px 8px;background:#262b44;border:2px solid #3f2631} .hc-lb .g{flex:1} .hc-lb .v{text-align:right;color:#fdbe53}
.hc-lb .pos{width:36px;font-family:KenneyMini;color:#8b9bb4} .hc-lb.p1 .pos{color:#fdbe53} .hc-lb.p2 .pos{color:#c0cbdc} .hc-lb.p3 .pos{color:#eaa56c}
.hc-lb.p1{box-shadow:inset 0 0 0 2px #fdbe53} .hc-lb.me{background:#3d5782;box-shadow:inset 0 0 0 2px #84c669}
.hc-sec{margin:8px 0 4px} .hc-eff{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px} .hc-eff span{padding:2px 8px;background:#479f4a;border:2px solid #3f2631;font:16px KenneyPixel}
.hc-card.lit{box-shadow:inset 0 0 0 2px #fdbe53} .hc-btn.on{background:#e38628} .hc-badge{padding:2px 6px;background:#3d5782;border:2px solid #3f2631;font:16px KenneyPixel;color:#84c669}
.hc-empty{display:flex;flex-direction:column;align-items:center;gap:8px;margin-top:40px;color:#8b9bb4}
.hc-row{display:flex;align-items:center;gap:6px;padding:3px 4px;background:#262b44;border:2px solid #3f2631;margin-bottom:4px} .hc-row .g{flex:1}
@media (max-width:400px){.hc-me,.hc-me .mid{min-width:0}.hc-me .nm{overflow:hidden;white-space:nowrap}}
@media (max-width:620px){.hc-mkt,.hc-hq,.hc-scam{grid-template-columns:1fr}.hc-tape{max-height:80px}.hc-chip{height:30px}.hc-chip .ico{width:24px;height:24px}}
`;
const CHART_LICENCE = new URL('../lib/LIGHTWEIGHT-CHARTS-LICENSE.txt', import.meta.url).href;
const RANKS = ['Garage Prompt Bro', 'Seed-Stage Hustler', 'Buzzword Rizzler', 'Unicorn Glazer', 'AGI Overlord'];

export class Hud extends EventTarget {
  constructor({ base = 'assets/', parent = document.body, ui = null } = {}) {
    super(); this.base = base; this.ui = ui;
    fetch(base + 'atlas.json').then(r => r.json()).then(j => { this.frames = j.frames; this.render(); }); loadPeople(base).then(() => this.render()); this.d = { wallet: {}, shop: [], market: { tickers: [], holdings: {} }, company: {}, board: { by: 'rp', top: [] }, inventory: { items: [], slots: 4 } }; this.tab = 'shop'; this.sel = 0; this.qty = 1;
    this.ready = fetch(base + 'ui/icons.json').then(r => r.json()).then(j => { this.icons = j; parent.style.setProperty('--sw', j.size[0] * 2 + 'px'); parent.style.setProperty('--sh', j.size[1] * 2 + 'px'); this.render(); });
    fetch(base + 'ui/turfs.json').then(r => r.json()).then(j => this.turfAnims = j);
    const st = document.createElement('style'); st.textContent = CSS(base); document.head.appendChild(st);
    this.bar = el('div', 'hc hc-bar'); this.btn = el('button', 'hc hc-padbtn'); this.pad = el('div', 'hc hc-pad');
    this.profile = el('div', 'hc-me'); this.profile.dataset.profile = ''; this.profile.title = 'Your profile';
    this.bar.appendChild(this.profile);
    this.btn.innerHTML = '<i class="ico" data-i="desks"></i>HypePad <span class="hc-mini">TAB</span>'; this.btn.onclick = () => this.toggle();
    this.pad.innerHTML = `<i class="cam"></i><div class="hc-status"><span>HypeOS 2.0</span><span class="clk"></span><span><span class="ab" title="Credits">[?]</span><span class="x" title="Close (Esc)">[X]</span></span></div>
      <div class="hc-tabs">${[['shop', 'cash', 'SHOP'], ['market', 'up', 'MARKET'], ['hq', 'desks', 'HQ'], ['inv', 'book', 'ITEMS'], ['board', 'rp', 'TOP']].map(([k, i, t]) => `<button class="hc-tab" data-tab="${k}"><i class="ico s" data-i="${i}"></i>${t}</button>`).join('')}</div>
      <div class="hc-body"></div>`;
    this.pad.querySelector('.x').onclick = () => this.close();
    this.pad.querySelector('.ab').onclick = () => { this.tab = 'about'; this.render(); };
    this.pad.querySelectorAll('.hc-tab').forEach(b => b.onclick = () => { this.tab = b.dataset.tab; this.render(); });
    this.body = this.pad.querySelector('.hc-body');
    this.bar.addEventListener('click', e => { if (e.target.closest('[data-profile]')) this.emit('profile', {}); });   // your own profile, same card as everyone's
    this.body.addEventListener('click', e => this.click(e));
    parent.append(this.bar, this.btn, this.pad);
    this.chartRenderer = null; setInterval(() => { const c = this.pad.querySelector('.clk'); if (c) c.textContent = new Date().toTimeString().slice(0, 5); }, 1000);
    const loop = t => { if (this.isOpen && this.tab === 'hq') this.drawTurf(t / 1000); requestAnimationFrame(loop); }; requestAnimationFrame(loop);
  }
  /** Show a Chat (render/chat.js) in the CHAT tab; the small dock hides while the pad is open (same messages, bigger). */
  attachChat(chat) {
    this.chat = chat;
    chat.addEventListener('message', e => { const log = this.isOpen && this.tab === 'chat' && this.body.querySelector('.hc-chatlog'); if (!log) return;
      const d = document.createElement('div'); d.className = 'cc-m'; d.innerHTML = chat.lineHtml(e.detail); log.appendChild(d); log.scrollTop = log.scrollHeight; });
    const loop = () => { if (this.isOpen && this.tab === 'chat') this.chatRefresh(); requestAnimationFrame(loop); }; requestAnimationFrame(loop);
  }
  get isTyping() { const c = document.activeElement?.classList; return !!(c?.contains('hc-chatin') || c?.contains('hc-amt')); }
  chatHtml() {
    const c = this.chat; if (!c) return '<div class="hc-mini">No chat.</div>';
    return `<div class="hc-chan"><button class="hc-tab on">NEARBY</button><button class="hc-tab" disabled title="Global chat comes later">GLOBAL <span class="hc-mini">soon</span></button></div>
      <div class="hc-chatlog">${c.messages.map(m => `<div class="cc-m">${c.lineHtml(m)}</div>`).join('')}</div>
      <div class="hc-chatrow"><input class="cc-in hc-chatin" maxlength="${c.maxBytes}" placeholder="Say something to people nearby..." autocomplete="off" spellcheck="false"><button class="cc-send hc-chatsend">SEND<i></i></button></div>
      <div class="cc-info" style="display:flex"><span class="why"></span><span class="cnt"></span></div>`;
  }
  wireChat() {
    const inp = this.body.querySelector('.hc-chatin'), log = this.body.querySelector('.hc-chatlog'); if (!inp) return;
    log.scrollTop = log.scrollHeight; inp.focus();
    const go = () => { if (!this.chat.submit(inp.value)) inp.value = ''; this.chatRefresh(); };
    inp.addEventListener('input', () => { const c = clipBytes(inp.value, this.chat.maxBytes); if (c !== inp.value) inp.value = c; this.chatRefresh(); });
    inp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); go(); } if (e.key === 'Escape') { e.preventDefault(); inp.blur(); } });
    inp.addEventListener('keyup', e => e.stopPropagation());
    this.body.querySelector('.hc-chatsend').onclick = go;
  }
  chatRefresh() {
    const inp = this.body.querySelector('.hc-chatin'); if (!inp) return; const c = this.chat, n = new TextEncoder().encode(inp.value).length, why = c.blocked(inp.value);
    const cool = Math.max(0, 1 - (performance.now() - c.last) / c.cooldownMs), btn = this.body.querySelector('.hc-chatsend');
    this.body.querySelector('.cnt').textContent = `${n}/${c.maxBytes}`; this.body.querySelector('.cnt').className = 'cnt' + (n >= c.maxBytes ? ' over' : '');
    this.body.querySelector('.why').textContent = why.trim(); btn.disabled = !!why; btn.querySelector('i').style.width = (cool * 100) + '%';
  }
  get isOpen() { return this.pad.classList.contains('open'); }
  open(tab) { if (tab) this.tab = tab; this.pad.classList.add('open'); this.render(); }
  close() { this.pad.classList.remove('open'); document.activeElement?.blur?.(); this.view(); }
  /** 'view' fires whenever what the pad shows changes: a tab name, or null when it closes. */
  view() { const v = this.isOpen ? this.tab : null; if (v !== this.viewed) { this.viewed = v; this.emit('view', { tab: v }); } }
  toggle(tab) { this.isOpen && (!tab || tab === this.tab) ? this.close() : this.open(tab); }
  set(d) { for (const k in d) this.d[k] = Array.isArray(d[k]) ? d[k] : { ...this.d[k], ...d[k] }; this.render(); }
  setChartRenderer(fn) { this.chartRenderer = fn; this.render(); }
  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  ico(name, small) { const p = this.icons?.icons[name] || [0, 0], k = small ? 1 : 2; return `<i class="ico${small ? ' s' : ''}" style="background-position:-${p[0] * k}px -${p[1] * k}px"></i>`; }

  render() {
    if (!this.icons) return;
    const w = this.d.wallet, c = this.d.company;
    const ri = rankInfo(w.rp || 0, w.ranks || DEFAULT_RANKS), stars = Array.from({ length: ri.stars }, (_, k) => this.ico(k < ri.earned ? 'star' : 'star_off', true)).join('');
    this.profile.innerHTML = `${this.ico('crest' + ri.rank)}
      <div class="mid"><div class="nm">${esc(w.name || 'You')}<span class="t" style="color:${CREST_COLOR[ri.rank]}">${esc(ri.title)}</span></div>
        <div class="st">${stars}<span class="hc-mini">${(w.rp ?? 0).toLocaleString('en-US')} ${POINTS.label}</span></div>
        <div class="xp"><i style="width:${ri.starPct}%;background:${CREST_COLOR[ri.rank]}"></i></div></div>
      <div class="res"><div>${this.ico('cash', true)}<b>${money(w.cash)}</b></div>${this.energyHtml(w)}<div>${this.ico('income', true)}<span class="up">+${money(c.income_per_min)}/m</span></div>
        <div>${this.ico('employees', true)}<span>${c.desks_used ?? 0}/${c.desks ?? 0}</span></div></div>`;
    for (const i of document.querySelectorAll('.hc [data-i]')) i.outerHTML = this.ico(i.dataset.i, i.classList.contains('s'));
    this.pad.querySelectorAll('.hc-tab').forEach(b => b.classList.toggle('on', b.dataset.tab === this.tab));
    this.view();
    if (!this.isOpen) return;
    if (this.tab === 'market' && this.d.market.scam) { this.body.dataset.tab = 'market'; return this.scamRender(); }
    if (this.tabs?.[this.tab]) return this.tabs[this.tab].call(this);   // a tab drawn by an add-on (the RIDE app)
    const html = this.tab === 'about' ? this.aboutHtml() : this.tab === 'shop' ? this.shopHtml() : this.tab === 'market' ? this.marketHtml() : this.tab === 'chat' ? this.chatHtml() : this.tab === 'board' ? this.boardHtml() : this.tab === 'inv' ? this.invHtml() : this.hqHtml();
    // rebuilding the tab under the cursor eats clicks: only when what it shows changed
    if (html === this.lastHtml && this.body.firstChild && this.body.dataset.tab === this.tab) return;
    this.lastHtml = html; this.body.dataset.tab = this.tab;
    this.body.innerHTML = html;
    if (this.tab === 'chat') this.wireChat();
    if (this.tab === 'market') this.drawChart();
    if (this.tab === 'hq') { this.turfImg = null; this.drawTurf(performance.now() / 1000); }
  }
  energyHtml(w) {
    if (!w.energy_max) return '';
    const n = 10, v = Math.max(0, Math.min(w.energy_max, w.energy || 0)), per = w.energy_max / n;
    const seg = k => { const f = Math.max(0, Math.min(1, (v - k * per) / per)) * 100; return `<i style="background:linear-gradient(90deg,#fdbe53 ${f}%,#3a4466 ${f}%)"></i>`; };
    return `<div title="Energy ${v | 0}/${w.energy_max}${w.regen_s ? `, +1 every ${Math.round(w.regen_s)}s` : ''}">${this.ico('energy_pallet', true)}<span class="hc-en">${Array.from({ length: n }, (_, k) => seg(k)).join('')}</span></div>`;
  }
  /** The one-token market: built once and patched in place, so the chart and the amount box survive updates. */
  scamRender() {
    if (!this.scamEl) {
      const e = this.scamEl = el('div', 'hc-scam');
      e.innerHTML = `<div class="top"><div><span class="sym"></span> <b class="px"></b> <span class="ch"></span><div class="hc-mini own"></div></div>
          <div class="tfw"><span class="hc-mini tfl"></span><div class="tfs"></div></div></div>
        <div class="hc-chart" data-chart></div>
        <div class="book"></div>
        <div class="tk"><div class="sides"><button class="hc-tab" data-mode="buy">BUY</button><button class="hc-tab" data-mode="sell">SELL</button></div>
          <div class="hc-mini lbl"></div><div class="amtw"><span class="unit"></span><input class="hc-amt" inputmode="decimal" autocomplete="off" spellcheck="false"></div>
          <div class="pcts">${[25, 50, 75, 100].map(p => `<button class="hc-btn" data-pct="${p}">${p === 100 ? 'MAX' : p + '%'}</button>`).join('')}</div>
          <div class="pv"></div><button class="hc-btn go" data-go></button><div class="hc-mini why"></div>
          <div class="hc-mini hc-sec">RECENT TRADES</div><div class="hc-tape"></div></div>`;
      this.side = 'buy';
      const amt = e.querySelector('.hc-amt');
      amt.addEventListener('input', () => this.scamQuote());
      for (const k of ['keydown', 'keyup']) amt.addEventListener(k, ev => { ev.stopPropagation(); if (ev.key === 'Escape') amt.blur(); if (ev.key === 'Enter' && k === 'keydown') e.querySelector('[data-go]').click(); });
      e.addEventListener('click', ev => {
        const b = ev.target.closest('[data-tf],[data-mode],[data-pct],[data-go]'), s = this.d.market.scam; if (!b || b.disabled || !s) return;
        if (b.dataset.tf) return this.emit('tf', { tf: +b.dataset.tf });
        if (b.dataset.mode) { this.side = b.dataset.mode; amt.value = ''; return this.scamRender(); }
        if (b.dataset.pct) {
          const f = +b.dataset.pct / 100, v = this.side === 'buy' ? Math.floor((s.cash || 0) * f / 1000) * 1000 : (s.mine || 0) * f;
          amt.value = v > 0 ? String(this.side === 'buy' ? v : +v.toFixed(6)) : ''; return this.scamQuote();
        }
        this.emit('trade', { sym: s.sym, side: this.side, qty: +amt.value });
      });
    }
    if (this.body.firstChild !== this.scamEl) this.body.replaceChildren(this.scamEl);
    const s = this.d.market.scam, e = this.scamEl, $ = q => e.querySelector(q), price = p => p >= 100 ? money(p) : '$' + (p || 0).toFixed(p >= 1 ? 2 : 4);
    $('.sym').textContent = s.sym || '$SCAM'; $('.px').textContent = price(s.price);
    $('.ch').className = 'ch ' + ((s.change || 0) >= 0 ? 'up' : 'dn'); $('.ch').textContent = `${(s.change || 0) >= 0 ? '+' : ''}${((s.change || 0) * 100).toFixed(1)}% today`;
    $('.own').textContent = `Cash ${money(s.cash || 0)}  -  You hold ${tokenQty(s.mine)} $SCAM (${money((s.mine || 0) * (s.price || 0))})`;
    const tfs = $('.tfs'), tfKey = (s.tfs || []).join() + ':' + s.tf;
    if (tfs.dataset.k !== tfKey) { tfs.dataset.k = tfKey; tfs.innerHTML = (s.tfs || []).map((t, i) => `<button class="hc-tab${i === s.tf ? ' on' : ''}" data-tf="${i}">${esc(t)}</button>`).join(''); }
    $('.tfl').textContent = `Candles: ${(s.tfs || [])[s.tf] || ''}`;
    const buy = this.side === 'buy';
    e.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === this.side));
    e.classList.toggle('selling', !buy);
    $('.lbl').textContent = buy ? 'SPEND (DOLLARS)' : 'SELL ($SCAM)'; $('.unit').textContent = buy ? '$' : '$SCAM';
    $('.hc-amt').placeholder = buy ? `up to ${money(s.cash || 0)}` : `up to ${tokenQty(s.mine)}`;
    const bk = s.book || [], mx = Math.max(1e-9, ...bk.map(r => r.qty));
    $('.book').innerHTML = `<div class="hc-mini hc-sec">ORDER BOOK (pool depth: $SCAM to move the price there)</div>` + bk.map(r => `<div class="${r.side}" style="--w:${(r.qty / mx * 100).toFixed(1)}%"><span>${r.pct > 0 ? '+' : ''}${r.pct}%</span><span>${price(r.price)}</span><span>${tokenQty(r.qty)}</span></div>`).join('')
      .replace(/<div class="bid"/, m => `<div class="mid"><span>NOW</span><span>${price(s.price)}</span><span></span></div>${m}`);
    $('.hc-tape').innerHTML = (s.tape || []).map(f => `<div><span class="${f.side === 'buy' ? 'up' : 'dn'}">${f.side === 'buy' ? 'BUY' : 'SELL'} ${tokenQty(f.qty)}</span><span>${price(f.price)}</span></div>`).join('') || '<div class="hc-mini">No trades yet.</div>';
    this.scamQuote();
    const host = this.chartHost;
    if (this.chartRenderer) this.chartRenderer(host, s); else if (!host.firstChild) host.textContent = 'Charts loading...';
  }
  scamQuote() {
    const e = this.scamEl, s = this.d.market.scam; if (!e || !s) return;
    const buy = this.side === 'buy', v = s.estimate?.(this.side, +e.querySelector('.hc-amt').value) || { ok: false, reason: '' };
    const row = (k, x) => x ? `<div><span>${k}</span><b>${esc(x)}</b></div>` : '';
    e.querySelector('.pv').innerHTML = row('You pay', v.pay) + row('You get', v.get) + row('Avg price', v.avg) + row('Price impact', v.impact) + row('Fee', v.fee);
    const go = e.querySelector('[data-go]');
    go.textContent = s.busy ? 'SENDING...' : buy ? 'BUY $SCAM' : 'SELL $SCAM'; go.classList.toggle('red', !buy); go.disabled = !!s.busy || !v.ok;
    e.querySelector('.why').textContent = v.ok ? '' : v.reason;
    e.querySelectorAll('[data-pct]').forEach(b => { b.disabled = buy ? !(s.cash >= 1000) : !(s.mine > 0); });
  }
  aboutHtml() {
    return `<div class="hc-about"><div>HOW TO PLAY</div>
      <button class="hc-btn" data-intro style="align-self:flex-start">SHOW THE WELCOME TOUR</button>
      <div>CREDITS</div>
      <div class="hc-row"><div class="g">Charts: TradingView Lightweight Charts&trade; 4.2.3<div class="hc-mini">Copyright (c) 2025 TradingView, Inc. Licensed under the Apache License 2.0.</div></div>
        <a href="${CHART_LICENCE}" target="_blank" rel="noopener">LICENCE</a> <a href="https://www.tradingview.com/" target="_blank" rel="noopener">TRADINGVIEW.COM</a></div>
      <button class="hc-btn" data-goto="market" style="align-self:flex-start">BACK</button></div>`;
  }
  shopHtml() {
    const w = this.d.wallet;
    return `<div class="hc-grid">${this.d.shop.map(it => {
      const locked = (w.rank | 0) < (it.min_rank | 0), maxed = it.max_owned && it.owned >= it.max_owned, poor = (w.cash || 0) < it.price;
      return `<div class="hc-card${locked ? ' locked' : ''}"><div class="h">${it.img ? `<img src="${it.img}" alt="" style="width:32px;height:32px;image-rendering:pixelated;object-fit:contain;flex:none">` : this.ico(it.icon || it.id)}<div class="n">${esc(it.name)}${it.owned ? ` <span class="hc-mini">x${it.owned}</span>` : ''}</div></div>
        <div class="d">${esc(it.desc)}</div>
        <div class="f"><span class="hc-price">${this.ico('coin', true)}${money(it.price)}</span>
        ${locked ? `<span class="hc-mini" title="${esc(RANKS[it.min_rank])}">${this.ico('lock', true)} RANK ${it.min_rank | 0}</span>` : `<button class="hc-btn" data-buy="${esc(it.id)}" ${poor || maxed ? 'disabled' : ''}>${maxed ? 'OWNED' : 'BUY'}</button>`}</div></div>`; }).join('')}</div>`;
  }
  marketHtml() {
    const m = this.d.market, t = m.tickers[this.sel] || m.tickers[0]; if (!t) return '<div class="hc-mini">Market closed.</div>';
    const own = m.holdings?.[t.sym] || 0, cost = t.price * this.qty;
    return `<div class="hc-mkt"><div>${m.tickers.map((k, i) => `<div class="hc-tk${k === t ? ' on' : ''}" data-tk="${i}">${this.ico(k.icon)}<div class="s">${esc(k.sym)}<div class="hc-mini">${esc(k.name)}</div></div>
        <div class="p">${money(k.price)}<div class="${k.change >= 0 ? 'up' : 'dn'}">${k.change >= 0 ? '+' : ''}${(k.change * 100).toFixed(1)}%</div></div></div>`).join('')}</div>
      <div><div class="hc-chart" data-chart></div>
        <div class="hc-trade"><div class="hc-qty"><button data-q="-1">-</button><span>${this.qty}</span><button data-q="1">+</button></div>
          <button class="hc-btn" data-trade="buy" ${(this.d.wallet.cash || 0) < cost ? 'disabled' : ''}>BUY ${money(cost)}</button>
          <button class="hc-btn red" data-trade="sell" ${own < this.qty ? 'disabled' : ''}>SELL</button>
          <span class="hc-mini">you own ${own} ${esc(t.sym)}</span></div></div></div>`;
  }
  hqHtml() {
    const c = this.d.company, turfs = c.turfs || [], cur = turfs.find(t => t.id === c.turf) || turfs[0] || { name: '?' }, w = this.d.wallet;
    const pct = c.desks ? Math.min(100, (c.desks_used || 0) / c.desks * 100) : 0;
    return `<button class="hc-btn" data-hq style="width:100%;margin-bottom:6px">ENTER HQ</button><div class="hc-hq"><div><canvas class="hc-turf" width="128" height="96"></canvas><div>${esc(cur.name)}</div>
        <div class="hc-mini">desks ${c.desks_used || 0}/${c.desks || 0}</div><div class="hc-meter"><i style="width:${pct}%"></i></div>
        <div class="hc-row">${this.ico('income')}<div class="g">+${money(c.income_per_min)}/min${c.energy_per_hour ? `<div class="hc-mini">+${c.energy_per_hour} energy/h</div>` : ''}<div class="hc-mini" data-ready>${readyText(c.accrued, c.energy_ready, c.energy_per_hour)}</div></div><button class="hc-btn" data-collect ${c.accrued > 0 || c.energy_ready > 0 ? '' : 'disabled'}>COLLECT</button></div></div>
      <div><div class="hc-mini">TEAM</div><button class="hc-btn" data-team style="width:100%;margin:2px 0 4px">MANAGE TEAM${(c.waiting || []).some(e => e.count) ? ` - ${(c.waiting || []).reduce((a, e) => a + e.count, 0)} WAITING` : ''}</button>${(c.employees || []).filter(e => e.count).map(e => `<div class="hc-row">${this.ico('employees', true)}<div class="g">${esc(e.name)} x${e.count}<div class="hc-mini">about +${money(e.income_per_min)}/min each</div></div></div>`).join('') || '<div class="hc-mini">Nobody yet: raid a rival office.</div>'}
        ${(c.waiting || []).filter(e => e.count).map(e => `<div class="hc-row">${this.ico('employees', true)}<div class="g">${esc(e.name)} x${e.count}<div class="hc-mini">waiting - hiring from ${money(e.hire_cost || 0)}</div></div></div>`).join('')}
        <div class="hc-mini" style="margin-top:6px">MOVE HQ</div>${turfs.filter(t => t.id !== cur.id && (t.rank | 0) > (cur.rank | 0)).map(t => `<div class="hc-row">${this.ico('rank' + (t.rank | 0), true)}<div class="g">${esc(t.name)}<div class="hc-mini">${t.desks} desks</div></div>
          ${(w.rank | 0) < (t.rank | 0) ? `<span class="hc-mini" title="${esc(RANKS[t.rank])}">${this.ico('lock', true)} RANK ${t.rank | 0}</span>` : `<button class="hc-btn" data-turf="${esc(t.id)}" ${(w.cash || 0) < t.price ? 'disabled' : ''}>${money(t.price)}</button>`}</div>`).join('')}</div></div>`;
  }
  /** A person (look id, looks.js) in their rank outfit + headwear (k = scale). */
  avatar(p, rank, k = 2) { return lookAvatar(p | 0, Math.min(4, rank | 0), k); }
  boardHtml() {
    const b = this.d.board, key = b.by === 'cash' ? 'cash' : 'rp', fmt = v => key === 'cash' ? money(v) : `${(v | 0).toLocaleString('en-US')} ${POINTS.label}`;
    const row = (x, pos, me) => `<div class="hc-lb${me ? ' me' : ''}${pos <= 3 ? ' p' + pos : ''}" data-who="${esc(x.id ?? x.name)}" title="View profile"><span class="pos">${pos <= 3 ? ['', '1ST', '2ND', '3RD'][pos] : '#' + pos}</span>${this.avatar(x.p, x.rank)}
      <div class="g"><div>${esc(x.name)}${me ? ' <span class="hc-mini">(you)</span>' : ''}</div><div class="hc-mini">${this.ico('rank' + Math.min(4, x.rank | 0), true)} ${esc(RANKS[Math.min(4, x.rank | 0)])}</div></div>
      <div class="v">${fmt(x[key])}<div class="hc-mini">${key === 'cash' ? (x.rp | 0) + ' ' + POINTS.label : money(x.cash) + ' earned'}</div></div></div>`;
    const inTop = b.me && b.top.some(x => x.name === b.me.name);
    return `<div class="hc-chan"><button class="hc-tab${key === 'rp' ? ' on' : ''}" data-by="rp">RANK POINTS</button><button class="hc-tab${key === 'cash' ? ' on' : ''}" data-by="cash">CASH EARNED</button><button class="hc-tab" data-by="${key}" style="margin-left:auto" title="Ask for the latest board" ${this.d.board.wait ? 'disabled' : ''}>REFRESH${this.d.board.wait ? ` (${this.d.board.wait}s)` : ''}</button></div>
      <div class="hc-lbs">${b.top.map((x, i) => row(x, i + 1, b.me && x.name === b.me.name)).join('') || '<div class="hc-mini">No one yet.</div>'}
      ${b.me && !inTop ? `<div class="hc-mini" style="text-align:center;margin:4px 0">...</div>${row(b.me, b.me.pos, true)}` : ''}</div>`;
  }
  invHtml() {
    const inv = this.d.inventory, items = (inv.items || []).filter(i => i.count > 0), by = k => items.filter(i => i.kind === k);
    if (!items.length) return `<div class="hc-empty">${this.ico('book')}<div>Nothing here yet.</div><button class="hc-btn" data-goto="shop">VISIT THE SHOP</button></div>`;
    const shown = items.filter(i => i.displayed).length, eff = [...by('upgrade').map(i => i.effect), ...by('consumable').filter(i => i.armed).map(i => i.effect)].filter(Boolean);
    const card = (i, act) => `<div class="hc-card${i.armed || i.displayed ? ' lit' : ''}"><div class="h">${i.img ? `<img src="${i.img}" alt="" style="width:32px;height:32px;image-rendering:pixelated;object-fit:contain;flex:none">` : this.ico(i.icon || i.id)}<div class="n">${esc(i.name)} <span class="hc-mini">x${i.count}</span></div></div>
      <div class="d">${esc(i.effect || i.desc)}</div><div class="f"><span class="hc-mini">${esc(i.kind === 'consumable' ? 'one use' : i.kind === 'furniture' ? (i.placed ? `${i.placed} placed` : 'not placed') : i.kind === 'upgrade' ? 'permanent' : 'decoration')}</span>${act}</div></div>`;
    const sec = (title, list, act) => list.length ? `<div class="hc-mini hc-sec">${title}</div><div class="hc-grid">${list.map(i => card(i, act(i))).join('')}</div>` : '';
    return `${eff.length ? `<div class="hc-eff">${eff.map(e => `<span>${esc(e)}</span>`).join('')}</div>` : ''}
      ${sec('CONSUMABLES - one use each', by('consumable'), i => `<button class="hc-btn" data-use="${esc(i.id)}">USE</button>`)}
      ${sec('FURNITURE - works while placed in your HQ', by('furniture'), () => `<button class="hc-btn" data-hq>PLACE IN HQ</button>`)}
      ${sec('UPGRADES', by('upgrade'), () => `<span class="hc-badge">ACTIVE</span>`)}
      ${sec(`DECORATIONS - ${shown}/${inv.slots || 4} shown on your HQ card`, by('cosmetic'), i => `<button class="hc-btn${i.displayed ? ' on' : ''}" data-show="${esc(i.id)}" ${!i.displayed && shown >= (inv.slots || 4) ? 'disabled' : ''}>${i.displayed ? 'ON HQ' : 'SHOW'}</button>`)}`;
  }
  async ask(opts) { return this.ui ? this.ui.confirm(opts) : true; }
  async click(e) {
    const b = e.target.closest('[data-buy],[data-tk],[data-q],[data-trade],[data-collect],[data-turf],[data-fire],[data-by],[data-use],[data-show],[data-goto],[data-who],[data-hq],[data-hire],[data-ghost],[data-team],[data-intro]'); if (!b || b.disabled) return;
    if (b.dataset.intro !== undefined) return this.emit('intro', {});
    if (b.dataset.team !== undefined) return this.emit('team', {});
    if (b.dataset.hire) return this.emit('hire', { id: b.dataset.hire });
    if (b.dataset.ghost) return this.emit('ghost', { id: b.dataset.ghost });
    if (b.dataset.hq !== undefined) return this.emit('hq', {});
    if (b.dataset.who) return this.emit('inspect', { id: b.dataset.who });
    if (b.dataset.goto) { this.tab = b.dataset.goto; return this.render(); }
    if (b.dataset.use) return this.emit('use', { id: b.dataset.use });
    if (b.dataset.show) { const it = this.d.inventory.items.find(i => i.id === b.dataset.show); return this.emit('display', { id: it.id, on: !it.displayed }); }
    const t = this.d.market.tickers[this.sel];
    if (b.dataset.by) { this.d.board.by = b.dataset.by; this.render(); return this.emit('board', { by: b.dataset.by }); }
    if (b.dataset.buy) { const it = this.d.shop.find(x => x.id === b.dataset.buy);
      if (it.price >= 1000 && !await this.ask({ title: `Buy ${it.name}?`, body: `${esc(it.desc)}<br><br>Costs <b style="color:#fdbe53">${money(it.price)}</b>. You have ${money(this.d.wallet.cash)}.`, ok: 'BUY' })) return;
      this.emit('buy', { id: b.dataset.buy, qty: 1 }); }
    else if (b.dataset.tk) { this.sel = +b.dataset.tk; this.qty = 1; this.render(); }
    else if (b.dataset.q) { this.qty = Math.max(1, Math.min(999, this.qty + +b.dataset.q * (e.shiftKey ? 10 : 1))); this.render(); }
    else if (b.dataset.trade) { const total = t.price * this.qty;
      if (b.dataset.trade === 'sell' && !await this.ask({ title: `Sell ${this.qty} ${t.sym}?`, body: `About <b style="color:#fdbe53">${money(total)}</b> at today's price (it can move a little before it fills).`, ok: 'SELL', danger: true })) return;
      if (b.dataset.trade === 'buy' && total >= 5000 && !await this.ask({ title: `Buy ${this.qty} ${t.sym}?`, body: `About <b style="color:#fdbe53">${money(total)}</b>.`, ok: 'BUY' })) return;
      this.emit('trade', { sym: t.sym, side: b.dataset.trade, qty: this.qty, price: t.price }); }
    else if ('collect' in b.dataset) this.emit('collect', {});
    else if (b.dataset.turf) { const tf = (this.d.company.turfs || []).find(x => x.id === b.dataset.turf);
      if (!await this.ask({ title: `Move HQ to ${tf.name}?`, body: `${tf.desks} desks for <b style="color:#fdbe53">${money(tf.price)}</b>. Your old HQ is left behind.`, ok: 'MOVE' })) return;
      this.emit('turf', { id: b.dataset.turf }); }
    else if (b.dataset.fire) { const em = (this.d.company.employees || []).find(x => x.id === b.dataset.fire);
      if (!await this.ask({ title: `Fire a ${em.name}?`, body: `You lose <b style="color:#ff706d">${money(em.income_per_min)}/min</b> of income. Frees one desk.`, ok: 'FIRE', danger: true })) return;
      this.emit('fire', { id: b.dataset.fire, qty: 1 }); }
  }
  get chartHost() { return this.pad.querySelector('[data-chart]'); }
  /** Built-in pixel chart (when no chart renderer is set): a stepped price line with an area fill. */
  drawChart() {
    const host = this.chartHost, t = this.d.market.tickers[this.sel]; if (!host || !t) return;
    if (this.chartRenderer) return this.chartRenderer(host, t);
    const W = Math.max(64, Math.floor(host.clientWidth / 2)), H = Math.max(48, Math.floor(host.clientHeight / 2)), cv = document.createElement('canvas'); cv.width = W; cv.height = H; host.replaceChildren(cv);
    const g = cv.getContext('2d'), h = t.history?.length ? t.history : [t.price], lo = Math.min(...h), hi = Math.max(...h), span = hi - lo || 1;
    g.fillStyle = '#3d5782'; for (let y = 8; y < H; y += 12) g.fillRect(0, y, W, 1);
    const up = h[h.length - 1] >= h[0], line = up ? '#84c669' : '#ff706d', fill = up ? '#479f4a' : '#c34b35';
    let py = null;
    for (let x = 0; x < W; x++) {
      const v = h[Math.min(h.length - 1, Math.floor(x / W * h.length))], y = Math.round(H - 6 - (v - lo) / span * (H - 14));
      g.fillStyle = fill; g.globalAlpha = 0.35; g.fillRect(x, y, 1, H - y); g.globalAlpha = 1;
      g.fillStyle = line; if (py !== null && py !== y) g.fillRect(x, Math.min(py, y), 1, Math.abs(py - y)); g.fillRect(x, y, 1, 1); py = y;
    }
  }
  drawTurf(t) {
    const cv = this.pad.querySelector('.hc-turf'); if (!cv) return; const c = this.d.company, id = c.turf || 'basement', g = cv.getContext('2d');
    if (!this.turfImg || this.turfImg.dataset.id !== id) { this.turfImg = new Image(); this.turfImg.dataset.id = id; this.turfImg.src = `${this.base}ui/turf_${id}.png`; }
    if (!this.turfImg.complete) return; g.imageSmoothingEnabled = false; g.drawImage(this.turfImg, 0, 0);
    for (const a of this.turfAnims?.[id] || []) TURF_FX[a.type]?.(g, a, t);
    if (!this.iconImg) { this.iconImg = new Image(); this.iconImg.src = `${this.base}ui/icons.png`; }
    const deco = (this.d.inventory.items || []).filter(i => i.displayed && i.count > 0).slice(0, this.d.inventory.slots || 4);
    deco.forEach((it, k) => { const p = this.icons?.icons[it.icon || it.id]; if (!p || !this.iconImg.complete) return;     // decorations on the HQ card
      const [x, y] = [[4, 76], [24, 76], [88, 76], [108, 76]][k]; g.fillStyle = 'rgba(63,38,49,.35)'; g.fillRect(x + 2, y + 15, 12, 2);
      g.drawImage(this.iconImg, p[0], p[1], 16, 16, x, y + Math.round(Math.sin(t * 2 + k) * 0.6), 16, 16); });
  }
}
/** Idle loops on the HQ cards (ART_GUIDE.md section 3: lava-lamp bubble, coffee steam, neon, bounce, lava glow...). */
const TURF_FX = {
  lava(g, a, t) { if (a.w > 20) { g.fillStyle = `rgba(253,190,83,${0.25 + 0.2 * Math.sin(t * 2)})`; g.fillRect(a.x, a.y, a.w, a.h); for (let i = 0; i < 6; i++) { const x = a.x + ((i * 37 + t * 9) % a.w); g.fillStyle = '#fdbe53'; g.fillRect(Math.floor(x), a.y + 3 + (i % 3) * 3, 2, 1); } return; }
    for (let i = 0; i < 2; i++) { const k = (t * 0.3 + i * 0.5) % 1; g.fillStyle = '#fdbe53'; g.fillRect(a.x + 1, Math.floor(a.y + a.h - 3 - k * (a.h - 4)), 2, 2); } },
  glow(g, a, t) { g.fillStyle = `rgba(118,228,255,${0.15 + 0.15 * Math.sin(t * 3)})`; g.fillRect(a.x, a.y, a.w, a.h); },
  steam(g, a, t) { for (let i = 0; i < 3; i++) { const k = (t * 0.6 + i / 3) % 1; g.globalAlpha = 1 - k; g.fillStyle = '#ffffff'; g.fillRect(Math.floor(a.x + Math.sin(k * 6 + i) * 2), Math.floor(a.y - k * 10), 2, 2); } g.globalAlpha = 1; },
  neon(g, a, t) { const on = Math.sin(t * 13) * Math.sin(t * 4.1) < 0.8; if (!on) { g.fillStyle = 'rgba(38,43,68,.7)'; g.fillRect(a.x, a.y, a.w, a.h); } else { g.fillStyle = 'rgba(255,112,109,.15)'; g.fillRect(a.x - 2, a.y - 2, a.w + 4, a.h + 4); } },
  bounce(g, a, t) { const y = Math.round(Math.abs(Math.sin(t * 3)) * -6); g.fillStyle = '#3f2631'; g.fillRect(a.x + 4, a.y + 12 + y, 6, 6); g.fillStyle = '#ff706d'; g.fillRect(a.x + 5, a.y + 13 + y, 4, 4); },
  twinkle(g, a, t) { for (let i = 0; i < 14; i++) { if ((Math.floor(t * 1.5) + i * 7) % 5) continue; g.fillStyle = '#fdbe53'; g.fillRect(a.x + (i * 53) % a.w, a.y + 6 + (i * 29) % (a.h - 10), 1, 1); } },
  leds(g, a, t) { for (let i = 0; i < 8; i++) { if ((Math.floor(t * 4) + i * 3) % 4 === 0) continue; g.fillStyle = i % 3 ? '#84c669' : '#00c6f4'; g.fillRect(a.x + (i % 2) * 6, a.y + Math.floor(i / 2) * 8, 2, 1); } },
  alarm(g, a, t) { g.fillStyle = Math.floor(t * 2) % 2 ? '#e84537' : '#7a3123'; g.fillRect(a.x, a.y, 4, 3); },
};
function clipBytes(s, max) { const enc = new TextEncoder(); if (enc.encode(s).length <= max) return s; let out = ''; for (const ch of s) { if (enc.encode(out + ch).length > max) break; out += ch; } return out; }
function tokenQty(n) { n = +n || 0; return n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e4 ? (n / 1e3).toFixed(1) + 'K' : String(+n.toFixed(n >= 100 ? 0 : 3)); }
function el(tag, cls) { const e = document.createElement(tag); e.className = cls; return e; }
