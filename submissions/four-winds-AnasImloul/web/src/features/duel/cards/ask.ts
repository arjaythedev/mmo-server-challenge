// A challenge for you: who (portrait, clan, rank), for how much, a fuse burning down to the answer's deadline,
// Accept (Y) and Decline (N). Also every word about your own duels: sent, lapsed, refused, started, won or lost.

import { clanOf } from '../../../content/fourwinds.js';
import type { Context } from '../../../core/context.js';
import { $, esc } from '../../../core/dom.js';
import { TICK_MS } from '../../../core/time.js';
import { rejectText } from '../../../content/rejects.js';
import type { RejectReason } from '../../../net/index.js';
import { portrait } from './pick.js';

const WHY: Partial<Record<RejectReason, string>> = {
  'not-now': 'A ninja is unavailable or this invitation has closed.',
  'too-far': 'Too far away: duels are fought face to face in the yard.',
  'no-ryo': 'Not enough ryo for that stake.',
  full: 'The yard is full; wait for a fight to end.',
  spirit: 'Spirits can\'t duel.',
  'bad-input': 'That stake or bet is not allowed.',
};

export function installAsk({ bus, store, commands, game, ui, render }: Context): void {
  const card = $('#duel-ask'), fuse = $('#duel-ask-time'), me = store.state.player, duel = store.state.duel, ninjas = store.state.ninjas;

  const show = (from: number, name: string, stake: number) => {
    const n = ninjas.all.get(from), clan = n ? n.flags.clan : 0;
    $('#duel-ask-name').textContent = name;
    $<HTMLImageElement>('#duel-ask-face').src = portrait(game, n?.look?.outfit, clan);
    card.style.setProperty('--clan', clanOf(game, clan).colour);
    $('#duel-ask-line').innerHTML = `${esc(clanOf(game, clan).name)} clan. ${stake > 0 ? `Stake: <span class="coin">${stake}</span> ryo each, winner takes all.` : 'For honour alone.'}`;
    card.hidden = false;
  };
  const hide = () => { card.hidden = true; };

  bus.on('duel:asked', ({ from, name, stake }) => show(from, name, stake));
  bus.on('duel:lapsed', ({ sent, reason }) => {
    if (!sent) hide();
    if (reason === 2) ui.notify.toast(sent ? 'They left. Your stake is back.' : 'The challenger left.');
    else if (sent) {
      const why = reason === 0 ? 'Challenge declined.' : reason === 1 ? 'Challenge cancelled.' : 'No answer.';
      ui.notify.toast(why + ' Your stake is back.');
    }
  });
  $('#duel-ask-yes').addEventListener('click', () => { hide(); commands.run('duel.answer', true); });
  $('#duel-ask-no').addEventListener('click', () => { hide(); commands.run('duel.answer', false); });

  addEventListener('keydown', (e) => {
    if (card.hidden || e.repeat || e.metaKey || e.ctrlKey) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    const k = e.key.toLowerCase();
    if (k === 'y' || k === 'n') { e.preventDefault(); hide(); commands.run('duel.answer', k === 'y'); }
  });

  render.onFrame(60, (now) => {
    if (card.hidden) return;
    const a = duel.asked;
    if (!a) { hide(); return; }
    fuse.style.transform = `scaleX(${Math.max(0, (a.until - now) / (game.duel.accept_ticks * TICK_MS)).toFixed(3)})`;
  });

  bus.on('duel:sent', ({ name, stake }) => ui.notify.toast(`You challenge <b>${esc(name)}</b>${stake > 0 ? ` for <b>${stake} ryo</b>` : ''}. Waiting for an answer...`));

  bus.on('duel:refused', ({ reason, what }) => {
    if (what === 'answer') hide();
    const message = what === 'bet' && reason === 'not-now' ? 'Betting closed or you already bet on this duel.' : WHY[reason];
    ui.notify.toast(message ?? rejectText(reason), 'bad');
  });

  bus.on('duel:started', ({ fight, mine }) => {
    if (mine) {
      hide();
      const foe = fight.a === me.id ? fight.bName : fight.aName;
      ui.notify.banner('DUEL!', `You vs ${esc(foe)}${fight.stake > 0 ? `, ${fight.stake * 2} ryo on the line` : ''}. Full HP · Neutral elements · No food.`, 'gold');
    } else {
      ui.notify.banner('DUEL!', `${esc(fight.aName)} vs ${esc(fight.bName)}${fight.stake > 0 ? ` for ${fight.stake} ryo` : ''}. Place your bets!`, 'region');
    }
  });

  bus.on('duel:ended', ({ fight, winner, winnerName, mine, won, lost }) => {
    if (mine) {
      if (winner === 0) ui.notify.banner('Draw', fight.stake > 0 ? `Your ${fight.stake} ryo stake is back.` : 'Honour is even.', 'region');
      else if (winner === me.id) ui.notify.banner('Victory!', won > 0 ? `You won the duel and ${won} ryo` : 'You won the duel', 'gold');
      else ui.notify.banner('Defeated', `${esc(winnerName)} won the duel${lost > 0 ? `. ${lost} ryo lost.` : ''}`, 'alpha');
      return;
    }
    const head = winner ? `<b>${esc(winnerName)}</b> wins the duel!` : 'The duel ends in a draw.';
    if (fight.bet) ui.notify.toast(won > 0 ? `${head} Your bet pays <b>${won} ryo</b>.` : `${head} Your ${lost} ryo bet is lost.`, won > 0 ? 'gold' : 'bad');
    else ui.notify.toast(head);
  });
}
