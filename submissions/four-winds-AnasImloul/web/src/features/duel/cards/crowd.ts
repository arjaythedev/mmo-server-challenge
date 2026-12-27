// The crowd's card for a duel nearby: both fighters in their clans' colours, the pools on each side as a tug bar,
// chips to pick a bet and a button per side while betting is open, then your bet, and the result.

import { relativeTo } from '../../../core/assets.js';
import { clanOf } from '../../../content/fourwinds.js';
import type { Context } from '../../../core/context.js';
import { $, replay } from '../../../core/dom.js';
import { TICK_MS } from '../../../core/time.js';
import type { Fight } from '../model.js';

const own = relativeTo(import.meta.url), CHIPS = [10, 25, 50, 100, 250, 500], RESULT_MS = 4000;

export function installCrowd({ bus, store, commands, game, render }: Context): void {
  const card = $('#duel-crowd'), me = store.state.player, duel = store.state.duel;
  const chips = $('#duel-crowd-chips'), ba = $<HTMLButtonElement>('#duel-crowd-ba'), bb = $<HTMLButtonElement>('#duel-crowd-bb');
  const betting = $('#duel-crowd-bet'), mine = $('#duel-crowd-mine'), line = $('#duel-crowd-line'), fuse = $('#duel-crowd-time');
  $<HTMLImageElement>('#duel-crowd-sword').src = own.url('../art/katana.png');
  let shown: Fight | null = null, amount = 0, hideAt = 0;

  const colour = (id: number) => { const c = commands.run('ninjas.clan', id); return c === null || c === undefined ? '#ffe9a0' : clanOf(game, c).colour; };

  const pickChip = (v: number) => {
    amount = Math.min(v, game.duel.max_bet, me.ryo);
    for (const b of chips.children) b.classList.toggle('on', Number((b as HTMLElement).dataset.v) === v);
  };

  const odds = (f: Fight) => {
    const pool = f.onA + f.onB;
    $('#duel-crowd-oa').style.flexGrow = String(pool ? f.onA / pool : 0.5);
    $('#duel-crowd-ob').style.flexGrow = String(pool ? f.onB / pool : 0.5);
    $('#duel-crowd-pa').textContent = `${f.onA} ryo${pool && f.onA ? ` (x${(pool / f.onA).toFixed(1)})` : ''}`;
    $('#duel-crowd-pb').textContent = `${f.onB} ryo${pool && f.onB ? ` (x${(pool / f.onB).toFixed(1)})` : ''}`;
  };

  const show = (f: Fight) => {
    shown = f;
    hideAt = 0;
    card.classList.remove('won');
    const a = $('#duel-crowd-a'), b = $('#duel-crowd-b');
    a.textContent = f.aName;
    b.textContent = f.bName;
    a.style.setProperty('--c', colour(f.a));
    b.style.setProperty('--c', colour(f.b));
    $('#duel-crowd-oa').style.setProperty('--c', colour(f.a));
    $('#duel-crowd-ob').style.setProperty('--c', colour(f.b));
    ba.textContent = `Bet on ${f.aName}`;
    bb.textContent = `Bet on ${f.bName}`;
    line.textContent = f.stake > 0 ? `Fighting for ${f.stake * 2} ryo` : 'Fighting for honour';
    chips.innerHTML = CHIPS.filter((c) => c <= game.duel.max_bet).map((c) => `<button class="wbtn" type="button" data-v="${c}">${c}</button>`).join('');
    pickChip(Math.min(25, game.duel.max_bet));
    mine.textContent = '';
    betting.hidden = false;
    odds(f);
    card.hidden = false;
  };

  chips.addEventListener('click', (e) => { const v = (e.target as HTMLElement).closest<HTMLElement>('[data-v]')?.dataset.v; if (v) pickChip(Number(v)); });
  const bet = (side: 'a' | 'b') => {
    const f = shown;
    if (!f || amount <= 0) { if (amount <= 0) mine.textContent = 'You have no ryo to bet.'; return; }
    commands.run('duel.bet', f.id, side === 'a' ? f.a : f.b, amount);
  };
  ba.addEventListener('click', () => bet('a'));
  bb.addEventListener('click', () => bet('b'));

  bus.on('duel:started', ({ fight, mine: own }) => { if (!own) show(fight); });
  bus.on('duel:bets', ({ fight }) => { if (shown && fight.id === shown.id) odds(fight); });
  bus.on('duel:bet', ({ fight, on, amount: a }) => {
    if (!shown || fight.id !== shown.id) return;
    betting.hidden = true;
    mine.textContent = `Your bet: ${a} ryo on ${on === fight.a ? fight.aName : fight.bName}`;
  });
  bus.on('duel:refused', ({ what }) => { if (what === 'bet' && shown && !shown.bet && performance.now() < shown.betsClose) betting.hidden = false; });
  bus.on('duel:ended', ({ fight, winner, winnerName }) => {
    if (!shown || fight.id !== shown.id) return;
    betting.hidden = true;
    line.textContent = winner ? `${winnerName} wins!` : 'A draw: every bet goes back';
    replay(card, 'won');
    hideAt = performance.now() + RESULT_MS;
  });

  render.onFrame(61, (now) => {
    const f = shown;
    if (!f || card.hidden) return;
    if (hideAt && now > hideAt) { card.hidden = true; shown = null; return; }
    if (!hideAt && !duel.fights.has(f.id)) { card.hidden = true; shown = null; return; }
    const left = f.betsClose - now;
    if (!betting.hidden && left <= 0) { betting.hidden = true; if (!f.bet) mine.textContent = 'Betting is closed'; }
    if (!betting.hidden) fuse.style.transform = `scaleX(${Math.max(0, left / (game.duel.bet_ticks * TICK_MS)).toFixed(3)})`;
  });
}
