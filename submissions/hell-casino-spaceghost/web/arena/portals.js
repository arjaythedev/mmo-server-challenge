// Both worlds use Doom map units. The vertical plane is east-west on both ends.
export const halfOpening = 48;
export const ringMouth = { x: 0, y: -56 };
export const eyeHeight = 41;

export function crossDoor(from, to, door) {
  const before = from.y - door.y, after = to.y - door.y;
  if (!before || (before > 0 ? after > 0 : after < 0)) return null;
  const fraction = before / (before - after);
  const x = from.x + fraction * (to.x - from.x);
  return Math.abs(x - door.x) < halfOpening ? { x, y: door.y } : null;
}

export function throughDoor(eye, source, exit) {
  return { x: exit.x + eye.x - source.x, y: exit.y + eye.y - source.y, h: eye.h ?? eyeHeight };
}

// A real opening seen edge-on can straddle the camera. Clip in camera space
// before perspective division so the jamb stays attached to the floor on a strafe.
const shape = [[-48, 0], [48, 0], [48, 81], [38, 98], [18, 107], [-18, 107], [-38, 98], [-48, 81]];
export function doorOutline(camera, door) {
  const dx = door.x - camera.x, dy = door.y - camera.y;
  const distance = Math.hypot(dx, dy);
  if (distance > 540) return null;
  const sn = Math.sin(camera.yaw), cs = Math.cos(camera.yaw);
  const z = sn * dx + cs * dy, side = cs * dx - sn * dy;
  if (z + halfOpening < 0.1 || Math.abs(side) > z + 2 * halfOpening) return null;
  const horizon = 200 + (camera.horizon || 0);
  function project(outset) {
    const points = shape.map(([x,h]) => {
      const across = x * (1 + outset / halfOpening);
      return [side + across * cs, h * (1 + outset / 107) - camera.h, z + across * sn];
    });
    const path = new Path2D(), bounds = [Infinity, Infinity, -Infinity, -Infinity];
    let count = 0;
    function vertex([x,h,d]) {
      const sx = 320 + 320*x/d, sy = horizon - 320*h/d;
      if (!count++) path.moveTo(sx, sy); else path.lineTo(sx, sy);
      bounds[0] = Math.min(bounds[0], sx); bounds[1] = Math.min(bounds[1], sy);
      bounds[2] = Math.max(bounds[2], sx); bounds[3] = Math.max(bounds[3], sy);
    }
    let a = points.at(-1);
    for (const b of points) {
      if ((a[2] >= .1) !== (b[2] >= .1)) {
        const t = (.1 - a[2]) / (b[2] - a[2]);
        vertex([a[0] + t*(b[0]-a[0]), a[1] + t*(b[1]-a[1]), .1]);
      }
      if (b[2] >= .1) vertex(b);
      a = b;
    }
    path.closePath();
    return {path, bounds};
  }
  const outer = project(7);
  const [left,top,right,bottom] = outer.bounds;
  if (right <= 0 || bottom <= 0 || left >= 640 || top >= 400) return null;
  return {path: project(0).path, trim: project(2).path, outer: outer.path, distance,
    x: Math.max(0,left), y: Math.max(0,top), width: Math.min(640,right)-Math.max(0,left),
    height: Math.min(400,bottom)-Math.max(0,top)};
}

export function paintDoor(ctx, outline, liveView, moon) {
  // Three narrow mouldings surround the native view. There is no surface across the opening.
  ctx.fillStyle = moon ? "#223d42" : "#322d2e";
  ctx.fill(outline.outer);
  ctx.fillStyle = moon ? "#91c2bf" : "#b69c74";
  ctx.fill(outline.trim);
  ctx.save();
  ctx.clip(outline.path);
  ctx.drawImage(liveView, 0, 0);
  ctx.restore();
}
