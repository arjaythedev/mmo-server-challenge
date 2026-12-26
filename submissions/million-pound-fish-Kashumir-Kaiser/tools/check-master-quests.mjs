import assert from 'node:assert/strict';
import {MASTERS,GUESTS} from '../web/masters.js';
import {SKILLS} from '../web/skill-catalog.js';
import {QUESTS,questsForMaster,questById,schoolProgress,schoolStatus,schoolAction,schoolMarker,schoolFocus,schoolRequirements,schoolReward,schoolGuide,schoolHint,guestAssignment,schoolReturn,journalInstructor,schoolSummary,questStory,questGiver,visibleQuests,guestSummary,earnedTitle,supplyAvailability,validTideContractRows,mergeQuestSnapshots,tideContractTarget,BASE_QUEST_COUNT,TIDE_CONTRACT_COUNT} from '../web/master-quest-ui.js';
assert.equal(QUESTS.length,48);assert.equal(BASE_QUEST_COUNT,44);assert.equal(TIDE_CONTRACT_COUNT,4);
for(const skill of SKILLS){
  assert.equal(schoolReward(questById(skill.id)).includes(' + '+skill.name),!skill.rank);
  if(skill.rank)assert(!schoolReward(questById(skill.quest)).includes(' + '+skill.name));
}
for(const q of QUESTS.filter(q=>q.manual_reward)){assert(schoolReward(q).includes('Manual: '+q.manual_reward));assert(SKILLS.some(s=>s.lineage&&s.quest===q.id));}
assert.equal(QUESTS.filter(q=>q.manual_reward).length,6);
const snapshot={school_quests:QUESTS.map(q=>[q.prerequisites.length?0:1,0,0,0,0])};
for(const m of MASTERS){
 const qs=questsForMaster(m.id);assert.equal(qs.length,9);assert.equal(qs.filter(q=>q.category==='main').length,5);assert.equal(qs.filter(q=>q.category==='side').length,3);assert.equal(qs.filter(q=>q.category==='commission').length,1);assert.equal(schoolFocus(snapshot,m).id,m.id);
 for(const q of qs){
   assert.equal(questById(q.id),q);assert(q.prerequisites.every(id=>id<q.id&&questById(id)));
   assert(q.objectives.length>=1&&q.objectives.length<=2);assert(schoolRequirements(q));assert(schoolReward(q));assert(q.brief&&q.active&&q.complete);assert.equal(questStory(q,{state:'active'}),q.active);assert.equal(questStory(q,{state:'ready'}),q.complete);
   const row=(s,a=0,b=0,g=0,t=0)=>{snapshot.school_quests[q.id-1]=[s,a,b,g,t];return schoolProgress(snapshot,q,0);};
   assert.equal(schoolStatus(row(0)),'Locked');assert.equal(schoolAction(row(0)),null);
   assert.equal(schoolMarker(row(1)),'!');assert.deepEqual(schoolAction(row(1)),{label:'Accept quest',turn_in:false,cycle:0});
   assert.equal(schoolAction(row(2)),null);
   const a=q.objectives[0].goal,b=q.objectives[1]?.goal??0;
   assert.equal(schoolMarker(row(3,a,b)),'?');assert.equal(schoolAction(row(3,a,b)).turn_in,true);
   const done=row(4,a,b,1,q.repeat_ticks??0);
   assert.equal(schoolAction(done),null);
   if(q.repeat_ticks){assert.equal(done.state,'cooldown');assert.equal(schoolProgress(snapshot,q,1199).state,'cooldown');const next=schoolProgress(snapshot,q,1200);assert.equal(next.state,'available');assert.equal(schoolAction(next).cycle,1);assert(next.counts.every(n=>n===0));}
   assert.equal(row(99),null);assert.equal(row(3,999),null);assert.equal(schoolProgress(null,q),null);
   row(q.prerequisites.length?0:1);
 }
}
console.log('36 quest definitions, prerequisites, multi-objective snapshots, selection, reward cycles and cooldowns passed.');

