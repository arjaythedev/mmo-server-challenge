// The city's emote bar: up to 10 memes, keys 1-9, 0 or a tap. Display only: it emits 'emote' and the game sends it;
// every client then calls cityScene.emote(playerId, meme).
//   const bar = new EmoteBar({ base: 'assets/', blocked: () => chat.isTyping });
//   bar.addEventListener('emote', e => e.detail)        // { meme: 'rocket', index: 0 }
//   bar.show(bool)   bar.cooldown(ms)   bar.el (position it with CSS if the default bottom-centre spot is taken)
// Emote picker: the pencil button at the end of the bar opens a panel with every meme (built-in and your own). Players
// fill up to 10 slots in their own order: tap a slot, then a meme (or tap a meme to fill the next free slot); drag and
// drop works with a mouse. Their bar is saved on their device (localStorage), so it is per player and per device.
//   bar.openPicker()   bar.closePicker()   bar.setMemes(ids)   bar.addEventListener('change', e => e.detail.memes)
//   options: storageKey ('sagi.emotes'; null to not save), max (10), defaults (EMOTE_MEMES), picker (true)
import { EMOTE_MEMES, MEMES, MEME_SIZE } from './memes.js';

const CSS = `
.emb{position:fixed;left:50%;bottom:44px;transform:translateX(-50%);z-index:24;display:flex;gap:3px;padding:4px;background:#262b44;border:3px solid #3f2631;box-shadow:0 4px 0 rgba(0,0,0,.3)}
.emb button{position:relative;width:38px;height:38px;padding:0;background:#4a5773;border:2px solid #3f2631;box-shadow:inset 0 -3px 0 #3d5782;cursor:pointer;touch-action:manipulation}
.emb button:hover{background:#52607c} .emb button:active,.emb button.hit{transform:translateY(2px);box-shadow:none;background:#fdbe53}
.emb button i{position:absolute;left:3px;top:2px;width:28px;height:28px;image-rendering:pixelated}
.emb button b{position:absolute;right:1px;bottom:0;font:16px/12px KenneyMini,monospace;color:#fdbe53;font-weight:normal;text-shadow:1px 1px 0 #3f2631}
.emb.cool button{filter:saturate(.3) brightness(.8);cursor:default}
@media (max-width:520px){.emb button{width:34px;height:34px}.emb button i{left:1px;top:1px}.emb button b{display:none}}
.emb .emb-edit{background:#3d5782} .emb .emb-edit i{left:7px;top:7px;width:20px;height:20px;background:none}
.emb .emb-edit i:before{content:'';position:absolute;left:8px;top:1px;width:4px;height:14px;background:#fdbe53;border:1px solid #3f2631;transform:rotate(45deg)}
.emb .emb-edit i:after{content:'';position:absolute;left:3px;top:14px;width:4px;height:4px;background:#e9d4d0;border:1px solid #3f2631}
.emp-back{position:fixed;inset:0;z-index:60;background:rgba(38,43,68,.72);display:flex;align-items:center;justify-content:center}
.emp{width:min(520px,calc(100vw - 16px));max-height:calc(100vh - 16px);overflow:auto;background:#262b44;border:3px solid #3f2631;box-shadow:0 0 0 3px #4a5773,0 6px 0 rgba(0,0,0,.35);padding:10px 12px 12px;color:#e9d4d0;font:16px/1.2 KenneyMini,monospace}
.emp h3{margin:2px 0 6px;font:20px/1 KenneyPixel,KenneyMini,monospace;color:#fdbe53;font-weight:normal}
.emp p{margin:0 0 8px;color:#9daec7;font-size:14px}
.emp .row{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:10px}
.emp .slot,.emp .pick{position:relative;width:42px;height:42px;padding:0;background:#4a5773;border:2px solid #3f2631;box-shadow:inset 0 -3px 0 #3d5782;cursor:pointer;touch-action:manipulation}
.emp .slot{background:#3d5782} .emp .slot.empty{background:#2f3a5a;box-shadow:none;border-style:dashed}
.emp .slot.sel{background:#fdbe53;box-shadow:inset 0 -3px 0 #e38628} .emp .slot.over,.emp .pick:hover{background:#52607c}
.emp .pick.on{background:#479f4a;box-shadow:inset 0 -3px 0 #3d5782}
.emp i{position:absolute;left:5px;top:4px;width:28px;height:28px;image-rendering:pixelated;pointer-events:none}
.emp b{position:absolute;right:1px;bottom:0;font:14px/12px KenneyMini,monospace;color:#fdbe53;font-weight:normal;text-shadow:1px 1px 0 #3f2631;pointer-events:none}
.emp .x{position:absolute;right:-5px;top:-5px;width:13px;height:13px;background:#e84537;border:1px solid #3f2631;color:#fff;font:11px/10px KenneyMini,monospace;text-align:center;pointer-events:none}
.emp .x{display:none} .emp .slot.sel .x{display:block} .emp .slot.empty .x{display:none} .emp .slot.sel b{color:#3f2631;text-shadow:none}
.emp .btns{display:flex;justify-content:flex-end;align-items:center;gap:6px} .emp .nm{flex:1;color:#fdbe53;font-size:15px}
.emp .btns button{font:16px/1 KenneyMini,monospace;padding:7px 12px;border:2px solid #3f2631;background:#4a5773;color:#e9d4d0;box-shadow:inset 0 -3px 0 #3d5782;cursor:pointer}
.emp .btns .ok{background:#fdbe53;color:#3f2631;box-shadow:inset 0 -3px 0 #e38628}
@media (max-width:520px){.emp .slot,.emp .pick{width:38px;height:38px}.emp i{left:3px;top:2px}}
`;

