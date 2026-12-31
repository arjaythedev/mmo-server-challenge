import { shade } from "./dye.js";
import { gloveLight, coinLight } from "./bounce.js";

// Install once, before the first toss. A missing die keeps PUFF's four
// native frames independently of whether the hand sheet is available.
export async function installDie(doom) {
  const response = await fetch(new URL("./tip.idx", import.meta.url));
  if (!response.ok) throw Error("No tip die");
  const ink = new Uint8Array(await response.arrayBuffer());
  if (ink.length !== 128*128) throw Error("Invalid tip die");
  doom.HEAPU8.set(ink, doom._casino_die());
}

// A short arc leaves the face clear even at the apex of a coin toss.
// The costume canvas already maps Doom's units to physical pixels.
export function drawSecondLine(ctx, sheet, p, elapsed, quiet, clearance = 0) {
  const size = Math.min(18, Math.max(12, 1750/p.depth));
  const t = quiet ? 0 : elapsed;
  // When a hat reaches the toolbar, move the arc beside the brim.
  const top = clearance + 1.3*size;
  const side = p.y*400 < top ? (p.x < .32 ? 1 : -1) : 0;
  const cx = p.x*640 + side*(2.4*size + 14*320/p.depth);
  const cy = Math.max(p.y*400, top);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "medium";
  if (!quiet) ctx.globalAlpha *= Math.min(1, Math.max(0, (2.4-t)*3));
  for (let i = -2; i <= 2; ++i) {
    const wave = quiet ? 0 : Math.sin(4*t + i);
    const x = cx + size*(.91*i + .1*wave);
    const y = cy + size*(.12*i*i - .55 - .11*wave - .1*Math.sin(2*t));
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(.13*(i+wave));
    if (sheet) {
      ctx.drawImage(sheet, (i&1)*256, 0, 256, 256, -size/2, -size/2, size, size);
    } else {
      ctx.fillStyle = i&1 ? "#a8dbc1" : "#ffe59e";
      ctx.fillRect(-3, 2, 4, 2);
      ctx.fillRect(0, -4, 1, 7);
      ctx.fillRect(1, -4, 3, 2);
    }
    ctx.restore();
  }
  ctx.restore();
}

// The die and its projected relief are exactly registered to the held
// pose. Decode the normal once and shade only the small patch of metal.
async function burnish() {
  const side = 320, image = new Image();
  image.src = new URL("./relief.webp", import.meta.url);
  await image.decode();
  if (image.naturalWidth !== side || image.naturalHeight !== side) throw Error("Invalid die relief");
  const light = metal(image, 0);
  return (c, ray) => {
    c.save();
    c.globalCompositeOperation = "source-atop";
    c.drawImage(light(ray), 92,0,160,160);
    c.restore();
  };
}

// Decode each angle once, on its first visible throw. Reuse the last
// impression while the engine holds the same tic and light direction.
export function spinLight(image) {
  const turns = [];
  return (angle, ray) => (turns[angle] ??= metal(image, angle, true))(ray);
}

