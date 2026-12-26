import assert from 'node:assert/strict';
import {VILLAGES,WINDOW_TICKS,villageWindow,requestedFish,standingTitle,validBoard,offerState,createVillageUI} from '../web/village-services-ui.js';
import {speciesById} from '../web/fish-visuals.js';
assert.equal(VILLAGES.length,5);assert.equal(WINDOW_TICKS,6000);
assert.deepEqual([0,5999,6000,12000].map(villageWindow),[0,0,1,2]);
assert.deepEqual([0,3,8,20,99].map(standingTitle),['Visitor','Trusted','Patron','Honorary resident','Honorary resident']);
const snapshot=(region,request,window=0,standing=[99,99,99,99,99],claimed=0)=>({region,request,window,standing,claimed});
for(const v of VILLAGES){
 assert.equal(v.offers.length,3);
 for(const o of v.offers){
  assert.equal(o.id,v.region*3+o.tier+1);assert.equal(o.required,[0,3,8][o.tier]);assert.equal(o.standing,o.tier+1);
  for(let w=0;w<4;w++){
   const id=requestedFish(v.region,o,w),fish=[100,35,id];
   assert.equal(speciesById(id).region,v.region);assert.notEqual(id,requestedFish(v.region,o,w+1));
   const b=snapshot(v.region,1,w);
   assert(validBoard(b));assert(offerState(b,o,fish,true).ready);assert(!offerState(b,o,fish,false).ready);assert(!offerState(b,o,[100,35,255],true).ready);
   assert(!offerState({...b,claimed:1<<o.tier},o,fish,true).ready);
   if(o.required)assert(!offerState({...b,standing:[0,0,0,0,0]},o,fish,true).ready);
  }
 }
}
assert(!validBoard(snapshot(5,1)));assert(!validBoard(snapshot(0,-1)));assert(!validBoard(snapshot(0,1,0,[100,0,0,0,0])));assert(!validBoard(snapshot(0,1,0,[0,0,0,0,0],8)));
const node=()=>({children:[],dataset:{},style:{},append(...v){this.children.push(...v)},replaceChildren(...v){this.children=v}});
globalThis.document={createElement:node};const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,node());return nodes.get(id);};
let now=0;const requests=[],deliveries=[],ui=createVillageUI($,(op,args)=>requests.push({op,...args}),(offer,window)=>{deliveries.push({offer,window});return true;},()=>now);
ui.open(1,{boat:true},0);assert.deepEqual(requests.at(-1),{op:'village_board',region:1,request:1});
assert(!ui.receive(snapshot(0,1)));assert(!ui.receive(snapshot(1,0)));assert(ui.receive(snapshot(1,1)));
const o=VILLAGES[1].offers[0];ui.selection([300,85,requestedFish(1,o,0)],false);
assert(ui.submit(o.id));assert(!ui.submit(o.id));assert.deepEqual(deliveries,[{offer:4,window:0}]);
ui.notice('Village: Order delivered.');assert.equal(requests.at(-1).request,2);
assert(ui.receive(snapshot(1,2,0,[99,99,99,99,99],1)));assert(!ui.submit(4));
ui.tick(5999);assert.equal(requests.length,2);ui.tick(6000);assert.equal(requests.length,3);
assert(!ui.receive(snapshot(1,2)));assert(ui.receive(snapshot(1,3,1)));
ui.close();ui.tick(12000);assert.equal(requests.length,3);assert(!ui.receive(snapshot(1,3,1)));
console.log('Five village markets, fifteen exact rotating orders, standing gates, request isolation and delivery UI passed.');

ui.open(1,{boat:true,count:1,cash:0},0);
const fillet=[300,85,requestedFish(1,o,0)];
ui.selection(fillet,false);assert.equal($('market-greeting').textContent,VILLAGES[1].inspect);
ui.selection(null,false);assert.equal($('market-greeting').textContent,VILLAGES[1].greeting);
ui.selection(fillet,true);ui.inventory({boat:true,count:0,cash:85});ui.selection(null,false);
assert.equal($('market-greeting').textContent,VILLAGES[1].thanks);
ui.close();
