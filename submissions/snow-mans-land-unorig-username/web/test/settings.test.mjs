import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSettings, saveSettings, menuRows, pickRow } from '../js/pixel/settings.js';
import { PRESETS } from '../js/pixel/crt.js';

const DEFAULT = { preset: 'Punchy', frame: true };
const mem = () => { const m = {}; return { getItem: (k) => m[k] ?? null, setItem: (k, v) => { m[k] = String(v); } }; };

test('settings survive bad storage', () => {
  assert.deepEqual(loadSettings(null), DEFAULT);
  assert.deepEqual(loadSettings(undefined), DEFAULT);
  assert.deepEqual(loadSettings({ getItem: () => { throw new Error('blocked'); } }), DEFAULT);
  for (const junk of ['{not json', '42', 'null', '"x"', '[]']) assert.deepEqual(loadSettings({ getItem: () => junk }), DEFAULT);
  assert.doesNotThrow(() => saveSettings(null, DEFAULT));
  assert.doesNotThrow(() => saveSettings({ setItem: () => { throw new Error('quota'); } }, DEFAULT));
});

test('an unknown preset name falls back to Punchy; a bad frame value means on', () => {
  assert.deepEqual(loadSettings({ getItem: () => JSON.stringify({ preset: 'Storybook', frame: 'no' }) }), DEFAULT);
  assert.deepEqual(loadSettings({ getItem: () => JSON.stringify({ preset: 'constructor', frame: false }) }), { preset: 'Punchy', frame: false });
});

test('saved settings load back', () => {
  const st = mem();
  saveSettings(st, { preset: 'CRT off', frame: false });
  assert.deepEqual(loadSettings(st), { preset: 'CRT off', frame: false });
});

test('the menu lists the five presets then the TV frame, and a pick applies to the settings', () => {
  const rows = menuRows({ preset: 'Punchy', frame: true });
  assert.deepEqual(rows.slice(0, 5), Object.keys(PRESETS));
  assert.equal(rows[5], 'TV frame: on');
  assert.equal(menuRows({ preset: 'Punchy', frame: false })[5], 'TV frame: off');
  assert.deepEqual(pickRow({ preset: 'Punchy', frame: true }, 3), { preset: 'Warm vintage', frame: true });
  assert.deepEqual(pickRow({ preset: 'Punchy', frame: true }, 5), { preset: 'Punchy', frame: false });
});
