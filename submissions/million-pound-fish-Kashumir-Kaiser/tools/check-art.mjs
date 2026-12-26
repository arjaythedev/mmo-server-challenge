import {coastSample} from '../web/shoreline-art.js';
import {visualTerrainMask} from '../web/world-layout.js';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createWorldArt, CAST_MS} from '../web/art.js';
import {fishFamily,SPECIES} from '../web/fish-visuals.js';
import {createDeepArt,lakeDepth,lakeDepthName} from '../web/deep-art.js';
import {PRACTICE_REEF} from '../web/depth-ecology.js';
import {landingDuration} from '../web/boss-art.js';
import {DAY_MS,islandIdentity,coastalLight,depthOrder,createCoastalArt,gullPose,GULL_COUNT,waveMotion,ellipseRuns} from '../web/coastal-art.js';
import {createSceneryIndex,visibleScenery} from '../web/scenery-index.js';
import {paintSeaTexture,OFFSHORE_FLOCK,offshoreBird,visibleOffshoreBirds} from '../web/ocean-art.js';
import {hatStyles,equipmentLook,visualIndex,idleFrame,recordLayer,transitionPose,transitionDuration,createFootprints,paintGear} from '../web/character-art.js';
import {paintIcons} from '../web/hud.js';
import {paintConnectedPond,paintGroundPatch,paintPlazaApproach} from '../web/school-art.js';
import {cottageLook,paintCottage} from '../web/village-fill.js';
import {civicFrame,paintHall,paintBanner,createSigns,paintCourt,paintSchoolCourt,courtAt} from '../web/civic-art.js';
import {LANDMARK_WIDTH,LANDMARK_HEIGHT,LANDMARK_FOOT,LANDMARK_X,LANDMARK_Y,paintLandmark,paintLandmarkLights} from '../web/landmark-art.js';
import {FOREST_W,FOREST_H,paintForestTree,paintGardenTree} from '../web/forest-art.js';
import {createVillageGroundPlan,paintVerge,paintVillageRoad,paintVillageGrass,paintVillagePlot,paintVillageDoorstep,pathDistance,villageGreen,villagePlace,paintMarketGround} from '../web/village-ground.js';
import {coastalThemes} from '../web/coastal-art.js';
import {createDomesticPlan,domesticPose,domesticItems,paintDomesticAnimal,paintDomesticFixture} from '../web/domestic-art.js';
import {createWildlifePlan,wildPose,visibleWildlife,paintWildlife} from '../web/wildlife-art.js';
import {paintDeck,paintPierRamp,paintQuayDetail} from '../web/quay-art.js';
import {paintResidentialLot,houseFrame,schoolHouseRole} from '../web/settlement-art.js';
import {createVegetationPlan,vegetationDensity,paintUnderstory,createForestCover,paintWildGround} from '../web/vegetation-art.js';
import {compileTownSchedules,townActivityPose,paintTownActivity} from '../web/town-activity.js';
import {createAmbientPlan,ambientVisible,paintAmbient,windAt,windFrame,paintFlag,drawWindTree} from '../web/ambient-art.js';
import {CENTRAL_ISLANDS,centralCell,centralBounds,centralBeach,centralPort,centralCenter} from '../web/central-islands.js';
import {masterHomeAt} from '../web/masters.js';
import {sunProjection,projectedPolygons,createShadowPlan,rasterizeShadowChunk,paintShadowChunk,paintActorShadow} from '../web/shadow-art.js';
import {WEATHER_MODES,weatherAt,lightningAt,paintWeather,paintRainImpact} from '../web/weather-art.js';
import {reflectionWater,waterRectangles,withWaterClip,reflectionMotion,reflectionStrength,reflectSprite,createReflectionPlan,paintStaticReflection,paintWaterGlint,paintMinnows} from '../web/reflection-art.js';
import {seaReflectionBands} from '../web/landform-art.js';
import {paintProjectedFormation,paintSubmergedShelf,paintSlope,formationRelief} from '../web/landform-art.js';
import {paintPalm,paintBeach,beachTransition,paintDepthBands,paintTrenchSurface,trenchSurfaceColors} from '../web/island-art.js';
import {STARTER_SECTORS,HARBOR_SECTORS,districtCenter,DISTRICT_COLS,DISTRICT_ROWS,mainland,isSlipCell,arterialRoad,ABYSS_CELL,ABYSS_CENTER,palmCell,beachBand,ridgeHeight,STARTER_TOWN,cellCenter,ISLAND_BOUNDS,oceanRock,pierPart} from '../web/world-layout.js';
let canvases=0, draws=0, maskReads=0, shoreCanvases=0, shoreWrites=0, shoreBlits=0;
const coastPixels=new Array(512*1024).fill(null);
const atlasRects=[],boardBlits=[],gullPaints=[];let atlasOrigin=[0,0],boardSource=null;
const noop=()=>{};
const finite=(...args)=>assert(args.every(Number.isFinite));
const fake=(isShore=false,isAtlas=false)=>({clearRect:finite,save:noop,restore:noop,rotate:finite,scale:finite,translate(...args){finite(...args);if(isAtlas)atlasOrigin=args;},beginPath:noop,closePath:noop,fill:noop,rect:finite,clip:noop,fillRect(...a){finite(...a);if(isAtlas)atlasRects.push([atlasOrigin[0],atlasOrigin[1],...a]);if(isShore){shoreWrites++;const [x,y,w,h]=a;for(let v=Math.max(0,y);v<Math.min(1024,y+h);v++)for(let u=Math.max(0,x);u<Math.min(512,x+w);u++)coastPixels[v*512+u]=this.fillStyle;}},moveTo:finite,lineTo:finite,quadraticCurveTo:finite,stroke:noop,fillText(s,x,y){finite(x,y);},drawImage(...a){finite(...a.slice(1));draws++;if(a[0]?.width===512&&a[0]?.height===1280&&a[3]===28&&a[4]===24)gullPaints.push(a.slice(5));if(a[0]?.width===512&&a[0]?.height===1024)shoreBlits++;if(boardSource&&a[0]?.width===512&&a[1]===boardSource.x&&a[2]===boardSource.y&&a[3]===32&&a[4]===32)boardBlits.push(a.slice(5));}});
globalThis.document={createElement(type){assert.equal(type,'canvas');canvases++;const c={getContext(){if(c.width===512&&c.height===1024){shoreCanvases++;return fake(true);}return fake(false,c.width===512&&c.height===1280);}};return c}};
const terrain=readFileSync(new URL('../terrain.txt',import.meta.url),'utf8').trim().split(/\r?\n/).slice(2);
const mask=(x,y)=>{maskReads++;assert(x>=0&&x<400&&y>=0&&y<400);return visualTerrainMask(parseInt(terrain[y][x],16),x,y);};
const village=JSON.parse(readFileSync(new URL('../web/village.json',import.meta.url),'utf8'));
for(const [x,y,kind] of STARTER_TOWN.props){
 if(kind==='lamp'){assert.equal(mask(x,y),1);assert(!arterialRoad(x,y));assert([[1,0],[-1,0],[0,1],[0,-1]].some(([dx,dy])=>arterialRoad(x+dx,y+dy)));}
 if(kind==='home'||kind==='cottage'){assert.equal(mask(x,y),1);assert(arterialRoad(x,y+1));}
}
const iconPixels={pack:[],crew:[],"skill-tree":[]};
paintIcons(id=>({querySelector:()=>({getContext:()=>({fillRect(x,y,w,h){iconPixels[id].push([x,y,w,h]);}})})}));
const crew=iconPixels.crew;const xs=crew.map(v=>v[0]),ys=crew.map(v=>v[1]);
assert.equal(Math.min(...xs)+Math.max(...xs),11);assert.equal(Math.min(...ys)+Math.max(...ys),11);
assert(crew.every(([x,y,w,h])=>x>=0&&x<12&&y>=0&&y<12&&w===1&&h===1));
console.log('Roadside lamp verges and centered party icon verified.');

// Ground material regressions: inspect the actual 32x32 paint helpers.
function groundRaster(paint){
 const pixels=new Array(1024).fill(null);
 paint((x,y,w,h,color)=>{
  assert([x,y,w,h].every(Number.isInteger));
  assert(x>=0&&y>=0&&w>0&&h>0&&x+w<=32&&y+h<=32,'Ground decal escaped its cell');
  for(let v=y;v<y+h;v++)for(let u=x;u<x+w;u++)pixels[v*32+u]=color;
 });
 return pixels;
}
// Verify several actual cliff faces across a connected, multi-cell mountain.
const solid=(x,y)=>((x-6)**2/23+(y-7)**2/35<1)||((x-10)**2/9+(y-4)**2/12<1);
const landform=(x,y,kind='cliff',occupied=solid)=>groundRaster(r=>paintProjectedFormation({set fillStyle(c){this.color=c;},fillRect(u,v,w,h){r(u,v,w,h,this.color);}},0,0,x,y,occupied,kind));
const capColors=new Set(['#a5a28a','#b7b29a','#c8c0a7','#dad0b6']);
const wallColors=new Set(['#4d5149','#626253','#797565','#908976','#ada38d']);
const summary=formationRelief(6,7,solid,'cliff');
assert(summary.height>=summary.step*4,'A mountain must have several elevation tiers');
assert.deepEqual(summary,formationRelief(7,7,solid,'cliff'),'Connected cells share one elevation field');
const column=[];
let caps=0,walls=0;
for(let y=0;y<15;y++)for(let x=0;x<13;x++)if(solid(x,y)){
 const p=landform(x,y);
 caps+=p.filter(c=>capColors.has(c)).length;walls+=p.filter(c=>wallColors.has(c)).length;
 if(x===6)for(let row=0;row<32;row++)column.push(p[row*32+16]);
}
assert(caps>1024&&walls>1024,'Distinct top and vertical surfaces');
let faces=0,wasFace=false;
for(const c of column){const face=wallColors.has(c);if(face&&!wasFace)faces++;wasFace=face;}
assert(faces>=3,'Several separately exposed cliff faces along a north-south cut');
const reliefRock=(x,y)=>(x===1&&y>=1&&y<=3)||(y===2&&x>=0&&x<=3)||(x===2&&y===3);
const seaRelief=formationRelief(1,2,reliefRock,'sea');
assert(seaRelief.height>=seaRelief.step*2,'Sea rocks need smaller raised tiers');
const single=(x,y)=>x===0&&y===0;
const reef=groundRaster(r=>paintSubmergedShelf({set fillStyle(c){this.color=c;},fillRect(u,v,w,h){r(u,v,w,h,this.color);}},0,0,0,0,single));
assert.equal(reef[0],null,'Rounded submerged shelf leaves open water in corner');
assert(reef[16*32+16],'Shelf must have a visible interior');
const reefBlob=(x,y)=>((x-10)**2+(y-10)**2<=4);
const reefColors=new Map();
for(let y=8;y<=12;y++)for(let x=8;x<=12;x++)if(reefBlob(x,y)){
 const raster=groundRaster(r=>paintSubmergedShelf({set fillStyle(c){this.color=c;},fillRect(u,v,w,h){r(u,v,w,h,this.color);}},0,0,x,y,reefBlob));
 for(const c of raster)if(c)reefColors.set(c,(reefColors.get(c)||0)+1);
}
assert(reefColors.size>=8,'Reef needs solid cap and face colors');
assert(!reefColors.has('#8bb5a4'),'Reef must not have luminous contour outlines');
assert((reefColors.get('#649991')||0)+(reefColors.get('#77a79b')||0)>300,'Reef needs filled stone surfaces');

