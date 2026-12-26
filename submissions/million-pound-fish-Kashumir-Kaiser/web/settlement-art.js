// Residential infill uses a separate visual layer. Every lot faces an
// existing street. Its frontage stays open for anglers and the local crew.
import {civicYard} from './civic-art.js';
import {STARTER_TOWN,starterProp,mainland,pierPart,beachBand} from './world-layout.js';
import {CENTRAL_ISLANDS,centralCell,centralBeach,centralShop} from './central-islands.js';
const key=(x,y)=>y*400+x;
const starterBlocks=[
 // Northgrove cottages and harbour lane
 [277,337,339,340,342,344,349,353,359,367,371,372,375,377],
 [269,345,349,350,354,357,361,365],
 [280,337,339,342,346,348,351,353,360,361],
 // Ternhaven high street, orchard, town green and both quays
 [294,370,372,376,378],[304,338,340,342,344,346,350,353,357,360,361,364,366,368,373,379,381],
 [307,338,340,341,345,349,352,355,358,360,361,364,367,370,371,375,380,384],
 [312,366,369,372,376,379,385],[320,336,339,342,343,346,350,355,357,360,362,366,370,374,378,379],
 [323,337,339,342,347,350,355,359,362,363,366,369,370,373,375,378,380],
 [329,345,350,379,381,383,385],[332,345,348,351,383,386],
 // Garden hamlet and Southshore
 [345,338,339,342,346,347,350,351],[348,337,339,342,345,349,352],
 [359,354,358,361,363,366,370,371],[368,354,357,359,361,365,370,374,377,379,380,383,385],
 [371,354,356,362,365,368,379,381,383,385],[377,355,357,360,362,366,369],
 [380,355,358,361,365,366,369]
];
// Row of homes and boathouses along the cross-island lanes. Skip lots
// already used by a specialist, market, school feature or public square.
const schoolBlocks=[
 [-9,-5,-3,2,4,6],[-7,-5,-2,2,5,6,9,11],[-5,-8,-5,-2,1,5,7,10,12,14],
 [-4,-11,-9,-7,-5,-2,0,2,6,8,10,13],
 [-3,-13,-11,-10,-8,-6,-5,5,7,9,11,13,15],
 [-1,-14,-12,-9,-6,-4,5,8,9,12,14,16,17,19,20],
 [2,-14,-12,-11,-9,-7,-5,6,8,10,12,15,17,19],
 [4,-12,-9,-6,-4,-1,1,4,6,8,10,12],[6,-8,-6,-4,-1,2,4,6,9],
 [8,-9,-6,-3,0,3,6,8],[10,-12,-8,-6,-3,-1,3,5,9,10],[12,-7,-5,1,6,8]
];
export function createNeighborhoods(mask,rural,roots){
 const buildings=new Map(),walks=new Map(),reserved=new Set();
 const protect=(x,y)=>reserved.add(key(x,y));
 for(const [x,y] of [...STARTER_TOWN.spawns,...STARTER_TOWN.actors.flatMap(actor=>actor.path)])protect(x,y);
 for(const [x,y] of STARTER_TOWN.coastAccess)protect(x,y);
 for(const [x,y] of STARTER_TOWN.shoreFishing)protect(x,y);
 const occupied=(x,y)=>roots.has(key(x,y))||reserved.has(key(x,y))||walks.has(key(x,y))||buildings.has(key(x,y));
 function vacant(x,y,island){
  if(occupied(x,y)||civicYard(x,y))return false;
  if(island){
   const cell=centralCell(x,y);
   return cell?.island===island&&cell.kind==='land'&&!cell.plaza&&mask(x,y)===8&&centralBeach(x,y)!==1;
  }
  return mainland(x,y)&&mask(x,y)===1&&!starterProp(x,y)&&!pierPart(x,y)&&beachBand(x,y)!==1&&
   !rural.marketAt(x,y)&&!rural.pathAt(x,y)&&!rural.plotAt(x,y);
 }
 function street(x,y,island){
  if(island)return centralCell(x,y)?.kind==='road';
  return !!(rural.pathAt(x,y)||rural.marketAt(x,y));
 }
 function house(x,y,island=null){
  if(!vacant(x,y,island))return;
  // The merchant's marquee needs a clear sightline from the central
  // square. Leave space for workshop roofs and named residences too.
  if(island&&(centralCell(x,y-1)?.kind==='home'||centralCell(x,y+1)?.kind==='home'||
     Math.abs(x-island.cx-6)<=1&&Math.abs(y-island.cy+3)<=1))return;
  // Front doors at the south edge. A cropped stone alley joins the
  // road for the far side of a block; it never leads across a field.
  for(const [dx,dy] of [[0,1],[-1,0],[1,0],[0,2],[-2,0],[2,0],[0,-2]]){
   if(!street(x+dx,y+dy,island))continue;
   const two=Math.abs(dx+dy)===2;
   if(two&&!vacant(x+dx/2,y+dy/2,island))continue;
   if(two)walks.set(key(x+dx/2,y+dy/2),{dx,dy});
   buildings.set(key(x,y),{x,y,island,dx,dy});
   return;
  }
 }
 for(const [y,...xs] of starterBlocks)for(const x of xs)house(x,y);
 // North-south connectors through the market gardens and ferry quarter.
 for(const [x,...ys] of [
  [335,279,281,284,288,292,297,299,302,309,313,318,324,328,332,334,340,342,344],
  [344,271,274,276],[353,323,325,327,332,334,337,340,344,349,352,354,357,361,365,372,375],
  [365,297,299,301,303,308,310,315,317],[375,297,299,300,302],
  [382,296,298,301,303,307,310,312,315,317,319,323,325,327,329],
  [373,362,364,366]
 ])for(const y of ys)for(const side of [-1,1])house(x+side,y);
 for(const i of CENTRAL_ISLANDS)for(const [dy,...xs] of schoolBlocks)for(const dx of xs)house(i.cx+dx,i.cy+dy,i);
 return {buildings,buildingAt:(x,y)=>buildings.get(key(x,y)),walkAt:(x,y)=>walks.get(key(x,y)),vacant,street};
}

