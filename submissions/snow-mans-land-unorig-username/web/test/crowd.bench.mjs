// Microbench: the JS cost of one draw() frame with n players within 150 units of you, on a context that draws nothing.
// You are a Queen (only enemy carriers within 80 are prey, every enemy Yeti a threat) or a Yeti (most enemies within 60 are threats). Rasterising is the
// browser's share and is not in it.
//   node web/test/crowd.bench.mjs [n] [js dir, default ../js/] [queen | yeti]
import { pathToFileURL } from 'node:url';
import { stubContext } from './canvas-stub.mjs';

const n = +(process.argv[2] || 1000), dir = process.argv[3] ? pathToFileURL(process.argv[3] + '/').href : new URL('../js/', import.meta.url).href;
const { draw } = await import(dir + 'render.js'), { namedIds, ROLE } = await import(dir + 'roles.js');
let seed = 1;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const me = { id: 1, name: 'me', x: 5000, y: 5000, role: process.argv[4] === 'yeti' ? ROLE.YETI : ROLE.QUEEN, team: 0, out: false, flashAt: -Infinity };
const ents = Array.from({ length: n }, (_, i) => {
  const r = 150 * Math.sqrt(rnd()), a = 2 * Math.PI * rnd();
  return { id: 100 + i, name: `bot${i}`, team: i % 4, role: i < 4 ? ROLE.QUEEN : i % 25 ? ROLE.ELF : ROLE.YETI, out: false, gift: i % 7 === 0, x: 5000 + r * Math.cos(a), y: 5000 + r * Math.sin(a), flashAt: -Infinity };
});
const mk = () => ({ width: 0, height: 0, getContext: () => stubContext(false) }); // a canvas stand-in, so sprite blits are in the frame
const g = stubContext(false), s = { w: 1920, h: 1080, cam: [5000, 5000], time: 0, self: me, ents, drop: { x: 5000, y: 5000, r: 200 }, next: null, overlays: [], makeCanvas: mk };
function run(frames, fn) {
  const t = [];
  for (let f = 0; f < frames; f++) {
    for (const e of ents) { e.x += rnd() * 2 - 1; e.y += rnd() * 2 - 1; } // a little motion, so the depth sort has work
    const t0 = performance.now(); fn(); t.push(performance.now() - t0);
  }
  t.sort((a, b) => a - b);
  return `mean ${(t.reduce((a, b) => a + b, 0) / frames).toFixed(3)} ms, p99 ${t[Math.floor(frames * 0.99)].toFixed(3)} ms`;
}
const frame = () => { g.rec.texts.length = 0; g.rec.alphas.length = 0; s.time += 16; draw(g, s); };
run(300, frame); // warm up
console.log(`n=${n} ${process.argv[4] || 'queen'} draw(): ${run(2000, frame)}`);
console.log(`n=${n} namedIds(): ${run(2000, () => namedIds(me, ents))}`);
console.log(`last frame: ${g.rec.texts.filter((t) => t[0] === '+').length} badges`); // names are pixel text (fillRect), not counted here
