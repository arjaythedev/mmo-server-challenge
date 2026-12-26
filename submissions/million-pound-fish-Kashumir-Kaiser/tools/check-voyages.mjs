import assert from 'node:assert/strict';
import {VOYAGE_RULES as rules,voyageWindows,voyageGoals,validVoyageBoard,createVoyageUI} from '../web/voyage-ui.js';
const day=rules.day_ticks,week=rules.week_ticks;
assert.deepEqual(voyageWindows(0),[0,0]);assert.deepEqual(voyageWindows(day),[1,0]);assert.deepEqual(voyageWindows(week),[7,1]);
for(let i=0;i<9;i++){const g=voyageGoals(i*week);assert.equal(g[3].species,[18,19,20,21,50,51,52,53,17][i]);}
for(let i=0;i<6;i++)assert.notEqual(voyageGoals(i*day)[1].description,voyageGoals((i+1)*day)[1].description);
const board=(request,tick=0,rows=[[6,false],[3,false],[12,false],[1,false]],licensed=true)=>({type:'voyage_board',request,tick,rows,licensed});
assert(validVoyageBoard(board(1)));assert(!validVoyageBoard(board(1,0,[[7,false],[3,false],[12,false],[1,false]])));assert(!validVoyageBoard(board(1,0,[[0,true],[3,false],[12,false],[1,false]])));assert(!validVoyageBoard({...board(1),licensed:1}));
const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,{});return nodes.get(id);};
let now=0,licensed=true;const actions=[],ui=createVoyageUI($,(op,args)=>actions.push({op,...args}),()=>licensed,()=>now);
ui.open(0);assert.deepEqual(actions.at(-1),{op:'voyage_board',request:1});
assert(!ui.receive(board(0)));assert(ui.receive(board(1)));assert.equal($('voyage-progress-2').textContent,'12 / 12 · Ready');
assert(ui.claim(0));assert(!ui.claim(0));assert.deepEqual(actions.at(-1),{op:'voyage_claim',slot:0,window:0,request:2});
assert(ui.receive(board(2,0,[[6,true],[3,false],[12,false],[1,false]])));assert(!ui.claim(0));
licensed=false;ui.tick(20);assert($('voyage-claim-1').disabled);assert(!ui.claim(1));licensed=true;
ui.tick(day);assert.deepEqual(actions.at(-1),{op:'voyage_board',request:3});assert(ui.receive(board(3,day,[[0,false],[0,false],[12,false],[1,false]])));assert(!ui.claim(0));assert(ui.claim(3));
assert.deepEqual(actions.at(-1),{op:'voyage_claim',slot:3,window:0,request:4});
now=9000;ui.tick(day,now);assert($('voyage-feedback').textContent.includes('No confirmation'));assert(!ui.claim(3));assert(ui.refresh());ui.close();assert(!ui.receive(board(5,day)));assert(!ui.claim(0));
console.log('Voyage windows, nine bounty rotations, six habitats, validated progress, claims, expiry and stale replies passed.');