// Short paths of flat stepping stones distinguish residential yards from
// the cart roads. The ground pass is clipped to the lot's own tile.
export function paintResidentialLot(g,sx,sy,lot,walk,seed){
 const r=(x,y,w,h,c)=>{g.fillStyle=c;g.fillRect(sx+x,sy+y,w,h);};
 if(lot){
  r(3,22,26,7,'#65412655');r(6,29,20,2,'#67412642');
  r(10,28,12,4,'#c3986c');r(12,29,8,2,'#ffe0a0');
  return;
 }
 for(let i=0;i<4;i++){
  const u=2+i*7,v=(seed>>>i)%4+11,x=walk.dx?u:v,y=walk.dx?v:u;
  r(x+1,y+3,6,3,'#87664a80');r(x,y,6,4,'#d7b47d');
  r(x+1,y,4,1,'#f8d59e');r(x+4,y+2,3,2,'#bc985c');
 }
}

// The guild island has other trading buildings in its layout. Reserve
// the fish-and-awning sign for the counter where an angler can trade.
export function schoolHouseRole(x,y,cell){
 if(cell.job!==0)return cell.job;
 const shop=centralShop(cell.island);
 return x===Math.floor(shop.x/25)&&y===Math.floor(shop.y/25)-1?0:7;
}

// Keep the doorway centered on its original tile. Shared walls leave no
// room for overhang. Standalone eaves can extend into the adjacent yard.
export function houseFrame(x,y,school,buildings){
 const built=(a,b)=>buildings?.has(key(a,b))||(school?centralCell(a,b)?.kind==='home':['home','cottage'].includes(starterProp(a,b)?.[2]));
 const attached=built(x-1,y)||built(x+1,y),stacked=built(x,y-1);
 const w=attached?32:school?42:38;
 const h=school?(stacked?46:56):(stacked?36:42);
 const foot=Math.round(h*(school?43/48:29/30));
 return {w,h,foot};
}
