import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFrames, decode, enc } from '../js/proto.js';
import { readFileSync } from 'node:fs';
import { connect } from '../js/net.js';

const te = new TextEncoder();
// builds a frame: u16 len, op, payload from [type, value] pairs, little-endian
function frame(op, ...parts) {
  const bytes = [op];
  const dv = new DataView(new ArrayBuffer(8));
  for (const [t, v] of parts) {
    if (t === 'u8') bytes.push(v);
    else if (t === 'bytes') bytes.push(...v);
    else if (t === 'str') bytes.push(v.length, ...te.encode(v));
    else {
      const [set, n] = { u16: ['setUint16', 2], i16: ['setInt16', 2], u32: ['setUint32', 4], f32: ['setFloat32', 4], u64: ['setBigUint64', 8] }[t];
      dv[set](0, v, true);
      bytes.push(...new Uint8Array(dv.buffer, 0, n));
    }
  }
  return Uint8Array.from([bytes.length & 255, bytes.length >> 8, ...bytes]);
}
const one = (bytes) => {
  const { frames, rest } = readFrames(bytes);
  assert.equal(frames.length, 1);
  assert.equal(rest.length, 0);
  return decode(frames[0].op, frames[0].view);
};

test('frames_roundtrip: encoders', () => {
  for (const [bytes, op, check] of [
    [enc.hello('Frosty'), 0x01, (v) => assert.equal(v.getUint8(0), 6)],
    [enc.move(7, 0.5, -1), 0x02, (v) => assert.deepEqual([v.getUint32(0, true), v.getFloat32(4, true), v.getFloat32(8, true)], [7, 0.5, -1])],
    [enc.use(9), 0x03, (v) => assert.equal(v.getUint32(0, true), 9)],
    [enc.aim(-120, 300), 0xb2, (v) => assert.deepEqual([v.getInt16(0, true), v.getInt16(2, true)], [-120, 300])],
    [enc.teamPick(3), 0xb3, (v) => assert.equal(v.getUint8(0), 3)],
    [enc.resume(0x0102030405060708n), 0xb5, (v) => assert.deepEqual([v.byteLength, v.getBigUint64(0, true)], [8, 0x0102030405060708n])],
    [enc.ping(4), 0xb6, (v) => assert.deepEqual([v.byteLength, v.getUint8(0)], [1, 4])],
  ]) {
    const { frames, rest } = readFrames(bytes);
    assert.equal(rest.length, 0);
    assert.equal(frames.length, 1);
    assert.equal(frames[0].op, op);
    check(frames[0].view);
  }
});

test('frames_roundtrip: every server opcode', () => {
  assert.deepEqual(one(frame(0x81, ['u32', 7], ['u32', 100], ['f32', 1.5], ['f32', 2.5], ['str', 'Bob'])), { op: 0x81, id: 7, tick: 100, x: 1.5, y: 2.5, name: 'Bob' });
  assert.deepEqual(
    one(frame(0x82, ['u32', 5], ['u16', 2], ['u32', 1], ['f32', 1], ['f32', 2], ['u8', 3], ['u32', 2], ['f32', 3], ['f32', 4], ['u8', 255])),
    { op: 0x82, tick: 5, recs: [{ id: 1, x: 1, y: 2, flags: 3 }, { id: 2, x: 3, y: 4, flags: 255 }] },
  );
  assert.deepEqual(one(frame(0x83, ['u32', 5], ['u16', 2], ['u32', 8], ['u32', 9])), { op: 0x83, tick: 5, ids: [8, 9] });
  assert.deepEqual(one(frame(0x84, ['u32', 8], ['str', 'Ann'])), { op: 0x84, id: 8, name: 'Ann' });
  assert.deepEqual(one(frame(0x85, ['u32', 4], ['u16', 2], ['u64', 123456n])), { op: 0x85, seq: 4, outcome: 2, balance: 123456 });
  assert.deepEqual(one(frame(0x86, ['u32', 1200], ['f32', 600], ['f32', 700], ['f32', 200])), { op: 0x86, tick: 1200, x: 600, y: 700, radius: 200 });
  assert.deepEqual(one(frame(0x87, ['u32', 9], ['u32', 3], ['f32', 1], ['f32', 2], ['u8', 5], ['u8', 0])), { op: 0x87, tick: 9, lastMoveSeq: 3, x: 1, y: 2, flags: 5, layer: 0 });
  assert.deepEqual(one(frame(0x88, ['u8', 3], ['u8', 15])), { op: 0x88, opcode: 3, reason: 15 });
});

