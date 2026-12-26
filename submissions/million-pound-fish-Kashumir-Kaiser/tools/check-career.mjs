import assert from 'node:assert/strict';
import {CAREER,careerTitle,validCareer,careerState,createCareerUI} from '../web/career-ui.js';
assert.equal(CAREER.length,16);assert.equal(new Set(CAREER.map(g=>g.title)).size,16);
for(let i=0;i<CAREER.length;i++){const g=CAREER[i];assert.equal(g.id,i+1);assert.equal(careerTitle(g.id),g.title);}
const sample=(request,claimed=0,active=0,revision=0,progress=CAREER.map(g=>g.goal),licensed=true)=>({type:'career_board',request,claimed,active,revision,progress,licensed});
assert(validCareer(sample(1)));assert(!validCareer(sample(1,0,1)));assert(!validCareer(sample(1,65536)));assert(!validCareer(sample(1,1,17)));assert(!validCareer(sample(1,0,0,0,[0])));assert(!validCareer(sample(1,0,0,0,CAREER.map(g=>g.goal+1))));
assert(validCareer(sample(1,65535,16)));assert(validCareer(sample(1,32768,16,1,CAREER.map(()=>0))));
for(const g of CAREER){assert(careerState(sample(1),g.id).ready);assert(!careerState(sample(1,0,0,0,CAREER.map(()=>0)),g.id).ready);assert(careerState(sample(1,1<<(g.id-1),g.id),g.id).equipped);}
const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,{});return nodes.get(id);};
let now=0,allowed=true;const actions=[],ui=createCareerUI($,(op,args)=>actions.push({op,...args}),()=>allowed,()=>now);
ui.reset();assert($('career-hud-title').hidden);ui.open();assert.deepEqual(actions.at(-1),{op:'career_board',request:1});
assert(!ui.receive(sample(0)));assert(ui.receive(sample(1)));assert.equal($('career-action-1').textContent,'Claim reward');
assert(ui.choose(1));assert(!ui.choose(1));assert.deepEqual(actions.at(-1),{op:'career_claim',achievement:1,request:2});
assert(ui.receive(sample(2,1)));assert.equal($('career-action-1').textContent,'Equip title');
assert(ui.choose(1));assert.deepEqual(actions.at(-1),{op:'career_equip',title:1,revision:0,request:3});
assert(ui.receive(sample(3,1,1,1)));assert.equal($('career-hud-title').textContent,CAREER[0].title);assert(!ui.choose(1));
allowed=false;ui.tick();assert($('career-clear').disabled);assert(!ui.choose(0));allowed=true;
assert(ui.choose(0));assert.deepEqual(actions.at(-1),{op:'career_equip',title:0,revision:1,request:4});
assert(ui.receive(sample(4,1,0,2)));assert($('career-hud-title').hidden);
assert(ui.refresh());now=9000;ui.tick(now);assert($('career-feedback').textContent.includes('No confirmation'));assert(!ui.choose(2));ui.close();assert(!ui.receive(sample(5)));assert(ui.setTitle(1));assert(!ui.setTitle(17));ui.reset();assert($('career-hud-title').hidden);
console.log('Career catalog, all 16 claims, title equip/clear, stale replies and timeout handling passed.');
