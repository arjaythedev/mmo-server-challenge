import assert from 'node:assert/strict';
import {sequence,needle,quality,MEMORY_HIDE_TICK,MEMORY_INPUT_TICK} from '../web/check.js';
import {checkPresentation,crewRows,resultPresentation,createMemoryGate,createFishingUI,perfectedNames,encounterPresentation} from '../web/fishing-ui.js';
const view=(kind,t,log=[],sent=false,seed=73)=>checkPresentation({kind,seed},t,log,sent,sequence,needle,quality);
for(let seed=0;seed<729;seed++){
  const expected=sequence(seed).map(i=>i+1);
  assert.deepEqual(view(2,19,[],false,seed).pattern,expected);
  for(let t=20;t<26;t++){assert.equal(view(2,t,[],false,seed).state,'blackout');assert.deepEqual(view(2,t,[],false,seed).pattern,[]);}
  assert.equal(view(2,26,[],false,seed).state,'active');
  for(let t=3;t<26;t++){const log=expected.map((v,i)=>[t+i,v-1]);assert.equal(quality(2,seed,log,t+2),0);}
  assert.equal(quality(2,seed,expected.map((v,i)=>[26+i,v-1]),28),136);
  for(const t of [20,21,80,120,121]){const v=view(2,t,[],false,seed);assert.deepEqual(v.pattern,[]);assert.equal(v.next,-1);}
  assert.deepEqual(view(1,3,[],false,seed).pattern,[]);
  assert.equal(view(1,4,[],false,seed).state,'closed');
  assert.equal(quality(1,seed,expected.map((v,i)=>[26+i,v-1]),28),0);
}
assert.equal(view(0,2).state,'ready');assert.equal(view(0,121).state,'closed');
assert.equal(view(0,10,[[10,0]],true,2).state,'hit');
assert.equal(view(0,10,[[10,0]],true,0).state,'hit');
assert.equal(view(0,10,[[10,0]],true,30).state,'miss');
const rows=crewRows([[1,1,4],[2,2,6],[3,3,0]],1,id=>'P'+id);
assert.deepEqual(rows.map(r=>[r.name,r.role,r.share]),[['P2','Helper',.6],['You','Owner',.4],['P3','Intruder',0]]);
assert.equal(crewRows([[1,1,0]],1,()=>'?')[0].share,0);
assert.equal(resultPresentation({type:'payout',winner:1,weight:1000000,score:25,cash:0},1,String).tone,'win');
assert.equal(resultPresentation({type:'payout',winner:2,weight:350,score:25,cash:3},1,String).detail,'2 landed it · 3 coins for you');
assert.equal(resultPresentation({type:'ended',text:'Your line snapped.'},1,String).tone,'loss');
assert.equal(resultPresentation({type:'ended',text:'You left the fight.'},1,String).tone,'neutral');
assert.deepEqual(perfectedNames(0),[]);
assert.deepEqual(perfectedNames(0x80000001),['Iron Mountain Stance','Forbidden Severing of the Firmament']);
console.log('Fishing presentation and perfected reward checks passed.');

