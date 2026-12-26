import {serviceCharacter,captainCharacter,merchantCharacter,innCharacter,specialistCharacter} from './service-dialogue.js';
import {brokenLeader,escapeWake} from './escape-motion.js';
import {paintGrounds,surface,berthArt} from './grounds.js';
import {visualTerrainMask} from './world-layout.js';
// Client-only pixel art. All artwork is rasterized once into a shared atlas.
// Nothing here reads/writes network state, collision, or game rules.
import { fishFamily } from './fish-visuals.js';
import villageServices from './village-services.json' with {type:'json'};
import taverns from './taverns.json' with {type:'json'};
import specialistData from './specialists.json' with {type:'json'};
import {createSpeciesArt} from './species-art.js';
import { createDeepArt } from './deep-art.js';
import {fishRun,haulPose,swimSprite,paintDisplacement} from './line-motion.js';
import { createBossArt, drawRegionalWake, landingDuration } from './boss-art.js';
import {bossBySpecies} from './boss-catalog.js';
import {roamerBySpecies} from './roamer-ui.js';
import { coastalThemes, coastalMix, coastalLight, islandIdentity, createCoastalArt, depthOrder, gullPose, GULL_COUNT, waveMotion } from './coastal-art.js';
import { hatStyles, visualIndex, equipmentLook, idleFrame, transitionPose, paintSplash, createAnglerSprites, paintSkiff } from './character-art.js';
import {paintResidentialLot,houseFrame,schoolHouseRole} from './settlement-art.js';
import { createVillageFillArt, cottageLook } from './village-fill.js';
import {courtAt,paintBanner,paintSchoolCourt,paintCourt,paintHall,paintHallLights,createSigns,civicFrame} from './civic-art.js';
import {LANDMARK_WIDTH,LANDMARK_HEIGHT,landmarkTheme,paintLandmark,paintLandmarkLights} from './landmark-art.js';
import {FOREST_W,FOREST_H,paintForestTree,paintGardenTree} from './forest-art.js';
import {paintFlag} from './ambient-art.js';
import {createVillageGroundPlan,paintVillageRoad,paintVillageGrass,paintVerge,paintVillagePlot,paintVillageDoorstep,villageGreen,paintMarketGround} from './village-ground.js';
import {createDomesticPlan,domesticItems,paintDomesticAnimal,paintDomesticFixture} from './domestic-art.js';
import {createWildlifePlan,visibleWildlife,paintWildlife} from './wildlife-art.js';
import {paintQuayDetail,paintDeck,paintPierRamp} from './quay-art.js';
import {createGullPlan,visibleCoastalGulls,createGullArt,paintGullSplash} from './gull-art.js';
import {createSceneryIndex,visibleScenery,createSceneryQuery,createChunkWindow} from './scenery-index.js';
import {createVegetationPlan,vegetationDensity,paintUnderstory,paintWildGround} from './vegetation-art.js';
import {createAmbientPlan,ambientVisible,paintAmbient,windAt,windFrame} from './ambient-art.js';
import {createShadowPlan,paintShadowChunk} from './shadow-art.js';
import {WEATHER_MODES,weatherAt,paintWeather,paintRainImpact} from './weather-art.js';
import {reflectionWater,waterRectangles,withWaterClip,createReflectionPlan,paintStaticReflection,paintWaterGlint,paintMinnows,reflectSkiff} from './reflection-art.js';
import {anglerRig,rigTransform,ferryTransform,paintWake,paintWaterContact,paintScarf,paintRainGear,paintDiveLoad} from './angler-motion.js';
import {seaReflectionBands} from './landform-art.js';
import { STARTER_SECTORS, HARBOR_SECTORS, districtCenter, districtCell, mainland, pierPart, arterialRoad, ISLAND_BOUNDS, beachBand, ridgeHeight, palmCell, oceanRock, STARTER_TOWN, starterProp, cellCenter, STARTER_DOCKS, starterDockAtRow, aimShorePose } from './world-layout.js';
import { paintIslandSurface, paintTrenchSurface, createPalmArt, starterShoreBand } from './island-art.js';
import {coastPattern,paintCoastPattern} from './shoreline-art.js';
import {CENTRAL_ISLANDS,centralCell,centralHeight,centralShape,centralBounds,centralBeach,centralPort,centralShop,centralShoalAt,walkLayer} from './central-islands.js';
import {NPCS,masterPosition,masterHomeAt} from './masters.js';
import {createMasterArt} from './master-art.js';
import {createSchoolArt,paintSchoolTurf,paintSchoolGround,paintGroundPatch} from './school-art.js';
import {paintTownsperson,townColours} from './civilian-art.js';
import {createResidents} from './residents.js';
import {mainlandLines} from './resident-talk.js';
import {headVoice} from './harbor-voices.js';
import {STARTER_ECONOMIES} from './starter-economy-ui.js';
import {createTownLabels,serviceKind} from './town-labels.js';
import {createPetCare} from './pet-care.js';
import {compileTownSchedules,townActivityPose,serviceActivity,paintTownActivity} from './town-activity.js';
import {paintSeaTexture,paintSeaDepth,reefCell,paintReef,paintOceanRock,visibleOffshoreBirds} from './ocean-art.js';
const TILE = 32, CHUNK = 8, LIMIT = 16, SCALE = 1.28;

export const CAST_MS = 760;
const hash = (x,y) => (Math.imul(x+17, 374761393) ^ Math.imul(y+31, 668265263)) >>> 0;
const canvas = (w,h) => Object.assign(document.createElement('canvas'), {width:w,height:h});