// Actual materials must respond to slope direction and interpolate at tile seams.
const materialRaster=paint=>groundRaster(r=>paint({set fillStyle(c){this.color=c;},fillRect(u,v,w,h){r(u,v,w,h,this.color);}}));
const brightness=c=>parseInt(c.slice(1,3),16)+parseInt(c.slice(3,5),16)+parseInt(c.slice(5,7),16);
const slopeUp=materialRaster(g=>paintSlope(g,0,0,5,5,5,(x,y)=>Math.max(0,Math.min(12,y)),0));
const slopeDown=materialRaster(g=>paintSlope(g,0,0,5,5,5,(x,y)=>Math.max(0,Math.min(12,10-y)),0));
assert(slopeUp.every(Boolean)&&slopeDown.every(Boolean));
assert(brightness(slopeUp[16*32+16])>brightness(slopeDown[16*32+16]),'Hillside lighting must depend on its facing direction');
const sandBand=(x,y)=>x<=0?4:x===1?5:0;
const beachRaster=x=>materialRaster(g=>paintBeach(g,0,0,x,0,19,sandBand(x,0),sandBand,()=>true,'#90a36a',5));
const sand=beachRaster(0),verge=beachRaster(1),grass=beachRaster(2);
assert(sand.every(Boolean)&&verge.every(Boolean)&&grass.every(Boolean));
assert(Math.abs(brightness(sand[16*32+31])-brightness(verge[16*32]))<20,'Sand material seam');
assert(Math.abs(brightness(verge[16*32+31])-brightness(grass[16*32]))<20,'Grass material seam');
assert(beachTransition(2,0,sandBand),'Adjacent grass needs the beach transition');

const connectedPond=(x,y)=>y===0&&(x===0||x===1);
const pondLeft=groundRaster(r=>paintConnectedPond(r,0,0,1,connectedPond,'stone'));
const pondRight=groundRaster(r=>paintConnectedPond(r,1,0,1,connectedPond,'stone'));
assert(pondLeft.every(Boolean)&&pondRight.every(Boolean));
for(let y=6;y<26;y++){
 assert.notEqual(pondLeft[y*32+31],'stone');
 assert.notEqual(pondRight[y*32],'stone');
 assert.equal(pondLeft[y*32],'stone');
 assert.equal(pondRight[y*32+31],'stone');
}
for(let seed=0;seed<150;seed++)for(const [rx,ry] of [[7,3],[11,5],[14,6],[15,7],[9,4]]){
 const p=groundRaster(r=>paintGroundPatch(r,16,25,rx,ry,['edge','soil','detail'],Math.imul(seed,16777619)>>>0));
 assert(p.includes('soil'));
}
for(const side of ['n','s','w','e']){
 const p=groundRaster(r=>paintPlazaApproach(r,side,{edge:'edge',path:'path',stone:'stone'}));
 const edge=Array.from({length:32},(_,k)=>p[side==='n'?k:side==='s'?31*32+k:side==='w'?k*32:k*32+31]);
 assert(edge.slice(8,24).every(Boolean));
 assert.equal(edge[8],'edge');assert.equal(edge[10],'path');assert.equal(edge[12],'stone');
}
console.log('Connected pond banks, bounded ground decals and school road entrance parity verified.');

// Residential profiles are structurally different, use the same plot and
// doorway, and are only decorated with their intended neighborhood props.
// Verify native-resolution silhouettes and root alignment.
{
 function rasterSprite(w,h,draw){
  const pixels=new Uint8Array(w*h);
  const rect=(x,y,W,H,c)=>{
   assert([x,y,W,H].every(Number.isInteger)&&W>0&&H>0&&x>=0&&y>=0&&x+W<=w&&y+H<=h,'Sprite escaped atlas rectangle');
   for(let v=y;v<y+H;v++)for(let u=x;u<x+W;u++)pixels[v*w+u]=1;
  };
  const poly=(points,c)=>{
   for(let y=Math.min(...points.map(p=>p[1]));y<Math.max(...points.map(p=>p[1]));y++){
    const xs=[];for(let i=0,j=points.length-1;i<points.length;j=i++){const a=points[j],b=points[i];if((a[1]>y+.5)!==(b[1]>y+.5))xs.push(a[0]+(y+.5-a[1])*(b[0]-a[0])/(b[1]-a[1]));}
    xs.sort((a,b)=>a-b);for(let i=0;i+1<xs.length;i+=2){const a=Math.ceil(xs[i]-.5),b=Math.ceil(xs[i+1]-.5);if(b>a)rect(a,y,b-a,1,c);}
   }
  };draw(rect,poly);return pixels;
 }
 const halls=new Set();
 for(let t=0;t<3;t++){
  const a=rasterSprite(108,96,(r,p)=>paintHall(r,p,t));
  assert(a[90*108+54]&&a[1*108+54],'The entry and tower must share a centerline');
  halls.add(a.join(''));
 }
 assert.equal(halls.size,3);
 for(let t=0;t<4;t++)rasterSprite(14,30,r=>paintBanner(r,t));
 const plaques=createSigns(rasterSprite);
 for(const label of ['TOWN HALL','RODS','FERRY','MARKET','INN','SCHOOL','FORGE','WORKSHOP','SHIPYARD','HERBS'])assert(plaques[label].some(Boolean));
 const landmarkShapes=new Set(),forestShapes=new Set();
 for(let j=0;j<7;j++)for(let t=0;t<3;t++){
  const a=rasterSprite(LANDMARK_WIDTH,LANDMARK_HEIGHT,(r,p)=>paintLandmark(r,p,j,t));
  assert(a[46*LANDMARK_WIDTH+20]);landmarkShapes.add(a.join(''));
 }
 assert(landmarkShapes.size>=6);
 for(let v=0;v<3;v++)for(let f=0;f<3;f++){
  const a=rasterSprite(FOREST_W,FOREST_H,(r,p)=>paintForestTree(r,p,v,f));
  assert(a[50*FOREST_W+20]);forestShapes.add(a.join(''));
 }
 assert(forestShapes.size>=8);
 // The wind moves the crown, but the ground and shadow anchors stay fixed.
 const palmShapes=new Set();
 for(let f=0;f<3;f++){
  const palm=rasterSprite(32,44,(r,p)=>paintPalm(r,p,f));
  assert(palm[42*32+16]);palmShapes.add(palm.join(''));
  for(let v=0;v<3;v++){
   const tree=rasterSprite(19,23,(r,p)=>paintGardenTree(r,p,v,f,0));
   assert(tree[21*19+9]);
  }
 }
 assert.equal(palmShapes.size,3);
 // No water pixels between planks or at the path-to-pier join.
 const ramp=rasterSprite(32,32,paintPierRamp);
 assert(ramp.slice(16*32+8,17*32).every(Boolean));
 for(let i=0;i<3;i++)for(const cap of [false,true]){
  const deck=rasterSprite(32,32,r=>paintDeck(r,i,cap));
  assert(deck.every(Boolean));
 }
 const roofIndex=createSceneryIndex([{kind:'home',x:240+LANDMARK_X,y:256+LANDMARK_Y,w:LANDMARK_WIDTH,h:LANDMARK_HEIGHT,foot:LANDMARK_FOOT}]);
 assert(visibleScenery(roofIndex,0,0,new Set(),0,-230,280,26).some(s=>s.body&&s.foot===55),'Tall roof must remain visible above its root chunk');
}
const cottageShapes=new Set();
for(let variant=0;variant<4;variant++){
 const cells=new Uint8Array(28*30);
 const r=(x,y,w,h,c)=>{assert([x,y,w,h].every(Number.isInteger)&&x>=0&&y>=0&&w>0&&h>0&&x+w<=28&&y+h<=30,'Cottage sprite bounds');for(let v=y;v<y+h;v++)for(let u=x;u<x+w;u++)cells[v*28+u]=1;};
 const p=(q,c)=>{for(let y=Math.min(...q.map(a=>a[1]));y<Math.max(...q.map(a=>a[1]));y++){const xs=[];for(let i=0,j=q.length-1;i<q.length;j=i++){const [a,b]=q[j],[d,e]=q[i];if((b>y+.5)!==(e>y+.5))xs.push(a+(y+.5-b)*(d-a)/(e-b));}xs.sort((a,b)=>a-b);for(let i=0;i+1<xs.length;i+=2){const a=Math.ceil(xs[i]-.5),b=Math.ceil(xs[i+1]-.5);if(b>a)r(a,y,b-a,1,c);}}};
 paintCottage(r,p,coastalThemes[0],variant);assert(cells[29*28+14]);cottageShapes.add([...cells].join(''));
}
assert.equal(cottageShapes.size,4);
const cottageDistricts=new Set();
for(const [x,y,kind,v] of STARTER_TOWN.props)if(kind==='cottage'){
 const look=cottageLook(x,y,123,v);assert(look.variant>=0&&look.variant<4);assert(look.theme>=0&&look.theme<4);cottageDistricts.add(look.district);
}
assert.equal(cottageDistricts.size,4,'All four neighborhoods must have actual cottages');
// Authored trees and decorative groves are indexed in every chunk they touch.
const rural=createVillageGroundPlan(STARTER_TOWN,mask,beachBand,ridgeHeight,pierPart);
const veg=createVegetationPlan(mask,rural),vegAgain=createVegetationPlan(mask,rural);
assert.deepEqual(veg.all,vegAgain.all,'Stable vegetation plan');
for(const [X,Y] of [[377,308],[356,278],[363,369]]){
 const frame=civicFrame(X,Y-1);
 assert(frame.label==='TOWN HALL'&&frame.w>96&&frame.foot===90);
 for(let x=X-3;x<=X+3;x++)for(let y=Y;y<Y+3;y++){
  assert(courtAt(x,y)&&!veg.buildingAt(x,y)&&!veg.at(x,y).length);
  groundRaster(r=>paintCourt({fillRect:r},0,0,x,y));
 }
}
for(const i of CENTRAL_ISLANDS){
 const x=i.cx-3,y=i.cy-7,f=civicFrame(x,y-1);
 assert(f.label==='SCHOOL'&&f.w>90&&f.h>96);
 for(let u=-1;u<=1;u++){
  assert(!veg.buildingAt(x+u,y),'Teacher frontage must remain open');
  for(let v=0;v<2;v++)groundRaster(r=>paintSchoolCourt({fillRect:r},0,0,x+u,y+v,i));
 }
}
assert(veg.all.length>100);
assert(veg.all.some(p=>p.kind==='palm'&&p.variant===1),'Palm clumps present');
assert(veg.all.filter(p=>p.forest).length>=STARTER_TOWN.forest.length*3);
for(const [x,y,v] of STARTER_TOWN.forest){
 assert(veg.at(x,y).some(t=>t.forest&&t.variant===v),'Authored forest tree missing');
}
assert(new Set(veg.all.filter(p=>p.forest).map(p=>p.variant)).size===3);
// Every additional home joins an actual lane, with an unoccupied
// stepping-stone approach for the farther lots. Keep fishing access,
// actor schedules, service entrances and the playable road network clear.
assert.deepEqual(veg.buildings,vegAgain.buildings,'Stable residential lots');
const publicCells=new Set([...STARTER_TOWN.spawns,...STARTER_TOWN.actors.flatMap(a=>a.path),
 ...STARTER_TOWN.coastAccess,...STARTER_TOWN.shoreFishing].map(([x,y])=>y*400+x));