assert.equal(MEMORY_HIDE_TICK,20);assert.equal(MEMORY_INPUT_TICK,26);
const gate=createMemoryGate();
gate.reset(1);assert(!gate.frame(1,19,false));
assert(!gate.allows(1,26),'A packet cannot open input before concealment');
assert(!gate.frame(1,26,true),'First concealed frame stays locked');
assert(gate.frame(1,26,true));assert(gate.allows(1,26));assert(!gate.allows(1,121));
assert(!gate.frame(2,30,true),'A different round must start locked');
assert(gate.frame(2,30,true));assert(!gate.frame(2,19,false));
assert(!gate.allows(2,26),'Clock regression relocks the gate');
gate.reset(3);assert(!gate.frame(3,20,true));assert(!gate.frame(3,25,true));assert(gate.frame(3,26,true));
// Actual DOM mutations and input gate, without requiring browser APIs.
const make=()=>({hidden:false,disabled:false,textContent:'',dataset:{},style:{},classList:{toggle(){},remove(){}},children:[],append(){},replaceChildren(){},setAttribute(){},querySelector(){return make();}});
const elements=new Map(),find=id=>{if(!elements.has(id))elements.set(id,make());return elements.get(id);};
find('pads').children=Array.from({length:9},make);
for(const id of ['check-pattern','check-progress','fight-phases'])find(id).children=Array.from({length:id==='fight-phases'?5:3},make);
const viewUI=createFishingUI(find,()=>{});
const fight={kind:2,seed:317,round:100,weight:50,remaining:3,phase:0,members:[]};
const disabled=()=>find('pads').children.every(p=>p.disabled);
const cleared=()=>find('check-pattern').hidden&&find('check-pattern').children.every(p=>p.textContent==='');
viewUI.begin(fight,1,String,true);assert(disabled());assert(cleared());
viewUI.update(fight,19,[],false);assert(disabled());assert(!find('check-pattern').hidden);
assert(!viewUI.memoryInputReady(fight,26),'Tick advanced while old frame was still visible');
viewUI.update(fight,26,[],false);assert(cleared());assert(disabled());assert(!viewUI.memoryInputReady(fight,26));
viewUI.update(fight,26,[],false);assert(cleared());assert(!disabled());assert(viewUI.memoryInputReady(fight,26));
viewUI.begin(fight,1,String,false);assert(viewUI.memoryInputReady(fight,26),'Crew update does not reset current round');
viewUI.update(fight,28,[[26,2],[27,8],[28,3]],true);assert(disabled());assert(!viewUI.memoryInputReady(fight,28));
const next={...fight,round:101};viewUI.begin(next,1,String,true);assert(cleared());assert(disabled());assert(!viewUI.memoryInputReady(next,30));
viewUI.update(next,19,[],false);viewUI.update(next,20,[],false);viewUI.update(next,25,[],false);
assert(cleared());assert(disabled());assert(!viewUI.memoryInputReady(next,25));
viewUI.update(next,26,[],false);assert(viewUI.memoryInputReady(next,26));
viewUI.finish();assert(cleared());assert(disabled());assert(!viewUI.memoryInputReady(next,26));
const retired={...fight,round:102,kind:1};viewUI.begin(retired,1,String,true);viewUI.update(retired,3,[],false);assert(disabled());assert(cleared());assert.equal(find('check').dataset.state,'closed');
const masteryFight={...fight,species:18,weight:10000,mastery_run:[3,true],round:103};
viewUI.begin(masteryFight,1,String,true);assert(!find('mastery-run').hidden);assert(find('mastery-run').textContent.includes('✓ ✓ ○'));
viewUI.begin({...masteryFight,mastery_run:[3,false]},1,String,false);assert(find('mastery-run').textContent.includes('disqualified'));
viewUI.begin({...fight,round:104},1,String,true);assert(find('mastery-run').hidden);
console.log('Memory lock: all 729 patterns, premature inputs, stale-frame race, new rounds, submissions and retired-check rejection passed.');

viewUI.begin({...fight,round:105,species:17,weight:1000000,phase:4},1,String,true);assert.equal(find('fight-phases').dataset.count,'5');assert.equal(find('fight-phases').children[4].textContent,'The Final Cast');
viewUI.begin({...fight,round:106,species:18,weight:10000,phase:2},1,String,true);assert(find('fight-phases').children[3].hidden&&find('fight-phases').children[4].hidden);

// Both status banner and HUD share this model. Every legendary phase must
// display the matching current catalog name, including phase IV and V.
for(const [species,weight,ascended,phases] of [[17,1000000,false,5],[18,10000,false,3],[18,10000,true,3],[19,12000,true,3],[20,15000,true,3],[21,18000,true,3],[50,22000,false,3],[51,36000,false,3],[52,120000,false,3],[53,380000,false,3]]){
 for(let phase=0;phase<phases;phase++){
  const m={...fight,species,weight,ascended,phase,round:200+phase};
  const v=encounterPresentation(m);assert(v.boss);assert.equal(v.stages.length,phases);assert(v.phase);assert(v.activity.startsWith(v.phase.name+' · '+v.title));assert(!v.activity.includes('undefined'));
  viewUI.begin(m,1,String,true);assert.equal(find('fight-title').textContent,v.title);assert.equal(find('fight-boss-rule').textContent,v.phase.description);assert.equal(find('fight-phases').children[phase].textContent,v.phase.name);
 }
}
assert.equal(encounterPresentation({...fight,species:17,weight:1000000,phase:3}).phase.name,'Primordial Frenzy');
assert.equal(encounterPresentation({...fight,species:17,weight:1000000,phase:4}).phase.name,'The Final Cast');
assert(!encounterPresentation({...fight,species:17,weight:1000000,phase:99}).activity.includes('undefined'));
assert(!encounterPresentation({...fight,species:1}).boss);
assert.equal(encounterPresentation({...fight,duel:true,remaining:4}).activity,'Precision duel · Round 1 / 4');
console.log('Unified legendary encounter presentation passed.');
