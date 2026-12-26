import {visualTerrainMask as appearance} from '../web/world-layout.js';
import assert from 'node:assert/strict';
import {createVegetationPlan} from '../web/vegetation-art.js';
import {readFileSync} from 'node:fs';
import {createGullPlan,coastalGullPose,visibleCoastalGulls,flightStyle,paintFlightGull,paintRestGull,createGullArt,paintGullSplash,GULL_W,GULL_H,GULL_REST_W,GULL_REST_H} from '../web/gull-art.js';
import {createVillageGroundPlan} from '../web/village-ground.js';
import {STARTER_TOWN,beachBand,ridgeHeight,pierPart} from '../web/world-layout.js';
const rows=readFileSync(new URL('../terrain.txt',import.meta.url),'utf8').trim().split(/\r?\n/).slice(2).map((row,y)=>Array.from(row,(v,x)=>appearance(parseInt(v,16),x,y).toString(16).toUpperCase()).join(''));
let reads=0;const mask=(x,y)=>{assert(x>=0&&y>=0&&x<400&&y<400);reads++;return parseInt(rows[y][x],16);};
const rural=createVillageGroundPlan(STARTER_TOWN,mask,beachBand,ridgeHeight,pierPart),veg=createVegetationPlan(mask,rural),plan=createGullPlan(mask,rural,veg);
assert.deepEqual(plan.all,createGullPlan(mask,rural,veg).all);
const count={};for(const b of plan.all)count[b.group]=(count[b.group]||0)+1;
assert.equal(count[0],45);for(let i=1;i<=4;i++)assert.equal(count[i],12);
const cached=reads,modes=new Set(),wings=new Set();
for(const b of plan.all){
 const x=Math.floor(b.p.x/25),y=Math.floor(b.p.y/25);
 assert(!veg.at(x,y).length&&!veg.buildingAt(x,y)&&!rural.marketAt(x,y));
 const start=-b.seed*17,first=coastalGullPose(b,start),last=coastalGullPose(b,start+b.period);
 assert.deepEqual(first,last);
 let prev=first;
 for(let t=0;t<=b.period;t+=50){
  const p=coastalGullPose(b,start+t);assert([p.wx,p.wy,p.alt,p.heading].every(Number.isFinite));
  assert(p.alt>=0&&p.alt<=56);assert(p.wing>=0&&p.wing<=6);
  assert(Math.hypot(p.wx-prev.wx,p.wy-prev.wy)<3,'Discontinuous flight');
  assert(Math.abs(p.alt-prev.alt)<5,'Discontinuous altitude');
  if(p.ground){
   const m=parseInt(rows[Math.floor(p.wy/25)][Math.floor(p.wx/25)],16);
   assert.equal(m,p.mode==='float'?2:b.group===0?1:8);
  }
  if(p.mode==='dive'&&p.alt<5)assert.equal(rows[Math.floor(p.wy/25)][Math.floor(p.wx/25)],'2');
  modes.add(p.mode);wings.add(p.wing);prev=p;
 }
}
for(const m of ['rest','preen','peck','launch','flap','glide','dive','float','recover','land'])assert(modes.has(m),m);
assert(wings.size>=6);
for(let t=0;t<80000;t+=1337)for(const box of [[0,0,300,200],[6400,6900,7100,7500],[9000,6800,9700,7600],[9200,9100,10000,10000],[3900,5700,4700,6400],[0,0,10000,10000]]){
 const [l,top,r,b]=box,expected=plan.all.map(p=>coastalGullPose(p,t)).filter(p=>p.wx>=l-24&&p.wx<=r+24&&p.wy>=top-24&&p.wy<=b+64).map(p=>p.id).sort((a,b)=>a-b);
 const got=visibleCoastalGulls(plan,t,...box).map(p=>p.id).sort((a,b)=>a-b);
 assert.deepEqual(got,expected,'Gull culled or duplicated');
}
assert.equal(reads,cached,'Warm bird animation cannot query terrain');
function raster(w,h,draw){
 const a=Array(w*h).fill('');
 const r=(x,y,W,H,c)=>{assert([x,y,W,H].every(Number.isInteger)&&x>=0&&y>=0&&W>0&&H>0&&x+W<=w&&y+H<=h,'Gull sprite outside atlas');for(let v=y;v<y+H;v++)for(let u=x;u<x+W;u++)a[v*w+u]=c;};
 const p=(q,c)=>{for(let y=Math.min(...q.map(p=>p[1]));y<Math.max(...q.map(p=>p[1]));y++){const xs=[];for(let i=0,j=q.length-1;i<q.length;j=i++){const A=q[j],B=q[i];if((A[1]>y+.5)!==(B[1]>y+.5))xs.push(A[0]+(y+.5-A[1])*(B[0]-A[0])/(B[1]-A[1]));}xs.sort((a,b)=>a-b);for(let i=0;i+1<xs.length;i+=2){const l=Math.ceil(xs[i]-.5),rr=Math.ceil(xs[i+1]-.5);if(rr>l)r(l,y,rr-l,1,c);}}};
 draw(r,p);assert(a.includes('#f6edda'));return a.join(',');
}
const shapes=new Set();
for(let d=0;d<8;d++)for(let w=0;w<7;w++)shapes.add(raster(GULL_W,GULL_H,(r,p)=>paintFlightGull(r,p,d,w)));
assert(shapes.size>=44);
for(let d=0;d<2;d++)for(let m=0;m<4;m++)raster(GULL_REST_W,GULL_REST_H,(r,p)=>paintRestGull(r,p,d,m));
let sprites=0,draws=0;const art=createGullArt((w,h,fn)=>{sprites++;return {w,h}},(g,s,x,y)=>{assert([x,y].every(Number.isFinite));draws++;});
assert.equal(sprites,64);
const g={globalAlpha:.8,fillRect(x,y,w,h){assert([x,y,w,h].every(Number.isInteger)&&w>0&&h>0);}};
for(const b of plan.all)for(let t=0;t<b.period;t+=311){
 const p=coastalGullPose(b,t-b.seed*17);art.draw(g,20,30,p,{night:0,weather:{storm:.6}});paintGullSplash(g,20,30,p,{night:0});assert.equal(g.globalAlpha,.8);
}
const before=draws;art.draw(g,0,0,coastalGullPose(plan.all[0],0),{night:1});assert.equal(draws,before);
console.log('Gulls: '+JSON.stringify(count)+'; '+shapes.size+' flight silhouettes; '+sprites+' cached atlas sprites; '+draws+' single-blit poses; no warm terrain reads.');
