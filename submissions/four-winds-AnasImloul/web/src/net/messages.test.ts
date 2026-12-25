// The Four Winds frames (docs/FOUR-WINDS-PROTOCOL.md), built byte by byte as the server writes them and decoded; and
// the client frames the intents write.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Bus, type EventName, type GameEvents } from '../core/events.js';
import { Writer } from './codec.js';
import { createServer } from './index.js';

class Socket {
  static last: Socket;
  readyState = 1;
  binaryType = '';
  sent: number[][] = [];
  onmessage: ((e: { data: ArrayBuffer }) => void) | null = null;
  constructor() { Socket.last = this; }
  send(b: Uint8Array): void { this.sent.push([...b]); }
}
Object.defineProperty(globalThis, 'WebSocket', { value: Socket, configurable: true });
Object.defineProperty(globalThis, 'location', { value: { protocol: 'http:', host: 'isle.test' }, configurable: true });

function hear<K extends EventName>(name: K, frame: Writer): GameEvents[K] {
  const bus = new Bus();
  let got: unknown;
  bus.on(name, ((p: unknown) => { got = p; }) as never);
  createServer(bus).connect('test');
  Socket.last.onmessage!({ data: frame.frame().buffer });
  return got as GameEvents[K];
}

function sent(f: (s: ReturnType<typeof createServer>) => void): number[] {
  const s = createServer(new Bus());
  s.connect('t');
  f(s);
  return Socket.last.sent.at(-1)!.slice(2);
}

test('STATE carries players only, with facing, mode, pose, hurt and clan in the flags', () => {
  const m = hear('net:state', new Writer(0x82).u32(5).u16(1).u32(7).f32(10).f32(20).u8(3 | (2 << 2) | (1 << 4) | (1 << 5) | (3 << 6)));
  assert.deepEqual(m.recs[0], { id: 7, x: 10, y: 20, flags: { facing: 3, mode: 2, acting: true, hurt: true, clan: 3 } });
});

test('PROFILE decodes every field in order', () => {
  const m = hear('net:profile', new Writer(0xa0).u64(42).u8(2).u8(1).u8(80).u8(100).u64(1234).u16(9).u32(77).u8(1).u8(5).u64(2n ** 40n + 3n).u32(6).u8(40).u8(255)
    .u8(1).u8(2).u8(3).u8(4).u8(5).u8(6).u8(7).u8(8).u32(11).u32(12).u16(3));
  assert.deepEqual(m, { token: '42', clan: 2, picked: true, hp: 80, hpMax: 100, ryo: 1234, scrolls: 9, merit: 77, rank: 1, learnt: 5, outfits: 2n ** 40n + 3n, pets: 6, outfit: 40, pet: -1, tools: [1, 2, 3, 4], food: [5, 6, 7, 8], kos: 11, shrines: 12, streak: 3 });
});

test('LOOK unpacks outfit, pet, rank, bounty and the second jutsu', () => {
  const look = 12 | (4 << 7) | (2 << 12) | (1 << 14) | (1 << 15) | (35 << 16);
  assert.deepEqual(hear('net:look', new Writer(0xa3).u32(9).u32(look)).look, { outfit: 12, pet: 3, rank: 2, wanted: true, bounty: 350, second: true });
  assert.deepEqual(hear('net:look', new Writer(0xa3).u32(9).u32(3)).look, { outfit: 3, pet: -1, rank: 0, wanted: false, bounty: 0, second: false });
});

test('SHRINE, TAKEN and BANNERS name no clan as -1', () => {
  const s = hear('net:shrine', new Writer(0xa9).u32(4).u16(10).u16(20).u16(30).u16(40).u8(255).u8(1).u8(2).u8(3).u8(4));
  assert.deepEqual(s, { period: 4, points: [10, 20, 30, 40], leader: -1, standing: [1, 2, 3, 4] });
  assert.equal(hear('net:taken', new Writer(0xaa).u32(4).u8(255).u8(6).u16(50).u8(1)).clan, -1);
  const b = new Writer(0xab);
  for (let i = 0; i < 16; i++) b.u8(i < 4 ? i : 255);
  assert.deepEqual(hear('net:banners', b).regions.slice(0, 6), [0, 1, 2, 3, -1, -1]);
});

