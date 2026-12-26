import { test } from 'node:test';
import assert from 'node:assert/strict';
import { POSES, sprite, spriteSize } from '../js/pixel/sprites.js';
import { teamRamp } from '../js/pixel/palette.js';
import { ROLE } from '../js/roles.js';

// a canvas stand-in whose context records fillRect calls as [x, y, w, h, fillStyle]; made counts every canvas built
let made = 0;
const fakeCanvas = () => {
  made++;
  const c = { width: 300, height: 150, rects: [] };
  const g = { canvas: c, fillStyle: '#000', fillRect: (x, y, w, h) => c.rects.push([x, y, w, h, g.fillStyle]) };
  c.getContext = () => g;
  return c;
};
const ROLES = [ROLE.ELF, ROLE.QUEEN, ROLE.YETI];

test('poses are the ten the animator picks from', () => {
  assert.deepEqual(POSES, ['idle', 'walk0', 'walk1', 'walk2', 'walk3', 'throw0', 'throw1', 'throw2', 'out', 'carry']);
});

test('spriteSize per role', () => {
  assert.deepEqual(spriteSize(ROLE.ELF), { w: 12, h: 16 });
  assert.deepEqual(spriteSize(ROLE.QUEEN), { w: 14, h: 20 });
  assert.deepEqual(spriteSize(ROLE.YETI), { w: 18, h: 20 });
});

test('same key returns the same canvas object, sized to the role', () => {
  const a = sprite(ROLE.QUEEN, 'walk1', 2, -1, fakeCanvas);
  assert.equal(sprite(ROLE.QUEEN, 'walk1', 2, -1, fakeCanvas), a);
  assert.notEqual(sprite(ROLE.QUEEN, 'walk1', 2, 1, fakeCanvas), a);
  assert.equal(a.width, 14);
  assert.equal(a.height, 20);
});

test('every team, role, pose and facing builds at most 240 canvases, each once', () => {
  const before = made;
  for (let pass = 0; pass < 2; pass++)
    for (let team = 0; team < 4; team++) for (const role of ROLES) for (const pose of POSES) for (const f of [1, -1]) {
      const c = sprite(role, pose, team, f, fakeCanvas), { w, h } = spriteSize(role);
      assert.ok(c.rects.length > 0, `${role} ${pose} draws something`);
      assert.ok(c.rects.every(([x, y, rw, rh]) => x >= 0 && y >= 0 && x + rw <= w && y + rh <= h), `${role} ${pose} stays inside`);
    }
  assert.ok(made - before <= 240);
});

test('a team-0 Elf has team 0 base pixels and none of team 1', () => {
  const colours = new Set(sprite(ROLE.ELF, 'idle', 0, 1, fakeCanvas).rects.map((r) => r[4]));
  assert.ok(colours.has(teamRamp(0).base));
  for (const c of Object.values(teamRamp(1))) assert.ok(!colours.has(c));
});

test('facing -1 mirrors facing 1', () => {
  const px = (c) => c.rects.flatMap(([x, y, w, , s]) => Array.from({ length: w }, (_, i) => `${x + i},${y},${s}`));
  const r = new Set(px(sprite(ROLE.YETI, 'throw0', 3, 1, fakeCanvas)));
  const l = px(sprite(ROLE.YETI, 'throw0', 3, -1, fakeCanvas)).map((p) => { const [x, y, s] = p.split(','); return `${17 - x},${y},${s}`; });
  assert.equal(l.length, r.size);
  assert.ok(l.every((p) => r.has(p)));
});
