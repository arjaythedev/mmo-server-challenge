// Match pavilionFinish's brass border and wooden boards. The exact
// pillar silhouette comes from behindCover in the live painter.
import { floorPanel, floorPaths, mirrorTile } from "../lantern/costume-mirror.js";

function ringPaths(p, h) {
  const eye = { x:p.x, y:p.y, h, horizon:p.horizon };
  const paths = [];
  paths[1] = floorPanel(eye,p.yaw,112,-80,80,.14);
  paths[6] = floorPanel(eye,p.yaw,146,-106,106,.14);
  paths[6].addPath(paths[1]); // even-odd clipping leaves the rim
  return paths;
}

export function ringMirror(ctx, p, eye, map) {
  let boards;
  return function reflect(pt, foot, size, levels, sheet, index, mirrored = false, mob = false, opacity = 1) {
    if (!sheet || pt.y >= 400 || eye <= pt.floor || pt.depth >= 768 || !opacity) return;
    const first = Math.max(0, Math.floor(pt.x-size/2));
    const stop = Math.min(640, Math.ceil(pt.x+size/2));
    if (first >= stop) return;
    // Floating boarders bob around the ground just like their poses
    // above it. The two gaps to the plane must be equal and opposite.
    const y = 2*pt.y-foot+size;
    let paths;
    if (p.layout) {
      if (!map) return;
      paths = floorPaths(map, pt.floor, Math.max(0,Math.ceil(pt.y)),
        Math.min(400,Math.ceil(y+size/5)), first, stop-1);
      if (!paths.length) return;
    } else {
      paths = boards ??= ringPaths(p, eye);
    }
    const side = mob ? 80 : 128, stride = side+32, cols = mob ? 4 : 5;
    ctx.save();
    ctx.globalAlpha *= opacity;
    ctx.beginPath();
    ctx.rect(first,pt.y,stop-first,400-pt.y);
    ctx.clip();
    mirrorTile(ctx, paths, {
      sheet, x: (index%cols)*stride, y: Math.floor(index/cols)*2*stride,
      width: stride, height: stride, levels,
    }, {
      x: pt.x+(mirrored ? .5 : -.5)*size, y,
      sx: (mirrored ? -size : size)/side, sy: size/side,
      depth: pt.depth, centre: pt.x, above: eye-pt.floor,
    });
    ctx.restore();
  };
}
