// Developer mode, which works only while the server runs in developer mode: DEV both ways (0xB1 from the client, 0xB5
// from the server). The server says which switches are on (a bit mask); the client says hello, sets the switches,
// unlocks everything, gives ryo and scrolls, goes to a spot,
// wakes a raid, rings the bell, sets hp or adds merit.

import type { Connection } from '../connection.js';

const C = { DEV: 0xb1 } as const;
const S = { DEV: 0xb5 } as const;
const OP = { HELLO: 0, SWITCHES: 1, GIVE: 2, ALL: 3, GO: 4, RAID: 5, BELL: 6, HP: 7, MERIT: 8 } as const;
/** The client frames by the intent they carry. */
export const DEV_INTENTS = { dev: C.DEV } as const;

declare module '../../core/events.js' {
  interface GameEvents {
    /** The developer switches that are on, as a bit mask; heard only from a server in developer mode. */
    'net:dev': { on: number };
  }
}

export function dev(net: Connection) {
  net.name(DEV_INTENTS);
  net.on(S.DEV, 'net:dev', (r) => ({ on: r.u8() }));

  const op = (o: number) => net.frame(C.DEV).u8(o);
  return {
    dev: {
      hello: (): void => net.send(op(OP.HELLO)),
      switches: (on: number): void => net.send(op(OP.SWITCHES).u8(on)),
      all: (): void => net.send(op(OP.ALL)),
      fill: (): void => net.send(op(OP.GIVE).u32(100000).u16(50)),
      give: (ryo: number, scrolls: number): void => net.send(op(OP.GIVE).u32(ryo).u16(scrolls)),
      raid: (): void => net.send(op(OP.RAID)),
      bell: (): void => net.send(op(OP.BELL)),
      hp: (hp: number): void => net.send(op(OP.HP).u8(hp)),
      merit: (n: number): void => net.send(op(OP.MERIT).u32(n)),
      go: (x: number, y: number, layer: number): void => net.send(op(OP.GO).f32(x).f32(y).u8(layer)),
    },
  };
}
