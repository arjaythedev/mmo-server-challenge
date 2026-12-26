import assert from 'node:assert/strict';
import {SPECIES,speciesById} from '../web/fish-visuals.js';
import {COLLECTIONS,trophyTarget,specimenMilestones,validRecords,collectionState,createRecordsUI} from '../web/records-ui.js';
assert.deepEqual(COLLECTIONS.map(c=>c.required),[4,11,11,11,11,9,57]);
for(const s of SPECIES){
 const target=trophyTarget(s);assert(target>0);if(s.min===s.max)assert.equal(target,s.max);
 assert.deepEqual(specimenMilestones([s.id,0,0,1,s.max,0]),[]);
 assert.deepEqual(specimenMilestones([s.id,1,target,0,0,target]),['First specimen','Trophy specimen']);
 assert.equal(specimenMilestones([s.id,10,target,0,0,10*target]).length,4);
}
const sample=(region,request,complete=false,claimed=0)=>{const rows=SPECIES.filter(s=>s.region===region).map(s=>complete?[s.id,1,s.max,0,0,s.max]:[s.id,0,0,0,0,0]);return {type:'atlas_records',region,request,rows,counts:complete?COLLECTIONS.map(c=>c.required):Array(7).fill(0),claimed,summary:complete?[57,1000000,0,0,SPECIES.reduce((n,s)=>n+s.max,0)]:[0,0,0,0,0]};};
for(let region=0;region<6;region++){const s=sample(region,1,true);assert(validRecords(s));assert(validRecords(sample(region,1)));assert(!validRecords({...s,rows:s.rows.slice(1)}));assert(!validRecords({...s,claimed:128}));assert(!validRecords({...s,counts:[0,0,0,0,0,0,1]}));}
assert(!validRecords(sample(0,1,false,1)));
for(const c of COLLECTIONS){const s=sample(0,1,true);assert(collectionState(s,c).ready);assert(!collectionState(s,c,false).ready);assert(!collectionState({...s,claimed:1<<c.id},c).ready);}
const node=()=>({children:[],dataset:{},append(...v){this.children.push(...v)},replaceChildren(...v){this.children=v}});
globalThis.document={createElement:node};const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,node());return nodes.get(id);};
let now=0,allowed=true;const actions=[],ui=createRecordsUI($,(op,args)=>actions.push({op,...args}),()=>allowed,()=>now);
ui.reset();ui.open();assert.deepEqual(actions.at(-1),{op:'atlas_records',region:0,request:1});
$('record-habitat').value='5';$('record-habitat').onchange();assert(!ui.receive(sample(0,1,true)));
assert(ui.receive(sample(5,2,true)));assert.equal($('record-list').children.length,9);
assert(ui.claim(6));assert(!ui.claim(6));assert.deepEqual(actions.at(-1),{op:'claim_collection',collection:6,region:5,request:3});
assert(ui.receive(sample(5,3,true,64)));assert(!ui.claim(6));
allowed=false;ui.tick();assert(!ui.claim(0));allowed=true;ui.tick();assert(ui.claim(0));now=8001;ui.tick();assert($('record-feedback').textContent.includes('No confirmation'));assert(!ui.claim(0));
ui.close();assert(!ui.receive(sample(5,4,true)));ui.refresh();assert.equal(actions.length,4);ui.reset();
console.log('57 exact species milestones, 7 collections, habitat records, claim gating and stale response checks passed.');
