// The Moon Shrine and the clan war (docs/FOUR-WINDS-PROTOCOL.md): the capture meter near the ring, the bell, the
// banners over the island's regions and the season board.

import type { Connection } from '../connection.js';

const S = { SHRINE: 0xa9, TAKEN: 0xaa, BANNERS: 0xab, SEASON: 0xac } as const;

const clanOrNone = (c: number): number => (c === 255 ? -1 : c);

declare module '../../core/events.js' {
  interface GameEvents {
    /** The meter, near the ring: this period's points and standing ninjas per clan, and the leader (-1 none). */
    'net:shrine': { period: number; points: number[]; leader: number; standing: number[] };
    /** The bell: who took the shrine (-1 nobody), the region it flew over, and what you got. */
    'net:taken': { period: number; clan: number; region: number; ryo: number; scrolls: number };
    /** The clan flying over each of the 16 regions (-1 none). */
    'net:banners': { regions: number[] };
    /** The season so far: shrines and KOs per clan, and each clan's Kage. */
    'net:season': { shrines: number[]; kos: number[]; kages: string[] };
  }
}

export function shrine(net: Connection) {
  net.on(S.SHRINE, 'net:shrine', (r) => {
    const period = r.u32(), points = r.list(4, () => r.u16()), leader = clanOrNone(r.u8());
    return { period, points, leader, standing: r.list(4, () => r.u8()) };
  });
  net.on(S.TAKEN, 'net:taken', (r) => ({ period: r.u32(), clan: clanOrNone(r.u8()), region: r.u8(), ryo: r.u16(), scrolls: r.u8() }));
  net.on(S.BANNERS, 'net:banners', (r) => ({ regions: r.list(16, () => clanOrNone(r.u8())) }));
  net.on(S.SEASON, 'net:season', (r) => ({ shrines: r.list(4, () => r.u32()), kos: r.list(4, () => r.u32()), kages: r.list(4, () => r.str()) }));
  return {};
}
