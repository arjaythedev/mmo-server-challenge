// Settings, Controls: the keyboard bindings and rebinding them, or the touch controls, and the gamepad's buttons.

import { esc } from '../../core/dom.js';
import { keyName, type PadKey } from '../../input/input.js';
import { BINDABLE, type BindAction } from '../../input/bindings.js';
import { TOUCH_HELP } from './help.js';
import type { MenuHost, Tab } from './host.js';
import { head } from './widgets.js';

const PAD_HELP = [['A', 'throw'], ['B', 'smoke'], ['X', 'use'], ['Y', 'fortune'], ['LB', 'clan jutsu'], ['RB', 'second jutsu'], ['LT', 'bomb'], ['RT', 'eat onigiri'], ['Left stick in', 'emotes'], ['Right stick in', 'rally'], ['Start', 'menu'], ['Back', 'map']];

const bindAction = (a: string | undefined): BindAction | undefined => BINDABLE.find((b) => b[0] === a)?.[0];

export const controlsTab: Tab = {
  id: 'controls',
  name: 'Controls',

  draw(m) {
    const { bindings } = m.ctx, pad = `${head('Gamepad')}<dl class="pad">${PAD_HELP.map(([b, w]) => `<dt>${b}</dt><dd>${w}</dd>`).join('')}</dl>`;
    if (m.touch) return `${head('Touch')}<dl class="pad">${TOUCH_HELP.map(([b, w]) => `<dt>${b}</dt><dd>${w}</dd>`).join('')}</dl><p class="note">Keys can be remapped here when you play with a keyboard.</p>${pad}`;
    const rows = BINDABLE.map(([a, label]) => {
      const keys = bindings.keys(a), clash = keys.flatMap((k) => bindings.clash(a, k));
      const cap = (slot: number) => {
        const waiting = m.wait?.action === a && m.wait.slot === slot;
        return `<button class="bind${waiting ? ' waiting' : ''}" data-bind="${a}" data-slot="${slot}">${waiting ? 'Press a key...' : keys[slot] ? `<kbd>${esc(bindings.label(keys[slot]))}</kbd>` : '<small>none</small>'}</button>`;
      };
      return `<div class="opt bindrow${clash.length ? ' clash' : ''}"><span class="what">${label}${clash.length ? `<small class="warn">Also ${esc([...new Set(clash)].join(', '))}</small>` : ''}</span><span class="ctl caps">${cap(0)}${cap(1)}</span></div>`;
    }).join('');
    return `${head('Keyboard')}<p class="note">Choose a key, then press the new one. <kbd>Esc</kbd> cancels, <kbd>Backspace</kbd> clears. <kbd>Esc</kbd> always opens this menu.</p>
      <div class="binds">${rows}</div>
      <div class="row"><button class="btn" data-reset-binds>Restore default controls</button></div>${pad}`;
  },

  click(d, m) {
    const bind = bindAction(d['bind']);
    if (bind) { m.wait = { action: bind, slot: Number(d['slot']) }; m.refresh(); return true; }
    if (d['resetBinds'] !== undefined) { m.ctx.bindings.reset(); m.refresh(); return true; }
    return false;
  },
};

/** While a key is being chosen, the next key pressed is it: Esc cancels, Backspace or Delete clears the slot. */
export function capture(e: KeyboardEvent | PadKey, m: MenuHost, wait: { action: BindAction; slot: number }): void {
  e.preventDefault();
  if (e.key === 'Escape') { m.wait = null; return m.refresh(); }
  const { action, slot } = wait, walk = BINDABLE.find((b) => b[0] === action)?.[3] === 'code', { bindings } = m.ctx;
  if (e.key === 'Backspace' || e.key === 'Delete') bindings.bind(action, slot, '');
  else if (!['Meta', 'Control', 'Alt'].includes(e.key) && e.code !== 'F1' && e.code !== 'F3') bindings.bind(action, slot, walk ? e.code : keyName(e));
  m.wait = null;
  m.refresh();
}
