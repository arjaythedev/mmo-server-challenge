// What the menu's pages are handed: the game, and the bits of the menu's own state they read or change.

import type { Context } from '../../core/context.js';
import type { BindAction } from '../../input/bindings.js';

export type View = 'main' | 'settings' | 'help';
export type TabId = 'controls' | 'display' | 'audio' | 'interface' | 'access' | 'dev';

export interface MenuHost {
  readonly ctx: Context;
  readonly touch: boolean;
  tab: TabId;
  /** The key being chosen for an action, on the Controls tab. */
  wait: { action: BindAction; slot: number } | null;
  close(): void;
  /** Opens a page from the main menu, so Esc comes back to it. */
  turn(view: View): void;
  /** Redraws the page, keeping the selection where it was. */
  refresh(): void;
}

/** What the menu's keys move through: its element and page, going back, and the settings tabs. */
export interface KeyedMenu extends MenuHost {
  readonly el: HTMLElement;
  readonly view: View | null;
  back(): void;
  switchTab(d: number): void;
}

/** A settings tab: its page, and the buttons and inputs on it. */
export interface Tab {
  readonly id: TabId;
  readonly name: string;
  /** Whether the tab is listed; always, unless this says otherwise. */
  shown?(ctx: Context): boolean;
  draw(m: MenuHost): string;
  /** A button on the page was pressed; true if it was one of this tab's. */
  click?(d: DOMStringMap, m: MenuHost): boolean;
  /** An input on the page without a data-pref changed. */
  change?(t: HTMLInputElement, e: Event, m: MenuHost): void;
}
