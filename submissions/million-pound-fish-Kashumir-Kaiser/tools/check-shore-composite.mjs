import assert from 'node:assert/strict';
import {coastPattern,coastSample,paintCoastPattern} from '../web/shoreline-art.js';
import {paintBeach,paintHighland,paintIslandSurface,beachTransition,starterShoreBand} from '../web/island-art.js';
import {centralHeight,centralShape,centralBeach,CENTRAL_ISLANDS,centralBounds} from '../web/central-islands.js';
import {ridgeHeight,mainland,beachBand,ISLAND_BOUNDS} from '../web/world-layout.js';
const rgb=c=>[1,3,5].map(i=>parseInt(c.slice(i,i+2),16));
const hash=(x,y)=>(Math.imul(x+17,374761393)^Math.imul(y+31,668265263))>>>0;
function raster(base){
 const data=new Uint8Array(32*32*3),ctx={globalAlpha:1,fillStyle:base,fillRect(x,y,w,h){
  assert([x,y,w,h].every(Number.isInteger)&&x>=0&&y>=0&&w>0&&h>0&&x+w<=32&&y+h<=32);
  assert(this.globalAlpha>=0&&this.globalAlpha<=1);
  const c=rgb(this.fillStyle),a=this.globalAlpha;
  for(let v=y;v<y+h;v++)for(let u=x;u<x+w;u++)for(let k=0;k<3;k++){const j=(v*32+u)*3+k;data[j]=Math.round(data[j]*(1-a)+c[k]*a);}
 }};
 ctx.fillRect(0,0,32,32);return {data,ctx};
}
const delta=(a,b,A,B)=>Math.abs(a[A]-b[B])+Math.abs(a[A+1]-b[B+1])+Math.abs(a[A+2]-b[B+2]);
for(let p=0;p<512;p++){
 const t=raster('#586960');t.ctx.globalAlpha=.71;
 paintCoastPattern(t.ctx,p);assert.equal(t.ctx.globalAlpha,.71);
 for(let v=0;v<32;v++)for(let u=0;u<32;u++){
  const s=coastSample(p,u,v);assert(s.opacity>=0&&s.opacity<=32);
  if(Math.abs(s.d)>=31.9)assert.equal(s.opacity,0);
  if((p&16)&&s.d<=10||!(p&16)&&s.d>=-16)assert.equal(s.opacity,32);
 }
}
const shore=coastPattern(0,0,(x,y)=>x>=0),dry=raster('#52605c');
paintCoastPattern(dry.ctx,shore);
assert.deepEqual([...dry.data.slice((16*32+31)*3,(16*32+31)*3+3)],rgb('#52605c'));
function check(name,bounds,land,height,oldBand,newBand,grass,maxBand,theme){
 const tiles=new Map(),solid=()=>false;
 function tile(x,y){
  const key=y*400+x;if(tiles.has(key))return tiles.get(key);
  const h=height(x,y),seed=hash(x,y),p=coastPattern(x,y,land),a=raster(grass),b=raster(grass);
  if(oldBand(x,y)||beachTransition(x,y,oldBand))paintBeach(a.ctx,0,0,x,y,seed,oldBand(x,y),oldBand,land,grass,maxBand);
  paintHighland(a.ctx,0,0,x,y,seed,h,height,theme,solid,grass);
  if(p!==0&&p!==511)for(let v=0;v<32;v++)for(let u=0;u<32;u++){
   const s=coastSample(p,u,v);if(s.d>=31)continue;
   a.ctx.fillStyle=s.color;a.ctx.fillRect(u,v,1,1);
  }
  paintIslandSurface(b.ctx,0,0,x,y,seed,h,height,theme,solid,grass,newBand,land,maxBand);
  paintCoastPattern(b.ctx,p);assert.equal(b.ctx.globalAlpha,1);
  const t={a:a.data,b:b.data};tiles.set(key,t);return t;
 }
 let samples=0,oldSum=0,newSum=0,edges=0,innerOld=0,innerNew=0,innerSamples=0,hardOld=0,hardNew=0,hardCount=0,newCutoffHard=0;
 for(let y=bounds.top;y<=bounds.bottom;y++)for(let x=bounds.left;x<=bounds.right;x++){
  if(!land(x,y))continue;
  const p=coastPattern(x,y,land);
  if(p!==511){
   const t=tile(x,y);
   for(let v=0;v<32;v++)for(let u=0;u<32;u++)for(const [dx,dy] of [[1,0],[0,1]]){
    if(u+dx>=32||v+dy>=32)continue;
    const a=coastSample(p,u,v).d,b=coastSample(p,u+dx,v+dy).d;
    if((a<31)===(b<31))continue;
    const A=3*(v*32+u),B=3*((v+dy)*32+u+dx),o=delta(t.a,t.a,A,B),n=delta(t.b,t.b,A,B);
    innerOld+=o;innerNew+=n;innerSamples++;
    if(o>45){hardOld+=o;hardNew+=n;hardCount++;}
    if(n>45)newCutoffHard++;
   }
  }
  for(const [u,v] of [[1,0],[0,1]]){
   if(!land(x+u,y+v))continue;
   if(p===511&&coastPattern(x+u,y+v,land)===511&&Boolean(oldBand(x,y))===Boolean(oldBand(x+u,y+v)))continue;
   const a=tile(x,y),b=tile(x+u,y+v);edges++;
   for(let i=0;i<32;i++){
    const A=3*(u?i*32+31:31*32+i),B=3*(u?i*32:i);
    samples++;oldSum+=delta(a.a,b.a,A,B);newSum+=delta(a.b,b.b,A,B);
   }
  }
 }
 assert(innerSamples>0&&samples>0);
 const r={name,edges,samples,cutoffPixels:innerSamples,oldCutoff:+(innerOld/innerSamples).toFixed(2),newCutoff:+(innerNew/innerSamples).toFixed(2),hardCount,oldHardMean:hardCount?+(hardOld/hardCount).toFixed(2):0,newHardMean:hardCount?+(hardNew/hardCount).toFixed(2):0,newCutoffHard,oldEdge:+(oldSum/samples).toFixed(2),newEdge:+(newSum/samples).toFixed(2)};
 console.log(JSON.stringify(r));
 assert(innerNew/innerSamples<8,name+' cutoff must be low contrast');
 if(hardCount>0)assert(hardNew<hardOld*.5,name+' high-contrast cutoff must fade');
 assert(newCutoffHard<=hardCount,name+' no new high-contrast cutoff population');
}
for(let i=0;i<CENTRAL_ISLANDS.length;i++){const a=CENTRAL_ISLANDS[i];check(a.name,centralBounds[i],(x,y)=>centralShape(x,y)===a.id,centralHeight,centralBeach,centralBeach,a.colors[0],3,a.theme);}
check('Starter island',ISLAND_BOUNDS,mainland,ridgeHeight,beachBand,starterShoreBand,'#90a36a',5,0);
console.log('Final shoreline composite regression passed.');