function metal(image, angle, flying = false) {
  const side = 320;
  const plate = new OffscreenCanvas(side,side);
  const ctx = plate.getContext("2d");
  ctx.drawImage(image,(angle%4)*side,(angle>>2)*side,side,side,0,0,side,side);
  const pixels = ctx.getImageData(0,0,side,side);
  const dye = pixels.data;
  // Many flecks share a normal. Shade each direction once per turn.
  // Zero is the unlit background. The two input bytes identify a direction.
  const ids = new Uint16Array(65536), lookup = new Uint16Array(side*side);
  const normals = [0,0,0], weight = new Uint8Array(side*side);
  for (let i = 0; i < weight.length; ++i) {
    const p = i*4;
    weight[i] = dye[p+2];
    if (weight[i]) {
      const key = (dye[p]<<8) | dye[p+1];
      if (!ids[key]) {
        ids[key] = normals.length/3;
        const nx = (dye[p]-128)/127, ny = (dye[p+1]-128)/127;
        normals.push(nx, ny, Math.sqrt(Math.max(0,1-nx*nx-ny*ny)));
      }
      lookup[i] = ids[key];
    }
    dye[p] = 255;
    dye[p+1] = 244;
    dye[p+2] = 179;
    dye[p+3] = 0;
  }
  const light = new Float32Array(normals.length/3);
  const slope = new Float32Array(normals);
  // Two Gaussian lobes in squared normal distance, one for the polish
  // and a broader one for the grain. The argument is 1-dot(N,H).
  const response = new Float32Array(4097);
  for (let i=0; i<response.length-1; ++i)
    response[i] = flying
      ? .94*Math.exp(-.082*i/8) + .45*Math.exp(-.012*i/8)
      : .94*Math.exp(-.119*i/8) + .33*Math.exp(-.017*i/8);
  let last;
  return ray => {
    const [x,y,z,gain] = ray;
    if (last && x === last[0] && y === last[1] && z === last[2] && gain === last[3])
      return plate;
    // Direction is quantized for reuse. Renormalize before evaluating
    // the narrow lobe to preserve its brightness as the viewer turns.
    const factor = 8192/Math.hypot(x,y,z);
    // At arm's length the relief fills the square. On a throw the
    // highlights narrow to a few pixels. Give them a wider response and
    // compress the probe's range before filtering the sheet down.
    const strength = flying ? Math.sqrt(gain/255) : gain/255;
    for (let i=1, p=3; i<light.length; ++i, p+=3) {
      const dot = slope[p]*x+slope[p+1]*y+slope[p+2]*z;
      const index = Math.max(0, Math.min(4096, Math.round(8192-dot*factor)));
      light[i] = strength*response[index];
    }
    for (let i=0; i<weight.length; ++i) dye[4*i+3] = weight[i]*light[lookup[i]];
    ctx.putImageData(pixels,0,0);
    last = ray;
    return plate;
  };
}

// Glassworks filters both paintings into eight samples per Doom pixel per axis.
// Doom keeps the toss clock, seat and automap state. A missing or damaged
// sheet leaves the original HCHAND patch in the WAD's own sprite pass.
export async function loadGratuity() {
  const highlights = burnish().catch(e => console.warn("Keeping the engraved die",e.message));
  const image = new Image();
  image.src = new URL("./gratuity.webp", import.meta.url);
  await image.decode();
  if (image.naturalWidth !== 1472 || image.naturalHeight !== 2176)
    throw Error("Invalid gratuity poses");
  const shine = await highlights;
  const canvas = document.createElement("canvas");
  canvas.className = "gratuity";
  canvas.setAttribute("aria-hidden", "true");
  canvas.hidden = true;
  const c = canvas.getContext("2d");
  let previous, matte;
  function hide() {
    if (!canvas.hidden) canvas.hidden = true;
  }
  function draw(pose, fields, key, x, y, h, yaw, quiet, pixels = 2560) {
    if (!pose) { hide(); return; }
    if (canvas.hidden) canvas.hidden = false;
    // Shade at a whole multiple of the Doom patch grid. Use the full
    // sheet on dense displays without taxing small ones on every turn.
    const scale = Math.max(4, Math.min(8, Math.ceil(pixels/640)));
    if (canvas.width !== scale*184) {
      canvas.width = scale*184;
      canvas.height = scale*136;
      c.setTransform(scale/4, 0, 0, scale/4, 0, 0);
      c.imageSmoothingQuality = "high";
      previous = null;
    }
    const levels = gloveLight(fields, key, x, y, h, yaw);
    const ray = pose === 1 && shine && !quiet && coinLight(fields,key,x,y,h,yaw);
    const glint = ray ? ray.join() : "";
    if (previous && previous.pose === pose && levels.every((v,i) => v === previous.levels[i])) {
      if (previous.glint === glint) return;
      // A turn can move the reflection without changing diffuse light.
      // Restore just this square from the last unpolished impression.
      c.clearRect(92,0,160,160);
      c.drawImage(matte,92,0,160,160);
    } else {
      const stamp = () => c.drawImage(image, 0,(pose-1)*1088,1472,1088,0,0,736,544);
      shade(c, stamp, 736, 544, levels);
      if (pose === 1 && shine) {
        const edge = 40*scale;
        if (matte?.width !== edge) matte = new OffscreenCanvas(edge,edge);
        const m = matte.getContext("2d");
        m.globalCompositeOperation = "copy";
        m.drawImage(canvas,23*scale,0,edge,edge,0,0,edge,edge);
      }
    }
    previous = { pose, glint, levels };
    if (ray) shine(c,ray);
  }
  return { canvas, draw, hide };
}
