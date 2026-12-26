import assert from 'node:assert/strict';
import {paintSlope} from '../web/landform-art.js';
import {paintBeach,paintHighland,highlandTransition} from '../web/island-art.js';
import {centralHeight,centralShape,centralBeach,CENTRAL_ISLANDS,centralBounds} from '../web/central-islands.js';
import {ridgeHeight,mainland,beachBand,ISLAND_BOUNDS} from '../web/world-layout.js';
const rgb=c=>[1,3,5].map(i=>parseInt(c.slice(i,i+2),16));
function raster(){
 const data=new Uint8Array(32*32*3),ctx={globalAlpha:1,fillStyle:'#000000',fillRect(x,y,w,h){
  assert([x,y,w,h].every(Number.isInteger)&&x>=0&&y>=0&&w>0&&h>0&&x+w<=32&&y+h<=32);
  assert(Number.isFinite(this.globalAlpha)&&this.globalAlpha>=0&&this.globalAlpha<=1);
  const col=rgb(this.fillStyle),a=this.globalAlpha;
  for(let v=y;v<y+h;v++)for(let u=x;u<x+w;u++)for(let k=0;k<3;k++){const p=(v*32+u)*3+k;data[p]=Math.round(data[p]*(1-a)+col[k]*a);}
 }};
 return {data,ctx};
}
const flat=raster();flat.ctx.fillStyle='#b39a5e';flat.ctx.fillRect(0,0,32,32);
const original=flat.data.slice();flat.ctx.globalAlpha=.63;
paintHighland(flat.ctx,0,0,10,10,0,0,()=>0,0,()=>false,'#b39a5e');
assert.deepEqual(flat.data,original,'Flat terrain must retain its base material');
assert.equal(flat.ctx.globalAlpha,.63);
const isolated=(x,y)=>x===10&&y===10?3:0;
assert(highlandTransition(9,10,isolated));assert(!highlandTransition(8,10,isolated));
const neighbor=raster();neighbor.ctx.fillStyle='#b39a5e';neighbor.ctx.fillRect(0,0,32,32);
neighbor.ctx.globalAlpha=.73;paintHighland(neighbor.ctx,0,0,9,10,0,0,isolated,0,()=>false,'#b39a5e');
assert.equal(neighbor.ctx.globalAlpha,.73);
assert.notDeepEqual(neighbor.data,original,'Zero-height edge receives fractional shading');
for(let y=0;y<32;y++)for(let x=0;x<16;x++)for(let k=0;k<3;k++)assert.equal(neighbor.data[(y*32+x)*3+k],original[(y*32+x)*3+k],'No influence beyond interpolated height support');
const delta=(a,b,A,B)=>Math.abs(a[A]-b[B])+Math.abs(a[A+1]-b[B+1])+Math.abs(a[A+2]-b[B+2]);
const results=[];
function check(name,bounds,land,height,band,grass,maxBand,theme){
 const tiles=new Map(),solid=()=>false;
 function tile(x,y){
  const k=y*400+x;if(tiles.has(k))return tiles.get(k);
  const h=height(x,y),before=raster(),after=raster();
  for(const t of [before,after])paintBeach(t.ctx,0,0,x,y,1,band(x,y),band,land,grass,maxBand);
  if(h>0)paintSlope(before.ctx,0,0,x,y,h,height,theme,grass);
  paintHighland(after.ctx,0,0,x,y,1,h,height,theme,solid,grass);
  assert.equal(after.ctx.globalAlpha,1);
  const t={before:before.data,after:after.data};tiles.set(k,t);return t;
 }
 let oldSum=0,newSum=0,count=0,edges=0,oldHard=0,newHard=0;
 for(let y=bounds.top;y<=bounds.bottom;y++)for(let x=bounds.left;x<=bounds.right;x++){
  if(!land(x,y))continue;
  for(const [u,v] of [[1,0],[0,1]]){
   if(!land(x+u,y+v)||Boolean(height(x,y))===Boolean(height(x+u,y+v)))continue;
   edges++;
   const a=tile(x,y),b=tile(x+u,y+v);
   for(let i=0;i<32;i++){
    const A=3*(u?i*32+31:31*32+i),B=3*(u?i*32:i);
    const o=delta(a.before,b.before,A,B),n=delta(a.after,b.after,A,B);
    count++;oldSum+=o;newSum+=n;if(o>45)oldHard++;if(n>45)newHard++;
   }
  }
 }
 if(!edges){
   assert.equal(count,0);
   for(let y=bounds.top;y<=bounds.bottom;y++)for(let x=bounds.left;x<=bounds.right;x++)if(land(x,y))assert.equal(height(x,y),0);
   return;
 }
 assert(count>0);assert(newSum<oldSum*.60,name+' must reduce material seams');
 assert(newHard<oldHard,name+' must remove harsh material transitions');
 results.push({name,edges,samples:count,before:Math.round(oldSum/count*100)/100,after:Math.round(newSum/count*100)/100,oldHard,newHard});
}
for(let i=0;i<CENTRAL_ISLANDS.length;i++){
 const a=CENTRAL_ISLANDS[i];check(a.name,centralBounds[i],(x,y)=>centralShape(x,y)===a.id,centralHeight,centralBeach,a.colors[0],3,a.theme);
}
check('Starter island',ISLAND_BOUNDS,mainland,ridgeHeight,beachBand,'#90a36a',5,0);
console.log('Continuous slope/material boundaries: '+JSON.stringify(results));