test('frames_roundtrip: extension opcodes', () => {
  const seed = (1n << 63n) + 7n;
  // the current round started at 70,000 and a win at 72,400 cut it to 2,600 ticks: the wipe is at 72,600
  assert.deepEqual(one(frame(0xa0, ['u8', 2], ['u64', seed], ['u32', 2600], ['u32', 70_000], ['u8', 30], ['u8', 2], ['u8', 3], ['u8', 5], ['u8', 4], ['u8', 2])), {
    op: 0xa0, version: 2, seed, roundLen: 2600, roundOffset: 70_000, targets: { stockingMin: 30, crowns: 2, loads: 3, suits: 5 }, teams: 4, yourTeam: 2,
  });
  assert.deepEqual([...enc.crown()], [1, 0, 0xb4]);
  // 3-bit packing is pinned by [1..7,0] -> D1 58 1F (ext.rs)
  const pw = one(frame(0xa2, ['u32', 20], ['u16', 368], ['u16', 376], ['u8', 32], ['u8', 24], ['bytes', [0xd1, 0x58, 0x1f, ...new Array(285).fill(0)]]));
  assert.deepEqual([pw.op, pw.tick, pw.cx, pw.cy, pw.w, pw.h, pw.cells.length], [0xa2, 20, 368, 376, 32, 24, 768]);
  assert.deepEqual([...pw.cells.slice(0, 9)], [1, 2, 3, 4, 5, 6, 7, 0, 0]);
  const mm = one(frame(0xa3, ['u32', 400], ['bytes', [0xd1, 0x58, 0x1f, ...new Array(935).fill(0)]]));
  assert.equal(mm.cells.length, 2500);
  assert.deepEqual([...mm.cells.slice(0, 8)], [1, 2, 3, 4, 5, 6, 7, 0]);
  assert.deepEqual(one(frame(0xa4, ['u32', 2], ['u8', 2], ['str', 'A'], ['u8', 1], ['u32', 50], ['str', 'Bee'], ['u8', 3], ['u32', 40])), {
    op: 0xa4, round: 2, rows: [{ name: 'A', team: 1, points: 50 }, { name: 'Bee', team: 3, points: 40 }],
  });
  // RESUME_TOKEN, byte for byte as ext.rs writes it (its ext_sizes test)
  assert.deepEqual(one(Uint8Array.from([10, 0, 0xa5, 8, 7, 6, 5, 4, 3, 2, 1, 1])), { op: 0xa5, token: 0x0102030405060708n, restored: true });
  assert.deepEqual(one(frame(0xa5, ['u64', (1n << 64n) - 1n], ['u8', 0])), { op: 0xa5, token: (1n << 64n) - 1n, restored: false });
  // PINGED, byte for byte as ext.rs writes it (its ext_sizes test): kind 2, team 3 in bits 4-5, at (5000, 10000)
  assert.deepEqual(one(Uint8Array.from([10, 0, 0xa6, 4, 3, 2, 1, 0x32, 0x88, 0x13, 0x10, 0x27])), { op: 0xa6, id: 0x01020304, kind: 2, team: 3, x: 5000, y: 10_000 });
  assert.throws(() => one(Uint8Array.from([9, 0, 0xa6, 4, 3, 2, 1, 0x32, 0x88, 0x13, 0x10])), 'a short PINGED');
});

