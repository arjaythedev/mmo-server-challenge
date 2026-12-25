// What input hands the game, and what the keyboard, pointer and gamepad hand input (see input.ts).

import type { BindAction, WalkAction } from './bindings.js';

export type InputAction = Exclude<BindAction, WalkAction> | 'close' | 'debug' | 'help' | 'menu';

export interface InputCallbacks { action(name: InputAction): void; steer(): void; touch(): void }

export interface PadKey { key: string; code: string; pad: true; preventDefault(): void; target: HTMLElement }

export type ModalHandler = (e: KeyboardEvent | PadKey) => void;

/** What a device reports to: the game's callbacks, and the menu or key capture holding the keys. */
export interface InputHub {
  readonly on: InputCallbacks;
  readonly modal: ModalHandler | null;
  /** Where the player aims, in page (CSS) px: the mouse, or the last tap. */
  aimAt(x: number, y: number): void;
}
