import {progressionReady} from './progression-gate.js';
// Shared arena data. Only the server admits a player or awards a clear.
import data from './bosses.json' with {type:'json'};
import {CENTRAL_ISLANDS} from './central-islands.js';
export const BOSSES=data;
const positions=BOSSES.map(b=>{const i=CENTRAL_ISLANDS.find(i=>i.id===b.id);return {x:(i.cx+i.edge+b.offset[0]+.5)*25,y:(i.cy+b.offset[1]+.5)*25};});
export const bossById=id=>Number.isInteger(id)&&BOSSES[id-1]?.id===id?BOSSES[id-1]:null;
export const bossBySpecies=id=>id>=18&&id<=21?bossById(id-17):null;
export const bossPosition=b=>positions[b.id-1];
export function bossNear(x,y,layer){
  if(layer!==1||!Number.isFinite(x)||!Number.isFinite(y))return null;
  for(const b of BOSSES){const p=bossPosition(b);if((p.x-x)**2+(p.y-y)**2<=b.radius**2)return b;}
  return null;
}
export const bossPermitted=(inv,b)=>Boolean((inv?.boss_permits??0)&(1<<(b.id-1)));
export const bossCleared=(inv,b)=>Boolean((inv?.boss_cleared??0)&(1<<(b.id-1)));
export function bossAvailability(inv,b,tick,moving=false){
  if(!b)return {ready:false,reason:'Sail to the challenge waters',seconds:0};
  if(!progressionReady(inv)||!bossPermitted(inv,b))return {ready:false,reason:'Complete all five school chapters',seconds:0};
  const seconds=Math.max(0,Math.ceil(((inv.boss_ready?.[b.id-1]??0)-tick)/20));
  if(seconds)return {ready:false,reason:'Challenge cooldown',seconds};
  if(moving)return {ready:false,reason:'Stop moving to challenge',seconds:0};
  return {ready:true,reason:'Ready to challenge',seconds:0};
}
export function bossPhase(m){const b=bossBySpecies(m?.species);return (m?.ascended?b?.ascended.phases:b?.phases)?.[m?.phase]??null;}
export function ascendedAvailability(inv,b,tick,record,titles,moving=false){
 const base=bossAvailability(inv,b,tick,moving);if(!base.ready)return base;
 if(!bossCleared(inv,b)||!(titles&(1<<(b.id+3))))return {ready:false,reason:'Claim the regional mastery seal',seconds:0};
 const a=b.ascended;if((record?.rank??0)<a.rank||(inv?.blank??0)<a.blank||(inv?.line??0)<a.line)return {ready:false,reason:'Fishing Emperor · max rod and line required',seconds:0};
 return {ready:true,reason:a.name,seconds:0};
}
