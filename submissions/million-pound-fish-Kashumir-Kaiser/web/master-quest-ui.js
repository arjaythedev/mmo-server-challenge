import {GUESTS} from './masters.js';
import {progressionReady} from './progression-gate.js';
// Compact authoritative quest snapshots. Data definitions are shared with Rust.
import data from './quests.json' with {type:'json'};
import {skillById} from './skill-catalog.js';
import {PART_NAMES,speciesById} from './fish-visuals.js';
import {TIDE_NAMES,TIDE_TICKS,tideView,tideTime} from './ecology-ui.js';
import {fittingById,fittingState} from './equipment-ui.js';
export const QUESTS=data;
export const BASE_QUEST_COUNT=44;
export const TIDE_CONTRACT_COUNT=QUESTS.length-BASE_QUEST_COUNT;
// The extension is received before inventory on the reliable lane. Reject malformed or
// stale-shaped rows; never change the established quest indexes.
export function validTideContractRows(rows){
  return Array.isArray(rows)&&rows.length===TIDE_CONTRACT_COUNT&&rows.every((p,i)=>{
    const q=QUESTS[BASE_QUEST_COUNT+i];
    return Array.isArray(p)&&p.length===5&&p.every(n=>Number.isInteger(n)&&n>=0&&n<=0xffffffff)&&p[0]<=4&&p[1]<=q.objectives[0].goal&&p[2]<=(q.objectives[1]?.goal??0);
  });
}
export function mergeQuestSnapshots(base,rows){
  return Array.isArray(base)&&base.length===BASE_QUEST_COUNT&&validTideContractRows(rows)?base.concat(rows):base;
}
export const QUEST_CATEGORIES=['main','side','commission'];
export const categoryName=c=>({main:'Main story',side:'Side quests',commission:'Repeatable commission'})[c]??'Training';
const categoryRank=q=>QUEST_CATEGORIES.indexOf(q.category);
export const questGiver=q=>q.giver??q.master;
const byMaster=Array.from({length:9},(_,id)=>QUESTS.filter(q=>questGiver(q)===id).sort((a,b)=>categoryRank(a)-categoryRank(b)||a.chapter-b.chapter||a.id-b.id));
export const questsForMaster=id=>byMaster[id]??[];
export const questById=id=>QUESTS[id-1]?.id===id?QUESTS[id-1]:null;
export function schoolProgress(inventory,q,tick=0){
  const p=inventory?.school_quests?.[q.id-1];
  if(!Array.isArray(p)||p.length!==5||!p.every(Number.isInteger)||p.some(n=>n<0)||p[0]>4)return null;
  if(p[1]>q.objectives[0].goal||p[2]>(q.objectives[1]?.goal??0))return null;
  let state=['locked','available','active','ready','complete'][p[0]];
  if(state==='complete'&&q.repeat_ticks)state=tick>=p[4]?'available':'cooldown';
  const counts=q.objectives.map((_,i)=>state==='available'?0:p[i+1]);
  return {state,counts,cycle:p[3],availableAt:p[4]};
}
export function schoolStatus(p,tick=0){
  return p?.state==='locked'?'Locked':p?.state==='available'?'Available':p?.state==='active'?'In progress':p?.state==='ready'?'Ready to report':p?.state==='complete'?'Completed':p?.state==='cooldown'?'Cooldown · '+Math.max(0,Math.ceil((p.availableAt-tick)/20))+'s':'Waiting for server';
}
export function schoolMarker(p){return p?.state==='available'?'!':p?.state==='ready'?'?':'';}
export function schoolAction(p){return p?.state==='available'?{label:'Accept quest',turn_in:false,cycle:p.cycle}:p?.state==='ready'?{label:'Report success & claim reward',turn_in:true,cycle:p.cycle}:null;}
export const questVisible=(inventory,q,tick=0)=>!q.secret||['available','active','ready','complete','cooldown'].includes(schoolProgress(inventory,q,tick)?.state);
export function visibleQuests(inventory,id,tick=0){return questsForMaster(id).filter(q=>questVisible(inventory,q,tick));}
export function schoolFocus(inventory,master,tick=0){
  const qs=visibleQuests(inventory,master.id,tick);
  let best=null,bestRank=Infinity;
  for(const q of qs){
    const p=schoolProgress(inventory,q,tick),c=categoryRank(q);
    // Report finished tasks first, then advance the story before optional jobs.
    const rank=p?.state==='ready'?0:p?.state==='active'?1+c*2:p?.state==='available'?2+c*2:({cooldown:7,complete:8,locked:9})[p?.state]??10;
    if(rank<bestRank){best=q;bestRank=rank;}
  }
  return best;
}
export function journalInstructor(inventory,instructors,tick=0){
  // Restore the most useful school on reconnect, even when later chapters
  // are available. An unaccepted first chapter is a poor progress summary.
  const states=instructors.map(m=>visibleQuests(inventory,m.id,tick).map(q=>schoolProgress(inventory,q,tick)?.state));
  for(const state of ['ready','active','complete','cooldown']){
    const index=states.findIndex(list=>list.includes(state));
    if(index!==-1)return index;
  }
  return 0;
}
export function schoolRequirements(q){
  const parts=q.prerequisites.map(id=>questById(id)?.title).filter(Boolean);
  if(q.min_blank)parts.push('Rod blank level '+(q.min_blank+1));
  if(q.min_line)parts.push('Fishing line level '+(q.min_line+1));
  return parts.length?'Requires · '+parts.join(' · '):'Requires · First-catch tutorial';
}
export function schoolReward(q){
  const candidate=skillById(q.id);
  const skill=candidate?.quest===q.id&&!candidate.rank?candidate:null;
  return 'Reward · '+q.coins+' coins + '+q.materials+' materials'+(q.parts?' + '+q.parts+' '+PART_NAMES[q.master-1]:'')+(skill?' + '+skill.name:'')+(q.manual_reward?' + Manual: '+q.manual_reward:'')+(q.unlock?' + school training seal':'')+(q.permit?' + permanent regional boss permit':'')+(q.title_reward?' + title: '+q.title_reward:'');
}

