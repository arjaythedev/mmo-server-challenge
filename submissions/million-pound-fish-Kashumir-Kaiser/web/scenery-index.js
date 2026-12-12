// World-space scenery is independent of the terrain canvas LRU. A roof,
 // pole or light may be visible while its supporting tile is offscreen.
import {sceneryBounds} from './visibility.js';
const SPAN=256,GRID=50;
const feet={stall:30,home:29,schoolhome:27,schoolfeature:27,ferry:28,prop:13,flower:13,sign:13,lamp:16,well:25,bench:10,cottage:29,fence:8,barrel:10,crate:9};
const intersects=(b,ox,oy,w,h)=>b.right+ox>0&&b.left+ox<w&&b.bottom+oy>0&&b.top+oy<h;
export function createSceneryIndex(items){
 const bins=new Map(),all=[];
 for(const item of items){
  const {x,y,kind}=item,plant=item.vegetationId!==undefined;
  const bounds=plant?{left:x-3,top:y,right:x+item.w+3,bottom:y+item.h}:item.w&&item.h?{left:x,top:y,right:x+item.w,bottom:y+item.h}:sceneryBounds(kind,x,y);
  const foot=y+(item.foot??feet[kind]??16);
  // Contact shadows can extend below narrow props, and glow extends well
  // beyond a lamp's body. Include these in the index, not the occluder.
  const reach=kind==='lamp'?{left:x-20,top:y-8,right:x+28,bottom:y+30}:
   {left:bounds.left-3,top:bounds.top-3,right:bounds.right+3,bottom:Math.max(bounds.bottom,foot+4)};
  const a={...item,foot,bounds,reach,plant,id:all.length,key:plant?'plant:'+item.vegetationId:'scenery:'+kind+':'+x+':'+y};
  all.push(a);
  for(let cy=Math.max(0,Math.floor(reach.top/SPAN));cy<=Math.min(GRID-1,Math.floor((reach.bottom-1)/SPAN));cy++)
   for(let cx=Math.max(0,Math.floor(reach.left/SPAN));cx<=Math.min(GRID-1,Math.floor((reach.right-1)/SPAN));cx++){
    const k=cy*64+cx,b=bins.get(k)||[];b.push(a);bins.set(k,b);
   }
 }
 return {all,bins};
}
export function visibleScenery(index,cx,cy,seen,ox,oy,w,h){
 const out=[];
 for(const a of index.bins.get(cy*64+cx)||[]){
  if(seen.has(a.id)||!intersects(a.reach,ox,oy,w,h))continue;
  seen.add(a.id);
  const b=a.bounds;
  out.push({item:a,x:a.x+ox,y:a.y+oy,foot:a.foot+oy,body:intersects(b,ox,oy,w,h),
   bounds:{left:b.left+ox,top:b.top+oy,right:b.right+ox,bottom:b.bottom+oy}});
 }
 return out;
}

// One bounded viewport cache, independent of terrain-canvas residency.
// Candidate refresh is conservative: an item omitted from the padded
// viewport cannot enter the exact viewport within MARGIN pixels.
// Deduplicate only after the exact reach test, in the original bin order.
const MARGIN=64;
const EMPTY=Object.freeze([]);
export function createSceneryQuery(index){
 let candidates=new Map(),visible=new Map(),seen=new Set();
 let anchor=null,exact=null;
 const stats={candidateBuilds:0,geometryBuilds:0,geometryHits:0,binVisits:0,candidateVisits:0};
 function sameWindow(a,b){
  return a&&a.w===b.w&&a.h===b.h&&a.x0===b.x0&&a.x1===b.x1&&a.y0===b.y0&&a.y1===b.y1;
 }
 function begin(ox,oy,w,h,x0,x1,y0,y1){
  const frame={ox,oy,w,h,x0,x1,y0,y1};
  if(sameWindow(exact,frame)&&exact.ox===ox&&exact.oy===oy){
   stats.geometryHits++;return;
  }
  if(!sameWindow(anchor,frame)||Math.abs(ox-anchor.ox)>MARGIN||Math.abs(oy-anchor.oy)>MARGIN){
   candidates.clear();
   for(let cy=y0;cy<=y1;cy++)for(let cx=x0;cx<=x1;cx++){
    const key=cy*64+cx,bin=index.bins.get(key);if(!bin)continue;
    const keep=[];
    for(const item of bin){
     stats.binVisits++;
     if(intersects(item.reach,ox+MARGIN,oy+MARGIN,w+MARGIN*2,h+MARGIN*2))keep.push(item);
    }
    if(keep.length)candidates.set(key,keep);
   }
   anchor=frame;stats.candidateBuilds++;
  }
  visible.clear();seen.clear();
  for(const [key,bin] of candidates){
   const out=[];
   for(const item of bin){
    stats.candidateVisits++;
    if(seen.has(item.id)||!intersects(item.reach,ox,oy,w,h))continue;
    seen.add(item.id);
    const q=item.bounds;
    out.push({item,x:item.x+ox,y:item.y+oy,foot:item.foot+oy,body:intersects(q,ox,oy,w,h),
     bounds:{left:q.left+ox,top:q.top+oy,right:q.right+ox,bottom:q.bottom+oy}});
   }
   if(out.length)visible.set(key,out);
  }
  exact=frame;stats.geometryBuilds++;
 }
 return {begin,at:(cx,cy)=>visible.get(cy*64+cx)||EMPTY,
  reset(){anchor=null;exact=null;candidates.clear();visible.clear();seen.clear();},
  stats:()=>({...stats})};
}

// Retain a row-major window of visible terrain chunks. The caller owns
// the actual LRU and must reset this window before invalidating it.
// On a hit the previous access order is already the requested order;
// no other terrain-cache access is made between frames.
export function createChunkWindow(load){
 let last=null;
 return {
  get(x0,x1,y0,y1){
   if(last&&last.x0===x0&&last.x1===x1&&last.y0===y0&&last.y1===y1)return last;
   const rows=[];
   for(let cy=y0;cy<=y1;cy++)for(let cx=x0;cx<=x1;cx++)rows.push(load(cx,cy));
   const width=Math.max(0,x1-x0+1);
   last={x0,x1,y0,y1,rows,at:(cx,cy)=>rows[(cy-y0)*width+cx-x0]};
   return last;
  },
  reset(){last=null;}
 };
}