const lots=[...veg.buildings.values()];
assert(lots.filter(l=>!l.island).length>=150);
for(const i of CENTRAL_ISLANDS){
 assert(lots.filter(l=>l.island===i).length>=24);
 const counters=i.plots.filter(([dx,dy])=>{
  const x=i.cx+dx,y=i.cy+dy;
  return schoolHouseRole(x,y,centralCell(x,y))===0;
 });
 assert.equal(counters.length,1,'Only the usable shop should have a trading sign');
 assert(veg.all.filter(p=>centralCell(p.cellX,p.cellY)?.island===i).length>=i.trees.length*3);
}
for(const p of veg.all){
 const x=p.cellX,y=p.cellY;
 assert(!rural.marketAt(x,y)&&!rural.plotAt(x,y)&&!rural.pathAt(x,y));
 assert(!veg.buildingAt(x,y)&&!veg.walkAt(x,y)&&!publicCells.has(y*400+x));
 if(p.kind==='schooltree')assert(['land','tree'].includes(centralCell(x,y)?.kind));
}
for(const lot of lots){
 const {x,y,island,dx,dy}=lot;
 const frame=houseFrame(x,y,!!island,veg.buildings);
 assert(frame.w>=32&&frame.h>=(island?46:36)&&frame.foot<frame.h);
 assert(frame.foot>=(island?41:35),'Roofs and doors should sit at full scale');
 if(veg.buildingAt(x-1,y)||veg.buildingAt(x+1,y))assert.equal(frame.w,32,'Shared eaves must not overlap');
 assert.equal(mask(x,y),island?8:1);
 assert(!veg.walkAt(x,y)&&!publicCells.has(y*400+x));
 assert(!rural.marketAt(x,y)&&!rural.plotAt(x,y)&&!rural.pathAt(x,y)&&!pierPart(x,y));
 if(island){
  assert.equal(centralCell(x,y)?.kind,'land');
  assert.equal(centralCell(x+dx,y+dy)?.kind,'road');
 }else{
  assert(rural.marketAt(x+dx,y+dy)||rural.pathAt(x+dx,y+dy));
  assert(!STARTER_TOWN.props.some(([u,v])=>u===x&&v===y));
 }
 groundRaster(r=>paintResidentialLot({fillRect:r},0,0,lot,null,0));
 if(Math.abs(dx)+Math.abs(dy)===2){
  const u=x+dx/2,v=y+dy/2,walk=veg.walkAt(u,v);
  assert(walk&&!veg.buildingAt(u,v)&&!publicCells.has(v*400+u));
  groundRaster(r=>paintResidentialLot({fillRect:r},0,0,null,walk,35266));
 }
}
const sizes=new Set(veg.all.map(p=>p.w+':'+p.h));assert(sizes.size>12);
const crossed=new Map();
for(const [k,items] of veg.bins)for(const p of items){
 assert.equal(mask(p.cellX,p.cellY),p.kind==='schooltree'?8:1,'Canopy rooted in dry land');
 assert(p.rootX>=0&&p.rootX<32&&p.rootY>=0&&p.rootY<32);
 const cx=k%64,cy=Math.floor(k/64),root=veg.all[p.vegetationId];
 assert.equal(p.x+cx*256,root.x);assert.equal(p.y+cy*256,root.y);
 crossed.set(p.vegetationId,(crossed.get(p.vegetationId)||0)+1);
}
assert([...crossed.values()].some(n=>n>1),'Overhanging canopy must be indexed into its neighboring chunk');
let plants=0,clearings=0;
for(let y=270;y<350;y++)for(let x=275;x<325;x++){
 const d=vegetationDensity(x,y,veg.near(x,y));
 assert(d>=0&&d<=1);if(d<=.12)clearings++;
 if(x%5===0&&y%5===0)for(const zone of ['dune','grass','scree']){
  plants+=paintUnderstory((u,v,w,h,c)=>assert(u>=0&&v>=0&&w>0&&h>0&&u+w<=32&&v+h<=32,'Undergrowth escaped tile'),x,y,zone,0,d);
 }
}
assert(plants>100&&clearings>0,'Natural clearing and undergrowth variation');
// Rural ground artwork stays on its intended plots and connects doors.
assert.equal(rural.paths.size,STARTER_TOWN.roads.length+rural.tracks.size);
assert(rural.fields.length>=6,'Village needs contiguous cultivated fields');
assert(rural.yards.length>=36,'Most homes need an adjoining yard');
assert.equal(rural.fieldEntrances.length,rural.fields.length,'Every field needs an access track or road frontage');
assert.equal(new Set(rural.markets.values()).size,3);
for(const [k,area] of rural.markets){
 const x=k%400,y=Math.floor(k/400);
 assert(!rural.plotAt(x,y),'Public ground overlaps a private yard or field');
 assert(mask(x,y)===1||STARTER_TOWN.props.some(p=>p[0]===x&&p[1]===y&&p[2]==='stall'));
 assert(groundRaster(r=>paintMarketGround(r,x,y,area,rural.marketAt)).filter(Boolean).length>400);
}
for(const k of rural.tracks){const x=k%400,y=Math.floor(k/400);assert.equal(mask(x,y),1);assert(!rural.plotAt(x,y));assert(rural.pathAt(x,y).links.length>0);}
const cover=createForestCover(STARTER_TOWN.forest);
assert(STARTER_TOWN.forest.every(([x,y])=>cover(x,y)>.4));
assert.equal(cover(10,10),0);
for(const [x,y] of STARTER_TOWN.forest.slice(0,30))assert(groundRaster(r=>paintWildGround(r,x,y,cover)).every(Boolean));
const villageProps=new Set(STARTER_TOWN.props.map(([x,y])=>y*400+x));
for(const [k,p] of rural.plots){
 const x=k%400,y=Math.floor(k/400);
 assert.equal(mask(x,y),1);assert(!arterialRoad(x,y)&&!villageProps.has(k)&&!pierPart(x,y)&&!beachBand(x,y)&&ridgeHeight(x,y)===0);
 if(p.kind==='yard')assert(Math.abs(x-p.owner[0])+Math.abs(y-p.owner[1])===1);
 groundRaster(r=>paintVillagePlot(r,p,x,y));
}
let greenCoverage=0;
for(let y=304;y<=306;y++)for(let x=374;x<=380;x++){
 assert(villageGreen(x,y));paintVillageRoad((u,v,w,h)=>greenCoverage+=w*h,rural.pathAt(x,y));
}
assert(greenCoverage<21*1024*.46,'Village common must be mostly grass');
for(const path of rural.paths.values()){
 groundRaster(r=>paintVillageRoad(r,path));
 for(const l of path.links){
  const next=rural.pathAt(path.x+l.dx,path.y+l.dy);
  if(!next||l.door)continue;
  const back=next.links.find(k=>k.dx===-l.dx&&k.dy===-l.dy);
  assert(back&&back.width===l.width,'Connected paths must match');
  for(let q=5;q<=27;q++){
   const u=l.dx?l.dx>0?32:0:q,v=l.dy?l.dy>0?32:0:q;
   assert.equal(pathDistance(path,u,v),pathDistance(next,u-l.dx*32,v-l.dy*32),'Road seam mismatch');
  }
 }
}
for(const [x,y,k] of STARTER_TOWN.props)if(k==='home'||k==='cottage')assert(rural.pathAt(x,y+1).links.some(l=>l.door));
for(let i=0;i<20;i++){assert(groundRaster(r=>paintVillageGrass(r,335+i,321,i%2===0)).every(Boolean));groundRaster(r=>paintVillageDoorstep(r));}
// Check actual plant centers through both horizontal and vertical tile edges.
const field={x:10,y:10,w:3,h:3,kind:'cabbage'};
const fieldRaster=new Array(96*96).fill(null);
for(let y=10;y<13;y++)for(let x=10;x<13;x++){
 const p=groundRaster(r=>paintVillagePlot(r,{kind:'field',field},x,y));
 for(let v=0;v<32;v++)for(let u=0;u<32;u++)fieldRaster[((y-10)*32+v)*96+(x-10)*32+u]=p[v*32+u];
}
for(let y=8;y<=88;y++)for(let x=8;x<=88;x++)if(x%12===6&&y%11===3)assert.equal(fieldRaster[y*96+x],'#b2bf7a','Crop row interrupted at tile edge');
assert.equal(villagePlace(377,305,'Other'),'Village Green');
assert.equal(villagePlace(386,305,'Other'),'Fishing Quay');
assert.equal(villagePlace(386,330,'Other'),'Ferry Landing');
assert.equal(villagePlace(345,329,'Other'),'Orchard Hamlet');
assert.equal(villagePlace(345,346,'Other'),'Garden Hamlet');
assert.equal(villagePlace(20,20,'Other'),'Other');
const domestic=createDomesticPlan(STARTER_TOWN,rural,mask,beachBand,ridgeHeight,pierPart,veg);
// Wildlife must use validated habitat paths and remain absent at night.
const wild=createWildlifePlan(STARTER_TOWN,rural,mask,beachBand,ridgeHeight,pierPart,veg,domestic);
{
 assert.deepEqual(wild.all,createWildlifePlan(STARTER_TOWN,rural,mask,beachBand,ridgeHeight,pierPart,veg,domestic).all);
 const counts={};
 for(const a of wild.all){
  counts[a.kind]=(counts[a.kind]||0)+1;
  assert.equal(wildPose(a,0).state,'sleep');
  for(const s of a.segments)for(let i=0;i<=10;i++){
   const t=a.dawn+(s.start+(s.end-s.start)*i/10)/(a.duration*a.cycles)*(a.dusk-a.dawn),p=wildPose(a,t),x=Math.floor(p.x/32),y=Math.floor(p.y/32);
   assert.equal(mask(x,y),a.island?8:1);
   assert(!rural.marketAt(x,y)&&!rural.groundAt(x,y)&&!rural.plotAt(x,y)&&!pierPart(x,y)&&!ridgeHeight(x,y));
   assert(!veg.at(x,y).length&&!veg.buildingAt(x,y)&&!domestic.occupied.has(y*400+x));
   if(a.island)assert.equal(centralCell(x,y).kind,'land');
   const shore=(a.island?centralBeach:beachBand)(x,y)>0;
   assert.equal(shore,a.kind==='sandpiper'||a.kind==='crab');
  }
  for(const state of ['walk','peck','graze','nibble','burrow'])for(let f=0;f<4;f++)for(const dir of [-1,1]){
   let n=0;
   paintWildlife({fillRect(x,y,w,h){assert([x,y,w,h].every(Number.isInteger)&&w>0&&h>0&&x>=-16&&x+w<=16&&y>=-19&&y+h<=4);n++;}},a,{state,frame:f,dir},0,0);assert(n>5&&n<30);
  }
 }
 for(const kind of ['crab','sandpiper','rabbit','finch','squirrel']){
  assert(counts[kind]>=70&&counts[kind]<220);
  for(let i=0;i<5;i++)assert(wild.all.filter(a=>a.island===i&&a.kind===kind).length>=(i?2:40));
 }
 assert(wild.all.length>=500&&wild.all.length<=850);
 for(const {row,start} of STARTER_TOWN.docks){
  assert(wild.all.some(a=>Math.abs(a.route[0][0]-start)<8&&Math.abs(a.route[0][1]-row)<6),'Quay has shore wildlife');
 }
 const seenWild=new Set(),visible=[];
 for(const k of wild.bins.keys())visible.push(...visibleWildlife(wild,k%64,Math.floor(k/64),seenWild,0,0,12800,12800,DAY_MS*.5));
 assert.equal(visible.length,wild.all.length);assert.equal(seenWild.size,wild.all.length);
 for(const k of wild.bins.keys())assert(!visibleWildlife(wild,k%64,Math.floor(k/64),new Set(),0,0,12800,12800,0).length);
 for(const d of STARTER_TOWN.docks)for(let x=d.start;x<=d.end;x++)paintQuayDetail((u,v,w,h,c)=>{
  assert([u,v,w,h].every(Number.isInteger)&&u>=0&&v>=0&&u+w<=32&&v+h<=32&&w>0&&h>0);
  assert(v+h<=8||v>=24,'Quay clutter on the walking lane');
 },d,x);
}
// Household animals stay on real routes and return to their home at night.

