// Doom's surfaces[x][y] indexes the same signed-height facet as the
// grain and light pass. Only polished horizontal faces can reflect.
// Numbers match the one-based finish IDs in doom/engine/facets.h.
import { contactStamp, filteredEllipse } from "./contact.js";
import { dyeCache } from "./dye.js";

const finish = [
  null,
  { shine: .11, gain: .65, rough: true },   // teak
  { shine: .16, gain: .65, rough: true },   // parquet
  { shine: .29, gain: .96, rough: false },  // marble
  null, null,                               // runner, damask
  { shine: .40, gain: .82, rough: true },   // iron
];

export function floorMask(doom, memory) {
  const src = doom._casino_floor?.();
  if (!src || !doom._casino_facets) return;
  const facets = doom._casino_facets();
  return {
    columns: new Uint8Array(memory, src, 640*400),
    planes: new Uint8Array(memory, facets, 1024),
  };
}

function planeHeight(planes, p) {
  return planes[p+2] + 256*planes[p+3] - (planes[p+3] >= 128 ? 65536 : 0);
}

function receiver(material, shade) {
  return finish[material] || (shade && (material === 4 || material === 5));
}

// The native wall clips are vertical runs. Intersect them with the floor
// codes under this pose. A wall, a higher step and the runner can all
// interrupt a reflection in the same column.
export function floorPaths({ columns, planes }, feet, floor, end, x0, x1, rows, start, shade = false) {
  const result = [];
  // Coalesce identical neighbours. On an open stretch of marble this
  // gives Canvas one rectangle for the whole pose, even at the rail.
  let last = 0, left, right, high, low;
  function flush() {
    if (last) (result[last] ??= new Path2D()).rect(left,high,right-left,low-high);
  }
  for (let x = x0; x <= x1; ++x) {
    const band = rows ? rows[start+x] : 400 << 16;
    const bottom = Math.min(band >>> 16, end);
    if ((band & 65535) > floor || bottom <= floor) continue;
    const column = 400*x;
    for (let y = floor; y < bottom;) {
      const code = columns[column+y], first = y++;
      while (y < bottom && columns[column+y] === code) ++y;
      if (!code || code === 255) continue;
      const p = 4*code;
      if (planes[p+1] !== 2 || !receiver(planes[p], shade)) continue;
      // The runner takes a shadow but no reflected image. Join adjoining
      // strips of different materials into a single shadow path.
      const material = shade ? 1 : planes[p];
      const height = planeHeight(planes,p);
      if (height !== feet) continue;
      if (material !== last || x !== right || first !== high || y !== low) {
        flush();
        last = material;
        left = x;
        high = first;
        low = y;
      }
      right = x+1;
    }
  }
  flush();
  return result;
}

// Project a rectangle of level floor, clipping the edges at the eye
// before perspective division. The camera can be outside a doorway.
export function floorPanel(eye, yaw, x, south, north, z = 0) {
  const sin = Math.sin(yaw), cos = Math.cos(yaw);
  function ray(east, y) {
    const dx = east-eye.x, dy = y-eye.y;
    return { right: dx*cos-dy*sin, depth: dx*sin+dy*cos };
  }
  const path = new Path2D();
  let start = true;
  function corner(right, depth) {
    const u = 320+320*right/depth, v = 200+(eye.horizon || 0)+320*(eye.h-z)/depth;
    if (start) path.moveTo(u,v);
    else path.lineTo(u,v);
    start = false;
  }
  let a = ray(-x,north);
  for (const b of [ray(-x,south), ray(x,south), ray(x,north), a]) {
    if ((a.depth < 1) !== (b.depth < 1)) {
      const t = (1-a.depth)/(b.depth-a.depth);
      corner(a.right+t*(b.right-a.right),1);
    }
    if (b.depth >= 1) corner(b.right,b.depth);
    a = b;
  }
  path.closePath();
  return path;
}

const dye = dyeCache(40,.18,.89,1024*1024);
const neutral = [64,64,64,64,64,64];

