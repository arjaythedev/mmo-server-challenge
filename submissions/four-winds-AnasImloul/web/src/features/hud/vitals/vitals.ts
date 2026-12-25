// You, top left: your face in your clan's colour, your name and rank (a crown for a Kage), your hearts with the hit
// drain and the heal glow, your ryo rolling up or down, your scrolls, the merit to your next rank, and chips for what
// is on you (spirit, smoke, a duel, a bounty on your head, food you ate).

import { clanOf, nextRank, rankName, spriteName } from '../../../content/fourwinds.js';
import type { Context } from '../../../core/context.js';
import { $, esc, replay } from '../../../core/dom.js';
import { MODE } from '../../../net/index.js';
import { charName, faceArt } from '../../../render/sprites.js';
import { Chips } from './chips.js';

const HEART_HP = 20, QUARTER = HEART_HP / 4;

export function installVitals(ctx: Context): void {
  const { bus, store, game, render } = ctx, me = store.state.player;
  const card = $('#vt'), portrait = $<HTMLImageElement>('#vt-portrait'), hearts = $('#vt-hearts'), fill = $('#vt-fill'), ghost = $('#vt-ghost');
  const ryoEl = $('#vt-ryo'), chips = new Chips(ctx, $('#vt-chips'));
  let shownRyo = 0, ghostHp = 100, ghostAt = 0, lastHp = -1, face = '';

  const faceFor = (): string => {
    if (me.mode === MODE.spirit) return 'Spirit';
    const outfit = game.outfits[me.outfit] ?? game.outfits[me.clan & 3];
    return charName(spriteName(outfit?.sprite ?? clanOf(game, me.clan).sprite));
  };
  portrait.addEventListener('error', () => { const fallback = faceArt(spriteName(clanOf(game, me.clan).sprite)); if (portrait.src !== fallback) portrait.src = fallback; });

  const who = () => {
    const clan = clanOf(game, me.clan), kage = me.rank >= 3;
    card.className = `vt clan${me.clan & 3}${me.mode === MODE.spirit ? ' spirit' : ''}${me.mode === MODE.hidden ? ' hidden' : ''}${kage ? ' kage' : ''}`;
    $('#vt-name').textContent = me.name;
    $('#vt-title').innerHTML = `${esc(clan.name)} ${esc(rankName(game, me.rank))}`;
    $('#vt-crown').hidden = !kage;
    const f = faceFor();
    if (f !== face) { face = f; portrait.src = faceArt(f); }
    const next = nextRank(game, me.merit), text = $('#vt-merit-text'), bar = $('#vt-merit-bar');
    if (next) {
      const from = game.ranks[next.rank.id - 1]?.merit ?? 0, span = Math.max(1, next.rank.merit! - from);
      text.innerHTML = `${esc(next.rank.name)} in <b>${next.need}</b> merit`;
      bar.style.setProperty('--w', `${Math.min(100, ((me.merit - from) / span) * 100).toFixed(1)}%`);
    } else {
      text.innerHTML = kage ? 'Kage of your clan this season' : 'Top merit in your clan crowns the Kage';
      bar.style.setProperty('--w', '100%');
    }
    $('#vt-merit').dataset['tip'] = `<h4>Merit ${me.merit}</h4><p>From KOs, shrines, quests and raids. Genin, Chunin at 20, Jonin at 100; the season's top Jonin of each clan is its Kage.</p>`;
  };

  const heartsOf = () => {
    const n = Math.max(1, Math.ceil(me.hpMax / HEART_HP)), hp = me.mode === MODE.spirit ? 0 : me.hp;
    let html = '';
    for (let i = 0; i < n; i++) html += `<i class="heart q${Math.max(0, Math.min(4, Math.ceil((hp - i * HEART_HP) / QUARTER)))}"></i>`;
    hearts.innerHTML = html;
    hearts.dataset['tip'] = `<h4>${hp} / ${me.hpMax}</h4><p>A heart is ${HEART_HP}. You heal after a while out of a fight; onigiri and honey heal too. At none you're a spirit for a while.</p>`;
    fill.style.setProperty('--w', `${(hp / Math.max(1, me.hpMax)) * 100}%`);
    const now = performance.now();
    if (lastHp >= 0 && hp < lastHp) { replay(hearts, 'hit'); ghostAt = now + 450; }
    if (lastHp >= 0 && hp > lastHp && me.mode !== MODE.spirit) { replay(hearts, 'heal'); ghostHp = hp; }
    if (hp > ghostHp) ghostHp = hp;
    lastHp = hp;
  };

  const purse = () => {
    $('#vt-scrolls').textContent = String(me.scrolls);
    if (shownRyo === me.ryo) ryoEl.textContent = shownRyo.toLocaleString('en');
  };

  const delta = (n: number, cls: string, el: HTMLElement) => {
    const d = document.createElement('b');
    d.className = 'vt-delta';
    d.classList.add(cls);
    d.textContent = `${n > 0 ? '+' : ''}${n}`;
    el.append(d);
    setTimeout(() => d.remove(), 1200);
  };

  const all = () => { who(); heartsOf(); purse(); chips.draw(performance.now()); };
  bus.on('player:joined', () => { shownRyo = me.ryo; all(); });
  bus.on('player:profile', ({ first }) => { if (first) shownRyo = me.ryo; all(); });
  bus.on('player:vitals', () => { who(); heartsOf(); chips.draw(performance.now()); });
  bus.on('player:ryo', ({ delta: d }) => delta(d, d > 0 ? 'up' : 'down', $('.vt-purse')));
  bus.on('player:scrolls', ({ delta: d }) => { if (d) { delta(d, 'up', $('.vt-purse')); replay($('#vt-scrolls'), 'pop'); } });
  bus.on('player:rank', () => replay(card, 'ranked'));
  bus.on('net:look', ({ id }) => { if (id === me.id) chips.draw(performance.now()); });

  let lastChips = 0;
  render.onFrame(50, (now) => {
    if (!me.joined) return;
    if (shownRyo !== me.ryo) {
      const step = Math.max(1, Math.ceil(Math.abs(me.ryo - shownRyo) / 12));
      shownRyo += Math.sign(me.ryo - shownRyo) * Math.min(step, Math.abs(me.ryo - shownRyo));
      ryoEl.textContent = shownRyo.toLocaleString('en');
      ryoEl.classList.toggle('rolling', shownRyo !== me.ryo);
    }
    const hp = me.mode === MODE.spirit ? 0 : me.hp;
    if (ghostHp > hp && now > ghostAt) ghostHp = Math.max(hp, ghostHp - Math.max(0.5, (ghostHp - hp) * 0.08));
    ghost.style.setProperty('--w', `${(ghostHp / Math.max(1, me.hpMax)) * 100}%`);
    if (now - lastChips > 250) { lastChips = now; chips.draw(now); }
  });
}
