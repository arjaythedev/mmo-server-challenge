// The same two brass pillars occlude sprites, shots and movement in both views.
export function slabDistance(x, y, dx, dy, center) {
  // A point on a parallel face counts as covered. Use scalars in the renderer's column loop.
  let near = 0,
    far = Infinity;
  if (Math.abs(dx) < 0.00001) {
    if (Math.abs(x - center) > 12) return Infinity;
  } else {
    const a = (center - 12 - x) / dx,
      b = (center + 12 - x) / dx;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  if (Math.abs(dy) < 0.00001) {
    if (Math.abs(y) > 15) return Infinity;
  } else {
    const a = (-15 - y) / dy,
      b = (15 - y) / dy;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  return near <= far ? near : Infinity;
}

export function clearLine(x, y, tx, ty) {
  return Math.min(slabDistance(x, y, tx - x, ty - y, -78), slabDistance(x, y, tx - x, ty - y, 78)) > 1;
}

export function inPillar(x, y, radius = 7) {
  return Math.abs(Math.abs(x) - 78) < 12 + radius && Math.abs(y) < 15 + radius;
}
