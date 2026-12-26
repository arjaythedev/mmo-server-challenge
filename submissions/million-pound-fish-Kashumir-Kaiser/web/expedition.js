// Shared with fish/expedition.rs. The panel describes personal milestones.
// It never grants a skill, spends bait, or reports progress to the server.
import rules from './expedition.json' with {type:'json'};
import {DEPTH_BANDS} from './depth-ecology.js';
import {isDiscovered} from './fish-visuals.js';
import {RANKS} from './progression-ui.js';

const completed=(m,offset)=>[0,1,2,3].filter(i=>m?.school_quests?.[offset+i]?.[0]===4).length;
export function workshopLock(m,level){
  const w=rules.workshop[level];
  if(!w)return '';
  if(completed(m,0)<w.lessons)return 'Finish a first school lesson';
  if(completed(m,8)<w.seals)return 'Earn a chapter 3 seal';
  return '';
}
export function expedition(m,p,extra=0){
  const medals=completed(m,8),skills=(p?.technique_xp??[]).filter(n=>n>=rules.skill_xp).length;
  const caught=DEPTH_BANDS.map(b=>b.species.some(id=>isDiscovered(0,id,extra)));
  caught.push(isDiscovered(m?.species_seen??0,17));
  const guardians=[1,2,4,8].filter(bit=>m?.boss_cleared&bit).length;
  const stages=rules.stages.map((r,i)=>{
    const name=DEPTH_BANDS[i]?.name??'Leviathan lair';
    const needs=[];
    if(m?.quest!=='complete')needs.push('Report your first fish to a village head');
    if(medals<r.seals)needs.push('Earn '+r.seals+' school seal'+(r.seals===1?'':'s')+' · chapter 3 ('+medals+'/'+r.seals+')');
    if(guardians<r.guardians)needs.push('Defeat a guardian after chapter 5');
    if((p?.rank??0)<r.rank)needs.push('Reach '+RANKS[r.rank].name+' · Angler → Breakthrough');
    if((m?.blank??0)<r.blank||(m?.line??0)<r.line)needs.push('Fit blank '+(r.blank+1)+' and line '+(r.line+1)+' or better');
    if(skills<r.skills)needs.push('Train '+r.skills+' technique'+(r.skills===1?'':'s')+' to '+rules.skill_xp+' XP ('+skills+'/'+r.skills+')');
    const missed=caught.findIndex((done,n)=>n<i&&!done);
    if(missed>=0)needs.push('Land a fish in '+DEPTH_BANDS[missed].name);
    return {name,needs,done:caught[i],title:r.title,task:r.task};
  });
  return {stages,next:stages.find(s=>!s.done),medals,skills,guardians};
}
export function expeditionLedger(node,run){
  const title=document.createElement('summary');
  const done=run.stages.filter(s=>s.done).length;
  title.textContent='The Leviathan expedition   ·   '+done+' / 5';
  const advice=document.createElement('p');
  advice.className='muted-note';
  advice.textContent='Choose a school on the chart (M). Chapter 3 earns a seal. Chapter 5 opens its guardian challenge. Equip skills with K and use them in successful catches.';
  node.replaceChildren(title,advice,...run.stages.map((s,i)=>{
    const row=document.createElement('article'),caption=document.createElement('strong'),body=document.createElement('p');
    row.className='school-ledger-row';
    row.dataset.state=s.done?'complete':s.needs.length?'locked':'active';
    caption.textContent=(s.done?'✓ ':String(i+1)+'. ')+s.name+' · '+s.title;
    body.textContent=s.done?'Recorded in the atlas':s.needs.length?s.needs.join('\n'):s.task;
    if(s===run.next)row.dataset.next='true';
    row.append(caption,body);
    return row;
  }));
}
