// The splat renderer and the floor live on separate devices. Keep the
// archive on the render worker and pass a single, transferable instance
// buffer to the floor. Each draw thereafter needs only the mesh poses.
import { lumpBytes } from "./spz-archive.js";

// optics.py writes little-endian SPZ v3 with 24 RGB triples per point.
// A malformed or unsupported optional coating must leave the scene usable.
async function unpack(bytes, fraction, limit) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  const raw = new DataView(await new Response(stream).arrayBuffer());
  const count = raw.getUint32(8,true);
  if (raw.getUint32(0,true) !== 0x5053474e || raw.getUint32(4,true) !== 3 ||
      !count || count > limit || raw.getUint8(12) !== 4 || raw.getUint8(13) !== fraction ||
      raw.byteLength !== 16 + 92*count)
    throw Error("Unsupported reflection cloud");
  return {raw,count};
}

// Turn a height histogram into offsets in back-to-front order.
function descending(bins) {
  let head = 0;
  for (let i=bins.length-1; i>=0; --i) {
    const count = bins[i];
    bins[i] = head;
    head += count;
  }
}

export function transforms(parts) {
  const pose = new Float32Array(40);
  let i = 0;
  for (const { position:p, scale, quaternion:q } of parts) {
    pose[i++] = 64*p.x;
    pose[i++] = 64*p.y;
    pose[i++] = 64*p.z;
    pose[i++] = scale.x;
    pose[i++] = q.x;
    pose[i++] = q.y;
    pose[i++] = q.z;
    pose[i++] = q.w;
  }
  return pose;
}

// A reflected ray always climbs from the boards. Composite from high
// to low once for every viewing direction. Bucket the small moving parts
// by their pivot height, keeping their own local order within that band.
export async function mirrorCloud(wad, names, heights) {
  const cache = new Map();
  const parts = await Promise.all(["BODY",...names].map(key => {
    if (!cache.has(key)) cache.set(key,unpack(lumpBytes(wad,key),16,100000));
    return cache.get(key);
  }));
  // Cloud.foot starts each BODY with two contact shadows. They belong
  // to the deck itself. Reflecting those wide, dark ellipses a second
  // time veils the turned brass and hides the feet of the heron.
  const shadow = 2;
  if (parts[0].count < shadow) throw Error("Missing stand body");
  const n = parts.reduce((sum,p) => sum+p.count,0)-shadow;
  if (parts.length > 5 || n > 100000) throw Error("Oversized stand");
  const bins = new Uint32Array(4096);
  const order = new Uint16Array(n);
  let k = 0;
  for (let j=0; j<parts.length; ++j) {
    const {raw,count} = parts[j];
    const rise = heights[j];
    for (let i=j ? 0 : shadow; i<count; ++i) {
      const h = (raw.getInt32(18+9*i,true)>>8)/1024 + rise;
      const bin = Math.min(4095,Math.max(0,Math.floor((h+16)*32)));
      order[k++] = bin;
      ++bins[bin];
    }
  }
  descending(bins);
  // 96 bytes per instance. Keep every position bit, all three scales,
  // the packed quaternion and all 24 RGB triples from the Blood bake.
  const data = new Int32Array(n*24);
  k = 0;
  for (let j=0; j<parts.length; ++j) {
    const {raw,count} = parts[j];
    const sh = new Int32Array(raw.buffer,16+20*count);
    for (let i=j ? 0 : shadow; i<count; ++i) {
      const at = bins[order[k++]]++ * 24;
      copySplat(data,at,raw,count,sh,i,j,1);
    }
  }
  return data;
}

function copySplat(data, at, raw, count, sh, i, j, scale) {
  for (let axis=0; axis<3; ++axis)
    data[at+axis] = scale*(raw.getInt32(15+9*i+axis*3,true)>>8);
  data[at+3] = raw.getInt32(16+16*count+4*i,true);
  data[at+4] = (raw.getInt32(16+13*count+3*i,true)&0xffffff) |
    (raw.getUint8(16+9*count+i)<<24);
  data[at+5] = (raw.getInt32(16+10*count+3*i,true)&0xffffff) | (j<<24);
  for (let h=0; h<18; ++h) data[at+6+h] = sh[i*18+h];
}

// The casino rooms use twelve fractional bits, the much smaller
// instruments sixteen. Bring both to 1/1024 of a map unit so the
// mirror can project either without changing its precision.
export async function hallCloud(bytes) {
  return packRoom([await unpack(bytes,12,500000)],false);
}

export async function stairCloud(gilt, moon) {
  const halves = await Promise.all([gilt,moon].map(b => unpack(b,12,500000)));
  return packRoom(halves,true);
}

// The lower companionway reaches 36 units below MAP01. Its boards
// and inlays are rejected against each plane in the vertex shader.
export async function tileCloud(bytes) {
  return packRoom([await unpack(bytes,12,500000)],false,36);
}

function packRoom(parts,stairs,drop=0) {
  // A reflected ray rises monotonically. One height sort across the
  // seam keeps the two halves in the right order from either landing.
  // SPZ coordinates in these archives are in 1/64 of a map unit.
  const zero = (stairs ? 40 : drop)*64;
  const bins = new Uint32Array(32768+zero);
  let n = 0;
  for (const part of parts) {
    const {raw,count} = part;
    const order = part.order = new Uint16Array(count);
    for (let i=0; i<count; ++i) {
      const y = raw.getInt32(18+9*i,true)>>8;
      // Exclude the boards, their inlays and contact shadows. The
      // landing descends eight units per tread on both sides.
      let floor = -drop*64;
      if (stairs) {
        const d = Math.abs(raw.getInt32(21+9*i,true)>>8);
        floor = -8*64*Math.max(0,Math.min(5,Math.ceil((d-128*64)/(32*64))));
      }
      if (y <= floor+51) continue;
      const bin = Math.min(bins.length-1,y+zero);
      order[i] = bin;
      ++bins[bin];
      ++n;
    }
  }
  descending(bins);
  const data = new Int32Array(n*24);
  for (const {raw,count,order} of parts) {
    const sh = new Int32Array(raw.buffer,16+20*count);
    for (let i=0; i<count; ++i) {
      const bin = order[i];
      if (bin) copySplat(data,bins[bin]++*24,raw,count,sh,i,0,16);
    }
  }
  if (!data.length && !drop) throw Error("Empty pavilion");
  return data;
}
