// The touch buttons (a touch screen only): throw (hold to keep throwing), the clan jutsu, the second jutsu, smoke and
// use under the right thumb, each with its cooldown, and a row of small ones at the top for the menu, chat, emotes,
// rally, a fortune and the pouch. The thumb stick on the left is input/pointer.ts's.

import { clanOf } from '../../../content/fourwinds.js';
import type { CommandName } from '../../../core/commands.js';
import type { Context } from '../../../core/context.js';
import { $, $$ } from '../../../core/dom.js';
import { MODE } from '../../../net/index.js';
import { uiArt } from '../../../ui/icons.js';
import type { CooldownKey } from '../../player/index.js';

const ICON: Record<string, string> = {
  menu: 'skill/JobAction/Repair.png', chat: 'skill/JobAction/Talk.png', emotes: 'Emote/emote1.png', rally: 'skill/Spell/Vision.png',
  fortune: 'items/Other/Clover.png', pouch: 'skill/ItemsWeapon/Money.png', throw: 'skill/ItemsWeapon/Shuriken.png',
  smoke: 'skill/Spell/Mist.png', use: 'skill/JobAction/Interact.png',
};
const JUTSU: Record<string, [string, string]> = { fire: ['Fireball', 'BookFire'], water: ['WaterCanon', 'Heal'], leaf: ['BookPlant', 'OrbPlant'], thunder: ['BookThunder', 'OrbLight'] };
const REPEAT_MS = 180;

export function installPad(ctx: Context): void {
  const { commands, store, game, render, bus } = ctx, me = store.state.player, pad = $('#pad');
  const run = (name: string) => { if (commands.has(name as CommandName)) (commands.run as (n: string) => void)(name); };
  let held: { id: number; timer: number } | null = null;

  const icons = () => {
    const [j, s] = JUTSU[clanOf(game, me.clan).element] ?? JUTSU['fire']!, second = (me.learnt & 4) !== 0;
    const src: Record<string, string> = { ...ICON, jutsu: `skill/Spell/${j}.png`, second: `skill/Spell/${second ? s : s.startsWith('Orb') ? 'OrbDisabled' : `${s}Disabled`}.png` };
    for (const b of $$<HTMLElement>('[data-act]', pad)) { const img = b.querySelector('img')!, want = uiArt(src[b.dataset['act']!] ?? ''); if (img.getAttribute('src') !== want) img.setAttribute('src', want); }
  };

  pad.addEventListener('pointerdown', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('[data-act]');
    if (!b) return;
    e.preventDefault();
    const act = b.dataset['act']!;
    run(act);
    b.classList.add('down');
    if (act === 'throw') held = { id: e.pointerId, timer: window.setInterval(() => run('throw'), REPEAT_MS) };
  });
  const up = (e: PointerEvent) => {
    for (const b of $$('.down', pad)) b.classList.remove('down');
    if (held && held.id === e.pointerId) { clearInterval(held.timer); held = null; }
  };
  addEventListener('pointerup', up);
  addEventListener('pointercancel', up);

  bus.on('player:joined', icons);
  bus.on('player:profile', icons);
  bus.on('ui:touch', icons);

  const keys: [string, CooldownKey][] = [['throw', 'throw'], ['jutsu', 'jutsu'], ['second', 'second'], ['smoke', 'smoke']];
  render.onFrame(65, (now) => {
    if (!me.joined || pad.offsetParent === null) return;
    pad.classList.toggle('spirit', me.mode === MODE.spirit);
    for (const [act, k] of keys) {
      const c = me.cooldowns[k], left = c.end - now, total = c.end - c.start, el = pad.querySelector<HTMLElement>(`[data-act="${act}"]`)!;
      el.style.setProperty('--cd', left > 0 && total > 0 ? String(Math.ceil((left / total) * 16) / 16) : '0');
    }
  });
}
