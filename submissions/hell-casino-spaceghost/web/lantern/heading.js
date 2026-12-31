// The native camera sees 90 horizontal degrees. Cover a little more
// sky in every direction when turning so the next headings are already
// on the canvas. The central 640 by 400 keeps its full pixel density.
export const spanX = 760 / 640, spanY = 440 / 400;

// Transform a ray through the last image into the current eye space.
// At a fixed eye position this is independent of the depth of the
// scene. Do not translate the image or apply this to doorway cameras.
// The extreme corners require 1/(cos(a) - abs(sin(a))) times the
// nominal height. Stop just inside the overscan on both axes.
const limit = .08;
export function heading(width, shown, wanted) {
  const delta = wanted - shown;
  const yaw = Math.max(-limit, Math.min(limit, Math.atan2(Math.sin(delta), Math.cos(delta))));
  const c = Math.cos(yaw), s = Math.sin(yaw), f = Math.max(1, width) / 2;
  return [spanX*c, 0, 0, spanX*s/f,  0, spanY, 0, 0,  0, 0, 1, 0,  -f*s, 0, 0, c];
}