const state={school_quests:QUESTS.map(q=>[0,0,0,0,0]),count:0};
state.school_quests[0]=[1,0,0,0,0];assert.equal(schoolGuide(state,MASTERS[0]).kind,'master');
state.school_quests[0]=[3,2,0,0,0];assert.equal(schoolGuide(state,MASTERS[0]).kind,'master');
state.school_quests[0]=[4,2,0,1,0];state.school_quests[4]=[2,0,0,0,0];assert.equal(schoolGuide(state,MASTERS[0]).kind,'market');
state.school_quests[4]=[2,1,0,0,0];assert.equal(schoolGuide(state,MASTERS[0]).kind,'pier');
state.school_quests[6]=[2,0,0,0,0];assert.equal(schoolGuide(state,MASTERS[2]).kind,'pier');state.count=1;assert.equal(schoolGuide(state,MASTERS[2]).kind,'market');
state.school_quests[6]=[2,2,0,0,0];assert.equal(schoolGuide(state,MASTERS[2]).kind,'pier');
state.school_quests[6]=[4,2,2,1,0];assert.equal(schoolGuide(state,MASTERS[2]).kind,'ferry');
const sailing={school_quests:QUESTS.map(()=>[0,0,0,0,0]),count:0};
for(const [step,kind] of [[1,null],[2,null],[3,'master'],[4,null]]){
 sailing.school_quests[2]=[step,step===3?3:0,0,0,0];
 assert.equal(schoolReturn(sailing,MASTERS[2])?.kind??null,kind);
}
sailing.school_quests[6]=[2,0,0,0,0];
assert.equal(schoolReturn(sailing,MASTERS[2]),null);
sailing.count=1;
assert.equal(schoolReturn(sailing,MASTERS[2]).kind,'market');
assert.equal(journalInstructor(sailing,MASTERS),2);
sailing.school_quests[0]=[3,2,0,0,0];
assert.equal(journalInstructor(sailing,MASTERS),0);
console.log('Compass selects master, equipment shop, harvest shop, fishing pier and ferry as appropriate.');

for(const m of MASTERS){
 const ss={school_quests:QUESTS.map(q=>[0,0,0,0,0]),boss_permits:0,skill_slots:[],count:0};
 const main=questsForMaster(m.id).filter(q=>q.category==='main');
 assert.deepEqual(main.map(q=>q.chapter),[1,2,3,4,5]);
 for(const q of main.slice(0,3))ss.school_quests[q.id-1]=[4,q.objectives[0].goal,q.objectives[1]?.goal??0,1,0];
 const commission=questsForMaster(m.id).find(q=>q.category==='commission');
 ss.school_quests[commission.id-1]=[1,0,0,0,0];
 ss.school_quests[main[3].id-1]=[1,0,0,0,0];
 assert.equal(schoolFocus(ss,m).id,main[3].id);
 ss.school_quests[main[3].id-1]=[2,0,0,0,0];
 assert(schoolGuide(ss,m).label.startsWith('Equip '));
 ss.skill_slots=[main[3].objectives[0].skill,0,0,0];
 assert.equal(schoolGuide(ss,m).kind,'pier');
 assert.deepEqual(schoolSummary(ss,m),{done:3,total:5,permit:false});
 for(const q of main.slice(3))ss.school_quests[q.id-1]=[4,q.objectives[0].goal,q.objectives[1]?.goal??0,1,0];
 ss.boss_permits=1<<(m.id-1);
 assert.deepEqual(schoolSummary(ss,m),{done:5,total:5,permit:true});
 assert(schoolReward(main[4]).includes('boss permit'));
}
console.log('All four five-chapter stories, side quests, main-story priority, skill guidance and permit indicators passed.');

const guestState={boat:true,cash:200,supply_orders:0,school_quests:QUESTS.map(q=>[0,0,0,0,0])};
for(const g of GUESTS){
 const qs=questsForMaster(g.id);
 assert.equal(qs.length,3);
 assert(qs.every(q=>q.master===g.island&&questGiver(q)===g.id&&!q.permit&&!q.unlock));
 assert.equal(qs.filter(q=>q.category==='side').length,2);
 assert.equal(qs.filter(q=>q.category==='commission').length,1);
 assert(qs.every(q=>q.prerequisites.every(id=>id<q.id)));
 assert.equal(guestSummary(guestState,g).done,0);
}
const hermit=GUESTS[1],hidden=questById(42);
assert.equal(visibleQuests(guestState,hermit.id).length,2);
assert.equal(earnedTitle(guestState),null);
guestState.school_quests[41]=[1,0,0,0,0];assert(visibleQuests(guestState,hermit.id).includes(hidden));
guestState.school_quests[41]=[3,4,1,0,0];assert.equal(schoolFocus(guestState,hermit).id,42);assert.equal(earnedTitle(guestState),null);
guestState.school_quests[41]=[4,4,1,1,0];assert.equal(earnedTitle(guestState),'Four Tides Adept');
assert(!supplyAvailability(guestState).ready);
guestState.school_quests[36]=[4,2,0,1,0];
assert(supplyAvailability(guestState).ready);assert.equal(supplyAvailability(guestState).order,0);
assert(!supplyAvailability(guestState,false).ready);assert(!supplyAvailability(guestState,true,true).ready);assert(!supplyAvailability(guestState,true,false,true).ready);assert(!supplyAvailability({...guestState,cash:84}).ready);
assert.equal(supplyAvailability({...guestState,supply_orders:1}).order,1);
assert(!supplyAvailability({...guestState,supply_orders:0xffffffff}).ready);
console.log('Eight guest story quests, four contract givers, hidden quest reveal, title and replay-safe supply order UI gates passed.');

