// Nearby chat, no DOM (DESIGN.md, "Extension messages": CHAT 0xA8 out, 0xA7 in). What was said and by whom, which slips are on show,
// who is muted, and the rules of what may be sent. The drawing is ui/says.js, the box ui/speak.js.
import { CHAT_TEXT } from './texts.js';

export const MAX_BYTES = 120;        // the server's limit on one line
export const GAP_MS = 2100;          // the server allows one line in 2 s (40 ticks); a little more here so that none is refused
export const MAX_SLIPS = 5;          // slips drawn at once, in a crowd
export const LOG_MAX = 5, LOG_MS = 40000;   // the margin's "Overheard": the last 5 lines, each kept 40 s
export const HIDE_KEY = 'nf-chat-hide';

// How long a slip stays: 4 s and 60 ms a character, 8 s at most. It goes without fading.
export const slipMs = (text) => Math.min(8000, 4000 + 60 * [...text].length);

// What the player typed, made fit to send: control and invisible characters out, spaces collapsed, cut to 120 bytes at a character.
export function tidy(text) {
  let t = String(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/gu, ' ').trim();
  const enc = new TextEncoder();
  while (enc.encode(t).length > MAX_BYTES) t = [...t].slice(0, -1).join('');
  return t.trim();
}

export class Chat {
  // `store`: where the "hide others" switch is kept (localStorage, or anything with getItem and setItem)
  constructor(game, store = null) {
    this.game = game;
    this.store = store;
    this.slips = new Map();        // speaker id -> { id, name, text, at, until, mine }: one slip each, the newest
    this.log = [];                 // { id, name, text, at, mine }, oldest first
    this.muted = new Set();        // speaker ids, until the player leaves
    this.boxes = [];               // where the slips were drawn last frame: { id, x0, y0, x1, y1 }
    this.lastSent = { at: -1e9, text: '' };
    this.hide = false;
    try { this.hide = !!store && store.getItem(HIDE_KEY) === '1'; } catch (e) { /* private mode */ }
    this.onChange = null;          // the box calls this when the log or a switch changed
    game.farm.heard = (from, text) => this.heard(from, text);
    game.chat = this;
  }

  nameOf(id) {
    const g = this.game;
    if (id === g.me.id) return g.me.name || CHAT_TEXT.someone;
    const e = g.others.get(id);
    return (e && e.name) || CHAT_TEXT.someone;
  }

  heard(from, text) {
    const now = this.game.now, mine = from === this.game.me.id;
    if (!mine && this.muted.has(from)) return;
    const e = { id: from, name: this.nameOf(from), text, at: now, until: now + slipMs(text), mine };
    this.slips.set(from, e);
    this.log.push(e);
    if (this.log.length > 40) this.log.splice(0, this.log.length - 40);
    if (this.onChange) this.onChange();
  }

  // The slips to draw now: newest first, at most MAX_SLIPS, none of the muted, and none of others' when they are hidden.
  visible(now) {
    const out = [];
    for (const [id, s] of this.slips) {
      if (now >= s.until) { this.slips.delete(id); continue; }
      if (!s.mine && (this.hide || this.muted.has(id))) continue;
      out.push(s);
    }
    const near = (s) => { const e = s.mine ? this.game.me : this.game.others.get(s.id); return e ? Math.hypot(e.rx - this.game.me.rx, e.ry - this.game.me.ry) : 1e9; };
    out.sort((a, b) => b.at - a.at || near(a) - near(b));
    return out.slice(0, MAX_SLIPS);
  }

  // The lines of "Overheard" now, newest last.
  recent(now) {
    this.log = this.log.filter((e) => now - e.at < LOG_MS);
    return this.log.filter((e) => e.mine || (!this.hide && !this.muted.has(e.id))).slice(-LOG_MAX);
  }

  // A line said. 'sent', 'empty' (nothing to say), 'wait' (too soon after the last) or 'same' (the same words again).
  say(text) {
    const t = tidy(text), now = this.game.now;
    if (!t) return 'empty';
    if (now - this.lastSent.at < GAP_MS) return 'wait';
    if (t === this.lastSent.text) return 'same';
    this.lastSent = { at: now, text: t };
    this.game.farm.say(t);
    return 'sent';
  }

  // A tap or click on a slip mutes who wrote it (not yourself). Returns the muted name, or null.
  slipAt(x, y) {
    for (const b of this.boxes) {
      if (x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1) return b.id === this.game.me.id ? null : b.id;
    }
    return null;
  }

  mute(id) {
    const name = this.nameOf(id);
    this.muted.add(id); this.slips.delete(id);
    if (this.onChange) this.onChange();
    return name;
  }

  setHide(on) {
    this.hide = !!on;
    try { if (this.store) this.store.setItem(HIDE_KEY, this.hide ? '1' : '0'); } catch (e) { /* private mode */ }
    if (this.onChange) this.onChange();
  }
}
