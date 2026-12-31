// Six diffuse directions per Retina sample, in the same order and local
// coordinates as glassworks. The static clouds already contain this light.
// Only the moving Doom foreground needs to sample it while playing.
export function readLights(buffer) {
  const view = new DataView(buffer), fields = new Map();
  if (view.getUint32(0) !== 0x48434c31) throw Error("Expected HCL1 light probes");
  for (let p = 4; p < view.byteLength;) {
    const n = view.getUint8(p), count = view.getUint16(p + 1, true);
    const radius = view.getUint16(p + 3, true);
    p += 5;
    const name = new TextDecoder().decode(new Uint8Array(buffer, p, n));
    p += n;
    if (!n || !count || !radius || fields.has(name) || p + count * 24 > view.byteLength)
      throw Error("Invalid light field " + name);
    const samples = new Float32Array(count * 21);
    for (let i = 0; i < samples.length; i += 21) {
      for (let k = 0; k < 3; k++, p += 2) samples[i + k] = view.getInt16(p, true);
      for (let k = 3; k < 21; k++) samples[i + k] = view.getUint8(p++) / 200;
    }
    fields.set(name, { radius, samples });
  }
  return fields;
}

export async function loadLights() {
  const response = await fetch(new URL("./bounce.bin", import.meta.url));
  if (!response.ok) throw Error("No foreground light samples");
  return readLights(await response.arrayBuffer());
}

// Compact support with zero slope at the boundary. Positions are east,
// height, north. The +Z face of a Retina camera points south.
export function ambient({ samples, radius }, x, h, y, out) {
  let sum = 0, nearest = Infinity, best = 0;
  out.fill(0);
  for (let i = 0; i < samples.length; i += 21) {
    const dx = x - samples[i], dy = y - samples[i + 2], dh = h - samples[i + 1];
    const d = (dx * dx + dy * dy + dh * dh) / (radius * radius);
    if (d < nearest) { nearest = d; best = i; }
    if (d >= 1) continue;
    const w = (1 - d) * (1 - d) / (1 / 64 + d);
    for (let k = 0; k < 18; k++) out[k] += w * samples[i + 3 + k];
    sum += w;
  }
  for (let k = 0; k < 18; k++) out[k] = sum ? out[k] / sum : samples[best + 3 + k];
  return out;
}

// Both landings occupy one coordinate frame in the stairwell model.
function room(fields, key, y, h) {
  if (key === "lantern") {
    key = "stairwell";
    y -= y > 0 ? 3744 : -3744;
    h -= 40;
  }
  return [fields?.get(key), y, h];
}

export function gloveLight(fields, key, x, y, h, yaw) {
  return fabricLight(fields, key, x, y, h - 13, yaw);
}

export function fabricLight(fields, key, x, y, h, yaw) {
  const [field, z, height] = room(fields, key, y, h);
  if (!field) return [64,64,64];
  ambient(field, x, height, z, cube);
  const sin = Math.sin(yaw), cos = Math.cos(yaw);
  const east = sin > 0 ? 3 : 0, south = cos < 0 ? 15 : 12;
  const levels = [];
  for (let c = 0; c < 3; ++c) {
    const face = cube[east+c] * sin * sin + cube[south+c] * cos * cos;
    levels.push(Math.round(64 * Math.sqrt(.48 + .42 * (face + cube[6+c]))));
  }
  return levels;
}

const width = 640, stride = 80, columns = width / stride + 1;
const cube = new Float32Array(18);
// Differences between opposing faces estimate the direction of incident
// light. Project away from the brighter side and limit the length at dusk.
function luminance(i) {
  return .2126*cube[i] + .7152*cube[i+1] + .0722*cube[i+2];
}
// The opposing Retina faces give the direction of the strongest returning
// light. Rotate it into the glove's axes. The reflecting normal bisects
// this direction and the ray back to the eye, along local +Z.
export function coinLight(fields, key, x, y, h, yaw) {
  const [field, z, height] = room(fields,key,y,h);
  if (!field) return;
  ambient(field,x,height-13,z,cube);
  return halfVector(yaw);
}

function halfVector(yaw) {
  const east = luminance(0)-luminance(3), north = luminance(15)-luminance(12);
  const a = Math.cos(yaw), b = Math.sin(yaw);
  const right = a*east-b*north, up = luminance(6)-luminance(9);
  const back = -b*east-a*north;
  const length = Math.hypot(right,up,back);
  if (length<.003 || back<-.999*length) return;
  const view = back+length;
  const gain = Math.min(1,4*length)*Math.min(1,view/length);
  const scale = 1024/Math.hypot(right,up,view);
  return [Math.round(right*scale), Math.round(up*scale),
    Math.round(view*scale), Math.round(gain*255)];
}

export function shadowAxis(field, x, y, h, height) {
  if (!field || !(height > 0)) return;
  ambient(field, x, h + height*.5, y, cube);
  const east = luminance(3) - luminance(0);
  const north = luminance(12) - luminance(15);
  const lift = Math.max(.08, luminance(6) - luminance(9));
  const tilt = Math.hypot(east, north);
  if (tilt < .003) return;
  const length = .82*height / Math.hypot(tilt, lift);
  return { x: east*length, y: north*length, strength: Math.min(.52, 3.8*tilt) };
}

