import assert from 'node:assert/strict';
import {TRIALS,trialFor,validTitles,earnedTitles,validTrialBoard,trialView,createLegendaryUI,crownView,CROWN} from '../web/legendary-ui.js';
import species from '../web/species.json' with {type:'json'};
import skills from '../web/skills.json' with {type:'json'};
import quests from '../web/quests.json' with {type:'json'};
const board=(guest,request,state)=>({guest,request,state});
assert.equal(TRIALS.length,4);assert.equal(new Set(TRIALS.map(t=>t.title)).size,4);
assert.deepEqual(earnedTitles(0),[]);assert.equal(earnedTitles(15).length,4);
assert(validTitles(255));assert.equal(earnedTitles(255).length,8);assert.equal(earnedTitles(17).length,2);assert(!validTitles(256));assert(!validTitles(-1));assert(!validTrialBoard(board(4,0,1)));assert(!validTrialBoard(board(5,1,10)));
for(const t of TRIALS){
 const fish=species.find(s=>s.id===t.secret),boss=species.find(s=>s.id===t.boss),skill=skills.find(s=>s.id===t.skill),q=quests.find(q=>q.id===t.prerequisite);
 assert(fish.secret&&fish.region===t.region&&t.weight>=fish.min&&t.weight<=fish.max);
 assert.equal(boss.region,t.region);assert.equal(q.giver,t.guest);assert(skill&&skill.rank<=t.rank);
 for(let state=0;state<=9;state++){
  const b=board(t.guest,1,state),v=trialView(t,b);assert(validTrialBoard(b));
  assert.equal(v.ready,[1,4,5,8].includes(state));assert.equal(v.visible,state!==0);
  if(state===0){assert(!v.reward);assert(!v.objective1);assert.notEqual(v.title,t.name);}
  else if(state<5){assert(v.objective1.includes(fish.name)&&v.objective2.includes(boss.name)&&v.reward.includes(t.title));}
  else{assert(v.objective1.includes(species.find(s=>s.id===t.giant).name)&&v.objective2.includes(boss.name)&&v.reward.includes(t.expedition_title));assert(v.objective2.includes('zero missed checks'));}
 }
}
const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,{});return nodes.get(id);};
let now=0;const actions=[],ui=createLegendaryUI($,(op,args)=>actions.push({op,...args}),()=>now);
ui.open(1);assert.equal(actions.length,0);assert($('legendary-card').hidden);
ui.open(5);assert.deepEqual(actions.at(-1),{op:'legendary_board',guest:5,request:1});
assert(!ui.receive(board(6,1,1)));assert(!ui.receive(board(5,0,1)));assert(ui.receive(board(5,1,0)));assert(!ui.interact());
assert(ui.refresh());assert(ui.receive(board(5,2,1)));assert(ui.interact());assert(!ui.interact());
assert.deepEqual(actions.at(-1),{op:'legendary_trial',guest:5,request:3,state:1,claim:false});
assert(ui.receive(board(5,3,2)));assert(!ui.interact());
assert(ui.refresh());assert(ui.receive(board(5,4,3)));assert(!ui.interact());
assert(ui.refresh());assert(ui.receive(board(5,5,4)));assert(ui.interact());
assert.deepEqual(actions.at(-1),{op:'legendary_trial',guest:5,request:6,state:4,claim:true});
assert(ui.titles(1));assert(ui.receive(board(5,6,5)));assert($('legendary-titles').textContent.includes(TRIALS[0].title));
assert.equal($('legendary-action').textContent,'Accept expedition');assert(ui.interact());
assert.deepEqual(actions.at(-1),{op:'legendary_trial',guest:5,request:7,state:5,claim:false});
assert(ui.receive(board(5,7,6)));assert(!ui.interact());assert(ui.refresh());assert(ui.receive(board(5,8,7)));assert(!ui.interact());
assert(ui.refresh());assert(ui.receive(board(5,9,8)));assert(ui.interact());
assert.deepEqual(actions.at(-1),{op:'legendary_trial',guest:5,request:10,state:8,claim:true});
assert(ui.titles(17));assert(ui.receive(board(5,10,9)));assert(!ui.interact());assert($('legendary-titles').textContent.includes(TRIALS[0].expedition_title));
assert(ui.refresh());now=8001;ui.tick();assert($('legendary-feedback').textContent.includes('No confirmation'));assert(!ui.interact());
ui.close();assert(!ui.receive(board(5,11,9)));assert($('legendary-card').hidden);ui.reset();assert.equal($('legendary-titles').textContent,'None yet');
assert.equal(CROWN.requirements.length,4);
for(let mask=0;mask<=31;mask++){const v=crownView(mask);assert.equal(v.ready,mask===15);assert.equal(v.claimed,!!(mask&16));assert.equal(v.count,[1,2,4,8].filter(bit=>mask&bit).length);}
assert.equal(crownView(32),null);assert.equal(crownView(-1),null);
assert(ui.titles(255,15,7));assert(!ui.claimCrown());assert($('crown-claim').disabled);
assert(ui.titles(255,15,15));assert.equal($('crown-status').textContent,'4 / 4 feats complete');assert(ui.claimCrown());assert(!ui.claimCrown());
assert.deepEqual(actions.at(-1),{op:'crown_claim'});assert(ui.titles(255,15,31));assert(!ui.claimCrown());assert.equal($('crown-title').textContent,CROWN.title);
assert($('crown-claim').disabled);assert(!ui.titles(255,15,32));ui.reset();assert.equal($('crown-status').textContent,'0 / 4 feats complete');
console.log('Four hidden trials, ordered feats, title ledger, crown gates, once-only claim controls and request isolation passed.');
