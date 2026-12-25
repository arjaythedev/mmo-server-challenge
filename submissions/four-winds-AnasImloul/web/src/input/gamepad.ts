/** The gamepad: the standard mapping, polled each frame. */

import type { Point } from '../content/data.js';
import type { InputAction, InputHub } from './types.js';
import { snap } from './snap.js';

/** A throw, B smoke, X use, Y fortune, LB clan jutsu, RB second jutsu, LT next tool, RT eat, Back map, Start menu, L3 emotes, R3 rally. */
const PAD: Record<number, InputAction> = { 0: 'throw', 1: 'smoke', 2: 'use', 3: 'fortune', 4: 'jutsu', 5: 'second', 6: 'tool0', 7: 'eat0', 8: 'map', 9: 'menu', 10: 'emotes', 11: 'rally' };
const PAD_DIRS: Record<number, Point> = { 12: [0, -1], 13: [0, 1], 14: [-1, 0], 15: [1, 0] };

export class Gamepad {
  pad: Point;
  padWas: boolean[];
  pads: boolean;
  padStick?: number;

  constructor(private readonly input: InputHub) {
    this.pad = [0, 0];
    this.padWas = [];
    this.pads = false;
    addEventListener('gamepadconnected', () => { this.pads = true; });
  }

  release(): void { this.pad = [0, 0]; }

  /** Called every frame: the first gamepad's stick and d-pad walk, its buttons act on press. */
  poll(): void {
    if (!this.pads) return;
    const gp = [...(navigator.getGamepads?.() ?? [])].find((g) => g?.connected);
    if (!gp) return;
    const pressed = gp.buttons.map((b) => b.pressed || b.value > 0.5), was = this.padWas, input = this.input;
    if (input.modal) {
      const nav = { 12: 'ArrowUp', 13: 'ArrowDown', 14: 'ArrowLeft', 15: 'ArrowRight', 0: 'Enter', 1: 'Escape', 9: 'Escape' };
      const ay = gp.axes[1] ?? 0, stick = ay < -0.6 ? 12 : ay > 0.6 ? 13 : -1;
      for (const [i, key] of Object.entries(nav)) if ((pressed[+i] || +i === stick) && !(was[+i] || +i === this.padStick)) input.modal({ key, code: key, pad: true, preventDefault() {}, target: document.body });
      this.padStick = stick;
      this.padWas = pressed;
      return;
    }
    let [dx, dy] = [gp.axes[0] ?? 0, gp.axes[1] ?? 0];
    if (Math.hypot(dx, dy) < 0.35) [dx, dy] = [0, 0];
    for (const [i, d] of Object.entries(PAD_DIRS)) if (pressed[+i]) { dx += d[0]; dy += d[1]; }
    const v: Point = dx || dy ? snap(dx, dy) : [0, 0];
    if (v[0] !== this.pad[0] || v[1] !== this.pad[1]) { this.pad = v; input.on.steer(); }
    for (const [i, act] of Object.entries(PAD)) if (pressed[+i] && !was[+i]) input.on.action(act);
    this.padWas = pressed;
  }
}
