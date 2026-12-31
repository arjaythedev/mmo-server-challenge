import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cast, drills } from "../web/arena/cast.js";
import { guns } from "../web/arena/roster.js";
import { clearLine, inPillar } from "../web/arena/geometry.js";
import { createDrill, stepDrill } from "../web/arena/solo.js";

const idle = { buttons: 0, yaw: 0, horizon: 0, gun: 2 };
assert.throws(() => createDrill("duel"));
const defs = readFileSync(new URL("../arsenal.h", import.meta.url), "utf8");
const arms = [...defs.matchAll(/ARM\("([^"]+)",\s*(\w+),\s*(\d+),\s*(\d+),\s*(\d+),\s*(\d+)\)/g)].map(
  ([, name, kind, ...stats]) => [name, kind.toLowerCase(), ...stats.map(Number)],
);
assert.deepEqual(guns, arms);
for (const mode of Object.keys(drills)) {
  const s = createDrill(mode),
    kinds = new Set(),
    waves = new Set();
  while (!s.result && s.tick < 2401) {
    const live = s.mobs.filter((m) => m.hp);
    assert(live.length <= 3);
    live.forEach((m) => kinds.add(m.kind));
    waves.add(s.wave);
    let closest = live
      .filter((m) => clearLine(s.x, s.y, m.x, m.y))
      .sort((a, b) => Math.hypot(s.x - a.x, s.y - a.y) - Math.hypot(s.x - b.x, s.y - b.y))[0];
    stepDrill(s, {
      buttons: closest ? 16 : 0,
      yaw: closest ? Math.atan2(closest.x - s.x, closest.y - s.y) : 0,
      horizon: 0,
      gun: 5,
    });
  }
  assert.equal(s.result, drills[mode].win);
  assert.equal(kinds.size, 6);
  assert.deepEqual([...waves], [1, 2, 3]);
  if (mode === "lantern") assert.equal(s.tick, 1200);
  else assert.equal(s.kills, 7);
  const state = JSON.stringify(s);
  stepDrill(s, idle);
  assert.equal(JSON.stringify(s), state);
}
function practice(kind = 0) {
  const s = createDrill("boarding");
  s.mobs = s.mobs.slice(0, 1);
  const m = s.mobs[0];
  Object.assign(m, { x: 0, y: -42, kind, hp: 250, chilled: 240 });
  return [s, m];
}
for (const [id, [name, effect]] of guns.entries()) {
  const [s, m] = practice();
  if (effect === "orb") m.y = 82;
  if (effect === "mine") m.y = s.y + 28;
  for (let i = 0; i < 30; i++) stepDrill(s, { ...idle, gun: id, buttons: i === 0 ? 16 : 0 });
  assert(m.hp < 250, name + " must reach a visible boarder");
  assert.equal(s.shots, 1);
}
for (const [id, status] of [
  [15, "small"],
  [18, "chilled"],
  [19, "large"],
]) {
  const [s, m] = practice();
  m.chilled = 0;
  for (let i = 0; i < 4; i++) stepDrill(s, { ...idle, gun: id, buttons: i === 0 ? 16 : 0 });
  assert(m[status] > 0);
}
const [sheltered, hidden] = practice();
sheltered.x = 78;
hidden.x = 78;
hidden.y = 68;
for (let i = 0; i < 30; i++) stepDrill(sheltered, { ...idle, buttons: 16, gun: 6 });
assert.equal(hidden.hp, 250);
assert(!clearLine(78, -82, 78, 68));
const [legs] = practice();
for (let i = 0; i < 45; i++) stepDrill(legs, { ...idle, buttons: 8 });
assert.equal(legs.x, 138);
legs.x = 78;
for (let i = 0; i < 32; i++) {
  stepDrill(legs, { ...idle, buttons: 1 });
  assert(!inPillar(legs.x, legs.y));
}
assert(legs.y < 0);
for (let i = 0; i < 6; i++) {
  const [s, m] = practice(i);
  m.chilled = 0;
  m.ready = 0;
  m.y = s.y + (i === 1 ? 29 : 88);
  for (let n = 0; n < 120; n++) stepDrill(s, idle);
  assert(s.hp < 100, cast[i].name + " should force the player to move");
}
const [escaped, charger] = practice(1);
charger.chilled = 0;
charger.ready = 0;
charger.y = escaped.y + 28;
stepDrill(escaped, idle);
assert(charger.tell > 0);
for (let i = 0; i < 7; i++) stepDrill(escaped, { ...idle, buttons: 8 });
assert.equal(escaped.hp, 100, "sidestep a committed charge");
const [splash, m] = practice();
splash.mobs.push({ ...m, id: 9, x: 15 });
for (let i = 0; i < 4; i++) stepDrill(splash, { ...idle, buttons: i === 0 ? 16 : 0, gun: 6 });
assert(
  splash.mobs.every((m) => m.hp < 250),
  "both exposed boarders take splash damage",
);
const timed = createDrill("boarding");
timed.ticks = 1;
stepDrill(timed, idle);
assert.equal(timed.result, "Time at the bell");
const quiet = createDrill("lantern");
while (!quiet.result) stepDrill(quiet, idle);
assert.equal(quiet.result, "Overrun");
assert(quiet.tick < 1200);
console.log(
  "All 20 weapons, six attackers, cover, splash, dodge, status effects, waves, watch, victory, timeout and defeat passed.",
);
