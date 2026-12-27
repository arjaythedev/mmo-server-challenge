// You, as the server tells it: joining, your profile (clan, ryo, scrolls, rank, what you own), your vitals and
// cooldowns, and the rewards that come your way. This feature is the one writer of store.state.player; everyone else
// hears about changes on the bus.

import type { Context } from '../../core/context.js';
import { storage } from '../../core/storage.js';
import { TICK_MS } from '../../core/time.js';
import { MODE, type Cooldowns, type Look, type Profile, type RewardKind } from '../../net/index.js';

/** Where the ninja's resume token is kept. */
const TOKEN_KEY = 'fourwinds.token';

/** A cooldown: when it started and when it ends (performance.now() ms). */
export interface Cooldown { start: number; end: number }
export type CooldownKey = keyof Cooldowns;

/** You, as the server tells it. */
export interface PlayerState {
  id: number; name: string; joined: boolean;
  /** 0 Ember, 1 Tide, 2 Leaf, 3 Storm; picked: whether you chose it (else it came from your id). */
  clan: number; picked: boolean;
  hp: number; hpMax: number;
  /** MODE: normal, hidden, spirit, dueling. */
  mode: number;
  /** When being a spirit and being hidden end (ms), 0 when not. */
  spiritUntil: number; hiddenUntil: number;
  /** Spendable ryo; balance: the fortune box's total (the core USE balance). */
  ryo: number; balance: number;
  scrolls: number; merit: number; rank: number;
  /** Bit 0 Water Step, 1 Ember Step, 2 second jutsu. */
  learnt: number;
  outfits: bigint; pets: number; outfit: number; pet: number;
  tools: number[]; food: number[];
  kos: number; shrines: number; streak: number;
  /** Your look as others see it (bounty over your head). */
  look: Look | null;
  cooldowns: Record<CooldownKey, Cooldown>;
}

declare module '../../core/store.js' {
  interface GameState { player: PlayerState }
}

export interface Snapshot { hp: number; mode: number; ryo: number; scrolls: number; merit: number; rank: number; learnt: number; clan: number; streak: number }

declare module '../../core/events.js' {
  interface GameEvents {
    /** You are in the world. */
    'player:joined': { name: string };
    /** Your profile arrived or changed: first is the first one; was is how things stood before it. */
    'player:profile': { first: boolean; was: Snapshot };
    /** Your hp or mode changed. */
    'player:vitals': { was: Snapshot };
    'player:hurt': { dmg: number };
    /** You were knocked out: a spirit for a while. */
    'player:spirit': void;
    /** You took form again. */
    'player:revived': void;
    'player:ryo': { delta: number };
    'player:scrolls': { delta: number };
    'player:rank': { rank: number };
    /** You learnt a scroll's art (bit: 0 Water Step, 1 Ember Step, 2 second jutsu). */
    'player:learnt': { bit: number };
    'player:cooldowns': void;
    /** A reward came your way (REWARD). */
    'player:reward': { kind: RewardKind; id: number; amount: number };
  }
}

const idle = (): Cooldown => ({ start: 0, end: 0 });

export const initialPlayer = (): PlayerState => ({
  id: 0, name: '', joined: false, clan: 0, picked: false, hp: 100, hpMax: 100, mode: MODE.normal, spiritUntil: 0, hiddenUntil: 0,
  ryo: 0, balance: 0, scrolls: 0, merit: 0, rank: 0, learnt: 0, outfits: 0n, pets: 0, outfit: 0, pet: -1, tools: [0, 0, 0, 0], food: [0, 0, 0, 0],
  kos: 0, shrines: 0, streak: 0, look: null,
  cooldowns: { throw: idle(), jutsu: idle(), second: idle(), smoke: idle(), tool: idle() },
});

const snap = (me: PlayerState): Snapshot => ({ hp: me.hp, mode: me.mode, ryo: me.ryo, scrolls: me.scrolls, merit: me.merit, rank: me.rank, learnt: me.learnt, clan: me.clan, streak: me.streak });

export function installPlayer({ server, bus, store }: Context): void {
  const me = store.own('player');
  let profiles = 0;
  server.resume(() => storage.get(TOKEN_KEY) || '0');

  bus.on('net:welcome', (m) => {
    Object.assign(me, { id: m.id, name: m.name, joined: true });
    bus.emit('player:joined', { name: m.name });
  });

  bus.on('net:profile', (p: Profile) => {
    const was = snap(me);
    storage.set(TOKEN_KEY, p.token);
    Object.assign(me, {
      clan: p.clan, picked: p.picked, hp: p.hp, hpMax: p.hpMax, ryo: p.ryo, scrolls: p.scrolls, merit: p.merit, rank: p.rank, learnt: p.learnt,
      outfits: p.outfits, pets: p.pets, outfit: p.outfit, pet: p.pet, tools: p.tools, food: p.food, kos: p.kos, shrines: p.shrines, streak: p.streak,
    });
    const first = ++profiles === 1;
    bus.emit('player:profile', { first, was });
    if (first) return;
    if (me.ryo !== was.ryo) bus.emit('player:ryo', { delta: me.ryo - was.ryo });
    if (me.scrolls !== was.scrolls) bus.emit('player:scrolls', { delta: me.scrolls - was.scrolls });
    if (me.rank > was.rank) bus.emit('player:rank', { rank: me.rank });
    for (let b = 0; b < 3; b++) if ((me.learnt & (1 << b)) && !(was.learnt & (1 << b))) bus.emit('player:learnt', { bit: b });
  });

  bus.on('net:vitals', (v) => {
    const was = snap(me), now = performance.now();
    if (v.hp < me.hp && v.mode !== MODE.spirit) bus.emit('player:hurt', { dmg: me.hp - v.hp });
    me.hp = v.hp;
    me.mode = v.mode;
    me.spiritUntil = v.mode === MODE.spirit ? now + v.spiritTicks * TICK_MS : 0;
    me.hiddenUntil = v.mode === MODE.hidden ? now + v.hiddenTicks * TICK_MS : 0;
    if (v.mode === MODE.spirit && was.mode !== MODE.spirit) bus.emit('player:spirit');
    if (v.mode !== MODE.spirit && was.mode === MODE.spirit) bus.emit('player:revived');
    bus.emit('player:vitals', { was });
  });

  /** Your mode as each tick ends; VITALS says it too, with the times. */
  bus.on('net:tick', (m) => {
    if (m.flags.mode === me.mode) return;
    const was = snap(me);
    me.mode = m.flags.mode;
    if (me.mode === MODE.spirit && was.mode !== MODE.spirit) bus.emit('player:spirit');
    if (me.mode !== MODE.spirit && was.mode === MODE.spirit) bus.emit('player:revived');
    bus.emit('player:vitals', { was });
  });

  bus.on('net:cooldowns', (c) => {
    const now = performance.now();
    for (const k of Object.keys(c) as CooldownKey[]) {
      const end = now + c[k] * TICK_MS, cd = me.cooldowns[k];
      if (Math.abs(end - cd.end) > TICK_MS * 2) me.cooldowns[k] = { start: c[k] ? now : 0, end: c[k] ? end : 0 };
    }
    bus.emit('player:cooldowns');
  });

  bus.on('net:result', (r) => { me.balance = r.balance; });
  bus.on('net:look', (m) => { if (m.id === me.id) me.look = m.look; });
  bus.on('net:reward', (r) => bus.emit('player:reward', r));
}