assert.deepEqual(domestic.all,createDomesticPlan(STARTER_TOWN,rural,mask,beachBand,ridgeHeight,pierPart,veg).all);
const domesticCounts={};
for(const a of domestic.all){
 domesticCounts[a.kind]=(domesticCounts[a.kind]||0)+1;
 if(a.points){
  const [start,end]=[a.dawn,a.dusk];
  const night=domesticPose(a,0);assert.equal(night.state,'sleep');assert.equal(night.x,a.home.x);assert.equal(night.y,a.home.y);
  assert.equal(domesticPose(a,end).state,'sleep');
  for(const t of [start-1,start,start+1,end-1,end,end+1]){const p=domesticPose(a,t);assert(Math.hypot(p.x-a.home.x,p.y-a.home.y)<.1);}
  const steps=a.segments.flatMap(s=>Array.from({length:11},(_,i)=>s.start+(s.end-s.start)*i/10));
  for(const t of steps){
   const p=domesticPose(a,start+t/(a.cycles*a.length)*(end-start)),cx=Math.floor(p.x/32),cy=Math.floor(p.y/32);
   assert.equal(mask(cx,cy),a.island?8:1);assert(!rural.plotAt(cx,cy)&&!villageProps.has(cy*400+cx)&&!pierPart(cx,cy));
   assert(!veg.at(cx,cy).length&&!veg.buildingAt(cx,cy));
   if(a.island)assert.equal(centralCell(cx,cy).kind,'land');
   if(a.kind!=='dog')assert(!arterialRoad(cx,cy));
  }
  for(const state of ['walk','peck','sit','sniff','sleep'])for(const dir of [-1,1])for(let frame=0;frame<4;frame++){
   let n=0;paintDomesticAnimal({fillRect(x,y,w,h){assert([x,y,w,h].every(Number.isInteger));assert(w>0&&h>0&&x>=-17&&x+w<=17&&y>=-13&&y+h<=3);n++;}},a,{state,dir,frame},0,0);
   assert(n>5&&n<=30);
  }
 }else{
  const yard=rural.plotAt(a.cx,a.cy);assert.equal(yard.style,a.kind==='laundry'?'wash':'fish');assert.deepEqual(yard.owner,a.owner);
  const frames=new Set();
  for(let t=0;t<2400;t+=139){
   let n=0;const calls=[];
   paintDomesticFixture({fillRect(x,y,w,h){assert([x,y,w,h].every(Number.isInteger));assert(w>0&&h>0&&x>=-16&&x+w<=17&&y>=-22&&y+h<=3);n++;calls.push([x,y,w,h]);}},a,0,0,t,{weather:{wind:1}});
   assert(n<170);frames.add(JSON.stringify(calls));
  }
  assert(frames.size>3,'Cloth must actually move');
 }
}
for(const kind of ['chicken','cat','dog']){
 assert(domesticCounts[kind]>=50&&domesticCounts[kind]<=140);
 for(let i=0;i<5;i++)assert(domestic.all.filter(a=>a.island===i&&a.kind===kind).length>=(i?2:25));
}
assert(domesticCounts.laundry>=4&&domesticCounts.netrack>=5);
const seenPets=new Set(),allPets=[];
for(const k of domestic.bins.keys())allPets.push(...domesticItems(domestic,k%64,Math.floor(k/64),seenPets,0,0,12800,12800,DAY_MS*.5));
assert.equal(allPets.length,domestic.all.length);assert.equal(seenPets.size,domestic.all.length);
// Tall scenery and light-only extents must survive a chunk boundary
// without requesting their supporting terrain canvas.
const index=createSceneryIndex([
 {kind:'schoolhome',x:240,y:256},
 {kind:'cottage',x:250,y:240},
 {kind:'lamp',x:268,y:247},
 {kind:'palm',x:240,y:236,w:48,h:58,foot:53,vegetationId:99}
]);
const seenIndex=new Set();
const edgeItems=visibleScenery(index,0,0,seenIndex,0,-232,256,24);
assert(edgeItems.some(v=>v.item.kind==='schoolhome'&&v.body),'Roof outside its root chunk disappeared');
assert(edgeItems.some(v=>v.item.kind==='lamp'&&!v.body),'Offscreen lamp glow disappeared');
const nextItems=visibleScenery(index,1,0,seenIndex,0,-232,300,24);
assert(!nextItems.some(v=>v.item.kind==='palm'),'Canopy drawn twice');
assert.equal(seenIndex.size,new Set([...edgeItems,...nextItems].map(v=>v.item.id)).size);
for(const [rx,ry] of [[22,12],[16,9],[9,5],[9,9],[5,5]]){
 const runs=ellipseRuns(rx,ry),actual=new Set(),expected=new Set();
 for(let v=-ry;v<=ry;v++){const u=Math.floor(rx*Math.sqrt(Math.max(0,1-(v/ry)**2)));for(let x=-u;x<=u;x++)expected.add(x+','+v);}
 for(const [x,y,w,h] of runs)for(let v=y;v<y+h;v++)for(let u=x;u<x+w;u++){const k=u+','+v;assert(!actual.has(k));actual.add(k);}
 assert.deepEqual(actual,expected);assert(runs.length<=ry*2+1);
}
assert.equal(OFFSHORE_FLOCK,5);
for(let t=0;t<20000;t+=431)for(const [left,top,right,bottom] of [[0,0,300,200],[690,695,1200,1200],[3000,4000,4700,5100],[9200,9100,10000,10000]]){
 const expected=[];
 for(let y=0;y<14;y++)for(let x=0;x<14;x++)for(let b=0;b<OFFSHORE_FLOCK;b++){
  const q=offshoreBird(t,x*720,y*720,b);
  if(q.wx>=left-20&&q.wx<=right+20&&q.wy>=top-20&&q.wy<=bottom+38)expected.push(q);
 }
 assert.deepEqual(visibleOffshoreBirds(t,left,top,right,bottom),expected,'Flock search dropped a visible bird');
}
const emptyShadow={bins:new Map(),relief:new Uint8Array(160000)};
assert.equal(rasterizeShadowChunk(emptyShadow,0,0,sunProjection(.4)).length,0);
assert.equal(rasterizeShadowChunk(emptyShadow,0,0,sunProjection(.4)),rasterizeShadowChunk(emptyShadow,1,1,sunProjection(.7)),'Empty shadow storage is shared');
const a=createWorldArt(fake(),mask,village);
const samplePet=domestic.all.find(p=>p.kind==='chicken'),petPose=domesticPose(samplePet,DAY_MS*.5);
const petItems=a.world(1000,petPose.x/1.28,petPose.y/1.28,0,true,DAY_MS*.5);
assert(petItems.some(i=>i.key==='domestic:'+samplePet.id));assert.equal(new Set(petItems.filter(i=>i.key.startsWith('domestic:')).map(i=>i.key)).size,petItems.filter(i=>i.key.startsWith('domestic:')).length);
for(const i of petItems.filter(i=>i.key.startsWith('domestic:')))i.draw();
const petReads=maskReads,petCanvases=canvases;
for(let t=1100;t<1800;t+=100)a.world(t,petPose.x/1.28,petPose.y/1.28,0,true,DAY_MS*.5+t);
assert.equal(maskReads,petReads,'Warm domestic animation cannot query terrain');assert.equal(canvases,petCanvases);
assert(!a.world(1000,petPose.x/1.28,petPose.y/1.28,2,true,DAY_MS*.5).some(i=>i.key.startsWith('domestic:')));
// Both named companions remain available for repeat visits day and night.
// Cover the actual projection, pointer target, key target and response.
{
 let frame=5000;
 for(const [tx,ty,name,kind] of [[375,309,'Pippin','cat'],[379,309,'Biscuit','dog']]){
  const {x,y}=cellCenter([tx,ty]);
  for(const clock of [0,DAY_MS*.27,DAY_MS*.50,DAY_MS*.72,DAY_MS*.95]){
   frame+=3000;a.world(frame,x,y,0,true,clock);a.town(frame,x,y,0,true);
   const pet=a.petNear(a.npcNear(x,y));
   assert.equal(pet?.name,name);assert.equal(pet.a.kind,kind);
   assert.equal(a.petNear(null,pet.x,pet.y-7),pet);
   a.drawPets(pet);assert(pet.plate,'The near pet gets a name');
   assert.equal(a.petNear(null,pet.x,pet.plate.y),pet);
   assert(a.pet(pet).includes(name));
   frame+=780;a.world(frame,x,y,0,true,clock+780);a.town(frame,x,y,0,true);
   const happy=a.petNear(a.npcNear(x,y));assert.equal(happy.p.state,'happy');
   a.drawPets(happy);
   assert(a.pet(happy).includes(name));
   a.world(frame+1,x,y,1,true,clock);assert.equal(a.petNear(),null);
  }
 }
 const {x,y}=cellCenter([377,308]);
 a.world(frame+4000,x,y,0,true,DAY_MS*.5);
 const people=a.town(frame+4000,x,y,0,true),head=a.npcNear(x,y);
 assert.equal(head?.service,'head');assert.equal(a.petNear(head),null);
 for(const n of people)a.townLabel(n,n===head?'!':'');
 assert(head.plateY!=null);
 assert.equal(a.npcNear(x,y,-1,-1,head.px-head.plateHalf+9,head.plateY),head);
}
const overhang=veg.all.find(p=>crossed.get(p.vegetationId)>1&&p.kind==='palm');
const canopyItems=a.world(0,(overhang.x+overhang.w/2)/1.28,(overhang.y+overhang.h/2)/1.28,0,true,DAY_MS*.5);
const plantKeys=canopyItems.filter(p=>p.key.startsWith('plant:')).map(p=>p.key);
assert(plantKeys.includes('plant:'+overhang.vegetationId));
assert.equal(new Set(plantKeys).size,plantKeys.length,'Canopies drawn only once per frame');
const bakedShoreWrites=shoreWrites;
assert.equal(shoreCanvases,1);assert(bakedShoreWrites>0);
// Verify the actual atlas raster and actual terrain chunk blits, not just
// the intended geometry. The solid pier cap must be wood, not the slip.
boardSource=a.boardingSprite();
assert.equal(boardSource.w,32);assert.equal(boardSource.h,32);
assert(atlasRects.some(([ox,oy,x,y,w,h])=>ox===boardSource.x&&oy===boardSource.y&&x===0&&y===0&&w===32&&h===32),"Boarding tile fully covered by base");
for(const [ix,iy] of HARBOR_SECTORS){
  const cx=DISTRICT_COLS[ix]+12,cy=DISTRICT_ROWS[iy];
  assert.equal(mask(cx,cy),1);
  assert.equal(mask(cx,cy+1),3);
  assert.equal(mask(cx,cy)&2,0);
  assert.equal(mask(cx-1,cy),1);
  assert.equal(mask(cx+1,cy)&1,0);
  const before=boardBlits.length;
  a.world(0,(cx+.5)*25,(cy+.5)*25,0);
  assert(boardBlits.slice(before).some(([x,y,w,h])=>x===(cx%8)*32&&y===(cy%8)*32&&w===32&&h===32),"Full solid pier cap blitted at "+ix+","+iy);
  assert(!boardBlits.slice(before).some(([x,y,w,h])=>x===(cx%8)*32&&y===((cy+1)%8)*32&&w===32&&h===32),"Shared slip must not have solid deck");
}
console.log('Solid pier caps and separate water slips verified at both Ternhaven quays.');
for(const [ix,iy] of HARBOR_SECTORS)for(let bird=0;bird<GULL_COUNT;bird++){
  const period=bird===0?32000:27000,first=gullPose(0,ix,iy,bird),frames=new Set();
  let previous=first,minX=first.wx,maxX=first.wx,minY=first.wy,maxY=first.wy;
  for(let time=0;time<=period;time+=100){
    const g=gullPose(time,ix,iy,bird);finite(g.wx,g.wy,g.alt,g.heading);
    assert(Math.hypot(g.wx-previous.wx,g.wy-previous.wy)<10,"Gull route jumps");
    assert(g.wx>=0&&g.wx<=10000&&g.wy>=0&&g.wy<=10000);
    frames.add(g.frame);minX=Math.min(minX,g.wx);maxX=Math.max(maxX,g.wx);minY=Math.min(minY,g.wy);maxY=Math.max(maxY,g.wy);previous=g;
  }
  const loop=gullPose(period,ix,iy,bird);
  assert(Math.hypot(loop.wx-first.wx,loop.wy-first.wy)<.000001);
  assert(maxX-minX>260&&maxY-minY>280&&frames.size===8,"Full flight circuit and wing cycle");
}
const g0=gullPose(1000,2,0,0);gullPaints.length=0;
a.world(1000,g0.wx,g0.wy,0,false,DAY_MS*.5);assert(gullPaints.length>0,"Flying gull rendered");
const gdraw=gullPaints[0].slice();gullPaints.length=0;
a.world(2000,g0.wx,g0.wy,0,false,DAY_MS*.5);assert(gullPaints.length>0);assert(Math.hypot(gullPaints[0][0]-gdraw[0],gullPaints[0][1]-gdraw[1])>5,"Gull actually moves on screen");
gullPaints.length=0;a.world(2000,g0.wx,g0.wy,0,false,0);assert.equal(gullPaints.length,0);
for(const kind of [0,1])for(const seed of [0,1,5,17]){
  const period=kind===1?2300+(seed%5)*140:3100+seed%1300,start=-seed*137;
  const first=waveMotion(start,seed,kind,1,0,38),last=waveMotion(start+period,seed,kind,1,0,38);
  assert.equal(first.opacity,0);assert.equal(last.opacity,0);
  const frames=new Set();let min=Infinity,max=-Infinity;
  for(let t=0;t<period;t+=35){const m=waveMotion(start+t,seed,kind,1,0,38);finite(m.dx,m.dy,m.opacity);assert(m.opacity>=0&&m.opacity<=1);frames.add(m.frame);min=Math.min(min,m.dx);max=Math.max(max,m.dx);}
  assert.equal(frames.size,6);assert(max-min>(kind===1?8:35),"Wave must travel, not only cycle sprite");
}
console.log('Harbor gull circuits, wing silhouettes and moving wave routes verified.');
// Pixel-level classification checks the actual raster, including decals.
const dry=new Set(['#f6da9f','#f3d59b','#edcf99','#ead1a0','#fff0c4','#bba77f']);
const wet=new Set(['#39bdb5','#24a5af','#188ca2','#d2f6da','#48bdaf']);
// The shared wash is restricted to the half-cell nearest the contour.
const intertidal=new Set(['#58d2c0','#86e3cb','#cbf8dc','#fffce0','#f3d9a5','#e8bd86','#eac28c']);
let parityPixels=0;
for(let v=0;v<1024;v++)for(let u=0;u<512;u++){
  const pattern=(u>>5)+(v>>5)*16,color=coastPixels[v*512+u];
  if(color===null)continue;
  const sample=coastSample(pattern,u%32,v%32);
  if(intertidal.has(color)){
   assert.equal(color,sample.color);
   assert(Math.abs(sample.d)<=16);
  }else{
   assert(Math.abs(sample.d)>=16);
   assert((pattern&16?dry:wet).has(color),'Coast atlas material mismatch at '+u+','+v+': '+color);
  }
  parityPixels++;
}
assert(parityPixels>10000,'Insufficient shoreline coverage');
console.log('Coast collision parity passed for '+parityPixels+' painted pixels.');
for(let n=0;n<150;n++){a.world(n*17,(n*183)%10000,(n*317)%10000,n%3);a.town(n*17,(n*183)%10000,(n*317)%10000,n%3);}
for(let layer=0;layer<4;layer++)for(let role=0;role<4;role++)for(let dir=0;dir<4;dir++)for(let f=0;f<9;f++)a.actor(192,128,layer|(role<<2),false,'Test',1234,0,0,{dir,distance:f*3.25,moving:f!==8});
for(const [ix,iy] of STARTER_SECTORS)for(let time=0;time<11000;time+=257)a.town(time,districtCenter(ix,iy).x,districtCenter(ix,iy).y,0);
for(let layer=0;layer<4;layer++)for(const weight of [1,350,12000,1000000])for(let age=0;age<5000;age+=79){
  const pose=a.fishingPose(age,weight,age,layer,age-100);
  assert(pose.tension>=0&&pose.tension<=1);
  a.catchFish(age,192,128,weight,pose);a.actor(192,128,layer|4,true,'You',age,0,0,null,pose);
  a.landed(age,192,128,weight,age);
}
const familyWeights=new Map();for(let w=1;w<1000;w++)familyWeights.set(fishFamily(w),w);
assert.equal(familyWeights.size,4);familyWeights.set(4,1000000);
for(const w of familyWeights.values()){a.fishPortrait({width:114,height:60,getContext:()=>fake()},w);const pose=a.fishingPose(1500,w,1500,1);a.catchFish(1500,192,128,w,pose);a.landed(400,192,128,w,400);}
const beforeSpecies=canvases;
for(const s of SPECIES){
  a.fishPortrait({width:114,height:60,getContext:()=>fake()},s.min,s.id);
  const pose=a.fishingPose(1500,s.min,1500,1,-Infinity,0,1500,s.id);a.catchFish(1500,192,128,s.min,pose,s.id);a.landed(400,192,128,s.min,400,s.id);
}
assert.equal(canvases,beforeSpecies,'Species rendering must reuse cached atlases');
// All four underwater depth zones and transitions, using the real terrain.
assert.equal(lakeDepth(ABYSS_CELL.x,ABYSS_CELL.y),11);assert.equal(lakeDepth(ABYSS_CELL.x+ABYSS_CELL.radius,ABYSS_CELL.y),0);
for(const [offset,name] of [[33,'Sunlit shelf'],[21,'Kelp gardens'],[13,'Twilight reef'],[1,'Abyssal basin']]){
  const cell=ABYSS_CELL.x+offset;
  assert.equal(lakeDepthName(cell*25,ABYSS_CENTER.y),name);
  a.world(0,cell*25,ABYSS_CENTER.y,2);const before=maskReads;
  for(let t=0;t<2400;t+=93)a.world(t,cell*25,ABYSS_CENTER.y,2);
  assert.equal(maskReads,before,'Warm underwater wildlife must not query terrain');
  a.world(0,cell*25,ABYSS_CENTER.y,1);a.world(0,cell*25,ABYSS_CENTER.y,2);
}
// Natural feature rendering uses actual blocked summit and palm cells.
let foundPalm=false,foundPeak=false,foundBeach=false;
for(let y=244;y<=398;y++)for(let x=254;x<=394;x++){
  if(!foundPalm&&palmCell(x,y)){assert.equal(mask(x,y),1);const items=a.world(0,(x+.5)*25,(y+.5)*25,0,true,DAY_MS*.5);assert(items.some(i=>i.kind==='palm'));foundPalm=true;}
  if(!foundPeak&&ridgeHeight(x,y)>=10){assert.equal(mask(x,y),0);a.world(0,(x+.5)*25,(y+.5)*25,0);foundPeak=true;}
  if(!foundBeach&&beachBand(x,y)===4&&mask(x,y)===1){a.world(0,(x+.5)*25,(y+.5)*25,0);foundBeach=true;}
}
assert(foundPalm&&!foundPeak&&foundBeach);
// Phase-specific boss pose, actor/line, sprite, and extended confirmed landing.
for(let stage=0;stage<5;stage++)for(let layer=0;layer<4;layer++)for(let t=0;t<5000;t+=71){
  const pose=a.fishingPose(t+CAST_MS,1000000,t+CAST_MS,layer,t,stage,t);
  assert.equal(pose.bossStage,stage);assert(pose.tension>=0&&pose.tension<=1);
  assert(pose.dx>pose.hookOffset&&pose.tail>=0&&pose.tail<5);
  a.catchFish(t,192,128,1000000,pose);a.actor(192,128,layer|4,true,'You',t,0,0,null,pose);
}
assert.equal(landingDuration(350),780);assert.equal(landingDuration(1000000),1800);
for(let t=0;t<=1800;t+=43)a.landed(t,192,128,1000000,t);
// Environmental effects must be anchored to real scenery, remain local,
 // restore alpha, and leave the tree foot and atlas allocation untouched.
