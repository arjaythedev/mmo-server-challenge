// HCBASIN is emitted from the collision plan the authority uses.
export function wallDepth(layout, x, y, dx, dy) {
  let nearest = Infinity;
  for (const [left, bottom, right, top] of layout.PIER) {
    let near = 0,
      far = nearest;
    if (!dx) {
      if (x < left || x > right) continue;
    } else {
      const a = (left - x) / dx,
        b = (right - x) / dx;
      near = Math.max(near, Math.min(a, b));
      far = Math.min(far, Math.max(a, b));
    }
    if (!dy) {
      if (y < bottom || y > top) continue;
    } else {
      const a = (bottom - y) / dy,
        b = (top - y) / dy;
      near = Math.max(near, Math.min(a, b));
      far = Math.min(far, Math.max(a, b));
    }
    if (near <= far) nearest = near;
  }
  return nearest;
}
export function canStand(layout, x, y) {
  const [left, bottom, right, top] = layout.BOUNDS[0],
    pad = 8;
  return (
    x >= left + pad &&
    x <= right - pad &&
    y >= bottom + pad &&
    y <= top - pad &&
    !layout.PIER.some(([a, b, c, d]) => x > a - pad && x < c + pad && y > b - pad && y < d + pad)
  );
}
export const cacheNames = ["Bond store", "Pilot archive", "Slipway", "East crane"];
export function chart(canvas, p, layout) {
  const c = canvas.getContext("2d"),
    [x0, y0, x1, y1] = layout.BOUNDS[0];
  const w = canvas.width,
    h = canvas.height,
    xx = (x) => ((x - x0) * w) / (x1 - x0),
    yy = (y) => ((y1 - y) * h) / (y1 - y0);
  c.fillStyle = "#0c2026";
  c.fillRect(0, 0, w, h);
  c.strokeStyle = "#294448";
  c.lineWidth = 1;
  for (let x = 0; x < w; x += w / 8) {
    c.beginPath();
    c.moveTo(x, 0);
    c.lineTo(x, h);
    c.stroke();
  }
  for (let y = 0; y < h; y += h / 6) {
    c.beginPath();
    c.moveTo(0, y);
    c.lineTo(w, y);
    c.stroke();
  }
  c.fillStyle = "#786b55";
  for (const [a, b, d, e] of layout.PIER) c.fillRect(xx(a), yy(e), xx(d) - xx(a), yy(b) - yy(e));
  c.fillStyle = "#f4cb78";
  for (const [j, [x, y]] of layout.CACHE.entries())
    if (p.caches & (1 << j)) c.fillRect(xx(x) - 2, yy(y) - 2, 4, 4);
  if (p.drop) c.fillRect(xx(p.dropX) - 3, yy(p.dropY) - 3, 6, 6);
  c.strokeStyle = "#93fbe0";
  c.beginPath();
  c.arc(xx(0), yy(0), 5, 0, 2 * Math.PI);
  c.stroke();
  c.save();
  c.translate(xx(p.x), yy(p.y));
  c.rotate(p.yaw);
  c.fillStyle = "white";
  c.beginPath();
  c.moveTo(0, -5);
  c.lineTo(3.5, 4);
  c.lineTo(0, 2.5);
  c.lineTo(-3.5, 4);
  c.fill();
  c.restore();
}