test('3-bit unpack is a little-endian bit stream across bytes', () => {
  // 8 values per 3 bytes; check a pattern crossing byte edges: values 5,3,6,1,7,2,4,0 -> sum v<<3i
  const vals = [5, 3, 6, 1, 7, 2, 4, 0];
  let n = 0n;
  vals.forEach((v, i) => (n |= BigInt(v) << BigInt(3 * i)));
  const b = [Number(n & 255n), Number((n >> 8n) & 255n), Number((n >> 16n) & 255n)];
  const m = one(frame(0xa3, ['u32', 0], ['bytes', [...b, ...new Array(935).fill(0)]]));
  assert.deepEqual([...m.cells.slice(0, 8)], vals);
});

test('readFrames carries a split frame in rest', () => {
  const a = enc.move(1, 1, 0), b = enc.use(2);
  const all = Uint8Array.from([...a, ...b]);
  for (let cut = 0; cut <= all.length; cut++) {
    const r1 = readFrames(all.subarray(0, cut));
    const r2 = readFrames(Uint8Array.from([...r1.rest, ...all.subarray(cut)]));
    assert.equal(r1.frames.length + r2.frames.length, 2, `cut ${cut}`);
    assert.equal(r2.rest.length, 0);
  }
});

test('decode ignores unknown opcodes and rejects short payloads', () => {
  assert.equal(decode(0x99, new DataView(new ArrayBuffer(0))), null);
  assert.throws(() => decode(0x87, new DataView(new ArrayBuffer(3))));
});

test('no_zero_length_frames', () => {
  const frames = [enc.hello(''), enc.hello('x'.repeat(300)), enc.move(0, 0, 0), enc.use(0), enc.aim(0, 0), enc.aim(1e9, -1e9), enc.teamPick(0), enc.resume(0n), enc.ping(1)];
  for (const f of frames) {
    const len = f[0] | (f[1] << 8);
    assert.ok(len >= 1);
    assert.equal(f.length, 2 + len);
  }
  assert.throws(() => readFrames(Uint8Array.from([0, 0, 1])));
});

test('net: packs frames into one message and reassembles split server frames', () => {
  const sent = [];
  let ws;
  globalThis.location = { protocol: 'https:', host: 'example.test' };
  globalThis.WebSocket = class {
    static OPEN = 1;
    constructor(url) { ws = this; this.url = url; this.readyState = 0; }
    send(d) { sent.push(d); }
    close() {}
  };
  const got = [];
  const c = connect((f) => got.push(decode(f.op, f.view)));
  assert.equal(ws.url, 'wss://example.test/ws');
  assert.equal(ws.binaryType, 'arraybuffer');
  c.send(enc.aim(1, 2), enc.use(3)); // queued until open
  assert.equal(sent.length, 0);
  ws.readyState = 1;
  ws.onopen();
  assert.equal(sent.length, 1);
  assert.deepEqual([...new Uint8Array(sent[0])], [...enc.aim(1, 2), ...enc.use(3)]);
  const f = frame(0x88, ['u8', 3], ['u8', 15]);
  ws.onmessage({ data: f.slice(0, 2).buffer });
  assert.equal(got.length, 0);
  ws.onmessage({ data: Uint8Array.from([...f.slice(2), ...f]).buffer });
  assert.equal(got.length, 2);
  c.close(); // silently: the caller handles the drop
  assert.equal(ws.onclose, null);
});

test('scores_v2 vector decodes to its fields', () => {
  const v = JSON.parse(readFileSync(new URL('./vectors.json', import.meta.url))).scores_v2;
  const m = one(Uint8Array.from(v.frame));
  assert.equal(m.op, 0xa1);
  assert.deepEqual([m.tick, m.territory, m.players, m.stocking, m.target, m.points, m.rank], [v.tick, v.territory, v.players, v.stocking, v.stocking_target, v.points, v.rank]);
  assert.deepEqual(m.events, v.events);
  assert.deepEqual(m.queen, { x: v.queen[0], y: v.queen[1] }); // only both 0xFFFF mean none
  assert.deepEqual([m.suits, m.volunteer, m.win], [v.pass & 31, true, { team: 2, path: 1 }]);
  assert.deepEqual([m.crowns, m.loads], [[0, 1, 2, 3], [3, 0, 1, 2]]);
  const none = Uint8Array.from(v.frame); none.set([255, 255], 3 + 42);
  assert.equal(one(none).queen, null);
});
