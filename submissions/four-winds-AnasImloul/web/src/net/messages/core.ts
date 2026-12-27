// The core protocol (the repo's docs/PROTOCOL.md): joining, walking and layers, the fortune (USE), the players in view,
// the hotspot, the end of each tick. STATE carries players only (docs/FOUR-WINDS-PROTOCOL.md).

import { HELLO, type Connection } from '../connection.js';
import { playerFlags, type PlayerFlags } from '../flags.js';

const C = { MOVE: 0x02, USE: 0x03, LAYER: 0x04 } as const;
/** The client frames by the intent they carry. */
export const CORE_INTENTS = { hello: HELLO, move: C.MOVE, fortune: C.USE, layer: C.LAYER } as const;
const S = { WELCOME: 0x81, STATE: 0x82, LEAVE: 0x83, INFO: 0x84, RESULT: 0x85, HOTSPOT: 0x86, TICK_END: 0x87 } as const;

/** One player in a STATE: where they are, and their flags. */
export interface StateRecord { id: number; x: number; y: number; flags: PlayerFlags }

declare module '../../core/events.js' {
  interface GameEvents {
    'net:welcome': { id: number; tick: number; x: number; y: number; name: string };
    'net:state': { tick: number; recs: StateRecord[] };
    'net:leave': { tick: number; ids: number[] };
    'net:info': { id: number; name: string };
    /** A fortune's outcome (0 to 5) and the USE balance, the sum of all fortune rewards. */
    'net:result': { seq: number; outcome: number; balance: number };
    'net:hotspot': { tick: number; x: number; y: number; radius: number };
    /** The end of a server tick: the last sequence number applied, and where you are by the server. */
    'net:tick': { tick: number; seq: number; x: number; y: number; flags: PlayerFlags; layer: number };
  }
}

export function core(net: Connection) {
  net.name(CORE_INTENTS);

  net.on(S.WELCOME, 'net:welcome', (r) => ({ id: r.u32(), tick: r.u32(), x: r.f32(), y: r.f32(), name: r.str() }));
  net.on(S.STATE, 'net:state', (r) => ({
    tick: r.u32(),
    recs: r.list(r.u16(), () => ({ id: r.u32(), x: r.f32(), y: r.f32(), flags: playerFlags(r.u8()) })),
  }));
  net.on(S.LEAVE, 'net:leave', (r) => ({ tick: r.u32(), ids: r.list(r.u16(), () => r.u32()) }));
  net.on(S.INFO, 'net:info', (r) => ({ id: r.u32(), name: r.str() }));
  net.on(S.RESULT, 'net:result', (r) => ({ seq: r.u32(), outcome: r.u16(), balance: Number(r.u64()) }));
  net.on(S.HOTSPOT, 'net:hotspot', (r) => ({ tick: r.u32(), x: r.f32(), y: r.f32(), radius: r.f32() }));
  net.on(S.TICK_END, 'net:tick', (r) => ({ tick: r.u32(), seq: r.u32(), x: r.f32(), y: r.f32(), flags: playerFlags(r.u8()), layer: r.u8() }));

  return {
    /** Opens the session as `name` (HELLO once the socket is open). */
    connect: (name: string): void => net.connect(name),
    /** Walks the way (dx, dy), unit length or 0. Returns the sequence number TICK_END acknowledges. */
    move: (dx: number, dy: number): number => { const seq = net.seq(); net.send(net.frame(C.MOVE).u32(seq).f32(dx).f32(dy)); return seq; },
    /** Pulls an omikuji fortune (the core USE). Returns the sequence number RESULT answers with. */
    fortune: (): number => { const seq = net.seq(); net.send(net.frame(C.USE).u32(seq)); return seq; },
    /** Switches to terrain layer `layer` (the repo's docs/CORE.md, "Terrain"). */
    layer: (layer: number): void => net.send(net.frame(C.LAYER).u32(net.seq()).u8(layer)),
  };
}
