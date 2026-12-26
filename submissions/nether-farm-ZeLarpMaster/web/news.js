// The news line: a rare find told to everyone (DESIGN.md, "Extension messages": ANNOUNCE 0xA9). One line at a time on an ink strip at
// the top right, a few seconds each, at most two waiting (the server sends one every 5 s at most). It is not chat: it has no speaker's
// slip, no mute and no log. The finder's own client never gets it (it shows its find notice).
import { NEWS } from './texts.js';

export const SHOW_MS = 6000;
export const MAX_WAITING = 2;

export class News {
  constructor(game, { doc = typeof document !== 'undefined' ? document : null } = {}) {
    this.game = game;
    this.queue = [];          // lines waiting
    this.line = null;         // { text, until } on show
    this.el = doc && doc.getElementById('news');
    this.tx = doc && doc.getElementById('news-text');
    const tag = doc && doc.getElementById('news-tag'); if (tag) tag.textContent = NEWS.label;
    game.farm.announced = (n) => this.told(n);
    game.news = this;
  }

  // The words of one find: the hamlet nearest it, "at" when within 300 paces.
  text(n) {
    const m = this.game.nearestMarket(n.x, n.y);
    return NEWS.found(n.name || 'Someone', n.item, NEWS.hamlet(m.i), m.d <= 300);
  }

  told(n) {
    if (n.id === this.game.me.id || !NEWS.items[n.item]) return;
    this.queue.push(this.text(n));
    if (this.queue.length > MAX_WAITING) this.queue.shift();
  }

  // Called every frame with the clock's now (ms): the line on show, if any.
  frame(now) {
    if (this.line && now >= this.line.until) this.line = null;
    if (!this.line && this.queue.length) this.line = { text: this.queue.shift(), until: now + SHOW_MS };
    if (this.el) {
      const on = !!this.line && !!this.game.me.welcomed;
      this.el.classList.toggle('hidden', !on);
      if (on && this.tx.textContent !== this.line.text) this.tx.textContent = this.line.text;
    }
    return this.line && this.line.text;
  }
}
