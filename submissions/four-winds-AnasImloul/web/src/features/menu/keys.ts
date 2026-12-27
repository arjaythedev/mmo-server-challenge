// Moving through the menu without a mouse: ↑ ↓ (and Tab) choose, ← → change a slider or selector, Q E switch settings
// tabs, Enter presses, Esc backs out. The d-pad sends the same keys.

import { $$, maybe } from '../../core/dom.js';
import type { PadKey } from '../../input/input.js';
import { capture } from './controls.js';
import type { KeyedMenu } from './host.js';

export class Keys {
  constructor(private readonly m: KeyedMenu) {}

  focusables(): HTMLElement[] { return $$<HTMLElement>('button:not(:disabled), input, select', this.m.el).filter((x) => x.offsetParent); }

  first(): void { this.go(this.rows()[0]); }

  /** What ↑ and ↓ walk: on the settings page the tabs and the close button stay on Q, E and Esc, and a ◀ ▶ selector is one stop. */
  rows(): HTMLElement[] {
    const all = this.focusables();
    if (this.m.view !== 'settings') return all;
    return all.filter((x) => !x.dataset['tab'] && x.dataset['back'] === undefined && !(x.closest('.stepper') && x === x.parentElement?.lastElementChild));
  }

  go(el: HTMLElement | null | undefined): void { el?.focus(); this.mark(el); }

  mark(el: HTMLElement | null | undefined): void { for (const x of this.m.el.querySelectorAll('.sel')) x.classList.remove('sel'); el?.classList.add('sel'); }

  key(e: KeyboardEvent | PadKey): void {
    const m = this.m, pad = !(e instanceof KeyboardEvent) && e.pad;
    if (m.wait) return capture(e, m, m.wait);
    const t = e.target, field = t instanceof HTMLInputElement || t instanceof HTMLSelectElement;
    if (e.key === 'Escape') { e.preventDefault(); return m.back(); }
    const list = this.rows(), at = document.activeElement, here = at?.closest('.stepper') ? at.parentElement?.firstElementChild : at, i = list.findIndex((x) => x === here);
    const move = (d: number) => { e.preventDefault(); this.go(list[(i + d + list.length) % list.length]); m.ctx.bus.emit('menu:stepped'); };
    const shift = e instanceof KeyboardEvent && e.shiftKey;
    if (e.key === 'ArrowDown' || (e.key === 'Tab' && !shift)) return move(1);
    if (e.key === 'ArrowUp' || (e.key === 'Tab' && shift)) return move(-1);
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && field) {
      if (!pad) return;
      const el = document.activeElement;
      if (el instanceof HTMLInputElement && el.type === 'range') { e.key === 'ArrowRight' ? el.stepUp() : el.stepDown(); el.dispatchEvent(new Event('input', { bubbles: true })); }
      return;
    }
    const tabKey = m.view === 'settings' && !field && ['q', 'e'].includes(e.key.toLowerCase());
    if (tabKey) { e.preventDefault(); return m.switchTab(e.key.toLowerCase() === 'e' ? 1 : -1); }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const step = document.activeElement?.closest('.stepper');
      if (step) { e.preventDefault(); return maybe(`button:${e.key === 'ArrowLeft' ? 'first' : 'last'}-of-type`, step)?.click(); }
      if (m.view === 'settings') { e.preventDefault(); m.switchTab(e.key === 'ArrowRight' ? 1 : -1); }
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      const el = document.activeElement;
      if (pad || (el instanceof HTMLButtonElement)) {
        e.preventDefault();
        if (el instanceof HTMLInputElement && el.type === 'checkbox') { el.checked = !el.checked; el.dispatchEvent(new Event('change', { bubbles: true })); }
        else if (el instanceof HTMLElement) el.click();
      }
      return;
    }
    if (e.code === 'F1' && m.view === 'help') { e.preventDefault(); m.back(); }
  }
}