function reflectionGain(m, depth, centre, above) {
  const grazing = 1-above/Math.hypot(depth, (centre-320)*depth/320, above);
  const fade = Math.min(1, (768-depth)/384);
  const { shine, gain } = finish[m];
  return fade*gain*(shine+(1-shine)*grazing**5);
}

// The viewing angle varies with distance to the feet, including at
// the edges of the frame. Use the same light as the upright artwork.
export function mirrorTile(ctx, paths, tile, pose) {
  const { sheet, x, y, width, height, levels } = tile;
  const { depth, centre, above } = pose;
  for (let m = 1; m < paths.length; ++m) {
    if (!paths[m]) continue;
    const { rough } = finish[m];
    const image = dye(sheet, x, y+(rough ? height : 0), width, height, levels || neutral);
    ctx.save();
    ctx.clip(paths[m], "evenodd");
    ctx.globalAlpha *= reflectionGain(m, depth, centre, above);
    ctx.translate(pose.x, pose.y);
    ctx.scale(pose.sx, -pose.sy);
    ctx.imageSmoothingQuality = "medium";
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(image, -16, -16);
    ctx.restore();
  }
}

// The low oval and chair backs replace Doom's private table sectors.
// Omit a column if furniture cuts the sight line to the actor's feet.
function tablePaths(map, rows, i, depth, floor, end) {
  const path = new Path2D();
  let a, covered = false;
  for (let x = rows[i+1]; x <= rows[i+2]+1; ++x) {
    const free = x <= rows[i+2] && (rows[i+10+x]&65535) <= floor &&
      map.clip(x,depth) >= 400;
    if (free && a == null) a = x;
    if (!free && a != null) {
      path.rect(a,floor,x-a,end-floor);
      a = null;
      covered = true;
    }
  }
  const paths = [];
  if (covered) paths[map.material] = path;
  return paths;
}

// The die turns about a vertical axis, so viewed from below it has the
// same facing. Each row of floor-mint is an independently splatted pose.
// Match reflected_mint in polish.blood, from contact to a high throw.
const radii = Array.from({ length: 13 }, (_, j) => j ? 1.5**(j-1)/16 : 0);
const span = j => 8+9.2*radii[j];
const die = dyeCache(16, .24, .76);
const bands = new Int32Array(650);
let blend;

function upperLevel(radius) {
  let j = 1;
  while (j < radii.length-1 && radii[j] < radius) ++j;
  return j;
}

function coinImage(sheet, angle, levels, radius) {
  const hi = upperLevel(radius), lo = hi-1, size = span(hi);
  // Interpolate the variance, preserving the second moment of the lobe.
  const mix = Math.min(1, (radius**2-radii[lo]**2)/(radii[hi]**2-radii[lo]**2));
  // Mix premultiplied pixels on a common world grid. The two levels
  // have different coverage. Source-over would darken the middle.
  if (!blend) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 192;
    blend = canvas.getContext("2d");
    blend.globalCompositeOperation = "lighter";
    blend.imageSmoothingQuality = "high";
  }
  blend.clearRect(0,0,192,192);
  for (let j = lo; j <= hi; ++j) {
    const tile = die(sheet, 128*angle, 128*j, 128, 128, levels || neutral);
    const w = 192*span(j)/size;
    blend.globalAlpha = j === hi ? mix : 1-mix;
    blend.drawImage(tile, (192-w)/2, (192-w)/2, w, w);
  }
  return { image: blend.canvas, size };
}

// The sprite's wall clips stop at its outline. Continue only the nearest
// band into the soft fringe. Every pixel must still land on an actual
// horizontal facet, or inside a table room and clear of its furniture.
function coinPaths(map, rows, i, z, depth, floor, end, centre, half, shade = false) {
  const left = Math.max(0, Math.floor(centre-half));
  const right = Math.min(639, Math.floor(centre+half));
  const first = rows[i+1], last = rows[i+2];
  bands[1] = left;
  bands[2] = right;
  for (let x = left; x <= right; ++x)
    bands[10+x] = rows[i+10+Math.max(first,Math.min(x,last))];
  return map.panel ? tablePaths(map, bands, 0, depth, floor, end)
    : floorPaths(map, z, floor, end, left, right, bands, 10, shade);
}

