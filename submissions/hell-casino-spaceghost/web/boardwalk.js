// Ground and gallery share world coordinates. Only the ground has rails.
// The chart is a gzip copy of the same 400 by 400 file the server loads.
import { inflate } from "./gzip.js";

const width = 400, scale = 25;
const cell = x => Math.max(0, Math.min(width - 1, Math.floor(x / scale)));
const index = ({ x, y }) => cell(y) * width + cell(x);
const center = k => ({
  x: ((k % width) + .5) * scale,
  y: (Math.floor(k / width) + .5) * scale,
});
const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);

export function boardwalk(text) {
  const [free, hotspot, ...lines] = text.trimEnd().split(/\r?\n/);
  if (free !== "free 3" || hotspot !== "hotspot 2" || lines.length !== width ||
      lines.some(row => !/^[457]{400}$/.test(row))) throw Error("Invalid quay chart");
  const floor = lines.join("");
  const toward = new Int32Array(floor.length);
  let stop = -1;
  // Cost of a 25-unit step. 41/29 is within 0.03 percent of sqrt(2).
  // A ring of 42 queues suffices because no edge costs more than 41.
  const cost = new Int32Array(floor.length);
  const buckets = Array.from({ length: 42 }, () => []);
  function plan(finish) {
    const goal = index(finish);
    if (stop === goal) return;
    if (floor[goal] !== "7") throw Error("The chart does not cover this stop");
    toward.fill(-1);
    cost.fill(0x7fffffff);
    let left = 0;
    function link(from, i, d) {
      if (d < cost[i] && floor[i] !== "4") {
        cost[i] = d;
        toward[i] = from;
        buckets[d % 42].push(i);
        ++left;
      }
    }
    link(goal, goal, 0);
    for (let d = 0; left; ++d) {
      const queue = buckets[d % 42];
      while (queue.length) {
        const at = queue.pop();
        --left;
        if (cost[at] !== d) continue;
        // A diagonal needs both adjacent cells to be clear. Otherwise
        // even a perfect direction could cut across the end of a rail.
        const west = at % width && floor[at-1] !== "4";
        const east = (at+1) % width && floor[at+1] !== "4";
        if (west) link(at, at-1, d+29);
        if (east) link(at, at+1, d+29);
        for (let delta = -width; delta <= width; delta += 2*width) {
          const next = at + delta;
          if (next < 0 || next >= floor.length || floor[next] === "4") continue;
          link(at, next, d+29);
          if (west) link(at, next-1, d+41);
          if (east) link(at, next+1, d+41);
        }
      }
    }
    stop = goal;
  }
  // Every shortcut joins two cell centres. Test the entire segment
  // against each rail cell expanded by nine units for stride rounding.
  // In half units a cell is 50 across and its padded radius is 43.
  function straight(a, b) {
    const dx = (b.x - a.x) / scale, dy = (b.y - a.y) / scale;
    if (dx*dx + dy*dy > 400) return false;
    let x = Math.abs(dx), y = Math.abs(dy);
    let step = Math.sign(dx), side = Math.sign(dy) * width;
    if (y > x) {
      [x, y] = [y, x];
      [step, side] = [side, step];
    }
    // A box touches the line if |x*j - y*i| <= radius * (x + y).
    // Scan on the longer axis and stay inside the segment's bounds.
    const pad = 43 * (x + y);
    let at = index(a);
    for (let i = 0; i <= x; ++i, at += step) {
      const start = Math.max(0, Math.ceil((50*y*i - pad) / (50*x)));
      const end = Math.min(y, Math.floor((50*y*i + pad) / (50*x)));
      for (let j = start; j <= end; ++j)
        if (floor[at + side*j] === "4") return false;
    }
    return true;
  }
  function path(start, finish) {
    plan(finish);
    let k = index(start);
    // A guest upstairs may stand over a rail. Walk to an open cell
    // first. The guide only requests LAYER 0 after the stop is confirmed.
    if (toward[k] < 0) {
      let best = Infinity;
      for (let i = 0; i < toward.length; ++i) {
        if (toward[i] < 0) continue;
        const d = distance(start, center(i));
        if (d < best) { best = d; k = i; }
      }
    }
    const course = [center(k)];
    while (k !== stop) {
      k = toward[k];
      course.push(center(k));
    }
    // Each bend needs a braking command and the confirmed stop. Price
    // it at two five-unit strides when comparing safe alternatives.
    const next = new Int32Array(course.length);
    const time = new Float64Array(course.length);
    for (let i = course.length-2; i >= 0; --i) {
      time[i] = Infinity;
      for (let j = Math.min(i + 20, course.length - 1); j > i; --j) {
        const via = time[j] + distance(course[i], course[j]) + 10;
        if (via >= time[i] || (j > i+1 && !straight(course[i], course[j]))) continue;
        next[i] = j;
        time[i] = via;
      }
    }
    const turns = [course[0]];
    for (let i = 0; next[i]; i = next[i]) turns.push(course[next[i]]);
    turns.push({ x: finish.x, y: finish.y, remaining: 0 });
    for (let n = turns.length - 2; n >= 0; --n)
      turns[n].remaining = distance(turns[n], turns[n + 1]) + turns[n + 1].remaining;
    return turns;
  }
  return { floor, path };
}

