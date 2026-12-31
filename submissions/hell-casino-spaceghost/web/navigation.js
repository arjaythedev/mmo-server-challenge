// Disk coordinates and collision use Doom map units. Only the gateway interprets lobby snapshots.
export function navigation(data) {
  const left = data.getInt16(0, true),
    bottom = data.getInt16(2, true);
  const width = data.getUint16(4, true),
    height = data.getUint16(6, true),
    step = data.getUint16(8, true);
  const bits = new Uint8Array(
    data.buffer,
    data.byteOffset + 10,
    data.byteLength - 10,
  );
  function cell(x, y) {
    const i = Math.floor((x - left) / step),
      j = Math.floor((y - bottom) / step);
    return i < 0 || j < 0 || i >= width || j >= height ? -1 : j * width + i;
  }
  const open = (i) => i >= 0 && !!(bits[i >> 3] & (1 << i % 8));
  const center = (i) => ({
    x: left + ((i % width) + 0.5) * step,
    y: bottom + (Math.floor(i / width) + 0.5) * step,
  });
  function canWalk(x, y, r = 12) {
    return (
      open(cell(x - r, y - r)) &&
      open(cell(x + r, y - r)) &&
      open(cell(x - r, y + r)) &&
      open(cell(x + r, y + r))
    );
  }
  function visible(a, b, walking = true, clearance = 12) {
    const n = Math.max(
      1,
      Math.ceil(Math.hypot(a.x - b.x, a.y - b.y) / (step / 3)),
    );
    for (let i = 0; i <= n; i++) {
      const x = a.x + ((b.x - a.x) * i) / n,
        y = a.y + ((b.y - a.y) * i) / n;
      if (walking ? !canWalk(x, y, clearance) : !open(cell(x, y))) return false;
    }
    return true;
  }
  // A deterministic nearest floor for core players travelling on the open v1 world outside the hull.
  const nearest = new Int32Array(width * height).fill(-1),
    queue = new Int32Array(nearest.length);
  function each(i, visit) {
    if (i % width) visit(i - 1);
    if ((i % width) + 1 < width) visit(i + 1);
    if (i >= width) visit(i - width);
    if (i + width < nearest.length) visit(i + width);
  }
  let head = 0,
    tail = 0;
  for (let i = 0; i < nearest.length; i++)
    if (open(i)) {
      nearest[i] = i;
      queue[tail++] = i;
    }
  while (head < tail) {
    const i = queue[head++];
    each(i, (j) => {
      if (nearest[j] === -1) {
        nearest[j] = nearest[i];
        queue[tail++] = j;
      }
    });
  }
  function onDeck(x, y) {
    if (canWalk(x, y)) return { x, y };
    x = Math.max(left + 1, Math.min(left + width * step - 1, x));
    y = Math.max(bottom + 1, Math.min(bottom + height * step - 1, y));
    return center(nearest[cell(x, y)]);
  }
  function path(from, to, allowed) {
    const a = onDeck(from.x, from.y),
      b = onDeck(to.x, to.y);
    function clear(start, end, clearance) {
      if (allowed) {
        const steps = Math.ceil(Math.hypot(end.x - start.x, end.y - start.y) / 10);
        for (let i = 1; i <= steps; i++)
          if (!allowed({ x: start.x + (end.x-start.x)*i/steps, y: start.y + (end.y-start.y)*i/steps })) return false;
      }
      return visible(start, end, true, clearance);
    }
    if (clear(a, b, 48)) return [b];
    const start = cell(a.x, a.y),
      end = cell(b.x, b.y);
    const prev = new Int32Array(nearest.length).fill(-1);
    let h = 0,
      t = 1;
    queue[0] = start;
    prev[start] = start;
    while (h < t && prev[end] === -1) {
      const i = queue[h++];
      each(i, (j) => {
        if (
          prev[j] === -1 &&
          open(j) &&
          (!allowed || allowed(center(j))) &&
          (j === end || canWalk(center(j).x, center(j).y, allowed ? 18 : 44))
        ) {
          prev[j] = i;
          queue[t++] = j;
        }
      });
    }
    if (prev[end] === -1) return [];
    const points = [b];
    for (let i = end; i !== start; i = prev[i]) points.push(center(i));
    points.push(center(start));
    points.reverse();
    const result = [];
    let last = a;
    for (let i = 0; i < points.length; ) {
      let j = i;
      while (j + 1 < points.length && clear(last, points[j + 1], allowed ? 18 : 42))
        j++;
      last = points[j];
      result.push(last);
      i = j + 1;
    }
    return result;
  }
  return { left, bottom, width, height, step, canWalk, onDeck, path, visible };
}