const ambience=createAmbientPlan(STARTER_TOWN,CENTRAL_ISLANDS,mask,cottageLook,masterHomeAt,veg,wild,domestic);
assert.deepEqual(ambience.all,createAmbientPlan(STARTER_TOWN,CENTRAL_ISLANDS,mask,cottageLook,masterHomeAt,veg,wild,domestic).all);
const ambientKinds=new Set(),ambientCounts=new Map();
for(const [k,list] of ambience.bins)for(const a of list){
 assert(ambientVisible(a,-(k%64)*256,-Math.floor(k/64)*256,256,256));
 ambientCounts.set(a.id,(ambientCounts.get(a.id)||0)+1);
}
assert([...ambientCounts.values()].some(n=>n>1));
for(const a of ambience.all){
 ambientKinds.add(a.kind);
 if(a.kind==='buoy')assert.equal(mask(a.cx,a.cy),2);
 if(a.kind==='pond'||a.kind==='incense')assert.equal(centralCell(a.cx,a.cy).feature,a.kind);
 const frames=new Set();
 for(let t=0;t<9000;t+=127){
  for(const night of [0,1]){
   const calls=[],g={globalAlpha:.73,fillRect(x,y,w,h){assert([x,y,w,h].every(Number.isFinite));assert(w>0&&h>0&&x>=-26&&x+w<=46&&y>=-42&&y+h<=22);assert(this.globalAlpha>=0&&this.globalAlpha<=.73+1e-9);calls.push([x,y,w,h,this.fillStyle,this.globalAlpha]);}};
   paintAmbient(g,a,-a.x,-a.y,t,{night});
   assert.equal(g.globalAlpha,.73);assert(calls.length<=16);
   frames.add(JSON.stringify(calls));
  }
 }
 assert(frames.size>3,'Ambient effect must animate');
}
assert.equal(ambientKinds.size,6);
assert(ambience.all.filter(a=>a.kind==='insect').length>300);
const owls=ambience.all.filter(a=>a.kind==='owl');
assert(owls.length>50);
for(const a of owls)assert(veg.at(a.cx,a.cy).some(t=>t.kind!=='palm'));
for(let t=0;t<20000;t+=123){
 const wind=windAt(t,1000,2000);assert(wind>=0&&wind<=1);assert(Math.abs(wind-windAt(t,1032,2000))<.2);
 assert([0,1,2].includes(windFrame(t,1000,2000,7)));
 const calls=[];drawWindTree({drawImage(...args){calls.push(args.slice(1));}},null,{x:64,y:96,w:32,h:48},0,0,40,56,wind);
 assert.equal(calls.length,3);assert.equal(calls[2][4],0);assert.equal(calls[2][5]+calls[2][7],56);
 for(const vertical of [true,false])paintFlag({fillRect(x,y,w,h){assert([x,y,w,h].every(Number.isInteger));assert(x>=-4&&x+w<=18&&y>=-4&&y+h<=25);}},0,0,t,9,wind,'a','b',vertical);
}
const buoyAnchor=ambience.all.find(a=>a.kind==='buoy');
const ambientItems=a.world(1200,buoyAnchor.x/1.28,buoyAnchor.y/1.28,1,true,DAY_MS*.5);
const ambientKeys=ambientItems.filter(i=>i.key.startsWith('ambient:')).map(i=>i.key);
assert(ambientKeys.includes('ambient:'+buoyAnchor.id));assert.equal(new Set(ambientKeys).size,ambientKeys.length);
for(const item of ambientItems.filter(i=>i.key.startsWith('ambient:')))item.draw();
assert(!a.world(1200,buoyAnchor.x/1.28,buoyAnchor.y/1.28,2,true,DAY_MS*.5).some(i=>i.key.startsWith('ambient:')));
// Direction, height, caster union, and shadow caching use real pixel masks.
const sunrise=sunProjection(.24),noon=sunProjection(.52),sunset=sunProjection(.80);
assert(sunrise.dx<0&&sunset.dx>0);
assert(Math.hypot(sunrise.dx,sunrise.dy)>Math.hypot(noon.dx,noon.dy)*3);
assert(Math.hypot(sunset.dx,sunset.dy)>Math.hypot(noon.dx,noon.dy)*3);
assert.equal(sunProjection(0).alpha,0);assert.equal(sunProjection(.9).alpha,0);
for(let f=0;f<1;f+=.001){const s=sunProjection(f);assert(s.alpha>=0&&s.alpha<=.29);assert(Math.hypot(s.dx,s.dy)<=1.8);}
const tall={kind:'house',x:260,y:100,h:50,rx:12,ry:8};
const short={...tall,h:15},sun={phase:1,dx:1.4,dy:.25,alpha:.25};
const rightmost=(c)=>Math.max(...projectedPolygons(c,sun).flat().map(p=>p[0]));
assert(rightmost(tall)-rightmost(short)>40);
const isolated={bins:new Map([[0,[tall]],[1,[tall]]]),relief:new Uint8Array(160000)};
const actual=rasterizeShadowChunk(isolated,1,0,sun);
const duplicate={...isolated,bins:new Map([[0,[tall,tall]],[1,[tall,tall]]])};
assert.deepEqual(actual,rasterizeShadowChunk(duplicate,1,0,sun),'No stacked opacity on intersecting shadows');
const boundaryPlan={...isolated,bins:new Map([[0,[{...tall,x:230}]],[1,[{...tall,x:230}]]])};
const west=rasterizeShadowChunk(boundaryPlan,0,0,sun),east=rasterizeShadowChunk(boundaryPlan,1,0,sun);
assert(west.some((n,i)=>i%4===0&&n+west[i+2]===256));assert(east.some((n,i)=>i%4===0&&n===0));
const shadowPlan=createShadowPlan({vegetation:veg.all,buildings:veg.buildings,town:STARTER_TOWN,islands:CENTRAL_ISLANDS,bounds:ISLAND_BOUNDS,centralBounds,ridgeHeight,centralCell,oceanRock:()=>false,cottageLook,masterHomeAt});
const shadowKinds=new Set(shadowPlan.all.map(c=>c.kind));
const homesWithShadows=new Set(shadowPlan.all.filter(c=>c.kind==='house').map(c=>Math.floor(c.x/32)+Math.floor(c.y/32)*400));
for(const lot of lots)assert(homesWithShadows.has(lot.y*400+lot.x),'Missing residential shadow');
for(const k of ['tree','palm','schooltree','house','pole'])assert(shadowKinds.has(k),'Missing shadow caster '+k);
assert(!shadowKinds.has('cliff')&&!shadowKinds.has('sea'),'No phantom obstacle shadows');
const shadowChunk={shadowPhase:-1},shadowCalls=[];
const shadowContext={globalAlpha:.8,fillRect(x,y,w,h){assert([x,y,w,h].every(Number.isInteger));assert(w>0&&h>0);assert.equal(this.globalAlpha,.8*sun.alpha);shadowCalls.push([x,y,w,h]);}};
paintShadowChunk(shadowContext,shadowChunk,isolated,1,0,0,0,sun);
assert(shadowCalls.length>0);assert.equal(shadowContext.globalAlpha,.8);
const cached=shadowChunk.shadowRuns;
paintShadowChunk(shadowContext,shadowChunk,isolated,1,0,-10,-20,sun);
assert.equal(shadowChunk.shadowRuns,cached,'Camera movement must reuse cached shadow raster');
paintShadowChunk(shadowContext,shadowChunk,isolated,1,0,0,0,{...sun,phase:2});
assert.notEqual(shadowChunk.shadowRuns,cached);
const actorContext={globalAlpha:.6,beginPath(){},moveTo:finite,lineTo:finite,closePath(){},fill(){assert(this.globalAlpha>0&&this.globalAlpha<.6);}};
paintActorShadow(actorContext,0,0,12,23,sun);assert.equal(actorContext.globalAlpha,.6);
// Raster rectangles are nonoverlapping and clipped to each 256px chunk.
for(const [k,list] of shadowPlan.bins){
 const cx=k%64,cy=Math.floor(k/64);
 if((cx+cy)%5)continue;
 const mask=new Uint8Array(128*128);
 const runs=rasterizeShadowChunk(shadowPlan,cx,cy,sunrise);
 for(let i=0;i<runs.length;i+=4){
  const [x,y,w,h]=runs.slice(i,i+4);assert(x>=0&&y>=0&&w>0&&h>0&&x+w<=256&&y+h<=256);
  assert(!(x%2||y%2||w%2||h%2));
  for(let v=y/2;v<(y+h)/2;v++)for(let u=x/2;u<(x+w)/2;u++){const k=v*128+u;assert.equal(mask[k],0);mask[k]=1;}
 }
}
// Real regional weather must be continuous across spatial and temporal
// cells, bounded, deterministic, and support all five natural conditions.
const naturalWeather=new Set();
for(let t=0;t<105000*28;t+=17771)for(let x=0;x<=10000;x+=1000)for(let y=0;y<=10000;y+=2000){
 const a=weatherAt(t,x,y),b=weatherAt(t+50,x+2,y+2);
 naturalWeather.add(a.mode);assert.deepEqual(a,weatherAt(t,x,y));
 for(const k of ['cloud','rain','fog','storm','wind']){assert(a[k]>=0&&a[k]<=1);assert(Math.abs(a[k]-b[k])<.025,'Weather front jumped');}
}
assert.equal(naturalWeather.size,5,'Natural weather must actually visit every condition');
for(const mode of WEATHER_MODES.slice(1)){
 const w=weatherAt(0,0,0,mode);assert.equal(w.mode,mode);assert.deepEqual(w,weatherAt(999999,8500,9000,mode));
 let maxDrops=0,impacts=0;
 for(let t=0;t<24000;t+=137){
  const g={globalAlpha:.7,fillRect(x,y,w,h){assert([x,y,w,h].every(Number.isInteger));assert(x>=0&&y>=0&&w>0&&h>0&&x+w<=384&&y+h<=256);assert(this.globalAlpha>=0&&this.globalAlpha<=.7+1e-9);}};
  const drops=paintWeather(g,{now:t,ox:-1234,oy:-5678,W:384,H:256},w,t);
  assert.equal(g.globalAlpha,.7);assert(drops<=96);maxDrops=Math.max(maxDrops,drops);
  if(paintRainImpact({globalAlpha:1,fillRect(x,y,w,h){assert(x>=-15&&x+w<=16&&y>=-15&&y+h<=16);}},0,0,0,t,w))impacts++;
  assert(lightningAt(t,w.storm)>=0&&lightningAt(t,w.storm)<=.12);
 }
 if(mode==='rain'||mode==='storm'){assert(maxDrops>10);assert(impacts>0);}else{assert.equal(maxDrops,0);assert.equal(impacts,0);}
}
assert.equal(lightningAt(1000,0),0);
const weatherCamera=cellCenter([391,303]);
assert(a.setWeatherOverride('storm'));a.world(800,weatherCamera.x,weatherCamera.y,1,false,DAY_MS*.52);
assert.equal(a.lightState().weather.mode,'storm');
assert(a.lightState().sun.alpha<coastalLight(DAY_MS*.52).sun.alpha*.3);
const weatherReads=maskReads;
for(let t=900;t<2400;t+=97)a.world(t,weatherCamera.x,weatherCamera.y,1,false,DAY_MS*.52);
assert.equal(maskReads,weatherReads,'Weather must not scan the terrain each frame');
assert(!a.setWeatherOverride('invalid'));assert(a.setWeatherOverride('auto'));
// Reflections use actual water-only clip rectangles and reversed sprite
// bands. Verify mask exactness, weather response, alpha and draw budgets.
assert(reflectionWater(2,null,null,false));assert(reflectionWater(6,null,null,false));
for(const m of [0,1,3,4,8,10])assert(!reflectionWater(m,null,null,false));
assert(!reflectionWater(2,{},null,false));assert(!reflectionWater(2,null,'ferry',false));assert(!reflectionWater(2,null,null,true));
assert.deepEqual(waterRectangles(new Uint8Array(64).fill(1)),[0,0,256,256]);
for(let seed=0;seed<100;seed++){
 const bits=Uint8Array.from({length:64},(_,i)=>Number(((Math.imul(i+17,2654435761)^Math.imul(seed+13,16777619))>>>0)%7<4));
 const r=waterRectangles(bits),reconstructed=new Uint8Array(64);
 for(let i=0;i<r.length;i+=4){
  const [x,y,w,h]=r.slice(i,i+4);assert(!(x%32||y%32||w%32||h%32));assert(x>=0&&y>=0&&x+w<=256&&y+h<=256);
  for(let v=y/32;v<(y+h)/32;v++)for(let u=x/32;u<(x+w)/32;u++){assert.equal(reconstructed[v*8+u],0);reconstructed[v*8+u]=1;}
 }
 assert.deepEqual(reconstructed,bits);
}
const reflectionLight={...coastalLight(DAY_MS*.52),weather:weatherAt(0,0,0,'clear')};
const stormLight={...reflectionLight,weather:weatherAt(0,0,0,'storm')};
assert(reflectionStrength(reflectionLight)>reflectionStrength(stormLight));
// A school must swim within one continuous water run, even at the
// smallest viable width. Preserve the caller's alpha in every frame.
for(const width of [128,256]){
 const painted=new Set();
 for(let cy=0;cy<5;cy++)for(let t=0;t<32000;t+=233){
  const c={cx:1,cy,x:0,y:0,runs:[0,0,32,64,0,96,width,64]};
  const g={globalAlpha:.62,fillRect(x,y,w,h){
   assert([x,y,w,h].every(Number.isInteger));
   assert(x>=0&&x+w<=width&&y>=96&&y+h<=160&&w>0&&h>0);
   assert(this.globalAlpha>=0&&this.globalAlpha<=.62);
   painted.add(x);
  }};
  paintMinnows(g,c,t,reflectionLight,256,256);
  assert.equal(g.globalAlpha,.62);
 }
 assert(painted.size>width/2);
}
// Sea turtles and leaping dolphins use the same cached water envelope.
{
 const colors=new Set(),shapes=new Set();
 for(const [width,height] of [[160,96],[192,128],[256,256]]){
  const c={cx:0,cy:0,x:-13,y:21,runs:[0,0,width,height]};
  const g={globalAlpha:.67,fillRect(x,y,w,h){
   assert([x,y,w,h].every(Number.isInteger)&&w>0&&h>0);
   assert(x>=c.x&&y>=c.y&&x+w<=c.x+width&&y+h<=c.y+height,'Marine animal crossed a water edge');
   assert(this.globalAlpha>=0&&this.globalAlpha<=.67);
   colors.add(this.fillStyle);
   if(this.fillStyle==='#dcf8ed')shapes.add(y);
  }};
  for(let cy=0;cy<12;cy++)for(let t=0;t<48000;t+=359){
   c.cy=cy;paintMinnows(g,c,t,reflectionLight,256,256);assert.equal(g.globalAlpha,.67);
  }
 }
 for(const c of ['#ddc46c','#c7e890','#69b3d1','#dcf8ed','#74f1ee'])assert(colors.has(c));
 assert(shapes.size>30,'Dolphins must move through the arc');
}
for(const L of [reflectionLight,stormLight,coastalLight(0)]){
 const g={globalAlpha:.8,fillRect(x,y,w,h){
   assert([x,y,w,h].every(Number.isInteger));
   assert(w>0&&h>0&&this.globalAlpha>=0&&this.globalAlpha<=.8);
 }};
 let visible=0;
 for(let t=0;t<8000;t+=53){
  if(paintWaterGlint(g,20,30,38,t,L))visible++;
  assert.equal(g.globalAlpha,.8);
 }
 assert(visible<80);
 if(L!==stormLight)assert(visible>0);
}
const sprite={x:7,y:11,w:34,h:26};
for(const L of [reflectionLight,stormLight])for(let t=0;t<4500;t+=97){
 const calls=[],g={globalAlpha:.8,drawImage(c,sx,sy,sw,sh,dx,dy,dw,dh){
  assert([sx,sy,sw,sh,dx,dy,dw,dh].every(Number.isInteger));assert(sx===7&&sy>=11&&sy<32&&sw===34&&sh===1);assert(dy>=100&&dw===34&&dh>0&&this.globalAlpha<=.8);calls.push([sy,dy]);
 }};
 assert(reflectSprite(g,null,sprite,50,100,21,t,L,13,7)<=7);assert.equal(g.globalAlpha,.8);
 for(let i=1;i<calls.length;i++){assert(calls[i][0]<calls[i-1][0]);assert(calls[i][1]>calls[i-1][1]);}
 assert(Math.abs(reflectionMotion(t,2,300,L))<=8);
}
const rockSource=(x,y)=>x>=8&&x<=10&&y>=8&&y<=10;
const rockRows=seaReflectionBands(9,10,rockSource);assert.equal(rockRows.length,6);assert(rockRows.some(r=>r.length));
for(const r of rockRows)for(const [x,w,c] of r){assert(x>=0&&x+w<=32&&w>0);assert(/^#[0-9a-f]{6}$/.test(c));}
const planR=createReflectionPlan({sea:[{x:9*32+16,y:10*32+16}],town:STARTER_TOWN,islands:CENTRAL_ISLANDS,buoys:ambience.all,isWater:(x,y)=>x>=0&&y>=0&&x<400&&y<400&&(mask(x,y)===2||x===9&&y===11),rockBands:(x,y)=>seaReflectionBands(x,y,rockSource)});
assert(planR.all.some(r=>r.kind==='rock'));assert(planR.all.some(r=>r.kind==='dock'));assert(planR.all.some(r=>r.kind==='buoy'));
for(const r of planR.all)for(let t=0;t<1200;t+=113){
 const g={globalAlpha:.8,fillRect(x,y,w,h){assert([x,y,w,h].every(Number.isInteger));assert(w>0&&h>0&&this.globalAlpha>=0&&this.globalAlpha<=.8);}};
 paintStaticReflection(g,r,-r.x,-r.y,t,reflectionLight,planR.rockBands);assert.equal(g.globalAlpha,.8);
}
let clips=0,clipRects=0,depth=0;
const clipContext={save(){depth++},restore(){depth--},beginPath(){},rect(x,y,w,h){clipRects++;assert.deepEqual([x,y,w,h],[10,20,256,256]);},clip(){clips++}};
assert(withWaterClip(clipContext,{chunks:[{x:10,y:20,runs:[0,0,256,256]}]},()=>assert.equal(depth,1)));
assert.equal(depth,0);assert.equal(clips,1);assert.equal(clipRects,1);
assert(!withWaterClip(clipContext,{chunks:[]},()=>assert(false)));
assert(a.setWeatherOverride('clear'));a.world(1200,weatherCamera.x,weatherCamera.y,1,true,DAY_MS*.52);
const reflectionReads=maskReads,boats=Array.from({length:40},()=>({x:192,y:128,flags:1,movement:{dir:2}}));
assert.equal(a.drawBoatReflections(boats,1200),24,'Crowd reflection budget');assert.equal(maskReads,reflectionReads);
assert.equal(a.drawBoatReflections([{x:192,y:128,flags:17,movement:{dir:1}}],1200),1,'Ferry reflection');
a.world(1200,weatherCamera.x,weatherCamera.y,2,true,DAY_MS*.52);
assert.equal(a.drawBoatReflections(boats,1200),0,'No surface reflections underwater');
assert(a.setWeatherOverride('auto'));
// Island identities, regional palettes, bounded light and actual sorted draws.
const names=new Set(),regions=new Set();
for(const [x,y] of STARTER_SECTORS){const v=islandIdentity(x,y);names.add(v.name);regions.add(v.theme);assert.equal(v.id,y*3+x);}
assert.equal(names.size,12);assert.equal(regions.size,4);
assert.equal(coastalLight(0).period,'Night');assert.equal(coastalLight(DAY_MS*.24).period,'Dawn');
assert.equal(coastalLight(DAY_MS*.50).period,'Day');assert.equal(coastalLight(DAY_MS*.76).period,'Dusk');
assert.equal(coastalLight(0).color,coastalLight(DAY_MS).color);
const lamps=createCoastalArt();
for(const fraction of [.24,.50,.76,.82,0,.10,.90]){
  const light=coastalLight(DAY_MS*fraction),calls=[],g={globalAlpha:1,globalCompositeOperation:'source-over',fillStyle:'',fillRect(...args){finite(...args);calls.push([this.fillStyle,this.globalAlpha,this.globalCompositeOperation,...args]);}};
  lamps.lantern(g,20,20,light,500,3);
  const base=calls.length;lamps.lampLight(g,20,20,light,500,3);
  assert(calls.some(c=>c[0]==='#40585e'),'Lamp housing stays visible');
  if(light.period==='Night'){assert(calls.some(c=>c[0]==='#fff0b6'));assert(calls.length>base);assert(calls.slice(base).every(c=>c[2]==='screen'));}
  else {assert(!calls.some(c=>c[0]==='#fff0b6'));assert.equal(calls.length,base,'No daytime glow');}
  assert.equal(g.globalAlpha,1);assert.equal(g.globalCompositeOperation,'source-over');
}

for(let t=0;t<DAY_MS;t+=521){const v=coastalLight(t);assert(v.alpha>=0&&v.alpha<=.37);assert(v.night>=0&&v.night<=1);}
const sortTrace=[];a.drawDepth([{y:100,draw:()=>sortTrace.push('tree')},{y:80,draw:()=>sortTrace.push('behind')},{y:120,draw:()=>sortTrace.push('front')}]);
assert.equal(sortTrace.join(','),'behind,tree,front');assert.equal(depthOrder([{y:2},{y:1}])[0].y,1);
let observed=new Set();
for(const [cx,cy] of [[377,305],[388,305],[370,295],[382,330],[335,321],[344,346],[365,313]]){
  const {x,y}=cellCenter([cx,cy]);
  for(const clock of [0,DAY_MS*.24,DAY_MS*.5,DAY_MS*.76]){
    const items=a.world(clock,x,y,0,true,clock);for(const item of items)observed.add(item.kind);
    const villagers=a.town(clock,x,y,0,true);for(const npc of villagers)items.push({y:npc.py,draw:()=>a.drawTownActor(npc)});
    a.drawDepth(items);a.finishWorld();for(const npc of villagers)a.townLabel(npc,npc.job===4?"!":"");
  }
}
assert(observed.has('home')&&observed.has('tree')&&observed.has('lamp')&&observed.has('well')&&observed.has('bench')&&observed.has('cottage')&&observed.has('fence')&&(observed.has('barrel')||observed.has('crate')));
// Work pauses and travel use the same deterministic, continuous road routes.
const schedules=compileTownSchedules(STARTER_TOWN.actors),actions=new Set();
for(const [id,s] of schedules){
 let last=townActivityPose(s,0);
 for(let t=97;t<=s.duration+97;t+=97){
  const pose=townActivityPose(s,t);
  assert(Math.hypot(pose.wx-last.wx,pose.wy-last.wy)<=s.speed*.097+1e-6,'NPC jumps between activities');
  assert.equal(mask(Math.floor(pose.wx/25),Math.floor(pose.wy/25)),1,'NPC leaves authored roads');
  last=pose;actions.add(pose.activity);
 }
 for(const q of s.segments){
  for(let t=0;t<Math.min(9000,q.end-q.start);t+=137){
   let body=0,strokes=0;
   paintTownActivity({fillRect(x,y,w,h){assert([x,y,w,h].every(Number.isFinite));assert(x>=-45&&y>=-45&&x+w<=45&&y+h<=45);strokes++;}}, {px:0,py:0,dir:q.dir,job:s.job,activity:q.activity,activityAge:t},()=>body++);
   assert.equal(body,1);assert(strokes<160);
  }
 }
}
for(const k of ['market','forge','serve','signal','story','load','shells','ballThrow','ballCatch','water','fruit','rest','provisions','saw','hop','butterfly','fish'])assert(actions.has(k),'Missing '+k);
const finn=schedules.get(7),poppy=schedules.get(8);
for(let t=0;t<6400;t+=100){
 const a=townActivityPose(finn,t),b=townActivityPose(poppy,t);
 assert.equal(a.activity,'ballThrow');assert.equal(b.activity,'ballCatch');assert.equal(b.wx-a.wx,25);assert.equal(a.wy,b.wy);
}
const fisher=schedules.get(16),fishing=fisher.segments.find(q=>q.activity==='fish');
assert(fishing.end-fishing.start>=16000);assert.equal(mask(Math.floor(fishing.a.x/25),Math.floor(fishing.a.y/25)+1),2,'Fishing stop must have adjacent water');
// Check the actual animated float pixels in every waiting/reeling phase.
// The pier's boarding slip is nearby but is not the intended fishing water.
for(let t=1000;t<8400;t+=53){
 let float=null;
 paintTownActivity({fillStyle:'',fillRect(x,y,w,h){if(this.fillStyle==='#d69569'&&w===3&&h===3)float=[x+1,y+1];}},{px:0,py:0,dir:0,job:12,activity:'fish',activityAge:t},()=>{});
 assert(float);
 assert.equal(mask(Math.floor((fishing.a.x*1.28+float[0])/32),Math.floor((fishing.a.y*1.28+float[1])/32)),2,'Float landed outside open water');
}
const flowerBeds=new Set(STARTER_TOWN.props.filter(p=>p[2]==='bed').map(([x,y])=>x+':'+y));
for(const q of schedules.get(9).segments.filter(q=>q.activity==='water'))assert(flowerBeds.has(Math.floor(q.a.x/25)+':'+(Math.floor(q.a.y/25)+1)),'Watering stop must face a garden bed');
// All new people are visible on their authored routes and can be clicked.
assert.equal(a.town(0,1862.5,1862.5,0,true).length,0,'No phantom villages in empty sectors');
const {x:cx,y:cy}=cellCenter([377,305]);
for(const actor of STARTER_TOWN.actors){
 const points=actor.path.map(cellCenter);let found=false;
 for(let t=0;t<180000&&!found;t+=733)for(const p of points){
  a.town(t,p.x,p.y,0);const n=a.npcNear(p.x,p.y,actor.job,100+actor.id);
  if(n){assert(n.character.name);assert(n.character.lines.length>=1);assert.equal(a.npcNear(p.x,p.y,actor.job,100+actor.id,n.px,n.py-10),n);
    if(actor.job===4)assert.equal(a.npcNear(p.x,p.y,4,100+actor.id,n.px,n.py-39),n);
    assert.equal(mask(Math.floor(n.wx/25),Math.floor(n.wy/25)),1);found=true;break;}
 }
 assert(found,'NPC not reachable: '+actor.id);
}
const child=STARTER_TOWN.actors.find(n=>n.job===9),p=cellCenter(child.path[0]);let prior=null,moved=false;
for(let time=0;time<16000;time+=100){
 const kid=a.town(time,p.x,p.y,0,true).find(n=>n.village===100+child.id);
 if(!kid){prior=null;continue;}
 if(prior){const d=Math.hypot(kid.wx-prior[0],kid.wy-prior[1]);assert(d<=2.81,'Child jumped');if(d>0)moved=true;}
 prior=[kid.wx,kid.wy];assert.equal(mask(Math.floor(kid.wx/25),Math.floor(kid.wy/25)),1);
}
assert(moved,'Child must walk');
// Residents face the speaker and resume precisely at their paused position.
{
 const {x,y}=cellCenter([375,306]);
 const walk=a.town(17000,x,y,0,true).find(n=>n.character.name==='Holly');
 assert(walk);
 const {wx,wy}=walk;
 a.converse(walk);a.town(67000,x,y,0,true);
 assert.equal(walk.wx,wx);assert.equal(walk.wy,wy);
 assert.equal(walk.activity,'idle');
 a.converse(null);a.town(67000,x,y,0,true);
 assert.equal(walk.wx,wx);assert.equal(walk.wy,wy);
 let resumed=false;
 for(let t=67100;t<79000;t+=225){
  a.town(t,x,y,0,true);
  if(walk.wy!==wy)resumed=true;
 }
 assert(resumed,'Resident never resumed the walk after a conversation');
}
for(const [tx,ty,layer] of [[373,369,0],[366,278,0],[385,301,0],[377,308,0],[170,238,3]]){
 const {x,y}=cellCenter([tx,ty]);
 for(let t=1000;t<25000;t+=743){
  const people=a.town(t,x,y,layer,true),plates=[];
  for(const n of people){
   a.townLabel(n,n.master||n.job===4?'?':'');
   if(n.plateY==null)continue;
   for(const p of plates)assert(Math.abs(n.plateX-p.plateX)>n.plateHalf+p.plateHalf||
    Math.abs(n.plateY-p.plateY)>n.plateHeight+p.plateHeight,'Overlapping labels');
   plates.push(n);
  }
  assert(plates.some(n=>n.service),'Missing local service badge');
 }
}
console.log('Verified repeat petting, paused conversations, service badges and label spacing.');
a.town(0,cx,cy,2);assert.equal(a.npcNear(cx,cy),null);
a.town(0,cx,cy,0);assert.equal(a.npcNear(cx+1000,cy+1000),null);
// Each landing has an active pier, but the captain keeps a clear berth.
// Verify label priority and both kinds of hit target throughout a cast.
for(const island of CENTRAL_ISLANDS){
 const {x,y}=centralPort(island),center=centralCenter(island);
 assert(a.town(0,center.x,center.y,3,true).filter(n=>n.resident).length>=6);
 for(let t=0;t<30000;t+=397){
  const pier=a.town(t,x,y,3,true),captain=pier.find(n=>n.job===3),angler=pier.find(n=>n.resident==='fish');
  assert(captain&&angler);
  assert(captain.px-angler.px>=40,'Fishing walk crossed the ferry landing');
  for(const n of pier)a.townLabel(n,'');
  assert(captain.plateY!=null&&angler.plateY==null,'Passerby name obscured the ferry captain');
  assert.equal(a.npcNear(x,y),captain);
  assert.equal(a.npcNear(x,y,-1,-1,captain.px,captain.plateY),captain);
  const residents=a.town(t,angler.wx,angler.wy,3,true);
  assert(residents.includes(angler));
  assert.equal(a.npcNear(angler.wx,angler.wy,-1,-1,angler.px,angler.py-9),angler);
 }
 const shore=a.town(31000,x,y+25,1,true);
 assert(shore.some(n=>n.resident==='fish'),'Shore activity vanished when viewed from the sea');
 assert.equal(a.npcNear(x,y),null,'Boat has access to land dialogue');
}
for(let layer=0;layer<4;layer++){
  const frames=new Set();
  for(let t=0;t<=CAST_MS;t+=17){
    const p=a.castPose(t,t,layer);
    assert(p.cast&&p.frame>=0&&p.frame<6&&p.extension>=0&&p.extension<=1);
    frames.add(p.frame);a.actor(192,128,layer,true,'You',t,0,0,null,p);
  }
  assert.equal(frames.size,6);
}
assert(!a.fishingPose(CAST_MS,350,CAST_MS,0).cast);
for(const layer of [0,1,2]){
  for(const age of [CAST_MS,CAST_MS+100,CAST_MS+1000,CAST_MS+6000]){
    const pose=a.castPose(age,age,layer);
    assert.equal(pose.frame,5);assert.equal(pose.extension,1);assert.equal(pose.waitAge,age-CAST_MS);
    a.actor(192,128,layer,true,'You',age,0,0,null,pose);
  }
  for(const age of [CAST_MS,CAST_MS+1000,CAST_MS+20000]){
    const pose=a.fishingPose(age,350,age,layer);
    assert(!pose.cast);assert.equal(pose.extension,1);
    a.actor(192,128,layer|4,true,'You',age,0,0,null,pose);
  }
}
// Warm NPC motion uses only its prevalidated authored walking cells.
const townWarmReads=maskReads;
for(let t=0;t<3000;t+=73)a.town(t,cx,cy,0,true);
assert.equal(maskReads,townWarmReads,'NPC motion queried the terrain');
// Warm chunks must not re-query terrain masks for the wave overlay.
a.world(0,cx,cy,0);
const warmReads=maskReads;
for(let t=0;t<1800;t+=31)a.world(t,cx,cy,0);
assert.equal(maskReads,warmReads,'Warm wave overlay must use cached candidates');
// All seated travel directions, all rowing phases, and seated idle.
for(let dir=0;dir<4;dir++)for(let role=0;role<4;role++)for(let t=0;t<1200;t+=95){
  a.actor(192,128,1|(role<<2),true,'',t,0,0,{dir,distance:t/12,moving:true});
  a.actor(192,128,1,true,'',t,0,0,{dir,distance:0,moving:false});
}
// Every idle variation and confirmed transition, including cancellation on teleport.
const idle=new Set();for(let t=0;t<9000;t+=37)idle.add(idleFrame(t));assert.equal(idle.size,3);
for(let from=0;from<3;from++)for(let to=0;to<3;to++)if(Math.abs(from-to)===1){
  const motion={dir:2,distance:0,moving:false};recordLayer(motion,from,0);assert.equal(motion.transition,null);
  recordLayer(motion,to,100);assert.equal(motion.transition.from,from);assert.equal(motion.transition.to,to);
  const duration=transitionDuration(motion.transition);
  for(let t=0;t<duration;t+=17){assert(transitionPose(motion.transition,100+t));a.actor(192,128,to,true,'You',100+t,0,0,motion,null,null,{hat:3,blank:4,line:4});}
  recordLayer(motion,to,100+duration);assert.equal(motion.transition,null);
  recordLayer(motion,from,100+duration+1,true);assert.equal(motion.transition,null);
}
for(let dir=0;dir<4;dir++)for(let layer=0;layer<4;layer++)for(let t=0;t<4500;t+=197)a.actor(192,128,layer,true,'You',t,0,0,{dir,distance:0,moving:false},null,null,{hat:dir});
for(let i=0;i<5;i++)for(let j=0;j<5;j++){
  const look=equipmentLook(i,j);assert(look.blank.shaft&&look.line.color);paintGear({width:64,height:34,getContext:()=>fake()},i,j);
  for(let layer=0;layer<4;layer++){
    a.actor(192,128,layer,true,'You',400,0,0,null,a.castPose(400,400,layer),null,{hat:i%4,blank:i,line:j});
    a.actor(192,128,layer|4,true,'You',1500,0,0,null,a.fishingPose(1500,350,1500,layer),null,{hat:i%4,blank:i,line:j});
  }
}
for(let job=0;job<7;job++)for(let expression=0;expression<2;expression++)a.npcPortrait({width:32,height:32,getContext:()=>fake()},job,expression);
for(let i=0;i<hatStyles.length;i++)a.anglerPortrait({width:40,height:46,getContext:()=>fake()},i);
assert.equal(visualIndex(100,4),3);assert.equal(visualIndex(NaN,4),0);
const trail=createFootprints();trail.advance(600,600,625,600,0,0,()=>1);assert(trail.count()>0);const n=trail.count();
trail.advance(625,600,650,600,1,100,()=>1);assert.equal(trail.count(),n);trail.advance(650,600,680,600,0,100,()=>2);assert.equal(trail.count(),n);
for(let i=0;i<12;i++)trail.advance(600,600,640,600,0,100,()=>1);assert(trail.count()<=24);
trail.draw(fake(),100,0,0,1.28,1000,1000);trail.draw(fake(),3000,0,0,1.28,1000,1000);assert.equal(trail.count(),0);
// Existing cast/fight loops above exercise the seated upper-body crops.
assert.equal(shoreCanvases,1,'One shared shoreline canvas only');
assert.equal(shoreWrites,bakedShoreWrites,'Shoreline must never be rasterized again');
assert(shoreBlits>0,'Shared coastline texture must be reused');
// Two fixed cached atlases were added: characters (256x1120) and named fish
// (190x420). The existing chunk pool and shoreline atlas caps stay unchanged.
assert(canvases<=21,'Canvas allocation cap exceeded');
console.log('Renderer smoke passed; '+canvases+' allocated canvases including atlas; '+draws+' finite draw calls.');

// Every chunk samples the same periodic ocean atlas. Base strips must
// cover the sheet exactly once. Translucent highlights stay inside it.
const seaCoverage=new Uint8Array(512*192);
paintSeaTexture((x,y,w,h,c)=>{
  assert([x,y,w,h].every(Number.isInteger));
  assert(x>=0&&y>=0&&w>0&&h>0&&x+w<=512&&y+h<=192);
  assert(/^#[a-f0-9]{6}([a-f0-9]{2})?$/.test(c));
  if(c.length===7)for(let v=y;v<y+h;v++)for(let u=x;u<x+w;u++)seaCoverage[v*512+u]++;
});
assert(seaCoverage.every(n=>n===1));
for(const beach of [false,true]){
  let details=0;
  for(let y=250;y<400;y++)for(let x=250;x<400;x++)paintVerge((u,v,w,h)=>{
    assert(u>=0&&v>=0&&w>0&&h>0&&u+w<=32&&v+h<=32);
    details++;
  },x,y,beach);
  assert(details>0);
}
for(let x=8;x<=76;x++){
  const floor=new Uint8Array(1024);
  paintDepthBands((u,v,w,h,color)=>{
    assert(u>=0&&v>=0&&w>0&&h>0&&u+w<=32&&v+h<=32);
    assert(trenchSurfaceColors.includes(color));
    for(let j=v;j<v+h;j++)for(let i=u;i<u+w;i++)floor[j*32+i]++;
  },x,42,trenchSurfaceColors);
  assert(floor.every(n=>n===1));
}
// Both dive areas should fade continuously into open water before the
// last tile's edge. Inspect the generated contour pixels under the ripples.
for(const [cx,cy,radius] of [[ABYSS_CELL.x,ABYSS_CELL.y,ABYSS_CELL.radius],[...PRACTICE_REEF.center,PRACTICE_REEF.radius]]){
 const tones=new Set();
 for(let dx=0;dx<=radius;dx++){
  const contour=groundRaster(r=>paintTrenchSurface({
   fillRect(x,y,w,h){if(h>1)r(x,y,w,h,this.fillStyle);}
  },0,0,cx+dx,cy,917));
  assert(contour.every(c=>/^#[0-9a-f]{8}$/.test(c)));
  if(dx===radius)assert(contour.every(c=>c.endsWith('00')));
  if(dx===0)assert(parseInt(contour[16*32+16].slice(-2),16)>160);
  for(const c of contour)tones.add(c);
 }
 assert(tones.size>=8);
}
// Schools and kelp must stay in their chunk throughout the swim cycle.
{
 const positions=new Set(),water={globalAlpha:.9,fillRect:finite};
 const deep=createDeepArt((w,h)=>({w,h}),(g,s,x,y,k=1)=>{
  assert(x>=0&&y>=0&&x+s.w*k<=256&&y+s.h*k<=256);
  if(s.w===12)positions.add(Math.round(x));
 });
 for(let i=0;i<512;i++){
  const anchors=[];
  deep.paintTile(water,i%8*32,(i>>3)%8*32,62,42,i,anchors,noop);
  for(const a of anchors)for(let t=0;t<20000;t+=257){
   deep.animate(water,a,0,0,t,256,256);
   assert.equal(water.globalAlpha,.9);
  }
 }
 assert(positions.size>135);
}
console.log('Ocean atlas and depth contour coverage and coastal detail bounds verified.');
