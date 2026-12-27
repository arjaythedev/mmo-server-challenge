import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Bus } from '../core/events.js';
import { Writer } from './codec.js';
import { Connection } from './connection.js';

/** Stands in for the browser's WebSocket: the test plays the server. */
class Socket {
  static last: Socket;
  readyState = 1;
  binaryType = '';
  sent: number[][] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: ArrayBuffer }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) { Socket.last = this; }
  send(b: Uint8Array): void { this.sent.push([...b]); }
  deliver(bytes: number[]): void { this.onmessage!({ data: new Uint8Array(bytes).buffer }); }
}
Object.defineProperty(globalThis, 'WebSocket', { value: Socket, configurable: true });
Object.defineProperty(globalThis, 'location', { value: { protocol: 'http:', host: 'isle.test' }, configurable: true });

function connected() {
  const bus = new Bus(), net = new Connection(bus), got: [number, string][] = [];
  net.receive(0x84, (r) => got.push([r.u32(), r.str()]));
  net.connect('Ada');
  return { bus, net, got, socket: Socket.last };
}

const info = (id: number, name: string) => [...new Writer(0x84).u32(id).str(name).frame()];

test('connects to /ws on the page\'s host and says HELLO with the name once open', () => {
  const { socket } = connected();
  assert.equal(socket.url, 'ws://isle.test/ws');
  assert.equal(socket.binaryType, 'arraybuffer');
  socket.onopen!();
  assert.deepEqual(socket.sent, [[...new Writer(0x01).str('Ada').frame()]]);
});

test('a frame split across messages is read once it is whole, at any split', () => {
  const frame = info(7, 'Wren');
  for (let cut = 1; cut < frame.length; cut++) {
    const { socket, got } = connected();
    socket.deliver(frame.slice(0, cut));
    assert.deepEqual(got, [], `cut at ${cut}`);
    socket.deliver(frame.slice(cut));
    assert.deepEqual(got, [[7, 'Wren']], `cut at ${cut}`);
  }
});

test('several frames in one message are read in order, and a trailing part waits for the rest', () => {
  const { socket, got } = connected(), third = info(3, 'Cy');
  socket.deliver([...info(1, 'Ann'), ...info(2, 'Bo'), ...third.slice(0, 4)]);
  assert.deepEqual(got, [[1, 'Ann'], [2, 'Bo']]);
  socket.deliver(third.slice(4));
  assert.deepEqual(got, [[1, 'Ann'], [2, 'Bo'], [3, 'Cy']]);
});

test('a frame nobody reads is skipped without losing the next one', () => {
  const { socket, got } = connected();
  socket.deliver([...new Writer(0xee).u32(9).frame(), ...info(4, 'Dee')]);
  assert.deepEqual(got, [[4, 'Dee']]);
});

test('a refusal reaches net:rejected by intent and reason unless its handler keeps it quiet, and says whether it was explained', () => {
  const { bus, net, socket } = connected(), seen: unknown[] = [];
  bus.on('net:rejected', (m) => seen.push(m));
  net.name({ chat: 0xa8, consume: 0xa5 });
  net.onRefused('chat', (reason) => (reason === 'too-fast' ? 'quiet' : reason === 'bad-input'));
  socket.deliver([...new Writer(0x88).u8(0xa8).u8(7).frame(), ...new Writer(0x88).u8(0xa8).u8(8).frame(), ...new Writer(0x88).u8(0xa8).u8(9).frame(), ...new Writer(0x88).u8(0xa5).u8(13).frame()]);
  assert.deepEqual(seen, [{ intent: 'chat', reason: 'bad-input', handled: true }, { intent: 'chat', reason: 'owned', handled: false }, { intent: 'consume', reason: 'other', handled: false }]);
});
