import assert from 'node:assert/strict';
import {STARTER_ECONOMIES,starterWindow,starterOrder,validStarterBoard,starterState,starterReward,createStarterUI} from '../web/starter-economy-ui.js';
import {starterVillageAt,cellCenter,STARTER_SETTLEMENTS,STARTER_TOWN} from '../web/world-layout.js';
import {speciesById} from '../web/fish-visuals.js';
import {supplyById} from '../web/supplies-ui.js';
const m={boat:true,kit:[0,[],0,8]},stock={stock:Array(10).fill(0),bait:0,revision:7};
const b=(village,request,window=0,row=[0,0,0])=>({village,request,window,row});
assert.equal(STARTER_ECONOMIES.length,3);
assert.deepEqual([0,11999,12000,24000].map(starterWindow),[0,0,1,2]);
for(const v of STARTER_ECONOMIES){
 const s=STARTER_SETTLEMENTS[v.id],p=cellCenter(s.market),h=cellCenter(s.head);
 assert.equal(v.name,s.name);assert.equal(starterVillageAt(p.x,p.y,0),v.id);assert.equal(starterVillageAt(h.x,h.y,0,'head'),v.id);
 assert.equal(starterVillageAt(p.x+40,p.y,0),null);assert.equal(starterVillageAt(p.x,p.y,3),null);
 const intro=v.intro,first=[intro.min_weight,35,intro.species];
 assert(validStarterBoard(b(v.id,1)));assert(starterState(v,b(v.id,1),first,m,stock,true).ready);
 assert(!starterState(v,b(v.id,1),first,{boat:false},stock,true).ready);
 assert(!starterState(v,b(v.id,1),[intro.min_weight-1,35,intro.species],m,stock,true).ready);
 assert(!starterState(v,b(v.id,1,0,[1,0,0]),first,m,stock,true).ready);
 for(let w=0;w<2;w++){
  const d=starterOrder(v,w),f=[d.min_weight,85,d.species],fish=speciesById(d.species),board=b(v.id,1,w,[1,0,0]);
  assert.equal(fish.region,0);assert(d.min_weight>=fish.min&&d.min_weight<=fish.max);
  assert(starterState(v,board,f,m,stock,false).ready);
  assert(!starterState(v,b(v.id,1,w),f,m,stock,false).ready);
  assert(!starterState(v,b(v.id,1,w,[1,1,1]),f,m,stock,false).ready);
  assert(!starterState(v,board,[d.min_weight-1,85,d.species],m,stock,false).ready);
  if(v.id===0)assert(d.bonus>0&&!d.materials&&!d.item);
  if(v.id===1)assert(d.materials>0&&!d.bonus&&!d.item);
  if(v.id===2){assert.equal(supplyById(d.item).min_rank,d.rank);assert.equal(d.quantity,2);assert(!starterState(v,board,f,m,null,false).ready);assert(!starterState(v,board,f,{...m,kit:[0,[],0,d.rank-1]},stock,false).ready);assert(!starterState(v,board,f,m,{...stock,stock:Array(10).fill(98)},false).ready);assert(starterReward(d).includes('instead of coin payment'));}
 }
 assert.notEqual(starterOrder(v,0).species,starterOrder(v,1).species);
}
for(const cell of STARTER_TOWN.extraMarkets){const p=cellCenter(cell);assert.equal(starterVillageAt(p.x,p.y,0),0);}
assert(!validStarterBoard(b(3,1)));assert(!validStarterBoard(b(0,-1)));assert(!validStarterBoard(b(0,1,0,[0,1,1])));assert(!validStarterBoard(b(0,1,0,[1,1,0])));
const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,{});return nodes.get(id);};
let now=0,reloads=0;const actions=[],deliveries=[],ui=createStarterUI($,(op,args)=>actions.push({op,...args}),args=>{deliveries.push(args);return true;},()=>reloads++,()=>now);
ui.supplies(stock);ui.open(null,m,0);assert($('starter-economy').hidden);assert.equal(actions.length,0);
ui.open(2,m,0);assert.deepEqual(actions.at(-1),{op:'starter_board',village:2,request:1});
assert(!ui.receive(b(1,1)));assert(!ui.receive(b(2,0)));assert(ui.receive(b(2,1)));
ui.selection([100,35,1],false);assert(ui.submit(true));assert(!ui.submit(true));
assert.deepEqual(deliveries.at(-1),{village:2,window:0,introduction:true});
ui.notice('Starter market: Introduction completed.');assert(ui.receive(b(2,2,0,[1,0,0])));
assert(ui.submit(false));assert.deepEqual(deliveries.at(-1),{village:2,window:0,introduction:false,supply_revision:7});
assert(ui.supplies({...stock,revision:8}));assert(!ui.supplies(stock));
ui.notice('Starter market: Local order fulfilled.');assert(ui.receive(b(2,3,0,[1,1,1])));assert(!ui.submit(false));
ui.tick(12000);assert.deepEqual(actions.at(-1),{op:'starter_board',village:2,request:4});assert(ui.receive(b(2,4,1,[1,0,1])));
ui.selection([400,100,3],false);assert(ui.submit(false));assert.deepEqual(deliveries.at(-1),{village:2,window:1,introduction:false,supply_revision:8});
now=8001;ui.tick(12000);assert.equal(reloads,1);assert.equal(actions.at(-1).request,5);assert(!ui.submit(false));
ui.close();ui.tick(24000);assert.equal(actions.length,5);assert(!ui.receive(b(2,5,1)));
console.log('Three starter markets, introductions, exact local trades, barter capacity and stale transactions passed.');
