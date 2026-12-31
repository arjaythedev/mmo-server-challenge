// The native sector already clips people against each counter and cabinet.
// Some splats stand proud of it. Match those solid parts of reels.py in
// east, north, height coordinates. Keep open space between the parts.
import { parlors } from "./fittings.js";

const tau = Math.PI * 2;
const models = new Map();
const stations = parlors.flatMap(([, north, rows]) => rows.map(([name, x, y]) => ({
  x, y, kind: name.split("-")[1], face: y < north ? 1 : -1,
})));

function solids({ kind, face }) {
  const key = kind === "slots" ? face : kind;
  if (models.has(key)) return models.get(key);
  const parts = [];
  // Convex solids with a pair of corresponding rims. Projecting just
  // the hull of each pair also works from the back and from above.
  function solid(low, high, n, point) {
    const vertices = [];
    for (const ring of [low, high])
      for (let i = 0; i < n; ++i) vertices.push(point(ring, i * tau / n));
    parts.push(vertices);
  }
  function cylinder(x, y, low, high, r, top = r) {
    solid(low, high, 16, (h, a) => {
      const radius = h === low ? r : top;
      return [x + radius * Math.cos(a), y + radius * Math.sin(a), h];
    });
  }
  function box(x, y, low, high, w, d, angle = 0) {
    const s = Math.sin(angle), c = Math.cos(angle);
    solid(low, high, 4, (h, a) => {
      const u = Math.sign(Math.cos(a + tau/8)) * w;
      const v = Math.sign(Math.sin(a + tau/8)) * d;
      return [x + c*u - s*v, y + c*v + s*u, h];
    });
  }

  if (kind === "music") {
    box(0, 1.9, .4, 11.7, 34.7, 7.55);
    box(0, 8, 10, 22, 32.4, 1.81);
    for (let j = -9; j <= 9; ++j)
      cylinder(j*3.28, 3, 12, 57 - 2.93*Math.abs(j) + .9*Math.cos(j), 1.28);
    for (const s of [-1,1]) cylinder(33*s, 1, 11, 31, 1.7);
  } else if (kind === "engine") {
    cylinder(0, 0, .4, 5.6, 12, 9.8);
    cylinder(0, 2, 5.6, 35.5, 7.3);
    for (const s of [-1,1]) cylinder(s*8, 0, 6, 36, 1.42);
    box(0, -6.5, 17, 27, 5.5, 1.25);
    cylinder(16, 3, 21, 57, 1.54);
    box(11, 3, 21, 23, 4.5, 1);
    // Pressure dial in profile and a raked, freestanding lever.
    solid(-4.6, 3.9, 32, (y,a) => [13.7*Math.cos(a), y, 44+13.7*Math.sin(a)]);
    solid(0, 1, 10, (t,a) => [-17*t+1.8*Math.cos(a), -8-4*t+1.5*Math.sin(a), 12+21*t]);
    solid(-15.6, -11.2, 16, (y,a) => [-17+3.4*Math.cos(a), y, 33+3.4*Math.sin(a)]);
  } else if (kind === "river") {
    box(0, 3, .4, 4, 20, 9);
    for (const s of [-1,1]) {
      cylinder(s*11, 5, 4, 38.8, 2.69);
      solid(0, 1, 10, (t,a) => [s*11*t+1.66*Math.cos(a), 5+1.66*Math.sin(a), 37-24*t]);
    }
    box(0, 5, 35, 39, 11, 2.22);
    solid(-8.3, -.74, 24, (y,a) => [6.9*Math.sin(a), y, 37+6.9*Math.cos(a)]);
    // A ring made of convex sections leaves both sides of every spoke open.
    for (let i = 0; i < 32; ++i) {
      solid(i*tau/32, (i+1)*tau/32, 4, (a,t) => {
        const r = 20+2.07*Math.sign(Math.cos(t+tau/8));
        return [r*Math.sin(a), -3+2*Math.sign(Math.sin(t+tau/8)), 37+r*Math.cos(a)];
      });
      if (i % 4) continue;
      const s = Math.sin(i*tau/32), c = Math.cos(i*tau/32);
      solid(6, 29.3, 10, (r,a) => [r*s + 1.28*c*Math.cos(a), -3+1.28*Math.sin(a), 37+r*c-1.28*s*Math.cos(a)]);
    }
  } else if (kind === "lights") {
    cylinder(0, 0, .4, 5.76, 16, 12.7);
    for (const s of [-1,1]) {
      cylinder(s*3, 0, 6, 31, .72);
      // Break the fan at each joint. A single hull would fill the
      // hollow on either side of the heron's neck.
      for (const [x,h,u,v] of [[7,31,11,61],[11,61,19,54],[19,54,24,44],[24,44,24,33]]) {
        solid(-1.3, .5, 3, (y,a) => {
          const p = a === 0 ? [4.6,31,-2] : a < Math.PI ? [x,h,3.1] : [u,v,3.1];
          return [s*p[0],y+p[2],p[1]];
        });
      }
    }
    cylinder(-.5, 0, 27.4, 35, 4.2, 6.8);
    cylinder(-.5, 0, 35, 41, 6.8, 4.1);
    for (let i = 0; i < 12; ++i)
      solid(i/12, (i+1)/12, 10, (t,a) => [
        -1-5.27*Math.sin(t*tau)-5*t+2.32*Math.cos(a), -4-2.18*Math.sin(t*Math.PI)+1.7*Math.sin(a), 37.75+23*t
      ]);
    solid(-6.1, -1.9, 12, (y,a) => [-7+4.26*Math.cos(a), y, 61+3.08*Math.sin(a)]);
    solid(-11, -21.7, 8, (x,a) => [x, -4+.54*Math.cos(a), 61+(x+11)*.134+.57*Math.sin(a)]);
  } else if (kind === "slots") {
    box(0, face, 27.2, 84.8, 31.5, 1.2);
    box(0, 16.5 * face, 26.8, 27.4, 31.6, 16.4);
    for (let j = -2; j <= 2; ++j) {
      cylinder(j*9, face*18, 27.4, 28.9, 3.6, 3.2);
      cylinder(j*9, face*18, 28.9, 31, 3, 2.9);
    }
    solid(0, 1, 12, (t, a) => [
      -28*face + .58*Math.cos(a),
      face*(1.36 + 8.54*t + .56*Math.sin(a)),
      34.1 + 27.3*t - .17*Math.sin(a),
    ]);
    for (let i = -4; i < 4; ++i) {
      const a = tau*i/16, b = tau*(i+1)/16;
      cylinder(-28*face, 9.9*face, 61.4+2.48*Math.sin(a), 61.4+2.48*Math.sin(b),
        2.48*Math.cos(a), 2.48*Math.cos(b));
    }
  } else {
    for (const side of [-1, 1]) {
      for (let i = 0; i < 3; i++) {
        const count = 9 + ((i + side + 4) % 4)*3;
        cylinder(side*(40 + i*7.4), side*9, 32.7, 32.8+count*.64, 2.52);
      }
    }
    if (kind === "war") {
      for (const side of [-1, 1]) box(10.4*side, .3, 36, 61.6, 9.3, .39);
    } else if (kind === "dice") {
      box(-8.04, -5, 34.62, 45.82, 5.55, 5.55, -.38);
      box(8.25, 1.93, 34.62, 45.82, 5.55, 5.55, .53);
    } else if (kind === "roulette") {
      const s = Math.sin(42*tau/360), c = Math.cos(42*tau/360);
      function wheel(low, high, r, top) {
        solid(low, high, 48, (h, a) => {
          const radius = h === low ? r : top;
          const y = Math.sin(a)*radius;
          return [Math.cos(a)*radius, c*y - s*h, 54.5 + s*y + c*h];
        });
      }
      wheel(0, 4.36, 28.55, 28);
      wheel(4, 7, 14, 4.25);
      wheel(7, 13, 4.2, 1.8);
      for (const side of [-1, 1]) {
        cylinder(side*30.6, 0, 34.9, 37, 3.3, 1.45);
        cylinder(side*30.6, 0, 37, 52, 1.35);
        cylinder(side*30.6, 0, 52, 57.3, 2, 1.47);
      }
    }
  }
  models.set(key, parts);
  return parts;
}

