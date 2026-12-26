import {courtAt} from './civic-art.js';
// Cosmetic vegetation is anchored to the existing terrain mask. Low plants
// and larger decorative trees leave all traversal permissions untouched.
// Build a sparse chunk index once, including overhanging canopies.
import {createNeighborhoods} from './settlement-art.js';
import {ISLAND_BOUNDS,STARTER_TOWN,palmCell,shoreDistance,starterProp} from './world-layout.js';
import {CENTRAL_ISLANDS,centralCell,centralBounds,centralBeach,centralShop} from './central-islands.js';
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
const openGround=['#6faa57','#79b95c','#85c160','#91c966','#9ecd69'],woodGround=['#397650','#478555','#589655','#629d53','#71a858'];
const mix=(a,b,t)=>'#'+[1,3,5].map(i=>Math.round(parseInt(a.slice(i,i+2),16)*(1-t)+parseInt(b.slice(i,i+2),16)*t).toString(16).padStart(2,'0')).join('');
const wildColors=Array.from({length:9},(_,i)=>openGround.map((c,j)=>mix(c,woodGround[j],i/8)));
const meadow=()=>0;
export function paintWildGround(r,x,y,cover=meadow,green=false){
 const at=(u,v)=>{
  const X=x+u/32-.5,Y=y+v/32-.5,a=Math.floor(X),b=Math.floor(Y),s=X-a,t=Y-b;
  return (cover(a,b)*(1-s)+cover(a+1,b)*s)*(1-t)+(cover(a,b+1)*(1-s)+cover(a+1,b+1)*s)*t;
 };
 for(let v=0;v<32;v+=4){
  let last='',start=0;
  for(let u=0;u<=32;u+=4){
   let c='';
   if(u<32){
    const X=x*32+u+2,Y=y*32+v+2,n=field(X,Y,90)*.67+field(X+53,Y-21,31)*.28+grain(X,Y)*.05;
    const shade=clamp(Math.floor(n*5),0,4),density=clamp(Math.round(at(u+2,v+2)*8),0,8);
    c=wildColors[density][shade];
   }
   if(c!==last){if(last)r(start,v,u-start,4,last);last=c;start=u;}
  }
 }
 const density=at(16,16);
 for(let i=0;i<Math.floor((green?2:4)+density*4);i++){
  const h=hash(x*13+i,y*29),u=3+h%26,v=3+(h>>>9)%26;
  if(density>.38&&h%3===0){r(u,v,3,1,'#7f9750');r(u+1,v-1,2,1,'#b8ac5f');}
  else if(h%3===0){
   r(u-1,v,4,1,'#49814163');r(u,v-1,1,2,'#41785088');r(u+2,v-2,1,2,'#f6ef8c96');
  }else r(u,v,2+h%2,1,h%4?'#e7ef8873':'#30674540');
 }
}
// Deliberate pairs and small groves on the open verges between existing
// houses. Avoid the quays, gardens, workshop yards, NPCs and footpaths.
const gardenTrees=[
 [343,275],[346,276],[350,275],[351,275],[356,275],[364,275],[367,275],
 [343,282],[347,281],[353,281],[357,282],[359,282],[362,281],[366,283],[371,281],
 [340,302],[342,301],[347,303],[353,302],[357,303],[360,302],[361,302],
 [363,293],[366,292],[370,292],[371,292],[374,293],[379,292],[384,294],
 [367,297],[374,299],[378,297],[380,298],[370,302],[372,302],
 [378,302],[380,303],[376,303],[368,309],[372,308],[374,310],[379,310],
 [356,314],[354,316],[358,317],[360,316],[363,315],[364,317],[368,317],
 [370,319],[374,318],[380,318],[381,319],[341,316],[345,317],[351,319],
 [351,324],[357,326],[356,332],[359,331],[364,328],[372,326],
 [376,328],[377,328],[380,326],[380,330],[378,333],[375,332],[370,332],
 [355,363],[357,366],[358,367],[364,366],[371,365],[376,367],[381,367],
 [364,373],[366,372],[368,372],[370,374],[378,371],[383,372]
];
const quayPalms=[
 [387,298],[388,299],[391,301],[389,301],[385,309],[388,311],[389,311],[391,312],
 [384,326],[386,326],[389,326],[392,326],[389,334],[388,335],[391,335],
 [384,368],[385,366],[388,365],[387,373],[390,374]
];
export function createVegetationPlan(mask,rural){
 const bins=new Map(),roots=new Map(),all=[],TILE=32,SPAN=256;
 const launches=new Set(STARTER_TOWN.coastAccess.map(([x,y])=>key(x,y)));
 function add(x,y,kind,theme,variant,small=false,forest=false){
  const seed=hash(x+(small?97:0),y+(small?31:0)),cell=key(x,y);
  let rx=16+seed%9-4,ry=25+(seed>>>8)%5,w,h,foot;
  if(kind==='palm'){
   if(small){rx=rx<16?23:9;ry=22+(seed>>>8)%5;w=24+2*(seed%5);h=34+2*((seed>>>12)%5);}
   else {w=36+2*(seed%8);h=46+2*((seed>>>12)%9);}
   foot=Math.round(h*42/44);
  }else if(kind==='schooltree'){
   w=38+2*(seed%8);h=50+2*((seed>>>12)%9);
   // Pull the flanking palms back to leave a clear view of the vendor.
   const shop=centralShop(centralCell(x,y).island),dx=x-Math.floor(shop.x/25),dy=y-Math.floor(shop.y/25);
   if(Math.abs(dx)===1&&dy>=0&&dy<=1){rx=16+6*dx;w=34;h=44;}
   foot=Math.round(h*42/48);
  }else{
   if(forest){w=[68,44,58][variant]+2*(seed%6);h=[58,80,66][variant]+2*((seed>>>12)%7);foot=Math.round(h*50/52);}
   else {w=36+2*(seed%7);h=43+2*((seed>>>12)%8);foot=Math.round(h*22/23);}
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
 for(const [x,y,k,v] of STARTER_TOWN.props)if(k==='tree'&&mask(x,y)===1&&!courtAt(x,y)){
  const orchard=x<=358&&y>=320&&y<340;
  add(x,y,'tree',orchard?2:y>=340?1:0,orchard?1:v);
 }
 for(const [x,y,v] of STARTER_TOWN.forest)if(mask(x,y)===1)add(x,y,'tree',2,v,false,true);
 for(const [x,y] of gardenTrees)if(!courtAt(x,y)&&mask(x,y)===1&&!roots.has(key(x,y))){
  const seed=hash(x,y);
  add(x,y,'tree',seed%3,seed%7===0?2:seed%3===0?1:0);
 }
 const b=ISLAND_BOUNDS;
 for(let y=b.top;y<=b.bottom;y++)for(let x=b.left;x<=b.right;x++)if(palmCell(x,y)&&mask(x,y)===1){
  add(x,y,'palm',0,0);
  // Twin stems in a subset of palm cells create irregular clumps.
  if(hash(x,y)%5<3)add(x,y,'palm',0,1,true);
 }
 for(const [x,y] of quayPalms)if(mask(x,y)===1&&!palmCell(x,y))add(x,y,'palm',0,0);
 // Pair up specimen trees on either side of the courts. Outer
 // plantings frame the entrance roads without hiding a door or a pier.
 for(const i of CENTRAL_ISLANDS){
  const plant=(x,y)=>add(x,y,'schooltree',i.theme,hash(x,y)%3);
  for(const [dx,dy] of i.trees){
   const x=i.cx+dx,y=i.cy+dy;if(mask(x,y)===8)plant(x,y);
  }
  for(const [dx,dy] of [
   [-9,-6],[-8,-7],[-6,-8],[-5,-7],[-2,-5],[2,-5],[6,-6],[8,-6],[10,-5],
   [-8,0],[-8,1],[-5,0],[-5,1],[-4,6],[-3,7],[1,6],[3,6],[4,7],
   [5,-1],[7,1],[10,-2],[11,-3],[12,3],[13,3],
   [i.edge-4,-5],[i.edge-2,-4],[i.edge-2,3],[i.edge-3,4],[i.edge-1,3]
  ]){
   const x=i.cx+dx,y=i.cy+dy;
   if(launches.has(key(x,y))||mask(x,y)!==8||centralCell(x,y)?.kind!=='land'||centralCell(x,y-1)?.kind!=='land')continue;
   if(centralCell(x,y-2)?.kind==='home'||centralCell(x,y+1)?.kind==='home')continue;
   plant(x,y);
  }
 }
 const districts=createNeighborhoods(mask,rural,roots);
 // Distinct stands of trees, open glades and occasional orchard rows.
 // Use continuous canopy fields so the forest edge follows the landscape
 // without block seams or the grain of a regular planting grid.
 const coverRoots=STARTER_TOWN.forest.slice();
 function grove(x,y,island=null){
  if(!districts.vacant(x,y,island))return;
  const street=(a,b)=>districts.street(a,b,island);
  if(street(x,y-1)||districts.buildingAt(x,y-1))return;
  if(island){
   if(centralCell(x,y-1)?.kind!=='land'||centralCell(x,y-2)?.kind==='home')return;
  }else if(starterProp(x,y-1)||rural.plotAt(x,y-1))return;
  const road=street(x,y+1)||street(x-1,y)||street(x+1,y);
  const coast=island?centralBeach(x,y)>0:shoreDistance(x,y)<=4;
  const seed=hash(x,y),s=seed/4294967295;
  const spread=.67*field(x+14,y,10)+.33*field(x,y+28,4);
  const close=roots.has(key(x-1,y))||roots.has(key(x,y-1));
  const town=road||!island&&rural.groundAt(x,y);
  // Trees rooted right on the lane have compact canopies and setbacks.
  const rate=coast ? .13 : town ? .18 : island ? .23 : clamp(.18+(spread-.49)*.85,.07,.46);
  if(s>=rate*(close ? .72 : 1))return;
  if(island){
   add(x,y,'schooltree',island.theme,(seed>>>12)%3);
  }else if(coast){
   add(x,y,'palm',0,0);
  }else if(town){
   const orchard=x<358||y<290;
   add(x,y,'tree',(seed>>>8)%3,orchard?(seed>>>10)%2:(seed>>>10)%3);
  }else{
   const variety=field(x-20,y+18,11)+(grain(x+231,y-735)-.5)*.44;
   add(x,y,'tree',2,variety<.39?1:variety>.62?2:0,false,true);
   coverRoots.push([x,y]);
  }
 }
 for(let y=b.top;y<=b.bottom;y++)for(let x=b.left;x<=b.right;x++)grove(x,y);
 for(const [j,island] of CENTRAL_ISLANDS.entries()){
  const region=centralBounds[j];
  for(let y=region.top;y<=region.bottom;y++)for(let x=region.left;x<=region.right;x++)grove(x,y,island);
 }
 function near(x,y){
  let count=0;
  for(let j=-2;j<=2;j++)for(let i=-2;i<=2;i++)if(x+i>=0&&x+i<400&&y+j>=0&&y+j<400&&roots.has(key(x+i,y+j)))count++;
  return count;
 }
 return {buildings:districts.buildings,buildingAt:districts.buildingAt,walkAt:districts.walkAt,all,bins,at:(x,y)=>roots.get(key(x,y))||[],near,forestCover:createForestCover(coverRoots)};
}
// Only small ground-level blades, ferns, dune grasses and alpine scrub.
// No new collision objects; every stroke stays within its own terrain tile.
const palettes=[
 ['#547e43','#75a84f','#add863','#feedac'],
 ['#527d64','#73977b','#a3b08a','#e0cfad'],
 ['#47794e','#689552','#90b669','#c6d39a'],
 ['#536e61','#768b79','#9ba998','#bec6a4']
];
export function paintUnderstory(r,x,y,zone,theme,density){
 if(density<=.12)return 0;
 const p=palettes[theme]||palettes[0],n=Math.floor(density*4)+1;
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
