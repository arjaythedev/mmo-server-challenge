import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Reader, Writer } from './codec.js';

const read = (frame: Uint8Array<ArrayBuffer>) => new Reader(new DataView(frame.buffer), 3, frame.length);

test('a frame is its length (opcode and payload), the opcode, then the payload, little-endian', () => {
  assert.deepEqual([...new Writer(0x02).u32(0x01020304).frame()], [5, 0, 0x02, 4, 3, 2, 1]);
});

test('every field written reads back', () => {
  const f = new Writer(0xa0).u8(200).u16(0xbeef).u32(0xf0000001).u64('18446744073709551615').f32(-12.5).str('Wildbond é').u8(7).frame();
  assert.equal(f[2], 0xa0);
  const r = read(f);
  assert.equal(r.u8(), 200);
  assert.equal(r.u16(), 0xbeef);
  assert.equal(r.u32(), 0xf0000001);
  assert.equal(r.u64(), 18446744073709551615n);
  assert.equal(r.f32(), -12.5);
  assert.equal(r.str(), 'Wildbond é');
  assert.equal(r.u8(), 7);
  assert.equal(r.end, f.length);
});

test('u8 and u16 keep only their low bits; u64 takes a number, a bigint or a decimal string', () => {
  const r = read(new Writer(1).u8(0x1ff).u16(0x12345).u64(5).u64(6n).u64('7').frame());
  assert.equal(r.u8(), 0xff);
  assert.equal(r.u16(), 0x2345);
  assert.deepEqual([r.u64(), r.u64(), r.u64()], [5n, 6n, 7n]);
});

test('a string is cut to 255 bytes', () => {
  const f = new Writer(1).str('x'.repeat(300)).frame();
  assert.equal(f.length, 3 + 1 + 255);
  assert.equal(read(f).str(), 'x'.repeat(255));
});

test('a list reads n items with the function given', () => {
  const r = read(new Writer(1).u16(1).u16(2).u16(3).frame());
  assert.deepEqual(r.list(3, (x) => x.u16()), [1, 2, 3]);
});
