import type { Connection } from '../connection.js';
import { reasonOf } from '../rejects.js';

export const ARCADE_INTENTS = { arcade: 0xae } as const;
const games = ['drums', 'shuriken', 'bamboo', 'koi', 'leap'] as const;
export type ArcadeGame = typeof games[number];
export type Standing = { name: string; clan: number; score: number; mine: boolean };

export type DojoGoals = {
  featured: ArcadeGame; c: number; b: number; visited: ArcadeGame[]; runs: number;
  goals: { done: boolean; ryo: number }[]; earned: number;
};

declare module '../../core/events.js' {
  interface GameEvents {
    'net:arcade-start': { request: number; seed: number };
    'net:arcade-board': { request: number; score: number | null; lists: Standing[][]; challenges: DojoGoals };
    'net:arcade-error': { request: number; reason: string };
  }
}

export function arcade(net: Connection) {
  net.name(ARCADE_INTENTS);
  net.receive(0xb6, r => {
    const op = r.u8() % 4, request = r.u32(), reason = r.u8(), emit = net.emitter();
    if (reason) return emit('net:arcade-error', { request, reason: reasonOf(reason) });
    const value = r.u32();
    if (op === 0) return emit('net:arcade-start', { request, seed: value });
    const lists = r.list(3, () => r.list(r.u8(), () => ({
      name: r.str(), clan: r.u8(), score: r.u32(), mine: !!r.u8(),
    })));
    const featured = games[r.u8()]!, c = r.u16(), b = r.u16(), mask = r.u8(), runs = r.u8();
    const visited = games.filter((_, i) => mask & (1 << i));
    const goals = r.list(4, () => ({ done: !!r.u8(), ryo: r.u8() * 10 }));
    const challenges = { featured, c, b, visited, runs, goals, earned: r.u16() };
    emit('net:arcade-board', { request, score: op === 1 ? value : null, lists, challenges });
  });
  const frame = (game: ArcadeGame, op: number, request: number) =>
    net.frame(ARCADE_INTENTS.arcade).u8(games.indexOf(game) * 4 + op).u32(request);
  return {
    arcade: {
      start: (game: ArcadeGame, request: number) => net.send(frame(game, 0, request)),
      finish(game: ArcadeGame, request: number, seed: number, hits: readonly number[]) {
        const f = frame(game, 1, request).u32(seed);
        for (const hit of hits) f.u16(hit);
        net.send(f);
      },
      board: (game: ArcadeGame, request: number) => net.send(frame(game, 2, request)),
    },
  };
}
