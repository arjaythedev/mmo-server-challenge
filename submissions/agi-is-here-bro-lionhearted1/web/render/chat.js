// Chat: a message log + textbox (DOM, same pixel style as the HUD). Limits follow GAME_SPEC (chat section): one message
// per 2 s per player and 120 bytes per message (UTF-8 bytes, so emoji count properly). The server enforces both; the
// UI enforces them too and shows them (byte counter, cooldown bar, no identical repeats within 10 s).
// The chat only draws; the game client sends and receives:
//   const chat = new Chat({ base: 'assets/' }); chat.addEventListener('send', e => sendChat(e.detail.text));
//   chat.push({ id, from: 'Chad', text: 'hi', rank: 2 })   ('inspect' { id } when a name is clicked)      chat.push({ text: 'Demo Day moved!', kind: 'system' })
//   chat.open() / chat.close() / chat.isTyping  (ignore game keys while typing)
// Chat reaches players within 150 units (the server's view radius), so the idle hint says "nearby players".
// Enter sends and closes, Esc or an empty Enter closes, and clicking anywhere outside the box closes it.
const enc = new TextEncoder();
export const bytes = s => enc.encode(s).length;
/** Cut a string to at most max UTF-8 bytes without splitting a character. */
export function clip(s, max) { if (bytes(s) <= max) return s; let out = ''; for (const ch of s) { if (bytes(out + ch) > max) break; out += ch; } return out; }
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const RANK_COL = ['#ffffff', '#eaa56c', '#c0cbdc', '#fdbe53', '#ff706d'];

const CSS = base => `
@font-face{font-family:KenneyPixel;src:url(${base}fonts/KenneyPixel.ttf)} @font-face{font-family:KenneyMini;src:url(${base}fonts/KenneyMini.ttf)}
.cc{position:fixed;right:10px;top:var(--cc-top,262px);z-index:19;width:var(--cc-w,240px);font:16px KenneyPixel,monospace;color:#fff;-webkit-font-smoothing:none}
.cc-log{max-height:150px;overflow-y:auto;padding:4px 6px;display:flex;flex-direction:column;gap:2px;scrollbar-width:thin;scrollbar-color:#52607c transparent;
  background:rgba(38,43,68,.55);border:2px solid transparent;transition:background .2s}
.cc.on .cc-log,.cc:hover .cc-log{background:rgba(38,43,68,.92);border-color:#3f2631} .cc.on .cc-log{border-color:#fdbe53}
.cc-m{line-height:14px;word-wrap:break-word;text-shadow:1px 1px 0 #3f2631;transition:opacity .6s}
.cc-m .n{font-family:KenneyMini} .cc-m.sys{color:#fdbe53} .cc-m.old{opacity:.0} .cc.on .cc-m.old,.cc:hover .cc-m.old{opacity:1}
.cc-row{display:none;gap:4px;margin-top:4px} .cc.on .cc-row{display:flex}
.cc-in{flex:1;height:30px;padding:0 6px;background:#1d2b3a;border:2px solid #3f2631;box-shadow:inset 0 0 0 2px #52607c;color:#fff;font:16px KenneyPixel,monospace;outline:none}
.cc-in:focus{border-color:#fdbe53;box-shadow:inset 0 0 0 2px #e38628,0 0 0 2px #3f2631}
.cc-send{position:relative;overflow:hidden;width:56px;height:34px;background:#479f4a;border:2px solid #3f2631;color:#fff;font:16px KenneyMini;cursor:pointer}
.cc-send:disabled{background:#4a5773;color:#8b9bb4;cursor:default} .cc-send i{position:absolute;left:0;bottom:0;height:3px;background:#fdbe53}
.cc-info{display:none;justify-content:space-between;margin-top:2px;color:#8b9bb4;font:16px KenneyPixel} .cc.on .cc-info{display:flex}
.cc-info .over{color:#ff706d} .cc-hint{color:#8b9bb4;font:16px KenneyPixel;margin-top:2px;text-shadow:1px 1px 0 #3f2631} .cc.on .cc-hint{display:none}
.cc-typing{display:none;margin-top:4px;padding:2px 6px;background:#fdbe53;border:2px solid #3f2631;color:#3f2631;font:16px KenneyPixel;animation:cc-pulse 1.2s steps(2) infinite}
.cc.on .cc-typing{display:block} @keyframes cc-pulse{50%{background:#e38628}}
@media (prefers-reduced-motion:reduce){.cc-typing{animation:none}}
`;

