// Duels in the dojo yard (docs/FOUR-WINDS-PROTOCOL.md): challenges, accepting, betting, and how they end.

import type { Connection } from '../connection.js';

const C = { DUEL: 0xac } as const;
const S = { DUEL: 0xb1 } as const;
/** The client frames by the intent they carry. */
export const DUEL_INTENTS = { duel: C.DUEL } as const;

declare module '../../core/events.js' {
  interface GameEvents {
    /** `from` challenges you for `stake` ryo. */
    'net:duel-cancelled': { peer: number; reason: number };
    'net:duel-challenged': { from: number; stake: number };
    'net:duel-started': { duel: number; a: number; b: number; stake: number };
    'net:duel-ended': { duel: number; winner: number };
    /** The crowd's bets so far on each side. */
    'net:duel-bets': { duel: number; onA: number; onB: number };
  }
}

export function duel(net: Connection) {
  net.name(DUEL_INTENTS);
  net.receive(S.DUEL, (r) => {
    const op = r.u8(), emit = net.emitter();
    if (op === 0) emit('net:duel-challenged', { from: r.u32(), stake: r.u16() });
    else if (op === 1) emit('net:duel-started', { duel: r.u32(), a: r.u32(), b: r.u32(), stake: r.u16() });
    else if (op === 2) emit('net:duel-ended', { duel: r.u32(), winner: r.u32() });
    else if (op === 4) emit('net:duel-cancelled', { peer: r.u32(), reason: r.u8() });
    else if (op === 3) emit('net:duel-bets', { duel: r.u32(), onA: r.u32(), onB: r.u32() });
  });

  const op = (o: number) => net.frame(C.DUEL).u8(o);
  return {
    duel: {
      /** Challenges `target` for `stake` ryo. */
      challenge: (target: number, stake: number): void => net.send(op(0).u32(target).u16(stake)),
      accept: (challenger: number): void => net.send(op(1).u32(challenger)),
      decline: (challenger: number): void => net.send(op(2).u32(challenger)),
      /** Bets `amount` ryo on `on` in duel `duel`. */
      bet: (duel: number, on: number, amount: number): void => net.send(op(3).u32(duel).u32(on).u16(amount)),
    },
  };
}