export function questStory(q,p){
  if(p?.state==='ready'||p?.state==='complete'||p?.state==='cooldown')return q.complete;
  return p?.state==='active'?q.active:q.brief;
}
export function schoolSummary(inventory,master,tick=0){
  const main=questsForMaster(master.id).filter(q=>q.category==='main');
  const done=main.filter(q=>schoolProgress(inventory,q,tick)?.state==='complete').length;
  return {done,total:main.length,permit:Boolean((inventory?.boss_permits??0)&(1<<(master.id-1)))};
}
export function guestSummary(inventory,guest,tick=0){
  const qs=visibleQuests(inventory,guest.id,tick).filter(q=>!q.repeat_ticks);return {done:qs.filter(q=>schoolProgress(inventory,q,tick)?.state==='complete').length,total:qs.length};
}
export function earnedTitle(inventory){return QUESTS.find(q=>q.title_reward&&schoolProgress(inventory,q)?.state==='complete')?.title_reward??null;}
export function supplyAvailability(inventory,near=true,fishing=false,pending=false){
  if(!progressionReady(inventory)||schoolProgress(inventory,questById(37))?.state!=='complete')return {ready:false,reason:'Complete Mountain Road Trial to unlock stock.'};
  if(!near||fishing)return {ready:false,reason:'Stand beside Fishing Emperor He outside fishing encounters.'};
  if(pending)return {ready:false,reason:'Awaiting server confirmation…'};
  if(!Number.isInteger(inventory.supply_orders)||inventory.supply_orders<0||inventory.supply_orders>=0xffffffff)return {ready:false,reason:'Stock unavailable.'};
  if(inventory.cash<85)return {ready:false,reason:'You need 85 coins.'};
  return {ready:true,reason:'2 materials + 2 Dragon scales · 85 coins',order:inventory.supply_orders};
}
// Choose the soonest eligible tide among unfinished exact-specimen objectives.
export function tideContractTarget(q,p,tick){
  if(q?.id<=BASE_QUEST_COUNT||!p||p.state!=='active')return null;
  const choices=q.objectives.flatMap((o,i)=>{
    if(p.counts[i]>=o.goal)return [];
    const species=speciesById(o.species);
    if(!species?.parent)return [];
    const tide=tideView(tick,species.region);if(!tide)return [];
    const phases=(species.tide-tide.phase+TIDE_NAMES.length)%TIDE_NAMES.length;
    const wait=phases?tide.seconds+(phases-1)*TIDE_TICKS/20:0;
    return [{species,wait,label:species.name+' · '+TIDE_NAMES[species.tide]+(wait?' in '+tideTime(wait):' now')}];
  });
  return choices.sort((a,b)=>a.wait-b.wait)[0]??null;
}
// Keep the way home visible after a catch in school waters. Sailing past
// an island with unaccepted work should leave the voyage compass alone.
export function schoolReturn(inventory,master,tick=0){
  const q=schoolFocus(inventory,master,tick),p=q&&schoolProgress(inventory,q,tick);
  if(p?.state!=='ready'&&p?.state!=='active')return null;
  const guide=schoolGuide(inventory,master,tick);
  return guide.kind==='master'||guide.kind==='market'?guide:null;
}
export function schoolGuide(inventory,master,tick=0){
  const q=schoolFocus(inventory,master,tick),p=q&&schoolProgress(inventory,q,tick);
  if(!p||p.state==='ready'||p.state==='available')return {kind:'master',label:master.name+(p?.state==='ready'?' · Report success':' · Training')};
  if(p.state==='active'){
    // Prioritize equipment upgrades, then a harvest if a fish is in the creel.
    // An empty creel needs a fishing trip, not a visit to the empty market.
    const incomplete=q.objectives.filter((o,i)=>p.counts[i]<o.goal);
    if(incomplete.some(o=>o.kind==='equipment'))return {kind:'market',label:master.name+' · Upgrade equipment'};
    const fitting=incomplete.find(o=>o.kind==='fitting');
    if(fitting){
      const def=fittingById(fitting.fitting),s=fittingState(inventory,def,master.island??master.id);
      return s.blueprint&&(s.canForge||(inventory?.count??0)>0)?{kind:'market',label:master.name+' · Forge '+def.name}:{kind:'pier',label:master.name+' · Collect '+(s.blueprint?def.part_name:'rare blueprint')};
    }
    const technique=incomplete.find(o=>o.kind==='technique');
    if(technique&&!inventory?.skill_slots?.includes(technique.skill))return {kind:'pier',label:'Equip '+skillById(technique.skill).short+' · K'};
    if(incomplete.some(o=>o.kind==='harvest')&&(inventory?.count??0)>0)return {kind:'market',label:master.name+' · Harvest catches'};
    const tide=tideContractTarget(q,p,tick);
    return {kind:'pier',label:tide?.label??master.name+' · Fishing trial'};
  }
  return {kind:'ferry',label:'Ferry landing'};
}

