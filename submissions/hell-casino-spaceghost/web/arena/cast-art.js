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
export function mobTile(ctx, kind, frame, x, y, size, drowned=false) {
  warmMobs();
  const pack = local[Math.floor(kind / 3)],
    custom = pack?.rows[kind % 3],
    sheet = custom ? pack.sheet : house;
  if (!custom && (!sheet.complete || !sheet.naturalWidth)) return;
  const row = custom ? kind % 3 : kind;
  ctx.imageSmoothingEnabled = kind >= 3 && !custom;
  ctx.drawImage(drowned ? drownedArt(sheet) : sheet, frame * 160, row * 160, 160, 160, x - size / 2, y - size, size, size);
}
