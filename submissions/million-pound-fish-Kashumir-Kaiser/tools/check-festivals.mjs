import assert from 'node:assert/strict';
import {FESTIVALS,festivalSchedule,validFestivalBoard,activityState,festivalDealState,createFestivalUI} from '../web/festival-ui.js';
import {supplyById} from '../web/supplies-ui.js';
const inv={boat:true,cash:500,kit:[0,[],0,8]},stock={stock:Array(10).fill(0),bait:0,revision:7};
const b=(region,request,tick=0,other={})=>{const s=festivalSchedule(region,tick);return {region,request,window:s.window,active:s.active,standing:3,row:[0,0,0,0],...other};};
assert.equal(FESTIVALS.length,5);
assert.equal(new Set(FESTIVALS.flatMap(c=>c.events.map(e=>e.name))).size,10);
assert(festivalSchedule(0,17999).active);assert(!festivalSchedule(0,18000).active);assert.equal(festivalSchedule(0,24000).window,1);
assert(!festivalSchedule(4,0).active);assert(festivalSchedule(4,4800).active);assert(festivalSchedule(4,0xffffffff));assert.equal(festivalSchedule(5,0),null);
for(const c of FESTIVALS){
 const start=c.region===4?4800:0;
 for(const t of [start,start+24000]){
  const s=festivalSchedule(c.region,t),d=s.event,board=b(c.region,1,t),item=supplyById(d.deal.item);
  assert(s.active);assert(validFestivalBoard(board));assert.equal(item.min_rank,d.deal.rank);
  assert.equal(d.deal.coins,Math.ceil(item.coins*d.deal.quantity*.8));assert.equal(d.deal.quantity,2);
  assert(activityState(board,inv).ready);assert(!activityState(board,{boat:false}).ready);
  assert(!activityState({...board,active:false},inv).ready);assert(!activityState({...board,row:[1,0,0,0]},inv).ready);
  const ready={...board,row:[2,d.goal,0,0]};assert(activityState(ready,inv).claim);assert(activityState({...ready,active:false},inv).ready);
  assert(!activityState({...ready,row:[3,d.goal,0,1]},inv).ready);
  assert(!validFestivalBoard({...ready,row:[2,d.goal-1,0,0]}));assert(!validFestivalBoard({...board,row:[0,1,0,0]}));
  assert(festivalDealState(board,inv,stock).ready);assert(!festivalDealState({...board,active:false},inv,stock).ready);
  assert(!festivalDealState({...board,standing:2},inv,stock).ready);assert(!festivalDealState({...board,row:[0,0,1,0]},inv,stock).ready);
  assert(!festivalDealState(board,{...inv,boat:false},stock).ready);assert(!festivalDealState(board,{...inv,cash:d.deal.coins-1},stock).ready);
  assert(!festivalDealState(board,{...inv,kit:[0,[],0,d.deal.rank-1]},stock).ready);assert(!festivalDealState(board,inv,{...stock,stock:Array(10).fill(98)}).ready);
 }
}
const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,{});return nodes.get(id);};
let now=0;const actions=[],ui=createFestivalUI($,(op,args)=>actions.push({op,...args}),()=>now);
ui.supplies(stock);ui.open(0,inv,0);assert.deepEqual(actions.at(-1),{op:'festival_board',region:0,request:1});
assert(!ui.receive(b(1,1)));assert(!ui.receive(b(0,0)));assert(ui.receive(b(0,1)));
assert(ui.activity());assert(!ui.activity());assert.deepEqual(actions.at(-1),{op:'festival_activity',region:0,request:2,window:0,claim:false});
assert(ui.receive(b(0,2,0,{row:[1,0,0,0]})));assert(!ui.activity());
assert(ui.buy());assert(!ui.buy());assert.deepEqual(actions.at(-1),{op:'festival_deal',region:0,request:3,window:0,revision:7});
assert(ui.supplies({...stock,revision:8}));assert(!ui.supplies(stock));
assert(ui.receive(b(0,3,0,{row:[1,0,1,0]})));assert(!ui.buy());
ui.tick(18000);assert.deepEqual(actions.at(-1),{op:'festival_board',region:0,request:4});
assert(ui.receive(b(0,4,18000,{row:[2,450,1,0]})));assert(ui.activity());assert.deepEqual(actions.at(-1),{op:'festival_activity',region:0,request:5,window:0,claim:true});
assert(ui.receive(b(0,5,18000,{row:[3,450,1,1]})));assert(!ui.activity());assert(!ui.buy());
ui.tick(24000);assert.deepEqual(actions.at(-1),{op:'festival_board',region:0,request:6});
now=8001;ui.tick(24000);assert($('festival-feedback').textContent.includes('No confirmation'));assert(!ui.activity());assert.equal(actions.length,6);
ui.close();ui.tick(48000);assert.equal(actions.length,6);assert(!ui.receive(b(0,6,24000)));
console.log('Ten festival themes, staggered clocks, grace period, discounted stock gates and stale transactions passed.');
