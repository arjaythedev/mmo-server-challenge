import { dyeCache } from "../lantern/dye.js";
import { ambient } from "../lantern/bounce.js";

// A ring combatant has a known world position, even in a door preview.
// Use the same six directions as the public deck. Top and bottom gradients
// include the overhead lamps and light bounced up off the floor respectively.
const cube = new Float32Array(18);
export function exposure(field, x, y, h, yaw, flash = 0) {
  if (!field) return;
  ambient(field, x, h, y, cube);
  const sin = Math.sin(yaw), cos = Math.cos(yaw);
  const east = sin > 0 ? 3 : 0, south = cos < 0 ? 15 : 12;
  const levels = [];
  for (let i = 0; i < 3; ++i) {
    const face = cube[east+i] * sin * sin + cube[south+i] * cos * cos;
    const top = .51 * face + .49 * cube[6+i];
    const bottom = .65 * face + .35 * cube[9+i];
    levels[i] = Math.round(64 * Math.sqrt(.48 + .84 * top + flash));
    levels[i+3] = Math.round(64 * Math.sqrt(.44 + .84 * bottom));
  }
  return levels;
}

const dye = dyeCache(24);
export function drawTile(ctx, image, col, row, cell, x, y, size, levels) {
  const sx = col*cell, sy = row*cell;
  if (levels) {
    const cloth = dye(image, sx, sy, cell, cell, levels);
    ctx.drawImage(cloth, x, y, size, size);
  } else {
    ctx.drawImage(image, sx, sy, cell, cell, x, y, size, size);
  }
}
