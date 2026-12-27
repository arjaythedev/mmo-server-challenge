// The chips under your purse: what is on you right now, each with its time left. Being a spirit, hidden in smoke,
// in a duel, wanted (a bounty on your head), on a KO streak, and the food that works for a while (the server doesn't
// say, so a food you had one fewer of after a profile is one you ate).

import type { Context } from '../../../core/context.js';
import { esc } from '../../../core/dom.js';
import { TICK_MS } from '../../../core/time.js';
import { MODE } from '../../../net/index.js';
import { itemIcon, uiArt } from '../../../ui/icons.js';

interface Buff { food: number; until: number }

const secs = (ms: number): string => `${Math.max(0, Math.ceil(ms / 1000))}s`;
const img = (src: string): string => `<img class="px" src="${src}" alt="">`;

export class Chips {
  private buffs: Buff[] = [];
  private food: number[] | null = null;
  private html = '';

  constructor(private readonly ctx: Context, private readonly el: HTMLElement) {
    const { bus, store, game } = ctx, me = store.state.player;
    bus.on('player:profile', ({ first }) => {
      const now = performance.now();
      if (!first && this.food) {
        me.food.forEach((n, i) => {
          const f = game.food[i], lasts = f?.haste_ticks ?? f?.regen_ticks ?? 0;
          if (n < this.food![i]! && lasts) this.buffs = [...this.buffs.filter((b) => b.food !== i), { food: i, until: now + lasts * TICK_MS }];
        });
      }
      this.food = [...me.food];
    });
    bus.on('player:spirit', () => { this.buffs = []; });
  }

  draw(now: number): void {
    const { store, game } = this.ctx, me = store.state.player, look = me.look, out: string[] = [];
    if (me.mode === MODE.spirit) out.push(`<span class="chip vt-chip spirit" data-tip="<h4>Spirit</h4><p>Knocked out. You drift until you take form again, back at full health.</p>">${img(uiArt('skill/Spell/Necromancy.png'))}Spirit ${secs(me.spiritUntil - now)}</span>`);
    if (me.mode === MODE.hidden) out.push(`<span class="chip vt-chip" data-tip="<h4>Hidden</h4><p>Other clans can't see you. Throwing or casting shows you again.</p>">${img(uiArt('skill/Spell/Mist.png'))}Hidden ${secs(me.hiddenUntil - now)}</span>`);
    if (me.mode === MODE.duel) out.push(`<span class="chip vt-chip bad" data-tip="<h4>Duel</h4><p>Stay inside the ring. Food effects are suspended and elemental damage is neutral.</p>">${img(uiArt('skill/Spell/Counter.png'))}Duel</span>`);
    if (look?.wanted) out.push(`<span class="chip vt-chip bad" data-tip="<h4>Wanted</h4><p>Whoever knocks you out takes this bounty. Keep your streak going to raise it, or hide.</p>">${img(uiArt('items/Treasure/GoldCoin.png'))}Wanted ${look.bounty.toLocaleString('en')}</span>`);
    else if (me.streak >= 2) out.push(`<span class="chip vt-chip" data-tip="<h4>KO streak</h4><p>At ${game.combat.bounty.streak} KOs in a row a bounty goes up on your head.</p>">${img(uiArt('skill/Spell/AttackUpgrade.png'))}Streak ${me.streak}</span>`);
    this.buffs = this.buffs.filter((b) => b.until > now);
    for (const b of this.buffs) {
      if (me.mode === MODE.duel) break;
      const f = game.food[b.food];
      if (!f) continue;
      const what = f.haste ? 'Quick hands' : 'Mending';
      out.push(`<span class="chip vt-chip good" data-tip="<h4>${esc(f.name)}</h4><p>${f.haste ? 'Your cooldowns run faster.' : `You heal ${f.regen_per_sec ?? 0} a second.`}</p>">${itemIcon(f.icon, 12, 'zt')}${what} ${secs(b.until - now)}</span>`);
    }
    const html = out.join('');
    if (html !== this.html) { this.html = html; this.el.innerHTML = html; }
  }
}
