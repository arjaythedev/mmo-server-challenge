'use strict';

const test = require('node:test');
const assert = require('node:assert');
const proto = require('./proto.js');

function bytes(hex) {
  return new Uint8Array(Buffer.from(hex, 'hex'));
}
function hex(b) {
  return Buffer.from(b).toString('hex');
}

test('decodeFrames splits whole frames and leaves a partial tail', () => {
  const a = bytes('030088030f'); // REJECT 3 15
  const b = bytes('030088040f'); // REJECT 4 15
  const stream = proto.concat([a, b, bytes('050087')]);
  const { frames, consumed } = proto.decodeFrames(stream);
  assert.equal(frames.length, 2);
  assert.equal(consumed, a.length + b.length);
  assert.equal(frames[0].op, proto.OP.REJECT);
  assert.equal(frames[1].op, proto.OP.REJECT);
});

test('decodes WELCOME', () => {
  const frame = bytes('150081010000000000000000509a44009412450343415a');
  const { frames } = proto.decodeFrames(frame);
  const { op, msg } = proto.decodeServer(frames[0].op, frames[0].payload);
  assert.equal(op, proto.OP.WELCOME);
  assert.deepEqual(msg, { id: 1, tick: 0, x: 1234.5, y: 2345.25, name: 'CAZ' });
});

test('decodes STATE with 13-byte records', () => {
  const frame = bytes('210082000000000200010000000000c942004048430302000000000096430000c84300');
  const { frames } = proto.decodeFrames(frame);
  const { msg } = proto.decodeServer(frames[0].op, frames[0].payload);
  assert.equal(msg.tick, 0);
  assert.deepEqual(msg.records, [
    { id: 1, x: 100.5, y: 200.25, flags: 3 },
    { id: 2, x: 300, y: 400, flags: 0 },
  ]);
});

test('decodes LEAVE, INFO, RESULT, HOTSPOT, TICK_END, REJECT', () => {
  const cases = [
    ['0f00830700000002000100000002000000', { tick: 7, ids: [1, 2] }],
    ['0a008407000000044e6f7661', { id: 7, name: 'Nova' }],
    ['0f00850200000001000600000000000000', { seq: 2, outcome: 1, balance: 6 }],
    ['1100860000000000509a440094124500004843', { tick: 0, x: 1234.5, y: 2345.25, radius: 200 }],
    ['130087090000000400000000449c450082bb450300', { tick: 9, lastMoveSeq: 4, x: 5000.5, y: 6000.25, flags: 3, layer: 0 }],
    ['030088030f', { op: 3, reason: 15 }],
  ];
  for (const [h, want] of cases) {
    const { frames } = proto.decodeFrames(bytes(h));
    const { msg } = proto.decodeServer(frames[0].op, frames[0].payload);
    assert.deepEqual(msg, want, h);
  }
});

test('extension opcodes pass through as raw payload', () => {
  const payload = bytes('0102');
  const { msg } = proto.decodeServer(0xa1, payload);
  assert.equal(hex(msg), '0102');
  assert.equal(proto.decodeServer(0x05, payload), null);
});

test('encodes client frames exactly', () => {
  assert.equal(hex(proto.encodeHello('Nova')), '060001044e6f7661');
  assert.equal(hex(proto.encodeMove(7, 0.6, 0.8)), '0d0002070000009a99193fcdcc4c3f');
  assert.equal(hex(proto.encodeUse(9)), '05000309000000');
  assert.equal(hex(proto.encodeLayer(11, 2)), '0600040b00000002');
});

test('hello name truncates at 255 bytes', () => {
  const f = proto.encodeHello('x'.repeat(300));
  const { frames } = proto.decodeFrames(f);
  const r = new proto.Cursor(frames[0].payload);
  assert.equal(r.u8(), 255);
});