// Keep accepted guest work ahead of a lesson the player has not taken.
// A lesson already underway stays in focus until it has been handed in.
export function guestAssignment(inventory,id,tick=0){
  const rows=inventory?.school_quests;
  if(!rows||questsForMaster(id).some(q=>q.category==='main'&&[2,3].includes(rows[q.id-1]?.[0])))return null;
  const guest=GUESTS.find(g=>g.island===id);
  if(!guest||!questsForMaster(guest.id).some(q=>[2,3].includes(rows[q.id-1]?.[0])))return null;
  const q=schoolFocus(inventory,guest,tick),p=q&&schoolProgress(inventory,q,tick);
  return p&&['active','ready'].includes(p.state)?{guest,q,p}:null;
}

// Keep school objectives visible out on the fishing grounds as well as on land.
export function schoolHint(inventory,id){
  const job=guestAssignment(inventory,id);
  if(job){
    const {guest,q,p}=job;
    if(p.state==='ready')return 'Report to '+guest.name+' for your reward.';
    const i=q.objectives.findIndex((o,i)=>p.counts[i]<o.goal);
    if(i>=0)return q.objectives[i].label+' · '+p.counts[i]+'/'+q.objectives[i].goal;
  }
  const q=questsForMaster(id).find(q=>q.category==='main'&&[1,2,3].includes(inventory?.school_quests?.[q.id-1]?.[0]));
  const p=q&&schoolProgress(inventory,q);
  if(!p)return '';
  if(p.state==='available')return 'Meet the school master for chapter '+q.chapter+' of 5.';
  if(p.state==='ready')return 'Chapter '+q.chapter+' complete. Report to the school master.';
  const i=q.objectives.findIndex((o,i)=>p.counts[i]<o.goal);
  if(i<0)return '';
  const o=q.objectives[i],name=speciesById(o.species)?.name;
  const count=' · '+p.counts[i]+'/'+o.goal;
  if(o.kind==='equipment')return o.label;
  if(o.kind==='crew_or_solo')return 'Help a crew once or win local catches'+count;
  if(o.kind==='harvest')return 'Harvest '+(name??'fish')+' at this market'+count;
  if(o.kind==='technique'){
    const skill=skillById(o.skill).short;
    return inventory.skill_slots?.includes(o.skill)?'Land catches with '+skill+count:'Equip '+skill+' in Skills (K)';
  }
  if(o.clean_alternative)return name+' or flawless '+o.clean_alternative+' lb catches'+count;
  const conditions=[o.min_weight&&o.min_weight+' lb+',o.min_score&&o.min_score+' pts+',o.max_misses===0&&'no misses'].filter(Boolean);
  return [name??'Local fish',...conditions].join(' · ')+count;
}
