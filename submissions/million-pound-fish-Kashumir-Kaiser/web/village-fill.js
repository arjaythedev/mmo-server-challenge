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
const cottageWindows=[[[5,17],[19,17]],[[8,12],[16,12]],[[4,20],[20,20]],[[6,16],[18,16]]];
export function cottageLook(x,y,seed,variant){
 // The western lanes are orchards, the east quay is maritime, and the
 // civic district is a mix of family houses and taller townhouses.
 if(y<=288&&x>=335)return {district:'orchard',theme:2,variant:seed%3===0?0:2};
 if(y>=355&&x>=350)return {district:'quay',theme:0,variant:seed%3===0?1:3};
 if(x>=380&&y>=300)return {district:'quay',theme:0,variant:seed%3===0?1:3};
 if(y>=340)return {district:'garden',theme:1,variant:seed%3===0?2:0};
 if(x<=358&&y>=320)return {district:'orchard',theme:2,variant:seed%3===0?0:2};
 return {district:'residential',theme:y<=295?1:0,variant:seed%4===0?1:variant};
}
export function paintCottage(r,p,theme,kind){
 // Salt-weathered terracotta, slate and timber.
 const roof=coastalMix(theme.roof,['#9e624b','#647c7d','#8d805c','#798677'][kind],.62);
 const edge=coastalMix(roof,'#463d39',.58),hi=coastalMix(roof,'#f4d6a2',.48),shade=coastalMix(roof,'#524c41',.35),wood='#805b40';
 const box=(x,y,w,h,col)=>{r(x,y,w,h,edge);r(x+1,y+1,w-2,h-2,col);r(x+1,y+1,1,h-2,'#e0c69d');r(x+w-4,y+1,3,h-2,'#a08d72');};
 const win=(x,y)=>{r(x,y,4,5,edge);r(x+1,y+1,2,3,'#80aaa4');r(x+1,y+1,2,1,'#c7d6bd');};
 const door=(y=19)=>{r(11,y,6,27-y,edge);r(12,y+1,4,26-y,wood);r(15,y+3,1,1,'#e9c887');};
 const tileRoof=(x,y,w,h)=>{const b=y+h,q=x+Math.floor(w/3),e=x+w-Math.floor(w/4);
  p([[x,b-2],[q,y],[e,y+1],[x+w,b-2],[x+w,b],[x,b]],edge);
  p([[x+1,b-2],[q,y+1],[e,y+2],[x+w-2,b-2]],roof);
  p([[e,y+2],[x+w-2,b-2],[x+Math.floor(w*.65),b-2],[x+Math.floor(w*.65),y+2]],shade);
  for(let yy=y+3;yy<b-2;yy+=3){const inset=Math.max(2,Math.ceil((b-yy)*w/(3*h))),end=x+Math.floor(w*.64);for(let u=x+inset;u+2<end;u+=5)r(u+((yy-y)%2),yy,2,1,hi);}
  r(q,y+1,Math.max(1,e-q),1,hi);r(x+1,b-1,w-2,1,hi);
 };
 const pot=(x,y)=>{r(x,y,4,3,wood);r(x+1,y-3,2,3,'#547a4d');r(x,y-3,4,1,theme.flower);};
 if(kind===0){ // Broad gabled family cottage, chimney and flower boxes.
  r(20,4,4,12,edge);r(21,5,2,10,'#ad8067');r(19,3,6,2,'#986f54');
  box(3,14,22,13,'#e0c6a0');tileRoof(0,5,28,11);r(4,24,5,1,'#b9a383');r(19,23,4,1,'#b9a383');door();pot(2,25);pot(22,25);
 }else if(kind===1){ // Narrow two-floor saltbox, dormer and upper windows.
  box(5,9,18,18,'#d9d0af');tileRoof(3,1,23,10);r(4,18,20,2,wood);r(6,20,16,1,'#e6d4a8');door(20);
  r(1,23,6,4,wood);r(2,22,4,2,'#bd986e');r(22,24,4,3,'#9e8062');
 }else if(kind===2){ // Orchard home: timber, low asymmetrical roof and baskets.
  box(2,18,24,9,'#c9a474');
  p([[0,15],[19,10],[28,16],[28,19],[0,19]],edge);p([[1,15],[19,11],[26,16],[1,17]],roof);
  r(2,17,24,1,hi);for(const x of [2,8,19,25])r(x,19,1,8,wood);
  door(21);r(0,25,6,3,wood);r(1,24,4,2,'#ba9460');r(2,24,1,1,'#d8ad63');r(22,26,5,2,wood);
 }else{ // Raised fisher's cottage with timber pilings and narrow veranda.
  box(4,12,20,12,'#b7c4b0');tileRoof(1,5,26,10);
  r(2,23,24,3,wood);for(const x of [4,22])r(x,25,2,4,edge);
  door(18);r(10,26,8,2,'#c4a275');r(9,28,10,1,wood);
  r(25,12,1,14,wood);r(26,14,2,7,'#d2c394');r(25,22,3,2,'#829c91');
 }
 for(const [x,y] of cottageWindows[kind])win(x,y);
 // Same centerline as the road and same bottom anchor on all four profiles.
 r(10,28,8,1,'#b69a70');r(9,29,10,1,'#887556');
}
export function createVillageFillArt(sprite,blit){
  const houses=coastalThemes.map(theme=>Array.from({length:4},(_,kind)=>sprite(28,30,(r,p)=>paintCottage(r,p,theme,kind))));
  const fence=sprite(24,8,r=>{for(const y of [3,5]){r(1,y,22,2,'#795638');r(1,y,22,1,'#c29b6a');}for(const x of [0,7,15,22]){r(x,1,2,7,'#76563d');r(x,0,2,2,'#c6a373');r(x,2,1,5,'#a48053');}});
  const barrel=sprite(8,10,r=>{r(1,1,6,8,'#614937');r(2,0,4,10,'#9b7249');r(1,2,6,1,'#d2a977');r(1,7,6,1,'#494c43');r(1,3,6,1,'#494c43');r(3,4,1,3,'#d2a977');});
  const crate=sprite(9,9,r=>{r(0,0,9,9,'#755438');r(1,1,7,7,'#b48a58');for(let i=1;i<8;i++)r(i,i,1,1,'#e0b57d');r(1,1,7,1,'#d8b07b');});
  function draw(g,item,x,y,light){
    if(item.kind==='cottage'){
      blit(g,houses[item.theme][item.variant],x,y);
      if(light.night>.02){const before=g.globalAlpha??1;g.globalAlpha=before*light.night;g.fillStyle='#ffda8e';for(const [u,v] of cottageWindows[item.variant])g.fillRect(x+u+1,y+v+1,2,3);g.globalAlpha=before;}
    }else if(item.kind==='fence')blit(g,fence,x,y);
    else blit(g,item.kind==='barrel'?barrel:crate,x,y);
  }
  return {draw};
}
