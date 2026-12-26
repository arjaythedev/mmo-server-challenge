// Allied preparations are informational. Only the worker can settle a combo.
import data from './crew-combos.json' with {type:'json'};
import {skillById} from './skill-catalog.js';
export const CREW_COMBOS=data;
const U32=0xffffffff,uid=n=>Number.isInteger(n)&&n>0&&n<=U32;
const roundId=n=>Number.isSafeInteger(n)&&n>0;
export const comboById=id=>Number.isInteger(id)&&CREW_COMBOS[id-1]?.id===id?CREW_COMBOS[id-1]:null;
export function alliedRoster(f,me){
 if(!f||f.duel||!roundId(f.round)||!uid(f.owner)||!Array.isArray(f.members)||f.members.length<2||f.members.length>5)return null;
 const rows=f.members;
 if(!rows.every(r=>Array.isArray(r)&&r.length>=2&&uid(r[0])&&[1,2,3].includes(r[1]))||new Set(rows.map(r=>r[0])).size!==rows.length)return null;
 if(rows.filter(r=>r[1]===1).length!==1||!rows.some(r=>r[0]===f.owner&&r[1]===1)||!rows.some(r=>r[1]===2)||!rows.some(r=>r[0]===me&&r[1]!==3))return null;
 return rows.filter(r=>r[1]!==3).map(r=>[r[0],r[1]]);
}
export function validPlan(plans,allies){
 if(!allies||!Array.isArray(plans)||plans.length!==allies.length)return false;
 const roles=new Map(allies),ids=new Set();
 return plans.every(r=>{
  if(!Array.isArray(r)||r.length!==2||!roles.has(r[0])||ids.has(r[0]))return false;
  ids.add(r[0]);const s=skillById(r[1]);return r[1]===0||!!s&&!!(s.roles&(1<<roles.get(r[0])));
 });
}
export function possibleCombo(f,allies,plans){
 if(!validPlan(plans,allies))return null;
 const armed=new Map(plans),owner=armed.get(f.owner);
 for(const r of CREW_COMBOS){
  if(r.advanced_only&&!f.combat||!r.owner.includes(owner))continue;
  const h=allies.find(([id,role])=>role===2&&r.helper.includes(armed.get(id)));
  if(h)return {recipe:r,helper:h[0],ownerQuality:Math.max(r.owner_quality,skillById(owner).quality),helperQuality:Math.max(r.helper_quality,skillById(armed.get(h[0])).quality)};
 }
 return null;
}
export function validResult(m,f,allies){
 return !!m&&m.type==='crew_result'&&!!f&&roundId(m.round)&&m.round===f.round&&m.owner===f.owner&&!!comboById(m.combo)&&!!allies?.some(([id,role])=>id===m.helper&&role===2)&&(!comboById(m.combo).advanced_only||!!f.combat);
}
export function createCrewUI($,nameFor){
 let active=null,allies=null,plans=[],last=null,stamp='',guideBuilt=false;
 function render(){
  const root=$('crew-resonance');root.hidden=!active||!allies;
  if(root.hidden){stamp='';return;}
  const ready=possibleCombo(active,allies,plans);
  const summary=plans.filter(r=>r[1]).map(([id,skill])=>nameFor(id)+': '+skillById(skill).short).join(' · ');
  const hint=ready?'Prepared: '+ready.recipe.name+' · quality '+ready.ownerQuality+'/'+ready.helperQuality+(active.combat?' · '+(ready.recipe.tactic==='defensive'?'Brace or Release':'both Reel'):'')+'. Check results still required.':'Prepare compatible owner/helper techniques (K for recipes).';
  const previous=last?'Last resonance: '+comboById(last.combo).name+' · '+nameFor(last.helper):'';
  const key=JSON.stringify([summary,hint,previous]);if(key===stamp)return;stamp=key;
  $('crew-prepared').textContent=summary||'No allied techniques prepared.';
  $('crew-hint').textContent=hint;$('crew-last').textContent=previous;$('crew-last').hidden=!last;
 }
 function reset(){active=null;allies=null;plans=[];last=null;stamp='';render();}
 function begin(f,me){
  const roster=alliedRoster(f,me);if(!roster){reset();return false;}
  if(!active||active.owner!==f.owner||f.round<active.round||(active.line!==undefined&&f.line!==active.line))last=null;
  active=f;allies=roster;
  plans=validPlan(f.crew_plan,roster)?f.crew_plan:roster.map(([id])=>[id,0]);
  render();return true;
 }
 function plan(m){
  if(!active||m?.type!=='crew_plan'||m.round!==active.round||!validPlan(m.plans,allies))return false;
  plans=m.plans;render();return true;
 }
 function result(m){
  if(!validResult(m,active,allies)||last?.round===m.round)return false;
  last=m;render();return true;
 }
 function guide(){
  if(guideBuilt)return;guideBuilt=true;
  const cards=CREW_COMBOS.map(r=>{
   const card=document.createElement('article');card.className='fitting-card';
   const title=document.createElement('strong');title.textContent=r.name;
   const a=document.createElement('p');a.textContent='Owner ('+r.owner_quality+'+): '+r.owner.map(id=>skillById(id).name).join(' / ');
   const b=document.createElement('p');b.textContent='Helper ('+r.helper_quality+'+): '+r.helper.map(id=>skillById(id).name).join(' / ');
   const desc=document.createElement('small');desc.textContent=r.description+(r.advanced_only?' Advanced encounters only.':'');
   card.append(title,a,b,desc);return card;
  });
  $('crew-recipes').replaceChildren(...cards);
 }
 return {begin,plan,result,reset,guide};
}