// Project the horizontal cross section of a rotating die along the
// incoming light. The diameter of a uniform disk contributes R²/4,
// the thickness of the straight rim contributes halfWidth²/3.
export function chipCast(angle, centre, depth, horizon, above, lift, axis) {
  if (lift <= 0 || lift >= 32 || above <= 0 || depth < 8) return;
  const distance = depth + axis.forward*lift;
  if (distance < 8) return;
  const u = ((centre-320)*depth/320 + axis.across*lift)/distance;
  const v = above/distance, k = 320/distance;
  const c = Math.cos(angle), s = Math.sin(angle);
  const disk = 3.35**2/4, edge = (.116*3.35)**2/3, height = 3.76**2/4;
  const penumbra = (.72+.29*Math.max(0,lift-3.76))**2;
  const xx = disk*c*c + edge*s*s + height*axis.across**2 + penumbra;
  const xy = (disk-edge)*c*s + height*axis.across*axis.forward;
  const yy = disk*s*s + edge*c*c + height*axis.forward**2 + penumbra;
  // Apply the perspective Jacobian for the horizontal plane. The stamp
  // fades as the same amount of intercepted light spreads over more floor.
  const axes = filteredEllipse(k*k*(xx-2*u*xy+u*u*yy),
    k*k*v*(u*yy-xy), k*k*v*v*yy);
  const strength = Math.min(.68,1.4/Math.sqrt(xx*yy-xy*xy))*Math.min(1,(32-lift)/8);
  return { x: 320+320*u, y: horizon+320*v, axes, strength };
}

function shadeCoin(ctx, map, eye, rows, i, z, depth, horizon, centre, lift, axis) {
  const cast = chipCast((rows[i]-112)*Math.PI/8,centre,depth,horizon,eye.h-z,lift,axis);
  if (!cast) return;
  const { x,y,axes,strength } = cast;
  const reach = 3*Math.hypot(axes.b,axes.d);
  const low = Math.max(0,Math.floor(y-reach)), high = Math.min(400,Math.ceil(y+reach));
  if (high<=low) return;
  const paths = coinPaths(map, rows, i, z, depth, low, high, x, 3*axes.a, true);
  for (const path of paths) {
    if (!path) continue;
    ctx.save();
    if (map.panel) ctx.clip(map.panel);
    ctx.clip(path,"evenodd");
    contactStamp(ctx,x,y,axes,strength*(eye.fade ?? 1));
    ctx.restore();
  }
}

function reflectCoin(ctx, map, eye, rows, i, left, top, sx, sy, levels, sheet, lamp) {
  if ((!sheet && !lamp) || eye.fade === 0) return;
  const depth = 320/sy, centre = left+3.5*sx, mid = top+4*sy;
  const horizon = 200+(eye.horizon || 0);
  // A throw can cross steps. Project separately onto the signed heights
  // from Doom, including those below the landing where the throw began.
  const heights = new Set();
  if (map.panel) heights.add(0);
  else for (let p = 4; p < 4*255; p += 4) {
    if (map.planes[p+1] === 2 && receiver(map.planes[p], lamp)) heights.add(planeHeight(map.planes,p));
  }
  for (const z of heights) {
    const above = eye.h-z;
    const sole = horizon+above*sy, lift = (sole-mid)/sy;
    if (above <= 0 || lift <= 0) continue;
    if (lamp) shadeCoin(ctx,map,eye,rows,i,z,depth,horizon,centre,lift,lamp);
    if (!sheet) continue;
    const y = 2*sole-mid;
    const half = span(upperLevel(lift*.037))/2;
    const floor = Math.max(0, Math.ceil(sole));
    const end = Math.min(400, Math.ceil(y+half*sy));
    if (end <= floor || y-half*sy >= 400) continue;
    const paths = coinPaths(map, rows, i, z, depth, floor, end, centre, half*Math.abs(sx));
    for (let m = 1; m < paths.length; ++m) {
      if (!paths[m]) continue;
      const slope = m === 6 ? .024 : finish[m].rough ? .037 : .014;
      const { image, size } = coinImage(sheet, rows[i]-112, levels, lift*slope);
      ctx.save();
      if (map.panel) ctx.clip(map.panel);
      ctx.clip(paths[m], "evenodd");
      ctx.globalAlpha *= reflectionGain(m, depth, centre, above)*(eye.fade ?? 1);
      ctx.translate(centre, y);
      // Match the die radii and transparent margins in wardrobe.js.
      ctx.scale(sx*(2*3.35*80/77)/7, -sy*(2*3.76*80/77)/8);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "medium";
      ctx.drawImage(image, -size/2, -size/2, size, size);
      ctx.restore();
    }
  }
}

