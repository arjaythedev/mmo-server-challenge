// Challenging: in the Hidden Village's duel yard, the interact key on the nearest ninja in reach opens the stake
// picker (a slider and quick chips, up to the table's limit and your ryo). F again (or Challenge) sends it.

import type { Point } from '../../../content/data.js';
import { clanOf, spriteName, type Game } from '../../../content/fourwinds.js';
import type { Context } from '../../../core/context.js';
import { $, esc } from '../../../core/dom.js';
import { ORDER } from '../../../core/interactions.js';
import { MODE } from '../../../net/index.js';
import { charName, faceArt } from '../../../render/sprites.js';
import { ninjaAt } from '../../ninjas/index.js';

const CHIPS = [0, 10, 25, 50, 100, 250, 500];

/** A ninja's portrait, from the outfit they wear (or their clan's look). */
export function portrait(game: Game, outfit: number | undefined, clan: number): string {
  const o = outfit !== undefined ? game.outfits[outfit] : undefined;
  return faceArt(charName(spriteName(o?.sprite ?? clanOf(game, clan).sprite)));
}

export function installPick({ store, interactions, commands, game, ui, bus }: Context): void {
  const me = store.state.player, ninjas = store.state.ninjas, duel = store.state.duel;
  const form = $<HTMLFormElement>('#duel-pick'), range = $<HTMLInputElement>('#duel-pick-range'), amount = $('#duel-pick-amount'), chips = $('#duel-pick-chips');
  const yard = game.places.hidden.duel_yard;
  let target = 0;

  const most = () => Math.max(0, Math.min(game.duel.max_bet, me.ryo, 65535));
  const set = (v: number) => { const s = Math.max(0, Math.min(most(), Math.round(v))); range.value = String(s); amount.textContent = String(s); };

  /** You, when you can challenge: standing, in the yard, not already fighting or waiting. */
  const here = (now: number): Point | null => {
    if (!me.joined || me.mode === MODE.hidden || me.mode === MODE.spirit || me.mode === MODE.duel || duel.mine || duel.sent || duel.asked) return null;
    const self = ninjas.all.get(me.id), at = self ? ninjaAt(self, now) : null;
    return at && Math.hypot(at[0] - yard[0], at[1] - yard[1]) <= game.places.near ? at : null;
  };

  const nearest = (now: number) => {
    const at = here(now);
    if (!at) return null;
    let best: { id: number; name: string; d: number } | null = null;
    for (const n of ninjas.all.values()) {
      if (n.id === me.id || n.flags.mode === MODE.spirit || n.flags.mode === MODE.duel || n.flags.mode === MODE.hidden) continue;
      const p = ninjaAt(n, now), d = Math.hypot(p[0] - at[0], p[1] - at[1]);
      if (Math.hypot(p[0] - yard[0], p[1] - yard[1]) > game.places.near) continue;
      if (d <= game.duel.reach && (!best || d < best.d)) best = { id: n.id, name: n.name || 'a ninja', d };
    }
    return best;
  };

  const close = () => { form.hidden = true; target = 0; };

  const open = (id: number, name: string) => {
    const n = ninjas.all.get(id);
    target = id;
    $('#duel-pick-name').textContent = name;
    const clan = n ? n.flags.clan : 0;
    form.style.setProperty('--clan', clanOf(game, clan).colour);
    $('#duel-pick-clan').textContent = `${clanOf(game, clan).name} clan${n?.look && n.look.rank > 0 ? `, ${game.ranks[n.look.rank]?.name ?? ''}` : ''}`;
    $<HTMLImageElement>('#duel-pick-face').src = portrait(game, n?.look?.outfit, clan);
    range.max = String(most());
    range.step = '1';
    chips.innerHTML = CHIPS.filter((c) => c <= most()).concat(most() > 0 && !CHIPS.includes(most()) ? [most()] : [])
      .map((c) => `<button class="wbtn" type="button" data-v="${c}">${c === 0 ? 'For honour' : c === most() ? `All ${c}` : c}</button>`).join('');
    set(Math.min(most(), Number(range.value) || 0));
    form.hidden = false;
    bus.emit('duel:picking');
  };

  const send = () => {
    if (!target) return;
    const stake = Number(range.value) || 0, id = target;
    close();
    commands.run('duel.challenge', id, stake);
  };

  range.addEventListener('input', () => set(Number(range.value)));
  chips.addEventListener('click', (e) => { const v = (e.target as HTMLElement).closest<HTMLElement>('[data-v]')?.dataset.v; if (v !== undefined) set(Number(v)); });
  form.addEventListener('submit', (e) => { e.preventDefault(); send(); });
  $('#duel-pick-cancel').addEventListener('click', close);
  form.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } });

  interactions.add({
    order: ORDER.duel,
    prompt(now) {
      if (!form.hidden) return { html: `${ui.ctl('F', 'Tap')} Send the challenge` };
      const n = nearest(now);
      return n ? { html: `${ui.ctl('F', 'Tap')} Challenge <b>${esc(n.name)}</b> to a duel` } : null;
    },
    use(now) {
      if (!form.hidden) { send(); return true; }
      const n = nearest(now);
      if (!n) return false;
      open(n.id, n.name);
      return true;
    },
  });

  /** Walking out of the yard or getting into a fight puts the picker away. */
  bus.on('me:moved', () => { if (!form.hidden && !here(performance.now())) close(); });
  bus.on('duel:asked', close);
  bus.on('ui:opened', () => { if (!form.hidden) close(); });
}