// Clip in camera space before dividing. The top and bottom edges, and
// edges joining both rims, are all possible crossings of the actor plane.
function silhouette(points, depth, horizon) {
  const projected = [];
  const add = (x, y, z) => projected.push([320 + 320*x/z, 200 + horizon - 320*y/z]);
  const n = points.length/2;
  const near = .25;
  function cross(a, b, at) {
    if ((a[2] < at) === (b[2] < at)) return;
    const t = (at - a[2]) / (b[2] - a[2]);
    add(a[0] + t*(b[0]-a[0]), a[1] + t*(b[1]-a[1]), at);
  }
  for (let i = 0; i < points.length; ++i) {
    const a = points[i], b = points[i % n === n-1 ? i-n+1 : i+1];
    if (a[2] >= near && a[2] <= depth) add(...a);
    cross(a, b, near);
    cross(a, b, depth);
    if (i < n) {
      cross(a, points[i+n], near);
      cross(a, points[i+n], depth);
    }
  }
  // Monotone chain. Consistent winding makes overlapping parts a union
  // during the single nonzero fill below, even with a mirrored cabinet.
  projected.sort((a, b) => a[0]-b[0] || a[1]-b[1]);
  const edge = [];
  function append(c, base) {
    while (edge.length >= base+2) {
      const a = edge[edge.length-2], b = edge[edge.length-1];
      if ((b[0]-a[0])*(c[1]-a[1]) > (b[1]-a[1])*(c[0]-a[0])) break;
      edge.pop();
    }
    edge.push(c);
  }
  for (const point of projected) append(point, 0);
  const base = edge.length-1;
  for (let i = projected.length-2; i >= 0; --i) append(projected[i], base);
  edge.pop();
  return edge;
}

