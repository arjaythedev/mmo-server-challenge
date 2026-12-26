import {surface,travelAt,inBerth} from '../web/grounds.js';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {STARTER_SECTORS,HARBOR_SECTORS,districtCenter,districtCell,starterAt,mainland,pierPart,isSlipCell,fishingPier,nearestDistrict,nearestHarbor,arterialRoad,FERRY_FARE,ISLAND_BOUNDS,ABYSS_CELL,ABYSS_CENTER,abyssCell,ridgeHeight,mountainCell,palmCell,beachBand,oceanRock,STARTER_TOWN,starterBlocked,starterProp,STARTER_HEAD,STARTER_CAPTAIN,STARTER_FISHING,cellCenter,COAST_ACCESS,visualTerrainMask} from '../web/world-layout.js';
import {centralMask,CENTRAL_ISLANDS,centralPort,centralShop,centralPier,centralSlip,boardingLayer,ferryDestinations} from '../web/central-islands.js';
import {practiceReefCell} from '../web/depth-ecology.js';
const map=readFileSync(new URL('../terrain.txt',import.meta.url),'utf8').trim().split(/\r?\n/),rows=map.slice(2);

assert.equal(map[0],'free 3');assert.equal(map[1],'hotspot 2');
assert.equal(rows.length,400);assert(rows.every(row=>row.length===400));
assert.equal(STARTER_SECTORS.length,12);assert.equal(FERRY_FARE,25);

