import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createStarterGuide,starterTargets} from '../web/starter-guide.js';
import {STARTER_TOWN,cellCenter} from '../web/world-layout.js';
const rows=readFileSync(new URL('../terrain.txt',import.meta.url),'utf8').trim().split(/\r?\n/).slice(2);
let reads=0;const mask=(x,y)=>{assert(x>=0&&x<400&&y>=0&&y<400);reads++;return parseInt(rows[y][x],16);};
const guide=createStarterGuide(mask),targets=starterTargets();
assert.equal(reads,0);
let checked=0;
for(const kind of Object.keys(targets)){
 for(let y=0;y<400;y++)for(let x=0;x<400;x++)if(parseInt(rows[y][x],16)&1){
  const p=cellCenter([x,y]),r=guide.route(p.x,p.y,kind);
  assert(r,'Reachable goal required');assert(targets[kind].some(g=>g.x===r.goal.x&&g.y===r.goal.y));
  const X=Math.floor(r.waypoint.x/25),Y=Math.floor(r.waypoint.y/25);
  assert(X===x||Y===y);assert(Math.abs(X-x)+Math.abs(Y-y)<=3);
  for(let v=Math.min(y,Y);v<=Math.max(y,Y);v++)for(let u=Math.min(x,X);u<=Math.max(x,X);u++)assert(parseInt(rows[v][u],16)&1);
  if(r.steps>0){const next=guide.route(r.waypoint.x,r.waypoint.y,kind);assert(next.steps<r.steps);assert.equal(next.goal.x,r.goal.x);assert.equal(next.goal.y,r.goal.y);}
  else assert.equal(r.distance,0);
  checked++;
 }
}
assert.equal(reads,160000,'All route fields share one immutable walkability scan');
for(const s of STARTER_TOWN.settlements){
 const p=cellCenter(s.head);assert.equal(guide.route(p.x,p.y,'head').steps,0);
 for(const c of s.spawns){const p=cellCenter(c);assert(guide.route(p.x,p.y,'head').steps<=8);}
}
assert.equal(guide.route(-1,0,'head'),null);assert.equal(guide.route(NaN,0,'head'),null);assert(guide.route(0,0,'head').steps>0);
console.log('Starter guidance: '+checked+' valid cell/objective pairs, one shared terrain scan.');
