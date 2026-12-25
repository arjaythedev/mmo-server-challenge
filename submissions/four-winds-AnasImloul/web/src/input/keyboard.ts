/** The keyboard: walking by where the keys sit, actions by the letter printed on them. */

import { BINDABLE, type Bindings, type WalkAction } from './bindings.js';
import type { Point } from '../content/data.js';
import type { InputAction, InputHub } from './types.js';

const WALK: Record<WalkAction, Point> = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
/** Keys that never change: Escape opens the menu and closes panels, the number pad mirrors its twins. */
const FIXED: Record<string, InputAction> = { Escape: 'close', F3: 'debug', F1: 'help', NumpadEnter: 'chat', Numpad1: 'tool0', Numpad2: 'tool1', Numpad3: 'tool2', Numpad4: 'tool3', NumpadAdd: 'zoomIn', NumpadSubtract: 'zoomOut' };
/** A key event's name in the bindings: the printed letter, or a short word. */
export const keyName = (e: Pick<KeyboardEvent, 'key'>): string => (e.key === ' ' ? 'space' : e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase());

const typing = (t: EventTarget | null): boolean => t instanceof Element && !!t.closest('input, textarea, select, [contenteditable]');

export class Keyboard {
  keys: Set<string>;
  walk!: Map<string, Point>;
  acts!: Map<string, InputAction>;

  constructor(private readonly input: InputHub, private readonly bindings: Bindings) {
    this.keys = new Set<string>();
    this.binds();
    bindings.onChange(() => this.binds());
    addEventListener('keydown', (e) => this.down(e));
    addEventListener('keyup', (e) => this.up(e));
  }

  /** Lookups from the bindings: walking by code, the rest by printed key. */
  binds(): void {
    this.walk = new Map<string, Point>();
    this.acts = new Map<string, InputAction>();
    for (const [a, , , kind] of BINDABLE) {
      for (const k of this.bindings.keys(a)) kind === 'code' ? this.walk.set(k, WALK[a]) : this.acts.set(k, a);
    }
  }

  /** The keys held as a direction, unit length or 0. */
  direction(): Point {
    let dx = 0, dy = 0;
    for (const k of this.keys) { const d = this.walk.get(k); if (d) { dx += d[0]; dy += d[1]; } }
    dx = Math.sign(dx); dy = Math.sign(dy);
    const len = Math.hypot(dx, dy);
    return len ? [dx / len, dy / len] : [0, 0];
  }

  release(): void { this.keys.clear(); }

  down(e: KeyboardEvent): void {
    const input = this.input;
    if (input.modal) { input.modal(e); return; }
    if (typing(e.target)) return;
    if (e.key === 'Meta' || e.metaKey || (e.ctrlKey && !e.altKey)) return;
    if (this.walk.has(e.code)) {
      e.preventDefault();
      if (!this.keys.has(e.code)) { this.keys.add(e.code); input.on.steer(); }
      return;
    }
    const name = keyName(e);
    if (e.repeat) { if (e.code === 'Space' || e.code === 'Tab') e.preventDefault(); return; }
    const act = FIXED[e.code] ?? this.acts.get(name);
    if (!act) return;
    if (act !== 'close') e.preventDefault();
    input.on.action(act);
  }

  up(e: KeyboardEvent): void {
    if (e.key === 'Meta') { this.keys.clear(); this.input.on.steer(); return; }
    if (this.keys.delete(e.code)) this.input.on.steer();
    if (e.code === 'Space' && e.target instanceof HTMLButtonElement) e.preventDefault();
  }
}
