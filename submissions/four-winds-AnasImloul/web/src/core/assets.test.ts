import assert from 'node:assert/strict';
import { test } from 'node:test';
import { relativeTo } from './assets.js';

/** The compiled modules' root: this test runs from <root>/core/assets.test.js. */
const JS = new URL('../', import.meta.url).href, SRC = new URL('../src/', JS).href;

test('a module finds its own files in the matching source folder', () => {
  const own = relativeTo(new URL('features/hud/index.js', JS).href);
  assert.equal(own.html('vitals/vitals.html').path, `${SRC}features/hud/vitals/vitals.html`);
  assert.equal(own.css('hud.css').path, `${SRC}features/hud/hud.css`);
  assert.equal(own.png('../map/assets/map.png').path, `${SRC}features/map/assets/map.png`);
});

test('a module at the root of the sources finds files beside it', () => {
  assert.equal(relativeTo(new URL('main.js', JS).href).json('x.json').path, `${SRC}x.json`);
});

test('a module outside the compiled tree is refused', () => {
  assert.throws(() => relativeTo('https://elsewhere.test/js/x.js'));
});
