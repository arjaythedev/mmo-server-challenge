import assert from 'node:assert/strict';
import {LEGACY,validPrestige,legacyState,createPrestigeUI} from '../web/prestige-ui.js';
const board=(request,record=[0,false,0,0,0,0,0,0,0],qualified=true)=>({type:'prestige_board',request,record,qualified,message:null});
assert.equal(LEGACY.length,3);assert(validPrestige(board(1)));assert(!validPrestige(board(1,[0,true,0,0,0,0,0,0,0])));assert(!validPrestige(board(1,[0,false,0,0,0,0,0,1,0])));
for(let i=0;i<3;i++){const t=LEGACY[i];const rec=[i,true,i+1,t.catches,511,t.solo,511,511,15];assert(validPrestige(board(1,rec)));assert(legacyState(board(1,rec)).ready);assert(!legacyState(board(1,rec,false)).ready);rec[5]--;assert(!legacyState(board(1,rec)).ready);}
const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,{});return nodes.get(id);};let now=0;const actions=[],ui=createPrestigeUI($,(op,args)=>actions.push({op,...args}),()=>true,()=>now);
ui.open();assert.deepEqual(actions.at(-1),{op:'prestige_board',request:1});assert(!ui.receive(board(0)));assert(ui.receive(board(1)));assert(ui.action());assert(!ui.action());assert.deepEqual(actions.at(-1),{op:'prestige_start',generation:0,request:2});assert(ui.receive(board(2,[0,true,1,10,3,1,3,1,1])));assert(ui.action());assert.deepEqual(actions.at(-1),{op:'prestige_claim',generation:1,request:3});assert(ui.receive(board(3,[1,false,1,10,3,1,3,1,1])));assert(ui.refresh());now=9000;ui.tick();assert(!ui.action());assert($('legacy-feedback').textContent.includes('No confirmation'));
console.log('Prestige cycles, trophy masks, qualification and stale replies passed.');