export async function openChart(canvas) {
  const packed = await inflate(new URL("./maps/quays.txt.gz", import.meta.url));
  const chart = boardwalk(await packed.text());
  const paper = document.createElement("canvas");
  paper.width = paper.height = canvas.width;
  const ink = paper.getContext("2d");
  const factor = paper.width / width;
  ink.scale(factor, factor);
  // Draw the static railings once. The route and two enamel pins can
  // then follow the confirmed positions without rerasterising the map.
  const vellum = ink.createRadialGradient(180, 140, 32, 198, 196, 285);
  vellum.addColorStop(0, "#ffedc7");
  vellum.addColorStop(.77, "#ebd1a0");
  vellum.addColorStop(1, "#cfa268");
  ink.fillStyle = vellum;
  ink.fillRect(0, 0, width, width);
  ink.fillStyle = "#8760394a";
  for (let i = 0; i < width; i += 16) {
    ink.fillRect(i, 0, .5, width);
    ink.fillRect(0, i, width, .5);
  }
  ink.fillStyle = "#22524e";
  for (let i = 0; i < chart.floor.length; ++i)
    if (chart.floor[i] === "4") ink.fillRect(i % width, Math.floor(i / width), 1, 1);
  ink.fillStyle = "#79532a";
  for (let i = 0; i < chart.floor.length; ++i)
    if (chart.floor[i] === "7") ink.fillRect(i % width, Math.floor(i / width), 1, 1);
  ink.strokeStyle = "#76562d";
  ink.strokeRect(3, 3, 394, 394);
  ink.lineWidth = .4;
  ink.strokeRect(5, 5, 390, 390);
  for (let i = 8; i < 400; i += 16) {
    ink.fillRect(i - .5, 1, 1, 4);
    ink.fillRect(i - .5, 395, 1, 4);
    ink.fillRect(1, i - .5, 4, 1);
    ink.fillRect(395, i - .5, 4, 1);
  }
  for (let turn = 0; turn < 4; turn++) {
    ink.beginPath();
    ink.moveTo(1, 1);
    ink.lineTo(22, 1);
    ink.lineTo(1, 22);
    ink.fill();
    ink.beginPath();
    ink.arc(7, 7, 2.5, 0, 2 * Math.PI);
    ink.fillStyle = "#edcf89";
    ink.fill();
    ink.fillStyle = "#79532a";
    ink.translate(width, 0);
    ink.rotate(Math.PI / 2);
  }
  const c = canvas.getContext("2d");
  c.scale(factor, factor);
  function show(from, to, points) {
    c.drawImage(paper, 0, 0, width, width);
    c.beginPath();
    c.moveTo(from.x / scale, from.y / scale);
    for (const p of points) c.lineTo(p.x / scale, p.y / scale);
    c.lineJoin = "round";
    c.lineCap = "round";
    c.lineWidth = 6;
    c.strokeStyle = "#f9e1a7";
    c.stroke();
    c.lineWidth = 3;
    c.strokeStyle = "#992e27";
    c.stroke();
    for (const p of [to, from]) {
      const cart = p === to;
      c.save();
      c.translate(p.x / scale, p.y / scale);
      const shade = c.createRadialGradient(0, 1, 3, 0, 1, 19);
      shade.addColorStop(0, "#301609bc");
      shade.addColorStop(1, "#30160900");
      c.fillStyle = shade;
      c.fillRect(-20, -20, 40, 40);
      c.beginPath();
      if (cart) { c.rotate(Math.PI / 4); c.rect(-7, -7, 14, 14); }
      else c.arc(0, 0, 7, 0, Math.PI * 2);
      c.fillStyle = cart ? "#992e27" : "#183e39";
      c.strokeStyle = "#fff2c9";
      c.fill();
      c.lineWidth = 2;
      c.stroke();
      c.fillStyle = "#ffde8f";
      c.beginPath();
      c.arc(0, 0, 2, 0, Math.PI * 2);
      c.fill();
      c.restore();
    }
  }
  return { path: chart.path, show };
}
