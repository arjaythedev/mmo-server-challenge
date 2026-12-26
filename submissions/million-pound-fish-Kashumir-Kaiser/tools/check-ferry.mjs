import {travelAt} from '../web/grounds.js';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createFerryNavigator,planFerryRoute,ferryDistance} from '../web/ferry-route.js';
import {CENTRAL_ISLANDS,centralPort} from '../web/central-islands.js';
import {STARTER_CAPTAIN} from '../web/world-layout.js';
const rows=readFileSync(new URL('../terrain.txt',import.meta.url),'utf8').trim().split(/\r?\n/).slice(2);
const mask=(x,y)=>parseInt(rows[y]?.[x]??'0',16);
const starts=[{...STARTER_CAPTAIN,layer:0}];
const goals=[starts[0],...CENTRAL_ISLANDS.map(i=>({...centralPort(i),layer:3}))];
const legal=(x,y,layer)=>Boolean(mask(Math.min(399,Math.floor(x/25)),Math.min(399,Math.floor(y/25)))&1);
const f=Math.fround;
function step(state,c){
 if(c.kind==='layer'){assert(legal(state.x,state.y,c.layer));state.layer=c.layer;return;}
 const dx=f(c.dx),dy=f(c.dy),len=f(Math.sqrt(f(f(dx*dx)+f(dy*dy)))),ux=f(dx/len),uy=f(dy/len);
 const x=f(Math.max(0,Math.min(10000,f(state.x+f(5*ux))))),y=f(Math.max(0,Math.min(10000,f(state.y+f(5*uy)))));
 if(legal(x,y,state.layer)){state.x=x;state.y=y;}
 else if(legal(x,state.y,state.layer))state.x=x;
 else if(legal(state.x,y,state.layer))state.y=y;
}
let longest=0,count=0;
function simulate(from,goal){
 const nav=createFerryNavigator(mask,from,goal);assert(nav);
 assert(ferryDistance(nav.route,from)>=Math.hypot(goal.x-from.x,goal.y-from.y));
 const state={...from};let tick;
 for(tick=0;tick<7000;tick++){
  const c=nav.next(state);if(c.kind==='arrived')break;
  assert.notEqual(c.kind,'blocked');
  const before={...state};assert.equal(c.kind,'move');step(state,c);state.layer=travelAt(state.x,state.y);
  assert(legal(state.x,state.y,state.layer));assert(Math.hypot(state.x-before.x,state.y-before.y)<=5.002);
 }
 assert(tick<7000,'Route stalled');assert.equal(state.layer,goal.layer);assert(Math.hypot(state.x-goal.x,state.y-goal.y)<=26);
 count++;longest=Math.max(longest,tick);
}
for(const from of [...starts,...goals.slice(1)])for(const goal of goals)if(from!==goal)simulate(from,goal);
for(const goal of goals){simulate({x:5000,y:4500,layer:1},goal);}
assert.equal(planFerryRoute(mask,{x:1050,y:1050,layer:2},goals[0]),null);
assert(planFerryRoute(mask,{x:5000,y:4500,layer:0},goals[0]));
console.log(count+' physical crossings/resumptions passed; longest '+(longest/20).toFixed(2)+'s simulated, with no network latency.');
