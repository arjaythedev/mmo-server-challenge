// Cosmetic vegetation is anchored to the existing terrain mask. Solid
// trunks stay inside authored tree/palm blockers; low plants are walkable.
// Build a sparse chunk index once, including overhanging canopies.
import {ISLAND_BOUNDS,STARTER_TOWN,palmCell} from './world-layout.js';
import {CENTRAL_ISLANDS} from './central-islands.js';
const hash=(x,y)=>{let h=(Math.imul(x+17,374761393)^Math.imul(y+31,668265263))>>>0;h=Math.imul(h^(h>>>13),1274126177);return (h^(h>>>16))>>>0;};
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const key=(x,y)=>y*400+x;
const grain=(x,y)=>hash(x,y)/4294967295;
function field(x,y,scale){
 const a=Math.floor(x/scale),b=Math.floor(y/scale),u=x/scale-a,v=y/scale-b,f=u*u*(3-2*u),t=v*v*(3-2*v);
 return (grain(a,b)*(1-f)+grain(a+1,b)*f)*(1-t)+(grain(a,b+1)*(1-f)+grain(a+1,b+1)*f)*t;
}
export function vegetationDensity(x,y,near=0){
 // Stable clearings and groves, not independent random tile decoration.
 const n=field(x,y,7)*.7+field(x+83,y-51,3)*.3;
 return clamp((n-.40)*2.0+near*.10,0,1);
}
// Forest influence is constructed once from authored tree roots. Bilinear
// samples in world coordinates avoid a repeated square forest-floor stamp.
export function createForestCover(forest){
 const grid=new Uint16Array(160000);
 for(const [x,y] of forest)for(let v=-4;v<=4;v++)for(let u=-4;u<=4;u++){
  const a=x+u,b=y+v;if(a<0||a>=400||b<0||b>=400)continue;
  const d=Math.hypot(u,v),k=key(a,b);
  if(d<4)grid[k]=Math.min(255,grid[k]+Math.round(128*(1-d/4)**2));
 }
 return (x,y)=>x>=0&&x<400&&y>=0&&y<400?grid[key(x,y)]/255:0;
}
const openGround=['#83965e','#899c62','#8da166','#92a56b','#98a96e'],woodGround=['#506a45','#5b734b','#667e50','#708656','#7a905c'];
const mix=(a,b,t)=>'#'+[1,3,5].map(i=>Math.round(parseInt(a.slice(i,i+2),16)*(1-t)+parseInt(b.slice(i,i+2),16)*t).toString(16).padStart(2,'0')).join('');
const wildColors=Array.from({length:9},(_,i)=>openGround.map((c,j)=>mix(c,woodGround[j],i/8)));
export function paintWildGround(r,x,y,cover){
 const at=(u,v)=>{
  const X=x+u/32-.5,Y=y+v/32-.5,a=Math.floor(X),b=Math.floor(Y),s=X-a,t=Y-b;
  return (cover(a,b)*(1-s)+cover(a+1,b)*s)*(1-t)+(cover(a,b+1)*(1-s)+cover(a+1,b+1)*s)*t;
 };
 for(let v=0;v<32;v+=4){
  let last='',start=0;
  for(let u=0;u<=32;u+=4){
   let c='';
   if(u<32){
    const X=x*32+u+2,Y=y*32+v+2,n=field(X,Y,105)*.75+field(X+53,Y-21,27)*.25;
    const shade=clamp(Math.floor(n*5),0,4),density=clamp(Math.round(at(u+2,v+2)*8),0,8);
    c=wildColors[density][shade];
   }
   if(c!==last){if(last)r(start,v,u-start,4,last);last=c;start=u;}
  }
 }
 const density=at(16,16);
 for(let i=0;i<Math.floor(7+density*9);i++){
  const h=hash(x*13+i,y*29),u=3+h%26,v=3+(h>>>9)%26;
  if(density>.38&&h%3===0){r(u,v,3,1,'#7d8050');r(u+1,v-1,2,1,'#9b9565');}
  else {r(u,v,2,1,density>.40?'#86975d':'#a8b779');if(h%4===0)r(u,v-1,1,2,density>.40?'#496d43':'#718951');}
 }
}
export function createVegetationPlan(mask){
 const bins=new Map(),roots=new Map(),all=[],TILE=32,SPAN=256;
 function add(x,y,kind,theme,variant,small=false,forest=false){
  const seed=hash(x+(small?97:0),y+(small?31:0)),cell=key(x,y);
  let rx=16+seed%9-4,ry=25+(seed>>>8)%5,w,h,foot;
  if(kind==='palm'){
   if(small){rx=rx<16?23:9;ry=22+(seed>>>8)%5;w=24+2*(seed%5);h=34+2*((seed>>>12)%5);}
   else {w=36+2*(seed%8);h=46+2*((seed>>>12)%9);}
   foot=Math.round(h*42/44);
  }else if(kind==='schooltree'){
   w=30+2*(seed%8);h=44+2*((seed>>>12)%9);foot=Math.round(h*42/48);
  }else{
   if(forest){w=[68,44,58][variant]+2*(seed%6);h=[58,80,66][variant]+2*((seed>>>12)%7);foot=Math.round(h*50/52);}
   else {w=24+2*(seed%8);h=30+2*((seed>>>12)%8);foot=Math.round(h*22/23);}
  }
  const X=x*TILE+rx-Math.floor(w/2),Y=y*TILE+ry-foot,id=all.length;
  const item={kind,theme,variant,seed,w,h,foot,forest,vegetationId:id,cellX:x,cellY:y,rootX:rx,rootY:ry,x:X,y:Y};
  all.push(item);const list=roots.get(cell)||[];list.push(item);roots.set(cell,list);
  // Every visible chunk touched by the canopy gets the same stable ID.
  // The frame loop deduplicates IDs and never requests offscreen canvases.
  for(let cy=Math.max(0,Math.floor((Y-4)/SPAN));cy<=Math.min(49,Math.floor((Y+h+8)/SPAN));cy++)
   for(let cx=Math.max(0,Math.floor((X-8)/SPAN));cx<=Math.min(49,Math.floor((X+w+8)/SPAN));cx++){
    const k=cy*64+cx,b= bins.get(k)||[];
    b.push({...item,x:X-cx*SPAN,y:Y-cy*SPAN});bins.set(k,b);
   }
 }
 for(const [x,y,k,v] of STARTER_TOWN.props)if(k==='tree'&&mask(x,y)===0){
  const orchard=x<=358&&y>=320&&y<340;
  add(x,y,'tree',orchard?2:y>=340?1:0,orchard?1:v);
 }
 for(const [x,y,v] of STARTER_TOWN.forest)if(mask(x,y)===0)add(x,y,'tree',2,v,false,true);
 const b=ISLAND_BOUNDS;
 for(let y=b.top;y<=b.bottom;y++)for(let x=b.left;x<=b.right;x++)if(palmCell(x,y)&&mask(x,y)===0){
  add(x,y,'palm',0,0);
  // Twin stems in a subset of existing blockers create irregular clumps.
  if(hash(x,y)%5<3)add(x,y,'palm',0,1,true);
 }
 for(const i of CENTRAL_ISLANDS)for(const [dx,dy] of i.trees){
  const x=i.cx+dx,y=i.cy+dy;if(mask(x,y)===0)add(x,y,'schooltree',i.theme,hash(x,y)%3);
 }
 function near(x,y){
  let count=0;
  for(let j=-2;j<=2;j++)for(let i=-2;i<=2;i++)if(x+i>=0&&x+i<400&&y+j>=0&&y+j<400&&roots.has(key(x+i,y+j)))count++;
  return count;
 }
 return {all,bins,at:(x,y)=>roots.get(key(x,y))||[],near,forestCover:createForestCover(STARTER_TOWN.forest)};
}
// Only small ground-level blades, ferns, dune grasses and alpine scrub.
// No new collision objects; every stroke stays within its own terrain tile.
const palettes=[
 ['#6c8651','#859c60','#a6ae72','#c8ba82'],
 ['#527d64','#73977b','#a3b08a','#e0cfad'],
 ['#47794e','#689552','#90b669','#c6d39a'],
 ['#536e61','#768b79','#9ba998','#bec6a4']
];
export function paintUnderstory(r,x,y,zone,theme,density){
 if(density<=.12)return 0;
 const p=palettes[theme]||palettes[0],n=Math.floor(density*7)+1;
 let count=0;
 for(let i=0;i<n;i++){
  const h=hash(x*13+i,y*19+i*7),u=4+h%24,v=5+(h>>>9)%23;
  if(zone==='dune'){
   r(u,v,1,3,'#8e9864');r(u-1,v+1,1,2,'#b0ae72');r(u+1,v,1,3,'#a8a96d');r(u-2,v+3,5,1,'#c0b187');
  }else if(zone==='forest'&&h%5===0){
   r(u,v,1,3,'#b9aa82');r(u-2,v-2,5,2,'#a37859');r(u-1,v-3,3,1,'#d4ad7c');r(u-2,v+2,5,1,'#5a7048');
  }else if(zone==='scree'){
   r(u-2,v+1,5,2,'#888b75');r(u-1,v,3,1,'#b2ae94');
   if(h%2===0){r(u,v-2,1,3,p[0]);r(u+1,v-1,2,1,p[1]);}
  }else if(h%4===0){ // fern rosette, deliberately ankle-high
   r(u-2,v+3,5,1,p[0]);r(u,v-2,1,5,p[1]);
   for(let j=0;j<3;j++){r(u-j-1,v+j-1,j+1,1,p[0]);r(u+1,v+j-1,j+1,1,p[2]);}
  }else if(h%7===0){ // wildflowers and fallen leaves
   r(u,v,1,4,p[0]);r(u-1,v,3,1,p[3]);r(u,v-1,1,3,p[3]);r(u,v,1,1,'#e6cf86');
  }else{
   r(u-2,v+2,5,1,p[0]);r(u-1,v,1,3,p[1]);r(u+1,v-1,1,4,p[2]);r(u+2,v+1,1,2,p[1]);
  }
  count++;
 }
 return count;
}
