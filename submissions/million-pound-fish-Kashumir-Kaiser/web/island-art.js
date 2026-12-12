// Static terrain art and animated palm silhouettes for Ternhaven.
import { ridgeHeight, ABYSS_CELL, beachBand, shoreDistance, mainland, mountainCell } from './world-layout.js';
import {paintFormation,paintSlope} from './landform-art.js';
function islandHash(x,y){return (Math.imul(x+31,73856093)^Math.imul(y+97,19349663))>>>0;}
function islandMix(a,b,t){const u=[1,3,5].map(i=>parseInt(a.slice(i,i+2),16)),v=[1,3,5].map(i=>parseInt(b.slice(i,i+2),16));return '#'+u.map((x,i)=>Math.round(x+(v[i]-x)*t).toString(16).padStart(2,'0')).join('');}
export function trenchDepth(x,y){return Math.max(0,Math.min(11,Math.floor((1-Math.hypot(x-ABYSS_CELL.x,y-ABYSS_CELL.y)/ABYSS_CELL.radius)*12)));}
export const trenchSurfaceColors=['#326c7a','#306674','#2b606f','#285969','#245263','#214c5d','#1c4658','#1a4052','#17394c','#153345','#122e40','#10283b'];
export function paintTrenchSurface(g,sx,sy,x,y,h){
  const depth=trenchDepth(x,y),col=trenchSurfaceColors[depth],r=(u,v,w,z,c)=>{g.fillStyle=c;g.fillRect(sx+u,sy+v,w,z);};
  r(0,0,32,32,col);
  for(let i=0;i<6;i++){const k=islandHash(h%997+i,x+y);r(2+k%24,2+(k>>>9)%26,2+k%5,1,islandMix(col,i%3===0?'#80b5ba':'#0b293b',i%3===0?.24:.18));}
  if(trenchDepth(x+1,y)!==depth||trenchDepth(x,y+1)!==depth){
    r(4+h%9,7+(h>>>8)%16,10,1,islandMix(col,'#87bbc1',.18));
    r(12+h%7,9+(h>>>8)%16,6,1,islandMix(col,'#87bbc1',.11));
  }
}
// The sand/grass boundary follows a continuous interpolated material field,
// rather than a different solid base color on each square terrain cell.
const beachRamps=new Map();
function beachRamp(grass){
 let p=beachRamps.get(grass);if(p)return p;
 const stops=['#ead1a0','#e4c993','#d9c18d','#bcb681',grass];
 p=Array.from({length:33},(_,i)=>{const t=i/8,k=Math.min(3,Math.floor(t));return islandMix(stops[k],stops[k+1],t-k);});
 beachRamps.set(grass,p);return p;
}
export function beachTransition(x,y,bandAt=beachBand){
 for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++)if((i||j)&&bandAt(x+i,y+j))return true;
 return false;
}
export function paintBeach(g,sx,sy,x,y,h,band,bandAt=beachBand,landAt=mainland,grass='#90a36a',maxBand=5,blend=false){
 const old=g.globalAlpha??1;
 const alpha=t=>{t=Math.max(0,Math.min(1,t));return Math.round((1-t*t*(3-2*t))*32)/32;};
 let detail=1;
 const r=(u,v,w,z,c,t=0)=>{if(blend){const a=alpha(t)*detail;if(!a)return;g.globalAlpha=old*a;}g.fillStyle=c;g.fillRect(sx+u,sy+v,w,z);},p=beachRamp(grass);
 const samples=Array.from({length:3},(_,j)=>Array.from({length:3},(_,i)=>{
  const a=x+i-1,b=y+j-1;return landAt(a,b)?(bandAt(a,b)||maxBand+1):1;
 }));
 function material(u,v){
  const a=u/32-.5,b=v/32-.5,i=a<0?0:1,j=b<0?0:1,f=a<0?a+1:a,t=b<0?b+1:b;
  const z=(samples[j][i]*(1-f)+samples[j][i+1]*f)*(1-t)+(samples[j+1][i]*(1-f)+samples[j+1][i+1]*f)*t;
  return Math.max(0,Math.min(1,(z-1)/maxBand));
 }
 for(let v=0;v<32;v+=2){
  let prev=-1,run=0;
  for(let u=0;u<=32;u+=2){
   const k=u===32?-1:Math.round(material(u+1,v+1)*32);
   if(k!==prev){if(prev>=0)r(run,v,u-run,2,p[prev],prev/32);run=u;prev=k;}
  }
 }
 // Subtle grain and shell marks follow the same opacity field.
 detail=.40;
 for(let i=0;i<12;i++){
  const k=islandHash(x*17+i,y*11),u=2+k%28,v=2+(k>>>9)%28,t=material(u,v),base=p[Math.round(t*32)];
  if(t>.75&&i%3===0){r(u,v,2,1,islandMix(base,'#718451',.35),t);r(u+1,v-1,1,2,islandMix(base,'#a4ae73',.45),t);}
  else r(u,v,1+k%3,1,islandMix(base,i%3?'#b29e76':'#fff1c5',i%3?.25:.42),t);
 }
 if(band===1&&h%7===0){
  const u=6+h%18,v=6+(h>>>8)%18;
  detail=.45*alpha(material(u,v));
  if(h%2){r(u,v,5,3,'#d3ac86');r(u+1,v-1,3,1,'#fff0cb');r(u+1,v+1,1,2,'#b48c6a');r(u+3,v,1,2,'#e6cfac');}
  else {r(u-2,v,7,2,'#ae8a60');r(u+1,v-2,2,5,'#bd9a6c');r(u,v,2,1,'#ead1a0');}
 }
 if(blend)g.globalAlpha=old;
}
// Visual sand depends on shore distance, not elevation/sector cutoffs.
export function starterShoreBand(x,y){const d=shoreDistance(x,y);return d>0&&d<=5?d:0;}
// Zero-height neighbors participate: their inner edges can have fractional
// elevation. This check runs only while baking cached chunks.
export function highlandTransition(x,y,height=ridgeHeight){
 for(let v=-1;v<=1;v++)for(let u=-1;u<=1;u++)if(height(x+u,y+v)>0)return true;
 return false;
}
// Shared surface order: existing ground, relief, translucent sand,
// and solid rock. Never select a whole-cell sand/grass replacement.
export function paintIslandSurface(g,sx,sy,x,y,h,level,height=ridgeHeight,theme=0,solid=mountainCell,grass='#90a36a',bandAt=starterShoreBand,landAt=mainland,maxBand=5){
 if(level>0||highlandTransition(x,y,height))paintSlope(g,sx,sy,x,y,level,height,theme,grass,true);
 const band=bandAt(x,y);
 if(band||beachTransition(x,y,bandAt))paintBeach(g,sx,sy,x,y,h,band,bandAt,landAt,grass,maxBand,true);
 if(solid(x,y))paintFormation(g,sx,sy,x,y,solid,'cliff');
}
export function paintHighland(g,sx,sy,x,y,h,level,height=ridgeHeight,theme=0,solid=height===ridgeHeight?mountainCell:(a,b)=>height(a,b)>=10,grass){
 // Caller paints normal ground first; preserve it at low relief.
 if(level>0||highlandTransition(x,y,height))paintSlope(g,sx,sy,x,y,level,height,theme,grass,true);
 if(solid(x,y))paintFormation(g,sx,sy,x,y,solid,'cliff');
}
export function createPalmArt(sprite){
  return Array.from({length:3},(_,frame)=>sprite(32,44,(r,p)=>{
    const c=17+[-1,0,1][frame];
    p([[13,42],[11,35],[12,27],[14,20],[16,13],[20,12],[18,21],[16,29],[16,36],[19,42]],'#77553d');
    p([[15,40],[13,34],[14,27],[17,18],[19,14],[18,23],[16,30],[17,37],[18,40]],'#b88e60');
    for(let j=0;j<4;j++)r(14+(j>1?2:0),21+j*5,3,1,'#d8b17a');
    const fronds=[
      [[c,14],[c-7,6],[3,5],[0,9],[6,8],[11,10],[c-3,16]],
      [[c,13],[c-8,13],[3,17],[1,24],[6,21],[11,18],[c,17]],
      [[c,13],[c-2,4],[c+2,0],[c+5,3],[c+4,9],[c+2,14]],
      [[c,13],[c+6,5],[29,5],[32,10],[26,8],[22,11],[c+2,17]],
      [[c,14],[c+8,14],[30,19],[31,27],[27,24],[23,19],[c+2,18]],
      [[c,15],[c+4,21],[c+5,29],[c+2,24],[c-1,19],[c-2,16]]
    ];
    fronds.forEach((q,i)=>{p(q,'#315e48');p(q.map(([x,y],j)=>j===0?[x,y]:[x+(x<c?1:x>c?-1:0),y+1]),i%2?'#52835b':'#81a75f');});
    r(c-2,12,5,3,'#b4c67b');r(c-2,15,3,3,'#987045');r(c+1,16,2,3,'#b38b53');r(c,14,2,1,'#e0bf76');
  }));
}
