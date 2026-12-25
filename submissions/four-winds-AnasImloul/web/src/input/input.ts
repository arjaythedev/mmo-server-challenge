// Every way to play, turned into the same few things: a direction to walk, actions, and where you aim.
// Keyboard: shortcuts follow the letter printed on the key, so they work on any layout (AZERTY, QWERTZ, Dvorak),
// while walking follows where the keys sit, so W A S D stays a cluster under the left hand (Z Q S D on AZERTY).
// Touch: a thumb stick wherever the left thumb lands, taps on the right to throw there, two fingers to zoom. Gamepad:
// the standard mapping, polled each frame.

import type { BindAction, Bindings } from './bindings.js';
import type { Point } from '../content/data.js';
import { Gamepad } from './gamepad.js';
import { Keyboard } from './keyboard.js';
import { Pointer } from './pointer.js';
import type { InputCallbacks, InputHub, ModalHandler } from './types.js';

export { keyName } from './keyboard.js';
export { capture } from './pointer.js';
export type { InputAction, InputCallbacks, ModalHandler, PadKey } from './types.js';

/** Words for a control: the key as bound on a keyboard, the button on a touch screen. */
export const CTL: Record<string, BindAction> = { F: 'use', T: 'fortune', Space: 'throw', Q: 'jutsu', R: 'second', E: 'smoke', G: 'emotes', X: 'rally', C: 'wardrobe', I: 'pouch', J: 'quests', K: 'war', M: 'map' };

/** on: action(name) for one-off actions, steer() when the direction may have changed, touch() the first time the screen is touched. */
export class Input implements InputHub {
  declare canvas: HTMLCanvasElement;
  declare on: InputCallbacks;
  declare touch: boolean;
  modal: ModalHandler | null;
  keyboard: Keyboard;
  pointer: Pointer;
  gamepad: Gamepad;

  constructor(canvas: HTMLCanvasElement, on: InputCallbacks, bindings: Bindings) {
    Object.assign(this, { canvas, on, touch: false });
    this.modal = null;
    this.keyboard = new Keyboard(this, bindings);
    addEventListener('blur', () => this.release());
    document.addEventListener('visibilitychange', () => document.hidden && this.release());
    addEventListener('click', (e) => { const b = (e.target as Element).closest?.('button'); if (b && !b.closest('form')) b.blur(); });
    this.pointer = new Pointer(this, canvas);
    this.gamepad = new Gamepad(this);
    addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch' && !this.touch) { this.touch = true; on.touch(); } }, { capture: true });
    this.touch = matchMedia('(pointer: coarse)').matches;
  }

  /** Where the player last aimed, in page px (the mouse or a tap), and when; null before any. */
  aim: { x: number; y: number; at: number } | null = null;
  aimAt(x: number, y: number): void { this.aim = { x, y, at: performance.now() }; }

  /** While a menu or a key capture holds the keyboard, every key goes to it and the hero stands still. */
  grab(fn: ModalHandler | null): void { this.modal = fn; if (fn) this.release(); }

  /** Where to walk: the thumb stick or gamepad if either is pushed, else the keys held. Unit length or 0. */
  direction(): Point {
    const pad = this.gamepad.pad, analog = this.pointer.stick?.v ?? (pad[0] || pad[1] ? pad : null);
    if (analog) return analog;
    return this.keyboard.direction();
  }

  /** Lets go of everything held: the window lost focus, the chat opened, or the tab was hidden. */
  release(): void {
    this.keyboard.release();
    this.gamepad.release();
    this.pointer.release();
    this.on.steer();
  }

  /** Called every frame: the first gamepad's stick and d-pad walk, its buttons act on press, the left bumper guards. */
  poll(): void { this.gamepad.poll(); }
}
