import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {CENTRAL_ISLANDS,centralCell} from '../web/central-islands.js';
import {createSchoolArt,paintSchoolGround,paintSchoolHouse,paintSchoolTree} from '../web/school-art.js';
import {paintOceanRock,paintReef,offshoreBird,reefCell} from '../web/ocean-art.js';
import {edgeField} from '../web/landform-art.js';
import {NPCS} from '../web/masters.js';
import {oceanRock} from '../web/world-layout.js';
import rocks from '../web/ocean-rocks.json' with {type:'json'};
import {actorBounds,arrangePlayers} from '../web/visibility.js';
const rows=readFileSync(new URL('../terrain.txt',import.meta.url),'utf8').trim().split(/\r?\n/).slice(2);
// Measure the actual baked silhouettes, not just the number of sprite slots.
function silhouette(t,job,master=null){
 const cells=new Uint8Array(32*48);
 function r(x,y,w,h){assert([x,y,w,h].every(Number.isInteger));assert(x>=0&&y>=0&&w>0&&h>0&&x+w<=32&&y+h<=48,'Building escaped atlas slot');for(let v=y;v<y+h;v++)for(let u=x;u<x+w;u++)cells[v*32+u]=1;}
 function poly(points){const lo=Math.min(...points.map(p=>p[1])),hi=Math.max(...points.map(p=>p[1]));for(let y=lo;y<hi;y++){const xs=[];for(let i=0,j=points.length-1;i<points.length;j=i++){const [a,b]=points[j],[d,e]=points[i];if((b>y+.5)!==(e>y+.5))xs.push(a+(y+.5-b)*(d-a)/(e-b));}xs.sort((a,b)=>a-b);for(let i=0;i+1<xs.length;i+=2){const a=Math.ceil(xs[i]-.5),b=Math.ceil(xs[i+1]-.5);if(b>a)r(a,y,b-a,1);}}}
 paintSchoolHouse(r,poly,t,job,master);
 assert(cells[42*32+16]&&cells[43*32+16],'Common entrance contact point');
 if(!master&&(job===0||job>=4))assert(cells.slice(0,8*32).some(Boolean),'Main roof should reach the upper tier');
 return [...cells].join('');
}
for(const i of CENTRAL_ISLANDS){
 const variants=Array.from({length:9},(_,job)=>silhouette(i.theme,job));
 for(const m of NPCS.filter(m=>m.island===i.id))variants.push(silhouette(i.theme,0,m));
 assert.equal(new Set(variants).size,variants.length,'Each role and named residence must have its own silhouette');
}
// Different leaf masses and trunk forms, not merely shifted palette colors.
for(const i of CENTRAL_ISLANDS){
 const profiles=new Set();
 for(let v=0;v<3;v++){
  const strokes=[];
  paintSchoolTree((...a)=>strokes.push(a.slice(0,4)),(q)=>strokes.push(q),i.theme,v);
  profiles.add(JSON.stringify(strokes));
 }
 assert.equal(profiles.size,3);
}
let canvases=0,writes=0,blits=0;
globalThis.document={createElement:()=>{canvases++;return {getContext(){const c=this;return {fillRect(x,y,w,h){assert([x,y,w,h].every(Number.isFinite));assert(x>=0&&y>=0&&w>=0&&h>=0&&x+w<=c.width&&y+h<=c.height);writes++;}}}}}};
const art=createSchoolArt();
const ctx={globalAlpha:1,fillRect(...args){assert(args.every(Number.isFinite));writes++},drawImage(c,x,y,w,h,...d){assert(x>=0&&y>=0&&w>0&&h>0&&x+w<=c.width&&y+h<=c.height);assert(d.every(Number.isFinite));blits++}};
const kinds=new Set();
for(const i of CENTRAL_ISLANDS){
 assert(i.features.length>=20);assert(i.plots.length>=16);assert(i.trees.length>=20);kinds.add(i.plaza);
 for(let j=0;j<9;j++)art.house(ctx,i.theme,j,100,100);
 for(const m of NPCS.filter(m=>m.island===i.id))art.house(ctx,i.theme,0,100,100,m);
 for(let v=0;v<3;v++)art.tree(ctx,i.theme,100,100,v,38,54);
 for(const [x,y,k] of i.features){const wx=i.cx+x,wy=i.cy+y;assert.equal(rows[wy][wx],'1');assert.equal(centralCell(wx,wy).feature,k);if(k!=='pond')art.feature(ctx,i.theme,k,100,100);paintSchoolGround(ctx,0,0,wx,wy,centralCell(wx,wy),123);}
 for(let x=-3;x<=3;x++)for(let y=-3;y<=3;y++)paintSchoolGround(ctx,0,0,i.cx+x,i.cy+y,centralCell(i.cx+x,i.cy+y),13);
}
assert.equal(kinds.size,4);
// Shared interior edges cannot create individual tile outlines.
const occupied=(x,y)=>x>=0&&x<3&&y>=0&&y<3;
const left=edgeField(0,1,occupied),right=edgeField(1,1,occupied);
assert(left(31,16).d>30);assert(right(1,16).d>30);assert(Math.abs(left(31,16).d-right(1,16).d)<=2);
assert(left(1,16).d<=1);
assert.equal(new Set(rocks.map(([x,y])=>y*400+x)).size,rocks.length);
for(const [x,y] of rocks){assert(oceanRock(x,y));assert.equal(rows[y][x],'1');paintOceanRock(ctx,0,0,x,y,42);}
for(let x=0;x<100;x++)for(let y=0;y<100;y++)if(reefCell(x,y))paintReef(ctx,0,0,x,y,88);
for(let d=0;d<4;d++)art.ocean.ferry(ctx,200,200,d,300,true,true);
for(let t=0;t<3000;t+=100){const b=offshoreBird(t,5000,5000);assert(Number.isFinite(b.wx)&&Number.isFinite(b.wy)&&b.frame>=0&&b.frame<8);art.ocean.sky(ctx,t,5000,5000,-6200,-6200,384,256,0,false);art.ocean.sky(ctx,t,5000,5000,-6200,-6200,384,256,0,true);}
assert.equal(canvases,1);assert(writes>10000&&blits>=100);
const ship=actorBounds(100,100,1,false,true);assert(ship.right-ship.left>=112);
const layout=arrangePlayers([{id:2,x:100,y:100,layer:1,flags:17}],{id:1,x:100,y:100,layer:1,flags:17});
assert(layout.display.length===1);assert(Math.abs(layout.display[0].dx)>=72||Math.abs(layout.display[0].dy)>=32);
console.log('Four school environments, '+rocks.length+' solid ocean rock cells, shared environment atlas, four ferry orientations and sky motion passed.');
