import assert from 'node:assert/strict';
import {createSceneryIndex,visibleScenery,createSceneryQuery,createChunkWindow} from '../web/scenery-index.js';
import {withWaterClip} from '../web/reflection-art.js';

let seed=781;function rng(n){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;}
const items=[];
for(let i=0;i<2000;i++){
 const kind=['lamp','schoolhome','cottage','palm','stall','schooltree'][i%6];
 const x=i%3===0?240+rng(40):rng(12800),y=i%3===0?240+rng(40):rng(12800);
 items.push(kind==='palm'||kind==='schooltree'?{kind,x,y,w:35+rng(40),h:32+rng(60),vegetationId:i}:{kind,x,y});
}
const index=createSceneryIndex(items),query=createSceneryQuery(index);
let frames=0,records=0;
function compare(ox,oy,w,h){
 const x0=Math.max(0,Math.floor(-ox/256)),x1=Math.min(49,Math.floor((w-1-ox)/256));
 const y0=Math.max(0,Math.floor(-oy/256)),y1=Math.min(49,Math.floor((h-1-oy)/256));
 const seen=new Set();
 query.begin(ox,oy,w,h,x0,x1,y0,y1);
 for(let cy=y0;cy<=y1;cy++)for(let cx=x0;cx<=x1;cx++){
  const expected=visibleScenery(index,cx,cy,seen,ox,oy,w,h),got=query.at(cx,cy);
  assert.deepEqual(got,expected);records+=got.length;
 }
 frames++;
}
for(let i=0;i<100;i++){
 const ox=i%2?-rng(12400):-220,oy=i%2?-rng(12400):-230,w=240+rng(900),h=160+rng(600);
 for(let j=0;j<15;j++){const dx=j<4?0:j===14?65:j*4,dy=j<4?0:-j*3;compare(ox+dx,oy+dy,w,h);compare(ox+dx,oy+dy,w,h);}
 if(i%7===0){query.reset();compare(ox,oy,w,h);}
 compare(ox,oy,w+1,h+1);
}
compare(1000,1000,384,256);compare(-20000,-20000,384,256);compare(0,0,384,256);
assert(query.stats().geometryHits>=1000);
assert(query.stats().candidateBuilds<query.stats().geometryBuilds);
// Chunk loader calls are exact on changed rectangles, none on repeats.
let calls=[];const window=createChunkWindow((x,y)=>{calls.push([x,y]);return {x,y};});
let first=window.get(0,2,0,1);
assert.deepEqual(calls,[[0,0],[1,0],[2,0],[0,1],[1,1],[2,1]]);
assert.equal(first.at(2,1),first.rows[5]);
assert.equal(window.get(0,2,0,1),first);assert.equal(calls.length,6);
let next=window.get(1,3,0,1);assert.notEqual(next,first);assert.equal(calls.length,12);
window.reset();assert.notEqual(window.get(1,3,0,1),next);assert.equal(calls.length,18);
assert.equal(window.get(5,4,0,1).rows.length,0);
// Test the actual clip helper with a recording Path2D implementation.
const previous=globalThis.Path2D;
try{
 let built=0;
 globalThis.Path2D=class {constructor(){built++;this.rects=[];}rect(...v){this.rects.push(v);}};
 const view={chunks:[{x:10,y:20,runs:[0,0,32,64,64,96,128,32]},{x:266,y:20,runs:[0,0,256,256]}]};
 let depth=0,path=[],observed=[];
 const g={save(){depth++;},restore(){depth--;},beginPath(){path=[];},rect(...v){path.push(v);},clip(p){observed.push((p?.rects??path).map(v=>[...v]));}};
 withWaterClip(g,view,()=>assert.equal(depth,1));const expected=observed.pop();
 view.usePath=true;
 for(let i=0;i<20;i++)withWaterClip(g,view,()=>assert.equal(depth,1));
 assert.equal(built,1);assert.equal(depth,0);
 for(const got of observed)assert.deepEqual(got,expected);
 assert.throws(()=>withWaterClip(g,view,()=>{throw Error('draw');}),/draw/);assert.equal(depth,0);
 delete globalThis.Path2D;
 assert(withWaterClip(g,view,()=>{}));assert.deepEqual(observed.at(-1),expected);
}finally{if(previous===undefined)delete globalThis.Path2D;else globalThis.Path2D=previous;}
console.log('Exact viewport, chunk-window and clip geometry parity:',{frames,records,...query.stats()});
