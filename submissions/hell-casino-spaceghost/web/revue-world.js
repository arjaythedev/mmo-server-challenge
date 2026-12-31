import { touchesStand } from "./lantern/parlor-clip.js";
import { stand, crossing, drift } from "./lantern/bandstand.js";
import { ghostPacket, instrumentSprite } from "./revue-art.js";

const screenWidth = 640,
  screenHeight = 400;
const textures = new WeakMap();
// Read each small sprite once. The full Doom framebuffer already lives in WASM.
function textureFor(image) {
  if (textures.has(image)) return textures.get(image);
  const width = image.width,
    height = image.height;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0);
  const data = ctx.getImageData(0, 0, width, height).data;
  const texture = {
    width,
    height,
    words: new Uint32Array(data.buffer, data.byteOffset, width * height),
  };
  textures.set(image, texture);
  return texture;
}

function over(src, dst, sa) {
  const da = dst >>> 24;
  if (sa === 255 || da === 0) return src;
  const front = sa * 255,
    back = da * (255 - sa),
    total = front + back;
  const red = Math.round(((src & 255) * front + (dst & 255) * back) / total);
  const green = Math.round(
    (((src >>> 8) & 255) * front + ((dst >>> 8) & 255) * back) / total,
  );
  const blue = Math.round(
    (((src >>> 16) & 255) * front + ((dst >>> 16) & 255) * back) / total,
  );
  return (
    ((Math.round(total / 255) << 24) | (blue << 16) | (green << 8) | red) >>> 0
  );
}

// Bit zero comes from Doom's wall-clipped sprites and tipping hand. Bit one
// is the painted sky, which the WebGPU renderer also takes from Doom.
export function blitSprite(
  pixels,
  mask,
  texture,
  x,
  y,
  width,
  height,
  clipHeight,
) {
  const left = Math.max(0, x),
    right = Math.min(screenWidth, x + width);
  const top = Math.max(0, y),
    bottom = Math.min(screenHeight, y + height, y + clipHeight);
  let painted = false;
  for (let oy = top; oy < bottom; oy++) {
    const row =
      Math.floor(((oy - y) * texture.height) / height) * texture.width;
    let dest = oy * screenWidth + left;
    for (let ox = left; ox < right; ox++, dest++) {
      if (mask[dest] & 1) continue;
      const src =
        texture.words[row + Math.floor(((ox - x) * texture.width) / width)];
      const alpha = src >>> 24;
      if (alpha === 0) continue;
      pixels[dest] = alpha === 255 ? src : over(src, pixels[dest], alpha);
      painted = true;
    }
  }
  return painted;
}

// Local bounds of the packet on the starboard river. Instruments
// instead use the same convex outlines as the wardrobe pass.
const cabins = [
  [-1074, 1074, 0, 73, -143, 217],
  [-955, 903, 73, 259, -140, 207],
  [-737, 732, 259, 344, -65, 186],
  [16, 407, 344, 470, 40, 180],
  [340, 543, 340, 685, 0, 192],
];

function through(origin, dir, bounds) {
  let near = 2,
    far = Infinity;
  for (let j = 0; j < 3; ++j) {
    const d = dir[j],
      a = bounds[j * 2] - origin[j],
      b = bounds[j * 2 + 1] - origin[j];
    if (Math.abs(d) < 1e-9) {
      if (a > 0 || b < 0) return false;
      continue;
    }
    const t = a / d,
      u = b / d;
    near = Math.max(near, Math.min(t, u));
    far = Math.min(far, Math.max(t, u));
    if (near > far) return false;
  }
  return true;
}

function pickBoat(px, py, { x, y, h, yaw }, time) {
  const u = (px - 320) / 320;
  const a = yaw - Math.PI / 2;
  const dir = [
    Math.sin(a) + u * Math.cos(a),
    (200 - py) / 320,
    Math.cos(a) - u * Math.sin(a),
  ];
  const origin = [crossing.y - drift(time) - y, h + 96, x - crossing.x];
  return cabins.some((box) => through(origin, dir, box));
}