export class EmoteBar extends EventTarget {
  constructor({ base = 'assets/', parent = document.body, memes = null, blocked = () => false, cooldown = 1500, storageKey = 'sagi.emotes', max = 10,
                defaults = EMOTE_MEMES, picker = true } = {}) {
    super(); this.base = base; this.blocked = blocked; this.cool = cooldown; this.until = 0; this.key = storageKey; this.max = max;
    this.defaults = [...defaults]; this.picker = picker;
    if (!document.getElementById('emb-css')) { const st = document.createElement('style'); st.id = 'emb-css'; st.textContent = CSS; document.head.appendChild(st); }
    this.el = document.createElement('div'); this.el.className = 'emb';
    this.memes = this.clean(memes || this.load() || this.defaults); this.render();
    this.el.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return; b.blur();
      if (b.classList.contains('emb-edit')) this.openPicker(); else this.fire(+b.dataset.i);
    });
    this.onKey = e => {
      if (this.pk) { if (e.key === 'Escape') { e.preventDefault(); this.closePicker(); } return; }
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || this.el.style.display === 'none' || this.blocked()) return;
      if (e.target.closest?.('input,textarea,[contenteditable]') || document.querySelector('.ui-back')) return;
      const i = '1234567890'.indexOf(e.key); if (i >= 0 && i < this.memes.length) { e.preventDefault(); this.fire(i); }
    };
    addEventListener('keydown', this.onKey); parent.appendChild(this.el);
  }
  icon(id) {
    const m = MEMES.find(m => m.id === id);
    if (m?.hd != null) return `<i style="background:url(${this.base}memes_hd.png) 0 -${m.hd * MEME_SIZE}px/${MEME_SIZE}px auto;image-rendering:auto"></i>`;
    return `<i style="background:url(${this.base}memes.png) 0 -${(m?.row ?? 0) * MEME_SIZE}px"></i>`;
  }
  label(id) { return id.replace(/_/g, ' '); }
  /** Known meme ids only, no repeats, at most max. */
  clean(ids) { const ok = new Set(MEMES.map(m => m.id)), out = []; for (const id of ids || []) if (ok.has(id) && !out.includes(id) && out.length < this.max) out.push(id); return out.length ? out : this.defaults.slice(0, this.max); }
  load() { try { const v = this.key && JSON.parse(localStorage.getItem(this.key)); return Array.isArray(v) ? v : null; } catch { return null; } }
  save() { try { if (this.key) localStorage.setItem(this.key, JSON.stringify(this.memes)); } catch { /* private mode: keep it for this visit */ } }
  render() {
    this.el.innerHTML = this.memes.map((id, i) => `<button data-i="${i}" title="${this.label(id)} (${(i + 1) % 10})" aria-label="Emote ${this.label(id)}">${this.icon(id)}<b>${(i + 1) % 10}</b></button>`).join('')
      + (this.picker ? `<button class="emb-edit" title="Choose your emotes" aria-label="Choose your emotes"><i></i></button>` : '');
  }
  /** Replace the bar's memes (ids); saved for this player on this device. */
  setMemes(ids) { this.memes = this.clean(ids); this.render(); this.save(); this.dispatchEvent(new CustomEvent('change', { detail: { memes: [...this.memes] } })); }
  show(on = true) { this.el.style.display = on ? '' : 'none'; if (!on) this.closePicker(); }
  cooldown(ms) { this.cool = ms; }
  fire(i) {
    const now = performance.now(); if (now < this.until || i >= this.memes.length) return;
    this.until = now + this.cool; this.el.classList.add('cool'); setTimeout(() => this.el.classList.remove('cool'), this.cool);
    const b = this.el.children[i]; b?.classList.add('hit'); setTimeout(() => b?.classList.remove('hit'), 140);
    this.dispatchEvent(new CustomEvent('emote', { detail: { meme: this.memes[i], index: i } }));
  }

  // ---------------- picker ----------------
  openPicker() {
    if (this.pk) return;
    const slots = [...this.memes, ...Array(this.max - this.memes.length).fill(null)];
    let sel = slots.indexOf(null);
    const back = this.pk = document.createElement('div'); back.className = 'ui-back on emp-back';                     // ui-back: the game already pauses its keys for this
    back.innerHTML = `<div class="emp" role="dialog" aria-label="Choose your emotes"><h3>YOUR EMOTES</h3>
      <p>Tap a slot, then an emote to put it there, or tap an emote to fill the next free slot. A picked slot shows an x to clear it.</p>
      <div class="row slots"></div><h3>ALL EMOTES</h3><div class="row all"></div>
      <div class="btns"><span class="nm"></span><button class="reset">RESET</button><button class="ok">DONE</button></div></div>`;
    const S = back.querySelector('.slots'), A = back.querySelector('.all'), N = back.querySelector('.nm');
    let last = '';
    const draw = () => {
      S.innerHTML = slots.map((id, i) => `<button class="slot${id ? '' : ' empty'}${i === sel ? ' sel' : ''}" data-s="${i}" draggable="${!!id}" title="${id ? this.label(id) : 'empty'}">${id ? this.icon(id) : ''}<b>${(i + 1) % 10}</b><span class="x">x</span></button>`).join('');
      N.textContent = last;
      A.innerHTML = MEMES.map(m => `<button class="pick${slots.includes(m.id) ? ' on' : ''}" data-m="${m.id}" draggable="true" title="${this.label(m.id)}">${this.icon(m.id)}</button>`).join('');
    };
    const put = (i, id) => {                                   // an emote already on the bar moves to the slot instead of showing twice
      const j = slots.indexOf(id); if (j >= 0 && j !== i) slots[j] = slots[i]; slots[i] = id;
    };
    const nextSel = () => { const k = slots.indexOf(null); sel = k; };
    back.addEventListener('click', e => {
      if (e.target === back) return this.closePicker(slots);
      const b = e.target.closest('button'); if (!b) return;
      if (b.classList.contains('ok')) return this.closePicker(slots);
      if (b.classList.contains('reset')) { slots.fill(null); this.defaults.slice(0, this.max).forEach((id, i) => (slots[i] = id)); nextSel(); return draw(); }
      if (b.dataset.s != null) {
        const i = +b.dataset.s, r = b.getBoundingClientRect();
        if (slots[i] && sel === i && e.clientX > r.right - 16 && e.clientY < r.top + 16) { slots[i] = null; sel = i; }   // the x
        else sel = sel === i ? -1 : i;
        last = slots[i] ? this.label(slots[i]) : '';
        return draw();
      }
      if (b.dataset.m) {
        const id = b.dataset.m; last = this.label(id);
        if (sel >= 0) { put(sel, id); nextSel(); }
        else if (slots.includes(id)) slots[slots.indexOf(id)] = null;           // tapping a chosen emote with no slot picked takes it off
        else { const k = slots.indexOf(null); if (k >= 0) slots[k] = id; }
        if (sel < 0 && !slots.includes(null)) sel = -1;
        draw();
      }
    });
    back.addEventListener('dragstart', e => { const b = e.target.closest('button'); e.dataTransfer.setData('text/plain', b.dataset.m ? 'm:' + b.dataset.m : 's:' + b.dataset.s); });
    back.addEventListener('dragover', e => { const b = e.target.closest('.slot'); if (b) { e.preventDefault(); b.classList.add('over'); } });
    back.addEventListener('dragleave', e => e.target.closest?.('.slot')?.classList.remove('over'));
    back.addEventListener('drop', e => {
      const b = e.target.closest('.slot'); if (!b) return; e.preventDefault();
      const i = +b.dataset.s, [k, v] = e.dataTransfer.getData('text/plain').split(':');
      if (k === 'm') put(i, v); else { const j = +v; [slots[i], slots[j]] = [slots[j], slots[i]]; }
      nextSel(); draw();
    });
    draw(); document.body.appendChild(back);
  }
  /** Close the picker; with slots, keep the player's choice (empty slots close up). */
  closePicker(slots) {
    if (!this.pk) return; this.pk.remove(); this.pk = null;
    if (slots) { const ids = slots.filter(Boolean); if (ids.length && ids.join() !== this.memes.join()) this.setMemes(ids); }
  }
  destroy() { this.closePicker(); removeEventListener('keydown', this.onKey); this.el.remove(); }
}
