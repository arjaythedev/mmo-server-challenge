import {civicFrame} from './civic-art.js';
import {houseFrame} from './settlement-art.js';
// Plan-oblique ground shadows. Static casters are indexed once. Only the
// visible chunks are rasterized, and only when the quantized sun changes.
// The union mask prevents overlapping forests from becoming black squares.
const GRID=400,TILE=32,SPAN=256,STEP=2,N=SPAN/STEP,MAX_REACH=1.8;
const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));
const key=(x,y)=>y*GRID+x;
const inside=(x,y)=>x>=0&&x<GRID&&y>=0&&y<GRID;
const hash=(x,y)=>(Math.imul(x+17,374761393)^Math.imul(y+31,668265263))>>>0;
export function sunProjection(f){
 f=((f%1)+1)%1;
 const dawn=.20,dusk=.84,phase=Math.floor(f*96);
 if(f<=dawn||f>=dusk)return {phase,dx:0,dy:0,alpha:0,elevation:0};
 const t=clamp(((phase+.5)/96-dawn)/(dusk-dawn),0,1),angle=t*Math.PI;
 const elevation=Math.sin(angle),length=.23+1.52*(1-elevation)**2;
 // Morning light from the east, afternoon from the west. The southern
 // light source casts northward, compressed in the existing camera angle.
 const alpha=.29*Math.min(1,Math.sin(Math.PI*(f-dawn)/(dusk-dawn))*4);
 return {phase,dx:-Math.cos(angle)*length,dy:-Math.sin(angle)*length*.65,alpha,elevation};
}
function hull(points){
 // Monotone convex hull, with a single winding for every projected face.
 const q=points.slice().sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
 const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
 const a=[],b=[];
 for(const p of q){while(a.length>1&&cross(a[a.length-2],a[a.length-1],p)<=0)a.pop();a.push(p);}
 for(let i=q.length-1;i>=0;i--){const p=q[i];while(b.length>1&&cross(b[b.length-2],b[b.length-1],p)<=0)b.pop();b.push(p);}
 return a.slice(0,-1).concat(b.slice(0,-1));
}
const ring=(x,y,rx,ry)=>[[x-rx,y],[x-rx*.7,y-ry*.7],[x,y-ry],[x+rx*.7,y-ry*.7],[x+rx,y],[x+rx*.7,y+ry*.7],[x,y+ry],[x-rx*.7,y+ry*.7]];
function footprint(x,y,rx,ry){return [[x-rx,y-ry],[x+rx,y-ry],[x+rx,y+ry],[x-rx,y+ry]];}
export function projectedPolygons(c,sun){
 const {x,y,h,rx,ry,kind}=c,dx=sun.dx*h,dy=sun.dy*h;
 if(kind==='tree'||kind==='palm'||kind==='schooltree'){
  const u=x+dx*.84,v=y+dy*.84,stem=kind==='palm'?1.7:2.2;
  const trunk=hull([...ring(x,y,stem,stem*.65),...ring(u,v,stem*.7,stem*.5)]);
  if(kind==='palm'){
   // A palm crown casts separated frond lobes, not a rectangular shadow.
   return [trunk,ring(u,v,rx*.53,ry*.72),ring(u-rx*.55,v-ry*.25,rx*.57,ry*.45),ring(u+rx*.53,v+ry*.18,rx*.60,ry*.45),ring(u+rx*.14,v-ry*.65,rx*.36,ry*.65)];
  }
  return [trunk,ring(u,v,rx*.86,ry),ring(u-rx*.45,v+ry*.16,rx*.61,ry*.72),ring(u+rx*.47,v-ry*.12,rx*.56,ry*.74)];
 }
 if(kind==='cliff'||kind==='sea'){
  // A rounded, tapered relief footprint rather than a vertical tile box.
  return [hull([...ring(x,y,rx,ry),...ring(x+dx,y+dy,rx*.48,ry*.48)])];
 }
 if(kind==='actor'||kind==='pole'){
  return [hull([...ring(x,y,rx*.75,ry),...ring(x+dx,y+dy,rx*.60,ry*.7)])];
 }
 return [hull([...footprint(x,y,rx,ry),...footprint(x+dx,y+dy,rx,ry)])];
}
export function createShadowPlan({vegetation,buildings,town,islands,bounds,centralBounds,ridgeHeight,centralCell,oceanRock,cottageLook,masterHomeAt}){
 const all=[],bins=new Map(),relief=new Uint8Array(GRID*GRID),level=new Uint8Array(GRID*GRID);
 function add(kind,x,y,h,rx,ry){
  const c={kind,x,y,h,rx,ry,id:all.length};all.push(c);
  const pad=h*MAX_REACH+Math.max(rx,ry)*1.7+4;
  for(let j=Math.max(0,Math.floor((y-pad)/SPAN));j<=Math.min(49,Math.floor((y+pad)/SPAN));j++)
   for(let i=Math.max(0,Math.floor((x-pad)/SPAN));i<=Math.min(49,Math.floor((x+pad)/SPAN));i++){
    const k=j*64+i,list=bins.get(k)||[];list.push(c);bins.set(k,list);
   }
 }
 for(const p of vegetation){
  const x=p.cellX*TILE+p.rootX,y=p.cellY*TILE+p.rootY;
  add(p.kind,x,y,p.foot,p.w*.37,p.w*.22);
 }
 if(buildings)for(const {x,y,island} of buildings.values()){
  const {w,foot}=houseFrame(x,y,!!island,buildings);
  add('house',x*TILE+16,y*TILE+23,foot-4,w*.38,7);
 }
 for(const [x,y,k,v] of town.props){
  const X=x*TILE,Y=y*TILE;
  if(k==='home'){const {w,foot}=civicFrame(x,y);add('house',X+16,Y+22,foot-4,w*.4,10);}
  else if(k==='cottage'){const {w,foot}=houseFrame(x,y,false,buildings);add('house',X+16,Y+23,foot-2,w*.38,7);}
  else if(k==='stall')add('house',X+16,Y+24,25,13,6);
  else if(k==='lamp')add('pole',X+16,Y+24,16,2,2);
  else if(k==='well')add('house',X+16,Y+21,15,9,6);
 }
 const featureHeights={dragon:33,drum:20,dummy:24,forge:35,anvil:14,gate:40,weapon:28,lantern:34,pagoda:40,incense:28,zenstone:16,moonarch:37,nets:29,crates:14,barrels:18,workbench:16,crane:37,spire:40,trophy:30,ribs:25,scoreboard:32,stormgate:41,banner:35};
 for(const i of islands){
  for(const [dx,dy,job] of i.plots){
   const x=i.cx+dx,y=i.cy+dy,named=masterHomeAt(x,y);
   const {w,foot}=civicFrame(x,y)??houseFrame(x,y,true,buildings);
   add('house',x*TILE+16,y*TILE+21,named?foot:foot-4,w*.4,8);
  }
  for(const [dx,dy,k] of i.features){
   if(k==='pond')continue;
   const pole=k==='banner'||k==='lantern';
   add(pole?'pole':'house',(i.cx+dx)*TILE+16,(i.cy+dy)*TILE+21,featureHeights[k]||20,pole?3:10,pole?2:6);
  }
 }
 // Cheap cell-resolution relief proxies follow the same occupied component
 // and perimeter-to-interior rise as the cached pixel-scale rock artwork.
 // No full mountain sprite generation or terrain raster is required here.
 for(let y=0;y<GRID;y++)for(let x=0;x<GRID;x++)if(oceanRock(x,y))relief[key(x,y)]=1;
 for(let y=bounds.top;y<=bounds.bottom;y++)for(let x=bounds.left;x<=bounds.right;x++){
  const h=ridgeHeight(x,y);if(h>=10){relief[key(x,y)]=2;level[key(x,y)]=h;}
 }
 for(const b of centralBounds)for(let y=b.top;y<=b.bottom;y++)for(let x=b.left;x<=b.right;x++){
  const c=centralCell(x,y);if(c?.kind==='rock'){relief[key(x,y)]=2;level[key(x,y)]=c.height;}
 }
 // Two chamfer passes on cell centers. Exterior cells are zero; the
 // center of a larger landform casts farther than its outer scree.
 const dist=new Uint8Array(relief.length);
 for(let y=0;y<GRID;y++)for(let x=0;x<GRID;x++){
  const k=key(x,y);if(!relief[k])continue;
  const a=x&&relief[k-1]===relief[k]?dist[k-1]:0,b=y&&relief[k-GRID]===relief[k]?dist[k-GRID]:0;
  dist[k]=Math.min(254,Math.min(a,b)+1);
 }
 for(let y=GRID-1;y>=0;y--)for(let x=GRID-1;x>=0;x--){
  const k=key(x,y),kind=relief[k];if(!kind)continue;
  const a=x<GRID-1&&relief[k+1]===kind?dist[k+1]:0,b=y<GRID-1&&relief[k+GRID]===kind?dist[k+GRID]:0;
  dist[k]=Math.min(dist[k],a+1,b+1);
  const h=kind===1?Math.min(66,8+dist[k]*13+hash(x,y)%6):Math.min(140,12+(level[k]-9)*18+dist[k]*12);
  add(kind===1?'sea':'cliff',x*TILE+16,y*TILE+16,h,15,15);
 }
 return {all,bins,relief};
}
// Rasterize one convex polygon into a 2px-aligned chunk mask. For rock
// shadows, don't cover the baked top/face shading of any solid formation.
function rasterPolygon(p,mask,bx,by,relief){
 let minY=Infinity,maxY=-Infinity;
 for(const [,y] of p){minY=Math.min(minY,y);maxY=Math.max(maxY,y);}
 const start=Math.max(0,Math.ceil((minY-by)/STEP-.5)),end=Math.min(N,Math.ceil((maxY-by)/STEP-.5));
 for(let row=start;row<end;row++){
  const y=by+row*STEP+STEP/2;let l=Infinity,r=-Infinity;
  for(let i=0,j=p.length-1;i<p.length;j=i++){
   const a=p[j],b=p[i];if((a[1]>y)===(b[1]>y))continue;
   const x=a[0]+(b[0]-a[0])*(y-a[1])/(b[1]-a[1]);l=Math.min(l,x);r=Math.max(r,x);
  }
  const lo=Math.max(0,Math.ceil((l-bx)/STEP-.5)),hi=Math.min(N,Math.ceil((r-bx)/STEP-.5));
  if(hi<=lo)continue;
  if(!relief){mask.fill(1,row*N+lo,row*N+hi);continue;}
  const ty=Math.floor(y/TILE);
  for(let u=lo;u<hi;){
   const tx=Math.floor((bx+u*STEP+STEP/2)/TILE),end=Math.min(hi,(tx+1)*TILE/STEP-bx/STEP);
   if(inside(tx,ty)&&!relief[key(tx,ty)])mask.fill(1,row*N+u,row*N+end);
   u=end;
  }
 }
}
const EMPTY_SHADOW=new Uint16Array(0);
export function rasterizeShadowChunk(plan,cx,cy,sun){
 const casters=plan.bins.get(cy*64+cx);if(!casters?.length)return EMPTY_SHADOW;
 let mask=null;const bx=cx*SPAN,by=cy*SPAN;
 for(const c of casters){
  const dx=c.h*sun.dx,dy=c.h*sun.dy,pad=Math.max(c.rx,c.ry)*1.7+4;
  if(Math.max(c.x,c.x+dx)+pad<bx||Math.min(c.x,c.x+dx)-pad>bx+SPAN||Math.max(c.y,c.y+dy)+pad<by||Math.min(c.y,c.y+dy)-pad>by+SPAN)continue;
  if(!mask)mask=new Uint8Array(N*N);
  for(const p of projectedPolygons(c,sun))rasterPolygon(p,mask,bx,by,c.kind==='cliff'||c.kind==='sea'?plan.relief:null);
 }
 if(!mask)return EMPTY_SHADOW;
 // Coalesce identical consecutive spans into disjoint rectangles. The
 // same cached mask is composited once; intersecting casters never stack.
 const runs=[];let previous=new Map();
 for(let v=0;v<N;v++){
  const next=new Map();
  for(let u=0;u<N;){
   if(!mask[v*N+u]){u++;continue;}
   const lo=u;while(u<N&&mask[v*N+u])u++;
   const id=lo*N+u,old=previous.get(id);
   if(old!==undefined){runs[old+3]+=STEP;next.set(id,old);}
   else {next.set(id,runs.length);runs.push(lo*STEP,v*STEP,(u-lo)*STEP,STEP);}
  }
  previous=next;
 }
 return Uint16Array.from(runs);
}
export function paintShadowChunk(g,chunk,plan,cx,cy,ox,oy,sun){
 if(!sun||sun.alpha<=.002)return;
 if(chunk.shadowPhase!==sun.phase){chunk.shadowRuns=rasterizeShadowChunk(plan,cx,cy,sun);chunk.shadowPhase=sun.phase;}
 const runs=chunk.shadowRuns;if(!runs.length)return;
 const prev=g.globalAlpha??1;
 g.globalAlpha=prev*sun.alpha;g.fillStyle='#283b40';
 try{for(let i=0;i<runs.length;i+=4)g.fillRect(cx*SPAN+ox+runs[i],cy*SPAN+oy+runs[i+1],runs[i+2],runs[i+3]);}
 finally{g.globalAlpha=prev;}
}
// Moving characters are small single projected silhouettes. Their feet
// do not move with the sun, and the contact shadow remains at night.
export function paintActorShadow(g,x,y,w,h,sun){
 if(!sun||sun.alpha<=.002||!h)return;
 const p=projectedPolygons({x,y,h,rx:w*.32,ry:2,kind:'actor'},sun)[0],prev=g.globalAlpha??1;
 g.globalAlpha=prev*sun.alpha;g.fillStyle='#283b40';
 try{g.beginPath();g.moveTo(Math.round(p[0][0]),Math.round(p[0][1]));for(let i=1;i<p.length;i++)g.lineTo(Math.round(p[i][0]),Math.round(p[i][1]));g.closePath();g.fill();}
 finally{g.globalAlpha=prev;}
}
