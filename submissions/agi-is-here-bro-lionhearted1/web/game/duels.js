// Typing duels: challenge from a profile card, accept from the VS screen, race in the art's DuelUI.
// The server picks the passage, relays progress and decides the winner.
import { showTutorial, tutorialSeen } from '../render/tutorial.js';
import { DuelUI } from '../render/duel.js';
import { REASON } from './net.js';
import { sfx } from '../render/sfx.js';
import { duelLp } from './duellp.js';

const closeModals = () => document.querySelectorAll('.ui-back').forEach(b => b.click());
const usd = k => `$${(k * 1000).toLocaleString()}`;

export class Duels {
  constructor(app) {
    this.app = app; this.ui = new DuelUI({ game: app.game }); this.live = null; this.sentAt = 0;
    this.ui.addEventListener('progress', e => { this.crowdTypo(e.detail.errors); this.progress(e.detail.chars); });
  }
  get active() { return !!this.live; }

  /** My LP at stake against an opponent with `oppRp` LP: { win, lose }. */
  lp(oppRp) { return duelLp(this.app.co.rp || 0, oppRp || 0, this.app.cfg.rewards.duel); }

  /** Pick a cash stake ($1K units): 0 up to your cash and the duel's max_stake. Resolves null on cancel. */
  async askStake(title, note = '') {
    const max = Math.min(this.app.co.cash || 0, this.app.cfg.rewards.duel.max_stake);
    let input;
    const html = `${note ? `<div class="ui-small" style="margin-bottom:6px">${note}</div>` : ''}<div class="ui-small">Your bet in $K (0 to ${max}K${max < this.app.cfg.rewards.duel.max_stake ? ', your cash' : ''}). The winner takes both bets.</div>
      <input class="sc-name" type="number" min="0" max="${max}" step="1" value="${Math.min(10, max)}" style="width:140px;margin:6px 0">
      <div style="display:flex;gap:4px">${[0, 10, 25, 50, 100].map(p => `<button class="ui-btn" data-pct="${p}">${p ? (p === 100 ? 'MAX' : p + '%') : 'NONE'}</button>`).join('')}</div>`;
    const v = await this.app.ui.modal({ title, html, cancelValue: null, buttons: [{ label: 'CANCEL', kind: 'ghost', value: null }, { label: 'BET', kind: 'gold', value: 'ok' }],
      onMount: back => { input = back.querySelector('input'); input.focus(); input.addEventListener('keydown', e => e.stopPropagation());
        back.querySelectorAll('[data-pct]').forEach(b => b.onclick = e => { e.preventDefault(); input.value = Math.floor(max * +b.dataset.pct / 100); }); } });
    if (v !== 'ok') return null;
    return Math.max(0, Math.min(max, Math.floor(+input.value || 0)));
  }

  async challenge(opp) {
    if (this.live || this.app.busy()) return this.app.ui.toast('Finish what you are doing first', 'bad');
    if (!tutorialSeen('duel')) await showTutorial(this.app.ui, 'duel');
    const stake = await this.askStake(`BET ON YOUR DUEL VS ${opp.name.toUpperCase()}`);
    if (stake === null) return;
    this.waitingFor = opp.id; this.oppName = opp.name; this.oppRp = opp.rp || 0;
    this.app.net.duelInvite(opp.id, stake);
    const v = await this.app.ui.versus({ me: this.app.myProfile(), opp, title: 'CHALLENGE SENT', waiting: true, stakes: `You bet ${usd(stake)}.`, lp: this.lp(opp.rp) });
    if (v === 'decline' && !this.live) this.waitingFor = null;
  }

  async offer(o) {
    if (this.live || this.app.busy()) return this.app.net.duelAnswer(o.from, false);
    const opp = this.app.profileFor(o.from, { name: o.name, rank: o.rank, rp: o.rp }); this.oppName = o.name; this.oppRp = o.rp;
    const expire = setTimeout(closeModals, this.app.cfg.duel.invite_ticks * 50);
    const v = await this.app.ui.versus({ me: this.app.myProfile(), opp, title: `${o.name.toUpperCase()} CHALLENGES YOU`, stakes: `They bet ${usd(o.stake)}.`, lp: this.lp(o.rp) });
    if (v !== 'accept' || this.live) { clearTimeout(expire); if (!this.live) this.app.net.duelAnswer(o.from, false); return; }
    const stake = await this.askStake('YOUR BET', `${o.name} bet ${usd(o.stake)}. Win and you take both bets.`);
    clearTimeout(expire);
    if (!this.live) this.app.net.duelAnswer(o.from, stake !== null, stake || 0);
  }

