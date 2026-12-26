// Ternhaven: a modest fishing village. All new landscape details are
// walkable ground artwork, baked into the existing terrain chunks.
import {paintWildGround} from './vegetation-art.js';
import {crown} from './forest-art.js';
import {starterProp} from './world-layout.js';
const key=(x,y)=>y*400+x;
const inside=(x,y)=>x>=0&&x<400&&y>=0&&y<400;
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const hash=(x,y)=>{let h=(Math.imul(x+17,374761393)^Math.imul(y+31,668265263))>>>0;h=Math.imul(h^(h>>>13),1274126177);return (h^(h>>>16))>>>0;};
function noise(x,y,scale){
 const a=Math.floor(x/scale),b=Math.floor(y/scale),u=x/scale-a,v=y/scale-b,f=u*u*(3-2*u),t=v*v*(3-2*v),n=(a,b)=>hash(a,b)/4294967295;
 return (n(a,b)*(1-f)+n(a+1,b)*f)*(1-t)+(n(a,b+1)*(1-f)+n(a+1,b+1)*f)*t;
}
const ternGreen=(x,y)=>x>=374&&x<=380&&y>=304&&y<=306;
export const villageGreen=(x,y)=>ternGreen(x,y)||(x>=353&&x<=358&&y>=278&&y<=280)||(x>=360&&x<=365&&y>=369&&y<=371);
// Public-facing names refer to actual village landmarks, not internal sectors.
export function villagePlace(x,y,fallback){
 if(x>=335&&x<=386&&y>=265&&y<=288)return 'Northgrove';
 if(x>=350&&x<=392&&y>=355&&y<=382)return 'Southshore';
 if(x>=373&&x<=380&&y>=304&&y<=309)return 'Village Green';
 if(x>=384&&y>=301&&y<=309)return 'Fishing Quay';
 if(x>=381&&y>=326&&y<=334)return 'Ferry Landing';
 if(x>=335&&x<=358&&y>=318&&y<=334)return 'Orchard Hamlet';
 if(x>=334&&x<=355&&y>=337&&y<=350)return 'Garden Hamlet';
 if(x>=365&&x<=382&&y>=292&&y<=301)return 'North Cottages';
 if(x>=335&&x<=364&&y>=302&&y<=317)return 'Market Gardens';
 if(x>=365&&x<=382&&y>=310&&y<=321)return 'Cottage Lane';
 return fallback;
}
const dirs=[[-1,0],[1,0],[0,-1],[0,1]];
const cart=(x,y)=>(y===305&&x>=335&&x<=392)||(y===321&&x>=335&&x<=382)||(x===382&&y>=305&&y<=330)||(y===330&&x>=382&&x<=392)||(x===335&&y>=278&&y<=305)||(y===278&&x>=335&&x<=381)||(x===353&&y>=346&&y<=369)||(y===369&&x>=353&&x<=386);
const homes=new Set(['home','cottage']);
export const ruralPathColors=['#859e55','#b2a268','#d19f62','#e6ba78','#f0cf8d'];
function greenLink(x,y,X,Y){
 if(!ternGreen(x,y)||!ternGreen(X,Y))return true;
 return y===305&&Y===305||x===376&&X===376&&Math.min(y,Y)>=305;
}
export function createVillageGroundPlan(town,mask,beach,ridge,pier){
 const roads=new Set(town.roads.map(([x,y])=>key(x,y))),props=new Map(town.props.map(p=>[key(p[0],p[1]),p]));
 const road=(x,y)=>inside(x,y)&&(roads.has(key(x,y))||tracks.has(key(x,y))||pier(x,y)==='pier');
 const plots=new Map(),ground=new Set(),paths=new Map(),fields=[],yards=[],markets=new Map(),tracks=new Set(),fieldLinks=new Map();
 for(const area of town.marketAreas||[])for(const [x,y,w,h] of area.rects)for(let j=y;j<y+h;j++)for(let i=x;i<x+w;i++){
  if(inside(i,j)&&(mask(i,j)===1||props.get(key(i,j))?.[2]==='stall'))markets.set(key(i,j),area);
 }
 const marketAt=(x,y)=>inside(x,y)?markets.get(key(x,y)):undefined;
 const usable=(x,y)=>inside(x,y)&&mask(x,y)===1&&!road(x,y)&&!props.has(key(x,y))&&!marketAt(x,y)&&!pier(x,y)&&!beach(x,y)&&ridge(x,y)===0;
 const reserve=(x,y)=>{if(inside(x,y)&&!beach(x,y)&&!ridge(x,y)&&!pier(x,y)&&(mask(x,y)===0||mask(x,y)===1))ground.add(key(x,y));};
 for(const [x,y] of [...town.roads,...town.props])for(let j=-3;j<=3;j++)for(let i=-3;i<=3;i++)if(Math.abs(i)+Math.abs(j)<=4)reserve(x+i,y+j);
 // Named patches of vegetable gardens and smallholding fields, rather
 // than random individual crop tiles. Each complete patch is validated.
 const specs=[[338,310,4,3,'cabbage'],[347,310,5,3,'root'],[337,325,3,2,'herb'],[348,325,3,3,'cabbage'],[338,337,4,3,'root'],[346,339,4,3,'herb'],[368,298,3,3,'herb'],[377,316,3,3,'cabbage']];
 for(const [x,y,w,h,kind] of [...specs,...(town.gardenFields||[])]){
  const cells=[];
  for(let j=0;j<h;j++)for(let i=0;i<w;i++)if(usable(x+i,y+j)&&!plots.has(key(x+i,y+j)))cells.push([x+i,y+j]);
  if(cells.length!==w*h)continue;
  const field={id:fields.length,kind,x,y,w,h};fields.push(field);
  for(const [X,Y] of cells){plots.set(key(X,Y),{kind:'field',field});reserve(X,Y);}
 }
 for(const [x,y,k,v] of town.props)if(homes.has(k)){
  const candidates=hash(x,y)%2?[[-1,0],[1,0],[0,-1]]:[[1,0],[-1,0],[0,-1]];
  for(const [dx,dy] of candidates){
   const X=x+dx,Y=y+dy;if(!usable(X,Y)||plots.has(key(X,Y)))continue;
   const style=k==='home'?['fish','wood','table','fish','herb','fish','wash'][v]??'herb':y>=355&&x>=350?(hash(x,y)%3===0?'wash':'fish'):y<=288&&x>=335?(hash(x,y)%3===0?'wood':'herb'):x>=380&&y>=300?'fish':x<=358&&y>=320?'herb':hash(x,y)%4===0?'wood':hash(x,y)%3===0?'wash':'herb';
   const yard={kind:'yard',style,owner:[x,y],x:X,y:Y,seed:hash(X,Y)};
   plots.set(key(X,Y),yard);yards.push(yard);reserve(X,Y);break;
  }
 }
 // Connect every cultivated plot to a real lane by its shortest safe
 // footpath. No field cells, household yards, buildings or shoreline
 // are consumed. These tracks are cosmetic and remain walkable.
 const fieldEntrances=[];
 for(const field of fields){
  const q=[],prev=new Map(),origin=new Map(),steps=new Map();
  const push=(x,y,from,target,d)=>{
   if(!inside(x,y))return;
   const k=key(x,y);if(prev.has(k)||(!road(x,y)&&(!usable(x,y)||plots.has(k))))return;
   prev.set(k,from);origin.set(k,target);steps.set(k,d);q.push(k);
  };
  const {x,y,w,h}=field;
  for(let i=x;i<x+w;i++){push(i,y-1,-1,key(i,y),0);push(i,y+h,-1,key(i,y+h-1),0);}
  for(let j=y;j<y+h;j++){push(x-1,j,-1,key(x,j),0);push(x+w,j,-1,key(x+w-1,j),0);}
  let hit=-1;
  for(let i=0;i<q.length;i++){
   const k=q[i],X=k%400,Y=Math.floor(k/400),d=steps.get(k);
   if(road(X,Y)){hit=k;break;}
   if(d>=8)continue;
   for(const [u,v] of dirs)push(X+u,Y+v,k,origin.get(k),d+1);
  }
  if(hit<0)continue;
  let k=hit,last=hit;
  while(k>=0){
   const X=k%400,Y=Math.floor(k/400);
   if(!road(X,Y)){tracks.add(k);reserve(X,Y);}
   last=k;k=prev.get(k);
  }
  const target=origin.get(hit),list=fieldLinks.get(last)||[];
  list.push(target);fieldLinks.set(last,list);
  fieldEntrances.push({field:field.id,road:hit,approach:last,target});
 }
 for(const k of markets.keys())reserve(k%400,Math.floor(k/400));
 for(const k of [...roads,...tracks]){
  const x=k%400,y=Math.floor(k/400),links=[],small=tracks.has(k);
  for(const [dx,dy] of dirs){
   const X=x+dx,Y=y+dy,K=key(X,Y),door=dy===-1&&homes.has(props.get(K)?.[2]),field=fieldLinks.get(k)?.includes(K)??false;
   if(!door&&!field&&(!road(X,Y)||!greenLink(x,y,X,Y)))continue;
   links.push({dx,dy,door,field,width:door?7:field||small||tracks.has(K)?4:cart(x,y)&&cart(X,Y)?9:6});
  }
  paths.set(k,{x,y,links,cart:!small&&cart(x,y),track:small});
 }
 return {paths,plots,ground,fields,yards,markets,tracks,fieldEntrances,marketAt,pathAt:(x,y)=>paths.get(key(x,y)),plotAt:(x,y)=>plots.get(key(x,y)),groundAt:(x,y)=>ground.has(key(x,y))};
}
function segment(u,v,ax,ay,bx,by,wa,wb){
 const dx=bx-ax,dy=by-ay,t=clamp(((u-ax)*dx+(v-ay)*dy)/(dx*dx+dy*dy||1),0,1);
 return Math.hypot(u-ax-t*dx,v-ay-t*dy)-(wa+(wb-wa)*t);
}
export function pathDistance(path,u,v){
 if(!path?.links.length)return Infinity;
 // Sample the exact shared cross-section at the boundary; no seam from
 // a perpendicular branch. Interiors bend around a displaced center.
 if(u===0||u===32||v===0||v===32){
  const l=path.links.find(l=>l.dx===-1&&u===0||l.dx===1&&u===32||l.dy===-1&&v===0||l.dy===1&&v===32);
  if(l)return Math.abs((l.dx?v:u)-16)-l.width;
 }
 const s=hash(path.x,path.y),cx=16+s%5-2,cy=16+(s>>>8)%5-2;let d=Infinity;
 for(const l of path.links){
  const bx=16+l.dx*16,by=16+l.dy*16,ax=bx-l.dx*6,ay=by-l.dy*6;
  d=Math.min(d,segment(u,v,cx,cy,ax,ay,path.cart?8:path.track?4:6,l.width),segment(u,v,ax,ay,bx,by,l.width,l.width));
 }
 return d;
}
export function paintVillageRoad(r,path){
 if(!path?.links.length)return 0;
 let painted=0;
 for(let v=0;v<32;v+=2){
  let last=-1,start=0;
  for(let u=0;u<=32;u+=2){
   let tone=-1;
   if(u<32){
    const n=noise(path.x*32+u+1,path.y*32+v+1,12),d=pathDistance(path,u+1,v+1)+(n-.5)*2;
    if(d<2.2){
     tone=d>1?0:d>-.7?1:d>-2.5?2:n<.32?2:n>.77?4:3;
     if(path.cart&&path.links.length===2&&path.links[0].dx===-path.links[1].dx&&path.links[0].dy===-path.links[1].dy){
      const k=path.links[0].dx?Math.abs(v+1-16):Math.abs(u+1-16);if(k>=3&&k<5&&d<-3&&n<.7)tone=2;
     }
    }
   }
   if(last!==tone){if(last>=0){r(start,v,u-start,2,ruralPathColors[last]);painted+=(u-start)*2;}start=u;last=tone;}
  }
 }
 // Stones are worn into the path. Match coordinates across boundaries
 // by using the same signed-distance field as the road itself.
 for(let j=0;j<4;j++){
  const h=hash(path.x*11+j,path.y*3),u=3+h%26,v=4+(h>>>9)%24;
  if(pathDistance(path,u,v)>-2)continue;
  r(u-1,v,3,1,'#c28b55');r(u,v-1,2,1,'#ffe1a0');
 }
 return painted;
}
// Shared field at cell centers gives contiguous market floors and rounded
// outer corners. Only public-space tiles are painted, never private yards.
const marketColors=[
 ['#938359','#b09568','#cfb080','#e2c496','#f4d49e'],
 ['#8c814b','#b79a65','#d9ad72','#e4c588','#f8dfa1'],
 ['#938161','#ac9370','#d6b691','#eacca0','#ffe2ae']
];
export function paintMarketGround(r,x,y,area,marketAt){
 if(!area)return 0;
 const p=marketColors[area.theme]||marketColors[0],has=(a,b)=>Number(marketAt(a,b)===area);
 let count=0;
 for(let v=0;v<32;v+=2){
  let last=-1,start=0;
  for(let u=0;u<=32;u+=2){
   let tone=-1;
   if(u<32){
    const X=x+(u+1)/32-.5,Y=y+(v+1)/32-.5,a=Math.floor(X),b=Math.floor(Y),s=X-a,t=Y-b;
    const d=(has(a,b)*(1-s)+has(a+1,b)*s)*(1-t)+(has(a,b+1)*(1-s)+has(a+1,b+1)*s)*t;
    const n=noise(x*32+u+1,y*32+v+1,19);
    if(d>.52+(n-.5)*.08){
     const seam=v%8===0||(u+(v%16<8?0:6))%16===0;
     tone=d<.60?0:d<.66?3:seam?1:n>.56?3:2;
    }
   }
   if(tone!==last){if(last>=0){r(start,v,u-start,2,p[last]);count+=(u-start)*2;}last=tone;start=u;}
  }
 }
 // Small shell fragments / gravel, not a paved city plaza.
 for(let i=0;i<6;i++){
  const h=hash(x*17+i,y*23),u=4+h%24,v=4+(h>>>9)%24;
  if((h%3)===0&&marketAt(x+(u<8?-1:u>24?1:0),y+(v<8?-1:v>24?1:0))===area)r(u,v,2,1,p[4]);
 }
 // Compass tiles underfoot and waist-low flower boxes at the open
 // corners give the markets a border while leaving the center walkable.
 if(starterProp(x,y))return count;
 const west=!has(x-1,y),east=!has(x+1,y),north=!has(x,y-1),south=!has(x,y+1);
 const accent=['#bb5437','#387454','#296b84'][area.theme];
 if((west||east)&&(north||south)){
  const u=west?9:5,v=north?12:17;
  r(u+1,v+4,17,4,'#73452d77');r(u,v,18,6,'#724130');
  r(u+1,v,16,4,'#b5683f');r(u,v,18,1,'#f3bb77');r(u+4,v,2,5,'#5a4b3b');r(u+12,v,2,5,'#5a4b3b');
  for(const a of [1,6,11]){
   r(u+a,v-4,6,4,'#366645');r(u+a,v-5,4,3,'#71963f');
   r(u+a+2,v-6,2,2,a===6?'#ff8162':'#fff2a6');r(u+a+3,v-5,2,2,'#ffa645');
  }
 }else if(south&&!east&&!west){
  for(let i=0;i<4;i++){
   r(i*8,23,8,2,accent);r(i*8,25,8,1,'#fcde91');
   r(i*8+2,22,4,4,accent);r(i*8+3,23,2,2,'#fadc93');
  }
 }else if(!north&&!south&&!west&&!east&&has(x-2,y)&&has(x+2,y)&&!has(x,y+2)){
  for(let i=-8;i<=8;i++){
   const z=10-Math.abs(i);
   r(16-z,16+i,2*z,1,accent);r(17-z,16+i,2*z-2,1,'#f0cd89');
   if(Math.abs(i)<6)r(15-Math.floor((5-Math.abs(i))/2),16+i,2+2*Math.floor((5-Math.abs(i))/2),1,accent);
  }
  r(11,15,10,3,accent);r(15,15,2,3,'#f8d485');
 }
 return count;
}
export function paintVillageGrass(r,x,y,green=false,cover){
 // A single meadow field continues across the edge of every settlement.
 paintWildGround(r,x,y,cover,green);
}
// Low ground cover in empty yards and along the tideline. Keep the stems
// and their contact shade inside the cell, away from paths and entrances.
export function paintVerge(r,x,y,beach){
 const seed=hash(x,y);
 if(beach){
  if(seed%6!==0)return;
  const u=6+(seed>>>8)%19,v=7+(seed>>>17)%19;
  if(seed&64){
   r(u-4,v+2,8,2,'#be996c');r(u-4,v,9,1,'#cc8056');
   r(u-1,v-3,2,5,'#df8958');r(u-2,v+1,5,2,'#d98455');
   r(u-3,v+3,2,1,'#c67455');r(u+2,v+2,2,2,'#d98650');
   r(u-1,v-1,2,2,'#ffdb8e');r(u+2,v,1,1,'#ffc681');
  }else{
   r(u-4,v+2,9,1,'#bf9e73');r(u-3,v-1,6,4,'#be8769');r(u-2,v-2,4,4,'#e4a67b');
   for(let j=-2;j<=2;j+=2)r(u+j,v-1,1,3,'#ffedc7');
   r(u-1,v+2,2,1,'#f7dba6');r(u+4,v-3,1,1,'#fff6da');
  }
  return;
 }
 const n=noise(x*32,y*32,78);
 if(n>.46&&seed%4===0){
  const c=['#38754a','#398449','#559b48','#72b243','#aed44f','#edf685'];
  const offset=seed%7;
  r(3+offset,20,19,3,'#28533c4d');
  crown(r,3+offset,11,12,11,c);crown(r,10+offset,13,12,10,c,false);
  r(15+offset,17,2,2,'#fde695');r(10+offset,19,2,2,'#ffac6a');return;
 }
 if(n<.25||seed%3!==0)return;
 const cx=10+(seed>>>10)%12,cy=10+(seed>>>20)%14;
 const petals=y<290?'#ffe15c':y>350?'#be91f2':'#ff7b65';
 for(let i=0;i<4;i++){
  const h=hash(x+i*79,y-31*i),u=cx-7+h%15,v=cy-3+(h>>>9)%8;
  r(u-2,v,6,2,'#4c9555');r(u-1,v-2,3,3,'#366b4a');
  r(u-2,v-1,2,1,'#bbca77');r(u+1,v-2,2,1,'#a4bd6c');
  if(i<3){
   r(u,v-4,1,4,'#537349');r(u-1,v-4,3,2,i===0?'#fff3c4':petals);
   r(u,v-5,1,2,'#fff1b5');r(u,v-3,1,1,'#d4914a');
  }
 }
}
// Local contact shading under the workbenches blends with the meadow.
function soilPatch(r){
 r(4,15,25,8,'#63382442');r(7,23,19,2,'#684d3044');
}
export function paintVillagePlot(r,plot,x,y){
 if(plot.kind==='field'){
  const f=plot.field,X0=x*32,Y0=y*32,L=f.x*32,T=f.y*32,R=(f.x+f.w)*32,B=(f.y+f.h)*32;
  for(let v=0;v<32;v+=2){
   let prev='',start=0;
   for(let u=0;u<=32;u+=2){
    let c='';
    if(u<32){
     const X=X0+u+1,Y=Y0+v+1,edge=Math.min(X-L,R-X,Y-T,B-Y),n=noise(X,Y,17),furrow=(X-L+2)%12;
     if(edge>2+(n-.5)*3)c=edge<5?'#9b875c':furrow<3?'#775b40':furrow<5?'#b39665':n>.62?'#a68a60':'#9b7c52';
    }
    if(c!==prev){if(prev)r(start,v,u-start,2,prev);prev=c;start=u;}
   }
  }
  // Clip the plants themselves instead of dropping centers near tile edges.
  const tileRect=r;
  r=(a,b,w,h,c)=>{const l=Math.max(0,a),t=Math.max(0,b),R=Math.min(32,a+w),B=Math.min(32,b+h);if(R>l&&B>t)tileRect(l,t,R-l,B-t,c);};
  const mod=(n,d)=>((n%d)+d)%d;
  for(let u=mod(6-X0+L+4,12)-4;u<36;u+=12)for(let v=mod(3-Y0+T+4,11)-4;v<36;v+=11){
   const X=X0+u,Y=Y0+v;
   if(Math.min(X-L,R-X,Y-T,B-Y)<8)continue;
   if(f.kind==='cabbage'){
    r(u-4,v,9,4,'#744d38');r(u-3,v-2,7,5,'#28694b');r(u-4,v,8,2,'#50904a');
    r(u-2,v-3,4,4,'#97c24d');r(u-3,v-1,4,2,'#76ad47');r(u-1,v-3,3,1,'#d9ea79');r(u,v-1,2,2,'#b2bf7a');
   }else if(f.kind==='root'){
    r(u-2,v+1,6,3,'#774938');r(u-2,v,5,3,'#eb7a38');r(u-2,v+1,2,1,'#ffcc6d');
    r(u-3,v-2,6,2,'#397046');r(u-1,v-4,2,5,'#579e4a');r(u-3,v-3,2,1,'#bdd855');r(u+1,v-2,3,1,'#9ac547');
   }else{
    r(u-3,v+1,7,2,'#694437');r(u-2,v-1,5,3,'#447747');r(u-1,v-3,2,4,'#91bf4f');r(u+1,v-1,2,3,'#80bc58');
    r(u-3,v-2,2,2,'#bbde69');if(hash(X,Y)%3===0)r(u,v-3,2,2,'#efe49b');
   }
  }
  return;
 }
 soilPatch(r);
 const s=plot.seed,ink='#573c34',wood='#a46038',rim='#edaf68';
 if(plot.style==='herb'){
  for(let j=0;j<2;j++){
   const v=10+j*9;
   r(5,v,22,6,ink);r(6,v,20,4,'#875238');r(6,v+3,20,1,rim);
   for(let u=7;u<25;u+=5){
    r(u,v-1,4,4,'#286549');r(u-1,v-1,4,2,'#579546');r(u,v-2,3,2,'#9bc945');
    r(u+2,v-2,2,1,(u+j+s)%4===0?'#f78149':'#ebe481');
   }
  }
 }else if(plot.style==='fish'){
  // A low ice box and a small banded barrel under the drying rack.
  const draw=r;
  if(s&1)r=(x,y,w,h,c)=>draw(32-x-w,y,w,h,c);
  r(5,12,14,10,ink);r(6,13,12,8,wood);r(6,13,12,5,'#8bcad3');r(6,18,12,1,rim);
  r(7,15,4,2,'#e5f3e1');r(8,14,5,2,'#386a88');r(10,15,5,1,'#edf9ea');r(15,14,2,3,'#346e86');
  r(20,11,8,12,ink);r(21,11,6,11,wood);r(21,12,2,10,'#cc8645');
  for(const y of [14,19])r(20,y,8,1,'#3b4045');
  r(21,11,6,2,rim);r(22,11,4,1,ink);
 }else if(plot.style==='wood'){
  for(let j=0;j<3;j++){
   const v=9+j*5,u=4+(s>>>j)%4;
   r(u,v,20,5,ink);r(u+1,v,18,4,wood);r(u+1,v,17,1,rim);
   r(u+1,v+2,12,1,'#914725');r(u+16,v,3,4,rim);r(u+17,v+1,1,2,wood);
  }
 }else if(plot.style==='wash'){
  r(5,12,10,9,ink);r(6,13,8,7,wood);r(5,18,10,1,'#344654');r(6,13,8,4,'#499cb3');
  r(8,13,4,2,'#e2f6e3');r(17,14,10,8,wood);r(17,14,10,6,'#fff1ce');
  r(18,16,8,1,'#d37458');r(17,19,10,1,'#be977a');
 }else{
  r(5,12,22,10,ink);for(let u=6;u<26;u+=5)r(u,13,4,7,rim);
  r(7,15,5,3,wood);r(8,14,3,2,'#f0cc78');
  r(18,14,6,5,'#dda26e');r(19,15,4,3,'#fbecd2');r(20,16,2,1,'#f88534');
 }
}
export function paintVillageDoorstep(r){
 for(let v=23;v<32;v++){r(7,v,18,1,ruralPathColors[0]);r(9,v,14,1,ruralPathColors[1]);r(11,v,10,1,ruralPathColors[3]);}
}
