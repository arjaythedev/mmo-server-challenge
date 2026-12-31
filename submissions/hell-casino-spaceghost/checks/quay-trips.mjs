// Exercise all directed trips between platform cell centres on neighbouring
// quays. Use the server's five-unit step and the lobby's signed MOVE heading.
// This measures travel while moving. Time waiting for a stop or for network
// confirmation depends on the client, so report the number of legs as well.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { boardwalk } from "../web/boardwalk.js";

const map = readFileSync(process.argv[2] || new URL("../terrain.txt", import.meta.url), "utf8");
const chart = boardwalk(map);
const sites = [];
for (let i = 0; i < chart.floor.length; ++i) {
  if (chart.floor[i] !== "7") continue;
  const x = 25 * (i % 400 + .5), y = 25 * (Math.floor(i / 400) + .5);
  sites.push({ x, y, col: Math.round((x - 750) / 2125), row: Math.round((y - 750) / 2125) });
}
assert.equal(sites.length, 288);

const f = Math.fround;
const ticks = [], legs = [];
for (const goal of sites) {
  for (const start of sites) {
    if (Math.abs(start.col - goal.col) !== 1 || Math.abs(start.row - goal.row) !== 1) continue;
    const course = chart.path(start, goal);
    let { x, y } = start, count = 0, moves = 0;
    assert.equal(course[0].x, x);
    assert.equal(course[0].y, y);
    for (const point of course.slice(1)) {
      const dx = point.x - x, dy = point.y - y;
      const length = Math.hypot(dx, dy);
      if (length <= 4) continue;
      ++count;
      const vx = Math.round(127 * dx / length), vy = Math.round(127 * dy / length);
      const speed = f(Math.sqrt(vx*vx + vy*vy));
      const ax = f(5 * f(vx / speed)), ay = f(5 * f(vy / speed));
      for (let i = 0; i < Math.round(length / 5); ++i) {
        x = f(x + ax);
        y = f(y + ay);
        const cell = Math.floor(y / 25)*400 + Math.floor(x / 25);
        assert.ok(chart.floor[cell] === "5" || chart.floor[cell] === "7", "Crossed a rail");
        ++moves;
      }
      assert.ok(Math.hypot(point.x - x, point.y - y) <= 4, "Missed a turn");
    }
    assert.ok(Math.hypot(goal.x - x, goal.y - y) <= 5, "Missed the cart");
    ticks.push(moves);
    legs.push(count);
  }
}

function report(values, rate = 1) {
  values.sort((a, b) => a - b);
  const sum = values.reduce((s, n) => s + n, 0);
  const mean = sum / values.length / rate;
  const p95 = values[Math.ceil(.95 * values.length) - 1] / rate;
  return { mean: +mean.toFixed(3), p95, maximum: values.at(-1) / rate };
}
assert.equal(ticks.length, 20480);
const seconds = report(ticks, 20), segments = report(legs);
console.log({ trips: ticks.length, strides: ticks.reduce((s, v) => s + v, 0), seconds, segments });
if (!process.argv[2]) {
  assert.ok(seconds.maximum < 37);
  assert.ok(segments.maximum <= 16);
}