const base=Array.from({length:44},()=>[0,0,0,0,0]);
const ext=Array.from({length:4},()=>[2,0,0,0,0]);
assert(validTideContractRows(ext));assert(!validTideContractRows(ext.slice(1)));
assert(!validTideContractRows([[2,99,0,0,0],...ext.slice(1)]));
assert(!validTideContractRows([[2,0,0,0x100000000,0],...ext.slice(1)]));
assert.equal(mergeQuestSnapshots(base,null),base);
assert.equal(mergeQuestSnapshots(base,ext).length,48);assert.equal(base.length,44);
const contracts={school_quests:mergeQuestSnapshots(base,ext),count:0};
for(const q of QUESTS.slice(44)){
 const g=GUESTS[q.master-1],p=schoolProgress(contracts,q,0);
 assert.equal(p.state,'active');assert.equal(q.repeat_ticks,3600);assert.equal(q.prerequisites[0],q.id-8);
 assert(q.objectives.every(o=>o.species>=22&&o.species<=33));
 assert.equal(questGiver(q),g.id);
 const target=tideContractTarget(q,p,0);
 assert(target&&target.species.region===q.master&&target.wait>=0);
 assert.equal(guestSummary(contracts,g,0).total,q.master===2?1:2); // hidden story remains locked
 const row=[4,q.objectives[0].goal,q.objectives[1].goal,1,3610];
 contracts.school_quests[q.id-1]=row;
 assert.equal(schoolProgress(contracts,q,3609).state,'cooldown');
 assert.equal(schoolProgress(contracts,q,3610).state,'available');
 assert.deepEqual(schoolAction(schoolProgress(contracts,q,3610)),{label:'Accept quest',turn_in:false,cycle:1});
 assert.equal(guestSummary(contracts,g,3610).done,0);
}
contracts.school_quests[44]=[2,0,0,0,0];
assert.equal(tideContractTarget(questById(45),schoolProgress(contracts,questById(45),0),0).label,'Solar Flare Carp · High tide in 3:00');
assert.equal(tideContractTarget(questById(45),schoolProgress(contracts,questById(45),3600),3600).label,'Solar Flare Carp · High tide now');
assert.equal(schoolGuide(contracts,GUESTS[0],3600).label,'Solar Flare Carp · High tide now');
console.log('Four exact-specimen tide commissions, split snapshot validation, repeat cooldowns, story totals and live tide guidance passed.');

{
 const p={school_quests:[]};
 assert.equal(schoolHint(p,1),'');
 p.school_quests[0]=[2,1,0,0,0];
 assert.match(schoolHint(p,1),/200 lb.*1\/2/);
 p.school_quests[0][0]=3;
 assert.match(schoolHint(p,1),/Report/);
 p.school_quests[0][0]=4;
 p.school_quests[8]=[2,3,0,0,0];
 assert.match(schoolHint(p,1),/Emberfin Carp.*300 lb.*no misses.*0\/1/);
 p.school_quests[8][0]=4;
 p.school_quests[16]=[2,1,0,0,0];
 assert.match(schoolHint(p,1),/Equip/);
 p.skill_slots=[9,0,0,0];
 assert.match(schoolHint(p,1),/1\/3/);
 p.school_quests[16][0]=4;
 p.school_quests[20]=[2,1,2,0,0];
 assert.match(schoolHint(p,1),/Crimson Hornfish.*flawless 250 lb.*2\/4/);
}

// After chapter two, the unaccepted third chapter should not mask a guest trial.
const trial={school_quests:QUESTS.map(()=>[0,0,0,0,0])};
trial.school_quests[8]=[1,0,0,0,0];
trial.school_quests[36]=[2,1,0,0,0];
assert.equal(guestAssignment(trial,1).guest.id,GUESTS[0].id);
assert.match(schoolHint(trial,1),/600 lb.*1\/2/);
trial.school_quests[36]=[3,2,0,0,0];
assert.match(schoolHint(trial,1),/Report to Fishing Emperor He/);
trial.school_quests[0]=[2,1,0,0,0];
assert.equal(guestAssignment(trial,1),null);
assert.match(schoolHint(trial,1),/200 lb/);
