// Writes web/test/vectors.json: pitch and poach games played by a scripted player in the JS sims.
// `cargo test -p tide` replays them in Rust and must match bit for bit.  Run: node web/test/vectors.mjs
import { writeFileSync } from 'node:fs';
import { opportunity, HOTSPOT_REGION } from '../game/rules.js';
import { readFileSync } from 'node:fs';
import { pitchPhysics, poachParams, PitchSim, PoachSim, mulberry32, replayPitch, replayPoach, KEY_PITCH, KEY_LEFT, KEY_RIGHT } from '../game/sims.js';
const PP = poachParams(JSON.parse(readFileSync(new URL('../../data/ceo.json', import.meta.url))).poach.sim);

function playPitch(seed, skill) {
  const sim = new PitchSim(seed, 5400, PH), r = mulberry32(seed ^ 0x9e3779b9), inputs = [];
  let keys = 0;
  while (sim.status === 'playing') {
    let k = r() < 0.85 ? KEY_PITCH : 0;
    const lean = sim.wobble + sim.vel * 3;
    if (r() < skill) { if (lean > 2) k |= KEY_LEFT; else if (lean < -2) k |= KEY_RIGHT; }
    else if (r() < 0.2) k |= r() < 0.5 ? KEY_LEFT : KEY_RIGHT;
    if (k !== keys && r() < 0.6) { keys = k; inputs.push([sim.step, keys]); }
    sim.tick(keys);
  }
  return { inputs, end: sim.step };
}

function playPoach(seed, skill, quitAt) {
  const sim = new PoachSim(seed, 1200, PP), r = mulberry32(seed ^ 0x85ebca6b), inputs = [], ev = [];
  while (!sim.done && sim.step < quitAt) {
    for (let c = 0; c < 9; c++) {
      const o = sim.cells[c];
      if (o && r() < skill * 0.1 && (o.role !== 'hr' || r() < 0.15)) { inputs.push([sim.step, c]); sim.whack(c, ev); }
    }
    if (r() < 0.01) { const c = Math.floor(r() * 9); inputs.push([sim.step, c]); sim.whack(c, ev); }
    sim.tick(ev);
  }
  return { inputs, end: Math.min(quitAt, sim.step) };
}

const PH = pitchPhysics(JSON.parse(readFileSync(new URL('../../data/ceo.json', import.meta.url))).pitch.physics);
const bits = x => { const d = new DataView(new ArrayBuffer(8)); d.setFloat64(0, x); return d.getBigUint64(0).toString(16); };
const pitch = [], poach = [];
for (let i = 0; i < 40; i++) {
  const seed = (Math.imul(i + 1, 2654435761) >>> 0);
  const played = playPitch(seed, 0.3 + (i % 8) * 0.1);
  const end = i % 10 === 9 ? Math.floor(played.end / 2) : played.end;
  const inputs = played.inputs.filter(x => x[0] <= end);
  const s = replayPitch(seed, 5400, PH, inputs, end);
  pitch.push({ seed, inputs, end, step: s.step, status: s.status === 'playing' ? 'playing' : s.status === 'timedout' ? 'timedout' : s.status, grade: s.grade(), bits: [s.height, s.larp, s.wobble].map(bits) });
}
// pitches that start well, then drift outside the green without pitching until the LARP Meter runs dry
for (let found = 0, tries = 0; found < 3 && tries < 5000; tries++) {
  const seed = Math.imul(tries + 101, 2654435761) >>> 0, r = mulberry32(seed), sim = new PitchSim(seed, 5400, PH), inputs = [];
  let keys = -1;
  while (sim.status === 'playing' && sim.step < 1500) {
    const lean = sim.wobble + sim.vel * 3, early = sim.step < 60, target = early ? 0 : 35 + r() * 15;
    let k = early ? KEY_PITCH : 0;
    if (lean > target + 3) k |= KEY_LEFT; else if (lean < target - 3) k |= KEY_RIGHT;
    if (k !== keys) { keys = k; inputs.push([sim.step, k]); }
    sim.tick(k);
  }
  if (sim.status !== 'drained') continue;
  found++;
  pitch.push({ seed, inputs, end: sim.step, step: sim.step, status: 'drained', grade: 0, bits: [sim.height, sim.larp, sim.wobble].map(bits) });
}
for (let i = 0; i < 30; i++) {
  const seed = (Math.imul(i + 7, 2246822519) >>> 0);
  const { inputs, end } = playPoach(seed, 0.2 + (i % 6) * 0.15, i % 7 === 6 ? 500 : 1200);
  const s = replayPoach(seed, 1200, inputs, end, PP);
  poach.push({ seed, inputs, end, interns: s.interns, devs: s.devs, lawsuits: s.lawsuits, max_combo: s.maxCombo });
}
const solidRows = readFileSync(new URL('../../data/city.txt', import.meta.url), 'utf8').split('\n');
const solid = (x, y) => solidRows[Math.min(399, Math.floor(y / 25))][Math.min(399, Math.floor(x / 25))] === '1';
const oppCfg = JSON.parse(readFileSync(new URL('../../data/ceo.json', import.meta.url))).opportunities, opps = [];
for (let i = 0; i < 300; i++) {
  const seed = Math.imul(i + 3, 0x9e3779b1) >>> 0, w = i * 37 + 5, hot = { x: Math.fround(200 + i * 163.7), y: Math.fround(9800 - i * 151.3) };
  const region = i % 5 === 0 ? HOTSPOT_REGION : (i * 211) % 1600, k = i % 3 === 0 ? 0 : i % 7;
  const o = opportunity(oppCfg, seed, w, region, k, hot, 10000, solid);
  opps.push({ seed, w, region, k, hot: [hot.x, hot.y], opp: o && [o.id, o.x, o.y, o.kind] });
}
const r = mulberry32(42);
const mulberry = [r(), r(), r()];
writeFileSync(new URL('./vectors.json', import.meta.url), JSON.stringify({ mulberry, pitch, poach, opps }) + '\n');
const tally = a => a.reduce((m, x) => (m[x] = (m[x] || 0) + 1, m), {});
console.log('pitch:', tally(pitch.map(p => `${p.status}/${p.grade}`)), 'poach hires:', poach.map(p => p.interns + p.devs).join(' '), 'mulberry(42):', mulberry);