  /** Both bets are in: each player confirms or backs out; the duel starts only when both confirm. */
  async terms(t) {
    closeModals();
    this.waitingFor = t.opp;
    const name = this.oppName || this.app.nameOf(t.opp), pot = t.mine + t.theirs, lp = this.lp(this.oppRp);
    const expire = setTimeout(closeModals, this.app.cfg.duel.invite_ticks * 50);
    const html = `<div style="text-align:center;font:16px KenneyMini;line-height:22px">
      <div>YOU BET <b style="color:#fdbe53">${usd(t.mine)}</b></div><div>${name.toUpperCase()} BETS <b style="color:#fdbe53">${usd(t.theirs)}</b></div>
      <div style="margin-top:6px">WINNER TAKES <b style="color:#63c74d">${usd(pot)}</b></div>
      ${lp.win || lp.lose ? `<div style="margin-top:6px">LP: WIN <b style="color:#63c74d">+${lp.win}</b> / LOSE <b style="color:#ff706d">-${lp.lose}</b></div>` : ''}</div>
      <div class="ui-small" style="text-align:center;margin-top:6px">At Demo Day the pot can be multiplied. Nothing is charged until you both confirm.</div>`;
    const v = await this.app.ui.modal({ title: 'CONFIRM THE BETS', html, cancelValue: 'out',
      buttons: [{ label: 'BACK OUT', kind: 'ghost', value: 'out' }, { label: 'CONFIRM', kind: 'gold', value: 'ok' }] });
    clearTimeout(expire);
    if (this.live) return;
    this.app.net.duelConfirm(v === 'ok');
    if (v === 'ok') this.app.ui.toast(`Waiting for ${name} to confirm...`, 'info');
    else this.waitingFor = null;
  }

  declined(d) {
    if (d.reason === 9 && d.id !== this.waitingFor) return this.app.ui.toast('That bet is more than your cash', 'bad');
    if (d.id !== this.waitingFor) return;
    this.waitingFor = null; closeModals();
    const why = { 5: 'backed out', 1: 'is busy right now', 2: 'is too far away', 4: 'did not answer in time', 6: 'left', 9: 'could not cover the bet' }[d.reason] || `could not duel (${REASON[d.reason]})`;
    this.app.ui.toast(`${this.app.nameOf(d.id)} ${why}`, 'bad');
  }

  start(s) {
    closeModals();
    this.waitingFor = null;
    this.live = { opp: s, chars: 0, oppChars: 0, errors: 0, ahead: null, half: false };
    sfx.play('crowd_cheer'); sfx.loopStart('crowd_cheer', 0.18);
    this.app.minigameOpened('DuelScene');
    const me = this.app.myProfile();
    this.ui.start({ me: { name: me.name, rank: me.rank, p: me.p }, opp: { name: s.name, rank: s.rank, p: this.app.lookOf(s.opp) }, text: s.text, lp: this.lp(s.rp) });
    if (this.app.emotes) this.app.emotes.el.style.display = '';          // clickable during the race (its keys stay off: they type)
  }

  progress(chars) {
    if (!this.live) return;
    this.live.chars = chars; this.crowdLead();
    const now = performance.now(), done = chars >= this.ui.text.length;
    if (!done && now - this.sentAt < 250) { clearTimeout(this.later); this.later = setTimeout(() => this.progress(this.live?.chars ?? 0), 260); return; }
    this.sentAt = now;
    this.app.net.duelProgress(chars);
  }

  opponent(o) { if (this.live) { this.live.oppChars = o.chars; this.ui.setOpponent(o.chars, o.wpm); this.crowdLead(); } }

  /** The crowd: shocked on a typo or on falling behind, a cheer on taking the lead and halfway while ahead. */
  crowdTypo(errors) { const l = this.live; if (l && errors > l.errors) sfx.play('crowd_shocked', { gap: 2500 }); if (l) l.errors = errors; }
  crowdLead() {
    const l = this.live; if (!l) return;
    const ahead = l.chars > l.oppChars ? true : l.chars < l.oppChars ? false : l.ahead;
    if (ahead && l.ahead === false) sfx.play('crowd_yeah', { gap: 4500 });
    if (ahead === false && l.ahead === true) sfx.play('crowd_shocked', { gap: 4500 });
    l.ahead = ahead;
    if (!l.half && ahead && l.chars * 2 >= this.ui.text.length) { l.half = true; sfx.play('crowd_yeah'); }
  }

  async end(e) {
    if (!this.live) return;
    const opp = this.live.opp, won = e.result === 1;
    clearTimeout(this.later);
    if (!this.ui.finished) this.ui.end(won ? 0 : 1);
    sfx.loopStop(1.5);
    sfx.play(won ? 'crowd_yeah' : e.result === 2 ? 'crowd_shocked' : 'crowd_boo', { gap: 0 });
    this.live = null;
    await new Promise(r => setTimeout(r, 1800));
    const me = this.app.myProfile();
    const how = ['', ' (time ran out)', won ? ' (they forfeited)' : ' (you forfeited)'][e.reason];
    await this.app.ui.result({
      outcome: e.result === 2 ? 'draw' : won ? 'win' : 'lose', subtitle: `Typing duel vs ${opp.name}${how}`,
      players: [{ name: me.name, p: me.p, rank: me.rank, winner: won }, { name: opp.name, p: this.app.lookOf(opp.opp), rank: opp.rank, winner: e.result === 0 }],
      stats: [{ label: 'WPM', value: e.wpm }, ...(e.mult ? [{ label: 'DEMO DAY', value: `${e.mult}x` }] : [])],
      rewards: [{ icon: 'rp', text: `${e.lp >= 0 ? '+' : ''}${e.lp} LP`, good: e.lp >= 0 }, ...(e.cash ? [{ icon: 'cash', text: `${e.cash > 0 ? '+' : '-'}${usd(Math.abs(e.cash))}`, good: e.cash > 0 }] : [])],
      buttons: [{ label: 'BACK TO CITY', kind: 'ok', value: 'back' }],
    });
    this.ui.close();
    this.app.minigameClosed();
  }

  quit() { if (this.live) this.app.net.duelQuit(); }
}
