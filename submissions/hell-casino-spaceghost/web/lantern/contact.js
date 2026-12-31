import { deckShadow } from "./bounce.js";

// The engines project into a 640 × 400 frame with a 90° horizontal field
// of view. Project an oblate 3D Gaussian centred on the actor's floor point.
// The off-diagonal term makes the footprint lean towards the vanishing point.
export function footprint(x, y, depth, horizon, radius, across = 0, forward = 0) {
  if (depth < 8 || radius <= 0) return;
  const u = (x - 320) / 320, v = (y - horizon) / 320;
  const variance = (320 * radius / depth) ** 2;
  const xx = variance * (1 + u * u), xy = variance * u * v;
  const yy = variance * (v * v + 0.01);
  if (!across && !forward) return filteredEllipse(xx, xy, yy);
  const scale = 320/depth, dx = (across-u*forward)*scale, dy = -v*forward*scale;
  return filteredEllipse(xx + dx*dx/12, xy + dx*dy/12, yy + dy*dy/12);
}

// Cholesky factor of J Σ Jᵀ with the same pixel filter as the rooms.
export function filteredEllipse(xx, xy, yy) {
  const a = Math.sqrt(xx + 0.3), b = xy / a, d = Math.sqrt(yy + 0.3 - b * b);
  const opacity = Math.sqrt(xx * yy - xy * xy) / (a * d);
  return { a, b, d, opacity };
}

// Cache the tight contact and broad penumbra together. Moving feet only
// change the transform. No shader recompilation or new scene sort is needed.
let kernel;
function stamp() {
  const side = 128, image = document.createElement("canvas");
  image.width = image.height = side;
  const ctx = image.getContext("2d"), pixels = ctx.createImageData(side, side);
  for (let i = 0; i < side * side; i++) {
    const x = (i % side + 0.5) / side - 0.5;
    const y = (Math.floor(i / side) + 0.5) / side - 0.5;
    const r2 = (x * x + y * y) * 36;
    const alpha = 0.47 * Math.exp(-r2 * 0.5) + 0.4 * Math.exp(-r2 * 2.6);
    pixels.data[4 * i + 3] = Math.round(255 * alpha);
  }
  ctx.putImageData(pixels, 0, 0);
  return image;
}

export function contact(ctx, x, y, depth, horizon, radius, strength = 1, across = 0, forward = 0) {
  if (y > 448 || y < -48) return;
  const axes = footprint(x, y, depth, horizon, radius, across, forward);
  if (axes) contactStamp(ctx, x, y, axes, strength);
}

export function contactStamp(ctx, x, y, axes, strength) {
  ctx.save();
  ctx.globalAlpha *= strength * axes.opacity;
  ctx.transform(axes.a, axes.b, 0, axes.d, x, y);
  ctx.drawImage(kernel ??= stamp(), -3, -3, 6, 6);
  ctx.restore();
}

// Project the centre of the body shadow from the feet. A uniform line
// of length L adds variance L²/12 along its direction.
export function bodyShadow(ctx, pt, horizon, sin, cos, axis, radius, opacity = 1) {
  if (!axis || pt.depth < 8) return;
  const across = cos*axis.x - sin*axis.y, forward = sin*axis.x + cos*axis.y;
  const depth = pt.depth + .5*forward;
  if (depth < 8) return;
  const x = 320 + ((pt.x-320)*pt.depth + 160*across)/depth;
  const y = horizon + (pt.y-horizon)*pt.depth/depth;
  contact(ctx, x, y, depth, horizon, radius, opacity*axis.strength, across, forward);
}

export function groundActors(context, mask, camera, layer, deck, passengers = []) {
  // Draw behind the native sprite pass. Confirm the feet survived Doom's
  // wall clipping before putting a shadow on the visible floor.
  // A mounted wardrobe returns null when no nearby actor was projected.
  if (camera.clothes === null) return;
  context.save();
  context.globalCompositeOperation = "destination-over";
  const sin = Math.sin(camera.yaw), cos = Math.cos(camera.yaw);
  const horizon = 200 + camera.horizon;
  const clothes = camera.clothes;
  let painted = 0;
  function feet(q) {
    const dx = q.x - camera.x, dy = q.y - camera.y;
    if (dx * dx + dy * dy > 480 * 480) return;
    const depth = dx * sin + dy * cos;
    if (depth < 8) return;
    const unit = 320 / depth;
    const x = 320 + (dx * cos - dy * sin) * unit;
    if (x < 0 || x >= 640) return;
    const height = deck.sectorAt(q.x / deck.units, -q.y / deck.units).floorHeight;
    const y = horizon + (camera.h - height) * unit;
    const row = Math.round(y - 5 * unit);
    if (row < 0 || row >= 400) return;
    // A stride or an asymmetric sprite can put the two soles at different
    // heights. Sample the visible silhouette in map units so even a close
    // pass has bounded cost. Leave the moving limbs in the native pass.
    const near = unit > 1.25;
    let lx = 0, rx = 0, left = 0, right = 0, ly = row, ry = row;
    for (let offset = -10; offset <= 10; offset += near ? 1 : 2) {
      const column = Math.round(x + offset * unit);
      if (column < 0 || column >= 640) continue;
      for (let h = near ? -1 : 5; h <= 5; ++h) {
        const v = Math.round(y - h * unit);
        const pixel = v*640+column;
        if (v < 0 || v >= 400 || !(mask[pixel] & layer)) continue;
        // Only the actor whose boots are visible can cast here.
        if (clothes && clothes.owners[pixel] !== q.owner) continue;
        if (offset < 0) {
          lx += column;
          left++;
          ly = Math.max(ly, v);
        } else {
          rx += column;
          right++;
          ry = Math.max(ry, v);
        }
        break;
      }
    }
    if (!(left || right) || !deck.nav.visible(camera, q, false)) return;
    const strength = Math.min(1, (480 - Math.hypot(dx, dy)) / 120);
    const boots = near && left && right && rx / right - lx / left >= 5 * unit;
    contact(context, x, y, depth, horizon, 8.5, strength * (boots ? 0.43 : 1));
    if (boots) {
      contact(context, lx / left, ly + 1, depth, horizon, 3.6, strength);
      contact(context, rx / right, ry + 1, depth, horizon, 3.6, strength);
    }
    const axis = camera.lights && deckShadow(camera, q, height);
    if (axis) {
      // Keep the projection on the same unobstructed patch of floor.
      const end = { x: q.x+axis.x, y: q.y+axis.y };
      if (deck.nav.visible(q, end, false) && deck.nav.visible(camera, end, false) &&
          deck.sectorAt(end.x/deck.units, -end.y/deck.units).floorHeight === height)
        bodyShadow(context, { x, y, depth }, horizon, sin, cos, axis, 8.5, strength);
    }
    painted++;
  }
  if (clothes) {
    for (const actor of clothes.actors()) {
      feet(actor);
      if (painted >= 48) break;
    }
  } else {
    for (const actor of deck.staff) feet(actor);
    for (const passenger of passengers) {
      if (painted >= 48) break;
      feet(passenger);
    }
  }
  context.restore();
}