export class Chat extends EventTarget {
  constructor({ base = 'assets/', parent = document.body, maxBytes = 120, cooldownMs = 2000, repeatMs = 10000, keep = 60 } = {}) {
    super(); Object.assign(this, { maxBytes, cooldownMs, repeatMs, keep }); this.last = 0; this.lastText = ''; this.lastTextAt = 0; this.messages = [];
    const st = document.createElement('style'); st.textContent = CSS(base); document.head.appendChild(st);
    this.el = document.createElement('div'); this.el.className = 'cc';
    this.el.innerHTML = `<div class="cc-log"></div><div class="cc-typing">Typing… Enter to send · Esc to close</div><div class="cc-row"><input class="cc-in" maxlength="${maxBytes}" placeholder="Say something..." autocomplete="off" spellcheck="false">
      <button class="cc-send">SEND<i></i></button></div><div class="cc-info"><span class="why"></span><span class="cnt"></span></div><div class="cc-hint">Press Enter to chat with nearby players</div>`;
    parent.appendChild(this.el);
    this.log = this.el.querySelector('.cc-log'); this.input = this.el.querySelector('.cc-in'); this.btn = this.el.querySelector('.cc-send');
    this.cnt = this.el.querySelector('.cnt'); this.why = this.el.querySelector('.why'); this.bar = this.btn.querySelector('i');
    this.input.addEventListener('input', () => { const c = clip(this.input.value, this.maxBytes); if (c !== this.input.value) this.input.value = c; this.refresh(); });
    this.input.addEventListener('keydown', e => {
      e.stopPropagation();                                            // typing never moves the player
      if (e.key === 'Enter') { e.preventDefault(); this.send(); }
      if (e.key === 'Escape') { e.preventDefault(); this.close(); }
    });
    this.input.addEventListener('keyup', e => e.stopPropagation());
    this.btn.addEventListener('mousedown', e => e.preventDefault());   // keep the focus, so the blur below doesn't close the box first
    this.btn.addEventListener('click', () => this.send());
    this.input.addEventListener('blur', () => this.el.classList.remove('on'));   // focus gone (tab, click elsewhere): look closed too
    // the game canvas keeps focus on clicks, so a click anywhere outside the box closes it
    document.addEventListener('pointerdown', e => { if (this.el.classList.contains('on') && !this.el.contains(e.target)) this.close(); }, true);
    this.log.addEventListener('click', e => { const w = e.target.closest('[data-who]'); if (w) return this.dispatchEvent(new CustomEvent('inspect', { detail: { id: w.dataset.who } })); this.open(); });
    const tick = () => { this.refresh(); requestAnimationFrame(tick); }; requestAnimationFrame(tick);
  }
  get isTyping() { return document.activeElement === this.input; }
  open() { this.el.classList.add('on'); this.input.focus(); this.refresh(); this.log.scrollTop = this.log.scrollHeight; }
  close() { this.input.blur(); this.el.classList.remove('on'); }
  /** Why a message can't be sent right now (or '' if it can). */
  blocked(text) {
    const now = performance.now();
    if (!text.trim()) return ' ';
    if (now - this.last < this.cooldownMs) return 'slow down';
    if (text.trim() === this.lastText && now - this.lastTextAt < this.repeatMs) return 'no repeats';
    return '';
  }
  refresh() {
    if (!this.el.classList.contains('on')) return;
    const text = this.input.value, n = bytes(text), why = this.blocked(text), cool = Math.max(0, 1 - (performance.now() - this.last) / this.cooldownMs);
    this.cnt.textContent = `${n}/${this.maxBytes}`; this.cnt.className = 'cnt' + (n >= this.maxBytes ? ' over' : '');
    this.why.textContent = why.trim(); this.btn.disabled = !!why; this.bar.style.width = (cool * 100) + '%';
  }
  /** Send through the limits (used by the dock and by the HypePad's CHAT tab). Returns '' if sent, else the reason. */
  submit(raw) {
    const text = clip(String(raw).replace(/\s+/g, ' ').trim(), this.maxBytes), why = this.blocked(text);
    if (why) return why;
    this.last = performance.now(); this.lastText = text; this.lastTextAt = this.last;
    this.dispatchEvent(new CustomEvent('send', { detail: { text } })); return '';
  }
  send() {
    if (!this.input.value.trim()) return this.close();
    if (this.submit(this.input.value)) return;
    this.input.value = ''; this.close();                              // Enter sends and closes; Enter again to type
  }
  lineHtml(m) {
    return m.kind === 'system' ? `* ${esc(m.text)}` : `<span class="n ui-who" data-who="${esc(m.id ?? m.from)}" title="View profile" style="color:${RANK_COL[Math.min(4, m.rank | 0)]}">${esc(m.from)}:</span> ${esc(clip(m.text, this.maxBytes))}`;
  }
  /** Add a line: { from, text, rank, self } for players, { text, kind: 'system' } for announcements. */
  push(m) {
    const div = document.createElement('div'); div.className = 'cc-m' + (m.kind === 'system' ? ' sys' : '');
    div.innerHTML = this.lineHtml(m);
    this.messages.push(m); if (this.messages.length > this.keep) this.messages.shift();
    this.dispatchEvent(new CustomEvent('message', { detail: m }));
    const atBottom = this.log.scrollTop + this.log.clientHeight >= this.log.scrollHeight - 4;
    this.log.appendChild(div); while (this.log.children.length > this.keep) this.log.firstChild.remove();
    if (atBottom) this.log.scrollTop = this.log.scrollHeight;
    setTimeout(() => div.classList.add('old'), 12000);               // lines fade out of the idle view; open/hover shows them all
  }
}
