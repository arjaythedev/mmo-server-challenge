import {shoreRun} from './line-motion.js';
import {surface} from './grounds.js';
// Ternhaven: one mainland, twelve internal sectors, two eastern quays.
// Coordinates agree with tools/map.py and server harbor.rs.
import {centralSlip} from './central-islands.js';
import rocks from './ocean-rocks.json' with {type:'json'};
import town from './starter-town.json' with {type:'json'};
import depths from './depths.json' with {type:'json'};
export const STARTER_TOWN=town;
export const STARTER_SETTLEMENTS=town.settlements;
export const STARTER_DOCKS=town.docks;
export const STARTER_SHORE_FISHING=town.shoreFishing;
const shoreFishingCells=new Map(STARTER_SHORE_FISHING.map(s=>[s[1]*400+s[0],s]));
export const COAST_ACCESS=town.coastAccess;
const coastAccessCells=new Map(COAST_ACCESS.map(s=>[s[1]*400+s[0],s]));
export function coastalFishingAt(x,y,layer){
 if(!Number.isFinite(x)||!Number.isFinite(y)||x<0||y<0||x>10000||y>10000)return null;
 const row=Math.min(399,Math.floor(Math.fround(Math.fround(y)/25)));
 const col=Math.min(399,Math.floor(Math.fround(Math.fround(x)/25)));
 const s=coastAccessCells.get(row*400+col);
 return s?.[4]===layer?s:null;
}
export function shoreFishingAt(x,y){
 if(!Number.isFinite(x)||!Number.isFinite(y)||x<0||y<0||x>=10000||y>=10000)return null;
 return shoreFishingCells.get(Math.floor(y/25)*400+Math.floor(x/25))??null;
}
export const starterFishingAt=(x,y)=>fishingPier(x,y)||shoreFishingAt(x,y)!==null||coastalFishingAt(x,y,0)!==null;
// Visual target lies two cells out to sea; cast timing remains authoritative.
export function aimShorePose(pose,x,y,layer=0){
 const old=layer===0?shoreFishingAt(x,y):null;
 const s=pose&&(old||coastalFishingAt(x,y,layer));if(!s)return pose;
 const [a,b,u,v]=s,n=old?2:1,dx=((a+n*u+.5)*25-x)*1.28,dy=((b+n*v+.5)*25-y)*1.28;
 if(pose.cast){const t=pose.extension;return {...pose,facing:u<0?-1:1,dx:12*u*(1-t)+dx*t,dy:12*v*(1-t)+dy*t-24*Math.sin(Math.PI*t),angle:u<0?Math.PI-pose.angle:pose.angle};}
 if(pose.length)return shoreRun(pose,dx,dy,u,v);
 const wiggle=Math.sin((pose.phase??0)/320)*3;
 return {...pose,dx:dx-v*wiggle,dy:dy+u*wiggle,hookOffset:0};
}
const forestCells=new Set(town.forest.map(([x,y])=>y*400+x));
export const forestCell=(x,y)=>x>=0&&x<400&&y>=0&&y<400&&forestCells.has(y*400+x);
const cellKey=(x,y)=>y*400+x;
const townRoads=new Set(town.roads.map(([x,y])=>cellKey(x,y))),townProps=new Map(town.props.map(p=>[cellKey(p[0],p[1]),p]));
export const starterProp=(x,y)=>x>=0&&x<400&&y>=0&&y<400?townProps.get(cellKey(x,y))??null:null;
export const starterBlocked=(x,y)=>forestCell(x,y)||['home','cottage','tree','well','stall'].includes(starterProp(x,y)?.[2]);
export const cellCenter=([x,y])=>({x:(x+.5)*25,y:(y+.5)*25});
export const STARTER_HEAD=cellCenter(town.head),STARTER_MARKET=cellCenter(town.market),STARTER_CAPTAIN=cellCenter(town.captain),STARTER_FISHING=cellCenter([388,town.fishingRow]);
export const STARTER_BOARDING=cellCenter([392,town.ferryRow+1]);
const STARTER_FISHING_TARGETS=[...STARTER_DOCKS.filter(d=>d.fish).map(d=>({...cellCenter([d.start+1,d.row]),name:'Fishing pier'})),...COAST_ACCESS.filter(s=>s[4]===0).map(s=>({...cellCenter(s),name:'Shore fishing'}))];
const STARTER_BOARDING_TARGETS=COAST_ACCESS.filter(s=>s[4]===0).map(s=>({...cellCenter(s),name:'Launch your skiff'}));
export const starterDockAtRow=y=>STARTER_DOCKS.find(d=>d.row===y);
export function nearestStarterService(x,y,kind){
 const list=kind==='boarding'?STARTER_BOARDING_TARGETS:kind==='fishing'?STARTER_FISHING_TARGETS:STARTER_SETTLEMENTS.map(s=>({...cellCenter(s[kind]),name:s.name}));
 return list.reduce((a,b)=>(b.x-x)**2+(b.y-y)**2<(a.x-x)**2+(a.y-y)**2?b:a);
}
const rockCells=new Set(rocks.map(([x,y])=>y*400+x));
export const oceanRock=(x,y)=>x>=0&&x<400&&y>=0&&y<400&&rockCells.has(y*400+x);
export const ISLAND_NAME="Ternhaven";
export const DISTRICT_COLS=[330,355,380],DISTRICT_ROWS=[305,330,355,380];
export const STARTER_SECTORS=DISTRICT_ROWS.flatMap((_,iy)=>DISTRICT_COLS.map((_,ix)=>[ix,iy]));
export const HARBOR_SECTORS=[[2,0],[2,1]];
export const FERRY_FARE=25;
export const starterSector=(ix,iy)=>Number.isInteger(ix)&&Number.isInteger(iy)&&ix>=0&&ix<3&&iy>=0&&iy<4;
export const districtCenter=(ix,iy)=>({cx:DISTRICT_COLS[ix],cy:DISTRICT_ROWS[iy],x:(DISTRICT_COLS[ix]+.5)*25,y:(DISTRICT_ROWS[iy]+.5)*25,ix,iy,coastal:ix===2,id:iy*3+ix});
export function districtCell(x,y){
  const ix=Math.floor((x-318)/25),iy=Math.floor((y-293)/25);
  return starterSector(ix,iy)?districtCenter(ix,iy):null;
}
export const districtAt=(x,y)=>districtCell(Math.floor(x/25),Math.floor(y/25));
// Natural mainland outline, broad western beaches and a mountainous ridge.
export const ISLAND_BOUNDS={left:252,right:395,top:244,bottom:398};
export const COAST_PROFILE=[[244,322,328],[249,308,344],[257,294,353],[265,283,369],[275,276,379],[285,263,386],[295,260,393],[306,267,394],[317,278,391],[327,283,394],[337,274,392],[347,260,394],[357,254,393],[367,266,394],[377,283,394],[386,299,392],[392,309,390],[395,323,383],[398,341,364]];
export const RIDGE_PEAKS=[[296,279,12,15],[292,300,12,16],[305,321,11,16],[294,344,13,16],[283,358,11,12]];
export const ABYSS_CELL={x:depths.center[0],y:depths.center[1],radius:depths.radius};
export const ABYSS_CENTER={x:ABYSS_CELL.x*25,y:ABYSS_CELL.y*25};
export const ABYSS_NAME="The Leviathan Trench";
const coastRows=Array.from({length:400},(_,y)=>{
  if(y<COAST_PROFILE[0][0]||y>COAST_PROFILE.at(-1)[0])return null;
  let i=0;while(i<COAST_PROFILE.length-2&&y>COAST_PROFILE[i+1][0])i++;
  const [a,l,r]=COAST_PROFILE[i],[b,L,R]=COAST_PROFILE[i+1],dy=y-a,span=b-a;
  return [Math.floor((l*(span-dy)+L*dy)/span),Math.floor((r*(span-dy)+R*dy)/span)];
});
export function mainland(x,y){
  const bounds=coastRows[y];
  return !!bounds&&x>=bounds[0]&&x<=bounds[1]&&!STARTER_DOCKS.some(d=>x>=d.start&&Math.abs(y-d.row)<=2);
}
export const abyssCell=(x,y)=>(x-ABYSS_CELL.x)**2+(y-ABYSS_CELL.y)**2<=ABYSS_CELL.radius**2;
export function ridgeHeight(){return 0;}
export const mountainCell=(x,y)=>ridgeHeight(x,y)>=10;
// A small static cache of distance to the true shoreline, in terrain cells.
const beachCache=new Uint8Array(160000);
export function shoreDistance(x,y){
  if(!mainland(x,y))return 0;
  const k=y*400+x,prev=beachCache[k];
  if(prev)return prev;
  for(let r=1;r<=6;r++)for(let i=-r;i<=r;i++){
    if(!mainland(x+i,y-r)||!mainland(x+i,y+r)||!mainland(x-r,y+i)||!mainland(x+r,y+i)){
      beachCache[k]=r;return r;
    }
  }
  beachCache[k]=7;return 7;
}
export function beachBand(x,y){
  if(!mainland(x,y)||ridgeHeight(x,y)>=3)return 0;
  const d=shoreDistance(x,y);
  return districtCell(x,y)?(d===1?1:0):d<=5?d:0;
}
export function palmCell(x,y){
  if(districtCell(x,y)||!mainland(x,y)||ridgeHeight(x,y)>=3||x%3!==1||y%3!==1||arterialRoad(x,y)||starterProp(x,y)||forestCell(x,y))return false;
  const d=shoreDistance(x,y);
  return d>=2&&d<=6&&(x*31+y*17)%7<5;
}
export function pierPart(x,y){
  const d=starterDockAtRow(y);
  if(d&&x>=d.start&&x<=d.end)return "pier";
  if(y===town.ferryRow-1&&x>=389&&x<=391)return "ferry";
  if(STARTER_DOCKS.some(d=>x===d.end&&y===d.row+1))return "slip";
  return null;
}
export const isSlipCell=(x,y)=>pierPart(x,y)==="slip"||centralSlip(x,y);
// Traversal overlap does not turn a beach or wooden pier into a new
// painted water slip. Preserve the authored terrain raster for art/chart.
export function visualTerrainMask(m,x,y){
 switch(surface(x,y)){
   case 'L':case 'D':return 1;
   case 'C':case 'd':return 8;
   case 'S':return 3;
   case 's':return 10;
   case 'V':return 6;
   case undefined:return 0;
   default:return 2;
 }
}
export const starterAt=(x,y)=>{if(!Number.isFinite(x)||!Number.isFinite(y))return false;const c=Math.floor(x/25),r=Math.floor(y/25);return mainland(c,r)||pierPart(c,r)!==null;};
export const fishingPier=(x,y)=>STARTER_DOCKS.some(d=>d.fish&&x>=d.start*25&&x<(d.end+1)*25&&y>=d.row*25&&y<(d.row+1)*25);
const nearCell=(x,y,p,r)=>{const c=cellCenter(p);return Math.hypot(x-c.x,y-c.y)<=r;};
// Return the stable local settlement ID, not the shared regional ID.
export function starterVillageAt(x,y,layer,kind='market'){
 if(layer!==0||!['head','market'].includes(kind))return null;
 const radius=kind==='head'?44:39,i=STARTER_SETTLEMENTS.findIndex(s=>nearCell(x,y,s[kind],radius));
 if(i>=0)return i;
 return kind==='market'&&town.extraMarkets.some(p=>nearCell(x,y,p,radius))?0:null;
}
export const starterHeadAt=(x,y,layer)=>starterVillageAt(x,y,layer,'head')!==null;
export const starterCaptainAt=(x,y,layer)=>layer===0&&STARTER_SETTLEMENTS.some(s=>nearCell(x,y,s.captain,26));
export const starterMarketAt=(x,y,layer)=>starterVillageAt(x,y,layer,'market')!==null;
export const arterialRoad=(x,y)=>x>=0&&x<400&&y>=0&&y<400&&townRoads.has(cellKey(x,y));
export function nearestDistrict(x,y){
  const ix=DISTRICT_COLS.reduce((best,c,i)=>Math.abs(x-(c+.5)*25)<Math.abs(x-(DISTRICT_COLS[best]+.5)*25)?i:best,0);
  const iy=DISTRICT_ROWS.reduce((best,c,i)=>Math.abs(y-(c+.5)*25)<Math.abs(y-(DISTRICT_ROWS[best]+.5)*25)?i:best,0);
  return districtCenter(ix,iy);
}
export const nearestHarbor=()=>districtCenter(2,1);