// Sample the illumination at the centre of the die. The one-unit axis
// gives an offset per unit of flight, in camera right and forward axes.
export function chipLight(fields, key, x, y, h, yaw) {
  const [field, z, height] = room(fields, key, y, h);
  const a = shadowAxis(field, x, z, height-.5, 1);
  // The same six faces light the metal above the cast. Read them
  // before the next sample overwrites the shared probe buffer.
  const ray = field && halfVector(yaw);
  if (!a) return { across: 0, forward: 0, ray };
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return { across: a.strength*(c*a.x-s*a.y), forward: a.strength*(s*a.x+c*a.y), ray };
}

// Transform the feet into local probe coordinates, including the 40-unit
// rise at either landing.
export function deckShadow(camera, q, floor) {
  const [field, z, h] = room(camera.lights, camera.key,
    q.y - (camera.origin?.y ?? 0), floor);
  return shadowAxis(field, q.x - (camera.origin?.x ?? 0), z, h, 56);
}

const lit = new Float32Array(32 * columns * 3);
const used = new Uint8Array(32 * columns), spans = new Uint8Array(32 * width / stride);
const gains = new Uint32Array(32 * width);

// The low three bits retain Doom's ownership and wall clipping. Each
// visible sprite supplies a five-bit depth, with more precision near the
// player. Sample only the occupied depth/column pairs, then interpolate
// horizontally so there are no seams across a coat or the player's hand.
export function lightActors(dst, src, mask, layer, fields, key, x, y, h, yaw, clothes) {
  let field;
  [field, y, h] = room(fields, key, y, h);

  const sin = Math.sin(yaw), cos = Math.cos(yaw);
  used.fill(0);
  spans.fill(0);
  function sample(index, depth, column) {
    const hand = depth === 31;
    const d = hand ? 0 : 256 * depth / (31 - depth);
    const right = (column * stride - 320) * d / 320;
    ambient(field, x + d * sin + right * cos, h - (hand ? 13 : 0),
      y + d * cos - right * sin, cube);
    // A billboard faces the eye. Mix in the overhead light for tilted
    // shoulders and the upturned glove. Keep the sprite's own shading.
    const east = sin > 0 ? 3 : 0, south = cos < 0 ? 15 : 12;
    const lift = hand ? .50 : .29;
    for (let c = 0; c < 3; c++) {
      const face = cube[east+c] * sin * sin + cube[south+c] * cos * cos;
      const fill = face * (1 - lift) + cube[6+c] * lift;
      lit[3 * index + c] = Math.sqrt(.48 + .84 * fill);
    }
    used[index] = 1;
  }

  function span(depth, block) {
    const index = depth * columns + block;
    if (!used[index]) sample(index, depth, block);
    if (!used[index + 1]) sample(index + 1, depth, block + 1);
    const a = 3 * index, x = depth * width + block * stride;
    for (let j = 0; j < stride; j++) {
      const t = j / stride;
      const r = lit[a] * (1 - t) + lit[a + 3] * t;
      const g = lit[a + 1] * (1 - t) + lit[a + 4] * t;
      const b = lit[a + 2] * (1 - t) + lit[a + 5] * t;
      // Three ten-bit multipliers (1.0 = 512) fit in one table load.
      gains[x + j] = (r * 512 + .5) | ((g * 512 + .5) << 10) | ((b * 512 + .5) << 20);
    }
    spans[x / stride] = 1;
  }

  // A full foreground is mostly transparent. Test sixteen pixels at
  // once. When compositing over the tracer, the source and destination
  // alias, so clear transparent runs only after reading their mask.
  const words = mask.byteOffset & 3 ? null :
    new Uint32Array(mask.buffer, mask.byteOffset, mask.length >>> 2);
  const want = layer * 0x01010101;
  const owners = clothes?.owners;
  const inplace = dst === src;
  if (!inplace) dst.fill(0);
  let next = 0;
  for (let first = 0; first < dst.length; first += 16) {
    const w = first >>> 2;
    if (words && first + 16 <= dst.length &&
        !((words[w] | words[w+1] | words[w+2] | words[w+3]) & want)) continue;
    if (inplace && next < first) dst.fill(0, next, first);
    next = Math.min(first + 16, dst.length);
    for (let i = first; i < next; ++i) {
      const flags = mask[i];
      if (!(flags & layer)) {
        if (inplace) dst[i] = 0;
        continue;
      }
      const rgb = src[i];
      // The larger costume has its own lighting. Mark visible poses
      // during clipping to avoid shading and then erasing those pixels.
      if (owners && owners[i] && rgb) {
        clothes.visible[owners[i]] = 1;
        if (inplace) dst[i] = 0;
        continue;
      }
      const depth = flags >>> 3;
      if (!field || !depth) { dst[i] = rgb; continue; }
      const x = i % width;
      const at = depth * width + x;
      if (!spans[(at / stride) | 0]) span(depth, (x / stride) | 0);
      const k = gains[at];
      const r = ((rgb & 255) * (k & 1023) + 256) >> 9;
      const g = ((rgb >> 8 & 255) * (k >> 10 & 1023) + 256) >> 9;
      const b = ((rgb >> 16 & 255) * (k >>> 20) + 256) >> 9;
      dst[i] = (rgb & 0xff000000) | Math.min(255, r) |
        (Math.min(255, g) << 8) | (Math.min(255, b) << 16);
    }
  }
  if (inplace && next < dst.length) dst.fill(0, next);
}
