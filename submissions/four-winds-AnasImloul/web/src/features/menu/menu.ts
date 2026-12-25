// The game menu (Esc), its settings and the guide. The island is shared, so nothing pauses: the menu holds the
// keyboard and your ninja stands still while it is open. Keys, the d-pad and the mouse all move through it.

import type { Context } from '../../core/context.js';
import { maybe } from '../../core/dom.js';
import { drawHelp } from './help.js';
import { drawHome, entries } from './home.js';
import type { KeyedMenu, MenuHost, TabId, View } from './host.js';
import { Keys } from './keys.js';
import { current, drawSettings, tabs } from './settings.js';
import { Vista } from './vista.js';
import { setPref } from './widgets.js';

declare module '../../core/events.js' {
  interface GameEvents {
    /** An entry of the main menu was chosen. */
    'menu:chose': void;
    'menu:closed': void;
    /** The menu's selection moved, or its settings switched tab. */
    'menu:stepped': void;
  }
}

declare module '../../core/commands.js' {
  interface GameCommands {
    /** Opens the menu on the guide. */
    help: () => void;
    /** Opens the menu, or closes it if it's open. */
    'menu.toggle': () => void;
  }
}

export class GameMenu implements KeyedMenu {
  readonly el: HTMLDivElement;
  view: View | null = null;
  tab: TabId = 'controls';
  wait: MenuHost['wait'] = null;
  from: 'menu' | 'direct' = 'menu';
  private readonly vista: Vista;
  readonly keys: Keys;

  constructor(readonly ctx: Context) {
    this.el = document.createElement('div');
    this.el.id = 'menu';
    this.el.className = 'overlay';
    this.el.hidden = true;
    document.body.append(this.el);
    this.vista = new Vista(this.el, () => ctx.render.sceneCanvas);
    this.keys = new Keys(this);
    this.el.addEventListener('click', (e) => this.click(e));
    this.el.addEventListener('input', (e) => this.change(e));
    this.el.addEventListener('change', (e) => this.change(e));
    this.el.addEventListener('pointerdown', (e) => { if (e.target === this.el) this.close(); });
    this.el.addEventListener('focusin', (e) => this.keys.mark(e.target instanceof HTMLElement ? e.target : null));
  }

  get open(): boolean { return !this.el.hidden; }

  get touch(): boolean { return this.ctx.input.touch; }

  show(view: View = 'main'): void {
    this.view = view;
    this.from = view === 'main' ? 'menu' : 'direct';
    this.el.hidden = false;
    this.ctx.input.grab((e) => this.keys.key(e));
    this.draw();
    this.keys.first();
    this.vista.start();
  }

  close(): void {
    if (!this.open) return;
    this.el.hidden = true;
    this.wait = null;
    this.ctx.input.grab(null);
    this.ctx.bus.emit('menu:closed');
  }

  /** Esc: back out of a page, then close. */
  back(): void {
    if (this.wait) { this.wait = null; return this.draw(); }
    if (this.view !== 'main' && this.from !== 'direct') { this.view = 'main'; this.draw(); return this.keys.first(); }
    this.close();
  }

  turn(view: View): void { this.from = 'menu'; this.view = view; this.draw(); this.keys.first(); }

  draw(): void {
    if (this.view === 'main') this.el.innerHTML = drawHome(this);
    else if (this.view === 'settings') {
      this.el.innerHTML = drawSettings(this);
      maybe('.tab.on', this.el)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    } else this.el.innerHTML = drawHelp(this.ctx.bindings, this.touch, this.ctx.game);
  }

  refresh(): void {
    const a = document.activeElement, at = a instanceof HTMLElement ? { ...a.dataset } : {};
    this.draw();
    const sel = Object.entries(at).map(([k, val]) => `[data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}="${val}"]`).join('');
    this.keys.go((sel && maybe(sel, this.el)) || this.keys.rows()[0]);
  }

  /** Q and E, or ← and → off a control: the next settings tab along. */
  switchTab(d: number): void {
    const list = tabs(this.ctx), k = list.findIndex(({ id }) => id === this.tab);
    this.tab = list[(k + d + list.length) % list.length]!.id; this.wait = null; this.draw(); this.keys.first();
    this.ctx.bus.emit('menu:stepped');
  }

  private click(e: MouseEvent): void {
    const b = e.target instanceof Element ? e.target.closest('button') : null;
    if (!b) return;
    const d = b.dataset;
    if (d['entry'] !== undefined) {
      const entry = entries(this)[Number(d['entry'])];
      if (!entry) return;
      this.ctx.bus.emit('menu:chose');
      if (['Settings', 'Guide', 'Resume'].includes(entry[1])) return entry[3]();
      this.close();
      return entry[3]();
    }
    if (d['back'] !== undefined) return this.back();
    const tab = tabs(this.ctx).find(({ id }) => id === d['tab'])?.id;
    if (tab) { this.tab = tab; this.wait = null; this.draw(); return maybe(`[data-tab="${tab}"]`, this.el)?.focus(); }
    if (this.view === 'settings') current(this).click?.(d, this);
  }

  private change(e: Event): void {
    const t = e.target;
    if (!(t instanceof HTMLInputElement)) return;
    if (t.type === 'range') t.style.setProperty('--v', `${(((+t.value - +t.min) / (+t.max - +t.min)) * 100).toFixed(1)}%`);
    const k = t.dataset['pref'];
    if (k !== undefined) setPref(this.ctx.prefs, t, k);
    else if (this.view === 'settings') current(this).change?.(t, e, this);
  }
}