test('THROWN gives its aim in radians; HIT and KO name their kinds and clans', () => {
  const t = hear('net:thrown', new Writer(0xa8).u32(1).u8(5).u8(2).f32(3).f32(4).u8(64).u8(90));
  assert.deepEqual([t.kind, t.element, t.x, t.y, t.dist], ['jutsu', 2, 3, 4, 90]);
  assert.equal(t.aim, Math.PI / 2);
  assert.equal(hear('net:hit', new Writer(0xa4).u32(1).u32(2).u8(9).u8(50).u8(6).u8(1)).kind, 'heal');
  assert.deepEqual(hear('net:ko', new Writer(0xa5).u32(1).u32(2).u16(300).u8(0).u8(3)), { victim: 1, by: 2, bounty: 300, victimClan: 0, byClan: 3 });
});

test('MOBS, RAID, SEASON, QUESTS, DUEL and ANNOUNCE decode', () => {
  assert.deepEqual(hear('net:mobs', new Writer(0xad).u32(8).u16(1).u32(5).u8(103).f32(1).f32(2).u8(1).u8(70)).mobs[0], { id: 5, kind: 103, x: 1, y: 2, facing: 1, hpPct: 70 });
  assert.deepEqual(hear('net:raid', new Writer(0xb0).u8(1).u8(6).u8(2).u32(99).u8(40).u16(0)), { state: 'marching', boss: 6, clan: 2, oni: 99, hpPct: 40, ticks: 0 });
  const season = hear('net:season', new Writer(0xac).u32(1).u32(2).u32(3).u32(4).u32(5).u32(6).u32(7).u32(8).str('Ai').str('').str('Bo').str('Cy'));
  assert.deepEqual(season.kages, ['Ai', '', 'Bo', 'Cy']);
  assert.deepEqual(hear('net:quests', new Writer(0xb2).u8(1).u8(3).u8(10).u8(4).u8(1)).quests, [{ kind: 3, target: 10, progress: 4, state: 'active' }]);
  assert.deepEqual(hear('net:duel-bets', new Writer(0xb1).u8(3).u32(1).u32(20).u32(30)), { duel: 1, onA: 20, onB: 30 });
  assert.deepEqual(hear('net:announce', new Writer(0xb4).u8(1).u32(4).u32(5).u16(250)), { kind: 'bounty-claimed', a: 4, b: 5, n: 250 });
  assert.deepEqual(hear('net:reward', new Writer(0xaf).u8(4).u8(17).u32(1)), { kind: 'outfit', id: 17, amount: 1 });
});

test('the intents write the client frames the protocol names', () => {
  assert.deepEqual(sent((s) => s.pickClan(2)), [0xa1, 2]);
  assert.deepEqual(sent((s) => s.throw(Math.PI)), [0xa2, 128]);
  assert.deepEqual(sent((s) => s.jutsu(true, 0, 300)), [0xa3, 1, 0, 255]);
  assert.deepEqual(sent((s) => s.smoke()), [0xa4]);
  assert.deepEqual(sent((s) => s.tool(3, Math.PI / 2, 30)), [0xa5, 3, 64, 30]);
  assert.deepEqual(sent((s) => s.buy('scroll', 1)), [0xa6, 4, 1, 1]);
  assert.deepEqual(sent((s) => s.wear(9, -1)), [0xa7, 9, 255]);
  assert.deepEqual(sent((s) => s.say('clan', 'hi')), [0xa8, 1, 2, 104, 105]);
  assert.deepEqual(sent((s) => s.emote(29)), [0xa9, 29]);
  assert.deepEqual(sent((s) => s.eat(2)), [0xaa, 2]);
  assert.deepEqual(sent((s) => s.duel.bet(7, 8, 300)), [0xac, 3, 7, 0, 0, 0, 8, 0, 0, 0, 44, 1]);
  assert.deepEqual(sent((s) => s.quest.handIn(2)), [0xad, 1, 2]);
  assert.equal(sent((s) => s.rally(1, 2))[0], 0xab);
});
