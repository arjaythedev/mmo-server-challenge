// Fighting (docs/FOUR-WINDS-PROTOCOL.md): the shuriken, jutsu, smoke and tools you use, and the throws, hits and KOs
// the server reports. Aims are radians here and 256ths of a turn on the wire; distances are units.

import { aimAngle, aimByte, distByte } from '../aim.js';
import type { Connection } from '../connection.js';

const C = { THROW: 0xa2, JUTSU: 0xa3, SMOKE: 0xa4, TOOL: 0xa5 } as const;
const S = { HIT: 0xa4, KO: 0xa5, THROWN: 0xa8 } as const;
/** The client frames by the intent they carry. */
export const COMBAT_INTENTS = { throw: C.THROW, jutsu: C.JUTSU, smoke: C.SMOKE, tool: C.TOOL } as const;

/** What a HIT was from. */
export type HitKind = 'shuriken' | 'jutsu' | 'second' | 'tool' | 'yokai' | 'oni' | 'heal';
const HITS: HitKind[] = ['shuriken', 'jutsu', 'second', 'tool', 'yokai', 'oni', 'heal'];
/** What was thrown or cast. */
export type ThrownKind = 'shuriken' | 'kunai' | 'bomb' | 'caltrops' | 'dynamite' | 'jutsu' | 'second' | 'smoke';
const THROWN: ThrownKind[] = ['shuriken', 'kunai', 'bomb', 'caltrops', 'dynamite', 'jutsu', 'second', 'smoke'];

declare module '../../core/events.js' {
  interface GameEvents {
    /** A blow (or a heal) landed on `target` (a player or a mob id) from `from`; element is the clan element's index. */
    'net:hit': { target: number; from: number; dmg: number; hpPct: number; kind: HitKind; element: number };
    /** A ninja was knocked out; bounty is what the KO claimed (0 for none). */
    'net:ko': { victim: number; by: number; bounty: number; victimClan: number; byClan: number };
    /** Something left someone's hands at (x, y): the client animates its flight and effect. */
    'net:thrown': { from: number; kind: ThrownKind; element: number; x: number; y: number; aim: number; dist: number };
  }
}

export function combat(net: Connection) {
  net.name(COMBAT_INTENTS);
  net.on(S.HIT, 'net:hit', (r) => ({ target: r.u32(), from: r.u32(), dmg: r.u8(), hpPct: r.u8(), kind: HITS[r.u8()] ?? 'shuriken', element: r.u8() }));
  net.on(S.KO, 'net:ko', (r) => ({ victim: r.u32(), by: r.u32(), bounty: r.u16(), victimClan: r.u8(), byClan: r.u8() }));
  net.on(S.THROWN, 'net:thrown', (r) => ({ from: r.u32(), kind: THROWN[r.u8()] ?? 'shuriken', element: r.u8(), x: r.f32(), y: r.f32(), aim: aimAngle(r.u8()), dist: r.u8() }));

  return {
    /** A shuriken volley toward `aim` radians. Returns the aim as sent (to the wire's precision). */
    throw: (aim: number): number => { const b = aimByte(aim); net.send(net.frame(C.THROW).u8(b)); return aimAngle(b); },
    /** The clan jutsu (second: false) or the second jutsu, landing `dist` units away toward `aim`. */
    jutsu: (second: boolean, aim: number, dist: number): void => net.send(net.frame(C.JUTSU).u8(second ? 1 : 0).u8(aimByte(aim)).u8(distByte(dist))),
    /** A smoke bomb. */
    smoke: (): void => net.send(net.frame(C.SMOKE)),
    /** One of tool `tool` from the pouch, toward `aim`, `dist` units away. */
    tool: (tool: number, aim: number, dist: number): void => net.send(net.frame(C.TOOL).u8(tool).u8(aimByte(aim)).u8(distByte(dist))),
  };
}
