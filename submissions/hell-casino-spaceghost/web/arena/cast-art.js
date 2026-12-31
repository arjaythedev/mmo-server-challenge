import { drawTile } from "./relight.js";

// Keep native sheets available immediately. A missing, still loading or stale
// high-resolution atlas must never turn the opponent or a weapon invisible.
const plates = new Map();
const dimensions = {
  marshal: [2560, 3072],
  diver: [2560, 3072],
  packet: [2048, 1536],
  salvage: [3072, 1536],
  mobs: [1280, 1920],
  "floor-mobs": [448, 1344],
  "floor-marshal": [800, 1920],
  "floor-diver": [800, 1920],
};
export function plate(name) {
  if (!plates.has(name)) {
    const [width, height] = dimensions[name];
    const image = new Image();
    if (name.startsWith("floor-")) image.fetchPriority = "low";
    image.src = new URL("../lantern/" + name + ".webp", import.meta.url);
    plates.set(name, null);
    image.decode().then(() => {
      if (image.naturalWidth === width && image.naturalHeight === height) plates.set(name, image);
    }).catch(() => {}); // Keep the native sheet.
  }
  return plates.get(name);
}

let house;
const local = [null, null];
export function warmMobs() {
  if (!house) {
    house = new Image();
    house.src = new URL("mobs.webp", import.meta.url);
  }
}
export function setMobArt(family, sheet, rows) {
  local[family] = { sheet, rows };
}
const drownedSheets=new WeakMap();
function drownedArt(sheet) {
  let image=drownedSheets.get(sheet);
  if (image) return image;
  image=document.createElement("canvas");
  image.width=sheet.naturalWidth||sheet.width;
  image.height=sheet.naturalHeight||sheet.height;
  const c=image.getContext("2d",{willReadFrequently:true});
  c.drawImage(sheet,0,0);
  const pixels=c.getImageData(0,0,image.width,image.height), rgba=pixels.data;
  for(let i=0;i<rgba.length;i+=4){
    if (!rgba[i+3]) continue;
    const r=rgba[i],g=rgba[i+1],b=rgba[i+2], light=.31*r+.49*g+.2*b;
    const salt=Math.max(0,light-128)*.48;
    rgba[i]=light*.47+salt+12;
    rgba[i+1]=light*.85+salt+10;
    rgba[i+2]=light*.75+salt+19;
    if(r>1.6*g && r>1.6*b && r>100){rgba[i]=92+r*.35;rgba[i+1]=148+g*.55;rgba[i+2]=103+b*.6;}
  }
  c.putImageData(pixels,0,0);drownedSheets.set(sheet,image);
  return image;
}
// A local costume pack replaces the whole pose. Never leave a stock
// reflection underneath a player's own artwork.
export function mobReflection(kind, drowned) {
  if (local[Math.floor(kind/3)]?.rows[kind%3] || !plate("mobs")) return;
  const sheet = plate("floor-mobs");
  return sheet && drowned ? drownedArt(sheet) : sheet;
}

export function mobTile(ctx, kind, frame, x, y, size, drowned=false, levels, glass=false) {
  warmMobs();
  const pack = local[Math.floor(kind / 3)],
    custom = pack?.rows[kind % 3],
    painted = !custom && glass && plate("mobs"),
    sheet = custom ? pack.sheet : painted || house;
  if (!custom && (!sheet.complete || !sheet.naturalWidth)) return;
  const row = custom ? kind % 3 : kind;
  ctx.imageSmoothingEnabled = !!painted || (kind >= 3 && !custom);
  drawTile(ctx, drowned ? drownedArt(sheet) : sheet, frame, row, painted ? 320 : 160, x - size / 2, y - size, size, levels);
}
