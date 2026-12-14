import assert from "node:assert/strict";
import { TipReader } from "../web/tips.js";

const self = 0x10020;
const tick = 19;
const reader = new TipReader();
const tips = [];
const show = (...event) => tips.push(event);
const state = new DataView(new ArrayBuffer(6 + 103 * 13));
state.setUint32(0, tick, true);
state.setUint16(4, 103, true);
for (let i = 0; i < 103; ++i) state.setUint32(6 + 13 * i, 0x20000 + i, true);

function finish(flags, when = tick) {
  const end = new DataView(new ArrayBuffer(18));
  end.setUint32(0, when, true);
  end.setUint8(16, flags);
  reader.read(0x87, end, self, show);
}
for (let offset = 1; offset <= 103; ++offset) {
  const peer = 0x20000 + 103 - offset;
  for (const direction of [0, 128]) {
    reader.read(0x82, state, self, show);
    finish(offset | direction);
    assert.deepEqual(tips.pop(), direction ? [peer, self, tick] : [self, peer, tick]);
  }
}
for (let staff = 0; staff < 15; ++staff) {
  finish(0x70 + staff);
  assert.deepEqual(tips.pop(), [self, 0xffff0000 + staff, tick]);
}
for (let patch = 1; patch <= 8; ++patch) {
  finish(0x80 | (0x67 + patch));
  assert.deepEqual(tips.pop(), [self ^ patch, self, tick]);
}
const peer = new DataView(new ArrayBuffer(4));
peer.setUint32(0, (0xfffe0042 ^ self) >>> 0, true);
for (const direction of [0, 128]) {
  reader.read(0xa5, peer, self, show);
  finish(0x7f | direction);
  assert.deepEqual(tips.pop(), direction ? [0xfffe0042, self, tick] : [self, 0xfffe0042, tick]);
}
for(let index=15;index<20;index++){
  const target=(0xffff0000+index)>>>0;
  peer.setUint32(0,(self^target)>>>0,true);
  reader.read(0xa5,peer,self,show);finish(0x7f);
  assert.deepEqual(tips.pop(),[self,target,tick]);
}
for (const patch of [0x81, 0xf145, 0x70125a]) {
  const n = Math.ceil((32 - Math.clz32(patch)) / 8);
  const data = new DataView(new ArrayBuffer(n));
  for (let i = 0; i < n; ++i) data.setUint8(i, patch >>> (8 * i));
  reader.read(0xa5, data, self, show);
  finish(0x7f);
  assert.deepEqual(tips.pop(), [self, (self ^ patch) >>> 0, tick]);
}
const legacy = new DataView(new ArrayBuffer(12));
for (const [i, v] of [self, 0xffff000b, tick].entries()) legacy.setUint32(i * 4, v, true);
reader.read(0xa5, legacy, self, show);
assert.deepEqual(tips.pop(), [self, 0xffff000b, tick]);

// Drop another segment, the final datagram, or the entire preceding tick.
reader.read(0x82, state, self, show);
finish(1, tick + 1);
finish(0xff);
reader.read(0x82, peer, self, show);
finish(0x7f);
reader.read(0x82, state, self, show);
finish(0xf0);
reader.read(0x82, state, self, show);
finish(0);
reader.read(0x82, state, self, show);
finish(0x80);
finish(1);
assert.deepEqual(tips, []);
