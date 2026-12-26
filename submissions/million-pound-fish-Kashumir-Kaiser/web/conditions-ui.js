// Read-only estimates derived from authoritative server ticks and positions.
// Weather previews and browser wall clocks never enter this calculation.
import rules from './conditions.json' with {type:'json'};
import {weatherAt} from './weather-art.js';
export const CONDITION_RULES=rules;
export const serverClock=tick=>tick*rules.tick_ms;
export function phaseAt(tick){
    const t=tick%rules.day_ticks,[a,b,c,d]=rules.phase_starts;
    return t<a||t>=d?0:t<b?1:t<c?2:3;
}
export function conditionBonus(phase,weather,region=null,depth=null){
    const mode=rules.weather_modes.indexOf(weather);
    if(mode<0||!Number.isInteger(phase)||phase<0||phase>=4)return 0;
    const base=rules.phase_bonus[phase]+rules.weather_bonus[mode];
    if(depth!==null)return Math.floor(Math.min(base,rules.max_bonus)*(rules.depth_scale[depth]??0)/100);
    if(!Number.isInteger(region)||region<1||region>4)return 0;
    return Math.min(rules.max_bonus,base+(rules.favored_weather[region-1]===mode?rules.affinity_bonus:0));
}
export function conditionView(tick,x,y,region=null,depth=null){
    if(!Number.isInteger(tick)||tick<0||tick>0xffffffff||!Number.isFinite(x)||!Number.isFinite(y))return null;
    const phase=phaseAt(tick),w=weatherAt(serverClock(tick),Math.fround(x),Math.fround(y));
    return {phase,period:rules.phase_names[phase],weather:w.mode,label:w.label,bonus:conditionBonus(phase,w.mode,region,depth)};
}
export function conditionHint(tick,x,y,region=null,depth=null){
    if(depth===4)return 'Leviathan: conditions do not alter encounter';
    if(depth===2||depth===3)return 'Deep-water fishing: unaffected by daylight and weather';
    if(depth===null&&!(region>=1&&region<=4))return '';
    const c=conditionView(tick,x,y,region,depth);
    if(!c)return '';
    return (depth!==null?c.period+' · '+c.label+' above · ':'')+'Rare chance +'+c.bonus+' percentage points';
}
export function shoalConditionLine(tick,island,position){
    const c=conditionView(tick,position.x,position.y,island.id);
    return c?island.short+' · '+c.label+' +'+c.bonus+' pp':'';
}