// Project the same convex parts for wardrobe clipping and taps. The
// table models are already in deck axes. A Revue model uses its own
// forward axis and starts at the height of its supporting sector.
function projectParts(pending, station, eye, yaw) {
  const {x, y} = station.spot ?? station;
  const dx = x-eye.x, dy = y-eye.y;
  const forward = dx*Math.sin(yaw) + dy*Math.cos(yaw);
  const right = dx*Math.cos(yaw) - dy*Math.sin(yaw);
  const r = station.kind === "slots" ? 48 : 73;
  if (forward+r <= 0 || Math.abs(right) > forward+Math.SQRT2*r) return;
  const a = yaw - (station.witness?.face ?? 0)*Math.PI/180;
  const c = Math.cos(a), s = Math.sin(a), base = (station.base ?? 0)-eye.h;
  for (const vertices of solids(station)) {
    let front = Infinity, back = -Infinity, left = Infinity, end = -Infinity;
    const points = vertices.map(([x,y,h]) => {
      const z = forward + x*s + y*c, across = right + x*c - y*s;
      front = Math.min(front, z);
      back = Math.max(back, z);
      if (z > .25) {
        const u = 320 + across*320/z;
        left = Math.min(left, u);
        end = Math.max(end, u);
      }
      return [across, h+base, z];
    });
    if (back <= .25) continue;
    if (front <= .25) { left = 0; end = 640; }
    if (left < 640 && end > 0) pending.push({ points, front, back, left, end });
  }
}

// A finger can pass through a spoke gap, or reach the instrument
// through a distant guest. Do not reach through somebody in front.
export function touchesStand(station, eye, x, y, depth = Infinity) {
  const pending = [];
  projectParts(pending, station, eye, eye.yaw);
  for (const part of pending) {
    if (part.front >= depth || x < part.left || x > part.end) continue;
    const edge = silhouette(part.points, depth, eye.horizon ?? 0);
    if (edge.length < 3) continue;
    let previous = edge[edge.length-1];
    const inside = edge.every(([u,v]) => {
      const [a,b] = previous;
      previous = [u,v];
      return (u-a)*(y-b) >= (v-b)*(x-a);
    });
    if (inside) return true;
  }
  return false;
}

// Actors are painted far to near. Cut the assembled canvas just after
// each intersecting guest. A nearer guest then naturally covers the lever.
// A convex piece that has been erased in full never needs a second pass.
export function fittingClip(eye, yaw, mask) {
  const pending = [];
  for (let i = 0; mask; ++i, mask >>>= 1) {
    if (mask & 1) projectParts(pending, stations[i], eye, yaw);
  }
  if (eye.instruments)
    for (const station of eye.instruments) projectParts(pending, station, eye, yaw);
  return (ctx, depth, first, last) => {
    let any = false;
    for (const part of pending) {
      if (!part.points || depth <= part.front || first >= part.end || last+1 <= part.left) continue;
      const outline = silhouette(part.points, depth, eye.horizon ?? 0);
      if (depth >= part.back) part.points = null;
      if (outline.length < 3) continue;
      if (!any) ctx.beginPath();
      any = true;
      ctx.moveTo(...outline[0]);
      for (let i = 1; i < outline.length; ++i) ctx.lineTo(...outline[i]);
      ctx.closePath();
    }
    if (any) {
      ctx.save();
      ctx.globalCompositeOperation = "destination-out";
      ctx.fillStyle = "#000";
      ctx.fill();
      ctx.restore();
    }
  };
}
