import assert from 'node:assert/strict';
import {CHAPTERS,COMMISSIONS,associationWindow,associationTitle,rivalFor,rivalState,validAssociation,joinState,commissionState,packState,createAssociationUI} from '../web/association-ui.js';
import {supplyById} from '../web/supplies-ui.js';
const inv={boat:true,kit:[0,[],0,8]},stock={stock:Array(10).fill(0),bait:0,revision:20};
const board=(region,request,window=0,row=[1,40,10,3,2,0])=>({region,request,window,standing:[3,3,3,3,3],rows:Array.from({length:5},(_,i)=>i===region?[...row]:[0,0,0,0,0,0]),rival:[0,0,rivalFor(region,window)?.weight??0,0]});
assert.equal(CHAPTERS.length,5);assert.deepEqual([0,6,18,40].map(associationTitle),['Member','Proven Angler','Senior Angler','Association Elder']);
assert.deepEqual([0,11999,12000,24000].map(associationWindow),[0,0,1,2]);
for(const c of CHAPTERS){
 const b=board(c.region,1),empty=board(c.region,1,0,[0,0,0,0,0,0]);assert(validAssociation(b));assert(validAssociation(empty));
 assert(joinState(empty,inv).ready);assert(!joinState(b,inv).ready);assert(!joinState(empty,{boat:false}).ready);
 assert(!joinState({...empty,standing:[0,0,0,0,0]},inv).ready);
 for(const q of COMMISSIONS){
  assert(commissionState(b,q,inv).ready);assert(!commissionState(empty,q,inv).ready);
  assert(!commissionState(board(c.region,1,0,[1,40,10,3,2,1<<q.id]),q,inv).ready);
  assert(!commissionState(board(c.region,1,0,[1,99,99,3,2,0]),q,inv).ready);
  assert(!commissionState(board(c.region,1,0,[1,40,10,0,0,0]),q,inv).ready);
 }
 for(const p of c.packs){
  const item=supplyById(p.item);assert(item&&!item.spirit_region);assert(packState(b,p,inv,stock).ready);assert(!packState(empty,p,inv,stock).ready);
  assert(!packState(b,p,{...inv,kit:[0,[],0,0]},stock).ready);assert(!packState(b,p,inv,{...stock,stock:Array(10).fill(98)}).ready);
  assert(!packState(board(c.region,1,0,[1,40,0,3,2,0]),p,inv,stock).ready);
  if(p.required)assert(!packState(board(c.region,1,0,[1,5,5,3,2,0]),p,inv,stock).ready);
 }
}
assert(!validAssociation(board(5,1)));assert(!validAssociation(board(0,-1)));assert(!validAssociation(board(0,1,0,[0,40,0,0,0,0])));
assert(!validAssociation(board(0,1,0,[1,2,3,0,0,0])));assert(!validAssociation(board(0,1,0,[1,40,10,4,2,0])));
for(const c of CHAPTERS){
 const b=board(c.region,1),target=b.rival[2];
 assert.notEqual(rivalFor(c.region,0).name,rivalFor(c.region,1).name);
 assert(rivalState(b,inv).ready);assert(!rivalState(board(c.region,1,0,[0,0,0,0,0,0]),inv).ready);
 assert(!rivalState({...b,rival:[1,target,target,0]},inv).ready);
 assert(rivalState({...b,rival:[2,target+1,target,0]},inv).claim);
 assert(!rivalState({...board(c.region,1,0,[1,99,99,3,2,0]),rival:[2,target+1,target,0]},inv).ready);
 assert(!validAssociation({...b,rival:[2,target,target,0]}));assert(!validAssociation({...b,rival:[0,0,target+1,0]}));
}
const node=()=>({children:[],dataset:{},append(...v){this.children.push(...v)},replaceChildren(...v){this.children=v}});
globalThis.document={createElement:node};const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,node());return nodes.get(id);};
let now=0;const actions=[],ui=createAssociationUI($,(op,args)=>actions.push({op,...args}),()=>now);
ui.supplies(stock);ui.open(1,inv,0);assert.deepEqual(actions.at(-1),{op:'association_board',region:1,request:1});
assert(!ui.receive(board(2,1)));assert(!ui.receive(board(1,0)));assert(ui.receive(board(1,1,0,[0,0,0,0,0,0])));
assert(ui.join());assert(!ui.join());assert.deepEqual(actions.at(-1),{op:'join_association',region:1,request:2});
assert(ui.receive(board(1,2)));assert(ui.claim(0));assert(!ui.claim(0));assert.deepEqual(actions.at(-1),{op:'claim_association',kind:0,window:0,region:1,request:3});
assert(ui.receive(board(1,3,0,[1,42,12,0,2,1])));assert(!ui.claim(0));
assert(ui.exchange(1));assert(!ui.exchange(1));assert.deepEqual(actions.at(-1),{op:'exchange_association',pack:1,revision:20,region:1,request:4});
assert(ui.supplies({...stock,revision:21}));assert(!ui.supplies(stock));assert(ui.receive(board(1,4,0,[1,42,10,0,2,1])));
ui.tick(12000);assert.deepEqual(actions.at(-1),{op:'association_board',region:1,request:5});
now=8001;ui.tick(12000);assert($('association-feedback').textContent.includes('No confirmation'));assert(!ui.exchange(1));
ui.close();ui.tick(24000);assert.equal(actions.length,5);assert(!ui.receive(board(1,5,1)));
ui.open(1,inv,12000);
const b=board(1,6,1),target=b.rival[2];assert(ui.receive(b));assert(ui.challenge());assert(!ui.challenge());
assert.deepEqual(actions.at(-1),{op:'rival_challenge',window:1,claim:false,region:1,request:7});
assert(ui.receive({...board(1,7,1),rival:[1,0,target,0]}));assert(!ui.challenge());
assert(ui.refresh());assert(ui.receive({...board(1,8,1),rival:[2,target+1,target,0]}));assert(ui.challenge());
assert.deepEqual(actions.at(-1),{op:'rival_challenge',window:1,claim:true,region:1,request:9});
assert(ui.receive({...board(1,9,1),rival:[3,target+1,target,1]}));assert(!ui.challenge());ui.close();
console.log('Five chapters, commission gates, local rank, supply exchange, rival challenges and stale responses passed.');
