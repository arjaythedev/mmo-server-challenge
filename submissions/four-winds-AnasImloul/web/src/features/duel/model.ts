// Duels, as rules: a challenge you sent (and how long it stands), one you got, the fights near you with the crowd's
// bets, and how a fight ends for you: your stake doubled, your bet paid by the pool, or everything back on a draw
// (crates/server worker/combat.rs settle_fight). This feature is the one writer of store.state.duel.

import type { Context } from '../../core/context.js';
import { TICK_MS } from '../../core/time.js';
import type { RejectReason } from '../../net/index.js';

export interface Fight {
  id: number; a: number; b: number; stake: number;
  aName: string; bName: string;
  /** When it started (ms) and when betting closes. */
  started: number; betsClose: number;
  onA: number; onB: number;
  /** Your bet on it, if any. */
  bet: { on: number; amount: number } | null;
  /** Its end was heard (the crowd's copy can come too). */
  over?: boolean;
}

export interface DuelState {
  /** A challenge waiting for your answer. */
  asked: { from: number; name: string; stake: number; until: number } | null;
  /** The challenge you sent, while it stands. */
  sent: { to: number; name: string; stake: number; until: number } | null;
  /** Fights you're in or watching, by id. */
  fights: Map<number, Fight>;
  /** The fight you're in, 0 when none. */
  mine: number;
}

declare module '../../core/store.js' {
  interface GameState { duel: DuelState }
}

declare module '../../core/events.js' {
  interface GameEvents {
    /** The stake picker opened. */
    'duel:picking': void;
    'duel:asked': { from: number; name: string; stake: number };
    'duel:sent': { to: number; name: string; stake: number };
    /** A challenge ran out or was turned down without a fight. */
    'duel:lapsed': { sent: boolean; reason?: number };
    'duel:started': { fight: Fight; mine: boolean };
    'duel:bets': { fight: Fight };
    'duel:bet': { fight: Fight; on: number; amount: number };
    /** winner 0 is a draw. won: what you got back (stake doubled, or a bet paid out), lost: what you lost. */
    'duel:ended': { fight: Fight; winner: number; winnerName: string; mine: boolean; won: number; lost: number };
    'duel:refused': { reason: RejectReason; what: 'challenge' | 'answer' | 'bet' };
  }
}

declare module '../../core/commands.js' {
  interface GameCommands {
    /** Challenges a ninja for a stake. */
    'duel.challenge': (target: number, stake: number) => void;
    'duel.answer': (accept: boolean) => void;
    /** Bets on one side of a fight you're watching. */
    'duel.bet': (duel: number, on: number, amount: number) => void;
  }
}

export const initialDuel = (): DuelState => ({ asked: null, sent: null, fights: new Map(), mine: 0 });

/** How long the server's reply to a challenge may take beyond the wait, before we call it lapsed (ms). */
const GRACE = 1500, AFTER_MS = 4000;

export function installDuel({ bus, store, server, game, commands }: Context): void {
  const s = store.own('duel'), me = store.state.player, d = game.duel;
  const name = (id: number) => (id === me.id ? me.name || 'You' : commands.run('ninjas.name', id) || 'A ninja');
  let last: 'challenge' | 'answer' | 'bet' = 'challenge', betOn = 0;

  const lapse = (sent: boolean, until: number) => setTimeout(() => {
    if (sent && s.sent && s.sent.until === until) { s.sent = null; bus.emit('duel:lapsed', { sent: true }); }
    if (!sent && s.asked && s.asked.until === until) { s.asked = null; bus.emit('duel:lapsed', { sent: false }); }
  }, until - performance.now() + (sent ? GRACE : 0));

  bus.on('net:duel-challenged', ({ from, stake }) => {
    const until = performance.now() + d.accept_ticks * TICK_MS;
    s.asked = { from, name: name(from), stake, until };
    lapse(false, until);
    bus.emit('duel:asked', { from, name: s.asked.name, stake });
  });

  bus.on('net:duel-cancelled', ({ peer, reason }) => {
    if (s.sent?.to === peer) { s.sent = null; bus.emit('duel:lapsed', { sent: true, reason }); }
    if (s.asked?.from === peer) { s.asked = null; bus.emit('duel:lapsed', { sent: false, reason }); }
  });

  bus.on('net:duel-started', ({ duel, a, b, stake }) => {
    if (s.fights.has(duel)) return;
    const now = performance.now(), mine = a === me.id || b === me.id;
    const fight: Fight = { id: duel, a, b, stake, aName: name(a), bName: name(b), started: now, betsClose: now + d.bet_ticks * TICK_MS, onA: 0, onB: 0, bet: null };
    s.fights.set(duel, fight);
    if (mine) { s.mine = duel; s.sent = null; s.asked = null; }
    bus.emit('duel:started', { fight, mine });
  });

  bus.on('net:duel-bets', ({ duel, onA, onB }) => {
    const f = s.fights.get(duel);
    if (!f) return;
    f.onA = onA;
    f.onB = onB;
    bus.emit('duel:bets', { fight: f });
  });

  bus.on('net:duel-ended', ({ duel, winner }) => {
    const f = s.fights.get(duel);
    if (!f || f.over) return;
    f.over = true;
    const mine = s.mine === duel;
    let won = 0, lost = 0;
    if (mine) {
      if (winner === 0) won = f.stake;
      else if (winner === me.id) won = f.stake * 2;
      else lost = f.stake;
      s.mine = 0;
    } else if (f.bet) {
      const pool = f.onA + f.onB, side = winner === f.a ? f.onA : f.onB;
      if (winner === 0 || side === 0) won = f.bet.amount;
      else if (f.bet.on === winner) won = Math.floor((f.bet.amount * pool) / side);
      else lost = f.bet.amount;
    }
    bus.emit('duel:ended', { fight: f, winner, winnerName: winner ? (winner === f.a ? f.aName : f.bName) : '', mine, won, lost });
    setTimeout(() => s.fights.delete(duel), AFTER_MS);
  });

  commands.register('duel.challenge', (target, stake) => {
    if (s.sent || s.mine || s.asked) return;
    const st = Math.max(0, Math.min(stake | 0, d.max_bet, me.ryo, 65535)), until = performance.now() + d.accept_ticks * TICK_MS;
    last = 'challenge';
    s.sent = { to: target, name: name(target), stake: st, until };
    lapse(true, until);
    server.duel.challenge(target, st);
    bus.emit('duel:sent', { to: target, name: s.sent.name, stake: st });
  });

  commands.register('duel.answer', (accept) => {
    const a = s.asked;
    if (!a) return;
    s.asked = null;
    last = 'answer';
    if (accept) server.duel.accept(a.from);
    else { server.duel.decline(a.from); bus.emit('duel:lapsed', { sent: false }); }
  });

  commands.register('duel.bet', (duel, on, amount) => {
    const f = s.fights.get(duel), amt = Math.min(amount | 0, d.max_bet, me.ryo);
    if (!f || f.bet || amt <= 0 || performance.now() > f.betsClose || (on !== f.a && on !== f.b)) return;
    last = 'bet';
    betOn = duel;
    f.bet = { on, amount: amt };
    server.duel.bet(duel, on, amt);
    bus.emit('duel:bet', { fight: f, on, amount: amt });
  });

  server.onReject('duel', (reason) => {
    if (last === 'challenge') s.sent = null;
    const f = last === 'bet' ? s.fights.get(betOn) : undefined;
    if (f) f.bet = null;
    bus.emit('duel:refused', { reason, what: last });
    return true;
  });

  bus.on('player:revived', () => { if (s.mine && !s.fights.has(s.mine)) s.mine = 0; });
}
