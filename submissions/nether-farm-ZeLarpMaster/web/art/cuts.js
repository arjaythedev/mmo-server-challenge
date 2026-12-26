/* What the scythes have cut in the wild growth: a sparse map from a growth cell to the time it was cut, on this client only. A cut cell
   regrows (about 90 s outside the Blessing, about 10 s inside it) and is forgotten once it has; the map never holds more than a few
   thousand cells, the oldest going first. */
const MAX = 6000;
const cells = new Map();                  // cell id -> time of the cut in ms

export const REGROW = 90000, REGROW_BLESSED = 10000;
export const cutAt = (cell) => cells.get(cell);

/* one swing at (x, y) facing `face`: the arc in front, 23 units deep, and a little behind the feet */
export function swing(x, y, face, now) {
  for (let gy = Math.floor((y - 24) / 8); gy <= Math.floor((y + 24) / 8); gy++) {
    for (let gx = Math.floor((x - 24) / 8); gx <= Math.floor((x + 24) / 8); gx++) {
      const dx = (gx + 0.5) * 8 - x, dy = (gy + 0.5) * 8 - y, d = Math.hypot(dx, dy);
      if (d < (dx * face > -3 ? 23 : 11)) { const id = gx * 65536 + gy; cells.delete(id); cells.set(id, now); }
    }
  }
  if (cells.size > MAX) forget(now);
}
/* drops what has regrown; if the map is still too big, the oldest cuts */
export function forget(now) {
  for (const [id, t] of cells) { if (now - t < REGROW) break; cells.delete(id); }
  while (cells.size > MAX) cells.delete(cells.keys().next().value);
}
export const size = () => cells.size;
