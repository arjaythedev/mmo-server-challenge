import {visualTerrainMask} from './world-layout.js';
// Client-only pixel art. All artwork is rasterized once into a shared atlas.
// Nothing here reads/writes network state, collision, or game rules.
import { fishFamily } from './fish-visuals.js';
import villageServices from './village-services.json' with {type:'json'};
import taverns from './taverns.json' with {type:'json'};
import specialistData from './specialists.json' with {type:'json'};
import {createSpeciesArt} from './species-art.js';
import { createDeepArt } from './deep-art.js';
import { createBossArt, bossPose, regionalBossPose, drawRegionalWake, landingDuration } from './boss-art.js';
import {bossBySpecies,bossNear} from './boss-catalog.js';
import {roamerBySpecies} from './roamer-ui.js';
import { coastalThemes, coastalMix, coastalLight, islandIdentity, createCoastalArt, depthOrder, gullPose, GULL_COUNT, waveMotion } from './coastal-art.js';
import { hatStyles, visualIndex, equipmentLook, idleFrame, transitionPose, paintSplash } from './character-art.js';
import { createVillageFillArt, cottageLook } from './village-fill.js';
import {LANDMARK_WIDTH,LANDMARK_HEIGHT,LANDMARK_FOOT,LANDMARK_X,LANDMARK_Y,landmarkTheme,paintLandmark,paintLandmarkLights} from './landmark-art.js';
import {FOREST_W,FOREST_H,paintForestTree} from './forest-art.js';
import {paintFlag} from './ambient-art.js';
import {createVillageGroundPlan,paintVillageRoad,paintVillageGrass,paintVillagePlot,paintVillageDoorstep,villageGreen,paintMarketGround} from './village-ground.js';
import {createDomesticPlan,domesticItems,paintDomesticAnimal,paintDomesticFixture} from './domestic-art.js';
import {createWildlifePlan,visibleWildlife,paintWildlife} from './wildlife-art.js';
import {paintQuayDetail} from './quay-art.js';
import {createGullPlan,visibleCoastalGulls,createGullArt,paintGullSplash} from './gull-art.js';
import {createSceneryIndex,visibleScenery,createSceneryQuery,createChunkWindow} from './scenery-index.js';
import {createVegetationPlan,vegetationDensity,paintUnderstory,paintWildGround} from './vegetation-art.js';
import {createAmbientPlan,ambientVisible,paintAmbient,windAt,windFrame} from './ambient-art.js';
import {createShadowPlan,paintShadowChunk} from './shadow-art.js';
import {WEATHER_MODES,weatherAt,paintWeather,paintRainImpact} from './weather-art.js';
import {reflectionWater,waterRectangles,withWaterClip,createReflectionPlan,paintStaticReflection,paintWaterGlint,reflectSprite} from './reflection-art.js';
import {seaReflectionBands} from './landform-art.js';
import { STARTER_SECTORS, HARBOR_SECTORS, districtCenter, districtCell, mainland, pierPart, arterialRoad, ISLAND_BOUNDS, beachBand, ridgeHeight, palmCell, oceanRock, STARTER_TOWN, starterProp, cellCenter, STARTER_DOCKS, starterDockAtRow, aimShorePose } from './world-layout.js';
import { paintIslandSurface, paintTrenchSurface, createPalmArt } from './island-art.js';
import {coastPattern,paintCoastPattern} from './shoreline-art.js';
import {CENTRAL_ISLANDS,centralCell,centralHeight,centralShape,centralBounds,centralBeach,centralPort,centralShop,centralShoalAt,walkLayer} from './central-islands.js';
import {NPCS,masterPosition,masterHomeAt} from './masters.js';
import {createMasterArt} from './master-art.js';
import {createSchoolArt,paintSchoolGround,paintGroundPatch} from './school-art.js';
import {paintCivilian} from './civilian-art.js';
import {compileTownSchedules,townActivityPose,serviceActivity,paintTownActivity} from './town-activity.js';
import {reefCell,paintReef,paintOceanRock,visibleOffshoreBirds} from './ocean-art.js';
const TILE = 32, CHUNK = 8, LIMIT = 16, SCALE = 1.28;

export const CAST_MS = 760;
const hash = (x,y) => (Math.imul(x+17, 374761393) ^ Math.imul(y+31, 668265263)) >>> 0;
const canvas = (w,h) => Object.assign(document.createElement('canvas'), {width:w,height:h});

