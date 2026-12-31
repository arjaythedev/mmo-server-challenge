import { spinLight } from "./gratuity.js";
import { hideLayer } from "./idle.js";
import { tableClip } from "./pavilions.js";
import { fittingClip } from "./parlor-clip.js";
import { dyeCache } from "./dye.js";
import { costumeMirror, floorMask, floorPanel } from "./costume-mirror.js";
import { chipLight, fabricLight } from "./bounce.js";

// A display-resolution layer just below the native foreground. Doom supplies
// the exact sprite order, rotation, gait, vertical clips and ownership of the
// pixels to replace. All distant and excess actors stay in its own pass.
const unit = 65536, stride = 650, width = 640, height = 400;

async function atlas(name, w, h, priority = "auto") {
  const sheet = new Image();
  sheet.fetchPriority = priority;
  sheet.src = new URL("./" + name + ".webp", import.meta.url);
  await sheet.decode();
  if (sheet.naturalWidth !== w || sheet.naturalHeight !== h)
    throw Error("Invalid " + name + " sheet");
  return sheet;
}

export async function loadWardrobe() {
  const house = await atlas("wardrobe", 3072, 1728);
  // Let the floor and the visible actors load first. Keep the native
  // indexed die until a complete half-turn can be drawn at full size.
  const { reflect, warm } = costumeMirror(atlas);
  const quiet = matchMedia("(prefers-reduced-motion: reduce)");
  let coins, glint;
  const minted = atlas("mint", 2560, 1280, "low").then(sheet => {
    coins = sheet;
    // The die stays usable if either optional sheet is unavailable.
    const polish = atlas("spin", 1280, 640, "low")
      .then(image => { glint = spinLight(image); })
      .catch(e => console.warn("Keeping the engraved chip", e.message));
    return Promise.all([warm(112).catch(() => {}), polish]);
  }).catch(e => console.warn("Keeping Doom's indexed coin", e.message));
  // A solo visitor needs none of the four large translation sheets. Keep
  // the native actor until a whole five-view walk cycle is available.
  const guests = new Array(4);
  let requested = 0, loaded = 0, notes;
  function request(pose) {
    if (pose < 12 || pose >= 112) return;
    const color = Math.floor((pose - 12)/25), bit = 1 << color;
    if (requested & bit) return;
    // Only a second passenger can answer a tip. Solo players never need it.
    if (!requested) atlas("second-line", 512, 256, "low").then(sheet => {
      notes = sheet;
    }).catch(e => console.warn("Using the native duet", e.message));
    requested |= bit;
    atlas("livery-" + color, 1920, 3200).then(sheet => {
      guests[color] = sheet;
      loaded |= bit;
    }).catch(e => console.warn("Keeping Doom's native passenger", e.message));
  }
  const canvas = document.createElement("canvas");
  canvas.className = "wardrobe";
  canvas.setAttribute("aria-hidden", "true");
  canvas.hidden = true;
  const ctx = canvas.getContext("2d");
  const visible = new Uint8Array(65);
  const dye = dyeCache(32, .16, .96, 8*1024*1024);

  function fabric(pose, levels) {
    if (pose >= 112) {
      const angle = pose - 112;
      return dye(coins, (angle%4)*640, (angle>>2)*640, 640, 640, levels);
    }
    if (pose < 12)
      return dye(house, (pose%6)*512, Math.floor(pose/6)*864, 512, pose < 4 ? 864 : 800, levels);
    const frame = (pose-12)%25;
    const sheet = guests[Math.floor((pose-12)/25)];
    return dye(sheet, (frame%5)*384, Math.floor(frame/5)*640, 384, 640, levels);
  }

  function actor(rows, i, fields, key, origin, yaw, clip, eye, floor) {
    const pose = rows[i], first = rows[i+1], last = rows[i+2];
    const east = rows[i+7]/unit - (origin?.x || 0);
    const north = rows[i+8]/unit - (origin?.y || 0);
    const feet = rows[i+9]/unit;
    const colour = h => fabricLight(fields, key, east, north, feet+h, yaw);
    const coin = pose >= 112;
    const levels = colour(coin ? 8 : pose < 12 ? 82 : 64)
      .concat(colour(coin ? 0 : 10)).map(x => 2*Math.round(x/2));
    const image = fabric(pose, levels);
    const left = first - rows[i+3]/rows[i+4];
    const xScale = unit/rows[i+4], yScale = rows[i+5]/unit;
    const top = rows[i+6]/unit;
    const pavilion = clip && Math.abs(east) <= origin.width && north >= -264 && north <= 228;
    const lamp = coin && chipLight(fields, key, east, north, feet+4, yaw);
    if (floor && eye && (key === "promenade" || pavilion)) {
      reflect(ctx, floor, eye, rows, i, left, top, xScale, yScale, levels, lamp);
    }
    const clips = i+10;
    ctx.save();
    // Doom's floor and ceiling limits are piecewise constant in screen
    // columns. One path per sprite preserves even single-column railings.
    ctx.beginPath();
    for (let x = first; x <= last;) {
      const band = rows[clips+x], a = x++;
      while (x <= last && rows[clips+x] === band) ++x;
      const y = band & 65535, end = band >>> 16;
      if (!pavilion || coin) {
        if (end > y) ctx.rect(a, y, x-a, end-y);
      } else if (end > y) {
        // Keep the original ceiling. Follow the low rail at display
        // resolution without cutting the dealer off at the old sector.
        ctx.moveTo(a,y);
        ctx.lineTo(x,y);
        for (let u=x-1; u>=a; --u) {
          const edge = Math.max(y,clip(u,320/yScale,end));
          ctx.lineTo(u+1,edge);
          ctx.lineTo(u,edge);
        }
        ctx.closePath();
      }
    }
    ctx.clip();
    ctx.translate(left, top);
    ctx.scale(xScale/8, yScale/8);
    // Keep mip filtering for small figures. Use cubic reconstruction
    // when a close-up magnifies the eight-sample source.
    ctx.imageSmoothingQuality = yScale*canvas.width > 8*width ? "high" : "medium";
    if (coin) {
      // Match casino_draw_tip's centre and radii in patch coordinates.
      // The splat silhouette occupies 154 of 160 input samples.
      const rx = 8*3.35*80/77, ry = 8*3.76*80/77;
      ctx.drawImage(image, 28-rx, 32-ry, 2*rx, 2*ry);
      if (glint && lamp.ray && !quiet.matches) {
        ctx.globalCompositeOperation = "source-atop";
        ctx.drawImage(glint(pose-112, lamp.ray), 28-rx, 32-ry, 2*rx, 2*ry);
      }
    } else ctx.drawImage(image, 0, 0);
    ctx.restore();
  }

  function hide() {
    hideLayer(canvas);
  }

  // Traverse only poses that actually survived the foreground pass.
  // The closest guests get the limited set of floor shadows first.
  function* actors() {
    const { rows, visible, n } = this;
    for (let j = n-1; j >= 0; --j) {
      const i = j*stride;
      if (!visible[j+1] || rows[i] >= 112) continue; // coins are airborne
      yield { x: rows[i+7]/unit, y: rows[i+8]/unit, owner: j+1 };
    }
  }

  // Call immediately after Doom has drawn the actor columns. The
  // foreground pass marks which owners survive wall and room clipping.
  function prepare(doom) {
    const n = doom._casino_costumes();
    if (!n) return null;
    const memory = doom.HEAPU8.buffer;
    const owners = new Uint8Array(memory, doom._casino_cloth(), width*height);
    const rows = new Int32Array(memory, doom._casino_wardrobe(), n*stride);
    for (let j = 0; j < n; ++j) request(rows[j*stride]);
    visible.fill(0);
    return {
      owners, visible, rows, n, actors, floor: floorMask(doom, memory),
      depthAt(i) {
        const id = owners[i];
        return id && visible[id] ? 320*unit/rows[(id-1)*stride+5] : 0;
      },
    };
  }

  function draw(clothes, fields, key, origin, yaw, pixels, eye) {
    if (!clothes || !clothes.visible.includes(1)) { hide(); return null; }
    const { rows, n, visible } = clothes;
    const w = Math.min(4096, Math.max(640, Math.ceil(pixels/16)*16));
    if (canvas.width !== w) {
      canvas.width = w;
      canvas.height = w*5/8;
    }
    const ratio = w/width;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0,0,width,height);
    const clip = origin?.width && eye ? tableClip(origin,eye,yaw) : null;
    const floor = clip ? {
      panel: floorPanel(eye,yaw,origin.width,-264,228),
      material: key === "signal-yard" ? 2 : 3,
      clip,
    } : clothes.floor;
    const trim = key === "promenade" && (eye?.fittings || eye?.instruments)
      ? fittingClip(eye, yaw, eye.fittings) : null;
    for (let j = 0; j < n; ++j) {
      if (!visible[j+1]) continue;
      const i = j*stride;
      actor(rows, i, fields, key, origin, yaw, clip, eye, floor);
      trim?.(ctx, 320*unit/rows[i+5], rows[i+1], rows[i+2]);
    }
    if (canvas.hidden) canvas.hidden = false;
    return ctx;
  }
  // Ask Doom to choose the cast after wall and crowd occlusion.
  return {
    canvas, prepare, draw, hide,
    warmFloor: () => Promise.all([warm(0), minted]),
    get notes() { return notes; },
    get mode() { return 1024 | 16 | (loaded << 5) | (coins ? 512 : 0); },
  };
}
