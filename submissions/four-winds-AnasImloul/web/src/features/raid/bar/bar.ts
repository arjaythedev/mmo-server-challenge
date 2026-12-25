// The raid bar follows server state and the player's confirmed strikes.

import type { Context } from '../../../core/context.js';
import { maybe } from '../../../core/dom.js';
import { installDanger } from '../danger.js';
import { mmss } from '../../../core/time.js';
import { bossFace, bossName, villageOf } from '../art.js';

const LINGER_MS = 6000;

export function installBar(ctx: Context): void {
  const { bus, store, render, game } = ctx, r = store.state.raid, me = store.state.player;
  const el = maybe('#raid-bar'), face = maybe<HTMLImageElement>('#raid-face'), name = maybe('#raid-name'), where = maybe('#raid-where');
  const fill = maybe('#raid-fill'), lag = maybe('#raid-lag'), pct = maybe('#raid-pct'), sub = maybe('#raid-sub');
  if (!el || !face || !name || !where || !fill || !lag || !pct || !sub) return;
  installDanger(ctx, el);
  let shownHp = -1, shownText = '', endedAt = 0, boss = -1;

  const hpNow = (): number => store.state.mobs.all.get(r.oni)?.hpPct ?? r.hpPct;

  const setHp = (hp: number) => {
    if (hp === shownHp) return;
    shownHp = hp;
    fill.style.width = `${hp}%`;
    lag.style.width = `${hp}%`;
    pct.textContent = `${hp}%`;
  };

  const setText = (now: number) => {
    const v = villageOf(game, r.clan), mine = r.clan === me.clan && me.joined;
    let line: string;
    if (r.state === 'coming') line = `Guard the shrine <b>March in ${mmss(Math.max(0, r.startsAt - now))}</b>`;
    else if (r.state === 'marching') line = r.struck ? '<b>Strike confirmed</b><span>Finish the oni!</span>' : '<span>Defend the shrine</span><b>Hit to share loot</b>';
    else if (r.state === 'fallen') line = r.struck ? `<b>Oni defeated</b> ${game.oni.chest_scrolls} scrolls + ryo share` : 'Oni defeated · Village saved';
    else line = 'The oni reached the shrine';
    const key = `${r.state}|${r.clan}|${mine}|${line}`;
    if (key === shownText) return;
    shownText = key;
    where.textContent = mine ? 'Your village' : v.name + ' Village';
    where.classList.toggle('raid-mine', mine && (r.state === 'coming' || r.state === 'marching'));
    el.classList.toggle('raid-credit', r.struck && r.state !== 'reached');
    sub.innerHTML = line;
    el.classList.toggle('raid-coming', r.state === 'coming');
    el.classList.toggle('raid-won', r.state === 'fallen');
    el.classList.toggle('raid-lost', r.state === 'reached');
  };

  bus.on('raid:changed', () => {
    if (r.boss !== boss) { boss = r.boss; face.src = bossFace(game, boss); name.textContent = bossName(game, boss); }
    endedAt = r.state === 'fallen' || r.state === 'reached' ? performance.now() : 0;
    if (r.state === 'coming') shownHp = -1;
    if (r.state === 'fallen') setHp(0);
  });

  render.onFrame(36, (now) => {
    const on = r.state === 'coming' || r.state === 'marching' || (endedAt > 0 && now - endedAt < LINGER_MS);
    if (!on || !me.joined) { if (!el.hidden) el.hidden = true; return; }
    if (el.hidden) { el.hidden = false; shownText = ''; }
    if (r.state !== 'fallen') setHp(r.state === 'coming' ? 100 : hpNow());
    setText(now);
  });
}
