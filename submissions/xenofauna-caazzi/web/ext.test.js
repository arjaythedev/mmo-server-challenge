'use strict';

const test = require('node:test');
const assert = require('node:assert');
const ext = require('./ext.js');
const proto = require('./proto.js');

function hex(b) {
  return Buffer.from(b).toString('hex');
}

test('GAME_HELLO is an empty 0xA0 frame', () => {
  const f = ext.encodeGameHello();
  assert.equal(f.length, 3);
  assert.equal(hex(f), '0100a0');
});

test('SCAN encodes a little-endian u32 sequence', () => {
  assert.equal(hex(ext.encodeScan(0x01020304)), '0500a304030201');
  assert.equal(hex(ext.encodeScan(1)), '0500a301000000');
});

test('decodes GAME_ACK version and flags', () => {
  assert.deepEqual(ext.decodeGameAck(new Uint8Array([2, 1])), { version: 2, flags: 1 });
  assert.deepEqual(ext.decodeGameAck(new Uint8Array([2, 0])), { version: 2, flags: 0 });
  assert.equal(ext.decodeGameAck(new Uint8Array([2])), null);
  assert.equal(ext.decodeGameAck(new Uint8Array(0)), null);
});

test('extension frames use the core envelope', () => {
  const stream = proto.concat([ext.encodeGameHello(), ext.encodeScan(0x01020304)]);
  const { frames, consumed } = proto.decodeFrames(stream);
  assert.equal(consumed, stream.length);
  assert.equal(frames.length, 2);
  assert.equal(frames[0].op, 0xa0);
  assert.equal(frames[0].payload.length, 0);
  assert.equal(frames[1].op, 0xa3);
  assert.deepEqual(Array.from(frames[1].payload), [4, 3, 2, 1]);
});