export function costumeMirror(atlas) {
  const sheets = [];
  // Leave the upright actors and contact shadows intact if a reflection
  // sheet cannot be decoded. A solo visit needs none of the guest sheets.
  function request(pose) {
    const crew = pose < 12, coin = pose >= 112;
    const key = crew ? 0 : coin ? 5 : 1+Math.floor((pose-12)/25);
    if (sheets[key]) return sheets[key];
    const sheet = sheets[key] = {};
    const source = coin ? atlas("floor-mint",1024,1664,"low")
      : crew ? atlas("floor-crew",960,992,"low")
      : atlas("floor-guests-"+(key-1),640,1920,"low");
    sheet.ready = source.then(image => { sheet.image = image; });
    sheet.ready.catch(e => console.warn("Keeping the contact shadows", e.message));
    return sheet;
  }

  function reflect(ctx, map, eye, rows, i, left, top, sx, sy, levels, lamp) {
    const feet = rows[i+9]/65536;
    const depth = 320/sy;
    if (depth >= 768) return;
    if (rows[i] >= 112) {
      reflectCoin(ctx,map,eye,rows,i,left,top,sx,sy,levels,request(rows[i]).image,lamp);
      return;
    }
    if (eye.h <= feet) return;
    const sole = 200+(eye.horizon || 0)+(eye.h-feet)*sy;
    // A standing patch is parallel to the picture plane. Mirroring its
    // height in world space maps its top to 2*sole-top at the same depth.
    const floor = Math.max(0, Math.ceil(sole));
    const end = Math.min(400, Math.ceil(2*sole-top+8*sy));
    if (end <= floor) return;
    const pose = rows[i], crew = pose < 12;
    const cols = crew ? 6 : 5;
    const width = crew ? 160 : 128, stride = crew ? 248 : 192;
    if (map.panel && (feet || eye.fade === 0)) return;
    const paths = map.panel ? tablePaths(map, rows, i, depth, floor, end)
      : floorPaths(map, feet, floor, end, rows[i+1], rows[i+2], rows, i+10);
    if (!paths.length) return;
    const sheet = request(pose).image;
    if (!sheet) return;
    const id = crew ? pose : (pose-12)%25;
    const height = crew && pose >= 4 ? 232 : stride;
    const x = (id%cols)*width, y = Math.floor(id/cols)*2*stride;
    // Two texels per map unit. The horizontal scale carries the sign
    // for the three reversed directions of a passenger's gait.
    if (map.panel) {
      ctx.save();
      ctx.clip(map.panel);
      ctx.globalAlpha *= eye.fade ?? 1;
    }
    mirrorTile(ctx, paths, { sheet, x, y, width, height, levels }, {
      x: left, y: 2*sole-top, sx: sx/2, sy: sy/2,
      above: eye.h-feet, depth, centre: (rows[i+1]+rows[i+2]+1)/2,
    });
    if (map.panel) ctx.restore();
  }
  return { reflect, warm: pose => request(pose).ready };
}
