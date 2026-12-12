// Ternhaven: a modest fishing village. All new landscape details are
// walkable ground artwork, baked into the existing terrain chunks.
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
export const ruralPathColors=['#929361','#ad9e70','#bda97e','#c7b588','#d4c095'];
const grass=['#879b63','#8b9f65','#90a369','#94a66c','#99a970'];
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
 return painted;
}
// Shared field at cell centers gives contiguous market floors and rounded
// outer corners. Only public-space tiles are painted, never private yards.
const marketColors=[
 ['#a19672','#b5a47c','#c4b48d','#d0c29e','#cbb997'],
 ['#988c60','#ad9a6d','#bbab80','#c7b78e','#c5b184'],
 ['#a39878','#b9ac8b','#cabd9e','#d7c9ab','#c8ba99']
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
    if(d>.52+(n-.5)*.08)tone=d<.69?0:d<.82?1:n<.28?1:n>.75?3:2;
   }
   if(tone!==last){if(last>=0){r(start,v,u-start,2,p[last]);count+=(u-start)*2;}last=tone;start=u;}
  }
 }
 // Small shell fragments / gravel, not a paved city plaza.
 for(let i=0;i<6;i++){
  const h=hash(x*17+i,y*23),u=4+h%24,v=4+(h>>>9)%24;
  if((h%3)===0&&marketAt(x+(u<8?-1:u>24?1:0),y+(v<8?-1:v>24?1:0))===area)r(u,v,2,1,p[4]);
 }
 return count;
}
export function paintVillageGrass(r,x,y,green=false){
 for(let v=0;v<32;v+=4){
  let old=-1,start=0;
  for(let u=0;u<=32;u+=4){
   const n=u===32?-1:clamp(Math.floor((noise(x*32+u+2,y*32+v+2,112)*.78+noise(x*32+u+2,y*32+v+2,27)*.22)*5),0,4);
   if(n!==old){if(old>=0)r(start,v,u-start,4,grass[old]);old=n;start=u;}
  }
 }
 for(let j=0;j<(green?6:10);j++){
  const s=hash(x*13+j,y*17),u=2+s%28,v=2+(s>>>9)%28;
  r(u,v,2,1,j%3?'#a6b477':'#738d54');if(!green&&j%3===0)r(u,v-1,1,2,'#789056');
 }
}
function soilPatch(r){
 for(let v=-11;v<=11;v++){
  const h=Math.floor(13*Math.sqrt(Math.max(0,1-(v/11.5)**2))),a=16-h,b=16+h+1;
  r(a,17+v,b-a,1,'#9c9867');if(b-a>4&&Math.abs(v)<11)r(a+2,17+v,b-a-4,1,'#b4a278');
 }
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
  for(let u=mod(6-X0+L+2,12)-2;u<34;u+=12)for(let v=mod(3-Y0+T+3,11)-3;v<35;v+=11){
   const X=X0+u,Y=Y0+v;
   if(Math.min(X-L,R-X,Y-T,B-Y)<8)continue;
   if(f.kind==='cabbage'){
    r(u-2,v+1,5,2,'#5f7049');r(u-1,v-1,3,3,'#548153');r(u-2,v,5,2,'#76975e');r(u,v-1,2,2,'#b2bf7a');
   }else if(f.kind==='root'){
    r(u-1,v,3,2,'#6b7747');r(u,v-2,1,4,'#6e9c54');r(u-1,v-1,3,1,'#9ab16b');r(u,v+2,1,1,'#d19b61');
   }else{
    r(u-2,v,5,2,'#55784d');r(u-1,v-2,1,3,'#8fac6c');r(u+1,v-1,1,3,'#a4b978');if(hash(X,Y)%5===0)r(u,v-2,1,1,'#dfc58b');
   }
  }
  return;
 }
 soilPatch(r);const s=plot.seed;
 if(plot.style==='herb'){
  for(let j=0;j<2;j++){const v=10+j*9;r(5,v,22,5,'#8c704d');r(6,v,20,1,'#bd9c6c');for(let u=7;u<25;u+=5){r(u,v+1,3,3,'#628351');r(u+1,v,1,3,'#9bb474');if((u+j+s)%4===0)r(u+1,v,1,1,'#e2c98b');}}
 }else if(plot.style==='fish'){
  r(5,10,22,15,'#a78e66');r(6,11,20,13,'#c3ae87');
  for(let j=0;j<12;j+=3)for(let i=0;i<18;i+=3){r(7+i,12+j,1,1,'#8a7b5b');r(8+i,13+j,1,1,'#8a7b5b');}
  for(let u=6;u<27;u+=5){r(u,10,3,2,'#b46f51');r(u,24,3,1,'#d1b37b');}
 }else if(plot.style==='wood'){
  for(let j=0;j<3;j++){const v=11+j*5,u=5+(s>>>j)%5;r(u,v,17,3,'#806344');r(u+1,v,15,1,'#c4a072');r(u+2,v+1,12,1,'#a98156');}
 }else if(plot.style==='wash'){
  r(6,10,9,7,'#8a8570');r(7,10,7,5,'#b8b6a0');r(8,11,5,3,'#8aa5a1');
  r(18,14,7,8,'#c9b68c');r(19,15,5,6,'#e1d7bb');r(20,17,3,1,'#b68d78');r(9,23,12,2,'#b9a984');
 }else{
  r(5,12,22,10,'#9b8967');for(let u=6;u<26;u+=5)r(u,13,4,7,'#c7ae7d');
  r(7,15,3,3,'#d2a777');r(20,17,3,2,'#d7c6a0');
 }
}
export function paintVillageDoorstep(r){
 for(let v=23;v<32;v++){r(7,v,18,1,ruralPathColors[0]);r(9,v,14,1,ruralPathColors[1]);r(11,v,10,1,ruralPathColors[3]);}
}
