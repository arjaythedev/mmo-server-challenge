// Surface light belongs to the canvas which last presented this instrument.
// A turn can release its meshes while another view is still drawing. Each
// subsequent pose reuses the same transferred buffer on the display thread.
const frames = new WeakMap();

export function receiveStand(canvas, frame) {
  if (frame.carrier) return receiveCart(canvas,frame);
  if (frame.tile) return receiveTile(canvas,frame);
  let { kind, pose, vertices, room } = frame;
  const last = frames.get(canvas);
  if (last?.kind === kind) vertices ??= last.vertices;
  if (pose && vertices) frames.set(canvas, { kind, pose, vertices, room });
  else if (last?.kind === kind) frames.delete(canvas);
}

export function standFrame(canvas, kind) {
  const frame = frames.get(canvas);
  if (kind && frame?.kind === kind) return frame;
}

// Keep the static panels independent of a travelling bandstand or a
// room being drawn on another canvas. The array identity tells the
// floor when the visible light changed without polling the worker.
const panels = new WeakMap();

function receiveTile(canvas,{tile,pose,vertices,fitting}) {
  let set = panels.get(canvas);
  if (!set) panels.set(canvas,set={map:new Map()});
  if (vertices) set.map.set(tile,{pose,vertices,fitting});
  else set.map.delete(tile);
  set.tiles = [...set.map.values()];
  set.frame = null;
  if (!set.tiles.length) panels.delete(canvas);
}

export function deckFrame(canvas,kind) {
  const set = panels.get(canvas);
  const live = standFrame(canvas,kind);
  if (!set) return live;
  if (!set.frame || set.frame.live!==live)
    set.frame = {kind:"promenade",room:-2,panels:set.tiles,live};
  return set.frame;
}

// The cart survives changes of venue. Keep the transferred cloud on
// its own, and discard a room's merged buffer as soon as the cart goes.
const carriers = new WeakMap();
function receiveCart(canvas,{clear,vertices,pose,stop}) {
  if (clear) return carriers.delete(canvas);
  vertices ??= carriers.get(canvas)?.vertices;
  if (vertices) carriers.set(canvas,{vertices,stop,model:{vertices,pose,fitting:true}});
}

// A table and its chairs can stand in front of the cart or behind it.
// Merge the two height orders once per stop. The cart is rigid and
// only turns about the vertical, so this order survives every heading.
function besideTable(room,cart) {
  const a = room.vertices, b = cart.vertices;
  const vertices = new Int32Array(a.length+b.length);
  const pose = new Float32Array(16);
  pose.set(room.pose.subarray(0,8));
  pose.set(cart.pose.subarray(0,8),8);
  const rise = 1024*cart.pose[1];
  let i=0, j=0;
  while (i<a.length || j<b.length) {
    // Copy whole runs of the room between successive cart heights.
    const start = i;
    const height = j===b.length ? -Infinity : b[j+1]+rise;
    while (i<a.length && a[i+1]>=height) i+=24;
    if (i>start) vertices.set(a.subarray(start,i),start+j);
    const first = j;
    while (j<b.length && (i===a.length || b[j+1]+rise>a[i+1])) j+=24;
    if (j>first) {
      vertices.set(b.subarray(first,j),i+first);
      // Byte 23 identifies the second transform. SH and opacity are unchanged.
      for (let at=i+first+5; at<i+j; at+=24) vertices[at] |= 1<<24;
    }
  }
  return {...room,vertices,pose,moving:true};
}

export function withCart(canvas,frame,stop) {
  if (!frame || !stop) return frame;
  const carrier = carriers.get(canvas), at = carrier?.stop;
  // The visible frame may still belong to the previous stop while
  // the device is busy. Never light a second location with that pose.
  if (!at || at.kind!==frame.kind || at.x!==stop.x || at.y!==stop.y ||
      at.h!==stop.h || at.yaw!==stop.yaw) return frame;
  if (carrier.source!==frame) {
    if (!frame.panels && !(frame.room>=1 && frame.room<=3)) return frame;
    carrier.image = frame.panels ? {...frame,carrier:carrier.model} : besideTable(frame,carrier.model);
    carrier.source = frame;
  }
  return carrier.image;
}
