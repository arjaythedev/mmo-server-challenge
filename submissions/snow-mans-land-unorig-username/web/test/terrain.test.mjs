import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ROOF_CELLS, ROOF_SIZE, ROOFTOPS } from '../js/forecast.js';

test('the rooftop constants mirror terrain.txt', () => {
  const lines = readFileSync(new URL('../../terrain.txt', import.meta.url), 'utf8').trimEnd().split('\n');
  assert.deepEqual(lines.slice(0, 2), ['free 3', 'hotspot 2'], 'the ring lands only where layer 1 is allowed');
  const rows = lines.slice(2), pad = (i) => ROOF_CELLS.some((p) => i >= p && i < p + ROOF_SIZE);
  assert.equal(rows.length, 400);
  rows.forEach((row, r) => {
    assert.equal(row.length, 400);
    const want = Array.from({ length: 400 }, (_, c) => (pad(r) && pad(c) ? '3' : '1')).join('');
    assert.equal(row, want, `row ${r}`);
  });
  assert.equal(ROOFTOPS.length, 9);
  for (const { x, y, w } of ROOFTOPS) assert.equal(rows[y / 25][x / 25] + rows[(y + w) / 25 - 1][(x + w) / 25 - 1], '33', `rooftop at ${x}, ${y}`);
});
