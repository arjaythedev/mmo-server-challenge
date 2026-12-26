import {paintTiledRoof} from './landmark-art.js';
import {coastalThemes,coastalMix} from './coastal-art.js';
// Explicit cosmetic plots, away from shared roads, NPC routes and shore.
export const cottagePlots=[[-2,-4],[0,-4],[2,-4],[-2,-2],[1,-2],[2,1],[0,2],[4,4],[-7,-7],[-5,-7],[-3,-7],[-1,-7],[1,-7],[3,-7],[5,-7],[7,-7],[-7,-4],[-7,-1],[-7,2],[-7,5],[-5,7],[-2,7],[0,7],[2,7],[4,7],[7,5],[7,7],[5,-6],[-1,-6],[-6,5],[8,4],[8,-5]];
// Roadside verges, never the road or patrol cells.
export const extraLamps=[[-7,-9,12,8],[-4,-9,12,8],[-1,-9,12,8],[2,-9,12,8],[5,-9,12,8],[-9,-7,12,8],[0,-7,12,8],[-7,-6,12,8],[-9,-4,12,8],[-7,-3,12,8],[-5,-2,12,8],[-9,-1,12,8],[-3,-1,12,8],[0,-1,12,8],[3,-1,12,8],[1,1,12,8],[-6,2,12,8],[5,3,12,8],[-9,5,12,8],[-7,6,12,8],[-4,6,12,8],[-1,6,12,8],[2,6,12,8],[5,6,12,8],[-7,9,12,8],[-4,9,12,8],[-1,9,12,8],[2,9,12,8]];
export function villageFill(village){
  const key=(x,y)=>x+','+y,blocked=new Set([...village.homes,...village.trees,...village.beds,...village.signs,[-2,1],[-1,2],[4,1]].map(([x,y])=>key(x,y)));
  for(const [x,y,X,Y] of village.roads)for(let i=x;i<=X;i++)for(let j=y;j<=Y;j++)blocked.add(key(i,j));
  for(const [x,y,length] of village.people)for(let i=Math.floor((x+12.5)/25);i<=Math.floor((x+length+12.5)/25);i++)blocked.add(key(i,Math.floor((y+12.5)/25)));
  const plots=new Map((village.cottages||cottagePlots).filter(([x,y])=>!blocked.has(key(x,y))).map(([x,y],i)=>[key(x,y),i]));
  const lamps=new Map((village.lamps||extraLamps).filter(([x,y])=>!blocked.has(key(x,y))&&!plots.has(key(x,y))).map(([x,y,u,v])=>[key(x,y),[u,v]]));
  return {plots,lamps};
}
// Four fixed residential profiles. Windows use these same coordinates in
// the night pass, so changing a silhouette cannot leave floating lights.
const cottageWindows=[[[5,18],[19,18]],[[8,12],[16,12]],[[5,18],[19,18]],[[6,16],[18,16]]];
export function cottageLook(x,y,seed,variant){
 // The western lanes are orchards, the east quay is maritime, and the
 // civic district is a mix of family houses and taller townhouses.
 // Lots along one lane are usually four cells apart. Vary the profile
 // across these lots even where the authored variant repeats.
 const lot=Math.floor(x/4)+Math.floor(y/3);
 if(y<=288&&x>=335)return {district:'orchard',theme:2,variant:lot%2?0:2};
 if(y>=355&&x>=350)return {district:'quay',theme:0,variant:lot%3===0?1:3};
 if(x>=380&&y>=300)return {district:'quay',theme:0,variant:lot%3===0?1:3};
 if(y>=340)return {district:'garden',theme:1,variant:lot%2?2:0};
 if(x<=358&&y>=320)return {district:'orchard',theme:2,variant:lot%2?0:2};
 return {district:'residential',theme:y<=295?1:0,variant:(lot+variant)%4};
}
export function paintCottage(r,p,theme,kind){
 const ink='#473238',wood='#93503a',ivory='#ffe2a3';
 const roof=coastalMix(theme.roof,['#af452b','#3c566c','#38785a','#24607d'][kind],.85);
 const glaze=[roof,coastalMix(roof,'#ffcb83',.40),coastalMix(roof,'#1e263b',.45),'#ffca7b'];
 function box(x,y,w,h,col){
  r(x,y,w,h,ink);r(x+1,y+1,w-2,h-2,col);r(x+w-5,y+1,3,h-2,'#cc895a');
  r(x+1,y+h-3,w-2,2,wood);r(x+1,y+1,w-2,3,'#bf7550');
  for(const a of [x+1,x+w-2])r(a,y+1,1,h-1,wood);
 }
 function win(x,y){
  r(x,y,4,5,'#29394d');r(x+1,y+1,2,2,'#508799');r(x+1,y+1,1,1,'#b5eece');
  r(x-1,y+5,6,1,wood);r(x,y+5,4,1,'#d48746');
 }
 function door(y){
  r(10,y,8,28-y,ink);r(11,y+1,6,26-y,wood);r(11,y+1,2,25-y,'#be6a3e');
  r(12,y+2,4,2,'#36516a');r(12,y+2,2,1,'#8ccbc3');r(16,24,1,1,'#fbc557');
  r(10,y,8,1,'#744133');
 }
 function pot(x){
  r(x,25,5,3,ink);r(x+1,25,3,2,'#c65f33');r(x,24,5,1,'#366e44');
  r(x,23,2,1,'#f98655');r(x+3,23,2,1,theme.flower);
 }
 if(kind===0){
  // Chimney and a pair of geranium pots.
  r(19,2,5,10,ink);r(20,3,3,8,'#cc7450');r(18,1,7,2,ink);r(19,1,5,1,ivory);
  box(2,13,24,15,'#ffdfa0');paintTiledRoof(r,0,4,28,10,glaze);
  door(18);pot(1);pot(22);
 }else if(kind===1){
  // Two-story saltbox with a projecting timber floor.
  box(4,8,20,20,'#ffedb9');paintTiledRoof(r,2,0,24,8,glaze);
  r(3,18,22,2,ink);r(4,18,20,1,'#d27347');door(20);
  for(const x of [0,22]){
   r(x,22,6,6,ink);r(x+1,22,4,6,'#a5653f');r(x,23,6,1,'#45505c');r(x,26,6,1,'#45505c');
  }
 }else if(kind===2){
  // Orchard loft and apple baskets.
  box(2,13,24,15,'#efbb78');paintTiledRoof(r,0,5,28,9,glaze);
  box(9,6,10,8,ivory);paintTiledRoof(r,7,1,14,5,glaze);
  r(12,9,4,4,ink);r(13,10,2,2,'#a4d2bd');door(18);
  for(const x of [0,21]){
   r(x,24,7,4,ink);r(x+1,24,5,3,'#b66e3e');r(x,25,7,1,'#fac773');
   r(x+1,23,2,2,'#ec6536');r(x+3,22,2,2,'#b63e2e');r(x+4,23,2,2,'#ef8e3c');
  }
 }else{
  // Raised fisher's cottage with a blue and ivory pennant.
  r(4,1,1,15,ink);r(5,1,6,4,ivory);r(5,1,6,2,'#2b7e96');
  box(3,11,22,14,'#fce3b6');paintTiledRoof(r,0,4,28,8,glaze);
  r(1,23,26,3,ink);r(2,23,24,1,'#eeb568');
  for(const x of [3,23])r(x,25,2,4,ink);
  door(16);r(10,26,8,1,'#dfa368');
 }
 for(const [x,y] of cottageWindows[kind])win(x,y);
 // Same centerline as the road and same bottom anchor on all four profiles.
 r(10,28,8,1,'#e0b67d');r(9,29,10,1,'#765341');
}
export function createVillageFillArt(sprite,blit,scaledBlit){
  const houses=coastalThemes.map(theme=>Array.from({length:4},(_,kind)=>sprite(28,30,(r,p)=>paintCottage(r,p,theme,kind))));
  const fence=sprite(24,8,r=>{for(const y of [3,5]){r(1,y,22,2,'#795638');r(1,y,22,1,'#c29b6a');}for(const x of [0,7,15,22]){r(x,1,2,7,'#76563d');r(x,0,2,2,'#c6a373');r(x,2,1,5,'#a48053');}});
  const barrel=sprite(8,10,r=>{r(1,1,6,8,'#614937');r(2,0,4,10,'#9b7249');r(1,2,6,1,'#d2a977');r(1,7,6,1,'#494c43');r(1,3,6,1,'#494c43');r(3,4,1,3,'#d2a977');});
  const crate=sprite(9,9,r=>{
   r(0,0,9,9,'#563930');r(1,1,7,7,'#995438');
   for(let i=1;i<8;i++){r(i,i,1,1,'#dd955a');r(i,8-i,1,1,'#dd955a');}
   r(1,1,7,1,'#f2c884');r(1,2,1,6,'#cf8346');
  });
  function draw(g,item,x,y,light){
    if(item.kind==='cottage'){
      scaledBlit(g,houses[item.theme][item.variant],x,y,item.w,item.h);
      if(light.night>.02){const before=g.globalAlpha??1;g.globalAlpha=before*light.night;g.fillStyle='#ffda8e';for(const [u,v] of cottageWindows[item.variant])g.fillRect(x+Math.round((u+1)*item.w/28),y+Math.round((v+1)*item.h/30),Math.round(item.w/14),Math.round(item.h/10));g.globalAlpha=before;}
    }else if(item.kind==='fence')blit(g,fence,x,y);
    else blit(g,item.kind==='barrel'?barrel:crate,x,y);
  }
  return {draw};
}