export function revueScenery(deck, revue, project) {
  // The Orpheum's instrument sits at x = -2080 on the lip of the dais.
  const offsets = { music: 160, lights: 104, engine: 112, river: 160 };
  const widths = { music: 75, lights: 55, engine: 43, river: 57, boat: 515 };
  const props = [],
    visible = [],
    meshes = [],
    hits = [];
  let lastMask, cast;
  for (const { act, where, el: trigger } of revue.pins) {
    const angle = (where.face * Math.PI) / 180;
    const along = (d) => ({
      x: where.x + Math.sin(angle) * d,
      y: where.y + Math.cos(angle) * d,
    });
    const sector = (p) => deck.sectorAt(p.x / deck.units, -p.y / deck.units);
    if (act.kind !== "finale") {
      const spot = along(offsets[act.kind]);
      props.push({
        kind: act.kind,
        spot,
        base: sector(spot).floorHeight,
        witness: where,
        trigger,
      });
      continue;
    }
    let shore = where,
      rail = where,
      railHeight = 20;
    for (let distance = 32; distance <= 1280; distance += 16) {
      const next = along(distance),
        s = sector(next);
      if (s.floorTexture === "HCWATER") {
        // MAP01 sinks HCWATER below the sky plane. The visible river is in
        // the painted horizon. Its near edge is the top of the actual gunwale.
        props.push({
          kind: "boat",
          spot: along(distance + 600),
          base: railHeight + 65,
          witness: where,
          shore,
          rail,
          railHeight,
          sideways: { x: Math.cos(angle), y: -Math.sin(angle) },
          trigger,
        });
        break;
      }
      if (s.floorTexture === "HCGILT") {
        rail = next;
        railHeight = s.floorHeight;
      }
      if (deck.nav.canWalk(next.x, next.y)) shore = next;
    }
  }
  function refresh(position) {
    visible.length = 0;
    for (const p of props) {
      if (p.shore && !revue.shipAfloat()) continue;
      if (Math.hypot(position.x - p.witness.x, position.y - p.witness.y) > 930)
        continue;
      const point = project(p.spot, p.base);
      if (!point || point.x < -0.24 || point.x > 1.24) continue;
      if (!deck.nav.visible(position, p.witness, false)) continue;
      if (p.shore && !deck.nav.visible(position, p.shore, false)) continue;
      visible.push(p);
    }
    visible.sort(
      (a, b) =>
        Math.hypot(position.x - b.spot.x, position.y - b.spot.y) -
        Math.hypot(position.x - a.spot.x, position.y - a.spot.y),
    );
    hits.length = 0;
  }
  function models() {
    meshes.length = 0;
    for (const p of visible) {
      if (!((project(p.spot, p.base)?.depth ?? 0) >= 38)) continue;
      meshes.push(
        (p.model ??= {
          kind: p.kind,
          x: p.spot.x,
          y: p.spot.y,
          h: p.base,
          face: p.witness.face,
        }),
      );
    }
    // A worker may still hold the previous pose in its queue.
    if (meshes.length) return meshes.slice();
  }
  function instruments(active) {
    if (active & ~stand.boat)
      return visible.filter((p) => !p.shore && active & stand[p.kind]);
  }
  function draw(pixels, mask, time, animate, active, camera, clothes) {
    cast = clothes;
    lastMask = mask;
    hits.length = 0;
    let packetVisible = false;
    const frame = animate ? Math.floor(time / 140) % 8 : 0;
    for (const p of visible) {
      const boat = p.kind === "boat";
      const drift = boat && animate ? 106 * Math.sin(time / 12600) : 0;
      const location = drift
        ? {
            x: p.spot.x + p.sideways.x * drift,
            y: p.spot.y + p.sideways.y * drift,
          }
        : p.spot;
      const point = project(location, p.base);
      if (!point || point.depth < 38) continue;
      if (active & stand[p.kind]) {
        if (boat) packetVisible = true;
        hits.push({
          model: p,
          camera,
          seconds: animate ? time / 1000 : 0,
          trigger: p.trigger,
        });
        continue;
      }
      const image = boat ? ghostPacket() : instrumentSprite(p.kind, frame);
      if (!image) continue;
      const w = Math.max(1, Math.round((widths[p.kind] * 320) / point.depth));
      const h = Math.max(1, Math.round((w * image.height) / image.width));
      const x = Math.round(point.x * screenWidth - w / 2),
        y = Math.round(point.y * screenHeight - h);
      if (x + w <= 0 || x >= screenWidth || y + h <= 0 || y >= screenHeight)
        continue;
      const railing = boat && project(p.rail, p.railHeight + 2);
      const clip = railing
        ? Math.min(h, Math.floor(railing.y * screenHeight - y))
        : h;
      if (clip <= 0) continue;
      const texture = textureFor(image);
      if (!blitSprite(pixels, mask, texture, x, y, w, h, clip)) continue;
      if (boat) packetVisible = true;
      hits.push({ x, y, w, h, clip, texture, trigger: p.trigger });
    }
    return packetVisible;
  }
  function use(x, y) {
    const px = Math.floor(x),
      py = Math.floor(y);
    if (
      !lastMask ||
      px < 0 ||
      py < 0 ||
      px >= screenWidth ||
      py >= screenHeight
    )
      return false;
    const i = py * screenWidth + px;
    const depth = lastMask[i] & 1 ? (cast?.depthAt?.(i) ?? 0) : Infinity;
    if (!depth) return false;
    const hit = hits.findLast((h) => {
      if (h.model && h.model.kind !== "boat")
        return touchesStand(h.model, h.camera, x, y, depth);
      if (depth !== Infinity) return false;
      if (h.model) return pickBoat(x, y, h.camera, h.seconds);
      if (x < h.x || x >= h.x + h.w || y < h.y || y >= h.y + h.clip)
        return false;
      const tx = Math.floor(((x - h.x) * h.texture.width) / h.w);
      const ty = Math.floor(((y - h.y) * h.texture.height) / h.h);
      return h.texture.words[ty * h.texture.width + tx] >>> 24;
    });
    if (hit) hit.trigger.click();
    return !!hit;
  }
  return {
    refresh,
    models,
    instruments,
    draw,
    use,
    hasVisible: () => visible.length > 0,
  };
}
