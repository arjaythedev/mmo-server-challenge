// Static terrain art and animated palm silhouettes for Ternhaven.
import { ridgeHeight, ABYSS_CELL, beachBand, shoreDistance, mainland, mountainCell } from './world-layout.js';
import {paintFormation,paintSlope} from './landform-art.js';
import {PRACTICE_REEF,practiceReefCell} from './depth-ecology.js';
function islandHash(x,y){return (Math.imul(x+31,73856093)^Math.imul(y+97,19349663))>>>0;}
function islandMix(a,b,t){const u=[1,3,5].map(i=>parseInt(a.slice(i,i+2),16)),v=[1,3,5].map(i=>parseInt(b.slice(i,i+2),16));return '#'+u.map((x,i)=>Math.round(x+(v[i]-x)*t).toString(16).padStart(2,'0')).join('');}
export function trenchDepth(x,y){return Math.max(0,Math.min(11,Math.floor((1-Math.hypot(x-ABYSS_CELL.x,y-ABYSS_CELL.y)/ABYSS_CELL.radius)*12)));}
export const trenchSurfaceColors=['#104e83','#11467d','#133f76','#14396f','#153567','#14315f','#112c58','#112851','#102449','#101e44','#101b40','#0e1838'];
// Use the same continuous contours above and below the waterline. The
// optional rim fades into the open sea before reaching the stepped mask.
export function paintDepthBands(r,x,y,palette,rim){
  const practice=practiceReefCell(x,y);
  const dx=x-(practice?PRACTICE_REEF.center[0]:ABYSS_CELL.x);
  const dy=y-(practice?PRACTICE_REEF.center[1]:ABYSS_CELL.y);
  const radius=practice?PRACTICE_REEF.radius:ABYSS_CELL.radius;
  const step=rim&&Math.hypot(dx,dy)>radius-2?2:4;
  for(let v=0;v<32;v+=step){
    const b=dy+(v+step/2-16)/32;
    let start=0,last=null;
    for(let u=0;u<32;u+=step){
      const a=dx+(u+step/2-16)/32,d=radius-Math.sqrt(a*a+b*b);
      const ripple=.56*Math.sin(.9*a+1.7*b)+.31*Math.sin(2.1*a-3.2*b)+.18*Math.cos(3*a+5*b);
      const tone=practice?0:Math.max(0,Math.min(11,Math.floor(12*d/radius+ripple)));
      const edge=rim?Math.floor((d-.50+ripple*.14)*rim.length):0;
      const color=rim&&edge<rim.length?rim[Math.max(0,edge)]:palette[tone];
      if(last===color)continue;
      if(last)r(start,v,u-start,step,last);
      last=color;start=u;
    }
    r(start,v,32-start,step,last);
  }
}
const trenchOverlay=trenchSurfaceColors.map((color,i)=>color+(176+6*i).toString(16));
const trenchRim=['#24ead600','#39efc92e','#54f2c446','#36d7ca52','#13afbe59','#1084ad68','#11619b88','#125489a2'];
export function paintTrenchSurface(g,sx,sy,x,y,h){
  const r=(u,v,w,z,c)=>{g.fillStyle=c;g.fillRect(sx+u,sy+v,w,z);};
  paintDepthBands(r,x,y,trenchOverlay,trenchRim);
  for(let i=0;i<3;i++){
    const k=islandHash(h%997+i,x+y);
    r(2+k%22,2+(k>>>9)%26,2+k%7,1,i===0?'#95ecd72b':'#00173930');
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
 detail=.24;
 for(let i=0;i<12;i++){
  const k=islandHash(x*17+i,y*11),u=2+k%28,v=2+(k>>>9)%28,t=material(u,v),base=p[Math.round(t*32)];
  if(t>.75&&i%3===0){r(u,v,2,1,islandMix(base,'#718451',.35),t);r(u+1,v-1,1,2,islandMix(base,'#a4ae73',.45),t);}
  else r(u,v,1+k%3,1,islandMix(base,i%3?'#b29e76':'#fff1c5',i%3?.25:.42),t);
 }
 if(band===1&&h%7===0){
  const u=6+h%18,v=6+(h>>>8)%18;
  detail=.18*alpha(material(u,v));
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
// The moving heart of the crown stays above a stationary root. The three
// poses can also be used as different growth habits on the school coast.
export function paintPalm(r,p,frame){
 const c=15+frame,ink='#224a40',dark='#246345',green='#349453',leaf='#80bf48',sun='#c0de62';
 r(10,40,13,2,'#74553a');r(12,41,7,2,'#644431');
 for(let y=17;y<41;y++){
  const x=11+Math.round((y-31)**2/48),w=y>36?7:6;
  r(x,y,w,1,'#693c30');r(x+1,y,w-2,1,y%5===4?'#904e34':'#c47e42');
  r(x+1,y,2,1,y%5===0?'#ffce76':y%5===4?'#ac6138':'#e89848');
 }
 // Fronds behind the central spear.
 p([[c,15],[c-7,6],[c-5,1],[c,4],[c+1,8],[c+4,1],[c+8,0],[c+7,8],[c+4,16]],ink);
 p([[c-2,12],[c-6,6],[c-5,2],[c-1,5],[c+1,10],[c+4,4],[c+7,1],[c+5,9],[c+2,15]],green);
 p([[c,12],[c+1,6],[c+7,1],[c+3,7],[c+1,14]],leaf);
 for(const side of [-1,1]){
  const x=d=>Math.max(0,Math.min(32,c+side*d));
  const frond=(q,color)=>p(q.map(([d,y])=>[x(d),y]),color);
  frond([[0,16],[3,8],[9,4],[14,5],[16,10],[12,9],[11,11],[8,9],[7,12],[4,12],[1,16]],ink);
  frond([[0,14],[4,8],[9,5],[14,6],[15,9],[11,7],[11,9],[8,8],[7,10],[4,10]],green);
  frond([[1,13],[4,7],[9,4],[13,5],[8,6]],leaf);
  r(x(9)-1,4,3,1,sun);
  // Long hanging pinnae, with little gaps at the ends.
  frond([[0,16],[4,12],[10,12],[15,15],[16,23],[13,21],[13,24],[10,20],[9,22],[6,19],[4,20],[1,18]],ink);
  frond([[0,15],[5,12],[10,13],[14,16],[15,21],[12,18],[12,21],[9,18],[8,20],[5,17],[3,19]],dark);
  frond([[0,15],[4,11],[10,11],[15,15],[16,20],[12,16],[12,18],[9,15],[8,18],[5,15],[1,17]],green);
  frond([[0,15],[4,11],[9,10],[14,13],[16,18],[12,14],[8,13],[8,15],[5,13]],leaf);
  r(x(6)-1,11,3,1,sun);
  const end=side<0?27:30;
  frond([[0,15],[4,15],[8,19],[9,end],[6,end-3],[5,end-2],[3,23],[2,24],[0,20]],ink);
  frond([[0,15],[4,16],[7,20],[8,end-2],[6,end-5],[5,end-4],[3,21],[2,22]],green);
  frond([[0,15],[4,15],[7,19],[8,24],[5,20],[5,22],[3,18]],leaf);
  r(x(3),16,2,1,sun);
 }
 for(const [u,y] of [[c-3,16],[c,17]]){
  r(u,y,4,4,'#613d2e');r(u,y,3,3,'#ab5c29');r(u,y,2,2,'#ea952b');r(u,y,1,1,'#ffe068');
 }
}
export function createPalmArt(sprite){
 return Array.from({length:3},(_,frame)=>sprite(32,44,(r,p)=>paintPalm(r,p,frame)));
}
