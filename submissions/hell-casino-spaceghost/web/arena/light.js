// Small lights travel with the private fight. Their logical positions and
// cover tests are identical on both engines, independent of the static SPZ.
import { filteredEllipse } from "../lantern/contact.js";

// The server has one projectile slot per fighter. A new shot in the same
// slot begins a new trajectory. Solo already carries velocity in map units/tick.
export function shotMotion(last, current) {
  const dt = last.ticks - current.ticks;
  if (!(dt > 0 && dt <= 4)) return;
  current.projectiles.forEach((p, i) => {
    const old = last.projectiles[i], counter = i ? "rivalShots" : "shots";
    if (p.gun < 0 || p.gun !== old?.gun || current[counter] !== last[counter]) return;
    p.dx = (p.x - old.x) / dt;
    p.dy = (p.y - old.y) / dt;
    p.dz = (p.z - old.z) / dt;
  });
}

export function bolt(pt, shot, horizon, sn, cs, quiet) {
  const u = (pt.x - 320) / 320, v = (pt.y - horizon) / 320;
  const scale = 320 / pt.depth;
  const r = Math.max(4, Math.min(65, (shot.owner ? 1850 : 2300) / pt.depth)) / 3;
  const variance = r*r;
  // Project an isotropic emitter and convolve it with a half-tick shutter.
  // The covariance of a uniform line of length L is L²/12 along the line.
  const xx = variance * (1 + u*u), xy = variance*u*v, yy = variance * (1 + v*v);
  if (quiet || shot.dx === undefined) return filteredEllipse(xx, xy, yy);
  const forward = sn*shot.dx + cs*shot.dy;
  const x = cs*shot.dx - sn*shot.dy - u*forward;
  const y = -shot.dz - v*forward;
  const speed2 = x*x + y*y;
  if (!speed2) return filteredEllipse(xx, xy, yy);
  // Bound the streak of a shot passing very close to the near plane.
  const motion = Math.min(scale*scale/48, 3*variance/speed2);
  const axes = filteredEllipse(xx+motion*x*x, xy+motion*x*y, yy+motion*y*y);
  // Preserve integrated light as a fast shot streaks across the frame.
  axes.opacity = Math.sqrt(xx*yy - xy*xy) / (axes.a*axes.d);
  return axes;
}

// Rasterize the white core and softer coloured falloff once per palette
// entry. Rendering a moving light becomes a 2D transform of this kernel.
const lights = new Map();
function kernel(color) {
  let image = lights.get(color);
  if (image) return image;
  image = document.createElement("canvas");
  const size = 96, rgb = [1,3,5].map(i => parseInt(color.slice(i,i+2), 16));
  image.width = image.height = size;
  const ctx = image.getContext("2d"), pixels = ctx.createImageData(size, size);
  for (let i = 0; i < size*size; ++i) {
    const x = (i%size+.5)*6/size-3, y = (Math.floor(i/size)+.5)*6/size-3;
    const d2 = x*x+y*y, core = Math.exp(-d2*5);
    for (let k = 0; k < 3; ++k)
      pixels.data[i*4+k] = rgb[k] + (255-rgb[k])*core;
    pixels.data[i*4+3] = 255*(Math.exp(-d2*.5) + .24*core);
  }
  ctx.putImageData(pixels, 0, 0);
  lights.set(color, image);
  return image;
}

export function glow(c, x, y, axes, color, strength = 1) {
  c.save();
  c.globalAlpha *= strength * axes.opacity;
  c.transform(axes.a, axes.b, 0, axes.d, x, y);
  c.drawImage(kernel(color), -3, -3, 6, 6);
  c.restore();
}

export function spark(c, x, y, r, color) {
  if (r > 0) glow(c, x, y, { a: r/3, b: 0, d: r/3, opacity: 1 }, color);
}