export function createWorldArt(ctx, mask, village, renderMode='cached') {
  // The reference and isolated cache modes are available for comparisons.
  const cacheScenery=renderMode==='scenery'||renderMode==='cached';
  const cacheChunks=renderMode==='chunks'||renderMode==='cached';
  const cachePaths=renderMode==='paths'||renderMode==='cached';
  let W = 384, H = 256;
  const masterArt=createMasterArt(),speciesArt=createSpeciesArt(),schoolArt=createSchoolArt();
  const atlas = canvas(512,1280), a = atlas.getContext('2d');
  // Reuse gaps around tall roofs and narrow strips in the shared atlas.
  const skyline=new Uint16Array(atlas.width);
  function sprite(w,h,paint) {
    let ax=0,ay=atlas.height;
    for(let x=0;x+w<=atlas.width;x++){
      let y=0;
      for(let u=x;u<x+w;u++){
        if(skyline[u]>=ay){x=u;y=ay;break;}
        y=Math.max(y,skyline[u]);
      }
      if(y<ay){ax=x;ay=y;if(!ay)break;}
    }
    if(ay+h>atlas.height)throw Error('Pixel atlas overflow');
    skyline.fill(ay+h,ax,ax+w);
    const s={x:ax,y:ay,w,h};
    a.save();a.translate(ax,ay);a.beginPath();a.rect(0,0,w,h);a.clip();
    const r=(x,y,w,h,c)=>{a.fillStyle=c;a.fillRect(x,y,w,h);};
    // Integer scanlines preserve hard, hand-pixeled diagonals without AA.
    const poly=(points,c)=>{
      const min=Math.min(...points.map(p=>p[1])),max=Math.max(...points.map(p=>p[1]));
      for(let y=min;y<max;y++){
        const xs=[];
        for(let i=0,j=points.length-1;i<points.length;j=i++){
          const [x0,y0]=points[j],[x1,y1]=points[i];
          if((y0>y+.5)!==(y1>y+.5)) xs.push(x0+(y+.5-y0)*(x1-x0)/(y1-y0));
        }
        xs.sort((u,v)=>u-v);
        for(let i=0;i+1<xs.length;i+=2){const l=Math.ceil(xs[i]-.5),rr=Math.ceil(xs[i+1]-.5);if(rr>l)r(l,y,rr-l,1,c);}
      }
    };
    paint(r,poly);a.restore();return s;
  }
  function blit(g,s,x,y,scale=1){g.drawImage(atlas,s.x,s.y,s.w,s.h,Math.round(x),Math.round(y),s.w*scale,s.h*scale);}
  const blitPlant=(g,s,x,y,w,h)=>g.drawImage(atlas,s.x,s.y,s.w,s.h,x,y,w,h);
  const sea=sprite(512,192,paintSeaTexture);
  function paintSea(g,sx,sy,x,y){
    g.drawImage(atlas,sea.x+(x%16)*TILE,sea.y+(y%6)*TILE,TILE,TILE,sx,sy,TILE,TILE);
    paintSeaDepth(g,sx,sy,x,y);
  }

  // Three reusable inland grass tiles replace the old 48 hard-edged coast
  // variants. Coast bands are baked from actual neighbours into cached chunks.
  const land=Array.from({length:3},(_,v)=>sprite(32,32,r=>{
    r(0,0,32,32,['#8b9d61','#90a36a','#8da166'][v]);
    for(let i=0;i<16;i++){
      const h=hash(i+v*17,17),x=2+h%29,y=2+((h>>>9)%29);
      r(x,y,2+(h%2),1,i%3?'#a8b779':'#718951');
      if(i%4===0)r(x+1,y-1,1,1,'#c8c58a');
    }
  }));
  // Real mainland edge, not twelve separate island stamps. A reusable
  // 3x3-neighborhood atlas rounds the sand bands at the actual cell seam.
  // Bake only patterns present on Ternhaven, once at initialization.
  const nearX=[-1,1,0,0,-1,1,-1,1],nearY=[0,0,-1,1,-1,-1,1,1];
  const shore=canvas(512,1024),sg=shore.getContext('2d'),coastTiles=new Map(),bakedPatterns=new Set();
  sg.imageSmoothingEnabled=false;
  function bakeCoast(pattern){
    if(bakedPatterns.has(pattern))return;
    bakedPatterns.add(pattern);
    paintCoastPattern(sg,pattern,(pattern%16)*TILE,Math.floor(pattern/16)*TILE);
  }
  const dryShape=(x,y)=>mainland(x,y)||Boolean(centralShape(x,y));
  const centralRock=(x,y)=>centralCell(x,y)?.kind==='rock';
  for(const bounds of [ISLAND_BOUNDS,...centralBounds])for(let y=Math.max(0,bounds.top-2);y<=Math.min(399,bounds.bottom+2);y++)for(let x=Math.max(0,bounds.left-2);x<=Math.min(399,bounds.right+2);x++){
    if(pierPart(x,y)||['pier','slip'].includes(centralCell(x,y)?.kind))continue;
    const pattern=coastPattern(x,y,dryShape);
    if(pattern===0||pattern===511)continue;
    bakeCoast(pattern);
    const dry=Boolean(pattern&16),waves=[];
    if(!dry&&hash(x,y)%3===0){
      let best=-1,score=-Infinity;
      for(let i=0;i<8;i++){
        const d=dryShape(x+nearX[i],y+nearY[i])?(i<4?2:1):-1;
        if(d>score){score=d;best=i;}
      }
      if(best>=0&&score>0)waves.push([6,6,best,hash(x,y)%6]);
    }
    coastTiles.set(y*400+x,{pattern,land:dry,band:true,waves});
  }
  function coastTile(x,y){return coastTiles.get(y*400+x)||null;}
  function paintCoast(g,x,y,sx,sy,tile,m){
    if(tile?.band&&tile.land===(m===1||m===8||m===0)&&m!==3&&m!==10){
      g.drawImage(shore,(tile.pattern%16)*TILE,Math.floor(tile.pattern/16)*TILE,TILE,TILE,sx,sy,TILE,TILE);
    }
  }
  const dock=Array.from({length:3},(_,v)=>sprite(32,32,r=>paintDeck(r,v)));
  const boarding=sprite(32,32,r=>paintDeck(r,1,true));
  // Moored sister ship of the steamer on the water.
  const ferry=sprite(96,32,(r,p)=>{
    const ink='#192d40',cream='#ffe7ac',paint='#267483',teak='#9e5337',red='#e55237';
    p([[1,16],[80,16],[95,12],[91,22],[79,29],[9,29]],ink);
    p([[3,17],[78,17],[93,14],[88,21],[77,27],[10,27]],teak);
    p([[4,17],[81,17],[93,14],[90,18],[79,21],[6,21]],cream);
    r(8,22,76,2,paint);r(10,25,69,2,red);r(13,26,55,1,'#8d3e33');
    for(const x of [9,17,25,62,70,78]){
      r(x,12,1,5,ink);r(x,12,7,1,cream);r(x,17,2,2,ink);
    }
    r(21,2,8,13,ink);r(22,3,6,10,red);r(22,5,6,3,cream);r(20,1,10,2,ink);
    r(26,8,36,10,ink);r(27,9,34,9,cream);r(24,7,40,3,ink);
    r(25,7,38,2,paint);r(27,6,34,1,'#63c4b2');
    for(let x=29;x<59;x+=8){
      r(x,11,6,5,ink);r(x+1,12,4,3,'#407c90');r(x+1,12,2,2,'#98d7cc');
    }
    r(44,1,2,6,ink);r(46,1,10,4,red);r(46,1,8,1,'#ff9960');
    r(68,2,2,15,ink);r(70,2,12,4,'#fba332');r(70,2,6,1,cream);
    for(const x of [17,64]){
      r(x,19,8,8,ink);r(x+1,19,6,7,red);r(x,20,8,5,red);
      r(x+3,19,2,7,cream);r(x,22,8,2,cream);r(x+2,21,4,3,ink);
    }
    r(6,29,24,1,'#b4f4db');r(34,30,30,1,'#72cfc7');r(69,29,13,1,'#d6ffdd');
  });
  const homes=Array.from({length:7},(_,job)=>job===4?null:sprite(LANDMARK_WIDTH,LANDMARK_HEIGHT,(r,p)=>paintLandmark(r,p,job,0)));
  const banners=[0,1,2,3].map(t=>sprite(14,30,r=>paintBanner(r,t)));
  const elders=[0,1,2].map(t=>sprite(108,96,(r,p)=>paintHall(r,p,t))),signs=createSigns(sprite);
  const forestArt=Array.from({length:3},(_,v)=>Array.from({length:3},(_,f)=>sprite(FOREST_W,FOREST_H,(r,p)=>paintForestTree(r,p,v,f))));
  // Fruit trees and pines have the same palette in every district.
  // Bake each wind pose once and reuse it across the theme tables.
  const treePoses=(type,theme=0)=>Array.from({length:3},(_,f)=>
    sprite(19,23,(r,p)=>paintGardenTree(r,p,type,f,theme)));
  const orchard=treePoses(1),pine=treePoses(2);
  const tree=coastalThemes.map((_,theme)=>[treePoses(0,theme),orchard,pine]);
  const props=Array.from({length:4},(_,v)=>sprite(14,14,(r,p)=>{
    if(v===0){r(1,5,12,8,'#73573d');r(2,6,10,6,'#c09966');r(2,6,10,1,'#edd2a0');r(4,8,1,4,'#8c6b4b');r(9,8,1,4,'#8c6b4b');r(2,11,10,1,'#896347');}
    if(v===1){r(4,3,7,10,'#6b5140');r(5,4,5,8,'#bc9160');r(4,5,7,1,'#493f37');r(4,10,7,1,'#493f37');r(5,3,5,1,'#e2bf88');}
    if(v===2){p([[1,10],[4,5],[9,4],[13,8],[12,12],[3,12]],'#607a70');p([[3,9],[5,5],[9,5],[11,8],[8,9]],'#9eb2a0');r(5,10,5,1,'#7e9383');}
    if(v===3){r(2,9,10,4,'#768e54');for(let i=0;i<4;i++){r(3+i*2,5+(i%2)*2,1,6,'#527c54');r(2+i*2,5+(i%2)*2,2,2,i%2?'#e3bc79':'#f3d898');}}
  }));
  const sign=sprite(15,13,r=>{
    r(6,3,3,10,'#4c3836');r(7,3,1,10,'#ce9353');
    r(0,0,13,8,'#513a36');r(13,2,2,4,'#513a36');r(1,1,11,6,'#e7ad65');r(1,1,10,1,'#ffe5ac');
    r(3,3,7,2,'#235563');r(6,2,3,4,'#235563');r(3,2,1,4,'#235563');r(8,3,1,1,'#fff5cd');
  });
  // Sprite actor palettes encode the existing self/role colors, not new roles.
  const {people,anglers,seated,hats,casts,castHands,diver}=createAnglerSprites(sprite);
  // Town NPCs have their own silhouettes and occupation props, not player IDs.
  const towns=townColours.map((colours,job)=>colours&&Array.from({length:2},(_,dir)=>
    Array.from({length:job<9?5:3},(_,frame)=>sprite(25,25,r=>paintTownsperson(r,job,dir,frame)))));
  // Wider two-layer hulls: the rear hull/bench sits behind the seated angler,
  // and the near gunwale is composited over their tucked legs.
  const hulls=front=>Array.from({length:4},(_,dir)=>sprite(34,26,(r,p)=>paintSkiff(r,p,dir,front)));
  const skiffs=hulls(false),skiffRail=hulls(true);
  // Bent knees and boots at seat height. These remain behind the near rail.
  const seatLegs=Array.from({length:4},(_,dir)=>sprite(20,10,(r,p)=>{
    if(dir===1||dir===2){
      const sign=dir===1?-1:1,k=10+sign*5;
      p([[7,1],[12,1],[k+2,4],[k+1,7],[k-2,7],[k-3,5]],'#34494e');
      r(k-2,6,5,2,'#293c40');r(k-1,5,3,1,'#647575');
      p([[8,2],[13,2],[k+2,6],[k+1,9],[k-2,9],[k-3,7]],'#465b60');
      r(k-2,8,5,2,'#293c40');
    }else{
      r(5,1,4,5,'#3e5358');r(11,1,4,5,'#3e5358');
      r(4,4,5,2,'#607477');r(11,4,5,2,'#607477');
      r(4,6,5,3,'#293c40');r(11,6,5,3,'#293c40');
    }
  }));
  // Low, broken ripples. A transparent trough picks up the changing
  // blue/green of the local water instead of stamping a flat dark line.
  const ripple=Array.from({length:6},(_,f)=>sprite(22,8,r=>{
    const x=[1,1,2,2,3,4][f],y=[3,3,2,2,3,4][f],len=[5,8,11,12,9,4][f];
    r(x,y+1,len+1,1,'#04366038');r(x+len+1,y+2,4,1,'#0436602e');
    r(x,y,len,1,'#7cdad758');r(x+len,y+1,4,1,'#92ead765');
    if(f===2||f===3){
      r(x+4,y-1,5,1,'#a8fff08a');r(x+2,y,7,1,'#baf7ea6e');
      r(x+len+6,y+1,2,1,'#d0f9ed94');
    }
    if(f>=3)r(x-1,y+3,4,1,'#a6f5df61');
  }));
  const foam=Array.from({length:8},(_,dir)=>Array.from({length:6},(_,f)=>sprite(20,20,r=>{
    const n=nearX[dir],m=nearY[dir],tx=-m,ty=n;
    const offset=[-2,-1,1,3,2,0][f],length=[9,13,15,17,16,10][f];
    const col=['#a9f5dd88','#b8fbe8a6','#d8fff0d9','#fffdeb','#ccfce3c9','#b6f2dc80'][f];
    for(let k=-(length>>1);k<=length>>1;k++){
      if(f>=4&&(k+f)%4===0)continue;
      const crest=offset+Math.round(Math.cos(k*.45)*1.4);
      const x=10+Math.round(n*crest+tx*k*.8),y=10+Math.round(m*crest+ty*k*.8);
      r(x,y,1,1,col);
      if(f===2||f===3){
        r(x-n,y-m,1,1,'#b5f8e5c9');
        if(k%3===0)r(x+n,y+m,1,1,'#fffde3');
      }
      if(k%4===0)r(x-n*3,y-m*3,1,1,'#c7ffe8a3');
    }
  })));
  // Reflected, broken V shapes keep the foam behind the transom.
  const wake=Array.from({length:4},(_,dir)=>Array.from({length:3},(_,f)=>sprite(28,20,r=>{
    const side=dir===1||dir===2;
    for(const s of [-1,1])for(let k=0;k<5;k++){
      const d=f+k*3,spray=s*(6+k);
      const x=side?(dir===1?d:24-d):12+spray;
      const y=side?10+s*(4+k):(dir===0?16-d:d);
      r(x,y,4,1,k<2?'#dcfff2':'#a4f8e2aa');
      r(x+(s<0?1:0),y+s,2,1,'#83dedbbc');
      if(k%2===1)r(x+2,y-2*s,2,1,'#dfffe5c0');
    }
  })));
  // Four ordinary silhouettes; the leviathan has separate phase art.
  const fish=Array.from({length:4},(_,family)=>Array.from({length:5},(_,f)=>sprite(38,20,(rawR,rawP)=>{
    const r=(x,y,w,h,c)=>rawR(38-x-w,y,w,h,c),p=(points,c)=>rawP(points.map(([x,y])=>[38-x,y]),c);
    const [dark,mid,light,belly]=[
      ['#326169','#679b91','#d1bd7d','#a5b997'],
      ['#294b62','#568aa6','#b9d4d5','#d1dcc9'],
      ['#744b45','#be765f','#e7b77f','#f1ce9f'],
      ['#3c5353','#759968','#b7c47e','#ccd3a1']
    ][family],t=[0,2,4,1,-2][f];
    if(family===1){ // long silver dart
      p([[1,4+t],[9,8],[17,7],[28,6],[34,8],[38,10],[34,12],[28,14],[17,13],[9,12],[1,16-t],[4,10]],dark);
      p([[10,9],[22,8],[30,8],[35,10],[30,12],[20,12],[11,11]],mid);
      p([[15,8],[21,3],[24,7],[25,8]],dark);p([[17,12],[22,16],[25,13]],dark);
      r(17,9,13,1,light);r(19,11,10,1,belly);r(32,9,2,2,'#203740');r(32,9,1,1,'#f4dfb0');
    }else if(family===2){ // broad copper body
      p([[1,3+t],[10,8],[15,3],[24,1],[31,3],[37,8],[37,12],[31,17],[24,19],[15,17],[10,12],[1,17-t],[4,10]],dark);
      p([[11,9],[17,4],[24,3],[30,5],[35,9],[34,13],[29,16],[22,17],[16,14]],mid);
      p([[16,11],[24,13],[34,11],[31,15],[25,17],[20,16]],belly);
      for(const x of [18,23,28]){r(x,5,2,6,light);r(x+1,11,1,2,dark);}
      r(32,7,2,2,'#203740');r(32,7,1,1,'#fff0b8');
    }else if(family===3){ // moss-colored spiny fish
      p([[1,4+t],[10,8],[14,6],[16,2],[19,5],[22,1],[24,5],[27,2],[30,6],[35,7],[38,10],[34,14],[26,17],[17,16],[10,12],[1,16-t],[4,10]],dark);
      p([[10,9],[16,7],[26,6],[33,8],[35,11],[30,14],[22,15],[16,13]],mid);
      p([[16,11],[24,12],[33,11],[29,14],[22,15],[18,13]],belly);
      for(const [x,y] of [[17,8],[22,6],[26,9],[20,12],[29,12]])r(x,y,2,1,light);
      r(32,8,2,2,'#203740');r(32,8,1,1,'#f5d18a');
    }else{
      p([[1,4+t],[10,8],[15,6],[20,3],[29,4],[36,8],[37,11],[33,15],[24,17],[17,16],[10,12],[1,16-t],[4,10]],dark);
      p([[10,9],[17,6],[25,5],[31,6],[35,9],[34,13],[30,15],[21,15],[15,12]],mid);
      p([[15,11],[24,12],[33,11],[31,14],[23,15],[17,13]],belly);p([[17,7],[21,2],[25,3],[25,6]],dark);p([[19,13],[24,18],[26,14]],dark);
      r(21,7,7,1,light);r(18,9,5,1,light);r(25,10,3,1,dark);r(31,7,2,2,'#203740');r(31,7,1,1,'#f5d18a');r(35,11,2,1,dark);
    }
  })));
  const npcPortrait=masterArt.townPortrait;
  function anglerPortrait(target,style=0){
    const g=target.getContext('2d');g.imageSmoothingEnabled=false;g.clearRect(0,0,target.width,target.height);
    const s=people[1][0][0],scale=Math.max(1,Math.floor(Math.min(target.width/s.w,target.height/s.h))),x=Math.floor((target.width-s.w*scale)/2),y=Math.floor((target.height-s.h*scale)/2);
    blit(g,s,x,y,scale);blit(g,hats[visualIndex(style,hats.length)],x+s.hatX*scale,y+s.hatY*scale,scale);
  }
  const deepArt=createDeepArt(sprite,blit),bossArt=createBossArt(sprite,blit),coastArt=createCoastalArt(),palms=createPalmArt(sprite),gullArt=createGullArt(sprite,blit);
  let light=coastalLight(0),visibleLamps=[],visibleGulls=[],lightNow=0,skyView=null,weatherOverride='auto',reflectionView=null;
  function setWeatherOverride(mode){if(!WEATHER_MODES.includes(mode))return false;weatherOverride=mode;return true;}
  function fishPortrait(target,weight,species){
    const g=target.getContext('2d');g.imageSmoothingEnabled=false;g.clearRect(0,0,target.width,target.height);
    if(weight===1000000){bossArt.portrait(g,target.width,target.height);return;}
    if(speciesArt.portrait(g,species,target.width,target.height))return;
    const s=fish[fishFamily(weight)][0],scale=Math.max(1,Math.min(3,Math.floor(Math.min(target.width/s.w,target.height/s.h))));
    blit(g,s,(target.width-s.w*scale)/2,(target.height-s.h*scale)/2,scale);
  }

  // The bounded chunk cache keeps static terrain/decoration off the frame's draw loop.
  const chunks=new Map(),pool=[];let submerged=false;
  const inside=(x,y)=>x>=0&&y>=0&&x<400&&y<400;
  const tileMask=(x,y)=>inside(x,y)?visualTerrainMask(mask(x,y),x,y):0;
  const villageGround=createVillageGroundPlan(STARTER_TOWN,tileMask,beachBand,ridgeHeight,pierPart);
  const vegetation=createVegetationPlan(tileMask,villageGround),seenScenery=new Set();
  const domestic=createDomesticPlan(STARTER_TOWN,villageGround,tileMask,beachBand,ridgeHeight,pierPart,vegetation),seenDomestic=new Set();
  const pets=createPetCare(),townSigns=createTownLabels(ctx);
  const wildlife=createWildlifePlan(STARTER_TOWN,villageGround,tileMask,beachBand,ridgeHeight,pierPart,vegetation,domestic),seenWildlife=new Set();
  const gullPlan=createGullPlan(tileMask,villageGround,vegetation);
  const ambientPlan=createAmbientPlan(STARTER_TOWN,CENTRAL_ISLANDS,tileMask,cottageLook,masterHomeAt,vegetation,wildlife,domestic),seenAmbient=new Set();
  const shadowPlan=createShadowPlan({vegetation:vegetation.all,buildings:vegetation.buildings,town:STARTER_TOWN,islands:CENTRAL_ISLANDS,bounds:ISLAND_BOUNDS,centralBounds,ridgeHeight,centralCell,oceanRock:()=>false,cottageLook,masterHomeAt});
  const isReflectionWater=(x,y)=>reflectionWater(tileMask(x,y),centralCell(x,y),pierPart(x,y),false);
  const reflectionPlan=createReflectionPlan({sea:shadowPlan.all.filter(c=>c.kind==='sea'),town:STARTER_TOWN,islands:CENTRAL_ISLANDS,buoys:ambientPlan.all,isWater:isReflectionWater,rockBands:(x,y)=>seaReflectionBands(x,y,oceanRock)}),seenReflections=new Set();
  function understory(g,sx,sy,x,y,zone,theme){
    const density=vegetationDensity(x,y,vegetation.near(x,y));
    paintUnderstory((u,v,w,h,c)=>{g.fillStyle=c;g.fillRect(sx+u,sy+v,w,h);},x,y,zone,theme,density);
  }
  // Wave anchors are computed at startup and copied into each cached chunk.
  // No terrain-mask queries or contour calculation in the frame loop.
  function waveCandidate(c,x,y,sx,sy,m,h,tile){
    if(submerged&&m===6){if(h%4===0)c.waves.push([sx+h%22,sy+4+((h>>>8)%22),2,0,h>>>12]);return;}
    if(tile?.waves.length&&!tile.land&&!(m&9)){
      for(const [wx,wy,dir,phase] of tile.waves)c.waves.push([sx+wx,sy+wy,1,dir,(phase+(hash(Math.floor(x/50),Math.floor(y/50))%6))%6]);
    }else if((m&2)&&!tile?.band&&h%3!==1){
      // Long travel lanes are baked only where the adjacent cell is also
      // open water and within this chunk. Keep the entire crest off land.
      const next=sx<=(CHUNK-2)*TILE?tileMask(x+1,y):0;
      const span=(next===2||next===6)&&!coastTile(x+1,y)?.band&&!berthArt(x+1,y)?38:6;
      c.waves.push([sx+h%4,sy+5+((h>>>8)%15),0,0,h>>>12,span]);
    }
  }
  const fillArt=createVillageFillArt(sprite,blit,blitPlant);
  const roadAt=(x,y)=>villageGround.pathAt(x,y)||pierPart(x,y)==='pier';
  function paintRoad(g,x,y,sx,sy){
    const path=villageGround.pathAt(x,y);
    if(path)paintVillageRoad((u,v,w,h,color)=>{g.fillStyle=color;g.fillRect(sx+u,sy+v,w,h);},path);
  }
  const ignoreDecor=()=>{};
  function paintVillage(g,x,y,sx,sy,seed,theme,decor){
    const prop=starterProp(x,y);if(!prop)return;
    const [, ,kind,v]=prop,palette=coastalThemes[theme];
    if(courtAt(x,y)&&(kind==='tree'||kind==='bed'))return;
    const rect=(u,z,w,h,c)=>{g.fillStyle=c;g.fillRect(sx+u,sy+z,w,h);};
    if(kind==='home'||kind==='cottage'){
      paintGroundPatch(rect,16,24,15,7,['#a09472','#b3a17a','#d5c098'],seed);
      paintVillageDoorstep(rect);
      if(kind==='home'){
        const size=civicFrame(x,y);
        decor('home',16-size.w/2,29-size.foot,{job:v,theme:landmarkTheme(y),...size});
      }
      else {
        const look=cottageLook(x,y,seed,v),size=houseFrame(x,y,false,vegetation.buildings);
        decor('cottage',16-size.w/2,29-size.foot,{variant:look.variant,theme:look.theme,...size});
        // Bake small, purposeful yards. No props across the door or road;
        // no new blocked cells. Props are restricted to their work district.
        if(look.district==='orchard'){
          rect(1,23,7,7,'#88724c');rect(2,24,5,5,'#a6915f');
          for(let i=0;i<3;i++)rect(2+i*2,24+i%2,1,3,'#69894e');
          if(seed%3===0)decor('barrel',23,19);
        }else if(look.district==='quay'){
          decor(seed%2?'barrel':'crate',23,19);
          rect(2,23,5,5,'#9b8059');for(let i=0;i<3;i++)rect(2+i*2,24,1,4,'#c9b68c');
        }else if(seed%3===0){
          rect(1,24,7,5,'#86694c');rect(2,25,5,3,'#6b8350');rect(3,24,3,1,palette.flower);
        }
      }
    }else if(kind==='tree'){
      const soil=beachBand(x,y)?['#c2ab7e','#d4b98c','#efd5a4']:['#738557','#8d9462','#b3b67a'];
      paintGroundPatch(rect,16,25,11,5,soil,seed);rect(12,25,5,1,'#796849');
      // Tree crowns and exact foot positions come from the shared vegetation index.
    }
    else if(kind==='bed'){
      paintGroundPatch(rect,16,8,14,6,['#98865b','#806443','#b3996b'],seed);
      for(let i=0;i<7;i++){const u=5+i*3,z=5+((seed>>>i)%4);rect(u,z,1,5,'#59864c');rect(u-1,z,3,2,[palette.flower,'#f5cd7d','#d5b09d'][(seed+i)%3]);rect(u,z-1,1,2,'#e4d2a3');}
      decor('fence',4,10);
    }else if(kind==='stall'){paintGroundPatch(rect,16,24,14,7,['#9b9167','#b4a37b','#c9b588'],seed);decor('stall',1,0,{variant:v});}
    else if(kind==='lamp')decor('lamp',12,8);
    else if(kind==='sign')decor('sign',x===364&&y===370?14:1,1);
    else if(kind==='well'){if(!courtAt(x,y))paintGroundPatch(rect,16,25,14,6,['#858874','#a8aa97','#c5bda5'],seed);decor('well',x===378&&y===309?18:3,3);}
    else if(kind==='bench')decor('bench',5,13);
    else if(kind==='crate'){rect(10,20,13,3,'#54372d55');rect(13,23,9,1,'#54372d33');decor('crate',11,13);}
  }
  // Use the same authored props and cottage choices as the ground painter.
  // Static items are indexed once; terrain chunks no longer own sprites.
  const scenery=createSceneryIndex((()=>{
    const items=[...vegetation.all],noPaint={fillRect(){}};
    const add=(x,y,theme=0)=>(kind,u,v,extra={})=>items.push({kind,x:x*TILE+u,y:y*TILE+v,theme,seed:hash(x,y),...extra});
    for(const [x,y] of STARTER_TOWN.props)paintVillage(noPaint,x,y,0,0,hash(x,y),0,add(x,y));
    for(const {x,y,island} of vegetation.buildings.values()){
      const seed=hash(x,y),size=houseFrame(x,y,!!island,vegetation.buildings);
      if(island){
        const job=[4,7,6,8,5][(x+2*y+island.id)%5];
        add(x,y,island.theme)('schoolhome',16-size.w/2,27-size.foot,{job,...size});
      }else{
        const style=cottageLook(x,y,seed,(seed>>>7)%4);
        const variant=(seed>>>13)%3?style.variant:(seed>>>10)%4;
        add(x,y,style.theme)('cottage',16-size.w/2,29-size.foot,{variant,...size});
      }
    }
    for(const d of STARTER_DOCKS){
      add(d.start,d.row)('sign',9,0);add(d.end-2,d.row)('lamp',3,-14);
    }
    for(let x=389;x<=391;x++)add(x,STARTER_TOWN.ferryRow-1)('ferry',0,0,{part:x-389});
    for(const i of CENTRAL_ISLANDS){
      for(const [dx,dy] of i.plots){
        const x=i.cx+dx,y=i.cy+dy,r=centralCell(x,y);
        if(r?.kind==='home'){
          const size=civicFrame(x,y)??houseFrame(x,y,true,vegetation.buildings);
          add(x,y,i.theme)('schoolhome',16-size.w/2,27-size.foot,{job:schoolHouseRole(x,y,r),master:masterHomeAt(x,y),...size});
        }
      }
      for(const [dx,dy] of i.features){
        const x=i.cx+dx,y=i.cy+dy,r=centralCell(x,y);
        if(r?.kind==='feature'&&r.feature!=='pond')add(x,y,i.theme)('schoolfeature',0,0,{feature:r.feature});
      }
      add(i.cx+i.edge+1,i.cy,i.theme)('sign',4,2);
      add(i.cx+i.edge+2,i.cy,i.theme)('lamp',3,-14);
    }
    return items;
  })());
  const sceneryQuery=cacheScenery?createSceneryQuery(scenery):null;
  const chunkWindow=cacheChunks?createChunkWindow(chunk):null;
  let reflectionCache=null;
  // Stall wares and the two sparkle frames of the well are static.
  // Atlas blits preserve their individual depth and occlusion behavior.
  const stalls=['#c25d43','#398388','#d99a42'].map((color,v)=>sprite(30,30,r=>{
    const ink='#493e38',warm='#ffdda2',shade=['#873825','#26565e','#a06934'][v];
    for(const x of [2,25]){
      r(x,6,3,24,ink);r(x,8,1,20,'#bc8751');
      r(x,1,3,4,ink);r(x+1,0,1,3,warm);
    }
    r(1,2,28,10,ink);r(3,3,24,2,shade);
    for(let i=0;i<7;i++){
      const x=i*4+1;
      r(x,4,4,5,i%2?warm:color);r(x,4,4,1,i%2?'#fff0c2':'#e9ad6c');
      r(x,9,4,4,ink);r(x,9,4,2,i%2?'#c89458':shade);r(x+1,11,2,1,i%2?warm:color);
    }
    r(0,8,30,1,warm);r(2,20,26,8,ink);r(3,22,24,5,'#9c6139');
    for(let x=4;x<=24;x+=4){r(x,22,1,5,'#664530');r(x+1,22,1,4,'#b67342');}
    r(1,19,28,3,ink);r(1,19,28,2,'#d59b5f');r(2,19,26,1,warm);
    for(let i=0;i<3;i++){
      const x=5+i*7;
      if(v===0){
        r(x,16,5,3,'#467680');r(x+1,16,4,1,'#8acdc2');r(x+4,15,2,3,'#579b9d');r(x+1,17,1,1,warm);
      }else if(v===1){
        r(x,16,6,3,'#647c3e');r(x+1,15,4,2,i===1?'#eea33d':'#be5a38');r(x+2,14,2,1,'#86a34f');r(x+1,16,1,1,warm);
      }else{
        r(x,15,5,4,'#7f5139');r(x+1,14,3,5,'#bf844e');r(x,15,5,1,warm);r(x,18,5,1,'#a06842');
      }
    }
  }));
  const bench=sprite(18,10,r=>{
    r(1,1,15,3,'#684d39');r(2,1,13,1,'#e1b27e');r(1,4,15,3,'#a97b50');r(2,4,13,1,'#d6a66f');r(3,7,2,3,'#634935');r(12,7,2,3,'#634935');
  });
  const wells=[false,true].map(glint=>sprite(26,25,r=>{
    r(1,17,24,8,'#41594f');r(3,14,20,10,'#646e68');r(4,15,18,7,'#a2aaa0');
    r(6,16,14,4,'#2e6066');r(8,17,5,1,'#8bb7aa');r(14,18,3,1,'#5b9695');
    r(5,6,2,12,'#755439');r(19,6,2,12,'#755439');
    r(6,8,1,9,'#d0a374');r(19,8,1,9,'#bc9064');
    r(2,6,22,3,'#6b4938');r(4,4,18,2,'#a16a51');r(7,2,12,2,'#c38760');r(10,1,6,1,'#ebba80');
    r(12,9,1,9,'#cdb790');r(10,17,5,3,'#a67f54');r(11,17,3,1,'#e2bf8c');
    if(glint)r(16,17,2,1,'#c6d9bd');
  }));
  function chunk(cx,cy){
    const key=cy*64+cx;let c=chunks.get(key);
    if(c){chunks.delete(key);chunks.set(key,c);return c;}
    const span=CHUNK*TILE, visible=(Math.ceil(W/span)+1)*(Math.ceil(H/span)+1);
    if(chunks.size>=Math.max(LIMIT,visible)){const k=chunks.keys().next().value;pool.push(chunks.get(k));chunks.delete(k);}
    c=pool.pop()||canvas(CHUNK*TILE,CHUNK*TILE);const g=c.getContext('2d');g.imageSmoothingEnabled=false;
    c.shadowPhase=-1;c.shadowRuns=null;
    if(!c.waves)c.waves=[];else c.waves.length=0;
    if(!c.deep)c.deep=[];else c.deep.length=0;
    // Sprite visibility is handled by the world-space scenery index.
    if(!c.ambient)c.ambient=[];else c.ambient.length=0;
    if(!c.weatherWater)c.weatherWater=[];else c.weatherWater.length=0;
    if(!c.reflectionBits)c.reflectionBits=new Uint8Array(64);else c.reflectionBits.fill(0);
    if(!c.glints)c.glints=[];else c.glints.length=0;
    for(let j=0;j<CHUNK;j++)for(let i=0;i<CHUNK;i++){
      const x=cx*CHUNK+i,y=cy*CHUNK+j,sx=i*TILE,sy=j*TILE,m=tileMask(x,y),h=hash(x,y);
      const d=districtCell(x,y),theme=arterialRoad(x,y)||starterProp(x,y)||pierPart(x,y)?0:d?islandIdentity(d.ix,d.iy).theme:0;
      const region=centralCell(x,y);
      // A berth's north eaves occupy the water tile just above its deck.
      // Keep moving surface effects off both, including long crests from the west.
      const berth=!submerged&&m===2&&berthArt(x,y);
      if(!submerged&&!berth&&reflectionWater(m,region,pierPart(x,y),false)){
        c.reflectionBits[j*CHUNK+i]=1;
        if(h%3===0)c.glints.push([sx+9+h%14,sy+7+(h>>>9)%18,h]);
      }
      if(!submerged&&!berth&&!region&&!pierPart(x,y)&&(m===2||m===6)&&h%2===0)c.weatherWater.push([sx+16,sy+16,h]);
      if(oceanRock(x,y)){paintSea(g,sx,sy,x,y);paintOceanRock(g,sx,sy,x,y,h);waveCandidate(c,x,y,sx,sy,2,h,null);}
      else if(region&&m!==10){
        const i=region.island,kind=region.kind,t=i.theme,beach=centralBeach(x,y),tile=coastTile(x,y);
        if(kind==='pier'){
          blit(g,x===i.cx+i.edge+5?boarding:dock[h%3],sx,sy);
        }else{
          paintSchoolTurf(g,sx,sy,x,y,t,h);
          paintIslandSurface(g,sx,sy,x,y,h,region.height,centralHeight,t,centralRock,i.colors[0],centralBeach,centralShape,3);
          paintCoast(g,x,y,sx,sy,tile,m);
          if(!beach||kind==='road'||kind==='feature'||kind==='home'||kind==='tree')paintSchoolGround(g,sx,sy,x,y,region,h);
          const lot=vegetation.buildingAt(x,y),walk=vegetation.walkAt(x,y);
          if(lot||walk)paintResidentialLot(g,sx,sy,lot,walk,h);
          else if(kind==='land'&&m===8&&(beach===0||beach>=3)){
            understory(g,sx,sy,x,y,beach?'dune':region.height>=7?'scree':'grass',t);
          }
          paintSchoolCourt(g,sx,sy,x,y,i);
        }
      }else if(submerged&&m===6){
        deepArt.paintTile(g,sx,sy,x,y,h,c.deep,paintSea);
        waveCandidate(c,x,y,sx,sy,m,h,null);
      }else if(pierPart(x,y)==='ferry'){
        paintSea(g,sx,sy,x,y);
      }else if(pierPart(x,y)==='pier'&&m===1){
        blit(g,x===starterDockAtRow(y).end?boarding:dock[h%3],sx,sy);
        if(y===STARTER_TOWN.ferryRow){g.fillStyle='#2f726f';g.fillRect(sx,sy+7,32,1);}
        paintQuayDetail((u,v,w,h,c)=>{g.fillStyle=c;g.fillRect(sx+u,sy+v,w,h);},starterDockAtRow(y),x);
      }else if(m===1||m===0){
        const tile=coastTile(x,y);
        const beach=beachBand(x,y),height=ridgeHeight(x,y);
        if(villageGround.groundAt(x,y))paintVillageGrass((u,v,w,h,color)=>{g.fillStyle=color;g.fillRect(sx+u,sy+v,w,h);},x,y,villageGreen(x,y),vegetation.forestCover);
        else if(mainland(x,y))paintWildGround((u,v,w,h,color)=>{g.fillStyle=color;g.fillRect(sx+u,sy+v,w,h);},x,y,vegetation.forestCover);
        else blit(g,land[h%3],sx,sy);
        if(mainland(x,y))paintIslandSurface(g,sx,sy,x,y,h,height);
        paintCoast(g,x,y,sx,sy,tile,m);
        if(palmCell(x,y)||vegetation.at(x,y).length&&!starterProp(x,y)){
          const rect=(u,v,w,h,color)=>{g.fillStyle=color;g.fillRect(sx+u,sy+v,w,h);};
          const sand=beach>=1&&beach<=3;
          for(const root of vegetation.at(x,y))paintGroundPatch(rect,root.rootX,root.rootY,7,3,sand?['#b8a27d','#d3bd91','#ead1a0']:['#738557','#8d9462','#b3b67a'],root.seed);
        }
        waveCandidate(c,x,y,sx,sy,m,h,tile);
        if(m===1){
          const plot=villageGround.plotAt(x,y);
          if(plot)paintVillagePlot((u,v,w,h,color)=>{g.fillStyle=color;g.fillRect(sx+u,sy+v,w,h);},plot,x,y);
          else if(mainland(x,y)&&!roadAt(x,y)&&!starterProp(x,y)&&!villageGround.groundAt(x,y)&&(beach===0||beach>=3))understory(g,sx,sy,x,y,beach?'dune':height>=7?'scree':vegetation.forestCover(x,y)>.35?'forest':'grass',theme);
          paintRoad(g,x,y,sx,sy);
        }
        const lot=vegetation.buildingAt(x,y),walk=vegetation.walkAt(x,y);
        if(lot||walk)paintResidentialLot(g,sx,sy,lot,walk,h);
        const market=villageGround.marketAt(x,y);
        if(m===1&&!market&&!lot&&!walk&&!roadAt(x,y)&&!starterProp(x,y)&&!villageGround.plotAt(x,y)&&!vegetation.at(x,y).length){
          const coast=starterShoreBand(x,y);
          if((coast&&coast<=3)||(!coast&&villageGround.groundAt(x,y))){
            paintVerge((u,v,w,h,c)=>{g.fillStyle=c;g.fillRect(sx+u,sy+v,w,h);},x,y,coast);
          }
        }
        if(market)paintMarketGround((u,v,w,h,color)=>{g.fillStyle=color;g.fillRect(sx+u,sy+v,w,h);},x,y,market,villageGround.marketAt);
        if(STARTER_DOCKS.some(d=>x===d.start-1&&y===d.row)){
          paintPierRamp((u,v,w,h,c)=>{g.fillStyle=c;g.fillRect(sx+u,sy+v,w,h);});
        }
        if(courtAt(x,y))paintCourt(g,sx,sy,x,y);
        paintVillage(g,x,y,sx,sy,h,theme,ignoreDecor);
      } else if(m===3||m===10){
        paintSea(g,sx,sy,x,y);
        // Two rope-bound floating posts mark the slip. Leave the
        // middle open so the hull remains readable during boarding.
        for(const u of [3,25]){
          g.fillStyle='#11495f77';g.fillRect(sx+u-1,sy+5,7,23);
          g.fillStyle='#563d39';g.fillRect(sx+u,sy+1,4,24);
          g.fillStyle='#b9744a';g.fillRect(sx+u+1,sy+2,2,22);
          g.fillStyle='#fff1b0';g.fillRect(sx+u,sy+1,4,1);g.fillRect(sx+u,sy+22,4,1);
          g.fillStyle='#cbebd8';g.fillRect(sx+u-2,sy+27,7,1);
        }
      }
      else {
        paintSea(g,sx,sy,x,y);
        if(m===6)paintTrenchSurface(g,sx,sy,x,y,h);
        const tile=coastTile(x,y);
        paintCoast(g,x,y,sx,sy,tile,m);
        if(!submerged&&m===2&&surface(x,y)==='W'&&y>=183&&y<200){
          const bend=Math.round(3*Math.sin(x/9));
          if(y===191+bend||y===190+bend){
            g.fillStyle='#8ed4b932';g.fillRect(sx+2,sy+8+(h%7),22,1);
            g.fillStyle='#afd7ba24';g.fillRect(sx+10,sy+13+(h%7),19,2);
          }
        }
        if(!submerged&&m===2&&!tile?.band&&surface(x,y)!=='P'&&reefCell(x,y))paintReef(g,sx,sy,x,y,h);
        if(berth)continue;
        waveCandidate(c,x,y,sx,sy,m,h,tile);
        if(!submerged&&m===2&&centralShoalAt((x+.5)*25,(y+.5)*25,1)){
          g.fillStyle='#6fbba0';g.fillRect(sx+4+h%9,sy+5+(h>>>8)%15,4,1);g.fillStyle='#bddcbd';g.fillRect(sx+20,sy+18,2,1);
          c.ambient.push({kind:'moon',x:sx,y:sy,seed:h});
        }else if(!submerged&&(m===2||m===6)&&!tile?.band&&h%5===0)c.ambient.push({kind:'moon',x:sx,y:sy,seed:h});
      }
    }
    if(!submerged)paintGrounds(g,cx,cy);
    c.reflectionRuns=waterRectangles(c.reflectionBits);
    chunks.set(key,c);return c;
  }
  // The camera can see beyond the travel limit. Continue the water texture
  // there, without ever reading a terrain cell outside the shared map.
  function horizon(ox,oy,now){
    const extent=400*TILE;
    if(ox<0&&oy<0&&ox+extent>=W&&oy+extent>=H)return;
    for(let b=Math.floor(-oy/TILE);b*TILE+oy<H;b++){
      for(let a=Math.floor(-ox/TILE);a*TILE+ox<W;a++){
        if(a>=0&&b>=0&&a<400&&b<400)continue;
        const px=a*TILE+ox,py=b*TILE+oy;
        ctx.drawImage(atlas,sea.x+((a%16+16)%16)*TILE,sea.y+((b%6+6)%6)*TILE,TILE,TILE,px,py,TILE,TILE);
        paintSeaDepth(ctx,px,py,a,b);
        const crest=Math.sin(a*13+b*7+now*.002);
        ctx.fillStyle='#c1f3ec44';
        ctx.fillRect(px+8+Math.round(crest*6),py+12,7,1);
        ctx.fillRect(px+19,py+11,3,1);
      }
    }
    const buoy=(x,y,k)=>{
      y+=Math.round(Math.sin(now/450+k)*1.6);
      ctx.fillStyle='#c0e9e3';ctx.fillRect(x-6,y,12,1);
      ctx.fillStyle='#15405a';ctx.fillRect(x-4,y-3,8,4);ctx.fillRect(x-1,y-8,2,6);
      ctx.fillStyle='#f38649';ctx.fillRect(x-3,y-4,6,4);ctx.fillRect(x-1,y-9,2,2);
      ctx.fillStyle='#fff6c0';ctx.fillRect(x-3,y-3,6,1);
    };
    for(const x of [ox-5,ox+extent+5])if(x>=-6&&x<W+6)
      for(let b=Math.max(0,Math.floor(-oy/96));b<134&&oy+b*96<H+9;b++)buoy(x,oy+b*96,b);
    for(const y of [oy-5,oy+extent+5])if(y>=-1&&y<H+9)
      for(let a=Math.max(0,Math.floor(-ox/96));a<134&&ox+a*96<W+6;a++)buoy(ox+a*96,y,a);
  }
  function world(now,x,y,layer,defer=false,clock=now){
    W=ctx.canvas?.width||384; H=ctx.canvas?.height||256;
    pets.begin(now,layer,W,H);
    light=coastalLight(clock);light.weather=weatherAt(clock,x,y,weatherOverride);
    light.wind=windAt(now,x*SCALE,y*SCALE,light.weather.wind);
    light.sun.alpha*=1-.82*light.weather.cloud;
    lightNow=now;visibleLamps.length=0;visibleGulls.length=0;seenAmbient.clear();
    const sceneItems=[];seenScenery.clear();seenDomestic.clear();seenWildlife.clear();
    const deep=layer===2;if(deep!==submerged){for(const c of chunks.values())pool.push(c);chunks.clear();submerged=deep;chunkWindow?.reset();sceneryQuery?.reset();reflectionCache=null;}
    const ox=Math.round(W/2-x*SCALE),oy=Math.round(H/2-y*SCALE),size=CHUNK*TILE;
    ctx.imageSmoothingEnabled=false;ctx.fillStyle='#102d37';ctx.fillRect(0,0,W,H);
    if(!deep)horizon(ox,oy,now);
    // Keep every visible chunk resident until its animated pass completes.
    const x0=Math.max(0,Math.floor(-ox/size)),x1=Math.min(49,Math.floor((W-1-ox)/size));
    const y0=Math.max(0,Math.floor(-oy/size)),y1=Math.min(49,Math.floor((H-1-oy)/size));
    const window=chunkWindow?.get(x0,x1,y0,y1);
    const frameChunk=window?window.at:(cx,cy)=>chunks.get(cy*64+cx);
    for(let cy=y0;cy<=y1;cy++)for(let cx=x0;cx<=x1;cx++)ctx.drawImage(window?window.at(cx,cy):chunk(cx,cy),cx*size+ox,cy*size+oy);
    if(!deep)sceneryQuery?.begin(ox,oy,W,H,x0,x1,y0,y1);
    reflectionView=null;
    if(!deep){
      // A cached chunk window cannot be evicted between identical
      // frames. Reflection geometry is static; lighting and motion
      // still use the current clock and current draw budgets.
      if(window&&reflectionCache&&reflectionCache.window===window&&
          reflectionCache.ox===ox&&reflectionCache.oy===oy&&reflectionCache.W===W&&reflectionCache.H===H){
        reflectionView=reflectionCache.view;
      }else{
        const visible=[];
        for(let cy=y0;cy<=y1;cy++)for(let cx=x0;cx<=x1;cx++){
          const c=frameChunk(cx,cy);if(c.reflectionRuns.length)visible.push({cx,cy,x:cx*size+ox,y:cy*size+oy,runs:c.reflectionRuns,glints:c.glints});
        }
        if(visible.length)reflectionView={chunks:visible,ox,oy,W,H,usePath:cachePaths};
        reflectionCache=window?{window,ox,oy,W,H,view:reflectionView}:null;
      }
      if(reflectionView)drawStaticReflections(now);
    }
    // Project over ground before any characters or scenery; static shadow
    // rasters share the existing chunk lifetime and do not need canvases.
    if(!deep&&light.sun.alpha>.002)for(let cy=y0;cy<=y1;cy++)for(let cx=x0;cx<=x1;cx++)paintShadowChunk(ctx,frameChunk(cx,cy),shadowPlan,cx,cy,ox,oy,light.sun);
    skyView=deep?null:{now,x,y,ox,oy,W,H,clock};
    if(skyView)schoolArt.ocean.sky(ctx,now,x,y,ox,oy,W,H,light.night,true,light.weather);
    const seaPhase=Math.floor(now/220);let rainImpacts=0;
    // Gulls are tied to island circuits, not the current chunk. Check only
    // sectors whose flight envelopes can intersect the viewport.
    if(!deep&&light.night<=.7){
      for(const [ix,iy] of HARBOR_SECTORS)for(let bird=0;bird<GULL_COUNT;bird++){
        const pose=gullPose(now,ix,iy,bird),px=ox+pose.wx*SCALE,py=oy+pose.wy*SCALE;
        if(px<-20||px>W+20||py<-20||py>H+40)continue;
        visibleGulls.push({px,py,pose});coastArt.gullShadow(ctx,px,py,pose,light);
      }
      // Flocks over all central schools and open water, not just the starter quays.
      for(const pose of visibleOffshoreBirds(now,-ox/SCALE,-oy/SCALE,(W-ox)/SCALE,(H-oy)/SCALE)){
        const px=ox+pose.wx*SCALE,py=oy+pose.wy*SCALE;
        if(px<-24||px>W+24||py<-24||py>H+48)continue;
        visibleGulls.push({px,py,pose});coastArt.gullShadow(ctx,px,py,pose,light);
      }
      // Shore birds are independent of chunk residency and use cached
      // landing/dive sites. Grounded birds participate in depth ordering.
      for(const pose of visibleCoastalGulls(gullPlan,now,-ox/SCALE,-oy/SCALE,(W-ox)/SCALE,(H-oy)/SCALE)){
        const px=ox+pose.wx*SCALE,py=oy+pose.wy*SCALE;
        coastArt.gullShadow(ctx,px,py,pose,light);
        if(pose.ground){
          if(pose.mode==='float')paintGullSplash(ctx,px,py,pose,light);
          sceneItems.push({y:py,kind:'gull',key:'gull:'+pose.id,draw:()=>gullArt.draw(ctx,px,py,pose,light)});
        }else visibleGulls.push({px,py,pose});
      }
    }
    // No tile mask calls or terrain generation during the animated overlay pass.
    // Only cached candidates from visible chunks, with screen culling.
    for(let cy=y0;cy<=y1;cy++)for(let cx=x0;cx<=x1;cx++){
      const c=frameChunk(cx,cy),bx=cx*size+ox,by=cy*size+oy;
      if(deep)for(const anchor of c.deep)deepArt.animate(ctx,anchor,bx,by,now,W,H);
      else {
        for(const anchor of c.ambient)coastArt.surface(ctx,anchor,bx,by,now,light,W,H);
        if(light.weather.rain>.04&&rainImpacts<36)for(const [u,v,seed] of c.weatherWater){
          if(rainImpacts>=36)break;
          const px=bx+u,py=by+v;if(px<-10||py<-6||px>W+10||py>H+6)continue;
          if(paintRainImpact(ctx,px,py,seed,now,light.weather))rainImpacts++;
        }
        for(const a of ambientPlan.bins.get(cy*64+cx)||[]){
          if(seenAmbient.has(a.id)||!ambientVisible(a,ox,oy,W,H))continue;
          seenAmbient.add(a.id);
          // Water and insects at ground depth; smoke after its source roof.
          const y=a.y+oy+(a.kind==='smoke'||a.kind==='incense'?48:a.kind==='insect'?5:0);
          sceneItems.push({y,kind:'ambient-'+a.kind,key:'ambient:'+a.id,draw:()=>paintAmbient(ctx,a,ox,oy,now,light)});
        }
        for(const w of visibleWildlife(wildlife,cx,cy,seenWildlife,ox,oy,W,H,clock)){
          const {a,p,x,y}=w;coastArt.shadow(ctx,x,y,a.kind==='rabbit'||a.kind==='squirrel'?12:8,light);
          sceneItems.push({y,kind:'wildlife-'+a.kind,key:'wildlife:'+a.id,draw:()=>paintWildlife(ctx,a,p,x,y)});
        }
        for(const d of domesticItems(domestic,cx,cy,seenDomestic,ox,oy,W,H,clock)){
          pets.observe(d);
          const {a,p,x,y,animal}=d;
          if(animal)coastArt.shadow(ctx,x,y,a.kind==='dog'?14:a.kind==='cat'?9:6,light);
          sceneItems.push({y,kind:'domestic-'+a.kind,key:'domestic:'+a.id,...(!animal?{bounds:{left:x-15,top:y-22,right:x+16,bottom:y+3}}:{}),draw:()=>{
            if(animal)paintDomesticAnimal(ctx,a,p,x,y-(d.lift||0));else paintDomesticFixture(ctx,a,x,y,now,light);
          }});
        }
        for(const v of sceneryQuery?sceneryQuery.at(cx,cy):visibleScenery(scenery,cx,cy,seenScenery,ox,oy,W,H)){
          const {item,x:px,y:py,foot}=v,plant=item.plant;
          if(item.kind==='lamp'&&light.lamp>0)visibleLamps.push({x:px,y:py,seed:item.seed});
          if(!v.body)continue;
          if(plant)coastArt.shadow(ctx,px+Math.floor(item.w/2),foot,Math.round(item.w*.65),light);
          else if(item.kind==='home'||item.kind==='schoolhome'||item.kind==='cottage')coastArt.shadow(ctx,px+item.w/2,foot,item.w-8,light);
          else if(item.kind==='schoolfeature')coastArt.shadow(ctx,px+16,foot,24,light);
          else if(item.kind==='prop')coastArt.shadow(ctx,px+9,foot,13,light);
          sceneItems.push({y:foot,kind:item.kind,key:item.key,bounds:v.bounds,draw:()=>{
            if(item.kind==='home'||item.kind==='schoolhome'){
              const school=item.kind==='schoolhome',hall=!school&&item.job===4;
              if(school)schoolArt.house(ctx,item.theme,item.job,px,py,item.master,item.w,item.h);
              else if(hall){
                blit(ctx,elders[item.theme],px,py);
                paintHallLights(ctx,px,py,light.night);
              }else{
                blitPlant(ctx,homes[item.job],px,py,item.w,item.h);
                paintLandmarkLights(ctx,px,py,item.job,light.night,item.w,item.h);
                if(item.job===3)paintFlag(ctx,px+6,py+7,now,item.seed,light.weather.wind,'#cba36b','#496e74');
              }
              if(item.label==='SCHOOL'){
                blit(ctx,banners[item.theme],px+6,py+54);
                blit(ctx,banners[item.theme],px+item.w-20,py+54);
              }
              if(item.label){
                const sign=signs[item.label],v=hall?51:Math.round(item.h*(item.label==='MARKET' ? .31 : school ? .43 : .46));
                blit(ctx,sign,px+(item.w-sign.w)/2,py+v);
              }
            }
            else if(item.kind==='schooltree')schoolArt.tree(ctx,item.theme,px,py,item.variant,item.w,item.h,windAt(now,px-ox,py-oy,light.weather.wind));
            else if(item.kind==='schoolfeature')schoolArt.feature(ctx,item.theme,item.feature,px,py,now,item.seed,windAt(now,px-ox,py-oy,light.weather.wind));
            else if(item.kind==='ferry')ctx.drawImage(atlas,ferry.x+item.part*32,ferry.y,32,32,px,py,32,32);
            else if(item.kind==='tree'){const f=windFrame(now,px-ox,py-oy,item.seed,light.weather.wind);blitPlant(ctx,item.forest?forestArt[item.variant][f]:tree[item.theme][item.variant][f],px,py,item.w,item.h);}
            else if(item.kind==='palm')blitPlant(ctx,palms[windFrame(now,px-ox,py-oy,item.seed,light.weather.wind)],px,py,item.w,item.h);
            else if(item.kind==='prop')blit(ctx,props[item.variant],px,py);
            else if(item.kind==='flower')coastArt.flowers(ctx,px,py,item.theme);
            else if(item.kind==='sign')blit(ctx,sign,px,py);
            else if(item.kind==='lamp')coastArt.lantern(ctx,px,py,light,now,item.seed);
            else if(item.kind==='stall')blit(ctx,stalls[item.variant%3],px,py);
            else if(item.kind==='well')blit(ctx,wells[Math.floor(now/300)%4===0?1:0],px,py);
            else if(item.kind==='bench')blit(ctx,bench,px,py);
            else fillArt.draw(ctx,item,px,py,light);
          }});
        }
      }
      for(const [wx,wy,kind,dir,seed,span] of c.waves){
        const px=bx+wx,py=by+wy;
        if(px<-64||py<-32||px>W+12||py>H+12)continue;
        if(kind===2){
          const f=(seaPhase+seed)%6;
          ctx.fillStyle='#69a69f';ctx.fillRect(px,py-f,1,1);ctx.fillRect(px+4,py-3-f,1,1);
        }else {
          const motion=waveMotion(now,seed,kind,nearX[dir],nearY[dir],span);
          const before=ctx.globalAlpha??1;ctx.globalAlpha=before*Math.min(1,motion.opacity*(1+(deep?0:light.weather.wind*.55)));
          blit(ctx,kind===1?foam[dir][motion.frame]:ripple[motion.frame],px+motion.dx,py+motion.dy);
          ctx.globalAlpha=before;
        }
      }
    }
    if(skyView)schoolArt.ocean.guardians(ctx,skyView,light,SCALE);
    if(!defer){drawDepth(sceneItems);finishWorld();}
    return sceneItems;
  }
  function drawStaticReflections(now){
    const view=reflectionView;if(!view)return;
    const {ox,oy,chunks:visible}=view;seenReflections.clear();
    withWaterClip(ctx,view,()=>{
      let count=0,glints=0;
      for(const c of visible){
        paintMinnows(ctx,c,now,light,W,H);
        if(count<32)for(const a of reflectionPlan.bins.get(c.cy*64+c.cx)||[]){
          if(count>=32)break;
          if(seenReflections.has(a.id)||a.x+ox+40<0||a.x+ox-40>W||a.y+oy+64<0||a.y+oy-12>H)continue;
          seenReflections.add(a.id);paintStaticReflection(ctx,a,ox,oy,now,light,reflectionPlan.rockBands);count++;
        }
        if(glints<64)for(const [u,v,seed] of c.glints){
          if(glints>=64)break;
          if(c.x+u<0||c.x+u>W||c.y+v<0||c.y+v>H)continue;
          if(paintWaterGlint(ctx,c.x+u,c.y+v,seed,now,light))glints++;
        }
      }
    });
  }
  // Called once before the depth-sorted actors, never from actor(), which
  // may be redrawn for occlusion reinforcement.
  function drawBoatReflections(boats,now){
    if(!reflectionView||!boats.length)return 0;
    let count=0;
    withWaterClip(ctx,reflectionView,()=>{
      for(const b of boats){
        if(count>=24)break;
        if((b.flags&3)!==1||b.movement?.transition||b.x<-64||b.x>W+64||b.y<-64||b.y>H+64)continue;
        const role=(b.flags>>2)&3,px=Math.round(b.x),py=Math.round(b.y);
        const pose=b.pose??(role?fishingPose(now,350,CAST_MS+now%60000,1):null);
        const dir=pose?(pose.facing===-1?1:2):(b.movement?.dir??0);
        const rig=anglerRig(now,1,light.weather,pose,b.movement,dir,px,py);
        ctx.save();
        if((b.flags&16)&&!pose){
          ferryTransform(ctx,rig);
          schoolArt.ocean.ferryReflection(ctx,0,0,dir,now,light);
        }else{
          if(rig.stride){
            const wx=rig.hx-14-rig.foreX*22,wy=rig.hy-10-rig.foreY*14;
            blit(ctx,wake[dir][Math.floor(now/80)%3],wx,wy);
          }
          paintWake(ctx,rig,now,b.x===W/2&&b.y===H/2);
          rigTransform(ctx,rig);
          reflectSkiff(ctx,atlas,skiffs[dir],skiffRail[dir],dir,rig,now,light);
        }
        ctx.restore();
        count++;
      }
    });
    return count;
  }
  function drawDepth(items){for(const item of depthOrder(items))item.draw();}
  function finishWorld(){
    if(submerged)return;
    if(skyView){const s=skyView;schoolArt.ocean.sky(ctx,s.now,s.x,s.y,s.ox,s.oy,s.W,s.H,light.night,false,light.weather);}
    for(const g of visibleGulls)gullArt.draw(ctx,g.px,g.py,g.pose,light);
    coastArt.tint(ctx,W,H,light);
    if(skyView)paintWeather(ctx,skyView,light.weather,skyView.clock);
    for(const lamp of visibleLamps)coastArt.lampLight(ctx,lamp.x,lamp.y,light,lightNow,lamp.seed);
  }
  function lightState(){return light;}

  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  const wave=(t)=>.5-.5*Math.cos(t*2*Math.PI);
  // One local population, with deterministic display-only road patrols.
  function townCharacter(route){
    if(route.job===4){
      const local=STARTER_ECONOMIES.find(v=>v.head===route.name)??STARTER_ECONOMIES[0];
      const voice=headVoice(local.id);
      return {name:local.head,role:'Village head',lines:[voice.welcome,voice.local]};
    }
    return serviceCharacter(route)??{name:route.name,role:route.role,lines:route.lines??mainlandLines(route.name)};
  }
  const routes=[...STARTER_TOWN.actors,...createResidents(CENTRAL_ISLANDS)];
  const schedules=compileTownSchedules(routes),townWalkable=new Map();
  const accents=['#eb5c55','#5bcfd0','#f3bb46','#c78adc','#8ace65'];
  // Cache walkability and room to pass on each side of a route. This keeps
  // moving people on land without a terrain lookup in the frame loop.
  for(const actor of routes)for(let i=0;i<actor.path.length;i++){
    const [x,y]=actor.path[i],[X,Y]=actor.path[Math.max(0,i-1)];
    const bit=actor.layer===3?8:1;
    for(let v=Math.min(y,Y);v<=Math.max(y,Y);v++)for(let u=Math.min(x,X);u<=Math.max(x,X);u++){
      const key=v*400+u;
      if(!townWalkable.has(key)&&(tileMask(u,v)&bit))
        townWalkable.set(key,{left:!!(tileMask(u-1,v)&bit),right:!!(tileMask(u+1,v)&bit)});
    }
  }
  const starterSpecialists=new Map(specialistData.sites.filter(d=>d.layer===0).map(d=>[d.actor,d]));
  const townActors=routes.map(n=>{
    const xs=n.path.map(([x])=>x),ys=n.path.map(([,y])=>y);
    const west=Math.min(...xs),east=Math.max(...xs),north=Math.min(...ys),south=Math.max(...ys);
    return {
      character:townCharacter(n),
      job:n.job,village:100+n.id,specialist:starterSpecialists.get(n.id),
      schedule:schedules.get(n.id),layer:n.layer??0,visible:false,
      resident:n.kind,accent:accents[n.id%accents.length],
      // The two streams of mainland foot traffic share many of the same
      // one-cell streets. Keep the walkers on opposite sides.
      laneX:n.layer===3||north===south?0:n.routine?9:-9,
      laneY:n.layer===3||west===east?0:n.routine?9:-9,
      left:west*TILE,right:(east+1)*TILE,top:north*TILE,bottom:(south+1)*TILE
    };
  });
  townActors.push(...CENTRAL_ISLANDS.flatMap(i=>[
    {character:captainCharacter(i.id),job:3,village:12+i.id,position:centralPort(i)},
    {character:merchantCharacter(villageServices.villages[i.id]),job:0,village:12+i.id,position:centralShop(i)}
  ]));
  townActors.push(...taverns.inns.filter(d=>d.layer===3).map(d=>({character:innCharacter(d),job:2,village:d.actor,position:{x:(d.cell[0]+.5)*25,y:(d.cell[1]+.5)*25}})));
  townActors.push(...specialistData.sites.filter(d=>d.layer===3).map(d=>({character:specialistCharacter(d),job:d.job,village:d.actor,specialist:d,position:{x:(d.cell[0]+.5)*25,y:(d.cell[1]+.5)*25}})));
  townActors.push(...NPCS.map(m=>({character:{name:m.name,role:m.title,lines:[m.greeting,m.advice]},job:m.id<=4?7:8,village:12+m.island,master:m,position:masterPosition(m)})));
  // Ferry arrivals and several service stops share the player's exact
  // position. Let the attendant step aside on the deck. Validate the room
  // once, keep the feet on land and leave wx/wy untouched for interaction.
  for(const npc of townActors)if(npc.position){
    const cellX=Math.floor(npc.position.x/25),cellY=Math.floor(npc.position.y/25);
    const open=u=>!!(tileMask(u,cellY)&8)&&!['home','tree','feature'].includes(centralCell(u,cellY)?.kind)&&!vegetation.buildingAt(u,cellY);
    npc.roomLeft=open(cellX-1);
    npc.roomRight=open(cellX+1);
  }
  // Reserve space for services before placing pedestrians, including when
  // seen from a boat. This also gives their nameplates first claim to space.
  function priority(npc){
    if(npc.master||npc.job===4||npc.job===3)return -1;
    if(npc.resident)return 2;
    return npc.position||npc.schedule.segments.length===1?0:1;
  }
  for(const npc of townActors)npc.service=serviceKind(npc);
  townActors.sort((a,b)=>priority(a)-priority(b));
  // Stop a walker while the conversation is open. Resume from the same
  // position on dismissal, without advancing a single game timer.
  let speaker=null;
  function converse(npc){
    if(npc===speaker)return;
    if(speaker){
      speaker.waited=(speaker.waited||0)+Math.max(0,speaker.now-speaker.conversing);
      speaker.conversing=null;
    }
    speaker=npc;
    if(speaker)speaker.conversing=speaker.now;
  }
  function makeRoom(npc,now,placed){
    const dx=npc.px-Math.round(W/2),dy=npc.py-Math.round(H/2);
    const roomAt=shift=>{
      if(npc.visible&&Math.abs(dx+shift)<22&&Math.abs(dy)<22)return false;
      for(const p of placed)if(Math.abs(npc.py-p.py)<18&&Math.abs(npc.px+shift-p.px)<19)return false;
      return true;
    };
    let target=0;
    if(!roomAt(0)){
      const side=dx<0?-1:1;
      const localX=Math.round((npc.wx%25)*SCALE)+(npc.laneX??0);
      const min=(npc.roomLeft?-TILE:0)+2-localX,max=(npc.roomRight?2*TILE:TILE)-3-localX;
      for(let d=2;d<=32;d+=2){
        const s=d*side;
        if(s>=min&&s<=max&&roomAt(s)){target=s;break;}
        if(-s>=min&&-s<=max&&roomAt(-s)){target=-s;break;}
      }
    }
    const factor=now<npc.lastDisplay?1:Math.min(1,(now-(npc.lastDisplay??-Infinity))/65);
    npc.shift=(npc.shift??0)+(target-(npc.shift??0))*factor;
    npc.lastDisplay=now;
    npc.px+=Math.round(npc.shift);
  }
  // Shore life remains visible from a boat. Only people on the player's
  // walking layer get a nameplate and take part in local interaction.
  const nearby=[];
  function town(now,x,y,layer,defer=false){
    for(const npc of nearby){npc.visible=false;npc.plateY=null;}
    nearby.length=0;townSigns.begin(W,H,nearby);
    const visible=[];
    if(layer===2)return visible;
    const ox=Math.round(W/2-x*SCALE),oy=Math.round(H/2-y*SCALE);
    for(const npc of townActors){
      const onFoot=layer===(npc.position?3:npc.layer);
      if(!onFoot&&layer!==1)continue;
      if(npc.position){
        const {x:wx,y:wy}=npc.position,px=Math.round(ox+wx*SCALE),py=Math.round(oy+wy*SCALE);
        if(px<-25||px>W+25||py<-25||py>H+25)continue;
        Object.assign(npc,{wx,wy,px,py,now,dir:0,activity:npc.master?'idle':serviceActivity(npc.job),activityAge:now,sprite:npc.master?null:towns[npc.job][0][3+Math.floor(now/650)%2]});
      }else{
        // Cull entire walks before evaluating the current animation frame.
        if(ox+npc.right< -48||ox+npc.left>W+48||oy+npc.bottom< -48||oy+npc.top>H+48)continue;
        const pose=townActivityPose(npc.schedule,(npc.conversing??now)-(npc.waited||0));
        if(npc===speaker){
          pose.dir=Number(pose.wx>x);pose.walking=false;pose.frame=0;pose.activity='idle';
        }
        const {wx,wy,dir,walking,activity,age}=pose;
        const px=Math.round(ox+wx*SCALE)+npc.laneX,py=Math.round(oy+wy*SCALE)+npc.laneY;
        if(px<-48||px>W+48||py<-48||py>H+48)continue;
        const room=townWalkable.get(Math.floor(wy/25)*400+Math.floor(wx/25));
        if(!room)continue;
        npc.roomLeft=room.left;npc.roomRight=room.right;npc.step=pose.frame;
        const frame=walking?pose.frame:npc.job<5?3+Math.floor(age/650)%2:0;
        Object.assign(npc,{wx,wy,px,py,now,dir,activity,activityAge:age,sprite:towns[npc.job]?.[dir][frame]??towns[6][dir][frame]});
      }
      npc.visible=onFoot;
      makeRoom(npc,now,visible);
      if(onFoot)nearby.push(npc);
      visible.push(npc);
      if(!defer)drawTownActor(npc);
    }
    return visible;
  }
  function drawTownActor(npc){coastArt.shadow(ctx,npc.px,npc.py,npc.job===9||npc.job===10?8:12,light,npc.job===9||npc.job===10?17:npc.master?29:23);if(npc.master)masterArt.drawActor(ctx,npc.master,npc.px,npc.py,npc.now);else paintTownActivity(ctx,npc,(x,y)=>blit(ctx,npc.sprite,x,y));}
  const townLabel=townSigns.draw;
  function drawPets(selected){pets.draw(ctx,selected,townSigns.place);}
  // Reuse district actor records; local proximity and sprite hit tests.
  function npcNear(x,y,job=-1,village=-1,px=null,py=null){
    let best=null,score=44*44;
    for(const npc of nearby){
      if(!npc.visible||(job>=0&&npc.job!==job)||(village>=0&&npc.village!==village))continue;
      if(px!==null){
        const body=Math.abs(px-npc.px)<=15&&py>=npc.py-32&&py<=npc.py+5;
        const plate=npc.plateY!=null&&Math.abs(px-npc.plateX)<=npc.plateHalf&&Math.abs(py-npc.plateY)<=npc.plateHeight+1;
        const questMarker=npc.plateY==null&&(npc.job===4||npc.master)&&Math.abs(px-npc.px)<=13&&py>=npc.py-50&&py<=npc.py-27;
        if(!body&&!questMarker&&!plate)continue;
      }
      const d=(npc.wx-x)**2+(npc.wy-y)**2;
      // A casual passerby never supersedes a shopkeeper or quest giver.
      if(d<=44*44&&(!best||priority(npc)<priority(best)||
          (priority(npc)===priority(best)&&d<=score))){best=npc;score=d;}
    }
    return best;
  }
  function castPose(now,age,layer){
    const t=clamp(age,0,CAST_MS),waitAge=Math.max(0,age-CAST_MS);
    const frame=t<90?0:t<235?1:t<320?2:t<420?3:t<570?4:5;
    const back=clamp(t/235,0,1),swing=clamp((t-235)/185,0,1);
    const angle=t<235?(-65-88*back):(-153+139*(swing*swing*(3-2*swing)));
    const flight=clamp((t-355)/330,0,1);
    return {cast:true,frame,f:0,load:0,tension:0,scale:1,extension:flight,phase:t,waitAge,
      angle:angle*Math.PI/180,dx:12+29*flight,dy:(layer===2?13:walkLayer(layer)?36:26)*flight-24*Math.sin(Math.PI*flight)+Math.sin(waitAge/350)*1.1,tail:0};
  }
  function castRod(px,py,layer,pose,look=equipmentLook(),rig){
    const {blank:gear,line}=look;
    // Seated upper-body crop is five pixels lower than the standing pose.
    const b=layer===1?-5:0,[hx,hy]=castHands[pose.frame];
    const [gx,gy]=rig?rig.grip(px+hx,py+hy-b):[px+hx,py+hy-b];
    const angle=pose.angle+(rig?.angle??0),tipX=gx+Math.cos(angle)*23,tipY=gy+Math.sin(angle)*23;
    ctx.strokeStyle=gear.grip;ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(gx-2*(pose.facing??1),gy+2);ctx.lineTo(gx,gy);ctx.stroke();
    ctx.lineWidth=1;ctx.strokeStyle=gear.shaft;ctx.beginPath();ctx.moveTo(gx,gy);
    ctx.quadraticCurveTo(gx+Math.cos(angle+.16*(pose.facing??1))*12,gy+Math.sin(angle+.16*(pose.facing??1))*12,tipX,tipY);ctx.stroke();
    const endX=pose.phase<355?tipX+4:px+pose.dx,endY=pose.phase<355?tipY+5:py+pose.dy;
    ctx.strokeStyle=line.color;ctx.beginPath();ctx.moveTo(tipX,tipY);
    ctx.quadraticCurveTo((tipX+endX)/2,Math.min(tipY,endY)-4,endX,endY);ctx.stroke();
    ctx.fillStyle='#ef9d72';ctx.fillRect(Math.round(endX)-1,Math.round(endY)-1,3,3);
    ctx.fillStyle='#fff0c5';ctx.fillRect(Math.round(endX),Math.round(endY)-2,1,2);
    if(pose.phase>=685&&layer!==2){
      const spread=pose.waitAge>0?Math.floor(pose.waitAge/110)%7:Math.floor((pose.phase-685)/15);
      ctx.fillStyle='#b6dcd0';ctx.fillRect(Math.round(endX)-4-spread,Math.round(endY)+1,3,1);
      ctx.fillRect(Math.round(endX)+2+spread,Math.round(endY)+1,3,1);
      ctx.fillRect(Math.round(endX),Math.round(endY)-4,1,2);
    }
  }
  function fishingPose(now,weight,age,layer,pulseAt=-Infinity,bossStage=0,stageAge=age,species){
    if(age<CAST_MS)return castPose(now,age,layer);
    return fishRun(weight,age-CAST_MS,layer,now-pulseAt,bossStage,stageAge,W,H);
  }
  function rod(px,py,pal,layer,pose,local,look=equipmentLook(),rig){
    const {blank:gear,line}=look,sign=pose.facing??1;
    const hx=px+(layer===2?7:9),hy=py-12+(layer===1?5:0)+([0,1,0,-2,0][pose.f]);
    const [gripX,gripY]=rig?rig.grip(hx,hy):[hx,hy];
    const stress=pose.tension;
    // The butt follows the hands. The flexible top section yields toward
    // the hook independently, then springs up during the recovery stroke.
    const tilt=(rig?.angle??0)*sign;
    const bend=stress*stress;
    const reach=10+stress*8-3*pose.feedback;
    const tipX=gripX+sign*(reach+9*tilt);
    const tipY=gripY-18+16*bend+6*tilt-2*pose.feedback+
      (pose.slip??0)*4-(pose.escape&&!pose.reduced?Math.sin(pose.age/47)*pose.release*6*(1-pose.fraction)**2:0);
    const midX=gripX+sign*(4+3*stress),midY=gripY-12-4*stress;
    ctx.lineWidth=2;ctx.strokeStyle=gear.grip;ctx.beginPath();ctx.moveTo(gripX-3*sign,gripY+3);ctx.lineTo(gripX,gripY);ctx.stroke();
    ctx.lineWidth=1;ctx.strokeStyle=gear.shaft;ctx.beginPath();ctx.moveTo(gripX,gripY);
    ctx.quadraticCurveTo(midX,midY,tipX,tipY);ctx.stroke();
    ctx.fillStyle=gear.reel;ctx.fillRect(Math.round(gripX)-1,Math.round(gripY)+1,3,3);
    if(pose.f===0)return;
    const endX=px+(local?pose.hookX:pose.dx),endY=py+(local?pose.hookY:pose.dy);
    if(local&&pose.escape){
      if(!pose.reduced&&pose.age>=83) return brokenLeader(ctx,tipX,tipY,endX,endY,pose,line.color);
      if(pose.reduced)return;
    }
    const sag=(1-stress)**2*Math.min(16,Math.hypot(endX-tipX,endY-tipY)*.2);
    ctx.strokeStyle=pose.slip>.24?'#ff8b5e':pal===2?'#e6ab97':line.color;
    ctx.lineWidth=1+pose.load*.35;
    ctx.beginPath();ctx.moveTo(tipX,tipY);
    ctx.quadraticCurveTo((tipX+endX)/2,(tipY+endY)/2+sag,endX,endY);
    ctx.stroke();ctx.lineWidth=1;
    ctx.fillStyle='#ffedbb';ctx.fillRect(Math.round(endX)-1,Math.round(endY)-1,2,2);
    if(layer!==2){ctx.fillStyle='#ec6c48';ctx.fillRect(Math.round(endX)-1,Math.round(endY),2,2);}
  }
  function drawFigure(s,x,y,style,height=s.h){
    ctx.drawImage(atlas,s.x,s.y,s.w,height,x,y,s.w,height);
    if(!style)return;
    if(s.hatX!==undefined)blit(ctx,hats[style],x+s.hatX,y+s.hatY);
    else { // Diving replaces the hat with a stripe across the visor.
      ctx.fillStyle=hatStyles[style].color;ctx.fillRect(x+8,y+2,4,1);
    }
  }
  function rowOars(rig,now,step,near=false){
    const {dir,angle,pitch}=rig,side=dir===1||dir===2,sign=dir===1||dir===3?-1:1;
    const phase=now*Math.PI/250,reach=Math.cos(phase),dip=Math.sin(phase);
    // The grip follows the rower's lean relative to the bench. A blade
    // enters the water on the power stroke and clears it on recovery.
    const grip=Math.round((angle-pitch)*4);
    for(const flank of [-1,1]){
      if(side&&near!==(flank===1))continue;
      const gx=grip+(side?(step===1?5:2)*sign:flank*5),gy=-3;
      const ex=Math.round(side?(flank<0?14+5*reach:7*reach)*sign:flank*(19+2*dip));
      const ey=Math.round((side?flank*13:6*reach*sign)-1+3*dip);
      ctx.strokeStyle='#362937';ctx.lineWidth=3;ctx.beginPath();ctx.moveTo(gx,gy);ctx.lineTo(ex,ey);ctx.stroke();
      ctx.strokeStyle='#f5c482';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(gx,gy-1);ctx.lineTo(ex,ey-1);ctx.stroke();
      ctx.fillStyle='#55333a';ctx.fillRect(ex-(side?2:3),ey-(side?3:2),side?4:6,side?6:4);
      ctx.fillStyle='#e69945';ctx.fillRect(ex-(side?1:2),ey-(side?2:1),side?2:4,side?4:2);
      if(dip>0){
        ctx.fillStyle='#a8f7e5';ctx.fillRect(ex-3,ey+2,6,1);ctx.fillRect(ex+2,ey-1,3,1);
        ctx.fillStyle='#e3fff3';ctx.fillRect(ex-4,ey+3,3,1);
      }else if(reach<0){
        ctx.fillStyle='#c4fff4';ctx.fillRect(ex+1,ey+3-Math.round(dip*3),1,2);
      }
    }
  }
  function actor(px,py,flags,self,name,now,dx=0,dy=0,motion=null,pose=null,labels=null,appearance=null){
    const pad=flags&16?64:40;if(px<-pad||px>W+pad||py<-pad||py>H+pad)return;
    const layer=flags&3,role=(flags>>2)&3,pal=role===3?2:self?1:role===2?3:0;
    const moving=motion?motion.moving:Math.abs(dx)+Math.abs(dy)>.01;
    const dir=motion?motion.dir:!moving?0:Math.abs(dx)>Math.abs(dy)?(dx<0?1:2):dy<0?3:0;
    if(layer===1&&(flags&16)&&role===0&&!pose){
      const rig=anglerRig(now,1,light.weather,null,motion??{moving},dir,Math.round(px),Math.round(py));
      ctx.save();ferryTransform(ctx,rig);
      schoolArt.ocean.ferry(ctx,0,0,dir,now,moving,self);
      ctx.restore();return;
    }
    const idle=idleFrame(now,self?0:Math.round(px+py)%97);
    const f=moving?1+(motion?Math.floor(motion.distance/3.25)%8:Math.floor(now/90)%8):[0,9,10][idle];
    px=Math.round(px);py=Math.round(py);
    const fishing=role!==0||pose!==null,local=pose!==null;
    if(fishing&&!pose){pose=fishingPose(now,350,CAST_MS+now%60000,layer);if((layer===0||layer===3)&&motion?.x!==undefined)pose=aimShorePose(pose,motion.x,motion.y,layer);}
    const transition=!fishing?transitionPose(motion?.transition,now):null;
    const style=self?visualIndex(appearance?.hat,4):0,look=self?equipmentLook(appearance?.blank,appearance?.line):equipmentLook();
    if(motion?.mooring&&walkLayer(layer)&&!transition){
      // The on-foot layer in the shared water slip is a boarding float.
      ctx.fillStyle='#37656c';ctx.fillRect(px-8,py-3,17,8);
      ctx.fillStyle='#73513b';ctx.fillRect(px-8,py-4,16,6);
      ctx.fillStyle='#c6a276';ctx.fillRect(px-7,py-3,14,4);
      ctx.fillStyle='#e3c59a';ctx.fillRect(px-7,py-3,14,1);
      ctx.fillStyle='#85664b';for(let u=-4;u<7;u+=4)ctx.fillRect(px+u,py-2,1,3);
    }
    if(transition){
      const t=transition,boatDir=dir,before=ctx.globalAlpha??1;
      // The actual movement layer is already confirmed. A short visual blend
      // does not change the camera, collision, input or authoritative position.
      if(t.diving){
        const diving=t.to===2,q=diving?t.t:1-t.t;
        if(q<.76){ctx.globalAlpha=before*(1-q*.85);blit(ctx,skiffs[boatDir],px-17,py-13);blit(ctx,seatLegs[boatDir],px-10,py-2);drawFigure(seated[pal][boatDir][0],px-10,py-17-Math.round(Math.sin(q*Math.PI)*6),style);blit(ctx,skiffRail[boatDir],px-17,py-13);}
        if(q>.20){ctx.globalAlpha=before*Math.min(1,(q-.20)/.45);drawFigure(diver[pal][dir][t.step%2],px-10,py-18+Math.round((1-q)*9),style);}
        ctx.globalAlpha=before;
      }else{
        const boarding=t.to===1,q=boarding?t.ease:1-t.ease,by=py+Math.round(Math.sin(now*.003)*q);
        ctx.globalAlpha=before*(.35+.65*q);blit(ctx,skiffs[boatDir],px-17,by-13);ctx.globalAlpha=before;
        if(q<.58){drawFigure(people[pal][dir][1+t.step],px-10,by-21-Math.round(Math.sin(q*Math.PI)*5),style);}
        else {blit(ctx,seatLegs[boatDir],px-10,by-2);drawFigure(seated[pal][boatDir][0],px-10,by-17,style);}
        if(q>.35)blit(ctx,skiffRail[boatDir],px-17,by-13);
      }
      paintSplash(ctx,px,py,t,now);
    }else {
      const heading=fishing?(pose.facing===-1?1:2):dir;
      const rig=anglerRig(now,layer,light.weather,pose,motion??{moving},heading,px,py);
      const boat=layer===1,land=walkLayer(layer),step=[0,1,2,1][Math.floor(now/125)%4];
      if(land)coastArt.shadow(ctx,px,py,12,light,22);
      if(boat){
        ctx.save();rigTransform(ctx,rig);
        blit(ctx,skiffs[heading],-17,-13);
        if(moving&&!fishing)rowOars(rig,now,step);
        blit(ctx,seatLegs[heading],-10,-2);
        ctx.restore();
      }
      if(layer===2){
        ctx.save();rigTransform(ctx,rig,true);
        drawFigure(diver[pal][fishing?2:dir][Math.floor(now/220)%2],-10,-18,style);
        const hand=!pose?null:pose.cast?castHands[pose.frame]:[7,[-12,-11,-12,-14,-12][pose.f]];
        paintDiveLoad(ctx,rig,now,hand);
        ctx.restore();
      }else{
        const seatedFrame=moving?1+step%2:[0,3,4][idle];
        const body=pose?.cast?casts[pal][pose.frame]:fishing?anglers[pal][pose.f]:
          boat?seated[pal][heading][seatedFrame]:people[pal][dir][f];
        const u=-body.w/2,v=pose?.cast?-24:fishing?-22:-21;
        const top=boat?(pose?.cast?-19:-17):v;
        // Keep both soles planted through a lean or a sudden reel. The
        // jacket overlaps the waist seam as the upper body crouches.
        if(land){
          const cut=-v-7;
          ctx.save();ctx.translate(px,py);
          if(rig.facing<0)ctx.scale?.(-1,1);
          ctx.drawImage(atlas,body.x,body.y+cut,body.w,body.h-cut,u,-7,body.w,body.h-cut);
          ctx.restore();
        }
        ctx.save();rigTransform(ctx,rig,true);
        const hatX=u+body.hatX+8,hatY=top+body.hatY;
        if(self)paintScarf(ctx,rig,now,hatX,hatY+11);
        drawFigure(body,u,top,style,boat?17:-v-4);
        if(self)paintRainGear(ctx,rig,now,hatX,hatY,land&&moving);
        ctx.restore();
      }
      if(boat){
        ctx.save();rigTransform(ctx,rig);
        blit(ctx,skiffRail[heading],-17,-13);
        if(self&&appearance?.skiffTrim){
          ctx.fillStyle=appearance.skiffTrim;
          if(heading===1||heading===2)ctx.fillRect(-6,3,12,1);
          else ctx.fillRect(-5,6,10,1);
        }
        if(moving&&!fishing&&(heading===1||heading===2))rowOars(rig,now,step,true);
        ctx.restore();
        paintWaterContact(ctx,rig,now,self);
      }
      if(pose?.cast)castRod(px,py,layer,pose,look,rig);
      else if(fishing)rod(px,py,pal,layer,pose,local,look,rig);
    }
    if(name){const label=()=>{const labelY=py-(layer===1?25:30);ctx.font='8px monospace';ctx.textAlign='center';ctx.fillStyle='#18363b';ctx.fillText(name,px+1,labelY+1);ctx.fillStyle='#f8e8c2';ctx.fillText(name,px,labelY);};if(labels)labels.push(label);else label();}
  }
  function catchFish(now,x,y,weight,pose=fishingPose(now,weight,now%60000,1),species){
    if(pose.cast||pose.extension<.6)return;
    const px=x+pose.dx,py=y+pose.dy;
    const giant=bossBySpecies(species)||roamerBySpecies(species);
    const before=ctx.globalAlpha??1;
    if(pose.escape&&!pose.reduced)escapeWake(ctx,x,y,pose);
    if(pose.landing||pose.escape)ctx.globalAlpha=before*pose.alpha;
    if(!ctx.globalAlpha){ctx.globalAlpha=before;return;}
    paintDisplacement(ctx,px,py,pose,now,submerged);
    if(weight===1000000){
      bossArt.drawEncounter(ctx,x,y,pose);
    }else{
      if(giant)drawRegionalWake(ctx,px,py,pose,species);
      else if(submerged)deepArt.catchCurrent(ctx,px,py,pose,now);
      else if(!pose.landing)speciesArt.wake(ctx,px,py,pose,now);
      swimSprite(ctx,px,py,pose,()=>{
        const scale=pose.scale;
        if(!speciesArt.centered(ctx,species,pose.tail,0,0,scale)){
          const s=fish[fishFamily(weight)][pose.tail];
          blit(ctx,s,-s.w*scale/2,-s.h*scale/2,scale);
        }
        if(!submerged&&!giant&&!pose.landing)speciesArt.spray(ctx,0,0,pose,now);
      });
    }
    ctx.globalAlpha=before;
  }
  function landingPose(weight,age,species,last,layer){
    const duration=landingDuration(weight,species);
    if(age<0||age>=duration)return null;
    const origin=last&&!last.cast?last:fishRun(weight,0,layer,Infinity,weight===1000000?4:0,0,W,H);
    return haulPose(origin,age,duration,layer);
  }
  function landed(now,x,y,weight,age,species,last,layer=1){
    const pose=landingPose(weight,age,species,last,layer);
    if(pose)catchFish(now,x,y,weight,pose,species);
  }
  return {masterPortrait:masterArt.portrait,world,town,npcNear,converse,petNear:pets.nearest,pet:pets.greet,drawPets,actor,catchFish,fishingPose,castPose,landingPose,landed,fishPortrait,drawDepth,finishWorld,lightState,setWeatherOverride,drawBoatReflections,npcPortrait,anglerPortrait,drawTownActor,townLabel,boardingSprite:()=>({...boarding})};
}
