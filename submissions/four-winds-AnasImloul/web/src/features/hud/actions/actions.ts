// The action bar, bottom centre: each move, tool and food in a cell with its key (or gamepad button), its count, and a
// sweep that runs down its cooldown, flashing when it's ready. Clicking or tapping a cell does what its key does.

import type { CommandName } from '../../../core/commands.js';
import type { Context } from '../../../core/context.js';
import { $, esc, replay } from '../../../core/dom.js';
import { TICK_MS } from '../../../core/time.js';
import { MODE } from '../../../net/index.js';
import { uiArt } from '../../../ui/icons.js';
import { PAD, slotsFor, type SlotDef } from './slots.js';

declare module '../../../core/events.js' {
  interface GameEvents {
    /** A move's cooldown (of a second or more) ran out. */
    'hud:ready': { action: string };
  }
}

interface Live { def: SlotDef; el: HTMLButtonElement; cooling: boolean; shown: string; count: number }

export function installActions(ctx: Context): void {
  const { bus, store, game, bindings, render, input, commands } = ctx, me = store.state.player, bar = $('#hb');
  let live: Live[] = [], built = '', pads = false;

  const cap = (d: SlotDef): string => {
    const pad = PAD[d.action];
    if (pads) return pad ? `<kbd class="pad hb-key"><img class="px" src="${uiArt(`Input/Gamepad/${pad}.png`)}" alt=""></kbd>` : '';
    return `<kbd class="hb-key">${esc(bindings.cap(d.action))}</kbd>`;
  };

  const icon = (d: SlotDef, off: boolean) => uiArt(d.skill && off ? d.icon.replace(/(Orb)?\w*\.png$/, (m, orb: string | undefined) => (orb ? 'OrbDisabled.png' : m.replace(/\.png$/, 'Disabled.png'))) : d.icon);

  const build = () => {
    const defs = slotsFor(game, me.clan);
    const key = `${me.clan}|${pads}|${defs.map((d) => bindings.cap(d.action)).join()}`;
    if (key === built) return;
    built = key;
    const html = (['fight', 'tools', 'food'] as const).map((g) => `<div class="hb-group ${g}">${defs.filter((d) => d.group === g).map((d) => `<button type="button" class="hb-slot${d.skill ? ' skill' : ''}" data-act="${d.action}" data-tip="${esc(d.tip)}"><img class="px hb-icon" src="${icon(d, false)}" alt=""><i class="hb-cd"></i><b class="hb-secs"></b><span class="hb-n"></span><span class="hb-lock"></span>${cap(d)}</button>`).join('')}</div>`).join('');
    bar.innerHTML = html;
    live = defs.map((def) => ({ def, el: bar.querySelector<HTMLButtonElement>(`[data-act="${def.action}"]`)!, cooling: false, shown: '', count: -1 }));
    counts();
  };

  const counts = () => {
    const spirit = me.mode === MODE.spirit;
    for (const l of live) {
      const n = l.def.count?.(me) ?? -1, locked = l.def.locked?.(me) ?? false;
      if (n !== l.count) {
        if (l.count >= 0 && n > l.count) replay(l.el, 'gain');
        l.count = n;
        l.el.querySelector('.hb-n')!.textContent = n >= 0 ? String(n) : '';
      }
      const blocked = l.def.group === 'food' && me.mode === MODE.duel;
      const off = locked || n === 0 || spirit || blocked;
      l.el.classList.toggle('empty', n === 0 || blocked);
      l.el.classList.toggle('locked', locked);
      const src = icon(l.def, locked);
      const img = l.el.querySelector<HTMLImageElement>('.hb-icon')!;
      if (!img.src.endsWith(src.split('/').pop()!)) img.src = src;
      l.el.setAttribute('aria-disabled', String(off));
    }
    bar.classList.toggle('spirit', spirit);
  };

  bar.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('.hb-slot');
    if (!b) return;
    const name = b.dataset['act'] as CommandName;
    if (commands.has(name)) (commands.run as (n: string) => void)(name);
  });

  const food = { start: 0, end: 0 };
  bus.on('economy:ate', () => {
    food.start = performance.now();
    food.end = food.start + game.combat.food_cooldown * TICK_MS;
  });
  bus.on('player:joined', build);
  bus.on('player:profile', () => { build(); counts(); });
  bus.on('player:vitals', counts);
  bus.on('prefs:layout', () => { built = ''; build(); });
  bindings.onChange(() => { built = ''; build(); });

  render.onFrame(60, (now) => {
    if (!me.joined) return;
    if (input.gamepad.pads !== pads) { pads = input.gamepad.pads; built = ''; build(); }
    for (const l of live) {
      const c = l.def.cd ? me.cooldowns[l.def.cd] : l.def.group === 'food' ? food : null;
      if (!c) continue;
      const left = c.end - now, total = c.end - c.start, cooling = left > 0 && total > 0;
      const frac = cooling ? Math.ceil((left / total) * 24) / 24 : 0;
      const text = cooling && total >= 1000 ? (left >= 1000 ? String(Math.ceil(left / 1000)) : (left / 1000).toFixed(1)) : '';
      const key = `${frac}|${text}`;
      if (key === l.shown) continue;
      l.shown = key;
      l.el.style.setProperty('--cd', String(frac));
      l.el.classList.toggle('cooling', cooling);
      l.el.querySelector('.hb-secs')!.textContent = text;
      if (l.cooling && !cooling) {
        replay(l.el, 'ready');
        if (c !== food && total >= 1000) bus.emit('hud:ready', { action: l.def.action });
      }
      l.cooling = cooling;
    }
  });
}
