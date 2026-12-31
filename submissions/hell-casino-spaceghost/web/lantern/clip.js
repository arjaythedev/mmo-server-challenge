// Replace the near plane for a view through an east-west doorway. In
// camera space the northward component of a point is -sin(yaw) X - cos(yaw) Z.
// Keep the half-space beyond the door, even when looking across it sideways.
export function clipDoor(matrix, distance, yaw, far, webgpu) {
  const depth = Math.abs(distance), side = Math.sign(distance);
  const east = -side * Math.sin(yaw), forward = side * Math.cos(yaw);
  // At a 90° horizontal FOV, the far corner with greatest distance into
  // the other room has X = sign(east) * far. Leave it on the far plane.
  const extent = Math.abs(east) + forward - depth / far;
  if (extent <= 0 || !side) return;
  // WebGPU clips at Z = 0, WebGL at Z = -W. In both cases W = -viewZ.
  const k = (webgpu ? 1 : 2) / extent;
  matrix[2] = east * k;
  matrix[10] = (webgpu ? 0 : 1) - forward * k;
  matrix[14] = -depth * k;
}

// Look out of the gilt stair into the pilothouse. Carry the eye back into
// the north end of MAP01 across the seam. A physical 448-unit opening
// keeps the distant deck out of the windows over the river on either side.
export function stairExit(x, y, eye, yaw) {
  if (y < 0) y += 7488;
  const doorY = 3168;
  const dy = doorY - y, c = Math.cos(yaw), s = Math.sin(yaw);
  // Clip the horizontal line of the sill against the camera's side
  // planes in world space. Perspective projection is safe after clipping.
  let left = -224 - x, right = 224 - x;
  for (const side of [-1, 1]) {
    const a = s + side*c, b = dy*(c-side*s);
    if (a > 0) left = Math.max(left, -b/a);
    else if (a < 0) right = Math.min(right, -b/a);
    else if (b < 0) return null;
  }
  if (right <= left) return null;
  const corner = (dx, h) => {
    const z = dx*s + dy*c;
    return (50 + 50*(dx*c - dy*s)/z) + "% " + (50 - 80*(h-eye)/z) + "%";
  };
  const clip = "polygon(" + [corner(left, -2), corner(right, -2),
    corner(right, 222), corner(left, 222)].join(",") + ")";
  return { y, eye, doorY, clip };
}
