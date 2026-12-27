import type { Context } from '../../../core/context.js';
import { clanOf } from '../../../content/fourwinds.js';
import { $, esc } from '../../../core/dom.js';
import { storage } from '../../../core/storage.js';
import { MODE } from '../../../net/index.js';
import { icon, ICONS } from '../../../ui/icons.js';
import { elderNear } from '../model.js';

const KEY = 'fourwinds.firstSteps';

export function installGuide(ctx: Context): void {
  const { bus, store, game, commands, bindings, ui } = ctx;
  const me = store.state.player;
  const card = $('#first-steps'), rows = $('#steps-list'), replay = $('#steps-replay');
  const saved = storage.json<{ mask: number; dismissed: boolean } | null>(KEY, null);
  let mask = (saved?.mask ?? 0) & 7, active = false;
  const save = () => storage.setJson(KEY, { mask, dismissed: !active });
  const draw = () => {
    card.hidden = !active;
    if (!active) return;
    const steps = [
      [ICONS.fortune, 'Pull a fortune', 'Earn your first ryo'],
      [ICONS.moon, 'Enter the shrine ring', 'Follow the gold arrow'],
      [ICONS.scroll, 'Accept a task', clanOf(game, me.clan).name + ' Village elder'],
    ] as const;
    const count = steps.filter((_, i) => mask & (1 << i)).length;
    $('#steps-count').textContent = count + ' / 3';
    rows.innerHTML = steps.map(([art, title, hint], i) => {
      const done = !!(mask & (1 << i)), journal = done && i === 2;
      const key = !i ? bindings.cap('fortune') : '';
      return `<button data-step="${i}" ${done && !journal ? 'disabled' : ''}>
        ${icon(art, 28)}<span>${title}<small>${journal ? 'Open journal' : done ? 'Complete' : esc(hint)}</small></span>
        ${done ? '<i>✓</i>' : key ? '<kbd class="keys-only">' + esc(key) + '</kbd>' : '<i>›</i>'}
      </button>`;
    }).join('');
  };
  const dismiss = () => { active = false; save(); draw(); };
  const earn = (bit: number) => {
    if (!active || (mask & bit)) return;
    mask |= bit;
    save();
    draw();
    if (mask === 7) {
      ui.notify.toast('First steps complete! Find all five dojos on the map.', 'gold');
      setTimeout(() => { if (mask === 7) dismiss(); }, 2300);
    }
  };
  $('#steps-map').onclick = () => commands.run('map');
  $('#steps-hide').onclick = dismiss;
  replay.onclick = () => {
    if (mask === 7) mask = 0;
    active = true;
    save();
    draw();
    ui.panels.close();
  };
  rows.onclick = e => {
    const b = (e.target as Element).closest<HTMLButtonElement>('[data-step]');
    if (!b || b.disabled || ui.panels.current) return;
    if (b.dataset['step'] === '0') commands.run('fortune');
    else if (b.dataset['step'] === '1') commands.run('map.track', 'shrine');
    else if ((mask & 4) || elderNear(ctx, performance.now()) === me.clan) commands.run('quests');
    else commands.run('map.track', 'elder');
  };
  bus.on('player:profile', ({ first }) => {
    if (!first) return;
    active = mask !== 7 && (saved ? !saved.dismissed : !me.picked);
    if (active) save();
    draw();
  });
  const stack = $('#quest-stack');
  const visibility = () => { stack.hidden = !!ui.panels.current || me.mode === MODE.spirit; };
  bus.on('ui:opened', visibility);
  bus.on('ui:closed', visibility);
  bus.on('player:vitals', visibility);
  bindings.onChange(draw);
  bus.on('clan:changed', draw);
  bus.on('economy:fortune', () => earn(1));
  bus.on('shrine:ring', ({ inside }) => { if (inside) earn(2); });
  bus.on('quests:changed', ({ taken }) => { if (taken.length) earn(4); });
}