export function createWorldArt(ctx, mask, village, renderMode='reference') {
  // Display-only experiments, isolated from the simulation and protocol.
  const cacheScenery=renderMode==='scenery'||renderMode==='cached';
  const cacheChunks=renderMode==='chunks'||renderMode==='cached';
  const cachePaths=renderMode==='paths'||renderMode==='cached';
  let W = 384, H = 256;
  const masterArt=createMasterArt(),speciesArt=createSpeciesArt(),schoolArt=createSchoolArt();
  const atlas = canvas(512,1280), a = atlas.getContext('2d');
  let ax=0, ay=0, row=0;
  function sprite(w,h,paint) {
    if(ax+w>atlas.width){ax=0;ay+=row;row=0;}
    if(ay+h>atlas.height) throw Error('Pixel atlas overflow');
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
    paint(r,poly);a.restore();ax+=w;row=Math.max(row,h);return s;
  }
  function blit(g,s,x,y,scale=1){g.drawImage(atlas,s.x,s.y,s.w,s.h,Math.round(x),Math.round(y),s.w*scale,s.h*scale);}
  const blitPlant=(g,s,x,y,w,h)=>g.drawImage(atlas,s.x,s.y,s.w,s.h,x,y,w,h);
  const sea=[['#397f86','#40888b','#56a29e'],['#235964','#2d6973','#42818a'],['#143b4b','#194757','#286172']];
  const water=sea.map(([base,mid,light],type)=>Array.from({length:4},(_,v)=>sprite(32,32,r=>{
    r(0,0,32,32,base);
    // Quiet, seamless grain; animated highlights are separate.
    for(let i=0;i<5;i++){const h=hash(v*13+i,type*9+i);r(2+(h%25),2+((h>>>8)%27),2+(h%3),1,i===3?light:mid);}
    if(type===2){r(5+v*4,22,5,1,'#102f41');r(7+v*4,23,2,1,'#102f41');}
  })));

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
  const dock=Array.from({length:3},(_,v)=>sprite(32,32,r=>{
    // Planks cover the full dual-layer cell, including the edge rails.
    r(0,0,32,32,'#73513b');r(0,0,32,1,'#d0a97a');r(0,30,32,2,'#8b6348');r(0,31,32,1,'#c99f72');
    for(let i=0;i<8;i++){
      const x=i*4;r(x,2,3,24,['#bc9368','#d2aa77','#b78a5e'][(i+v)%3]);
      r(x,2,3,1,'#e1bd8b');r(x+1,5+(i*7)%15,2,1,'#986f4d');r(x+1,23,1,1,'#694c3d');
    }
    r(0,26,32,2,'#8b6348');r(0,28,32,1,'#d4a97a');
    for(const y of [0,24]){r(1,y,4,6,'#4e4537');r(1,y,3,2,'#e1c18d');r(2,y+3,2,1,'#c99d6a');}
  }));
  // The pier cap is solid layer-zero decking; the water slip is alongside.
  const boarding=sprite(32,32,r=>{
    r(0,0,32,32,'#73513b');r(0,0,32,1,'#d0a97a');r(0,31,32,1,'#c99f72');
    for(let i=0;i<8;i++){
      const x=i*4;r(x,2,3,26,['#c29b70','#d2ae80','#b58d63'][i%3]);
      r(x,2,3,1,'#e5c298');r(x+1,7+(i*7)%15,2,1,'#986f4d');
    }
    // Distinguish the lower boarding float from the normal fishing pier.
    r(0,27,32,3,'#956d4e');r(0,28,32,1,'#e1b783');
    r(28,1,3,30,'#8c6247');r(29,2,1,28,'#ddb47f');
    for(const x of [2,25])for(const y of [1,24]){
      r(x,y,4,7,'#534537');r(x,y,4,2,'#e2c18d');r(x+1,y+3,2,1,'#c99d6a');
    }
    // Chevron points south toward the separate boarding slip.
    r(15,10,2,9,'#f3d395');r(11,16,3,2,'#f3d395');r(14,19,4,2,'#f3d395');r(18,16,3,2,'#f3d395');
    r(4,14,6,2,'#5c5b4f');r(6,13,2,4,'#b2aa90');
  });
  const ferry=sprite(96,32,(r,p)=>{
    p([[0,15],[8,7],[75,7],[95,16],[78,28],[10,28]],'#493e38');
    p([[3,15],[11,9],[75,9],[90,16],[76,24],[10,24]],'#c49a66');
    r(13,24,61,3,'#97563f');r(15,21,58,2,'#efe0ae');
    r(23,9,29,11,'#f1d6a0');r(20,7,35,4,'#437a78');
    for(let x=26;x<50;x+=8)r(x,12,5,5,'#395c65');
    r(64,1,2,19,'#694d39');r(66,1,10,4,'#df9d5c');
    r(11,12,6,7,'#8a654b');r(77,14,4,4,'#805c43');
  });
  const homes=Array.from({length:7},(_,job)=>sprite(LANDMARK_WIDTH,LANDMARK_HEIGHT,(r,p)=>paintLandmark(r,p,job,0)));
  const elders=[homes[4],...[1,2].map(t=>sprite(LANDMARK_WIDTH,LANDMARK_HEIGHT,(r,p)=>paintLandmark(r,p,4,t)))];
  const forestArt=Array.from({length:3},(_,v)=>Array.from({length:3},(_,f)=>sprite(FOREST_W,FOREST_H,(r,p)=>paintForestTree(r,p,v,f))));
  const tree=coastalThemes.map(theme=>Array.from({length:3},(_,v)=>Array.from({length:3},(_,f)=>sprite(19,23,(rawR,rawP)=>{
    const c=theme.leaves,bend=[-1,0,1][f],r=(x,y,w,h,col)=>rawR(x+(y<15?bend:0),y,w,h,col);
    const p=(points,col)=>rawP(points.map(([x,y])=>[x+(y<15?bend:0),y]),col);
    r(7,13,4,9,'#705b43');r(8,15,1,6,'#ac875b');
    if(v===0){ // broad shade tree with lopsided crown
      p([[2,7],[5,2],[10,1],[15,4],[17,10],[15,16],[11,18],[4,17],[1,12]],c[0]);
      p([[3,7],[7,3],[12,3],[15,7],[14,13],[9,15],[3,13]],c[1]);
      r(5,5,5,2,c[3]);r(3,9,5,2,c[2]);r(10,10,5,2,c[2]);
    }else if(v===1){ // low spreading orchard tree, fruit under canopy
      p([[1,9],[4,5],[8,6],[11,3],[16,6],[18,12],[15,16],[5,16],[1,13]],c[0]);
      p([[3,9],[6,6],[10,8],[13,5],[16,9],[15,13],[4,14]],c[1]);
      r(5,8,4,2,c[3]);r(12,7,3,2,c[2]);for(const [x,y] of [[4,12],[11,10],[14,13]])r(x,y,2,2,'#d4a565');
    }else{ // taller tropical broadleaf; visible trunk and two crowns
      p([[8,1],[13,3],[15,8],[12,12],[5,12],[3,7],[5,3]],c[0]);p([[8,2],[12,4],[13,8],[8,10],[5,7]],c[1]);
      p([[2,11],[5,8],[10,10],[15,8],[17,13],[13,17],[5,16]],c[0]);p([[3,11],[6,10],[10,12],[15,10],[14,14],[5,14]],c[2]);
      r(6,4,4,2,c[3]);
    }
  }))));
  const props=Array.from({length:4},(_,v)=>sprite(14,14,(r,p)=>{
    if(v===0){r(1,5,12,8,'#73573d');r(2,6,10,6,'#c09966');r(2,6,10,1,'#edd2a0');r(4,8,1,4,'#8c6b4b');r(9,8,1,4,'#8c6b4b');r(2,11,10,1,'#896347');}
    if(v===1){r(4,3,7,10,'#6b5140');r(5,4,5,8,'#bc9160');r(4,5,7,1,'#493f37');r(4,10,7,1,'#493f37');r(5,3,5,1,'#e2bf88');}
    if(v===2){p([[1,10],[4,5],[9,4],[13,8],[12,12],[3,12]],'#607a70');p([[3,9],[5,5],[9,5],[11,8],[8,9]],'#9eb2a0');r(5,10,5,1,'#7e9383');}
    if(v===3){r(2,9,10,4,'#768e54');for(let i=0;i<4;i++){r(3+i*2,5+(i%2)*2,1,6,'#527c54');r(2+i*2,5+(i%2)*2,2,2,i%2?'#e3bc79':'#f3d898');}}
  }));
  const sign=sprite(15,13,r=>{r(6,3,3,10,'#584a38');r(7,3,1,10,'#cfa77a');r(0,0,15,7,'#6b533b');r(1,1,13,5,'#e7c58b');r(4,3,7,1,'#4e766f');r(8,2,3,3,'#4e766f');});
  // Sprite actor palettes encode the existing self/role colors, not new roles.
  const clothes=[['#4e786d','#83b5a0','#b5d2aa'],['#a36838','#df9751','#f6cb77'],['#67505d','#bc8279','#eaa99a'],['#32696d','#69a4a8','#a3d1c3']];
  // Idle, eight contacts/passing poses, breathing and blink in four directions.
  // The phase follows distance traveled rather than a free-running clock.
  const people=clothes.map(([shade,body,hat],palette)=>Array.from({length:4},(_,dir)=>Array.from({length:11},(_,frame)=>sprite(20,23,(r,p)=>{
    const walking=frame>=1&&frame<=8,blink=frame===10;
    const phase=(frame+7)%8,swing=walking?[3,2,0,-2,-3,-2,0,2][phase]:0;
    const bob=frame===9||walking&&(phase===2||phase===6)?-1:0;
    const side=dir===1||dir===2, facing=dir===1?-1:1, back=dir===3;
    const cx=10+(side?facing:0), head=4+bob, hip=15+bob;
    const skin='#e7b18a',pants='#3e5358',boots='#253941';
    r(4,21,12,1,'#66806a');r(6,22,8,1,'#66806a');
    if(side){
      // Far leg is drawn before the torso; near leg passes in front.
      const far=cx-Math.round(swing*facing*.85),near=cx+Math.round(swing*facing*.85);
      p([[cx-2,hip],[cx+1,hip],[far+1,19],[far-2,19]],'#34494e');r(far-2,19,4,2,boots);
      p([[cx-1,hip],[cx+2,hip],[near+2,19],[near-1,19]],pants);r(near-1,19,4,2,boots);
      const hand=cx-2+Math.round(-swing*facing*.6);
      p([[cx-4,10+bob],[cx-1,10+bob],[hand+1,15+bob],[hand-2,15+bob]],shade);r(hand-1,15+bob,2,2,skin);
      r(cx-4,8+bob,8,8,shade);r(cx-3,9+bob,6,5,body);r(cx-3,14+bob,6,1,'#c6a879');
      const hand2=cx+Math.round(swing*facing*.8);
      p([[cx+1,9+bob],[cx+4,10+bob],[hand2+2,14+bob],[hand2-1,15+bob]],body);r(hand2,14+bob,2,2,skin);
      r(cx-3,head,6,5,skin);r(cx+facing*3,head+2,1,2,skin);if(!blink)r(cx+facing*2,head+2,1,1,'#34494e');else r(cx+facing*2,head+3,1,1,'#a16b54');
      r(cx-facing*3,head,1,4,'#705240');
    }else{
      const legA=frame?Math.round(swing*.65):0,legB=-legA;
      const liftA=legA<0?1:0,liftB=legB<0?1:0;
      r(6,hip,3,4-liftA,pants);r(11,hip,3,4-liftB,pants);
      r(5,19-liftA,4,2,boots);r(11,19-liftB,4,2,boots);
      r(5,8+bob,10,8,shade);r(6,9+bob,8,5,body);r(6,14+bob,8,1,'#c6a879');
      const a=back?legA:legB,b=back?legB:legA;
      r(3,10+bob+Math.sign(a),3,5,shade);r(14,10+bob+Math.sign(b),3,5,body);
      r(3,14+bob+Math.sign(a),3,2,skin);r(14,14+bob+Math.sign(b),3,2,skin);
      r(6,head,8,5,back?'#735542':skin);
      if(!back){r(7,head+(blink?3:2),1,1,blink?'#a16b54':'#34494e');r(12,head+(blink?3:2),1,1,blink?'#a16b54':'#34494e');r(9,head+4,2,1,'#b47b63');}
      else{r(7,head+1,6,2,'#956c4d');r(8,10+bob,4,3,shade);}
    }
    p([[cx-7,4+bob],[cx-4,1+bob],[cx+4,1+bob],[cx+7,4+bob],[cx+7,5+bob],[cx-7,5+bob]],shade);
    r(cx-4,1+bob,8,3,hat);r(cx-5,4+bob,10,1,body);
    if(palette===1)r(cx-3,2+bob,3,1,'#fff0b2');
  }))));
  // Fishing body poses have a planted stance, changing shoulder angle and grip.
  const anglers=clothes.map(([shade,body,hat])=>Array.from({length:5},(_,f)=>sprite(26,25,(r,p)=>{
    const lean=[2,0,-1,-3,-1][f],c=13+lean,bob=f===3?1:0;
    r(5,22,16,1,'#60756a');r(7,23,12,1,'#60756a');
    p([[11,15],[15,15],[12,20],[8,21],[6,19]],'#3b5055');r(5,20,6,2,'#263d45');
    p([[13,15],[17,15],[19,19],[18,21],[15,21]],'#344b52');r(16,20,5,2,'#263d45');
    p([[c-4,8+bob],[c+3,8+bob],[17,16],[10,17]],shade);
    p([[c-3,9+bob],[c+2,9+bob],[15,14],[11,15]],body);r(11,15,5,1,'#d5b783');
    r(c-4,4+bob,7,5,'#e7b18a');r(c+3,6+bob,1,2,'#e7b18a');r(c+1,6+bob,1,1,'#34494e');
    p([[c-7,4+bob],[c-4,1+bob],[c+3,1+bob],[c+7,4+bob],[c+7,5+bob],[c-7,5+bob]],shade);r(c-4,1+bob,7,3,hat);
    const handY=[10,11,10,8,10][f];
    p([[c+1,9+bob],[c+4,10+bob],[22,handY],[22,handY+3],[17,handY+3]],body);
    p([[c-2,11+bob],[c,13+bob],[20,handY+4],[21,handY+1],[15,handY+2]],shade);
    r(21,handY,3,3,'#e7b18a');r(22,handY+1,1,1,'#f3c6a0');
  })));
  // Six original casting silhouettes, registered to the animated rod grip.
  const castHands=[[-3,-13],[-8,-17],[-3,-21],[7,-16],[10,-10],[9,-12]];
  const casts=clothes.map(([shade,body,hat])=>castHands.map(([hx,hy],f)=>sprite(30,27,(r,p)=>{
    const c=15+[0,-2,-3,1,3,1][f],handX=15+hx,handY=24+hy;
    r(5,24,20,1,'#647c65');r(8,25,14,1,'#647c65');
    p([[12,16],[16,16],[12,22],[8,23],[7,20]],'#3d5358');r(6,22,7,2,'#273b43');
    p([[15,16],[19,16],[22,22],[20,24],[17,24]],'#3b4b52');r(18,22,6,2,'#273b43');
    p([[c-4,8],[c+3,8],[18,17],[11,18]],shade);p([[c-3,9],[c+2,9],[16,15],[11,16]],body);r(12,16,5,1,'#c6a879');
    r(c-4,4,7,5,'#e7b18a');r(c+3,6,1,2,'#e7b18a');r(c+1,6,1,1,'#34494e');
    p([[c-7,4],[c-4,1],[c+3,1],[c+7,4],[c+7,5],[c-7,5]],shade);r(c-4,1,7,3,hat);
    p([[c-4,10],[c-1,10],[handX+1,handY+2],[handX-1,handY+4]],shade);
    p([[c+1,8],[c+4,9],[handX+1,handY+1],[handX-1,handY+3]],body);r(handX-1,handY-1,3,3,'#e7b18a');
  })));
  // Town NPCs have their own silhouettes and occupation props, not player IDs.
  const townTypes=[
    ['#704f42','#bc835b','#d9bc84'], // fishmonger, apron + fish
    ['#53494b','#a97559','#ad937b'], // rodsmith, leather apron + hammer
    ['#694e57','#b9858d','#e7b791'], // innkeeper, tray + kerchief
    ['#43576a','#748c9b','#c9ac75'], // harbormaster, uniform + cap
    ['#6d6948','#a5a476','#cfceb0'], // elder, beard + cane
    ['#446951','#79a07a','#d5ba8c'], // dockhand, crate
    ['#6c557a','#b29ab6','#d9bd92'], // villager, basket
  ];
  const towns=townTypes.map(([shade,body,hat],job)=>Array.from({length:2},(_,dir)=>Array.from({length:5},(_,f)=>sprite(25,25,(r,p)=>{
    const walk=f===1||f===2,step=f===1?1:f===2?-1:0,bob=f===2?-1:0;
    const work=f===3||f===4, action=f===4?1:0, flip=dir?-1:1;
    const skin=job===5?'#b88868':'#e4b58d',cx=12, hand=cx+flip*5;
    r(6,23,13,1,'#60765e');r(8,24,9,1,'#60765e');
    r(9,16,3,5-(step<0?1:0),'#445259');r(14,16,3,5-(step>0?1:0),'#354950');r(8,21-(step<0?1:0),5,2,'#2a3c42');r(13,21-(step>0?1:0),5,2,'#2a3c42');
    const wide=job===0||job===2?6:5;
    p([[cx-wide,9+bob],[cx+wide,9+bob],[cx+wide+1,17],[cx-wide-1,17]],shade);
    r(cx-wide+1,10+bob,wide*2-2,5,body);r(9,15,7,1,'#c3a77e');
    r(8,4+bob,8,6,skin);r(dir?9:14,6+bob,1,1,'#394750');r(9,8+bob,1,1,'#b07859');
    if(job===4){r(8,7,8,3,'#d4d6c4');r(10,10,4,2,'#b7c3b4');r(9,2,6,3,'#d6d7c6');}
    else if(job===2){p([[7,3],[10,1],[15,2],[17,5],[16,7],[7,5]],hat);r(7,5,3,5,shade);r(15,5,2,5,shade);}
    else {r(8,2+bob,8,3,hat);r(dir?5:8,4+bob,12,1,shade);if(job===3)r(11,2,3,1,'#efd38b');}
    r(5,10+bob+step,3,5,body);r(17,10+bob-step,3,5,shade);r(5,14+bob+step,3,2,skin);r(17,14+bob-step,3,2,skin);
    if(job<=2){r(9,11,7,7,job===1?'#835e49':'#dac6a1');r(9,11,1,6,'#ae9470');}
    if(job===0){const y=13-action; p([[3,y],[5,y-2],[11,y-1],[13,y+1],[9,y+3],[5,y+2],[2,y+3]],'#568d90');r(10,y,1,1,'#e4d5a5');}
    if(job===1){const y=work?9-action*4:12;r(hand,y,2,7,'#a37e52');r(hand-2,y,6,3,'#778e90');}
    if(job===2){const y=13-action;r(2,y+2,9,2,'#8c694d');r(4,y-1,3,3,'#ecddac');r(8,y,2,2,'#c6976d');}
    if(job===3){r(10,10,5,1,'#e4bf76');r(12,11,2,2,'#e4bf76');r(hand,work?7:15,3,3,skin);}
    if(job===4){r(dir?3:20,13,2,10,'#8c6a48');r(dir?3:18,13,4,1,'#c0a477');}
    if(job===5&&walk){r(6,12+bob,12,9,'#73573c');r(7,13+bob,10,7,'#c69b64');r(7,13+bob,10,1,'#eed2a0');r(9,15+bob,1,5,'#8e6b47');r(15,15+bob,1,5,'#8e6b47');}
    if(job===6){const x=dir?2:17;r(x,15+bob,7,5,'#aa7d52');r(x+1,13+bob,5,1,'#d6b480');r(x,17+bob,7,1,'#e2bf8c');}
  }))));
  for(let type=0;type<5;type++)towns[9+type]=Array.from({length:2},(_,dir)=>Array.from({length:3},(_,f)=>sprite(25,25,(r,p)=>paintCivilian(r,p,type,dir,f))));
  // Wider two-layer hulls: the rear hull/bench sits behind the seated angler,
  // and the near gunwale is composited over their tucked legs.
  const skiffs=Array.from({length:4},(_,dir)=>sprite(34,26,(r,p)=>{
    const side=dir===1||dir===2;
    if(side){
      p([[0,12],[7,4],[25,4],[34,11],[28,20],[8,21]],'#28525b');
      p([[1,10],[7,3],[25,3],[33,10],[27,18],[8,19]],'#634b39');
      p([[3,10],[8,5],[24,5],[30,10],[26,16],[9,17]],'#d3ad77');
      p([[6,10],[10,7],[24,7],[28,10],[24,15],[10,15]],'#997653');
      r(10,5,3,12,'#bd935e');r(10,5,3,1,'#f0d19a');
      r(19,5,3,12,'#d6af7a');r(19,5,3,1,'#f0d19a');
      r(dir===1?4:28,9,2,2,'#f6d9a0');
      r(8,4,17,1,'#efc68f');
    }else{
      p([[17,0],[25,6],[27,16],[23,23],[11,23],[7,16],[9,6]],'#28525b');
      p([[17,0],[24,5],[26,15],[22,21],[12,21],[8,15],[10,5]],'#634b39');
      p([[17,2],[22,6],[23,14],[20,19],[14,19],[11,14],[12,6]],'#d3ad77');
      r(12,7,11,3,'#aa8058');r(12,7,11,1,'#efcb94');
      r(12,14,11,3,'#c99e6a');r(12,14,11,1,'#efcb94');
      r(16,dir===3?3:18,2,2,'#f6d9a0');
    }
  }));
  const skiffRail=Array.from({length:4},(_,dir)=>sprite(34,26,(r,p)=>{
    if(dir===1||dir===2){
      p([[1,10],[8,16],[26,16],[33,10],[28,20],[8,21]],'#684a37');
      p([[3,12],[9,16],[25,16],[31,12],[27,18],[8,19]],'#b38b61');
      r(9,16,17,1,'#eed1a0');r(9,19,18,1,'#8f644a');
    }else{
      p([[8,14],[13,18],[21,18],[26,14],[25,19],[22,23],[12,23],[9,19]],'#684a37');
      r(12,19,10,2,'#b38b61');r(13,19,8,1,'#eed1a0');r(12,22,10,1,'#8f644a');
    }
  }));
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
  const seated=clothes.map(([shade,body,hat],palette)=>Array.from({length:4},(_,dir)=>Array.from({length:5},(_,f)=>sprite(20,17,(r,p)=>{
    const idle=f===0||f>=3,blink=f===4;
    const side=dir===1||dir===2,sg=dir===1?-1:1,back=dir===3,bob=f===2||f===3?-1:0;
    const cx=10+(side?sg:0),skin='#e7b18a';
    r(cx-4,8+bob,8,7,shade);r(cx-3,9+bob,6,5,body);r(cx-3,13+bob,6,1,'#c6a879');
    if(side){
      const reach=idle?2:f===1?4:0,hx=cx+sg*reach;
      p([[cx-3,9+bob],[cx,9+bob],[hx+1,13+bob],[hx-1,14+bob]],shade);
      r(hx-1,13+bob,3,2,skin);
      p([[cx+1,9+bob],[cx+3,10+bob],[hx+3,12+bob],[hx+2,14+bob]],body);r(hx+1,12+bob,2,2,skin);
      r(cx-3,4+bob,6,5,skin);r(cx+sg*3,6+bob,1,2,skin);r(cx+sg*2,6+bob+(blink?1:0),1,1,blink?'#a16b54':'#34494e');
      r(cx-sg*3,4+bob,1,4,'#705240');
    }else{
      const spread=f===1?2:f===2?0:1;
      r(5-spread,10+bob,3,4,shade);r(12+spread,10+bob,3,4,body);
      r(5-spread,13+bob,3,2,skin);r(12+spread,13+bob,3,2,skin);
      r(6,4+bob,8,5,back?'#735542':skin);
      if(!back){r(7,6+bob+(blink?1:0),1,1,blink?'#a16b54':'#34494e');r(12,6+bob+(blink?1:0),1,1,blink?'#a16b54':'#34494e');}else r(8,10+bob,4,3,shade);
    }
    p([[cx-7,4+bob],[cx-4,1+bob],[cx+4,1+bob],[cx+7,4+bob],[cx+7,5+bob],[cx-7,5+bob]],shade);
    r(cx-4,1+bob,8,3,hat);r(cx-5,4+bob,10,1,body);
    if(palette===1)r(cx-3,2+bob,3,1,'#fff0b2');
  }))));
  const diver=clothes.map(([shade,body,hat])=>Array.from({length:4},(_,dir)=>Array.from({length:2},(_,step)=>sprite(20,22,(r,p)=>{
    r(6,4,8,11,'#294954');r(7,5,6,8,body);r(8,6,4,7,shade);
    r(5,5,2,8,'#a0a99a');r(13,5,2,8,'#627e7b');r(7,2,6,5,'#36515c');r(8,2,4,1,hat);
    if(dir!==3){r(7,4,6,2,'#152f3c');r(8,4,4,1,'#95cfc4');}
    r(3,8+step,3,5,shade);r(14,8+(1-step),3,5,shade);r(7,14,3,4,'#233e49');r(10,14,3,4,'#233e49');
    r(5,17+step,5,3,hat);r(10,17+(1-step),5,3,hat);r(15,1,1,1,'#88c4bf');r(17,3,2,1,'#88c4bf');
  }))));
  // Sea crests are wider, low-contrast and staggered. Foam frames approach
  // the beach, break into flecks and retreat; sprites contain no transparency work
  // beyond the normal atlas blit.
  const ripple=Array.from({length:6},(_,f)=>sprite(22,8,r=>{
    const k=[0,1,2,3,2,1][f],y=[2,2,1,1,2,3][f],len=[8,11,15,17,13,8][f];
    r(2+k,y+3,len,1,'#326f79');r(2+k,y+2,len,1,'#4b9495');
    r(3+k,y+1,Math.max(3,len-5),1,'#6eaaa4');
    if(f===2||f===3){r(6+k,y,5,1,'#8dbdb0');r(14+k,y+1,3,1,'#8dbdb0');}
  }));
  const foam=Array.from({length:8},(_,dir)=>Array.from({length:6},(_,f)=>sprite(20,20,(r,p)=>{
    // Draw crest perpendicular to the shoreline normal, with an irregular
    // secondary wash and broken foam after the crest reaches the beach.
    const n=nearX[dir],m=nearY[dir],tx=-m,ty=n;
    const offset=[-4,-2,1,4,2,-1][f],length=[9,13,15,17,12,8][f];
    const col=['#79b6a9','#a4cfbb','#c9e2c6','#f3e7c8','#c0dbc0','#8abdad'][f];
    for(let k=-(length>>1);k<=length>>1;k++){
      if(f>=4&&(k+f)%4===0)continue;
      const wobble=(k===0||Math.abs(k)%5===2)?1:0;
      const x=10+Math.round(n*(offset+wobble)+tx*k*.82),y=10+Math.round(m*(offset+wobble)+ty*k*.82);
      r(x,y,1,1,col);
      if(f===2||f===3){r(x-n,y-m,1,1,'#acd5bd');if(k%4===0)r(x+n,y+m,1,1,'#f1ecd2');}
      if(k%5===0)r(x-n*3,y-m*3,1,1,'#70a99e');
    }
  })));
  const wake=Array.from({length:3},(_,i)=>sprite(27,14,r=>{
    r(3+i,3,6,1,'#73b3ac');r(16-i,3,6,1,'#73b3ac');
    r(0+i,7,5,1,'#5b9fa0');r(22-i,7,5,1,'#5b9fa0');r(7,10+i,12,1,'#92c3b4');
  }));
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
    blit(g,s,x,y,scale);g.fillStyle=hatStyles[visualIndex(style,4)].color;g.fillRect(x+7*scale,y+2*scale,3*scale,scale);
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
  const vegetation=createVegetationPlan(tileMask),seenScenery=new Set();
  const villageGround=createVillageGroundPlan(STARTER_TOWN,tileMask,beachBand,ridgeHeight,pierPart);
  const domestic=createDomesticPlan(STARTER_TOWN,villageGround,tileMask,beachBand,ridgeHeight,pierPart),seenDomestic=new Set();
  const wildlife=createWildlifePlan(STARTER_TOWN,villageGround,tileMask,beachBand,ridgeHeight,pierPart),seenWildlife=new Set();
  const gullPlan=createGullPlan(tileMask,villageGround);
  const ambientPlan=createAmbientPlan(STARTER_TOWN,CENTRAL_ISLANDS,tileMask,cottageLook,masterHomeAt),seenAmbient=new Set();
  const shadowPlan=createShadowPlan({vegetation:vegetation.all,town:STARTER_TOWN,islands:CENTRAL_ISLANDS,bounds:ISLAND_BOUNDS,centralBounds,ridgeHeight,centralCell,oceanRock,cottageLook,masterHomeAt});
  const isReflectionWater=(x,y)=>reflectionWater(tileMask(x,y),centralCell(x,y),pierPart(x,y),oceanRock(x,y));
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
      const span=(next===2||next===6)&&!coastTile(x+1,y)?.band?38:6;
      c.waves.push([sx+h%4,sy+5+((h>>>8)%15),0,0,h>>>12,span]);
    }
  }
  const fillArt=createVillageFillArt(sprite,blit);
  const roadAt=(x,y)=>villageGround.pathAt(x,y)||pierPart(x,y)==='pier';
  function paintRoad(g,x,y,sx,sy){
    const path=villageGround.pathAt(x,y);
    if(path)paintVillageRoad((u,v,w,h,color)=>{g.fillStyle=color;g.fillRect(sx+u,sy+v,w,h);},path);
  }
  const ignoreDecor=()=>{};
  function paintVillage(g,x,y,sx,sy,seed,theme,decor){
    const prop=starterProp(x,y);if(!prop)return;
    const [, ,kind,v]=prop,palette=coastalThemes[theme];
    const rect=(u,z,w,h,c)=>{g.fillStyle=c;g.fillRect(sx+u,sy+z,w,h);};
    if(kind==='home'||kind==='cottage'){
      paintGroundPatch(rect,16,24,15,7,['#a09472','#b3a17a','#d5c098'],seed);
      paintVillageDoorstep(rect);
      if(kind==='home')decor('home',LANDMARK_X,LANDMARK_Y,{job:v,theme:landmarkTheme(y),w:LANDMARK_WIDTH,h:LANDMARK_HEIGHT,foot:LANDMARK_FOOT});
      else {
        const look=cottageLook(x,y,seed,v);decor('cottage',2,0,{variant:look.variant,theme:look.theme});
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
    else if(kind==='sign')decor('sign',1,1);
    else if(kind==='well'){paintGroundPatch(rect,16,25,14,6,['#858874','#a8aa97','#c5bda5'],seed);decor('well',3,3);}
    else if(kind==='bench')decor('bench',5,13);
    else if(kind==='crate'){paintGroundPatch(rect,16,23,10,5,['#a0926c','#baaa81','#d7be92'],seed);decor('crate',10,13);}
  }
  // Use the same authored props and cottage choices as the ground painter.
  // Static items are indexed once; terrain chunks no longer own sprites.
  const scenery=createSceneryIndex((()=>{
    const items=[...vegetation.all],noPaint={fillRect(){}};
    const add=(x,y,theme=0)=>(kind,u,v,extra={})=>items.push({kind,x:x*TILE+u,y:y*TILE+v,theme,seed:hash(x,y),...extra});
    for(const [x,y] of STARTER_TOWN.props)paintVillage(noPaint,x,y,0,0,hash(x,y),0,add(x,y));
    for(const d of STARTER_DOCKS){
      add(d.start,d.row)('sign',9,0);add(d.end-2,d.row)('lamp',3,-14);
    }
    for(let x=389;x<=391;x++)add(x,STARTER_TOWN.ferryRow-1)('ferry',0,0,{part:x-389});
    for(const i of CENTRAL_ISLANDS){
      for(const [dx,dy] of i.plots){
        const x=i.cx+dx,y=i.cy+dy,r=centralCell(x,y);
        if(r?.kind==='home')add(x,y,i.theme)('schoolhome',0,0,{job:r.job,master:masterHomeAt(x,y)});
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
  function drawMarketStall(g,x,y,v){
    const r=(u,w,a,b,c)=>{g.fillStyle=c;g.fillRect(x+u,y+w,a,b);},colors=['#b46754','#5a9292','#c0a15f'],c=colors[v%3];
    r(3,8,2,22,'#76573c');r(25,8,2,22,'#76573c');r(1,5,29,6,'#6c5442');r(2,2,27,7,c);
    for(let i=0;i<5;i++)r(3+i*5,3,2,7,'#e5d5ab');
    r(1,10,29,3,c);r(4,21,22,7,'#72553c');r(3,19,24,3,'#d1af79');r(5,28,3,2,'#503f32');r(22,28,3,2,'#503f32');
    for(let i=0;i<4;i++){const u=5+i*5;if(v%3===0){r(u,16,4,2,'#769a9a');r(u+3,15,2,3,'#9fbbb2');}else if(v%3===1){r(u,16,4,3,'#769053');r(u+1,15,2,2,'#d2a465');}else{r(u,15,2,4,'#9b7a53');r(u,15,4,1,'#c9b791');}}
  }
  function drawVillageFixture(kind,x,y,now){
    const r=(u,v,w,h,c)=>{ctx.fillStyle=c;ctx.fillRect(x+u,y+v,w,h);};
    if(kind==='bench'){
      r(1,1,15,3,'#684d39');r(2,1,13,1,'#e1b27e');r(1,4,15,3,'#a97b50');r(2,4,13,1,'#d6a66f');r(3,7,2,3,'#634935');r(12,7,2,3,'#634935');return;
    }
    r(1,17,24,8,'#41594f');r(3,14,20,10,'#646e68');r(4,15,18,7,'#a2aaa0');
    r(6,16,14,4,'#2e6066');r(8,17,5,1,'#8bb7aa');r(14,18,3,1,'#5b9695');
    r(5,6,2,12,'#755439');r(19,6,2,12,'#755439');
    r(6,8,1,9,'#d0a374');r(19,8,1,9,'#bc9064');
    r(2,6,22,3,'#6b4938');r(4,4,18,2,'#a16a51');r(7,2,12,2,'#c38760');r(10,1,6,1,'#ebba80');
    r(12,9,1,9,'#cdb790');r(10,17,5,3,'#a67f54');r(11,17,3,1,'#e2bf8c');
    if(Math.floor(now/300)%4===0)r(16,17,2,1,'#c6d9bd');
  }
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
      if(!submerged&&reflectionWater(m,region,pierPart(x,y),oceanRock(x,y))){
        c.reflectionBits[j*CHUNK+i]=1;
        if(h%3===0)c.glints.push([sx+9+h%14,sy+7+(h>>>9)%18,h]);
      }
      if(!submerged&&!region&&!pierPart(x,y)&&(m===2||m===6)&&h%2===0)c.weatherWater.push([sx+16,sy+16,h]);
      if(oceanRock(x,y)){blit(g,water[0][h%4],sx,sy);paintOceanRock(g,sx,sy,x,y,h);}
      else if(region&&m!==10){
        const i=region.island,kind=region.kind,t=i.theme,beach=centralBeach(x,y),tile=coastTile(x,y);
        if(kind==='pier'){
          blit(g,x===i.cx+i.edge+5?boarding:dock[h%3],sx,sy);
        }else{
          g.fillStyle=i.colors[0];g.fillRect(sx,sy,TILE,TILE);
          g.fillStyle=i.colors[1];for(let a=0;a<5;a++)g.fillRect(sx+2+(h+a*17)%27,sy+2+((h>>>8)+a*11)%27,2,1);
          paintIslandSurface(g,sx,sy,x,y,h,region.height,centralHeight,t,centralRock,i.colors[0],centralBeach,centralShape,3);
          paintCoast(g,x,y,sx,sy,tile,m);
          if(!beach||kind==='road'||kind==='feature'||kind==='home'||kind==='tree')paintSchoolGround(g,sx,sy,x,y,region,h);
          if(kind==='land'&&m===8&&(beach===0||beach>=3)){
            understory(g,sx,sy,x,y,beach?'dune':region.height>=7?'scree':'grass',t);
          }
        }
      }else if(submerged&&m===6){
        deepArt.paintTile(g,sx,sy,x,y,h,c.deep);
        waveCandidate(c,x,y,sx,sy,m,h,null);
      }else if(pierPart(x,y)==='ferry'){
        blit(g,water[0][h%4],sx,sy);
      }else if(pierPart(x,y)==='pier'&&m===1){
        blit(g,x===starterDockAtRow(y).end?boarding:dock[h%3],sx,sy);
        if(y===STARTER_TOWN.ferryRow){g.fillStyle='#547c79';g.fillRect(sx+2,sy+8,28,3);}
        paintQuayDetail((u,v,w,h,c)=>{g.fillStyle=c;g.fillRect(sx+u,sy+v,w,h);},starterDockAtRow(y),x);
      }else if(m===1||m===0){
        const tile=coastTile(x,y);
        const beach=beachBand(x,y),height=ridgeHeight(x,y);
        if(villageGround.groundAt(x,y))paintVillageGrass((u,v,w,h,color)=>{g.fillStyle=color;g.fillRect(sx+u,sy+v,w,h);},x,y,villageGreen(x,y));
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
        const market=villageGround.marketAt(x,y);
        if(market)paintMarketGround((u,v,w,h,color)=>{g.fillStyle=color;g.fillRect(sx+u,sy+v,w,h);},x,y,market,villageGround.marketAt);
        if(STARTER_DOCKS.some(d=>x===d.start-1&&y===d.row)){
          // The paved road meets a widening timber approach to the pier.
          for(let k=0;k<3;k++){
            g.fillStyle='#8c694c';g.fillRect(sx+12+k*7,sy+7-k*2,6,18+k*4);
            g.fillStyle='#cbab79';g.fillRect(sx+12+k*7,sy+7-k*2,5,16+k*4);
          }
        }
        paintVillage(g,x,y,sx,sy,h,theme,ignoreDecor);
      } else if(m===3||m===10){
        blit(g,water[0][h%4],sx,sy);
        g.fillStyle='#a2c7b4';
        for(const u of [2,10,18,26]){g.fillRect(sx+u,sy+2,4,1);g.fillRect(sx+u,sy+29,4,1);}
        for(const v of [6,14,22]){g.fillRect(sx+2,sy+v,1,4);g.fillRect(sx+29,sy+v,1,4);}
        for(const u of [3,25]){g.fillStyle='#415e60';g.fillRect(sx+u,sy+24,4,4);g.fillStyle='#e6c68d';g.fillRect(sx+u+1,sy+24,2,2);}
      }
      else {
        if(m===6)paintTrenchSurface(g,sx,sy,x,y,h);else blit(g,water[0][h%4],sx,sy);
        const tile=coastTile(x,y);
        paintCoast(g,x,y,sx,sy,tile,m);
        if(!submerged&&m===2&&!tile?.band&&reefCell(x,y))paintReef(g,sx,sy,x,y,h);
        waveCandidate(c,x,y,sx,sy,m,h,tile);
        if(!submerged&&m===2&&bossNear((x+.5)*25,(y+.5)*25,1)){
          g.fillStyle='#c69f62';g.fillRect(sx+7+h%12,sy+9,4,1);g.fillStyle='#edd29b';g.fillRect(sx+12,sy+20,2,2);
          c.ambient.push({kind:'moon',x:sx,y:sy,seed:h});
        }else if(!submerged&&m===2&&centralShoalAt((x+.5)*25,(y+.5)*25,1)){
          g.fillStyle='#6fbba0';g.fillRect(sx+4+h%9,sy+5+(h>>>8)%15,4,1);g.fillStyle='#bddcbd';g.fillRect(sx+20,sy+18,2,1);
          c.ambient.push({kind:'moon',x:sx,y:sy,seed:h});
        }else if(!submerged&&(m===2||m===6)&&!tile?.band&&h%5===0)c.ambient.push({kind:'moon',x:sx,y:sy,seed:h});
      }
    }
    c.reflectionRuns=waterRectangles(c.reflectionBits);
    chunks.set(key,c);return c;
  }
  function world(now,x,y,layer,defer=false,clock=now){
    W=ctx.canvas?.width||384; H=ctx.canvas?.height||256;
    light=coastalLight(clock);light.weather=weatherAt(clock,x,y,weatherOverride);
    light.wind=windAt(now,x*SCALE,y*SCALE,light.weather.wind);
    light.sun.alpha*=1-.82*light.weather.cloud;
    lightNow=now;visibleLamps.length=0;visibleGulls.length=0;seenAmbient.clear();
    const sceneItems=[];seenScenery.clear();seenDomestic.clear();seenWildlife.clear();
    const deep=layer===2;if(deep!==submerged){for(const c of chunks.values())pool.push(c);chunks.clear();submerged=deep;chunkWindow?.reset();sceneryQuery?.reset();reflectionCache=null;}
    const ox=Math.round(W/2-x*SCALE),oy=Math.round(H/2-y*SCALE),size=CHUNK*TILE;
    ctx.imageSmoothingEnabled=false;ctx.fillStyle='#102d37';ctx.fillRect(0,0,W,H);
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
          const {a,p,x,y}=w;coastArt.shadow(ctx,x,y,a.kind==='rabbit'?12:8,light);
          sceneItems.push({y,kind:'wildlife-'+a.kind,key:'wildlife:'+a.id,draw:()=>paintWildlife(ctx,a,p,x,y)});
        }
        for(const d of domesticItems(domestic,cx,cy,seenDomestic,ox,oy,W,H,clock)){
          const {a,p,x,y,animal}=d;
          if(animal)coastArt.shadow(ctx,x,y,a.kind==='dog'?14:a.kind==='cat'?9:6,light);
          sceneItems.push({y,kind:'domestic-'+a.kind,key:'domestic:'+a.id,...(!animal?{bounds:{left:x-15,top:y-22,right:x+16,bottom:y+3}}:{}),draw:()=>{
            if(animal)paintDomesticAnimal(ctx,a,p,x,y);else paintDomesticFixture(ctx,a,x,y,now,light);
          }});
        }
        for(const v of sceneryQuery?sceneryQuery.at(cx,cy):visibleScenery(scenery,cx,cy,seenScenery,ox,oy,W,H)){
          const {item,x:px,y:py,foot}=v,plant=item.plant;
          if(item.kind==='lamp'&&light.lamp>0)visibleLamps.push({x:px,y:py,seed:item.seed});
          if(!v.body)continue;
          if(plant)coastArt.shadow(ctx,px+Math.floor(item.w/2),foot,Math.round(item.w*.65),light);
          else if(item.kind==='schoolhome'||item.kind==='schoolfeature')coastArt.shadow(ctx,px+16,foot,24,light);
          else if(item.kind==='home'||item.kind==='cottage'||item.kind==='prop')coastArt.shadow(ctx,px+(item.kind==='cottage'?14:item.kind==='home'?20:9),foot,item.kind==='home'?29:item.kind==='cottage'?22:13,light);
          sceneItems.push({y:foot,kind:item.kind,key:item.key,bounds:v.bounds,draw:()=>{
            if(item.kind==='home'){if(item.master)masterArt.drawHall(ctx,item.master,px,py);else {blit(ctx,item.job===4?elders[item.theme]:homes[item.job],px,py);paintLandmarkLights(ctx,px,py,item.job,light.night);if(item.job===3)paintFlag(ctx,px+3,py+4,now,item.seed,light.weather.wind,'#cba36b','#496e74');}}
            else if(item.kind==='schoolhome')schoolArt.house(ctx,item.theme,item.job,px,py,item.master);
            else if(item.kind==='schooltree')schoolArt.tree(ctx,item.theme,px,py,item.variant,item.w,item.h,windAt(now,px-ox,py-oy,light.weather.wind));
            else if(item.kind==='schoolfeature')schoolArt.feature(ctx,item.theme,item.feature,px,py,now,item.seed,windAt(now,px-ox,py-oy,light.weather.wind));
            else if(item.kind==='ferry')ctx.drawImage(atlas,ferry.x+item.part*32,ferry.y,32,32,px,py,32,32);
            else if(item.kind==='tree'){const f=windFrame(now,px-ox,py-oy,item.seed,light.weather.wind);blitPlant(ctx,item.forest?forestArt[item.variant][f]:tree[item.theme][item.variant][f],px,py,item.w,item.h);}
            else if(item.kind==='palm')blitPlant(ctx,palms[windFrame(now,px-ox,py-oy,item.seed,light.weather.wind)],px,py,item.w,item.h);
            else if(item.kind==='prop')blit(ctx,props[item.variant],px,py);
            else if(item.kind==='flower')coastArt.flowers(ctx,px,py,item.theme);
            else if(item.kind==='sign')blit(ctx,sign,px,py);
            else if(item.kind==='lamp')coastArt.lantern(ctx,px,py,light,now,item.seed);
            else if(item.kind==='stall')drawMarketStall(ctx,px,py,item.variant);
            else if(item.kind==='well'||item.kind==='bench')drawVillageFixture(item.kind,px,py,now);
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
    if(!defer){drawDepth(sceneItems);finishWorld();}
    return sceneItems;
  }
  function drawStaticReflections(now){
    const view=reflectionView;if(!view)return;
    const {ox,oy,chunks:visible}=view;seenReflections.clear();
    withWaterClip(ctx,view,()=>{
      let count=0,glints=0;
      for(const c of visible){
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
        const role=(b.flags>>2)&3,fishing=role!==0||!!b.pose,dir=fishing?2:(b.movement?.dir??0);
        if((b.flags&16)&&!fishing)schoolArt.ocean.ferryReflection(ctx,b.x,b.y,dir,now,light);
        else {
          const by=Math.round(b.y)+Math.round(Math.sin(now*.003)*1.2+(fishing?(b.pose?.tension??.5)-.5:0)),line=dir===1||dir===2?21:23;
          reflectSprite(ctx,atlas,skiffs[dir],Math.round(b.x)-17,by-13+line,line,now,light,0,7);
        }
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
  const characters=[
    {name:'Maris',role:'Fishmonger',lines:['Fresh from the tide, darling! The sea provides if you listen.','My blue awning keeps the catch cool. Bring your best fish to the pier.']},
    {name:'Bram',role:'Rodsmith',lines:['A rod is only as strong as its weakest knot.','Hear that hammer? I make gear that can stand up to the deep.']},
    {name:'Nessa',role:'Innkeeper',lines:['Salt on your boots? You must have had a fine morning.','The inn smells of seaweed bread and warm tea. Make yourself at home.']},
    {name:'Orin',role:'Ferry captain',lines:['Welcome aboard, angler. Mind the shoal bearing before you sail.','Board a skiff at the pier. The open sea is no place for wet boots.']},
    {name:'Old Tern',role:'Village head',lines:['The ocean speaks softly, until it has something important to say.','They say a fish larger than a ship sleeps beneath the far northwest trench.']},
    {name:'Kai',role:'Dockhand',lines:['Another crate, another tide. Good to see a new face!','The gulls steal more bait than the fish around here.']},
    {name:'Luma',role:'Villager',lines:['I collect shells with little spirals. Each one is a tiny sea story.','Look for the lavender roof. That is where I keep my treasures.']},
  ];
  const schedules=compileTownSchedules(STARTER_TOWN.actors),townWalkable=new Set();
  // Prevalidate the cells intersected by authored routes. Preserve the
  // old walkability guard without a terrain lookup on every visible NPC.
  for(const actor of STARTER_TOWN.actors)for(let i=0;i<actor.path.length;i++){
    const [x,y]=actor.path[i],[X,Y]=actor.path[Math.max(0,i-1)];
    for(let v=Math.min(y,Y);v<=Math.max(y,Y);v++)for(let u=Math.min(x,X);u<=Math.max(x,X);u++)
      if(tileMask(u,v)&1)townWalkable.add(v*400+u);
  }
  const starterSpecialists=new Map(specialistData.sites.filter(d=>d.layer===0).map(d=>[d.actor,d]));
  const townActors=STARTER_TOWN.actors.map(n=>({character:n.name?{name:n.name,role:n.role,lines:n.lines}:characters[n.job],job:n.job,village:100+n.id,specialist:starterSpecialists.get(n.id),schedule:schedules.get(n.id),visible:false}));
  townActors.push(...CENTRAL_ISLANDS.flatMap(i=>[
    {character:{name:'Harbor captain',role:'Ferry captain',lines:['Choose your next island or return to Ternhaven.']},job:3,village:12+i.id,position:centralPort(i)},
    {character:{name:villageServices.villages[i.id].merchant,role:villageServices.villages[i.id].role,lines:[villageServices.villages[i.id].specialty,'Bring the exact fish requested by our local artisans to earn their trust.']},job:0,village:12+i.id,position:centralShop(i)}
  ]));
  townActors.push(...taverns.inns.filter(d=>d.layer===3).map(d=>({character:{name:d.host,role:'Innkeeper',lines:['Welcome to '+d.name+'. The travelers’ board has news and provisions.']},job:2,village:d.actor,position:{x:(d.cell[0]+.5)*25,y:(d.cell[1]+.5)*25}})));
  townActors.push(...specialistData.sites.filter(d=>d.layer===3).map(d=>({character:{name:d.host,role:d.role,lines:[d.description]},job:d.job,village:d.actor,specialist:d,position:{x:(d.cell[0]+.5)*25,y:(d.cell[1]+.5)*25}})));
  townActors.push(...NPCS.map(m=>({character:{name:m.name,role:m.title,lines:[m.greeting,m.advice]},job:m.id<=4?7:8,village:12+m.island,master:m,position:masterPosition(m)})));
  function town(now,x,y,layer,defer=false){
    for(const npc of townActors)npc.visible=false;
    const visible=[];
    if(!walkLayer(layer))return visible;
    const ox=Math.round(W/2-x*SCALE),oy=Math.round(H/2-y*SCALE);
    for(const npc of townActors){
      if(npc.position){
        if(layer!==3)continue;
        const {x:wx,y:wy}=npc.position,px=Math.round(ox+wx*SCALE),py=Math.round(oy+wy*SCALE);
        if(px<-25||px>W+25||py<-25||py>H+25)continue;
        Object.assign(npc,{visible:true,wx,wy,px,py,now,dir:0,activity:npc.master?'idle':serviceActivity(npc.job),activityAge:now,sprite:npc.master?null:towns[npc.job][0][3+Math.floor(now/650)%2]});
        visible.push(npc);if(!defer)drawTownActor(npc);continue;
      }
      if(layer!==0)continue;
      const pose=townActivityPose(npc.schedule,now),{wx,wy,dir,walking,activity,age}=pose;
      const px=Math.round(ox+wx*SCALE),py=Math.round(oy+wy*SCALE);
      if(px<-48||px>W+48||py<-48||py>H+48||!townWalkable.has(Math.floor(wy/25)*400+Math.floor(wx/25)))continue;
      const frame=walking?pose.frame:npc.job<5?3+Math.floor(age/650)%2:0;
      Object.assign(npc,{visible:true,wx,wy,px,py,now,dir,activity,activityAge:age,sprite:towns[npc.job]?.[dir][frame]??towns[6][dir][frame]});
      visible.push(npc);
      if(!defer)drawTownActor(npc);
    }
    return visible;
  }
  function drawTownActor(npc){coastArt.shadow(ctx,npc.px,npc.py,npc.job===9||npc.job===10?8:12,light,npc.job===9||npc.job===10?17:npc.master?29:23);if(npc.master)masterArt.drawActor(ctx,npc.master,npc.px,npc.py,npc.now);else paintTownActivity(ctx,npc,(x,y)=>blit(ctx,npc.sprite,x,y));}
  function townLabel(npc,marker){
    ctx.font='8px monospace';ctx.textAlign='center';
    const label=npc.character.name;
    ctx.fillStyle='#18363b';ctx.fillText(label,npc.px+1,npc.py-27);
    ctx.fillStyle=marker?'#ffdc82':'#f1deb0';ctx.fillText(label,npc.px,npc.py-28);
    if(marker){
      const x=npc.px,y=npc.py-58+Math.round(2*Math.sin(npc.now/280));
      ctx.fillStyle='#10292f';ctx.fillRect(x-12,y,24,24);ctx.fillRect(x-3,y+24,6,3);ctx.fillRect(x-1,y+27,2,2);
      ctx.fillStyle=marker==='?'?'#8cf5b1':'#ffda36';ctx.fillRect(x-10,y+2,20,20);
      ctx.fillStyle='#fff5c6';ctx.fillRect(x-9,y+3,18,2);
      ctx.fillStyle='#132e35';ctx.font='bold 19px monospace';ctx.fillText(marker,x,y+19);
    }
  }
  // Reuse district actor records; local proximity and sprite hit tests.
  function npcNear(x,y,job=-1,village=-1,px=null,py=null){
    let best=null,score=44*44;
    for(const npc of townActors){
      if(!npc.visible||(job>=0&&npc.job!==job)||(village>=0&&npc.village!==village))continue;
      if(px!==null){
        const body=Math.abs(px-npc.px)<=15&&py>=npc.py-32&&py<=npc.py+5;
        const questMarker=(npc.job===4||npc.master)&&Math.abs(px-npc.px)<=13&&py>=npc.py-61&&py<=npc.py-29;
        if(!body&&!questMarker)continue;
      }
      const d=(npc.wx-x)**2+(npc.wy-y)**2;
      if(d<=score){best=npc;score=d;}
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
  function castRod(px,py,layer,pose,look=equipmentLook()){
    const {blank:gear,line}=look;
    // Seated upper-body crop is five pixels lower than the standing pose.
    const b=layer===1?-5:0,[hx,hy]=castHands[pose.frame];
    const gx=px+hx,gy=py+hy-b,tipX=gx+Math.cos(pose.angle)*23,tipY=gy+Math.sin(pose.angle)*23;
    ctx.strokeStyle=gear.grip;ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(gx-2,gy+2);ctx.lineTo(gx,gy);ctx.stroke();
    ctx.lineWidth=1;ctx.strokeStyle=gear.shaft;ctx.beginPath();ctx.moveTo(gx,gy);
    ctx.quadraticCurveTo(gx+Math.cos(pose.angle+.16)*12,gy+Math.sin(pose.angle+.16)*12,tipX,tipY);ctx.stroke();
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
  // Purely visual rhythm: no hit timing, RNG, check or physical force changes.
  function fishingPose(now,weight,age,layer,pulseAt=-Infinity,bossStage=0,stageAge=age,species){
    const load=clamp(Math.log10(Math.max(1,weight))/6,0,1);
    if(age<CAST_MS)return castPose(now,age,layer);
    if(weight===1000000)return bossPose(now,age,layer,pulseAt,bossStage,stageAge);
    if(bossBySpecies(species)||roamerBySpecies(species))return regionalBossPose(now,age,layer,pulseAt,bossStage,stageAge,species);
    const phase=Math.max(0,age-CAST_MS),cast=false;
    const rhythm=wave(phase/(1850+load*1150));
    const surge=wave(phase/(640+load*430));
    const feedback=clamp(1-(now-pulseAt)/450,0,1);
    const tension=clamp(.12+(.25+.55*load)*rhythm+.16*surge+.18*feedback,0,1);
    const f=cast?(phase<230?0:phase<430?1:2):tension>.72?3:tension>.43?2:4;
    const scale=load>.65?2:1;
    // Casting extends the line; a heavy fish drags outward while a reel pulse
    // briefly shortens it. The catch still comes solely from a server payout.
    const extension=cast?clamp((phase-220)/400,0,1):1;
    return {tension,load,f,scale,extension,feedback,phase,
      dx:(26+(16+18*load)*rhythm-7*feedback)*extension+12,
      dy:(layer===2?13:walkLayer(layer)?40:28)+(surge-.5)*(4+load*10),
      tail:Math.floor(phase/(105+load*60))%5};
  }
  function rod(px,py,pal,layer,pose,local,look=equipmentLook()){
    const {blank:gear,line}=look;
    const b=layer===1?-5:0;
    const gripX=px+9,gripY=py-12-b+([10,11,10,8,10][pose.f]-10);
    const tipX=gripX+(pose.f===0?-12:10+Math.round(pose.tension*8));
    const tipY=gripY-(pose.f===0?14:17)+Math.round(pose.tension*11);
    const midX=gripX+(tipX-gripX)*.47,midY=gripY-13;
    ctx.lineWidth=2;ctx.strokeStyle=gear.grip;ctx.beginPath();ctx.moveTo(gripX-2,gripY+3);ctx.lineTo(gripX,gripY);ctx.stroke();
    ctx.lineWidth=1;ctx.strokeStyle=gear.shaft;ctx.beginPath();ctx.moveTo(gripX,gripY);
    ctx.quadraticCurveTo(midX,midY,tipX,tipY);ctx.stroke();
    ctx.fillStyle=gear.reel;ctx.fillRect(Math.round(gripX)-1,Math.round(gripY)+1,3,3);
    if(pose.f===0)return;
    const endX=px+pose.dx-(local?(pose.hookOffset??pose.scale*17):0),endY=py+pose.dy;
    ctx.strokeStyle=pal===2?'#e6ab97':line.color;ctx.beginPath();ctx.moveTo(tipX,tipY);
    if(pose.tension>.6)ctx.lineTo(endX,endY);
    else ctx.quadraticCurveTo((tipX+endX)/2,Math.max(tipY,endY)+5*(1-pose.tension),endX,endY);
    ctx.stroke();
    if(layer!==2){ctx.fillStyle='#e89c69';ctx.fillRect(Math.round(endX)-1,Math.round(endY)-2,3,3);ctx.fillStyle='#efdbad';ctx.fillRect(Math.round(endX),Math.round(endY)-3,1,2);}
  }
  function upper(g,s,x,y,height){
    g.drawImage(atlas,s.x,s.y,s.w,height,Math.round(x),Math.round(y),s.w,height);
  }
  function rowOars(px,py,dir,step){
    const side=dir===1||dir===2,sign=dir===1||dir===3?-1:1;
    const swing=[-6,0,6][step];
    // Oar pivots follow the three seated strokes; the blade trails the sweep.
    for(const flank of [-1,1]){
      const gx=px+(side?0:flank*5),gy=py+(side?flank*3:0);
      const ex=px+(side?swing*sign:flank*21),ey=py+(side?flank*13:swing*sign);
      ctx.strokeStyle='#614e3c';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(gx,gy);ctx.lineTo(ex,ey);ctx.stroke();
      ctx.strokeStyle='#e0b77b';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(gx,gy-1);ctx.lineTo(ex,ey-1);ctx.stroke();
      ctx.fillStyle='#ac8255';ctx.fillRect(ex-(side?2:3),ey-(side?3:2),side?4:6,side?6:4);
      ctx.fillStyle='#d9bb83';ctx.fillRect(ex-(side?1:2),ey-(side?2:1),side?2:4,side?4:2);
      if(step===1){ctx.fillStyle='#93c6b9';ctx.fillRect(ex+3,ey+2,3,1);}
    }
  }
  function actor(px,py,flags,self,name,now,dx=0,dy=0,motion=null,pose=null,labels=null,appearance=null){
    const pad=flags&16?64:40;if(px<-pad||px>W+pad||py<-pad||py>H+pad)return;
    const layer=flags&3,role=(flags>>2)&3,pal=role===3?2:self?1:role===2?3:0;
    const moving=motion?motion.moving:Math.abs(dx)+Math.abs(dy)>.01;
    const dir=motion?motion.dir:!moving?0:Math.abs(dx)>Math.abs(dy)?(dx<0?1:2):dy<0?3:0;
    if(layer===1&&(flags&16)&&role===0&&!pose){schoolArt.ocean.ferry(ctx,px,py,dir,now,moving,self);return;}
    const idle=idleFrame(now,self?0:Math.round(px+py)%97);
    const f=moving?1+(motion?Math.floor(motion.distance/3.25)%8:Math.floor(now/90)%8):[0,9,10][idle];
    px=Math.round(px);py=Math.round(py);
    const fishing=role!==0||pose!==null,local=pose!==null;
    if(fishing&&!pose){pose=fishingPose(now,350,CAST_MS+now%60000,layer);if((layer===0||layer===3)&&motion?.x!==undefined)pose=aimShorePose(pose,motion.x,motion.y,layer);}
    const rock=layer===1?Math.round(Math.sin(now*.003)*1.2+(fishing?pose.tension-.5:0)):0;
    const transition=!fishing?transitionPose(motion?.transition,now):null;
    const style=self?visualIndex(appearance?.hat,4):0,look=self?equipmentLook(appearance?.blank,appearance?.line):equipmentLook();
    let customHat=null;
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
        if(q<.76){ctx.globalAlpha=before*(1-q*.85);blit(ctx,skiffs[boatDir],px-17,py-13);blit(ctx,seatLegs[boatDir],px-10,py-2);blit(ctx,seated[pal][boatDir][0],px-10,py-15-Math.round(Math.sin(q*Math.PI)*6));blit(ctx,skiffRail[boatDir],px-17,py-13);}
        if(q>.20){ctx.globalAlpha=before*Math.min(1,(q-.20)/.45);blit(ctx,diver[pal][dir][t.step%2],px-10,py-18+Math.round((1-q)*9));}
        ctx.globalAlpha=before;
      }else{
        const boarding=t.to===1,q=boarding?t.ease:1-t.ease,by=py+Math.round(Math.sin(now*.003)*q);
        ctx.globalAlpha=before*(.35+.65*q);blit(ctx,skiffs[boatDir],px-17,by-13);ctx.globalAlpha=before;
        if(q<.58){blit(ctx,people[pal][dir][1+t.step],px-10,by-21-Math.round(Math.sin(q*Math.PI)*5));}
        else {blit(ctx,seatLegs[boatDir],px-10,by-2);blit(ctx,seated[pal][boatDir][0],px-10,by-15);}
        if(q>.35)blit(ctx,skiffRail[boatDir],px-17,by-13);
      }
      paintSplash(ctx,px,py,t,now);
    }else {
    if(walkLayer(layer))coastArt.shadow(ctx,px,py,12,light,22);
    if(layer===2){blit(ctx,diver[pal][fishing?2:dir][Math.floor(now/220)%2],px-10,py-18);customHat=[px-2,py-16];}
    else if(layer===1){
      const boatDir=fishing?2:dir,by=py+rock,step=Math.floor(now/190)%3;
      if(moving&&!fishing){
        const wx=px-13+(dir===1?15:dir===2?-15:0),wy=by-5+(dir===3?13:dir===0?-12:0);
        blit(ctx,wake[Math.floor(now/160)%3],wx,wy);
      }
      blit(ctx,skiffs[boatDir],px-17,by-13);
      if(moving&&!fishing)rowOars(px,by,boatDir,step);
      blit(ctx,seatLegs[boatDir],px-10,by-2);
      if(pose?.cast)upper(ctx,casts[pal][pose.frame],px-15,by-19,17);
      else if(fishing)upper(ctx,anglers[pal][pose.f],px-13,by-17,17);
      else {const seatedFrame=moving?1+(step%2):[0,3,4][idle];blit(ctx,seated[pal][boatDir][seatedFrame],px-10,by-15);customHat=[px+(boatDir===1?-1:boatDir===2?1:0)-3,by-13-(seatedFrame===2||seatedFrame===3?1:0)];}
      if(pose?.cast)customHat=[px+([0,-2,-3,1,3,1][pose.frame])-3,by-17];
      else if(fishing)customHat=[px+[2,0,-1,-3,-1][pose.f]-3,by-15+(pose.f===3?1:0)];
      blit(ctx,skiffRail[boatDir],px-17,by-13);
      // Paint only the local hull rail, never collision or network flags.
      if(self&&appearance?.skiffTrim){ctx.fillStyle=appearance.skiffTrim;
        if(boatDir===1||boatDir===2)ctx.fillRect(px-8,by+4,17,2);
        else ctx.fillRect(px-5,by+7,10,1);
      }
    }else{
      if(pose?.cast){blit(ctx,casts[pal][pose.frame],px-15,py-24);customHat=[px+[0,-2,-3,1,3,1][pose.frame]-3,py-22];}
      else if(fishing){blit(ctx,anglers[pal][pose.f],px-13,py-22);customHat=[px+[2,0,-1,-3,-1][pose.f]-3,py-20+(pose.f===3?1:0)];}
      else {blit(ctx,people[pal][dir][f],px-10,py-21);const bob=f===9||f>=1&&f<=8&&((f+7)%8===2||(f+7)%8===6)?-1:0;customHat=[px+(dir===1?-1:dir===2?1:0)-3,py-19+bob];}
    }
    if(style&&customHat){ctx.fillStyle=hatStyles[style].color;ctx.fillRect(customHat[0],customHat[1],3,1);}
    if(pose?.cast)castRod(px,py+rock,layer,pose,look);
    else if(fishing)rod(px,py+rock,pal,layer,pose,local,look);
    }
    if(name){const label=()=>{const labelY=py-(layer===1?25:30);ctx.font='8px monospace';ctx.textAlign='center';ctx.fillStyle='#18363b';ctx.fillText(name,px+1,labelY+1);ctx.fillStyle='#f8e8c2';ctx.fillText(name,px,labelY);};if(labels)labels.push(label);else label();}
  }
  function catchFish(now,x,y,weight,pose=fishingPose(now,weight,now%60000,1),species){
    if(pose.cast||pose.extension<.6)return;
    if(weight===1000000){bossArt.drawEncounter(ctx,x,y,pose);return;}
    const s=fish[fishFamily(weight)][pose.tail],scale=pose.scale;
    const px=x+pose.dx,py=y+pose.dy;
    if(bossBySpecies(species)||roamerBySpecies(species))drawRegionalWake(ctx,px,py,pose,species);
    if(!speciesArt.centered(ctx,species,pose.tail,px,py,scale))blit(ctx,s,px-s.w*scale/2,py-s.h*scale/2,scale);
    // Fin and tail spray strengthens with the visual pull. No particle objects.
    if(pose.tension>.4){
      const count=pose.load>.85?8:4;
      ctx.fillStyle='#b0d7c7';
      for(let i=0;i<count;i++){
        const spread=3+Math.floor(pose.tension*(4+i*2));
        const yy=py+((i&1)?1:-1)*spread,xx=px+scale*16+(i%3)*3;
        ctx.fillRect(Math.round(xx),Math.round(yy),i%3===0?2:1,1);
      }
    }
  }
  function landed(now,x,y,weight,age,species){
    if(age<0||age>landingDuration(weight,species))return;
    if(weight===1000000){bossArt.landed(ctx,x,y,age);return;}
    const t=age/landingDuration(weight,species),scale=roamerBySpecies(species)?3:bossBySpecies(species)?2:1,s=fish[fishFamily(weight)][Math.floor(age/95)%5];
    const px=x+55*(1-t),py=y+18*(1-t)-Math.sin(Math.PI*t)*28;
    if(!speciesArt.centered(ctx,species,Math.floor(age/95)%5,px,py,scale))blit(ctx,s,px-s.w*scale/2,py-s.h*scale/2,scale);
    if(t<.45){ctx.fillStyle='#e6d7a2';for(let i=0;i<5;i++)ctx.fillRect(Math.round(px+(i-2)*5),Math.round(py-8-(i%2)*5),2,1);}
  }
  return {masterPortrait:masterArt.portrait,world,town,npcNear,actor,catchFish,fishingPose,castPose,landed,fishPortrait,drawDepth,finishWorld,lightState,setWeatherOverride,drawBoatReflections,npcPortrait,anglerPortrait,drawTownActor,townLabel,boardingSprite:()=>({...boarding})};
}
