// One tooltip for the page: anything with data-tip shows it beside the pointer's target.

import { $ } from '../core/dom.js';

export class Tooltip {
  private on: HTMLElement | null = null;
  private readonly tip = $('#tip');

  constructor() {
    document.addEventListener('mouseover', (e) => {
      const el = (e.target as Element | null)?.closest?.<HTMLElement>('[data-tip]') ?? null;
      if (el === this.on) return;
      this.on = el;
      if (!el) { this.tip.hidden = true; return; }
      this.tip.innerHTML = el.dataset['tip'] ?? '';
      this.tip.hidden = false;
      this.place(el);
    });
  }

  /** Redraws the tooltip after the element under it changed, or hides it if that element is gone. */
  refresh(): void {
    if (this.on && document.contains(this.on)) { this.tip.innerHTML = this.on.dataset['tip'] ?? ''; this.place(this.on); } else { this.tip.hidden = true; this.on = null; }
  }

  private place(el: HTMLElement): void {
    const r = el.getBoundingClientRect(), t = this.tip.getBoundingClientRect();
    const x = Math.min(innerWidth - t.width - 8, Math.max(8, r.left + r.width / 2 - t.width / 2));
    const y = r.top - t.height - 10 > 8 ? r.top - t.height - 10 : r.bottom + 10;
    this.tip.style.left = `${x}px`;
    this.tip.style.top = `${y}px`;
  }
}
