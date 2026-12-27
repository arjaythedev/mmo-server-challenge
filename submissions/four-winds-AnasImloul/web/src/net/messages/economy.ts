// Buying, wearing, eating and the elders' quests (docs/FOUR-WINDS-PROTOCOL.md).

import type { Connection } from '../connection.js';

const C = { SHOP: 0xa6, WEAR: 0xa7, EAT: 0xaa, QUEST: 0xad } as const;
const S = { QUESTS: 0xb2 } as const;
/** The client frames by the intent they carry. */
export const ECONOMY_INTENTS = { shop: C.SHOP, wear: C.WEAR, eat: C.EAT, quest: C.QUEST } as const;

/** What a shop sells, by its kind on the wire. */
export type ShopKind = 'outfit' | 'pet' | 'tool' | 'food' | 'scroll';
const SHOP: Record<ShopKind, number> = { outfit: 0, pet: 1, tool: 2, food: 3, scroll: 4 };

export type QuestState = 'offered' | 'active' | 'done' | 'handed-in';
const QUEST_STATES: QuestState[] = ['offered', 'active', 'done', 'handed-in'];
/** One of the day's quests from your clan's elder. */
export interface QuestRecord { kind: number; target: number; progress: number; state: QuestState }

declare module '../../core/events.js' {
  interface GameEvents {
    'net:quests': { quests: QuestRecord[]; resetSeconds?: number };
  }
}

export function economy(net: Connection) {
  net.name(ECONOMY_INTENTS);
  net.on(S.QUESTS, 'net:quests', (r) => ({ quests: r.list(r.u8(), () => ({ kind: r.u8(), target: r.u8(), progress: r.u8(), state: QUEST_STATES[r.u8()] ?? 'offered' })),
    ...(r.remaining >= 2 ? { resetSeconds: r.u16() } : {}) }));

  const quest = (op: number, index: number) => net.send(net.frame(C.QUEST).u8(op).u8(index));
  return {
    /** Buys `count` of something at a shop (a scroll is learnt). */
    buy: (kind: ShopKind, id: number, count = 1): void => net.send(net.frame(C.SHOP).u8(SHOP[kind]).u8(id).u8(count)),
    /** Wears an outfit and a pet you own (-1 for no pet). */
    wear: (outfit: number, pet: number): void => net.send(net.frame(C.WEAR).u8(outfit).u8(pet < 0 ? 255 : pet)),
    /** Eats one of food `food` from the pouch. */
    eat: (food: number): void => net.send(net.frame(C.EAT).u8(food)),
    quest: {
      /** Takes the day's quest `index` from the elder. */
      accept: (index: number): void => quest(0, index),
      handIn: (index: number): void => quest(1, index),
      drop: (index: number): void => quest(2, index),
    },
  };
}
