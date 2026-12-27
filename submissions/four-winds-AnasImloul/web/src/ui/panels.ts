// The sheets that open over the game (bag, journal, map...): at most one at a time. Each feature registers the panels
// it owns, typed by what opening one takes:
//
//   declare module '../../ui/panels.js' {
//     interface GamePanels { bag: 'items' | 'wardrobe' }
//   }

import type { Bus } from '../core/events.js';
import { $, $$ } from '../core/dom.js';

export interface GamePanels {}
export type PanelId = keyof GamePanels;

export interface PanelDef<K extends PanelId> {
  id: K;
  /** Called with the panel shown, when it opens or (with `again`) when it's asked to open while it's open. */
  open?(arg: GamePanels[K] | undefined, again: boolean): void;
  close?(): void;
  /** While open, whether toggling with this arg closes it (the default) or opens it again with the arg. */
  closes?(arg: GamePanels[K] | undefined): boolean;
}

declare module '../core/events.js' {
  interface GameEvents {
    'ui:opened': { id: PanelId };
    'ui:closed': { id: PanelId };
    /** An open panel shown again in another view (the bag's tabs). */
    'ui:switched': { id: PanelId };
  }
}

type AnyDef = { id: PanelId; open?(arg: unknown, again: boolean): void; close?(): void; closes?(arg: unknown): boolean };

export class Panels {
  private readonly defs = new Map<PanelId, AnyDef>();
  private shown: PanelId | null = null;

  constructor(private readonly bus: Bus) {
    for (const b of $$('[data-close]')) b.addEventListener('click', () => this.close());
  }

  get current(): PanelId | null { return this.shown; }
  isOpen(id: PanelId): boolean { return this.shown === id; }

  register<K extends PanelId>(def: PanelDef<K>): void { this.defs.set(def.id, def as unknown as AnyDef); }

  open<K extends PanelId>(id: K, ...[arg]: GamePanels[K] extends void ? [] : [arg?: GamePanels[K]]): void {
    const def = this.defs.get(id);
    if (this.shown === id) { def?.open?.(arg, true); this.bus.emit('ui:switched', { id }); return; }
    this.close();
    this.shown = id;
    $(`#${id}`).hidden = false;
    this.bus.emit('ui:opened', { id });
    def?.open?.(arg, false);
  }

  toggle<K extends PanelId>(id: K, ...[arg]: GamePanels[K] extends void ? [] : [arg?: GamePanels[K]]): void {
    if (this.shown === id && (this.defs.get(id)?.closes?.(arg) ?? true)) { this.close(); return; }
    (this.open as (id: K, arg?: GamePanels[K]) => void)(id, arg);
  }

  close(): void {
    const id = this.shown;
    if (!id) return;
    this.shown = null;
    $(`#${id}`).hidden = true;
    this.defs.get(id)?.close?.();
    this.bus.emit('ui:closed', { id });
  }
}