const coastKeys=new Set(COAST_ACCESS.map(([x,y])=>y*400+x));
const totals={1:0,3:0,5:0};
let reefs=0,slips=0;
for(let y=0;y<400;y++)for(let x=0;x<400;x++){
  const p=surface(x,y),m=parseInt(rows[y][x],16),u=x*25+12.5,v=y*25+12.5;
  const berth=y>=189&&y<193&&[63,183,303].some(a=>x>=a&&x<a+4);
  assert.equal(inBerth(u,v),berth);
  assert.equal(m,berth?3:abyssCell(x,y)||practiceReefCell(x,y)?5:1);
  totals[m]++;
  assert.equal(ridgeHeight(x,y),0);
  if(oceanRock(x,y)){assert.equal(p,'R');reefs++;}
  if(isSlipCell(x,y)){assert.equal(travelAt(u,v),1);slips++;}
  if(centralMask(x,y)===8)assert.equal(travelAt(u,v),3);
  if(pierPart(x,y)==='pier'||mainland(x,y))assert.equal(travelAt(u,v),0);
  if(travelAt(u,v)!==1){
    const coast=[-1,0,1].some(i=>[-1,0,1].some(j=>travelAt(u+25*i,v+25*j)===1));
    assert.equal(coastKeys.has(y*400+x),coast);
  }
}
assert.deepEqual(totals,{1:156314,3:48,5:3638});
assert.equal(reefs,373);assert(slips>=7);
const road=new Set(STARTER_TOWN.roads.map(([x,y])=>y*400+x)),seen=new Set(),queue=[STARTER_TOWN.roads[0]];
seen.add(queue[0][1]*400+queue[0][0]);
for(let j=0;j<queue.length;j++){const [x,y]=queue[j];for(const [a,b] of [[x-1,y],[x+1,y],[x,y-1],[x,y+1]]){const k=b*400+a;if(road.has(k)&&!seen.has(k)){seen.add(k);queue.push([a,b]);}}}
assert.equal(seen.size,road.size,'Single connected street network');
for(const [x,y,kind] of STARTER_TOWN.props){
 assert(!arterialRoad(x,y),'Prop obstructs a road');
 if(kind==='home'||kind==='cottage'){assert.equal(rows[y][x],'1');assert(arterialRoad(x,y+1),'Door does not meet road');}
 if(kind==='tree'){assert.equal(rows[y][x],'1');assert(ridgeHeight(x,y)<3);}
 if(kind==='lamp'){assert(parseInt(rows[y][x],16)&1);assert([[1,0],[-1,0],[0,1],[0,-1]].some(([a,b])=>arterialRoad(x+a,y+b)));}
}
for(const p of STARTER_TOWN.spawns){const [x,y]=p,w=cellCenter(p);assert(parseInt(rows[y][x],16)&1);assert(starterAt(w.x,w.y));assert(STARTER_TOWN.settlements.some(s=>{const h=cellCenter(s.head);return Math.hypot(w.x-h.x,w.y-h.y)<180;}));}
assert.equal(STARTER_TOWN.actors.filter(a=>a.job===4).length,3);
assert.equal(STARTER_TOWN.actors.filter(a=>a.job===3).length,3);
assert.equal(STARTER_TOWN.actors.filter(a=>a.job===0).length,4);
assert(STARTER_TOWN.actors.filter(a=>a.job===9||a.job===10).length>=4);
for(const a of STARTER_TOWN.actors)for(let j=0;j<a.path.length;j++){const [x,y]=a.path[j],[u,v]=a.path[j-1]??a.path[j];assert(x===u||y===v);for(let i=Math.min(x,u);i<=Math.max(x,u);i++)for(let b=Math.min(y,v);b<=Math.max(y,v);b++){assert(parseInt(rows[b][i],16)&1);assert(arterialRoad(i,b)||pierPart(i,b)==='pier');}}
assert(fishingPier(STARTER_FISHING.x,STARTER_FISHING.y));assert(!fishingPier(STARTER_CAPTAIN.x,STARTER_CAPTAIN.y));
// The generated beach list must match every eligible dry coastal cell.
const shoreKeys=new Set(STARTER_TOWN.shoreFishing.map(([x,y])=>y*400+x));
for(let y=244;y<=398;y++)for(let x=252;x<=395;x++){
 const eligible=visualTerrainMask(parseInt(rows[y][x],16),x,y)===1&&!STARTER_TOWN.docks.some(d=>Math.abs(y-d.row)<=3&&x>=d.start-2&&x<=d.end+2)&&[[1,0],[0,1],[-1,0],[0,-1]].some(([u,v])=>visualTerrainMask(0,x+u,y+v)===2&&visualTerrainMask(0,x+2*u,y+2*v)===2);
 assert.equal(shoreKeys.has(y*400+x),eligible,'Shore fishing parity '+x+','+y);
}
// Exhaustive connectivity over the actual surface/underwater masks.
const cells=rows.join('').split('').map(c=>parseInt(c,16));
function visit(mask,seeds){
 const d=new Int32Array(640000).fill(-1),q=new Int32Array(640000);
 let size=0;
 function add(cell,layer,depth){
   const id=cell*4+layer;
   if((cells[cell]&mask&(1<<layer))&&d[id]<0){d[id]=depth;q[size++]=id;}
 }
 for(const [c,l] of seeds)add(c,l,0);
 for(let k=0;k<size;k++){
   const s=q[k],c=s>>2,l=s&3,x=c%400,y=Math.floor(c/400),depth=d[s]+1;
   for(let j=0;j<4;j++)add(c,j,depth);
   if(x>0)add(c-1,l,depth);if(x<399)add(c+1,l,depth);
   if(y>0)add(c-400,l,depth);if(y<399)add(c+400,l,depth);
 }
 return {size,d};
}
const [sx,sy]=STARTER_TOWN.spawns[0];
for(const mask of [3,0xF]){
 const count=cells.reduce((n,c)=>n+[0,1,2,3].filter(l=>(c&mask&(1<<l))!==0).length,0);
 assert.equal(visit(mask,[[sy*400+sx,0]]).size,count);
}
const locked=cells.flatMap((c,i)=>(c&4)?[[i,0]]:[]);
const {d}=visit(3,locked);
for(const [x,y] of STARTER_TOWN.spawns){
 const distance=d[(y*400+x)*4]*25;
 assert(distance>=0&&distance<=10000,'Locked dive access too distant from starter spawn');
}
assert.equal(cells.filter(c=>(c&3)!==0).length,160000);
console.log('All free and unlocked terrain states connected; coastal dive practice reachable; 100% of world open to surface travel.');
