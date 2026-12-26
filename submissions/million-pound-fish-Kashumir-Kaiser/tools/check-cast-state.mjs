import {visualTerrainMask as appearance} from '../web/world-layout.js';
import assert from 'node:assert/strict';
import {castAvailability,createCastRequest,CAST_REPLY_LIMIT} from '../web/cast-state.js';
import {STARTER_TOWN,STARTER_SHORE_FISHING,COAST_ACCESS,coastalFishingAt,starterFishingAt,shoreFishingAt,aimShorePose,cellCenter} from '../web/world-layout.js';
import {readFileSync} from 'node:fs';
import {centralPier,boardingLayer} from '../web/central-islands.js';
// Exact permission on every terrain cell, including all shoreline directions.
const rows=readFileSync(new URL('../terrain.txt',import.meta.url),'utf8').trim().split(/\r?\n/).slice(2).map((row,y)=>Array.from(row,(v,x)=>appearance(parseInt(v,16),x,y).toString(16).toUpperCase()).join(''));
const shore=new Map(STARTER_SHORE_FISHING.map(s=>[s[1]*400+s[0],s])),directions=new Set();
assert.equal(shore.size,STARTER_SHORE_FISHING.length);assert(shore.size>=300);
let prior=-1;
for(const [x,y,u,v] of STARTER_SHORE_FISHING){
 const k=y*400+x;assert(k>prior);prior=k;
 assert.equal(Math.abs(u)+Math.abs(v),1);directions.add(u+','+v);
 assert.equal(parseInt(rows[y][x],16)&3,1);
 for(let i=1;i<=2;i++)assert.equal(rows[y+i*v][x+i*u],'2');
 for(const [dx,dy] of [[.01,.01],[12.5,12.5],[24.99,24.99]]){
  const X=x*25+dx,Y=y*25+dy;assert.equal(castAvailability(X,Y,0),'ready');assert.equal(castAvailability(X,Y,0,true),'moving');
  for(const pose of [{cast:true,extension:1,angle:0},{cast:false,phase:0,extension:1}]){
   const p=aimShorePose(pose,X,Y);const a=Math.floor((X+p.dx/1.28)/25),b=Math.floor((Y+p.dy/1.28)/25);assert.equal(rows[b][a],'2');
  }
 }
}
assert.equal(directions.size,4);
const coastal=new Map(COAST_ACCESS.map(s=>[s[1]*400+s[0],s]));
for(const [x,y,u,v,l] of COAST_ACCESS){
 const m=parseInt(rows[y][x],16),p=cellCenter([x,y]);
 assert.equal(m,1<<l);assert.equal(boardingLayer(m,l),null);
 assert(coastalFishingAt(p.x,p.y,l));
 assert.equal(castAvailability(p.x,p.y,l),'ready');
 const q=aimShorePose({cast:true,extension:1,angle:0},p.x,p.y,l);
 const tx=Math.floor((p.x+q.dx/1.28)/25),ty=Math.floor((p.y+q.dy/1.28)/25);
 const water=parseInt(rows[ty][tx],16);
 assert(water&2);
}
for(let y=0;y<400;y++)for(let x=0;x<400;x++){
 const d=STARTER_TOWN.docks.find(d=>d.fish&&d.row===y&&x>=d.start&&x<=d.end);
 const s=coastal.get(y*400+x),p=cellCenter([x,y]);
 assert.equal(castAvailability(p.x,p.y,0),d||shore.has(y*400+x)||s?.[4]===0?'ready':'location');
 assert.equal(castAvailability(p.x,p.y,3),centralPier(p.x,p.y)||s?.[4]===3?'ready':'location');
}
assert.equal(castAvailability(9712.5,7637.5,0,true),'moving');
assert.equal(castAvailability(5000,5000,1),'ready');
assert.equal(castAvailability(5000,5000,2),'ready');
assert.equal(castAvailability(5000,5000,1,true),'moving');
const cast=createCastRequest();
assert.equal(cast.pending(),false);
assert(cast.begin(0));assert.equal(cast.begin(20),false);
assert.equal(cast.age(760),760);assert.equal(cast.age(2000),2000);assert(cast.pending());
assert.equal(cast.reject('Your creel is empty.'),false);assert(cast.pending());
assert.equal(cast.confirm(true),0);assert.equal(cast.pending(),false);assert.equal(cast.age(2001),null);
cast.begin(100);assert(cast.reject('Stop at a pier or cast from a boat.'));assert(!cast.pending());
cast.begin(100);assert(cast.reject('A line is already in the water here. Select the angler to join.'));assert(!cast.pending());
cast.begin(100);assert(!cast.expire(100+CAST_REPLY_LIMIT-1));assert(cast.expire(100+CAST_REPLY_LIMIT));assert(!cast.pending());
cast.begin(100);assert.equal(cast.confirm(false),null);assert(!cast.pending());
cast.begin(200);cast.clear();assert.equal(cast.age(201),null);
console.log('Cast location parity, duplicate prevention, delayed confirmation, rejection and timeout passed.');
