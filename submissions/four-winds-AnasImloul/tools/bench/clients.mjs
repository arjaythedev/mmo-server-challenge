import { setTimeout as wait } from 'node:timers/promises';
import { Reader, Writer } from '../../web/js/net/codec.js';

const recovery = process.argv[2] === 'recovery';
const fixed = process.argv.includes('--fixed');
const counts = { joins: 0, profiles: 0, uses: 0, results: 0, issued: 0, redeemed: 0, denied: 0 };
async function player(i) {
  function hello(name) {
    const join = new Writer(1).str(name).frame();
    if (!fixed) return join;
    const position = new Writer(0xb1).u8(4).f32(500 + i * 275).f32(9600).u8(0).frame();
    return Uint8Array.from([...join, ...position]);
  }

  let token = 0n, key = 'A'.repeat(26);
  async function connect() {
    const ws = new WebSocket('ws://127.0.0.1:8106/ws');
    ws.binaryType = 'arraybuffer';
    ws.onmessage = ({ data }) => {
      const d = new DataView(data);
      for (let n = 0; n < d.byteLength; ) {
        const end = n + 2 + d.getUint16(n, true);
        const op = d.getUint8(n + 2), r = new Reader(d, n + 3, end);
        if (op === 160) { token = r.u64(); counts.profiles++; }
        if (op === 133) counts.results++;
        if (op === 183) {
          const action = r.u8(), status = r.u8();
          if (status) counts.denied++;
          else if (action === 1) { key = r.str(); counts.issued++; }
          else if (action === 7) { token = r.u64(); key = r.str(); counts.redeemed++; }
        }
        n = end;
      }
    };
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error('Bridge unavailable'));
    });
    return ws;
  }

  await wait(600 + i * 45);
  for (let cycle = 0; cycle < 2; cycle++) {
    const ws = await connect();
    ws.send(new Writer(160).u64(token).frame());
    ws.send(hello('Save' + i));
    counts.joins++;
    await wait(800);
    if (recovery) ws.send(new Writer(175).u8(1).frame());
    for (let k = 1; k <= (fixed ? 13 : 36); k++) {
      ws.send(new Writer(3).u32(k).frame());
      counts.uses++;
      await wait(1100);
    }
    ws.close();
    await wait(550);
    const guest = await connect();
    guest.send(hello('Guest' + i));
    await wait(250);
    if (recovery) guest.send(new Writer(175).u8(7).str(key).frame());
    await wait(900);
    guest.close();
  }
}

await Promise.all(Array.from({ length: 32 }, (_, i) => player(i)));
console.log(JSON.stringify(counts));
