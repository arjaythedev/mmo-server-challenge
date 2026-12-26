// Shared static catalog; gameplay effects remain server-owned.
import data from './skills.json' with {type:'json'};
export const SKILLS=data;
export const SKILL_KEYS=['q','r','f','t'];
export const SCHOOL_NAMES=['','Dragonhook · Power','Yin-Yang · Control','Jade Current · Cooperation','Stormfang · Competition','Mountain Road · Hidden lineage','Northern Immortal · Hidden lineage'];
export const SCHOOL_COLORS=['','#d9a26e','#94c3ce','#8fc99b','#b8a0d9','#ce8168','#a6d9e8'];
export const skillById=id=>Number.isInteger(id)&&SKILLS[id-1]?.id===id?SKILLS[id-1]:null;
export function learnedSkill(inventory,id){return Boolean(skillById(id)&&(((inventory?.learned_skills??0) >>> (id-1))&1));}
export const roleText=s=>[1,2,3].filter(r=>s.roles&(1<<r)).map(r=>['','Owner','Helper','Intruder'][r]).join(' / ');
export const skillGroup=s=>s?.lineage??s?.school??0;
export const skillsForSchool=school=>SKILLS.filter(s=>skillGroup(s)===school);
export const manualRecovered=(inventory,s)=>!!s.lineage&&inventory?.school_quests?.[s.quest-1]?.[0]===4;
export const techniqueVisible=(inventory,s)=>!s.lineage||manualRecovered(inventory,s)||learnedSkill(inventory,s.id);
