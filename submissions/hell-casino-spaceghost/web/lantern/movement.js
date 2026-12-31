// Keep the current frame over moving clouds while the rest of the view
// accumulates sixteen samples. Group the centres once, in model space.
// A plume may have a much larger footprint than the railing below it.
const cache = new WeakMap();

function bounds(mesh) {
  let data = cache.get(mesh);
  if (data) return data;
  const cells = new Map();
  mesh.forEachSplat((_, p, scale, rotation, opacity) => {
    if (opacity < .5/255) return;
    // A shared key can only enlarge a group. The actual bounds use
    // all three continuous coordinates, including the local depth.
    const key = Math.floor(p.x*2) + 4096*(Math.floor(p.y*2) + 4096*Math.floor(p.z*2));
    const radius = Math.max(scale.x, scale.y, scale.z);
    const cell = cells.get(key);
    if (!cell) {
      cells.set(key, [p.x, p.y, p.z, p.x, p.y, p.z, radius]);
      return;
    }
    cell[0] = Math.min(cell[0], p.x);
    cell[1] = Math.min(cell[1], p.y);
    cell[2] = Math.min(cell[2], p.z);
    cell[3] = Math.max(cell[3], p.x);
    cell[4] = Math.max(cell[4], p.y);
    cell[5] = Math.max(cell[5], p.z);
    cell[6] = Math.max(cell[6], radius);
  });
  const groups = new Float64Array(cells.size * 7);
  let j = 0;
  for (const cell of cells.values()) {
    for (let k = 0; k < 3; ++k) {
      groups[j+k] = (cell[k+3]+cell[k])*.5;
      groups[j+k+3] = (cell[k+3]-cell[k])*.5;
    }
    groups[j+6] = cell[6];
    j += 7;
  }
  data = { groups, transform: mesh.matrixWorld.clone() };
  cache.set(mesh, data);
  return data;
}

export function movingArea(width, height) {
  // Union the moving bounds over the whole exposure. A note can leave
  // its old pixels behind in the sum, even after it has moved off screen.
  // Keep a span for each strip. Coordinates start at the top left.
  const step = Math.ceil(height/32), rows = Math.ceil(height/step);
  const left = new Int32Array(rows).fill(width), right = new Int32Array(rows);
  function project(minX, minY, near, maxX, maxY, far, largest, camera) {
    if (far <= 0) return;
    // A cloud straddling the eye plane has no finite screen extent.
    if (near < camera.near || !Number.isFinite(largest)) {
      left.fill(0);
      right.fill(width);
      return;
    }
    // Projection of a centre plus a conservative ellipse radius. The
    // shared renderer cuts off before four standard deviations. Bound
    // the perspective derivative on each axis at the closest depth,
    // plus a margin for the pixel filter and subpixel offsets.
    const r = 4 * largest / near;
    const p = camera.projectionMatrix.elements;
    const x0 = Math.min(minX/near, minX/far);
    const x1 = Math.max(maxX/near, maxX/far);
    const y0 = Math.min(minY/near, minY/far);
    const y1 = Math.max(maxY/near, maxY/far);
    const rx = r*Math.sqrt(1+Math.max(x0*x0,x1*x1));
    const ry = r*Math.sqrt(1+Math.max(y0*y0,y1*y1));
    const x = Math.floor(width * .5 * (1 - p[8] + p[0]*(x0-rx))) - 5;
    const u = Math.ceil(width * .5 * (1 - p[8] + p[0]*(x1+rx))) + 5;
    const y = Math.floor(height * .5 * (1 + p[9] - p[5]*(y1+ry))) - 5;
    const v = Math.ceil(height * .5 * (1 + p[9] - p[5]*(y0-ry))) + 5;
    if (u <= 0 || v <= 0 || x >= width || y >= height) return;
    const last = Math.min(rows, Math.ceil(v/step));
    for (let j = Math.max(0, Math.floor(y/step)); j < last; ++j) {
      left[j] = Math.max(0, Math.min(left[j], x));
      right[j] = Math.min(width, Math.max(right[j], u));
    }
  }
  return {
    include(mesh, camera) {
      const { groups, transform } = bounds(mesh);
      transform.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
      const scale = transform.getMaxScaleOnAxis();
      const m = transform.elements;
      // Apply the affine transform once at the centre, then project the
      // three half extents by its absolute linear part. Equivalent to
      // transforming all eight corners and taking their bounding box.
      for (let j = 0; j < groups.length; j += 7) {
        const a = groups[j], b = groups[j+1], c = groups[j+2];
        const x = m[0]*a + m[4]*b + m[8]*c + m[12];
        const y = m[1]*a + m[5]*b + m[9]*c + m[13];
        const z = -(m[2]*a + m[6]*b + m[10]*c + m[14]);
        const l = groups[j+3], w = groups[j+4], h = groups[j+5];
        const dx = Math.abs(m[0])*l + Math.abs(m[4])*w + Math.abs(m[8])*h;
        const dy = Math.abs(m[1])*l + Math.abs(m[5])*w + Math.abs(m[9])*h;
        const dz = Math.abs(m[2])*l + Math.abs(m[6])*w + Math.abs(m[10])*h;
        project(x-dx, y-dy, z-dz, x+dx, y+dy, z+dz, groups[j+6]*scale, camera);
      }
    },
    outside(draw) {
      // Merge consecutive identical strips into disjoint scissor boxes.
      for (let i = 0, end; i < rows; i = end) {
        const a = left[i], b = right[i];
        end = i + 1;
        while (end < rows && left[end] === a && right[end] === b) ++end;
        const y = i*step, h = Math.min(height, end*step) - y;
        if (a > 0) draw(0, y, a, h);
        if (b && b < width) draw(b, y, width-b, h);
      }
    },
  };
}
